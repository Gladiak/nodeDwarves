'use strict';

// Day and night on the map (`display.day_night`, an Options choice): the whole surface map darkens at night
// and lantern light pools around the settlements. Village centres, houses and workshops glow warm gold,
// roads become gold threads through the dark, dwarves away from the light fade to dim dots and the land
// far from any light turns a dark grey (STRATEGY.md E101). Buildings keep their colours, so the hubs read
// at a glance; everything else drawn on the map (fields, wild herds, livestock, the merchant, camps and
// caravans, raiding beasts) darkens with the land or fades like the dwarves. The hour comes from the simulation tick (a pure function of `state.tick`: pausing stops the
// sky): a long day, a shorter night and a slow, soft dusk and dawn between them; with `seasonal` on (REALISM.md 3.3)
// one night falls at each turn of the season, as long as the real one is there, short at the start of summer and
// long at the start of winter. The renderer only reads the state. It is drawn only in a live game (a presentation clock is given), never in exports, the menu atlas
// or below ground, and the map stays in daylight when a whole day would pass in under `min_cycle_seconds`
// of wall time (no flashing at the high speeds). The lanterns flicker (`flicker`, E279): on the presentation clock
// each pool of light breathes a little, slowly and softly, the roads' lights on their own, colour only.

const { foregroundRgb, hasBackgroundColor } = require('../colors');

// Clamp a number to [min, max], falling back when it is not finite.
function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

// An [r, g, b] colour from config, or the fallback.
function rgbSetting(value, fallback) {
  return Array.isArray(value) && value.length === 3 && value.every((v) => Number.isFinite(Number(v)))
    ? value.map((v) => Math.round(clampNumber(v, 0, 255, 0)))
    : fallback.slice();
}

// A light source setting ({ radius, strength }), or null when it gives no light.
function lightSetting(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const radius = clampNumber(raw.radius, 0, 40, 0);
  const strength = clampNumber(raw.strength, 0, 1, 0);
  return radius > 0 && strength > 0 ? { radius, strength } : null;
}

// The lanterns' flicker (`flicker`): how much light a pool loses at most (`amplitude`, the roads' `road_amplitude`),
// how fast it breathes (`hz`, `road_hz`, cycles a second) and the size of a pool that breathes as one (`scale_x`
// columns, `scale_y` rows); null when off.
function flickerSetting(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled === false) return null;
  const amplitude = clampNumber(raw.amplitude, 0, 1, 0.16);
  const roadAmplitude = clampNumber(raw.road_amplitude, 0, 1, 0.18);
  if (amplitude <= 0 && roadAmplitude <= 0) return null;
  return {
    amplitude,
    hz: clampNumber(raw.hz, 0.01, 20, 1.4),
    roadAmplitude,
    roadHz: clampNumber(raw.road_hz, 0.01, 20, 1.6),
    scaleX: clampNumber(raw.scale_x, 0.5, 100, 5),
    scaleY: clampNumber(raw.scale_y, 0.5, 100, 2.5),
  };
}

// Day and night settings with the active colour theme's own (`display.themes.<id>.day_night`: backgrounds and
// light colours drawn from the theme's palette, so dusk and night stay shades of the same colours) on top.
function themedDayNight(config) {
  const display = (config && config.display) || {};
  const raw = display.day_night;
  if (!raw || typeof raw !== 'object') return null;
  const theme = (display.themes || {})[display.theme];
  const own = theme && theme.day_night && typeof theme.day_night === 'object' ? theme.day_night : {};
  return { ...raw, ...own, enabled: raw.enabled };
}

// The sky that follows the seasons (`seasonal`): the length of a season and of the year in ticks, where in the year
// spring starts, and the latitude its nights are read at; null when off or when the year has no spring.
function seasonalSky(raw, seasons) {
  if (!raw || raw.enabled !== true || !seasons || seasons.enabled === false) return null;
  const spring = Array.isArray(seasons.order) ? seasons.order.indexOf('spring') : -1;
  const seasonTicks = Math.floor(Number(seasons.durationTicks));
  if (spring < 0 || !(seasonTicks > 0)) return null;
  return { seasonTicks, yearTicks: seasonTicks * seasons.order.length, springTick: spring * seasonTicks,
    latitude: clampNumber(raw.latitude, 0, 60, 45) };
}

// Normalized day and night settings, or null when the option is off.
function normalizeDayNight(config) {
  const raw = themedDayNight(config);
  if (!raw || raw.enabled === false) return null;
  const lights = {};
  for (const [type, value] of Object.entries(raw.lights || {})) {
    const light = lightSetting(value);
    if (light) lights[type] = light;
  }
  const dayTicks = Math.round(clampNumber(raw.day_ticks, 1, 100000, 150));
  const nightTicks = Math.round(clampNumber(raw.night_ticks, 0, 100000, 50));
  const transitionTicks = Math.round(clampNumber(raw.transition_ticks, 1, 100000, 40));
  const sky = seasonalSky(raw.seasonal, config.seasons);
  return {
    dayTicks,
    nightTicks,
    transitionTicks,
    sky,
    cycleTicks: sky ? sky.seasonTicks : dayTicks + nightTicks + 2 * transitionTicks,
    minCycleSeconds: clampNumber(raw.min_cycle_seconds, 0, 3600, 3),
    baseBackground: rgbSetting(raw.base_background, [24, 24, 27]),
    nightBackground: rgbSetting(raw.night_background, [7, 7, 10]),
    glowBackground: rgbSetting(raw.glow_background, [78, 50, 16]),
    glowStrength: clampNumber(raw.glow_strength, 0, 1, 0.85),
    lightColor: rgbSetting(raw.light_color, [255, 200, 118]),
    roadColor: rgbSetting(raw.road_color, [236, 182, 96]),
    sparkColor: rgbSetting(raw.spark_color, [255, 228, 160]),
    duskColor: rgbSetting(raw.dusk_color, [255, 150, 90]),
    duskTint: clampNumber(raw.dusk_tint, 0, 1, 0.22),
    unlitBrightness: clampNumber(raw.unlit_brightness, 0, 1, 0.3),
    unlitGrey: clampNumber(raw.unlit_grey, 0, 1, 0.75),
    roadBrightness: clampNumber(raw.road_brightness, 0, 1, 0.7),
    dwarfBrightness: clampNumber(raw.dwarf_brightness, 0, 1, 0.34),
    sparkShare: clampNumber(raw.spark_share, 0, 1, 0.1),
    groundKeep: clampNumber(raw.ground_keep, 0, 1, 0),
    panelBackground: Array.isArray(raw.panel_background) ? rgbSetting(raw.panel_background, [30, 32, 48]) : null,
    flicker: flickerSetting(raw.flicker),
    villageLight: lightSetting(raw.village_light),
    roadLight: lightSetting(raw.road_light),
    lights,
  };
}

// Soft 0..1 ramp (smootherstep: flat at both ends), so dusk and dawn ease in and out.
function smoothRamp(t) {
  const u = Math.min(1, Math.max(0, t));
  return u * u * u * (u * (6 * u - 15) + 10);
}

// Half the ticks from sunset to sunrise of the night at a turn of the season: the share of dark hours that date has at
// the sky's latitude (the sun's declination through the year, the sunrise equation).
function halfNight(sky, midnight) {
  const rad = Math.PI / 180;
  const declination = 23.44 * rad * Math.sin((2 * Math.PI * ((midnight - sky.springTick) % sky.yearTicks)) / sky.yearTicks);
  const sunset = Math.acos(Math.min(1, Math.max(-1, -Math.tan(sky.latitude * rad) * Math.tan(declination))));
  return (sky.seasonTicks / 2) * (1 - sunset / Math.PI);
}

// Darkness when the nights follow the seasons: midnight at each turn of the season, the dusk and the dawn inside the
// night. A colony is founded by daylight, so the turn at tick 0 has no night.
function seasonalDarkness(settings, tick) {
  const { sky } = settings;
  const now = Math.max(0, Math.floor(Number(tick) || 0));
  const midnight = Math.round(now / sky.seasonTicks) * sky.seasonTicks;
  if (midnight === 0) return 0;
  const half = halfNight(sky, midnight);
  return smoothRamp((half - Math.abs(now - midnight)) / Math.max(1, Math.min(settings.transitionTicks, half * 0.9)));
}

// The middle of the night nearest to a tick, and the middle of the day the tick lies in.
function midnightNear(settings, tick) {
  const now = Math.max(0, Math.floor(Number(tick) || 0));
  if (settings.sky) return Math.max(1, Math.round(now / settings.sky.seasonTicks)) * settings.sky.seasonTicks;
  return now - (now % settings.cycleTicks) + settings.dayTicks + settings.transitionTicks + Math.floor(settings.nightTicks / 2);
}
function middayOf(settings, tick) {
  const now = Math.max(0, Math.floor(Number(tick) || 0));
  return now - (now % settings.cycleTicks) + Math.floor((settings.sky ? settings.cycleTicks : settings.dayTicks) / 2);
}

// Darkness of the sky at a tick, 0 (day) to 1 (night). Each cycle is a full day (`day_ticks`), the dusk
// (`transition_ticks`), the full night (`night_ticks`) and the dawn (`transition_ticks`); tick 0 is the
// start of a day.
function darknessAt(settings, tick) {
  if (settings.sky) return seasonalDarkness(settings, tick);
  const length = settings.cycleTicks;
  const phase = ((Math.floor(Number(tick) || 0) % length) + length) % length;
  const duskStart = settings.dayTicks;
  const nightStart = duskStart + settings.transitionTicks;
  const dawnStart = nightStart + settings.nightTicks;
  if (phase < duskStart) return 0;
  if (phase < nightStart) return smoothRamp((phase - duskStart) / settings.transitionTicks);
  if (phase < dawnStart) return 1;
  return smoothRamp((length - phase) / settings.transitionTicks);
}

// Simulation ticks per wall-clock second at the current speed (time controls snapshot), or null.
function ticksPerSecond(timeControls) {
  if (!timeControls) return null;
  const delayMs = Number(timeControls.delayMs);
  const perFrame = Math.max(1, Number(timeControls.ticksPerFrame) || 1);
  return delayMs > 0 ? (1000 * perFrame) / delayMs : null;
}

// Day and night for this frame, or null when the map is drawn in daylight.
function resolveDayNight(config, state, options = {}) {
  const settings = normalizeDayNight(config);
  if (!settings || !Number.isFinite(options.animationMs)) return null;
  const rate = ticksPerSecond(options.timeControls);
  if (rate && settings.cycleTicks / rate < settings.minCycleSeconds) return null;
  const darkness = darknessAt(settings, state && state.tick);
  return darkness > 0 ? { settings, darkness, seconds: options.animationMs / 1000 } : null;
}

// Deterministic hash in [0, 1) of a cell, for the scattered window lights.
function cellHash(x, y) {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Light of every map cell in [0, 1] from the village centres, the lit buildings and the roads. Light adds
// up like real light (1 - product of the darkness each source leaves), so a dense quarter glows brighter
// than a lone house. Cells are about twice as tall as wide, so rows count double and halos read round.
// Cached by the sources it depends on (pure: the same sources always give the same map).
const lightCache = { key: null, map: null };
function lightMap(state, settings, width, height) {
  const roads = state.roads && state.roads.types && state.roads.width === width && state.roads.height === height
    ? state.roads.types
    : null;
  const sources = [];
  for (const village of state.villages || []) {
    const center = village && village.center;
    if (center && settings.villageLight) sources.push([center.x, center.y, settings.villageLight]);
  }
  for (const structure of state.structures || []) {
    const light = settings.lights[structure.type];
    if (light) sources.push([structure.x, structure.y, light]);
  }
  if (roads && settings.roadLight) {
    for (let y = 0; y < height; y += 1) {
      const row = roads[y];
      if (!row) continue;
      for (let x = 0; x < width; x += 1) if (row[x]) sources.push([x, y, settings.roadLight]);
    }
  }
  const key = `${width}x${height}|${sources.map(([x, y, l]) => `${x},${y},${l.radius},${l.strength}`).join(';')}`;
  if (lightCache.key === key) return lightCache.map;
  const keep = new Float32Array(width * height).fill(1);
  for (const [sx, sy, { radius, strength }] of sources) {
    const reachX = Math.ceil(radius);
    const reachY = Math.ceil(radius / 2);
    for (let dy = -reachY; dy <= reachY; dy += 1) {
      const y = sy + dy;
      if (y < 0 || y >= height) continue;
      for (let dx = -reachX; dx <= reachX; dx += 1) {
        const x = sx + dx;
        if (x < 0 || x >= width) continue;
        const d = Math.hypot(dx, 2 * dy) / radius;
        if (d >= 1) continue;
        keep[y * width + x] *= 1 - strength * (1 - d * d) ** 2;
      }
    }
  }
  const map = new Float32Array(width * height);
  for (let index = 0; index < map.length; index += 1) map[index] = Math.min(1, 1.25 * (1 - keep[index]));
  lightCache.key = key;
  lightCache.map = map;
  return map;
}

// Deterministic hash in [0, 1) of a lattice point in space and time (`salt` keeps the layers apart).
function latticeHash(x, y, t, salt) {
  let h = Math.imul(x + 7 * salt, 374761393) ^ Math.imul(y + 13, 668265263) ^ Math.imul(t + 101, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const easeCell = (u) => u * u * (3 - 2 * u);
// Value noise in [0, 1], smooth in space and time.
function valueNoise(x, y, t, salt) {
  const ix = Math.floor(x); const iy = Math.floor(y); const it = Math.floor(t);
  const fx = easeCell(x - ix); const fy = easeCell(y - iy); const ft = easeCell(t - it);
  const lerp = (a, b, u) => a + (b - a) * u;
  const plane = (c) => lerp(lerp(latticeHash(ix, iy, c, salt), latticeHash(ix + 1, iy, c, salt), fx),
    lerp(latticeHash(ix, iy + 1, c, salt), latticeHash(ix + 1, iy + 1, c, salt), fx), fy);
  return lerp(plane(it), plane(it + 1), ft);
}

// The share of its light a cell keeps at `seconds` (1 still, down to 1 - amplitude): two octaves of value noise,
// pools of lantern light breathing as one; a road's lights breathe on their own (`road`).
function flickerAt(flicker, seconds, x, y, road) {
  const amplitude = road ? flicker.roadAmplitude : flicker.amplitude;
  if (amplitude <= 0) return 1;
  const hz = road ? flicker.roadHz : flicker.hz;
  const n = 0.65 * valueNoise(x / flicker.scaleX, y / flicker.scaleY, seconds * hz, road ? 3 : 1)
    + 0.35 * valueNoise(x / (flicker.scaleX * 0.6), y / (flicker.scaleY * 0.6), seconds * hz * 2, road ? 4 : 2);
  return 1 - amplitude * Math.min(1, Math.max(0, (n - 0.2) / 0.6));
}

// The light of this frame: the light map with the lanterns' flicker (`night.seconds`, the presentation clock), or
// the light map itself when the flicker is off. Pure on the light map, the roads and the clock.
function frameLight(state, night, width, height) {
  const light = lightMap(state, night.settings, width, height);
  const flicker = night.settings.flicker;
  if (!flicker || !Number.isFinite(night.seconds)) return light;
  const roads = state.roads && state.roads.types && state.roads.width === width && state.roads.height === height
    ? state.roads.types : null;
  const out = new Float32Array(light.length);
  for (let y = 0; y < height; y += 1) {
    const roadRow = roads && roads[y];
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const value = light[index];
      out[index] = value > 0 ? value * flickerAt(flicker, night.seconds, x, y, Boolean(roadRow && roadRow[x])) : 0;
    }
  }
  return out;
}

const mix = (a, b, t) => {
  const u = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
};
const scale = (c, f) => [c[0] * f, c[1] * f, c[2] * f];
const toCode = (c) => c.map((v) => Math.min(255, Math.max(0, Math.round(v)))).join(';');
const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');

// Night colour of a cell's glyph by kind: `land` (terrain, resources, fields and weather far from light turn
// dark grey, warm gold near it, with a few window lights), `road` (gold threads), `figure` (dwarves, herds,
// livestock, the merchant, camps and beasts: dim in the dark, warm near lanterns), `particle` (rain and snow
// caught by the light) or `keep` (buildings: unchanged).
function nightForeground(rgb, kind, settings, darkness, light, spark) {
  if (kind === 'keep') return rgb;
  let night;
  if (kind === 'road') {
    night = mix(scale(settings.roadColor, settings.roadBrightness), settings.sparkColor, light);
  } else if (kind === 'figure') {
    const unlit = scale(rgb, settings.dwarfBrightness);
    const lit = scale(mix(rgb, settings.lightColor, 0.3), 0.55 + 0.3 * light);
    night = mix(unlit, lit, light ** 0.7);
  } else if (kind === 'particle') {
    night = mix(scale(rgb, 0.45), settings.sparkColor, light * 1.4);
  } else {
    const grey = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
    const unlit = scale(mix(rgb, [grey, grey, grey * 1.08], settings.unlitGrey), settings.unlitBrightness);
    const warm = scale(mix(mix(rgb, settings.lightColor, 0.55), settings.sparkColor, 0.15), 0.55 + 0.55 * light);
    night = spark ? settings.sparkColor : mix(unlit, warm, light ** 0.8);
    const dusk = Math.sin(Math.PI * Math.min(1, darkness / 0.7)) * settings.duskTint;
    return mix(mix(rgb, settings.duskColor, dusk), night, darkness);
  }
  return mix(rgb, night, darkness);
}

// The night version of one map cell. Cells that already carry a background stay as they are (overlays), except
// the ground's own (the cartography's water, marsh and beach, display.cartography, on the land or kept
// under what stands on it: `ground`): it darkens with the map's background, keeping `ground_keep` of its difference
// from it so the water still reads at night.
const cellCache = new Map();
const BACKGROUND_CODE = /48;2;(\d+);(\d+);(\d+)m/;
// `glowLight` lights the background apart from the glyph (0 when the desktop window draws the lanterns' glow itself,
// DESKTOP.md step 9); without it the cell's own light.
function nightCell(cell, kind, settings, darkness, light, spark, ground = false, glowLight = light) {
  const text = String(cell);
  const own = hasBackgroundColor(text) ? BACKGROUND_CODE.exec(text) : null;
  if (hasBackgroundColor(text) && ((kind !== 'land' && !ground) || !own)) return cell;
  const d = Math.round(darkness * 64) / 64;
  const l = Math.round(light * 24) / 24;
  const g = Math.round(glowLight * 24) / 24;
  const key = `${kind}|${d}|${l}|${g}|${spark ? 1 : 0}|${ground ? 1 : 0}|${text}`;
  const cached = cellCache.get(key);
  if (cached !== undefined) return cached;
  const glyph = strip(text);
  const rgb = foregroundRgb(text, true);
  let background = mix(settings.baseBackground,
    mix(settings.nightBackground, settings.glowBackground, g ** 1.6 * settings.glowStrength), d);
  if (own) {
    const keep = 1 - d * (1 - settings.groundKeep);
    background = background.map((value, k) => value + (Number(own[k + 1]) - settings.baseBackground[k]) * keep);
  }
  const foreground = rgb ? nightForeground(rgb, kind, settings, d, l, spark) : null;
  const out = `${foreground ? `\u001b[38;2;${toCode(foreground)}m` : ''}\u001b[48;2;${toCode(background)}m${glyph}\u001b[0m`;
  if (cellCache.size > 50000) cellCache.clear();
  cellCache.set(key, out);
  return out;
}

// Darken the composed surface map for the night. `base` is the terrain layer as drawn before any gameplay
// glyph (to tell land from what stands on it), `structures` the "x,y" keys of the building cells (kept in
// their colours; fields among them darken with the land), `keep` other cells kept the same way (the
// Underrealm gate) and `particle` the weather particle cell (or null). Every other glyph drawn over the
// terrain (dwarves, herds, livestock, merchant, camps, caravans, beasts) fades as a figure. With `glow` false the
// backgrounds stay unlit (the desktop window draws the lanterns' glow as a smooth light map, DESKTOP.md step 9).
function applyDayNight(grid, base, night, context) {
  if (!night) return grid;
  const { state, width, height, structures, particle } = context;
  const keep = context.keep || new Set();
  const { settings, darkness } = night;
  const still = lightMap(state, settings, width, height);
  const light = frameLight(state, night, width, height);
  const roads = state.roads && state.roads.types && state.roads.width === width ? state.roads.types : null;
  const nodes = new Set((state.nodes || []).map((node) => `${node.x},${node.y}`));
  const fields = new Set();
  for (const structure of state.structures || []) {
    if (structure && structure.type === 'field') fields.add(`${structure.x},${structure.y}`);
  }
  for (let y = 0; y < height; y += 1) {
    const row = grid[y];
    if (!row) continue;
    for (let x = 0; x < width; x += 1) {
      const cell = row[x];
      if (cell === undefined) continue;
      const at = `${x},${y}`;
      let kind = 'figure';
      if (fields.has(at)) kind = 'land';
      else if (structures.has(at) || keep.has(at)) kind = 'keep';
      else if (base[y] && cell === base[y][x]) {
        if (particle && cell === particle) kind = 'particle';
        else kind = roads && roads[y] && roads[y][x] ? 'road' : 'land';
      } else if (nodes.has(at)) kind = 'land';
      const lit = light[y * width + x];
      // The window lights stay lit while their lantern breathes (from the still light map).
      const steady = still[y * width + x];
      const spark = kind === 'land' && steady > 0.3 && cellHash(x, y) < settings.sparkShare * steady;
      // A glyph standing on a ground with its own background (the cartography's, kept under it) darkens it like the land.
      const ground = kind !== 'land' && base[y] !== undefined && hasBackgroundColor(String(base[y][x])) && hasBackgroundColor(String(cell));
      row[x] = nightCell(cell, kind, settings, darkness, lit, spark, ground, context.glow === false ? 0 : lit);
    }
  }
  return grid;
}

// The night version of a terrain cell far from any light (the world drawn around a colony's own map in the
// Seven Kingdoms local view), so the surroundings darken with the colony at the same hour: `land`, or
// `particle` for a weather particle.
function nightTerrainCell(cell, night, kind = 'land') {
  return night ? nightCell(cell, kind, night.settings, night.darkness, 0, false) : cell;
}

// Panel colours of this hour: every in-game panel (map dashboard, Colony Report, legend, ...) sits on the
// theme's panel colour (menu_background) by day and darkens with the map towards `panel_background` at night,
// so a panel never glares over the night map. Colours untouched by day, underground or without the setting.
function nightPanelColors(colors, night) {
  const target = night && night.settings.panelBackground;
  const map = colors && colors.map;
  if (!target || !map || colors.enabled === false) return colors;
  const match = /48;2;(\d+);(\d+);(\d+)m/.exec(String(map.menu_background || ''));
  if (!match) return colors;
  const day = match.slice(1, 4).map(Number);
  const t = Math.round(Math.min(1, Math.max(0, night.darkness)) * 64) / 64;
  const rgb = day.map((value, index) => Math.round(value + (target[index] - value) * t));
  return { ...colors, map: { ...map, menu_background: `\u001b[48;2;${rgb.join(';')}m` } };
}

module.exports = {
  resolveDayNight, applyDayNight, normalizeDayNight, darknessAt, midnightNear, middayOf, lightMap, frameLight, flickerAt, nightPanelColors,
  nightTerrainCell,
};
