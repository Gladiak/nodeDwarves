'use strict';

// The colony's vital signs, read the way the game judges a colony (STRATEGY.md G0, E73): food and water
// output against need over the last year, months of food and water in store, hungry or thirsty and sick
// dwarves, and avoidable deaths this cycle. Shared by the map inset, the Colony Report and its trend
// history so every view shows the same numbers. Pure reads: no RNG, no state writes.

const { getProductionSummary } = require('../simulation/economy/production_ledger');
const { avoidableDeathCount, getOutcomeRewardSettings } = require('../ai/outcome_reward');

const MONTHS_PER_YEAR = 12;

// Ticks in one game year (seasons x season length).
function resolveYearTicks(config) {
  const seasons = (config && config.seasons) || {};
  const order = Array.isArray(seasons.order) && seasons.order.length > 0 ? seasons.order.length : 4;
  return Math.max(1, Number(seasons.durationTicks || 200)) * order;
}

// Food in store: the stockpile plus provisions when preservation is on (E70).
function foodInStore(state, config) {
  const stockpile = (state && state.stockpile) || {};
  const preserved = config && config.preservation && config.preservation.enabled === true ? Number(stockpile.provisions || 0) : 0;
  return Math.max(0, Number(stockpile.food || 0)) + Math.max(0, preserved);
}

// Vital signs of the colony now. Output figures are null until the ledger has measured a full window.
function collectVitals(state, config) {
  const dwarves = Array.isArray(state && state.dwarves) ? state.dwarves : [];
  const production = getProductionSummary(state);
  const window = Math.max(1, Number(state && state.production && state.production.windowTicks || 0));
  const measured = Boolean(production) && Number(state && state.tick || 0) >= window;
  const yearTicks = resolveYearTicks(config);
  const need = (resource) => (production ? Math.max(0, Number(production.needPerTick[resource] || 0)) : 0);
  const supply = (resource) => (production ? Math.max(0, Number(production.supplyPerTick[resource] || 0)) : 0);
  const sufficiency = (resource) => (measured && need(resource) > 0
    ? Math.max(0, Number(production.sufficiency[resource] || 0)) : null);
  const stores = { food: foodInStore(state, config), water: Math.max(0, Number(state && state.stockpile && state.stockpile.water || 0)) };
  const months = (resource) => (need(resource) > 0 ? stores[resource] / (need(resource) * yearTicks / MONTHS_PER_YEAR) : null);
  const distressAt = getOutcomeRewardSettings(config).distressThreshold;
  let hungry = 0;
  let sick = 0;
  for (const dwarf of dwarves) {
    const needs = (dwarf && dwarf.needs) || {};
    if (Number(needs.hunger || 0) >= distressAt || Number(needs.thirst || 0) >= distressAt) hungry += 1;
    if (dwarf && dwarf.sick) sick += 1;
  }
  return {
    population: dwarves.length,
    measured,
    yearTicks,
    food: sufficiency('food'),
    water: sufficiency('water'),
    // Yearly balance of output against need (positive: the store grows), null until measured.
    foodNetPerYear: measured ? (supply('food') - need('food')) * yearTicks : null,
    waterNetPerYear: measured ? (supply('water') - need('water')) * yearTicks : null,
    foodNeedPerMonth: need('food') * yearTicks / MONTHS_PER_YEAR,
    waterNeedPerMonth: need('water') * yearTicks / MONTHS_PER_YEAR,
    foodStore: stores.food,
    waterStore: stores.water,
    foodMonths: months('food'),
    waterMonths: months('water'),
    hungry,
    sick,
    avoidableDeaths: avoidableDeathCount(state && state.deathsByCause),
    births: Math.max(0, Number(state && state.birthsCount || 0)),
    deaths: Math.max(0, Number(state && state.deathsCount || 0)),
    sources: production ? production.sources : { food: {}, water: {} },
  };
}

module.exports = { collectVitals, resolveYearTicks, foodInStore };
