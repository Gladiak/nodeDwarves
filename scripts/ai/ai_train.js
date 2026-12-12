#!/usr/bin/env node
'use strict';

// Autonomous training loop (STRATEGY.md step A3, `npm run ai:train`): train, judge, promote, repeat,
// unattended, with every cycle ending in a recorded verdict.
//
//   npm run ai:train -- --hours 3            (or simply: npm run ai:train -- 3)
//   node scripts/ai/ai_train.js [--hours 8] [--patience 4] [--cycles N] [--session <dir>] [--dry-run] [--verbose]
//     [--set <recipe path>=<json>]...        extra recipe overrides for every cycle (smoke tests)
//     [--eval-set <ai.evaluation path>=<json>]...   evaluation overrides (smoke tests; never promote into models/)
//     [--models <dir>] [--registry <file>]   champion folder and registry (default models/, models/registry.jsonl)
//     [--leader <policy>]                    start the line from this policy (scored against the champion first)
//
// Settings in ai.training.loop: `cycle` alternates kinds of run, `fresh` (the recipe from random weights,
// a new seed each time) and `continue`/`focus` (the leader's weights and optimizer, with the gentler `sets`);
// `hours` is the default time budget of one call; `estimate` sizes the cycles (training episodes at
// `secondsPerEpisode`, replaced by this session's measured pace once a cycle ran, plus the evaluation, the
// weak-scenario check of a focus cycle and a snapshot bank build when the bank is not cached): a cycle
// starts only if its estimate ends within the budget, and the plan is shown at the start (`--dry-run`
// shows it without training); `patience` stops the loop after that many cycles in a row with neither a
// promotion nor a new leader; `repBase` keeps the loop's training
// seeds apart from the hand-run replicates (each cycle takes the next unused rep number in the registry).
//
// One cycle: quick preflight, scripts/ai/train_recipe.js into <session>/c<NN>_<kind>, the staged scorecard
// against the champion (or the council when there is none), promotion with the champion archived for
// `npm run ai:rollback` when the gate passes, one registry line. A run stopped by a live guardrail
// counts as a cycle without progress; any other failure stops the loop. A full preflight runs once at
// the start. The state (<session>/loop.json, copied to debug/ai_train_latest.json for npm run ai:status)
// lets a second call with the same --session resume where the first stopped.
//
// Incremental line (E250): every candidate is judged against the champion, and the loop also keeps the best
// candidate of its line, the leader (at first the champion itself). A candidate becomes the leader when its gain
// against the champion over the fixed and its own fresh gate-horizon games together (`scorecard` lineage: lower
// bound above zero, no gate guard worse) beats the leader's; continuing cycles start from the leader's weights and
// optimizer, so small gains add up instead of starting again from the champion. A promoted candidate is the new
// champion and the new leader. `--leader <policy>` starts the line from a policy of an earlier run (scored first).
// The leader is kept in <session>/loop.json; a change of champion outside the loop resets it to the champion.
//
// Console: the plan, one health line per stage change and every `report.everyMinutes` minutes (cycle,
// stage, training health from the trainer's latest log window against `report.watch`, time left) and one
// coloured verdict per cycle (green promoted, orange not promoted). Everything else (child scripts,
// scorecards, trainer summaries) goes to <session>/train.log; --verbose also streams it to the console.

const fs = require('fs');
const path = require('path');
const util = require('util');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const registry = require('./ai_registry');
const report = require('./ai_train_report');
const LATEST_FILE = path.join(ROOT, 'debug', 'ai_train_latest.json');
const DEFAULT_MODELS = path.join(ROOT, 'models');
const CONFIG_FILE = path.join(ROOT, 'config.json');

function parseArgs(argv) {
  const options = { hours: null, patience: null, cycles: null, cycle: null, session: null, dryRun: false, verbose: false, sets: [], evalSets: [],
    models: DEFAULT_MODELS, registry: registry.REGISTRY_FILE, leader: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--hours') options.hours = Number(next());
    else if (/^\d+(\.\d+)?$/.test(arg) && options.hours === null) options.hours = Number(arg);
    else if (arg === '--patience') options.patience = Number(next());
    else if (arg === '--cycles') options.cycles = Number(next());
    else if (arg === '--cycle') options.cycle = next().split(',').map((k) => k.trim()).filter(Boolean);
    else if (arg === '--session') options.session = path.resolve(next());
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--set') options.sets.push(next());
    else if (arg === '--eval-set') options.evalSets.push(next());
    else if (arg === '--models') options.models = path.resolve(next());
    else if (arg === '--registry') options.registry = path.resolve(next());
    else if (arg === '--leader') options.leader = path.resolve(next());
    else throw new Error(`Unknown option ${arg}`);
  }
  if (options.hours !== null && !(options.hours > 0)) throw new Error('--hours must be positive');
  for (const key of ['patience', 'cycles']) {
    if (options[key] !== null && !(Number.isInteger(options[key]) && options[key] > 0)) throw new Error(`--${key} must be a positive integer`);
  }
  return options;
}

// Loop settings of ai.training.loop, validated, with command-line overrides.
function loopSettings(config, options = {}) {
  const loop = config.ai && config.ai.training && config.ai.training.loop;
  if (!loop || typeof loop !== 'object') throw new Error('ai.training.loop is missing');
  // Cycle kinds are the keys of loop.sets: 'fresh' trains from scratch, every other kind continues the champion.
  if (!loop.sets || typeof loop.sets !== 'object' || Object.values(loop.sets).some((v) => !v || typeof v !== 'object' || Array.isArray(v))
      || !loop.sets.fresh) {
    throw new Error('ai.training.loop.sets needs a fresh object and one object of recipe path -> value per other cycle kind');
  }
  const kinds = Object.keys(loop.sets);
  if (!Array.isArray(loop.cycle) || !loop.cycle.length || loop.cycle.some((k) => !kinds.includes(k))) {
    throw new Error(`ai.training.loop.cycle must list kinds of ai.training.loop.sets (${kinds.join(' / ')})`);
  }
  // --cycle (E243) replaces the order for this call, e.g. `fresh` to train from scratch after a reward change.
  if (options.cycle && (!options.cycle.length || options.cycle.some((k) => !kinds.includes(k)))) {
    throw new Error(`--cycle must list kinds of ai.training.loop.sets (${kinds.join(' / ')})`);
  }
  if (!(loop.hours > 0)) throw new Error('ai.training.loop.hours must be positive');
  for (const key of ['patience', 'repBase']) {
    if (!Number.isInteger(loop[key]) || loop[key] < (key === 'repBase' ? 0 : 1)) throw new Error(`ai.training.loop.${key} must be an integer`);
  }
  const estimate = loop.estimate || {};
  for (const key of ['secondsPerEpisode', 'evaluationHours', 'focusHours', 'bankHours']) {
    if (!(Number.isFinite(estimate[key]) && estimate[key] >= 0)) throw new Error(`ai.training.loop.estimate.${key} must be a number >= 0`);
  }
  if (!(estimate.secondsPerEpisode > 0)) throw new Error('ai.training.loop.estimate.secondsPerEpisode must be positive');
  const output = loop.report || {};
  const watch = output.watch || {};
  if (!(output.everyMinutes > 0)) throw new Error('ai.training.loop.report.everyMinutes must be positive');
  if (!(watch.kl > 0)) throw new Error('ai.training.loop.report.watch.kl must be positive');
  for (const key of ['valueFit', 'colonyLoss']) {
    if (!(watch[key] >= 0 && watch[key] <= 1)) throw new Error(`ai.training.loop.report.watch.${key} must be in [0, 1]`);
  }
  return { cycle: options.cycle || loop.cycle, hours: options.hours || loop.hours, patience: options.patience || loop.patience,
    repBase: loop.repBase, sets: loop.sets, estimate, report: output };
}

// Recipe --set arguments of one cycle kind (config sets first, then the command line's).
function cycleSets(settings, kind, extra = []) {
  return [...Object.entries(settings.sets[kind]).map(([key, value]) => `${key}=${JSON.stringify(value)}`), ...extra];
}

// True for cycle kinds that start from the leader's weights (every kind but 'fresh').
const continuesChampion = (kind) => kind !== 'fresh';

// Kind of cycle `n` (1-based): the configured alternation, `fresh` while there is no champion to continue.
function cycleKind(settings, n, hasChampion) {
  const kind = settings.cycle[(n - 1) % settings.cycle.length];
  return continuesChampion(kind) && !hasChampion ? 'fresh' : kind;
}

// Next unused training rep: above repBase, every rep the loop used before (registry) and this session's.
function nextRep(settings, entries, cycles) {
  const used = [...entries.filter((e) => e.source === 'ai_train' && e.run && Number.isInteger(e.run.rep)).map((e) => e.run.rep),
    ...cycles.map((c) => c.rep)];
  return Math.max(settings.repBase, ...used) + 1;
}

// The line's leader against the champion `championSha` (E250): the saved one while the champion is the same, else
// the champion itself (file null, score 0: a candidate must be sooner at the gate's lcbZ to lead).
function currentLeader(saved, championSha) {
  if (saved && saved.againstSha === championSha && saved.file) return saved;
  return { file: null, name: 'champion', lower: 0, againstSha: championSha, cycle: null };
}

// The leader after a judged candidate: a promoted one leads as the new champion; one whose lineage score is ok and
// above the leader's takes its place; otherwise the leader stays. Returns { leader, changed }.
function nextLeader(leader, { promoted, lineage, policy, name, cycle, championSha }) {
  if (promoted) return { leader: { file: null, name, lower: 0, againstSha: championSha, cycle }, changed: true };
  if (lineage && lineage.ok && lineage.lower > leader.lower) {
    return { leader: { file: policy, name, lower: lineage.lower, mean: lineage.mean, spanPop: lineage.spanPop,
      againstSha: leader.againstSha, cycle }, changed: true };
  }
  return { leader, changed: false };
}

// Best gate lower bound of a candidate judged against `championSha` since that champion was promoted.
// With `protocol` ({ settings, sources, screenSeed }) only entries judged by the same evaluation rules, on
// the same game version and on the same fixed games count: a bound from another protocol is not comparable.
function bestLowerBound(entries, championSha, protocol = null) {
  const promotedAt = (entries.find((e) => e.verdict === 'promoted' && e.policySha === championSha) || {}).recordedAt || '';
  const sameProtocol = (e) => !protocol || (e.settings === protocol.settings && e.sources === protocol.sources
    && e.horizons && e.horizons[e.rule.horizon] && e.horizons[e.rule.horizon].seedBase === protocol.screenSeed);
  const bounds = entries.filter((e) => e.kind === 'candidate' && e.againstSha === championSha && e.recordedAt >= promotedAt
    && sameProtocol(e)).map((e) => e.gate.lowerBound);
  return bounds.length ? Math.max(...bounds) : -Infinity;
}

// Evaluation protocol a candidate of this cycle is judged by: settings digest, game version and the seed
// base of the fixed gate-horizon games (re-seeded from the champion with rotateScreen).
function evaluationProtocol(config, evalSets, against) {
  const { evaluationSettings, screenHorizons, sourcesDigest } = require('./scorecard');
  const settings = evaluationSettings(config, evalSets);
  const screen = screenHorizons(settings, against).find((h) => h.name === settings.gate.horizon);
  return { settings: registry.settingsDigest(settings), sources: sourcesDigest().slice(0, 16), screenSeed: screen.seedBase };
}

// Least time left for which a cycle still starts (E224): cycles resume, so a cycle that does not fit is paused at the
// end of the budget and goes on at the next call, with nothing lost.
const MIN_START_HOURS = 0.25;

// Why the loop should not start another cycle (null = go on). `estimateHours` is the next cycle's estimate (shown
// only: since E224 a cycle that would end after the budget starts anyway and is paused at its end).
function stopReason(state, settings, options, elapsedHours, estimateHours) {
  if (options.cycles && state.cycles.length - state.resumedWith >= options.cycles) return `${options.cycles} cycles done`;
  if (state.stale >= settings.patience) return `patience: ${state.stale} cycles in a row without a promotion or a new leader`;
  if (settings.hours - elapsedHours < MIN_START_HOURS) {
    return `time budget: ${report.duration(elapsedHours)} used of ${report.duration(settings.hours)}, `
      + `less than ${report.duration(MIN_START_HOURS)} left (the next cycle needs about ${report.duration(estimateHours)})`;
  }
  return null;
}

// The recipe of a cycle (config recipe with the cycle's sets), for its episode count and focus flag.
function cycleRecipe(rawConfig, sets) {
  const { applySets, validateRecipe } = require('./train_recipe');
  return validateRecipe(applySets(JSON.parse(JSON.stringify(rawConfig.ai.training.recipe)), sets));
}

// Training pace measured in this session (seconds per episode over the finished cycles' phases), or null.
function measuredPace(cycles) {
  const timed = cycles.filter((c) => c.trainingSeconds > 0 && c.episodes > 0);
  if (!timed.length) return null;
  return timed.reduce((s, c) => s + c.trainingSeconds, 0) / timed.reduce((s, c) => s + c.episodes, 0);
}

// Cycle estimator for a plan: { hours, buildsBank, focus } of a cycle of `kind` from the current champion;
// a bank that is not cached is counted once (the first cycle builds it, later cycles of the plan reuse it).
function cycleEstimator(rawConfig, settings, extraSets, championFile, pace) {
  const { plannedBank } = require('./train_recipe');
  const counted = new Set();
  return (kind) => {
    const sets = cycleSets(settings, kind, extraSets);
    const recipe = cycleRecipe(rawConfig, sets);
    const bank = plannedBank(rawConfig, sets, continuesChampion(kind) ? championFile : null);
    const build = Boolean(bank && !bank.cached && !counted.has(bank.key));
    if (bank) counted.add(bank.key);
    const focus = recipe.scenarioFocus.strength > 0;
    return { hours: report.cycleHours(settings.estimate, { episodes: recipe.phases.reduce((s, p) => s + p.episodes, 0),
      secondsPerEpisode: pace, focus, bank: build }), buildsBank: build, focus };
  };
}

// The cycles that fit `hours` from cycle `first` on, with the current champion.
function planFrom(rawConfig, settings, options, championFile, hasChampion, first, hours, pace, maxCycles) {
  const estimateFor = cycleEstimator(rawConfig, settings, options.sets, championFile, pace);
  return report.planCycles({ hours, firstCycle: first, kindOf: (n) => cycleKind(settings, n, hasChampion), estimateFor, maxCycles });
}

// Short name of the champion (its training run), or null when there is none.
function championName(championFile) {
  const meta = championFile.replace(/\.json$/, '.meta.json');
  try {
    const policy = JSON.parse(fs.readFileSync(meta, 'utf8')).policy;
    return policy ? registry.shortName(policy) : 'champion';
  } catch (error) {
    return 'champion';
  }
}

// Keep a Mac awake while the loop runs (caffeinate exits with this process).
function stayAwake(say) {
  if (process.platform !== 'darwin') return;
  try {
    spawn('caffeinate', ['-is', '-w', String(process.pid)], { detached: true, stdio: 'ignore' }).unref();
  } catch (error) {
    say(`caffeinate unavailable (${error.message}): keep the machine awake yourself`);
  }
}

// Console and full log: `say` prints a report line (plain in the log), `detail` writes to the log only
// (also to the console with --verbose). Line-split output goes to `onLine` for stage tracking.
function createOutput(logFile, verbose) {
  const fd = fs.openSync(logFile, 'a');
  const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');
  const listeners = [];
  return {
    say(line) {
      process.stdout.write(`${line}\n`);
      fs.writeSync(fd, `${plain(line)}\n`);
    },
    detail(text) {
      fs.writeSync(fd, text);
      if (verbose) process.stdout.write(text);
    },
    line(text) { listeners.forEach((fn) => fn(text)); },
    onLine(fn) { listeners.push(fn); },
  };
}

// Run a node script from the repository root, its output to the full log; returns the exit status.
// The child script running now (preflight or training), so a stop signal can end it with the loop.
let currentChild = null;

function runNode(out, script, args) {
  out.detail(`[ai:train] node ${script} ${args.map((a) => (path.isAbsolute(a) ? path.relative(ROOT, a) : a)).join(' ')}\n`);
  // Asynchronous and in its own process group: the loop stays responsive to signals while a child runs,
  // and stopChildren() ends the whole group (train_recipe.js, the Python trainer and its ai_server workers).
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, script), ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    currentChild = child;
    for (const stream of [child.stdout, child.stderr]) {
      let buffer = '';
      stream.on('data', (chunk) => {
        const text = chunk.toString();
        out.detail(text);
        buffer += text;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        lines.forEach((line) => out.line(line));
      });
    }
    child.on('error', (error) => { currentChild = null; reject(error); });
    child.on('close', (code) => { currentChild = null; resolve(code); });
  });
}

// End the running child's process group (no-op when nothing runs).
function stopChildren() {
  if (!currentChild) return;
  try { process.kill(-currentChild.pid, 'SIGTERM'); } catch (error) { /* already gone */ }
}

function writeState(state) {
  const text = `${JSON.stringify(state, null, 2)}\n`;
  fs.writeFileSync(path.join(state.sessionDir, 'loop.json'), text);
  fs.mkdirSync(path.dirname(LATEST_FILE), { recursive: true });
  fs.writeFileSync(LATEST_FILE, text);
}

// Last JSON line of a metrics_<phase>.jsonl file, or null.
function lastRecord(file) {
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
  try { return lines.length ? JSON.parse(lines[lines.length - 1]) : null; } catch (error) { return null; }
}

// Stage of a training child from its run folder (recipe.json, live metrics files) and the bank lines seen.
function trainingStage(dir, bank, focus) {
  const recipeFile = path.join(dir, 'recipe.json');
  if (fs.existsSync(recipeFile)) {
    let phases = [];
    try { phases = JSON.parse(fs.readFileSync(recipeFile, 'utf8')).recipe.phases.map((p) => ({ name: p.name, episodes: p.episodes })); } catch (error) { phases = []; }
    if (!phases.length) return { name: 'preparing' };
    let index = 0;
    phases.forEach((phase, i) => { if (fs.existsSync(path.join(dir, `metrics_${phase.name}.jsonl`))) index = i; });
    const phase = phases[index];
    const record = lastRecord(path.join(dir, `metrics_${phase.name}.jsonl`));
    const later = phases.slice(index + 1).reduce((s, p) => s + p.episodes, 0);
    return { name: 'training', phase: phase.name, done: record ? record.episode : 0, total: phase.episodes, record, later };
  }
  if (bank.building) return { name: 'bank', done: bank.done, total: bank.total };
  return focus ? { name: 'focus' } : { name: 'preparing' };
}

// Train one cycle; returns the run folder's policy, or a guardrail stop.
async function train(out, dir, rep, from, sets) {
  // An interrupted cycle is resumed where it stopped (finished bank games, phases, trainer updates and evaluation
  // games kept) when it was started with the settings it would start with now; otherwise it starts anew.
  let resume = false;
  if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, 'run.json'))) {
    resume = resumable(dir, rep, from, sets);
    if (resume) out.detail(`[ai:train] ${path.basename(dir)} was interrupted; resuming it\n`);
    else {
      out.detail(`[ai:train] ${path.basename(dir)} was interrupted with other settings; restarting it\n`);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  if (!fs.existsSync(path.join(dir, 'run.json'))) {
    const status = await runNode(out, path.join('scripts', 'ai', 'train_recipe.js'), ['--out', dir, '--rep', String(rep),
      ...(from ? ['--from', from] : []), ...sets.flatMap((s) => ['--set', s]), ...(resume ? ['--resume'] : [])]);
    const stops = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^guardrail_.*\.json$/.test(f)) : [];
    if (status !== 0 && stops.length) return { stop: JSON.parse(fs.readFileSync(path.join(dir, stops[0]), 'utf8')) };
    if (status !== 0) throw new Error(`training failed in ${path.relative(ROOT, dir)} (exit ${status}); see its phase logs`);
  }
  return { policy: path.join(dir, 'p.json') };
}

// Whether an interrupted cycle folder was started with the settings this cycle would start with now (the
// fingerprint scripts/ai/train_recipe.js records in start.json).
function resumable(dir, rep, from, sets) {
  try {
    const recipeTools = require('./train_recipe');
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, 'start.json'), 'utf8')).fingerprint;
    const base = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const recipe = recipeTools.validateRecipe(recipeTools.applySets(JSON.parse(JSON.stringify(base.ai.training.recipe)), sets));
    const selected = recipe.phases.map((phase, index) => ({ phase, index }));
    return recorded === recipeTools.runFingerprint({ rep, from: from ? path.resolve(from) : null }, recipe, selected);
  } catch (error) {
    return false;
  }
}

// Seconds and episodes the cycle's training phases took (run.json), for the measured pace.
function trainingTiming(dir) {
  try {
    const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
    const seconds = run.timing.reduce((s, t) => s + t.seconds, 0);
    const episodes = run.recipe.phases.filter((p) => run.phases.includes(p.name)).reduce((s, p) => s + p.episodes, 0);
    return { trainingSeconds: Math.round(seconds), episodes };
  } catch (error) {
    return {};
  }
}

async function main() {
  require('./hardware').checkNodeVersion();
  const options = parseArgs(process.argv.slice(2));
  const rawConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const config = rawConfig;
  const settings = loopSettings(config, options);
  const color = report.colorsEnabled();
  const defaultModels = path.resolve(options.models) === DEFAULT_MODELS;
  const championFile = path.join(options.models, 'policy_best.json');
  const today = new Date().toISOString().slice(0, 10);
  const sessionDir = options.session || path.join(ROOT, 'experiments', 'runs', `${today}_train`);
  // Repository-relative path, absolute outside the repository.
  const rel = (file) => { const r = path.relative(ROOT, file); return !r ? file : r.startsWith('..') ? path.resolve(file) : r; };
  fs.mkdirSync(sessionDir, { recursive: true });
  const stateFile = path.join(sessionDir, 'loop.json');
  const previous = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
  if (previous && previous.status === 'running') {
    let alive = false;
    try { process.kill(previous.pid, 0); alive = previous.pid !== process.pid; } catch (error) { alive = false; }
    if (alive) throw new Error(`another ai:train loop (pid ${previous.pid}) is running in ${rel(sessionDir)}`);
  }
  const state = {
    session: rel(sessionDir), sessionDir, pid: process.pid, status: 'running', stopReason: null,
    startedAt: (previous && previous.startedAt) || new Date().toISOString(), resumedAt: previous ? new Date().toISOString() : null,
    hours: settings.hours, patience: settings.patience, cycle: settings.cycle, cycles: (previous && previous.cycles) || [],
    stale: (previous && previous.stale) || 0, current: null, models: rel(options.models), leader: (previous && previous.leader) || null,
    logFile: rel(path.join(sessionDir, 'train.log')),
  };
  state.resumedWith = state.cycles.length;
  const { scorecard, promote, isV2Policy } = require('./scorecard');
  const { explain } = require('./ai_status');
  // The policy file the next continuing cycle starts from: the leader's, or the champion's.
  const leaderFile = () => {
    const leader = currentLeader(state.leader, isV2Policy(championFile) ? registry.playerSha(championFile) : 'council');
    return leader.file ? path.resolve(ROOT, leader.file) : championFile;
  };
  const started = Date.now();
  const elapsed = () => (Date.now() - started) / 3.6e6;
  const maxCycles = options.cycles || null;
  const planNow = (first, hours) => {
    const hasChampion = isV2Policy(championFile);
    const whole = planFrom(rawConfig, settings, options, leaderFile(), hasChampion, first, hours, measuredPace(state.cycles),
      maxCycles ? Math.max(0, maxCycles - (state.cycles.length - state.resumedWith)) : null);
    if (whole.length || hours < MIN_START_HOURS || (maxCycles && state.cycles.length - state.resumedWith >= maxCycles)) return whole;
    // Not enough for a whole cycle: the next one starts and is paused at the end of the budget (E224).
    const partial = planFrom(rawConfig, settings, options, leaderFile(), hasChampion, first, 1e6, measuredPace(state.cycles), 1);
    return partial.map((p) => ({ ...p, paused: true }));
  };
  const plan = planNow(state.cycles.length + 1, settings.hours);
  // One plan entry in words.
  const planEntry = (p) => `cycle ${p.cycle} ${p.kind} ~${report.duration(p.hours)}: `
    + `${continuesChampion(p.kind) ? `continues the ${state.leader && state.leader.file ? `leader (${state.leader.name})` : 'champion'}` : 'trains from scratch'}`
    + `${p.focus ? ', more games in its weak scenarios' : ''}`
    + `${p.buildsBank ? ', builds its start snapshots first' : ''}`
    + `${p.paused ? `; paused at the end of the budget and resumed at the next call` : ''}`;

  if (options.dryRun) {
    const entries = registry.readRegistry(options.registry);
    const hasChampion = isV2Policy(championFile);
    const planned = [...state.cycles];
    console.log(`Plan for ${report.duration(settings.hours)}, champion ${hasChampion ? championName(championFile) : 'none yet (the council)'}:`);
    for (const p of plan) {
      const rep = nextRep(settings, entries, planned);
      planned.push({ rep });
      console.log(`  ${planEntry(p)} (rep ${rep})`);
    }
    const total = plan.reduce((s, p) => s + p.hours, 0);
    console.log(`Machine: ${require('./hardware').describe(config.ai.training.recipe)}`);
    console.log(plan.length ? `  ${plan.length} cycles, about ${report.duration(total)}; patience ${settings.patience} cycles without progress`
      : `  ${report.duration(settings.hours)} is not enough for one cycle`);
    return;
  }

  const out = createOutput(path.join(sessionDir, 'train.log'), options.verbose);
  // Everything this process prints through console (scorecards, registry) goes to the full log; lines are
  // also scanned for stage changes.
  console.log = (...args) => { const text = util.format(...args); out.detail(`${text}\n`); text.split('\n').forEach((l) => out.line(l)); };
  console.error = console.log;
  const say = (line) => out.say(line);
  const sayRed = (line) => say(report.paint(line, 'red', color));
  const resumeHint = `npm run ai:train -- --session ${rel(sessionDir)} --hours <h>`;

  if (!plan.length) {
    const next = cycleEstimator(rawConfig, settings, options.sets, leaderFile(), measuredPace(state.cycles))(
      cycleKind(settings, state.cycles.length + 1, isV2Policy(championFile))).hours;
    say(report.paint(`${report.duration(settings.hours)} is not enough for one training cycle (the next needs about `
      + `${report.duration(next)}): give more hours with --hours.`, 'orange', color));
    process.exitCode = 1;
    return;
  }
  const end = new Date(started + settings.hours * 3.6e6);
  say(report.paint(`Training for ${report.duration(settings.hours)} (until about ${report.clock(end)}), champion `
    + `${isV2Policy(championFile) ? championName(championFile) : 'none yet: candidates face the council'}`, 'bold', color));
  say('Plan (estimates; at the end of the time a running cycle is paused and resumed at the next call):');
  plan.forEach((p) => say(`  ${planEntry(p)}`));
  say(report.paint(`Machine: ${require('./hardware').describe(config.ai.training.recipe)}`, 'dim', color));
  say(report.paint(`Full log: ${rel(path.join(sessionDir, 'train.log'))}  |  stop: Ctrl-C  |  resume: ${resumeHint}`, 'dim', color));

  stayAwake(say);
  writeState(state);
  let deadline = null;
  const finish = (status, reason) => {
    clearTimeout(deadline);
    Object.assign(state, { status, stopReason: reason, current: null, finishedAt: new Date().toISOString() });
    writeState(state);
  };
  // A stop ends the running child group too: `kill <pid>` or Ctrl-C stops the loop at once, not after the cycle.
  const stop = (reason, code) => {
    stopChildren();
    finish('interrupted', reason);
    say(report.paint(`Stopped (${reason}). The finished cycles are kept; resume with: ${resumeHint}`, 'orange', color));
    process.exit(code);
  };
  process.on('SIGINT', () => stop('stopped by the user, Ctrl-C', 130));
  process.on('SIGTERM', () => stop('stopped by a signal', 143));
  // The budget is a deadline (E224): at its end a running cycle is paused (its finished bank games, phases, trainer
  // updates and evaluation games kept) and the next call resumes it.
  deadline = setTimeout(() => {
    const running = state.current;
    stopChildren();
    finish('paused', 'time budget reached');
    say(report.paint(`[${report.clock(new Date())}] Time is up: ${running ? `cycle ${running.cycle} ${running.kind} paused, its finished work kept` : 'stopped'}. `
      + `Resume with: ${resumeHint}`, 'orange', color));
    process.exit(0);
  }, Math.max(0, started + settings.hours * 3.6e6 - Date.now()));

  // Stage tracking of the running cycle and the health line.
  const watch = settings.report.watch;
  const evAfter = rawConfig.ai.training.recipe.guardrails.evAfterEpisodes;
  const progress = { cycle: null, kind: null, planned: 0, dir: null, cycleStart: 0, estimate: 0, focus: false,
    stage: { name: 'preflight' }, bank: { building: false, done: 0, total: 0 }, evaluating: false, detail: null, lastKey: null };
  const PRINTED = new Set(['bank', 'focus', 'training', 'evaluation']);
  out.onLine((line) => {
    const build = line.match(/^\[recipe\] building snapshot bank .*\((\w+) plan, (\d+) games/);
    if (build) Object.assign(progress.bank, { building: true, done: 0, total: Number(build[2]) });
    if (/^\[bank\] game \d+\/\d+ done/.test(line)) progress.bank.done += 1;
    if (/^\[bank\] \d+ snapshots/.test(line)) progress.bank.building = false;
    const played = line.match(/^\[scorecard\] (\S+) (.+): (\d+) games in/);
    if (played && progress.evaluating) {
      const who = played[2] === 'council' ? 'council' : /policy_best/.test(played[2]) ? 'champion' : 'candidate';
      progress.detail = `${played[1]} ${who} done`;
    }
  });
  const currentStage = () => {
    if (progress.evaluating) return { name: 'evaluation', detail: progress.detail };
    if (!progress.dir) return { name: 'preflight' };
    return trainingStage(progress.dir, progress.bank, progress.focus);
  };
  const healthReport = () => {
    if (progress.cycle === null) return;
    const stage = currentStage();
    progress.stage = stage;
    let cycleLeft = Math.max(0, progress.estimate - (Date.now() - progress.cycleStart) / 3.6e6);
    let health = null;
    if (stage.name === 'training') {
      health = report.trainingHealth(stage.record, watch, evAfter);
      const rate = stage.record && stage.record.eps_per_min > 0 ? 60 / stage.record.eps_per_min : settings.estimate.secondsPerEpisode;
      cycleLeft = ((stage.total - stage.done + stage.later) * rate) / 3600 + settings.estimate.evaluationHours;
    }
    say(report.healthLine({ now: new Date(), cycle: progress.cycle, planned: progress.planned, kind: progress.kind, stage, health,
      cycleLeft, budgetLeft: settings.hours - elapsed() }, color));
    if (state.current) { state.current.stage = report.stageText(stage); writeState(state); }
  };
  const ticker = setInterval(healthReport, settings.report.everyMinutes * 60000);
  const stageWatch = setInterval(() => {
    if (progress.cycle === null) return;
    const stage = currentStage();
    const key = `${stage.name}:${stage.phase || ''}`;
    if (key !== progress.lastKey) {
      progress.lastKey = key;
      if (PRINTED.has(stage.name)) healthReport();
    }
  }, 20000);

  try {
    if (await runNode(out, path.join('scripts', 'ai', 'ai_preflight.js'), []) !== 0) throw new Error('preflight failed: see debug/ai_preflight_latest.json');
    const evalWorkers = require('./hardware').resolveWorkers(config.ai.training.recipe.workers, 'evaluation', config.ai.training.recipe.autoWorkers);
    // --leader: the line starts from a policy of an earlier run, scored against the champion like a candidate.
    if (options.leader && isV2Policy(championFile)) {
      const championSha = registry.playerSha(championFile);
      say(`${report.paint(`[${report.clock(new Date())}]`, 'dim', color)} Scoring ${rel(options.leader)} as the line's leader`);
      const card = await scorecard({ policy: options.leader, against: championFile, sets: options.evalSets, workers: evalWorkers,
        gate: true, lineage: true });
      const name = registry.shortName(rel(options.leader));
      const leader = { file: rel(options.leader), name, lower: card.lineage.lower, mean: card.lineage.mean, spanPop: card.lineage.spanPop,
        againstSha: championSha, cycle: null };
      state.leader = leader;
      writeState(state);
      say(report.leaderLine(leader, card.lineage, color));
    }
    for (;;) {
      const entries = registry.readRegistry(options.registry);
      const hasChampion = isV2Policy(championFile);
      const n = state.cycles.length + 1;
      const kind = cycleKind(settings, n, hasChampion);
      const ahead = planNow(n, Math.max(0, settings.hours - elapsed()));
      const championSha = hasChampion ? registry.playerSha(championFile) : 'council';
      state.leader = hasChampion ? currentLeader(state.leader, championSha) : null;
      const startFile = leaderFile();
      const leaderName = state.leader && state.leader.file ? `the leader (${state.leader.name})` : 'the champion';
      const estimate = cycleEstimator(rawConfig, settings, options.sets, startFile, measuredPace(state.cycles))(kind).hours;
      const reason = stopReason(state, settings, options, elapsed(), estimate);
      if (reason) { finish('finished', reason); break; }
      const rep = nextRep(settings, entries, state.cycles);
      const dir = path.join(sessionDir, `c${String(n).padStart(2, '0')}_${kind}`);
      state.current = { cycle: n, kind, rep, startedAt: new Date().toISOString(), estimateHours: +estimate.toFixed(3),
        from: continuesChampion(kind) ? rel(startFile) : null };
      writeState(state);
      Object.assign(progress, { cycle: n, kind, planned: n - 1 + Math.max(1, ahead.length), dir: null, cycleStart: Date.now(), estimate,
        focus: cycleRecipe(rawConfig, cycleSets(settings, kind, options.sets)).scenarioFocus.strength > 0,
        bank: { building: false, done: 0, total: 0 }, evaluating: false, detail: null, lastKey: null });
      out.detail(`\n[ai:train] cycle ${n}: ${kind}, rep ${rep}, against ${hasChampion ? 'the champion' : 'the council'}\n`);
      say(`${report.paint(`[${report.clock(new Date())}]`, 'dim', color)} ${report.paint(`Cycle ${n}/${progress.planned} ${kind}`, 'bold', color)} `
        + `started: ${continuesChampion(kind) ? `continues ${leaderName}` : 'trains from scratch'}`
        + `${progress.focus ? ' with more games in its weak scenarios' : ''}, about ${report.duration(estimate)}`);
      if (await runNode(out, path.join('scripts', 'ai', 'ai_preflight.js'), ['--quick']) !== 0) throw new Error('quick preflight failed before a cycle');
      progress.dir = dir;
      const cycleStart = Date.now();
      const result = await train(out, dir, rep, continuesChampion(kind) ? startFile : null, cycleSets(settings, kind, options.sets));
      const record = { cycle: n, kind, rep, dir: rel(dir), startedAt: state.current.startedAt, from: state.current.from, ...trainingTiming(dir) };
      const best = bestLowerBound(entries, championSha, evaluationProtocol(config, options.evalSets, hasChampion ? championFile : 'council'));
      let leaderChange = null;
      let entry = null;
      if (result.stop) {
        Object.assign(record, { verdict: 'stopped', rule: result.stop.rule, reasons: [result.stop.reason] });
        // train_recipe.js records stops in the default registry itself; a custom registry gets them here.
        if (options.registry !== registry.REGISTRY_FILE) {
          registry.recordEntry(registry.entryFromStop(dir, result.stop, { source: 'ai_train' }), options.registry);
        }
        state.stale += 1;
      } else {
        progress.evaluating = true;
        const card = await scorecard({ policy: result.policy, against: hasChampion ? championFile : 'council', sets: options.evalSets,
          workers: evalWorkers, gate: true, lineage: hasChampion });
        progress.evaluating = false;
        fs.writeFileSync(path.join(dir, 'scorecard.json'), `${JSON.stringify(card, null, 1)}\n`);
        // Smoke evaluations never replace the real champion.
        const promoted = card.gate.pass && (card.official || !defaultModels);
        // The beaten comparator's hash, read before a promotion overwrites the champion file.
        const againstSha = registry.playerSha(card.against);
        if (promoted) promote(result.policy, card, championFile);
        registry.recordCard(card, { source: 'ai_train', verdict: promoted ? 'promoted' : null, file: options.registry,
          requireOfficial: options.registry === registry.REGISTRY_FILE, againstSha });
        entry = registry.entryFromCard(card, { source: 'ai_train', verdict: promoted ? 'promoted' : null, againstSha });
        // The line's leader (E250); without a champion the old rule (a better gate lower bound) counts as progress.
        if (hasChampion) {
          leaderChange = nextLeader(state.leader, { promoted, lineage: card.lineage, policy: rel(result.policy), name: entry.name, cycle: n,
            championSha: promoted ? registry.playerSha(championFile) : championSha });
          state.leader = leaderChange.leader;
          record.lineage = card.lineage ? { ok: card.lineage.ok, lower: card.lineage.lower, mean: card.lineage.mean,
            spanPop: card.lineage.spanPop, reasons: card.lineage.reasons } : null;
          record.leader = leaderChange.changed;
        }
        const gained = hasChampion ? leaderChange.changed : (card.gate.pass || card.gate.lowerBound > best);
        state.stale = gained ? 0 : state.stale + 1;
        Object.assign(record, { verdict: entry.verdict, lowerBound: entry.gate.lowerBound, progress: gained,
          rppVsAgainst: entry.horizons[entry.rule.horizon].vsAgainst.rpp.mean,
          ...(entry.horizons[entry.rule.horizon].vsAgainst.ageEnd ? { ageEndVsAgainst: entry.horizons[entry.rule.horizon].vsAgainst.ageEnd.mean } : {}),
          reasons: explain(entry) });
      }
      record.hours = +((Date.now() - cycleStart) / 3.6e6).toFixed(3);
      state.cycles.push(record);
      state.current = null;
      progress.cycle = null;
      writeState(state);
      out.detail(`[ai:train] cycle ${n} ${kind}: ${record.verdict.toUpperCase()} in ${record.hours.toFixed(2)} h; `
        + `no-progress streak ${state.stale}/${settings.patience}\n${record.reasons.map((r) => `  - ${r}\n`).join('')}`);
      report.verdictLines({ now: new Date(), record, entry, explain, championName: entry ? entry.name : '' }, color).forEach(say);
      if (record.lineage) say(report.lineageLine(record.lineage, leaderChange, state.leader, color));
      if (state.stale) say(report.paint(`    ${state.stale} of ${settings.patience} cycles in a row without progress (the loop stops at ${settings.patience})`, 'dim', color));
    }
  } catch (error) {
    clearInterval(ticker);
    clearInterval(stageWatch);
    finish('failed', error.message);
    sayRed(`FAILED: ${error.message}. Full log: ${state.logFile}`);
    process.exitCode = 1;
    return;
  }
  clearInterval(ticker);
  clearInterval(stageWatch);
  const done = state.cycles.slice(state.resumedWith);
  const promoted = done.filter((c) => c.verdict === 'promoted').length;
  const summary = `Done in ${report.duration(elapsed())}: ${done.length} cycles, ${promoted ? `${promoted} promoted` : 'no promotion'} `
    + `(${state.stopReason}). Champion: ${isV2Policy(championFile) ? championName(championFile) : 'none'}. Details: npm run ai:status`;
  say(report.paint(summary, promoted ? 'green' : 'orange', color));
}

module.exports = { loopSettings, cycleSets, cycleKind, nextRep, bestLowerBound, currentLeader, nextLeader, stopReason, evaluationProtocol, measuredPace,
  cycleEstimator, planFrom, trainingStage };

if (require.main === module) {
  main().catch((error) => {
    console.error(`[ai:train] ${error.message}`);
    process.exit(1);
  });
}
