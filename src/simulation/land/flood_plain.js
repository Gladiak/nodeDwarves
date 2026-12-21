'use strict';

// The flood plain (REALISM.md R6, `disasters.floods`), pure and RNG-free: the land cells within `plainReach` steps
// (4-neighbour) of the waters that flood (`waters`, the rivers) and less than `riseHeight` above the water they lie
// next to on the elevation layer, each with its rise (land below its water rises less than 0). A flood reaches the
// plain's cells whose rise is below its depth times `riseHeight` (`state.disasters.flood.active.depth`), so a small
// flood covers only the lowest ground. Once the colony has seen a flood (`learn`), or from the start without it, the
// council keeps its houses off the plain (`siting`, `houseGuard`), falling back to the plain when no other site is in
// reach. Read by the floods (`floods.js`), the fields (`agriculture.js`), the houses' siting (`structures.js`), the
// lens and the probe. The plain is cached by the elevation layer and the settings.

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));

// The floods' settings from `disasters.floods`.
function floodSettings(config) {
  const raw = (config && config.disasters && config.disasters.floods) || {};
  return {
    enabled: raw.enabled === true,
    waters: new Set(Array.isArray(raw.waters) ? raw.waters.map(String) : []),
    plainReach: Math.max(1, Math.floor(num(raw.plainReach, 1))),
    riseHeight: Math.max(0, num(raw.riseHeight)),
    seasons: new Set(Array.isArray(raw.seasons) ? raw.seasons.map(String) : []),
    chance: clamp01(raw.chance),
    wetIndex: num(raw.wetIndex),
    wetFactor: Math.max(0, num(raw.wetFactor, 1)),
    minDepth: clamp01(raw.minDepth),
    durationTicks: Math.max(1, Math.floor(num(raw.durationTicks, 1))),
    fieldYield: clamp01(raw.fieldYield),
    silt: Math.max(0, num(raw.silt)),
    siltMax: Math.max(0, num(raw.siltMax)),
    drownRisk: clamp01(raw.drownRisk),
    wadeRisk: clamp01(raw.wadeRisk),
    damage: new Set(Array.isArray(raw.damage) ? raw.damage.map(String) : []),
    granaryLoss: clamp01(raw.granaryLoss),
    siting: raw.siting === true,
    learn: raw.learn === true,
  };
}

const cache = new WeakMap();

// The plain of the current terrain: { rise: Float32Array (Infinity off the plain), cells: count }, or null.
function floodPlain(state, settings) {
  const layers = state && state.mapLayers;
  const types = state && state.terrain && state.terrain.types;
  if (!layers || !layers.elevation || !Array.isArray(types)) return null;
  const key = `${[...settings.waters].join(',')}|${settings.plainReach}|${settings.riseHeight}`;
  let entry = cache.get(layers.elevation);
  if (entry && entry.key === key) return entry.plain;
  const { width, height, elevation } = layers;
  const size = width * height;
  const steps = new Int32Array(size).fill(-1);
  const source = new Float32Array(size);
  const queue = new Int32Array(size);
  let tail = 0;
  for (let y = 0; y < height; y += 1) {
    const row = types[y] || [];
    for (let x = 0; x < width; x += 1) {
      if (!settings.waters.has(row[x])) continue;
      const index = y * width + x;
      steps[index] = 0;
      source[index] = elevation[index];
      queue[tail] = index;
      tail += 1;
    }
  }
  for (let head = 0; head < tail; head += 1) {
    const index = queue[head];
    if (steps[index] >= settings.plainReach) continue;
    const x = index % width;
    const y = (index - x) / width;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (steps[next] >= 0) continue;
      steps[next] = steps[index] + 1;
      source[next] = source[index];
      queue[tail] = next;
      tail += 1;
    }
  }
  const rise = new Float32Array(size).fill(Infinity);
  let cells = 0;
  for (let index = 0; index < size; index += 1) {
    if (steps[index] < 1) continue;
    const x = index % width;
    const type = (types[(index - x) / width] || [])[x];
    if (type === 'river' || type === 'lake' || type === 'sea' || type === 'marsh') continue;
    const height = elevation[index] - source[index];
    if (height >= settings.riseHeight) continue;
    rise[index] = height;
    cells += 1;
  }
  const plain = { width, height, rise, cells };
  cache.set(layers.elevation, { key, plain });
  return plain;
}

// A cell's rise above its water on the plain (Infinity off the plain or without a plain).
function riseAt(plain, x, y) {
  if (!plain || x < 0 || y < 0 || x >= plain.width || y >= plain.height) return Infinity;
  return plain.rise[y * plain.width + x];
}

// The flood under way, or null.
function activeFlood(state) {
  const record = state && state.disasters && state.disasters.flood;
  return record && record.active ? record.active : null;
}

// Whether the flood under way covers a cell (false with the switch off or no flood).
function floodedAt(state, config, x, y, settings = floodSettings(config)) {
  if (!settings.enabled) return false;
  const flood = activeFlood(state);
  if (!flood) return false;
  return riseAt(floodPlain(state, settings), x, y) < num(flood.depth) * settings.riseHeight;
}

// The council's guard for a house's site: a function true on the plain while the siting holds (from the start, or
// once a flood was seen with `learn`), else null.
function houseGuard(state, config) {
  const settings = floodSettings(config);
  if (!settings.enabled || !settings.siting) return null;
  if (settings.learn && !(state.disasters && state.disasters.flood && state.disasters.flood.seen)) return null;
  const plain = floodPlain(state, settings);
  if (!plain || !plain.cells) return null;
  return (x, y) => riseAt(plain, x, y) < Infinity;
}

module.exports = { floodSettings, floodPlain, riseAt, activeFlood, floodedAt, houseGuard };
