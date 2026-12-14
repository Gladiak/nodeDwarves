'use strict';

// The trade panel ([t], `trade.money`, TRADE.md 7 and 12.1, the Merchants' stage 1), in the start menu's look: a
// tab bar (Markets, Books), a header with the treasury, the year's balance, the merchant and what the colony has
// to sell and lacks; the Markets tab as a ledger table of the towns beyond the map's edge by goods (what each town
// pays a unit, the best buyer of a good the colony can sell in green, ▲ a town short of it, ▼ a town that has
// plenty), the home prices as a row, the selected town in detail, the merchant and the camps' caravans on the way
// and the council's rules; the Books tab with the treasury, the year's income and expense and the balance as tiles,
// income and expense by good, the ledger of the latest deals and plain-language rows. Read-only: no RNG, no
// state writes (the tab, the selected town and the scroll live in `state.ui.tradePanel`).

const { buildFramedBox, applyFramedPanel } = require('../panels/panel_frame');
const { clamp } = require('../../utils');
const { wrapLine } = require('../format');
const { seg, rowLength, fitRow, spreadRow, rowToLine, sectionRule, shareBar, buildCard } = require('../guild/guild_visuals');
const { homePrice, sellFloor, sellable, shortfall, reputationOf } = require('../../simulation/economy/coin_trade');
const { isTownClosed, moneySettings, quote, townEvent, townPrice, townSettings } = require('../../simulation/economy/towns');
const { seasonOf } = require('../../simulation/economy/trade_risks');
const { caravansOn } = require('../../simulation/economy/caravans');
const { houseOn } = require('../../simulation/economy/merchant_house');
const { houseLines, routeLines } = require('./trade_tabs');
const { t } = require('../../i18n');

const TABS = ['markets', 'routes', 'books', 'house'];
// Who made a deal in the ledger, by the treasury's `who`.
const WHO_KEYS = {
  merchant: 'trade.books.who_merchant', camps: 'trade.books.who_camps', caravan: 'trade.books.who_caravan',
  ship: 'trade.books.who_ship', mercenaries: 'trade.books.who_mercenaries', imports: 'trade.books.who_imports',
  relief: 'trade.books.who_relief',
};

// A town's event in the Markets table's days column (the Merchants' stage 4): its word and colour, or null.
const EVENT_CELLS = { fair: ['trade.markets.fair', 'report_good'], famine: ['trade.markets.famine', 'report_watch'],
  embargo: ['trade.markets.war', 'report_watch'], toll: ['trade.markets.toll', 'report_watch'] };
// A town's event in its detail: what it means for our trade.
const EVENT_FACTS = { fair: 'trade.detail.event_fair', famine: 'trade.detail.event_famine', embargo: 'trade.detail.event_embargo',
  toll: 'trade.detail.event_toll' };

// The tabs this game shows: Routes with the caravans on, House with the merchant house on.
function tradeTabs(config) {
  return TABS.filter((id) => (id !== 'routes' || caravansOn(config)) && (id !== 'house' || houseOn(config)));
}
const RARE = ['mithril', 'adamantio', 'mana_crystal', 'embersteel', 'ironshade', 'void_shard'];
// Market columns by importance (dropped from the end on narrow panels); `rare` is the rare minerals' mean.
const COLUMNS = ['provisions', 'stone', 'iron', 'rare', 'wood', 'food', 'beer', 'water'];
const COLUMN_WIDTH = 9;
const WAY_ICONS = { road: '═', pass: '▲', river: '~', sea: '≈' };
const SPARK = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

function formatNumber(config, value) {
  return Math.round(Number(value) || 0).toLocaleString(t(config, 'guild.number_locale'));
}

function signed(config, value) {
  const rounded = Math.round(Number(value) || 0);
  return `${rounded >= 0 ? '+' : '−'}${formatNumber(config, Math.abs(rounded))}`;
}

function goodName(config, good) {
  if (good === 'rare') return t(config, 'trade.goods.rare');
  return t(config, `trade.goods.${good}`);
}

// The panel's geometry: as the guild's (90% of the map's width, 82% of its height, centred).
function panelGeometry(runtime) {
  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  const width = clamp(Math.floor(gridWidth * 0.9), Math.min(72, gridWidth), gridWidth);
  const height = clamp(Math.floor(gridHeight * 0.82), Math.min(20, gridHeight), gridHeight);
  const innerWidth = Math.max(1, width - 6);
  return { gridWidth, gridHeight, width, height, innerWidth, contentWidth: Math.max(1, innerWidth - 1), innerHeight: Math.max(1, height - 2) };
}

function panelStateOf(state) {
  return state && state.ui ? state.ui.tradePanel : null;
}

// The towns in the panel's order (nearest first) and the selected one.
function townList(state) {
  return state.trade ? [...state.trade.towns].sort((a, b) => a.days - b.days || a.name.localeCompare(b.name)) : [];
}

function selectedTown(state) {
  const towns = townList(state);
  const panel = panelStateOf(state) || {};
  return towns.find((town) => town.id === panel.town) || towns[0] || null;
}

// What a town pays a unit of `good` (the rare column: the mean over the rare minerals).
function bidOf(state, config, town, good) {
  if (good === 'rare') {
    const bids = RARE.map((entry) => quote(config, town, entry, 1, 'sell', reputationOf(state, town)));
    return bids.reduce((sum, value) => sum + value, 0) / bids.length;
  }
  return quote(config, town, good, 1, 'sell', reputationOf(state, town));
}

function homeOf(state, config, good) {
  if (good === 'rare') return RARE.reduce((sum, entry) => sum + homePrice(state, config, entry), 0) / RARE.length;
  return homePrice(state, config, good);
}

function canSell(state, config, good) {
  if (good === 'rare') return RARE.some((entry) => sellable(state, config, entry) > 0);
  return sellable(state, config, good) > 0;
}

// ▲ when a town lacks a good (its price well above the base), ▼ when it has plenty.
function scarcityMark(config, town, good) {
  const goods = good === 'rare' ? RARE : [good];
  const base = goods.reduce((sum, entry) => sum + Number((moneySettings(config).base || {})[entry] || 0), 0);
  const price = goods.reduce((sum, entry) => sum + townPrice(config, town, entry), 0);
  if (base <= 0) return ' ';
  if (price >= base * 1.5) return '▲';
  if (price <= base / 1.5) return '▼';
  return ' ';
}

// --- the header ----------------------------------------------------------------------------------------------

function tabLine(config, tabIndex, width) {
  const tabsShown = tradeTabs(config);
  let text = '';
  const spans = [];
  const tabs = [];
  const title = `${t(config, 'trade.title')}   `;
  if (title.length + 12 * tabsShown.length < width) {
    text = title;
    spans.push({ start: 0, end: title.trimEnd().length, colorKey: 'menu_heading' });
  }
  tabsShown.forEach((id, index) => {
    if (index) text += ' ';
    const start = text.length;
    text += ` ${t(config, `trade.tabs.${id}`)} `;
    spans.push({ start, end: text.length, colorKey: index === tabIndex ? 'menu_selected' : 'menu_muted' });
    tabs.push({ start, end: text.length, delta: index - tabIndex });
  });
  return { text, colorKey: null, spans, tabs };
}

function merchantPhrase(state, config) {
  const merchant = state.merchant;
  if (merchant && merchant.phase && merchant.phase !== 'idle') {
    const town = state.trade.towns.find((entry) => entry.id === merchant.townId);
    const log = merchant.coinLog || { coins: 0 };
    return t(config, 'trade.header.merchant_here', { town: town ? town.name : '—', deals: merchant.tradeCount || 0, coins: signed(config, log.coins) });
  }
  const due = merchant && Number.isFinite(merchant.nextSpawnTick) ? Math.max(0, merchant.nextSpawnTick - state.tick) : null;
  return due === null ? t(config, 'trade.header.merchant_none') : t(config, 'trade.header.merchant_due', { ticks: due });
}

function headerLines(state, config, width) {
  const trade = state.trade;
  const year = trade.year;
  const income = Object.values(year.income).reduce((sum, value) => sum + value, 0);
  const expense = Object.values(year.expense).reduce((sum, value) => sum + value, 0);
  const first = [
    seg('¤ ', 'menu_heading'), seg(`${t(config, 'trade.header.treasury')} `, 'menu_muted'),
    seg(`${formatNumber(config, trade.coins)} ${t(config, 'trade.coin', { count: Math.round(trade.coins) })}`, 'menu_value'),
    seg(`   ${t(config, 'trade.header.year')} `, 'menu_muted'), seg(signed(config, income - expense), income >= expense ? 'report_good' : 'report_bad'),
    seg(`   ${merchantPhrase(state, config)}`, 'menu_muted'),
  ];
  const forSale = moneySettings(config).sell
    .map((good) => ({ good, units: sellable(state, config, good) })).filter((entry) => entry.units > 0)
    .sort((a, b) => b.units - a.units).slice(0, 4)
    .map((entry) => `${goodName(config, entry.good)} ${formatNumber(config, entry.units)}`);
  const wanted = moneySettings(config).buy
    .map((good) => ({ good, units: shortfall(state, config, good) })).filter((entry) => entry.units > 0)
    .map((entry) => `${goodName(config, entry.good)} ${formatNumber(config, entry.units)}`);
  const second = [
    seg(`${t(config, 'trade.header.for_sale')} `, 'menu_muted'),
    seg(forSale.length ? forSale.join(' · ') : t(config, 'trade.header.nothing'), forSale.length ? 'menu_value' : 'menu_muted'),
    seg(`   ${t(config, 'trade.header.wanted')} `, 'menu_muted'),
    seg(wanted.length ? wanted.join(' · ') : t(config, 'trade.header.nothing'), wanted.length ? 'report_watch' : 'menu_muted'),
  ];
  return [rowToLine(fitRow(first, width)), rowToLine(fitRow(second, width))];
}

// --- Markets -------------------------------------------------------------------------------------------------

function columnsFor(width) {
  const fixed = 2 + 13 + 11 + 9;
  const room = Math.max(0, Math.floor((width - fixed) / COLUMN_WIDTH));
  return COLUMNS.slice(0, Math.max(2, Math.min(COLUMNS.length, room)));
}

function priceCell(text, mark, key, markKey) {
  return [seg(text.padStart(COLUMN_WIDTH - 2), key), seg(mark, markKey), seg(' ')];
}

function marketTable(state, config, width) {
  const columns = columnsFor(width);
  const towns = townList(state);
  const selected = selectedTown(state);
  const best = {};
  for (const good of columns) {
    if (!canSell(state, config, good)) continue;
    let top = null;
    for (const town of towns) {
      if (isTownClosed(config, state, town)) continue;
      const bid = bidOf(state, config, town, good);
      if (!top || bid > top.bid) top = { id: town.id, bid };
    }
    if (top) best[good] = top.id;
  }
  const head = [seg('  '), seg(t(config, 'trade.markets.town').padEnd(13), 'menu_heading'), seg(t(config, 'trade.markets.way').padEnd(11), 'menu_heading'),
    seg(t(config, 'trade.markets.days').padEnd(9), 'menu_heading'),
    ...columns.map((good) => seg(t(config, `trade.goods_short.${good}`).slice(0, COLUMN_WIDTH - 2).padStart(COLUMN_WIDTH - 2).padEnd(COLUMN_WIDTH), 'menu_heading'))];
  const home = [seg('  '), seg(t(config, 'trade.markets.home').padEnd(13), 'menu_value'), seg(t(config, 'trade.markets.home_note').padEnd(20), 'menu_muted'),
    ...columns.map((good) => priceCell(formatNumber(config, homeOf(state, config, good)), ' ', 'menu_muted', null)).flat()];
  const rows = towns.map((town) => {
    const closed = isTownClosed(config, state, town);
    const isSelected = selected && town.id === selected.id;
    const way = `${WAY_ICONS[town.way] || '·'} ${t(config, `trade.ways.${town.way}`)}`;
    const event = townEvent(config, town);
    const cell = event ? EVENT_CELLS[event.type] : null;
    const days = cell ? t(config, cell[0]) : closed ? t(config, 'trade.markets.closed') : t(config, 'trade.markets.days_value', { days: town.days });
    return [
      seg(isSelected ? '▶ ' : '  ', 'menu_heading'),
      seg(town.name.slice(0, 12).padEnd(13), isSelected ? 'menu_selected' : 'menu_value'),
      seg(way.slice(0, 10).padEnd(11), 'menu_text'),
      seg(days.slice(0, 8).padEnd(9), cell ? cell[1] : closed ? 'report_watch' : 'menu_text'),
      ...columns.map((good) => {
        const mark = scarcityMark(config, town, good);
        const key = closed ? 'menu_muted' : best[good] === town.id ? 'report_good' : 'menu_text';
        return priceCell(formatNumber(config, bidOf(state, config, town, good)), mark, key, mark === '▲' ? 'report_watch' : 'menu_muted');
      }).flat(),
    ];
  });
  return { head, home, rows };
}

function townDetail(state, config, town, width) {
  const kind = t(config, `trade.kinds.${town.kind}`);
  const side = t(config, `trade.sides.${town.side}`);
  const title = t(config, 'trade.detail.title', { town: town.name, kind, side, days: town.days, way: t(config, `trade.ways.${town.way}`) });
  const lines = [rowToLine(sectionRule(title, width))];
  const goods = ['provisions', 'stone', 'iron', 'wood', 'food', 'beer', 'mithril', 'void_shard'];
  const left = [[seg(t(config, 'trade.detail.good').padEnd(16), 'menu_heading'), seg(t(config, 'trade.detail.home').padStart(7), 'menu_heading'),
    seg(t(config, 'trade.detail.pays').padStart(9), 'menu_heading'), seg(t(config, 'trade.detail.asks').padStart(9), 'menu_heading'),
    seg(t(config, 'trade.detail.ours').padStart(11), 'menu_heading')]];
  for (const good of goods) {
    const units = sellable(state, config, good);
    left.push([seg(goodName(config, good).slice(0, 15).padEnd(16), 'menu_text'), seg(formatNumber(config, homePrice(state, config, good)).padStart(7), 'menu_muted'),
      seg(formatNumber(config, quote(config, town, good, 1, 'sell', reputationOf(state, town))).padStart(9), 'menu_value'),
      seg(formatNumber(config, quote(config, town, good, 1, 'buy', reputationOf(state, town))).padStart(9), 'menu_text'),
      seg((units > 0 ? formatNumber(config, units) : '—').padStart(11), units > 0 ? 'report_good' : 'menu_muted')]);
  }
  const purseYear = Number(townSettings(config).purseYear || 0) * town.size;
  const facts = [
    t(config, 'trade.detail.purse', { left: formatNumber(config, town.purse), year: formatNumber(config, purseYear) }),
    t(config, 'trade.detail.traded', { sold: formatNumber(config, town.traded.sold), bought: formatNumber(config, town.traded.bought) }),
  ];
  const way = townSettings(config).ways[town.way] || {};
  if (Array.isArray(way.closed) && way.closed.length) facts.push(t(config, 'trade.detail.closed_in', { seasons: way.closed.map((season) => t(config, `trade.seasons.${season}`)).join(', ') }));
  if (town.factionId) {
    const label = ((config.externalCamps.factions || {})[town.factionId] || {}).label || town.factionId;
    facts.push(t(config, 'trade.detail.faction', { faction: label.replace(/ Encampment$/, ''), reputation: Math.round(reputationOf(state, town) * 100) }));
  }
  const event = townEvent(config, town);
  if (event) {
    const seasons = Math.max(1, event.until - seasonOf(config, state.tick));
    facts.push(t(config, EVENT_FACTS[event.type], { seasons, percent: Math.round(Number(event.extra || 0) * 100) }));
  }
  if (Number(town.goodwill || 0) !== 0) facts.push(t(config, 'trade.detail.goodwill', { goodwill: Math.round(Number(town.goodwill) * 100) }));
  facts.push(t(config, 'trade.detail.merchant_side', { side }));
  const leftWidth = 54;
  const rightWidth = Math.max(0, width - leftWidth - 3);
  const right = rightWidth >= 20 ? facts.flatMap((fact) => wrapLine(fact, rightWidth).map((text) => [seg(text, 'menu_text')])) : [];
  const count = Math.max(left.length, right.length);
  for (let i = 0; i < count; i += 1) {
    const row = [...fitRow(left[i] || [], Math.min(leftWidth, width)), ...(rightWidth >= 20 ? [seg('   '), ...fitRow(right[i] || [], rightWidth)] : [])];
    lines.push(rowToLine(fitRow(row, width)));
  }
  if (rightWidth < 20) facts.forEach((fact) => wrapLine(fact, width).forEach((text) => lines.push(rowToLine(fitRow([seg(text, 'menu_text')], width)))));
  return lines;
}

function onTheWay(state, config, width) {
  const lines = [rowToLine(sectionRule(t(config, 'trade.way_section'), width))];
  lines.push(rowToLine(fitRow([seg('☻ ', 'menu_heading'), seg(merchantPhrase(state, config), 'menu_text')], width)));
  for (const caravan of ((state.trade.caravans && state.trade.caravans.active) || []).slice(0, 3)) {
    const town = state.trade.towns.find((entry) => entry.id === caravan.townId);
    const text = caravan.kind === 'ship'
      ? t(config, 'trade.routes.ship_to', { ship: caravan.shipName || '—', town: town ? town.name : '—', crew: caravan.memberIds.length })
      : t(config, 'trade.routes.caravan_to', { town: town ? town.name : '—', carriers: caravan.memberIds.length, animals: Number(caravan.animals) || 0 });
    lines.push(rowToLine(fitRow([seg(caravan.kind === 'ship' ? 'Ü ' : '♞ ', 'trading_post'), seg(text, 'menu_text')], width)));
  }
  const caravans = ((state.externalCamps && state.externalCamps.caravans) || []).filter((caravan) => caravan.phase === 'to_village');
  for (const caravan of caravans.slice(0, 3)) {
    lines.push(rowToLine(fitRow([seg('♞ ', 'menu_heading'), seg(t(config, 'trade.caravan', {
      camp: String(caravan.campLabel || '').replace(/ Encampment$/, ''), good: goodName(config, caravan.receiveResource), units: formatNumber(config, caravan.receiveAmount),
    }), 'menu_text')], width)));
  }
  return lines;
}

function rulesSection(state, config, width) {
  const lines = [rowToLine(sectionRule(t(config, 'trade.rules_section'), width))];
  const keeps = moneySettings(config).sell.filter((good) => !RARE.includes(good))
    .map((good) => `${goodName(config, good)} ${formatNumber(config, sellFloor(state, config, good))}`);
  keeps.push(t(config, 'trade.rules.rare_keep', { units: formatNumber(config, sellFloor(state, config, 'mithril')) }));
  const money = moneySettings(config);
  const rules = [
    t(config, 'trade.rules.sells', { keeps: keeps.join(', ') }),
    t(config, 'trade.rules.food', { months: Number((money.keep || {}).foodMonths) || 0 }),
    t(config, 'trade.rules.buys', { goods: money.buy.map((good) => goodName(config, good)).join(', '), ratio: Number(money.buyMaxRatio) || 0,
      share: Math.round(100 * (Number(money.spendShare) || 0)) }),
  ];
  for (const text of rules) {
    wrapLine(text, width).forEach((part) => lines.push(rowToLine(fitRow([seg(part, 'menu_text')], width))));
  }
  return lines;
}

// The Markets tab in `room` rows: the table always, then the selected town, the trade on the way and the council's
// rules while they fit; the explanation only when everything else does.
function marketLines(state, config, width, room) {
  const { head, home, rows } = marketTable(state, config, width);
  const blank = { text: '', colorKey: null };
  const explain = wrapLine(t(config, 'trade.markets.explain'), width).map((text) => rowToLine(fitRow([seg(text, 'menu_muted')], width)));
  const table = [rowToLine(fitRow(head, width)), rowToLine(fitRow(home, width)), ...rows.map((row) => rowToLine(fitRow(row, width)))];
  const town = selectedTown(state);
  const extras = [town ? townDetail(state, config, town, width) : [], onTheWay(state, config, width), rulesSection(state, config, width)];
  const lines = [rowToLine(sectionRule(t(config, 'trade.markets.section'), width))];
  const fixed = 1 + table.length + extras.reduce((sum, block) => sum + block.length + 1, 0);
  if (fixed + explain.length <= room) lines.push(...explain);
  const tableStart = lines.length + 2;
  lines.push(...table);
  for (const block of extras) {
    if (!block.length) continue;
    if (lines.length + 1 + block.length > room && block !== extras[0]) break;
    lines.push(blank, ...block);
  }
  return { lines, tableStart, townCount: rows.length };
}

// --- Books ---------------------------------------------------------------------------------------------------

function sparkText(values, width) {
  if (!values.length) return '';
  const shown = values.slice(-width);
  const low = Math.min(...shown);
  const high = Math.max(...shown);
  return shown.map((value) => SPARK[high > low ? Math.round((value - low) / (high - low) * (SPARK.length - 1)) : 3]).join('');
}

function bookTiles(state, config, width) {
  const trade = state.trade;
  const sum = (map) => Object.values(map || {}).reduce((total, value) => total + value, 0);
  const income = sum(trade.year.income);
  const expense = sum(trade.year.expense);
  const last = trade.lastYear ? sum(trade.lastYear.income) - sum(trade.lastYear.expense) : null;
  const dwarves = Math.max(1, (state.dwarves || []).length);
  const columns = width >= 96 ? 4 : 2;
  const gap = 2;
  const tileWidth = Math.floor((width - gap * (columns - 1)) / columns);
  const coin = t(config, 'trade.coin_symbol');
  const tiles = [
    buildCard({ width: tileWidth, icon: '¤', title: t(config, 'trade.books.treasury'), rows: [
      [seg(`${formatNumber(config, trade.coins)} ${coin}`, 'menu_value')],
      [seg(sparkText(trade.history.map((entry) => entry.coins), tileWidth - 4), 'menu_bar_wood')]], tone: 'menu_heading' }),
    buildCard({ width: tileWidth, icon: '▲', title: t(config, 'trade.books.income'), rows: [
      [seg(`${formatNumber(config, income)} ${coin}`, 'report_good')],
      [seg(t(config, 'trade.books.per_dwarf', { coins: (income / dwarves).toFixed(1) }), 'menu_muted')]], tone: 'report_good' }),
    buildCard({ width: tileWidth, icon: '▼', title: t(config, 'trade.books.expense'), rows: [
      [seg(`${formatNumber(config, expense)} ${coin}`, 'report_bad')],
      [seg(Object.entries(trade.year.bought).map(([good]) => goodName(config, good)).join(', ') || t(config, 'trade.header.nothing'), 'menu_muted')]], tone: 'report_bad' }),
    buildCard({ width: tileWidth, icon: '±', title: t(config, 'trade.books.balance'), rows: [
      [seg(`${signed(config, income - expense)} ${coin}`, income >= expense ? 'report_good' : 'report_bad')],
      [seg(last === null ? t(config, 'trade.books.first_year') : t(config, 'trade.books.last_year', { coins: signed(config, last) }), 'menu_muted')]], tone: 'menu_heading' }),
  ];
  const lines = [];
  for (let start = 0; start < tiles.length; start += columns) {
    const group = tiles.slice(start, start + columns);
    for (let row = 0; row < group[0].length; row += 1) {
      const parts = [];
      group.forEach((tile, index) => {
        if (index) parts.push(seg(' '.repeat(gap)));
        parts.push(...tile[row]);
      });
      lines.push(rowToLine(fitRow(parts, width)));
    }
  }
  return lines;
}

function byGoodLines(config, title, map, width, key) {
  const entries = Object.entries(map || {}).sort((a, b) => b[1].coins - a[1].coins).slice(0, 5);
  const top = Math.max(1, ...entries.map(([, entry]) => entry.coins));
  const lines = [sectionRule(title, width)];
  if (!entries.length) lines.push(fitRow([seg(t(config, 'trade.header.nothing'), 'menu_muted')], width));
  const bar = Math.max(4, width - 30);
  for (const [good, entry] of entries) {
    lines.push(fitRow([seg(goodName(config, good).slice(0, 13).padEnd(14), 'menu_text'), ...shareBar(entry.coins / top, bar, key),
      seg(` ${formatNumber(config, entry.coins)} ¤`.padStart(12), 'menu_value')], width));
  }
  return lines;
}

function seasonLabel(config, tick) {
  const seasons = config.seasons || {};
  const duration = Math.max(1, Number(seasons.durationTicks || 200));
  const order = seasons.order || ['spring', 'summer', 'autumn', 'winter'];
  const index = Math.floor(Math.max(0, tick - 1) / duration);
  return t(config, 'trade.books.when', { season: t(config, `trade.seasons_short.${order[index % order.length]}`), year: Math.floor(index / order.length) + 1 });
}

function ledgerLines(state, config, width) {
  const lines = [rowToLine(sectionRule(t(config, 'trade.books.ledger'), width))];
  const entries = [...state.trade.ledger].reverse();
  if (!entries.length) lines.push(rowToLine(fitRow([seg(t(config, 'trade.books.ledger_empty'), 'menu_muted')], width)));
  const list = (goods) => Object.entries(goods || {}).map(([good, units]) => `${goodName(config, good)} ${formatNumber(config, units)}`).join(', ');
  for (const entry of entries) {
    const who = t(config, WHO_KEYS[entry.who] || WHO_KEYS.camps, { town: entry.town });
    const parts = [];
    if (list(entry.sold)) parts.push(t(config, 'trade.books.sold', { goods: list(entry.sold) }));
    if (list(entry.bought)) parts.push(t(config, 'trade.books.bought', { goods: list(entry.bought) }));
    const left = [seg(seasonLabel(config, entry.tick).padEnd(10), 'menu_muted'), seg(`${who}: `, 'menu_value'), seg(parts.join('; '), 'menu_text')];
    lines.push(rowToLine(spreadRow(left, [seg(`${signed(config, entry.coins)} ¤`, entry.coins >= 0 ? 'report_good' : 'report_bad')], width)));
  }
  return lines;
}

function howItGoes(state, config, width) {
  const trade = state.trade;
  const sum = (map) => Object.values(map || {}).reduce((total, value) => total + value, 0);
  const year = trade.year;
  const balance = sum(year.income) - sum(year.expense);
  const top = Object.entries(year.sold).sort((a, b) => b[1].coins - a[1].coins).slice(0, 2).map(([good]) => goodName(config, good));
  const food = year.bought.food ? year.bought.food.amount : 0;
  const rows = [
    balance >= 0
      ? ['▲', 'report_good', t(config, 'trade.books.pays', { coins: signed(config, balance), goods: top.join(', ') || t(config, 'trade.header.nothing') })]
      : ['▼', 'report_watch', t(config, 'trade.books.costs', { coins: signed(config, balance) })],
    ['·', 'menu_muted', food > 0 ? t(config, 'trade.books.food_bought', { units: formatNumber(config, food) }) : t(config, 'trade.books.food_none')],
  ];
  const lines = [rowToLine(sectionRule(t(config, 'trade.books.how', {}), width))];
  for (const [mark, key, text] of rows) {
    wrapLine(text, width - 2).forEach((part, index) => lines.push(rowToLine(fitRow([seg(index ? '  ' : `${mark} `, key), seg(part, 'menu_text')], width))));
  }
  return lines;
}

function bookLines(state, config, width) {
  const lines = [...bookTiles(state, config, width), { text: '', colorKey: null }];
  const half = Math.floor((width - 3) / 2);
  const income = byGoodLines(config, t(config, 'trade.books.income_by_good'), state.trade.year.sold, width >= 90 ? half : width, 'menu_bar_food');
  const expense = byGoodLines(config, t(config, 'trade.books.expense_by_good'), state.trade.year.bought, width >= 90 ? half : width, 'menu_bar_stone');
  if (width >= 90) {
    for (let i = 0; i < Math.max(income.length, expense.length); i += 1) {
      lines.push(rowToLine(fitRow([...(income[i] || fitRow([], half)), seg('   '), ...(expense[i] || [])], width)));
    }
  } else {
    [...income, ...expense].forEach((row) => lines.push(rowToLine(row)));
  }
  lines.push({ text: '', colorKey: null });
  lines.push(...ledgerLines(state, config, width));
  lines.push({ text: '', colorKey: null });
  lines.push(...howItGoes(state, config, width));
  return lines;
}

// --- the panel -----------------------------------------------------------------------------------------------

function closedLines(config, width) {
  return wrapLine(t(config, 'trade.off'), width).map((text) => rowToLine(fitRow([seg(text, 'menu_muted')], width)));
}

// The content lines, the tab line's tabs and the table's place (for the pointer).
function buildTradePanelLines(state, config, width, height) {
  const panel = panelStateOf(state) || {};
  const tabsShown = tradeTabs(config);
  const tabIndex = clamp(Math.floor(Number(panel.tab) || 0), 0, tabsShown.length - 1);
  const tabId = tabsShown[tabIndex];
  const tabs = tabLine(config, tabIndex, width);
  if (!state.trade) return { lines: [tabs, separator(), ...closedLines(config, width)], tabs, table: null };
  const top = [tabs, ...headerLines(state, config, width), separator()];
  const room = Math.max(1, height - top.length);
  let body;
  let table = null;
  if (tabId === 'markets') {
    const markets = marketLines(state, config, width, room);
    body = markets.lines;
    table = { start: top.length + markets.tableStart, count: markets.townCount };
  } else if (tabId === 'routes') {
    body = routeLines(state, config, width);
  } else if (tabId === 'house') {
    body = houseLines(state, config, width);
  } else {
    body = bookLines(state, config, width);
  }
  const maxScroll = tabId === 'markets' ? 0 : Math.max(0, body.length - room);
  const scroll = clamp(Math.floor(Number(panel.scroll) || 0), 0, maxScroll);
  return { lines: [...top, ...body.slice(scroll, scroll + room)], tabs, table, maxScroll };
}

function separator() {
  return { text: '', colorKey: null, separator: true };
}

// The places a pointer can press: the tabs (the arrow keys that reach them) and the town rows (up or down to them).
function tradeHits(state, built) {
  const hits = (built.tabs.tabs || []).filter((tab) => tab.delta !== 0).map((tab) => ({ line: 0, start: tab.start, end: tab.end,
    input: (tab.delta > 0 ? '\x1b[C' : '\x1b[D').repeat(Math.abs(tab.delta)) }));
  if (built.table) {
    const towns = townList(state);
    const current = Math.max(0, towns.findIndex((town) => town.id === (selectedTown(state) || {}).id));
    towns.forEach((town, index) => {
      if (index === current) return;
      const delta = index - current;
      hits.push({ line: built.table.start + index, start: 0, end: 40, input: (delta > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(delta)) });
    });
  }
  return hits;
}

function buildTradePanel(state, config, runtime) {
  const panel = panelStateOf(state);
  if (!panel || !panel.open) return null;
  const geometry = panelGeometry(runtime);
  if (geometry.gridWidth <= 0 || geometry.gridHeight <= 0) return null;
  const built = buildTradePanelLines(state, config, geometry.contentWidth, geometry.innerHeight);
  const lines = built.lines.slice(0, geometry.innerHeight);
  while (lines.length < geometry.innerHeight) lines.push({ text: '', colorKey: null });
  return {
    lines: buildFramedBox(lines.map((entry) => clipLine(entry, geometry.contentWidth)), geometry.innerWidth, geometry.contentWidth),
    hits: tradeHits(state, built),
    x: Math.max(0, Math.floor((geometry.gridWidth - geometry.width) / 2)),
    y: Math.max(0, Math.floor((geometry.gridHeight - geometry.height) / 2)),
    width: geometry.width,
    height: geometry.height,
  };
}

function clipLine(entry, width) {
  const text = String(entry.text || '');
  if (text.length <= width) return entry;
  const spans = (entry.spans || []).filter((span) => span.start < width).map((span) => ({ ...span, end: Math.min(width, span.end) }));
  return { ...entry, text: text.slice(0, width), spans };
}

// The Books tab's scroll limit at this size (0 on the Markets tab).
function tradePanelMaxScroll(state, config, runtime) {
  const geometry = panelGeometry(runtime);
  return buildTradePanelLines(state, config, geometry.contentWidth, geometry.innerHeight).maxScroll || 0;
}

function applyTradePanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { TABS, applyTradePanel, tradeTabs, buildTradePanel, buildTradePanelLines, townList, tradePanelMaxScroll, rowLength };
