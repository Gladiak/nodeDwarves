'use strict';

// Executors of a Seven Kingdoms world (blueprint 4.3). The serial executor keeps every colony in this thread
// and is the oracle. The worker executor gives each colony to one thread of a persistent `worker_threads`
// pool for the whole game: the coordinator sends a block of ticks with the numbered stock changes of the last
// barrier, blocks on a shared signal until every worker answers (operation id and pool epoch checked,
// duplicates and late answers discarded), and reads the colonies' summaries. Colonies cross threads only as
// blocks (saves and checkpoints, serialized and hashed by the workers in parallel and transferred without a
// copy), as digests, as the frame of the hold in view, which its worker draws, or as the hold panels' state
// after a key (hold_panels.js). A timeout or a worker error is an execution fault, never a game
// decision: the world is rebuilt from its last coherent checkpoint and the lost blocks are played again.

const os = require('node:os');
const path = require('node:path');
const v8 = require('node:v8');
const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const { summarizeSession } = require('./hold');
const { asBuffer, decodeColony, encodeColony, sharedPolicy } = require('./colony_block');
const { localFrame } = require('../../render/kingdoms/local_frame');
const { applyHoldPanelKey } = require('./hold_panels');

const WORKER = path.join(__dirname, 'worker.js');
const MODES = ['serial', 'workers'];

class ExecutorFault extends Error {}

let epochCounter = 0;

// `kingdoms.executor` with explicit overrides (a CLI or test), validated.
function executorSettings(config, overrides = {}) {
  const settings = { mode: 'serial', workers: 'auto', timeoutMs: 60000, checkpointTicks: 1000, maxRecoveries: 2,
    ...config.kingdoms?.executor, ...overrides };
  const positive = (value) => Number.isSafeInteger(value) && value > 0;
  if (!MODES.includes(settings.mode) || !(settings.workers === 'auto' || positive(settings.workers))
      || !positive(settings.timeoutMs) || !positive(settings.checkpointTicks)
      || !Number.isSafeInteger(settings.maxRecoveries) || settings.maxRecoveries < 0) {
    throw new Error('Invalid Seven Kingdoms executor settings.');
  }
  return settings;
}

// Worker threads for `holds` colonies: one per colony at most; `auto` leaves one core to the coordinator.
function resolveWorkerCount(settings, holds) {
  const wanted = settings.workers === 'auto' ? Math.max(1, os.availableParallelism() - 1) : settings.workers;
  return Math.max(1, Math.min(holds, wanted));
}

function isPooled(world) {
  return world.executor?.mode === 'workers';
}

function spawnPool(executor, ids) {
  const count = resolveWorkerCount(executor.settings, ids.length);
  const epoch = ++epochCounter;
  const signals = new Int32Array(new SharedArrayBuffer(4 * count));
  const entries = Array.from({ length: count }, (_, index) => {
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(WORKER, { workerData: { index, port: port2, signals: signals.buffer, epoch },
      transferList: [port2] });
    const entry = { index, worker, port: port1, kingdoms: [], exited: null };
    // The coordinator is blocked while it waits, so a dead thread is seen through its timeout; the exit code
    // is kept for the fault message.
    worker.on('error', (error) => { entry.exited = error.message; });
    worker.on('exit', (code) => { entry.exited ??= `exit ${code}`; });
    worker.unref();
    port1.unref();
    return entry;
  });
  // Colony i lives on thread i mod n for the whole game.
  ids.forEach((id, i) => entries[i % count].kingdoms.push(id));
  executor.pool = { epoch, signals, entries };
}

function stopPool(executor) {
  if (!executor.pool) return;
  for (const { worker, port } of executor.pool.entries) {
    port.close();
    worker.terminate().catch(() => {});
  }
  executor.pool = null;
}

// Wait for the answer to `operationId` from one worker, discarding duplicates and answers of other
// operations or epochs.
function receive(executor, entry, operationId, deadline) {
  const { signals, epoch } = executor.pool;
  for (;;) {
    Atomics.store(signals, entry.index, 0);
    const delivery = receiveMessageOnPort(entry.port);
    if (delivery) {
      const reply = delivery.message;
      if (reply.epoch !== epoch || reply.operationId !== operationId) {
        executor.stats.discarded += 1;
        continue;
      }
      if (reply.error) throw new ExecutorFault(`Worker ${entry.index} failed operation ${operationId}: ${reply.error}`);
      return reply;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new ExecutorFault(`Worker ${entry.index} did not answer operation ${operationId} within `
        + `${executor.settings.timeoutMs} ms${entry.exited ? ` (${entry.exited})` : ''}.`);
    }
    Atomics.wait(signals, entry.index, 0, remaining);
  }
}

// The order in which the coordinator collects answers: pool order, or a test permutation.
function collectionOrder(executor, count) {
  const order = Array.from({ length: count }, (_, index) => index);
  const rule = executor.test.ackOrder;
  if (rule === 'reverse') return order.reverse();
  if (Number.isSafeInteger(rule)) {
    let state = (rule >>> 0) || 1;
    for (let i = order.length - 1; i > 0; i -= 1) {
      state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0;
      const j = state % (i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  return order;
}

// Send one operation to every worker, then collect every answer. `body(entry)` gives each worker's request.
function exchange(executor, op, body = () => ({})) {
  const { pool } = executor;
  const operationId = ++executor.stats.operations;
  for (const entry of pool.entries) {
    const request = { op, operationId, epoch: pool.epoch, ...body(entry) };
    const test = executor.test;
    if (test.delayMs || test.duplicate || test.stale) {
      request.test = { duplicate: Boolean(test.duplicate), stale: Boolean(test.stale),
        delayMs: test.delayMs ? test.delayMs * (pool.entries.length - entry.index) : 0 };
    }
    entry.worker.postMessage(request);
  }
  const deadline = Date.now() + executor.settings.timeoutMs;
  const replies = new Array(pool.entries.length);
  for (const index of collectionOrder(executor, pool.entries.length)) {
    replies[index] = receive(executor, pool.entries[index], operationId, deadline);
  }
  return replies;
}

// Each worker's share of the ordered stock changes recorded since its last request, then cleared.
function takeInbox(world, entry) {
  const inbox = {};
  for (const id of entry.kingdoms) {
    const kingdom = world.kingdoms.find((item) => item.id === id);
    if (kingdom.outbox.length) inbox[id] = kingdom.outbox.splice(0);
  }
  return inbox;
}

// A test fault planned for the block starting at `startTick` on the worker holding `kingdom`; each fires once.
function takeFault(executor, entry, startTick, ticks) {
  const index = executor.test.faults.findIndex((fault) => !fault.fired && entry.kingdoms.includes(fault.kingdom)
    && fault.tick >= startTick && fault.tick < startTick + Math.max(1, ticks));
  if (index < 0) return undefined;
  executor.test.faults[index].fired = true;
  executor.stats.injected += 1;
  const { phase = 'advance', kind = 'throw' } = executor.test.faults[index];
  return { phase, kind };
}

function initPool(world, payloads) {
  const executor = world.executor;
  spawnPool(executor, world.kingdoms.map(({ id }) => id));
  exchange(executor, 'init', (entry) => ({ policy: executor.policy,
    colonies: entry.kingdoms.map((id) => ({ id, payload: payloads[id] })) }));
  executor.projection = null;
}

// Every colony's block at the current boundary (stock changes applied first), serialized by the workers in
// parallel; `hash` asks them for each block's SHA-256 as well.
function snapshotBlocks(world, { hash = false } = {}) {
  const executor = world.executor;
  const replies = exchange(executor, 'snapshot', (entry) => ({ inbox: takeInbox(world, entry), hash }));
  const blocks = {};
  for (const reply of replies) {
    for (const [id, { bytes, sha256 }] of Object.entries(reply.blocks)) blocks[id] = { bytes: asBuffer(bytes), sha256 };
  }
  return blocks;
}

// Keep the boundary as the world's recovery point: colony blocks, regional books, clock and summaries.
function setCheckpoint(world, blocks) {
  const payloads = Object.fromEntries(Object.entries(blocks).map(([id, block]) => [id, block.bytes || block]));
  world.executor.checkpoint = { tick: world.tick, market: world.market ? v8.serialize(world.market) : null,
    payloads, summaries: structuredClone(world.kingdoms.map(({ summary }) => summary)) };
}

// Run the world on `settings.mode`. A pooled world hands its colonies to the workers and keeps only their
// summaries; the founding boundary is its first checkpoint. `test` carries fault, order, delay and duplicate
// rules for the executor contracts only.
function attachExecutor(world, config, overrides = {}, test = {}) {
  // A realm world (one colony and six neighbours) always runs on the serial oracle: there is one colony to tick.
  const settings = executorSettings(config, world.realm ? { ...overrides, mode: 'serial' } : overrides);
  // A world already on the pool brings its colonies back to this thread before changing executor.
  if (isPooled(world)) {
    const sessions = collectSessions(world);
    world.kingdoms.forEach((kingdom, index) => {
      kingdom.session = sessions[index];
      delete kingdom.summary;
      delete kingdom.outbox;
    });
  }
  closeExecutor(world);
  const executor = { mode: settings.mode, settings, pool: null, checkpoint: null, projection: null,
    policy: sharedPolicy(world.kingdoms.map(({ session }) => session)),
    stats: { operations: 0, discarded: 0, injected: 0, recoveries: 0, checkpoints: 0 },
    test: { ackOrder: test.ackOrder, delayMs: test.delayMs || 0, duplicate: Boolean(test.duplicate),
      stale: Boolean(test.stale),
      faults: (test.faults || []).map((fault) => ({ ...fault, fired: false })) } };
  Object.defineProperty(world, 'executor', { value: executor, enumerable: false, writable: true, configurable: true });
  if (settings.mode === 'serial') return world;
  const payloads = {};
  for (const kingdom of world.kingdoms) {
    payloads[kingdom.id] = encodeColony(kingdom.session);
    kingdom.summary = summarizeSession(kingdom.session);
    kingdom.outbox = [];
    delete kingdom.session;
  }
  initPool(world, payloads);
  setCheckpoint(world, payloads);
  return world;
}

function closeExecutor(world) {
  if (world.executor) stopPool(world.executor);
}

// Advance every colony of a pooled world `ticks` ticks (never past a barrier) and return the latest world
// tick at which a colony died in this block, or null.
function advanceBlock(world, ticks) {
  const executor = world.executor;
  const replies = exchange(executor, 'advance', (entry) => ({ startTick: world.tick, ticks,
    inbox: takeInbox(world, entry), fault: takeFault(executor, entry, world.tick, ticks) }));
  let lastDeath = null;
  executor.lastBlock = { ticks, busyMs: Object.assign({}, ...replies.map(({ busyMs }) => busyMs)),
    workerMs: replies.map(({ busyMs }) => Object.values(busyMs).reduce((sum, ms) => sum + ms, 0)) };
  for (const { summaries } of replies) {
    for (const [id, { diedAt, ...summary }] of Object.entries(summaries)) {
      world.kingdoms.find((kingdom) => kingdom.id === id).summary = summary;
      if (diedAt !== null) lastDeath = Math.max(lastDeath ?? diedAt, diedAt);
    }
  }
  executor.projection = null;
  return lastDeath;
}

// Take a checkpoint once `checkpointTicks` world ticks have passed since the last one.
function maybeCheckpoint(world) {
  const executor = world.executor;
  if (world.tick - executor.checkpoint.tick < executor.settings.checkpointTicks) return;
  setCheckpoint(world, snapshotBlocks(world));
  executor.stats.checkpoints += 1;
}

// Stop the whole pool and rebuild every colony, the regional books and the clock from the last checkpoint.
function restoreCheckpoint(world) {
  const executor = world.executor;
  const { checkpoint } = executor;
  stopPool(executor);
  world.tick = checkpoint.tick;
  if (checkpoint.market) world.market = v8.deserialize(checkpoint.market);
  world.kingdoms.forEach((kingdom, index) => {
    kingdom.summary = structuredClone(checkpoint.summaries[index]);
    kingdom.outbox = [];
  });
  initPool(world, checkpoint.payloads);
  executor.stats.recoveries += 1;
}

// Every colony at the current boundary, as lossless copies (the headless output, a change of executor); a
// pooled world's blocks become its checkpoint.
function collectSessions(world) {
  if (!isPooled(world)) return world.kingdoms.map(({ session }) => session);
  const blocks = snapshotBlocks(world);
  setCheckpoint(world, blocks);
  return world.kingdoms.map(({ id }) => decodeColony(blocks[id].bytes, world.executor.policy));
}

// The colony blocks of a save, in hold order, and the policy they share. Serially this thread serializes
// every colony; a pooled world's workers serialize and hash their own in parallel, and those blocks are its
// new checkpoint, so a save and the recovery point are the same boundary.
function captureColonies(world) {
  if (!isPooled(world)) {
    const sessions = world.kingdoms.map(({ session }) => session);
    // A realm world's neighbours have no colony; their books travel in the save's realm block.
    return { policy: sharedPolicy(sessions), blocks: world.kingdoms.filter(({ session }) => session)
      .map(({ id, session }) => ({ id, bytes: encodeColony(session), sha256: null })) };
  }
  const blocks = snapshotBlocks(world, { hash: true });
  setCheckpoint(world, blocks);
  world.executor.stats.checkpoints += 1;
  return { policy: world.executor.policy, blocks: world.kingdoms.map(({ id }) => ({ id, ...blocks[id] })) };
}

// One request to the worker holding `kingdom`, with that worker's pending stock changes.
function requestOne(world, kingdom, op, body) {
  const executor = world.executor;
  const entry = executor.pool.entries.find(({ kingdoms }) => kingdoms.includes(kingdom.id));
  const operationId = ++executor.stats.operations;
  entry.worker.postMessage({ op, operationId, epoch: executor.pool.epoch, inbox: takeInbox(world, entry), ...body });
  return receive(executor, entry, operationId, Date.now() + executor.settings.timeoutMs);
}

// A full copy of the colony at `index` (contracts and tools); a pooled world reuses it while it stands.
function kingdomSession(world, index) {
  const kingdom = world.kingdoms[index];
  if (!isPooled(world)) return kingdom.session;
  const executor = world.executor;
  const cached = executor.projection;
  if (cached && cached.id === kingdom.id && cached.tick === world.tick) return cached.session;
  const reply = requestOne(world, kingdom, 'snapshot', { ids: [kingdom.id] });
  const session = decodeColony(asBuffer(reply.blocks[kingdom.id].bytes), executor.policy);
  executor.projection = { id: kingdom.id, tick: world.tick, session };
  return session;
}

// The frame of the colony at `index` for the local view, drawn where the colony lives, with the open hold
// panel when `panel` ({ ui, width, height }) asks for one.
function kingdomFrame(world, index, timeControls, animationMs, panel = null) {
  const kingdom = world.kingdoms[index];
  if (!isPooled(world)) return localFrame(kingdom.session, timeControls, animationMs, kingdom.name, panel);
  return requestOne(world, kingdom, 'frame', { id: kingdom.id, timeControls, animationMs, title: kingdom.name, panel }).frame;
}

// A key for the hold panels of the colony at `index` (hold_panels.js), applied where the colony lives:
// { ui, used } with the new app-side panel state.
function kingdomPanelKey(world, index, ui, key, size) {
  const kingdom = world.kingdoms[index];
  if (!isPooled(world)) return applyHoldPanelKey(kingdom.session, ui, key, size);
  const { ui: next, used } = requestOne(world, kingdom, 'panelKey', { id: kingdom.id, ui, key, size });
  return { ui: next, used };
}

// One canonical digest per colony, computed where the colony lives.
function digestParts(world) {
  const replies = exchange(world.executor, 'digest', (entry) => ({ inbox: takeInbox(world, entry) }));
  const digests = Object.assign({}, ...replies.map((reply) => reply.digests));
  return Object.fromEntries(world.kingdoms.map(({ id }) => [id, digests[id]]));
}

module.exports = {
  ExecutorFault, advanceBlock, attachExecutor, captureColonies, closeExecutor, collectSessions, digestParts,
  executorSettings, isPooled, kingdomFrame, kingdomPanelKey, kingdomSession, maybeCheckpoint, resolveWorkerCount, restoreCheckpoint,
};
