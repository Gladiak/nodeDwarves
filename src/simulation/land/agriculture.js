'use strict';

// Agriculture on the map (STRATEGY.md G1 V1): fields are single-tile structures on fertile or plain ground near water (no count cap: land, labor
// and fertility limit them); they are sown in spring, grow through summer with the weather, and are
// harvested in autumn into the stockpile; nothing grows in winter. Each harvest lowers the tile's
// fertility, a year of rest restores it, and fields below `fallowBelow` rest the next year. Irrigation
// comes from the distance to rivers and lakes (canals, V2, add to it); a dry field still yields its
// rain-fed share (`irrigation.rainfedYield`), irrigation lifts it to the full harvest. A planner keeps enough fields
// for the colony's yearly need. Sowing, summer tending (W2, `tend`) and harvesting are v2 tasks (visible dwarf work). RNG-free.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { getSeasonModifier } = require('../season');
const { getWeatherModifier } = require('./weather');
const { composeModifiers } = require('../modifier_ledger');
const { recordWorkFlow } = require('../economy/production_ledger');
const { getVillageCenter, isBuildableCell, createStructure } = require('../economy/structures');
const { hasInputs, consumeInputs, getFoodWorkMultiplier } = require('../economy/resources');
const { getClimateIndex, getIrrigatedClimate } = require('./climate');
const { getTechniqueFactor } = require('../people/knowledge');
const { isClearedForest, clearForestTile, getEcologySettings } = require('./ecology');
const { getDistrictSettings, nextDistrictCell, freeDistrictCells, openDistrict } = require('./field_districts');
const { advanceWindow, calendarSettings, windowFactor } = require('./farm_calendar');
const { floodSettings, floodedAt } = require('./flood_plain');
const { threshingSettings, stackSheaves, threshingTasks, threshBatch, sheavesOf } = require('./threshing');
const { seedSettings, saveSeed, takeSeed, eatSeed } = require('./seed_corn');
const { getLeverSetting } = require('../council/levers');
const { reapingSettings, reapingTasks, standingParts, cutPart } = require('./reaping');
const { fieldsToSow, learnHarvest, restSpareFields } = require('./sowing_plan');
const { barnGap, barnSettings } = require('./full_barn');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// Resolve `agriculture` settings with documented defaults.
function getAgricultureSettings(config) {
  const raw = (config && config.agriculture) || {};
  const fertility = raw.fertility || {};
  const plan = raw.plan || {};
  const irrigation = raw.irrigation || {};
  const tend = raw.tend || {};
  const clearing = raw.clearing || {};
  const levels = raw.levels || {};
  return {
    allowedTerrain: new Set(Array.isArray(raw.allowedTerrain) ? raw.allowedTerrain : ['fertile', 'plain']),
    farmRadius: Math.max(2, num(raw.farmRadius, 22)),
    naturalDistance: Math.max(0, num(irrigation.naturalDistance, 3)),
    maxDistance: Math.max(1, num(irrigation.maxDistance, 6)),
    rainfed: Math.min(1, Math.max(0, num(irrigation.rainfedYield, 0.45))),
    // E71: rivers, lakes and canals do not dry up, so weather and climate hit only the rain-fed share of a field.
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
    planPerVillage: plan.perVillage === true,
    buildCost: plan.buildCost || {},
    buildTicks: Math.max(1, num(plan.buildTicks, 20)),
    // W2: summer tending (weeding, watering): a growing field left untended yields `untendedYield` of its harvest.
    tendTicks: Math.max(0, num(tend.workTicks, 0)),
    untendedYield: Math.min(1, Math.max(0, num(tend.untendedYield, 1))),
    // Clearing for fields (`clearing`, off by default): with no free farmland within `farmRadius`, a planned field
    // may stand on forest, felled first (`workTicks` more work on the till task, `wood` into the stores).
    clearing: {
      enabled: clearing.enabled === true,
      workTicks: Math.max(0, num(clearing.workTicks, 60)),
      wood: Math.max(0, num(clearing.wood, 0)),
      hands: Math.max(1, Math.floor(num(clearing.hands))),
    },
    // Field levels (`levels`, off by default): a field raised by a `raise` task (cost and work) yields `yieldGain`
    // more per level above the first, up to `max`; the planner raises fields before it opens new land.
    levels: {
      enabled: levels.enabled === true,
      max: Math.max(1, Math.floor(num(levels.max, 3))),
      yieldGain: Math.max(0, num(levels.yieldGain, 0.4)),
      workTicks: Math.max(1, num(levels.workTicks, 40)),
      cost: levels.cost || {},
    },
  };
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
function onSeasonChange(state, config, settings, season) {
  const layers = state.mapLayers;
  const stats = ensureAgricultureState(state).stats;
  if (season === 'winter') {
    const cut = bringInCut(state, config, settings);
    const reaping = reapingSettings(config);
    learnHarvest(state, config, fields(state), reaping.enabled ? reaping.hands : 1, cut);
  }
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
      delete crop.seedTaken;
      delete crop.ripeTicks;
      delete crop.loss;
      delete crop.cut;
    } else if (season === 'summer') {
      if (crop.stage === 'sown') crop.stage = 'growing';
      // Seed brought to a field nobody finished sowing goes back to its store.
      else if (crop.seedTaken) state.agriculture.seed = num(state.agriculture.seed) + num(crop.seedTaken);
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
  if (season === 'spring' && layers) {
    // STRUGGLE.md 4.9: no more fields sown than the hands could reap.
    stats.rested += restSpareFields(state, config, fields(state), (field) => {
      const index = layerIndex(layers, field.x, field.y);
      return layers.fertility[index] * waterFactor(settings, layers.irrigation[index]) * fieldLevelFactor(settings, field);
    });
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

// A forest tile to clear for a field when no farmland is left (`clearing`): standing forest within reach of a
// settlement, scored like a field site at the cleared fertility (water, then closeness to fields and centres).
function pickClearingSite(state, config, runtime, settings, reserved) {
  const layers = state.mapLayers;
  const ecology = getEcologySettings(config);
  if (!layers.ecologyReady) return null;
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
        if (state.terrain.types[y][x] !== 'forest') continue;
        if (!isBuildableCell(state, runtime, x, y)) continue;
        let near = 0;
        for (const field of existing) if (Math.abs(field.x - x) + Math.abs(field.y - y) <= 2) near += 1;
        const score = ecology.clearedFertility * waterFactor(settings, layers.irrigation[key]) + 0.05 * Math.min(near, 4) - 0.01 * distance;
        if (score > bestScore || (score === bestScore && best && (y < best.y || (y === best.y && x < best.x)))) {
          bestScore = score;
          best = { x, y, clear: true };
        }
      }
    }
  }
  return best;
}

// The next field site in the villages' field districts (`districts`), opening a new block when the open ones are
// nearly full (`aheadCells`); null when districts are off or no block fits (the planner then takes the single-cell
// choice). A failed block search waits `retryTicks` before the next one.
function pickDistrictSite(state, config, runtime, settings, reserved, allowOpen = true) {
  const districts = getDistrictSettings(config);
  if (!districts.enabled) return null;
  const layers = state.mapLayers;
  const record = ensureAgricultureState(state);
  const ecology = getEcologySettings(config);
  const clearing = settings.clearing.enabled && layers.ecologyReady;
  const valueCache = new Map();
  // A cell's farming value for a field: allowed or cleared ground, or standing forest with clearing on.
  const value = (x, y) => {
    const key = y * layers.width + x;
    if (valueCache.has(key)) return valueCache.get(key);
    let cell = 0;
    const type = state.terrain.types[y][x];
    if (settings.allowedTerrain.has(type) || isClearedForest(state, config, x, y, ecology)) {
      cell = layers.fertility[key] * waterFactor(settings, layers.irrigation[key]);
    } else if (clearing && type === 'forest') {
      cell = ecology.clearedFertility * waterFactor(settings, layers.irrigation[key]);
    }
    valueCache.set(key, cell);
    return cell;
  };
  const canField = (x, y) => {
    if (!isBuildableCell(state, runtime, x, y, 'field') || value(x, y) <= 0) return null;
    return state.terrain.types[y][x] === 'forest' && !isClearedForest(state, config, x, y, ecology) ? 'clear' : 'field';
  };
  const next = nextDistrictCell(state, reserved, canField);
  if (!allowOpen) return next;
  // A new block is reserved ahead, while the open ones still have fewer than `aheadCells` free cells, so the houses
  // do not take the land first.
  const ahead = Math.max(0, Math.floor(num(config.agriculture.districts.aheadCells, 6)));
  if (next && (ahead === 0 || freeDistrictCells(state, reserved, canField, ahead + 1) > ahead)) return next;
  if (num(record.districtRetryTick, -1) > num(state.tick)) return next;
  const centers = Array.isArray(state.villages) && state.villages.length
    ? state.villages.filter((village) => village.center).map((village) => ({ id: village.id, x: village.center.x, y: village.center.y }))
    : [getVillageCenter(state, runtime)].filter(Boolean).map((center) => ({ id: 0, x: center.x, y: center.y }));
  const occupied = new Map();
  for (const structure of state.structures || []) occupied.set(`${structure.x},${structure.y}`, structure.type);
  for (const node of state.nodes || []) if (!occupied.has(`${node.x},${node.y}`)) occupied.set(`${node.x},${node.y}`, 'node');
  const freeCache = new Map();
  // Block cells: buildable for a field or a field already; lane cells: no building but fields (off the map is fine).
  const free = (x, y, inside) => {
    if (x < 0 || y < 0 || x >= layers.width || y >= layers.height) return !inside;
    const key = `${x},${y},${inside ? 1 : 0}`;
    if (freeCache.has(key)) return freeCache.get(key);
    const type = occupied.get(`${x},${y}`);
    const open = inside ? (type === 'field' || (!type && isBuildableCell(state, runtime, x, y, 'field'))) : (!type || type === 'field');
    freeCache.set(key, open);
    return open;
  };
  if (!openDistrict(state, config, centers, settings.farmRadius, value, free)) {
    record.districtRetryTick = num(state.tick) + Math.max(1, Math.floor(num(config.agriculture.districts.retryTicks, 40)));
    return next;
  }
  return next || nextDistrictCell(state, reserved, canField);
}

// A field's harvest factor from its level (1 at the first level).
function fieldLevelFactor(settings, field) {
  return 1 + settings.levels.yieldGain * (Math.max(1, Math.floor(num(field.level, 1))) - 1);
}

// The next field to raise a level (`levels`): below the top level and not queued, inside a field block when
// districts are on; the best ground first (fertility x water), then the oldest field.
function pickRaise(state, config, settings, queued) {
  const layers = state.mapLayers;
  const blocks = getDistrictSettings(config).enabled && Array.isArray(ensureAgricultureState(state).districts)
    ? ensureAgricultureState(state).districts : null;
  let best = null;
  let bestValue = -Infinity;
  for (const field of fields(state)) {
    if (num(field.level, 1) >= settings.levels.max || queued.has(field.id)) continue;
    if (blocks && !blocks.some((b) => field.x >= b.x && field.x < b.x + b.w && field.y >= b.y && field.y < b.y + b.h)) continue;
    const index = layerIndex(layers, field.x, field.y);
    const value = layers.fertility[index] * waterFactor(settings, layers.irrigation[index]);
    if (value > bestValue) { bestValue = value; best = field; }
  }
  return best;
}

// Keep enough fields for the colony's yearly food need (plus `coverage` margin): new sites join the
// planned list and are tilled as v2 tasks (`till`), so they cost labor and show on the map as work.
function planFields(state, config, runtime, settings) {
  const layers = state.mapLayers;
  const record = ensureAgricultureState(state);
  const existing = fields(state);
  record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y, 'field'));
  const need = state.production && state.production.needPerTick ? num(state.production.needPerTick.food) : 0;
  // STRUGGLE.md 5.2: how much land to break is the council's decision (the `land` lever).
  const coverage = Math.max(0, getLeverSetting(state, 'agriculture.plan.coverage', settings.coverage));
  let yearNeed = need * yearTicksOf(config) * coverage;
  // Fish replaces fields (FISHING.md 4.2): the fish landed in the last years comes off the need, never more than
  // `fishing.maxShare` of it.
  const fishing = config.fishing;
  if (fishing && fishing.enabled === true && fishing.replaceFields !== false) {
    const fish = require('./fishery').fishSupplyPerYear(state, config) * coverage;
    const maxShare = Math.min(1, Math.max(0, Number.isFinite(Number(fishing.maxShare)) ? Number(fishing.maxShare) : 0.35));
    if (fish > 0) yearNeed = Math.max(yearNeed * (1 - maxShare), yearNeed - fish);
  }
  // A barn to fill (`agriculture.barn.fields`): the food missing from it comes from the next harvests.
  const barn = barnSettings(config);
  if (barn.fields.enabled) yearNeed += barnGap(state, config, barn).food / barn.fields.fillYears;
  // Q1: fields resting in fallow yield nothing this year, so only the producing ones cover the need.
  const producing = existing.filter((field) => !(field.crop && field.crop.resting));
  // STRUGGLE.md: the harvest also has to give back the seed it was sown with.
  const seed = seedSettings(config);
  if (seed.enabled) yearNeed += producing.length * seed.perField;
  let mean = 0;
  for (const field of producing) {
    const index = layerIndex(layers, field.x, field.y);
    mean += layers.fertility[index] * waterFactor(settings, layers.irrigation[index]);
  }
  const expected = settings.harvestPerField * (producing.length ? mean / producing.length : 0.8);
  if (expected <= 0) return;
  const desired = Math.ceil(yearNeed / expected);
  // With field levels each producing field counts its level's harvest and every queued raise its gain.
  const levelsOn = settings.levels.enabled;
  if (levelsOn) {
    const ids = new Set(existing.map((field) => field.id));
    record.raises = (Array.isArray(record.raises) ? record.raises : []).filter((id) => ids.has(id));
  }
  const units = levelsOn ? producing.reduce((sum, field) => sum + fieldLevelFactor(settings, field), 0) : producing.length;
  let missing = desired - units - record.planned.length - (levelsOn ? record.raises.length * settings.levels.yieldGain : 0);
  const reserved = new Set(record.planned.map((site) => `${site.x},${site.y}`));
  let added = 0;
  // STRUGGLE.md 4.9: with more fields than the hands can reap, better fields help and new ones do not.
  const enough = existing.length + record.planned.length >= fieldsToSow(state, config);
  // STRUGGLE.md 4.11 (`plan.perVillage`): each village breaks its own land. Without it a colony of fifteen villages
  // plans no more fields a year than its first one did, and starves beside free land.
  const most = settings.maxPerCheck * (settings.planPerVillage ? Math.max(1, (state.villages || []).length) : 1);
  while (missing > 0 && added < most) {
    // Levels first: the open blocks' free cells, then a raise, and only then new land.
    if (levelsOn && settings.levels.yieldGain > 0 && (enough || !pickDistrictSite(state, config, runtime, settings, reserved, false))) {
      const field = pickRaise(state, config, settings, new Set(record.raises));
      if (field) {
        record.raises.push(field.id);
        missing -= settings.levels.yieldGain;
        added += 1;
        continue;
      }
    }
    if (enough) break;
    const site = pickDistrictSite(state, config, runtime, settings, reserved)
      || pickFieldSite(state, config, runtime, settings, reserved)
      || (settings.clearing.enabled ? pickClearingSite(state, config, runtime, settings, reserved) : null);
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
  if (!state.mapLayers) return;
  initAgricultureLayers(state, settings);
  const record = ensureAgricultureState(state);
  const season = state.season && state.season.name;
  if (season && season !== record.season) {
    onSeasonChange(state, config, settings, season);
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
  // REALISM.md R2: a ripe field past its harvest window loses part of its harvest.
  const calendar = calendarSettings(config);
  const reaping = reapingSettings(config);
  if (calendar.enabled) advanceWindow(state, calendar, fields(state), settings.harvestTicks, reaping.enabled ? reaping : null);
  eatSeed(state, seedSettings(config));
  if (Number(state.tick || 0) % settings.planInterval === 0) {
    planFields(state, config, runtime, settings);
  }
}

function findField(state, id) {
  return (state.structures || []).find((structure) => structure && structure.id === id && structure.crop) || null;
}

// Grain into the stores: the seed kept back first (`agriculture.seed`), the rest as food. `sheaves` is the harvest it
// was threshed from: the seed is then kept back in proportion, so the colony eats while it threshes.
function storeGrain(state, config, amount, sheaves = 0) {
  const record = ensureAgricultureState(state);
  const stored = saveSeed(state, seedSettings(config), amount, fields(state).length + record.planned.length, sheaves);
  state.stockpile.food = num(state.stockpile.food) + stored;
  recordWorkFlow(state, 'food', 'field', stored);
  // Cultivated grain is the only food breweries may use (V12): keep its share of the stock as a credit.
  record.grain = num(record.grain) + stored;
}

// Bring in `share` of a ripe field's harvest, as sheaves with threshing on, else as food.
function bringIn(state, config, settings, field, share) {
  const crop = field.crop;
  const stats = ensureAgricultureState(state).stats;
  const layers = state.mapLayers;
  const index = layerIndex(layers, field.x, field.y);
  const quality = crop.growthTicks > 0 ? crop.growth / crop.growthTicks : 0;
  const irrigated = Math.min(1, Math.max(0, layers.irrigation[index]));
  const sky = [['weather', irrigated * getIrrigatedClimate(state, config) + (1 - irrigated) * quality * getClimateIndex(state)]];
  const calendar = calendarSettings(config);
  const standing = calendar.enabled ? windowFactor(crop) : 1;
  const amount = composeModifiers(state, config, 'harvestYield', 'food', settings.harvestPerField * share, [
    ['fertility', layers.fertility[index]], ['irrigation', waterFactor(settings, layers.irrigation[index])], ...sky,
    ['colony', getFoodWorkMultiplier(state, config)],
    ...(settings.tendTicks > 0 ? [['tending', crop.tended ? 1 : settings.untendedYield]] : []),
    ...(num(field.level, 1) > 1 ? [['level', fieldLevelFactor(settings, field)]] : []),
    ...(calendar.enabled ? [['window', standing]] : []),
    // REALISM.md R6: a crop the spring flood covered.
    ...(crop.flooded ? [['flood', floodSettings(config).fieldYield]] : []),
  ]);
  // REALISM.md R2: the food the window took (a harvest that lost it all yields nothing and books its loss as none).
  if (calendar.enabled && standing < 1 && standing > 0) stats.windowLost = num(stats.windowLost) + amount * (1 / standing - 1);
  // STRUGGLE.md: with threshing on the harvest waits in sheaves until it is threshed.
  if (threshingSettings(config).enabled) stackSheaves(state, amount);
  else storeGrain(state, config, amount);
  stats.harvestedFood += amount;
}

// What the reapers have cut when winter comes is brought in (`agriculture.reaping.bringInCut`): a real gang carts its
// sheaves day by day, so only the corn still standing is lost. Returns the share of each field brought in so, by id.
function bringInCut(state, config, settings) {
  const reaping = reapingSettings(config);
  const shares = new Map();
  if (!reaping.enabled || !reaping.bringInCut) return shares;
  for (const job of state.jobs || []) {
    if (!job || job.task !== 'farm' || !job.data || job.data.action !== 'harvest' || job.data.part === undefined) continue;
    const field = findField(state, job.data.fieldId);
    if (!field || field.crop.stage !== 'ripe' || !standingParts(field.crop, reaping).includes(job.data.part)) continue;
    const cut = 1 - Math.min(1, Math.max(0, num(job.workRemaining) / (reaping.workTicks / reaping.hands)));
    if (!(cut > 0)) continue;
    bringIn(state, config, settings, field, cut / reaping.hands);
    shares.set(field.id, num(shares.get(field.id)) + cut / reaping.hands);
  }
  return shares;
}

// The parts of a wood to clear that still stand, by number.
function partsToFell(site, settings) {
  const felled = site.felled || [];
  return Array.from({ length: settings.clearing.hands }, (_, part) => part).filter((part) => !felled.includes(part));
}

registerTaskProvider({
  name: 'farm',
  demand(state, config) {
    const settings = getAgricultureSettings(config);
    const season = state.season && state.season.name;
    const out = [];
    const record = ensureAgricultureState(state);
    for (const site of record.planned) {
      if (Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost)) break;
      const work = settings.buildTicks + (site.clear ? settings.clearing.workTicks : 0);
      const till = { target: { x: site.x, y: site.y }, workTicks: work, priority: 1 };
      // STRUGGLE.md 5.3: a wood is felled by a few hands (`clearing.hands`), each its own part of it.
      if (!site.clear || settings.clearing.hands === 1) out.push({ ...till, key: `till:${site.x},${site.y}`, data: { site, action: 'till' } });
      else for (const part of partsToFell(site, settings)) out.push({ ...till, key: `till:${site.x},${site.y}:${part}`, workTicks: work / settings.clearing.hands, data: { site, action: 'till', part } });
    }
    if (settings.levels.enabled && Array.isArray(record.raises) && hasInputs(state.stockpile, settings.levels.cost)) {
      for (const id of record.raises) {
        const field = findField(state, id);
        if (field) out.push({ key: `raise:${id}`, target: { x: field.x, y: field.y }, workTicks: settings.levels.workTicks, priority: 1, data: { fieldId: id, action: 'raise' } });
      }
    }
    const flood = floodSettings(config);
    const reaping = reapingSettings(config);
    for (const field of fields(state)) {
      const crop = field.crop;
      // REALISM.md R6: a field under the flood is sown once the water goes.
      if (season === 'spring' && crop.stage === 'idle' && !crop.resting && !floodedAt(state, config, field.x, field.y, flood)) {
        out.push({ key: `sow:${field.id}`, target: { x: field.x, y: field.y }, workTicks: settings.sowTicks, priority: 2, data: { fieldId: field.id, action: 'sow' } });
      } else if (season === 'summer' && crop.stage === 'growing' && settings.tendTicks > 0 && !crop.tended) {
        out.push({ key: `tend:${field.id}`, target: { x: field.x, y: field.y }, workTicks: settings.tendTicks, priority: 1, data: { fieldId: field.id, action: 'tend' } });
      } else if (season === 'autumn' && crop.stage === 'ripe' && reaping.enabled) {
        out.push(...reapingTasks(field, reaping, 3));
      } else if (season === 'autumn' && crop.stage === 'ripe') {
        out.push({ key: `harvest:${field.id}`, target: { x: field.x, y: field.y }, workTicks: settings.harvestTicks, priority: 3, data: { fieldId: field.id, action: 'harvest' } });
      }
    }
    const threshing = threshingSettings(config);
    if (threshing.enabled) {
      const village = (state.villages || []).find((entry) => entry && entry.center);
      out.push(...threshingTasks(state, config, threshing, village ? village.center : null));
    }
    return out;
  },
  // A field is sown only with seed to sow (STRUGGLE.md, `agriculture.seed`); a refused field waits for the next offer.
  start(state, config, task) {
    if (!task.data || task.data.action !== 'sow') return true;
    const field = findField(state, task.data.fieldId);
    // A field whose sowing was broken off keeps the seed already brought to it.
    if (!field || field.crop.seedTaken) return true;
    const seed = seedSettings(config);
    if (!takeSeed(state, seed, yearTicksOf(config) / 12)) return false;
    if (seed.enabled) field.crop.seedTaken = seed.perField;
    return true;
  },
  resolve(state, config, job) {
    if (job.data && job.data.action === 'till') {
      const site = job.data.site;
      const planned = ensureAgricultureState(state).planned.find((entry) => entry.x === site.x && entry.y === site.y);
      if (planned && job.data.part !== undefined && !partsToFell(planned, getAgricultureSettings(config)).includes(job.data.part)) return null;
      return planned ? { x: site.x, y: site.y } : null;
    }
    if (job.data && job.data.action === 'thresh') return sheavesOf(state) > 0 ? job.target : null;
    const field = findField(state, job.data && job.data.fieldId);
    if (!field) return null;
    if (job.data.action === 'raise') {
      const record = ensureAgricultureState(state);
      return Array.isArray(record.raises) && record.raises.includes(field.id) ? { x: field.x, y: field.y } : null;
    }
    const season = state.season && state.season.name;
    if (job.data.action === 'sow' && (season !== 'spring' || field.crop.stage !== 'idle' || floodedAt(state, config, field.x, field.y))) return null;
    if (job.data.action === 'harvest' && field.crop.stage !== 'ripe') return null;
    if (job.data.action === 'harvest' && job.data.part !== undefined && !standingParts(field.crop, reapingSettings(config)).includes(job.data.part)) return null;
    if (job.data.action === 'tend' && (season !== 'summer' || field.crop.stage !== 'growing' || field.crop.tended)) return null;
    return { x: field.x, y: field.y };
  },
  complete(state, config, job, dwarf, runtime) {
    const settings = getAgricultureSettings(config);
    if (job.data && job.data.action === 'till') {
      const record = ensureAgricultureState(state);
      const { site } = job.data;
      if (job.data.part !== undefined) {
        const entry = record.planned.find((plan) => plan.x === site.x && plan.y === site.y);
        if (!entry) return;
        entry.felled = [...(entry.felled || []), job.data.part];
        if (partsToFell(entry, settings).length > 0) return;
      }
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      const occupied = (state.structures || []).some((structure) => structure.x === site.x && structure.y === site.y)
        || (state.nodes || []).some((node) => node.x === site.x && node.y === site.y);
      if (occupied) return;
      if (Object.keys(settings.buildCost).length) {
        if (!hasInputs(state.stockpile, settings.buildCost)) return;
        consumeInputs(state.stockpile, settings.buildCost);
      }
      // A clearing site is felled first: the trees go into the stores as wood.
      if (site.clear && clearForestTile(state, config, site.x, site.y)) {
        record.stats.cleared = num(record.stats.cleared) + 1;
        if (settings.clearing.wood > 0) {
          state.stockpile.wood = num(state.stockpile.wood) + settings.clearing.wood;
          recordWorkFlow(state, 'wood', 'clearing', settings.clearing.wood);
        }
      }
      state.structures.push(initFieldCrop(createStructure(state, config, 'field', site.x, site.y)));
      record.stats.built += 1;
      return;
    }
    if (job.data && job.data.action === 'thresh') {
      const before = sheavesOf(state);
      storeGrain(state, config, threshBatch(state, threshingSettings(config)), before);
      return;
    }
    const field = findField(state, job.data && job.data.fieldId);
    if (!field) return;
    const stats = ensureAgricultureState(state).stats;
    const crop = field.crop;
    if (job.data.action === 'raise') {
      const record = ensureAgricultureState(state);
      if (!hasInputs(state.stockpile, settings.levels.cost)) return;
      consumeInputs(state.stockpile, settings.levels.cost);
      record.raises = record.raises.filter((id) => id !== field.id);
      field.level = Math.min(settings.levels.max, Math.max(1, Math.floor(num(field.level, 1))) + 1);
      stats.raised = num(stats.raised) + 1;
      return;
    }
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
    // STRUGGLE.md 4.6: with a gang on the field each reaper brings in a part of it.
    const reaping = reapingSettings(config);
    const gang = reaping.enabled && job.data.part !== undefined;
    bringIn(state, config, settings, field, gang ? 1 / reaping.hands : 1);
    if (gang && !cutPart(crop, job.data.part, reaping)) return;
    layers.fertility[index] = Math.max(settings.fertilityMin, layers.fertility[index]
      - settings.usePerHarvest * getTechniqueFactor(state, config, 'crop_rotation'));
    crop.stage = 'stubble';
    crop.harvestedThisYear = true;
    stats.harvested += 1;
  },
});

module.exports = { getAgricultureSettings, updateAgriculture, initFieldCrop, refreshIrrigation, waterFactor, fields };
