'use strict';

// The World map site picker: the atlas in a gold frame with the colony footprint under the cursor lit and the
// rest dimmed, every marked hold as a badge in its colour with its footprint outlined, the caravan routes the
// marked holds would open, and a sidebar with the hold being placed, what the ground under the cursor offers,
// a plain verdict and the list of holds. Narrow terminals keep the map and a one-line status. Read-only and
// RNG-free; the cursor pulses on the menu's decorative animation clock.

const { t } = require('../../i18n');
const { getColorConfig, dimCell } = require('../colors');
const { getMenuSettings } = require('../start_menu');
const { atlasGrid } = require('./atlas');
const { HOLD_NAMES, atlasSiteBounds, atlasSiteIssue } = require('../../modes/kingdoms/atlas');
const { buildRouteGraph } = require('../../modes/kingdoms/trade_route');
const { paint, holdBadge: badge, holdOutline: outline } = require('./hold_marks');

const SIDEBAR_MIN_WIDTH = 100;
// Share of the footprint that makes a full bar: a site with this much of a resource is already rich in it.
const QUALITY = [
  { id: 'farmland', target: 0.5, weights: { fertile: 1, food: 1, pasture: 0.7, plain: 0.6, grass: 0.6, steppe: 0.3 } },
  { id: 'water', target: 0.08, weights: { river: 1, lake: 1, marsh: 0.5 } },
  { id: 'forest', target: 0.25, weights: { forest: 1 } },
  { id: 'rock', target: 0.2, weights: { stone: 1, mountain: 1, scarp: 1, hill: 0.5 } },
];
const QUALITY_COLORS = { farmland: 'menu_bar_food', water: 'menu_bar_water', forest: 'menu_bar_wood', rock: 'menu_bar_stone' };
const DIRECTIONS = ['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne'];

const mapCache = new WeakMap();
const routeCache = new WeakMap();

// A string as cells (one per visible character), cut or padded to `width`.
function textCells(colors, text, width, key = 'menu_text', background = 'menu_background') {
  const chars = Array.from(String(text || '')).slice(0, Math.max(0, width));
  while (chars.length < width) chars.push(' ');
  return chars.map((char) => paint(colors, char, key, background));
}

// Lay spans ({ text, key, background }) into a row of `width` cells on the panel background.
function spanRow(colors, spans, width, background = 'menu_background') {
  const cells = [];
  for (const span of spans) {
    for (const char of Array.from(String(span.text || ''))) {
      if (cells.length >= width) break;
      cells.push(paint(colors, char, span.key || 'menu_text', span.background || background));
    }
  }
  while (cells.length < width) cells.push(paint(colors, ' ', 'menu_text', background));
  return cells;
}

// Wrap plain text to a width.
function wrap(text, width) {
  const lines = [''];
  for (const word of String(text || '').split(/\s+/).filter(Boolean)) {
    const last = lines.length - 1;
    if (lines[last] && Array.from(lines[last]).length + 1 + Array.from(word).length > width) lines.push(word);
    else lines[last] = lines[last] ? `${lines[last]} ${word}` : word;
  }
  return lines;
}

// Screen geometry of the picker for a terminal size: the map box, the sidebar (wide terminals) or the status
// row (narrow ones), and the key row below the frame.
function sitePickerLayout(width, height) {
  const sidebar = width >= SIDEBAR_MIN_WIDTH && height >= 20;
  const sideWidth = sidebar ? Math.max(34, Math.min(44, Math.floor(width * 0.27))) : 0;
  const mapWidth = sidebar ? width - sideWidth - 3 : width - 2;
  const mapHeight = height - (sidebar ? 3 : 5);
  return { sidebar, sideWidth, mapWidth: Math.max(1, mapWidth), mapHeight: Math.max(1, mapHeight) };
}

// Atlas cells per map cell, for cursor steps that move one visible cell.
function sitePickerStep(atlas, width, height) {
  const { mapWidth, mapHeight } = sitePickerLayout(width, height);
  return { x: Math.max(1, Math.ceil(atlas.width / mapWidth)), y: Math.max(1, Math.ceil(atlas.height / mapHeight)) };
}

// The scaled atlas, bright and dimmed, cached per atlas, size and palette.
function scaledMap(atlas, config, colors, mapWidth, mapHeight) {
  const key = `${mapWidth}x${mapHeight}:${colors.enabled}`;
  let cached = mapCache.get(atlas);
  if (cached?.key === key && cached.config === config) return cached;
  const grid = atlasGrid(atlas, config, colors);
  const dim = colors.enabled ? getMenuSettings(config).backgroundDim : 1;
  const bright = [];
  const dimmed = [];
  for (let row = 0; row < mapHeight; row += 1) {
    const source = grid[Math.min(atlas.height - 1, Math.floor((row + 0.5) * atlas.height / mapHeight))];
    const line = [];
    const low = [];
    for (let column = 0; column < mapWidth; column += 1) {
      const cell = source[Math.min(atlas.width - 1, Math.floor((column + 0.5) * atlas.width / mapWidth))];
      line.push(cell);
      low.push(dimCell(cell, dim));
    }
    bright.push(line);
    dimmed.push(low);
  }
  cached = { key, config, bright, dimmed };
  mapCache.set(atlas, cached);
  return cached;
}

// The routes the marked holds would open (the World map's own route graph), cached per atlas and sites.
function plannedRoutes(atlas, config, locations) {
  const trade = config.kingdoms?.atlas?.trade;
  if (!trade || trade.enabled === false || locations.length < 2) return [];
  const key = locations.map(({ x, y }) => `${x},${y}`).join(';');
  const cached = routeCache.get(atlas);
  if (cached?.key === key) return cached.routes;
  const sites = locations.map(({ x, y }) => ({ id: `atlas-${x}-${y}`, location: { x, y } }));
  let routes = [];
  try { routes = buildRouteGraph(atlas, sites, trade).routes; } catch (_) { routes = []; }
  routeCache.set(atlas, { key, routes });
  return routes;
}

// What the ground of a footprint offers: each resource's share of the window and its bar (share over target).
function siteQuality(atlas, bounds) {
  const counts = {};
  let total = 0;
  for (let y = Math.max(0, bounds.y); y < Math.min(atlas.height, bounds.y + bounds.height); y += 1) {
    const row = atlas.terrain.types[y];
    for (let x = Math.max(0, bounds.x); x < Math.min(atlas.width, bounds.x + bounds.width); x += 1) {
      counts[row[x]] = (counts[row[x]] || 0) + 1;
      total += 1;
    }
  }
  return QUALITY.map(({ id, target, weights }) => {
    const share = total ? Object.entries(weights).reduce((sum, [type, weight]) => sum + (counts[type] || 0) * weight, 0) / total : 0;
    return { id, share, bar: Math.min(1, share / target) };
  });
}

// One of nine regions of the atlas ("north-west", "centre") for a point.
function regionOf(atlas, point) {
  const column = point.x < atlas.width / 3 ? 'w' : point.x < (2 * atlas.width) / 3 ? '' : 'e';
  const row = point.y < atlas.height / 3 ? 'n' : point.y < (2 * atlas.height) / 3 ? '' : 's';
  return `${row}${column}` || 'center';
}

// Compass direction from one point to another, in one of eight directions (rows count double, like cells).
function directionTo(from, to) {
  const angle = Math.atan2((to.y - from.y) * 2, to.x - from.x);
  return DIRECTIONS[(Math.round(angle / (Math.PI / 4)) + 8) % 8];
}

// The marked hold nearest to a point (window-normalized, like the site spacing rule), or null.
function nearestHold(atlas, point, locations) {
  let best = null;
  locations.forEach((site, index) => {
    const distance = Math.max(Math.abs(site.x - point.x) / atlas.gridWidth, Math.abs(site.y - point.y) / atlas.gridHeight);
    if (!best || distance < best.distance) best = { index, site, distance };
  });
  return best;
}

// The map cells: dimmed atlas, the lit cursor footprint, marked holds, planned routes and the cursor.
function drawMap(state, config, colors, mapWidth, mapHeight, frame) {
  const { atlas, cursor, locations, total } = state;
  const scaled = scaledMap(atlas, config, colors, mapWidth, mapHeight);
  const sx = (x) => Math.max(0, Math.min(mapWidth - 1, Math.floor(x * mapWidth / atlas.width)));
  const sy = (y) => Math.max(0, Math.min(mapHeight - 1, Math.floor(y * mapHeight / atlas.height)));
  const rectOf = (point) => {
    const b = atlasSiteBounds(atlas, point);
    return { left: sx(b.x), right: sx(b.x + b.width - 1), top: sy(b.y), bottom: sy(b.y + b.height - 1) };
  };
  const placing = locations.length < total;
  const lit = placing ? rectOf(cursor) : null;
  const cells = scaled.dimmed.map((row, y) => row.map((cell, x) => (lit && x >= lit.left && x <= lit.right
    && y >= lit.top && y <= lit.bottom ? scaled.bright[y][x] : cell)));
  for (const route of plannedRoutes(atlas, config, locations)) {
    for (const point of route.path) cells[sy(point.y)][sx(point.x)] = paint(colors, '·', 'menu_border');
  }
  locations.forEach((point, index) => outline(cells, rectOf(point), `hold_${index + 1}`, colors));
  locations.forEach((point, index) => badge(cells, sx(point.x), sy(point.y), index, colors, HOLD_NAMES[index]));
  if (placing) {
    const valid = !atlasSiteIssue(atlas, cursor, locations);
    const pulse = frame === null || frame % 4 < 2;
    outline(cells, lit, valid ? (pulse ? 'menu_heading' : 'menu_border') : 'menu_worse', colors);
    const x = sx(cursor.x);
    const y = sy(cursor.y);
    if (pulse) badge(cells, x, y, locations.length, colors);
    else cells[y][x] = paint(colors, '┼', valid ? 'menu_heading' : 'menu_worse');
  }
  return cells;
}

// Sidebar rows (arrays of cells) for the hold being placed, the ground under the cursor and the holds.
function sidebarRows(state, config, colors, width, height, message) {
  const tr = (key, params) => t(config, `menu.kingdoms.${key}`, params);
  const { atlas, cursor, locations, total } = state;
  const inner = width - 2;
  const pad = (spans) => spanRow(colors, [{ text: ' ' }, ...spans], width);
  const blank = () => spanRow(colors, [], width);
  const heading = (text) => {
    const label = `─ ${text} `;
    return pad([{ text: label, key: 'menu_ornament' }, { text: '─'.repeat(Math.max(0, inner - Array.from(label).length)), key: 'menu_divider' }]);
  };
  const placing = locations.length < total;
  const top = [blank()];
  if (placing) {
    const index = locations.length;
    top.push(pad([{ text: `${tr('picker_hold', { index: index + 1, total })}  ` },
      { text: ` ${index + 1} `, key: 'hold_badge_text', background: `hold_${index + 1}_background` },
      { text: ` ${HOLD_NAMES[index]}`, key: `hold_${index + 1}` }]));
    top.push(blank(), heading(tr('picker_ground')));
    top.push(pad([{ text: `${tr('picker_region')} `, key: 'menu_muted' }, { text: tr(`region_${regionOf(atlas, cursor)}`), key: 'menu_value' }]));
    const centre = atlas.terrain.types[cursor.y]?.[cursor.x];
    if (centre) {
      top.push(pad([{ text: `${tr('picker_centre')} `, key: 'menu_muted' },
        { text: t(config, `lens.terrain.${centre}`, null, centre), key: 'menu_value' }]));
    }
    const bounds = atlasSiteBounds(atlas, cursor);
    const labelWidth = Math.max(...QUALITY.map(({ id }) => Array.from(tr(`quality_${id}`)).length)) + 1;
    const barWidth = Math.max(4, Math.min(12, inner - labelWidth - 6));
    for (const { id, share, bar } of siteQuality(atlas, bounds)) {
      const filled = Math.round(bar * barWidth);
      top.push(pad([{ text: tr(`quality_${id}`).padEnd(labelWidth), key: 'menu_muted' },
        { text: '█'.repeat(filled), key: QUALITY_COLORS[id] }, { text: '░'.repeat(barWidth - filled), key: 'menu_divider' },
        { text: ` ${String(Math.round(share * 100)).padStart(3)}%`, key: 'menu_value' }]));
    }
    top.push(blank());
    const issue = atlasSiteIssue(atlas, cursor, locations);
    const verdict = message || (issue ? tr(`atlas_issue_${issue}`) : tr('picker_valid'));
    const mark = issue || message ? '✖ ' : '✔ ';
    wrap(verdict, inner - 3).forEach((line, row) => top.push(pad([{ text: row ? '  ' : mark,
      key: issue || message ? 'menu_worse' : 'menu_better' }, { text: line, key: issue || message ? 'menu_worse' : 'menu_better' }])));
    const near = nearestHold(atlas, cursor, locations);
    if (near && !issue) {
      const label = { text: `  ${tr('picker_nearest')} `, key: 'menu_muted' };
      const name = { text: HOLD_NAMES[near.index], key: `hold_${near.index + 1}` };
      const direction = { text: `, ${tr(`dir_${directionTo(cursor, near.site)}`)}`, key: 'menu_muted' };
      const length = [label, name, direction].reduce((sum, span) => sum + Array.from(span.text).length, 0);
      // The nearest hold goes on a row of its own when label, name and direction do not fit together.
      if (length <= inner - 1) top.push(pad([label, name, direction]));
      else top.push(pad([label]), pad([{ text: '  ' }, name, direction]));
    }
  } else {
    const routes = plannedRoutes(atlas, config, locations).length;
    top.push(pad([{ text: `✔ ${tr('picker_ready', { total })}`, key: 'menu_better' }]));
    if (routes) top.push(pad([{ text: `  ${tr('picker_routes', { count: routes })}`, key: 'menu_muted' }]));
    top.push(blank());
    wrap(message || tr('picker_found'), inner - 1).forEach((line) => top.push(pad([{ text: line, key: message ? 'menu_worse' : 'menu_value' }])));
  }
  const holds = [blank(), heading(tr('picker_holds'))];
  for (let index = 0; index < total; index += 1) {
    const placed = index < locations.length;
    const current = index === locations.length;
    const status = placed ? { text: '✔ ', key: 'menu_better' } : current ? { text: '▸ ', key: 'menu_selected' } : { text: '· ', key: 'menu_muted' };
    const number = placed || current
      ? { text: ` ${index + 1} `, key: 'hold_badge_text', background: `hold_${index + 1}_background` }
      : { text: ` ${index + 1} `, key: 'menu_muted' };
    const name = HOLD_NAMES[index];
    const note = placed ? tr(`region_${regionOf(atlas, locations[index])}`) : current ? tr('picker_next') : '';
    const room = Math.max(0, inner - 6 - Array.from(name).length - 1);
    holds.push(pad([status, number, { text: ` ${name}`, key: placed || current ? `hold_${index + 1}` : 'menu_muted' },
      { text: note ? ` ${note}`.slice(0, room + 1).padStart(room + 1) : '', key: current ? 'menu_selected' : 'menu_muted' }]));
  }
  // What the marks on the map mean, shown above the holds list only where the sidebar has room to spare.
  const legend = [blank(), heading(tr('picker_legend')),
    pad([{ text: '┌─┐', key: placing ? 'menu_heading' : 'menu_border' }, { text: ` ${tr('picker_legend_footprint')}`, key: 'menu_muted' }]),
    pad([{ text: ' 1 ', key: 'hold_badge_text', background: 'hold_1_background' }, { text: ` ${tr('picker_legend_hold')}`, key: 'menu_muted' }]),
    pad([{ text: '···', key: 'menu_border' }, { text: ` ${tr('picker_legend_route')}`, key: 'menu_muted' }])];
  // The holds list sits at the bottom of the sidebar; on short ones the ground section gives way first.
  const holdRows = Math.min(holds.length, height);
  const topRows = top.slice(0, Math.max(0, height - holdRows));
  const spare = height - topRows.length - holdRows;
  const legendRows = spare >= legend.length + 1 ? legend : [];
  const filler = Array.from({ length: Math.max(0, spare - legendRows.length) }, blank);
  return [...topRows, ...filler, ...legendRows, ...holds.slice(0, holdRows)];
}

// The one-line status of narrow terminals: the hold being placed and the verdict, or the ready line.
function statusRow(state, config, colors, width, message) {
  const tr = (key, params) => t(config, `menu.kingdoms.${key}`, params);
  const { atlas, cursor, locations, total } = state;
  if (locations.length >= total) {
    return spanRow(colors, [{ text: ` ${message ? '✖' : '✔'} ${message || tr('picker_ready', { total })}`, key: message ? 'menu_worse' : 'menu_better' }], width);
  }
  const index = locations.length;
  const issue = atlasSiteIssue(atlas, cursor, locations);
  const verdict = message || (issue ? tr(`atlas_issue_${issue}`) : tr('picker_valid'));
  return spanRow(colors, [{ text: ` ${index + 1}/${total} ` },
    { text: ` ${index + 1} `, key: 'hold_badge_text', background: `hold_${index + 1}_background` },
    { text: ` ${HOLD_NAMES[index]} `, key: `hold_${index + 1}` },
    { text: `${issue || message ? '✖' : '✔'} ${verdict}`, key: issue || message ? 'menu_worse' : 'menu_better' }], width);
}

// The key row below the frame as keycaps, the least useful keys dropped first when it does not fit.
function keyRow(config, colors, width, placing) {
  const keys = placing
    ? [['←↑↓→', 'picker_move'], ['Enter', 'picker_mark'], ['Tab', 'picker_suggest'], ['⇧', 'picker_jump'],
      ['A', 'picker_auto'], ['⌫', 'picker_undo'], ['Esc', 'back']]
    : [['Enter', 'picker_found_world'], ['⌫', 'picker_edit'], ['Esc', 'back']];
  const parts = keys.map(([key, id]) => ({ key: colors.enabled ? ` ${key} ` : `[${key}]`,
    label: ` ${t(config, id === 'back' ? 'menu.keys.back' : `menu.kingdoms.${id}`)}` }));
  const length = (list) => list.reduce((sum, part) => sum + Array.from(part.key).length + Array.from(part.label).length, 0)
    + Math.max(0, list.length - 1) * 2;
  let visible = parts;
  while (visible.length > 2 && length(visible) > width) visible = [...visible.slice(0, -2), visible.at(-1)];
  const spans = [{ text: ' '.repeat(Math.max(0, Math.floor((width - length(visible)) / 2))) }];
  visible.forEach((part, index) => {
    spans.push({ text: part.key, key: 'menu_key', background: colors.enabled ? 'menu_key_background' : null });
    spans.push({ text: part.label + (index < visible.length - 1 ? '  ' : ''), key: 'menu_muted', background: null });
  });
  return spanRow(colors, spans, width, null);
}

// A frame border row: ends, fill and centred titles over the map part and the sidebar part.
function borderRow(colors, glyphs, width, layout, titles = []) {
  const cells = Array.from({ length: width }, () => paint(colors, glyphs.fill, 'menu_border', 'menu_background'));
  cells[0] = paint(colors, glyphs.left, 'menu_border', 'menu_background');
  cells[width - 1] = paint(colors, glyphs.right, 'menu_border', 'menu_background');
  if (layout.sidebar) cells[layout.mapWidth + 1] = paint(colors, glyphs.middle, 'menu_border', 'menu_background');
  for (const { text, from, span, key = 'menu_heading', align = 'center' } of titles) {
    const chars = Array.from(text).slice(0, Math.max(0, span - 2));
    const start = align === 'left' ? from + 2 : from + Math.max(1, Math.floor((span - chars.length) / 2));
    chars.forEach((char, index) => { cells[start + index] = paint(colors, char, key, 'menu_background'); });
  }
  return cells;
}

// Draw the World map site picker for `state` ({ atlas, cursor, locations, total, seed, scenario }).
// With `out` ({}), `out.lines` is left as the frame's rows of cells (screen lines, DESKTOP.md step 8).
function renderAtlasSetup(state, config, width, height, message, frame = null, out = null) {
  if (width < 40 || height < 12) {
    return Array.from({ length: height }, (_, row) => (row ? '' : t(config, 'menu.resize')).padEnd(width).slice(0, width)).join('\n');
  }
  const colors = getColorConfig(config);
  const layout = sitePickerLayout(width, height);
  const { mapWidth, mapHeight, sidebar, sideWidth } = layout;
  const tr = (key, params) => t(config, `menu.kingdoms.${key}`, params);
  const placing = state.locations.length < state.total;
  const map = drawMap(state, config, colors, mapWidth, mapHeight, frame);
  const side = sidebar ? sidebarRows(state, config, colors, sideWidth, mapHeight, message) : null;
  const vertical = paint(colors, '║', 'menu_border', 'menu_background');
  const rows = [borderRow(colors, { left: '╔', fill: '═', right: '╗', middle: '╦' }, width, layout, [
    { text: ` ◆ ${tr('atlas').toUpperCase()} ◆ `, from: 0, span: mapWidth + 2 },
    ...(sidebar ? [{ text: ` ◆ ${tr('picker_title').toUpperCase()} ◆ `, from: mapWidth + 1, span: sideWidth + 2 }] : []),
  ])];
  for (let y = 0; y < mapHeight; y += 1) {
    rows.push([vertical, ...map[y], vertical, ...(sidebar ? [...side[y], vertical] : [])]);
  }
  const caption = [t(config, 'menu.slot.seed', { seed: state.seed ?? state.atlas.seed }),
    state.scenario ? tr(`scenario_${state.scenario}`) : ''].filter(Boolean).join(' · ');
  if (!sidebar) {
    rows.push(borderRow(colors, { left: '╟', fill: '─', right: '╢', middle: '─' }, width, layout));
    rows.push([vertical, ...statusRow(state, config, colors, width - 2, message), vertical]);
  }
  rows.push(borderRow(colors, { left: '╚', fill: '═', right: '╝', middle: '╩' }, width, layout,
    [{ text: ` ${caption} `, from: 0, span: mapWidth + 2, key: 'menu_muted', align: 'left' }]));
  rows.push(keyRow(config, colors, width, placing));
  if (out) out.lines = rows.map((cells) => ({ cells }));
  return rows.map((cells) => cells.join('')).join('\n');
}

module.exports = { renderAtlasSetup, sitePickerLayout, sitePickerStep, siteQuality, regionOf, directionTo };
