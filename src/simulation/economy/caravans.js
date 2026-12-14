'use strict';

// The colony's caravans and ships (`trade.caravans`, TRADE.md 5.5-5.6, the Merchants' stage 2; with money on): a
// trading post built once by the main village's road (a task like the hospital's), then caravans of carriers, each
// leading a pack animal, sent by the council to the towns beyond the map's edge, and trading ships sailed from a
// jetty to the port towns. The council's routes (`planRoutes`, every `routesEveryTicks`): each good the colony may
// sell goes to the open town paying the most for it after the toll, if that beats its home price by `minPremium`;
// each good it lacks is bought where it is cheapest, within the stage 1 price cap. A caravan leaves (every
// `dispatch.everyTicks`) for the route worth most once it is worth `minProfit`, while the colony is safe (no levy,
// food and water stores at `dispatch.foodMonths` and `waterMonths`) and has idle able adults to spare (never
// `excludeCastes`, the elders or the home reserve): its carriers leave the map like the guild's parties (counted at
// work), walk the trade road to the map's edge (`trade_roads.js`, at most `mapTicksMax` ticks), travel the town's
// days, trade there for `marketTicks` (sales at the town's price less the toll, cut to a fair price when the house
// keeps a Kontor there, the rest left in it; purchases into the cargo) and come home the same way. Robbers may
// strike on the road (`robbery`: a chance each way, higher with raider camps, cut by the house's escort; a share of
// the cargo lost and each carrier's life at risk, the avoidable cause `trade`); a ship may be lost at sea
// (`ships.lossChance`, raised in a storm) with its crew and cargo. A levy turns the caravans on their way out back
// home. Draws only from its own stream (the caller's `inStream`).

const { registerTaskProvider } = require('./v2_tasks');
const { createStructure, getVillageCenter, isBuildableCell } = require('./structures');
const { hasInputs, consumeInputs } = require('./resources');
const { recordDeaths } = require('../people/deaths');
const { canWork } = require('../people/life_stages');
const { levyActive } = require('../people/castes');
const { clearDeadSocialLinks } = require('../culture/social_drama');
const { resolveDwarfIdentity } = require('../../identity/dwarf_identity');
const { buildSecondaryActor, buildSettlementActor, emitSecondaryEvent } = require('../narrative/secondary_events');
const { buyFromTown, homePrice, reputationOf, sellToTown, sellable, shortfall } = require('./coin_trade');
const { isTownClosed, moneySettings, quote, seaSide, townEvent, townSettings } = require('./towns');
const { recordDeal } = require('./treasury');
const { tradeRoad } = require('./trade_roads');
const { addPoints, foundHouse, houseEffects, tellStory } = require('./merchant_house');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function caravanSettings(config) {
  return (config && config.trade && config.trade.caravans) || {};
}

// Whether the caravans run: money and caravans on.
function caravansOn(config) {
  return moneySettings(config).enabled === true && caravanSettings(config).enabled === true;
}

function ensureCaravans(state) {
  const trade = state.trade;
  if (!trade.caravans) {
    trade.caravans = {
      planned: null,
      active: [],
      ships: [],
      shipsBuilt: 0,
      nextId: 1,
      routes: [],
      stats: { trips: 0, voyages: 0, robbed: 0, lost: 0, deaths: 0, recalled: 0, sold: 0, bought: 0 },
      log: [],
    };
  }
  return trade.caravans;
}

function tradingPost(state) {
  return (state.structures || []).find((structure) => structure && structure.type === 'trading_post') || null;
}

// The jetty nearest the trading post (or the village centre), or null.
function shipJetty(state) {
  const post = tradingPost(state);
  const jetties = (state.structures || []).filter((structure) => structure && structure.type === 'jetty');
  if (!jetties.length) return null;
  const from = post || jetties[0];
  return jetties.reduce((best, jetty) => (Math.abs(jetty.x - from.x) + Math.abs(jetty.y - from.y)
    < Math.abs(best.x - from.x) + Math.abs(best.y - from.y) ? jetty : best));
}

function roadAt(state, x, y) {
  const roads = state.roads && state.roads.types;
  return Boolean(roads && roads[y] && roads[y][x]);
}

// The trading post's site: the buildable, non-fertile cell 2 to `siteRadius` steps from the main village's centre
// nearest to it, a cell beside a road first.
function planPost(state, config, runtime, settings) {
  const caravans = ensureCaravans(state);
  if (tradingPost(state)) {
    caravans.planned = null;
    return;
  }
  if ((state.dwarves || []).length < num(settings.post.minPopulation, 40)) return;
  if (caravans.planned && isBuildableCell(state, runtime, caravans.planned.x, caravans.planned.y)) return;
  caravans.planned = null;
  const center = getVillageCenter(state, runtime);
  if (!center) return;
  const radius = Math.floor(num(settings.post.siteRadius, 10));
  let best = null;
  let bestScore = Infinity;
  for (let y = center.y - radius; y <= center.y + radius; y += 1) {
    for (let x = center.x - radius; x <= center.x + radius; x += 1) {
      const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
      if (distance < 2 || distance > radius) continue;
      const type = state.terrain && state.terrain.types[y] && state.terrain.types[y][x];
      if (!type || type === 'fertile') continue;
      const byRoad = roadAt(state, x + 1, y) || roadAt(state, x - 1, y) || roadAt(state, x, y + 1) || roadAt(state, x, y - 1);
      const score = distance + (byRoad ? 0 : radius);
      if (score >= bestScore || !isBuildableCell(state, runtime, x, y)) continue;
      best = { x, y };
      bestScore = score;
    }
  }
  caravans.planned = best;
}

registerTaskProvider({
  name: 'trading_post',
  demand(state, config) {
    if (!caravansOn(config) || !state.trade || !state.trade.caravans || !state.trade.caravans.planned) return [];
    const settings = caravanSettings(config);
    const cost = settings.post.buildCost || {};
    if (Object.keys(cost).length && !hasInputs(state.stockpile, cost)) return [];
    const site = state.trade.caravans.planned;
    return [{ key: `trading_post:${site.x},${site.y}`, target: site, workTicks: Math.max(1, num(settings.post.buildTicks, 120)), priority: 1, data: { site } }];
  },
  resolve(state, config, job) {
    const planned = state.trade && state.trade.caravans && state.trade.caravans.planned;
    const { site } = job.data;
    return planned && planned.x === site.x && planned.y === site.y ? site : null;
  },
  complete(state, config, job) {
    const caravans = state.trade && state.trade.caravans;
    const { site } = job.data;
    if (!caravans || tradingPost(state) || (state.structures || []).some((s) => s.x === site.x && s.y === site.y)) {
      if (caravans) caravans.planned = null;
      return;
    }
    const cost = caravanSettings(config).post.buildCost || {};
    if (Object.keys(cost).length) {
      if (!hasInputs(state.stockpile, cost)) return;
      consumeInputs(state.stockpile, cost);
    }
    caravans.planned = null;
    const post = createStructure(state, config, 'trading_post', site.x, site.y);
    state.structures.push(post);
    emitTradeEvent(state, config, 'post_built', 'Trading post raised by the village road', post);
  },
});

// The margins a caravan trades at: sales lose the toll (cut by the house's leagues) and gain the house's better
// spread; purchases gain the spread. A town that raised its toll (`trade.townEvents.toll`, the Merchants' stage 4)
// adds its rise to the toll.
function margins(state, config, town = null) {
  const settings = caravanSettings(config);
  const effects = houseEffects(state, config);
  const event = townEvent(config, town);
  const toll = num(settings.toll) + (event && event.type === 'toll' ? num(event.extra) : 0);
  return {
    sell: toll * (1 - effects.tollCut) - effects.spreadCut,
    buy: -effects.spreadCut,
  };
}

// The brigands' extra robbery chance on one leg to `town` (`trade.wealthRaids.brigands`, the Merchants' stage 4:
// a band settled on the busiest road), cut by the house's escort; 0 elsewhere or with the switch off.
function brigandsChance(state, config, town) {
  const wealth = config.trade && config.trade.wealthRaids;
  const brigands = state.trade && state.trade.risks && state.trade.risks.brigands;
  if (!wealth || wealth.enabled !== true || !brigands || !town || brigands.townId !== town.id) return 0;
  return num(wealth.brigands.extra) * houseEffects(state, config).escort / 2;
}

// Whether a ship may sail now: ships on, allowed by the house, a jetty to sail from.
function shipsAllowed(state, config) {
  const ships = caravanSettings(config).ships || {};
  return ships.enabled === true && houseEffects(state, config).ships && Boolean(shipJetty(state));
}

// How the colony reaches a town: 'ship' by sea, 'land' on its trade road, or null (no way open from here).
function wayTo(state, config, town, post) {
  if (town.way === 'sea') return shipsAllowed(state, config) ? 'ship' : null;
  return post && tradeRoad(state, config, post, town.side).length ? 'land' : null;
}

function carrierLoad(settings) {
  const carriers = settings.carriers || {};
  return Math.max(1, num(carriers.load, 25) + num(carriers.animalLoad, 25));
}

// The most a trip of `mode` carries.
function tripCapacity(settings, mode) {
  if (mode === 'ship') return Math.max(1, num((settings.ships || {}).capacity, 400));
  return carrierLoad(settings) * Math.max(1, Math.floor(num((settings.carriers || {}).max, 8)));
}

// The council's routes: for each town its way, whether it is open, and its orders (the goods to sell there, at the
// unit price after the toll, and the goods to buy there) with the trip's expected worth.
function planRoutes(state, config) {
  const settings = caravanSettings(config);
  const caravans = ensureCaravans(state);
  const post = tradingPost(state);
  const money = moneySettings(config);
  const premium = Math.max(0, num(settings.minPremium, 1.1));
  const towns = state.trade.towns.map((town) => ({ town, mode: wayTo(state, config, town, post), open: !isTownClosed(config, state, town) }));
  const usable = towns.filter((entry) => entry.mode && entry.open);
  const orders = new Map(towns.map((entry) => [entry.town.id, { sell: [], buy: [] }]));
  for (const good of money.sell || []) {
    const units = sellable(state, config, good);
    if (units <= 0) continue;
    const home = homePrice(state, config, good);
    let best = null;
    for (const entry of usable) {
      const lot = Math.min(units, tripCapacity(settings, entry.mode));
      const price = quote(config, entry.town, good, lot, 'sell', reputationOf(state, entry.town)) * (1 - margins(state, config, entry.town).sell);
      if (price >= home * premium && (!best || price > best.price)) best = { entry, price, lot };
    }
    if (best) orders.get(best.entry.town.id).sell.push({ good, units: best.lot, price: best.price });
  }
  for (const good of money.buy || []) {
    const units = shortfall(state, config, good);
    if (units <= 0) continue;
    const cap = num((money.base || {})[good]) * num(money.buyMaxRatio, 2);
    let best = null;
    for (const entry of usable) {
      const lot = Math.min(units, tripCapacity(settings, entry.mode));
      const price = quote(config, entry.town, good, lot, 'buy', reputationOf(state, entry.town)) * (1 + margins(state, config, entry.town).buy);
      if (price <= cap && (!best || price < best.price)) best = { entry, price, lot };
    }
    if (best) orders.get(best.entry.town.id).buy.push({ good, units: best.lot, price: best.price });
  }
  caravans.routes = towns.map((entry) => {
    const order = orders.get(entry.town.id);
    const capacity = entry.mode ? tripCapacity(settings, entry.mode) : 0;
    let room = capacity;
    let worth = 0;
    for (const sale of [...order.sell].sort((a, b) => b.price - a.price)) {
      const units = Math.min(sale.units, room);
      room -= units;
      worth += units * sale.price;
    }
    for (const want of order.buy) worth += Math.max(0, homePrice(state, config, want.good) - want.price) * want.units;
    // Brigands on the road: the council counts the share of the cargo they may take on the two legs.
    const brigands = entry.mode === 'land' ? brigandsChance(state, config, entry.town) : 0;
    if (brigands > 0) worth *= 1 - Math.min(1, 2 * brigands * num((settings.robbery || {}).cargoShare));
    return { townId: entry.town.id, mode: entry.mode, open: entry.open, sell: order.sell, buy: order.buy, worth: Math.round(worth) };
  });
}

// Idle able adults the caravans may take, in id order.
function carrierPool(state, config, settings) {
  const carriers = settings.carriers || {};
  const excluded = new Set(carriers.excludeCastes || []);
  return (state.dwarves || []).filter((dwarf) => !dwarf.job && !dwarf.guildPartyId && !dwarf.tradeCaravanId && canWork(dwarf, config)
    && !(carriers.excludeElders && dwarf.lifeStage === 'elder') && !excluded.has(String(dwarf.caste || '')));
}

// Months of food and drink in store (provisions counted, beer at its thirst relief), as the guild reads them.
function storeMonths(state, config) {
  const need = (state.production && state.production.needPerTick) || {};
  const stock = state.stockpile || {};
  const seasons = config.seasons || {};
  const month = Math.max(1, num(seasons.durationTicks, 200)) * Math.max(1, (seasons.order || []).length || 4) / 12;
  const consumption = config.consumption || {};
  const beerAsWater = Math.max(0, num(consumption.beerRelief, 0.5)) / Math.max(1e-6, num(consumption.waterRelief, 0.35));
  const food = num(stock.food) + num(stock.provisions);
  const drink = num(stock.water) + num(stock.beer) * beerAsWater;
  return {
    food: num(need.food) > 0 ? food / (num(need.food) * month) : 99,
    water: num(need.water) > 0 ? drink / (num(need.water) * month) : 99,
  };
}

// Why no caravan may leave now, or null.
function holdReason(state, config, settings) {
  if (levyActive(state, config)) return 'levy';
  if (state.raid && state.raid.active) return 'raid';
  const months = storeMonths(state, config);
  const dispatch = settings.dispatch || {};
  if (months.food < num(dispatch.foodMonths, 6)) return 'food';
  if (months.water < num(dispatch.waterMonths, 3)) return 'water';
  // Robbers on the roads (E283): no caravan leaves while a leg's robbery chance is above `dispatch.maxRobbery`
  // (a raider camp standing), so the carriers' lives are not staked on the trade.
  const maxRobbery = num(dispatch.maxRobbery, 1);
  if (maxRobbery < 1 && robberyChance(state, config, settings) > maxRobbery) return 'robbers';
  return null;
}

function townById(state, id) {
  return state.trade.towns.find((town) => town.id === id) || null;
}

function goodsText(goods) {
  return Object.entries(goods).filter(([, units]) => units > 0).map(([good, units]) => `${Math.round(units)} ${good}`).join(', ');
}

// One trade event (`trade.<type>`) in the Event Log.
function emitTradeEvent(state, config, type, message, place) {
  return emitSecondaryEvent(state, config, {
    type: `trade.${type}`,
    category: 'diplomacy',
    message,
    actors: [buildSecondaryActor('caravan', 'colony_caravans', 'primary', 'Colony caravans'), buildSettlementActor('secondary')],
    location: place && Number.isFinite(place.x) ? { scope: 'surface', x: place.x, y: place.y, label: 'Trading post' } : { scope: 'world' },
    causes: [{ kind: 'state', ref: 'trade.caravans', metric: 'event', value: type }],
    consequences: [{ kind: 'status', targetKind: 'caravan', targetId: 'colony_caravans', metric: 'trade', value: type, unit: null }],
    source: 'trade',
    tags: ['trade', type],
  });
}

// A ship of the colony free to sail, built when none is (its wood from the stores), or null.
function freeShip(state, config, settings) {
  const caravans = ensureCaravans(state);
  const sailing = new Set(caravans.active.filter((entry) => entry.shipId).map((entry) => entry.shipId));
  const idle = caravans.ships.find((ship) => !sailing.has(ship.id));
  if (idle) return idle;
  if (caravans.ships.length) return null;
  const ships = settings.ships || {};
  const cost = ships.buildCost || {};
  if (Object.keys(cost).length && !Object.entries(cost).every(([good, units]) => num(state.stockpile[good]) >= num(units) * 2)) return null;
  consumeInputs(state.stockpile, cost);
  const names = Array.isArray(ships.names) && ships.names.length ? ships.names : ['Gull'];
  const jetty = shipJetty(state);
  const ship = { id: `ship_${caravans.shipsBuilt + 1}`, name: names[caravans.shipsBuilt % names.length], jettyId: jetty ? jetty.id : null };
  caravans.shipsBuilt += 1;
  caravans.ships.push(ship);
  tellStory(state, config, 'ship', { name: ship.name });
  emitTradeEvent(state, config, 'ship_launched', `Trading ship ${ship.name} launched at the jetty`, jetty);
  return ship;
}

// Send the best route's caravan or ship when it is worth it and the colony can spare the hands.
function dispatch(state, config, settings) {
  const caravans = ensureCaravans(state);
  const post = tradingPost(state);
  if (!post || caravans.active.length >= houseEffects(state, config).maxActive || holdReason(state, config, settings)) return;
  const busy = new Set(caravans.active.map((entry) => entry.townId));
  const candidates = caravans.routes
    .filter((route) => route.mode && route.open && !busy.has(route.townId) && route.worth >= num((settings.dispatch || {}).minProfit, 400))
    .sort((a, b) => b.worth - a.worth || a.townId.localeCompare(b.townId));
  if (!candidates.length) return;
  const carriers = settings.carriers || {};
  const pool = carrierPool(state, config, settings);
  // The home reserve, as the guild keeps it: a share of the able adults stays idle at home, whatever their caste.
  const ableAdults = (state.dwarves || []).filter((dwarf) => canWork(dwarf, config));
  const idleHome = ableAdults.filter((dwarf) => !dwarf.job).length;
  const spare = Math.min(pool.length, idleHome - Math.ceil(num(carriers.homeIdleReserve, 0.15) * ableAdults.length));
  for (const route of candidates) {
    const town = townById(state, route.townId);
    if (!town) continue;
    const mode = route.mode;
    let size;
    let ship = null;
    if (mode === 'ship') {
      size = Math.max(1, Math.floor(num((settings.ships || {}).crew, 4)));
      if (spare < size) continue;
      ship = freeShip(state, config, settings);
      if (!ship) continue;
    } else {
      const wanted = route.sell.reduce((sum, sale) => sum + sale.units, 0) + route.buy.reduce((sum, want) => sum + want.units, 0);
      size = Math.min(Math.max(Math.ceil(wanted / carrierLoad(settings)), Math.floor(num(carriers.min, 3))), Math.floor(num(carriers.max, 8)), spare);
      if (size < Math.floor(num(carriers.min, 3))) continue;
    }
    launch(state, config, settings, town, route, mode, pool.slice(0, size), ship, post);
    return;
  }
}

// The caravan leaves: the members off the map, the cargo out of the stores, the house founded with the first one.
function launch(state, config, settings, town, route, mode, members, ship, post) {
  const caravans = ensureCaravans(state);
  const capacity = mode === 'ship' ? tripCapacity(settings, 'ship') : carrierLoad(settings) * members.length;
  const cargo = {};
  let room = capacity;
  for (const sale of [...route.sell].sort((a, b) => b.price - a.price)) {
    const units = Math.min(sale.units, room, sellable(state, config, sale.good));
    if (units <= 0) continue;
    state.stockpile[sale.good] = num(state.stockpile[sale.good]) - units;
    cargo[sale.good] = units;
    room -= units;
  }
  const mapTicks = mode === 'ship'
    ? Math.max(1, Math.floor(num((settings.ships || {}).mapTicks, 20)))
    : Math.min(Math.max(1, Math.floor(num(settings.mapTicksMax, 40))), tradeRoad(state, config, post, town.side).length);
  const travelTicks = Math.max(1, Math.ceil(num(town.days, 4) * num(townSettings(config).ticksPerDay, 2.2)));
  const caravan = {
    id: `caravan_${caravans.nextId}`,
    kind: mode === 'ship' ? 'ship' : 'caravan',
    shipId: ship ? ship.id : null,
    shipName: ship ? ship.name : null,
    townId: town.id,
    memberIds: members.map((dwarf) => dwarf.id),
    animals: mode === 'ship' ? 0 : members.length,
    cargo,
    capacity,
    buy: route.buy.map((want) => ({ good: want.good, units: want.units })),
    phase: 'out',
    mapTicks,
    travelTicks,
    phaseTicks: mapTicks + travelTicks,
    elapsed: 0,
    departTick: num(state.tick),
    sold: {},
    bought: {},
    lost: {},
    coinsIn: 0,
    coinsOut: 0,
    recalled: false,
    robbed: false,
  };
  caravans.nextId += 1;
  for (const dwarf of members) {
    dwarf.expedition = true;
    dwarf.tradeCaravanId = caravan.id;
  }
  caravans.active.push(caravan);
  if (!state.trade.house) {
    const leader = resolveDwarfIdentity(members[0], state, config);
    const house = foundHouse(state, config, { name: leader.name, house: leader.house, id: members[0].id }, town);
    if (house) emitTradeEvent(state, config, 'house_founded', `Merchant house ${house.name} founded by ${house.head}`, post);
  }
  const goods = goodsText(cargo);
  const what = mode === 'ship' ? `Ship ${ship.name} sailed for ${town.name}` : `Caravan of ${members.length} left for ${town.name}`;
  emitTradeEvent(state, config, mode === 'ship' ? 'ship_sailed' : 'caravan_left', goods ? `${what} with ${goods}` : what, post);
}

function membersOf(state, caravan) {
  const ids = new Set(caravan.memberIds);
  return (state.dwarves || []).filter((dwarf) => ids.has(dwarf.id));
}

// Members lost on the way: off the map and the books, the avoidable cause `trade`.
function killMembers(state, caravan, dead) {
  if (!dead.length) return 0;
  const ids = new Set(dead.map((dwarf) => dwarf.id));
  const before = state.dwarves.length;
  state.dwarves = state.dwarves.filter((dwarf) => !ids.has(dwarf.id));
  const removed = before - state.dwarves.length;
  if (removed <= 0) return 0;
  state.jobs = (state.jobs || []).filter((job) => !ids.has(job.dwarfId));
  recordDeaths(state, 'trade', removed);
  clearDeadSocialLinks(state, ids);
  caravan.memberIds = caravan.memberIds.filter((id) => !ids.has(id));
  state.trade.caravans.stats.deaths += removed;
  return removed;
}

// A share of every good in `goods` lost; the units lost by good.
function loseShare(goods, share) {
  const lost = {};
  for (const [good, units] of Object.entries(goods)) {
    const gone = Math.floor(units * share);
    if (gone <= 0) continue;
    goods[good] = units - gone;
    lost[good] = gone;
  }
  return lost;
}

// A land caravan's chance of robbers on one leg: the road's own and each raider camp's, cut by the house's escort.
function robberyChance(state, config, settings) {
  const robbery = settings.robbery || {};
  const raiders = ((state.externalCamps && state.externalCamps.camps) || []).filter((camp) => camp && camp.role === 'raider').length;
  return (num(robbery.base, 0.02) + num(robbery.raiderCamp, 0.04) * raiders) * houseEffects(state, config).escort / 2;
}

// One leg's robbery chance on the road to `town`: the roads' own and the brigands' on that road.
function legRobberyChance(state, config, settings, town) {
  return robberyChance(state, config, settings) + brigandsChance(state, config, town);
}

// The risks of one leg: robbers on the road, a storm at sea. True when the trip ends here (the ship lost, every
// carrier dead).
function runRisk(state, config, settings, caravan, town) {
  const caravans = state.trade.caravans;
  if (caravan.kind === 'ship') {
    const ships = settings.ships || {};
    const storm = state.weather && state.weather.type === 'storm' ? num(ships.stormFactor, 6) : 1;
    if (Math.random() >= num(ships.lossChance, 0.005) * storm) return false;
    const crew = membersOf(state, caravan);
    killMembers(state, caravan, crew);
    caravans.ships = caravans.ships.filter((ship) => ship.id !== caravan.shipId);
    caravans.stats.lost += 1;
    const ship = caravan.shipName || caravan.shipId;
    tellStory(state, config, 'ship_lost', { name: ship, count: crew.length });
    emitTradeEvent(state, config, 'ship_lost', `Trading ship ${ship} lost at sea with ${crew.length} hands`, null);
    return true;
  }
  const robbery = settings.robbery || {};
  if (Math.random() >= legRobberyChance(state, config, settings, town)) return false;
  caravan.robbed = true;
  caravans.stats.robbed += 1;
  const goods = caravan.phase === 'out' ? caravan.cargo : caravan.bought;
  const lost = loseShare(goods, Math.min(1, Math.max(0, num(robbery.cargoShare, 0.3))));
  for (const [good, units] of Object.entries(lost)) caravan.lost[good] = num(caravan.lost[good]) + units;
  // Highwaymen take a share of the cargo; with `robbery.deathsNeedRaiders` (E283) only a raider camp's men kill carriers.
  const raiders = ((state.externalCamps && state.externalCamps.camps) || []).some((camp) => camp && camp.role === 'raider');
  const deadly = !robbery.deathsNeedRaiders || raiders;
  const dead = deadly ? membersOf(state, caravan).filter(() => Math.random() < num(robbery.deathChance, 0.01)) : [];
  const killed = killMembers(state, caravan, dead);
  const lostText = goodsText(lost);
  emitTradeEvent(state, config, 'robbed', `Caravan to ${town.name} robbed on the road${lostText ? `: lost ${lostText}` : ''}${killed ? `, ${killed} carriers killed` : ''}`, null);
  tellStory(state, config, 'robbed', { town: town.name });
  return membersOf(state, caravan).length === 0;
}

// The caravan at its town: the Kontor's goods and the cargo sold (cut to a fair price where the house keeps a
// Kontor, the rest left there), the purchases bought into the cargo's free room.
function trade(state, config, settings, caravan, town) {
  const margin = margins(state, config, town);
  const effects = houseEffects(state, config);
  const house = state.trade.house;
  const kontor = effects.kontor && house ? (house.kontore[town.id] || (house.kontore[town.id] = {})) : null;
  const kind = caravan.kind === 'ship' ? 'ships' : 'caravans';
  const goods = { ...caravan.cargo };
  if (kontor) for (const [good, units] of Object.entries(kontor)) goods[good] = num(goods[good]) + units;
  if (kontor) for (const good of Object.keys(kontor)) delete kontor[good];
  const premium = Math.max(0, num(settings.minPremium, 1.1));
  for (const good of Object.keys(goods)) {
    const floor = kontor ? homePrice(state, config, good) * premium : 0;
    const sold = sellToTown(state, config, town, good, goods[good], kind, margin.sell, { from: goods, floor });
    if (!sold) continue;
    caravan.sold[good] = num(caravan.sold[good]) + sold.units;
    caravan.coinsIn += sold.coins;
  }
  caravan.cargo = {};
  for (const [good, units] of Object.entries(goods)) {
    if (units <= 0) continue;
    if (kontor) kontor[good] = units;
    else caravan.cargo[good] = units;
  }
  let room = caravan.capacity - Object.values(caravan.cargo).reduce((sum, units) => sum + units, 0);
  for (const want of caravan.buy) {
    const units = Math.min(want.units, room, shortfall(state, config, want.good));
    if (units <= 0) continue;
    const bought = buyFromTown(state, config, town, want.good, units, kind, margin.buy, { into: caravan.bought });
    if (!bought) continue;
    caravan.coinsOut += bought.coins;
    room -= bought.units;
  }
  const rank = addPoints(state, config, caravan.coinsIn + caravan.coinsOut);
  if (rank !== null) emitTradeEvent(state, config, 'rank', `The merchant house rises to rank ${rank + 1}`, null);
}

// The caravan is home: what it brings into the stores, the members back to work, the books and the Event Log.
function arrive(state, config, settings, caravan, town) {
  const caravans = state.trade.caravans;
  for (const goods of [caravan.cargo, caravan.bought]) {
    for (const [good, units] of Object.entries(goods)) state.stockpile[good] = num(state.stockpile[good]) + units;
  }
  for (const dwarf of membersOf(state, caravan)) {
    dwarf.expedition = false;
    delete dwarf.tradeCaravanId;
  }
  if (caravan.kind === 'ship') caravans.stats.voyages += 1;
  else caravans.stats.trips += 1;
  if (caravan.recalled) caravans.stats.recalled += 1;
  caravans.stats.sold += Math.round(caravan.coinsIn);
  caravans.stats.bought += Math.round(caravan.coinsOut);
  const coins = Math.round(caravan.coinsIn - caravan.coinsOut);
  const name = town ? town.name : '?';
  if (Object.keys(caravan.sold).length || Object.keys(caravan.bought).length) {
    recordDeal(state, config, { who: caravan.kind === 'ship' ? 'ship' : 'caravan', town: name, sold: { ...caravan.sold }, bought: { ...caravan.bought }, coins });
  }
  caravans.log.push({ tick: num(state.tick), kind: caravan.kind, town: name, sold: { ...caravan.sold }, bought: { ...caravan.bought }, lost: { ...caravan.lost },
    coins, recalled: caravan.recalled, robbed: caravan.robbed, days: num(state.tick) - caravan.departTick });
  const limit = Math.max(1, Math.floor(num(settings.statsLimit, 12)));
  if (caravans.log.length > limit) caravans.log.splice(0, caravans.log.length - limit);
  const who = caravan.kind === 'ship' ? `Ship ${caravan.shipName || ''}`.trim() : 'Caravan';
  const sold = goodsText(caravan.sold);
  const bought = goodsText(caravan.bought);
  const sign = coins >= 0 ? `+${coins}` : `${coins}`;
  let message;
  if (caravan.recalled) message = `${who} back from the road to ${name}: the colony needs its people`;
  else if (sold && bought) message = `${who} back from ${name}: sold ${sold}, bought ${bought} (${sign} crowns)`;
  else if (sold) message = `${who} back from ${name}: sold ${sold} (${sign} crowns)`;
  else if (bought) message = `${who} back from ${name}: bought ${bought} (${sign} crowns)`;
  else message = `${who} back from ${name} empty-handed`;
  emitTradeEvent(state, config, 'caravan_back', message, tradingPost(state));
}

// One tick of every caravan on its way.
function advanceCaravans(state, config, settings) {
  const caravans = state.trade.caravans;
  const levy = levyActive(state, config);
  const done = new Set();
  for (const caravan of caravans.active) {
    const town = townById(state, caravan.townId);
    if (levy && caravan.phase === 'out' && !caravan.recalled) {
      caravan.recalled = true;
      caravan.phase = 'back';
      caravan.phaseTicks = Math.max(1, caravan.elapsed);
    }
    caravan.elapsed += 1;
    caravan.phaseTicks -= 1;
    if (caravan.phaseTicks > 0) continue;
    if (caravan.phase === 'out') {
      if (caravan.kind === 'ship' && !caravan.shipName) caravan.shipName = (caravans.ships.find((ship) => ship.id === caravan.shipId) || {}).name || null;
      if (runRisk(state, config, settings, caravan, town)) {
        done.add(caravan.id);
        continue;
      }
      if (town) trade(state, config, settings, caravan, town);
      caravan.phase = 'market';
      caravan.phaseTicks = Math.max(1, Math.floor(num(settings.marketTicks, 8)));
    } else if (caravan.phase === 'market') {
      caravan.phase = 'back';
      caravan.phaseTicks = caravan.mapTicks + caravan.travelTicks;
    } else {
      if (!caravan.recalled && runRisk(state, config, settings, caravan, town)) {
        done.add(caravan.id);
        continue;
      }
      arrive(state, config, settings, caravan, town);
      done.add(caravan.id);
    }
  }
  if (done.size) {
    caravans.active = caravans.active.filter((caravan) => !done.has(caravan.id));
    for (const dwarf of state.dwarves) {
      if (dwarf.tradeCaravanId && !caravans.active.some((caravan) => caravan.id === dwarf.tradeCaravanId)) {
        dwarf.expedition = false;
        delete dwarf.tradeCaravanId;
      }
    }
  }
}

// The caravans' tick: the post planned, the routes, the trips on their way, a departure.
function updateCaravans(state, config, runtime) {
  if (!caravansOn(config) || !state.trade) return;
  const settings = caravanSettings(config);
  ensureCaravans(state);
  planPost(state, config, runtime, settings);
  const tick = num(state.tick);
  if (tick % Math.max(1, Math.floor(num(settings.routesEveryTicks, 50))) === 0 || !state.trade.caravans.routes.length) planRoutes(state, config);
  advanceCaravans(state, config, settings);
  if (tick % Math.max(1, Math.floor(num((settings.dispatch || {}).everyTicks, 20))) === 0) dispatch(state, config, settings);
}

// Where a caravan is on its walk: the index on its trade road (out from the post, back towards it), or -1 when it
// is beyond the map's edge or at market.
function roadIndex(caravan) {
  if (caravan.phase === 'out') {
    const walked = caravan.elapsed;
    return walked < caravan.mapTicks ? walked : -1;
  }
  if (caravan.phase === 'back') return caravan.phaseTicks <= caravan.mapTicks ? caravan.phaseTicks - 1 : -1;
  return -1;
}

module.exports = {
  brigandsChance, caravanSettings, caravansOn, ensureCaravans, holdReason, planRoutes, roadIndex, seaSide, shipJetty, tradingPost, updateCaravans,
  wayTo,
};
