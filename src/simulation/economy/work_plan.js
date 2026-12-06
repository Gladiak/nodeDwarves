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
// - Help (W2, `helpProviders`): provider tasks the providers left open go to the spare hands of every caste.
// - Gathering: providers food and water; builders, delvers and (in peacetime) guards wood and stone, then
//   spare builders and guards food and water.
// Old wells, managed structures and the stock-triggered paths are not used. RNG-free.

const { assignV2Tasks } = require('./v2_tasks');
const { castesEnabled, levyActive, taskEligibility, taskIsProviderWork } = require('../people/castes');
const { getHousingNeed } = require('../people/population');
const { getStockpileRatio } = require('./resources');
const { addTerrainResourcesToSet } = require('../land/terrain');
const {
  createHouseBuildJob, createHouseUpgradeJob, createSawmillBuildJob, createMineBuildJob, createBreweryBuildJob,
  createWorkshopBuildJob, createMithrilForgeBuildJob, createArmoryBuildJob, createAlchemyLabBuildJob,
  createManagedWatchtowerBuildJob, pickVillageCenterForStructure,
} = require('./structures');
const { createTempleBuildJob } = require('../culture/temple');

const reserve = require('./beer_reserve');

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
    // W2: outside the levy, spare hands of every caste take the provider tasks the providers left open.
    helpProviders: raw.helpProviders === true,
    parallelUpgrades: raw.parallelUpgrades === true,
    // X3 idle study: spare builders forge the armory's gear and mine the rare minerals of the advance before they
    // start upgrades (with parallel upgrades the later steps found no builder left).
    advanceFirst: raw.advanceFirst === true,
    // Q2: spare builders work mines that are deep enough for rare drops while the advance still needs them.
    rareMinerals: !(raw.rareMinerals && raw.rareMinerals.enabled === false),
    upgradeOrder: String(raw.upgradeOrder || 'listed'),
    advanceStructures: Array.isArray(raw.advanceStructures) ? raw.advanceStructures.map(String) : ['armory', 'mithril_forge'],
    climbStructures: Array.isArray(raw.climbStructures) ? raw.climbStructures.map(String) : [],
    // v2 construction builders still take under the levy (wells, latrines: the works that end it, E82).
    levyWorks: new Set(Array.isArray(raw.levyWorks) ? raw.levyWorks.map(String) : ['water', 'sanitation']),
  };
}

// Q2: the lowest mine level with a rare drop (mithril, adamantio, ...): below it a mine yields only stone and iron.
function rareDropMinLevel(config) {
  const drops = (config.structures && config.structures.mine && config.structures.mine.rareDrops) || {};
  const levels = Object.values(drops).map((drop) => num(drop && drop.minLevel, Infinity)).filter(Number.isFinite);
  return levels.length ? Math.min(...levels) : Infinity;
}

// Q2: rare minerals are the only way to the gear the deeper champions ask for (each depth wants the tier the next
// one's minerals forge), so mines are worked for them until the ruins are cleared and every artifact found.
function advanceNeedsRareMinerals(state, config) {
  const ruinsConfig = config.ruins || {};
  if (ruinsConfig.enabled === false) return false;
  const rooms = Array.isArray(ruinsConfig.rooms) ? ruinsConfig.rooms.length : 0;
  const pool = Object.keys((ruinsConfig.artifacts && ruinsConfig.artifacts.pool) || {});
  const ruins = state.ruins || {};
  const found = ruins.artifactsFound || {};
  return num(ruins.roomsCleared) < rooms || pool.some((id) => !found[id]);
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
// Upgrade-first houses (`structures.house.upgradeFirstAt`, off at 0): once the village that would get the next
// house already has that many (standing or under construction) within `villages.structureRadius`, the builders raise one of its houses (lowest
// level first) instead of covering more ground. Returns null (switch off or the village is still small: build as
// before), { job } or { blocked: true } when an upgrade is due but the stores cannot pay it yet (wait, do not
// build a cheaper new house). A new house is built only when no house is left to raise.
function upgradeFirstHouseJob(state, config, runtime, buildQueue) {
  const houseConfig = (config.structures && config.structures.house) || {};
  const threshold = Math.max(0, Math.floor(num(houseConfig.upgradeFirstAt, 0)));
  if (threshold <= 0) return null;
  const center = pickVillageCenterForStructure(state, config, runtime, 'house');
  if (!center) return null;
  const radius = Math.max(0, Math.floor(num(config.villages && config.villages.structureRadius, 12)));
  // Houses standing or under construction there (a new village must not get dozens of sites in one tick).
  const near = (x, y) => Math.abs(x - center.x) + Math.abs(y - center.y) <= radius;
  let local = 0;
  for (const s of state.structures || []) {
    if (s.type === 'house' && near(s.x, s.y)) local += 1;
  }
  for (const job of state.jobs || []) {
    if (job.type === 'build' && job.structureType === 'house' && job.target && near(job.target.x, job.target.y)) local += 1;
  }
  if (local < threshold) return null;
  const options = { near: center, radius, outcome: null };
  const job = createHouseUpgradeJob(state, config, runtime, false, buildQueue.reservedStructures, options);
  if (job) return { job };
  return options.outcome === 'blocked' ? { blocked: true } : null;
}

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
  // Q1: the food levy calls every caste to provider work at once, so it ends mine, logging and brewery
  // shifts too instead of waiting up to `shiftTicks` for them to run out.
  const levy = levyActive(state, config);
  for (const dwarf of state.dwarves) {
    const job = dwarf.job;
    if (!job || !SHIFT_TYPES.has(job.type)) continue;
    if (levy) { releaseJob(state, dwarf); continue; }
    if (!Number.isFinite(job.shiftEnd)) { job.shiftEnd = tick + settings.shiftTicks; continue; }
    let over = tick >= job.shiftEnd;
    // A brewery shift ends when the grain is gone or water runs low in store (E71); with the beer reserve (P1c)
    // also out of the brewing seasons, under the levy, or once the reserve and its comfort share are full.
    if (!over && job.type === 'brewery') {
      over = reserve.beerReserveEnabled(config)
        ? grain <= 0 || !reserve.reserveWantsBrewing(state, config)
        : grain <= 0 || storeMonths(state, 'water') < settings.safeMonths;
    }
    if (!over && job.type === 'sawmill' && config.ecology && config.ecology.enabled === true) {
      ecology = ecology || require('../land/ecology');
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
    // Jobs carry their provider as `task` (Q1: reading `provider` reserved every task target, not only sites).
    if (job.type === 'task' && job.target && !taskIsProviderWork({ provider: job.task, data: job.data })) buildQueue.reservedPositions.add(`${job.target.x},${job.target.y}`);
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

  // 1. Provider tasks: sowing, harvests, herds, hunts, preserving; providers first, then the levy helpers (Q1: the
  // nearest dwarf took a task even when it was a half-pace helper and a full-pace provider was left to gather).
  assignV2Tasks(state, config, runtime, idleOf().filter((dwarf) => dwarf.caste === 'providers'), eligible, (task) => taskIsProviderWork(task));
  if (levy) assignV2Tasks(state, config, runtime, idleOf(), eligible, (task) => taskIsProviderWork(task));

  // 2. Builders: houses first (only the first one under the levy), then v2 construction.
  let builders = idleOf().filter(caste('builders'));
  const houses = (state.structures || []).filter((s) => s.type === 'house').length;
  const queuedHouses = state.jobs.filter((job) => job.type === 'build' && job.structureType === 'house').length;
  if (!levy || (houses === 0 && queuedHouses === 0)) {
    const need = getHousingNeed(state, config);
    let wanted = levy ? 1 : Infinity;
    while (need.needed && wanted > 0 && builders.length && queueOpen()) {
      const first = levy ? null : upgradeFirstHouseJob(state, config, runtime, buildQueue);
      if (first && first.blocked) break;
      const job = (first && first.job) || createHouseBuildJob(state, config, runtime, reserved)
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
    // Beer as the drink reserve (P1c): brewing is core work in the brewing seasons while the reserve is short.
    if (builders.length && reserve.beerReserveEnabled(config)) builders = brewForReserve(state, config, runtime, settings, builders, commitBuild, queueOpen, reserved);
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

  // 4. Surplus: brewing on harvest grain (unless the beer reserve makes it core work), then comforts and upgrades.
  if (safe && builders.length) {
    const grain = reserve.beerReserveEnabled(config) ? 0 : num(state.agriculture && state.agriculture.grain);
    // Beer takes water: brew only while the land's water capacity is well above the colony's need (E71).
    const needWater = num(state.production && state.production.needPerTick && state.production.needPerTick.water);
    const waterSpare = !(needWater > 0) || require('../people/demography').potentialWaterPerTick(state, config) >= needWater * settings.minWaterCapacity;
    // Q1: no brewery or brewers while brewing is paused (low food or a full beer store): dwarf_actions drops such a
    // job the same tick, so the builder was re-hired every tick and never reached the later steps.
    const paused = require('./resources').shouldPauseBrewing(state, config);
    if (grain >= settings.minGrain && waterSpare && !paused) {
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
      const advanceWork = () => {
        if (builders.length) J.assignArmoryJobs(state, config, builders, noRoles, false);
        builders = builders.filter((dwarf) => !dwarf.job);
        if (builders.length && settings.rareMinerals && advanceNeedsRareMinerals(state, config)) {
          J.assignMineJobs(state, config, builders, noRoles, false, { minLevel: rareDropMinLevel(config) });
        }
        builders = builders.filter((dwarf) => !dwarf.job);
      };
      if (settings.advanceFirst) advanceWork();
      if (builders.length) J.assignToolUpgradeJob(state, config, builders, noRoles, false);
      builders = builders.filter((dwarf) => !dwarf.job);
      // Q3 `upgradeOrder` "advance": while the ruins or artifacts are unfinished, `advanceStructures` first (one mine
      // of `climbStructures` climbing to the rare-drop levels), then the lowest-level structure; otherwise and with
      // "listed" the placement order.
      const upgradeOptions = settings.upgradeOrder === 'advance' && advanceNeedsRareMinerals(state, config)
        ? { priority: settings.advanceStructures, climb: settings.climbStructures }
        : {};
      // X2 (S5) `parallelUpgrades`: spare builders keep starting upgrades while materials last.
      if (settings.parallelUpgrades) {
        // X3 (`advanceFirst`): each further upgrade only while wood and stone stay at `materialRatio` of target, so the
        // upgrades never take what houses, fields and wells will need.
        const more = () => !settings.advanceFirst || materialsSpare(state, config, settings);
        while (builders.length && more() && J.assignStructureUpgradeJob(state, config, builders, noRoles, false, { ...upgradeOptions, parallel: true })) {
          builders = builders.filter((dwarf) => !dwarf.job);
        }
      } else if (builders.length) J.assignStructureUpgradeJob(state, config, builders, noRoles, false, upgradeOptions);
      builders = builders.filter((dwarf) => !dwarf.job);
      if (!settings.advanceFirst) advanceWork();
    }
  }
  // W2: harvests, sowing and the other provider tasks are everyone's work once the providers are all busy (outside
  // the levy, which already calls every caste): builders after their own work, delvers above ground, guards in
  // peacetime, each at the helper pace (`castes.levy.efficiency`).
  if (!levy && settings.helpProviders) {
    const peaceful = !(state.raid && state.raid.active);
    const helpers = idleOf().filter((dwarf) => dwarf.caste && dwarf.caste !== 'providers' && (dwarf.caste !== 'guards' || peaceful));
    if (helpers.length) assignV2Tasks(state, config, runtime, helpers, () => true, (task) => taskIsProviderWork(task));
  }
  stampShifts(state, settings);

  // 5. Gathering: food and water for providers (and levy helpers), wood and stone for the rest.
  const idle = idleOf();
  if (!idle.length) return;
  const resourceConfig = config.resources || {};
  const targets = resourceConfig.targets || resourceConfig.stockpile || {};
  const policyWeights = J.getRawActionWeights(action) !== null;
  const shortages = J.computeShortages(state, targets, J.getActionWeights(action, config), config,
    { priorityBoosts: !policyWeights, minTargets: plannedWellInputs(state, config) });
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
  // Delvers above ground help too (Q1: they stood idle through food and water shortages).
  const helps = (dwarf) => dwarf.caste === 'builders' || dwarf.caste === 'delvers' || (dwarf.caste === 'guards' && peace);
  J.assignProportionalShortageJobs(state, food, idle.filter((dwarf) => dwarf.caste === 'providers'), createJob, commitJob);
  if (levy) J.assignProportionalShortageJobs(state, food, idle.filter((dwarf) => !dwarf.job && helps(dwarf)), createJob, commitJob);
  const gatherers = idle.filter((dwarf) => !dwarf.job && (dwarf.caste === 'builders' || dwarf.caste === 'delvers'
    || (dwarf.caste === 'guards' && peace && settings.guardsGather)));
  J.assignProportionalShortageJobs(state, materials, gatherers, createJob, commitJob);
  // Nobody stands idle while food or water is short: spare builders and guards forage and fetch water.
  if (!levy) J.assignProportionalShortageJobs(state, food, idle.filter((dwarf) => !dwarf.job && helps(dwarf)), createJob, commitJob);
}

// E176 (`waterWorks.gatherCost`): while a planned well waits for its materials, each of them is gathered up to
// the well's cost even where the colony's stock target is lower (a small colony's wood and stone targets lie
// below a well's cost, so the well never came). Null when off, when no well waits or when its inputs are in store.
function plannedWellInputs(state, config) {
  const { getWaterWorksSettings } = require('./water_works');
  const settings = getWaterWorksSettings(config);
  if (!settings.enabled || !settings.gatherCost || !state.waterWorks || !state.waterWorks.planned || state.waterWorks.paid) return null;
  const cost = settings.buildCost;
  const short = Object.keys(cost).some((resource) => num(state.stockpile[resource]) < num(cost[resource]));
  return short ? cost : null;
}

// Beer reserve brewing (P1c): brewers up to the builder share, and a new brewery only while the beer is below
// half the reserve and the brewers wanted no longer fit the breweries standing (none built to stand idle); only
// when the reserve wants brewing (season, water in store, not full), grain is in store and brewing is not paused.
function brewForReserve(state, config, runtime, settings, builders, commitBuild, queueOpen, reserved) {
  const J = require('./jobs');
  const { shouldPauseBrewing } = require('./resources');
  const grain = num(state.agriculture && state.agriculture.grain);
  if (grain < settings.minGrain || !reserve.reserveWantsBrewing(state, config) || shouldPauseBrewing(state, config)) return builders;
  const breweryConfig = (config.structures && config.structures.brewery) || {};
  const workersPer = Math.max(1, num(breweryConfig.workersPerBrewery, num(breweryConfig.capacity, 1)));
  const breweries = (state.structures || []).filter((s) => s.type === 'brewery').length;
  const brewQueued = state.jobs.some((job) => job.type === 'build' && job.structureType === 'brewery');
  const casteBuilders = num(state.castes && state.castes.counts && state.castes.counts.builders);
  const wanted = Math.ceil(casteBuilders * settings.brewerShare);
  const short = num(state.stockpile.beer) < 0.5 * reserve.beerReserveTarget(state, config);
  if (!brewQueued && queueOpen() && (breweries === 0 || (short && wanted > breweries * workersPer))) {
    const job = createBreweryBuildJob(state, config, runtime, reserved);
    if (job) commitBuild(job, builders);
  }
  const brewing = state.jobs.filter((job) => job.type === 'brewery').length;
  const room = Math.max(0, wanted - brewing);
  if (room > 0 && breweries > 0) J.assignBreweryJobs(state, config, runtime, builders.slice(0, room), null);
  return builders.filter((dwarf) => !dwarf.job);
}

module.exports = { getWorkPlanSettings, workPlanEnabled, planWork, colonySafe, updateShifts, rareDropMinLevel, advanceNeedsRareMinerals,
  plannedWellInputs };
