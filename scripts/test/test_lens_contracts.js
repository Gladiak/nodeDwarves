#!/usr/bin/env node
'use strict';

// Lens ([x]) contracts: the cursor stays on the map and steps over the dashboard, Shift moves by shift_step,
// Tab visits the points of interest nearest first, following keeps the cursor on its dwarf, the panel swaps
// corner when the cursor stands under it and fits its rows at 80x24, 120x40 and 180x56 in every language with
// no raw key, every terrain and building of the games has a name, the thematic tints keep every glyph, are
// frame-stable and stay off underground and without colours, events place the lens, the key bar shows the lens
// keys, and the lens is presentation only: no Math.random, no state change.

const assert = require('assert');
const { loadConfig } = require('../../src/config');
const { buildRuntime, isMapInsetCell } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { renderFrame } = require('../../src/render');
const { resolveKeyBarKeys } = require('../../src/render/panels/key_bar');
const { availableLanguages, localeTable } = require('../../src/i18n');
const {
  getLensSettings, createLens, openLens, closeLens, moveLens, lensGoHome, cycleLensTarget, toggleLensFollow, syncLens,
  setLensTheme, lensTargetOfEvent, dwarvesAt, pointsOfInterest, lensCellAllowed, lensHomeCell, toggleLensDetail,
} = require('../../src/render/lens/lens');
const { lensItems, itemKeyOf, startItem, cycleDetailItem, detailDwarfId } = require('../../src/render/lens/lens_detail');
const { buildLensPanel } = require('../../src/render/lens/lens_panel');
const { tintCell, cursorCell } = require('../../src/render/lens/lens_map');
const { eventLogEntryAt } = require('../../src/render/panels/event_log_panel');
const { createTimeControls, setManualPause, toggleManualPause } = require('../../src/runtime/time_controls');

const SIZES = [[80, 24], [120, 40], [180, 56]];
const RAW_KEY = /\b(?:lens|hud|panels)\.[a-z_]+\.[a-z_.]+/;
const strip = (value) => String(value || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// A seeded game at a terminal size, played for `ticks`.
function playedSession(columns, rows, ticks, seed = 4242) {
  const config = loadConfig();
  const session = createGameSession(config, buildRuntime(config.display, { columns, rows }), { scenarioId: 'free', seed });
  for (let tick = 0; tick < ticks; tick += 1) advanceGameSession(session);
  session.state.ui = session.state.ui || {};
  return session;
}

// Run `fn` with Math.random forbidden and check it left the state as it found it.
function pure(state, label, fn) {
  const before = JSON.stringify(state);
  const random = Math.random;
  Math.random = () => { throw new Error(`${label}: the lens drew Math.random`); };
  try { return fn(); } finally {
    Math.random = random;
    assert.equal(JSON.stringify(state), before, `${label}: the lens changed the game state`);
  }
}

// Settings resolve with bounds; the lens opens at the village centre and closes clean.
function checkSettingsAndOpen(session) {
  const settings = getLensSettings(session.config);
  assert.equal(settings.enabled, true, 'lens disabled by default');
  assert.equal(settings.autoPause, true, 'the lens does not pause by default');
  assert.equal(settings.themes.length, 6, 'six thematic tints expected');
  assert.deepEqual(settings.themes.map((theme) => theme.key), ['1', '2', '3', '4', '5', '6'], 'tints keyed 1-6');
  const lens = createLens();
  assert.equal(lens.open, false);
  openLens(lens, session.state, session.runtime);
  const home = lensHomeCell(session.state, session.runtime);
  assert.deepEqual({ x: lens.x, y: lens.y }, home, 'the lens does not open at the village centre');
  assert(lensCellAllowed(session.runtime, lens.x, lens.y), 'the lens opened on a cell it may not stand on');
  lens.pausedByLens = true;
  lens.theme = 'forest';
  assert.equal(closeLens(lens), true, 'closing does not report the lens pause');
  assert.equal(lens.open, false);
  assert.equal(lens.theme, null, 'the tint outlives the lens');
}

// Movement: every step lands on an allowed cell, the dashboard is stepped over, the edge stops, Shift moves further.
function checkMovement(session) {
  const { runtime, state } = session;
  const lens = openLens(createLens(), state, runtime);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    lensGoHome(lens, state, runtime);
    for (let step = 0; step < runtime.gridWidth + runtime.gridHeight; step += 1) {
      moveLens(lens, runtime, dx, dy);
      assert(lensCellAllowed(runtime, lens.x, lens.y), `cursor on a forbidden cell ${lens.x},${lens.y}`);
    }
    if (dx > 0) assert.equal(lens.x, runtime.gridWidth - 1, 'the cursor did not reach the right edge');
    if (dx < 0) assert.equal(lens.x, 0, 'the cursor did not reach the left edge');
    if (dy > 0) assert.equal(lens.y, runtime.gridHeight - 1, 'the cursor did not reach the bottom edge');
    if (dy < 0) assert.equal(lens.y, 0, 'the cursor did not reach the top edge');
    assert.equal(moveLens(lens, runtime, dx, dy), false, 'the cursor moved past the map edge');
  }
  const inset = runtime.mapInset;
  assert(inset && inset.width > 0, 'the test needs the map dashboard');
  // Walk right along a row crossing the dashboard: the cursor jumps from its left side to its right side.
  const row = inset.y + 1;
  Object.assign(lens, { x: inset.x - 1, y: row });
  moveLens(lens, runtime, 1, 0);
  const pastInset = inset.x + inset.width;
  if (pastInset < runtime.gridWidth) assert.equal(lens.x, pastInset, 'the cursor did not step over the dashboard');
  else assert.equal(lens.x, inset.x - 1, 'the cursor entered the dashboard at the map edge');
  assert(!isMapInsetCell(runtime, lens.x, lens.y), 'the cursor stands inside the dashboard');
  const step = getLensSettings(session.config).shiftStep;
  Object.assign(lens, { x: 2, y: runtime.gridHeight - 2 });
  moveLens(lens, runtime, 1, 0, step);
  assert.equal(lens.x, 2 + step, 'Shift does not move shift_step cells');
}

// Tab visits every point of interest once, nearest first from where it started; Shift+Tab goes back.
function checkPointsOfInterest(session) {
  const { runtime, state } = session;
  const lens = openLens(createLens(), state, runtime);
  const anchor = { x: lens.x, y: lens.y };
  const points = pointsOfInterest(state, runtime).filter((point) => point.x !== anchor.x || point.y !== anchor.y);
  assert(points.length > 5, 'too few points of interest to test');
  const seen = new Set();
  let last = -1;
  for (let index = 0; index < points.length; index += 1) {
    assert(cycleLensTarget(lens, state, runtime, 1), 'Tab found nothing');
    const key = `${lens.x},${lens.y}`;
    assert(!seen.has(key), `Tab visited ${key} twice in one round`);
    seen.add(key);
    assert(lensCellAllowed(runtime, lens.x, lens.y), 'Tab landed on a forbidden cell');
    const distance = Math.abs(lens.x - anchor.x) + Math.abs(lens.y - anchor.y);
    assert(distance >= last, 'Tab does not go nearest first');
    last = distance;
  }
  const lastCell = `${lens.x},${lens.y}`;
  cycleLensTarget(lens, state, runtime, 1);
  cycleLensTarget(lens, state, runtime, -1);
  assert.equal(`${lens.x},${lens.y}`, lastCell, 'Shift+Tab does not step back');
  moveLens(lens, runtime, 1, 0);
  assert.equal(lens.poi, null, 'moving does not restart the jumps from the new cell');
}

// Following keeps the cursor on the dwarf while time runs; moving stops it.
function checkFollow(session) {
  const { runtime, state } = session;
  const lens = openLens(createLens(), state, runtime);
  const dwarf = state.dwarves.find((entry) => !entry.guildPartyId && lensCellAllowed(runtime, entry.x, entry.y));
  Object.assign(lens, { x: dwarf.x, y: dwarf.y });
  assert.equal(toggleLensFollow(lens, state), dwarvesAt(state, dwarf.x, dwarf.y)[0].id, 'f does not follow the dwarf here');
  const followed = state.dwarves.find((entry) => entry.id === lens.followId);
  for (let tick = 0; tick < 40; tick += 1) advanceGameSession(session);
  syncLens(lens, session.state, runtime);
  if (lens.followId) assert.deepEqual({ x: lens.x, y: lens.y }, { x: followed.x, y: followed.y }, 'the cursor lost its dwarf');
  moveLens(lens, runtime, 1, 0);
  assert.equal(lens.followId, null, 'moving does not stop following');
  Object.assign(lens, { x: dwarf.x, y: dwarf.y });
  toggleLensFollow(lens, state);
  assert.equal(toggleLensFollow(lens, state), null, 'f again does not stop following');
}

// The panel at every size and language: inside the map, below the dashboard, rows within width, no raw key, and
// in the other corner when the cursor stands under it.
function checkPanel(session, label) {
  const { runtime, state, config } = session;
  const languages = availableLanguages();
  const lens = openLens(createLens(), state, runtime);
  const cells = [{ x: lens.x, y: lens.y }];
  for (let index = 0; index < 24; index += 1) {
    cycleLensTarget(lens, state, runtime, 1);
    cells.push({ x: lens.x, y: lens.y });
  }
  for (const language of languages) {
    const localized = { ...config, display: { ...config.display, language } };
    const settings = getLensSettings(localized);
    for (const cell of cells) {
      Object.assign(lens, cell, { poi: null });
      for (const theme of [null, 'fertility', 'work']) {
        lens.theme = theme;
        const panel = pure(state, `${label} ${language} panel`, () => buildLensPanel(state, localized, runtime, lens));
        assert(panel, `${label} ${language}: no lens panel`);
        assert(panel.x >= 0 && panel.x + panel.width <= runtime.gridWidth, `${label} ${language}: panel outside the map`);
        assert(panel.y >= 0 && panel.y + panel.height <= runtime.gridHeight, `${label} ${language}: panel outside the map`);
        if (runtime.mapInset) assert(panel.y > runtime.mapInset.y + runtime.mapInset.height - 1, `${label}: panel over the dashboard`);
        assert(panel.height <= settings.panelMaxRows, `${label}: panel taller than panel_max_rows`);
        const coversCursor = lens.x >= panel.x && lens.x < panel.x + panel.width && lens.y >= panel.y && lens.y < panel.y + panel.height;
        assert(!coversCursor, `${label} ${language}: the panel hides the cursor at ${lens.x},${lens.y}`);
        for (const line of panel.lines) {
          assert(line.text.length <= panel.width - 4, `${label} ${language}: row wider than the panel: "${line.text}"`);
          assert(!RAW_KEY.test(line.text), `${label} ${language}: raw key in "${line.text}"`);
          assert(!/\{[a-z_]+\}/.test(line.text), `${label} ${language}: unfilled placeholder in "${line.text}"`);
        }
        assert(!RAW_KEY.test(panel.title), `${label} ${language}: raw key in the title`);
      }
    }
  }
  // A cursor in the bottom-right corner sends the panel to the left.
  Object.assign(lens, { x: runtime.gridWidth - 3, y: runtime.gridHeight - 3, theme: null });
  const panel = buildLensPanel(state, config, runtime, lens);
  assert.equal(panel.side, 'left', `${label}: the panel stays over the cursor`);
}

// The detail view: d toggles it on the followed dwarf or the first element, Tab walks the tile's elements by
// identity, Enter finds the dwarf shown; the full-height panel stays inside the map, off the cursor and the
// dashboard, with rows within width and no raw key or placeholder, for every element of many tiles in every language.
function checkDetail(session, label) {
  const { runtime, state, config } = session;
  const lens = openLens(createLens(), state, runtime);
  assert.equal(lens.detail, false, `${label}: the lens opens in the detail view`);
  assert.equal(startItem(lens), null, `${label}: a start element without a followed dwarf`);
  toggleLensDetail(lens, startItem(lens));
  assert.equal(lens.detail, true, `${label}: d does not open the detail view`);
  toggleLensDetail(lens);
  assert.equal(lens.detail, false, `${label}: d again does not close the detail view`);
  const cells = [{ x: lens.x, y: lens.y }];
  for (let index = 0; index < 30; index += 1) {
    cycleLensTarget(lens, state, runtime, 1);
    cells.push({ x: lens.x, y: lens.y });
  }
  // A tile with several elements: Tab and Shift+Tab walk them by identity and come round.
  const busy = cells.find((cell) => lensItems(state, cell.x, cell.y).length > 2) || cells[0];
  Object.assign(lens, busy, { detail: true, itemKey: null });
  const items = lensItems(state, busy.x, busy.y);
  assert.equal(items[items.length - 1].kind, 'tile', `${label}: the tile is not the last element`);
  const seen = [];
  for (let index = 0; index < items.length; index += 1) {
    pure(state, `${label} Tab`, () => cycleDetailItem(lens, state, 1));
    seen.push(lens.itemKey);
  }
  assert.deepEqual([...seen.slice(-1), ...seen.slice(0, -1)], items.map(itemKeyOf), `${label}: Tab does not walk every element in order`);
  cycleDetailItem(lens, state, -1);
  assert.equal(lens.itemKey, seen[seen.length - 2], `${label}: Shift+Tab does not step back`);
  const dwarfItem = items.find((item) => item.kind === 'dwarf');
  if (dwarfItem) {
    lens.itemKey = itemKeyOf(dwarfItem);
    assert.equal(detailDwarfId(lens, state), dwarfItem.id, `${label}: Enter does not find the dwarf shown`);
    // A followed dwarf opens the detail view on itself.
    assert.equal(startItem({ followId: dwarfItem.id }), `dwarf:${dwarfItem.id}`, `${label}: d does not start on the followed dwarf`);
  }
  lens.itemKey = 'tile:tile';
  assert.equal(detailDwarfId(lens, state), null, `${label}: Enter finds a dwarf on the tile card`);
  if (!moveLens(lens, runtime, 1, 0)) moveLens(lens, runtime, -1, 0);
  assert.equal(lens.itemKey, null, `${label}: moving keeps the previous tile's element`);
  for (const language of availableLanguages()) {
    const localized = { ...config, display: { ...config.display, language } };
    for (const cell of cells) {
      Object.assign(lens, cell, { poi: null, detail: true, itemKey: null });
      for (const item of lensItems(state, cell.x, cell.y)) {
        lens.itemKey = itemKeyOf(item);
        const panel = pure(state, `${label} ${language} detail`, () => buildLensPanel(state, localized, runtime, lens));
        const where = `${label} ${language} ${lens.itemKey} at ${cell.x},${cell.y}`;
        assert(panel && panel.detail, `${where}: no detail panel`);
        assert(panel.x >= 0 && panel.x + panel.width <= runtime.gridWidth, `${where}: panel outside the map`);
        assert(panel.y >= 0 && panel.y + panel.height <= runtime.gridHeight, `${where}: panel outside the map`);
        const inset = runtime.mapInset;
        if (inset) {
          const overlaps = panel.x < inset.x + inset.width && panel.x + panel.width > inset.x && panel.y < inset.y + inset.height && panel.y + panel.height > inset.y;
          assert(!overlaps, `${where}: the detail panel covers the dashboard`);
        }
        const coversCursor = lens.x >= panel.x && lens.x < panel.x + panel.width && lens.y >= panel.y && lens.y < panel.y + panel.height;
        assert(!coversCursor, `${where}: the detail panel hides the cursor`);
        assert(panel.lines.length > 0, `${where}: an empty detail panel`);
        assert(panel.title.length + 4 <= panel.width, `${where}: title wider than the panel: "${panel.title}"`);
        assert(!RAW_KEY.test(panel.title) && !/\{[a-z_]+\}/.test(panel.title), `${where}: raw title "${panel.title}"`);
        for (const line of panel.lines) {
          assert(line.text.length <= panel.width - 4, `${where}: row wider than the panel: "${line.text}"`);
          assert(!RAW_KEY.test(line.text), `${where}: raw key in "${line.text}"`);
          assert(!/\{[a-z_]+\}/.test(line.text), `${where}: unfilled placeholder in "${line.text}"`);
        }
      }
    }
  }
  closeLens(lens);
  assert.equal(lens.detail, false, `${label}: closing keeps the detail view`);
}

// Every terrain on the surface and below, and every building of the played games, has a name in every language.
function checkNames(sessions) {
  const en = localeTable('en');
  // The Underrealm floors draw from a fixed set (src/state resolveUnderrealmSymbols), all named even if unseen.
  const terrains = new Set(['wall', 'cave', 'corridor', 'chasm', 'crystal', 'magma', 'shrine']);
  const structures = new Set(Object.keys(loadConfig().structures || {}));
  for (const session of sessions) {
    const { state } = session;
    for (const row of (state.terrain && state.terrain.types) || []) for (const type of row || []) if (type) terrains.add(type);
    for (const layer of (state.underrealm && state.underrealm.layers) || []) {
      for (const row of (layer && layer.terrain && layer.terrain.types) || []) for (const type of row || []) if (type) terrains.add(type);
    }
    for (const structure of state.structures || []) structures.add(structure.type);
  }
  for (const language of availableLanguages()) {
    const table = localeTable(language);
    for (const type of terrains) assert(table[`lens.terrain.${type}`] || (language !== 'en' && en[`lens.terrain.${type}`]), `${language}: terrain ${type} has no name`);
    for (const type of structures) assert(table[`lens.structures.${type}`], `${language}: building ${type} has no name`);
    for (const type of structures) assert(table[`lens.about.${type}`], `${language}: building ${type} has no description`);
  }
}

// Tints keep every glyph, draw the same frame twice, and stay off underground and without colours.
function checkTints(session) {
  const { runtime, state, config } = session;
  const lens = openLens(createLens(), state, runtime);
  const options = { lens, timeControls: { enabled: true, paused: true, pauseReason: 'manual', selectedLabel: '1x' }, menuAvailable: true };
  const plain = strip(renderFrame(state, config, runtime, options));
  for (const theme of getLensSettings(config).themes) {
    setLensTheme(lens, config, theme.key);
    assert.equal(lens.theme, theme.id, `key ${theme.key} does not pick ${theme.id}`);
    const first = pure(state, `tint ${theme.id}`, () => renderFrame(state, config, runtime, options));
    const second = renderFrame(state, config, runtime, options);
    assert.equal(first, second, `tint ${theme.id} is not frame-stable`);
    // The panel's last row names the tint, so compare the map rows above the panel.
    const panel = buildLensPanel(state, config, runtime, lens);
    const rows = strip(first).split('\n').slice(0, panel.y);
    assert.deepEqual(rows, plain.split('\n').slice(0, panel.y), `tint ${theme.id} changed a glyph`);
    setLensTheme(lens, config, theme.key);
    assert.equal(lens.theme, null, `key ${theme.key} again does not clear the tint`);
  }
  assert.equal(strip(tintCell('\x1b[38;5;34m♣\x1b[0m', [10, 20, 30])), '♣', 'tintCell lost the glyph');
  assert(tintCell('\x1b[38;5;34m♣\x1b[0m', [10, 20, 30]).includes('38;5;34'), 'tintCell lost the glyph colour');
  assert.equal(cursorCell('\x1b[38;5;34m♣\x1b[0m', false, '+'), '+', 'the cursor without colours is not the cursor symbol');
  setLensTheme(lens, config, '1');
  const noColour = { ...config, display: { ...config.display, colors: { ...config.display.colors, enabled: false } } };
  assert(!renderFrame(state, noColour, runtime, options).includes('48;2;'), 'a tint drawn without colours');
  if (state.underrealm && Number(state.underrealm.maxUnlockedDepth || 0) > 0) {
    const depth = state.underrealm.activeDepth;
    state.underrealm.activeDepth = 1;
    const below = renderFrame(state, config, runtime, options);
    const theme = lens.theme;
    lens.theme = null;
    const belowPlain = renderFrame(state, config, runtime, options);
    lens.theme = theme;
    // Only the panel's tint legend row may differ: the map rows above the panel are the same.
    const panel = buildLensPanel(state, config, runtime, lens);
    assert.deepEqual(below.split('\n').slice(0, panel.y), belowPlain.split('\n').slice(0, panel.y), 'a tint drawn underground');
    state.underrealm.activeDepth = depth;
  }
}

// Events place the lens on their place or on the dwarf they name; the Event Log gives the entry on top.
function checkEvents(session) {
  const { runtime, state } = session;
  const placed = lensTargetOfEvent({ location: { scope: 'surface', x: 5, y: runtime.gridHeight - 2 } }, state, runtime);
  assert.deepEqual(placed, { x: 5, y: runtime.gridHeight - 2, depth: 0, followId: null }, 'an event place does not place the lens');
  const deep = lensTargetOfEvent({ location: { scope: 'underrealm', depth: 2, x: 6, y: runtime.gridHeight - 3 } }, state, runtime);
  assert.equal(deep.depth, 2, 'an Underrealm event does not name its floor');
  const dwarf = state.dwarves.find((entry) => !entry.guildPartyId && lensCellAllowed(runtime, entry.x, entry.y));
  const named = lensTargetOfEvent({ actors: [{ kind: 'dwarf', id: dwarf.id }] }, state, runtime);
  assert.deepEqual(named, { x: dwarf.x, y: dwarf.y, depth: 0, followId: dwarf.id }, 'an event dwarf does not place and follow');
  assert.equal(lensTargetOfEvent({ message: 'no place' }, state, runtime), null, 'an event without place moved the lens');
  const entries = state.eventLog || [];
  if (entries.length > 2) {
    const top = eventLogEntryAt(state, { filter: 'all', offset: 1 });
    assert(top && top.message, 'the Event Log entry on top is missing');
    assert.equal(eventLogEntryAt(state, { filter: 'all', offset: 10 ** 6 }).message, eventLogEntryAt(state, { filter: 'all', offset: entries.length - 1 }).message, 'the offset is not clamped');
  }
}

// The key bar shows the lens on the map and the lens keys while it is open; closing stays among the first keys.
function checkKeyBar(session) {
  const { runtime, state, config } = session;
  const mapKeys = resolveKeyBarKeys(state, { config }).map(([key]) => key);
  assert(mapKeys.includes('x'), 'the map key bar does not offer the lens');
  const lens = openLens(createLens(), state, runtime);
  const dwarf = state.dwarves.find((entry) => !entry.guildPartyId && lensCellAllowed(runtime, entry.x, entry.y));
  Object.assign(lens, { x: dwarf.x, y: dwarf.y });
  const keys = resolveKeyBarKeys(state, { config, lens, timeControls: { paused: true } }).map(([key]) => key);
  assert.deepEqual(keys.slice(0, 4), ['←↑↓→', 'x', 'd', 'Tab'], 'move, close, details and next spot are not the first lens keys');
  assert(keys.includes('Enter') && keys.includes('f'), 'the dwarf sheet and following are missing on a dwarf');
  Object.assign(lens, { x: 0, y: runtime.gridHeight - 1 });
  if (!dwarvesAt(state, lens.x, lens.y).length) {
    const empty = resolveKeyBarKeys(state, { config, lens, timeControls: { paused: true } }).map(([key]) => key);
    assert(!empty.includes('Enter'), 'the dwarf sheet offered on an empty tile');
  }
  state.ui.eventLog = { open: true, offset: 0, filter: 'all' };
  const logKeys = resolveKeyBarKeys(state, { config, lens }).map(([key]) => key);
  assert(logKeys.includes('Enter'), 'the Event Log does not offer Enter to show an event on the map');
  state.ui.eventLog.open = false;
  assert(keys.includes('d'), 'the lens key bar does not offer the detail view');
  lens.detail = true;
  const detailKeys = resolveKeyBarKeys(state, { config, lens, timeControls: { paused: true } }).map(([key]) => key);
  assert.deepEqual(detailKeys.slice(0, 3), ['←↑↓→', 'd', 'Tab'], 'move, summary and next element are not the first detail keys');
  assert(detailKeys.includes('x'), 'the detail view does not offer closing the lens');
  lens.detail = false;
}

// The lens pause: setManualPause sets the pause to a value, whatever the state before.
function checkPause() {
  const controls = createTimeControls(loadConfig(), 20);
  assert.equal(setManualPause(controls, true), true);
  assert.equal(setManualPause(controls, true), true, 'pausing twice resumed');
  assert.equal(setManualPause(controls, false), false);
  toggleManualPause(controls);
  assert.equal(controls.manualPaused, true);
}

// The lens keys and labels exist in every language.
function checkLocales() {
  const en = localeTable('en');
  for (const key of ['hud.keys.details', 'hud.keys.summary', 'hud.keys.next_item', 'lens.title_detail', 'lens.title_detail_short', 'hud.keys.lens', 'hud.keys.move', 'hud.keys.next_spot', 'hud.keys.sheet', 'hud.keys.follow', 'hud.keys.unfollow', 'hud.keys.tints', 'hud.keys.show_on_map', 'legend.game_keys.lens']) {
    assert(en[key], `English has no ${key}`);
  }
  for (const theme of getLensSettings(loadConfig()).themes) assert(en[`lens.themes.${theme.id}.legend`], `tint ${theme.id} has no legend`);
}

function main() {
  const big = playedSession(180, 56, 2500);
  checkSettingsAndOpen(big);
  checkMovement(big);
  checkPointsOfInterest(big);
  checkPanel(big, '180x56');
  checkDetail(big, '180x56');
  checkTints(big);
  checkEvents(big);
  checkKeyBar(big);
  const mid = playedSession(120, 40, 1200, 777);
  checkPanel(mid, '120x40');
  checkDetail(mid, '120x40');
  checkFollow(mid);
  const small = playedSession(80, 24, 800, 31);
  checkMovement(small);
  checkPanel(small, '80x24');
  checkDetail(small, '80x24');
  checkNames([big, mid, small]);
  checkPause();
  checkLocales();
  console.log('[lens] cursor, jumps, follow, panel and detail view at 3 sizes x languages, names, tints, events, key bar and purity OK');
}

main();
