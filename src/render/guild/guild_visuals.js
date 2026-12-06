'use strict';

// Drawing pieces of the Explorers' Guild panel (EVIDENCE.md 6.1): coloured row segments, mission cards with
// their three-phase trip bar, gauges, section rules and the small mission emblems of the detail page. Every
// glyph is a CP437 character and every colour a theme key; pure and RNG-free.

const { clamp } = require('../../utils');
const { t } = require('../../i18n');

// Phase colour keys of the trip bar: the way out, the work on site and the way home.
const PHASE_KEYS = { outbound: 'menu_bar_water', onSite: 'menu_bar_food', returning: 'menu_bar_wood' };
const RECALL_KEY = 'alert_warning';

// Small mission emblems (4 rows of 14 cells); the colour of each cell follows its glyph.
const EMBLEMS = {
  peaks: [
    '     /\\    ^  ',
    ' /\\ /  \\  /\\  ',
    '/  \\/ ∙∙\\/  \\ ',
    '∙∙∙∙∙∙  ∙∙∙♦∙∙',
  ],
  forest: [
    ' ♣  ♣♣  ♣  ♣♣ ',
    '♣♣♣♣♣♣ ♣♣♣♣♣♣♣',
    ' │  ││∙∙│∙∙││ ',
    '"""∙∙∙""""∙♦""',
  ],
  tower: [
    '    ▄█▄    ☼  ',
    '    █▀█       ',
    '  ∙∙█ █∙∙  ♦  ',
    '/\\▄▄███▄▄/\\/\\ ',
  ],
  ruins: [
    ' ╔╗   ╔══╗    ',
    ' ║║   ║  ║ ╔╗ ',
    ' ║║ ══╝∙∙╚═╝║ ',
    '▒▓▒▓▒▓▒♦▒▓▒▓▒▓',
  ],
  deep: [
    '▓▓▓▓▓▓║║▓▓▓▓▓▓',
    '▓▓▒ ══╝╚══ ▒▓▓',
    '▓▒ ∙∙∙ Φ ∙∙♦▒▓',
    '▓▓▓▓▓▓▓▓▓▓▓▓▓▓',
  ],
};
const EMBLEM_WIDTH = 14;

// Colour key of one emblem glyph.
const EMBLEM_KEYS = {
  '/': 'guild_rock', '\\': 'guild_rock', '^': 'guild_snow', '♣': 'guild_pine', '│': 'guild_door', '"': 'guild_pine',
  '∙': 'guild_rune', '♦': 'alert_warning', '☼': 'guild_rune_glow', '▄': 'guild_stone', '█': 'guild_stone',
  '▀': 'guild_stone', '╔': 'guild_stone', '╗': 'guild_stone', '╚': 'guild_stone', '╝': 'guild_stone',
  '║': 'guild_stone', '═': 'guild_stone', '▓': 'guild_rock_shade', '▒': 'guild_mid_shade', 'Φ': 'guild_rune_glow',
};

// One coloured piece of a row.
function seg(text, key = null) {
  return { text: String(text), key };
}

// Cells a row of segments takes.
function rowLength(row) {
  return row.reduce((sum, part) => sum + part.text.length, 0);
}

// A row cut or padded to exactly `width` cells.
function fitRow(row, width) {
  const out = [];
  let used = 0;
  for (const part of row) {
    if (used >= width) break;
    const text = part.text.slice(0, width - used);
    if (text) out.push({ text, key: part.key });
    used += text.length;
  }
  if (used < width) out.push(seg(' '.repeat(width - used)));
  return out;
}

// A row with a right-aligned tail (the tail wins when space runs out).
function spreadRow(left, right, width) {
  const tail = rowLength(right);
  if (tail >= width) return fitRow(right, width);
  const head = fitRow(left, Math.max(0, width - tail - 1));
  const gap = width - rowLength(head) - tail;
  return [...head, seg(' '.repeat(Math.max(0, gap))), ...right];
}

// Rows of fixed width joined side by side with a gap.
function joinRows(rows, gap) {
  const out = [];
  rows.forEach((row, index) => {
    if (index) out.push(seg(' '.repeat(gap)));
    out.push(...row);
  });
  return out;
}

// A panel line ({ text, spans }) from a row of segments.
function rowToLine(row) {
  let text = '';
  const spans = [];
  for (const part of row) {
    if (part.key && part.text.length) spans.push({ start: text.length, end: text.length + part.text.length, colorKey: part.key });
    text += part.text;
  }
  return { text, colorKey: null, spans };
}

// Text cut to a width (no ellipsis glyph: CP437 has none).
function cut(text, width) {
  const value = String(text || '');
  return value.length <= width ? value : value.slice(0, Math.max(0, width));
}

// A section rule: "── TITLE (count) ─────".
function sectionRule(title, width, extra = '') {
  const head = [seg('── ', 'menu_divider'), seg(title, 'hud_header')];
  if (extra) head.push(seg(` ${extra}`, 'menu_muted'));
  head.push(seg(' '));
  return fitRow([...head, seg('─'.repeat(Math.max(0, width - rowLength(head))), 'menu_divider')], width);
}

// A solid bar of a share in [0, 1]: filled cells in `key`, the rest shaded.
function shareBar(share, width, key) {
  const filled = Math.round(clamp(Number(share) || 0, 0, 1) * width);
  return [seg('█'.repeat(filled), key), seg('░'.repeat(width - filled), 'menu_divider')];
}

// Cells of each trip phase on a bar of `width` cells (each at least one cell when the bar allows).
function phaseWidths(offer, width) {
  const out = Math.max(0, Number(offer.outboundTicks) || 0);
  const work = Math.max(0, Number(offer.workTicks) || 0);
  const total = Math.max(1, out * 2 + work);
  if (width < 3) return [width, 0, 0];
  const first = clamp(Math.round((out / total) * width), 1, width - 2);
  const second = clamp(Math.round((work / total) * width), 1, width - first - 1);
  return [first, second, width - first - second];
}

const PHASE_ORDER = ['outbound', 'onSite', 'returning'];
const PHASE_NAMES = ['out', 'work', 'back'];
const PHASE_WORDS = ['on_the_way', 'at_work', 'coming_home'];

// The short name of a trip phase under the bar ("out", "work", "back") in the config's language.
function phaseName(index, config = null) {
  return t(config, `guild.trip.${PHASE_NAMES[index]}`);
}

// Index of the phase a party is in (0 way out, 1 work on site, 2 way home; a recalled party walks home).
function phaseIndex(party) {
  if (!party) return -1;
  if (party.recalled) return 2;
  return Math.max(0, PHASE_ORDER.indexOf(party.phase));
}

// Ticks the party's current phase lasts in all (a recalled party: the whole way out, so the bar shows its
// distance from home).
function phaseLength(party) {
  const offer = party.offer;
  return Math.max(1, Number(phaseIndex(party) === 1 ? offer.workTicks : offer.outboundTicks) || 1);
}

// Share of the current phase done, in [0, 1].
function phaseDone(party) {
  return clamp(1 - (Number(party.phaseTicks) || 0) / phaseLength(party), 0, 1);
}

// Column of the party on a trip bar of `width` cells: always inside its current phase's segment.
function markerColumn(offer, party, width) {
  if (!party || width <= 0) return -1;
  const widths = phaseWidths(offer, width);
  const index = phaseIndex(party);
  const start = widths.slice(0, index).reduce((sum, cells) => sum + cells, 0);
  const cells = Math.max(1, widths[index]);
  return Math.min(width - 1, start + Math.round(phaseDone(party) * (cells - 1)));
}

// The three-phase trip bar. With a party: finished phases solid, the current phase solid up to the party and
// shaded after it, later phases dotted, phase borders as thin rules; a recalled party's earlier phases are
// hatched grey (cut short). An offer shows its planned phases.
function tripBar(offer, party, width) {
  if (width <= 0) return [];
  const widths = phaseWidths(offer, width);
  const current = phaseIndex(party);
  const marker = markerColumn(offer, party, width);
  const row = [];
  let column = 0;
  widths.forEach((cells, index) => {
    const key = party && party.recalled && index === current ? RECALL_KEY : PHASE_KEYS[PHASE_ORDER[index]];
    for (let cell = 0; cell < cells; cell += 1, column += 1) {
      if (column === marker) row.push(seg('☻', 'guild_rune_glow'));
      else if (!party) row.push(seg(cell === 0 && index > 0 ? '┼' : '─', key));
      else if (cell === 0 && index > 0 && index > current) row.push(seg('│', 'menu_muted'));
      else if (index < current && party.recalled) row.push(seg('▒', 'menu_muted'));
      else if (index < current || (index === current && column < marker)) row.push(seg('█', key));
      else if (index === current) row.push(seg('░', key));
      else row.push(seg('∙', 'menu_divider'));
    }
  });
  return row;
}

// The phase names under a trip bar, each at the start of its segment: finished phases ticked, the current one
// pointed at in capitals and its colour, later ones muted (a name is dropped where its segment is too short).
function tripLabels(offer, width, fill = ' ', fillKey = null, withTicks = false, party = null, config = null) {
  const widths = phaseWidths(offer, width);
  const ticks = [offer.outboundTicks, offer.workTicks, offer.outboundTicks];
  const current = phaseIndex(party);
  const row = [];
  widths.forEach((cells, index) => {
    const tail = withTicks ? ` ${t(config, 'guild.ticks_short', { ticks: ticks[index] })}` : '';
    const name = phaseName(index, config) + tail;
    const currentKey = party && party.recalled ? RECALL_KEY : PHASE_KEYS[PHASE_ORDER[index]];
    let parts;
    if (!party) parts = [seg(name, PHASE_KEYS[PHASE_ORDER[index]])];
    // A recalled party cut its earlier phases short: no tick for them.
    else if (index < current) parts = party.recalled ? [seg(name, 'menu_muted')] : [seg('√', 'menu_better'), seg(name, 'menu_muted')];
    else if (index === current) parts = [seg('►', currentKey), seg(phaseName(index, config).toUpperCase() + tail, currentKey)];
    else parts = [seg(name, 'menu_muted')];
    let length = rowLength(parts);
    if (length + 1 > cells) {
      // Too short for the name: the current phase keeps its pointer, the others show nothing.
      parts = index === current && cells >= 2 ? [parts[0]] : [];
      length = rowLength(parts);
    }
    row.push(...parts, seg(fill.repeat(Math.max(0, cells - length)), fillKey));
  });
  return fitRow(row, width);
}

// Plain words for a party's phase and its place among the three ("AT WORK 2/3").
function phaseWords(party, config = null) {
  if (party.recalled) return t(config, 'guild.trip.recalled_home');
  const phase = t(config, `guild.trip.${PHASE_WORDS[phaseIndex(party)]}`);
  return t(config, 'guild.trip.phase_index', { phase, index: phaseIndex(party) + 1 });
}

// Key of a party's current phase colour.
function phaseKey(party) {
  return party.recalled ? RECALL_KEY : PHASE_KEYS[PHASE_ORDER[phaseIndex(party)]];
}

// A slot gauge: `used` filled slots of `total`, scaled down to `maxCells` (each cell then counts several).
function slotGauge(used, total, maxCells, key) {
  const slots = Math.max(0, Math.floor(total));
  const per = Math.max(1, Math.ceil(slots / Math.max(1, maxCells)));
  const cells = Math.ceil(slots / per);
  const filled = Math.min(cells, Math.ceil(Math.max(0, used) / per));
  const over = Math.max(0, Math.ceil(Math.max(0, used) / per) - cells);
  return [seg('■'.repeat(filled), key), seg('∙'.repeat(cells - filled), 'menu_divider'), seg('■'.repeat(over), RECALL_KEY)];
}

// A mission card of `width` x 4 cells: title in the top border, two content rows, an optional bottom row
// laid into the bottom border (the trip labels of a party).
function buildCard({ width, icon, title, badge, rows, bottom, selected, tone }) {
  const inner = Math.max(1, width - 2);
  const border = selected ? 'menu_heading' : 'menu_divider';
  const badgeText = badge ? ` ${badge} ` : '';
  const titleRoom = Math.max(1, inner - 4 - badgeText.length);
  const titleText = cut(title, titleRoom);
  const top = [
    seg('┌', border), seg(icon || '∙', tone || 'temple_of_ancestors'), seg(' '),
    seg(titleText, selected ? 'menu_selected' : 'menu_value'), seg(' '),
  ];
  top.push(seg('─'.repeat(Math.max(0, inner - rowLength(top) + 1 - badgeText.length)), border));
  if (badgeText) top.push(seg(badgeText, 'menu_muted'));
  top.push(seg('┐', border));
  const body = (rows || []).slice(0, 2).map((row) => [seg('│', border), seg(' '), ...fitRow(row, Math.max(0, inner - 2)), seg(' '), seg('│', border)]);
  while (body.length < 2) body.push([seg('│', border), seg(' '.repeat(inner)), seg('│', border)]);
  const floor = bottom
    ? [seg('└', border), seg('─', border), ...fitRow(bottom, Math.max(0, inner - 2)), seg('─', border), seg('┘', border)]
    : [seg('└', border), seg('─'.repeat(inner), border), seg('┘', border)];
  return [fitRow(top, width), ...body.map((row) => fitRow(row, width)), fitRow(floor, width)];
}

// The emblem of a mission inside a small frame (6 rows of EMBLEM_WIDTH + 2 cells).
function emblemBox(name) {
  const art = EMBLEMS[name] || EMBLEMS.peaks;
  const rows = [[seg(`┌${'─'.repeat(EMBLEM_WIDTH)}┐`, 'menu_divider')]];
  for (const line of art) {
    const cells = Array.from(line.padEnd(EMBLEM_WIDTH).slice(0, EMBLEM_WIDTH));
    rows.push([seg('│', 'menu_divider'), ...cells.map((char) => seg(char, EMBLEM_KEYS[char] || null)), seg('│', 'menu_divider')]);
  }
  rows.push([seg(`└${'─'.repeat(EMBLEM_WIDTH)}┘`, 'menu_divider')]);
  return rows;
}

module.exports = {
  EMBLEMS, EMBLEM_WIDTH, PHASE_KEYS, RECALL_KEY,
  seg, rowLength, fitRow, spreadRow, joinRows, rowToLine, cut, sectionRule, shareBar,
  phaseWidths, phaseIndex, phaseDone, markerColumn, phaseWords, phaseKey, tripBar, tripLabels, slotGauge, buildCard, emblemBox,
};
