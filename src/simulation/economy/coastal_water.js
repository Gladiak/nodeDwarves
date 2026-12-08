'use strict';

// Fresh water on the coast (FISHING.md 5.8; `coastalWater.enabled`, off until measured, and only on a world with
// sea). Coastal wells: a well within `lens.reach` of the sea draws from the fresh-water lens floating on the salt
// water; what is pumped from it raises its salinity (more the nearer the shore), rain and storms recharge the lens
// and lower it, dry weather barely; a well above `brackishAt` gives nothing (its water held at 0) until the lens
// recovers below `freshAt`. Cisterns (`cistern.enabled`): stone tanks by the houses that fill from the roofs in rain
// and storm weather up to their capacity (their water node gets no other recharge); planned while a coastal well is
// brackish or the water in store is short. The still (`still.enabled`): copper pots by the sea that boil sea water
// into fresh water at `woodPerWater` wood a unit, run only while the water in store is below `belowMonths` of the
// need (an emergency source, the costliest of all). RNG-free.

const { registerTaskProvider } = require('./v2_tasks');
const { createStructure, isBuildableCell } = require('./structures');
const { hasInputs, consumeInputs, createResourceNode } = require('./resources');
const { recordWorkFlow } = require('./production_ledger');
const { seaDistance } = require('./seafaring');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, value));

function getCoastalWaterSettings(config) {
  const raw = (config && config.coastalWater) || {};
  const lens = raw.lens || {};
  const cistern = raw.cistern || {};
  const still = raw.still || {};
  const enabled = raw.enabled === true;
  return {
    enabled,
    planInterval: Math.max(1, Math.floor(num(raw.planIntervalTicks, 100))),
    lens: {
      reach: Math.max(1, num(lens.reach, 10)),
      rise: Math.max(0, num(lens.rise, 0.012)),
      edgeFactor: clamp01(num(lens.edgeFactor, 0.3)),
      recover: { clear: 0.001, rain: 0.006, storm: 0.006, cold: 0.001, drought: 0, ...(lens.recover || {}) },
      brackishAt: clamp01(num(lens.brackishAt, 0.5)),
      freshAt: clamp01(num(lens.freshAt, 0.25)),
    },
    cistern: {
      enabled: enabled && cistern.enabled === true,
      cost: cistern.cost || { stone: 6, wood: 2 },
      buildTicks: Math.max(1, num(cistern.buildTicks, 60)),
      capacity: Math.max(1, num(cistern.capacity, 15)),
      fillPerTick: Math.max(0, num(cistern.fillPerTick, 0.16)),
      weather: Array.isArray(cistern.weather) ? cistern.weather : ['rain', 'storm'],
      wetShare: clamp01(num(cistern.wetShare, 0.26)),
      inCapacity: cistern.inCapacity !== false,
      max: Math.max(0, Math.floor(num(cistern.max, 12))),
      belowMonths: Math.max(0, num(cistern.belowMonths, 3)),
      siteRadius: Math.max(2, Math.floor(num(cistern.siteRadius, 10))),
    },
    still: {
      enabled: enabled && still.enabled === true,
      cost: still.cost || { stone: 4, iron: 2 },
      buildTicks: Math.max(1, num(still.buildTicks, 60)),
      woodPerWater: Math.max(0, num(still.woodPerWater, 0.15)),
      batch: Math.max(0.1, num(still.batch, 2)),
      workTicks: Math.max(1, num(still.workTicks, 4)),
      belowMonths: Math.max(0, num(still.belowMonths, 1)),
      planBelowMonths: Math.max(0, num(still.planBelowMonths, 2)),
      shore: Math.max(1, Math.floor(num(still.shore, 3))),
      reach: Math.max(2, Math.floor(num(still.reach, 20))),
      workers: Math.max(1, Math.floor(num(still.workers, 2))),
    },
  };
}

function ensureCoastalState(state) {
  if (!state.coastalWater || typeof state.coastalWater !== 'object') {
    state.coastalWater = { planned: [], stats: { turned: 0, recovered: 0, cisterns: 0, cisternWater: 0, stills: 0, distilled: 0, wood: 0 } };
  }
  return state.coastalWater;
}

function hasSea(state) {
  if (!state.terrain) return false;
  const { distance } = seaDistance(state.terrain.types);
  return distance.length > 0 && Number.isFinite(distance[0]);
}

function waterMonths(state) {
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.water);
  return need > 0 ? num(state.stockpile.water) / (need * 800 / 12) : 99;
}

function villageCenters(state) {
  const villages = Array.isArray(state.villages) ? state.villages.map((village) => village.center).filter(Boolean) : [];
  return villages.length ? villages : [state.villageCenter].filter(Boolean);
}

// The lens under every coastal well: salinity from what was drawn from it since the last tick (`drawn`, kept by the
// gathering), the weather's recharge.
function updateLens(state, config, settings, record) {
  const { distance, width } = seaDistance(state.terrain.types);
  const weather = (state.weather && state.weather.type) || 'clear';
  const recover = num(settings.lens.recover[weather], 0.001);
  for (const node of state.nodes || []) {
    if (node.id !== 'water' || node.source !== 'well') continue;
    const d = distance[node.y * width + node.x];
    if (!(d <= settings.lens.reach)) continue;
    const pumped = num(node.drawn);
    node.drawn = 0;
    const near = 1 - (1 - settings.lens.edgeFactor) * Math.min(1, Math.max(0, (d - 1) / Math.max(1, settings.lens.reach - 1)));
    node.salinity = clamp01(num(node.salinity) + settings.lens.rise * near * pumped - recover);
    if (node.drawn === undefined) node.drawn = 0;
    if (!node.brackish && node.salinity >= settings.lens.brackishAt) {
      node.brackish = true;
      record.stats.turned += 1;
    } else if (node.brackish && node.salinity <= settings.lens.freshAt) {
      node.brackish = false;
      record.stats.recovered += 1;
    }
    if (node.brackish) node.remaining = 0;
  }
}

// Cisterns fill from the roofs in wet weather.
function fillCisterns(state, settings, record) {
  const weather = (state.weather && state.weather.type) || 'clear';
  if (!settings.cistern.weather.includes(weather)) return;
  for (const node of state.nodes || []) {
    if (node.source !== 'cistern') continue;
    const before = num(node.remaining);
    node.remaining = Math.min(num(node.capacity), before + settings.cistern.fillPerTick);
    record.stats.cisternWater += num(node.remaining) - before;
  }
}

function structuresOf(state, type) {
  return (state.structures || []).filter((s) => s && s.type === type);
}

// The nearest buildable cell to a village centre that `accept` takes, within `radius`.
function nearestSite(state, runtime, radius, accept) {
  let best = null;
  let bestDistance = Infinity;
  for (const c of villageCenters(state)) {
    for (let y = c.y - radius; y <= c.y + radius; y += 1) {
      for (let x = c.x - radius; x <= c.x + radius; x += 1) {
        const distance = Math.abs(x - c.x) + Math.abs(y - c.y);
        if (distance > radius || distance < 2 || distance >= bestDistance) continue;
        const type = state.terrain.types[y] && state.terrain.types[y][x];
        if (!type || type === 'fertile' || !accept(x, y, type)) continue;
        if (!isBuildableCell(state, runtime, x, y)) continue;
        best = { x, y };
        bestDistance = distance;
      }
    }
  }
  return best;
}

function plan(state, config, runtime, settings, record) {
  record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
  if (record.planned.length) return;
  const months = waterMonths(state);
  const { distance, width } = seaDistance(state.terrain.types);
  if (settings.still.enabled && months < settings.still.planBelowMonths && structuresOf(state, 'still').length === 0) {
    const site = nearestSite(state, runtime, settings.still.reach, (x, y) => distance[y * width + x] <= settings.still.shore);
    if (site) { record.planned.push({ ...site, kind: 'still' }); return; }
  }
  if (!settings.cistern.enabled || structuresOf(state, 'cistern').length >= settings.cistern.max) return;
  const brackish = (state.nodes || []).some((node) => node.brackish);
  if (!brackish && months >= settings.cistern.belowMonths) return;
  const site = nearestSite(state, runtime, settings.cistern.siteRadius, (x, y) => !structuresOf(state, 'cistern').some((c) => Math.abs(c.x - x) + Math.abs(c.y - y) < 3));
  if (site) record.planned.push({ ...site, kind: 'cistern' });
}

function updateCoastalWater(state, config, runtime) {
  const settings = getCoastalWaterSettings(config);
  if (!settings.enabled || !state.terrain || !hasSea(state)) return;
  const record = ensureCoastalState(state);
  updateLens(state, config, settings, record);
  if (settings.cistern.enabled) fillCisterns(state, settings, record);
  if (Number(state.tick || 0) % settings.planInterval === 0) plan(state, config, runtime, settings, record);
}

// Water per tick the cisterns give at their yearly mean (0 without them); for demography's water capacity. With
// `cistern.inCapacity` false the cisterns are a reserve against droughts only and the births do not count them.
function cisternWaterPerTick(state, config) {
  const settings = getCoastalWaterSettings(config);
  if (!settings.cistern.enabled || !settings.cistern.inCapacity) return 0;
  const count = (state.nodes || []).filter((node) => node.source === 'cistern').length;
  return count * settings.cistern.fillPerTick * settings.cistern.wetShare;
}

registerTaskProvider({
  name: 'coastal',
  demand(state, config) {
    const settings = getCoastalWaterSettings(config);
    if (!settings.enabled || !state.coastalWater) return [];
    const out = [];
    for (const site of state.coastalWater.planned) {
      const cost = site.kind === 'still' ? settings.still.cost : settings.cistern.cost;
      if (!hasInputs(state.stockpile, cost)) continue;
      out.push({ key: `${site.kind}:${site.x},${site.y}`, target: { x: site.x, y: site.y }, workTicks: site.kind === 'still' ? settings.still.buildTicks : settings.cistern.buildTicks, priority: 2, data: { action: 'build', site } });
    }
    if (settings.still.enabled && waterMonths(state) < settings.still.belowMonths
      && num(state.stockpile.wood) >= settings.still.woodPerWater * settings.still.batch) {
      for (const still of structuresOf(state, 'still')) {
        for (let n = 0; n < settings.still.workers; n += 1) {
          out.push({ key: `distil:${still.id}:${n}`, target: { x: still.x, y: still.y }, workTicks: settings.still.workTicks, priority: 3, data: { action: 'distil', stillId: still.id } });
        }
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.action === 'build') {
      const { site } = job.data;
      return ensureCoastalState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y) ? { x: site.x, y: site.y } : null;
    }
    const still = structuresOf(state, 'still').find((entry) => entry.id === job.data.stillId);
    return still ? { x: still.x, y: still.y } : null;
  },
  complete(state, config, job) {
    const settings = getCoastalWaterSettings(config);
    const record = ensureCoastalState(state);
    if (job.data.action === 'build') {
      const { site } = job.data;
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
      const cost = site.kind === 'still' ? settings.still.cost : settings.cistern.cost;
      if (!hasInputs(state.stockpile, cost)) return;
      consumeInputs(state.stockpile, cost);
      state.structures.push(createStructure(state, config, site.kind, site.x, site.y));
      if (site.kind === 'cistern') {
        state.nodes.push(createResourceNode(state, config, 'water', site.x, site.y, settings.cistern.capacity, 'cistern'));
        const node = state.nodes[state.nodes.length - 1];
        node.remaining = 0;
        record.stats.cisterns += 1;
      } else {
        record.stats.stills += 1;
      }
      return;
    }
    const wood = settings.still.woodPerWater * settings.still.batch;
    if (num(state.stockpile.wood) < wood) return;
    state.stockpile.wood = num(state.stockpile.wood) - wood;
    state.stockpile.water = num(state.stockpile.water) + settings.still.batch;
    recordWorkFlow(state, 'water', 'still', settings.still.batch);
    record.stats.distilled += settings.still.batch;
    record.stats.wood += wood;
  },
});

module.exports = { getCoastalWaterSettings, updateCoastalWater, cisternWaterPerTick, updateLens, ensureCoastalState };
