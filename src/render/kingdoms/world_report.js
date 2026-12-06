'use strict';

// The World map world report (R) over the dimmed map: a header with the world's totals and the scenario's
// blockades on a timeline, then one card per hold in its colour: dwarves with a status mark and their trend,
// the four traded stores as bars against the hold's stock target (red below the market's reserve), months of
// food and water in store, the barter it offered and accepted, and its main partner in the recent trades. The
// selected hold's card is drawn in gold and kept in view. Read-only and RNG-free; the population trend comes
// from the samples the terminal loop keeps (`view.history`), never from the game state.

const { t } = require('../../i18n');
const { GOODS, stockView } = require('../../modes/kingdoms/market');
const { holdFoodStore, holdPopulation, holdReserveFacts, holdStocks, isHoldActive } = require('../../modes/kingdoms/hold');
const { resolveYearTicks } = require('../../telemetry/vitals');
const { sparkline, STATUS_COLOR, STATUS_MARK } = require('../../telemetry/report_dashboard');
const { badge, bar, bodyHeight, card, gridColumns, gridRows, rowLength, seg, wrapRows } = require('./panel_kit');

const CARD_MIN_WIDTH = 34;
const MONTHS_PER_YEAR = 12;

// The report's store thresholds (months of food and water) from the Colony Report's settings.
function thresholds(config) {
  const settings = config.display?.telemetry_panel?.status_thresholds || {};
  return { watch: Number(settings.store_watch_months ?? 3), bad: Number(settings.store_bad_months ?? 1) };
}

// One good of one hold: stock, target and the reserve the market never trades.
function goodFacts(world, kingdom, good) {
  const { target } = holdReserveFacts(kingdom, good);
  if (world.market) {
    const view = stockView(kingdom, world.market.settings, good);
    return { stock: view.stock, target, reserve: view.reserve };
  }
  const stock = holdStocks(kingdom)[good];
  return { stock, target, reserve: 0 };
}

// Months of food (provisions included) or water in store at the hold's current need; null without a need.
function monthsInStore(kingdom, good, config) {
  const { need } = holdReserveFacts(kingdom, good);
  if (!(need > 0)) return null;
  const store = good === 'food' ? holdFoodStore(kingdom) : holdStocks(kingdom)[good];
  return store / ((need * resolveYearTicks(config)) / MONTHS_PER_YEAR);
}

// The hold's main partner over the market chronicle's recent deliveries, or null.
function mainPartner(world, id) {
  const counts = new Map();
  let total = 0;
  for (const event of world.market?.chronicle || []) {
    if (event.type !== 'delivered' || (event.senderId !== id && event.receiverId !== id)) continue;
    const partner = event.senderId === id ? event.receiverId : event.senderId;
    counts.set(partner, (counts.get(partner) || 0) + 1);
    total += 1;
  }
  let best = null;
  for (const [partner, count] of counts) if (!best || count > best.count) best = { id: partner, count };
  return best ? { ...best, total } : null;
}

// The status of a hold: bad when extinct or nearly out of food or water; watch when food or water runs
// short or the hold is shrinking; good otherwise. A store below the market's reserve only colours its bar.
function holdStatus(facts, months, trend, limits) {
  if (!facts) return 'bad';
  const vital = ['food', 'water'];
  if (vital.some((good) => months[good] !== null && months[good] < limits.bad)) return 'bad';
  if (vital.some((good) => months[good] !== null && months[good] < limits.watch) || trend < 0) return 'watch';
  return 'good';
}

// A store bar against the target (│ in gold), filled with ▓ when it warns: red when food or water is nearly out, amber when food or water
// runs short or the store is below the reserve the market never trades.
function stockBar(width, facts, good, months, limits) {
  const top = Math.max(1, facts.target * 1.25, facts.stock);
  const key = months !== null && months < limits.bad ? 'report_bad'
    : (months !== null && months < limits.watch) || facts.stock < facts.reserve ? 'report_watch' : `menu_bar_${good}`;
  // A warning fills with ▓, so it reads apart from the good's own colour (and without colours).
  const parts = bar(width, facts.stock / top, key, 'menu_divider', key === `menu_bar_${good}` ? '█' : '▓');
  if (!(facts.target > 0)) return parts;
  const mark = Math.min(width - 1, Math.round((facts.target / top) * width));
  const cells = parts.flatMap((part) => Array.from(part.text).map((char) => ({ char, key: part.key })));
  cells[mark] = { char: '│', key: 'menu_heading' };
  return cells.map(({ char, key: cellKey }) => seg(char, cellKey));
}

// One hold's card at `width` cells.
function holdCard(ctx, kingdom, index, width, selected) {
  const { world, config, label, goodName, limits, history } = ctx;
  const inner = width - 4;
  const title = badge(index, kingdom.name);
  const alive = isHoldActive(kingdom);
  if (!alive) {
    const rows = [[seg(label('extinct'), 'report_bad')], [seg(label('extinct_detail'), 'menu_muted')]];
    while (rows.length < 7) rows.push([]);
    return cardRows(title, rows, width, selected, 'menu_muted');
  }
  const facts = Object.fromEntries(GOODS.map((good) => [good, goodFacts(world, kingdom, good)]));
  const months = { food: monthsInStore(kingdom, 'food', config), water: monthsInStore(kingdom, 'water', config) };
  const samples = (history && history[kingdom.id]) || [];
  const population = holdPopulation(kingdom);
  const trend = samples.length > 1 ? population - samples[0] : 0;
  const status = holdStatus(facts, months, samples.length > 1 && trend < -Math.max(1, samples[0] * 0.05) ? -1 : 0, limits);
  const head = [seg(`${population}`, 'menu_heading'), seg(` ${label('dwarves')} `, 'menu_muted'),
    seg(STATUS_MARK[status], STATUS_COLOR[status])];
  if (samples.length > 1) {
    // The trend scaled to its own range, so a few dwarves more or less show; a steady hold sits mid-height.
    const scale = { min: Math.min(...samples) - 1, max: Math.max(...samples) + 1 };
    const spark = sparkline([...samples], Math.max(4, Math.min(16, inner - rowLength(head) - 8)), scale, null, `hold_${index + 1}`);
    head.push(seg(' '), ...spark.map((part) => seg(part.text, part.colorKey)),
      seg(` ${trend > 0 ? '+' : ''}${trend}`, trend < 0 ? 'report_watch' : 'menu_muted'));
  }
  const nameWidth = Math.max(...GOODS.map((good) => Array.from(goodName(good)).length)) + 1;
  const extraWidth = Math.max(Array.from(` ${label('low')}`).length, Array.from(` ${label('months', { count: 9.9 })}`).length);
  const barWidth = Math.max(4, inner - nameWidth - 5 - extraWidth);
  const rows = [head];
  for (const good of GOODS) {
    const name = goodName(good);
    const value = Math.floor(facts[good].stock);
    const vitalMonths = months[good] === undefined ? null : months[good];
    let extra = [];
    if (vitalMonths !== null) {
      const shown = months[good] >= 10 ? Math.round(months[good]) : Math.round(months[good] * 10) / 10;
      const key = months[good] < limits.bad ? 'report_bad' : months[good] < limits.watch ? 'report_watch' : 'menu_muted';
      extra = [seg(` ${label('months', { count: shown })}`, key)];
    } else if (facts[good].stock < facts[good].reserve) extra = [seg(` ${label('low')}`, 'report_watch')];
    rows.push([seg(name + ' '.repeat(nameWidth - Array.from(name).length), `menu_bar_${good}`),
      ...stockBar(barWidth, facts[good], good, vitalMonths, limits),
      seg(String(value).padStart(5), 'menu_value'), ...extra]);
  }
  const { sent = 0, received = 0 } = world.market?.holdTotals?.[kingdom.id] || {};
  if (world.market) rows.push([seg(label('barter', { sent, received }), 'menu_muted')]);
  const partner = world.market ? mainPartner(world, kingdom.id) : null;
  if (partner) {
    rows.push([seg(`${label('partner')} `, 'menu_muted'), ...badge(ctx.index[partner.id], ctx.names[partner.id]),
      seg(` ${label('partner_share', { count: partner.count, total: partner.total })}`, 'menu_muted')]);
  } else if (world.market) rows.push([seg(label('no_partner'), 'menu_muted')]);
  return cardRows(title, rows, width, selected, null);
}

// A card with the hold's badge in its top border (thin lines, gold double lines when selected).
function cardRows(title, rows, width, selected, borderKey) {
  return card(title, rows, width, { selected, borderKey: selected ? null : borderKey });
}

// The blockades of the scenario on one timeline: closed stretches in red, now as a gold diamond, the state of
// the blockade in force or the next one.
function blockadeRow(ctx, width) {
  const { world, label } = ctx;
  const blockades = world.market?.blockades || [];
  if (!blockades.length) return null;
  const head = seg(`${label('blockades')} `, 'menu_muted');
  const current = blockades.find((item) => world.tick >= item.startTick && world.tick < item.endTick);
  const next = blockades.find((item) => world.tick < item.startTick);
  const state = current ? seg(` ${label('blockade_active', { count: current.routeIds.length, end: current.endTick })}`, 'report_bad')
    : next ? seg(` ${label('blockade_planned', { count: next.routeIds.length, start: next.startTick, end: next.endTick })}`, 'report_watch')
      : seg(` ${label('blockade_over')}`, 'report_good');
  const lineWidth = Math.max(8, Math.min(48, width - rowLength([head, state]) - 2));
  const horizon = Math.max(world.tick + 1, ...blockades.map((item) => item.endTick)) * 1.15;
  const at = (tick) => Math.min(lineWidth - 1, Math.floor((tick / horizon) * lineWidth));
  const cells = Array.from({ length: lineWidth }, () => ({ char: '·', key: 'menu_divider' }));
  for (const item of blockades) {
    for (let x = at(item.startTick); x <= at(Math.max(item.startTick, item.endTick - 1)); x += 1) {
      cells[x] = { char: '▓', key: item.endTick <= world.tick ? 'menu_muted' : 'report_bad' };
    }
  }
  cells[at(world.tick)] = { char: '◆', key: 'menu_heading' };
  return [head, ...cells.map(({ char, key }) => seg(char, key)), state];
}

// The report's header: scenario, dwarves in the holds still standing, trades and caravans; the blockades.
function headerRows(ctx, width) {
  const { world, config, label } = ctx;
  const active = world.kingdoms.filter(isHoldActive).length;
  const dwarves = world.kingdoms.reduce((sum, kingdom) => sum + holdPopulation(kingdom), 0);
  const scenario = world.plan.scenario ? t(config, `menu.kingdoms.scenario_${world.plan.scenario}`) : '';
  const row = [];
  if (scenario) row.push(seg(scenario, 'menu_heading'), seg(' · ', 'menu_muted'));
  row.push(seg(label('world_holds', { dwarves, active, total: world.kingdoms.length }), 'menu_value'));
  if (world.market) {
    row.push(seg(' · ', 'menu_muted'), seg(label('world_trade', { trades: world.market.totals.trades,
      transit: world.market.transit.length }), 'menu_value'));
  }
  const rows = [row];
  const blockades = blockadeRow(ctx, width);
  if (blockades) rows.push(blockades);
  return rows;
}

function reportContext(world, config, view) {
  return {
    world, config, history: view.history || null, limits: thresholds(config),
    label: (key, vars) => t(config, `menu.kingdoms.report.${key}`, vars || null),
    goodName: (good) => t(config, `menu.scenario.${good}`),
    index: Object.fromEntries(world.kingdoms.map(({ id }, position) => [id, position])),
    names: Object.fromEntries(world.kingdoms.map(({ id, name }) => [id, name])),
  };
}

// The cards of every hold laid out at `width`; the column count and the first row of every card.
function reportCards(ctx, width, selected) {
  return gridRows(ctx.world.kingdoms, width, CARD_MIN_WIDTH,
    (kingdom, cardWidth, index) => holdCard(ctx, kingdom, index, cardWidth, index === selected), { maxColumns: 4 });
}

// The report panel: body rows `width` cells wide in a panel `height` rows tall, the selected card kept in view.
function buildWorldReport(world, config, view, width, height) {
  const ctx = reportContext(world, config, view);
  const header = headerRows(ctx, width);
  const room = bodyHeight(height, { header });
  const selected = Math.max(0, Math.min(world.kingdoms.length - 1, Math.trunc(Number(view.selected) || 0)));
  const { rows, starts } = reportCards(ctx, width, selected);
  const body = [...rows, ...wrapRows(ctx.label('legend'), width, 'menu_muted')];
  const start = starts[selected] || 0;
  const cardHeight = (starts.find((value) => value > start) ?? rows.length) - start;
  let scroll = Math.max(0, start + cardHeight - room);
  if (start < scroll) scroll = start;
  return { title: ctx.label('title'), header, body, scroll };
}

// Cards per row of the report at this body width (the arrows move by a row with ↑↓).
function reportColumns(width) {
  return gridColumns(width, CARD_MIN_WIDTH, 2, 4).columns;
}

module.exports = { buildWorldReport, holdStatus, mainPartner, monthsInStore, reportColumns };
