#!/usr/bin/env node
'use strict';

// Ruins contracts (`display.ruins`, src/render/map/ruins.js): the ruins of a lost civilization are scenery of the
// surface map. On several seeded worlds the plan is a pure function of the terrain (same world same ruins, the
// cached plan equal to a fresh one), stands only on open land, hills and forest (never rock, water or marsh),
// inside the map, with every feature holding cells; drawing them changes only the terrain cells of the plan
// (never a road), crop marks keep the terrain glyph and leave in winter, a feature the colony builds over
// disappears whole, nothing is drawn with the option off or below ground, the lens names the ruin in every
// language without a raw key, and neither planning nor drawing calls Math.random or changes the state.

const assert = require('assert/strict');
const path = require('path');
const { loadConfig } = require('../../src/config');
const { getColorConfig } = require('../../src/render/colors');
const { buildGridBase } = require('../../src/render/map/grid');
const { createInitialState } = require('../../src/state');
const ruins = require('../../src/render/map/ruins');
const { tileInfo, lensTranslator } = require('../../src/render/lens/lens_text');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');
const SEEDS = [101, 222, 8888, 4242, 31337, 777];
const RUNTIME = { gridWidth: 150, gridHeight: 45 };
const STANDABLE = new Set(['plain', 'fertile', 'food', 'pasture', 'steppe', 'hill', 'forest']);
const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');

// A seeded world with the given config tweaks.
function world(seed, tweak) {
  const config = loadConfig(CONFIG_PATH);
  config.display.terrain.seed = seed;
  if (config.display.weather_effects) config.display.weather_effects.enabled = false;
  if (tweak) tweak(config);
  return { config, state: createInitialState(config, RUNTIME) };
}

// The comparable parts of a state (the ruins may read but never write them).
function stateDigest(state) {
  return JSON.stringify({ terrain: state.terrain, roads: state.roads, structures: state.structures, season: state.season,
    keys: Object.keys(state).sort(), layers: Object.keys(state.mapLayers || {}).sort(), ui: state.ui });
}

// Plans: deterministic, cached purely, on standable ground only, inside the map, no empty feature.
function validatePlans() {
  let total = 0;
  const kinds = new Set();
  for (const seed of SEEDS) {
    const { config, state } = world(seed);
    const settings = ruins.ruinsSettings(config);
    assert(settings, 'ruins are on by default');
    const plan = ruins.getRuinsPlan(state, config);
    assert(plan, `seed ${seed}: no plan`);
    const random = Math.random;
    Math.random = () => { throw new Error('planning the ruins called Math.random'); };
    let fresh;
    try {
      fresh = ruins.planRuins(state.terrain, state.mapLayers, settings,
        (state.structures || []).find((entry) => entry && entry.type === 'ruins') || null);
    } finally {
      Math.random = random;
    }
    assert.deepEqual([...fresh.cells], [...plan.cells], `seed ${seed}: the cached plan differs from a fresh one`);
    assert.deepEqual([...fresh.traces], [...plan.traces], `seed ${seed}: cached crop marks differ`);
    assert.equal(ruins.getRuinsPlan(state, config), plan, `seed ${seed}: the plan is not cached`);
    const { width, height, types } = state.terrain;
    for (const index of [...plan.cells.keys(), ...plan.traces.keys()]) {
      const x = index % width;
      const y = Math.floor(index / width);
      assert(x >= 0 && y >= 0 && x < width && y < height, `seed ${seed}: ruin outside the map at ${index}`);
      if (plan.cells.has(index) && plan.cells.get(index).kind === 'bridge') {
        assert.equal(types[y][x], 'river', `seed ${seed}: a broken bridge off a river at ${x},${y}`);
        continue;
      }
      assert(STANDABLE.has(types[y][x]), `seed ${seed}: ruin on ${types[y][x]} at ${x},${y}`);
    }
    for (const [index, cell] of plan.cells) {
      assert(cell.glyph && [...cell.glyph].length === 1, `seed ${seed}: ruin cell ${index} without one glyph`);
      assert(Object.values(settings.symbols).includes(cell.glyph), `seed ${seed}: glyph ${cell.glyph} not in the settings`);
      assert(Object.values(ruins.COLOR_KEYS).includes(cell.key), `seed ${seed}: colour key ${cell.key} unknown`);
    }
    for (const feature of plan.features) {
      assert(feature.cells.length > 0, `seed ${seed}: empty ${feature.kind}`);
      kinds.add(feature.kind);
    }
    total += plan.features.length;
  }
  assert(total >= SEEDS.length * 3, `too few ruins over ${SEEDS.length} worlds (${total})`);
  assert(kinds.size >= 6, `too little variety over ${SEEDS.length} worlds (${[...kinds].join(', ')})`);
  return kinds;
}

// Drawing: only plan cells change, never a road; traces keep the glyph; winter, off and below ground.
function validateDrawing() {
  // Worlds are founded first (founding draws from the game's random streams); then Math.random is watched.
  const worlds = SEEDS.slice(0, 3).map((seed) => ({ seed, ...world(seed) }));
  const random = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls += 1; return random(); };
  try {
    for (const { seed, config, state } of worlds) {
      const palette = getColorConfig(config);
      const before = stateDigest(state);
      const on = buildGridBase(state, config, RUNTIME, palette, '.', {});
      const view = ruins.ruinsView(state, config);
      const offConfig = loadConfig(CONFIG_PATH);
      offConfig.display.terrain.seed = seed;
      offConfig.display.weather_effects.enabled = false;
      offConfig.display.ruins.enabled = false;
      assert.equal(ruins.ruinsView(state, offConfig), null, 'ruins off still give a view');
      const off = buildGridBase(state, offConfig, RUNTIME, palette, '.', {});
      let drawn = 0;
      for (let y = 0; y < RUNTIME.gridHeight; y += 1) {
        for (let x = 0; x < RUNTIME.gridWidth; x += 1) {
          const cell = ruins.ruinCell(view, x, y);
          const road = state.roads && state.roads.types[y] && state.roads.types[y][x];
          if (!cell || road) {
            assert.equal(on[y][x], off[y][x], `seed ${seed}: ruins changed a cell outside the plan at ${x},${y}`);
            continue;
          }
          drawn += 1;
          if (cell.trace) assert.equal(strip(on[y][x]), strip(off[y][x]), `seed ${seed}: a crop mark changed the glyph at ${x},${y}`);
          else assert.equal(strip(on[y][x]), cell.glyph, `seed ${seed}: ruin glyph missing at ${x},${y}`);
        }
      }
      assert(drawn > 0, `seed ${seed}: no ruin drawn`);
      // Winter takes the crop marks away (traces_in_winter false) and keeps the stones.
      const season = state.season;
      state.season = { ...(season || {}), name: 'winter' };
      const winter = ruins.ruinsView(state, config);
      assert.equal(winter.traces, false, 'crop marks drawn in winter');
      const plan = winter.plan;
      for (const index of plan.traces.keys()) {
        if (!plan.cells.has(index)) assert.equal(ruins.ruinCell(winter, index % plan.width, Math.floor(index / plan.width)), null);
      }
      if (season === undefined) delete state.season;
      else state.season = season;
      assert.equal(stateDigest(state), before, `seed ${seed}: drawing the ruins changed the state`);
      // Below ground the map shows the floor, never the surface's ruins.
      if (state.underrealm) {
        const depthBefore = state.underrealm.activeDepth;
        const unlockedBefore = state.underrealm.maxUnlockedDepth;
        const enabledBefore = state.underrealm.enabled;
        state.underrealm.enabled = true;
        state.underrealm.maxUnlockedDepth = Math.max(1, Number(unlockedBefore) || 0);
        state.underrealm.activeDepth = 1;
        const deep = buildGridBase(state, config, RUNTIME, palette, '.', {});
        const deepOff = buildGridBase(state, offConfig, RUNTIME, palette, '.', {});
        assert.deepEqual(deep, deepOff, `seed ${seed}: ruins drawn below ground`);
        state.underrealm.activeDepth = depthBefore;
        state.underrealm.maxUnlockedDepth = unlockedBefore;
        state.underrealm.enabled = enabledBefore;
      }
    }
  } finally {
    Math.random = random;
  }
  assert.equal(randomCalls, 0, `planning or drawing the ruins called Math.random ${randomCalls} times`);
}

// A feature the colony builds over disappears whole; the others stay.
function validateHiding() {
  const { config, state } = world(SEEDS[0]);
  const plan = ruins.getRuinsPlan(state, config);
  const index = plan.features.findIndex((feature) => feature.kind !== 'old_road' && feature.glyphCells.length > 1);
  assert(index >= 0, 'no multi-cell feature to build over');
  const feature = plan.features[index];
  const cell = feature.glyphCells[0];
  const visibleBefore = ruins.hiddenFeatures(state, plan);
  assert(!visibleBefore.has(index), 'the chosen feature is hidden before any building');
  state.structures = [...(state.structures || []), { type: 'house', x: cell % plan.width, y: Math.floor(cell / plan.width) }];
  const hidden = ruins.hiddenFeatures(state, plan);
  assert(hidden.has(index), `a house on the ${feature.kind} did not hide it`);
  const view = ruins.ruinsView(state, config);
  for (const c of feature.cells) assert.equal(ruins.ruinCell(view, c % plan.width, Math.floor(c / plan.width)), null);
  assert(plan.features.some((_, i) => i !== index && !hidden.has(i)), 'one house hid every ruin');
}

// The lens names the ruin under the cursor, in every language, without a raw key.
function validateLens() {
  const { config, state } = world(SEEDS[1]);
  const plan = ruins.getRuinsPlan(state, config);
  const view = ruins.ruinsView(state, config);
  const [index] = [...plan.cells.keys()].filter((i) => ruins.ruinCell(view, i % plan.width, Math.floor(i / plan.width))
    && !(state.roads && state.roads.types[Math.floor(i / plan.width)][i % plan.width]));
  assert(index !== undefined, 'no visible ruin cell for the lens');
  const x = index % plan.width;
  const y = Math.floor(index / plan.width);
  const kind = ruins.ruinFeatureAt(state, config, x, y);
  assert(kind, 'ruinFeatureAt found nothing on a ruin cell');
  for (const language of ['en', 'it']) {
    const lang = loadConfig(CONFIG_PATH);
    lang.display.terrain.seed = SEEDS[1];
    lang.display.language = language;
    const info = tileInfo(state, lang, x, y, 0, lensTranslator(lang));
    const text = JSON.stringify(info);
    assert(!text.includes('lens.ruins') && !text.includes('lens.detail.ruins') && !text.includes('{name}'), `${language}: raw lens key`);
    const detail = info.details.find(([label]) => /Ruins|Rovine/.test(label));
    assert(detail, `${language}: no ruins row in the lens details`);
  }
  const offConfig = loadConfig(CONFIG_PATH);
  offConfig.display.ruins.enabled = false;
  assert.equal(ruins.ruinFeatureAt(state, offConfig, x, y), null, 'the lens names ruins with the option off');
}

const kinds = validatePlans();
validateDrawing();
validateHiding();
validateLens();
console.log(`Ruins contracts: PASS deterministic cached standable_ground bounds features(${[...kinds].sort().join(',')}) draw_only_plan crop_marks winter off underground hiding lens RNG_purity read_only`);
