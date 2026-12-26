'use strict';

// Expansion and outposts (STRATEGY.md G1 V11). New settlements
// are founded by decision instead of at population thresholds (villages.js): when the land capacity of
// the existing settlements runs short (demography capacity below `expandBelow`, moved by the expansion
// lever `outposts.expansion`) and every settlement holds at least `minPopulationPer` dwarves, the best
// valley at least `minDistance` tiles from every settlement (free farmable land and pasture within
// farming reach, near water) is chosen, builders raise an outpost hall there (`found` task, materials and
// labor), and on completion the outpost becomes a settlement (`foundVillage`): fields, farms, lodges and
// granaries plan around it and roads link it. Food stays in the shared stockpile (hauling between
// settlements is left out of v2). RNG-free.

const { registerTaskProvider } = require('./v2_tasks');
const { createStructure, isBuildableCell } = require('./structures');
const { hasInputs, consumeInputs } = require('./resources');
const { getLeverSetting } = require('../council/levers');
const { foundVillage } = require('./villages');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getOutpostSettings(config) {
  const raw = (config && config.outposts) || {};
  return {
    minDistance: Math.max(4, num(raw.minDistance, 15)),
    // X2 (S5): null means no cap; outposts then stop where no site keeps `minDistance` from every settlement.
    maxOutposts: raw.maxOutposts === null ? Infinity : Math.max(0, Math.floor(num(raw.maxOutposts, 4))),
    minPopulationPer: Math.max(1, num(raw.minPopulationPer, 70)),
    // E301: the dwarves per settlement that are enough once no village has a site left for a well it needs (0: off).
    dryPopulationPer: Math.max(0, num(raw.dryPopulationPer)),
    expandLow: num(raw.expandBelowLow, 1.0),
    expandHigh: num(raw.expandBelowHigh, 1.4),
    expansion: Math.min(1, Math.max(0, num(raw.expansion, 0.4))),
    founders: Math.max(1, Math.floor(num(raw.founders, 8))),
    hallCost: raw.hallCost || { wood: 20, stone: 10 },
    hallTicks: Math.max(1, num(raw.hallTicks, 120)),
    planInterval: Math.max(1, num(raw.planIntervalTicks, 200)),
    step: Math.max(1, Math.floor(num(raw.searchStep, 2))),
  };
}

function ensureOutpostState(state) {
  if (!state.outposts || typeof state.outposts !== 'object') {
    state.outposts = { planned: null, stats: { founded: 0 } };
  }
  return state.outposts;
}

function settlementCenters(state) {
  return (Array.isArray(state.villages) ? state.villages : []).map((village) => village.center).filter(Boolean);
}

// The settlements that count for expansion: a fishing hamlet (FISHING.md 13, an outpost founded with
// `reason: 'fishing'`) farms no valley, so it neither takes an outpost's place nor raises the population the next one
// waits for.
function farmSettlementCount(state) {
  const hamlets = new Set((state.structures || []).filter((s) => s && s.type === 'outpost' && s.fishing === true).map((s) => `${s.x},${s.y}`));
  const centers = settlementCenters(state);
  return hamlets.size ? centers.filter((c) => !hamlets.has(`${c.x},${c.y}`)).length : centers.length;
}

// Value of a candidate site: free farmable land (fertility x water) and pasture within farming reach.
function siteValue(state, config, x0, y0, occupied) {
  const layers = state.mapLayers;
  const agri = config.agriculture || {};
  const allowed = new Set(Array.isArray(agri.allowedTerrain) ? agri.allowedTerrain : ['fertile', 'plain']);
  const rainfed = Math.min(1, Math.max(0, num(agri.irrigation && agri.irrigation.rainfedYield, 0.45)));
  const reach = Math.max(2, Math.floor(num(agri.farmRadius, 14)));
  let value = 0;
  for (let y = Math.max(0, y0 - reach); y <= Math.min(layers.height - 1, y0 + reach); y += 1) {
    for (let x = Math.max(0, x0 - reach); x <= Math.min(layers.width - 1, x0 + reach); x += 1) {
      if (Math.abs(x - x0) + Math.abs(y - y0) > reach || occupied.has(`${x},${y}`)) continue;
      const index = y * layers.width + x;
      if (allowed.has(state.terrain.types[y][x])) {
        value += layers.fertility[index] * (rainfed + (1 - rainfed) * Math.min(1, Math.max(0, layers.irrigation[index])));
      }
      value += 0.3 * num(layers.pastureCapacity[index]);
    }
  }
  return value;
}

function pickOutpostSite(state, config, runtime, settings) {
  const layers = state.mapLayers;
  const centers = settlementCenters(state);
  const occupied = new Set((state.structures || []).map((s) => `${s.x},${s.y}`));
  let best = null;
  let bestValue = 0;
  for (let y = 2; y < layers.height - 2; y += settings.step) {
    for (let x = 2; x < layers.width - 2; x += settings.step) {
      if (centers.some((c) => Math.abs(c.x - x) + Math.abs(c.y - y) < settings.minDistance)) continue;
      if (layers.waterDistance[y * layers.width + x] > 8) continue;
      if (!isBuildableCell(state, runtime, x, y)) continue;
      const value = siteValue(state, config, x, y, occupied);
      if (value > bestValue) { bestValue = value; best = { x, y }; }
    }
  }
  return best;
}

// `wellSitesSpent` tells whether the colony needs a well and no village has a site for it (water_works.js, handed in by
// the orchestrator because the water works stand above this module).
function updateOutposts(state, config, runtime, wellSitesSpent = () => false) {
  const settings = getOutpostSettings(config);
  if (!state.mapLayers) return;
  const record = ensureOutpostState(state);
  if (record.planned && !isBuildableCell(state, runtime, record.planned.x, record.planned.y)) record.planned = null;
  if (record.planned || Number(state.tick || 0) % settings.planInterval !== 0) return;
  const settlements = farmSettlementCount(state);
  if (settlements >= 1 + settings.maxOutposts) return;
  const expansion = Math.min(1, Math.max(0, getLeverSetting(state, 'outposts.expansion', settings.expansion)));
  const expandBelow = settings.expandLow + (settings.expandHigh - settings.expandLow) * expansion;
  const capacity = state.demography ? num(state.demography.capacity, 2) : 2;
  if (capacity >= expandBelow) return;
  // E301: a village whose water is spent holds fewer dwarves than `minPopulationPer`, so it would never grow enough
  // to found the next one: such a colony looks for new water at `dryPopulationPer`.
  if (state.dwarves.length < settings.minPopulationPer * settlements) {
    if (!(settings.dryPopulationPer > 0) || state.dwarves.length < settings.dryPopulationPer * settlements) return;
    if (!wellSitesSpent()) return;
  }
  record.planned = pickOutpostSite(state, config, runtime, settings);
}

registerTaskProvider({
  name: 'outpost',
  demand(state, config) {
    const settings = getOutpostSettings(config);
    const site = ensureOutpostState(state).planned;
    if (!site) return [];
    if (Object.keys(settings.hallCost).length && !hasInputs(state.stockpile, settings.hallCost)) return [];
    return [{ key: `outpost:${site.x},${site.y}`, target: site, workTicks: settings.hallTicks, priority: 2, data: { action: 'build', site } }];
  },
  resolve(state, config, job) {
    const site = ensureOutpostState(state).planned;
    return site && site.x === job.data.site.x && site.y === job.data.site.y ? site : null;
  },
  complete(state, config, job) {
    const settings = getOutpostSettings(config);
    const record = ensureOutpostState(state);
    const { site } = job.data;
    if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) {
      record.planned = null;
      return;
    }
    // Q1: without the materials the plan stays, so the task comes back once they are in store.
    if (Object.keys(settings.hallCost).length) {
      if (!hasInputs(state.stockpile, settings.hallCost)) return;
      consumeInputs(state.stockpile, settings.hallCost);
    }
    record.planned = null;
    const hall = createStructure(state, config, 'outpost', site.x, site.y);
    if (site.reason === 'fishing') hall.fishing = true;
    state.structures.push(hall);
    foundVillage(state, config, site, settings.founders);
    record.stats.founded += 1;
  },
});

module.exports = { getOutpostSettings, updateOutposts, farmSettlementCount };
