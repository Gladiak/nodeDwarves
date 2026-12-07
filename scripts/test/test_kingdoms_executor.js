#!/usr/bin/env node
'use strict';

// Seven Kingdoms M4 executor contracts: the worker pool gives the serial oracle's world digest at every
// barrier with 1, 2, 4 and 7 workers across offers, departures and deliveries; answers collected in reverse
// or shuffled order, delayed, duplicated or from an older epoch change nothing; a worker that throws, exits or
// hangs during an advance or halfway through applying the barrier's stock changes stops the world, which is
// rebuilt from its checkpoint and reaches the same digest; saves (schema 2 colony blocks, the shared policy
// stored once) cross executors both ways and a save is the pooled world's checkpoint; projections and the
// local view its worker draws equal the serial ones; the terminal loop plays, shows and saves a pooled world
// in the background, waits for the write on leaving and leaves no listener behind; settings are validated and
// closed pools leave no thread running.
// `--full` plays 1,000 ticks instead of 300.

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const baseConfig = require('../../config.json');
const { advanceWorld, createWorld } = require('../../src/modes/kingdoms/world');
const { autoAtlasSites, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
const { auditMarket } = require('../../src/modes/kingdoms/market');
const { decodeWorld, encodeWorld, getWorldSaveSettings, loadWorld } = require('../../src/modes/kingdoms/persistence');
const { playKingdoms } = require('../../src/modes/kingdoms/launch');
const { worldDigest } = require('../../src/modes/kingdoms/digest');
const {
  ExecutorFault, attachExecutor, closeExecutor, executorSettings, kingdomFrame, kingdomPanelKey, kingdomSession, resolveWorkerCount,
} = require('../../src/modes/kingdoms/executor');
const { renderKingdomsFrame } = require('../../src/render/kingdoms');
const { stripAnsi } = require('../../src/utils');
const { runSections, shardLabel } = require('./shard');

const FULL = process.argv.includes('--full');
const HORIZON = FULL ? 1000 : 300;
const SEED = 7;
const diplomacyConfig = structuredClone(baseConfig);
diplomacyConfig.kingdoms.enabled = true;
delete diplomacyConfig.kingdoms.executor;
// The trading fixture plays the M3 barter (diplomacy off), whose offers leave at 200 and arrive within the
// horizon; `diplomacyParity` replays the fixture with the M5 diplomacy on (aid caravans cross the threads).
const config = structuredClone(diplomacyConfig);
config.kingdoms.atlas.diplomacy = { ...config.kingdoms.atlas.diplomacy, enabled: false };

// A seven-hold world held at tick 99 with rich and poor stores side by side, so that offers open at 100,
// barter leaves at 200 and deliveries follow within the horizon; returned as save text to clone it.
function tradingWorldText(worldConfig = config) {
  const locations = autoAtlasSites(createWorldAtlas(worldConfig, SEED), 7);
  const world = createWorld(worldConfig, { seed: SEED, controller: 'council', preset: 'atlas', locations },
    { executor: { mode: 'serial' } });
  advanceWorld(world, 99);
  world.kingdoms.forEach(({ session }, index) => {
    Object.assign(session.state.stockpile, index % 2 ? { food: 0, stone: 4000, wood: 0, water: 4000 }
      : { food: 4000, stone: 0, wood: 4000, water: 0 });
  });
  return encodeWorld(world, 'manual');
}

function clone(text, executor, test) {
  return attachExecutor(decodeWorld(text, config).world, config, executor, test);
}

// The serial digest at every barrier up to the horizon, plus the market facts the test relies on.
function serialReference(text) {
  const world = clone(text);
  const digests = new Map();
  while (world.tick < HORIZON) {
    advanceWorld(world, 10 - (world.tick % 10));
    digests.set(world.tick, worldDigest(world).digest);
    assert.deepEqual(auditMarket(world), []);
  }
  const departures = world.market.chronicle.filter(({ type }) => type === 'departed');
  const deliveries = world.market.chronicle.filter(({ type }) => type === 'delivered');
  assert(departures.length >= 2 && deliveries.length >= 1, 'the trading fixture must depart and deliver barter');
  return { digests, final: digests.get(HORIZON), firstDeparture: departures[0], world };
}

function playToHorizon(world, everyBarrier, reference) {
  while (world.tick < HORIZON) {
    advanceWorld(world, everyBarrier ? 10 - (world.tick % 10) : HORIZON - world.tick);
    if (everyBarrier) {
      assert.equal(worldDigest(world).digest, reference.digests.get(world.tick), `digest at ${world.tick}`);
      assert.deepEqual(auditMarket(world), []);
    }
  }
  assert.equal(world.tick, HORIZON);
  return worldDigest(world).digest;
}

function parity(text, reference, counts = [1, 2, 4, 7]) {
  for (const workers of counts) {
    const world = clone(text, { mode: 'workers', workers });
    try {
      assert.equal(world.executor.pool.entries.length, workers);
      assert(world.kingdoms.every((kingdom) => kingdom.session === undefined && kingdom.summary));
      assert.equal(playToHorizon(world, true, reference), reference.final, `${workers} workers`);
    } finally { closeExecutor(world); }
  }
}

// Odd block lengths, and a world moved between executors halfway, give the same world.
function oddBlocks(text, reference) {
  const odd = clone(text, { mode: 'workers', workers: 3 });
  try {
    while (odd.tick < HORIZON) {
      advanceWorld(odd, Math.min(7, HORIZON - odd.tick));
      if (odd.tick === 148) attachExecutor(odd, config, { mode: 'serial' });
      if (odd.tick === 211) attachExecutor(odd, config, { mode: 'workers', workers: 2 });
    }
    assert.equal(odd.executor.mode, 'workers');
    assert.equal(worldDigest(odd).digest, reference.final, 'blocks of 7 ticks across executor changes');
  } finally { closeExecutor(odd); }
}

function acknowledgements(text, reference) {
  const cases = [
    { ackOrder: 'reverse', delayMs: 3 },
    { ackOrder: 20261205, delayMs: 2 },
    { duplicate: true, stale: true },
  ];
  for (const test of cases) {
    const world = clone(text, { mode: 'workers', workers: 7 }, test);
    try {
      assert.equal(playToHorizon(world, false, reference), reference.final, JSON.stringify(test));
      if (test.duplicate) assert(world.executor.stats.discarded > 0, 'duplicate and stale answers are discarded');
    } finally { closeExecutor(world); }
  }
}

function faults(text, reference) {
  const sender = reference.firstDeparture.senderId;
  const at = reference.firstDeparture.tick;
  const cases = [
    { phase: 'apply', kind: 'throw', tick: at },
    { phase: 'apply', kind: 'exit', tick: at },
    { phase: 'advance', kind: 'hang', tick: at + 40 },
  ];
  for (const fault of cases) {
    const world = clone(text, { mode: 'workers', workers: 4, timeoutMs: 1500, checkpointTicks: 100 },
      { faults: [{ kingdom: sender, ...fault }] });
    try {
      assert.equal(playToHorizon(world, false, reference), reference.final, `${fault.phase} ${fault.kind}`);
      assert.equal(world.executor.stats.injected, 1);
      assert.equal(world.executor.stats.recoveries, 1);
      assert.deepEqual(auditMarket(world), []);
    } finally { closeExecutor(world); }
  }
  // Without recoveries left, the fault reaches the caller and the world stays at its last boundary.
  const strict = clone(text, { mode: 'workers', workers: 2, maxRecoveries: 0 },
    { faults: [{ kingdom: sender, tick: at, phase: 'apply', kind: 'throw' }] });
  try {
    assert.throws(() => advanceWorld(strict, HORIZON), ExecutorFault);
  } finally { closeExecutor(strict); }
}

function savesAndViews(text, reference) {
  const pooled = clone(text, { mode: 'workers', workers: 3 });
  try {
    advanceWorld(pooled, 137 - pooled.tick);
    const serial = clone(text);
    advanceWorld(serial, 137 - serial.tick);
    assert.equal(worldDigest(pooled).digest, worldDigest(serial).digest);
    // A pooled save resumes in the serial oracle and the other way round, both reaching the horizon digest.
    const fromPool = clone(encodeWorld(pooled, 'manual'));
    assert.equal(playToHorizon(fromPool, false, reference), reference.final, 'pooled save, serial resume');
    const fromSerial = clone(encodeWorld(serial, 'manual'), { mode: 'workers', workers: 2 });
    try {
      assert.equal(playToHorizon(fromSerial, false, reference), reference.final, 'serial save, pooled resume');
    } finally { closeExecutor(fromSerial); }
    // A save is the pooled world's checkpoint: the blocks the workers wrote are the recovery point.
    const saved = encodeWorld(pooled, 'manual');
    const [header, ...lines] = saved.trimEnd().split('\n');
    const envelope = JSON.parse(header);
    assert.equal(envelope.schemaVersion, 2);
    assert.deepEqual(envelope.blocks.map(({ kind }) => kind), ['market', ...pooled.kingdoms.map(() => 'colony')]);
    assert.equal(lines.length, envelope.blocks.length);
    assert.equal(pooled.executor.checkpoint.tick, pooled.tick);
    const checkpointed = pooled.kingdoms.map(({ id }) => pooled.executor.checkpoint.payloads[id].toString('base64'));
    assert.deepEqual(lines.slice(1).map((line) => JSON.parse(line)), checkpointed, 'save blocks are the checkpoint');
    // Projections and the frames the workers draw equal the serial colony's.
    for (const index of [0, 6]) {
      const projection = kingdomSession(pooled, index);
      assert.equal(kingdomSession(pooled, index), projection, 'a projection is reused while the world stands');
      assert.deepEqual(projection.state.stockpile, serial.kingdoms[index].session.state.stockpile);
      const view = { local: true, selected: index, time: { paused: true, effectiveLabel: '1x' } };
      const frame = kingdomFrame(pooled, index, view.time, 0);
      assert.deepEqual(frame, kingdomFrame(serial, index, view.time, 0), 'the worker draws the serial frame');
      const drawn = (world, extra) => stripAnsi(renderKingdomsFrame(world, { ...view, ...extra }, config, 120, 40, 0));
      assert.equal(drawn(pooled, { frame }), drawn(serial, {}));
      const overview = { ...view, local: false };
      assert.equal(stripAnsi(renderKingdomsFrame(pooled, overview, config, 120, 40, 0)),
        stripAnsi(renderKingdomsFrame(serial, overview, config, 120, 40, 0)));
      const report = { ...overview, reportOpen: true };
      assert.equal(stripAnsi(renderKingdomsFrame(pooled, report, config, 100, 30, 0)),
        stripAnsi(renderKingdomsFrame(serial, report, config, 100, 30, 0)));
      // The hold panels: a key gives the same panel state in the worker, which lays out the serial panel.
      const size = { width: 118, height: 38 };
      let ui = {};
      for (const key of ['h', '\x1b[C', 'g', '\r', 'i', '\x1b[C', 'e', 'f', '\x1b']) {
        const answer = kingdomPanelKey(pooled, index, ui, key, size);
        assert.deepEqual(answer, kingdomPanelKey(serial, index, ui, key, size), `hold panel key ${JSON.stringify(key)}`);
        ui = answer.ui;
        const holdPanel = { ui, ...size };
        const panelFrame = kingdomFrame(pooled, index, view.time, 0, holdPanel);
        assert.deepEqual(panelFrame, kingdomFrame(serial, index, view.time, 0, holdPanel), 'the worker lays out the serial panel');
        assert.equal(drawn(pooled, { frame: panelFrame, holdPanel }), drawn(serial, { holdPanel }));
      }
    }
    assert.equal(worldDigest(pooled).digest, worldDigest(serial).digest, 'projections and views are read-only');
  } finally { closeExecutor(pooled); }
}

// A council-free world: the domestic policy is stored once beside the colony blocks and every colony of a
// loaded world shares that one object again, on either executor.
function sharedPolicySaves() {
  const policyConfig = structuredClone(config);
  policyConfig.ai.runtime.policyPath = baseConfig.ai.runtime.policyPath;
  const locations = autoAtlasSites(createWorldAtlas(policyConfig, SEED), 3);
  const spec = { seed: SEED, controller: 'policy', preset: 'atlas', locations };
  const serial = createWorld(policyConfig, spec);
  const pooled = createWorld(policyConfig, spec, { executor: { mode: 'workers', workers: 3 } });
  try {
    advanceWorld(serial, 40);
    advanceWorld(pooled, 40);
    for (const world of [serial, pooled]) {
      const text = encodeWorld(world, 'manual');
      const envelope = JSON.parse(text.slice(0, text.indexOf('\n')));
      assert.deepEqual(envelope.blocks.map(({ kind }) => kind), ['market', 'policy', 'colony', 'colony', 'colony']);
      const loaded = decodeWorld(text, policyConfig).world;
      const [first, ...others] = loaded.kingdoms.map(({ session }) => session.policy);
      assert(first?.layers && others.every((policy) => policy === first), 'one shared policy after loading');
      assert.equal(worldDigest(loaded).digest, worldDigest(serial).digest);
    }
  } finally { closeExecutor(pooled); }
}

function settings() {
  assert.equal(executorSettings(config).mode, 'serial');
  assert.equal(executorSettings(baseConfig).mode, 'workers');
  for (const bad of [{ mode: 'threads' }, { workers: 0 }, { workers: 1.5 }, { timeoutMs: 0 }, { maxRecoveries: -1 },
    { checkpointTicks: 0 }]) {
    assert.throws(() => executorSettings(config, bad), /executor settings/);
  }
  assert.equal(resolveWorkerCount(executorSettings(config, { workers: 12 }), 7), 7);
  assert.equal(resolveWorkerCount(executorSettings(config, { workers: 'auto' }), 1), 1);
}

// The real World map loop on a pooled world: step, local view through a projection, market, save on S, quit
// with the save on leaving, no listener left; the saved world is the pooled world of that tick.
async function terminalLoop(text) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-executor-'));
  const loopConfig = structuredClone(config);
  loopConfig.display.tickMs = 60000;
  const world = clone(text, { mode: 'workers', workers: 3 });
  const saveSettings = getWorldSaveSettings(loopConfig, { enabled: true, directory: folder });
  const input = new EventEmitter();
  Object.assign(input, { isTTY: true, setEncoding() {}, setRawMode() {}, resume() {} });
  const output = new EventEmitter();
  let latest = '';
  Object.assign(output, { columns: 100, rows: 30, write(chunk) { if (chunk.startsWith('\x1b[H')) latest = stripAnsi(chunk.slice(3)); } });
  try {
    const run = playKingdoms(world, loopConfig, { input, output, saveSettings });
    const key = (value) => input.emit('data', value);
    key('.');
    key('.');
    assert.equal(world.tick, 101);
    key('\t');
    assert.match(latest, /Stonepeak/);
    key('m');
    assert.match(latest, /market|Market/);
    key('m');
    key('s');
    // The capture is immediate, the write in the background: the notice comes once the file is on disk.
    assert.doesNotMatch(latest, /saved at tick 101/);
    for (let wait = 0; wait < 100 && !/saved at tick 101/.test(latest); wait += 1) await delay(20);
    assert.match(latest, /saved at tick 101/);
    const before = worldDigest(world).digest;
    // A second save on S and the save on leaving queue behind each other; leaving waits for both.
    key('.');
    key('s');
    key('q');
    assert.match(latest, /Saving the world/);
    assert.equal(await run, 'quit');
    assert.equal(input.listenerCount('data'), 0);
    assert.equal(output.listenerCount('resize'), 0);
    const [file] = fs.readdirSync(saveSettings.directory).filter((name) => name.endsWith('.json'));
    const loaded = loadWorld(path.join(saveSettings.directory, file), saveSettings, config).world;
    assert.equal(loaded.tick, 102);
    assert.equal(loaded.kingdoms[0].session.state.tick, 102);
    assert.notEqual(worldDigest(loaded).digest, before);
    assert.equal(worldDigest(loaded).digest, worldDigest(world).digest, 'the saved world is the pooled world');
    assert(fs.existsSync(path.join(saveSettings.directory, `${file}.bak`)), 'the previous generation is the backup');
    assert.deepEqual(fs.readdirSync(saveSettings.directory).filter((name) => name.endsWith('.tmp')), []);
  } finally {
    closeExecutor(world);
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// The M5 diplomacy on the pool: aid requested, sent and delivered across threads, the same world as the serial
// oracle at every barrier with 2 and 7 workers.
function diplomacyParity() {
  const text = tradingWorldText(diplomacyConfig);
  const play = (executor) => {
    const world = attachExecutor(decodeWorld(text, diplomacyConfig).world, diplomacyConfig, executor);
    const digests = [];
    try {
      while (world.tick < 300) {
        advanceWorld(world, 10 - (world.tick % 10));
        digests.push(worldDigest(world).digest);
        assert.deepEqual(auditMarket(world), []);
      }
      return { digests, chronicle: world.market.chronicle.map(({ type }) => type) };
    } finally { closeExecutor(world); }
  };
  const serial = play({ mode: 'serial' });
  assert(serial.chronicle.includes('aid_sent') && serial.chronicle.includes('aid_delivered'), 'aid must cross the fixture');
  for (const workers of [2, 7]) assert.deepEqual(play({ mode: 'workers', workers }).digests, serial.digests, `${workers} workers`);
}

async function noThreadsLeft(text) {
  const world = clone(text, { mode: 'workers', workers: 4 });
  const threads = world.executor.pool.entries.map(({ worker }) => new Promise((resolve) => worker.once('exit', resolve)));
  closeExecutor(world);
  assert.equal(world.executor.pool, null);
  await Promise.race([Promise.all(threads), delay(5000).then(() => { throw new Error('worker threads left running'); })]);
}

async function main() {
  // Sections share the trading world and its serial reference, built once per process when a section needs
  // them; with TEST_SHARD (scripts/test/shard.js) each process runs only its own sections.
  let text = null;
  let reference = null;
  const world = () => { if (text === null) text = tradingWorldText(); return text; };
  const serial = () => { if (reference === null) reference = serialReference(world()); return reference; };
  await runSections([
    ['settings', () => settings(), 0.1],
    ['parity with 1 and 2 workers', () => parity(world(), serial(), [1, 2]), 12],
    ['parity with 4 and 7 workers', () => parity(world(), serial(), [4, 7]), 10],
    ['odd blocks across executors', () => oddBlocks(world(), serial()), 6],
    ['acknowledgements', () => acknowledgements(world(), serial()), 5.5],
    ['faults', () => faults(world(), serial()), 11.5],
    ['saves and views', () => savesAndViews(world(), serial()), 7.7],
    ['shared policy saves', () => sharedPolicySaves(), 5.7],
    ['diplomacy parity', () => diplomacyParity(), 18.8],
    ['terminal loop', () => terminalLoop(world()), 2.8],
    ['no threads left', () => noThreadsLeft(world()), 0.9],
  ]);
  if (shardLabel()) { console.log(`Seven Kingdoms executor: PASS (${shardLabel()})`); return; }
  console.log(`Seven Kingdoms executor: PASS parity with 1/2/4/7 workers at every barrier to ${HORIZON}, diplomacy `
    + 'and aid on 2/7 workers, reordered, '
    + 'delayed, duplicated and stale answers, apply/advance faults recovered from checkpoint, cross-executor saves, '
    + 'save blocks as the checkpoint, shared policy stored once, worker-drawn frames and hold panels, terminal loop with '
    + 'background saves, settings and pool teardown');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
