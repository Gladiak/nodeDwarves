'use strict';

// How the game starts the map export (the save-map notice and the map studio). In a terminal: the export script on
// this same Node, drawing its pictures with puppeteer's Chromium. In the desktop window, whose main process names
// the command that starts the app itself in export mode (`NODEDWARVES_EXPORT`, JSON: the binary and the arguments
// before the script's): an Electron process that runs the same script with Electron's own Chromium in puppeteer's
// place, so the packaged app needs no browser of its own (DESKTOP.md step 10, decision 10.5).

// The command, its arguments and its environment for `spawn`.
function exportProcess(scriptPath, args) {
  let desktop = null;
  try { desktop = process.env.NODEDWARVES_EXPORT ? JSON.parse(process.env.NODEDWARVES_EXPORT) : null; } catch (_) { desktop = null; }
  if (desktop && typeof desktop.command === 'string' && Array.isArray(desktop.args)) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    return { command: desktop.command, args: [...desktop.args.map(String), scriptPath, ...args], env };
  }
  return { command: process.execPath, args: [scriptPath, ...args], env: process.env };
}

module.exports = { exportProcess };
