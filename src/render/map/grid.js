"use strict";

const { applyColor } = require("../colors");
const {
  buildSeasonalColorContext,
  resolveSeasonalTerrainColorKey,
} = require("./seasonal_colors");
const { resolveWaterMotion, waterMotionFactor, waterColorCode } = require("./water_motion");
const { resolveWeatherEffects, applyWeatherEffects } = require("./weather_effects");
const { resolveWeatherAtmosphere, weatherSnowDrop, groundCell } = require("./weather_atmosphere");
const { ruinsView, ruinCell, ruinColorCode } = require("./ruins");
const { trailsView, trailCell } = require("./trails");
const { altitudeBelts, snowlineNow, beltLook } = require("./altitude_belts");
const { terrainGlyph, seaColorKey } = require("../../state/sea");
const { resolveCartography, cartographyCell, cartographyGlyph } = require("./cartography");

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function pickSymbol(value, fallback) {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  return fallback;
}

function isPastureDepleted(state, x, y) {
  const pasture = state && state.pasture;
  if (!pasture || !pasture.mask || !pasture.remaining) {
    return false;
  }
  const width = pasture.width;
  const height = pasture.height;
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return false;
  }
  const index = y * width + x;
  if (!pasture.mask[index]) {
    return false;
  }
  return Number(pasture.remaining[index] || 0) <= 0;
}

function normalizeRiverSymbols(raw) {
  return {
    horizontal: pickSymbol(raw && raw.horizontal, "\u2500"),
    vertical: pickSymbol(raw && raw.vertical, "\u2502"),
    cornerNE: pickSymbol(raw && raw.cornerNE, "\u2514"),
    cornerNW: pickSymbol(raw && raw.cornerNW, "\u2518"),
    cornerSE: pickSymbol(raw && raw.cornerSE, "\u250c"),
    cornerSW: pickSymbol(raw && raw.cornerSW, "\u2510"),
    teeNorth: pickSymbol(raw && raw.teeNorth, "\u2534"),
    teeSouth: pickSymbol(raw && raw.teeSouth, "\u252c"),
    teeEast: pickSymbol(raw && raw.teeEast, "\u251c"),
    teeWest: pickSymbol(raw && raw.teeWest, "\u2524"),
    cross: pickSymbol(raw && raw.cross, "\u253c"),
  };
}

function normalizeRoadSymbols(roadRaw, riverRaw) {
  const road = normalizeRiverSymbols(roadRaw || {});
  const river = normalizeRiverSymbols(riverRaw || {});
  return {
    horizontal: pickSymbol(road.horizontal, river.horizontal),
    vertical: pickSymbol(road.vertical, river.vertical),
    cornerNE: pickSymbol(road.cornerNE, river.cornerNE),
    cornerNW: pickSymbol(road.cornerNW, river.cornerNW),
    cornerSE: pickSymbol(road.cornerSE, river.cornerSE),
    cornerSW: pickSymbol(road.cornerSW, river.cornerSW),
    teeNorth: pickSymbol(road.teeNorth, river.teeNorth),
    teeSouth: pickSymbol(road.teeSouth, river.teeSouth),
    teeEast: pickSymbol(road.teeEast, river.teeEast),
    teeWest: pickSymbol(road.teeWest, river.teeWest),
    cross: pickSymbol(road.cross, river.cross),
  };
}

function normalizeRoadSpecialSymbols(raw) {
  return {
    bridge: pickSymbol(raw && raw.bridge, "="),
    ford: pickSymbol(raw && raw.ford, ":"),
  };
}

function normalizeUnderrealmCorridorSymbols(raw) {
  return {
    horizontal: pickSymbol(raw && raw.horizontal, "\u2550"),
    vertical: pickSymbol(raw && raw.vertical, "\u2551"),
    cornerNE: pickSymbol(raw && raw.cornerNE, "\u255a"),
    cornerNW: pickSymbol(raw && raw.cornerNW, "\u255d"),
    cornerSE: pickSymbol(raw && raw.cornerSE, "\u2554"),
    cornerSW: pickSymbol(raw && raw.cornerSW, "\u2557"),
    teeNorth: pickSymbol(raw && raw.teeNorth, "\u2569"),
    teeSouth: pickSymbol(raw && raw.teeSouth, "\u2566"),
    teeEast: pickSymbol(raw && raw.teeEast, "\u2560"),
    teeWest: pickSymbol(raw && raw.teeWest, "\u2563"),
    cross: pickSymbol(raw && raw.cross, "\u256c"),
  };
}

function buildRiverConnections(terrainConfig) {
  const raw = terrainConfig && terrainConfig.riverConnectsTo;
  const list = Array.isArray(raw) ? raw : ["river"];
  const set = new Set();
  for (const item of list) {
    if (typeof item === "string" && item.length > 0) {
      set.add(item);
    }
  }
  if (!set.has("river")) {
    set.add("river");
  }
  return set;
}

function getUnderrealmCorridorSymbol(terrain, corridorSymbols, x, y, fallback) {
  if (!terrain || !terrain.types || !terrain.types[y] || terrain.types[y][x] !== "corridor") {
    return fallback;
  }
  const has = (dx, dy) => {
    const row = terrain.types[y + dy];
    if (!row) {
      return false;
    }
    return row[x + dx] === "corridor";
  };
  const north = has(0, -1);
  const south = has(0, 1);
  const west = has(-1, 0);
  const east = has(1, 0);
  const key =
    (north ? 1 : 0) +
    (south ? 2 : 0) +
    (west ? 4 : 0) +
    (east ? 8 : 0);
  switch (key) {
    case 1:
    case 2:
    case 3:
      return corridorSymbols.vertical;
    case 4:
    case 8:
    case 12:
      return corridorSymbols.horizontal;
    case 5:
      return corridorSymbols.cornerNW;
    case 6:
      return corridorSymbols.cornerSW;
    case 9:
      return corridorSymbols.cornerNE;
    case 10:
      return corridorSymbols.cornerSE;
    case 7:
      return corridorSymbols.teeWest;
    case 11:
      return corridorSymbols.teeEast;
    case 13:
      return corridorSymbols.teeNorth;
    case 14:
      return corridorSymbols.teeSouth;
    case 15:
      return corridorSymbols.cross;
    default:
      return fallback;
  }
}

function isRoadType(value) {
  return value === "road" || value === "bridge" || value === "ford";
}

function getRoadSymbol(roads, roadSymbols, x, y, fallback) {
  if (!roads || !roads.types || !roads.types[y]) {
    return fallback;
  }
  const has = (dx, dy) => {
    const row = roads.types[y + dy];
    if (!row) {
      return false;
    }
    return isRoadType(row[x + dx]);
  };
  const north = has(0, -1);
  const south = has(0, 1);
  const west = has(-1, 0);
  const east = has(1, 0);
  const key =
    (north ? 1 : 0) +
    (south ? 2 : 0) +
    (west ? 4 : 0) +
    (east ? 8 : 0);
  switch (key) {
    case 1:
    case 2:
    case 3:
      return roadSymbols.vertical;
    case 4:
    case 8:
    case 12:
      return roadSymbols.horizontal;
    case 5:
      return roadSymbols.cornerNW;
    case 6:
      return roadSymbols.cornerSW;
    case 9:
      return roadSymbols.cornerNE;
    case 10:
      return roadSymbols.cornerSE;
    case 7:
      return roadSymbols.teeWest;
    case 11:
      return roadSymbols.teeEast;
    case 13:
      return roadSymbols.teeNorth;
    case 14:
      return roadSymbols.teeSouth;
    case 15:
      return roadSymbols.cross;
    default:
      return fallback;
  }
}

function randomFromSeed(seed, x, y) {
  let h =
    (Number(seed) >>> 0) ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967295;
}

function fade(t) {
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothValueNoise(x, y, seed) {
  const x0 = Math.floor(x);
  const x1 = x0 + 1;
  const y0 = Math.floor(y);
  const y1 = y0 + 1;
  const sx = fade(x - x0);
  const sy = fade(y - y0);

  const n00 = randomFromSeed(seed, x0, y0);
  const n10 = randomFromSeed(seed, x1, y0);
  const n01 = randomFromSeed(seed, x0, y1);
  const n11 = randomFromSeed(seed, x1, y1);

  const ix0 = lerp(n00, n10, sx);
  const ix1 = lerp(n01, n11, sx);
  return lerp(ix0, ix1, sy);
}

function getPlainSymbol(terrainConfig, terrain, x, y, fallback) {
  const config = terrainConfig?.plainSymbols;
  if (!config || typeof config !== "object") return fallback;

  const primary = pickSymbol(config.primary, fallback);
  const secondary = pickSymbol(config.secondary, fallback);
  const tertiary = pickSymbol(config.tertiary, fallback);

  const w1 = clamp(Number(config.primaryWeight ?? 0.7), 0, 1);
  const w2 = clamp(Number(config.secondaryWeight ?? 0.15), 0, 1);

  // opzionale: evita che w1+w2 superi 1
  const w2c = Math.min(w2, 1 - w1);

  const seed =
    terrain && Number.isFinite(terrain.seed) ? Number(terrain.seed) : 0;
  const roll = randomFromSeed(seed, x, y);

  if (roll < w1) return primary;
  if (roll < w1 + w2c) return secondary;
  return tertiary;
}

function countForestNeighbors(terrain, x, y) {
  if (!terrain || !terrain.types) {
    return 0;
  }
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    const row = terrain.types[y + dy];
    if (!row) {
      continue;
    }
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) {
        continue;
      }
      if (row[x + dx] === "forest") {
        count += 1;
      }
    }
  }
  return count;
}

function getForestSymbolData(terrainConfig, terrain, x, y, fallback) {
  const config = terrainConfig?.forestSymbols;
  if (!config || typeof config !== "object") {
    return { symbol: fallback, dense: false };
  }

  const primary = pickSymbol(config.primary, fallback);
  const dense = pickSymbol(config.dense, primary);
  const minNeighbors = Math.max(
    0,
    Math.floor(Number(config.denseMinNeighbors ?? 6)),
  );
  if (minNeighbors <= 0) {
    return { symbol: dense, dense: true };
  }
  const neighbors = countForestNeighbors(terrain, x, y);
  let isDense = neighbors >= minNeighbors;
  if (isDense) {
    const noiseScale = Math.max(
      0,
      Number(config.denseNoiseScale ?? config.denseNoise?.scale ?? 0.2),
    );
    const noiseThreshold = clamp(
      Number(
        config.denseNoiseThreshold ?? config.denseNoise?.threshold ?? 0.55,
      ),
      0,
      1,
    );
    if (noiseScale > 0) {
      const seedOffset = Number.isFinite(config.denseNoiseSeedOffset)
        ? Number(config.denseNoiseSeedOffset)
        : 0;
      const terrainSeed =
        terrain && Number.isFinite(terrain.seed) ? Number(terrain.seed) : 0;
      const noise = smoothValueNoise(x * noiseScale, y * noiseScale, terrainSeed + seedOffset);
      isDense = noise >= noiseThreshold;
    }
  }
  return { symbol: isDense ? dense : primary, dense: isDense };
}

function countHillNeighbors(terrain, x, y) {
  if (!terrain || !terrain.types) {
    return 0;
  }
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    const row = terrain.types[y + dy];
    if (!row) {
      continue;
    }
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) {
        continue;
      }
      if (row[x + dx] === "hill") {
        count += 1;
      }
    }
  }
  return count;
}

function countMountainNeighbors(terrain, x, y) {
  if (!terrain || !terrain.types) {
    return 0;
  }
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    const row = terrain.types[y + dy];
    if (!row) {
      continue;
    }
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) {
        continue;
      }
      if (row[x + dx] === "mountain") {
        count += 1;
      }
    }
  }
  return count;
}

function countStoneNeighbors(terrain, x, y) {
  if (!terrain || !terrain.types) {
    return 0;
  }
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    const row = terrain.types[y + dy];
    if (!row) {
      continue;
    }
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) {
        continue;
      }
      if (row[x + dx] === "stone") {
        count += 1;
      }
    }
  }
  return count;
}

function hasAdjacentTerrain(terrain, x, y, type) {
  if (!terrain || !terrain.types) {
    return false;
  }
  for (let dy = -1; dy <= 1; dy += 1) {
    const row = terrain.types[y + dy];
    if (!row) {
      continue;
    }
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) {
        continue;
      }
      if (row[x + dx] === type) {
        return true;
      }
    }
  }
  return false;
}

function getHillSymbolData(terrainConfig, terrain, x, y, fallback) {
  const config = terrainConfig?.hillSymbols;
  if (!config || typeof config !== "object") {
    return { symbol: fallback, pronounced: false };
  }

  const primary = pickSymbol(config.primary, fallback);
  const pronounced = pickSymbol(config.pronounced, primary);
  if (config.pronouncedNearMountain !== false) {
    if (hasAdjacentTerrain(terrain, x, y, "mountain")) {
      return { symbol: pronounced, pronounced: true };
    }
  }
  const minNeighbors = Math.max(
    0,
    Math.floor(Number(config.pronouncedMinNeighbors ?? 6)),
  );
  if (minNeighbors <= 0) {
    return { symbol: pronounced, pronounced: true };
  }

  const neighbors = countHillNeighbors(terrain, x, y);
  let isPronounced = neighbors >= minNeighbors;
  if (isPronounced) {
    const noiseScale = Math.max(
      0,
      Number(config.pronouncedNoiseScale ?? config.pronouncedNoise?.scale ?? 0.2),
    );
    const noiseThreshold = clamp(
      Number(
        config.pronouncedNoiseThreshold ??
          config.pronouncedNoise?.threshold ??
          0.55,
      ),
      0,
      1,
    );
    if (noiseScale > 0) {
      const seedOffset = Number.isFinite(config.pronouncedNoiseSeedOffset)
        ? Number(config.pronouncedNoiseSeedOffset)
        : 0;
      const terrainSeed =
        terrain && Number.isFinite(terrain.seed) ? Number(terrain.seed) : 0;
      const noise = smoothValueNoise(
        x * noiseScale,
        y * noiseScale,
        terrainSeed + seedOffset,
      );
      isPronounced = noise >= noiseThreshold;
    }
  }

  return { symbol: isPronounced ? pronounced : primary, pronounced: isPronounced };
}

function getMountainSymbolData(terrainConfig, terrain, x, y, fallback) {
  const config = terrainConfig?.mountainSymbols;
  if (!config || typeof config !== "object") {
    return { symbol: fallback, high: false };
  }

  const medium = pickSymbol(config.medium, fallback);
  const high = pickSymbol(config.high, medium);
  if (config.mediumNearHill !== false) {
    if (hasAdjacentTerrain(terrain, x, y, "hill")) {
      return { symbol: medium, high: false };
    }
  }

  const minNeighbors = Math.max(
    0,
    Math.floor(Number(config.highMinNeighbors ?? 6)),
  );
  if (minNeighbors <= 0) {
    return { symbol: high, high: true };
  }

  const neighbors = countMountainNeighbors(terrain, x, y);
  let isHigh = neighbors >= minNeighbors;
  if (isHigh) {
    const noiseScale = Math.max(
      0,
      Number(config.highNoiseScale ?? config.highNoise?.scale ?? 0.2),
    );
    const noiseThreshold = clamp(
      Number(config.highNoiseThreshold ?? config.highNoise?.threshold ?? 0.55),
      0,
      1,
    );
    if (noiseScale > 0) {
      const seedOffset = Number.isFinite(config.highNoiseSeedOffset)
        ? Number(config.highNoiseSeedOffset)
        : 0;
      const terrainSeed =
        terrain && Number.isFinite(terrain.seed) ? Number(terrain.seed) : 0;
      const noise = smoothValueNoise(
        x * noiseScale,
        y * noiseScale,
        terrainSeed + seedOffset,
      );
      isHigh = noise >= noiseThreshold;
    }
  }

  return { symbol: isHigh ? high : medium, high: isHigh };
}

function getStoneSymbolData(terrainConfig, terrain, x, y, fallback) {
  const config = terrainConfig?.mountainSymbols;
  if (!config || typeof config !== "object") {
    return { symbol: fallback, high: false };
  }

  const medium = pickSymbol(config.medium, fallback);
  const high = pickSymbol(config.high, medium);
  if (config.mediumNearHill !== false) {
    if (hasAdjacentTerrain(terrain, x, y, "hill")) {
      return { symbol: medium, high: false };
    }
  }

  const minNeighbors = Math.max(
    0,
    Math.floor(Number(config.highMinNeighbors ?? 6)),
  );
  if (minNeighbors <= 0) {
    return { symbol: high, high: true };
  }

  const neighbors = countStoneNeighbors(terrain, x, y);
  let isHigh = neighbors >= minNeighbors;
  if (isHigh) {
    const noiseScale = Math.max(
      0,
      Number(config.highNoiseScale ?? config.highNoise?.scale ?? 0.2),
    );
    const noiseThreshold = clamp(
      Number(config.highNoiseThreshold ?? config.highNoise?.threshold ?? 0.55),
      0,
      1,
    );
    if (noiseScale > 0) {
      const seedOffset = Number.isFinite(config.highNoiseSeedOffset)
        ? Number(config.highNoiseSeedOffset)
        : 0;
      const terrainSeed =
        terrain && Number.isFinite(terrain.seed) ? Number(terrain.seed) : 0;
      const noise = smoothValueNoise(
        x * noiseScale,
        y * noiseScale,
        terrainSeed + seedOffset,
      );
      isHigh = noise >= noiseThreshold;
    }
  }

  return { symbol: isHigh ? high : medium, high: isHigh };
}

function getTerrainType(terrain, x, y) {
  if (!terrain || !terrain.types || !terrain.types[y]) {
    return null;
  }
  return terrain.types[y][x] || null;
}

function getActiveUnderrealmDepth(state) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) {
    return 0;
  }
  const maxUnlockedDepth = Math.max(
    0,
    Math.floor(Number(underrealm.maxUnlockedDepth || 0)),
  );
  const activeDepth = Math.max(0, Math.floor(Number(underrealm.activeDepth || 0)));
  return clamp(activeDepth, 0, maxUnlockedDepth);
}

function resolveRenderTerrain(state) {
  const activeDepth = getActiveUnderrealmDepth(state);
  if (activeDepth <= 0) {
    return state.terrain;
  }
  const underrealm = state && state.underrealm;
  const layers = underrealm && Array.isArray(underrealm.layers)
    ? underrealm.layers
    : [];
  const layer = layers.find((entry) => Number(entry && entry.depth) === activeDepth);
  if (layer && layer.terrain) {
    return layer.terrain;
  }
  return state.terrain;
}

function resolveTerrainViewport(runtime, terrain) {
  const gridWidth = Math.max(0, Number(runtime && runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime && runtime.gridHeight || 0));
  const terrainWidth = Math.max(0, Number(terrain && terrain.width || 0));
  const terrainHeight = Math.max(0, Number(terrain && terrain.height || 0));
  const offsetX = terrainWidth < gridWidth
    ? Math.floor((gridWidth - terrainWidth) / 2)
    : 0;
  const offsetY = terrainHeight < gridHeight
    ? Math.floor((gridHeight - terrainHeight) / 2)
    : 0;
  return { offsetX, offsetY };
}

// Relief drawing (E80, `display.terrain.reliefShading`): for relief-generated terrain, mountain tiers,
// snowy peaks and pronounced hills come from the elevation (quantiles within each class), and slopes facing
// the light (north-west) are drawn lighter, the others darker. Lowland stays flat: open land and forest
// differ mostly by lightness, so shading them would blur the terrain groups (scripts/test/test_map_clarity.js).
// Cached per terrain object (pure: the elevation never changes after generation; a new map is a new object).
const reliefDrawingCache = new WeakMap();
function getReliefDrawing(terrain, terrainConfig) {
  const shading = terrainConfig && terrainConfig.reliefShading;
  if (!shading || shading.enabled === false || !terrain || terrain.generator !== "relief" || !terrain.elevation) {
    return null;
  }
  if (reliefDrawingCache.has(terrain)) {
    return reliefDrawingCache.get(terrain);
  }
  const width = terrain.width;
  const height = terrain.height;
  const elevation = terrain.elevation;
  const at = (x, y) => elevation[clamp(y, 0, height - 1) * width + clamp(x, 0, width - 1)];
  const quantile = (values, share) => {
    if (!values.length) return Infinity;
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[clamp(Math.floor(sorted.length * (1 - share)), 0, sorted.length - 1)];
  };
  const mountains = [];
  const hills = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const type = terrain.types[y][x];
      if (type === "mountain" || type === "stone") mountains.push(at(x, y));
      else if (type === "hill") hills.push(at(x, y));
    }
  }
  const highCut = quantile(mountains, clamp(Number(shading.highShare ?? 0.5), 0, 1));
  const peakCut = quantile(mountains, clamp(Number(shading.peakShare ?? 0.2), 0, 1));
  const hillCut = quantile(hills, clamp(Number(shading.pronouncedHillShare ?? 0.2), 0, 1));
  const strength = Math.max(0, Number(shading.strength ?? 9));
  const maxLight = clamp(Number(shading.maxLight ?? 0.35), 0, 1);
  const maxShadow = clamp(Number(shading.maxShadow ?? 0.45), 0, 1);
  const shadedTypes = new Set(Array.isArray(shading.types) ? shading.types : ["mountain", "stone", "hill", "scarp"]);
  const size = width * height;
  const high = new Uint8Array(size);
  const peak = new Uint8Array(size);
  const pronounced = new Uint8Array(size);
  const shade = new Float32Array(size);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const type = terrain.types[y][x];
      const h = at(x, y);
      if (type === "mountain" || type === "stone") {
        high[index] = h >= highCut ? 1 : 0;
        let isPeak = h >= peakCut;
        for (let dy = -1; dy <= 1 && isPeak; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            if ((dx || dy) && at(x + dx, y + dy) > h) { isPeak = false; break; }
          }
        }
        peak[index] = isPeak ? 1 : 0;
      } else if (type === "hill") {
        pronounced[index] = h >= hillCut ? 1 : 0;
      }
      if (shadedTypes.has(type)) {
        shade[index] = clamp((h - (at(x - 1, y) + 2 * at(x, y - 1)) / 3) * strength, -maxShadow, maxLight);
      }
    }
  }
  const drawing = { width, high, peak, pronounced, shade, tiers: shading.tiers !== false };
  reliefDrawingCache.set(terrain, drawing);
  return drawing;
}

// A colour code scaled by a light factor (truecolor and 256-colour codes; others unchanged).
const shadedCodeCache = new Map();
function shadeColorCode(code, factor) {
  if (!code || factor === 0) return code;
  const step = Math.round(factor * 20) / 20;
  const cacheKey = `${code}|${step}`;
  if (shadedCodeCache.has(cacheKey)) return shadedCodeCache.get(cacheKey);
  let rgb = null;
  const truecolor = String(code).match(/38;2;(\d+);(\d+);(\d+)/);
  if (truecolor) rgb = truecolor.slice(1).map(Number);
  const indexed = !rgb && String(code).match(/38;5;(\d+)/);
  if (indexed) {
    const n = Number(indexed[1]);
    if (n >= 232) { const v = 8 + 10 * (n - 232); rgb = [v, v, v]; }
    else if (n >= 16) { const levels = [0, 95, 135, 175, 215, 255]; const m = n - 16; rgb = [levels[Math.floor(m / 36)], levels[Math.floor(m / 6) % 6], levels[m % 6]]; }
  }
  const out = rgb ? `\u001b[38;2;${rgb.map((v) => clamp(Math.round(v * (1 + step)), 0, 255)).join(";")}m` : code;
  if (shadedCodeCache.size > 4096) shadedCodeCache.clear();
  shadedCodeCache.set(cacheKey, out);
  return out;
}

function resolveDenseForestColorKey(baseKey, colors) {
  if (!baseKey || !colors || !colors.map) {
    return baseKey;
  }
  const prefix = "terrain_forest";
  if (baseKey === prefix || baseKey.startsWith(`${prefix}_`)) {
    const suffix = baseKey.slice(prefix.length);
    const denseKey = `terrain_forest_dense${suffix}`;
    if (colors.map[denseKey]) {
      return denseKey;
    }
  }
  return baseKey;
}

function resolvePronouncedHillColorKey(baseKey, colors) {
  if (!baseKey || !colors || !colors.map) {
    return baseKey;
  }
  const prefix = "terrain_hill";
  if (baseKey === prefix || baseKey.startsWith(`${prefix}_`)) {
    const suffix = baseKey.slice(prefix.length);
    const pronouncedKey = `terrain_hill_pronounced${suffix}`;
    if (colors.map[pronouncedKey]) {
      return pronouncedKey;
    }
  }
  return baseKey;
}

function resolveMountainColorKey(baseKey, colors, isHigh) {
  if (!baseKey || !colors || !colors.map) {
    return baseKey;
  }
  const prefix = "terrain_mountain";
  if (!(baseKey === prefix || baseKey.startsWith(`${prefix}_`))) {
    return baseKey;
  }
  const suffix = baseKey.slice(prefix.length);
  const highKey = `terrain_mountain_high${suffix}`;
  const mediumKey = `terrain_mountain_medium${suffix}`;
  if (isHigh && colors.map[highKey]) {
    return highKey;
  }
  if (!isHigh && colors.map[mediumKey]) {
    return mediumKey;
  }
  return baseKey;
}

function getRiverSymbol(
  terrain,
  riverSymbols,
  riverConnections,
  x,
  y,
  fallback,
  wideSymbol = null,
) {
  const north = riverConnections.has(getTerrainType(terrain, x, y - 1));
  const south = riverConnections.has(getTerrainType(terrain, x, y + 1));
  const west = riverConnections.has(getTerrainType(terrain, x - 1, y));
  const east = riverConnections.has(getTerrainType(terrain, x + 1, y));
  const mask =
    (north ? 1 : 0) | (south ? 2 : 0) | (west ? 4 : 0) | (east ? 8 : 0);
  // A river that widens (part of a 2x2 block of water) reads as open water, not as a lattice of junctions.
  if (wideSymbol) {
    const water = (dx, dy) => riverConnections.has(getTerrainType(terrain, x + dx, y + dy));
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      if (water(dx, 0) && water(0, dy) && water(dx, dy)) return wideSymbol;
    }
  }

  switch (mask) {
    case 0:
      return fallback;
    case 1:
    case 2:
    case 3:
      return riverSymbols.vertical;
    case 4:
    case 8:
    case 12:
      return riverSymbols.horizontal;
    case 5:
      return riverSymbols.cornerNW;
    case 9:
      return riverSymbols.cornerNE;
    case 6:
      return riverSymbols.cornerSW;
    case 10:
      return riverSymbols.cornerSE;
    case 7:
      return riverSymbols.teeWest;
    case 11:
      return riverSymbols.teeEast;
    case 13:
      return riverSymbols.teeNorth;
    case 14:
      return riverSymbols.teeSouth;
    case 15:
      return riverSymbols.cross;
    default:
      return fallback;
  }
}

// Build the base grid with terrain or empty symbols.
// `presentation.animationMs` is the wall-clock presentation time of an animated game frame (water motion,
// weather); without it the map is drawn still. `presentation.timeControls` (the time controls' snapshot) stops
// the weather while the game is paused.
function buildGridBase(state, config, runtime, colors, emptySymbol, presentation = {}) {
  const height = Math.max(0, Number(runtime.gridHeight || 0));
  const width = Math.max(0, Number(runtime.gridWidth || 0));
  const grid = Array.from({ length: height }, () => new Array(width));
  const display = (config && config.display) || {};
  const terrainConfig = display.terrain || {};
  const terrain = resolveRenderTerrain(state);
  const roadsConfig = config.roads || {};
  const roads = state.roads;
  const activeUnderrealmDepth = getActiveUnderrealmDepth(state);
  const underrealmViewActive = activeUnderrealmDepth > 0;
  const viewport = resolveTerrainViewport(runtime, terrain);
  const terrainEnabled =
    terrainConfig.enabled !== false &&
    terrain &&
    terrain.types;
  const roadsEnabled =
    !underrealmViewActive &&
    roadsConfig.enabled !== false &&
    roads &&
    roads.types &&
    roads.width === width &&
    roads.height === height;
  const riverSymbols = normalizeRiverSymbols(terrainConfig.riverSymbols || {});
  const riverConnections = buildRiverConnections(terrainConfig);
  const roadSymbols = normalizeRoadSymbols(
    terrainConfig.roadSymbols || {},
    terrainConfig.riverSymbols || {},
  );
  const roadSpecialSymbols = normalizeRoadSpecialSymbols(
    terrainConfig.roadSpecialSymbols || {},
  );
  const underrealmTerrainConfig = (config && config.underrealm && config.underrealm.terrain) || {};
  const underrealmCorridorSymbols = normalizeUnderrealmCorridorSymbols(
    underrealmTerrainConfig.corridor_symbols || {},
  );
  const underrealmVoidSymbol = underrealmViewActive
    ? pickSymbol(underrealmTerrainConfig.void_symbol, " ")
    : emptySymbol;
  const underrealmVoidColorKey = underrealmViewActive
    && typeof underrealmTerrainConfig.void_color_key === "string"
    && underrealmTerrainConfig.void_color_key.length > 0
    ? underrealmTerrainConfig.void_color_key
    : null;
  const seasonalContext = underrealmViewActive
    ? null
    : buildSeasonalColorContext(
      state,
      config,
      terrain,
      colors,
    );

  const reliefDrawing = underrealmViewActive ? null : getReliefDrawing(terrain, terrainConfig);
  const waterMotion = underrealmViewActive || !colors || colors.enabled === false
    ? null
    : resolveWaterMotion(config, presentation && presentation.animationMs);
  const weatherEffects = underrealmViewActive || !colors || colors.enabled === false
    ? null
    : resolveWeatherEffects(config, state, presentation && presentation.animationMs, presentation && presentation.timeControls);
  const weatherOpen = weatherEffects ? new Uint8Array(width * height) : null;
  // Weather as atmosphere (display.weather_effects style "atmosphere"): rain rings and dried grass drawn into the
  // terrain layer, the snow line brought down by cold weather (`presentation.snowDrop` when the caller resolved it).
  const weatherGround = underrealmViewActive || !colors || colors.enabled === false
    ? null
    : resolveWeatherAtmosphere(config, state, presentation && presentation.animationMs, presentation && presentation.timeControls);
  // Optional record of the water cells that map animations move (`presentation.waterLayer`, a Map filled with
  // cell index -> { type, colorKey, symbol }), so a cached still grid can be animated cell by cell later
  // (the world around a colony in the Seven Kingdoms local view). Read-only: the grid drawn is unchanged.
  const waterLayer = !underrealmViewActive && presentation && presentation.waterLayer instanceof Map
    ? presentation.waterLayer
    : null;
  // Optional record of the ruin cells (`presentation.ruinLayer`, a Set of cell indexes), so the weather drawn later
  // on a cached grid leaves them alone as it does here. Read-only: the grid drawn is unchanged.
  const ruinLayer = presentation && presentation.ruinLayer instanceof Set ? presentation.ruinLayer : null;
  const waterLayerTypes = waterLayer
    ? new Set((display.map_animations && display.map_animations.water && display.map_animations.water.types)
      || ["river", "lake"])
    : null;
  const reliefMountainSymbols = terrainConfig.mountainSymbols || {};
  const reliefHillSymbols = terrainConfig.hillSymbols || {};
  // Altitude belts (display.terrain.belts): conifers, alpine meadow and snow by height, on the surface only.
  const belts = underrealmViewActive || !terrainEnabled ? null : altitudeBelts(terrain, config);
  const snowDrop = presentation && Number.isFinite(presentation.snowDrop) ? presentation.snowDrop : weatherSnowDrop(weatherGround);
  const beltSnowline = belts ? snowlineNow(belts, state, config) - snowDrop : 0;
  const coniferSymbol = (terrainConfig.forestSymbols && terrainConfig.forestSymbols.dense) || null;
  // Ruins of a lost civilization (display.ruins): part of the terrain layer, on the colony's own surface only.
  const ruins = !underrealmViewActive && terrainEnabled && terrain === state.terrain ? ruinsView(state, config) : null;
  // Cart tracks and footpaths (display.trails): scenery joining what the roads leave out, on the colony's own surface.
  const trails = !underrealmViewActive && terrainEnabled && roadsEnabled && terrain === state.terrain ? trailsView(state, config) : null;
  // Cartography (display.cartography): quiet land, water as a mass, rivers by size, rock faces and sparse hills, on
  // the colony's own surface only (`presentation.cartography === false` turns it off, as the World map does).
  const cartography = underrealmViewActive || !terrainEnabled ? null : resolveCartography(state, config, terrain, colors, presentation || {});
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const terrainX = x - viewport.offsetX;
      const terrainY = y - viewport.offsetY;
      const inTerrainBounds = terrainEnabled
        && terrainY >= 0
        && terrainY < terrain.height
        && terrainX >= 0
        && terrainX < terrain.width;
      if (inTerrainBounds) {
        const type = terrain.types[terrainY] ? terrain.types[terrainY][terrainX] : null;
        const baseSymbol = terrainGlyph(terrain.symbols, type) || emptySymbol;
        let symbol = baseSymbol;
        let forestDense = false;
        let hillPronounced = false;
        let mountainHigh = false;
        if (type === "river") {
          symbol = getRiverSymbol(
            terrain,
            riverSymbols,
            riverConnections,
            terrainX,
            terrainY,
            baseSymbol,
            terrainConfig.wideRiverAsWater === false ? null : (terrain.symbols && terrain.symbols.lake) || null,
          );
        } else if (type === "plain" || type === "grass") {
          symbol = getPlainSymbol(
            terrainConfig,
            terrain,
            terrainX,
            terrainY,
            baseSymbol,
          );
        } else if (type === "forest") {
          const forestData = getForestSymbolData(
            terrainConfig,
            terrain,
            terrainX,
            terrainY,
            baseSymbol,
          );
          symbol = forestData.symbol;
          forestDense = forestData.dense;
        } else if (reliefDrawing && reliefDrawing.tiers && (type === "mountain" || type === "stone")) {
          mountainHigh = reliefDrawing.high[terrainY * reliefDrawing.width + terrainX] === 1;
          const medium = pickSymbol(reliefMountainSymbols.medium, baseSymbol);
          symbol = mountainHigh ? pickSymbol(reliefMountainSymbols.high, medium) : medium;
        } else if (reliefDrawing && reliefDrawing.tiers && type === "hill") {
          hillPronounced = reliefDrawing.pronounced[terrainY * reliefDrawing.width + terrainX] === 1;
          const primary = pickSymbol(reliefHillSymbols.primary, baseSymbol);
          symbol = hillPronounced ? pickSymbol(reliefHillSymbols.pronounced, primary) : primary;
        } else if (type === "mountain") {
          const mountainData = getMountainSymbolData(
            terrainConfig,
            terrain,
            terrainX,
            terrainY,
            baseSymbol,
          );
          symbol = mountainData.symbol;
          mountainHigh = mountainData.high;
        } else if (type === "stone") {
          const stoneData = getStoneSymbolData(
            terrainConfig,
            terrain,
            terrainX,
            terrainY,
            baseSymbol,
          );
          symbol = stoneData.symbol;
          mountainHigh = stoneData.high;
        } else if (type === "hill") {
          const hillData = getHillSymbolData(
            terrainConfig,
            terrain,
            terrainX,
            terrainY,
            baseSymbol,
          );
          symbol = hillData.symbol;
          hillPronounced = hillData.pronounced;
        } else if (underrealmViewActive && type === "corridor") {
          symbol = getUnderrealmCorridorSymbol(
            terrain,
            underrealmCorridorSymbols,
            terrainX,
            terrainY,
            baseSymbol,
          );
        }
        const beltLookHere = belts
          ? beltLook(type, belts.level[terrainY * belts.width + terrainX], belts.settings, beltSnowline)
          : null;
        // Dense forest and the montane belt are drawn as firs: the spring blossom never reaches them.
        const firTrees = forestDense || beltLookHere === "conifer";
        if (beltLookHere === "conifer" && coniferSymbol) {
          symbol = coniferSymbol;
          forestDense = false;
        }
        const colorType = type === "stone" ? "mountain" : type;
        const baseColorKey = colorType ? `terrain_${colorType}` : null;
        const seasonalLocked = colorType === "hill" || colorType === "mountain" || colorType === "scarp";
        let colorKey = baseColorKey
          ? (seasonalLocked
              ? baseColorKey
              : resolveSeasonalTerrainColorKey(
                seasonalContext,
                colorType,
                terrainX,
                terrainY,
                baseColorKey,
                !firTrees,
              ))
          : null;
        if (forestDense) {
          colorKey = resolveDenseForestColorKey(colorKey, colors);
        }
        if (type === "sea") {
          // The sea by depth with a line of surf on the shallows touching land (FISHING.md 6, look C).
          const seaKey = seaColorKey(terrain, config, terrainX, terrainY);
          if (seaKey && colors && colors.map && colors.map[seaKey]) colorKey = seaKey;
        }
        if (colorType === "mountain") {
          // With altitude belts the light tier is the snow: rock below the snow line stays grey.
          colorKey = resolveMountainColorKey(colorKey, colors, belts ? beltLookHere === "snow" : mountainHigh);
          if (reliefDrawing && reliefDrawing.peak[terrainY * reliefDrawing.width + terrainX] === 1
              && (!belts || beltLookHere === "snow")
              && colors && colors.map && colors.map.terrain_mountain_peak) {
            colorKey = "terrain_mountain_peak";
          }
        }
        if (hillPronounced) {
          colorKey = resolvePronouncedHillColorKey(colorKey, colors);
        }
        if (beltLookHere && colors && colors.map && colors.map[`terrain_${beltLookHere}`]
            && colorKey !== "terrain_mountain_peak") {
          const beltKey = `terrain_${beltLookHere}`;
          colorKey = beltLookHere === "snow"
            ? beltKey
            : resolveSeasonalTerrainColorKey(seasonalContext, beltLookHere, terrainX, terrainY, beltKey, !firTrees);
        }
        if (colorType === "pasture"
            && terrain === state.terrain
            && isPastureDepleted(state, terrainX, terrainY)) {
          if (colors && colors.map && colors.map.terrain_pasture_depleted) {
            colorKey = "terrain_pasture_depleted";
          }
        }
        let roadDrawn = false;
        if (roadsEnabled && roads.types[y]) {
          const roadType = roads.types[y][x];
          if (roadType) {
            roadDrawn = true;
            if (roadType === "bridge") {
              symbol = roadSpecialSymbols.bridge;
              colorKey =
                colors && colors.map && colors.map.terrain_bridge
                  ? "terrain_bridge"
                  : "terrain_road";
            } else if (roadType === "ford") {
              symbol = roadSpecialSymbols.ford;
              colorKey =
                colors && colors.map && colors.map.terrain_ford
                  ? "terrain_ford"
                  : "terrain_road";
            } else {
              symbol = getRoadSymbol(
                roads,
                roadSymbols,
                x,
                y,
                roadSymbols.horizontal,
              );
              colorKey =
                colors && colors.map && colors.map.terrain_road
                  ? "terrain_road"
                  : null;
            }
          }
        }
        // A cart track or a footpath is drawn like a road (never shaded, animated, rained on or under a ruin) in its
        // own earth colour; at a ford the river shows through.
        const trail = trails && !roadDrawn ? trailCell(trails, terrainX, terrainY) : null;
        if (trail) {
          roadDrawn = true;
          symbol = trail.symbol;
          colorKey = colors && colors.map && colors.map[trail.colorKey]
            ? trail.colorKey
            : colors && colors.map && colors.map.terrain_road ? "terrain_road" : null;
        }
        // A ruin replaces the terrain glyph (crop marks only tint it) in a stone colour mixed into the land's;
        // like roads, never shaded, animated or rained on. Roads and everything drawn later stay on top.
        const ruin = ruins && !roadDrawn ? ruinCell(ruins, terrainX, terrainY) : null;
        if (ruin) {
          const code = colors && colors.enabled !== false ? ruinColorCode(colors, ruin.key, colorKey) : null;
          const glyph = ruin.trace ? cartographyGlyph(cartography, terrainX, terrainY, symbol) : ruin.glyph;
          grid[y][x] = code ? `${code}${glyph}${colors.reset}` : glyph;
          if (ruinLayer) ruinLayer.add(y * width + x);
          continue;
        }
        // Roads are gameplay glyphs: never shaded, never animated.
        const reliefShade = reliefDrawing && !roadDrawn ? reliefDrawing.shade[terrainY * reliefDrawing.width + terrainX] : 0;
        const waterMoving = waterMotion && !roadDrawn && colorKey && !colorKey.includes("_ice")
          && colors.map && colors.map[colorKey] && waterMotion.types.has(type);
        if (waterLayer && !roadDrawn && colorKey && !colorKey.includes("_ice") && colors.map && colors.map[colorKey]
          && waterLayerTypes.has(type)) {
          waterLayer.set(y * width + x, { type, colorKey, symbol });
        }
        const motionFactor = waterMoving ? waterMotionFactor(waterMotion, terrain, type, terrainX, terrainY) : 0;
        const mapped = cartography && !roadDrawn
          ? cartographyCell(cartography, terrainX, terrainY, {
            symbol,
            code: colorKey && colors.map ? colors.map[colorKey] && (waterMoving
              ? waterColorCode(colors.map[colorKey], motionFactor)
              : reliefShade !== 0 ? shadeColorCode(colors.map[colorKey], reliefShade) : colors.map[colorKey]) : null,
            colorKey,
            motion: motionFactor,
            moving: waterMotion ? waterColorCode : null,
            pronounced: hillPronounced,
          })
          : null;
        if (mapped !== null) {
          grid[y][x] = mapped;
        } else if (waterMoving) {
          grid[y][x] = `${waterColorCode(colors.map[colorKey], motionFactor)}${symbol}${colors.reset}`;
        } else if (colorKey && reliefShade !== 0 && colors && colors.enabled !== false && colors.map && colors.map[colorKey]) {
          grid[y][x] = `${shadeColorCode(colors.map[colorKey], reliefShade)}${symbol}${colors.reset}`;
        } else {
          grid[y][x] = colorKey ? applyColor(symbol, colorKey, colors) : symbol;
        }
        if (weatherGround && !roadDrawn && beltLookHere !== "snow") grid[y][x] = groundCell(grid[y][x], type, weatherGround, x, y);
        if (weatherOpen && !roadDrawn) weatherOpen[y * width + x] = 1;
      } else {
        if (underrealmVoidColorKey && colors && colors.map && colors.map[underrealmVoidColorKey]) {
          grid[y][x] = applyColor(underrealmVoidSymbol, underrealmVoidColorKey, colors);
        } else {
          grid[y][x] = underrealmVoidSymbol;
        }
      }
    }
  }

  // Weather is part of the terrain layer: everything drawn later (nodes, buildings, dwarves) stays on top.
  applyWeatherEffects(grid, weatherEffects, weatherOpen, width, height);
  return grid;
}

module.exports = { buildGridBase };
