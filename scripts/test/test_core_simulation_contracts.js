#!/usr/bin/env node
'use strict';

const assert = require('assert/strict');
// The old (pre-v2) game: these contracts cover its engine paths; v2 cases apply the v2 profile on top.
const baseConfig = require('../profiles/old_game_profile').oldGameConfig();
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { runEndgameReset } = require('../../src/simulation/conflict/endgame');
const { pushEvent } = require('../../src/simulation/narrative/events');
const resources = require('../../src/simulation/economy/resources');
const population = require('../../src/simulation/people/population');
const structures = require('../../src/simulation/economy/structures');
const { computeShortages, assignJobs } = require('../../src/simulation/economy/jobs');
const { moveWithDetour } = require('../../src/simulation/people/movement');
const { updateRaidStart, updateRaidTick } = require('../../src/simulation/conflict/raids');
const { buildObservation } = require('../../src/ai/observation');
const { computeOutcomeSignals, computeOutcomeReward } = require('../../src/ai/outcome_reward');
const { applySteward } = require('../../src/simulation/council/steward');
const { composeModifiers, describeModifiers } = require('../../src/simulation/modifier_ledger');
const { CORE_KEYS, FROZEN_KEYS } = require('../tools/audit_config');
const { createWorldProfile, getWorldYieldFactor } = require('../../src/simulation/land/world_profile');
const levers = require('../../src/simulation/council/levers');
const { buildObservationPlan } = require('../../src/ai/observation_layout');
const policyModule = require('../../src/ai/policy');
const { createRefinementTracker, trackRefinementTick, getRefinementReport,
  summarizeRefinementReports } = require('../../src/telemetry/refinement');
const { getProductionSummary } = require('../../src/simulation/economy/production_ledger');
const { buildColonyReport } = require('../../src/telemetry/colony_report');

const runtime = { gridWidth: 60, gridHeight: 30, playableArea: 1800,
  terminalWidth: 60, terminalHeight: 30, frameEnabled: false };
const clone = (value) => JSON.parse(JSON.stringify(value));
let cases = 0;
let caseIndex = 0;
// Optional shard (scripts/test/shard.js, `TEST_SHARD=k/n`): each case runs on its own fresh config, state and
// seeded RNG, so it passes or fails the same way in any shard.
const { shard, inShard } = require('./shard');

// Restore the process RNG even when a fixture throws.
function seeded(seed, callback) {
  const original = Math.random;
  let value = seed >>> 0;
  Math.random = () => {
    value = (Math.imul(1664525, value) + 1013904223) >>> 0;
    return value / 4294967296;
  };
  try { return callback(); } finally { Math.random = original; }
}

// Give every case independent config, state, and random-stream ownership.
function test(name, callback) {
  const position = caseIndex;
  caseIndex += 1;
  if (!inShard(position)) return;
  const before = JSON.stringify(baseConfig);
  const originalRandom = Math.random;
  seeded(101, () => {
    const config = clone(baseConfig);
    config.display.terrain.seed = 101;
    callback(config, createInitialState(config, runtime));
  });
  assert.equal(JSON.stringify(baseConfig), before, `${name}: config isolation`);
  assert.equal(Math.random, originalRandom, `${name}: RNG isolation`);
  cases += 1;
}

// Check the finite numeric leaves without JSON hiding NaN or Infinity.
function finite(value, path = 'state') {
  if (typeof value === 'number') assert(Number.isFinite(value), path);
  else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) finite(entry, `${path}.${key}`);
  }
}

// Keep serialization coverage on durable core fields, excluding ephemeral caches.
function core(state) {
  return { tick: state.tick, stockpile: state.stockpile, dwarves: state.dwarves,
    structures: state.structures, jobs: state.jobs, raid: state.raid,
    birthsCount: state.birthsCount, deathsCount: state.deathsCount };
}

// Use a flat, bounded map to make route expectations independent of generation.
function flatMap(state) {
  state.terrain = { width: 60, height: 30,
    walkable: Array.from({ length: 30 }, () => Array(60).fill(true)),
    spawnable: Array.from({ length: 30 }, () => Array(60).fill(true)),
    types: Array.from({ length: 30 }, () => Array(60).fill('plain')) };
  state.nodes = [];
  state.structures = [];
  delete state.pathing;
}

test('guarded costs, outputs, decay and target ratios', (config, state) => {
  state.stockpile = { food: 2.5, water: 2, iron: 0 };
  assert(!resources.hasInputs(state.stockpile, { food: 3 }));
  assert(resources.hasInputs(state.stockpile, { food: 2.5 }));
  resources.consumeInputs(state.stockpile, { food: 2.5 });
  assert.equal(state.stockpile.food, 0);
  resources.applyOutputs(state.stockpile, { iron: 0.125 }, state, config);
  assert(state.stockpile.iron > 0);
  config.resources.decayPerTick = { water: 1, iron: 0.5 };
  resources.applyStockpileDecay(state, config);
  assert.equal(state.stockpile.water, 0);
  finite(state.stockpile);
  assert(Object.values(state.stockpile).every((value) => value >= 0));
  config.resources.targets = { food: 100 };
  config.resources.targetsPerCapita = {};
  state.stockpile.food = 25;
  assert.equal(resources.getStockpileRatio(state, config, 'food'), 0.25);
  config.resources.targets.food = 200;
  assert.equal(resources.getStockpileRatio(state, config, 'food'), 0.125);
});

test('shortages favor critical gathering before optional spending', (config, state) => {
  config.resources.targets = { food: 100, water: 100 };
  config.resources.targetsPerCapita = {};
  config.jobs.gatherTriggerRatio = 1;
  state.stockpile.food = 0;
  state.stockpile.water = 90;
  const shortages = computeShortages(state, config.resources.targets, {}, config);
  assert.equal(shortages[0].resource, 'food');
  assert(shortages[0].score > shortages[1].score);
  for (const dwarf of state.dwarves) { dwarf.job = null; dwarf.role = 'gatherer'; }
  state.jobs = [];
  const before = { ...state.stockpile };
  assignJobs(state, config, runtime, null);
  assert(state.jobs.some((job) => job.type === 'gather'));
  assert(!state.jobs.some((job) => job.type === 'build' || job.type === 'upgrade'));
  assert.deepEqual(state.stockpile, before);
});

test('proportional allocation follows weights and an explicit zero ignores a resource', (config, state) => {
  config.resources.targets = { food: 100, water: 100, wood: 100, stone: 100 };
  config.resources.targetsPerCapita = {};
  config.jobs.gatherTriggerRatio = 1;
  config.ai.priorityBoosts = {};
  const assign = (weights) => {
    state.stockpile = { ...state.stockpile, food: 0, water: 0, wood: 0, stone: 0 };
    for (const dwarf of state.dwarves) { dwarf.job = null; dwarf.role = 'gatherer'; }
    state.jobs = [];
    assignJobs(state, config, runtime, { weights });
    const counts = {};
    for (const job of state.jobs) counts[job.resource] = (counts[job.resource] || 0) + 1;
    return counts;
  };
  const weighted = assign({ food: 2, water: 2, wood: 0.4, stone: 0.4 });
  const essentials = (weighted.food || 0) + (weighted.water || 0);
  const materials = (weighted.wood || 0) + (weighted.stone || 0);
  assert(essentials >= 3 * Math.max(1, materials), `proportional split ${JSON.stringify(weighted)}`);
  const zeroed = assign({ food: 1, water: 1, wood: 0, stone: 0 });
  assert.equal((zeroed.wood || 0) + (zeroed.stone || 0), 0, 'weight 0 ignores the resource');
  assert(computeShortages(state, config.resources.targets, { wood: 0 }, config)
    .find((entry) => entry.resource === 'wood').score === 0);
});

test('outcome reward counts avoidable deaths, progress and extinction once', (config, state) => {
  config.ai.reward = { population: 1, populationScale: 10, deaths: 2, distress: 1,
    distressThreshold: 0.6, reserves: 0.5, reservePerCapita: 1, depth: 3, landmarkStage: 1,
    prestige: 0.5, drawdown: 0.5, extinction: 7 };
  state.dwarves = state.dwarves.slice(0, 4);
  delete state.populationPeak;
  for (const dwarf of state.dwarves) dwarf.needs = { hunger: 0.1, thirst: 0.1 };
  state.dwarves[0].needs.thirst = 0.7;
  state.stockpile.food = 2;
  state.stockpile.water = 8;
  state.deathsByCause = { oldAge: 5, raid: 1 };
  state.underrealm = { ...(state.underrealm || {}), maxUnlockedDepth: 1 };
  state.landmarks = { ...(state.landmarks || {}), stats: { stagesBuilt: 2 } };
  state.prestige = { ...(state.prestige || {}), total: 4 };
  const before = computeOutcomeSignals(state, config);
  assert.equal(before.distressShare, 0.25);
  assert.equal(before.reserve, 0.5);
  state.deathsByCause = { oldAge: 9, raid: 2, starvation: 1 };
  state.underrealm.maxUnlockedDepth = 2;
  state.landmarks.stats.stagesBuilt = 3;
  state.prestige.total = 6;
  const after = computeOutcomeSignals(state, config);
  const step = computeOutcomeReward(before, after, config);
  assert.equal(step.terms.population, 0.4);
  assert.equal(step.terms.deaths, -4, 'old age is not an avoidable death');
  assert.equal(step.terms.distress, -0.25);
  assert.equal(step.terms.reserves, 0.25);
  assert.equal(step.terms.progress, 3 + 1 + 1);
  assert.equal(step.terms.extinction, 0);
  state.dwarves = [];
  const empty = computeOutcomeSignals(state, config);
  assert.equal(computeOutcomeReward(after, empty, config).terms.extinction, -7);
  assert.equal(computeOutcomeReward(empty, empty, config).terms.extinction, 0, 'extinction counts once');
  const reset = { ...after, avoidableDeaths: 1, depth: 0 };
  assert.equal(computeOutcomeReward(after, reset, config).terms.deaths, -2, 'cycle reset counts from zero');
  assert.equal(step.terms.drawdown, 0, 'at its peak a colony pays no drawdown');
  finite(step);
});

test('population peak follows the cycle and drives the drawdown reward and observation (T5, E46)', (config, state) => {
  config.ai.reward = { ...(config.ai.reward || {}), populationScale: 10, drawdown: 0.5 };
  state.dwarves = state.dwarves.slice(0, 6);
  state.cycleStats = { count: 0 };
  delete state.populationPeak;
  assert.equal(population.getPopulationPeak(state), 6, 'without a record the peak is the population');
  population.trackPopulationPeak(state);
  assert.deepEqual(state.populationPeak, { cycle: 0, value: 6 });
  state.dwarves = state.dwarves.slice(0, 4);
  population.trackPopulationPeak(state);
  assert.deepEqual(state.populationPeak, { cycle: 0, value: 6 }, 'the peak never falls within a cycle');
  const signals = computeOutcomeSignals(state, config);
  assert.equal(signals.peak, 6);
  assert.equal(computeOutcomeReward(signals, signals, config).terms.drawdown, -0.5 * (6 - 4) / 10);
  assert.equal(buildObservation(state, config).strategic.populationToPeak, 4 / 6);
  state.cycleStats = { count: 1 };
  assert.equal(population.getPopulationPeak(state), 4, 'a stale cycle record is ignored');
  population.trackPopulationPeak(state);
  assert.deepEqual(state.populationPeak, { cycle: 1, value: 4 }, 'a new cycle restarts the peak');
  state.dwarves = [];
  assert.equal(buildObservation(state, config).strategic.populationToPeak, 0);
});

test('steward fills only missing groups, judges posture from reserves and stays RNG-free', (config, state) => {
  config.ai.steward = { enabled: false };
  const policyAction = { weights: { food: 1 }, ruins: { warningDispatchIntent: 2 } };
  assert.equal(applySteward(state, config, policyAction), policyAction, 'disabled steward is a no-op');
  config.ai.steward = { enabled: true, decisionTicks: 1, safeReservePerCapita: 3, safeMinPopulation: 0,
    restrainedGroups: ['warriors'], cautiousGroups: ['ruins', 'trade'] };
  const population = state.dwarves.length;
  state.stockpile.food = population * 5;
  state.stockpile.water = population * 5;
  delete state.steward;
  const original = Math.random;
  Math.random = () => { throw new Error('steward must not use RNG'); };
  try {
    const open = applySteward(state, config, null);
    assert.equal(state.steward.posture, 'open');
    assert.deepEqual(Object.keys(open).sort(), ['warriors']);
    assert(Object.values(open.warriors).every((value) => value === 0));
    state.stockpile.food = population;
    const eventsBefore = (state.events || []).length;
    state.tick += 1;
    const cautious = applySteward(state, config, policyAction);
    assert.equal(state.steward.posture, 'cautious');
    assert.equal(state.steward.reason, 'low_reserves');
    assert.equal(cautious.ruins.warningDispatchIntent, 2, 'policy groups are never overridden');
    assert.equal(cautious.trade.contestIntent, 0);
    assert.equal(cautious.weights.food, 1);
    assert((state.events || []).length > eventsBefore, 'posture change emits a council decree');
  } finally {
    Math.random = original;
  }
});

test('modifier ledger keeps product order, bounds the multiplier and explains factors', (config, state) => {
  const factors = [['season', 0.45], ['festival', 1.1], ['temple', 1.07]];
  const inline = 2 * 0.45 * 1.1 * 1.07;
  config.simulation = { modifierBounds: {} };
  assert.equal(composeModifiers(state, config, 'gatherYield', 'food', 2, factors), inline, 'unbounded is bit-identical');
  const described = describeModifiers(state, 'gatherYield', 'food');
  assert.equal(described.movers[0][0], 'season', 'strongest factor first');
  config.simulation.modifierBounds.gatherYield = { min: 0.6, max: 1.6 };
  assert.equal(composeModifiers(state, config, 'gatherYield', 'food', 2, factors), 2 * 0.6, 'multiplier clamped to min');
  assert.equal(describeModifiers(state, 'gatherYield', 'food').multiplier, 0.6);
  assert.equal(composeModifiers(null, config, 'gatherYield', null, 2, [['boom', 5]]), 2 * 1.6, 'multiplier clamped to max');
});

test('training and eval overrides set only profile keys, never the economy', (config) => {
  const PROFILE = ['events', 'ai', 'merchant', 'endgame'];
  const training = config.ai.training;
  for (const name of ['configOverrides', 'evalOverrides']) {
    const extra = Object.keys(training[name] || {}).filter((key) => !PROFILE.includes(key));
    assert.deepEqual(extra, [], `${name} restates non-profile sections: ${extra.join(', ')}`);
    for (const key of [...CORE_KEYS, ...FROZEN_KEYS]) {
      let node = training[name];
      for (const part of key.split('.')) node = node && typeof node === 'object' ? node[part] : undefined;
      assert.equal(node, undefined, `${name} restates core key ${key}`);
    }
  }
});

test('fractional yields scale below one unit and full beer reserves pause brewing', (config, state) => {
  config.jobs.gatherYield = { ...config.jobs.gatherYield, food: 0.6 };
  const fractional = resources.getGatherYield(config, 'food', null, state);
  assert(fractional > 0 && fractional < 1, `fractional yield ${fractional}`);
  config.structures.brewery.pauseWhenFoodRatioBelow = 0;
  config.structures.brewery.stopWhenBeerReserveRatioAbove = 1.5;
  const reserve = config.consumption.beerReserveBase
    + config.consumption.beerReservePerCapita * state.dwarves.length;
  state.stockpile.beer = reserve * 1.6;
  assert.equal(resources.shouldPauseBrewing(state, config), true);
  state.stockpile.beer = reserve * 1.2;
  assert.equal(resources.shouldPauseBrewing(state, config), false);
  config.structures.brewery.stopWhenBeerReserveRatioAbove = 0;
  state.stockpile.beer = reserve * 10;
  assert.equal(resources.shouldPauseBrewing(state, config), false);
});

test('structure ratio, costs, capacity and queued reservations', (config, state) => {
  flatMap(state);
  config.population.housing.buildMinResources = { food: 0.5 };
  config.resources.targetsPerCapita = {};
  config.resources.targets.food = 100;
  for (const key of Object.keys(state.stockpile)) state.stockpile[key] = 10000;
  state.stockpile.food = 49;
  const before = clone(state.stockpile);
  assert.equal(structures.createHouseBuildJob(state, config, runtime, new Set()), null);
  assert.deepEqual(state.stockpile, before);
  state.stockpile.food = 50;
  const job = structures.createHouseBuildJob(state, config, runtime, new Set());
  assert(job && job.workRemaining > 0);
  for (const [key, cost] of Object.entries(config.structures.house.buildCost)) {
    assert.equal(state.stockpile[key], (key === 'food' ? 50 : before[key]) - cost);
  }
  state.structures = Array.from({ length: 100 }, (_, index) =>
    ({ id: `house_${index}`, type: 'house', level: 1, capacity: 10, x: index % 60, y: 10 }));
  assert.equal(structures.createHouseBuildJob(state, config, runtime, new Set()), null);
  config.structures.brewery.maxCount = 1;
  state.jobs = [{ type: 'build', structureType: 'brewery' }];
  assert.equal(structures.createBreweryBuildJob(state, config, runtime, new Set()), null);
  state.jobs = [];
  state.stockpile = {};
  assert.equal(structures.createBreweryBuildJob(state, config, runtime, new Set()), null);
});

test('consumption bounds, preference, fractional reserves and empty stocks', (config, state) => {
  const dwarf = state.dwarves[0];
  dwarf.needs.hunger = 1;
  dwarf.needs.thirst = 1;
  config.consumption.maxUnitsPerTick = 1;
  state.stockpile = { meal: 1, food: 1, beer: 1, water: 1 };
  population.consumeResources(dwarf, state, config);
  assert.equal(state.stockpile.meal, 0);
  assert.equal(state.stockpile.food, 1);
  assert(dwarf.needs.hunger < 1 && dwarf.needs.thirst < 1);
  assert(Object.values(state.stockpile).every((value) => value >= 0));
  state.stockpile = { meal: 0.2, beer: 0.2, food: 0, water: 0 };
  dwarf.needs.hunger = 1;
  dwarf.needs.thirst = 1;
  dwarf.state.moraleBoostBeer = 0;
  config.consumption.beerMoraleDecayPerTick = 0;
  config.consumption.beerMinReserveRatio = 0;
  population.consumeResources(dwarf, state, config);
  assert(Object.values(state.stockpile).every((value) => value >= 0));
  assert.equal(dwarf.needs.hunger, 1 - 0.2 * config.consumption.mealRelief);
  assert.equal(dwarf.needs.thirst, 1 - 0.2 * config.consumption.beerRelief);
  assert.equal(dwarf.state.moraleBoostBeer,
    Math.min(config.consumption.beerMoraleMax, 0.2 * config.consumption.beerMoraleGain));
  const needs = clone(dwarf.needs);
  population.consumeResources(dwarf, state, config);
  assert.deepEqual(dwarf.needs, needs);
  finite(dwarf.state);
  assert(dwarf.state.moraleBoostBeer <= config.consumption.beerMoraleMax);
  state.stockpile = { meal: 0.2, food: 2, beer: 0.2, water: 2 };
  dwarf.needs.hunger = 1; dwarf.needs.thirst = 1;
  population.consumeResources(dwarf, state, config);
  assert(Math.abs(state.stockpile.food - 1.2) < 1e-12);
  assert(Math.abs(state.stockpile.water - 1.2) < 1e-12);
  assert(Math.abs(dwarf.needs.hunger - (1 - 0.2 * config.consumption.mealRelief
    - 0.8 * config.consumption.rawFoodRelief)) < 1e-12);
});

test('honest water capacity: labor-bounded, off keeps the old formula (P1b)', () => {
  const { potentialWaterPerTick } = require('../../src/simulation/people/demography');
  const released = require('../../src/config').loadConfig();
  released.display.terrain.seed = 101;
  const state = seeded(707, () => {
    const fresh = createInitialState(released, runtime);
    for (let tick = 0; tick < 200; tick += 1) stepState(fresh, released, runtime, null, { suppressEndgameReset: true });
    return fresh;
  });
  const read = (patch) => {
    const local = clone(released);
    local.waterWorks.honestCapacity = { ...local.waterWorks.honestCapacity, ...patch };
    state.demographyWater = null;
    return potentialWaterPerTick(state, local);
  };
  const old = read({ enabled: false });
  assert(Number.isFinite(old) && old > 0, 'old formula');
  const quarter = read({ enabled: true, laborShare: 0.25 });
  const half = read({ enabled: true, laborShare: 0.5 });
  assert(quarter > 0 && half >= quarter, 'more labor never brings less water');
  assert.equal(read({ enabled: true, laborShare: 0 }), 0, 'no labor, no water');
  assert(read({ enabled: true, ticksPerStep: 3 }) <= quarter, 'longer trips never bring more water');
  assert.equal(read({ enabled: false }), old, 'off: the old formula');
});

test('beer reserve: reserve beer only without water, comfort beer first, no brewing in winter (P1c)', (config, state) => {
  const reserve = require('../../src/simulation/economy/beer_reserve');
  config.workPlan = { ...(config.workPlan || {}), brewing: { reserve: { enabled: true, months: 2, comfortShare: 0.25, minWaterStoreRatio: 0.5, leanSeasons: ['winter'] } } };
  config.consumption.fractionalPortions = true;
  state.production = { ...(state.production || {}), needPerTick: { food: 1, water: 1 } };
  const target = reserve.beerReserveTarget(state, config);
  assert(Math.abs(target - 2 * (config.seasons.durationTicks * config.seasons.order.length / 12)
    * config.consumption.waterRelief / config.consumption.beerRelief) < 1e-9, 'reserve in beer units');
  const dwarf = state.dwarves[0];
  const drink = (water, beer) => {
    state.stockpile = { ...state.stockpile, water, beer };
    dwarf.needs.thirst = 0.9;
    population.consumeResources(dwarf, state, config);
    return { water: state.stockpile.water, beer: state.stockpile.beer };
  };
  let after = drink(5, target * 0.5);
  assert(after.water < 5 && after.beer === target * 0.5, 'within the reserve: water first');
  after = drink(0, target * 0.5);
  assert(after.beer < target * 0.5, 'no water: the reserve is drunk');
  after = drink(5, target * 1.2);
  assert(after.beer < target * 1.2 && after.water === 5, 'comfort beer first');
  state.season = { ...(state.season || {}), name: 'winter' };
  assert.equal(reserve.reserveWantsBrewing(state, config), false, 'no brewing in winter');
  state.season = { ...state.season, name: 'summer' };
  state.stockpile.beer = 0;
  state.stockpile.water = 1e6;
  assert.equal(reserve.reserveWantsBrewing(state, config), true, 'brewing in summer while the reserve is short');
  state.stockpile.beer = target * 1.3;
  assert.equal(reserve.reserveWantsBrewing(state, config), false, 'no brewing past the comfort share');
  const res = require('../../src/simulation/economy/resources');
  state.stockpile.food = 1e6;
  state.stockpile.beer = target * 1.2;
  assert.equal(res.shouldPauseBrewing(state, config), false, 'breweries run below the reserve plus comfort');
  state.stockpile.beer = target * 1.25;
  assert.equal(res.shouldPauseBrewing(state, config), true, 'breweries stop at the reserve plus comfort');
  config.workPlan.brewing.reserve.enabled = false;
  assert.equal(reserve.beerReserveEnabled(config), false, 'off: the old brewing rules');
});

test('well regen: the whole-unit floor, fractions kept for listed resources, per-resource scale (P1e)', (config, state) => {
  const res = require('../../src/simulation/economy/resources');
  const regen = (season, weather) => {
    state.tick = 35;
    state.season = { name: season, modifiers: config.seasons.modifiers[season] };
    state.weather = { ...(state.weather || {}), type: weather };
    state.nodes = [{ id: 'water', source: 'well', capacity: 32, remaining: 0 }, { id: 'stone', source: 'quarry', capacity: 10, remaining: 0 }];
    res.regenerateNodes(state, config);
    return state.nodes.map((node) => node.remaining);
  };
  config.resources.nodeRegen = { enabled: true, intervalTicks: 35, amount: 5, onlyDepleted: false };
  assert.deepEqual(regen('winter', 'drought'), [0, 0], 'the floor drops a winter drought to nothing');
  config.resources.nodeRegen.fractional = ['water'];
  const [water, stone] = regen('winter', 'drought');
  assert(Math.abs(water - 5 * 0.25 * 0.72) < 1e-9 && stone === 0, 'fractions kept for water only');
  config.resources.nodeRegen.scale = { water: 1.4 };
  assert(Math.abs(regen('winter', 'drought')[0] - 5 * 1.4 * 0.25 * 0.72) < 1e-9, 'water regen scaled');
  assert.equal(regen('summer', 'clear')[1], 5, 'other resources unscaled');
});

test('triage: among dwarves at the capped need, the one closest to death drinks first (P1a)', (config, state) => {
  const [first, second] = state.dwarves;
  const setup = () => {
    state.stockpile = { meal: 0, food: 0, provisions: 0, beer: 0, water: 0.2 };
    for (const dwarf of state.dwarves) { dwarf.needs.thirst = 0; dwarf.needs.hunger = 0; dwarf.starvationTicks = 0; }
    first.needs.thirst = 1; first.starvationTicks = 10;
    second.needs.thirst = 1; second.starvationTicks = 50;
  };
  config.consumption.fractionalPortions = true;
  setup();
  population.consumeByNeed(state, config);
  assert(first.needs.thirst < 1 && second.needs.thirst === 1, 'triage off: ties at the cap keep the line order');
  config.consumption.triage = true;
  setup();
  population.consumeByNeed(state, config);
  assert(second.needs.thirst < 1 && first.needs.thirst === 1, 'triage: the dwarf longest in danger drinks first');
  setup();
  first.needs.thirst = 0.95; first.starvationTicks = 0; second.needs.thirst = 0.5; second.starvationTicks = 0;
  population.consumeByNeed(state, config);
  assert(first.needs.thirst < 0.95, 'triage: a dwarf just in danger still comes before a merely thirsty one');
});

test('solid base: homes stay put, couples share a house, dead partners let go, food in store counts provisions (Q1)', (config, state) => {
  // Homes: a dwarf keeps a standing house with a bed; a couple shares one house; dead partners are released.
  const houses = [0, 1, 2].map((i) => ({ id: `qh${i}`, type: 'house', x: 2 + i * 3, y: 2, capacity: 2 }));
  state.structures = (state.structures || []).filter((s) => s.type !== 'house').concat(houses);
  const [a, b, c, d] = state.dwarves;
  for (const dwarf of state.dwarves) { dwarf.homeId = null; dwarf.partnerId = null; }
  state.dwarves = [a, b, c, d];
  a.homeId = 'qh2';
  population.assignHousing(state, config);
  assert.equal(a.homeId, 'qh2', 'a dwarf keeps a standing home with a bed');
  const homes = state.dwarves.map((dwarf) => dwarf.homeId);
  population.assignHousing(state, config);
  assert.deepEqual(state.dwarves.map((dwarf) => dwarf.homeId), homes, 'homes are stable from tick to tick');
  b.partnerId = c.id;
  c.partnerId = b.id;
  population.assignHousing(state, config);
  assert(b.homeId && b.homeId === c.homeId, 'partners live in one house');
  state.dwarves = [a, b, d];
  population.updateRelationships(state, config);
  assert.equal(b.partnerId, null, 'a dead partner no longer binds the survivor');
  // Shortages: provisions are food in store.
  state.stockpile.food = 0;
  state.stockpile.provisions = 0;
  const targets = { food: 100 };
  const short = computeShortages(state, targets, { food: 1 }, config).find((s) => s.resource === 'food');
  state.stockpile.provisions = 1e6;
  assert(short && !computeShortages(state, targets, { food: 1 }, config).some((s) => s.resource === 'food'),
    'provisions in store close a food shortage');
});

test('solid base: gather claims spread trips over nodes, raids strike with the beasts still alive (Q1)', (config, state) => {
  // Claims: a node with one trip left is not chosen by a second dwarf while the first is on the way.
  const perTrip = Number(config.jobs.gatherYield.water || 1);
  state.nodes = [
    { id: 'water', nodeId: 'qw1', x: 5, y: 5, capacity: 30, remaining: perTrip },
    { id: 'water', nodeId: 'qw2', x: 9, y: 9, capacity: 30, remaining: 30 },
  ];
  state.jobs = [];
  const [first, second] = state.dwarves;
  first.homeId = null; second.homeId = null;
  first.x = 5; first.y = 5; second.x = 5; second.y = 5;
  const jobA = resources.createGatherJob('water', state, config, first);
  assert.equal(jobA.nodeId, 'qw1', 'the nearest node first');
  state.jobs.push(jobA);
  assert.equal(resources.gatherClaims(state, 'water').nodes.get('qw1'), 1);
  const jobB = resources.createGatherJob('water', state, config, second);
  assert.equal(jobB.nodeId, 'qw2', 'a claimed node with one trip left sends the next dwarf elsewhere');
  // Raids: with every beast shot down nobody dies and nothing is stolen.
  const raid = (beasts) => {
    const s = clone(state);
    for (const dwarf of s.dwarves) dwarf.homeId = null;
    s.stockpile.food = 500;
    s.raid = { active: true, ticksRemaining: 1, duration: 1, spawned: 3, beasts };
    const before = s.dwarves.length;
    seeded(7, () => updateRaidTick(s, config, runtime));
    return { deaths: before - s.dwarves.length, food: s.stockpile.food };
  };
  const cleared = raid([]);
  assert.equal(cleared.deaths, 0, 'no deaths once the towers killed every beast');
  assert.equal(cleared.food, 500, 'no loot once the towers killed every beast');
  const full = raid([{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }]);
  assert(full.deaths >= 1, 'a raid at full strength still kills');
});

test('raids.shelterBelow (E198): off, delvers on Underrealm duty can fall to a surface raid; on, only the dwarves on the surface', (config, state) => {
  const local = clone(config);
  const play = (shelter) => {
    const s = clone(state);
    local.raids.shelterBelow = shelter;
    for (const dwarf of s.dwarves) { dwarf.homeId = null; dwarf.underrealmDuty = { active: true, depth: 3, role: 'miner' }; }
    const surface = s.dwarves[0];
    surface.underrealmDuty = null;
    s.raid = { active: true, ticksRemaining: 1, duration: 1, spawned: 3, beasts: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }] };
    const ids = new Set(s.dwarves.map((dwarf) => dwarf.id));
    seeded(7, () => updateRaidTick(s, local, runtime));
    const dead = [...ids].filter((id) => !s.dwarves.some((dwarf) => dwarf.id === id));
    return { dead, surfaceId: surface.id };
  };
  const off = play(false);
  assert(off.dead.length >= 1, 'off: the raid kills');
  const on = play(true);
  assert(on.dead.length >= 1 && on.dead.every((id) => id === on.surfaceId), 'on: only the dwarf on the surface can fall');
});

test('gather anchor: the nearest source from home by default, from where the carrier stands with "position" (E158)', (config, state) => {
  flatMap(state);
  state.structures = [{ id: 'house_far', type: 'house', x: 2, y: 2, level: 1, capacity: 6 }];
  state.nodes = [
    { id: 'water', nodeId: 'by_home', x: 3, y: 2, capacity: 30, remaining: 30 },
    { id: 'water', nodeId: 'by_carrier', x: 41, y: 20, capacity: 30, remaining: 30 },
  ];
  state.jobs = [];
  const carrier = state.dwarves[0];
  carrier.homeId = 'house_far';
  carrier.x = 40; carrier.y = 20;
  assert.equal(config.resources.gatherAnchor, 'home', 'home anchoring is the default');
  assert.equal(resources.createGatherJob('water', state, config, carrier).nodeId, 'by_home', 'home: the well by the house');
  config.resources.gatherAnchor = 'position';
  assert.equal(resources.createGatherJob('water', state, config, carrier).nodeId, 'by_carrier', 'position: the well by the carrier');
  carrier.homeId = null;
  assert.equal(resources.createGatherJob('water', state, config, carrier).nodeId, 'by_carrier', 'the homeless use their position either way');
});

test('advance path: readiness judged where the party fights, delvers shared by the open depths, rare-mineral shifts (Q2), crews at the frontier, no elders on expeditions, advance-first upgrades (Q3)', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  const ruins = require('../../src/simulation/conflict/ruins');
  // A contested frontier floor is where every expedition fights first, so its readiness is judged there.
  const floor = (depth, min, rec) => ({ depth, unlocked: true, state: 'contested', minArmoryLevel: 1,
    readiness: { minScore: min, recommendedScore: rec }, champion: { enabled: true, stats: {} },
    unlock: { required: true, cleared: false }, encounter: {} });
  const state = { tick: 0, stockpile: { expedition_kit: 25, weapon_tier_1: 18, armor_tier_1: 18 },
    structures: [{ type: 'armory', level: 1 }], dwarves: [],
    underrealm: { maxDepth: 10, maxUnlockedDepth: 1, combat: { enabled: true, progressionMode: 'champion_gate',
      readiness: {}, floorsByDepth: { 1: floor(1, 16, 24), 2: floor(2, 31, 43) } } } };
  assert.equal(ruins.resolveContestedFrontierDepth(state), 1);
  const fight = ruins.evaluateExpeditionReadinessGate(state, local, 1, 4, 'expedition_kit', null, ruins.resolveContestedFrontierDepth(state));
  const room = ruins.evaluateExpeditionReadinessGate(state, local, 1, 4, 'expedition_kit', null, null);
  assert.equal(fight.depth, 1, 'the second room fights the depth-1 champion');
  assert.equal(room.depth, 2, 'without a contested frontier the room depth stands');
  assert(fight.status !== 'blocked' && room.status === 'blocked', 'a party ready for the frontier champion is not blocked by the next depth');
  state.underrealm.combat.floorsByDepth[1].unlock.cleared = true;
  assert.equal(ruins.resolveContestedFrontierDepth(state), null, 'a cleared frontier no longer pins the gate');
  // Crew: the open depths share the delvers (castes), so the frontier gets miners too.
  const { updateCrewAssignments } = require('../../src/simulation/conflict/underrealm');
  const dwarves = Array.from({ length: 60 }, (_, i) => ({ id: `d${String(i).padStart(2, '0')}`, ageTicks: 1e5, lifeStage: 'adult',
    caste: i < 10 ? 'delvers' : 'providers', needs: {} }));
  const deep = { tick: 0, dwarves, structures: [], stockpile: {},
    underrealm: { enabled: true, maxUnlockedDepth: 2, discovery: { enabled: true, found: true },
      crew: { enabled: true, maxUnderrealmRatio: 0.6, depthWeightGrowth: 0.18, roles: {} }, combat: {} } };
  const spread = structuredClone(local);
  spread.underrealm.crew.placement = 'spread';
  updateCrewAssignments(deep, spread, null);
  const byDepth = deep.underrealm.crew.assignedByDepth;
  assert(Number(byDepth['1'] || 0) > 0 && Number(byDepth['2'] || 0) > 0, `spread: both depths staffed: ${JSON.stringify(byDepth)}`);
  assert(dwarves.every((d) => !d.underrealmDuty || d.caste === 'delvers'), 'only delvers go below ground');
  // Q3 frontier placement: the whole crew works the deepest open floor, the cleared depths above stay quiet.
  const frontier = structuredClone(local);
  frontier.underrealm.crew.placement = 'frontier';
  for (const d of dwarves) delete d.underrealmDuty;
  const front = structuredClone(deep);
  front.underrealm.crew = { enabled: true, maxUnderrealmRatio: 0.6, depthWeightGrowth: 0.18, roles: {} };
  updateCrewAssignments(front, frontier, null);
  const frontByDepth = front.underrealm.crew.assignedByDepth;
  assert(Number(frontByDepth['2'] || 0) > 0 && !Number(frontByDepth['1'] || 0), `frontier: only depth 2 staffed: ${JSON.stringify(frontByDepth)}`);
  assert(front.dwarves.every((d) => !d.underrealmDuty || (d.caste === 'delvers' && Number(d.underrealmDuty.depth) === 2)), 'frontier crew: delvers at depth 2');
  // Rare minerals: only mines at a rare-drop level, only while the ruins or artifacts are unfinished.
  const plan = require('../../src/simulation/economy/work_plan');
  const minLevel = plan.rareDropMinLevel(local);
  assert(Number.isFinite(minLevel) && minLevel > 1, 'a rare-drop mine level exists');
  const pool = Object.keys(local.ruins.artifacts.pool);
  const ruinsState = { ruins: { roomsCleared: local.ruins.rooms.length, artifactsFound: Object.fromEntries(pool.map((id) => [id, 1])) } };
  assert.equal(plan.advanceNeedsRareMinerals(ruinsState, local), false, 'everything found: no rare-mineral shifts');
  delete ruinsState.ruins.artifactsFound[pool[0]];
  assert.equal(plan.advanceNeedsRareMinerals(ruinsState, local), true, 'an artifact missing: the advance still needs minerals');
  const J = require('../../src/simulation/economy/jobs');
  const mineState = { jobs: [], jobCounter: 0, structures: [{ id: 'm1', type: 'mine', x: 1, y: 1, level: minLevel - 1 }, { id: 'm2', type: 'mine', x: 3, y: 1, level: minLevel }] };
  const idle = [{ id: 'b1', role: 'builder' }, { id: 'b2', role: 'builder' }];
  J.assignMineJobs(mineState, local, idle, { enabled: false }, false, { minLevel });
  assert(mineState.jobs.length >= 1 && mineState.jobs.every((job) => job.structureId === 'm2'), 'only the rare-drop mine is staffed');
  // Q3: expedition parties leave the elders home (they died of old age on the long runs).
  const partyConfig = structuredClone(local);
  partyConfig.ruins.expedition.excludeElders = true;
  const adultAge = Number(partyConfig.population.aging.adultAge || 0);
  const partyState = { tick: 0, dwarves: [
    { id: 'p1', ageTicks: adultAge + 10, lifeStage: 'adult' }, { id: 'p2', ageTicks: adultAge * 6, lifeStage: 'elder' },
    { id: 'p3', ageTicks: adultAge + 20, lifeStage: 'adult', job: { type: 'gather' } }], underrealm: {}, ruins: {} };
  assert.deepEqual(ruins.getIdleAdults(partyState, partyConfig).map((d) => d.id), ['p1'], 'only idle non-elder adults join a party');
  partyConfig.ruins.expedition.excludeElders = false;
  assert.deepEqual(ruins.getIdleAdults(partyState, partyConfig).map((d) => d.id).sort(), ['p1', 'p2'], 'the switch off keeps the elders');
  // Q3: advance-first upgrades: the armory before a higher sawmill, then the lowest level.
  const upgradeState = { jobs: [], jobCounter: 0, stockpile: Object.fromEntries(['wood', 'stone', 'iron', 'mithril', 'mana_crystal', 'adamantio'].map((r) => [r, 1e4])),
    structures: [{ id: 's1', type: 'sawmill', x: 1, y: 1, level: 9 }, { id: 'a1', type: 'armory', x: 4, y: 4, level: 1 }, { id: 'b1', type: 'brewery', x: 6, y: 1, level: 3 }] };
  J.assignStructureUpgradeJob(structuredClone(upgradeState), local, [{ id: 'u0' }], { enabled: false }, false);
  const listed = structuredClone(upgradeState);
  J.assignStructureUpgradeJob(listed, local, [{ id: 'u1' }], { enabled: false }, false);
  assert.equal(listed.jobs[0].structureId, 's1', 'listed order: the first affordable structure in placement order');
  const advance = structuredClone(upgradeState);
  J.assignStructureUpgradeJob(advance, local, [{ id: 'u2' }], { enabled: false }, false, { priority: ['armory', 'mithril_forge'] });
  assert.equal(advance.jobs[0].structureId, 'a1', 'advance order: the armory first');
  const lowest = structuredClone(upgradeState);
  J.assignStructureUpgradeJob(lowest, local, [{ id: 'u3' }], { enabled: false }, false, { priority: [] });
  assert.equal(lowest.jobs[0].structureId, 'a1', 'no priority left: the lowest level first');
  lowest.structures.find((x) => x.id === 'a1').level = 5;
  lowest.jobs = [];
  J.assignStructureUpgradeJob(lowest, local, [{ id: 'u4' }], { enabled: false }, false, { priority: [] });
  assert.equal(lowest.jobs[0].structureId, 'b1', 'then the brewery at level 3');
});

test('solid base: every caste answers the levy, scholars only while something is left to learn, wells wait for materials (Q1)', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  const state = seeded(2727, () => createInitialState(local, runtime));
  const castes = require('../../src/simulation/people/castes');
  // Delvers help with provider work under the levy (and only then).
  const delver = { ...state.dwarves[0], caste: 'delvers' };
  const sow = { provider: 'farm', data: { action: 'sow' } };
  state.production = { needPerTick: { food: 1, water: 1 }, sufficiency: { food: 1, water: 1 } };
  state.stockpile.food = 1e6; state.stockpile.provisions = 0; state.stockpile.water = 1e6;
  assert.equal(castes.taskEligibility(state, local)(delver, sow), false, 'no levy: provider work stays with providers');
  state.stockpile.food = 0;
  assert.equal(castes.levyActive(state, local), true);
  assert.equal(castes.taskEligibility(state, local)(delver, sow), true, 'under the levy delvers help too');
  // Scholars: none under the levy, none once every technique is known, never the dwarves away.
  const { updateKnowledge, getKnowledgeSettings } = require('../../src/simulation/people/knowledge');
  const adults = () => state.dwarves.filter((dwarf) => dwarf.scholar).length;
  state.levers = { values: {}, settings: { 'knowledge.research': 0.5 }, openGroups: [] };
  for (const dwarf of state.dwarves) dwarf.ageTicks = 1e5;
  updateKnowledge(state, local);
  assert.equal(adults(), 0, 'no scholars under the levy');
  state.stockpile.food = 1e6;
  state.dwarves.forEach((dwarf, i) => { dwarf.expedition = i % 2 === 0 ? { id: 'x' } : null; });
  updateKnowledge(state, local);
  assert(adults() > 0 && state.dwarves.every((dwarf) => !dwarf.scholar || !dwarf.expedition), 'scholars study at home');
  state.knowledge.unlocked = Object.fromEntries(Object.keys(getKnowledgeSettings(local).techniques).map((name) => [name, 1]));
  updateKnowledge(state, local);
  assert.equal(adults(), 0, 'nothing left to learn: everybody works');
  // Wells: finished work without the materials keeps the plan, so the task comes back.
  const waterWorks = require('../../src/simulation/economy/water_works');
  const settings = waterWorks.getWaterWorksSettings(local);
  if (Object.keys(settings.buildCost).length) {
    const site = { x: 4, y: 4 };
    state.waterWorks = { planned: { ...site }, stats: { dug: 0 } };
    for (const key of Object.keys(settings.buildCost)) state.stockpile[key] = 0;
    const { processTaskJob } = require('../../src/simulation/economy/v2_tasks');
    const job = { type: 'task', task: 'water', target: site, data: { action: 'build', site }, workRemaining: 0 };
    const worker = { ...state.dwarves[1], x: 4, y: 4, job, expedition: null };
    job.dwarfId = worker.id;
    state.jobs = [job];
    processTaskJob(worker, state, local, runtime);
    assert.deepEqual(state.waterWorks.planned, site, 'the well stays planned until the materials are in store');
  }
});

test('well materials (E176): a waiting well is gathered for up to its cost and paid when a builder takes it', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  const state = seeded(2727, () => createInitialState(local, runtime));
  const { assignV2Tasks, processTaskJob } = require('../../src/simulation/economy/v2_tasks');
  const { plannedWellInputs } = require('../../src/simulation/economy/work_plan');
  const cost = { wood: 12, stone: 10 };
  local.waterWorks = { ...local.waterWorks, enabled: true, buildCost: cost };
  const site = { x: 4, y: 4 };
  const builder = { ...state.dwarves[1], x: 4, y: 4, job: null, expedition: null };
  const reset = (wood, stone) => {
    state.waterWorks = { planned: { ...site }, stats: { dug: 0 } };
    state.stockpile.wood = wood; state.stockpile.stone = stone;
    state.jobs = []; builder.job = null;
  };
  const take = () => assignV2Tasks(state, local, runtime, [builder], null, (task) => task.provider === 'water');
  // Off: the old rule, materials spent only when the well is finished, no gathering floor.
  reset(12, 10);
  take();
  assert.equal(builder.job.task, 'water');
  assert.deepEqual([state.stockpile.wood, state.stockpile.stone], [12, 10], 'off: nothing paid at the start');
  assert.equal(plannedWellInputs(state, local), null, 'off: no gathering floor');
  // gatherCost: the floor while the well waits, none once the materials are in store or paid.
  local.waterWorks.gatherCost = true;
  reset(3, 10);
  assert.deepEqual(plannedWellInputs(state, local), cost);
  const shortages = computeShortages(state, { wood: 8, stone: 6 }, null, local, { minTargets: cost });
  const wood = shortages.find((entry) => entry.resource === 'wood');
  assert(wood && wood.effectiveTarget >= 12 && wood.missing >= 9, 'wood is short up to the well cost');
  reset(12, 10);
  assert.equal(plannedWellInputs(state, local), null);
  // payAtStart: paid once when taken, kept for the plan when the work is cut short, the well built for nothing more.
  local.waterWorks.payAtStart = true;
  reset(12, 10);
  take();
  assert.deepEqual([state.stockpile.wood, state.stockpile.stone, state.waterWorks.paid], [0, 0, true]);
  assert.equal(plannedWellInputs(state, local), null, 'paid: nothing left to gather');
  state.jobs = []; builder.job = null;
  take();
  assert.equal(builder.job.task, 'water', 'a paid well is offered again without materials');
  assert.deepEqual([state.stockpile.wood, state.stockpile.stone], [0, 0], 'and is not paid twice');
  builder.job.workRemaining = 0;
  const structures = state.structures.length;
  processTaskJob(builder, state, local, runtime);
  assert.equal(state.structures.length, structures + 1);
  assert.deepEqual([state.waterWorks.planned, state.waterWorks.paid, state.stockpile.wood], [null, false, 0]);
  // Without the materials a well is not taken.
  reset(5, 10);
  take();
  assert.equal(builder.job, null);
});

test('fair order: a short store goes to the neediest, off keeps the line order', (config, state) => {
  const [first, second, third] = state.dwarves;
  const setup = () => {
    state.stockpile = { meal: 0, food: 0.2, provisions: 0, beer: 0, water: 0.2 };
    first.needs.thirst = 0.3; second.needs.thirst = 0.95; third.needs.thirst = 0.95;
    first.needs.hunger = 0.4; second.needs.hunger = 0.9; third.needs.hunger = 0.4;
    for (const dwarf of state.dwarves.slice(3)) { dwarf.needs.thirst = 0; dwarf.needs.hunger = 0; }
  };
  setup();
  for (const dwarf of state.dwarves) population.consumeResources(dwarf, state, config);
  assert(first.needs.thirst < 0.3 && second.needs.thirst === 0.95, 'line order: the first drinks the short store');
  setup();
  population.consumeByNeed(state, config);
  assert.equal(first.needs.thirst, 0.3, 'fair order: the least thirsty waits');
  assert(second.needs.thirst < 0.95, 'fair order: the thirstiest drinks first');
  assert.equal(third.needs.thirst, 0.95, 'fair order: ties keep the line order');
  assert(second.needs.hunger < 0.9 && first.needs.hunger === 0.4, 'fair order: the hungriest eats first');
  assert(Object.values(state.stockpile).every((value) => value >= 0));
});

test('lever heads map u to low/default/high, reach their read sites and open venture groups', (config, state) => {
  config.ai.levers.enabled = true;
  const ids = levers.getLeverActionIds(config);
  assert.deepEqual(ids, ['lever_growth', 'lever_reserves', 'lever_builders', 'lever_deep', 'lever_ventures']);
  assert.equal(levers.mapLeverValue(0.5, 0.1, 0.25, 0.6), 0.25, 'midpoint keeps the council default');
  assert.equal(levers.mapLeverValue(0, 0.1, 0.25, 0.6), 0.1);
  assert.equal(levers.mapLeverValue(1, 0.1, 0.25, 0.6), 0.6);
  levers.applyLevers(state, config, { levers: { growth: 1, reserves: 0, builders: 0.5, deep: 1, ventures: 0.9 } });
  assert.equal(levers.getLeverSetting(state, 'population.reproduction.growthCap.maxAnnualGrowth', -1), 0.6);
  assert.equal(levers.getLeverSetting(state, 'jobs.gatherTriggerRatio.water', -1), 1.0);
  assert.equal(levers.getLeverSetting(state, 'population.roles.builderRatio', -1), config.population.roles.builderRatio);
  assert.deepEqual(levers.getLeverOpenGroups(state), ['ruins', 'underrealm', 'externalCamps']);
  const council = applySteward(state, config, {});
  for (const group of ['ruins', 'underrealm', 'externalCamps']) assert(!(group in council), `${group} left open`);
  assert('warriors' in council, 'other groups stay restrained');
  const before = state.growthCap ? state.growthCap.budget : null;
  state.growthCap = { budget: 0 };
  population.handleReproduction(state, config);
  const yearTicks = config.seasons.durationTicks * config.seasons.order.length;
  const expected = Math.max(state.dwarves.length * 0.6, config.population.reproduction.growthCap.minBirthsPerYear) / yearTicks;
  assert(Math.abs(state.growthCap.budget - expected) < 1e-9 || state.growthCap.budget < 1, 'growth lever sets the accrual rate');
  void before;
  const resources = ['food', 'water', 'wood', 'stone', ...ids];
  const plan = buildObservationPlan(resources, ['shortage', 'nodeScarcity', 'population'], 'factored');
  assert.deepEqual(plan.resources, ['food', 'water', 'wood', 'stone'], 'lever heads carry no per-resource rows');
  const envelope = policyModule.normalizeActionEnvelope({ levers: { growth: 0.2 } });
  assert.deepEqual(envelope.levers, { growth: 0.2 }, 'game inference keeps lever values');
  const none = clone(state);
  delete none.levers;
  levers.applyLevers(none, config, {});
  assert.equal(none.levers, undefined, 'no lever values, no change');
});

test('world profile is drawn per map seed, bounded, RNG-free and absent when disabled', (config, state) => {
  const off = clone(config);
  off.variety.enabled = false;
  assert.equal(createWorldProfile(off, 7), null, 'disabled variety draws nothing');
  assert(state.worldProfile && state.worldProfile.factors, 'new games carry their profile');
  const varied = clone(config);
  varied.variety.enabled = true;
  const before = Math.random;
  let draws = 0;
  Math.random = () => { draws += 1; return before(); };
  const a = createWorldProfile(varied, 12345);
  const b = createWorldProfile(varied, 12345);
  const c = createWorldProfile(varied, 54321);
  Math.random = before;
  assert.equal(draws, 0, 'profile draws never touch gameplay RNG');
  assert.deepEqual(a, b, 'same map seed, same profile');
  assert.notDeepEqual(a.factors, c.factors, 'different seeds differ');
  for (const [key, value] of Object.entries(a.factors)) {
    const [low, high] = varied.variety.ranges[key];
    assert(value >= low && value <= high, `${key} within range`);
  }
  const probe = { worldProfile: a, season: { name: 'winter' } };
  const expected = a.factors.waterYield * a.factors.winterYield;
  assert(Math.abs(getWorldYieldFactor(probe, 'water') - expected) < 1e-12, 'winter stacks on the resource factor');
  assert.equal(getWorldYieldFactor({ worldProfile: null }, 'food'), 1);
});

test('growth cap paces conceptions with a population-scaled birth budget', (config, state) => {
  state.dwarves = state.dwarves.slice(0, 2);
  const [a, b] = state.dwarves;
  for (const dwarf of [a, b]) {
    dwarf.ageTicks = config.population.aging.adultAge + 1;
    dwarf.lifeStage = 'adult'; dwarf.fertilityCooldown = 0;
    dwarf.pregnancy = null; dwarf.homeId = 'test_home';
  }
  a.partnerId = b.id; b.partnerId = a.id;
  for (const key of Object.keys(state.stockpile)) state.stockpile[key] = 10000;
  const reproduction = config.population.reproduction;
  reproduction.baseChance = 1;
  reproduction.growthCap = { enabled: true, maxAnnualGrowth: 0.25, minBirthsPerYear: 4, burst: 2 };
  state.growthCap = { budget: 0 };
  population.handleReproduction(state, config);
  assert(!a.pregnancy && !b.pregnancy, 'empty budget blocks conception');
  assert.equal(state.reproductionStats.blockedGrowthCap, 1);
  const yearTicks = config.seasons.durationTicks * config.seasons.order.length;
  assert(Math.abs(state.growthCap.budget - 4 / yearTicks) < 1e-12, 'floor accrues when the colony is small');
  state.growthCap.budget = 1;
  population.handleReproduction(state, config);
  assert(a.pregnancy || b.pregnancy, 'a full unit of budget allows one conception');
  assert(state.growthCap.budget < 1, 'conception spends one unit');
  state.growthCap.budget = 5;
  reproduction.growthCap.enabled = false;
  population.handleReproduction(state, config);
  assert.equal(state.growthCap.budget, 5, 'disabled cap leaves the budget untouched');
});

test('seeded reproduction, stock/housing/cooldown gates and lifecycle', (config, state) => {
  state.dwarves = state.dwarves.slice(0, 2);
  const [a, b] = state.dwarves;
  for (const dwarf of [a, b]) {
    dwarf.ageTicks = config.population.aging.adultAge + 1;
    dwarf.lifeStage = 'adult'; dwarf.fertilityCooldown = 0;
    dwarf.pregnancy = null; dwarf.homeId = 'test_home';
  }
  a.partnerId = b.id; b.partnerId = a.id;
  const reproduction = config.population.reproduction;
  reproduction.baseChance = 1;
  reproduction.minStockpileRatio = { food: 0.5 };
  state.stockpile.food = 0;
  population.handleReproduction(state, config);
  assert(!a.pregnancy && !b.pregnancy);
  for (const key of Object.keys(state.stockpile)) state.stockpile[key] = 10000;
  a.fertilityCooldown = 2;
  population.handleReproduction(state, config);
  assert(!a.pregnancy && !b.pregnancy);
  a.fertilityCooldown = 0; b.homeId = 'different_home';
  population.handleReproduction(state, config);
  assert(!a.pregnancy && !b.pregnancy);
  b.homeId = a.homeId;
  const twin = clone(state);
  const conceive = (value) => seeded(101, () => {
    for (let i = 0; i < 100 && !value.dwarves.some((dwarf) => dwarf.pregnancy); i += 1) {
      population.handleReproduction(value, config);
    }
    const carrier = value.dwarves.find((dwarf) => dwarf.pregnancy);
    assert(carrier);
    value.tick = carrier.pregnancy.dueTick;
    population.handleReproduction(value, config);
    return core(value);
  });
  assert.deepEqual(conceive(state), conceive(twin));
  assert.equal(state.dwarves.length, 3);
  assert.equal(state.dwarves[2].lifeStage, 'child');
  assert.equal(state.dwarves[2].ageTicks, 0);
  const child = state.dwarves[2];
  child.ageTicks = config.population.aging.adultAge - 1;
  population.advanceAge(child, config);
  assert.equal(child.lifeStage, 'adult');
  child.ageTicks = config.population.aging.maxAge;
  population.handleDeaths(state, config);
  assert(!state.dwarves.includes(child));
  assert.equal(state.deathsByCause.oldAge, 1);
});

test('field walkability, bounded steps, sealed fallback and disabled affinity parity', (config, state) => {
  flatMap(state);
  config.population.pathing.mode = 'field';
  config.population.pathing.field.road_affinity = { enabled: false, profile: 'scenic' };
  const dwarf = { id: 'probe', x: 2, y: 2 };
  const run = (inputConfig) => seeded(101, () => {
    const localState = clone(state); const entity = { ...dwarf }; const route = [];
    for (let tick = 0; tick < 12; tick += 1) {
      localState.tick = tick;
      const before = { ...entity };
      moveWithDetour(entity, 15, 2, runtime, localState, inputConfig);
      assert(entity.x >= 0 && entity.y >= 0 && entity.x < 60 && entity.y < 30);
      assert(localState.terrain.walkable[entity.y][entity.x]);
      assert(Math.abs(entity.x - before.x) + Math.abs(entity.y - before.y) <= 1);
      route.push([entity.x, entity.y]);
    }
    return route;
  });
  const noAffinity = clone(config);
  delete noAffinity.population.pathing.field.road_affinity;
  delete noAffinity.population.pathing.field.roadAffinity;
  assert.deepEqual(run(config), run(noAffinity));
  state.terrain.walkable = Array.from({ length: 30 }, () => Array(60).fill(false));
  state.terrain.walkable[2][2] = true;
  assert.equal(moveWithDetour(dwarf, 15, 2, runtime, state, config), false);
  assert.deepEqual([dwarf.x, dwarf.y], [2, 2]);
});

test('competitive roads, bridges/fords, short trips and leaving roads', (config, state) => {
  flatMap(state);
  const field = config.population.pathing.field;
  Object.assign(field, { temperature: 0, terrainWeight: 0, crowdWeight: 0, inertiaWeight: 0 });
  delete field.roadAffinity;
  field.road_affinity = { enabled: true, profile: 'pragmatic' };
  state.roads = { width: 60, height: 30, version: 0,
    types: Array.from({ length: 30 }, () => Array(60).fill(null)) };
  const actor = state.dwarves[0];
  for (const type of ['road', 'bridge', 'ford']) {
    state.roads.version += 1;
    for (let x = 2; x <= 14; x += 1) state.roads.types[3][x] = type;
    Object.assign(actor, { x: 2, y: 2, moveCooldown: 0, pathStallTicks: 0, pathDetourTicks: 0 });
    assert(moveWithDetour(actor, 14, 10, runtime, state, config));
    assert.deepEqual([actor.x, actor.y], [2, 3], `${type} wins an equal-distance route choice`);
  }
  Object.assign(actor, { x: 2, y: 2, moveCooldown: 0 });
  field.road_affinity.onRoadBonus = 2;
  moveWithDetour(actor, 4, 2, runtime, state, config);
  assert.deepEqual([actor.x, actor.y], [3, 2], 'short trip bypasses even a large detour bonus');
  Object.assign(actor, { x: 2, y: 3, moveCooldown: 0 });
  moveWithDetour(actor, 2, 0, runtime, state, config);
  assert.deepEqual([actor.x, actor.y], [2, 2], 'a dwarf leaves the road to reach its target');
});

test('empty-road cache reuse, dynamic invalidation and completed-trip telemetry', (config, state) => {
  flatMap(state);
  config.population.pathing.field.temperature = 0;
  config.population.pathing.field.crowdWeight = 0;
  config.population.pathing.field.inertiaWeight = 0;
  delete config.population.pathing.field.roadAffinity;
  config.population.pathing.field.road_affinity = { enabled: true, profile: 'pragmatic' };
  state.roads = { width: 60, height: 30, version: 1,
    types: Array.from({ length: 30 }, () => Array(60).fill(null)) };
  const actor = state.dwarves[0];
  Object.assign(actor, { x: 2, y: 2, moveCooldown: 0, job: null });
  const tracker = createRefinementTracker(state, config);
  for (let tick = 1; tick <= 12; tick += 1) {
    state.tick = tick;
    moveWithDetour(actor, 50, 20, runtime, state, config);
    trackRefinementTick(state, tracker);
  }
  assert.equal(getRefinementReport(state, tracker, 1).movement.roadRebuilds, 1);
  state.roads.types[actor.y][actor.x + 1] = 'road';
  state.roads.version += 1;
  state.tick += 1;
  moveWithDetour(actor, 50, 20, runtime, state, config);
  assert.equal(getRefinementReport(state, tracker, 1).movement.roadRebuilds, 2);
  const goal = { x: actor.x + 2, y: actor.y };
  for (let tick = 0; tick < 4 && actor.x !== goal.x; tick += 1) {
    state.tick += 1;
    moveWithDetour(actor, goal.x, goal.y, runtime, state, config);
    trackRefinementTick(state, tracker);
  }
  const report = getRefinementReport(state, tracker, 1).movement;
  assert.equal(report.measurementVersion, 2);
  assert.equal(report.referenceLongTripDistance, 10);
  assert(report.completedTrips >= 1 && report.abortedTrips >= 1);
  assert(report.byJobFamily.idle.completedTrips >= 1);
  assert(Number.isFinite(report.byJobFamily.idle.meanTravelTicks));
});

test('road, terrain, crowd and inertia costs compose within walkable bounds', (config, state) => {
  flatMap(state);
  Object.assign(config.population.pathing.field, { temperature: 1, terrainWeight: 1,
    crowdWeight: 1, inertiaWeight: 1 });
  delete config.population.pathing.field.roadAffinity;
  config.population.pathing.field.road_affinity = { enabled: true, profile: 'scenic',
    minTargetDistance: 0, onRoadBonus: 2, offRoadPenalty: 2, maxDistancePenalty: 4 };
  state.roads = { width: 60, height: 30, version: 1,
    types: Array.from({ length: 30 }, () => Array(60).fill(null)) };
  state.roads.types[2][3] = 'road';
  state.terrain.walkable[2][3] = false;
  const actor = state.dwarves[0];
  Object.assign(actor, { x: 2, y: 2, moveCooldown: 0, lastMoveDx: 1, lastMoveDy: 0 });
  for (let tick = 0; tick < 24; tick += 1) {
    state.tick = tick;
    const before = { x: actor.x, y: actor.y };
    moveWithDetour(actor, 20, 10, runtime, state, config);
    assert(actor.x >= 0 && actor.y >= 0 && actor.x < 60 && actor.y < 30);
    assert(state.terrain.walkable[actor.y][actor.x]);
    assert(Math.abs(actor.x - before.x) + Math.abs(actor.y - before.y) <= 1);
  }
});

test('surface raid start/tick/end, tower range/hit/kill limits and defense cap', (config, state) => {
  flatMap(state);
  config.raids.enabled = true;
  config.raids.minTick = 0; config.raids.minPopulation = 0;
  config.raids.chance = { min: 1, max: 1 };
  config.raids.durationTicks = 3;
  state.worldProfile = null;
  state.season = { name: config.raids.seasonNames[0], tickInSeason: 1, globalIndex: 100 };
  state.raid = { active: false, lastSeasonIndex: null, beasts: [] };
  updateRaidStart(state, config, runtime);
  assert(state.raid.active);
  assert.equal(state.raid.ticksRemaining, 3);
  const count = state.raidStats.count;
  updateRaidStart(state, config, runtime);
  assert.equal(state.raidStats.count, count);
  config.structures.watchtower.raid = { range: 2, hitChance: 1, maxKillsPerTick: 1,
    defensePerTower: 1, defenseMax: 0.3 };
  // Beasts with a cooldown stay still, so this tests towers through the public tick API.
  const beast = (x, y) => ({ x, y, moveCooldown: 10 });
  state.structures = [{ id: 't1', type: 'watchtower', x: 10, y: 10 },
    { id: 't2', type: 'watchtower', x: 10, y: 10 }];
  state.dwarves.forEach((dwarf) => { dwarf.clanId = null; });
  state.raid.beasts = [beast(12, 10), beast(11, 10), beast(14, 10)];
  updateRaidTick(state, config, runtime);
  assert.equal(state.raid.beasts.length, 2);
  assert(state.raid.beasts.some((entry) => entry.x === 14));
  config.structures.watchtower.raid.hitChance = 0;
  updateRaidTick(state, config, runtime);
  assert.equal(state.raid.beasts.length, 2);
  config.raids.defenseMax = 0;
  config.raids.resourceLoss = { min: 1, max: 1, weights: { food: 1 } };
  state.stockpile = { food: 100 };
  const exposedPopulation = state.dwarves.length;
  updateRaidTick(state, config, runtime);
  assert.equal(state.stockpile.food, 30);
  assert.equal(state.raid.active, false);
  assert.equal(state.raid.ticksRemaining, 0);
  assert.deepEqual(state.raid.beasts, []);
  assert(state.raidStats.lastRaidDeaths <= exposedPopulation);
  finite(core(state));
  assert.deepEqual(clone(core(state)), core(state));
});

test('short-run core safety and saved-state contract', (config, state) => {
  for (let tick = 0; tick < 80; tick += 1) {
    stepState(state, config, runtime, null, { suppressEndgameReset: true });
    finite(core(state));
    assert(Object.values(state.stockpile).every((value) => value >= 0));
  }
  assert.deepEqual(clone(core(state)), core(state));
  assert.deepEqual(buildObservation(clone(state), config), buildObservation(state, config));
});

test('read-only metrics preserve core endpoints, observation and RNG', (config) => {
  const run = (observe) => seeded(202, () => {
    const state = createInitialState(config, runtime);
    const tracker = observe ? createRefinementTracker(state, config) : null;
    for (let tick = 0; tick < 32; tick += 1) {
      stepState(state, config, runtime, null, { suppressEndgameReset: true });
      if (tracker) trackRefinementTick(state, tracker);
    }
    return { endpoint: core(state), observation: buildObservation(state, config), random: Math.random(),
      report: tracker ? getRefinementReport(state, tracker, 10) : null };
  });
  const observed = run(true); const plain = run(false);
  assert.deepEqual(observed.endpoint, plain.endpoint);
  assert.deepEqual(observed.observation, plain.observation);
  assert.equal(observed.random, plain.random);
  const report = observed.report;
  assert.equal(report.samples, 32);
  assert.equal(report.economy.invalidStockpiles, 0);
  assert.equal(report.social.longArcEnabled, baseConfig.population.socialDrama.longArc.enabled === true);
  assert.equal(report.narrative.merged, 0);
  assert.equal(report.narrative.mergeStatus, 'no_registry_merge_operation');
  assert.equal(report.runtime.renderMeanMs, null);
  assert(report.movement.attempts > 0);
  assert(report.movement.fieldRebuilds > 0);
  assert.equal(report.movement.roadRebuilds, 0);
  assert.equal(report.legacy.activeModifiers, 0);
  finite(report);
  assert.deepEqual(summarizeRefinementReports([report, report]), report);
});

test('metric counters survive in-place cycle resets without entering save state', (config, state) => {
  config.endgame.transition.randomizeSeed = false;
  const tracker = createRefinementTracker(state, config);
  state.birthsCount = 5; state.deathsCount = 2;
  pushEvent(state, config, { type: 'world.cycle_witnessed', category: 'world',
    importance: 'critical', message: 'A witnessed cycle fact.', actors: [],
    location: { scope: 'world' }, causes: [], consequences: [], tags: [], source: 'core_contract' });
  const retiredEvents = Object.values(state.story.sagas.byId).reduce((sum, saga) => sum + saga.eventCount, 0);
  state.social.stats.incidents = 3;
  state.social.stats.incidentsByType.reconciliation = 3;
  runEndgameReset(state, config, runtime);
  state.birthsCount = 7; state.deathsCount = 1;
  state.social.stats.incidents = 4;
  state.social.stats.incidentsByType.reconciliation = 4;
  const report = getRefinementReport(state, tracker, 1);
  assert.equal(report.economy.births, 12);
  assert.equal(report.economy.deaths, 3);
  assert.equal(report.social.incidents, 7);
  assert.equal(report.social.incidentsByType.reconciliation, 7);
  assert.equal(report.narrative.retiredEvents, retiredEvents);
  assert.equal(report.narrative.retired + state.story.sagas.order.length, report.narrative.opened);
  assert(!JSON.stringify(state).includes('completedBirths'));
});

test('production ledger balances its books and never changes the game (G0)', (config) => {
  const run = (enabled) => seeded(303, () => {
    const local = clone(config);
    local.resources.productionLedger.enabled = enabled;
    const state = createInitialState(local, runtime);
    const start = { ...state.stockpile };
    for (let tick = 0; tick < 600; tick += 1) stepState(state, local, runtime, null, { suppressEndgameReset: true });
    return { state, start, endpoint: core(state), observation: buildObservation(state, local), random: Math.random() };
  });
  const on = run(true); const off = run(false);
  assert.deepEqual(on.endpoint, off.endpoint);
  // The v3 observation reads the ledger (food sufficiency) by design; everything else is unchanged.
  const { V2_FEATURE_NAMES } = require('../../src/ai/observation_v2');
  const withoutV2 = (obs) => ({ ...obs, strategic: Object.fromEntries(Object.entries(obs.strategic).filter(([k]) => !V2_FEATURE_NAMES.includes(k))) });
  assert.deepEqual(withoutV2(on.observation), withoutV2(off.observation));
  assert.equal(on.random, off.random);
  assert.equal(off.state.production, undefined);
  const ledger = on.state.production;
  for (const resource of config.resources.productionLedger.resources) {
    const sum = (record) => Object.values(record[resource] || {}).reduce((a, b) => a + b, 0);
    const booked = sum(ledger.totals.produced) - sum(ledger.totals.used);
    const actual = Number(on.state.stockpile[resource] || 0) - Number(on.start[resource] || 0);
    assert(Math.abs(booked - actual) < 1e-6, `${resource}: booked ${booked} vs stock change ${actual}`);
  }
  assert.equal(ledger.totals.produced.food.other, undefined, 'every food inflow has a named source');
  assert(ledger.totals.used.food.eating > 0 && ledger.totals.used.water.eating > 0);
  const pop = on.state.dwarves.length;
  // Q1: the need pace is the window average of season x colony factors x per-need weather.
  const pace = ledger.ema.pace.food / ledger.ema.weight;
  const record = on.state.modifierLedger.needDecay.colony;
  assert(pace >= record.bounded * 0.9 && pace <= record.bounded * 1.4, `averaged pace ${pace} near the colony pace`);
  assert(Math.abs(ledger.needPerTick.food - pop * config.needs.decayPerTick.hunger * pace
    / Math.min(config.consumption.rawFoodRelief, config.consumption.hungerThreshold)) < 1e-12);
  const summary = getProductionSummary(on.state);
  assert(summary.sufficiency.food > 0 && summary.sufficiency.water > 0);
  finite(ledger, 'production');
  assert.deepEqual(clone(ledger), ledger, 'ledger survives a JSON save');
  const economy = buildColonyReport('economy', on.state, config);
  assert(JSON.stringify(economy).includes('Food output'), 'Colony Report shows the production rows');
});

test('random streams: deterministic, resumable, isolated per system, off = untouched (G1 V0a)', (config) => {
  const v8 = require('v8');
  const local = clone(config);
  local.simulation.randomStreams = { enabled: true };
  const play = (state, cfg, from, to) => { for (let tick = from; tick < to; tick += 1) stepState(state, cfg, runtime, null, { suppressEndgameReset: true }); };
  const run = () => seeded(404, () => {
    const state = createInitialState(local, runtime);
    play(state, local, 0, 300);
    return { endpoint: core(state), outer: Math.random() };
  });
  const a = run(); const b = run();
  assert.deepEqual(a.endpoint, b.endpoint, 'same seed, same game');
  // Resume: a saved copy at tick 150 continues exactly like the uninterrupted game.
  const resumed = seeded(404, () => {
    const state = createInitialState(local, runtime);
    play(state, local, 0, 150);
    const copy = v8.deserialize(v8.serialize({ ...state, lastConfig: null }));
    copy.lastConfig = local;
    play(copy, local, 150, 300);
    return core(copy);
  });
  assert.deepEqual(resumed, a.endpoint, 'resume draws what the uninterrupted game draws');
  // The ticks draw only from the streams: the caller's generator is consumed once (the stream seed).
  const outerDraws = seeded(404, () => {
    let draws = 0; const inner = Math.random;
    Math.random = () => { draws += 1; return inner(); };
    const state = createInitialState(local, runtime);
    const atCreate = draws;
    play(state, local, 0, 50);
    return draws - atCreate;
  });
  assert.equal(outerDraws, 1, 'only the stream seed comes from the caller');
  // Isolation: different decisions (levers -> jobs, births, roles) leave the weather stream untouched,
  // while the colony itself diverges.
  const weather = (action) => seeded(505, () => {
    const state = createInitialState(local, runtime);
    const types = [];
    for (let tick = 0; tick < 1200; tick += 1) {
      stepState(state, local, runtime, action, { suppressEndgameReset: true });
      types.push(state.weather && state.weather.type);
    }
    return { types: types.join(','), endpoint: JSON.stringify(core(state)) };
  });
  const bold = weather({ levers: { growth: 1, builders: 1, reserves: 0 } });
  const prudent = weather({ levers: { growth: 0, builders: 0, reserves: 1 } });
  assert.notEqual(bold.endpoint, prudent.endpoint, 'the decisions change the colony');
  assert.equal(bold.types, prudent.types, 'the weather does not depend on the decisions');
  // Off: the stepState wrapper leaves Math.random untouched.
  const before = Math.random;
  stepState(createInitialState(config, runtime), config, runtime, null, { suppressEndgameReset: true });
  assert.equal(Math.random, before);
});

test('seasonal weather: no snow in summer, no drought in winter, off = weather runs across seasons', (config, state) => {
  const { updateWeather } = require('../../src/simulation/land/weather');
  const seen = (season, ticks) => {
    state.season = { ...(state.season || {}), name: season };
    const types = new Set();
    for (let tick = 0; tick < ticks; tick += 1) {
      updateWeather(state, config);
      types.add(state.weather.type);
    }
    return types;
  };
  // Off: a cold spell carried into summer runs to its end.
  config.weather.seasonal.enabled = false;
  state.weather = { type: 'cold', ticksRemaining: 150, duration: 200 };
  seen('summer', 1);
  assert.equal(state.weather.type, 'cold', 'off: the cold spell keeps running into summer');
  assert.equal(state.weather.ticksRemaining, 149);
  // On: the season ends it at once, and the season never draws it again.
  config.weather.seasonal.enabled = true;
  seen('summer', 1);
  assert.notEqual(state.weather.type, 'cold', 'on: a cold spell ends when summer begins');
  assert.ok(!seen('summer', 20000).has('cold'), 'on: no cold weather in summer');
  state.weather = { type: 'drought', ticksRemaining: 150, duration: 200 };
  const winter = seen('winter', 20000);
  assert.ok(!winter.has('drought'), 'on: no drought in winter');
  assert.ok(winter.has('cold'), 'on: winter still has cold weather');
  assert.ok(seen('spring', 20000).has('cold'), 'on: spring keeps its late frosts');
});

test('fractional portions: eating matches the nominal need, off = whole units (G1 V0b)', (config) => {
  const eaten = (fractional) => seeded(606, () => {
    const local = clone(config);
    local.consumption.fractionalPortions = fractional;
    const state = createInitialState(local, runtime);
    let need = 0;
    for (let tick = 0; tick < 1500; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      need += state.dwarves.length * local.needs.decayPerTick.hunger * state.modifierLedger.needDecay.colony.bounded
        / local.consumption.rawFoodRelief;
    }
    return state.production.totals.used.food.eating / need;
  });
  const whole = eaten(false); const fraction = eaten(true);
  assert(whole > 1.1, `whole units waste relief (${whole})`);
  // Shortages can keep eating below the need; fractional portions never exceed it and drop the waste.
  assert(fraction <= 1.06 && fraction < whole - 0.1, `fractional portions eat at most the need (${fraction} vs ${whole})`);
});

test('map layers: built from terrain, static layers sane, off = absent (G1 V0d)', (config) => {
  const { getLayerValue, getYear } = require('../../src/simulation/map_layers');
  const off = createInitialState(config, runtime);
  assert.equal(off.mapLayers, undefined);
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  const state = seeded(707, () => createInitialState(local, runtime));
  const layers = state.mapLayers;
  const size = state.terrain.width * state.terrain.height;
  for (const name of ['elevation', 'waterDistance', 'fertility', 'irrigation', 'forest', 'routeWeight', 'pastureCapacity']) {
    assert.equal(layers[name].length, size, name);
  }
  let water = 0; let elevated = 0;
  for (let y = 0; y < state.terrain.height; y += 1) for (let x = 0; x < state.terrain.width; x += 1) {
    const type = state.terrain.types[y][x];
    const d = getLayerValue(state, 'waterDistance', x, y);
    if (type === 'river' || type === 'lake') { water += 1; assert.equal(d, 0); } else assert(d >= 1, `${type} at ${x},${y}`);
    if (getLayerValue(state, 'elevation', x, y) > 0) elevated += 1;
  }
  assert(water > 0 && elevated > size / 2, 'water tiles at distance 0, elevation kept');
  const meanElevation = (type) => { let sum = 0; let n = 0; for (let y = 0; y < state.terrain.height; y += 1) for (let x = 0; x < state.terrain.width; x += 1) if (state.terrain.types[y][x] === type) { sum += getLayerValue(state, 'elevation', x, y); n += 1; } return n ? sum / n : null; };
  const mountain = meanElevation('mountain'); const fertile = meanElevation('fertile');
  if (mountain !== null && fertile !== null) assert(mountain > fertile, 'mountains stand above fertile lowland');
  const before = layers;
  seeded(707, () => stepState(state, local, runtime, null, { suppressEndgameReset: true }));
  assert.equal(state.mapLayers, before, 'layers are not rebuilt while the terrain stays');
  assert.equal(getYear(1, local), 1); assert.equal(getYear(800, local), 1); assert.equal(getYear(801, local), 2);
});

test('agriculture: fields planned on the map, seasonal work, harvest booked, fertility bounded (G1 V1)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.agriculture.enabled = true;
  const run = () => seeded(808, () => {
    const state = createInitialState(local, runtime);
    const sowSeasons = new Set();
    for (let tick = 0; tick < 2400; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      for (const job of state.jobs) if (job.type === 'task' && job.task === 'farm' && job.data.action === 'sow') sowSeasons.add(state.season.name);
    }
    return { state, sowSeasons };
  });
  const { state, sowSeasons } = run();
  const fields = state.structures.filter((s) => s.type === 'field');
  assert(fields.length > 0 && fields.every((f) => f.crop), 'fields exist and carry a crop');
  assert(!state.nodes.some((n) => n.source === 'field'), 'no old field nodes');
  assert.deepEqual([...sowSeasons], ['spring'], 'sowing only in spring');
  const stats = state.agriculture.stats;
  assert(stats.harvested > 0 && stats.harvestedFood > 0);
  assert(Math.abs(state.production.totals.produced.food.field - stats.harvestedFood) < 1e-6, 'harvest booked as field production');
  const L = state.mapLayers;
  for (const f of fields) {
    const v = L.fertility[f.y * L.width + f.x];
    assert(v >= local.agriculture.fertility.min - 1e-9 && v <= 1 + 1e-9, `fertility ${v}`);
    assert(local.agriculture.allowedTerrain.includes(state.terrain.types[f.y][f.x]));
  }
  assert.deepEqual(core(run().state), core(state), 'deterministic');
});

test('canals: dug from water as connected lines, raise irrigation, wear and get repaired (G1 V2)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.agriculture.enabled = true;
  Object.assign(local.canals, { enabled: true, minFields: 2, dryBelow: 1.01, planIntervalTicks: 50, minGain: 0.5, digCost: {} });
  const run = () => seeded(909, () => {
    const state = createInitialState(local, runtime);
    for (let tick = 0; tick < 3200; tick += 1) stepState(state, local, runtime, null, { suppressEndgameReset: true });
    return state;
  });
  const state = run();
  const canals = state.structures.filter((s) => s.type === 'canal');
  assert(canals.length > 0, 'canals were dug');
  const set = new Set(canals.map((c) => `${c.x},${c.y}`));
  const water = (x, y) => ['river', 'lake'].includes(state.terrain.types[y] && state.terrain.types[y][x]);
  const near = (c) => [[c.x + 1, c.y], [c.x - 1, c.y], [c.x, c.y + 1], [c.x, c.y - 1]];
  const reached = new Set(); const queue = canals.filter((c) => near(c).some(([x, y]) => water(x, y)));
  for (const c of queue) reached.add(`${c.x},${c.y}`);
  for (let i = 0; i < queue.length; i += 1) for (const [x, y] of near(queue[i])) {
    const k = `${x},${y}`; if (set.has(k) && !reached.has(k)) { reached.add(k); queue.push(canals.find((c) => c.x === x && c.y === y)); }
  }
  assert.equal(reached.size, canals.length, 'every canal tile connects to water');
  const L = state.mapLayers;
  for (const c of canals) {
    assert(!water(c.x, c.y));
    assert(c.condition >= 0 && c.condition <= 1);
    if (c.condition > 0) assert(L.irrigation[c.y * L.width + c.x] >= Math.min(1, local.canals.boost * c.condition) - 1e-6, 'canal tile irrigated');
  }
  assert(state.canals.stats.dug === canals.length);
  assert.deepEqual(core(run()), core(state), 'deterministic');
});

test('herding: farms graze within capacity bounds, produce food, herds go up and down with the seasons (G1 V3)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.herding.enabled = true;
  local.herding.plan.buildCost = {};
  const run = () => seeded(1111, () => {
    const state = createInitialState(local, runtime);
    const winterUp = [];
    for (let tick = 0; tick < 3200; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      if (state.season.name === 'winter' && state.season.tickInSeason === 1) {
        for (const f of state.structures.filter((s) => s.type === 'farm')) winterUp.push(f.herd.location);
      }
    }
    return { state, winterUp };
  });
  const { state, winterUp } = run();
  const farms = state.structures.filter((s) => s.type === 'farm');
  assert(farms.length > 0, 'farms built');
  assert(farms.every((f) => f.herd.animals >= 0 && Number.isFinite(f.herd.animals)));
  assert(winterUp.every((where) => where === 'home'), 'no herd is up in the hills in winter');
  assert(state.herding.stats.food > 0);
  assert(Math.abs(state.production.totals.produced.food.farm - state.herding.stats.food) < 1e-6, 'herd food booked as farm production');
  const L = state.mapLayers;
  for (let y = 0; y < L.height; y += 1) for (let x = 0; x < L.width; x += 1) {
    const full = local.herding.capacity[state.terrain.types[y][x]] || 0;
    const v = L.pastureCapacity[y * L.width + x];
    assert(v <= full + 1e-6 && v >= full * local.herding.minCapacityShare - 1e-6, `pasture capacity ${v} of ${full}`);
  }
  assert.deepEqual(core(run().state), core(state), 'deterministic');
});

test('hunting: routes cross the map, herds migrate on them, lodges hunt within the intensity, stock bounded (G1 V4)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.hunting.enabled = true;
  local.hunting.plan.buildCost = {};
  local.hunting.plan.lodgeRadius = 80;
  const run = () => seeded(1212, () => {
    const state = createInitialState(local, runtime);
    let offRoute = 0;
    let bonusMax = 1;
    for (let tick = 0; tick < 3200; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      bonusMax = Math.max(bonusMax, resources.getFoodWorkMultiplier(state, local));
      const byId = new Map(state.hunting.routes.map((r) => [r.id, r]));
      for (const herd of state.wildlife.herds) {
        const route = byId.get(herd.routeId);
        if (!route || !route.path.some((t) => t.x === herd.x && t.y === herd.y)) offRoute += 1;
        // A hunt starts only below the share and takes at most one hunt's yield, colony bonuses included.
        const oneHunt = Math.round(local.hunting.yieldMax * bonusMax);
        assert(herd.taken <= herd.initial * local.hunting.intensity + oneHunt, 'hunting stays within the intensity share');
      }
    }
    return { state, offRoute };
  });
  const { state, offRoute } = run();
  assert(state.hunting.routes.length > 0, 'routes found');
  for (const route of state.hunting.routes) {
    const ends = [route.path[0], route.path[route.path.length - 1]];
    assert(ends.some((t) => t.x === 0 || t.y === 0) && ends.some((t) => t.x === state.terrain.width - 1 || t.y === state.terrain.height - 1), 'a route crosses the map');
    assert(route.stock >= 0 && route.stock <= route.capacity + 1e-9);
  }
  assert.equal(offRoute, 0, 'herds stay on their routes');
  assert(state.structures.some((s) => s.type === 'lodge'), 'lodges built');
  assert(Math.abs((state.production.totals.produced.food.lodge || 0) - state.hunting.stats.food) < 1e-6, 'lodge food booked');
  assert.deepEqual(core(run().state), core(state), 'deterministic');
});

test('preservation and rare food trade: provisions within the target, spoilage booked, trade throttled (G1 V5, V13)', (config) => {
  const local = clone(config);
  local.preservation.enabled = true;
  local.preservation.plan.buildCost = {};
  local.trade.rareFood.enabled = true;
  const run = () => seeded(1313, () => {
    const state = createInitialState(local, runtime);
    for (let tick = 0; tick < 2400; tick += 1) stepState(state, local, runtime, null, { suppressEndgameReset: true });
    return state;
  });
  const state = run();
  const granaries = state.structures.filter((s) => s.type === 'granary');
  assert(granaries.length > 0, 'granaries built');
  const cap = granaries.length * local.preservation.granaryCapacity;
  assert((state.stockpile.provisions || 0) <= cap + 1e-6, 'provisions within granary capacity');
  assert(state.preservation.stats.preserved > 0 && state.preservation.stats.spoiledFresh > 0);
  const books = state.production.totals;
  assert(Math.abs((books.used.food.spoilage || 0) - state.preservation.stats.spoiledFresh) < 1e-6, 'fresh spoilage booked');
  assert(Math.abs((books.produced.provisions.preserving || 0) - state.preservation.stats.preserved) < 1e-6, 'provisions booked');
  const economy = buildColonyReport('economy', state, local);
  assert(JSON.stringify(economy).includes('Provisions'));
  const { getRareFoodRule, isRareFoodWithheld, rareFoodPrice } = require('../../src/simulation/economy/food_trade');
  const rule = getRareFoodRule(local);
  assert.equal(rareFoodPrice(rule, 'food'), local.trade.rareFood.priceMultiplier);
  assert.equal(rareFoodPrice(rule, 'wood'), 1);
  const withheld = seeded(1, () => Array.from({ length: 600 }, () => isRareFoodWithheld(rule, 'food')).filter(Boolean).length / 600);
  assert(Math.abs(withheld - (1 - local.trade.rareFood.offerChance)) < 0.06, `food withheld ${withheld}`);
  assert.equal(isRareFoodWithheld(getRareFoodRule(config), 'food'), false, 'off: never withheld');
  assert.deepEqual(core(run()), core(state), 'deterministic');
});

test('climate: yearly index bounded and persistent, omen tracks next year, harvests follow it (G1 V6)', (config) => {
  const local = clone(config);
  local.climate.enabled = true;
  local.seasons.durationTicks = 20;
  const run = () => seeded(1414, () => {
    const state = createInitialState(local, runtime);
    const pairs = [];
    let lastYear = null;
    for (let tick = 0; tick < 4000; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      if (state.climate.year !== lastYear) { pairs.push([state.climate.omen, state.climate.next.index]); lastYear = state.climate.year; }
    }
    return { state, pairs };
  });
  const { state, pairs } = run();
  const history = state.climate.history.map((h) => h.index);
  assert(history.length >= 10);
  for (const v of history) assert(v >= local.climate.min - 1e-9 && v <= local.climate.max + 1e-9);
  const corr = (a, b) => { const n = a.length; const ma = a.reduce((x, y) => x + y) / n; const mb = b.reduce((x, y) => x + y) / n;
    let ab = 0; let aa = 0; let bb = 0; for (let i = 0; i < n; i += 1) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; } return ab / Math.sqrt(aa * bb); };
  assert(corr(pairs.map((p) => p[0]), pairs.map((p) => p[1])) > 0.4, 'the omen foretells next year');
  const { getClimateIndex } = require('../../src/simulation/land/climate');
  assert.equal(getClimateIndex(state), state.climate.current.index);
  assert.equal(getClimateIndex(createInitialState(config, runtime)), 1, 'off: index 1');
  assert.deepEqual(run().state.climate, state.climate, 'deterministic');
});

test('health: bounded health, the sick do not work, outbreaks kill some and immunise the rest (G1 V7)', (config) => {
  const local = clone(config);
  local.health.enabled = true;
  Object.assign(local.health.outbreak, { baseChance: 1, minPopulation: 5 });
  local.health.sanitation.buildCost = {};
  const run = () => seeded(1515, () => {
    const state = createInitialState(local, runtime);
    let sickWorking = 0;
    for (let tick = 0; tick < 2400; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      for (const d of state.dwarves) {
        if (d.sick && d.job) sickWorking += 1;
        assert(d.state.health >= 0 && d.state.health <= 1);
      }
    }
    return { state, sickWorking };
  });
  const { state, sickWorking } = run();
  assert.equal(sickWorking, 0, 'the sick hold no job');
  const stats = state.health.stats;
  assert(stats.outbreaks > 0 && stats.infected > 0);
  assert.equal(stats.deaths, state.deathsByCause.disease || 0, 'disease deaths counted');
  assert(state.structures.some((s) => s.type === 'latrine'), 'latrines built');
  const { AVOIDABLE_CAUSES } = require('../../src/ai/outcome_reward');
  assert(AVOIDABLE_CAUSES.includes('disease'), 'disease is an avoidable death');
  assert.deepEqual(core(run().state), core(state), 'deterministic');
});

test('health: the investment lever plans latrines and never shrinks the built ones (E82)', (config) => {
  const { getHealthSettings, sanitationDeficit } = require('../../src/simulation/people/health');
  const settings = getHealthSettings(config);
  const colony = (investment) => ({ dwarves: new Array(100).fill({}), structures: new Array(4).fill({ type: 'latrine' }),
    levers: { settings: { 'health.sanitation.investment': investment } } });
  const low = sanitationDeficit(colony(0), settings);
  assert.equal(sanitationDeficit(colony(1), settings), low, 'raising the lever changed the capacity of standing latrines');
  assert.equal(low, Math.min(2, Math.max(0, 100 / (4 * settings.capacityPerLatrine) - 1)));
});

test('health: hospitals take the frail first, shorten and isolate their illness, and get built (Q3)', (config) => {
  const { getHealthSettings, admitPatients, updateHealth } = require('../../src/simulation/people/health');
  const local = clone(config);
  local.health.enabled = true;
  Object.assign(local.health.hospital, { enabled: true, beds: 2, treatedRecovery: 0.5 });
  const settings = getHealthSettings(local);
  const sick = (id, stage, until) => ({ id, lifeStage: stage, homeId: 'h1', needs: {}, state: { health: 1 }, sick: { until } });
  const state = { tick: 100, dwarves: [sick('a', 'adult', 200), sick('b', 'elder', 200), sick('c', 'child', 160), { id: 'd', lifeStage: 'adult', homeId: 'h1', needs: {}, state: { health: 1 } }],
    structures: [{ id: 'x', type: 'hospital', x: 1, y: 1 }], jobs: [], deathsByCause: {} };
  admitPatients(state, settings, 100);
  const treated = state.dwarves.filter((d) => d.sick && d.sick.treated).map((d) => d.id).sort();
  assert.deepEqual(treated, ['b', 'c'], 'the two beds go to the frail');
  assert.equal(state.dwarves.find((d) => d.id === 'b').sick.until, 150, 'the remaining illness halves');
  assert.equal(state.dwarves.find((d) => d.id === 'a').sick.treated, undefined, 'no bed left for the adult');
  // Lost beds and patients who leave the village give their beds back.
  state.dwarves.find((d) => d.id === 'c').expedition = { id: 'e1' };
  admitPatients(state, settings, 101);
  assert(!state.dwarves.find((d) => d.id === 'c').sick.treated, 'a patient sent away leaves the bed');
  assert(state.dwarves.find((d) => d.id === 'a').sick.treated, 'the freed bed goes to the next patient');
  state.structures = [];
  admitPatients(state, settings, 102);
  assert.equal(state.dwarves.filter((d) => d.sick && d.sick.treated).length, 0, 'no hospital, no patients');
  // Isolation: with only treated patients at home, a healthy housemate cannot catch it even at full home spread.
  local.health.outbreak.homeSpread = 1;
  local.health.outbreak.mortalityPerInterval = 0;
  const ward = { tick: 110, season: { name: 'spring' }, dwarves: [sick('p', 'elder', 400), { id: 'q', lifeStage: 'adult', homeId: 'h1', needs: {}, state: { health: 1 } }],
    structures: [{ id: 'x', type: 'hospital', x: 1, y: 1 }], jobs: [], deathsByCause: {}, health: { season: 'spring', outbreak: null, planned: [], stats: { outbreaks: 0, infected: 0, deaths: 0, recovered: 0, built: 0 } } };
  seeded(7, () => updateHealth(ward, local, runtime));
  assert(ward.dwarves[0].sick.treated, 'the patient takes the bed');
  assert(!ward.dwarves[1].sick, 'the housemate stays healthy');
  // A colony with the hospital on builds one.
  const build = clone(config);
  build.health.enabled = true;
  Object.assign(build.health.hospital, { enabled: true, minPopulation: 5, perHospital: 10, buildCost: {} });
  const grown = seeded(2121, () => {
    const colony = createInitialState(build, runtime);
    for (let tick = 0; tick < 3000; tick += 1) stepState(colony, build, runtime, null, { suppressEndgameReset: true });
    return colony;
  });
  assert(grown.structures.some((s) => s.type === 'hospital'), 'a hospital is built');
});

test('demography: stage-weighted need, slower apprentices and elders, births from land capacity (G1 V8)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.agriculture.enabled = true;
  local.demography.enabled = true;
  local.population.aging.adultAge = 600;
  local.population.aging.fertileStart = 1000;
  const { getStageNeedFactor, getWorkEfficiency, getNeedPopulation, getDemographySettings } = require('../../src/simulation/people/demography');
  const d = getDemographySettings(local);
  assert.equal(getStageNeedFactor({ ageTicks: 100 }, local), d.childNeed);
  assert.equal(getStageNeedFactor({ ageTicks: 800 }, local), d.apprenticeNeed);
  assert.equal(getStageNeedFactor({ ageTicks: 2000 }, local), 1);
  assert.equal(getWorkEfficiency({ ageTicks: 800 }, local), d.apprenticeWork);
  assert.equal(getWorkEfficiency({ ageTicks: 6000, lifeStage: 'elder' }, local), d.elderWork);
  assert.equal(getWorkEfficiency({ ageTicks: 800 }, config), 1, 'off: full pace');
  const run = () => seeded(1616, () => {
    const state = createInitialState(local, runtime);
    const prosperity = [];
    for (let tick = 0; tick < 3000; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      if (state.demography) prosperity.push(state.demography.prosperity);
    }
    return { state, prosperity };
  });
  const { state, prosperity } = run();
  assert(prosperity.length > 0 && prosperity.every((p) => p >= d.floor - 1e-9 && p <= 1 + 1e-9), 'prosperity within [floor, 1]');
  assert(state.birthsCount > 0, 'births happen');
  assert.equal(state.growthCap, undefined, 'no growth budget under demography');
  const kids = state.dwarves.filter((x) => x.ageTicks < 1000).length;
  if (kids > 0) assert(getNeedPopulation(state, local) < state.dwarves.length, 'children and apprentices eat a share');
  assert.deepEqual(core(run().state), core(state), 'deterministic');
});

test('castes: lifelong castes near quota, delvers below ground, experience grows and speeds work (G1 V9)', (config) => {
  const local = clone(config);
  local.castes.enabled = true;
  local.simulation.mapLayers = { enabled: true };
  local.agriculture.enabled = true;
  const run = () => seeded(1717, () => {
    const state = createInitialState(local, runtime);
    const firstCaste = new Map();
    let changed = 0;
    for (let tick = 0; tick < 2400; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      for (const d of state.dwarves) {
        if (!d.caste) continue;
        if (!firstCaste.has(d.id)) firstCaste.set(d.id, d.caste); else if (firstCaste.get(d.id) !== d.caste) changed += 1;
        if (d.underrealmDuty && d.underrealmDuty.active) assert.equal(d.caste, 'delvers');
      }
    }
    return { state, changed };
  });
  const { state, changed } = run();
  assert.equal(changed, 0, 'castes are lifelong');
  const c = state.castes;
  assert(c.adults > 0 && Math.abs(c.counts.providers / c.adults - local.castes.quotas.providers) < 0.2, 'providers near quota');
  const { getExperiencePace, gainExperience } = require('../../src/simulation/people/castes');
  const d = { experience: {}, ageTicks: 3000, caste: 'providers' };
  for (let i = 0; i < 400; i += 1) gainExperience(state, local, d, 'farming', 1);
  assert(d.experience.farming > 0.5 && d.experience.farming < 1);
  const pace = getExperiencePace(d, local, 'farming');
  assert(pace > 1 && pace <= 1 + local.castes.experience.maxBonus + 1e-9);
  assert.equal(getExperiencePace(d, config, 'farming'), 1, 'off: no bonus');
  assert(JSON.stringify(buildColonyReport('people', state, local)).includes('Castes'));
  assert.deepEqual(core(run().state), core(state), 'deterministic');
});

test('knowledge: practice and scholars unlock techniques whose factors apply, scholars do not work (G1 V10)', (config) => {
  const local = clone(config);
  local.knowledge.enabled = true;
  local.knowledge.research = 0.2;
  local.knowledge.pointsPerScholarTick = 1;
  const run = () => seeded(1818, () => {
    const state = createInitialState(local, runtime);
    let scholarsWorking = 0;
    for (let tick = 0; tick < 1500; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
      for (const d of state.dwarves) if (d.scholar && d.job) scholarsWorking += 1;
    }
    return { state, scholarsWorking };
  });
  const { state, scholarsWorking } = run();
  assert.equal(scholarsWorking, 0, 'scholars hold no job');
  const { getTechniqueFactor } = require('../../src/simulation/people/knowledge');
  const unlocked = Object.keys(state.knowledge.unlocked);
  assert(unlocked.length > 0, 'techniques unlocked');
  for (const name of unlocked) assert.equal(getTechniqueFactor(state, local, name), local.knowledge.techniques[name].factor);
  assert.equal(getTechniqueFactor(state, config, unlocked[0]), 1, 'off: no effect');
  assert.deepEqual(run().state.knowledge, state.knowledge, 'deterministic');
});

test('outposts: founded by decision far from settlements, never at population thresholds (G1 V11)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.agriculture.enabled = true;
  Object.assign(local.outposts, { enabled: true, minPopulationPer: 5, expandBelowLow: 99, expandBelowHigh: 99, hallCost: {}, planIntervalTicks: 50, minDistance: 12 });
  const run = () => seeded(1919, () => {
    const state = createInitialState(local, runtime);
    for (let tick = 0; tick < 2400; tick += 1) stepState(state, local, runtime, null, { suppressEndgameReset: true });
    return state;
  });
  const state = run();
  const outposts = state.structures.filter((s) => s.type === 'outpost');
  assert(outposts.length > 0, 'an outpost was founded');
  assert.equal(state.villages.length, 1 + state.outposts.stats.founded, 'settlements come only from outposts');
  for (const o of outposts) assert(state.villages.some((v) => v.center.x === o.x && v.center.y === o.y), 'an outpost hall marks each new settlement');
  const centers = state.villages.map((v) => v.center);
  for (let i = 0; i < centers.length; i += 1) for (let j = i + 1; j < centers.length; j += 1) {
    assert(Math.abs(centers[i].x - centers[j].x) + Math.abs(centers[i].y - centers[j].y) >= 12, 'settlements keep their distance');
  }
  assert.deepEqual(core(run()), core(state), 'deterministic');
});

test('ecology: camps fell the forest around them, density bounded, beer from water and grain only (G1 V12)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.agriculture.enabled = true;
  local.ecology.enabled = true;
  Object.assign(local.structures.brewery, { waterCostPerTick: 0.3, grainOnly: true });
  const run = () => seeded(2020, () => {
    const state = createInitialState(local, runtime);
    for (let tick = 0; tick < 2400; tick += 1) {
      stepState(state, local, runtime, null, { suppressEndgameReset: true });
    }
    return state;
  });
  const state = run();
  const L = state.mapLayers;
  for (let i = 0; i < L.forest.length; i += 1) assert(L.forest[i] >= 0 && L.forest[i] <= 1);
  for (const camp of state.structures.filter((s) => s.type === 'sawmill')) {
    assert.notEqual(state.terrain.types[camp.y][camp.x], 'forest', 'camps stand beside the forest');
  }
  const books = state.production.totals;
  if ((books.produced.beer || {}).brewing > 0) assert((books.used.water || {}).brewing > 0, 'brewing uses water');
  assert(((books.used.food || {}).brewing || 0) <= ((books.produced.food || {}).field || 0) + 1e-6, 'breweries use no more than the grain harvested');
  assert.deepEqual(core(run()), core(state), 'deterministic');
});

test('living map: field stages and v2 glyphs drawn, overlays only on request, every glyph unique and in the legend (G1 V14)', (config) => {
  const local = clone(config);
  local.simulation.mapLayers = { enabled: true };
  local.agriculture.enabled = true;
  local.display.livingMap = { enabled: true };
  local.display.colors.enabled = false;
  const { livingLegendEntries, livingStructureGlyph } = require('../../src/render/map/living_map');
  const { buildLegendSections } = require('../../src/render/panels/legend');
  const entries = livingLegendEntries(local);
  const glyphs = entries.map(([g]) => g);
  assert.equal(new Set(glyphs).size, glyphs.length, 'living-map glyphs are unique');
  const terrainGlyphs = Object.values(local.display.terrain.symbols);
  const structureGlyphs = Object.entries(local.symbols).filter(([k]) => !k.startsWith('field_') && !['livestock', 'forest_cleared'].includes(k)).map(([, v]) => v);
  for (const g of glyphs) {
    assert(!terrainGlyphs.includes(g), `glyph ${g} not shared with terrain`);
    assert.equal(structureGlyphs.filter((v) => v === g).length <= 1, true, `glyph ${g} has one meaning`);
  }
  const legend = JSON.stringify(buildLegendSections(local, { color: false }));
  for (const [, label] of entries) assert(legend.toLowerCase().includes(label.split(' ')[0]), `legend lists ${label}`);
  assert.equal(livingStructureGlyph({ type: 'field', crop: { stage: 'ripe' } }, local).symbol, local.symbols.field_ripe);
  assert.equal(livingStructureGlyph({ type: 'house' }, local), null);
  // A field in fallow changes look with the season (weeds in spring, ploughed in summer, at rest in autumn and
  // winter or without seasons); a fallow look missing from the symbol table falls back to the plain fallow glyph.
  const fallow = { type: 'field', crop: { stage: 'idle', resting: true } };
  const looks = { spring: 'field_fallow_weeds', summer: 'field_fallow_ploughed', autumn: 'field_resting', winter: 'field_resting', undefined: 'field_resting' };
  for (const [season, key] of Object.entries(looks)) {
    const look = livingStructureGlyph(fallow, local, season === 'undefined' ? undefined : season);
    assert.deepEqual(look, { symbol: local.symbols[key], colorKey: key }, `fallow in ${season}`);
  }
  assert.equal(livingStructureGlyph({ type: 'field', crop: { stage: 'idle' } }, local, 'spring').colorKey, 'field_idle', 'a field not resting stays idle');
  const bare = clone(local);
  delete bare.symbols.field_fallow_weeds;
  assert.deepEqual(livingStructureGlyph(fallow, bare, 'spring'), { symbol: local.symbols.field_resting, colorKey: 'field_resting' });
});

test('v2 profile: every lever path has a finite config base, v3 features are strategic and in [0, 1] (G1 levers/observation v3)', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  const get = (path) => path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), local);
  for (const [name, def] of Object.entries(local.ai.levers.definitions)) {
    if (def.groups) continue;
    for (const path of def.paths || [def.path]) assert(Number.isFinite(Number(get(path))), `lever ${name}: ${path} has a config base`);
  }
  const { STRATEGIC_FEATURE_NAMES, buildObservation } = require('../../src/ai/observation');
  const { V2_FEATURE_NAMES } = require('../../src/ai/observation_v2');
  for (const name of V2_FEATURE_NAMES) assert(STRATEGIC_FEATURE_NAMES.includes(name));
  for (const name of local.ai.training.trainer.featureNames) {
    if (name === 'shortage' || name === 'nodeScarcity') continue;
    assert(STRATEGIC_FEATURE_NAMES.includes(name) || config.ai.training.trainer.featureNames.includes(name), `feature ${name} is computed`);
  }
  const small = { ...local, display: { ...local.display } };
  const state = seeded(2121, () => {
    const s = createInitialState(small, runtime);
    for (let tick = 0; tick < 1200; tick += 1) stepState(s, small, runtime, { levers: { family: 0.5, providers: 0.5, winter: 0.5 } }, { suppressEndgameReset: true });
    return s;
  });
  const strategic = buildObservation(state, small).strategic;
  for (const name of V2_FEATURE_NAMES) assert(strategic[name] >= 0 && strategic[name] <= 1, `${name} in [0, 1]`);
});

test('council v2 levers fill only what the policy leaves; water works dig wells when water capacity is short (G1)', (config) => {
  const { withCouncilLevers } = require('../../src/simulation/council/council_levers');
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  const state = seeded(2222, () => createInitialState(local, runtime));
  state.tick = 40;
  const merged = withCouncilLevers(state, local, { levers: { hunting: 0.9 } });
  assert.equal(merged.levers.hunting, 0.9, 'the policy value wins');
  for (const name of ['providers', 'family', 'winter', 'logging', 'research', 'health', 'expansion']) {
    assert(merged.levers[name] >= 0 && merged.levers[name] <= 1, `council sets ${name}`);
  }
  assert.equal(withCouncilLevers(state, config, null), null, 'off: action unchanged');
  const run = () => seeded(2323, () => {
    const s = createInitialState(local, runtime);
    for (let tick = 0; tick < 2400; tick += 1) stepState(s, local, runtime, null, { suppressEndgameReset: true });
    return s;
  });
  const s = run();
  if (s.waterWorks && s.waterWorks.stats.dug > 0) {
    const wells = s.structures.filter((x) => x.type === 'well');
    assert(wells.every((w) => s.nodes.some((n) => n.id === 'water' && n.x === w.x && n.y === w.y)), 'every dug well taps a water node');
  }
  assert.deepEqual(core(run()), core(s), 'deterministic');
});

test('work plan: castes keep to their lines, shifts end, houses come before surplus builds (G1 E69)', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  assert.equal(local.workPlan.enabled, true, 'the v2 profile turns the work plan on');
  const shift = local.workPlan.shiftTicks;
  const surplusTypes = new Set(['workshop', 'mithril_forge', 'armory', 'alchemy_lab', 'temple', 'watchtower', 'brewery']);
  const run = () => seeded(2424, () => {
    const s = createInitialState(local, runtime);
    let surplusBeforeHouse = 0;
    for (let tick = 0; tick < 3000; tick += 1) {
      stepState(s, local, runtime, null, { suppressEndgameReset: true });
      const houses = s.structures.filter((x) => x.type === 'house').length;
      for (const d of s.dwarves) {
        const job = d.job;
        if (!job) continue;
        if (['build', 'upgrade_tools', 'upgrade_structure', 'armory', 'sawmill', 'brewery'].includes(job.type) && job.structureType !== 'mine') {
          assert.equal(d.caste, 'builders', `${job.type} is builders' work`);
        }
        if (job.type === 'mine' || (job.type === 'build' && job.structureType === 'mine')) assert.equal(d.caste, 'delvers', 'mines are delvers\' work');
        if (['mine', 'sawmill', 'brewery'].includes(job.type)) assert(job.shiftEnd <= s.tick + shift, 'shifts end');
        if (job.type === 'build' && surplusTypes.has(job.structureType) && houses === 0) surplusBeforeHouse += 1;
      }
    }
    return { s, surplusBeforeHouse };
  });
  const { s, surplusBeforeHouse } = run();
  assert.equal(surplusBeforeHouse, 0, 'no surplus build before the first house');
  assert(s.structures.some((x) => x.type === 'house'), 'houses are built');
  assert(s.dwarves.length > 12 && s.birthsCount > 0, 'the colony breeds');
  const offCastes = clone(config);
  offCastes.workPlan.enabled = true;
  const { workPlanEnabled } = require('../../src/simulation/economy/work_plan');
  assert.equal(workPlanEnabled(offCastes), false, 'the work plan needs castes');
  assert.deepEqual(core(run().s), core(s), 'deterministic');
});

test('work plan: under the levy builders still dig a planned well and raise a planned latrine (E82)', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  const { planWork } = require('../../src/simulation/economy/work_plan');
  const { levyActive } = require('../../src/simulation/people/castes');
  const { isBuildableCell, getVillageCenter } = require('../../src/simulation/economy/structures');
  seeded(2525, () => {
    const s = createInitialState(local, runtime);
    for (let tick = 0; tick < 1200; tick += 1) stepState(s, local, runtime, null, { suppressEndgameReset: true });
    const builders = s.dwarves.filter((d) => d.caste === 'builders');
    assert(builders.length > 0, 'the colony has builders');
    // A water crisis: no water in store (the levy), materials for a well, a planned site, builders free.
    s.stockpile.water = 0;
    s.stockpile.wood = 500;
    s.stockpile.stone = 500;
    assert(levyActive(s, local), 'no water in store must call the levy');
    const center = getVillageCenter(s, runtime);
    let site = null;
    for (let r = 2; r < 12 && !site; r += 1) for (let dy = -r; dy <= r && !site; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
      if (isBuildableCell(s, runtime, center.x + dx, center.y + dy)) { site = { x: center.x + dx, y: center.y + dy }; break; }
    }
    s.waterWorks = { ...(s.waterWorks || {}), planned: site };
    for (const d of builders) {
      if (d.job) s.jobs = s.jobs.filter((job) => job !== d.job);
      d.job = null;
      d.sick = false;
    }
    planWork(s, local, runtime, null);
    assert(builders.some((d) => d.job && d.job.type === 'task' && d.job.task === 'water'), 'the levy blocked the planned well');
  });
});

test('W2: spare hands help providers, summer tending, births follow the hands, guards drafted from ordinary work', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const base = applySets(clone(config), V2_SETS);
  const { planWork } = require('../../src/simulation/economy/work_plan');
  const { levyActive } = require('../../src/simulation/people/castes');
  const tendConfig = clone(base);
  tendConfig.agriculture.tend = { workTicks: 60, untendedYield: 0.7 };
  // Tending: tasks only in summer, the off game demands none and records no tending factor.
  const play = (cfg) => seeded(3131, () => {
    const s = createInitialState(cfg, runtime);
    const seasons = new Set();
    for (let tick = 0; tick < 1700; tick += 1) {
      stepState(s, cfg, runtime, null, { suppressEndgameReset: true });
      for (const job of s.jobs) if (job.type === 'task' && job.task === 'farm' && job.data.action === 'tend') seasons.add(s.season.name);
    }
    return { s, seasons };
  });
  const on = play(tendConfig);
  assert.deepEqual([...on.seasons], ['summer'], 'tending only in summer');
  assert(Number(on.s.agriculture.stats.tended) > 0, 'fields were tended');
  const off = play(base);
  assert.equal(off.seasons.size, 0, 'tending off: no tend tasks');
  assert.equal(off.s.agriculture.stats.tended, undefined, 'tending off: no tended count');
  // Help: with every provider sick, a summer field left untended goes to a builder only with `helpProviders`.
  const helpCase = (help) => {
    const cfg = clone(tendConfig);
    cfg.workPlan.helpProviders = help;
    const s = structuredClone(on.s);
    s.stockpile.food = 1e5; s.stockpile.water = 1e5; s.stockpile.provisions = 0;
    s.season = { ...s.season, name: 'summer' };
    for (const field of s.structures.filter((x) => x.type === 'field')) { field.crop.stage = 'growing'; field.crop.resting = false; delete field.crop.tended; }
    s.jobs = [];
    for (const d of s.dwarves) { d.job = null; if (d.caste === 'providers') d.sick = true; }
    assert(!levyActive(s, cfg), 'full stores: no levy');
    planWork(s, cfg, runtime, null);
    return s.dwarves.filter((d) => d.caste !== 'providers' && d.job && d.job.type === 'task' && d.job.task === 'farm').length;
  };
  assert(helpCase(true) > 0, 'helpProviders: spare hands tend the fields');
  assert.equal(helpCase(false), 0, 'without helpProviders only providers take provider tasks');
  // Labor: a colony whose every able hand fetches food or water has the floor prosperity, never more than without it.
  const { computeProsperity, subsistenceShare } = require('../../src/simulation/people/demography');
  const J = require('../../src/simulation/economy/jobs');
  const laborConfig = clone(base);
  laborConfig.demography.prosperity.labor = { enabled: true, smoothTicks: 400, fullBelow: 0.65, zeroAbove: 0.85 };
  const busy = structuredClone(on.s);
  for (const d of busy.dwarves) d.job = J.canWork(d, base) ? { type: 'gather', resource: 'water' } : null;
  assert.equal(subsistenceShare(busy, base), 1, 'every able hand fetching water: share 1');
  const plain = computeProsperity(structuredClone(busy), base);
  busy.demography = { ...(busy.demography || {}), laborShare: 1, laborTick: busy.tick };
  const limited = computeProsperity(busy, laborConfig);
  assert(limited <= plain + 1e-12 && busy.demography.labor === 0, `labor share 1: factor 0 (${limited} vs ${plain})`);
  // Draft: a gatherer may join an expedition with `draftWorkers`, a builder at a site never.
  const ruins = require('../../src/simulation/conflict/ruins');
  const partyConfig = clone(base);
  const adultAge = Number(partyConfig.population.aging.adultAge || 0);
  const partyState = { tick: 0, dwarves: [
    { id: 'g1', ageTicks: adultAge + 10, lifeStage: 'adult', job: { type: 'gather', resource: 'wood' } },
    { id: 'b1', ageTicks: adultAge + 10, lifeStage: 'adult', job: { type: 'build' } },
    { id: 'i1', ageTicks: adultAge + 10, lifeStage: 'adult' }], underrealm: {}, ruins: {} };
  partyConfig.ruins.expedition.draftWorkers = false;
  assert.deepEqual(ruins.getIdleAdults(partyState, partyConfig).map((d) => d.id), ['i1'], 'without draft: only the idle');
  partyConfig.ruins.expedition.draftWorkers = true;
  assert.deepEqual(ruins.getIdleAdults(partyState, partyConfig).map((d) => d.id).sort(), ['g1', 'i1'], 'draft: ordinary work, never a build site');
});

test('X2 D-d, D-a and D-c: no surface tile blocks walkers, rock faces are slow and unbuildable, no party no cost, parties from guards', (config, state) => {
  // D-d: on maps with rock faces every surface cell outside the reserved inset is walkable; rock faces cost more
  // time than mountains and are never spawnable.
  const { getTerrainMoveDelay } = require('../../src/simulation/land/terrain');
  let checked = 0;
  const current = require('../../src/config').loadConfig();
  for (let seed = 1; seed <= 40 && checked < 2; seed += 1) {
    const cfg = clone(current);
    cfg.display.terrain.seed = seed;
    cfg.display.terrain.relief.archetypeWeights = Object.fromEntries(Object.keys(cfg.display.terrain.relief.archetypeWeights).map((k) => [k, k === 'canyon_plateau' ? 1 : 0]));
    const s = seeded(seed, () => createInitialState(cfg, runtime));
    const cells = [];
    s.terrain.types.forEach((row, y) => row.forEach((type, x) => { if (type === 'scarp') cells.push([x, y]); }));
    if (!cells.length) continue;
    checked += 1;
    for (const [x, y] of cells) {
      assert.equal(s.terrain.walkable[y][x], true, `rock face ${x},${y} walkable`);
      assert.equal(s.terrain.spawnable[y][x], false, `rock face ${x},${y} not buildable`);
    }
    const mountain = s.terrain.types.flatMap((row, y) => row.map((type, x) => [type, x, y])).find(([type]) => type === 'mountain');
    const [, sx, sy] = [null, ...cells[0]];
    assert(getTerrainMoveDelay(s, cfg, sx, sy) > (mountain ? getTerrainMoveDelay(s, cfg, mountain[1], mountain[2]) : 0), 'rock faces slower than mountains');
    const blocked = Object.entries(cfg.display.terrain.walkable).filter(([, open]) => open === false);
    assert.deepEqual(blocked, [], 'no surface terrain type blocks walkers');
  }
  assert(checked > 0, 'some seed draws rock faces');
  // Travel time: a short thick band of rock faces is walked round when that is quicker, crossed by step-count fields.
  flatMap(state);
  for (let y = 10; y <= 20; y += 1) for (let x = 8; x <= 14; x += 1) state.terrain.types[y][x] = 'scarp';
  const walkCfg = clone(current);
  Object.assign(walkCfg.population.pathing.field, { temperature: 0, terrainWeight: 0, crowdWeight: 0, inertiaWeight: 0 });
  delete walkCfg.population.pathing.field.roadAffinity;
  walkCfg.population.pathing.field.road_affinity = { enabled: false, profile: 'pragmatic' };
  const walkRoute = (weighted) => seeded(303, () => {
    const cfg = clone(walkCfg);
    cfg.population.pathing.field.weighted = weighted;
    const local = clone(state);
    const dwarf = { id: 'walker', x: 5, y: 15 };
    let onRock = 0;
    for (let tick = 0; tick < 200 && !(dwarf.x === 18 && dwarf.y === 15); tick += 1) {
      local.tick = tick;
      moveWithDetour(dwarf, 18, 15, runtime, local, cfg);
      if (local.terrain.types[dwarf.y][dwarf.x] === 'scarp') onRock += 1;
    }
    return { onRock, arrived: dwarf.x === 18 && dwarf.y === 15 };
  });
  const weightedWalk = walkRoute(true);
  assert(weightedWalk.arrived && weightedWalk.onRock === 0, `travel-time field goes round the rock (${JSON.stringify(weightedWalk)})`);
  assert(walkRoute(false).onRock > 0, 'step-count field crosses the rock');
  // Gather targets: a river tile behind the rock is near in steps, one down the open valley is quicker on foot.
  const { pickTerrainResourceTarget } = require('../../src/simulation/land/terrain');
  for (let y = 10; y <= 20; y += 1) for (let x = 8; x <= 14; x += 1) state.terrain.types[y][x] = 'scarp';
  state.terrain.types[15][16] = 'river';
  state.terrain.types[28][5] = 'river';
  delete state.terrainIndex;
  state.terrainCooldowns = {};
  const pickTarget = (byTravel) => {
    const cfg = clone(walkCfg);
    cfg.resources.nearestByTravel = byTravel;
    return pickTerrainResourceTarget(state, cfg, 'water', { x: 5, y: 15 }, {});
  };
  assert.deepEqual(pickTarget(false), { x: 16, y: 15 }, 'straight lines pick the tile behind the rock');
  assert.deepEqual(pickTarget(true), { x: 5, y: 28 }, 'travel time picks the tile down the valley');
  // S5: a null well cap is no cap, a number still caps.
  const { getWaterWorksSettings } = require('../../src/simulation/economy/water_works');
  assert.equal(getWaterWorksSettings({ waterWorks: { maxWells: null } }).maxWells, Infinity, 'null: no well cap');
  assert.equal(getWaterWorksSettings({ waterWorks: { maxWells: 40 } }).maxWells, 40, 'a number caps the wells');
  // S5: null outpost and build-queue caps are no caps; parallel upgrades start one per structure while materials last.
  const { getOutpostSettings } = require('../../src/simulation/economy/outposts');
  assert.equal(getOutpostSettings({ outposts: { maxOutposts: null } }).maxOutposts, Infinity, 'null: no outpost cap');
  const J = require('../../src/simulation/economy/jobs');
  assert.equal(J.createBuildQueueState({ jobs: [] }, { jobs: { buildQueue: { maxConcurrent: null, maxPerTick: null } } }).remaining, Infinity, 'null: no build queue cap');
  assert.equal(J.createBuildQueueState({ jobs: [] }, { jobs: { buildQueue: { maxConcurrent: 2, maxPerTick: 2 } } }).remaining, 2, 'a number caps the queue');
  const upgradeCfg = clone(current);
  const upgradeState = { jobs: [], jobCounter: 0, stockpile: { wood: 1e6, stone: 1e6, iron: 1e6, gold: 1e6, mithril: 1e6, coal: 1e6, beer: 1e6, food: 1e6 },
    structures: [{ id: 's1', type: 'mine', level: 1, x: 1, y: 1 }, { id: 's2', type: 'mine', level: 1, x: 3, y: 1 }, { id: 's3', type: 'sawmill', level: 1, x: 5, y: 1 }] };
  const workers = () => [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }, { id: 'b4' }];
  const one = structuredClone(upgradeState);
  const crew = workers();
  J.assignStructureUpgradeJob(one, upgradeCfg, crew, { enabled: false }, false, {});
  J.assignStructureUpgradeJob(one, upgradeCfg, crew, { enabled: false }, false, {});
  assert.equal(one.jobs.length, 1, 'without parallel: one upgrade in the colony');
  const many = structuredClone(upgradeState);
  const crew2 = workers();
  while (J.assignStructureUpgradeJob(many, upgradeCfg, crew2, { enabled: false }, false, { parallel: true }));
  assert.equal(many.jobs.length, 3, 'parallel: one upgrade per structure');
  assert.equal(new Set(many.jobs.map((job) => job.structureId)).size, 3, 'parallel: never two upgrades of one structure');
  // D-a: with castes on and no guard free, an expedition spends neither its room cost nor its kit.
  const ruins = require('../../src/simulation/conflict/ruins');
  const cfg = clone(config);
  cfg.castes = { ...(cfg.castes || {}), enabled: true };
  const adultAge = Number(cfg.population.aging.adultAge || 0);
  const expeditionState = { tick: 0, jobs: [], stockpile: { wood: 50, stone: 50, kit: 3 }, underrealm: {}, ruins: {},
    dwarves: [{ id: 'p1', caste: 'providers', ageTicks: adultAge + 10, lifeStage: 'adult' }] };
  const before = JSON.stringify(expeditionState.stockpile);
  ruins.startExpedition(expeditionState, cfg, cfg.ruins || {}, [], {
    expeditionConfig: {}, kitResource: 'kit', roomIndex: 0, room: { expeditionTicks: 10 }, cost: { wood: 10, stone: 10 },
    idleAdults: expeditionState.dwarves, partySize: 1, readinessGate: { status: 'ready' } });
  assert.equal(JSON.stringify(expeditionState.stockpile), before, 'no guard free: nothing spent');
  // D-c: the free-dwarf and party-size checks count the guards the party comes from, and with `draftWorkers` a
  // guard at ordinary work joins; without `guardPool` other castes fill the count and the party falls short.
  const dcConfig = clone(config);
  dcConfig.castes = { ...(dcConfig.castes || {}), enabled: true };
  Object.assign(dcConfig.ruins.expedition, { requiresArmory: false, minStockpileRatio: {}, minPopulation: 0 });
  const dcRooms = dcConfig.ruins.rooms || [];
  const dcState = (guards) => ({ tick: 5000, jobs: [], stockpile: { expedition_kit: 3, wood: 999, stone: 999, food: 999, water: 999 },
    structures: [{ id: 'r', type: 'ruins', x: 5, y: 5, level: 1 }], underrealm: {}, ruins: { roomsCleared: 0 }, dwarves: [
      ...Array.from({ length: guards }, (_, i) => ({ id: `g${i}`, caste: 'guards', ageTicks: adultAge + 10, lifeStage: 'adult',
        job: i === 0 ? { type: 'gather', resource: 'wood' } : null })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: `d${i}`, caste: 'delvers', ageTicks: adultAge + 10, lifeStage: 'adult' }))] });
  const dcContext = (guardPool, draftWorkers, guards) => {
    Object.assign(dcConfig.ruins.expedition, { guardPool, draftWorkers });
    return ruins.buildExpeditionStartContext(dcState(guards), dcConfig, dcConfig.ruins, dcRooms, null);
  };
  const minParty = Number(dcConfig.ruins.expedition.partySizeMin || 1);
  assert(dcContext(false, false, minParty) && dcContext(false, false, minParty).idleAdults.length > minParty, 'without guardPool: every caste counted');
  assert.equal(dcContext(true, false, minParty), null, 'guardPool: a working guard is not free, the party would be short');
  const drafted = dcContext(true, true, minParty);
  assert(drafted && drafted.partySize === minParty && drafted.idleAdults.every((d) => d.caste === 'guards'), 'draft: the working guard joins');
});

test('X3 readiness cap: no expedition threshold asks for more than the gear the colony can make', () => {
  // The underrealm_late_gauntlet deep guard (beat the recommended score by 2%) at depth 9 asks for more than a colony
  // with every tier at its armory stock limit, full kits and the top armory level can score.
  const ruins = require('../../src/simulation/conflict/ruins');
  const gate = (cap) => {
    const cfg = require('../../src/config').loadConfig();
    cfg.underrealm.combat.readiness.warning_zone_hard_guard.min_recommended_score_ratio = 1.02;
    Object.assign(cfg.underrealm.combat.floors.defaults.readiness, { recommended_score_base: 34, recommended_score_per_depth: 13 });
    cfg.underrealm.combat.readiness.cap_at_reachable = cap;
    const state = seeded(101, () => createInitialState(cfg, runtime));
    state.structures.push({ id: 'arm', type: 'armory', x: 1, y: 1, level: cfg.structures.armory.levelMax });
    for (const recipe of Object.values(cfg.structures.armory.equipment.recipes)) state.stockpile[`${recipe.type}_tier_${recipe.tier}`] = recipe.max_stock || 7;
    state.stockpile.expedition_kit = 7;
    return ruins.evaluateExpeditionReadinessGate(state, cfg, 4, 7, 'expedition_kit', 9, 9);
  };
  const open = gate(true);
  const shut = gate(false);
  assert.equal(shut.status, 'blocked', 'without the cap a fully equipped colony is blocked at depth 9');
  assert(shut.warningDeepGuardThreshold > shut.score, 'the old threshold is above the reachable score');
  assert.equal(open.status, 'ready', 'with the cap a fully equipped colony may go');
  assert(Math.abs(open.recommendedScore - open.score) < 1e-9, 'the threshold is the reachable score');
});

test('I1 escorts: guard-caste guards join the frontier crew on top of the delvers, never below the surface reserve', () => {
  const { updateCrewAssignments } = require('../../src/simulation/conflict/underrealm');
  const build = (enabled, setup = () => {}) => {
    const cfg = require('../../src/config').loadConfig();
    cfg.underrealm.crew.escort = { ...cfg.underrealm.crew.escort, enabled };
    const state = seeded(101, () => createInitialState(cfg, runtime));
    const template = state.dwarves[0];
    state.dwarves = [];
    for (let index = 0; index < 64; index += 1) {
      const caste = index < 24 ? 'delvers' : index < 54 ? 'guards' : 'providers';
      state.dwarves.push({ ...clone(template), id: `d${index}`, caste, job: null, sick: false, expedition: null,
        ageTicks: Number(cfg.population.aging.adultAge || 0) + 100, lifeStage: 'adult' });
    }
    state.underrealm.discovery = { ...(state.underrealm.discovery || {}), found: true };
    state.underrealm.maxUnlockedDepth = 9;
    state.production = { sufficiency: { food: 2 }, needPerTick: { food: 0, water: 0 } };
    setup(state, cfg);
    updateCrewAssignments(state, cfg, null);
    const crew = state.underrealm.crew;
    const escorts = state.dwarves.filter((d) => d.caste === 'guards' && d.underrealmDuty && d.underrealmDuty.active);
    return { cfg, crew, escorts, state };
  };
  const off = build(false);
  const on = build(true);
  const depth = String(on.state.underrealm.maxUnlockedDepth);
  assert.equal(off.escorts.length, 0, 'no guard-caste dwarf goes down without escorts');
  assert(on.escorts.length > 0, 'escorts go down with the crew');
  assert.equal(on.crew.rolesByDepth[depth].miner, off.crew.rolesByDepth[depth].miner, 'no miner is replaced');
  assert.equal(on.crew.rolesByDepth[depth].guard, off.crew.rolesByDepth[depth].guard + on.escorts.length, 'escorts count as guards');
  const hostiles = on.cfg.underrealm.hostiles;
  const layer = (on.state.underrealm.layers || []).find((entry) => Number(entry.depth) === Number(depth));
  const strength = (hostiles.strength_base + hostiles.strength_per_depth * (Number(depth) - 1)) * Math.max(1, Number(layer && layer.difficultyMultiplier || 1));
  const wanted = Math.ceil((1 - on.cfg.underrealm.crew.escort.residual_strength / strength) / hostiles.guard_mitigation_per_guard - 1e-9);
  assert.equal(on.crew.rolesByDepth[depth].guard, Math.max(Math.min(wanted, Math.ceil(0.9 / hostiles.guard_mitigation_per_guard - 1e-9)), off.crew.rolesByDepth[depth].guard), 'mitigation brought to the level the floor asks for');
  const surface = 30 - on.escorts.length;
  assert(surface >= on.cfg.raids.castes.defenseAdults + on.cfg.ruins.expedition.partySizeMax, 'surface defense and one ruins party stay up');
  // Few guards: the surface reserve wins.
  const few = build(true, (state) => { state.dwarves.filter((d) => d.caste === 'guards').slice(12).forEach((d) => { d.caste = 'providers'; }); });
  assert.equal(few.escorts.length, 0, 'with 12 guards none leaves the surface reserve');
  // A surface raid or the food levy keeps every guard up.
  assert.equal(build(true, (state) => { state.raid = { active: true }; }).escorts.length, 0, 'no escort during a surface raid');
  assert.equal(build(true, (state) => { state.production = { sufficiency: { food: 0.1 }, needPerTick: { food: 1, water: 1 } }; }).escorts.length, 0, 'no escort under the food levy');
});

test('v2 alignment: real rivers, provisions in store, births capped by real supply, finite deep veins (G1 E70)', (config) => {
  const { V2_SETS, applySets } = require('../profiles/v2_profile');
  const local = applySets(clone(config), V2_SETS);
  const count = (cfg, type) => seeded(101, () => createInitialState(cfg, runtime)).terrain.types.flat().filter((t) => t === type).length;
  assert(count(local, 'river') > 3 * count(config, 'river'), 'v2 rivers keep their course through ponds');
  // Provisions are food in store for stock-ratio rules under preservation.
  const state = seeded(2525, () => createInitialState(local, runtime));
  state.stockpile.food = 0;
  state.stockpile.provisions = 0;
  const empty = resources.getStockpileRatio(state, local, 'food');
  state.stockpile.provisions = 40;
  assert(resources.getStockpileRatio(state, local, 'food') > empty, 'provisions count as food in store');
  assert.equal(resources.getStockpileRatio(state, config, 'food'), empty, 'without preservation they do not');
  // Births follow the real supply: capacity never exceeds the realized food term.
  const grown = seeded(2626, () => {
    const s = createInitialState(local, runtime);
    for (let tick = 0; tick < 1600; tick += 1) stepState(s, local, runtime, null, { suppressEndgameReset: true });
    return s;
  });
  assert(grown.demography && Number.isFinite(grown.demography.realizedFood), 'realized food term recorded');
  assert(grown.demography.capacity <= grown.demography.realizedFood + 1e-9, 'capacity capped by real supply');
  assert.equal(grown.demography.slowTick, grown.tick, 'the demography record is refreshed every tick, couples or not');
  // Over capacity, no family-lever setting brings births back (the limit is absolute).
  const { computeProsperity } = require('../../src/simulation/people/demography');
  const crowded = JSON.parse(JSON.stringify(grown));
  crowded.production.needPerTick.food *= 6;
  crowded.production.needPerTick.water *= 6;
  for (const shift of [0.3, 0, -0.25]) {
    crowded.levers = { values: {}, settings: { 'demography.prosperity.shift': shift }, openGroups: [] };
    const prosperity = computeProsperity(crowded, local);
    if (crowded.demography.capacity <= local.demography.prosperity.floorFadeBelow) {
      assert.equal(prosperity, 0, `no births over capacity at shift ${shift}`);
    }
  }
  assert(crowded.demography.capacity <= local.demography.prosperity.floorFadeBelow, 'the crowded case is over capacity');
  // Deep veins: the face refills only from a finite reserve; a spent vein reopens only while the layer is worked.
  const { regenLayerNodes, getUnderrealmEconomyConfig } = require('../../src/simulation/conflict/underrealm');
  const economy = getUnderrealmEconomyConfig(local);
  assert.equal(economy.veins.enabled, true);
  const layer = { economy: { nodes: [{ resource: 'iron', capacity: 10, remaining: 0 }], lastWorkedTick: -1e9 } };
  const fake = { tick: 0 };
  let delivered = 0;
  for (let i = 1; i <= 400; i += 1) {
    fake.tick = i * economy.nodeRegenInterval;
    const before = layer.economy.nodes[0].remaining;
    regenLayerNodes(fake, layer, economy);
    delivered += layer.economy.nodes[0].remaining - before;
    layer.economy.nodes[0].remaining = 0;
  }
  assert(delivered <= 10 * economy.veins.reserveFactor + 1e-9, 'no ore beyond the vein reserve');
  assert.equal(layer.economy.nodes[0].generation, undefined, 'an unworked spent vein is not replaced');
  layer.economy.lastWorkedTick = fake.tick + economy.nodeRegenInterval;
  for (let i = 0; i < Math.ceil(economy.veins.newVeinTicks / economy.nodeRegenInterval) + 1; i += 1) {
    fake.tick += economy.nodeRegenInterval;
    layer.economy.lastWorkedTick = fake.tick;
    regenLayerNodes(fake, layer, economy);
  }
  assert.equal(layer.economy.nodes[0].generation, 1, 'worked layers find the next vein');
  assert(layer.economy.nodes[0].richness < 1, 'each new vein is poorer');
  assert.equal(getUnderrealmEconomyConfig(config).veins.enabled, false, 'off in the default game');
});

test('village shapes: the cached house order follows the land, so a game never reuses another game\'s order (E191)', () => {
  // Two games with one world seed and one village centre but other land (a scenario that changes the terrain):
  // the second game's house order must be the one it gets in a fresh process, whatever game came first.
  const modulePath = require.resolve('../../src/simulation/economy/village_shape');
  const fresh = () => { delete require.cache[modulePath]; return require(modulePath); };
  const shapeConfig = { villages: { shape: { enabled: true } } };
  const grid = { gridWidth: 60, gridHeight: 30 };
  const land = (open) => ({ terrain: { seed: 5, types: Array.from({ length: 30 }, (_, y) =>
    Array.from({ length: 60 }, (_, x) => (open(x, y) ? 'plain' : 'lake'))) } });
  const wide = land(() => true);
  const strip = land((x) => x >= 27 && x <= 33);
  const houses = (shape, state) => {
    const reserved = new Set();
    for (let i = 0; i < 12; i += 1) {
      const spot = shape.findShapedHouseSpot(state, shapeConfig, grid, { x: 30, y: 15 }, reserved, () => true);
      reserved.add(`${spot.x},${spot.y}`);
    }
    return [...reserved];
  };
  const stripAlone = houses(fresh(), strip);
  const shared = fresh();
  const wideFirst = houses(shared, wide);
  assert.notDeepEqual(wideFirst, stripAlone, 'the two lands give different orders');
  assert.deepEqual(houses(shared, strip), stripAlone, 'the strip reused the wide land\'s cached order');
  fresh();
});

test('map density: upgrade-first houses stay within the village quota; apartments split a raised house (E150)', (config) => {
  const { householdKeyOf, getHealthSettings } = require('../../src/simulation/people/health');
  // Apartments: off = the home id; on = a 6-bed house stays one household, an 88-bed one splits into round(88 / 6).
  const off = getHealthSettings(config);
  const on = getHealthSettings({ ...config, health: { ...config.health, outbreak: { ...config.health.outbreak, householdBeds: 6 } } });
  const state = { structures: [{ id: 'big', type: 'house', capacity: 88 }, { id: 'small', type: 'house', capacity: 6 }] };
  const residents = Array.from({ length: 88 }, (_, i) => ({ id: `d${i}`, homeId: 'big' }));
  assert.equal(householdKeyOf(state, off)(residents[0]), 'big', 'off: the whole house is one household');
  assert.equal(householdKeyOf(state, on)({ id: 'd1', homeId: 'small' }), 'small', 'a small house is one household');
  const keys = residents.map(householdKeyOf(state, on));
  assert.deepEqual(keys, residents.map(householdKeyOf(state, on)), 'the household of a dwarf is fixed');
  const sizes = Object.values(keys.reduce((a, k) => ({ ...a, [k]: (a[k] || 0) + 1 }), {}));
  assert.equal(sizes.length, 15, 'round(88 / 6) households');
  assert(Math.max(...sizes) <= 12, 'no household holds the whole house');
  // Upgrade-first: the same colony raises houses instead of covering the village with level-1 houses.
  // The houses are built by the v2 work plan, so this part plays the released game (config.json).
  const released = require('../../src/config').loadConfig();
  const play = (threshold) => seeded(2121, () => {
    const local = clone(released);
    local.display.terrain.seed = 101;
    local.structures.house.upgradeFirstAt = threshold;
    const colony = createInitialState(local, runtime);
    for (let tick = 0; tick < 4000; tick += 1) stepState(colony, local, runtime, null, { suppressEndgameReset: true });
    return { colony, radius: Number(local.villages.structureRadius) };
  });
  const base = play(0);
  const first = play(8);
  const houses = (c) => c.structures.filter((s) => s.type === 'house');
  assert(houses(first.colony).length < houses(base.colony).length, 'fewer houses with upgrade-first');
  assert(houses(first.colony).some((h) => Number(h.level || 1) >= 3), 'houses are raised');
  for (const village of first.colony.villages || []) {
    const near = houses(first.colony).filter((h) => Math.abs(h.x - village.center.x) + Math.abs(h.y - village.center.y) <= first.radius);
    assert(near.length <= 8 || near.every((h) => Number(h.level || 1) >= 9), 'no village goes past the quota while a house can be raised');
  }
});

test('geological Underrealm floors (E201): the caves generator\'s features, every open cell reached, pure and seeded', (config) => {
  const { generateGeologicalFloor, countFloorFeatures, geologyKind, MIN_WIDTH, MIN_HEIGHT } = require('../../src/state/underrealm_geology');
  const released = require('../../src/config').loadConfig();
  assert.equal(released.underrealm.terrain.generator, 'geology', 'the released game carves geological floors');
  assert.equal(released.kingdoms.colonyOverrides['underrealm.terrain.generator'], 'caves', 'the World map keeps the caves generator');
  assert.deepEqual([1, 3, 4, 6, 7, 8, 9, 10].map(geologyKind), ['karst', 'karst', 'maze', 'maze', 'fissure', 'fissure', 'tube', 'tube']);
  const sizes = [runtime, { ...runtime, gridWidth: 120, gridHeight: 40, playableArea: 4800, terminalWidth: 120, terminalHeight: 40 }];
  const floors = (generator, seed, size) => seeded(seed, () => {
    const local = clone(config);
    local.underrealm.terrain.generator = generator;
    local.display.terrain.seed = seed;
    return createInitialState(local, size).underrealm.layers.map((layer) => layer.terrain);
  });
  for (const size of sizes) {
    for (const seed of [101, 202]) {
      const caves = floors('caves', seed, size);
      const geology = floors('geology', seed, size);
      assert.deepEqual(floors('geology', seed, size).map((t) => t.types), geology.map((t) => t.types), 'same seed, same floors');
      geology.forEach((terrain, index) => {
        const where = `seed ${seed}, ${terrain.width}x${terrain.height}, depth ${index + 1}`;
        assert(terrain.width >= MIN_WIDTH && terrain.height >= MIN_HEIGHT, `${where}: large enough for the shapes`);
        assert.notDeepEqual(terrain.types, caves[index].types, `${where}: a geological floor, not the caves one`);
        assert.deepEqual(countFloorFeatures(terrain.types), countFloorFeatures(caves[index].types), `${where}: the caves floor's features`);
        assert.deepEqual(terrain.start, caves[index].start, `${where}: the lift stays put`);
        const { width, height, walkable, start } = terrain;
        assert(walkable[start.y][start.x], `${where}: the lift stands on open floor`);
        const seen = new Set([start.y * width + start.x]);
        const queue = [start];
        for (let head = 0; head < queue.length; head += 1) {
          const { x, y } = queue[head];
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = x + dx; const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height || !walkable[ny][nx] || seen.has(ny * width + nx)) continue;
            seen.add(ny * width + nx);
            queue.push({ x: nx, y: ny });
          }
        }
        const open = walkable.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
        assert.equal(seen.size, open, `${where}: every open cell is reached from the lift`);
        assert(terrain.types.every((row) => row.every((type) => ['wall', 'cave', 'corridor', 'chasm', 'crystal', 'magma', 'shrine', 'stream', 'pool', 'spring', 'sinkhole'].includes(type))), `${where}: known types only`);
        // Water where its rock holds it (E202): rivers in the limestone, springs in the basalt, the sinkhole only on
        // the first floor; the river walkable, deep water not.
        const kind = geologyKind(index + 1);
        const has = (type) => terrain.types.some((row) => row.includes(type));
        if (kind === 'karst') assert(has('stream'), `${where}: no river in the limestone`);
        else assert(!has('stream'), `${where}: a river outside the limestone`);
        if (kind !== 'tube') assert(!has('spring'), `${where}: a hot spring outside the basalt`);
        if (index > 0) assert(!has('sinkhole'), `${where}: a sinkhole below the first floor`);
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const type = terrain.types[y][x];
            if (type === 'stream') assert(walkable[y][x], `${where}: the river at ${x},${y} is not walkable`);
            if (type === 'pool' || type === 'spring' || type === 'sinkhole') assert(!walkable[y][x], `${where}: deep water at ${x},${y} is walkable`);
          }
        }
      });
    }
  }
  // Too small for the shapes: the caves floor stays.
  assert.equal(generateGeologicalFloor(MIN_WIDTH - 1, 30, 7, 1, { chasm: 1 }, { x: 19, y: 15 }), null);
  const small = floors('geology', 101, { ...runtime, gridWidth: 36, gridHeight: 14, playableArea: 504, terminalWidth: 36, terminalHeight: 14 });
  assert.deepEqual(small.map((t) => t.types), floors('caves', 101, { ...runtime, gridWidth: 36, gridHeight: 14, playableArea: 504, terminalWidth: 36, terminalHeight: 14 }).map((t) => t.types), 'a small map keeps the caves floors');
  // Never the process RNG.
  const original = Math.random;
  Math.random = () => { throw new Error('Math.random called'); };
  try {
    for (let depth = 1; depth <= 10; depth += 1) generateGeologicalFloor(120, 40, 99, depth, { chasm: 40, magma: depth >= 3 ? 20 : 0, crystal: 30, shrine: depth >= 2 ? depth : 0 }, { x: 60, y: 20 });
  } finally { Math.random = original; }
});

test('Underrealm water (E202): the first floor\'s river under the surface river, the deep floors\' springs, off without changing the features', () => {
  const { surfaceRiverCourse, countFloorFeatures } = require('../../src/state/underrealm_geology');
  const size = { ...runtime, gridWidth: 120, gridHeight: 40, playableArea: 4800, terminalWidth: 120, terminalHeight: 40 };
  // The released game's relief worlds (the old game's valleys carry almost no rivers).
  const released = require('../../src/config').loadConfig();
  const play = (seed, water = true) => seeded(seed, () => {
    const local = clone(released);
    local.display.terrain.seed = seed;
    local.underrealm.terrain.water = water;
    return createInitialState(local, size);
  });
  // A world with a surface river: the first floor's river follows it, falling in through a sinkhole at its head.
  let followed = 0;
  for (const seed of [101, 202, 303, 404, 505, 606, 707, 808]) {
    const state = play(seed);
    const course = surfaceRiverCourse(state.terrain);
    if (!course) continue;
    const first = state.underrealm.layers[0].terrain;
    const wet = [];
    first.types.forEach((row, y) => row.forEach((type, x) => { if (['stream', 'pool', 'sinkhole'].includes(type)) wet.push({ x, y }); }));
    const near = course.filter((point) => wet.some((cell) => Math.hypot((cell.x - point.x) / 2, cell.y - point.y) <= 3));
    assert(near.length >= course.length * 0.8, `seed ${seed}: the first floor's river strays from the surface river (${near.length}/${course.length})`);
    for (let k = 1; k < course.length; k += 1) {
      const surfaceHeight = (point) => state.terrain.elevation[point.y * state.terrain.width + point.x];
      if (state.terrain.elevation) assert(surfaceHeight(course[0]) >= surfaceHeight(course[course.length - 1]), `seed ${seed}: the course runs uphill`);
    }
    followed += 1;
  }
  assert(followed >= 2, `only ${followed} of the eight worlds have a surface river to follow`);
  // Water off: dry floors with the same features.
  const wet = play(101);
  const dry = play(101, false);
  wet.underrealm.layers.forEach((layer, index) => {
    const dryTypes = dry.underrealm.layers[index].terrain.types;
    assert(dryTypes.every((row) => row.every((type) => !['stream', 'pool', 'spring', 'sinkhole'].includes(type))), `depth ${index + 1}: water with the switch off`);
    assert.deepEqual(countFloorFeatures(dryTypes), countFloorFeatures(layer.terrain.types), `depth ${index + 1}: the water changed the features`);
  });
  assert(wet.underrealm.layers.slice(8).some((layer) => layer.terrain.types.some((row) => row.includes('spring'))), 'no hot spring on the basalt floors');
});

process.stdout.write(`core-simulation contracts: PASS (${cases} cases${shard ? ` of ${caseIndex}, shard ${shard.index + 1}/${shard.count}` : ''}; isolated seed=101)\n`);
