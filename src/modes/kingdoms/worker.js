'use strict';

// One thread of the Seven Kingdoms worker pool. It owns the colonies the coordinator assigned to it for the
// whole game, applies the coordinator's stock changes, advances its colonies to the next barrier and answers
// with their summaries. Colonies leave only as blocks (a save or a checkpoint, serialized and hashed here in
// parallel and handed over without a copy), as a digest, as the frame of the hold in view or as the new state of its panels. Every reply
// carries the request's operation id and the pool epoch, then raises this worker's signal so the blocked
// coordinator wakes up.

const { performance } = require('node:perf_hooks');
const { parentPort, workerData } = require('node:worker_threads');
const { advanceGameSession } = require('../../session/game_session');
const { canonicalDigest, projectSession } = require('./digest');
const { summarizeSession } = require('./hold');
const { blockHash, decodeColony, encodeColony, transferable } = require('./colony_block');
const { localFrame } = require('../../render/kingdoms/local_frame');
const { applyHoldPanelKey } = require('./hold_panels');

const { index, port, epoch } = workerData;
const signals = new Int32Array(workerData.signals);
const sessions = new Map();

// Test-only faults: the coordinator attaches one to a request; a fault never comes from the game itself.
function fault(kind) {
  if (kind === 'exit') process.exit(1);
  if (kind === 'hang') for (;;) { /* never answer: the coordinator's timeout must stop the world */ }
  throw new Error(`injected ${kind} fault`);
}

// Apply the ordered stock changes of one barrier. A change whose recorded previous value differs from the
// colony's store means the two sides disagree on the books, which is a contract error, never a repair.
function applyInbox(inbox, injected) {
  const entries = Object.entries(inbox || {});
  const changes = entries.reduce((sum, [, list]) => sum + list.length, 0);
  let applied = 0;
  for (const [id, list] of entries) {
    const { stockpile } = sessions.get(id).state;
    for (const { good, previous, next } of list) {
      if (injected?.phase === 'apply' && applied >= Math.floor(changes / 2)) fault(injected.kind);
      if (!Object.is(stockpile[good], previous)) throw new Error(`${id} ${good} store ${stockpile[good]} is not ${previous}`);
      stockpile[good] = next;
      applied += 1;
    }
  }
  if (injected?.phase === 'apply') fault(injected.kind);
}

// Advance every colony `ticks` ticks from `startTick`, skipping extinct ones as the serial loop does, and
// report the world tick at which a colony died during this block. `busyMs` (each colony's time) is
// operational metadata for the benchmark, never read by the game.
function advance({ startTick, ticks, inbox, fault: injected }) {
  applyInbox(inbox, injected);
  if (injected?.phase === 'advance') fault(injected.kind);
  const summaries = {};
  const busyMs = {};
  for (const [id, session] of sessions) {
    const started = performance.now();
    let diedAt = null;
    for (let step = 0; step < ticks; step += 1) {
      if (session.state.dwarves.length === 0) break;
      advanceGameSession(session);
      if (session.state.dwarves.length === 0) diedAt = startTick + step + 1;
    }
    summaries[id] = { ...summarizeSession(session), diedAt };
    busyMs[id] = performance.now() - started;
  }
  return { summaries, busyMs };
}

const handlers = {
  init({ colonies, policy }) {
    // The colonies of this thread share one copy of the domestic policy, as every colony shares it serially.
    for (const { id, payload } of colonies) sessions.set(id, decodeColony(payload, policy));
    return { kingdoms: [...sessions.keys()] };
  },
  advance,
  digest({ inbox }) {
    applyInbox(inbox);
    return { digests: Object.fromEntries([...sessions].map(([id, session]) => [id, canonicalDigest(projectSession(session))])) };
  },
  // Validated colony blocks at the current boundary, hashed when the block goes to a save.
  snapshot({ inbox, ids, hash }) {
    applyInbox(inbox);
    const blocks = {};
    const transfer = [];
    for (const id of ids || [...sessions.keys()]) {
      const bytes = transferable(encodeColony(sessions.get(id)));
      blocks[id] = { bytes, sha256: hash ? blockHash(bytes) : null };
      transfer.push(bytes.buffer);
    }
    return { blocks, transfer };
  },
  // The frame of the hold in view, drawn here so only text crosses to the coordinator.
  frame({ inbox, id, timeControls, animationMs, title, panel }) {
    applyInbox(inbox);
    return { frame: localFrame(sessions.get(id), timeControls, animationMs, title, panel) };
  },
  // A key for the hold panels of the colony in view, applied to the app-side panel state it came with.
  panelKey({ inbox, id, ui, key, size }) {
    applyInbox(inbox);
    return applyHoldPanelKey(sessions.get(id), ui, key, size);
  },
};

parentPort.on('message', (request) => {
  let reply;
  let transfer = [];
  try {
    if (request.epoch !== epoch) throw new Error(`request of epoch ${request.epoch} reached epoch ${epoch}`);
    const { transfer: list = [], ...result } = handlers[request.op](request);
    reply = { operationId: request.operationId, epoch, ...result };
    transfer = list;
  } catch (error) {
    reply = { operationId: request.operationId, epoch, error: error.stack || String(error) };
  }
  const send = () => {
    // Test-only: an answer of an older pool epoch first, which the coordinator must discard. A reply sent
    // more than once is copied, never transferred.
    if (request.test?.stale) port.postMessage({ ...reply, epoch: epoch - 1 });
    port.postMessage(reply, request.test ? [] : transfer);
    if (request.test?.duplicate) port.postMessage(reply);
    Atomics.store(signals, index, 1);
    Atomics.notify(signals, index);
  };
  if (request.test?.delayMs) setTimeout(send, request.test.delayMs);
  else send();
});
