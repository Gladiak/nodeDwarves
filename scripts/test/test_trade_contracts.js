#!/usr/bin/env node
'use strict';

// The Merchants' stage 1 (`trade.money`, TRADE.md 12.1): money, the treasury, the towns beyond the map's edge, the
// visiting merchant and the trade camps trading for coin, the trade panel ([t]), the dashboard's treasury, the
// Colony Report's trade row and the Event Log's coin messages. Off: no trade state, no coin on the merchant, no
// panel key. The towns a pure function of the world (the same state draws the same towns, no Math.random), quotes
// that ask more than they pay and rise as a town's stock falls. On a seeded game: the treasury never negative and
// always the founding purse plus the income less the expense, the stores and the towns' stocks and purses never
// negative, the ledger and the history bounded, the coin merchant never on his way longer than `walkTicks`, the
// same seed the same books. The panel's two tabs, the dashboard and the report at 80x24, 120x40 and 180x56 in
// English and Italian: every row the screen's width, no raw key or placeholder, no Math.random, the state unchanged.
// The coin messages translated.
// Stages 2 and 3 (`trade.caravans`, `trade.export`, `trade.spending`, `trade.house`), each off until measured: off, no
// caravan, house or mercenary state and the panel's two tabs. On a seeded game with every stage on: the trading post
// raised, caravans leaving and coming home, never more on the road than the house allows, every carrier off the map
// (away, in the job pool of none) and in exactly one caravan, the treasury still the books, the house's rank never
// falling and always its points' rank, the same seed the same trade. The map shows the post, the gold road's signposts
// and no carrier walking the village; the legend names the post. The Routes and House tabs at 80x24, 120x40 and
// 180x56 in English and Italian: every row inside the panel, no raw key or placeholder, no Math.random. The
// caravans', ships', house's and spending's messages translated.
// The fix round (E283): what the next upgrade takes kept before any sale (and nothing for a structure at its top level),
// fresh food bought only with less than `buyFoodMonths` in store, the next upgrade's iron bought from the treasury into
// the stores and the ledger.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { renderFrame } = require('../../src/render');
const { translateEventText } = require('../../src/render/event_text');
const { resolveKeyBarKeys } = require('../../src/render/panels/key_bar');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { drawTowns, quote, townPrice } = require('../../src/simulation/economy/towns');
const { houseEffects, rankFor } = require('../../src/simulation/economy/merchant_house');
const { buildTradePanel, tradeTabs } = require('../../src/render/trade/trade_panel');
const { buildLegendSections } = require('../../src/render/panels/legend');
const { sellFloor, shortfall } = require('../../src/simulation/economy/coin_trade');
const { updateSpending } = require('../../src/simulation/economy/trade_spending');
const { nextUpgradeNeeds } = require('../../src/simulation/economy/upgrade_needs');

const SEED = 2800001;
const TICKS = 4000;
const SIZES = [[80, 24], [120, 40], [180, 56]];
const STAGES = ['caravans', 'export', 'spending', 'house'];
const STAGE_TICKS = 8000;
const RAW = /\b(trade|hud|report)\.[a-z_]+\.[a-z_]+|\{[a-z_0-9]+\}/;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stripAnsi(text) {
  return String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

function gameConfig(on, stages = false) {
  const config = loadConfig();
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.trade.money.enabled = on;
  for (const key of STAGES) config.trade[key].enabled = stages;
  return config;
}

function play(config, ticks, onTick) {
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try {
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 190, height: 60 }, { columns: 190, rows: 60 });
    const state = createInitialState(config, runtime);
    for (let t = 1; t <= ticks; t += 1) {
      stepState(state, config, runtime, null);
      if (onTick) onTick(state, t);
    }
    return state;
  } finally {
    Math.random = original;
  }
}

function withoutRandom(fn) {
  const original = Math.random;
  Math.random = () => { throw new Error('drew Math.random'); };
  try { return fn(); } finally { Math.random = original; }
}

// Off: no trade state, the merchant trades in kind, no trade key on the bar.
function checkOff() {
  assert.equal(loadConfig().trade.money.enabled, true, 'money is on since game 4.1.0 (E283)');
  const state = play(gameConfig(false), 1200, (current) => {
    assert(!(current.merchant && current.merchant.coinLog), 'no coin merchant with money off');
  });
  assert.equal(state.trade, undefined, 'no trade state with money off');
  const keys = resolveKeyBarKeys(state, { config: gameConfig(false) }).map(([key]) => key);
  assert(!keys.includes('t'), 'no trade key with money off');
}

// The towns: pure on the world, prices that rise as stock falls, asks above bids.
function checkTowns() {
  const config = gameConfig(true);
  const state = play(config, 1);
  const first = withoutRandom(() => drawTowns(config, state));
  const second = withoutRandom(() => drawTowns(config, state));
  assert.deepEqual(first, second, 'the same world draws the same towns');
  assert.equal(first.length, config.trade.towns.count, 'the configured number of towns');
  assert.equal(new Set(first.map((town) => town.name)).size, first.length, 'town names never repeat');
  for (const town of first) {
    assert(Object.keys(config.trade.towns.ways).includes(town.way), `${town.name}: a known way`);
    assert(town.purse > 0 && town.days > 0, `${town.name}: a purse and a distance`);
    for (const good of config.trade.money.goods) {
      const bid = quote(config, town, good, 10, 'sell', 0);
      const ask = quote(config, town, good, 10, 'buy', 0);
      assert(ask > bid, `${town.name} ${good}: the ask ${ask} above the bid ${bid}`);
      const before = townPrice(config, town, good);
      const scarcer = { ...town, stock: { ...town.stock, [good]: town.stock[good] * 0.5 } };
      assert(townPrice(config, scarcer, good) >= before, `${town.name} ${good}: a scarcer good costs no less`);
    }
  }
}

// On: the books add up every tick and the same seed keeps the same books.
function checkBooks() {
  const config = gameConfig(true);
  const money = config.trade.money;
  let walking = 0;
  let longestWalk = 0;
  let visits = 0;
  let lastPhase = null;
  const state = play(config, TICKS, (current, tick) => {
    const trade = current.trade;
    assert(trade, `tick ${tick}: trade state with money on`);
    assert(Number.isFinite(trade.coins) && trade.coins >= 0, `tick ${tick}: treasury ${trade.coins} never negative`);
    const books = money.startPurse + trade.total.income - trade.total.expense;
    assert(Math.abs(books - trade.coins) < 1e-6, `tick ${tick}: treasury ${trade.coins} equals the books ${books}`);
    for (const [good, units] of Object.entries(current.stockpile)) assert(units >= -1e-9, `tick ${tick}: ${good} ${units} in store`);
    for (const town of trade.towns) {
      assert(town.purse >= -1e-9, `tick ${tick}: ${town.name}'s purse ${town.purse}`);
      for (const [good, units] of Object.entries(town.stock)) assert(units >= -1e-9, `tick ${tick}: ${town.name} ${good} ${units}`);
    }
    assert(trade.ledger.length <= money.ledgerLimit, 'the ledger is bounded');
    assert(trade.history.length <= money.historySamples, 'the history is bounded');
    const merchant = current.merchant || {};
    if (merchant.phase !== lastPhase && merchant.phase === 'entering') visits += 1;
    lastPhase = merchant.phase;
    walking = merchant.phase === 'entering' || merchant.phase === 'exiting' ? walking + 1 : 0;
    longestWalk = Math.max(longestWalk, walking);
  });
  assert(visits >= 3, `the merchant came back (${visits} visits)`);
  assert(longestWalk <= 2 * money.merchant.walkTicks + 2, `the coin merchant walked ${longestWalk} ticks at most`);
  assert(state.trade.total.income > 0, 'the colony sold something');
  assert(state.trade.ledger.length > 0, 'deals in the ledger');
  const replay = play(config, TICKS);
  assert.deepEqual(replay.trade, state.trade, 'the same seed keeps the same books');
  return state;
}

// The panel's tabs, the dashboard and the report at three sizes in two languages.
function checkViews() {
  for (const [columns, rows] of SIZES) {
    const config = gameConfig(true);
    config.persistence = { ...config.persistence, enabled: false };
    const session = createGameSession(config, buildRuntime(config.display, { columns, rows }), { scenarioId: 'free', seed: 4242 });
    for (let tick = 0; tick < 1500; tick += 1) advanceGameSession(session);
    const { state, runtime } = session;
    assert(state.trade, `${columns}x${rows}: trade state`);
    const keys = resolveKeyBarKeys(state, { config: session.config }).map(([key]) => key);
    assert(keys.includes('t'), 'the trade key on the bar with money on');
    for (const view of [null, 0, 1]) {
      const frames = {};
      for (const lang of ['en', 'it']) {
        const panelConfig = structuredClone(session.config);
        panelConfig.display.language = lang;
        const ui = structuredClone(state.ui || {});
        if (view !== null) ui.tradePanel = { open: true, tab: view, town: null, scroll: 0 };
        const before = JSON.stringify(state);
        const text = withoutRandom(() => stripAnsi(renderFrame({ ...state, ui }, panelConfig, runtime, {
          timeControls: { enabled: true, paused: true, pauseReason: 'manual', selectedLabel: '1x' },
        })));
        assert.equal(JSON.stringify(state), before, `${columns}x${rows} ${lang}: drawing changed the state`);
        const lines = text.split('\n').filter((row, index, all) => index < all.length - 1 || row);
        lines.forEach((row, index) => assert.equal(Array.from(row).length, columns, `${columns}x${rows} ${lang} tab ${view}: row ${index} is ${Array.from(row).length} wide`));
        const raw = text.match(RAW);
        assert(!raw, `${columns}x${rows} ${lang} tab ${view}: raw key ${raw && raw[0]}`);
        if (view !== null) assert(text.includes(lang === 'it' ? 'COMMERCIO' : 'TRADE'), `${columns}x${rows} ${lang}: the panel's title`);
        else assert(text.includes('¤'), `${columns}x${rows} ${lang}: the treasury on the dashboard`);
        frames[lang] = text;
      }
      assert.notEqual(frames.it, frames.en, `${columns}x${rows} tab ${view}: Italian differs from English`);
    }
    for (const lang of ['en', 'it']) {
      const reportConfig = structuredClone(session.config);
      reportConfig.display.language = lang;
      const report = withoutRandom(() => buildColonyReport('economy', state, reportConfig, {}));
      const row = (report.blocks || []).flatMap((block) => block.rows || []).find((entry) => entry.label === (lang === 'it' ? 'Commercio' : 'Trade'));
      assert(row, `the Economy page's trade row in ${lang}`);
      assert(!RAW.test(`${row.value} ${row.note}`) && row.value.includes('¤'), `the trade row in ${lang}: ${row.value} / ${row.note}`);
    }
  }
}

// The coin messages in Italian.
function checkEvents() {
  const config = loadConfig();
  config.display.language = 'it';
  const messages = [
    'Merchant from Oakhollow: sold provisions 16, wood 4, bought food 30 (-410 crowns)',
    'Merchant from Oakhollow: sold provisions 16 (+300 crowns)',
    'Merchant from Oakhollow: bought food 30 (-410 crowns)',
    'Trade camp: Thronesteel Concord sold wood 12, bought stone 7 (+20 crowns)',
    'Trade camp: Thronesteel Concord sold wood 12 (+60 crowns)',
    'Trade camp: Thronesteel Concord bought food 9 (-120 crowns)',
  ];
  for (const message of messages) {
    const text = translateEventText(message, config);
    assert(text.includes('corone') && !/crowns|sold|bought|provisions|food|wood/.test(text), `translated: ${text}`);
  }
}

// Stages 2 and 3 off: no state of theirs and the panel's two tabs.
function checkStagesOff() {
  const defaults = loadConfig();
  for (const key of STAGES) assert.equal(defaults.trade[key].enabled, true, `trade.${key} is on since game 4.1.0 (E283)`);
  const config = gameConfig(true);
  const state = play(config, 1200);
  assert(state.trade && !state.trade.caravans && !state.trade.house && !state.trade.mercenaries, 'no stage 2-3 state with the stages off');
  assert(!(state.structures || []).some((entry) => entry.type === 'trading_post'), 'no trading post with the caravans off');
  assert.deepEqual(tradeTabs(config), ['markets', 'books'], 'the two tabs with the stages off');
}

// The fix round (E283): what the next upgrades take stays home and is bought when the stores lack it; fresh food is
// bought only while all the food in store is below `buyFoodMonths` of the need.
function checkUpgradeRules() {
  const config = gameConfig(true, true);
  const state = play(config, 600);
  const mine = { id: 'mine_contract', type: 'mine', level: 15, x: 1, y: 1 };
  state.structures.push(mine);
  const needs = nextUpgradeNeeds(state, config);
  const mineConfig = config.structures.mine;
  assert(needs.iron >= Math.ceil(mineConfig.upgradeBaseCost.iron * Math.pow(mineConfig.upgradeCostScale, 14)), 'the next mine level\'s iron needed');
  assert.equal(nextUpgradeNeeds(state, config).iron, needs.iron, 'the needs pure');
  const kept = sellFloor(state, config, 'iron');
  const loose = gameConfig(true, true);
  loose.trade.money.keep.upgrades = 0;
  assert.equal(kept - sellFloor(state, loose, 'iron'), needs.iron, 'the next upgrade\'s iron kept before any sale');
  mine.level = mineConfig.levelMax;
  assert(nextUpgradeNeeds(state, config).iron < needs.iron, 'a structure at its top level needs nothing');
  mine.level = 15;
  const need = state.production.needPerTick.food;
  assert(need > 0, 'a food need');
  state.stockpile.food = need * 800;
  state.stockpile.provisions = 0;
  assert.equal(shortfall(state, config, 'food'), 0, 'no food bought with a year in store');
  state.stockpile.food = 0;
  assert(shortfall(state, config, 'food') > 0, 'food bought with the stores empty');
  state.stockpile.food = need * 800;
  state.stockpile.iron = 0;
  state.trade.coins = 1e6;
  state.tick = config.trade.spending.upgrades.everyTicks * 50;
  const before = state.trade.coins;
  withoutRandom(() => updateSpending(state, config));
  assert(state.stockpile.iron > 0 && state.stockpile.iron <= needs.iron, `iron bought for the next upgrade: ${state.stockpile.iron}`);
  assert(state.trade.coins < before, 'paid from the treasury');
  assert(state.trade.ledger.some((entry) => entry.who === 'imports' && entry.bought.iron > 0), 'the purchase in the ledger');
}

// Every stage on: caravans, carriers, books, ranks and replay.
function checkStages() {
  const config = gameConfig(true, true);
  const money = config.trade.money;
  let lastRank = 0;
  let launches = 0;
  let lastTrips = 0;
  const seenCaravans = new Set();
  const state = play(config, STAGE_TICKS, (current, tick) => {
    const trade = current.trade;
    const books = money.startPurse + trade.total.income - trade.total.expense;
    assert(Math.abs(books - trade.coins) < 1e-6, `tick ${tick}: treasury ${trade.coins} equals the books ${books}`);
    assert(trade.coins >= 0, `tick ${tick}: treasury never negative`);
    for (const [good, units] of Object.entries(current.stockpile)) assert(units >= -1e-9, `tick ${tick}: ${good} ${units} in store`);
    const caravans = trade.caravans;
    if (!caravans) return;
    assert(caravans.active.length <= houseEffects(current, config).maxActive, `tick ${tick}: no more caravans than the house allows`);
    const members = new Map();
    for (const caravan of caravans.active) {
      if (!seenCaravans.has(caravan.id)) {
        seenCaravans.add(caravan.id);
        launches += 1;
      }
      for (const id of caravan.memberIds) {
        assert(!members.has(id), `tick ${tick}: ${id} in two caravans`);
        members.set(id, caravan.id);
      }
    }
    for (const dwarf of current.dwarves) {
      if (dwarf.tradeCaravanId) {
        assert.equal(members.get(dwarf.id), dwarf.tradeCaravanId, `tick ${tick}: carrier ${dwarf.id} in its caravan`);
        assert(dwarf.expedition === true && !dwarf.job, `tick ${tick}: carrier ${dwarf.id} away, without a job`);
      } else {
        assert(!members.has(dwarf.id), `tick ${tick}: ${dwarf.id} in a caravan but not marked`);
      }
    }
    for (const id of members.keys()) assert(current.dwarves.some((dwarf) => dwarf.id === id), `tick ${tick}: carrier ${id} alive`);
    assert(caravans.stats.trips + caravans.stats.voyages >= lastTrips, `tick ${tick}: trips never fall`);
    lastTrips = caravans.stats.trips + caravans.stats.voyages;
    if (trade.house) {
      assert(trade.house.rank >= lastRank, `tick ${tick}: the house's rank never falls`);
      assert.equal(trade.house.rank, rankFor(config, trade.house.points), `tick ${tick}: the rank of the house's points`);
      lastRank = trade.house.rank;
    }
  });
  assert((state.structures || []).some((entry) => entry.type === 'trading_post'), 'the trading post raised');
  assert(launches >= 3, `caravans left (${launches})`);
  assert(state.trade.caravans.stats.trips >= 2, `caravans came home (${state.trade.caravans.stats.trips})`);
  assert(state.trade.house && state.trade.house.story.length >= 1, 'the merchant house founded, with its story');
  assert((state.trade.total.incomeByKind.caravans || 0) + (state.trade.total.expenseByKind.caravans || 0) > 0, 'the caravans booked');
  const replay = play(config, STAGE_TICKS);
  assert.deepEqual(replay.trade, state.trade, 'the same seed keeps the same trade');
  return { config, state };
}

// The map, the legend and the Routes and House tabs with every stage on.
function checkStageViews({ config, state }) {
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 190, height: 60 }, { columns: 190, rows: 60 });
  const before = JSON.stringify(state);
  const frame = withoutRandom(() => stripAnsi(renderFrame({ ...state, ui: structuredClone(state.ui || {}) }, config, runtime,
    { timeControls: { enabled: true, paused: true, pauseReason: 'manual', selectedLabel: '1x' } })));
  assert(JSON.stringify(state) === before, 'drawing the map changed the state');
  assert(frame.includes(config.symbols.trading_post), 'the trading post on the map');
  assert(/╡ [▲▼◄►] /.test(frame.split('\n')[0]), 'a signpost on the map frame');
  const legend = withoutRandom(() => JSON.stringify(buildLegendSections(config, { color: false })));
  assert(/Trading ?Post/i.test(legend), 'the legend names the trading post');
  const tabs = tradeTabs(config);
  assert.deepEqual(tabs, ['markets', 'routes', 'books', 'house'], 'the four tabs with every stage on');
  for (const [columns, rows] of SIZES) {
    const size = buildRuntime(config.display, { columns, rows });
    for (const lang of ['en', 'it']) {
      const panelConfig = structuredClone(config);
      panelConfig.display.language = lang;
      for (const id of ['routes', 'house']) {
        for (const scroll of [0, 999]) {
          const view = { ...state, ui: { ...(state.ui || {}), tradePanel: { open: true, tab: tabs.indexOf(id), town: null, scroll } } };
          const panel = withoutRandom(() => buildTradePanel(view, panelConfig, size));
          assert(panel, `${columns}x${rows} ${lang} ${id}: the panel`);
          const text = panel.lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n');
          panel.lines.forEach((line, index) => {
            const row = typeof line === 'string' ? line : line.text;
            assert(Array.from(row).length <= panel.width, `${columns}x${rows} ${lang} ${id}: row ${index} wider than the panel`);
          });
          const raw = text.match(RAW);
          assert(!raw, `${columns}x${rows} ${lang} ${id}: raw key ${raw && raw[0]}`);
        }
      }
    }
  }
  assert(JSON.stringify(state) === before, 'drawing the tabs changed the state');
}

// The stages' messages in Italian.
function checkStageEvents() {
  const config = loadConfig();
  config.display.language = 'it';
  const messages = [
    'Caravan back from Brackenford: sold 24 wood, 6 stone, bought 29 food (-886 crowns)',
    'Caravan back from Brackenford: sold 24 wood (+300 crowns)',
    'Caravan back from Brackenford: bought 30 food (-679 crowns)',
    'Caravan back from Brackenford empty-handed',
    'Caravan back from the road to Brackenford: the colony needs its people',
    'Ship Gull back from Oakhollow: sold 400 stone, bought 20 food (+900 crowns)',
    'Ship Gull back from Oakhollow empty-handed',
    'Caravan of 3 left for Brackenford with 24 wood, 6 stone',
    'Caravan of 3 left for Brackenford',
    'Ship Gull sailed for Oakhollow with 400 stone',
    'Trading ship Gull launched at the jetty',
    'Trading ship Gull lost at sea with 4 hands',
    'Caravan to Brackenford robbed on the road: lost 13 wood, 90 stone, 1 carriers killed',
    'Caravan to Brackenford robbed on the road',
    'The merchant house rises to rank 3',
    'Merchant house Cinder-Keep founded by Galdvorn Rootgrip',
    'Trading post raised by the village road',
    'Mercenaries hired for the season (600 crowns)',
    'Bought 20 mithril at a ruinous price (3200 crowns)',
    'Bought 200 iron, 120 stone for the upgrades (4100 crowns)',
  ];
  for (const message of messages) {
    const text = translateEventText(message, config);
    assert(text !== message && !/crowns|\bsold\b|\bbought\b|\bfood\b|\bwood\b|Caravan|Trading|Ship |merchant house/.test(text), `translated: ${text}`);
  }
}

function main() {
  checkOff();
  checkStagesOff();
  checkUpgradeRules();
  checkTowns();
  checkBooks();
  checkViews();
  checkEvents();
  checkStageViews(checkStages());
  checkStageEvents();
  console.log('trade contracts: ok');
}

main();
