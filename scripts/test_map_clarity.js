#!/usr/bin/env node
'use strict';

// Map clarity contracts (STRATEGY.md E79): in every season the terrain groups (open land, forest, water)
// stay apart in perceived colour, the gameplay glyphs (dwarves, buildings, roads, beasts, herds) stand
// out from every terrain colour of that season and from the dark terminal background, and no building
// shares both glyph and colour with a road. Distances are OKLab Delta E x 100 (below 5 two colours are
// hard to tell apart); ANSI 16 colours are measured on a typical dark-terminal palette, since terminals differ.
// Water motion (`display.map_animations.water`) is checked at its brightest and darkest frame, and the
// animated map is checked on a real world: colour only, same clock same frame, no clock no motion, no RNG.

const assert = require('assert');
const path = require('path');
const { loadConfig } = require('../src/config');
const { getResolvedDisplayColors, getColorConfig, foregroundRgb } = require('../src/render/colors');
const { buildGridBase } = require('../src/render/grid');
const { resolveWaterMotion, waterColorCode } = require('../src/render/water_motion');
const { createInitialState } = require('../src/state');

// `--config <file>` checks another configuration (e.g. a palette draft); config.json by default.
const configArg = process.argv.indexOf('--config');
const configPath = configArg > 0 ? path.resolve(process.argv[configArg + 1]) : path.join(__dirname, '..', 'config.json');
const config = loadConfig(configPath);
const colors = getResolvedDisplayColors(config);
const map = colors.map;

// Thresholds of the contract.
const GROUP_MIN = 10;        // open land vs forest vs water, every season
const WITHIN_MIN = 3;        // inside a group the glyphs differ; colours may be close but never equal
const GLYPH_MIN = 6;         // gameplay glyph vs any terrain colour of the season
const CONTRAST_MIN = 3;      // gameplay glyph vs the dark terminal background (WCAG ratio)
const ROAD_MOUNTAIN_MIN = 10;
const WATER_MOTION_GROUP_MIN = 8; // moving water at its extremes vs open land, forest and rock
const BACKGROUND = [24, 24, 27];
const GAMEPLAY = ['dwarf', 'house', 'mine', 'ruins', 'workshop', 'sawmill', 'watchtower', 'brewery', 'armory', 'granary', 'farm',
  'lodge', 'latrine', 'beast', 'herd', 'terrain_road'];

// Typical dark-terminal ANSI 16 palette (VS Code / xterm-like).
const ANSI16 = { 30: [0, 0, 0], 31: [205, 49, 49], 32: [13, 188, 121], 33: [229, 229, 16], 34: [36, 114, 200], 35: [188, 63, 188],
  36: [17, 168, 205], 37: [229, 229, 229], 90: [102, 102, 102], 91: [241, 76, 76], 92: [35, 209, 139], 93: [245, 245, 67], 94: [59, 142, 234],
  95: [214, 112, 214], 96: [41, 184, 219], 97: [255, 255, 255] };

// RGB of an ANSI xterm-256 index.
function xterm256(index) {
  if (index < 8) return ANSI16[30 + index];
  if (index < 16) return ANSI16[82 + index];
  if (index >= 232) { const v = 8 + 10 * (index - 232); return [v, v, v]; }
  const levels = [0, 95, 135, 175, 215, 255];
  const n = index - 16;
  return [levels[Math.floor(n / 36)], levels[Math.floor(n / 6) % 6], levels[n % 6]];
}

// RGB of a colour key (truecolor, 256-colour or ANSI 16 foreground code), or null.
function rgbOf(key) {
  const value = String(map[key] || '');
  let match = value.match(/38;2;(\d+);(\d+);(\d+)/);
  if (match) return match.slice(1).map(Number);
  match = value.match(/38;5;(\d+)/);
  if (match) return xterm256(Number(match[1]));
  const codes = [...value.matchAll(/\[(\d+)m/g)].map((m) => Number(m[1])).filter((n) => ANSI16[n]);
  return codes.length ? ANSI16[codes[codes.length - 1]] : null;
}

const linear = (u) => { const x = u / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
// OKLab coordinates of an sRGB colour.
function oklab([r, g, b]) {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const deltaE = (a, b) => { const p = oklab(a); const q = oklab(b); return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const contrast = (a, b) => { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// Terrain colour keys of one season as the renderer resolves them: the season palette, the active preset
// on top, base terrain keys for what neither sets, dense forest from the forest key's suffix.
function seasonTerrain(season) {
  const seasonal = colors.seasonal || {};
  const palette = { ...((seasonal.palettes || {})[season] || {}), ...(((seasonal.presets || {})[seasonal.preset] || {})[season] || {}) };
  const forest = palette.forest || 'terrain_forest';
  const dense = `terrain_forest_dense${forest.slice('terrain_forest'.length)}`;
  return { plain: palette.plain || 'terrain_plain', fertile: palette.fertile || 'terrain_fertile', food: palette.food || 'terrain_food',
    steppe: palette.steppe || 'terrain_steppe', forest, forest_dense: map[dense] ? dense : forest, river: palette.river || 'terrain_river',
    lake: palette.lake || 'terrain_lake', marsh: palette.marsh || 'terrain_marsh', scarp: 'terrain_scarp' };
}

const GROUPS = { land: ['plain', 'fertile', 'food', 'steppe'], forest: ['forest', 'forest_dense'], water: ['river', 'lake', 'marsh'], rock: ['scarp'] };
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

for (const season of config.seasons.order) {
  const terrain = seasonTerrain(season);
  const rgb = Object.fromEntries(Object.entries(terrain).map(([name, key]) => [name, rgbOf(key)]));
  for (const [name, value] of Object.entries(rgb)) assert.ok(value, `${season} ${name} (${terrain[name]}) has no colour`);
  const groupOf = (name) => Object.keys(GROUPS).find((group) => GROUPS[group].includes(name));
  const names = Object.keys(rgb);
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const d = deltaE(rgb[names[i]], rgb[names[j]]);
      const same = groupOf(names[i]) === groupOf(names[j]);
      check(d >= (same ? WITHIN_MIN : GROUP_MIN),
        `${season}: ${names[i]} and ${names[j]} too close (${d.toFixed(1)} < ${same ? WITHIN_MIN : GROUP_MIN})`);
    }
  }
  for (const key of GAMEPLAY) {
    const value = rgbOf(key);
    assert.ok(value, `${key} has no colour`);
    for (const [name, terrainRgb] of Object.entries(rgb)) {
      const d = deltaE(value, terrainRgb);
      check(d >= GLYPH_MIN, `${season}: ${key} blends into ${name} (${d.toFixed(1)} < ${GLYPH_MIN})`);
    }
  }
}
for (const key of GAMEPLAY) {
  const ratio = contrast(rgbOf(key), BACKGROUND);
  check(ratio >= CONTRAST_MIN, `${key} too dark on a dark terminal (contrast ${ratio.toFixed(1)} < ${CONTRAST_MIN})`);
}
const roadMountain = deltaE(rgbOf('terrain_road'), rgbOf('terrain_mountain_medium'));
check(roadMountain >= ROAD_MOUNTAIN_MIN, `roads look like mountains (${roadMountain.toFixed(1)} < ${ROAD_MOUNTAIN_MIN})`);
const roadGlyphs = new Set([...Object.values(config.display.terrain.roadSymbols || {}), ...Object.values(config.display.terrain.riverSymbols || {})]);
check(!roadGlyphs.has(config.symbols.watchtower), `the watchtower glyph ${config.symbols.watchtower} is a road or river glyph`);

// CP437 symbol table (E80): every map glyph is a code page 437 character, and no two map symbols share a
// glyph except the listed intentional pairs (the same thing seen twice, or told apart by colour and outline).
const CP437 = new Set([...' ☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂'
  + 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■']);
const SHARED_OK = [['armory', 'temple_of_ancestors', 'landmark_warrior_arena'], ['underrealm_lift_down', 'underrealm_lift_locked']];
const terrainConfig = config.display.terrain;
const glyphSources = { ...Object.fromEntries(Object.entries(config.symbols).map(([k, v]) => [`symbols.${k}`, v])),
  ...Object.fromEntries(['symbols', 'plainSymbols', 'mountainSymbols', 'hillSymbols', 'forestSymbols', 'roadSymbols', 'roadSpecialSymbols']
    .flatMap((group) => Object.entries(terrainConfig[group] || {}).filter(([, v]) => typeof v === 'string').map(([k, v]) => [`terrain.${group}.${k}`, v]))) };
for (const [where, glyph] of Object.entries(glyphSources)) {
  for (const ch of [...glyph]) check(CP437.has(ch), `${where} uses ${ch}, which is not a CP437 character`);
}
const byGlyph = {};
for (const [key, glyph] of Object.entries(config.symbols)) (byGlyph[glyph] = byGlyph[glyph] || []).push(key);
for (const [glyph, keys] of Object.entries(byGlyph)) {
  if (keys.length < 2) continue;
  check(SHARED_OK.some((group) => keys.every((k) => group.includes(k))), `map symbols ${keys.join(', ')} share the glyph ${glyph}`);
}

// Water motion: at its brightest and darkest frame water stays apart from the other terrain groups and
// from every gameplay glyph, in every season.
const motion = resolveWaterMotion(config, 0);
if (motion && motion.amplitude > 0) {
  const lit = (key, factor) => foregroundRgb(waterColorCode(map[key], factor), true);
  for (const season of config.seasons.order) {
    const terrain = seasonTerrain(season);
    for (const water of ['river', 'lake'].filter((name) => motion.types.has(name))) {
      for (const factor of [-motion.amplitude, motion.amplitude]) {
        const moving = lit(terrain[water], factor);
        for (const [name, key] of Object.entries(terrain)) {
          if (GROUPS.water.includes(name)) continue;
          const d = deltaE(moving, rgbOf(key));
          check(d >= WATER_MOTION_GROUP_MIN, `${season}: moving ${water} (${factor}) close to ${name} (${d.toFixed(1)} < ${WATER_MOTION_GROUP_MIN})`);
        }
        for (const key of GAMEPLAY) {
          const d = deltaE(moving, rgbOf(key));
          check(d >= GLYPH_MIN, `${season}: ${key} blends into moving ${water} (${d.toFixed(1)} < ${GLYPH_MIN})`);
        }
      }
    }
  }
}

// The animated map on a real world: no clock draws the still map, the same clock the same frame, another
// clock changes only the colour of river and lake tiles (never a glyph), and drawing never calls Math.random.
{
  const world = loadConfig(configPath);
  world.display.terrain.seed = 222;
  const runtime = { gridWidth: 150, gridHeight: 45 };
  const state = createInitialState(world, runtime);
  const palette = getColorConfig(world);
  const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
  const draw = (presentation) => buildGridBase(state, world, runtime, palette, '.', presentation);
  const random = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls += 1; return random(); };
  let still; let unclocked; let first; let again; let later; let disabled;
  try {
    unclocked = draw({});
    first = draw({ animationMs: 1000 });
    again = draw({ animationMs: 1000 });
    later = draw({ animationMs: 1600 });
    world.display.map_animations.enabled = false;
    disabled = draw({ animationMs: 1600 });
    still = draw();
  } finally {
    Math.random = random;
  }
  const same = (a, b) => a.every((row, y) => row.every((cell, x) => cell === b[y][x]));
  check(randomCalls === 0, `drawing the animated map called Math.random ${randomCalls} times`);
  check(same(still, unclocked) && same(still, disabled), 'a map without a clock or with map animations off is not the still map');
  check(same(first, again), 'the same presentation clock drew two different frames');
  let moved = 0;
  for (let y = 0; y < runtime.gridHeight; y += 1) {
    for (let x = 0; x < runtime.gridWidth; x += 1) {
      const type = state.terrain.types[y] && state.terrain.types[y][x];
      check(strip(later[y][x]) === strip(still[y][x]), `water motion changed the glyph at ${x},${y}`);
      if (later[y][x] !== first[y][x]) {
        moved += 1;
        check(type === 'river' || type === 'lake', `water motion changed a ${type} tile at ${x},${y}`);
      }
    }
  }
  check(moved > 0, 'water never moves between two presentation times');
}

if (failures.length) {
  console.error(`Map clarity: FAIL\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(`Map clarity: PASS ${config.seasons.order.join(' ')} terrain_groups gameplay_glyphs contrast roads watchtower cp437 unique_glyphs water_motion animated_map`);
