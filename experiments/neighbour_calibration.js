#!/usr/bin/env node
'use strict';

// Calibration of the Seven Kingdoms' neighbours (LIFE_SIM.md 5.8): the abstract kingdoms of a realm world are
// measured against the full holds of the same sites.
//   record   plays the reduced worlds of `kingdoms_eval` (12 seeds at 8,000 ticks, the scenarios in turn, sites in
//            order) with seven full holds and samples every hold every 100 ticks: population, the four traded
//            stores, all food in store, food and water need and supply per tick, and its site's land
//            (.cache/neighbour_calibration_holds.json, git-ignored; about 20 minutes to record)
//   compare  plays the same worlds as realm worlds (hold 1 a full colony, the six others neighbours) and judges
//            each neighbour's population and months of food against the bands of the full hold on its site
//            (debug/neighbour_calibration_latest.json)
// Each world on a worker thread of its own (`--workers`, auto from the chip); read-only on the game.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isMainThread, workerData } = require('node:worker_threads');
const { parseArgs } = require('node:util');

const ROOT = path.resolve(__dirname, '..');
const DEBUG = path.join(ROOT, 'debug');
const HOLDS_FILE = path.join(__dirname, '..', '.cache', 'neighbour_calibration_holds.json');
const LATEST_FILE = path.join(DEBUG, 'neighbour_calibration_latest.json');

function deriveSeed(...parts) {
  return parseInt(crypto.createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 8), 16);
}

// The reduced worlds of the World map evaluation: the same seeds and scenarios (`kingdoms_eval.js` splitWorlds).
function reducedWorlds(config, count) {
  const scenarios = config.kingdoms.evaluation.scenarios;
  return Array.from({ length: count }, (_, index) => ({
    seed: deriveSeed('kingdoms-eval', 'fixed', 'v1', index), scenario: scenarios[index % scenarios.length],
  }));
}

function worldConfig(config, realm) {
  return { ...config, kingdoms: { ...config.kingdoms, enabled: true,
    executor: { ...config.kingdoms.executor, mode: 'serial' },
    realm: { ...config.kingdoms.realm, enabled: realm } } };
}

// One world played to `ticks`, every hold sampled every `every` ticks.
function playWorld(config, job) {
  const { advanceWorld, createWorld } = require('../src/modes/kingdoms/world');
  const { autoAtlasSites, createWorldAtlas } = require('../src/modes/kingdoms/atlas');
  const { siteLand } = require('../src/modes/kingdoms/neighbour');
  const hold = require('../src/modes/kingdoms/hold');
  const settings = worldConfig(config, job.realm);
  const atlas = createWorldAtlas(settings, job.seed);
  const locations = autoAtlasSites(atlas, settings.kingdoms.atlas.holds);
  const world = createWorld(settings, { seed: job.seed, controller: job.controller, preset: 'atlas', scenario: job.scenario,
    locations, kind: job.realm ? 'realm' : 'colonies' });
  const holds = world.kingdoms.map((kingdom) => ({ id: kingdom.id, name: kingdom.name,
    neighbour: Boolean(kingdom.neighbour), land: siteLand(world.plan.atlas, kingdom.bounds), samples: [] }));
  const started = Date.now();
  while (world.tick < job.ticks) {
    advanceWorld(world, Math.min(job.every, job.ticks - world.tick));
    world.kingdoms.forEach((kingdom, index) => {
      const facts = (good) => hold.holdReserveFacts(kingdom, good);
      const vitals = hold.holdVitals(kingdom);
      const stocks = hold.holdStocks(kingdom);
      holds[index].samples.push({ tick: world.tick, population: hold.holdPopulation(kingdom),
        stocks: Object.fromEntries(hold.GOODS.map((good) => [good, Math.round(stocks[good] * 10) / 10])),
        foodStore: Math.round(hold.holdFoodStore(kingdom) * 10) / 10,
        need: { food: facts('food').need, water: facts('water').need },
        foodMonths: vitals.foodMonths, waterMonths: vitals.waterMonths });
    });
  }
  return { seed: job.seed, scenario: job.scenario, ticks: world.tick, seconds: (Date.now() - started) / 1000,
    trades: world.market?.totals.trades || 0, holds };
}

// Quantiles of a list.
function quantile(list, q) {
  const sorted = list.slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(sorted.length - 1, low + 1)] - sorted[low]) * (at - low);
}

// The judgement of one neighbour against the full hold of its site: over the samples after the first year,
// the share of samples whose population lies within [0.5, 2] times the full hold's, and whose months of food
// lie within the full hold's own 10th-90th percentile band (widened by one month); both shares at least 0.7.
function judge(full, abstract) {
  const start = 800;
  const pairs = full.samples.map((sample, index) => [sample, abstract.samples[index]])
    .filter(([sample, other]) => other && sample.tick >= start);
  const months = full.samples.filter(({ tick }) => tick >= start).map(({ foodMonths }) => foodMonths).filter(Number.isFinite);
  const band = [Math.max(0, quantile(months, 0.1) - 1), quantile(months, 0.9) + 1];
  const popOk = pairs.filter(([a, b]) => a.population === 0 ? b.population === 0
    : b.population >= 0.5 * a.population && b.population <= 2 * a.population).length / Math.max(1, pairs.length);
  const foodOk = pairs.filter(([, b]) => Number.isFinite(b.foodMonths) && b.foodMonths >= band[0] && b.foodMonths <= band[1])
    .length / Math.max(1, pairs.length);
  const last = pairs[pairs.length - 1] || [];
  return { name: full.name, land: full.land, populationShare: popOk, foodShare: foodOk, foodBand: band,
    final: { full: last[0]?.population ?? null, neighbour: last[1]?.population ?? null },
    passed: popOk >= 0.7 && foodOk >= 0.7 };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    worlds: { type: 'string', default: '12' }, ticks: { type: 'string', default: '8000' },
    every: { type: 'string', default: '100' }, workers: { type: 'string', default: 'auto' },
    controller: { type: 'string', default: 'policy' }, config: { type: 'string' },
  } });
  const command = positionals[0];
  if (!['record', 'compare'].includes(command)) throw new Error('usage: neighbour_calibration.js record|compare [--worlds 12] [--ticks 8000]');
  const { loadConfig } = require('../src/config');
  const config = loadConfig(values.config);
  const { resolvePoolWorkers, runWorkerPool } = require('../scripts/tools/worker_pool');
  const worlds = reducedWorlds(config, Number(values.worlds));
  const jobs = worlds.map((world) => ({ ...world, ticks: Number(values.ticks), every: Number(values.every),
    controller: values.controller, realm: command === 'compare' }));
  const started = Date.now();
  const results = await runWorkerPool(__filename, jobs, { workers: resolvePoolWorkers(values.workers), fresh: true,
    workerData: { configFile: values.config || null },
    onResult: (result, index) => process.stdout.write(`[calibration] ${command} world ${index + 1}/${jobs.length} seed ${result.seed} `
      + `${result.scenario}: ${result.holds.map(({ samples }) => samples[samples.length - 1]?.population ?? 0).join(' ')} `
      + `(${result.seconds.toFixed(0)} s)\n`) });
  fs.mkdirSync(DEBUG, { recursive: true });
  if (command === 'record') {
    fs.writeFileSync(HOLDS_FILE, `${JSON.stringify({ ticks: Number(values.ticks), every: Number(values.every),
      controller: values.controller, seconds: (Date.now() - started) / 1000, worlds: results })}\n`);
    process.stdout.write(`[calibration] recorded -> ${path.relative(ROOT, HOLDS_FILE)}\n`);
    return;
  }
  const recorded = JSON.parse(fs.readFileSync(HOLDS_FILE, 'utf8'));
  const report = results.map((result, index) => {
    const full = recorded.worlds[index];
    if (!full || full.seed !== result.seed) throw new Error('the recorded holds do not match these worlds: record again');
    return { seed: result.seed, scenario: result.scenario, neighbours: result.holds.map((holdResult, holdIndex) =>
      (holdResult.neighbour ? judge(full.holds[holdIndex], holdResult) : null)).filter(Boolean) };
  });
  const all = report.flatMap(({ neighbours }) => neighbours);
  const summary = { neighbours: all.length, passed: all.filter(({ passed }) => passed).length,
    populationShare: all.reduce((sum, item) => sum + item.populationShare, 0) / Math.max(1, all.length),
    foodShare: all.reduce((sum, item) => sum + item.foodShare, 0) / Math.max(1, all.length) };
  fs.writeFileSync(LATEST_FILE, `${JSON.stringify({ summary, worlds: report }, null, 1)}\n`);
  process.stdout.write(`[calibration] ${summary.passed}/${summary.neighbours} neighbours inside the full holds' bands `
    + `(population ${summary.populationShare.toFixed(2)}, food ${summary.foodShare.toFixed(2)}) -> ${path.relative(ROOT, LATEST_FILE)}\n`);
}

if (!isMainThread) {
  const { serveWorkerJobs } = require('../scripts/tools/worker_pool');
  const { loadConfig } = require('../src/config');
  const config = loadConfig(workerData?.data?.configFile || undefined);
  serveWorkerJobs((job) => playWorld(config, job));
} else if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exit(1);
  });
}

module.exports = { judge, reducedWorlds };
