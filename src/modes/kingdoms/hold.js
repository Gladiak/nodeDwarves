'use strict';

const { getStockpileTarget } = require('../../simulation/economy/resources');
const { collectVitals, foodInStore } = require('../../telemetry/vitals');

const GOODS = ['food', 'water', 'wood', 'stone'];

// What the coordinator reads of one colony at a barrier (KingdomSummaryV1): clock, population, the four
// traded stores, their stockpile targets and the facts behind the trade reserve. A worker returns it with
// every advance; the serial executor reads the same facts from the live session.
function summarizeSession(session) {
  const { state, config } = session;
  return {
    tick: state.tick,
    population: state.dwarves.length,
    stockpile: Object.fromEntries(GOODS.map((good) => [good, state.stockpile[good]])),
    targets: Object.fromEntries(GOODS.map((good) => [good, getStockpileTarget(state, config, good)])),
    winter: state.season?.name === 'winter',
    needPerTick: { food: state.production?.needPerTick?.food || 0, water: state.production?.needPerTick?.water || 0 },
    // All food in store (provisions included), read by the world report's months of food only.
    foodStore: foodInStore(state, config),
    // The vital signs the foreign council observes and its reward and gate read (M6).
    vitals: vitalSigns(state, config),
  };
}

// The vital signs of one colony the foreign council reads: months of food and water in store, food and water
// output against need (null until the ledger measured a year), hungry or thirsty dwarves and avoidable deaths.
function vitalSigns(state, config) {
  const vitals = collectVitals(state, config);
  return { foodMonths: vitals.foodMonths, waterMonths: vitals.waterMonths, food: vitals.food, water: vitals.water,
    hungry: vitals.hungry, avoidableDeaths: vitals.avoidableDeaths, yearTicks: vitals.yearTicks };
}

// The vital signs of a hold, from its live session or from the summary its worker returned.
function holdVitals(kingdom) {
  if (!kingdom.session) return kingdom.summary.vitals;
  return vitalSigns(kingdom.session.state, kingdom.session.config);
}

// A hold lives in this thread (`kingdom.session`) or in a worker, where `kingdom.summary` holds the facts of
// the last barrier and `kingdom.outbox` the ordered stock changes the worker applies before its next tick.
function holdPopulation(kingdom) {
  return kingdom.session ? kingdom.session.state.dwarves.length : kingdom.summary.population;
}

function isHoldActive(kingdom) {
  return Boolean(kingdom) && holdPopulation(kingdom) > 0;
}

function holdTick(kingdom) {
  return kingdom.session ? kingdom.session.state.tick : kingdom.summary.tick;
}

function holdStocks(kingdom) {
  return kingdom.session ? kingdom.session.state.stockpile : kingdom.summary.stockpile;
}

// Target, season and vital need behind one good's trade reserve.
function holdReserveFacts(kingdom, good) {
  if (!kingdom.session) {
    const { targets, winter, needPerTick } = kingdom.summary;
    return { target: targets[good], winter, need: needPerTick[good] || 0 };
  }
  const { config, state } = kingdom.session;
  return { target: getStockpileTarget(state, config, good), winter: state.season?.name === 'winter',
    need: state.production?.needPerTick?.[good] || 0 };
}

// All food in store, provisions included (the world report's months of food); the market trades `food` only.
function holdFoodStore(kingdom) {
  if (!kingdom.session) return kingdom.summary.foodStore ?? kingdom.summary.stockpile.food;
  return foodInStore(kingdom.session.state, kingdom.session.config);
}

// Write one store; a remote hold also records the change, with the value it replaces, for its worker.
function setHoldStock(kingdom, good, next) {
  const stocks = holdStocks(kingdom);
  if (!kingdom.session) kingdom.outbox.push({ good, previous: stocks[good], next });
  stocks[good] = next;
}

module.exports = {
  GOODS, holdFoodStore, holdPopulation, holdReserveFacts, holdStocks, holdTick, holdVitals, isHoldActive, setHoldStock,
  summarizeSession,
};
