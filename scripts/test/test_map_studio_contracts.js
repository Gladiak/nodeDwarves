#!/usr/bin/env node
'use strict';

// Map studio contracts (`startup.map_studio`): the start menu's four steps (format, world, moment, create) that draw
// a world's map into pictures. Every format resolves to a size inside the studio's bounds and to map cells of the
// picture's shape; the export's arguments carry exactly the choices made; the preview is the export's own world
// (the same terrain and archetype for any kind of world and for a chosen one); the keys walk the steps (←→ change a
// choice, Enter goes on, Esc goes back and home from the first step, a seed or a free size typed and checked), the
// export runs as a child process whose progress and files reach the card, and Esc stops it; every step draws in
// English and Italian at three sizes without a raw key, the preview keeps the map's shape, and nothing draws a
// random number; on a large screen the preview grows while the panel keeps its size (E269); one small real export
// writes its PNG and SVG pictures.

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { loadConfig } = require('../../src/config');
const { t } = require('../../src/i18n');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { showStartMenu } = require('../../src/runtime/start_menu');
const { renderStartMenu, grownMapSize, cardMapColumns } = require('../../src/render/start_menu');
const { computeScenarioPreview, describeStudioPreview } = require('../../src/runtime/scenario_preview');
const { buildExportConfig, cellsForResolution, worldArchetypes } = require('../../src/render/map/map_export');
const studioLib = require('../../src/runtime/map_studio');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');
const SIZES = [[80, 24], [120, 40], [180, 56]];
const LANGUAGES = ['en', 'it'];
const RAW_KEY = /\b(?:menu|legend|content)\.[a-z_]+\.[a-z_.]+/;
const strip = (text) => String(text).replace(/\x1b\[[0-9;]*m/g, '');
const KEYS = { down: '\x1b[B', up: '\x1b[A', right: '\x1b[C', left: '\x1b[D', enter: '\r', esc: '\x1b' };

// A config with the menu's animations off, in a language.
function menuConfig(language = 'en') {
  const config = loadConfig(CONFIG_PATH);
  config.display.language = language;
  config.startup.menu.animations.enabled = false;
  return config;
}

// Fake terminal streams for the start menu: the last frame drawn, plain or coloured.
function menuStreams(columns, rows) {
  const input = new EventEmitter();
  Object.assign(input, { setEncoding() {}, resume() {}, isTTY: false });
  const output = new EventEmitter();
  let last = '';
  Object.assign(output, { columns, rows, write(text) { if (text.startsWith('\x1b[H')) last = text.slice(3); } });
  const press = (...names) => names.forEach((name) => input.emit('data', KEYS[name] || name));
  // A lone Esc is read after the menu's 100 ms wait for the rest of an arrow key.
  const escape = () => new Promise((resolve) => { input.emit('data', '\x1b'); setTimeout(resolve, 150); });
  return { input, output, frame: () => strip(last), press, escape };
}

// A fake export child process: records its arguments, lets the test write its output and close it.
function fakeSpawn() {
  const calls = [];
  const spawnProcess = (command, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null, 'SIGTERM')); };
    calls.push({ command, args, child });
    return child;
  };
  return { calls, spawnProcess };
}

// Every row of a frame has the same width and no raw key shows.
function checkScreen(text, label) {
  const rows = String(text).split('\n').filter((row, index, all) => index < all.length - 1 || row);
  const width = Array.from(rows[0]).length;
  rows.forEach((row, index) => assert.equal(Array.from(row).length, width, `${label}: row ${index} is ${Array.from(row).length} wide, not ${width}`));
  const raw = String(text).match(RAW_KEY);
  assert(!raw, `${label}: raw key ${raw && raw[0]} on screen`);
  assert(!/\{[a-z_]+\}/.test(text), `${label}: a placeholder left on screen`);
}

// Fail on any Math.random draw inside fn.
function withoutRandom(fn) {
  const native = Math.random;
  Math.random = () => { throw new Error('Math.random was drawn'); };
  try { return fn(); } finally { Math.random = native; }
}

// Every format resolves inside the studio's bounds, with map cells of the picture's shape and a name in every
// language; a poster turns with its orientation and grows with its print quality.
function checkPlans() {
  const config = menuConfig();
  const settings = studioLib.studioSettings(config);
  assert(settings, 'the studio is off or has no usable format');
  const studio = studioLib.createStudio(settings, 7);
  assert.equal(studio.format, settings.defaultFormat);
  for (const format of settings.formats) {
    for (const orientation of ['landscape', 'portrait']) {
      const plan = studioLib.studioPlan(config, settings, { ...studio, format: format.id, orientation });
      const { width, height } = plan.resolution;
      assert(width >= settings.minPixels && height >= settings.minPixels, `${format.id}: ${width}x${height} below the minimum`);
      assert(width <= settings.maxPixels && height <= settings.maxPixels, `${format.id}: ${width}x${height} above the maximum`);
      assert.deepEqual(plan.cells, cellsForResolution(plan.resolution, studio.rows, settings.cellAspect));
      const shape = (plan.cells.columns * settings.cellAspect) / plan.cells.rows;
      assert(Math.abs(shape - width / height) <= (width / height) * 0.02, `${format.id}: cells of another shape than the picture`);
      if (format.paper) assert.equal(orientation === 'portrait', height > width, `${format.id} ${orientation}: wrong orientation`);
    }
    for (const language of LANGUAGES) {
      const name = t(menuConfig(language), `menu.studio.formats.${format.id}`);
      assert(!name.startsWith('menu.'), `${language}: format ${format.id} has no name`);
    }
  }
  const poster = settings.formats.find((format) => format.paper);
  const low = studioLib.studioPlan(config, settings, { ...studio, format: poster.id, dpi: Math.min(...settings.dpi) });
  const high = studioLib.studioPlan(config, settings, { ...studio, format: poster.id, dpi: Math.max(...settings.dpi) });
  assert(high.resolution.width > low.resolution.width, 'a poster does not grow with its print quality');
  const free = studioLib.studioPlan(config, settings, { ...studio, format: 'free', free: { width: 1000, height: 1000 } });
  assert.deepEqual(free.resolution, { width: 1000, height: 1000 });
  // Pictures: one per season asked for, two with day and night.
  assert.equal(studioLib.studioPlan(config, settings, { ...studio, season: 'all', time: 'both' }).images, 8);
  assert.equal(studioLib.studioPlan(config, settings, { ...studio, season: 'summer', time: 'night' }).images, 1);
  const founding = studioLib.studioPlan(config, settings, { ...studio, years: 0, season: 'winter' });
  assert.equal(founding.ticks, 0);
  assert.equal(founding.previewSeason, 'winter');
  // A batch: the chosen seed and the ones after it, each world with the same pictures.
  assert.equal(studio.worlds, settings.defaultWorlds);
  const batch = studioLib.studioPlan(config, settings, { ...studio, worlds: 4, season: 'all', time: 'both' });
  assert.equal(batch.perWorld, 8);
  assert.equal(batch.images, 32);
  assert.deepEqual(studioLib.studioSeeds({ ...studio, seed: 34, worlds: 4 }), [34, 35, 36, 37]);
  // Seeds run from 1 to the last one a batch of the largest size may start from, never past the last 32-bit seed.
  const last = studioLib.studioLastSeed(settings);
  assert.equal(last + Math.max(...settings.worlds) - 1, 0xffffffff);
  for (const drawn of [0, 0xffffffff, last, last + 1, 5]) {
    const seed = studioLib.createStudio(settings, drawn).seed;
    assert(seed >= 1 && seed <= last, `drawn seed ${drawn} folded to ${seed}`);
  }
  assert.equal(studioLib.createStudio(settings, 5).seed, 5);
  const typed = { ...studio, entry: { field: 'seed', text: String(last + 1) } };
  assert.equal(studioLib.confirmStudioEntry(settings, typed), 'invalid_seed');
  const zero = { ...studio, entry: { field: 'seed', text: '0' } };
  assert.equal(studioLib.confirmStudioEntry(settings, zero), 'invalid_seed');
  // Progress over a batch: worlds one after another, each played and then drawn, never going back.
  const progressPlan = studioLib.studioPlan(config, settings, { ...studio, worlds: 2, years: 5, season: 'auto', time: 'both' });
  const steps = [
    { stage: 'play', tick: 2000, target: 4000, world: 1, worlds: 2 },
    { stage: 'draw', index: 1, total: 4, world: 1, worlds: 2 },
    { stage: 'draw', index: 2, total: 4, world: 1, worlds: 2 },
    { stage: 'play', tick: 100, target: 4000, world: 2, worlds: 2 },
    { stage: 'play', tick: 4000, target: 4000, world: 2, worlds: 2 },
    { stage: 'draw', index: 4, total: 4, world: 2, worlds: 2 },
  ].map((step) => studioLib.studioProgress(config, { ...studio, years: 5 }, progressPlan, step));
  for (let index = 1; index < steps.length; index += 1) {
    assert(steps[index].fraction >= steps[index - 1].fraction, `batch progress went back at step ${index}`);
  }
  assert(steps[0].fraction < 0.5 && steps[3].fraction >= 0.5 && steps[5].fraction < 1);
  assert(steps[3].text.includes('2'), 'batch progress does not name the world');
}

// The export's arguments carry the choices: cells, size, ticks, light, and the archetype, season and frame only
// when they are not the defaults.
function checkArgs() {
  const config = menuConfig('it');
  const settings = studioLib.studioSettings(config);
  const studio = studioLib.createStudio(settings, 1234);
  const plan = studioLib.studioPlan(config, settings, studio);
  const args = studioLib.studioExportArgs(config, settings, studio, plan);
  assert.equal(args[0], studioLib.EXPORT_SCRIPT);
  const named = Object.fromEntries(args.slice(1).map((arg) => { const [key, value] = arg.replace(/^--/, '').split('='); return [key, value ?? true]; }));
  assert.equal(named.seed, '1234');
  assert.equal(named.width, String(plan.cells.columns));
  assert.equal(named.height, String(plan.cells.rows));
  assert.equal(named.resolution, `${plan.resolution.width}x${plan.resolution.height}`);
  assert.equal(named.ticks, String(plan.ticks));
  assert.equal(named.time, 'both');
  assert.equal(named.language, 'it');
  assert.equal(named.outDir, settings.outDir);
  assert.equal(named.progress, true);
  for (const key of ['archetype', 'season', 'frame', 'count']) assert(!(key in named), `--${key} given with its default`);
  const chosen = studioLib.studioExportArgs(config, settings, { ...studio, landscape: 'coast', season: 'autumn', frame: false, worlds: 4 }, plan);
  assert(chosen.includes('--archetype=coast') && chosen.includes('--season=autumn') && chosen.includes('--frame=false'));
  assert(chosen.includes('--count=4') && chosen.includes('--seed=1234'), 'a batch does not ask for the seeds after the chosen one');
}

// The preview is the export's world: the same terrain and archetype as the export's colony, for any kind of world
// and for a chosen one, and nothing draws a random number.
function checkPreviewWorld() {
  const config = menuConfig();
  const settings = studioLib.studioSettings(config);
  const archetypes = worldArchetypes(config);
  for (const [landscape, seed] of [['auto', 11], ['coast', 5], ['canyon_plateau', 23]]) {
    const worldConfig = studioLib.studioWorldConfig(landscape);
    const job = describeStudioPreview(worldConfig, { landscape, seed, columns: 96, rows: 36, tick: 400 });
    const preview = withoutRandom(() => computeScenarioPreview(job));
    assert.equal(preview.width, 96);
    assert.equal(preview.height, 36);
    assert(archetypes.includes(preview.archetype), `${landscape}: unknown archetype ${preview.archetype}`);
    if (landscape !== 'auto') assert.equal(preview.archetype, landscape);
    const exportConfig = buildExportConfig(worldConfig, { width: 96, height: 36, seedOverride: seed });
    const runtime = buildRuntime(exportConfig.display, { columns: exportConfig.display.width, rows: exportConfig.display.height });
    const state = createInitialState(exportConfig, runtime);
    assert.equal(state.terrain.relief.archetype, preview.archetype, `${landscape}: the export draws another kind of world`);
    const river = state.terrain.types.flat().filter((type) => type === 'river').length;
    assert.equal(preview.kinds.flat().filter((kind) => kind === preview.river).length, river, `${landscape}: rivers differ from the export's`);
    assert.equal(preview.cells.length, 36);
    assert(preview.cells.every((row) => row.length === 96));
  }
  // The studio's world configs are the same objects on every call (the preview cache keys hold).
  assert.equal(studioLib.studioWorldConfig('coast'), studioLib.studioWorldConfig('coast'));
  assert(settings.previewRows >= 4);
}

// The keys walk the steps; a seed and a free size are typed and checked; the export runs as a child process whose
// progress and files reach the card; Esc stops it and leaves the studio from its first step.
async function checkNavigation() {
  const config = menuConfig();
  const settings = { enabled: false, directory: fs.mkdtempSync(path.join(os.tmpdir(), 'studio-')) };
  const fake = fakeSpawn();
  const io = menuStreams(120, 40);
  let seeds = 500;
  const done = showStartMenu(config, settings, { input: io.input, output: io.output, previews: false, drawSeed: () => (seeds += 1), spawnProcess: fake.spawnProcess });
  io.press('m');
  // The studio's seed is the last one drawn; the next ones follow it.
  const first = seeds;
  assert.match(io.frame(), /MAP STUDIO/);
  assert.match(io.frame(), /STEP 1 OF 4 · FORMAT/);
  assert.match(io.frame(), /Desktop wallpaper/);
  io.press('right');
  assert.match(io.frame(), /Desktop QHD/);
  io.press('right', 'right', 'right');
  assert.match(io.frame(), /A2 poster/);
  assert.match(io.frame(), /Orientation/);
  io.press('right', 'right');
  assert.match(io.frame(), /Free size/);
  // A free width typed: too small refused, a good one kept.
  io.press('down', 'enter', '1', '0', 'enter');
  assert.match(io.frame(), /A size is a whole number of pixels/);
  io.press('esc', 'enter', '1', '2', '0', '0', 'enter');
  assert.match(io.frame(), /1200 px/);
  await io.escape();
  assert.match(io.frame(), /A MOUNTAIN AWAITS/, 'Esc on the first step did not go home');
  io.press('m');
  assert.match(io.frame(), /1200×1600 px/, 'the studio forgot its choices');
  io.press('enter');
  assert.match(io.frame(), /STEP 2 OF 4 · WORLD/);
  io.press('right');
  assert.match(io.frame(), /Great range/);
  io.press('down', 'right');
  assert(io.frame().includes(`◄ ${first + 1} ►`), '→ did not roll a new seed');
  io.press('left');
  assert(io.frame().includes(`◄ ${first} ►`), '← did not go back to the seed before');
  io.press('enter', '9', '9', 'enter');
  assert.match(io.frame(), /◄ 99 ►/);
  io.press('r');
  assert(io.frame().includes(`◄ ${first + 2} ►`), 'R did not roll a new seed');
  // A batch of four worlds: the chosen seed and the three after it.
  io.press('down', 'right', 'right');
  assert.match(io.frame(), /◄ 4 worlds ►/);
  assert(io.frame().includes(`Seeds ${first + 2}–${first + 5}`), 'the card does not name the batch\'s seeds');
  io.press('down', 'enter');
  assert.match(io.frame(), /STEP 3 OF 4 · MOMENT/);
  io.press('left');
  assert.match(io.frame(), /10 years/);
  io.press('down', 'right', 'right');
  assert.match(io.frame(), /Summer/);
  io.press('down', 'right');
  assert.match(io.frame(), /◄ day ►/);
  io.press('down', 'enter');
  assert.match(io.frame(), /STEP 4 OF 4 · CREATE/);
  assert.match(io.frame(), /Great range/);
  assert.match(io.frame(), /10 years · Summer · day/);
  assert.equal(fake.calls.length, 0);
  io.press('enter');
  assert.equal(fake.calls.length, 1, 'Enter did not start the export');
  const { args, child } = fake.calls[0];
  assert(args.includes('--archetype=great_range') && args.includes('--season=summer') && args.includes('--time=day'));
  assert(args.includes(`--seed=${first + 2}`) && args.includes('--resolution=1200x1600') && args.includes('--ticks=8000'));
  assert(args.includes('--count=4'), 'the batch did not ask for four worlds');
  assert.match(io.frame(), /Creating the pictures/);
  child.stdout.emit('data', Buffer.from('@progress {"stage":"play","tick":4000,"target":8200,"world":2,"worlds":4}\n@prog'));
  assert.match(io.frame(), /World 2 of 4 · Playing year 6 of 10/);
  child.stdout.emit('data', Buffer.from('ress {"stage":"draw","index":2,"total":4,"world":2,"worlds":4}\n'));
  assert.match(io.frame(), /World 2 of 4 · Drawing picture 2 of 4/);
  io.press('down', 'enter', 'right');
  assert.equal(fake.calls.length, 1, 'a second export started while one runs');
  const png = path.join(__dirname, '..', '..', 'maps', 'studio', 'png', 'map_test.png');
  child.stdout.emit('data', Buffer.from(`Map exported to ${png}\nMap exported to ${png.replace(/png/g, 'svg')}\n`));
  child.emit('close', 0);
  assert.match(io.frame(), /1 picture saved in maps\/studio/);
  assert.match(io.frame(), /maps\/studio\/png\/map_test\.png/);
  // Esc stops a running export.
  io.press('enter');
  assert.equal(fake.calls.length, 2);
  await io.escape();
  assert(fake.calls[1].child.killed, 'Esc did not stop the export');
  assert.match(io.frame(), /Stopped: no pictures saved/);
  assert.match(io.frame(), /STEP 4 OF 4/, 'Esc stopping the export also left the step');
  // A failed export says why.
  io.press('enter');
  fake.calls[2].child.stderr.emit('data', Buffer.from('Error: no space left\n'));
  fake.calls[2].child.emit('close', 1);
  assert.match(io.frame(), /could not be made: Error: no space left/);
  // Quitting the menu stops an export still running.
  io.press('enter');
  io.press('q');
  assert(fake.calls[3].child.killed, 'leaving the menu left the export running');
  assert.equal(await done, null);
  fs.rmSync(settings.directory, { recursive: true, force: true });
}

// Every step in every language and size: rows fit, no raw key, Italian cuts no more rows than English; the preview
// drawn in the card keeps the map's shape inside its border; no random draw.
async function checkScreens() {
  const settings = { enabled: false, directory: fs.mkdtempSync(path.join(os.tmpdir(), 'studio-')) };
  const steps = { format: ['m'], poster: ['m', 'right', 'right', 'right', 'right'], world: ['m', 'enter'], moment: ['m', 'enter', 'enter'], create: ['m', 'enter', 'enter', 'enter'] };
  const cut = (text) => String(text).split('\n').filter((row) => /…/.test(row)).length;
  for (const [columns, rows] of SIZES) {
    for (const [step, keys] of Object.entries(steps)) {
      const frames = {};
      for (const language of LANGUAGES) {
        const io = menuStreams(columns, rows);
        const done = showStartMenu(menuConfig(language), settings, { input: io.input, output: io.output, previews: false, drawSeed: () => 4242 });
        withoutRandom(() => io.press(...keys));
        frames[language] = io.frame();
        checkScreen(frames[language], `studio ${step} ${language} ${columns}x${rows}`);
        io.press('q');
        await done;
      }
      assert(cut(frames.it) <= cut(frames.en), `studio ${step} ${columns}x${rows}: Italian cuts ${cut(frames.it)} rows, English ${cut(frames.en)}`);
      assert.notEqual(frames.it, frames.en, `studio ${step} ${columns}x${rows}: Italian matches English`);
    }
  }
  fs.rmSync(settings.directory, { recursive: true, force: true });
  // A drawn preview: the card's map box keeps the map's shape, coloured, inside its border.
  const config = menuConfig();
  const options = studioLib.studioSettings(config);
  const studio = studioLib.createStudio(options, 9);
  const plan = studioLib.studioPlan(config, options, studio);
  const job = describeStudioPreview(studioLib.studioWorldConfig('auto'), { landscape: 'auto', seed: 9, columns: plan.cells.columns, rows: plan.cells.rows, tick: plan.previewTick });
  const preview = computeScenarioPreview(job);
  const model = studioLib.studioModel(config, options, studio, preview, preview.archetype, 0);
  const screen = withoutRandom(() => renderStartMenu({ screen: 'studio', title: model.title, items: model.items, selected: 0, message: '', keys: [] }, 140, 44, config));
  const text = strip(screen).split('\n');
  const top = text.findIndex((row) => /┌─{8,}┐/.test(row));
  assert(top > 0, 'no preview box in the card');
  const bottom = text.findIndex((row, index) => index > top && /└─{8,}┘/.test(row));
  const inner = Array.from(text[top].match(/┌(─+)┐/)[1]).length;
  const height = bottom - top - 1;
  const shape = inner / height;
  const expected = preview.width / preview.height;
  assert(Math.abs(shape - expected) <= expected / height + 0.6, `preview ${inner}x${height} does not keep the map's shape ${expected.toFixed(2)}`);
  assert(/48;2;/.test(screen), 'the preview is not coloured');
  const archetypeName = t(config, `legend.export.archetypes.${preview.archetype}`);
  assert(text.some((row) => row.toLowerCase().includes(archetypeName.toLowerCase())), 'the card does not name the world drawn');
}

// The preview on a large screen (E269): on the desktop window's grid the card's map grows up to
// `preview_max_scale` times its usual size, as tall as the new colony's, and the panel keeps one size through every
// step, a running export and its saved pictures; at the terminal's usual sizes the card keeps its size.
async function checkGrownPreview() {
  const config = menuConfig();
  const options = studioLib.studioSettings(config);
  const settings = { enabled: false, directory: fs.mkdtempSync(path.join(os.tmpdir(), 'studio-')) };
  // The panel's corners and the card's map box (its height and width with the border) in a frame.
  const measure = (text) => {
    const rows = text.split('\n');
    const top = rows.findIndex((row) => row.indexOf('╔', 1) > 0);
    const bottom = rows.findIndex((row) => row.indexOf('╚', 1) > 0);
    // The box's top border carries the preview's caption while the world is drawn.
    const boxTop = rows.findIndex((row) => /┌[^┐]{8,}┐/.test(row));
    const boxBottom = rows.findIndex((row, index) => index > boxTop && /└─{8,}┘/.test(row));
    assert(boxTop > top && boxBottom > boxTop, 'no map box in the card');
    return { panel: [top, bottom, rows[top].indexOf('╔', 1), rows[top].lastIndexOf('╗')], box: [boxBottom - boxTop + 1,
      Array.from(rows[boxBottom].match(/└─+┘/)[0]).length] };
  };
  const fake = fakeSpawn();
  const io = menuStreams(266, 81);
  const done = showStartMenu(config, settings, { input: io.input, output: io.output, previews: false, drawSeed: () => 4242,
    spawnProcess: fake.spawnProcess });
  io.press('m');
  const first = measure(io.frame());
  checkScreen(io.frame(), 'studio grown 266x80');
  const scale = options.previewMaxScale;
  assert(scale > 1, 'the studio preview has no room to grow');
  assert.equal(first.box[0], Math.floor(options.previewRows * scale) + 2, 'the grown preview is not its full height');
  assert(first.box[1] > 2 * options.previewRows * 2, `the grown preview is only ${first.box[1]} wide`);
  const steps = [['right'], ['right', 'right', 'right'], ['left', 'left', 'left', 'left', 'enter'], ['enter'], ['enter']];
  for (const keys of steps) {
    io.press(...keys);
    assert.deepEqual(measure(io.frame()), first, `the panel or the preview changed size after ${keys.join(' ')}`);
  }
  assert.match(io.frame(), /STEP 4 OF 4/);
  io.press('enter');
  fake.calls[0].child.stdout.emit('data', Buffer.from('@progress {"stage":"play","tick":4000,"target":8200,"world":1,"worlds":1}\n'));
  assert.deepEqual(measure(io.frame()), first, 'the panel changed size while the pictures are made');
  const png = path.join(__dirname, '..', '..', 'maps', 'studio', 'png', 'map_test.png');
  const saved = [1, 2, 3, 4, 5, 6].map((index) => `Map exported to ${png.replace('map_test', `map_test_${index}`)}\n`).join('');
  fake.calls[0].child.stdout.emit('data', Buffer.from(saved));
  fake.calls[0].child.emit('close', 0);
  assert.match(io.frame(), /6 pictures saved/);
  assert.match(io.frame(), /2 more/);
  assert.deepEqual(measure(io.frame()), first, 'the panel changed size with the saved pictures');
  checkScreen(io.frame(), 'studio grown 266x80 saved');
  io.press('q');
  await done;
  // The terminal's usual sizes keep the card's own size: no growth where the screen has no room for it.
  const card = studioLib.studioModel(config, options, studioLib.createStudio(options, 9), null, null).items[0].card;
  for (const [columns, rows] of [[80, 24], [120, 40], [160, 51]]) {
    assert.equal(grownMapSize({ width: cardMapColumns(config), height: options.previewRows }, columns, rows - 1, card, scale), null,
      `the preview grows at ${columns}x${rows}`);
  }
  fs.rmSync(settings.directory, { recursive: true, force: true });
}

// One small real export through the studio's runner: progress lines read and the PNG and SVG pictures written.
async function checkRealExport() {
  const config = menuConfig();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-out-'));
  const settings = { ...studioLib.studioSettings(config), outDir: out };
  const studio = { ...studioLib.createStudio(settings, 77), format: 'free', free: { width: 320, height: 200 }, rows: settings.rows[0],
    years: 0, time: 'day', frame: false, worlds: 2 };
  const plan = studioLib.studioPlan(config, settings, studio);
  assert.equal(plan.images, 2);
  const progress = [];
  const result = await new Promise((resolve) => {
    studioLib.runStudioExport(studioLib.studioExportArgs(config, settings, studio, plan), { onProgress: (entry) => progress.push(entry), onDone: resolve });
  });
  assert(result.ok, `the export failed: ${result.error}`);
  assert.equal(result.error, null);
  // A batch of two worlds: seeds 77 and 78, a PNG and an SVG each, the progress naming the world drawn.
  for (const world of [1, 2]) {
    assert(progress.some((entry) => entry.stage === 'draw' && entry.total === 2 && entry.world === world && entry.worlds === 2),
      `no drawing progress reported for world ${world}`);
  }
  const pictures = result.files.filter((file) => /\.(png|svg)$/.test(file));
  assert.equal(pictures.length, 4, `expected a PNG and an SVG for each world, got ${result.files.join(', ')}`);
  for (const seed of studioLib.studioSeeds(studio)) {
    const own = pictures.filter((file) => path.basename(file).includes(`_${seed}_`));
    assert.equal(own.length, 2, `seed ${seed}: expected a PNG and an SVG, got ${own.join(', ')}`);
  }
  pictures.forEach((file) => assert(fs.statSync(file).size > 1000, `${file} is empty`));
  const pngs = pictures.filter((file) => file.endsWith('.png')).map((file) => fs.readFileSync(file).toString('base64'));
  assert.notEqual(pngs[0], pngs[1], 'the two worlds drew the same picture');
  fs.rmSync(out, { recursive: true, force: true });
}

(async () => {
  const checks = { plans: checkPlans, args: checkArgs, preview_world: checkPreviewWorld, navigation: checkNavigation,
    screens: checkScreens, grown_preview: checkGrownPreview, real_export: checkRealExport };
  for (const fn of Object.values(checks)) await fn();
  console.log(`Map studio contracts: PASS ${Object.keys(checks).join(' ')}`);
})().catch((error) => { console.error(error); process.exit(1); });
