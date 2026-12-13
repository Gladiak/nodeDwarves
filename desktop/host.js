'use strict';

const path = require('path');
const fs = require('fs');
const { createVirtualHost } = require('../src/runtime/virtual_host');
const { loadConfig } = require('../src/config');
const { mapBackground } = require('../src/render/map/cartography');

// The desktop host (DESKTOP.md step 2): the game's virtual terminal (`src/runtime/virtual_host.js`) wired to a
// message port. Frames leave as cells (code points, packed colours, flags) after each burst of output; the
// renderer's keys come in as the game's key strings. The first message tells the renderer the screen's settings,
// the default colours and the embedded font (`display.font`), since the renderer never reads the game's files.

const ROOT = path.resolve(__dirname, '..');

// The settings the window needs from config.json, read once.
function desktopSettings(config) {
  const display = config.display || {};
  const desktop = display.desktop || {};
  const font = display.font || {};
  const read = (file) => {
    if (!file) return null;
    const bytes = fs.readFileSync(path.resolve(ROOT, file));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  };
  return {
    desktop,
    background: mapBackground(config),
    fonts: {
      family: font.family || 'DejaVu Sans Mono',
      regular: read(font.files && font.files.regular),
      bold: read(font.files && font.files.bold),
      fallback: font.export_fallback || 'monospace',
    },
  };
}

// The virtual screen the game draws on: the desktop world's size, one row more (the row a terminal keeps free).
function screenSize(config) {
  const world = config.display && config.display.desktop && config.display.desktop.world;
  return { columns: Math.max(20, Math.floor(Number(world && world.width) || 190)),
    rows: Math.max(8, Math.floor(Number(world && world.height) || 60)) + 1 };
}

// The desktop host on `port` (a MessagePortMain or anything with `postMessage` and `on('message')`).
function createDesktopHost({ port, configPath = null, onExit = (code) => process.exit(code) }) {
  const config = loadConfig(configPath);
  const size = screenSize(config);
  let frames = 0;
  // The window's first grid: until it comes the virtual screen is the desktop world's size, not the window's.
  let markSized = () => {};
  const sized = new Promise((resolve) => { markSized = resolve; });
  const host = createVirtualHost({
    columns: size.columns,
    rows: size.rows,
    layers: true,
    onFrame(frame) {
      // The virtual terminal's free bottom row is never drawn; a colony's screen comes at its own size.
      const height = frame.freeRow === false ? frame.height : Math.max(1, frame.height - 1);
      const cells = frame.width * height;
      frames += 1;
      const map = frame.map ? { width: frame.map.width, height: frame.map.height, x: frame.map.x, y: frame.map.y,
        cursor: frame.map.cursor || null, focus: frame.map.focus || null, area: frame.map.area, glyphs: frame.map.glyphs, fg: frame.map.fg, bg: frame.map.bg, flags: frame.map.flags,
        effects: frame.map.effects || null } : null;
      port.postMessage({ type: 'frame', width: frame.width, height, map,
        glyphs: frame.glyphs.subarray(0, cells), fg: frame.fg.subarray(0, cells), bg: frame.bg.subarray(0, cells),
        flags: frame.flags.subarray(0, cells), hits: frame.hits || [], wheel: frame.wheel || null,
        sentAt: Date.now(), index: frames });
    },
    onExit: (code) => {
      port.postMessage({ type: 'exit', code });
      setTimeout(() => onExit(code), 50);
    },
    onError: (text) => {
      process.stderr.write(text);
      port.postMessage({ type: 'error', text });
    },
  });
  port.on('message', (event) => {
    const message = event && event.data;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'key' && typeof message.text === 'string') host.sendInput(message.text);
    else if (message.type === 'pointer' && message.event && typeof message.event === 'object') host.sendPointer(message.event);
    // The window chose the interface's grid (DESKTOP.md step 5): the game lays its screens out at that size, one row
    // more for the row a terminal keeps free; the world stays the desktop world.
    else if (message.type === 'resize' && Number.isInteger(message.columns) && Number.isInteger(message.rows)) {
      host.resize(Math.max(40, Math.min(1000, message.columns)), Math.max(12, Math.min(400, message.rows)) + 1);
      markSized(true);
    }
    else if (message.type === 'ping') port.postMessage({ type: 'pong', id: message.id, at: Date.now() });
  });
  if (typeof port.start === 'function') port.start();
  port.postMessage({ type: 'hello', settings: desktopSettings(config) });
  // Resolves true once the window has told its grid (it does so as soon as its font is loaded), false after
  // `timeoutMs` without one. The game waits for it before its first screen, so the first menu is drawn at the
  // window's size instead of the desktop world's and does not jump to the window's grid a moment later.
  host.whenSized = (timeoutMs) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), Math.max(0, Number(timeoutMs) || 0));
    sized.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  return host;
}

module.exports = { createDesktopHost, desktopSettings, screenSize };
