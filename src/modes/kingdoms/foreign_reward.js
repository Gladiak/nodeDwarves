'use strict';

// The foreign council's training reward and the World map gate metric (blueprint 9.1 and 11, M6). Reward v2,
// per hold and per round: 0.35 x change in stability (months of food and water in store, saturated at
// `stabilityMonths`) + 0.25 x change in autonomy (food output against need over the last year, saturated at
// `autonomyRatio`; v1 also took the water output, which leaves beer out of the supply (`honestDrink`, E71) and
// stays under the need in healthy holds, E172) + 0.15 x change in development (dwarves over `developmentScale`) + 0.15 x useful trade
// (lots delivered to the hold of a good it was short of at the round's frame, over `usefulLots`, at most 1)
// + 0.10 x change in the world's mean stability - costs (each new avoidable death, lots lost on the road, a
// pact the hold broke, and extinction once). Reward v3 (E174) adds what v2 left unpaid, which the learned
// councils of E172-E173 stopped doing: + `weights.aid` x aid the hold delivered to a hold short of that good at
// the round's frame (lots over `usefulLots`, at most 1; giving lowers the donor's own stores, so v2 paid the
// receiver only), + `weights.pact` for each of its pacts that ran to its end, - `costs.refused` for each aid
// request to it that lapsed after a round in which it could have answered (the rule that breaks a pact, now
// paid with or without one). With those three at 0 the reward is v2's. Weights and scales live in `kingdoms.foreign.reward`; the reward
// is never a promotion criterion. Gate metric (`kingdoms.foreign.evaluation.gate`): a hold scores 1 at a
// sampled tick when it is alive with at least `foodMonths` months of food and `waterMonths` months of water in
// store, else 0. v2 (E172) asked for 3 and 3, the Colony Report's watch threshold; v3 (E177) asks for 3 months of
// food and 2 of water: a large Classic colony keeps its water at the stockpile target (78 + 0.68 a dwarf), under
// 3 months of need, by design and with nobody thirsty, which was half of what v2 counted as lost (E176). v1 asked
// for one month of food and a water output at least the need, which healthy holds never reach (E172). Pure and
// RNG-free.

const { GOODS, holdPopulation, holdVitals, isHoldActive } = require('./hold');
const defaults = require('../../../config.json').kingdoms.foreign.reward;
const gateDefaults = require('../../../config.json').kingdoms.foreign.evaluation.gate;

// A complete gate rule (version 2 or 3 and positive months of food and water), returned as given; anything else
// throws, so a rule handed over whole (an evaluation job's) never scores 0 in silence for a missing threshold.
function checkGate(gate) {
  if (!gate || ![2, 3].includes(gate.version) || !(gate.foodMonths > 0) || !(gate.waterMonths > 0)) {
    throw new Error(`Invalid gate metric settings (version 2 or 3 with positive months): ${JSON.stringify(gate)}`);
  }
  return gate;
}

// Gate metric settings (version and the months of food and water in store a hold needs).
function gateSettings(config) {
  return checkGate({ ...gateDefaults, ...config?.kingdoms?.foreign?.evaluation?.gate });
}

function rewardSettings(config) {
  const given = config.kingdoms?.foreign?.reward || {};
  const settings = { ...defaults, ...given, weights: { aid: 0, pact: 0, ...defaults.weights, ...given.weights },
    costs: { refused: 0, ...defaults.costs, ...given.costs } };
  const positive = ['stabilityMonths', 'autonomyRatio', 'developmentScale', 'usefulLots', 'lostLotsScale'];
  if (positive.some((key) => !(settings[key] > 0))
      || Object.values(settings.weights).some((value) => !Number.isFinite(value))
      || Object.values(settings.costs).some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error('Invalid foreign reward settings.');
  }
  return settings;
}

const clamp01 = (value) => Math.max(0, Math.min(1, value));

// One hold's outcome facts now: stability, autonomy (null until measured), development, avoidable deaths.
function holdOutcome(kingdom, settings) {
  if (!isHoldActive(kingdom)) return { alive: false, stability: 0, autonomy: 0, development: 0, deaths: null };
  const vitals = holdVitals(kingdom);
  const months = [vitals.foodMonths, vitals.waterMonths].map((value) => (value === null ? settings.stabilityMonths : value));
  return {
    alive: true,
    stability: clamp01(Math.min(...months) / settings.stabilityMonths),
    autonomy: vitals.food === null ? null : clamp01(vitals.food / settings.autonomyRatio),
    development: holdPopulation(kingdom) / settings.developmentScale,
    deaths: vitals.avoidableDeaths,
  };
}

// Every hold's outcome, by id, and the world's mean stability over all founded holds.
function worldOutcome(world, settings) {
  const holds = Object.fromEntries(world.kingdoms.map((kingdom) => [kingdom.id, holdOutcome(kingdom, settings)]));
  const values = Object.values(holds);
  return { holds, stability: values.reduce((sum, hold) => sum + hold.stability, 0) / values.length };
}

// The market's chronicle entries after id `since`.
function eventsSince(world, since) {
  return world.market.chronicle.filter(({ id }) => id > since);
}

// Rewards of one round, by hold, from the outcome at the round's frame (`before`, with the frame's shortages)
// to the outcome now and the chronicle entries in between. Also returns each component, for the trainer's logs.
function roundRewards(world, before, events, settings) {
  const after = worldOutcome(world, settings);
  const { weights, costs } = settings;
  const rewards = {};
  const components = {};
  for (const kingdom of world.kingdoms) {
    const id = kingdom.id;
    const was = before.outcome.holds[id];
    const now = after.holds[id];
    if (!was.alive) continue;
    const useful = events.reduce((sum, event) => {
      const short = before.shortages[id] || {};
      if (event.type === 'delivered') {
        if (event.receiverId === id && short[event.give.good]) return sum + event.give.lots;
        if (event.senderId === id && short[event.want.good]) return sum + event.want.lots;
      }
      if (event.type === 'aid_delivered' && event.receiverId === id && short[event.give.good]) return sum + event.give.lots;
      return sum;
    }, 0);
    const lost = events.filter((event) => event.type === 'cancelled' && (event.senderId === id || event.receiverId === id))
      .reduce((sum, event) => sum + GOODS.reduce((total, good) => total + event.lost[good], 0) / 2, 0);
    const broken = events.filter((event) => event.type === 'pact_broken' && event.breakerId === id).length;
    const aid = events.reduce((sum, event) => (event.type === 'aid_delivered' && event.senderId === id
      && before.shortages[event.receiverId]?.[event.give.good] ? sum + event.give.lots : sum), 0);
    const kept = events.filter((event) => event.type === 'pact_expired' && event.members.includes(id)).length;
    const refused = events.filter((event) => event.type === 'aid_lapsed' && event.donorId === id
      && before.able.has(event.requestId)).length;
    const parts = {
      stability: now.stability - was.stability,
      autonomy: now.autonomy === null || was.autonomy === null ? 0 : now.autonomy - was.autonomy,
      development: now.development - was.development,
      trade: clamp01(useful / settings.usefulLots),
      world: after.stability - before.outcome.stability,
      deaths: now.alive && was.deaths !== null ? Math.max(0, now.deaths - was.deaths) : 0,
      lost: lost / settings.lostLotsScale,
      broken,
      extinct: now.alive ? 0 : 1,
      aid: clamp01(aid / settings.usefulLots),
      pact: kept,
      refused,
    };
    rewards[id] = weights.stability * parts.stability + weights.autonomy * parts.autonomy
      + weights.development * parts.development + weights.trade * parts.trade + weights.world * parts.world
      + weights.aid * parts.aid + weights.pact * parts.pact
      - costs.death * parts.deaths - costs.lost * parts.lost - costs.broken * parts.broken - costs.extinct * parts.extinct
      - costs.refused * parts.refused;
    components[id] = parts;
  }
  return { rewards, components, outcome: after };
}

// What a round's reward starts from: the outcome at the frame, each hold's shortages in it and the aid requests
// whose donor could already answer (on record from earlier rounds, or with a valid answer slot among this
// round's `candidates`, the open round's map of each hold's candidates): those that lapse before the next round
// cost their donor.
function roundStart(world, frame, settings, candidates = new Map()) {
  const shortages = {};
  for (const [id, view] of frame.views) {
    shortages[id] = Object.fromEntries(GOODS.map((good) => [good, view[good].shortage > 0]));
  }
  const able = new Set((world.market.diplomacy?.requests || []).filter(({ ableRounds }) => ableRounds > 0).map(({ id }) => id));
  for (const list of candidates.values()) {
    const answer = list[6];
    if (answer?.action === 'acceptAid' && answer.valid) able.add(answer.requestId);
  }
  return { outcome: worldOutcome(world, settings), shortages, able, since: world.market.sequence };
}

// The gate metric for one hold now: 1 when alive with `foodMonths` of food and `waterMonths` of water in store.
function gateScore(kingdom, gate = gateDefaults) {
  if (!isHoldActive(kingdom)) return 0;
  const vitals = holdVitals(kingdom);
  return vitals.foodMonths >= gate.foodMonths && vitals.waterMonths >= gate.waterMonths ? 1 : 0;
}

// The world's gate sample now: the mean of every founded hold's score.
function gateSample(world, gate = gateDefaults) {
  return world.kingdoms.reduce((sum, kingdom) => sum + gateScore(kingdom, gate), 0) / world.kingdoms.length;
}

module.exports = { checkGate, eventsSince, gateSample, gateScore, gateSettings, holdOutcome, rewardSettings, roundRewards, roundStart, worldOutcome };
