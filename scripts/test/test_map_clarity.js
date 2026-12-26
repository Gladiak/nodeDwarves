#!/usr/bin/env node
'use strict';

// Map clarity contracts (STRATEGY.md E79): in every season the terrain groups (open land, forest, water)
// stay apart in perceived colour, the gameplay glyphs (dwarves, buildings, roads, beasts, herds, merchant,
// caravans) stand out from every terrain colour of that season and from the dark terminal background, and no
// building shares both glyph and colour with a road. The other characters (merchant, camp caravans, Underrealm
// hostiles) share the hollow face ☺, the dwarves keep the full one ☻, and in every theme each character's
// colour stays apart from the dwarves, the story focus colours, the delvers and the other characters. Distances are OKLab Delta E x 100 (below 5 two colours are
// hard to tell apart); ANSI 16 colours are measured on a typical dark-terminal palette, since terminals differ.
// Water is drawn still (E278): on a real world without weather the map is the same at every clock, and no RNG.
// Weather on the map (`display.weather_effects`) drawn as particles: each weather's glyph is a CP437 character
// no map symbol uses, and on a real world it touches only terrain cells (never roads), never changes a
// terrain colour, draws the same frame for the same clock, nothing without a clock or with the option off,
// and never calls Math.random. Drawn as atmosphere (the default style): the straw of dried grass keeps the terrain
// groups apart and every gameplay glyph apart from it, in every season a drought can come, and every gameplay glyph
// stays readable under the darkest cloud shadow; on a real world every glyph stays and buildings and roads keep
// their colours, the same clock draws the same frame, nothing changes without a clock or with the option off, cold
// weather brings the snowfields down the slopes, and no Math.random.
// Ruins (`display.ruins`) use CP437 glyphs of their own and stay readable mixed into the land they stand on.
// Day and night (`display.day_night`) on a real world: nothing without a clock, with the option off, in
// daylight or at speeds where a whole day would pass in under `min_cycle_seconds`; the day lasts longer than
// the night; at night only colours change (never a glyph), buildings keep their colours while fields, herds
// and the merchant darken, roads glow gold and lantern light is warm, every building, road and lit cell stays
// readable on its night background, dusk and dawn change softly from tick to tick, no speed level flashes, the
// same tick and clock draw the same frame, and no Math.random.
// The Underrealm view (`display.underrealm_view`): rock as a mass of stone lighter than the cave, CP437 glyphs, the delvers, raiders and lifts
// readable on every rock layer's floor, the fog, the animation colour-only and frame-stable, no Math.random.
// Cartography (`display.cartography`, E251): CP437 glyphs no ruin or weather particle uses and no map symbol but the
// listed shares, its lines readable on the dark terminal and every gameplay glyph readable on its water, marsh and
// beach backgrounds.
// The spring blossom (`display.colors.seasonal.cherry`) colours broadleaf forest only, never a fir.

const assert = require('assert');
const path = require('path');
const { loadConfig } = require('../../src/config');
const { getResolvedDisplayColors, getColorConfig, foregroundRgb, hasBackgroundColor } = require('../../src/render/colors');
const { buildGridBase } = require('../../src/render/map/grid');
const { normalizeWeatherLook } = require('../../src/render/map/weather_effects');
const { resolveWeatherAtmosphere } = require('../../src/render/map/weather_atmosphere');
const { normalizeDayNight, darknessAt, midnightNear, resolveDayNight, nightPanelColors, applyDayNight, lightMap, frameLight, flickerAt } = require('../../src/render/map/day_night');
const { renderFrame } = require('../../src/render');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { altitudeBelts, snowlineNow, beltLook } = require('../../src/render/map/altitude_belts');
const { ruinsGlyphs, ruinColorCode, COLOR_KEYS: RUIN_COLOR_KEYS, TRACE_KEY: RUIN_TRACE_KEY } = require('../../src/render/map/ruins');
const { trailsGlyphs, troddenLook, COLOR_KEYS: TRAIL_COLOR_KEYS } = require('../../src/render/map/trails');
const { cartographyGlyphs, isRockStipple, PALETTE_KEYS: CARTO_KEYS } = require('../../src/render/map/cartography');
const { applyGlyphSet } = require('../../src/session/glyph_set');
const { readFont } = require('../tools/font_cmap');
const { resolveUnderrealmView, applyUnderrealmView, terrainShape, stratumAt, floorBackground, isRevealedOpenCell, waterBackground } = require('../../src/render/map/underrealm_view');

// `--config <file>` checks another configuration (e.g. a palette draft); config.json by default.
const configArg = process.argv.indexOf('--config');
const configPath = configArg > 0 ? path.resolve(process.argv[configArg + 1]) : path.join(__dirname, '..', '..', 'config.json');
const config = loadConfig(configPath);
const colors = getResolvedDisplayColors(config);
const map = colors.map;

// Thresholds of the contract.
const GROUP_MIN = 10;        // open land vs forest vs water, every season
const WITHIN_MIN = 3;        // inside a group the glyphs differ; colours may be close but never equal
const GLYPH_MIN = 6;         // gameplay glyph vs any terrain colour of the season
const CONTRAST_MIN = 3;      // gameplay glyph vs the dark terminal background (WCAG ratio)
const ROAD_MOUNTAIN_MIN = 10;
const FIGURE_MIN = 12;       // a hollow-face character vs the dwarves, the story focus colours, the delvers and each other
// The dark terminal background the palette is drawn on: the active theme's own (`display.themes.<id>.background`),
// or a typical dark terminal.
const activeTheme = ((config.display || {}).themes || {})[(config.display || {}).theme] || {};
const BACKGROUND = Array.isArray(activeTheme.background) && activeTheme.background.length === 3 ? activeTheme.background.map(Number) : [24, 24, 27];
const GAMEPLAY = ['dwarf', 'house', 'mine', 'ruins', 'workshop', 'sawmill', 'watchtower', 'brewery', 'armory', 'granary', 'farm',
  'lodge', 'latrine', 'hospital', 'beast', 'herd', 'herd_winter', 'terrain_road',
  'merchant', 'external_camp_caravan'];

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
function rgbOf(key, palette = map) {
  const value = String(palette[key] || '');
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
    lake: palette.lake || 'terrain_lake', marsh: palette.marsh || 'terrain_marsh', scarp: 'terrain_scarp',
    // Altitude belts (display.terrain.belts): mountain conifers are forest, alpine meadow is open land.
    conifer: palette.conifer || 'terrain_conifer', alpine: palette.alpine || 'terrain_alpine' };
}

const GROUPS = { land: ['plain', 'fertile', 'food', 'steppe', 'alpine'], forest: ['forest', 'forest_dense', 'conifer'], water: ['river', 'lake', 'marsh'], rock: ['scarp'] };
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
// The sea as salt water (FISHING.md 6, look C): its four looks are water, apart from open land and forest in every
// season, from each other and the fresh waters, and never hide a gameplay glyph.
const SEA_LOOKS = ['terrain_sea_surf', 'terrain_sea_shallow', 'terrain_sea', 'terrain_sea_deep'];
for (const season of config.seasons.order) {
  const terrain = seasonTerrain(season);
  for (const key of SEA_LOOKS) {
    const value = rgbOf(key);
    assert.ok(value, `${key} has no colour`);
    for (const [name, terrainKey] of Object.entries(terrain)) {
      const d = deltaE(value, rgbOf(terrainKey));
      const water = GROUPS.water.includes(name);
      check(d >= (water ? WITHIN_MIN : GROUP_MIN), `${season}: ${key} and ${name} too close (${d.toFixed(1)})`);
    }
  }
}
for (let i = 0; i < SEA_LOOKS.length; i += 1) {
  for (let j = i + 1; j < SEA_LOOKS.length; j += 1) {
    const d = deltaE(rgbOf(SEA_LOOKS[i]), rgbOf(SEA_LOOKS[j]));
    check(d >= WITHIN_MIN, `${SEA_LOOKS[i]} and ${SEA_LOOKS[j]} too close (${d.toFixed(1)})`);
  }
  for (const key of GAMEPLAY) {
    const d = deltaE(rgbOf(key), rgbOf(SEA_LOOKS[i]));
    check(d >= GLYPH_MIN, `${key} blends into ${SEA_LOOKS[i]} (${d.toFixed(1)} < ${GLYPH_MIN})`);
  }
}

// The snowfield of the altitude belts never hides a gameplay glyph.
for (const key of GAMEPLAY) {
  const d = deltaE(rgbOf(key), rgbOf('terrain_snow'));
  check(d >= GLYPH_MIN, `${key} blends into the snowfield (${d.toFixed(1)} < ${GLYPH_MIN})`);
}
for (const key of GAMEPLAY) {
  const ratio = contrast(rgbOf(key), BACKGROUND);
  check(ratio >= CONTRAST_MIN, `${key} too dark on a dark terminal (contrast ${ratio.toFixed(1)} < ${CONTRAST_MIN})`);
}
const roadMountain = deltaE(rgbOf('terrain_road'), rgbOf('terrain_mountain_medium'));
check(roadMountain >= ROAD_MOUNTAIN_MIN, `roads look like mountains (${roadMountain.toFixed(1)} < ${ROAD_MOUNTAIN_MIN})`);
const roadGlyphs = new Set([...Object.values(config.display.terrain.roadSymbols || {}), ...Object.values(config.display.terrain.riverSymbols || {})]);
check(!roadGlyphs.has(config.symbols.watchtower), `the watchtower glyph ${config.symbols.watchtower} is a road or river glyph`);

// Map glyphs (E80, E254): with the classic glyph set every map glyph is a code page 437 character; the extended set
// (the config's own glyphs) and any other set also draw characters of the shipped map font (`display.font`, DejaVu
// Sans Mono). In every set no two map symbols share a glyph except the listed intentional pairs (the same thing seen
// twice, or told apart by colour and outline).
const CP437 = new Set([...' ☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂'
  + 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■']);
// The other characters share the hollow face (the dwarves keep the full one) and are told apart by colour.
const FIGURES = ['merchant', 'external_camp_caravan', 'underrealm_hostile'];
const SHARED_OK = [['armory', 'temple_of_ancestors'], ['underrealm_lift_down', 'underrealm_lift_locked'], FIGURES];
const MAP_FONT = readFont(path.join(__dirname, '..', '..', config.display.font.files.regular)).codePoints;
// Every map glyph of a config: the building and figure table and the terrain's glyph groups (the rivers' with
// `rivers`: they share the roads' lines, so the checks of glyphs of their own below leave them out).
function glyphSourcesOf(cfg, rivers = false) {
  const terrainConfig = cfg.display.terrain;
  const groups = ['symbols', 'plainSymbols', 'mountainSymbols', 'hillSymbols', 'forestSymbols', ...(rivers ? ['riverSymbols'] : []), 'roadSymbols', 'roadSpecialSymbols'];
  return { ...Object.fromEntries(Object.entries(cfg.symbols).map(([k, v]) => [`symbols.${k}`, v])),
    ...Object.fromEntries(groups
      .flatMap((group) => Object.entries(terrainConfig[group] || {}).filter(([, v]) => typeof v === 'string').map(([k, v]) => [`terrain.${group}.${k}`, v]))) };
}
const glyphSetIds = [...new Set([config.display.glyph_set, ...Object.keys(config.display.glyph_sets || {})])];
check(glyphSetIds.includes('classic'), 'there is no classic glyph set');
const setConfigs = Object.fromEntries(glyphSetIds.map((setId) => {
  const cfg = structuredClone(config);
  cfg.display.glyph_set = setId;
  return [setId, applyGlyphSet(cfg)];
}));
// The map glyphs of every set, for the checks of glyphs of their own (weather, ruins, cartography).
const glyphSources = Object.assign({}, ...glyphSetIds.map((setId) => Object.fromEntries(
  Object.entries(glyphSourcesOf(setConfigs[setId])).map(([where, glyph]) => [`${setId}:${where}`, glyph]))));
for (const setId of glyphSetIds) {
  const cfg = setConfigs[setId];
  const strict = setId === 'classic';
  for (const [where, glyph] of Object.entries(glyphSourcesOf(cfg, true))) {
    for (const ch of [...glyph]) {
      const ok = CP437.has(ch) || (!strict && MAP_FONT.has(ch.codePointAt(0)));
      check(ok, `${setId}: ${where} uses ${ch}, which is not a CP437 character${strict ? '' : ' nor in the map font'}`);
    }
  }
  const byGlyph = {};
  for (const [key, glyph] of Object.entries(cfg.symbols)) (byGlyph[glyph] = byGlyph[glyph] || []).push(key);
  for (const [glyph, keys] of Object.entries(byGlyph)) {
    if (keys.length < 2) continue;
    check(SHARED_OK.some((group) => keys.every((k) => group.includes(k))), `${setId}: map symbols ${keys.join(', ')} share the glyph ${glyph}`);
  }
  const roads = new Set([...Object.values(cfg.display.terrain.roadSymbols || {}), ...Object.values(cfg.display.terrain.riverSymbols || {})]);
  check(!roads.has(cfg.symbols.watchtower), `${setId}: the watchtower glyph ${cfg.symbols.watchtower} is a road or river glyph`);
}
// Every path a glyph set names is a glyph config.json holds, and the classic set leaves no extended glyph behind.
for (const [setId, set] of Object.entries(config.display.glyph_sets || {})) {
  for (const [key, value] of Object.entries(set)) {
    const leaf = key.split('.').reduce((node, part) => (node && Object.hasOwn(node, part) ? node[part] : undefined), config);
    check(leaf !== undefined && typeof leaf === typeof value, `${setId}: ${key} is not a config value of its type`);
  }
}
check(FIGURES.every((key) => config.symbols[key] !== config.symbols.dwarf), 'a character shares the dwarves\' glyph');
// In every theme each hollow-face character stays apart in colour from the dwarves, the Story Director's focus
// colours (which repaint dwarves), the delvers and the other characters, and readable on the theme's background.
for (const themeId of Object.keys((config.display || {}).themes || {})) {
  const themed = structuredClone(config);
  themed.display.theme = themeId;
  const palette = getResolvedDisplayColors(themed).map;
  const themeBackground = Array.isArray(config.display.themes[themeId].background) ? config.display.themes[themeId].background.map(Number) : [24, 24, 27];
  const references = ['dwarf', 'story_focus_major', 'story_focus_critical', 'story_focus_legendary', 'underrealm_delver'];
  for (const key of FIGURES) {
    const value = rgbOf(key, palette);
    assert.ok(value, `${themeId}: ${key} has no colour`);
    for (const other of [...references, ...FIGURES.filter((k) => k !== key)]) {
      const d = deltaE(value, rgbOf(other, palette));
      check(d >= FIGURE_MIN, `${themeId}: ${key} looks like ${other} (${d.toFixed(1)} < ${FIGURE_MIN})`);
    }
    const ratio = contrast(value, themeBackground);
    check(ratio >= CONTRAST_MIN, `${themeId}: ${key} too dark on its background (contrast ${ratio.toFixed(1)} < ${CONTRAST_MIN})`);
  }
}

// Weather particles: glyphs of their own, so a particle never reads as a map symbol.
const weatherTypes = Object.entries((config.display.weather_effects || {}).types || {})
  .map(([type, raw]) => [type, normalizeWeatherLook(raw)]).filter(([, look]) => look);
for (const [type, look] of weatherTypes) {
  check(CP437.has(look.glyph), `${type} particles use ${look.glyph}, which is not a CP437 character`);
  const owner = Object.entries(glyphSources).find(([, value]) => [...value].includes(look.glyph));
  check(!owner, `${type} particles use ${look.glyph}, already the glyph of ${owner && owner[0]}`);
}

// Ruins of a lost civilization (`display.ruins`): CP437 glyphs no map symbol, terrain glyph or weather particle
// uses (the Underrealm may share one: another layer),
// and, mixed into every open-land, hill and forest colour of every season, walls and towers readable on the dark
// terminal and the fainter rubble, paths and crop marks still visible (RUIN_CONTRAST_MIN).
const RUIN_CONTRAST_MIN = 2;
const ruinGlyphs = ruinsGlyphs(config);
const ruinByGlyph = {};
for (const [kind, glyph] of Object.entries(ruinGlyphs)) {
  check(CP437.has(glyph), `ruin ${kind} uses ${glyph}, which is not a CP437 character`);
  const owner = Object.entries(glyphSources).find(([, value]) => [...value].includes(glyph));
  check(!owner, `ruin ${kind} uses ${glyph}, already the glyph of ${owner && owner[0]}`);
  const weather = weatherTypes.find(([, look]) => look.glyph === glyph);
  check(!weather, `ruin ${kind} uses ${glyph}, the ${weather && weather[0]} particle`);
  (ruinByGlyph[glyph] = ruinByGlyph[glyph] || []).push(kind);
}
for (const [glyph, kinds] of Object.entries(ruinByGlyph)) check(kinds.length === 1, `ruins ${kinds.join(', ')} share the glyph ${glyph}`);
if (Object.keys(ruinGlyphs).length) {
  const ruinLand = Object.keys(map).filter((key) => /^terrain_(plain|fertile|food|pasture|steppe|hill|forest)/.test(key));
  for (const key of Object.values(RUIN_COLOR_KEYS).concat(RUIN_TRACE_KEY)) {
    assert.ok(map[key], `${key} has no colour`);
    const min = key === 'ruin_wall' || key === 'ruin_tower' ? CONTRAST_MIN : RUIN_CONTRAST_MIN;
    for (const land of ruinLand) {
      const ratio = contrast(foregroundRgb(ruinColorCode(colors, key, land), true), BACKGROUND);
      check(ratio >= min, `${key} on ${land} too dark on a dark terminal (contrast ${ratio.toFixed(1)} < ${min})`);
    }
  }
}

// Cartography (E251): its glyphs are CP437 characters of their own (sharing a glyph only with the empty ground, the
// field at rest, told apart by the water under the ripples, and the shore type, which no generator draws), never
// a ruin's or a weather particle's; its lines and marks readable on the dark terminal (the faint waves of the deep
// sea at RUIN_CONTRAST_MIN), its water drawn on backgrounds apart from the map's, and what may stand there readable
// on the ground kept under it (dimmed by `under_dim`): every gameplay glyph on the marsh and the beach, the
// figures, boats, weirs and ice holes on the water.
const CARTO_SHARED_OK = { dot: ['symbols.empty'], ripple: ['symbols.field_resting'], falls: ['terrain.symbols.shore'] };
// The one exception to CP437: the stippled rock faces are Braille patterns, which no other map symbol uses.
for (const [kind, glyph] of Object.entries(cartographyGlyphs(config))) {
  check(CP437.has(glyph) || (kind === 'scarp' && isRockStipple(glyph)), `cartography ${kind} uses ${glyph}, which is not a CP437 character`);
  const owners = Object.entries(glyphSources).filter(([, value]) => [...value].includes(glyph)).map(([where]) => where);
  check(owners.every((where) => (CARTO_SHARED_OK[kind] || []).includes(where.slice(where.indexOf(':') + 1))), `cartography ${kind} uses ${glyph}, already the glyph of ${owners.join(', ')}`);
  const ruin = Object.entries(ruinGlyphs).find(([, value]) => value === glyph);
  check(!ruin, `cartography ${kind} uses ${glyph}, the ruin ${ruin && ruin[0]}`);
  const weather = weatherTypes.find(([, look]) => look.glyph === glyph);
  check(!weather, `cartography ${kind} uses ${glyph}, the ${weather && weather[0]} particle`);
}
{
  const braille = Object.entries(glyphSources).filter(([, value]) => [...value].some(isRockStipple)).map(([where]) => where);
  check(!braille.length, `a map symbol uses a Braille pattern, the stippled rock's: ${braille.join(', ')}`);
}
{
  const backgroundOf = (key) => { const m = String(map[key] || '').match(/48;2;(\d+);(\d+);(\d+)/); return m ? m.slice(1).map(Number) : null; };
  const grounds = CARTO_KEYS.filter((key) => backgroundOf(key));
  const lines = CARTO_KEYS.filter((key) => !grounds.includes(key));
  for (const key of lines) {
    assert.ok(rgbOf(key), `${key} has no colour`);
    const min = key === 'carto_wave_deep' ? RUIN_CONTRAST_MIN : CONTRAST_MIN;
    const ratio = contrast(rgbOf(key), BACKGROUND);
    check(ratio >= min, `${key} too dark on a dark terminal (contrast ${ratio.toFixed(1)} < ${min})`);
  }
  const underDim = Number(config.display.cartography.under_dim);
  const WATER_FIGURES = ['beast', 'herd', 'herd_winter', 'boat', 'weir', 'weir_broken', 'ice_hole'];
  for (const key of grounds) {
    const ground = backgroundOf(key).map((v, k) => v + (BACKGROUND[k] - v) * underDim);
    const land = key === 'carto_marsh_bg' || key === 'carto_beach_bg';
    for (const glyph of land ? GAMEPLAY : WATER_FIGURES) {
      assert.ok(rgbOf(glyph), `${glyph} has no colour`);
      const ratio = contrast(rgbOf(glyph), ground);
      check(ratio >= RUIN_CONTRAST_MIN, `${glyph} unreadable on ${key} (contrast ${ratio.toFixed(1)} < ${RUIN_CONTRAST_MIN})`);
    }
  }
  // The water's backgrounds stand apart from the map's own.
  for (const key of grounds.filter((k) => /lake|sea/.test(k))) {
    const d = deltaE(backgroundOf(key), BACKGROUND);
    check(d >= WITHIN_MIN, `${key} too close to the map's background (${d.toFixed(1)} < ${WITHIN_MIN})`);
  }
}

// Cart tracks and footpaths (`display.trails`, E272): in every glyph set the footpath's straight lines are glyphs of
// their own (no map symbol, ruin, weather particle or cartography mark), its corners and crossings and every cart
// track glyph the roads' lines of that set (told apart by colour); CP437 characters in the classic set and the map
// font's otherwise; both colours readable on the dark terminal and apart from the roads' and from each other.
const TRAIL_APART_MIN = 6;
for (const setId of glyphSetIds) {
  const cfg = setConfigs[setId];
  const strict = setId === 'classic';
  const roadLines = new Set(Object.values(cfg.display.terrain.roadSymbols || {}));
  for (const [kind, symbols] of Object.entries(trailsGlyphs(cfg))) {
    for (const [part, glyph] of Object.entries(symbols)) {
      check(CP437.has(glyph) || (!strict && MAP_FONT.has(glyph.codePointAt(0))), `${setId}: ${kind} ${part} uses ${glyph}, which is not a CP437 character${strict ? '' : ' nor in the map font'}`);
      if (kind === 'footpath' && (part === 'horizontal' || part === 'vertical')) {
        const owner = Object.entries(glyphSources).find(([, value]) => [...value].includes(glyph));
        check(!owner, `${setId}: the footpath's ${part} line ${glyph} is already the glyph of ${owner && owner[0]}`);
        const ruin = Object.entries(ruinGlyphs).find(([, value]) => value === glyph);
        check(!ruin, `${setId}: the footpath's ${part} line ${glyph} is the ruin ${ruin && ruin[0]}`);
        const weather = weatherTypes.find(([, look]) => look.glyph === glyph);
        check(!weather, `${setId}: the footpath's ${part} line ${glyph} is the ${weather && weather[0]} particle`);
        const carto = Object.entries(cartographyGlyphs(cfg)).find(([, value]) => value === glyph);
        check(!carto, `${setId}: the footpath's ${part} line ${glyph} is the cartography's ${carto && carto[0]}`);
      } else {
        check(roadLines.has(glyph), `${setId}: the ${kind}'s ${part} ${glyph} is not one of the roads' lines`);
      }
    }
  }
}
for (const key of Object.values(TRAIL_COLOR_KEYS)) {
  assert.ok(rgbOf(key), `${key} has no colour`);
  const ratio = contrast(rgbOf(key), BACKGROUND);
  check(ratio >= CONTRAST_MIN, `${key} too dark on a dark terminal (contrast ${ratio.toFixed(1)} < ${CONTRAST_MIN})`);
  const fromRoad = deltaE(rgbOf(key), rgbOf('terrain_road'));
  check(fromRoad >= TRAIL_APART_MIN, `${key} looks like a road (${fromRoad.toFixed(1)} < ${TRAIL_APART_MIN})`);
}
{
  const [track, footpath] = Object.values(TRAIL_COLOR_KEYS);
  const apart = deltaE(rgbOf(track), rgbOf(footpath));
  check(apart >= TRAIL_APART_MIN, `cart tracks and footpaths share a colour (${apart.toFixed(1)} < ${TRAIL_APART_MIN})`);
}
// A growing trail's trodden tip (`display.trails.growth`): a CP437 glyph in every glyph set, in colours readable on a
// dark terminal and apart from the roads' (its glyph, not its colour, tells it from the whole trail).
for (const setId of glyphSetIds) {
  const look = troddenLook(setConfigs[setId]);
  if (!look) continue;
  check(CP437.has(look.symbol), `${setId}: the trodden trail's ${look.symbol} is not a CP437 character`);
}
{
  const look = troddenLook(config);
  for (const key of look ? look.colorKeys : []) {
    assert.ok(rgbOf(key), `${key} has no colour`);
    const ratio = contrast(rgbOf(key), BACKGROUND);
    check(ratio >= CONTRAST_MIN, `${key} too dark on a dark terminal (contrast ${ratio.toFixed(1)} < ${CONTRAST_MIN})`);
    const fromRoad = deltaE(rgbOf(key), rgbOf('terrain_road'));
    check(fromRoad >= TRAIL_APART_MIN, `${key} looks like a road (${fromRoad.toFixed(1)} < ${TRAIL_APART_MIN})`);
  }
}

// Still water on a real world (E278): without weather the map is the same with no clock and at any clock, rivers,
// lakes and the sea included, and drawing never calls Math.random.
{
  const world = loadConfig(configPath);
  world.display.terrain.seed = 222;
  if (world.display.weather_effects) world.display.weather_effects.enabled = false;
  const runtime = { gridWidth: 150, gridHeight: 45 };
  const state = createInitialState(world, runtime);
  const palette = getColorConfig(world);
  const draw = (presentation) => buildGridBase(state, world, runtime, palette, '.', presentation);
  const random = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls += 1; return random(); };
  let still; let first; let later;
  try {
    still = draw();
    first = draw({ animationMs: 1000 });
    later = draw({ animationMs: 1600 });
  } finally {
    Math.random = random;
  }
  const same = (a, b) => a.every((row, y) => row.every((cell, x) => cell === b[y][x]));
  check(randomCalls === 0, `drawing the map called Math.random ${randomCalls} times`);
  check(same(still, first) && same(still, later), 'the map without weather changed with the presentation clock');
  const water = state.terrain.types.some((row) => row.some((type) => type === 'river' || type === 'lake' || type === 'sea'));
  check(water, 'the still-water world has no water to check');
}

// Weather particles on a real world: each weather touches only terrain cells (never roads), changes a cell only
// into its particle, draws the same frame for the same clock, nothing without a clock or with the option off, and
// never calls Math.random.
{
  const world = loadConfig(configPath);
  world.display.terrain.seed = 222;
  world.display.weather_effects.style = 'particles';
  const runtime = { gridWidth: 150, gridHeight: 45 };
  const state = createInitialState(world, runtime);
  const roads = state.roads && state.roads.types;
  const isRoad = (x, y) => Boolean(roads && roads[y] && roads[y][x]);
  // A road row through the middle, so the contract sees roads under every weather.
  if (roads) for (let x = 10; x < 60; x += 1) if (roads[20]) roads[20][x] = 'road';
  const palette = getColorConfig(world);
  const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
  const draw = (presentation) => buildGridBase(state, world, runtime, palette, '.', presentation);
  state.weather = { type: 'clear', ticksRemaining: 100 };
  const still = draw({ animationMs: 1000 });
  for (const [type, look] of weatherTypes) {
    state.weather = { type, ticksRemaining: 100 };
    const random = Math.random;
    let randomCalls = 0;
    Math.random = () => { randomCalls += 1; return random(); };
    let frame; let again; let unclocked; let disabled;
    try {
      frame = draw({ animationMs: 1000 });
      again = draw({ animationMs: 1000 });
      unclocked = draw({});
      world.display.weather_effects.enabled = false;
      disabled = draw({ animationMs: 1000 });
      world.display.weather_effects.enabled = true;
    } finally {
      Math.random = random;
    }
    const same = (a, b) => a.every((row, y) => row.every((cell, x) => cell === b[y][x]));
    check(randomCalls === 0, `${type}: drawing the weather called Math.random ${randomCalls} times`);
    check(same(frame, again), `${type}: the same presentation clock drew two different frames`);
    check(same(disabled, still) && same(unclocked, draw()), `${type}: weather drawn without a clock or with the option off`);
    let particles = 0;
    for (let y = 0; y < runtime.gridHeight; y += 1) {
      for (let x = 0; x < runtime.gridWidth; x += 1) {
        if (frame[y][x] === still[y][x]) continue;
        check(!isRoad(x, y), `${type}: weather changed the road at ${x},${y}`);
        if (strip(frame[y][x]) === look.glyph) particles += 1;
        else check(false, `${type}: weather turned ${strip(still[y][x])} into ${strip(frame[y][x])} at ${x},${y}`);
      }
    }
    check(particles > 0, `${type}: no particle on the map`);
  }
}

// Weather as atmosphere: the straw a drought gives the grass and the frost the cold gives it, in every season the
// weather can come, stay apart from the other terrain groups and from every gameplay glyph; snow on the trees is a
// cover like the belts' snowfield (forest and open land may both turn pale), apart from water, rock, the frost and
// every gameplay glyph; every gameplay glyph stays readable under the darkest cloud shadow (clouds
// change backgrounds only).
{
  const world = loadConfig(configPath);
  world.display.weather_effects.style = 'atmosphere';
  const groupOf = (name) => Object.keys(GROUPS).find((group) => GROUPS[group].includes(name));
  const exclude = (world.weather && world.weather.seasonal && world.weather.seasonal.exclude) || {};
  const scaled = (c, f) => c.map((v) => Math.min(255, Math.max(0, Math.round(v * f))));
  for (const type of Object.keys((world.display.weather_effects.atmosphere || {}).types || {})) {
    const atmosphere = resolveWeatherAtmosphere(world, { weather: { type, duration: 200, ticksRemaining: 100 } }, 1000);
    check(Boolean(atmosphere), `${type}: no atmosphere`);
    if (!atmosphere) continue;
    for (const key of GAMEPLAY) {
      const ratio = contrast(rgbOf(key), scaled(BACKGROUND, 1 - atmosphere.shadow));
      check(ratio >= CONTRAST_MIN, `${type}: ${key} too dark under a cloud shadow (contrast ${ratio.toFixed(1)})`);
    }
    for (const season of config.seasons.order) {
      if ((exclude[season] || []).includes(type)) continue;
      const terrain = seasonTerrain(season);
      const changed = {};
      if (atmosphere.parch > 0) changed['dried grass'] = [['land'], atmosphere.parchColor];
      if (atmosphere.frost > 0) changed['frosted grass'] = [['land'], atmosphere.frostColor];
      if (atmosphere.snowTrees > 0) changed['snowy trees'] = [['land', 'forest'], atmosphere.snowTreeColor];
      if (atmosphere.frost > 0 && atmosphere.snowTrees > 0) {
        const d = deltaE(atmosphere.frostColor, atmosphere.snowTreeColor);
        check(d >= GROUP_MIN, `${type}: frosted grass and snowy trees too close (${d.toFixed(1)} < ${GROUP_MIN})`);
      }
      for (const [label, [groups, value]] of Object.entries(changed)) {
        for (const [name, key] of Object.entries(terrain)) {
          if (groups.includes(groupOf(name))) continue;
          const d = deltaE(value, rgbOf(key));
          check(d >= GROUP_MIN, `${type} ${season}: ${label} too close to ${name} (${d.toFixed(1)} < ${GROUP_MIN})`);
        }
        for (const key of GAMEPLAY) {
          const d = deltaE(rgbOf(key), value);
          check(d >= GLYPH_MIN, `${type} ${season}: ${key} blends into ${label} (${d.toFixed(1)} < ${GLYPH_MIN})`);
        }
      }
    }
  }
}

// Weather as atmosphere on a real world, drawn by the full renderer: every glyph stays, buildings and roads keep their
// colours, the same clock draws the same frame, nothing changes without a clock or with the option off, each weather
// shows on the map, and no Math.random.
{
  const world = loadConfig(configPath);
  world.display.terrain.seed = 222;
  world.display.day_night.enabled = false;
  world.display.weather_effects.style = 'atmosphere';
  world.startup.tips.enabled = false;
  const runtime = buildRuntime({ ...world.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const nativeRandom = Math.random;
  let seed = 333;
  Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  let state;
  try { state = createInitialState(world, runtime); } finally { Math.random = nativeRandom; }
  state.villages = [{ id: 'v1', center: { x: 60, y: 20 }, foundedTick: 0, founders: [] }];
  for (let x = 54; x <= 66; x += 3) state.structures.push({ id: `test_house_${x}`, type: 'house', x, y: 18, symbol: world.symbols.house });
  const roads = state.roads && state.roads.types;
  if (roads) for (let x = 20; x < 100; x += 1) if (roads[22]) roads[22][x] = 'road';
  state.season = { name: 'spring', index: 0, tickInSeason: 0, duration: world.seasons.durationTicks };
  const strip = (frame) => frame.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = (frame) => frame.split('\n');
  // The cell text of map column x in a frame row (the map starts one column in, inside the frame border).
  const cellAt = (line, x) => {
    const cells = line.match(/(?:\x1b\[[0-9;]*m)*[^\x1b](?:\x1b\[0m)?/g) || [];
    return cells[x + 1] || '';
  };
  const fgOf = (cell) => (cell.match(/38;2;(\d+;\d+;\d+)/) || [])[1] || null;
  for (const type of Object.keys((world.display.weather_effects.atmosphere || {}).types || {})) {
    state.weather = { type, duration: 200, ticksRemaining: 50 };
    const random = Math.random;
    let randomCalls = 0;
    Math.random = () => { randomCalls += 1; return random(); };
    let frame; let again; let unclocked; let stillOff; let off;
    try {
      frame = renderFrame(state, world, runtime, { animationMs: 4000 });
      again = renderFrame(state, world, runtime, { animationMs: 4000 });
      unclocked = renderFrame(state, world, runtime, {});
      world.display.weather_effects.enabled = false;
      off = renderFrame(state, world, runtime, { animationMs: 4000 });
      stillOff = renderFrame(state, world, runtime, {});
      world.display.weather_effects.enabled = true;
    } finally {
      Math.random = random;
    }
    check(randomCalls === 0, `${type} atmosphere: drawing called Math.random ${randomCalls} times`);
    check(frame === again, `${type} atmosphere: the same clock drew two different frames`);
    check(unclocked === stillOff, `${type} atmosphere: drawn without a clock`);
    check(strip(frame) === strip(off), `${type} atmosphere: a glyph changed`);
    check(frame !== off, `${type} atmosphere: nothing shows on the map`);
    const rowsOn = lines(frame); const rowsOff = lines(off);
    const kept = [...state.structures.filter((s) => s.type === 'house').map((s) => [s.x, s.y]), [30, 22], [70, 22]];
    for (const [x, y] of kept) {
      const on = cellAt(rowsOn[y + 1] || '', x); const before = cellAt(rowsOff[y + 1] || '', x);
      check(fgOf(before) !== null, `${type} atmosphere: no coloured glyph found at ${x},${y}`);
      check(fgOf(on) === fgOf(before), `${type} atmosphere: the colour of the glyph at ${x},${y} changed`);
    }
  }
  // By night the clouds fade out: a storm draws the same night as no weather at all.
  world.display.day_night.enabled = true;
  const cycle = normalizeDayNight(world);
  const tick = state.tick;
  state.tick = midnightNear(cycle, tick);
  state.weather = { type: 'storm', duration: 200, ticksRemaining: 50 };
  const stormNight = renderFrame(state, world, runtime, { animationMs: 4000 });
  world.display.weather_effects.enabled = false;
  const plainNight = renderFrame(state, world, runtime, { animationMs: 4000 });
  world.display.weather_effects.enabled = true;
  state.tick = tick;
  check(stormNight.includes('48;2;'), 'storm night: no night drawn');
  check(stormNight === plainNight, 'storm night: clouds drawn at night');
}

// Day and night on a real world, drawn by the full renderer (buildings, dwarves, panels).
{
  const world = loadConfig(configPath);
  world.display.terrain.seed = 222;
  world.display.weather_effects.enabled = false;
  world.startup.tips.enabled = false;
  const settings = normalizeDayNight(world);
  check(Boolean(settings), 'day and night is off in the default config');
  const runtime = buildRuntime({ ...world.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  // The founding placement draws from Math.random: a fixed sequence keeps this world the same on every run.
  const nativeRandom = Math.random;
  let seed = 222;
  Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  let state;
  try { state = createInitialState(world, runtime); } finally { Math.random = nativeRandom; }
  const roads = state.roads && state.roads.types;
  const isRoad = (x, y) => Boolean(roads && roads[y] && roads[y][x]);
  // The map inset and its drop shadow (top right) dim what lies under them in daylight too: not judged here.
  const inset = world.display.mapInset || {};
  const underInset = (x, y) => inset.enabled !== false
    && x >= runtime.gridWidth - Number(inset.width || 0) - Number(inset.marginRight || 0) - 2
    && y <= Number(inset.marginTop || 0) + Number(inset.height || 0) + 1;
  // A small village: its centre, a row of houses and a road through it, so the contract sees lit and dark land.
  state.villages = [{ id: 'v1', center: { x: 60, y: 20 }, foundedTick: 0, founders: [] }];
  for (let x = 54; x <= 66; x += 3) state.structures.push({ id: `test_house_${x}`, type: 'house', x, y: 18, symbol: world.symbols.house });
  if (roads) for (let x = 20; x < 100; x += 1) if (roads[22]) roads[22][x] = 'road';
  // Far from any light: a growing field, a wild herd and the merchant, which darken with the night.
  const figures = new Map([['10,34', 'field'], ['13,34', 'herd'], ['16,34', 'merchant']]);
  state.structures.push({ id: 'test_field', type: 'field', x: 10, y: 34, symbol: world.symbols.field, crop: { stage: 'growing' } });
  state.wildlife = { ...(state.wildlife || {}), herds: [{ id: 'test_herd', x: 13, y: 34, remaining: 5, offsets: [{ dx: 0, dy: 0 }] }] };
  state.merchant = { ...(state.merchant || {}), phase: 'arriving', x: 16, y: 34 };
  // A dwarf the Story Director follows: its focus colour darkens with the night like every figure.
  {
    const focused = state.dwarves[0];
    Object.assign(focused, { x: 19, y: 34, job: null, homeId: null });
    figures.set('19,34', 'story-focused dwarf');
    state.story = { ...(state.story || {}), currentFocus: { eventId: 'test_focus', importance: 'major', actorIds: [String(focused.id)] } };
  }
  state.season = { name: 'summer', index: 1, tickInSeason: 0, duration: world.seasons.durationTicks };
  const length = settings.cycleTicks;
  const span = settings.sky ? settings.sky.yearTicks + length : length;
  const dayTick = [...Array(span).keys()].find((t) => darknessAt(settings, t) === 0);
  const nightTick = [...Array(span).keys()].find((t) => darknessAt(settings, t) === 1);
  check(dayTick !== undefined && nightTick !== undefined, 'a day has no full daylight or no full night');
  // The fixed day (the seasons' sky off) is longer than its night. With the seasons' sky the founding is by daylight,
  // each later turn of the season has its night, short at the start of summer, long at the start of winter and equal at
  // the two equinoxes, and every year is the same.
  check(settings.dayTicks > settings.nightTicks, 'the night lasts as long as the day or longer');
  check(Boolean(settings.sky), 'the nights do not follow the seasons in the default config');
  const fixed = normalizeDayNight({ ...world, display: { ...world.display, day_night: { ...world.display.day_night, seasonal: { ...world.display.day_night.seasonal, enabled: false } } } });
  check(fixed.sky === null && fixed.cycleTicks === fixed.dayTicks + fixed.nightTicks + 2 * fixed.transitionTicks
    && darknessAt(fixed, midnightNear(fixed, 5000)) === 1 && darknessAt(fixed, 0) === 0, 'the fixed day is lost with the seasons\' sky off');
  if (settings.sky) {
    const year = settings.sky.yearTicks;
    const darkOf = (midnight) => [...Array(length).keys()].filter((t) => darknessAt(settings, midnight - length / 2 + t) > 0).length;
    const [summer, autumn, winter, spring] = [1, 2, 3, 4].map((turn) => darkOf(year * 3 + turn * length));
    check(darknessAt(settings, 0) === 0 && darknessAt(settings, length / 2) === 0, 'a colony is founded in the dark');
    check(summer < spring && spring < winter && autumn === spring, `nights of ${summer}, ${autumn}, ${winter} and ${spring} ticks do not follow the seasons`);
    check(Math.abs(winter / length - 15.4 / 24) < 0.02 && Math.abs(summer / length - 8.6 / 24) < 0.02, `nights of ${summer} and ${winter} ticks are not those of 45 degrees`);
    for (let t = length; t < year + length; t += 7) check(darknessAt(settings, t) === darknessAt(settings, t + 3 * year), `the night of tick ${t} changes from year to year`);
  }
  const normal = { delayMs: Number(world.display.tickMs || 200), ticksPerFrame: 1 };
  const draw = (tick, options) => { state.tick = tick; return renderFrame(state, world, runtime, options); };
  const random = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls += 1; return random(); };
  let night; let again; let unclocked; let daylight; let off; let offDay; let warp;
  try {
    night = draw(nightTick, { animationMs: 1000, timeControls: normal });
    again = draw(nightTick, { animationMs: 1000, timeControls: normal });
    unclocked = draw(nightTick, { timeControls: normal });
    daylight = draw(dayTick, { animationMs: 1000, timeControls: normal });
    warp = draw(nightTick, { animationMs: 1000, timeControls: { delayMs: 1, ticksPerFrame: 1000 } });
    world.display.day_night.enabled = false;
    off = draw(nightTick, { animationMs: 1000, timeControls: normal });
    offDay = draw(dayTick, { animationMs: 1000, timeControls: normal });
    world.display.day_night.enabled = true;
  } finally {
    Math.random = random;
  }
  check(randomCalls === 0, `drawing day and night called Math.random ${randomCalls} times`);
  check(night === again, 'day and night: the same tick and clock drew two different frames');
  check(unclocked === off, 'day and night drawn without a presentation clock');
  check(daylight === offDay, 'day and night changed the map in full daylight');
  check(warp === off, 'day and night drawn at a speed where a whole day passes in under min_cycle_seconds');
  check(night !== off, 'the night never darkens the map');
  // Every configured speed level either keeps daylight or lasts long enough that no day flashes by.
  const tickMs = Number(world.display.tickMs || 200);
  for (const level of world.display.time_controls.levels || []) {
    const controls = { delayMs: Math.round(tickMs * Number(level.delay_multiplier || 1)), ticksPerFrame: Number(level.ticks_per_frame || 1) };
    state.tick = nightTick;
    const active = resolveDayNight(world, state, { animationMs: 1000, timeControls: controls });
    const cycleSeconds = (length * controls.delayMs) / (1000 * controls.ticksPerFrame);
    check(!active || cycleSeconds >= Math.max(1, settings.minCycleSeconds), `speed ${level.id}: a whole day lasts ${cycleSeconds.toFixed(2)} s with day and night on`);
  }
  // Dusk and dawn are soft: never more than 6% of the night in one tick.
  {
    let previous = settings.sky ? darknessAt(settings, 0) : darknessAt(settings, length - 1);
    for (let t = 0; t < span; t += 1) {
      const now = darknessAt(settings, t);
      check(Math.abs(now - previous) <= 0.06, `darkness jumps by ${Math.abs(now - previous).toFixed(3)} at tick ${t}`);
      previous = now;
    }
  }
  // Cell by cell: parse both frames into glyph, foreground and background.
  const parse = (line) => {
    const out = [];
    let fg = null; let bg = null; let last = 0; let m;
    const re = /\x1b\[([0-9;]*)m/g;
    const emit = (text) => { for (const ch of text) out.push({ ch, fg, bg }); };
    while ((m = re.exec(line))) {
      emit(line.slice(last, m.index));
      last = re.lastIndex;
      const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
      for (let i = 0; i < codes.length; i += 1) {
        const k = codes[i];
        if (k === 0) { fg = null; bg = null; } else if ((k === 38 || k === 48) && codes[i + 1] === 2) {
          const rgb = codes.slice(i + 2, i + 5); if (k === 38) fg = rgb; else bg = rgb; i += 4;
        } else if ((k === 38 || k === 48) && codes[i + 1] === 5) {
          const rgb = xterm256(codes[i + 2]); if (k === 38) fg = rgb; else bg = rgb; i += 2;
        } else if (ANSI16[k]) fg = ANSI16[k];
      }
    }
    emit(line.slice(last));
    return out;
  };
  const nightLines = night.split('\n');
  const offLines = off.split('\n');
  const top = offLines.findIndex((line) => line.replace(/\x1b\[[0-9;]*m/g, '').startsWith('╔')) + 1;
  const structures = new Set(state.structures.filter((s) => s.type !== 'field').map((s) => `${s.x},${s.y}`));
  let lit = 0; let dark = 0; let roadCells = 0; let dimmed = 0;
  for (let y = 0; y < runtime.gridHeight; y += 1) {
    const n = parse(nightLines[top + y]);
    const d = parse(offLines[top + y]);
    for (let x = 0; x < runtime.gridWidth; x += 1) {
      const a = n[1 + x]; const b = d[1 + x];
      if (!a || !b) continue;
      check(a.ch === b.ch, `day and night changed the glyph at ${x},${y}`);
      if (b.bg || !a.bg || a.ch === ' ' || underInset(x, y)) continue;
      const at = `${x},${y}`;
      const dayContrast = b.fg ? contrast(b.fg, BACKGROUND) : 0;
      if (figures.has(at) && a.fg && b.fg) {
        dimmed += 1;
        check(luminance(a.fg) < 0.5 * luminance(b.fg), `the ${figures.get(at)} at ${at} keeps its day colour at night`);
      }
      if (structures.has(at)) {
        check(String(a.fg) === String(b.fg), `the building at ${at} changed colour at night`);
        check(contrast(a.fg, a.bg) >= Math.min(CONTRAST_MIN, dayContrast), `the building at ${at} is unreadable at night (${contrast(a.fg, a.bg).toFixed(2)})`);
      } else if (isRoad(x, y)) {
        roadCells += 1;
        check(a.fg[0] > a.fg[1] && a.fg[1] > a.fg[2], `the road at ${at} does not glow gold at night (${a.fg})`);
        check(contrast(a.fg, a.bg) >= CONTRAST_MIN, `the road at ${at} is unreadable at night (${contrast(a.fg, a.bg).toFixed(2)})`);
      }
      const warmth = a.bg[0] - a.bg[2];
      // Lit: a warm glow behind the glyph; dark: no light at all (the night background is cooler than red).
      if (warmth > 15) {
        lit += 1;
        if (a.fg && !structures.has(at)) check(contrast(a.fg, a.bg) >= Math.min(1.5, dayContrast), `the lit cell at ${at} vanishes on its glow (${contrast(a.fg, a.bg).toFixed(2)})`);
      } else if (warmth < 0 && Math.abs(x - 60) > 30) {
        dark += 1;
        check(luminance(a.bg) <= luminance(BACKGROUND), `the dark land at ${at} is brighter than the day background`);
      }
    }
  }
  check(lit > 0, 'no lantern light around the village at night');
  check(dark > 0, 'no dark land far from the village at night');
  check(roadCells > 0, 'no road drawn at night');
  check(dimmed === figures.size, `only ${dimmed} of the ${figures.size} field, herd, merchant and story-focused dwarf cells drawn at night`);
  // The lanterns' flicker (E279): at other clocks the night keeps every glyph and every building's colour, the roads
  // stay gold and readable and the land far from light stays as it is, while the lit cells breathe; each cell keeps
  // between 1 - amplitude and all of its light (the window's light field too); with the flicker off two clocks draw
  // the same night; no Math.random.
  {
    const flicker = settings.flicker;
    check(Boolean(flicker), 'the lanterns do not flicker in the default config');
    const clocks = [1000, 1600, 2300, 3700, 5200];
    let frames;
    let flickerCalls = 0;
    const nativeRandom2 = Math.random;
    Math.random = () => { flickerCalls += 1; return nativeRandom2(); };
    try { frames = clocks.map((ms) => draw(nightTick, { animationMs: ms, timeControls: normal })); } finally { Math.random = nativeRandom2; }
    check(flickerCalls === 0, `the flicker called Math.random ${flickerCalls} times`);
    check(new Set(frames).size > 1, 'the lanterns never flicker between two clocks');
    let breathing = 0;
    const unlit = lightMap(state, settings, runtime.gridWidth, runtime.gridHeight);
    for (const frame of frames) {
      const lines = frame.split('\n');
      for (let y = 0; y < runtime.gridHeight; y += 1) {
        const n = parse(lines[top + y]);
        const d = parse(offLines[top + y]);
        const first = parse(nightLines[top + y]);
        for (let x = 0; x < runtime.gridWidth; x += 1) {
          const a = n[1 + x]; const b = d[1 + x]; const f = first[1 + x];
          if (!a || !b || !f) continue;
          check(a.ch === b.ch, `the flicker changed the glyph at ${x},${y}`);
          if (b.bg || !a.bg || a.ch === ' ' || underInset(x, y)) continue;
          const at = `${x},${y}`;
          if (structures.has(at)) check(String(a.fg) === String(b.fg), `the flicker changed the building at ${at}`);
          else if (isRoad(x, y)) {
            check(a.fg[0] > a.fg[1] && a.fg[1] > a.fg[2], `the road at ${at} is not gold while it flickers (${a.fg})`);
            check(contrast(a.fg, a.bg) >= CONTRAST_MIN, `the road at ${at} is unreadable while it flickers`);
          }
          if (unlit[y * runtime.gridWidth + x] === 0) check(String(a.bg) === String(f.bg), `the flicker lit the dark land at ${at}`);
          if (String(a.bg) !== String(f.bg)) breathing += 1;
        }
      }
    }
    check(breathing > 0, 'no lit cell breathes with the flicker');
    const width = runtime.gridWidth; const height = runtime.gridHeight;
    const still = lightMap(state, settings, width, height);
    const most = Math.max(flicker.amplitude, flicker.roadAmplitude);
    for (const ms of clocks) {
      const light = frameLight(state, { settings, darkness: 1, seconds: ms / 1000 }, width, height);
      let inside = true;
      for (let i = 0; i < light.length; i += 1) {
        if (light[i] > still[i] + 1e-6 || light[i] < still[i] * (1 - most) - 1e-6) inside = false;
      }
      check(inside, `the flickering light leaves its bounds at ${ms} ms`);
    }
    for (let t = 0; t < 40; t += 0.37) {
      const k = flickerAt(flicker, t, 61, 19, false);
      check(k <= 1 && k >= 1 - flicker.amplitude && k === flickerAt(flicker, t, 61, 19, false), `the flicker at ${t.toFixed(2)} s is out of bounds or unstable (${k})`);
    }
    world.display.day_night.flicker.enabled = false;
    const calmA = draw(nightTick, { animationMs: 1000, timeControls: normal });
    const calmB = draw(nightTick, { animationMs: 3700, timeControls: normal });
    world.display.day_night.flicker.enabled = true;
    check(calmA === calmB, 'the night changes with the clock with the flicker off');
    check(frameLight(state, { settings: normalizeDayNight({ ...world, display: { ...world.display, day_night: { ...world.display.day_night, flicker: { enabled: false } } } }), darkness: 1, seconds: 2 }, width, height) === lightMap(state, settings, width, height),
      'the window gets a flickering light with the flicker off');
  }
  // A foreground ending in 40-47 (38;2;80;138;43, the thinned forest) is not the background 43: it darkens.
  check(!hasBackgroundColor('\x1b[38;2;80;138;43m♣\x1b[0m') && hasBackgroundColor('\x1b[43m♣') && hasBackgroundColor('\x1b[38;2;1;2;3m\x1b[48;2;4;5;6m♣'),
    'a foreground colour was read as a background');
  {
    const cell = '\x1b[38;2;80;138;43m♣\x1b[0m';
    const out = applyDayNight([[cell]], [[cell]], { settings, darkness: 1 }, { state: { structures: [], villages: [] }, width: 1, height: 1, structures: new Set() });
    check(out[0][0] !== cell && hasBackgroundColor(out[0][0]), 'a land cell coloured 38;2;80;138;43 keeps its day colour at night');
  }

  // The panels (map dashboard and overlays): on the theme's panel colour by day, not darker than the map,
  // darkening towards `panel_background` at night; every text and status colour readable at both ends.
  if (settings.panelBackground) {
    const themed = getColorConfig(world);
    const rgb = (escape) => (/48;2;(\d+);(\d+);(\d+)m/.exec(String(escape)) || []).slice(1, 4).map(Number);
    const at = (darkness) => rgb(nightPanelColors(themed, { settings, darkness }).map.menu_background);
    const dayPanel = rgb(themed.map.menu_background);
    check(String(at(0)) === String(dayPanel), 'the panels change colour by day');
    check(String(at(1)) === String(settings.panelBackground), 'the panels do not take panel_background at night');
    check(luminance(dayPanel) >= luminance(BACKGROUND), `the panels are darker than the map by day (${dayPanel})`);
    const middle = luminance(at(0.5));
    check(middle <= luminance(dayPanel) && middle >= luminance(settings.panelBackground), 'the panel colour does not blend at dusk');
    check(nightPanelColors(themed, null) === themed, 'the panels changed without a night');
    check(daylight.includes(themed.map.menu_background), 'the daylight frame does not draw the dashboard on the panel colour');
    check(night.includes(`48;2;${settings.panelBackground.join(';')}m`), 'the night frame does not darken the dashboard');
    const palettes = [themed.map, { ...themed.map, ...(activeTheme.colorblind || {}) }];
    for (const background of [dayPanel, settings.panelBackground]) {
      for (const map of palettes) {
        for (const key of ['menu_text', 'menu_value', 'menu_heading', 'menu_selected', 'report_good', 'report_watch', 'report_bad', 'alert_warning', 'alert_critical']) {
          const fg = foregroundRgb(map[key]);
          check(fg && contrast(fg, background) >= 4.5, `panel ${key} unreadable on ${background} (${fg ? contrast(fg, background).toFixed(2) : 'no colour'})`);
        }
        const muted = foregroundRgb(map.menu_muted);
        check(muted && contrast(muted, background) >= 3, `panel labels unreadable on ${background}`);
      }
    }
    const bar = rgb(themed.map.menu_selected_background);
    check(contrast(foregroundRgb(themed.map.menu_selected), bar) >= 4.5, 'the selection bar text is unreadable');
  }
}

// Altitude belts (display.terrain.belts) on a highland world: conifers, alpine meadow and snow drawn from the
// relief, the snow line lower in winter than in summer, the terrain types untouched, the levels pure and cached,
// nothing with the belts off, and no Math.random.
{
  const world = loadConfig(configPath);
  world.display.terrain.seed = 34;
  if (world.display.weather_effects) world.display.weather_effects.enabled = false;
  // Ruins are drawn in the terrain layer too (an elven ruin may stand in a conifer forest): off here.
  if (world.display.ruins) world.display.ruins.enabled = false;
  const runtime = { gridWidth: 118, gridHeight: 38 };
  const state = createInitialState(world, runtime);
  const palette = getColorConfig(world);
  const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
  const at = (name) => {
    const order = world.seasons.order;
    const duration = 200;
    state.season = { ...(state.season || {}), name, index: order.indexOf(name), globalIndex: order.indexOf(name), tickInSeason: duration, duration };
  };
  const types = JSON.stringify(state.terrain.types);
  const random = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls += 1; return random(); };
  let summer; let winter; let off; let belts; let again;
  let summerLine = 0; let winterLine = 0;
  try {
    at('summer');
    belts = altitudeBelts(state.terrain, world);
    again = altitudeBelts(state.terrain, world);
    summerLine = snowlineNow(belts, state, world);
    summer = buildGridBase(state, world, runtime, palette, '.');
    at('winter');
    winterLine = snowlineNow(belts, state, world);
    winter = buildGridBase(state, world, runtime, palette, '.');
    world.display.terrain.belts.enabled = false;
    off = buildGridBase(state, world, runtime, palette, '.');
    check(altitudeBelts(state.terrain, world) === null, 'altitude belts drawn with the option off');
    world.display.terrain.belts.enabled = true;
  } finally {
    Math.random = random;
  }
  check(randomCalls === 0, `drawing the altitude belts called Math.random ${randomCalls} times`);
  check(JSON.stringify(state.terrain.types) === types, 'drawing the altitude belts changed the terrain types');
  check(belts && belts === again, 'the altitude belt levels are not cached per terrain');
  const fresh = altitudeBelts({ ...state.terrain }, world);
  check(fresh && fresh.level.every((value, index) => value === belts.level[index]), 'the altitude belt levels are not pure');
  check(winterLine < summerLine, `the winter snow line (${winterLine}) is not below the summer one (${summerLine})`);
  const counts = { conifer: 0, alpine: 0, snowSummer: 0, snowWinter: 0 };
  const dense = world.display.terrain.forestSymbols.dense;
  let glyphOnly = true;
  for (let y = 0; y < state.terrain.height; y += 1) {
    for (let x = 0; x < state.terrain.width; x += 1) {
      const type = state.terrain.types[y][x];
      const level = belts.level[y * belts.width + x];
      const look = beltLook(type, level, belts.settings, summerLine);
      if (look === 'conifer') { counts.conifer += 1; if (strip(summer[y][x]) !== dense) glyphOnly = false; }
      if (look === 'alpine') counts.alpine += 1;
      if (look === 'snow') counts.snowSummer += 1;
      if (beltLook(type, level, belts.settings, winterLine) === 'snow') counts.snowWinter += 1;
      // Off the belts the glyph is the old one; on them only conifers change glyph.
      if (look !== 'conifer' && strip(summer[y][x]) !== strip(off[y][x])) glyphOnly = false;
    }
  }
  check(glyphOnly, 'altitude belts changed a glyph other than the conifers\' (or conifers lack the dense-forest glyph)');
  check(counts.conifer > 0 && counts.alpine > 0 && counts.snowSummer > 0, `highland world without every belt (${JSON.stringify(counts)})`);
  check(counts.snowWinter > counts.snowSummer, `no more snow in winter than in summer (${JSON.stringify(counts)})`);
  check(summer.some((row, y) => row.some((cell, x) => cell !== winter[y][x])), 'the belts look the same in summer and winter');
  // Cold weather brings the snow line down (`snowDrop`, the atmosphere's): more snowfield, glyphs unchanged.
  const snowCode = palette.map && palette.map.terrain_snow;
  const snowCells = (grid) => grid.reduce((n, row) => n + row.filter((cell) => snowCode && String(cell).startsWith(snowCode)).length, 0);
  at('summer');
  const cold = buildGridBase(state, world, runtime, palette, '.', { snowDrop: 0.22 });
  check(snowCells(cold) > snowCells(summer), `cold weather brought no snow down (${snowCells(cold)} <= ${snowCells(summer)})`);
  check(cold.every((row, y) => row.every((cell, x) => strip(cell) === strip(summer[y][x]))), 'cold weather changed a glyph');
}

// The spring blossom (`display.colors.seasonal.cherry`) colours broadleaf forest only: a fir (the dense-forest glyph,
// drawn by dense forest and the montane conifers) is never pink, in spring or while spring gives way to summer, with
// either glyph set. Checked with the blossom on every forest cell, so firs stand inside blossoming patches.
{
  const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
  const runtime = { gridWidth: 118, gridHeight: 38 };
  const totals = { firs: 0, pinkFirs: 0, pinkBroadleaf: 0 };
  for (const setId of ['extended', 'classic']) {
    for (const seed of [34, 7, 101]) {
      const world = loadConfig(configPath);
      world.display.glyph_set = setId;
      applyGlyphSet(world);
      world.display.terrain.seed = seed;
      if (world.display.weather_effects) world.display.weather_effects.enabled = false;
      if (world.display.ruins) world.display.ruins.enabled = false;
      const cherry = world.display.colors.seasonal.cherry;
      check(cherry && cherry.enabled === true && cherry.season === 'spring', 'the spring blossom is not on in spring');
      cherry.ratio = 1;
      const state = createInitialState(world, runtime);
      const palette = getColorConfig(world);
      const pink = palette.map && palette.map.terrain_cherry;
      const fir = world.display.terrain.forestSymbols.dense;
      const order = world.seasons.order;
      for (const [name, tick] of [['spring', 100], ['spring', 200], ['summer', 60]]) {
        state.season = { ...(state.season || {}), name, index: order.indexOf(name), globalIndex: order.indexOf(name), tickInSeason: tick, duration: 200 };
        const grid = buildGridBase(state, world, runtime, palette, '.');
        for (const row of grid) {
          for (const cell of row) {
            const isPink = Boolean(pink) && String(cell).startsWith(pink);
            if (strip(cell) === fir) {
              totals.firs += 1;
              if (isPink) totals.pinkFirs += 1;
            } else if (isPink) {
              totals.pinkBroadleaf += 1;
            }
          }
        }
      }
    }
  }
  check(totals.firs > 0, 'no fir drawn on the blossom worlds');
  check(totals.pinkFirs === 0, `${totals.pinkFirs} firs drawn pink by the spring blossom`);
  check(totals.pinkBroadleaf > 0, 'the spring blossom coloured no broadleaf forest');
}

// The Underrealm view (`display.underrealm_view`): the rock drawn as a mass of stone without a glyph, lighter than the
// unlit cave floor so the cave reads as a hollow in it (E204), every glyph CP437, the delvers, raiders and lifts readable on the floor of
// every rock layer from darkness to full light, the fog hiding the floor beyond what is explored (delvers and raiders
// drawn only where it is known), the same clock drawing the same frame and a still frame without one, the animation
// changing colours only, nothing with the option or colours off, the state unchanged and no Math.random.
{
  const world = loadConfig(configPath);
  world.display.terrain.seed = 2800005;
  const view = resolveUnderrealmView(world);
  check(view !== null, 'the Underrealm view is off in the default config');
  for (const glyph of [view.floorGlyph, view.rubbleGlyph, view.water.dropGlyph, ...Object.values(view.features).flatMap((f) => [f.glyph, f.altGlyph])]) {
    check(CP437.has(glyph), `the Underrealm view uses ${glyph}, which is not a CP437 character`);
  }
  const figures = ['underrealm_delver', 'underrealm_hostile', 'underrealm_lift_up', 'underrealm_lift_down', 'underrealm_lift_locked', 'underrealm_lift_active'];
  for (const stratum of view.strata) {
    for (const level of [0, 0.5, 1]) {
      for (const glow of [null, ...Object.values(view.lights).filter(Boolean).map((light) => light.color)]) {
        const bg = floorBackground(view, stratum, level, glow);
        // The river is walkable: the figures stand in it too (E202).
        const river = waterBackground(view, 'stream', bg, level, glow);
        for (const key of figures) {
          const fg = rgbOf(key);
          if (!fg) continue;
          check(contrast(fg, bg) >= CONTRAST_MIN, `${key} unreadable on the ${stratum.name} floor at light ${level} (${contrast(fg, bg).toFixed(2)} < ${CONTRAST_MIN})`);
          check(contrast(fg, river) >= CONTRAST_MIN, `${key} unreadable in the ${stratum.name} river at light ${level} (${contrast(fg, river).toFixed(2)} < ${CONTRAST_MIN})`);
        }
      }
    }
  }
  check(resolveUnderrealmView({ ...world, display: { ...world.display, colors: { ...world.display.colors, enabled: false } } }) === null,
    'the Underrealm view draws with colours off');
  const runtime = buildRuntime({ ...world.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const state = createInitialState(world, runtime);
  const underrealm = state.underrealm;
  underrealm.maxUnlockedDepth = 10;
  for (const layer of underrealm.layers) layer.unlocked = true;
  const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
  const palette = getColorConfig(world);
  const random = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls += 1; return random(); };
  try {
    for (const depth of [2, 6, 10]) {
      underrealm.activeDepth = depth;
      const layer = underrealm.layers.find((entry) => entry.depth === depth);
      const terrain = layer.terrain;
      const shape = terrainShape(terrain);
      const base = buildGridBase(state, world, runtime, palette, '.');
      const draw = (animationMs, delvers = []) => {
        const grid = base.map((row) => row.slice());
        applyUnderrealmView(grid, base, { view, layer, depth, delvers, animationMs });
        return grid;
      };
      const still = draw(null);
      const first = draw(2500, [terrain.start]);
      const again = draw(2500, [terrain.start]);
      const later = draw(3700, [terrain.start]);
      const same = (a, b) => a.every((row, y) => row.every((cell, x) => cell === b[y][x]));
      check(same(first, again), `depth ${depth}: the same clock drew two different floors`);
      check(same(still, draw(null)), `depth ${depth}: two still floors differ`);
      check(later.some((row, y) => row.some((cell, x) => cell !== first[y][x])), `depth ${depth}: nothing moves on the floor`);
      const deep = view.deepBackground.join(';');
      const stratum = stratumAt(view, depth);
      const darkFloor = luminance(floorBackground(view, stratum, 0, null));
      const backgroundOf = (cell) => { const m = /48;2;(\d+);(\d+);(\d+)/.exec(String(cell)); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
      let edge = 0;
      for (let y = 0; y < shape.height; y += 1) {
        for (let x = 0; x < shape.width; x += 1) {
          const type = terrain.types[y][x];
          check(strip(later[y][x]) === strip(first[y][x]), `depth ${depth}: the animation changed the glyph at ${x},${y}`);
          if (type !== 'wall') continue;
          const glyph = strip(still[y][x]);
          check(glyph === ' ', `depth ${depth}: rock drawn with a glyph (${glyph}) at ${x},${y}`);
          const bg = backgroundOf(still[y][x]);
          check(bg !== null && luminance(bg) > darkFloor, `depth ${depth}: the rock at ${x},${y} is not lighter than the unlit cave floor`);
          if (shape.distance[y * shape.width + x] === 1) { edge += 1; check(!still[y][x].includes(`48;2;${deep}m`), `depth ${depth}: the cave's edge at ${x},${y} has no rock tone`); }
        }
      }
      check(edge > 0, `depth ${depth}: no rock edge drawn`);
      const waterType = depth <= 3 ? 'stream' : depth >= 9 ? 'spring' : 'pool';
      const waterCells = [];
      terrain.types.forEach((row, y) => row.forEach((type, x) => { if (type === waterType) waterCells.push({ x, y }); }));
      check(waterCells.length > 0, `depth ${depth}: no ${waterType} on the floor`);
      check(waterCells.some(({ x, y }) => strip(still[y][x]) === view.features[waterType].glyph), `depth ${depth}: the ${waterType} is not drawn`);
      // Fog: a third explored shows the floor near the lift and hides the rest.
      const saved = layer.economy;
      layer.economy = { explored: false, explorationProgress: 30, explorationTarget: 100 };
      const fogged = draw(null);
      let hidden = 0;
      for (let y = 0; y < shape.height; y += 1) {
        for (let x = 0; x < shape.width; x += 1) {
          const rank = shape.rank[y * shape.width + x];
          if (rank < 0) continue;
          if (isRevealedOpenCell(view, layer, x, y)) continue;
          let nearKnown = false;
          for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if (isRevealedOpenCell(view, layer, x + dx, y + dy) && (terrain.types[y + dy] || [])[x + dx] !== undefined && (terrain.types[y + dy][x + dx] !== 'wall')) nearKnown = true;
          if (nearKnown) continue;
          hidden += 1;
          check(strip(fogged[y][x]) === ' ', `depth ${depth}: unexplored floor drawn at ${x},${y}`);
        }
      }
      check(hidden > 0, `depth ${depth}: the fog hides nothing at a third explored`);
      check(isRevealedOpenCell(view, layer, terrain.start.x, terrain.start.y), `depth ${depth}: the lift is not in the explored floor`);
      // The full renderer: delvers drawn only on the explored floor, and the state unchanged but the render memory.
      underrealm.crew = underrealm.crew || {};
      underrealm.crew.membersByDepth = { [String(depth)]: state.dwarves.slice(0, 8).map((dwarf) => dwarf.id) };
      const before = JSON.stringify({ ...state, renderState: null });
      renderFrame(state, world, runtime, { animationMs: 1200 });
      check(JSON.stringify({ ...state, renderState: null }) === before, `depth ${depth}: drawing the floor changed the state`);
      const actors = (state.renderState && state.renderState.underrealmActors && state.renderState.underrealmActors[String(depth)]) || {};
      for (const [key, cell] of Object.entries(actors)) {
        if (cell && Number.isFinite(cell.x)) check(isRevealedOpenCell(view, layer, cell.x, cell.y), `depth ${depth}: ${key} walks the unexplored floor at ${cell.x},${cell.y}`);
      }
      layer.economy = saved;
      underrealm.crew.membersByDepth = {};
    }
    // With the option off the rock is drawn with its old wall glyph.
    underrealm.activeDepth = 2;
    const plain = loadConfig(configPath);
    plain.display.terrain.seed = 2800005;
    plain.display.underrealm_view.enabled = false;
    const frameOff = renderFrame(state, plain, runtime, {});
    const frameOn = renderFrame(state, world, runtime, {});
    const wallGlyph = String(world.underrealm.terrain.symbols.wall);
    check(strip(frameOff).includes(wallGlyph.repeat(4)) && !strip(frameOn).includes(wallGlyph.repeat(4)), 'the Underrealm view does not replace the wall glyph, or its option does not turn it off');
  } finally {
    Math.random = random;
  }
  check(randomCalls === 0, `drawing the Underrealm view called Math.random ${randomCalls} times`);
}

if (failures.length) {
  console.error(`Map clarity: FAIL\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(`Map clarity: PASS ${config.seasons.order.join(' ')} terrain_groups gameplay_glyphs contrast roads watchtower glyph_sets unique_glyphs ruin_glyphs ruin_colours trail_glyphs trail_colours still_water weather_glyphs weather_map weather_atmosphere day_night lantern_flicker altitude_belts spring_blossom underrealm_view cartography`);
