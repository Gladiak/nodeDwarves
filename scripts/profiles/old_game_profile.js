// Old (stock-driven) game profile: the values the v2 release (scripts/profiles/release_v2.js, 2026-11-29) replaced in config.json.
// Applied over config.json with applySets it plays today's pre-v2 game again: the c08 reference's own game, the base
// rows of the G1-M acceptance, and the contracts of systems the v2 profile switches off (landmarks).
const { applySets } = require('./v2_profile');

const OLD_SETS = [
  "simulation.randomStreams.enabled=false",
  "simulation.mapLayers.enabled=false",
  "consumption.fractionalPortions=false",
  "agriculture.enabled=false",
  "canals.enabled=false",
  "herding.enabled=false",
  "hunting.enabled=false",
  "preservation.enabled=false",
  "climate.enabled=false",
  "health.enabled=false",
  "trade.rareFood.enabled=false",
  "resources.terrainAllowed.food=[\"food\",\"pasture\"]",
  "demography.enabled=false",
  "castes.enabled=false",
  "workPlan.enabled=false",
  "knowledge.enabled=false",
  "outposts.enabled=false",
  "ecology.enabled=false",
  "structures.brewery.waterCostPerTick=0",
  "structures.brewery.grainOnly=false",
  "structures.temple_of_ancestors.stages.2.radius=2",
  "structures.temple_of_ancestors.stages.3.radius=3",
  "display.livingMap.enabled=false",
  "ai.steward.levers.enabled=false",
  "waterWorks.enabled=false",
  "structures.well.skipWhenTerrainWaterWithin=10",
  "structures.well.maxCount=6",
  "ai.levers={\"enabled\":true,\"jobWeightHeads\":true,\"definitions\":{\"growth\":{\"path\":\"population.reproduction.growthCap.maxAnnualGrowth\",\"low\":0.1,\"high\":0.6},\"reserves\":{\"paths\":[\"jobs.gatherTriggerRatio.food\",\"jobs.gatherTriggerRatio.water\"],\"low\":1,\"high\":2},\"builders\":{\"path\":\"population.roles.builderRatio\",\"low\":0.05,\"high\":0.4},\"deep\":{\"path\":\"underrealm.crew.max_underrealm_ratio\",\"low\":0.05,\"high\":0.5},\"ventures\":{\"groups\":[\"ruins\",\"underrealm\",\"externalCamps\"],\"openAbove\":0.65}}}",
  "ai.training.trainer.featureNames=[\"shortage\",\"nodeScarcity\",\"criticalNeeds\",\"idleAdults\",\"populationBalance\",\"seasonIndex\",\"seasonProgress\",\"weatherSeverity\",\"weatherTimeLeft\",\"raidActive\",\"raidTimeLeft\",\"raidExposed\",\"raidDefense\",\"housingShortage\",\"seasonEligible\",\"festivalActive\",\"festivalTimeLeft\",\"festivalEligible\",\"festivalCostRatio\",\"ruinsActive\",\"ruinsCooldown\",\"ruinsProgress\",\"ruinsArtifacts\",\"underrealmDepthProgress\",\"underrealmChampionProgress\",\"underrealmFrontierContested\",\"underrealmChampionCooldown\",\"underrealmReadinessScore\",\"underrealmReadinessGap\",\"underrealmReadinessBlocked\",\"underrealmReadinessWarning\",\"underrealmCombatPressure\",\"worldEventActive\",\"worldEventOfferPhase\",\"worldEventOfferReady\",\"worldEventTimeLeft\",\"worldEventSpawnImminence\",\"worldEventPressure\",\"contractActive\",\"contractReady\",\"contractTimeLeft\",\"contractFailurePressure\",\"contractReputation\",\"contractPressure\",\"externalCampActiveRatio\",\"externalCampRaiderPressure\",\"externalCampCaravanRisk\",\"externalCampMilitiaSupport\",\"externalCampTradeInfluence\",\"externalCampPressure\",\"schismPressure\",\"schismLegitimacy\",\"schismPhase\",\"schismRitualOpen\",\"schismClimaxActive\",\"schismInstability\",\"socialCohesion\",\"socialConflictPressure\",\"socialMentorshipCoverage\",\"socialGrudgeLoad\",\"socialIncidentRecency\",\"warriorEliteScore\",\"warriorLegacyAura\",\"warriorChampionMomentum\",\"warriorTournamentRecency\",\"warriorInjuryShare\",\"warriorRetiredShare\",\"warriorSurvivability\",\"warriorHeroTurnoverPressure\",\"clanShare_abyssborn\",\"clanShare_khorg_embers\",\"clanShare_threshold_wardens\",\"clanShare_deep_lantern\",\"childShare\",\"fertileShare\",\"elderShare\",\"birthsLastYear\",\"growthBudget\",\"foodAutonomy\",\"waterAutonomy\",\"populationToPeak\"]",
  "population.aging.adultAge=150",
  "population.aging.fertileStart=150",
  "population.reproduction.cooldownTicks=70",
  "population.reproduction.baseChance=0.005",
  "jobs.gatherYield.food=1",
  "demography.prosperity.floor=0.05",
  "demography.prosperity.forageCap=0.5",
  "agriculture.plan.coverage=1.25",
  "herding.plan.share=0.3",
  "agriculture.farmRadius=14",
  "herding.plan.farmRadius=16",
  "health.outbreak.baseChance=0.12",
  "health.outbreak.colonySpread=0.04",
  "outposts.maxOutposts=4",
  "outposts.minPopulationPer=70",
  "resources.terrainCooldownCriticalRatio={\"food\":0.45,\"water\":0.45}",
  "resources.decayPerTick.food=0.00005",
  "resources.productionLedger.externalKinds=[]",
  "ai.steward.neutralBiases=false",
  "underrealm.economy.veins.enabled=false",
  "resources.nearestSource=false",
  "waterWorks.minSourceDistance=0",
  "display.terrain.valley.riverOverLake=false",
  "display.terrain.generator=\"valley\"",
  "resources.productionLedger.honestDrink=false",
  "demography.prosperity.realizedTicks=1",
  "demography.prosperity.floorFadeBelow=0",
  "demography.prosperity.futureNeed=false",
  "agriculture.irrigation.buffersWeather=false",
  "population.pathing.field.weighted=false",
  "population.pathing.field.wideFallback=false",
  "resources.nearestByTravel=false",
  "ruins.expedition.guardPool=false",
  "ruins.expedition.draftWorkers=false",
  "underrealm.combat.readiness.cap_at_reachable=false",
  "jobs.buildQueue.maxConcurrent=2",
  "jobs.buildQueue.maxPerTick=2",
  // Not in the v2 release: the Explorers' Guild came later (E142 turned it on); the old game never had it.
  "guild.enabled=false",
];

// A fresh copy of config.json with the old game restored.
function oldGameConfig() {
  const { loadConfig } = require('../../src/config');
  return applySets(loadConfig(), OLD_SETS);
}

module.exports = { OLD_SETS, applySets, oldGameConfig };
