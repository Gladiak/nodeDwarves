'use strict';

// Trade for coin (`trade.money`, TRADE.md 5.1 and 5.4, the Merchants' stage 1): what the colony may sell (each
// good's stock above its floor: wood and stone above `keep.targets` times their stock target, provisions only while
// all the food in store (fresh and cured) stays above `keep.foodMonths` of the food need, beer above
// `keep.beerReserves` drinking reserves, iron and the rare minerals above a fixed amount and a share per dwarf;
// fresh food and water never; with `keep.upgrades` what the next upgrades take on top, E283), what it wants (a good of
// `buy` below its stock target; fresh food and provisions below `buyFoodMonths` and `buyProvisionsMonths` of all the
// food in store, E283), the home price thermometer,
// and the two traders: the visiting merchant, who buys at his town's price less his margin and sells at it plus his
// margin, one deal per call, the colony's shortest stock first (never above `buyMaxRatio` times its base price) and
// else its most valuable surplus; and the trade camps' deals at their faction's town's prices, the spread narrowed
// by the faction's reputation. Every coin goes through the treasury's books; a purchase the treasury cannot pay and
// a sale the town's purse cannot pay are cut to what can be paid. Draws only through the rare-food rule, from the
// caller's stream.

const { getRareFoodRule, isRareFoodWithheld } = require('./food_trade');
const { advanceTowns, isTownClosed, moneySettings, quote, townPrice, yearTicksOf } = require('./towns');
const { ensureTreasury, earn, recordDeal, rollYear, sampleHistory, spend } = require('./treasury');
const { nextUpgradeNeeds } = require('./upgrade_needs');
const { sheavesOf } = require('../land/threshing');
const { seedSettings, seedStock, seedWanted } = require('../land/seed_corn');
const { ownValue } = require('../../utils');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function population(state) {
  return Array.isArray(state.dwarves) ? state.dwarves.length : 0;
}

// A good's stock target: the map-scaled target plus its share per dwarf (the trade camps' target, without the
// contracts' and world events' boosts; `resources.js` is not imported, it sits above the camps).
function getStockpileTarget(state, config, good) {
  const resources = config.resources || {};
  const targets = state.resourceTargets || resources.targets || resources.stockpile || {};
  const perCapita = num(ownValue(resources.targetsPerCapita, good));
  return Math.max(0, num(ownValue(targets, good)) + perCapita * population(state));
}

// The stock the colony keeps of `good` before it sells any.
function sellFloor(state, config, good) {
  const keep = moneySettings(config).keep || {};
  let floor = num(ownValue(keep.fixed, good)) + num(ownValue(keep.perDwarf, good)) * population(state);
  const target = getStockpileTarget(state, config, good);
  if (target > 0) floor = Math.max(floor, target * num(keep.targets, 1.5));
  // What the next upgrades take stays home on top (E283): selling the iron and stone of the mines' next level slowed
  // the lode and the Age's end.
  const upgrades = num(keep.upgrades);
  if (upgrades > 0) floor += num(nextUpgradeNeeds(state, config)[good]) * upgrades;
  if (good === 'provisions') {
    // All the food in store, fresh and cured, keeps `foodMonths` of the need: the provisions above what the fresh
    // food leaves to reach it.
    const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
    const kept = need * yearTicksOf(config) * num(keep.foodMonths, 12) / 12;
    floor = Math.max(floor, kept - num(state.stockpile.food));
  }
  if (good === 'beer') {
    const consumption = config.consumption || {};
    const reserve = num(consumption.beerReserveBase) + num(consumption.beerReservePerCapita) * population(state);
    floor = Math.max(floor, reserve * num(keep.beerReserves, 2));
  }
  return floor;
}

// Units of `good` the colony may sell now.
function sellable(state, config, good) {
  if (!(moneySettings(config).sell || []).includes(good)) return 0;
  return Math.max(0, Math.floor(num(state.stockpile[good]) - sellFloor(state, config, good)));
}

// Units of `good` the colony wants (its stock target less its stock), for the goods it buys.
function shortfall(state, config, good) {
  const money = moneySettings(config);
  if (!(money.buy || []).includes(good)) return 0;
  // Food is bought only while all the food in store, fresh and cured, is below `buyFoodMonths` of the need (E283):
  // fresh food bought to its target while the cellars were full spoiled, and the provisions sold to pay for it.
  // Provisions, which keep, are bought while it is below `buyProvisionsMonths` (the barter camps' food the coin trade
  // replaced kept the stores fuller).
  const months = good === 'food' ? num(money.buyFoodMonths) : good === 'provisions' ? num(money.buyProvisionsMonths) : 0;
  if (months > 0) {
    const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
    if (!(need > 0)) return 0;
    const wanted = need * yearTicksOf(config) * months / 12;
    // Grain still in sheaves (threshing) is food the colony owns: it is not bought twice.
    return Math.max(0, Math.ceil(wanted - num(state.stockpile.food) - num(state.stockpile.provisions) - sheavesOf(state)));
  }
  const target = getStockpileTarget(state, config, good);
  return target > 0 ? Math.max(0, Math.ceil(target - num(state.stockpile[good]))) : 0;
}

// The home price of a good: its base times (its floor or target / its stock) to its elasticity, as a town's.
function homePrice(state, config, good) {
  const money = moneySettings(config);
  const base = num((money.base || {})[good]);
  const elasticity = num(ownValue(money.elasticity, good), num((money.elasticity || {}).default, 1));
  const target = getStockpileTarget(state, config, good);
  const reference = target > 0 ? target : sellFloor(state, config, good);
  const stock = Math.max(1e-6, num(state.stockpile[good]));
  const bounds = money.priceRatio || {};
  const ratio = reference > 0 ? Math.pow(reference / stock, elasticity) : num(bounds.min, 0.3);
  return base * Math.min(num(bounds.max, 6), Math.max(num(bounds.min, 0.3), ratio));
}

// A faction's reputation with the colony (the contracts' books), -1..1.
// With the towns' events on (the Merchants' stage 4) a town's goodwill (a famine answered or refused) adds to it.
// (`town.goodwill`, kept only while the events are on: `trade_risks.js` clears it when they are turned off).
function reputationOf(state, town) {
  if (!town) return 0;
  const reputations = state.contracts && state.contracts.reputations;
  const faction = town.factionId && reputations ? num(reputations[town.factionId]) : 0;
  return Math.max(-1, Math.min(1, faction + num(town.goodwill)));
}

// Sell up to `amount` of `good` to `town` for `kind`, cut to what its purse pays; the units and coins sold. With
// `options.from` (a caravan's cargo) the goods come from there instead of the stores, and with `options.floor` the
// lot is cut to one whose unit price stays at or above it.
function sellToTown(state, config, town, good, amount, kind, margin = 0, options = {}) {
  const from = options.from || null;
  const have = from ? num(from[good]) : sellable(state, config, good);
  let units = Math.max(0, Math.floor(Math.min(amount, have)));
  if (units <= 0) return null;
  const unitPrice = (lot) => quote(config, town, good, lot, 'sell', reputationOf(state, town)) * (1 - margin);
  const floor = num(options.floor);
  while (units > 0 && (unitPrice(units) * units > town.purse || (floor > 0 && unitPrice(units) < floor))) units = Math.floor(units * 0.75);
  if (units <= 0) return null;
  const coins = unitPrice(units) * units;
  if (from) from[good] = num(from[good]) - units;
  else state.stockpile[good] = num(state.stockpile[good]) - units;
  town.stock[good] = num(town.stock[good]) + units;
  town.purse -= coins;
  town.traded.sold += coins;
  earn(state, kind, good, units, coins);
  return { good, units, coins };
}

// Buy up to `amount` of `good` from `town` for `kind`, cut to what the town holds, to `spendShare` of the treasury
// (the council never empties it on one deal) and to a lot whose unit price stays within `buyMaxRatio` times the
// good's base price; the units and coins paid. With `options.into` (a caravan's cargo) the goods go there instead of
// the stores; `options.factor` multiplies the price and `options.priceCap` replaces the cap (the ruinous purchases
// of rare minerals, `trade.spending`).
function buyFromTown(state, config, town, good, amount, kind, margin = 0, options = {}) {
  const money = moneySettings(config);
  const coinsLeft = num(state.trade.coins) * Math.min(1, Math.max(0, num(options.spendShare, num(money.spendShare, 1))));
  const priceCap = options.priceCap !== undefined ? num(options.priceCap) : num((money.base || {})[good]) * num(money.buyMaxRatio, 2);
  const factor = options.factor !== undefined ? num(options.factor, 1) : 1;
  let units = Math.max(0, Math.floor(Math.min(amount, num(town.stock[good]) * 0.9)));
  const unitPrice = (lot) => quote(config, town, good, lot, 'buy', reputationOf(state, town)) * (1 + margin) * factor;
  while (units > 0 && (unitPrice(units) * units > coinsLeft || unitPrice(units) > priceCap)) units = Math.floor(units * 0.75);
  if (units <= 0) return null;
  const coins = unitPrice(units) * units;
  if (!spend(state, kind, good, units, coins)) return null;
  if (options.into) options.into[good] = num(options.into[good]) + units;
  else state.stockpile[good] = num(state.stockpile[good]) + units;
  town.stock[good] = Math.max(0, num(town.stock[good]) - units);
  town.purse += coins;
  town.traded.bought += coins;
  return { good, units, coins };
}

// The open towns, nearest first.
function openTowns(state, config) {
  return (state.trade ? state.trade.towns : []).filter((town) => !isTownClosed(config, state, town))
    .sort((a, b) => a.days - b.days);
}

// The town a merchant entering from `side` comes from: the nearest open town on that side, else the nearest open.
function townForSide(state, config, side) {
  const open = openTowns(state, config);
  return open.find((town) => town.side === side) || open[0] || null;
}

// The town of a camp's faction, else the nearest open town.
function townForFaction(state, config, factionId) {
  const open = openTowns(state, config);
  return open.find((town) => town.factionId === factionId) || open[0] || null;
}

// The goods below their target, the shortest first, without those the rare-food rule withholds this time.
function wantedGoods(state, config) {
  const rule = getRareFoodRule(config);
  return (moneySettings(config).buy || [])
    .map((good) => ({ good, short: shortfall(state, config, good), ratio: num(state.stockpile[good]) / Math.max(1, getStockpileTarget(state, config, good)) }))
    .filter((entry) => entry.short > 0)
    .sort((a, b) => a.ratio - b.ratio)
    .filter((entry) => !isRareFoodWithheld(rule, entry.good));
}

// The surplus good worth the most at `town` for a lot of at most `lot` units.
function bestSale(state, config, town, lot) {
  let best = null;
  for (const good of moneySettings(config).sell || []) {
    const units = Math.min(lot, sellable(state, config, good));
    if (units <= 0) continue;
    const value = quote(config, town, good, units, 'sell', reputationOf(state, town)) * units;
    if (!best || value > best.value) best = { good, units, value };
  }
  return best;
}

// One merchant deal at his town's prices: buy the shortest good the treasury can pay, else sell the most valuable
// surplus; the deal or null.
function merchantCoinDeal(state, config, town) {
  if (!state.trade || !town) return null;
  const settings = moneySettings(config).merchant || {};
  const margin = num(settings.margin, 0.15);
  const lot = Math.max(1, Math.floor(num(settings.lotMax, 60)));
  // STRUGGLE.md 4.11: a colony that ate its seed buys it back before anything else.
  const seedRules = seedSettings(config);
  const missing = seedWanted(state, seedRules);
  if (missing > 0) {
    const bag = {};
    const bought = buyFromTown(state, config, town, 'food', Math.min(lot, missing), 'merchant', margin, { spendShare: seedRules.buyShare, into: bag });
    if (bought) {
      state.agriculture.seed = seedStock(state, seedRules) + bag.food;
      return { bought };
    }
  }
  for (const want of wantedGoods(state, config)) {
    const bought = buyFromTown(state, config, town, want.good, Math.min(lot, want.short), 'merchant', margin);
    if (bought) return { bought };
  }
  const sale = bestSale(state, config, town, lot);
  const sold = sale ? sellToTown(state, config, town, sale.good, sale.units, 'merchant', margin) : null;
  return sold ? { sold } : null;
}

// A trade camp's deal at its faction's town: sell the most valuable surplus and buy the shortest good, each a lot
// of `amount` units at most; null when neither can be made. The coins and the goods sold are settled at once;
// the goods bought are handed back for the camp's caravan to carry (or to add at once).
function campCoinDeal(state, config, factionId, amount) {
  if (!state.trade) return null;
  const town = townForFaction(state, config, factionId);
  if (!town) return null;
  const lot = Math.max(1, Math.floor(amount * num((moneySettings(config).camps || {}).lotScale, 1)));
  const sale = bestSale(state, config, town, lot);
  const sold = sale ? sellToTown(state, config, town, sale.good, sale.units, 'camps') : null;
  let bought = null;
  for (const want of wantedGoods(state, config)) {
    bought = buyFromTown(state, config, town, want.good, Math.min(lot, want.short), 'camps', 0);
    if (bought) {
      // The caravan carries the goods: take them back off the store until it arrives.
      state.stockpile[want.good] = num(state.stockpile[want.good]) - bought.units;
      break;
    }
  }
  if (!sold && !bought) return null;
  recordDeal(state, config, { who: 'camps', town: town.name, sold: sold ? { [sold.good]: sold.units } : {},
    bought: bought ? { [bought.good]: bought.units } : {}, coins: Math.round((sold ? sold.coins : 0) - (bought ? bought.coins : 0)) });
  return { town, sold, bought };
}

// The trade's tick, with money on: the treasury and the towns created on the first tick, the year's books turned,
// the towns advanced and the treasury sampled at each season's end.
function updateTrade(state, config) {
  if (moneySettings(config).enabled !== true) return;
  ensureTreasury(state, config);
  rollYear(state, config);
  advanceTowns(config, state, state.trade.towns);
  sampleHistory(state, config);
}

module.exports = {
  buyFromTown, campCoinDeal, getStockpileTarget, homePrice, merchantCoinDeal, openTowns, reputationOf, sellFloor, sellToTown, sellable,
  shortfall, townForFaction, townForSide, townPrice, updateTrade,
};
