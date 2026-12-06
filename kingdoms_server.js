#!/usr/bin/env node
'use strict';

// Seven Kingdoms training server (blueprint 9.2, M6): one World map at a time over JSON lines on stdin/stdout,
// on the serial executor, with the foreign rounds opened by the market and closed with the agents' choices.
//   {"cmd":"reset","seed":S,"scenario":"balanced","holds":7,"ticks":8000,"controller":"council",
//    "learners":"all"|[index...],"opponents":"rules"|"noop"|{"policy":"<file>"},"critic":"local"|"global"}
//     founds the world (seven auto-placed sites, or the first `holds` of them), plays to the first round
//     (tick 100) and answers with the round: worldTick, agents (id, index, learner, observation, mask,
//     candidateIds), the observation ABI hash and the domestic controller. Holds that do not learn choose by the
//     opponents' rule: the rules council, noop, or a frozen foreign policy (masked argmax, the league's past
//     snapshots, M7). With "critic":"global" every round also carries `globalState`, the 16 local values of
//     every hold in founding order (zeros once a hold has died), for a centralized critic during training
//     only (MAPPO, M7); the game never sees it.
//   {"cmd":"step","actions":{"<holdId>":slot}} chooses for every learner (the rest by the opponents' rule),
//     resolves the round, plays to the next one and answers with rewardByAgent, componentsByAgent,
//     terminatedByAgent, terminatedWorld, truncated, metrics and the next round (or the last frame's
//     observations for the bootstrap when truncated).
//   {"cmd":"snapshot"} / {"cmd":"restore","id":N} keep and restore the whole world in memory (at a round);
//   {"cmd":"close"} ends the server.
// Episodes depend only on the reset's fields; nothing here reads the clock or Math.random.

const readline = require('node:readline');
const { loadConfig } = require('./src/config');
const { advanceWorld, createWorld } = require('./src/modes/kingdoms/world');
const { autoAtlasSites, createWorldAtlas } = require('./src/modes/kingdoms/atlas');
const { closeRound, openRound, rulesChoice } = require('./src/modes/kingdoms/foreign_council');
const { OBSERVATION_HASH, candidateMask, observeHold } = require('./src/modes/kingdoms/foreign_observation');

const LOCAL_VALUES = 16;
const MAX_HOLDS = 7;
const {
  eventsSince, gateSample, gateSettings, rewardSettings, roundRewards, roundStart,
} = require('./src/modes/kingdoms/foreign_reward');
const { decodeWorld, encodeWorld } = require('./src/modes/kingdoms/persistence');
const { loadForeignPolicy, policyChooser, policyHash } = require('./src/modes/kingdoms/foreign_policy');
const { auditMarket } = require('./src/modes/kingdoms/market');
const { isHoldActive } = require('./src/modes/kingdoms/hold');

const configPath = process.argv.includes('--config') ? process.argv[process.argv.indexOf('--config') + 1] : undefined;
const baseConfig = loadConfig(configPath);
const sessionConfig = { ...baseConfig, kingdoms: { ...baseConfig.kingdoms, enabled: true,
  executor: { ...baseConfig.kingdoms.executor, mode: 'serial' } } };
const reward = rewardSettings(sessionConfig);
const gate = gateSettings(sessionConfig);

let episode = null;
const snapshots = new Map();
let snapshotSequence = 0;

function reply(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

// The open round as the agents see it.
function roundMessage() {
  const { world } = episode;
  const opened = world.openForeignRound;
  const agents = [];
  world.kingdoms.forEach((kingdom, index) => {
    const candidates = opened?.candidates.get(kingdom.id);
    if (!candidates) return;
    agents.push({ id: kingdom.id, index, learner: episode.learners.has(kingdom.id),
      observation: observeHold(world, opened.frame, kingdom.id), mask: candidateMask(candidates),
      candidateIds: candidates.map(({ id }) => id) });
  });
  const message = { worldTick: world.tick, agents };
  if (episode.critic === 'global') message.globalState = globalState(world, opened);
  return message;
}

// The centralized critic's view (training only): every hold's local values in founding order, padded to seven.
function globalState(world, opened) {
  const values = [];
  for (let index = 0; index < MAX_HOLDS; index += 1) {
    const kingdom = world.kingdoms[index];
    const open = kingdom && opened?.candidates.has(kingdom.id);
    values.push(...(open ? observeHold(world, opened.frame, kingdom.id).slice(0, LOCAL_VALUES)
      : new Array(LOCAL_VALUES).fill(0)));
  }
  return values;
}

// The opponents' chooser: the rules council, noop, or a frozen foreign policy.
function opponentRule(opponents) {
  if (opponents === undefined || opponents === 'rules') return { kind: 'rules' };
  if (opponents === 'noop') return { kind: 'noop' };
  if (opponents && typeof opponents.policy === 'string') {
    const policy = loadForeignPolicy(opponents.policy);
    return { kind: 'policy', policy, sha256: policyHash(policy) };
  }
  throw new Error('opponents must be "rules", "noop" or {"policy": file}.');
}

// Play until the next round opens or the horizon (or the last colony's death) ends the episode.
function playToRound() {
  const { world } = episode;
  const roundTicks = world.market.settings.roundTicks;
  while (!world.openForeignRound && world.tick < episode.ticks) {
    const before = world.tick;
    advanceWorld(world, Math.min(roundTicks - (world.tick % roundTicks), episode.ticks - world.tick));
    episode.samples.push(gateSample(world, gate));
    if (world.tick === before || world.kingdoms.every((kingdom) => !isHoldActive(kingdom))) break;
  }
}

function metrics() {
  const { world } = episode;
  const { totals, diplomacy } = world.market;
  return {
    worldTick: world.tick,
    population: world.kingdoms.map((kingdom) => (isHoldActive(kingdom) ? kingdom.session.state.dwarves.length : 0)),
    trades: totals.trades,
    pacts: diplomacy?.totals.pacts ?? 0,
    aid: diplomacy?.totals.aidDelivered ?? 0,
    contests: diplomacy?.totals.contests ?? 0,
    gate: episode.samples.length ? episode.samples.reduce((sum, value) => sum + value, 0) / episode.samples.length : null,
    invalid: episode.invalid,
    audit: auditMarket(world).length,
  };
}

function reset(message) {
  const seed = Number(message.seed);
  const holds = Number(message.holds ?? 7);
  const ticks = Number(message.ticks ?? 8000);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('reset needs an integer seed.');
  if (!Number.isInteger(holds) || holds < 2 || holds > 7) throw new Error('reset needs 2 to 7 holds.');
  if (!Number.isInteger(ticks) || ticks < 200) throw new Error('reset needs a horizon of at least 200 ticks.');
  const atlas = createWorldAtlas(sessionConfig, seed);
  const locations = autoAtlasSites(atlas, holds);
  if (!locations) throw new Error(`The atlas of seed ${seed} has no room for ${holds} holds.`);
  const config = { ...sessionConfig, kingdoms: { ...sessionConfig.kingdoms,
    atlas: { ...sessionConfig.kingdoms.atlas, holds } } };
  const world = createWorld(config, { seed, controller: message.controller || 'council', preset: 'atlas', locations,
    scenario: message.scenario || 'balanced' }, { foreign: null });
  if (!world.market?.diplomacy) throw new Error('The training server needs the World map market with diplomacy on.');
  world.foreignDefer = true;
  const learners = message.learners === undefined || message.learners === 'all'
    ? world.kingdoms.map(({ id }) => id)
    : message.learners.map((index) => world.kingdoms[index].id);
  if (message.critic !== undefined && !['local', 'global'].includes(message.critic)) {
    throw new Error('critic must be "local" or "global".');
  }
  const opponents = opponentRule(message.opponents);
  if (opponents.kind === 'policy') opponents.choose = policyChooser(opponents.policy, world);
  episode = { world, ticks, learners: new Set(learners), opponents, critic: message.critic || 'local', samples: [],
    invalid: 0, terminated: new Set() };
  snapshots.clear();
  playToRound();
  return { ...roundMessage(), observationHash: OBSERVATION_HASH, domestic: world.plan.controller,
    holds: world.kingdoms.map(({ id, name }) => ({ id, name })), opponents: opponents.kind,
    opponentPolicy: opponents.sha256 || null };
}

function step(message) {
  if (!episode) throw new Error('step before reset.');
  const { world } = episode;
  const opened = world.openForeignRound;
  if (!opened) throw new Error('The episode has ended: reset first.');
  const actions = message.actions || {};
  const start = roundStart(world, opened.frame, reward, opened.candidates);
  delete world.openForeignRound;
  const choose = (actorId, candidates, frame) => {
    if (episode.learners.has(actorId)) {
      const slot = actions[actorId];
      if (!Number.isInteger(slot) || !candidates[slot]?.valid) {
        episode.invalid += 1;
        throw new Error(`Invalid slot ${slot} for ${actorId}.`);
      }
      return slot;
    }
    if (episode.opponents.kind === 'noop') return 0;
    if (episode.opponents.kind === 'policy') return episode.opponents.choose(actorId, candidates, frame);
    return rulesChoice(frame, actorId, candidates);
  };
  const { outcomes } = closeRound(world, opened, choose);
  playToRound();
  const { rewards, components } = roundRewards(world, start, eventsSince(world, start.since), reward);
  const terminatedByAgent = {};
  for (const id of Object.keys(rewards)) {
    const dead = !isHoldActive(world.kingdoms.find((kingdom) => kingdom.id === id));
    terminatedByAgent[id] = dead && !episode.terminated.has(id);
    if (dead) episode.terminated.add(id);
  }
  const terminatedWorld = world.kingdoms.every((kingdom) => !isHoldActive(kingdom));
  const truncated = !terminatedWorld && world.tick >= episode.ticks;
  // At the horizon the market has opened the last round: its observations bootstrap the values, then it closes.
  const next = roundMessage();
  if (truncated || terminatedWorld) delete world.openForeignRound;
  return { rewardByAgent: rewards, componentsByAgent: components, terminatedByAgent, terminatedWorld, truncated,
    outcomes, metrics: metrics(), ...next };
}

function snapshot() {
  if (!episode?.world.openForeignRound) throw new Error('snapshot needs an open round.');
  const id = ++snapshotSequence;
  const { world } = episode;
  snapshots.set(id, { text: encodeWorld(world, 'manual'), tick: world.tick, samples: episode.samples.slice(),
    invalid: episode.invalid, terminated: [...episode.terminated] });
  return { id, worldTick: world.tick };
}

function restore(message) {
  const saved = snapshots.get(Number(message.id));
  if (!saved) throw new Error('Unknown snapshot.');
  const world = decodeWorld(saved.text, sessionConfig).world;
  world.foreignDefer = true;
  // The round was open when the snapshot was taken: reopen it without a second upkeep.
  world.openForeignRound = openRound(world, { upkeep: false });
  Object.assign(episode, { world, samples: saved.samples.slice(), invalid: saved.invalid,
    terminated: new Set(saved.terminated) });
  if (episode.opponents.kind === 'policy') episode.opponents.choose = policyChooser(episode.opponents.policy, world);
  return roundMessage();
}

const handlers = { reset, step, snapshot, restore };
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
    if (message.cmd === 'close') {
      reply({ ok: true });
      lines.close();
      return;
    }
    const handler = handlers[message.cmd];
    if (!handler) throw new Error(`Unknown command ${message.cmd}.`);
    reply({ ok: true, ...handler(message) });
  } catch (error) {
    reply({ ok: false, error: error.message });
  }
});
lines.on('close', () => process.exit(0));
