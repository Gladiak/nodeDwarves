'use strict';

// Agriculture on the map (STRATEGY.md G1 V1). With `agriculture.enabled` (needs `simulation.mapLayers`):
// fields are single-tile structures on fertile or plain ground near water (no count cap: land, labor
// and fertility limit them); they are sown in spring, grow through summer with the weather, and are
// harvested in autumn into the stockpile; nothing grows in winter. Each harvest lowers the tile's
// fertility, a year of rest restores it, and fields below `fallowBelow` rest the next year. Irrigation
// comes from the distance to rivers and lakes (canals, V2, add to it); a dry field still yields its
// rain-fed share (`irrigation.rainfedYield`), irrigation lifts it to the full harvest. A planner keeps enough fields
// for the colony's yearly need. Sowing, summer tending (W2, `tend`) and harvesting are v2 tasks (visible dwarf work). The old field
// nodes and the 14-field cap are not used while agriculture is on. RNG-free.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { getSeasonModifier } = require('../season');
const { getWeatherModifier } = require('./weather');
const { composeModifiers } = require('../modifier_ledger');
const { recordWorkFlow } = require('../economy/production_ledger');
const { getVillageCenter, isBuildableCell, createStructure } = require('../economy/structures');
const { hasInputs, consumeInputs, getFoodWorkMultiplier } = require('../economy/resources');
const { getClimateIndex } = require('./climate');
const { getTechniqueFactor } = require('../people/knowledge');
const { isClearedForest } = require('./ecology');

const STAGES = ['idle', 'sown', 'growing', 'ripe', 'stubble'];

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// Resolve `agriculture` settings with documented defaults.
function getAgricultureSettings(config) {
  const raw = (config && config.agriculture) || {};
  const fertility = raw.fertility || {};
  const plan = raw.plan || {};
  const irrigation = raw.irrigation || {};
  const tend = raw.tend || {};
  return {
    enabled: raw.enabled === true && Boolean(config.simulation && config.simulation.mapLayers && config.simulation.mapLayers.enabled === true),
    allowedTerrain: new Set(Array.isArray(raw.allowedTerrain) ? raw.allowedTerrain : ['fertile', 'plain']),
    farmRadius: Math.max(2, num(raw.farmRadius, 22)),
    naturalDistance: Math.max(0, num(irrigation.naturalDistance, 3)),
    maxDistance: Math.max(1, num(irrigation.maxDistance, 6)),
    rainfed: Math.min(1, Math.max(0, num(irrigation.rainfedYield, 0.45))),
    // E71: rivers, lakes and canals do not dry up, so weather and climate hit only the rain-fed share of a field.
    buffersWeather: irrigation.buffersWeather === true,
    harvestPerField: Math.max(0, num(raw.harvestPerField, 14)),
    sowTicks: Math.max(1, num(raw.sowTicks, 24)),
    harvestTicks: Math.max(1, num(raw.harvestTicks, 32)),
    fertilityStart: fertility.start || { fertile: 1, plain: 0.7 },
    usePerHarvest: Math.max(0, num(fertility.usePerHarvest, 0.12)),
    fallowRecovery: Math.max(0, num(fertility.fallowRecovery, 0.2)),
    fertilityMin: Math.max(0, num(fertility.min, 0.2)),
    fallowBelow: Math.max(0, num(raw.fallowBelow, 0.45)),
    planInterval: Math.max(1, num(plan.intervalTicks, 40)),
    coverage: Math.max(0, num(plan.coverage, 1.1)),
    maxPerCheck: Math.max(1, num(plan.maxPerCheck, 2)),
    buildCost: plan.buildCost || {},
    buildTicks: Math.max(1, num(plan.buildTicks, 20)),
    // W2: summer tending (weeding, watering): a growing field left untended yields `untendedYield` of its harvest.
    tendTicks: Math.max(0, num(tend.workTicks, 0)),
    untendedYield: Math.min(1, Math.max(0, num(tend.untendedYield, 1))),
  };
}

function agricultureEnabled(config) {
  return getAgricultureSettings(config).enabled;
}

function yearTicksOf(config) {
  const seasons = (config && config.seasons) || {};
  return Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
}

function fields(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'field' && structure.crop);
}

function layerIndex(layers, x, y) {
  return y * layers.width + x;
}

// Irrigation from the distance to water: 1 within `naturalDistance`, 0 from `maxDistance`.
function baseIrrigation(settings, distance) {
  if (distance <= settings.naturalDistance) return 1;
  if (distance >= settings.maxDistance) return 0;
  return 1 - (distance - settings.naturalDistance) / (settings.maxDistance - settings.naturalDistance);
}

// Yield share from water: the rain-fed share plus the irrigated rest.
function waterFactor(settings, irrigation) {
  return settings.rainfed + (1 - settings.rainfed) * Math.min(1, Math.max(0, irrigation));
}

// Irrigation of every tile: the natural irrigation from the distance to water, raised by working canal
// tiles (V2): each adds `boost` x condition to tiles within `radius`, capped at 1. Called when canals
// change and at each season start; a full pass over the layer (a few thousand tiles).
function refreshIrrigation(state, config) {
  const settings = getAgricultureSettings(config);
  const layers = state.mapLayers;
  if (!layers) return;
  const canalConfig = (config && config.canals) || {};
  const radius = Math.max(0, Math.floor(num(canalConfig.radius, 2)));
  const boost = Math.max(0, num(canalConfig.boost, 0.5)) * getTechniqueFactor(state, config, 'irrigation_works');
  const extra = new Float32Array(layers.width * layers.height);
  for (const canal of state.structures || []) {
    if (!canal || canal.type !== 'canal' || !(num(canal.condition) > 0)) continue;
    const gain = boost * Math.min(1, num(canal.condition));
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.abs(dx) + Math.abs(dy) > radius) continue;
        const x = canal.x + dx; const y = canal.y + dy;
        if (x < 0 || y < 0 || x >= layers.width || y >= layers.height) continue;
        const index = y * layers.width + x;
        extra[index] = Math.max(extra[index], gain);
      }
    }
  }
  for (let index = 0; index < extra.length; index += 1) {
    layers.irrigation[index] = Math.min(1, baseIrrigation(settings, layers.waterDistance[index]) + extra[index]);
  }
}

// Fill the fertility and irrigation layers the first time the layers exist for this terrain.
function initAgricultureLayers(state, settings) {
  const layers = state.mapLayers;
  if (!layers || layers.agricultureReady) return layers;
  const { width, height } = layers;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = layerIndex(layers, x, y);
      const type = state.terrain.types[y][x];
      layers.fertility[index] = settings.allowedTerrain.has(type) ? num(settings.fertilityStart[type], 0.7) : 0;
      layers.irrigation[index] = baseIrrigation(settings, layers.waterDistance[index]);
    }
  }
  layers.agricultureReady = true;
  return layers;
}

function ensureAgricultureState(state) {
  if (!state.agriculture || typeof state.agriculture !== 'object') {
    state.agriculture = { season: null, planned: [], stats: { sown: 0, harvested: 0, harvestedFood: 0, rotted: 0, rested: 0, built: 0 } };
  }
  if (!Array.isArray(state.agriculture.planned)) state.agriculture.planned = [];
  return state.agriculture;
}

// Initialise the crop record of a newly built field.
function initFieldCrop(structure) {
  structure.crop = { stage: 'idle', growth: 0, growthTicks: 0, resting: false, harvestedThisYear: false };
  return structure;
}

// Season transitions of every field.
function onSeasonChange(state, settings, season) {
  const layers = state.mapLayers;
  const stats = ensureAgricultureState(state).stats;
  for (const field of fields(state)) {
    const crop = field.crop;
    const fertilityAt = layers ? layers.fertility[layerIndex(layers, field.x, field.y)] : 1;
    if (season === 'spring') {
      // The fertility layer is Float32 (0.45 is stored as 0.44999998): compare with a tolerance, or land that starts
      // at the fallow line (steppe) rests every year and is never sown (Q1).
      crop.resting = fertilityAt < settings.fallowBelow - 1e-6;
      if (crop.resting) stats.rested += 1;
      crop.stage = 'idle';
      crop.growth = 0;
      crop.growthTicks = 0;
      crop.harvestedThisYear = false;
      delete crop.tended;
    } else if (season === 'summer') {
      if (crop.stage === 'sown') crop.stage = 'growing';
    } else if (season === 'autumn') {
      if (crop.stage === 'growing' || crop.stage === 'sown') crop.stage = 'ripe';
    } else if (season === 'winter') {
      if (crop.stage === 'ripe') stats.rotted += 1;
      if (!crop.harvestedThisYear && layers) {
        const index = layerIndex(layers, field.x, field.y);
        const type = state.terrain.types[field.y][field.x];
        const cap = Math.max(num(settings.fertilityStart[type], 0.7), settings.fertilityMin);
        layers.fertility[index] = Math.min(cap, layers.fertility[index] + settings.fallowRecovery);
      }
      crop.stage = 'idle';
    }
  }
}

// Candidate tiles for a new field: buildable allowed ground, irrigated enough, within reach of a
// settlement; best first by fertility x irrigation, then closeness to existing fields and centres.
function pickFieldSite(state, config, runtime, settings, reserved) {
  const layers = state.mapLayers;
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.map((village) => village.center).filter(Boolean)
    : [getVillageCenter(state, runtime)].filter(Boolean);
  if (!centers.length) return null;
  const existing = fields(state);
  let best = null;
  let bestScore = -Infinity;
  const seen = new Set();
  const r = Math.floor(settings.farmRadius);
  for (const center of centers) {
    for (let y = Math.max(0, center.y - r); y <= Math.min(layers.height - 1, center.y + r); y += 1) {
      for (let x = Math.max(0, center.x - r); x <= Math.min(layers.width - 1, center.x + r); x += 1) {
        const key = y * layers.width + x;
        if (seen.has(key) || reserved.has(`${x},${y}`)) continue;
        seen.add(key);
        const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
        if (distance > r || distance < 3) continue;
        if (!settings.allowedTerrain.has(state.terrain.types[y][x]) && !isClearedForest(state, config, x, y)) continue;
        const value = layers.fertility[key] * waterFactor(settings, layers.irrigation[key]);
        if (value <= 0) continue;
        if (!isBuildableCell(state, runtime, x, y)) continue;
        let near = 0;
        for (const field of existing) if (Math.abs(field.x - x) + Math.abs(field.y - y) <= 2) near += 1;
        const score = value + 0.05 * Math.min(near, 4) - 0.01 * distance;
        if (score > bestScore || (score === bestScore && best && (y < best.y || (y === best.y && x < best.x)))) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
  }
  return best;
}

// Keep enough fields for the colony's yearly food need (plus `coverage` margin): new sites join the
// planned list and are tilled as v2 tasks (`till`), so they cost labor and show on the map as work.
function planFields(state, config, runtime, settings) {
  const layers = state.mapLayers;
  const record = ensureAgricultureState(state);
  const existing = fields(state);
  record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
  const need = state.production && state.production.needPerTick ? num(state.production.needPerTick.food) : 0;
  const yearNeed = need * yearTicksOf(config) * settings.coverage;
  // Q1: fields resting in fallow yield nothing this year, so only the producing ones cover the need.
  const producing = existing.filter((field) => !(field.crop && field.crop.resting));
  let mean = 0;
  for (const field of producing) {
    const index = layerIndex(layers, field.x, field.y);
    mean += layers.fertility[index] * waterFactor(settings, layers.irrigation[index]);
  }
  const expected = settings.harvestPerField * (producing.length ? mean / producing.length : 0.8);
  if (expected <= 0) return;
  const desired = Math.ceil(yearNeed / expected);
  let missing = desired - producing.length - record.planned.length;
  const reserved = new Set(record.planned.map((site) => `${site.x},${site.y}`));
  let added = 0;
  while (missing > 0 && added < settings.maxPerCheck) {
    const site = pickFieldSite(state, config, runtime, settings, reserved);
    if (!site) break;
    record.planned.push(site);
    reserved.add(`${site.x},${site.y}`);
    missing -= 1;
    added += 1;
  }
}

// Per-tick agriculture update: layers, season transitions, crop growth, planning.
function updateAgriculture(state, config, runtime) {
  const settings = getAgricultureSettings(config);
  if (!settings.enabled || !state.mapLayers) return;
  initAgricultureLayers(state, settings);
  const record = ensureAgricultureState(state);
  const season = state.season && state.season.name;
  if (season && season !== record.season) {
    onSeasonChange(state, settings, season);
    record.season = season;
    refreshIrrigation(state, config);
  }
  record.grain = Math.min(num(record.grain), num(state.stockpile.food));
  // Growth: the mean weather factor while a crop stands decides the harvest quality.
  const weather = getWeatherModifier(state, config, 'fieldRegen', 1) * getSeasonModifier(state, 'fieldRegen', 1);
  for (const field of fields(state)) {
    const crop = field.crop;
    if (crop.stage === 'sown' || crop.stage === 'growing') {
      crop.growth += weather;
      crop.growthTicks += 1;
    }
  }
  if (Number(state.tick || 0) % settings.planInterval === 0) {
    planFields(state, config, runtime, settings);
  }
}

function findField(state, id) {
  return (state.structures || []).find((structure) => structure && structure.id === id && structure.crop) || null;
}

registerTaskProvider({
  name: 'farm',
  demand(state, config) {
    const settings = getAgricultureSettings(config);
    if (!settings.enabled) return [];
    const season = state.season && state.season.name;
    const out = [];
    const record = ensureAgricultureState(state);
    for (const site of record.planned) {
      if (Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost)) break;
      out.push({ key: `till:${site.x},${site.y}`, target: { x: site.x, y: site.y }, workTicks: settings.buildTicks, priority: 1, data: { site, action: 'till' } });
    }
    for (const field of fields(state)) {
      const crop = field.crop;
      if (season === 'spring' && crop.stage === 'idle' && !crop.resting) {
        out.push({ key: `sow:${field.id}`, target: { x: field.x, y: field.y }, workTicks: settings.sowTicks, priority: 2, data: { fieldId: field.id, action: 'sow' } });
      } else if (season === 'summer' && crop.stage === 'growing' && settings.tendTicks > 0 && !crop.tended) {
        out.push({ key: `tend:${field.id}`, target: { x: field.x, y: field.y }, workTicks: settings.tendTicks, priority: 1, data: { fieldId: field.id, action: 'tend' } });
      } else if (season === 'autumn' && crop.stage === 'ripe') {
        out.push({ key: `harvest:${field.id}`, target: { x: field.x, y: field.y }, workTicks: settings.harvestTicks, priority: 3, data: { fieldId: field.id, action: 'harvest' } });
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data && job.data.action === 'till') {
      const site = job.data.site;
      const planned = ensureAgricultureState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y);
      return planned ? { x: site.x, y: site.y } : null;
    }
    const field = findField(state, job.data && job.data.fieldId);
    if (!field) return null;
    const season = state.season && state.season.name;
    if (job.data.action === 'sow' && (season !== 'spring' || field.crop.stage !== 'idle')) return null;
    if (job.data.action === 'harvest' && field.crop.stage !== 'ripe') return null;
    if (job.data.action === 'tend' && (season !== 'summer' || field.crop.stage !== 'growing' || field.crop.tended)) return null;
    return { x: field.x, y: field.y };
  },
  complete(state, config, job, dwarf, runtime) {
    const settings = getAgricultureSettings(config);
    if (job.data && job.data.action === 'till') {
      const record = ensureAgricultureState(state);
      const { site } = job.data;
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      const occupied = (state.structures || []).some((structure) => structure.x === site.x && structure.y === site.y)
        || (state.nodes || []).some((node) => node.x === site.x && node.y === site.y);
      if (occupied) return;
      if (Object.keys(settings.buildCost).length) {
        if (!hasInputs(state.stockpile, settings.buildCost)) return;
        consumeInputs(state.stockpile, settings.buildCost);
      }
      state.structures.push(initFieldCrop(createStructure(state, config, 'field', site.x, site.y)));
      record.stats.built += 1;
      return;
    }
    const field = findField(state, job.data && job.data.fieldId);
    if (!field) return;
    const stats = ensureAgricultureState(state).stats;
    const crop = field.crop;
    if (job.data.action === 'sow') {
      crop.stage = 'sown';
      crop.growth = 0;
      crop.growthTicks = 0;
      stats.sown += 1;
      return;
    }
    if (job.data.action === 'tend') {
      crop.tended = true;
      stats.tended = num(stats.tended) + 1;
      return;
    }
    const layers = state.mapLayers;
    const index = layerIndex(layers, field.x, field.y);
    const quality = crop.growthTicks > 0 ? crop.growth / crop.growthTicks : 0;
    const irrigated = Math.min(1, Math.max(0, layers.irrigation[index]));
    const sky = settings.buffersWeather
      ? [['weather', irrigated + (1 - irrigated) * quality * getClimateIndex(state)]]
      : [['weather', quality], ['climate', getClimateIndex(state)]];
    const amount = composeModifiers(state, config, 'harvestYield', 'food', settings.harvestPerField, [
      ['fertility', layers.fertility[index]], ['irrigation', waterFactor(settings, layers.irrigation[index])], ...sky,
      ['colony', getFoodWorkMultiplier(state, config)],
      ...(settings.tendTicks > 0 ? [['tending', crop.tended ? 1 : settings.untendedYield]] : []),
    ]);
    state.stockpile.food = num(state.stockpile.food) + amount;
    recordWorkFlow(state, 'food', 'field', amount);
    // Cultivated grain is the only food breweries may use (V12): keep its share of the stock as a credit.
    const record = ensureAgricultureState(state);
    record.grain = num(record.grain) + amount;
    layers.fertility[index] = Math.max(settings.fertilityMin, layers.fertility[index]
      - settings.usePerHarvest * getTechniqueFactor(state, config, 'crop_rotation'));
    crop.stage = 'stubble';
    crop.harvestedThisYear = true;
    stats.harvested += 1;
    stats.harvestedFood += amount;
  },
});

module.exports = { getAgricultureSettings, agricultureEnabled, updateAgriculture, initFieldCrop, refreshIrrigation, waterFactor, fields, STAGES };
