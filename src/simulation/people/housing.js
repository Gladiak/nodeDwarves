'use strict';

// Housing coverage: beds in houses against the population, and the beds still needed for the build target
// (`population.housing`). Pure reads of state and config, shared by population, structures and the work plan.

const { clamp } = require('../../utils');

// Compute housing statistics for the current population.
function getHousingStats(state, config) {
  const housingConfig = (config.population && config.population.housing) || {};
  const enabled = housingConfig.enabled !== false;
  const structures = state.structures || [];
  const houses = structures.filter((structure) => structure.type === 'house');
  const housingSlots = houses.reduce((sum, house) => sum + Math.max(0, Number(house.capacity || 0)), 0);
  const population = Math.max(1, state.dwarves.length);
  const ratio = enabled
    ? (housingSlots > 0 ? housingSlots / population : 0)
    : 1;
  const missingBeds = Math.max(0, population - housingSlots);
  const unsheltered = Math.max(0, state.dwarves.length - housingSlots);
  const unshelteredFraction = population > 0 ? unsheltered / population : 0;

  return {
    enabled,
    houses: houses.length,
    beds: housingSlots,
    population,
    ratio,
    missingBeds,
    unsheltered,
    unshelteredFraction,
  };
}

// Compute the current housing need against configured targets.
function getHousingNeed(state, config) {
  const housingConfig = (config.population && config.population.housing) || {};
  const enabled = housingConfig.enabled !== false;
  if (!enabled) {
    return { needed: false, ratio: 1 };
  }
  const housing = getHousingStats(state, config);
  const buildTargetRatio = Math.max(0, Number(housingConfig.buildTargetRatio ?? 1));
  const requiredBeds = Math.ceil(housing.population * buildTargetRatio);
  const missingBeds = Math.max(0, requiredBeds - housing.beds);
  const ratio = buildTargetRatio > 0 ? housing.beds / requiredBeds : 1;
  return {
    needed: missingBeds > 0,
    ratio: clamp(ratio, 0, 1),
    beds: housing.beds,
    requiredBeds,
    missingBeds,
  };
}

module.exports = { getHousingStats, getHousingNeed };
