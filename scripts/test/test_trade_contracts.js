#!/usr/bin/env node
'use strict';

// The Merchants' stage 1 (`trade.money`, TRADE.md 12.1): money, the treasury, the towns beyond the map's edge, the
// visiting merchant and the trade camps trading for coin, the trade panel ([t]), the dashboard's treasury, the
// Colony Report's trade row and the Event Log's coin messages. Off: no trade state, no coin on the merchant, no
// panel key. The towns a pure function of the world (the same state draws the same towns, no Math.random), quotes
// that ask more than they pay and rise as a town's stock falls. On a seeded game: the treasury never negative and
// always the founding purse plus the income less the expense, the stores and the towns' stocks and purses never
// negative, the ledger and the history bounded, the coin merchant never on his way longer than `walkTicks`, the
// same seed the same books. The panel's tabs (Today, Towns, a town's prices, Books; E287), the dashboard and the report
// at 80x24, 120x40 and 180x56 in English and Italian: every row the screen's width, no raw key or placeholder, no
// Math.random, the state unchanged. The panel's keys: the arrows choose a town on Towns, Enter shows its prices, Esc
// goes back, the key bar says so; the Ledger names the upgrades' purchases as such.
// The coin messages translated.
// Stages 2 and 3 (`trade.caravans`, `trade.export`, `trade.spending`, `trade.house`), each off until measured: off, no
// caravan, house or mercenary state and no House tab. On a seeded game with every stage on: the trading post
// raised, caravans leaving and coming home, never more on the road than the house allows, every carrier off the map
// (away, in the job pool of none) and in exactly one caravan, the treasury still the books, the house's rank never
// falling and always its points' rank, the same seed the same trade. The map shows the post, the gold road's signposts
// and no carrier walking the village; the legend names the post. Every tab (the caravans on Today) at 80x24, 120x40
// and 180x56 in English and Italian: every row inside the panel, no raw key or placeholder, no Math.random. The
// caravans', ships', house's and spending's messages translated.
// The fix round (E283): what the next upgrade takes kept before any sale (and nothing for a structure at its top level),
// fresh food bought only with less than `buyFoodMonths` in store, the next upgrade's iron bought from the treasury into
// the stores and the ledger.
// Stage 4 (`trade.wealthRaids`, `trade.townEvents`, on since E285): off, no risks or town events, no `wealth` factor on the raids;
// the wealth's pull (none up to `reference` crowns a dwarf, capped at `maxExcess`); on a seeded game the books, stores,
// towns' stocks and purses as before, every event of a known kind and length, a town at war closed, goodwill within
// [-1, 1], brigands only on a town the caravans walked to, the `wealth` factor on the raids, the same seed the same
// risks; a famine answered from a surplus (the stores, the town, the treasury's books and the ledger) and refused
// without one; turning the events off clears them; the Today and Towns tabs and the towns' prices with every event at
// three sizes in English and Italian; the stage's messages translated.

const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { renderFrame } = require('../../src/render');
const { translateEventText, translatePhrase } = require('../../src/render/event_text');
const { resolveKeyBarKeys } = require('../../src/render/panels/key_bar');
const { buildColonyReport } = require('../../src/telemetry/colony_report');
const { drawTowns, quote, townPrice } = require('../../src/simulation/economy/towns');
const { houseEffects, rankFor } = require('../../src/simulation/economy/merchant_house');
const { buildTradePanel, tradeTabs, townList } = require('../../src/render/trade/trade_panel');
const { closeTradeDetail, moveTradePanel, openTradeDetail } = require('../../src/runtime/panel_state');
const { buildLegendSections } = require('../../src/render/panels/legend');
const { sellFloor, shortfall } = require('../../src/simulation/economy/coin_trade');
const { updateSpending } = require('../../src/simulation/economy/trade_spending');
const { nextUpgradeNeeds } = require('../../src/simulation/economy/upgrade_needs');
const { wealthPull } = require('../../src/simulation/economy/wealth');
const { updateTradeRisks } = require('../../src/simulation/economy/trade_risks');
const { isTownClosed, townEvent } = require('../../src/simulation/economy/towns');
const { brigandsChance } = require('../../src/simulation/economy/caravans');
const { beforeStruggle } = require('./before_struggle');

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

// The seed was chosen on the game before STRUGGLE.md: on the harder one its colony sends one caravan in 8,000 ticks.
function gameConfig(on, stages = false) {
  const config = beforeStruggle(loadConfig());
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
    // The map alone, then Today, Towns, a town's prices (Enter on Towns) and Books.
    for (const view of [null, 0, 1, 'prices', 2]) {
      const frames = {};
      for (const lang of ['en', 'it']) {
        const panelConfig = structuredClone(session.config);
        panelConfig.display.language = lang;
        const ui = structuredClone(state.ui || {});
        if (view !== null) ui.tradePanel = { open: true, tab: view === 'prices' ? 1 : view, town: null, detail: view === 'prices', scroll: 0 };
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
  // The council's name in every event that carries it is one the Event Log translates.
  for (const file of ['economy/trade_risks.js', 'economy/trade_spending.js', 'council/steward.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'simulation', file), 'utf8');
    const [, label] = /'colony_council', 'primary', '([^']+)'/.exec(source);
    assert.equal(translatePhrase(label, config), 'Consiglio della colonia', `${file}: "${label}" stays English`);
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
  assert.deepEqual(tradeTabs(config), ['today', 'towns', 'books'], 'no House tab with the stages off');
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

// The map, the legend and every tab (a town's prices too) with every stage on, the caravans on Today.
function checkStageViews({ config, state }) {
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 190, height: 60 }, { columns: 190, rows: 60 });
  const before = JSON.stringify(state);
  const frame = withoutRandom(() => stripAnsi(renderFrame({ ...state, ui: structuredClone(state.ui || {}) }, config, runtime,
    { timeControls: { enabled: true, paused: true, pauseReason: 'manual', selectedLabel: '1x' } })));
  assert(JSON.stringify(state) === before, 'drawing the map changed the state');
  // A dwarf standing on the post hides its glyph (the seeded game's last tick may leave one there), so the post is
  // also looked for with the dwarves on its cells left out.
  const posts = (state.structures || []).filter((entry) => entry.type === 'trading_post');
  const onPost = (dwarf) => posts.some((post) => post.x === dwarf.x && post.y === dwarf.y);
  const clear = withoutRandom(() => stripAnsi(renderFrame({ ...state, dwarves: state.dwarves.filter((dwarf) => !onPost(dwarf)),
    ui: structuredClone(state.ui || {}) }, config, runtime, { timeControls: { enabled: true, paused: true, pauseReason: 'manual', selectedLabel: '1x' } })));
  assert(clear.includes(config.symbols.trading_post), 'the trading post on the map');
  assert(/╡ [▲▼◄►] /.test(frame.split('\n')[0]), 'a signpost on the map frame');
  const legend = withoutRandom(() => JSON.stringify(buildLegendSections(config, { color: false })));
  assert(/Trading ?Post/i.test(legend), 'the legend names the trading post');
  const tabs = tradeTabs(config);
  assert.deepEqual(tabs, ['today', 'towns', 'books', 'house'], 'the four tabs with every stage on');
  for (const [columns, rows] of SIZES) {
    const size = buildRuntime(config.display, { columns, rows });
    for (const lang of ['en', 'it']) {
      const panelConfig = structuredClone(config);
      panelConfig.display.language = lang;
      for (const id of ['today', 'towns', 'prices', 'books', 'house']) {
        for (const scroll of [0, 999]) {
          const tab = tabs.indexOf(id === 'prices' ? 'towns' : id);
          const view = { ...state, ui: { ...(state.ui || {}), tradePanel: { open: true, tab, town: null, detail: id === 'prices', scroll } } };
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

// The panel's keys (E287) on a game with every stage on: left and right walk the tabs, up and down choose a town on
// Towns in the tab's order, Enter shows its prices and Esc goes back, Enter does nothing on another tab; the key bar
// names the keys that work; the Ledger names the upgrades' purchases as such (never as rare ore).
function checkPanelKeys({ config, state }) {
  const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
  const view = structuredClone(state);
  view.ui = { ...(view.ui || {}), tradePanel: { open: true, tab: 0, town: null, detail: false, scroll: 0 } };
  const panel = view.ui.tradePanel;
  const keysNow = () => resolveKeyBarKeys(view, { config }).map(([key]) => key);
  assert(!openTradeDetail(view, config), 'Enter opens nothing on Today');
  assert(!keysNow().includes('Enter'), 'no Enter on the key bar on Today');
  moveTradePanel(view, config, runtime, 1, 0);
  assert.equal(tradeTabs(config)[panel.tab], 'towns', 'right to Towns');
  assert(keysNow().includes('Enter'), 'Enter on the key bar on Towns');
  const towns = townList(view, config);
  assert(towns.length >= 2, 'towns to choose from');
  moveTradePanel(view, config, runtime, 0, 1);
  assert.equal(panel.town, towns[1].id, 'down chooses the second town');
  assert(openTradeDetail(view, config) && panel.detail, 'Enter shows its prices');
  assert(keysNow().includes('Esc'), 'Esc on the key bar on the prices');
  const shown = withoutRandom(() => buildTradePanel(view, config, runtime));
  assert(shown.lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n').includes(towns[1].name), 'the prices are the chosen town\'s');
  moveTradePanel(view, config, runtime, 0, 1);
  assert.equal(panel.town, towns[1].id, 'the arrows scroll the prices, the town stays');
  assert(closeTradeDetail(view) && !panel.detail, 'Esc goes back to the towns');
  assert(!closeTradeDetail(view), 'Esc on the towns closes nothing more');
  openTradeDetail(view, config);
  moveTradePanel(view, config, runtime, 1, 0);
  assert(!panel.detail, 'a new tab leaves the prices');
  for (const lang of ['en', 'it']) {
    const ledgerConfig = structuredClone(config);
    ledgerConfig.display.language = lang;
    const books = { ...view, trade: { ...view.trade, ledger: [{ tick: 400, who: 'imports', town: 'Thornby', sold: {}, bought: { wood: 4 }, coins: -26 }] } };
    books.ui = { ...view.ui, tradePanel: { open: true, tab: tradeTabs(config).indexOf('books'), town: null, detail: false, scroll: 0 } };
    const text = withoutRandom(() => buildTradePanel(books, ledgerConfig, buildRuntime(config.display, { columns: 180, rows: 56 })))
      .lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n');
    assert(text.includes(lang === 'it' ? 'acquisti per le migliorie, Thornby' : 'upgrade purchases, Thornby'), `${lang}: the upgrades' purchases in the Ledger`);
    assert(!/rare ore, Thornby|minerale raro, Thornby/.test(text), `${lang}: no rare ore for an upgrade purchase`);
  }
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

// Stage 4 off: no risks, no town events, no `wealth` factor on the raids; the wealth's pull by its settings.
function checkStage4Off() {
  const defaults = loadConfig();
  assert.equal(defaults.trade.wealthRaids.enabled, true, 'wealth raids on since E285');
  assert.equal(defaults.trade.townEvents.enabled, true, 'town events on since E285');
  const config = gameConfig(true, true);
  config.trade.wealthRaids.enabled = false;
  config.trade.townEvents.enabled = false;
  const state = play(config, 2400);
  assert.equal(state.trade.risks, undefined, 'no risks with stage 4 off');
  assert(state.trade.towns.every((town) => !('event' in town) && !('goodwill' in town)), 'no town event or goodwill with stage 4 off');
  const factors = (((state.modifierLedger || {}).raidChance || {}).colony || {}).factors || {};
  assert(!('wealth' in factors), 'no wealth factor on the raids with stage 4 off');
  assert.equal(wealthPull(state, config), null, 'no pull with the switch off');
  const on = structuredClone(config);
  on.trade.wealthRaids.enabled = true;
  on.trade.townEvents.enabled = true;
  const settings = on.trade.wealthRaids;
  const probe = { stockpile: {}, dwarves: Array.from({ length: 10 }, (_, i) => ({ id: i })), trade: { coins: 0 } };
  probe.trade.coins = settings.reference * 10;
  const even = wealthPull(probe, on);
  assert(even.excess === 0 && even.chance === 1 && even.strength === 1, 'no pull at the reference');
  probe.trade.coins = settings.reference * 10 * 1.4;
  const rich = wealthPull(probe, on);
  assert(Math.abs(rich.excess - 0.4) < 1e-9 && Math.abs(rich.chance - (1 + settings.chanceSlope * 0.4)) < 1e-9, 'the pull grows with the excess');
  probe.trade.coins = settings.reference * 10 * 50;
  const capped = wealthPull(probe, on);
  assert.equal(capped.excess, settings.maxExcess, 'the excess capped');
  assert(Math.abs(capped.strength - (1 + settings.strengthSlope * settings.maxExcess)) < 1e-9, 'the strength capped');
}

function stage4Config() {
  const config = gameConfig(true, true);
  config.trade.wealthRaids.enabled = true;
  config.trade.townEvents.enabled = true;
  return config;
}

// Stage 4 on a seeded game: the books as before, events of known kinds and lengths, brigands where caravans walk.
function checkStage4() {
  const config = stage4Config();
  const events = config.trade.townEvents;
  const money = config.trade.money;
  const kinds = new Set(['toll', 'embargo', 'famine', 'fair']);
  const seen = new Set();
  const state = play(config, STAGE_TICKS, (current, tick) => {
    const trade = current.trade;
    const books = money.startPurse + trade.total.income - trade.total.expense;
    assert(Math.abs(books - trade.coins) < 1e-6, `tick ${tick}: treasury ${trade.coins} equals the books ${books}`);
    for (const [good, units] of Object.entries(current.stockpile)) assert(units >= -1e-9, `tick ${tick}: ${good} ${units} in store`);
    for (const town of trade.towns) {
      for (const [good, units] of Object.entries(town.stock)) assert(units >= 0, `tick ${tick}: ${town.name} ${good} ${units}`);
      assert(town.purse >= 0, `tick ${tick}: ${town.name}'s purse`);
      const goodwill = Number(town.goodwill || 0);
      assert(goodwill >= -1 && goodwill <= 1, `tick ${tick}: ${town.name}'s goodwill ${goodwill}`);
      const event = town.event;
      if (!event) continue;
      assert(kinds.has(event.type), `tick ${tick}: ${town.name}'s event ${event.type}`);
      seen.add(event.type);
      const length = event.until - event.since;
      if (event.type === 'fair') assert.equal(length, 1, 'a fair lasts its season');
      else {
        const [low, high] = events[event.type].seasons;
        assert(length >= low && length <= high, `tick ${tick}: ${event.type} lasts ${length} seasons`);
      }
      if (event.type === 'embargo') assert(isTownClosed(config, current, town), `tick ${tick}: ${town.name} at war is closed`);
      if (event.type === 'toll') assert.equal(event.extra, events.toll.extra, 'the toll\'s rise');
    }
    const brigands = trade.risks && trade.risks.brigands;
    if (brigands) {
      const town = trade.towns.find((entry) => entry.id === brigands.townId);
      assert(town, `tick ${tick}: brigands on a known road`);
      assert.equal(brigands.until - brigands.since, config.trade.wealthRaids.brigands.seasons, 'the brigands\' stay');
      assert(brigandsChance(current, config, town) > 0, `tick ${tick}: the brigands raise that road's robbery`);
      for (const other of trade.towns) if (other !== town) assert.equal(brigandsChance(current, config, other), 0, 'brigands on one road only');
    }
  });
  const stats = state.trade.risks.stats;
  assert(stats.fair >= 1 && stats.toll + stats.embargo + stats.famine >= 1, `events drawn: ${JSON.stringify(stats)}`);
  assert(seen.has('fair'), 'a fair held');
  const factors = (((state.modifierLedger || {}).raidChance || {}).colony || {}).factors || {};
  assert(Number(factors.wealth) >= 1, 'the wealth factor on the raids');
  const replay = play(config, STAGE_TICKS);
  assert.deepEqual(replay.trade.risks, state.trade.risks, 'the same seed keeps the same risks');
  assert.deepEqual(replay.trade.towns, state.trade.towns, 'the same seed keeps the same towns');
  return { config, state };
}

// A famine answered from a surplus and refused without one; the events cleared once turned off.
function checkFamine({ config, state }) {
  const famineConfig = structuredClone(config);
  const events = famineConfig.trade.townEvents;
  events.toll.chance = 0;
  events.embargo.chance = 0;
  events.famine.chance = 1;
  events.fair.seasons = [];
  famineConfig.trade.wealthRaids.enabled = false;
  const relief = events.famine.relief;
  const answered = structuredClone(state);
  for (const town of answered.trade.towns) {
    delete town.event;
    town.goodwill = 0;
    town.purse = 1e6;
  }
  answered.trade.risks.season = -1;
  answered.stockpile[relief.good] = sellFloor(answered, famineConfig, relief.good) + relief.lot * answered.trade.towns.length + 10;
  const coins = answered.trade.coins;
  const stock = answered.stockpile[relief.good];
  const original = Math.random;
  Math.random = mulberry32(7);
  try { updateTradeRisks(answered, famineConfig); } finally { Math.random = original; }
  const towns = answered.trade.towns;
  assert(towns.every((town) => town.event && town.event.type === 'famine'), 'every town in famine');
  assert(towns.every((town) => Math.abs(town.goodwill - relief.goodwill) < 1e-9), 'every famine answered raises goodwill');
  assert.equal(answered.stockpile[relief.good], stock - relief.lot * towns.length, 'the relief out of the stores');
  const price = famineConfig.trade.money.base[relief.good] * relief.priceRatio;
  assert(Math.abs(answered.trade.coins - coins - price * relief.lot * towns.length) < 1e-6, 'the relief paid at the fair price');
  const books = famineConfig.trade.money.startPurse + answered.trade.total.income - answered.trade.total.expense;
  assert(Math.abs(books - answered.trade.coins) < 1e-6, 'the treasury still the books');
  assert.equal(answered.trade.ledger[answered.trade.ledger.length - 1].who, 'relief', 'the relief in the ledger');
  const refused = structuredClone(state);
  for (const town of refused.trade.towns) {
    delete town.event;
    town.goodwill = 0;
  }
  refused.trade.risks.season = -1;
  refused.stockpile[relief.good] = 0;
  Math.random = mulberry32(7);
  try { updateTradeRisks(refused, famineConfig); } finally { Math.random = original; }
  assert(refused.trade.towns.every((town) => Math.abs(town.goodwill - events.famine.refusedGoodwill) < 1e-9), 'a famine refused lowers goodwill');
  const offConfig = structuredClone(config);
  offConfig.trade.townEvents.enabled = false;
  offConfig.trade.wealthRaids.enabled = false;
  withoutRandom(() => updateTradeRisks(answered, offConfig));
  assert.equal(answered.trade.risks, undefined, 'the risks cleared once off');
  assert(answered.trade.towns.every((town) => !('event' in town) && !('goodwill' in town)), 'the town events cleared once off');
  assert(answered.trade.towns.every((town) => townEvent(config, { ...town, event: { type: 'fair' } }) && !townEvent(offConfig, { ...town, event: { type: 'fair' } })),
    'a town event read only with the switch on');
}

// The Today and Towns tabs and every town's prices with every kind of event and brigands, at three sizes in English
// and Italian.
function checkStage4Views({ config, state }) {
  const view = structuredClone(state);
  const types = ['fair', 'famine', 'embargo', 'toll'];
  view.trade.towns.forEach((town, index) => {
    if (index < types.length) town.event = { type: types[index], since: view.trade.risks.season, until: view.trade.risks.season + 2, extra: types[index] === 'toll' ? 0.1 : undefined };
    town.goodwill = index === 0 ? 0.3 : -0.1;
  });
  const road = view.trade.towns[4] || view.trade.towns[0];
  view.trade.risks.brigands = { townId: road.id, since: view.trade.risks.season, until: view.trade.risks.season + 2 };
  const before = JSON.stringify(view);
  const tabs = tradeTabs(config);
  for (const [columns, rows] of SIZES) {
    const size = buildRuntime(config.display, { columns, rows });
    for (const lang of ['en', 'it']) {
      const panelConfig = structuredClone(config);
      panelConfig.display.language = lang;
      for (const town of view.trade.towns) {
        for (const id of ['today', 'towns', 'prices']) {
          const tab = tabs.indexOf(id === 'prices' ? 'towns' : id);
          const shown = { ...view, ui: { ...(view.ui || {}), tradePanel: { open: true, tab, town: town.id, detail: id === 'prices', scroll: 0 } } };
          const panel = withoutRandom(() => buildTradePanel(shown, panelConfig, size));
          assert(panel, `${columns}x${rows} ${lang} ${id}: the panel`);
          const text = panel.lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n');
          panel.lines.forEach((line, index) => {
            const row = typeof line === 'string' ? line : line.text;
            assert(Array.from(row).length <= panel.width, `${columns}x${rows} ${lang} ${id}: row ${index} wider than the panel`);
          });
          const raw = text.match(RAW);
          assert(!raw, `${columns}x${rows} ${lang} ${id}: raw key ${raw && raw[0]}`);
          if (id === 'prices' && rows >= 40 && town.event && town.event.type === 'fair') assert(/fiera|fair/i.test(text), `${columns}x${rows} ${lang}: the fair in its town's prices`);
          if (id === 'towns' && rows >= 40 && town.event && town.event.type === 'fair') assert(/fiera|fair/i.test(text), `${columns}x${rows} ${lang}: the fair on its town's card`);
        }
      }
    }
  }
  assert.equal(JSON.stringify(view), before, 'drawing stage 4 changed the state');
}

// Stage 4's messages in Italian.
function checkStage4Events() {
  const config = loadConfig();
  config.display.language = 'it';
  const messages = [
    "Raid: beasts enter the valley, drawn by the hold's wealth",
    'Brigands settle on the road to Brackenford',
    'The road to Brackenford is safe again',
    'Brackenford raises its toll',
    'War closes the roads to Brackenford',
    'The roads to Brackenford open again',
    'Famine in Brackenford: the council sends 150 provisions (1500 crowns)',
    'Famine in Brackenford: the colony has no grain to spare',
    'Brackenford holds its spring fair',
    'Brackenford holds its autumn fair',
  ];
  for (const message of messages) {
    const text = translateEventText(message, config);
    assert(text !== message && !/crowns|provisions|Brigands|Famine|raises|holds its|War closes|wealth/.test(text), `translated: ${text}`);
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
  const stages = checkStages();
  checkStageViews(stages);
  checkPanelKeys(stages);
  checkStageEvents();
  checkStage4Off();
  const stage4 = checkStage4();
  checkFamine(stage4);
  checkStage4Views(stage4);
  checkStage4Events();
  console.log('trade contracts: ok');
}

main();
