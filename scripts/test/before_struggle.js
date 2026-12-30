'use strict';

// The game before STRUGGLE.md, for suites whose seeded games were chosen on it (a jetty by a given tick, a guild party
// within 5,500 ticks, an Age end on a tiny lode), without the great flood and the schism's balance (E338) and the prevention package (E347) either: they
// check their own system, and test_struggle_contracts.js and test_realism_disasters_contracts.js the pieces off here. The config is changed in place and returned.
function beforeStruggle(config) {
  for (const block of [config.demography.births, config.population.death.frailty, config.agriculture.threshing,
    config.agriculture.seed, config.agriculture.reaping, config.agriculture.sowToReap, config.climate.irrigatedYears,
    config.climate.longRains, config.health.weakness, config.health.shortRations, config.health.famine,
    config.health.warmth, config.herding.murrain, config.disasters.floods.great, config.schism.balance]) block.enabled = false;
  // The prevention package (E347).
  for (const block of [config.agriculture.barn.fields, config.agriculture.barn.ale, config.agriculture.barn.births,
    config.workPlan.harvestFirst]) block.enabled = false;
  config.agriculture.sowToReap.weighHands = false;
  config.demography.prosperity.ploughableOnly = false;
  config.workPlan.thirstFirst.share = 0;
  config.workPlan.nearestWork = false;
  config.workPlan.brewing.breadFirst = false;
  config.agriculture.plan.perVillage = false;
  Object.assign(config.agriculture.clearing, { workTicks: 100, hands: 1 });
  // The yields of the game before the sourced ones (STRUGGLE.md 4.12).
  config.jobs.gatherYield.food = 0.8;
  config.agriculture.harvestPerField = 28;
  config.agriculture.levels.yieldGain = 0.4;
  Object.assign(config.herding, { yieldPerAnimalTick: 0.004, tendAt: 8, storeCap: 30 });
  config.herding.hay.slaughterYield = 4;
  Object.assign(config.health.diet.needs.greens, { minShare: 0.02 });
  Object.assign(config.health.diet.needs.protein, { minShare: 0.05 });
  config.health.diet.forage.ahead.storeShare = 0.03;
  config.raids.spatial.bellSight = 0;
  config.preservation.spoilage.grainPerTick = 0;
  config.resources.nodeRegen.scale.water = 1;
  config.jobs.gatherYield.water = 1;
  config.jobs.seasonalWater = true;
  config.resources.claimRefill = false;
  config.resources.openRivers = false;
  config.waterWorks.perVillage = false;
  return config;
}

module.exports = { beforeStruggle };
