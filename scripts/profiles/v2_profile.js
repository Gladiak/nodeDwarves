// Game v2 release profile (STRATEGY.md G1): the config sets that turn the v2 game on, used by smoke runs,
// measurements and contracts until the release writes them into config.json. `applySets` applies
// `path=value` entries (JSON values) like challenge_probe `--set`.
const V2_SETS = [
  'simulation.randomStreams.enabled=true', 'simulation.mapLayers.enabled=true', 'consumption.fractionalPortions=true',
  'structures.house.storage.prestoreBelowTarget=false', 'agriculture.enabled=true', 'canals.enabled=true', 'herding.enabled=true',
  'hunting.enabled=true', 'preservation.enabled=true', 'climate.enabled=true', 'health.enabled=true', 'trade.rareFood.enabled=true',
  'resources.terrainAllowed.food=["food"]', 'demography.enabled=true', 'castes.enabled=true', 'workPlan.enabled=true', 'knowledge.enabled=true', 'outposts.enabled=true', 'ecology.enabled=true', 'structures.brewery.waterCostPerTick=0.3', 'structures.brewery.grainOnly=true',
  'structures.temple_of_ancestors.stages.2.radius=1',
  'structures.temple_of_ancestors.stages.3.radius=1',
  'landmarks.definitions.great_hall.stages.2.radius=1',
  'landmarks.definitions.warrior_arena.stages.2.radius=1',
  'landmarks.definitions.legendary_forge.stages.2.radius=1',
  'landmarks.definitions.gate_fortress.stages.2.radius=1',
  'landmarks.definitions.ancestor_walk.stages.2.radius=1',
  'landmarks.enabled=false',
  'landmarks.max_active=3',
  'landmarks.districts.enabled=false',
  'display.livingMap.enabled=true', 'ai.steward.levers.enabled=true', 'waterWorks.enabled=true', 'structures.well.skipWhenTerrainWaterWithin=0', 'structures.well.maxCount=24',
  'ai.levers=' + JSON.stringify({"enabled": true, "jobWeightHeads": false, "definitions": {"family": {"path": "demography.prosperity.shift", "low": 0.3, "high": -0.25}, "providers": {"path": "castes.quotas.providers", "low": 0.25, "high": 0.65}, "guards": {"path": "castes.quotas.guards", "low": 0.03, "high": 0.25}, "delvers": {"path": "castes.quotas.delvers", "low": 0.02, "high": 0.25}, "reserves": {"paths": ["jobs.gatherTriggerRatio.food", "jobs.gatherTriggerRatio.water"], "low": 1, "high": 2}, "winter": {"path": "preservation.reserveYears", "low": 0.1, "high": 0.9}, "hunting": {"path": "hunting.intensity", "low": 0.02, "high": 0.5}, "logging": {"path": "ecology.logging", "low": 0, "high": 1}, "research": {"path": "knowledge.research", "low": 0, "high": 0.12}, "health": {"path": "health.sanitation.investment", "low": 0, "high": 1}, "expansion": {"path": "outposts.expansion", "low": 0, "high": 1}, "ventures": {"groups": ["ruins", "underrealm", "externalCamps"], "openAbove": 0.65}}}),
  'ai.training.trainer.featureNames=' + JSON.stringify(["shortage", "nodeScarcity", "criticalNeeds", "idleAdults", "seasonIndex", "seasonProgress", "weatherSeverity", "weatherTimeLeft", "raidActive", "raidTimeLeft", "raidExposed", "raidDefense", "housingShortage", "seasonEligible", "festivalActive", "festivalTimeLeft", "ruinsActive", "ruinsCooldown", "ruinsProgress", "ruinsArtifacts", "underrealmDepthProgress", "underrealmChampionProgress", "underrealmFrontierContested", "underrealmChampionCooldown", "underrealmReadinessScore", "underrealmReadinessGap", "underrealmReadinessBlocked", "underrealmReadinessWarning", "underrealmCombatPressure", "worldEventActive", "worldEventOfferPhase", "worldEventOfferReady", "worldEventTimeLeft", "worldEventSpawnImminence", "worldEventPressure", "contractActive", "contractReady", "contractTimeLeft", "contractFailurePressure", "contractReputation", "contractPressure", "externalCampActiveRatio", "externalCampRaiderPressure", "externalCampCaravanRisk", "externalCampMilitiaSupport", "externalCampTradeInfluence", "externalCampPressure", "schismPressure", "schismLegitimacy", "schismPhase", "schismRitualOpen", "schismClimaxActive", "schismInstability", "socialCohesion", "socialConflictPressure", "socialGrudgeLoad", "warriorEliteScore", "warriorChampionMomentum", "warriorInjuryShare", "warriorSurvivability", "childShare", "fertileShare", "elderShare", "birthsLastYear", "foodAutonomy", "waterAutonomy", "populationToPeak", "foodSufficiency", "landCapacity", "prosperity", "storeYears", "provisionsMonths", "winterNear", "climateIndex", "climateOmen", "fieldFertility", "fieldWater", "freeFarmland", "canalCoverage", "forestNear", "herdFill", "routeStock", "meanHealth", "sickShare", "outbreakActive", "providerShare", "guardShare", "delverShare", "apprenticeShare", "meanExperience", "retiringExperience", "techniqueProgress", "outposts", "slowFoodSupply"]), 'population.aging.adultAge=600', 'population.aging.fertileStart=1000',
  'population.reproduction.cooldownTicks=300', 'population.reproduction.baseChance=0.005',
  // Calibration 1 (E67) and 2 (E69): foraging less rewarding (0.8), births never below 0.12, planners cover more, smaller farming reach, milder disease,
  // at most two outposts once each settlement holds 120 dwarves.
  'jobs.gatherYield.food=0.8', 'demography.prosperity.floor=0.12', 'demography.prosperity.forageCap=0.3', 'agriculture.plan.coverage=1.5', 'herding.plan.share=0.4', 'agriculture.farmRadius=11',
  'herding.plan.farmRadius=13', 'health.outbreak.baseChance=0.06', 'health.outbreak.colonySpread=0.02',
  'outposts.maxOutposts=2', 'outposts.minPopulationPer=120',
  // Calibration 2 part 2 (E70): one store signal. No hidden house stores (granaries hold the reserve), no gathering
  // past the land's regrowth, one food spoilage model (preservation), outside food is not the colony's own supply.
  'structures.house.storage.enabled=false', 'resources.terrainCooldownCriticalRatio=null', 'resources.decayPerTick.food=0',
  'resources.productionLedger.externalKinds=["merchant","camps","events","contracts"]',
  // Council restraint keeps signed biases at their default instead of their low end (E70).
  'ai.steward.neutralBiases=true',
  // Deep ore comes from finite veins (decided with the user; surface mines stay as they are).
  'underrealm.economy.veins.enabled=true',
  // Water (decided with the user, E70): rivers and lakes are the natural drinking sources (today's maps hold 2-12 river
  // tiles against 150-360 lake tiles), a dwarf fetches from the nearest ready source, and wells are dug only where
  // no river or lake lies within 8 steps.
  'resources.nearestSource=true', 'waterWorks.minSourceDistance=8',
  // Real rivers on the map: the course of a river stays river through the ponds along it (E70).
  'display.terrain.valley.riverOverLake=true',
  // Calibration 3 (E71): honest drink supply (beer is drunk on top of water; brewing water is not drinking water).
  'resources.productionLedger.honestDrink=true',
  // Births read a three-year average of the real supply and stop once the colony is 20% over its capacity.
  'demography.prosperity.realizedTicks=2400', 'demography.prosperity.floorFadeBelow=0.8',
  'demography.prosperity.futureNeed=true',
  // Irrigated fields (rivers, lakes, canals never dry up) ride out droughts; only the rain-fed share follows the sky.
  'agriculture.irrigation.buffersWeather=true',
];
function applySets(config, sets) {
  for (const entry of sets) {
    const index = entry.indexOf('=');
    const keys = entry.slice(0, index).split('.');
    let value = entry.slice(index + 1);
    try { value = JSON.parse(value); } catch (error) { /* raw */ }
    let node = config;
    for (const key of keys.slice(0, -1)) node = node[key] = node[key] && typeof node[key] === 'object' ? node[key] : {};
    node[keys[keys.length - 1]] = value;
  }
  return config;
}
module.exports = { V2_SETS, applySets };
