'use strict';

// The foreign council of every hold (blueprint 4.2, 6 and 9.1): at each barrier the diplomatic upkeep (plots,
// contest stages, pact and request expiry); on each round (every `roundTicks`) one frame of the world after
// the arrivals, eight candidate actions per active hold built from it (slot 0 `noop`, then primary and
// secondary trade proposals, trade acceptance, pact proposal, pact acceptance, aid request or answer, route
// contest), a legality mask, one chosen slot per hold, and a resolver that applies every intent in a fixed
// order with typed outcomes. The rules council chooses here; `world.foreignChoose` may pick from the same
// candidates and mask instead (a seam for tests). Pure on the world and RNG-free.

const {
  VITAL, activePact, aidAllowance, changeTrust, onAidDelivered, onBarterDelivered, onDeparture, onOfferExpired,
  pactPartners, quantize, relation, storeTicks,
} = require('./diplomacy');
const { GOODS, holdReserveFacts, holdStocks, isHoldActive, setHoldStock } = require('./hold');
const {
  acceptBarter, bestBarter, findRoutePath, pathRoutes, proposeBarter, record, routeStatus, stockView, usedCapacity,
} = require('./market_core');

const SLOTS = ['noop', 'proposeTrade', 'proposeTrade', 'acceptTrade', 'proposePact', 'acceptPact', 'aid', 'contestRoute'];
// Order in which the resolver applies the chosen intents, by action.
const ORDER = ['acceptAid', 'acceptPact', 'acceptTrade', 'requestAid', 'proposePact', 'contestRoute', 'proposeTrade'];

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
  const states = world.market.diplomacy.routes;
  return world.market.routes.filter((route) => routeStatus(world, route) === 'open')
    .sort((a, b) => states[b.id].carried - states[a.id].carried || (a.id < b.id ? -1 : 1))[0] || null;
}

// Start a contest on `route`: the route closes for `contestTicks`, both ends pay the contest's cost in stone
// (wood when stone runs short, never below zero) and their trust falls.
function startContest(world, route, contesterId, cause) {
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

// --- Frame and candidates ------------------------------------------------------------------------------

// One frame of the round, after the arrivals: every active hold's stock view and this round's proposers.
function roundFrame(world) {
  const { settings } = world.market;
  const views = new Map();
  for (const hold of world.kingdoms) {
    if (isHoldActive(hold)) views.set(hold.id, Object.fromEntries(GOODS.map((good) => [good, stockView(hold, settings, good)])));
  }
  return { tick: world.tick, views, proposers: new Set(proposerIds(world)), order: rotation(world) };
}

function suitable(from, to, { good, lots }) {
  return from[good].stock - lots >= from[good].reserve && to[good].headroom >= lots;
}

function reachable(world, a, b, lots = 0) {
  return findRoutePath(world, a, b, lots);
}

// The ranked barters the actor could propose this round, one per partner, best coverage first (the partner
// `prefer` names first, a realm player's pick).
function tradeProposals(world, frame, actorId, prefer = null) {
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
  const first = prefer?.action === 'proposeTrade' ? prefer.targetId : undefined;
  return list.sort((a, b) => Number(b.receiverId === first) - Number(a.receiverId === first)
    || b.covered - a.covered || Number(b.pact) - Number(a.pact));
}

// The first offer addressed to the actor that it could legally accept now (pact partners' offers first,
// then creation order), and whether it covers a shortage.
function acceptableOffer(world, frame, actorId, prefer = null) {
  const diplomacy = world.market.diplomacy;
  const partners = new Set(diplomacy ? pactPartners(diplomacy, actorId) : []);
  const first = prefer?.offerId;
  const offers = world.market.offers.filter((offer) => offer.receiverId === actorId && offer.createdTick < world.tick
    && offer.expiresTick > world.tick && frame.views.has(offer.senderId))
    .sort((a, b) => Number(b.id === first) - Number(a.id === first)
      || Number(partners.has(b.senderId)) - Number(partners.has(a.senderId)) || a.id - b.id);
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
function contestableRoute(world, actorId, prefer = null) {
  const diplomacy = world.market.diplomacy;
  const { settings } = diplomacy;
  const contests = Object.values(diplomacy.routes).filter((state) => state.stage === 'contest').length;
  if (contests >= settings.maxContests) return null;
  return world.market.routes.filter((route) => {
    const state = diplomacy.routes[route.id];
    return route.endpoints.includes(actorId) && state.stage === 'calm' && state.tension >= settings.tensionThreshold
      && world.tick >= state.cooldownUntil && routeStatus(world, route) === 'open'
      && !activePact(diplomacy, route.endpoints[0], route.endpoints[1]);
  }).sort((a, b) => Number(b.id === prefer?.routeId) - Number(a.id === prefer?.routeId)
    || diplomacy.routes[b.id].tension - diplomacy.routes[a.id].tension || (a.id < b.id ? -1 : 1))[0] || null;
}

// The eight candidates of one active hold, slot by slot, each with its `valid` flag (the mask) and the exact
// parameters the resolver will check again.
function candidatesFor(world, frame, actorId, prefer = null) {
  const diplomacy = world.market.diplomacy;
  const base = (slot, extra) => ({ slot, action: SLOTS[slot], valid: false, id: `${frame.tick}:${actorId}:${slot}`, ...extra });
  const list = [base(0, { valid: true })];
  const proposals = tradeProposals(world, frame, actorId, prefer);
  for (const index of [0, 1]) {
    const proposal = proposals[index];
    list.push(base(1 + index, proposal ? { valid: true, targetId: proposal.receiverId, give: proposal.give,
      want: proposal.want, covered: proposal.covered } : {}));
  }
  const acceptable = acceptableOffer(world, frame, actorId, prefer);
  list.push(base(3, acceptable ? { valid: true, offerId: acceptable.offer.id, targetId: acceptable.offer.senderId,
    useful: acceptable.useful } : {}));
  if (!diplomacy) {
    for (let slot = 4; slot < SLOTS.length; slot += 1) list.push(base(slot));
    return list;
  }
  const pactTarget = world.kingdoms.filter((hold) => hold.id !== actorId && pactEligible(world, actorId, hold.id)
    && !diplomacy.pactOffers.some((offer) => offer.members.includes(actorId) && offer.members.includes(hold.id)))
    .sort((a, b) => Number(prefer?.action === 'proposePact' && b.id === prefer.targetId)
      - Number(prefer?.action === 'proposePact' && a.id === prefer.targetId)
      || relation(diplomacy, b.id, actorId).trust - relation(diplomacy, a.id, actorId).trust
      || (a.id < b.id ? -1 : 1))[0];
  list.push(base(4, pactTarget ? { valid: true, targetId: pactTarget.id } : {}));
  const pactOffer = diplomacy.pactOffers.filter((offer) => offer.partnerId === actorId && offer.createdTick < world.tick
    && pactEligible(world, offer.proposerId, actorId))
    .sort((a, b) => Number(b.id === prefer?.pactOfferId) - Number(a.id === prefer?.pactOfferId) || a.id - b.id)[0];
  list.push(base(5, pactOffer ? { valid: true, pactOfferId: pactOffer.id, targetId: pactOffer.proposerId } : {}));
  // Slot 6 answers a request addressed to the actor if there is one, else asks for aid when in need.
  const request = diplomacy.requests.filter((item) => item.donorId === actorId && item.createdTick < world.tick)
    .sort((a, b) => Number(b.id === prefer?.requestId) - Number(a.id === prefer?.requestId) || a.id - b.id)[0];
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
  const route = contestableRoute(world, actorId, prefer);
  list.push(base(7, route ? { valid: true, routeId: route.id,
    targetId: route.endpoints[0] === actorId ? route.endpoints[1] : route.endpoints[0] } : {}));
  return list;
}

// The rules council's priorities: answer aid, sign pacts, accept useful trades, ask for aid, propose pacts,
// contest a tense route, and propose a trade only in its proposing turn.
const RULES = Object.freeze({ order: Object.freeze(['acceptAid', 'acceptPact', 'acceptTrade', 'requestAid', 'proposePact',
  'contestRoute', 'proposeTrade']), proposeEveryRound: false, acceptAnyTrade: false });

// The rules of a hold: a realm world's neighbour plays its character (`kingdoms.realm.characters`: its priorities,
// whether it proposes every round and accepts trades it does not need), every other hold the council's rules.
function holdRules(world, actorId) {
  const character = kingdom(world, actorId)?.neighbour?.character;
  const rule = character ? world.realm?.config?.kingdoms?.realm?.characters?.[character] : null;
  return rule ? { ...RULES, ...rule } : RULES;
}

// The slot one priority names among the candidates, or null when it cannot be played.
function prioritySlot(priority, frame, actorId, candidates, rule) {
  const valid = (slot) => candidates[slot].valid;
  switch (priority) {
    case 'acceptAid': return valid(6) && candidates[6].action === 'acceptAid' ? 6 : null;
    case 'acceptPact': return valid(5) ? 5 : null;
    case 'acceptTrade': return valid(3) && (candidates[3].useful || rule.acceptAnyTrade) ? 3 : null;
    case 'requestAid': return valid(6) && candidates[6].action === 'requestAid' ? 6 : null;
    case 'proposePact': return valid(4) ? 4 : null;
    case 'contestRoute': return valid(7) ? 7 : null;
    case 'proposeTrade': return valid(1) && (rule.proposeEveryRound || frame.proposers.has(actorId)) ? 1 : null;
    default: return null;
  }
}

// The rules' choice among valid candidates: the first priority of `rule` (the council's by default) that can be
// played, else nothing. A candidate in `skip` (by slot) is passed over.
function rulesChoice(frame, actorId, candidates, rule = RULES, skip = null) {
  for (const priority of rule.order) {
    const slot = prioritySlot(priority, frame, actorId, candidates, rule);
    if (slot !== null && !skip?.has(slot)) return slot;
  }
  return 0;
}

// --- Resolver ------------------------------------------------------------------------------------------

function sequence(world) {
  return ++world.market.sequence;
}

// Apply one chosen intent; returns an outcome ('done' or the reason it could not be applied).
function applyIntent(world, frame, intent, involved) {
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
      if (holdStocks(donor)[request.good] - lots < stockView(donor, world.market.settings, request.good).reserve) {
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
      if (!route || contestableRoute(world, actorId, world.realm ? { routeId: route.id } : null)?.id !== route.id) return 'stale';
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
  const pick = choose || ((actorId, candidates) => rulesChoice(frame, actorId, candidates, holdRules(world, actorId)));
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

// One foreign round: the round's upkeep, one frame, every active hold's candidates and mask (a hold's trade
// proposals to its `prefer` partner first), the choices (`choose`, the rules council when omitted) and the
// resolution.
function foreignRound(world, choose, prefer = null) {
  if (world.market.diplomacy) roundUpkeep(world);
  const frame = roundFrame(world);
  const candidates = new Map();
  for (const actorId of frame.order) {
    if (frame.views.has(actorId)) candidates.set(actorId, candidatesFor(world, frame, actorId, prefer?.[actorId] ?? null));
  }
  const intents = chooseIntents(world, frame, choose, candidates);
  return { frame, intents, outcomes: resolveIntents(world, frame, intents) };
}

module.exports = {
  ORDER, RULES, SLOTS, barrierUpkeep, holdRules, candidatesFor, chooseIntents, foreignRound, onAidDelivered, onBarterDelivered,
  onDeparture, onOfferExpired, pactEligible, resolveIntents, roundFrame, roundUpkeep, rulesChoice, startContest,
};
