'use strict';

// The window's smoke test (DESKTOP.md 8, `npm --prefix desktop run smoke`): the app offscreen founds a colony from
// the start menu, plays at speed, opens every panel and the lens, saves a screenshot of each screen and measures the
// window: the draw time of a frame, the time a frame takes from the game's process to the page, a key to the next
// drawn frame, the glyphs drawn and memory. Before the colony it founds a Seven Kingdoms world and shows a hold's
// local view and the World map's overview zoomed (DESKTOP.md step 8). Its saves go to a folder of its own
// (`<dir>/saves`).

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STARTUP_TIMEOUT_MS = process.platform === 'darwin' && process.arch === 'x64' ? 180000 : 30000;
const WORLD_TIMEOUT_MS = Math.max(60000, STARTUP_TIMEOUT_MS);

// Median and 95th percentile of a list.
function summary(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, median: Number(at(0.5).toFixed(2)), p95: Number(at(0.95).toFixed(2)), max: Number(sorted[sorted.length - 1].toFixed(2)) };
}

async function runSmoke(window, dir, getGame) {
  fs.mkdirSync(dir, { recursive: true });
  const page = (code) => window.webContents.executeJavaScript(code);
  const shots = [];
  const shot = async (name) => {
    await wait(400);
    // The WebGL canvas itself (kept drawn, preserveDrawingBuffer), which fills the window: the window's own capture
    // comes back blank without a GPU (a Linux container); that capture only when there is no canvas.
    const url = await page(`document.querySelector('canvas') ? document.querySelector('canvas').toDataURL('image/png') : ''`);
    const png = url ? Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') : (await window.webContents.capturePage()).toPNG();
    fs.writeFileSync(path.join(dir, `${name}.png`), png);
    shots.push(name);
  };
  const key = async (text, pause = 700) => {
    await page(`window.nodeDwarves.sendKey(${JSON.stringify(text)})`);
    await wait(pause);
  };
  try {
    const started = Date.now();
    let startup;
    do {
      startup = await page(`({ ready: Boolean(window.nodeDwarves?.ready()),
        frames: window.nodeDwarves?.stats.frames ?? 0, document: document.readyState })`);
      if (startup.ready) break;
      if (Date.now() - started > STARTUP_TIMEOUT_MS) {
        throw new Error(`the window drew no frame in ${STARTUP_TIMEOUT_MS / 1000} s (${JSON.stringify(startup)})`);
      }
      await wait(200);
    } while (!startup.ready);
    const firstFrameMs = Date.now() - started;
    await shot('01_menu');
    // The Seven Kingdoms natively (DESKTOP.md step 8): a world founded from the menu with its sites placed, a hold's
    // local view and the World map's overview as two layers, the overview zoomed by the camera; then back home.
    const world = {};
    // Choose a known atlas and send the founding keys in order, even while the game is busy generating the atlas.
    const chooseWorldSeed = '\x1b[B\r101\r\x1b[A';
    await key(`k${chooseWorldSeed}\ra\r`, 0);
    const founding = Date.now();
    while (!(await page('window.nodeDwarves.layered()'))) {
      if (Date.now() - founding > WORLD_TIMEOUT_MS) {
        await shot('w0_world_failed');
        throw new Error(`the World map drew no layered frame in ${WORLD_TIMEOUT_MS / 1000} s`);
      }
      await wait(250);
    }
    await wait(1500);
    world.localLayered = true;
    await shot('w1_world_local');
    await key('\x1b', 1500);
    world.overviewLayered = await page('window.nodeDwarves.layered()');
    await shot('w2_world_overview');
    const worldMiddle = await page('[window.innerWidth * devicePixelRatio / 2, window.innerHeight * devicePixelRatio / 2]');
    await page(`window.nodeDwarves.zoom(3, ${worldMiddle[0]}, ${worldMiddle[1]})`);
    await page('window.nodeDwarves.settle()');
    await wait(800);
    world.zoomed = (await page('window.nodeDwarves.camera()')).zoom;
    await shot('w3_world_zoom');
    await key('\x1b', 300);
    await key('\x1b', 3000);
    await key('\x1b', 1500);
    await key('n', 1500);
    await shot('02_new_colony');
    await key('\r', 4000);
    await shot('03_colony');
    for (let i = 0; i < 4; i += 1) await key(']', 200);
    await wait(8000);
    await shot('04_colony_fast');
    const panels = [['h', '05_report'], ['l', '06_legend'], ['e', '07_events'], ['w', '08_league'], ['g', '09_guild'],
      ['i', '10_dwarf']];
    for (const [panelKey, name] of panels) {
      await key(panelKey, 900);
      await shot(name);
      await key('\x1b', 500);
    }
    await key('x', 900);
    await key('3', 600);
    await shot('11_lens');
    await key('\x1b', 500);
    // Two layers (DESKTOP.md step 5): the map zoomed about the window's middle while the Colony Report keeps its size.
    const layered = await page('window.nodeDwarves.layered()');
    const fitNow = await page('window.nodeDwarves.fit()');
    await key('h', 900);
    const middle = await page('[window.innerWidth * devicePixelRatio / 2, window.innerHeight * devicePixelRatio / 2]');
    await page(`window.nodeDwarves.zoom(3, ${middle[0]}, ${middle[1]})`);
    await shot('12_zoom_report');
    await key('\x1b', 500);
    await shot('13_zoom_map');
    const camera = await page('window.nodeDwarves.camera()');
    await page(`window.nodeDwarves.zoom(${1 / 3}, ${middle[0]}, ${middle[1]})`);
    // The camera (DESKTOP.md step 6) on a 4K picture (1920x1080 points on a 2x screen): zoom and pan steps drawn one
    // after another, each finished on the GPU, and the map's glyphs redrawn crisp once the zoom rests.
    const bounds = window.getContentBounds();
    window.setContentSize(1920, 1080);
    await wait(1500);
    const pixels = await page('[window.innerWidth * devicePixelRatio, window.innerHeight * devicePixelRatio]');
    const cameraTimes = await page('window.nodeDwarves.cameraBench(240)');
    await page(`window.nodeDwarves.zoom(2.5, ${pixels[0] / 2}, ${pixels[1] / 2})`);
    await page('window.nodeDwarves.settle()');
    await wait(600);
    await shot('14_camera_4k');
    const atlases = await page('window.nodeDwarves.atlases()');
    const cameraZoom = (await page('window.nodeDwarves.camera()')).zoom;
    window.setContentSize(bounds.width, bounds.height);
    await page('window.nodeDwarves.zoom(0.000001, 0, 0)');
    await wait(1000);
    // The mouse (DESKTOP.md step 7): the key bar's "h" pressed opens the Colony Report and pressed again closes it; a
    // press on the map opens the lens there, a second press on the same cell its detail view; `x` closes it.
    const pressKey = async (input) => {
      const hits = await page('window.nodeDwarves.hits()');
      const hit = hits.find((entry) => entry.input === input);
      if (!hit) return false;
      const [px, py] = await page(`window.nodeDwarves.uiCellOrigin(${hit.x}, ${hit.y})`);
      await page(`window.nodeDwarves.press(${px}, ${py})`);
      await wait(700);
      return true;
    };
    const mouse = { reportOpened: await pressKey('h') };
    await shot('15_mouse_report');
    mouse.reportClosed = await pressKey('h');
    const [mx, my] = await page('window.nodeDwarves.uiCellOrigin(60, 30)');
    await page(`window.nodeDwarves.press(${mx}, ${my})`);
    await wait(700);
    await page(`window.nodeDwarves.press(${mx}, ${my})`);
    await wait(700);
    await shot('16_mouse_lens');
    mouse.lensClosed = await pressKey('x');
    await wait(500);
    // Key latency: plain keys the game answers with a new frame (the speed stepping down and up).
    for (let i = 0; i < 10; i += 1) {
      await key('[', 250);
      await key(']', 250);
    }
    const stats = await page('JSON.parse(JSON.stringify(window.nodeDwarves.stats))');
    const fit = await page('window.nodeDwarves.fit()');
    const metrics = app.getAppMetrics().map((entry) => ({ type: entry.type, name: entry.name || entry.serviceName || '',
      workingSetMB: Math.round((entry.memory.workingSetSize / 1024) * 10) / 10 }));
    const report = {
      at: new Date().toISOString(),
      electron: process.versions.electron,
      node: process.versions.node,
      window: window.getContentBounds(),
      fit,
      firstFrameMs,
      framesReceived: stats.frames,
      framesDrawn: stats.drawn,
      glyphs: stats.glyphs,
      atlasResets: stats.atlasResets,
      drawMs: summary(stats.drawMs),
      transferMs: summary(stats.transferMs),
      keyToFrameMs: summary(stats.keyLatencyMs),
      layers: { layered, cellAtFit: fitNow && [fitNow.cellW, fitNow.cellH], zoomed: camera },
      mouse,
      world,
      camera: { pixels, steps: cameraTimes ? cameraTimes.length : 0, drawMs: summary(cameraTimes || []), zoomAtShot: cameraZoom,
        atlases },
      memory: metrics,
      shots,
    };
    fs.writeFileSync(path.join(dir, 'smoke.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    // Quit as a player would: Ctrl+C saves the colony and ends the game's process.
    await key('\x03', 200);
    const game = getGame();
    const deadline = Date.now() + 10000;
    while (game.pid !== undefined && Date.now() < deadline) await wait(100);
    return 0;
  } catch (error) {
    console.error(`desktop smoke failed: ${error.stack || error}`);
    return 1;
  }
}

module.exports = { runSmoke, summary };
