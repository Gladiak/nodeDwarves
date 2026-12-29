'use strict';

// What the council does with the colony's trade and why, read from the state for the trade panel (E287: the panel as
// a report of the council's trade, the look E the user chose on 2026-12-15). The council trades by itself (the
// user's decision of 2026-12-13), so these are facts, never advice: the treasury's trend and what moves it, the goods
// it sells and buys with the town that pays best or asks least, the trade on the way, the towns' news, each town's
// dealings with the colony and the year's books. Pure and RNG-free: it reads the state and the council's own rules
// (`coin_trade.js`) and writes nothing.

const { homePrice, reputationOf, sellable, shortfall } = require('../../simulation/economy/coin_trade');
const { isTownClosed, moneySettings, quote, townEvent, townSettings } = require('../../simulation/economy/towns');
const { seasonOf } = require('../../simulation/economy/trade_risks');
const { brigandsChance, caravansOn } = require('../../simulation/economy/caravans');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const RARE = ['mithril', 'adamantio', 'mana_crystal', 'embersteel', 'ironshade', 'void_shard'];

// The panel's settings (`display.trade_panel`).
function panelSettings(config) {
  return (config.display && config.display.trade_panel) || {};
}

const sumOf = (map) => Object.values(map || {}).reduce((total, value) => total + num(value), 0);

function openTownsOf(state, config) {
  return state.trade.towns.filter((town) => !isTownClosed(config, state, town));
}

// The treasury: crowns now and at the oldest sample, its trend, its status and the kinds that earned and spent most
// since the founding.
function treasuryFacts(state, config) {
  const trade = state.trade;
  const settings = panelSettings(config);
  const history = trade.history || [];
  const first = history.length ? history[0] : null;
  const seasons = Math.max(1, num(config.seasons && config.seasons.order && config.seasons.order.length, 4));
  const yearsAgo = first ? Math.floor(history.length / seasons) : 0;
  const coins = num(trade.coins);
  const then = first ? num(first.coins) : coins;
  const yearBalance = sumOf(trade.year.income) - sumOf(trade.year.expense);
  const falling = num(settings.falling_share, 0.5);
  let trend = 'steady';
  if (coins < then * 0.9) trend = 'falling';
  else if (coins > then * 1.1) trend = 'rising';
  let status = 'good';
  if (yearsAgo > 0 && coins < then * (1 - falling)) status = 'bad';
  else if (trend === 'falling' || yearBalance < 0) status = 'watch';
  const top = (map) => Object.entries(map || {}).filter(([, value]) => num(value) > 0).sort((a, b) => b[1] - a[1]).map(([kind]) => kind);
  return {
    coins, then, yearsAgo, trend, status, yearBalance, falling: trend === 'falling' || yearBalance < 0,
    earned: num(trade.total.income), spent: num(trade.total.expense),
    topIncome: top(trade.total.incomeByKind)[0] || null, topExpense: top(trade.total.expenseByKind)[0] || null,
    spendShare: Math.round(100 * num(moneySettings(config).spendShare)),
  };
}

// What `town` pays a unit of `good` (`side` 'sell': its bid) or asks for it ('buy').
function priceAt(state, config, town, good, side) {
  return quote(config, town, good, 1, side, reputationOf(state, town));
}

// The goods the council sells now, most valuable first, each with the open town that pays best and how that price
// compares with what a unit is worth at home.
function sellFacts(state, config) {
  const towns = openTownsOf(state, config);
  const goods = (moneySettings(config).sell || []).map((good) => {
    const units = sellable(state, config, good);
    if (!(units > 0)) return null;
    let best = null;
    for (const town of towns) {
      const bid = priceAt(state, config, town, good, 'sell');
      if (!best || bid > best.price) best = { town, price: bid };
    }
    const home = homePrice(state, config, good);
    return { good, units, town: best ? best.town : null, price: best ? best.price : 0, ratio: best && home > 0 ? best.price / home : 0,
      value: units * (best ? best.price : 0) };
  }).filter(Boolean).sort((a, b) => b.value - a.value || a.good.localeCompare(b.good));
  const kept = (moneySettings(config).sell || []).filter((good) => !goods.some((entry) => entry.good === good));
  const keptNames = [...new Set(kept.map((good) => (RARE.includes(good) ? 'rare' : good)))];
  return { goods, kept: keptNames };
}

// The goods the council buys now, most wanted first, each with the open town that asks least.
function buyFacts(state, config) {
  const towns = openTownsOf(state, config);
  const money = moneySettings(config);
  return (money.buy || []).map((good) => {
    const units = shortfall(state, config, good);
    if (!(units > 0)) return null;
    let best = null;
    for (const town of towns) {
      const ask = priceAt(state, config, town, good, 'buy');
      if (!best || ask < best.price) best = { town, price: ask };
    }
    const home = homePrice(state, config, good);
    const months = good === 'food' ? num(money.buyFoodMonths) : good === 'provisions' ? num(money.buyProvisionsMonths) : 0;
    return { good, units, months, town: best ? best.town : null, price: best ? best.price : 0, cheap: Boolean(best) && best.price < home,
      value: units * home };
  }).filter(Boolean).sort((a, b) => b.value - a.value || a.good.localeCompare(b.good));
}

// The towns' news, most serious first: wars, brigands, famines, tolls, fairs, closed ways and factions that trust us.
// Each item: { kind, status, town, seasons, percent, faction }.
function newsFacts(state, config) {
  const news = [];
  const season = seasonOf(config, state.tick);
  const trust = num(panelSettings(config).trust_reputation, 0.5);
  for (const town of state.trade.towns) {
    const event = townEvent(config, town);
    if (event) {
      const seasons = Math.max(1, num(event.until) - season);
      const status = event.type === 'embargo' ? 'bad' : event.type === 'fair' ? 'good' : 'watch';
      news.push({ kind: event.type, status, town, seasons, percent: Math.round(num(event.extra) * 100) });
    } else if (isTownClosed(config, state, town)) {
      news.push({ kind: 'closed', status: 'watch', town });
    }
    if (caravansOn(config) && state.trade.caravans && brigandsChance(state, config, town) > 0) news.push({ kind: 'brigands', status: 'bad', town });
    if (town.factionId && reputationOf(state, town) >= trust) {
      const label = (((config.externalCamps || {}).factions || {})[town.factionId] || {}).label || town.factionId;
      news.push({ kind: 'trust', status: 'good', town, faction: String(label).replace(/ Encampment$/, '') });
    }
  }
  const order = { bad: 0, watch: 1, good: 2 };
  return news.sort((a, b) => order[a.status] - order[b.status] || a.town.days - b.town.days);
}

// The worst status of a list ('good' when it is empty).
function worstStatus(items) {
  if (items.some((item) => item.status === 'bad')) return 'bad';
  if (items.some((item) => item.status === 'watch')) return 'watch';
  return 'good';
}

// Goods traded with a town lately (the ledger's and the caravans' latest deals), most units first.
function recentGoods(state, town) {
  const sold = {};
  const bought = {};
  const add = (into, goods) => Object.entries(goods || {}).forEach(([good, units]) => {
    const key = RARE.includes(good) ? 'rare' : good;
    into[key] = (into[key] || 0) + num(units);
  });
  for (const entry of state.trade.ledger || []) {
    if (entry.town !== town.name) continue;
    add(sold, entry.sold);
    add(bought, entry.bought);
  }
  for (const entry of (state.trade.caravans && state.trade.caravans.log) || []) {
    if (entry.town !== town.name) continue;
    add(sold, entry.sold);
    add(bought, entry.bought);
  }
  const top = (map) => Object.entries(map).filter(([, units]) => units > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([good]) => good);
  return { sold: top(sold), bought: top(bought) };
}

// One town as the council deals with it: its way, its dealings lately and so far, its status and one thing worth
// knowing.
function townFacts(state, config, town, news) {
  const recent = recentGoods(state, town);
  const own = news.filter((item) => item.town.id === town.id);
  const merchant = state.merchant && state.merchant.phase && state.merchant.phase !== 'idle' && state.merchant.townId === town.id;
  let note = own.find((item) => item.status !== 'good') || own[0] || null;
  if (!note && merchant) note = { kind: 'merchant', status: 'good', town };
  if (!note) {
    const way = (townSettings(config).ways || {})[town.way] || {};
    if (Array.isArray(way.closed) && way.closed.length) note = { kind: 'closes', status: 'good', town, seasons: way.closed };
  }
  const traded = num(town.traded && town.traded.sold) + num(town.traded && town.traded.bought);
  const status = isTownClosed(config, state, town) || own.some((item) => item.status === 'bad') ? 'bad'
    : own.some((item) => item.status === 'watch') ? 'watch' : traded > 0 ? 'good' : 'quiet';
  return { town, recent, sold: num(town.traded && town.traded.sold), bought: num(town.traded && town.traded.bought), traded, status, note };
}

// The towns, the one the council trades with most first.
function townsByTrade(state, config) {
  const news = newsFacts(state, config);
  return state.trade.towns.map((town) => townFacts(state, config, town, news))
    .sort((a, b) => b.traded - a.traded || a.town.days - b.town.days || a.town.name.localeCompare(b.town.name));
}

// The year's books and the books since the founding.
function bookFacts(state, config) {
  const trade = state.trade;
  const year = trade.year;
  const top = (map) => Object.entries(map || {}).sort((a, b) => num(b[1].coins) - num(a[1].coins)).slice(0, 3).map(([good]) => good);
  return {
    income: sumOf(year.income), expense: sumOf(year.expense), sold: top(year.sold), bought: top(year.bought),
    earned: num(trade.total.income), spent: num(trade.total.expense), start: num(moneySettings(config).startPurse), coins: num(trade.coins),
    incomeByKind: Object.entries(trade.total.incomeByKind || {}).filter(([, value]) => num(value) > 0).sort((a, b) => b[1] - a[1]),
    expenseByKind: Object.entries(trade.total.expenseByKind || {}).filter(([, value]) => num(value) > 0).sort((a, b) => b[1] - a[1]),
    bestSold: top(trade.total.sold)[0] || null,
  };
}

module.exports = { RARE, bookFacts, buyFacts, newsFacts, panelSettings, sellFacts, townsByTrade, treasuryFacts, worstStatus };
