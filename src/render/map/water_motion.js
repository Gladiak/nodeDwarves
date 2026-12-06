'use strict';

// Water motion (`display.map_animations.water`): rivers shimmer downstream and lakes ripple. Colour only,
// the glyphs never change, so the map clarity contracts hold in every frame. Driven by the presentation
// clock the game loop hands to the renderer (wall-clock milliseconds), never by the simulation tick or any
// random stream; without a clock (map exports, the menu atlas, tests) water is drawn still.

const { foregroundRgb } = require('../colors');

const TWO_PI = Math.PI * 2;

// Clamp a number to [min, max], falling back when it is not finite.
function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

// Water motion settings for this frame, or null when water is drawn still.
function resolveWaterMotion(config, animationMs) {
  const animations = config && config.display && config.display.map_animations;
  if (!animations || animations.enabled === false || !Number.isFinite(animationMs)) return null;
  const water = animations.water || {};
  if (water.enabled === false) return null;
  return {
    seconds: animationMs / 1000,
    amplitude: clampNumber(water.amplitude, 0, 0.5, 0.16),
    steps: Math.max(1, Math.round(clampNumber(water.steps, 1, 20, 4))),
    wavelength: clampNumber(water.wavelength, 1, 100, 7),
    riverSpeed: clampNumber(water.river_speed, 0, 50, 2),
    lakeSpeed: clampNumber(water.lake_speed, 0, 50, 0.6),
    types: new Set(Array.isArray(water.types) ? water.types : ['river', 'lake']),
  };
}

// Downstream distance of every river tile: steps along the river from its sources, the high ends of each
// connected stretch (tiles with a single river neighbour at or above the stretch's median elevation), so
// ripples run with the current and tributaries flow into their main river. Without an elevation layer
// (valley generator) a stretch flows from its first end in map order. Cached per terrain object (pure: the
// terrain types and elevation never change after generation; a new map is a new object).
const flowCache = new WeakMap();
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
function getRiverFlow(terrain) {
  if (flowCache.has(terrain)) return flowCache.get(terrain);
  const { width, height, types } = terrain;
  const size = width * height;
  const elevation = terrain.elevation && terrain.elevation.length === size ? terrain.elevation : null;
  const isRiver = new Uint8Array(size);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) if (types[y] && types[y][x] === 'river') isRiver[y * width + x] = 1;
  }
  const neighbours = (index) => {
    const x = index % width;
    const y = (index - x) / width;
    const out = [];
    for (const [dx, dy] of STEPS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height && isRiver[ny * width + nx]) out.push(ny * width + nx);
    }
    return out;
  };
  const flow = new Float32Array(size).fill(-1);
  const seen = new Uint8Array(size);
  for (let start = 0; start < size; start += 1) {
    if (!isRiver[start] || seen[start]) continue;
    const stretch = [start];
    seen[start] = 1;
    for (let head = 0; head < stretch.length; head += 1) {
      for (const next of neighbours(stretch[head])) {
        if (!seen[next]) { seen[next] = 1; stretch.push(next); }
      }
    }
    const ends = stretch.filter((index) => neighbours(index).length <= 1);
    let sources;
    if (elevation) {
      const heights = stretch.map((index) => elevation[index]).sort((p, q) => p - q);
      const median = heights[heights.length >> 1];
      sources = ends.filter((index) => elevation[index] >= median);
      if (sources.length === 0) {
        sources = [stretch.reduce((best, index) => (elevation[index] > elevation[best] ? index : best), stretch[0])];
      }
    } else {
      sources = [ends.length > 0 ? Math.min(...ends) : stretch[0]];
    }
    const queue = sources.slice();
    for (const index of queue) flow[index] = 0;
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      for (const next of neighbours(current)) {
        if (flow[next] < 0) { flow[next] = flow[current] + 1; queue.push(next); }
      }
    }
  }
  flowCache.set(terrain, flow);
  return flow;
}

// Deterministic per-tile phase jitter in [0, 1) so lake ripples do not read as a regular grid.
function tileJitter(x, y, seed) {
  let h = (Number(seed) >>> 0) ^ Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Brightness change of one water tile in this frame, in [-amplitude, amplitude], quantized to `steps`
// levels per side so neighbouring frames reuse the same few colour codes.
function waterMotionFactor(motion, terrain, type, x, y) {
  if (!motion || !motion.types.has(type)) return 0;
  let wave;
  if (type === 'river') {
    const distance = getRiverFlow(terrain)[y * terrain.width + x];
    wave = Math.sin(TWO_PI * (distance - motion.seconds * motion.riverSpeed) / motion.wavelength);
  } else {
    const t = motion.seconds * motion.lakeSpeed;
    const jitter = tileJitter(x, y, terrain.seed || 0) * 1.2;
    wave = 0.6 * Math.sin(0.55 * x + 0.9 * y - TWO_PI * 0.35 * t + jitter)
      + 0.4 * Math.sin(-0.35 * x + 1.4 * y + TWO_PI * 0.22 * t + 2 * jitter);
  }
  return (Math.round(wave * motion.steps) / motion.steps) * motion.amplitude;
}

// A water colour code lit by `factor`, always as truecolor so a still tile and a lit one share one base
// (basic ANSI blues are approximated by the renderer's RGB table); codes without a colour stay unchanged.
const waterCodeCache = new Map();
function waterColorCode(code, factor) {
  const cacheKey = `${code}|${factor}`;
  if (waterCodeCache.has(cacheKey)) return waterCodeCache.get(cacheKey);
  const rgb = foregroundRgb(code, true);
  const out = rgb
    ? `\u001b[38;2;${rgb.map((v) => Math.min(255, Math.max(0, Math.round(v * (1 + factor))))).join(';')}m`
    : code;
  if (waterCodeCache.size > 1024) waterCodeCache.clear();
  waterCodeCache.set(cacheKey, out);
  return out;
}

module.exports = { resolveWaterMotion, waterMotionFactor, waterColorCode, getRiverFlow };
