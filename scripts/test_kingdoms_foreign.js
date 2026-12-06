#!/usr/bin/env node
'use strict';

// Seven Kingdoms M6 foreign-council contracts: the observation ABI (64 values in [0, 1], pinned hash), a
// round opened by the market and closed outside it equal to the inline rules council, observing changes
// nothing, a learned policy (validation, masked argmax with ties to the lower slot, the world spec, a save that
// reloads the policy by hash and resumes like the continuous run, a missing policy refused), the training
// server (deterministic episodes, snapshot and restore, invalid slots refused) and, when the pinned Python
// environment exists, JavaScript and Python logits on 100+ frames within 1e-5 with the same choices. `--full`
// also trains a tiny policy twice (one worker and two) and checks the weights are identical.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const readline = require('node:readline');
const config = structuredClone(require('../config.json'));
config.kingdoms.enabled = true;
config.kingdoms.executor = { ...config.kingdoms.executor, mode: 'serial' };
const { advanceWorld, createWorld } = require('../src/modes/kingdoms/world');
const { autoAtlasSites, createWorldAtlas } = require('../src/modes/kingdoms/atlas');
const { closeRound, rulesChoice } = require('../src/modes/kingdoms/foreign_council');
const {
  FEATURES, OBSERVATION_HASH, OBSERVATION_SIZE, OBSERVATION_VERSION, candidateMask, observeHold,
} = require('../src/modes/kingdoms/foreign_observation');
const {
  attachForeignPolicy, loadForeignPolicy, maskedArgmax, policyHash, policyLogits, validatePolicy,
} = require('../src/modes/kingdoms/foreign_policy');
const { decodeWorld, encodeWorld } = require('../src/modes/kingdoms/persistence');
const { worldDigest } = require('../src/modes/kingdoms/digest');
const { checkGate, gateScore, gateSettings, rewardSettings, roundRewards, roundStart } = require('../src/modes/kingdoms/foreign_reward');

const ROOT = path.resolve(__dirname, '..');
const PYTHON = path.join(ROOT, '.venv', 'bin', 'python');
const FULL = process.argv.includes('--full');
// The ABI of observation version 1; a change of layout needs a new version and fresh training.
const PINNED_HASH = '84758b91ab9db813e122bc4d49e8550dc3e83e21404870a78eefe1a326b8aa59';

function world3(seed = 11, options = {}) {
  const atlasConfig = { ...config, kingdoms: { ...config.kingdoms, atlas: { ...config.kingdoms.atlas, holds: 3 } } };
  const locations = autoAtlasSites(createWorldAtlas(atlasConfig, seed), 3);
  return createWorld(atlasConfig, { seed, controller: 'council', preset: 'atlas', locations, scenario: 'balanced' },
    { foreign: null, ...options });
}

// A deterministic fixture policy (a tiny LCG, never Math.random), 64 -> 64 -> 32 -> 8.
function fixturePolicy(seed = 7) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 2 ** 32 - 0.5) * 0.6;
  };
  const sizes = [OBSERVATION_SIZE, 64, 32, 8];
  const layers = sizes.slice(1).map((size, index) => ({
    weights: Array.from({ length: size }, () => Array.from({ length: sizes[index] }, next)),
    bias: Array.from({ length: size }, next), activation: index === sizes.length - 2 ? 'linear' : 'tanh' }));
  return validatePolicy({ format: 'nodedwarves-foreign-policy', version: 1,
    observation: { version: OBSERVATION_VERSION, size: OBSERVATION_SIZE, hash: OBSERVATION_HASH }, slots: 8, layers });
}

function abiContracts() {
  assert.equal(OBSERVATION_SIZE, 64);
  assert.equal(new Set(FEATURES.map(({ name }) => name)).size, 64);
  assert(FEATURES.every(({ scale, missing }) => scale > 0 && missing >= 0 && missing <= 1));
  assert.equal(OBSERVATION_HASH, PINNED_HASH);
}

// The market opens the round and the server closes it with the rules: the same world as the inline council.
// Observing every hold at every round changes nothing.
function deferContracts() {
  const inline = world3();
  advanceWorld(inline, 1500);
  const deferred = world3();
  deferred.foreignDefer = true;
  let rounds = 0;
  while (deferred.tick < 1500) {
    advanceWorld(deferred, Math.min(100 - (deferred.tick % 100), 1500 - deferred.tick));
    const opened = deferred.openForeignRound;
    if (!opened) continue;
    const before = worldDigest(deferred).digest;
    for (const [id, candidates] of opened.candidates) {
      const observation = observeHold(deferred, opened.frame, id);
      assert.equal(observation.length, 64);
      assert(observation.every((value) => value >= 0 && value <= 1), `observation of ${id} out of [0, 1]`);
      assert.equal(candidateMask(candidates)[0], true);
    }
    assert.equal(worldDigest(deferred).digest, before, 'observing is read-only');
    delete deferred.openForeignRound;
    closeRound(deferred, opened, (actorId, candidates, frame) => rulesChoice(frame, actorId, candidates));
    rounds += 1;
  }
  // The round opened at the horizon closes like the inline one.
  if (deferred.openForeignRound) {
    const opened = deferred.openForeignRound;
    delete deferred.openForeignRound;
    closeRound(deferred, opened);
  }
  assert.equal(rounds, 15);
  assert.equal(worldDigest(deferred).digest, worldDigest(inline).digest);
  assert.throws(() => {
    const open = world3();
    open.foreignDefer = true;
    advanceWorld(open, 101);
  }, /still open/);
}

// Reward v3 (E174): the donor of aid delivered to a hold short of the good, both members of a pact that ran to its
// end and the donor of a request it let lapse after it could answer are paid exactly the new terms; v2 (the new
// weights at 0) pays none of them; a valid answer slot among the round's candidates puts its request on record.
function rewardContracts() {
  const world = world3();
  world.foreignDefer = true;
  advanceWorld(world, 100);
  const opened = world.openForeignRound;
  assert(opened, 'a round is open at tick 100');
  const v3 = rewardSettings(config);
  assert.deepEqual([v3.weights.aid, v3.weights.pact, v3.costs.refused], [0.15, 0.1, 0.1]);
  const base = config.kingdoms.foreign.reward;
  const v2 = rewardSettings({ kingdoms: { foreign: { reward: { weights: { ...base.weights, aid: 0, pact: 0 },
    costs: { ...base.costs, refused: 0 } } } } });
  assert.equal(v3.weights.stability, v2.weights.stability);
  const candidates = new Map([...opened.candidates].map(([id, list]) => [id, list.map((candidate, slot) => (slot === 6
    ? { action: 'acceptAid', valid: true, requestId: 777 } : candidate))]));
  const start = roundStart(world, opened.frame, v2, candidates);
  assert(start.able.has(777));
  assert(!roundStart(world, opened.frame, v2).able.has(777));
  delete world.openForeignRound;
  closeRound(world, opened);
  const [a, b] = world.kingdoms.map(({ id }) => id);
  start.shortages[b] = { ...start.shortages[b], food: true };
  start.shortages[a] = { ...start.shortages[a], water: false };
  const events = [
    { id: 1e9, type: 'aid_delivered', senderId: a, receiverId: b, give: { good: 'food', lots: 12 } },
    { id: 1e9 + 1, type: 'aid_delivered', senderId: b, receiverId: a, give: { good: 'water', lots: 6 } },
    { id: 1e9 + 2, type: 'pact_expired', members: [a, b].sort(), lots: 4 },
    { id: 1e9 + 3, type: 'aid_lapsed', requesterId: b, donorId: a, requestId: 777, good: 'food', lots: 4 },
    { id: 1e9 + 4, type: 'aid_lapsed', requesterId: b, donorId: a, requestId: 778, good: 'food', lots: 4 },
  ];
  const before = roundRewards(world, start, events, v2);
  const after = roundRewards(world, start, events, v3);
  assert.deepEqual([after.components[a].aid, after.components[a].pact, after.components[a].refused], [0.5, 1, 1]);
  assert.deepEqual([after.components[b].aid, after.components[b].pact, after.components[b].refused], [0, 1, 0]);
  assert(Math.abs(after.rewards[a] - before.rewards[a] - (0.15 * 0.5 + 0.1 - 0.1)) < 1e-12);
  assert(Math.abs(after.rewards[b] - before.rewards[b] - 0.1) < 1e-12);
  assert.equal(after.components[b].trade, before.components[b].trade);
}

function policyContracts() {
  const policy = fixturePolicy();
  assert.equal(policy.sha256, policyHash(policy));
  assert.throws(() => validatePolicy({ ...policy, observation: { ...policy.observation, hash: 'x' } }), /observation layout/);
  assert.throws(() => validatePolicy({ ...policy, sha256: undefined, layers: policy.layers.slice(0, 2) }), /dimensions|action shape/);
  assert.throws(() => validatePolicy({ ...policy, sha256: 'f'.repeat(64) }), /hash/);
  assert.equal(maskedArgmax([1, 3, 3, 0, 0, 0, 0, 0], [true, true, true, false, false, false, false, false]), 1);
  assert.equal(maskedArgmax([1, 3, 3, 9, 0, 0, 0, 0], [true, false, false, false, false, false, false, false]), 0);

  // A world founded with the policy records it, plays the same twice, and a save resumes like the run.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-foreign-'));
  try {
    const history = path.join(directory, 'history');
    fs.mkdirSync(history);
    fs.writeFileSync(path.join(history, `${policy.sha256}.json`), JSON.stringify(policy));
    const settings = { ...config, kingdoms: { ...config.kingdoms, foreign: { ...config.kingdoms.foreign,
      policyPath: path.join(directory, 'none.json'), historyDir: history } } };
    const first = world3(11, { foreign: policy });
    const second = world3(11, { foreign: policy });
    assert.deepEqual(first.spec.foreign, { kind: 'ppo', sha256: policy.sha256 });
    advanceWorld(first, 600);
    advanceWorld(second, 600);
    assert.equal(worldDigest(first).digest, worldDigest(second).digest);
    const rules = world3(11);
    advanceWorld(rules, 600);
    const text = encodeWorld(first, 'manual');
    const resumed = decodeWorld(text, settings).world;
    assert.deepEqual(resumed.spec.foreign, first.spec.foreign);
    assert.equal(typeof resumed.foreignChoose, 'function');
    advanceWorld(first, 300);
    advanceWorld(resumed, 300);
    assert.equal(worldDigest(resumed).digest, worldDigest(first).digest);
    fs.rmSync(path.join(history, `${policy.sha256}.json`));
    assert.throws(() => decodeWorld(text, settings), /foreign policy .* is missing/);
    attachForeignPolicy(rules, null);
    assert.equal(rules.spec.foreign, undefined);
    return { differsFromRules: worldDigest(rules).digest !== worldDigest(second).digest };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function client() {
  const child = spawn(process.execPath, [path.join(ROOT, 'kingdoms_server.js')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: child.stdout });
  const waiting = [];
  lines.on('line', (line) => waiting.shift()(JSON.parse(line)));
  const send = (message) => new Promise((resolve) => {
    waiting.push(resolve);
    child.stdin.write(`${JSON.stringify(message)}\n`);
  });
  return { send, done: () => new Promise((resolve) => child.on('exit', resolve)) };
}

// Actions for every learner: the highest valid slot of a fixed preference.
function prefer(round) {
  return Object.fromEntries(round.agents.filter(({ learner }) => learner)
    .map((agent) => [agent.id, [6, 5, 3, 4, 7, 1, 2, 0].find((slot) => agent.mask[slot])]));
}

async function serverContracts() {
  const reset = { cmd: 'reset', seed: 11, holds: 3, ticks: 1200, learners: 'all' };
  const play = async (server, count) => {
    let round = await server.send(reset);
    assert(round.ok, round.error);
    assert.equal(round.worldTick, 100);
    assert.equal(round.observationHash, OBSERVATION_HASH);
    const trace = [];
    for (let index = 0; index < count && round.agents.length; index += 1) {
      round = await server.send({ cmd: 'step', actions: prefer(round) });
      assert(round.ok, round.error);
      trace.push({ tick: round.worldTick, rewards: round.rewardByAgent, end: round.truncated });
      if (round.truncated || round.terminatedWorld) break;
    }
    return { trace, round };
  };
  const a = client();
  const b = client();
  const [left, right] = await Promise.all([play(a, 20), play(b, 20)]);
  assert.deepEqual(left.trace, right.trace);
  assert.equal(left.trace.length, 11);
  assert.equal(left.trace.at(-1).end, true);
  assert.equal(left.round.metrics.audit, 0);

  // Snapshot at the fourth round, play on, restore and replay: the same rewards.
  let round = await a.send(reset);
  for (let index = 0; index < 3; index += 1) round = await a.send({ cmd: 'step', actions: prefer(round) });
  const snapshot = await a.send({ cmd: 'snapshot' });
  assert(snapshot.ok, snapshot.error);
  const after = [];
  let next = round;
  for (let index = 0; index < 3; index += 1) {
    next = await a.send({ cmd: 'step', actions: prefer(next) });
    after.push(next.rewardByAgent);
  }
  const restored = await a.send({ cmd: 'restore', id: snapshot.id });
  assert.equal(restored.worldTick, snapshot.worldTick);
  assert.deepEqual(restored.agents, round.agents);
  const replay = [];
  next = restored;
  for (let index = 0; index < 3; index += 1) {
    next = await a.send({ cmd: 'step', actions: prefer(next) });
    replay.push(next.rewardByAgent);
  }
  assert.deepEqual(replay, after);
  // An invalid slot is refused with a typed error and nothing moves.
  const invalid = Object.fromEntries(next.agents.map((agent) => [agent.id, agent.mask.indexOf(false)]));
  const refused = await a.send({ cmd: 'step', actions: invalid });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /Invalid slot|still open|ended/);

  // League and MAPPO (M7): one learner against a frozen policy, the global state for a centralized critic.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-league-'));
  try {
    const frozen = fixturePolicy(5);
    const file = path.join(directory, 'opponent.json');
    fs.writeFileSync(file, JSON.stringify(frozen));
    const league = { cmd: 'reset', seed: 11, holds: 3, ticks: 600, learners: [1], opponents: { policy: file },
      critic: 'global' };
    const leagueRun = async (server) => {
      let current = await server.send(league);
      assert(current.ok, current.error);
      assert.equal(current.opponents, 'policy');
      assert.equal(current.opponentPolicy, loadForeignPolicy(file).sha256);
      const trace = [];
      while (current.agents.length) {
        assert.deepEqual(current.agents.map(({ learner }) => learner), [false, true, false]);
        assert.equal(current.globalState.length, 16 * 7);
        current.agents.forEach((agent) => assert.deepEqual(
          current.globalState.slice(agent.index * 16, agent.index * 16 + 16), agent.observation.slice(0, 16)));
        assert(current.globalState.slice(3 * 16).every((value) => value === 0));
        const learner = current.agents.find(({ learner: learns }) => learns);
        current = await server.send({ cmd: 'step', actions: { [learner.id]: 0 } });
        assert(current.ok, current.error);
        trace.push(current.rewardByAgent);
        if (current.truncated || current.terminatedWorld) break;
      }
      return trace;
    };
    const [one, two] = await Promise.all([leagueRun(a), leagueRun(b)]);
    assert.deepEqual(one, two);
    const wrong = await a.send({ ...league, opponents: { policy: path.join(directory, 'missing.json') } });
    assert.equal(wrong.ok, false);
    const badCritic = await a.send({ ...league, critic: 'central' });
    assert.equal(badCritic.ok, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  await Promise.all([a.send({ cmd: 'close' }), b.send({ cmd: 'close' })]);
}

// Observations of 100+ frames, the fixture policy's JavaScript logits and choices, compared with Python.
function pythonParity() {
  if (!fs.existsSync(PYTHON)) return 'skipped (no .venv)';
  const policy = fixturePolicy(11);
  const frames = [];
  for (const seed of [11, 12]) {
    const world = world3(seed);
    world.foreignDefer = true;
    while (world.tick < 2400) {
      advanceWorld(world, Math.min(100 - (world.tick % 100), 2400 - world.tick));
      const opened = world.openForeignRound;
      if (!opened) continue;
      for (const [id, candidates] of opened.candidates) {
        const observation = observeHold(world, opened.frame, id);
        const mask = candidateMask(candidates);
        const logits = policyLogits(policy, observation);
        frames.push({ observation, mask, logits, choice: maskedArgmax(logits, mask) });
      }
      delete world.openForeignRound;
      closeRound(world, opened);
    }
  }
  assert(frames.length >= 100, `only ${frames.length} frames`);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-parity-'));
  try {
    fs.writeFileSync(path.join(directory, 'policy.json'), JSON.stringify(policy));
    fs.writeFileSync(path.join(directory, 'frames.json'), JSON.stringify(frames));
    const result = spawnSync(PYTHON, [path.join(ROOT, 'python', 'test_kingdoms_parity.py'), directory],
      { cwd: ROOT, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert(report.maxAbs <= 1e-5, `logits differ by ${report.maxAbs}`);
    assert.equal(report.choiceMismatches, 0);
    return `${frames.length} frames, max |dlogit| ${report.maxAbs.toExponential(1)}`;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// Two tiny trainings of the same recipe (one worker, then two) give the same weights; `sets` adds recipe
// overrides (the league and MAPPO run, M7).
function trainingTwice(sets = []) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-train-'));
  try {
    const hashes = [1, 2].map((workers) => {
      const run = path.join(directory, `run${workers}`);
      const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'kingdoms_train.js'), '--run', run,
        '--iterations', '2', '--episodes', '2', '--ticks', '600', '--workers', String(workers),
        '--set', 'kingdoms.foreign.training.holds=[3]', ...sets.flatMap((entry) => ['--set', entry])],
        { cwd: ROOT, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return loadForeignPolicy(path.join(run, 'policy_latest.json')).sha256;
    });
    assert.equal(hashes[0], hashes[1]);
    return hashes[0].slice(0, 12);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// The gate rule: a complete one is returned as given, an incomplete or unknown one throws (never a silent 0).
function gateContracts() {
  const rule = { version: 3, foodMonths: 3, waterMonths: 2 };
  assert.equal(checkGate(rule), rule);
  for (const bad of [undefined, {}, { version: 3, waterMonths: 2 }, { version: 3, foodMonths: 3 },
    { version: 4, foodMonths: 3, waterMonths: 2 }, { version: 3, foodMonths: 0, waterMonths: 2 }]) {
    assert.throws(() => checkGate(bad), /Invalid gate metric settings/);
  }
  assert.deepEqual(gateSettings({ kingdoms: { foreign: { evaluation: { gate: { waterMonths: 1 } } } } }).waterMonths, 1);
}

async function main() {
  abiContracts();
  deferContracts();
  rewardContracts();
  const policy = policyContracts();
  await serverContracts();
  const parity = pythonParity();
  assert.equal(gateScore({ session: { state: { dwarves: [] } } }), 0);
  gateContracts();
  const training = FULL ? `, two trainings ${trainingTwice()}, league and MAPPO ${trainingTwice([
    'kingdoms.foreign.training.algorithm=mappo',
    'kingdoms.foreign.training.league={"enabled":true,"startIteration":1,"learnerShare":0.5,"opponents":["snapshot"]}',
  ])}` : '';
  console.log(`Seven Kingdoms foreign council: PASS ABI ${OBSERVATION_HASH.slice(0, 12)}, deferred round = inline rules, reward v3,`
    + ` policy (${policy.differsFromRules ? 'plays its own game' : 'same as rules'}), save by hash, server episodes,`
    + ` snapshot/restore, Python parity ${parity}${training}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
