'use strict';

// NodeDwarves in a desktop window (DESKTOP.md): the main process opens the window, starts the game in a utility
// process (`game.js`) and joins the two with a message channel. It never sees a frame or a key: only the window's
// own commands (fullscreen, zoom, quit) pass through it.
//
// `npm run desktop -- [game options]` passes the game's own options (`--new`, `--seed`, `--load`, `--config`, ...).
// `--smoke <dir>` (DESKTOP.md 8) plays a scripted session offscreen and writes screenshots and timings there.

const path = require('path');
const { app, BrowserWindow, Menu, MessageChannelMain, utilityProcess, ipcMain } = require('electron');
const iconPath = path.join(__dirname, '..', 'assets', 'nodedwarves-icon.png');

const argv = process.argv.slice(app.isPackaged ? 1 : 2).filter((arg) => arg !== '.');
const smokeIndex = argv.indexOf('--smoke');
const smokeDir = smokeIndex >= 0 ? path.resolve(argv[smokeIndex + 1] || 'debug/desktop_smoke') : null;
let gameArgv = smokeIndex >= 0 ? argv.filter((_, index) => index !== smokeIndex && index !== smokeIndex + 1) : argv;

// The smoke test plays with a config of its own whose saves go to its folder, never the player's.
if (smokeDir && !gameArgv.includes('--config')) {
  const fs = require('fs');
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  config.persistence.directory = path.join(smokeDir, 'saves');
  fs.mkdirSync(smokeDir, { recursive: true });
  const configPath = path.join(smokeDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  gameArgv = ['--config', configPath, ...gameArgv];
}

let mainWindow = null;
let game = null;
let gameExited = false;
let quitting = false;

// The game process: started once per window, joined to the renderer by a fresh channel.
function startGame(window) {
  const { port1, port2 } = new MessageChannelMain();
  // The game runs from the project's folder, as in a terminal, so the paths config.json names (the policy, the
  // saves, the fonts) are found wherever the window was started from.
  game = utilityProcess.fork(path.join(__dirname, 'game.js'), [], { serviceName: 'NodeDwarves game', stdio: 'inherit',
    cwd: path.resolve(__dirname, '..') });
  game.postMessage({ type: 'start', argv: gameArgv }, [port1]);
  game.on('exit', () => {
    gameExited = true;
    if (!smokeDir) app.quit();
  });
  window.webContents.once('did-finish-load', () => {
    window.webContents.postMessage('game-port', { smoke: Boolean(smokeDir) }, [port2]);
  });
}

// The window's menu: the game's keys stay the game's; the menu holds what belongs to the window.
function buildMenu() {
  const send = (command) => () => mainWindow && mainWindow.webContents.send('window-command', command);
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { label: 'Larger', accelerator: 'CmdOrCtrl+Plus', registerAccelerator: false, click: send('zoom_in') },
        { label: 'Smaller', accelerator: 'CmdOrCtrl+-', registerAccelerator: false, click: send('zoom_out') },
        { label: 'Fit to window', accelerator: 'CmdOrCtrl+0', registerAccelerator: false, click: send('zoom_fit') },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 640,
    minHeight: 400,
    backgroundColor: '#24273a',
    title: 'NodeDwarves',
    icon: iconPath,
    show: !smokeDir,
    paintWhenInitiallyHidden: true,
    // The smoke test measures the camera on a 4K picture, larger than most screens.
    enableLargerThanScreen: Boolean(smokeDir),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: false,
    },
  });
  startGame(mainWindow);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Closing the window stops the game as Ctrl+C does: it saves, then exits, then the app quits.
  mainWindow.on('close', (event) => {
    if (gameExited || quitting) return;
    event.preventDefault();
    quitting = true;
    game.postMessage({ type: 'stop' });
    setTimeout(() => { if (!gameExited) game.kill(); }, 5000);
  });
  if (smokeDir) require('./smoke').runSmoke(mainWindow, smokeDir, () => game).then((code) => app.exit(code));
}

ipcMain.on('window', (event, action) => {
  if (!mainWindow) return;
  if (action === 'fullscreen') mainWindow.setFullScreen(!mainWindow.isFullScreen());
});

app.whenReady().then(() => {
  if (app.dock) app.dock.setIcon(iconPath);
  buildMenu();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
