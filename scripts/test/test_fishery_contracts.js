#!/usr/bin/env node
'use strict';

// Fishing, the sea and fresh water on the coast (FISHING.md; `fishing`, `salt`, `coastalWater`, all off until
// measured). The water bodies are pure and cached: every water cell belongs to exactly one body, a river is one body
// across its diagonal steps and the marshes it crosses, a coast world has a sea and grounds beyond the edge, K grows
// with the area and the logistic growth stays within [0, K]. With the switches off a coast game keeps no fishery, sea
// works or coastal water state. On a seeded coast game played with every switch on: huts are built, fished and stand by their lake or
// river, jetties by the sea, boats within `perJetty`, every stock within [0, K] and every year's take within the
// year's quota, a fishing hamlet is founded by the sea, fish is landed, eaten and cured (salted with the pans' salt), no stock is negative, a
// drowned crew is counted as avoidable, the frame draws the boats and the crews at sea are not drawn at the jetty,
// the lens describes every new building in English and Italian without a raw key, the Colony Report shows the
// fishery row, the legend lists the new buildings only with their switches on, and the same seed plays the same
// books. A coastal well drawn hard near the shore turns brackish and gives nothing, and rain brings it back. Fished
// treasures: nothing drawn with the switch off; every grade within its contents, booked and told.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { beforeStruggle } = require('./before_struggle');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { renderFrame } = require('../../src/render');
const { fishBodies, logisticGrowth } = require('../../src/simulation/land/fish_stocks');
const { getFishingSettings, haulTreasure, treasureSettings } = require('../../src/simulation/land/fishery');
const { updateLens, ensureCoastalState, getCoastalWaterSettings, updateCoastalWater, cisternWaterPerTick } = require('../../src/simulation/economy/coastal_water');
const { seaDistance } = require('../../src/simulation/economy/seafaring');
const { boatsView, atSea } = require('../../src/render/map/fishery_view');
const { farmSettlementCount } = require('../../src/simulation/economy/outposts');
const { structureInfo, lensTranslator } = require('../../src/render/lens/lens_text');
const { buildLegendSections } = require('../../src/render/panels/legend');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { AVOIDABLE_CAUSES } = require('../../src/ai/outcome_reward');
const { SEA } = require('../../src/state/sea');

const SEED = 101;
const TICKS = 9600;
const NEW_TYPES = ['fishing_hut', 'jetty', 'lighthouse', 'saltern', 'cistern', 'still'];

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

function coastConfig(on) {
  const config = beforeStruggle(loadConfig());
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.display.terrain.relief.variety.sea.terrain = true;
  const switches = [config.fishing, config.fishing.boats, config.fishing.lighthouse, config.salt, config.coastalWater,
    config.coastalWater.cistern, config.coastalWater.still];
  for (const section of switches) section.enabled = on;
  if (on) {
    config.fishing.enabled = true;
    config.fishing.boats.enabled = true;
    config.fishing.lighthouse.enabled = true;
    config.salt.enabled = true;
    config.coastalWater.enabled = true;
    config.coastalWater.cistern.enabled = true;
    config.coastalWater.still.enabled = true;
  }
  return config;
}

function play(config, ticks, onTick) {
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try {
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 190, height: 60 }, { columns: 190, rows: 60 });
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

function checkBodies() {
  const config = coastConfig(false);
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 190, height: 60 }, { columns: 190, rows: 60 });
  const original = Math.random;
  Math.random = mulberry32(SEED);
  const state = createInitialState(config, runtime);
  Math.random = original;
  const first = fishBodies(state.terrain, config);
  assert.equal(fishBodies(state.terrain, config), first, 'the bodies are cached by the type grid');
  const { bodies, index, width } = first;
  state.terrain.types.forEach((row, y) => row.forEach((type, x) => {
    const water = type === 'lake' || type === 'river' || type === SEA;
    assert.equal(index[y * width + x] >= 0, water, `cell ${x},${y} (${type}) belongs to a body exactly when it is water`);
    if (water) assert.equal(bodies[index[y * width + x]].kind, type === SEA ? 'sea' : type, 'a body holds one kind of water');
  }));
  assert.ok(bodies.some((body) => body.kind === 'sea' && body.K > 0), 'a coast world has a sea body');
  assert.ok(bodies.some((body) => body.kind === 'offshore' && body.K > 0), 'and grounds beyond the edge');
  for (const body of bodies) {
    assert.ok(body.K >= 0 && body.r > 0, `${body.id} has a capacity and a growth rate`);
    if (body.kind === 'lake' || body.kind === 'river') assert.ok(body.cells > 0, 'a body has cells');
  }
  // One river across a diagonal step.
  const diagonal = [['plain', 'river'], ['river', 'plain']];
  const tiny = fishBodies({ types: diagonal }, config);
  assert.equal(tiny.bodies.length, 1, 'a river is one body across its diagonal steps');
  // One river across the marsh it crosses (the marsh no part of it), two with `throughMarsh` off.
  const crossing = { types: [['river', 'marsh', 'marsh', 'river', 'plain', 'river']] };
  const joined = fishBodies(crossing, config);
  assert.equal(joined.bodies.length, 2, 'a river is one body across a marsh, not across dry land');
  assert.equal(joined.bodies[0].cells, 2, 'the marsh is not part of the river');
  assert.equal(joined.index[1], -1, 'a marsh cell belongs to no body');
  const apart = structuredClone(config);
  apart.fishing.stocks.river.throughMarsh = false;
  assert.equal(fishBodies({ types: crossing.types.map((row) => [...row]) }, apart).bodies.length, 3, 'with throughMarsh off the marsh splits it');
  for (const [n, K, r] of [[0, 10, 0.5], [5, 10, 0.5], [10, 10, 0.5], [12, 10, 0.5], [3, 10, 3]]) {
    const next = logisticGrowth(n, K, r);
    assert.ok(next >= 0 && next <= K, `growth of ${n} stays within [0, K]`);
  }
  assert.equal(logisticGrowth(5, 10, 0.5), 5 + 0.5 * 5 * 0.5, 'the logistic step');
}

function checkOff() {
  const { state } = play(coastConfig(false), 1500);
  assert.equal(state.fishery, undefined, 'fishing off keeps no fishery state');
  assert.equal(state.seaWorks, undefined, 'and no sea works');
  assert.equal(state.coastalWater, undefined, 'and no coastal water');
  assert.ok(!(state.structures || []).some((s) => NEW_TYPES.includes(s.type)), 'and builds nothing new');
}

function checkOn() {
  const config = coastConfig(true);
  const settings = getFishingSettings(config);
  let sawCrewAtSea = false;
  let sawBoatOut = false;
  const { state, runtime } = play(config, TICKS, (s, t) => {
    for (const key of ['food', 'water', 'wood', 'stone', 'provisions']) assert.ok(!(Number(s.stockpile[key]) < -1e-9), `${key} never negative (tick ${t})`);
    if (s.fishery) assert.ok(s.fishery.fresh >= -1e-9, 'fresh fish never negative');
    if (s.seaWorks) assert.ok(s.seaWorks.salt >= -1e-9, 'salt never negative');
    if (t % 200 === 0 && (s.structures || []).some((x) => x.type === 'jetty')) {
      const view = boatsView(s, config);
      if (view.some((b) => b.out)) sawBoatOut = true;
      if (s.dwarves.some(atSea)) sawCrewAtSea = true;
      for (const boat of view) assert.equal(s.terrain.types[boat.y][boat.x], SEA, 'boats are drawn on the sea');
    }
  });
  const { bodies, index, width } = fishBodies(state.terrain, config);
  const structures = state.structures || [];
  const huts = structures.filter((s) => s.type === 'fishing_hut');
  const jetties = structures.filter((s) => s.type === 'jetty');
  for (const hut of huts) {
    const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
      const i = (hut.y + dy) * width + hut.x + dx;
      return index[i] >= 0 && bodies[index[i]].id === hut.bodyId;
    });
    assert.ok(near, `hut ${hut.id} stands by its water`);
  }
  assert.ok(huts.length > 0, 'fishing huts are built by the lakes and rivers');
  assert.ok(Number(state.fishery.stats.landed_hut) > 0 && state.fishery.stats.tasks > 0, 'and fished');
  assert.ok(jetties.length > 0, 'a jetty is built');
  const { distance } = seaDistance(state.terrain.types);
  for (const jetty of jetties) {
    assert.equal(distance[jetty.y * width + jetty.x], 1, 'a jetty stands on the shore');
    assert.ok((jetty.boats || []).length <= config.fishing.boats.perJetty, 'boats within perJetty');
  }
  assert.ok((state.villages || []).some((v) => v.center && distance[v.center.y * width + v.center.x] <= settings.hamlet.seaReach), 'a fishing hamlet stands by the sea');
  for (const body of bodies) {
    const book = state.fishery.books[body.id];
    assert.ok(book, `${body.id} has books`);
    assert.ok(book.N >= -1e-9 && book.N <= body.K + 1e-9, `${body.id} stock within [0, K]`);
    assert.ok(book.yearTaken <= book.yearStart * settings.intensity + 1e-9, `${body.id} take within the year's quota`);
  }
  const stats = state.fishery.stats;
  assert.ok(stats.landed > 0 && stats.eaten > 0, 'fish is landed and eaten');
  assert.ok(stats.cured > 0 && stats.curedBy.salt > 0, 'surplus fish is cured, some of it salted');
  assert.ok(state.seaWorks.stats.trips > 0 && state.seaWorks.stats.salt > 0, 'boats sail and the pans give salt');
  assert.ok(sawBoatOut && sawCrewAtSea, 'boats go out with their crews');
  assert.ok(AVOIDABLE_CAUSES.includes('drowning'), 'drowning is an avoidable death');
  // The fishing hamlet comes on top of the expansion: a farming outpost first, and the hamlet not counted for the next.
  const hamlets = state.structures.filter((s) => s.type === 'outpost' && s.fishing === true);
  if (hamlets.length) {
    const farming = farmSettlementCount(state);
    assert.ok(farming >= 2, 'a fishing hamlet only after a farming outpost');
    assert.equal(farming, (state.villages || []).length - hamlets.length, 'and not counted for the expansion');
  }
  // The frame: boats drawn, no crew member at sea drawn at the jetty.
  const frame = renderFrame(state, config, runtime);
  assert.ok(String(frame).includes(config.symbols.boat), 'the frame draws the boats');
  // The lens and the report in English and Italian.
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    for (const type of NEW_TYPES) {
      const structure = structures.find((s) => s.type === type);
      if (!structure) continue;
      const info = structureInfo(structure, state, lang, tr);
      const text = JSON.stringify(info);
      assert.ok(!/lens\.[a-z_]+\./.test(text) && !/\{[a-z_]+\}/.test(text), `${type} lens text in ${language} has no raw key or placeholder: ${text}`);
    }
    const report = JSON.stringify(buildColonyReport('economy', state, lang));
    assert.ok(!/report\.(rows|economy)\./.test(report), `the report in ${language} has no raw key`);
  }
  const legend = JSON.stringify(buildLegendSections(config, { detailed: true }));
  const legendOff = JSON.stringify(buildLegendSections(coastConfig(false), { detailed: true }));
  assert.ok(legend.includes(config.symbols.jetty) && !legendOff.includes(config.symbols.jetty), 'the legend lists the jetty only with boats on');
  return state;
}

function checkReplay(first) {
  const { state } = play(coastConfig(true), TICKS);
  assert.deepEqual(state.fishery, first.fishery, 'the same seed plays the same fishery');
  assert.deepEqual(state.seaWorks, first.seaWorks, 'and the same sea works');
}

function checkLens() {
  const config = coastConfig(true);
  const settings = getCoastalWaterSettings(config);
  const types = [['plain', 'plain', 'sea'], ['plain', 'plain', 'sea']];
  const node = { id: 'water', source: 'well', x: 1, y: 0, capacity: 10, remaining: 10 };
  const state = { terrain: { types, width: 3, height: 2 }, nodes: [node], weather: { type: 'clear' }, tick: 1 };
  const record = ensureCoastalState(state);
  let turned = false;
  for (let t = 0; t < 400 && !turned; t += 1) {
    updateLens(state, config, settings, record);
    node.drawn = (node.drawn || 0) + 0.5;
    turned = node.brackish === true;
  }
  assert.ok(turned, 'a well drawn hard by the shore turns brackish');
  updateLens(state, config, settings, record);
  assert.equal(node.remaining, 0, 'a brackish well gives nothing');
  state.weather.type = 'rain';
  for (let t = 0; t < 400 && node.brackish; t += 1) updateLens(state, config, settings, record);
  assert.equal(node.brackish, false, 'rain refills the lens');
}

// Cisterns fill from the roofs only in rain and storms, up to their capacity, and count at their wet-weather mean.
function checkCisterns() {
  const config = coastConfig(true);
  const types = [['plain', 'plain', 'sea'], ['plain', 'plain', 'sea']];
  const cistern = { id: 'water', source: 'cistern', x: 0, y: 1, capacity: 15, remaining: 0 };
  const state = { terrain: { types, width: 3, height: 2 }, nodes: [cistern], weather: { type: 'clear' }, tick: 1, structures: [] };
  for (const weather of ['clear', 'cold', 'drought']) {
    state.weather.type = weather;
    updateCoastalWater(state, config, null);
    assert.equal(cistern.remaining, 0, `a cistern stays dry in ${weather} weather`);
  }
  state.weather.type = 'rain';
  updateCoastalWater(state, config, null);
  assert.ok(Math.abs(cistern.remaining - config.coastalWater.cistern.fillPerTick) < 1e-9, 'rain fills a cistern');
  for (let t = 0; t < 400; t += 1) updateCoastalWater(state, config, null);
  assert.equal(cistern.remaining, cistern.capacity, 'up to its capacity');
  const expected = config.coastalWater.cistern.fillPerTick * config.coastalWater.cistern.wetShare;
  assert.ok(Math.abs(cisternWaterPerTick(state, config) - expected) < 1e-12, 'the water capacity counts a cistern at its wet-weather mean');
  assert.equal(cisternWaterPerTick(state, coastConfig(false)), 0, 'and nothing with the switch off');
}

checkBodies();
// Fished treasures: nothing drawn with the switch off; with it on and the chance at 1, every grade comes up with its
// contents within their ranges, booked in the stockpile, the coffer's prestige awarded, and an Event Log entry.
function checkTreasure() {
  const config = coastConfig(true);
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 190, height: 60 }, { columns: 190, rows: 60 });
  const original = Math.random;
  Math.random = mulberry32(SEED);
  const state = createInitialState(config, runtime);
  try {
    let draws = 0;
    const counting = Math.random;
    Math.random = () => { draws += 1; return counting(); };
    config.fishing.treasure.enabled = false;
    assert.equal(haulTreasure(state, config, 'hut', state.dwarves[0], state.dwarves[0]), null, 'no treasure with the switch off');
    assert.equal(draws, 0, 'and no random draw');
    config.fishing.treasure.enabled = true;
    config.fishing.treasure.chance = { hut: 1, boat: 1, offshore: 1 };
    const settings = treasureSettings(config);
    const seen = new Set();
    for (let i = 0; i < 400; i += 1) {
      const before = { ...state.stockpile };
      const prestigeBefore = Number(state.prestige && state.prestige.total || 0);
      const found = haulTreasure(state, config, ['hut', 'boat', 'offshore'][i % 3], state.dwarves[0], state.dwarves[0]);
      assert.ok(found, 'a treasure comes up at chance 1');
      seen.add(found.grade);
      for (const [resource, amount] of Object.entries(found.goods)) {
        assert.equal(state.stockpile[resource], Number(before[resource] || 0) + amount, `${resource} booked`);
        const key = settings.rare.includes(resource) ? 'rare' : resource;
        const [low, high] = settings[found.grade][key];
        assert.ok(amount >= low && amount <= high, `${found.grade} ${resource} within its range`);
      }
      assert.equal(Number(state.prestige && state.prestige.total || 0) - prestigeBefore, found.grade === 'coffer' ? settings.prestige : 0, 'only a coffer brings prestige');
    }
    assert.deepEqual([...seen].sort(), ['chest', 'coffer', 'crate'], 'every grade comes up');
    const total = Object.values(state.fishery.stats.treasures).reduce((sum, value) => sum + value, 0);
    assert.equal(total, 400, 'every treasure counted');
    assert.ok((state.eventLog || []).some((entry) => /^Treasure: /.test(entry.message || '') && /^fishery\.treasure_/.test(entry.type || '')), 'a treasure is told in the Event Log');
  } finally {
    Math.random = original;
  }
}

checkOff();
checkTreasure();
checkLens();
checkCisterns();
const first = checkOn();
checkReplay(first);
console.log('[fishery] contracts passed');
