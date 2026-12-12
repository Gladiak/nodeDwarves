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
const { fitCells, stepScale } = require('../../desktop/renderer/fit');
const { drawProceduralGlyph, proceduralKind } = require('../../desktop/renderer/glyphs');
const {
  createCamera, zoomLimits, cameraTransform, zoomCameraAt, panCamera, keepInView, worldCellAt,
} = require('../../desktop/renderer/camera');
const { renderScreen, renderLayers } = require('../../src/render');
const { composeLayers } = require('../../src/render/screen');
const { getShadowDim } = require('../../src/render/panels/panel_frame');
const { toggleTelemetryPanel, toggleLegend } = require('../../src/runtime/panel_state');
const { buildKeyEdge, keyEdgeRegions, keycapInputs } = require('../../src/render/panels/key_bar');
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
    // The menus come as the whole virtual terminal (its free row included), the colony as its own screen.
    assert(frames.every((frame) => frame.width === world.width
      && frame.height === (frame.freeRow ? world.height + 1 : world.height)));
    assert(frames.some((frame) => frame.freeRow === false), 'the colony\'s frames as screens of cells');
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

// Step 3: the window founds the world a 190x60 terminal founds (state equal), and saves move between the two; a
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

async function main() {
  validateTerminalHost();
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
  await validateVirtualHostGame();
  await validateWorldParity();
  await validateMouse();
  console.log('desktop contracts ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
