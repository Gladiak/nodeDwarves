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
  checkTemperaments(settings.temperaments);
  return settings;
}

const TRAITS = ['generosity', 'sociability', 'belligerence'];

// `temperaments`: off, or each trait's [low, high] range in [0, 1] and the spans that turn a low trait into a
// higher bar for the rules council (aid answered from trust `(1 - generosity) x aidTrustSpan`, pacts from
// `pactTrust + (1 - sociability) x pactTrustSpan`, contests from `tensionThreshold x (1 + (1 - belligerence) x
// contestTensionSpan)`). A trait of 1 is the plain rules.
function checkTemperaments(temperaments) {
  if (!temperaments || temperaments.enabled !== true) return;
  const range = (value) => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
    && value[0] >= 0 && value[0] <= value[1] && value[1] <= 1;
  const spans = ['aidTrustSpan', 'pactTrustSpan', 'contestTensionSpan'];
  if (!TRAITS.every((trait) => range(temperaments[trait]))
      || !spans.every((key) => Number.isFinite(temperaments[key]) && temperaments[key] >= 0)) {
    throw new Error('Invalid Seven Kingdoms temperaments.');
  }
}

// A hold's temperament, drawn once from the world's seed and the hold's id (32-bit integer hash, no shared
// random stream): each trait in basis points inside its configured range.
function drawTemperament(seed, id, temperaments) {
  let state = (seed >>> 0) ^ 0x9e3779b9;
  for (const char of String(id)) state = Math.imul(state ^ char.charCodeAt(0), 0x01000193) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
  return Object.fromEntries(TRAITS.map((trait) => {
    const [low, high] = temperaments[trait];
    return [trait, Math.round((low + (high - low) * next()) * 10000)];
  }));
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
    // Each hold's temperament, fixed at founding (absent when temperaments are off, so the rules stay plain).
    ...(settings.temperaments?.enabled === true ? { temperaments: Object.fromEntries(ids.map((id) =>
      [id, drawTemperament(plan.seed, id, settings.temperaments)])) } : {}),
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

module.exports = {
  TRAITS, VITAL, activePact, aidAllowance, alliances, changeTrust, createDiplomacy, diplomacySettings, drawTemperament, emptyBalances,
  pactPartners, pairKey, quantize, relation, storeTicks,
};
