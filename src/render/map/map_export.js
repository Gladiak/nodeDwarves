'use strict';

// The map export's shared pieces, used by the CLI (`scripts/tools/export_map.js`) and the menu's map studio
// (`src/runtime/map_studio.js`), so a studio preview draws exactly the world the export will draw: the export's
// config (map only, its palette, the size in cells and the world seed), the frame's language, the output size in
// pixels from a resolution or a paper size, the cells that fill it, and the ticks of the seasons. Pure.

// Paper sizes in millimetres (portrait), for --paper.
const PAPER_MM = {
  a0: [841, 1189],
  a1: [594, 841],
  a2: [420, 594],
  a3: [297, 420],
  a4: [210, 297],
};

// Terrain colours of the exported pictures (hex), over the map palette.
const EXPORT_TERRAIN_PALETTE = {
  terrain_cherry: '#9b7bbd',
  terrain_fertile: '#6fae97',
  terrain_fertile_autumn: '#a6895f',
  terrain_fertile_spring: '#6cab8c',
  terrain_fertile_summer: '#6fae97',
  terrain_fertile_winter: '#cfd6db',
  terrain_food: '#cdb56e',
  terrain_food_autumn: '#a6895f',
  terrain_food_spring: '#6fae97',
  terrain_food_summer: '#cdb56e',
  terrain_food_winter: '#d9dde1',
  terrain_forest: '#6cab8c',
  terrain_forest_autumn: '#a6895f',
  terrain_forest_dense: '#4f7f6a',
  terrain_forest_dense_autumn: '#8a6b45',
  terrain_forest_dense_spring: '#5f8f78',
  terrain_forest_dense_summer: '#5f8f78',
  terrain_forest_dense_winter: '#7a7d84',
  terrain_forest_spring: '#6cab8c',
  terrain_forest_summer: '#86a96a',
  terrain_forest_winter: '#cfd6db',
  terrain_hill: '#bfb69a',
  terrain_hill_pronounced: '#b39a5f',
  terrain_lake: '#5f9fb8',
  terrain_mountain: '#d9dde1',
  terrain_mountain_high: '#ffffff',
  terrain_mountain_medium: '#b8bcc2',
  terrain_pasture: '#b3a88e',
  terrain_pasture_depleted: '#8f866f',
  terrain_plain: '#6cab8c',
  terrain_plain_autumn: '#bfb69a',
  terrain_plain_spring: '#6cab8c',
  terrain_plain_summer: '#6fae97',
  terrain_plain_winter: '#b9cfc6',
  terrain_river: '#5a8fc9',
  terrain_stone: '#b8bcc2',
};

const DEFAULT_SEASONS = ['spring', 'summer', 'autumn', 'winter'];

// A number kept inside [min, max]; not a number gives min.
function clampNumber(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

// A #rrggbb colour as a truecolour foreground sequence, or null.
function hexToAnsi(value) {
  const raw = String(value || '').trim();
  const normalized = raw.startsWith('#') ? raw.slice(1) : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return null;
  }
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return `\u001b[38;2;${r};${g};${b}m`;
}

// Put the export's terrain colours into a config's map palette.
function applyExportPalette(exportConfig) {
  const display = exportConfig.display || {};
  const colors = display.colors || {};
  const map = colors.map || {};
  for (const [key, value] of Object.entries(EXPORT_TERRAIN_PALETTE)) {
    const ansi = hexToAnsi(value);
    if (ansi) {
      map[key] = ansi;
    }
  }
  colors.map = map;
  display.colors = colors;
  exportConfig.display = display;
}

// A config whose texts (the frame's) are in `options.language` (two letters), else the config unchanged.
function applyLanguage(source, options) {
  const language = options && typeof options.language === 'string' ? options.language.toLowerCase() : null;
  if (!language || !/^[a-z]{2}$/.test(language)) return source;
  return { ...source, display: { ...(source.display || {}), language } };
}

// The export's config: the map alone at `options.width` x `options.height` cells (no header, footer, frame,
// dashboard, ribbon, focus cues, weather particles or water shimmer), colours on with the export's palette,
// and the world seed `options.seedOverride` when given.
function buildExportConfig(source, options) {
  const cloned = JSON.parse(JSON.stringify(source));
  cloned.display = cloned.display || {};
  cloned.display.autoSize = false;
  cloned.display.header = {
    ...(cloned.display.header || {}),
    enabled: false,
    height: 0,
  };
  cloned.display.footer = {
    ...(cloned.display.footer || {}),
    enabled: false,
    height: 0,
  };
  // Map only: no frame or key bar, no dashboard (the whole grid is land), no story ribbon or focus cues.
  cloned.display.frame = { ...(cloned.display.frame || {}), enabled: false };
  cloned.display.mapInset = { ...(cloned.display.mapInset || {}), enabled: false };
  // Still pictures: no weather particles or water shimmer (the night render passes a clock for the dark).
  if (cloned.display.weather_effects) cloned.display.weather_effects = { ...cloned.display.weather_effects, enabled: false };
  if (cloned.display.map_animations) cloned.display.map_animations = { ...cloned.display.map_animations, enabled: false };
  if (cloned.display.storyRibbon) cloned.display.storyRibbon = { ...cloned.display.storyRibbon, enabled: false };
  if (cloned.display.storyFocusOverlay) cloned.display.storyFocusOverlay = { ...cloned.display.storyFocusOverlay, enabled: false };
  cloned.display.colors = cloned.display.colors || {};
  cloned.display.colors.enabled = true;
  if (!cloned.display.colors.reset) {
    cloned.display.colors.reset = '\x1b[0m';
  }
  applyExportPalette(cloned);
  if (cloned.display.frame && cloned.display.frame.enabled) {
    cloned.display.width = options.width + 2;
    cloned.display.height = options.height + 2;
  } else {
    cloned.display.width = options.width;
    cloned.display.height = options.height;
  }
  if (options.seedOverride !== null && Number.isFinite(options.seedOverride)) {
    cloned.display.terrain = cloned.display.terrain || {};
    cloned.display.terrain.seed = Math.floor(options.seedOverride);
  }
  return cloned;
}

// The requested output size in pixels: --resolution=WxH, or --paper (landscape unless --portrait) at
// --dpi (default 300); null when neither is given.
function resolveResolution(options) {
  if (options.resolution !== undefined) {
    const match = String(options.resolution).trim().toLowerCase().match(/^(\d+)\s*[x*]\s*(\d+)$/);
    if (!match || Number(match[1]) < 64 || Number(match[2]) < 64) {
      throw new Error(`Invalid resolution "${options.resolution}": use WIDTHxHEIGHT in pixels, e.g. 3840x2160.`);
    }
    return { width: Number(match[1]), height: Number(match[2]) };
  }
  if (options.paper === undefined) {
    return null;
  }
  const paper = PAPER_MM[String(options.paper).toLowerCase()];
  if (!paper) {
    throw new Error(`Unknown paper "${options.paper}". Available: ${Object.keys(PAPER_MM).join(', ')}`);
  }
  const dpi = Math.max(36, Number(options.dpi || 300));
  const [shortSide, longSide] = paper.map((mm) => Math.round((mm / 25.4) * dpi));
  return options.portrait === true
    ? { width: shortSide, height: longSide }
    : { width: longSide, height: shortSide };
}

// The map cells that fill a resolution with `rows` rows of cells `cellAspect` (width over height) wide: the
// same count the export's font measure gives, without measuring it.
function cellsForResolution(resolution, rows, cellAspect) {
  const height = Math.max(12, Math.floor(rows));
  const columns = Math.floor((resolution.width / resolution.height) * height / cellAspect);
  return { columns: Math.max(24, columns), rows: height };
}

// The config's season names in order, lower case.
function seasonOrder(currentConfig) {
  const seasons = currentConfig.seasons || {};
  return Array.isArray(seasons.order) && seasons.order.length > 0
    ? seasons.order.map((name) => String(name).toLowerCase())
    : DEFAULT_SEASONS;
}

// The tick of a season in the first year at `seasonProgress` (0..1) of it, with its name and index.
function resolveSeasonTick(currentConfig, seasonName, seasonProgress) {
  const seasons = currentConfig.seasons || {};
  const order = seasonOrder(currentConfig);
  const picked = seasonName ? String(seasonName).toLowerCase() : order[0];
  const index = order.indexOf(picked);
  if (index === -1) {
    throw new Error(
      `Unknown season "${seasonName}". Available: ${order.join(', ')}`,
    );
  }
  const duration = Math.max(1, Number(seasons.durationTicks || 200));
  const progress = clampNumber(
    Number.isFinite(seasonProgress) ? seasonProgress : 0.5,
    0,
    1,
  );
  const tickInSeason = clampNumber(
    Math.round(duration * progress),
    1,
    duration,
  );
  const tick = index * duration + tickInSeason;
  return { name: picked, index, duration, tick, progress, tickInSeason };
}

// The seasons to export: every season, the one asked for, or the first.
function resolveSeasonList(currentConfig, seasonName, allSeasons) {
  const order = seasonOrder(currentConfig);
  if (allSeasons) {
    return order;
  }
  if (!seasonName) {
    return [order[0]];
  }
  const picked = String(seasonName).toLowerCase();
  if (!order.includes(picked)) {
    throw new Error(`Unknown season "${seasonName}". Available: ${order.join(', ')}`);
  }
  return [picked];
}

// The world archetypes a config can draw (the relief generator's weights).
function worldArchetypes(currentConfig) {
  const weights = currentConfig?.display?.terrain?.relief?.archetypeWeights || {};
  return Object.keys(weights);
}

// A copy of the config that draws only worlds of one archetype (its weight 1, the others 0); an unknown archetype
// throws.
function withArchetype(currentConfig, archetype) {
  const names = worldArchetypes(currentConfig);
  if (!names.includes(archetype)) throw new Error(`Unknown world archetype "${archetype}" (one of ${names.join(', ')}).`);
  const cloned = JSON.parse(JSON.stringify(currentConfig));
  cloned.display.terrain.relief.archetypeWeights = Object.fromEntries(names.map((name) => [name, name === archetype ? 1 : 0]));
  return cloned;
}

// Ticks in a year: the seasons times their length.
function yearTicks(currentConfig) {
  const seasons = currentConfig.seasons || {};
  const count = Array.isArray(seasons.order) && seasons.order.length > 0 ? seasons.order.length : 4;
  return Math.max(1, Number(seasons.durationTicks || 200)) * count;
}

// The season a tick falls in (the calendar's: the first season's ticks are 1..duration).
function seasonAtTick(currentConfig, tick) {
  const order = seasonOrder(currentConfig);
  const duration = Math.max(1, Number((currentConfig.seasons || {}).durationTicks || 200));
  return order[Math.floor((Math.max(1, Number(tick) || 1) - 1) / duration) % order.length];
}

// The first tick at or after `from` that sits at the same point of the year as `seasonTick`.
function nextSeasonTick(currentConfig, seasonTick, from) {
  const seasons = currentConfig.seasons || {};
  const count = Array.isArray(seasons.order) && seasons.order.length > 0 ? seasons.order.length : 4;
  const year = Math.max(1, Number(seasons.durationTicks || 200)) * count;
  const offset = ((seasonTick % year) + year) % year;
  const base = Math.floor(from / year) * year + offset;
  return base >= from ? base : base + year;
}

// The first settled spring or summer (the season's transition finished) at or after `from`.
function nextSettledTick(currentConfig, from, seasonProgress) {
  const order = (currentConfig.seasons && Array.isArray(currentConfig.seasons.order) ? currentConfig.seasons.order : [])
    .map((name) => String(name).toLowerCase());
  const shown = ['spring', 'summer'].filter((name) => order.length === 0 || order.includes(name));
  return Math.min(...shown.map((name) => nextSeasonTick(
    currentConfig,
    resolveSeasonTick(currentConfig, name, seasonProgress).tick,
    from,
  )));
}

module.exports = {
  PAPER_MM, EXPORT_TERRAIN_PALETTE, applyExportPalette, applyLanguage, buildExportConfig, cellsForResolution,
  hexToAnsi, nextSeasonTick, nextSettledTick, resolveResolution, resolveSeasonList, resolveSeasonTick, seasonAtTick,
  seasonOrder, withArchetype, worldArchetypes, yearTicks,
};
