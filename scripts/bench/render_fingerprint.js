#!/usr/bin/env node
'use strict';

// Render fingerprint (DESKTOP.md 8): the SHA-256 of the terminal frames the renderer draws (`renderFrame`, the text
// of `renderScreen`) for fixed seeds,
// terminal sizes and ticks, with every panel open in turn (the lens with its tints and detail view, the legend
// pages, the Colony Report pages, the Warrior League, the guild and a mission profile, the dwarf sheet, the Event
// Log, a save notice, the first-game tip, the Age transition), by day and by night, with and without the
// presentation clock, cartographic and classic, in both glyph sets, in English and Italian, with colours off and
// below ground when a floor is open. It pins the terminal's bytes while the desktop window's steps change how a
// frame is built: `--save` before a step, `--compare` after.
//
// Usage:
//   node scripts/bench/render_fingerprint.js --save debug/render_fingerprint.json      # before a change
//   node scripts/bench/render_fingerprint.js --compare debug/render_fingerprint.json   # after: exit 1 on any difference
//   [--seeds 17,4242] [--sizes 80x24,120x40,190x60,300x90] [--ticks 400,2400]
//   [--workers auto|n]   sessions drawn at once, each in a fresh worker thread: speed only, never the hashes

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isMainThread, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..', '..');
const { resolvePoolWorkers, runWorkerPool, serveWorkerJobs } = require(path.join(ROOT, 'scripts', 'tools', 'worker_pool'));
const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
const { buildRuntime } = require(path.join(ROOT, 'src', 'runtime'));
const { createGameSession, advanceGameSession } = require(path.join(ROOT, 'src', 'session', 'game_session'));
const { applyGlyphSet } = require(path.join(ROOT, 'src', 'session', 'glyph_set'));
const { renderScreen } = require(path.join(ROOT, 'src', 'render'));
const { createTimeControls, getTimeControlsSnapshot } = require(path.join(ROOT, 'src', 'runtime', 'time_controls'));
const { getTourSettings, createTour, currentTip } = require(path.join(ROOT, 'src', 'runtime', 'onboarding'));
const { moveLegendPage } = require(path.join(ROOT, 'src', 'render', 'panels', 'legend_panel'));
const { createLens, openLens, setLensTheme, toggleLensDetail, getLensSettings } = require(path.join(ROOT, 'src', 'render', 'lens', 'lens'));
const { startItem } = require(path.join(ROOT, 'src', 'render', 'lens', 'lens_detail'));
const { buildAgeSummary } = require(path.join(ROOT, 'src', 'render', 'map', 'transition'));
const { buildCurrentChronicleSnapshot } = require(path.join(ROOT, 'src', 'simulation', 'narrative', 'chronicle'));
const panels = require(path.join(ROOT, 'src', 'runtime', 'panel_state'));

// The presentation clock every clocked frame is drawn at (water motion, weather, the guild gate's torches).
const CLOCK_MS = 1234567;

// Parse --key value options.
function parseArgs(argv) {
  const options = { seeds: '17,4242', sizes: '80x24,120x40,190x60,300x90', ticks: '400,2400', save: null, compare: null,
    workers: 'auto' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    if (!(key in options)) throw new Error(`Unknown option ${argv[i]}`);
    options[key] = argv[i + 1];
  }
  options.seeds = options.seeds.split(',').map(Number);
  options.sizes = options.sizes.split(',').map((size) => size.split('x').map(Number));
  options.ticks = options.ticks.split(',').map(Number).sort((a, b) => a - b);
  options.workers = resolvePoolWorkers(options.workers);
  return options;
}

// SHA-256 of a frame, short.
function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
}

// A copy of the session's config with one presentation change.
function variant(config, change) {
  const copy = structuredClone(config);
  change(copy);
  return copy;
}

// One frame as the game loop draws it (a screen of cells, DESKTOP.md step 4): a fresh speed control read at a
// fixed time, with or without the clock.
function draw(state, config, runtime, { clock = true, lens = null, tip = null } = {}) {
  const controls = createTimeControls(config, Number(config.display.tickMs || 200));
  return renderScreen(state, config, runtime, {
    lens,
    timeControls: getTimeControlsSnapshot(controls, CLOCK_MS),
    menuAvailable: true,
    tip,
    animationMs: clock ? CLOCK_MS : undefined,
  });
}

// Every case of one session at its current tick: name and hash, in a fixed order. The game state is left as it
// was found (the panels' UI state, the tick, the depth and the terrain's glyph table are put back). The hash is the
// terminal's text (`toAnsi()`); `onFrame(name, text, screen)`, when given, also receives each frame and its screen
// (the desktop contracts read them as cells).
function renderCases(session, { onFrame = null } = {}) {
  const { state, runtime } = session;
  const config = session.config;
  const cases = [];
  const uiBefore = structuredClone(state.ui || {});
  const restoreUi = () => { state.ui = structuredClone(uiBefore); };
  const add = (name, screen) => {
    const text = screen.toAnsi();
    cases.push({ name, hash: sha(text), bytes: Buffer.byteLength(text) });
    if (onFrame) onFrame(name, text, screen);
    restoreUi();
  };

  const looks = {
    base: config,
    it: variant(config, (c) => { c.display.language = 'it'; }),
    classic_look: variant(config, (c) => { c.display.cartography.enabled = false; }),
    no_colour: variant(config, (c) => { c.display.colors.enabled = false; }),
  };
  add('plain', draw(state, config, runtime, { clock: false }));
  for (const [name, look] of Object.entries(looks)) add(`clock ${name}`, draw(state, look, runtime));

  // The classic glyph set: the terrain's glyph table follows the config while it is drawn.
  const glyphs = variant(config, (c) => { c.display.glyph_set = 'classic'; applyGlyphSet(c); });
  const savedSymbols = state.terrain.symbols;
  state.terrain.symbols = { ...(savedSymbols || {}), ...structuredClone(glyphs.display.terrain.symbols || {}) };
  add('glyphs classic', draw(state, glyphs, runtime));
  state.terrain.symbols = savedSymbols;

  // Night: the middle of this day's night, then the tick put back.
  const dayNight = config.display.day_night || {};
  const cycle = Number(dayNight.day_ticks || 150) + Number(dayNight.night_ticks || 50);
  const tick = state.tick;
  state.tick = tick - (tick % cycle) + Number(dayNight.day_ticks || 150) + Math.floor(Number(dayNight.night_ticks || 50) / 2);
  add('night', draw(state, config, runtime));
  add('night it', draw(state, looks.it, runtime));
  add('night classic_look', draw(state, looks.classic_look, runtime));
  state.tick = tick;

  // The panels, one at a time, in both languages.
  for (const [lang, look] of [['en', config], ['it', looks.it]]) {
    const open = (name, setup, options = {}) => { setup(); add(`${name} ${lang}`, draw(state, look, runtime, options)); };
    open('legend', () => panels.toggleLegend(state));
    open('legend p2', () => { panels.toggleLegend(state); moveLegendPage(state, look, runtime, 1); });
    for (let page = 0; page < 5; page += 1) {
      open(`report p${page}`, () => {
        panels.toggleTelemetryPanel(state);
        for (let k = 0; k < page; k += 1) panels.moveTelemetryPanelPage(state, 1);
      });
    }
    open('report scrolled', () => {
      panels.toggleTelemetryPanel(state);
      panels.moveTelemetryPanelPage(state, 1);
      for (let k = 0; k < 3; k += 1) panels.moveTelemetryPanelScroll(state, look, runtime, 1);
    });
    open('league', () => panels.toggleWarriorPanel(state));
    open('guild', () => panels.toggleGuildPanel(state));
    open('guild detail', () => { panels.toggleGuildPanel(state); panels.openGuildDetail(state, look); });
    open('sheet', () => panels.toggleInspect(state));
    open('sheet next', () => { panels.toggleInspect(state); panels.moveInspect(state, 1); });
    open('events', () => panels.toggleEventLogPanel(state));
    open('events drama', () => { panels.toggleEventLogPanel(state); panels.cycleEventLogFilter(state, 1); });
    open('notice', () => {
      panels.ensureSaveMapState(state);
      Object.assign(state.ui.saveMap, { title: 'Archive', open: true, message: 'Colony saved to saves/colony.json', closeAtMs: 0 });
    });
    open('tip', () => {}, { tip: currentTip(createTour(getTourSettings(look))) });
    open('transition fade', () => {
      state.ui.transition = { active: true, phase: 'fadeOut', phaseTick: 40, progress: 0.5, showPanel: false,
        fadeOutTicks: 80, holdTicks: 40, fadeInTicks: 80, message: '', chronicleSummary: null };
    });
    open('transition panel', () => {
      state.ui.transition = { active: true, phase: 'hold', phaseTick: 10, progress: 1, showPanel: true,
        fadeOutTicks: 80, holdTicks: 40, fadeInTicks: 80, message: 'The ancient cycle turns once more.',
        chronicleSummary: buildCurrentChronicleSnapshot(state).summary, ageSummary: buildAgeSummary(state, look) };
    });

    // The lens: plain, each tint, the detail view.
    const lens = createLens();
    openLens(lens, state, runtime);
    add(`lens ${lang}`, draw(state, look, runtime, { lens }));
    for (const theme of getLensSettings(look).themes) {
      const tinted = { ...lens };
      setLensTheme(tinted, look, theme.key);
      add(`lens tint ${theme.key} ${lang}`, draw(state, look, runtime, { lens: tinted }));
    }
    const detail = { ...lens };
    toggleLensDetail(detail, startItem(detail));
    add(`lens detail ${lang}`, draw(state, look, runtime, { lens: detail }));
  }

  // Below ground, when a floor is open.
  const underrealm = state.underrealm;
  if (underrealm && underrealm.enabled !== false && Number(underrealm.maxUnlockedDepth || 0) >= 1) {
    const depth = underrealm.activeDepth;
    underrealm.activeDepth = 1;
    add('depth 1', draw(state, config, runtime));
    underrealm.activeDepth = depth;
  }
  return cases;
}

// One session (seed and terminal size) drawn at each tick.
function fingerprintSession(seed, columns, rows, ticks) {
  const config = loadConfig();
  const runtime = buildRuntime(config.display, { columns, rows });
  const session = createGameSession(config, runtime, { scenarioId: 'free', seed });
  const marks = [];
  for (const tick of ticks) {
    while (session.state.tick < tick) advanceGameSession(session);
    const cases = renderCases(session);
    marks.push({ tick, cases });
  }
  return { seed, size: `${columns}x${rows}`, marks };
}

// Every session, in a fixed order.
async function fingerprintAll(options) {
  const jobs = [];
  for (const seed of options.seeds) {
    for (const [columns, rows] of options.sizes) jobs.push({ seed, columns, rows, ticks: options.ticks });
  }
  if (options.workers <= 1) return jobs.map((job) => fingerprintSession(job.seed, job.columns, job.rows, job.ticks));
  return runWorkerPool(__filename, jobs, { workers: options.workers, fresh: true });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const sessions = await fingerprintAll(options);
  const all = crypto.createHash('sha256');
  let frames = 0;
  for (const session of sessions) {
    for (const mark of session.marks) {
      const digest = crypto.createHash('sha256');
      for (const entry of mark.cases) { digest.update(`${entry.name}:${entry.hash}\n`); all.update(`${entry.name}:${entry.hash}\n`); }
      frames += mark.cases.length;
      const bytes = mark.cases.find((entry) => entry.name === 'clock base').bytes;
      console.log(`seed ${session.seed} ${session.size} t${mark.tick}: ${mark.cases.length} frames ${digest.digest('hex').slice(0, 16)} (${(bytes / 1024).toFixed(0)} KB)`);
    }
  }
  const total = all.digest('hex').slice(0, 24);
  console.log(`[render] ${frames} frames ${total} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const report = { seeds: options.seeds, sizes: options.sizes.map(([c, r]) => `${c}x${r}`), ticks: options.ticks, total, sessions };
  if (options.save) {
    fs.writeFileSync(path.resolve(options.save), `${JSON.stringify(report)}\n`);
    console.log(`[render] saved ${options.save}`);
  }
  if (options.compare) {
    const reference = JSON.parse(fs.readFileSync(path.resolve(options.compare), 'utf8'));
    if (JSON.stringify([reference.seeds, reference.sizes, reference.ticks]) !== JSON.stringify([report.seeds, report.sizes, report.ticks])) {
      console.error('[render] reference uses other seeds, sizes or ticks');
      process.exit(2);
    }
    const differences = [];
    report.sessions.forEach((session, s) => session.marks.forEach((mark, m) => {
      const ref = reference.sessions[s].marks[m];
      const names = new Set([...mark.cases.map((entry) => entry.name), ...ref.cases.map((entry) => entry.name)]);
      for (const name of names) {
        const a = mark.cases.find((entry) => entry.name === name);
        const b = ref.cases.find((entry) => entry.name === name);
        if (!a || !b || a.hash !== b.hash) differences.push(`seed ${session.seed} ${session.size} t${mark.tick} ${name}`);
      }
    }));
    if (differences.length > 0) {
      console.error(`[render] DIFFERENT in ${differences.length} frame(s): ${differences.slice(0, 12).join('; ')}${differences.length > 12 ? '; ...' : ''}`);
      process.exit(1);
    }
    console.log('[render] IDENTICAL to reference');
  }
}

if (isMainThread) {
  main().catch((error) => { console.error(error); process.exit(1); });
} else if (workerData && workerData.poolWorker) {
  serveWorkerJobs((job) => fingerprintSession(job.seed, job.columns, job.rows, job.ticks));
}

module.exports = { renderCases, fingerprintSession };
