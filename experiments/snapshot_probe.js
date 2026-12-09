'use strict';
/*
Snapshot probe: targeted A/B tests from mid-game snapshots instead of whole games. A change is iterated on short
runs from saved states of the set-D games (the scorecard's mixed 20k plan, endgame on) at the phase it touches, and
only a solid batch is then validated with full games (experiments/solidity_probe.js).

  build    plays the set-D games once with the council and saves a gzip v8 snapshot (config, terminal, state)
           of each game at every tick listed; a manifest records the commit and config they were built from.
  run      plays `--ticks` ticks from every snapshot of one tick with the council, the snapshot's own config plus
           `--set path=value` variants (code changes apply as they are); it stops a game at its first Age end.
  compare  paired per snapshot: deaths by cause, births, population, Underrealm depth, ruins rooms, artifacts,
           expeditions, Age ends, the tick of the last artifact and the workforce within the Age (mean population,
           idle share of the able adults, hungry-or-thirsty share, avoidable deaths per 100 dwarf-years).

Usage:
  node experiments/snapshot_probe.js build --out <dir> [--at 10000,14000] [--games 48] [--seed-base 2800001] [--set path=value ...] [--workers 8]
  node experiments/snapshot_probe.js run --bank <dir> --from 14000 --ticks 4000 [--set path=value ...] [--set state.path=value ...] [--sets-file <json>] [--profile '{"guards":{"u":1}}'] [--workers 8] --out <file>
  node experiments/snapshot_probe.js compare <a.json> <b.json>
  node experiments/snapshot_probe.js summary <run.json> [...]

Snapshots keep the config their game played: a config.json change does not reach them, so test config values with
`--set` (arrays by index: `ruins.rooms.4.hazardChance=0.4`) and rebuild the bank when the game itself changes.
Measurement only: it never writes models/ or config.json.
*/

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const v8 = require('v8');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
// The reward's avoidable causes, the single definition (src/ai/outcome_reward.js; guild missions included, EVIDENCE.md 6.1).
const { AVOIDABLE_CAUSES: AVOIDABLE } = require('../src/ai/outcome_reward');
const WORK_SAMPLE = 20;
const DISTRESS = 0.6;

function parseArgs(argv) {
  const options = { mode: argv[0], at: '10000,14000', games: 48, seedBase: 2800001, workers: 8, set: [], files: [] };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { options.files.push(arg); continue; }
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (key === 'set') options.set.push(argv[i + 1]);
    // --sets-file <json>: an array of `path=value` strings (variants too long or awkward for the shell).
    else if (key === 'setsFile') options.set.push(...JSON.parse(fs.readFileSync(argv[i + 1], 'utf8')));
    else options[key] = argv[i + 1];
    i += 1;
  }
  for (const key of ['games', 'seedBase', 'workers', 'from', 'ticks']) if (options[key] !== undefined) options[key] = Number(options[key]);
  options.at = String(options.at).split(',').map(Number).filter((t) => t > 0).sort((a, b) => a - b);
  return options;
}

// The set-D episode plan of the scorecard's 20k horizon (the same games as experiments/solidity_probe.js).
function setDOptions(config, options, ticks) {
  const ev = config.ai.evaluation;
  const horizon = ev.horizons.find((h) => h.name === '20k');
  return { plan: horizon.plan, ticks, episodes: options.games, seedBase: options.seedBase, sampleEvery: 250,
    stepTicks: ev.councilStepTicks, rewardEvery: ev.rewardEveryTicks,
    ...(horizon.plan === 'mixed' ? { scenarios: horizon.scenarios.join(',') } : {}),
    set: ['endgame.enabled=true'], players: 'default', workers: 1 };
}

const artifactCount = (state) => Object.values((state.ruins && state.ruins.artifactsFound) || {}).filter(Boolean).length;
const cycleCount = (state) => Number((state.cycleStats && state.cycleStats.count) || 0);

// The advance as the state shows it (read-only).
function advanceOf(state) {
  const ruins = state.ruins || {};
  const stats = ruins.stats || {};
  return { tick: Number(state.tick || 0), pop: (state.dwarves || []).length, depth: Number((state.underrealm && state.underrealm.maxUnlockedDepth) || 0),
    rooms: Number(ruins.roomsCleared || 0), artifacts: artifactCount(state), started: Number(stats.started || 0),
    won: Number(stats.successes || 0), lost: Number(stats.failures || 0), cycles: cycleCount(state) };
}

function sourceDigest() {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'config.json'))).digest('hex').slice(0, 16);
}

function gitHead() {
  try { return execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch (error) { return null; }
}

// Worker: build one game's snapshots, or play one snapshot forward.
function runWorker() {
  const probe = require(path.join(ROOT, 'experiments', 'challenge_probe.js'));
  const { task, options, mode, at, out } = workerData;
  if (mode === 'build') {
    const saved = [];
    const wanted = new Set(at);
    probe.runEpisode(task, options, { after(state, config, tick, runtime) {
      if (!wanted.has(tick)) return;
      // The probe watches the stockpile through a Proxy; the snapshot keeps a plain copy.
      const file = `${task.scenario}_${task.seed}_t${tick}.v8.gz`;
      const payload = zlib.gzipSync(v8.serialize({ version: probe.SNAPSHOT_VERSION, task: { seed: task.seed, scenario: task.scenario }, config, runtime,
        state: { ...state, stockpile: { ...state.stockpile } } }), { level: 6 });
      fs.writeFileSync(path.join(out, `${file}.partial`), payload);
      fs.renameSync(path.join(out, `${file}.partial`), path.join(out, file));
      saved.push({ file, seed: task.seed, scenario: task.scenario, tick, ...advanceOf(state), bytes: payload.length });
    } });
    parentPort.postMessage({ saved });
    return;
  }
  let last = null;
  let lastArtifactTick = null;
  let cycleEndTick = null;
  // Milestones (first tick each room count, artifact count and depth is reached) and the time share of each
  // readiness-gate state, so a run shows where the advance waits.
  const milestones = { rooms: {}, artifacts: {}, depth: {} };
  const gate = {};
  // Workforce and distress every `WORK_SAMPLE` ticks within the Age: population, able adults, those at work,
  // hungry or thirsty dwarves (the solidity probe's distress threshold).
  const { workforceState } = require(path.join(ROOT, 'src', 'simulation', 'people', 'life_stages'));
  const work = { n: 0, pop: 0, able: 0, busy: 0, distress: 0, yearTicks: null };
  // `--profile '{"guards":{"u":1}}'`: lever heads held at u (0 low, 1 high) over the council's choice, as in solidity_probe.
  const profile = options.profile || {};
  const forced = {};
  for (const [name, entry] of Object.entries(profile)) forced[name] = Number(entry.u);
  const episode = probe.runEpisode(task, options, {
    action(state, config, tick, action) {
      if (!Object.keys(forced).length) return action;
      return { ...(action || {}), levers: { ...((action && action.levers) || {}), ...forced } };
    },
    after(state, config) {
      if (cycleCount(state) <= task.start.cycles && Number(state.tick || 0) % WORK_SAMPLE === 0) {
        work.n += 1;
        if (!work.yearTicks) {
          const seasons = config.seasons || {};
          work.yearTicks = Number(seasons.durationTicks || 200) * (Array.isArray(seasons.order) ? seasons.order.length : 4);
        }
        for (const dwarf of state.dwarves) {
          work.pop += 1;
          // Explorers' Guild members away count as able adults at work (EVIDENCE.md 6.1 rule).
          const role = workforceState(dwarf, config);
          if (role) { work.able += 1; if (role === 'busy') work.busy += 1; }
          const needs = dwarf.needs || {};
          if (Number(needs.hunger || 0) >= DISTRESS || Number(needs.thirst || 0) >= DISTRESS) work.distress += 1;
        }
      }
      if (cycleCount(state) > task.start.cycles) {
        // The reset replaced the state (tick 0): the Age ended on the tick after the last one recorded.
        if (cycleEndTick === null) cycleEndTick = last ? last.tick + 1 : task.start.tick + 1;
        return;
      }
      const now = advanceOf(state);
      if (last && now.artifacts > last.artifacts) lastArtifactTick = now.tick;
      for (const key of ['rooms', 'artifacts', 'depth']) if (milestones[key][now[key]] === undefined) milestones[key][now[key]] = now.tick;
      const g = (state.ruins && state.ruins.readinessGate) || {};
      const gateKey = `${g.status || '-'}:${g.reason || '-'}`;
      gate[gateKey] = (gate[gateKey] || 0) + 1;
      last = now;
    },
    stop(state) { return cycleCount(state) > task.start.cycles; },
  });
  const summary = probe.summarize(episode);
  const deaths = summary.deaths || {};
  parentPort.postMessage({ file: task.file, seed: task.seed, scenario: task.scenario, start: task.start, end: last,
    played: episode.stoppedTick || options.ticks, cycleEndTick, lastArtifactTick, milestones, gate, work, births: summary.births, deaths,
    avoidable: AVOIDABLE.reduce((a, cause) => a + Number(deaths[cause] || 0), 0), finalPop: summary.final_pop });
}

// Run a list of worker jobs with at most `workers` at once; results in job order.
function pool(jobs, workers, label) {
  const results = new Array(jobs.length);
  let next = 0;
  let done = 0;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let active = 0;
    const launch = () => {
      if (next >= jobs.length) { if (active === 0) resolve(results); return; }
      const index = next;
      next += 1;
      active += 1;
      const worker = new Worker(__filename, { workerData: jobs[index] });
      worker.once('message', (result) => {
        results[index] = result;
        done += 1;
        console.log(`[snapshot] ${label} ${done}/${jobs.length} ${label === 'run' ? `${result.scenario} seed=${result.seed} art ${result.start.artifacts}->${result.end ? result.end.artifacts : '?'}${result.cycleEndTick ? ` age-end t${result.cycleEndTick}` : ''}` : `seed=${jobs[index].task.seed}`} ${((Date.now() - started) / 1000).toFixed(0)}s`);
      });
      worker.once('error', reject);
      worker.once('exit', () => { active -= 1; launch(); });
    };
    for (let i = 0; i < Math.min(workers, jobs.length); i += 1) launch();
  });
}

async function build(options) {
  if (!options.out) throw new Error('--out <dir> is required');
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const probe = require(path.join(ROOT, 'experiments', 'challenge_probe.js'));
  const config = loadConfig();
  const base = setDOptions(config, options, options.at[options.at.length - 1]);
  // `--set` values reach the games the bank is built from (and stay in each snapshot's config).
  const popts = { ...base, set: [...base.set, ...options.set] };
  const tasks = probe.buildTasks(popts, config);
  fs.mkdirSync(options.out, { recursive: true });
  const results = await pool(tasks.map((task) => ({ mode: 'build', task, options: popts, at: options.at, out: path.resolve(options.out) })), options.workers, 'build');
  const entries = results.flatMap((r) => r.saved);
  const manifest = { version: probe.SNAPSHOT_VERSION, gameVersion: require(path.join(ROOT, 'package.json')).version, head: gitHead(),
    configDigest: sourceDigest(), node: process.versions.node, at: options.at, games: options.games, seedBase: options.seedBase, set: popts.set, entries };
  fs.writeFileSync(path.join(options.out, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
  console.log(`[snapshot] ${entries.length} snapshots in ${options.out} (commit ${manifest.head}, config ${manifest.configDigest})`);
}

async function run(options) {
  if (!options.bank || !options.from || !options.ticks || !options.out) throw new Error('run needs --bank, --from, --ticks and --out');
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const manifest = JSON.parse(fs.readFileSync(path.join(options.bank, 'manifest.json'), 'utf8'));
  if (manifest.configDigest !== sourceDigest()) console.log('[snapshot] note: config.json changed since the bank was built; snapshots keep their own config');
  const config = loadConfig();
  const base = setDOptions(config, options, options.ticks);
  const popts = { ...base, set: options.set, ...(options.profile ? { profile: JSON.parse(options.profile) } : {}) };
  const entries = manifest.entries.filter((e) => e.tick === options.from);
  if (!entries.length) throw new Error(`no snapshot at tick ${options.from} in ${options.bank}`);
  const jobs = entries.map((e) => ({ mode: 'run', options: popts,
    task: { seed: e.seed, scenario: e.scenario, player: 'default', file: e.file, snapshot: path.resolve(options.bank, e.file),
      start: { tick: e.tick, pop: e.pop, depth: e.depth, rooms: e.rooms, artifacts: e.artifacts, started: e.started, won: e.won, lost: e.lost, cycles: e.cycles } } }));
  const results = await pool(jobs, options.workers, 'run');
  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  fs.writeFileSync(options.out, `${JSON.stringify({ options, bank: { head: manifest.head, configDigest: manifest.configDigest }, results })}\n`);
  console.log(`[snapshot] wrote ${options.out}`);
  summarizeRun(results);
}

// Per-game metrics compared by `compare` and printed after a run.
const METRICS = [
  ['ageEnded', (r) => (r.cycleEndTick ? 1 : 0)],
  ['artifactsGained', (r) => (r.end ? r.end.artifacts - r.start.artifacts : 0)],
  ['artifactsEnd', (r) => (r.end ? r.end.artifacts : r.start.artifacts)],
  ['roomsEnd', (r) => (r.end ? r.end.rooms : r.start.rooms)],
  ['depthEnd', (r) => (r.end ? r.end.depth : r.start.depth)],
  ['expeditions', (r) => (r.end ? r.end.started - r.start.started : 0)],
  ['won', (r) => (r.end ? r.end.won - r.start.won : 0)],
  ['lost', (r) => (r.end ? r.end.lost - r.start.lost : 0)],
  ['avoidable', (r) => r.avoidable],
  ['deepRaid', (r) => Number(r.deaths.deepRaid || 0)],
  ['ruins', (r) => Number(r.deaths.ruins || 0)],
  ['disease', (r) => Number(r.deaths.disease || 0)],
  ['starvation', (r) => Number(r.deaths.starvation || 0)],
  ['raid', (r) => Number(r.deaths.raid || 0)],
  ['births', (r) => Number(r.births || 0)],
  ['finalPop', (r) => Number(r.finalPop || 0)],
  // Workforce (runs recorded before these fields read 0): mean population, share of able adults without a job,
  // share of dwarves hungry or thirsty, avoidable deaths per 100 dwarf-years within the Age.
  ['meanPop', (r) => (r.work && r.work.n ? r.work.pop / r.work.n : 0)],
  ['idleShare', (r) => (r.work && r.work.able ? 1 - r.work.busy / r.work.able : 0)],
  ['distressShare', (r) => (r.work && r.work.pop ? r.work.distress / r.work.pop : 0)],
  ['avoidRate', (r) => (r.work && r.work.pop ? (100 * r.avoidable) / ((r.work.pop * WORK_SAMPLE) / (r.work.yearTicks || 800)) : 0)],
];

const mean = (list) => (list.length ? list.reduce((a, v) => a + v, 0) / list.length : 0);
function stat(list) {
  const m = mean(list);
  const sd = list.length > 1 ? Math.sqrt(list.reduce((a, v) => a + (v - m) ** 2, 0) / (list.length - 1)) : 0;
  return { m, se: sd / Math.sqrt(Math.max(1, list.length)) };
}

function groups(results) {
  return [['all', results], ['standard', results.filter((r) => r.scenario === 'standard')], ['hard', results.filter((r) => r.scenario !== 'standard')]]
    .filter(([, list]) => list.length);
}

function gateShares(list) {
  const total = {};
  let ticks = 0;
  for (const r of list) for (const [key, n] of Object.entries(r.gate || {})) { total[key] = (total[key] || 0) + n; ticks += n; }
  return Object.entries(total).sort((a, b) => b[1] - a[1]).map(([key, n]) => `${key} ${Math.round((100 * n) / Math.max(1, ticks))}%`).join(', ');
}

// Mean tick at which a milestone value is first reached, over the games that reach it.
function milestoneLine(list, key, values) {
  return values.map((v) => {
    const ticks = list.map((r) => r.milestones && r.milestones[key] && r.milestones[key][v]).filter((t) => t !== undefined);
    return `${v}:${ticks.length ? `${mean(ticks).toFixed(0)}(${ticks.length})` : '-'}`;
  }).join(' ');
}

function summarizeRun(results) {
  for (const [name, list] of groups(results)) {
    const ended = list.filter((r) => r.cycleEndTick);
    console.log(`[${name}, ${list.length}] ${METRICS.map(([key, f]) => `${key} ${stat(list.map(f)).m.toFixed(2)}`).join(', ')}; `
      + `Age ends ${ended.length} at tick ${ended.length ? mean(ended.map((r) => r.cycleEndTick)).toFixed(0) : '-'}`);
    console.log(`  gate: ${gateShares(list)}`);
    console.log(`  rooms first reached: ${milestoneLine(list, 'rooms', [1, 2, 3, 4, 5])}`);
    console.log(`  artifacts first reached: ${milestoneLine(list, 'artifacts', [1, 2, 4, 6, 8, 10])}`);
  }
}

function compare(files) {
  const [a, b] = files.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
  const byFile = new Map(a.results.map((r) => [r.file, r]));
  const pairs = b.results.filter((r) => byFile.has(r.file)).map((r) => [byFile.get(r.file), r]);
  console.log(`${path.basename(files[0])} -> ${path.basename(files[1])}: ${pairs.length} paired snapshots, ${b.options.ticks} ticks from t${b.options.from}; `
    + `variant ${(b.options.set || []).join(' ') || '(none)'}${b.options.profile ? ` profile ${b.options.profile}` : ''} vs ${(a.options.set || []).join(' ') || '(none)'}${a.options.profile ? ` profile ${a.options.profile}` : ''}`);
  for (const [name, list] of [['all', pairs], ['standard', pairs.filter(([, r]) => r.scenario === 'standard')], ['hard', pairs.filter(([, r]) => r.scenario !== 'standard')]]) {
    if (!list.length) continue;
    console.log(`\n[${name}, ${list.length}]`);
    for (const [key, f] of METRICS) {
      const d = stat(list.map(([x, y]) => f(y) - f(x)));
      const z = d.se > 0 ? (d.m / d.se).toFixed(2) : '-';
      console.log(` ${key.padEnd(16)} ${mean(list.map(([x]) => f(x))).toFixed(2)} -> ${mean(list.map(([, y]) => f(y))).toFixed(2)}  paired ${d.m >= 0 ? '+' : ''}${d.m.toFixed(2)} (se ${d.se.toFixed(2)}, z ${z})`);
    }
    const ends = (pick) => list.map(pick).filter((r) => r.cycleEndTick).map((r) => r.cycleEndTick);
    const ea = ends(([x]) => x);
    const eb = ends(([, y]) => y);
    console.log(` Age-end tick     ${ea.length ? mean(ea).toFixed(0) : '-'} (${ea.length}) -> ${eb.length ? mean(eb).toFixed(0) : '-'} (${eb.length})`);
  }
}

if (isMainThread) {
  if (require.main === module) {
    const options = parseArgs(process.argv.slice(2));
    const modes = { build, run, compare: (o) => compare(o.files), summary: (o) => o.files.forEach((file) => { console.log(file); summarizeRun(JSON.parse(fs.readFileSync(file, 'utf8')).results); }) };
    if (!modes[options.mode]) {
      console.error('usage: snapshot_probe.js build|run|compare (see the header)');
      process.exit(1);
    }
    Promise.resolve(modes[options.mode](options)).catch((error) => { console.error(error); process.exit(1); });
  }
} else {
  runWorker();
}

module.exports = { advanceOf, METRICS };
