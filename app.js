'use strict';

// NodeDwarves in a terminal: the game (`src/runtime/game_app.js`) on the terminal host, the process's own streams.
// The desktop window runs the same game on its own host (`desktop/host.js`, DESKTOP.md).

const { createTerminalHost } = require('./src/runtime/terminal_host');
const { createGameApp } = require('./src/runtime/game_app');

const host = createTerminalHost();
const app = createGameApp(host, { argv: process.argv.slice(2), rootDir: __dirname });

process.on('SIGINT', () => app.stop());
process.on('SIGTERM', () => app.stop());
// Whatever ends the process, the player's console comes back as it was before launch.
process.on('exit', () => host.leaveScreen());

app.run();
