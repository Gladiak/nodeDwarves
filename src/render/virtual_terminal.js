'use strict';

const { plainStyle, applySgrStyle } = require('./ansi_cells');

// A virtual terminal (DESKTOP.md step 2): the screen a real terminal would show after the game's output, kept as
// cells (a code point, a packed foreground and background, flags) instead of pixels. It understands what the game
// writes: text, newlines, SGR colours, cursor positioning (`ESC [ row ; col H`), clearing (`ESC [ 2 J`, `ESC [ K`)
// and the private modes it toggles (the cursor, the alternate screen), which change nothing it keeps. Lines wrap
// as an xterm's do (a line exactly as wide as the screen leaves the cursor on it until the next character), and a
// newline at the bottom scrolls. Every character is one cell wide; zero-width marks (variation selectors, joiners)
// are dropped. Pure: no timers, no streams.

// Code points that take no cell of their own.
function isZeroWidth(code) {
  return (code >= 0x200b && code <= 0x200f) || (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0x0300 && code <= 0x036f)
    || code === 0x20e3 || (code >= 0xe0100 && code <= 0xe01ef);
}

// A virtual terminal of `columns` x `rows` cells.
function createVirtualTerminal(columns, rows) {
  const vt = {
    columns: 0,
    rows: 0,
    glyphs: null,
    fg: null,
    bg: null,
    flags: null,
    x: 0,
    y: 0,
    pendingWrap: false,
    style: plainStyle(),
    // A sequence cut between two writes, completed by the next one.
    carry: '',
    // Bumped by every change, so a host sends a frame only when the screen changed.
    version: 0,
  };
  resizeVirtualTerminal(vt, columns, rows);
  return vt;
}

// Resize, keeping what fits; new cells are blank.
function resizeVirtualTerminal(vt, columns, rows) {
  const width = Math.max(1, Math.floor(columns));
  const height = Math.max(1, Math.floor(rows));
  const glyphs = new Uint32Array(width * height).fill(32);
  const fg = new Uint32Array(width * height);
  const bg = new Uint32Array(width * height);
  const flags = new Uint8Array(width * height);
  if (vt.glyphs) {
    for (let y = 0; y < Math.min(height, vt.rows); y += 1) {
      for (let x = 0; x < Math.min(width, vt.columns); x += 1) {
        const from = y * vt.columns + x;
        const to = y * width + x;
        glyphs[to] = vt.glyphs[from]; fg[to] = vt.fg[from]; bg[to] = vt.bg[from]; flags[to] = vt.flags[from];
      }
    }
  }
  Object.assign(vt, { columns: width, rows: height, glyphs, fg, bg, flags });
  vt.x = Math.min(vt.x, width - 1);
  vt.y = Math.min(vt.y, height - 1);
  vt.pendingWrap = false;
  vt.version += 1;
}

// Blank cells [from, to) in the current background, as a terminal erases.
function eraseRange(vt, from, to) {
  vt.glyphs.fill(32, from, to);
  vt.fg.fill(0, from, to);
  vt.bg.fill(vt.style.bg, from, to);
  vt.flags.fill(0, from, to);
}

// Move every row up one, the bottom row blank.
function scrollUp(vt) {
  const width = vt.columns;
  vt.glyphs.copyWithin(0, width);
  vt.fg.copyWithin(0, width);
  vt.bg.copyWithin(0, width);
  vt.flags.copyWithin(0, width);
  eraseRange(vt, (vt.rows - 1) * width, vt.rows * width);
}

// Down one line (scrolling at the bottom), back to the first column when `home`.
function lineFeed(vt, home) {
  vt.pendingWrap = false;
  if (home) vt.x = 0;
  if (vt.y + 1 >= vt.rows) scrollUp(vt);
  else vt.y += 1;
}

// Put one printable character at the cursor.
function putChar(vt, code) {
  if (vt.pendingWrap) lineFeed(vt, true);
  const index = vt.y * vt.columns + vt.x;
  vt.glyphs[index] = code;
  vt.fg[index] = vt.style.fg;
  vt.bg[index] = vt.style.bg;
  vt.flags[index] = vt.style.flags;
  if (vt.x + 1 >= vt.columns) vt.pendingWrap = true;
  else vt.x += 1;
}

// One control sequence `ESC [ params final`.
function applyCsi(vt, params, final) {
  const privateMode = params.startsWith('?');
  const numbers = (privateMode ? params.slice(1) : params).split(';').map((value) => (value === '' ? NaN : Number(value)));
  const first = Number.isFinite(numbers[0]) ? numbers[0] : null;
  if (privateMode) {
    // The alternate screen starts blank; the cursor's visibility and other modes are not drawn.
    if (first === 1049 || first === 47 || first === 1047) {
      eraseRange(vt, 0, vt.columns * vt.rows);
      vt.x = 0; vt.y = 0; vt.pendingWrap = false;
    }
    return;
  }
  if (final === 'm') { applySgrStyle(params, vt.style); return; }
  vt.pendingWrap = false;
  if (final === 'H' || final === 'f') {
    const row = Number.isFinite(numbers[0]) ? numbers[0] : 1;
    const col = Number.isFinite(numbers[1]) ? numbers[1] : 1;
    vt.y = Math.max(0, Math.min(vt.rows - 1, row - 1));
    vt.x = Math.max(0, Math.min(vt.columns - 1, col - 1));
    return;
  }
  const count = Math.max(1, first || 1);
  if (final === 'A') vt.y = Math.max(0, vt.y - count);
  else if (final === 'B') vt.y = Math.min(vt.rows - 1, vt.y + count);
  else if (final === 'C') vt.x = Math.min(vt.columns - 1, vt.x + count);
  else if (final === 'D') vt.x = Math.max(0, vt.x - count);
  else if (final === 'G') vt.x = Math.max(0, Math.min(vt.columns - 1, count - 1));
  else if (final === 'J') {
    const here = vt.y * vt.columns + vt.x;
    if (first === 2 || first === 3) eraseRange(vt, 0, vt.columns * vt.rows);
    else if (first === 1) eraseRange(vt, 0, here + 1);
    else eraseRange(vt, here, vt.columns * vt.rows);
  } else if (final === 'K') {
    const start = vt.y * vt.columns;
    if (first === 2) eraseRange(vt, start, start + vt.columns);
    else if (first === 1) eraseRange(vt, start, start + vt.x + 1);
    else eraseRange(vt, start + vt.x, start + vt.columns);
  }
}

// Feed output to the terminal, as a real one reads it.
function writeVirtualTerminal(vt, chunk) {
  const text = vt.carry + String(chunk);
  vt.carry = '';
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index);
    if (code === 0x1b) {
      const next = text[index + 1];
      if (next === undefined) { vt.carry = text.slice(index); break; }
      if (next === '[') {
        let end = index + 2;
        while (end < text.length && !(text.charCodeAt(end) >= 0x40 && text.charCodeAt(end) <= 0x7e)) end += 1;
        if (end >= text.length) { vt.carry = text.slice(index); break; }
        applyCsi(vt, text.slice(index + 2, end), text[end]);
        index = end + 1;
        continue;
      }
      // Other escapes (a character set, a keypad mode) are two characters long and draw nothing.
      index += 2;
      continue;
    }
    if (code === 10) lineFeed(vt, true);
    else if (code === 13) { vt.x = 0; vt.pendingWrap = false; }
    else if (code === 8) { vt.x = Math.max(0, vt.x - 1); vt.pendingWrap = false; }
    else if (code === 9) vt.x = Math.min(vt.columns - 1, (Math.floor(vt.x / 8) + 1) * 8);
    else if (code >= 32 && code !== 127 && !isZeroWidth(code)) putChar(vt, code);
    index += code > 0xffff ? 2 : 1;
  }
  vt.version += 1;
  return vt;
}

// Copy a screen's cells ({ width, height, glyphs, fg, bg, flags }, `src/render/screen.js`) to the top-left corner,
// as if the terminal had read the text they stand for (DESKTOP.md step 4: the window no longer reads it).
function blitVirtualTerminal(vt, cells) {
  const width = Math.min(vt.columns, cells.width);
  const height = Math.min(vt.rows, cells.height);
  for (let y = 0; y < height; y += 1) {
    const from = y * cells.width;
    const to = y * vt.columns;
    vt.glyphs.set(cells.glyphs.subarray(from, from + width), to);
    vt.fg.set(cells.fg.subarray(from, from + width), to);
    vt.bg.set(cells.bg.subarray(from, from + width), to);
    vt.flags.set(cells.flags.subarray(from, from + width), to);
  }
  vt.version += 1;
  return vt;
}

// The screen as text lines (no colours), for tests and diagnostics.
function virtualTerminalText(vt) {
  const lines = [];
  for (let y = 0; y < vt.rows; y += 1) {
    let line = '';
    for (let x = 0; x < vt.columns; x += 1) line += String.fromCodePoint(vt.glyphs[y * vt.columns + x]);
    lines.push(line);
  }
  return lines;
}

module.exports = { createVirtualTerminal, resizeVirtualTerminal, writeVirtualTerminal, blitVirtualTerminal, virtualTerminalText };
