'use strict';

// Health and disease (STRATEGY.md G1 V7). With `health.enabled`: every `intervalTicks` each dwarf's
// health (the formerly unused `dwarf.state.health`) falls with hunger, thirst and winter cold without a
// home, and recovers otherwise. At each season start an outbreak may begin, with a chance that grows with
// crowding (dwarves per bed), the sanitation deficit (too few latrines) and the share of hungry dwarves;
// it spreads among housemates and, more weakly, through the colony; the sick stop working (jobs
// `canWork`), the frail (children, elders, low health) may die (cause `disease`, an avoidable death),
// and survivors stay immune for `immunityTicks`. Latrines are planned from the health-investment lever
// (`health.sanitation.investment`: planned dwarves per latrine between `perLatrineLow` and `perLatrineHigh`);
// a built latrine always serves `capacityPerLatrine` dwarves, so raising the lever adds latrines and never
// shrinks the ones standing (E82). Draws come from the health stream.

const { registerTaskProvider } = require('./v2_tasks');
const { createStructure, getVillageCenter, isBuildableCell } = require('./structures');
const { hasInputs, consumeInputs } = require('./resources');
const { getLeverSetting } = require('./levers');
const { getTechniqueFactor, addPractice } = require('./knowledge');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getHealthSettings(config) {
  const raw = (config && config.health) || {};
  const outbreak = raw.outbreak || {};
  const sanitation = raw.sanitation || {};
  return {
    enabled: raw.enabled === true,
    interval: Math.max(1, Math.floor(num(raw.intervalTicks, 10))),
    recovery: Math.max(0, num(raw.recovery, 0.02)),
    stressLoss: Math.max(0, num(raw.stressLoss, 0.05)),
    coldLoss: Math.max(0, num(raw.coldLoss, 0.02)),
    baseChance: Math.min(1, Math.max(0, num(outbreak.baseChance, 0.12))),
    minPopulation: Math.max(0, num(outbreak.minPopulation, 30)),
    seedShare: Math.min(1, Math.max(0, num(outbreak.seedShare, 0.03))),
    homeSpread: Math.min(1, Math.max(0, num(outbreak.homeSpread, 0.15))),
    colonySpread: Math.max(0, num(outbreak.colonySpread, 0.04)),
    sickTicks: Math.max(1, num(outbreak.sickTicks, 100)),
    mortality: Math.min(1, Math.max(0, num(outbreak.mortalityPerInterval, 0.008))),
    frailtyFactor: Math.max(1, num(outbreak.frailtyFactor, 2.5)),
    immunityTicks: Math.max(0, num(outbreak.immunityTicks, 600)),
    perLatrineLow: Math.max(1, num(sanitation.perLatrineLow, 30)),
    perLatrineHigh: Math.max(1, num(sanitation.perLatrineHigh, 10)),
    capacityPerLatrine: Math.max(1, num(sanitation.capacityPerLatrine, 20)),
    investment: Math.min(1, Math.max(0, num(sanitation.investment, 0.5))),
    buildCost: sanitation.buildCost || { wood: 2 },
    buildTicks: Math.max(1, num(sanitation.buildTicks, 15)),
    siteRadius: Math.max(2, num(sanitation.siteRadius, 12)),
    marshRadius: Math.max(0, Math.floor(num(outbreak.marsh && outbreak.marsh.radius, 0))),
    marshFactor: Math.max(0, num(outbreak.marsh && outbreak.marsh.factor, 0)),
  };
}

// Chebyshev distance from every tile to the nearest marsh tile, per terrain object (pure cache: the
// terrain's marsh tiles never change after generation; a new map is a new object).
const marshDistanceCache = new WeakMap();
function marshDistance(terrain) {
  if (!terrain || !Array.isArray(terrain.types)) return null;
  if (marshDistanceCache.has(terrain)) return marshDistanceCache.get(terrain);
  const height = terrain.types.length; const width = height ? terrain.types[0].length : 0;
  const distance = new Uint16Array(width * height).fill(65535);
  const queue = [];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (terrain.types[y][x] === 'marsh') { distance[y * width + x] = 0; queue.push(y * width + x); }
  const result = queue.length ? { width, height, distance } : null;
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head]; const x = index % width; const y = (index - x) / width;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx; const ny = y + dy; if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx; if (distance[next] <= distance[index] + 1) continue;
      distance[next] = distance[index] + 1; queue.push(next);
    }
  }
  marshDistanceCache.set(terrain, result);
  return result;
}

// Share of dwarves living within `marshRadius` tiles of a marsh (E80: marshes are unhealthy ground).
function marshExposure(state, settings) {
  if (!(settings.marshFactor > 0) || !(settings.marshRadius > 0) || !state.dwarves.length) return 0;
  const field = marshDistance(state.terrain);
  if (!field) return 0;
  let near = 0;
  for (const dwarf of state.dwarves) {
    const x = Math.round(num(dwarf.x, -1)); const y = Math.round(num(dwarf.y, -1));
    if (x < 0 || y < 0 || x >= field.width || y >= field.height) continue;
    if (field.distance[y * field.width + x] <= settings.marshRadius) near += 1;
  }
  return near / state.dwarves.length;
}

function latrines(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'latrine');
}

function ensureHealthState(state) {
  if (!state.health || typeof state.health !== 'object') {
    state.health = { season: null, outbreak: null, planned: [], stats: { outbreaks: 0, infected: 0, deaths: 0, recovered: 0, built: 0 } };
  }
  return state.health;
}

// Planned dwarves per latrine from the investment lever (planning only).
function perLatrine(state, settings) {
  const investment = Math.min(1, Math.max(0, getLeverSetting(state, 'health.sanitation.investment', settings.investment)));
  return settings.perLatrineLow + (settings.perLatrineHigh - settings.perLatrineLow) * investment;
}

// Sanitation deficit in [0, 2]: how far the population outgrows its latrines (fixed capacity per latrine).
function sanitationDeficit(state, settings) {
  const capacity = latrines(state).length * settings.capacityPerLatrine;
  const population = state.dwarves.length;
  if (population <= 0) return 0;
  return Math.min(2, Math.max(0, population / Math.max(1, capacity) - 1));
}

function crowding(state) {
  const beds = (state.structures || []).filter((s) => s.type === 'house').reduce((sum, h) => sum + Math.max(0, num(h.capacity)), 0);
  return beds > 0 ? state.dwarves.length / beds : 2;
}

function isFrail(dwarf) {
  return dwarf.lifeStage === 'child' || dwarf.lifeStage === 'elder' || num(dwarf.state && dwarf.state.health, 1) < 0.5;
}

function killByDisease(state, dwarf, record) {
  state.deathsByCause.disease = num(state.deathsByCause.disease) + 1;
  state.deathsCount = num(state.deathsCount) + 1;
  state.lastDeathTick = Number(state.tick || 0);
  state.dwarves = state.dwarves.filter((entry) => entry.id !== dwarf.id);
  state.jobs = state.jobs.filter((job) => job.dwarfId !== dwarf.id);
  record.stats.deaths += 1;
}

function infect(state, dwarf, settings, record) {
  const tick = Number(state.tick || 0);
  if (dwarf.sick || num(dwarf.immuneUntil) > tick) return false;
  dwarf.sick = { until: tick + settings.sickTicks };
  if (dwarf.job) {
    state.jobs = state.jobs.filter((job) => job.id !== dwarf.job.id);
    dwarf.job = null;
  }
  record.stats.infected += 1;
  return true;
}

function updateHealth(state, config, runtime) {
  const settings = getHealthSettings(config);
  if (!settings.enabled) return;
  const record = ensureHealthState(state);
  const tick = Number(state.tick || 0);
  const season = state.season && state.season.name;
  // Outbreak chance at each season start.
  if (season && season !== record.season) {
    record.season = season;
    const population = state.dwarves.length;
    if (population >= settings.minPopulation) {
      const hungry = state.dwarves.filter((d) => num(d.needs && d.needs.hunger) >= 0.6 || num(d.needs && d.needs.thirst) >= 0.6).length / population;
      const chance = Math.min(1, settings.baseChance * Math.max(0.5, crowding(state)) * (1 + sanitationDeficit(state, settings)) * (1 + 2 * hungry)
        * getTechniqueFactor(state, config, 'sanitation') * (1 + settings.marshFactor * marshExposure(state, settings)));
      if (Math.random() < chance) {
        record.stats.outbreaks += 1;
        record.outbreak = { startedTick: tick };
        const seeds = Math.max(1, Math.ceil(population * settings.seedShare));
        for (let n = 0; n < seeds; n += 1) infect(state, state.dwarves[Math.floor(Math.random() * state.dwarves.length)], settings, record);
      }
    }
  }
  if (tick % settings.interval !== 0) return;
  const winterCold = season === 'winter';
  let sick = 0;
  const sickByHome = new Map();
  for (const dwarf of state.dwarves) {
    if (dwarf.sick) {
      sick += 1;
      if (dwarf.homeId) sickByHome.set(dwarf.homeId, num(sickByHome.get(dwarf.homeId)) + 1);
    }
  }
  const population = Math.max(1, state.dwarves.length);
  const colonyPressure = settings.colonySpread * (sick / population) * Math.max(0.5, crowding(state)) * (1 + sanitationDeficit(state, settings));
  for (const dwarf of state.dwarves.slice()) {
    const needs = dwarf.needs || {};
    const stress = Math.max(0, num(needs.hunger) - 0.5) * 2 + Math.max(0, num(needs.thirst) - 0.5) * 2;
    const cold = winterCold && !dwarf.homeId ? 1 : 0;
    const current = num(dwarf.state && dwarf.state.health, 1);
    const next = stress > 0 || cold > 0 || dwarf.sick
      ? current - stress * settings.stressLoss - cold * settings.coldLoss - (dwarf.sick ? settings.stressLoss : 0)
      : current + settings.recovery;
    if (dwarf.state) dwarf.state.health = Math.min(1, Math.max(0, next));
    if (dwarf.sick) {
      if (Math.random() < settings.mortality * (isFrail(dwarf) ? settings.frailtyFactor : 1) * getTechniqueFactor(state, config, 'herbal_healing')) {
        killByDisease(state, dwarf, record);
        continue;
      }
      if (tick >= dwarf.sick.until) {
        delete dwarf.sick;
        dwarf.immuneUntil = tick + settings.immunityTicks;
        record.stats.recovered += 1;
        addPractice(state, config, 'healing', 5);
      }
      continue;
    }
    if (sick === 0) continue;
    const housemates = dwarf.homeId ? num(sickByHome.get(dwarf.homeId)) : 0;
    const chance = 1 - (1 - settings.homeSpread) ** housemates * (1 - colonyPressure);
    if (Math.random() < chance) infect(state, dwarf, settings, record);
  }
  if (sick === 0) record.outbreak = null;
  // Latrine planning from the investment lever.
  if (tick % (settings.interval * 10) === 0) {
    record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
    const wanted = Math.ceil(state.dwarves.length / perLatrine(state, settings));
    if (record.planned.length === 0 && latrines(state).length < wanted) {
      const center = getVillageCenter(state, runtime) || { x: 0, y: 0 };
      let best = null;
      let bestDistance = Infinity;
      const r = Math.floor(settings.siteRadius);
      for (let y = center.y - r; y <= center.y + r; y += 1) {
        for (let x = center.x - r; x <= center.x + r; x += 1) {
          const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
          if (distance > r || distance < 3 || distance >= bestDistance) continue;
          const type = state.terrain && state.terrain.types[y] && state.terrain.types[y][x];
          if (!type || type === 'fertile') continue;
          if (!isBuildableCell(state, runtime, x, y)) continue;
          best = { x, y };
          bestDistance = distance;
        }
      }
      if (best) record.planned.push(best);
    }
  }
}

registerTaskProvider({
  name: 'sanitation',
  demand(state, config) {
    const settings = getHealthSettings(config);
    if (!settings.enabled) return [];
    const out = [];
    for (const site of ensureHealthState(state).planned) {
      if (Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost)) break;
      out.push({ key: `latrine:${site.x},${site.y}`, target: site, workTicks: settings.buildTicks, priority: 1, data: { site } });
    }
    return out;
  },
  resolve(state, config, job) {
    const { site } = job.data;
    return ensureHealthState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y) ? site : null;
  },
  complete(state, config, job) {
    const settings = getHealthSettings(config);
    const record = ensureHealthState(state);
    const { site } = job.data;
    record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
    if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
    if (Object.keys(settings.buildCost).length) {
      if (!hasInputs(state.stockpile, settings.buildCost)) return;
      consumeInputs(state.stockpile, settings.buildCost);
    }
    state.structures.push(createStructure(state, config, 'latrine', site.x, site.y));
    record.stats.built += 1;
  },
});

module.exports = { getHealthSettings, updateHealth, latrines, sanitationDeficit };
