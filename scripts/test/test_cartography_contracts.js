#!/usr/bin/env node
'use strict';

// Cartography contracts (`display.cartography`, E251): the map drawn like a map (quiet land, water as a mass with the
// sea in depth bands, foam and beaches, rivers by size with their springs and falls, rock faces stippled in Braille
// dots with a little scree below, sparse hills) is presentation only. On seeded worlds of several kinds: the plan is a pure cached
// function of the terrain (same world same map, no Math.random, the state untouched); nothing changes with the
// option off, without colours, below ground or when a caller asks for the classic look (the World map); roads keep
// their classic cells; every glyph drawn is the classic one, a blank or a cartography glyph; springs, falls, rock
// faces (dense on their uphill edge, scree only on quiet land), sea bands and beaches appear where the world has them; what stands on the water keeps the ground's
// background, dimmed like a shadow; at night the water darkens with the land and still reads as water; the legend
// names the springs, falls and stippled rock only with the option on; the export's frame (border, title, compass,
// legend, scale) is drawn in English and Italian without a raw key and nothing without its switch; the export pins
// the stippled rock's Braille to its cells.

const assert = require('assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('../../src/config');
const { getColorConfig } = require('../../src/render/colors');
const { buildGridBase } = require('../../src/render/map/grid');
const { createInitialState } = require('../../src/state');
const { buildRuntime } = require('../../src/runtime');
const { renderFrame } = require('../../src/render');
const { normalizeDayNight } = require('../../src/render/map/day_night');
const { buildLegendSections } = require('../../src/render/panels/legend');
const carto = require('../../src/render/map/cartography');
const { drawMapFrame } = require('../../src/render/map/map_frame');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');
const RUNTIME = { gridWidth: 150, gridHeight: 45 };
// Seeds of one world kind each: a coast, a canyon plateau, a lakeland, a river valley and a great range.
const SEEDS = { coast: 3, canyon_plateau: 34, lakeland: 1, river_valley: 17, great_range: 4 };
const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
const BACKGROUND = /48;2;(\d+);(\d+);(\d+)m/;

// A seeded world with the given config tweaks.
function world(seed, tweak) {
  const config = loadConfig(CONFIG_PATH);
  config.display.terrain.seed = seed;
  if (config.display.weather_effects) config.display.weather_effects.enabled = false;
  if (tweak) tweak(config);
  return { config, state: createInitialState(config, RUNTIME) };
}

const off = (config) => { config.display.cartography.enabled = false; };
const draw = (state, config, presentation = {}) => buildGridBase(state, config, RUNTIME, getColorConfig(config), '.', presentation);
const same = (a, b) => a.every((row, y) => row.every((cell, x) => cell === b[y][x]));

// The comparable parts of a state (the cartography may read but never write them).
function stateDigest(state) {
  return JSON.stringify({ terrain: state.terrain, roads: state.roads, structures: state.structures, season: state.season,
    keys: Object.keys(state).sort(), layers: Object.keys(state.mapLayers || {}).sort() });
}

// Pure and cached: the same world gives the same plan object and the same map, a new state of the same seed the
// same plan, no Math.random, the state untouched; the kinds asked for are the kinds generated.
function checkPure() {
  const look = (styles) => JSON.stringify(styles.map((style) => style && [style.glyph, style.id]));
  for (const [kind, seed] of Object.entries(SEEDS)) {
    const { config, state } = world(seed);
    assert.equal(state.terrain.relief.archetype, kind, `seed ${seed} is no longer a ${kind} world`);
    const freshTerrain = createInitialState(config, RUNTIME).terrain;
    const before = stateDigest(state);
    const random = Math.random;
    Math.random = () => { throw new Error('the cartography called Math.random'); };
    try {
      const plan = carto.cartographyPlan(state.terrain, config);
      assert(plan && plan.styles.length === state.terrain.width * state.terrain.height, `seed ${seed}: no plan`);
      assert.equal(carto.cartographyPlan(state.terrain, config), plan, `seed ${seed}: the plan is not cached`);
      const first = draw(state, config);
      assert(same(first, draw(state, config)), `seed ${seed}: two draws differ`);
      assert.equal(look(carto.cartographyPlan(freshTerrain, config).styles), look(plan.styles), `seed ${seed}: the same world planned another map`);
    } finally {
      Math.random = random;
    }
    assert.equal(stateDigest(state), before, `seed ${seed}: drawing changed the state`);
  }
}

// Off: the option off, the classic look asked for, no colours and below ground all draw the classic map.
function checkOff() {
  const { config, state } = world(SEEDS.coast);
  const { config: offConfig } = world(SEEDS.coast, off);
  assert.equal(carto.cartographySettings(offConfig), null, 'settings with the option off');
  const classic = draw(state, offConfig);
  assert(!same(classic, draw(state, config)), 'the cartography changes nothing on a coast world');
  assert(same(classic, draw(state, config, { cartography: false })), 'presentation.cartography false is not the classic map');
  const plain = structuredClone(config);
  plain.display.colors.enabled = false;
  const plainOff = structuredClone(offConfig);
  plainOff.display.colors.enabled = false;
  assert(same(draw(state, plain), draw(state, plainOff)), 'without colours the cartography changed the map');
  assert.equal(config.kingdoms.colonyOverrides['display.cartography.enabled'], false, 'the World map\'s holds keep the classic look');
  const below = createInitialState(config, RUNTIME);
  below.underrealm.maxUnlockedDepth = 1;
  below.underrealm.activeDepth = 1;
  assert(same(draw(below, config), draw(below, offConfig)), 'the cartography drew below ground');
}

// Glyphs and roads: every glyph drawn is the classic one, a blank, a cartography glyph, the lake's (waves and foam),
// the pronounced hill's (hilltops) or grass (the land's), and road cells keep their
// classic cells exactly (a road is laid across a river, a lake shore and open land).
function checkGlyphsAndRoads() {
  const glyphs = new Set([' ', ...Object.values(carto.cartographyGlyphs(loadConfig(CONFIG_PATH)))]);
  const terrainConfig = loadConfig(CONFIG_PATH).display.terrain;
  // Waves and foam are the lake's glyph, the tops of the hills the pronounced hill's.
  glyphs.add(terrainConfig.symbols.lake);
  glyphs.add(terrainConfig.hillSymbols.pronounced);
  for (const look of Object.values(loadConfig(CONFIG_PATH).display.cartography.land.types)) if (look.glyph) glyphs.add(look.glyph);
  for (const seed of Object.values(SEEDS)) {
    const { config, state } = world(seed);
    const { config: offConfig } = world(seed, off);
    const roads = state.roads;
    let laid = 0;
    for (let y = 2; y < state.terrain.height - 2 && laid < 40; y += 3) {
      for (let x = 0; x < state.terrain.width; x += 7) {
        if (!roads.types[y][x]) { roads.types[y][x] = 'h'; laid += 1; }
      }
    }
    const on = draw(state, config);
    const classic = draw(state, offConfig);
    for (let y = 0; y < RUNTIME.gridHeight; y += 1) {
      for (let x = 0; x < RUNTIME.gridWidth; x += 1) {
        if (roads.types[y] && roads.types[y][x]) {
          assert.equal(on[y][x], classic[y][x], `seed ${seed}: the road at ${x},${y} was restyled`);
          continue;
        }
        const glyph = strip(on[y][x]);
        assert(glyph === strip(classic[y][x]) || glyphs.has(glyph) || carto.isRockStipple(glyph), `seed ${seed}: ${glyph} at ${x},${y} is neither classic nor a cartography glyph`);
      }
    }
  }
}

// Features: springs and falls on the rivers (within the settings' count), stippled rock faces on the canyon plateau
// (every rock face a Braille pattern, the sample face falling south denser on its uphill half, scree only on quiet
// open land or hills below a face), sea bands, foam and beaches on the coast.
function checkFeatures() {
  const config = loadConfig(CONFIG_PATH);
  const g = carto.cartographyGlyphs(config);
  const settings = carto.cartographySettings(config);
  const dots = (glyph) => {
    const bits = glyph.codePointAt(0) - 0x2800;
    const count = (mask) => [...mask].filter((bit) => bits & bit).length;
    return { up: count([0x01, 0x08, 0x02, 0x10]), down: count([0x04, 0x20, 0x40, 0x80]) };
  };
  assert(carto.isRockStipple(g.scarp), `the rock face sample ${g.scarp} is not a Braille pattern`);
  assert(dots(g.scarp).up > dots(g.scarp).down, `the sample face falling south ${g.scarp} is not denser on its uphill half`);
  const QUIET = new Set(['plain', 'grass', 'fertile', 'food', 'pasture', 'steppe', 'hill']);
  const totals = { springs: 0, scarps: 0 };
  for (const [kind, seed] of Object.entries(SEEDS)) {
    const { config: seeded, state } = world(seed);
    const network = carto.riverNetwork(state.terrain, settings);
    assert(network.falls.length <= settings.rivers.falls, `seed ${seed}: ${network.falls.length} falls`);
    const grid = draw(state, seeded);
    const count = (test) => grid.reduce((sum, row) => sum + row.filter(test).length, 0);
    totals.springs += count((cell) => strip(cell) === g.spring);
    let faces = 0;
    for (let y = 0; y < state.terrain.height; y += 1) {
      for (let x = 0; x < state.terrain.width; x += 1) {
        const glyph = strip(grid[y][x]);
        const type = state.terrain.types[y][x];
        if (state.roads && state.roads.types[y] && state.roads.types[y][x]) continue;
        if (type === 'scarp') {
          assert(carto.isRockStipple(glyph) || !glyph.trim(), `seed ${seed}: the rock face at ${x},${y} is drawn ${glyph}`);
          if (carto.isRockStipple(glyph)) faces += 1;
        } else if (carto.isRockStipple(glyph)) {
          assert(QUIET.has(type), `seed ${seed}: scree on ${type} at ${x},${y}`);
        }
      }
    }
    totals.scarps += faces;
    if (kind === 'canyon_plateau') assert(faces > 20, `the canyon plateau has only ${faces} stippled rock faces`);
    if (kind === 'coast') {
      const palette = seeded.display.colors.map;
      for (const key of ['carto_sea_bg_shallow', 'carto_sea_bg', 'carto_sea_bg_open', 'carto_beach_bg']) {
        const code = palette[key].match(BACKGROUND)[0];
        assert(count((cell) => String(cell).includes(code)) > 0, `the coast has no ${key}`);
      }
      assert(count((cell) => strip(cell) === seeded.display.terrain.symbols.lake && String(cell).includes(palette.carto_foam.slice(2, -1))) > 0, 'the coast has no foam');
    }
  }
  assert(totals.springs > 0, 'no spring on any world');
}

// What stands on the water keeps the ground's background, dimmed by `under_dim`; a glyph with a background of its
// own and a ground without one are left alone.
function checkKeepGround() {
  const config = loadConfig(CONFIG_PATH);
  const water = '\x1b[38;2;143;208;234m\x1b[48;2;61;127;156m≈\x1b[0m';
  const land = '\x1b[38;2;100;138;99m♣\x1b[0m';
  const boat = '\x1b[38;5;255m▲\x1b[0m';
  const swimmer = '\x1b[48;2;36;70;128m\x1b[93m☻\x1b[0m';
  const base = [[water, water, land]];
  const grid = [[boat, swimmer, boat]];
  carto.keepGround(grid, base, 3, 1, config);
  const dim = Number(config.display.cartography.under_dim);
  const bg = carto.mapBackground(config);
  const expected = [61, 127, 156].map((v, k) => Math.round(v + (bg[k] - v) * dim)).join(';');
  assert.equal(grid[0][0], `\x1b[48;2;${expected}m${boat}`, 'a boat on the sea lost the water under it');
  assert.equal(grid[0][1], swimmer, 'a swimmer\'s own background was replaced');
  assert.equal(grid[0][2], boat, 'a glyph on plain land took a background');
  const offConfig = loadConfig(CONFIG_PATH);
  off(offConfig);
  const untouched = [[boat]];
  carto.keepGround(untouched, [[water]], 1, 1, offConfig);
  assert.equal(untouched[0][0], boat, 'the ground was kept with the option off');
}

// Night: on the full renderer the water's backgrounds darken with the land (darker than by day) and stay apart from
// the night's land background, so the sea and the lakes still read as water.
function checkNight() {
  const { config, state } = world(SEEDS.coast);
  const runtime = buildRuntime(config.display, { columns: 160, rows: 48 });
  const settings = normalizeDayNight(config);
  const frameAt = (tick) => {
    const view = createInitialState(config, runtime);
    view.tick = tick;
    return String(renderFrame(view, config, runtime, { animationMs: 1000 }));
  };
  const seaDay = config.display.colors.map.carto_sea_bg.match(BACKGROUND).slice(1).map(Number);
  const night = frameAt(settings.dayTicks + settings.transitionTicks + Math.floor(settings.nightTicks / 2));
  const dayCodes = new Set(Object.entries(config.display.colors.map).filter(([key]) => key.startsWith('carto_'))
    .map(([, code]) => (code.match(BACKGROUND) || [null])[0]).filter(Boolean));
  const left = [...night.matchAll(/48;2;\d+;\d+;\d+m/g)].filter((m) => dayCodes.has(m[0]));
  assert.equal(left.length, 0, `${left.length} cells keep a day background at night`);
  const blues = [...night.matchAll(/48;2;(\d+);(\d+);(\d+)m/g)].map((m) => m.slice(1).map(Number)).filter(([r, , b]) => b > r + 12);
  assert(blues.length > 50, 'the water does not read as water at night');
  assert(blues.every(([r, g, b]) => r + g + b < seaDay[0] + seaDay[1] + seaDay[2]), 'a water cell is as bright at night as by day');
  assert(state, 'world');
}

// The legend names the springs, falls and stippled rock faces only with the option on (and colours).
function checkLegend() {
  const labels = (config) => buildLegendSections(config).terrainParts.map(strip).join(' | ');
  const on = loadConfig(CONFIG_PATH);
  const g = carto.cartographyGlyphs(on);
  const text = labels(on);
  for (const glyph of [g.spring, g.falls, g.scarp]) assert(text.includes(glyph), `the legend lacks ${glyph}: ${text}`);
  const offConfig = loadConfig(CONFIG_PATH);
  off(offConfig);
  const classic = labels(offConfig);
  assert(!classic.includes(g.spring), 'the legend names springs with the option off');
}

// The export's frame: border, title, compass, legend and scale in English and Italian, no raw key or placeholder,
// nothing with its switch off or on a map too small for it.
function checkFrame() {
  const cell = () => ({ char: '.', color: { r: 1, g: 2, b: 3, css: 'x' }, background: null });
  const rows = (w, h) => Array.from({ length: h }, () => Array.from({ length: w }, cell));
  const color = (r, g, b) => ({ r, g, b, css: `rgb(${r}, ${g}, ${b})` });
  const facts = { title: 'Deep Hearth', year: 13, season: 'summer', dwarves: 391, seed: 3, archetype: 'coast' };
  for (const [language, legend, steps] of [['en', 'LEGEND', 'steps'], ['it', 'LEGENDA', 'passi']]) {
    const config = loadConfig(CONFIG_PATH);
    config.display.language = language;
    const drawn = drawMapFrame(rows(160, 50), config, facts, color);
    const text = drawn.map((row) => row.map((c) => c.char).join(''));
    assert.equal(text[0][0], '╔');
    assert.equal(text[49][159], '╝');
    assert(text.some((line) => line.includes('DEEP HEARTH')), `${language}: no title`);
    assert(text.some((line) => line.includes('391')), `${language}: no dwarves in the title`);
    assert(text.some((line) => line.includes(legend)), `${language}: no legend`);
    assert(text.some((line) => line.includes(steps)), `${language}: no scale`);
    assert(text.some((line) => line.includes('◄─┼─►')), `${language}: no compass rose`);
    for (const line of text) assert(!/legend\.|\{|\}/.test(line), `${language}: a raw key or placeholder in ${line}`);
    const inside = text.slice(10, 30).map((line) => line.slice(30, 120));
    assert(inside.every((line) => /^\.+$/.test(line)), `${language}: the frame covered the middle of the map`);
  }
  const offConfig = loadConfig(CONFIG_PATH);
  offConfig.display.cartography.frame.enabled = false;
  const untouched = drawMapFrame(rows(160, 50), offConfig, facts, color);
  assert(untouched.every((row) => row.every((c) => c.char === '.')), 'the frame was drawn with its switch off');
  const small = drawMapFrame(rows(30, 10), loadConfig(CONFIG_PATH), facts, color);
  assert(small.every((row) => row.every((c) => c.char === '.')), 'the frame was drawn on a map too small for it');
}

// The export pins the stippled rock to its cells: its Braille comes from a fallback font of another advance, so in
// every SVG row that holds one each Braille pattern is a run of its own and every run starts at its own column (a
// real export of a canyon plateau, the SVG read back).
function checkExportPins() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'carto-export-'));
  try {
    execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'export_map.js'), '--archetype=canyon_plateau',
      '--seed=77', '--ticks=0', '--time=day', '--rows=30', `--outDir=${out}`, '--name=pins'], { stdio: 'pipe' });
    const svg = fs.readFileSync(path.join(out, 'svg', 'pins.svg'), 'utf8');
    // The shipped map font (display.font, E254) travels inside the SVG, byte for byte, and the map draws with it first.
    const font = loadConfig(CONFIG_PATH).display.font;
    const face = svg.match(/@font-face \{ font-family: "([^"]+)"; src: url\(data:font\/ttf;base64,([A-Za-z0-9+/=]+)\)/);
    assert(face && face[1] === font.family, 'the SVG does not embed the map font');
    assert(Buffer.from(face[2], 'base64').equals(fs.readFileSync(path.join(__dirname, '..', '..', font.files.regular))), 'the embedded font is not the shipped file');
    assert(svg.includes(`<g id="map" style="font-family: &quot;${font.family}&quot;,`), 'the map does not draw with the embedded font first');
    const rows = svg.split('\n').filter((line) => line.includes('<text') && [...line].some(carto.isRockStipple));
    assert(rows.length > 3, `the exported canyon has ${rows.length} rows of stippled rock`);
    for (const row of rows) {
      const runs = [...row.matchAll(/<tspan( x="([\d.]+)")? fill="[^"]*">([^<]*)<\/tspan>/g)];
      assert(runs.every((run) => run[1]), `a run without its column in a row of stippled rock: ${row.slice(0, 120)}`);
      const xs = runs.map((run) => Number(run[2]));
      assert(xs.every((x, k) => k === 0 || x > xs[k - 1]), 'the runs of a row are not in column order');
      for (const run of runs) {
        const glyphs = [...run[3]];
        assert(!glyphs.some(carto.isRockStipple) || glyphs.length === 1, `stippled rock shares a run: ${run[3]}`);
      }
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

const checks = { pure: checkPure, off: checkOff, glyphs_roads: checkGlyphsAndRoads, features: checkFeatures,
  keep_ground: checkKeepGround, night: checkNight, legend: checkLegend, frame: checkFrame, export_pins: checkExportPins };
for (const fn of Object.values(checks)) fn();
console.log(`Cartography contracts: PASS ${Object.keys(checks).join(' ')}`);
