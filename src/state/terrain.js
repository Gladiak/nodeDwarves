"use strict";

const { clamp } = require("../utils");
const { generateRelief } = require("./relief");
const { seaSettings, applySeaTerrain, markDeepSea, isBrackishCell } = require("./sea");

// Function: createTerrain.
function createTerrain(config, runtime, previousTerrain) {
  const display = (config && config.display) || {};
  const terrainConfig = display.terrain || {};
  if (terrainConfig.enabled === false) {
    return null;
  }

  const width = Math.max(0, Number(runtime.gridWidth || 0));
  const height = Math.max(0, Number(runtime.gridHeight || 0));
  if (width <= 0 || height <= 0) {
    return null;
  }

  const settings = normalizeTerrainSettings(terrainConfig);
  const seed = resolveTerrainSeed(settings.seed, previousTerrain, runtime);
  return createReliefTerrain(runtime, settings, seed, config);
}

// Turn an authored surface into the same terrain contract the local simulation uses.
function buildTerrainFromGrid(config, runtime, { seed, types, elevation }) {
  const { gridWidth: width, gridHeight: height } = runtime;
  const settings = normalizeTerrainSettings(config.display.terrain || {});
  const walkable = buildWalkableMap(types, settings.walkable);
  applyRuntimeInsetMask(walkable, runtime);
  const spawnable = buildSpawnableMap(walkable);
  applyUnbuildableMask(spawnable, types, settings.unbuildable);
  return {
    width, height, seed, types, walkable, spawnable, walkableTypes: settings.walkable,
    symbols: settings.symbols, elevation, generator: 'relief',
  };
}

// Relief generator (src/state/relief.js, E80): archetype worlds with crest ranges, traced rivers, rain
// shadow, marshes, steppe and rock faces; stone, minimum tile guarantees and walkability are added here.
function createReliefTerrain(runtime, settings, seed, config) {
  const width = Math.max(0, Number(runtime.gridWidth || 0));
  const height = Math.max(0, Number(runtime.gridHeight || 0));
  const relief = generateRelief(width, height, seed, settings.relief);
  const { types, baseTypes, heights, waterDistance } = relief;
  const rng = createTerrainRng(seed + 17);
  const fill = settings.fill;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (types[y][x] !== "mountain") continue;
      const noise = fractalNoise(x * fill.stone.noiseScale, y * fill.stone.noiseScale, seed + 99, 3, 0.5, 2.0);
      if (noise > fill.stone.noiseThreshold) types[y][x] = "stone";
    }
  }
  ensureMinimumTerrainTiles(types, baseTypes, heights, waterDistance, settings, rng);
  ensureMinimumRuinSpawnTiles(types, heights, config, rng);
  // The sea as salt water (FISHING.md 5.1, `relief.variety.sea.terrain`): the coast's sea becomes `sea`, its deep
  // water is not walked and the rivers' tidal reach is brackish.
  const sea = relief.seaMask ? seaSettings(settings.relief) : null;
  const salt = sea && sea.terrain ? applySeaTerrain(types, baseTypes, relief.seaMask, sea) : null;
  const walkable = buildWalkableMap(types, settings.walkable);
  if (salt) markDeepSea(walkable, types, sea);
  applyRuntimeInsetMask(walkable, runtime);
  const spawnable = buildSpawnableMap(walkable);
  applyUnbuildableMask(spawnable, types, settings.unbuildable);
  return {
    width,
    height,
    seed,
    types,
    walkable,
    spawnable,
    walkableTypes: settings.walkable,
    symbols: settings.symbols,
    elevation: relief.elevation,
    generator: "relief",
    relief: { archetype: relief.archetype, wind: relief.wind, rivers: relief.rivers },
    ...(salt ? { brackish: salt.brackish } : {}),
  };
}

// Carve runtime map inset cells out of walkable/spawnable simulation space.
function applyRuntimeInsetMask(walkable, runtime) {
  if (!walkable || walkable.length === 0) {
    return;
  }
  const inset = runtime && runtime.mapInset;
  if (!inset || inset.reserveSimulationSpace === false) {
    return;
  }
  const height = walkable.length;
  const width = walkable[0].length || 0;
  if (width <= 0 || height <= 0) {
    return;
  }
  const minX = clamp(Math.floor(Number(inset.x || 0)), 0, width - 1);
  const minY = clamp(Math.floor(Number(inset.y || 0)), 0, height - 1);
  const maxX = clamp(minX + Math.max(0, Math.floor(Number(inset.width || 0))) - 1, minX, width - 1);
  const maxY = clamp(minY + Math.max(0, Math.floor(Number(inset.height || 0))) - 1, minY, height - 1);
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      walkable[y][x] = false;
    }
  }
}

// Ensure a minimum number of spawn tiles for ruins.
function ensureMinimumRuinSpawnTiles(types, heights, config, rng) {
  const ruinsStruct =
    config && config.structures && config.structures.ruins
      ? config.structures.ruins
      : {};
  const ruinsStructCount = Math.max(
    0,
    Math.floor(Number(ruinsStruct.count ?? 0)),
  );
  if (ruinsStructCount <= 0) {
    return;
  }
  const minTiles = Math.max(
    0,
    Math.floor(Number(ruinsStruct.minSpawnTiles ?? 0)),
  );
  if (minTiles <= 0) {
    return;
  }
  const rawAllowed = Array.isArray(ruinsStruct.spawnTerrain)
    ? ruinsStruct.spawnTerrain
    : [];
  const allowedList = rawAllowed.map((entry) => String(entry));
  if (allowedList.length === 0) {
    return;
  }
  const allowedSet = new Set(allowedList);
  let count = 0;
  for (let y = 0; y < types.length; y += 1) {
    for (let x = 0; x < types[y].length; x += 1) {
      if (allowedSet.has(types[y][x])) {
        count += 1;
      }
    }
  }
  if (count >= minTiles) {
    return;
  }
  const avoid = new Set(["river", "lake", "water", "shore"]);
  const preferred = allowedSet.has("mountain") ? "mountain" : allowedList[0];
  const candidates = buildTerrainCandidateList(
    types,
    heights,
    (type) => !allowedSet.has(type) && !avoid.has(type),
    rng,
  );
  for (const cell of candidates) {
    if (count >= minTiles) {
      break;
    }
    types[cell.y][cell.x] = preferred;
    count += 1;
  }
}

// Function: ensureMinimumFoodTiles.
function ensureMinimumFoodTiles(
  types,
  baseTypes,
  dist,
  fill,
  rng,
  counts,
  minOverride,
) {
  const foodConfig = fill.food;
  const minTiles = Math.max(
    0,
    Math.floor(Number(minOverride ?? foodConfig.minTiles ?? 0)),
  );
  if (minTiles <= 0) {
    return;
  }
  const current = Number(counts.food || 0);
  if (current >= minTiles) {
    return;
  }
  const maxDist = Number.isFinite(foodConfig.minTilesWaterDistanceMax)
    ? Math.max(0, Math.floor(foodConfig.minTilesWaterDistanceMax))
    : Math.max(0, Math.floor(foodConfig.waterDistanceMax ?? 0));
  const height = types.length;
  const width = height > 0 ? types[0].length : 0;
  const collectCandidates = (distanceLimit) => {
    const list = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (baseTypes[y][x] !== "plain" && baseTypes[y][x] !== "fertile") {
          continue;
        }
        const type = types[y][x];
        // A food tile already there is not a candidate: counting it again would leave the floor short (E255).
        if (
          type === "river" ||
          type === "lake" ||
          type === "mountain" ||
          type === "forest" ||
          type === "stone" ||
          type === "food"
        ) {
          continue;
        }
        if (Number.isFinite(distanceLimit) && dist[y][x] > distanceLimit) {
          continue;
        }
        list.push({ x, y });
      }
    }
    return list;
  };

  let candidates = collectCandidates(maxDist);
  if (candidates.length < minTiles) {
    candidates = collectCandidates(null);
  }
  if (candidates.length === 0) {
    return;
  }
  shuffleInPlace(candidates, rng);
  const needed = Math.min(minTiles - current, candidates.length);
  for (let i = 0; i < needed; i += 1) {
    const cell = candidates[i];
    types[cell.y][cell.x] = "food";
  }
  counts.food = current + needed;
}

// Ensure minimum pasture tiles for stable grazing areas.
function ensureMinimumPastureTiles(
  types,
  baseTypes,
  dist,
  fill,
  rng,
  counts,
  minTiles,
) {
  const current = Number(counts.pasture || 0);
  if (current >= minTiles) {
    return;
  }
  const pastureConfig = fill.pasture;
  const distanceLimit = Number.isFinite(pastureConfig.waterDistanceMax)
    ? Math.max(0, Math.floor(Number(pastureConfig.waterDistanceMax)))
    : null;

  const collectCandidates = (maxDist) => {
    const list = [];
    for (let y = 0; y < types.length; y += 1) {
      for (let x = 0; x < types[y].length; x += 1) {
        const base = baseTypes[y][x];
        if (base !== "fertile" && base !== "plain") {
          continue;
        }
        const type = types[y][x];
        if (
          type === "river" ||
          type === "lake" ||
          type === "mountain" ||
          type === "forest" ||
          type === "stone" ||
          type === "food" ||
          type === "pasture"
        ) {
          continue;
        }
        if (Number.isFinite(maxDist) && dist[y][x] > maxDist) {
          continue;
        }
        list.push({ x, y });
      }
    }
    return list;
  };

  let candidates = collectCandidates(distanceLimit);
  if (candidates.length < minTiles) {
    candidates = collectCandidates(null);
  }
  if (candidates.length === 0) {
    return;
  }
  shuffleInPlace(candidates, rng);
  const needed = Math.min(minTiles - current, candidates.length);
  for (let i = 0; i < needed; i += 1) {
    const cell = candidates[i];
    types[cell.y][cell.x] = "pasture";
  }
  counts.pasture = current + needed;
}

// Ensure minimum counts for key terrain types.
function ensureMinimumTerrainTiles(
  types,
  baseTypes,
  heights,
  dist,
  settings,
  rng,
) {
  const minimums =
    settings && settings.minimumTiles ? settings.minimumTiles : null;
  if (!minimums || typeof minimums !== "object") {
    return;
  }

  let counts = countTerrainTypes(types);

  const minFood = Math.max(0, Math.floor(Number(minimums.food ?? 0)));
  if (minFood > 0 && baseTypes && dist) {
    ensureMinimumFoodTiles(
      types,
      baseTypes,
      dist,
      settings.fill,
      rng,
      counts,
      minFood,
    );
    counts = countTerrainTypes(types);
  }

  const minPasture = Math.max(0, Math.floor(Number(minimums.pasture ?? 0)));
  if (minPasture > 0 && baseTypes && dist) {
    ensureMinimumPastureTiles(
      types,
      baseTypes,
      dist,
      settings.fill,
      rng,
      counts,
      minPasture,
    );
    counts = countTerrainTypes(types);
  }

  const minStone = Math.max(0, Math.floor(Number(minimums.stone ?? 0)));
  if (minStone > 0) {
    ensureMinimumStoneTiles(types, heights, counts, minStone, rng);
    counts = countTerrainTypes(types);
  }

  const minMountain = Math.max(0, Math.floor(Number(minimums.mountain ?? 0)));
  if (minMountain > 0) {
    ensureMinimumMountainTiles(types, heights, counts, minMountain, rng);
  }
}

function buildTerrainCandidateList(types, heights, predicate, rng) {
  const height = types.length;
  const width = height > 0 ? types[0].length : 0;
  const candidates = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const type = types[y][x];
      if (predicate && !predicate(type, x, y)) {
        continue;
      }
      const score = heights && heights[y] ? Number(heights[y][x] || 0) : 0;
      candidates.push({ x, y, score });
    }
  }
  if (heights && heights.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
  } else {
    shuffleInPlace(candidates, rng);
  }
  return candidates;
}

function ensureMinimumMountainTiles(types, heights, counts, minTiles, rng) {
  const current = Number(counts.mountain || 0);
  if (current >= minTiles) {
    return;
  }
  const needed = minTiles - current;
  const isWater = (type) =>
    type === "river" || type === "lake" || type === "water" || type === "shore";
  const basePredicate = (type) =>
    !isWater(type) && type !== "mountain" && type !== "stone";

  let placed = 0;
  const primary = buildTerrainCandidateList(
    types,
    heights,
    (type) => basePredicate(type) && type !== "food" && type !== "forest",
    rng,
  );
  for (const cell of primary) {
    types[cell.y][cell.x] = "mountain";
    placed += 1;
    if (placed >= needed) {
      return;
    }
  }

  const fallback = buildTerrainCandidateList(
    types,
    heights,
    basePredicate,
    rng,
  );
  for (const cell of fallback) {
    if (types[cell.y][cell.x] === "mountain") {
      continue;
    }
    types[cell.y][cell.x] = "mountain";
    placed += 1;
    if (placed >= needed) {
      return;
    }
  }
}

function ensureMinimumStoneTiles(types, heights, counts, minTiles, rng) {
  const current = Number(counts.stone || 0);
  if (current >= minTiles) {
    return;
  }
  let remaining = minTiles - current;

  const mountainCandidates = buildTerrainCandidateList(
    types,
    heights,
    (type) => type === "mountain",
    rng,
  );
  for (const cell of mountainCandidates) {
    types[cell.y][cell.x] = "stone";
    remaining -= 1;
    if (remaining <= 0) {
      return;
    }
  }

  const isWater = (type) =>
    type === "river" || type === "lake" || type === "water" || type === "shore";
  const primaryFallback = buildTerrainCandidateList(
    types,
    heights,
    (type) =>
      !isWater(type) &&
      type !== "stone" &&
      type !== "food" &&
      type !== "forest",
    rng,
  );
  for (const cell of primaryFallback) {
    if (types[cell.y][cell.x] === "stone") {
      continue;
    }
    types[cell.y][cell.x] = "stone";
    remaining -= 1;
    if (remaining <= 0) {
      return;
    }
  }

  const finalFallback = buildTerrainCandidateList(
    types,
    heights,
    (type) => !isWater(type) && type !== "stone",
    rng,
  );
  for (const cell of finalFallback) {
    if (types[cell.y][cell.x] === "stone") {
      continue;
    }
    types[cell.y][cell.x] = "stone";
    remaining -= 1;
    if (remaining <= 0) {
      return;
    }
  }
}

// Function: countTerrainTypes.
function countTerrainTypes(types) {
  const counts = {};
  for (let y = 0; y < types.length; y += 1) {
    const row = types[y];
    for (let x = 0; x < row.length; x += 1) {
      const type = row[x];
      counts[type] = Number(counts[type] || 0) + 1;
    }
  }
  return counts;
}

// Function: shuffleInPlace.
function shuffleInPlace(items, rng) {
  const random = rng || Math.random;
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
}

// Function: normalizeTerrainSettings.
function normalizeTerrainSettings(terrainConfig) {
  return {
    relief: terrainConfig.relief || {},
    seed: terrainConfig.seed ?? 0,
    fill: normalizeFillSettings(terrainConfig.valley || {}),
    walkable: normalizeWalkableSettings(terrainConfig.walkable || {}),
    unbuildable: Array.isArray(terrainConfig.unbuildable) ? terrainConfig.unbuildable.map(String) : [],
    symbols: normalizeTerrainSymbols(terrainConfig.symbols || {}),
    minimumTiles: normalizeMinimumTiles(terrainConfig.minimumTiles || {}),
  };
}

// Stone in the mountains and the minimum food and pasture tiles' reach from water. The settings live in
// `display.terrain.valley`, named after the old valley generator they first served (removed in E215).
function normalizeFillSettings(raw) {
  const stone = raw.stone || {};
  const food = raw.food || {};
  const pasture = raw.pasture || {};
  return {
    food: {
      waterDistanceMax: clamp(Math.floor(Number(food.waterDistanceMax ?? 5)), 0, 12),
      minTilesWaterDistanceMax: Number.isFinite(food.minTilesWaterDistanceMax)
        ? clamp(Math.floor(Number(food.minTilesWaterDistanceMax)), 0, 12)
        : undefined,
    },
    pasture: {
      waterDistanceMax: clamp(Math.floor(Number(pasture.waterDistanceMax ?? 6)), 0, 12),
    },
    stone: {
      noiseScale: Math.max(0.01, Number(stone.noiseScale ?? 0.13)),
      noiseThreshold: clamp(Number(stone.noiseThreshold ?? 0.64), 0, 1),
    },
  };
}

// Function: normalizeTerrainSymbols.
function normalizeTerrainSymbols(raw) {
  return {
    river: pickSymbol(raw.river ?? raw.water, "="),
    lake: pickSymbol(raw.lake ?? raw.water, "~"),
    water: pickSymbol(raw.water, "~"),
    shore: pickSymbol(raw.shore, ":"),
    grass: pickSymbol(raw.grass, "."),
    hill: pickSymbol(raw.hill, "n"),
    plain: pickSymbol(raw.plain, "."),
    fertile: pickSymbol(raw.fertile, ":"),
    forest: pickSymbol(raw.forest, "T"),
    food: pickSymbol(raw.food, "f"),
    pasture: pickSymbol(raw.pasture, ","),
    stone: pickSymbol(raw.stone, "*"),
    mountain: pickSymbol(raw.mountain, "^"),
    marsh: pickSymbol(raw.marsh, "\""),
    steppe: pickSymbol(raw.steppe, ","),
    scarp: pickSymbol(raw.scarp, "#"),
  };
}

function normalizeMinimumTiles(raw) {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const keys = ["food", "pasture", "mountain", "stone"];
  const normalized = {};
  for (const key of keys) {
    const value = Number(raw[key]);
    if (!Number.isFinite(value)) {
      continue;
    }
    normalized[key] = Math.max(0, Math.floor(value));
  }
  return normalized;
}

// Function: normalizeWalkableSettings.
function normalizeWalkableSettings(raw) {
  return {
    water: raw.water === true ? true : false,
    river: raw.river === true ? true : false,
    lake: raw.lake === true ? true : false,
    shore: raw.shore !== false,
    grass: raw.grass !== false,
    mountain: raw.mountain === true ? true : false,
    hill: raw.hill !== false,
    plain: raw.plain !== false,
    fertile: raw.fertile !== false,
    forest: raw.forest !== false,
    food: raw.food !== false,
    pasture: raw.pasture !== false,
    stone: raw.stone !== false,
    marsh: raw.marsh !== false,
    steppe: raw.steppe !== false,
    scarp: raw.scarp === true,
  };
}

// Function: pickSymbol.
function pickSymbol(value, fallback) {
  const str = String(value ?? fallback);
  return str.length > 0 ? str[0] : fallback;
}

// Function: resolveTerrainSeed.
function resolveTerrainSeed(rawSeed, previousTerrain, runtime) {
  const parsed = Number(rawSeed ?? 0);
  const explicit = Number.isFinite(parsed) ? Math.floor(parsed) : 0;
  if (explicit !== 0) {
    return explicit >>> 0;
  }
  const previous =
    previousTerrain && Number.isFinite(previousTerrain.seed)
      ? Number(previousTerrain.seed)
      : 0;
  if (previous) {
    return previous >>> 0;
  }
  const rand = Math.floor(Math.random() * 4294967295) >>> 0;
  const mixed = (rand ^ (runtime.gridWidth << 16) ^ runtime.gridHeight) >>> 0;
  return mixed || 1;
}

// Function: buildWalkableMap.
function buildWalkableMap(types, walkableConfig) {
  const height = types.length;
  const width = height > 0 ? types[0].length : 0;
  const map = Array.from({ length: height }, () => new Array(width).fill(true));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const type = types[y][x];
      const allowed =
        walkableConfig && walkableConfig[type] !== undefined
          ? walkableConfig[type]
          : true;
      map[y][x] = Boolean(allowed);
    }
  }
  return map;
}

// Terrain types walked over but never built on or spawned on (`display.terrain.unbuildable`, X2 D-d: rock faces
// slow walkers down instead of blocking them, and stay free of buildings).
function applyUnbuildableMask(spawnable, types, unbuildable) {
  if (!spawnable || !Array.isArray(unbuildable) || unbuildable.length === 0) return;
  const blocked = new Set(unbuildable);
  for (let y = 0; y < types.length; y += 1) {
    const row = spawnable[y];
    if (!row) continue;
    for (let x = 0; x < types[y].length; x += 1) if (blocked.has(types[y][x])) row[x] = false;
  }
}

// Function: buildSpawnableMap.
function buildSpawnableMap(walkable) {
  if (!walkable || walkable.length === 0) {
    return null;
  }
  const height = walkable.length;
  const width = walkable[0].length || 0;
  if (width <= 0) {
    return null;
  }
  const start = findNearestWalkable(
    walkable,
    Math.floor(width / 2),
    Math.floor(height / 2),
  );
  if (!start) {
    return null;
  }

  const spawnable = Array.from({ length: height }, () =>
    new Array(width).fill(false),
  );
  const queue = [start];
  spawnable[start.y][start.x] = true;

  while (queue.length > 0) {
    const current = queue.shift();
    const neighbors = [
      { x: current.x + 1, y: current.y },
      { x: current.x - 1, y: current.y },
      { x: current.x, y: current.y + 1 },
      { x: current.x, y: current.y - 1 },
    ];
    for (const next of neighbors) {
      if (next.x < 0 || next.y < 0 || next.x >= width || next.y >= height) {
        continue;
      }
      if (!walkable[next.y][next.x] || spawnable[next.y][next.x]) {
        continue;
      }
      spawnable[next.y][next.x] = true;
      queue.push(next);
    }
  }

  return spawnable;
}

// Function: findNearestWalkable.
function findNearestWalkable(walkable, startX, startY) {
  const height = walkable.length;
  const width = walkable[0].length || 0;
  if (height === 0 || width === 0) {
    return null;
  }
  const queue = [{ x: startX, y: startY }];
  const visited = Array.from({ length: height }, () =>
    new Array(width).fill(false),
  );
  visited[startY][startX] = true;

  while (queue.length > 0) {
    const current = queue.shift();
    if (walkable[current.y][current.x]) {
      return current;
    }
    const neighbors = [
      { x: current.x + 1, y: current.y },
      { x: current.x - 1, y: current.y },
      { x: current.x, y: current.y + 1 },
      { x: current.x, y: current.y - 1 },
    ];
    for (const next of neighbors) {
      if (next.x < 0 || next.y < 0 || next.x >= width || next.y >= height) {
        continue;
      }
      if (visited[next.y][next.x]) {
        continue;
      }
      visited[next.y][next.x] = true;
      queue.push(next);
    }
  }
  return null;
}

// Function: getTerrainSpawnPredicate.
function getTerrainSpawnPredicate(terrain) {
  if (!terrain || !terrain.spawnable) {
    return null;
  }
  return (x, y) => Boolean(terrain.spawnable[y] && terrain.spawnable[y][x]);
}

// Function: getTerrainResourcePredicate.
function getTerrainResourcePredicate(terrain, terrainAllowed, resourceId) {
  if (!terrain) {
    return null;
  }
  const allowedTypes = Array.isArray(
    terrainAllowed && terrainAllowed[resourceId],
  )
    ? terrainAllowed[resourceId]
    : null;
  const allowedSet = allowedTypes ? new Set(allowedTypes) : null;
  const spawnable = terrain.spawnable;
  const walkableTypes = terrain.walkableTypes || {};
  return (x, y) => {
    if (spawnable && (!spawnable[y] || !spawnable[y][x])) {
      return false;
    }
    // Brackish water (the rivers' tidal reach by the sea) is never drunk.
    if (resourceId === "water" && isBrackishCell(terrain, x, y)) {
      return false;
    }
    if (!allowedSet) {
      return true;
    }
    const type = terrain.types && terrain.types[y] ? terrain.types[y][x] : null;
    const walkableHere =
      !terrain.walkable || (terrain.walkable[y] && terrain.walkable[y][x]);
    if (
      allowedSet.has(type) &&
      (walkableTypes[type] !== false || walkableHere)
    ) {
      return true;
    }
    for (const allowed of allowedSet) {
      if (walkableTypes[allowed] !== false) {
        continue;
      }
      if (walkableHere && hasAdjacentType(terrain.types, x, y, allowed)) {
        return true;
      }
    }
    return false;
  };
}

// Function: hasAdjacentType.
function hasAdjacentType(types, x, y, targetType) {
  if (!types || !types[y]) {
    return false;
  }
  const height = types.length;
  const width = height > 0 ? types[0].length : 0;
  const neighbors = [
    { x: x + 1, y },
    { x: x - 1, y },
    { x, y: y + 1 },
    { x, y: y - 1 },
  ];
  for (const pos of neighbors) {
    if (pos.x < 0 || pos.y < 0 || pos.x >= width || pos.y >= height) {
      continue;
    }
    if (types[pos.y] && types[pos.y][pos.x] === targetType) {
      return true;
    }
  }
  return false;
}

// Function: fractalNoise.
function fractalNoise(x, y, seed, octaves, persistence, lacunarity) {
  let amplitude = 1;
  let frequency = 1;
  let value = 0;
  let max = 0;

  for (let i = 0; i < octaves; i += 1) {
    value += smoothValueNoise(x * frequency, y * frequency, seed) * amplitude;
    max += amplitude;
    amplitude *= persistence;
    frequency *= lacunarity;
  }

  return max > 0 ? value / max : 0;
}

// Function: smoothValueNoise.
function smoothValueNoise(x, y, seed) {
  const x0 = Math.floor(x);
  const x1 = x0 + 1;
  const y0 = Math.floor(y);
  const y1 = y0 + 1;
  const sx = fade(x - x0);
  const sy = fade(y - y0);

  const n00 = randomValue(x0, y0, seed);
  const n10 = randomValue(x1, y0, seed);
  const n01 = randomValue(x0, y1, seed);
  const n11 = randomValue(x1, y1, seed);

  const ix0 = lerp(n00, n10, sx);
  const ix1 = lerp(n01, n11, sx);
  return lerp(ix0, ix1, sy);
}

// Function: randomValue.
function randomValue(x, y, seed) {
  let h = (seed >>> 0) ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967295;
}

// Function: fade.
function fade(t) {
  return t * t * (3 - 2 * t);
}

// Function: lerp.
function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Function: createTerrainRng.
function createTerrainRng(seed) {
  let t = Number(seed) >>> 0 || 1;
  return function random() {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = {
  createTerrain,
  buildTerrainFromGrid,
  getTerrainSpawnPredicate,
  getTerrainResourcePredicate,
  findNearestWalkable,
};
