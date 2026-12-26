'use strict';

const { recordDeaths } = require('../people/deaths');
const { composeModifiers } = require('../modifier_ledger');
const { getWorldFactor } = require('../land/world_profile');
const { clamp } = require('../../utils');
const { getClanEffects, getClanList, getClanShare } = require('../../identity/clans');
const {
  emitSurfaceRaidStarted,
  emitSurfaceRaidResolved,
} = require('../narrative/combat_events');
const { getMythMultiplier } = require('../culture/myths');
const { getAlchemyMultiplier } = require('../economy/alchemy');
const { getContractRaidDeathRateReduction } = require('../economy/contracts');
const { getExternalCampModifier } = require('./external_camps');
const { getTempleRaidDefenseBonus } = require('../culture/temple');
const { getSchismModifier } = require('../culture/schism');
const { shuffleInPlace } = require('../random');
const { isAdult } = require('../people/life_stages');
const { guildFactor } = require('../guild/guild_effects');
const { mercenaryFactor } = require('../economy/mercenaries');
const { wealthPull } = require('../economy/wealth');
const { moveDwarf, moveTowardsStep, findEdgeWalkablePosition, findAnyWalkablePosition, worldStepsThisTick } = require('../people/movement');
const { interceptStrike } = require('./patrols');

const RAID_SIDES = ['north', 'south', 'west', 'east'];

// Resolve a weighted clan bonus for a raid effect key.
function getClanRaidBonus(state, config, effectKey) {
  const clanList = getClanList(config);
  if (clanList.length === 0) {
    return 0;
  }
  let bonus = 0;
  for (const clanId of clanList) {
    const effects = getClanEffects(config, clanId);
    const value = Math.max(0, Number(effects[effectKey] || 0));
    if (value <= 0) {
      continue;
    }
    const share = getClanShare(state.dwarves, clanId, (dwarf) => isAdult(dwarf, config));
    bonus += value * share;
  }
  return bonus;
}

// Evaluate raid start conditions at the beginning of a season.
function updateRaidStart(state, config, runtime) {
  const raidConfig = (config && config.raids) || {};
  if (raidConfig.enabled !== true) {
    return;
  }
  if (!state || !state.season || !runtime) {
    return;
  }

  if (!state.raid) {
    state.raid = {
      active: false,
      ticksRemaining: 0,
      duration: 0,
      lastSeasonIndex: null,
      beasts: [],
    };
  }

  if (state.raid.active) {
    return;
  }
  if (state.epicConflict && state.epicConflict.activeSiege) {
    return;
  }

  const seasonNames = Array.isArray(raidConfig.seasonNames) && raidConfig.seasonNames.length > 0
    ? raidConfig.seasonNames
    : ['spring', 'autumn'];
  if (!seasonNames.includes(state.season.name)) {
    return;
  }

  if (Number(state.season.tickInSeason || 0) !== 1) {
    return;
  }

  const minTick = Math.max(0, Number(raidConfig.minTick || 0));
  if (state.tick < minTick) {
    return;
  }

  const minPopulation = Math.max(0, Number(raidConfig.minPopulation || 0));
  if (state.dwarves.length < minPopulation) {
    return;
  }

  const seasonIndex = Number(state.season.globalIndex ?? state.season.index ?? 0);
  const minSeasonsBetween = Math.max(0, Number(raidConfig.minSeasonsBetween || 0));
  if (Number.isFinite(state.raid.lastSeasonIndex)
    && seasonIndex - state.raid.lastSeasonIndex <= minSeasonsBetween) {
    return;
  }

  const difficulty = getRaidDifficulty(config, state);
  const chanceConfig = raidConfig.chance || {};
  const chanceMin = clamp(Number(chanceConfig.min ?? 0), 0, 1);
  const chanceMax = clamp(Number(chanceConfig.max ?? chanceMin), 0, 1);
  // A rich colony draws raiders (`trade.wealthRaids`, the Merchants' stage 4): the factor `wealth`, only with the switch on.
  const pull = wealthPull(state, config);
  const factors = [['world', getWorldFactor(state, 'raidChance')]];
  if (pull) factors.push(['wealth', pull.chance]);
  const chance = clamp(composeModifiers(state, config, 'raidChance', 'colony', lerp(chanceMin, chanceMax, difficulty), factors), 0, 1);
  if (Math.random() >= chance) {
    return;
  }

  startRaid(state, config, runtime, raidConfig, seasonIndex);
}

// Start a new raid and spawn beasts.
function startRaid(state, config, runtime, raidConfig, seasonIndex) {
  const duration = Math.max(1, Number(raidConfig.durationTicks || 0));
  const raidState = state.raid || {};
  const raidStats = ensureRaidStats(state);
  raidState.active = true;
  raidState.ticksRemaining = duration;
  raidState.duration = duration;
  raidState.lastSeasonIndex = seasonIndex;
  const pull = wealthPull(state, config);
  raidState.beasts = spawnRaidBeasts(state, runtime, raidConfig, pull ? pull.strength : 1);
  raidState.spawned = raidState.beasts.length;
  raidState.seasonName = state.season ? state.season.name : null;
  state.raid = raidState;
  raidStats.count = Number(raidStats.count || 0) + 1;
  const drawn = pull && pull.excess > 0;
  emitSurfaceRaidStarted(state, config, raidState, drawn ? "Raid: beasts enter the valley, drawn by the hold's wealth" : 'Raid: beasts enter the valley');
}

// Advance raid state and conclude when the timer ends.
function updateRaidTick(state, config, runtime) {
  const raidState = state.raid;
  if (!raidState || !raidState.active) {
    return;
  }
  const spatial = spatialSettings((config && config.raids) || {});
  if (spatial.enabled) {
    updateSpatialRaid(state, config, runtime, raidState, spatial);
  } else {
    moveRaidBeasts(raidState.beasts || [], runtime, state, config);
  }
  applyWatchtowerAttacks(state, config, raidState);
  raidState.ticksRemaining = Math.max(0, Number(raidState.ticksRemaining || 0) - 1);
  if (raidState.ticksRemaining > 0) {
    return;
  }
  finishRaid(state, config, raidState);
}

// Resolve raid outcomes including deaths and loot loss.
function finishRaid(state, config, raidState) {
  const raidConfig = (config && config.raids) || {};
  const raidStats = ensureRaidStats(state);
  const houses = (state.structures || []).filter((structure) => structure.type === 'house');
  const houseMap = new Map(houses.map((house) => [house.id, house]));
  const exposed = [];
  // Explorers' Guild parties are off the map, and with `raids.shelterBelow` (E198) delvers on Underrealm duty are below
  // ground (they skip the run home): neither victims nor defenders of the valley.
  const shelterBelow = raidConfig.shelterBelow === true;
  const present = state.dwarves.filter((dwarf) => !dwarf.guildPartyId && !dwarf.tradeCaravanId && !(shelterBelow && onUnderrealmDuty(dwarf)));

  for (const dwarf of present) {
    const home = dwarf.homeId ? houseMap.get(dwarf.homeId) : null;
    const sheltered = Boolean(home && dwarf.x === home.x && dwarf.y === home.y);
    if (!sheltered) {
      exposed.push(dwarf);
    }
  }

  const exposedCount = exposed.length;
  const totalDefense = computeRaidDefense(state, config, raidConfig, present);
  const difficulty = getRaidDifficulty(config, state);
  // Q1: beasts the watchtowers shot down do no harm; the raid strikes with the share still alive.
  const spawned = Number(raidState.spawned || 0);
  const surviving = spawned > 0 ? clamp((raidState.beasts || []).length / spawned, 0, 1) : 1;
  const deathRate = clamp(raidDeathFactor(state, config, raidConfig, totalDefense, difficulty) * surviving, 0, 1);
  // With `raids.spatial` the beasts struck during the raid, where they met the dwarves (`updateBeastAttacks`).
  if (spatialSettings(raidConfig).enabled) {
    concludeRaid(state, config, raidState, raidStats, [], 0, totalDefense, difficulty, surviving);
    return;
  }
  let deaths = Math.ceil(exposedCount * deathRate);
  if (exposedCount > 0 && deaths === 0 && surviving > 0) {
    deaths = 1;
  }
  deaths = clamp(deaths, 0, exposedCount);

  let raidDeaths = 0;
  let deadDwarves = [];
  if (deaths > 0) {
    const victims = exposed.slice();
    shuffleInPlace(victims);
    const dead = victims.slice(0, deaths);
    deadDwarves = dead.slice();
    const deadIds = new Set(dead.map((dwarf) => dwarf.id));
    raidDeaths = applyRaidDeaths(state, deadIds);
  }
  concludeRaid(state, config, raidState, raidStats, deadDwarves, raidDeaths, totalDefense, difficulty, surviving);
}

// The raid's end: deaths booked in the raid's statistics, stores looted, the outcome told, the raid closed.
function concludeRaid(state, config, raidState, raidStats, deadDwarves, raidDeaths, totalDefense, difficulty, surviving) {
  const raidConfig = (config && config.raids) || {};
  const spatial = spatialSettings(raidConfig).enabled;
  if (spatial) {
    deadDwarves = (raidState.victims || []).slice();
    raidDeaths = deadDwarves.length;
  } else if (raidDeaths > 0) {
    raidStats.deaths = Number(raidStats.deaths || 0) + raidDeaths;
  }
  raidStats.lastRaidDeaths = raidDeaths;
  raidStats.lastRaidTick = Number(state.tick || 0);
  const lossConfig = raidConfig.resourceLoss || {};
  const lossMin = clamp(Number(lossConfig.min ?? 0), 0, 1);
  const lossMax = clamp(Number(lossConfig.max ?? lossMin), 0, 1);
  const baseLoss = lerp(lossMin, lossMax, difficulty);
  const mythLossMultiplier = getMythMultiplier(state, config, 'raidResourceLoss', 1);
  const alchemyLossMultiplier = getAlchemyMultiplier(state, config, 'raidResourceLoss', 1);
  const externalLossMultiplier = Math.max(0.1, Number(getExternalCampModifier(state, 'raidResourceLoss', 1) || 1));
  const lossRatio = clamp(
    baseLoss
      * (1 - totalDefense)
      * mythLossMultiplier
      * alchemyLossMultiplier
      * getSchismModifier(state, 'raidResourceLoss', 1)
      * externalLossMultiplier
      * surviving,
    0,
    1,
  );
  const stolen = applyRaidResourceLoss(state, lossRatio, lossConfig.weights || {});
  addRaidLoot(raidStats, stolen);
  const stolenLabel = formatRaidLoot(stolen);

  const parts = [];
  if (raidDeaths > 0) {
    parts.push(`${raidDeaths} slain`);
  }
  if (stolenLabel) {
    parts.push(`loot ${stolenLabel}`);
  }

  const message = parts.length > 0 ? `Raid ended: ${parts.join(', ')}` : 'Raid ended: no losses';
  emitSurfaceRaidResolved(state, config, {
    message,
    victims: deadDwarves,
    raidDeaths,
    stolen,
    difficulty,
    defense: totalDefense,
  });

  raidState.active = false;
  raidState.ticksRemaining = 0;
  raidState.beasts = [];
  if (spatial) raidState.victims = [];
}


// The raid's defense, from 0 to 1: guards in full and other adults in part (game v2 castes, E70) against
// `raids.castes.defenseAdults` guard-equivalents, the watchtowers, the clans, the temple, the camps, the schism.
function computeRaidDefense(state, config, raidConfig, present) {
  const population = Math.max(1, present.length);
  const casteDefense = raidConfig.castes || {};
  const adults = present.filter((dwarf) => isAdult(dwarf, config)).reduce((sum, dwarf) => sum + (dwarf.caste === 'guards' ? 1 : Number(casteDefense.otherShare ?? 0.25)), 0);
  const defenseAdults = Math.max(1, Number(casteDefense.defenseAdults || raidConfig.defenseAdults || population));
  const defenseMax = clamp(Number(raidConfig.defenseMax ?? 0), 0, 1);
  const defense = clamp(adults / defenseAdults, 0, defenseMax);
  const towerConfig = (config.structures && config.structures.watchtower) || {};
  const towerRaid = towerConfig.raid || {};
  const towerCount = (state.structures || []).filter((structure) => structure.type === 'watchtower').length;
  const towerDefensePer = Math.max(0, Number(towerRaid.defensePerTower ?? 0));
  const towerDefenseMax = clamp(Number(towerRaid.defenseMax ?? 0), 0, 1);
  const towerDefense = clamp(towerCount * towerDefensePer, 0, towerDefenseMax);
  const clanDefenseBonus = getClanRaidBonus(state, config, 'raid_defense_bonus');
  const templeDefenseBonus = getTempleRaidDefenseBonus(state, config);
  const externalDefenseBonus = Math.max(0, Number(getExternalCampModifier(state, 'raidDefenseBonus', 0) || 0));
  const schismDefenseMultiplier = Math.max(0.1, Number(getSchismModifier(state, 'raidDefense', 1) || 1));
  return clamp(
    (defense + towerDefense + clanDefenseBonus + templeDefenseBonus + externalDefenseBonus) * schismDefenseMultiplier,
    0,
    1,
  );
}

// The raid's death factor before the beasts shot down: the difficulty's death rate, cut by the defense, the myths,
// alchemy, the schism, the camps, the contracts, the guild's raider watch and hired mercenaries (unclamped).
function raidDeathFactor(state, config, raidConfig, totalDefense, difficulty) {
  const deathConfig = raidConfig.deathRate || {};
  const deathMin = clamp(Number(deathConfig.min ?? 0), 0, 1);
  const deathMax = clamp(Number(deathConfig.max ?? deathMin), 0, 1);
  const mythDeathMultiplier = getMythMultiplier(state, config, 'raidDeathRate', 1);
  const alchemyDeathMultiplier = getAlchemyMultiplier(state, config, 'raidDeathRate', 1);
  const externalDeathMultiplier = Math.max(0.1, Number(getExternalCampModifier(state, 'raidDeathRate', 1) || 1));
  const contractReduction = clamp(getContractRaidDeathRateReduction(state), 0, 0.95);
  return lerp(deathMin, deathMax, difficulty)
    * (1 - totalDefense)
    * mythDeathMultiplier
    * alchemyDeathMultiplier
    * getSchismModifier(state, 'raidDeathRate', 1)
    * externalDeathMultiplier
    * (1 - contractReduction)
    * guildFactor(state, config, 'raider_watch', 'surface')
    * mercenaryFactor(state, config);
}

// The settings of raids of place (`raids.spatial`, off until measured).
function spatialSettings(raidConfig) {
  const raw = (raidConfig && raidConfig.spatial) || {};
  const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  return {
    enabled: raw.enabled === true,
    huntRange: Math.max(0, Math.floor(num(raw.huntRange))),
    chaseSteps: Math.max(1, Math.floor(num(raw.chaseSteps))),
    alarmRange: Math.max(0, Math.floor(num(raw.alarmRange))),
    strikeChance: clamp(num(raw.strikeChance), 0, 1),
    strikeCooldown: Math.max(0, Math.floor(num(raw.strikeCooldown))),
    shelterAnyHouse: raw.shelterAnyHouse === true,
    bellRange: Math.max(0, Math.floor(num(raw.bellRange))),
    bellSight: Math.max(0, Math.floor(num(raw.bellSight))),
  };
}

// The house a dwarf runs to when a raid's alarm reaches it: its own home, or with raids of place and
// `spatial.shelterAnyHouse` the nearest house of any village (in danger a dwarf runs through the nearest door).
function raidShelter(state, config, dwarf) {
  const settings = spatialSettings(config && config.raids);
  const houses = (state.structures || []).filter((structure) => structure.type === 'house');
  if (!(settings.enabled && settings.shelterAnyHouse)) {
    return dwarf.homeId ? houses.find((house) => house.id === dwarf.homeId) || null : null;
  }
  let shelter = null;
  let best = Infinity;
  for (const house of houses) {
    const distance = Math.abs(house.x - dwarf.x) + Math.abs(house.y - dwarf.y);
    if (distance < best) { best = distance; shelter = house; }
  }
  return shelter;
}

// The dwarves a beast can strike: on the surface, on the map, away from their house's cell (any house's with
// `spatial.shelterAnyHouse`) and not on patrol (a patrolling guard meets the beasts in a fight, `patrols.js`).
function exposedDwarves(state, settings) {
  const houseList = (state.structures || []).filter((structure) => structure.type === 'house');
  const houses = new Map(houseList.map((house) => [house.id, house]));
  const cells = settings.shelterAnyHouse ? new Set(houseList.map((house) => `${house.x},${house.y}`)) : null;
  return state.dwarves.filter((dwarf) => {
    if (dwarf.guildPartyId || dwarf.tradeCaravanId || dwarf.expedition || dwarf.patrol || onUnderrealmDuty(dwarf)) return false;
    if (cells) return !cells.has(`${dwarf.x},${dwarf.y}`);
    const home = dwarf.homeId ? houses.get(dwarf.homeId) : null;
    return !(home && dwarf.x === home.x && dwarf.y === home.y);
  });
}

// Raids of place (`raids.spatial`): each beast hunts the nearest exposed dwarf within `huntRange` (else it roams),
// running `chaseSteps` cells a tick, and, beside it, strikes once every `strikeCooldown` ticks (the dwarves flee home
// only when a beast comes within `alarmRange`, `raidAlarm`): a patrolling guard within reach meets the beast first
// (`patrols.interceptStrike`), otherwise the dwarf dies with `strikeChance` times the raid's death factor (defense,
// myths, alchemy, schism, camps, contracts, guild). The dead are booked as surface-raid deaths at once and told
// when the raid ends.
function updateSpatialRaid(state, config, runtime, raidState, settings) {
  const raidConfig = config.raids || {};
  const beasts = raidState.beasts || [];
  let exposed = exposedDwarves(state, settings);
  for (const beast of beasts) {
    if (beast.dead) continue;
    let prey = null;
    let best = Infinity;
    for (const dwarf of exposed) {
      const distance = Math.abs(dwarf.x - beast.x) + Math.abs(dwarf.y - beast.y);
      if (distance <= settings.huntRange && distance < best) { best = distance; prey = dwarf; }
    }
    if (beast.cooldown > 0) beast.cooldown -= 1;
    if (!prey) { moveDwarf(beast, runtime, state, config); continue; }
    if (best > 1) {
      const chase = settings.chaseSteps * worldStepsThisTick(state, config, runtime);
      for (let step = 0; step < chase && Math.abs(prey.x - beast.x) + Math.abs(prey.y - beast.y) > 1; step += 1) {
        moveTowardsStep(beast, prey, runtime, state, config);
      }
      continue;
    }
    if (beast.cooldown > 0) continue;
    beast.cooldown = settings.strikeCooldown;
    if (interceptStrike(state, config, beast, prey)) continue;
    const present = state.dwarves.filter((dwarf) => !dwarf.guildPartyId && !dwarf.tradeCaravanId && !(raidConfig.shelterBelow === true && onUnderrealmDuty(dwarf)));
    const totalDefense = computeRaidDefense(state, config, raidConfig, present);
    const chance = clamp(settings.strikeChance * raidDeathFactor(state, config, raidConfig, totalDefense, getRaidDifficulty(config, state)), 0, 1);
    if (Math.random() >= chance) continue;
    applyRaidDeaths(state, new Set([prey.id]));
    raidState.victims = [...(raidState.victims || []), prey];
    const stats = ensureRaidStats(state);
    stats.deaths = Number(stats.deaths || 0) + 1;
    exposed = exposed.filter((dwarf) => dwarf !== prey);
  }
  raidState.beasts = beasts.filter((beast) => !beast.dead);
}

// A dwarf working an Underrealm floor (the same test `dwarf_actions.js` uses to skip the surface).
function onUnderrealmDuty(dwarf) {
  return Boolean(dwarf && dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false);
}

// Remove dwarves killed in a raid and clean up their jobs.
function applyRaidDeaths(state, deadIds) {
  if (!deadIds || deadIds.size === 0) {
    return 0;
  }
  recordDeaths(state, 'raid', deadIds.size);
  state.dwarves = state.dwarves.filter((dwarf) => !deadIds.has(dwarf.id));
  state.jobs = state.jobs.filter((job) => !deadIds.has(job.dwarfId));
  return deadIds.size;
}

// Apply stockpile losses based on configured weights.
function applyRaidResourceLoss(state, lossRatio, weights) {
  const totals = {};
  if (!state || !state.stockpile) {
    return totals;
  }
  const stockpile = state.stockpile;
  for (const [resource, amount] of Object.entries(stockpile)) {
    const weight = Number(weights[resource] ?? 0);
    if (!Number.isFinite(weight) || weight <= 0) {
      continue;
    }
    const current = Math.max(0, Number(amount || 0));
    if (current <= 0) {
      continue;
    }
    const loss = Math.max(0, Math.floor(current * lossRatio * weight));
    if (loss > 0) {
      stockpile[resource] = current - loss;
      totals[resource] = loss;
    }
  }
  return totals;
}

// Format stolen loot for event messaging.
function formatRaidLoot(stolen) {
  if (!stolen || typeof stolen !== 'object') {
    return '';
  }
  const entries = Object.entries(stolen).filter(([, value]) => Number(value || 0) > 0);
  if (entries.length === 0) {
    return '';
  }
  return entries.map(([key, value]) => `${key}=${value}`).join(' ');
}

// Ensure raid stats exist on the state.
function ensureRaidStats(state) {
  if (!state.raidStats) {
    state.raidStats = {
      count: 0,
      deaths: 0,
      loot: {},
      lastRaidDeaths: 0,
      lastRaidTick: 0,
    };
  }
  if (!state.raidStats.loot || typeof state.raidStats.loot !== 'object') {
    state.raidStats.loot = {};
  }
  if (!Number.isFinite(state.raidStats.lastRaidDeaths)) {
    state.raidStats.lastRaidDeaths = 0;
  }
  if (!Number.isFinite(state.raidStats.lastRaidTick)) {
    state.raidStats.lastRaidTick = 0;
  }
  return state.raidStats;
}

// Accumulate raid loot in stats.
function addRaidLoot(raidStats, stolen) {
  if (!raidStats || !stolen || typeof stolen !== 'object') {
    return;
  }
  const loot = raidStats.loot || {};
  for (const [resource, amount] of Object.entries(stolen)) {
    const value = Math.max(0, Number(amount || 0));
    if (!Number.isFinite(value) || value <= 0) {
      continue;
    }
    loot[resource] = Number(loot[resource] || 0) + value;
  }
  raidStats.loot = loot;
}

// Spawn raid beasts based on population size.
// `strength` (the wealth's pull, 1 without it) scales the count and its maximum.
function spawnRaidBeasts(state, runtime, raidConfig, strength = 1) {
  if (!runtime || runtime.gridWidth <= 0 || runtime.gridHeight <= 0) {
    return [];
  }
  const beastConfig = raidConfig.beasts || {};
  const minCount = Math.max(0, Number(beastConfig.min ?? 1));
  const maxCount = Math.max(minCount, Number(beastConfig.max ?? minCount));
  const perPop = Math.max(1, Number(beastConfig.perPop ?? 15));
  const population = Math.max(0, state.dwarves.length);
  let count = Math.round(population / perPop * strength);
  count = clamp(count, minCount, strength === 1 ? maxCount : Math.round(maxCount * strength));

  const beasts = [];
  for (let i = 0; i < count; i += 1) {
    beasts.push(spawnRaidBeast(state, runtime));
  }
  return beasts;
}

// Spawn a single raid beast on a map edge.
function spawnRaidBeast(state, runtime) {
  const side = RAID_SIDES[Math.floor(Math.random() * RAID_SIDES.length)];
  const pos = findEdgeWalkablePosition(state, runtime, side);
  if (pos) {
    return pos;
  }
  return findAnyWalkablePosition(state, runtime) || { x: 0, y: 0 };
}

// Move raid beasts randomly each tick.
function moveRaidBeasts(beasts, runtime, state, config) {
  if (!Array.isArray(beasts)) {
    return;
  }
  for (const beast of beasts) {
    moveDwarf(beast, runtime, state, config);
  }
}

// Resolve watchtower attacks against beasts during raids.
function applyWatchtowerAttacks(state, config, raidState) {
  if (!raidState || !raidState.active) {
    return;
  }
  const towerConfig = (config.structures && config.structures.watchtower) || {};
  const raidConfig = towerConfig.raid || {};
  const range = Math.max(0, Number(raidConfig.range ?? 0));
  const hitChance = clamp(Number(raidConfig.hitChance ?? 0), 0, 1);
  const baseMaxKills = Math.max(0, Number(raidConfig.maxKillsPerTick ?? 0));
  const clanMaxKillsBonus = getClanRaidBonus(state, config, 'raid_max_kills_bonus');
  const maxKillsPerTick = Math.max(0, Math.round(baseMaxKills * (1 + clanMaxKillsBonus)));
  if (range <= 0 || hitChance <= 0 || maxKillsPerTick <= 0) {
    return;
  }

  const towers = (state.structures || []).filter((structure) => structure.type === 'watchtower');
  if (towers.length === 0) {
    return;
  }
  const beasts = Array.isArray(raidState.beasts) ? raidState.beasts : [];
  if (beasts.length === 0) {
    return;
  }

  let kills = 0;
  for (const tower of towers) {
    if (kills >= maxKillsPerTick || beasts.length === 0) {
      break;
    }
    let targetIndex = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < beasts.length; i += 1) {
      const beast = beasts[i];
      const distance = Math.abs(beast.x - tower.x) + Math.abs(beast.y - tower.y);
      if (distance <= range && distance < bestDistance) {
        bestDistance = distance;
        targetIndex = i;
        if (distance === 0) {
          break;
        }
      }
    }
    if (targetIndex < 0) {
      continue;
    }
    if (Math.random() <= hitChance) {
      beasts.splice(targetIndex, 1);
      kills += 1;
    }
  }

  raidState.beasts = beasts;
}

// Resolve raid difficulty value from config.
function getRaidDifficulty(config, state) {
  const aiConfig = (config && config.ai) || {};
  const base = clamp(Number(aiConfig.difficulty), 0, 1);
  const multiplier = Number(state && state.endgameDifficulty || 1);
  if (!Number.isFinite(multiplier) || multiplier <= 0) {
    return base;
  }
  return clamp(base * multiplier, 0, 1);
}

// Linear interpolation helper for raid scaling.
function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Whether a village's bell rings now: all through a raid, or with `bellSight` while its watch sees a live beast.
function bellRings(raid, center, settings) {
  return !(settings.bellSight > 0) || (raid.beasts || []).some((beast) => !beast.dead
    && Math.abs(beast.x - center.x) + Math.abs(beast.y - center.y) <= settings.bellSight);
}

// Whether a dwarf runs home before the raid: always in the old raids; with raids of place within `bellRange` of a
// village centre (the alarm bell) or once a live beast is within `raids.spatial.alarmRange` of it (until then it keeps
// working).
function raidAlarm(state, config, dwarf) {
  const raid = state.raid;
  if (!raid || !raid.active) return false;
  const settings = spatialSettings((config && config.raids) || {});
  if (!settings.enabled) return true;
  // The village's alarm bell: within `bellRange` of a village centre every dwarf stays inside, for the whole raid or,
  // with `bellSight`, only while a live beast is that near to the village (STRUGGLE.md 4.11).
  if (settings.bellRange > 0 && (state.villages || []).some((village) => village.center
    && Math.abs(village.center.x - dwarf.x) + Math.abs(village.center.y - dwarf.y) <= settings.bellRange
    && bellRings(raid, village.center, settings))) return true;
  return (raid.beasts || []).some((beast) => !beast.dead && Math.abs(beast.x - dwarf.x) + Math.abs(beast.y - dwarf.y) <= settings.alarmRange);
}

module.exports = {
  updateRaidStart,
  updateRaidTick,
  raidAlarm,
  raidShelter,
};
