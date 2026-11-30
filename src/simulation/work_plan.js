'use strict';

// Work plan of game v2 (STRATEGY.md G1, E69). With `workPlan.enabled` (needs castes), this replaces the old
// job assignment (roles, emergency gather, stock-ratio build gates, the building governor, endless
// stations): the caste decides the line of work and one signal decides how safe the colony is.
// - Hunger: the caste levy (ledger sufficiency or months of food, provisions included, and water). Under
//   the levy builders and guards help providers; builders only raise the very first house and the planned
//   wells and latrines (`levyWorks`).
// - Order: provider tasks (providers, levy helpers); builders raise houses for the people to come, then
//   v2 construction (farms, lodges, granaries, latrines, canals, wells, outposts), then logging camps and
//   their shifts; delvers build their first mine and work the mines in shifts.
// - Surplus (food and water sufficient for `safe` and wood/stone above `materialRatio` of target): brewing
//   on harvest grain, more mines, workshop, forge, armory, alchemy, temple, watchtowers, tool and structure
//   upgrades. Nothing here takes wood or stone before houses and v2 construction.
// - Shifts: mine, logging-camp and brewery work lasts `shiftTicks`, then the dwarf is free again; a shift
//   ends at once when its inputs are gone (grain, forest).
// - Gathering: providers food and water; builders, delvers and (in peacetime) guards wood and stone, then
//   spare builders and guards food and water.
// Old wells, managed structures and the stock-triggered paths are not used. RNG-free.

const { assignV2Tasks } = require('./v2_tasks');
const { castesEnabled, levyActive, taskEligibility, taskIsProviderWork } = require('./castes');
const { getHousingNeed } = require('./population');
const { getStockpileRatio } = require('./resources');
const { addTerrainResourcesToSet } = require('./terrain');
const {
  createHouseBuildJob, createHouseUpgradeJob, createSawmillBuildJob, createMineBuildJob, createBreweryBuildJob,
  createWorkshopBuildJob, createMithrilForgeBuildJob, createArmoryBuildJob, createAlchemyLabBuildJob,
  createManagedWatchtowerBuildJob,
} = require('./structures');
const { createTempleBuildJob } = require('./temple');

const SHIFT_TYPES = new Set(['mine', 'sawmill', 'brewery']);
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getWorkPlanSettings(config) {
  const raw = (config && config.workPlan) || {};
  const safe = raw.safe || {};
  const brewing = raw.brewing || {};
  return {
    enabled: raw.enabled === true,
    shiftTicks: Math.max(1, Math.floor(num(raw.shiftTicks, 200))),
    safeSufficiency: Math.max(0, num(safe.sufficiency, 1.05)),
    stationBelowRatio: Math.max(0, num(raw.stationBelowRatio, 1)),
    safeMonths: Math.max(0, num(safe.months, 2)),
    materialRatio: Math.max(0, num(raw.materialRatio, 0.6)),
    minGrain: Math.max(0, num(brewing.minGrain, 30)),
    minWaterCapacity: Math.max(0, num(brewing.minWaterCapacity, 1.2)),
    brewerShare: Math.min(1, Math.max(0, num(brewing.builderShare, 0.2))),
    guardsGather: raw.guardsGather !== false,
    // v2 construction builders still take under the levy (wells, latrines: the works that end it, E82).
    levyWorks: new Set(Array.isArray(raw.levyWorks) ? raw.levyWorks.map(String) : ['water', 'sanitation']),
  };
}

function workPlanEnabled(config) {
  return getWorkPlanSettings(config).enabled && castesEnabled(config);
}

// Months of need the stores cover (food counts provisions).
function storeMonths(state, kind) {
  const ledger = state.production;
  const need = ledger && ledger.needPerTick ? num(ledger.needPerTick[kind]) : 0;
  if (!(need > 0)) return 99;
  const stock = kind === 'food' ? num(state.stockpile.food) + num(state.stockpile.provisions) : num(state.stockpile[kind]);
  return stock / (need * 800 / 12);
}

// Food and water are safe enough to spend work and materials on surplus.
function colonySafe(state, config, settings) {
  const ledger = state.production;
  // Water is fetched on demand (its measured supply follows consumption), so it is judged by months in store (E71).
  const food = ledger && ledger.sufficiency ? num(ledger.sufficiency.food, 0) : 0;
  return food >= settings.safeSufficiency
    && Math.min(storeMonths(state, 'food'), storeMonths(state, 'water')) >= settings.safeMonths;
}

function materialsSpare(state, config, settings) {
  return getStockpileRatio(state, config, 'wood') >= settings.materialRatio
    && getStockpileRatio(state, config, 'stone') >= settings.materialRatio;
}

function releaseJob(state, dwarf) {
  const id = dwarf.job && dwarf.job.id;
  dwarf.job = null;
  if (id) state.jobs = state.jobs.filter((job) => job.id !== id);
}

// End finished shifts and shifts whose inputs are gone; stamp new shifts.
function updateShifts(state, config, settings) {
  const tick = num(state.tick);
  const grain = num(state.agriculture && state.agriculture.grain);
  let ecology = null;
  for (const dwarf of state.dwarves) {
    const job = dwarf.job;
    if (!job || !SHIFT_TYPES.has(job.type)) continue;
    if (!Number.isFinite(job.shiftEnd)) { job.shiftEnd = tick + settings.shiftTicks; continue; }
    let over = tick >= job.shiftEnd;
    // A brewery shift ends when the grain is gone or water runs low in store (E71).
    if (!over && job.type === 'brewery') over = grain <= 0 || storeMonths(state, 'water') < settings.safeMonths;
    if (!over && job.type === 'sawmill' && config.ecology && config.ecology.enabled === true) {
      ecology = ecology || require('./ecology');
      const camp = (state.structures || []).find((s) => s.id === job.structureId);
      const minForest = num(config.ecology.camps && config.ecology.camps.minForest, 3);
      over = !camp || ecology.loggableAround(state, config, camp.x, camp.y) < minForest;
    }
    if (over) releaseJob(state, dwarf);
  }
}

function stampShifts(state, settings) {
  const end = num(state.tick) + settings.shiftTicks;
  for (const job of state.jobs) if (SHIFT_TYPES.has(job.type) && !Number.isFinite(job.shiftEnd)) job.shiftEnd = end;
}

// Plan the work of every idle dwarf for this tick (called by `assignJobs` when the work plan is on).
function planWork(state, config, runtime, action) {
  const J = require('./jobs');
  const settings = getWorkPlanSettings(config);
  updateShifts(state, config, settings);
  const idleOf = () => state.dwarves.filter((dwarf) => !dwarf.job && J.canWork(dwarf, config));
  if (idleOf().length === 0) return;

  const levy = levyActive(state, config);
  const safe = !levy && colonySafe(state, config, settings);
  const spare = safe && materialsSpare(state, config, settings);
  const eligible = taskEligibility(state, config);
  const buildQueue = J.createBuildQueueState(state, config);
  // v2 sites in the making stay free for their own work.
  for (const job of state.jobs) {
    if (job.type === 'task' && job.target && !taskIsProviderWork(job)) buildQueue.reservedPositions.add(`${job.target.x},${job.target.y}`);
  }
  if (state.waterWorks && state.waterWorks.planned) buildQueue.reservedPositions.add(`${state.waterWorks.planned.x},${state.waterWorks.planned.y}`);
  const reserved = buildQueue.reservedPositions;
  const caste = (name) => (dwarf) => !dwarf.job && dwarf.caste === name;
  const commitBuild = (job, pool, queued = true) => {
    const dwarf = pool.shift();
    if (!job || !dwarf) return false;
    job.dwarfId = dwarf.id;
    J.applyClanBuildTicks(job, dwarf, config, state);
    dwarf.job = job;
    state.jobs.push(job);
    if (queued) J.reserveBuildQueue(buildQueue, job);
    return true;
  };
  const queueOpen = () => buildQueue.remaining > 0;

  // 1. Provider tasks: sowing, harvests, herds, hunts, preserving (levy helpers included).
  assignV2Tasks(state, config, runtime, idleOf(), eligible, (task) => taskIsProviderWork(task));

  // 2. Builders: houses first (only the first one under the levy), then v2 construction.
  let builders = idleOf().filter(caste('builders'));
  const houses = (state.structures || []).filter((s) => s.type === 'house').length;
  const queuedHouses = state.jobs.filter((job) => job.type === 'build' && job.structureType === 'house').length;
  if (!levy || (houses === 0 && queuedHouses === 0)) {
    const need = getHousingNeed(state, config);
    let wanted = levy ? 1 : Infinity;
    while (need.needed && wanted > 0 && builders.length && queueOpen()) {
      const job = createHouseBuildJob(state, config, runtime, reserved)
        || (levy ? null : createHouseUpgradeJob(state, config, runtime, false, buildQueue.reservedStructures));
      if (!commitBuild(job, builders)) break;
      wanted -= 1;
    }
  }
  // Under the levy builders still dig a planned well and raise a planned latrine (`levyWorks`, E82): a
  // water shortage or an outbreak must not block the very works that end it.
  if (levy && builders.length && settings.levyWorks.size) {
    assignV2Tasks(state, config, runtime, builders, eligible, (task) => settings.levyWorks.has(task.provider) && !taskIsProviderWork(task));
    builders = builders.filter((dwarf) => !dwarf.job);
  }
  if (!levy && builders.length) {
    assignV2Tasks(state, config, runtime, builders, eligible, (task) => !taskIsProviderWork(task));
    builders = builders.filter((dwarf) => !dwarf.job);
    // Logging camps (the wood of every later build) and their shifts.
    if (builders.length && queueOpen() && !state.jobs.some((job) => job.type === 'build' && job.structureType === 'sawmill')) {
      commitBuild(createSawmillBuildJob(state, config, runtime, reserved), builders);
    }
    // Stations work only while the colony needs their output.
    if (builders.length && getStockpileRatio(state, config, 'wood') < settings.stationBelowRatio) J.assignSawmillJobs(state, config, builders, { enabled: false }, false);
    builders = builders.filter((dwarf) => !dwarf.job);
  }

  // 3. Delvers: their first mine, then mine shifts.
  let delvers = idleOf().filter(caste('delvers'));
  if (!levy && delvers.length) {
    const mines = (state.structures || []).filter((s) => s.type === 'mine').length;
    const mineQueued = state.jobs.some((job) => job.type === 'build' && job.structureType === 'mine');
    if (!mineQueued && (mines === 0 || spare) && queueOpen()) commitBuild(createMineBuildJob(state, config, runtime, reserved), delvers);
    if (delvers.length && getStockpileRatio(state, config, 'stone') < settings.stationBelowRatio) J.assignMineJobs(state, config, delvers, { enabled: false }, false);
    delvers = delvers.filter((dwarf) => !dwarf.job);
  }

  // 4. Surplus: brewing on harvest grain, then the colony's comforts and upgrades.
  if (safe && builders.length) {
    const grain = num(state.agriculture && state.agriculture.grain);
    // Beer takes water: brew only while the land's water capacity is well above the colony's need (E71).
    const needWater = num(state.production && state.production.needPerTick && state.production.needPerTick.water);
    const waterSpare = !(needWater > 0) || require('./demography').potentialWaterPerTick(state, config) >= needWater * settings.minWaterCapacity;
    if (grain >= settings.minGrain && waterSpare) {
      const breweries = (state.structures || []).filter((s) => s.type === 'brewery').length;
      const brewQueued = state.jobs.some((job) => job.type === 'build' && job.structureType === 'brewery');
      if (spare && !brewQueued && queueOpen() && (breweries === 0 || grain >= settings.minGrain * 3 * breweries)) {
        commitBuild(createBreweryBuildJob(state, config, runtime, reserved), builders);
      }
      const casteBuilders = num(state.castes && state.castes.counts && state.castes.counts.builders);
      const brewing = state.jobs.filter((job) => job.type === 'brewery').length;
      const room = Math.max(0, Math.ceil(casteBuilders * settings.brewerShare) - brewing);
      if (room > 0 && breweries > 0) {
        const brewers = builders.slice(0, room);
        J.assignBreweryJobs(state, config, runtime, brewers, null);
        builders = builders.filter((dwarf) => !dwarf.job);
      }
    }
    if (spare) {
      const creators = [createWorkshopBuildJob, createMithrilForgeBuildJob, createArmoryBuildJob, createAlchemyLabBuildJob,
        createTempleBuildJob, createManagedWatchtowerBuildJob];
      for (const create of creators) {
        if (!builders.length || !queueOpen()) break;
        commitBuild(create(state, config, runtime, reserved), builders);
      }
      const noRoles = { enabled: false };
      if (builders.length) J.assignToolUpgradeJob(state, config, builders, noRoles, false);
      builders = builders.filter((dwarf) => !dwarf.job);
      if (builders.length) J.assignStructureUpgradeJob(state, config, builders, noRoles, false);
      builders = builders.filter((dwarf) => !dwarf.job);
      if (builders.length) J.assignArmoryJobs(state, config, builders, noRoles, false);
    }
  }
  stampShifts(state, settings);

  // 5. Gathering: food and water for providers (and levy helpers), wood and stone for the rest.
  const idle = idleOf();
  if (!idle.length) return;
  const resourceConfig = config.resources || {};
  const targets = resourceConfig.targets || resourceConfig.stockpile || {};
  const policyWeights = J.getRawActionWeights(action) !== null;
  const shortages = J.computeShortages(state, targets, J.getActionWeights(action, config), config, { priorityBoosts: !policyWeights });
  state.lastPriorities = shortages;
  if (!shortages.length) return;
  const workshops = (state.structures || []).filter((s) => s.type === 'workshop');
  const workshopCapacity = J.getWorkshopCapacity(config, workshops);
  const workshopUsage = J.getWorkshopUsage(state.jobs);
  const nodeResources = new Set(state.nodes.filter((node) => num(node.remaining) > 0).map((node) => node.id));
  if (resourceConfig.useTerrainTiles === true) addTerrainResourcesToSet(nodeResources, state, resourceConfig);
  const createJob = (resource, dwarf) => J.createJobForShortage(resource, state, config, dwarf, nodeResources, workshops, workshopUsage, workshopCapacity, false);
  const commitJob = (job, dwarf) => { job.dwarfId = dwarf.id; dwarf.job = job; state.jobs.push(job); };
  const essential = new Set(['food', 'water']);
  const food = shortages.filter((s) => essential.has(s.resource));
  const materials = shortages.filter((s) => !essential.has(s.resource));
  const peace = !(state.raid && state.raid.active);
  const helps = (dwarf) => dwarf.caste === 'builders' || (dwarf.caste === 'guards' && peace);
  J.assignProportionalShortageJobs(state, food, idle.filter((dwarf) => dwarf.caste === 'providers'), createJob, commitJob);
  if (levy) J.assignProportionalShortageJobs(state, food, idle.filter((dwarf) => !dwarf.job && helps(dwarf)), createJob, commitJob);
  const gatherers = idle.filter((dwarf) => !dwarf.job && (dwarf.caste === 'builders' || dwarf.caste === 'delvers'
    || (dwarf.caste === 'guards' && peace && settings.guardsGather)));
  J.assignProportionalShortageJobs(state, materials, gatherers, createJob, commitJob);
  // Nobody stands idle while food or water is short: spare builders and guards forage and fetch water.
  if (!levy) J.assignProportionalShortageJobs(state, food, idle.filter((dwarf) => !dwarf.job && helps(dwarf)), createJob, commitJob);
}

module.exports = { getWorkPlanSettings, workPlanEnabled, planWork, colonySafe, updateShifts };
