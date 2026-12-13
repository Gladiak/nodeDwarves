'use strict';

// The game's process in the desktop window (DESKTOP.md 3): an Electron utility process running the same game as
// `app.js` on the desktop host. The main process hands it one end of a message channel; the renderer holds the
// other, so frames and keys never pass through the main process.

// Child processes the game starts (the map export, the map studio) run Electron's binary as plain Node.
process.env.ELECTRON_RUN_AS_NODE = '1';

const path = require('path');
const { createDesktopHost } = require('./host');
const { createGameApp } = require('../src/runtime/game_app');

const ROOT = path.resolve(__dirname, '..');
// The longest the game waits for the window's grid before drawing at the desktop world's size anyway.
const GRID_WAIT_MS = 3000;

process.parentPort.once('message', (event) => {
  const message = event.data || {};
  const [port] = event.ports;
  const argv = Array.isArray(message.argv) ? message.argv.map(String) : [];
  const configIndex = argv.indexOf('--config');
  const host = createDesktopHost({ port, configPath: configIndex >= 0 ? argv[configIndex + 1] : null });
  // A packaged app writes to the user's data folder; from the project the game writes to the project, as in a terminal.
  const folder = (value) => (typeof value === 'string' && value ? value : null);
  const app = createGameApp(host, { argv, rootDir: ROOT, dataDir: folder(message.dataDir), picturesDir: folder(message.picturesDir) });
  let stopped = false;
  // The window closing asks the game to stop as Ctrl+C would (a save on the way out).
  process.parentPort.on('message', (next) => {
    if (!next.data || next.data.type !== 'stop') return;
    stopped = true;
    app.stop();
  });
  // The first screen waits for the window's grid, so the menu opens at the window's size without a jump.
  host.whenSized(GRID_WAIT_MS).then(() => {
    if (!stopped) app.run();
  });
});
