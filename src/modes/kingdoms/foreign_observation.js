'use strict';

// The foreign council's observation (blueprint 9.1, M6), version 1: 64 inputs per active hold, built from the
// round's frame after the arrivals. The first 16 are the hold's own state; the other 48 are six counterpart
// slots of eight fields, the other holds ordered by their travel time over open routes (unreachable last, ties
// on id), an empty slot all zeros. Every value is in [0, 1]; the ABI below fixes each index, its unit, its
// scale and the value used when the fact is missing. The mask is the candidates' `valid` flags, shared by the
// game and the trainer. Pure and RNG-free: the training server and in-game inference call the same code.

const { createHash } = require('node:crypto');
const { GOODS, holdPopulation, holdReserveFacts, holdStocks, holdVitals, isHoldActive } = require('./hold');

const OBSERVATION_VERSION = 1;
const COUNTERPART_SLOTS = 6;

// [name, unit, scale, missing]: the value is clamp(raw / scale, 0, 1), `missing` when the fact is unknown.
const LOCAL = [
  ['active', 'flag', 1, 0],
  ['population', 'dwarves', 400, 0],
  ['food_months', 'months of food in store', 12, 1],
  ['water_months', 'months of water in store', 12, 1],
  ['food_output', 'food output / need over the last year', 2, 0.5],
  ['water_output', 'water output / need over the last year', 2, 0.5],
  ['food_stock', 'food store / stockpile target', 2, 0],
  ['water_stock', 'water store / stockpile target', 2, 0],
  ['wood_stock', 'wood store / stockpile target', 2, 0],
  ['stone_stock', 'stone store / stockpile target', 2, 0],
  ['in_transit', 'lots on the road to or from the hold', 48, 0],
  ['winter', 'flag', 1, 0],
  ['hungry', 'hungry or thirsty share of the dwarves', 1, 0],
  ['asked_aid', 'flag: an aid request of the hold is open', 1, 0],
  ['asked_for_aid', 'flag: an aid request waits for the hold', 1, 0],
  ['routes_open', 'share of the hold\'s routes open', 1, 0],
];
const COUNTERPART = [
  ['present', 'flag', 1, 0],
  ['reachable', 'flag: an open path exists', 1, 0],
  ['travel', 'ticks of the shortest open path', 200, 1],
  ['trust', 'trust / maximum trust', 1, 0.5],
  ['pact', 'flag: a pact in force', 1, 0],
  ['route_risk', 'risk on the path: closed 1, truce 0.5, tension share of the threshold x 0.5', 1, 1],
  ['demand', 'share of the four goods it is short of', 1, 0],
  ['supply', 'share of the four goods it can spare', 1, 0],
];
const FEATURES = [
  ...LOCAL.map(([name, unit, scale, missing]) => ({ name, unit, scale, missing })),
  ...Array.from({ length: COUNTERPART_SLOTS }, (_, slot) => COUNTERPART.map(([name, unit, scale, missing]) =>
    ({ name: `c${slot + 1}_${name}`, unit, scale, missing }))).flat(),
];
const OBSERVATION_SIZE = FEATURES.length;
// Hash of the ABI: a foreign policy records it and refuses another layout.
const OBSERVATION_HASH = createHash('sha256').update(JSON.stringify({ version: OBSERVATION_VERSION, FEATURES })).digest('hex');

function scaled(raw, feature) {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return feature.missing;
  return Math.max(0, Math.min(1, raw / feature.scale));
}

function market() {
  return require('./market');
}

// The other holds of the actor in slot order: active ones by travel time over open routes (unreachable last),
// ties on id; at most six.
function counterparts(world, actorId) {
  const { findRoutePath } = market();
  return world.kingdoms.filter((hold) => hold.id !== actorId && isHoldActive(hold))
    .map((hold) => ({ hold, path: findRoutePath(world, actorId, hold.id) }))
    .sort((a, b) => (a.path ? a.path.ticks : Infinity) - (b.path ? b.path.ticks : Infinity) || (a.hold.id < b.hold.id ? -1 : 1))
    .slice(0, COUNTERPART_SLOTS);
}

// The risk on a path: 1 without one, else the worst of its routes (a truce 0.5, a tense calm route its share
// of the contest threshold, halved).
function pathRisk(world, path) {
  if (!path) return 1;
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return 0;
  return path.path.reduce((worst, id) => {
    const state = diplomacy.routes[id];
    const risk = state.stage === 'truce' ? 0.5 : 0.5 * Math.min(1, state.tension / diplomacy.settings.tensionThreshold);
    return Math.max(worst, risk);
  }, 0);
}

// The 64 observation values of one active hold for the round's frame.
function observeHold(world, frame, actorId) {
  const { routeStatus } = market();
  const { relation, activePact } = require('./diplomacy');
  const hold = world.kingdoms.find(({ id }) => id === actorId);
  const diplomacy = world.market.diplomacy;
  const vitals = holdVitals(hold) || {};
  const population = holdPopulation(hold);
  const stocks = holdStocks(hold);
  const ratio = (good) => {
    const { target } = holdReserveFacts(hold, good);
    return target > 0 ? stocks[good] / target : null;
  };
  const transit = world.market.transit.filter(({ senderId, receiverId }) => senderId === actorId || receiverId === actorId)
    .reduce((sum, { lots }) => sum + lots, 0);
  const routes = world.market.routes.filter(({ endpoints }) => endpoints.includes(actorId));
  const local = [
    isHoldActive(hold) ? 1 : 0, population, vitals.foodMonths, vitals.waterMonths, vitals.food, vitals.water,
    ratio('food'), ratio('water'), ratio('wood'), ratio('stone'), transit,
    holdReserveFacts(hold, 'food').winter ? 1 : 0, population ? vitals.hungry / population : null,
    diplomacy?.requests.some(({ requesterId }) => requesterId === actorId) ? 1 : 0,
    diplomacy?.requests.some(({ donorId }) => donorId === actorId) ? 1 : 0,
    routes.length ? routes.filter((route) => routeStatus(world, route) === 'open').length / routes.length : null,
  ];
  const values = local.map((raw, index) => scaled(raw, FEATURES[index]));
  const slots = counterparts(world, actorId);
  for (let slot = 0; slot < COUNTERPART_SLOTS; slot += 1) {
    const entry = slots[slot];
    if (!entry) {
      values.push(...Array(COUNTERPART.length).fill(0));
      continue;
    }
    const view = frame.views.get(entry.hold.id);
    const raws = [
      1, entry.path ? 1 : 0, entry.path ? entry.path.ticks : null,
      diplomacy ? relation(diplomacy, actorId, entry.hold.id).trust / diplomacy.settings.maxTrust : null,
      diplomacy && activePact(diplomacy, actorId, entry.hold.id) ? 1 : 0,
      pathRisk(world, entry.path),
      view ? GOODS.filter((good) => view[good].shortage > 0).length / GOODS.length : null,
      view ? GOODS.filter((good) => view[good].surplus >= 1).length / GOODS.length : null,
    ];
    const base = LOCAL.length + slot * COUNTERPART.length;
    values.push(...raws.map((raw, index) => scaled(raw, FEATURES[base + index])));
  }
  return values;
}

// The mask of one hold's candidates: true where the slot may be chosen.
function candidateMask(candidates) {
  return candidates.map(({ valid }) => Boolean(valid));
}

module.exports = {
  COUNTERPART_SLOTS, FEATURES, OBSERVATION_HASH, OBSERVATION_SIZE, OBSERVATION_VERSION, candidateMask, counterparts,
  observeHold,
};
