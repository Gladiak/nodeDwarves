'use strict';

// Demography (STRATEGY.md G1 V8). With `demography.enabled`:
// - Age stages: children (below `aging.adultAge`, set to the end of childhood in the v2 profile) eat a
//   `childNeed` share, apprentices (up to `apprenticeEnd`) eat `apprenticeNeed` and work at
//   `apprenticeWork` pace, elders work at `elderWork` pace (`getWorkEfficiency`, used by v2 tasks and
//   construction) and keep their experience (V9).
// - Births follow the colony's food capacity, not its stocks: prosperity is a ramp, between `sLow` and
//   `sHigh` and never below `floor` (E52), of the land's food capacity per tick over the colony's food
//   need, plus `reserveWeight` x the years of food in store. Land capacity = existing fields (fertility,
//   water, climate) + the free farmable land within reach (`freeLandUse` of its potential, refreshed every
//   `landRefreshTicks`) + herds + the sustainable take of the herd routes. Foraging and trade feed the
//   colony but do not count: they are a fallback, not the wealth of the land (with them, capacity tracked
//   population and growth only stopped when the land was full: 4,279 dwarves at 20k in a smoke run). The stock
//   factor, the growth budget and the crowding soft cap leave the birth chance; a home and the birth
//   cost stay. The family-policy lever moves the ramp (`demography.prosperity.shift`,
//   negative = bolder). With `prosperity.realized` (E70) the capacity is also capped by what the colony really
//   produces (ledger sufficiency plus the same store term), so births follow harvests, not land that could be farmed.
//   Foraging and trade enter the potential only up to `forageCap` x the need (E69). With `prosperity.labor` (W2) births
//   also slow once fetching food and water takes most of the able hands. RNG-free.

const { getLeverSetting } = require('../council/levers');
const { isBrackishCell } = require('../../state/sea');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getDemographySettings(config) {
  const raw = (config && config.demography) || {};
  const stages = raw.stages || {};
  const prosperity = raw.prosperity || {};
  return {
    enabled: raw.enabled === true,
    apprenticeEnd: Math.max(0, num(stages.apprenticeEnd, 1000)),
    childNeed: Math.max(0, num(stages.childNeed, 0.4)),
    apprenticeNeed: Math.max(0, num(stages.apprenticeNeed, 0.7)),
    apprenticeWork: Math.max(0, num(stages.apprenticeWork, 0.5)),
    elderWork: Math.max(0, num(stages.elderWork, 0.6)),
    floor: Math.min(1, Math.max(0, num(prosperity.floor, 0.05))),
    sLow: num(prosperity.sLow, 0.95),
    sHigh: num(prosperity.sHigh, 1.25),
    reserveWeight: Math.max(0, num(prosperity.reserveWeight, 0.5)),
    realized: prosperity.realized === true,
    // E71: births read a slow (`realizedTicks`) average of the real supply, and the floor fades out once the
    // colony is over its capacity (zero at `floorFadeBelow`).
    realizedTicks: Math.max(1, num(prosperity.realizedTicks, 1)),
    floorFadeBelow: Math.min(1, Math.max(0, num(prosperity.floorFadeBelow, 0))),
    // E71: births are planned on the future need, every child counted as the adult it becomes.
    futureNeed: prosperity.futureNeed === true,
    freeLandUse: Math.max(0, num(prosperity.freeLandUse, 0.6)),
    landRefresh: Math.max(1, Math.floor(num(prosperity.landRefreshTicks, 100))),
    forageCap: Math.max(0, num(prosperity.forageCap, 0.5)),
    // W2: births also follow the hands. Once fetching food and water takes more than `fullBelow` of the able adults
    // (a `smoothTicks` average) prosperity shrinks, and it reaches the floor at `zeroAbove`.
    labor: {
      enabled: Boolean(prosperity.labor && prosperity.labor.enabled === true),
      smoothTicks: Math.max(1, num(prosperity.labor && prosperity.labor.smoothTicks, 400)),
      fullBelow: Math.min(1, Math.max(0, num(prosperity.labor && prosperity.labor.fullBelow, 0.65))),
      zeroAbove: Math.min(1, Math.max(0, num(prosperity.labor && prosperity.labor.zeroAbove, 0.85))),
    },
  };
}

const SUBSISTENCE_TASKS = new Set(['farm', 'herd', 'hunt', 'preserve', 'fish', 'sail']);

// Share of the able adults fetching food and water this tick (gathering both, field, herd, hunt and preserving tasks).
function subsistenceShare(state, config) {
  const { canWork } = require('../economy/jobs');
  let able = 0;
  let subsistence = 0;
  for (const dwarf of state.dwarves || []) {
    if (!canWork(dwarf, config)) continue;
    able += 1;
    const job = dwarf.job;
    if (!job) continue;
    if ((job.type === 'gather' && (job.resource === 'food' || job.resource === 'water'))
      || (job.type === 'task' && SUBSISTENCE_TASKS.has(job.task) && !(job.data && job.data.action === 'build'))) subsistence += 1;
  }
  return able > 0 ? subsistence / able : 0;
}

// Labor factor of prosperity in [0, 1] from the slow subsistence share (W2), with that share; factor 1 while off.
function laborFactor(state, config, settings) {
  const labor = settings.labor;
  if (!labor.enabled) return { factor: 1, share: null, tick: null };
  const tick = Number(state.tick || 0);
  const now = subsistenceShare(state, config);
  const prev = state.demography && Number.isFinite(state.demography.laborShare) ? state.demography : null;
  let share = now;
  if (prev) {
    const keep = Math.pow(1 - 1 / labor.smoothTicks, Math.max(0, tick - num(prev.laborTick)));
    share = prev.laborShare * keep + now * (1 - keep);
  }
  const span = Math.max(1e-6, labor.zeroAbove - labor.fullBelow);
  return { factor: Math.min(1, Math.max(0, (labor.zeroAbove - share) / span)), share, tick };
}

function demographyEnabled(config) {
  return getDemographySettings(config).enabled;
}

function ageOf(dwarf) {
  return num(dwarf && dwarf.ageTicks);
}

function isChild(dwarf, config) {
  const adultAge = num(config && config.population && config.population.aging && config.population.aging.adultAge, 150);
  return ageOf(dwarf) < adultAge;
}

// Need-decay share of one dwarf by age stage (1 when demography is off).
function getStageNeedFactor(dwarf, config, settings = getDemographySettings(config)) {
  if (!settings.enabled) return 1;
  if (isChild(dwarf, config)) return settings.childNeed;
  if (ageOf(dwarf) < settings.apprenticeEnd) return settings.apprenticeNeed;
  return 1;
}

// Work pace of one dwarf by age stage (apprentices and elders slower; 1 when demography is off).
function getWorkEfficiency(dwarf, config, settings = getDemographySettings(config)) {
  if (!settings.enabled) return 1;
  if (dwarf && dwarf.lifeStage === 'elder') return settings.elderWork;
  if (ageOf(dwarf) < settings.apprenticeEnd) return settings.apprenticeWork;
  return 1;
}

// Population weighted by stage need (the ledger's need base).
function getNeedPopulation(state, config) {
  const settings = getDemographySettings(config);
  const dwarves = (state && state.dwarves) || [];
  if (!settings.enabled) return dwarves.length;
  let total = 0;
  for (const dwarf of dwarves) total += getStageNeedFactor(dwarf, config, settings);
  return total;
}

function yearTicksOf(config) {
  const seasons = (config && config.seasons) || {};
  return Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
}

// Food per tick the free farmable land within reach could add (cached for `landRefreshTicks`).
function freeLandPotential(state, config) {
  const settings = getDemographySettings(config);
  const agri = config.agriculture || {};
  const layers = state.mapLayers;
  if (agri.enabled !== true || !layers) return 0;
  const tick = Number(state.tick || 0);
  const cache = state.demographyLand;
  if (cache && tick - cache.tick < settings.landRefresh && cache.key === layers.terrainKey) return cache.value;
  const allowed = new Set(Array.isArray(agri.allowedTerrain) ? agri.allowedTerrain : ['fertile', 'plain']);
  const rainfed = Math.min(1, Math.max(0, num(agri.irrigation && agri.irrigation.rainfedYield, 0.45)));
  const reach = Math.max(2, num(agri.farmRadius, 22));
  const occupied = new Set((state.structures || []).map((s) => `${s.x},${s.y}`));
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((v) => v.center).filter(Boolean)
    : [state.villageCenter].filter(Boolean);
  if (!centers.length && state.dwarves.length) centers.push({ x: Math.round(state.dwarves.reduce((q, d) => q + d.x, 0) / state.dwarves.length), y: Math.round(state.dwarves.reduce((q, d) => q + d.y, 0) / state.dwarves.length) });
  const seen = new Set();
  let sum = 0;
  for (const c of centers) {
    for (let y = Math.max(0, c.y - reach); y <= Math.min(layers.height - 1, c.y + reach); y += 1) {
      for (let x = Math.max(0, c.x - reach); x <= Math.min(layers.width - 1, c.x + reach); x += 1) {
        const index = y * layers.width + x;
        if (seen.has(index) || Math.abs(x - c.x) + Math.abs(y - c.y) > reach) continue;
        seen.add(index);
        if (!allowed.has(state.terrain.types[y][x]) || occupied.has(`${x},${y}`)) continue;
        sum += layers.fertility[index] * (rainfed + (1 - rainfed) * Math.min(1, Math.max(0, layers.irrigation[index])));
      }
    }
  }
  const climate = state.climate && state.climate.current ? num(state.climate.current.index, 1) : 1;
  const value = sum * settings.freeLandUse * num(agri.harvestPerField, 14) * climate / yearTicksOf(config);
  state.demographyLand = { tick, key: layers.terrainKey, value };
  return value;
}

// Land food capacity per tick (see header).
function potentialFoodPerTick(state, config) {
  const yearTicks = yearTicksOf(config);
  const climate = state.climate && state.climate.current ? num(state.climate.current.index, 1) : 1;
  let total = 0;
  const agri = config.agriculture || {};
  const layers = state.mapLayers;
  if (agri.enabled === true && layers) {
    const rainfed = Math.min(1, Math.max(0, num(agri.irrigation && agri.irrigation.rainfedYield, 0.45)));
    for (const field of state.structures || []) {
      if (field.type !== 'field' || !field.crop || field.crop.resting) continue;
      const index = field.y * layers.width + field.x;
      const water = rainfed + (1 - rainfed) * Math.min(1, Math.max(0, layers.irrigation[index]));
      total += num(agri.harvestPerField, 14) * layers.fertility[index] * water * climate / yearTicks;
    }
  }
  const herding = config.herding || {};
  if (herding.enabled === true) {
    for (const farm of state.structures || []) {
      if (farm.type === 'farm' && farm.herd) total += num(farm.herd.animals) * num(herding.yieldPerAnimalTick, 0.004) * climate;
    }
  }
  const hunting = config.hunting || {};
  if (hunting.enabled === true && state.hunting && Array.isArray(state.hunting.routes)) {
    const intensity = Math.min(1, Math.max(0, getLeverSetting(state, 'hunting.intensity', num(hunting.intensity, 0.15))));
    // With the herds on their ranges (E195) the take is held to the herd's sustainable yield, growth x K / 4.
    const ranges = hunting.ranges && hunting.ranges.enabled === true;
    const growth = num(hunting.ranges && hunting.ranges.growthRate, 0.25);
    for (const route of state.hunting.routes) {
      const take = num(route.capacity) * intensity * 2;
      total += (ranges && route.carrying !== undefined ? Math.min(take, growth * num(route.carrying) / 4) : take) / yearTicks;
    }
  }
  // Fishing (FISHING.md 5.9): each fished body at most its sustainable yield.
  const fish = config.fishing && config.fishing.enabled === true ? require('../land/fishery').fishCapacityPerTick(state, config, yearTicks) : 0;
  if (fish > 0) total += fish;
  total += freeLandPotential(state, config);
  // Foraging and trade feed the colony too, counted from the ledger up to `forageCap` of the need (with no
  // cap capacity tracked population; without them the throttle bit below what the colony could feed, E68).
  const ledger = state.production;
  const need = num(ledger && ledger.needPerTick && ledger.needPerTick.food);
  if (ledger && ledger.totals && ledger.ema && num(ledger.ema.weight) > 0 && need > 0) {
    const produced = ledger.totals.produced.food || {};
    const realised = ['terrain', 'pasture', 'node', 'merchant', 'camps', 'events'];
    const all = Object.entries(produced).filter(([k]) => !['storage', 'other', 'cycleReset'].includes(k)).reduce((a, [, v]) => a + v, 0);
    const share = all > 0 ? realised.reduce((a, k) => a + num(produced[k]), 0) / all : 0;
    total += Math.min(getDemographySettings(config).forageCap * need, share * num(ledger.ema.supply.food) / num(ledger.ema.weight, 1));
  }
  return total;
}

// Water a colony can draw per tick: river and lake tiles within reach of a settlement (one trip per tile
// cooldown) plus the recharge of its wells (cached with the free-land value).
function potentialWaterPerTick(state, config) {
  const layers = state.mapLayers;
  if (!layers || !state.terrain) return Infinity;
  const tick = Number(state.tick || 0);
  const cache = state.demographyWater;
  const refresh = getDemographySettings(config).landRefresh;
  if (cache && tick - cache.tick < refresh && cache.key === layers.terrainKey) return cache.value;
  const reach = Math.max(2, num(config.agriculture && config.agriculture.farmRadius, 14)) + 4;
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((v) => v.center).filter(Boolean)
    : [state.villageCenter].filter(Boolean);
  const seen = new Set();
  // Natural drinking sources are the terrain types water may be fetched from (v2: rivers only, E70).
  const allowed = config.resources && config.resources.terrainAllowed && config.resources.terrainAllowed.water;
  const sources = new Set(Array.isArray(allowed) ? allowed : ['river', 'lake']);
  let tiles = 0;
  for (const c of centers) {
    for (let y = Math.max(0, c.y - reach); y <= Math.min(layers.height - 1, c.y + reach); y += 1) {
      for (let x = Math.max(0, c.x - reach); x <= Math.min(layers.width - 1, c.x + reach); x += 1) {
        const index = y * layers.width + x;
        if (seen.has(index) || Math.abs(x - c.x) + Math.abs(y - c.y) > reach) continue;
        seen.add(index);
        if (sources.has(state.terrain.types[y][x]) && !isBrackishCell(state.terrain, x, y)) tiles += 1;
      }
    }
  }
  const resources = config.resources || {};
  const cooldown = Math.max(1, num(resources.terrainCooldownTicks && (resources.terrainCooldownTicks.water ?? resources.terrainCooldownTicks.default), 55));
  const yieldPerTrip = num(config.jobs && config.jobs.gatherYield && config.jobs.gatherYield.water, 1);
  const regen = resources.nodeRegen || {};
  // A coastal well turned brackish gives nothing; cisterns count at their yearly mean (coastal water, FISHING.md 5.8).
  const wells = (state.nodes || []).filter((node) => node.id === 'water' && !node.brackish && node.source !== 'cistern').length;
  // Winter yields and regen fall (season modifiers): count the lean season, not the average.
  const modifiers = Object.values((config.seasons && config.seasons.modifiers) || { s: { gatherYield: 1, nodeRegen: 1 } });
  const lean = Math.max(0.1, Math.min(...modifiers.map((m) => num(m.gatherYield, 1))));
  // A well gives what it regains, at the lean season's node regen (whole units unless water keeps fractions), not
  // the gather yield: counting it at regen x gatherYield (0.45) overstated a winter well 2.25 times (Q1).
  const amount = num(regen.amount, 5);
  const fractional = Array.isArray(regen.fractional) && regen.fractional.includes('water');
  const perNode = Math.min(...modifiers.map((m) => {
    const delta = amount * num(m.nodeRegen, 1);
    return fractional ? delta : Math.floor(delta);
  })) / Math.max(1, num(regen.intervalTicks, 35));
  const honest = getHonestWaterSettings(config);
  const value = honest.enabled
    ? honestWaterPerTick(state, config, honest, { centers, sources, cooldown, yieldPerTrip, perNode, lean })
    : tiles * yieldPerTrip / cooldown * lean + wells * perNode;
  const cisterns = config.coastalWater && config.coastalWater.enabled === true ? require('../economy/coastal_water').cisternWaterPerTick(state, config) : 0;
  const total = cisterns > 0 ? value + cisterns : value;
  state.demographyWater = { tick, key: layers.terrainKey, value: total };
  return total;
}

// Honest water capacity settings (STRATEGY.md P1b, `waterWorks.honestCapacity`).
function getHonestWaterSettings(config) {
  const raw = (config && config.waterWorks && config.waterWorks.honestCapacity) || {};
  return {
    enabled: raw.enabled === true,
    laborShare: Math.min(1, Math.max(0, num(raw.laborShare, 0.25))),
    maxRadius: Math.max(1, Math.floor(num(raw.maxRadius, 40))),
    ticksPerStep: Math.max(0, num(raw.ticksPerStep, 1.3)),
  };
}

// Honest water capacity (P1b): the water `laborShare` of the adults able to work can bring in a lean season.
// Sources (well nodes, river and lake tiles within `maxRadius` steps of a village centre) are taken cheapest
// first; each gives at most its recharge (a well's node regen, a tile one trip per cooldown) and costs
// (2 x distance x ticksPerStep + gatherTicks) / yield gatherer-ticks per unit, until the labor budget is spent.
function honestWaterPerTick(state, config, honest, base) {
  const { canWork } = require('../economy/jobs');
  const able = (state.dwarves || []).filter((dwarf) => canWork(dwarf, config)).length;
  let labor = honest.laborShare * able;
  if (!(labor > 0) || !base.centers.length) return 0;
  const gatherTicks = Math.max(1, num(config.jobs && config.jobs.gatherTicks && config.jobs.gatherTicks.water, 2));
  const perTrip = Math.max(1e-6, base.yieldPerTrip * base.lean);
  const distanceTo = (x, y) => Math.min(...base.centers.map((c) => Math.abs(x - c.x) + Math.abs(y - c.y)));
  const cost = (distance) => (2 * distance * honest.ticksPerStep + gatherTicks) / perTrip;
  const list = [];
  for (const node of state.nodes || []) {
    if (node.id === 'water' && !node.brackish && node.source !== 'cistern') list.push({ rate: base.perNode, cost: cost(distanceTo(node.x, node.y)) });
  }
  const layers = state.mapLayers;
  const seen = new Set();
  for (const c of base.centers) {
    for (let y = Math.max(0, c.y - honest.maxRadius); y <= Math.min(layers.height - 1, c.y + honest.maxRadius); y += 1) {
      for (let x = Math.max(0, c.x - honest.maxRadius); x <= Math.min(layers.width - 1, c.x + honest.maxRadius); x += 1) {
        const index = y * layers.width + x;
        if (seen.has(index) || Math.abs(x - c.x) + Math.abs(y - c.y) > honest.maxRadius) continue;
        seen.add(index);
        if (base.sources.has(state.terrain.types[y][x]) && !isBrackishCell(state.terrain, x, y)) list.push({ rate: perTrip / base.cooldown, cost: cost(distanceTo(x, y)) });
      }
    }
  }
  list.sort((a, b) => a.cost - b.cost);
  let total = 0;
  for (const source of list) {
    const need = source.rate * source.cost;
    if (need <= labor) {
      total += source.rate;
      labor -= need;
    } else {
      total += labor / source.cost;
      break;
    }
  }
  return total;
}

// Prosperity factor of the birth chance and its inputs (kept in state for telemetry).
function computeProsperity(state, config) {
  const settings = getDemographySettings(config);
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
  const potential = potentialFoodPerTick(state, config);
  const stores = num(state.stockpile && state.stockpile.food) + num(state.stockpile && state.stockpile.provisions);
  const storeYears = need > 0 ? stores / (need * yearTicksOf(config)) : 1;
  const foodCapacity = need > 0 ? potential / need + settings.reserveWeight * Math.min(1, storeYears) : 2;
  // Water limits too (a colony that outgrew its water died of thirst with full food stores at 20k).
  const needWater = num(state.production && state.production.needPerTick && state.production.needPerTick.water);
  const water = potentialWaterPerTick(state, config);
  const waterStoreYears = needWater > 0 ? num(state.stockpile && state.stockpile.water) / (needWater * yearTicksOf(config)) : 1;
  const waterCapacity = needWater > 0 ? water / needWater + settings.reserveWeight * Math.min(1, waterStoreYears) : 2;
  // Births follow what the colony really produces too (E70): the ledger's one-year supply over the need, plus the
  // same store term. Land that could be farmed is not food yet, so a colony grows only after its harvests do.
  const ledger = state.production && state.production.sufficiency;
  // Stores carry a colony through a bad year; they add to the realized term only once harvests meet the need (E71).
  let realizedSupply = settings.realized && ledger && need > 0 ? num(ledger.food) : Infinity;
  if (Number.isFinite(realizedSupply) && settings.realizedTicks > 1) {
    const tick = Number(state.tick || 0);
    const prev = state.demography && Number.isFinite(state.demography.slowSupply) ? state.demography : null;
    if (!prev) {
      // A new colony starts neutral (supply = need), not from the first tick's empty books: seeding the slow
      // average with tick 2's zero kept births at 0 for 800-1,300 ticks with plenty of food (Q1).
      realizedSupply = Math.max(realizedSupply, 1);
    } else {
      const dt = Math.max(0, tick - num(prev.slowTick));
      const keep = Math.pow(1 - 1 / settings.realizedTicks, dt);
      realizedSupply = prev.slowSupply * keep + realizedSupply * (1 - keep);
    }
  }
  const slowSupply = realizedSupply;
  // Children eat a share today and a whole portion tomorrow: production terms are judged against the head count.
  const future = settings.futureNeed && state.dwarves && state.dwarves.length > 0
    ? Math.max(1, state.dwarves.length / Math.max(1e-9, getNeedPopulation(state, config))) : 1;
  realizedSupply /= future;
  const realizedFood = realizedSupply < 1 ? realizedSupply : realizedSupply + settings.reserveWeight * Math.min(1, storeYears);
  // Water is fetched on demand, so its measured supply follows consumption, not capacity: water keeps the land term.
  const capacity = Math.min(
    future > 1 ? (foodCapacity - settings.reserveWeight * Math.min(1, storeYears)) / future + settings.reserveWeight * Math.min(1, storeYears) : foodCapacity,
    future > 1 ? (waterCapacity - settings.reserveWeight * Math.min(1, waterStoreYears)) / future + settings.reserveWeight * Math.min(1, waterStoreYears) : waterCapacity,
    realizedFood,
  );
  const shift = getLeverSetting(state, 'demography.prosperity.shift', 0);
  // The family lever moves the ramp, but never below the over-capacity limit (`floorFadeBelow`): the lever chooses
  // how close to the limit a colony grows, it cannot lift the limit (E71 review).
  const low = settings.floorFadeBelow > 0 ? Math.max(settings.floorFadeBelow, settings.sLow + shift) : settings.sLow + shift;
  const high = Math.max(low + 0.01, settings.sHigh + shift);
  const ramp = Math.min(1, Math.max(0, (capacity - low) / (high - low)));
  const floorShare = settings.floorFadeBelow > 0 && capacity < settings.sLow
    ? Math.min(1, Math.max(0, (capacity - settings.floorFadeBelow) / Math.max(1e-6, settings.sLow - settings.floorFadeBelow))) : 1;
  const labor = laborFactor(state, config, settings);
  const prosperity = settings.floor * floorShare + (1 - settings.floor) * ramp * labor.factor;
  state.demography = { capacity, potential, need, storeYears, prosperity, foodCapacity, waterCapacity,
    slowSupply: Number.isFinite(slowSupply) ? slowSupply : null, slowTick: Number(state.tick || 0), future,
    realizedFood: Number.isFinite(realizedFood) ? realizedFood : null };
  if (settings.labor.enabled) Object.assign(state.demography, { laborShare: labor.share, laborTick: labor.tick, labor: labor.factor });
  return prosperity;
}

// Refresh the demography record every tick (slow real supply, capacity, prosperity), so the council and the
// observation never read a stale value while no couple can breed (E71 review). RNG-free.
function updateDemography(state, config) {
  if (!demographyEnabled(config)) return;
  computeProsperity(state, config);
}

module.exports = {
  updateDemography,
  getDemographySettings, demographyEnabled, getStageNeedFactor, getWorkEfficiency, getNeedPopulation, computeProsperity,
  potentialWaterPerTick, subsistenceShare,
};
