'use strict';
/*
Famine probe (DEVELOPMENT.md E342): what a colony saw and did, season by season, before it fell. Plays the scorecard's
own games (experiments/challenge_probe.js runEpisode) to the first Age end with a read-only tracker, one row a season:
food in store (ready, in sheaves, seed), mouths, births, deaths, the fields by what became of them, the hands by work,
the hunger of the couples who conceived, and every council lever as the player set it beside the value the council's
own rules would have given it. Measurement only.

Usage:
  node experiments/famine_probe.js --out <file> [--player policy:models/policy_best.json] [--seeds a,b] [--games 48] [--seedBase 2800001]
    [--ticks 40000] [--set path=value] [--workers 8]
  node experiments/famine_probe.js --report <file> [--seed <n>]   (the falls, or one world's seasons)
*/

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
const SAMPLE = 10;
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

// The work a dwarf is on, as one word.
function workOf(dwarf) {
  const job = dwarf.job;
  if (!job) return 'idle';
  if (job.type === 'task') return job.data && job.data.action ? `${job.task}:${job.data.action}` : job.task;
  if (job.type === 'gather') return `gather:${job.resource}`;
  return job.type;
}

// The fields by what stands on them now.
function fieldCensus(state, config, lib) {
  const settings = lib.agriculture.getAgricultureSettings(config);
  const layers = state.mapLayers;
  const reaping = lib.reaping.reapingSettings(config);
  const out = { all: 0, sown: 0, worn: 0, spare: 0, flooded: 0, unsown: 0, standing: 0, cut: 0 };
  for (const field of lib.agriculture.fields(state)) {
    const crop = field.crop;
    out.all += 1;
    if (crop.stage === 'ripe') {
      const left = reaping.enabled ? lib.reaping.standingParts(crop, reaping).length / reaping.hands : 1;
      out.standing += left;
      out.cut += 1 - left;
    } else if (crop.stage === 'stubble') out.cut += 1;
    if (crop.stage !== 'idle') out.sown += 1;
    else if (crop.resting) {
      if (layers && layers.fertility[field.y * layers.width + field.x] < settings.fallowBelow - 1e-6) out.worn += 1;
      else out.spare += 1;
    } else if (lib.flood.floodedAt(state, config, field.x, field.y)) out.flooded += 1;
    else out.unsown += 1;
  }
  return out;
}

// The colony's cumulative counters, read at each season's end.
function counters(state) {
  const stats = (state.agriculture && state.agriculture.stats) || {};
  const totals = (state.production && state.production.totals) || {};
  const book = (side) => ({ ...((totals[side] && totals[side].food) || {}) });
  return { births: num(state.birthsCount), deaths: { ...(state.deathsByCause || {}) }, stats: { ...stats }, made: book('produced'), used: book('used') };
}

const minus = (now, before) => Object.fromEntries(Object.keys(now).filter((key) => typeof now[key] === 'number')
  .map((key) => [key, Math.round((now[key] - num(before[key])) * 10) / 10]).filter(([, value]) => value !== 0));

function createTracker(lib) {
  const rows = [];
  let season = null;
  let start = null;
  let last = null;
  let samples = [];
  let couples = [];
  const seen = new Map();

  function sample(state, config) {
    const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
    const month = need * 800 / 12;
    const able = state.dwarves.filter((dwarf) => lib.stages.canWork(dwarf, config));
    const work = {};
    for (const dwarf of able) work[workOf(dwarf)] = num(work[workOf(dwarf)]) + 1;
    const ready = num(state.stockpile.food) + num(state.stockpile.provisions);
    const herds = (state.structures || []).filter((entry) => entry.type === 'farm' && entry.herd);
    return { tick: num(state.tick), pop: state.dwarves.length, able: able.length, need, readyMonths: month ? ready / month : 0,
      sheafMonths: month ? lib.threshing.sheavesOf(state) / month : 0, seed: num(state.agriculture && state.agriculture.seed),
      planned: ((state.agriculture && state.agriculture.planned) || []).length, reapPerHand: num(state.agriculture && state.agriculture.reapPerHand),
      fields: fieldCensus(state, config, lib), work, levy: lib.castes.levyActive(state, config) ? 1 : 0,
      hunger: mean(state.dwarves.map((dwarf) => num(dwarf.needs && dwarf.needs.hunger))) || 0,
      health: mean(state.dwarves.map((dwarf) => num(dwarf.state && dwarf.state.health))) || 0,
      providers: able.filter((dwarf) => dwarf.caste === 'providers').length,
      animals: herds.reduce((sum, farm) => sum + num(farm.herd.animals), 0), coins: num(state.trade && state.trade.coins),
      villages: (state.villages || []).length, storeYears: num(state.demography && state.demography.storeYears),
      capacity: num(state.demography && state.demography.capacity), climate: num(state.climate && state.climate.current && state.climate.current.index),
      omen: num(state.climate && state.climate.omen),
      set: { ...((state.levers && state.levers.values) || {}) }, council: { ...((state.councilLevers && state.councilLevers.values) || {}) },
      counters: counters(state) };
  }

  function close() {
    if (!last || !samples.length) return;
    const of = (key) => mean(samples.map((entry) => entry[key]));
    const levers = {};
    for (const name of Object.keys(last.council)) levers[name] = [mean(samples.map((s) => num(s.set[name]))), mean(samples.map((s) => num(s.council[name])))].map((v) => +v.toFixed(2));
    const work = {};
    for (const entry of samples) for (const [key, count] of Object.entries(entry.work)) work[key] = num(work[key]) + count / samples.length;
    rows.push({ season, tick: last.tick, pop: last.pop, able: +of('able').toFixed(1), providers: +of('providers').toFixed(1), need: +of('need').toFixed(3),
      ready: +last.readyMonths.toFixed(2), sheaves: +last.sheafMonths.toFixed(2), readyLow: +Math.min(...samples.map((s) => s.readyMonths)).toFixed(2),
      seed: Math.round(last.seed), seedLow: Math.round(Math.min(...samples.map((s) => s.seed))), planned: last.planned, reapPerHand: +last.reapPerHand.toFixed(3),
      fields: last.fields, levy: +of('levy').toFixed(2), hunger: +of('hunger').toFixed(2), health: +of('health').toFixed(2), animals: Math.round(last.animals),
      coins: Math.round(last.coins), villages: last.villages, capacity: +last.capacity.toFixed(2), climate: +last.climate.toFixed(2), omen: +last.omen.toFixed(2),
      levers, work: Object.fromEntries(Object.entries(work).filter(([, v]) => v >= 0.5).map(([k, v]) => [k, +v.toFixed(1)])),
      births: last.counters.births - start.births, deaths: minus(last.counters.deaths, start.deaths), stats: minus(last.counters.stats, start.stats),
      made: minus(last.counters.made, start.made), used: minus(last.counters.used, start.used), couples });
  }

  return { rows, finish: close, after(state, config, tick) {
    if (num(state.cycleStats && state.cycleStats.count)) return;
    const now = state.season && state.season.name;
    if (now !== season) {
      close();
      season = now;
      start = last ? last.counters : { births: 0, deaths: {}, stats: {}, made: {}, used: {} };
      samples = [];
      couples = [];
    }
    // The hunger of a couple that has just conceived: the mother's (with what the birth cost her), the partner's.
    for (const dwarf of state.dwarves) {
      const due = dwarf.pregnancy ? num(dwarf.pregnancy.dueTick) : 0;
      if (due && seen.get(dwarf.id) !== due) {
        seen.set(dwarf.id, due);
        const partner = state.dwarves.find((entry) => entry.id === dwarf.pregnancy.partnerId);
        couples.push([num(dwarf.needs && dwarf.needs.hunger), num(partner && partner.needs && partner.needs.hunger)].map((v) => +v.toFixed(2)));
      }
    }
    if (tick % SAMPLE === 0) { last = sample(state, config); samples.push(last); }
  } };
}

function library() {
  const sim = (file) => require(path.join(ROOT, 'src', 'simulation', file));
  return { agriculture: sim('land/agriculture'), reaping: sim('land/reaping'), threshing: sim('land/threshing'), flood: sim('land/flood_plain'),
    stages: sim('people/life_stages'), castes: sim('people/castes') };
}

function playGame({ task, options }) {
  const tracker = createTracker(library());
  const episode = require('./challenge_probe').runEpisode(task, { ...options, stopAtAge: true }, { after: tracker.after });
  tracker.finish();
  return { seed: task.seed, scenario: task.scenario, player: task.player, ageEndTick: episode.ageEndTick, extinctionTick: episode.extinctionTick, rows: tracker.rows };
}

// The first fall of a game and the run of empty seasons before it (the definitions of DEVELOPMENT.md E342).
function findFall(rows) {
  const store = (row) => row.ready + row.sheaves;
  for (let i = 1; i < rows.length; i += 1) {
    const before = rows.slice(Math.max(0, i - 8), i);
    const peak = Math.max(...before.map((row) => row.pop));
    if (rows[i].pop > peak / 3) continue;
    let onset = store(rows[i]) < 1 || (i > 0 && store(rows[i - 1]) < 1) ? i : null;
    if (onset !== null) {
      for (let k = i - 1; k >= 0; k -= 1) {
        if (store(rows[k]) < 1) onset = k;
        else if (!(k > 0 && store(rows[k - 1]) < 1)) break;
      }
    }
    return { at: i, peak, pop: rows[i].pop, onset };
  }
  return null;
}

function args(argv) {
  const options = { player: 'policy:models/policy_best.json', games: 48, seedBase: 2800001, ticks: 40000, workers: Math.min(8, os.cpus().length - 2), set: [], seeds: '' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    if (key === 'set') options.set.push(argv[i + 1]); else options[key] = argv[i + 1];
  }
  return options;
}

const yearOf = (row) => ((row.tick - 1) / 800).toFixed(1);

function printRows(rows) {
  console.log('  year season   pop able births dead | ready sheaf seed | fields sown worn spare unsown stand plan | levy hung hlth | family land prov winter (player/council)');
  for (const row of rows) {
    const f = row.fields;
    const dead = Object.values(row.deaths).reduce((a, b) => a + b, 0);
    const lever = (name) => (row.levers[name] || []).join('/');
    console.log(`  ${yearOf(row).padStart(4)} ${row.season.padEnd(6)} ${String(row.pop).padStart(5)} ${String(Math.round(row.able)).padStart(4)} ${String(row.births).padStart(5)} ${String(dead).padStart(5)} | `
      + `${row.ready.toFixed(1).padStart(5)} ${row.sheaves.toFixed(1).padStart(5)} ${String(row.seed).padStart(5)} | ${String(f.all).padStart(4)} ${String(f.sown).padStart(5)} ${String(f.worn).padStart(4)} `
      + `${String(f.spare).padStart(4)} ${String(f.unsown).padStart(5)} ${f.standing.toFixed(0).padStart(5)} ${String(row.planned).padStart(4)} | ${row.levy.toFixed(1)} ${row.hunger.toFixed(2)} ${row.health.toFixed(2)} | `
      + `${lever('family')} ${lever('land')} ${lever('providers')} ${lever('winter')}`);
  }
}

function report(options) {
  const data = JSON.parse(fs.readFileSync(options.report, 'utf8'));
  for (const game of data.games) {
    if (options.seed && Number(options.seed) !== game.seed) continue;
    const fall = findFall(game.rows);
    const peak = Math.max(...game.rows.map((row) => row.pop));
    const line = `${game.seed} ${game.scenario.padEnd(24)} age ${game.ageEndTick || '-'} extinct ${game.extinctionTick || '-'} peak ${peak} end ${game.rows[game.rows.length - 1].pop}`;
    console.log(fall ? `${line}  FALL year ${yearOf(game.rows[fall.at])}: ${fall.peak} -> ${fall.pop}, empty from ${fall.onset === null ? 'never' : yearOf(game.rows[fall.onset])}` : line);
    if (options.seed) printRows(game.rows);
    else if (fall) printRows(game.rows.slice(Math.max(0, (fall.onset === null ? fall.at : fall.onset) - 8), fall.at + 1));
  }
}

async function main() {
  const options = args(process.argv.slice(2));
  if (options.report) { report(options); return; }
  if (!options.out) throw new Error('--out is required');
  const { loadConfig } = require('../src/config');
  const { buildTasks } = require('./challenge_probe');
  const config = loadConfig();
  const popts = { ...require('./solidity_probe').probeOptions({ player: options.player, horizon: '20k', ticks: Number(options.ticks), games: Number(options.games),
    seedBase: Number(options.seedBase), set: options.set, workers: Number(options.workers) }, config) };
  const only = options.seeds ? new Set(options.seeds.split(',').map(Number)) : null;
  const tasks = buildTasks(popts, config).filter((task) => !only || only.has(task.seed));
  const games = new Array(tasks.length);
  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  const started = Date.now();
  let next = 0;
  const lane = async () => {
    while (next < tasks.length) {
      const index = next;
      next += 1;
      games[index] = await new Promise((resolve, reject) => {
        const worker = new Worker(__filename, { workerData: { famineProbe: true, task: tasks[index], options: popts } });
        worker.once('message', resolve);
        worker.once('error', reject);
      });
      // Each game is kept as it ends, so an interrupted run loses none of the finished ones.
      fs.appendFileSync(`${options.out}.part`, `${JSON.stringify(games[index])}\n`);
      const rows = games[index].rows;
      console.log(`[famine] ${tasks[index].seed} ${tasks[index].scenario} age=${games[index].ageEndTick} pop=${rows[rows.length - 1].pop} ${Math.round((Date.now() - started) / 1000)}s`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Number(options.workers), tasks.length) }, lane));
  fs.writeFileSync(options.out, `${JSON.stringify({ options, games })}\n`);
  fs.rmSync(`${options.out}.part`, { force: true });
}

module.exports = { createTracker, fieldCensus, findFall, library, playGame };

// The marker keeps another tool's worker that only reads this module from playing a game of its own.
if (!isMainThread && workerData && workerData.famineProbe) parentPort.postMessage(playGame(workerData));
else if (require.main === module) main().catch((error) => { console.error(error); process.exit(1); });
