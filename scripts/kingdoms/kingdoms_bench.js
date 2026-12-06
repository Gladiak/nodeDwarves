#!/usr/bin/env node
'use strict';

// Seven Kingdoms performance profiles (blueprint 8, M4), `npm run kingdoms:bench`.
//
// Headless: seeded seven-hold worlds measured from foundation (2, 4 and 7 holds), from the first boundary with
// about 1,050 dwarves (`standard`) and from tick 8,000 (`late`), on the serial oracle and on 1, 2, 4 and 7
// worker threads, `--reps` times in rotating order after a warm-up. Each run reports world ticks per second,
// colony ticks per second, block (barrier) time percentiles, the workers' idle share at the barrier and the
// slowest-to-median colony time, main-thread GC, peak RSS (the whole process, worker threads included), the
// game's pause to capture a save (the workers serialize their colonies in parallel), the whole save text's
// time and size, and the final digest, which must equal the serial run's.
//
// TUI (`--tui`): the real World map loop driven through a fake 120x40 terminal at 1x for `--tui-seconds`
// (600) with saving and autosave on, one key every two seconds; it reports world ticks per second, frame
// intervals, key-to-frame latency, autosaves (written in the background), the wait on leaving for the exit
// save and peak RSS for each executor in `--tui-executors`.
//
// Snapshots are cached in `.cache/kingdoms_bench/` by simulation sources, config and Node major. The report
// goes to `--out` (debug/kingdoms_bench_latest.json); `--compare <report>` prints the ratio to an earlier one.

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PerformanceObserver, performance } = require('node:perf_hooks');
const { parseArgs } = require('node:util');
const { setTimeout: delay, setImmediate: yieldLoop } = require('node:timers/promises');
const { loadConfig } = require('../../src/config');
const { checkNodeVersion, detectHardware, nodeMajor } = require('../ai/hardware');
const { advanceWorld, createWorld } = require('../../src/modes/kingdoms/world');
const { autoAtlasSites, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
const { captureWorld, decodeWorld, encodeWorld, getWorldSaveSettings } = require('../../src/modes/kingdoms/persistence');
const { worldDigest } = require('../../src/modes/kingdoms/digest');
const { attachExecutor, closeExecutor } = require('../../src/modes/kingdoms/executor');
const { holdPopulation, isHoldActive } = require('../../src/modes/kingdoms/hold');
const { playKingdoms } = require('../../src/modes/kingdoms/launch');

const ROOT = path.join(__dirname, '..', '..');
const STANDARD_POPULATION = 1050;
const LATE_TICK = 8000;

function percentile(values, share) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

function median(values) {
  return percentile(values, 0.5);
}

const round = (value, digits = 1) => (Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);

// The cache key of the snapshot bank: everything that decides a world's state, nothing presentational.
function snapshotKey(config) {
  const hash = crypto.createHash('sha256').update(JSON.stringify(config)).update(`node${nodeMajor()}`);
  const files = ['src/session/game_session.js', 'src/session/session_random.js'];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true })) {
      const relative = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(relative);
      else if (entry.name.endsWith('.js')) files.push(relative);
    }
  };
  ['src/simulation', 'src/state', 'src/ai', 'src/modes/kingdoms'].forEach(visit);
  for (const file of files.sort()) hash.update(file).update('\0').update(fs.readFileSync(path.join(ROOT, file)));
  return hash.digest('hex').slice(0, 16);
}

function spec(config, seed, controller, holds) {
  return { seed, controller, preset: 'atlas', scenario: 'balanced',
    locations: autoAtlasSites(createWorldAtlas(config, seed), holds) };
}

// The standard and late snapshots of one seed, played on the serial oracle once and cached.
function snapshots(config, seed, controller) {
  const directory = path.join(ROOT, '.cache', 'kingdoms_bench', snapshotKey(config));
  const file = (profile) => path.join(directory, `${seed}-${controller}-${profile}.json`);
  if (fs.existsSync(file('standard')) && fs.existsSync(file('late'))) {
    return { standard: fs.readFileSync(file('standard'), 'utf8'), late: fs.readFileSync(file('late'), 'utf8') };
  }
  fs.mkdirSync(directory, { recursive: true });
  const world = createWorld(config, spec(config, seed, controller, 7), { executor: { mode: 'serial' } });
  const population = () => world.kingdoms.reduce((sum, kingdom) => sum + holdPopulation(kingdom), 0);
  const result = {};
  while (world.tick < LATE_TICK) {
    advanceWorld(world, 100);
    if (!result.standard && population() >= STANDARD_POPULATION) result.standard = encodeWorld(world, 'manual');
  }
  result.late = encodeWorld(world, 'manual');
  result.standard ||= result.late;
  fs.writeFileSync(file('standard'), result.standard);
  fs.writeFileSync(file('late'), result.late);
  process.stderr.write(`[kingdoms:bench] snapshots of seed ${seed} (${controller}) built\n`);
  return result;
}

function executorOverrides(name) {
  return name === 'serial' ? { mode: 'serial' } : { mode: 'workers', workers: Number(name) };
}

let gcMs = 0;
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) gcMs += entry.duration;
}).observe({ entryTypes: ['gc'] });

// One measured run: warm-up, then barrier blocks up to `ticks`, then one checkpoint.
async function measure(config, source, executorName, ticks, warmup) {
  const executor = executorOverrides(executorName);
  const world = typeof source === 'string'
    ? attachExecutor(decodeWorld(source, config).world, config, executor)
    : createWorld(config, source, { executor });
  try {
    const barrier = world.market?.settings.barrierTicks || 10;
    const step = (count) => advanceWorld(world, Math.min(count, barrier - (world.tick % barrier)));
    const warmEnd = world.tick + warmup;
    while (world.tick < warmEnd) step(warmEnd - world.tick);
    await yieldLoop();
    const startTick = world.tick;
    const gcBefore = gcMs;
    const blocks = [];
    const idle = [];
    const imbalance = [];
    let colonyTicks = 0;
    let populationSum = 0;
    let rssPeak = process.memoryUsage.rss();
    const started = performance.now();
    while (world.tick < startTick + ticks) {
      const before = world.tick;
      const active = world.kingdoms.filter(isHoldActive).length;
      const t0 = performance.now();
      step(startTick + ticks - world.tick);
      const ms = performance.now() - t0;
      if (world.tick === before) break;
      blocks.push(ms);
      colonyTicks += active * (world.tick - before);
      populationSum += world.kingdoms.reduce((sum, kingdom) => sum + holdPopulation(kingdom), 0);
      rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
      const last = world.executor.lastBlock;
      if (world.executor.mode === 'workers' && last) {
        idle.push(1 - last.workerMs.reduce((sum, value) => sum + value, 0) / (last.workerMs.length * ms));
        const times = Object.values(last.busyMs);
        imbalance.push(Math.max(...times) / Math.max(1e-9, median(times)));
      }
    }
    const seconds = (performance.now() - started) / 1000;
    await yieldLoop();
    const atlas = world.plan.preset === 'atlas';
    const captureStart = performance.now();
    if (atlas) captureWorld(world, 'manual');
    const captureMs = performance.now() - captureStart;
    const checkpointStart = performance.now();
    const saved = atlas ? encodeWorld(world, 'manual') : '';
    const checkpointMs = performance.now() - checkpointStart;
    return {
      executor: executorName, startTick, endTick: world.tick, seconds: round(seconds, 2),
      worldTicksPerSecond: round((world.tick - startTick) / seconds),
      colonyTicksPerSecond: round(colonyTicks / seconds),
      meanPopulation: Math.round(populationSum / Math.max(1, blocks.length)),
      blockMs: { p50: round(median(blocks), 2), p95: round(percentile(blocks, 0.95), 2),
        p99: round(percentile(blocks, 0.99), 2), max: round(Math.max(...blocks), 2) },
      barrierIdleShare: idle.length ? round(idle.reduce((a, b) => a + b, 0) / idle.length, 3) : null,
      slowestToMedianColony: imbalance.length ? round(imbalance.reduce((a, b) => a + b, 0) / imbalance.length, 2) : null,
      mainGcMs: round(gcMs - gcBefore),
      rssPeakMiB: round(rssPeak / 2 ** 20),
      checkpoint: { captureMs: round(captureMs), ms: round(checkpointMs), mib: round(Buffer.byteLength(saved) / 2 ** 20, 2) },
      digest: worldDigest(world).digest,
    };
  } finally {
    closeExecutor(world);
    await delay(50);
  }
}

// Pool `reps` rotated repetitions of every executor on one source into one profile row.
async function profile(config, label, source, executors, options) {
  const runs = Object.fromEntries(executors.map((name) => [name, []]));
  for (let rep = 0; rep < options.reps; rep += 1) {
    const order = executors.map((_, index) => executors[(index + rep) % executors.length]);
    for (const name of order) {
      runs[name].push(await measure(config, source, name, options.ticks, options.warmup));
      const last = runs[name].at(-1);
      process.stderr.write(`[kingdoms:bench] ${label} ${name} rep ${rep + 1}: ${last.worldTicksPerSecond} t/s `
        + `(pop ${last.meanPopulation}, p95 block ${last.blockMs.p95} ms)\n`);
    }
  }
  const serialDigest = runs.serial?.[0]?.digest || runs[executors[0]][0].digest;
  const rows = executors.map((name) => {
    const list = runs[name];
    const rates = list.map(({ worldTicksPerSecond }) => worldTicksPerSecond);
    return {
      executor: name, reps: list.length,
      worldTicksPerSecond: { median: median(rates), min: Math.min(...rates), max: Math.max(...rates) },
      colonyTicksPerSecond: median(list.map(({ colonyTicksPerSecond }) => colonyTicksPerSecond)),
      meanPopulation: list[0].meanPopulation, ticks: list[0].endTick - list[0].startTick, startTick: list[0].startTick,
      blockMsP95: median(list.map(({ blockMs }) => blockMs.p95)),
      blockMsP99: median(list.map(({ blockMs }) => blockMs.p99)),
      blockMsMax: Math.max(...list.map(({ blockMs }) => blockMs.max)),
      barrierIdleShare: list[0].barrierIdleShare === null ? null
        : median(list.map(({ barrierIdleShare }) => barrierIdleShare)),
      slowestToMedianColony: list[0].slowestToMedianColony === null ? null
        : median(list.map(({ slowestToMedianColony }) => slowestToMedianColony)),
      mainGcMs: median(list.map(({ mainGcMs }) => mainGcMs)),
      rssPeakMiB: Math.max(...list.map(({ rssPeakMiB }) => rssPeakMiB)),
      capturePauseMs: median(list.map(({ checkpoint }) => checkpoint.captureMs)),
      checkpointMs: median(list.map(({ checkpoint }) => checkpoint.ms)),
      checkpointMiB: list[0].checkpoint.mib,
      parity: list.every(({ digest }) => digest === serialDigest),
    };
  });
  const serial = rows.find(({ executor }) => executor === 'serial');
  for (const row of rows) {
    row.speedup = serial ? round(row.worldTicksPerSecond.median / serial.worldTicksPerSecond.median, 2) : null;
  }
  return { label, rows };
}

// The speed levels a measured rate sustains (at least 95% of the level's nominal ticks per second).
function speedLevels(config, rate) {
  const tickMs = config.display.tickMs;
  return (config.display.time_controls?.levels || []).map(({ id, label, delay_multiplier: multiplier = 1,
    ticks_per_frame: perFrame = 1 }) => {
    const nominal = (perFrame * 1000) / Math.max(config.display.time_controls.min_delay_ms || 4, tickMs * multiplier);
    return { id, label, nominal: round(nominal), sustained: rate >= 0.95 * nominal };
  });
}

function fakeTerminal(columns, rows, onFrame) {
  const input = new EventEmitter();
  Object.assign(input, { isTTY: false, setEncoding() {}, setRawMode() {}, resume() {} });
  const output = new EventEmitter();
  Object.assign(output, { columns, rows, write(text) { if (text.startsWith('\x1b[H')) onFrame(text); } });
  return { input, output };
}

// The real World map loop at 1x through a fake terminal, with saving on into a temporary folder.
async function tuiRun(config, source, executorName, seconds) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-bench-'));
  const saveSettings = getWorldSaveSettings(config, { enabled: true, directory: folder });
  const world = attachExecutor(decodeWorld(source, config).world, config, executorOverrides(executorName));
  const frames = [];
  const latencies = [];
  const autosaves = new Set();
  let keyAt = null;
  const terminal = fakeTerminal(120, 41, (text) => {
    const now = performance.now();
    frames.push(now);
    if (keyAt !== null) { latencies.push(now - keyAt); keyAt = null; }
    const saved = text.match(/World saved at tick (\d+)/);
    if (saved) autosaves.add(saved[1]);
  });
  const keys = ['\t', 'm', 'm', 'r', 'r', '\x1b[B', '\r', '\t'];
  let rssPeak = process.memoryUsage.rss();
  const startTick = world.tick;
  const started = performance.now();
  const run = playKingdoms(world, config, { input: terminal.input, output: terminal.output, saveSettings });
  let index = 0;
  const sampler = setInterval(() => { rssPeak = Math.max(rssPeak, process.memoryUsage.rss()); }, 1000);
  while (performance.now() - started < seconds * 1000) {
    const due = performance.now() + 2000;
    await delay(2000);
    keyAt = due;
    terminal.input.emit('data', keys[index % keys.length]);
    index += 1;
  }
  const elapsed = (performance.now() - started) / 1000;
  const endTick = world.tick;
  const exitStart = performance.now();
  terminal.input.emit('data', 'q');
  await run;
  const exitSaveMs = performance.now() - exitStart;
  clearInterval(sampler);
  closeExecutor(world);
  fs.rmSync(folder, { recursive: true, force: true });
  const intervals = frames.slice(1).map((time, i) => time - frames[i]);
  return {
    executor: executorName, seconds: round(elapsed), startTick, endTick,
    worldTicksPerSecond: round((endTick - startTick) / elapsed, 2),
    population: world.kingdoms.reduce((sum, kingdom) => sum + holdPopulation(kingdom), 0),
    frameIntervalMs: { p50: round(median(intervals)), p95: round(percentile(intervals, 0.95)),
      p99: round(percentile(intervals, 0.99)), max: round(Math.max(...intervals)) },
    keyToFrameMs: { p50: round(median(latencies)), p95: round(percentile(latencies, 0.95)),
      max: round(Math.max(...latencies)), keys: latencies.length },
    autosaves: autosaves.size, exitSaveMs: round(exitSaveMs), rssPeakMiB: round(rssPeak / 2 ** 20),
  };
}

function machine() {
  const hardware = detectHardware();
  let power = null;
  try { power = execFileSync('pmset', ['-g', 'batt'], { encoding: 'utf8' }).split('\n')[0].replace(/^Now drawing from /, ''); }
  catch { power = null; }
  let commit = null;
  try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); }
  catch { commit = null; }
  return { node: process.version, platform: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model,
    performanceCores: hardware.performanceCores, efficiencyCores: hardware.efficiencyCores,
    memoryGiB: round(os.totalmem() / 2 ** 30), power, commit, dirty: true };
}

function compare(report, earlier) {
  for (const profileRow of report.profiles) {
    const previous = earlier.profiles?.find(({ label }) => label === profileRow.label);
    if (!previous) continue;
    for (const row of profileRow.rows) {
      const old = previous.rows.find(({ executor }) => executor === row.executor);
      if (!old) continue;
      process.stdout.write(`${profileRow.label} ${row.executor}: ${row.worldTicksPerSecond.median} vs `
        + `${old.worldTicksPerSecond.median} t/s (x${round(row.worldTicksPerSecond.median / old.worldTicksPerSecond.median, 2)})\n`);
    }
  }
}

async function main() {
  checkNodeVersion();
  const { values } = parseArgs({ options: {
    config: { type: 'string' },
    seeds: { type: 'string', default: '15839,31677' },
    profiles: { type: 'string', default: 'foundation,standard,late' },
    holds: { type: 'string', default: '2,4,7' },
    executors: { type: 'string', default: 'serial,1,2,4,7' },
    controller: { type: 'string', default: 'council' },
    ticks: { type: 'string', default: '1000' },
    warmup: { type: 'string', default: '100' },
    reps: { type: 'string', default: '5' },
    tui: { type: 'boolean', default: false },
    'tui-only': { type: 'boolean', default: false },
    'tui-seconds': { type: 'string', default: '600' },
    'tui-executors': { type: 'string', default: 'serial,7' },
    out: { type: 'string', default: 'debug/kingdoms_bench_latest.json' },
    compare: { type: 'string' },
  } });
  const config = loadConfig(values.config);
  config.kingdoms.enabled = true;
  const options = { ticks: Number(values.ticks), warmup: Number(values.warmup), reps: Number(values.reps) };
  const seeds = values.seeds.split(',').map(Number);
  const executors = values.executors.split(',');
  const report = { machine: machine(), config: { snapshotKey: snapshotKey(config), controller: values.controller,
    ticks: options.ticks, warmup: options.warmup, reps: options.reps, seeds }, profiles: [], tui: [] };
  if (!values['tui-only']) {
    for (const name of values.profiles.split(',')) {
      for (const seed of seeds) {
        if (name === 'foundation') {
          for (const holds of values.holds.split(',').map(Number)) {
            const allowed = executors.filter((executor) => executor === 'serial' || Number(executor) <= holds);
            report.profiles.push(await profile(config, `foundation/${holds}/${seed}`,
              spec(config, seed, values.controller, holds), allowed, options));
          }
        } else {
          const source = snapshots(config, seed, values.controller)[name];
          const row = await profile(config, `${name}/7/${seed}`, source, executors, options);
          const serial = row.rows.find(({ executor }) => executor === 'serial');
          if (serial) row.speedLevels = speedLevels(config, serial.worldTicksPerSecond.median);
          const best = row.rows.reduce((top, item) => (item.worldTicksPerSecond.median > top.worldTicksPerSecond.median ? item : top));
          row.speedLevelsBest = { executor: best.executor, levels: speedLevels(config, best.worldTicksPerSecond.median) };
          report.profiles.push(row);
        }
      }
    }
  }
  if (values.tui || values['tui-only']) {
    const source = snapshots(config, seeds[0], values.controller).standard;
    for (const executor of values['tui-executors'].split(',')) {
      const result = await tuiRun(config, source, executor, Number(values['tui-seconds']));
      process.stderr.write(`[kingdoms:bench] tui ${executor}: ${JSON.stringify(result)}\n`);
      report.tui.push(result);
    }
  }
  report.parity = report.profiles.every(({ rows }) => rows.every(({ parity }) => parity));
  fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  fs.writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`[kingdoms:bench] ${report.parity ? 'PARITY' : 'DIGEST MISMATCH'} -> ${values.out}\n`);
  if (values.compare) compare(report, JSON.parse(fs.readFileSync(values.compare, 'utf8')));
  if (!report.parity) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
