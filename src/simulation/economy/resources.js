'use strict';

const { composeModifiers } = require('../modifier_ledger');
const { getWorldYieldFactor } = require('../land/world_profile');
const { sheavesOf } = require('../land/threshing');
const { barnGap, barnSettings } = require('../land/full_barn');
const { clamp } = require('../../utils');
const { getClanEffects } = require('../../identity/clans');
const { getSeasonModifier } = require('../season');
const { getWeatherModifier } = require('../land/weather');
const { getMythMultiplier } = require('../culture/myths');
const { getAlchemyOutputBonus, getAlchemyMultiplier } = require('./alchemy');
const { getFestivalModifier } = require('../culture/festivals');
const { getContractTargetBoost, getContractProductionBonus } = require('./contracts');
const { getTempleOutputMultiplier } = require('../culture/temple');
const { getSchismModifier } = require('../culture/schism');
const { getWorldEventModifier, getWorldEventTargetBoost } = require('../conflict/world_events');
const { getTerrainResourceRatio } = require('../land/terrain');
const { waterQualitySettings, wellYieldFactor } = require('../people/water_quality');
const { pickTerrainResourceTarget } = require('../land/terrain_targets');

// Regenerate resource nodes based on config, season, and weather multipliers.
function regenerateNodes(state, config) {
  const resourceConfig = config.resources || {};
  const regenConfig = resourceConfig.nodeRegen || {};
  const enabled = regenConfig.enabled !== false;
  if (!enabled) {
    return;
  }

  const multiplier = getSeasonModifier(state, 'nodeRegen', 1);
  const weatherRegen = getWeatherModifier(state, config, 'nodeRegen', 1);
  const mythRegen = getMythMultiplier(state, config, 'nodeRegen', 1);
  const fieldSeason = getSeasonModifier(state, 'fieldRegen', 1);
  const fieldWeather = getWeatherModifier(state, config, 'fieldRegen', 1);
  const mythFieldRegen = getMythMultiplier(state, config, 'fieldRegen', 1);
  const schismNodeRegen = getSchismModifier(state, 'nodeRegen', 1);
  const schismFieldRegen = getSchismModifier(state, 'fieldRegen', 1);
  const fieldIrrigation = getFieldIrrigationMultiplier(state, config);
  const intervalTicks = Math.max(1, Number(regenConfig.intervalTicks ?? 0));
  const amount = Math.max(0, Number(regenConfig.amount ?? 0));
  const onlyDepleted = regenConfig.onlyDepleted === true;
  let baseRegen = 0;

  if (Number.isFinite(amount) && amount > 0 && Number.isFinite(intervalTicks) && intervalTicks > 0) {
    const tick = Math.max(0, Number(state.tick || 0));
    if (tick % intervalTicks !== 0) {
      return;
    }
    baseRegen = amount;
  } else {
    return;
  }

  // Per-resource regen (STRATEGY.md P1e): `scale` multiplies a resource's regen, `fractional` keeps the fraction
  // the whole-unit floor drops (a winter drought floors a well's 5 x 0.25 x 0.72 = 0.9 to nothing).
  const regenScale = regenConfig.scale && typeof regenConfig.scale === 'object' ? regenConfig.scale : null;
  const fractional = Array.isArray(regenConfig.fractional) && regenConfig.fractional.length ? new Set(regenConfig.fractional) : null;
  // REALISM.md R1, the water table: in a drought year a shallow well regrows at `droughtYield` (the named factor
  // `drought` of `wellRegen`), a deepened well holds its yield; only with water quality on.
  const quality = waterQualitySettings(config);
  const droughtYear = quality.enabled && Boolean(state.climate && state.climate.current && state.climate.current.drought);
  const wellsAt = droughtYear
    ? new Map((state.structures || []).filter((s) => s && s.type === 'well').map((s) => [`${s.x},${s.y}`, s])) : null;
  if (droughtYear) composeModifiers(state, config, 'wellRegen', 'water', 1, [['drought', quality.droughtYield]]);

  for (const node of state.nodes) {
    // Cisterns fill only from the rain (coastal_water.js).
    if (node.source === 'cistern') {
      continue;
    }
    const capacity = Math.max(0, Number(node.capacity || 0));
    const remaining = Math.max(0, Number(node.remaining || 0));
    if (remaining >= capacity) {
      continue;
    }
    if (onlyDepleted && remaining > 0) {
      continue;
    }

    let baseDelta = baseRegen;
    if (regenScale && node.source !== 'field' && Number.isFinite(Number(regenScale[node.id]))) {
      baseDelta *= Math.max(0, Number(regenScale[node.id]));
    }
    if (node.source === 'field') {
      baseDelta *= fieldSeason * fieldIrrigation * fieldWeather * mythFieldRegen * schismFieldRegen;
    } else {
      baseDelta *= multiplier * weatherRegen * mythRegen * schismNodeRegen;
    }
    if (wellsAt && node.source === 'well') baseDelta *= wellYieldFactor(state, quality, wellsAt.get(`${node.x},${node.y}`));

    let nodeDelta = Math.floor(baseDelta);
    if (node.source === 'field') {
      nodeDelta = Math.round(baseDelta);
    } else if (fractional && fractional.has(node.id)) {
      nodeDelta = baseDelta;
    }
    if (nodeDelta <= 0) {
      continue;
    }
    node.remaining = Math.min(capacity, remaining + nodeDelta);
  }
}

// Compute the ratio of remaining capacity for a resource across nodes/terrain.
function getResourceNodeRatio(state, resourceId) {
  let totalCapacity = 0;
  let totalRemaining = 0;
  for (const node of state.nodes) {
    if (node.id !== resourceId) {
      continue;
    }
    const capacity = Math.max(0, Number(node.capacity || 0));
    const remaining = Math.max(0, Number(node.remaining || 0));
    totalCapacity += capacity;
    totalRemaining += remaining;
  }
  const nodeRatio = totalCapacity > 0 ? clamp(totalRemaining / totalCapacity, 0, 1) : 0;
  const config = state.lastConfig;
  if (config && config.resources && config.resources.useTerrainTiles === true) {
    const terrainRatio = getTerrainResourceRatio(state, config, resourceId);
    return Math.max(nodeRatio, terrainRatio);
  }
  if (totalCapacity <= 0) {
    return 1;
  }
  return nodeRatio;
}

// Compute the target stockpile amount, optionally scaling per capita.
function getStockpileTarget(state, config, resourceId, fallbackTargets) {
  const resources = config.resources || {};
  const scaledTargets = state && state.resourceTargets ? state.resourceTargets : null;
  const targets = fallbackTargets || scaledTargets || resources.targets || resources.stockpile || {};
  const baseTarget = Math.max(0, Number(targets[resourceId] || 0));
  const perCapitaConfig = resources.targetsPerCapita || {};
  const perCapita = Math.max(0, Number(perCapitaConfig[resourceId] || 0));
  const contractBoost = getContractTargetBoost(state, resourceId);
  const worldEventBoost = getWorldEventTargetBoost(state, resourceId);
  const boost = contractBoost * worldEventBoost;
  if (perCapita <= 0) {
    return Math.max(0, baseTarget * boost);
  }
  const population = Array.isArray(state && state.dwarves) ? state.dwarves.length : 0;
  return Math.max(0, (baseTarget + perCapita * population) * boost);
}

// Check whether brewery jobs should pause due to low food ratio.
function shouldPauseBrewing(state, config) {
  const breweryConfig = config.structures && config.structures.brewery;
  if (!breweryConfig) {
    return false;
  }
  const threshold = clamp(Number(breweryConfig.pauseWhenFoodRatioBelow ?? 0), 0, 1);
  if (threshold > 0 && getStockpileRatio(state, config, 'food') < threshold) {
    return true;
  }
  if (breadShortUntilHarvest(state, config)) return true;
  // No ale until the barn is full (`agriculture.barn.ale`).
  const barn = barnSettings(config);
  if (barn.ale.enabled && barnGap(state, config, barn).food > 0) return true;
  return isBeerReserveFull(state, config, breweryConfig);
}

// Bread before ale (STRUGGLE.md 4.11, `workPlan.brewing.breadFirst`): whether the food in store, sheaves counted, falls
// short of the colony's need until the next harvest begins. The crown limited the grain that could be brewed in
// the famine of 1315.
function breadShortUntilHarvest(state, config) {
  const brewing = (config.workPlan && config.workPlan.brewing) || {};
  const need = Number((state.production && state.production.needPerTick && state.production.needPerTick.food) || 0);
  if (brewing.breadFirst !== true || !(need > 0)) return false;
  const seasonTicks = Math.max(1, Number(config.seasons.durationTicks));
  const year = seasonTicks * config.seasons.order.length;
  const harvest = seasonTicks * config.seasons.order.indexOf('autumn');
  const left = year - (((Number(state.tick || 0) - harvest) % year) + year) % year;
  return Number(state.stockpile.food || 0) + Number(state.stockpile.provisions || 0) + sheavesOf(state) < need * left;
}

// Check whether beer stocks exceed the configured multiple of the drinking reserve target.
function isBeerReserveFull(state, config, breweryConfig) {
  const stopRatio = Math.max(0, Number(breweryConfig.stopWhenBeerReserveRatioAbove ?? 0));
  if (stopRatio <= 0) {
    return false;
  }
  const consumption = config.consumption || {};
  const population = Array.isArray(state && state.dwarves) ? state.dwarves.length : 0;
  const reserveTarget = Math.max(0, Number(consumption.beerReserveBase ?? 0))
    + Math.max(0, Number(consumption.beerReservePerCapita ?? 0)) * population;
  if (reserveTarget <= 0) {
    return false;
  }
  return Number(state.stockpile.beer || 0) >= reserveTarget * stopRatio;
}

// Compute the current stockpile ratio against the configured target.
function getStockpileRatio(state, config, resourceId) {
  const target = getStockpileTarget(state, config, resourceId);
  if (target <= 0) {
    return 1;
  }
  let current = Number(state.stockpile[resourceId] || 0);
  // Game v2 preservation (E69): provisions are food in store for every stock-ratio rule.
  if (resourceId === 'food') {
    current += Number(state.stockpile.provisions || 0);
  }
  return clamp(current / target, 0, 1);
}

// Check if terrain cooldowns should be ignored for a resource under critical shortages.
function shouldIgnoreTerrainCooldown(state, config, resourceId) {
  const resources = config && config.resources ? config.resources : {};
  const critical = resources.terrainCooldownCriticalRatio;
  if (critical === undefined || critical === null) {
    return false;
  }
  let threshold = null;
  if (Number.isFinite(critical)) {
    threshold = Number(critical);
  } else if (typeof critical === 'object') {
    const specific = critical && resourceId ? critical[resourceId] : undefined;
    const fallback = critical ? (critical.default ?? critical.all) : undefined;
    if (Number.isFinite(specific)) {
      threshold = Number(specific);
    } else if (Number.isFinite(fallback)) {
      threshold = Number(fallback);
    }
  }
  if (!Number.isFinite(threshold) || threshold <= 0) {
    return false;
  }
  const ratio = getStockpileRatio(state, config, resourceId);
  return ratio < threshold;
}

// Compute the irrigation multiplier for fields from water stockpile and weather.
function getFieldIrrigationMultiplier(state, config) {
  const fieldConfig = (config.structures && config.structures.field) || {};
  const minMultiplier = Number(fieldConfig.irrigationMinMultiplier ?? 1);
  const maxMultiplier = Number(fieldConfig.irrigationMaxMultiplier ?? 1);
  const low = Math.min(minMultiplier, maxMultiplier);
  const high = Math.max(minMultiplier, maxMultiplier);
  const waterRatio = getStockpileRatio(state, config, 'water');
  const ratio = clamp(waterRatio, 0, 1);
  const base = low + (high - low) * ratio;
  const weatherMultiplier = getWeatherModifier(state, config, 'irrigation', 1);
  const mythMultiplier = getMythMultiplier(state, config, 'irrigation', 1);
  return base * weatherMultiplier * mythMultiplier;
}

// Create a resource node instance based on config defaults.
function createResourceNode(state, config, resourceId, x, y, capacityOverride, source) {
  const resources = config.resources || {};
  const capacityConfig = resources.nodeCapacity || {};
  const defaultCapacity = Number(resources.defaultNodeCapacity || 10);
  const symbols = config.symbols || {};
  const capacity = Math.max(
    1,
    Number(
      capacityOverride !== undefined
        ? capacityOverride
        : (capacityConfig[resourceId] ?? defaultCapacity),
    ),
  );
  const symbol = symbols[resourceId] || '?';
  return {
    nodeId: `node_${++state.nodeCounter}`,
    id: resourceId,
    symbol,
    source: source || 'natural',
    x,
    y,
    capacity,
    remaining: capacity,
  };
}

// Create a gather job for a resource, selecting a node or terrain tile.
// Claims of the gather jobs already under way for a resource (Q1): the tiles they head for and how many trips each
// node already serves. Without them every gatherer of a house ran to the same nearest well or river tile; one got
// the water and the rest chased the next tile, while wells further out stood full. Derived from state.jobs.
function gatherClaims(state, resourceId, config, exceptJobId = null) {
  const tiles = new Set();
  const nodes = new Map();
  // On an open river the carriers do not wait for one another (`resources.openRivers`).
  const open = resourceId === 'water' && config && config.resources && config.resources.openRivers === true;
  for (const job of state.jobs || []) {
    if (job.type !== 'gather' || job.resource !== resourceId || job.id === exceptJobId || !job.target) continue;
    if (job.nodeId) nodes.set(job.nodeId, (nodes.get(job.nodeId) || 0) + 1);
    else if (!open) tiles.add(`${job.target.x},${job.target.y}`);
  }
  return { tiles, nodes };
}

// What a well can refill at each regrowth of this season, for the carriers still on their way (STRUGGLE.md 4.11,
// `resources.claimRefill`): counted as empty, a well that refills several times while they walk admits only the few its
// stock serves at once, and the rest go farther. A full well holds no more. 0 with the switch off.
function refillEach(resourceId, state, config) {
  const resources = config.resources || {};
  const regen = resources.nodeRegen || {};
  if (resources.claimRefill !== true || resourceId !== 'water') return 0;
  const scale = regen.scale && Number.isFinite(Number(regen.scale.water)) ? Number(regen.scale.water) : 1;
  return Math.max(0, Number(regen.amount || 0)) * scale * getSeasonModifier(state, 'nodeRegen', 1) * getWeatherModifier(state, config, 'nodeRegen', 1);
}

function createGatherJob(resourceId, state, config, dwarf) {
  const resources = config.resources || {};
  const useTerrainTiles = resources.useTerrainTiles === true;
  const claims = gatherClaims(state, resourceId, config);
  // A node is worth a trip while what is left after the trips already coming is at least half a trip's yield.
  const perTrip = Math.max(1e-6, Number((config.jobs && config.jobs.gatherYield && config.jobs.gatherYield[resourceId]) ?? 1));
  const refill = refillEach(resourceId, state, config);
  const interval = Math.max(1, Number((resources.nodeRegen || {}).intervalTicks || 1));
  const homeOf = refill > 0 && dwarf ? state.structures.find((structure) => structure.id === dwarf.homeId) || dwarf : null;
  const onTheWay = (node) => (homeOf && node.source !== 'cistern'
    ? Math.min(refill, Number(node.capacity || 0)) * (Math.abs(node.x - homeOf.x) + Math.abs(node.y - homeOf.y)) / interval : 0);
  const nodes = state.nodes.filter(
    (node) => node.id === resourceId
      && Number(node.remaining || 0) + onTheWay(node) - (claims.nodes.get(node.nodeId) || 0) * perTrip >= 0.5 * perTrip,
  );
  // The nearest source is looked for from the carrier's home (`resources.gatherAnchor` "home", the default) or from
  // where the carrier stands ("position"): with many dwarves in one raised house, home anchoring sent a carrier
  // that had just worked a far well back across the map to the claimed wells by its house (E158).
  const fromPosition = resources.gatherAnchor === 'position' && dwarf;
  const home = !fromPosition && dwarf && dwarf.homeId
    ? state.structures.find((structure) => structure.id === dwarf.homeId)
    : null;
  const anchor = home || dwarf || null;

  let target = null;
  let nodeId = null;
  if (nodes.length > 0) {
    let node = nodes[Math.floor(Math.random() * nodes.length)];
    if (anchor) {
      let bestNodes = [];
      let bestDistance = Infinity;
      for (const candidate of nodes) {
        const dist = Math.abs(candidate.x - anchor.x) + Math.abs(candidate.y - anchor.y);
        if (dist < bestDistance) {
          bestDistance = dist;
          bestNodes = [candidate];
        } else if (dist === bestDistance) {
          bestNodes.push(candidate);
        }
      }
      if (bestNodes.length > 0) {
        node = bestNodes[Math.floor(Math.random() * bestNodes.length)];
      }
    }
    target = { x: node.x, y: node.y };
    nodeId = node.nodeId;
    // Game v2 water (E70): a well is used only when no ready natural source (a river tile) is as close.
    if (useTerrainTiles && anchor) {
      const natural = pickTerrainResourceTarget(state, config, resourceId, anchor, { ignoreCooldown: shouldIgnoreTerrainCooldown(state, config, resourceId), claimed: claims.tiles });
      const nodeDistance = Math.abs(node.x - anchor.x) + Math.abs(node.y - anchor.y);
      if (natural && Math.abs(natural.x - anchor.x) + Math.abs(natural.y - anchor.y) <= nodeDistance) {
        target = { x: natural.x, y: natural.y };
        nodeId = null;
      }
    }
  } else if (useTerrainTiles) {
    const ignoreCooldown = shouldIgnoreTerrainCooldown(state, config, resourceId);
    const terrainTarget = pickTerrainResourceTarget(state, config, resourceId, anchor, { ignoreCooldown, claimed: claims.tiles });
    if (!terrainTarget) {
      return null;
    }
    target = { x: terrainTarget.x, y: terrainTarget.y };
  } else {
    return null;
  }

  let workTicks = getGatherTicks(config, resourceId, state);
  const clanEffects = getClanEffects(config, dwarf && dwarf.clanId);
  const gatherTicksPenalty = Math.max(0, Number(clanEffects.gather_ticks_penalty || 0));
  if (gatherTicksPenalty > 0) {
    workTicks = Math.max(1, Math.round(workTicks * (1 + gatherTicksPenalty)));
  }

  return {
    id: `job_${state.jobCounter++}`,
    type: 'gather',
    resource: resourceId,
    nodeId,
    target,
    workRemaining: workTicks,
    dwarfId: null,
  };
}

// Resolve gather tick count for a resource.
function getGatherTicks(config, resourceId, state) {
  const jobs = config.jobs || {};
  const specific = jobs.gatherTicks && jobs.gatherTicks[resourceId];
  const value = specific !== undefined ? specific : jobs.defaultGatherTicks;
  const base = Math.max(1, Number(value || 6));
  const moraleMultiplier = getMoraleGatherTickMultiplier(state, config, resourceId);
  const multiplier = getSeasonModifier(state, 'gatherTicks', 1)
    * getWeatherModifier(state, config, 'gatherTicks', 1)
    * getMythMultiplier(state, config, 'gatherTicks', 1)
    * getAlchemyMultiplier(state, config, 'gatherTicks', 1)
    * getWorldEventModifier(state, 'gatherTicks', 1)
    * getSchismModifier(state, 'gatherTicks', 1)
    * moraleMultiplier;
  return Math.max(1, Math.round(base * multiplier));
}

// Compute morale-based gather tick multiplier.
function getMoraleGatherTickMultiplier(state, config, resourceId) {
  const moraleConfig = config.morale && config.morale.gatherTicks;
  if (!moraleConfig || moraleConfig.enabled === false) {
    return 1;
  }
  const resources = Array.isArray(moraleConfig.resources) ? moraleConfig.resources : null;
  if (resources && resourceId && !resources.includes(resourceId)) {
    return 1;
  }
  const moraleMin = clamp(Number(moraleConfig.moraleMin ?? 0), 0, 1);
  const moraleMax = clamp(Number(moraleConfig.moraleMax ?? 1), 0, 1);
  if (moraleMax <= moraleMin) {
    return 1;
  }
  const bonusMax = clamp(Number(moraleConfig.bonusMax ?? 0), 0, 0.9);
  if (bonusMax <= 0) {
    return 1;
  }
  const exponent = Math.max(0.1, Number(moraleConfig.exponent ?? 1));
  const avgMorale = getAverageMorale(state);
  const ratio = clamp((avgMorale - moraleMin) / (moraleMax - moraleMin), 0, 1);
  const bonus = Math.pow(ratio, exponent) * bonusMax;
  return Math.max(0.1, 1 - bonus);
}

// Compute average morale across the population.
function getAverageMorale(state) {
  const dwarves = state && Array.isArray(state.dwarves) ? state.dwarves : [];
  if (dwarves.length === 0) {
    return 0;
  }
  let total = 0;
  for (const dwarf of dwarves) {
    const value = Number(dwarf.state && dwarf.state.morale);
    total += Number.isFinite(value) ? value : 0;
  }
  return total / dwarves.length;
}

// Compute average beer morale boost across the population.
function getAverageBeerMoraleBoost(state) {
  const dwarves = state && Array.isArray(state.dwarves) ? state.dwarves : [];
  if (dwarves.length === 0) {
    return 0;
  }
  let total = 0;
  for (const dwarf of dwarves) {
    const value = Number(dwarf.state && dwarf.state.moraleBoostBeer);
    total += Number.isFinite(value) ? value : 0;
  }
  return total / dwarves.length;
}

// Compute gather yield for a resource node.
function getGatherYield(config, resourceId, node, state) {
  const jobs = config.jobs || {};
  const specific = jobs.gatherYield && jobs.gatherYield[resourceId];
  const value = specific !== undefined ? specific : jobs.defaultGatherYield;
  const baseYield = Math.max(0, Number(value ?? 1));
  // A pail holds as much in winter as in summer (STRUGGLE.md 4.11, `jobs.seasonalWater` false): the season and the
  // weather act on the water that wells and rivers give, not on what a carrier brings home.
  const steady = resourceId === 'water' && jobs.seasonalWater === false;
  const season = steady ? 1 : getSeasonModifier(state, 'gatherYield', 1);
  const weather = steady ? 1 : getWeatherModifier(state, config, 'gatherYield', 1);
  const myths = getMythMultiplier(state, config, 'gatherYield', 1);
  const worldEvents = getWorldEventModifier(state, 'gatherYield', 1);
  const festival = getFestivalModifier(state, 'gatherYield', 1);
  const schism = getSchismModifier(state, 'gatherYield', 1);
  const environment = season * weather * myths * worldEvents * festival * schism;
  const tools = getToolMultiplier(state, config, resourceId);
  const forge = getForgeMultiplier(state, config);
  const beer = getBeerProductionMultiplier(state, config, resourceId);
  const contracts = 1 + getContractProductionBonus(state);
  const temple = getTempleOutputMultiplier(state, config, resourceId);
  const world = getWorldYieldFactor(state, resourceId);
  // Same multiplication order as before the ledger, so yields stay bit-identical when unbounded.
  const product = composeModifiers(state, config, 'gatherYield', resourceId, baseYield, [
    ['environment', environment], ['tools', tools], ['forge', forge], ['beer', beer],
    ['contracts', contracts], ['temple', temple], ['world', world],
  ], [
    ['season', season], ['weather', weather], ['myths', myths], ['worldEvents', worldEvents],
    ['festival', festival], ['schism', schism], ['tools', tools], ['forge', forge], ['beer', beer],
    ['contracts', contracts], ['temple', temple], ['world', world],
  ]);
  // Yields are fractional so seasons, weather and bonuses scale every trip proportionally.
  const scaledYield = Math.max(0, Math.round(product * 1000) / 1000);
  if (!node) {
    return scaledYield;
  }
  const remaining = Math.max(0, Number(node.remaining || 0));
  return Math.min(scaledYield, remaining);
}

// Game v2 food work (E70): the colony bonuses of gathering (myths, world events, festivals, schism, tools,
// forge, beer, contracts, temple) applied to harvests, herd produce and hunts too, so beer and feasts reward
// the real economy; season, weather and the world profile stay out (the v2 systems model them already).
// Bounded by `simulation.modifierBounds.foodWork`.
function getFoodWorkMultiplier(state, config) {
  return composeModifiers(state, config, 'foodWork', 'food', 1, [
    ['myths', getMythMultiplier(state, config, 'gatherYield', 1)],
    ['worldEvents', getWorldEventModifier(state, 'gatherYield', 1)],
    ['festival', getFestivalModifier(state, 'gatherYield', 1)],
    ['schism', getSchismModifier(state, 'gatherYield', 1)],
    ['tools', getToolMultiplier(state, config, 'food')],
    ['forge', getForgeMultiplier(state, config)],
    ['beer', getBeerProductionMultiplier(state, config, 'food')],
    ['contracts', 1 + getContractProductionBonus(state)],
    ['temple', getTempleOutputMultiplier(state, config, 'food')],
  ]);
}

// Compute tool multiplier for gathering outputs.
function getToolMultiplier(state, config, resourceId) {
  const toolsConfig = config.tools || {};
  const applyTo = Array.isArray(toolsConfig.applyTo) ? toolsConfig.applyTo : null;
  if (applyTo && resourceId && !applyTo.includes(resourceId)) {
    return 1;
  }
  const tools = state && state.tools ? state.tools : null;
  if (!tools) {
    return 1;
  }
  const level = Math.max(1, Number(tools.level || 1));
  const maxLevel = Math.max(1, Number(toolsConfig.maxLevel || tools.maxLevel || 1));
  const minBonus = Math.max(0, Number(toolsConfig.bonusMin || 0));
  const maxBonus = Math.max(minBonus, Number(toolsConfig.bonusMax || minBonus));
  if (maxLevel <= 1) {
    return 1 + minBonus;
  }
  const exponent = Math.max(0.1, Number(toolsConfig.bonusExponent || 1));
  const progress = clamp((level - 1) / (maxLevel - 1), 0, 1);
  const bonus = minBonus + (maxBonus - minBonus) * Math.pow(progress, exponent);
  return 1 + bonus;
}

// Compute beer-driven production multiplier for outputs.
function getBeerProductionMultiplier(state, config, resourceId) {
  const consumption = config && config.consumption ? config.consumption : {};
  const bonusMax = Math.max(0, Number(consumption.beerProductionBonusMax ?? 0));
  if (bonusMax <= 0) {
    return 1;
  }
  const applyTo = Array.isArray(consumption.beerProductionApplyTo)
    ? consumption.beerProductionApplyTo
    : null;
  if (applyTo && resourceId && !applyTo.includes(resourceId)) {
    return 1;
  }
  const maxBoost = Math.max(0, Number(consumption.beerMoraleMax ?? 0));
  const avgBoost = getAverageBeerMoraleBoost(state);
  const ratio = maxBoost > 0 ? avgBoost / maxBoost : avgBoost;
  const progress = clamp(ratio, 0, 1);
  const exponent = Math.max(0.1, Number(consumption.beerProductionBonusExponent || 1));
  const bonus = bonusMax * Math.pow(progress, exponent);
  return 1 + bonus;
}

// Compute mithril forge multiplier for outputs.
function getForgeMultiplier(state, config) {
  const forgeConfig = config && config.structures && config.structures.mithril_forge;
  if (!forgeConfig) {
    return 1;
  }
  const structures = Array.isArray(state && state.structures) ? state.structures : [];
  const forge = structures.find((structure) => structure.type === 'mithril_forge');
  if (!forge) {
    return 1;
  }
  const level = Math.max(1, Number(forge.level || 1));
  const maxLevel = Math.max(1, Number(forgeConfig.levelMax || 1));
  const minBonus = Math.max(0, Number(forgeConfig.levelBonusMin || 0));
  const maxBonus = Math.max(minBonus, Number(forgeConfig.levelBonusMax ?? minBonus));
  if (maxLevel <= 1) {
    return 1 + minBonus;
  }
  const exponent = Math.max(0.1, Number(forgeConfig.levelBonusExponent || 1));
  const progress = clamp((level - 1) / (maxLevel - 1), 0, 1);
  const bonus = minBonus + (maxBonus - minBonus) * Math.pow(progress, exponent);
  return 1 + bonus;
}

// Check that stockpile has all input costs available.
function hasInputs(stockpile, inputs) {
  for (const [resource, amount] of Object.entries(inputs)) {
    if (Number(stockpile[resource] || 0) < Number(amount || 0)) {
      return false;
    }
  }

  return true;
}

// Consume inputs from the stockpile.
function consumeInputs(stockpile, inputs) {
  for (const [resource, amount] of Object.entries(inputs)) {
    stockpile[resource] = Number(stockpile[resource] || 0) - Number(amount || 0);
  }
}

// Apply output resources to the stockpile.
function applyOutputs(stockpile, outputs, state, config) {
  const forgeMultiplier = getForgeMultiplier(state, config);
  const contractMultiplier = 1 + getContractProductionBonus(state);
  const alchemyOutputBonus = getAlchemyOutputBonus(state, config);
  const alchemyMultiplier = Math.max(0, 1 + alchemyOutputBonus);
  const schismMultiplier = getSchismModifier(state, 'outputBonus', 1);
  for (const [resource, amount] of Object.entries(outputs)) {
    const beerMultiplier = getBeerProductionMultiplier(state, config, resource);
    const ruinsMultiplier = getRuinsOutputMultiplier(state, config, resource);
    const templeMultiplier = getTempleOutputMultiplier(state, config, resource);
    stockpile[resource] =
      Number(stockpile[resource] || 0)
      + Number(amount || 0)
      * forgeMultiplier
      * beerMultiplier
      * ruinsMultiplier
      * contractMultiplier
      * alchemyMultiplier
      * templeMultiplier
      * schismMultiplier;
  }
}

// Apply per-tick decay to stockpiled resources.
function applyStockpileDecay(state, config) {
  const resources = config && config.resources ? config.resources : {};
  const decay = resources.decayPerTick;
  if (!decay || typeof decay !== 'object') {
    return;
  }
  const stockpile = state && state.stockpile ? state.stockpile : null;
  if (!stockpile) {
    return;
  }

  for (const [resource, rateRaw] of Object.entries(decay)) {
    const rate = clamp(Number(rateRaw || 0), 0, 1);
    if (rate <= 0) {
      continue;
    }
    const current = Number(stockpile[resource] || 0);
    if (current <= 0) {
      continue;
    }
    const next = current - current * rate;
    stockpile[resource] = next > 0 ? next : 0;
  }
}

// Compute output multiplier from ruins artifact bonuses.
function getRuinsOutputMultiplier(state, config, resource) {
  const ruinsConfig = config && config.ruins ? config.ruins : {};
  if (ruinsConfig.enabled === false) {
    return 1;
  }
  const ruins = state && state.ruins ? state.ruins : null;
  if (!ruins || !ruins.bonuses) {
    return 1;
  }
  const applyTo = ruinsConfig.outputBonusApplyTo;
  if (Array.isArray(applyTo) && applyTo.length > 0) {
    if (!applyTo.includes(resource)) {
      return 1;
    }
  }
  const bonus = Math.max(0, Number(ruins.bonuses.outputMultiplier || 0));
  return 1 + bonus;
}

module.exports = {
  gatherClaims,
  getFoodWorkMultiplier,
  regenerateNodes,
  getResourceNodeRatio,
  getStockpileTarget,
  shouldPauseBrewing,
  getStockpileRatio,
  shouldIgnoreTerrainCooldown,
  getFieldIrrigationMultiplier,
  createResourceNode,
  createGatherJob,
  getGatherTicks,
  getGatherYield,
  getToolMultiplier,
  getBeerProductionMultiplier,
  getForgeMultiplier,
  hasInputs,
  consumeInputs,
  applyOutputs,
  applyStockpileDecay,
};
