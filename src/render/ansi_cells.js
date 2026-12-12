'use strict';

// ANSI frames as cells (DESKTOP.md 4): the game's frames are text with SGR colour codes; the map export draws them
// as pictures and the desktop window as cells. One decoder serves both: colours from truecolour, xterm-256 and the
// 16 basic codes (the export's palette, the Catppuccin Macchiato theme's terminal colours), backgrounds, and
// the cell flags the window draws (bold, dim, italic, underline, reverse). Pure, no state.

// The 16 basic ANSI colours as the game's themes show them.
const ANSI_16_PALETTE = [
  [73, 77, 100],
  [237, 135, 150],
  [166, 218, 149],
  [238, 212, 159],
  [138, 173, 244],
  [245, 189, 230],
  [139, 213, 202],
  [165, 173, 203],
  [91, 96, 120],
  [236, 116, 134],
  [140, 207, 127],
  [225, 198, 130],
  [120, 161, 246],
  [242, 169, 221],
  [99, 203, 192],
  [184, 192, 224],
];

// Function: parseAnsiLines.
function parseAnsiLines(lines, options) {
  const rows = [];
  const defaultColor = options.defaultColor;
  for (const line of lines) {
    const row = [];
    let style = { color: defaultColor, background: null };
    let index = 0;
    while (index < line.length) {
      const codePoint = line.codePointAt(index);
      const char = String.fromCodePoint(codePoint);
      if (char === '\x1b' && line[index + 1] === '[') {
        const end = line.indexOf('m', index + 2);
        if (end !== -1) {
          const sequence = line.slice(index + 2, end);
          style = applySgr(sequence, style, defaultColor);
          index = end + 1;
          continue;
        }
      }
      row.push({ char, color: style.color, background: style.background });
      index += char.length;
    }
    while (row.length < options.width) {
      row.push({ char: ' ', color: defaultColor, background: null });
    }
    if (row.length > options.width) {
      rows.push(row.slice(0, options.width));
    } else {
      rows.push(row);
    }
  }
  return rows;
}

// Function: applySgr. Foreground and background colours of one SGR sequence ({ color, background }).
function applySgr(sequence, current, defaultColor) {
  if (!sequence) {
    return { color: defaultColor, background: null };
  }
  const codes = sequence
    .split(';')
    .map((value) => Number(value))
    .filter(Number.isFinite);
  if (codes.length === 0) {
    return { color: defaultColor, background: null };
  }
  let color = current.color;
  let background = current.background;
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i];
    if (code === 0) {
      color = defaultColor;
      background = null;
      continue;
    }
    if (code === 39) {
      color = defaultColor;
      continue;
    }
    if (code === 49) {
      background = null;
      continue;
    }
    if ((code === 38 || code === 48) && i + 1 < codes.length) {
      const mode = codes[i + 1];
      let picked = null;
      if (mode === 2 && i + 4 < codes.length) {
        picked = rgbColor(codes[i + 2], codes[i + 3], codes[i + 4]);
        i += 4;
      } else if (mode === 5 && i + 2 < codes.length) {
        picked = xtermColor(codes[i + 2]);
        i += 2;
      }
      if (picked) {
        if (code === 38) color = picked;
        else background = picked;
      }
      continue;
    }
    if (code >= 30 && code <= 37) {
      color = xtermColor(code - 30);
      continue;
    }
    if (code >= 90 && code <= 97) {
      color = xtermColor(code - 90 + 8);
      continue;
    }
    if (code >= 40 && code <= 47) {
      background = xtermColor(code - 40);
      continue;
    }
    if (code >= 100 && code <= 107) {
      background = xtermColor(code - 100 + 8);
    }
  }
  return { color, background };
}

// Function: rgbColor.
function rgbColor(r, g, b) {
  const clamped = (value) => Math.max(0, Math.min(255, Number(value || 0)));
  const red = clamped(r);
  const green = clamped(g);
  const blue = clamped(b);
  return { r: red, g: green, b: blue, css: `rgb(${red}, ${green}, ${blue})` };
}

// Function: xtermColor.
function xtermColor(code) {
  if (code < 0) {
    return rgbColor(255, 255, 255);
  }
  if (code < 16) {
    const entry = ANSI_16_PALETTE[code] || ANSI_16_PALETTE[7];
    return rgbColor(entry[0], entry[1], entry[2]);
  }
  if (code >= 16 && code <= 231) {
    const index = code - 16;
    const r = Math.floor(index / 36);
    const g = Math.floor((index % 36) / 6);
    const b = index % 6;
    const steps = [0, 95, 135, 175, 215, 255];
    return rgbColor(steps[r], steps[g], steps[b]);
  }
  if (code >= 232 && code <= 255) {
    const level = 8 + (code - 232) * 10;
    return rgbColor(level, level, level);
  }
  return rgbColor(255, 255, 255);
}

// Cell flags (one byte per cell in the window's frames).
const FLAG_BOLD = 1;
const FLAG_DIM = 2;
const FLAG_ITALIC = 4;
const FLAG_UNDERLINE = 8;
const FLAG_REVERSE = 16;
// A cell nothing drew on, in a layer drawn over another (the desktop window's interface layer, DESKTOP.md 4).
const FLAG_TRANSPARENT = 32;

// The interface layer's empty cell (DESKTOP.md step 5): concealed (SGR 8, which the game never writes otherwise), so
// it reads as transparent, with a white foreground that a panel's drop shadow darkens like any colour (`dimCell`):
// its foreground then says how much the map under it is darkened (white not at all). Never sent to a terminal.
const TRANSPARENT_CELL = '\x1b[8;38;2;255;255;255m \x1b[0m';
const TRANSPARENT_PREFIX = '\x1b[8;38;2;';

// An opaque colour packed in one 32-bit number whose bytes, on a little-endian machine (every machine the window runs
// on), read red, green, blue and alpha 255, so a Uint32Array of colours is an RGBA8 texture as it stands; 0 (alpha 0)
// means the default colour.
function packRgb(r, g, b) {
  return ((r & 255) | ((g & 255) << 8) | ((b & 255) << 16) | (255 << 24)) >>> 0;
}

// The packed colour of an xterm-256 index (the basic 16 from the theme palette).
function packXterm(code) {
  const color = xtermColor(code);
  return packRgb(color.r, color.g, color.b);
}

// A fresh SGR style: default colours, no flags.
function plainStyle() {
  return { fg: 0, bg: 0, flags: 0 };
}

// Apply one SGR parameter list (the text between `ESC [` and `m`) to a style, in place; returns the style.
function applySgrStyle(sequence, style) {
  if (!sequence) {
    style.fg = 0; style.bg = 0; style.flags = 0;
    return style;
  }
  const codes = sequence.split(';');
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i] === '' ? 0 : Number(codes[i]);
    if (code === 0) { style.fg = 0; style.bg = 0; style.flags = 0; continue; }
    if (code === 38 || code === 48) {
      const mode = Number(codes[i + 1]);
      let picked = null;
      if (mode === 2 && i + 4 < codes.length) {
        picked = packRgb(Math.min(255, Number(codes[i + 2]) || 0), Math.min(255, Number(codes[i + 3]) || 0), Math.min(255, Number(codes[i + 4]) || 0));
        i += 4;
      } else if (mode === 5 && i + 2 < codes.length) {
        picked = packXterm(Number(codes[i + 2]));
        i += 2;
      } else i = codes.length;
      if (picked !== null) {
        if (code === 38) style.fg = picked;
        else style.bg = picked;
      }
      continue;
    }
    if (code === 1) style.flags |= FLAG_BOLD;
    else if (code === 2) style.flags |= FLAG_DIM;
    else if (code === 3) style.flags |= FLAG_ITALIC;
    else if (code === 4) style.flags |= FLAG_UNDERLINE;
    else if (code === 7) style.flags |= FLAG_REVERSE;
    else if (code === 8) style.flags |= FLAG_TRANSPARENT;
    else if (code === 22) style.flags &= ~(FLAG_BOLD | FLAG_DIM);
    else if (code === 23) style.flags &= ~FLAG_ITALIC;
    else if (code === 24) style.flags &= ~FLAG_UNDERLINE;
    else if (code === 27) style.flags &= ~FLAG_REVERSE;
    else if (code === 28) style.flags &= ~FLAG_TRANSPARENT;
    else if (code === 39) style.fg = 0;
    else if (code === 49) style.bg = 0;
    else if (code >= 30 && code <= 37) style.fg = packXterm(code - 30);
    else if (code >= 90 && code <= 97) style.fg = packXterm(code - 90 + 8);
    else if (code >= 40 && code <= 47) style.bg = packXterm(code - 40);
    else if (code >= 100 && code <= 107) style.bg = packXterm(code - 100 + 8);
  }
  return style;
}

module.exports = {
  ANSI_16_PALETTE,
  parseAnsiLines,
  applySgr,
  rgbColor,
  xtermColor,
  FLAG_BOLD,
  FLAG_DIM,
  FLAG_ITALIC,
  FLAG_UNDERLINE,
  FLAG_REVERSE,
  FLAG_TRANSPARENT,
  TRANSPARENT_CELL,
  TRANSPARENT_PREFIX,
  packRgb,
  packXterm,
  plainStyle,
  applySgrStyle,
};
