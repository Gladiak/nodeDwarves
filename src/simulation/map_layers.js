'use strict';

// Map layers (STRATEGY.md G1 V0d): per-tile quantities of game v2 stored as flat typed arrays
// (index = y * width + x) in `state.mapLayers`, built from the terrain and rebuilt whenever the terrain
// is replaced (new size, new cycle map). V0 fills the static layers (elevation kept from terrain
// generation, distance to the nearest river or lake); the dynamic ones (fertility, irrigation, forest
// density, herd-route weight, pasture capacity) are allocated here and owned by their systems (V1-V12),
// which update them on intervals, never with a full scan every tick. Disabled by default
// (`simulation.mapLayers.enabled`): no state is added and the game is bit-identical.

const LAYERS_VERSION = 1;
const DYNAMIC_FLOAT_LAYERS = ['fertility', 'irrigation', 'forest', 'routeWeight', 'pastureCapacity'];
const WATER_TYPES = new Set(['river', 'lake', 'marsh']);
const FAR = 65535;

function mapLayersEnabled(config) {
  const raw = config && config.simulation && config.simulation.mapLayers;
  return Boolean(raw && raw.enabled === true);
}

function terrainKey(terrain) {
  return terrain ? `${terrain.seed}:${terrain.width}x${terrain.height}` : null;
}

// Breadth-first distance (4-neighbour steps) from every tile to the nearest river or lake tile.
function buildWaterDistance(terrain) {
  const { width, height, types } = terrain;
  const distance = new Uint16Array(width * height).fill(FAR);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (WATER_TYPES.has(types[y][x])) {
        distance[y * width + x] = 0;
        queue[tail] = y * width + x;
        tail += 1;
      }
    }
  }
  while (head < tail) {
    const index = queue[head];
    head += 1;
    const x = index % width;
    const y = (index - x) / width;
    const next = distance[index] + 1;
    const visit = (nx, ny) => {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
      const target = ny * width + nx;
      if (distance[target] <= next) return;
      distance[target] = next;
      queue[tail] = target;
      tail += 1;
    };
    visit(x + 1, y); visit(x - 1, y); visit(x, y + 1); visit(x, y - 1);
  }
  return distance;
}

// Build the layers for the current terrain (static layers filled, dynamic ones zeroed).
function buildMapLayers(terrain) {
  const size = terrain.width * terrain.height;
  const elevation = new Float32Array(size);
  if (terrain.elevation && terrain.elevation.length === size) {
    elevation.set(terrain.elevation);
  }
  const layers = {
    version: LAYERS_VERSION,
    terrainKey: terrainKey(terrain),
    width: terrain.width,
    height: terrain.height,
    elevation,
    waterDistance: buildWaterDistance(terrain),
  };
  for (const name of DYNAMIC_FLOAT_LAYERS) {
    layers[name] = new Float32Array(size);
  }
  return layers;
}

// Make sure `state.mapLayers` matches the current terrain; returns the layers or null when disabled.
function ensureMapLayers(state, config) {
  if (!mapLayersEnabled(config) || !state || !state.terrain) {
    return null;
  }
  const current = state.mapLayers;
  if (current && current.version === LAYERS_VERSION && current.terrainKey === terrainKey(state.terrain)
      && current.width === state.terrain.width && current.height === state.terrain.height) {
    return current;
  }
  state.mapLayers = buildMapLayers(state.terrain);
  return state.mapLayers;
}

// Read one layer value at (x, y); 0 outside the map or when the layer is missing.
function getLayerValue(state, name, x, y) {
  const layers = state && state.mapLayers;
  if (!layers || !layers[name] || x < 0 || y < 0 || x >= layers.width || y >= layers.height) {
    return 0;
  }
  return layers[name][Math.floor(y) * layers.width + Math.floor(x)];
}

// Year number (1-based) of a tick: a pure helper so no year counter needs to live in state (V0e).
function getYear(tick, config) {
  const seasons = (config && config.seasons) || {};
  const yearTicks = Math.max(1, Number(seasons.durationTicks || 200)
    * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
  return Math.floor(Math.max(0, Number(tick || 0) - 1) / yearTicks) + 1;
}

module.exports = { mapLayersEnabled, ensureMapLayers, getLayerValue, getYear, buildWaterDistance };
