#!/usr/bin/env node
'use strict';

// Diet (REALISM.md R3, `health.diet`, on by default since E294, off on the World map's holds). The pure pieces: a
// source's food split among the groups by `sources` (grain when unnamed, its greens as grain out of `greensSeasons`),
// a need short only below its bound in the seasons it counts, the deficiency's effects nothing with the switch off;
// no `Math.random`. Off: no diet state, no Diet row in the Colony Report, the colony as before. On, on a seeded game:
// both stores' mixes equal to their stocks, the shares a whole and the levels within [0, 1], the same seed the same
// diet, the update free of `Math.random`. A need set out of reach: the deficiency rises to 1, the colony grows frail,
// outbreaks get deadlier, the Event Log tells it, translated into Italian. Greens set short: the council sends
// foragers and the land's food grows. Foraging ahead (`forage.ahead`): in autumn the council forages while the greens
// the next season would eat from the stores (the fresh store first, then the provisions) fall below `storeShare`,
// never out of autumn or with `storeShare` 0; on a seeded game it calls foragers only in autumn. The Colony Report's
// Diet row in English and Italian without a raw key.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const diet = require('../../src/simulation/people/diet');
const { beforeStruggle } = require('./before_struggle');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { translateEventText } = require('../../src/render/event_text');

const SEED = 101;
const TICKS = 3000;
const HEADS = ['Scurvy:', 'Want of meat:', 'Greens again:', 'Milk, meat and fish again:'];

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

// The game's config with the diet on when `on`; `edit` changes the diet's settings.
function gameConfig(on, edit = null) {
  const config = loadConfig();
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.health.diet.enabled = on;
  if (edit) edit(config.health.diet);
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

const total = (mix) => diet.GROUPS.reduce((sum, group) => sum + mix[group], 0);
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

function checkPure() {
  const config = gameConfig(true);
  const settings = diet.dietSettings(config);
  const base = loadConfig();
  assert.equal(diet.dietSettings(base).enabled, true, 'the diet is on by default (adopted by the user after E294)');
  assert.equal(base.kingdoms.colonyOverrides['health.diet.enabled'], false, 'the diet is off on the World map\'s holds');
  withoutRandom(() => {
    const field = diet.mixOf(settings, 'field', 'summer');
    assert.equal(field.grain, 1, 'an unnamed source is grain');
    assert.equal(diet.mixOf(settings, 'farm', 'winter').herd, 1, 'the farms give milk and meat');
    const summer = diet.mixOf(settings, 'terrain', 'summer');
    const winter = diet.mixOf(settings, 'terrain', 'winter');
    assert.ok(summer.greens > 0 && winter.greens === 0, 'foraged greens only in the greens seasons');
    assert.ok(near(total(summer), 1) && near(total(winter), 1), 'a source\'s split is a whole');
    assert.ok(near(winter.grain, summer.grain + summer.greens), 'out of season the greens count as grain');
    const greens = settings.needs.find((need) => need.name === 'greens');
    const protein = settings.needs.find((need) => need.name === 'protein');
    const poor = { grain: 1 - greens.minShare / 2, herd: 0, wild: 0, greens: greens.minShare / 2 };
    assert.equal(diet.needShort(greens, poor, 'summer'), true, 'greens short below the bound in summer');
    assert.equal(diet.needShort(greens, poor, 'winter'), false, 'the greens need does not count in winter');
    assert.equal(diet.needShort(protein, { grain: 0.9, herd: 0.05, wild: 0.03, greens: 0.02 }, 'winter'), false, 'protein above the bound');
    const off = diet.deficiencyEffects({ health: { diet: { levels: { protein: 1, greens: 1 } } } }, gameConfig(false));
    assert.deepEqual(off, { healthLoss: 0, mortality: 1 }, 'off: the deficiency does nothing');
    const on = diet.deficiencyEffects({ health: { diet: { levels: { protein: 1, greens: 0 } } } }, config);
    assert.equal(on.mortality, settings.mortalityFactor, 'a full deficiency multiplies outbreak mortality');
    assert.equal(on.healthLoss, settings.healthLoss, 'a full deficiency costs `healthLoss` a step');
  });
}

function checkOff() {
  const config = gameConfig(false);
  const state = play(config, 1200);
  assert.equal(diet.dietOf(state), null, 'off: no diet state');
  assert.ok(!JSON.stringify(buildColonyReport('economy', state, config)).includes('"Diet"'), 'off: no Diet row');
}

function checkOn() {
  const config = gameConfig(true);
  let checked = 0;
  const state = play(config, TICKS, (game, tick) => {
    if (tick % 50 !== 0) return;
    const record = diet.dietOf(game);
    assert.ok(record, 'on: the diet record exists');
    for (const group of diet.GROUPS) assert.ok(record.fresh[group] >= 0 && record.provisions[group] >= 0, 'mixes never negative');
    assert.ok(near(total(record.fresh), Math.max(0, game.stockpile.food)), 'the fresh mix is the food in store');
    assert.ok(near(total(record.provisions), Math.max(0, game.stockpile.provisions || 0)), 'the provisions\' mix is the provisions in store');
    const shares = diet.dietShares(game);
    if (shares) assert.ok(near(total(shares), 1), 'the diet\'s shares are a whole');
    for (const level of Object.values(record.levels)) assert.ok(level >= 0 && level <= 1, 'levels within [0, 1]');
    checked += 1;
  });
  assert.ok(checked > 0);
  const shares = diet.dietShares(state);
  assert.ok(shares.herd + shares.wild > 0, 'the colony eats milk, meat, game or fish');
  // The update itself draws nothing.
  const copy = JSON.parse(JSON.stringify(state));
  withoutRandom(() => diet.updateDiet(copy, config));
  const again = play(config, TICKS);
  assert.deepEqual(diet.dietOf(again), diet.dietOf(state), 'the same seed the same diet');
  return { state, config };
}

function checkDeficiency() {
  const config = gameConfig(true, (raw) => { raw.needs.protein.minShare = 0.99; });
  const told = new Set();
  let frail = 0;
  let maxLevel = 0;
  const state = play(config, TICKS, (game) => {
    for (const message of game.events.slice(0, 5)) if (typeof message === 'string' && HEADS.some((h) => message.startsWith(h))) told.add(message);
    maxLevel = Math.max(maxLevel, Number(diet.dietOf(game) && diet.dietOf(game).levels.protein || 0));
    frail = Math.max(frail, game.dwarves.filter((d) => d.state && d.state.health < 0.5).length);
  });
  assert.equal(maxLevel, 1, 'a need out of reach brings the deficiency to 1');
  assert.ok(frail > 0, 'a deficient colony grows frail');
  assert.ok(diet.dietOf(state).stats.onsets.protein >= 1, 'the onset is counted');
  assert.equal(diet.deficiencyEffects(state, config).mortality, config.health.diet.mortalityFactor, 'outbreaks deadlier');
  const list = [...told];
  assert.ok(list.some((m) => m.startsWith('Want of meat:')), 'the Event Log tells the want of meat');
  const it = { ...config, display: { ...config.display, language: 'it' } };
  withoutRandom(() => {
    for (const message of list) {
      const text = translateEventText(message, it);
      assert.ok(text !== message && !/\{[a-z_0-9]+\}|Scurvy|Want of meat|Greens again|Milk, meat/.test(text), `translated: ${message} -> ${text}`);
    }
  });
  return { state, config };
}

function checkForage() {
  const shortGreens = (raw) => { raw.needs.greens.minShare = 0.6; };
  // The game before STRUGGLE.md: on today's, idle hands already pick all that the land regrows, with the call or without it.
  const older = (edit) => { const config = beforeStruggle(gameConfig(true)); edit(config.health.diet); return config; };
  const config = older(shortGreens);
  const without = older((raw) => { shortGreens(raw); raw.forage.maxShare = 0; });
  const land = (state) => Number(state.production.totals.produced.food.terrain || 0);
  let wanted = 0;
  const foraged = play(config, TICKS, (game) => { if (diet.forageWanted(game, config)) wanted += 1; });
  const idle = play(without, TICKS);
  assert.ok(wanted > 0, 'short greens call for foragers');
  assert.equal(diet.forageWanted(idle, without), false, 'no foragers with `forage.maxShare` 0');
  assert.ok(land(foraged) > land(idle), `the foragers bring in the land's food (${land(foraged).toFixed(0)} > ${land(idle).toFixed(0)})`);
}

// A hand-built colony for the stores' greens: a season, the shares eaten, the two stores and their greens.
function storesState(season, { food, freshGreens, provisions, keptGreens }) {
  const mix = (amount, greens) => ({ grain: amount - greens, herd: 0, wild: 0, greens });
  return {
    season: { name: season },
    production: { needPerTick: { food: 1 } },
    stockpile: { food, provisions },
    health: { diet: { fresh: mix(food, freshGreens), provisions: mix(provisions, keptGreens), weight: 1,
      eaten: { grain: 0.9, herd: 0.05, wild: 0, greens: 0.05 }, levels: {} } },
  };
}

function checkAhead() {
  const config = gameConfig(true);
  const settings = diet.dietSettings(config);
  const season = config.seasons.durationTicks;
  assert.ok(settings.aheadShare > 0 && settings.aheadSeasons.has('autumn'), 'foraging ahead in autumn by default');
  const lean = { food: season / 2, freshGreens: 0, provisions: season * 4, keptGreens: 0 };
  const stocked = { food: season * 2, freshGreens: season * 2 * 0.1, provisions: season * 4, keptGreens: 0 };
  const half = { food: season / 2, freshGreens: season / 2 * 0.1, provisions: season * 4, keptGreens: season * 4 * 0.02 };
  withoutRandom(() => {
    assert.ok(near(diet.storedGreensShare(storesState('autumn', half), settings), 0.06), 'the fresh store first, then the provisions');
    assert.ok(near(diet.storedGreensShare(storesState('autumn', stocked), settings), 0.1), 'a season eaten from the fresh store alone');
    assert.equal(diet.forageWanted(storesState('autumn', lean), config), true, 'autumn with greenless stores: foragers');
    assert.equal(diet.forageWanted(storesState('autumn', stocked), config), false, 'autumn with greens in store: none');
    assert.equal(diet.forageWanted(storesState('summer', lean), config), false, 'out of autumn: none');
    const noAhead = gameConfig(true, (raw) => { raw.forage.ahead.storeShare = 0; });
    assert.equal(diet.forageWanted(storesState('autumn', lean), noAhead), false, 'none with `storeShare` 0');
  });
  // The seeded game was chosen on the game before STRUGGLE.md.
  const played = beforeStruggle(gameConfig(true));
  const noAhead = beforeStruggle(gameConfig(true));
  noAhead.health.diet.forage.ahead.storeShare = 0;
  const calls = { autumn: 0, other: 0 };
  play(played, TICKS, (game) => {
    if (diet.forageWanted(game, played) && !diet.forageWanted(game, noAhead)) calls[game.season.name === 'autumn' ? 'autumn' : 'other'] += 1;
  });
  assert.ok(calls.autumn > 0, `foraging ahead calls foragers in autumn (${calls.autumn} ticks)`);
  assert.equal(calls.other, 0, 'foraging ahead only in autumn');
}

// The first row labelled `label` anywhere in the report.
function findRow(node, label) {
  if (!node || typeof node !== 'object') return null;
  if (node.label === label && typeof node.value === 'string') return node;
  for (const value of Object.values(node)) {
    const found = findRow(value, label);
    if (found) return found;
  }
  return null;
}

function checkReport(deficient) {
  const { state, config } = deficient;
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    withoutRandom(() => {
      const report = buildColonyReport('economy', state, lang);
      const text = JSON.stringify(report);
      assert.ok(!/report\.(rows|economy)\./.test(text), `the report in ${language} has no raw key`);
      const label = language === 'en' ? 'Diet' : 'Dieta';
      const row = findRow(report, label);
      assert.ok(row, `the report in ${language} shows the Diet row`);
      assert.ok(!/\{[a-z_]+\}/.test(JSON.stringify(row)) && /%/.test(row.value), `the Diet row in ${language} is filled in: ${JSON.stringify(row)}`);
    });
  }
}

const started = Date.now();
checkPure();
console.log(`ok checkPure (${Date.now() - started} ms)`);
checkOff();
console.log(`ok checkOff (${Date.now() - started} ms)`);
checkOn();
console.log(`ok checkOn (${Date.now() - started} ms)`);
const deficient = checkDeficiency();
console.log(`ok checkDeficiency (${Date.now() - started} ms)`);
checkForage();
console.log(`ok checkForage (${Date.now() - started} ms)`);
checkAhead();
console.log(`ok checkAhead (${Date.now() - started} ms)`);
checkReport(deficient);
console.log(`ok checkReport (${Date.now() - started} ms)`);
console.log('realism diet contracts passed');
