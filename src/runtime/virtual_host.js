'use strict';

const { EventEmitter } = require('events');
const { getTerminalSize } = require('../runtime');
const { createScreen } = require('../render/screen');
const {
  createVirtualTerminal, resizeVirtualTerminal, writeVirtualTerminal, blitVirtualTerminal,
} = require('../render/virtual_terminal');

// A host with virtual streams (DESKTOP.md steps 1-4): the game runs on it exactly as on a terminal, but its output
// lands in a virtual terminal (`src/render/virtual_terminal.js`) and leaves as cells, and its keys come from
// `sendInput`; a colony's frames come as screens of cells (DESKTOP.md step 4) and leave as they are, at their own
// size, without being read as text. The desktop window's game host (`desktop/host.js`) is one; tests drive the whole
// game with another.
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
// ({ kind: 'screen', width, height, glyphs, fg, bg, flags, version, freeRow }, fresh arrays): the virtual terminal
// whole (`freeRow` true: its last row is the one a terminal keeps free), or a colony's screen at its own size when
// nothing was written after it (`freeRow` false); `onExit(code)` and `onError(text)` receive the game's end and its
// error lines. With `layers` the colony's frames come as two layers (DESKTOP.md step 5): the interface's cells, the
// map's under `map` ({ width, height, x, y, cursor, glyphs, fg, bg, flags }, x and y where its first cell sits under
// the interface, `cursor` the lens cursor's world cell or null, `focus` the story focus's event and cell or null,
// `area` the interface's map area in its own cells, where the window shows the world), the interface transparent where the map shows; the
// virtual terminal is then left as it was.
function createVirtualHost({
  columns = 190, rows = 61, layers = false, onFrame = () => {}, onExit = () => {}, onError = () => {},
} = {}) {
  const vt = createVirtualTerminal(columns, rows);
  const input = createVirtualInput();
  const output = new EventEmitter();
  let scheduled = false;
  let sentVersion = -1;
  let exitCode = 0;
  // The last colony screen's cells and the terminal's version once they were copied into it.
  let screenCells = null;
  let screenVersion = -1;
  // Where a press goes on the text screens (the start menu's rows and keycaps, DESKTOP.md step 7), from `setHits`.
  let textHits = [];
  let textWheel = null;

  // Send the screen once per burst of writes (the start menu writes a frame in pieces).
  const flush = () => {
    scheduled = false;
    if (vt.version === sentVersion) return;
    sentVersion = vt.version;
    if (screenCells && screenVersion === vt.version) {
      const cells = screenCells;
      onFrame({ kind: 'screen', width: cells.width, height: cells.height, glyphs: cells.glyphs, fg: cells.fg,
        bg: cells.bg, flags: cells.flags, version: vt.version, freeRow: false, map: cells.map || null, hits: cells.hits || [],
        wheel: cells.wheel || null });
      return;
    }
    onFrame({ kind: 'screen', width: vt.columns, height: vt.rows, glyphs: vt.glyphs.slice(), fg: vt.fg.slice(),
      bg: vt.bg.slice(), flags: vt.flags.slice(), version: vt.version, freeRow: true, hits: textHits,
      wheel: textWheel });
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
    layers,
    input,
    output,
    vt,
    interactive: () => true,
    size: (display) => getTerminalSize(display, output),
    worldSize: (display) => desktopWorldSize(display, getTerminalSize(display, output)),
    write: (text) => output.write(text),
    // A screen of cells (the colony's frames, DESKTOP.md step 4) is copied as cells; text is read as a terminal would.
    writeFrame(frame) {
      if (frame && frame.kind === 'layers') {
        const ui = frame.ui.toCells();
        const width = frame.map.length ? frame.map[0].length : 0;
        ui.map = { ...createScreen(width, frame.map.map((cells) => ({ cells }))).toCells(), x: frame.origin.x, y: frame.origin.y,
          cursor: frame.cursor || null, focus: frame.focus || null,
          area: frame.area || { width: frame.map[0] ? frame.map[0].length : 0, height: frame.map.length },
          effects: frame.effects || null };
        ui.hits = frame.hits || [];
        ui.wheel = frame.wheel || null;
        screenCells = ui;
        vt.version += 1;
        screenVersion = vt.version;
        schedule();
        return;
      }
      if (typeof frame === 'string' || typeof frame.toCells !== 'function') {
        output.write(`\x1b[H${typeof frame === 'string' ? frame : frame.toAnsi()}`);
        return;
      }
      screenCells = frame.toCells();
      // A text screen's places to press (the start menu's, DESKTOP.md step 8) travel with it.
      if (Array.isArray(frame.hits)) { screenCells.hits = frame.hits; screenCells.wheel = frame.wheel || null; }
      blitVirtualTerminal(vt, screenCells);
      screenVersion = vt.version;
      schedule();
    },
    onInput(fn) {
      const listener = (chunk) => fn(String(chunk));
      input.on('data', listener);
      return () => input.removeListener('data', listener);
    },
    // The window's mouse and camera (DESKTOP.md steps 5-7): a press on a map cell ({ kind: 'cell', x, y }) or the
    // world's rectangle the camera shows once it rests ({ kind: 'view', x, y, width, height }), for the game.
    onPointer(fn) {
      const listener = (event) => fn(event);
      input.on('pointer', listener);
      return () => input.removeListener('pointer', listener);
    },
    onResize(fn) {
      const listener = () => fn();
      output.on('resize', listener);
      return () => output.removeListener('resize', listener);
    },
    enterScreen: () => output.write('\x1b[?1049h\x1b[H\x1b[2J'),
    leaveScreen: () => {},
    clear: () => { textHits = []; textWheel = null; output.write('\x1b[2J'); },
    // The places a pointer can press on the text screen just written ({ x, y, width, height, input }) and the keys
    // its wheel sends ({ up, down } or null), sent with it.
    setHits: (hits, wheel = null) => { textHits = Array.isArray(hits) ? hits : []; textWheel = wheel || null; },
    hideCursor: () => {},
    showCursor: () => {},
    release: () => {},
    error: (text) => onError(String(text)),
    exit: (code) => onExit(code === undefined ? exitCode : code),
    setExitCode: (code) => { exitCode = code; },
    // The window's side: keys and presses in, a new screen size.
    sendInput: (text) => input.emit('data', String(text)),
    sendPointer: (event) => input.emit('pointer', event),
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
