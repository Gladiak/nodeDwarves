#!/usr/bin/env node
'use strict';

// Salt for the land, weirs, ice and swimming (FISHING.md 14; `salt.rock`, `salt.preserve`, `salt.herds`,
// `fishing.weirs`, `waterCrossing`, all off until measured). With the switches off a game keeps none of their state.
// The crossing rules: a river forded and a lake swum out of the frost, both walked on the ice, a bridge walked dry, the
// path delays keyed by season and roads, thin ice at the ends of the frost only. The salt store never goes negative
// and leaves the herds' reserve. On a seeded game played with everything on: rock salt mined, the herds licking and
// the granaries salting, the store within its bounds every tick, every weir on a river with a run within its number
// and spacing, its trap within its cap, the run shared by weirs and huts within its share, the fords, the ice and the
// thin ice walked, the frozen water in its ice colours, a dwarf in open water on its water-blue background, the lens
// and the Colony Report in English and Italian without a raw key; a dwarf on thin ice may drown (avoidable, told in
// the Event Log, translated); the same seed plays the same books. Bridges on the ways in use: the busiest water cell
// with enough uses and no road tile queued as a bridge, uses halved with time, bridges raised on the river and lake
// cells the game's dwarves cross; with `flightByPath` the run home before a raid walks the travel field.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { renderFrame } = require('../../src/render');
const { getTerrainMoveDelay } = require('../../src/simulation/land/terrain');
const { getWaterCrossingSettings, isThinIce, onBridge } = require('../../src/simulation/land/ice');
const { updateWaterCrossing, planBridges } = require('../../src/simulation/people/water_crossing');
const { handleRaidPanic } = require('../../src/simulation/people/dwarf_actions');
const { addSalt, takeSalt, saltStock, herdSaltReserve } = require('../../src/simulation/economy/salt');
const { fishBodies } = require('../../src/simulation/land/fish_stocks');
const { weirsView } = require('../../src/render/map/fishery_view');
const { selectPriorityVisibleDwarves } = require('../../src/render/map/dwarf_visibility');
const { buildSeasonalColorContext } = require('../../src/render/map/seasonal_colors');
const { getResolvedDisplayColors } = require('../../src/render/colors');
const { lensTranslator, tileInfo } = require('../../src/render/lens/lens_text');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { translateEventText } = require('../../src/render/event_text');
const { AVOIDABLE_CAUSES } = require('../../src/ai/outcome_reward');

const SEED = 304;
const TICKS = 6000;
const RAW = /(lens|report)\.[a-z_]+\.|\{[a-z_]+\}/;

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

function gameConfig(on) {
  const config = loadConfig();
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.salt.rock.enabled = on;
  config.salt.preserve.enabled = on;
  config.salt.herds.enabled = on;
  config.fishing.weirs.enabled = on;
  config.waterCrossing.enabled = on;
  config.waterCrossing.bridges.enabled = on;
  config.waterCrossing.flightByPath = on;
  return config;
}

function play(config, ticks, onTick) {
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try {
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const state = createInitialState(config, runtime);
    for (let t = 1; t <= ticks; t += 1) {
      stepState(state, config, runtime, null);
      if (onTick) onTick(state, t);
    }
    return { state, runtime };
  } finally {
    Math.random = original;
  }
}

function checkOff() {
  const { state } = play(gameConfig(false), 1500);
  assert.equal(state.waterCrossing, undefined, 'the crossing rules off keep no crossing state');
  assert.ok(!(state.fishery && state.fishery.weirs), 'weirs off keep no weirs');
  const stats = state.seaWorks && state.seaWorks.stats;
  assert.ok(!stats || (stats.rockSalt === undefined && stats.saltUsed === undefined), 'land salt off mines and uses none');
  const herdFactors = state.modifierLedger && state.modifierLedger.herdYield && state.modifierLedger.herdYield.food
    && state.modifierLedger.herdYield.food.factors;
  assert.ok(!(herdFactors && herdFactors.salt !== undefined), 'and the herds keep no salt factor (haymaking may add its own)');
}

// The crossing rules on a small synthetic map: river, lake, a bridge and plain.
function checkCrossingRules() {
  const config = gameConfig(true);
  const settings = getWaterCrossingSettings(config);
  const season = (name, tickInSeason = 100) => ({ name, tickInSeason, duration: config.seasons.durationTicks });
  const state = {
    terrain: { types: [['river', 'lake', 'river', 'plain']], width: 4, height: 1 },
    roads: { types: [[null, null, 'bridge', null]], version: 3 },
    season: season('summer'),
  };
  const delay = (x) => getTerrainMoveDelay(state, config, x, 0);
  assert.equal(delay(0), settings.fordDelay, 'a river is forded out of the frost');
  assert.equal(delay(1), settings.swimDelay, 'a lake is swum');
  assert.equal(delay(2), 0, 'a bridge is walked dry');
  assert.equal(delay(3), getTerrainMoveDelay(state, gameConfig(false), 3, 0), 'land keeps its delay');
  state.season = season('winter');
  assert.equal(delay(0), settings.ice.delay, 'a frozen river is walked');
  assert.equal(delay(1), settings.ice.delay, 'a frozen lake is walked');
  assert.equal(getTerrainMoveDelay(state, gameConfig(false), 1, 0), getTerrainMoveDelay({ ...state, season: season('summer') }, gameConfig(false), 1, 0),
    'with the switch off the water ignores the season');
  const duration = config.seasons.durationTicks;
  assert.equal(isThinIce({ season: season('winter', 1) }, settings), true, 'the ice is thin as the frost begins');
  assert.equal(isThinIce({ season: season('winter', duration / 2) }, settings), false, 'and sound in its middle');
  assert.equal(isThinIce({ season: season('winter', duration) }, settings), true, 'and thin again as it ends');
  assert.equal(isThinIce({ season: season('summer', 1) }, settings), false, 'open water is no ice');
  const twoSeasons = { ...settings, ice: { ...settings.ice, seasons: ['autumn', 'winter'] } };
  assert.equal(isThinIce({ season: season('winter', 1) }, twoSeasons), false, 'a frost of two seasons is sound where they meet');
  assert.equal(isThinIce({ season: season('autumn', 1) }, twoSeasons), true, 'and thin at its start');
}

// Bridges on the ways in use, on a small synthetic map: the busiest cell with `minUses` and no road tile is queued as a
// bridge on the road builders' queue; uses fade by half every `halfLifeTicks`.
function checkBridgePlan() {
  const bridges = getWaterCrossingSettings(gameConfig(true)).bridges;
  const min = bridges.minUses;
  const state = {
    tick: bridges.planEveryTicks,
    terrain: { types: [['river', 'river', 'lake', 'river']], spawnable: [[true, true, true, true]], width: 4, height: 1 },
    roads: { types: [[null, 'bridge', null, null]], queue: [], planned: {} },
  };
  const crossing = { use: { '0,0': min + 1, '1,0': min + 5, '2,0': min + 3, '3,0': min - 1 } };
  planBridges(state, bridges, crossing);
  assert.deepEqual(state.roads.queue, [{ x: 2, y: 0, type: 'bridge' }], 'the busiest cell without a road tile is queued as a bridge');
  assert.equal(crossing.use['2,0'], undefined, 'and its uses are spent');
  assert.equal(crossing.bridgesQueued, 1, 'counted');
  state.tick += bridges.planEveryTicks;
  planBridges(state, bridges, crossing);
  assert.deepEqual(state.roads.queue.map((entry) => entry.x), [2, 0], 'then the next busiest');
  state.tick += bridges.planEveryTicks;
  planBridges(state, bridges, crossing);
  assert.equal(state.roads.queue.length, 2, 'a cell under its minimum uses gets none');
  const fading = { use: { '3,0': 4, '0,0': 0.6 } };
  planBridges({ ...state, tick: bridges.halfLifeTicks }, bridges, fading);
  assert.deepEqual(fading.use, { '3,0': 2 }, 'uses halve with time and the faded ones go');
}

// With `flightByPath` a dwarf running home before a raid walks its home's travel field; without it, a straight line.
function checkFlight({ state, config }) {
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const houses = new Map(state.structures.filter((entry) => entry.type === 'house').map((house) => [house.id, house]));
  const runner = state.dwarves.find((dwarf) => houses.has(dwarf.homeId) && !dwarf.expedition && !dwarf.guildPartyId && !dwarf.underrealmDuty);
  assert.ok(runner, 'a dwarf with a house');
  const home = houses.get(runner.homeId);
  const saved = { raid: state.raid };
  state.raid = { ...(state.raid || {}), active: true };
  const run = (flight) => {
    // The old raids' run home (with raids of place a dwarf runs only at the bell or a beast near, to the nearest house).
    const settings = { ...config, raids: { ...config.raids, spatial: { ...config.raids.spatial, enabled: false } },
      waterCrossing: { ...config.waterCrossing, flightByPath: flight } };
    Object.assign(runner, { x: Math.max(0, home.x - 6), y: home.y, moveCooldown: 0, pathTargetKey: null });
    handleRaidPanic(runner, state, settings, runtime);
    return runner.pathTargetKey;
  };
  assert.equal(run(true), `home:${runner.homeId}`, 'the run home walks the home\'s travel field');
  assert.equal(run(false), null, 'and without the setting a straight line');
  state.raid = saved.raid;
}

function checkSaltStore() {
  const state = { structures: [] };
  assert.equal(saltStock(state), 0, 'no store, no salt');
  addSalt(state, 2, 'rock');
  assert.equal(takeSalt(state, 5, 'herds'), 2, 'a use takes at most what is in store');
  assert.equal(saltStock(state), 0, 'and the store never goes below zero');
  assert.equal(state.seaWorks.stats.rockSalt, 2, 'rock salt is booked by its source');
  assert.equal(state.seaWorks.stats.saltUsed.herds, 2, 'and the use by its own');
  state.structures.push({ type: 'farm', herd: { animals: 10 } });
  assert.equal(herdSaltReserve(state, gameConfig(false), 0.5), 0, 'no reserve with the herds off');
  const on = gameConfig(true);
  assert.ok(Math.abs(herdSaltReserve(state, on, 0.5) - 10 * on.salt.herds.perAnimalYear * 0.5) < 1e-12, 'the reserve is the herds\' licks');
}

function checkOn() {
  const config = gameConfig(true);
  const weirSettings = config.fishing.weirs;
  const share = config.fishing.runs.share;
  let saltedMost = 0;
  const { state, runtime } = play(config, TICKS, (s) => {
    const salt = saltStock(s);
    assert.ok(salt >= -1e-9, `salt in store is never negative (${salt})`);
    assert.ok(salt <= 2 * config.salt.target + 2, `salt in store stays within its bounds (${salt})`);
    saltedMost = Math.max(saltedMost, Number((s.fishery && s.fishery.slow && s.fishery.slow.salted) || 0));
    for (const weir of (s.fishery && s.fishery.weirs) || []) assert.ok(weir.trap <= weirSettings.trapCap + 1e-9, 'a trap holds at most its cap');
    for (const book of Object.values((s.fishery && s.fishery.books) || {})) {
      if (book.runPassing === undefined) continue;
      assert.ok(book.runTaken <= book.runPassing * share + 1e-9, 'weirs and huts together take at most the run\'s share');
    }
  });
  const stats = state.seaWorks.stats;
  assert.ok(stats.rockSalt > 0, 'the mines turn out rock salt');
  assert.ok(stats.saltUsed.herds > 0, 'the herds lick it');
  assert.ok(stats.saltUsed.preserve > 0, 'the granaries salt with it');
  // At any point of the run: a hungry colony may have eaten them all by its end.
  assert.ok(saltedMost > 0, 'salted provisions keep longer');
  const factor = state.modifierLedger.herdYield.food.factors.salt;
  assert.ok(factor >= config.salt.herds.withoutSalt && factor <= 1, 'the herds\' salt factor lies between its floor and 1');
  // Weirs: on rivers with a run, within their number and spacing, the glyph pointing along the river.
  const { bodies, index, width } = fishBodies(state.terrain, config);
  const weirs = state.fishery.weirs;
  assert.ok(weirs.length > 0 && state.fishery.weirStats.caught > 0, 'weirs are built and catch fish');
  for (const weir of weirs) {
    const body = bodies[index[weir.y * width + weir.x]];
    assert.ok(body && body.id === weir.bodyId && body.kind === 'river' && body.run, 'a weir stands on its river, which has a run');
    assert.ok(weirs.filter((other) => other.bodyId === body.id).length <= Math.floor(body.cells / weirSettings.riverCells), 'within its river\'s number');
    assert.ok(weirs.every((other) => other === weir || Math.abs(other.x - weir.x) + Math.abs(other.y - weir.y) >= weirSettings.spacing), 'and apart');
  }
  for (const view of weirsView(state)) assert.ok(['weir_east', 'weir_west'].includes(view.symbolKey) && config.symbols[view.symbolKey], 'a weir is drawn with its glyph');
  // Water is walked over but never built on (`display.terrain.buildBlocked`): no structure stands in a river or a lake.
  const blocked = new Set(['river', 'lake']);
  const wet = (state.structures || []).filter((s) => blocked.has(state.terrain.types[s.y][s.x])).map((s) => `${s.type}@${s.x},${s.y}`);
  assert.deepEqual(wet, [], 'no structure stands in the water');
  // Crossings walked.
  const crossing = state.waterCrossing.stats;
  assert.ok(crossing.ford > 0 && crossing.ice > 0 && crossing.thinIce > 0, 'dwarves ford, walk the ice and the thin ice');
  // Bridges raised where the dwarves cross.
  const bridged = [];
  state.roads.types.forEach((row, y) => row.forEach((type, x) => { if (type === 'bridge') bridged.push(state.terrain.types[y][x]); }));
  assert.ok(state.waterCrossing.bridgesQueued > 0, 'bridges are planned on the ways in use');
  assert.ok(bridged.filter((type) => type === 'river' || type === 'lake').length > 0, 'and raised over the water');
  // The frozen water's colours in winter, the open water's in summer.
  const colors = getResolvedDisplayColors(config);
  const ice = config.waterCrossing.ice.colors;
  const winter = { ...state, season: { name: 'winter', index: 3, globalIndex: 3, tickInSeason: 100, duration: 200 } };
  const summer = { ...state, season: { name: 'summer', index: 1, globalIndex: 1, tickInSeason: 100, duration: 200 } };
  assert.equal(buildSeasonalColorContext(winter, config, state.terrain, colors).palettes.to.river, ice.river, 'a frozen river in the ice colour');
  assert.equal(buildSeasonalColorContext(winter, config, state.terrain, colors).palettes.to.lake, ice.lake, 'and a frozen lake');
  assert.notEqual(buildSeasonalColorContext(summer, config, state.terrain, colors).palettes.to.river, ice.river, 'open water keeps its colour');
  // A dwarf in open water on its water-blue background (summer).
  // A dwarf the map draws (it draws a bounded number of them, the story's first).
  const swimmer = selectPriorityVisibleDwarves(state, config).find((dwarf) => !dwarf.guildPartyId) || state.dwarves[0];
  let water = null;
  state.terrain.types.forEach((row, y) => row.forEach((type, x) => { if (!water && type === 'river' && x < 60 && y > 15 && !state.roads.types[y][x] && !onBridge(state, x, y)) water = { x, y }; }));
  assert.ok(water, 'the world has a river to swim');
  const saved = { x: swimmer.x, y: swimmer.y, season: state.season };
  Object.assign(swimmer, water);
  state.season = summer.season;
  // Drawn without the story's focus, whose emphasis tints the cells around what it follows.
  const unfocused = { ...state };
  delete unfocused.story;
  const frame = String(renderFrame(unfocused, config, runtime));
  assert.ok(frame.includes(colors.map.dwarf_in_water), 'a dwarf in open water is drawn on its water background');
  Object.assign(swimmer, { x: saved.x, y: saved.y });
  state.season = saved.season;
  // The lens on the water and on a weir, and the report's salt row, in English and Italian.
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    for (const cell of [water, weirs[0]]) {
      const text = JSON.stringify(tileInfo(state, lang, cell.x, cell.y, 0, tr));
      assert.ok(!RAW.test(text), `the lens in ${language} has no raw key or placeholder: ${text}`);
    }
    assert.ok(JSON.stringify(tileInfo(state, lang, weirs[0].x, weirs[0].y, 0, tr)).includes(tr('lens.detail.weir')), 'the lens names the weir');
    const report = JSON.stringify(buildColonyReport('economy', state, lang));
    assert.ok(!/report\.(rows|economy)\./.test(report), `the report in ${language} has no raw key`);
    assert.ok(report.includes(tr('report.rows.salt')), `the report in ${language} has its salt row`);
  }
  return { state, config };
}

// A dwarf on thin ice may drown: an avoidable death, counted by kind and told in the Event Log (translated).
function checkDrowning({ state, config }) {
  const risky = structuredClone(config);
  risky.waterCrossing.ice.thinRisk = 1;
  let ice = null;
  state.terrain.types.forEach((row, y) => row.forEach((type, x) => { if (!ice && (type === 'river' || type === 'lake')) ice = { x, y }; }));
  const victim = state.dwarves.find((dwarf) => !dwarf.expedition && !dwarf.guildPartyId && !dwarf.underrealmDuty);
  const others = state.dwarves.filter((dwarf) => dwarf !== victim && dwarf.x === ice.x && dwarf.y === ice.y);
  for (const other of others) other.x = Math.max(0, ice.x - 3);
  Object.assign(victim, ice);
  state.season = { name: 'winter', index: 3, globalIndex: 3, tickInSeason: 1, duration: 200 };
  if (state.roads && state.roads.types && state.roads.types[ice.y]) state.roads.types[ice.y][ice.x] = null;
  const before = Number(state.deathsByCause.drowning || 0);
  const population = state.dwarves.length;
  const drownedBefore = Number(state.waterCrossing.stats.drowned.thinIce);
  updateWaterCrossing(state, risky);
  // With the risk at 1 every dwarf on the thin ice drowns, the one put there among them.
  const drowned = state.waterCrossing.stats.drowned.thinIce - drownedBefore;
  assert.ok(drowned >= 1, 'the dwarf on thin ice drowned');
  assert.ok(!state.dwarves.includes(victim), 'and is gone');
  assert.equal(state.dwarves.length, population - drowned, 'the drowned leave the colony');
  assert.equal(state.deathsByCause.drowning, before + drowned, 'booked as drownings');
  assert.ok(AVOIDABLE_CAUSES.includes('drowning'), 'an avoidable death');
  const told = state.events.find((message) => String(message.message || message).includes('thin ice'));
  assert.ok(told, 'the Event Log tells it');
  const text = String(told.message || told);
  const italian = translateEventText(text, { ...config, display: { ...config.display, language: 'it' } }, told);
  assert.notEqual(italian, text, 'and the Italian Event Log translates it');
}

function checkReplay() {
  const a = play(gameConfig(true), 3000).state;
  const b = play(gameConfig(true), 3000).state;
  assert.deepEqual(a.waterCrossing, b.waterCrossing, 'the same seed walks the same water');
  assert.deepEqual(a.fishery, b.fishery, 'and keeps the same fishery and weirs');
  assert.deepEqual(a.seaWorks, b.seaWorks, 'and the same salt');
}

checkOff();
checkCrossingRules();
checkBridgePlan();
checkSaltStore();
const played = checkOn();
checkFlight(played);
checkDrowning(played);
checkReplay();
console.log('[water and salt] contracts passed');
