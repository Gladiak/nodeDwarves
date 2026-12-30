#!/usr/bin/env node
'use strict';

// Struggle (STRUGGLE.md): threshing (`agriculture.threshing`: a harvest in sheaves, food only once threshed, the
// seed kept back in proportion, all hands called only while bread runs short), seed corn (`agriculture.seed`), irrigation that answers droughts only
// (`climate.irrigatedYears`) and weakness (`health.weakness`). The pure pieces: a dwarf's pace from its health (1 when
// off or healthy, `minPace` at health 0) and the ticks it acts on, exactly that share of any long stretch; irrigated
// ground sharing every year but part of a drought; a harvest filling the seed store first, a sowing paid from it, then
// from the food store down to `keepMonths`, else refused; the seed eaten only when the stores are empty; no
// `Math.random`. Off: no seed kept, irrigated ground untouched by the year, nobody slowed. On, on a seeded game: the
// seed never negative, every sown field paid for, the seed's books closed; a colony robbed of its food eats its seed
// and works slower, and recovers its pace once fed; the same seed the same colony. Births as families live them
// (`demography.births`): fertility from the health of the weaker of the couple, custom's share from the family lever;
// the birth chance made of the natural rate and `prudence` and never of the colony's capacity. Frailty
// (`population.death.frailty`): a starving colony dies over many ticks, the children and elders sooner, not all at
// once. The long rains (`climate.longRains`): two failed years in a row at most, drought never with them, nothing off,
// drawn a year ahead and told in the Event Log. The map (`display.hardship_view`): weak dwarves, unsown fields, low wells and the stacks of sheaves in their
// colours, nothing with the view or the switches off, no `Math.random`, the state unchanged; the legend and the
// Colony Report's barn row in English and Italian. Thirst first (`workPlan.thirstFirst`): a share of the idle hands sent for water when it is the scarcest.
// Short rations (`health.shortRations`), grain that keeps as grain (`preservation.spoilage.grainPerTick`), no ale
// while the bread does not reach the harvest (`workPlan.brewing.breadFirst`), the council's word on
// families, and fields planned village by village (`agriculture.plan.perVillage`).
// The council's reserve against a poor harvest (`ai.steward.reserve`): off, no lever moves; on, fewer births blessed
// and more land broken only while the barn cannot carry the colony past the next harvest with `carryYears` to spare.
// A full barn (`agriculture.barn`): more fields, no ale and fewer births while the food in store falls short of it.
// Harvest first (`workPlan.harvestFirst`), work near at hand (`workPlan.nearestWork`) and the bell that rings while beasts are near (`raids.spatial.bellSight`).

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { beforeStruggle } = require('./before_struggle');
const { planWork } = require('../../src/simulation/economy/work_plan');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const weakness = require('../../src/simulation/people/weakness');
const climate = require('../../src/simulation/land/climate');
const threshing = require('../../src/simulation/land/threshing');
const seedCorn = require('../../src/simulation/land/seed_corn');
const { renderFrame } = require('../../src/render');
const { hardshipLegendEntries, dwarfWeak, sheafStacks } = require('../../src/render/map/hardship_view');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { translateEventText } = require('../../src/render/event_text');
const { t: translate } = require('../../src/i18n');
const longRains = require('../../src/simulation/land/long_rains');
const births = require('../../src/simulation/people/births');
const { handleDeaths } = require('../../src/simulation/people/population');
const v2Tasks = require('../../src/simulation/economy/v2_tasks');
const { raidAlarm } = require('../../src/simulation/conflict/raids');
const shortRations = require('../../src/simulation/people/short_rations');
const { updatePreservation } = require('../../src/simulation/land/preservation');
const { merchantCoinDeal } = require('../../src/simulation/economy/coin_trade');
const { shouldPauseBrewing } = require('../../src/simulation/economy/resources');
const { decideCouncilLevers } = require('../../src/simulation/council/council_levers');
const { wellWaterPerTick } = require('../../src/simulation/people/demography');

const SEED = 101;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The game's config with every struggle switch on or off.
function gameConfig(on) {
  // The pieces below are switched on by the section that checks them, whatever the game's own settings.
  const config = beforeStruggle(loadConfig());
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.agriculture.seed = { ...config.agriculture.seed, enabled: on, perField: 7, reserve: 1.1, keepMonths: 1, foundingFields: 20 };
  config.agriculture.threshing = { enabled: on, ticksPerFood: 5, batch: 4, callBelowMonths: 3, firstBelowMonths: 1 };
  config.climate.irrigatedYears = { enabled: on, droughtCover: 0.6 };
  config.health.weakness = { enabled: on, below: 0.8, minPace: 0.35 };
  return config;
}

// Play `ticks` of a new colony with the seeded random stream.
function play(config, ticks, onTick) {
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try {
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const game = createInitialState(config, runtime);
    for (let t = 1; t <= ticks; t += 1) {
      stepState(game, config, runtime, null);
      if (onTick) onTick(game, t);
    }
    return game;
  } finally {
    Math.random = original;
  }
}

function withoutRandom(fn) {
  const original = Math.random;
  Math.random = () => { throw new Error('Math.random called'); };
  try { return fn(); } finally { Math.random = original; }
}

function checkPurePieces() {
  const on = gameConfig(true);
  const off = gameConfig(false);
  const dwarf = (health, id = 'dwarf_7') => ({ id, state: { health } });
  const settings = weakness.weaknessSettings(on);
  assert.equal(weakness.weaknessPace(dwarf(1), settings), 1);
  assert.equal(weakness.weaknessPace(dwarf(0.8), settings), 1);
  assert.equal(weakness.weaknessPace(dwarf(0), settings), 0.35);
  assert.ok(Math.abs(weakness.weaknessPace(dwarf(0.4), settings) - 0.675) < 1e-12);
  assert.equal(weakness.weaknessPace(dwarf(0), weakness.weaknessSettings(off)), 1);
  for (const health of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    const pace = weakness.weaknessPace(dwarf(health), settings);
    let acted = 0;
    for (let tick = 1; tick <= 2000; tick += 1) if (weakness.actsThisTick(dwarf(health), { tick }, on)) acted += 1;
    assert.ok(Math.abs(acted - pace * 2000) <= 1, `pace ${pace}: acted on ${acted} of 2000 ticks`);
  }
  assert.equal(weakness.actsThisTick(dwarf(0), { tick: 5 }, off), true);
  const year = (index, drought = false) => ({ climate: { current: { index, drought } } });
  assert.equal(climate.getIrrigatedClimate(year(0.6, true), off), 1);
  assert.equal(climate.getIrrigatedClimate(year(0.6), on), 0.6);
  assert.equal(climate.getIrrigatedClimate(year(1.2), on), 1.2);
  assert.ok(Math.abs(climate.getIrrigatedClimate(year(0.6, true), on) - (0.6 + 0.6 * on.climate.droughtDrop)) < 1e-12);
  // Seed: 10 fields want 77 (7 each, 1.1 times); a harvest of 28 on 70 in store keeps 7 and gives 21.
  const rules = seedCorn.seedSettings(on);
  const farm = (seed, food) => ({ agriculture: { seed, stats: {} }, stockpile: { food, provisions: 0 }, production: { needPerTick: { food: 1 } } });
  const reaped = farm(70, 0);
  assert.ok(Math.abs(seedCorn.saveSeed(reaped, rules, 28, 10) - 21) < 1e-9);
  assert.ok(Math.abs(reaped.agriculture.seed - 77) < 1e-9);
  assert.equal(seedCorn.saveSeed(farm(0, 0), seedCorn.seedSettings(off), 28, 10), 28);
  const stocked = farm(7, 0);
  assert.equal(seedCorn.takeSeed(stocked, rules, 66), true);
  assert.equal(stocked.agriculture.seed, 0);
  const paying = farm(0, 80);
  assert.equal(seedCorn.takeSeed(paying, rules, 66), true);
  assert.equal(paying.stockpile.food, 73);
  assert.equal(seedCorn.takeSeed(farm(0, 70), rules, 66), false, 'seed taken from the last month of food');
  assert.equal(seedCorn.eatSeed(farm(50, 10), rules), 0);
  const starving = farm(50, 0);
  assert.equal(seedCorn.eatSeed(starving, rules), 2);
  assert.equal(starving.agriculture.seed + starving.stockpile.food, 50);
}

function checkThreshing() {
  const config = gameConfig(true);
  const rules = threshing.threshingSettings(config);
  const barn = (sheaves, food) => ({ agriculture: { sheaves, stats: {} }, dwarves: Array(10).fill({}), structures: [{ type: 'house', x: 1, y: 2 }, { type: 'house', x: 5, y: 6 }],
    stockpile: { food, provisions: 0 }, production: { needPerTick: { food: 1 } } });
  assert.deepEqual(threshing.threshingTasks(barn(10, 0), config, rules, null).map((task) => [task.target.x, task.workTicks]), [[1, 20], [5, 20], [1, 20]]);
  assert.equal(threshing.threshingTasks(barn(10, 0), config, threshing.threshingSettings(gameConfig(false)), null).length, 0);
  assert.equal(threshing.threshingCall(barn(100, 150), gameConfig(true)), true);
  assert.equal(threshing.threshingCall(barn(100, 250), gameConfig(true)), false);
  assert.equal(threshing.threshingCall(barn(0, 0), gameConfig(true)), false);
  // 100 sheaves owing 20 of seed: each batch keeps back a fifth, and the last leaves the seed store full.
  const state = barn(100, 0);
  state.agriculture.seed = 0;
  const seed = { ...seedCorn.seedSettings(gameConfig(true)), perField: 2, reserve: 1 };
  let food = 0;
  for (let n = 0; n < 25; n += 1) { const before = threshing.sheavesOf(state); food += seedCorn.saveSeed(state, seed, threshing.threshBatch(state, rules), 10, before); }
  assert.ok(Math.abs(state.agriculture.seed - 20) < 1e-9 && Math.abs(food - 80) < 1e-9 && threshing.sheavesOf(state) === 0);
}

function checkSeed() {
  const off = play(gameConfig(false), 2400);
  assert.equal(off.agriculture.seed, undefined);
  assert.equal(off.agriculture.sheaves, undefined);
  const config = gameConfig(true);
  const on = play(config, 3200, (game, t) => {
    if (game.agriculture && game.agriculture.seed !== undefined) assert.ok(game.agriculture.seed >= -1e-9, `negative seed at ${t}`);
    assert.ok(game.stockpile.food >= 0, `negative food at ${t}`);
    for (const field of game.structures) {
      if (field.type === 'field' && field.crop && field.crop.stage === 'sown') assert.equal(field.crop.seedTaken, 7, 'a field sown without seed');
    }
  });
  assert.ok(on.agriculture.stats.sown > 0 && on.agriculture.stats.seedSaved > 0);
  // The barn's books: everything reaped is threshed or still in sheaves.
  const stats = on.agriculture.stats;
  assert.ok(stats.threshed > 0, 'nothing threshed');
  assert.ok(Math.abs(stats.harvestedFood - stats.threshed - on.agriculture.sheaves) < 1e-6, 'sheaves lost');
}

// A colony that ate its seed buys it back from the merchant, before anything else and for the empty fields only.
function checkSeedBought() {
  const config = gameConfig(true);
  const { game } = settled(config);
  const town = game.trade && game.trade.towns[0];
  assert.ok(town, 'no town to buy from');
  const field = () => ({ type: 'field', crop: { stage: 'idle', resting: false, seedTaken: 0 } });
  game.structures = game.structures.filter((structure) => structure.type !== 'field').concat([field(), field()]);
  Object.assign(game.agriculture, { seed: 3, sheaves: 0 });
  game.trade.coins = 5000;
  town.stock.food = 5000;
  const rules = seedCorn.seedSettings(config);
  assert.equal(seedCorn.seedWanted(game, rules), 11, 'two fields of 7 with 3 in store');
  const [coins, food] = [game.trade.coins, game.stockpile.food];
  const deal = merchantCoinDeal(game, config, town);
  assert.equal(deal.bought.good, 'food');
  assert.ok(Math.abs(game.agriculture.seed - 3 - deal.bought.units) < 1e-9 && deal.bought.units > 0, 'the seed bought is not in the seed store');
  assert.ok(game.trade.coins < coins && game.stockpile.food === food, 'the seed went to the pot or came for free');
  assert.equal(seedCorn.seedWanted(game, { ...rules, buyShare: 0 }), 0, 'off');
  game.agriculture.sheaves = 50;
  assert.equal(seedCorn.seedWanted(game, rules), 0, 'seed waits in the sheaves');
}

function checkSpiral() {
  const config = gameConfig(true);
  let fell = 1;
  const starve = (game, t) => {
    if (t > 800 && t <= 1200) { for (const good of ['food', 'provisions', 'meal']) if (game.stockpile[good]) game.stockpile[good] = 0; }
    if (t > 1200 && t <= 2200) game.stockpile.food = Math.max(game.stockpile.food, 200);
    if (t === 801) game.agriculture.seed = 30;
    if (t > 800) fell = Math.min(fell, weakness.colonyWeakness(game, config).pace);
  };
  const game = play(config, 2200, starve);
  assert.ok(fell < 0.95, `the hungry colony kept its pace (${fell})`);
  assert.ok(game.agriculture.stats.seedEaten > 0, 'the starving colony kept its seed');
  assert.ok(game.dwarves.length > 0, 'the colony died out');
  assert.ok(weakness.colonyWeakness(game, config).pace > fell, 'the fed colony did not recover');
  assert.equal(weakness.colonyWeakness(game, gameConfig(false)).pace, 1);
}

// The config with births, frailty, wells and thirst first switched on or off.
function livingConfig(on) {
  const config = gameConfig(false);
  config.demography.births = { enabled: on, natural: 0.0025, hunger: { from: 0.4, to: 0.9 }, prudence: { max: 0.4, noneAt: -0.25, fullAt: 0.3 } };
  config.population.death.frailty = { enabled: on, frailFactor: 2.5 };
  config.workPlan.thirstFirst = { share: on ? 0.5 : 0, belowMonths: 1, floorMonths: 0.25 };
  config.resources.nodeRegen.scale = { water: on ? 20 : 1 };
  return config;
}

function checkBirthsPure() {
  const on = births.birthsSettings(livingConfig(true));
  const off = births.birthsSettings(livingConfig(false));
  // Conceptions follow the hungrier one's hunger from the threshold up, whatever its health: full again, fertile again.
  const dwarf = (hunger, health = 1) => ({ needs: { hunger }, state: { health } });
  assert.equal(births.coupleFertility(dwarf(0.2), dwarf(0.4), on), 1);
  assert.ok(Math.abs(births.coupleFertility(dwarf(0.2), dwarf(0.65), on) - 0.5) < 1e-9);
  assert.equal(births.coupleFertility(dwarf(0.95), dwarf(0.2), on), 0);
  assert.equal(births.coupleFertility(dwarf(0.2, 0.1), dwarf(0.2), on), 1);
  assert.equal(births.coupleFertility(dwarf(1), dwarf(1), off), 1);
  assert.ok(Math.abs(births.prudenceCut({}, on) - 0.4 * 0.25 / 0.55) < 1e-12);
  assert.ok(Math.abs(wellWaterPerTick(livingConfig(true)) / wellWaterPerTick(livingConfig(false)) - 20) < 1e-9);
}

// A birth takes what the stores hold and the mother goes without the rest.
function checkBirthCost() {
  const mother = { needs: { hunger: 0.3, thirst: 0.2 } };
  const store = { food: 0.1, provisions: 0.2, water: 5 };
  births.payBirth(store, mother, { food: 0.5, water: 0.5 }, { food: 0.35, water: 0.35 });
  assert.ok(Math.abs(store.food) < 1e-9 && Math.abs(store.provisions) < 1e-9 && Math.abs(store.water - 4.5) < 1e-9);
  assert.ok(Math.abs(mother.needs.hunger - (0.3 + 0.2 * 0.35)) < 1e-9, 'the mother eats for free');
  assert.equal(mother.needs.thirst, 0.2);
}

// Bread first: with an empty pot the threshing that fills it comes before the harvest, and no more of it than that;
// thirst first: with both stores empty the pails still go out, more hands of them when the colony is weak.
function checkFirstThings() {
  const config = gameConfig(true);
  config.workPlan.thirstFirst = { share: 0.25, belowMonths: 1, floorMonths: 0.25 };
  const rules = threshing.threshingSettings(config);
  const { game, runtime } = settled(config);
  game.production.needPerTick.food = 0.12;
  game.agriculture.sheaves = 400;
  const urgent = (food) => {
    Object.assign(game.stockpile, { food, provisions: 0 });
    return threshing.threshingTasks(game, config, rules, { x: 1, y: 1 }).filter((task) => task.priority > 3).length;
  };
  game.dwarves = Array.from({ length: 30 }, (_, i) => ({ ...structuredClone(game.dwarves[i % game.dwarves.length]), id: `dwarf_${8000 + i}`, job: null,
    ageTicks: 1500, lifeStage: 'adult', partnerId: null }));
  for (const dwarf of game.dwarves) dwarf.needs.hunger = 0;
  assert.equal(urgent(0), 2, 'a month of 8 food is two batches of 4');
  assert.equal(urgent(8), 0, 'a month of bread in store and the harvest comes first again');
  for (const dwarf of game.dwarves) dwarf.needs.hunger = config.consumption.hungerThreshold + 0.35;
  assert.equal(urgent(8), Math.ceil(30 * 0.35 / config.consumption.rawFoodRelief / 4 - 1e-9), 'the hungry are not fed back up');
  for (const dwarf of game.dwarves) dwarf.needs.hunger = 0;
  rules.firstBelowMonths = 0;
  assert.equal(urgent(0), 0, 'off');
  const fetchers = (health, floor) => {
    const world = structuredClone(game);
    config.workPlan.thirstFirst.floorMonths = floor;
    world.jobs = [];
    world.production.needPerTick.water = 0.1;
    Object.assign(world.stockpile, { food: 0, provisions: 0, water: 0 });
    for (const dwarf of world.dwarves) dwarf.state.health = health;
    planWork(world, config, runtime);
    return world.jobs.filter((job) => job.resource === 'water').length;
  };
  const [none, some, many] = [fetchers(1, 0), fetchers(1, 0.25), fetchers(0.2, 0.25)];
  assert.ok(some >= 8, `both stores empty: ${some} fetch water (${none} without the floor)`);
  assert.ok(many > some, `the weak colony sends ${many}, the strong one ${some}`);
}

// The pail (`jobs.seasonalWater` false): the same in every season; the well (`resources.claimRefill`): it admits the
// carriers it will have refilled for by the time they arrive, never more than a full well at each regrowth.
function checkWells() {
  const config = gameConfig(false);
  const { createGatherJob, getGatherYield } = require('../../src/simulation/economy/resources');
  const { game } = settled(config);
  const setSeason = (name) => { game.season = { ...game.season, name, modifiers: config.seasons.modifiers[name] }; };
  const trip = (season) => { setSeason(season); getGatherYield(config, 'water', null, game);
    return game.modifierLedger.gatherYield.water.factors.season; };
  assert.equal(trip('winter'), config.seasons.modifiers.winter.gatherYield, 'off: the season is in the pail');
  config.jobs.seasonalWater = false;
  assert.equal(trip('winter'), 1, 'a pail holds less in winter');
  setSeason('summer');
  config.resources.useTerrainTiles = false;
  config.resources.nodeRegen.scale = { water: 20 };
  config.jobs.gatherYield.water = 2;
  const { intervalTicks } = config.resources.nodeRegen;
  const admitted = (on, walk) => {
    config.resources.claimRefill = on;
    const world = { ...game, structures: [{ id: 'home', type: 'house', x: 10, y: 10 }], jobs: [],
      nodes: [{ nodeId: 'well', id: 'water', source: 'well', x: 10 + walk, y: 10, capacity: 32, remaining: 32 }] };
    for (let i = 0; i < 500; i += 1) {
      const job = createGatherJob('water', world, config, { id: `d${i}`, x: 10, y: 10, homeId: 'home' });
      if (!job) return i;
      world.jobs.push(job);
    }
    return 500;
  };
  assert.equal(admitted(false, intervalTicks), 16, 'off: 32 water is sixteen pails of 2');
  assert.equal(admitted(true, 0), 16, 'next door: only what the well holds now');
  assert.equal(admitted(true, intervalTicks), 32, 'one regrowth away: the well full twice');
}

// Open rivers (`resources.openRivers`): any number of carriers on one river cell, no rest between them. Wells village by
// village (`waterWorks.perVillage`): the village without water plans its own, whatever river another one has.
function checkVillageWater() {
  const { createGatherJob } = require('../../src/simulation/economy/resources');
  const { getTerrainCooldownTicks } = require('../../src/simulation/land/terrain');
  const { updateWaterWorks } = require('../../src/simulation/economy/water_works');
  const config = gameConfig(false);
  config.resources.nodeRegen.scale = { water: 20 };
  const { game, runtime } = settled(config);
  assert.ok(getTerrainCooldownTicks(config, 'water') > 0);
  config.resources.openRivers = true;
  assert.equal(getTerrainCooldownTicks(config, 'water'), 0, 'a river needs no rest');
  assert.ok(getTerrainCooldownTicks(config, 'wood') > 0, 'the forest does');
  // A dry plain with one river cell by the first of two villages.
  const types = game.terrain.types.map((row) => row.map(() => 'plain'));
  types[10][12] = 'river';
  const house = (id, x) => ({ id, type: 'house', x, y: 10, level: 1, capacity: 100 });
  const dwarf = (id, homeId, x) => ({ ...game.dwarves[0], id, homeId, x, y: 10, job: null });
  const dwarves = Array.from({ length: 100 }, (_, i) => dwarf(`d${i}`, i < 50 ? 'near' : 'dry', i < 50 ? 11 : 61));
  const world = (villages) => ({ ...game, tick: 800, terrain: { ...game.terrain, types }, terrainIndex: null, dwarves, jobs: [], nodes: [],
    structures: [house('near', 11), house('dry', 61)], villages: villages.map(([x, i]) => ({ id: `v${i}`, center: { x, y: 10 } })),
    waterWorks: { planned: null, stats: { dug: 0 } }, health: { ...game.health, planned: [] },
    production: { ...game.production, needPerTick: { ...game.production.needPerTick, water: 0.3 } } });
  const river = world([[10, 0], [60, 1]]);
  const targets = dwarves.slice(0, 20).map((d) => { const job = createGatherJob('water', river, config, d); river.jobs.push(job); return job && `${job.target.x},${job.target.y}`; });
  assert.deepEqual([...new Set(targets)], ['12,10'], 'twenty carriers, one river cell');
  const planned = (perVillage, villages) => {
    config.waterWorks.perVillage = perVillage;
    const state = world(villages);
    state.demographyWater = null;
    updateWaterWorks(state, config, runtime);
    return state.waterWorks.planned;
  };
  assert.equal(planned(false, [[10, 0], [60, 1]]), null, 'off: the river of one village answers for both');
  const site = planned(true, [[10, 0], [60, 1]]);
  assert.ok(site && Math.abs(site.x - 60) + Math.abs(site.y - 10) <= 10, `the dry village digs its own well (${JSON.stringify(site)})`);
  assert.equal(planned(true, [[10, 0]]), null, 'a village by the river digs none');
}

function checkFrailty() {
  const starve = (on) => {
    const config = livingConfig(on);
    const game = play(config, 200);
    const kinds = ['child', 'adult', 'elder'];
    game.dwarves = Array.from({ length: 300 }, (_, i) => ({ ...game.dwarves[i % game.dwarves.length], id: `dwarf_${9000 + i}`, ageTicks: 700,
      partnerId: null, starvationTicks: 0, lifeStage: kinds[i % 3], needs: { hunger: 1, thirst: 0 } }));
    const alive = [];
    const original = Math.random;
    Math.random = mulberry32(SEED);
    try {
      for (let t = 0; t < 60; t += 1) { handleDeaths(game, config); alive.push(game.dwarves.length); }
    } finally { Math.random = original; }
    return { alive, stages: kinds.map((stage) => game.dwarves.filter((d) => d.lifeStage === stage).length) };
  };
  const off = starve(false);
  assert.equal(off.alive[58], 300);
  assert.equal(off.alive[59], 0, 'off: everybody dies on the same tick');
  const on = starve(true);
  assert.ok(on.alive[9] < 300 && on.alive[59] > 0, 'on: the deaths are spread');
  const worst = on.alive.reduce((most, count, i) => Math.max(most, (i ? on.alive[i - 1] : 300) - count), 0);
  assert.ok(worst < 30, `on: ${worst} deaths in one tick`);
  assert.ok(on.stages[1] > on.stages[0] && on.stages[1] > on.stages[2], `on: the frail outlive the strong (${on.stages})`);
}

function checkLiving() {
  const off = play(livingConfig(false), 600);
  assert.ok('prosperity' in off.modifierLedger.birthChance.colony.factors);
  const run = () => play(livingConfig(true), 2400, (game, t) => {
    assert.ok(game.stockpile.water >= 0 && game.stockpile.food >= 0, `a negative store at ${t}`);
  });
  const on = run();
  const factors = on.modifierLedger.birthChance.colony.factors;
  assert.ok('prudence' in factors && !('prosperity' in factors), 'births still foresee the capacity');
  assert.ok(on.dwarves.length > 0);
  // Water gone and nobody fetching: the idle hands go for it, up to their share.
  const config = livingConfig(true);
  let fetching = 0;
  play(config, 1000, (game, t) => {
    if (t > 900) { game.stockpile.water = 0; game.stockpile.food = Math.max(game.stockpile.food, 200); fetching = Math.max(fetching, game.jobs.filter((job) => job.resource === 'water').length); }
  });
  assert.ok(fetching > 0, 'nobody fetched water');
  const pick = (g) => JSON.stringify([g.dwarves, g.stockpile, g.structures.length]);
  assert.equal(pick(on), pick(run()));
}

function checkReaping() {
  const reaping = require('../../src/simulation/land/reaping');
  const config = gameConfig(false);
  assert.equal(reaping.reapingSettings(config).enabled, false);
  config.agriculture.reaping = { enabled: true, workTicks: 140, hands: 3 };
  const rules = reaping.reapingSettings(config);
  withoutRandom(() => {
    const field = { id: 'f', x: 1, y: 2, crop: { stage: 'ripe' } };
    assert.equal(reaping.reapingTasks(field, rules, 3).reduce((sum, task) => sum + task.workTicks, 0), 140);
    assert.equal(reaping.cutPart(field.crop, 1, rules), false);
    assert.deepEqual(reaping.reapingTasks(field, rules, 3).map((task) => task.data.part), [0, 2]);
    assert.equal(reaping.cutPart(field.crop, 0, rules), false);
    assert.equal(reaping.cutPart(field.crop, 2, rules), true, 'the last part ends the field');
  });
  let gang = 0;
  const once = (ticks) => play(config, ticks, (state) => {
    const holders = {};
    for (const job of state.jobs) if (job.data && job.data.action === 'harvest') holders[job.data.fieldId] = (holders[job.data.fieldId] || 0) + 1;
    gang = Math.max(gang, 0, ...Object.values(holders));
    for (const [id, count] of Object.entries(holders)) {
      const field = state.structures.find((entry) => entry.id === id);
      if (field && field.crop.stage === 'ripe') assert.ok(count <= reaping.standingParts(field.crop, rules).length, 'more reapers than standing parts');
    }
    assert.ok(state.stockpile.food >= 0);
  });
  const game = once(2600);
  const stats = game.agriculture.stats;
  assert.ok(gang > 1 && gang <= 3, `no gang on a field: ${gang}`);
  assert.ok(stats.harvested > 0 && stats.harvestedFood > 0, 'nothing reaped');
  assert.deepEqual(once(2600).agriculture.stats, stats, 'the same seed, another harvest');
}

// What a reaper has cut when winter comes is brought in (`agriculture.reaping.bringInCut`), once and in proportion.
function checkCutBroughtIn() {
  const { updateAgriculture } = require('../../src/simulation/land/agriculture');
  const home = (bringInCut, left) => {
    const config = gameConfig(false);
    config.agriculture.threshing.enabled = true;
    config.agriculture.reaping = { enabled: true, workTicks: 150, hands: 3, bringInCut };
    const { game, runtime } = settled(config);
    const farmer = game.dwarves[0];
    const field = { id: 'field_cut', type: 'field', x: farmer.x, y: farmer.y, level: 1, crop: { stage: 'ripe', growth: 10, growthTicks: 10, tended: true } };
    game.mapLayers.fertility[field.y * game.mapLayers.width + field.x] = 1;
    game.structures.push(field);
    Object.assign(game.agriculture, { season: 'autumn', sheaves: 0 });
    game.season.name = 'winter';
    game.jobs = left === null ? [] : [{ id: 'cut', type: 'task', task: 'farm', workRemaining: left, data: { fieldId: field.id, action: 'harvest', part: 1 } }];
    updateAgriculture(game, config, runtime);
    assert.equal(field.crop.stage, 'idle');
    return game.agriculture.sheaves;
  };
  assert.equal(home(false, 10), 0, 'off, an unfinished part is lost');
  assert.equal(home(true, null), 0);
  assert.equal(home(true, 50), 0, 'nothing cut, nothing brought in');
  assert.ok(home(true, 10) > 0);
  assert.ok(Math.abs(home(true, 10) - 4 * home(true, 40)) < 1e-6, 'not in proportion to what was cut');
}

function checkSowing() {
  const sowing = require('../../src/simulation/land/sowing_plan');
  const rules = { enabled: true, margin: 1.1, regain: 1.15 };
  assert.equal(sowing.nextEstimate(0, 30, 0, 40, rules), 0, 'nothing lost, nothing learned');
  assert.equal(sowing.nextEstimate(0, 10, 20, 40, rules), 0.25);
  assert.equal(sowing.nextEstimate(0.5, 10, 20, 40, rules), 0.375);
  assert.ok(Math.abs(sowing.nextEstimate(0.25, 10, 0, 40, rules) - 0.2875) < 1e-9);
  // A few fields forgotten while hands stand idle are no sign of too few reapers; a real loss still is.
  const forgiving = { ...rules, stray: 0.05 };
  assert.ok(Math.abs(sowing.nextEstimate(0.25, 676, 5, 2704, forgiving) - 0.2875) < 1e-9);
  assert.equal(sowing.nextEstimate(0, 676, 5, 2704, forgiving), 0);
  assert.equal(sowing.nextEstimate(0.5, 10, 20, 40, forgiving), 0.375);
  assert.equal(sowing.fieldsToSow({ agriculture: { reapPerHand: 0.1 }, dwarves: [] }, gameConfig(false)), Infinity);
  const config = gameConfig(true);
  config.agriculture.reaping = { enabled: true, workTicks: 420, hands: 3 };
  config.agriculture.sowToReap = rules;
  let rested = 0;
  const game = play(config, 4800, (state) => {
    if (state.season.name !== 'summer' || state.tick % 200 !== 1 || !(state.agriculture.reapPerHand > 0)) return;
    const own = state.structures.filter((entry) => entry.type === 'field' && entry.crop);
    rested += own.filter((field) => field.crop.resting).length;
  });
  assert.ok(game.agriculture.reapPerHand > 0, 'three times the reaping leaves corn standing');
  assert.ok(rested > 0, 'no field spared after corn was lost');
  // Weighed by pace, hands starved to half health sow for fewer; fed again they sow as many as any (off: the same either way).
  assert.equal(sowing.sowToReapSettings(loadConfig()).weighHands, true);
  const sow = (weighHands, health) => {
    const own = structuredClone(config);
    own.agriculture.sowToReap.weighHands = weighHands;
    const dwarves = game.dwarves.map((dwarf) => ({ ...dwarf, state: { ...dwarf.state, health } }));
    return sowing.fieldsToSow({ ...game, dwarves, agriculture: { reapPerHand: 1 } }, own);
  };
  assert.equal(sow(false, 0.4), sow(false, 1));
  assert.equal(sow(true, 1), sow(false, 1));
  assert.ok(sow(true, 0.4) < sow(true, 1), 'a weak hand counts for less');
}

function checkMurrain() {
  const murrain = require('../../src/simulation/land/murrain');
  const herds = () => Array.from({ length: 400 }, () => ({ herd: { animals: 10 } }));
  const off = herds();
  withoutRandom(() => assert.equal(murrain.springMurrain({}, gameConfig(false), off, {}), 0));
  const config = gameConfig(false);
  config.herding.murrain = { enabled: true, chance: 1, reach: 0.65, loss: 0.95 };
  let told = '';
  const game = play(config, 4000, (state) => {
    if (state.tick % 800 === 5) told += JSON.stringify(state.eventLog);
    for (const farm of state.structures) if (farm.herd) assert.ok(farm.herd.animals >= 0);
  });
  const stats = game.herding.stats;
  assert.ok(stats.murrains > 0 && stats.murrainLost > 0, 'no murrain in a game with one every spring');
  assert.ok(told.includes('Murrain: the cattle plague'), 'the Event Log is silent');
}

// The famine told (`health.famine`): when the dying begins, the seed eaten once, the end; the books untouched.
function checkFamine() {
  const config = gameConfig(false);
  const { updateFamine } = require('../../src/simulation/people/famine');
  const game = play(config, 1);
  const tick = (starved, eaten) => {
    game.tick += 1;
    game.deathsByCause = { starvation: starved };
    game.agriculture = { stats: { seedEaten: eaten } };
    updateFamine(game, config);
  };
  const told = () => game.eventLog.map((entry) => entry.message).filter((message) => /^(Famine|The famine|Hunger:)/.test(message));
  tick(5, 0);
  assert.equal(game.health.famine, undefined, 'off: no record');
  config.health.famine.enabled = true;
  withoutRandom(() => {
    tick(5, 0);
    tick(7, 0);
    assert.deepEqual(told(), [], 'two dead are no famine, and the dead of before are not counted');
    tick(8, 3);
    tick(9, 6);
    for (let i = 0; i < config.health.famine.quietTicks; i += 1) tick(9, 6);
  });
  const left = game.dwarves.length;
  assert.deepEqual(told().sort(), ['Famine: 3 dwarves have died of hunger and thirst', 'Hunger: the colony eats the seed kept for the spring',
    `The famine is over: 4 dead, ${left} dwarves left`].sort());
  assert.equal(translateEventText(`The famine is over: 4 dead, ${left} dwarves left`, { display: { language: 'it' } }), `La carestia è finita: 4 morti, restano ${left} nani`);
}

function checkLongRains() {
  const config = gameConfig(false);
  config.climate.longRains = { enabled: true, chance: 0, harvests: [0.6, 0.4] };
  const rules = longRains.longRainsSettings(config);
  const year = { index: 1.1, drought: true, harshWinter: false };
  withoutRandom(() => {
    assert.equal(longRains.drawLongRains(year, null, longRains.longRainsSettings(gameConfig(false))), year, 'off: the year untouched, no draw');
    const second = longRains.drawLongRains(year, { rains: 1 }, rules);
    assert.deepEqual([second.rains, second.index, second.drought], [2, 0.4, false]);
  });
  assert.equal(longRains.drawLongRains(year, { rains: 2 }, rules).rains, undefined, 'the run ends after its last year');
  assert.equal(longRains.drawLongRains({ ...year, index: 0.5 }, null, { ...rules, chance: 1 }).index, 0.5);
  config.climate.longRains.chance = 1;
  const seen = [];
  let told = '';
  play(config, 4000, (state) => {
    if (state.tick % 800 !== 5) return;
    seen.push([state.climate.current.rains || 0, state.climate.current.index]);
    told += JSON.stringify(state.eventLog);
  });
  assert.deepEqual(seen.map((entry) => entry[0]).slice(2), [1, 2, 0].slice(0, seen.length - 2), JSON.stringify(seen));
  assert.ok(told.includes('Long rains: the sky does not clear') && told.includes('Long rains: the harvest fails') && told.includes('Long rains: the sky clears'), 'the Event Log is silent');
}

// Work near at hand (`workPlan.nearestWork`): with more tasks of a priority than hands each hand takes the nearest, a
// higher priority still first; off, the tasks go in the order of their keys.
function checkNearestWork() {
  const hands = () => [{ id: 'west', x: 0, y: 0 }, { id: 'east', x: 100, y: 0 }];
  const tasks = [['a', 100, 1], ['b', 99, 1], ['c', 1, 1], ['d', 2, 1]];
  const founded = play(gameConfig(false), 1);
  const deal = (on, list, eligible = null, start = null) => {
    const config = gameConfig(false);
    config.workPlan.nearestWork = on;
    const state = { ...founded, jobs: [], jobCounter: 1 };
    const provider = { name: 'contract', demand: () => list.map(([key, x, priority]) => ({ key, target: { x, y: 0 }, workTicks: 5, priority })), complete: () => {} };
    if (start) provider.start = (_state, _config, task) => start(task);
    v2Tasks.registerTaskProvider(provider);
    const left = v2Tasks.assignV2Tasks(state, config, {}, hands(), eligible, (task) => task.provider === 'contract');
    return [Object.fromEntries(state.jobs.map((job) => [job.dwarfId, job.taskKey])), left.map((dwarf) => dwarf.id)];
  };
  assert.deepEqual(deal(true, tasks), [{ west: 'c', east: 'a' }, []]);
  assert.deepEqual(deal(false, tasks), [{ east: 'a', west: 'b' }, []], 'off: the order of the keys');
  assert.deepEqual(deal(true, [...tasks, ['z', 50, 9]])[0], { west: 'z', east: 'a' }, 'the higher priority first');
  assert.deepEqual(deal(true, [['a', 90, 1]]), [{ east: 'a' }, ['west']], 'hands to spare: the task calls the nearest');
  assert.deepEqual(deal(true, tasks, (dwarf, task) => dwarf.id !== 'west' || task.key === 'b')[0], { west: 'b', east: 'a' }, 'who may not take a task leaves it');
  assert.deepEqual(deal(true, tasks, null, (task) => task.key !== 'c')[0], { west: 'd', east: 'a' }, 'a refused task passes to the next nearest');
  assert.equal(loadConfig().workPlan.landReach, 40);
  v2Tasks.LAND_WORK.add('contract');
  assert.deepEqual(deal(true, [['near', 140, 1], ['far', 141, 1]]), [{ east: 'near' }, ['west']], 'a field farther than its reach waits');
  assert.deepEqual(deal(false, [['far', 141, 1]]), [{ east: 'far' }, ['west']], 'off: no reach');
  v2Tasks.LAND_WORK.delete('contract');
  v2Tasks.registerTaskProvider({ name: 'contract', demand: () => [], complete: () => {} });
}

// Harvest first (`workPlan.harvestFirst`): corn nobody reaps calls the hands on food trips and the idle ones, however far
// while the walk and the reaping fit in the autumn; water goes on, and nothing moves with the switch off.
function checkHarvestFirst() {
  const { callToTheHarvest } = require('../../src/simulation/economy/work_plan');
  const config = gameConfig(true);
  config.workPlan.nearestWork = true;
  config.workPlan.landReach = 40;
  config.agriculture.reaping = { enabled: true, workTicks: 140, hands: 2 };
  assert.equal(loadConfig().workPlan.harvestFirst.enabled, true);
  const { game, runtime } = settled(config);
  const grown = game.dwarves.find((dwarf) => dwarf.caste) || game.dwarves[0];
  const call = (hands, { on = true, season = 'autumn', tick = 1, held = [] } = {}) => {
    const own = structuredClone(config);
    own.workPlan.harvestFirst = { enabled: on };
    const state = { ...game, season: { ...game.season, name: season, tickInSeason: tick, duration: 200 }, jobs: [...held], jobCounter: 900 };
    state.agriculture = { ...game.agriculture, planned: [], raises: [] };
    state.structures = [{ id: 1, type: 'field', x: 0, y: 0, level: 1, crop: { stage: 'ripe', growth: 1, growthTicks: 1 } }];
    state.dwarves = hands.map(([id, x, trip]) => {
      const dwarf = { ...grown, id, x, y: 0, caste: 'providers', job: trip ? { id: `trip_${id}`, type: 'gather', resource: trip, dwarfId: id } : null };
      if (dwarf.job) state.jobs.push(dwarf.job);
      return dwarf;
    });
    withoutRandom(() => callToTheHarvest(state, own, runtime));
    assert.ok(state.dwarves.every((dwarf) => !dwarf.job || state.jobs.includes(dwarf.job)), 'every job in the book');
    assert.equal(state.jobs.length, held.length + state.dwarves.filter((dwarf) => dwarf.job).length, 'no broken trip left in the book');
    return state.dwarves.map((dwarf) => (!dwarf.job ? '-' : dwarf.job.type === 'task' ? dwarf.job.data.action : dwarf.job.resource));
  };
  const three = [[1, 5, 'food'], [2, 6, 'water'], [3, 7, null]];
  assert.deepEqual(call(three), ['harvest', 'water', 'harvest']);
  assert.deepEqual(call(three, { on: false }), ['food', 'water', '-'], 'off');
  assert.deepEqual(call(three, { season: 'summer' }), ['food', 'water', '-'], 'no corn to cut');
  assert.deepEqual(call([[1, 30, 'food'], [2, 5, 'food'], [3, 9, 'food']]), ['food', 'harvest', 'harvest'], 'no more hands than parts, the nearest');
  const one = [{ id: 'held', type: 'task', task: 'farm', taskKey: 'harvest:1:0', target: { x: 0, y: 0 }, data: { fieldId: 1, action: 'harvest', part: 0 } }];
  assert.deepEqual(call([[1, 5, 'food'], [2, 9, 'food']], { held: one }), ['harvest', 'food'], 'a part in someone\'s hands calls nobody');
  assert.deepEqual(call([[1, 90, 'food'], [2, 100, null]]), ['harvest', 'harvest'], 'beyond the reach of the fields');
  assert.deepEqual(call([[1, 90, 'food'], [2, 20, null]], { tick: 60 }), ['food', 'harvest'], 'too far to come in time');
  assert.deepEqual(call([[1, 1, 'food'], [2, 2, null]], { tick: 135 }), ['food', '-'], 'too late to cut a part');
}

// The bell (`raids.spatial.bellSight`): all through the raid without it, with it only while a live beast is that near.
function checkBell() {
  const config = gameConfig(false);
  const dwarf = { x: 5, y: 0 };
  const raid = (x, dead = false) => ({ raid: { active: true, beasts: [{ x, y: 0, dead }] }, villages: [{ center: { x: 0, y: 0 } }] });
  assert.equal(raidAlarm(raid(60), config, dwarf), true, 'without the sight the bell rings all through the raid');
  config.raids.spatial.bellSight = 30;
  assert.equal(raidAlarm(raid(31), config, dwarf), false);
  assert.equal(raidAlarm(raid(30), config, dwarf), true);
  assert.equal(raidAlarm(raid(30, true), config, dwarf), false, 'a dead beast rings no bell');
  assert.equal(raidAlarm(raid(30), config, { x: 11, y: 0 }), false, 'beyond the bell only a beast near by alarms');
  assert.equal(raidAlarm(raid(19), config, { x: 11, y: 0 }), true);
  assert.equal(raidAlarm({ ...raid(5), raid: { active: false } }, config, dwarf), false);
}

// The body on half its food, and the grain in store.
function checkRations() {
  const config = gameConfig(false);
  const settings = (on) => shortRations.shortRationsSettings({ health: { shortRations: { ...config.health.shortRations, enabled: on } } });
  const { from, full, need } = config.health.shortRations;
  assert.equal(shortRations.burnShare(full, settings(false)), 1);
  assert.equal(shortRations.burnShare(from, settings(true)), 1);
  assert.ok(Math.abs(shortRations.burnShare(full, settings(true)) - need) < 1e-9 && shortRations.burnShare(1, settings(true)) === need);
  assert.ok(Math.abs(shortRations.burnShare((from + full) / 2, settings(true)) - (1 + need) / 2) < 1e-9);
  const dwarf = { needs: { hunger: 0.92 } };
  shortRations.easeHunger(dwarf, 0.9, settings(true));
  assert.ok(Math.abs(dwarf.needs.hunger - (0.9 + 0.02 * need)) < 1e-9);
  // Hunger eased by a meal is never made worse.
  shortRations.easeHunger(dwarf, 0.95, settings(true));
  assert.ok(dwarf.needs.hunger < 0.95);
  const stored = (grainPerTick) => {
    const own = gameConfig(false);
    own.preservation.spoilage.grainPerTick = grainPerTick;
    const state = { tick: 1, stockpile: { food: 100, provisions: 0 }, agriculture: { grain: 80 }, structures: [] };
    updatePreservation(state, own, null);
    return state;
  };
  const fresh = config.preservation.spoilage.freshPerTick;
  assert.ok(Math.abs(stored(0).stockpile.food - 100 * (1 - fresh)) < 1e-9 && stored(0).agriculture.grain === 80);
  const kept = stored(0.0001);
  assert.ok(Math.abs(kept.stockpile.food - (100 - 20 * fresh - 80 * 0.0001)) < 1e-9);
  assert.ok(Math.abs(kept.agriculture.grain - 80 * (1 - 0.0001)) < 1e-9);
}

// No ale while the bread does not reach the next harvest, sheaves counted.
function checkBreadFirst() {
  const config = gameConfig(true);
  config.structures.brewery.pauseWhenFoodRatioBelow = 0;
  const season = config.seasons.durationTicks;
  const at = (tick, food, sheaves = 0) => ({ tick, stockpile: { food, provisions: 0, beer: 0 }, dwarves: [{}], agriculture: { sheaves }, production: { needPerTick: { food: 0.1 } } });
  assert.equal(shouldPauseBrewing(at(0, 1), config), false);
  config.workPlan.brewing.breadFirst = true;
  // Spring: two seasons of bread to the autumn; winter: three.
  assert.equal(shouldPauseBrewing(at(0, 0.1 * season * 2 - 1), config), true);
  assert.equal(shouldPauseBrewing(at(0, 0.1 * season * 2 + 1), config), false);
  assert.equal(shouldPauseBrewing(at(season * 3, 0.1 * season * 2 + 1), config), true);
  assert.equal(shouldPauseBrewing(at(season * 3, 0, 0.1 * season * 3 + 1), config), false);
}

// The council's word on families: restraint from a thin barn, an omen the barn cannot carry, taken land or sickness.
function checkFamilies() {
  const config = gameConfig(true);
  config.demography.births.enabled = true;
  const { game } = settled(config);
  const family = (storeYears, omen, free, sick) => {
    const need = game.demography.need || 1;
    Object.assign(game.demography, { storeYears, need, capacity: free ? 2 : 1, slowSupply: 1 });
    game.demographyLand = { ...(game.demographyLand || {}), value: free ? need * 3 : 0 };
    game.climate.omen = omen;
    game.health.outbreak = sick ? { active: true, untilTick: game.tick + 100 } : null;
    return withoutRandom(() => decideCouncilLevers(game, config).family);
  };
  assert.equal(family(1, 1, true, false), 1, 'a full barn and free land');
  assert.equal(family(0.7, 1, true, false), 0.5);
  assert.equal(family(0.3, 1, true, false), 0, 'a thin barn');
  assert.equal(family(0.7, 0.6, true, false), 0, 'an omen the barn cannot carry');
  assert.equal(family(1, 0.6, true, false), 1, 'an omen a full barn carries');
  assert.equal(family(1, 1, false, false), 0, 'no land left');
}

// The reserve against a poor harvest (`ai.steward.reserve`): how long the barn must last at each season, each half on its
// own switch, the older rules above it, and a policy's own levers left alone.
function checkReserve() {
  const { barnThin, reserveSettings, yearsToHarvestIn } = require('../../src/simulation/council/reserve');
  const { withCouncilLevers } = require('../../src/simulation/council/council_levers');
  const { applyLevers, leverValueFor, getLeverSetting } = require('../../src/simulation/council/levers');
  const config = gameConfig(true);
  config.demography.births.enabled = true;
  config.ai.steward.reserve.families.enabled = false;
  config.ai.steward.reserve.land.enabled = false;
  const { game } = settled(config);
  const order = config.seasons.order;
  const at = (name, storeYears) => {
    game.season = { ...game.season, name, index: order.indexOf(name), tickInSeason: 1, duration: 200 };
    const need = game.demography.need || 1;
    Object.assign(game.demography, { storeYears, need, capacity: 2, slowSupply: 1 });
    game.demographyLand = { ...(game.demographyLand || {}), value: need * 3 };
    game.climate.omen = 1;
    game.health.outbreak = null;
  };
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not near ${b}`);
  for (const [name, years] of [['winter', 1], ['spring', 0.75], ['summer', 0.5], ['autumn', 0.25]]) {
    at(name, 1);
    near(yearsToHarvestIn(game, config), years);
  }
  const settings = reserveSettings(config);
  at('winter', 1.4);
  assert.equal(barnThin(game, config, settings), true);
  at('winter', 1.6);
  assert.equal(barnThin(game, config, settings), false);
  const variant = (families, land) => {
    const own = structuredClone(config);
    own.ai.steward.reserve.families.enabled = families;
    own.ai.steward.reserve.land.enabled = land;
    return own;
  };
  const decide = (own) => withoutRandom(() => decideCouncilLevers(game, own));
  at('winter', 1.2);
  const off = decide(config);
  assert.deepEqual([off.family, off.land], [1, 0.5], 'off: the older rules');
  assert.deepEqual(decide(variant(true, false)), { ...off, family: 0.5 }, 'families alone');
  const more = decide(variant(false, true));
  assert.deepEqual({ ...more, land: 0.5 }, off, 'land alone');
  const state = {};
  applyLevers(state, config, { levers: more });
  near(getLeverSetting(state, 'agriculture.plan.coverage', 0), config.agriculture.plan.coverage / config.ai.steward.reserve.land.poorYear);
  at('winter', 0.3);
  assert.equal(decide(variant(true, true)).family, 0, 'the older alarm asks for more');
  at('winter', 2);
  assert.deepEqual(decide(variant(true, true)), decide(config), 'a barn that lasts changes nothing');
  assert.equal(leverValueFor(config, 'land', 1), 0);
  assert.equal(leverValueFor(config, 'land', 99), 1);
  assert.equal(leverValueFor(config, 'land', config.agriculture.plan.coverage), 0.5);
  at('winter', 1.2);
  delete game.councilLevers;
  const played = withoutRandom(() => withCouncilLevers(game, variant(true, true), { levers: { family: 0.9, land: 0.8 } })).levers;
  assert.deepEqual([played.family, played.land], [0.9, 0.8], 'a policy decides for itself');
}

// A full barn (`agriculture.barn`): what is missing until the next harvest is in and `carryYears` more; each part on its own
// switch: more fields planned, no ale, fewer births; nothing once the barn is full or with the switches off.
function checkBarn() {
  const { barnGap, barnSettings } = require('../../src/simulation/land/full_barn');
  const { birthFactors, birthsSettings } = require('../../src/simulation/people/births');
  const { updateAgriculture } = require('../../src/simulation/land/agriculture');
  const shipped = barnSettings(loadConfig());
  assert.deepEqual([shipped.fields.enabled, shipped.ale.enabled, shipped.births.enabled], [true, true, true]);
  const config = gameConfig(true);
  config.structures.brewery.pauseWhenFoodRatioBelow = 0;
  config.agriculture.plan.coverage = 0;
  config.agriculture.barn = { carryYears: 1, fields: { enabled: false, fillYears: 2 }, ale: { enabled: false }, births: { enabled: false, cut: 0.5 } };
  const { game, runtime } = settled(config);
  const order = config.seasons.order;
  const year = config.seasons.durationTicks * order.length;
  const need = 0.1;
  const at = (season, years) => {
    game.season = { ...game.season, name: season, index: order.indexOf(season), tickInSeason: 1, duration: config.seasons.durationTicks };
    game.production = { ...game.production, needPerTick: { ...game.production.needPerTick, food: need } };
    Object.assign(game.stockpile, { food: need * year * years / 2, provisions: need * year * years / 4, beer: 0 });
    game.agriculture.sheaves = need * year * years / 4;
    game.agriculture.season = season;
  };
  const rules = barnSettings(config);
  for (const [season, full] of [['winter', 2], ['spring', 1.75], ['summer', 1.5], ['autumn', 1.25]]) {
    at(season, 0.5);
    const gap = barnGap(game, config, rules);
    assert.ok(Math.abs(gap.food - need * (year * (full - 0.5) - 1)) < 1e-6 && Math.abs(gap.share - gap.food / (need * (year * full - 1))) < 1e-9, season);
    at(season, full + 0.01);
    assert.deepEqual(barnGap(game, config, rules), { food: 0, share: 0 }, `${season}, a full barn`);
  }
  const on = (part) => { const own = structuredClone(config); own.agriculture.barn[part].enabled = true; return own; };
  const planned = (own) => {
    game.tick = own.agriculture.plan.intervalTicks * 100;
    game.structures = game.structures.filter((entry) => entry.type !== 'field');
    game.agriculture.planned = [];
    withoutRandom(() => updateAgriculture(game, own, runtime));
    return game.agriculture.planned.length;
  };
  const brews = (own) => !shouldPauseBrewing(game, own);
  const factor = (own) => Object.fromEntries(birthFactors(game, birthsSettings(own), own)).barn;
  at('spring', 0.875);
  assert.equal(planned(config), 0);
  assert.ok(planned(on('fields')) > 0, 'land for the missing food');
  assert.deepEqual([brews(config), brews(on('ale'))], [true, false]);
  assert.equal(factor(config), undefined);
  assert.ok(Math.abs(factor(on('births')) - 0.75) < 1e-3, 'half a barn holds back a quarter');
  at('spring', 1.8);
  assert.deepEqual([planned(on('fields')), brews(on('ale')), factor(on('births'))], [0, true, 1], 'a full barn asks for nothing');
}

// The land left to break (`demography.prosperity.ploughableOnly`): the lanes around the field blocks, which no field
// may take, are not free land; with the switch off they are counted as before.
function checkPloughable() {
  const { updateDemography } = require('../../src/simulation/people/demography');
  const config = gameConfig(true);
  const { game, runtime } = settled(config);
  const center = game.villages[0].center;
  const lane = config.agriculture.districts.lane;
  const left = (only, blocks) => {
    const own = structuredClone(config);
    own.demography.prosperity.ploughableOnly = only;
    delete game.demographyLand;
    game.agriculture.districts = blocks;
    withoutRandom(() => updateDemography(game, own, runtime));
    return game.demographyLand.value;
  };
  const w = 5;
  const h = 4;
  const blocks = [];
  for (let y = 1; y + h < game.mapLayers.height; y += h + lane) for (let x = 1; x + w < game.mapLayers.width; x += w + lane) blocks.push({ id: blocks.length + 1, village: 1, x, y, w, h });
  assert.ok(center && blocks.length > 4);
  assert.equal(left(true, []), left(false, []), 'without field blocks nothing changes');
  assert.equal(left(false, blocks), left(false, []), 'off: the lanes count as free land');
  const honest = left(true, blocks);
  assert.ok(honest > 0 && honest < left(false, blocks) * 0.85, 'on: the blocks\' own cells count, their lanes do not');
}

// A new colony twenty ticks old.
function settled(config) {
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  return { game: play(config, 20), runtime };
}

// Fields planned village by village (`agriculture.plan.perVillage`): three villages plan up to three times as many a check.
function checkPerVillage() {
  const { updateAgriculture } = require('../../src/simulation/land/agriculture');
  const planned = (perVillage, villages) => {
    const config = gameConfig(false);
    config.agriculture.plan.perVillage = perVillage;
    const { game, runtime } = settled(config);
    const interval = config.agriculture.plan.intervalTicks;
    Object.assign(game, { tick: Math.ceil(game.tick / interval) * interval });
    game.villages = Array.from({ length: villages }, (_, i) => ({ ...game.villages[0], id: i + 1 }));
    game.production.needPerTick.food = 100;
    const work = () => game.agriculture.planned.length + ((game.agriculture.raises || []).length);
    const before = work();
    updateAgriculture(game, config, runtime);
    return work() - before;
  };
  const one = planned(false, 1);
  assert.ok(one > 0, 'a hungry colony plans no field');
  assert.equal(planned(true, 1), one, 'one village plans the same either way');
  assert.equal(planned(false, 3), one, 'off, three villages plan as one');
  assert.equal(planned(true, 3), one * 3, 'on, each village plans its own');
}

// The land to break as the council's decision (`land` lever, STRUGGLE.md 5.2): custom at the middle, less and more at the
// ends; the council leaves it at custom.
function checkLand() {
  const { updateAgriculture } = require('../../src/simulation/land/agriculture');
  const { applyLevers } = require('../../src/simulation/council/levers');
  const { decideCouncilLevers } = require('../../src/simulation/council/council_levers');
  const planned = (u) => {
    const config = gameConfig(false);
    config.agriculture.plan.maxPerCheck = 1000;
    const { game, runtime } = settled(config);
    const interval = config.agriculture.plan.intervalTicks;
    Object.assign(game, { tick: Math.ceil(game.tick / interval) * interval });
    game.agriculture.planned = [];
    delete game.levers;
    if (u !== null) applyLevers(game, config, { levers: { land: u } });
    updateAgriculture(game, config, runtime);
    return game.agriculture.planned.length + (game.agriculture.raises || []).length;
  };
  const custom = planned(null);
  assert.equal(planned(0.5), custom, 'the middle of the lever is the custom');
  assert.ok(planned(0) < custom && planned(1) > custom, 'the lever breaks no more and no less land');
  const config = gameConfig(true);
  assert.equal(decideCouncilLevers(play(config, 5), config).land, 0.5, 'the council follows the custom');
}

// A wood felled by a few hands (`agriculture.clearing.hands`): each fells its part, the last one opens the field.
function checkClearing() {
  const { getTaskProvider } = require('../../src/simulation/economy/v2_tasks');
  const provider = getTaskProvider('farm');
  const demand = (hands) => {
    const config = gameConfig(false);
    config.agriculture.clearing.hands = hands;
    const game = play(config, 5);
    const grid = game.terrain.types;
    let site = null;
    for (let y = 2; y < grid.length - 2 && !site; y += 1) for (let x = 2; x < grid[0].length - 2 && !site; x += 1) {
      if (grid[y][x] === 'forest' && !game.structures.some((s) => s.x === x && s.y === y) && !game.nodes.some((n) => n.x === x && n.y === y)) site = { x, y, clear: true };
    }
    game.agriculture.planned = [site];
    return { config, game, site, offers: () => provider.demand(game, config).filter((task) => task.data.action === 'till') };
  };
  const alone = demand(1).offers();
  assert.equal(alone.length, 1);
  const gang = demand(5);
  const parts = gang.offers();
  assert.equal(parts.length, 5, 'five hands take five parts');
  assert.ok(Math.abs(parts.reduce((sum, task) => sum + task.workTicks, 0) - alone[0].workTicks) < 1e-9, 'the work is shared, not multiplied');
  const fields = () => gang.game.structures.filter((s) => s.type === 'field').length;
  const before = fields();
  parts.forEach((task, index) => {
    assert.equal(fields(), before, 'the field opens before the wood is felled');
    provider.complete(gang.game, gang.config, { data: task.data });
    if (index < 4) assert.equal(gang.offers().length, 4 - index, 'a felled part is offered again');
    if (index < 4) assert.equal(provider.resolve(gang.game, gang.config, { data: task.data }), null);
  });
  assert.equal(fields(), before + 1, 'the last part opens the field');
  assert.equal(gang.game.agriculture.planned.length, 0);
}

function checkMap() {
  const config = gameConfig(true);
  config.display.day_night.enabled = false;
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const game = structuredClone(play(config, 2200));
  game.season.name = 'summer';
  game.agriculture.sheaves = 400;
  game.climate.current.drought = true;
  game.dwarves.forEach((dwarf, i) => { if (i % 2) dwarf.state.health = 0.3; });
  const fields = game.structures.filter((s) => s.type === 'field' && s.crop);
  assert.ok(fields.length > 3);
  fields.forEach((field) => { field.crop.stage = 'idle'; field.crop.resting = false; });
  if (!game.structures.some((s) => s.type === 'well')) {
    const spot = fields.pop();
    spot.type = 'well'; delete spot.crop;
  }
  const before = JSON.stringify([game.structures, game.dwarves]);
  const frame = withoutRandom(() => renderFrame(game, config, runtime));
  assert.equal(JSON.stringify([game.structures, game.dwarves]), before, 'drawing changed the state');
  const map = config.display.colors.map;
  const keys = ['dwarf_weak', 'field_unsown', 'sheaves', 'well_low'];
  for (const key of keys) assert.ok(frame.includes(map[key]), `the map draws no ${key}`);
  assert.equal(sheafStacks(game, config, new Set()).length, Math.min(Math.ceil(400 / config.display.hardship_view.food_per_stack), game.structures.filter((s) => s.type === 'house').length));
  const viewOff = structuredClone(config);
  viewOff.display.hardship_view.enabled = false;
  const plain = withoutRandom(() => renderFrame(game, viewOff, runtime));
  for (const key of keys) assert.ok(!plain.includes(map[key]), `${key} drawn with the view off`);
  const off = gameConfig(false);
  assert.deepEqual(hardshipLegendEntries(off), []);
  assert.equal(dwarfWeak(game.dwarves[1], off), false);
  assert.equal(hardshipLegendEntries(config).length, 4);
  for (const language of ['en', 'it']) {
    const spoken = structuredClone(config);
    spoken.display.language = language;
    for (const [, label] of hardshipLegendEntries(config)) assert.ok(!/legend\./.test(translate(spoken, `legend.entries.${label.replace(/ /g, '_')}`, null, label)));
    const text = JSON.stringify(withoutRandom(() => buildColonyReport('economy', game, spoken)));
    assert.ok(text.includes(language === 'en' ? 'Barn and seed' : 'Granaio e semente'), `no barn row in ${language}`);
  }
  assert.ok(!JSON.stringify(buildColonyReport('economy', game, off)).includes('Barn and seed'));
}

// The schism's balance (`schism.balance`, E338): dissent rises with want and settles in plenty, at rest and not at the
// ceiling; a phase is left only `phase_margin` below its threshold; off, the old rule climbs in plenty too.
function checkSchism() {
  const { updateSchism } = require('../../src/simulation/culture/schism');
  const config = loadConfig();
  const balance = config.schism.balance;
  assert.ok(balance.enabled, 'on by default');
  const old = structuredClone(config);
  old.schism.balance.enabled = false;
  const game = (hunger) => ({ tick: 1, stockpile: { food: 1e5, provisions: 0, water: 1e5 }, structures: [], events: [], eventLog: [],
    production: { needPerTick: { food: 1 } }, lastPriorities: [{ resource: 'food', score: 1 }],
    dwarves: Array.from({ length: 20 }, (_, k) => ({ id: `dwarf_${k}`, needs: { hunger, thirst: 0 }, state: { morale: 0.77 } })) });
  const run = (state, cfg, ticks) => { for (let k = 0; k < ticks; k += 1, state.tick += 1) updateSchism(state, cfg); return state.schism.pressure; };
  const calm = game(0.1);
  assert.ok(Math.abs(run(calm, config, 2400) - balance.rest_pressure) < 0.03, `a fed colony rests: ${calm.schism.pressure}`);
  assert.equal(calm.schism.phase, 'concord');
  const rested = calm.schism.pressure;
  for (const dwarf of calm.dwarves) dwarf.needs.hunger = 0.9;
  assert.ok(run(calm, config, 800) > rested + 0.15, `a hungry year divides it: ${calm.schism.pressure}`);
  const divided = calm.schism.pressure;
  for (const dwarf of calm.dwarves) dwarf.needs.hunger = 0.1;
  assert.ok(run(calm, config, 1600) < divided - 0.15, `and plenty settles it: ${calm.schism.pressure}`);
  assert.ok(run(game(0.1), old, 2400) > balance.rest_pressure + 0.15, 'off: the old rule climbs in plenty');
}

function checkReplay() {
  const run = () => { const g = play(gameConfig(true), 1500); return JSON.stringify([g.dwarves, g.stockpile, g.agriculture]); };
  assert.equal(run(), run());
}

for (const [name, check] of [['pure pieces', () => withoutRandom(checkPurePieces)], ['threshing', () => withoutRandom(checkThreshing)], ['seed', checkSeed], ['bought', checkSeedBought], ['spiral', checkSpiral], ['births', () => withoutRandom(checkBirthsPure)], ['cost', () => withoutRandom(checkBirthCost)], ['first', checkFirstThings], ['wells', checkWells], ['village water', checkVillageWater], ['frailty', checkFrailty], ['living', checkLiving], ['reaping', checkReaping], ['cut', checkCutBroughtIn], ['sowing', checkSowing], ['murrain', checkMurrain], ['rains', checkLongRains], ['famine', checkFamine], ['nearest', () => withoutRandom(checkNearestWork)], ['harvest first', checkHarvestFirst], ['bell', () => withoutRandom(checkBell)], ['rations', () => withoutRandom(checkRations)], ['bread', () => withoutRandom(checkBreadFirst)], ['families', checkFamilies], ['reserve', checkReserve], ['barn', checkBarn], ['ploughable', checkPloughable], ['villages', checkPerVillage], ['land', checkLand], ['clearing', checkClearing], ['map', checkMap], ['schism', () => withoutRandom(checkSchism)], ['replay', checkReplay]].filter(([name]) => !process.env.SECTION || name === process.env.SECTION)) {
  const started = Date.now();
  check();
  console.log(`ok ${name} (${Date.now() - started} ms)`);
}
console.log('struggle contracts passed');
