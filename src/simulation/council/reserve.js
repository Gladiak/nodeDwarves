'use strict';

// A reserve against a poor harvest (WORKBOOK.md C13, `ai.steward.reserve`). A harvest under 0.8 of normal emptied the
// barns of colonies that held under 18 months of food the autumn before, and hardly ever of the others (DEVELOPMENT.md
// E342); the council's own alarm, half a year of food, rings when that harvest has already failed. Here the barn is thin
// when it cannot carry the colony until the next harvest is in with `carryYears` to spare: 18 months at the start of
// winter, 9 at the start of autumn. While it is thin, each behind its own switch:
//   families   the council no longer blesses every birth: the family lever stays at `families.lever` at most;
//   land       it breaks land as for a harvest of `land.poorYear` of normal instead of a normal one.
// Only the council's own levers: a policy that sets them decides for itself. Pure, RNG-free, nothing kept in the state.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const share = (value) => Math.min(1, Math.max(0, num(value)));

function reserveSettings(config) {
  const raw = (config.ai && config.ai.steward && config.ai.steward.reserve) || {};
  const families = raw.families || {};
  const land = raw.land || {};
  return { carryYears: Math.max(0, num(raw.carryYears)), families: { enabled: families.enabled === true, lever: share(families.lever) },
    land: { enabled: land.enabled === true, poorYear: share(land.poorYear) } };
}

// Years until the next harvest is in (the end of the next autumn); during autumn, the harvest under way.
function yearsToHarvestIn(state, config) {
  const order = (config.seasons && config.seasons.order) || [];
  const season = state.season;
  const autumn = order.indexOf('autumn');
  if (!season || autumn < 0) return 0;
  const passed = season.index + num(season.tickInSeason) / Math.max(1, num(season.duration));
  const left = autumn + 1 - passed;
  return (left < 0 ? left + order.length : left) / order.length;
}

// Whether the food in store (sheaves counted) falls short of the next harvest and the years to spare.
function barnThin(state, config, settings) {
  const demography = state.demography;
  if (!demography || !(num(demography.need) > 0)) return false;
  return num(demography.storeYears) < yearsToHarvestIn(state, config) + settings.carryYears;
}

module.exports = { reserveSettings, yearsToHarvestIn, barnThin };
