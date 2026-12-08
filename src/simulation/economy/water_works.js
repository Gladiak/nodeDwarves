'use strict';

// Water works (STRATEGY.md G1, water capacity). With `waterWorks.enabled` (needs map layers and
// demography), wells are planned from the colony's water capacity instead of its water stock: when the
// water it can draw (river and lake tiles within reach at their trip cooldown, plus well recharge;
// demography `potentialWaterPerTick`) falls below `coverage` x the water need, builders dig a well near the
// village core (off fertile land) as a v2 task; the well taps the aquifer (a water node with the usual
// recharge). The old stock-triggered well paths stay as they are. RNG-free.

const { registerTaskProvider } = require('./v2_tasks');
const { createStructure, getVillageCenter, isBuildableCell } = require('./structures');
const { hasInputs, consumeInputs, createResourceNode } = require('./resources');
const { isBrackishCell } = require('../../state/sea');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getWaterWorksSettings(config) {
  const raw = (config && config.waterWorks) || {};
  return {
    enabled: raw.enabled === true,
    coverage: Math.max(0, num(raw.coverage, 1.3)),
    planInterval: Math.max(1, Math.floor(num(raw.planIntervalTicks, 100))),
    siteRadius: Math.max(2, Math.floor(num(raw.siteRadius, 10))),
    // E149: once no site is left within `siteRadius`, the search widens to `maxSiteRadius` (equal: no wider search),
    // so a village hemmed in by fields, buildings and a river that cannot carry its need still gets wells.
    maxSiteRadius: Math.max(2, Math.floor(num(raw.maxSiteRadius, num(raw.siteRadius, 10)))),
    buildCost: raw.buildCost || { wood: 12, stone: 10 },
    buildTicks: Math.max(1, num(raw.buildTicks, 45)),
    // X2 (S5): null means no cap; wells stop where the capacity covers the need or no site is left.
    maxWells: raw.maxWells === null ? Infinity : Math.max(0, Math.floor(num(raw.maxWells, 40))),
    minSourceDistance: Math.max(0, Math.floor(num(raw.minSourceDistance, 0))),
    // E176: the work plan gathers a waiting well's materials up to its cost (work_plan `plannedWellInputs`).
    gatherCost: raw.gatherCost === true,
    // E176: a well's materials are paid when a builder takes the task (kept for the plan if the work is cut short),
    // so builds that finish sooner cannot spend them while the builder walks and digs.
    payAtStart: raw.payAtStart === true,
  };
}

function ensureWaterWorksState(state) {
  if (!state.waterWorks || typeof state.waterWorks !== 'object') state.waterWorks = { planned: null, stats: { dug: 0 } };
  return state.waterWorks;
}

function updateWaterWorks(state, config, runtime) {
  const settings = getWaterWorksSettings(config);
  if (!settings.enabled || Number(state.tick || 0) % settings.planInterval !== 0) return;
  const record = ensureWaterWorksState(state);
  if (record.planned && !isBuildableCell(state, runtime, record.planned.x, record.planned.y)) record.planned = null;
  if (record.planned) return;
  const { potentialWaterPerTick } = require('../people/demography');
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.water);
  if (!(need > 0)) return;
  const wells = (state.structures || []).filter((s) => s.type === 'well').length;
  if (wells >= settings.maxWells) return;
  if (potentialWaterPerTick(state, config) >= need * settings.coverage) return;
  record.planned = pickWellSite(state, config, runtime, settings, settings.siteRadius)
    || (settings.maxSiteRadius > settings.siteRadius ? pickWellSite(state, config, runtime, settings, settings.maxSiteRadius) : null);
}

// The best well site within `radius` of a village centre: off fertile land and water, buildable, away from natural
// sources (E70), spread from other wells, then closest to the centre; null when none is left.
function pickWellSite(state, config, runtime, settings, radius) {
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((v) => v.center).filter(Boolean) : [getVillageCenter(state, runtime)].filter(Boolean);
  let best = null;
  let bestScore = Infinity;
  for (const c of centers) {
    for (let y = c.y - radius; y <= c.y + radius; y += 1) {
      for (let x = c.x - radius; x <= c.x + radius; x += 1) {
        const distance = Math.abs(x - c.x) + Math.abs(y - c.y);
        if (distance > radius || distance < 2) continue;
        const type = state.terrain && state.terrain.types[y] && state.terrain.types[y][x];
        if (!type || type === 'fertile' || type === 'river' || type === 'lake' || type === 'marsh' || type === 'scarp' || type === 'sea') continue;
        if (!isBuildableCell(state, runtime, x, y)) continue;
        // A well only where the natural sources (rivers) are too far to fetch from (E70).
        if (settings.minSourceDistance > 0 && naturalSourceWithin(state, config, x, y, settings.minSourceDistance)) continue;
        // Spread wells: prefer tiles away from other wells, then close to the centre.
        const near = (state.structures || []).filter((s) => s.type === 'well' && Math.abs(s.x - x) + Math.abs(s.y - y) < 4).length;
        const score = near * 100 + distance;
        if (score < bestScore) { bestScore = score; best = { x, y }; }
      }
    }
  }
  return best;
}

// Whether a natural drinking source (a `resources.terrainAllowed.water` tile) lies within `radius` steps.
function naturalSourceWithin(state, config, x0, y0, radius) {
  const allowed = config.resources && config.resources.terrainAllowed && config.resources.terrainAllowed.water;
  const sources = new Set(Array.isArray(allowed) ? allowed : ['river', 'lake']);
  for (let y = y0 - radius; y <= y0 + radius; y += 1) {
    const row = state.terrain.types[y];
    if (!row) continue;
    for (let x = x0 - radius; x <= x0 + radius; x += 1) {
      if (Math.abs(x - x0) + Math.abs(y - y0) <= radius && sources.has(row[x]) && !isBrackishCell(state.terrain, x, y)) return true;
    }
  }
  return false;
}

registerTaskProvider({
  name: 'water',
  demand(state, config) {
    const settings = getWaterWorksSettings(config);
    const record = settings.enabled ? ensureWaterWorksState(state) : null;
    const site = record ? record.planned : null;
    if (!site || (!record.paid && Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost))) return [];
    return [{ key: `well:${site.x},${site.y}`, target: site, workTicks: settings.buildTicks, priority: 2, data: { action: 'build', site } }];
  },
  start(state, config) {
    const settings = getWaterWorksSettings(config);
    const record = ensureWaterWorksState(state);
    if (!settings.payAtStart || record.paid || !Object.keys(settings.buildCost).length) return true;
    if (!hasInputs(state.stockpile, settings.buildCost)) return false;
    consumeInputs(state.stockpile, settings.buildCost);
    record.paid = true;
    return true;
  },
  resolve(state, config, job) {
    const site = ensureWaterWorksState(state).planned;
    return site && site.x === job.data.site.x && site.y === job.data.site.y ? site : null;
  },
  complete(state, config, job) {
    const settings = getWaterWorksSettings(config);
    const record = ensureWaterWorksState(state);
    const { site } = job.data;
    if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) {
      record.planned = null;
      return;
    }
    // Q1: without the materials the plan stays, so the task comes back once they are in store.
    if (record.paid) {
      record.paid = false;
    } else if (Object.keys(settings.buildCost).length) {
      if (!hasInputs(state.stockpile, settings.buildCost)) return;
      consumeInputs(state.stockpile, settings.buildCost);
    }
    record.planned = null;
    state.structures.push(createStructure(state, config, 'well', site.x, site.y));
    const wellConfig = (config.structures && config.structures.well) || {};
    state.nodes.push(createResourceNode(state, config, 'water', site.x, site.y, wellConfig.nodeCapacity, 'well'));
    record.stats.dug += 1;
  },
});

module.exports = { getWaterWorksSettings, updateWaterWorks };
