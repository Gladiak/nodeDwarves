'use strict';

const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { createTerrain } = require('../state/terrain');
const { createSessionRandom, withSessionRandom } = require('../session/session_random');
const { buildPreviewMap, getPreviewSize } = require('../session/persistence');
const { buildRuntime, getTerminalSize } = require('../runtime');
const { autoAtlasSites, createWorldAtlas } = require('../modes/kingdoms/atlas');
const { buildExportConfig } = require('../render/map/map_export');
const { buildGridBase } = require('../render/map/grid');
const { getColorConfig } = require('../render/colors');
const { updateSeason } = require('../simulation/season');
const { mapBackground } = require('../render/map/cartography');
const { shrinkPreview } = require('../render/start_menu');

// The kinds of land a map studio preview tells apart when it shrinks the map: a block's most common kind is
// drawn, a river in the block first.
const STUDIO_KINDS = ['plain', 'fertile', 'food', 'pasture', 'steppe', 'marsh', 'forest', 'hill', 'stone', 'scarp',
  'mountain', 'lake', 'sea', 'river'];

// Describe the preview of a seed at the size a colony would be founded at (`worldSize`, { columns, rows }; the current
// terminal's by default), drawn `size` ({ width, height }; the save preview's by default): cache key and the inputs
// to draw it.
function describeScenarioPreview(config, seed, worldSize = getTerminalSize(config.display), size = getPreviewSize(config)) {
  const runtime = buildRuntime(config.display, worldSize);
  return { key: `${seed}:${runtime.gridWidth}x${runtime.gridHeight}:${size.width}x${size.height}`, seed, config, runtime,
    width: size.width, height: size.height };
}

// Describe the Seven Kingdoms world of a seed for the menu: its atlas (at the size of `atlasSize`, a saved
// world's own, or the config's), a `width` x `height` preview map and the hold sites (`locations`, else the
// suggested ones for `holds`). Pure: the same job always gives the same preview.
function describeKingdomsPreview(config, { seed, holds, locations = null, atlasSize = null, width = 120, height = 24 }) {
  const size = atlasSize ? `${atlasSize.width}x${atlasSize.height}:${atlasSize.gridWidth}x${atlasSize.gridHeight}` : 'config';
  const sites = locations ? locations.map(({ x, y }) => `${x},${y}`).join(';') : `auto${holds}`;
  return { key: `kingdoms:${seed}:${size}:${sites}:${width}x${height}`, kind: 'kingdoms', seed, holds, locations,
    atlasSize, config, width, height };
}

// Describe the map studio's preview: the world `seed` founds under a landscape's config (`config`) at the export's
// `columns` x `rows` cells, in the season of `tick`. Pure: the same job always gives the same preview.
function describeStudioPreview(config, { landscape, seed, columns, rows, tick }) {
  return { key: `studio:${landscape}:${seed}:${columns}x${rows}:${tick}`, kind: 'studio', seed, config,
    width: columns, height: rows, tick };
}

// A map studio preview: the export's own config and world (the terrain depends only on the seed, the config and
// the cells), drawn as the map draws it in that season, with each cell's kind of land and the world's archetype.
function computeStudioPreview(job) {
  const exportConfig = buildExportConfig(job.config, { width: job.width, height: job.height, seedOverride: job.seed });
  const runtime = buildRuntime(exportConfig.display, { columns: exportConfig.display.width, rows: exportConfig.display.height });
  const terrain = createTerrain(exportConfig, runtime, null);
  const state = { terrain, tick: job.tick, roads: null };
  updateSeason(state, exportConfig);
  const cells = buildGridBase(state, exportConfig, runtime, getColorConfig(exportConfig), '.');
  const kinds = terrain.types.map((row) => row.map((type) => Math.max(0, STUDIO_KINDS.indexOf(type))));
  return { cells, kinds, river: STUDIO_KINDS.indexOf('river'), width: runtime.gridWidth, height: runtime.gridHeight,
    background: mapBackground(exportConfig),
    archetype: terrain.relief && terrain.relief.archetype ? String(terrain.relief.archetype) : null };
}

// A Seven Kingdoms world preview: the preview map, the sites, the atlas size and, for a new world, the atlas
// itself, so the site picker opens without generating it again.
function computeKingdomsPreview(job) {
  const atlasConfig = job.atlasSize ? { ...job.config, kingdoms: { ...job.config.kingdoms,
    atlas: { ...job.config.kingdoms?.atlas, ...job.atlasSize } } } : job.config;
  const atlas = createWorldAtlas(atlasConfig, job.seed);
  const sites = job.locations || autoAtlasSites(atlas, job.holds) || [];
  return {
    map: buildPreviewMap({ terrain: atlas.terrain, structures: [] }, job.width, job.height),
    sites: sites.map(({ x, y }) => ({ x, y })), width: atlas.width, height: atlas.height,
    atlas: job.locations ? null : atlas,
  };
}

// A colony's terrain drawn as its map draws it at its founding (tick 1: the season, the glyph set, the cartography
// and the altitude belts of `config`), shrunk to at most `width` x `height` cells with its shape kept (E282).
function colonyPreview(terrain, config, runtime, width, height) {
  const state = { terrain, tick: 1, roads: null };
  updateSeason(state, config);
  const cells = buildGridBase(state, config, runtime, getColorConfig(config), '.');
  const kinds = terrain.types.map((row) => row.map((type) => Math.max(0, STUDIO_KINDS.indexOf(type))));
  return shrinkPreview({ cells, kinds, river: STUDIO_KINDS.indexOf('river'), width: runtime.gridWidth,
    height: runtime.gridHeight, background: mapBackground(config) }, width, height);
}

// The world a seed founds: the session's first draw is the terrain, so the same seed, config and grid
// give exactly the map the game starts on, drawn as the game draws it. Runs inside its own random stream;
// Math.random is restored.
function computeScenarioPreview(job) {
  if (job.kind === 'kingdoms') return computeKingdomsPreview(job);
  if (job.kind === 'studio') return computeStudioPreview(job);
  const runtime = structuredClone(job.runtime);
  const terrain = withSessionRandom(createSessionRandom(job.seed), () => createTerrain(job.config, runtime, null));
  return colonyPreview(terrain, job.config, job.runtime, job.width, job.height);
}

// Draw previews off the main thread; onReady(key, map) runs for each. Returns a stop function.
// Falls back to drawing them one per timer turn when a worker cannot start.
function startPreviewWorker(jobs, onReady) {
  if (!jobs.length) return () => {};
  const payload = jobs.map(({ key, kind, seed, holds, locations, atlasSize, config, runtime, width, height, tick }) => ({
    key, kind, seed, holds, locations, atlasSize, config, runtime, width, height, tick }));
  try {
    const worker = new Worker(path.join(__dirname, 'scenario_preview.js'), { workerData: { previewJobs: payload } });
    const waiting = new Set(payload.map((job) => job.key));
    let stopped = false;
    worker.on('message', (message) => {
      waiting.delete(message.key);
      if (!stopped) onReady(message.key, message.map);
    });
    // A worker that dies early leaves its remaining cards without a preview instead of surveying forever.
    worker.on('error', () => {});
    worker.on('exit', () => {
      if (!stopped) for (const key of waiting) onReady(key, null);
      waiting.clear();
    });
    worker.unref();
    return () => { stopped = true; worker.terminate(); };
  } catch (_) {
    let stopped = false;
    let timer;
    const next = (index) => {
      if (stopped || index >= payload.length) return;
      timer = setTimeout(() => {
        let map = null;
        try { map = computeScenarioPreview(payload[index]); } catch (_) { /* The card reports a missing preview. */ }
        onReady(payload[index].key, map);
        next(index + 1);
      }, 0);
      if (timer.unref) timer.unref();
    };
    next(0);
    return () => { stopped = true; clearTimeout(timer); };
  }
}

// Worker entry: draw each requested preview and post it back as soon as it is ready.
if (!isMainThread && workerData && Array.isArray(workerData.previewJobs)) {
  for (const job of workerData.previewJobs) {
    let map = null;
    try { map = computeScenarioPreview(job); } catch (_) { /* Report a missing preview. */ }
    parentPort.postMessage({ key: job.key, map });
  }
}

module.exports = {
  describeScenarioPreview, describeKingdomsPreview, describeStudioPreview, computeScenarioPreview, startPreviewWorker,
  colonyPreview,
};
