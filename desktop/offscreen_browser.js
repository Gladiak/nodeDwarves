'use strict';

// The part of puppeteer's API the map export uses (`scripts/tools/export_map.js`), on Electron's own Chromium: a
// hidden window per page, driven through the DevTools protocol as puppeteer drives its browser (device metrics for
// the viewport, screenshots with a clip beyond the viewport). Used only by the export inside the desktop app
// (`main.js --nodedwarves-export`), so the packaged app needs no browser of its own (DESKTOP.md step 10, decision 10.5).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');

let pageCount = 0;

// A page: one hidden window, its debugger attached.
async function openPage(browser) {
  const window = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true, offscreen: true },
  });
  const contents = window.webContents;
  // The debugger answers once the page has a document: a blank one first.
  await window.loadURL('about:blank');
  contents.debugger.attach('1.3');
  const trace = process.env.NODEDWARVES_EXPORT_TRACE ? (step) => process.stderr.write(`[offscreen] ${step}\n`) : () => {};
  const send = async (method, params = {}) => {
    trace(method);
    const result = await contents.debugger.sendCommand(method, params);
    trace(`${method} done`);
    return result;
  };
  let htmlFile = null;
  const clipShot = async (clip) => {
    const result = await send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
    });
    return Buffer.from(result.data, 'base64');
  };
  const page = {
    browser: () => browser,
    async setViewport({ width, height, deviceScaleFactor = 1 }) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)), deviceScaleFactor, mobile: false,
      });
    },
    // The page's HTML from a file (a map's page with its embedded font is too large for a data URL).
    async setContent(html) {
      pageCount += 1;
      htmlFile = path.join(os.tmpdir(), `nodedwarves_export_${process.pid}_${pageCount}.html`);
      fs.writeFileSync(htmlFile, html);
      await window.loadFile(htmlFile);
    },
    // Runs `fn` in the page with JSON arguments, as puppeteer does, and gives back its (awaited) value.
    async evaluate(fn, ...args) {
      trace(`evaluate ${fn.toString().slice(0, 60)}`);
      const value = await contents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true);
      trace('evaluate done');
      return value;
    },
    async $(selector) {
      const found = await page.evaluate((query) => Boolean(document.querySelector(query)), selector);
      if (!found) return null;
      return {
        async screenshot() {
          const box = await page.evaluate((query) => {
            const rect = document.querySelector(query).getBoundingClientRect();
            return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height };
          }, selector);
          return clipShot(box);
        },
      };
    },
    async screenshot({ clip } = {}) {
      if (clip) return clipShot(clip);
      const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }));
      return clipShot({ x: 0, y: 0, ...size });
    },
    async close() {
      if (htmlFile) fs.rm(htmlFile, { force: true }, () => {});
      htmlFile = null;
      if (!window.isDestroyed()) window.destroy();
      browser.pages.delete(page);
    },
  };
  browser.pages.add(page);
  return page;
}

// puppeteer.launch(): a browser whose pages are hidden windows; its options are puppeteer's and ignored here.
async function launch() {
  await app.whenReady();
  const browser = {
    pages: new Set(),
    newPage: () => openPage(browser),
    async close() {
      for (const page of [...browser.pages]) await page.close();
    },
  };
  return browser;
}

module.exports = { launch };
