'use strict';

// Production ledger (STRATEGY.md G0): what the colony produces and uses of the resources that feed it,
// and how far production covers the population's need. Measurement only: no RNG, never read by the
// game in G0, so it may be added without changing any game (`sim_fingerprint --ignore production`).
//
// Every tick the ledger books each change of the tracked stockpiles (food, water, beer, meal by
// default) under a kind: subsystems are wrapped with `measureFlow` (net stock change of the call),
// the work loop also reports its parts explicitly (gather sources, hunts, brewing), and whatever no
// wrapper saw is booked as `other` so the books always balance. From the per-tick supply it keeps a
// bias-corrected exponential average over one year (`resources.productionLedger.windowTicks`, 0 = one
// year) and the sufficiency of each need: supply per tick / need per tick, with need = population x
// need decay x the need pace averaged over the same window (season and weather included, Q1) / effective relief per unit. A dwarf eats a whole unit once the
// need reaches its threshold and relief below zero is lost, so a unit relieves min(relief, threshold),
// not its nominal relief (E64: this explains measured eating within 3%, the nominal formula behind the
// `foodAutonomy` feature understates it by 21% for food and 58% for drink).
//   food (hunger):  food in + meals in x eff(meal) / eff(food) - food converted (brewing)
//   water (thirst): water in + beer in x eff(beer) / eff(water)

const { getNeedPopulation } = require('../people/demography');
const { getWeatherNeedMultipliers } = require('../land/weather');

const DEFAULT_RESOURCES = ['food', 'water', 'beer', 'meal'];
// Kinds that move stock without producing it for the colony: excluded from the supply average.
const NON_SUPPLY_KINDS = new Set(['storage', 'other', 'cycleReset']);
// Explicit work parts (reported from inside the work loop) replace the net `work` change they explain.
const WORK_KIND = 'work';
const LEDGER_VERSION = 1;

const scratchByState = new WeakMap();
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

// Resolve the ledger settings from `resources.productionLedger`.
function getProductionLedgerSettings(config) {
  const raw = (config && config.resources && config.resources.productionLedger) || {};
  const seasons = (config && config.seasons) || {};
  const yearTicks = Math.max(1, num(seasons.durationTicks || 200)
    * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
  const window = num(raw.windowTicks);
  return {
    enabled: raw.enabled !== false,
    windowTicks: window > 0 ? window : yearTicks,
    resources: Array.isArray(raw.resources) && raw.resources.length ? raw.resources.map(String) : DEFAULT_RESOURCES,
    // Game v2 (E69): food bought or given from outside is not the colony's own supply.
    externalKinds: new Set(Array.isArray(raw.externalKinds) ? raw.externalKinds.map(String) : []),
    // Game v2 (E71): dwarves drink their water and beer on top, so beer is not water supply, and the water a
    // brewery takes is not there to drink.
    honestDrink: raw.honestDrink === true,
  };
}

// Create (or repair) the saved ledger record.
function ensureProductionLedger(state, settings) {
  const current = state.production;
  if (current && current.version === LEDGER_VERSION && current.totals && current.ema) {
    return current;
  }
  const empty = () => Object.fromEntries(settings.resources.map((resource) => [resource, {}]));
  state.production = {
    version: LEDGER_VERSION,
    windowTicks: settings.windowTicks,
    totals: { produced: empty(), used: empty() },
    ema: { supply: Object.fromEntries(settings.resources.map((resource) => [resource, 0])), weight: 0 },
    supplyPerTick: { food: 0, water: 0 },
    needPerTick: { food: 0, water: 0 },
    sufficiency: { food: 0, water: 0 },
  };
  return state.production;
}

function readStocks(state, resources) {
  const stockpile = state.stockpile || {};
  return resources.map((resource) => num(stockpile[resource]));
}

// Start the books of one tick: snapshot the tracked stocks.
function beginProductionTick(state, config) {
  const settings = getProductionLedgerSettings(config);
  if (!settings.enabled || !state) {
    scratchByState.delete(state);
    return;
  }
  ensureProductionLedger(state, settings);
  const blank = () => Object.fromEntries(settings.resources.map((resource) => [resource, {}]));
  scratchByState.set(state, {
    settings,
    start: readStocks(state, settings.resources),
    produced: blank(),
    used: blank(),
    explicit: blank(),
  });
}

function book(target, resource, kind, amount) {
  if (!target[resource]) target[resource] = {};
  target[resource][kind] = num(target[resource][kind]) + amount;
}

// Run `fn` and book the net change it made to each tracked stock under `kind`; returns fn's result.
function measureFlow(state, kind, fn) {
  const scratch = scratchByState.get(state);
  if (!scratch) {
    return fn();
  }
  const before = readStocks(state, scratch.settings.resources);
  const result = fn();
  const after = readStocks(state, scratch.settings.resources);
  scratch.settings.resources.forEach((resource, index) => {
    const delta = after[index] - before[index];
    if (delta > 0) book(scratch.produced, resource, kind, delta);
    else if (delta < 0) book(scratch.used, resource, kind, -delta);
  });
  return result;
}

// Report one explicit part of the work loop (positive = delivered, negative = used), e.g. a gather
// trip from a field or the food a brewery turned into beer.
function recordWorkFlow(state, resource, part, amount) {
  const scratch = scratchByState.get(state);
  const value = num(amount);
  if (!scratch || value === 0 || !scratch.explicit[resource]) {
    return;
  }
  book(scratch.explicit, resource, part, value);
}

// Close the books of one tick: explicit work parts, the unexplained rest, totals, supply average and
// sufficiency.
function endProductionTick(state, config) {
  const scratch = scratchByState.get(state);
  if (!scratch) {
    return;
  }
  scratchByState.delete(state);
  const { settings } = scratch;
  const ledger = ensureProductionLedger(state, settings);
  const end = readStocks(state, settings.resources);
  const supply = {};
  settings.resources.forEach((resource, index) => {
    const produced = scratch.produced[resource] || {};
    const used = scratch.used[resource] || {};
    // Split the net work change into its explicit parts; what they do not explain stays `work`.
    const explicit = scratch.explicit[resource] || {};
    let explained = 0;
    for (const [part, value] of Object.entries(explicit)) {
      explained += value;
      if (value > 0) produced[part] = num(produced[part]) + value;
      else used[part] = num(used[part]) - value;
    }
    const workNet = num(produced[WORK_KIND]) - num(used[WORK_KIND]) - explained;
    delete produced[WORK_KIND];
    delete used[WORK_KIND];
    if (workNet > 1e-9) produced[WORK_KIND] = workNet;
    else if (workNet < -1e-9) used[WORK_KIND] = -workNet;
    // Whatever no wrapper saw balances the books.
    const bookedNet = Object.values(produced).reduce((a, b) => a + b, 0) - Object.values(used).reduce((a, b) => a + b, 0);
    const rest = end[index] - scratch.start[index] - bookedNet;
    if (rest > 1e-9) produced.other = num(produced.other) + rest;
    else if (rest < -1e-9) used.other = num(used.other) - rest;
    const totals = ledger.totals;
    if (!totals.produced[resource]) totals.produced[resource] = {};
    if (!totals.used[resource]) totals.used[resource] = {};
    for (const [kind, value] of Object.entries(produced)) totals.produced[resource][kind] = num(totals.produced[resource][kind]) + value;
    for (const [kind, value] of Object.entries(used)) totals.used[resource][kind] = num(totals.used[resource][kind]) + value;
    supply[resource] = Object.entries(produced).filter(([kind]) => !NON_SUPPLY_KINDS.has(kind) && !settings.externalKinds.has(kind)).reduce((a, [, v]) => a + v, 0);
    if (resource === 'food') supply[resource] -= num(used.brewing) + num(used.preserving);
    // Rot is not subtracted (Q1, measured): it grows with the stock, so it is surplus a larger colony would eat;
    // booking it as lost supply held a fed colony's sufficiency at 1 and stopped its births.
    if (resource === 'water' && settings.honestDrink) supply[resource] -= num(used.brewing);
  });
  // Bias-corrected exponential average of the supply per tick over the window.
  const alpha = 1 / Math.max(1, settings.windowTicks);
  ledger.windowTicks = settings.windowTicks;
  const previousWeight = num(ledger.ema.weight);
  ledger.ema.weight = (1 - alpha) * num(ledger.ema.weight) + alpha;
  for (const resource of settings.resources) {
    ledger.ema.supply[resource] = (1 - alpha) * num(ledger.ema.supply[resource]) + alpha * num(supply[resource]);
  }
  const average = (resource) => (ledger.ema.weight > 0 ? num(ledger.ema.supply[resource]) / ledger.ema.weight : 0);
  const consumption = (config && config.consumption) || {};
  const relief = (key, fallback) => Math.max(1e-6, num(consumption[key] ?? fallback) || fallback);
  // Whole units relieve at most the threshold; fractional portions (V0b) relieve their full value.
  const fractional = consumption.fractionalPortions === true;
  const hungerAt = fractional ? Infinity : relief('hungerThreshold', 0.6);
  const thirstAt = fractional ? Infinity : relief('thirstThreshold', 0.6);
  const foodRelief = Math.min(relief('rawFoodRelief', 0.35), hungerAt);
  const waterRelief = Math.min(relief('waterRelief', 0.35), thirstAt);
  ledger.supplyPerTick = {
    food: average('food') + average('provisions') + average('meal') * Math.min(relief('mealRelief', 0.5), hungerAt) / foodRelief,
    water: average('water') + (settings.honestDrink ? 0 : average('beer') * Math.min(relief('beerRelief', 0.5), thirstAt) / waterRelief),
  };
  // Stage-weighted population (V8: children and apprentices eat a share; the head count otherwise).
  const population = getNeedPopulation(state, config);
  const decay = (config && config.needs && config.needs.decayPerTick) || {};
  const paceRecord = state.modifierLedger && state.modifierLedger.needDecay && state.modifierLedger.needDecay.colony;
  const colonyPace = paceRecord && Number.isFinite(Number(paceRecord.bounded)) ? Number(paceRecord.bounded) : 1;
  // Q1: the pace dwarves really decay at includes the season (the record's base) and the per-need
  // weather multipliers (drought thirst, cold hunger); it is averaged over the same window as the
  // supply, so a year's need meets a year's supply (winter and droughts were missing before).
  const season = paceRecord && paceRecord.factors && Number.isFinite(Number(paceRecord.factors.season))
    ? Number(paceRecord.factors.season) : 1;
  const byNeed = getWeatherNeedMultipliers(state, config) || {};
  const pace = { food: colonyPace * season * num(byNeed.hunger || 1), water: colonyPace * season * num(byNeed.thirst || 1) };
  if (!ledger.ema.pace) ledger.ema.pace = { food: pace.food * previousWeight, water: pace.water * previousWeight };
  for (const key of ['food', 'water']) ledger.ema.pace[key] = (1 - alpha) * num(ledger.ema.pace[key]) + alpha * pace[key];
  const averagePace = (key) => (ledger.ema.weight > 0 ? num(ledger.ema.pace[key]) / ledger.ema.weight : pace[key]);
  ledger.needPerTick = {
    food: population * num(decay.hunger) * averagePace('food') / foodRelief,
    water: population * num(decay.thirst) * averagePace('water') / waterRelief,
  };
  for (const key of ['food', 'water']) {
    const need = ledger.needPerTick[key];
    ledger.sufficiency[key] = need > 0 ? ledger.supplyPerTick[key] / need : 0;
  }
}

// Read-only view for telemetry and measurement: sufficiency, supply and need per tick, and the share of
// each source in this cycle's food and water production.
function getProductionSummary(state) {
  const ledger = state && state.production;
  if (!ledger || ledger.version !== LEDGER_VERSION) {
    return null;
  }
  const shares = (resource) => {
    const produced = (ledger.totals.produced && ledger.totals.produced[resource]) || {};
    const entries = Object.entries(produced).filter(([kind]) => !NON_SUPPLY_KINDS.has(kind));
    const total = entries.reduce((a, [, v]) => a + v, 0);
    return total > 0 ? Object.fromEntries(entries.map(([kind, v]) => [kind, v / total])) : {};
  };
  return {
    sufficiency: { ...ledger.sufficiency },
    supplyPerTick: { ...ledger.supplyPerTick },
    needPerTick: { ...ledger.needPerTick },
    sources: { food: shares('food'), water: shares('water') },
  };
}

module.exports = {
  getProductionLedgerSettings,
  beginProductionTick,
  measureFlow,
  recordWorkFlow,
  endProductionTick,
  getProductionSummary,
};
