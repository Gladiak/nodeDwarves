'use strict';

// Forest ecology (STRATEGY.md G1 V12). With `ecology.enabled` (needs map layers): every forest tile has a
// density in the forest layer (1 at start); each wood trip from a forest tile lowers it by `logPerTrip`,
// and a tile below the logging floor yields no wood (terrain.js). The floor follows the logging-intensity
// lever (`ecology.logging`: 0 = only thin dense forest, 1 = clear-cut). Forest regrows by `regrowth` each
// season unless the tile is farmed. A tile below `clearedBelow` is cleared land: it shows as such on the
// map and can be farmed (agriculture) with `clearedFertility`. Herd routes lose wild capacity as the
// forest along them thins (hunting reads `getRouteHabitatFactor`). RNG-free.

const { getLeverSetting } = require('../council/levers');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getEcologySettings(config) {
  const raw = (config && config.ecology) || {};
  return {
    enabled: raw.enabled === true && Boolean(config.simulation && config.simulation.mapLayers && config.simulation.mapLayers.enabled === true),
    logPerTrip: Math.max(0, num(raw.logPerTrip, 0.08)),
    regrowth: Math.max(0, num(raw.regrowthPerSeason, 0.04)),
    clearedBelow: Math.max(0, num(raw.clearedBelow, 0.1)),
    clearedFertility: Math.max(0, num(raw.clearedFertility, 0.6)),
    floorLow: Math.max(0, num(raw.loggingFloorLow, 0.5)),
    floorHigh: Math.max(0, num(raw.loggingFloorHigh, 0.02)),
    logging: Math.min(1, Math.max(0, num(raw.logging, 0.5))),
    habitatWeight: Math.min(1, Math.max(0, num(raw.habitatWeight, 0.5))),
    sawmillReach: Math.max(1, Math.floor(num(raw.sawmillReach, 5))),
    campsMin: Math.max(1, Math.floor(num(raw.camps && raw.camps.min, 2))),
    campsMax: Math.max(1, Math.floor(num(raw.camps && raw.camps.max, 6))),
    campMinForest: Math.max(0, num(raw.camps && raw.camps.minForest, 3)),
    campMaxDistance: Math.max(2, Math.floor(num(raw.camps && raw.camps.maxDistance, 20))),
  };
}

function ensureEcologyState(state) {
  if (!state.ecology || typeof state.ecology !== 'object') {
    state.ecology = { season: null, minLog: 0, stats: { trips: 0, cleared: 0 } };
  }
  return state.ecology;
}

function initForest(state) {
  const layers = state.mapLayers;
  if (!layers || layers.ecologyReady) return;
  for (let y = 0; y < layers.height; y += 1) {
    for (let x = 0; x < layers.width; x += 1) {
      layers.forest[y * layers.width + x] = state.terrain.types[y][x] === 'forest' ? 1 : 0;
    }
  }
  layers.ecologyReady = true;
}

function isClearedForest(state, config, x, y, settings = getEcologySettings(config)) {
  const layers = state && state.mapLayers;
  if (!settings.enabled || !layers || !layers.ecologyReady) return false;
  if (state.terrain.types[y] && state.terrain.types[y][x] !== 'forest') return false;
  return layers.forest[y * layers.width + x] < settings.clearedBelow;
}

// A wood trip from a forest tile thins it; a tile that drops below `clearedBelow` becomes farmable.
function recordLogging(state, config, x, y) {
  const settings = getEcologySettings(config);
  const layers = state.mapLayers;
  if (!settings.enabled || !layers || !layers.ecologyReady) return;
  if (state.terrain.types[y] && state.terrain.types[y][x] !== 'forest') return;
  const record = ensureEcologyState(state);
  const index = y * layers.width + x;
  const before = layers.forest[index];
  layers.forest[index] = Math.max(0, before - settings.logPerTrip);
  record.stats.trips += 1;
  if (before >= settings.clearedBelow && layers.forest[index] < settings.clearedBelow) {
    record.stats.cleared += 1;
    if (layers.fertility[index] <= 0) layers.fertility[index] = settings.clearedFertility;
  }
}

// Clear a forest tile at once (agriculture's clearing for a field, `agriculture.clearing`): density 0, the cleared
// fertility, counted as cleared. Returns true when the tile was standing forest before.
function clearForestTile(state, config, x, y) {
  const settings = getEcologySettings(config);
  const layers = state && state.mapLayers;
  if (!settings.enabled || !layers || !layers.ecologyReady) return false;
  if (!state.terrain.types[y] || state.terrain.types[y][x] !== 'forest') return false;
  const record = ensureEcologyState(state);
  const index = y * layers.width + x;
  const standing = layers.forest[index] >= settings.clearedBelow;
  layers.forest[index] = 0;
  if (layers.fertility[index] <= 0) layers.fertility[index] = settings.clearedFertility;
  if (standing) record.stats.cleared += 1;
  return standing;
}

// A logging camp (sawmill) fells the forest around it: produced wood accrues on the camp, and each whole
// unit thins the densest loggable forest tile within `sawmillReach` by `logPerTrip`. Returns the share
// of this tick's output the forest can supply: 1 while loggable forest remains, 0 when it is gone.
function logAroundSawmill(state, config, x0, y0, units, camp = null) {
  const settings = getEcologySettings(config);
  const layers = state && state.mapLayers;
  if (!settings.enabled || !layers || !layers.ecologyReady || !(units > 0)) return 1;
  const record = ensureEcologyState(state);
  const reach = settings.sawmillReach;
  const pickTile = () => {
    let best = -1;
    let bestDensity = record.minLog;
    for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      if (Math.abs(dx) + Math.abs(dy) > reach) continue;
      const x = x0 + dx; const y = y0 + dy;
      if (x < 0 || y < 0 || x >= layers.width || y >= layers.height || state.terrain.types[y][x] !== 'forest') continue;
      const index = y * layers.width + x;
      if (layers.forest[index] > bestDensity) { bestDensity = layers.forest[index]; best = index; }
    }
    return best;
  };
  if (pickTile() < 0) return 0;
  const holder = camp || record;
  holder.logDebt = num(holder.logDebt) + units;
  while (holder.logDebt >= 1) {
    const tile = pickTile();
    if (tile < 0) { holder.logDebt = 0; break; }
    recordLogging(state, config, tile % layers.width, Math.floor(tile / layers.width));
    holder.logDebt -= 1;
  }
  return 1;
}

// Loggable forest (density above the floor) within a camp's reach of (x0, y0).
function loggableAround(state, config, x0, y0) {
  const settings = getEcologySettings(config);
  const layers = state.mapLayers;
  const floor = state.ecology ? num(state.ecology.minLog) : 0;
  let total = 0;
  for (let dy = -settings.sawmillReach; dy <= settings.sawmillReach; dy += 1) for (let dx = -settings.sawmillReach; dx <= settings.sawmillReach; dx += 1) {
    if (Math.abs(dx) + Math.abs(dy) > settings.sawmillReach) continue;
    const x = x0 + dx; const y = y0 + dy;
    if (x < 0 || y < 0 || x >= layers.width || y >= layers.height || state.terrain.types[y][x] !== 'forest') continue;
    total += Math.max(0, layers.forest[y * layers.width + x] - floor);
  }
  return total;
}

// Logging camps (the sawmills of game v2): a new camp is wanted when fewer than `camps.min` camps still
// have loggable forest; it goes on a buildable non-forest tile within `camps.maxDistance` of the village
// centre with the most loggable forest within reach. `isBuildable(x, y)` comes from the caller.
function planLoggingCamp(state, config, center, isBuildable, reserved) {
  const settings = getEcologySettings(config);
  const layers = state.mapLayers;
  if (!settings.enabled || !layers || !layers.ecologyReady || !center) return null;
  const camps = (state.structures || []).filter((s) => s.type === 'sawmill');
  const alive = camps.filter((camp) => loggableAround(state, config, camp.x, camp.y) >= settings.campMinForest).length;
  if (alive >= settings.campsMin) return null;
  if (camps.length >= settings.campsMax) {
    // Every slot is taken by spent camps: the most spent one is abandoned so the camp can move on.
    let worst = null;
    let worstValue = Infinity;
    for (const camp of camps) {
      const value = loggableAround(state, config, camp.x, camp.y);
      if (value < worstValue) { worstValue = value; worst = camp; }
    }
    if (!worst || worstValue >= settings.campMinForest) return null;
    state.structures = state.structures.filter((s) => s !== worst);
    state.jobs = (state.jobs || []).filter((job) => job.structureId !== worst.id);
    for (const dwarf of state.dwarves) if (dwarf.job && dwarf.job.structureId === worst.id) dwarf.job = null;
    ensureEcologyState(state).stats.abandonedCamps = num(ensureEcologyState(state).stats.abandonedCamps) + 1;
  }
  let best = null;
  let bestValue = settings.campMinForest;
  const r = settings.campMaxDistance;
  for (let y = Math.max(0, center.y - r); y <= Math.min(layers.height - 1, center.y + r); y += 1) {
    for (let x = Math.max(0, center.x - r); x <= Math.min(layers.width - 1, center.x + r); x += 1) {
      if (Math.abs(x - center.x) + Math.abs(y - center.y) > r || reserved.has(`${x},${y}`)) continue;
      const type = state.terrain.types[y][x];
      if (type === 'forest' || type === 'fertile' || !isBuildable(x, y)) continue;
      const value = loggableAround(state, config, x, y);
      if (value > bestValue) { bestValue = value; best = { x, y }; }
    }
  }
  return best;
}

// Per tick: the logging floor from the lever; each season, regrowth of unfarmed forest tiles.
function updateEcology(state, config) {
  const settings = getEcologySettings(config);
  if (!settings.enabled || !state.mapLayers) return;
  initForest(state);
  const record = ensureEcologyState(state);
  const logging = Math.min(1, Math.max(0, getLeverSetting(state, 'ecology.logging', settings.logging)));
  record.minLog = settings.floorLow + (settings.floorHigh - settings.floorLow) * logging;
  const season = state.season && state.season.name;
  if (!season || season === record.season) return;
  record.season = season;
  const layers = state.mapLayers;
  const farmed = new Set((state.structures || []).filter((s) => s.type === 'field').map((s) => s.y * layers.width + s.x));
  for (let y = 0; y < layers.height; y += 1) {
    for (let x = 0; x < layers.width; x += 1) {
      if (state.terrain.types[y][x] !== 'forest') continue;
      const index = y * layers.width + x;
      if (farmed.has(index)) continue;
      layers.forest[index] = Math.min(1, layers.forest[index] + settings.regrowth);
    }
  }
}

// Wild capacity factor of a herd route from the forest along it (1 = untouched habitat).
function getRouteHabitatFactor(state, config, route) {
  const settings = getEcologySettings(config);
  const layers = state && state.mapLayers;
  if (!settings.enabled || !layers || !layers.ecologyReady || !route || !Array.isArray(route.path)) return 1;
  let forest = 0;
  let tiles = 0;
  for (const tile of route.path) {
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const x = tile.x + dx; const y = tile.y + dy;
      if (x < 0 || y < 0 || x >= layers.width || y >= layers.height) continue;
      if (state.terrain.types[y][x] !== 'forest') continue;
      tiles += 1;
      forest += layers.forest[y * layers.width + x];
    }
  }
  if (tiles === 0) return 1;
  return 1 - settings.habitatWeight + settings.habitatWeight * (forest / tiles);
}

module.exports = {
  getEcologySettings, isClearedForest, clearForestTile, recordLogging, logAroundSawmill, updateEcology, getRouteHabitatFactor,
  planLoggingCamp, loggableAround,
};
