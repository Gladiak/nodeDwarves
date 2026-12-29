#!/usr/bin/env node
'use strict';

// Single evaluator and promotion gate (STRATEGY.md step T3). Every player is played in-process by
// experiments/challenge_probe.js on the horizons of `ai.evaluation` (8,000 ticks on the eval plan,
// 20,000 ticks on the standard game), a trained policy at its own `stepTicks`, the council at
// `councilStepTicks`. Results are cached per (simulation sources, config, horizon, player content), so
// the council and an unchanged incumbent are played once per game version.
//
//   node scripts/ai/scorecard.js --policy <file> [--against <file>|council] [--out <file>] [--workers <n>, default: auto from the chip]
//   node scripts/ai/scorecard.js --policy <file> --gate [--promote]      (gate vs models/policy_best.json)
//   options for smoke tests: --config <file>, --set <ai.evaluation path>=<json> (e.g. horizons.0.ticks=400)
//
// Gate (ai.evaluation.gate): paired reward per planned tick (`rpp`) of the candidate minus the
// incumbent on the gate horizon must exceed minImprove with a lower bound (lcbZ) above zero, and on the
// guard horizon no metric listed in `guards` may be worse beyond guardZ standard errors: rpp, final
// population and mean population over the second half (`latePop`; upper bound not below zero),
// extinctions and avoidable deaths (lower bound not above zero), as the section 6 protocol of
// STRATEGY.md asks of training changes. In the default `age` mode the gate horizon runs to the first Age end and is
// passed by speed (gate.age: a sooner Age end) or by lives (gate.age.lives: fewer avoidable deaths, E333). With `staged` the gate horizon is played first and the other
// horizons only when the candidate passes its primary test (E51), so a failing candidate costs one
// short horizon. A candidate that passes on these fixed games is replayed with its comparator on
// gate.confirm.games fresh games per gate horizon, seeded from its own content (A4, E56), and is promoted
// only if the same rule (lower bound at confirm.lcbZ) holds there; with confirm.poolGuards the guards are
// judged once, on the fixed and fresh guard-horizon games together (the screen is then the primary test
// alone). Against a champion the candidate must also not be worse than the council on the fixed gate-horizon
// games (gate.councilFloor); while no champion exists, a candidate not clearly better than the council may
// become the first champion when it is not worse on the fixed and fresh games together (gate.baseline, E78).
// The incumbent is the current best policy when it is a v2 policy (has stepTicks), otherwise the council. --promote copies a passing candidate (and its trainer state) to
// models/policy_best.* and writes the scorecard as its meta. Gated verdicts of official evaluations are
// appended to the candidate registry (scripts/ai/ai_registry.js, models/registry.jsonl).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const probe = require(path.join(ROOT, 'experiments', 'challenge_probe.js'));
const registry = require('./ai_registry');
// Avoidable deaths: the reward's causes, hunt and disease included (one definition, E82).
const { AVOIDABLE_CAUSES: AVOIDABLE } = require(path.join(ROOT, 'src', 'ai', 'outcome_reward'));
// Bump when the way games are set up or scored here changes (horizonOptions, gameOutcome): it is part
// of every cache key, like the simulation sources and experiments/challenge_probe.js.
const EVALUATION_VERSION = 4;
// Repository-relative label for files inside the repository, absolute otherwise.
// Guard metrics of the gate and their direction: +1 = higher is better, -1 = lower is better.
const GUARD_DIRECTION = { rpp: 1, pop: 1, latePop: 1, extinctions: -1, avoidable: -1, avoidableRate: -1,
  // The gate's `age` mode (E237): the first Age end (sooner is better), the population over the span both players
  // lived (second half of the common span) and the games whose Age did not end by the cap.
  ageEnd: -1, spanPop: 1, ageMissing: -1 };
// Sampling grid of every evaluation game (ticks): population samples, the second half and the Age mode's series.
const SAMPLE_EVERY = 250;
// Avoidable deaths per 100 dwarf-years the colony lived (E156): a larger colony is judged by the risk each
// dwarf runs, not by its larger head count of deaths. At least one dwarf-year, so a colony lost at once counts.
// NaN for a game without dwarf-years (synthetic or older outcomes), so a rule listing the rate never passes on it.
function avoidableRate(game) {
  return Number.isFinite(game.dwarfYears) ? (100 * game.avoidable) / Math.max(1, game.dwarfYears) : NaN;
}
// Ticks in a game year (the seasons of the config).
function yearTicks(config) {
  const seasons = (config && config.seasons) || {};
  return Math.max(1, Number(seasons.durationTicks || 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
}
const label = (file) => (path.relative(ROOT, file).startsWith('..') ? file : path.relative(ROOT, file));

function parseArgs(argv) {
  const options = { policy: null, against: null, out: null, workers: null, gate: false, promote: false,
    config: null, sets: [], incumbent: path.join(ROOT, 'models', 'policy_best.json') };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--policy') options.policy = path.resolve(next());
    else if (arg === '--against') options.against = next();
    else if (arg === '--out') options.out = path.resolve(next());
    else if (arg === '--workers') options.workers = Number(next());
    else if (arg === '--gate') options.gate = true;
    else if (arg === '--promote') { options.gate = true; options.promote = true; }
    else if (arg === '--incumbent') options.incumbent = path.resolve(next());
    else if (arg === '--config') options.config = path.resolve(next());
    else if (arg === '--set') options.sets.push(next());
    else throw new Error(`Unknown option ${arg}`);
  }
  if (!options.policy) throw new Error('--policy is required');
  if (options.against && options.gate) throw new Error('--against and --gate are exclusive (the gate picks the incumbent)');
  return options;
}

// Effective evaluation settings: ai.evaluation plus --set overrides (JSON values).
function evaluationSettings(config, sets = []) {
  const settings = JSON.parse(JSON.stringify((config.ai && config.ai.evaluation) || {}));
  // Scenario catalog names, for validation only (not enumerable: never part of a digest or a card).
  Object.defineProperty(settings, 'catalog', { value: (config.scenarios || []).map((entry) => entry && entry.name), enumerable: false });
  for (const entry of sets) {
    const index = entry.indexOf('=');
    if (index <= 0) throw new Error(`--set expects path=value, got ${entry}`);
    const keys = entry.slice(0, index).split('.');
    let value = entry.slice(index + 1);
    try { value = JSON.parse(value); } catch (error) { /* keep raw string */ }
    let node = settings;
    for (const key of keys.slice(0, -1)) node = node[key];
    node[keys[keys.length - 1]] = value;
  }
  validateSettings(settings);
  return settings;
}

// Refuse incomplete or out-of-range evaluation settings instead of guessing.
function validateSettings(settings) {
  const positive = (value, name) => {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`ai.evaluation.${name} must be a positive integer`);
  };
  positive(settings.councilStepTicks, 'councilStepTicks');
  positive(settings.rewardEveryTicks, 'rewardEveryTicks');
  if (!Array.isArray(settings.scenarios) || settings.scenarios.length === 0 || settings.scenarios.some((name) => typeof name !== 'string')) {
    throw new Error('ai.evaluation.scenarios must list the eval-plan scenario names');
  }
  if (!Array.isArray(settings.horizons) || settings.horizons.length === 0) throw new Error('ai.evaluation.horizons is empty');
  const names = new Set();
  settings.horizons.forEach((h, i) => {
    if (!h || typeof h.name !== 'string' || names.has(h.name)) throw new Error(`ai.evaluation.horizons.${i}.name missing or duplicated`);
    names.add(h.name);
    if (!['eval', 'standard', 'mixed'].includes(h.plan)) throw new Error(`ai.evaluation.horizons.${i}.plan must be eval, standard or mixed`);
    // A mixed horizon plays the listed scenarios in blocks ('standard' = the npm start game; repeat a name to weight it).
    if (h.plan === 'mixed' && (!Array.isArray(h.scenarios) || h.scenarios.length === 0
        || h.scenarios.some((name) => name !== 'standard' && !settings.catalog.includes(name)))) {
      throw new Error(`ai.evaluation.horizons.${i}.scenarios must list catalog scenarios or "standard"`);
    }
    positive(h.ticks, `horizons.${i}.ticks`);
    positive(h.games, `horizons.${i}.games`);
    positive(h.seedBase, `horizons.${i}.seedBase`);
  });
  const gate = settings.gate || {};
  if (!names.has(gate.horizon) || !names.has(gate.guardHorizon)) throw new Error('ai.evaluation.gate horizons must name configured horizons');
  for (const key of ['minImprove', 'lcbZ', 'guardZ']) {
    if (!Number.isFinite(gate[key]) || gate[key] < 0) throw new Error(`ai.evaluation.gate.${key} must be a number >= 0`);
  }
  if (!Number.isInteger(gate.seedRound) || gate.seedRound < 0) throw new Error('ai.evaluation.gate.seedRound must be an integer >= 0');
  const confirm = gate.confirm;
  if (!confirm || typeof confirm.enabled !== 'boolean') throw new Error('ai.evaluation.gate.confirm.enabled must be true or false');
  positive(confirm.games, 'gate.confirm.games');
  if (!Number.isFinite(confirm.lcbZ) || confirm.lcbZ < 0) throw new Error('ai.evaluation.gate.confirm.lcbZ must be a number >= 0');
  if (typeof confirm.poolGuards !== 'boolean') throw new Error('ai.evaluation.gate.confirm.poolGuards must be true or false');
  const long = gate.longPath;
  if (!long || typeof long.enabled !== 'boolean') throw new Error('ai.evaluation.gate.longPath.enabled must be true or false');
  for (const key of ['minImprove', 'lcbZ']) {
    if (!Number.isFinite(long[key]) || long[key] < 0) throw new Error(`ai.evaluation.gate.longPath.${key} must be a number >= 0`);
  }
  if (long.enabled && !confirm.enabled) throw new Error('ai.evaluation.gate.longPath needs gate.confirm (its gain is confirmed on fresh games)');
  // Council floor and baseline promotion (E78): non-inferiority rules over listed metrics at z standard errors.
  for (const name of ['councilFloor', 'baseline']) {
    const rule = gate[name];
    if (!rule || typeof rule.enabled !== 'boolean') throw new Error(`ai.evaluation.gate.${name}.enabled must be true or false`);
    if (!Number.isFinite(rule.z) || rule.z < 0) throw new Error(`ai.evaluation.gate.${name}.z must be a number >= 0`);
    if (!Array.isArray(rule.metrics) || rule.metrics.length === 0 || rule.metrics.some((m) => !(m in GUARD_DIRECTION))
        || new Set(rule.metrics).size !== rule.metrics.length) {
      throw new Error(`ai.evaluation.gate.${name}.metrics must list distinct metrics among ${Object.keys(GUARD_DIRECTION).join(', ')}`);
    }
  }
  if (gate.baseline.enabled && !confirm.enabled) throw new Error('ai.evaluation.gate.baseline needs gate.confirm (it is judged on fixed and fresh games)');
  // Gate mode (E237): `rpp`, the reward per planned tick over a fixed horizon; `age`, the gate horizon played to the first
  // Age end (cap `age.capTicks`) and judged by the efficiency rule of DEVELOPMENT.md section 3.
  if (!['rpp', 'age'].includes(gate.mode)) throw new Error('ai.evaluation.gate.mode must be rpp or age');
  const age = gate.age;
  if (!age || typeof age !== 'object') throw new Error('ai.evaluation.gate.age is missing');
  positive(age.capTicks, 'gate.age.capTicks');
  for (const key of ['minImprove', 'lcbZ', 'guardZ']) {
    if (!Number.isFinite(age[key]) || age[key] < 0) throw new Error(`ai.evaluation.gate.age.${key} must be a number >= 0`);
  }
  for (const key of ['guards', 'councilFloor', 'baseline']) {
    if (!Array.isArray(age[key]) || age[key].length === 0 || age[key].some((m) => !(m in GUARD_DIRECTION)) || new Set(age[key]).size !== age[key].length) {
      throw new Error(`ai.evaluation.gate.age.${key} must list distinct metrics among ${Object.keys(GUARD_DIRECTION).join(', ')}`);
    }
  }
  // The way of lives (E333): fewer avoidable deaths on the long games instead of an earlier Age end.
  const lives = age.lives;
  if (!lives || typeof lives.enabled !== 'boolean') throw new Error('ai.evaluation.gate.age.lives.enabled must be true or false');
  if (!Number.isFinite(lives.lcbZ) || lives.lcbZ < 0) throw new Error('ai.evaluation.gate.age.lives.lcbZ must be a number >= 0');
  for (const key of ['minReduction', 'minPeopleShare']) {
    if (!Number.isFinite(lives[key]) || lives[key] < 0 || lives[key] > 1) throw new Error(`ai.evaluation.gate.age.lives.${key} must be in [0, 1]`);
  }
  if (!Array.isArray(lives.guards) || lives.guards.length === 0 || lives.guards.some((m) => !(m in GUARD_DIRECTION))
      || new Set(lives.guards).size !== lives.guards.length) {
    throw new Error(`ai.evaluation.gate.age.lives.guards must list distinct metrics among ${Object.keys(GUARD_DIRECTION).join(', ')}`);
  }
  if (gate.mode === 'age' && gate.longPath.enabled) throw new Error('ai.evaluation.gate.longPath needs gate.mode rpp');
  if (gate.mode === 'age' && gate.horizon === gate.guardHorizon) throw new Error('ai.evaluation.gate.mode age needs a guard horizon of its own');
  if (typeof settings.staged !== 'boolean') throw new Error('ai.evaluation.staged must be true or false');
  if (typeof settings.rotateScreen !== 'boolean') throw new Error('ai.evaluation.rotateScreen must be true or false');
  // Difficulty tiers of the eval-plan scenarios (report only): every scenario in exactly one tier.
  const tiers = settings.tiers;
  const tiered = tiers && typeof tiers === 'object' && !Array.isArray(tiers) ? Object.values(tiers).flat() : null;
  if (!tiered || Object.values(tiers).some((list) => !Array.isArray(list) || list.length === 0) || 'standard' in tiers
      || tiered.length !== new Set(tiered).size || settings.scenarios.some((name) => !tiered.includes(name))
      || tiered.some((name) => !settings.catalog.includes(name))) {
    throw new Error('ai.evaluation.tiers must put every eval-plan scenario in exactly one named tier');
  }
  if (!Number.isFinite(settings.earlyStopZ)) throw new Error('ai.evaluation.earlyStopZ must be a number');
  if (!Array.isArray(gate.guards) || gate.guards.length === 0 || gate.guards.some((m) => !(m in GUARD_DIRECTION))
      || new Set(gate.guards).size !== gate.guards.length) {
    throw new Error(`ai.evaluation.gate.guards must list distinct metrics among ${Object.keys(GUARD_DIRECTION).join(', ')}`);
  }
}

// Probe options for one horizon. The eval plan plays the real game (endgame on); the standard plan
// uses seeds seedBase * (i + 1) like the headless benchmark series.
function horizonOptions(horizon, settings, configFile, workers) {
  // The score is summed on one fixed grid (`rewardEveryTicks`) for every player, whatever its decision cadence.
  const base = { ticks: horizon.ticks, sampleEvery: SAMPLE_EVERY, workers, stepTicks: settings.councilStepTicks, rewardEvery: settings.rewardEveryTicks,
    config: configFile, quiet: true, plan: horizon.plan, ...(horizon.stopAtAge ? { stopAtAge: true } : {}) };
  if (horizon.plan === 'standard') {
    return { ...base, seeds: Array.from({ length: horizon.games }, (_, i) => horizon.seedBase * (i + 1)).join(','), set: [] };
  }
  if (horizon.plan === 'mixed') {
    return { ...base, seedBase: horizon.seedBase, episodes: horizon.games, scenarios: horizon.scenarios.join(','), set: ['endgame.enabled=true'] };
  }
  return { ...base, seedBase: horizon.seedBase, episodes: horizon.games, set: ['endgame.enabled=true'] };
}

// Seed base of the fixed (screen) games when the comparator is a policy and rotateScreen is on: a pure
// function of the comparator's content, so a champion never defends on the games it was selected on and
// all challengers of one champion share its screen (and its cached games). Kept in [1000001, 1800000],
// away from the configured sets and the confirmation range.
// `round` (gate.seedRound) is raised when the gate's rule changes, so a rule is never judged on the worlds it was
// written after; round 0 keeps the seeds of the first rule.
function screenSeedBase(againstFile, horizonName, round = 0) {
  const content = crypto.createHash('sha256').update(fs.readFileSync(againstFile)).digest('hex');
  const hash = crypto.createHash('sha256').update(`screen|${content}|${horizonName}${round > 0 ? `|round${round}` : ''}`).digest('hex');
  return 1000001 + (parseInt(hash.slice(0, 8), 16) % 800000);
}

// A horizon as it is played: with the gate's `age` mode the gate horizon runs to the first Age end, capped at
// `age.capTicks` (the horizon object enters the cache key, so these games never mix with the fixed-horizon ones).
function playedHorizon(horizon, settings) {
  if (settings.gate.mode !== 'age' || horizon.name !== settings.gate.horizon) return horizon;
  return { ...horizon, ticks: settings.gate.age.capTicks, stopAtAge: true };
}

// Fixed horizons of a scorecard: the configured ones, re-seeded from the comparator with rotateScreen.
function screenHorizons(settings, against) {
  const played = settings.horizons.map((h) => playedHorizon(h, settings));
  if (!settings.rotateScreen || !against || against === 'council') return played.some((h, i) => h !== settings.horizons[i]) ? played : settings.horizons;
  return played.map((h) => ({ ...h, seedBase: screenSeedBase(against, h.name, settings.gate.seedRound) }));
}

// Tier of a scenario name ('standard' is its own group).
function tierOf(name, tiers) {
  if (name === 'standard') return 'standard';
  return Object.keys(tiers).find((tier) => tiers[tier].includes(name)) || 'other';
}

// Per-scenario and per-tier paired comparison of a candidate with another player over the same games.
function breakdown(candidate, other, tiers) {
  const groups = (keyOf) => {
    const out = {};
    candidate.forEach((game, i) => {
      const key = keyOf(game.key.slice(game.key.indexOf(':') + 1));
      (out[key] = out[key] || { a: [], b: [] }).a.push(game);
      out[key].b.push(other[i]);
    });
    return Object.fromEntries(Object.entries(out).map(([key, { a, b }]) => {
      const delta = comparison(a, b);
      return [key, { games: a.length, policy: aggregate(a), other: aggregate(b),
        rpp: { mean: delta.rpp.mean, se: delta.rpp.se }, pop: { mean: delta.pop.mean, se: delta.pop.se },
        latePop: { mean: delta.latePop.mean, se: delta.latePop.se }, avoidable: { mean: delta.avoidable.mean, se: delta.avoidable.se } }];
    }));
  };
  // Tiers in their configured order (easy -> hard), the standard game last.
  const order = [...Object.keys(tiers), 'standard', 'other'];
  const byTier = groups((name) => tierOf(name, tiers));
  return { byTier: Object.fromEntries(Object.entries(byTier).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))),
    byScenario: groups((name) => name) };
}

// Content hash of everything a cached result depends on: simulation and evaluator sources, the
// configuration, the horizon and the player's own content.
let sourceHash = null;
function sourcesDigest() {
  if (sourceHash) return sourceHash;
  const hash = crypto.createHash('sha256');
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) hash.update(path.relative(ROOT, full)).update(fs.readFileSync(full));
    }
  };
  walk(path.join(ROOT, 'src'));
  hash.update(fs.readFileSync(path.join(ROOT, 'experiments', 'challenge_probe.js'))).update(`scorecard:${EVALUATION_VERSION}`);
  sourceHash = hash.digest('hex');
  return sourceHash;
}

function playerDigest(player) {
  if (player === 'default') return 'council';
  return crypto.createHash('sha256').update(fs.readFileSync(player.slice('policy:'.length))).digest('hex');
}

// Config text of the cache key: the file without the training recipe, the ai:train loop settings and
// the evaluation's decision and labelling settings (gate rule, staging, cache folder, tiers, screen
// rotation, the horizon list whose entries enter the key one by one), which no evaluated game reads,
// so tuning them keeps the cached council and incumbent games.
function cacheConfigText(text) {
  const config = JSON.parse(text);
  if (config.ai && config.ai.training) {
    delete config.ai.training.recipe;
    delete config.ai.training.loop;
  }
  if (config.ai && config.ai.evaluation) {
    // The horizon itself (plan, seeds, scenarios) is part of every cache key; tiers only label results.
    for (const key of ['gate', 'staged', 'earlyStopZ', 'cacheDir', 'tiers', 'rotateScreen', 'horizons']) delete config.ai.evaluation[key];
  }
  return JSON.stringify(config);
}

function cacheKey(player, horizon, settings, configText) {
  return crypto.createHash('sha256').update(JSON.stringify({
    sources: sourcesDigest(), node: require('./hardware').nodeMajor(), config: crypto.createHash('sha256').update(configText).digest('hex'),
    // The Node.js major enters the key: V8's Math.pow differs in the last digit between majors (E89).
    // The evaluation settings games are played or scored with enter the key as the run uses them (--set
    // included), not as the file holds them, so an experimental setting never reads official games (E83).
    horizon, councilStepTicks: settings.councilStepTicks, rewardEveryTicks: settings.rewardEveryTicks, player: playerDigest(player),
  })).digest('hex').slice(0, 32);
}

// Compact per-game outcome kept in the cache and the scorecard.
// `years`: the planned horizon in game years; the dwarf-years lived are the whole-game mean population times it.
function gameOutcome(summary, years = null, horizon = null) {
  const dwarfYears = Number.isFinite(years) && Number.isFinite(summary.mean_pop) ? summary.mean_pop * years : null;
  const outcome = { key: `${summary.seed}:${summary.scenario}`, pop: summary.final_pop, latePop: summary.mean_pop_second_half,
    extinct: summary.extinction_tick !== null,
    avoidable: AVOIDABLE.reduce((s, k) => s + Number((summary.deaths || {})[k] || 0), 0), rpp: summary.outcome_score,
    ...(dwarfYears !== null ? { dwarfYears } : {}) };
  if (!horizon || !horizon.stopAtAge || !Array.isArray(summary.pop_series)) return outcome;
  // Played to the first Age end: the second half and the dwarf-years are the game's own span (the sampling grid up to
  // its Age end, or zeros to the cap after an extinction), not the planned cap's; `rpp` stays per planned tick.
  const series = summary.pop_series;
  const mean = (xs) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0);
  const spanYears = Number.isFinite(years) ? (years * series.length * SAMPLE_EVERY) / horizon.ticks : null;
  return { ...outcome, latePop: mean(series.slice(Math.floor(series.length / 2))),
    ...(spanYears !== null ? { dwarfYears: mean(series) * spanYears } : {}),
    ageEnd: summary.age_end_tick, cap: horizon.ticks, series };
}

// Play one player on one horizon (or read it from the cache). Returns per-game outcomes in task order.
async function playHorizon(player, horizon, settings, context) {
  const key = cacheKey(player, horizon, settings, context.configText);
  const file = path.join(context.cacheDir, `${key}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).games;
  // Cost of the evaluation (A6): games actually played, not read from the cache.
  if (context.cost) context.cost.plannedTicks += horizon.ticks * horizon.games;
  const options = { ...horizonOptions(horizon, settings, context.configFile, context.workers), players: player };
  const tasks = probe.buildTasks(options, context.config);
  const started = Date.now();
  const years = horizon.ticks / yearTicks(context.config);
  // Resume: every game is kept in `<key>.parts/` as it ends, so an interrupted evaluation plays only the games it
  // had not finished (games are independent; the same key, the same games).
  const parts = `${file}.parts`;
  const partFile = (i) => path.join(parts, `${i}.json`);
  const outcomes = tasks.map((task, i) => (fs.existsSync(partFile(i)) ? JSON.parse(fs.readFileSync(partFile(i), 'utf8')) : null));
  const missing = tasks.filter((task, i) => outcomes[i] === null);
  if (missing.length < tasks.length) console.log(`[scorecard] resuming: ${tasks.length - missing.length}/${tasks.length} games already played`);
  const index = (e) => tasks.findIndex((t) => t.seed === e.seed && t.scenario === e.scenario);
  fs.mkdirSync(parts, { recursive: true });
  await probe.runPool(missing, options, (episode) => {
    const i = index(episode);
    outcomes[i] = gameOutcome(episode.summary, years, horizon);
    const tmp = `${partFile(i)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(outcomes[i])}\n`);
    fs.renameSync(tmp, partFile(i));
  });
  const games = outcomes;
  if (games.some((game) => game === null)) throw new Error(`${horizon.name}: a game ended without its outcome`);
  console.log(`[scorecard] ${horizon.name} ${player === 'default' ? 'council' : label(player.slice(7))}: `
    + `${games.length} games in ${Math.round((Date.now() - started) / 1000)}s`);
  fs.mkdirSync(context.cacheDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ player: playerDigest(player), horizon, games })}\n`);
  fs.renameSync(tmp, file);
  fs.rmSync(parts, { recursive: true, force: true });
  return games;
}

// Per-game outcomes of one player ('council' or a policy file) on one horizon, through the scorecard
// cache (played when missing). Used by the training-scenario focus of scripts/ai/train_recipe.js.
// Evaluation workers of this machine: `ai.training.recipe.workers` of config.json ("auto": from the chip,
// scripts/ai/hardware.js; a number as given). Worker counts change speed only, never results.
function evaluationWorkers() {
  const recipe = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')).ai.training.recipe;
  return require('./hardware').resolveWorkers(recipe.workers, 'evaluation', recipe.autoWorkers);
}

async function playerGames(player, horizon, { configFile = null, workers = null } = {}) {
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const resolvedConfig = configFile || path.join(ROOT, 'config.json');
  const config = loadConfig(resolvedConfig);
  const settings = evaluationSettings(config);
  const context = { config, configFile: resolvedConfig, configText: cacheConfigText(fs.readFileSync(resolvedConfig, 'utf8')), workers: workers || evaluationWorkers(),
    cacheDir: path.resolve(ROOT, settings.cacheDir) };
  return playHorizon(player === 'council' ? 'default' : `policy:${path.resolve(player)}`, horizon, settings, context);
}

// Paired statistics of a - b over the same games.
function paired(a, b) {
  const d = a.map((x, i) => x - b[i]);
  const n = d.length;
  const mean = d.reduce((s, x) => s + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
  const se = sd / Math.sqrt(n);
  return { mean, se, z: se > 0 ? mean / se : 0, wins: d.filter((x) => x > 0).length, n };
}
const average = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

// Age end of a game played to it, the cap when its Age did not end (an extinct colony's Age never ends).
const ageEndOf = (g) => (Number.isFinite(g.ageEnd) ? g.ageEnd : g.cap);
const playedToAge = (games) => games.length > 0 && games.every((g) => Array.isArray(g.series));

function aggregate(games) {
  return { pop: average(games.map((g) => g.pop)), latePop: average(games.map((g) => g.latePop)), rpp: average(games.map((g) => g.rpp)),
    avoidable: average(games.map((g) => g.avoidable)), avoidableRate: average(games.map(avoidableRate)),
    extinctions: games.filter((g) => g.extinct).length, games: games.length,
    ...(playedToAge(games) ? { ageEnd: average(games.map(ageEndOf)), ageMissing: games.filter((g) => !Number.isFinite(g.ageEnd)).length } : {}) };
}

// Mean population over the second half of the span both games lived (their common sampling grid): an earlier Age
// end is not marked down for the small new Age it would have started (E236).
function commonSpanPop(a, b) {
  const n = Math.min(a.series.length, b.series.length);
  const half = (series) => series.slice(Math.floor(n / 2), n);
  return [average(half(a.series)), average(half(b.series))];
}

// Ratio of two means; two zeros are level.
const ratio = (x, y) => (y === 0 && x === 0 ? 1 : x / y);

// Paired candidate-minus-other deltas per game: final and second-half population, rpp, extinction (1/0),
// avoidable deaths.
function comparison(a, b) {
  const pair = (value) => paired(a.map(value), b.map(value));
  const base = { pop: pair((g) => g.pop), latePop: pair((g) => g.latePop), rpp: pair((g) => g.rpp),
    extinctions: pair((g) => (g.extinct ? 1 : 0)),
    avoidable: pair((g) => g.avoidable), avoidableRate: pair(avoidableRate) };
  if (!playedToAge(a) || !playedToAge(b)) return base;
  const span = a.map((game, i) => commonSpanPop(game, b[i]));
  return { ...base, ageEnd: pair(ageEndOf), ageMissing: pair((g) => (Number.isFinite(g.ageEnd) ? 0 : 1)),
    spanPop: paired(span.map(([x]) => x), span.map(([, y]) => y)),
    // Candidate over other, ratios of the means: the people over the common span and the avoidable deaths per 100 dwarf-years.
    share: { people: ratio(average(span.map(([x]) => x)), average(span.map(([, y]) => y))),
      avoidableRate: ratio(average(a.map(avoidableRate)), average(b.map(avoidableRate))) } };
}

// Gate decision on the scorecard of a candidate against the incumbent.
// A guard metric is "worse beyond guardZ SE" when even its most favourable bound is on the wrong side:
// upper bound below zero for higher-is-better metrics, lower bound above zero for lower-is-better ones.
// Primary test of the gate on the gate horizon: rpp delta >= minImprove with its lower bound above zero.
function primaryTest(entry, gate) {
  if (gate.mode === 'age') return agePrimaryTest(entry, gate);
  const primary = entry.vsAgainst.rpp;
  const lower = primary.mean - gate.lcbZ * primary.se;
  const reasons = [];
  if (primary.mean < gate.minImprove) reasons.push(`${gate.horizon} rpp delta ${primary.mean.toFixed(4)} < minImprove ${gate.minImprove}`);
  if (lower <= 0) reasons.push(`${gate.horizon} rpp lower bound ${lower.toFixed(4)} <= 0`);
  return { lower, reasons };
}

// Primary test of the `age` mode on the gate horizon, passed by one of two ways (`gate.ways` limits them: the fresh games
// are judged by the way that passed the fixed ones, so two ways do not double the lucky promotions). `lower` is always the
// speed way's bound in ticks, `ways` the ways passed, `guards` those of the way that passed (the speed way's when none did).
function agePrimaryTest(entry, gate) {
  if (!entry.vsAgainst.ageEnd) return { lower: -Infinity, reasons: [`${gate.horizon} not played to the Age end`], ways: [] };
  const allowed = gate.ways || ['speed', 'lives'];
  const speed = speedTest(entry.vsAgainst, gate);
  const tests = {};
  if (allowed.includes('speed')) tests.speed = speed;
  if (allowed.includes('lives') && gate.age.lives.enabled) tests.lives = livesTest(entry.vsAgainst, gate);
  const ways = Object.keys(tests).filter((way) => tests[way].reasons.length === 0);
  if (ways.length) return { lower: speed.lower, reasons: [], guards: tests[ways[0]].guards, ways };
  const reasons = Object.entries(tests).flatMap(([way, test]) => test.reasons.map((reason) => (way === 'lives' ? `lives: ${reason}` : reason)));
  return { lower: speed.lower, reasons, guards: (tests.speed || tests.lives || speed).guards, ways };
}

// The way of speed (E237), the efficiency rule of DEVELOPMENT.md section 3: the first Age end sooner by at least
// age.minImprove ticks with its upper bound (age.lcbZ, or confirm.lcbZ on fresh games) below zero, and none of age.guards
// worse beyond age.guardZ (the common-span population, extinctions, Ages not ended). `lower` is the gain's lower bound in
// ticks (minus the Age end's upper bound), so it reads like the rpp mode's.
function speedTest(cmp, gate) {
  const reasons = [];
  const delta = cmp.ageEnd;
  const lcbZ = gate.confirmLcbZ !== undefined ? gate.confirmLcbZ : gate.age.lcbZ;
  const lower = -(delta.mean + lcbZ * delta.se);
  if (-delta.mean < gate.age.minImprove) reasons.push(`${gate.horizon} Age end ${delta.mean.toFixed(0)} ticks, short of ${gate.age.minImprove} sooner`);
  if (lower <= 0) reasons.push(`${gate.horizon} Age end upper bound ${(-lower).toFixed(0)} ticks >= 0`);
  const guards = notWorseTest(cmp, gate.age.guards, gate.age.guardZ, gate.horizon);
  return { lower, reasons: [...reasons, ...guards.reasons], guards: guards.guards };
}

// The way of lives (E333): over the long games, famines and falls included, fewer avoidable deaths per 100 dwarf-years with
// the upper bound (lives.lcbZ, or confirm.lcbZ on fresh games) below zero and at least lives.minReduction of the
// comparator's; none of lives.guards worse beyond age.guardZ (the Age end among them); the people over the common span at
// least lives.minPeopleShare of the comparator's, so safety is not bought by hardly growing.
function livesTest(cmp, gate) {
  const { lives } = gate.age;
  const reasons = [];
  const delta = cmp.avoidableRate;
  const upper = delta.mean + (gate.confirmLcbZ !== undefined ? gate.confirmLcbZ : lives.lcbZ) * delta.se;
  // Written so that a missing rate (NaN) fails.
  if (!(cmp.share.avoidableRate <= 1 - lives.minReduction)) {
    reasons.push(`${gate.horizon} avoidable deaths per 100 dwarf-years ${(100 * cmp.share.avoidableRate).toFixed(0)}% of the comparator's, `
      + `above ${(100 * (1 - lives.minReduction)).toFixed(0)}%`);
  }
  if (!(upper < 0)) reasons.push(`${gate.horizon} avoidable deaths per 100 dwarf-years upper bound ${upper.toFixed(2)} >= 0`);
  if (!(cmp.share.people >= lives.minPeopleShare)) {
    reasons.push(`${gate.horizon} people over the common span ${(100 * cmp.share.people).toFixed(0)}% of the comparator's, `
      + `below ${(100 * lives.minPeopleShare).toFixed(0)}%`);
  }
  const guards = notWorseTest(cmp, lives.guards, gate.age.guardZ, gate.horizon);
  return { reasons: [...reasons, ...guards.reasons], guards: guards.guards };
}

function gateDecision(horizons, gate) {
  const first = primaryTest(horizons[gate.horizon], gate);
  const { lower, reasons } = first;
  const guards = { ...(first.guards || {}) };
  if (!horizons[gate.guardHorizon]) {
    reasons.push(`${gate.guardHorizon} not played (staged evaluation stops after a failed ${gate.horizon} test)`);
    return { pass: false, lowerBound: lower, guards, reasons, ways: first.ways };
  }
  for (const metric of gate.guards) {
    const delta = horizons[gate.guardHorizon].vsAgainst[metric];
    const direction = GUARD_DIRECTION[metric];
    // Rounded so that a bound of exactly zero (e.g. 3/32 - 1 x 3/32) is not lost to float residue.
    const bound = Math.round((delta.mean + direction * gate.guardZ * delta.se) * 1e9) / 1e9;
    const ok = direction > 0 ? bound >= 0 : bound <= 0;
    guards[metric] = { mean: delta.mean, se: delta.se, bound, ok };
    if (!ok) {
      reasons.push(`${gate.guardHorizon} ${metric} worse beyond ${gate.guardZ} SE: delta ${delta.mean.toFixed(4)}, `
        + `${direction > 0 ? 'upper' : 'lower'} bound ${bound.toFixed(4)} ${direction > 0 ? '< 0' : '> 0'}`);
    }
  }
  return { pass: reasons.length === 0, lowerBound: lower, guards, reasons, ways: first.ways };
}

// Non-inferiority test of a paired comparison (E78): every listed metric must keep its most favourable
// bound at z standard errors on the right side (upper bound not below zero for higher-is-better metrics,
// lower bound not above zero for lower-is-better ones). Results are keyed `<where>:<metric>`.
function notWorseTest(cmp, metrics, z, where) {
  const guards = {};
  const reasons = [];
  for (const metric of metrics) {
    const delta = cmp[metric];
    const direction = GUARD_DIRECTION[metric];
    const bound = Math.round((delta.mean + direction * z * delta.se) * 1e9) / 1e9;
    const ok = direction > 0 ? bound >= 0 : bound <= 0;
    guards[`${where}:${metric}`] = { mean: delta.mean, se: delta.se, bound, ok };
    if (!ok) {
      reasons.push(`${where} ${metric} worse beyond ${z} SE: delta ${delta.mean.toFixed(4)}, `
        + `${direction > 0 ? 'upper' : 'lower'} bound ${bound.toFixed(4)} ${direction > 0 ? '< 0' : '> 0'}`);
    }
  }
  return { pass: reasons.length === 0, guards, reasons };
}

// Council floor (E78): a candidate judged against a champion must also be no worse than the council on
// the fixed gate-horizon games (always played, the council from the cache), so champions cannot drift
// below the hand-written rules one noisy step at a time. Null when the rule is off.
function councilFloorDecision(gate, entry) {
  if (!gate.councilFloor.enabled) return null;
  const metrics = gate.mode === 'age' ? gate.age.councilFloor : gate.councilFloor.metrics;
  return notWorseTest(entry.vsCouncil, metrics, gate.councilFloor.z, `${gate.horizon} vs council`);
}

// Baseline promotion (E78): while the council is the comparator (no champion yet), a candidate that is not
// clearly better may still become the first champion when it is not worse than the council on the gate
// horizon over the fixed and fresh games together (`baseline.metrics` at `baseline.z`) and keeps the
// guard-horizon guards over the fixed and fresh guard games together. `stage` names what is missing or
// decided: primary (fresh gate games), guards. Pure on its inputs (null = not played).
function baselineDecision(gate, { pooledPrimary, pooledGuard }) {
  const base = gate.baseline;
  if (!pooledPrimary) return { pass: false, reasons: [`fresh ${gate.horizon} not played`], stage: 'primary', guards: {} };
  const primary = notWorseTest(pooledPrimary.vsAgainst, gate.mode === 'age' ? gate.age.baseline : base.metrics, base.z, gate.horizon);
  if (!primary.pass || gate.guardHorizon === gate.horizon) return { ...primary, stage: 'primary' };
  if (!pooledGuard) return { pass: false, reasons: [`fresh ${gate.guardHorizon} not played`], stage: 'guards', guards: primary.guards };
  const guard = notWorseTest(pooledGuard.vsAgainst, gate.guards, gate.guardZ, gate.guardHorizon);
  return { pass: guard.pass, reasons: guard.reasons, stage: 'guards', guards: { ...primary.guards, ...guard.guards } };
}

// Seed base of the confirmation games of one candidate on one horizon (step A4): a pure function of the
// candidate's content, so every candidate meets games no earlier candidate was selected on, and a rerun
// of the same candidate replays (and reads from the cache) the same games. Kept in [200001, 1000000],
// away from the fixed gate sets (eval plan 100000+, standard plan 101 x (i + 1)).
function confirmSeedBase(policyFile, horizonName, round = 0) {
  const content = crypto.createHash('sha256').update(fs.readFileSync(policyFile)).digest('hex');
  const hash = crypto.createHash('sha256').update(`confirm|${content}|${horizonName}${round > 0 ? `|round${round}` : ''}`).digest('hex');
  return 200001 + (parseInt(hash.slice(0, 8), 16) % 800000);
}

// Confirmation horizons of a candidate: the gate and guard horizons with confirm.games fresh games each.
function confirmHorizons(policyFile, settings) {
  const { gate } = settings;
  const names = [...new Set([gate.horizon, gate.guardHorizon])];
  return names.map((name) => {
    const horizon = playedHorizon(settings.horizons.find((h) => h.name === name), settings);
    return { ...horizon, games: gate.confirm.games, seedBase: confirmSeedBase(policyFile, name, gate.seedRound) };
  });
}

// True when the guards are judged once on the fixed and fresh guard-horizon games together (A4, E56).
const poolsGuards = (gate) => gate.confirm.enabled && gate.confirm.poolGuards && gate.horizon !== gate.guardHorizon;

// Screen on the fixed games. With pooled guards the screen is the primary test alone: the fixed
// guard-horizon games are played only after the gain holds on fresh games, and judged together with the
// fresh guard-horizon games in a single guard test.
function screenDecision(horizons, gate) {
  if (!poolsGuards(gate)) return gateDecision(horizons, gate);
  const { lower, reasons, ways } = primaryTest(horizons[gate.horizon], gate);
  return { pass: reasons.length === 0, lowerBound: lower, guards: {}, reasons, ways };
}

// Guard horizon over the fixed and the fresh games together (paired per game, comparator = incumbent or council).
function pooledHorizon(fixed, fresh, tiers) {
  const policy = [...fixed.outcomes.policy, ...fresh.outcomes.policy];
  const other = [...(fixed.outcomes.against || fixed.outcomes.council), ...fresh.outcomes.against];
  return { plan: fresh.plan, ticks: fresh.ticks, pooled: { fixed: fixed.outcomes.policy.length, fresh: fresh.outcomes.policy.length },
    policy: aggregate(policy), against: aggregate(other), vsAgainst: comparison(policy, other),
    breakdown: tiers ? breakdown(policy, other, tiers) : null };
}

// Final verdict from the screen (fixed games) and the confirmation decision (primary test with confirm.lcbZ
// on fresh games; guards on fresh games, or on fixed + fresh games with poolGuards). Without a passing
// screen or with confirmation off, the screen decides.
function combineDecision(screen, confirmation) {
  if (!confirmation) return { ...screen, screenPass: screen.pass, confirm: null };
  return { pass: screen.pass && confirmation.pass, lowerBound: screen.lowerBound, ways: confirmation.ways,
    guards: Object.keys(screen.guards).length ? screen.guards : confirmation.guards,
    reasons: confirmation.reasons.map((reason) => `confirm: ${reason}`), screenPass: screen.pass, confirm: confirmation };
}

// Load a policy file and require the cadence the evaluator plays it at.
function requireV2Policy(file) {
  const policy = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Number.isInteger(policy.stepTicks) || policy.stepTicks <= 0) {
    throw new Error(`${label(file)} has no stepTicks: only policies from scripts/ai/train_recipe.js can be scored`);
  }
  require(path.join(ROOT, 'src', 'ai', 'policy')).loadPolicy(file); // throws on any other non-v2 shape
  return policy;
}

function isV2Policy(file) {
  if (!fs.existsSync(file)) return false;
  try { requireV2Policy(file); return true; } catch (error) { return false; }
}

// Play a candidate and its comparator on the confirmation horizons (the gate horizon first; the guard
// horizon only when the gain holds there) and decide with confirm.lcbZ, the guards on the fixed and fresh
// games together when poolGuards is on. The council is not replayed.
// Play (once) a candidate and its comparator on the fresh confirmation games of one horizon; `store`
// ({ seeds, horizons }) is shared by the short-game confirmation and the long-game path.
async function playFresh(policy, otherPlayer, settings, context, store, name) {
  if (store.horizons[name]) return store.horizons[name];
  const horizon = confirmHorizons(policy, settings).find((h) => h.name === name);
  store.seeds[name] = horizon.seedBase;
  const candidate = await playHorizon(`policy:${policy}`, { ...horizon, name: `${horizon.name}-confirm` }, settings, context);
  const other = await playHorizon(otherPlayer, { ...horizon, name: `${horizon.name}-confirm` }, settings, context);
  store.horizons[name] = { plan: horizon.plan, ticks: horizon.ticks, seedBase: horizon.seedBase, policy: aggregate(candidate),
    against: aggregate(other), vsAgainst: comparison(candidate, other), outcomes: { policy: candidate, against: other },
    breakdown: breakdown(candidate, other, settings.tiers) };
  return store.horizons[name];
}

async function playConfirmation(policy, otherPlayer, settings, context, fixedHorizons, ensureFixed = async () => {},
  store = { seeds: {}, horizons: {} }, ways = undefined) {
  const rule = { ...settings.gate, ways, lcbZ: settings.gate.confirm.lcbZ, confirmLcbZ: settings.gate.confirm.lcbZ };
  const skipped = [];
  for (const horizon of confirmHorizons(policy, settings)) {
    if (horizon.name !== rule.horizon && primaryTest(store.horizons[rule.horizon], rule).reasons.length) {
      store.seeds[horizon.name] = horizon.seedBase;
      skipped.push(horizon.name);
      continue;
    }
    // A deferred fixed guard horizon is played now, only for a candidate whose gain held on fresh games.
    if (horizon.name !== rule.horizon) await ensureFixed(horizon.name);
    await playFresh(policy, otherPlayer, settings, context, store, horizon.name);
  }
  const horizons = Object.fromEntries(Object.entries(store.horizons).filter(([name]) => !skipped.includes(name)));
  const guard = rule.guardHorizon;
  const pooled = poolsGuards(rule) && horizons[guard] ? pooledHorizon(fixedHorizons[guard], horizons[guard], settings.tiers) : null;
  const decision = gateDecision(pooled ? { ...horizons, [guard]: pooled } : horizons, rule);
  return { seeds: store.seeds, horizons, pooled, skipped, decision };
}

// Long-game path (A6): a candidate that is not clearly better at 8k may still be promoted when it is
// clearly better at the guard horizon. Stages, each stopping at the first failure: not worse at 8k on
// the fixed games (upper bound at guardZ not below zero); 20k gain >= longPath.minImprove with its lower
// bound (longPath.lcbZ) above zero on the fixed 20k games; the same gain at confirm.lcbZ on fresh 20k
// games; then 8k reward per tick not worse beyond guardZ over the fixed and fresh 8k games together, and
// the other 20k guards over the fixed and fresh 20k games together. Pure on its inputs (null = not played).
function longPathDecision(gate, { fixed8, fixed20, fresh20, pooled8, pooled20 }) {
  const long = gate.longPath;
  const g20 = gate.guardHorizon;
  const notWorse = (delta) => Math.round((delta.mean + gate.guardZ * delta.se) * 1e9) / 1e9 >= 0;
  // `stage` names the test that decided (or is waiting for games): fixed8, fixed20, fresh20, guards.
  const result = (pass, reasons, stage, extra = {}) => ({ pass, reasons, stage, ...extra });
  if (!notWorse(fixed8.vsAgainst.rpp)) return result(false, [`${gate.horizon} rpp worse beyond ${gate.guardZ} SE on the fixed games`], 'fixed8');
  if (!fixed20) return result(false, [`${g20} not played`], 'fixed20');
  const screen = primaryTest(fixed20, { ...gate, horizon: g20, minImprove: long.minImprove, lcbZ: long.lcbZ });
  if (screen.reasons.length) return result(false, screen.reasons, 'fixed20', { lowerBound: screen.lower });
  if (!fresh20) return result(false, [`fresh ${g20} not played`], 'fresh20', { lowerBound: screen.lower });
  const confirm = primaryTest(fresh20, { ...gate, horizon: `fresh ${g20}`, minImprove: long.minImprove, lcbZ: gate.confirm.lcbZ });
  if (confirm.reasons.length) return result(false, confirm.reasons, 'fresh20', { lowerBound: screen.lower, confirmLowerBound: confirm.lower });
  const bounds = { lowerBound: screen.lower, confirmLowerBound: confirm.lower };
  // The other 20k guards first (their games are all played by now), the fresh 8k games only if they hold.
  if (!pooled20) return result(false, [`${g20} guards not judged`], 'guards20', bounds);
  const others = gateDecision({ [gate.horizon]: { vsAgainst: { rpp: { mean: 1, se: 0 } } }, [g20]: pooled20 },
    { ...gate, minImprove: 0, lcbZ: 0, guards: gate.guards.filter((m) => m !== 'rpp') });
  const guards = { ...others.guards };
  if (others.reasons.length) return result(false, others.reasons, 'guards20', { ...bounds, guards });
  if (!pooled8) return result(false, [`fresh ${gate.horizon} not played`], 'guards8', { ...bounds, guards });
  const d = pooled8.vsAgainst.rpp;
  guards[`${gate.horizon}:rpp`] = { mean: d.mean, se: d.se, bound: Math.round((d.mean + gate.guardZ * d.se) * 1e9) / 1e9, ok: notWorse(d) };
  const reasons = notWorse(d) ? [] : [`${gate.horizon} rpp worse beyond ${gate.guardZ} SE over the fixed and fresh games`];
  return result(reasons.length === 0, reasons, 'guards8', { ...bounds, guards });
}

// Score `policy` against the council and an optional second player on every horizon.
// With `gate` (an incumbent or the council in `against`) it also decides the gate: a candidate that
// passes on the fixed games is replayed against the same comparator on fresh games of its own (A4) and
// is promoted only if the gain holds there; card.gate holds the final verdict, card.confirm the games.
// Lineage score of a candidate (E250): its gain against the champion on the gate horizon over the fixed and its own
// fresh games together (paired per game), lower bound at the gate's lcbZ, with the gate's guards on the same games.
// The training loop keeps the best candidate of its line by this score and continues from it; `ok` when the gain's
// lower bound is above zero and no guard is worse. The way of speed alone: a candidate that passes the gate by the way
// of lives leads the line as the new champion. Pure on its inputs.
function lineageDecision(gate, pooled) {
  const rule = { ...gate, minImprove: 0, age: { ...gate.age, minImprove: 0 }, ways: ['speed'] };
  const { lower, reasons, guards = {} } = primaryTest(pooled, rule);
  const delta = gate.mode === 'age' ? pooled.vsAgainst.ageEnd : pooled.vsAgainst.rpp;
  return { ok: reasons.length === 0, lower, mean: delta ? delta.mean : null, se: delta ? delta.se : null,
    spanPop: pooled.vsAgainst.spanPop ? pooled.vsAgainst.spanPop.mean : null, guards, reasons,
    games: pooled.pooled };
}

async function scorecard({ policy, against = null, configFile = null, sets = [], workers = null, gate = false, lineage = false }) {
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const resolvedConfig = configFile || path.join(ROOT, 'config.json');
  const config = loadConfig(resolvedConfig);
  const settings = evaluationSettings(config, sets);
  requireV2Policy(policy);
  if (against && against !== 'council') requireV2Policy(against);
  const context = { config, configFile: resolvedConfig, configText: cacheConfigText(fs.readFileSync(resolvedConfig, 'utf8')), workers: workers || evaluationWorkers(),
    cacheDir: path.resolve(ROOT, settings.cacheDir), cost: { plannedTicks: 0 } };
  const started = Date.now();
  const againstPlayer = against && against !== 'council' ? `policy:${against}` : null;
  const horizons = {};
  // Staged evaluation plays the gate horizon first and stops when the candidate fails its primary test.
  const staged = settings.staged && Boolean(against);
  const fixed = screenHorizons(settings, against);
  const ordered = staged
    ? [...fixed].sort((a, b) => (b.name === settings.gate.horizon) - (a.name === settings.gate.horizon))
    : fixed;
  const skipped = [];
  let stop = false;
  // With pooled guards the fixed guard horizon waits for the fresh gate-horizon test (both short tests
  // first): a candidate whose gain does not hold on fresh games never plays its 20k games.
  const deferGuards = gate && staged && poolsGuards(settings.gate);
  const deferred = new Set();
  const playFixed = async (horizon) => {
    const council = await playHorizon('default', horizon, settings, context);
    const candidate = await playHorizon(`policy:${policy}`, horizon, settings, context);
    const entry = { plan: horizon.plan, ticks: horizon.ticks, council: aggregate(council), policy: aggregate(candidate),
      vsCouncil: comparison(candidate, council) };
    entry.outcomes = { council, policy: candidate };
    if (againstPlayer) {
      const other = await playHorizon(againstPlayer, horizon, settings, context);
      entry.against = aggregate(other);
      entry.vsAgainst = comparison(candidate, other);
      entry.outcomes.against = other;
    } else if (against === 'council') {
      entry.vsAgainst = entry.vsCouncil;
    }
    entry.seedBase = horizon.seedBase;
    entry.breakdown = breakdown(candidate, entry.outcomes.against || council, settings.tiers);
    horizons[horizon.name] = entry;
    return entry;
  };
  for (const horizon of ordered) {
    if (stop) { skipped.push(horizon.name); continue; }
    if (deferGuards && horizon.name !== settings.gate.horizon) { deferred.add(horizon.name); continue; }
    const entry = await playFixed(horizon);
    if (staged && horizon.name === settings.gate.horizon && primaryTest(entry, settings.gate).reasons.length) {
      stop = true;
    }
  }
  // Play a fixed horizon the staged order left out (deferred guards, or skipped after a failed 8k screen
  // when the long-game path needs it); a horizon already played is kept.
  const ensureFixed = async (name) => {
    if (horizons[name]) return;
    deferred.delete(name);
    if (skipped.includes(name)) skipped.splice(skipped.indexOf(name), 1);
    await playFixed(fixed.find((h) => h.name === name));
  };
  // Official = the horizons and gate rule of config.json's ai.evaluation: only those verdicts enter the registry.
  const official = path.resolve(resolvedConfig) === path.join(ROOT, 'config.json')
    && registry.settingsDigest(settings) === registry.settingsDigest(evaluationSettings(config));
  const card = { policy: label(policy), against: against ? (against === 'council' ? 'council' : label(against)) : null,
    settings, sources: sourcesDigest(), node: require('./hardware').nodeMajor(), horizons, skipped, official,
    screenSeeds: !settings.rotateScreen || !against || against === 'council' ? null : Object.fromEntries(fixed.map((h) => [h.name, h.seedBase])) };
  if (gate) {
    if (!against || !horizons[settings.gate.horizon].vsAgainst) throw new Error('gate needs an incumbent comparison');
    const g = settings.gate;
    const other = againstPlayer || 'default';
    const store = { seeds: {}, horizons: {} };
    const screen = screenDecision(horizons, g);
    // Against a champion the candidate must also stay above the council floor on the fixed games.
    card.councilFloor = againstPlayer ? councilFloorDecision(g, horizons[g.horizon]) : null;
    if (card.councilFloor && !card.councilFloor.pass) {
      screen.pass = false;
      screen.reasons.push(...card.councilFloor.reasons.map((reason) => `council floor: ${reason}`));
    }
    let confirmation = null;
    if (screen.pass && g.confirm.enabled) {
      card.confirm = await playConfirmation(policy, other, settings, context, horizons, ensureFixed, store, screen.ways);
      confirmation = card.confirm.decision;
    }
    card.gate = { ...combineDecision(screen, confirmation), path: null };
    // The age mode's ways: `short` an earlier Age end, `lives` fewer avoidable deaths on the long games.
    if (card.gate.pass) card.gate.path = card.gate.ways && !card.gate.ways.includes('speed') ? 'lives' : 'short';
    else if (g.longPath.enabled && g.horizon !== g.guardHorizon) {
      // Long-game path: play only what the next stage needs.
      const inputs = { fixed8: horizons[g.horizon], fixed20: null, fresh20: null, pooled8: null, pooled20: null };
      let long = longPathDecision(g, inputs);
      if (long.reasons[0] === `${g.guardHorizon} not played`) {
        await ensureFixed(g.guardHorizon);
        inputs.fixed20 = horizons[g.guardHorizon];
        long = longPathDecision(g, inputs);
      }
      if (long.reasons[0] === `fresh ${g.guardHorizon} not played`) {
        inputs.fresh20 = await playFresh(policy, other, settings, context, store, g.guardHorizon);
        long = longPathDecision(g, inputs);
      }
      if (long.stage === 'guards20' && inputs.fresh20 && !inputs.pooled20) {
        inputs.pooled20 = pooledHorizon(horizons[g.guardHorizon], inputs.fresh20, settings.tiers);
        long = longPathDecision(g, inputs);
      }
      // The fresh 8k games (for the pooled 8k guard) only after the fresh 20k gain and the 20k guards held.
      if (long.stage === 'guards8' && !inputs.pooled8) {
        const fresh8 = await playFresh(policy, other, settings, context, store, g.horizon);
        inputs.pooled8 = pooledHorizon(horizons[g.horizon], fresh8, settings.tiers);
        long = longPathDecision(g, inputs);
      }
      card.longPath = { decision: long, seeds: store.seeds, fresh: inputs.fresh20 ? { ...store.horizons } : {},
        pooled8: inputs.pooled8, pooled20: inputs.pooled20 };
      if (long.pass) card.gate = { ...card.gate, pass: true, path: 'long', guards: long.guards, reasons: [] };
      else card.gate.reasons = [...card.gate.reasons, ...long.reasons.map((reason) => `long: ${reason}`)];
    }
    if (!card.gate.pass && g.baseline.enabled && !againstPlayer) {
      // Baseline path (no champion yet): fresh gate-horizon games first, the guard games only if they hold.
      const pooledPrimary = pooledHorizon(horizons[g.horizon], await playFresh(policy, other, settings, context, store, g.horizon), settings.tiers);
      let pooledGuard = null;
      let base = baselineDecision(g, { pooledPrimary, pooledGuard });
      if (base.stage === 'guards' && !base.pass && g.guardHorizon !== g.horizon) {
        await ensureFixed(g.guardHorizon);
        pooledGuard = pooledHorizon(horizons[g.guardHorizon], await playFresh(policy, other, settings, context, store, g.guardHorizon), settings.tiers);
        base = baselineDecision(g, { pooledPrimary, pooledGuard });
      }
      card.baseline = { decision: base, seeds: { ...store.seeds }, pooledPrimary, pooledGuard };
      if (base.pass) card.gate = { ...card.gate, pass: true, path: 'baseline', guards: base.guards, reasons: [] };
      else card.gate.reasons = [...card.gate.reasons, ...base.reasons.map((reason) => `baseline: ${reason}`)];
    }
    // The lineage score (E250): the fresh gate-horizon games are played even when the fixed ones failed.
    if (lineage && againstPlayer) {
      const fresh = await playFresh(policy, other, settings, context, store, g.horizon);
      const pooled = pooledHorizon(horizons[g.horizon], fresh, settings.tiers);
      card.lineage = { seedBase: fresh.seedBase, fresh: { vsAgainst: fresh.vsAgainst, policy: fresh.policy, against: fresh.against },
        ...lineageDecision(g, pooled) };
    }
    skipped.push(...deferred);
  }
  card.cost = { seconds: Math.round((Date.now() - started) / 1000), plannedTicks: context.cost.plannedTicks };
  return card;
}

function formatPaired(p) {
  return `${p.mean >= 0 ? '+' : ''}${p.mean.toFixed(Math.abs(p.mean) < 1 ? 4 : 1)} (SE ${p.se.toFixed(Math.abs(p.se) < 1 ? 4 : 1)}, z ${p.z.toFixed(2)}, wins ${p.wins}/${p.n})`;
}

// One line of per-tier reward-per-tick deltas (candidate minus comparator) with game counts.
function formatTiers(entry) {
  if (!entry.breakdown) return '';
  return Object.entries(entry.breakdown.byTier).map(([tier, t]) => `${tier} ${t.rpp.mean >= 0 ? '+' : ''}${t.rpp.mean.toFixed(4)} `
    + `(pop ${t.pop.mean >= 0 ? '+' : ''}${t.pop.mean.toFixed(0)}, ${t.games} games)`).join(', ');
}

// The `age` mode's line: mean Age ends, Ages not ended and the paired Age end and common-span population.
function ageLine(h, other, c) {
  return `Age end ${h.policy.ageEnd.toFixed(0)} against ${h[other].ageEnd.toFixed(0)} (${formatPaired(c.ageEnd)}), not ended `
    + `${h.policy.ageMissing} against ${h[other].ageMissing}, common-span pop ${formatPaired(c.spanPop)}, people ${(100 * c.share.people).toFixed(0)}%, `
    + `avoidable per 100 dwarf-years ${formatPaired(c.avoidableRate)}, ${(100 * c.share.avoidableRate).toFixed(0)}% of the other's`;
}

function printScorecard(card) {
  for (const [name, h] of Object.entries(card.horizons)) {
    console.log(`${name} (${h.plan}, ${h.ticks} ticks, ${h.policy.games} games): council pop ${h.council.pop.toFixed(1)} `
      + `ext ${h.council.extinctions} avoidable ${h.council.avoidable.toFixed(1)} (${h.council.avoidableRate.toFixed(2)} per 100 dwarf-years) `
      + `| policy pop ${h.policy.pop.toFixed(1)} ext ${h.policy.extinctions} avoidable ${h.policy.avoidable.toFixed(1)} `
      + `(${h.policy.avoidableRate.toFixed(2)} per 100 dwarf-years)`);
    const line = (c) => `pop ${formatPaired(c.pop)}, late pop ${formatPaired(c.latePop)}, rpp ${formatPaired(c.rpp)}, extinct ${formatPaired(c.extinctions)}, `
      + `avoidable ${formatPaired(c.avoidable)}, avoidable per 100 dwarf-years ${formatPaired(c.avoidableRate)}`;
    console.log(`  vs council: ${line(h.vsCouncil)}`);
    if (h.vsCouncil.ageEnd) console.log(`  vs council, to the first Age end: ${ageLine(h, 'council', h.vsCouncil)}`);
    if (h.against) console.log(`  vs ${card.against}: ${line(h.vsAgainst)}`);
    if (h.against && h.vsAgainst.ageEnd) console.log(`  vs ${card.against}, to the first Age end: ${ageLine(h, 'against', h.vsAgainst)}`);
    if (h.breakdown) console.log(`  by tier vs ${card.against || 'council'} (rpp): ${formatTiers(h)}`);
  }
  if (card.screenSeeds) console.log(`(fixed games re-seeded from the comparator: ${Object.entries(card.screenSeeds).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  if (card.skipped && card.skipped.length) console.log(`(staged: ${card.skipped.join(', ')} not played: a short test failed first)`);
  if (card.confirm) {
    for (const [name, h] of Object.entries(card.confirm.horizons)) {
      const c = h.vsAgainst;
      console.log(`confirm ${name} (${h.policy.games} fresh games, seed base ${h.seedBase}) vs ${card.against}: pop ${formatPaired(c.pop)}, `
        + `late pop ${formatPaired(c.latePop)}, rpp ${formatPaired(c.rpp)}, extinct ${formatPaired(c.extinctions)}, avoidable ${formatPaired(c.avoidable)}`);
      if (c.ageEnd) console.log(`  to the first Age end: ${ageLine(h, 'against', c)}`);
      if (h.breakdown) console.log(`  by tier (rpp): ${formatTiers(h)}`);
    }
    if (card.confirm.pooled) {
      const h = card.confirm.pooled;
      const c = h.vsAgainst;
      console.log(`guards ${card.settings.gate.guardHorizon} on all ${h.policy.games} games (${h.pooled.fixed} fixed + ${h.pooled.fresh} fresh): `
        + `rpp ${formatPaired(c.rpp)}, late pop ${formatPaired(c.latePop)}, extinct ${formatPaired(c.extinctions)}, avoidable ${formatPaired(c.avoidable)}`);
    }
    if (card.confirm.skipped.length) console.log(`(confirm: ${card.confirm.skipped.join(', ')} not played after a failed ${card.settings.gate.horizon} confirmation)`);
  }
  if (card.longPath) {
    const d = card.longPath.decision;
    for (const [name, h] of Object.entries(card.longPath.fresh || {})) {
      if (card.confirm && card.confirm.horizons[name]) continue;
      console.log(`long path: fresh ${name} (${h.policy.games} games, seed base ${h.seedBase}): rpp ${formatPaired(h.vsAgainst.rpp)}, `
        + `late pop ${formatPaired(h.vsAgainst.latePop)}, extinct ${formatPaired(h.vsAgainst.extinctions)}`);
    }
    console.log(`long path (${card.settings.gate.guardHorizon} gain, not worse at ${card.settings.gate.horizon}): ${d.pass ? 'PASS' : 'FAIL'}`
      + `${Number.isFinite(d.lowerBound) ? `, fixed ${card.settings.gate.guardHorizon} rpp lower bound ${d.lowerBound.toFixed(4)}` : ''}`
      + `${Number.isFinite(d.confirmLowerBound) ? `, fresh ${d.confirmLowerBound.toFixed(4)}` : ''}`);
  }
  if (card.councilFloor) {
    console.log(`council floor (${card.settings.gate.horizon}, fixed games): ${card.councilFloor.pass ? 'ok' : 'FAIL'} `
      + Object.entries(card.councilFloor.guards).map(([m, g]) => `${m.split(':').pop()} ${g.ok ? 'ok' : 'FAIL'} ${g.bound.toFixed(4)}`).join(', '));
  }
  if (card.baseline) {
    const d = card.baseline.decision;
    for (const [what, h] of [[card.settings.gate.horizon, card.baseline.pooledPrimary], [card.settings.gate.guardHorizon, card.baseline.pooledGuard]]) {
      if (!h) continue;
      const c = h.vsAgainst;
      console.log(`baseline ${what} on all ${h.policy.games} games (${h.pooled.fixed} fixed + ${h.pooled.fresh} fresh) vs ${card.against}: `
        + `rpp ${formatPaired(c.rpp)}, late pop ${formatPaired(c.latePop)}, extinct ${formatPaired(c.extinctions)}, avoidable ${formatPaired(c.avoidable)}`);
    }
    console.log(`baseline path (not worse than the council, no champion yet): ${d.pass ? 'PASS' : 'FAIL'}`);
  }
  if (card.gate) {
    const guards = Object.entries(card.gate.guards || {})
      .map(([m, g]) => `${m} ${g.ok ? 'ok' : 'FAIL'}${Number.isFinite(g.bound) ? ` ${g.bound.toFixed(4)}` : ''}`).join(', ');
    const age = card.settings.gate.mode === 'age';
    const confirmed = card.gate.confirm ? `; confirm ${card.gate.confirm.pass ? 'PASS' : 'FAIL'}, `
      + `${age ? 'Age end gain lower bound' : 'rpp lower bound'} ${card.gate.confirm.lowerBound.toFixed(age ? 0 : 4)}`
      : (card.gate.screenPass && !card.settings.gate.confirm.enabled ? '; confirmation off' : '');
    console.log(`gate vs ${card.against}: ${card.gate.pass ? `PASS (${card.gate.path} path)` : 'FAIL'}`
      + ` (${card.settings.gate.horizon} ${card.settings.gate.mode === 'age' ? 'Age end gain lower bound' : 'rpp lower bound'} `
      + `${card.gate.lowerBound.toFixed(card.settings.gate.mode === 'age' ? 0 : 4)}; ${card.settings.gate.guardHorizon} guards`
      + `${card.confirm && card.confirm.pooled ? ' on all games' : ''}: ${guards || 'not judged'}${confirmed})`);
    for (const reason of card.gate.reasons) console.log(`  - ${reason}`);
  }
}

// Like ai:train: a passing gate promotes into the real champion only on an official evaluation; a smoke or
// --config evaluation may promote only into another --incumbent (a test models folder).
function mayPromote(card, incumbent) {
  const defaultIncumbent = path.resolve(incumbent) === path.join(ROOT, 'models', 'policy_best.json');
  return Boolean(card.gate && card.gate.pass && (card.official || !defaultIncumbent));
}

// Copy a passing candidate and its trainer state to models/policy_best.* (atomic per file), after
// archiving the current champion for `npm run ai:rollback` (scripts/ai/ai_champion.js).
function promote(policyFile, card, target) {
  const champion = require('./ai_champion');
  champion.archiveChampion(target);
  const copy = champion.copyAtomic;
  const stem = target.replace(/\.json$/, '');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  copy(policyFile, target);
  const state = policyFile.replace(/\.json$/, '.state.pt');
  if (fs.existsSync(state)) copy(state, `${stem}.state.pt`);
  else if (fs.existsSync(`${stem}.state.pt`)) fs.rmSync(`${stem}.state.pt`);
  const meta = { source: 'scorecard', promotedAt: new Date().toISOString(), policy: card.policy, against: card.against,
    gate: card.gate, horizons: Object.fromEntries(Object.entries(card.horizons).map(([k, h]) => [k, { ...h, outcomes: undefined }])),
    confirm: card.confirm ? { seeds: card.confirm.seeds, skipped: card.confirm.skipped, pooled: card.confirm.pooled,
      horizons: Object.fromEntries(Object.entries(card.confirm.horizons).map(([k, h]) => [k, { ...h, outcomes: undefined }])) } : null,
    longPath: card.longPath ? { decision: card.longPath.decision, seeds: card.longPath.seeds, pooled8: card.longPath.pooled8,
      pooled20: card.longPath.pooled20,
      fresh: Object.fromEntries(Object.entries(card.longPath.fresh).map(([k, h]) => [k, { ...h, outcomes: undefined }])) } : null,
    councilFloor: card.councilFloor || null,
    baseline: card.baseline ? { decision: card.baseline.decision, seeds: card.baseline.seeds, pooledPrimary: card.baseline.pooledPrimary,
      pooledGuard: card.baseline.pooledGuard } : null };
  fs.writeFileSync(`${stem}.meta.json`, `${JSON.stringify(meta, null, 2)}\n`);
}

async function main() {
  require('./hardware').checkNodeVersion();
  const options = parseArgs(process.argv.slice(2));
  let against = options.against ? (options.against === 'council' ? 'council' : path.resolve(options.against)) : null;
  if (options.gate) against = isV2Policy(options.incumbent) ? options.incumbent : 'council';
  if (against && against !== 'council' && path.resolve(against) === options.policy) throw new Error('candidate and incumbent are the same file');
  const card = await scorecard({ policy: options.policy, against, configFile: options.config, sets: options.sets, workers: options.workers,
    gate: options.gate });
  printScorecard(card);
  const out = options.out || path.join(path.dirname(options.policy), 'scorecard.json');
  fs.writeFileSync(out, `${JSON.stringify(card, null, 1)}\n`);
  console.log(`[scorecard] wrote ${label(out)}`);
  // Comparator hash before a promotion replaces the incumbent file (the registry line names the beaten champion).
  const againstSha = registry.playerSha(card.against || 'council');
  const promoted = options.promote && mayPromote(card, options.incumbent);
  if (promoted) {
    promote(options.policy, card, options.incumbent);
    console.log(`[scorecard] promoted ${card.policy} to ${label(options.incumbent)}`);
  } else if (options.promote && card.gate.pass) {
    console.log('[scorecard] gate passed on a non-official evaluation (--set or --config): models/ unchanged');
    process.exitCode = 2;
  }
  if (options.gate) {
    registry.recordCard(card, { source: options.promote ? 'promote' : 'scorecard', verdict: promoted ? 'promoted' : null, againstSha });
  }
  if (options.promote && !card.gate.pass) { console.log('[scorecard] gate failed: models/ unchanged'); process.exitCode = 2; }
}

module.exports = { scorecard, evaluationSettings, gateDecision, primaryTest, comparison, paired, horizonOptions, cacheKey,
  promote, isV2Policy, confirmSeedBase, confirmHorizons, combineDecision, screenDecision, pooledHorizon, cacheConfigText, longPathDecision,
  notWorseTest, councilFloorDecision, baselineDecision, lineageDecision,
  screenSeedBase, screenHorizons, breakdown, tierOf, playerGames, sourcesDigest, printScorecard, mayPromote, gameOutcome, playedHorizon };

if (require.main === module) {
  main().catch((error) => { console.error(`[scorecard] ${error.message}`); process.exit(1); });
}
