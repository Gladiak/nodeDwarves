'use strict';

// The World map market's primitives (M3, M5): route status, capacity in transit, shortest open paths, the
// market chronicle, a hold's stock view, barter offers and their acceptance, and the best barter for one pair.
// Shared by the market's barrier loop (market.js) and the foreign council (foreign_council.js), so neither
// imports the other's caller. RNG-free.

const { GOODS, holdReserveFacts, holdStocks, isHoldActive, setHoldStock } = require('./hold');
const { onDeparture } = require('./diplomacy');

const isActive = isHoldActive;

// One hold of the world by id.
function kingdomById(world, id) {
  return world.kingdoms.find((kingdom) => kingdom.id === id);
}

// Status of one route: an extinct hold silences every road that ends at it; a scenario blockade closes it
// for a while; a contest between its two holds closes it until the truce.
function routeStatus(world, route) {
  if (!route.path.length) return 'unreachable';
  if (!route.endpoints.every((id) => isActive(kingdomById(world, id)))) return 'closed';
  if (world.tick < route.blockedUntilTick) return 'blocked';
  return world.market.diplomacy?.routes[route.id]?.stage === 'contest' ? 'contested' : 'open';
}

// The status of a route, by default the first (for two holds, the only one).
function tradeRouteStatus(world, route = world.market.routes[0]) {
  return routeStatus(world, route);
}

// Lots in transit on one route (default the first route) or, with no routes, none.
function usedCapacity(market, routeId = market.routes[0]?.id) {
  return market.transit.reduce((used, shipment) => used + (shipment.path.includes(routeId) ? shipment.lots : 0), 0);
}

// Shortest open path between two holds by travel time, over routes with room for `lots` more lots.
// Equal times prefer fewer hops, then the lower route-id sequence, so the choice never depends on order.
function findRoutePath(world, fromId, toId, lots = 0) {
  const { routes } = world.market;
  const best = new Map([[fromId, { ticks: 0, path: [], key: '' }]]);
  const done = new Set();
  for (;;) {
    let current = null;
    for (const [id, entry] of best) {
      if (done.has(id)) continue;
      if (!current || entry.ticks < current[1].ticks
          || (entry.ticks === current[1].ticks && (entry.path.length < current[1].path.length
            || (entry.path.length === current[1].path.length && entry.key < current[1].key)))) current = [id, entry];
    }
    if (!current) return null;
    const [id, entry] = current;
    if (id === toId) return entry;
    done.add(id);
    for (const route of routes) {
      if (!route.endpoints.includes(id) || routeStatus(world, route) !== 'open') continue;
      if (lots > 0 && usedCapacity(world.market, route.id) + lots > route.capacityLots) continue;
      const next = route.endpoints[0] === id ? route.endpoints[1] : route.endpoints[0];
      if (done.has(next)) continue;
      const candidate = { ticks: entry.ticks + route.travelTicks, path: [...entry.path, route.id],
        key: `${entry.key}|${route.id}` };
      const known = best.get(next);
      if (!known || candidate.ticks < known.ticks
          || (candidate.ticks === known.ticks && (candidate.path.length < known.path.length
            || (candidate.path.length === known.path.length && candidate.key < known.key)))) best.set(next, candidate);
    }
  }
}

// The routes of a path of route ids, in order.
function pathRoutes(world, path) {
  return path.map((id) => world.market.routes.find((route) => route.id === id));
}

// Add an entry to the market chronicle (bounded by `chronicleLimit`) and return its id, the market's next sequence.
function record(world, type, data) {
  const { market, tick } = world;
  const id = ++market.sequence;
  market.chronicle.push({ id, tick, type, ...data });
  if (market.chronicle.length > market.settings.chronicleLimit) market.chronicle.shift();
  return id;
}

// One good of one hold as the market sees it: stock, reserve, surplus over the desired stock, shortage below it
// and room left under the acceptance ceiling. Read-only (also read by the market panel and the world report).
// A vital good's desired stock is at least `vitalDesiredTicks` of its need (0: the stockpile target alone).
function stockView(kingdom, settings, good) {
  const { target, winter, need } = holdReserveFacts(kingdom, good);
  const vital = good === 'food' || good === 'water';
  const reserveRatio = vital && winter ? settings.winterReserveRatio : settings.reserveRatio;
  // A realm world's neighbour keeps the reserve and the stock its character wants (thinner or thicker).
  const scale = kingdom.neighbour?.reserveScale ?? 1;
  const reserve = scale * Math.max(target * reserveRatio, vital ? need * settings.vitalReserveTicks : 0);
  const desired = scale * Math.max(target * settings.demandRatio, vital ? need * (settings.vitalDesiredTicks || 0) : 0);
  const stock = holdStocks(kingdom)[good];
  const acceptanceLimit = Math.max(reserve, desired, target * settings.acceptDemandRatio);
  return { reserve, stock, surplus: Math.floor(stock - Math.max(desired, reserve)), shortage: Math.floor(desired - stock),
    headroom: Math.floor(acceptanceLimit - stock) };
}

// Whether this tick is an offer round.
function isRound(world) {
  return world.tick > 0 && world.tick % world.market.settings.roundTicks === 0;
}

// Publish one bilateral barter offer; nothing moves until the receiver accepts. With two holds the
// receiver defaults to the other one. One open offer per sender and receiver.
function proposeBarter(world, senderId, give, want, receiverId) {
  const { market, tick } = world;
  const { settings } = market;
  const sender = kingdomById(world, senderId);
  if (receiverId === undefined && world.kingdoms.length === 2) receiverId = world.kingdoms.find(({ id }) => id !== senderId)?.id;
  const receiver = kingdomById(world, receiverId);
  if (!sender || !receiver || sender === receiver || !isRound(world) || !isActive(sender) || !isActive(receiver)
      || market.offers.some((offer) => offer.senderId === senderId && offer.receiverId === receiverId)) return null;
  const route = findRoutePath(world, senderId, receiverId);
  if (!route) return null;
  const capacity = Math.min(...pathRoutes(world, route.path).map(({ capacityLots }) => capacityLots));
  if (!GOODS.includes(give.good) || !GOODS.includes(want.good) || give.good === want.good
      || [give, want].some(({ lots }) => !Number.isSafeInteger(lots) || lots <= 0 || lots > settings.maxLotsPerLeg)
      || give.lots + want.lots > capacity
      || Math.max(give.lots, want.lots) > Math.min(give.lots, want.lots) * settings.maxPriceRatio) return null;
  const id = record(world, 'offered', { senderId, receiverId, give: { ...give }, want: { ...want } });
  const offer = { id, senderId, receiverId, give: { ...give }, want: { ...want },
    createdTick: tick, expiresTick: tick + settings.offerLifetimeTicks };
  market.offers.push(offer);
  return offer;
}

// A hold's stock change, or null when it would leave the stock below `minimum` or not a safe integer.
function stockChange(kingdom, good, delta, minimum = 0) {
  const current = holdStocks(kingdom)[good];
  const next = current + delta;
  return Number.isFinite(current) && current >= 0 && next >= minimum && next <= Number.MAX_SAFE_INTEGER
    ? { kingdom, good, next } : null;
}

// Apply a stock change from stockChange.
function applyChange({ kingdom, good, next }) {
  setHoldStock(kingdom, good, next);
}

// The receiver accepts an open offer: both legs leave their holds (above their reserves) as one caravan on the
// shortest open path with room for it; returns the shipment or the reason it could not leave.
function acceptBarter(world, receiverId, offerId) {
  const { market, tick } = world;
  if (!isRound(world)) return { reason: 'outside_round' };
  const index = market.offers.findIndex(({ id }) => id === offerId);
  const offer = market.offers[index];
  if (!offer) return { reason: 'unknown_offer' };
  if (offer.receiverId !== receiverId) return { reason: 'wrong_recipient' };
  if (offer.createdTick >= tick) return { reason: 'too_early' };
  if (offer.expiresTick <= tick) return { reason: 'expired' };
  const { give, want, senderId } = offer;
  const lots = give.lots + want.lots;
  if (!findRoutePath(world, senderId, receiverId)) return { reason: 'route' };
  const route = findRoutePath(world, senderId, receiverId, lots);
  if (!route) return { reason: 'capacity' };

  const sender = kingdomById(world, senderId);
  const receiver = kingdomById(world, receiverId);
  const giveDebit = stockChange(sender, give.good, -give.lots, stockView(sender, market.settings, give.good).reserve);
  const wantDebit = stockChange(receiver, want.good, -want.lots, stockView(receiver, market.settings, want.good).reserve);
  if (!giveDebit || !wantDebit) return { reason: 'reserve' };
  applyChange(giveDebit);
  applyChange(wantDebit);
  market.totals.departed[give.good] += give.lots;
  market.totals.departed[want.good] += want.lots;
  market.offers.splice(index, 1);
  const arrivalTick = tick + route.ticks;
  const id = record(world, 'departed', { offerId, senderId, receiverId, give, want, arrivalTick, path: route.path });
  const shipment = { id, offerId, senderId, receiverId, give, want, lots, path: route.path,
    departureTick: tick, arrivalTick };
  market.transit.push(shipment);
  if (market.diplomacy) onDeparture(world, route.path, lots);
  return { shipment };
}

// The legs of a shipment: a barter carries both, an aid caravan (`want` null) only the gift.
function shipmentLegs(shipment) {
  return shipment.want ? [shipment.give, shipment.want] : [shipment.give];
}

// The best barter the proposer can send one partner, or null; the M2 rule, for one pair.
function bestBarter(settings, from, to, capPerLeg) {
  let best = null;
  for (const give of GOODS) {
    for (const want of GOODS) {
      if (give === want) continue;
      const offeredNeed = Math.max(0, to[give].shortage);
      const requestedNeed = Math.max(0, from[want].shortage);
      if (!offeredNeed && !requestedNeed) continue;
      // One leg can be payment for the other, provided the payment can still fit under its recipient's target ceiling.
      const available = Math.min(capPerLeg, from[give].surplus, offeredNeed || to[give].headroom);
      const requested = Math.min(capPerLeg, to[want].surplus, requestedNeed || from[want].headroom);
      if (available < 1 || requested < 1) continue;
      const giveLots = Math.min(available, Math.floor(requested * settings.maxPriceRatio));
      const wantLots = Math.min(requested, Math.floor(available * settings.maxPriceRatio));
      const covered = Math.min(giveLots, offeredNeed) + Math.min(wantLots, requestedNeed);
      if (!best || covered > best.covered) {
        best = { covered, give: { good: give, lots: giveLots }, want: { good: want, lots: wantLots } };
      }
    }
  }
  return best;
}

module.exports = {
  acceptBarter, applyChange, bestBarter, findRoutePath, isRound, kingdomById, pathRoutes, proposeBarter, record,
  routeStatus, shipmentLegs, stockChange, stockView, tradeRouteStatus, usedCapacity,
};
