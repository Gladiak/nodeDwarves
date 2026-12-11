#!/usr/bin/env node
"use strict";

// Single training entry point (STRATEGY.md step T). Reads the recipe in config.json
// (`ai.training.recipe`), freezes everything a run depends on into its own folder, builds or reuses the
// mid-game snapshot bank, runs each phase through python/trainer_v2.py and refuses to finish if models/
// changed. One recipe, one command, one folder: a run can be repeated from its folder alone.
//
// Usage:
//   node scripts/ai/train_recipe.js --out <run dir> [--rep 1] [--phases foundation,finetune]
//     [--set <recipe path>=<json>] [--bank <existing bank dir>] [--from <policy.json>] [--dry-run] [--bank-only]
//
// Examples:
//   node scripts/ai/train_recipe.js --out experiments/runs/t1/base_r1
//   node scripts/ai/train_recipe.js --out experiments/runs/t1/hold20_r1 --set leverNoiseHold=20
//   node scripts/ai/train_recipe.js --out /tmp/smoke --phases foundation --set phases.0.episodes=16

const fs = require("fs");
const { resolveWorkers, checkNodeVersion, childEnv, nodeMajor } = require("./hardware");
const path = require("path");
const crypto = require("crypto");
const v8 = require("v8");
const zlib = require("zlib");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const PYTHON = path.join(ROOT, ".venv", "bin", "python");

// Parse CLI options into a plain object.
function parseOptions(argv) {
  const options = { rep: 1, sets: [], phases: null, bank: null, from: null, dryRun: false, bankOnly: false, resume: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      i += 1;
      return argv[i];
    };
    if (arg === "--out") options.out = path.resolve(next());
    else if (arg === "--rep") options.rep = Number(next());
    else if (arg === "--phases") options.phases = next().split(",").map((name) => name.trim()).filter(Boolean);
    else if (arg === "--set") options.sets.push(next());
    else if (arg === "--bank") options.bank = path.resolve(next());
    else if (arg === "--from") options.from = path.resolve(next());
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--bank-only") options.bankOnly = true;
    else if (arg === "--resume") options.resume = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!options.out) throw new Error("--out is required");
  if (!Number.isInteger(options.rep) || options.rep < 1) throw new Error("--rep must be a positive integer");
  return options;
}

// The refusal of a resume whose settings changed (read by scripts/ai/ai_train.js, which then starts the run anew).
const RESUME_MISMATCH = "resume refused: settings changed";

// What an interrupted run must share with its resume: the game config file, the recipe with its sets, the start
// policy's bytes, the replicate and the phases (worker counts change speed only and are left out).
function runFingerprint(options, recipe, selected) {
  const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  const { workers, ...shape } = recipe;
  return sha(JSON.stringify({
    config: sha(fs.readFileSync(path.join(ROOT, "config.json"), "utf8")), recipe: shape, rep: options.rep,
    phases: selected.map(({ phase }) => phase.name), from: options.from ? sha(fs.readFileSync(options.from)) : null,
  })).slice(0, 32);
}

// Apply `path=value` (JSON value) overrides to the recipe; array indexes are plain path segments.
function applySets(recipe, sets) {
  for (const entry of sets) {
    const index = entry.indexOf("=");
    if (index <= 0) throw new Error(`Bad --set ${entry}`);
    const keys = entry.slice(0, index).split(".");
    let value = entry.slice(index + 1);
    try { value = JSON.parse(value); } catch (error) { /* keep raw string */ }
    let node = recipe;
    for (const key of keys.slice(0, -1)) {
      if (node[key] === undefined || node[key] === null || typeof node[key] !== "object") {
        throw new Error(`--set ${entry}: unknown recipe path`);
      }
      node = node[key];
    }
    const last = keys[keys.length - 1];
    if (!(last in node)) throw new Error(`--set ${entry}: unknown recipe key ${last}`);
    node[last] = value;
  }
  return recipe;
}

// Optional snapshot window of a phase (STRATEGY.md step L, L3): null or absent = uniform snapshot draw;
// otherwise a snapshot start draws with probability `share` among the snapshots whose state tick (the
// colony's age in its current cycle, manifest `tick`) lies in [fromTick, toTick]. Needs snapshot starts.
function validateSnapshotWindow(phase, label, ratio) {
  const window = phase.snapshotWindow;
  if (window === undefined || window === null) return;
  if (typeof window !== "object" || Array.isArray(window)) throw new Error(`recipe.${label}.snapshotWindow must be null or an object`);
  const unknown = Object.keys(window).filter((key) => !["fromTick", "toTick", "share"].includes(key));
  if (unknown.length) throw new Error(`recipe.${label}.snapshotWindow has unknown keys ${unknown.join(", ")}`);
  if (!Number.isInteger(window.fromTick) || window.fromTick < 0) throw new Error(`recipe.${label}.snapshotWindow.fromTick must be an integer >= 0`);
  if (!Number.isInteger(window.toTick) || window.toTick < window.fromTick) {
    throw new Error(`recipe.${label}.snapshotWindow.toTick must be an integer >= fromTick`);
  }
  ratio(window.share, `${label}.snapshotWindow.share`);
  if (window.share > 0 && !(phase.snapshotProb > 0)) {
    throw new Error(`recipe.${label}.snapshotWindow needs snapshot starts (snapshotProb > 0)`);
  }
}

// Validate the recipe so a typo fails before any simulation runs.
// Optional reward weights of a phase (STRATEGY.md step M, M2): null or absent = the config's `ai.reward`;
// otherwise known `ai.reward` keys with finite non-negative numbers, merged into the trainer's frozen phase
// config only (the snapshot bank keeps the config's reward and its cache key).
function validateRewardOverrides(phase, label) {
  const overrides = phase.rewardOverrides;
  if (overrides === undefined || overrides === null) return;
  if (typeof overrides !== "object" || Array.isArray(overrides)) throw new Error(`recipe.${label}.rewardOverrides must be null or an object`);
  const known = Object.keys(require("../../src/ai/outcome_reward").getOutcomeRewardSettings({}));
  for (const [key, value] of Object.entries(overrides)) {
    if (!known.includes(key)) throw new Error(`recipe.${label}.rewardOverrides has unknown key ${key}`);
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`recipe.${label}.rewardOverrides.${key} must be a finite number >= 0`);
    }
  }
}

// Frozen phase config the trainer plays: the phase config with the phase's reward overrides merged into
// `ai.reward`. Without overrides (null, absent or empty) it is the phase config itself, so runs stay
// bit-identical.
function applyRewardOverrides(config, phase) {
  const overrides = phase.rewardOverrides;
  if (!overrides || Object.keys(overrides).length === 0) return config;
  const copy = JSON.parse(JSON.stringify(config));
  copy.ai.reward = { ...(copy.ai.reward || {}), ...overrides };
  return copy;
}

// A continued run (--from) keeps the start policy's observation: its feature list goes into the trainer's frozen
// phase config, so `ai.training.trainer.featureNames` (the list a fresh run learns from) may grow without
// breaking the continuation of a policy trained on an older list (E240). A fresh run keeps the config's list.
function withPolicyFeatures(config, fromPolicy) {
  if (!fromPolicy) return config;
  const features = JSON.parse(fs.readFileSync(fromPolicy, "utf8")).featureNames;
  if (!Array.isArray(features) || features.length === 0) throw new Error(`${fromPolicy} lists no featureNames`);
  const listed = config.ai.training.trainer.featureNames;
  if (JSON.stringify(listed) === JSON.stringify(features)) return config;
  const copy = JSON.parse(JSON.stringify(config));
  copy.ai.training.trainer.featureNames = [...features];
  return copy;
}

function validateRecipe(recipe) {
  const positiveInt = (value, label) => {
    if (!Number.isInteger(value) || value < 1) throw new Error(`recipe.${label} must be a positive integer`);
  };
  const ratio = (value, label) => {
    if (typeof value !== "number" || value < 0 || value > 1) throw new Error(`recipe.${label} must be in [0, 1]`);
  };
  positiveInt(recipe.stepTicks, "stepTicks");
  if (recipe.workers !== "auto") positiveInt(recipe.workers, "workers");
  require("./hardware").validateAutoWorkers(recipe.autoWorkers);
  positiveInt(recipe.leverNoiseHold, "leverNoiseHold");
  if (!Number.isInteger(recipe.policyLagBatches) || recipe.policyLagBatches < 0) {
    throw new Error("recipe.policyLagBatches must be a non-negative integer");
  }
  if (!Number.isInteger(recipe.seedBase)) throw new Error("recipe.seedBase must be an integer");
  if (recipe.leverLogStdInit !== null && !(typeof recipe.leverLogStdInit === "number" && Number.isFinite(recipe.leverLogStdInit))) {
    throw new Error("recipe.leverLogStdInit must be null (same as the other heads) or a number");
  }
  if (!recipe.snapshotBank || !Number.isInteger(recipe.snapshotBank.games) || recipe.snapshotBank.games < 1) {
    throw new Error("recipe.snapshotBank.games must be a positive integer");
  }
  ratio(recipe.snapshotBank.policyShare, "snapshotBank.policyShare");
  if (!["gate", "training"].includes(recipe.snapshotBank.plan)) throw new Error("recipe.snapshotBank.plan must be gate or training");
  const bankTicks = recipe.snapshotBank && recipe.snapshotBank.ticks;
  if (!Array.isArray(bankTicks) || bankTicks.length === 0 || bankTicks.some((tick) => !Number.isInteger(tick) || tick < 1)) {
    throw new Error("recipe.snapshotBank.ticks must list positive integer ticks");
  }
  if (!(recipe.gamma > 0 && recipe.gamma < 1)) throw new Error("recipe.gamma must be in (0, 1)");
  // Training-scenario focus (STRATEGY.md A5): strength 0 = the catalog weights as they are.
  const focus = recipe.scenarioFocus || {};
  if (!(typeof focus.strength === "number" && focus.strength >= 0)) throw new Error("recipe.scenarioFocus.strength must be a number >= 0");
  positiveInt(focus.games, "scenarioFocus.games");
  positiveInt(focus.ticks, "scenarioFocus.ticks");
  positiveInt(focus.seedBase, "scenarioFocus.seedBase");
  // Live guardrails (STRATEGY.md step A): thresholds of the trainer's automatic stops.
  const guard = recipe.guardrails || {};
  const finite = (value, label) => { if (!Number.isFinite(value)) throw new Error(`recipe.guardrails.${label} must be a number`); };
  ["klAbort", "evMin", "extinctionAbort", "leverLogStdMin", "ratioTolerance"].forEach((key) => finite(guard[key], key));
  ["klWindows", "evAfterEpisodes", "extinctionWindows"].forEach((key) => positiveInt(guard[key], `guardrails.${key}`));
  if (!Number.isInteger(guard.ratioCheckEvery) || guard.ratioCheckEvery < 0) {
    throw new Error("recipe.guardrails.ratioCheckEvery must be a non-negative integer (0 = off)");
  }
  if (!Array.isArray(recipe.phases) || recipe.phases.length === 0) throw new Error("recipe.phases is empty");
  recipe.phases.forEach((phase, index) => {
    const label = `phases.${index}`;
    if (!phase.name) throw new Error(`recipe.${label}.name is missing`);
    positiveInt(phase.episodes, `${label}.episodes`);
    positiveInt(phase.episodeTicks, `${label}.episodeTicks`);
    positiveInt(phase.epochs, `${label}.epochs`);
    positiveInt(phase.batchEpisodes, `${label}.batchEpisodes`);
    positiveInt(phase.miniBatchSize, `${label}.miniBatchSize`);
    positiveInt(phase.entropyRampEpisodes, `${label}.entropyRampEpisodes`);
    ratio(phase.snapshotProb, `${label}.snapshotProb`);
    ratio(phase.difficultyStart, `${label}.difficultyStart`);
    ratio(phase.difficultyEnd, `${label}.difficultyEnd`);
    ratio(phase.difficultyRampRatio, `${label}.difficultyRampRatio`);
    if (phase.episodeTicks % recipe.stepTicks !== 0) {
      throw new Error(`recipe.${label}.episodeTicks must be a multiple of stepTicks`);
    }
    validateSnapshotWindow(phase, label, ratio);
    validateRewardOverrides(phase, label);
    const window = phase.snapshotWindow;
    if (window && window.share > 0 && !bankTicks.some((tick) => tick >= window.fromTick && tick <= window.toTick)) {
      throw new Error(`recipe.${label}.snapshotWindow holds none of snapshotBank.ticks`);
    }
    // Optional mid-phase policy snapshots (p_ep<N>.json), at batch boundaries inside the phase (E53).
    const checkpoints = phase.checkpoints === undefined ? [] : phase.checkpoints;
    if (!Array.isArray(checkpoints) || checkpoints.some((n) => !Number.isInteger(n) || n < 1 || n >= phase.episodes
        || n % phase.batchEpisodes !== 0)) {
      throw new Error(`recipe.${label}.checkpoints must list episode counts below episodes and multiples of batchEpisodes`);
    }
  });
  return recipe;
}

// Game config one phase trains on: the base config with the episode length as a profile override
// (training and eval), endgame off. No game phase is cut out of training: episodes end only on
// extinction (terminal) or the tick limit (bootstrapped).
function buildPhaseConfig(baseConfig, recipe, phase) {
  const config = JSON.parse(JSON.stringify(baseConfig));
  const training = config.ai.training;
  for (const key of ["configOverrides", "evalOverrides"]) {
    const overrides = training[key] || {};
    overrides.endgame = { ...(overrides.endgame || {}), enabled: false };
    overrides.ai = { ...(overrides.ai || {}), maxTicks: phase.episodeTicks };
    training[key] = overrides;
  }
  return config;
}

// Trainer command for one phase: everything else is read from the run folder (recipe.json and
// config_<phase>.json), so the folder alone defines the run.
function buildTrainerArgs(phase, options) {
  return [path.join("python", "trainer_v2.py"), "--run", options.out, "--phase", phase.name, "--rep", String(options.rep)];
}

// Hash a file or a directory listing of files.
function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

// Hash every file in models/ so the run can prove it never touched production checkpoints.
function hashModels() {
  const dir = path.join(ROOT, "models");
  if (!fs.existsSync(dir)) return "";
  // The candidate registry is a log that scorecards may append to while a run trains; only policies count.
  // Folders (history/, the champion archive) are not production checkpoints either.
  return fs.readdirSync(dir).filter((file) => file !== "registry.jsonl" && fs.statSync(path.join(dir, file)).isFile()).sort()
    .map((file) => `${file}:${sha256(fs.readFileSync(path.join(dir, file)))}`).join("\n");
}

// The part of a phase config the bank games depend on: everything but the evaluation settings, the
// training recipe and the ai:train loop settings, which no game code reads (the bank shape enters the key
// separately), so tuning the evaluator, a recipe knob or the loop reuses the bank instead of replaying 48 games.
function bankKeyConfig(config) {
  const copy = JSON.parse(JSON.stringify(config));
  if (copy.ai) delete copy.ai.evaluation;
  if (copy.ai && copy.ai.training) {
    delete copy.ai.training.recipe;
    delete copy.ai.training.loop;
  }
  return copy;
}

// A reused bank (--bank) must match the phase: snapshots carry the config they were built with, and
// its episode tick limit wins on reset, so a bank built for 2,800-tick episodes would silently cut a
// longer phase's snapshot episodes short (E54).
function checkReusedBank(dir, phase) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".v8.gz")).sort() : [];
  if (files.length === 0) throw new Error(`--bank ${dir} holds no snapshots`);
  const snapshot = v8.deserialize(zlib.gunzipSync(fs.readFileSync(path.join(dir, files[0]))));
  const limit = Number(snapshot && snapshot.config && snapshot.config.ai && snapshot.config.ai.maxTicks);
  if (limit !== phase.episodeTicks) {
    throw new Error(`--bank ${dir} was built for ${limit}-tick episodes but phase ${phase.name} plays ${phase.episodeTicks}; `
      + "drop --bank to build a matching bank");
  }
}

// Digest of the code that plays bank games (the simulation, ai_server.js and the bank builder): a code
// change gives a new bank even when the config is unchanged (E82).
let bankSourceHash = null;
function bankSourcesDigest() {
  if (bankSourceHash) return bankSourceHash;
  const hash = crypto.createHash("sha256");
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js")) hash.update(path.relative(ROOT, full)).update(fs.readFileSync(full));
    }
  };
  walk(path.join(ROOT, "src"));
  for (const file of ["ai_server.js", path.join("scripts", "ai", "build_snapshot_bank.js")]) hash.update(file).update(fs.readFileSync(path.join(ROOT, file)));
  bankSourceHash = hash.digest("hex");
  return bankSourceHash;
}

// Cache key and folder of the bank a run needs (game config and code, plan, shape, start policy, scenarios).
function bankLocation(recipe, bankConfig, fromPolicy, scenarios = null) {
  const settings = recipe.snapshotBank;
  const policyHash = fromPolicy ? sha256(fs.readFileSync(fromPolicy)) : null;
  const share = fromPolicy ? settings.policyShare : 0;
  // The Node.js major plays the games too: V8's Math.pow differs in the last digit between majors (E89).
  const shape = { config: bankKeyConfig(bankConfig), sources: bankSourcesDigest(), node: nodeMajor(), plan: settings.plan, games: settings.games,
    ticks: settings.ticks, policyHash, share };
  const key = sha256(JSON.stringify(scenarios ? { ...shape, scenarios } : shape)).slice(0, 16);
  return { key, dir: path.resolve(ROOT, settings.dir, key), share };
}

// Reuse or build the snapshot bank. The cache key is the game config (bankKeyConfig), the game code
// (bankSourcesDigest), the bank shape and the start policy: a chained run (--from) rebuilds the bank with that policy playing `policyShare`
// of the games, so training also sees the late-game states the current policy produces itself.
// `scenarios` (scenario focus, A5) plays bank game g in scenario g mod n and records it, so snapshot starts
// can follow the focused scenario weights; it is part of the key, so the default bank is untouched.
function ensureSnapshotBank(recipe, bankConfigPath, bankConfig, fromPolicy, dryRun, scenarios = null) {
  const settings = recipe.snapshotBank;
  const plan = settings.plan;
  const { dir, share } = bankLocation(recipe, bankConfig, fromPolicy, scenarios);
  if (fs.existsSync(path.join(dir, "manifest.json")) || dryRun) return dir;
  // An unfinished bank is resumed: the builder keeps the games it recorded as finished (game_<g>.json).
  console.log(`[recipe] building snapshot bank ${path.relative(ROOT, dir)} (${plan} plan, ${settings.games} games, policy share ${share}`
    + `${scenarios ? `, ${scenarios.length} scenarios` : ''})`);
  const args = [
    path.join(ROOT, "scripts", "ai", "build_snapshot_bank.js"),
    "--config", bankConfigPath, "--out", dir, "--games", String(settings.games),
    "--ticks", settings.ticks.join(","), "--workers", String(resolveWorkers(recipe.workers, "evaluation", recipe.autoWorkers)), "--plan", plan,
  ];
  if (fromPolicy && share > 0) args.push("--policy", fromPolicy, "--policy-share", String(share));
  if (scenarios) args.push("--scenarios", scenarios.join(","));
  const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit" });
  if (result.status !== 0) throw new Error("snapshot bank build failed");
  return dir;
}

// Training-scenario focus (STRATEGY.md A5): scenario weight multipliers that give more episodes to the
// eval-plan scenarios where the continued policy (--from) gains least over the council. The policy and the
// council play `games` eval-plan games of `ticks` ticks (20,000: survival of the long game counts, since
// reward per planned tick scores an extinction zero for the ticks not lived; through the scorecard cache,
// so once per policy); a
// scenario's advantage is the mean paired reward-per-tick gain there, its weakness the shortfall below the
// mean advantage, and its multiplier 1 + strength x weakness / largest weakness (the weakest scenario gets
// 1 + strength, scenarios at or above the mean and those outside the eval plan keep 1). Pure function of
// the policy content, the game and the recipe, so a repeated run trains on the same weights.
async function scenarioFocus(recipe, baseConfig, fromPolicy) {
  const focus = recipe.scenarioFocus;
  if (focus.strength === 0) return null;
  if (!fromPolicy) throw new Error("recipe.scenarioFocus.strength > 0 needs --from (the policy whose weak scenarios get more episodes)");
  const scorecard = require("./scorecard");
  const horizon = { name: "focus", plan: "eval", ticks: focus.ticks, games: focus.games, seedBase: focus.seedBase };
  const workers = resolveWorkers(recipe.workers, "evaluation", recipe.autoWorkers);
  const policyGames = await scorecard.playerGames(fromPolicy, horizon, { workers });
  const councilGames = await scorecard.playerGames("council", horizon, { workers });
  return { strength: focus.strength, games: focus.games, ticks: focus.ticks, seedBase: focus.seedBase,
    policySha: sha256(fs.readFileSync(fromPolicy)).slice(0, 16), ...focusMultipliers(policyGames, councilGames, focus.strength) };
}

// Per-scenario advantage (mean paired reward-per-tick gain over the council) and weight multipliers.
function focusMultipliers(policyGames, councilGames, strength) {
  const gains = {};
  policyGames.forEach((game, i) => {
    const name = game.key.slice(game.key.indexOf(":") + 1);
    (gains[name] = gains[name] || []).push(game.rpp - councilGames[i].rpp);
  });
  const round = (x) => Math.round(x * 1e5) / 1e5;
  const advantage = Object.fromEntries(Object.entries(gains).map(([name, list]) => [name, round(list.reduce((a, b) => a + b, 0) / list.length)]));
  const values = Object.values(advantage);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const weakness = Object.fromEntries(Object.entries(advantage).map(([name, a]) => [name, Math.max(0, mean - a)]));
  const largest = Math.max(...Object.values(weakness));
  const multipliers = Object.fromEntries(Object.entries(weakness).map(([name, w]) => [name,
    round(1 + (largest > 0 ? strength * w / largest : 0))]));
  return { advantage, multipliers };
}

// Phase config with the focus multipliers applied to the catalog weights (the bank keeps the base weights).
function applyScenarioFocus(config, focus) {
  if (!focus) return config;
  const copy = JSON.parse(JSON.stringify(config));
  copy.scenarios = (copy.scenarios || []).map((entry) => (entry && focus.multipliers[entry.name]
    ? { ...entry, weight: Math.round(entry.weight * focus.multipliers[entry.name] * 1e5) / 1e5 } : entry));
  return copy;
}

// Scenario list of the scorecard's gate horizon (`standard` = the npm start game), cycled over bank games.
function gateScenarios(baseConfig) {
  const evaluation = baseConfig.ai.evaluation;
  const horizon = (evaluation.horizons || []).find((entry) => entry.name === evaluation.gate.horizon);
  if (!horizon) throw new Error(`ai.evaluation has no gate horizon ${evaluation.gate.horizon}`);
  if (horizon.plan === "standard") return ["standard"];
  if (horizon.plan === "mixed") return horizon.scenarios.slice();
  return evaluation.scenarios.slice();
}

// Bank game config of a training-plan bank: the phase config file itself, or, when the phase overrides the
// reward, the plain phase config written next to it (the reward is the trainer's, not the bank games').
function plainBankFile(phaseFile, out) {
  if (phaseFile.plain === phaseFile.payload) return { config: phaseFile.config, payload: phaseFile.payload };
  const file = path.join(out, "config_bank.json");
  fs.writeFileSync(file, `${JSON.stringify(phaseFile.plain, null, 2)}\n`);
  return { config: file, payload: phaseFile.plain };
}

// Bank game config of a gate bank: the phase config with the endgame on (the gate horizon plays it, E83)
// and the episode tick limit also on the plain game.
function gateBankConfig(phaseConfig, phase) {
  const config = JSON.parse(JSON.stringify(phaseConfig));
  config.endgame = { ...(config.endgame || {}), enabled: true };
  config.ai.maxTicks = phase.episodeTicks;
  for (const key of ["configOverrides", "evalOverrides"]) {
    config.ai.training[key].endgame = { ...(config.ai.training[key].endgame || {}), enabled: true };
  }
  return config;
}

// The gate bank config, written next to the phase configs.
function writeGateBankConfig(phaseConfig, phase, out) {
  const config = gateBankConfig(phaseConfig, phase);
  const file = path.join(out, "config_bank.json");
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return { config: file, payload: config };
}

// Scenarios the bank games play: every training scenario for a focused run (its snapshot starts follow
// the focused weights), the gate horizon's games for a gate bank (E83), none otherwise.
function bankScenarios(baseConfig, recipe) {
  if (recipe.scenarioFocus.strength > 0) {
    return (baseConfig.scenarios || []).filter((entry) => entry && entry.weight > 0).map((entry) => entry.name);
  }
  return recipe.snapshotBank.plan === "gate" ? gateScenarios(baseConfig) : null;
}

// The snapshot bank a run with these recipe sets, started from `fromPolicy` (null: fresh), would use, and
// whether it is already cached; null when no phase uses snapshot starts. `baseConfig` is config.json as
// read by main(). Used by scripts/ai/ai_train.js to size its cycles.
function plannedBank(baseConfig, sets, fromPolicy) {
  const recipe = validateRecipe(applySets(JSON.parse(JSON.stringify(baseConfig.ai.training.recipe)), sets));
  const phase = recipe.phases.find((entry) => entry.snapshotProb > 0);
  if (!phase) return null;
  const phaseConfig = buildPhaseConfig(baseConfig, recipe, phase);
  const payload = recipe.snapshotBank.plan === "gate" ? gateBankConfig(phaseConfig, phase) : phaseConfig;
  const { key, dir } = bankLocation(recipe, payload, fromPolicy, bankScenarios(baseConfig, recipe));
  return { key, dir, cached: fs.existsSync(path.join(dir, "manifest.json")) };
}

// Current commit, or null outside git.
function gitCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

async function main() {
  checkNodeVersion();
  const options = parseOptions(process.argv.slice(2));
  const baseConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
  const recipe = validateRecipe(applySets(JSON.parse(JSON.stringify(baseConfig.ai.training.recipe)), options.sets));
  const selected = recipe.phases
    .map((phase, index) => ({ phase, index }))
    .filter(({ phase }) => !options.phases || options.phases.includes(phase.name));
  if (selected.length === 0) throw new Error(`no recipe phase matches --phases ${options.phases}`);
  if (fs.existsSync(path.join(options.out, "run.json"))) {
    throw new Error(`${options.out} already holds a finished run; pick a new --out`);
  }
  // Resume (--resume): an interrupted run goes on in its folder only with the settings it started with (the game
  // config, the recipe with its sets, the start policy, the replicate and the phases); finished phases are kept,
  // the bank and the scorecard pick up their finished games, the trainer its last update.
  const fingerprint = runFingerprint(options, recipe, selected);
  const startFile = path.join(options.out, "start.json");
  if (options.resume && fs.existsSync(options.out)) {
    const started = fs.existsSync(startFile) ? JSON.parse(fs.readFileSync(startFile, "utf8")).fingerprint : null;
    if (started !== fingerprint) throw new Error(`${RESUME_MISMATCH}: ${options.out} was started with other settings or never recorded them`);
  } else if (fs.existsSync(options.out) && !options.dryRun) {
    // Without --resume an unfinished folder starts over: no earlier resume point or finished phase is read.
    for (const name of fs.readdirSync(options.out)) {
      if (/^resume_.*\.pt(\.tmp)?$/.test(name) || /^phase_.*\.done\.json$/.test(name)) fs.rmSync(path.join(options.out, name));
    }
  }
  fs.mkdirSync(options.out, { recursive: true });
  if (!options.dryRun) fs.writeFileSync(startFile, `${JSON.stringify({ fingerprint }, null, 1)}\n`);
  const doneFile = (phase) => path.join(options.out, `phase_${phase.name}.done.json`);
  const anyPhaseDone = selected.some(({ phase }) => fs.existsSync(doneFile(phase)));

  // `payload` is what the trainer plays (with the phase's reward overrides), `plain` what the bank games play.
  const phaseFiles = selected.map(({ phase }) => {
    const plain = buildPhaseConfig(baseConfig, recipe, phase);
    const config = withPolicyFeatures(applyRewardOverrides(plain, phase), options.from);
    const file = path.join(options.out, `config_${phase.name}.json`);
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
    return { config: file, payload: config, plain };
  });
  let bank = null;
  if (selected.some(({ phase }) => phase.snapshotProb > 0)) {
    const first = selected.findIndex(({ phase }) => phase.snapshotProb > 0);
    const scenarios = bankScenarios(baseConfig, recipe);
    const bankFile = recipe.snapshotBank.plan === "gate"
      ? writeGateBankConfig(phaseFiles[first].plain, selected[first].phase, options.out) : plainBankFile(phaseFiles[first], options.out);
    bank = options.bank
      || ensureSnapshotBank(recipe, bankFile.config, bankFile.payload, options.from, options.dryRun, scenarios);
    if (options.bank) {
      checkReusedBank(options.bank, selected[first].phase);
      // A bank given by hand must be the very bank this run would build (E83): its folder name is its cache key.
      const expected = bankLocation(recipe, bankFile.payload, options.from, scenarios).key;
      if (path.basename(path.resolve(options.bank)) !== expected) {
        throw new Error(`--bank ${options.bank} is not the bank of this run (expected key ${expected}: game config, code, plan, `
          + "shape, start policy or scenarios differ); drop --bank to build or reuse the matching one");
      }
    }
  }
  // --bank-only builds (or finds) the cached snapshot bank ahead of a run and stops there.
  if (options.bankOnly) {
    console.log(`[recipe] snapshot bank: ${bank ? path.relative(ROOT, bank) : "none (no phase uses snapshot starts)"}`);
    return;
  }
  // Scenario focus after the bank: the bank keeps the catalog weights (and its cache key), the trainer's
  // frozen phase configs get the shifted ones.
  const focus = options.dryRun ? null : await scenarioFocus(recipe, baseConfig, options.from);
  if (focus) {
    phaseFiles.forEach((file) => fs.writeFileSync(file.config, `${JSON.stringify(applyScenarioFocus(file.payload, focus), null, 2)}\n`));
    const top = Object.entries(focus.multipliers).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, m]) => `${n} x${m}`).join(", ");
    console.log(`[recipe] scenario focus (strength ${focus.strength}): ${top}`);
  }
  // A resumed run whose first phase ended keeps that phase's policy in p.json.
  if (options.from && !anyPhaseDone) {
    fs.copyFileSync(options.from, path.join(options.out, "p.json"));
    // A champion promoted from a checkpoint has no trainer state: the continuation then starts with a fresh
    // optimizer (the trainer logs it) instead of failing.
    const state = options.from.replace(/\.json$/, ".state.pt");
    if (fs.existsSync(state)) fs.copyFileSync(state, path.join(options.out, "p.state.pt"));
    else console.log(`[recipe] ${path.relative(ROOT, options.from)} has no trainer state: fresh optimizer`);
  }

  // The trainer reads a worker count: "auto" becomes this machine's training count (speed only, E85).
  const hardware = require("./hardware");
  const frozenRecipe = { ...recipe, workers: resolveWorkers(recipe.workers, "training", recipe.autoWorkers) };
  console.log(`[recipe] hardware: ${hardware.describe(recipe)}`);
  const run = {
    recipe: frozenRecipe, rep: options.rep, phases: selected.map(({ phase }) => phase.name), sets: options.sets,
    bank: bank && path.relative(ROOT, bank), from: options.from, commit: gitCommit(), startedAt: new Date().toISOString(), timing: [],
    scenarioFocus: focus,
  };
  fs.writeFileSync(path.join(options.out, "recipe.json"), `${JSON.stringify(run, null, 2)}\n`);

  const modelsBefore = hashModels();
  selected.forEach(({ phase }) => {
    const args = buildTrainerArgs(phase, options);
    if (options.dryRun) {
      console.log(`[recipe] ${phase.name}: ${PYTHON} ${args.join(" ")}`);
      return;
    }
    if (fs.existsSync(doneFile(phase))) {
      const done = JSON.parse(fs.readFileSync(doneFile(phase), "utf8"));
      run.timing.push(done);
      console.log(`[recipe] ${phase.name} already done (resumed run)`);
      return;
    }
    const started = Date.now();
    const result = spawnSync(PYTHON, args, { cwd: ROOT, env: childEnv(), encoding: "utf8", maxBuffer: 1 << 28 });
    const seconds = (Date.now() - started) / 1000;
    fs.writeFileSync(path.join(options.out, `phase_${phase.name}.log`), `${result.stdout}\n${result.stderr}`);
    const stopFile = path.join(options.out, `guardrail_${phase.name}.json`);
    if (result.status !== 0 && fs.existsSync(stopFile)) {
      const stop = JSON.parse(fs.readFileSync(stopFile, "utf8"));
      require("./ai_registry").recordStop(options.out, stop);
      throw new Error(`${phase.name} stopped by guardrail ${stop.rule}: ${stop.reason}`);
    }
    if (result.status !== 0) throw new Error(`${phase.name} failed (exit ${result.status}); see phase_${phase.name}.log`);
    const ppo = (result.stdout.match(/ppo\[[^\]]*\]/g) || []).slice(-1)[0] || "";
    run.timing.push({ phase: phase.name, seconds, ppo });
    fs.writeFileSync(doneFile(phase), `${JSON.stringify({ phase: phase.name, seconds, ppo })}\n`);
    console.log(`[recipe] ${phase.name} ${seconds.toFixed(0)}s ${ppo}`);
  });
  if (hashModels() !== modelsBefore) {
    throw new Error("models/ changed during the run: investigate before trusting any result");
  }
  if (options.dryRun) return;
  run.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(options.out, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
}

module.exports = { applySets, validateRecipe, buildPhaseConfig, applyRewardOverrides, withPolicyFeatures, buildTrainerArgs, bankKeyConfig, applyScenarioFocus, focusMultipliers,
  gateScenarios, writeGateBankConfig, plannedBank, runFingerprint, RESUME_MISMATCH };

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`[recipe] ${error.message}\n`);
    process.exit(1);
  });
}
