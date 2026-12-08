'use strict';

// Village shapes (`villages.shape`, off by default): houses fill the cells of a village in the order of a shape of
// its own instead of the Manhattan rings that make every village the same diamond. Each village centre gets a
// profile from the world seed and its place (an integer hash, never `Math.random`): an axis along the open land
// around it (the principal axis of the cells a house could stand on within `axisRadius`, turned a little by the
// hash), an elongation along that axis, a few lobes and a ragged edge (`jitter`). Distances are measured in display
// space (a row is `aspect` columns tall), so a round village looks round. Cells of `avoidTerrain` (water, marsh,
// scarp) take no house. The ordered cell list is a pure function of (seed, centre, the open land around it, map
// size, settings), cached; buildability is checked at call time. With no shaped cell left the caller falls back to the rings.

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const DEFAULTS = {
  aspect: 2,
  elongation: [1, 1.8],
  lobes: [2, 3, 5],
  lobeAmplitude: [0, 0.22],
  axisTurn: 0.35,
  axisRadius: 12,
  jitter: 0.6,
  maxRadius: 30,
  avoidTerrain: ['river', 'lake', 'marsh', 'scarp', 'sea'],
  seedOffset: 7919,
};

// Normalized settings, or null when shapes are off.
function getShapeSettings(config) {
  const raw = config && config.villages && config.villages.shape;
  if (!raw || raw.enabled !== true) return null;
  const range = (key) => (Array.isArray(raw[key]) && raw[key].length === 2 ? raw[key].map(Number) : DEFAULTS[key]);
  return {
    aspect: Math.max(0.5, num(raw.aspect, DEFAULTS.aspect)),
    elongation: range('elongation'),
    lobes: Array.isArray(raw.lobes) && raw.lobes.length ? raw.lobes.map((k) => Math.max(1, Math.floor(num(k, 3)))) : DEFAULTS.lobes,
    lobeAmplitude: range('lobeAmplitude'),
    axisTurn: Math.max(0, num(raw.axisTurn, DEFAULTS.axisTurn)),
    axisRadius: Math.max(2, Math.floor(num(raw.axisRadius, DEFAULTS.axisRadius))),
    jitter: Math.max(0, num(raw.jitter, DEFAULTS.jitter)),
    maxRadius: Math.max(4, Math.floor(num(raw.maxRadius, DEFAULTS.maxRadius))),
    avoidTerrain: Array.isArray(raw.avoidTerrain) ? raw.avoidTerrain.map(String) : DEFAULTS.avoidTerrain,
    seedOffset: Math.floor(num(raw.seedOffset, DEFAULTS.seedOffset)),
  };
}

// Integer hash of (a, b, c) to [0, 1).
function hash(a, b, c) {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function worldSeed(state) {
  const terrain = state && state.terrain;
  return Math.floor(num(terrain && terrain.seed, 0));
}

// The village's profile: axis angle, elongation, lobe count, amplitude and phase.
function villageProfile(state, settings, center, open) {
  const seed = worldSeed(state) + settings.seedOffset;
  const draw = (salt) => hash(center.x * 31 + salt, center.y * 17 - salt, seed + salt * 7);
  // Principal axis of the open land around the centre, in display space.
  let sxx = 0; let syy = 0; let sxy = 0;
  const r = settings.axisRadius;
  for (let dy = -Math.ceil(r / settings.aspect); dy <= Math.ceil(r / settings.aspect); dy += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      const u = dx; const v = dy * settings.aspect;
      if (u * u + v * v > r * r || !open(center.x + dx, center.y + dy)) continue;
      sxx += u * u; syy += v * v; sxy += u * v;
    }
  }
  const landAxis = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const lerp = ([low, high], t) => low + (high - low) * t;
  return {
    axis: landAxis + (draw(1) * 2 - 1) * settings.axisTurn,
    elongation: lerp(settings.elongation, draw(2)),
    lobes: settings.lobes[Math.floor(draw(3) * settings.lobes.length) % settings.lobes.length],
    amplitude: lerp(settings.lobeAmplitude, draw(4)),
    phase: draw(5) * Math.PI * 2,
    seed,
  };
}

const cache = new Map();
const CACHE_LIMIT = 64;

// Cells around the centre in the order houses take them (packed y * width + x). The order is a pure function of
// the profile (seed, the land axis read from the terrain around the centre, the shape draws), the centre, the map
// size and the settings, so the cache key holds the profile's seed and axis: two games with one world seed and
// one centre but other land (scenarios that change the terrain) never share an entry (E191).
function shapedOrder(state, runtime, settings, center, open) {
  const width = runtime.gridWidth;
  const height = runtime.gridHeight;
  const profile = villageProfile(state, settings, center, open);
  const key = `${profile.seed}|${profile.axis}|${center.x},${center.y}|${width}x${height}|${JSON.stringify(settings)}`;
  if (cache.has(key)) return cache.get(key);
  const cos = Math.cos(profile.axis); const sin = Math.sin(profile.axis);
  const cells = [];
  const R = settings.maxRadius;
  const rows = Math.ceil(R / settings.aspect);
  for (let dy = -rows; dy <= rows; dy += 1) {
    for (let dx = -R; dx <= R; dx += 1) {
      const x = center.x + dx; const y = center.y + dy;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const u0 = dx; const v0 = dy * settings.aspect;
      const u = u0 * cos + v0 * sin; const v = -u0 * sin + v0 * cos;
      const radius = Math.hypot(u / profile.elongation, v);
      if (radius > R) continue;
      const angle = Math.atan2(v, u * profile.elongation);
      const lobe = 1 + profile.amplitude * Math.cos(profile.lobes * angle + profile.phase);
      const metric = radius / lobe + settings.jitter * hash(x, y, profile.seed);
      cells.push({ metric, index: y * width + x });
    }
  }
  cells.sort((a, b) => a.metric - b.metric || a.index - b.index);
  const order = Int32Array.from(cells, (cell) => cell.index);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, order);
  return order;
}

// A house cell of the village's shape: the first buildable, unreserved cell not on `avoidTerrain`, or null (shapes
// off or none left, the caller then uses the rings).
function findShapedHouseSpot(state, config, runtime, center, reserved, isBuildable) {
  const settings = getShapeSettings(config);
  if (!settings || !center) return null;
  const types = state.terrain && state.terrain.types;
  if (!types) return null;
  const avoid = new Set(settings.avoidTerrain);
  // The land axis reads the terrain only (never the buildings), so the order is the same after a save is loaded.
  const spawnable = state.terrain.spawnable;
  const open = (x, y) => x >= 0 && y >= 0 && x < runtime.gridWidth && y < runtime.gridHeight
    && types[y] && !avoid.has(types[y][x]) && (!spawnable || !spawnable[y] || Boolean(spawnable[y][x]));
  const order = shapedOrder(state, runtime, settings, center, open);
  const width = runtime.gridWidth;
  for (const index of order) {
    const x = index % width; const y = Math.floor(index / width);
    if (avoid.has(types[y][x]) || (reserved && reserved.has(`${x},${y}`))) continue;
    if (isBuildable(x, y)) return { x, y };
  }
  return null;
}

module.exports = { getShapeSettings, findShapedHouseSpot };
