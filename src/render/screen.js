'use strict';

const { plainStyle, applySgrStyle, TRANSPARENT_CELL, TRANSPARENT_PREFIX } = require('./ansi_cells');
const { dimCell } = require('./colors');

// A frame as a screen of cells (DESKTOP.md step 4): the renderer's lines kept as they were built, so the terminal
// gets exactly the text it always got (`toAnsi()`), and the desktop window gets cells without reading that text
// (`toCells()`). A line is either whole text (the frame's top edge, the key bar, header and footer lines) or a row
// of cell strings (the map grid with its two border cells): each cell string is one glyph wrapped in its own SGR
// codes, so each distinct string is decoded once and remembered (a frame holds about 11,000 cells and a few
// thousand distinct ones). Decoding follows a terminal exactly: SGR state carries from one cell to the next, and a
// cell that does not start from the plain style is decoded on its own. Pure apart from the decoding memo.

// Distinct cell strings remembered; the memo is emptied when it grows past this.
const MEMO_LIMIT = 65536;
const memo = new Map();

// Decode `text` from `style` (changed in place): its glyphs as [code point, fg, bg, flags] entries.
function decodeText(text, style) {
  const glyphs = [];
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index);
    if (code === 0x1b && text[index + 1] === '[') {
      let end = index + 2;
      while (end < text.length && !(text.charCodeAt(end) >= 0x40 && text.charCodeAt(end) <= 0x7e)) end += 1;
      if (text[end] === 'm') applySgrStyle(text.slice(index + 2, end), style);
      index = end + 1;
      continue;
    }
    if (code >= 32 && code !== 127 && !(code >= 0xfe00 && code <= 0xfe0f) && !(code >= 0x200b && code <= 0x200f)) {
      glyphs.push([code, style.fg, style.bg, style.flags]);
    }
    index += code > 0xffff ? 2 : 1;
  }
  return glyphs;
}

// One cell string decoded from the plain style: its glyphs and the style it leaves behind (memoized).
function decodeCell(cell) {
  let entry = memo.get(cell);
  if (entry) return entry;
  const style = plainStyle();
  const glyphs = decodeText(cell, style);
  entry = { glyphs, after: style, plain: style.fg === 0 && style.bg === 0 && style.flags === 0 };
  if (memo.size >= MEMO_LIMIT) memo.clear();
  memo.set(cell, entry);
  return entry;
}

// A screen of `width` columns whose lines are { text } or { left, cells, right }.
function createScreen(width, lines) {
  const screen = {
    width,
    height: lines.length,
    lines,
    toAnsi() {
      let out = '';
      for (let y = 0; y < lines.length; y += 1) {
        const line = lines[y];
        out += line.text !== undefined ? line.text : `${line.left || ''}${line.cells.join('')}${line.right || ''}`;
        out += '\n';
      }
      return out;
    },
    // The screen as typed arrays (code points, packed foreground and background, flags), `width` x `height`;
    // cells nothing was written to are blank.
    toCells() {
      const count = width * lines.length;
      const glyphs = new Uint32Array(count).fill(32);
      const fg = new Uint32Array(count);
      const bg = new Uint32Array(count);
      const flags = new Uint8Array(count);
      let style = plainStyle();
      for (let y = 0; y < lines.length; y += 1) {
        let x = 0;
        const put = (entries) => {
          for (const [code, f, b, fl] of entries) {
            if (x < width) {
              const at = y * width + x;
              glyphs[at] = code; fg[at] = f; bg[at] = b; flags[at] = fl;
            }
            x += 1;
          }
        };
        const putText = (text) => put(decodeText(text, style));
        const line = lines[y];
        if (line.text !== undefined) {
          putText(line.text);
          continue;
        }
        if (line.left) putText(line.left);
        for (const cell of line.cells) {
          const plainBefore = style.fg === 0 && style.bg === 0 && style.flags === 0;
          if (!plainBefore) {
            putText(cell);
            continue;
          }
          const entry = decodeCell(cell);
          put(entry.glyphs);
          if (!entry.plain) style = { ...entry.after };
        }
        if (line.right) putText(line.right);
      }
      return { width, height: lines.length, glyphs, fg, bg, flags };
    },
  };
  return screen;
}

// Lay the interface layer's grid over the map layer's (DESKTOP.md step 5), in place: a transparent cell takes the
// map cell under it, darkened by `dimCell(cell, dim)` once for every shadow that fell on it (its foreground, white
// when untouched, went through the same darkening, so it says how many); any other cell stays. The terminal's frame
// is the result, byte for byte what drawing the panels straight onto the map gave.
function composeLayers(uiGrid, mapGrid, dim) {
  for (let y = 0; y < uiGrid.length; y += 1) {
    const row = uiGrid[y];
    const under = mapGrid[y] || [];
    for (let x = 0; x < row.length; x += 1) {
      const cell = row[x];
      if (cell === TRANSPARENT_CELL) row[x] = under[x];
      else if (typeof cell === 'string' && cell.startsWith(TRANSPARENT_PREFIX)) row[x] = shadeCell(under[x], cell, dim);
    }
  }
  return uiGrid;
}

// The map cell under a darkened transparent cell, darkened as many times as the transparent cell was.
function shadeCell(mapCell, shade, dim) {
  const level = Number(shade.slice(TRANSPARENT_PREFIX.length).split(/[;m]/)[0]);
  let value = 255;
  let out = mapCell;
  for (let guard = 0; guard < 16 && value > level; guard += 1) {
    out = dimCell(out, dim);
    value = Math.max(0, Math.min(255, Math.round(value * dim)));
  }
  return out;
}

module.exports = { createScreen, decodeText, composeLayers };
