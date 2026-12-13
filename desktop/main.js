'use strict';

// NodeDwarves in a desktop window (DESKTOP.md): the main process opens the window, starts the game in a utility
// process (`game.js`) and joins the two with a message channel. It never sees a frame or a key: only the window's
// own commands (fullscreen, zoom, quit) pass through it.
//
// `npm run desktop -- [game options]` passes the game's own options (`--new`, `--seed`, `--load`, `--config`, ...).
// `--smoke <dir>` (DESKTOP.md 8) plays a scripted session offscreen and writes screenshots and timings there.
// `--nodedwarves-export <script> [args]` runs the map export with Electron's Chromium instead (`export_runner.js`).
// Packaged (DESKTOP.md step 10), the game reads its files from the app and writes saves, preferences and
// Chronicles to the user's application data folder and its map pictures to the user's Pictures, in a NodeDwarves
// folder; from the project's folder it writes there, as in a terminal.

const path = require('path');
const { app, BrowserWindow, Menu, MessageChannelMain, utilityProcess, ipcMain } = require('electron');
const iconPath = path.join(__dirname, '..', 'assets', 'nodedwarves-icon.png');

// Chromium's own switches (an AppImage's --no-sandbox, --disable-gpu, ...) are Electron's, never the game's options.
const CHROMIUM_SWITCH = /^--(no-sandbox|disable-gpu|disable-gpu-sandbox|disable-dev-shm-usage|in-process-gpu|no-zygote|enable-unsafe-swiftshader|ignore-gpu-blocklist|(enable|disable)-features=.*|ozone-platform(-hint)?=.*|use-gl=.*|use-angle=.*)$/;
// From the project (`electron desktop`), the app's own folder is Electron's argument too, wherever it stands.
const isAppPath = (arg) => !app.isPackaged && !arg.startsWith('-') && path.resolve(arg) === __dirname;
const argv = process.argv.slice(1).filter((arg) => arg !== '.' && !isAppPath(arg) && !CHROMIUM_SWITCH.test(arg));
// Without a GPU (a virtual machine, a remote desktop) Chromium draws in software and no longer allows WebGL2 there
// unless asked: the window's page is the app's own, so it may.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// Where the GPU cannot draw WebGL2 (the page loses its context), the app starts again drawing in software
// (SwiftShader) and remembers it in its data folder: `--nodedwarves-software-gl` or the marker file.
const SOFTWARE_FLAG = '--nodedwarves-software-gl';
const smokeIndex = argv.indexOf('--smoke');
const smokeDir = smokeIndex >= 0 ? path.resolve(argv[smokeIndex + 1] || 'debug/desktop_smoke') : null;
// The smoke test keeps its marker in its own folder, never the player's.
const softwareMarker = path.join(smokeDir || app.getPath('userData'), 'software-gl');
const softwareGl = argv.includes(SOFTWARE_FLAG) || require('fs').existsSync(softwareMarker);
if (softwareGl) app.commandLine.appendSwitch('use-angle', 'swiftshader');
let gameArgv = (smokeIndex >= 0 ? argv.filter((_, index) => index !== smokeIndex && index !== smokeIndex + 1) : argv)
  .filter((arg) => arg !== SOFTWARE_FLAG);
const EXPORT_FLAG = '--nodedwarves-export';
const exportIndex = argv.indexOf(EXPORT_FLAG);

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
  // The map export starts this same app in export mode: the binary, and in development the app's folder first.
  const exportCommand = { command: process.execPath, args: app.isPackaged ? [EXPORT_FLAG] : [__dirname, EXPORT_FLAG] };
  game = utilityProcess.fork(path.join(__dirname, 'game.js'), [], { serviceName: 'NodeDwarves game', stdio: 'inherit',
    cwd: path.resolve(__dirname, '..'), env: { ...process.env, NODEDWARVES_EXPORT: JSON.stringify(exportCommand) } });
  const dataDir = app.isPackaged ? app.getPath('userData') : null;
  const picturesDir = app.isPackaged ? path.join(app.getPath('pictures'), 'NodeDwarves') : null;
  game.postMessage({ type: 'start', argv: gameArgv, dataDir, picturesDir }, [port1]);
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

// WebGL2 failed on the GPU: remembered, and the app started again drawing in software once the game has stopped.
function startInSoftware() {
  const fs = require('fs');
  fs.mkdirSync(path.dirname(softwareMarker), { recursive: true });
  fs.writeFileSync(softwareMarker, 'WebGL2 lost its context on the GPU: drawn in software (SwiftShader).\n');
  process.stderr.write('NodeDwarves: WebGL2 failed on the GPU, starting again in software\n');
  // An AppImage starts again from its file (its mounted folder goes with this process).
  const execPath = process.env.APPIMAGE || process.execPath;
  if (!smokeDir) app.relaunch({ execPath, args: process.argv.slice(1).concat(SOFTWARE_FLAG) });
  mainWindow.close();
}

// The window, its menu and its game.
function startWindowApp() {
  ipcMain.on('window', (event, action) => {
    if (!mainWindow) return;
    if (action === 'fullscreen') mainWindow.setFullScreen(!mainWindow.isFullScreen());
    if (action === 'software-gl' && !softwareGl && !quitting) startInSoftware();
  });

  app.whenReady().then(() => {
    if (app.dock) app.dock.setIcon(iconPath);
    buildMenu();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}

if (exportIndex >= 0) require('./export_runner').run(argv.slice(exportIndex + 1));
else startWindowApp();
