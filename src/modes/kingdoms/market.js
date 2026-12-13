'use strict';

const { buildRouteGraph } = require('./trade_route');
const { GOODS, holdStocks, isHoldActive } = require('./hold');
const { createDiplomacy, diplomacySettings, onAidDelivered, onBarterDelivered, onOfferExpired } = require('./diplomacy');
const {
  acceptBarter, applyChange, bestBarter, findRoutePath, isRound, kingdomById, pathRoutes, proposeBarter, record,
  routeStatus, shipmentLegs, stockChange, stockView, tradeRouteStatus, usedCapacity,
} = require('./market_core');
const { barrierUpkeep, foreignRound } = require('./foreign_council');
const { afterRealmRound, preferredPartner, realmChooser, realmId } = require('./realm_diplomacy');
const defaults = require('../../../config.json').kingdoms.atlas.trade;

const isActive = isHoldActive;

function tradeSettings(config) {
  const overrides = config.kingdoms?.atlas?.trade;
  if (overrides?.enabled === false) return null;
  const settings = { ...defaults, ...overrides, terrainCosts: { ...defaults.terrainCosts, ...overrides?.terrainCosts } };
  const whole = ['barrierTicks', 'roundTicks', 'offerLifetimeTicks', 'capacityLots', 'maxLotsPerLeg', 'chronicleLimit',
    'maxDegree'];
  const ratios = ['maxPriceRatio', 'demandRatio', 'acceptDemandRatio', 'reserveRatio', 'winterReserveRatio',
    'vitalReserveTicks', 'vitalDesiredTicks', 'ticksPerTravelCost', 'proposerShare'];
  if (whole.some((key) => !Number.isSafeInteger(settings[key]) || settings[key] < 1)
      || !Number.isSafeInteger(settings.extraRoutes) || settings.extraRoutes < 0
      || ratios.some((key) => !Number.isFinite(settings[key]) || settings[key] < 0)
      || settings.proposerShare <= 0 || settings.proposerShare > 1
      || settings.maxPriceRatio < 1 || settings.ticksPerTravelCost <= 0 || settings.acceptDemandRatio < settings.demandRatio
      || settings.roundTicks % settings.barrierTicks || settings.offerLifetimeTicks % settings.barrierTicks
      || settings.offerLifetimeTicks <= settings.roundTicks
      || Object.values(settings.terrainCosts).some((cost) => cost !== null && (!Number.isSafeInteger(cost) || cost < 1))) {
    throw new Error('Invalid Seven Kingdoms trade settings.');
  }
  return settings;
}

function emptyBalances() {
  return Object.fromEntries(GOODS.map((good) => [good, 0]));
}

// The hub is the hold with the most routes (ties on id); a regional crisis closes every route it touches.
function hubRoutes(routes) {
  const degree = new Map();
  for (const route of routes) route.endpoints.forEach((id) => degree.set(id, (degree.get(id) || 0) + 1));
  const hub = [...degree].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
  return routes.filter((route) => route.endpoints.includes(hub)).map((route) => route.id);
}

// Scheduled blockades of the plan's scenario, with start and end on regional barriers.
function scheduleBlockades(config, plan, routes, settings) {
  const scenario = config.kingdoms?.atlas?.scenarios?.[plan.scenario] || { blockades: [] };
  return (scenario.blockades || []).map((entry, index) => {
    if (!Number.isSafeInteger(entry.startTick) || entry.startTick < 1
        || !Number.isSafeInteger(entry.durationTicks) || entry.durationTicks < 1 || entry.target !== 'hub') {
      throw new Error('Invalid World map blockade.');
    }
    const startTick = Math.ceil(entry.startTick / settings.barrierTicks) * settings.barrierTicks;
    const endTick = startTick + Math.ceil(entry.durationTicks / settings.barrierTicks) * settings.barrierTicks;
    return { id: `blockade-${index + 1}`, startTick, endTick, routeIds: hubRoutes(routes) };
  });
}

function createMarket(config, plan) {
  const settings = tradeSettings(config);
  if (!settings) return null;
  const { routes, connected } = buildRouteGraph(plan.atlas, plan.sites, settings);
  if (!connected && plan.sites.length > 2) throw new Error('Every hold needs a land route to the others.');
  // Two holds without a land path keep one unreachable route.
  if (!routes.length && plan.sites.length === 2) {
    const [a, b] = plan.sites.map(({ id }) => id).sort();
    routes.push({ id: `route:${a}~${b}`, endpoints: [a, b], path: [], cost: null, travelTicks: null,
      capacityLots: settings.capacityLots, blockedUntilTick: 0 });
  }
  // M5 diplomacy (trust, pacts, aid, contests, plots); null keeps the M3 rules-based market unchanged.
  const diplomacy = diplomacySettings(config);
  const scenario = config.kingdoms?.atlas?.scenarios?.[plan.scenario] || {};
  return { settings, routes, blockades: scheduleBlockades(config, plan, routes, settings),
    diplomacy: diplomacy ? createDiplomacy(diplomacy, plan, routes, scenario, settings.barrierTicks) : null,
    sequence: 0, offers: [], transit: [], chronicle: [],
    holdTotals: Object.fromEntries(plan.sites.map(({ id }) => [id, { sent: 0, received: 0 }])),
    totals: { trades: 0, departed: emptyBalances(), delivered: emptyBalances(), returned: emptyBalances(),
      lost: emptyBalances() } };
}

// An aid caravan reaches its receiver, or turns back like a barter (a contest takes its share first).
function settleAid(world, shipment, interrupted) {
  const { market } = world;
  const { senderId, receiverId, give } = shipment;
  const credit = stockChange(kingdomById(world, receiverId), give.good, give.lots);
  if (!interrupted && credit) {
    applyChange(credit);
    market.totals.delivered[give.good] += give.lots;
    record(world, 'aid_delivered', { shipmentId: shipment.id, requestId: shipment.requestId, senderId, receiverId, give });
    onAidDelivered(world, shipment);
    return;
  }
  refund(world, shipment, [[kingdomById(world, senderId), give]], interrupted);
}

// Interrupted cargo goes back to its senders still alive; a contested road keeps `contestLossShare` of it.
function refund(world, shipment, legs, interrupted) {
  const { market } = world;
  const returned = emptyBalances();
  const lost = emptyBalances();
  const share = interrupted === 'contested' ? market.diplomacy?.settings.contestLossShare || 0 : 0;
  for (const [owner, { good, lots }] of legs) {
    const seized = Math.floor(lots * share);
    const back = isActive(owner) && stockChange(owner, good, lots - seized);
    if (back) applyChange(back);
    const kept = back ? lots - seized : 0;
    market.totals.returned[good] += kept;
    market.totals.lost[good] += lots - kept;
    returned[good] += kept;
    lost[good] += lots - kept;
  }
  record(world, 'cancelled', { shipmentId: shipment.id, senderId: shipment.senderId, receiverId: shipment.receiverId,
    kind: shipment.kind || 'barter', returned, lost, reason: interrupted || 'credit' });
}

function settle(world, shipment, interrupted) {
  if (shipment.kind === 'aid') {
    settleAid(world, shipment, interrupted);
    return;
  }
  const { market } = world;
  const { senderId, receiverId, give, want } = shipment;
  const sender = kingdomById(world, senderId);
  const receiver = kingdomById(world, receiverId);
  const giveCredit = stockChange(receiver, give.good, give.lots);
  const wantCredit = stockChange(sender, want.good, want.lots);
  if (!interrupted && giveCredit && wantCredit) {
    applyChange(giveCredit);
    applyChange(wantCredit);
    market.totals.trades += 1;
    if (market.holdTotals) {
      market.holdTotals[senderId].sent += 1;
      market.holdTotals[receiverId].received += 1;
    }
    market.totals.delivered[give.good] += give.lots;
    market.totals.delivered[want.good] += want.lots;
    record(world, 'delivered', { shipmentId: shipment.id, senderId, receiverId, give, want });
    if (market.diplomacy) onBarterDelivered(world, shipment);
    return;
  }
  if (!market.diplomacy) {
    legacyRefund(world, shipment, interrupted);
    return;
  }
  refund(world, shipment, [[sender, give], [receiver, want]], interrupted);
}

// The M3 refund, unchanged without diplomacy (its chronicle entries and books stay byte for byte).
function legacyRefund(world, shipment, interrupted) {
  const { market } = world;
  const { senderId, receiverId, give, want } = shipment;
  const returned = emptyBalances();
  const lost = emptyBalances();
  for (const [owner, { good, lots }] of [[kingdomById(world, senderId), give], [kingdomById(world, receiverId), want]]) {
    const back = isActive(owner) && stockChange(owner, good, lots);
    if (back) applyChange(back);
    const outcome = back ? 'returned' : 'lost';
    market.totals[outcome][good] += lots;
    (back ? returned : lost)[good] = lots;
  }
  record(world, 'cancelled', { shipmentId: shipment.id, senderId, receiverId, returned, lost,
    reason: interrupted || 'credit' });
}

// Start and lift the scenario's scheduled blockades at their barriers.
function applyBlockades(world) {
  const { market, tick } = world;
  for (const blockade of market.blockades) {
    if (tick === blockade.startTick) {
      for (const route of pathRoutes(world, blockade.routeIds)) {
        route.blockedUntilTick = Math.max(route.blockedUntilTick, blockade.endTick);
      }
      record(world, 'blockade', { blockadeId: blockade.id, routeIds: blockade.routeIds, untilTick: blockade.endTick });
    } else if (tick === blockade.endTick) {
      record(world, 'reopened', { blockadeId: blockade.id, routeIds: blockade.routeIds });
    }
  }
}

// The rules-based foreign council. Runs after the local tick, using post-arrival balances for every hold
// before choosing any new action: arrivals and returns at each barrier, then on offer rounds acceptances in
// offer order and proposals by a rotating share of the holds.
function advanceMarket(world) {
  const { market, tick } = world;
  const allClosed = world.kingdoms.every((kingdom) => !isActive(kingdom));
  if (tick % market.settings.barrierTicks && !allClosed) return;

  applyBlockades(world);
  if (market.diplomacy) barrierUpkeep(world);
  market.transit = market.transit.filter((shipment) => {
    if (!shipment.interruption) {
      const closed = pathRoutes(world, shipment.path).map((route) => routeStatus(world, route))
        .find((status) => status !== 'open');
      if (closed) shipment.interruption = closed;
    }
    if (shipment.arrivalTick > tick && !allClosed) return true;
    settle(world, shipment, shipment.interruption);
    return false;
  });
  market.offers = market.offers.filter((offer) => {
    const open = isActive(kingdomById(world, offer.senderId)) && isActive(kingdomById(world, offer.receiverId));
    if (offer.expiresTick > tick && open) return true;
    record(world, open ? 'expired' : 'withdrawn', {
      offerId: offer.id, senderId: offer.senderId, receiverId: offer.receiverId,
    });
    if (open && market.diplomacy) onOfferExpired(world, offer);
    return false;
  });
  if (!isRound(world)) return;
  // With diplomacy the foreign council plays the round: candidates from one frame, one intent per hold
  // (`world.foreignChoose`, when set, picks the slots instead of the rules), a fixed-order resolver.
  if (market.diplomacy) {
    // A realm world's realm plays its player's pick (realm_diplomacy.js), the rules when the player is silent.
    const realm = world.realm && !world.foreignChoose && world.realm.config.kingdoms.realm.player?.enabled;
    const round = realm
      ? foreignRound(world, realmChooser(world), { [realmId(world)]: preferredPartner(world) })
      : foreignRound(world, world.foreignChoose);
    if (realm) afterRealmRound(world, round);
    world.lastForeignRound = { tick, outcomes: round.outcomes };
    return;
  }

  const { settings } = market;
  const views = new Map();
  const view = (kingdom) => {
    if (!views.has(kingdom.id)) {
      views.set(kingdom.id, Object.fromEntries(GOODS.map((good) => [good, stockView(kingdom, settings, good)])));
    }
    return views.get(kingdom.id);
  };
  const suitable = (from, to, { good, lots }) => from[good].stock - lots >= from[good].reserve
    && to[good].headroom >= lots;
  const involved = new Set();
  for (const offer of market.offers.slice()) {
    const sender = kingdomById(world, offer.senderId);
    const receiver = kingdomById(world, offer.receiverId);
    if (!findRoutePath(world, sender.id, receiver.id)) continue;
    const from = view(sender);
    const to = view(receiver);
    if ((to[offer.give.good].shortage <= 0 && from[offer.want.good].shortage <= 0)
        || !suitable(from, to, offer.give) || !suitable(to, from, offer.want)) continue;
    involved.add(sender.id).add(receiver.id);
    if (acceptBarter(world, receiver.id, offer.id).shipment) {
      views.delete(sender.id);
      views.delete(receiver.id);
    }
  }

  const count = world.kingdoms.length;
  const start = (Math.floor(tick / settings.roundTicks) + world.plan.seed) % count;
  for (let slot = 0; slot < Math.ceil(count * settings.proposerShare); slot += 1) {
    const proposer = world.kingdoms[(start + slot) % count];
    if (!isActive(proposer) || involved.has(proposer.id)) continue;
    let best = null;
    for (const partner of world.kingdoms) {
      if (partner === proposer || !isActive(partner)
          || market.offers.some(({ senderId, receiverId }) => senderId === proposer.id && receiverId === partner.id)) continue;
      const route = findRoutePath(world, proposer.id, partner.id);
      if (!route) continue;
      const legs = pathRoutes(world, route.path);
      if (legs.some((leg) => usedCapacity(market, leg.id) >= leg.capacityLots)) continue;
      const capacity = Math.min(...legs.map(({ capacityLots }) => capacityLots));
      const barter = bestBarter(settings, view(proposer), view(partner),
        Math.min(settings.maxLotsPerLeg, Math.floor(capacity / 2)));
      if (barter && (!best || barter.covered > best.covered)) best = { ...barter, receiverId: partner.id };
    }
    if (best) proposeBarter(world, proposer.id, best.give, best.want, best.receiverId);
  }
}

// Accounting check of the regional books: every lot that left a hold is in transit, delivered, returned
// or lost; no route carries more than its capacity; ids are unique; no hold has a negative stock.
function auditMarket(world) {
  const { market } = world;
  const problems = [];
  for (const good of GOODS) {
    const inTransit = market.transit.reduce((sum, shipment) => sum
      + shipmentLegs(shipment).reduce((legs, leg) => legs + (leg.good === good ? leg.lots : 0), 0), 0);
    const settled = market.totals.delivered[good] + market.totals.returned[good] + market.totals.lost[good];
    if (market.totals.departed[good] !== settled + inTransit) problems.push(`${good} books do not balance`);
  }
  for (const route of market.routes) {
    if (usedCapacity(market, route.id) > route.capacityLots) problems.push(`${route.id} over capacity`);
  }
  const ids = [...market.offers, ...market.transit].map(({ id }) => id);
  if (new Set(ids).size !== ids.length) problems.push('duplicate offer or shipment id');
  const chronicle = market.chronicle.map(({ id }) => id);
  if (chronicle.some((id, index) => index > 0 && chronicle[index - 1] >= id)) problems.push('chronicle out of order');
  for (const kingdom of world.kingdoms) {
    for (const good of GOODS) {
      const stock = holdStocks(kingdom)[good];
      if (!Number.isFinite(stock) || stock < 0) problems.push(`${kingdom.id} ${good} stock ${stock}`);
    }
  }
  return problems;
}

module.exports = {
  GOODS, acceptBarter, advanceMarket, auditMarket, bestBarter, createMarket, findRoutePath, pathRoutes, proposeBarter,
  record, routeStatus, shipmentLegs, stockView, tradeRouteStatus, usedCapacity,
};
