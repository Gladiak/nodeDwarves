'use strict';

// Context key bar drawn into the bottom edge of the map frame: the keys that do something right now
// (on the map, or in the open report, event log, inspect, legend, League or Guild panel) as keycaps, most useful
// first and fitted to the width, with a PAUSED badge on the right while the game stands still. It lives in
// the frame's own border row, so the map keeps every cell. Read-only: no RNG, no state writes.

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

// The keys that matter now, most useful first: [key, label] pairs.
function resolveKeyBarKeys(state, options = {}) {
  const ui = (state && state.ui) || {};
  if (ui.transition && ui.transition.active) return [];
  if (isOpen(ui, 'telemetryPanel')) {
    return options.reportScrolls === false ? [['←→', 'Pages'], ['h', 'Close']] : [['←→', 'Pages'], ['↑↓', 'Scroll'], ['h', 'Close']];
  }
  if (isOpen(ui, 'eventLog')) return [['↑↓', 'Scroll'], ['←→', 'Filter'], ['e', 'Close']];
  if (isOpen(ui, 'legend')) {
    const pages = options.legendPages;
    return pages && pages.count > 1 ? [['←→', `Page ${pages.page + 1}/${pages.count}`], ['l', 'Close']] : [['l', 'Close']];
  }
  if (isOpen(ui, 'inspect')) return [['←→', 'Next dwarf'], ['i', 'Close']];
  if (isOpen(ui, 'warriorPanel')) return [['w', 'Close']];
  if (isOpen(ui, 'guildPanel')) {
    return ui.guildPanel.detail
      ? [['Esc', 'Back'], ['←→', 'Mission'], ['↑↓', 'Scroll'], ['g', 'Close']]
      : [['←↑↓→', 'Select'], ['Enter', 'Profile'], ['g', 'Close']];
  }
  const paused = Boolean(options.timeControls && options.timeControls.paused);
  const keys = [['Space', paused ? 'Resume' : 'Pause']];
  if (paused) keys.push(['.', 'Step']);
  keys.push(['[ ]', 'Speed'], ['h', 'Report'], ['e', 'Events'], ['i', 'Dwarves'], ['l', 'Legend']);
  const underrealm = (state && state.underrealm) || {};
  if (underrealm.enabled && Number(underrealm.maxUnlockedDepth || 0) > 0) keys.push(['↑↓', 'Depth']);
  keys.push(['w', 'League']);
  if (state && state.guild) keys.push(['g', 'Guild']);
  keys.push(['s', 'Save']);
  if (options.menuAvailable) keys.push(['Esc', 'Menu']);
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
  const horizontal = frameSymbols.horizontal;
  const edge = (text) => paint(text, 'frame', null, colors);
  const plainEdge = `${frameSymbols.bottomLeft}${horizontal.repeat(width)}${frameSymbols.bottomRight}`;
  if (!getKeyBarSettings(config).enabled || width < 12) return edge(plainEdge);
  const colored = !colors || colors.enabled !== false;
  const paused = Boolean(options.timeControls && options.timeControls.paused);
  const badgeText = ' ❚❚ PAUSED ';
  const badge = paused && width >= badgeText.length + 4 ? badgeText : '';
  const room = width - 3 - (badge ? badge.length + 1 : 0);
  // Coloured keycaps read " h " on a key background; without colours they read "[h]".
  const pieces = [];
  let used = 0;
  for (const [key, label] of resolveKeyBarKeys(state, options)) {
    const cap = colored ? ` ${key} ` : `[${key}]`;
    const length = (pieces.length ? SEPARATOR.length : 0) + cap.length + 1 + label.length;
    if (used + length > room) break;
    pieces.push({ cap, label });
    used += length;
  }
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

module.exports = { buildKeyBarEdge, resolveKeyBarKeys, getKeyBarSettings };
