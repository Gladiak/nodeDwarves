#!/usr/bin/env node
'use strict';

// Latrine levels (open step 18, `health.sanitation.levels`, on by default since E227): fewer latrines raised in level instead
// of many. Off: every latrine stays level 1, the plan only builds and the health record keeps no raises. On: a latrine
// of level L serves L x `capacityPerLatrine`; the plan raises the lowest latrine while one stands below `levelMax` and
// builds a new one only when every latrine is at its maximum, so a seeded game ends with fewer latrines serving at
// least as many dwarves; the lens shows what a raised latrine serves, in English and Italian; the same seed raises
// the same latrines.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { getHealthSettings, latrines, latrineLevel, sanitationCapacity } = require('../../src/simulation/people/health');
const { lensTranslator, structureInfo } = require('../../src/render/lens/lens_text');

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

// The game's config, latrine levels on when `on`.
function gameConfig(on) {
  const config = loadConfig();
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.health.sanitation.levels.enabled = on;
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
    return state;
  } finally {
    Math.random = original;
  }
}

function checkDefaults() {
  const settings = getHealthSettings(loadConfig());
  assert.equal(settings.levels.enabled, true, 'latrine levels are on by default (E227)');
  const state = { structures: [{ type: 'latrine', level: 3 }, { type: 'latrine' }, { type: 'house', level: 4 }] };
  assert.equal(latrineLevel(state.structures[1]), 1, 'a latrine without a level is level 1');
  assert.equal(sanitationCapacity(state, settings), 4 * settings.capacityPerLatrine, 'capacity counts the latrines\' levels');
}

function checkOff() {
  const state = play(gameConfig(false), TICKS);
  assert.ok(latrines(state).length > 0, 'latrines are built');
  assert.ok(latrines(state).every((structure) => latrineLevel(structure) === 1), 'off: every latrine stays level 1');
  assert.equal(state.health.raises, undefined, 'off: the health record keeps no raises');
  return state;
}

function checkOn(off) {
  const config = gameConfig(true);
  const { levelMax } = getHealthSettings(config).levels;
  let count = 0;
  let raisedSeen = false;
  const state = play(config, TICKS, (s) => {
    const built = latrines(s);
    for (const structure of built) assert.ok(latrineLevel(structure) <= levelMax, 'no latrine above its maximum');
    if (built.length > count) {
      // A new latrine is built only once every older one stood at its maximum.
      const older = built.slice(0, count);
      assert.ok(older.every((structure) => latrineLevel(structure) === levelMax), 'a new latrine only when the others are at their maximum');
      count = built.length;
    }
    if (built.some((structure) => latrineLevel(structure) > 1)) raisedSeen = true;
  });
  assert.ok(raisedSeen && state.health.stats.raised > 0, 'latrines are raised');
  const settings = getHealthSettings(config);
  assert.ok(latrines(state).length < latrines(off).length, `fewer latrines (${latrines(state).length} against ${latrines(off).length})`);
  assert.ok(sanitationCapacity(state, settings) >= sanitationCapacity(off, settings) - levelMax * settings.capacityPerLatrine,
    'serving about as many dwarves');
  // The lens on a raised latrine says how many it serves.
  const raised = latrines(state).find((structure) => latrineLevel(structure) > 1);
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    const text = JSON.stringify(structureInfo(raised, state, lang, tr));
    assert.ok(!RAW.test(text), `the lens in ${language} has no raw key or placeholder: ${text}`);
    assert.ok(text.includes(String(latrineLevel(raised) * settings.capacityPerLatrine)), `the lens in ${language} shows what the latrine serves`);
  }
  const again = play(gameConfig(true), TICKS);
  assert.deepEqual(latrines(again).map((s) => [s.x, s.y, latrineLevel(s)]), latrines(state).map((s) => [s.x, s.y, latrineLevel(s)]), 'the same seed raises the same latrines');
}

const started = Date.now();
checkDefaults();
console.log(`ok checkDefaults (${Date.now() - started} ms)`);
const off = checkOff();
console.log(`ok checkOff (${Date.now() - started} ms)`);
checkOn(off);
console.log(`ok checkOn (${Date.now() - started} ms)`);
console.log('latrine contracts passed');
