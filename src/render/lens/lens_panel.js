'use strict';

// The lens panel: a dashboard in the style of the top-right one, in the bottom-right corner (bottom-left when
// the cursor stands under it), describing the tile under the cursor in three blocks and a "why" line:
//   1. the tile: terrain, distance from water, fertility and irrigation, forest, pasture, herd route, a road and
//      the nearest village by name;
//   2. what stands on it: a building with its level, workers and what it holds (beds, crop quality, herd,
//      provisions, patients, rooms and relics), a building site, a resource node, a camp, the merchant, wild herds
//      or beasts;
//   3. the dwarves on it: name, caste, age, work, hunger and thirst bars, health when failing, sickness, a child
//      on the way;
//   why: plain facts already in the game state that explain a problem (a full house, a dry well, an untended
//   field, a hungry dwarf), judged with the Colony Report's own thresholds.
// With the detail view on ([d], lens_detail.js) the panel grows to the map's height and shows one element in full.
// Read-only and RNG-free: it reads the state and draws text, nothing else.

const { t } = require('../../i18n');
const { padRight } = require('../../utils');
const { dimCell } = require('../colors');
const { getShadowDim } = require('../panels/panel_frame');
const { createDwarfIdentityCache, resolveDwarfIdentity } = require('../../identity/dwarf_identity');
const { getLensSettings, dwarvesAt } = require('./lens');
const { STATUS_COLOR, STATUS_MARK } = require('../../telemetry/report_dashboard');
const {
  HEADING, MUTED, VALUE, BAD, lensTranslator, viewDepth, row, seg, heading, wrapRow, keepRows, fitRow, nodeAt, buildSite,
  structureInfo, nodeReasons, campsAt, campInfo, merchantInfo, herdInfo, dwarfInfo, tileInfo, floorInfo,
} = require('./lens_text');
const { wildHerdsView, herdsAtCell } = require('../map/wild_herds');
const { buildDetailLines, detailTitle } = require('./lens_detail');

// Rows of block 2 and the problems found there ({ status, text }).
function hereRows(state, config, x, y, depth, tr) {
  const rows = [];
  const reasons = [];
  if (depth > 0) {
    const info = floorInfo(state, config, depth, tr);
    rows.push(row([seg(info.facts.join(' · '))], 1));
    return { rows, reasons: info.reasons };
  }
  const structures = (state.structures || []).filter((entry) => entry && entry.x === x && entry.y === y);
  for (const structure of structures) {
    const info = structureInfo(structure, state, config, tr);
    rows.push(row([seg(tr(`lens.structures.${structure.type}`, null, structure.type), VALUE)], 1));
    if (info.facts.length) rows.push(row([seg(info.facts.join(' · '))], 2));
    reasons.push(...info.reasons);
  }
  const site = structures.length ? null : buildSite(state, x, y);
  if (site) {
    const what = site.structure ? tr(`lens.structures.${site.structure}`, null, site.structure).toLowerCase() : '';
    rows.push(row([seg(tr('lens.here.site', { structure: what }), VALUE), seg(` · ${tr('lens.here.workers', { count: site.workers })}`, MUTED)], 1));
  }
  const node = nodeAt(state, x, y);
  if (node && !structures.some((entry) => entry.type === 'well' || entry.type === 'mine')) {
    rows.push(row([seg(tr(`lens.resources.${node.id}`, null, node.id), VALUE),
      seg(` ${tr('lens.here.node_left', { remaining: Math.round(Math.max(0, node.remaining)), capacity: Math.round(node.capacity) })}`, MUTED)], 2));
  }
  reasons.push(...nodeReasons(node, config, tr));
  for (const camp of campsAt(state, x, y)) {
    const info = campInfo(camp, state, tr);
    rows.push(row([seg(String(camp.factionLabel || camp.factionId || ''), VALUE)], 1));
    rows.push(row([seg(info.facts.join(' · '), MUTED)], 2));
    reasons.push(...info.reasons);
  }
  const merchant = state.merchant;
  if (merchant && merchant.x === x && merchant.y === y && merchant.phase && merchant.phase !== 'away') {
    rows.push(row([seg(tr('lens.here.merchant'), VALUE), seg(` · ${merchantInfo(merchant, tr).facts.join(' · ')}`, MUTED)], 1));
  }
  for (const herd of herdsAtCell(wildHerdsView(state, config), x, y)) {
    rows.push(row([seg(tr('lens.here.wild_herd'), VALUE), seg(` · ${herdInfo(herd, tr).facts.join(' · ')}`, MUTED)], 2));
  }
  if (((state.raid && state.raid.beasts) || []).some((beast) => beast && beast.x === x && beast.y === y)) {
    rows.push(row([seg(tr('lens.here.beast'), BAD)], 1));
    reasons.push({ status: 'bad', text: tr('lens.why.beasts') });
  }
  return { rows, reasons };
}

// Rows of block 3 (the dwarves on the tile) and their problems, each problem once.
function dwarfRows(state, config, x, y, depth, tr, settings) {
  if (depth > 0) return { rows: [], reasons: [], count: 0 };
  const dwarves = dwarvesAt(state, x, y);
  const rows = [];
  const reasons = [];
  const seen = new Set();
  const cache = createDwarfIdentityCache();
  dwarves.forEach((dwarf, index) => {
    const info = dwarfInfo(dwarf, state, config, tr, cache);
    if (index < settings.dwarvesListed) {
      rows.push(row(info.head, index === 0 ? 1 : 5));
      rows.push(row(info.line, index === 0 ? 2 : 6));
    }
    for (const reason of info.reasons) {
      if (seen.has(reason.text)) continue;
      seen.add(reason.text);
      reasons.push(reason);
    }
  });
  if (dwarves.length > settings.dwarvesListed) rows.push(row([seg(tr('lens.dwarf.more', { count: dwarves.length - settings.dwarvesListed }), MUTED)], 6));
  return { rows, reasons, count: dwarves.length };
}

// The quick panel's content rows for the cursor's tile, fitted to `width` and at most `room` rows.
function buildLensLines(state, config, lens, width, room) {
  const tr = lensTranslator(config);
  const settings = getLensSettings(config);
  if (lens.detail) return buildDetailLines(state, config, lens, width, room, tr);
  const depth = viewDepth(state);
  const { x, y } = lens;
  const rows = [...tileInfo(state, config, x, y, depth, tr).rows];
  const here = hereRows(state, config, x, y, depth, tr);
  if (here.rows.length) rows.push(heading(tr('lens.sections.here'), width, 1), ...here.rows);
  const dwarves = dwarfRows(state, config, x, y, depth, tr, settings);
  if (dwarves.rows.length) rows.push(heading(tr('lens.sections.dwarves', { count: dwarves.count }), width, 1), ...dwarves.rows);
  const reasons = [...here.reasons, ...dwarves.reasons].slice(0, settings.reasonsListed);
  if (reasons.length) {
    rows.push(heading(tr('lens.sections.why'), width, 0));
    for (const reason of reasons) rows.push(row([seg(`${STATUS_MARK[reason.status]} `, STATUS_COLOR[reason.status]), seg(reason.text)], 0));
  }
  if (lens.theme) rows.push(row([seg(tr(`lens.themes.${lens.theme}.legend`), MUTED)], 2));
  return keepRows(rows.flatMap((entry) => wrapRow(entry, width)), room).map((entry) => fitRow(entry, width));
}

// The panel's title: the lens, the cell (and the floor below ground), the followed dwarf, or in the detail view
// the element shown and its place among the tile's elements.
function lensTitle(state, config, lens, width = Infinity) {
  const depth = viewDepth(state);
  if (lens.detail) {
    // The element's name when the title fits the frame, else only its place in the list.
    const title = detailTitle(state, config, lens, lensTranslator(config));
    const full = t(config, 'lens.title_detail', title);
    return full.length + 6 <= width ? full : t(config, 'lens.title_detail_short', title);
  }
  if (lens.followId) {
    const dwarf = (state.dwarves || []).find((entry) => entry && entry.id === lens.followId);
    if (dwarf) return t(config, 'lens.title_follow', { name: resolveDwarfIdentity(dwarf, state, config).name });
  }
  return depth > 0 ? t(config, 'lens.title_depth', { x: lens.x, y: lens.y, depth }) : t(config, 'lens.title', { x: lens.x, y: lens.y });
}

// Geometry of the detail view: half the map wide at most (detail_width), the full height on the left (below the
// dashboard on the right), on the side away from the cursor.
function detailGeometry(settings, runtime, lens, gridWidth, gridHeight) {
  const half = Math.floor((gridWidth - 2 * settings.margin - 2) / 2);
  const full = Math.min(settings.detailWidth, Math.max(settings.panelMinWidth, half), gridWidth - 2 * settings.margin);
  const inset = runtime.mapInset;
  // On the left the panel stops where the dashboard begins.
  const leftWidth = inset ? Math.min(full, inset.x - settings.margin) : full;
  const left = leftWidth >= Math.min(full, settings.panelMinWidth) && lens.x >= settings.margin + leftWidth + 1;
  const width = left ? leftWidth : full;
  const x = left ? settings.margin : gridWidth - settings.margin - width;
  const coversInset = inset && x + width > inset.x;
  const top = !left && coversInset ? inset.y + inset.height + 1 : settings.margin;
  return { x, width, top, maxHeight: Math.max(4, gridHeight - settings.margin - top), side: left ? 'left' : 'right' };
}

// Panel geometry and content: bottom-right, or bottom-left when the cursor stands under it; below the dashboard.
// `place` is where the cursor stands on the grid the panel is laid out on: the lens's own cell on a terminal, the
// cell the window's camera shows it at when the interface has a grid of its own (DESKTOP.md step 5).
function buildLensPanel(state, config, runtime, lens, place = lens) {
  if (!lens || !lens.open) return null;
  const settings = getLensSettings(config);
  if (!settings.enabled) return null;
  const gridWidth = Math.max(0, Number(runtime && runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime && runtime.gridHeight || 0));
  if (gridWidth < 24 || gridHeight < 8) return null;
  if (lens.detail) {
    const geometry = detailGeometry(settings, runtime, place, gridWidth, gridHeight);
    const lines = buildLensLines(state, config, lens, geometry.width - 4, geometry.maxHeight - 2);
    const height = lines.length + 2;
    const y = geometry.side === 'left' ? geometry.top : gridHeight - settings.margin - height;
    return { x: geometry.x, y, width: geometry.width, height, lines, title: lensTitle(state, config, lens, geometry.width), side: geometry.side, detail: true };
  }
  // A third of the map wide (at least the narrow width), at most panel_width.
  const share = Math.max(settings.panelMinWidth, Math.floor(gridWidth * settings.panelWidthShare));
  const width = Math.min(settings.panelWidth, share, gridWidth - 2 * settings.margin);
  if (width < 20) return null;
  const inset = runtime.mapInset;
  const top = inset ? inset.y + inset.height + 1 : settings.margin;
  const maxHeight = Math.max(4, Math.min(settings.panelMaxRows, gridHeight - settings.margin - top));
  const contentWidth = width - 4;
  const lines = buildLensLines(state, config, lens, contentWidth, maxHeight - 2);
  const height = lines.length + 2;
  const y = gridHeight - settings.margin - height;
  let x = gridWidth - settings.margin - width;
  // The cursor (and the cell around it) must stay visible: swap to the left corner when the panel would hide it.
  if (place.x >= x - 1 && place.x <= x + width && place.y >= y - 1 && place.y <= y + height) x = settings.margin;
  return { x, y, width, height, lines, title: lensTitle(state, config, lens), side: x === settings.margin ? 'left' : 'right' };
}

// Draw the panel over the grid in the dashboard's style, with its shadow.
function applyLensPanel(grid, panel, colors, config) {
  if (!panel) return;
  const enabled = Boolean(colors && colors.enabled !== false);
  const map = (colors && colors.map) || {};
  const reset = (colors && colors.reset) || '\x1b[0m';
  const put = (x, y, char, key) => {
    if (!grid[y] || grid[y][x] === undefined) return;
    grid[y][x] = enabled ? `${map[key] || map.menu_text || ''}${map.menu_background || ''}${char}${reset}` : char;
  };
  const { x: minX, y: minY, width, height } = panel;
  const maxX = minX + width - 1;
  const maxY = minY + height - 1;
  for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) put(x, y, ' ', 'menu_text');
  put(minX, minY, '╔', 'menu_border'); put(maxX, minY, '╗', 'menu_border');
  put(minX, maxY, '╚', 'menu_border'); put(maxX, maxY, '╝', 'menu_border');
  for (let x = minX + 1; x < maxX; x += 1) { put(x, minY, '═', 'menu_border'); put(x, maxY, '═', 'menu_border'); }
  for (let y = minY + 1; y < maxY; y += 1) { put(minX, y, '║', 'menu_border'); put(maxX, y, '║', 'menu_border'); }
  const title = ` ${panel.title} `;
  const shown = title.length > width - 4 ? `${title.slice(0, width - 5)}… ` : title;
  Array.from(shown).forEach((char, index) => put(minX + Math.max(1, Math.floor((width - shown.length) / 2)) + index, minY, char, HEADING));
  panel.lines.forEach((line, index) => {
    const y = minY + 1 + index;
    const text = padRight(line.text, width - 4);
    for (let col = 0; col < width - 4; col += 1) {
      const span = line.spans.find((entry) => col >= entry.start && col < entry.end);
      put(minX + 2 + col, y, text[col], span ? span.colorKey : 'menu_text');
    }
  });
  if (!enabled) return;
  const dim = getShadowDim(config);
  for (let y = minY + 1; y <= maxY + 1; y += 1) if (grid[y] && grid[y][maxX + 1] !== undefined) grid[y][maxX + 1] = dimCell(grid[y][maxX + 1], dim);
  if (grid[maxY + 1]) for (let x = minX + 1; x <= maxX; x += 1) if (grid[maxY + 1][x] !== undefined) grid[maxY + 1][x] = dimCell(grid[maxY + 1][x], dim);
}

module.exports = { buildLensPanel, applyLensPanel, buildLensLines, viewDepth };
