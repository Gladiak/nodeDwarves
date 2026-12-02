'use strict';

const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { createTerrain } = require('../state/terrain');
const { createSessionRandom, withSessionRandom } = require('../session_random');
const { buildPreviewMap, getPreviewSize } = require('../persistence');
const { buildRuntime, getTerminalSize } = require('../runtime');

// Describe the preview of a seed at the current terminal size: cache key and the inputs to draw it.
function describeScenarioPreview(config, seed) {
  const runtime = buildRuntime(config.display, getTerminalSize(config.display));
  const size = getPreviewSize(config);
  return { key: `${seed}:${runtime.gridWidth}x${runtime.gridHeight}`, seed, config, runtime, width: size.width, height: size.height };
}

// The world a seed founds: the session's first draw is the terrain, so the same seed, config and grid
// give exactly the map the game starts on. Runs inside its own random stream; Math.random is restored.
function computeScenarioPreview(job) {
  const terrain = withSessionRandom(createSessionRandom(job.seed),
    () => createTerrain(job.config, structuredClone(job.runtime), null));
  return buildPreviewMap({ terrain, structures: [] }, job.width, job.height);
}

// Draw previews off the main thread; onReady(key, map) runs for each. Returns a stop function.
// Falls back to drawing them one per timer turn when a worker cannot start.
function startPreviewWorker(jobs, onReady) {
  if (!jobs.length) return () => {};
  const payload = jobs.map(({ key, seed, config, runtime, width, height }) => ({ key, seed, config, runtime, width, height }));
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

module.exports = { describeScenarioPreview, computeScenarioPreview, startPreviewWorker };
