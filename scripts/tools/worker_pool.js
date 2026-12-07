'use strict';

// Shared worker-thread pool for the measurement and test tools (headless benchmark, simulation fingerprint,
// map realism probe): independent jobs (one seeded game, one map) run on several cores at once and come back
// in job order, so reports are the same as a serial run's whatever the number of workers.
//
//   main thread:  const results = await runWorkerPool(__filename, jobs, { workers, fresh, onResult });
//   worker side:  if (!isMainThread) serveWorkerJobs((job) => result);
//
// `fresh` gives every job a worker of its own (a new module state, as a serial run starting that seed in a new
// process): use it for simulations, whose games last seconds. Without it a few workers stay up and take jobs one
// after another, for many short pure jobs (map measurements). The worker count `auto` is the evaluation count
// of scripts/ai/hardware.js (ai.training.recipe.autoWorkers): speed only, never results.

const path = require('path');
const { Worker, parentPort } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..', '..');

// Worker count for a `--workers` value: a positive integer as given, `auto` (or nothing) from the chip.
function resolvePoolWorkers(value) {
  if (value !== undefined && value !== null && value !== 'auto') {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) throw new Error(`--workers must be a positive integer or "auto" (got ${value})`);
    return count;
  }
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const { resolveWorkers } = require(path.join(ROOT, 'scripts', 'ai', 'hardware'));
  const recipe = loadConfig().ai.training.recipe;
  return resolveWorkers('auto', 'evaluation', recipe.autoWorkers);
}

// Run `jobs` on worker threads of `file` (which calls serveWorkerJobs when it is not the main thread), at
// most `workers` at once; resolves with the results in job order, rejects on the first failure.
function runWorkerPool(file, jobs, { workers = 1, fresh = false, onResult = null, workerData = null } = {}) {
  const results = new Array(jobs.length);
  const count = Math.max(1, Math.min(workers, jobs.length));
  let next = 0;
  let done = 0;
  return new Promise((resolve, reject) => {
    if (jobs.length === 0) { resolve(results); return; }
    const live = new Set();
    let failed = false;
    const fail = (error) => {
      if (failed) return;
      failed = true;
      for (const worker of live) worker.terminate();
      reject(error);
    };
    const startWorker = () => {
      const worker = new Worker(file, { workerData: { poolWorker: true, data: workerData } });
      live.add(worker);
      let current = null;
      const feed = () => {
        if (failed) return;
        if (next >= jobs.length || (fresh && current !== null)) { current = null; worker.postMessage({ stop: true }); return; }
        current = next;
        next += 1;
        worker.postMessage({ index: current, job: jobs[current] });
      };
      worker.on('message', (message) => {
        if (message.error) { fail(new Error(`job ${message.index}: ${message.error}`)); return; }
        results[message.index] = message.result;
        done += 1;
        if (onResult) onResult(message.result, message.index, done, jobs.length);
        feed();
      });
      worker.once('error', fail);
      worker.once('exit', (code) => {
        live.delete(worker);
        if (failed) return;
        if (current !== null) { fail(new Error(`worker exited with code ${code} during job ${current}`)); return; }
        if (next < jobs.length) { startWorker(); return; }
        if (live.size === 0) resolve(results);
      });
      feed();
    };
    for (let i = 0; i < count; i += 1) startWorker();
  });
}

// Worker side: answer every job message with handler(job) (sync or async) until told to stop.
function serveWorkerJobs(handler) {
  parentPort.on('message', async (message) => {
    if (message.stop) { parentPort.close(); return; }
    try {
      const result = await handler(message.job);
      parentPort.postMessage({ index: message.index, result });
    } catch (error) {
      parentPort.postMessage({ index: message.index, error: error && error.stack ? error.stack : String(error) });
    }
  });
}

module.exports = { resolvePoolWorkers, runWorkerPool, serveWorkerJobs };
