'use strict';

// Water works (STRATEGY.md G1, water capacity). Wells are planned from the colony's water capacity instead of its water stock: when the
// water it can draw (river and lake tiles within reach at their trip cooldown, plus well recharge;
// demography `potentialWaterPerTick`) falls below `coverage` x the water need, builders dig a well near the
// village core (off fertile land) as a v2 task; the well taps the aquifer (a water node with the usual
// recharge). RNG-free.

const { registerTaskProvider } = require('./v2_tasks');
const { createStructure, getVillageCenter, isBuildableCell } = require('./structures');
const { hasInputs, consumeInputs, createResourceNode } = require('./resources');
const { potentialWaterPerTick, wellWaterPerTick } = require('../people/demography');
const { isBrackishCell } = require('../../state/sea');
const { waterQualitySettings, siteGuard, sitingActive, wellLevel } = require('../people/water_quality');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getWaterWorksSettings(config) {
  const raw = (config && config.waterWorks) || {};
  return {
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
    // STRUGGLE.md 4.11: every village plans its own wells, not the colony as a whole.
    perVillage: raw.perVillage === true,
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
  if (Number(state.tick || 0) % settings.planInterval !== 0) return;
  const record = ensureWaterWorksState(state);
  const quality = waterQualitySettings(config);
  if (quality.enabled) planDeepening(state, runtime, quality, record);
  if (record.planned && !isBuildableCell(state, runtime, record.planned.x, record.planned.y)) record.planned = null;
  if (record.planned) return;
  if (!wellWanted(state, config, settings)) return;
  record.planned = findWellSite(state, config, runtime, settings);
}

// Whether the water in reach falls short of the need's `coverage` and one more well is allowed.
function wellWanted(state, config, settings) {
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.water);
  if (!(need > 0)) return false;
  const wells = (state.structures || []).filter((s) => s.type === 'well').length;
  if (settings.perVillage) return wells < settings.maxWells && thirstyVillages(state, config, settings).length > 0;
  return wells < settings.maxWells && potentialWaterPerTick(state, config) < need * settings.coverage;
}

const steps = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

// The village centres whose wells fall short of `coverage` x what the dwarves housed there drink, the shortest first
// (STRUGGLE.md 4.11, `waterWorks.perVillage`). Fresh water within `minSourceDistance` of the centre is enough.
function thirstyVillages(state, config, settings) {
  const centers = (state.villages || []).map((village) => village.center).filter(Boolean);
  const dwarves = state.dwarves || [];
  if (!centers.length || !dwarves.length) return [];
  const nearest = (at) => centers.reduce((best, c, i) => (steps(at, c) < steps(at, centers[best]) ? i : best), 0);
  const homes = new Map((state.structures || []).filter((s) => s.type === 'house').map((s) => [s.id, nearest(s)]));
  const people = centers.map(() => 0);
  for (const dwarf of dwarves) people[homes.has(dwarf.homeId) ? homes.get(dwarf.homeId) : nearest(dwarf)] += 1;
  const wells = centers.map(() => 0);
  // A brackish coastal well gives nothing (coastal_water.js).
  for (const node of state.nodes || []) if (node.id === 'water' && node.source !== 'cistern' && !node.brackish) wells[nearest(node)] += 1;
  const drinks = num(state.production.needPerTick.water) / dwarves.length * settings.coverage;
  const perWell = wellWaterPerTick(config);
  return centers.map((center, i) => ({ center, short: people[i] * drinks - wells[i] * perWell }))
    .filter((v) => v.short > 0 && !naturalSourceWithin(state, config, v.center.x, v.center.y, settings.minSourceDistance))
    .sort((a, b) => b.short - a.short).map((v) => v.center);
}

// The next well's site: near a village, then out to `maxSiteRadius`, or null when none is left.
function findWellSite(state, config, runtime, settings) {
  // REALISM.md R1 siting: while the rule holds, a well keeps `reach` from every latrine and planned latrine site.
  const quality = waterQualitySettings(config);
  const health = state.health || {};
  const guard = sitingActive(state, quality) ? siteGuard(state, quality.sources, health.planned || [], quality.reach) : null;
  const pick = (centers) => pickWellSite(state, config, runtime, settings, settings.siteRadius, guard, centers)
    || (settings.maxSiteRadius > settings.siteRadius ? pickWellSite(state, config, runtime, settings, settings.maxSiteRadius, guard, centers) : null);
  if (!settings.perVillage) return pick(null);
  for (const center of thirstyVillages(state, config, settings)) {
    const site = pick([center]);
    if (site) return site;
  }
  return null;
}

// Whether the colony needs another well and no village has a site left for it (read by outposts.js; read-only).
function wellSitesSpent(state, config, runtime) {
  const settings = getWaterWorksSettings(config);
  if (state.waterWorks && state.waterWorks.planned) return false;
  return wellWanted(state, config, settings) && !findWellSite(state, config, runtime, settings);
}

// REALISM.md R1, the water table: once the colony's water ran short in a drought (a thirsty dwarf in a drought year,
// `record.droughtShort`), the council deepens the shallow wells (one at a time, the shallowest nearest a village centre
// first) while the year is a drought or the elders' omen foretells a dry one (`deepen.omenBelow`, a year ahead). A
// colony whose water never ran short deepens nothing (E289: deepening on the omen alone spent the stone of 20-99 wells
// an Age and slowed the hard tier's Age end). Fields written only with the switch on.
function planDeepening(state, runtime, quality, record) {
  const climate = state.climate || {};
  const drought = Boolean(climate.current && climate.current.drought);
  if (drought && (state.dwarves || []).some((dwarf) => num(dwarf.needs && dwarf.needs.thirst) >= 0.6)) record.droughtShort = true;
  const wells = (state.structures || []).filter((s) => s.type === 'well');
  if (record.deepening && !wells.some((s) => s.id === record.deepening && wellLevel(s) < quality.deepWellLevel)) record.deepening = null;
  const wanted = quality.deepen.enabled && record.droughtShort === true
    && (drought || (Number.isFinite(Number(climate.omen)) && Number(climate.omen) < quality.deepen.omenBelow));
  if (!wanted) {
    if (record.deepening) record.deepening = null;
    return;
  }
  if (record.deepening) return;
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((v) => v.center).filter(Boolean) : [getVillageCenter(state, runtime)].filter(Boolean);
  const reach = (s) => Math.min(Infinity, ...centers.map((c) => Math.abs(s.x - c.x) + Math.abs(s.y - c.y)));
  const shallow = wells.filter((s) => wellLevel(s) < quality.deepWellLevel)
    .sort((a, b) => (wellLevel(a) - wellLevel(b)) || (reach(a) - reach(b)) || String(a.id).localeCompare(String(b.id)));
  record.deepening = shallow.length ? shallow[0].id : null;
}

// The best well site within `radius` of a village centre: off fertile land and water, buildable, away from natural
// sources (E70), spread from other wells, then closest to the centre; null when none is left.
function pickWellSite(state, config, runtime, settings, radius, guard = null, only = null) {
  const centers = only || (Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((v) => v.center).filter(Boolean) : [getVillageCenter(state, runtime)].filter(Boolean));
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
        if (guard && guard(x, y)) continue;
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
    const record = ensureWaterWorksState(state);
    const site = record.planned;
    const out = [];
    if (site && (record.paid || !Object.keys(settings.buildCost).length || hasInputs(state.stockpile, settings.buildCost))) {
      out.push({ key: `well:${site.x},${site.y}`, target: site, workTicks: settings.buildTicks, priority: 2, data: { action: 'build', site } });
    }
    // REALISM.md R1: deepening a shallow well (only with the switch on, `record.deepening` set).
    if (record.deepening) {
      const quality = waterQualitySettings(config);
      const well = (state.structures || []).find((s) => s.id === record.deepening);
      if (quality.enabled && well && hasInputs(state.stockpile, quality.deepen.cost)) {
        out.push({ key: `well_deepen:${well.id}`, target: { x: well.x, y: well.y }, workTicks: quality.deepen.ticks, priority: 2,
          data: { action: 'deepen', wellId: well.id } });
      }
    }
    return out;
  },
  start(state, config, task) {
    if (task && task.data && task.data.action === 'deepen') return true;
    const settings = getWaterWorksSettings(config);
    const record = ensureWaterWorksState(state);
    if (!settings.payAtStart || record.paid || !Object.keys(settings.buildCost).length) return true;
    if (!hasInputs(state.stockpile, settings.buildCost)) return false;
    consumeInputs(state.stockpile, settings.buildCost);
    record.paid = true;
    return true;
  },
  resolve(state, config, job) {
    if (job.data.action === 'deepen') {
      const well = ensureWaterWorksState(state).deepening === job.data.wellId
        && (state.structures || []).find((s) => s.id === job.data.wellId);
      return well ? { x: well.x, y: well.y } : null;
    }
    const site = ensureWaterWorksState(state).planned;
    return site && site.x === job.data.site.x && site.y === job.data.site.y ? site : null;
  },
  complete(state, config, job) {
    const settings = getWaterWorksSettings(config);
    const record = ensureWaterWorksState(state);
    if (job.data.action === 'deepen') {
      const quality = waterQualitySettings(config);
      const well = (state.structures || []).find((s) => s.id === job.data.wellId);
      if (record.deepening === job.data.wellId) record.deepening = null;
      if (!quality.enabled || !well || wellLevel(well) >= quality.deepWellLevel || !hasInputs(state.stockpile, quality.deepen.cost)) return;
      consumeInputs(state.stockpile, quality.deepen.cost);
      well.level = wellLevel(well) + 1;
      record.stats.deepened = num(record.stats.deepened) + 1;
      return;
    }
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

module.exports = { getWaterWorksSettings, updateWaterWorks, wellSitesSpent };
