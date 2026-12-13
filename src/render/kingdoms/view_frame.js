'use strict';

// The Classic map frame around a Seven Kingdoms view (display.frame): the view's title and facts in the top
// border, the map between the two sides, the colony dashboard in the map's top-right corner (display.mapInset
// margins) and the keys of the view as keycaps in the bottom border, or a notice in their place. Pure.

const { t } = require('../../i18n');
const { applyColor } = require('../colors');
const { buildKeyEdge, keyEdgeRegions } = require('../panels/key_bar');
const { buildLegendPanel, applyLegendPanel } = require('../panels/legend_panel');
const { applyFramedPanel } = require('../panels/panel_frame');
const { resolveKeyBarKeys } = require('../panels/key_bar');
const { frameSymbols } = require('./local_frame');

const length = (text) => Array.from(String(text)).length;
const cellPattern = /\x1b\[[0-9;]*m|[^\x1b]/gu;

// A drawn line split into cells, each with the colour codes written before it.
function mapCells(line) {
  const cells = [];
  let style = '';
  for (const token of String(line).match(cellPattern) || []) {
    if (token.startsWith('\x1b')) style += token;
    else {
      cells.push(style + token);
      style = '';
    }
  }
  return cells;
}

// Where the dashboard sits on a map of this size (display.mapInset margins), or null when it does not fit.
function dashboardRect(dashboard, config, mapWidth, mapHeight) {
  if (!dashboard || !dashboard.length) return null;
  const settings = (config.display && config.display.mapInset) || {};
  const top = Math.max(0, Math.floor(Number(settings.marginTop ?? 1)));
  const marginRight = Math.max(0, Math.floor(Number(settings.marginRight ?? 1)));
  const width = dashboard[0].length;
  const height = dashboard.length;
  if (mapWidth < width + marginRight + 8 || mapHeight < height + top + 3) return null;
  return { left: mapWidth - marginRight - width, top, width, height };
}

// Lay the dashboard cells over the map's top-right corner when the map has room for it and its margins.
function overlayDashboard(cells, dashboard, config) {
  const rect = cells.length ? dashboardRect(dashboard, config, cells[0].length, cells.length) : null;
  if (!rect) return cells;
  dashboard.forEach((row, offset) => {
    const target = cells[rect.top + offset];
    row.forEach((cell, x) => { target[rect.left + x] = cell; });
  });
  return cells;
}

// The top border: the title on the left, the facts that fit on the right (dropped from the end first).
function topBorder(symbols, colors, width, title, facts) {
  const edge = (text) => applyColor(text, 'frame', colors);
  const head = Array.from(` ${title} `).slice(0, Math.max(0, width - 2)).join('');
  let room = width - 2 - length(head) - 2;
  const kept = [];
  for (const fact of facts.filter(Boolean)) {
    const extra = length(fact) + (kept.length ? 3 : 0);
    if (extra > room - 2) break;
    kept.push(fact);
    room -= extra;
  }
  const info = kept.length ? ` ${kept.join(' · ')} ` : '';
  const fill = Math.max(0, width - 1 - length(head) - length(info) - (info ? 1 : 0));
  return edge(`${symbols.topLeft}${symbols.horizontal}`) + applyColor(head, 'menu_heading', colors)
    + edge(symbols.horizontal.repeat(fill)) + (info ? applyColor(info, 'menu_muted', colors) + edge(symbols.horizontal) : '')
    + edge(symbols.topRight);
}

// The Classic legend over the map (`legend.page` wraps around its pages), its KEYS section listing the view's
// own keys; returns the key bar of the open legend, or null when it does not fit.
function overlayLegend(cells, legend, keys, config, colors) {
  if (!cells.length) return null;
  const runtime = { gridWidth: cells[0].length, gridHeight: cells.length };
  const panelAt = (page) => buildLegendPanel({ ui: { legend: { open: true, page } } }, config, runtime, { keys });
  const first = panelAt(0);
  if (!first) return null;
  const page = ((Math.trunc(Number(legend.page) || 0) % first.pageCount) + first.pageCount) % first.pageCount;
  const panel = page ? panelAt(page) : first;
  applyLegendPanel(cells, panel, colors, config);
  const hud = (id, params) => t(config, `hud.keys.${id}`, params || null);
  return panel.pageCount > 1
    ? [['←→', hud('page', { page: page + 1, count: panel.pageCount })], ['l', hud('close')]]
    : [['l', hud('close')]];
}

// Draw a framed view `width` x `height`: `cells` are the map's rows of cells, `(width - 2)` x `(height - 2)`,
// with the dashboard, the open hold panel (`view.panel`, laid out by the colony for this map size, its keys in
// the bottom border) and, when `view.legend` is set, the legend over them. With `out` ({}), `out.lines` is left as
// the frame's screen lines (`src/render/screen.js`, the same text `toAnsi()` gives, DESKTOP.md step 8) and
// `out.hits` as the bottom border's keycaps, where a pointer presses them ({ x, y, width, height, input }).
function framedView(cells, view, config, colors, width, height, out = null) {
  const symbols = frameSymbols(config);
  const reset = colors.enabled ? colors.reset : '';
  const side = applyColor(symbols.vertical, 'frame', colors);
  overlayDashboard(cells, view.dashboard, config);
  if (view.panel) applyFramedPanel(cells, view.panel, colors, config);
  const panelKeys = view.panel ? holdPanelKeys(view.panel, config, view.keys || []) : null;
  const legendKeys = view.legend ? overlayLegend(cells, view.legend, view.keys || [], config, colors) : null;
  const keys = legendKeys || panelKeys || view.keys || [];
  const edgeOptions = { paused: view.paused, notice: view.notice };
  const lines = [
    { text: topBorder(symbols, colors, width - 2, view.title, view.facts || []) + reset },
    ...cells.map((row) => ({ left: side, cells: row, right: `${reset}${side}${reset}` })),
    { text: buildKeyEdge(keys, config, width - 2, symbols, colors, edgeOptions) + reset },
  ].slice(0, height);
  if (out) {
    out.lines = lines;
    const y = cells.length + 1;
    out.hits = y < height ? keyEdgeRegions(keys, config, width - 2, colors, edgeOptions)
      .map((region) => ({ ...region, y, height: 1 })) : [];
  }
  return lines.map((line) => (line.text !== undefined ? line.text : `${line.left}${line.cells.join('')}${line.right}`)).join('\n');
}

// The keys of an open hold panel: the Classic panel's own (without the Event Log's Enter, which points the
// lens at the map in the Classic game), then the view's key to the next hold.
function holdPanelKeys(panel, config, viewKeys) {
  const ui = { [panel.kind]: { open: true, detail: panel.detail || null } };
  const keys = resolveKeyBarKeys({ ui }, { config, reportScrolls: panel.kind === 'telemetryPanel' ? panel.maxScroll > 0 : null })
    .filter(([key]) => !(panel.kind === 'eventLog' && key === 'Enter'));
  const next = viewKeys.find(([key]) => key === 'Tab' || key === '↑↓');
  const taken = next && keys.some(([key]) => Array.from(next[0]).some((char) => key.includes(char)));
  return next && !taken ? [...keys, next] : keys;
}

// The keys of a Seven Kingdoms world view, most useful first ([key, label] pairs in the player's language): Tab
// moves between holds and Esc leads from a hold back to the World map.
function worldViewKeys(config, options) {
  const hud = (id) => t(config, `hud.keys.${id}`);
  const tr = (id) => t(config, `menu.kingdoms.${id}`);
  const keys = options.local
    ? [['Esc', tr('key_world_map')], ['Tab', tr('key_switch')]]
    : [['↑↓', tr('key_select')], ['Enter', tr('key_visit')]];
  keys.push(['Space', hud(options.paused ? 'resume' : 'pause')]);
  if (options.paused) keys.push(['.', hud('step')]);
  if (options.local) {
    // Inside a hold its own panels come first, as in the Classic game, then the world's.
    keys.push(['h', hud('report')], ['e', hud('events')], ['i', hud('dwarves')]);
    if (options.council) keys.push(['c', t(config, 'menu.kingdoms.realm.key_council_hall')]);
    if (options.report) keys.push(['r', tr('key_world_report')]);
    if (options.market) keys.push(['m', tr('key_market')]);
    keys.push(['[ ]', hud('speed')], ['l', hud('legend')], ['g', hud('guild')], ['w', hud('league')]);
    if (options.saving) keys.push(['s', hud('save')]);
    return keys;
  }
  keys.push(['[ ]', hud('speed')]);
  if (options.council) keys.push(['c', t(config, 'menu.kingdoms.realm.key_council_hall')]);
  if (options.report) keys.push(['r', hud('report')]);
  keys.push(['l', hud('legend')], ['o', tr('key_boxes')]);
  if (options.market) keys.push(['m', tr('key_market')]);
  if (options.saving) keys.push(['s', hud('save')]);
  keys.push(['Tab', tr('key_switch')], ['Esc', hud('menu')]);
  return keys;
}

module.exports = { dashboardRect, framedView, mapCells, worldViewKeys };
