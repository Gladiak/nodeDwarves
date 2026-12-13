'use strict';

const { createHash } = require('node:crypto');
const { createTerrain, buildTerrainFromGrid } = require('../../state/terrain');
const { createSessionRandom, withSessionRandom } = require('../../session/session_random');

const WATER = new Set(['river', 'lake', 'water', 'marsh']);
// Share of the footprint that makes a full bar: a site with this much of a resource is already rich in it.
const QUALITY = [
  { id: 'farmland', target: 0.5, weights: { fertile: 1, food: 1, pasture: 0.7, plain: 0.6, grass: 0.6, steppe: 0.3 } },
  { id: 'water', target: 0.08, weights: { river: 1, lake: 1, marsh: 0.5 } },
  { id: 'forest', target: 0.25, weights: { forest: 1 } },
  { id: 'rock', target: 0.2, weights: { stone: 1, mountain: 1, scarp: 1, hill: 0.5 } },
];

function createWorldAtlas(config, seed) {
  const { width = 512, height = 192, gridWidth = 120, gridHeight = 40 } = config.kingdoms.atlas || {};
  const dimensions = [[width, 160, 640], [height, 80, 320], [gridWidth, 40, 240], [gridHeight, 20, 120]];
  if (dimensions.some(([value, min, max]) => !Number.isInteger(value) || value < min || value > max)
      || width < 2 * gridWidth || height < 2 * gridHeight) {
    throw new Error('The atlas must fit two complete colony maps in either direction.');
  }
  // The World map keeps the land cover's altitude zonation (display.terrain.relief.zonation) off until it is
  // measured there (DEVELOPMENT.md open step 10, real biomes): `kingdoms.atlas.zonation` true turns it on.
  const relief = { ...(config.display.terrain.relief || {}) };
  relief.zonation = { ...(relief.zonation || {}), enabled: config.kingdoms.atlas?.zonation === true };
  // Nor the massifs and the woods of the Classic map (E255): `kingdoms.atlas.massifs` and `kingdoms.atlas.woods`.
  relief.massifs = { ...(relief.massifs || {}), enabled: config.kingdoms.atlas?.massifs === true };
  relief.woods = { ...(relief.woods || {}), enabled: config.kingdoms.atlas?.woods === true };
  // Nor the large worlds' rivers (E267, `kingdoms.atlas.density`): the atlas keeps the rivers it was surveyed with.
  relief.density = { ...(relief.density || {}), enabled: config.kingdoms.atlas?.density === true };
  // Nor does it draw the sea as salt water (FISHING.md, E212) until it is measured there: `kingdoms.atlas.sea` true
  // turns it on; the holds keep fishing, salt and coastal water off (`kingdoms.colonyOverrides`).
  const variety = relief.variety || {};
  relief.variety = { ...variety, sea: { ...(variety.sea || {}), terrain: config.kingdoms.atlas?.sea === true } };
  const display = { ...config.display, terrain: { ...config.display.terrain, enabled: true, seed, relief } };
  const runtime = { gridWidth: width, gridHeight: height, mapInset: null };
  const terrain = withSessionRandom(createSessionRandom(seed), () => createTerrain({ ...config, display }, runtime));
  return { seed, width, height, gridWidth, gridHeight, terrain };
}

function atlasSiteBounds(atlas, { x, y }) {
  return { x: x - Math.floor(atlas.gridWidth / 2), y: y - Math.floor(atlas.gridHeight / 2),
    width: atlas.gridWidth, height: atlas.gridHeight };
}

function atlasSiteIssue(atlas, point, locations) {
  if (!Number.isInteger(point?.x) || !Number.isInteger(point.y)) return 'edge';
  const bounds = atlasSiteBounds(atlas, point);
  if (bounds.x < 0 || bounds.y < 0 || bounds.x + bounds.width > atlas.width || bounds.y + bounds.height > atlas.height) {
    return 'edge';
  }
  const { x, y } = point;
  if (WATER.has(atlas.terrain.types[y][x]) || !atlas.terrain.spawnable?.[y]?.[x]) return 'terrain';
  if (locations.some((site) => Math.abs(site.x - x) < bounds.width && Math.abs(site.y - y) < bounds.height)) return 'overlap';
  return null;
}

// Start the cursor near the desired point on land, with stable distance and iteration ties.
function closestAtlasSite(atlas, target, locations) {
  let closest = null;
  let best = Infinity;
  for (let y = Math.floor(atlas.gridHeight / 2); y <= atlas.height - Math.ceil(atlas.gridHeight / 2); y += 1) {
    for (let x = Math.floor(atlas.gridWidth / 2); x <= atlas.width - Math.ceil(atlas.gridWidth / 2); x += 1) {
      const distance = (x - target.x) ** 2 + (y - target.y) ** 2;
      if (distance >= best || atlasSiteIssue(atlas, { x, y }, locations)) continue;
      closest = { x, y };
      best = distance;
    }
  }
  return closest;
}

// Seven hold names in founding order.
const HOLD_NAMES = ['Ironhold', 'Stonepeak', 'Deepforge', 'Greenhall', 'Frostheim', 'Goldvault', 'Bloodstone'];

// Number of holds a World map founds (2-7), from config.
function atlasHoldCount(config) {
  const holds = config.kingdoms?.atlas?.holds ?? 2;
  if (!Number.isInteger(holds) || holds < 2 || holds > HOLD_NAMES.length) {
    throw new Error(`The World map founds 2-${HOLD_NAMES.length} holds.`);
  }
  return holds;
}

// Suggest the next founding site: the second mirrors the first across the map, later ones are the valid
// land tile farthest from every marked site (window-normalized distance, first in scan order on ties).
function suggestAtlasSite(atlas, locations) {
  if (locations.length === 0) {
    return closestAtlasSite(atlas, { x: Math.floor(atlas.width / 3), y: Math.floor(atlas.height / 2) }, []);
  }
  if (locations.length === 1) {
    const [first] = locations;
    return closestAtlasSite(atlas, { x: atlas.width - 1 - first.x, y: atlas.height - 1 - first.y }, locations);
  }
  let best = null;
  let score = -1;
  for (let y = Math.floor(atlas.gridHeight / 2); y <= atlas.height - Math.ceil(atlas.gridHeight / 2); y += 1) {
    for (let x = Math.floor(atlas.gridWidth / 2); x <= atlas.width - Math.ceil(atlas.gridWidth / 2); x += 1) {
      let spacing = Infinity;
      for (const site of locations) {
        spacing = Math.min(spacing, Math.max(Math.abs(site.x - x) / atlas.gridWidth, Math.abs(site.y - y) / atlas.gridHeight));
      }
      if (spacing <= score || atlasSiteIssue(atlas, { x, y }, locations)) continue;
      best = { x, y };
      score = spacing;
    }
  }
  return best;
}

// Fill the remaining founding sites with the suggestions, keeping the marked ones; null if the map is full.
function autoAtlasSites(atlas, count, marked = []) {
  const locations = marked.slice(0, count);
  while (locations.length < count) {
    const next = suggestAtlasSite(atlas, locations);
    if (!next) return null;
    locations.push(next);
  }
  return locations;
}

// Digest of the atlas surface, stored in world saves to refuse a resume on a different generator.
function atlasDigest(atlas) {
  const hash = createHash('sha256');
  hash.update(`${atlas.width}x${atlas.height}:${atlas.gridWidth}x${atlas.gridHeight}:`);
  for (const row of atlas.terrain.types) hash.update(row.join(',')).update(';');
  hash.update(Buffer.from(atlas.terrain.elevation.buffer, atlas.terrain.elevation.byteOffset, atlas.terrain.elevation.byteLength));
  return hash.digest('hex');
}

function buildAtlasPlan(config, seed, controller, locations, scenario = 'balanced') {
  const atlas = createWorldAtlas(config, seed);
  const count = Array.isArray(locations) ? locations.length : 0;
  const valid = count >= 2 && count <= HOLD_NAMES.length
    && locations.every((point, index) => !atlasSiteIssue(atlas, point, locations.slice(0, index)));
  if (!valid) throw new Error(`Choose 2-${HOLD_NAMES.length} land sites with room for separate colony maps.`);
  const sites = locations.map(({ x, y }, index) => ({
    id: `atlas-${x}-${y}`,
    name: HOLD_NAMES[index],
    location: { x, y },
    bounds: atlasSiteBounds(atlas, { x, y }),
    seed: createHash('sha256').update(`atlas-v1:${seed}:${x}:${y}`).digest().readUInt32LE(),
  }));
  return { preset: 'atlas', seed, controller, scenario, gridWidth: atlas.gridWidth, gridHeight: atlas.gridHeight,
    sites, atlas };
}

// The local map is a native-resolution window of the atlas, including its exact water and heights.
function buildAtlasTerrain(config, runtime, atlas, site) {
  const { x, y, width, height } = site.bounds;
  const source = atlas.terrain;
  const types = source.types.slice(y, y + height).map((row) => row.slice(x, x + width));
  const elevation = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const start = (y + row) * source.width + x;
    elevation.set(source.elevation.subarray(start, start + width), row * width);
  }
  return buildTerrainFromGrid(config, runtime, { seed: site.seed, types, elevation });
}

// What the ground of a footprint offers: each resource's share of the window and its bar (share over target);
// read by the site picker and by the neighbours' land (neighbour.js).
function siteQuality(atlas, bounds) {
  const counts = {};
  let total = 0;
  for (let y = Math.max(0, bounds.y); y < Math.min(atlas.height, bounds.y + bounds.height); y += 1) {
    const row = atlas.terrain.types[y];
    for (let x = Math.max(0, bounds.x); x < Math.min(atlas.width, bounds.x + bounds.width); x += 1) {
      counts[row[x]] = (counts[row[x]] || 0) + 1;
      total += 1;
    }
  }
  return QUALITY.map(({ id, target, weights }) => {
    const share = total ? Object.entries(weights).reduce((sum, [type, weight]) => sum + (counts[type] || 0) * weight, 0) / total : 0;
    return { id, share, bar: Math.min(1, share / target) };
  });
}

module.exports = {
  HOLD_NAMES, atlasDigest, atlasHoldCount, atlasSiteBounds, autoAtlasSites, createWorldAtlas, atlasSiteIssue, closestAtlasSite,
  suggestAtlasSite, buildAtlasPlan, buildAtlasTerrain, QUALITY, siteQuality,
};
