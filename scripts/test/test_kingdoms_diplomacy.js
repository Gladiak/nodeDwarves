#!/usr/bin/env node
'use strict';

// Seven Kingdoms M5 diplomacy contracts: three deterministic end-to-end fixtures (a pact kept and expired, then
// one broken by a partner that lets an aid request lapse; aid requested and delivered; a scenario contest
// that seizes part of a caravan, closes the road, ends in a truce and reopens it, then a contest the council
// starts from the route's tension), the foreign council's candidates and mask (slot 0 always valid, building
// them changes nothing, an invalid choice is refused), and the M3 rules unchanged when diplomacy is off. The
// regional books are audited at every barrier.

const assert = require('node:assert/strict');
const { GOODS, advanceMarket, auditMarket, createMarket, findRoutePath, routeStatus } = require('../../src/modes/kingdoms/market');
const { candidatesFor, roundFrame, SLOTS } = require('../../src/modes/kingdoms/foreign_council');
const { canonicalDigest } = require('../../src/modes/kingdoms/digest');

const counts = (amount) => Object.fromEntries(GOODS.map((good) => [good, amount]));

// Three holds a, b, c in a row on open land (routes a~b and b~c of 20 ticks, a~c of 40), stores of 10 against
// targets of 10 unless given, no vital need unless given, trust that does not drift unless asked.
function fixture({ diplomacy = {}, scenario, stores = {}, needs = {} } = {}) {
  const localConfig = { kingdoms: { atlas: { trade: { enabled: true, ticksPerTravelCost: 10 },
    diplomacy: { driftPerRound: 0, ...diplomacy }, scenarios: scenario ? { test: scenario } : {} } } };
  const sites = ['a', 'b', 'c'].map((id, index) => ({ id, name: id.toUpperCase(), location: { x: index * 2, y: 1 } }));
  const atlas = { width: 5, height: 3, terrain: { types: Array.from({ length: 3 }, () => Array(5).fill('plain')) } };
  const plan = { seed: 101, sites, atlas, scenario: scenario ? 'test' : undefined };
  const kingdoms = sites.map((site) => ({ ...site, session: { config: localConfig, state: { dwarves: [{}],
    stockpile: { ...counts(10), ...stores[site.id] }, resourceTargets: counts(10),
    production: { needPerTick: { food: 0, water: 0, ...needs[site.id] } } } } }));
  return { tick: 0, plan, kingdoms, market: createMarket(localConfig, plan) };
}

function run(world, until) {
  while (world.tick < until) {
    world.tick += 1;
    advanceMarket(world);
    if (world.tick % world.market.settings.barrierTicks === 0) assert.deepEqual(auditMarket(world), []);
  }
}

const store = (world, id) => world.kingdoms.find((kingdom) => kingdom.id === id).session.state.stockpile;
const events = (world, types) => world.market.chronicle.filter(({ type }) => types.includes(type))
  .map(({ tick, type }) => `${tick} ${type}`);
const trust = (world, pair) => world.market.diplomacy.relations[pair].trust;

// Two holds trade both ways, their trust passes the pact threshold, a proposes, b signs on the next round,
// the pact runs its term and expires kept; then a pact whose partner lets an aid request lapse is broken.
function pactFixture() {
  const world = fixture({ diplomacy: { pactTrust: 5300, pactMinDeliveries: 1, pactTicks: 1000 },
    stores: { a: { food: 40, stone: 2 }, b: { food: 2, stone: 40 } } });
  run(world, 2000);
  assert.deepEqual(events(world, ['offered', 'departed', 'delivered', 'pact_offered', 'pact_signed', 'pact_expired']), [
    '100 offered', '100 offered', '200 departed', '200 departed', '220 delivered', '260 delivered',
    '300 pact_offered', '400 pact_signed', '1400 pact_expired']);
  const [pact] = world.market.diplomacy.pacts;
  assert.deepEqual({ members: pact.members, proposerId: pact.proposerId, startTick: pact.startTick, endTick: pact.endTick,
    status: pact.status }, { members: ['a', 'b'], proposerId: 'a', startTick: 400, endTick: 1400, status: 'expired' });
  // Two deliveries (+300 each) and the kept pact (+500); the second pact proposal of the round was stale.
  assert.equal(trust(world, 'a~b'), 6100);
  assert.equal(world.market.diplomacy.relations['a~b'].pactCooldownUntil, 2400);
  assert.deepEqual(world.market.diplomacy.totals.rejected, { 'proposePact:stale': 1 });
  assert.equal(world.market.diplomacy.totals.kept, 1);

  // A broken pact: b is in need of water and asks its partner a, which could answer but chooses not to.
  const broken = fixture({ diplomacy: { pactTrust: 5300, pactMinDeliveries: 1, pactTicks: 3000 },
    stores: { a: { food: 40, stone: 2, water: 40 }, b: { food: 2, stone: 40 } } });
  run(broken, 400);
  assert.equal(broken.market.diplomacy.pacts[0].status, 'active');
  store(broken, 'b').water = 50;
  broken.kingdoms[1].session.state.production.needPerTick.water = 1;
  broken.foreignChoose = (actorId, candidates) => (actorId === 'a' ? 0
    : [6, 5, 4, 3, 1].find((slot) => candidates[slot].valid) ?? 0);
  run(broken, 800);
  // The lapse breaks the pact; b, still in need, asks again on the same round.
  assert.deepEqual(events(broken, ['aid_requested', 'aid_lapsed', 'pact_broken']), ['500 aid_requested', '700 pact_broken',
    '700 aid_lapsed', '700 aid_requested']);
  const [lapsed] = broken.market.diplomacy.pacts;
  assert.deepEqual({ status: lapsed.status, breakerId: lapsed.breakerId }, { status: 'broken', breakerId: 'a' });
  assert.equal(broken.market.diplomacy.totals.broken, 1);
  assert.equal(trust(broken, 'a~b'), 5600 - 2000);
}

// b's water covers 50 ticks of need: it asks the most trusted reachable hold with a surplus (a), a answers on
// the next round with a one-way caravan of 12 lots (enough for 150 ticks, within the cap), delivered 20 ticks
// later; after the pair's cooldown b asks again.
function aidFixture() {
  const world = fixture({ stores: { a: { water: 40 }, b: { water: 50 } }, needs: { b: { water: 1 } } });
  run(world, 800);
  assert.deepEqual(events(world, ['aid_requested', 'aid_sent', 'aid_delivered']), ['100 aid_requested', '200 aid_sent',
    '220 aid_delivered', '600 aid_requested', '700 aid_sent', '720 aid_delivered']);
  const sent = world.market.chronicle.find(({ type }) => type === 'aid_sent');
  assert.deepEqual({ senderId: sent.senderId, receiverId: sent.receiverId, give: sent.give, path: sent.path },
    { senderId: 'a', receiverId: 'b', give: { good: 'water', lots: 12 }, path: ['route:a~b'] });
  assert.equal(store(world, 'a').water, 16);
  assert.equal(store(world, 'b').water, 74);
  assert.deepEqual(world.market.totals.departed, { food: 0, water: 24, wood: 0, stone: 0 });
  assert.deepEqual(world.market.totals.delivered, world.market.totals.departed);
  const { totals } = world.market.diplomacy;
  assert.deepEqual([totals.aidRequested, totals.aidSent, totals.aidDelivered, totals.aidLots.water], [2, 2, 2, 24]);
  assert.equal(trust(world, 'a~b'), 5000 + 2 * 600);
  assert.equal(world.market.diplomacy.relations['a~b'].aidCooldownUntil, 1100);
}

// The scenario contests the busiest road at 210: both ends pay six lots (a has two stones, then wood), the
// caravan on it turns back at 220 with a quarter seized, trade goes round by c, the truce comes at 510 and
// the road is calm again at 910. Trust below the tension line then builds tension on the calm road, and after
// the cooldown the council of a contests it itself at 1500.
function contestFixture() {
  const world = fixture({ diplomacy: { tensionThreshold: 2, tensionTrust: 5000, contestTicks: 300, truceTicks: 400,
    contestCooldownTicks: 500 }, scenario: { contests: [{ startTick: 205, target: 'busiest' }] },
  stores: { a: { food: 40, stone: 2 }, b: { food: 2, stone: 40 } } });
  const ab = world.market.routes.find(({ id }) => id === 'route:a~b');
  run(world, 209);
  assert.equal(routeStatus(world, ab), 'open');
  run(world, 210);
  assert.equal(routeStatus(world, ab), 'contested');
  assert.deepEqual(findRoutePath(world, 'a', 'b').path, ['route:a~c', 'route:b~c']);
  run(world, 2500);
  assert.deepEqual(events(world, ['contest', 'cancelled', 'truce', 'calm']), ['210 contest', '220 cancelled',
    '510 truce', '910 calm', '1500 contest', '1800 truce', '2200 calm']);
  const [plot, tension] = world.market.chronicle.filter(({ type }) => type === 'contest');
  assert.deepEqual({ cause: plot.cause, contesterId: plot.contesterId, costs: plot.costs }, { cause: 'plot-contest-1',
    contesterId: null, costs: { a: { stone: 2, wood: 4 }, b: { stone: 6 } } });
  assert.deepEqual({ cause: tension.cause, contesterId: tension.contesterId }, { cause: 'tension', contesterId: 'a' });
  const cancelled = world.market.chronicle.find(({ type }) => type === 'cancelled');
  assert.deepEqual({ reason: cancelled.reason, returned: cancelled.returned, lost: cancelled.lost }, { reason: 'contested',
    returned: { food: 6, water: 0, wood: 0, stone: 6 }, lost: { food: 2, water: 0, wood: 0, stone: 2 } });
  const detour = world.market.chronicle.find(({ type, tick }) => type === 'departed' && tick === 400);
  assert.deepEqual(detour.path, ['route:a~c', 'route:b~c']);
  assert.equal(routeStatus(world, ab), 'open');
  assert.deepEqual(world.market.diplomacy.totals.contestCost, { food: 0, water: 0, wood: 4, stone: 20 });
  assert.equal(world.market.diplomacy.totals.contests, 2);
}

// The candidates of every active hold: eight slots, slot 0 always valid, building them changes nothing, an
// invalid choice is a contract error; without diplomacy only the trade slots can be valid.
function candidateContracts() {
  const world = fixture({ stores: { a: { food: 40, stone: 2 }, b: { food: 2, stone: 40 } } });
  run(world, 99);
  world.tick = 100;
  const before = canonicalDigest(world.market);
  const frame = roundFrame(world);
  for (const id of ['a', 'b', 'c']) {
    const candidates = candidatesFor(world, frame, id);
    assert.equal(candidates.length, SLOTS.length);
    assert.equal(candidates[0].valid, true);
    assert.deepEqual(candidatesFor(world, frame, id), candidates);
  }
  assert.equal(canonicalDigest(world.market), before);
  world.foreignChoose = () => 7;
  assert.throws(() => advanceMarket(world), /invalid slot 7/);

  const legacy = fixture({ diplomacy: { enabled: false } });
  assert.equal(legacy.market.diplomacy, null);
  assert.deepEqual(candidatesFor(legacy, roundFrame(legacy), 'a').slice(4).map(({ valid }) => valid), [false, false, false, false]);
}

pactFixture();
aidFixture();
contestFixture();
candidateContracts();
console.log('Seven Kingdoms diplomacy: PASS pact kept/expired/broken, aid requested/delivered, contest/truce/reopening, candidates and mask');
