'use strict';

// The map export inside the desktop app (DESKTOP.md step 10): the app's own binary started with
// `--nodedwarves-export <script> [args]` runs `scripts/tools/export_map.js` as an Electron main process with no window
// of its own, puppeteer resolved to Electron's Chromium (`offscreen_browser.js`), then quits. The game starts it
// through `src/runtime/export_process.js`; its output lines are the export's, read by the save notice and the studio.

const Module = require('module');
const path = require('path');
const { app } = require('electron');

const SHIM = path.join(__dirname, 'offscreen_browser.js');

// Runs the export script with its arguments and quits with its outcome.
function run(args) {
  const [scriptPath, ...scriptArgs] = args;
  if (app.dock) app.dock.hide();
  // Drawn in software, as puppeteer's export does (--disable-gpu): the same pictures on any machine, and hidden pages
  // that paint where there is no GPU at all.
  app.disableHardwareAcceleration();
  // The export opens and closes hidden pages; the last one closing must not end the process.
  app.on('window-all-closed', () => {});
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function resolveFilename(request, ...rest) {
    return request === 'puppeteer' ? SHIM : resolve.call(this, request, ...rest);
  };
  // An AppImage chooses its mount directory at launch. Relative script paths work from inside that mount.
  const scriptRoot = app.isPackaged ? app.getAppPath() : process.cwd();
  process.argv = [process.argv[0], path.resolve(scriptRoot, String(scriptPath || '')), ...scriptArgs];
  let finished;
  try {
    ({ finished } = require(process.argv[1]));
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    app.exit(1);
    return;
  }
  Promise.resolve(finished).then(() => app.quit(), (error) => {
    console.error(error && error.stack ? error.stack : error);
    app.exit(1);
  });
}

module.exports = { run };
