'use strict';

const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { createTerrain } = require('../state/terrain');
const { createSessionRandom, withSessionRandom } = require('../session/session_random');
const { buildPreviewMap, getPreviewSize } = require('../session/persistence');
const { buildRuntime, getTerminalSize } = require('../runtime');
const { autoAtlasSites, createWorldAtlas } = require('../modes/kingdoms/atlas');

// Describe the preview of a seed at the current terminal size: cache key and the inputs to draw it.
function describeScenarioPreview(config, seed) {
  const runtime = buildRuntime(config.display, getTerminalSize(config.display));
  const size = getPreviewSize(config);
  return { key: `${seed}:${runtime.gridWidth}x${runtime.gridHeight}`, seed, config, runtime, width: size.width, height: size.height };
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

// The world a seed founds: the session's first draw is the terrain, so the same seed, config and grid
// give exactly the map the game starts on. Runs inside its own random stream; Math.random is restored.
function computeScenarioPreview(job) {
  if (job.kind === 'kingdoms') return computeKingdomsPreview(job);
  const terrain = withSessionRandom(createSessionRandom(job.seed),
    () => createTerrain(job.config, structuredClone(job.runtime), null));
  return buildPreviewMap({ terrain, structures: [] }, job.width, job.height);
}

// Draw previews off the main thread; onReady(key, map) runs for each. Returns a stop function.
// Falls back to drawing them one per timer turn when a worker cannot start.
function startPreviewWorker(jobs, onReady) {
  if (!jobs.length) return () => {};
  const payload = jobs.map(({ key, kind, seed, holds, locations, atlasSize, config, runtime, width, height }) => ({
    key, kind, seed, holds, locations, atlasSize, config, runtime, width, height }));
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

module.exports = { describeScenarioPreview, describeKingdomsPreview, computeScenarioPreview, startPreviewWorker };
