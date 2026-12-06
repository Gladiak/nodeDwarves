'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { createGameSession, advanceGameSession } = require('../../game_session');
const { buildRuntime } = require('../../runtime');
const { loadPolicy } = require('../../ai_policy');
const { buildAtlasPlan, buildAtlasTerrain } = require('./atlas');
const { advanceMarket, createMarket } = require('./market');
const { isHoldActive } = require('./hold');
const { attachForeignPolicy, foreignPolicyForNewWorld } = require('./foreign_policy');
const {
  ExecutorFault, advanceBlock, attachExecutor, isPooled, maybeCheckpoint, restoreCheckpoint,
} = require('./executor');

const SITES = [
  { id: 'ironhold', name: 'Ironhold' },
  { id: 'stonepeak', name: 'Stonepeak' },
];

function isKingdomsEnabled(config) {
  return config.kingdoms?.enabled === true;
}

function isWorldSeed(seed) {
  return Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff;
}

// World map scenarios (balanced, regional crisis) from config; balanced always exists.
function atlasScenarios(config) {
  return { balanced: { blockades: [] }, ...config.kingdoms?.atlas?.scenarios };
}

// Preview and launch use the same plan. Terminal dimensions never reach the world geometry.
function buildWorldPlan(config, { seed, controller, preset = 'duel', locations, scenario = 'balanced' } = {}) {
  if (!isKingdomsEnabled(config)) throw new Error('Seven Kingdoms is disabled in this configuration.');
  if (!isWorldSeed(seed)) throw new Error('World seed must be an integer between 0 and 4294967295.');
  if (controller !== 'council' && controller !== 'policy') throw new Error('Choose council or policy.');
  if (preset === 'atlas') {
    if (!Object.hasOwn(atlasScenarios(config), scenario)) throw new Error('Unknown World map scenario.');
    return buildAtlasPlan(config, seed, controller, locations, scenario);
  }
  if (preset !== 'duel') throw new Error('Unknown Seven Kingdoms preset.');

  const { gridWidth = 120, gridHeight = 40 } = config.kingdoms.duel || {};
  if (!Number.isInteger(gridWidth) || gridWidth < 40 || gridWidth > 240
      || !Number.isInteger(gridHeight) || gridHeight < 20 || gridHeight > 120) {
    throw new Error('Duel grid must be 40–240 columns by 20–120 rows.');
  }
  const sites = SITES.map((site) => ({
    ...site,
    seed: createHash('sha256').update(`kingdoms:duel:v1:${seed}:${site.id}`).digest().readUInt32LE(),
  }));
  return { preset: 'duel', seed, controller, gridWidth, gridHeight, sites };
}

// Use the existing runtime loader with no terminal frame or inset reserved on the local maps.
function buildLocalRuntime(config, plan) {
  return buildRuntime({
    ...config.display, autoSize: false, width: plan.gridWidth, height: plan.gridHeight,
    frame: { enabled: false }, header: { enabled: false }, footer: { enabled: false },
    mapInset: { enabled: false },
  });
}

function loadDomesticPolicy(policyPath) {
  const policy = loadPolicy(policyPath);
  if (!policy) throw new Error('The configured colony policy is missing.');
  let inputs = policy.observationPlan.size;
  for (const { weights, biases } of policy.layers) {
    if (!Array.isArray(weights) || weights.length === 0 || !Array.isArray(biases)
        || biases.length !== weights.length || !biases.every(Number.isFinite)
        || !weights.every((row) => Array.isArray(row) && row.length === inputs && row.every(Number.isFinite))) {
      throw new Error('The configured colony policy has invalid layer dimensions or weights.');
    }
    inputs = weights.length;
  }
  const normalizer = policy.observationNormalization;
  if (inputs !== policy.resources.length || (normalizer?.enabled && normalizer.mean.length !== policy.observationPlan.size)) {
    throw new Error('The configured colony policy has an incompatible observation or action shape.');
  }
  return policy;
}

// The config of the holds' colonies: the coordinator owns the regional clock (local Ages never reset or advance at
// different speeds), and `kingdoms.colonyOverrides` maps config paths to values for the holds only (E177), so a
// World map rule can differ from the Classic game's; every path must name an existing key.
function colonyConfig(config) {
  const local = { ...config, endgame: { ...config.endgame, enabled: false } };
  for (const [path, value] of Object.entries(config.kingdoms?.colonyOverrides || {})) {
    const keys = path.split('.');
    let source = config;
    let target = local;
    keys.forEach((key, index) => {
      if (!source || typeof source !== 'object' || !Object.hasOwn(source, key)) {
        throw new Error(`kingdoms.colonyOverrides names an unknown config path: ${path}`);
      }
      if (index === keys.length - 1) {
        target[key] = value;
        return;
      }
      // Copy each section on the way down once, an array as an array (a path may name an element).
      if (target[key] === source[key]) target[key] = Array.isArray(source[key]) ? source[key].slice() : { ...source[key] };
      source = source[key];
      target = target[key];
    });
  }
  return local;
}

// Found a world in this thread (the founding is serial in every mode), then hand it to the executor of
// `kingdoms.executor` (or `executor` overrides); `test` reaches the executor contracts only. The foreign
// council is the rules unless `foreign` gives a policy (null: the rules) or `kingdoms.foreign.policy` asks for
// the promoted one; a learned council needs diplomacy.
function createWorld(config, spec, { executor = {}, test, foreign } = {}) {
  const plan = buildWorldPlan(config, spec);
  const runtime = buildLocalRuntime(config, plan);
  const policy = plan.controller === 'policy' ? loadDomesticPolicy(config.ai?.runtime?.policyPath) : null;
  const localConfig = colonyConfig(config);
  const kingdoms = plan.sites.map((site) => {
    let terrain;
    if (plan.atlas) terrain = buildAtlasTerrain(localConfig, runtime, plan.atlas, site);
    return { ...site,
      session: createGameSession(localConfig, runtime, { scenarioId: 'free', seed: site.seed, policy, terrain }) };
  });
  // The id names the world's save slot only; it never reaches a colony or a regional decision.
  const world = { id: randomBytes(12).toString('hex'), spec: worldSpec(plan), plan, kingdoms, tick: 0 };
  const market = plan.atlas && createMarket(config, plan);
  if (market) world.market = market;
  const foreignPolicy = foreign === undefined ? (market?.diplomacy ? foreignPolicyForNewWorld(config) : null) : foreign;
  if (foreignPolicy && !market?.diplomacy) throw new Error('A learned foreign council needs the World map with diplomacy on.');
  attachForeignPolicy(world, foreignPolicy);
  return attachExecutor(world, config, executor, test);
}

// The normalized founding choice a save keeps to rebuild the same plan.
function worldSpec(plan) {
  const spec = { preset: plan.preset, seed: plan.seed, controller: plan.controller };
  if (plan.sites[0]?.location) spec.locations = plan.sites.map(({ location }) => ({ ...location }));
  if (plan.preset === 'atlas') spec.scenario = plan.scenario;
  return spec;
}

// The serial oracle: every colony one tick, then the regional books, tick after tick.
function advanceSerial(world, ticks) {
  for (let index = 0; index < ticks; index += 1) {
    if (world.kingdoms.every(({ session }) => session.state.dwarves.length === 0)) {
      if (world.market) advanceMarket(world);
      break;
    }
    for (const { session } of world.kingdoms) {
      if (session.state.dwarves.length > 0) advanceGameSession(session);
    }
    world.tick += 1;
    if (world.market) advanceMarket(world);
  }
}

// The pooled world: blocks that end on regional barriers (every block when there is no market), with the
// serial loop's clock: once the last colony dies the clock stops at that tick and the books close.
function advancePooled(world, ticks) {
  const barrier = world.market?.settings.barrierTicks ?? 10;
  let remaining = ticks;
  while (remaining > 0) {
    if (world.kingdoms.every((kingdom) => !isHoldActive(kingdom))) {
      if (world.market) advanceMarket(world);
      break;
    }
    const block = Math.min(remaining, barrier - (world.tick % barrier));
    const lastDeath = advanceBlock(world, block);
    if (lastDeath !== null && lastDeath < world.tick + block
        && world.kingdoms.every((kingdom) => !isHoldActive(kingdom))) {
      world.tick = lastDeath;
      if (world.market) advanceMarket(world);
      if (world.market) advanceMarket(world);
      break;
    }
    world.tick += block;
    remaining -= block;
    if (world.market) advanceMarket(world);
    if (world.tick % barrier === 0) maybeCheckpoint(world);
  }
}

// Advance the world `ticks` ticks on its executor. A pooled world that loses a worker, or cannot tell
// whether a worker applied its changes, is rebuilt from its last checkpoint and plays the lost ticks again,
// at most `maxRecoveries` times per call.
function advanceWorld(world, ticks = 1) {
  if (!Number.isSafeInteger(ticks) || ticks < 0) throw new Error('Tick count must be a non-negative integer.');
  if (!isPooled(world)) {
    advanceSerial(world, ticks);
    return world.tick;
  }
  const target = world.tick + ticks;
  for (let attempt = 0; ; attempt += 1) {
    try {
      advancePooled(world, target - world.tick);
      return world.tick;
    } catch (error) {
      if (!(error instanceof ExecutorFault) || attempt >= world.executor.settings.maxRecoveries) throw error;
      restoreCheckpoint(world);
    }
  }
}

module.exports = {
  colonyConfig,
  advanceWorld, atlasScenarios, buildLocalRuntime, buildWorldPlan, createWorld, isKingdomsEnabled, isWorldSeed,
  loadDomesticPolicy, worldSpec,
};
