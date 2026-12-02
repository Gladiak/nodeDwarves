'use strict';

// Beer as the colony's drink reserve (STRATEGY.md P1c, `workPlan.brewing.reserve`). Beer keeps, so water drawn
// in the cheap seasons can be stored as beer for the lean one: the reserve is `months` of drink (the water need
// in beer units: waterRelief / beerRelief), brewed as core builder work outside the `leanSeasons`, never under
// the levy or while water in store is below `minWaterStoreRatio` of its target, up to the reserve plus
// `comfortShare`. Beer above the reserve is comfort beer and is drunk first; beer within it only when the water
// is out. Off = the old rules (surplus brewing, the small per-capita reserve). RNG-free, pure reads of state.

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// Settings of the beer reserve.
function getBeerReserveSettings(config) {
  const raw = (config && config.workPlan && config.workPlan.brewing && config.workPlan.brewing.reserve) || {};
  return {
    enabled: raw.enabled === true,
    months: Math.max(0, num(raw.months, 2)),
    comfortShare: Math.max(0, num(raw.comfortShare, 0.25)),
    minWaterStoreRatio: Math.max(0, num(raw.minWaterStoreRatio, 0.5)),
    leanSeasons: new Set(Array.isArray(raw.leanSeasons) ? raw.leanSeasons.map(String) : ['winter']),
  };
}

// Direct read (called per dwarf per tick while drinking).
function beerReserveEnabled(config) {
  const brewing = config && config.workPlan && config.workPlan.brewing;
  return Boolean(brewing && brewing.reserve && brewing.reserve.enabled === true);
}

// Ticks in a year from the season settings.
function yearTicks(config) {
  const seasons = (config && config.seasons) || {};
  const order = Array.isArray(seasons.order) && seasons.order.length ? seasons.order.length : 4;
  return Math.max(1, num(seasons.durationTicks, 200)) * order;
}

// The reserve in beer units: `months` of the colony's water need, at beer's relief.
function beerReserveTarget(state, config) {
  const settings = getBeerReserveSettings(config);
  const need = num(state && state.production && state.production.needPerTick && state.production.needPerTick.water);
  const consumption = (config && config.consumption) || {};
  const perBeer = Math.max(1e-6, num(consumption.waterRelief, 0.35)) / Math.max(1e-6, num(consumption.beerRelief, 0.5));
  return settings.months * (yearTicks(config) / 12) * need * perBeer;
}

// Whether the current season is a brewing season (water is cheap) under the reserve rules.
function brewingSeason(state, config) {
  const name = state && state.season && state.season.name;
  return !getBeerReserveSettings(config).leanSeasons.has(String(name));
}

// Whether water in store is high enough to spend on brewing.
function waterStoreAllowsBrewing(state, config) {
  const { getStockpileTarget } = require('./resources');
  const target = getStockpileTarget(state, config, 'water');
  return !(target > 0) || num(state.stockpile && state.stockpile.water) >= getBeerReserveSettings(config).minWaterStoreRatio * target;
}

// Whether brewing should run now: brewing season, water to spare, the reserve plus comfort not yet full.
function reserveWantsBrewing(state, config) {
  const settings = getBeerReserveSettings(config);
  return brewingSeason(state, config) && waterStoreAllowsBrewing(state, config)
    && num(state.stockpile && state.stockpile.beer) < beerReserveTarget(state, config) * (1 + settings.comfortShare);
}

module.exports = { getBeerReserveSettings, beerReserveEnabled, beerReserveTarget, brewingSeason, waterStoreAllowsBrewing, reserveWantsBrewing };
