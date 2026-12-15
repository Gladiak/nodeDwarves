'use strict';

// Context key bar drawn into the bottom edge of the map frame: the keys that do something right now
// (on the map, or in the open report, event log, inspect, legend, League or Guild panel) as keycaps, most useful
// first and fitted to the width, with a PAUSED badge on the right while the game stands still. It lives in
// the frame's own border row, so the map keeps every cell. Read-only: no RNG, no state writes.

const { t } = require('../../i18n');

const SEPARATOR = '  ';

// Whether a UI overlay is open.
function isOpen(ui, key) {
  return Boolean(ui && ui[key] && ui[key].open);
}

// Key bar settings (display.key_bar).
function getKeyBarSettings(config) {
  const raw = (config && config.display && config.display.key_bar) || {};
  return { enabled: raw.enabled !== false };
}

// The keys that matter now, most useful first: [key, label] pairs, labels in `options.config`'s language.
function resolveKeyBarKeys(state, options = {}) {
  return resolveKeyIds(state, options).map(([key, id, params]) => [key, t(options.config, `hud.keys.${id}`, params || null)]);
}

// The keys the wheel sends over the open panel (DESKTOP.md step 7): up and down where the panel scrolls or selects with
// the up and down arrows (Colony Report, Event Log, Explorers' Guild, trade), the page keys in the legend; null otherwise.
function panelWheelKeys(state) {
  const ui = (state && state.ui) || {};
  if (ui.transition && ui.transition.active) return null;
  if (isOpen(ui, 'telemetryPanel') || isOpen(ui, 'guildPanel') || isOpen(ui, 'tradePanel')) return { up: '\x1b[A', down: '\x1b[B' };
  // The Event Log's up arrow goes to older entries, further down its list: the wheel turned down.
  if (isOpen(ui, 'eventLog')) return { up: '\x1b[B', down: '\x1b[A' };
  if (isOpen(ui, 'legend')) return { up: '\x1b[D', down: '\x1b[C' };
  return null;
}

// The keys that matter now as [key, label id, params] triples.
function resolveKeyIds(state, options) {
  const ui = (state && state.ui) || {};
  if (ui.transition && ui.transition.active) return [];
  if (isOpen(ui, 'telemetryPanel')) {
    return options.reportScrolls === false ? [['←→', 'pages'], ['h', 'close']] : [['←→', 'pages'], ['↑↓', 'scroll'], ['h', 'close']];
  }
  if (isOpen(ui, 'eventLog')) return [['↑↓', 'scroll'], ['←→', 'filter'], ['Enter', 'show_on_map'], ['e', 'close']];
  if (isOpen(ui, 'legend')) {
    const pages = options.legendPages;
    return pages && pages.count > 1 ? [['←→', 'page', { page: pages.page + 1, count: pages.count }], ['l', 'close']] : [['l', 'close']];
  }
  if (isOpen(ui, 'inspect')) return [['←→', 'next_dwarf'], ['i', 'close']];
  if (isOpen(ui, 'warriorPanel')) return [['w', 'close']];
  if (isOpen(ui, 'guildPanel')) {
    return ui.guildPanel.detail
      ? [['Esc', 'back'], ['←→', 'mission'], ['↑↓', 'scroll'], ['g', 'close']]
      : [['←↑↓→', 'select'], ['Enter', 'profile'], ['g', 'close']];
  }
  if (isOpen(ui, 'tradePanel')) {
    if (ui.tradePanel.detail) return [['Esc', 'back'], ['↑↓', 'scroll'], ['t', 'close']];
    const tab = ui.tradePanel.tabId || (Number(ui.tradePanel.tab) ? null : 'today');
    return tab === 'towns' ? [['←→', 'pages'], ['↑↓', 'select'], ['Enter', 'prices'], ['t', 'close']] : [['←→', 'pages'], ['↑↓', 'scroll'], ['t', 'close']];
  }
  const paused = Boolean(options.timeControls && options.timeControls.paused);
  if (options.lens && options.lens.open) return lensKeys(state, options.lens, paused);
  const keys = [['Space', paused ? 'resume' : 'pause']];
  if (paused) keys.push(['.', 'step']);
  keys.push(['[ ]', 'speed'], ['x', 'lens'], ['h', 'report'], ['e', 'events'], ['i', 'dwarves'], ['l', 'legend']);
  const underrealm = (state && state.underrealm) || {};
  if (underrealm.enabled && Number(underrealm.maxUnlockedDepth || 0) > 0) keys.push(['↑↓', 'depth']);
  keys.push(['w', 'league']);
  if (state && state.guild) keys.push(['g', 'guild']);
  if (state && state.trade) keys.push(['t', 'trade']);
  keys.push(['s', 'save']);
  if (options.menuAvailable) keys.push(['Esc', 'menu']);
  return keys;
}

// The lens keys, most useful first: move, jump, the dwarf sheet and following when a dwarf stands under the
// cursor, the tints, time and closing.
function lensKeys(state, lens, paused) {
  const dwarfHere = (state && Array.isArray(state.dwarves) ? state.dwarves : [])
    .some((dwarf) => dwarf && !dwarf.guildPartyId && !dwarf.tradeCaravanId && dwarf.x === lens.x && dwarf.y === lens.y);
  // Most useful first: the bar drops keys from the end on narrow terminals, and closing must stay in view.
  if (lens.detail) {
    const keys = [['←↑↓→', 'move'], ['d', 'summary'], ['Tab', 'next_item'], ['x', 'close']];
    if (dwarfHere) keys.push(['Enter', 'sheet']);
    keys.push(['Space', paused ? 'resume' : 'pause']);
    return keys;
  }
  const keys = [['←↑↓→', 'move'], ['x', 'close'], ['d', 'details'], ['Tab', 'next_spot']];
  if (dwarfHere) keys.push(['Enter', 'sheet']);
  if (lens.followId) keys.push(['f', 'unfollow']);
  else if (dwarfHere) keys.push(['f', 'follow']);
  keys.push(['1-6', 'tints'], ['Space', paused ? 'resume' : 'pause']);
  return keys;
}

// Paint one piece of the bar (plain text when colours are off).
function paint(text, foregroundKey, backgroundKey, colors) {
  if (!colors || colors.enabled === false) return text;
  const map = colors.map || {};
  const code = `${map[foregroundKey] || ''}${backgroundKey ? map[backgroundKey] || '' : ''}`;
  return code ? `${code}${text}${colors.reset}` : text;
}

// The frame's bottom edge with the key bar inside: exactly `width` cells between the two corners.
function buildKeyBarEdge(state, config, width, frameSymbols, colors, options = {}) {
  if (!getKeyBarSettings(config).enabled) return buildKeyEdge([], config, width, frameSymbols, colors);
  const keys = width < 12 ? [] : resolveKeyBarKeys(state, { ...options, config });
  return buildKeyEdge(keys, config, width, frameSymbols, colors, { paused: Boolean(options.timeControls && options.timeControls.paused) });
}

// A frame's bottom edge carrying [key, label] pairs as keycaps, fitted to the width (the first ones kept), a
// PAUSED badge on the right while `options.paused`, or a notice in place of the keys (`options.notice`).
function buildKeyEdge(keys, config, width, frameSymbols, colors, options = {}) {
  const horizontal = frameSymbols.horizontal;
  const edge = (text) => paint(text, 'frame', null, colors);
  const plainEdge = `${frameSymbols.bottomLeft}${horizontal.repeat(width)}${frameSymbols.bottomRight}`;
  if (width < 12) return edge(plainEdge);
  const colored = !colors || colors.enabled !== false;
  const badgeText = ` ❚❚ ${t(config, 'hud.paused')} `;
  const badge = options.paused && width >= badgeText.length + 4 ? badgeText : '';
  const room = width - 3 - (badge ? badge.length + 1 : 0);
  if (options.notice) {
    const notice = Array.from(String(options.notice)).slice(0, Math.max(0, room)).join('');
    const fill = Math.max(0, width - 3 - notice.length - (badge ? badge.length + 1 : 0));
    return edge(`${frameSymbols.bottomLeft}${horizontal} `) + paint(notice, 'menu_heading', null, colors)
      + edge(` ${horizontal.repeat(Math.max(0, fill - 1))}`) + (badge ? paint(badge, 'alert_warning', null, colors) + edge(horizontal) : '')
      + edge(frameSymbols.bottomRight);
  }
  const { pieces, used } = fitKeys(keys, colored, room);
  if (!pieces.length && !badge) return edge(plainEdge);
  let out = edge(`${frameSymbols.bottomLeft}${horizontal} `);
  let visible = 2;
  pieces.forEach((piece, index) => {
    if (index > 0) out += edge(SEPARATOR);
    out += paint(piece.cap, 'menu_key', 'menu_key_background', colors) + edge(' ') + paint(piece.label, 'menu_muted', null, colors);
  });
  visible += used;
  const fill = Math.max(0, width - visible - (badge ? badge.length + 1 : 0));
  out += edge((pieces.length ? ' ' : '') + horizontal.repeat(Math.max(0, fill - (pieces.length ? 1 : 0))));
  if (badge) out += paint(badge, 'alert_warning', null, colors) + edge(horizontal);
  out += edge(frameSymbols.bottomRight);
  return out;
}

// The keycaps that fit in `room` cells, first ones kept: coloured keycaps read " h " on a key background, without
// colours "[h]"; each piece with its offset from the first keycap.
function fitKeys(keys, colored, room) {
  const pieces = [];
  let used = 0;
  for (const [key, label] of keys) {
    const cap = colored ? ` ${key} ` : `[${key}]`;
    const gap = pieces.length ? SEPARATOR.length : 0;
    const length = gap + cap.length + 1 + label.length;
    if (used + length > room) break;
    pieces.push({ key, cap, label, offset: used + gap, length: cap.length + 1 + label.length });
    used += length;
  }
  return { pieces, used };
}

// The key strings a keycap stands for, in the order its symbols are drawn: "Space", "Esc", "Enter" and "Tab" their
// keys, arrows their escape sequences, "[ ]" both brackets, "1-6" the six digits, anything else its characters.
function keycapInputs(key) {
  const named = { Space: [' '], Esc: ['\x1b'], Enter: ['\r'], Tab: ['\t'] };
  if (named[key]) return named[key];
  const range = /^(\d)-(\d)$/.exec(key);
  if (range) {
    const out = [];
    for (let digit = Number(range[1]); digit <= Number(range[2]); digit += 1) out.push(String(digit));
    return out;
  }
  const arrows = { '\u2191': '\x1b[A', '\u2193': '\x1b[B', '\u2192': '\x1b[C', '\u2190': '\x1b[D' };
  return Array.from(key).filter((char) => char !== ' ').map((char) => arrows[char] || char);
}

// Where a frame's bottom edge puts its keycaps (DESKTOP.md step 7, the window's mouse): one region per key a
// keycap stands for, { x, width, input } in cells from the edge's first corner, a keycap of several keys (arrows,
// brackets, digits) shared evenly between them across the keycap and its label; the same fitting as `buildKeyEdge`.
function keyEdgeRegions(keys, config, width, colors, options = {}) {
  if (width < 12 || options.notice) return [];
  const colored = !colors || colors.enabled !== false;
  const badgeText = ` \u275a\u275a ${t(config, 'hud.paused')} `;
  const badge = options.paused && width >= badgeText.length + 4 ? badgeText : '';
  const room = width - 3 - (badge ? badge.length + 1 : 0);
  const regions = [];
  for (const piece of fitKeys(keys, colored, room).pieces) {
    const inputs = keycapInputs(piece.key);
    const start = 3 + piece.offset;
    inputs.forEach((input, index) => {
      const from = start + Math.floor((index * piece.length) / inputs.length);
      const to = start + Math.floor(((index + 1) * piece.length) / inputs.length);
      regions.push({ x: from, width: to - from, input });
    });
  }
  return regions;
}

// The key bar's regions for the frame `buildKeyBarEdge` draws with the same arguments.
function keyBarRegions(state, config, width, colors, options = {}) {
  if (!getKeyBarSettings(config).enabled || width < 12) return [];
  const keys = resolveKeyBarKeys(state, { ...options, config });
  return keyEdgeRegions(keys, config, width, colors, { paused: Boolean(options.timeControls && options.timeControls.paused) });
}

module.exports = {
  buildKeyBarEdge, buildKeyEdge, resolveKeyBarKeys, getKeyBarSettings, keyEdgeRegions, keyBarRegions, keycapInputs, panelWheelKeys,
};
