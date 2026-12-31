'use strict';

const defaultConfig = require('../../config.json');
const { createTerrain } = require('../state/terrain');
const { createSessionRandom, withSessionRandom } = require('../session/session_random');
const { updateSeason } = require('../simulation/season');
const { PREVIEW_CODES } = require('../session/persistence');
const { terrainGlyph } = require('../state/sea');
const { buildGridBase } = require('./map/grid');
const { applyColor, getColorConfig, dimCell, hasBackgroundColor } = require('./colors');
const { mapBackground } = require('./map/cartography');
const { buildSeasonalColorContext, resolveSeasonalTerrainColorKey } = require('./map/seasonal_colors');
const { t } = require('../i18n');
const { keycapInputs } = require('./panels/key_bar');
const { createFestive, dustWithSnow, festiveSettings } = require('./festive_menu');

// Three-row block letters for the title; each glyph is drawn with half blocks.
const LOGO_FONT = {
  N: ['█▄ █', '█ ▀█', '▀  ▀'],
  O: ['▄▀▀▄', '█  █', ' ▀▀ '],
  D: ['█▀▀▄', '█  █', '▀▀▀ '],
  E: ['█▀▀▀', '█▀▀ ', '▀▀▀▀'],
  W: ['█   █', '█ █ █', ' ▀ ▀ '],
  A: ['▄▀▀▄', '█▀▀█', '▀  ▀'],
  R: ['█▀▀▄', '█▀▀▄', '▀  ▀'],
  V: ['█   █', ' █ █ ', '  ▀  '],
  S: ['▄▀▀▀', ' ▀▀▄', '▀▀▀ '],
  ' ': [' ', ' ', ' '],
};
const LOGO = [0, 1, 2].map((row) => Array.from('NODE DWARVES').map((letter) => LOGO_FONT[letter][row]).join(' '));
const LOGO_WIDTH = Math.max(...LOGO.map((entry) => Array.from(entry).length));
const LOGO_KEYS = ['menu_logo_top', 'menu_logo_mid', 'menu_logo_low'];
const SMALL_TITLE = 'N O D E D W A R V E S';
const DIAMOND = '◆';
const HOLLOW_DIAMOND = '◇';
// The gems of a card row drawn as a share (the founding caravan's stores).
const GEMS = 10;
const POINTER = '►';
const SPARK = '▁▂▃▄▅▆▇█';
const TORCH_KEYS = ['menu_torch_a', 'menu_torch_b', 'menu_torch_c', 'menu_torch_b'];
const PREVIEW_TYPES = Object.fromEntries(Object.entries(PREVIEW_CODES).map(([type, code]) => [code, type]).reverse());
const WET = new Set(['river', 'lake', 'sea']);
let atlasCache = null;

// Read the menu presentation settings with safe bounds.
function getMenuSettings(config) {
  const raw = (config && config.startup && config.startup.menu) || {};
  const unit = (value, fallback) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback);
  const whole = (value, fallback, min) => (Number.isFinite(value) ? Math.max(min, Math.floor(value)) : fallback);
  const animations = raw.animations || {};
  return {
    backgroundDim: unit(raw.background_dim, 0.5),
    shadowDim: unit(raw.shadow_dim, 0.3),
    mainMaxWidth: whole(raw.main_max_width, 70, 24),
    listMaxWidth: whole(raw.list_max_width, 112, 30),
    listMaxHeight: whole(raw.list_max_height, 34, 10),
    scenarioMapScale: Number.isFinite((raw.scenario_map || {}).max_scale) ? Math.max(1, raw.scenario_map.max_scale) : 1,
    animations: animations.enabled !== false,
    frameMs: whole(animations.frame_ms, 250, 60),
    difficulty: Array.isArray(raw.difficulty) ? raw.difficulty : [],
  };
}

// Map a scenario difficulty label to its group, pip count and color key.
function resolveDifficulty(config, label) {
  const entry = getMenuSettings(config).difficulty.find((item) => item && item.label === label);
  return {
    label: String(label || 'Standard'),
    group: String(entry && entry.group || label || 'Standard'),
    pips: Math.max(0, Math.min(5, Math.floor(Number(entry && entry.pips) || 0))),
    color: String(entry && entry.color || 'menu_text'),
  };
}

// Small deterministic hash for the torches' flicker; never touches gameplay randomness.
function cellHash(x, y, frame) {
  let value = (Math.imul(x + 1, 73856093) ^ Math.imul(y + 1, 19349663) ^ Math.imul(frame + 1, 83492791)) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 1274126177) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

// The middle tick of the first winter, for the festive menu's world; the first tick without a winter.
function winterTick(config) {
  const seasons = config.seasons || {};
  const index = Array.isArray(seasons.order) ? seasons.order.indexOf('winter') : -1;
  return index < 0 ? 1 : Math.floor((index + 0.5) * Math.max(1, Number(seasons.durationTicks) || 1));
}

// Build the decorative world with the same terrain generator, symbols and seasonal palette as the game; in the festive
// season it is the same world in winter, with a dusting of snow.
function buildAtlas(config, width, height, colors, dim, festive = false) {
  if (atlasCache && atlasCache.config === config && atlasCache.width === width && atlasCache.height === height
      && atlasCache.colored === colors.enabled && atlasCache.dim === dim
      && atlasCache.festive === festive) return atlasCache;
  const atlasConfig = { ...config, display: { ...config.display,
    terrain: { ...config.display.terrain, enabled: true, seed: config.startup?.background_seed || 707 } } };
  const runtime = { gridWidth: width, gridHeight: height, mapInset: null };
  const terrain = withSessionRandom(createSessionRandom(707), () => createTerrain(atlasConfig, runtime));
  // Match the first playable frame; without a season, the grid falls back to saturated base colors.
  const atlasState = { terrain, tick: festive ? winterTick(atlasConfig) : 1, roads: null };
  updateSeason(atlasState, atlasConfig);
  const seasonal = buildSeasonalColorContext(atlasState, atlasConfig, terrain, colors);
  // The cartography's water and shading backgrounds fade with the land towards the map's own background.
  const ground = mapBackground(atlasConfig);
  let grid = buildGridBase(atlasState, atlasConfig, runtime, colors, '.').map((row) => row.map((cell) => dimCell(cell, dim, ground)));
  if (festive) grid = dustWithSnow(grid, terrain.types, colors, festiveSettings(config));
  atlasCache = { config, width, height, colored: colors.enabled, dim, festive, grid, terrain, seasonal, ground };
  return atlasCache;
}

// Wrap a plain UI string to a width, excluding terminal controls.
function wrapText(value, width) {
  const words = String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').split(/\s+/).filter(Boolean);
  const lines = [''];
  for (const word of words) {
    const last = lines.length - 1;
    if (lines[last] && lines[last].length + word.length + 1 > width) lines.push('');
    const index = lines.length - 1;
    lines[index] = `${lines[index]}${lines[index] ? ' ' : ''}${word}`.slice(0, Math.max(1, width));
  }
  return lines;
}

// Cut a string to a visible width, marking the cut with an ellipsis.
// Wrapped text cut to a number of lines: whole sentences when one fits, else the last line ends with an ellipsis.
function fitText(value, width, room) {
  const lines = wrapText(value, width);
  if (lines.length <= room) return lines;
  const sentences = String(value || '').match(/[^.!?]+[.!?]+(?:\s+|$)/g) || [];
  for (let count = sentences.length - 1; count > 0; count -= 1) {
    const shorter = wrapText(sentences.slice(0, count).join('').trim(), width);
    if (shorter.length <= room) return shorter;
  }
  const kept = lines.slice(0, room);
  kept[room - 1] = clip(`${kept[room - 1].replace(/[\s,;:]+$/, '')}…`, width);
  return kept;
}

function clip(value, width) {
  const chars = Array.from(String(value || '').replace(/[\x00-\x1f\x7f]/g, ' '));
  if (width <= 0) return '';
  return chars.length <= width ? chars.join('') : `${chars.slice(0, Math.max(0, width - 1)).join('')}…`;
}

// Resample a series to n points and draw it with eighth blocks.
function sparkline(values, width) {
  const list = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite);
  if (!list.length || width <= 0) return '';
  const count = Math.min(width, list.length);
  const points = Array.from({ length: count }, (_, index) =>
    list[Math.round(index * (list.length - 1) / Math.max(1, count - 1))]);
  const low = Math.min(...points); const high = Math.max(...points);
  return points.map((value) => SPARK[high === low ? 3 : Math.round((value - low) / (high - low) * 7)]).join('');
}

// Draw one frame of the start menu over the illustrated world without creating a game session.
// With `out` ({}), the places a pointer can press are left in it (the window's mouse, DESKTOP.md step 7): `out.hits`,
// each { x, y, width, height, input }, and `out.wheel`, the keys the wheel sends ({ up, down } or null): a row's bar brings its item to the selection with the arrow keys and confirms it
// with Enter once selected, a setting's ◄ and ► change it, a keycap sends its key; and `out.lines`, the frame's rows
// of cells as screen lines (`src/render/screen.js`), the same text `toAnsi()` gives (absent on a screen too small).
function renderStartMenu(model, width, height, suppliedConfig, out = null) {
  width = Math.max(1, Math.floor(width)); height = Math.max(1, Math.floor(height));
  if (width < 12 || height < 8) {
    return Array.from({ length: height }, (_, index) => (index === 0 ? 'NodeDwarves' : t(suppliedConfig, 'menu.resize')).slice(0, width).padEnd(width)).join('\n');
  }
  const config = suppliedConfig || defaultConfig;
  const colors = suppliedConfig ? getColorConfig(config) : { enabled: false };
  const menu = getMenuSettings(config);
  const frameIndex = Number.isFinite(model.frame) ? model.frame : null;
  // The day's festive moment (`festiveMoment`), chosen by the caller; none on an ordinary day.
  const moment = festiveSettings(config) ? model.festive || null : null;
  const atlas = buildAtlas(config, width, height, colors, colors.enabled ? menu.backgroundDim : 1, Boolean(moment));
  const rows = atlas.grid.map((row) => row.slice());
  const frameStyle = config.display.frame || {};
  const framed = width >= 30 && height >= 16;
  const put = (x, y, value, key = 'menu_text', backgroundKey = null) => {
    if (y < 0 || y >= height) return;
    Array.from(String(value).replace(/[\x00-\x1f\x7f]/g, ' ')).forEach((char, index) => {
      if (x + index < 0 || x + index >= width) return;
      if (!colors.enabled || !backgroundKey) {
        rows[y][x + index] = applyColor(char, key, colors);
        return;
      }
      // Background after foreground, so a custom foreground reset cannot expose the terminal default.
      const foreground = colors.map[key] || colors.map.menu_text || '';
      const background = colors.map[backgroundKey] || colors.map.menu_background || '';
      rows[y][x + index] = foreground + background + char + colors.reset;
    });
  };
  // The home screen and the colony door share the logo layout; a screen with a panel of its own (the Annals) draws it
  // with `model.drawPanel(ui)` inside the menu's panel; every other screen is a list.
  const custom = typeof model.drawPanel === 'function';
  const main = !custom && (model.screen || 'main') === 'main';
  const areaTop = framed ? 1 : 0;
  const areaHeight = height - (framed ? 2 : 0);
  // The shadow's cell is reserved in every color mode so switching colors never moves the panel.
  const shadow = width >= 40 ? 1 : 0;
  // A card with a grown map (the new colony's on a large screen) widens its panel to hold it, as tall as the screen.
  const mapColumns = main || custom ? 0 : Math.max(0, ...model.items.map((item) => Number(item.card && item.card.mapColumns) || 0));
  const panelWidth = custom ? Math.max(10, Math.min(Number(model.panelWidth) || width, width - (width >= 40 ? 4 : 2)))
    : main ? Math.max(10, Math.min(menu.mainMaxWidth, width - (width >= 40 ? 4 : 2)))
    : mapColumns ? Math.min(width - (width >= 40 ? 4 : 2), Math.max(listPanelWidth(config, width), mapColumns + 2 + LIST_COLUMN + 3 + 4))
      : listPanelWidth(config, width);
  const layout = main ? planMain(model, panelWidth - 4, areaHeight - 2 - shadow) : null;
  const listMax = Math.max(6, Math.min(mapColumns ? Infinity : menu.listMaxHeight, areaHeight - shadow - (areaHeight >= 20 ? 2 : 0)));
  const panelHeight = custom ? Math.max(6, Math.min(Number(model.panelHeight) || areaHeight, areaHeight - shadow))
    : main ? layout.rows + 2
    : Math.max(Math.min(14, listMax), Math.min(listMax, Math.max(estimateListBody(model, panelWidth - 4), Number(model.minBody) || 0) + 7));
  const left = Math.floor((width - panelWidth - shadow) / 2);
  const top = areaTop + Math.max(0, Math.floor((areaHeight - panelHeight - shadow) / 2));
  const panel = { left, top, width: panelWidth, height: panelHeight };

  const villages = drawVillages(rows, atlas, config, colors, menu, panel, width, height, framed);
  const festive = moment ? createFestive({ rows, types: atlas.terrain.types, villages, colors, config, moment, panel, width, height,
    framed, frame: menu.animations ? frameIndex : null, ground: atlas.ground }) : null;
  if (festive) festive.drawWorld();
  if (framed) {
    put(0, 0, (frameStyle.topLeft || '+') + (frameStyle.horizontal || '-').repeat(width - 2) + (frameStyle.topRight || '+'), 'frame');
    put(0, height - 1, (frameStyle.bottomLeft || '+') + (frameStyle.horizontal || '-').repeat(width - 2) + (frameStyle.bottomRight || '+'), 'frame');
    for (let y = 1; y < height - 1; y += 1) { put(0, y, frameStyle.vertical || '|', 'frame'); put(width - 1, y, frameStyle.vertical || '|', 'frame'); }
    put(3, 0, ` ${t(config, 'menu.world_title')} `, 'world_legacy_echo');
  }
  if (shadow && colors.enabled) {
    const maxX = width - (framed ? 2 : 1); const maxY = height - (framed ? 2 : 1);
    for (let y = top + 1; y <= Math.min(top + panelHeight, maxY); y += 1) {
      if (left + panelWidth <= maxX) rows[y][left + panelWidth] = dimCell(rows[y][left + panelWidth], menu.shadowDim);
    }
    if (top + panelHeight <= maxY) {
      for (let x = left + 1; x <= Math.min(left + panelWidth, maxX); x += 1) rows[top + panelHeight][x] = dimCell(rows[top + panelHeight][x], menu.shadowDim);
    }
  }
  drawPanelBox(put, panel, frameStyle);
  if (festive) festive.drawBorder(put, Boolean(layout && layout.spaced));
  // A ready-made coloured cell (a map preview's), inside the screen.
  const cell = (x, y, value) => { if (y >= 0 && y < height && x >= 0 && x < width) rows[y][x] = value; };
  const ui = { put, cell, panel, colors, config, festive, frameIndex, menu, x: left + 2, innerWidth: panelWidth - 4,
    hits: out ? [] : null, selected: model.selected };
  if (custom) model.drawPanel(ui);
  else if (main) drawMain(ui, model, layout);
  else drawList(ui, model);
  const stories = ` ${t(config, 'menu.stories')} `;
  if (framed && height >= 32 && width >= Array.from(stories).length + 20) {
    put(Math.max(2, width - Array.from(stories).length - 4), height - 1, stories, 'world_legacy_echo');
  }
  // A setting's arrows and the keycaps before the rows' bars, so a press on them is theirs.
  if (out) {
    out.hits = ui.hits.sort((a, b) => (a.priority || 0) - (b.priority || 0)).map(({ priority, ...hit }) => hit);
    // The wheel moves the selection through a screen's items.
    out.wheel = model.wheel !== undefined ? model.wheel
      : Array.isArray(model.items) && model.items.length > 1 ? { up: '\x1b[A', down: '\x1b[B' } : null;
    // The frame's rows of cells, for a host that takes screens of cells (DESKTOP.md step 8).
    out.lines = rows.map((cells) => ({ cells }));
  }
  return rows.map((rowCells) => rowCells.join('')).join('\n');
}

// Fill the panel with one solid background inside a double gold border.
function drawPanelBox(put, panel, frameStyle) {
  const { left, top, width, height } = panel;
  const horizontal = frameStyle.horizontal || '-'; const vertical = frameStyle.vertical || '|';
  for (let y = top; y < top + height; y += 1) put(left, y, ' '.repeat(width), 'menu_text', 'menu_background');
  const edge = (y, a, b) => put(left, y, a + horizontal.repeat(Math.max(0, width - 2)) + b, 'menu_border', 'menu_background');
  edge(top, frameStyle.topLeft || '+', frameStyle.topRight || '+');
  edge(top + height - 1, frameStyle.bottomLeft || '+', frameStyle.bottomRight || '+');
  for (let y = top + 1; y < top + height - 1; y += 1) {
    put(left, y, vertical, 'menu_border', 'menu_background');
    put(left + width - 1, y, vertical, 'menu_border', 'menu_background');
  }
  if (width >= 9) {
    const middle = left + Math.floor(width / 2) - 1;
    put(middle, top, ` ${DIAMOND} `, 'menu_border', 'menu_background');
    put(middle, top + height - 1, ` ${DIAMOND} `, 'menu_border', 'menu_background');
  }
}

// Width of the list screens' panel for a terminal width.
function listPanelWidth(config, width) {
  return Math.max(10, Math.min(getMenuSettings(config).listMaxWidth, width - (width >= 40 ? 4 : 2)));
}

// Choose the richest main-screen layout that fits the available rows.
function planMain(model, innerWidth, available) {
  const count = model.items.length;
  const bigLogo = innerWidth >= LOGO_WIDTH + 6;
  const modes = [
    { name: 'full', logo: bigLogo ? 3 : 1, spaced: true, tagline: true, detail: 2, divider: true },
    { name: 'tight', logo: bigLogo ? 3 : 1, spaced: false, tagline: true, detail: 2, divider: true },
    { name: 'compact', logo: 1, spaced: false, tagline: false, detail: 1, divider: true },
    { name: 'tiny', logo: 1, spaced: false, tagline: false, detail: 0, divider: false },
  ];
  const size = (mode, items) => (mode.spaced ? 5 : 0) + mode.logo + (mode.tagline ? 1 : 0) + (mode.divider ? 1 : 0)
    + items + mode.detail + 1;
  for (const mode of modes) {
    if (size(mode, count) <= available) return { ...mode, items: count, rows: size(mode, count) };
  }
  const tiny = modes[modes.length - 1];
  const items = Math.max(1, Math.min(count, available - size(tiny, 0)));
  return { ...tiny, items, rows: Math.max(1, Math.min(available, size(tiny, items))) };
}

// Centered text inside the panel.
function centerText(ui, y, value, key, backgroundKey = 'menu_background') {
  const text = clip(value, ui.innerWidth);
  ui.put(ui.x + Math.floor((ui.innerWidth - Array.from(text).length) / 2), y, text, key, backgroundKey);
}

// Title, tagline, menu bars with hints and hotkeys, detail and keycaps.
function drawMain(ui, model, layout) {
  const { put, panel } = ui;
  let y = panel.top + 1 + (layout.spaced ? 1 : 0);
  if (layout.logo === 3) {
    const logoLeft = ui.x + Math.floor((ui.innerWidth - LOGO_WIDTH) / 2);
    LOGO.forEach((line, index) => put(logoLeft, y + index, line, LOGO_KEYS[index], 'menu_background'));
    if (ui.festive) ui.festive.capLogo(logoLeft, y, LOGO[0]);
    const animated = ui.frameIndex !== null && ui.menu.animations;
    [logoLeft - 3, logoLeft + LOGO_WIDTH + 2].forEach((x, side) => {
      const phase = animated ? cellHash(side, 0, ui.frameIndex) : side;
      put(x, y + 1, '¡', TORCH_KEYS[phase % TORCH_KEYS.length], 'menu_background');
      put(x, y, animated && phase % 3 === 0 ? '∙' : '·', TORCH_KEYS[(phase >> 3) % TORCH_KEYS.length], 'menu_background');
    });
    y += 3;
  } else {
    centerText(ui, y, ui.innerWidth >= SMALL_TITLE.length ? SMALL_TITLE : 'NodeDwarves', 'menu_logo_mid');
    y += 1;
  }
  if (layout.spaced) y += 1;
  if (layout.tagline && ui.festive) {
    drawGreeting(ui, y, ui.festive.moment);
    y += 1;
  } else if (layout.tagline) {
    const tagline = t(ui.config, 'menu.tagline');
    centerText(ui, y, ui.innerWidth >= Array.from(tagline).length ? tagline : t(ui.config, 'menu.tagline_short'), 'menu_muted');
    y += 1;
  }
  if (layout.divider) { drawTitleDivider(ui, y, model.title); y += 1; }
  if (layout.spaced) y += 1;
  const offset = Math.max(0, Math.min(model.selected - Math.floor(layout.items / 2), model.items.length - layout.items));
  for (let index = offset; index < offset + layout.items && index < model.items.length; index += 1) {
    drawMenuBar(ui, y, model.items[index], index === model.selected, ui.x, ui.innerWidth, false, index);
    y += 1;
  }
  if (layout.spaced) y += 1;
  if (layout.detail) {
    const item = model.items[model.selected];
    const lines = wrapText(model.message || (item && item.detail) || '', ui.innerWidth).slice(0, layout.detail);
    lines.forEach((line, index) => centerText(ui, y + index, line, model.message ? 'alert_warning' : 'menu_muted'));
    y += layout.detail;
  }
  if (layout.spaced) y += 1;
  drawKeycaps(ui, panel.top + panel.height - 2, model.keys);
  // The game version sits on the bottom border, right of the centre ornament.
  const version = model.version ? ` ${model.version} ` : '';
  if (version && panel.width >= Array.from(version).length * 2 + 12) {
    put(panel.left + panel.width - 3 - Array.from(version).length, panel.top + panel.height - 1, version, 'menu_muted', 'menu_background');
  }
}

// The day's greeting in the tagline's place: two muted lines of the motto's kind, then the wish in gold (the wish alone
// where the whole does not fit).
function drawGreeting(ui, y, moment) {
  const lead = `${t(ui.config, `menu.festive.${moment.id}.lead`)} \u00b7 `;
  const wish = t(ui.config, `menu.festive.${moment.id}.wish`, { count: moment.count });
  const length = Array.from(lead + wish).length;
  if (length > ui.innerWidth) { centerText(ui, y, wish, 'menu_ornament'); return; }
  const start = ui.x + Math.floor((ui.innerWidth - length) / 2);
  ui.put(start, y, lead, 'menu_muted', 'menu_background');
  ui.put(start + Array.from(lead).length, y, wish, 'menu_border', 'menu_background');
}

// "──── TITLE ────" heading with ornament-colored rules.
function drawTitleDivider(ui, y, title) {
  const text = clip(title || '', Math.max(1, ui.innerWidth - 4));
  const length = Array.from(text).length;
  const rule = Math.max(0, Math.min(10, Math.floor((ui.innerWidth - length - 2) / 2)));
  const start = ui.x + Math.floor((ui.innerWidth - (length + rule * 2 + 2)) / 2);
  ui.put(start, y, '─'.repeat(rule) + ' ', 'menu_ornament', 'menu_background');
  ui.put(start + rule + 1, y, text, 'menu_heading', 'menu_background');
  ui.put(start + rule + 1 + length, y, ' ' + '─'.repeat(rule), 'menu_ornament', 'menu_background');
}

// The keys that bring item `index` to the selection (up or down arrows; the lists wrap, so any count lands there).
function selectKeys(ui, index) {
  const delta = index - (Number(ui.selected) || 0);
  return (delta > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(delta));
}

// One selectable bar: pointer, label, right-aligned hint and hotkey on a shared background; with `index` (the item's
// place in the list) its places a pointer can press.
function drawMenuBar(ui, y, item, selected, x, width, sub = false, index = null) {
  const background = selected ? 'menu_selected_background' : 'menu_background';
  ui.put(x, y, ' '.repeat(width), 'menu_text', background);
  if (!item) return;
  if (ui.hits && index !== null) ui.hits.push({ x, y, width, height: 1, input: selected ? '\r' : selectKeys(ui, index), priority: 2 });
  if (sub) {
    ui.put(x + 3, y, clip(item.sub, width - 4), item.tone === 'danger' ? 'menu_danger' : selected ? 'menu_selected_hint' : 'menu_muted', background);
    return;
  }
  const hotkey = item.hotkey ? String(item.hotkey) : '';
  const tail = hotkey ? 4 : 1;
  const labelKey = item.tone === 'danger' ? 'menu_danger' : selected ? 'menu_selected' : item.tone === 'muted' ? 'menu_muted' : 'menu_text';
  if (selected) ui.put(x + 1, y, POINTER, 'menu_selected', background);
  const label = clip(item.label, Math.max(1, width - 3 - tail));
  ui.put(x + 3, y, label, labelKey, background);
  const room = width - 3 - Array.from(label).length - tail - 2;
  if (item.hint && room >= 3) {
    // A hint too long for the bar gives way to its short form (a setting's value without its arrows).
    const full = item.hintShort && Array.from(item.hint).length > room ? item.hintShort : item.hint;
    const hint = clip(full, room);
    const hintX = x + width - tail - Array.from(hint).length;
    ui.put(hintX, y, hint, item.hintColor || (selected ? 'menu_selected_hint' : 'menu_muted'), background);
    // A setting's arrows change it, the row brought to the selection first.
    const chars = Array.from(hint);
    if (ui.hits && index !== null && chars[0] === '\u25c4' && chars[chars.length - 1] === '\u25ba') {
      const keys = selected ? '' : selectKeys(ui, index);
      ui.hits.push({ x: hintX, y, width: 2, height: 1, input: `${keys}\x1b[D`, priority: 1 });
      ui.hits.push({ x: hintX + chars.length - 2, y, width: 2, height: 1, input: `${keys}\x1b[C`, priority: 1 });
    }
  }
  if (hotkey) ui.put(x + width - 2, y, hotkey, selected ? 'menu_selected' : 'menu_hotkey', background);
}

// Key hints drawn as keycaps when colors are on, bracketed otherwise.
function drawKeycaps(ui, y, keys) {
  const list = Array.isArray(keys) && keys.length ? keys
    : [['↑↓', 'choose'], ['Enter', 'confirm'], ['Esc', 'back'], ['Q', 'quit']].map(([key, id]) => [key, t(ui.config, `menu.keys.${id}`)]);
  const parts = list.map(([key, label]) => ({ key: ui.colors.enabled ? ` ${key} ` : `[${key}]`, label: ` ${label}` }));
  const total = (items) => items.reduce((sum, part) => sum + Array.from(part.key).length + part.label.length, 0) + Math.max(0, items.length - 1) * 3;
  let visible = parts;
  while (visible.length > 1 && total(visible) > ui.innerWidth) visible = visible.slice(0, -1);
  let x = ui.x + Math.max(0, Math.floor((ui.innerWidth - total(visible)) / 2));
  visible.forEach((part, index) => {
    // The keycap and its label send its key (a keycap of several keys shared evenly between them).
    if (ui.hits) {
      const inputs = keycapInputs(list[index][0]);
      const length = Array.from(part.key).length + part.label.length;
      inputs.forEach((input, at) => {
        const from = x + Math.floor((at * length) / inputs.length);
        const to = x + Math.floor(((at + 1) * length) / inputs.length);
        ui.hits.push({ x: from, y, width: Math.max(1, to - from), height: 1, input, priority: 0 });
      });
    }
    ui.put(x, y, clip(part.key, ui.innerWidth), 'menu_key', ui.colors.enabled ? 'menu_key_background' : 'menu_background');
    x += Array.from(part.key).length;
    ui.put(x, y, clip(part.label, Math.max(0, ui.x + ui.innerWidth - x)), 'menu_muted', 'menu_background');
    x += part.label.length + (index < visible.length - 1 ? 3 : 0);
  });
}

// The widest a list screen's list column grows.
const LIST_COLUMN = 44;

// Column widths of a list screen for a given inner panel width.
function listColumns(innerWidth) {
  const twoColumns = innerWidth >= 64;
  const listWidth = twoColumns ? Math.max(26, Math.min(LIST_COLUMN, Math.floor(innerWidth * 0.42))) : innerWidth;
  return { twoColumns, listWidth, cardWidth: twoColumns ? innerWidth - listWidth - 3 : 0 };
}

// Rows a list screen body needs: the longer of the list and the tallest card, so the panel never jumps.
function estimateListBody(model, innerWidth) {
  const { twoColumns, cardWidth } = listColumns(innerWidth);
  const groups = new Set(model.items.map((item) => item.group).filter(Boolean)).size;
  const listRows = model.items.reduce((sum, item) => sum + (item.sub ? 2 : 1), 0) + groups;
  if (!twoColumns) return Math.max(1, listRows) + 2;
  const cardRows = model.items.reduce((most, item) => {
    const card = item.card || { title: item.label, text: item.detail };
    const rows = cardRowCount(card);
    const mapRows = cardMapRows(card);
    const room = mapRows ? 3 : 6;
    const text = card.text ? 1 + (card.reserveText ? room : Math.min(room, wrapText(card.text, cardWidth).length)) : 0;
    return Math.max(most, 1 + (card.subtitle ? 1 : 0) + text + (mapRows ? mapRows + 3 : 0) + (rows ? rows + 1 : 0));
  }, 0);
  return Math.max(listRows, cardRows) + 1;
}

// Two-column list screen: grouped list on the left, detail card on the right.
function drawList(ui, model) {
  const { put, panel } = ui;
  const titleY = panel.top + 1;
  centerText(ui, titleY, `${DIAMOND} ${model.title} ${DIAMOND}`, 'menu_heading');
  put(ui.x, titleY + 1, '─'.repeat(ui.innerWidth), 'menu_divider', 'menu_background');
  const footerY = panel.top + panel.height - 2;
  put(ui.x, footerY - 1, '─'.repeat(ui.innerWidth), 'menu_divider', 'menu_background');
  if (model.message) centerText(ui, footerY - 1, ` ${clip(model.message, ui.innerWidth - 2)} `, 'alert_warning');
  drawKeycaps(ui, footerY, model.keys);
  const bodyTop = titleY + 2;
  const bodyHeight = footerY - 1 - bodyTop;
  if (bodyHeight <= 0) return;
  const columns = listColumns(ui.innerWidth);
  const twoColumns = columns.twoColumns && bodyHeight >= 6;
  const listWidth = twoColumns ? columns.listWidth : ui.innerWidth;
  const detailRows = twoColumns || bodyHeight < 5 ? 0 : 2;
  drawListColumn(ui, model, ui.x, bodyTop, listWidth, bodyHeight - detailRows);
  if (twoColumns) {
    for (let y = bodyTop; y < bodyTop + bodyHeight; y += 1) put(ui.x + listWidth + 1, y, '│', 'menu_divider', 'menu_background');
    const item = model.items[model.selected];
    drawCard(ui, item && item.card, item, ui.x + listWidth + 3, bodyTop, ui.innerWidth - listWidth - 3, bodyHeight);
  } else if (detailRows) {
    const item = model.items[model.selected];
    wrapText(item && item.detail, ui.innerWidth).slice(0, detailRows)
      .forEach((line, index) => put(ui.x, bodyTop + bodyHeight - detailRows + index, line, 'menu_muted', 'menu_background'));
  }
}

// Scrollable list with group headings; two-row entries keep their second row with them.
function drawListColumn(ui, model, x, top, width, height) {
  const lines = [];
  let group = null;
  model.items.forEach((item, index) => {
    if (item.group && item.group !== group) {
      group = item.group;
      lines.push({ heading: item.group, color: item.groupColor });
    }
    lines.push({ item, index });
    if (item.sub) lines.push({ item, index, sub: true });
  });
  if (!lines.length) {
    ui.put(x + 1, top, clip(model.empty || 'Nothing here yet.', width - 2), 'menu_muted', 'menu_background');
    return;
  }
  const first = lines.findIndex((line) => line.index === model.selected);
  const last = lines.length - 1 - [...lines].reverse().findIndex((line) => line.index === model.selected);
  let start = 0;
  if (lines.length > height && first >= 0) {
    const headingBefore = first > 0 && lines[first - 1].heading ? 1 : 0;
    start = Math.max(0, Math.min(first - headingBefore - Math.floor((height - (last - first + 1)) / 2), lines.length - height));
  }
  lines.slice(start, start + height).forEach((line, offset) => {
    const y = top + offset;
    if (line.heading) {
      ui.put(x, y, ' '.repeat(width), 'menu_text', 'menu_background');
      ui.put(x + 1, y, '── ', 'menu_divider', 'menu_background');
      ui.put(x + 4, y, clip(String(line.heading).toUpperCase(), width - 5), line.color || 'menu_ornament', 'menu_background');
      return;
    }
    drawMenuBar(ui, y, line.item, line.index === model.selected, x, width, line.sub, line.index);
  });
  if (start > 0) ui.put(x + width - 1, top, '▲', 'menu_ornament', lines[start].index === model.selected ? 'menu_selected_background' : 'menu_background');
  if (start + height < lines.length) {
    const bottom = lines[start + height - 1];
    ui.put(x + width - 1, top + height - 1, '▼', 'menu_ornament', bottom.index === model.selected ? 'menu_selected_background' : 'menu_background');
  }
}

// Detail card: title with badge, subtitle, text, optional mini-map and labelled value rows.
function drawCard(ui, card, item, x, top, width, height) {
  const { put } = ui;
  const bottom = top + height;
  let y = top;
  const source = card || { title: item && item.label, text: item && item.detail };
  if (!item) return;
  const badge = source.badge ? clip(source.badge.text, Math.max(0, width - 4)) : '';
  put(x, y, clip(String(source.title || '').toUpperCase(), width - (badge ? Array.from(badge).length + 2 : 0)), 'menu_heading', 'menu_background');
  if (badge) put(x + width - Array.from(badge).length, y, badge, source.badge.color || 'menu_muted', 'menu_background');
  y += 1;
  if (source.subtitle && y < bottom) { put(x, y, clip(source.subtitle, width), 'menu_muted', 'menu_background'); y += 1; }
  const rows = Array.isArray(source.rows) ? source.rows : [];
  const reserved = rows.length + (rows.length ? 1 : 0);
  const mapRows = cardMapRows(source);
  if (source.text && y + 1 < bottom - reserved) {
    y += 1;
    const room = Math.max(1, Math.min(mapRows ? 3 : 6, bottom - reserved - y));
    const lines = fitText(source.text, width, room);
    lines.forEach((line) => { put(x, y, line, 'menu_text', 'menu_background'); y += 1; });
    // A card that reserves its text's room keeps its map in place whatever the length of the text shown.
    if (source.reserveText) y += room - lines.length;
  }
  const boxHeight = Math.min(mapRows + 2, bottom - reserved - y - 1);
  if (source.preview && mapRows && boxHeight >= 5 && width >= 12) {
    // A coloured preview keeps the map's shape, with its caption below it.
    y += 1;
    const box = previewBox(source.preview, width, boxHeight - 1);
    const mapTop = y;
    drawPreviewMap(ui, source.preview, x, y, width, box);
    y += box.rows + 2;
    if (source.mapCaption) centerIn(ui, x, y, width, source.mapCaption, 'menu_ornament');
    y += 1;
    // A card that keeps its map's rows (the new colony's) leaves the rows below where the survey note left them.
    if (source.keepMapRows) y = Math.max(y, mapTop + boxHeight - 1);
  } else if (mapRows && boxHeight >= 4 && width >= 12) {
    y += 1;
    if (Array.isArray(source.map)) drawMiniMap(ui, source.map, x, y, width, boxHeight);
    else drawMapPlaceholder(ui, source.mapNote || '', x, y, width, boxHeight);
    if (source.mapCaption && width >= 16) put(x + 2, y, clip(` ${source.mapCaption} `, width - 4), 'menu_ornament', 'menu_background');
    y += boxHeight;
  }
  if (!rows.length) return;
  y += 1;
  drawCardRows(ui, rows, x, y, width, bottom);
}

// Text centred in a column of the card.
function centerIn(ui, x, y, width, value, key) {
  const text = clip(value, width);
  ui.put(x + Math.floor((width - Array.from(text).length) / 2), y, text, key, 'menu_background');
}

// The cells a map preview fills inside `width` x `height` (its border included), the map's shape kept: map cells
// and screen cells have the same shape.
function previewBox(preview, width, height) {
  const ratio = preview.width / Math.max(1, preview.height);
  const columns = Math.max(1, Math.min(width - 2, Math.round((height - 2) * ratio)));
  const rows = Math.max(1, Math.min(height - 2, Math.round(columns / ratio)));
  return { columns, rows };
}

// A map preview shrunk into its box, framed and centred in the card: each screen cell shows one cell of its block of
// map cells, a river when the block has one, else a cell of the block's most common kind of land; cells without a
// background stand on the map's own background, and without colours only the glyphs are drawn.
// `preview` = { cells: rows of coloured cells, kinds: rows of land kinds, river: the river's kind, width, height,
// background: the picture's own background }.
function drawPreviewMap(ui, preview, x, y, width, box) {
  const { put, colors } = ui;
  const left = x + Math.floor((width - box.columns - 2) / 2);
  put(left, y, `┌${'─'.repeat(box.columns)}┐`, 'menu_divider', 'menu_background');
  put(left, y + box.rows + 1, `└${'─'.repeat(box.columns)}┘`, 'menu_divider', 'menu_background');
  const ground = colors.enabled ? `\x1b[48;2;${(preview.background || mapBackground(ui.config)).join(';')}m` : '';
  for (let row = 0; row < box.rows; row += 1) {
    put(left, y + 1 + row, '│', 'menu_divider', 'menu_background');
    put(left + box.columns + 1, y + 1 + row, '│', 'menu_divider', 'menu_background');
    const top = Math.floor(row * preview.height / box.rows);
    const bottom = Math.max(top + 1, Math.floor((row + 1) * preview.height / box.rows));
    for (let column = 0; column < box.columns; column += 1) {
      const first = Math.floor(column * preview.width / box.columns);
      const last = Math.max(first + 1, Math.floor((column + 1) * preview.width / box.columns));
      const [cellX, cellY] = previewPick(preview, first, last, top, bottom);
      const source = String((preview.cells[cellY] || [])[cellX] ?? ' ');
      let value;
      if (!colors.enabled) value = source.replace(/\x1b\[[0-9;]*m/g, '') || ' ';
      else if (hasBackgroundColor(source)) value = source;
      else value = source.replace(/^((?:\x1b\[[0-9;]*m)*)/, `$1${ground}`) + colors.reset;
      ui.cell(left + 1 + column, y + 1 + row, value);
    }
  }
}

// The map cell a block shows: its first river cell, else the first cell of its most common kind of land.
function previewPick(preview, first, last, top, bottom) {
  const counts = new Map();
  let best = null; let bestCount = 0;
  for (let cellY = top; cellY < bottom; cellY += 1) {
    const kinds = preview.kinds[cellY] || [];
    for (let cellX = first; cellX < last; cellX += 1) {
      const kind = kinds[cellX];
      if (kind === preview.river) return [cellX, cellY];
      const entry = counts.get(kind) || { count: 0, at: [cellX, cellY] };
      entry.count += 1;
      counts.set(kind, entry);
      if (entry.count > bestCount) { bestCount = entry.count; best = entry.at; }
    }
  }
  return best || [first, top];
}

// A map preview shrunk to at most `width` x `height` cells with its shape kept, each cell the one `previewPick`
// chooses in its block (E282: the new colony's card is the map the game draws, carried small to the menu).
function shrinkPreview(preview, width, height) {
  const ratio = preview.width / Math.max(1, preview.height);
  let columns = Math.min(preview.width, Math.max(1, width));
  let rows = Math.max(1, Math.round(columns / ratio));
  if (rows > height) {
    rows = Math.min(preview.height, Math.max(1, height));
    columns = Math.max(1, Math.min(preview.width, Math.round(rows * ratio)));
  }
  const cells = [];
  const kinds = [];
  for (let row = 0; row < rows; row += 1) {
    const top = Math.floor(row * preview.height / rows);
    const bottom = Math.max(top + 1, Math.floor((row + 1) * preview.height / rows));
    const cellRow = [];
    const kindRow = [];
    for (let column = 0; column < columns; column += 1) {
      const first = Math.floor(column * preview.width / columns);
      const last = Math.max(first + 1, Math.floor((column + 1) * preview.width / columns));
      const [cellX, cellY] = previewPick(preview, first, last, top, bottom);
      cellRow.push((preview.cells[cellY] || [])[cellX] ?? ' ');
      kindRow.push((preview.kinds[cellY] || [])[cellX] ?? 0);
    }
    cells.push(cellRow);
    kinds.push(kindRow);
  }
  return { ...preview, cells, kinds, width: columns, height: rows };
}

// A list card's map on a large screen (the desktop window): its usual size (`base`) grown with the screen, its shape
// kept, up to `scale` times, as large as a panel holding the list, the card's text and rows (the rows it reserves
// included) and the map fits the screen; null where it would not grow, so a screen of the terminal's usual sizes draws
// the card as before.
function grownMapSize(base, width, height, card, scale) {
  if (!(scale > 1) || !card) return null;
  const framed = width >= 30 && height >= 16;
  const areaHeight = height - (framed ? 2 : 0);
  const shadow = width >= 40 ? 1 : 0;
  const panelRows = areaHeight - shadow - (areaHeight >= 20 ? 2 : 0);
  const rows = cardRowCount(card);
  // The panel: its frame, title and footer (7), the body's last row, the card's title, subtitle, text (at most four
  // rows), the map's border and blank rows (3) and the rows below it.
  const roomRows = panelRows - 7 - 1 - (1 + (card.subtitle ? 1 : 0) + (card.text ? 4 : 0) + 3 + (rows ? rows + 1 : 0));
  const roomColumns = width - (width >= 40 ? 4 : 2) - 4 - LIST_COLUMN - 3 - 2;
  const grow = Math.min(scale, roomColumns / base.width, roomRows / base.height);
  if (!(grow > 1)) return null;
  return { width: Math.floor(base.width * grow), height: Math.floor(base.height * grow) };
}

// The new colony's map: the save preview's size (`base`, from `persistence.preview_width` x `preview_height`) grown up
// to `startup.menu.scenario_map.max_scale` times.
function scenarioMapSize(config, base, width, height, card) {
  return grownMapSize(base, width, height, card, getMenuSettings(config).scenarioMapScale);
}

// The columns a list card's map has on the usual panel (`startup.menu.list_max_width`), its border left out: the map
// studio's preview grows from this width and its card's `preview_rows`.
function cardMapColumns(config) {
  return Math.max(1, listColumns(getMenuSettings(config).listMaxWidth - 4).cardWidth - 2);
}

// The rows a card's value rows take: those it has, or more when it reserves room for rows still to come (the map
// studio's progress and saved files), so its panel never grows when they appear.
function cardRowCount(card) {
  const rows = Array.isArray(card.rows) ? card.rows.length : 0;
  return Math.max(rows, Number.isInteger(card.reserveRows) ? card.reserveRows : 0);
}

// Map rows a card reserves: its map, or the size promised while the map is still being drawn.
function cardMapRows(card) {
  if (Array.isArray(card.map)) return card.map.length;
  return Number.isInteger(card.mapRows) && card.mapRows > 0 ? card.mapRows : 0;
}

// Labelled value rows: plain values, bars, sparklines, icon counts and section headings.
function drawCardRows(ui, rows, x, y, width, bottom) {
  const { put } = ui;
  const iconPad = rows.some((row) => row.icon) ? 2 : 0;
  const labelWidth = Math.min(12, Math.max(...rows.map((row) => (row.heading ? 0 : String(row.label || '').length))) + 2);
  // A fixed minimum keeps value columns still while the selection moves between cards.
  const leadWidth = rows.some((row) => row.lead !== undefined)
    ? Math.max(4, ...rows.map((row) => (row.lead === undefined ? 0 : String(row.lead).length))) : 0;
  rows.forEach((row) => {
    if (y >= bottom) return;
    if (row.heading) {
      put(x, y, clip(row.heading, width), 'menu_ornament', 'menu_background');
      y += 1;
      return;
    }
    if (row.icon) put(x, y, row.icon, row.iconColor || row.color || 'menu_value', 'menu_background');
    put(x + iconPad, y, clip(row.label, labelWidth - 1), 'menu_muted', 'menu_background');
    let valueX = x + iconPad + labelWidth;
    if (row.lead !== undefined) {
      put(valueX, y, String(row.lead).padStart(leadWidth), 'menu_value', 'menu_background');
      valueX += leadWidth + 2;
    }
    const room = x + width - valueX;
    if (Number.isInteger(row.icons) && row.symbol) {
      const shown = Math.max(0, Math.min(row.icons, room - 2));
      put(valueX, y, row.symbol.repeat(shown), row.color || 'menu_value', 'menu_background');
      if (shown < row.icons) put(valueX + shown, y, '+', 'menu_muted', 'menu_background');
    } else if (Number.isFinite(row.bar) && row.gems) {
      // A share as a row of gems, like the difficulty's pips: ◆ for each tenth, ◇ for the rest, any share at least one.
      const noteWidth = row.note ? Array.from(String(row.note)).length + 1 : 0;
      const cells = Math.max(4, Math.min(GEMS, room - noteWidth - 1));
      const share = Math.max(0, Math.min(1, row.bar));
      const filled = share > 0 ? Math.max(1, Math.round(share * cells)) : 0;
      put(valueX, y, DIAMOND.repeat(filled) + HOLLOW_DIAMOND.repeat(cells - filled), row.color || 'menu_value', 'menu_background');
      if (row.note) put(valueX + cells + 1, y, clip(row.note, Math.max(0, room - cells - 1)), row.noteColor || 'menu_muted', 'menu_background');
    } else if (Number.isFinite(row.bar)) {
      const noteWidth = row.note ? Array.from(String(row.note)).length + 1 : 0;
      const tailWidth = row.lead !== undefined ? noteWidth : 5;
      const cells = Math.max(4, Math.min(row.lead !== undefined ? 16 : 12, room - tailWidth - 1));
      const filled = Math.round(Math.max(0, Math.min(1, row.bar)) * cells);
      put(valueX, y, '\u2588'.repeat(filled), row.color || 'menu_value', 'menu_background');
      put(valueX + filled, y, '\u2591'.repeat(cells - filled), 'menu_divider', 'menu_background');
      const tail = row.lead !== undefined ? row.note : `${Math.round(row.bar * 100)}%`;
      if (tail) put(valueX + cells + 1, y, clip(tail, Math.max(0, room - cells - 1)), row.lead !== undefined ? row.noteColor || 'menu_muted' : 'menu_value', 'menu_background');
    } else if (Array.isArray(row.spark)) {
      const line = sparkline(row.spark, Math.max(4, Math.min(16, room - 6)));
      put(valueX, y, line, row.color || 'menu_value', 'menu_background');
      put(valueX + Array.from(line).length + 1, y, clip(row.value, room - Array.from(line).length - 1), 'menu_value', 'menu_background');
    } else if (row.value !== undefined) {
      put(valueX, y, clip(row.value, room), row.color || 'menu_value', 'menu_background');
    }
    y += 1;
  });
}

// Framed empty map box with a centered note, used while a preview is drawn or when none exists.
function drawMapPlaceholder(ui, note, x, y, width, height) {
  const { put } = ui;
  put(x, y, '\u250c' + '\u2500'.repeat(width - 2) + '\u2510', 'menu_divider', 'menu_background');
  put(x, y + height - 1, '\u2514' + '\u2500'.repeat(width - 2) + '\u2518', 'menu_divider', 'menu_background');
  for (let row = 1; row < height - 1; row += 1) {
    put(x, y + row, '\u2502', 'menu_divider', 'menu_background');
    put(x + width - 1, y + row, '\u2502', 'menu_divider', 'menu_background');
  }
  const text = clip(note, width - 4);
  put(x + Math.floor((width - Array.from(text).length) / 2), y + Math.floor(height / 2), text, 'menu_muted', 'menu_background');
}

// Framed mini-map of a save, resampled from its stored terrain codes.
function drawMiniMap(ui, map, x, y, width, height) {
  const { put, config, colors } = ui;
  put(x, y, '┌' + '─'.repeat(width - 2) + '┐', 'menu_divider', 'menu_background');
  put(x, y + height - 1, '└' + '─'.repeat(width - 2) + '┘', 'menu_divider', 'menu_background');
  const innerWidth = width - 2; const innerHeight = height - 2;
  const mapHeight = map.length; const mapWidth = Math.max(...map.map((row) => String(row).length));
  const symbols = (config.display.terrain && config.display.terrain.symbols) || {};
  for (let row = 0; row < innerHeight; row += 1) {
    put(x, y + 1 + row, '│', 'menu_divider', 'menu_background');
    put(x + width - 1, y + 1 + row, '│', 'menu_divider', 'menu_background');
    const source = String(map[Math.min(mapHeight - 1, Math.floor(row * mapHeight / innerHeight))] || '');
    for (let column = 0; column < innerWidth; column += 1) {
      const code = source[Math.min(source.length - 1, Math.floor(column * mapWidth / innerWidth))] || '.';
      let symbol = ' '; let key = 'menu_muted';
      if (code === 'X') { symbol = config.symbols.house || 'H'; key = 'house'; }
      else if (PREVIEW_TYPES[code]) {
        const type = PREVIEW_TYPES[code];
        const mountain = config.display.terrain && config.display.terrain.mountainSymbols;
        // Rivers read as water at this scale; stone uses the mountain shading glyph like the map.
        symbol = (type === 'river' ? symbols.water || symbols.lake : null) || terrainGlyph(symbols, type)
          || (type === 'stone' && mountain && mountain.medium) || '.';
        key = colors.map && colors.map[`terrain_${type}`] ? `terrain_${type}` : 'menu_muted';
      }
      put(x + 1 + column, y + 1 + row, symbol, key, 'menu_background');
    }
  }
}

// Villages and roads drawn only where they fit beside the panel; the world behind the menu stands still. Returns the
// villages drawn (their centres and names).
function drawVillages(rows, atlas, config, colors, menu, panel, width, height, framed) {
  const overlay = colors.enabled ? Math.sqrt(menu.backgroundDim) : 1;
  const margin = framed ? 1 : 0;
  const inside = (x, y) => x > margin && y > margin && x < width - 1 - margin && y < height - 1 - margin;
  const covered = (x, y) => x >= panel.left - 1 && x <= panel.left + panel.width + 1 && y >= panel.top - 1 && y <= panel.top + panel.height + 1;
  const tile = (x, y, symbol, key) => {
    if (inside(x, y) && !covered(x, y)) rows[y][x] = dimCell(applyColor(symbol, key, colors), overlay);
  };
  const candidates = [
    { x: 0.12, y: 0.3, name: 'COPPERHEARTH', side: 0 }, { x: 0.13, y: 0.78, name: 'THE LOWER HALLS', side: 0 },
    { x: 0.88, y: 0.28, name: 'OLD STONEGATE', side: 1 }, { x: 0.86, y: 0.76, name: 'IRONMERE', side: 1 },
  ].map((entry) => ({ ...entry, x: Math.round(width * entry.x), y: Math.round(height * entry.y) }));
  const villages = candidates.filter(({ x, y, name }) => {
    const half = Math.ceil(Math.max(name.length, 9) / 2);
    for (let dy = -3; dy <= 2; dy += 1) {
      for (let dx = -half; dx <= half; dx += 1) if (!inside(x + dx, y + dy) || covered(x + dx, y + dy)) return false;
    }
    return true;
  });
  const path = [];
  for (let index = 1; index < villages.length; index += 1) {
    const a = villages[index - 1]; const b = villages[index];
    // Roads stay on one side of the panel: down from the upper village, then across to the lower one.
    if (a.side !== b.side || b.y - a.y < 8) continue;
    for (let y = a.y + 3; y <= b.y - 4; y += 1) path.push([a.x, y]);
    const stepX = Math.sign(b.x - a.x);
    for (let x = a.x + stepX; stepX && x !== b.x + stepX; x += stepX) path.push([x, b.y - 4]);
  }
  for (const [x, y] of path) {
    const wet = WET.has(atlas.terrain.types[y] && atlas.terrain.types[y][x]);
    tile(x, y, wet ? '=' : '+', wet ? 'terrain_bridge' : 'terrain_road');
  }
  for (const village of villages) {
    const { x, y, name } = village;
    Array.from(name).forEach((char, index) => tile(x - Math.floor(name.length / 2) + index, y - 3, char, 'world_legacy_echo'));
    ['+---+---+', '|   |   |', '+---+---+'].forEach((line, row) => Array.from(line).forEach((char, index) => tile(x - 4 + index, y - 2 + row, char, 'terrain_stone')));
    tile(x - 2, y - 1, config.symbols.house, 'house');
    tile(x + 2, y - 1, config.symbols.brewery, 'brewery');
    tile(x + 4, y + 1, config.symbols.dwarf, 'dwarf');
    for (let dx = -4; dx <= 3; dx += 1) {
      const key = resolveSeasonalTerrainColorKey(atlas.seasonal, 'fertile', x + dx, y + 2, 'terrain_fertile');
      tile(x + dx, y + 2, ':', key);
    }
  }
  return villages;
}


module.exports = { renderStartMenu, getMenuSettings, resolveDifficulty, sparkline, dimCell, estimateListBody, listPanelWidth,
  scenarioMapSize, grownMapSize, cardMapColumns, clip, wrapText, fitText, drawKeycaps, drawTitleDivider, shrinkPreview };
