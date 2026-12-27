'use strict';

// Life stages and the workforce (STRATEGY.md G1 V8): the demography settings, a dwarf's age stage (child,
// apprentice, adult, elder) with its need share and work pace, the stage-weighted need population, who is an adult
// and who can work. Pure reads of config and dwarves with no simulation imports, so the low-level economy
// (v2 tasks, the production ledger, structures, jobs) can use them without importing demography's capacity code.

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// Demography settings (`demography.*`): age-stage shares and paces, and the prosperity ramp of the birth chance.
function getDemographySettings(config) {
  const raw = (config && config.demography) || {};
  const stages = raw.stages || {};
  const prosperity = raw.prosperity || {};
  return {
    apprenticeEnd: Math.max(0, num(stages.apprenticeEnd, 1000)),
    childNeed: Math.max(0, num(stages.childNeed, 0.4)),
    apprenticeNeed: Math.max(0, num(stages.apprenticeNeed, 0.7)),
    apprenticeWork: Math.max(0, num(stages.apprenticeWork, 0.5)),
    elderWork: Math.max(0, num(stages.elderWork, 0.6)),
    floor: Math.min(1, Math.max(0, num(prosperity.floor, 0.05))),
    sLow: num(prosperity.sLow, 0.95),
    sHigh: num(prosperity.sHigh, 1.25),
    reserveWeight: Math.max(0, num(prosperity.reserveWeight, 0.5)),
    realized: prosperity.realized === true,
    // E71: births read a slow (`realizedTicks`) average of the real supply, and the floor fades out once the
    // colony is over its capacity (zero at `floorFadeBelow`).
    realizedTicks: Math.max(1, num(prosperity.realizedTicks, 1)),
    floorFadeBelow: Math.min(1, Math.max(0, num(prosperity.floorFadeBelow, 0))),
    // The births' store term fades in over this band of the real supply below the need instead of jumping in at 1.
    storeFade: Math.min(1, Math.max(0, Number(prosperity.storeFade) || 0)),
    freeLandUse: Math.max(0, num(prosperity.freeLandUse, 0.6)),
    ploughableOnly: prosperity.ploughableOnly === true,
    landRefresh: Math.max(1, Math.floor(num(prosperity.landRefreshTicks, 100))),
    forageCap: Math.max(0, num(prosperity.forageCap, 0.5)),
  };
}

// Age of a dwarf in ticks.
function ageOf(dwarf) {
  return num(dwarf && dwarf.ageTicks);
}

// Whether a dwarf is still a child (below `population.aging.adultAge`, 150 when unset).
function isChild(dwarf, config) {
  const adultAge = num(config && config.population && config.population.aging && config.population.aging.adultAge, 150);
  return ageOf(dwarf) < adultAge;
}

// Need-decay share of one dwarf by age stage.
function getStageNeedFactor(dwarf, config, settings = getDemographySettings(config)) {
  if (isChild(dwarf, config)) return settings.childNeed;
  if (ageOf(dwarf) < settings.apprenticeEnd) return settings.apprenticeNeed;
  return 1;
}

// Work pace of one dwarf by age stage (apprentices and elders slower).
function getWorkEfficiency(dwarf, config, settings = getDemographySettings(config)) {
  if (dwarf && dwarf.lifeStage === 'elder') return settings.elderWork;
  if (ageOf(dwarf) < settings.apprenticeEnd) return settings.apprenticeWork;
  return 1;
}

// Population weighted by stage need (the ledger's need base).
function getNeedPopulation(state, config) {
  const settings = getDemographySettings(config);
  const dwarves = (state && state.dwarves) || [];
  let total = 0;
  for (const dwarf of dwarves) total += getStageNeedFactor(dwarf, config, settings);
  return total;
}

// Check if a dwarf is an adult.
function isAdult(dwarf, config) {
  const aging = (config.population && config.population.aging) || {};
  const adultAge = Number(aging.adultAge ?? 0);
  const age = Number(dwarf.ageTicks || 0);
  return age >= adultAge;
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
  // Guards on patrol (`raids.patrols`) walk the work areas instead.
  return isAdult(dwarf, config) && !dwarf.expedition && !underrealmDutyActive && !dwarf.sick && !dwarf.scholar && !dwarf.patrol;
}

// Workforce state of a dwarf as the measurements count it: 'busy', 'idle' or null (not able to work).
// Explorers' Guild members away count as able adults at work even off the map (EVIDENCE.md 6.1 rule); the
// job assignment itself still uses `canWork`, which leaves everyone away out.
function workforceState(dwarf, config) {
  if (dwarf && (dwarf.guildPartyId || dwarf.tradeCaravanId || dwarf.patrol) && isAdult(dwarf, config)) return 'busy';
  if (!canWork(dwarf, config)) return null;
  return dwarf.job ? 'busy' : 'idle';
}

module.exports = {
  getDemographySettings, getStageNeedFactor, getWorkEfficiency, getNeedPopulation, isAdult, canWork, workforceState,
};
