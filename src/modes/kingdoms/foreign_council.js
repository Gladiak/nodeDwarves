'use strict';

// The foreign council of every hold (blueprint 4.2, 6 and 9.1): at each barrier the diplomatic upkeep (plots,
// contest stages, pact and request expiry); on each round (every `roundTicks`) one frame of the world after
// the arrivals, eight candidate actions per active hold built from it (slot 0 `noop`, then primary and
// secondary trade proposals, trade acceptance, pact proposal, pact acceptance, aid request or answer, route
// contest), a legality mask, one chosen slot per hold, and a resolver that applies every intent in a fixed
// order with typed outcomes. The rules council chooses here; a learned foreign policy (M6) chooses from the
// same candidates and mask. Pure on the world and RNG-free.

const {
  VITAL, activePact, aidAllowance, changeTrust, pactPartners, pairKey, quantize, relation, storeTicks,
} = require('./diplomacy');
const { GOODS, holdReserveFacts, holdStocks, isHoldActive, setHoldStock } = require('./hold');

const SLOTS = ['noop', 'proposeTrade', 'proposeTrade', 'acceptTrade', 'proposePact', 'acceptPact', 'aid', 'contestRoute'];
// Order in which the resolver applies the chosen intents, by action.
const ORDER = ['acceptAid', 'acceptPact', 'acceptTrade', 'requestAid', 'proposePact', 'contestRoute', 'proposeTrade'];

function market() {
  return require('./market');
}

function kingdom(world, id) {
  return world.kingdoms.find((item) => item.id === id);
}

function reject(diplomacy, reason) {
  diplomacy.totals.rejected[reason] = (diplomacy.totals.rejected[reason] || 0) + 1;
}

// The holds that may propose trades this round: a rotating share, as the M3 rule.
function proposerIds(world) {
  const { settings } = world.market;
  const count = world.kingdoms.length;
  const start = (Math.floor(world.tick / settings.roundTicks) + world.plan.seed) % count;
  return Array.from({ length: Math.ceil(count * settings.proposerShare) }, (_, slot) => world.kingdoms[(start + slot) % count].id);
}

// Rotation order of every hold this round (the proposers first), used to order intents of one action.
function rotation(world) {
  const count = world.kingdoms.length;
  const start = (Math.floor(world.tick / world.market.settings.roundTicks) + world.plan.seed) % count;
  return Array.from({ length: count }, (_, slot) => world.kingdoms[(start + slot) % count].id);
}

// --- Barrier upkeep -------------------------------------------------------------------------------------

// The route that has carried most lots so far among those open now (ties on id), for a scheduled contest.
function busiestRoute(world) {
  const { routeStatus } = market();
  const states = world.market.diplomacy.routes;
  return world.market.routes.filter((route) => routeStatus(world, route) === 'open')
    .sort((a, b) => states[b.id].carried - states[a.id].carried || (a.id < b.id ? -1 : 1))[0] || null;
}

// Start a contest on `route`: the route closes for `contestTicks`, both ends pay the contest's cost in stone
// (wood when stone runs short, never below zero) and their trust falls.
function startContest(world, route, contesterId, cause) {
  const { record } = market();
  const { diplomacy, settings: trade } = world.market;
  const { settings } = diplomacy;
  const state = diplomacy.routes[route.id];
  state.stage = 'contest';
  state.until = quantize(world.tick + settings.contestTicks, trade.barrierTicks);
  state.tension = 0;
  state.contesterId = contesterId;
  const costs = {};
  for (const id of route.endpoints) {
    const hold = kingdom(world, id);
    if (!isHoldActive(hold)) continue;
    let due = settings.contestCostLots;
    const paid = {};
    for (const good of ['stone', 'wood']) {
      const take = Math.min(due, Math.floor(holdStocks(hold)[good]));
      if (take > 0) {
        setHoldStock(hold, good, holdStocks(hold)[good] - take);
        diplomacy.totals.contestCost[good] += take;
        paid[good] = take;
        due -= take;
      }
    }
    costs[id] = paid;
  }
  changeTrust(diplomacy, route.endpoints[0], route.endpoints[1], settings.contestTrust);
  diplomacy.totals.contests += 1;
  record(world, 'contest', { routeId: route.id, endpoints: route.endpoints, contesterId, cause, untilTick: state.until,
    costs });
}

// Plots, contest stages, pact and request expiry, every barrier before the caravans are checked.
function barrierUpkeep(world) {
  const { record } = market();
  const { diplomacy, settings: trade } = world.market;
  const { tick } = world;
  if (!diplomacy) return;
  const { settings } = diplomacy;

  for (const blight of diplomacy.plots.blights) {
    if (tick !== blight.tick) continue;
    const losses = {};
    for (const id of blight.holdIds) {
      const hold = kingdom(world, id);
      if (!isHoldActive(hold)) continue;
      const stock = holdStocks(hold)[blight.good];
      const lost = Math.floor(stock * blight.share);
      if (lost <= 0) continue;
      setHoldStock(hold, blight.good, stock - lost);
      diplomacy.totals.blighted[blight.good] += lost;
      losses[id] = lost;
    }
    record(world, 'blight', { plotId: blight.id, good: blight.good, losses });
  }
  for (const plot of diplomacy.plots.contests) {
    if (tick !== plot.startTick) continue;
    const route = busiestRoute(world);
    if (route) startContest(world, route, null, plot.id);
  }

  for (const route of world.market.routes) {
    const state = diplomacy.routes[route.id];
    if (state.stage === 'contest' && tick >= state.until) {
      state.stage = 'truce';
      state.until = quantize(tick + settings.truceTicks, trade.barrierTicks);
      diplomacy.totals.truces += 1;
      record(world, 'truce', { routeId: route.id, endpoints: route.endpoints, untilTick: state.until });
    } else if (state.stage === 'truce' && tick >= state.until) {
      state.stage = 'calm';
      state.cooldownUntil = tick + settings.contestCooldownTicks;
      state.contesterId = null;
      record(world, 'calm', { routeId: route.id, endpoints: route.endpoints });
    }
  }

  for (const pact of diplomacy.pacts) {
    if (pact.status !== 'active') continue;
    const ended = pact.members.some((id) => !isHoldActive(kingdom(world, id)));
    if (!ended && tick < pact.endTick) continue;
    pact.status = ended ? 'ended' : 'expired';
    const entry = relation(diplomacy, ...pact.members);
    entry.pactCooldownUntil = tick + settings.pactCooldownTicks;
    entry.sinceLastPact = 0;
    if (!ended) {
      changeTrust(diplomacy, pact.members[0], pact.members[1], settings.pactKeptTrust);
      diplomacy.totals.kept += 1;
    }
    record(world, ended ? 'pact_ended' : 'pact_expired', { pactId: pact.id, members: pact.members, lots: pact.lots });
  }

  diplomacy.pactOffers = diplomacy.pactOffers.filter((offer) => {
    if (offer.expiresTick > tick) return true;
    record(world, 'pact_lapsed', { pactOfferId: offer.id, proposerId: offer.proposerId, partnerId: offer.partnerId });
    return false;
  });
  diplomacy.requests = diplomacy.requests.filter((request) => {
    if (request.expiresTick > tick) return true;
    // A pact partner that could have helped and did not breaks the pact.
    const pact = request.ableRounds > 0 && activePact(diplomacy, request.requesterId, request.donorId);
    if (pact) breakPact(world, pact, request.donorId, 'aid_refused');
    record(world, 'aid_lapsed', { requestId: request.id, requesterId: request.requesterId, donorId: request.donorId,
      good: request.good, lots: request.lots });
    return false;
  });
}

function breakPact(world, pact, breakerId, reason) {
  const { record } = market();
  const { diplomacy } = world.market;
  pact.status = 'broken';
  pact.breakerId = breakerId;
  const entry = relation(diplomacy, ...pact.members);
  entry.pactCooldownUntil = world.tick + diplomacy.settings.pactCooldownTicks;
  entry.sinceLastPact = 0;
  changeTrust(diplomacy, pact.members[0], pact.members[1], diplomacy.settings.pactBrokenTrust);
  diplomacy.totals.broken += 1;
  record(world, 'pact_broken', { pactId: pact.id, members: pact.members, breakerId, reason });
}

// Round upkeep before the frame: trust drifts back towards its start, and each calm route's tension follows
// its pressure (a full route, offers between its ends that expired unanswered, low trust between them).
function roundUpkeep(world) {
  const { usedCapacity } = market();
  const { diplomacy } = world.market;
  const { settings } = diplomacy;
  for (const entry of Object.values(diplomacy.relations)) {
    const gap = settings.startTrust - entry.trust;
    entry.trust += Math.sign(gap) * Math.min(Math.abs(gap), settings.driftPerRound);
  }
  for (const route of world.market.routes) {
    const state = diplomacy.routes[route.id];
    const [a, b] = route.endpoints;
    const entry = relation(diplomacy, a, b);
    const expired = entry ? entry.expiredOffers : 0;
    if (entry) entry.expiredOffers = 0;
    if (state.stage !== 'calm') continue;
    if (!isHoldActive(kingdom(world, a)) || !isHoldActive(kingdom(world, b)) || activePact(diplomacy, a, b)) {
      state.tension = 0;
      continue;
    }
    let pressure = 0;
    if (route.path.length && usedCapacity(world.market, route.id) >= route.capacityLots) pressure += 1;
    if (expired > 0) pressure += 1;
    if (entry && entry.trust < settings.tensionTrust) pressure += 1;
    state.tension = pressure > 0 ? state.tension + pressure : Math.max(0, state.tension - 1);
  }
}

// --- Hooks from the market -----------------------------------------------------------------------------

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

function onAidDelivered(world, shipment) {
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return;
  changeTrust(diplomacy, shipment.senderId, shipment.receiverId, diplomacy.settings.aidTrust);
  diplomacy.totals.aidDelivered += 1;
  const pact = activePact(diplomacy, shipment.senderId, shipment.receiverId);
  if (pact) pact.lots += shipment.lots;
}

function onDeparture(world, path, lots) {
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return;
  for (const id of path) diplomacy.routes[id].carried += lots;
}

// --- Frame and candidates ------------------------------------------------------------------------------

// One frame of the round, after the arrivals: every active hold's stock view and this round's proposers.
function roundFrame(world) {
  const { stockView } = market();
  const { settings } = world.market;
  const views = new Map();
  for (const hold of world.kingdoms) {
    if (isHoldActive(hold)) views.set(hold.id, Object.fromEntries(GOODS.map((good) => [good, stockView(hold, settings, good)])));
  }
  const frame = { tick: world.tick, views, proposers: new Set(proposerIds(world)), order: rotation(world) };
  // With temperaments the rules council reads each hold's traits and the state they weigh (read-only).
  const diplomacy = world.market.diplomacy;
  if (diplomacy?.temperaments) {
    frame.temper = { traits: diplomacy.temperaments, settings: diplomacy.settings, relations: diplomacy.relations,
      routes: diplomacy.routes };
  }
  return frame;
}

// Whether the actor's temperament lets the rules council take a valid candidate (always without temperaments):
// a stingy hold answers aid only for trusted holds, a wary one signs pacts only at higher trust, a peaceful one
// contests a road only under much more tension.
function temperAllows(frame, actorId, candidate) {
  const temper = frame.temper;
  const traits = temper?.traits[actorId];
  if (!traits) return true;
  const { settings } = temper;
  const spans = settings.temperaments;
  const lack = (trait) => 1 - traits[trait] / 10000;
  const trust = () => temper.relations[pairKey(actorId, candidate.targetId)]?.trust ?? settings.startTrust;
  if (candidate.action === 'acceptAid') return trust() >= lack('generosity') * spans.aidTrustSpan;
  if (candidate.action === 'proposePact' || candidate.action === 'acceptPact') {
    return trust() >= settings.pactTrust + lack('sociability') * spans.pactTrustSpan;
  }
  if (candidate.action === 'contestRoute') {
    const tension = temper.routes[candidate.routeId]?.tension ?? 0;
    return tension >= settings.tensionThreshold * (1 + lack('belligerence') * spans.contestTensionSpan);
  }
  return true;
}

function suitable(from, to, { good, lots }) {
  return from[good].stock - lots >= from[good].reserve && to[good].headroom >= lots;
}

function reachable(world, a, b, lots = 0) {
  return market().findRoutePath(world, a, b, lots);
}

// The ranked barters the actor could propose this round, one per partner, best coverage first.
function tradeProposals(world, frame, actorId) {
  const { bestBarter, pathRoutes, usedCapacity } = market();
  const { settings, offers } = world.market;
  const diplomacy = world.market.diplomacy;
  const partners = new Set(diplomacy ? pactPartners(diplomacy, actorId) : []);
  const list = [];
  for (const partner of world.kingdoms) {
    if (partner.id === actorId || !frame.views.has(partner.id)
        || offers.some(({ senderId, receiverId }) => senderId === actorId && receiverId === partner.id)) continue;
    const route = reachable(world, actorId, partner.id);
    if (!route) continue;
    const legs = pathRoutes(world, route.path);
    if (legs.some((leg) => usedCapacity(world.market, leg.id) >= leg.capacityLots)) continue;
    const capacity = Math.min(...legs.map(({ capacityLots }) => capacityLots));
    const barter = bestBarter(settings, frame.views.get(actorId), frame.views.get(partner.id),
      Math.min(settings.maxLotsPerLeg, Math.floor(capacity / 2)));
    if (barter) list.push({ ...barter, receiverId: partner.id, pact: partners.has(partner.id) });
  }
  // Best coverage first; a pact partner first among equals; then the partners' order in the world.
  return list.sort((a, b) => b.covered - a.covered || Number(b.pact) - Number(a.pact));
}

// The first offer addressed to the actor that it could legally accept now (pact partners' offers first,
// then creation order), and whether it covers a shortage.
function acceptableOffer(world, frame, actorId) {
  const diplomacy = world.market.diplomacy;
  const partners = new Set(diplomacy ? pactPartners(diplomacy, actorId) : []);
  const offers = world.market.offers.filter((offer) => offer.receiverId === actorId && offer.createdTick < world.tick
    && offer.expiresTick > world.tick && frame.views.has(offer.senderId))
    .sort((a, b) => Number(partners.has(b.senderId)) - Number(partners.has(a.senderId)) || a.id - b.id);
  for (const offer of offers) {
    if (!reachable(world, offer.senderId, actorId)) continue;
    const from = frame.views.get(offer.senderId);
    const to = frame.views.get(actorId);
    if (!suitable(from, to, offer.give) || !suitable(to, from, offer.want)) continue;
    const useful = to[offer.give.good].shortage > 0 || from[offer.want.good].shortage > 0;
    return { offer, useful };
  }
  return null;
}

// Whether two holds may sign a pact now.
function pactEligible(world, a, b) {
  const diplomacy = world.market.diplomacy;
  const entry = relation(diplomacy, a, b);
  if (!entry || activePact(diplomacy, a, b) || world.tick < entry.pactCooldownUntil) return false;
  if (entry.trust < diplomacy.settings.pactTrust || entry.sinceLastPact < diplomacy.settings.pactMinDeliveries) return false;
  if (!isHoldActive(kingdom(world, a)) || !isHoldActive(kingdom(world, b))) return false;
  const contested = world.market.routes.some((route) => route.endpoints.includes(a) && route.endpoints.includes(b)
    && diplomacy.routes[route.id].stage === 'contest');
  return !contested && Boolean(reachable(world, a, b));
}

// The vital good the actor needs aid for (fewest ticks of store under `aidStoreTicks`), with the lots asked.
function aidNeed(world, frame, actorId) {
  const { settings } = world.market.diplomacy;
  const hold = kingdom(world, actorId);
  let best = null;
  for (const good of VITAL) {
    const ticks = storeTicks(hold, good);
    if (!(ticks < settings.aidStoreTicks)) continue;
    // Enough to lift the store back to `aidStoreTicks` of need, within one request's cap.
    const { need } = holdReserveFacts(hold, good);
    const lots = Math.min(settings.aidMaxLots, Math.max(1, Math.ceil(need * settings.aidStoreTicks - holdStocks(hold)[good])));
    if (!best || ticks < best.ticks) best = { good, lots, ticks };
  }
  return best;
}

// The donor an aid request goes to: pact partners first, then trust, then id, among reachable active holds
// with a surplus of the good and allowance left.
function aidDonor(world, frame, actorId, good) {
  const diplomacy = world.market.diplomacy;
  const partners = new Set(pactPartners(diplomacy, actorId));
  return world.kingdoms.filter((hold) => hold.id !== actorId && frame.views.has(hold.id)
    && frame.views.get(hold.id)[good].surplus >= 1 && aidAllowance(diplomacy, hold.id, actorId, world.tick) > 0
    && reachable(world, hold.id, actorId))
    .sort((a, b) => Number(partners.has(b.id)) - Number(partners.has(a.id))
      || relation(diplomacy, b.id, actorId).trust - relation(diplomacy, a.id, actorId).trust
      || (a.id < b.id ? -1 : 1))[0] || null;
}

// Lots a donor can send for a request now: its surplus, the request, its allowance and the free capacity.
function aidLots(world, frame, request) {
  const diplomacy = world.market.diplomacy;
  const view = frame.views.get(request.donorId);
  if (!view || !frame.views.has(request.requesterId)) return 0;
  const lots = Math.min(request.lots, view[request.good].surplus,
    aidAllowance(diplomacy, request.donorId, request.requesterId, world.tick));
  if (lots < 1) return 0;
  return reachable(world, request.donorId, request.requesterId, lots) ? lots : 0;
}

// The actor's route under the highest tension it may contest now, or null.
function contestableRoute(world, actorId) {
  const { routeStatus } = market();
  const diplomacy = world.market.diplomacy;
  const { settings } = diplomacy;
  const contests = Object.values(diplomacy.routes).filter((state) => state.stage === 'contest').length;
  if (contests >= settings.maxContests) return null;
  return world.market.routes.filter((route) => {
    const state = diplomacy.routes[route.id];
    return route.endpoints.includes(actorId) && state.stage === 'calm' && state.tension >= settings.tensionThreshold
      && world.tick >= state.cooldownUntil && routeStatus(world, route) === 'open'
      && !activePact(diplomacy, route.endpoints[0], route.endpoints[1]);
  }).sort((a, b) => diplomacy.routes[b.id].tension - diplomacy.routes[a.id].tension || (a.id < b.id ? -1 : 1))[0] || null;
}

// The eight candidates of one active hold, slot by slot, each with its `valid` flag (the mask) and the exact
// parameters the resolver will check again.
function candidatesFor(world, frame, actorId) {
  const diplomacy = world.market.diplomacy;
  const base = (slot, extra) => ({ slot, action: SLOTS[slot], valid: false, id: `${frame.tick}:${actorId}:${slot}`, ...extra });
  const list = [base(0, { valid: true })];
  const proposals = tradeProposals(world, frame, actorId);
  for (const index of [0, 1]) {
    const proposal = proposals[index];
    list.push(base(1 + index, proposal ? { valid: true, targetId: proposal.receiverId, give: proposal.give,
      want: proposal.want, covered: proposal.covered } : {}));
  }
  const acceptable = acceptableOffer(world, frame, actorId);
  list.push(base(3, acceptable ? { valid: true, offerId: acceptable.offer.id, targetId: acceptable.offer.senderId,
    useful: acceptable.useful } : {}));
  if (!diplomacy) {
    for (let slot = 4; slot < SLOTS.length; slot += 1) list.push(base(slot));
    return list;
  }
  const pactTarget = world.kingdoms.filter((hold) => hold.id !== actorId && pactEligible(world, actorId, hold.id)
    && !diplomacy.pactOffers.some((offer) => offer.members.includes(actorId) && offer.members.includes(hold.id)))
    .sort((a, b) => relation(diplomacy, b.id, actorId).trust - relation(diplomacy, a.id, actorId).trust
      || (a.id < b.id ? -1 : 1))[0];
  list.push(base(4, pactTarget ? { valid: true, targetId: pactTarget.id } : {}));
  const pactOffer = diplomacy.pactOffers.filter((offer) => offer.partnerId === actorId && offer.createdTick < world.tick
    && pactEligible(world, offer.proposerId, actorId)).sort((a, b) => a.id - b.id)[0];
  list.push(base(5, pactOffer ? { valid: true, pactOfferId: pactOffer.id, targetId: pactOffer.proposerId } : {}));
  // Slot 6 answers a request addressed to the actor if there is one, else asks for aid when in need.
  const request = diplomacy.requests.filter((item) => item.donorId === actorId && item.createdTick < world.tick)
    .sort((a, b) => a.id - b.id)[0];
  if (request) {
    const lots = aidLots(world, frame, request);
    list.push(base(6, { action: 'acceptAid', valid: lots > 0, requestId: request.id, targetId: request.requesterId,
      good: request.good, lots }));
  } else {
    const need = !diplomacy.requests.some((item) => item.requesterId === actorId) && aidNeed(world, frame, actorId);
    const donor = need && aidDonor(world, frame, actorId, need.good);
    list.push(base(6, donor ? { action: 'requestAid', valid: true, targetId: donor.id, good: need.good, lots: need.lots }
      : { action: 'requestAid' }));
  }
  const route = contestableRoute(world, actorId);
  list.push(base(7, route ? { valid: true, routeId: route.id,
    targetId: route.endpoints[0] === actorId ? route.endpoints[1] : route.endpoints[0] } : {}));
  return list;
}

// The rules council's choice among valid candidates: answer aid, sign pacts, accept useful trades, ask for
// aid, propose pacts, contest a tense route, and propose a trade only in its proposing turn; with
// temperaments each hold weighs aid, pacts and contests by its own traits (`temperAllows`).
function rulesChoice(frame, actorId, candidates) {
  const valid = (slot) => candidates[slot].valid && temperAllows(frame, actorId, candidates[slot]);
  if (valid(6) && candidates[6].action === 'acceptAid') return 6;
  if (valid(5)) return 5;
  if (valid(3) && candidates[3].useful) return 3;
  if (valid(6)) return 6;
  if (valid(4)) return 4;
  if (valid(7)) return 7;
  if (valid(1) && frame.proposers.has(actorId)) return 1;
  return 0;
}

// --- Resolver ------------------------------------------------------------------------------------------

function sequence(world) {
  return ++world.market.sequence;
}

// Apply one chosen intent; returns an outcome ('done' or the reason it could not be applied).
function applyIntent(world, frame, intent, involved) {
  const { acceptBarter, findRoutePath, proposeBarter, record } = market();
  const diplomacy = world.market.diplomacy;
  const { actorId, candidate } = intent;
  switch (candidate.action) {
    case 'acceptTrade': {
      const offer = world.market.offers.find(({ id }) => id === candidate.offerId);
      if (!offer) return 'stale';
      involved.add(offer.senderId).add(actorId);
      const result = acceptBarter(world, actorId, offer.id);
      return result.shipment ? 'done' : result.reason;
    }
    case 'proposeTrade': {
      if (involved.has(actorId)) return 'busy';
      return proposeBarter(world, actorId, candidate.give, candidate.want, candidate.targetId) ? 'done' : 'invalid';
    }
    case 'proposePact': {
      if (!pactEligible(world, actorId, candidate.targetId)
          || diplomacy.pactOffers.some((offer) => offer.members.includes(actorId) && offer.members.includes(candidate.targetId))) {
        return 'stale';
      }
      const id = record(world, 'pact_offered', { proposerId: actorId, partnerId: candidate.targetId });
      diplomacy.pactOffers.push({ id, proposerId: actorId, partnerId: candidate.targetId,
        members: [actorId, candidate.targetId].sort(), createdTick: world.tick,
        expiresTick: world.tick + diplomacy.settings.requestLifetimeTicks });
      return 'done';
    }
    case 'acceptPact': {
      const index = diplomacy.pactOffers.findIndex(({ id }) => id === candidate.pactOfferId);
      const offer = diplomacy.pactOffers[index];
      if (!offer || !pactEligible(world, offer.proposerId, actorId)) return 'stale';
      diplomacy.pactOffers.splice(index, 1);
      const endTick = quantize(world.tick + diplomacy.settings.pactTicks, world.market.settings.barrierTicks);
      const id = record(world, 'pact_signed', { pactOfferId: offer.id, members: offer.members, proposerId: offer.proposerId,
        endTick });
      diplomacy.pacts.push({ id, members: offer.members, proposerId: offer.proposerId, startTick: world.tick, endTick,
        lots: 0, maxLots: diplomacy.settings.pactMaxLots, status: 'active' });
      diplomacy.totals.pacts += 1;
      return 'done';
    }
    case 'requestAid': {
      if (diplomacy.requests.some((item) => item.requesterId === actorId)) return 'stale';
      if (!frame.views.has(candidate.targetId) || aidAllowance(diplomacy, candidate.targetId, actorId, world.tick) <= 0) {
        return 'stale';
      }
      const id = record(world, 'aid_requested', { requesterId: actorId, donorId: candidate.targetId, good: candidate.good,
        lots: candidate.lots });
      diplomacy.requests.push({ id, requesterId: actorId, donorId: candidate.targetId, good: candidate.good,
        lots: candidate.lots, createdTick: world.tick, expiresTick: world.tick + diplomacy.settings.requestLifetimeTicks,
        ableRounds: 0 });
      diplomacy.totals.aidRequested += 1;
      return 'done';
    }
    case 'acceptAid': {
      const index = diplomacy.requests.findIndex(({ id }) => id === candidate.requestId);
      const request = diplomacy.requests[index];
      if (!request) return 'stale';
      const lots = Math.min(candidate.lots, aidLots(world, roundFrame(world), request));
      if (lots < 1) return 'reserve';
      const route = findRoutePath(world, request.donorId, request.requesterId, lots);
      if (!route) return 'capacity';
      const donor = kingdom(world, request.donorId);
      // Never below the donor's trade reserve (aidLots already keeps to its surplus).
      if (holdStocks(donor)[request.good] - lots < market().stockView(donor, world.market.settings, request.good).reserve) {
        return 'reserve';
      }
      setHoldStock(donor, request.good, holdStocks(donor)[request.good] - lots);
      diplomacy.requests.splice(index, 1);
      world.market.totals.departed[request.good] += lots;
      const entry = relation(diplomacy, request.donorId, request.requesterId);
      entry.aidLog = entry.aidLog.filter((item) => item.tick > world.tick - diplomacy.settings.aidWindowTicks);
      entry.aidLog.push({ tick: world.tick, donorId: request.donorId, lots });
      entry.aidCooldownUntil = world.tick + diplomacy.settings.aidCooldownTicks;
      const arrivalTick = world.tick + route.ticks;
      const give = { good: request.good, lots };
      const id = record(world, 'aid_sent', { requestId: request.id, senderId: request.donorId, receiverId: request.requesterId,
        give, arrivalTick, path: route.path });
      world.market.transit.push({ id, kind: 'aid', requestId: request.id, senderId: request.donorId,
        receiverId: request.requesterId, give, want: null, lots, path: route.path, departureTick: world.tick, arrivalTick });
      onDeparture(world, route.path, lots);
      diplomacy.totals.aidSent += 1;
      diplomacy.totals.aidLots[request.good] += lots;
      return 'done';
    }
    case 'contestRoute': {
      const route = world.market.routes.find(({ id }) => id === candidate.routeId);
      if (!route || contestableRoute(world, actorId)?.id !== route.id) return 'stale';
      startContest(world, route, actorId, 'tension');
      return 'done';
    }
    default:
      return 'noop';
  }
}

// Every active hold's chosen slot among its frame-time candidates. `choose(actorId, candidates, frame)` returns
// a slot (the rules council when omitted); an invalid choice is a contract error.
function chooseIntents(world, frame, choose, candidatesByActor = null) {
  const pick = choose || ((actorId, candidates) => rulesChoice(frame, actorId, candidates));
  const intents = [];
  for (const actorId of frame.order) {
    if (!frame.views.has(actorId)) continue;
    const candidates = candidatesByActor ? candidatesByActor.get(actorId) : candidatesFor(world, frame, actorId);
    const slot = pick(actorId, candidates, frame);
    if (!Number.isInteger(slot) || !candidates[slot]?.valid) {
      throw new Error(`Foreign council of ${actorId} chose an invalid slot ${slot}.`);
    }
    intents.push({ actorId, slot, candidates, candidate: candidates[slot] });
  }
  return intents;
}

// Apply a round's intents in the fixed order: by action, then offers and requests by id, other actions by
// the round's rotation. Returns each intent's outcome.
function resolveIntents(world, frame, intents) {
  const position = new Map(frame.order.map((id, index) => [id, index]));
  const key = (intent) => intent.candidate.offerId ?? intent.candidate.requestId ?? intent.candidate.pactOfferId ?? null;
  const ordered = intents.filter(({ candidate }) => candidate.action !== 'noop').sort((a, b) =>
    ORDER.indexOf(a.candidate.action) - ORDER.indexOf(b.candidate.action)
    || (key(a) ?? 0) - (key(b) ?? 0)
    || position.get(a.actorId) - position.get(b.actorId));
  // A donor that could have answered a request this round is on record, whatever it chose (a pact partner
  // that lets the request lapse after that breaks the pact).
  for (const { candidates } of intents) {
    const answer = candidates[6];
    if (answer.action !== 'acceptAid' || !answer.valid) continue;
    const request = world.market.diplomacy.requests.find(({ id }) => id === answer.requestId);
    if (request) request.ableRounds += 1;
  }
  const involved = new Set();
  const outcomes = [];
  for (const intent of ordered) {
    const outcome = applyIntent(world, frame, intent, involved);
    if (outcome !== 'done' && world.market.diplomacy) reject(world.market.diplomacy, `${intent.candidate.action}:${outcome}`);
    outcomes.push({ actorId: intent.actorId, slot: intent.slot, action: intent.candidate.action, outcome });
  }
  return outcomes;
}

// Open a foreign round: the round's upkeep, then one frame and every active hold's candidates and mask.
function openRound(world, { upkeep = true } = {}) {
  // Restoring a snapshot taken with the round open reopens it without a second upkeep.
  if (upkeep && world.market.diplomacy) roundUpkeep(world);
  const frame = roundFrame(world);
  const candidates = new Map();
  for (const actorId of frame.order) if (frame.views.has(actorId)) candidates.set(actorId, candidatesFor(world, frame, actorId));
  return { tick: world.tick, frame, candidates };
}

// Close an open round with every hold's choice (`choose`, the rules council when omitted) and resolve it.
function closeRound(world, opened, choose) {
  if (opened.tick !== world.tick) throw new Error(`Foreign round of tick ${opened.tick} closed at tick ${world.tick}.`);
  const intents = chooseIntents(world, opened.frame, choose, opened.candidates);
  return { frame: opened.frame, intents, outcomes: resolveIntents(world, opened.frame, intents) };
}

// One foreign round: upkeep, frame, choices, resolution. `choose` lets a learned policy pick the slots.
function foreignRound(world, choose) {
  return closeRound(world, openRound(world), choose);
}

module.exports = {
  ORDER, SLOTS, barrierUpkeep, candidatesFor, chooseIntents, closeRound, foreignRound, onAidDelivered, onBarterDelivered,
  onDeparture, onOfferExpired, openRound, pactEligible, resolveIntents, roundFrame, roundUpkeep, rulesChoice, startContest,
};
