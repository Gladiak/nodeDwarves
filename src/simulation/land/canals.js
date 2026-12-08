'use strict';

// Irrigation canals (STRATEGY.md G1 V2). With `canals.enabled` (needs agriculture): when the colony's
// fields are dry on average, a canal project is planned from a river, lake or existing canal towards
// the driest fertile ground within farming reach (shortest diggable path, at most `maxLength` tiles).
// Tiles are dug one after the other outwards from the water as v2 tasks (`dig`), so each seed shows where
// the colony reshaped its land. A canal tile raises irrigation around it (agriculture
// `refreshIrrigation`); its condition wears by `decayPerYear` and builders repair it (`repair` tasks)
// below `repairBelow`; a canal at condition 0 irrigates nothing. RNG-free.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { createStructure, getVillageCenter, isBuildableCell } = require('../economy/structures');
const { hasInputs, consumeInputs } = require('../economy/resources');
const { getAgricultureSettings, refreshIrrigation, waterFactor, fields } = require('./agriculture');
const { isBrackishCell } = require('../../state/sea');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const WATER = new Set(['river', 'lake', 'marsh']);

function getCanalSettings(config) {
  const raw = (config && config.canals) || {};
  return {
    enabled: raw.enabled === true && getAgricultureSettings(config).enabled,
    planInterval: Math.max(1, num(raw.planIntervalTicks, 200)),
    minFields: Math.max(0, num(raw.minFields, 12)),
    dryBelow: Math.max(0, num(raw.dryBelow, 0.75)),
    maxLength: Math.max(1, Math.floor(num(raw.maxLength, 12))),
    maxTiles: Math.max(0, Math.floor(num(raw.maxTiles, 80))),
    digTicks: Math.max(1, num(raw.digTicks, 30)),
    digCost: raw.digCost || { stone: 1 },
    radius: Math.max(0, Math.floor(num(raw.radius, 2))),
    decayPerYear: Math.max(0, num(raw.decayPerYear, 0.1)),
    repairBelow: Math.max(0, num(raw.repairBelow, 0.6)),
    repairTicks: Math.max(1, num(raw.repairTicks, 15)),
    minGain: Math.max(0, num(raw.minGain, 2.5)),
    diggable: new Set(Array.isArray(raw.diggableTerrain) ? raw.diggableTerrain : ['plain', 'fertile', 'pasture', 'food', 'forest']),
  };
}

function canalTiles(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'canal');
}

function ensureCanalState(state) {
  if (!state.canals || typeof state.canals !== 'object') {
    state.canals = { project: null, lastYearDecay: null, stats: { projects: 0, dug: 0, repaired: 0 } };
  }
  return state.canals;
}

function isWaterOrCanal(state, canalSet, x, y) {
  const type = state.terrain.types[y] && state.terrain.types[y][x];
  return isFreshWater(state, x, y, type) || canalSet.has(`${x},${y}`);
}

// Fresh water a canal may draw from: brackish water (the rivers' tidal reach by the sea) would salt the fields.
function isFreshWater(state, x, y, type) {
  return WATER.has(type) && !isBrackishCell(state.terrain, x, y);
}

// Value of irrigating around (x, y): fertility x missing water of the farmable tiles within `radius`.
function irrigationValue(state, settings, agri, x, y) {
  const layers = state.mapLayers;
  let value = 0;
  for (let dy = -settings.radius; dy <= settings.radius; dy += 1) {
    for (let dx = -settings.radius; dx <= settings.radius; dx += 1) {
      if (Math.abs(dx) + Math.abs(dy) > settings.radius) continue;
      const tx = x + dx; const ty = y + dy;
      if (tx < 0 || ty < 0 || tx >= layers.width || ty >= layers.height) continue;
      if (!agri.allowedTerrain.has(state.terrain.types[ty][tx])) continue;
      const index = ty * layers.width + tx;
      value += layers.fertility[index] * (1 - waterFactor(agri, layers.irrigation[index]));
    }
  }
  return value;
}

// Best canal reachable from water or an existing canal: breadth-first search outwards over diggable
// buildable tiles (at most `maxLength` deep, within farming reach of a settlement), scoring each reached
// tile by the irrigation it would bring minus a small cost per tile; returns the tiles in digging order
// (from the water end outwards), or null.
function planBestCanal(state, runtime, settings, agri) {
  const layers = state.mapLayers;
  const { width, height } = layers;
  const canalSet = new Set(canalTiles(state).map((canal) => `${canal.x},${canal.y}`));
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((village) => village.center).filter(Boolean)
    : [getVillageCenter(state, runtime)].filter(Boolean);
  const reach = Math.floor(agri.farmRadius);
  const inReach = (x, y) => centers.some((c) => Math.abs(x - c.x) + Math.abs(y - c.y) <= reach);
  const diggable = (x, y) => settings.diggable.has(state.terrain.types[y][x]) && isBuildableCell(state, runtime, x, y, 'canal');
  // Thin lines: a new tile may touch at most one existing canal tile (where it branches off).
  const canalNeighbours = (x, y) => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]
    .filter(([nx, ny]) => canalSet.has(`${nx},${ny}`)).length;
  // Spacing: past the first two tiles after a branch, no existing canal within 2 tiles.
  const canalNear = (x, y) => {
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      if (Math.abs(dx) + Math.abs(dy) <= 2 && canalSet.has(`${x + dx},${y + dy}`)) return true;
    }
    return false;
  };
  const previous = new Int32Array(width * height).fill(-2);
  const depth = new Int16Array(width * height).fill(-1);
  const queue = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!diggable(x, y) || !inReach(x, y) || canalNeighbours(x, y) > 1) continue;
      // Canals start from water or extend from the tip of an existing canal (a canal tile with at most one
      // canal neighbour), never from the middle of one: lines and trees, not bands.
      const touches = [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]
        .some(([nx, ny]) => nx >= 0 && ny >= 0 && nx < width && ny < height
          && (isFreshWater(state, nx, ny, state.terrain.types[ny][nx]) || (canalSet.has(`${nx},${ny}`) && canalNeighbours(nx, ny) <= 1)));
      if (!touches) continue;
      const index = y * width + x;
      depth[index] = 1;
      previous[index] = -1;
      queue.push(index);
    }
  }
  let best = -1;
  let bestScore = 0;
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const x = index % width; const y = (index - x) / width;
    const score = irrigationValue(state, settings, agri, x, y) - 0.05 * depth[index];
    if (score > bestScore || (score === bestScore && best >= 0 && index < best)) { bestScore = score; best = index; }
    if (depth[index] >= settings.maxLength) continue;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (depth[next] !== -1 || !diggable(nx, ny) || !inReach(nx, ny) || canalNeighbours(nx, ny) > 0) continue;
      if (depth[index] >= 2 && canalNear(nx, ny)) continue;
      depth[next] = depth[index] + 1;
      previous[next] = index;
      queue.push(next);
    }
  }
  if (best < 0 || bestScore < settings.minGain) return null;
  const path = [];
  for (let at = best; at >= 0; at = previous[at]) path.push({ x: at % width, y: Math.floor(at / width) });
  return path.reverse();
}

// Plan a project when the fields are dry on average and no project is running.
function planCanal(state, config, runtime, settings) {
  const record = ensureCanalState(state);
  if (record.project) return;
  const agri = getAgricultureSettings(config);
  const current = fields(state);
  if (current.length < settings.minFields) return;
  if (canalTiles(state).length >= settings.maxTiles) return;
  const layers = state.mapLayers;
  let wet = 0;
  for (const field of current) wet += waterFactor(agri, layers.irrigation[field.y * layers.width + field.x]);
  if (wet / current.length >= settings.dryBelow) return;
  const path = planBestCanal(state, runtime, settings, agri);
  if (!path || !path.length) return;
  record.project = { tiles: path.slice(0, Math.max(0, settings.maxTiles - canalTiles(state).length)), next: 0 };
  record.stats.projects += 1;
}

// Yearly wear of every canal tile (at the start of each spring).
function decayCanals(state, config, settings) {
  const record = ensureCanalState(state);
  const year = Math.floor(Math.max(0, Number(state.tick || 0) - 1) / (num(config.seasons && config.seasons.durationTicks, 200) * 4));
  if (record.lastYearDecay === year) return false;
  record.lastYearDecay = year;
  let changed = false;
  for (const canal of canalTiles(state)) {
    const before = num(canal.condition, 1);
    canal.condition = Math.max(0, before - settings.decayPerYear);
    changed = changed || canal.condition !== before;
  }
  return changed;
}

function updateCanals(state, config, runtime) {
  const settings = getCanalSettings(config);
  if (!settings.enabled || !state.mapLayers) return;
  const record = ensureCanalState(state);
  if (state.season && state.season.name === 'spring' && decayCanals(state, config, settings)) refreshIrrigation(state, config);
  if (record.project && record.project.next >= record.project.tiles.length) record.project = null;
  if (Number(state.tick || 0) % settings.planInterval === 0) planCanal(state, config, runtime, settings);
}

registerTaskProvider({
  name: 'canal',
  demand(state, config) {
    const settings = getCanalSettings(config);
    if (!settings.enabled) return [];
    const out = [];
    const record = ensureCanalState(state);
    const project = record.project;
    if (project && project.next < project.tiles.length && (!Object.keys(settings.digCost).length || hasInputs(state.stockpile, settings.digCost))) {
      const tile = project.tiles[project.next];
      out.push({ key: `dig:${tile.x},${tile.y}`, target: tile, workTicks: settings.digTicks, priority: 1, data: { action: 'dig', tile } });
    }
    for (const canal of canalTiles(state)) {
      if (num(canal.condition, 1) < settings.repairBelow) {
        out.push({ key: `repair:${canal.id}`, target: { x: canal.x, y: canal.y }, workTicks: settings.repairTicks, priority: 1, data: { action: 'repair', canalId: canal.id } });
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.action === 'repair') {
      const canal = canalTiles(state).find((entry) => entry.id === job.data.canalId);
      return canal ? { x: canal.x, y: canal.y } : null;
    }
    const project = ensureCanalState(state).project;
    const tile = project && project.tiles[project.next];
    return tile && tile.x === job.data.tile.x && tile.y === job.data.tile.y ? tile : null;
  },
  // The dwarf stands next to the tile it digs; walking onto it is fine (canals are crossed by fords).
  complete(state, config, job, dwarf, runtime) {
    const settings = getCanalSettings(config);
    const record = ensureCanalState(state);
    if (job.data.action === 'repair') {
      const canal = canalTiles(state).find((entry) => entry.id === job.data.canalId);
      if (canal) {
        canal.condition = 1;
        record.stats.repaired += 1;
        refreshIrrigation(state, config);
      }
      return;
    }
    const project = record.project;
    if (!project) return;
    const tile = project.tiles[project.next];
    if (!tile || tile.x !== job.data.tile.x || tile.y !== job.data.tile.y) return;
    project.next += 1;
    if (!isBuildableCell(state, runtime, tile.x, tile.y, 'canal')) {
      record.project = null;
      return;
    }
    if (Object.keys(settings.digCost).length) {
      if (!hasInputs(state.stockpile, settings.digCost)) { project.next -= 1; return; }
      consumeInputs(state.stockpile, settings.digCost);
    }
    const canal = createStructure(state, config, 'canal', tile.x, tile.y);
    canal.condition = 1;
    state.structures.push(canal);
    record.stats.dug += 1;
    refreshIrrigation(state, config);
  },
});

module.exports = { getCanalSettings, updateCanals, canalTiles };
