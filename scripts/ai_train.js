#!/usr/bin/env node
'use strict';

// Autonomous training loop (STRATEGY.md step A3, `npm run ai:train`): train, judge, promote, repeat,
// unattended, with every cycle ending in a recorded verdict.
//
//   node scripts/ai_train.js [--hours 8] [--patience 4] [--cycles N] [--session <dir>] [--dry-run]
//     [--set <recipe path>=<json>]...        extra recipe overrides for every cycle (smoke tests)
//     [--eval-set <ai.evaluation path>=<json>]...   evaluation overrides (smoke tests; never promote into models/)
//     [--models <dir>] [--registry <file>]   champion folder and registry (default models/, models/registry.jsonl)
//
// Settings in ai.training.loop: `cycle` alternates kinds of run, `fresh` (the recipe from random weights,
// a new seed each time) and `continue` (the champion's weights and optimizer, with the gentler `sets`);
// `hours` is the time budget of one call (no cycle starts that the average cycle of its kind would push
// past it); `patience` stops the loop after that many cycles in a row with neither a promotion nor a new
// best gate lower bound against the champion; `repBase` keeps the loop's training seeds apart from the
// hand-run replicates (each cycle takes the next unused rep number in the registry).
//
// One cycle: quick preflight, scripts/train_recipe.js into <session>/c<NN>_<kind>, the staged scorecard
// against the champion (or the council when there is none), promotion with the champion archived for
// `npm run ai:rollback` when the gate passes, one registry line. A run stopped by a live guardrail
// counts as a cycle without progress; any other failure stops the loop. A full preflight runs once at
// the start. The state (<session>/loop.json, copied to debug/ai_train_latest.json for npm run ai:status)
// lets a second call with the same --session resume where the first stopped.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const registry = require('./ai_registry');
const LATEST_FILE = path.join(ROOT, 'debug', 'ai_train_latest.json');
const DEFAULT_MODELS = path.join(ROOT, 'models');

function parseArgs(argv) {
  const options = { hours: null, patience: null, cycles: null, session: null, dryRun: false, sets: [], evalSets: [],
    models: DEFAULT_MODELS, registry: registry.REGISTRY_FILE };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--hours') options.hours = Number(next());
    else if (arg === '--patience') options.patience = Number(next());
    else if (arg === '--cycles') options.cycles = Number(next());
    else if (arg === '--session') options.session = path.resolve(next());
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--set') options.sets.push(next());
    else if (arg === '--eval-set') options.evalSets.push(next());
    else if (arg === '--models') options.models = path.resolve(next());
    else if (arg === '--registry') options.registry = path.resolve(next());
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
  if (!(loop.hours > 0)) throw new Error('ai.training.loop.hours must be positive');
  for (const key of ['patience', 'repBase']) {
    if (!Number.isInteger(loop[key]) || loop[key] < (key === 'repBase' ? 0 : 1)) throw new Error(`ai.training.loop.${key} must be an integer`);
  }
  return { cycle: loop.cycle, hours: options.hours || loop.hours, patience: options.patience || loop.patience,
    repBase: loop.repBase, sets: loop.sets };
}

// Recipe --set arguments of one cycle kind (config sets first, then the command line's).
function cycleSets(settings, kind, extra = []) {
  return [...Object.entries(settings.sets[kind]).map(([key, value]) => `${key}=${JSON.stringify(value)}`), ...extra];
}

// True for cycle kinds that start from the champion's weights (every kind but 'fresh').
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

// Why the loop should not start another cycle (null = go on).
function stopReason(state, settings, options, elapsedHours, kind) {
  if (options.cycles && state.cycles.length - state.resumedWith >= options.cycles) return `${options.cycles} cycles done`;
  if (state.stale >= settings.patience) return `patience: ${state.stale} cycles in a row without a promotion or a better gate lower bound`;
  // Estimate: this kind's average cycle so far, else the longest average of any kind (a first focus cycle
  // after fresh and continue ones), else none: a call always starts its first cycle.
  const average = (list) => list.reduce((s, c) => s + c.hours, 0) / list.length;
  const done = state.cycles.filter((c) => c.hours > 0);
  const same = done.filter((c) => c.kind === kind);
  const kinds = [...new Set(done.map((c) => c.kind))];
  const estimate = same.length ? average(same) : (kinds.length ? Math.max(...kinds.map((k) => average(done.filter((c) => c.kind === k)))) : 0);
  if (elapsedHours + estimate > settings.hours) return `time budget: ${elapsedHours.toFixed(2)} h used of ${settings.hours} h`;
  return null;
}

// Keep a Mac awake while the loop runs (caffeinate exits with this process).
function stayAwake() {
  if (process.platform !== 'darwin') return;
  try {
    spawn('caffeinate', ['-is', '-w', String(process.pid)], { detached: true, stdio: 'ignore' }).unref();
  } catch (error) {
    console.log(`[ai:train] caffeinate unavailable (${error.message}): keep the machine awake yourself`);
  }
}

// Run a node script from the repository root with streamed output; returns the exit status.
// The child script running now (preflight or training), so a stop signal can end it with the loop.
let currentChild = null;

function runNode(script, args) {
  console.log(`[ai:train] node ${script} ${args.map((a) => (path.isAbsolute(a) ? path.relative(ROOT, a) : a)).join(' ')}`);
  // Asynchronous and in its own process group: the loop stays responsive to signals while a child runs,
  // and stopChildren() ends the whole group (train_recipe.js, the Python trainer and its ai_server workers).
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, script), ...args], { cwd: ROOT, stdio: 'inherit', detached: true });
    currentChild = child;
    child.on('error', (error) => { currentChild = null; reject(error); });
    child.on('exit', (code) => { currentChild = null; resolve(code); });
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

// Train one cycle; returns the run folder's policy, or a guardrail stop.
async function train(dir, rep, from, sets) {
  if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, 'run.json'))) {
    console.log(`[ai:train] ${path.basename(dir)} was interrupted; restarting it`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (!fs.existsSync(path.join(dir, 'run.json'))) {
    const status = await runNode(path.join('scripts', 'train_recipe.js'), ['--out', dir, '--rep', String(rep),
      ...(from ? ['--from', from] : []), ...sets.flatMap((s) => ['--set', s])]);
    const stops = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^guardrail_.*\.json$/.test(f)) : [];
    if (status !== 0 && stops.length) return { stop: JSON.parse(fs.readFileSync(path.join(dir, stops[0]), 'utf8')) };
    if (status !== 0) throw new Error(`training failed in ${path.relative(ROOT, dir)} (exit ${status}); see its phase logs`);
  }
  return { policy: path.join(dir, 'p.json') };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const config = loadConfig(path.join(ROOT, 'config.json'));
  const settings = loopSettings(config, options);
  const defaultModels = path.resolve(options.models) === DEFAULT_MODELS;
  const championFile = path.join(options.models, 'policy_best.json');
  const today = new Date().toISOString().slice(0, 10);
  const sessionDir = options.session || path.join(ROOT, 'experiments', 'runs', `${today}_train`);
  fs.mkdirSync(sessionDir, { recursive: true });
  const stateFile = path.join(sessionDir, 'loop.json');
  const previous = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
  if (previous && previous.status === 'running') {
    let alive = false;
    try { process.kill(previous.pid, 0); alive = previous.pid !== process.pid; } catch (error) { alive = false; }
    if (alive) throw new Error(`another ai:train loop (pid ${previous.pid}) is running in ${path.relative(ROOT, sessionDir)}`);
  }
  const state = {
    session: path.relative(ROOT, sessionDir) || sessionDir, sessionDir, pid: process.pid, status: 'running', stopReason: null,
    startedAt: (previous && previous.startedAt) || new Date().toISOString(), resumedAt: previous ? new Date().toISOString() : null,
    hours: settings.hours, patience: settings.patience, cycle: settings.cycle, cycles: (previous && previous.cycles) || [],
    stale: (previous && previous.stale) || 0, current: null, models: path.relative(ROOT, options.models) || options.models,
  };
  state.resumedWith = state.cycles.length;
  const { scorecard, promote, isV2Policy } = require('./scorecard');
  const { explain } = require('./ai_status');
  const started = Date.now();
  if (options.dryRun) {
    const entries = registry.readRegistry(options.registry);
    const hasChampion = isV2Policy(championFile);
    const planned = [...state.cycles];
    for (let n = state.cycles.length + 1; n <= state.cycles.length + (options.cycles || settings.cycle.length); n += 1) {
      const kind = cycleKind(settings, n, hasChampion);
      const rep = nextRep(settings, entries, planned);
      planned.push({ rep });
      console.log(`[ai:train] dry run: cycle ${n} ${kind} rep ${rep}${continuesChampion(kind) ? ` from ${path.relative(ROOT, championFile)}` : ''} sets ${cycleSets(settings, kind, options.sets).join(' ') || '-'}`);
    }
    console.log(`[ai:train] dry run: budget ${settings.hours} h, patience ${settings.patience}, champion ${hasChampion ? path.relative(ROOT, championFile) : 'none (council)'}`);
    return;
  }
  stayAwake();
  writeState(state);
  const finish = (status, reason) => {
    Object.assign(state, { status, stopReason: reason, current: null, finishedAt: new Date().toISOString() });
    writeState(state);
  };
  // A stop ends the running child group too: `kill <pid>` or Ctrl-C stops the loop at once, not after the cycle.
  const stop = (reason, code) => { stopChildren(); finish('interrupted', reason); process.exit(code); };
  process.on('SIGINT', () => stop('stopped by the user (Ctrl-C)', 130));
  process.on('SIGTERM', () => stop('stopped by a signal', 143));

  try {
    if (await runNode(path.join('scripts', 'ai_preflight.js'), []) !== 0) throw new Error('preflight failed: see debug/ai_preflight_latest.json');
    for (;;) {
      const entries = registry.readRegistry(options.registry);
      const hasChampion = isV2Policy(championFile);
      const n = state.cycles.length + 1;
      const kind = cycleKind(settings, n, hasChampion);
      const reason = stopReason(state, settings, options, (Date.now() - started) / 3.6e6, kind);
      if (reason) { finish('finished', reason); break; }
      const rep = nextRep(settings, entries, state.cycles);
      const dir = path.join(sessionDir, `c${String(n).padStart(2, '0')}_${kind}`);
      const championSha = hasChampion ? registry.playerSha(championFile) : 'council';
      state.current = { cycle: n, kind, rep, startedAt: new Date().toISOString() };
      writeState(state);
      console.log(`\n[ai:train] cycle ${n}: ${kind}, rep ${rep}, against ${hasChampion ? 'the champion' : 'the council'}`);
      if (await runNode(path.join('scripts', 'ai_preflight.js'), ['--quick']) !== 0) throw new Error('quick preflight failed before a cycle');
      const cycleStart = Date.now();
      const result = await train(dir, rep, continuesChampion(kind) ? championFile : null, cycleSets(settings, kind, options.sets));
      const record = { cycle: n, kind, rep, dir: path.relative(ROOT, dir), startedAt: state.current.startedAt };
      const best = bestLowerBound(entries, championSha, evaluationProtocol(config, options.evalSets, hasChampion ? championFile : 'council'));
      if (result.stop) {
        Object.assign(record, { verdict: 'stopped', rule: result.stop.rule, reasons: [result.stop.reason] });
        // train_recipe.js records stops in the default registry itself; a custom registry gets them here.
        if (options.registry !== registry.REGISTRY_FILE) {
          registry.recordEntry(registry.entryFromStop(dir, result.stop, { source: 'ai_train' }), options.registry);
        }
        state.stale += 1;
      } else {
        const card = await scorecard({ policy: result.policy, against: hasChampion ? championFile : 'council', sets: options.evalSets,
          workers: config.ai.training.recipe.workers, gate: true });
        fs.writeFileSync(path.join(dir, 'scorecard.json'), `${JSON.stringify(card, null, 1)}\n`);
        // Smoke evaluations never replace the real champion.
        const promoted = card.gate.pass && (card.official || !defaultModels);
        // The beaten comparator's hash, read before a promotion overwrites the champion file.
        const againstSha = registry.playerSha(card.against);
        if (promoted) promote(result.policy, card, championFile);
        registry.recordCard(card, { source: 'ai_train', verdict: promoted ? 'promoted' : null, file: options.registry,
          requireOfficial: options.registry === registry.REGISTRY_FILE, againstSha });
        const progress = card.gate.pass || card.gate.lowerBound > best;
        state.stale = progress ? 0 : state.stale + 1;
        const entry = registry.entryFromCard(card, { source: 'ai_train', verdict: promoted ? 'promoted' : null, againstSha });
        Object.assign(record, { verdict: entry.verdict, lowerBound: entry.gate.lowerBound, progress,
          rppVsAgainst: entry.horizons[entry.rule.horizon].vsAgainst.rpp.mean, reasons: explain(entry) });
      }
      record.hours = +((Date.now() - cycleStart) / 3.6e6).toFixed(3);
      state.cycles.push(record);
      state.current = null;
      writeState(state);
      console.log(`[ai:train] cycle ${n} ${kind}: ${record.verdict.toUpperCase()} in ${record.hours.toFixed(2)} h; `
        + `no-progress streak ${state.stale}/${settings.patience}`);
      record.reasons.forEach((r) => console.log(`  - ${r}`));
    }
  } catch (error) {
    finish('failed', error.message);
    throw error;
  }
  const promoted = state.cycles.filter((c) => c.verdict === 'promoted').length;
  console.log(`\n[ai:train] ${state.stopReason}. ${state.cycles.length} cycles, ${promoted} promoted. Details: npm run ai:status`);
}

module.exports = { loopSettings, cycleSets, cycleKind, nextRep, bestLowerBound, stopReason, evaluationProtocol };

if (require.main === module) {
  main().catch((error) => {
    console.error(`[ai:train] ${error.message}`);
    process.exit(1);
  });
}
