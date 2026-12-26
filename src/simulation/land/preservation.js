'use strict';

// Food preservation (STRATEGY.md G1 V5): fresh food spoils fast
// (`spoilage.freshPerTick`, about half within a season) and provisions (smoked meat, grain, cheese)
// slowly; granaries hold provisions (`granaryCapacity` each); workers at a granary turn fresh food into
// provisions (`preserve` tasks, a `loss` share is lost) while provisions are below the winter reserve
// target (`reserveYears` of the colony's food need, lever path `preservation.reserveYears`) and fresh food
// stays above a working reserve. Dwarves eat fresh food first, then provisions (population
// `consumeResources`). A planner adds granaries when the target outgrows their capacity; granaries keep
// off fertile land (V14 zoning). RNG-free.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { recordWorkFlow } = require('../economy/production_ledger');
const { createStructure, getVillageCenter, isBuildableCell } = require('../economy/structures');
const { hasInputs, consumeInputs } = require('../economy/resources');
const { getLeverSetting } = require('../council/levers');
const { getTechniqueFactor } = require('../people/knowledge');
const { fishingEnabled, slowProvisionFactor, settleSlowProvisions, ensureFisheryState } = require('./fishery');
const { getSaltSettings, saltStock, takeSalt, herdSaltReserve } = require('../economy/salt');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getPreservationSettings(config) {
  const raw = (config && config.preservation) || {};
  const spoilage = raw.spoilage || {};
  const plan = raw.plan || {};
  return {
    freshSpoil: Math.min(1, Math.max(0, num(spoilage.freshPerTick, 0.004))),
    // STRUGGLE.md 4.12: threshed grain among the fresh food keeps as grain does (0: it spoils like the rest).
    grainSpoil: Math.min(1, Math.max(0, num(spoilage.grainPerTick, 0))),
    provisionSpoil: Math.min(1, Math.max(0, num(spoilage.provisionsPerTick, 0.0002))),
    granaryCapacity: Math.max(1, num(raw.granaryCapacity, 150)),
    batch: Math.max(1, num(raw.batch, 10)),
    loss: Math.min(1, Math.max(0, num(raw.loss, 0.1))),
    preserveTicks: Math.max(1, num(raw.preserveTicks, 12)),
    reserveYears: Math.max(0, num(raw.reserveYears, 0.35)),
    workingReserveYears: Math.max(0, num(raw.workingReserveYears, 0.06)),
    workersPerGranary: Math.max(1, Math.floor(num(raw.workersPerGranary, 2))),
    planInterval: Math.max(1, num(plan.intervalTicks, 100)),
    buildCost: plan.buildCost || { wood: 8, stone: 4 },
    buildTicks: Math.max(1, num(plan.buildTicks, 50)),
    siteRadius: Math.max(2, num(plan.siteRadius, 10)),
    // E143-E144: when no site is left within `siteRadius` (a large village fills it), search out to this radius
    // (25 adopted); equal to `siteRadius` keeps the old planner, where a big colony stops adding granaries.
    maxSiteRadius: Math.max(2, num(plan.maxSiteRadius, num(plan.siteRadius, 10))),
    avoidTerrain: new Set(Array.isArray(plan.avoidTerrain) ? plan.avoidTerrain : ['fertile']),
  };
}

function granaries(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'granary');
}

function ensurePreservationState(state) {
  if (!state.preservation || typeof state.preservation !== 'object') {
    state.preservation = { planned: [], stats: { built: 0, preserved: 0, spoiledFresh: 0, spoiledProvisions: 0 } };
  }
  return state.preservation;
}

function yearNeed(state, config) {
  const seasons = (config && config.seasons) || {};
  const yearTicks = Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
  return num(state.production && state.production.needPerTick && state.production.needPerTick.food) * yearTicks;
}

function reserveTarget(state, config, settings) {
  const years = Math.max(0, getLeverSetting(state, 'preservation.reserveYears', settings.reserveYears));
  return Math.min(granaries(state).length * settings.granaryCapacity, yearNeed(state, config) * years);
}

// The nearest buildable granary site within `siteRadius`, else within `maxSiteRadius` when that is larger.
function pickGranarySite(state, runtime, settings, reserved) {
  const near = pickGranarySiteWithin(state, runtime, settings, reserved, settings.siteRadius);
  if (near || settings.maxSiteRadius <= settings.siteRadius) return near;
  return pickGranarySiteWithin(state, runtime, settings, reserved, settings.maxSiteRadius);
}

function pickGranarySiteWithin(state, runtime, settings, reserved, radius) {
  const center = getVillageCenter(state, runtime);
  if (!center) return null;
  let best = null;
  let bestDistance = Infinity;
  const r = Math.floor(radius);
  for (let y = center.y - r; y <= center.y + r; y += 1) {
    for (let x = center.x - r; x <= center.x + r; x += 1) {
      const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
      if (distance > r || distance < 2 || distance >= bestDistance || reserved.has(`${x},${y}`)) continue;
      const type = state.terrain && state.terrain.types[y] && state.terrain.types[y][x];
      if (!type || settings.avoidTerrain.has(type)) continue;
      if (!isBuildableCell(state, runtime, x, y)) continue;
      best = { x, y };
      bestDistance = distance;
    }
  }
  return best;
}

// Per-tick: spoilage of fresh food and provisions, and granary planning.
function updatePreservation(state, config, runtime) {
  const settings = getPreservationSettings(config);
  const record = ensurePreservationState(state);
  const stock = state.stockpile;
  const grain = settings.grainSpoil > 0 ? Math.min(num(stock.food), num(state.agriculture && state.agriculture.grain)) : 0;
  const grainLoss = grain * settings.grainSpoil;
  const freshLoss = grain > 0 ? (num(stock.food) - grain) * settings.freshSpoil + grainLoss : num(stock.food) * settings.freshSpoil;
  if (grain > 0) state.agriculture.grain -= grainLoss;
  // Dried and salted fish among the provisions keeps longer (fishing, FISHING.md 5.6).
  const fish = fishingEnabled(config) && state.fishery;
  const provisionRate = settings.provisionSpoil * getTechniqueFactor(state, config, 'smoking');
  const provisionLoss = fish ? num(stock.provisions) * provisionRate * slowProvisionFactor(state, config) : num(stock.provisions) * settings.provisionSpoil * getTechniqueFactor(state, config, 'smoking');
  stock.food = Math.max(0, num(stock.food) - freshLoss);
  if (stock.provisions !== undefined) stock.provisions = Math.max(0, num(stock.provisions) - provisionLoss);
  if (fish) settleSlowProvisions(state, config, provisionRate);
  record.stats.spoiledFresh += freshLoss;
  record.stats.spoiledProvisions += provisionLoss;
  if (Number(state.tick || 0) % settings.planInterval === 0) {
    record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
    const years = Math.max(0, getLeverSetting(state, 'preservation.reserveYears', settings.reserveYears));
    const wanted = yearNeed(state, config) * years;
    if (record.planned.length === 0 && granaries(state).length * settings.granaryCapacity < wanted) {
      const site = pickGranarySite(state, runtime, settings, new Set());
      if (site) record.planned.push(site);
    }
  }
}

registerTaskProvider({
  name: 'preserve',
  demand(state, config) {
    const settings = getPreservationSettings(config);
    const record = ensurePreservationState(state);
    const out = [];
    for (const site of record.planned) {
      if (Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost)) break;
      out.push({ key: `granary:${site.x},${site.y}`, target: site, workTicks: settings.buildTicks, priority: 1, data: { action: 'build', site } });
    }
    const target = reserveTarget(state, config, settings);
    const working = yearNeed(state, config) * settings.workingReserveYears;
    if (num(state.stockpile.provisions) < target && num(state.stockpile.food) > working + settings.batch) {
      for (const granary of granaries(state)) {
        for (let n = 0; n < settings.workersPerGranary; n += 1) {
          out.push({ key: `preserve:${granary.id}:${n}`, target: { x: granary.x, y: granary.y }, workTicks: settings.preserveTicks, priority: 2, data: { action: 'preserve', granaryId: granary.id } });
        }
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.action === 'build') {
      const { site } = job.data;
      return ensurePreservationState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y) ? site : null;
    }
    const granary = granaries(state).find((entry) => entry.id === job.data.granaryId);
    return granary ? { x: granary.x, y: granary.y } : null;
  },
  complete(state, config, job) {
    const settings = getPreservationSettings(config);
    const record = ensurePreservationState(state);
    if (job.data.action === 'build') {
      const { site } = job.data;
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
      if (Object.keys(settings.buildCost).length) {
        if (!hasInputs(state.stockpile, settings.buildCost)) return;
        consumeInputs(state.stockpile, settings.buildCost);
      }
      state.structures.push(createStructure(state, config, 'granary', site.x, site.y));
      record.stats.built += 1;
      return;
    }
    const target = reserveTarget(state, config, settings);
    const working = yearNeed(state, config) * settings.workingReserveYears;
    const room = Math.max(0, target - num(state.stockpile.provisions));
    const amount = Math.min(settings.batch, Math.max(0, num(state.stockpile.food) - working), room / Math.max(1e-9, 1 - settings.loss));
    if (amount <= 0) return;
    // With salt in store beyond the herds' reserve the batch's meat and cheese are salted (FISHING.md 14.2,
    // `salt.preserve`): a smaller loss, and the batch keeps at the salted fish's rate among the provisions.
    const salt = getSaltSettings(config).preserve;
    const saltWanted = salt.enabled ? amount * salt.perFood : 0;
    const salted = saltWanted > 0 && saltStock(state) - saltWanted >= herdSaltReserve(state, config, salt.herdReserveYears);
    const made = amount * (1 - (salted ? salt.loss : settings.loss * getTechniqueFactor(state, config, 'smoking')));
    if (salted) {
      takeSalt(state, saltWanted, 'preserve');
      const fishery = ensureFisheryState(state);
      fishery.slow.salted = num(fishery.slow.salted) + made;
    }
    state.stockpile.food = num(state.stockpile.food) - amount;
    state.stockpile.provisions = num(state.stockpile.provisions) + made;
    recordWorkFlow(state, 'food', 'preserving', -amount);
    recordWorkFlow(state, 'provisions', 'preserving', made);
    record.stats.preserved += made;
  },
});

module.exports = { getPreservationSettings, updatePreservation, granaries };
