'use strict';

const { EventEmitter } = require('events');
const { getTerminalSize } = require('../runtime');
const { createVirtualTerminal, resizeVirtualTerminal, writeVirtualTerminal } = require('../render/virtual_terminal');

// A host with virtual streams (DESKTOP.md steps 1-3): the game runs on it exactly as on a terminal, but its output
// lands in a virtual terminal (`src/render/virtual_terminal.js`) and leaves as cells, and its keys come from
// `sendInput`. The desktop window's game host (`desktop/host.js`) is one; tests drive the whole game with another.
// A new colony is founded at the desktop world's size (`display.desktop.world`, DESKTOP.md step 3), whatever the
// virtual screen's size, so a seed founds the same world in the window and in a terminal of that size.

// Virtual input: a raw-mode TTY that emits what `sendInput` is given.
function createVirtualInput() {
  const input = new EventEmitter();
  Object.assign(input, {
    isTTY: true,
    isRaw: false,
    setRawMode(mode) { input.isRaw = Boolean(mode); return input; },
    setEncoding() { return input; },
    resume() { return input; },
    pause() { return input; },
  });
  return input;
}

// The size a colony is founded at in the window: `display.desktop.world` as a terminal of that size would give it
// (columns x rows, the frame included), else the virtual screen's.
function desktopWorldSize(display, fallback) {
  const world = display && display.desktop && display.desktop.world;
  const width = Math.floor(Number(world && world.width));
  const height = Math.floor(Number(world && world.height));
  if (width > 0 && height > 0) return { columns: width, rows: height };
  return fallback;
}

// A virtual host of `columns` x `rows` cells. `onFrame(frame)` receives the screen after each burst of output
// ({ kind: 'screen', width, height, glyphs, fg, bg, flags, version }, fresh arrays); `onExit(code)` and
// `onError(text)` receive the game's end and its error lines.
function createVirtualHost({ columns = 190, rows = 61, onFrame = () => {}, onExit = () => {}, onError = () => {} } = {}) {
  const vt = createVirtualTerminal(columns, rows);
  const input = createVirtualInput();
  const output = new EventEmitter();
  let scheduled = false;
  let sentVersion = -1;
  let exitCode = 0;

  // Send the screen once per burst of writes (the start menu writes a frame in pieces).
  const flush = () => {
    scheduled = false;
    if (vt.version === sentVersion) return;
    sentVersion = vt.version;
    onFrame({ kind: 'screen', width: vt.columns, height: vt.rows, glyphs: vt.glyphs.slice(), fg: vt.fg.slice(),
      bg: vt.bg.slice(), flags: vt.flags.slice(), version: vt.version });
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    setImmediate(flush);
  };
  Object.assign(output, {
    isTTY: true,
    columns: vt.columns,
    rows: vt.rows,
    write(chunk) {
      writeVirtualTerminal(vt, chunk);
      schedule();
      return true;
    },
  });

  const host = {
    kind: 'virtual',
    input,
    output,
    vt,
    interactive: () => true,
    size: (display) => getTerminalSize(display, output),
    worldSize: (display) => desktopWorldSize(display, getTerminalSize(display, output)),
    write: (text) => output.write(text),
    writeFrame: (frame) => output.write(`\x1b[H${typeof frame === 'string' ? frame : frame.toAnsi()}`),
    onInput(fn) {
      const listener = (chunk) => fn(String(chunk));
      input.on('data', listener);
      return () => input.removeListener('data', listener);
    },
    onResize(fn) {
      const listener = () => fn();
      output.on('resize', listener);
      return () => output.removeListener('resize', listener);
    },
    enterScreen: () => output.write('\x1b[?1049h\x1b[H\x1b[2J'),
    leaveScreen: () => {},
    clear: () => output.write('\x1b[2J'),
    hideCursor: () => {},
    showCursor: () => {},
    release: () => {},
    error: (text) => onError(String(text)),
    exit: (code) => onExit(code === undefined ? exitCode : code),
    setExitCode: (code) => { exitCode = code; },
    // The window's side: keys in, a new screen size.
    sendInput: (text) => input.emit('data', String(text)),
    resize(nextColumns, nextRows) {
      resizeVirtualTerminal(vt, nextColumns, nextRows);
      output.columns = vt.columns;
      output.rows = vt.rows;
      output.emit('resize');
      schedule();
    },
    flush,
  };
  return host;
}

module.exports = { createVirtualHost, desktopWorldSize };
