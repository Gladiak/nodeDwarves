'use strict';

// Diplomacy of the World map (blueprint 6, M5): trust between every pair of holds, bilateral pacts with an
// expiry, aid requests answered by one-way aid caravans, and the contest of a route (calm -> tension ->
// contest -> truce -> calm), plus the scenario plots that start a contest or blight a region's stores. The
// state lives in the market (`market.diplomacy`), so saves, checkpoints and the world digest carry it; every
// change comes from a verifiable fact (a delivery, an aid caravan, an expired offer, a kept or broken pact, a
// contest) and is written to the market chronicle. Rules-based and RNG-free.

const { GOODS, holdReserveFacts, holdStocks, isHoldActive, setHoldStock } = require('./hold');
const defaults = require('../../../config.json').kingdoms.atlas.diplomacy;

const VITAL = ['food', 'water'];

// `kingdoms.atlas.diplomacy` over the defaults, validated; null when diplomacy is off.
function diplomacySettings(config) {
  const overrides = config.kingdoms?.atlas?.diplomacy;
  const settings = { ...defaults, ...overrides };
  if (settings.enabled === false) return null;
  // `aidStoreTicks` 0 turns aid requests off (a control for measurements).
  const whole = ['startTrust', 'maxTrust', 'pactTicks', 'pactMaxLots', 'requestLifetimeTicks',
    'aidMaxLots', 'aidWindowTicks', 'aidMaxLotsPerWindow', 'tensionThreshold', 'contestTicks', 'truceTicks',
    'maxContests', 'pactMinDeliveries'];
  const counts = ['aidStoreTicks', 'driftPerRound', 'deliveredTrust', 'aidTrust', 'pactTrust', 'pactCooldownTicks', 'pactKeptTrust',
    'aidCooldownTicks', 'tensionTrust', 'contestCooldownTicks', 'contestCostLots'];
  const signed = ['expiredOfferTrust', 'pactBrokenTrust', 'contestTrust'];
  if (whole.some((key) => !Number.isSafeInteger(settings[key]) || settings[key] < 1)
      || counts.some((key) => !Number.isSafeInteger(settings[key]) || settings[key] < 0)
      || signed.some((key) => !Number.isSafeInteger(settings[key]))
      || settings.startTrust > settings.maxTrust || settings.pactTrust > settings.maxTrust
      || !Number.isFinite(settings.contestLossShare) || settings.contestLossShare < 0 || settings.contestLossShare > 1) {
    throw new Error('Invalid Seven Kingdoms diplomacy settings.');
  }
  return settings;
}

function pairKey(a, b) {
  return a < b ? `${a}~${b}` : `${b}~${a}`;
}

function emptyBalances() {
  return Object.fromEntries(GOODS.map((good) => [good, 0]));
}

function quantize(tick, barrier) {
  return Math.ceil(tick / barrier) * barrier;
}

// The scenario's plots: scheduled route contests (target `busiest`: the route that has carried most lots by
// then) and blights (target `west`: the `holds` westernmost holds lose `share` of one good), on barriers.
function schedulePlots(scenario, plan, barrier) {
  const contests = (scenario.contests || []).map((entry, index) => {
    if (!Number.isSafeInteger(entry.startTick) || entry.startTick < 1 || entry.target !== 'busiest') {
      throw new Error('Invalid World map contest.');
    }
    return { id: `plot-contest-${index + 1}`, startTick: quantize(entry.startTick, barrier), target: entry.target };
  });
  const west = plan.sites.slice().sort((a, b) => (a.location?.x ?? 0) - (b.location?.x ?? 0) || (a.id < b.id ? -1 : 1));
  const blights = (scenario.blights || []).map((entry, index) => {
    if (!Number.isSafeInteger(entry.tick) || entry.tick < 1 || !GOODS.includes(entry.good) || entry.target !== 'west'
        || !Number.isFinite(entry.share) || entry.share <= 0 || entry.share > 1
        || !Number.isSafeInteger(entry.holds) || entry.holds < 1) {
      throw new Error('Invalid World map blight.');
    }
    return { id: `plot-blight-${index + 1}`, tick: quantize(entry.tick, barrier), good: entry.good, share: entry.share,
      holdIds: west.slice(0, entry.holds).map(({ id }) => id) };
  });
  return { contests, blights };
}

// A fresh diplomatic state for a plan: one relation per pair (canonical order, at most 21), one contest state
// per route and the scenario's plots.
function createDiplomacy(settings, plan, routes, scenario = {}, barrier = 10) {
  const ids = plan.sites.map(({ id }) => id).sort();
  const relations = {};
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      relations[pairKey(ids[i], ids[j])] = { trust: settings.startTrust, deliveries: 0, sinceLastPact: 0,
        expiredOffers: 0, pactCooldownUntil: 0, aidCooldownUntil: 0, aidLog: [] };
    }
  }
  return {
    settings, relations, pacts: [], pactOffers: [], requests: [],
    routes: Object.fromEntries(routes.map(({ id }) => [id, { stage: 'calm', tension: 0, until: 0, cooldownUntil: 0,
      carried: 0, contesterId: null }])),
    plots: schedulePlots(scenario, plan, barrier),
    totals: { pacts: 0, kept: 0, broken: 0, aidRequested: 0, aidSent: 0, aidDelivered: 0,
      aidLots: emptyBalances(), contests: 0, truces: 0, contestCost: emptyBalances(), blighted: emptyBalances(),
      rejected: {} },
  };
}

function relation(diplomacy, a, b) {
  return diplomacy.relations[pairKey(a, b)];
}

function changeTrust(diplomacy, a, b, delta) {
  const entry = relation(diplomacy, a, b);
  if (!entry) return;
  entry.trust = Math.max(0, Math.min(diplomacy.settings.maxTrust, entry.trust + delta));
}

function activePact(diplomacy, a, b) {
  return diplomacy.pacts.find((pact) => pact.status === 'active' && pact.members.includes(a) && pact.members.includes(b))
    || null;
}

function pactPartners(diplomacy, id) {
  return diplomacy.pacts.filter((pact) => pact.status === 'active' && pact.members.includes(id))
    .map((pact) => (pact.members[0] === id ? pact.members[1] : pact.members[0]));
}

// Groups of three or more holds joined by active pacts (an alliance is a network of explicit pacts; no
// obligation travels along it), each sorted, groups sorted by their first member.
function alliances(diplomacy) {
  const links = new Map();
  for (const pact of diplomacy.pacts) {
    if (pact.status !== 'active') continue;
    const [a, b] = pact.members;
    if (!links.has(a)) links.set(a, new Set());
    if (!links.has(b)) links.set(b, new Set());
    links.get(a).add(b);
    links.get(b).add(a);
  }
  const seen = new Set();
  const groups = [];
  for (const start of [...links.keys()].sort()) {
    if (seen.has(start)) continue;
    const group = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const id = queue.shift();
      group.push(id);
      for (const next of [...links.get(id)].sort()) {
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    if (group.length >= 3) groups.push(group.sort());
  }
  return groups;
}

// Ticks of need the hold's store of a vital good covers (Infinity without a measured need).
function storeTicks(kingdom, good) {
  const { need } = holdReserveFacts(kingdom, good);
  return need > 0 ? holdStocks(kingdom)[good] / need : Infinity;
}

// Aid lots the donor may still send the requester inside the window, after the pair's cooldown.
function aidAllowance(diplomacy, donorId, requesterId, tick) {
  const entry = relation(diplomacy, donorId, requesterId);
  if (!entry || tick < entry.aidCooldownUntil) return 0;
  const { aidWindowTicks, aidMaxLotsPerWindow } = diplomacy.settings;
  const sent = entry.aidLog.filter((item) => item.tick > tick - aidWindowTicks && item.donorId === donorId)
    .reduce((sum, item) => sum + item.lots, 0);
  return Math.max(0, aidMaxLotsPerWindow - sent);
}

// --- Hooks from the market (diplomatic bookkeeping only; called by market_core.js and market.js) --------

// A delivered barter: trust and the pair's record of deliveries grow; a pact counts the lots it carried.
function onBarterDelivered(world, shipment) {
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return;
  const { senderId, receiverId, lots } = shipment;
  changeTrust(diplomacy, senderId, receiverId, diplomacy.settings.deliveredTrust);
  const entry = relation(diplomacy, senderId, receiverId);
  if (entry) {
    entry.deliveries += 1;
    entry.sinceLastPact += 1;
  }
  const pact = activePact(diplomacy, senderId, receiverId);
  if (pact) pact.lots += lots;
}

// An offer that expired unanswered: a little trust lost and pressure on the routes between the two holds.
function onOfferExpired(world, offer) {
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return;
  changeTrust(diplomacy, offer.senderId, offer.receiverId, diplomacy.settings.expiredOfferTrust);
  const entry = relation(diplomacy, offer.senderId, offer.receiverId);
  if (entry) entry.expiredOffers += 1;
}

// A delivered aid caravan: the donor earns trust, and a pact between the two counts the lots it carried.
function onAidDelivered(world, shipment) {
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return;
  changeTrust(diplomacy, shipment.senderId, shipment.receiverId, diplomacy.settings.aidTrust);
  diplomacy.totals.aidDelivered += 1;
  const pact = activePact(diplomacy, shipment.senderId, shipment.receiverId);
  if (pact) pact.lots += shipment.lots;
}

// A caravan leaving: every route on its path counts the lots it carries (the busiest road draws a contest).
function onDeparture(world, path, lots) {
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return;
  for (const id of path) diplomacy.routes[id].carried += lots;
}

module.exports = {
  VITAL, activePact, aidAllowance, alliances, changeTrust, createDiplomacy, diplomacySettings, emptyBalances,
  onAidDelivered, onBarterDelivered, onDeparture, onOfferExpired, pactPartners, pairKey, quantize, relation, storeTicks,
};
