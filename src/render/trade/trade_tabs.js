'use strict';

// The trade panel's House tab and the caravans' pieces its Today tab draws (TRADE.md 12.1, the Merchants' stages 2
// and 3; the look 3B the user chose): a caravan's trip bar (out, market, back), why the next caravan waits, and the
// House tab: the merchant house's name and head, the rank ladder, the way to the next rank, the ranks as cards
// (what each gives, held or next), the Kontore (goods kept in the towns) and the house's story. Read-only, RNG-free.

const { seg, rowLength, fitRow, spreadRow, rowToLine, sectionRule, shareBar, buildCard } = require('../guild/guild_visuals');
const { wrapLine } = require('../format');
const { caravanSettings, holdReason, tradingPost } = require('../../simulation/economy/caravans');
const { houseEffects, houseOn, ranksOf } = require('../../simulation/economy/merchant_house');
const { t } = require('../../i18n');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const blank = () => ({ text: '', colorKey: null });

function formatNumber(config, value) {
  return Math.round(Number(value) || 0).toLocaleString(config.display && config.display.language === 'it' ? 'it-IT' : 'en-US');
}

function goodName(config, good) {
  return t(config, `trade.goods.${good}`);
}

function goodsList(config, goods) {
  return Object.entries(goods || {}).filter(([, units]) => num(units) > 0)
    .map(([good, units]) => `${goodName(config, good)} ${formatNumber(config, units)}`).join(', ');
}

function textLines(text, width, key = 'menu_text', indent = '') {
  return wrapLine(text, Math.max(1, width - indent.length)).map((part, index) => rowToLine(fitRow([seg(index ? ' '.repeat(indent.length) : indent, key), seg(part, key)], width)));
}

// --- Routes --------------------------------------------------------------------------------------------------

// A trip bar: the walk out, the market and the walk back, the done part solid and the rest dotted.
function tripBar(caravan, width, marketTicks) {
  const legs = [num(caravan.mapTicks) + num(caravan.travelTicks), Math.max(1, marketTicks), num(caravan.mapTicks) + num(caravan.travelTicks)];
  const total = Math.max(1, legs[0] + legs[1] + legs[2]);
  let done = 0;
  if (caravan.phase === 'out') done = legs[0] - Math.max(0, num(caravan.phaseTicks));
  else if (caravan.phase === 'market') done = legs[0] + legs[1] - Math.max(0, num(caravan.phaseTicks));
  else done = total - Math.max(0, num(caravan.phaseTicks));
  const cells = [];
  let edge = 0;
  legs.forEach((leg, index) => {
    const from = edge;
    edge += leg;
    const start = Math.round((from / total) * width);
    const end = index === legs.length - 1 ? width : Math.round((edge / total) * width);
    for (let cell = start; cell < end; cell += 1) {
      const mid = ((cell + 0.5) / width) * total;
      const char = index === 1 ? (mid < done ? '▓' : '▒') : (mid < done ? '█' : '·');
      cells.push(seg(char, caravan.recalled ? 'report_bad' : (index === 1 ? 'menu_heading' : 'menu_bar_food')));
    }
  });
  const at = Math.min(width - 1, Math.max(0, Math.floor((done / total) * width)));
  if (cells[at]) cells[at] = seg(caravan.kind === 'ship' ? '≈' : '♞', 'menu_selected');
  return cells;
}

// Why no caravan is on the road (or the next one waits).
function waitingText(state, config) {
  if (!tradingPost(state)) return t(config, 'trade.routes.no_post', { population: num((caravanSettings(config).post || {}).minPopulation, 40) });
  const reason = holdReason(state, config, caravanSettings(config));
  if (reason) return t(config, `trade.routes.hold.${reason}`);
  const profit = num((caravanSettings(config).dispatch || {}).minProfit, 400);
  const worth = state.trade.caravans.routes.some((route) => route.mode && route.open && num(route.worth) >= profit);
  return t(config, worth ? 'trade.routes.hold.waiting' : 'trade.routes.hold.none');
}

// --- House ---------------------------------------------------------------------------------------------------

function rankName(config, rank) {
  return t(config, `trade.house.ranks.${rank.id}`);
}

function ladder(config, ranks, current, width) {
  const parts = [];
  ranks.forEach((rank, index) => {
    if (index) parts.push(seg(' ── ', 'menu_divider'));
    const key = index < current ? 'report_good' : index === current ? 'menu_selected' : 'menu_muted';
    parts.push(seg(`${NUMERALS[index] || index + 1} ${rankName(config, rank)}`, key));
  });
  if (rowLength(parts) <= width) return [rowToLine(fitRow(parts, width))];
  // Too wide: the numerals alone, the current rank named.
  const short = [];
  ranks.forEach((rank, index) => {
    if (index) short.push(seg('─', 'menu_divider'));
    short.push(seg(index === current ? `${NUMERALS[index]} ${rankName(config, rank)}` : NUMERALS[index] || String(index + 1),
      index < current ? 'report_good' : index === current ? 'menu_selected' : 'menu_muted'));
  });
  return [rowToLine(fitRow(short, width))];
}

// What a rank gives, in a few words each.
function rankGifts(config, rank) {
  const gifts = [];
  if (rank.spreadCut) gifts.push(t(config, 'trade.house.gifts.spread', { percent: Math.round(num(rank.spreadCut) * 100) }));
  if (rank.kontor) gifts.push(t(config, 'trade.house.gifts.kontor'));
  if (rank.ships) gifts.push(t(config, 'trade.house.gifts.ships'));
  if (rank.maxActive !== undefined) gifts.push(t(config, 'trade.house.gifts.caravans', { count: num(rank.maxActive) }));
  if (rank.escort !== undefined) gifts.push(t(config, 'trade.house.gifts.escort', { percent: Math.round((1 - num(rank.escort, 1)) * 100) }));
  if (rank.tollCut !== undefined) gifts.push(t(config, 'trade.house.gifts.toll', { percent: Math.round(num(rank.tollCut) * 100) }));
  if (!gifts.length) gifts.push(t(config, 'trade.house.gifts.start'));
  return gifts;
}

function rankCards(config, ranks, current, width) {
  const columns = width >= 96 ? 3 : width >= 60 ? 2 : 1;
  const gap = 2;
  const cardWidth = Math.floor((width - gap * (columns - 1)) / columns);
  const cards = ranks.map((rank, index) => {
    const state = index <= current ? 'held' : index === current + 1 ? 'next' : 'later';
    const gifts = rankGifts(config, rank).join(', ');
    const words = wrapLine(gifts, Math.max(1, cardWidth - 4));
    return buildCard({
      width: cardWidth,
      icon: state === 'held' ? '✓' : state === 'next' ? '▶' : '·',
      title: `${NUMERALS[index] || index + 1} ${rankName(config, rank)}`,
      badge: index ? `${formatNumber(config, rank.points)} ¤` : '',
      rows: [[seg(words[0] || '', state === 'later' ? 'menu_muted' : 'menu_text')], [seg(words[1] || '', state === 'later' ? 'menu_muted' : 'menu_text')]],
      selected: index === current,
      tone: state === 'held' ? 'report_good' : state === 'next' ? 'menu_heading' : 'menu_muted',
    });
  });
  const lines = [];
  for (let start = 0; start < cards.length; start += columns) {
    const group = cards.slice(start, start + columns);
    for (let row = 0; row < group[0].length; row += 1) {
      const parts = [];
      group.forEach((card, index) => {
        if (index) parts.push(seg(' '.repeat(gap)));
        parts.push(...card[row]);
      });
      lines.push(rowToLine(fitRow(parts, width)));
    }
  }
  return lines;
}

function storyText(state, config, entry) {
  const params = { ...entry.params };
  if (entry.type === 'rank') {
    const rank = ranksOf(config)[num(params.rank) - 1];
    params.name = rank ? rankName(config, rank) : '';
    params.numeral = NUMERALS[num(params.rank) - 1] || params.rank;
  }
  return t(config, `trade.house.story.${entry.type}`, params);
}

function seasonYear(config, tick) {
  const seasons = config.seasons || {};
  const duration = Math.max(1, num(seasons.durationTicks, 200));
  const order = seasons.order || ['spring', 'summer', 'autumn', 'winter'];
  const index = Math.floor(Math.max(0, tick - 1) / duration);
  return t(config, 'trade.books.when', { season: t(config, `trade.seasons_short.${order[index % order.length]}`), year: Math.floor(index / order.length) + 1 });
}

// The House tab's lines (scrolled by the panel).
function houseLines(state, config, width) {
  if (!houseOn(config)) return textLines(t(config, 'trade.house.off'), width, 'menu_muted');
  const house = state.trade.house;
  if (!house) return textLines(t(config, 'trade.house.none'), width, 'menu_muted');
  const ranks = ranksOf(config);
  const current = Math.max(0, Math.min(ranks.length - 1, num(house.rank)));
  const lines = [];
  lines.push(rowToLine(spreadRow(
    [seg('⚖ ', 'trading_post'), seg(t(config, 'trade.house.name', { name: house.name }), 'menu_selected'), seg(`  ${t(config, 'trade.house.head', { head: house.head })}`, 'menu_muted')],
    [seg(t(config, 'trade.house.founded', { when: seasonYear(config, house.foundedTick) }), 'menu_muted')], width)));
  lines.push(...ladder(config, ranks, current, width));
  const next = ranks[current + 1];
  if (next) {
    const from = num(ranks[current].points);
    const share = (num(house.points) - from) / Math.max(1, num(next.points) - from);
    const barWidth = Math.max(8, Math.min(40, width - 40));
    lines.push(rowToLine(fitRow([seg(`${t(config, 'trade.house.to_next', { name: rankName(config, next) })} `, 'menu_muted'), ...shareBar(share, barWidth, 'menu_bar_wood'),
      seg(` ${formatNumber(config, house.points)} / ${formatNumber(config, next.points)} ¤`, 'menu_value')], width)));
  } else {
    lines.push(rowToLine(fitRow([seg(t(config, 'trade.house.top', { points: formatNumber(config, house.points) }), 'report_good')], width)));
  }
  lines.push(...textLines(t(config, 'trade.house.explain'), width, 'menu_muted'));
  lines.push(blank(), rowToLine(sectionRule(t(config, 'trade.house.ranks_section'), width)));
  lines.push(...rankCards(config, ranks, current, width));
  const kontore = Object.entries(house.kontore || {}).filter(([, goods]) => Object.values(goods).some((units) => num(units) > 0));
  lines.push(blank(), rowToLine(sectionRule(t(config, 'trade.house.kontore'), width)));
  if (!houseEffects(state, config).kontor) lines.push(...textLines(t(config, 'trade.house.kontore_rank'), width, 'menu_muted'));
  else if (!kontore.length) lines.push(...textLines(t(config, 'trade.house.kontore_empty'), width, 'menu_muted'));
  for (const [townId, goods] of kontore) {
    const town = state.trade.towns.find((entry) => entry.id === townId);
    lines.push(rowToLine(fitRow([seg('▪ ', 'trading_post'), seg(`${town ? town.name : townId}: `, 'menu_value'), seg(goodsList(config, goods), 'menu_text')], width)));
  }
  lines.push(blank(), rowToLine(sectionRule(t(config, 'trade.house.story_section'), width)));
  for (const entry of [...house.story].reverse()) {
    lines.push(rowToLine(fitRow([seg(seasonYear(config, entry.tick).padEnd(10), 'menu_muted'), seg(storyText(state, config, entry), 'menu_text')], width)));
  }
  return lines;
}

module.exports = { houseLines, tripBar, waitingText };
