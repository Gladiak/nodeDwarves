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
  parseAnsiLines, rgbColor, packRgb, plainStyle, applySgrStyle, FLAG_BOLD, FLAG_REVERSE, FLAG_UNDERLINE,
} = require('../../src/render/ansi_cells');
const { renderCases } = require('../bench/render_fingerprint');
const { buildRuntime } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { loadConfig } = require('../../src/config');
const { createDesktopHost } = require('../../desktop/host');
const { keyToInput } = require('../../desktop/renderer/keys');
const { fitCells, stepScale } = require('../../desktop/renderer/fit');
const { drawProceduralGlyph, proceduralKind } = require('../../desktop/renderer/glyphs');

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
      onFrame(name, text) {
        writeVirtualTerminal(vt, `\x1b[H${text}`);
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
function scratchConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-desktop-'));
  const scratch = loadConfig();
  scratch.persistence.directory = path.join(dir, 'saves');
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
    assert(frames.every((frame) => frame.width === world.width && frame.height === world.height + 1));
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
  await validateVirtualHostGame();
  console.log('desktop contracts ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
