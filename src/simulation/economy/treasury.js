'use strict';

// The colony's treasury (`trade.money`, TRADE.md 5.2, the Merchants' stage 1): coins as a number, never negative,
// with books by kind (who paid or was paid: the merchant, the trade camps, the colony's caravans and ships, imports
// and services such as mercenaries) and by good (units and coins sold and bought) for the current year and the last,
// totals since the founding (by kind too), the treasury sampled at every season's
// end for the panel's sparkline and a short ledger of the latest deals. The towns beyond the map's edge live here
// too (`towns.js`). Created on the first tick with money on, from the founding purse; a new Age starts a new one
// with the new world's towns. Pure bookkeeping: no random draw.

const { drawTowns, moneySettings, yearTicksOf } = require('./towns');

const KINDS = ['merchant', 'camps', 'caravans', 'ships', 'imports', 'services'];

function emptyYear(index) {
  return {
    index,
    income: Object.fromEntries(KINDS.map((kind) => [kind, 0])),
    expense: Object.fromEntries(KINDS.map((kind) => [kind, 0])),
    sold: {},
    bought: {},
  };
}

function yearIndex(config, tick) {
  return Math.floor(Math.max(0, Number(tick || 0) - 1) / yearTicksOf(config));
}

// The trading faction ids of the camps' factions, in config order (each lives in one of the towns).
function tradeFactions(config) {
  const factions = (config.externalCamps && config.externalCamps.factions) || {};
  return Object.entries(factions).filter(([, faction]) => faction && faction.role === 'trade').map(([id]) => id);
}

// The trade state, created with the founding purse and the world's towns when missing.
function ensureTreasury(state, config) {
  if (state.trade && typeof state.trade === 'object' && Array.isArray(state.trade.towns)) return state.trade;
  const towns = drawTowns(config, state);
  // The trading factions' home towns: the road towns first, in the draw's order.
  const homes = [...towns].sort((a, b) => (a.way === 'road' ? 0 : 1) - (b.way === 'road' ? 0 : 1));
  tradeFactions(config).forEach((factionId, index) => {
    if (homes[index]) homes[index].factionId = factionId;
  });
  state.trade = {
    version: 1,
    coins: Math.max(0, Number(moneySettings(config).startPurse || 0)),
    towns,
    year: emptyYear(yearIndex(config, state.tick)),
    lastYear: null,
    total: { income: 0, expense: 0, incomeByKind: {}, expenseByKind: {}, sold: {}, bought: {} },
    history: [],
    ledger: [],
  };
  return state.trade;
}

// Close the year when the calendar turns: the current books become the last year's.
function rollYear(state, config) {
  const trade = state.trade;
  const index = yearIndex(config, state.tick);
  if (trade.year.index === index) return;
  trade.lastYear = trade.year;
  trade.year = emptyYear(index);
}

// Sample the treasury at the last tick of every season (the panel's sparkline), bounded.
function sampleHistory(state, config) {
  const seasons = config.seasons || {};
  const duration = Math.max(1, Number(seasons.durationTicks || 200));
  if (Number(state.tick || 0) % duration) return;
  const trade = state.trade;
  trade.history.push({ tick: state.tick, coins: Math.round(trade.coins) });
  const limit = Math.max(2, Math.floor(Number(moneySettings(config).historySamples || 16)));
  if (trade.history.length > limit) trade.history.splice(0, trade.history.length - limit);
}

function bookGood(map, good, amount, coins) {
  const entry = map[good] || (map[good] = { amount: 0, coins: 0 });
  entry.amount += amount;
  entry.coins += coins;
}

// Coins in for goods sold by `kind`.
function earn(state, kind, good, amount, coins) {
  const trade = state.trade;
  trade.coins += coins;
  trade.year.income[kind] = (trade.year.income[kind] || 0) + coins;
  trade.total.income += coins;
  const incomeByKind = trade.total.incomeByKind || (trade.total.incomeByKind = {});
  incomeByKind[kind] = (incomeByKind[kind] || 0) + coins;
  bookGood(trade.year.sold, good, amount, coins);
  bookGood(trade.total.sold, good, amount, coins);
}

// Coins out for goods bought by `kind`; false (nothing paid) when the treasury cannot pay.
function spend(state, kind, good, amount, coins) {
  const trade = state.trade;
  if (coins > trade.coins + 1e-9) return false;
  trade.coins = Math.max(0, trade.coins - coins);
  trade.year.expense[kind] = (trade.year.expense[kind] || 0) + coins;
  trade.total.expense += coins;
  const expenseByKind = trade.total.expenseByKind || (trade.total.expenseByKind = {});
  expenseByKind[kind] = (expenseByKind[kind] || 0) + coins;
  bookGood(trade.year.bought, good, amount, coins);
  bookGood(trade.total.bought, good, amount, coins);
  return true;
}

// Coins out for a service (mercenaries): booked by kind and as a "good" of its own; false when the treasury cannot pay.
function pay(state, kind, what, coins) {
  return spend(state, kind, what, 0, coins);
}

function seasonIndex(config, tick) {
  return Math.floor(Math.max(0, Number(tick || 0) - 1) / Math.max(1, Number((config.seasons || {}).durationTicks || 200)));
}

function addGoods(into, goods) {
  for (const [good, units] of Object.entries(goods || {})) into[good] = (into[good] || 0) + units;
}

// One deal in the ledger (newest last), bounded: who, with which town, what was sold and bought, the net coins.
// The camps' many small deals of one season with one town are one entry.
function recordDeal(state, config, deal) {
  const trade = state.trade;
  const last = trade.ledger[trade.ledger.length - 1];
  if (deal.who === 'camps' && last && last.who === 'camps' && last.town === deal.town && seasonIndex(config, last.tick) === seasonIndex(config, state.tick)) {
    last.tick = state.tick;
    addGoods(last.sold, deal.sold);
    addGoods(last.bought, deal.bought);
    last.coins += deal.coins;
    return;
  }
  trade.ledger.push({ tick: state.tick, ...deal, sold: { ...(deal.sold || {}) }, bought: { ...(deal.bought || {}) } });
  const limit = Math.max(1, Math.floor(Number(moneySettings(config).ledgerLimit || 12)));
  if (trade.ledger.length > limit) trade.ledger.splice(0, trade.ledger.length - limit);
}

module.exports = { ensureTreasury, earn, pay, recordDeal, rollYear, sampleHistory, spend, tradeFactions, yearIndex, KINDS };
