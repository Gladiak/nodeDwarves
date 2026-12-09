'use strict';

// Herding (STRATEGY.md G1 V3): farms are
// permanent structures on pasture or grassy plain whose herd grazes within `grazeRadius`; the herd
// grows towards the grazing capacity of that ground (pastureCapacity layer) and yields food into the
// farm's store, which herders bring in with `tend` tasks. A herd above capacity overgrazes: the ground
// loses capacity each season, and recovers while relieved. In spring herders drive the herd up to a
// summer pasture on hills within `transhumance.reach` (`drive_up`), where capacity is higher and the
// home ground rests; in autumn they bring it down (`drive_down`); a herd still up when winter starts
// loses `winterLoss` of its animals. A planner keeps farms for `plan.share` of the yearly food need.
// RNG-free.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { recordWorkFlow } = require('../economy/production_ledger');
const { getSaltSettings, takeSalt } = require('../economy/salt');
const { composeModifiers } = require('../modifier_ledger');
const { createStructure, getVillageCenter, isBuildableCell } = require('../economy/structures');
const { hasInputs, consumeInputs, getFoodWorkMultiplier } = require('../economy/resources');
const { getClimateIndex } = require('./climate');
const { getTechniqueFactor } = require('../people/knowledge');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getHerdingSettings(config) {
  const raw = (config && config.herding) || {};
  const plan = raw.plan || {};
  const trans = raw.transhumance || {};
  return {
    capacity: raw.capacity || { pasture: 1, plain: 0.4, fertile: 0.4, food: 0.6, hill: 0.8 },
    farmTerrain: new Set(Array.isArray(raw.farmTerrain) ? raw.farmTerrain : ['pasture', 'plain']),
    grazeRadius: Math.max(1, Math.floor(num(raw.grazeRadius, 3))),
    animalsPerCapacity: Math.max(0, num(raw.animalsPerCapacity, 2)),
    startAnimals: Math.max(1, num(raw.startAnimals, 4)),
    growthPerSeason: Math.max(0, num(raw.growthPerSeason, 0.25)),
    yieldPerAnimalTick: Math.max(0, num(raw.yieldPerAnimalTick, 0.004)),
    storeCap: Math.max(1, num(raw.storeCap, 30)),
    tendAt: Math.max(1, num(raw.tendAt, 8)),
    tendTicks: Math.max(1, num(raw.tendTicks, 12)),
    overgrazeLoss: Math.max(0, num(raw.overgrazeLoss, 0.08)),
    recovery: Math.max(0, num(raw.recovery, 0.05)),
    minCapacityShare: Math.max(0, num(raw.minCapacityShare, 0.3)),
    reach: Math.max(1, Math.floor(num(trans.reach, 15))),
    summerBonus: Math.max(1, num(trans.summerBonus, 1.5)),
    driveTicks: Math.max(1, num(trans.driveTicks, 10)),
    winterLoss: Math.min(1, Math.max(0, num(trans.winterLoss, 0.4))),
    farmRadius: Math.max(2, num(plan.farmRadius, 24)),
    share: Math.max(0, num(plan.share, 0.3)),
    planInterval: Math.max(1, num(plan.intervalTicks, 80)),
    buildCost: plan.buildCost || { wood: 6 },
    buildTicks: Math.max(1, num(plan.buildTicks, 40)),
    maxPlanned: Math.max(1, num(plan.maxPlanned, 1)),
  };
}

function farms(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'farm' && structure.herd);
}

function ensureHerdingState(state) {
  if (!state.herding || typeof state.herding !== 'object') {
    state.herding = { season: null, planned: [], stats: { built: 0, tended: 0, food: 0, drivenUp: 0, drivenDown: 0, winterLosses: 0 } };
  }
  return state.herding;
}

function yearTicksOf(config) {
  const seasons = (config && config.seasons) || {};
  return Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
}

// Fill the pasture-capacity layer once per terrain (fields and structures take ground away when counted).
function initPastureLayer(state, settings) {
  const layers = state.mapLayers;
  if (!layers || layers.herdingReady) return;
  for (let y = 0; y < layers.height; y += 1) {
    for (let x = 0; x < layers.width; x += 1) {
      layers.pastureCapacity[y * layers.width + x] = num(settings.capacity[state.terrain.types[y][x]], 0);
    }
  }
  layers.herdingReady = true;
}

function occupiedSet(state) {
  const set = new Set();
  for (const structure of state.structures || []) if (structure.type !== 'farm') set.add(`${structure.x},${structure.y}`);
  return set;
}

// Grazing capacity (animals) around a point, counting only free ground of the allowed kinds.
function grazingCapacity(state, settings, x0, y0, kinds, occupied) {
  const layers = state.mapLayers;
  let capacity = 0;
  const r = settings.grazeRadius;
  for (let dy = -r; dy <= r; dy += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      if (Math.abs(dx) + Math.abs(dy) > r) continue;
      const x = x0 + dx; const y = y0 + dy;
      if (x < 0 || y < 0 || x >= layers.width || y >= layers.height) continue;
      if (kinds && !kinds.has(state.terrain.types[y][x])) continue;
      if (occupied.has(`${x},${y}`)) continue;
      capacity += layers.pastureCapacity[y * layers.width + x];
    }
  }
  return capacity * settings.animalsPerCapacity;
}

// Change the capacity of the ground a herd grazes (overgrazing or recovery), bounded below.
function adjustGround(state, settings, x0, y0, kinds, delta) {
  const layers = state.mapLayers;
  const r = settings.grazeRadius;
  for (let dy = -r; dy <= r; dy += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      if (Math.abs(dx) + Math.abs(dy) > r) continue;
      const x = x0 + dx; const y = y0 + dy;
      if (x < 0 || y < 0 || x >= layers.width || y >= layers.height) continue;
      const type = state.terrain.types[y][x];
      if (kinds && !kinds.has(type)) continue;
      const index = y * layers.width + x;
      const full = num(settings.capacity[type], 0);
      layers.pastureCapacity[index] = Math.min(full, Math.max(full * settings.minCapacityShare, layers.pastureCapacity[index] + delta * full));
    }
  }
}

const HOME_KINDS = null;

// Summer pasture for a farm: the hill tile within reach whose grazing capacity is largest.
function findSummerPasture(state, settings, farm, occupied) {
  const layers = state.mapLayers;
  const hills = new Set(['hill']);
  let best = null;
  let bestCapacity = 0;
  for (let y = Math.max(0, farm.y - settings.reach); y <= Math.min(layers.height - 1, farm.y + settings.reach); y += 1) {
    for (let x = Math.max(0, farm.x - settings.reach); x <= Math.min(layers.width - 1, farm.x + settings.reach); x += 1) {
      if (Math.abs(x - farm.x) + Math.abs(y - farm.y) > settings.reach) continue;
      if (state.terrain.types[y][x] !== 'hill' || !(state.terrain.walkable[y] && state.terrain.walkable[y][x])) continue;
      const capacity = grazingCapacity(state, settings, x, y, hills, occupied);
      if (capacity > bestCapacity || (capacity === bestCapacity && best && (y < best.y || (y === best.y && x < best.x)))) {
        bestCapacity = capacity;
        best = { x, y };
      }
    }
  }
  return best;
}

function herdCapacity(state, settings, farm, occupied) {
  if (farm.herd.location === 'summer' && farm.herd.summer) {
    return grazingCapacity(state, settings, farm.herd.summer.x, farm.herd.summer.y, new Set(['hill']), occupied) * settings.summerBonus;
  }
  return grazingCapacity(state, settings, farm.x, farm.y, HOME_KINDS, occupied);
}

function onSeasonChange(state, settings, season) {
  const stats = ensureHerdingState(state).stats;
  const occupied = occupiedSet(state);
  for (const farm of farms(state)) {
    const herd = farm.herd;
    const capacity = herdCapacity(state, settings, farm, occupied);
    // Growth towards capacity (logistic); overgrazing above it.
    if (season !== 'winter') {
      herd.animals = Math.max(0, herd.animals + settings.growthPerSeason * getClimateIndex(state) * herd.animals * (1 - herd.animals / Math.max(1, capacity)));
    }
    const grazing = herd.location === 'summer' && herd.summer ? herd.summer : farm;
    const kinds = herd.location === 'summer' ? new Set(['hill']) : HOME_KINDS;
    adjustGround(state, settings, grazing.x, grazing.y, kinds, herd.animals > capacity ? -settings.overgrazeLoss : settings.recovery);
    if (herd.location === 'summer') adjustGround(state, settings, farm.x, farm.y, HOME_KINDS, settings.recovery);
    if (season === 'spring') {
      herd.summer = findSummerPasture(state, settings, farm, occupied);
      herd.wantUp = Boolean(herd.summer);
    } else if (season === 'autumn') {
      herd.wantUp = false;
    } else if (season === 'winter' && herd.location === 'summer') {
      const lost = herd.animals * settings.winterLoss;
      herd.animals -= lost;
      stats.winterLosses += lost;
      herd.location = 'home';
    }
  }
}

function pickFarmSite(state, runtime, settings, reserved) {
  const layers = state.mapLayers;
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((village) => village.center).filter(Boolean)
    : [getVillageCenter(state, runtime)].filter(Boolean);
  const occupied = occupiedSet(state);
  const existing = farms(state);
  let best = null;
  let bestScore = 0;
  const r = Math.floor(settings.farmRadius);
  for (const center of centers) {
    for (let y = Math.max(0, center.y - r); y <= Math.min(layers.height - 1, center.y + r); y += 1) {
      for (let x = Math.max(0, center.x - r); x <= Math.min(layers.width - 1, center.x + r); x += 1) {
        const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
        if (distance > r || distance < 4 || reserved.has(`${x},${y}`)) continue;
        if (!settings.farmTerrain.has(state.terrain.types[y][x])) continue;
        if (existing.some((farm) => Math.abs(farm.x - x) + Math.abs(farm.y - y) <= settings.grazeRadius * 2)) continue;
        if (!isBuildableCell(state, runtime, x, y)) continue;
        const score = grazingCapacity(state, settings, x, y, HOME_KINDS, occupied) - 0.02 * distance;
        if (score > bestScore || (score === bestScore && best && (y < best.y || (y === best.y && x < best.x)))) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
  }
  return best;
}

function planFarms(state, config, runtime, settings) {
  const record = ensureHerdingState(state);
  record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
  if (record.planned.length >= settings.maxPlanned) return;
  const need = state.production && state.production.needPerTick ? num(state.production.needPerTick.food) : 0;
  const target = need * settings.share;
  let supply = 0;
  for (const farm of farms(state)) supply += farm.herd.animals * settings.yieldPerAnimalTick;
  const expectedNew = settings.startAnimals * 3 * settings.yieldPerAnimalTick;
  if (supply + record.planned.length * expectedNew >= target) return;
  const reserved = new Set(record.planned.map((site) => `${site.x},${site.y}`));
  const site = pickFarmSite(state, runtime, settings, reserved);
  if (site) record.planned.push(site);
}

function updateHerding(state, config, runtime) {
  const settings = getHerdingSettings(config);
  if (!state.mapLayers) return;
  initPastureLayer(state, settings);
  const record = ensureHerdingState(state);
  const season = state.season && state.season.name;
  if (season && season !== record.season) {
    onSeasonChange(state, settings, season);
    record.season = season;
  }
  const salt = getSaltSettings(config).herds;
  const yearTicks = yearTicksOf(config);
  for (const farm of farms(state)) {
    const herd = farm.herd;
    let produce = herd.animals * settings.yieldPerAnimalTick * getClimateIndex(state)
      * getTechniqueFactor(state, config, 'selective_breeding')
      * (herd.location === 'summer' ? 1 : (season === 'winter' ? 0.6 : 1));
    // Livestock need salt (FISHING.md 14.2, `salt.herds`): a herd short of its lick gives less.
    if (salt.enabled) {
      const wanted = herd.animals * salt.perAnimalYear / yearTicks;
      const share = wanted > 0 ? takeSalt(state, wanted, 'herds') / wanted : 1;
      produce = composeModifiers(state, config, 'herdYield', 'food', produce, [['salt', salt.withoutSalt + (1 - salt.withoutSalt) * share]]);
    }
    herd.store = Math.min(settings.storeCap, num(herd.store) + produce);
  }
  if (Number(state.tick || 0) % settings.planInterval === 0) planFarms(state, config, runtime, settings);
}

function findFarm(state, id) {
  return farms(state).find((farm) => farm.id === id) || null;
}

registerTaskProvider({
  name: 'herd',
  demand(state, config) {
    const settings = getHerdingSettings(config);
    const out = [];
    const record = ensureHerdingState(state);
    for (const site of record.planned) {
      if (Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost)) break;
      out.push({ key: `farm:${site.x},${site.y}`, target: site, workTicks: settings.buildTicks, priority: 1, data: { action: 'build', site } });
    }
    for (const farm of farms(state)) {
      const herd = farm.herd;
      if (herd.wantUp && herd.location === 'home' && herd.summer) {
        out.push({ key: `up:${farm.id}`, target: { x: farm.x, y: farm.y }, workTicks: settings.driveTicks, priority: 2, data: { action: 'up', farmId: farm.id } });
      } else if (!herd.wantUp && herd.location === 'summer') {
        out.push({ key: `down:${farm.id}`, target: herd.summer || { x: farm.x, y: farm.y }, workTicks: settings.driveTicks, priority: 3, data: { action: 'down', farmId: farm.id } });
      } else if (num(herd.store) >= settings.tendAt) {
        const at = herd.location === 'summer' && herd.summer ? herd.summer : farm;
        out.push({ key: `tend:${farm.id}`, target: { x: at.x, y: at.y }, workTicks: settings.tendTicks, priority: 2, data: { action: 'tend', farmId: farm.id } });
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.action === 'build') {
      const { site } = job.data;
      return ensureHerdingState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y) ? site : null;
    }
    const farm = findFarm(state, job.data.farmId);
    if (!farm) return null;
    const herd = farm.herd;
    if (job.data.action === 'up') return herd.location === 'home' && herd.wantUp ? { x: farm.x, y: farm.y } : null;
    if (job.data.action === 'down') return herd.location === 'summer' && herd.summer ? herd.summer : null;
    const at = herd.location === 'summer' && herd.summer ? herd.summer : farm;
    return { x: at.x, y: at.y };
  },
  complete(state, config, job, dwarf) {
    const settings = getHerdingSettings(config);
    const record = ensureHerdingState(state);
    if (job.data.action === 'build') {
      const { site } = job.data;
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
      if (Object.keys(settings.buildCost).length) {
        if (!hasInputs(state.stockpile, settings.buildCost)) return;
        consumeInputs(state.stockpile, settings.buildCost);
      }
      const farm = createStructure(state, config, 'farm', site.x, site.y);
      farm.herd = { animals: settings.startAnimals, store: 0, location: 'home', summer: null, wantUp: false };
      state.structures.push(farm);
      record.stats.built += 1;
      return;
    }
    const farm = findFarm(state, job.data.farmId);
    if (!farm) return;
    const herd = farm.herd;
    if (job.data.action === 'up') {
      if (herd.location === 'home' && herd.summer) { herd.location = 'summer'; record.stats.drivenUp += 1; }
      return;
    }
    if (job.data.action === 'down') {
      if (herd.location === 'summer') { herd.location = 'home'; record.stats.drivenDown += 1; }
      return;
    }
    const stored = num(herd.store);
    if (stored <= 0) return;
    herd.store = 0;
    const amount = stored * getFoodWorkMultiplier(state, config);
    state.stockpile.food = num(state.stockpile.food) + amount;
    recordWorkFlow(state, 'food', 'farm', amount);
    record.stats.tended += 1;
    record.stats.food += amount;
  },
});

module.exports = { getHerdingSettings, updateHerding, farms, yearTicksOf };
