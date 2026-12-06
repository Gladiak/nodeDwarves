'use strict';

// Hold marks shared by the site picker and the World map overview: a hold's footprint outline in its colour
// (hold_<n> keys) and its numbered badge with the name beside it. Pure, on rows of cells.

// One cell: a glyph in a foreground colour key on an optional background key (plain without colours).
function paint(colors, glyph, key, background = null) {
  if (!colors.enabled) return glyph;
  return `${(key && colors.map[key]) || ''}${(background && colors.map[background]) || ''}${glyph}${colors.reset}`;
}

const SINGLE_LINE = '─│┌┐└┘';
const DOUBLE_LINE = '═║╔╗╚╝';

// Draw the footprint outline of a site on the map cells, in a colour key (single lines, or `double`).
function holdOutline(cells, rect, key, colors, double = false) {
  const { left, right, top, bottom } = rect;
  const [horizontal, vertical, topLeft, topRight, bottomLeft, bottomRight] = Array.from(double ? DOUBLE_LINE : SINGLE_LINE);
  const set = (x, y, glyph) => {
    if (cells[y] && x >= 0 && x < cells[y].length) cells[y][x] = paint(colors, glyph, key);
  };
  for (let x = left + 1; x < right; x += 1) { set(x, top, horizontal); set(x, bottom, horizontal); }
  for (let y = top + 1; y < bottom; y += 1) { set(left, y, vertical); set(right, y, vertical); }
  set(left, top, topLeft); set(right, top, topRight); set(left, bottom, bottomLeft); set(right, bottom, bottomRight);
}

// Draw a hold badge (" 3 " on the hold's colour, its name after it when there is room) centred on a cell.
function holdBadge(cells, x, y, index, colors, name = '') {
  const row = cells[y];
  if (!row) return;
  const text = ` ${index + 1} `;
  const start = Math.max(0, Math.min(row.length - text.length, x - 1));
  Array.from(text).forEach((char, offset) => {
    row[start + offset] = paint(colors, char, 'hold_badge_text', `hold_${index + 1}_background`);
  });
  if (!name || start + text.length + name.length + 1 > row.length) return;
  Array.from(` ${name}`).forEach((char, offset) => {
    row[start + text.length + offset] = paint(colors, char, `hold_${index + 1}`);
  });
}

module.exports = { paint, holdBadge, holdOutline };
