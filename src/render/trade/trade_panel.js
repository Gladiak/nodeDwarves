'use strict';

// The trade panel ([t], `trade.money`), a report of what the council does with the colony's trade (E287, the look E
// the user chose on 2026-12-15: the council trades by itself, so the panel tells what it does and why, in words, and
// gives no advice). Three tabs and the merchant house's: Today (the treasury and why it moves, what the council sells
// and to which town, what it buys and from which, the trade on the way and the towns' news, each with a status dot),
// Towns (each town in a few words, the one the council trades with most first: its way, what the council sells it and
// buys from it lately, the crowns traded so far and one thing worth knowing; Enter opens the selected town's prices),
// Books (the year's crowns in and out, the books since the founding by kind, the latest deals and a few words on how
// trade goes) and House (`trade_tabs.js`). Read-only: no RNG, no state writes (the tab, the selected town, the price
// view and the scroll live in `state.ui.tradePanel`).

const { buildFramedBox, applyFramedPanel } = require('../panels/panel_frame');
const { clamp } = require('../../utils');
const { wrapLine } = require('../format');
const { seg, rowLength, fitRow, spreadRow, rowToLine, sectionRule } = require('../guild/guild_visuals');
const { homePrice, sellable, reputationOf } = require('../../simulation/economy/coin_trade');
const { quote, townEvent, townSettings } = require('../../simulation/economy/towns');
const { seasonOf } = require('../../simulation/economy/trade_risks');
const { caravansOn, caravanSettings, holdReason } = require('../../simulation/economy/caravans');
const { houseOn } = require('../../simulation/economy/merchant_house');
const { houseLines, tripBar, waitingText } = require('./trade_tabs');
const { bookFacts, buyFacts, newsFacts, panelSettings, sellFacts, townsByTrade, treasuryFacts, worstStatus } = require('./trade_story');
const { t } = require('../../i18n');

const TABS = ['today', 'towns', 'books', 'house'];
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
// Who made a deal in the ledger, by the treasury's `who`.
const WHO_KEYS = {
  merchant: 'trade.books.who_merchant', camps: 'trade.books.who_camps', caravan: 'trade.books.who_caravan',
  ship: 'trade.books.who_ship', mercenaries: 'trade.books.who_mercenaries', imports: 'trade.books.who_imports',
  relief: 'trade.books.who_relief',
};
// A status's dot colour.
const DOT_KEYS = { good: 'report_good', watch: 'report_watch', bad: 'report_bad', quiet: 'menu_muted' };
// A town's event in its price view: what it means for our trade.
const EVENT_FACTS = { fair: 'trade.detail.event_fair', famine: 'trade.detail.event_famine', embargo: 'trade.detail.event_embargo',
  toll: 'trade.detail.event_toll' };
// The news's icons and their colours.
const NEWS_ICONS = { famine: ['!', 'report_bad'], embargo: ['✗', 'report_bad'], toll: ['▲', 'report_watch'], fair: ['♦', 'report_good'],
  closed: ['▲', 'report_watch'], brigands: ['!', 'report_bad'], trust: ['♥', 'menu_bar_food'] };

const blank = () => ({ text: '', colorKey: null });

// The tabs this game shows: House with the merchant house on.
function tradeTabs(config) {
  return TABS.filter((id) => id !== 'house' || houseOn(config));
}

function formatNumber(config, value) {
  return Math.round(Number(value) || 0).toLocaleString(t(config, 'guild.number_locale'));
}

function signed(config, value) {
  const rounded = Math.round(Number(value) || 0);
  return `${rounded >= 0 ? '+' : '−'}${formatNumber(config, Math.abs(rounded))}`;
}

function goodName(config, good) {
  return t(config, `trade.goods.${good}`);
}

function goodNames(config, goods) {
  return goods.map((good) => goodName(config, good)).join(', ');
}

function crowns(config, value) {
  return t(config, 'trade.crowns', { count: Math.round(num(value)), value: formatNumber(config, value) });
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

// The towns in the Towns tab's order (the one the council trades with most first).
function townList(state, config) {
  return state.trade ? townsByTrade(state, config).map((entry) => entry.town) : [];
}

function selectedTown(state, config) {
  const towns = townList(state, config);
  const panel = panelStateOf(state) || {};
  return towns.find((town) => town.id === panel.town) || towns[0] || null;
}

// --- drawing pieces ------------------------------------------------------------------------------------------

// A text wrapped to `width` as rows, the first after `lead` and the others indented as far.
function wrapRows(text, width, key = 'menu_text', lead = null) {
  const indent = lead ? rowLength(lead) : 0;
  return wrapLine(text, Math.max(1, width - indent)).map((part, index) => [
    ...(lead ? (index ? [seg(' '.repeat(indent))] : lead) : []), seg(part, key),
  ]);
}

// A framed block: a rounded border, a status dot and a title on its top edge, rows inside; double and gold when
// selected.
function block(title, status, rows, width, selected = false) {
  const inner = Math.max(1, width - 4);
  const edge = selected ? 'menu_heading' : 'menu_divider';
  const [tl, tr, bl, br, h, v] = selected ? ['╔', '╗', '╚', '╝', '═', '║'] : ['╭', '╮', '╰', '╯', '─', '│'];
  const head = [seg(`${tl}${h} `, edge), seg('● ', DOT_KEYS[status] || 'menu_muted'), seg(title, 'menu_heading'), seg(' ', edge)];
  const top = fitRow([...head, seg(h.repeat(Math.max(0, width - 1 - rowLength(head))), edge), seg(tr, edge)], width);
  const body = rows.map((row) => [seg(`${v} `, edge), ...fitRow(row, inner), seg(` ${v}`, edge)]);
  const bottom = [seg(`${bl}${h.repeat(Math.max(0, width - 2))}${br}`, edge)];
  return [top, ...body, bottom];
}

// Two columns of rows side by side.
function besideRows(left, right, leftWidth, rightWidth, gap = 2) {
  const rows = [];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    rows.push([...fitRow(left[i] || [], leftWidth), seg(' '.repeat(gap)), ...fitRow(right[i] || [], rightWidth)]);
  }
  return rows;
}

// An arrow of `length` cells from a good to a town (out: the council sells) or back (in: it buys).
function arrow(length, out, key) {
  const shaft = '━'.repeat(Math.max(1, length - 1));
  return seg(out ? `${shaft}►` : `◄${shaft}`, key);
}

// --- the tab line --------------------------------------------------------------------------------------------

function tabLine(config, tabIndex, width) {
  const tabsShown = tradeTabs(config);
  let text = '';
  const spans = [];
  const tabs = [];
  const title = `${t(config, 'trade.title')}   `;
  const tabWords = tabsShown.map((id) => t(config, `trade.tabs.${id}`));
  if (title.length + tabWords.reduce((sum, word) => sum + word.length + 5, 0) < width) {
    text = title;
    spans.push({ start: 0, end: title.trimEnd().length, colorKey: 'menu_heading' });
  }
  tabsShown.forEach((id, index) => {
    if (index) text += ' ';
    const start = text.length;
    text += `  ${tabWords[index]}  `;
    spans.push({ start, end: text.length, colorKey: index === tabIndex ? 'menu_selected' : 'menu_muted' });
    tabs.push({ start, end: text.length, delta: index - tabIndex });
  });
  // The status dots' legend on the right, when it fits.
  const legend = [['good', 'trade.status.good'], ['watch', 'trade.status.watch'], ['bad', 'trade.status.bad']]
    .map(([status, key]) => [status, ` ${t(config, key)}`]);
  const legendLength = legend.reduce((sum, [, word]) => sum + 1 + word.length + 3, 0) - 3;
  if (text.length + 4 + legendLength <= width) {
    let at = width - legendLength;
    text = text.padEnd(at);
    legend.forEach(([status, word], index) => {
      spans.push({ start: at, end: at + 1, colorKey: DOT_KEYS[status] });
      spans.push({ start: at + 1, end: at + 1 + word.length, colorKey: 'menu_muted' });
      text += `●${word}${index < legend.length - 1 ? '   ' : ''}`;
      at = text.length;
    });
  }
  return { text, colorKey: null, spans, tabs };
}

// --- Today ---------------------------------------------------------------------------------------------------

function treasuryBlock(state, config, width) {
  const facts = treasuryFacts(state, config);
  const inner = width - 4;
  const trendKey = facts.trend === 'falling' ? 'report_bad' : facts.trend === 'rising' ? 'report_good' : 'menu_muted';
  const rows = [[seg(crowns(config, facts.coins), 'menu_value'), seg('  ·  ', 'menu_divider'), seg(t(config, `trade.today.trend.${facts.trend}`), trendKey)]];
  const history = state.trade.history || [];
  if (history.length >= 2) {
    const thenLabel = facts.yearsAgo > 0 ? t(config, 'trade.today.years_ago', { count: facts.yearsAgo })
      : t(config, 'trade.today.seasons_ago', { count: history.length - 1 });
    const nowLabel = t(config, 'trade.today.now');
    const labelWidth = Math.max(thenLabel.length, nowLabel.length) + 2;
    const barWidth = Math.max(4, inner - labelWidth - 10);
    const top = Math.max(1, facts.then, facts.coins);
    const bar = (label, value, key) => [seg(label.padEnd(labelWidth), 'menu_muted'),
      seg('█'.repeat(Math.max(1, Math.round(value / top * barWidth))), key), seg(`  ${formatNumber(config, value)}`, 'menu_muted')];
    rows.push([], bar(thenLabel, facts.then, 'menu_bar_food'), bar(nowLabel, facts.coins, facts.status === 'bad' ? 'report_bad' : facts.status === 'watch' ? 'report_watch' : 'menu_bar_food'));
  }
  rows.push([]);
  const why = seg(`${t(config, 'trade.today.why')} `, 'menu_heading');
  if (!facts.earned && !facts.spent) rows.push(...wrapRows(t(config, 'trade.today.no_deal'), inner, 'menu_muted'));
  else if (facts.falling && facts.topExpense) {
    // A treasury above its old level that spends more than it earns this year says so, and not that it shrinks.
    rows.push(...wrapRows(t(config, facts.trend === 'falling' ? 'trade.today.why_falling' : 'trade.today.why_dipping', { where: t(config, `trade.kinds_spent.${facts.topExpense}`) }), inner, 'menu_text', [why]));
  } else if (facts.topIncome) {
    rows.push(...wrapRows(t(config, 'trade.today.why_rising', { from: t(config, `trade.kinds_earned.${facts.topIncome}`) }), inner, 'menu_text', [why]));
  }
  rows.push(...wrapRows(t(config, 'trade.today.spend_rule', { share: facts.spendShare }), inner, 'menu_muted'));
  return block(t(config, 'trade.today.treasury'), facts.status, rows, width);
}

// How a town's price compares with what a unit is worth at home, in words.
function ratioWords(config, ratio) {
  if (ratio >= 1.75) return t(config, 'trade.today.ratio_more', { count: Math.round(ratio) });
  if (ratio >= 0.85) return t(config, 'trade.today.ratio_same');
  return t(config, 'trade.today.ratio_less');
}

function goodArrow(config, good, town, out, inner) {
  const name = goodName(config, good);
  const place = town ? town.name : t(config, 'trade.today.no_town');
  const length = clamp(inner - name.length - place.length - 6, 4, 24);
  return [seg(name, 'menu_value'), seg('  '), arrow(length, out, out ? 'menu_bar_food' : 'report_watch'), seg('  '), seg(place, town ? 'menu_value' : 'menu_muted')];
}

function sellBlock(state, config, width) {
  const facts = sellFacts(state, config);
  const inner = width - 4;
  const shown = Math.max(1, num(panelSettings(config).sells_shown, 2));
  const rows = [];
  const why = seg(`${t(config, 'trade.today.why')} `, 'menu_heading');
  facts.goods.slice(0, shown).forEach((entry, index) => {
    if (index) rows.push([]);
    rows.push(goodArrow(config, entry.good, entry.town, true, inner));
    const reason = entry.town
      ? t(config, 'trade.today.sell_why', { units: formatNumber(config, entry.units), town: entry.town.name, ratio: ratioWords(config, entry.ratio) })
      : t(config, 'trade.today.sell_closed', { units: formatNumber(config, entry.units) });
    rows.push(...wrapRows(reason, inner, 'menu_text', [why]));
  });
  if (!facts.goods.length) rows.push(...wrapRows(t(config, 'trade.today.sell_none'), inner, 'menu_muted'));
  if (facts.kept.length) {
    rows.push([]);
    rows.push(...wrapRows(t(config, 'trade.today.kept', { goods: goodNames(config, facts.kept.slice(0, 6)) }), inner, 'menu_muted'));
  }
  return block(t(config, 'trade.today.sells'), facts.goods.length ? 'good' : 'quiet', rows, width);
}

function buyBlock(state, config, width) {
  const goods = buyFacts(state, config);
  const inner = width - 4;
  const shown = Math.max(1, num(panelSettings(config).buys_shown, 2));
  const rows = [];
  const why = seg(`${t(config, 'trade.today.why')} `, 'menu_heading');
  goods.slice(0, shown).forEach((entry, index) => {
    if (index) rows.push([]);
    rows.push(goodArrow(config, entry.good, entry.town, false, inner));
    let reason = entry.months > 0
      ? t(config, 'trade.today.buy_food', { months: entry.months, units: formatNumber(config, entry.units) })
      : t(config, 'trade.today.buy_target', { units: formatNumber(config, entry.units) });
    if (entry.town && entry.cheap) reason += ` ${t(config, 'trade.today.buy_cheap', { town: entry.town.name })}`;
    rows.push(...wrapRows(reason, inner, 'menu_text', [why]));
  });
  if (!goods.length) rows.push(...wrapRows(t(config, 'trade.today.buy_none'), inner, 'menu_muted'));
  if (state.trade && config.trade.spending && config.trade.spending.enabled) {
    rows.push([]);
    rows.push(...wrapRows(t(config, 'trade.today.buy_upgrades'), inner, 'menu_muted'));
  }
  return block(t(config, 'trade.today.buys'), goods.length ? 'watch' : 'good', rows, width);
}

// The merchant: here (his town, deals and crowns) or due.
function merchantRows(state, config, inner) {
  const merchant = state.merchant;
  if (merchant && merchant.phase && merchant.phase !== 'idle') {
    const town = state.trade.towns.find((entry) => entry.id === merchant.townId);
    const log = merchant.coinLog || { coins: 0 };
    return [
      ...wrapRows(t(config, 'trade.today.merchant_here', { town: town ? town.name : '—' }), inner, 'menu_value', [seg('☻ ', 'menu_heading')]),
      ...wrapRows(t(config, 'trade.today.merchant_deals', { deals: merchant.tradeCount || 0, coins: signed(config, log.coins) }), inner, 'menu_muted', [seg('  ')]),
    ];
  }
  const due = merchant && Number.isFinite(merchant.nextSpawnTick) ? Math.max(0, merchant.nextSpawnTick - state.tick) : null;
  if (due === null) return [];
  return wrapRows(t(config, 'trade.today.merchant_due', { ticks: due }), inner, 'menu_muted', [seg('☻ ', 'menu_muted')]);
}

function wayBlock(state, config, width) {
  const inner = width - 4;
  const groups = [merchantRows(state, config, inner)];
  const caravans = caravansOn(config) && state.trade.caravans ? state.trade.caravans : null;
  const marketTicks = num(caravans ? caravanSettings(config).marketTicks : 0, 8);
  for (const caravan of (caravans ? caravans.active : [])) {
    const town = state.trade.towns.find((entry) => entry.id === caravan.townId);
    const name = town ? town.name : '—';
    const title = caravan.kind === 'ship' ? t(config, 'trade.today.ship_to', { ship: caravan.shipName || '—', town: name })
      : t(config, 'trade.today.caravan_to', { town: name });
    const phase = t(config, `trade.routes.phase.${caravan.recalled ? 'recalled' : caravan.phase}`, { ticks: Math.max(0, num(caravan.phaseTicks)) });
    groups.push([
      ...wrapRows(title, inner, 'menu_value', [seg(caravan.kind === 'ship' ? 'Ü ' : '♞ ', 'trading_post')]),
      [seg('  '), ...tripBar(caravan, Math.max(6, Math.min(40, inner - 2)), marketTicks)],
      ...wrapRows(phase, inner, caravan.recalled ? 'report_bad' : 'menu_muted', [seg('  ')]),
    ]);
  }
  const camps = ((state.externalCamps && state.externalCamps.caravans) || []).filter((caravan) => caravan.phase === 'to_village');
  for (const caravan of camps.slice(0, 2)) {
    groups.push([
      ...wrapRows(t(config, 'trade.today.camp_coming', { camp: String(caravan.campLabel || '').replace(/ Encampment$/, '') }), inner, 'menu_value', [seg('♞ ', 'menu_heading')]),
      ...wrapRows(t(config, 'trade.today.camp_brings', { units: formatNumber(config, caravan.receiveAmount), good: goodName(config, caravan.receiveResource) }), inner, 'menu_muted', [seg('  ')]),
    ]);
  }
  let status = 'good';
  if (caravans && !caravans.active.length) {
    const held = Boolean(holdReason(state, config, caravanSettings(config)));
    if (held) status = 'watch';
    groups.push([
      ...wrapRows(t(config, 'trade.today.caravans_home'), inner, held ? 'report_bad' : 'menu_value', [seg('✗ ', held ? 'report_bad' : 'menu_muted')]),
      ...wrapRows(waitingText(state, config), inner, 'menu_muted', [seg('  ')]),
    ]);
  }
  const rows = [];
  groups.filter((group) => group.length).forEach((group, index) => {
    if (index) rows.push([]);
    rows.push(...group);
  });
  if (!rows.length) rows.push(...wrapRows(t(config, 'trade.today.nobody'), inner, 'menu_muted'));
  return block(t(config, 'trade.today.on_the_way'), status, rows, width);
}

// One item of the towns' news: its headline and what it means.
function newsWords(config, item) {
  const params = { town: item.town.name, percent: item.percent || 0, faction: item.faction || '' };
  return [t(config, `trade.news.${item.kind}.head`, params), t(config, `trade.news.${item.kind}.means`, params)];
}

function newsBlock(state, config, width) {
  const inner = width - 4;
  const news = newsFacts(state, config);
  const shown = news.slice(0, Math.max(1, num(panelSettings(config).news_shown, 4)));
  const rows = [];
  shown.forEach((item, index) => {
    if (index) rows.push([]);
    const [icon, key] = NEWS_ICONS[item.kind] || ['·', 'menu_muted'];
    const [head, means] = newsWords(config, item);
    rows.push(...wrapRows(head, inner, 'menu_value', [seg(`${icon} `, key)]));
    rows.push(...wrapRows(means, inner, 'menu_muted', [seg('  ')]));
  });
  if (!shown.length) rows.push(...wrapRows(t(config, 'trade.news.none'), inner, 'menu_muted'));
  return block(t(config, 'trade.news.title'), worstStatus(shown), rows, width);
}

function todayLines(state, config, width) {
  const two = width >= num(panelSettings(config).two_columns_min_width, 110);
  const leftWidth = two ? Math.floor(width * 0.58) : width;
  const rightWidth = two ? width - leftWidth - 2 : width;
  const left = [...treasuryBlock(state, config, leftWidth), [], ...sellBlock(state, config, leftWidth), [], ...buyBlock(state, config, leftWidth)];
  const right = [...wayBlock(state, config, rightWidth), [], ...newsBlock(state, config, rightWidth)];
  const rows = two ? besideRows(left, right, leftWidth, rightWidth) : [...left, [], ...right];
  return rows.map((row) => rowToLine(fitRow(row, width)));
}

// --- Towns ---------------------------------------------------------------------------------------------------

function wayWords(config, town) {
  return t(config, 'trade.towns.way', { days: town.days, side: t(config, `trade.sides.${town.side}`), way: t(config, `trade.towns.by.${town.way}`) });
}

function noteWords(config, note) {
  if (!note) return '';
  const seasons = Array.isArray(note.seasons) ? note.seasons.map((season) => t(config, `trade.seasons.${season}`)).join(', ') : '';
  const params = { town: note.town.name, way: t(config, `trade.towns.way_name.${note.town.way}`), seasons, percent: note.percent || 0, faction: note.faction || '' };
  return t(config, `trade.towns.note.${note.kind}`, params);
}

// One town's card: its name and way, the crowns traded so far, what the council sells it and buys from it lately and
// one thing worth knowing.
function townCard(config, facts, width, selected) {
  const inner = width - 4;
  const town = facts.town;
  const name = [seg(town.name.toUpperCase(), selected ? 'menu_selected' : 'menu_value'), seg('   '), seg(wayWords(config, town), 'menu_muted')];
  const sofar = [seg(`${t(config, 'trade.towns.so_far')}  `, 'menu_muted'), seg('▲ ', 'menu_bar_food'), seg(formatNumber(config, facts.sold), 'menu_value'),
    seg('   ▼ ', 'report_watch'), seg(formatNumber(config, facts.bought), 'menu_value'), seg(` ${t(config, 'trade.towns.crowns')}`, 'menu_muted')];
  const label = (key) => t(config, key);
  const labelWidth = Math.max(label('trade.towns.sells').length, label('trade.towns.buys').length) + 3;
  const goods = (list) => (list.length ? goodNames(config, list) : t(config, 'trade.towns.nothing'));
  const sells = [seg(label('trade.towns.sells').padEnd(labelWidth), 'menu_muted'), seg(goods(facts.recent.sold), facts.recent.sold.length ? 'menu_bar_food' : 'menu_muted')];
  const buys = [seg(label('trade.towns.buys').padEnd(labelWidth), 'menu_muted'), seg(goods(facts.recent.bought), facts.recent.bought.length ? 'report_watch' : 'menu_muted')];
  const note = noteWords(config, facts.note);
  const rows = [];
  if (rowLength(name) + rowLength(sofar) + 4 <= inner) rows.push(spreadRow(name, sofar, inner));
  else rows.push(name, sofar);
  const half = Math.floor(inner * 0.5);
  if (inner >= 100) {
    const right = note ? wrapRows(note, inner - half - 2, 'menu_text') : [];
    rows.push(...besideRows([sells, buys], note ? [[seg(t(config, 'trade.towns.worth_knowing'), 'menu_muted')], ...right] : [], half, inner - half - 2));
  } else {
    rows.push(sells, buys);
    if (note) rows.push(...wrapRows(note, inner, 'menu_text', [seg('· ', 'menu_muted')]));
  }
  return block(town.name, facts.status, rows, width, selected).map((row, index) => (index === 0 ? cardTop(config, facts, width, selected) : row));
}

// A card's top edge: only the status dot (the name stands inside, larger).
function cardTop(config, facts, width, selected) {
  const edge = selected ? 'menu_heading' : 'menu_divider';
  const [tl, tr, h] = selected ? ['╔', '╗', '═'] : ['╭', '╮', '─'];
  const head = [seg(`${tl}${h} `, edge), seg('●', DOT_KEYS[facts.status] || 'menu_muted'), seg(' ', edge)];
  return fitRow([...head, seg(h.repeat(Math.max(0, width - 1 - rowLength(head))), edge), seg(tr, edge)], width);
}

// The Towns tab's lines and each card's first line and height (for the selection and the pointer).
function townsLines(state, config, width) {
  const facts = townsByTrade(state, config);
  const selected = selectedTown(state, config);
  const lines = wrapRows(t(config, 'trade.towns.intro'), width, 'menu_muted').map((row) => rowToLine(fitRow(row, width)));
  const cards = [];
  facts.forEach((entry) => {
    lines.push(blank());
    const card = townCard(config, entry, width, selected && entry.town.id === selected.id);
    cards.push({ start: lines.length, height: card.length, town: entry.town });
    card.forEach((row) => lines.push(rowToLine(fitRow(row, width))));
  });
  lines.push(blank(), ...wrapRows(t(config, 'trade.towns.enter'), width, 'menu_muted').map((row) => rowToLine(fitRow(row, width))));
  return { lines, cards };
}

// The selected town's prices (Enter on the Towns tab): what it pays and asks against a unit's worth at home, and
// its facts.
function townDetail(state, config, town, width) {
  const kind = t(config, `trade.kinds.${town.kind}`);
  const side = t(config, `trade.sides.${town.side}`);
  const title = t(config, 'trade.detail.title', { town: town.name, kind, side, days: town.days, way: t(config, `trade.ways.${town.way}`) });
  const lines = [rowToLine(sectionRule(title, width))];
  const goods = ['provisions', 'stone', 'iron', 'wood', 'food', 'beer', 'water', 'mithril', 'void_shard'];
  const left = [[seg(t(config, 'trade.detail.good').padEnd(19), 'menu_heading'), seg(t(config, 'trade.detail.home').padStart(7), 'menu_heading'),
    seg(t(config, 'trade.detail.pays').padStart(9), 'menu_heading'), seg(t(config, 'trade.detail.asks').padStart(9), 'menu_heading'),
    seg(t(config, 'trade.detail.ours').padStart(11), 'menu_heading')]];
  for (const good of goods) {
    const units = sellable(state, config, good);
    const home = homePrice(state, config, good);
    const bid = quote(config, town, good, 1, 'sell', reputationOf(state, town));
    left.push([seg(goodName(config, good).slice(0, 18).padEnd(19), 'menu_text'), seg(formatNumber(config, home).padStart(7), 'menu_muted'),
      seg(formatNumber(config, bid).padStart(9), bid > home ? 'report_good' : 'menu_value'),
      seg(formatNumber(config, quote(config, town, good, 1, 'buy', reputationOf(state, town))).padStart(9), 'menu_text'),
      seg((units > 0 ? formatNumber(config, units) : '—').padStart(11), units > 0 ? 'menu_bar_food' : 'menu_muted')]);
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
  const leftWidth = 57;
  const rightWidth = Math.max(0, width - leftWidth - 3);
  const right = rightWidth >= 20 ? facts.flatMap((fact) => wrapLine(fact, rightWidth).map((text) => [seg(text, 'menu_text')])) : [];
  const count = Math.max(left.length, right.length);
  for (let i = 0; i < count; i += 1) {
    const row = [...fitRow(left[i] || [], Math.min(leftWidth, width)), ...(rightWidth >= 20 ? [seg('   '), ...fitRow(right[i] || [], rightWidth)] : [])];
    lines.push(rowToLine(fitRow(row, width)));
  }
  if (rightWidth < 20) facts.forEach((fact) => wrapLine(fact, width).forEach((text) => lines.push(rowToLine(fitRow([seg(text, 'menu_text')], width)))));
  lines.push(blank(), ...wrapRows(t(config, 'trade.detail.explain'), width, 'menu_muted').map((row) => rowToLine(fitRow(row, width))));
  return lines;
}

// --- Books ---------------------------------------------------------------------------------------------------

function yearBlock(state, config, width) {
  const facts = bookFacts(state, config);
  const inner = width - 4;
  const earned = t(config, 'trade.books.earned');
  const spent = t(config, 'trade.books.spent');
  const labelWidth = Math.max(earned.length, spent.length) + 2;
  const top = Math.max(1, facts.income, facts.expense);
  const barWidth = Math.max(4, Math.min(60, inner - labelWidth - 16));
  const bar = (label, value, key) => [seg(label.padEnd(labelWidth), 'menu_muted'), seg('█'.repeat(Math.max(value > 0 ? 1 : 0, Math.round(value / top * barWidth))), key),
    seg(`  ${crowns(config, value)}`, 'menu_value')];
  const rows = [bar(earned, facts.income, 'menu_bar_food'), bar(spent, facts.expense, 'report_bad'), []];
  const net = facts.income - facts.expense;
  const even = Math.abs(net) <= Math.max(5, 0.05 * top);
  const sentence = even ? t(config, 'trade.books.even') : net > 0 ? t(config, 'trade.books.more_in', { coins: formatNumber(config, net) })
    : t(config, 'trade.books.more_out', { coins: formatNumber(config, -net) });
  const parts = [sentence];
  if (facts.sold.length) parts.push(t(config, 'trade.books.year_sold', { goods: goodNames(config, facts.sold) }));
  if (facts.bought.length) parts.push(t(config, 'trade.books.year_bought', { goods: goodNames(config, facts.bought) }));
  rows.push(...wrapRows(parts.join(' '), inner, 'menu_text'));
  return block(t(config, 'trade.books.this_year'), even || net >= 0 ? 'good' : 'watch', rows, width);
}

function kindBars(config, entries, width, key) {
  const top = Math.max(1, ...entries.map(([, value]) => value));
  const valueWidth = 16;
  const barWidth = Math.max(4, width - valueWidth);
  const rows = [];
  entries.forEach(([kind, value], index) => {
    if (index) rows.push([]);
    rows.push([seg(t(config, `trade.books.kinds.${kind}`), 'menu_text')]);
    rows.push([seg('█'.repeat(Math.max(1, Math.round(value / top * barWidth))), key), seg(`  ${formatNumber(config, value)}`, 'menu_value')]);
  });
  if (!entries.length) rows.push([seg(t(config, 'trade.books.none_yet'), 'menu_muted')]);
  return rows;
}

function foundingBlocks(state, config, width) {
  const facts = bookFacts(state, config);
  const status = treasuryFacts(state, config).status;
  const intro = wrapRows(t(config, facts.spent > facts.earned ? 'trade.books.since_down' : 'trade.books.since_up', {
    earned: formatNumber(config, facts.earned), spent: formatNumber(config, facts.spent), start: formatNumber(config, facts.start), coins: formatNumber(config, facts.coins),
  }), width, 'menu_text').map((row) => rowToLine(fitRow(row, width)));
  const two = width >= 90;
  const columnWidth = two ? Math.floor((width - 2) / 2) : width;
  const inBlock = block(t(config, 'trade.books.come_from'), 'good', kindBars(config, facts.incomeByKind, columnWidth - 4, 'menu_bar_food'), columnWidth);
  const outBlock = block(t(config, 'trade.books.go_to'), status, kindBars(config, facts.expenseByKind, columnWidth - 4, 'report_bad'), columnWidth);
  const rows = two ? besideRows(inBlock, outBlock, columnWidth, width - columnWidth - 2) : [...inBlock, [], ...outBlock];
  return [rowToLine(sectionRule(t(config, 'trade.books.since'), width)), ...intro, blank(), ...rows.map((row) => rowToLine(fitRow(row, width)))];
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

function inShort(state, config, width) {
  const facts = bookFacts(state, config);
  const treasury = treasuryFacts(state, config);
  const rows = [];
  if (facts.bestSold) rows.push(['▲', 'menu_bar_food', t(config, 'trade.books.best_sold', { good: goodName(config, facts.bestSold) })]);
  if (facts.spent > facts.earned) {
    rows.push(['▼', 'report_bad', treasury.topExpense === 'imports' ? t(config, 'trade.books.upgrades_cost') : t(config, 'trade.books.spends_more')]);
  }
  if (caravansOn(config) && state.trade.caravans && !state.trade.caravans.active.length) rows.push(['·', 'menu_muted', waitingText(state, config)]);
  if (!rows.length) rows.push(['·', 'menu_muted', t(config, 'trade.books.quiet')]);
  const lines = [rowToLine(sectionRule(t(config, 'trade.books.in_short'), width))];
  rows.forEach(([mark, key, text]) => wrapRows(text, width, 'menu_text', [seg(`${mark} `, key)]).forEach((row) => lines.push(rowToLine(fitRow(row, width)))));
  return lines;
}

function bookLines(state, config, width) {
  return [
    ...yearBlock(state, config, width).map((row) => rowToLine(fitRow(row, width))), blank(),
    ...foundingBlocks(state, config, width), blank(),
    ...ledgerLines(state, config, width), blank(),
    ...inShort(state, config, width),
  ];
}

// --- the panel -----------------------------------------------------------------------------------------------

function closedLines(config, width) {
  return wrapLine(t(config, 'trade.off'), width).map((text) => rowToLine(fitRow([seg(text, 'menu_muted')], width)));
}

function separator() {
  return { text: '', colorKey: null, separator: true };
}

// The content lines, the tab line's tabs, the town cards' places (for the pointer) and the scroll limit.
function buildTradePanelLines(state, config, width, height) {
  const panel = panelStateOf(state) || {};
  const tabsShown = tradeTabs(config);
  const tabIndex = clamp(Math.floor(Number(panel.tab) || 0), 0, tabsShown.length - 1);
  const tabId = tabsShown[tabIndex];
  const tabs = tabLine(config, tabIndex, width);
  if (!state.trade) return { lines: [tabs, separator(), ...closedLines(config, width)], tabs, cards: null, maxScroll: 0 };
  // The intro: both sentences on a tall panel (wrapped), the first alone on a short one.
  const sentences = height >= 30 ? [t(config, 'trade.intro'), t(config, 'trade.intro_more')] : [t(config, 'trade.intro')];
  const intro = wrapLine(sentences.join(' '), width).map((text) => rowToLine(fitRow([seg(text, 'menu_value')], width)));
  const top = [tabs, separator(), ...intro, blank()];
  const room = Math.max(1, height - top.length);
  let body;
  let cards = null;
  let scroll;
  if (tabId === 'towns' && panel.detail) {
    const town = selectedTown(state, config);
    body = town ? townDetail(state, config, town, width) : [];
  } else if (tabId === 'towns') {
    const built = townsLines(state, config, width);
    body = built.lines;
    // The selected card kept in view: the scroll follows the selection.
    const selected = selectedTown(state, config);
    const card = built.cards.find((entry) => selected && entry.town.id === selected.id) || built.cards[0];
    const maxScroll = Math.max(0, body.length - room);
    scroll = card ? clamp(card.start + card.height - room, 0, Math.min(maxScroll, Math.max(0, card.start - 1))) : 0;
    cards = built.cards.map((entry) => ({ ...entry, start: entry.start - scroll + top.length }));
  } else if (tabId === 'house') {
    body = houseLines(state, config, width);
  } else if (tabId === 'books') {
    body = bookLines(state, config, width);
  } else {
    body = todayLines(state, config, width);
  }
  const maxScroll = tabId === 'towns' && !panel.detail ? 0 : Math.max(0, body.length - room);
  if (scroll === undefined) scroll = clamp(Math.floor(Number(panel.scroll) || 0), 0, maxScroll);
  return { lines: [...top, ...body.slice(scroll, scroll + room)], tabs, cards, maxScroll, tabId };
}

// The places a pointer can press: the tabs (the arrow keys that reach them) and the town cards (up or down to them,
// Enter on the selected one).
function tradeHits(state, config, built, height) {
  const hits = (built.tabs.tabs || []).filter((tab) => tab.delta !== 0).map((tab) => ({ line: 0, start: tab.start, end: tab.end,
    input: (tab.delta > 0 ? '\x1b[C' : '\x1b[D').repeat(Math.abs(tab.delta)) }));
  if (built.cards) {
    const towns = townList(state, config);
    const current = Math.max(0, towns.findIndex((town) => town.id === (selectedTown(state, config) || {}).id));
    built.cards.forEach((card) => {
      const index = towns.findIndex((town) => town.id === card.town.id);
      const delta = index - current;
      const input = delta === 0 ? '\r' : (delta > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(delta));
      for (let line = Math.max(card.start, 0); line < Math.min(card.start + card.height, height); line += 1) hits.push({ line, start: 0, end: 400, input });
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
    hits: tradeHits(state, config, built, geometry.innerHeight),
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

// The open tab's scroll limit at this size (0 on the Towns tab, whose scroll follows the selection).
function tradePanelMaxScroll(state, config, runtime) {
  const geometry = panelGeometry(runtime);
  return buildTradePanelLines(state, config, geometry.contentWidth, geometry.innerHeight).maxScroll || 0;
}

function applyTradePanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { TABS, applyTradePanel, tradeTabs, buildTradePanel, buildTradePanelLines, townList, tradePanelMaxScroll, rowLength };
