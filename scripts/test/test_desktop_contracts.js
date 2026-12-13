'use strict';

// Desktop window contracts (DESKTOP.md 8), pure Node without Electron.
// Step 1, the game behind a host: the terminal host on fake streams (frames drawn from the top-left corner, raw keys
// only on a TTY with a remover, the size of its own output one row short, the alternate screen entered and left
// once, the keys given back, exit and errors through the host); the game object built without touching the streams.
// Step 2, the window on the compatibility path: SGR codes to cell styles; the virtual terminal (cursor moves, wrap,
// scroll, erase, sequences cut between writes); the game's real frames (every render-fingerprint case of a session)
// read by the virtual terminal equal, cell for cell, to the map export's parser; the game played on a virtual host
// from the start menu to a colony and out with Ctrl+C (frames of the desktop world's size, the save in its own
// folder); the desktop host's messages (the settings and the font first, frames without the free row, keys in);
// the key map of DESKTOP.md 9; the auto-fit on common screens; box drawing, blocks and Braille as geometry.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const config = require('../../config.json');
const { createTerminalHost } = require('../../src/runtime/terminal_host');
const { createGameApp } = require('../../src/runtime/game_app');
const { createVirtualHost } = require('../../src/runtime/virtual_host');
const {
  createVirtualTerminal, writeVirtualTerminal, virtualTerminalText,
} = require('../../src/render/virtual_terminal');
const {
  parseAnsiLines, rgbColor, packRgb, plainStyle, applySgrStyle, FLAG_BOLD, FLAG_REVERSE, FLAG_UNDERLINE, FLAG_TRANSPARENT,
  TRANSPARENT_CELL, TRANSPARENT_PREFIX,
} = require('../../src/render/ansi_cells');
const { renderCases } = require('../bench/render_fingerprint');
const { buildRuntime } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { loadConfig } = require('../../src/config');
const { createDesktopHost } = require('../../desktop/host');
const { getSaveSettings, loadGame } = require('../../src/session/persistence');
const { buildTooSmallFrame } = require('../../src/render/too_small');
const { keyToInput } = require('../../desktop/renderer/keys');
const { fitCells, stepScale, interfaceGrid, worldCell } = require('../../desktop/renderer/fit');
const { drawProceduralGlyph, proceduralKind } = require('../../desktop/renderer/glyphs');
const {
  createCamera, zoomLimits, cameraTransform, zoomCameraAt, panCamera, keepInView, worldCellAt,
} = require('../../desktop/renderer/camera');
const { renderScreen, renderLayers } = require('../../src/render');
const { composeLayers } = require('../../src/render/screen');
const { getShadowDim } = require('../../src/render/panels/panel_frame');
const {
  toggleTelemetryPanel, toggleLegend, toggleEventLogPanel, toggleGuildPanel, moveEventLogOffset, moveTelemetryPanelPage,
  moveGuildSelection, ensureEventLogState,
} = require('../../src/runtime/panel_state');
const { eventLogEntryAt } = require('../../src/render/panels/event_log_panel');
const { listGuildItems } = require('../../src/render/guild/guild_panel');
const { renderStartMenu } = require('../../src/render/start_menu');
const { buildKeyEdge, keyEdgeRegions, keycapInputs, panelWheelKeys } = require('../../src/render/panels/key_bar');
const { createLens, openLens, placeLens, lensCellAllowed } = require('../../src/render/lens/lens');
const { stripAnsi } = require('../../src/utils');

// A fake terminal stream pair: input with raw mode, output capturing what is written.
function fakeStreams({ tty = true, columns = 120, rows = 40 } = {}) {
  const input = new EventEmitter();
  Object.assign(input, {
    isTTY: tty,
    raw: false,
    paused: true,
    setRawMode(mode) { input.raw = mode; return input; },
    resume() { input.paused = false; return input; },
    pause() { input.paused = true; return input; },
  });
  const output = new EventEmitter();
  const written = [];
  Object.assign(output, { isTTY: tty, columns, rows, write(text) { written.push(String(text)); return true; } });
  const errors = { lines: [], write(text) { errors.lines.push(String(text)); return true; } };
  return { input, output, written, errors };
}

// Step 1: the terminal host.
function validateTerminalHost() {
  const streams = fakeStreams();
  const exits = [];
  const host = createTerminalHost({ input: streams.input, output: streams.output, errors: streams.errors, exit: (code) => exits.push(code) });
  assert.equal(host.kind, 'terminal');
  assert.equal(host.interactive(), true);
  assert.deepEqual(host.size(config.display), { columns: 120, rows: 39 }, 'the size keeps one row free');
  assert.deepEqual(host.worldSize(config.display), host.size(config.display), 'a terminal founds a colony at its own size');

  host.writeFrame('abc');
  host.writeFrame({ toAnsi: () => 'xyz' });
  assert.deepEqual(streams.written.splice(0), ['\x1b[Habc', '\x1b[Hxyz'], 'frames are drawn from the top-left corner');

  const keys = [];
  const remove = host.onInput((text) => keys.push(text));
  assert.equal(streams.input.raw, true, 'keys are read raw');
  assert.equal(streams.input.paused, false);
  streams.input.emit('data', Buffer.from('\x1b[A', 'utf8'));
  remove();
  streams.input.emit('data', Buffer.from('q', 'utf8'));
  assert.deepEqual(keys, ['\x1b[A'], 'a removed listener hears nothing');

  let resized = 0;
  const removeResize = host.onResize(() => { resized += 1; });
  streams.output.emit('resize');
  removeResize();
  streams.output.emit('resize');
  assert.equal(resized, 1);

  host.enterScreen();
  host.enterScreen();
  host.leaveScreen();
  host.leaveScreen();
  assert.deepEqual(streams.written.splice(0), ['\x1b[?1049h\x1b[H\x1b[2J', '\x1b[0m\x1b[?25h\x1b[?1049l'],
    'the alternate screen is entered and left once');

  host.release();
  assert.equal(streams.input.raw, false, 'the keys go back to the console');
  assert.equal(streams.input.paused, true);
  host.error('boom\n');
  assert.deepEqual(streams.errors.lines, ['boom\n']);
  host.exit(3);
  assert.deepEqual(exits, [3]);

  // Piped streams: no player at the keys, no raw mode, the last line ended on leaving.
  const piped = fakeStreams({ tty: false });
  const pipedHost = createTerminalHost({ input: piped.input, output: piped.output, errors: piped.errors, exit: () => {} });
  assert.equal(pipedHost.interactive(), false);
  pipedHost.onInput(() => {});
  assert.equal(piped.input.raw, false);
  pipedHost.enterScreen();
  pipedHost.leaveScreen({ newline: true });
  assert.deepEqual(piped.written, ['\n']);
  assert.deepEqual(pipedHost.size(config.display), { columns: config.display.width, rows: config.display.height },
    'piped output takes the configured size');
}

// Step 1: the game object is built on a host without starting or touching the process's streams.
function validateGameObject() {
  const streams = fakeStreams();
  const host = createTerminalHost({ input: streams.input, output: streams.output, errors: streams.errors, exit: () => {} });
  const app = createGameApp(host, { argv: [] });
  assert.equal(typeof app.run, 'function');
  assert.equal(typeof app.stop, 'function');
  assert.deepEqual(streams.written, [], 'building the game draws nothing');
  assert.equal(streams.input.listenerCount('data'), 0, 'building the game reads no key');
}

// Step 2: SGR parameters to a cell's colours and flags.
function validateSgr() {
  const style = plainStyle();
  applySgrStyle('38;2;10;20;30;48;5;196;1;4', style);
  assert.equal(style.fg, packRgb(10, 20, 30));
  assert.equal(style.bg, packRgb(255, 0, 0));
  assert.equal(style.flags, FLAG_BOLD | FLAG_UNDERLINE);
  const bytes = new Uint8Array(new Uint32Array([style.fg]).buffer);
  assert.deepEqual(Array.from(bytes), [10, 20, 30, 255], 'a packed colour is RGBA bytes in memory');
  applySgrStyle('22;24;7;39', style);
  assert.equal(style.fg, 0);
  assert.equal(style.flags, FLAG_REVERSE);
  applySgrStyle('', style);
  assert.deepEqual(style, plainStyle(), 'an empty SGR resets');
}

// Step 2: the virtual terminal reads what a terminal reads.
function validateVirtualTerminal() {
  const vt = createVirtualTerminal(6, 3);
  writeVirtualTerminal(vt, 'abcdef');
  assert.deepEqual([vt.x, vt.y, vt.pendingWrap], [5, 0, true], 'a full line keeps the cursor on it');
  writeVirtualTerminal(vt, 'g\x1b[3;2Hxy\x1b');
  writeVirtualTerminal(vt, '[1;1HZ');
  assert.deepEqual(virtualTerminalText(vt), ['Zbcdef', 'g     ', ' xy   '], 'wrap, cursor moves and a sequence cut in two');
  writeVirtualTerminal(vt, '\x1b[3;6Hq\nend');
  assert.deepEqual(virtualTerminalText(vt), ['g     ', ' xy  q', 'end   '], 'a newline on the bottom row scrolls');
  writeVirtualTerminal(vt, '\x1b[2J\x1b[H\x1b[31mr\x1b[0m☃️');
  assert.deepEqual(virtualTerminalText(vt), ['r☃    ', '      ', '      '], 'erase; zero-width marks take no cell');
  assert.equal(vt.fg[0], packRgb(237, 135, 150), 'basic colours from the theme palette');
  assert.equal(vt.fg[1], 0);
  writeVirtualTerminal(vt, '\x1b[1;3H\x1b[42mAB\x1b[K');
  assert.equal(vt.bg[2], packRgb(166, 218, 149));
  assert.equal(vt.bg[5], packRgb(166, 218, 149), 'erase fills with the current background');
}

// Step 2: the game's frames read by the virtual terminal equal the export parser's cells.
function validateFramesAsCells() {
  const defaultColor = rgbColor(1, 2, 3);
  const pack = (color) => (color === defaultColor || color === null ? 0 : packRgb(color.r, color.g, color.b));
  let compared = 0;
  for (const [columns, rows] of [[120, 40], [80, 24]]) {
    const sessionConfig = loadConfig();
    const session = createGameSession(sessionConfig, buildRuntime(sessionConfig.display, { columns, rows }), { scenarioId: 'free', seed: 17 });
    while (session.state.tick < 400) advanceGameSession(session);
    const vt = createVirtualTerminal(columns, rows + 1);
    renderCases(session, {
      onFrame(name, text, screen) {
        writeVirtualTerminal(vt, `\x1b[H${text}`);
        // Step 4: the screen's own cells equal what a terminal reads from its text.
        const cells = screen.toCells();
        assert.equal(cells.width, columns);
        assert.equal(cells.height, rows);
        const span = columns * rows;
        for (const key of ['glyphs', 'fg', 'bg', 'flags']) {
          const expected = vt[key].subarray(0, span);
          if (Buffer.compare(Buffer.from(cells[key].buffer, cells[key].byteOffset, cells[key].byteLength),
            Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)) !== 0) {
            const at = cells[key].findIndex((value, index) => value !== expected[index]);
            assert.fail(`${name} ${columns}x${rows}: screen ${key} differ from the terminal's at cell ${at % columns},${Math.floor(at / columns)}`);
          }
        }
        const lines = text.split('\n');
        if (lines[lines.length - 1] === '') lines.pop();
        const parsed = parseAnsiLines(lines, { defaultColor, width: columns });
        parsed.forEach((row, y) => row.forEach((cell, x) => {
          const index = y * columns + x;
          const where = `${name} ${columns}x${rows} cell ${x},${y}`;
          assert.equal(String.fromCodePoint(vt.glyphs[index]), cell.char, `${where}: glyph`);
          assert.equal(vt.fg[index], pack(cell.color), `${where}: foreground`);
          assert.equal(vt.bg[index], pack(cell.background), `${where}: background`);
          compared += 1;
        }));
      },
    });
  }
  assert(compared > 100000, 'every case compared');
}

// Wait until `check()` holds, polling the event loop.
async function waitFor(check, what, timeoutMs = 20000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// A config whose saves go to a scratch folder, never the player's.
function scratchConfig(change = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-desktop-'));
  const scratch = loadConfig();
  scratch.persistence.directory = path.join(dir, 'saves');
  change(scratch);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(scratch));
  return { dir, configPath, saves: scratch.persistence.directory };
}

// Step 2: the game played on a virtual host, from the start menu to a colony and out.
async function validateVirtualHostGame() {
  const { dir, configPath, saves } = scratchConfig();
  const frames = [];
  let exitCode = null;
  const errors = [];
  const world = config.display.desktop.world;
  const host = createVirtualHost({ columns: world.width, rows: world.height + 1, onFrame: (frame) => frames.push(frame),
    onExit: (code) => { exitCode = code; }, onError: (text) => errors.push(text) });
  const app = createGameApp(host, { argv: ['--config', configPath] });
  const screen = () => virtualTerminalText(host.vt).join('\n');
  try {
    app.run();
    await waitFor(() => frames.length > 0 && screen().includes('NODEDWARVES'), 'the start menu');
    host.sendInput('n');
    await waitFor(() => screen().includes('FOUND A NEW HOLD'), 'the new colony screen');
    host.sendInput('\r');
    await waitFor(() => screen().includes('Report') && screen().includes('Legend'), 'the colony');
    // The menus and the colony come as screens of cells (DESKTOP.md step 8), never as text read back.
    assert(frames.every((frame) => frame.width === world.width && frame.height === world.height && frame.freeRow === false),
      'every screen as cells of the desktop world\'s size');
    assert.deepEqual(host.worldSize(config.display), { columns: world.width, rows: world.height },
      'the window founds the desktop world');
    host.sendInput('h');
    await waitFor(() => screen().includes('COLONY REPORT'), 'the Colony Report');
    host.sendInput('\x03');
    await waitFor(() => exitCode !== null, 'the game to end');
    assert.equal(exitCode, 0, errors.join(''));
    assert(fs.readdirSync(saves).some((name) => name.endsWith('.json') && name !== 'preferences.json'),
      'the colony is saved in the scratch folder');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Step 2: the desktop host's messages.
async function validateDesktopHost() {
  const sent = [];
  const port = new EventEmitter();
  port.postMessage = (message) => sent.push(message);
  const host = createDesktopHost({ port, onExit: () => {} });
  const hello = sent[0];
  assert.equal(hello.type, 'hello', 'the settings and the font come first');
  assert(hello.settings.fonts.regular.byteLength > 100000 && hello.settings.fonts.bold.byteLength > 100000);
  assert.deepEqual(hello.settings.background, config.display.themes[config.display.theme].background);
  assert.deepEqual(hello.settings.desktop, config.display.desktop);
  const keys = [];
  host.onInput((text) => keys.push(text));
  port.emit('message', { data: { type: 'key', text: '\x1b[A' } });
  assert.deepEqual(keys, ['\x1b[A'], 'keys reach the game');
  host.writeFrame('hello');
  await new Promise((resolve) => setImmediate(resolve));
  const frame = sent.find((message) => message.type === 'frame');
  assert(frame, 'a frame after the output');
  assert.equal(frame.width, config.display.desktop.world.width);
  assert.equal(frame.height, config.display.desktop.world.height, 'the free row is not sent');
  assert.equal(frame.glyphs.length, frame.width * frame.height);
  assert.equal(String.fromCodePoint(...frame.glyphs.slice(0, 5)), 'hello');
  assert.equal(frame.map, null, 'text comes as one layer');

  // Step 5: a colony's frame comes as its two layers, the map under the interface inside the frame.
  assert.equal(host.layers, true);
  const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
  const session = createGameSession(loadConfig(), runtime, { scenarioId: 'free', seed: 17 });
  host.writeFrame({ kind: 'layers', ...renderLayers(session.state, session.config, runtime, { lens: null }) });
  await new Promise((resolve) => setImmediate(resolve));
  const layered = sent.filter((message) => message.type === 'frame').pop();
  assert.deepEqual([layered.width, layered.height], [runtime.totalWidth, runtime.totalHeight]);
  assert.deepEqual([layered.map.width, layered.map.height, layered.map.x, layered.map.y],
    [runtime.gridWidth, runtime.gridHeight, 1, 1]);
  assert.equal(layered.map.glyphs.length, runtime.gridWidth * runtime.gridHeight);
  assert(layered.flags.some((flags) => flags & FLAG_TRANSPARENT), 'the interface lets the map show');
  assert(!layered.map.flags.some((flags) => flags & FLAG_TRANSPARENT), 'the map layer is opaque');
  assert.equal(layered.map.cursor, null, 'no cursor with the lens closed');
  // Step 6: with the lens open its cursor travels with the map, for the camera to keep in view.
  const lens = { open: true, x: 30, y: 12, theme: null, follow: null };
  host.writeFrame({ kind: 'layers', ...renderLayers(session.state, session.config, runtime, { lens }) });
  await new Promise((resolve) => setImmediate(resolve));
  const withLens = sent.filter((message) => message.type === 'frame').pop();
  assert.deepEqual(withLens.map.cursor, { x: 30, y: 12 });
  // The story focus travels too: null, or its event and a cell inside the world.
  assert('focus' in withLens.map, 'the map layer carries the story focus');
  const focus = withLens.map.focus;
  if (focus) {
    assert(typeof focus.id === 'string' && focus.x >= 0 && focus.x < withLens.map.width && focus.y >= 0
      && focus.y < withLens.map.height, 'the focus cell inside the world');
  }
}

// Step 5: a frame's two layers. The map layer knows nothing of the panels; the interface is transparent where no
// panel lies, the shadows darken the map under them, and laid over the map it gives the terminal's frame.
function validateLayers() {
  const sessionConfig = loadConfig();
  const runtime = buildRuntime(sessionConfig.display, { columns: 120, rows: 40 });
  const session = createGameSession(sessionConfig, runtime, { scenarioId: 'free', seed: 17 });
  while (session.state.tick < 400) advanceGameSession(session);
  const { state } = session;
  const options = { lens: null, menuAvailable: true };
  const plain = renderLayers(state, sessionConfig, runtime, options);
  toggleTelemetryPanel(state);
  const report = renderLayers(state, sessionConfig, runtime, options);
  const reportText = renderScreen(state, sessionConfig, runtime, options).toAnsi();
  toggleTelemetryPanel(state);
  assert.deepEqual(report.map, plain.map, 'the map layer is the same with a panel open');
  assert.equal(plain.map.length, runtime.gridHeight);
  assert.equal(plain.map[0].length, runtime.gridWidth);
  assert.deepEqual(plain.origin, { x: 1, y: 1 }, 'the map sits inside the frame');
  const transparent = (grid) => grid.reduce((sum, row) => sum + row.filter((cell) => cell === TRANSPARENT_CELL).length, 0);
  const shaded = (grid) => grid.reduce((sum, row) => sum + row.filter((cell) => cell !== TRANSPARENT_CELL
    && cell.startsWith(TRANSPARENT_PREFIX)).length, 0);
  const cells = runtime.gridWidth * runtime.gridHeight;
  assert(transparent(plain.uiGrid) > cells * 0.6, 'without panels the map mostly shows through');
  assert(transparent(report.uiGrid) < transparent(plain.uiGrid) * 0.5, 'the report covers the map');
  assert(shaded(report.uiGrid) > 0, 'a panel\'s shadow darkens the map under it');
  composeLayers(report.uiGrid, report.map, getShadowDim(sessionConfig));
  assert.equal(report.ui.toAnsi(), reportText, 'the layers laid together give the terminal\'s frame');
  // In the window's cells a transparent cell is flagged so, its foreground saying how dark the map under it is.
  const ui = plain.ui.toCells();
  const flagged = ui.flags.filter((flags) => flags & FLAG_TRANSPARENT).length;
  assert.equal(flagged, transparent(plain.uiGrid) + shaded(plain.uiGrid));
  const first = ui.flags.findIndex((flags) => flags & FLAG_TRANSPARENT);
  assert.equal(ui.fg[first], packRgb(255, 255, 255));
}

// Steps 5-6: the camera over the map layer. At zoom 1 the world fills the map area cell for cell; zooming keeps the
// world point under the pointer; the area is always covered by the world; panning moves the world with the pointer.
function validateCamera() {
  const geometry = { x: 16, y: 32, width: 188 * 16, height: 58 * 32, columns: 188, rows: 58, cellW: 16, cellH: 32 };
  const limits = zoomLimits(config.display.desktop.zoom);
  assert(limits.min === 1 && limits.max > 1);
  const camera = createCamera();
  assert.deepEqual(cameraTransform(camera, geometry, limits), { cellW: 16, cellH: 32, originX: 16, originY: 32 });
  const covered = () => {
    const t = cameraTransform(camera, geometry, limits);
    assert(t.originX <= geometry.x + 1e-6 && t.originY <= geometry.y + 1e-6, 'no gap on the left or the top');
    assert(t.originX + geometry.columns * t.cellW >= geometry.x + geometry.width - 1e-6, 'no gap on the right');
    assert(t.originY + geometry.rows * t.cellH >= geometry.y + geometry.height - 1e-6, 'no gap at the bottom');
  };
  for (const [px, py] of [[1000, 500], [20, 40], [3000, 1880], [1520, 960]]) {
    const before = worldCellAt(camera, px, py, geometry, limits);
    zoomCameraAt(camera, 2.5, px, py, geometry, limits);
    covered();
    const after = worldCellAt(camera, px, py, geometry, limits);
    if (px > 400 && px < 2600 && py > 300 && py < 1600) assert.deepEqual(after, before, 'the point under the pointer stays');
    zoomCameraAt(camera, 1 / 2.5, px, py, geometry, limits);
  }
  zoomCameraAt(camera, 1000, 1000, 500, geometry, limits);
  assert.equal(camera.zoom, limits.max, 'the zoom stops at its maximum');
  const t0 = cameraTransform(camera, geometry, limits);
  panCamera(camera, 64, 32, geometry, limits);
  const t1 = cameraTransform(camera, geometry, limits);
  assert(Math.abs(t1.originX - t0.originX - 64) < 1e-6 && Math.abs(t1.originY - t0.originY - 32) < 1e-6, 'the world follows the pointer');
  panCamera(camera, 1e6, 1e6, geometry, limits);
  covered();
  zoomCameraAt(camera, 1e-6, 0, 0, geometry, limits);
  assert.equal(camera.zoom, 1);
  assert.deepEqual(cameraTransform(camera, geometry, limits), { cellW: 16, cellH: 32, originX: 16, originY: 32 },
    'back to the whole world');
  assert.equal(worldCellAt(camera, 0, 0, geometry, limits), null, 'outside the map area');

  // Step 6: the lens cursor kept in view, the camera moving only when it leaves the view's margin.
  zoomCameraAt(camera, 4, 1520, 960, geometry, limits);
  const still = { ...camera };
  const centre = worldCellAt(camera, 1520, 960, geometry, limits);
  keepInView(camera, centre.x, centre.y, geometry, limits);
  assert.deepEqual(camera, still, 'a cursor in view moves nothing');
  for (const [x, y] of [[0, 0], [187, 57], [5, 50], [150, 3]]) {
    keepInView(camera, x, y, geometry, limits);
    covered();
    const t = cameraTransform(camera, geometry, limits);
    const px = t.originX + (x + 0.5) * t.cellW;
    const py = t.originY + (y + 0.5) * t.cellH;
    assert(px >= geometry.x && px < geometry.x + geometry.width && py >= geometry.y && py < geometry.y + geometry.height,
      `the cursor at ${x},${y} in view`);
  }
}

// Step 2: the key map of DESKTOP.md 9.
function validateKeyMap() {
  const cases = [
    [{ key: 'a' }, 'a'], [{ key: 'A', shiftKey: true }, 'A'], [{ key: '[' }, '['], [{ key: ' ' }, ' '], [{ key: 'è' }, 'è'],
    [{ key: 'Enter' }, '\r'], [{ key: 'Tab' }, '\t'], [{ key: 'Backspace' }, '\x7f'], [{ key: 'Escape' }, '\x1b'],
    [{ key: 'ArrowUp' }, '\x1b[A'], [{ key: 'ArrowDown' }, '\x1b[B'], [{ key: 'ArrowRight' }, '\x1b[C'], [{ key: 'ArrowLeft' }, '\x1b[D'],
    [{ key: 'ArrowUp', shiftKey: true }, '\x1b[1;2A'], [{ key: 'ArrowLeft', shiftKey: true }, '\x1b[1;2D'],
    [{ key: 'Tab', shiftKey: true }, '\x1b[Z'], [{ key: 'Home' }, '\x1b[H'], [{ key: 'c', ctrlKey: true }, '\x03'],
    [{ key: 'F11' }, { window: 'fullscreen' }], [{ key: 'f', ctrlKey: true, metaKey: true }, { window: 'fullscreen' }],
    [{ key: '=', metaKey: true }, { window: 'zoom_in' }], [{ key: '-', metaKey: true }, { window: 'zoom_out' }],
    [{ key: '0', metaKey: true }, { window: 'zoom_fit' }], [{ key: 'q', metaKey: true }, null], [{ key: 'Shift' }, null],
    // Step 6: Option with an arrow pans the camera and never reaches the game; `+` and `-` stay plain keys (the
    // renderer takes them for the camera only over a colony's map).
    [{ key: 'ArrowUp', altKey: true }, { window: 'pan_up' }], [{ key: 'ArrowDown', altKey: true }, { window: 'pan_down' }],
    [{ key: 'ArrowLeft', altKey: true }, { window: 'pan_left' }], [{ key: 'ArrowRight', altKey: true }, { window: 'pan_right' }],
    [{ key: '+' }, '+'], [{ key: '-' }, '-'],
  ];
  for (const [event, expected] of cases) assert.deepEqual(keyToInput(event), expected, JSON.stringify(event));
}

// Step 2: the auto-fit on common screens.
function validateFit() {
  for (const [width, height] of [[3024, 1964], [2560, 1600], [3840, 2160], [1920, 1080], [1366, 768], [5120, 2880]]) {
    const fit = fitCells({ width, height, columns: 190, rows: 60 });
    assert(Number.isInteger(fit.cellW) && Number.isInteger(fit.cellH));
    assert(fit.originX + fit.cellW * 190 <= width && fit.originY + fit.cellH * 60 <= height, `${width}x${height} fits`);
    assert(fit.cellW >= Math.floor(width / 190) - 1 || fit.cellH * 60 > height - 2 * fit.cellH, `${width}x${height} fills`);
    const shape = fit.cellH / fit.cellW;
    assert(shape >= 1.164 / 0.602 * 0.9 && shape <= 1.164 / 0.602 * 1.2, `${width}x${height} keeps the font's shape`);
    const smaller = fitCells({ width, height, columns: 190, rows: 60, scale: 0.5 });
    assert(smaller.cellW < fit.cellW && smaller.originX > fit.originX, 'the zoom keys shrink the grid');
  }
  assert.equal(stepScale(1, 1), 1, 'never past the fit');
  assert.equal(stepScale(0.26, -1), 0.25);
}

// Step 2: box drawing, blocks and Braille as geometry inside their tile, reaching the edges they join.
function validateProceduralGlyphs() {
  const record = (code, w = 15, h = 32) => {
    const rects = [];
    let arcs = 0;
    const ctx = { fillRect: (x, y, rw, rh) => rects.push([x, y, rw, rh]), beginPath() {}, moveTo() {}, lineTo() {}, arcTo() { arcs += 1; },
      arc() { arcs += 1; }, fill() {}, stroke() {}, globalAlpha: 1 };
    const drew = drawProceduralGlyph(ctx, code, w, h);
    for (const [x, y, rw, rh] of rects) assert(x >= 0 && y >= 0 && x + rw <= w && y + rh <= h && rw > 0 && rh > 0, `${code.toString(16)} inside`);
    return { drew, rects, arcs };
  };
  const reaches = (rects, side, w = 15, h = 32) => rects.some(([x, y, rw, rh]) => (side === 'left' ? x === 0 : side === 'right' ? x + rw === w
    : side === 'top' ? y === 0 : y + rh === h));
  for (const code of ['─', '━', '═'].map((c) => c.codePointAt(0))) {
    const { rects } = record(code);
    assert(reaches(rects, 'left') && reaches(rects, 'right') && !reaches(rects, 'top'), String.fromCodePoint(code));
  }
  for (const char of ['╔', '╗', '╚', '╝', '╠', '╣', '╦', '╩', '╬', '╟', '╢', '┼', '├', '┤']) {
    const { drew } = record(char.codePointAt(0));
    assert(drew, `${char} drawn`);
  }
  const corner = record('╔'.codePointAt(0)).rects;
  assert(reaches(corner, 'right') && reaches(corner, 'bottom') && !reaches(corner, 'top') && !reaches(corner, 'left'));
  assert.equal(record('█'.codePointAt(0)).rects[0].join(), '0,0,15,32', 'a full block fills its cell');
  assert.equal(record(0x28ff).arcs, 8, 'eight Braille dots');
  assert.equal(record(0x2800).arcs, 0);
  assert.equal(record('╭'.codePointAt(0)).arcs, 1, 'rounded corners are arcs');
  // Dashed lines (the footpaths' ┄ ┆): their dashes inside the cell, a pixel apart at least, even in a small cell.
  for (const [char, count, axis] of [['┄', 3, 'h'], ['┆', 3, 'v'], ['┈', 4, 'h'], ['╎', 2, 'v']]) {
    for (const [w, h] of [[15, 32], [6, 12], [3, 6]]) {
      const { drew, rects } = record(char.codePointAt(0), w, h);
      assert(drew && rects.length >= 1 && rects.length <= count, `${char} at ${w}x${h}: ${rects.length} dashes`);
      const spans = rects.map(([x, y, rw, rh]) => (axis === 'h' ? [x, x + rw] : [y, y + rh])).sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < spans.length; i += 1) assert(spans[i][0] > spans[i - 1][1], `${char} at ${w}x${h}: dashes touch`);
    }
    assert.equal(record(char.codePointAt(0)).rects.length, count, `${char}: ${count} dashes in a large cell`);
  }
  assert.equal(proceduralKind('A'.codePointAt(0)), null);
  assert.equal(proceduralKind('⍋'.codePointAt(0)), null, 'map glyphs come from the font');
  assert.equal(drawProceduralGlyph({}, 0x2800, 10, 20, { braille: false }), false, 'a family switched off is left to the font');
}

// Play `argv` on `host` until the game ends (or `whileRunning` sends its keys); returns the exit code and frames.
async function playOn(makeHost, argv, whileRunning = async () => {}) {
  const run = { exitCode: null, errors: [], frames: [] };
  const host = makeHost(run);
  const app = createGameApp(host, { argv });
  app.run();
  await whileRunning(host, run);
  await waitFor(() => run.exitCode !== null, 'the game to end', 30000);
  return run;
}

// A virtual host of the desktop world's size, recording into `run`.
function virtualHostFor(run) {
  const world = config.display.desktop.world;
  return createVirtualHost({ columns: world.width, rows: world.height + 1,
    onFrame: (frame) => {
      run.frames.push(virtualTerminalTextOf(frame));
      (run.sizes = run.sizes || []).push({ width: frame.width, height: frame.height, freeRow: frame.freeRow });
    },
    onExit: (code) => { run.exitCode = code; }, onError: (text) => run.errors.push(text) });
}

// A terminal host on fake TTY streams of `columns` x `rows` lines, recording into `run`.
function terminalHostFor(columns, rows) {
  return (run) => {
    const streams = fakeStreams({ columns, rows });
    const output = streams.output;
    const write = output.write;
    output.write = (text) => { run.frames.push(String(text)); return write(text); };
    return createTerminalHost({ input: streams.input, output, errors: { write: (text) => run.errors.push(String(text)) },
      exit: (code) => { run.exitCode = code; } });
  };
}

// The text of a frame message's cells.
function virtualTerminalTextOf(frame) {
  let text = '';
  for (let i = 0; i < frame.glyphs.length; i += 1) text += String.fromCodePoint(frame.glyphs[i]) + ((i + 1) % frame.width === 0 ? '\n' : '');
  return text;
}

// Up to `limit` paths where two values differ (an empty list when they are equal).
function differingPaths(left, right, at = 'state', found = [], limit = 12) {
  if (found.length >= limit) return found;
  if (left === right) return found;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null
    || Array.isArray(left) !== Array.isArray(right)) {
    if (!(Number.isNaN(left) && Number.isNaN(right))) found.push(`${at}: ${JSON.stringify(left)?.slice(0, 80)} vs ${JSON.stringify(right)?.slice(0, 80)}`);
    return found;
  }
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) differingPaths(left[key], right[key], `${at}.${key}`, found, limit);
  return found;
}

// The one colony a scratch folder holds, loaded.
function loadOnlyColony(saves) {
  const name = fs.readdirSync(saves).find((entry) => /^[a-f0-9]{24}\.json$/.test(entry));
  assert(name, 'a colony was saved');
  const settings = getSaveSettings(loadConfig());
  return { filePath: path.join(saves, name), loaded: loadGame(path.join(saves, name), { ...settings, directory: saves }) };
}

// Step 3: the window founds the world a terminal of the desktop world's size founds (state equal), and saves move between the two; a
// terminal smaller than a colony's world says so instead of drawing it.
async function validateWorldParity() {
  const stopAt = (ticks) => (scratch) => { scratch.simulation.maxTicks = ticks; };
  const window = scratchConfig(stopAt(4));
  const terminal = scratchConfig(stopAt(4));
  try {
    const world = config.display.desktop.world;
    const fromWindow = await playOn(virtualHostFor, ['--config', window.configPath, '--new', '--seed', '17']);
    const fromTerminal = await playOn(terminalHostFor(world.width, world.height + 1), ['--config', terminal.configPath, '--new', '--seed', '17']);
    assert.equal(fromWindow.exitCode, 0, fromWindow.errors.join(''));
    assert.equal(fromTerminal.exitCode, 0, fromTerminal.errors.join(''));
    const a = loadOnlyColony(window.saves);
    const b = loadOnlyColony(terminal.saves);
    assert.equal(a.loaded.session.state.tick, 4);
    assert.deepEqual(a.loaded.session.runtime, b.loaded.session.runtime, 'the same world size');
    // The two runs differ only in their scratch save folders, which the state keeps a copy of.
    const stateOf = (run) => {
      const state = structuredClone(run.loaded.session.state);
      delete state.lastConfig.persistence.directory;
      return state;
    };
    const differences = differingPaths(stateOf(a), stateOf(b));
    assert.deepEqual(differences, [], `the same seed founds the same colony in the window and in the terminal:\n${differences.join('\n')}`);

    // The window's colony in a terminal of its size plays on; in a smaller one the notice stands in for the map.
    const resumed = await playOn(terminalHostFor(world.width, world.height + 1), ['--config', window.configPath, '--load', a.filePath],
      async (host, run) => {
        await waitFor(() => run.frames.some((frame) => frame.includes('Report')), 'the colony in the terminal');
        host.input.emit('data', Buffer.from('\x03'));
      });
    assert.equal(resumed.exitCode, 0, resumed.errors.join(''));
    const small = await playOn(terminalHostFor(120, 41), ['--config', window.configPath, '--load', a.filePath],
      async (host, run) => {
        await waitFor(() => run.frames.some((frame) => frame.includes(`${world.width}x${world.height}`)), 'the notice');
        host.input.emit('data', Buffer.from('\x03'));
      });
    assert.equal(small.exitCode, 0);
    const notice = small.frames.find((frame) => frame.includes(`${world.width}x${world.height}`));
    const lines = notice.replace(/^\x1b\[H/, '').split('\n').slice(0, -1);
    assert.equal(lines.length, 40, 'the notice fills the screen');
    assert(lines.every((line) => line.length === 120), 'every line as wide as the screen');
    assert(notice.includes('120x40'));

    // Step 4: a colony founded in a smaller terminal comes to the window as its own screen, at its own size.
    const smallWorld = scratchConfig(stopAt(2));
    try {
      const founded = await playOn(terminalHostFor(120, 41), ['--config', smallWorld.configPath, '--new', '--seed', '17']);
      assert.equal(founded.exitCode, 0, founded.errors.join(''));
      const c = loadOnlyColony(smallWorld.saves);
      const inWindow = await playOn(virtualHostFor, ['--config', smallWorld.configPath, '--load', c.filePath],
        async (host, run) => {
          await waitFor(() => (run.sizes || []).some((size) => size.freeRow === false), 'the colony\'s own screen');
          host.sendInput('\x03');
        });
      assert.equal(inWindow.exitCode, 0, inWindow.errors.join(''));
      const own = inWindow.sizes.find((size) => size.freeRow === false);
      assert.deepEqual([own.width, own.height], [c.loaded.session.runtime.totalWidth, c.loaded.session.runtime.totalHeight]);
      assert(own.width < world.width, 'smaller than the desktop world');
    } finally {
      fs.rmSync(smallWorld.dir, { recursive: true, force: true });
    }

    const italian = buildTooSmallFrame({ ...config, display: { ...config.display, language: 'it' } }, { columns: 80, rows: 23 },
      { columns: 190, rows: 60 });
    assert(italian.includes('Il mondo di questa colonia') && !italian.includes('notices.'), 'the notice in Italian');
  } finally {
    fs.rmSync(window.dir, { recursive: true, force: true });
    fs.rmSync(terminal.dir, { recursive: true, force: true });
  }
}

// Step 7: the mouse. The key bar's keycaps as places a click presses (each sending its key, the regions where the
// drawn keycaps are), a press on a map cell putting the lens there, and the terminal's frames carrying none of it.
async function validateMouse() {
  assert.deepEqual(keycapInputs('Space'), [' ']);
  assert.deepEqual(keycapInputs('Esc'), ['\x1b']);
  assert.deepEqual(keycapInputs('Enter'), ['\r']);
  assert.deepEqual(keycapInputs('[ ]'), ['[', ']']);
  assert.deepEqual(keycapInputs('\u2190\u2192'), ['\x1b[D', '\x1b[C']);
  assert.deepEqual(keycapInputs('\u2190\u2191\u2193\u2192'), ['\x1b[D', '\x1b[A', '\x1b[B', '\x1b[C']);
  assert.deepEqual(keycapInputs('1-6'), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(keycapInputs('h'), ['h']);
  const keys = [['Space', 'Pause'], ['[ ]', 'Speed'], ['\u2190\u2192', 'Pages'], ['h', 'Report'], ['1-6', 'Tints']];
  const symbols = { bottomLeft: '+', bottomRight: '+', horizontal: '-' };
  for (const colors of [{ enabled: false }, null]) {
    for (const width of [40, 120]) {
      const plain = stripAnsi(buildKeyEdge(keys, config, width, symbols, colors && { ...colors, map: {}, reset: '' }));
      const regions = keyEdgeRegions(keys, config, width, colors);
      for (const region of regions) {
        assert(region.width > 0 && region.x >= 3 && region.x + region.width <= width + 1, 'a region inside the edge');
        assert.notEqual(plain[region.x], '-', `region ${JSON.stringify(region.input)} starts on a keycap or its label`);
      }
      // Each keycap's first region starts where the keycap is drawn.
      let from = 0;
      for (const [key] of keys) {
        const cap = !colors || colors.enabled !== false ? ` ${key} ` : `[${key}]`;
        const at = plain.indexOf(cap, from);
        const first = regions.find((region) => region.input === keycapInputs(key)[0] && region.x >= from);
        if (at < 0) { assert(!first || first.x < from, `a keycap not drawn has no region (${key}, ${width})`); continue; }
        assert(first && first.x === at, `keycap ${key} at ${at}, region at ${first && first.x} (${width})`);
        from = at + cap.length;
      }
    }
  }

  // A colony's interface marks the key bar; the terminal's frame carries no regions.
  const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
  const session = createGameSession(loadConfig(), runtime, { scenarioId: 'free', seed: 17 });
  const layers = renderLayers(session.state, session.config, runtime, { lens: null, menuAvailable: true });
  const bottom = layers.origin.y + runtime.gridHeight;
  assert(layers.hits.length >= 8, 'the map\'s keys are pressable');
  assert(layers.hits.every((hit) => hit.y === bottom && hit.height === 1), 'on the frame\'s bottom edge');
  for (const input of [' ', 'h', 'x', 'e', 'l']) assert(layers.hits.some((hit) => hit.input === input), `key ${JSON.stringify(input)}`);
  const bottomText = stripAnsi(layers.ui.lines[bottom].text);
  const hHit = layers.hits.find((hit) => hit.input === 'h');
  assert.equal(bottomText.slice(hHit.x, hHit.x + 3), ' h ', 'the h keycap where its region is');
  assert.equal(renderScreen(session.state, session.config, runtime, { lens: null }).hits, undefined, 'none for the terminal');
  const report = (() => { toggleTelemetryPanel(session.state); return renderLayers(session.state, session.config, runtime, { lens: null }); })();
  toggleTelemetryPanel(session.state);
  assert(report.hits.some((hit) => hit.input === '\x1b[C') && report.hits.some((hit) => hit.input === 'h'),
    'the open panel\'s keys are pressable');
  // The wheel over an open panel sends its scrolling keys; with no panel open it zooms the map (no keys).
  assert.deepEqual(report.wheel, { up: '\x1b[A', down: '\x1b[B' }, 'the report scrolls under the wheel');
  assert.equal(layers.wheel, null, 'no panel, no wheel keys');
  toggleLegend(session.state);
  assert.deepEqual(renderLayers(session.state, session.config, runtime, { lens: null }).wheel, { up: '\x1b[D', down: '\x1b[C' },
    'the legend pages under the wheel');
  toggleLegend(session.state);

  // placeLens: the nearest allowed cell, a dashboard cell stepped off.
  const lens = createLens();
  openLens(lens, session.state, runtime);
  assert(placeLens(lens, runtime, 30, 12) || (lens.x === 30 && lens.y === 12));
  assert.deepEqual([lens.x, lens.y], [30, 12]);
  placeLens(lens, runtime, runtime.gridWidth - 2, 1);
  assert(lensCellAllowed(runtime, lens.x, lens.y), 'a press on the dashboard lands beside it');

  // The game on a layered virtual host: a press on a map cell opens the lens there; a second press on it opens the
  // detail view; the frame's regions reach the window.
  const { dir, configPath } = scratchConfig();
  const frames = [];
  let exitCode = null;
  const errors = [];
  const world = config.display.desktop.world;
  const host = createVirtualHost({ columns: world.width, rows: world.height + 1, layers: true,
    onFrame: (frame) => frames.push(frame), onExit: (code) => { exitCode = code; }, onError: (text) => errors.push(text) });
  const app = createGameApp(host, { argv: ['--config', configPath, '--new', '--seed', '17'] });
  try {
    app.run();
    await waitFor(() => frames.some((frame) => frame.map), 'a colony\'s layered frame');
    const last = () => frames[frames.length - 1];
    assert(last().hits.some((hit) => hit.input === 'x'), 'the regions reach the window');
    host.sendInput(' ');
    host.sendPointer({ kind: 'cell', x: 40, y: 20 });
    await waitFor(() => last().map && last().map.cursor && last().map.cursor.x === 40, 'the lens at the pressed cell');
    assert.deepEqual(last().map.cursor, { x: 40, y: 20 });
    host.sendPointer({ kind: 'cell', x: 41, y: 20 });
    await waitFor(() => last().map.cursor && last().map.cursor.x === 41, 'the cursor moved by a press');
    host.sendPointer({ kind: 'cell', x: 41, y: 20 });
    await waitFor(() => last().hits.some((hit) => hit.input === 'd') && last().hits.findIndex((hit) => hit.input === 'd')
      < last().hits.findIndex((hit) => hit.input === 'x'), 'the detail view (its keys put d before x)');
    host.sendPointer({ kind: 'bogus' });
    host.sendPointer({ kind: 'cell', x: 'a', y: null });
    host.sendInput('\x03');
    await waitFor(() => exitCode !== null, 'the game to end');
    assert.equal(exitCode, 0, errors.join(''));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Step 5's remainder: the interface on a grid of its own (the window's choice), the map the world's. The grid keeps the
// world's shape at cells of the interface's size; the game lays its panels out on it and the lens panel keeps away
// from where the camera shows the cursor; a layered virtual host resized to that grid sends frames of its size with
// the world under them.
async function validateInterfaceGrid() {
  // The grid fills the window: the auto-fit's cell is the grid's, and less than a cell is left on each axis (half a
  // cell each side), on common windows at 1x and 2x.
  for (const [cssWidth, cssHeight] of [[1600, 1000], [1280, 800], [1920, 1080], [2560, 1440], [800, 500], [1000, 1400]]) {
    for (const dpr of [1, 2]) {
      const width = cssWidth * dpr;
      const height = cssHeight * dpr;
      const grid = interfaceGrid({ width, height, cellPx: 8 * dpr, minColumns: 120, minRows: 40, maxColumns: 400, maxRows: 130 });
      const fit = fitCells({ width, height, columns: grid.columns, rows: grid.rows });
      const label = `${cssWidth}x${cssHeight} at ${dpr}x`;
      assert.equal(fit.cellW, grid.cellW, `${label}: the fit's cell is the grid's`);
      assert(width - fit.cellW * grid.columns < fit.cellW, `${label}: less than a cell left across`);
      assert(height - fit.cellH * grid.rows < fit.cellH, `${label}: less than a cell left down`);
      assert(grid.columns >= 120 && grid.rows >= 40 && grid.columns <= 400 && grid.rows <= 130, `${label}: inside the limits`);
      // A window that holds the least cells at the interface's size gets cells of that size.
      if (cssWidth >= 120 * 8 && cssHeight >= 40 * 8 * (1.164 / 0.602)) assert(grid.cellW >= 8 * dpr - 0.5, `${label}: cells of the interface's size`);
    }
  }
  const larger = interfaceGrid({ width: 3200, height: 2000, cellPx: 20 });
  const smaller = interfaceGrid({ width: 3200, height: 2000, cellPx: 16 });
  assert(larger.columns < smaller.columns && larger.rows < smaller.rows, 'larger interface cells, fewer of them');
  // The world fills its area at zoom 1, its cells' shape kept near the font's; past the limit it overflows one side.
  const ratio = 1.164 / 0.602;
  const near = worldCell({ width: 3168, height: 1922, columns: 238, rows: 73 });
  assert(Math.abs(near.cellW * 238 - 3168) < 1e-6 && Math.abs(near.cellH * 73 - 1922) < 1e-6, 'the world fills the area');
  const tall = worldCell({ width: 1000, height: 3000, columns: 238, rows: 73, maxStretch: 1.15 });
  assert(Math.abs(tall.cellH / tall.cellW / ratio - 1.15) < 1e-9 && tall.cellW * 238 > 1000 && Math.abs(tall.cellH * 73 - 3000) < 1e-6, 'a tall area: the world wider than it');
  const wide = worldCell({ width: 6000, height: 600, columns: 238, rows: 73, maxStretch: 1.15 });
  assert(Math.abs(wide.cellH / wide.cellW / ratio - 1 / 1.15) < 1e-9 && wide.cellH * 73 > 600, 'a wide area: the world taller than it');

  const sessionConfig = loadConfig();
  const runtime = buildRuntime(sessionConfig.display, { columns: 240, rows: 75 });
  const uiRuntime = buildRuntime(sessionConfig.display, { columns: 200, rows: 62 });
  const session = createGameSession(sessionConfig, runtime, { scenarioId: 'free', seed: 17 });
  while (session.state.tick < 200) advanceGameSession(session);
  const layers = renderLayers(session.state, sessionConfig, runtime, { lens: null, menuAvailable: true, uiRuntime });
  assert.equal(layers.map.length, runtime.gridHeight, 'the map is the world');
  assert.equal(layers.map[0].length, runtime.gridWidth);
  assert.deepEqual(layers.area, { width: uiRuntime.gridWidth, height: uiRuntime.gridHeight }, 'the interface\'s map area');
  const cells = layers.ui.toCells();
  assert.deepEqual([cells.width, cells.height], [uiRuntime.totalWidth, uiRuntime.totalHeight], 'the interface at its own size');
  assert(layers.hits.length > 0 && layers.hits.every((hit) => hit.y === layers.origin.y + uiRuntime.gridHeight), 'its key bar');
  // The lens panel keeps away from where the cursor shows: at the world's bottom right it goes left.
  const at = (x, y, view) => {
    const lens = { ...createLens(), open: true, x, y };
    return renderLayers(session.state, sessionConfig, runtime, { lens, uiRuntime, view });
  };
  const leftOf = (frame) => {
    const rows = frame.ui.lines.filter((line) => line.cells).map((line) => line.cells.map((cell) => cell === TRANSPARENT_CELL));
    const bottom = rows[rows.length - 3];
    return bottom.indexOf(false) < bottom.length / 2;
  };
  assert(!leftOf(at(10, 10)), 'a cursor top left: the panel bottom right');
  assert(leftOf(at(runtime.gridWidth - 8, runtime.gridHeight - 4)), 'a cursor bottom right: the panel bottom left');
  // Zoomed on the world's top left corner, a cursor at (50, 20) shows at the bottom right of the area.
  assert(leftOf(at(55, 21, { x: 0, y: 0, width: 60, height: 24 })), 'the camera\'s view places the panel');
  // The terminal's frames are untouched: without a grid of its own the interface is the world's frame.
  const plain = renderLayers(session.state, sessionConfig, runtime, { lens: null });
  assert.deepEqual(plain.area, { width: runtime.gridWidth, height: runtime.gridHeight });

  // A layered virtual host resized to the window's grid: frames of that size, the world under them.
  const { dir, configPath } = scratchConfig();
  const frames = [];
  let exitCode = null;
  const errors = [];
  const desktopWorld = config.display.desktop.world;
  const host = createVirtualHost({ columns: desktopWorld.width, rows: desktopWorld.height + 1, layers: true,
    onFrame: (frame) => frames.push(frame), onExit: (code) => { exitCode = code; }, onError: (text) => errors.push(text) });
  const app = createGameApp(host, { argv: ['--config', configPath, '--new', '--seed', '17'] });
  try {
    app.run();
    await waitFor(() => frames.some((frame) => frame.map), 'a colony\'s layered frame');
    host.resize(150, 48);
    host.sendPointer({ kind: 'view', x: 10, y: 5, width: 120, height: 37.5 });
    host.sendInput('x');
    await waitFor(() => { const last = frames[frames.length - 1]; return last.map && last.width === 150 && last.map.cursor; }, 'a frame at the new grid');
    const last = frames[frames.length - 1];
    assert.equal(last.height, 47, 'the free row kept');
    assert.deepEqual([last.map.width, last.map.height], [desktopWorld.width - 2, desktopWorld.height - 2], 'the world under it');
    assert.deepEqual(last.map.area, { width: 148, height: 45 }, 'the interface\'s map area');
    host.sendPointer({ kind: 'view', x: 'no' });
    host.sendInput('\x03');
    await waitFor(() => exitCode !== null, 'the game to end');
    assert.equal(exitCode, 0, errors.join(''));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // The desktop host resizes its virtual screen on the window's message (one row more, the free row).
  const sent = [];
  const port = new EventEmitter();
  port.postMessage = (message) => sent.push(message);
  const desktop = createDesktopHost({ port, onExit: () => {} });
  // The game's first screen waits for the window's grid: without one the wait ends at its limit, after one at once.
  assert.equal(await desktop.whenSized(20), false, 'no grid yet: the wait ends at its limit');
  const waiting = desktop.whenSized(60000);
  port.emit('message', { data: { type: 'resize', columns: 180, rows: 56 } });
  assert.equal(await waiting, true, 'the window\'s grid ends the wait');
  assert.equal(await desktop.whenSized(60000), true, 'and every later wait');
  assert.deepEqual(desktop.size(config.display), { columns: 180, rows: 56 });
  port.emit('message', { data: { type: 'resize', columns: 'wide', rows: 56 } });
  assert.deepEqual(desktop.size(config.display), { columns: 180, rows: 56 }, 'nonsense ignored');
}

// Step 7, second part: the panels' items and the menus with the mouse alone. Report tabs send the page keys that open
// them, Event Log entries the keys that bring them to the top (the top one Enter), guild cards the keys that walk the
// board to them (the selected one Enter), a menu's rows the arrows to them (the selected one Enter), a setting's ◄ ►
// its change and a keycap its key; the wheel moves through a menu. On the window's game, Options reached and left by
// presses alone.
async function validateMousePanels() {
  const sessionConfig = loadConfig();
  const runtime = buildRuntime(sessionConfig.display, { columns: 240, rows: 75 });
  const uiRuntime = buildRuntime(sessionConfig.display, { columns: 200, rows: 62 });
  const session = createGameSession(sessionConfig, runtime, { scenarioId: 'free', seed: 17 });
  while (session.state.tick < 200) advanceGameSession(session);
  const state = session.state;
  const draw = () => renderLayers(state, sessionConfig, runtime, { lens: null, menuAvailable: true, uiRuntime });
  const textOf = (frame, hit) => {
    const cells = frame.ui.toCells();
    const at = hit.y * cells.width + hit.x;
    return String.fromCodePoint(...cells.glyphs.slice(at, at + hit.width));
  };
  const keyBarRow = (frame) => frame.origin.y + uiRuntime.gridHeight;
  const panelHits = (frame) => frame.hits.filter((hit) => hit.y !== keyBarRow(frame));
  const count = (input, key) => (input.match(new RegExp(key.replace(/[[\]]/g, '\\$&'), 'g')) || []).length;

  // The report's tabs: the four tabs not open, left to right one more page each; the last one, once open, leaves
  // the first four pages behind it.
  toggleTelemetryPanel(state);
  let frame = draw();
  let tabs = panelHits(frame);
  assert.equal(tabs.length, 4, 'four tabs to press');
  assert(tabs.every((hit, index) => hit.input === '\x1b[C'.repeat(index + 1)), 'each tab one page further');
  assert(new Set(tabs.map((hit) => textOf(frame, hit).trim())).size === 4 && tabs.every((hit) => textOf(frame, hit).trim()), 'on the tabs');
  const lastName = textOf(frame, tabs[3]).trim();
  moveTelemetryPanelPage(state, count(tabs[3].input, '\x1b[C'));
  frame = draw();
  tabs = panelHits(frame);
  assert(tabs.every((hit, index) => hit.input === '\x1b[D'.repeat(4 - index)), 'back to the earlier pages');
  assert(!tabs.some((hit) => textOf(frame, hit).trim() === lastName), 'the open tab is not pressed');
  toggleTelemetryPanel(state);

  // The Event Log: an entry's rows bring it to the top, the top entry's rows send Enter.
  toggleEventLogPanel(state);
  frame = draw();
  const entries = panelHits(frame);
  const tops = entries.filter((hit) => hit.input === '\r');
  assert(tops.length >= 1, 'the top entry sends Enter');
  const further = entries.filter((hit) => /^(\x1b\[A)+$/.test(hit.input));
  assert(further.length >= 2, 'later entries to press');
  for (const hit of further) {
    const steps = count(hit.input, '\x1b[A');
    state.ui.eventLog.offset = 0;
    moveEventLogOffset(state, steps);
    const entry = eventLogEntryAt(state, state.ui.eventLog);
    const rows = entries.filter((other) => other.input === hit.input).map((other) => textOf(frame, other)).join(' ').replace(/\s+/g, ' ');
    const words = entry.message.replace(/\s+/g, ' ').slice(0, 12);
    assert(rows.includes(words), `entry ${steps} brought to the top: ${words}`);
  }
  state.ui.eventLog.offset = 0;
  ensureEventLogState(state);
  assert.deepEqual(panelWheelKeys(state), { up: '\x1b[B', down: '\x1b[A' }, 'the wheel down goes to older entries');
  toggleEventLogPanel(state);

  // The guild's board: each card sends the keys that walk the board's order to it, the selected card Enter.
  toggleGuildPanel(state);
  const items = listGuildItems(state, sessionConfig);
  assert(items.length >= 2, 'cards on the board');
  frame = draw();
  let cards = panelHits(frame);
  assert(cards.some((hit) => hit.input === '\r'), 'the selected card opens');
  const farthest = cards.reduce((best, hit) => (hit.input.length > best.input.length ? hit : best));
  const steps = count(farthest.input, '\x1b[C');
  assert(steps >= 1 && farthest.input === '\x1b[C'.repeat(steps));
  for (let step = 0; step < steps; step += 1) moveGuildSelection(state, sessionConfig, uiRuntime, 1, 0);
  assert.equal(state.ui.guildPanel.selected, items[steps].key, 'the card pressed is selected');
  frame = draw();
  cards = panelHits(frame);
  const same = cards.find((hit) => hit.x === farthest.x && hit.y === farthest.y);
  assert(same && same.input === '\r', 'pressed again, it opens');
  assert(cards.some((hit) => hit.input === '\x1b[D'.repeat(steps)), 'the first card back to the left');
  toggleGuildPanel(state);

  // A menu's places: rows, a setting's arrows first, keycaps; the wheel.
  const model = { screen: 'options', title: 'OPTIONS', selected: 1, items: [
    { label: 'Language', hint: '\u25c4 English \u25ba', hintShort: 'English' },
    { label: 'Colours', hint: '\u25c4 On \u25ba', hintShort: 'On' },
    { label: 'Back', detail: 'Back to the menu.' },
  ], keys: [['\u2191\u2193', 'choose'], ['\u2190\u2192', 'change'], ['Esc', 'back']] };
  const out = {};
  const text = stripAnsi(renderStartMenu(model, 120, 40, sessionConfig, out)).split('\n');
  const rowOf = (label) => out.hits.find((hit) => hit.width > 2 && text[hit.y].slice(hit.x, hit.x + hit.width).includes(label));
  assert.equal(rowOf('Language').input, '\x1b[A');
  assert.equal(rowOf('Colours').input, '\r');
  assert.equal(rowOf('Back').input, '\x1b[B');
  const arrows = out.hits.filter((hit) => hit.width === 2);
  assert(arrows.some((hit) => hit.input === '\x1b[A\x1b[D') && arrows.some((hit) => hit.input === '\x1b[A\x1b[C'), 'another row\'s setting: selected, then changed');
  assert(arrows.some((hit) => hit.input === '\x1b[D') && arrows.some((hit) => hit.input === '\x1b[C'), 'the selected setting changed');
  assert(out.hits.indexOf(arrows[0]) < out.hits.indexOf(rowOf('Colours')), 'the arrows before the rows');
  for (const input of ['\x1b[A', '\x1b[B', '\x1b[D', '\x1b[C', '\x1b']) assert(out.hits.some((hit) => hit.input === input && hit.width < 20), `keycap ${JSON.stringify(input)}`);
  assert.deepEqual(out.wheel, { up: '\x1b[A', down: '\x1b[B' });
  assert.equal(stripAnsi(renderStartMenu(model, 120, 40, sessionConfig)), text.join('\n'), 'the menu drawn the same');

  // The window's game: Options pressed (selected, then confirmed), then its Esc keycap, by presses alone.
  const { dir, configPath } = scratchConfig();
  const frames = [];
  let exitCode = null;
  const errors = [];
  const desktopWorld = config.display.desktop.world;
  const host = createVirtualHost({ columns: 160, rows: 51, layers: true,
    onFrame: (sent) => frames.push({ text: virtualTerminalTextOf(sent).split('\n'), hits: sent.hits || [], wheel: sent.wheel }),
    onExit: (code) => { exitCode = code; }, onError: (line) => errors.push(line) });
  const app = createGameApp(host, { argv: ['--config', configPath] });
  const press = (label) => {
    const last = frames[frames.length - 1];
    const hit = last.hits.find((entry) => entry.width > 2 && last.text[entry.y].slice(entry.x, entry.x + entry.width).includes(label));
    assert(hit, `a place to press for ${label}`);
    host.sendInput(hit.input);
    return hit;
  };
  try {
    app.run();
    await waitFor(() => frames.length && frames[frames.length - 1].hits.length, 'the menu\'s places');
    assert.deepEqual(frames[frames.length - 1].wheel, { up: '\x1b[A', down: '\x1b[B' }, 'the menu\'s wheel');
    const before = frames.length;
    assert.notEqual(press('Options').input, '\r', 'first selected');
    await waitFor(() => frames.length > before && frames[frames.length - 1].hits.some((hit) => hit.input === '\r'
      && frames[frames.length - 1].text[hit.y].includes('Options')), 'Options selected');
    press('Options');
    await waitFor(() => frames[frames.length - 1].text.some((line) => line.includes('OPTIONS')), 'the options screen');
    const esc = frames[frames.length - 1].hits.find((hit) => hit.input === '\x1b');
    assert(esc, 'the Esc keycap');
    host.sendInput(esc.input);
    await waitFor(() => frames[frames.length - 1].text.some((line) => line.includes('Seven Kingdoms')), 'back home', 5000);
    host.sendInput('\x03');
    await waitFor(() => exitCode !== null, 'the game to end');
    assert.equal(exitCode, 0, errors.join(''));
    assert(desktopWorld.width > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Step 8: the other screens natively. The start menu, the site picker and the World map hand out their rows of
// cells, whose text is the terminal's frame byte for byte; on a layered virtual host every screen from the menu to
// the World map comes as cells (none read back as text), a hold's local view and the overview as two layers (the
// local map the desktop world's map area, the overview the whole atlas at its own cells, the market over it), the
// World map's keycaps as places to press, and a press on a hold of the overview selects it, a second visits it.
async function validateNativeScreens() {
  const { renderAtlasSetup } = require('../../src/render/kingdoms/site_picker');
  const { createScreen } = require('../../src/render/screen');
  const { renderKingdomsFrame, renderKingdomsLayers } = require('../../src/render/kingdoms');
  const { autoAtlasSites, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
  const { createWorld } = require('../../src/modes/kingdoms/world');
  const live = loadConfig();
  const same = (text, lines, width, what) => {
    assert(Array.isArray(lines) && lines.length, `${what}: its lines`);
    assert.equal(createScreen(width, lines).toAnsi(), `${text}\n`, `${what}: the screen's text is the frame's`);
  };
  for (const [width, height] of [[80, 23], [190, 59], [300, 89]]) {
    for (const screen of ['main', 'colony']) {
      const out = {};
      const model = { screen, items: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }], selected: 0 };
      same(renderStartMenu(model, width, height, live, out), out.lines, width, `the ${screen} menu at ${width}x${height}`);
    }
  }
  const atlas = createWorldAtlas(live, 101);
  const locations = autoAtlasSites(atlas, 3);
  const pickerOut = {};
  const picker = renderAtlasSetup({ atlas, seed: 101, locations: locations.slice(0, 1), total: 3, cursor: locations[1],
    scenario: null }, live, 120, 39, '', null, pickerOut);
  same(picker, pickerOut.lines, 120, 'the site picker');
  const world = createWorld(live, { seed: 101, controller: 'council', preset: 'atlas', locations }, { executor: { mode: 'serial' } });
  const view = (local, extra = {}) => ({ local, selected: 0, ended: false, time: { paused: true, speed: 1 }, marketOpen: false,
    reportOpen: false, message: '', saving: false, boxes: true, legend: null, marketTab: 0, panelScroll: 0, history: {},
    holdPanel: null, ...extra });
  for (const local of [false, true]) {
    const out = {};
    same(renderKingdomsFrame(world, view(local), live, 190, 59, 1000, out), out.lines, 190, `the World map (${local ? 'local' : 'overview'})`);
    assert(out.hits.some((hit) => hit.input === ' ' && hit.y === 58), 'the World map\'s keycaps on its bottom border');
    const layers = renderKingdomsLayers(world, view(local), live, 240, 75, 1000, { width: 188, height: 58 });
    const size = local ? [188, 58] : [atlas.width, atlas.height];
    assert.deepEqual([layers.map[0].length, layers.map.length], size, 'the map layer\'s size');
    assert.deepEqual(layers.area, { width: 238, height: 73 });
    assert.equal(layers.ui.width, 240);
    const cells = layers.ui.toCells();
    const middle = 37 * 240 + 120;
    assert(cells.flags[middle] & 32, 'the interface transparent where the map shows');
    assert(layers.focus && layers.focus.x >= 0 && layers.focus.x < size[0] && layers.focus.y < size[1], 'the focus inside the map');
  }
  // The overview's labels (E282): the holds' badges and a realm's banners on the interface, where the camera shows each
  // site, never on the map the camera scales; a label pressed selects its hold, the selected one's Enter.
  const plainText = (value) => String(value).replace(/\x1b\[[0-9;]*m/g, '');
  const uiText = (screen) => {
    const cells = screen.toCells();
    return Array.from(cells.glyphs, (code) => String.fromCodePoint(code || 32)).join('');
  };
  const realmWorld = createWorld(live, { seed: 101, controller: 'council', preset: 'atlas', locations: autoAtlasSites(atlas, 7),
    kind: 'realm' }, { executor: { mode: 'serial' } });
  for (const [label, labelled] of [['seven colonies', world], ['a realm', realmWorld]]) {
    const whole = renderKingdomsLayers(labelled, view(false), live, 240, 75, 1000, { width: 188, height: 58 });
    const mapText = whole.map.map((row) => plainText(row.join(''))).join('\n');
    for (const kingdom of labelled.kingdoms) {
      assert(!mapText.includes(kingdom.name), `${label}: ${kingdom.name} not on the map layer`);
    }
    assert(uiText(whole.ui).includes(labelled.kingdoms[0].name), `${label}: the first hold named on the interface`);
    const inArea = (hit) => hit.y >= 1 && hit.y <= 73;
    assert(whole.hits.some((hit) => inArea(hit) && hit.input === '\r'), `${label}: the selected hold's label sends Enter`);
    const next = labelled.realm ? '\t' : '\x1b[B';
    assert(whole.hits.some((hit) => inArea(hit) && hit.input === next), `${label}: the next hold's label selects it`);
    // The camera on the first site alone: its label in the middle of the map area, the others out of view.
    const site = labelled.plan.sites[0].location;
    const camera = { x: site.x - 10, y: site.y - 5, width: 20, height: 10 };
    const zoomed = renderKingdomsLayers(labelled, view(false, { camera }), live, 240, 75, 1000, { width: 188, height: 58 });
    // The labels' places inside the map area (the key bar's Enter keycap lies on the bottom border).
    const labels = zoomed.hits.filter((hit) => hit.y >= 1 && hit.y <= 73
      && (hit.input === '\r' || /^(\t+|(\x1b\[B)+)$/.test(hit.input)));
    const own = labels.find((hit) => hit.input === '\r');
    assert(own && Math.abs(own.x - (1 + Math.floor(10.5 * 238 / 20) - 1)) <= 1 && Math.abs(own.y - (1 + Math.floor(5.5 * 73 / 10))) <= 1,
      `${label}: the first hold's label where the camera shows its site`);
    const inView = labelled.plan.sites.filter(({ location }) => location.x >= camera.x && location.x < camera.x + camera.width
      && location.y >= camera.y && location.y < camera.y + camera.height).length;
    assert(labels.length <= Math.max(1, inView), `${label}: no label for a site out of view`);
  }
  // The game on a layered virtual host, from the start menu to the World map and back.
  const { dir, configPath } = scratchConfig((scratch) => {
    scratch.kingdoms.executor.mode = 'serial';
  });
  const frames = [];
  let exitCode = null;
  const errors = [];
  const host = createVirtualHost({ columns: 240, rows: 76, layers: true, onFrame: (frame) => frames.push(frame),
    onExit: (code) => { exitCode = code; }, onError: (text) => errors.push(text) });
  const app = createGameApp(host, { argv: ['--config', configPath] });
  const text = (frame) => virtualTerminalTextOf(frame);
  const last = () => frames[frames.length - 1];
  try {
    app.run();
    await waitFor(() => frames.length && text(last()).includes('NODEDWARVES'), 'the start menu');
    host.sendInput('k');
    await waitFor(() => text(last()).includes('New world'), 'the Seven Kingdoms menu');
    host.sendInput('\r');
    await waitFor(() => /WORLD MAP/.test(text(last())), 'the site picker');
    host.sendInput('a');
    await waitFor(() => /Enter/.test(text(last())) && /7/.test(text(last())), 'the sites placed');
    host.sendInput('\r');
    await waitFor(() => last().map, 'the World map', 60000);
    host.sendInput('\r');
    const desktopArea = [live.display.desktop.world.width - 2, live.display.desktop.world.height - 2];
    await waitFor(() => last().map && last().map.width === desktopArea[0], 'a hold\'s local view');
    assert.deepEqual([last().map.width, last().map.height], desktopArea, 'the local view at the desktop world\'s map area');
    assert(last().hits.some((hit) => hit.input === '\x1b'), 'Esc as a keycap');
    host.sendInput('\x1b');
    await waitFor(() => last().map && last().map.width === atlas.width, 'the overview');
    assert(/World map/.test(text(last())));
    // The menu founds the realm reborn: a press on a neighbour selects it, a second press opens its page in the
    // council hall over the map layer; Esc goes back to the cards, then closes the hall.
    const second = world.plan.sites[1] ? world.plan.sites[1].location : null;
    const target = second || last().map.focus;
    const before = frames.length;
    host.sendPointer({ kind: 'cell', x: target.x, y: target.y });
    await waitFor(() => frames.length > before, 'a frame after the press');
    host.sendPointer({ kind: 'cell', x: target.x, y: target.y });
    await waitFor(() => /neighbouring kingdom/.test(text(last())), 'the pressed neighbour\'s page');
    assert(last().map && last().map.width === atlas.width, 'the council hall over the map layer');
    host.sendInput('\x1b');
    await waitFor(() => !/neighbouring kingdom/.test(text(last())), 'the neighbours\' cards');
    host.sendInput('\x1b');
    await waitFor(() => last().map && last().map.width === atlas.width && !/Council of/.test(text(last())),
      'the overview again');
    host.sendInput('m');
    await waitFor(() => /Caravans|Routes/.test(text(last())), 'the market');
    assert(last().map && last().map.width === atlas.width, 'the market over the map layer');
    assert(frames.every((frame) => frame.freeRow === false), 'no screen read back as text');
    host.sendInput('\x03');
    await waitFor(() => exitCode !== null, 'the game to end', 60000);
    assert.equal(exitCode, 0, errors.join(''));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Step 9: the window's own look. With `windowEffects` the map layer hands the fields the window draws itself: each
// cell's lantern light (the backgrounds left unlit) at night, the clouds' darkness (the cells keeping their colours)
// and the sea's mask; without it nothing changes and no field is made, and the interface is the same either way.
function validateWindowEffects() {
  const { withArchetype } = require('../../src/render/map/map_export');
  const sessionConfig = withArchetype(loadConfig(), 'coast');
  const runtime = buildRuntime(sessionConfig.display, { columns: 190, rows: 61 });
  const session = createGameSession(sessionConfig, runtime, { scenarioId: 'free', seed: 23 });
  while (session.state.tick < 600) advanceGameSession(session);
  const { state } = session;
  const all = { nightGlow: true, clouds: true, sea: true };
  const settings = sessionConfig.display.day_night;
  const cycle = settings.day_ticks + 2 * settings.transition_ticks + settings.night_ticks;
  const tick = state.tick;
  const weather = state.weather.type;
  const at = (phase, type) => { state.tick = tick - (tick % cycle) + phase; state.weather.type = type; };
  const draw = (windowEffects) => renderLayers(state, sessionConfig, runtime, { lens: null, menuAvailable: true,
    animationMs: 1000, windowEffects });
  try {
    at(settings.day_ticks + settings.transition_ticks + 5, 'clear');
    const plain = draw(undefined);
    assert.equal(plain.effects, null, 'no fields without the window effects');
    const night = draw(all);
    const count = runtime.gridWidth * runtime.gridHeight;
    assert(night.effects.light instanceof Uint8Array && night.effects.light.length === count, 'the light at night');
    assert(night.effects.light.some((value) => value > 0), 'lanterns lit');
    assert(night.effects.glow && night.effects.glow.darkness > 0 && night.effects.glow.color.some((value) => value > 0));
    assert(night.effects.sea && night.effects.sea.some(Boolean), 'the sea on a coast world');
    state.terrain.types.forEach((row, y) => row.forEach((type, x) => {
      if (x < runtime.gridWidth) assert.equal(night.effects.sea[y * runtime.gridWidth + x], type === 'sea' ? 1 : 0);
    }));
    assert.equal(night.ui.toAnsi(), plain.ui.toAnsi(), 'the interface unchanged by the window effects');
    // The lit cells' backgrounds are left unlit for the window to light; the glyphs keep their night colours.
    const lit = night.effects.light.findIndex((value) => value > 200);
    const x = lit % runtime.gridWidth; const y = Math.floor(lit / runtime.gridWidth);
    const bgOf = (cell) => (/48;2;(\d+);(\d+);(\d+)/.exec(String(cell)) || []).slice(1).map(Number);
    const sum = (rgb) => rgb.reduce((a, b) => a + b, 0);
    if (bgOf(plain.map[y][x]).length && bgOf(night.map[y][x]).length) {
      assert(sum(bgOf(night.map[y][x])) < sum(bgOf(plain.map[y][x])), 'the glow left to the window');
    }
    // By day no light; clouds go to the shade field and the cells keep their colours.
    at(40, 'storm');
    const day = draw(all);
    const dayPlain = draw(undefined);
    assert.equal(day.effects.light, null, 'no light by day');
    assert(day.effects.shade && day.effects.shade.some((value) => value > 0), 'the clouds\' darkness');
    const noClouds = renderLayers(state, (() => { const c = structuredClone(sessionConfig); c.display.weather_effects.enabled = false; return c; })(),
      runtime, { lens: null, menuAvailable: true, animationMs: 1000, windowEffects: { nightGlow: false, clouds: true, sea: false } });
    assert.equal(noClouds.effects.shade, null, 'no shade without the weather');
    let differing = 0;
    for (let row = 0; row < day.map.length; row += 1) for (let col = 0; col < day.map[row].length; col += 1) {
      if (day.map[row][col] !== dayPlain.map[row][col]) differing += 1;
    }
    assert(differing > 0, 'the terminal\'s clouds are drawn into the cells');
    assert.equal(draw(undefined).effects, null);
  } finally {
    state.tick = tick;
    state.weather.type = weather;
  }
}

// Step 10: the packaged app reads its files from the app and writes to the user's data folder. With a data folder
// set (`createGameApp` `dataDir`), saves, preferences and World map saves resolve under it, an absolute folder stays
// as it is, and without one everything resolves under the project as before. The map export runs on this Node in a
// terminal and, when the window names its export command, as the app itself in export mode, never with
// ELECTRON_RUN_AS_NODE.
function validatePackagedPaths() {
  const { setDataRoot, getDataRoot, getPicturesRoot, picturesOutDir } = require('../../src/session/data_root');
  const { getPreferencesPath } = require('../../src/session/preferences');
  const { getWorldSaveSettings } = require('../../src/modes/kingdoms/persistence');
  const { exportProcess } = require('../../src/runtime/export_process');
  const root = path.resolve(__dirname, '..', '..');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-data-'));
  const relative = { ...config, persistence: { ...config.persistence, directory: 'saves' } };
  try {
    assert.equal(getDataRoot(root), root);
    assert.equal(getSaveSettings(relative).directory, path.join(root, 'saves'), 'the project\'s saves without a data folder');
    createGameApp({ write() {}, onResize() {} }, { argv: [], rootDir: root, dataDir: data });
    assert.equal(getDataRoot(root), data, 'the game app sets the data folder');
    const settings = getSaveSettings(relative);
    assert.equal(settings.directory, path.join(data, 'saves'), 'saves under the data folder');
    assert(getPreferencesPath(relative, settings).startsWith(path.join(data, 'saves')), 'preferences under the data folder');
    assert(getWorldSaveSettings(relative).directory.startsWith(path.join(data, 'saves')), 'World map saves under it');
    const absolute = path.join(data, 'elsewhere');
    assert.equal(getSaveSettings({ ...config, persistence: { ...config.persistence, directory: absolute } }).directory, absolute);
    // Map pictures: the data folder without a pictures folder, the pictures folder with one (Pictures/NodeDwarves),
    // its files straight inside it (png/, svg/, studio/) rather than under maps/.
    assert.equal(getPicturesRoot(root), data);
    assert.equal(picturesOutDir('maps/studio'), 'maps/studio', 'no pictures folder, the folder unchanged');
    const pictures = path.join(data, 'Pictures', 'NodeDwarves');
    createGameApp({ write() {}, onResize() {} }, { argv: [], rootDir: root, dataDir: data, picturesDir: pictures });
    assert.equal(getPicturesRoot(root), pictures, 'map pictures in the pictures folder');
    assert.equal(getDataRoot(root), data, 'saves still in the data folder');
    assert.deepEqual(['maps', 'maps/studio', 'other', absolute].map(picturesOutDir), ['.', 'studio', 'other', absolute]);
  } finally {
    setDataRoot(null);
    fs.rmSync(data, { recursive: true, force: true });
  }
  assert.equal(getSaveSettings(relative).directory, path.join(root, 'saves'));
  assert.equal(getPicturesRoot(root), root, 'the project\'s maps/ again');
  const script = path.join(root, 'scripts', 'tools', 'export_map.js');
  const saved = { command: process.env.NODEDWARVES_EXPORT, node: process.env.ELECTRON_RUN_AS_NODE };
  try {
    delete process.env.NODEDWARVES_EXPORT;
    const terminal = exportProcess(script, ['--ticks=0']);
    assert.deepEqual([terminal.command, terminal.args], [process.execPath, [script, '--ticks=0']], 'the terminal\'s export');
    process.env.NODEDWARVES_EXPORT = JSON.stringify({ command: '/app/NodeDwarves', args: ['--nodedwarves-export'] });
    process.env.ELECTRON_RUN_AS_NODE = '1';
    const desktop = exportProcess(script, ['--ticks=0']);
    assert.deepEqual([desktop.command, desktop.args], ['/app/NodeDwarves', ['--nodedwarves-export', script, '--ticks=0']]);
    assert.equal(desktop.env.ELECTRON_RUN_AS_NODE, undefined, 'the export runs as Electron, not as Node');
    process.env.NODEDWARVES_EXPORT = 'not json';
    assert.equal(exportProcess(script, []).command, process.execPath, 'a broken setting falls back to the terminal\'s');
  } finally {
    for (const [key, name] of [['command', 'NODEDWARVES_EXPORT'], ['node', 'ELECTRON_RUN_AS_NODE']]) {
      if (saved[key] === undefined) delete process.env[name]; else process.env[name] = saved[key];
    }
  }
  // The packages carry every file the app reads: the stage lists them, the export script included.
  const build = fs.readFileSync(path.join(root, 'desktop', 'build.js'), 'utf8');
  for (const file of ['app.js', 'config.json', "'src'", "'locales'", 'assets/fonts', 'models/policy_best.json', 'export_map.js',
    'export_runner.js', 'offscreen_browser.js']) assert(build.includes(file), `the app's stage holds ${file}`);
}

async function main() {
  validateTerminalHost();
  validatePackagedPaths();
  validateGameObject();
  validateSgr();
  validateVirtualTerminal();
  validateKeyMap();
  validateFit();
  validateProceduralGlyphs();
  await validateDesktopHost();
  validateFramesAsCells();
  validateLayers();
  validateCamera();
  validateWindowEffects();
  await validateVirtualHostGame();
  await validateWorldParity();
  await validateMouse();
  await validateInterfaceGrid();
  await validateMousePanels();
  await validateNativeScreens();
  console.log('desktop contracts ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
