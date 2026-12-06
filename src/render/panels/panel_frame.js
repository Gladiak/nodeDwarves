'use strict';

const { padRight } = require('../../utils');
const { dimCell } = require('../colors');

// In-game overlay panels share the start menu's look: a solid panel on a gold double border with
// centre ornaments, thin dividers, gold headings, keycap hints and a drop shadow over the map.
// Geometry is unchanged from the old pillar frame: the panel is innerWidth + 6 wide and content
// starts at column 4, so every builder's sizes and colour spans keep their meaning.
const CONTENT_START = 4;
const DIAMOND = '◆';
// Panel headings use the menu heading colour instead of the HUD header colour.
const HEADING_KEYS = new Set(['hud_header']);

// Frame rows around content lines ({ text, colorKey, spans, separator, hint }).
function buildFramedBox(lines, innerWidth, contentWidth) {
  const width = Math.max(8, Number(innerWidth || 0) + 6);
  const padWidth = Math.max(1, Number(contentWidth || innerWidth));
  const rightPad = Math.max(0, width - 1 - CONTENT_START - padWidth);
  const edge = (left, right) => {
    const chars = Array.from(left + '═'.repeat(width - 2) + right);
    if (width >= 9) {
      const middle = Math.floor(width / 2) - 1;
      chars[middle] = ' '; chars[middle + 1] = DIAMOND; chars[middle + 2] = ' ';
    }
    return chars.join('');
  };
  const body = (lines || []).map((line) => {
    if (line && line.separator) {
      return { kind: 'separator', text: `║ ${'─'.repeat(width - 4)} ║` };
    }
    let text = String((line && line.text) || '');
    let shift = 0;
    if (line && line.hint) {
      // Key hints are centred like the start menu's keycap row.
      const trimmed = text.trim();
      shift = Math.max(0, Math.floor((padWidth - trimmed.length) / 2));
      text = ' '.repeat(shift) + trimmed;
    }
    const spans = (Array.isArray(line && line.spans) ? line.spans : [])
      .filter((span) => span && span.colorKey)
      .map((span) => ({ start: Number(span.start || 0) + CONTENT_START + shift, end: Number(span.end || 0) + CONTENT_START + shift, colorKey: span.colorKey }));
    return {
      kind: line && line.hint ? 'hint' : 'body',
      text: `║   ${padRight(text, padWidth).slice(0, padWidth)}${' '.repeat(rightPad)}║`,
      colorKey: (line && line.colorKey) || null,
      colorStart: line && Number.isFinite(line.colorStart) ? Number(line.colorStart) + shift : CONTENT_START,
      colorEnd: line && Number.isFinite(line.colorEnd) ? Number(line.colorEnd) + shift : CONTENT_START + padWidth,
      spans,
    };
  });
  return [{ kind: 'top', text: edge('╔', '╗') }, ...body, { kind: 'bottom', text: edge('╚', '╝') }];
}

// Shadow strength over the map, from the start menu settings (bounded to [0, 1]).
function getShadowDim(config) {
  const value = config && config.startup && config.startup.menu && config.startup.menu.shadow_dim;
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.3;
}

// Colour key of one content cell: a span first, then the line's own colour, then panel text.
function contentKey(row, col) {
  for (const span of row.spans || []) {
    if (col >= span.start && col < span.end) return span.colorKey;
  }
  if (row.colorKey && col >= row.colorStart && col < row.colorEnd) return row.colorKey;
  return null;
}

// Cell roles of a hint row: [key] pairs become keycaps (brackets turn into padding), the rest muted.
function hintRoles(text) {
  const roles = new Array(text.length).fill('hint');
  const pattern = /\[([^\]]*)\]/g;
  let match;
  while ((match = pattern.exec(text))) {
    for (let index = match.index; index < match.index + match[0].length; index += 1) roles[index] = 'key';
  }
  return roles;
}

// Overlay a framed panel onto the grid, with its shadow on the map cells to the right and below.
function applyFramedPanel(grid, panel, colors, config) {
  if (!panel || !Array.isArray(panel.lines)) return;
  const enabled = Boolean(colors && colors.enabled !== false);
  const map = (colors && colors.map) || {};
  const reset = (colors && colors.reset) || '\x1b[0m';
  const background = map.menu_background || '';
  const paint = (char, key, backgroundKey) => {
    if (!enabled) return char;
    const resolved = key && HEADING_KEYS.has(key) ? 'menu_heading' : key;
    const foreground = map[resolved] || map.menu_text || '';
    return foreground + (backgroundKey ? map[backgroundKey] || background : background) + char + reset;
  };
  let width = 0;
  panel.lines.forEach((row, index) => {
    const y = panel.y + index;
    if (!grid[y]) return;
    const text = String(row.text || '');
    width = Math.max(width, text.length);
    const roles = row.kind === 'hint' ? hintRoles(text) : null;
    for (let col = 0; col < text.length; col += 1) {
      const x = panel.x + col;
      if (grid[y][x] === undefined) continue;
      let char = text[col];
      let cell;
      if (row.kind === 'top' || row.kind === 'bottom' || col === 0 || col === text.length - 1) cell = paint(char, 'menu_border');
      else if (row.kind === 'separator') cell = paint(char, 'menu_divider');
      else if (roles && col >= CONTENT_START) {
        if (roles[col] === 'key') {
          if (char === '[' || char === ']') char = ' ';
          cell = enabled ? paint(char, 'menu_key', 'menu_key_background') : text[col];
        } else cell = paint(char, 'menu_muted');
      } else {
        const key = col >= CONTENT_START ? contentKey(row, col) : null;
        // Spans coloured as keys are drawn as keycaps, like the hint row.
        if (key === 'menu_key' && enabled) cell = paint(char, 'menu_key', 'menu_key_background');
        // Spans coloured as the selection (a report tab) sit on the start menu's selection bar.
        else if (key === 'menu_selected' && enabled) cell = paint(char, 'menu_selected', 'menu_selected_background');
        else cell = paint(char, key);
      }
      grid[y][x] = cell;
    }
  });
  if (!enabled || !width) return;
  const dim = getShadowDim(config);
  const height = panel.lines.length;
  for (let y = panel.y + 1; y <= panel.y + height; y += 1) {
    const x = panel.x + width;
    if (grid[y] && grid[y][x] !== undefined) grid[y][x] = dimCell(grid[y][x], dim);
  }
  const bottom = grid[panel.y + height];
  if (bottom) {
    for (let x = panel.x + 1; x < panel.x + width; x += 1) if (bottom[x] !== undefined) bottom[x] = dimCell(bottom[x], dim);
  }
}

module.exports = { buildFramedBox, applyFramedPanel, getShadowDim, CONTENT_START };
