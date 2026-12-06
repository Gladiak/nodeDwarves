#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const config = structuredClone(require('../../config.json'));
// These contracts read and edit colonies in this thread: the serial oracle (the pool has its own contracts).
config.kingdoms.executor = { ...config.kingdoms.executor, mode: 'serial' };
const { createSessionRandom, withSessionRandom } = require('../../src/session/session_random');
const { buildTradeRoute } = require('../../src/modes/kingdoms/trade_route');
const {
  GOODS, acceptBarter, advanceMarket, createMarket, proposeBarter, stockView, tradeRouteStatus, usedCapacity,
} = require('../../src/modes/kingdoms/market');
const { advanceWorld, createWorld } = require('../../src/modes/kingdoms/world');
const { renderKingdomsFrame } = require('../../src/render/kingdoms');
const { stripAnsi } = require('../../src/utils');

const goodCounts = (amount) => Object.fromEntries(GOODS.map((good) => [good, amount]));
const lot = (good, lots) => ({ good, lots });

function fixture(options = {}) {
  // The M2/M3 rules-based market: diplomacy (M5) has its own contracts in test_kingdoms_diplomacy.js.
  const localConfig = { kingdoms: { atlas: { trade: { enabled: true, ticksPerTravelCost: 10, ...options },
    diplomacy: { enabled: false } } } };
  const sites = [
    { id: 'a', name: 'Ironhold', location: { x: 0, y: 1 } },
    { id: 'b', name: 'Stonepeak', location: { x: 2, y: 1 } },
  ];
  const atlas = { width: 3, height: 3,
    terrain: { types: Array.from({ length: 3 }, () => Array(3).fill('plain')) } };
  const plan = { seed: 101, sites, atlas };
  const kingdoms = sites.map((site) => ({ ...site, session: { config: localConfig,
    state: { dwarves: [{}], stockpile: goodCounts(50.25), resourceTargets: goodCounts(10) } } }));
  return { tick: 0, plan, kingdoms, market: createMarket(localConfig, plan) };
}

const stocks = (world) => world.kingdoms.map(({ session }) => ({ ...session.state.stockpile }));
const store = (world, index) => world.kingdoms[index].session.state.stockpile;

function balances(world) {
  const [a, b] = stocks(world);
  const sum = Object.fromEntries(GOODS.map((good) => [good, a[good] + b[good] + world.market.totals.lost[good]]));
  for (const { give, want } of world.market.transit) {
    sum[give.good] += give.lots;
    sum[want.good] += want.lots;
  }
  return sum;
}

function advanceTo(world, tick) {
  while (world.tick < tick) {
    world.tick += 1;
    advanceMarket(world);
  }
}

function exactTrade() {
  const world = fixture();
  const initial = stocks(world);
  const initialBalances = balances(world);
  assert.equal(world.market.routes[0].travelTicks, 20);
  advanceTo(world, 100);
  const offer = proposeBarter(world, 'a', lot('food', 12), lot('stone', 8));
  assert(offer);
  assert.equal(offer.createdTick, 100);
  assert.deepEqual(stocks(world), initial);
  assert.equal(acceptBarter(world, 'b', offer.id).reason, 'too_early');
  advanceTo(world, 200);
  assert.equal(acceptBarter(world, 'a', offer.id).reason, 'wrong_recipient');
  const { shipment } = acceptBarter(world, 'b', offer.id);
  assert.equal(shipment.arrivalTick, 220);
  assert.equal(acceptBarter(world, 'b', offer.id).reason, 'unknown_offer');
  assert.deepEqual(stocks(world), [{ ...initial[0], food: 38.25 }, { ...initial[1], stone: 42.25 }]);
  assert.equal(usedCapacity(world.market), 20);
  assert.deepEqual(balances(world), initialBalances);
  advanceTo(world, 219);
  assert.deepEqual(world.market.transit, [shipment]);
  assert.equal(world.market.totals.trades, 0);
  advanceTo(world, 220);
  assert.deepEqual(stocks(world), [{ ...initial[0], food: 38.25, stone: 58.25 },
    { ...initial[1], food: 62.25, stone: 42.25 }]);
  advanceMarket(world);
  assert.equal(world.market.totals.trades, 1);
  assert.deepEqual(world.market.totals.delivered, { food: 12, stone: 8, wood: 0, water: 0 });
  assert.equal(usedCapacity(world.market), 0);
  assert.deepEqual(balances(world), initialBalances);
}

function routeContracts() {
  const { plan, market } = fixture();
  const { atlas, sites } = plan;
  atlas.terrain.types[1][1] = 'mountain';
  const route = buildTradeRoute(atlas, sites, market.settings);
  assert.equal(route.path.length, 5);
  assert.deepEqual(route, buildTradeRoute(atlas, sites.slice().reverse(), market.settings));
  assert.deepEqual(route.path[0], sites[0].location);
  assert.deepEqual(route.path.at(-1), sites[1].location);
  for (const [index, point] of route.path.slice(1).entries()) {
    const previous = route.path[index];
    assert.equal(Math.abs(previous.x - point.x) + Math.abs(previous.y - point.y), 1);
  }
  atlas.terrain.types.forEach((row) => { row[1] = 'lake'; });
  const blocked = buildTradeRoute(atlas, sites, market.settings);
  assert.deepEqual(blocked.path, []);
  assert.equal(blocked.travelTicks, null);
  const world = fixture();
  world.market.routes[0] = blocked;
  advanceTo(world, 100);
  assert.equal(tradeRouteStatus(world), 'unreachable');
  assert.equal(proposeBarter(world, 'a', lot('food', 8), lot('stone', 8)), null);
}

function rejectedAndCancelledTrades() {
  const world = fixture();
  advanceTo(world, 100);
  const first = proposeBarter(world, 'a', lot('food', 12), lot('stone', 8));
  assert.equal(proposeBarter(world, 'a', lot('water', 8), lot('wood', 8)), null);
  assert.equal(proposeBarter(world, 'b', lot('water', 0), lot('wood', 8)), null);
  assert.equal(proposeBarter(world, 'b', lot('water', 8), lot('water', 8)), null);
  assert.equal(proposeBarter(world, 'b', lot('water', 1), lot('wood', 8)), null);
  const second = proposeBarter(world, 'b', lot('water', 8), lot('wood', 8));
  advanceTo(world, 200);
  store(world, 0).food = 20;
  const state = world.kingdoms[0].session.state;
  state.season = { name: 'winter' };
  const reduced = stocks(world);
  assert.equal(acceptBarter(world, 'b', first.id).reason, 'reserve');
  assert.deepEqual(stocks(world), reduced);
  state.season = { name: 'summer' };
  state.production = { needPerTick: { food: 0.1 } };
  assert.equal(acceptBarter(world, 'b', first.id).reason, 'reserve');
  assert.deepEqual(stocks(world), reduced);
  state.production.needPerTick.food = 0;
  const initial = balances(world);
  assert(acceptBarter(world, 'b', first.id).shipment);
  assert.equal(acceptBarter(world, 'a', second.id).reason, 'capacity');
  world.market.routes[0].blockedUntilTick = 220;
  advanceTo(world, 210);
  assert.equal(tradeRouteStatus(world), 'blocked');
  advanceTo(world, 220);
  assert.equal(tradeRouteStatus(world), 'open');
  assert.deepEqual(world.market.totals.returned, { food: 12, stone: 8, water: 0, wood: 0 });
  assert.deepEqual(stocks(world), reduced);
  assert.deepEqual(balances(world), initial);
  assert.equal(world.market.chronicle.at(-1).reason, 'blocked');
  advanceTo(world, 300);
  assert(acceptBarter(world, 'a', second.id).shipment);
  world.kingdoms[0].session.state.dwarves.length = 0;
  advanceTo(world, 320);
  assert.equal(world.market.totals.returned.water, 8);
  assert.equal(world.market.totals.lost.wood, 8);
  assert.deepEqual(balances(world), initial);

  const expiry = fixture();
  advanceTo(expiry, 100);
  const offer = proposeBarter(expiry, 'a', lot('wood', 8), lot('water', 8));
  expiry.tick = 400;
  assert.equal(acceptBarter(expiry, 'b', offer.id).reason, 'expired');
  advanceMarket(expiry);
  assert.equal(expiry.market.offers.length, 0);
  assert.equal(expiry.market.chronicle.at(-1).type, 'expired');

  const collapse = fixture();
  advanceTo(collapse, 100);
  const doomed = proposeBarter(collapse, 'a', lot('water', 8), lot('wood', 8));
  advanceTo(collapse, 200);
  const funds = balances(collapse);
  assert(acceptBarter(collapse, 'b', doomed.id).shipment);
  collapse.kingdoms.forEach(({ session }) => { session.state.dwarves.length = 0; });
  advanceWorld(collapse);
  assert.equal(collapse.market.transit.length, 0);
  assert.deepEqual(balances(collapse), funds);
}

function generatedBatches(seed) {
  return withSessionRandom(createSessionRandom(seed), () => {
    const roll = (n) => Math.floor(Math.random() * n);
    const digest = createHash('sha256');
    const outcomes = { delivered: 0, cancelled: 0, rejected: 0 };
    for (let index = 0; index < 250; index += 1) {
      const world = fixture();
      const offered = roll(GOODS.length);
      const wanted = (offered + 1 + roll(GOODS.length - 1)) % GOODS.length;
      const give = lot(GOODS[offered], 1 + roll(12));
      const want = lot(GOODS[wanted], give.lots);
      const from = roll(2);
      const to = 1 - from;
      const scenario = roll(5);
      advanceTo(world, 100);
      const offer = proposeBarter(world, world.kingdoms[from].id, give, want);
      assert(offer);
      store(world, from)[give.good] -= roll(12) * 0.25;
      store(world, to)[want.good] -= roll(12) * 0.25;
      if (scenario === 0) store(world, from)[give.good] = give.lots - 0.25;
      const initial = balances(world);
      advanceTo(world, 200);
      const recipient = world.kingdoms[to].id;
      const result = acceptBarter(world, recipient, offer.id);
      if (scenario === 0) {
        assert.equal(result.reason, 'reserve');
        outcomes.rejected += 1;
      } else {
        assert(result.shipment);
        assert.equal(acceptBarter(world, recipient, offer.id).reason, 'unknown_offer');
        if (scenario === 1) world.market.routes[0].blockedUntilTick = 221;
        if (scenario === 2) world.kingdoms[to].session.state.dwarves.length = 0;
        outcomes[scenario < 3 ? 'cancelled' : 'delivered'] += 1;
      }
      assert.deepEqual(balances(world), initial);
      assert(usedCapacity(world.market) <= world.market.routes[0].capacityLots);
      advanceTo(world, 220);
      advanceMarket(world);
      assert.deepEqual(balances(world), initial);
      assert.equal(usedCapacity(world.market), 0);
      assert.equal(world.market.totals.trades, scenario >= 3 ? 1 : 0);
      assert(stocks(world).every((balance) => Object.values(balance).every((amount) => amount >= 0)));
      const ids = world.market.chronicle.map(({ id }) => id);
      assert.equal(new Set(ids).size, ids.length);
      assert(ids.every((id, i) => i === 0 || ids[i - 1] < id));
      digest.update(JSON.stringify([stocks(world), world.market.totals, world.market.chronicle]));
    }
    return { batches: 250, outcomes, digest: digest.digest('hex') };
  });
}

function liveAtlas() {
  const settings = { ...config, display: { ...config.display, language: 'it' },
    kingdoms: { ...config.kingdoms, enabled: true, atlas: { ...config.kingdoms.atlas, trade: { enabled: true },
      diplomacy: { enabled: false } } } };
  const spec = { seed: 101, controller: 'council', preset: 'atlas', locations: [{ x: 170, y: 96 }, { x: 341, y: 95 }] };
  const world = createWorld(settings, spec);
  const route = world.market.routes[0];
  assert(route.path.length > 150);
  const view = { local: false, selected: 0, time: { paused: true } };
  // Hold a controlled pair of surpluses and shortages around two real world barriers.
  advanceWorld(world, 99);
  Object.assign(store(world, 0), { food: 200, stone: 0 });
  Object.assign(store(world, 1), { food: 50, stone: 16 });
  advanceWorld(world);
  const offer = world.market.offers[0];
  assert(offer && offer.give.good === 'food' && offer.want.good === 'stone');
  advanceWorld(world, 99);
  Object.assign(store(world, 0), { food: 200, stone: 0 });
  Object.assign(store(world, 1), { food: 50, stone: 16 });
  advanceWorld(world);
  const shipment = world.market.transit[0];
  assert(shipment && shipment.offerId === offer.id);
  advanceWorld(world, Math.floor(route.travelTicks / 2));
  const marketBefore = structuredClone(world.market);
  const rngBefore = world.kingdoms.map(({ session }) => session.random.draws);
  const map = stripAnsi(renderKingdomsFrame(world, view, settings, 120, 40, 0));
  assert.match(map.split('\n').slice(2, -2).join('\n'), /◆/u);
  const panel = stripAnsi(renderKingdomsFrame(world, { ...view, marketOpen: true }, settings, 80, 23, 0));
  assert.match(panel, /Mercato delle rocche/);
  assert.match(panel, /Carovane +Rotte +Merci +Diplomazia +Cronaca/);
  // The caravan halfway on its trip bar from Ironhold to Stonepeak, its goods and arrival below.
  assert.match(panel, /1 +Ironhold +═+◆·+ +2 +Stonepeak/);
  assert.match(panel, new RegExp(`${offer.give.lots} Cibo ↔ ${offer.want.lots} Pietra +arriva al tick ${shipment.arrivalTick}`));
  const tabs = [1, 2, 4, 3].map((marketTab) => stripAnsi(renderKingdomsFrame(world, { ...view, marketOpen: true, marketTab }, settings, 80, 23, 0)));
  assert.match(tabs[0], /1 rotta · 1 aperta · carico in viaggio \d+\/\d+ lotti/);
  assert.match(tabs[0], /● +1 +Ironhold +↔ +2 +Stonepeak +\d+ celle · \d+ tick/);
  assert.match(tabs[1], /LOTTI CONSEGNATI/);
  assert.match(tabs[1], new RegExp(`partiti ${offer.give.lots} · rientrati 0 · persi 0 · in viaggio ${offer.give.lots}`));
  assert.match(tabs[2], /► Partenza +1 +Ironhold → +2 +Stonepeak +\d+ Cibo ↔ \d+ Pietra/);
  assert.match(tabs[3], /In questo mondo la diplomazia è spenta/);
  for (const drawn of [panel, ...tabs]) {
    const panelRows = drawn.split('\n');
    assert.equal(panelRows.length, 23);
    assert(panelRows.every((line) => [...line].length === 80));
  }
  assert.deepEqual(world.market, marketBefore);
  assert.deepEqual(world.kingdoms.map(({ session }) => session.random.draws), rngBefore);
  advanceWorld(world, shipment.arrivalTick - world.tick);
  assert.equal(world.market.totals.trades, 1);
  assert.equal(world.market.totals.delivered.food, offer.give.lots);
  assert.equal(world.market.totals.delivered.stone, offer.want.lots);

  settings.kingdoms.atlas.trade.enabled = false;
  assert.equal(createWorld(settings, spec).market, undefined);
  assert.throws(() => createWorld(settings, { ...spec, preset: 'duel' }), /Unknown Seven Kingdoms preset/);
}

// A vital good's desired stock (E175): `vitalDesiredTicks` of need raises the shortage line, and with it the
// surplus line and the acceptance ceiling, of food and water only; 0 leaves the stockpile target alone.
function vitalDesiredContracts() {
  const world = fixture();
  const hold = world.kingdoms[0];
  hold.session.state.production = { needPerTick: { food: 0.5, water: 0.5 } };
  const plain = stockView(hold, world.market.settings, 'water');
  assert.deepEqual(plain, { reserve: 50, stock: 50.25, surplus: 0, shortage: -41, headroom: -1 });
  const settings = { ...world.market.settings, vitalDesiredTicks: 240 };
  for (const good of ['food', 'water']) {
    assert.deepEqual(stockView(hold, settings, good), { reserve: 50, stock: 50.25, surplus: -70, shortage: 69, headroom: 69 });
  }
  assert.deepEqual(stockView(hold, settings, 'stone'), stockView(hold, world.market.settings, 'stone'));
  assert.deepEqual(stockView(hold, { ...world.market.settings, vitalDesiredTicks: undefined }, 'water'), plain);
}

exactTrade();
vitalDesiredContracts();
routeContracts();
rejectedAndCancelledTrades();
liveAtlas();
const results = [0, 101, 202, 303].map((seed) => {
  const first = generatedBatches(seed);
  assert.deepEqual(generatedBatches(seed), first);
  return { seed, ...first };
});
console.log('Seven Kingdoms trade: PASS route, ticks 100/200/219/220, reserves, vital desired stock, contention, expiry, blocked recovery, extinction and Atlas UI');
console.log(JSON.stringify({ batches: 1000, deterministicReplay: true, results }));
