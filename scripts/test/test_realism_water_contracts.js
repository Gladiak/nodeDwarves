#!/usr/bin/env node
'use strict';

// Water and disease (REALISM.md R1, `health.waterQuality`, on by default since E291). The pure pieces: a well is
// fouled by a latrine within `reach` (and not beyond), a river is fouled downhill from a latrine for `riverReach`
// cells, each house drinks from its nearest source, the season's chance is 1 - prod(1 - seed x share) with river water
// at `riverShare`, the siting guard refuses the cells within `reach`, and a shallow well gives `droughtYield` in a
// drought year while a deepened one holds; with `learn` (E291) the siting holds only after a traced outbreak. Off: no water state, no well levels, the colony as before. The threat
// without its remedy (`siting` false) fouls wells and seeds water outbreaks traced to them. With siting no well ever
// stands within `reach` of a latrine and no latrine within `reach` of a river, the same seed the same colony; a traced
// colony that turns siting on moves its fouling latrines (each new latrine taking the old one's level). The drought:
// a shallow well regrows less than a deepened one and the council plans a deepening. Learned siting: the threat bites
// until an outbreak is traced, then the latrines move, told in the Event Log. The lens and the Colony Report in
// English and Italian, without a raw key; no `Math.random` in either.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { beforeStruggle } = require('./before_struggle');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const water = require('../../src/simulation/people/water_quality');
const { latrines, latrineLevel } = require('../../src/simulation/people/health');
const { regenerateNodes } = require('../../src/simulation/economy/resources');
const { updateWaterWorks } = require('../../src/simulation/economy/water_works');
const { lensTranslator, structureInfo } = require('../../src/render/lens/lens_text');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { translateEventText } = require('../../src/render/event_text');

const SEED = 101;
const TICKS = 8000;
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

// The game's config, water quality on when `on`, its siting rule when `siting`, learned after a traced outbreak
// when `learn` (each well outbreak traced with `traceChance`).
function gameConfig(on, siting = true, learn = false, traceChance = 1) {
  const config = beforeStruggle(loadConfig());
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.health.waterQuality.enabled = on;
  config.health.waterQuality.siting = siting;
  config.health.waterQuality.learn = learn;
  config.health.waterQuality.traceChance = traceChance;
  return config;
}

function runtimeOf(config) {
  return buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
}

// Play `ticks` from `state` (a new colony when null) with the seeded random stream `seed`.
function play(config, ticks, onTick, state = null, seed = SEED) {
  const original = Math.random;
  Math.random = mulberry32(seed);
  try {
    const runtime = runtimeOf(config);
    const game = state || createInitialState(config, runtime);
    const start = Number(game.tick || 0);
    for (let t = 1; t <= ticks; t += 1) {
      stepState(game, config, runtime, null);
      if (onTick) onTick(game, start + t);
    }
    return game;
  } finally {
    Math.random = original;
  }
}

// Calls `fn` with `Math.random` throwing, so a pure function that draws fails the contract.
function withoutRandom(fn) {
  const original = Math.random;
  Math.random = () => { throw new Error('Math.random called'); };
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

// A small hand-built world: a river running down from (0, 2) to (9, 2), houses, wells and a latrine.
function tinyState() {
  const width = 10;
  const height = 6;
  const types = Array.from({ length: height }, (_, y) => Array.from({ length: width }, () => (y === 2 ? 'river' : 'plain')));
  const elevation = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) elevation[y * width + x] = 10 - x;
  return {
    terrain: { width, height, types },
    mapLayers: { width, height, elevation },
    structures: [],
    dwarves: [],
  };
}

function checkPure() {
  const settings = water.waterQualitySettings(loadConfig());
  assert.equal(settings.enabled, true, 'R1 is on by default (adopted, E291)');
  assert.deepEqual(settings.sources, ['latrine'], 'latrines are the only fouling source (decision 2)');
  assert.equal(settings.learn, true, 'the siting is learned from a traced outbreak by default (E291)');
  assert.ok(settings.traceChance > 0 && settings.traceChance < 1, 'a well outbreak is traced by chance');
  assert.equal(water.sitingActive({ health: {} }, { ...settings, enabled: true }), false, 'learned siting: not before a trace');
  assert.equal(water.sitingActive({ health: { water: { traced: true } } }, { ...settings, enabled: true }), true, 'learned siting: after a trace');
  assert.equal(water.sitingActive({ health: {} }, { ...settings, enabled: true, learn: false }), true, 'siting from the start without learn');
  assert.equal(water.sitingActive({ health: { water: { traced: true } } }, { ...settings, enabled: false }), false, 'off: no siting');
  const config = loadConfig();
  const state = tinyState();
  state.structures.push({ id: 'w1', type: 'well', x: 1, y: 5 }, { id: 'w2', type: 'well', x: 9, y: 5 },
    { id: 'l1', type: 'latrine', x: 4, y: 5 }, { id: 'h1', type: 'house', x: 1, y: 4 }, { id: 'h2', type: 'house', x: 6, y: 0 });
  withoutRandom(() => {
    const fouled = water.fouledWells(state, 3);
    assert.deepEqual(fouled.map((entry) => entry.well.id), ['w1'], 'a latrine 3 cells away fouls a well, 5 cells away does not');
    assert.equal(fouled[0].sources[0].distance, 3, 'the distance is kept');
    assert.deepEqual(water.foulingSources(state, 3).map((s) => s.id), ['l1'], 'the latrine fouling a well');
    assert.equal(water.fouledWells(state, 2).length, 0, 'beyond the reach nothing is fouled');
    // The river runs downhill to the east: a latrine near x = 4 fouls x = 3..(4 + reach + riverReach) only.
    const river = water.fouledRiverCells(state, { ...settings, reach: 3, riverReach: 2, sources: ['latrine'] });
    const xs = [...river].map((index) => index % 10).sort((a, b) => a - b);
    assert.ok(xs.length > 0 && xs.every((x) => x >= 1), 'only river cells near the latrine or below it are fouled');
    assert.ok(!river.has(2 * 10 + 0), 'the river above the latrine stays clean');
    assert.ok(river.has(2 * 10 + 9), 'the river below the latrine is fouled within the reach');
    const guard = water.siteGuard(state, ['well'], [{ x: 5, y: 0 }], 3, true);
    assert.equal(guard(4, 5), true, 'the guard refuses a cell near a well');
    assert.equal(guard(5, 3), true, 'the guard refuses a cell near a planned site or a river');
    assert.equal(water.siteGuard(state, ['well'], [], 0, true)(1, 5), false, 'no reach: nothing refused');
    // Where each house drinks: the nearest source.
    const sources = water.houseSources(state, config, { ...settings, drinkReach: 12 });
    assert.equal(sources.get('h1').kind, 'well', 'a house beside a well drinks from it');
    assert.equal(sources.get('h2').kind, 'river', 'a house beside the river drinks from it');
    // The season's chance from the shares that drink fouled water.
    state.dwarves = [{ id: 'a', homeId: 'h1' }, { id: 'b', homeId: 'h1' }, { id: 'c', homeId: 'h2' }, { id: 'd', homeId: 'h2' }];
    const s = { ...settings, reach: 3, riverReach: 12, seedPerFouledWell: 0.6, riverShare: 0.5, drinkReach: 12, sources: ['latrine'] };
    const threat = water.waterThreat(state, config, s);
    assert.equal(threat.fouledWells, 1, 'one fouled well');
    assert.equal(threat.wellShare, 0.5, 'half the colony drinks from it');
    assert.equal(threat.riverShare, 0.5, 'the other half drinks fouled river water');
    const expected = 1 - (1 - 0.6 * 0.5) * (1 - 0.6 * 0.5 * 0.5);
    assert.ok(Math.abs(threat.chance - expected) < 1e-12, `the chance is 1 - prod(1 - seed x share) (${threat.chance} against ${expected})`);
    assert.equal(threat.drinkers.length, 4, 'the drinkers are the dwarves of both houses');
    // The drought's yield.
    const on = { ...settings, enabled: true };
    assert.equal(water.wellYieldFactor({ climate: { current: { drought: false } } }, on, { level: 1 }), 1, 'no drought: full yield');
    assert.equal(water.wellYieldFactor({ climate: { current: { drought: true } } }, on, { level: 1 }), on.droughtYield, 'a shallow well in a drought');
    assert.equal(water.wellYieldFactor({ climate: { current: { drought: true } } }, on, { level: on.deepWellLevel }), 1, 'a deepened well holds');
    assert.equal(water.wellYieldFactor({ climate: { current: { drought: true } } }, { ...settings, enabled: false }, { level: 1 }), 1, 'off: full yield');
  });
}

function checkOff() {
  const state = play(gameConfig(false), 4000);
  assert.equal(state.health.water, undefined, 'off: no water record');
  assert.equal(state.health.stats.waterOutbreaks, undefined, 'off: no water outbreaks');
  assert.equal(state.waterWorks.deepening, undefined, 'off: no deepening');
  assert.equal(state.waterWorks.droughtShort, undefined, 'off: no drought record');
  assert.ok((state.structures || []).filter((s) => s.type === 'well').every((s) => water.wellLevel(s) === 1), 'off: every well shallow');
}

// The threat without its remedy: wells fouled by latrines and water outbreaks traced to them.
function checkThreat() {
  const config = gameConfig(true, false);
  let fouledSeen = 0;
  const state = play(config, TICKS, (s, t) => {
    if (t % 200 === 0) fouledSeen = Math.max(fouledSeen, water.fouledWells(s, 3).length);
  });
  assert.ok(fouledSeen > 0, 'without siting the council fouls wells');
  const stats = state.health.stats;
  assert.ok(stats.waterOutbreaks > 0, 'fouled water seeds outbreaks');
  assert.ok(stats.outbreaks >= stats.waterOutbreaks, 'water outbreaks are counted among the outbreaks');
  assert.equal(state.health.water.traced, true, 'an outbreak is traced to a well');
  assert.equal(stats.moved, undefined, 'without siting no latrine is moved');
  return { state, config };
}

// The remedy: siting from the start, then a traced colony moving its latrines.
function checkSiting(threat) {
  const config = gameConfig(true, true);
  const reach = water.waterQualitySettings(config).reach;
  const state = play(config, TICKS, (s, t) => {
    if (t % 100 !== 0) return;
    assert.equal(water.fouledWells(s, reach).length, 0, `with siting no well is fouled (tick ${t})`);
  });
  assert.ok(latrines(state).length > 0, 'latrines are still built');
  for (const latrine of latrines(state)) assert.equal(water.nearRiver(state, latrine.x, latrine.y, reach), false, 'no latrine beside a river');
  const again = play(gameConfig(true, true), TICKS);
  const layout = (s) => (s.structures || []).filter((x) => x.type === 'well' || x.type === 'latrine').map((x) => [x.type, x.x, x.y, x.level || 1]);
  assert.deepEqual(layout(again), layout(state), 'the same seed the same wells and latrines');
  // A traced colony that turns siting on moves its fouling latrines, each new one at the old one's level.
  const before = water.fouledWells(threat.state, reach).length;
  const levels = latrines(threat.state).map(latrineLevel).sort((a, b) => b - a);
  assert.ok(before > 0, 'the traced colony has fouled wells');
  const moved = play(config, 4000, null, threat.state, SEED + 1);
  assert.ok(moved.health.stats.moved > 0, 'fouling latrines are moved');
  assert.ok(water.fouledWells(moved, reach).length < before, `fewer fouled wells (${water.fouledWells(moved, reach).length} against ${before})`);
  const levelSum = (list) => list.reduce((sum, latrine) => sum + latrineLevel(latrine), 0);
  assert.ok(levelSum(latrines(moved)) >= levels.reduce((a, b) => a + b, 0), 'moving a latrine loses no level');
  return state;
}

// The learned remedy (E291): wells and latrines stand where they fall until an outbreak is traced to a well, then the
// council sites them apart and moves the latrines that foul a well; the Event Log tells the outbreaks, the tracing and
// each move, in English and Italian.
function checkLearn() {
  const config = gameConfig(true, true, true, 1);
  const reach = water.waterQualitySettings(config).reach;
  let fouledBefore = 0;
  const told = new Set();
  const state = play(config, TICKS + 4000, (s, t) => {
    const traced = Boolean(s.health && s.health.water && s.health.water.traced);
    if (!traced && t % 100 === 0) fouledBefore = Math.max(fouledBefore, water.fouledWells(s, reach).length);
    for (const entry of s.events || []) { // the newest few, newest first
      const message = String(entry.message || entry);
      if (/^(Dysentery|Sanitation)\b/.test(message)) told.add(message);
    }
  });
  assert.ok(fouledBefore > 0, 'before the trace the council fouls wells (the threat can bite)');
  const stats = state.health.stats;
  assert.ok(stats.waterOutbreaks > 0, 'fouled water seeds outbreaks');
  assert.equal(state.health.water.traced, true, 'an outbreak is traced to a well');
  assert.ok(Number.isFinite(state.health.water.tracedTick), 'the tick of the trace is kept');
  assert.ok(stats.moved > 0, 'after the trace the fouling latrines are moved');
  const list = [...told];
  for (const head of ['Dysentery: fouled water', 'Dysentery traced to', 'Sanitation:']) {
    assert.ok(list.some((m) => m.startsWith(head)), `the Event Log tells "${head}"`);
  }
  const it = { ...config, display: { ...config.display, language: 'it' } };
  withoutRandom(() => {
    for (const message of list) {
      const text = translateEventText(message, it);
      assert.ok(text !== message && !/\{[a-z_0-9]+\}|Dysentery|Sanitation|latrine_/.test(text), `translated: ${message} -> ${text}`);
    }
  });
  // Learned siting is still deterministic.
  const again = play(gameConfig(true, true, true, 1), TICKS + 4000);
  assert.equal(again.health.water.tracedTick, state.health.water.tracedTick, 'the same seed the same trace');
}

// The drought: a shallow well regrows less than a deepened one, the council plans a deepening.
function checkDrought(state) {
  const config = gameConfig(true, true);
  const settings = water.waterQualitySettings(config);
  const wells = (state.structures || []).filter((s) => s.type === 'well');
  assert.ok(wells.length >= 2, 'two wells to compare');
  const nodeOf = (well) => state.nodes.find((node) => node.source === 'well' && node.x === well.x && node.y === well.y);
  const [shallow, deep] = wells;
  shallow.level = 1;
  deep.level = settings.deepWellLevel;
  state.climate.current.drought = true;
  const interval = config.resources.nodeRegen.intervalTicks;
  state.tick = Math.ceil((Number(state.tick) + 1) / interval) * interval;
  nodeOf(shallow).remaining = 0;
  nodeOf(deep).remaining = 0;
  withoutRandom(() => regenerateNodes(state, config));
  assert.ok(nodeOf(shallow).remaining < nodeOf(deep).remaining, `a shallow well regrows less in a drought (${nodeOf(shallow).remaining} against ${nodeOf(deep).remaining})`);
  assert.ok(Math.abs(nodeOf(shallow).remaining - settings.droughtYield * nodeOf(deep).remaining) < 1e-9, 'by the drought yield');
  assert.equal(state.modifierLedger.wellRegen.water.factors.drought, settings.droughtYield, 'the named factor drought is recorded');
  // The council deepens only once the water ran short in a drought (E289).
  state.waterWorks.deepening = null;
  delete state.waterWorks.droughtShort;
  const plan = config.waterWorks.planIntervalTicks;
  const planTick = () => {
    state.tick = Math.ceil((Number(state.tick) + 1) / plan) * plan;
    withoutRandom(() => updateWaterWorks(state, config, runtimeOf(config)));
  };
  for (const dwarf of state.dwarves) dwarf.needs.thirst = 0;
  planTick();
  assert.equal(state.waterWorks.deepening, null, 'a drought without thirst deepens nothing');
  state.dwarves[0].needs.thirst = 0.9;
  planTick();
  assert.equal(state.waterWorks.droughtShort, true, 'a thirsty dwarf in a drought is remembered');
  const target = wells.find((s) => s.id === state.waterWorks.deepening);
  assert.ok(target && water.wellLevel(target) < settings.deepWellLevel, 'then the council deepens a shallow well');
}

// The lens on a fouled well and its latrine, and the Colony Report's row, in English and Italian.
function checkTexts(threat) {
  const { state, config } = threat;
  const fouled = water.fouledWells(state, 3);
  assert.ok(fouled.length > 0, 'a fouled well to describe');
  const well = fouled[0].well;
  const latrine = fouled[0].sources[0].source;
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    withoutRandom(() => {
      const wellText = JSON.stringify(structureInfo(well, state, lang, tr));
      const latrineText = JSON.stringify(structureInfo(latrine, state, lang, tr));
      assert.ok(!RAW.test(wellText) && !RAW.test(latrineText), `the lens in ${language} has no raw key or placeholder`);
      assert.ok(wellText.includes(tr('lens.why.well_fouled', { count: fouled[0].sources[0].distance })), `the lens in ${language} says the well is fouled`);
      assert.ok(latrineText.includes(tr('lens.why.latrine_fouls', { count: fouled.filter((e) => e.sources.some((s) => s.source.id === latrine.id)).length })),
        `the lens in ${language} says the latrine fouls a well`);
      const report = JSON.stringify(buildColonyReport('economy', state, lang));
      assert.ok(!/report\.(rows|economy)\./.test(report), `the report in ${language} has no raw key`);
      const label = language === 'en' ? 'Water quality' : 'Acqua pulita';
      assert.ok(report.includes(label), `the report in ${language} shows the water quality row`);
    });
  }
  const off = gameConfig(false);
  assert.ok(!JSON.stringify(buildColonyReport('economy', state, off)).includes('Water quality'), 'off: no water quality row');
}

const started = Date.now();
checkPure();
console.log(`ok checkPure (${Date.now() - started} ms)`);
checkOff();
console.log(`ok checkOff (${Date.now() - started} ms)`);
const threat = checkThreat();
console.log(`ok checkThreat (${Date.now() - started} ms)`);
checkTexts(threat);
console.log(`ok checkTexts (${Date.now() - started} ms)`);
const sited = checkSiting(threat);
console.log(`ok checkSiting (${Date.now() - started} ms)`);
checkDrought(sited);
console.log(`ok checkDrought (${Date.now() - started} ms)`);
checkLearn();
console.log(`ok checkLearn (${Date.now() - started} ms)`);
console.log('realism water contracts passed');
