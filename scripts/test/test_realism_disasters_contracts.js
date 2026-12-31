#!/usr/bin/env node
'use strict';

// Disasters of place (REALISM.md R6, `disasters.floods`, `disasters.fires`, off by default). The pure pieces on a
// hand-built world: the flood plain (land within `plainReach` steps of a river and below `riseHeight` above it, the
// river, the lake and the high ground left out, cached), the flood's reach by its depth, the houses' guard (none with
// the switch off, none before the first flood with `learn`, the plain after it), the fire's save chance (more hands
// and nearer water put more fires out, no hands none); no `Math.random`. Off: no disasters state, no row in the
// Colony Report. On, on a seeded game with floods every spring and frequent fires: floods only at a spring's start,
// the flooded crops marked and their harvest's named factor `flood`, houses on the plain soaked and sleeping no one
// until mended (then their beds back), the council learning the flood line; fires only in winter, never in a stone
// house, a burnt house at level 1 sleeping no one until rebuilt; every death booked once (`drowning`, `fire`), the
// Event Log's floods and fires translated into Italian, the same seed the same disasters. The lens (a soaked house, a
// flooded field, the plain, the walls) and the Colony Report's row in English and Italian without a raw key.
// The great flood (`disasters.floods.great`, E338): off, the floods of before (a spring's first tick, no warning, no
// dykes); on, `warnTicks` of warning first and rain with it, floods in spring and summer only, the low stores carried
// uphill saved and the others not, bridges carried off and queued again, dykes raised in summer that keep their fields
// dry from a flood they stand above and not from a higher one, and wear away; the rising bank and the dykes on the map.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const plainLib = require('../../src/simulation/land/flood_plain');
const { updateFloods, floodMessage } = require('../../src/simulation/land/floods');
const { planDykes, turnDykes } = require('../../src/simulation/land/flood_works');
const fires = require('../../src/simulation/economy/fires');
const { getHouseCapacity } = require('../../src/simulation/economy/structures');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { translateEventText } = require('../../src/render/event_text');
const { lensTranslator, structureInfo, tileInfo } = require('../../src/render/lens/lens_text');
const { renderFrame } = require('../../src/render');
const { disastersLegendEntries } = require('../../src/render/map/disasters_view');
const { t: translate } = require('../../src/i18n');

const SEED = 202;
const TICKS = 4200;
const RAW = /lens\.[a-z_]+\.|report\.(rows|economy)\.|\{[a-z_0-9]+\}/;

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

function withoutRandom(fn) {
  const original = Math.random;
  Math.random = () => { throw new Error('Math.random called'); };
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

// The game's config with floods and fires as `on` says; `edit` changes the disasters' settings.
function gameConfig(on, edit = null) {
  const config = loadConfig();
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.disasters.floods.enabled = on;
  config.disasters.fires.enabled = on;
  if (edit) edit(config.disasters);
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

// A 12x6 world: a river along row 2, a lake cell, a hill rising to the east.
function handWorld() {
  const width = 12;
  const height = 6;
  const types = [];
  const elevation = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    types.push([]);
    for (let x = 0; x < width; x += 1) {
      types[y].push(y === 2 ? 'river' : 'plain');
      elevation[y * width + x] = 0.2 + (x >= 9 && y !== 2 ? 0.2 : 0) + Math.abs(y - 2) * 0.01;
    }
  }
  types[5][0] = 'lake';
  const config = loadConfig();
  config.disasters.floods.enabled = true;
  const state = { tick: 10, terrain: { width, height, types }, mapLayers: { width, height, elevation, waterDistance: new Uint16Array(width * height) },
    structures: [], dwarves: [], disasters: null };
  return { state, config };
}

function checkPure() {
  const { state, config } = handWorld();
  // The Event Log names only what the water reached, in Italian too.
  const italian = { ...config, display: { ...config.display, language: 'it' } };
  for (const [fields, houses] of [[3, 2], [3, 0], [0, 2], [0, 0], [1, 1]]) {
    const message = floodMessage(fields, houses);
    const text = translateEventText(message, italian);
    assert.ok(!/\b0\b/.test(message) && !/\b0\b/.test(text), `no zero in "${text}"`);
    assert.ok(text.startsWith('Alluvione:') && text.includes('campi') === fields > 0 && text.includes('case') === houses > 0, text);
  }
  assert.ok(!/\b1 (fields|houses)\b/.test(floodMessage(1, 1)), 'one field is not "1 fields"');
  // A log saved before the counts were reworded is still read in Italian.
  assert.ok(translateEventText('Fire: house_3 burnt down; 1 houses lost, 0 dead', italian).startsWith('Incendio:'), 'an older fire message');
  assert.equal(translateEventText('Fire: house_3 burnt down; houses lost: 1, dead: 0', italian).includes('case perse: 1, morti: 0'), true, 'a fire in Italian');
  withoutRandom(() => {
    const settings = plainLib.floodSettings(config);
    const plain = plainLib.floodPlain(state, settings);
    assert.equal(plainLib.floodPlain(state, settings), plain, 'the plain is cached');
    assert.ok(plain.cells > 0, 'the hand-built world has a plain');
    assert.equal(plainLib.riseAt(plain, 3, 2), Infinity, 'the river itself is not plain');
    assert.equal(plainLib.riseAt(plain, 0, 5), Infinity, 'the lake is not plain');
    assert.ok(plainLib.riseAt(plain, 3, 3) < settings.riseHeight, 'the low bank is plain');
    assert.equal(plainLib.riseAt(plain, 10, 3), Infinity, 'the hill is above the flood line');
    const reach = settings.plainReach;
    assert.ok(plainLib.riseAt(plain, 3, 2 + reach) < Infinity || plainLib.riseAt(plain, 3, 2 - reach) < Infinity, 'the plain reaches plainReach steps');
    assert.equal(plainLib.floodedAt(state, config, 3, 3), false, 'no flood, nothing under water');
    assert.equal(plainLib.houseGuard(state, config), null, 'with learn, no guard before the first flood');
    state.disasters = { flood: { active: { startTick: 1, untilTick: 50, depth: 1 }, seen: true } };
    assert.equal(plainLib.floodedAt(state, config, 3, 3), true, 'a full flood covers the bank');
    state.disasters.flood.active.depth = 0;
    assert.equal(plainLib.floodedAt(state, config, 3, 3), false, 'a flood of no depth covers nothing');
    const guard = plainLib.houseGuard(state, config);
    assert.ok(guard && guard(3, 3) && !guard(10, 3), 'after a flood the guard keeps houses off the plain');
    const off = { ...config, disasters: { ...config.disasters, floods: { ...config.disasters.floods, enabled: false } } };
    assert.equal(plainLib.houseGuard(state, off), null, 'off: no guard');
    assert.equal(plainLib.floodedAt(state, off, 3, 3), false, 'off: nothing under water');
    // The fire's save chance: hands near the house and water near it.
    const fire = fires.fireSettings(config);
    const house = { id: 'house_1', type: 'house', x: 6, y: 4, level: 1 };
    const adult = (id, x, y) => ({ id, x, y, ageTicks: 1e6 });
    const many = { ...state, dwarves: [1, 2, 3, 4, 5].map((i) => adult(`d${i}`, 6, 4)), mapLayers: { ...state.mapLayers, waterDistance: new Uint16Array(72).fill(1) } };
    const far = { ...many, mapLayers: { ...many.mapLayers, waterDistance: new Uint16Array(72).fill(40) } };
    const none = { ...many, dwarves: [] };
    const near = fires.saveChance(many, config, fire, [], house).chance;
    assert.ok(near > 0 && near <= fire.saveMax, 'hands near water put a fire out');
    assert.ok(fires.saveChance(far, config, fire, [], house).chance < near, 'far water puts fewer fires out');
    assert.ok(fires.saveChance(far, config, fire, [{ x: 6, y: 5 }], house).chance === near, 'a well beside the house is as good as a river');
    assert.equal(fires.saveChance(none, config, fire, [], house).chance, 0, 'no hands, no fire put out');
    assert.ok(!fires.canBurn(fire, { ...house, level: fire.stoneLevel }), 'a stone house never burns');
    assert.ok(!fires.canBurn(fire, { ...house, walls: 'stone' }) && fires.canBurn(fire, house), 'stone walls never burn, wood does');
  });
}

// A fire takes only residents who can be at home: not a caravan's carrier, a guild party, an expedition or a crew below.
function checkFireVictims() {
  const config = gameConfig(false);
  const game = play(config, 1500);
  const residentsOf = (house) => game.dwarves.filter((dwarf) => dwarf.homeId === house.id);
  const house = game.structures.find((structure) => structure.type === 'house' && residentsOf(structure).length >= 2);
  assert.ok(house, 'a house with two residents');
  const residents = residentsOf(house);
  const away = [{ tradeCaravanId: 'c1' }, { guildPartyId: 'p1' }, { expedition: { id: 'e1' } }, { underrealmDuty: { active: true, depth: 2 } }];
  assert.ok(away.every((mark) => fires.isAway({ id: 'd', ...mark })), 'away in every way');
  assert.ok(!fires.isAway({ id: 'd' }) && !fires.isAway({ id: 'd', underrealmDuty: { active: false, depth: 2 } }), 'at home');
  residents[0].tradeCaravanId = 'c1';
  config.disasters.fires = { ...config.disasters.fires, enabled: true, chancePerHouseTick: 1, deathRisk: 1, saveMax: 0, seasons: [game.season.name] };
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try { fires.updateFires(game, config); } finally { Math.random = original; }
  assert.ok(house.damage && house.damage.kind === 'fire', 'the house burnt down');
  assert.ok(game.dwarves.includes(residents[0]), 'the carrier on the road lives');
  assert.ok(!game.dwarves.includes(residents[1]), 'the resident at home dies');
}

function checkOff() {
  const config = gameConfig(false);
  const state = play(config, 1600);
  assert.equal(state.disasters, undefined, 'off: no disasters state');
  assert.ok(!(state.structures || []).some((structure) => structure.damage), 'off: nothing damaged');
  const report = JSON.stringify(buildColonyReport('economy', state, config));
  assert.ok(!report.includes('"Floods and fires"'), 'off: no Floods and fires row');
}

// Floods every spring over a wide plain where houses stand, and frequent winter fires.
const harsh = (disasters) => {
  disasters.floods.chance = 1;
  disasters.floods.wetFactor = 1;
  disasters.floods.plainReach = 8;
  disasters.floods.riseHeight = 1;
  disasters.floods.waters = ['river', 'lake'];
  disasters.floods.minDepth = 1;
  disasters.floods.siting = false;
  disasters.floods.drownRisk = 0.2;
  disasters.fires.chancePerHouseTick = 0.002;
  disasters.fires.deathRisk = 0.2;
};

function checkOn() {
  const config = gameConfig(true, harsh);
  const settings = plainLib.floodSettings(config);
  const fire = fires.fireSettings(config);
  const yearTicks = 800;
  const seen = { floodTicks: [], fireSeasons: new Set(), damagedHouses: new Set(), mendedBeds: 0, stoneBurnt: 0, burntLevels: [], woodAfter: 0, stoneRebuilt: 0 };
  const walls = new Map();
  const known = new Set();
  let floods = 0;
  let fireCount = 0;
  const levels = new Map();
  const told = new Set();
  const state = play(config, TICKS, (game, t) => {
    for (const entry of game.events || []) { // the newest few, newest first
      const message = String((entry && entry.message) || entry);
      if (/^(Flood|Fire|Drowning): /.test(message)) told.add(message);
    }
    const factors = game.modifierLedger && game.modifierLedger.harvestYield && game.modifierLedger.harvestYield.food
      && game.modifierLedger.harvestYield.food.factors;
    if (factors && JSON.stringify(factors).includes('"flood"')) seen.floodFactor = true;
    const record = game.disasters || {};
    const now = record.flood ? record.flood.stats.floods : 0;
    if (now > floods) {
      seen.floodTicks.push(t);
      floods = now;
    }
    const firesNow = record.fires ? record.fires.stats.fires : 0;
    if (firesNow > fireCount) {
      seen.fireSeasons.add(game.season.name);
      fireCount = firesNow;
    }
    const learned = Boolean(record.fires && record.fires.stoneWalls);
    for (const house of game.structures) {
      if (house.type !== 'house') continue;
      // Once the council builds in stone, every new house has stone walls and a burnt one is rebuilt with them.
      if (!known.has(house.id)) {
        known.add(house.id);
        if (learned && house.walls !== 'stone') seen.woodAfter += 1;
      }
      if (walls.get(house.id) === 'fire' && !house.damage && house.walls === 'stone') seen.stoneRebuilt += 1;
      walls.set(house.id, house.damage ? house.damage.kind : house.walls || 'wood');
      if (house.damage && house.damage.kind === 'fire' && walls.get(`${house.id}:before`) === 'stone') seen.stoneBurnt += 1;
      if (!house.damage) walls.set(`${house.id}:before`, house.walls || 'wood');
      if (house.damage) {
        assert.equal(house.capacity, 0, `a damaged house sleeps no one (tick ${t})`);
        if (house.damage.kind === 'fire') {
          assert.equal(Number(house.level || 1), 1, 'a burnt house is back at level 1');
          if (Number(levels.get(house.id) || 1) >= fire.stoneLevel) seen.stoneBurnt += 1;
        }
        seen.damagedHouses.add(house.id);
      } else {
        if (seen.damagedHouses.has(house.id)) {
          const houseConfig = config.structures.house;
          assert.equal(house.capacity, getHouseCapacity(houseConfig, house.level, houseConfig.capacity), 'a mended house has its beds back');
          seen.mendedBeds += 1;
          seen.damagedHouses.delete(house.id);
        }
        levels.set(house.id, Number(house.level || 1));
      }
    }
  });
  const record = state.disasters;
  assert.ok(record && record.flood && record.flood.stats.floods >= 3, `floods came: ${JSON.stringify(record && record.flood && record.flood.stats)}`);
  const warn = settings.great.warnTicks;
  assert.ok(seen.floodTicks.every((tick) => [1 + warn, 201 + warn].includes(tick % yearTicks)), `floods come ${warn} ticks into spring or summer: ${seen.floodTicks}`);
  assert.ok(seen.floodTicks.some((tick) => tick % yearTicks === 201 + warn), 'a summer flood came');
  assert.ok(record.flood.stats.dykesRaised > 0, 'the council raised dykes after the first flood');
  assert.ok([...told].some((message) => /river is rising/.test(message)) && [...told].some((message) => /dykes raised/.test(message)), 'the warning and the dykes told');
  assert.ok(record.flood.seen, 'the council learned the flood line');
  assert.ok(record.flood.stats.fieldsFlooded > 0, 'the floods covered fields');
  assert.ok(record.flood.stats.buildingsDamaged > 0, 'the floods soaked houses on the plain');
  assert.ok(seen.mendedBeds > 0, 'a soaked house was mended');
  assert.ok(record.fires && record.fires.stats.fires > 0 && record.fires.stats.burnt > 0, `fires burnt houses: ${JSON.stringify(record.fires && record.fires.stats)}`);
  assert.deepEqual([...seen.fireSeasons], ['winter'], 'fires only in winter');
  assert.equal(seen.stoneBurnt, 0, 'no stone house burnt');
  assert.ok(record.fires.stoneWalls, 'the first house burnt down taught the council to build in stone');
  assert.equal(seen.woodAfter, 0, 'every house built after the lesson has stone walls');
  assert.ok(seen.stoneRebuilt > 0, 'a burnt house rebuilt with stone walls');
  assert.ok((state.structures || []).filter((s) => s.type === 'house' && Number(s.level || 1) >= fire.stoneLevel).every((s) => !s.damage || s.damage.kind !== 'fire'), 'stone houses stand');
  assert.equal(Number(state.deathsByCause.fire || 0), record.fires.stats.deaths, 'fire deaths booked once');
  assert.ok(Number(state.deathsByCause.drowning || 0) >= record.flood.stats.drowned, 'flood drownings booked');
  // The harvest's named factor and the Event Log.
  assert.ok(seen.floodFactor, 'the flood is a named factor of a flooded crop\'s harvest');
  const it = { ...config, display: { ...config.display, language: 'it' } };
  const kinds = (pattern) => [...told].filter((message) => pattern.test(message));
  assert.ok(kinds(/^Flood: /).length > 0 && kinds(/^Fire: /).length > 0 && kinds(/stone walls/).length > 0, `the Event Log tells floods and fires: ${[...told].slice(0, 4)}`);
  for (const message of told) {
    const text = translateEventText(message, it);
    assert.ok(/^(Alluvione|Incendio|Annegamento):/.test(text) && !RAW.test(text), `translated into Italian: ${message} -> ${text}`);
  }
  // The same seed, the same disasters.
  const again = play(config, TICKS);
  assert.deepEqual(again.disasters.flood.stats, record.flood.stats, 'same seed, same floods');
  assert.deepEqual(again.disasters.fires.stats, record.fires.stats, 'same seed, same fires');
  assert.ok(settings.enabled);
  return { state, config };
}

function findRow(node, label) {
  if (!node || typeof node !== 'object') return null;
  if (node.label === label && typeof node.value === 'string') return node;
  for (const value of Object.values(node)) {
    const found = findRow(value, label);
    if (found) return found;
  }
  return null;
}

function checkViews({ state, config }) {
  const house = state.structures.find((s) => s.type === 'house');
  const field = state.structures.find((s) => s.crop);
  // A soaked house and a flooded field for the lens, on a copy.
  const view = JSON.parse(JSON.stringify({ house, field }));
  view.house.damage = { kind: 'flood', tick: state.tick };
  view.house.capacity = 0;
  view.field.crop.flooded = true;
  const settings = plainLib.floodSettings(config);
  const plain = plainLib.floodPlain(state, settings);
  let cell = null;
  for (let y = 0; y < plain.height && !cell; y += 1) for (let x = 0; x < plain.width && !cell; x += 1) if (plain.rise[y * plain.width + x] < Infinity) cell = { x, y };
  assert.ok(cell, 'the seeded world has a plain');
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    withoutRandom(() => {
      const houseText = JSON.stringify(structureInfo(view.house, state, lang, tr));
      assert.ok(!RAW.test(houseText), `the house's lens in ${language} has no raw key: ${houseText}`);
      assert.ok(houseText.includes(tr('lens.why.flooded')), `the lens in ${language} tells the house was soaked`);
      assert.ok(houseText.includes(tr('lens.detail.walls')), `the lens in ${language} tells the walls`);
      const fieldText = JSON.stringify(structureInfo(view.field, state, lang, tr));
      assert.ok(!RAW.test(fieldText) && fieldText.includes(tr('lens.why.field_flooded', { pct: Math.round(settings.fieldYield * 100) })), `the field's lens in ${language} tells the flood`);
      const tileText = JSON.stringify(tileInfo(state, lang, cell.x, cell.y, 0, tr));
      assert.ok(!RAW.test(tileText) && (tileText.includes(tr('lens.tile.flood_plain')) || tileText.includes(tr('lens.tile.flooded'))), `the tile's lens in ${language} names the plain`);
      const report = buildColonyReport('economy', state, lang);
      const text = JSON.stringify(report);
      assert.ok(!/report\.(rows|economy)\./.test(text), `the report in ${language} has no raw key`);
      const row = findRow(report, language === 'en' ? 'Floods and fires' : 'Alluvioni e incendi');
      assert.ok(row && !/\{[a-z_]+\}/.test(JSON.stringify(row)), `the report in ${language} shows the disasters row: ${JSON.stringify(row)}`);
    });
  }
  const off = gameConfig(false);
  const tr = lensTranslator(off);
  assert.ok(!JSON.stringify(structureInfo(house, state, off, tr)).includes(tr('lens.detail.walls')), 'off: no walls row');
}

// The map's looks (the user's choice of 2026-12-21: A, G, D and H): the flooded ground in shallow water, a silted crop,
// a burnt house in embers, a soaked one in water blue, stone walls in stone grey; every glyph kept, nothing with the
// view or the switches off, no `Math.random`, the state unchanged; the legend in English and Italian.
function checkMap({ state, config }) {
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const game = structuredClone(state);
  game.disasters.flood.active = { startTick: game.tick, untilTick: game.tick + 24, depth: 1 };
  const houses = game.structures.filter((s) => s.type === 'house');
  houses.forEach((house) => { delete house.damage; delete house.walls; });
  houses.slice(2).forEach((house, k) => { if (k % 5 === 1) house.damage = { kind: 'fire', tick: game.tick }; if (k % 5 === 3) house.damage = { kind: 'flood', tick: game.tick }; });
  houses.slice(2).forEach((house, k) => { if (k % 2 === 0) house.walls = 'stone'; }); // some may stand under a dwarf or a panel
  for (const field of game.structures.filter((s) => s.type === 'field' && s.crop)) {
    field.crop.flooded = true;
    field.crop.stage = 'growing';
  }
  const before = JSON.stringify(game.structures);
  const frame = withoutRandom(() => renderFrame(game, config, runtime));
  assert.equal(JSON.stringify(game.structures), before, 'drawing changes no structure');
  const map = config.display.colors.map;
  for (const key of ['house_burnt', 'house_soaked', 'house_stone', 'field_silt']) assert.ok(frame.includes(map[key]), `the map draws ${key}`);
  // The houses' looks apart from the house's own colour and from each other, and readable on a dark map.
  const rgb = (code) => /\x1b\[38;2;(\d+);(\d+);(\d+)m/.exec(code).slice(1).map(Number);
  const looks = ['house', 'house_burnt', 'house_soaked', 'house_stone'].map((key) => rgb(map[key]));
  for (let a = 0; a < looks.length; a += 1) {
    assert.ok(Math.max(...looks[a]) >= 140, `house look ${a} readable on a dark map`);
    for (let b = a + 1; b < looks.length; b += 1) assert.ok(Math.hypot(...looks[a].map((v, k) => v - looks[b][k])) > 50, `house looks ${a} and ${b} apart`);
  }
  const backgrounds = frame.match(/\x1b\[48;2;[0-9;]+m/g) || [];
  const water = /\x1b\[48;2;(\d+);(\d+);(\d+)m/.exec(map.flood_water_bg).slice(1).map(Number);
  const watery = backgrounds.filter((code) => { const [r, g, b] = code.slice(7, -1).split(';').map(Number); return b > r + 30 && Math.abs(b - water[2]) < 70; });
  assert.ok(watery.length > 0, 'the flooded ground drawn as shallow water');
  const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');
  const viewOff = { ...config, display: { ...config.display, disasters_view: { ...config.display.disasters_view, enabled: false } } };
  const without = withoutRandom(() => renderFrame(game, viewOff, runtime));
  assert.equal(plain(frame), plain(without), 'every glyph kept');
  assert.ok(!without.includes(map.house_burnt) && !without.includes(map.house_stone), 'nothing with the view off');
  const switchesOff = gameConfig(false);
  const offFrame = withoutRandom(() => renderFrame(game, switchesOff, runtime));
  const offNoView = withoutRandom(() => renderFrame(game, { ...switchesOff, display: { ...switchesOff.display, disasters_view: { enabled: false } } }, runtime));
  assert.equal(offFrame, offNoView, 'nothing with the switches off');
  assert.deepEqual(disastersLegendEntries(switchesOff), [], 'no legend entries with the switches off');
  const entries = disastersLegendEntries(config);
  assert.equal(entries.length, 6, 'six legend entries');
  for (const [, label] of entries) {
    const it = translate({ ...config, display: { ...config.display, language: 'it' } }, `legend.entries.${label.replace(/ /g, '_')}`);
    assert.ok(it && !/legend\./.test(it), `the legend's "${label}" in Italian: ${it}`);
  }
}

// The great flood's pieces on the hand-built world.
function checkGreat() {
  const { state, config } = handWorld();
  const index = (x, y) => y * 12 + x;
  const field = { id: 'field_1', type: 'field', x: 4, y: 4, crop: { stage: 'growing' } };
  const farm = (id, x) => ({ id, type: 'farm', x, y: 3, herd: { animals: 4, hay: 10 } });
  state.structures = [field, farm('farm_1', 1), farm('farm_2', 7)];
  Object.assign(state, { season: { name: 'winter' }, stockpile: { provisions: 0 }, jobs: [], events: [], eventLog: [],
    roads: { types: Array.from({ length: 6 }, () => new Array(12).fill(null)), planned: [], queue: [], version: 0, bridgeVersion: 0 } });
  state.weather = { type: 'clear', ticksRemaining: 100, duration: 100 };
  const floods = config.disasters.floods;
  Object.assign(floods, { chance: 1, minDepth: 0.5, silt: 0 });
  floods.great.bridgeLoss = 10;
  const original = Math.random;
  Math.random = () => 0.2; // a flood of depth 0.6 whenever one may come
  try {
    const settings = plainLib.floodSettings(config);
    const plain = plainLib.floodPlain(state, settings);
    const until = (season, tick) => { state.season.name = season; for (; state.tick < tick; state.tick += 1) updateFloods(state, config); };
    until('winter', 20);
    const record = state.disasters.flood;
    state.roads.types[2][5] = 'bridge';
    until('spring', 21);
    assert.ok(record.warning && !record.active, 'the river rises before it overflows');
    assert.equal(state.weather.type, 'rain', 'and it rains');
    record.warning.carried.push('farm_1');
    until('spring', 21 + settings.great.warnTicks);
    assert.ok(record.active && !record.warning, 'then the flood comes');
    assert.ok(field.crop.flooded, 'the field without a dyke goes under');
    assert.equal(state.structures[1].herd.hay, 10, 'hay carried uphill is saved');
    assert.ok(state.structures[2].herd.hay < 10, 'hay left by the river is not');
    assert.equal(state.roads.types[2][5], null, 'the bridge is gone');
    assert.equal(record.stats.bridgesLost, 1);
    assert.ok(JSON.stringify(state.roads).includes('"bridge"'), 'and queued to be built again');
    // The dykes: a field's bank cells listed in summer, held against a flood they stand above.
    until('spring', state.tick + settings.durationTicks + 1);
    assert.equal(record.active, null, 'the water goes');
    const banks = plainLib.banksBefore(plain, settings, 4, 4);
    assert.ok(banks.length > 0 && banks.every((cell) => plain.bank[cell]), 'the bank cells before the field');
    assert.deepEqual(planDykes(state, settings, plain).slice().sort(), banks.slice().sort(), 'the works are those cells');
    const under = (depth, condition) => {
      record.dykes = Object.fromEntries(banks.map((cell) => [cell, condition]));
      const held = depth <= settings.great.dykes.holds * condition ? banks : [];
      record.active = { startTick: state.tick, untilTick: state.tick + 9, depth, ...(held.length ? { held } : {}) };
      return plainLib.floodedAt(state, config, 4, 4, settings);
    };
    assert.equal(under(0.6, 1), false, 'a sound dyke keeps the field dry');
    assert.equal(under(1, 1), true, 'the highest flood tops it');
    assert.equal(under(0.6, 0.5), true, 'a worn dyke does not hold');
    record.active.held = banks.slice(1);
    record.active = { ...record.active };
    assert.equal(plainLib.floodedAt(state, config, 4, 4, settings), true, 'a gap lets the water in');
    record.active = null;
    record.dykes = { [index(4, 3)]: 1 };
    turnDykes(state, settings, plain, record, 'spring');
    assert.equal(record.dykes[index(4, 3)], 1 - settings.great.dykes.decayPerYear, 'a dyke wears each year');
    // Off: a flood on a spring's first tick, without warning, dykes or losses of hay and bridges.
    const off = structuredClone(config);
    off.disasters.floods.great.enabled = false;
    const plainGame = { ...handWorld().state, stockpile: { provisions: 0 }, season: { name: 'winter' }, events: [], eventLog: [], structures: [farm('farm_3', 1)] };
    updateFloods(plainGame, off);
    plainGame.season = { name: 'spring' };
    updateFloods(plainGame, off);
    assert.ok(plainGame.disasters.flood.active, 'off: the flood comes at once');
    assert.deepEqual(['warning', 'dykes', 'works'].filter((key) => key in plainGame.disasters.flood), [], 'off: nothing of the great flood in the state');
    assert.equal(plainGame.structures[0].herd.hay, 10, 'off: the hay stays');
    plainGame.disasters.flood.active = null;
    plainGame.season = { name: 'summer' };
    updateFloods(plainGame, off);
    assert.equal(plainGame.disasters.flood.active, null, 'off: no flood in summer');
  } finally {
    Math.random = original;
  }
}

// The rising bank and the dykes on the map: backgrounds only, every glyph kept, nothing with the great flood off.
function checkGreatMap({ state, config }) {
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const game = structuredClone(state);
  const flood = game.disasters.flood;
  flood.active = null;
  delete flood.warning;
  flood.dykes = {};
  const draw = (cfg = config) => withoutRandom(() => renderFrame(game, cfg, runtime));
  const plainText = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');
  const bare = draw();
  const bank = plainLib.floodPlain(game, plainLib.floodSettings(config)).bank;
  bank.forEach((on, cell) => { if (on && cell % 2) flood.dykes[cell] = 1; });
  const dyked = draw();
  assert.ok(dyked !== bare && plainText(dyked) === plainText(bare), 'the dykes are drawn, every glyph kept');
  flood.warning = { startTick: game.tick - 12, comesTick: game.tick + 4, carried: [] };
  const rising = draw();
  assert.ok(rising !== dyked && plainText(rising) === plainText(dyked), 'the river rising is drawn');
  const off = structuredClone(config);
  off.disasters.floods.great.enabled = false;
  assert.equal(draw(off), (() => { delete flood.warning; flood.dykes = {}; return draw(off); })(), 'off: neither is drawn');
}

const started = Date.now();
checkPure();
console.log(`ok checkPure (${Date.now() - started} ms)`);
checkOff();
console.log(`ok checkOff (${Date.now() - started} ms)`);
checkFireVictims();
console.log(`ok checkFireVictims (${Date.now() - started} ms)`);
checkGreat();
console.log(`ok checkGreat (${Date.now() - started} ms)`);
const on = checkOn();
console.log(`ok checkOn (${Date.now() - started} ms)`);
checkViews(on);
console.log(`ok checkViews (${Date.now() - started} ms)`);
checkMap(on);
console.log(`ok checkMap (${Date.now() - started} ms)`);
checkGreatMap(on);
console.log(`ok checkGreatMap (${Date.now() - started} ms)`);
console.log('realism disasters contracts passed');
