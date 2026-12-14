'use strict';

// The towns beyond the map's edge (`trade.towns`, TRADE.md 5.3, the Merchants' stage 1): a few market towns drawn
// from the world's seed, each beyond one side of the map along its way (a road, a pass, a river or the sea), of a
// kind (forest, mountain, river, plains, port) that makes some goods cheaply and lacks others. A town is a few
// numbers per good, as a realm's neighbour is (`modes/kingdoms/neighbour.js`): a stock that its makers fill and its
// buyers empty, regulated towards the stock it wants (`bufferTicks` of its demand), so a town drifts back to its
// own balance after the colony buys or sells. A good's price is its base times (wanted stock / stock) to the
// good's elasticity (King's law for staples), within the price ratio's bounds, so selling floods a market and
// buying empties it. Each town buys within a purse that fills over the year. Pure on the world seed, the
// colony's season and climate and the trades made: its own integer generator, never `Math.random`.

const { getClimateIndex } = require('../land/climate');
const { ownValue } = require('../../utils');

const SIDES = ['north', 'east', 'south', 'west'];

// Small deterministic generator for the draw of the towns (mulberry32 over the world seed).
function townRandom(seed) {
  let t = (Number(seed) ^ 0x7a3d51c9) >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// The money settings (`trade.money`) and the towns' (`trade.towns`).
function moneySettings(config) {
  return (config && config.trade && config.trade.money) || {};
}

function townSettings(config) {
  return (config && config.trade && config.trade.towns) || {};
}

function isMoneyOn(config) {
  return moneySettings(config).enabled === true;
}

function yearTicksOf(config) {
  const seasons = (config && config.seasons) || {};
  return Math.max(1, num(seasons.durationTicks, 200)) * Math.max(1, (seasons.order || []).length || 4);
}

// The side of the map whose border holds the most sea, or null on a world without sea.
function seaSide(state) {
  const terrain = state && state.terrain;
  const types = terrain && terrain.types;
  if (!Array.isArray(types) || !types.length) return null;
  const height = types.length;
  const width = types[0].length;
  const counts = { north: 0, east: 0, south: 0, west: 0 };
  for (let x = 0; x < width; x += 1) {
    if (types[0][x] === 'sea') counts.north += 1;
    if (types[height - 1][x] === 'sea') counts.south += 1;
  }
  for (let y = 0; y < height; y += 1) {
    if (types[y][0] === 'sea') counts.west += 1;
    if (types[y][width - 1] === 'sea') counts.east += 1;
  }
  const best = SIDES.reduce((a, b) => (counts[b] > counts[a] ? b : a));
  return counts[best] > 0 ? best : null;
}

// The goods a town trades and the rare ones (no stock target in the colony, every good but the staples and
// materials the kinds name).
function goodsOf(config) {
  return Array.isArray(moneySettings(config).goods) ? moneySettings(config).goods : [];
}

function isRareGood(config, good) {
  return num((config.trade.towns.demandPerTick || {})[good], 1) < 0.1;
}

// What a town of `kind` makes of `good` against what it uses (1 balance; the kinds name their goods, rare
// minerals default to `rareMake`).
function makeFactor(config, kind, good) {
  const settings = townSettings(config);
  const make = (settings.kinds && settings.kinds[kind] && settings.kinds[kind].make) || {};
  const factor = ownValue(make, good);
  if (factor !== undefined && Number.isFinite(Number(factor))) return Number(factor);
  return isRareGood(config, good) ? num(settings.rareMake, 1) : 1;
}

// The stock a town wants of `good`: `bufferTicks` of its demand.
function wantedStock(config, town, good) {
  const settings = townSettings(config);
  return num((settings.demandPerTick || {})[good]) * town.size * Math.max(1, num(settings.bufferTicks, 200));
}

// Draw the towns of a world from its seed: kinds in order of the draw (a port only on a world with sea, beyond the
// sea's side), names without repetition, sides, ways and days, sizes; stocks start at their balance.
function drawTowns(config, state) {
  const settings = townSettings(config);
  const random = townRandom(state && state.terrain ? state.terrain.seed : 0);
  const sea = seaSide(state);
  const kinds = Object.keys(settings.kinds || {}).filter((kind) => kind !== 'port' || sea);
  const names = [...(settings.names || [])];
  const count = Math.max(1, Math.min(names.length, Math.floor(num(settings.count, 5))));
  const towns = [];
  for (let i = 0; i < count; i += 1) {
    // Every kind once while there are kinds left, then any.
    const left = kinds.filter((entry) => !towns.some((town) => town.kind === entry));
    const pool = left.length ? left : kinds;
    const chosen = pool[Math.floor(random() * pool.length)];
    const name = names.splice(Math.floor(random() * names.length), 1)[0];
    const way = settings.kinds[chosen].way;
    const side = chosen === 'port' ? sea : SIDES[Math.floor(random() * SIDES.length)];
    const dayRange = (settings.ways[way] && settings.ways[way].days) || [3, 7];
    const days = dayRange[0] + Math.floor(random() * (dayRange[1] - dayRange[0] + 1));
    const [low, high] = settings.size || [1, 1];
    const size = Math.round((low + (high - low) * random()) * 100) / 100;
    const town = { id: `town_${i + 1}`, name, kind: chosen, side, way, days, size, stock: {}, purse: 0, traded: { sold: 0, bought: 0 } };
    for (const good of goodsOf(config)) town.stock[good] = Math.round(balanceStock(config, town, good) * 100) / 100;
    town.purse = num(settings.purseYear) * size;
    towns.push(town);
  }
  return towns;
}

// The stock where a town's makers and buyers balance: the regulation's ratio times the kind's make factor is 1.
function balanceStock(config, town, good) {
  const { gain, min, max } = townSettings(config).regulation || { gain: 2, min: 0.2, max: 3 };
  const factor = makeFactor(config, town.kind, good);
  const ratio = Math.min(max, Math.max(min, 1 / Math.max(1e-6, factor)));
  const gap = (ratio - 1) / Math.max(1e-6, gain);
  return Math.max(0, wantedStock(config, town, good) * (1 - gap));
}

// A town's event in force (`trade.townEvents`, the Merchants' stage 4: a toll raised, an embargo, a famine, a fair),
// or null; none with the switch off, whatever a save holds.
function townEvent(config, town) {
  const events = config && config.trade && config.trade.townEvents;
  if (!events || events.enabled !== true || !town || !town.event) return null;
  return town.event;
}

// Whether a town's way is closed in the current season (passes and the sea in winter, or a war's embargo).
function isTownClosed(config, state, town) {
  const event = townEvent(config, town);
  if (event && event.type === 'embargo') return true;
  const way = townSettings(config).ways[town.way] || {};
  const season = state && state.season ? state.season.name : null;
  return Array.isArray(way.closed) && way.closed.includes(season);
}

// A good's middle price in a town: its base times (wanted / stock) to its elasticity, within the bounds.
function townPrice(config, town, good, stock = town.stock[good]) {
  const money = moneySettings(config);
  const base = num((money.base || {})[good]);
  const elasticity = num(ownValue(money.elasticity, good), num((money.elasticity || {}).default, 1));
  const event = townEvent(config, town);
  // A fair's crowds want more of every good, so it pays more.
  const fair = event && event.type === 'fair' ? Number(config.trade.townEvents.fair.demand) : 1;
  const wanted = wantedStock(config, town, good) * fair;
  const bounds = money.priceRatio || { min: 0.3, max: 6 };
  const ratio = wanted > 0 ? Math.pow(wanted / Math.max(1e-6, stock), elasticity) : 1;
  return base * Math.min(num(bounds.max, 6), Math.max(num(bounds.min, 0.3), ratio));
}

// The colony's price for `amount` of a good the town buys (`side` 'sell') or sells (`side` 'buy'): the mean of the
// middle price before and after the lot, less or plus half the spread (narrowed by reputation).
function quote(config, town, good, amount, side, reputation = 0) {
  const money = moneySettings(config);
  const stock = Number(town.stock[good] || 0);
  const after = side === 'sell' ? stock + amount : Math.max(1e-6, stock - amount);
  const middle = (townPrice(config, town, good, stock) + townPrice(config, town, good, after)) / 2;
  const spread = num(money.spread, 0.12) * (1 - num(money.reputationSpread, 0.5) * Math.max(-1, Math.min(1, reputation)));
  return middle * (side === 'sell' ? 1 - spread / 2 : 1 + spread / 2);
}

// Advance the towns every `updateEveryTicks`: each good's makers fill and buyers empty its stock (the makers'
// output regulated towards the wanted stock, by the season for the staples and the colony's climate for food),
// and each purse fills by the year's share.
function advanceTowns(config, state, towns) {
  const settings = townSettings(config);
  const every = Math.max(1, Math.floor(num(settings.updateEveryTicks, 10)));
  if (Number(state.tick || 0) % every) return;
  const seasonName = state.season ? state.season.name : null;
  const modifiers = (config.seasons && config.seasons.modifiers) || {};
  const yields = Object.values(modifiers).map((entry) => num(entry.gatherYield, 1));
  const meanYield = yields.reduce((sum, value) => sum + value, 0) / Math.max(1, yields.length);
  const seasonal = new Set(settings.seasonal || []);
  const climate = getClimateIndex(state);
  const { gain, min, max } = settings.regulation;
  const share = every / yearTicksOf(config);
  for (const town of towns) {
    // A famine: the town's fields fail, its makers of the famine's goods make a share of their output.
    const event = townEvent(config, town);
    const famine = event && event.type === 'famine' ? config.trade.townEvents.famine : null;
    for (const good of goodsOf(config)) {
      const demand = num((settings.demandPerTick || {})[good]) * town.size;
      const wanted = wantedStock(config, town, good);
      const stock = Number(town.stock[good] || 0);
      const gap = wanted > 0 ? (wanted - stock) / wanted : 0;
      const ratio = Math.min(max, Math.max(min, 1 + gain * gap));
      const season = seasonal.has(good) && seasonName ? num((modifiers[seasonName] || {}).gatherYield, 1) / meanYield : 1;
      const weather = good === 'food' ? num(climate, 1) : 1;
      const failed = famine && famine.goods.includes(good) ? Number(famine.make) : 1;
      const made = demand * ratio * makeFactor(config, town.kind, good) * season * weather * failed;
      town.stock[good] = Math.max(0, stock + (made - demand) * every);
    }
    const purseYear = num(settings.purseYear) * town.size;
    town.purse = Math.min(purseYear, Number(town.purse || 0) + purseYear * share);
  }
}

module.exports = {
  advanceTowns, drawTowns, isMoneyOn, isRareGood, isTownClosed, moneySettings, quote, seaSide, townEvent, townPrice,
  townSettings, wantedStock, yearTicksOf,
};
