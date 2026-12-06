'use strict';

// Hunting lodges and herd routes (STRATEGY.md G1 V4). With `hunting.enabled` (needs map layers and
// wildlife): at map creation `routes.count` migration corridors are found as least-cost paths across the
// map (plains and valleys are cheap, mountains and lakes costly, settlements avoided), each route keeping
// a wild stock. In spring and autumn the whole stock migrates along its route as one herd (spring one
// way, autumn back); what reaches the other end returns to the stock, and each spring the stock regrows
// to min(capacity, stock x `regrowth`), so overhunting thins the next seasons. Lodges are permanent
// structures next to a route; while a herd passes within `lodgeReach`, hunters work from the lodge
// (`hunt` tasks) and take animals up to the hunting-intensity share of the herd. Each hunt risks a death
// (`risk.deathChance`, reduced by experience from V9). The old free-roaming hunt jobs are off.
// Draws (yield, risk) come from the work stream of the tick.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { recordWorkFlow } = require('../economy/production_ledger');
const { createStructure, getVillageCenter, isBuildableCell } = require('../economy/structures');
const { hasInputs, consumeInputs, getFoodWorkMultiplier } = require('../economy/resources');
const { getLeverSetting } = require('../council/levers');
const { getClimateIndex } = require('./climate');
const { getRouteHabitatFactor } = require('./ecology');
const { getTechniqueFactor } = require('../people/knowledge');
const { guildFactor } = require('../guild/guild_effects');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getHuntingSettings(config) {
  const raw = (config && config.hunting) || {};
  const routes = raw.routes || {};
  const risk = raw.risk || {};
  const plan = raw.plan || {};
  return {
    enabled: raw.enabled === true && Boolean(config.simulation && config.simulation.mapLayers && config.simulation.mapLayers.enabled === true)
      && Boolean(config.wildlife && config.wildlife.enabled === true),
    routeCount: Math.max(1, Math.floor(num(routes.count, 3))),
    terrainCost: routes.terrainCost || { plain: 1, fertile: 1, pasture: 1, food: 1, forest: 1.6, hill: 2.5, mountain: 9, stone: 9, river: 5 },
    settlementAvoid: Math.max(0, num(routes.settlementAvoid, 6)),
    capacityBase: Math.max(1, num(routes.capacityBase, 18)),
    capacityHabitat: Math.max(0, num(routes.capacityPerHabitatTile, 0.25)),
    capacityMax: Math.max(1, num(routes.capacityMax, 50)),
    regrowth: Math.max(1, num(routes.regrowth, 1.3)),
    crossingShare: Math.min(1, Math.max(0.1, num(routes.crossingSeasonShare, 0.8))),
    restTicks: Math.max(0, Math.floor(num(routes.restTicks, 30))),
    restSpots: Math.max(0, Math.floor(num(routes.restSpots, 4))),
    restSpacing: Math.max(1, Math.floor(num(routes.restSpacing, 12))),
    lodgeReach: Math.max(1, num(raw.lodgeReach, 4)),
    approach: Math.max(0, num(raw.approachTiles, 18)),
    huntersPerLodge: Math.max(1, Math.floor(num(raw.huntersPerLodge, 2))),
    huntTicks: Math.max(1, num(raw.huntTicks, 8)),
    yieldMin: Math.max(0, num(raw.yieldMin, 2)),
    yieldMax: Math.max(0, num(raw.yieldMax, 3)),
    intensity: Math.min(1, Math.max(0, num(raw.intensity, 0.3))),
    deathChance: Math.min(1, Math.max(0, num(risk.deathChance, 0.05))),
    experienceRelief: Math.min(1, Math.max(0, num(risk.experienceRelief, 0.7))),
    lodgeRadius: Math.max(2, num(plan.lodgeRadius, 28)),
    buildCost: plan.buildCost || { wood: 6 },
    buildTicks: Math.max(1, num(plan.buildTicks, 40)),
    lodgesPerRoute: Math.max(0, Math.floor(num(plan.lodgesPerRoute, 1))),
  };
}

function huntingEnabled(config) {
  return getHuntingSettings(config).enabled;
}

function lodges(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'lodge');
}

function ensureHuntingState(state) {
  if (!state.hunting || typeof state.hunting !== 'object') {
    state.hunting = { terrainKey: null, routes: [], planned: [], stats: { built: 0, hunts: 0, food: 0, deaths: 0, arrived: 0 } };
  }
  return state.hunting;
}

// Minimal binary heap on [cost, index] pairs.
function heapPush(heap, cost, index) {
  heap.push([cost, index]);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent][0] <= heap[i][0]) break;
    [heap[parent], heap[i]] = [heap[i], heap[parent]];
    i = parent;
  }
}
function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1; const r = l + 1;
      let m = i;
      if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
      if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
      if (m === i) break;
      [heap[m], heap[i]] = [heap[i], heap[m]];
      i = m;
    }
  }
  return top;
}

// Least-cost path from any tile of one map side to the opposite side (multi-source Dijkstra).
function cheapestCrossing(state, settings, costAt, horizontal) {
  const { width, height } = state.mapLayers;
  const dist = new Float64Array(width * height).fill(Infinity);
  const prev = new Int32Array(width * height).fill(-1);
  const heap = [];
  const starts = horizontal ? Array.from({ length: height }, (_, y) => y * width) : Array.from({ length: width }, (_, x) => x);
  for (const index of starts) {
    const c = costAt(index);
    if (!Number.isFinite(c)) continue;
    dist[index] = c;
    heapPush(heap, c, index);
  }
  while (heap.length) {
    const [d, index] = heapPop(heap);
    if (d > dist[index]) continue;
    const x = index % width; const y = (index - x) / width;
    if ((horizontal && x === width - 1) || (!horizontal && y === height - 1)) {
      const path = [];
      for (let at = index; at !== -1; at = prev[at]) path.push({ x: at % width, y: Math.floor(at / width) });
      return path.reverse();
    }
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      const c = costAt(next);
      if (!Number.isFinite(c)) continue;
      if (d + c < dist[next]) { dist[next] = d + c; prev[next] = index; heapPush(heap, d + c, next); }
    }
  }
  return null;
}

// Resting places along a route: tiles within 2 of water or next to a forest, where herds stop to drink
// and graze; at most `restSpots`, at least `restSpacing` tiles apart (path indices).
function findRestSpots(state, settings, path) {
  const layers = state.mapLayers;
  const rests = [];
  for (let i = 1; i < path.length - 1 && rests.length < settings.restSpots; i += 1) {
    if (rests.length && i - rests[rests.length - 1] < settings.restSpacing) continue;
    const { x, y } = path[i];
    const nearWater = layers.waterDistance[y * layers.width + x] <= 2;
    const nearForest = [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]
      .some(([nx, ny]) => state.terrain.types[ny] && state.terrain.types[ny][nx] === 'forest');
    if (nearWater || nearForest) rests.push(i);
  }
  return rests;
}

// Compute the routes of the current terrain: alternating west-east and north-south crossings, each
// later one pushed away from the earlier ones; capacity from the habitat (forest, pasture) along it.
function buildRoutes(state, runtime, settings) {
  const layers = state.mapLayers;
  const { width, height } = layers;
  const center = getVillageCenter(state, runtime);
  const penalty = new Float32Array(width * height).fill(1);
  const routes = [];
  for (let n = 0; n < settings.routeCount; n += 1) {
    const costAt = (index) => {
      const x = index % width; const y = (index - x) / width;
      const type = state.terrain.types[y][x];
      const base = settings.terrainCost[type];
      if (!Number.isFinite(Number(base))) return Infinity;
      let c = Number(base) * penalty[index];
      if (center && Math.abs(x - center.x) + Math.abs(y - center.y) <= settings.settlementAvoid) c *= 4;
      return c;
    };
    const path = cheapestCrossing(state, settings, costAt, n % 2 === 0);
    if (!path || path.length < 4) continue;
    let habitat = 0;
    for (const tile of path) {
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
        const x = tile.x + dx; const y = tile.y + dy;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const type = state.terrain.types[y][x];
        if (type === 'forest' || type === 'pasture') habitat += 1;
      }
      for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
        const x = tile.x + dx; const y = tile.y + dy;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        penalty[y * width + x] = Math.max(penalty[y * width + x], 6 - Math.abs(dx) - Math.abs(dy));
      }
    }
    const capacity = Math.min(settings.capacityMax, settings.capacityBase + habitat * settings.capacityHabitat / path.length * 10);
    routes.push({ id: `route_${n + 1}`, path, capacity, stock: capacity, rests: findRestSpots(state, settings, path) });
    for (const tile of path) layers.routeWeight[tile.y * width + tile.x] = 1;
  }
  return routes;
}

function ensureRoutes(state, runtime, settings) {
  const record = ensureHuntingState(state);
  const key = state.mapLayers.terrainKey;
  if (record.terrainKey !== key) {
    record.routes = buildRoutes(state, runtime, settings);
    record.terrainKey = key;
  }
  return record.routes;
}

// Spring regrowth and the seasonal migration (one herd per route carrying its whole stock).
function spawnRouteHerds(state, config, runtime, settings) {
  const record = ensureHuntingState(state);
  const wildlife = state.wildlife || (state.wildlife = { herds: [], lastSeasonIndex: null, herdCounter: 0 });
  const season = state.season && state.season.name;
  const seasonIndex = Number(state.season.globalIndex ?? state.season.index ?? 0);
  if (wildlife.lastSeasonIndex === seasonIndex) return;
  wildlife.lastSeasonIndex = seasonIndex;
  for (const route of record.routes) {
    if (season === 'spring') {
      const capacity = route.capacity * getRouteHabitatFactor(state, config, route);
      route.stock = Math.min(capacity, route.stock * Math.max(1, settings.regrowth * getClimateIndex(state)));
    }
    const size = Math.floor(route.stock);
    if (size <= 0) continue;
    route.stock -= size;
    const forward = season === 'spring';
    const path = route.path;
    const start = forward ? path[0] : path[path.length - 1];
    wildlife.herds.push({
      id: `herd_${++wildlife.herdCounter}`,
      x: start.x, y: start.y,
      targetX: (forward ? path[path.length - 1] : path[0]).x,
      targetY: (forward ? path[path.length - 1] : path[0]).y,
      remaining: size, initial: size, taken: 0,
      // Speed so the whole route, rests included, takes `crossingSeasonShare` of a season.
      speed: path.length / Math.max(path.length, settings.crossingShare * num(config.seasons && config.seasons.durationTicks, 200)
        - settings.restTicks * (route.rests || []).length),
      progress: 0,
      ttl: num(config.seasons && config.seasons.durationTicks, 200) * 2,
      restRemaining: 0, rested: [],
      routeId: route.id, pathIndex: forward ? 0 : path.length - 1, direction: forward ? 1 : -1,
      seasonName: season,
      offsets: [{ dx: 0, dy: 0 }, { dx: 1, dy: 0 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }, { dx: 0, dy: -1 }],
    });
  }
}

// Move route herds along their path; arrivals return to their route's stock.
function moveRouteHerds(state, settings) {
  const record = ensureHuntingState(state);
  const wildlife = state.wildlife;
  if (!wildlife || !Array.isArray(wildlife.herds)) return;
  const byId = new Map(record.routes.map((route) => [route.id, route]));
  const next = [];
  for (const herd of wildlife.herds) {
    const route = herd && byId.get(herd.routeId);
    if (!route) continue;
    if (herd.remaining <= 0) continue;
    // A herd at one of its route's resting places stays there for `restTicks` (drinking, grazing).
    if (num(herd.restRemaining) > 0) {
      herd.restRemaining -= 1;
      next.push(herd);
      continue;
    }
    herd.progress = num(herd.progress) + num(herd.speed, 1);
    while (herd.progress >= 1 && !(num(herd.restRemaining) > 0)) {
      herd.progress -= 1;
      herd.pathIndex += herd.direction;
      if ((route.rests || []).includes(herd.pathIndex) && !(herd.rested || []).includes(herd.pathIndex)) {
        herd.rested = [...(herd.rested || []), herd.pathIndex];
        herd.restRemaining = settings.restTicks;
        herd.progress = 0;
      }
      if (herd.pathIndex < 0 || herd.pathIndex >= route.path.length) break;
    }
    if (herd.pathIndex < 0 || herd.pathIndex >= route.path.length) {
      route.stock = Math.min(route.capacity, route.stock + herd.remaining);
      record.stats.arrived += herd.remaining;
      continue;
    }
    const tile = route.path[herd.pathIndex];
    herd.x = tile.x; herd.y = tile.y;
    next.push(herd);
  }
  wildlife.herds = next;
}

// Lodge sites: a buildable tile within 2 of a route, within reach of a settlement, closest first.
function planLodges(state, runtime, settings) {
  const record = ensureHuntingState(state);
  record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
  if (record.planned.length > 0) return;
  const center = getVillageCenter(state, runtime);
  if (!center) return;
  const existing = lodges(state);
  for (const route of record.routes) {
    const onRoute = existing.filter((lodge) => lodge.routeId === route.id).length;
    if (onRoute >= settings.lodgesPerRoute) continue;
    let best = null;
    let bestDistance = Infinity;
    // Lodges go by the resting places when one is in reach, otherwise anywhere along the route.
    const restTiles = (route.rests || []).map((i) => route.path[i]);
    const reachable = restTiles.some((t) => Math.abs(t.x - center.x) + Math.abs(t.y - center.y) <= settings.lodgeRadius);
    for (const tile of reachable ? restTiles : route.path) {
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
        const x = tile.x + dx; const y = tile.y + dy;
        if (Math.abs(dx) + Math.abs(dy) < 1 || Math.abs(dx) + Math.abs(dy) > 2) continue;
        const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
        if (distance > settings.lodgeRadius || distance >= bestDistance) continue;
        if (!isBuildableCell(state, runtime, x, y)) continue;
        best = { x, y, routeId: route.id };
        bestDistance = distance;
      }
    }
    if (best) { record.planned.push(best); return; }
  }
}

function updateHunting(state, config, runtime) {
  const settings = getHuntingSettings(config);
  if (!settings.enabled || !state.mapLayers || !state.season) return;
  ensureRoutes(state, runtime, settings);
  const seasons = Array.isArray(config.wildlife.seasons) && config.wildlife.seasons.length ? config.wildlife.seasons : ['spring', 'autumn'];
  if (seasons.includes(state.season.name) && Number(state.season.tickInSeason || 0) === 1) spawnRouteHerds(state, config, runtime, settings);
  moveRouteHerds(state, settings);
  if (Number(state.tick || 0) % 100 === 0) planLodges(state, runtime, settings);
}

function herdsNear(state, settings, lodge, extra = 0) {
  const herds = (state.wildlife && state.wildlife.herds) || [];
  return herds.filter((herd) => herd.routeId && herd.remaining > 0
    && Math.abs(herd.x - lodge.x) + Math.abs(herd.y - lodge.y) <= settings.lodgeReach + extra);
}

// Experience share in hunting (filled by castes and experience, V9); 0 until then.
function huntingExperience(dwarf) {
  const value = dwarf && dwarf.experience && dwarf.experience.hunting;
  return Math.min(1, Math.max(0, num(value, 0)));
}

registerTaskProvider({
  name: 'hunt',
  demand(state, config) {
    const settings = getHuntingSettings(config);
    if (!settings.enabled) return [];
    const record = ensureHuntingState(state);
    const out = [];
    for (const site of record.planned) {
      if (Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost)) break;
      out.push({ key: `lodge:${site.x},${site.y}`, target: { x: site.x, y: site.y }, workTicks: settings.buildTicks, priority: 1, data: { action: 'build', site } });
    }
    const intensity = Math.min(1, Math.max(0, getLeverSetting(state, 'hunting.intensity', settings.intensity)));
    // Hunters leave for the lodge when a herd approaches and wait there for it to come within reach.
    for (const lodge of lodges(state)) {
      const herd = herdsNear(state, settings, lodge, settings.approach).find((entry) => entry.taken < entry.initial * intensity);
      if (!herd) continue;
      for (let n = 0; n < settings.huntersPerLodge; n += 1) {
        out.push({ key: `hunt:${lodge.id}:${n}`, target: { x: lodge.x, y: lodge.y }, workTicks: settings.huntTicks, priority: 3, data: { action: 'hunt', lodgeId: lodge.id } });
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.action === 'build') {
      const { site } = job.data;
      return ensureHuntingState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y) ? { x: site.x, y: site.y } : null;
    }
    const lodge = lodges(state).find((entry) => entry.id === job.data.lodgeId);
    if (!lodge) return null;
    const settings = getHuntingSettings(config);
    const intensity = Math.min(1, Math.max(0, getLeverSetting(state, 'hunting.intensity', settings.intensity)));
    const waiting = herdsNear(state, settings, lodge, settings.approach).some((entry) => entry.taken < entry.initial * intensity);
    return waiting ? { x: lodge.x, y: lodge.y } : null;
  },
  // A hunter at the lodge only makes progress while a herd is within reach.
  workRate(state, config, job) {
    if (job.data.action !== 'hunt') return 1;
    const settings = getHuntingSettings(config);
    const lodge = lodges(state).find((entry) => entry.id === job.data.lodgeId);
    return lodge && herdsNear(state, settings, lodge).length > 0 ? 1 : 0;
  },
  complete(state, config, job, dwarf) {
    const settings = getHuntingSettings(config);
    const record = ensureHuntingState(state);
    if (job.data.action === 'build') {
      const { site } = job.data;
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
      if (Object.keys(settings.buildCost).length) {
        if (!hasInputs(state.stockpile, settings.buildCost)) return;
        consumeInputs(state.stockpile, settings.buildCost);
      }
      const lodge = createStructure(state, config, 'lodge', site.x, site.y);
      lodge.routeId = site.routeId;
      state.structures.push(lodge);
      record.stats.built += 1;
      return;
    }
    const lodge = lodges(state).find((entry) => entry.id === job.data.lodgeId);
    if (!lodge) return;
    const intensity = Math.min(1, Math.max(0, getLeverSetting(state, 'hunting.intensity', settings.intensity)));
    const herd = herdsNear(state, settings, lodge).find((entry) => entry.taken < entry.initial * intensity);
    if (!herd) return;
    const roll = Math.random();
    const risk = settings.deathChance * (1 - settings.experienceRelief * huntingExperience(dwarf)) * getTechniqueFactor(state, config, 'tracking')
      * guildFactor(state, config, 'hunting_survey', 'hunt');
    if (roll < risk) {
      state.deathsByCause.hunt = num(state.deathsByCause.hunt) + 1;
      state.deathsCount = num(state.deathsCount) + 1;
      state.lastDeathTick = Number(state.tick || 0);
      state.dwarves = state.dwarves.filter((entry) => entry.id !== dwarf.id);
      state.jobs = state.jobs.filter((entry) => entry.dwarfId !== dwarf.id);
      record.stats.deaths += 1;
      return;
    }
    const raw = settings.yieldMin + Math.floor(Math.random() * (settings.yieldMax - settings.yieldMin + 1));
    // Colony bonuses help hunters take more of the passing herd, never more than it holds.
    const amount = Math.min(herd.remaining, Math.round(raw * getFoodWorkMultiplier(state, config)));
    if (amount <= 0) return;
    herd.remaining -= amount;
    herd.taken += amount;
    state.stockpile.food = num(state.stockpile.food) + amount;
    recordWorkFlow(state, 'food', 'lodge', amount);
    record.stats.hunts += 1;
    record.stats.food += amount;
  },
});

module.exports = { getHuntingSettings, huntingEnabled, updateHunting, lodges };
