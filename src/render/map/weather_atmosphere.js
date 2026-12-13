'use strict';

// Weather as atmosphere (`display.weather_effects.style` "atmosphere", the default since E187): the weather the
// simulation reports in `state.weather` shows as clouds passing over the map and as what it does to the land, never
// as a tint of the whole map and never as a new glyph. Colour only:
//   - clouds: shadows in two layers drifting with the weather's wind, darkening the cell backgrounds only, so glyphs
//     keep their colours and only gain contrast: broad banks (`bank_scale`, a darker heart, drifting more slowly)
//     that shade a good part of the map, and small clouds between them (`cloud_scale`, domain-warped noise, a slow
//     field making some larger and some smaller); they fade out as the night falls (no cloud shadows by night);
//   - rain rings: each river and lake cell still showing its water lights up briefly at its own moment, a light
//     flash on its background towards the water's colour (the water's glyph colour never changes: the water
//     palette sits too close to the land's for a brighter glyph), fading out by night like the clouds;
//   - the land, drawn into the terrain layer before the gameplay glyphs and the night (so the night darkens it like
//     any land): in a drought whole patches of grass turning to straw, in the cold patches of frost on the grass and
//     of snow on the trees, spreading as the weather lasts and going again as it ends;
//   - in cold weather the altitude belts' snow line comes down the mountains as the cold lasts and goes back up as it
//     ends (`snowDrop`, read by grid.js), so the snowfields grow down the slopes in the snowfield's own colour.
// The weather's progress comes from the state (its ticks so far and left), its motion from the weather's running
// clock (frozen while the game is paused); without a clock nothing changes. Read-only, never `Math.random`.

const { foregroundRgb } = require('../colors');
const { weatherClockMs } = require('./weather_effects');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, value));
const rgb = (value, fallback) => (Array.isArray(value) && value.length === 3 ? value.map((v) => num(v, 0)) : fallback);
const scale = (c, f) => [c[0] * f, c[1] * f, c[2] * f];
const toCode = (c) => c.map((v) => Math.min(255, Math.max(0, Math.round(v)))).join(';');
const smooth = (t) => t * t * (3 - 2 * t);
const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');

// Grass that dries in a drought or frosts in the cold (marsh stays green, so it never meets the land it borders),
// and trees that take the snow.
const GRASS = new Set(['plain', 'fertile', 'pasture', 'food']);
const TREES = new Set(['forest', 'forest_dense']);

// Atmosphere of this frame, or null (particles style, option off, no clock, no weather look).
function resolveWeatherAtmosphere(config, state, animationMs, timeControls = null) {
  const settings = config && config.display && config.display.weather_effects;
  if (!settings || settings.enabled === false || settings.style !== 'atmosphere') return null;
  const clock = weatherClockMs(animationMs, timeControls);
  if (!Number.isFinite(clock)) return null;
  if (config.weather && config.weather.enabled === false) return null;
  const raw = settings.atmosphere || {};
  const type = state && state.weather && state.weather.type ? String(state.weather.type) : 'clear';
  const look = (raw.types || {})[type];
  if (!look) return null;
  const weather = state.weather || {};
  const ramp = Math.max(1, num(raw.ramp_ticks, 60));
  const elapsed = Math.max(0, num(weather.duration) - num(weather.ticksRemaining));
  const remaining = Math.max(0, num(weather.ticksRemaining));
  const wind = Array.isArray(look.wind) ? [num(look.wind[0]), num(look.wind[1])] : [0, 0];
  return {
    type,
    seconds: clock / 1000,
    // How far the weather's work on the land has come: it grows over `ramp_ticks` from the weather's start and
    // recedes over the last `ramp_ticks` before it ends, quantized to twentieths.
    progress: Math.round(clamp01(Math.min(elapsed, remaining) / ramp) * 20) / 20,
    background: rgb(raw.background, [36, 39, 58]),
    cloudScale: Math.max(2, num(raw.cloud_scale, 12)),
    bankScale: Math.max(2, num(raw.bank_scale, 40)),
    bankDrift: clamp01(num(raw.bank_drift, 0.6)),
    bankCover: clamp01(num(look.bank_cover, 0)),
    bankDepth: Math.max(1, num(raw.bank_depth, 1)),
    aspect: Math.max(0.5, num(raw.aspect, 2)),
    cover: clamp01(num(look.cover, 0)),
    shadow: clamp01(num(look.shadow, 0)),
    wind,
    ripple: clamp01(num(look.ripple, 0)),
    parch: clamp01(num(look.parch, 0)),
    frost: clamp01(num(look.frost, 0)),
    snowTrees: clamp01(num(look.snow_trees, 0)),
    parchColor: rgb(raw.parch_color, [196, 168, 98]),
    frostColor: rgb(raw.frost_color, [195, 215, 225]),
    snowTreeColor: rgb(raw.snow_tree_color, [240, 250, 230]),
    patchScale: Math.max(2, num(raw.patch_scale, 9)),
    snowDrop: Math.max(0, num(look.snow_drop, 0)),
  };
}

// How far the altitude belts' snow line comes down now (0 when the weather brings no snow).
function weatherSnowDrop(atmosphere) {
  return atmosphere && atmosphere.snowDrop > 0 ? Math.round(atmosphere.snowDrop * atmosphere.progress * 100) / 100 : 0;
}

// Integer hash of a lattice point to [0, 1).
function hash2(x, y, salt = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(salt + 11, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Smooth value noise in [0, 1].
function valueNoise(u, v, salt) {
  const x0 = Math.floor(u); const y0 = Math.floor(v);
  const fx = smooth(u - x0); const fy = smooth(v - y0);
  const a = hash2(x0, y0, salt); const b = hash2(x0 + 1, y0, salt);
  const c = hash2(x0, y0 + 1, salt); const d = hash2(x0 + 1, y0 + 1, salt);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

// Cloud shadow at a map cell, quantized to eighths: the darker of a broad bank (up to `bank_depth`, so a bank's heart
// is darker than a small cloud) and a small cloud (up to 1). `cloudCell` darkens by the weather's `shadow` times it.
function cloudShadow(atmosphere, x, y) {
  if (atmosphere.shadow <= 0) return 0;
  const amount = Math.max(atmosphere.bankDepth * bankShadow(atmosphere, x, y), smallCloudShadow(atmosphere, x, y));
  return Math.round(amount * 8) / 8;
}

// A broad cloud bank's shadow in [0, 1]: a low-frequency warped field at `bank_scale`, drifting at `bank_drift` of
// the wind, cut at `bank_cover`; the shadow deepens over a wide soft edge towards the bank's heart, and a finer
// octave rags its rim.
function bankShadow(atmosphere, x, y) {
  if (atmosphere.bankCover <= 0) return 0;
  const t = atmosphere.seconds * atmosphere.bankDrift;
  const s = atmosphere.bankScale;
  const u = (x - atmosphere.wind[0] * t) / s;
  const v = (y * atmosphere.aspect - atmosphere.wind[1] * t) / s;
  const wu = u + 0.7 * (valueNoise(0.6 * u + 9.1, 0.6 * v, 31) - 0.5);
  const wv = v + 0.7 * (valueNoise(0.6 * u, 0.6 * v + 4.7, 32) - 0.5);
  const n = 0.62 * valueNoise(wu, wv, 33) + 0.26 * valueNoise(2.1 * wu, 2.1 * wv, 34) + 0.12 * valueNoise(5.3 * wu, 5.3 * wv, 35);
  // The field lies between about 0.2 and 0.8: a cut rising over that span leaves about `bank_cover` of the sky.
  const cut = 0.8 - 0.6 * atmosphere.bankCover;
  return smooth(clamp01((n - cut) / 0.16));
}

// A small cloud's shadow in [0, 1]: three octaves on a warped domain drifting with the wind, cut at a cover that a
// slow field raises and lowers across the sky, so the clouds come in irregular sizes.
function smallCloudShadow(atmosphere, x, y) {
  if (atmosphere.cover <= 0) return 0;
  const t = atmosphere.seconds;
  const s = atmosphere.cloudScale;
  const u = (x - atmosphere.wind[0] * t) / s;
  const v = (y * atmosphere.aspect - atmosphere.wind[1] * t) / s;
  const wu = u + 0.9 * (valueNoise(0.5 * u, 0.5 * v, 3) - 0.5);
  const wv = v + 0.9 * (valueNoise(0.5 * u + 5.2, 0.5 * v + 1.3, 4) - 0.5);
  const n = 0.45 * valueNoise(0.45 * wu, 0.45 * wv, 1) + 0.35 * valueNoise(wu, wv, 2) + 0.2 * valueNoise(2.3 * wu, 2.3 * wv, 5);
  const cover = atmosphere.cover * (0.5 + valueNoise(0.2 * u, 0.2 * v, 6));
  return smooth(clamp01((n - (1 - cover) + 0.07) / 0.14));
}

// Whether a cell lies in the weather's patches: a still noise field, its lowest places first, taking up to `share`
// of the cells as the weather lasts (ragged at the edges). Frost on the grass and snow on the trees share one field,
// so frosted meadows and snowy woods come in the same places.
function inPatch(atmosphere, share, x, y) {
  if (share <= 0 || atmosphere.progress <= 0) return false;
  const s = atmosphere.patchScale;
  const zone = 0.65 * valueNoise(x / s, (y * atmosphere.aspect) / s, 21) + 0.35 * valueNoise((2.2 * x) / s, (2.2 * y * atmosphere.aspect) / s, 22);
  // The noise lies between about 0.15 and 0.85: a threshold rising over that span takes about `share` of the cells.
  return zone + 0.08 * (hash2(x, y, 23) - 0.5) < 0.15 + 0.7 * share * atmosphere.progress;
}

// Whether a grass cell has dried in the drought.
function parched(atmosphere, x, y) {
  return inPatch(atmosphere, atmosphere.parch, x, y);
}

// The land under the weather at map position (x, y), for a terrain cell of `terrain` type drawn as `cell` (one
// glyph with its foreground colour; roads and ruins are not passed): dried grass in a drought, frosted grass and
// snowy trees in the cold. The cell unchanged otherwise.
function groundCell(cell, terrain, atmosphere, x, y) {
  if (!atmosphere) return cell;
  let color = null;
  if (GRASS.has(terrain)) {
    if (parched(atmosphere, x, y)) color = atmosphere.parchColor;
    else if (inPatch(atmosphere, atmosphere.frost, x, y)) color = atmosphere.frostColor;
  } else if (TREES.has(terrain) && inPatch(atmosphere, atmosphere.snowTrees, x, y)) {
    color = atmosphere.snowTreeColor;
  }
  return color ? `\u001b[38;2;${toCode(color)}m${strip(cell)}\u001b[0m` : cell;
}

// A rain ring on one water cell at map position (x, y) (the glyph and its colour kept, reverse video left alone):
// about once every two seconds, at the cell's own moment, its background flashes towards the water's colour by up
// to `ripple` and fades back.
const ringCache = new Map();
function ringCell(cell, atmosphere, x, y) {
  if (!atmosphere || atmosphere.ripple <= 0) return cell;
  const phase = (atmosphere.seconds * 0.5 + hash2(x, y, 5)) % 1;
  if (phase >= 0.12) return cell;
  const flicker = Math.round(atmosphere.ripple * (1 - phase / 0.12) * 8) / 8;
  if (flicker <= 0) return cell;
  const text = String(cell);
  if (/\x1b\[(?:[0-9;]*;)?7(?:;[0-9;]*)?m/.test(text)) return cell;
  const key = `${flicker}|${text}`;
  const cached = ringCache.get(key);
  if (cached !== undefined) return cached;
  const fg = foregroundRgb(text, true);
  if (!fg) return cell;
  const match = /48;2;(\d+);(\d+);(\d+)/.exec(text);
  const bg = match ? match.slice(1, 4).map(Number) : atmosphere.background;
  const ring = bg.map((v, i) => v + (fg[i] - v) * flicker);
  const out = `\u001b[38;2;${toCode(fg)}m\u001b[48;2;${toCode(ring)}m${strip(text)}\u001b[0m`;
  if (ringCache.size > 8192) ringCache.clear();
  ringCache.set(key, out);
  return out;
}

// The cloud shadow on one cell's background (the theme background when it has none); glyph and colour kept,
// reverse-video cells (the lens cursor) left as they are.
const cellCache = new Map();
const MAX_SHADOW = 0.85;
function cloudCell(cell, atmosphere, shadow) {
  if (shadow <= 0) return cell;
  const text = String(cell);
  if (/\x1b\[(?:[0-9;]*;)?7(?:;[0-9;]*)?m/.test(text)) return cell;
  const key = `${shadow}|${atmosphere.shadow}|${text}`;
  const cached = cellCache.get(key);
  if (cached !== undefined) return cached;
  const match = /48;2;(\d+);(\d+);(\d+)/.exec(text);
  const bg = match ? match.slice(1, 4).map(Number) : atmosphere.background;
  const fg = foregroundRgb(text, true);
  const dark = Math.min(MAX_SHADOW, atmosphere.shadow * shadow);
  const out = `${fg ? `\u001b[38;2;${toCode(fg)}m` : ''}\u001b[48;2;${toCode(scale(bg, 1 - dark))}m${strip(text)}\u001b[0m`;
  if (cellCache.size > 60000) cellCache.clear();
  cellCache.set(key, out);
  return out;
}

// The atmosphere's clouds and rain rings at the night's `darkness` (0 by day): they fade out as the night falls, so
// the night keeps its own even backgrounds and lantern light.
function atNight(atmosphere, darkness) {
  const d = clamp01(num(darkness, 0));
  if (!atmosphere || d <= 0) return atmosphere;
  return {
    ...atmosphere,
    shadow: Math.round(atmosphere.shadow * (1 - d) * 50) / 50,
    ripple: Math.round(atmosphere.ripple * (1 - d) * 50) / 50,
  };
}

// One cell's cloud shadow at map position (x, y) (positions outside the map, the world drawn around a colony in the
// Seven Kingdoms local view, continue the same clouds).
function cloudAt(cell, atmosphere, x, y) {
  return atmosphere && atmosphere.shadow > 0 ? cloudCell(cell, atmosphere, cloudShadow(atmosphere, x, y)) : cell;
}

// Draw the rain rings on the water cells still showing their water (`context.water`, cell indexes y * width + x)
// and the clouds over the composed surface map, after the gameplay glyphs and the night (`darkness`). With
// `context.shade` (a Uint8Array of width * height, the desktop window's soft clouds, DESKTOP.md step 9) each cell's
// cloud darkness (0-255) goes there instead and the cells keep their colours.
function applyWeatherClouds(grid, atmosphere, context) {
  const look = atNight(atmosphere, context.darkness);
  if (!look) return grid;
  const { width, height } = context;
  if (look.ripple > 0 && context.water) {
    for (const index of context.water) {
      const x = index % width; const y = Math.floor(index / width);
      if (grid[y] && grid[y][x] !== undefined) grid[y][x] = ringCell(grid[y][x], look, x, y);
    }
  }
  if (look.shadow <= 0 || look.cover <= 0) return grid;
  if (context.shade) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const shadow = cloudShadow(look, x, y);
        if (shadow > 0) context.shade[y * width + x] = Math.round(255 * Math.min(MAX_SHADOW, look.shadow * shadow));
      }
    }
    return grid;
  }
  for (let y = 0; y < height; y += 1) {
    const row = grid[y];
    if (!row) continue;
    for (let x = 0; x < width; x += 1) {
      if (row[x] !== undefined) row[x] = cloudAt(row[x], look, x, y);
    }
  }
  return grid;
}

module.exports = {
  resolveWeatherAtmosphere, weatherSnowDrop, groundCell, ringCell, applyWeatherClouds, cloudAt, atNight, cloudShadow, parched, inPatch, GRASS, TREES,
};
