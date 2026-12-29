'use strict';

// The flood plain (REALISM.md R6, `disasters.floods`), pure and RNG-free: the land cells within `plainReach` steps
// (4-neighbour) of the waters that flood (`waters`, the rivers) and less than `riseHeight` above the water they lie
// next to on the elevation layer, each with its rise (land below its water rises less than 0). A flood reaches the
// plain's cells whose rise is below its depth times `riseHeight` (`state.disasters.flood.active.depth`), so a small
// flood covers only the lowest ground. Once the colony has seen a flood (`learn`), or from the start without it, the
// council keeps its houses off the plain (`siting`, `houseGuard`), falling back to the plain when no other site is in
// reach. Read by the floods (`floods.js`), the fields (`agriculture.js`), the houses' siting (`structures.js`), the
// lens and the probe. The plain is cached by the elevation layer and the settings.
// The great flood (`disasters.floods.great`, E338) gives the floods their weight and the colony its answers: its own
// `fieldYield`, flood seasons with a share of the chance each (`seasons`), and dykes along the bank (the plain's cells
// beside the river). A dyke that held (`active.held`) shuts the water out of its cell: the flood then covers only the
// ground it reaches within `plainReach` steps by another way.

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));

// The floods' settings from `disasters.floods`.
function floodSettings(config) {
  const raw = (config && config.disasters && config.disasters.floods) || {};
  const great = greatSettings(raw.great);
  return {
    great,
    enabled: raw.enabled === true,
    waters: new Set(Array.isArray(raw.waters) ? raw.waters.map(String) : []),
    plainReach: Math.max(1, Math.floor(num(raw.plainReach, 1))),
    riseHeight: Math.max(0, num(raw.riseHeight)),
    seasons: new Set(great.enabled ? Object.keys(great.seasons) : (Array.isArray(raw.seasons) ? raw.seasons.map(String) : [])),
    chance: clamp01(raw.chance),
    wetIndex: num(raw.wetIndex),
    wetFactor: Math.max(0, num(raw.wetFactor, 1)),
    minDepth: clamp01(raw.minDepth),
    durationTicks: Math.max(1, Math.floor(num(raw.durationTicks, 1))),
    fieldYield: clamp01(great.enabled ? great.fieldYield : raw.fieldYield),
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

// The great flood's settings (`disasters.floods.great`).
function greatSettings(raw = {}) {
  const dykes = raw.dykes || {};
  return {
    enabled: raw.enabled === true,
    fieldYield: clamp01(raw.fieldYield),
    seasons: raw.seasons && typeof raw.seasons === 'object' ? raw.seasons : {},
    warnTicks: Math.max(0, Math.floor(num(raw.warnTicks))),
    bridgeLoss: clamp01(raw.bridgeLoss),
    hayLoss: clamp01(raw.hayLoss),
    carryTicks: Math.max(1, num(raw.carryTicks, 1)),
    dykes: {
      enabled: raw.enabled === true && dykes.enabled === true,
      seasons: new Set(Array.isArray(dykes.seasons) ? dykes.seasons.map(String) : []),
      holds: clamp01(dykes.holds),
      raiseTicks: Math.max(1, num(dykes.raiseTicks, 1)),
      repairTicks: Math.max(1, num(dykes.repairTicks, 1)),
      repairBelow: clamp01(dykes.repairBelow),
      decayPerYear: clamp01(dykes.decayPerYear),
      crew: Math.max(0, Math.floor(num(dykes.crew))),
    },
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
  const bank = new Uint8Array(size);
  let cells = 0;
  for (let index = 0; index < size; index += 1) {
    if (steps[index] < 1) continue;
    const x = index % width;
    const type = (types[(index - x) / width] || [])[x];
    if (type === 'river' || type === 'lake' || type === 'sea' || type === 'marsh') continue;
    const height = elevation[index] - source[index];
    if (height >= settings.riseHeight) continue;
    rise[index] = height;
    if (steps[index] === 1) bank[index] = 1;
    cells += 1;
  }
  const plain = { width, height, rise, bank, cells, steps };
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
  const plain = floodPlain(state, settings);
  return riseAt(plain, x, y) < num(flood.depth) * settings.riseHeight && reachedPastDykes(plain, settings, flood, x, y);
}

const reached = new WeakMap();

// Whether the water reaches a cell of the plain past the dykes that held: walked from the river as the plain was, no
// step onto a held cell. Always with no dyke held. Cached by the flood's record.
function reachedPastDykes(plain, settings, flood, x, y) {
  if (!plain || !Array.isArray(flood.held) || !flood.held.length) return true;
  let entry = reached.get(flood);
  if (!entry || entry.plain !== plain || entry.held !== flood.held) {
    entry = { plain, held: flood.held, open: walkPastDykes(plain, settings, new Set(flood.held)) };
    reached.set(flood, entry);
  }
  return entry.open[y * plain.width + x] === 1;
}

function walkPastDykes(plain, settings, held) {
  const { width, height, steps } = plain;
  const open = new Uint8Array(width * height);
  let front = [];
  for (let index = 0; index < steps.length; index += 1) if (steps[index] === 0) { open[index] = 1; front.push(index); }
  for (let step = 0; step < settings.plainReach; step += 1) {
    const next = [];
    for (const index of front) {
      for (const other of neighbours(plain, index)) {
        if (open[other] || held.has(other)) continue;
        open[other] = 1;
        next.push(other);
      }
    }
    front = next;
  }
  return open;
}

// The cells beside a cell, inside the map.
function neighbours({ width, height }, index) {
  const x = index % width;
  const out = [];
  if (x + 1 < width) out.push(index + 1);
  if (x > 0) out.push(index - 1);
  if (index + width < width * height) out.push(index + width);
  if (index >= width) out.push(index - width);
  return out;
}

// The bank cells the water must cross to reach a cell of the plain: the ones a dyke must stand on to keep it dry.
function banksBefore(plain, settings, x, y) {
  const start = y * plain.width + x;
  const seen = new Set([start]);
  const banks = [];
  let front = [start];
  for (let step = 0; step < settings.plainReach && front.length; step += 1) {
    const next = [];
    for (const index of front) {
      if (plain.steps[index] === 1) banks.push(index);
      for (const other of neighbours(plain, index)) {
        if (seen.has(other) || plain.steps[other] === 0) continue;
        seen.add(other);
        next.push(other);
      }
    }
    front = next;
  }
  return banks;
}

// The condition of the dyke on a cell, 0 to 1 (0 without one).
function dykeAt(state, plain, x, y) {
  const dykes = state && state.disasters && state.disasters.flood && state.disasters.flood.dykes;
  return dykes && plain ? num(dykes[y * plain.width + x]) : 0;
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

module.exports = { floodSettings, floodPlain, riseAt, activeFlood, floodedAt, houseGuard, banksBefore, dykeAt };
