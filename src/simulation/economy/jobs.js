"use strict";

const { getLeverSetting } = require('../council/levers');
const { planWork } = require('./work_plan');
const { clamp } = require("../../utils");
const { getClanEffects } = require("../../identity/clans");
const { getSeasonModifier } = require("../season");
const { isAdult } = require("../people/population");
const { getAlchemyMultiplier } = require("./alchemy");
const { createGatherJob, getStockpileTarget, hasInputs, consumeInputs } = require("./resources");
const { createBreweryBuildJob } = require("./structures");

const BUILD_CLASS_ORDER = ["housing", "economy", "defense", "special"];

// Assign jobs to idle dwarves: the game v2 work plan (E69) decides by caste, one hunger signal and shifts.
function assignJobs(state, config, runtime, action) {
  planWork(state, config, runtime, action);
}

// Count active jobs per produced resource (gather, hunt and craft jobs all carry `resource`).
function countWorkersByResource(jobs) {
  const counts = {};
  for (const job of jobs || []) {
    if (job && job.resource) {
      counts[job.resource] = Number(counts[job.resource] || 0) + 1;
    }
  }
  return counts;
}

// Assign idle dwarves so each shortage's share of workers tracks its share of shortage score
// (weight x severity). Shortages with zero score are ignored; existing workers count toward shares.
function assignProportionalShortageJobs(state, shortages, orderedDwarves, createJob, commitJob) {
  const active = shortages.filter((shortage) => shortage.score > 0);
  if (active.length === 0) {
    return;
  }
  const totalScore = active.reduce((sum, shortage) => sum + shortage.score, 0);
  const current = countWorkersByResource(state.jobs);
  const workforce = orderedDwarves.length
    + active.reduce((sum, shortage) => sum + Number(current[shortage.resource] || 0), 0);
  for (const dwarf of orderedDwarves) {
    const ranked = active
      .map((shortage) => ({
        shortage,
        deficit: (shortage.score / totalScore) * workforce - Number(current[shortage.resource] || 0),
      }))
      .sort((a, b) => b.deficit - a.deficit || b.shortage.score - a.shortage.score);
    let job = null;
    for (const entry of ranked) {
      job = createJob(entry.shortage.resource, dwarf);
      if (job) {
        current[entry.shortage.resource] = Number(current[entry.shortage.resource] || 0) + 1;
        break;
      }
    }
    if (!job) {
      break;
    }
    commitJob(job, dwarf);
  }
}

// Check whether a dwarf can be assigned work.
function canWork(dwarf, config) {
  const underrealmDutyActive = Boolean(
    dwarf
    && dwarf.underrealmDuty
    && dwarf.underrealmDuty.active !== false
    && Number(dwarf.underrealmDuty.depth || 0) > 0,
  );
  // Game v2 health (V7): the sick do not work.
  // Game v2 knowledge (V10): scholars study instead.
  return isAdult(dwarf, config) && !dwarf.expedition && !underrealmDutyActive && !dwarf.sick && !dwarf.scholar;
}

// Workforce state of a dwarf as the measurements count it: 'busy', 'idle' or null (not able to work).
// Explorers' Guild members away count as able adults at work even off the map (EVIDENCE.md 6.1 rule); the
// job assignment itself still uses `canWork`, which leaves everyone away out.
function workforceState(dwarf, config) {
  if (dwarf && dwarf.guildPartyId && isAdult(dwarf, config)) return 'busy';
  if (!canWork(dwarf, config)) return null;
  return dwarf.job ? 'busy' : 'idle';
}

// Take an idle dwarf with the requested role if available.
function takeIdleDwarf(idleDwarves, role) {
  if (!role) {
    return idleDwarves.shift() || null;
  }
  const index = idleDwarves.findIndex((dwarf) => dwarf.role === role);
  if (index < 0) {
    return null;
  }
  return idleDwarves.splice(index, 1)[0] || null;
}

// Apply clan build tick modifiers to a job, if applicable.
function applyClanBuildTicks(job, dwarf, config, state) {
  if (!job) {
    return;
  }
  if (
    job.type !== "build"
    && job.type !== "upgrade"
    && job.type !== "upgrade_tools"
    && job.type !== "upgrade_structure"
  ) {
    return;
  }
  const clanEffects = dwarf ? getClanEffects(config, dwarf.clanId) : {};
  const clanBonus = Math.max(0, Number(clanEffects.build_ticks_bonus || 0));
  const clanMultiplier = Math.max(0, 1 - clanBonus);
  const alchemyMultiplier = getAlchemyMultiplier(state, config, "buildTicks", 1);
  const totalMultiplier = Math.max(0.1, clanMultiplier * alchemyMultiplier);
  if (Math.abs(totalMultiplier - 1) < 0.0001) {
    return;
  }
  const workRemaining = Math.max(1, Number(job.workRemaining || 1));
  job.workRemaining = Math.max(1, Math.round(workRemaining * totalMultiplier));
}

// Clone a cost map while keeping only positive numeric values.
function cloneCost(cost) {
  const result = {};
  if (!cost || typeof cost !== "object") {
    return result;
  }
  for (const [resource, amount] of Object.entries(cost)) {
    const value = Number(amount || 0);
    if (Number.isFinite(value) && value > 0) {
      result[resource] = value;
    }
  }
  return result;
}

// Resolve build queue limits for parallel construction.
function getBuildQueueConfig(config) {
  const jobsConfig = (config && config.jobs) || {};
  const queue = jobsConfig.buildQueue || {};
  // X2 (S5): null means no limit; sites are then bounded by builders, materials and the planners.
  const maxConcurrent = queue.maxConcurrent === null ? Infinity : Math.max(1, Math.floor(Number(queue.maxConcurrent ?? 1)));
  const maxPerTick = queue.maxPerTick === null ? Infinity : Math.max(1, Math.floor(Number(queue.maxPerTick ?? maxConcurrent)));
  return { maxConcurrent, maxPerTick };
}

function buildReservedPositionsFromJobs(jobs) {
  const reserved = new Set();
  for (const job of jobs) {
    if ((job.type === "build" || job.type === "upgrade") && job.target) {
      reserved.add(`${job.target.x},${job.target.y}`);
    }
  }
  return reserved;
}

// Initialize the build queue state for the current tick.
function createBuildQueueState(state, config) {
  const jobs = (state && Array.isArray(state.jobs)) ? state.jobs : [];
  const { maxConcurrent, maxPerTick } = getBuildQueueConfig(config);
  const active = jobs.filter((job) => job.type === "build" || job.type === "upgrade").length;
  const remainingTotal = Math.max(0, maxConcurrent - active);
  const remaining = Math.max(0, Math.min(maxPerTick, remainingTotal));
  const reservedPositions = buildReservedPositionsFromJobs(jobs);
  const reservedStructures = new Set();
  for (const job of jobs) {
    if (job.type === "upgrade" && job.structureId) {
      reservedStructures.add(job.structureId);
    }
  }
  return {
    remaining,
    reservedPositions,
    reservedStructures,
  };
}

// Reserve a build slot and target to avoid duplicates.
function reserveBuildQueue(buildQueue, buildJob) {
  if (!buildQueue) {
    return;
  }
  buildQueue.remaining = Math.max(0, Number(buildQueue.remaining || 0) - 1);
  if (buildJob && buildJob.target) {
    buildQueue.reservedPositions.add(`${buildJob.target.x},${buildJob.target.y}`);
  }
  if (buildJob && buildJob.type === "upgrade" && buildJob.structureId) {
    buildQueue.reservedStructures.add(buildJob.structureId);
  }
}

// Clamp one governor class weight to configured AI ranges.
function clampGovernorWeight(value, minWeight, maxWeight, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  if (maxWeight > minWeight) {
    return clamp(numeric, minWeight, maxWeight);
  }
  return fallback;
}

// Assign brewery jobs to keep brewmasters stationed at breweries.
function assignBreweryJobs(state, config, runtime, brewers, buildQueue) {
  const breweryConfig = (config.structures && config.structures.brewery) || {};
  const maxCount = Number(breweryConfig.maxCount ?? 0);
  const workersPer = Math.max(
    0,
    Number(breweryConfig.workersPerBrewery ?? breweryConfig.capacity ?? 0),
  );
  if (workersPer <= 0) {
    return;
  }
  const breweries = (state.structures || []).filter(
    (structure) => structure.type === "brewery",
  );
  const canBuildMore = maxCount > 0 && breweries.length < maxCount;
  if (canBuildMore && buildQueue && buildQueue.remaining > 0) {
    const hasBreweryBuild = state.jobs.some(
      (job) => job.type === "build" && job.structureType === "brewery",
    );
    if (!hasBreweryBuild) {
      const buildJob = createBreweryBuildJob(
        state,
        config,
        runtime,
        buildQueue.reservedPositions,
      );
      if (buildJob && brewers.length > 0) {
        const dwarf = brewers.shift();
        if (!dwarf) {
          return;
        }
        buildJob.dwarfId = dwarf.id;
        applyClanBuildTicks(buildJob, dwarf, config, state);
        dwarf.job = buildJob;
        state.jobs.push(buildJob);
        reserveBuildQueue(buildQueue, buildJob);
      }
    }
  }
  if (breweries.length === 0) {
    return;
  }

  const workersByBrewery = {};
  for (const job of state.jobs) {
    if (job.type !== "brewery" || !job.structureId) {
      continue;
    }
    workersByBrewery[job.structureId] =
      Number(workersByBrewery[job.structureId] || 0) + 1;
  }

  for (const brewery of breweries) {
    const active = Number(workersByBrewery[brewery.id] || 0);
    let openSlots = workersPer - active;
    while (openSlots > 0 && brewers.length > 0) {
      const dwarf = brewers.shift();
      if (!dwarf) {
        return;
      }
      const job = {
        id: `job_${state.jobCounter++}`,
        type: "brewery",
        structureId: brewery.id,
        target: { x: brewery.x, y: brewery.y },
        workRemaining: 1,
        dwarfId: dwarf.id,
      };
      dwarf.job = job;
      state.jobs.push(job);
      openSlots -= 1;
    }
    if (brewers.length === 0) {
      return;
    }
  }
}

// Normalize an armory recipe definition from config.
function normalizeArmoryRecipe(outputId, recipeConfig) {
  if (!outputId) {
    return null;
  }
  const raw = recipeConfig && typeof recipeConfig === "object"
    ? recipeConfig
    : {};
  const rawCost = raw.cost && typeof raw.cost === "object" ? raw.cost : {};
  const cost = {};
  for (const [resource, amount] of Object.entries(rawCost)) {
    const value = Number(amount || 0);
    if (!Number.isFinite(value) || value <= 0) {
      continue;
    }
    cost[resource] = value;
  }
  const requiredMinerals = Array.isArray(raw.minerals)
    ? raw.minerals.map((id) => String(id))
    : [];
  return {
    id: String(raw.id || outputId),
    outputId: String(outputId),
    type: String(raw.type || "equipment"),
    tier: Math.max(0, Math.floor(Number(raw.tier || 0))),
    minLevel: Math.max(1, Math.floor(Number(raw.min_level || 1))),
    maxStock: Math.max(0, Number(raw.max_stock || 0)),
    workTicks: Math.max(1, Math.floor(Number(raw.work_ticks || 20))),
    outputAmount: Math.max(0, Number(raw.output || 1)),
    requiredMinerals,
    cost,
  };
}

// Build ordered armory recipes (legacy kit + optional equipment recipes).
function buildArmoryRecipeCatalog(config, armoryConfig, kitResource) {
  const expeditionConfig = (config.ruins && config.ruins.expedition) || {};
  const legacyKitResource = String(kitResource || expeditionConfig.kitResource || "expedition_kit");
  const legacyRecipe = {
    id: legacyKitResource,
    outputId: legacyKitResource,
    type: "kit",
    tier: 0,
    minLevel: 1,
    maxStock: Math.max(0, Number(armoryConfig.kitMax ?? 0)),
    workTicks: Math.max(1, Math.floor(Number(armoryConfig.kitTicks || 20))),
    outputAmount: Math.max(0, Number(armoryConfig.kitOutput ?? 1)),
    requiredMinerals: [],
    cost: cloneCost(armoryConfig.kitCost || {}),
  };
  const recipes = [legacyRecipe];

  const equipment = (armoryConfig && armoryConfig.equipment) || {};
  if (equipment.enabled === false) {
    return recipes;
  }
  const rawRecipes = equipment.recipes && typeof equipment.recipes === "object"
    ? equipment.recipes
    : {};
  for (const [outputId, rawRecipe] of Object.entries(rawRecipes)) {
    const normalized = normalizeArmoryRecipe(outputId, rawRecipe);
    if (!normalized || normalized.outputAmount <= 0) {
      continue;
    }
    recipes.push(normalized);
  }

  const order = Array.isArray(equipment.craft_order)
    ? equipment.craft_order.map((id) => String(id))
    : [];
  const orderIndex = new Map();
  for (let index = 0; index < order.length; index += 1) {
    const outputId = order[index];
    if (!orderIndex.has(outputId)) {
      orderIndex.set(outputId, index);
    }
  }

  recipes.sort((left, right) => {
    const leftOrder = orderIndex.has(left.outputId)
      ? orderIndex.get(left.outputId)
      : Number.MAX_SAFE_INTEGER;
    const rightOrder = orderIndex.has(right.outputId)
      ? orderIndex.get(right.outputId)
      : Number.MAX_SAFE_INTEGER;
    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }
    if (left.minLevel !== right.minLevel) {
      return left.minLevel - right.minLevel;
    }
    if (left.tier !== right.tier) {
      return left.tier - right.tier;
    }
    return left.outputId.localeCompare(right.outputId);
  });
  return recipes;
}

// Read current armory level with config-aware clamping.
function getArmoryLevel(armory, armoryConfig) {
  const maxLevel = Math.max(1, Number(armoryConfig.levelMax || 1));
  const rawLevel = Math.max(1, Number(armory && armory.level || 1));
  return Math.min(maxLevel, Math.floor(rawLevel));
}

// Resolve allowed minerals for a specific armory level.
function getArmoryAllowedMinerals(armoryConfig, armoryLevel) {
  const levelConfig = getStructureLevelConfig(armoryConfig, armoryLevel);
  const minerals = levelConfig && Array.isArray(levelConfig.allowed_minerals)
    ? levelConfig.allowed_minerals
    : null;
  if (!minerals) {
    return null;
  }
  const allowed = new Set();
  for (const mineral of minerals) {
    allowed.add(String(mineral));
  }
  return allowed;
}

// Check if an armory recipe is currently craftable.
function isArmoryRecipeCraftable(state, recipe, armoryLevel, allowedMinerals, reservedByOutput) {
  if (!recipe || recipe.outputAmount <= 0) {
    return false;
  }
  if (armoryLevel < recipe.minLevel) {
    return false;
  }
  if (allowedMinerals && recipe.requiredMinerals.length > 0) {
    for (const mineral of recipe.requiredMinerals) {
      if (!allowedMinerals.has(mineral)) {
        return false;
      }
    }
  }
  const reserved = Number((reservedByOutput && reservedByOutput[recipe.outputId]) || 0);
  const current = Number((state.stockpile && state.stockpile[recipe.outputId]) || 0);
  if (recipe.maxStock > 0 && current + reserved >= recipe.maxStock) {
    return false;
  }
  if (Object.keys(recipe.cost).length > 0 && !hasInputs(state.stockpile, recipe.cost)) {
    return false;
  }
  return true;
}

// Assign armory jobs to craft kits and tiered equipment.
function assignArmoryJobs(state, config, idleDwarves, roleConfig, emergency) {
  const ruinsConfig = config.ruins || {};
  if (ruinsConfig.enabled === false) {
    return;
  }
  const armoryConfig = (config.structures && config.structures.armory) || {};
  if (armoryConfig.pauseOnEmergency !== false && emergency) {
    return;
  }
  const workersPer = Math.max(
    0,
    Number(armoryConfig.workersPerArmory ?? armoryConfig.capacity ?? 0),
  );
  if (workersPer <= 0) {
    return;
  }
  const armories = (state.structures || []).filter(
    (structure) => structure.type === "armory",
  );
  if (armories.length === 0) {
    return;
  }

  const expeditionConfig = (config.ruins && config.ruins.expedition) || {};
  const kitResource = expeditionConfig.kitResource || "expedition_kit";
  const recipes = buildArmoryRecipeCatalog(config, armoryConfig, kitResource);
  if (recipes.length === 0) {
    return;
  }

  const reservedByOutput = {};
  for (const job of state.jobs) {
    if (job.type !== "armory") {
      continue;
    }
    const outputs = job.outputs || {};
    for (const [resource, amount] of Object.entries(outputs)) {
      reservedByOutput[resource] = Number(reservedByOutput[resource] || 0) + Number(amount || 0);
    }
  }

  const workersByArmory = {};
  for (const job of state.jobs) {
    if (job.type !== "armory" || !job.structureId) {
      continue;
    }
    workersByArmory[job.structureId] =
      Number(workersByArmory[job.structureId] || 0) + 1;
  }

  for (const armory of armories) {
    const active = Number(workersByArmory[armory.id] || 0);
    let openSlots = workersPer - active;
    const armoryLevel = getArmoryLevel(armory, armoryConfig);
    const allowedMinerals = getArmoryAllowedMinerals(armoryConfig, armoryLevel);
    while (openSlots > 0 && idleDwarves.length > 0) {
      const recipe = recipes.find((entry) => isArmoryRecipeCraftable(
        state,
        entry,
        armoryLevel,
        allowedMinerals,
        reservedByOutput,
      ));
      if (!recipe) {
        return;
      }
      const preferred = roleConfig.enabled
        ? takeIdleDwarf(idleDwarves, "gatherer")
        : null;
      const dwarf = preferred || takeIdleDwarf(idleDwarves);
      if (!dwarf) {
        return;
      }
      const job = createArmoryJob(state, armory, recipe);
      if (!job) {
        return;
      }
      reservedByOutput[recipe.outputId] = Number(reservedByOutput[recipe.outputId] || 0)
        + Number(recipe.outputAmount || 0);
      job.dwarfId = dwarf.id;
      dwarf.job = job;
      state.jobs.push(job);
      openSlots -= 1;
    }
    if (idleDwarves.length === 0) {
      return;
    }
  }
}

// Assign mining jobs to keep miners stationed at mines.
function assignMineJobs(state, config, idleDwarves, roleConfig, emergency, options = {}) {
  const mineConfig = (config.structures && config.structures.mine) || {};
  if (mineConfig.pauseOnEmergency !== false && emergency) {
    return;
  }
  const minersPerMine = Math.max(
    0,
    Number(mineConfig.minersPerMine ?? mineConfig.capacity ?? 0),
  );
  if (minersPerMine <= 0) {
    return;
  }
  // Q2: rare-mineral shifts staff only the mines deep enough for rare drops (`options.minLevel`).
  const minLevel = Number(options.minLevel || 0);
  const mines = (state.structures || []).filter(
    (structure) => structure.type === "mine" && Number(structure.level || 1) >= minLevel,
  );
  if (mines.length === 0) {
    return;
  }

  const minersByMine = {};
  for (const job of state.jobs) {
    if (job.type !== "mine" || !job.structureId) {
      continue;
    }
    minersByMine[job.structureId] =
      Number(minersByMine[job.structureId] || 0) + 1;
  }

  for (const mine of mines) {
    const active = Number(minersByMine[mine.id] || 0);
    let openSlots = minersPerMine - active;
    while (openSlots > 0 && idleDwarves.length > 0) {
      const preferred = roleConfig.enabled
        ? takeIdleDwarf(idleDwarves, "gatherer")
        : null;
      const dwarf = preferred || takeIdleDwarf(idleDwarves);
      if (!dwarf) {
        return;
      }
      const job = {
        id: `job_${state.jobCounter++}`,
        type: "mine",
        structureId: mine.id,
        target: { x: mine.x, y: mine.y },
        workRemaining: 1,
        dwarfId: dwarf.id,
      };
      dwarf.job = job;
      state.jobs.push(job);
      openSlots -= 1;
    }
    if (idleDwarves.length === 0) {
      return;
    }
  }
}

// Assign sawmill jobs to keep workers stationed at sawmills.
function assignSawmillJobs(state, config, idleDwarves, roleConfig, emergency) {
  const sawmillConfig = (config.structures && config.structures.sawmill) || {};
  if (sawmillConfig.pauseOnEmergency !== false && emergency) {
    return;
  }
  const workersPer = Math.max(
    0,
    Number(sawmillConfig.workersPerSawmill ?? sawmillConfig.capacity ?? 0),
  );
  if (workersPer <= 0) {
    return;
  }
  const sawmills = (state.structures || []).filter(
    (structure) => structure.type === "sawmill",
  );
  if (sawmills.length === 0) {
    return;
  }

  const workersBySawmill = {};
  for (const job of state.jobs) {
    if (job.type !== "sawmill" || !job.structureId) {
      continue;
    }
    workersBySawmill[job.structureId] =
      Number(workersBySawmill[job.structureId] || 0) + 1;
  }

  for (const sawmill of sawmills) {
    const active = Number(workersBySawmill[sawmill.id] || 0);
    let openSlots = workersPer - active;
    while (openSlots > 0 && idleDwarves.length > 0) {
      const preferred = roleConfig.enabled
        ? takeIdleDwarf(idleDwarves, "gatherer")
        : null;
      const dwarf = preferred || takeIdleDwarf(idleDwarves);
      if (!dwarf) {
        return;
      }
      const job = {
        id: `job_${state.jobCounter++}`,
        type: "sawmill",
        structureId: sawmill.id,
        target: { x: sawmill.x, y: sawmill.y },
        workRemaining: 1,
        dwarfId: dwarf.id,
      };
      dwarf.job = job;
      state.jobs.push(job);
      openSlots -= 1;
    }
    if (idleDwarves.length === 0) {
      return;
    }
  }
}

// Assign a tools upgrade job at the workshop.
function assignToolUpgradeJob(
  state,
  config,
  idleDwarves,
  roleConfig,
  emergency,
) {
  const toolsConfig = config.tools || {};
  const workshopConfig =
    (config.structures && config.structures.workshop) || {};
  if (emergency && workshopConfig.pauseOnEmergency !== false) {
    return;
  }
  if (!state.tools) {
    return;
  }
  const maxLevel = Math.max(
    1,
    Number(toolsConfig.maxLevel || state.tools.maxLevel || 1),
  );
  const current = Math.max(1, Number(state.tools.level || 1));
  if (current >= maxLevel) {
    return;
  }
  if (state.jobs.some((job) => job.type === "upgrade_tools")) {
    return;
  }

  const workshops = (state.structures || []).filter(
    (structure) => structure.type === "workshop",
  );
  if (workshops.length === 0) {
    return;
  }
  const workshop = workshops[0];

  const baseCost = toolsConfig.upgradeBaseCost || {};
  const scale = Math.max(1, Number(toolsConfig.upgradeCostScale || 1));
  const factor = Math.pow(scale, Math.max(0, current - 1));
  const cost = {};
  for (const [resource, amount] of Object.entries(baseCost)) {
    const scaled = Math.max(0, Number(amount || 0) * factor);
    if (scaled > 0) {
      cost[resource] = Math.ceil(scaled);
    }
  }
  if (Object.keys(cost).length > 0 && !hasInputs(state.stockpile, cost)) {
    return;
  }

  const preferred = roleConfig.enabled
    ? takeIdleDwarf(idleDwarves, "builder")
    : null;
  const dwarf = preferred || takeIdleDwarf(idleDwarves);
  if (!dwarf) {
    return;
  }

  if (Object.keys(cost).length > 0) {
    consumeInputs(state.stockpile, cost);
  }

  const buildTicks = Math.max(1, Number(toolsConfig.upgradeTicks || 45));
  const job = {
    id: `job_${state.jobCounter++}`,
    type: "upgrade_tools",
    workshopId: workshop.id,
    target: { x: workshop.x, y: workshop.y },
    workRemaining: buildTicks,
    dwarfId: dwarf.id,
    nextLevel: current + 1,
    cost: cloneCost(cost),
  };

  applyClanBuildTicks(job, dwarf, config, state);
  dwarf.job = job;
  state.jobs.push(job);
}

// Resolve a structure level config entry for upgrades.
function getStructureLevelConfig(structConfig, level) {
  if (!structConfig || !structConfig.levels) {
    return null;
  }
  const levels = structConfig.levels;
  return levels[level] || levels[String(level)] || null;
}

// Compute upgrade costs for a structure level.
function getStructureUpgradeCost(structConfig, levelConfig, currentLevel) {
  if (levelConfig && levelConfig.upgradeCost) {
    return levelConfig.upgradeCost;
  }
  const baseCost = structConfig.upgradeBaseCost || {};
  const scale = Math.max(1, Number(structConfig.upgradeCostScale || 1));
  const factor = Math.pow(scale, Math.max(0, currentLevel - 1));
  const cost = {};
  for (const [resource, amount] of Object.entries(baseCost)) {
    const scaled = Math.max(0, Number(amount || 0) * factor);
    if (scaled > 0) {
      cost[resource] = Math.ceil(scaled);
    }
  }
  return cost;
}

// Compute upgrade ticks for a structure level.
function getStructureUpgradeTicks(structConfig, levelConfig) {
  if (levelConfig && levelConfig.upgradeTicks !== undefined) {
    return levelConfig.upgradeTicks;
  }
  return structConfig.upgradeTicks;
}

// Assign upgrade jobs for mines, sawmills, breweries, armories, and mithril forges.
function assignStructureUpgradeJob(
  state,
  config,
  idleDwarves,
  roleConfig,
  emergency,
  options = {},
) {
  if (roleConfig.enabled && emergency) {
    return;
  }
  // One upgrade in the whole colony at a time.
  if (state.jobs.some((job) => job.type === "upgrade_structure")) {
    return;
  }
  const candidates = (state.structures || []).filter(
    (structure) => structure.type === "mine"
      || structure.type === "sawmill"
      || structure.type === "brewery"
      || structure.type === "armory"
      || structure.type === "mithril_forge",
  );
  if (candidates.length === 0) {
    return;
  }
  // Q3: with `options.priority` (types, most urgent first) the listed types come first, then every candidate by
  // lowest level (highest for `options.climb` types). Without it the first affordable structure in placement order wins, which let sawmills, breweries and
  // mines take the single upgrade slot up to level 13 while the armory stayed at level 1.
  if (Array.isArray(options.priority)) {
    const rank = (structure) => {
      const index = options.priority.indexOf(structure.type);
      return index >= 0 ? index : options.priority.length;
    };
    // Types in `options.climb` raise their highest structure first (a mine climbs to its rare-drop levels).
    const climb = new Set(Array.isArray(options.climb) ? options.climb : []);
    const level = (structure) => Math.max(1, Number(structure.level || 1)) * (climb.has(structure.type) ? -1 : 1);
    candidates.sort((a, b) => (rank(a) - rank(b)) || (level(a) - level(b)) || String(a.id).localeCompare(String(b.id)));
  }

  for (const structure of candidates) {
    const structConfig = config.structures && config.structures[structure.type];
    if (!structConfig) {
      continue;
    }
    const maxLevel = Math.max(1, Number(structConfig.levelMax || 1));
    const current = Math.max(1, Number(structure.level || 1));
    if (current >= maxLevel) {
      continue;
    }

    const nextLevel = current + 1;
    const levelConfig = getStructureLevelConfig(structConfig, nextLevel);
    const cost = getStructureUpgradeCost(structConfig, levelConfig, current);
    if (Object.keys(cost).length > 0 && !hasInputs(state.stockpile, cost)) {
      continue;
    }

    const preferred = roleConfig.enabled
      ? takeIdleDwarf(idleDwarves, "builder")
      : null;
    const dwarf = preferred || takeIdleDwarf(idleDwarves);
    if (!dwarf) {
      return;
    }

    if (Object.keys(cost).length > 0) {
      consumeInputs(state.stockpile, cost);
    }

    const rawTicks = getStructureUpgradeTicks(structConfig, levelConfig);
    const buildTicks = Math.max(1, Number(rawTicks || 40));
    const job = {
      id: `job_${state.jobCounter++}`,
      type: "upgrade_structure",
      structureId: structure.id,
      structureType: structure.type,
      target: { x: structure.x, y: structure.y },
      workRemaining: buildTicks,
      dwarfId: dwarf.id,
      nextLevel,
      cost: cloneCost(cost),
    };

    applyClanBuildTicks(job, dwarf, config, state);
    dwarf.job = job;
    state.jobs.push(job);
    return job;
  }
  return null;
}

// Resolve action weights from AI or defaults.
function getActionWeights(action, config) {
  const aiConfig = config.ai || {};
  const minWeight = Number(aiConfig.minWeight ?? 0);
  const maxWeight = Number(aiConfig.maxWeight ?? 2);
  const defaults = aiConfig.defaultWeights || {};
  const rawWeights = getRawActionWeights(action) || defaults;
  const weights = {};

  for (const [resource, value] of Object.entries(rawWeights)) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      continue;
    }
    weights[resource] = clamp(numeric, minWeight, maxWeight);
  }

  return weights;
}

// Resolve raw AI weights from governor envelope, with legacy fallback.
function getRawActionWeights(action) {
  if (!action || typeof action !== "object") {
    return null;
  }

  const jobs = action.jobs;
  if (jobs && typeof jobs === "object" && !Array.isArray(jobs)) {
    if (Object.prototype.hasOwnProperty.call(jobs, "weights")) {
      const jobsWeights = jobs.weights;
      if (jobsWeights && typeof jobsWeights === "object" && !Array.isArray(jobsWeights)) {
        return jobsWeights;
      }
      return {};
    }
  }

  const legacyWeights = action.weights;
  if (legacyWeights && typeof legacyWeights === "object" && !Array.isArray(legacyWeights)) {
    return legacyWeights;
  }
  return null;
}

// Resolve the gather trigger ratio for a resource (multiplies the stockpile target).
function getGatherTriggerRatio(config, resourceId, state = null) {
  if (state) {
    const chosen = getLeverSetting(state, `jobs.gatherTriggerRatio.${resourceId}`, NaN);
    if (Number.isFinite(chosen)) {
      return Math.max(0, chosen);
    }
  }
  const jobsConfig = (config && config.jobs) || {};
  const trigger = jobsConfig.gatherTriggerRatio;
  if (Number.isFinite(trigger)) {
    return Math.max(0, Number(trigger));
  }
  if (!trigger || typeof trigger !== "object") {
    return 1;
  }
  const specific = trigger[resourceId];
  const fallback = trigger.default ?? trigger.all;
  if (Number.isFinite(specific)) {
    return Math.max(0, Number(specific));
  }
  if (Number.isFinite(fallback)) {
    return Math.max(0, Number(fallback));
  }
  return 1;
}

// Compute shortage list sorted by urgency.
function computeShortages(state, targets, weights, config, options = {}) {
  const shortages = [];
  const aiConfig = config && config.ai ? config.ai : {};
  const priorityBoosts = aiConfig.priorityBoosts || {};
  const stockpile = state.stockpile || {};

  // `options.minTargets`: per-resource floors under the gathering target (the inputs of a planned work, E176).
  const minTargets = options.minTargets || null;
  for (const [resource, targetValue] of Object.entries(targets)) {
    const floor = minTargets ? Math.max(0, Number(minTargets[resource] || 0)) : 0;
    const target = Math.max(getStockpileTarget(state, config, resource, targets), floor);
    if (target <= 0) {
      continue;
    }

    // Provisions are food in store for every stock rule (E69); the shortage counted fresh food only (Q1), so the
    // colony foraged to hold a fresh stock that rots faster than small colonies eat, taking labour from water.
    const current = Number(stockpile[resource] || 0) + (resource === 'food' ? Number(stockpile.provisions || 0) : 0);
    const triggerRatio = getGatherTriggerRatio(config, resource, state);
    const effectiveTarget = Math.max(target * triggerRatio, floor);
    const missing = effectiveTarget - current;

    if (missing > 0) {
      const ratio = effectiveTarget > 0 ? missing / effectiveTarget : 0;
      const stockpileRatio = clamp(current / target, 0, 1);
      const weightRaw =
        weights && weights[resource] !== undefined ? weights[resource] : 1;
      // An explicit 0 means "ignore this resource" (only priority boosts can still lift it).
      const numericWeight = Number(weightRaw);
      const baseWeight = Number.isFinite(numericWeight) ? Math.max(0, numericWeight) : 1;
      let weight = baseWeight;
      const boostConfig = options.priorityBoosts !== false && priorityBoosts && priorityBoosts[resource];
      let boostApplied = false;
      let boostSeverity = 0;
      let boostMultiplier = 1;
      if (boostConfig && typeof boostConfig === "object") {
        const threshold = clamp(Number(boostConfig.threshold ?? 0), 0, 1);
        const multiplier = Math.max(0, Number(boostConfig.multiplier ?? 0));
        const minWeight = Math.max(0, Number(boostConfig.minWeight ?? 0));
        const exponent = Math.max(0.1, Number(boostConfig.exponent ?? 1));
        if (
          threshold > 0 &&
          stockpileRatio < threshold &&
          (multiplier > 0 || minWeight > 0)
        ) {
          boostSeverity = clamp(
            (threshold - stockpileRatio) / threshold,
            0,
            1,
          );
          boostMultiplier = 1 + Math.pow(boostSeverity, exponent) * multiplier;
          weight = Math.max(weight, minWeight) * boostMultiplier;
          boostApplied = true;
        }
      }
      const score = ratio * weight;
      shortages.push({
        resource,
        current,
        target,
        triggerRatio,
        effectiveTarget,
        missing,
        ratio,
        stockpileRatio,
        baseWeight,
        weight,
        boostApplied,
        boostSeverity,
        boostMultiplier,
        score,
      });
    }
  }

  shortages.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.ratio !== a.ratio) {
      return b.ratio - a.ratio;
    }
    return b.missing - a.missing;
  });

  return shortages;
}

// Determine workshop capacity for crafting jobs.
function getWorkshopCapacity(config, workshops) {
  if (!Array.isArray(workshops) || workshops.length === 0) {
    return 0;
  }

  const workshopConfig = config.structures && config.structures.workshop;
  const fallbackCapacity =
    workshops[0] && workshops[0].capacity !== undefined
      ? workshops[0].capacity
      : 1;
  const capacity =
    workshopConfig && workshopConfig.capacity !== undefined
      ? workshopConfig.capacity
      : fallbackCapacity;

  return Math.max(1, Number(capacity || 1));
}

// Track current workshop usage from active jobs.
function getWorkshopUsage(jobs) {
  const usage = {};
  for (const job of jobs) {
    if (job.type === "craft" && job.workshopId) {
      usage[job.workshopId] = Number(usage[job.workshopId] || 0) + 1;
    }
  }
  return usage;
}

// Select the nearest available workshop for a dwarf.
function selectWorkshop(workshops, workshopUsage, workshopCapacity, dwarf) {
  if (!Array.isArray(workshops) || workshops.length === 0) {
    return null;
  }
  const available = workshops.filter((workshop) => {
    const usage = Number(workshopUsage[workshop.id] || 0);
    return usage < workshopCapacity;
  });
  if (available.length === 0) {
    return null;
  }
  let best = available[0];
  let bestDistance = distance(dwarf, best);
  for (const workshop of available) {
    const dist = distance(dwarf, workshop);
    if (dist < bestDistance) {
      bestDistance = dist;
      best = workshop;
    }
  }
  return best;
}

// Compute Manhattan distance between two positions.
function distance(a, b) {
  return (
    Math.abs(Number(a.x || 0) - Number(b.x || 0)) +
    Math.abs(Number(a.y || 0) - Number(b.y || 0))
  );
}

// Create a gather or craft job for a resource shortage.
function createJobForShortage(
  resourceId,
  state,
  config,
  dwarf,
  nodeResources,
  workshops,
  workshopUsage,
  workshopCapacity,
  allowCraft = true,
) {
  if (nodeResources.has(resourceId)) {
    return createGatherJob(resourceId, state, config, dwarf);
  }

  if (!allowCraft) {
    return null;
  }

  const recipe = getRecipe(config, resourceId);
  if (!recipe) {
    return null;
  }

  return createCraftJob(
    resourceId,
    recipe,
    state,
    dwarf,
    workshops,
    workshopUsage,
    workshopCapacity,
  );
}

// Create an armory job to craft kits or tiered equipment.
function createArmoryJob(state, armory, recipe) {
  if (!armory) {
    return null;
  }
  if (!recipe || typeof recipe !== "object") {
    return null;
  }
  const cost = recipe.cost || {};
  if (Object.keys(cost).length > 0 && !hasInputs(state.stockpile, cost)) {
    return null;
  }
  if (Object.keys(cost).length > 0) {
    consumeInputs(state.stockpile, cost);
  }
  const output = Math.max(0, Number(recipe.outputAmount || 0));
  const workTicks = Math.max(1, Math.floor(Number(recipe.workTicks || 20)));
  if (output <= 0) {
    return null;
  }
  return {
    id: `job_${state.jobCounter++}`,
    type: "armory",
    structureId: armory.id,
    target: { x: armory.x, y: armory.y },
    workRemaining: workTicks,
    outputs: { [recipe.outputId]: output },
    armoryRecipeId: recipe.id,
    armoryRecipeType: recipe.type,
    armoryRecipeTier: recipe.tier,
    dwarfId: null,
  };
}

// Create a craft job for a recipe and reserve inputs.
function createCraftJob(
  resourceId,
  recipe,
  state,
  dwarf,
  workshops,
  workshopUsage,
  workshopCapacity,
) {
  if (!dwarf) {
    return null;
  }

  if (
    !Array.isArray(workshops) ||
    workshops.length === 0 ||
    workshopCapacity <= 0
  ) {
    return null;
  }

  const inputs = recipe.inputs || {};
  if (!hasInputs(state.stockpile, inputs)) {
    return null;
  }

  const workshop = selectWorkshop(
    workshops,
    workshopUsage,
    workshopCapacity,
    dwarf,
  );
  if (!workshop) {
    return null;
  }

  consumeInputs(state.stockpile, inputs);
  const outputs = recipe.outputs || { [resourceId]: 1 };
  const workTicks = getRecipeTicks(recipe, state);

  return {
    id: `job_${state.jobCounter++}`,
    type: "craft",
    resource: resourceId,
    outputs,
    workshopId: workshop.id,
    target: { x: workshop.x, y: workshop.y },
    workRemaining: workTicks,
    dwarfId: null,
  };
}

// Fetch a crafting recipe from config.
function getRecipe(config, resourceId) {
  const recipes = config.recipes || {};
  const recipe = recipes[resourceId];
  return recipe || null;
}

// Compute recipe work ticks with seasonal modifiers.
function getRecipeTicks(recipe, state) {
  const ticks = recipe.ticks !== undefined ? recipe.ticks : recipe.time;
  const base = Math.max(1, Number(ticks || 6));
  const multiplier = getSeasonModifier(state, "craftTicks", 1);
  return Math.max(1, Math.round(base * multiplier));
}

module.exports = {
  assignJobs,
  createBuildQueueState,
  reserveBuildQueue,
  applyClanBuildTicks,
  getRawActionWeights,
  assignProportionalShortageJobs,
  assignSawmillJobs,
  assignMineJobs,
  assignBreweryJobs,
  assignToolUpgradeJob,
  assignStructureUpgradeJob,
  assignArmoryJobs,
  canWork,
  workforceState,
  takeIdleDwarf,
  getActionWeights,
  computeShortages,
  getWorkshopCapacity,
  getWorkshopUsage,
  selectWorkshop,
  distance,
  createJobForShortage,
  createCraftJob,
  getRecipe,
  getRecipeTicks,
};
