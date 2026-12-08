"use strict";

const { normalizeReliefSettings } = require("./relief");

// The sea as salt water (FISHING.md 5.1, stage 0; `display.terrain.relief.variety.sea.terrain`, off until measured).
// On a coast world the generator's sea (lake cells under `relief.seaMask`) becomes the terrain type `sea`, together
// with the lakes that touch it (lagoons). Its depth grows with the display steps from the shore (`depthPerStep`
// metres a step, a gently shelving coast, up to `maxDepth`); cells deeper than a dwarf can wade (`wadeDepth`) are not
// walked; the rivers and marshes within `estuaryReach` cells of the sea along their water are brackish (the tidal
// reach), kept in `terrain.brackish` and never drunk. Pure on the terrain and the settings, no random draw; with the
// switch off nothing changes.

const SEA = "sea";
// Display steps: a row is two columns across (the relief generator's aspect).
const ROW_STEPS = 2;
const ESTUARY_TYPES = new Set(["river", "marsh"]);

const SEA_DEFAULTS = normalizeReliefSettings({}).variety.sea;

// The sea settings of `display.terrain.relief` (`variety.sea` over the generator's defaults). `wadeDelay` is the
// extra ticks a step into the shallow sea costs; it applies only with the sea on, so a game without it keeps the
// movement table it had.
function seaSettings(reliefConfig) {
  const variety = reliefConfig && reliefConfig.variety;
  const raw = { ...SEA_DEFAULTS, ...((variety && variety.sea) || {}) };
  const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  return {
    terrain: raw.terrain === true,
    estuaryReach: Math.max(0, Math.floor(num(raw.estuaryReach, 3))),
    depthPerStep: Math.max(0, num(raw.depthPerStep, 0.5)),
    maxDepth: Math.max(0, num(raw.maxDepth, 30)),
    wadeDepth: Math.max(0, num(raw.wadeDepth, 1)),
    wadeDelay: Math.max(0, Math.floor(num(raw.wadeDelay, 2))),
    midDepth: Math.max(0, num(raw.midDepth, 6)),
  };
}

// The sea settings of a game's config.
function seaSettingsOf(config) {
  const terrain = (config && config.display && config.display.terrain) || {};
  return seaSettings(terrain.relief);
}

// Write the sea into a freshly generated coast world: the masked lake cells and every lake touching them become
// `sea` (in `types` and `baseTypes`); returns the brackish cells (indexes y * width + x, ascending), or null on a
// world without sea (left untouched, so it stays the same world).
function applySeaTerrain(types, baseTypes, seaMask, settings) {
  const height = types.length;
  const width = height ? types[0].length : 0;
  const queue = [];
  for (let i = 0; i < width * height; i += 1) {
    if (seaMask[i] && types[(i / width) | 0][i % width] === "lake") queue.push(i);
  }
  if (queue.length === 0) return null;
  const relabel = (i) => {
    const x = i % width;
    const y = (i / width) | 0;
    types[y][x] = SEA;
    if (baseTypes && baseTypes[y]) baseTypes[y][x] = SEA;
  };
  for (const i of queue) relabel(i);
  // Lagoons: lakes reached from the sea through lake cells are the sea's own water.
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    for (const j of neighbours(i, width, height)) {
      if (types[(j / width) | 0][j % width] !== "lake") continue;
      relabel(j);
      queue.push(j);
    }
  }
  return { brackish: estuaryCells(types, settings.estuaryReach) };
}

// River and marsh cells within `reach` cells of the sea, walking along the water from the sea (4-connected).
function estuaryCells(types, reach) {
  const height = types.length;
  const width = height ? types[0].length : 0;
  if (reach <= 0) return [];
  const steps = new Int32Array(width * height).fill(-1);
  const queue = [];
  for (let i = 0; i < width * height; i += 1) {
    if (types[(i / width) | 0][i % width] === SEA) { steps[i] = 0; queue.push(i); }
  }
  const cells = [];
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    if (steps[i] >= reach) continue;
    for (const j of neighbours(i, width, height)) {
      if (steps[j] >= 0 || !ESTUARY_TYPES.has(types[(j / width) | 0][j % width])) continue;
      steps[j] = steps[i] + 1;
      cells.push(j);
      queue.push(j);
    }
  }
  return cells.sort((a, b) => a - b);
}

// The 4-neighbours of cell `i` inside the map.
function neighbours(i, width, height) {
  const x = i % width;
  const y = (i / width) | 0;
  const out = [];
  if (x > 0) out.push(i - 1);
  if (x < width - 1) out.push(i + 1);
  if (y > 0) out.push(i - width);
  if (y < height - 1) out.push(i + width);
  return out;
}

// Display steps from the nearest cell that is not sea, for every sea cell (1 across, 2 down; 0 off the sea).
function shoreSteps(types) {
  const height = types.length;
  const width = height ? types[0].length : 0;
  const steps = new Int32Array(width * height).fill(-1);
  const buckets = [[]];
  for (let i = 0; i < width * height; i += 1) {
    if (types[(i / width) | 0][i % width] !== SEA) { steps[i] = 0; buckets[0].push(i); }
  }
  for (let d = 0; d < buckets.length; d += 1) {
    const bucket = buckets[d];
    if (!bucket) continue;
    for (const i of bucket) {
      if (steps[i] !== d) continue;
      const x = i % width;
      for (const j of neighbours(i, width, height)) {
        if (types[(j / width) | 0][j % width] !== SEA) continue;
        const next = d + (j % width !== x ? 1 : ROW_STEPS);
        if (steps[j] >= 0 && steps[j] <= next) continue;
        steps[j] = next;
        (buckets[next] || (buckets[next] = [])).push(j);
      }
    }
  }
  for (let i = 0; i < steps.length; i += 1) if (steps[i] < 0) steps[i] = 0;
  return steps;
}

// Depth in metres of every cell (0 off the sea), cached by the terrain's type grid and the settings: the sea's cells
// never change during a game, so the depths of a grid stay valid however its land changes.
const DEPTH_CACHE = new WeakMap();
function seaDepths(types, settings) {
  const key = `${settings.depthPerStep}:${settings.maxDepth}`;
  const hit = DEPTH_CACHE.get(types);
  if (hit && hit.key === key) return hit.depth;
  const steps = shoreSteps(types);
  const depth = new Float32Array(steps.length);
  for (let i = 0; i < steps.length; i += 1) {
    if (steps[i] > 0) depth[i] = Math.min(settings.maxDepth, steps[i] * settings.depthPerStep);
  }
  DEPTH_CACHE.set(types, { key, depth });
  return depth;
}

// How each sea cell is drawn (look C, chosen by the user): 1 surf (shallows touching land), 2 shallows (wadeable),
// 3 open water (to `midDepth`), 4 deep sea; 0 off the sea. Cached like the depths.
const LOOK_CACHE = new WeakMap();
const LOOK_KEYS = [null, "terrain_sea_surf", "terrain_sea_shallow", "terrain_sea", "terrain_sea_deep"];
function seaLooks(types, settings) {
  const key = `${settings.depthPerStep}:${settings.maxDepth}:${settings.wadeDepth}:${settings.midDepth}`;
  const hit = LOOK_CACHE.get(types);
  if (hit && hit.key === key) return hit.looks;
  const height = types.length;
  const width = height ? types[0].length : 0;
  const depth = seaDepths(types, settings);
  const looks = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (types[y][x] !== SEA) continue;
      const d = depth[y * width + x];
      if (d > settings.midDepth) { looks[y * width + x] = 4; continue; }
      if (d > settings.wadeDepth) { looks[y * width + x] = 3; continue; }
      const land = (x > 0 && types[y][x - 1] !== SEA) || (x < width - 1 && types[y][x + 1] !== SEA)
        || (y > 0 && types[y - 1][x] !== SEA) || (y < height - 1 && types[y + 1][x] !== SEA);
      looks[y * width + x] = land ? 1 : 2;
    }
  }
  LOOK_CACHE.set(types, { key, looks });
  return looks;
}

// The colour key of a sea cell for the map (its look), or null off the sea.
function seaColorKey(terrain, config, x, y) {
  if (!terrain || !terrain.types || !terrain.types[y] || terrain.types[y][x] !== SEA) return null;
  return LOOK_KEYS[seaLooks(terrain.types, seaSettingsOf(config))[y * terrain.width + x]] || "terrain_sea";
}

// Make the sea deeper than a dwarf can wade unwalkable.
function markDeepSea(walkable, types, settings) {
  const width = types.length ? types[0].length : 0;
  const depth = seaDepths(types, settings);
  for (let y = 0; y < types.length; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (types[y][x] === SEA && depth[y * width + x] > settings.wadeDepth) walkable[y][x] = false;
    }
  }
}

// Whether the terrain cell is brackish water (a river or marsh cell in the sea's tidal reach).
const BRACKISH_SETS = new WeakMap();
function isBrackishCell(terrain, x, y) {
  const list = terrain && terrain.brackish;
  if (!Array.isArray(list) || list.length === 0) return false;
  let set = BRACKISH_SETS.get(list);
  if (!set) { set = new Set(list); BRACKISH_SETS.set(list, set); }
  return set.has(y * terrain.width + x);
}

// The water of a cell for the lens and the legend: 'sea', 'brackish', 'fresh' (rivers, lakes, marshes) or null.
function salinityAt(terrain, x, y) {
  const type = terrain && terrain.types && terrain.types[y] ? terrain.types[y][x] : null;
  if (type === SEA) return "sea";
  if (type !== "river" && type !== "lake" && type !== "marsh") return null;
  return isBrackishCell(terrain, x, y) ? "brackish" : "fresh";
}

// The terrain glyph of a type: the sea keeps the lake's glyph unless the table gives it one.
function terrainGlyph(symbols, type) {
  if (!symbols || !type) return undefined;
  return symbols[type] || (type === SEA ? symbols.lake : undefined);
}

// Depth in whole metres of a sea cell (null off the sea).
function seaDepthAt(terrain, config, x, y) {
  if (!terrain || !terrain.types || !terrain.types[y] || terrain.types[y][x] !== SEA) return null;
  const depth = seaDepths(terrain.types, seaSettingsOf(config))[y * terrain.width + x];
  return Math.max(1, Math.round(depth));
}

module.exports = {
  SEA, seaSettings, seaSettingsOf, applySeaTerrain, estuaryCells, shoreSteps, seaDepths, markDeepSea,
  isBrackishCell, salinityAt, seaDepthAt, terrainGlyph, seaLooks, seaColorKey,
};
