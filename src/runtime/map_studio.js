'use strict';

// The start menu's map studio (`startup.map_studio`): four steps (format, world, moment, create) that draw a
// world's map into PNG and SVG pictures with the map export (`scripts/tools/export_map.js`, run as a child process
// that reports its progress), while the card shows the exact world the export will draw (a `studio` job of
// `scenario_preview.js`). The studio's choices are menu state only, never saved; nothing here draws a random number.

const path = require('path');
const { spawn } = require('child_process');
const { exportProcess } = require('./export_process');
const { getPicturesRoot, picturesOutDir } = require('../session/data_root');
const fs = require('fs');
const baseConfig = require('../../config.json');
const { t } = require('../i18n');
const { seasonName } = require('../telemetry/calendar');
const {
  cellsForResolution, nextSettledTick, resolveResolution, resolveSeasonTick, seasonAtTick, seasonOrder, withArchetype,
  worldArchetypes, yearTicks,
} = require('../render/map/map_export');

const STEPS = ['format', 'world', 'moment', 'create'];
const TIMES = ['both', 'day', 'night'];
const ORIENTATIONS = ['landscape', 'portrait'];
const ROOT = path.join(__dirname, '..', '..');
const EXPORT_SCRIPT = path.join(ROOT, 'scripts', 'tools', 'export_map.js');
const DOT = '·';
// ←→ on a free width or height moves it by this many pixels.
const SIZE_STEP = 64;
// Share of the progress bar for playing the colony when the export plays one (the rest draws the pictures).
const PLAY_SHARE = 0.85;
// The saved pictures the card names after an export; more are counted on one row.
const SAVED_ROWS = 4;

// The configs of the studio's landscapes, by landscape (the export reads config.json, so the preview does too).
const worldConfigs = new Map();

// The config a landscape's world is drawn with, as the export builds it: config.json for any kind of world (`auto`,
// the kind the seed draws), else config.json drawing only worlds of that archetype.
function studioWorldConfig(landscape) {
  if (!worldConfigs.has(landscape)) worldConfigs.set(landscape, landscape === 'auto' ? baseConfig : withArchetype(baseConfig, landscape));
  return worldConfigs.get(landscape);
}

// The landscapes the studio offers: any kind of world, then each archetype.
function studioLandscapes() {
  return ['auto', ...worldArchetypes(baseConfig)];
}

// A WIDTHxHEIGHT size in pixels, or null.
function parseSize(value) {
  try { return resolveResolution({ resolution: value }); } catch (_) { return null; }
}

// The studio's settings, or null when it is off or holds no usable format.
function studioSettings(config) {
  const raw = config && config.startup && config.startup.map_studio;
  if (!raw || raw.enabled !== true) return null;
  const formats = (Array.isArray(raw.formats) ? raw.formats : []).filter((entry) => entry && entry.id).map((entry) => ({
    id: String(entry.id),
    resolution: entry.resolution ? parseSize(entry.resolution) : null,
    paper: entry.paper ? String(entry.paper).toLowerCase() : null,
    free: entry.free === true,
  })).filter((entry) => entry.resolution || entry.paper || entry.free);
  const numbers = (list) => (Array.isArray(list) ? list.map(Number).filter((value) => Number.isFinite(value) && value >= 0) : []);
  const freeResolution = parseSize(raw.free_resolution);
  const settings = {
    outDir: String(raw.out_dir || ''),
    cellAspect: Number(raw.cell_aspect),
    formats,
    defaultFormat: String(raw.default_format),
    freeResolution,
    minPixels: Math.max(64, Math.floor(Number(raw.min_pixels))),
    maxPixels: Math.floor(Number(raw.max_pixels)),
    dpi: numbers(raw.dpi).filter((value) => value >= 36),
    defaultDpi: Number(raw.default_dpi),
    rows: numbers(raw.rows).filter((value) => value >= 12),
    defaultRows: Number(raw.default_rows),
    years: numbers(raw.years),
    defaultYears: Number(raw.default_years),
    worlds: numbers(raw.worlds).filter((value) => Number.isInteger(value) && value >= 1),
    defaultWorlds: Number(raw.default_worlds),
    previewRows: Math.max(4, Math.floor(Number(raw.preview_rows))),
    // On a large screen the preview grows up to this many times its usual size (1: never).
    previewMaxScale: Math.max(1, Number(raw.preview_max_scale) || 1),
  };
  const usable = formats.length && settings.outDir && settings.cellAspect > 0 && freeResolution && settings.dpi.length
    && settings.rows.length && settings.years.length && settings.worlds.length && settings.maxPixels >= settings.minPixels;
  return usable ? settings : null;
}

// A value of a list, or the list's first when it is not in it.
function pick(list, value) {
  return list.includes(value) ? value : list[0];
}

// The highest seed a batch may start from: seeds run from 1 (0 draws a random world) and a batch of the largest size
// counts up from its first seed without passing the last 32-bit seed.
function studioLastSeed(settings) {
  return 0xffffffff - (Math.max(...settings.worlds) - 1);
}

// A drawn seed folded into the studio's seeds (1 to the last a batch may start from).
function studioSeed(settings, seed) {
  const last = studioLastSeed(settings);
  const value = Math.floor(Number(seed)) || 0;
  return value >= 1 && value <= last ? value : 1 + (Math.abs(value) % last);
}

// The seeds a studio draws: its seed and the ones after it, one per world.
function studioSeeds(studio) {
  return Array.from({ length: studio.worlds }, (_, index) => studio.seed + index);
}

// A fresh studio on the settings' defaults and the given world seed.
function createStudio(settings, seed) {
  return {
    step: 0,
    format: pick(settings.formats.map((entry) => entry.id), settings.defaultFormat),
    orientation: 'landscape',
    dpi: pick(settings.dpi, settings.defaultDpi),
    free: { ...settings.freeResolution },
    rows: pick(settings.rows, settings.defaultRows),
    frame: true,
    landscape: 'auto',
    seed: studioSeed(settings, seed),
    seedHistory: [],
    worlds: pick(settings.worlds, settings.defaultWorlds),
    years: pick(settings.years, settings.defaultYears),
    season: 'auto',
    time: 'both',
    entry: null,
    job: null,
    result: null,
  };
}

// The pictures a studio asks for: size in pixels, map cells, ticks played, the season the preview shows and how
// many pictures the export draws (seasons times day and night for each world, `perWorld`, times the worlds).
function studioPlan(config, settings, studio) {
  const format = settings.formats.find((entry) => entry.id === studio.format) || settings.formats[0];
  let resolution;
  if (format.free) resolution = { ...studio.free };
  else if (format.paper) resolution = resolveResolution({ paper: format.paper, dpi: studio.dpi, portrait: studio.orientation === 'portrait' });
  else resolution = { ...format.resolution };
  const cells = cellsForResolution(resolution, studio.rows, settings.cellAspect);
  const ticks = Math.round(studio.years * yearTicks(config));
  const order = seasonOrder(config);
  let previewTick;
  // The export's own choice: the first settled spring or summer after the years played, else the season asked
  // for (the first one for all four).
  if (studio.season === 'auto') previewTick = ticks > 0 ? nextSettledTick(config, ticks, 1) : resolveSeasonTick(config, order[0], 1).tick;
  else previewTick = resolveSeasonTick(config, studio.season === 'all' ? order[0] : studio.season, 1).tick;
  const seasons = studio.season === 'all' ? order.length : 1;
  const perWorld = seasons * (studio.time === 'both' ? 2 : 1);
  return {
    format, resolution, cells, ticks, previewTick, previewSeason: seasonAtTick(config, previewTick),
    perWorld, worlds: studio.worlds, images: perWorld * studio.worlds,
  };
}

// The export's arguments for a studio's pictures (the script first).
function studioExportArgs(config, settings, studio, plan) {
  const args = [
    EXPORT_SCRIPT,
    `--seed=${studio.seed}`,
    `--width=${plan.cells.columns}`,
    `--height=${plan.cells.rows}`,
    `--resolution=${plan.resolution.width}x${plan.resolution.height}`,
    `--ticks=${plan.ticks}`,
    `--time=${studio.time}`,
    `--outDir=${settings.outDir}`,
    '--progress',
  ];
  if (studio.worlds > 1) args.push(`--count=${studio.worlds}`);
  if (studio.landscape !== 'auto') args.push(`--archetype=${studio.landscape}`);
  if (studio.season !== 'auto') args.push(`--season=${studio.season}`);
  if (!studio.frame) args.push('--frame=false');
  const language = config && config.display && config.display.language;
  if (/^[a-z]{2}$/.test(String(language || ''))) args.push(`--language=${language}`);
  return args;
}

// Where the pictures go, as the card shows it: the configured folder, or the folder inside the pictures folder of
// the packaged app.
function studioDestination(outDir) {
  const root = getPicturesRoot(ROOT);
  return root === ROOT ? outDir : path.join(root, picturesOutDir(outDir));
}

// Run the export in a child process: `onProgress` gets each progress line's fields, `onDone` once
// { ok, cancelled, files, error }. Returns { cancel }.
function runStudioExport(args, handlers, spawnProcess = spawn) {
  const { onProgress = () => {}, onDone = () => {} } = handlers;
  const files = [];
  let buffer = '';
  let errors = '';
  let finished = false;
  let cancelled = false;
  const line = (text) => {
    if (text.startsWith('@progress ')) {
      try { onProgress(JSON.parse(text.slice('@progress '.length))); } catch (_) { /* A torn line is skipped. */ }
      return;
    }
    const match = /Map exported to (.+)$/.exec(text);
    if (match) files.push(match[1].trim());
  };
  const done = (result) => {
    if (finished) return;
    finished = true;
    onDone(result);
  };
  let child;
  try {
    // The pictures go to the pictures folder (the project's in a terminal, Pictures/NodeDwarves in the packaged app).
    const run = exportProcess(args[0], args.slice(1).map((arg) => (arg.startsWith('--outDir=') ? `--outDir=${picturesOutDir(arg.slice(9))}` : arg)));
    const cwd = getPicturesRoot(ROOT);
    if (cwd !== ROOT) fs.mkdirSync(cwd, { recursive: true });
    child = spawnProcess(run.command, run.args, { cwd, env: run.env, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    done({ ok: false, cancelled: false, files, error: error.message });
    return { cancel() {} };
  }
  child.stdout.on('data', (data) => {
    buffer += data.toString();
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      line(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
    }
  });
  child.stderr.on('data', (data) => { errors = `${errors}${data}`.slice(-4000); });
  child.on('error', (error) => done({ ok: false, cancelled, files, error: error.message }));
  child.on('close', (code) => {
    if (buffer) line(buffer);
    const ok = code === 0 && !cancelled;
    const error = ok ? null : errors.split('\n').map((entry) => entry.trim()).find(Boolean) || `exit code ${code}`;
    done({ ok, cancelled, files, error });
  });
  return { cancel() { if (!finished) { cancelled = true; child.kill('SIGTERM'); } } };
}

// How far a running export is, in [0, 1], with the words for it: the worlds one after another, each played and then
// drawn.
function studioProgress(config, studio, plan, progress) {
  const tr = (key, params) => t(config, `menu.studio.${key}`, params);
  if (!progress) return { fraction: 0, text: tr('progress_start') };
  const playShare = plan.ticks > 0 ? PLAY_SHARE : 0;
  const worlds = Math.max(1, Number(progress.worlds) || plan.worlds || 1);
  const world = Math.min(worlds, Math.max(1, Number(progress.world) || 1));
  let share;
  let text;
  if (progress.stage === 'play') {
    const played = Math.min(1, Number(progress.tick) / Math.max(1, Number(progress.target)));
    const year = Math.min(Math.max(1, studio.years), Math.floor(Number(progress.tick) / yearTicks(config)) + 1);
    share = playShare * played;
    text = tr('progress_play', { year, years: studio.years });
  } else {
    const total = Math.max(1, Number(progress.total) || 1);
    const index = Math.min(total, Math.max(1, Number(progress.index) || 1));
    const perWorld = Math.max(1, Math.round(total / worlds));
    share = playShare + (1 - playShare) * Math.min(1, (index - 1 - (world - 1) * perWorld) / perWorld);
    text = tr('progress_draw', { index, total });
  }
  const fraction = (world - 1 + Math.max(0, share)) / worlds;
  return { fraction, text: worlds > 1 ? tr('progress_world', { world, worlds, text }) : text };
}

// The words of a studio's choices.
function formatName(config, id) {
  return t(config, `menu.studio.formats.${id}`);
}
function landscapeName(config, id) {
  const name = id === 'auto' ? t(config, 'menu.studio.landscape_auto') : t(config, `legend.export.archetypes.${id}`);
  return name.charAt(0).toUpperCase() + name.slice(1);
}
function seasonLabel(config, season) {
  const name = season === 'auto' || season === 'all' ? t(config, `menu.studio.seasons.${season}`) : String(seasonName(season, config) || season);
  return name.charAt(0).toUpperCase() + name.slice(1);
}
function yearsLabel(config, years) {
  return years > 0 ? t(config, 'menu.studio.years_value', { count: years }) : t(config, 'menu.studio.years_none');
}
function sizeLabel(resolution) {
  return `${resolution.width}×${resolution.height}`;
}

// The format row of the card (the size is in the card's badge): the format and, for a poster, its print quality and
// orientation.
function formatSummary(config, studio, plan) {
  const parts = [formatName(config, plan.format.id)];
  if (plan.format.paper) {
    parts.push(t(config, 'menu.studio.dpi_value', { dpi: studio.dpi }), t(config, `menu.studio.orientations.${studio.orientation}`));
  }
  return parts.join(` ${DOT} `);
}

// The choices a step shows, in order (a free size's width and height, a poster's quality and orientation).
function stepActions(studio, plan) {
  const step = STEPS[studio.step];
  if (step === 'format') {
    const extra = plan.format.free ? ['width', 'height'] : plan.format.paper ? ['orientation', 'dpi'] : [];
    return ['format', ...extra, 'rows', 'frame', 'next'];
  }
  if (step === 'world') return ['landscape', 'seed', 'worlds', 'next'];
  if (step === 'moment') return ['years', 'season', 'time', 'next'];
  return ['create'];
}

// The list rows and card of the studio for the menu, `selectedIndex` the row the menu has selected:
// { title, items, keys (as [key, label id] pairs), plan }.
function studioModel(config, settings, studio, preview, archetype, selectedIndex = 0) {
  const tr = (key, params) => t(config, `menu.studio.${key}`, params);
  const plan = studioPlan(config, settings, studio);
  const step = STEPS[studio.step];
  const group = tr('step_group', { index: studio.step + 1, total: STEPS.length, name: tr(`steps.${step}`) });
  const running = Boolean(studio.job);
  const card = studioCard(config, settings, studio, plan, preview, archetype);
  const entryText = (field, value) => (studio.entry && studio.entry.field === field ? `${studio.entry.text}_` : value);
  const values = {
    format: formatName(config, plan.format.id),
    width: entryText('width', `${studio.free.width} px`),
    height: entryText('height', `${studio.free.height} px`),
    orientation: tr(`orientations.${studio.orientation}`),
    dpi: tr('dpi_value', { dpi: studio.dpi }),
    rows: tr('rows_value', { rows: studio.rows }),
    frame: tr(studio.frame ? 'frame_on' : 'frame_off'),
    landscape: landscapeName(config, studio.landscape),
    seed: entryText('seed', String(studio.seed)),
    worlds: tr('worlds_value', { count: studio.worlds }),
    years: yearsLabel(config, studio.years),
    season: seasonLabel(config, studio.season),
    time: tr(`times.${studio.time}`),
  };
  const items = stepActions(studio, plan).map((action) => {
    const text = { ...card, text: tr(`help.${action}`) };
    if (action === 'next') {
      const next = tr(`steps.${STEPS[studio.step + 1]}`);
      return { label: tr('next', { step: next }), action, group, hint: '►', hintColor: 'menu_value', detail: text.text, card: text };
    }
    if (action === 'create') {
      return { label: tr(running ? 'creating' : 'create'), action, group, tone: running ? 'muted' : undefined,
        hint: tr('files_value', { count: plan.images }), hintShort: `×${plan.images}`, hintColor: 'menu_value', detail: text.text,
        card: text };
    }
    const typing = studio.entry && studio.entry.field === action;
    return { label: tr(`labels.${action}`), action, group, hint: typing ? values[action] : `◄ ${values[action]} ►`,
      hintShort: values[action], hintColor: 'menu_value', detail: text.text, card: text };
  });
  const selected = items[Math.min(items.length - 1, Math.max(0, selectedIndex))];
  let keys;
  if (running) keys = [['Esc', 'stop']];
  else if (studio.entry) keys = [['0–9', 'type'], ['Enter', 'confirm'], ['Esc', 'back']];
  else if (step === 'create') keys = [['↑↓', 'choose'], ['Enter', 'create'], ['Esc', 'back']];
  else if (selected && ['seed', 'width', 'height'].includes(selected.action)) keys = [['←→', 'change'], ['Enter', 'type'], ['R', 'new_seed'], ['Esc', 'back']];
  else keys = [['↑↓', 'choose'], ['←→', 'change'], ['Enter', 'next'], ['R', 'new_seed'], ['Esc', 'back']];
  return { title: tr('title'), items, keys, plan };
}

// The card: the preview of the world under the choices made so far, and every choice in a row.
function studioCard(config, settings, studio, plan, preview, archetype) {
  const tr = (key, params) => t(config, `menu.studio.${key}`, params);
  // The world: its kind (the one the seed drew when any kind will do, once the preview knows it) and its seed.
  const kind = studio.landscape === 'auto' && archetype ? archetype : studio.landscape;
  const seeds = studioSeeds(studio);
  const world = [landscapeName(config, kind), seeds.length > 1
    ? tr('seed_range', { first: seeds[0], last: seeds[seeds.length - 1] })
    : t(config, 'menu.slot.seed', { seed: studio.seed })];
  const rows = [
    { label: tr('rows.format'), value: formatSummary(config, studio, plan) },
    { label: tr('rows.detail'), value: tr('cells_value', { columns: plan.cells.columns, rows: plan.cells.rows }) },
    { label: tr('rows.moment'), value: `${yearsLabel(config, studio.years)} ${DOT} ${seasonLabel(config, studio.season)} ${DOT} ${tr(`times.${studio.time}`)}` },
    { label: tr('rows.frame'), value: tr(studio.frame ? 'frame_on' : 'frame_off') },
    { label: tr('rows.files'), value: `${tr('files_value', { count: plan.images })} ${DOT} ${studioDestination(settings.outDir)}` },
  ];
  // The rows a run adds later (its progress, or the saved pictures with a heading and a last row for the rest).
  const reserveRows = rows.length + Math.max(2, SAVED_ROWS + 2);
  if (studio.job) {
    const progress = studioProgress(config, studio, plan, studio.job.progress);
    rows.push({ label: tr('rows.progress'), bar: progress.fraction, color: 'menu_bar_population' },
      { label: '', value: progress.text, color: 'menu_muted' });
  } else if (studio.result && studio.result.files.length) {
    const pictures = studio.result.files.filter((file) => file.endsWith('.png'));
    rows.push({ heading: tr('rows.saved') },
      ...pictures.slice(0, SAVED_ROWS).map((file) => ({ label: '', value: path.relative(getPicturesRoot(ROOT), file) || file })));
    if (pictures.length > SAVED_ROWS) rows.push({ label: '', value: tr('more_files', { count: pictures.length - SAVED_ROWS }), color: 'menu_muted' });
  }
  return {
    title: tr('card_title'),
    badge: { text: `${sizeLabel(plan.resolution)} px`, color: 'menu_value' },
    subtitle: world.join(` ${DOT} `),
    preview: preview && preview.cells ? preview : null,
    mapRows: settings.previewRows,
    mapNote: preview === null ? t(config, 'menu.scenario.no_preview') : tr('drawing'),
    mapCaption: `${seasonLabel(config, plan.previewSeason)} ${DOT} ${tr('cells_value', { columns: plan.cells.columns, rows: plan.cells.rows })}`,
    rows,
    reserveRows,
  };
}

// Change one choice with ←→ (direction 1 or -1). A new seed comes from `drawSeed`; ← on the seed steps back
// through the seeds rolled away.
function changeStudio(config, settings, studio, action, direction, drawSeed) {
  const cycle = (list, value) => list[((Math.max(0, list.indexOf(value)) + direction) % list.length + list.length) % list.length];
  if (action === 'format') studio.format = cycle(settings.formats.map((entry) => entry.id), studio.format);
  else if (action === 'orientation') studio.orientation = cycle(ORIENTATIONS, studio.orientation);
  else if (action === 'dpi') studio.dpi = cycle(settings.dpi, studio.dpi);
  else if (action === 'rows') studio.rows = cycle(settings.rows, studio.rows);
  else if (action === 'frame') studio.frame = !studio.frame;
  else if (action === 'landscape') studio.landscape = cycle(studioLandscapes(), studio.landscape);
  else if (action === 'years') studio.years = cycle(settings.years, studio.years);
  else if (action === 'season') studio.season = cycle(['auto', ...seasonOrder(config), 'all'], studio.season);
  else if (action === 'time') studio.time = cycle(TIMES, studio.time);
  else if (action === 'width' || action === 'height') {
    studio.free[action] = Math.max(settings.minPixels, Math.min(settings.maxPixels, studio.free[action] + direction * SIZE_STEP));
  } else if (action === 'worlds') studio.worlds = cycle(settings.worlds, studio.worlds);
  else if (action === 'seed') rollStudioSeed(settings, studio, direction, drawSeed);
}

// A new seed (→ or R), or back to the previous one (←).
function rollStudioSeed(settings, studio, direction, drawSeed) {
  if (direction < 0 && studio.seedHistory.length) {
    studio.seed = studio.seedHistory.pop();
    return;
  }
  studio.seedHistory.push(studio.seed);
  if (studio.seedHistory.length > 32) studio.seedHistory.shift();
  studio.seed = studioSeed(settings, drawSeed());
}

// Confirm a typed seed or size: null when accepted, else the message key of the problem.
function confirmStudioEntry(settings, studio) {
  const { field, text } = studio.entry;
  const value = Number(text);
  if (field === 'seed') {
    if (!text || !Number.isSafeInteger(value) || value < 1 || value > studioLastSeed(settings)) return 'invalid_seed';
    if (value !== studio.seed) studio.seedHistory.push(studio.seed);
    studio.seed = value;
  } else {
    if (!text || !Number.isInteger(value) || value < settings.minPixels || value > settings.maxPixels) return 'invalid_size';
    studio.free[field] = value;
  }
  studio.entry = null;
  return null;
}

module.exports = {
  STEPS, EXPORT_SCRIPT, changeStudio, confirmStudioEntry, createStudio, rollStudioSeed, runStudioExport, stepActions,
  studioExportArgs, studioLastSeed, studioModel, studioPlan, studioProgress, studioSeeds, studioSettings, studioWorldConfig,
};
