'use strict';

// Drawing pieces of the Seven Kingdoms panels (the World map market and world report): rows made of coloured
// segments, bars, numbered hold badges, bordered cards laid out in columns, and the panel itself in the start
// menu's look (gold double border with its centre ornament, a tab bar, a scrolled body with a scrollbar and a
// drop shadow over the dimmed map). Colour keys only, from the active theme; pure, never Math.random.

const { dimCell } = require('../colors');
const { getShadowDim } = require('../panels/panel_frame');

const length = (text) => Array.from(String(text)).length;

// One run of text in a foreground colour key on an optional background key.
function seg(text, key = null, bg = null) {
  return { text: String(text), key, bg };
}

function rowLength(row) {
  return row.reduce((sum, part) => sum + length(part.text), 0);
}

// A row cut to `width` cells (an ellipsis marks the cut) and padded with blanks.
function fitRow(row, width) {
  const out = [];
  let room = Math.max(0, width);
  const total = rowLength(row);
  for (const part of row) {
    if (room <= 0) break;
    const chars = Array.from(part.text);
    if (chars.length <= room && (total <= width || chars.length < room)) {
      out.push(part);
      room -= chars.length;
      continue;
    }
    const kept = chars.slice(0, Math.max(0, room - 1)).join('');
    out.push({ ...part, text: `${kept}…` });
    room = 0;
  }
  if (room > 0) out.push(seg(' '.repeat(room)));
  return out;
}

// Text wrapped at spaces into rows `width` cells wide, in one colour key.
function wrapRows(text, width, key = null) {
  const rows = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (line && length(line) + 1 + length(word) > width) { rows.push([seg(line, key)]); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) rows.push([seg(line, key)]);
  return rows;
}

// Rows side by side: each block `widths[i]` wide, `gap` blanks between them, as tall as the tallest.
function besideRows(blocks, widths, gap = 2) {
  const height = Math.max(0, ...blocks.map((rows) => rows.length));
  return Array.from({ length: height }, (_, y) => blocks.flatMap((rows, index) => [
    ...(index ? [seg(' '.repeat(gap))] : []),
    ...fitRow(rows[y] || [], widths[index]),
  ]));
}

// Column count and widths of a grid of items at least `minWidth` wide (at most `maxColumns`).
function gridColumns(width, minWidth, gap = 2, maxColumns = 3) {
  const columns = Math.max(1, Math.min(maxColumns, Math.floor((width + gap) / (minWidth + gap))));
  const base = Math.floor((width - gap * (columns - 1)) / columns);
  return { columns, widths: Array.from({ length: columns }, () => base) };
}

// Items built at a width (`build(item, width)` returns rows) laid out in a grid; returns the rows and the
// first row of every item, so a selection can be scrolled into view.
function gridRows(items, width, minWidth, build, { gap = 2, maxColumns = 3, rowGap = 0 } = {}) {
  const { columns, widths } = gridColumns(width, minWidth, gap, maxColumns);
  const rows = [];
  const starts = [];
  for (let index = 0; index < items.length; index += columns) {
    const line = items.slice(index, index + columns);
    if (index && rowGap) for (let gapRow = 0; gapRow < rowGap; gapRow += 1) rows.push([]);
    line.forEach(() => starts.push(rows.length));
    const blocks = line.map((item, offset) => build(item, widths[offset], index + offset));
    rows.push(...besideRows(blocks, widths, gap));
  }
  return { rows, starts, columns };
}

// A bar `width` cells long filled to `ratio` in `key`, the rest dotted in `emptyKey`.
function bar(width, ratio, key, emptyKey = 'menu_divider', full = '█', empty = '░') {
  const filled = Math.max(0, Math.min(width, Math.round(Math.max(0, Math.min(1, ratio)) * width)));
  const parts = [];
  if (filled) parts.push(seg(full.repeat(filled), key));
  if (width - filled) parts.push(seg(empty.repeat(width - filled), emptyKey));
  return parts;
}

// A hold's numbered badge (" 3 " on its colour) and, when given, its name in the hold's colour.
function badge(index, name = '', nameWidth = 0) {
  const parts = [seg(` ${index + 1} `, 'hold_badge_text', `hold_${index + 1}_background`)];
  if (name || nameWidth) {
    const shown = nameWidth ? fitRow([seg(name)], nameWidth)[0].text : name;
    parts.push(seg(` ${shown}`, `hold_${index + 1}`));
    if (nameWidth && length(shown) < nameWidth) parts.push(seg(' '.repeat(nameWidth - length(shown))));
  }
  return parts;
}

// A section rule: a heading in the menu's gold, then a thin line to the width.
function rule(title, width) {
  const head = ` ${title} `;
  return [seg('─', 'menu_divider'), seg(head, 'menu_heading'),
    seg('─'.repeat(Math.max(0, width - 1 - length(head))), 'menu_divider')];
}

// A bordered card `width` wide: the title (segments) in the top border, the rows inside; a double border
// in gold when `selected`, else thin lines in the divider colour.
function card(title, rows, width, { selected = false, borderKey = null } = {}) {
  const lines = selected ? '═║╔╗╚╝' : '─│┌┐└┘';
  const [horizontal, vertical, topLeft, topRight, bottomLeft, bottomRight] = Array.from(lines);
  const key = borderKey || (selected ? 'menu_heading' : 'menu_divider');
  const inner = Math.max(1, width - 4);
  const head = fitRow(title, Math.max(0, Math.min(rowLength(title), width - 5)));
  const top = [seg(`${topLeft}${horizontal}`, key), seg(' '), ...head, seg(' '),
    seg(horizontal.repeat(Math.max(0, width - 5 - rowLength(head))), key), seg(topRight, key)];
  const body = rows.map((row) => [seg(`${vertical} `, key), ...fitRow(row, inner), seg(` ${vertical}`, key)]);
  return [top, ...body, [seg(`${bottomLeft}${horizontal.repeat(Math.max(0, width - 2))}${bottomRight}`, key)]];
}

// A small tile: a label in its top border, a big value and a detail line.
function tile(label, value, detail, width, valueKey = 'menu_heading') {
  return card([seg(label, 'menu_muted')], [[...value.map((part) => ({ ...part, key: part.key || valueKey }))], detail], width);
}

// One painted cell (plain without colours).
function paintCell(colors, glyph, key, bg) {
  if (!colors.enabled) return glyph;
  const map = colors.map || {};
  return `${map[key || 'menu_text'] || map.menu_text || ''}${map[bg || 'menu_background'] || ''}${glyph}${colors.reset}`;
}

// Write a row of segments into a row of cells from column `x`, at most `width` cells.
function writeRow(target, x, row, width, colors) {
  let column = x;
  for (const part of fitRow(row, width)) {
    for (const char of Array.from(part.text)) {
      if (column >= x + width || column >= target.length) return;
      target[column] = paintCell(colors, char, part.key, part.bg);
      column += 1;
    }
  }
}

// The place of a panel on a map of this size: one column of margin each side and the shadow below and to
// the right when there is room, else the whole map.
function panelRect(mapWidth, mapHeight) {
  const roomy = mapWidth >= 50 && mapHeight >= 14;
  return roomy ? { left: 1, top: 0, width: mapWidth - 3, height: mapHeight - 1 }
    : { left: 0, top: 0, width: mapWidth, height: mapHeight };
}

// Rows of the body that fit under the border, tabs and header of a panel `height` tall.
function bodyHeight(height, { tabs = null, header = [] } = {}) {
  return Math.max(1, height - 2 - (tabs ? 1 : 0) - header.length - 1);
}

// The tab bar: every tab name, the selected one on the menu's selection bar.
function tabRow(tabs, selected) {
  const parts = [];
  tabs.forEach((name, index) => {
    if (index) parts.push(seg(' '));
    parts.push(index === selected ? seg(` ${name} `, 'menu_selected', 'menu_selected_background') : seg(` ${name} `, 'menu_muted'));
  });
  return parts;
}

// Draw a panel over the map cells (dimmed by `startup.menu.background_dim`): `panel` = { title, tabs,
// selectedTab, header (rows), body (rows), scroll }. The body scrolls under the header, with a scrollbar
// when it is longer than the room. Returns the scroll used and its limit.
function drawPanel(cells, panel, colors, config) {
  if (!cells.length) return { scroll: 0, maxScroll: 0 };
  const mapWidth = cells[0].length;
  const mapHeight = cells.length;
  const dim = Number(config.startup?.menu?.background_dim ?? 0.5);
  if (colors.enabled) for (const row of cells) row.forEach((cell, x) => { row[x] = dimCell(cell, dim); });
  const rect = panelRect(mapWidth, mapHeight);
  const { left, top, width, height } = rect;
  const header = panel.header || [];
  const room = bodyHeight(height, panel);
  const body = panel.body || [];
  const maxScroll = Math.max(0, body.length - room);
  const scroll = Math.max(0, Math.min(maxScroll, Math.trunc(Number(panel.scroll) || 0)));
  const inner = width - 4;
  const scrollbar = maxScroll > 0;
  const fill = (y) => { for (let x = left; x < left + width; x += 1) cells[y][x] = paintCell(colors, ' '); };
  const edge = (y, leftGlyph, rightGlyph, title) => {
    if (!cells[y]) return;
    const chars = Array.from(`${leftGlyph}${'═'.repeat(width - 2)}${rightGlyph}`);
    const label = title ? Array.from(` ◆ ${title} ◆ `) : [];
    const start = Math.max(1, Math.floor((width - label.length) / 2));
    for (let x = 0; x < width; x += 1) {
      const inLabel = label.length && x >= start && x < start + label.length && x < width - 1;
      const glyph = inLabel ? label[x - start] : chars[x];
      const key = inLabel && glyph !== '◆' && glyph !== ' ' ? 'menu_heading' : 'menu_border';
      cells[y][left + x] = paintCell(colors, glyph, key);
    }
  };
  const content = (y, row, rowWidth = inner) => {
    if (!cells[y]) return;
    fill(y);
    cells[y][left] = paintCell(colors, '║', 'menu_border');
    cells[y][left + width - 1] = paintCell(colors, '║', 'menu_border');
    if (row) writeRow(cells[y], left + 2, row, rowWidth, colors);
  };
  let y = top;
  edge(y, '╔', '╗', panel.title);
  y += 1;
  if (panel.tabs) { content(y, tabRow(panel.tabs, panel.selectedTab || 0)); y += 1; }
  for (const row of header) { content(y, row); y += 1; }
  content(y, [seg('─'.repeat(inner), 'menu_divider')]);
  y += 1;
  const thumb = scrollbar ? Math.max(1, Math.round((room * room) / body.length)) : 0;
  const thumbStart = scrollbar ? Math.round(((room - thumb) * scroll) / maxScroll) : 0;
  for (let index = 0; index < room; index += 1) {
    content(y, body[scroll + index] || null, scrollbar ? inner - 2 : inner);
    if (scrollbar && cells[y]) {
      const onThumb = index >= thumbStart && index < thumbStart + thumb;
      cells[y][left + width - 3] = paintCell(colors, onThumb ? '█' : '│', onThumb ? 'menu_heading' : 'menu_divider');
    }
    y += 1;
  }
  edge(y, '╚', '╝', '');
  if (colors.enabled && left + width < mapWidth && top + height < mapHeight) {
    const shadow = getShadowDim(config);
    for (let row = top + 1; row <= top + height; row += 1) cells[row][left + width] = dimCell(cells[row][left + width], shadow);
    for (let x = left + 1; x <= left + width; x += 1) cells[top + height][x] = dimCell(cells[top + height][x], shadow);
  }
  return { scroll, maxScroll, room };
}

module.exports = {
  badge, bar, besideRows, bodyHeight, card, drawPanel, fitRow, gridColumns, gridRows, paintCell, panelRect, rowLength,
  rule, seg, tabRow, tile, wrapRows,
};
