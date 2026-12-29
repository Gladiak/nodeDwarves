#!/usr/bin/env node
'use strict';

// Warm clothing (REALISM.md R5, `health.warmth`). The pure pieces: nobody chilled with the switch off, out of winter,
// clothed or at home, twice as much in a harsh winter; the farms wanted for their wool; no `Math.random`. The books:
// wool at the shearing, hides from the slaughter, the hunt and the winter's cull, wear, one suit a task and never
// without wool. Off: no record and no row in the Colony Report. On, on a seeded game: suits begun in the cold seasons
// only, made less worn and the founders' equal to what is there, the same seed the same clothes. The lens, the report
// and the Event Log in English and Italian without a raw key.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const warmth = require('../../src/simulation/people/warmth');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { translateEventText } = require('../../src/render/event_text');
const { lensTranslator, dwarfInfo } = require('../../src/render/lens/lens_text');

const SEED = 101;
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, `${message}: ${a} and ${b}`);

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

function withRandom(random, fn) {
  const original = Math.random;
  Math.random = random;
  try { return fn(); } finally { Math.random = original; }
}
const withoutRandom = (fn) => withRandom(() => { throw new Error('Math.random called'); }, fn);

function gameConfig(on) {
  const config = loadConfig();
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.health.warmth.enabled = on;
  return config;
}

function play(config, ticks, onTick) {
  return withRandom(mulberry32(SEED), () => {
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const game = createInitialState(config, runtime);
    for (let t = 1; t <= ticks; t += 1) {
      stepState(game, config, runtime, null);
      if (onTick) onTick(game, t);
    }
    return game;
  });
}

// Four dwarves: at home, out of doors, below ground, homeless.
function smallColony(suits, season = 'winter') {
  return {
    season: { name: season },
    climate: { current: { harshWinter: false } },
    structures: [{ id: 'h', type: 'house', x: 1, y: 1 }, { id: 'f', type: 'farm', x: 5, y: 5, herd: { animals: 10 } }],
    dwarves: [{ id: 'a', homeId: 'h', x: 1, y: 1 }, { id: 'b', homeId: 'h', x: 4, y: 1 },
      { id: 'c', homeId: 'h', x: 4, y: 1, underrealmDuty: { active: true, depth: 2 } }, { id: 'd', homeId: null, x: 1, y: 1 }],
    herding: { stats: { culled: 0 } },
    hunting: { stats: { food: 0 } },
    health: { warmth: { suits, raw: 0, season, culled: 0, game: 0, made: 0, worn: 0 } },
  };
}

function checkPure() {
  const on = gameConfig(true);
  const s = warmth.warmthSettings(on);
  withoutRandom(() => {
    assert.equal(warmth.chillLoss(smallColony(0), gameConfig(false)), null, 'off, nobody is cold');
    assert.equal(warmth.chillLoss(smallColony(0, 'autumn'), on), null, 'only in winter');
    assert.equal(warmth.chillLoss(smallColony(4), on), null, 'everybody clothed');
    const state = smallColony(0);
    assert.deepEqual(state.dwarves.map(warmth.chillLoss(state, on)), [0, s.outdoorLoss, 0, s.outdoorLoss], 'only out of doors');
    state.climate.current.harshWinter = true;
    assert.equal(warmth.chillLoss(state, on)(state.dwarves[1]), s.outdoorLoss * s.harshFactor, 'a harsh winter bites more');
    for (const covered of [0, 0.3, 0.8, 1]) {
      const clothed = Array.from({ length: 4000 }, (unused, n) => ({ id: `dwarf_${n}` })).filter((dwarf) => warmth.isClothed(dwarf, covered)).length / 4000;
      assert.ok(Math.abs(clothed - covered) < 0.03, `with suits for ${covered} of the dwarves, ${clothed} wear one`);
    }
    assert.ok(!warmth.wantsHerds(smallColony(0), on), 'ten animals clothe four dwarves');
    const bare = smallColony(0);
    bare.structures.pop();
    assert.ok(warmth.wantsHerds(bare, on), 'without a herd the council wants one');
    assert.ok(!warmth.wantsHerds(bare, gameConfig(false)), 'never with the switch off');
  });
}

function checkBooks() {
  const on = gameConfig(true);
  const s = warmth.warmthSettings(on);
  withoutRandom(() => {
    const state = smallColony(4, 'spring');
    const record = state.health.warmth;
    state.season.name = s.shearSeason;
    warmth.updateWarmth(state, on);
    near(record.raw, 10 * s.woolPerAnimal, 'the wool of the shearing');
    near(record.suits + record.worn, 4, 'what is worn out is gone');
    state.herding.stats.culled = 3;
    state.hunting.stats.food = 2;
    warmth.updateWarmth(state, on);
    near(record.raw, 10 * s.woolPerAnimal + 3 * s.hides.slaughter + 2 * s.hides.game, 'the hides of the slaughter and the hunt');
    state.herding.stats.culled = 0;
    const before = record.raw;
    warmth.updateWarmth(state, on);
    near(record.raw, before, "a new Age's books take nothing back");
    const off = { ...smallColony(4), health: {} };
    warmth.updateWarmth(off, gameConfig(false));
    assert.equal(off.health.warmth, undefined, 'no record with the switch off');
  });
}

function findRow(node, label) {
  if (!node || typeof node !== 'object') return null;
  if (node.label === label && node.value !== undefined) return node;
  for (const value of Object.values(node)) {
    const found = findRow(value, label);
    if (found) return found;
  }
  return null;
}

function checkGame() {
  const config = gameConfig(true);
  const { sewSeasons } = warmth.warmthSettings(config);
  let founders = 0;
  let busy = new Set();
  let sewing = null;
  const game = () => play(config, 1900, (state, t) => {
    const record = state.health.warmth;
    if (t === 1) { founders = state.dwarves.length; busy = new Set(); }
    // A suit begun in winter may be finished in spring; none is begun then.
    const now = new Set(state.dwarves.filter((dwarf) => dwarf.job && dwarf.job.task === 'clothing').map((dwarf) => dwarf.id));
    if (!sewSeasons.has(state.season.name)) for (const id of now) assert.ok(busy.has(id), `a suit begun in ${state.season.name}`);
    busy = now;
    assert.ok(record.suits >= 0 && record.raw >= 0, 'never below zero');
    if (!sewing && state.season.name === 'winter') {
      const dwarf = state.dwarves.find((entry) => entry.job && entry.job.task === 'clothing');
      if (dwarf) sewing = structuredClone({ dwarf, state: { ...state, health: { ...state.health, warmth: { ...record, suits: 0 } } } });
    }
  });
  const first = game();
  const record = first.health.warmth;
  assert.ok(record.made > 0, 'suits are sewn');
  near(record.suits, founders + record.made - record.worn, 'the founders\' suits and those made, less those worn out');
  assert.deepEqual(game().health.warmth, record, 'the same seed, the same clothes');
  assert.ok(sewing, 'somebody sews in winter');

  for (const language of ['en', 'it']) {
    const it = language === 'it';
    const lang = { ...config, display: { ...config.display, language } };
    withoutRandom(() => {
      const label = it ? 'Vestiti caldi' : 'Warm clothes';
      for (const [suits, raw] of [[999, 0], [0, 5], [0, 0]]) {
        const state = { ...first, health: { ...first.health, warmth: { ...record, suits, raw } } };
        const row = findRow(buildColonyReport('economy', state, lang), label);
        assert.ok(row && /%/.test(row.value) && row.note, `the report's row in ${language}`);
        assert.ok(!/report\.|\{[a-z]+\}/.test(JSON.stringify(row)), `no raw key: ${JSON.stringify(row)}`);
      }
      const off = { ...lang, health: { ...lang.health, warmth: { ...lang.health.warmth, enabled: false } } };
      assert.equal(findRow(buildColonyReport('economy', first, off), label), null, 'no row with the switch off');
      const text = JSON.stringify(dwarfInfo(sewing.dwarf, sewing.state, lang, lensTranslator(lang)));
      assert.ok(text.includes(it ? 'cuce vestiti' : 'sewing clothes'), `the lens names the work in ${language}: ${text}`);
      assert.ok(text.includes(it ? 'Senza vestiti caldi' : 'No warm clothes'), `the lens says who is cold in ${language}`);
    });
  }
  const message = 'Winter comes: 12 dwarves have no warm clothes';
  assert.equal(translateEventText(message, { display: { language: 'it' } }), "Arriva l'inverno: 12 nani sono senza vestiti caldi");
}

for (const check of [checkPure, checkBooks, checkGame]) {
  const started = Date.now();
  check();
  console.log(`ok ${check.name} (${Date.now() - started} ms)`);
}
console.log('realism people contracts passed');
