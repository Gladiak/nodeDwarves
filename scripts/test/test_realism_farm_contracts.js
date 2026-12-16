#!/usr/bin/env node
'use strict';

// The farming calendar (REALISM.md R2, `agriculture.calendar`, on since E293 by the user's decision, off on the World
// map's holds). The pure pieces: a ripe field
// loses nothing inside its window, `lossPerTick` a tick past it (`wetFactor` times as much in rain and storm), only on
// the part still uncut, up to `maxLoss`; all hands are called only to the field work the calendar names while fields
// wait for it. Off: no window state on the crops and no lost food, the colony as before. On (with summer tending) on a
// seeded game: non-providers reap and tend, the window's factor reaches the harvest's ledger, the lost food is booked,
// the same seed the same farming. The lens on a field past its window in English and Italian, without a raw key; no
// `Math.random` in the pure pieces or the lens. Haymaking (`herding.hay`, R2 part 2): the pure pieces (the winter's
// ration and reserve, the mowing a farm waits for within its meadow and crew); off no hay on the herds; on with the
// calendar on a seeded game meadows mown in summer only (non-providers among the mowers), the hay within the meadow's
// yield, the unfed animals slaughtered into provisions when winter starts with the breeding stock kept, the named
// factor `hay` on the herds' winter yield, the same seed the same herds; the lens's hay row in English and Italian.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const calendar = require('../../src/simulation/land/farm_calendar');
const herding = require('../../src/simulation/land/herding');
const { lensTranslator, structureInfo } = require('../../src/render/lens/lens_text');

const SEED = 101;
const TICKS = 6000;
const RAW = /lens\.[a-z_]+\.|\{[a-z_]+\}/;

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

// The game's config with the calendar on when `on` (and summer tending of `tend` ticks, haymaking with `hay`).
function gameConfig(on, tend = 0, hay = false) {
  const config = loadConfig();
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.agriculture.calendar.enabled = on;
  config.agriculture.tend.workTicks = tend;
  config.herding.hay.enabled = hay;
  return config;
}

function runtimeOf(config) {
  return buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
}

// Play `ticks` of a new colony with the seeded random stream.
function play(config, ticks, onTick) {
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try {
    const runtime = runtimeOf(config);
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
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

function checkPure() {
  const settings = calendar.calendarSettings(loadConfig());
  assert.equal(settings.enabled, true, 'R2 is on by default (adopted by the user after E293)');
  assert.ok(settings.allHands.has('harvest') && settings.allHands.has('tend'), 'all hands to the harvest and the tending');
  const on = { ...settings, enabled: true, windowTicks: 2, lossPerTick: 0.1, wetFactor: 2, maxLoss: 0.5 };
  withoutRandom(() => {
    const field = { id: 'f1', crop: { stage: 'ripe' } };
    const state = { weather: { type: 'clear' }, jobs: [] };
    calendar.advanceWindow(state, on, [field], 48);
    calendar.advanceWindow(state, on, [field], 48);
    assert.equal(field.crop.loss, undefined, 'nothing lost inside the window');
    calendar.advanceWindow(state, on, [field], 48);
    assert.ok(Math.abs(field.crop.loss - 0.1) < 1e-12, 'past the window: lossPerTick a tick');
    state.weather.type = 'rain';
    calendar.advanceWindow(state, on, [field], 48);
    assert.ok(Math.abs(field.crop.loss - 0.3) < 1e-12, 'in the rain wetFactor times as much');
    state.jobs = [{ type: 'task', task: 'farm', data: { action: 'harvest', fieldId: 'f1' }, workRemaining: 24 }];
    calendar.advanceWindow(state, on, [field], 48);
    assert.ok(Math.abs(field.crop.loss - 0.4) < 1e-12, 'half cut: half the loss');
    calendar.advanceWindow(state, on, [field], 48);
    assert.equal(field.crop.loss, 0.5, 'never past maxLoss');
    assert.equal(calendar.windowFactor(field.crop), 0.5, 'the share still standing');
    assert.equal(calendar.windowFactor({}), 1, 'a crop without loss stands whole');
    const growing = { id: 'f2', crop: { stage: 'growing' } };
    calendar.advanceWindow(state, on, [growing], 48);
    assert.equal(growing.crop.ripeTicks, undefined, 'only ripe fields count the window');
    // All hands only where fields wait.
    const summer = { season: { name: 'summer' }, structures: [{ crop: { stage: 'growing' } }] };
    assert.equal(calendar.fieldWorkWaiting(summer, on, 24), true, 'untended fields in summer');
    assert.equal(calendar.fieldWorkWaiting(summer, on, 0), false, 'no tending without its work');
    assert.equal(calendar.fieldWorkWaiting({ ...summer, season: { name: 'winter' } }, on, 24), false, 'nothing in winter');
    assert.equal(calendar.fieldWorkWaiting({ season: { name: 'autumn' }, structures: [{ crop: { stage: 'ripe' } }] }, on, 0), true, 'ripe fields in autumn');
    assert.equal(calendar.allHandsTask(on, { provider: 'farm', data: { action: 'harvest' } }), true, 'the harvest is all-hands work');
    assert.equal(calendar.allHandsTask(on, { provider: 'farm', data: { action: 'sow' } }), false, 'sowing is not');
    assert.equal(calendar.allHandsTask(on, { provider: 'herd', data: { action: 'harvest' } }), false, 'only field work');
    // The helpers' pace on all-hands work only, and only with the calendar on.
    const paced = { agriculture: { calendar: { enabled: true, allHands: ['harvest'], helperPace: 0.8 } } };
    assert.equal(calendar.helperPace(paced, { task: 'farm', data: { action: 'harvest' } }), 0.8, 'all-hands work at helperPace');
    assert.equal(calendar.helperPace(paced, { task: 'farm', data: { action: 'sow' } }), null, 'other field work at the levy pace');
    assert.equal(calendar.helperPace({ agriculture: { calendar: { ...paced.agriculture.calendar, enabled: false } } }, { task: 'farm', data: { action: 'harvest' } }), null, 'off: the levy pace');
  });
}

function checkOff() {
  const state = play(gameConfig(false), 3000);
  const crops = (state.structures || []).filter((s) => s.crop).map((s) => s.crop);
  assert.ok(crops.length > 0, 'fields to look at');
  assert.ok(crops.every((crop) => crop.ripeTicks === undefined && crop.loss === undefined), 'off: no window on the crops');
  assert.equal(state.agriculture.stats.windowLost, undefined, 'off: no lost food');
}

// The calendar with summer tending on a seeded game.
function checkOn() {
  const config = gameConfig(true, 24);
  const helpers = { harvest: 0, tend: 0 };
  let lossSeen = null;
  const state = play(config, TICKS, (s) => {
    for (const job of s.jobs || []) {
      if (job.type !== 'task' || job.task !== 'farm' || !job.data) continue;
      const dwarf = s.dwarves.find((d) => d.id === job.dwarfId);
      if (dwarf && dwarf.caste !== 'providers' && helpers[job.data.action] !== undefined) helpers[job.data.action] += 1;
    }
    if (!lossSeen) {
      const field = (s.structures || []).find((f) => f.crop && f.crop.stage === 'ripe' && Number(f.crop.loss) > 0);
      if (field) lossSeen = JSON.parse(JSON.stringify(field));
    }
  });
  assert.ok(helpers.harvest > 0, 'non-providers reap with all hands');
  assert.ok(helpers.tend > 0, 'non-providers tend with all hands');
  const stats = state.agriculture.stats;
  assert.ok(stats.harvested > 0 && stats.tended > 0, 'fields harvested and tended');
  assert.ok(Number(stats.windowLost) > 0, 'some harvest lost past the window');
  assert.ok(Number(stats.windowLost) < Number(stats.harvestedFood), 'the loss a part of the harvest');
  const factors = state.modifierLedger && state.modifierLedger.harvestYield && state.modifierLedger.harvestYield.food
    && state.modifierLedger.harvestYield.food.factors;
  assert.ok(factors && Number.isFinite(factors.window), 'the window is a named factor of the harvest');
  const again = play(gameConfig(true, 24), TICKS);
  assert.deepEqual(again.agriculture.stats, stats, 'the same seed the same farming');
  return { config, lossSeen };
}

// The lens on a field past its window, in English and Italian.
function checkLens({ config, lossSeen }) {
  assert.ok(lossSeen, 'a ripe field losing its crop was seen');
  const field = lossSeen;
  const state = { season: { name: 'autumn' }, structures: [field], dwarves: [], agriculture: { grain: 10 } };
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    withoutRandom(() => {
      const text = JSON.stringify(structureInfo(field, state, lang, tr));
      assert.ok(!RAW.test(text), `the lens in ${language} has no raw key or placeholder: ${text}`);
      assert.ok(text.includes(tr('lens.detail.harvest_window')), `the lens in ${language} shows the harvest window`);
      assert.ok(text.includes(tr('lens.why.field_shattering', { pct: Math.round(field.crop.loss * 100) })), `the lens in ${language} tells the loss`);
    });
  }
  const off = gameConfig(false);
  const text = JSON.stringify(structureInfo(field, state, off, lensTranslator(off)));
  assert.ok(!text.includes(lensTranslator(off)('lens.detail.harvest_window')), 'off: no harvest window row');
}

function checkHayPure() {
  const hay = herding.getHaySettings(loadConfig().herding.hay);
  assert.equal(hay.enabled, true, 'haymaking is on by default (adopted by the user after E293)');
  withoutRandom(() => {
    const settings = { ...hay, perAnimal: 1, perMow: 2, mowers: 3, reserve: 0.5 };
    assert.equal(herding.hayTarget(settings, { animals: 10 }), 15, 'the ration and the reserve');
    assert.equal(herding.mowsWanted(settings, { animals: 10, hay: 15, meadow: 20 }), 0, 'no mowing with the target in store');
    assert.equal(herding.mowsWanted(settings, { animals: 10, hay: 12, meadow: 20 }), 2, 'as many mowers as the deficit needs');
    assert.equal(herding.mowsWanted(settings, { animals: 10, hay: 0, meadow: 20 }), 3, 'never more than the crew');
    assert.equal(herding.mowsWanted(settings, { animals: 10, hay: 0, meadow: 3 }), 1, 'never more than the meadow holds');
    assert.equal(herding.mowsWanted(settings, { animals: 10, hay: 0, meadow: 1 }), 0, 'a meadow mown out');
    const on = calendar.calendarSettings({ agriculture: { calendar: { enabled: true, allHands: ['mow'] } } });
    assert.equal(calendar.allHandsTask(on, { provider: 'herd', data: { action: 'mow' } }), true, 'all hands to the mowing');
    assert.equal(calendar.allHandsTask(on, { provider: 'herd', data: { action: 'tend' } }), false, 'not to the herds\' other work');
    assert.equal(calendar.fieldWorkWaiting({ season: { name: 'summer' }, structures: [] }, on, 0, true), true, 'meadows waiting in summer');
    assert.equal(calendar.fieldWorkWaiting({ season: { name: 'autumn' }, structures: [] }, on, 0, true), false, 'no mowing in autumn');
  });
}

// Haymaking with the calendar and tending on a seeded game.
function checkHay() {
  const off = play(gameConfig(false), 2000);
  assert.ok(herding.farms(off).every((farm) => farm.herd.hay === undefined && farm.herd.meadow === undefined), 'off: no hay on the herds');
  const config = gameConfig(true, 24, true);
  const hay = herding.getHaySettings(config.herding.hay);
  let helpers = 0;
  let mowsOutOfSummer = 0;
  let culls = 0;
  let provisionsBefore = 0;
  let season = null;
  let farmSeen = null;
  const state = play(config, TICKS, (s) => {
    const name = s.season && s.season.name;
    for (const job of s.jobs || []) {
      if (job.type !== 'task' || job.task !== 'herd' || !job.data || job.data.action !== 'mow') continue;
      if (name !== 'summer') mowsOutOfSummer += 1;
      const dwarf = s.dwarves.find((d) => d.id === job.dwarfId);
      if (dwarf && dwarf.caste !== 'providers') helpers += 1;
    }
    for (const farm of herding.farms(s)) {
      assert.ok(Number(farm.herd.hay || 0) >= 0 && Number(farm.herd.animals) >= 0, 'hay and herds never negative');
    }
    if (name === 'winter' && season !== 'winter') {
      for (const farm of herding.farms(s)) {
        assert.ok(farm.herd.animals >= Math.min(hay.breedingStock, farm.herd.animals) - 1e-9, 'the breeding stock kept');
        if (farm.herd.animals > hay.breedingStock + 1e-9) {
          // The winter's first tick already ate its share of the hay.
          const eaten = farm.herd.animals * hay.perAnimal / config.seasons.durationTicks;
          assert.ok(farm.herd.animals <= (Number(farm.herd.hay) + eaten) / hay.perAnimal + 1e-6, 'no more animals into the winter than the hay feeds');
        }
      }
      const culled = Number(s.herding.stats.culled || 0);
      if (culled > culls) assert.ok(Number(s.stockpile.provisions || 0) > provisionsBefore - 1e-9, 'the slaughter into provisions');
      culls = culled;
    }
    if (name === 'autumn' && !farmSeen) {
      const farm = herding.farms(s).find((f) => Number(f.herd.hay) > 0);
      if (farm) farmSeen = JSON.parse(JSON.stringify(farm));
    }
    provisionsBefore = Number(s.stockpile.provisions || 0);
    season = name;
  });
  const stats = state.herding.stats;
  assert.ok(Number(stats.mown) > 0 && Number(stats.hay) > 0, 'meadows mown into hay');
  assert.equal(mowsOutOfSummer, 0, 'mowing in summer only');
  assert.ok(helpers > 0, 'non-providers mow with all hands');
  assert.ok(Number(stats.hay) <= Number(stats.mown) * hay.perMow * 1.5 + 1e-6, 'the hay within the meadow\'s yield');
  assert.ok(Number(stats.culled) > 0 && Number(stats.slaughterFood) > 0, 'unfed animals slaughtered into provisions');
  const factors = state.modifierLedger && state.modifierLedger.herdYield && state.modifierLedger.herdYield.food
    && state.modifierLedger.herdYield.food.factors;
  assert.ok(factors && Number.isFinite(factors.hay), 'hay is a named factor of the herds\' yield');
  const again = play(gameConfig(true, 24, true), TICKS);
  assert.deepEqual(again.herding.stats, stats, 'the same seed the same herds');
  // The lens's hay row on a farm with hay, in English and Italian; none with haymaking off.
  assert.ok(farmSeen, 'a farm with hay in autumn');
  const view = { season: { name: 'autumn' }, structures: [farmSeen], dwarves: [] };
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    withoutRandom(() => {
      const text = JSON.stringify(structureInfo(farmSeen, view, lang, tr));
      assert.ok(!RAW.test(text), `the farm's lens in ${language} has no raw key or placeholder: ${text}`);
      assert.ok(text.includes(tr('lens.detail.hay')), `the farm's lens in ${language} shows its hay`);
    });
  }
  const plain = gameConfig(false);
  assert.ok(!JSON.stringify(structureInfo(farmSeen, view, plain, lensTranslator(plain))).includes(lensTranslator(plain)('lens.detail.hay')), 'off: no hay row');
}

const started = Date.now();
checkPure();
console.log(`ok checkPure (${Date.now() - started} ms)`);
checkOff();
console.log(`ok checkOff (${Date.now() - started} ms)`);
const on = checkOn();
console.log(`ok checkOn (${Date.now() - started} ms)`);
checkLens(on);
console.log(`ok checkLens (${Date.now() - started} ms)`);
checkHayPure();
console.log(`ok checkHayPure (${Date.now() - started} ms)`);
checkHay();
console.log(`ok checkHay (${Date.now() - started} ms)`);
console.log('realism farm contracts passed');
