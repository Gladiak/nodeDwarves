'use strict';

// The player's diplomacy in a realm world (`kingdoms.realm.player`, LIFE_SIM.md 5.8, decision 14): at each foreign
// round the realm plays the move the player picked for it, when that move is among the round's valid candidates,
// and the council's rules otherwise (the player silent). An offer, a pact or an aid request the player refused is
// never taken up by the rules. A neighbour's proposal to the realm brings an envoy: a card the interface shows
// (2A), answered by the player or left to the council. The state is the world's (`world.realm.player`), saved
// with it; RNG-free.

const { RULES, candidatesFor, holdRules, rulesChoice } = require('./foreign_council');

const ENVOY_LIMIT = 8;

function playerSettings(world) {
  return world.realm?.config?.kingdoms?.realm?.player || { enabled: false };
}

// The realm's state of play, created on first use.
function playerState(world) {
  if (!world.realm) return null;
  if (!world.realm.player) {
    world.realm.player = { pick: null, refused: { offers: [], pactOffers: [], requests: [] }, envoys: [], last: null,
      history: [] };
  }
  return world.realm.player;
}

function realmId(world) {
  return world.realm ? world.kingdoms[0].id : null;
}

// Whether a candidate is the move `pick` names: the same action, partner and offer, pact offer, request or route.
function matches(candidate, pick) {
  if (!candidate.valid || candidate.action !== pick.action) return false;
  if (pick.targetId !== undefined && candidate.targetId !== pick.targetId) return false;
  for (const key of ['offerId', 'pactOfferId', 'requestId', 'routeId']) {
    if (pick[key] !== undefined && candidate[key] !== pick[key]) return false;
  }
  return true;
}

// The candidates the player refused (their offer, pact offer or request is on the refused lists), by slot.
function refusedSlots(state, candidates) {
  const slots = new Set();
  candidates.forEach((candidate, slot) => {
    if ((candidate.offerId !== undefined && state.refused.offers.includes(candidate.offerId))
        || (candidate.pactOfferId !== undefined && state.refused.pactOffers.includes(candidate.pactOfferId))
        || (candidate.action === 'acceptAid' && state.refused.requests.includes(candidate.requestId))) slots.add(slot);
  });
  return slots;
}

// The realm's move among the round's candidates: the player's pick when it is valid, else the council's rules
// with the refused proposals passed over. Returns { slot, by } with `by` 'player' or 'council'.
function realmSlot(world, frame, candidates) {
  const state = playerState(world);
  if (state.pick) {
    const slot = candidates.findIndex((candidate) => matches(candidate, state.pick));
    if (slot >= 0) return { slot, by: 'player' };
  }
  return { slot: rulesChoice(frame, realmId(world), candidates, RULES, refusedSlots(state, candidates)), by: 'council' };
}

// The chooser of a realm world's round: the realm by realmSlot, every other hold by its rules.
function realmChooser(world) {
  const id = realmId(world);
  return (actorId, candidates, frame) => {
    if (actorId !== id) return rulesChoice(frame, actorId, candidates, holdRules(world, actorId));
    const choice = realmSlot(world, frame, candidates);
    playerState(world).choice = { tick: frame.tick, slot: choice.slot, by: choice.by };
    return choice.slot;
  };
}

// The player's pick, which the realm's candidates put first among their kind (the partner of a trade or a pact,
// the offer, pact offer or request answered), or null.
function preferredPartner(world) {
  return playerState(world)?.pick || null;
}

// After a round: the realm's outcome kept for the interface, the pick spent, stale refusals dropped, and an envoy
// queued for every proposal a neighbour made to the realm this round.
function afterRealmRound(world, round) {
  const state = playerState(world);
  const id = realmId(world);
  const outcome = round.outcomes.find(({ actorId }) => actorId === id) || null;
  const intent = round.intents.find(({ actorId }) => actorId === id) || null;
  state.last = { tick: world.tick, by: state.choice?.by || 'council', action: intent?.candidate.action || 'noop',
    targetId: intent?.candidate.targetId ?? null, outcome: outcome?.outcome || 'noop' };
  state.history = [state.last, ...state.history].slice(0, 12);
  delete state.choice;
  state.pick = null;
  const { offers } = world.market;
  const diplomacy = world.market.diplomacy;
  state.refused.offers = state.refused.offers.filter((offerId) => offers.some(({ id: other }) => other === offerId));
  state.refused.pactOffers = state.refused.pactOffers.filter((offerId) => diplomacy.pactOffers.some(({ id: other }) => other === offerId));
  state.refused.requests = state.refused.requests.filter((requestId) => diplomacy.requests.some(({ id: other }) => other === requestId));
  if (!playerSettings(world).envoys) return;
  const fresh = [
    ...offers.filter((offer) => offer.receiverId === id && offer.createdTick === world.tick)
      .map((offer) => ({ kind: 'trade', offerId: offer.id, fromId: offer.senderId, give: offer.give, want: offer.want,
        expiresTick: offer.expiresTick })),
    ...diplomacy.pactOffers.filter((offer) => offer.partnerId === id && offer.createdTick === world.tick)
      .map((offer) => ({ kind: 'pact', pactOfferId: offer.id, fromId: offer.proposerId, expiresTick: offer.expiresTick })),
    ...diplomacy.requests.filter((request) => request.donorId === id && request.createdTick === world.tick)
      .map((request) => ({ kind: 'aid', requestId: request.id, fromId: request.requesterId, good: request.good,
        lots: request.lots, expiresTick: request.expiresTick })),
  ];
  state.envoys = [...liveEnvoys(world), ...fresh].slice(-ENVOY_LIMIT);
}

// The envoys still waiting whose proposal still stands.
function liveEnvoys(world) {
  const state = playerState(world);
  if (!state) return [];
  const { offers } = world.market;
  const diplomacy = world.market.diplomacy;
  return state.envoys.filter((envoy) => (envoy.kind === 'trade' ? offers.some(({ id }) => id === envoy.offerId)
    : envoy.kind === 'pact' ? diplomacy.pactOffers.some(({ id }) => id === envoy.pactOfferId)
      : diplomacy.requests.some(({ id }) => id === envoy.requestId)));
}

// The move the player picks for the realm's next round ({ action, targetId, offerId, ... }), or null to leave the
// round to the council.
function setPick(world, pick) {
  const state = playerState(world);
  if (!state) return false;
  state.pick = pick ? { ...pick } : null;
  return true;
}

// The player's answer to the first envoy: 'accept' (the realm takes the proposal up at the next round), 'refuse'
// (the council will not take it up either) or 'council' (left to the council). The envoy leaves the queue.
function answerEnvoy(world, answer) {
  const state = playerState(world);
  const envoys = liveEnvoys(world);
  const envoy = envoys[0];
  if (!envoy) return false;
  state.envoys = envoys.slice(1);
  if (answer === 'accept') {
    const pick = envoy.kind === 'trade' ? { action: 'acceptTrade', offerId: envoy.offerId, targetId: envoy.fromId }
      : envoy.kind === 'pact' ? { action: 'acceptPact', pactOfferId: envoy.pactOfferId, targetId: envoy.fromId }
        : { action: 'acceptAid', requestId: envoy.requestId, targetId: envoy.fromId };
    state.pick = pick;
  } else if (answer === 'refuse') {
    if (envoy.kind === 'trade') state.refused.offers.push(envoy.offerId);
    else if (envoy.kind === 'pact') state.refused.pactOffers.push(envoy.pactOfferId);
    else state.refused.requests.push(envoy.requestId);
  }
  return true;
}

// The realm's candidates as they stand now (read-only), for the council hall: the frame of the next round as far
// as it can be known, every slot with its validity and the one the rules would play.
function realmCandidates(world, frame) {
  const id = realmId(world);
  const candidates = candidatesFor(world, frame, id, preferredPartner(world));
  const state = playerState(world);
  const rules = rulesChoice(frame, id, candidates, RULES, refusedSlots(state, candidates));
  return { candidates, rules };
}

module.exports = {
  afterRealmRound, answerEnvoy, liveEnvoys, playerState, preferredPartner, realmCandidates, realmChooser, realmId,
  setPick,
};
