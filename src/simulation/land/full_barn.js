'use strict';

// A full barn (DEVELOPMENT.md E346-E347, `agriculture.barn`), pure and RNG-free: the colony means to hold food until the next
// harvest is in and `carryYears` more, against a poor harvest or two in a row. While its stores (sheaves counted) fall
// short of that, each behind its own switch:
//   fields   the plan of the fields asks for the missing food too, over `fillYears` harvests, on top of what the `land`
//            lever asks; once the barn is full it asks for no more land;
//   ale      no grain is brewed;
//   births   couples wait for a holding and a full barn: up to `cut` of the births are held back, by how empty it is.
// A custom of the colony whoever leads it: the levers stay as their leader sets them. Read by `agriculture.js`,
// `resources.js` and `births.js`.

const { sheavesOf } = require('./threshing');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const share = (value) => Math.min(1, Math.max(0, num(value)));

function barnSettings(config) {
  const raw = (config && config.agriculture && config.agriculture.barn) || {};
  const part = (name) => raw[name] || {};
  return {
    carryYears: Math.max(0, num(raw.carryYears)),
    fields: { enabled: part('fields').enabled === true, fillYears: Math.max(1, num(part('fields').fillYears)) },
    ale: { enabled: part('ale').enabled === true },
    births: { enabled: part('births').enabled === true, cut: share(part('births').cut) },
  };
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

// The food missing from a full barn and the share of it that is missing (0 and 0 when it is full or nobody eats yet).
function barnGap(state, config, settings) {
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
  const seasons = config.seasons || {};
  const year = num(seasons.durationTicks) * ((seasons.order && seasons.order.length) || 0);
  const full = need * year * (yearsToHarvestIn(state, config) + settings.carryYears);
  if (!(full > 0)) return { food: 0, share: 0 };
  const food = Math.max(0, full - num(state.stockpile.food) - num(state.stockpile.provisions) - sheavesOf(state));
  return { food, share: food / full };
}

module.exports = { barnSettings, barnGap, yearsToHarvestIn };
