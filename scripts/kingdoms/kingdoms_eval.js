#!/usr/bin/env node
'use strict';

// Seven Kingdoms evaluation and gate (`npm run kingdoms:eval`, blueprint 11): a candidate game (the current game
// under another full config, --candidate-config, and/or the candidate's holds run by the Classic champion,
// --domestic policy) plays the same worlds as the current game: seven auto-placed holds, the rules foreign
// council, the World map scenarios in turn (`kingdoms.evaluation.scenarios`), each world twice (sites in order and
// mirrored, so no hold keeps its role). Every 100 ticks from 100 to the limit it samples the gate metric (v3: a
// hold scores 1 when alive with three months of food and two of water in store, `kingdoms.evaluation.gate`, see
// gate_metric.js) and counts extinct holds, famine holds (alive with under a quarter month of food for three
// samples in a row, famine v1) and avoidable deaths per 100 dwarf-years. The world (its two replicas averaged)
// is the unit: paired differences with a seeded bootstrap 95% interval.
//   --split reduced  12 fixed worlds at 8,000 ticks (the first look, blueprint 11 step 1)
//   --split gate     48 fixed and 48 fresh worlds (seeds drawn from the candidate's hash) at 20,000 ticks
//                    (about 43 hours on 11 processes; --ticks and --worlds give a shorter confirmation, E177)
// The gate passes when on each split the gate metric's gain has its lower bound above zero (no minimum gain since
// E179), no world has an extinction or famine the incumbent's world has not, and the upper bound of the
// avoidable-death difference stays within `maxAvoidableDeathRise` per 100 dwarf-years. A passing config change is
// adopted in config.json by hand. Incumbent results are cached in .cache/kingdoms_eval/ by engine, config and
// world, each one as soon as its job ends. The conditions are fixed when the run starts: every job carries the
// gate rule, the config's hash and the code's (engine and this script), and a job whose files changed since then
// stops the run instead of mixing them; the report records them.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');
const { loadConfig } = require('../../src/config');
const { checkNodeVersion, nodeMajor } = require('../ai/hardware');

const ROOT = path.resolve(__dirname, '..', '..');
const CACHE = path.join(ROOT, '.cache', 'kingdoms_eval');

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function deriveSeed(...parts) {
  return parseInt(sha(parts.join(':')).slice(0, 8), 16);
}

// The code of one evaluation: the engine (app.js and src/) and this script.
function codeIdentity() {
  const { getEngineFingerprint } = require('../../src/session/persistence');
  return { engine: getEngineFingerprint(), evaluator: sha(fs.readFileSync(__filename)) };
}

// A job runs only on the config and code the run started with (`job.expect`, set by the coordinator).
function checkJobConditions(job, config) {
  if (!job.expect) return;
  const code = codeIdentity();
  const found = { configHash: sha(JSON.stringify(config)), engine: code.engine, evaluator: code.evaluator };
  const changed = Object.keys(found).filter((key) => found[key] !== job.expect[key]);
  if (changed.length) throw new Error(`conditions changed since the evaluation started (${changed.join(', ')}): rerun it`);
}

// One world played to the limit: the samples and the outcome (child process side).
function playJob(job) {
  const config = loadConfig(job.config);
  checkJobConditions(job, config);
  const { checkGate, gateScore, gateSettings } = require('../../src/modes/kingdoms/gate_metric');
  // The gate is the evaluation config's, also when the candidate plays under another config (--candidate-config);
  // a rule handed over must be complete.
  const gateRule = job.gate ? checkGate(job.gate) : gateSettings(config);
  const { advanceWorld, createWorld } = require('../../src/modes/kingdoms/world');
  const { autoAtlasSites, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
  const { collectVitals } = require('../../src/telemetry/vitals');
  const settings = { ...config, kingdoms: { ...config.kingdoms, enabled: true,
    executor: { ...config.kingdoms.executor, mode: 'serial' } } };
  const locations = autoAtlasSites(createWorldAtlas(settings, job.seed), settings.kingdoms.atlas.holds);
  if (!locations) throw new Error(`no room on seed ${job.seed}`);
  const world = createWorld(settings, { seed: job.seed, controller: job.domestic || 'council', preset: 'atlas', scenario: job.scenario,
    locations: job.mirrored ? locations.slice().reverse() : locations });
  const holdGate = world.kingdoms.map(() => 0);
  const every = job.sampleEvery;
  const gate = [];
  let dwarfYears = 0;
  const lowFood = new Map();
  const famine = new Set();
  const yearTicks = collectVitals(world.kingdoms[0].session.state, world.kingdoms[0].session.config).yearTicks;
  while (world.tick < job.ticks) {
    advanceWorld(world, Math.min(every - (world.tick % every), job.ticks - world.tick));
    if (world.tick % every) break;
    const scores = world.kingdoms.map((kingdom) => gateScore(kingdom, gateRule));
    scores.forEach((score, index) => { holdGate[index] += score; });
    gate.push(scores.reduce((sum, score) => sum + score, 0) / world.kingdoms.length);
    for (const kingdom of world.kingdoms) {
      const { state } = kingdom.session;
      dwarfYears += state.dwarves.length * every / yearTicks;
      if (!state.dwarves.length) continue;
      const vitals = collectVitals(state, kingdom.session.config);
      const streak = vitals.foodMonths !== null && vitals.foodMonths < 0.25 ? (lowFood.get(kingdom.id) || 0) + 1 : 0;
      lowFood.set(kingdom.id, streak);
      if (streak >= 3) famine.add(kingdom.id);
    }
    if (world.kingdoms.every(({ session }) => !session.state.dwarves.length)) break;
  }
  const deaths = world.kingdoms.reduce((sum, kingdom) =>
    sum + collectVitals(kingdom.session.state, kingdom.session.config).avoidableDeaths, 0);
  const market = world.market;
  return {
    gate: gate.reduce((sum, value) => sum + value, 0) / Math.max(1, gate.length),
    samples: gate.length,
    holdGate: holdGate.map((sum) => sum / Math.max(1, gate.length)),
    extinct: world.kingdoms.filter(({ session }) => !session.state.dwarves.length).length,
    famine: famine.size,
    avoidablePer100: dwarfYears > 0 ? (100 * deaths) / dwarfYears : 0,
    population: world.kingdoms.reduce((sum, { session }) => sum + session.state.dwarves.length, 0),
    trades: market.totals.trades,
    pacts: market.diplomacy?.totals.pacts ?? 0,
    aid: market.diplomacy?.totals.aidDelivered ?? 0,
    contests: market.diplomacy?.totals.contests ?? 0,
    rejected: market.diplomacy ? Object.values(market.diplomacy.totals.rejected).reduce((sum, count) => sum + count, 0) : 0,
  };
}

// Run jobs on child processes, `workers` at a time, results in job order; `onResult(index, result)` as each ends.
function runJobs(jobs, workers, label, onResult = () => {}) {
  return new Promise((resolve, reject) => {
    const results = new Array(jobs.length);
    let next = 0;
    let running = 0;
    let done = 0;
    const launch = () => {
      if (next >= jobs.length) {
        if (running === 0) resolve(results);
        return;
      }
      const index = next;
      next += 1;
      running += 1;
      const child = spawn(process.execPath, [__filename, '--job', JSON.stringify(jobs[index])], { cwd: ROOT,
        stdio: ['ignore', 'pipe', 'inherit'] });
      let output = '';
      child.stdout.on('data', (chunk) => { output += chunk; });
      child.on('exit', (code) => {
        running -= 1;
        if (code !== 0) {
          reject(new Error(`job ${index} failed`));
          return;
        }
        results[index] = JSON.parse(output.trim().split('\n').at(-1));
        onResult(index, results[index]);
        done += 1;
        process.stdout.write(`[kingdoms:eval] ${label} ${done}/${jobs.length}\r`);
        launch();
      });
    };
    for (let index = 0; index < Math.min(workers, jobs.length); index += 1) launch();
    if (!jobs.length) resolve(results);
  });
}

// Incumbent results come from the cache when the engine, config and world are the same.
function cacheKey(job, engine, configHash) {
  return sha(JSON.stringify({ engine, configHash, node: nodeMajor(), job: { ...job, config: undefined,
    policyHash: job.policyHash || 'rules', policy: undefined, expect: undefined } }));
}

async function playAll(jobs, workers, label, engine, configHash) {
  fs.mkdirSync(CACHE, { recursive: true });
  const keys = jobs.map((job) => cacheKey(job, engine, configHash));
  const missing = jobs.map((job, index) => index).filter((index) => !fs.existsSync(path.join(CACHE, `${keys[index]}.json`)));
  // Each result is cached when its job ends, so an interrupted run keeps the worlds already played.
  await runJobs(missing.map((index) => jobs[index]), workers, label, (position, result) =>
    fs.writeFileSync(path.join(CACHE, `${keys[missing[position]]}.json`), JSON.stringify(result)));
  return keys.map((key) => JSON.parse(fs.readFileSync(path.join(CACHE, `${key}.json`), 'utf8')));
}

// Seeded bootstrap 95% interval of the mean of `values`.
function bootstrap(values, draws, seed) {
  const mean = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const means = [];
  for (let draw = 0; draw < draws; draw += 1) {
    means.push(mean(values.map(() => values[Math.floor(random() * values.length)])));
  }
  means.sort((a, b) => a - b);
  return { mean: mean(values), low: means[Math.floor(draws * 0.025)], high: means[Math.ceil(draws * 0.975) - 1] };
}

// Paired comparison of one split: per world, both replicas averaged.
function compareSplit(worlds, candidate, incumbent, settings, seed) {
  const perWorld = worlds.map((world, index) => {
    const pick = (results, replica) => results[index * 2 + replica];
    const average = (results, key) => (pick(results, 0)[key] + pick(results, 1)[key]) / 2;
    return {
      ...world,
      gate: { candidate: average(candidate, 'gate'), incumbent: average(incumbent, 'gate') },
      newExtinction: [0, 1].some((replica) => pick(candidate, replica).extinct > pick(incumbent, replica).extinct),
      newFamine: [0, 1].some((replica) => pick(candidate, replica).famine > pick(incumbent, replica).famine),
      avoidable: { candidate: average(candidate, 'avoidablePer100'), incumbent: average(incumbent, 'avoidablePer100') },
      population: { candidate: average(candidate, 'population'), incumbent: average(incumbent, 'population') },
      trades: { candidate: average(candidate, 'trades'), incumbent: average(incumbent, 'trades') },
      diplomacy: { candidate: ['pacts', 'aid', 'contests', 'rejected'].map((key) => average(candidate, key)),
        incumbent: ['pacts', 'aid', 'contests', 'rejected'].map((key) => average(incumbent, key)) },
    };
  });
  const gate = bootstrap(perWorld.map((world) => 100 * (world.gate.candidate - world.gate.incumbent)), settings.bootstrap, seed);
  const deaths = bootstrap(perWorld.map((world) => world.avoidable.candidate - world.avoidable.incumbent), settings.bootstrap, seed + 1);
  const newExtinctions = perWorld.filter((world) => world.newExtinction).length;
  const newFamines = perWorld.filter((world) => world.newFamine).length;
  const reasons = [];
  if (!(gate.low > 0)) reasons.push(`gate lower bound ${gate.low.toFixed(2)} not above 0`);
  if (newExtinctions) reasons.push(`${newExtinctions} worlds with a new extinction`);
  if (newFamines) reasons.push(`${newFamines} worlds with a new famine`);
  if (deaths.high > settings.maxAvoidableDeathRise) {
    reasons.push(`avoidable deaths upper bound +${deaths.high.toFixed(3)} > ${settings.maxAvoidableDeathRise}`);
  }
  const mean = (key, side) => perWorld.reduce((sum, world) => sum + world[key][side], 0) / perWorld.length;
  return {
    worlds: perWorld.length, gate, deaths, newExtinctions, newFamines, passed: reasons.length === 0, reasons,
    means: { gate: { candidate: mean('gate', 'candidate'), incumbent: mean('gate', 'incumbent') },
      population: { candidate: mean('population', 'candidate'), incumbent: mean('population', 'incumbent') },
      trades: { candidate: mean('trades', 'candidate'), incumbent: mean('trades', 'incumbent') } },
    perWorld,
  };
}

function splitWorlds(name, count, scenarios, salt) {
  return Array.from({ length: count }, (_, index) => ({
    split: name, seed: deriveSeed('kingdoms-eval', name, salt, index), scenario: scenarios[index % scenarios.length],
  }));
}

async function main() {
  checkNodeVersion();
  const { values } = parseArgs({ options: {
    job: { type: 'string' },
    split: { type: 'string', default: 'reduced' }, ticks: { type: 'string' }, worlds: { type: 'string' },
    workers: { type: 'string', default: 'auto' }, config: { type: 'string' }, out: { type: 'string' },
    'candidate-config': { type: 'string' },
    domestic: { type: 'string', default: 'council' },
  } });
  if (values.job) {
    process.stdout.write(`${JSON.stringify(playJob(JSON.parse(values.job)))}\n`);
    return;
  }
  const candidateConfigFile = values['candidate-config'] ? path.resolve(values['candidate-config']) : null;
  if (!['council', 'policy'].includes(values.domestic)) throw new Error('--domestic is council or policy.');
  const domesticPolicy = values.domestic === 'policy';
  if (!candidateConfigFile && !domesticPolicy) throw new Error('Provide --candidate-config <file> or --domestic policy.');
  const config = loadConfig(values.config);
  const settings = config.kingdoms.evaluation;
  const { gateSettings } = require('../../src/modes/kingdoms/gate_metric');
  const gate = gateSettings(config);
  const candidateConfig = candidateConfigFile ? loadConfig(candidateConfigFile) : null;
  const scenarios = settings.scenarios;
  const reduced = values.split === 'reduced';
  const ticks = Number(values.ticks || (reduced ? 8000 : settings.ticks));
  const splits = reduced
    ? [['reduced', splitWorlds('fixed', Number(values.worlds || settings.reducedWorlds), scenarios, 'v1')]]
    : [['fixed', splitWorlds('fixed', Number(values.worlds || settings.fixedSeeds), scenarios, 'v1')],
      ['fresh', splitWorlds('fresh', Number(values.worlds || settings.freshSeeds), scenarios,
        sha(JSON.stringify({ candidateConfig, domestic: values.domestic })))]];
  const workers = values.workers === 'auto' ? Math.max(1, os.availableParallelism() - 1) : Number(values.workers);
  const code = codeIdentity();
  const engine = code.engine;
  const configHash = sha(JSON.stringify(config));
  const configFile = values.config ? path.resolve(values.config) : undefined;
  const candidateHash = candidateConfig ? sha(JSON.stringify(candidateConfig)) : configHash;
  const report = { node: process.version, ticks, candidateConfig: candidateConfigFile || undefined,
    conditions: { gate, evaluation: { ...settings, gate: undefined }, config: configFile || 'config.json', configHash,
      candidateConfigHash: candidateHash, ...code }, splits: {} };
  // The candidate's domestic controller: the council, or the Classic champion named by its file's hash.
  const domestic = domesticPolicy ? { domestic: 'policy', domesticHash: sha(fs.readFileSync(path.resolve(ROOT,
    (candidateConfig || config).ai.runtime.policyPath))) } : {};
  if (domesticPolicy) report.domestic = domestic;
  for (const [name, worlds] of splits) {
    const jobsFor = (file, hash, extra = {}) => worlds.flatMap((world) => [false, true].map((mirrored) => ({
      seed: world.seed, scenario: world.scenario, mirrored, ticks, sampleEvery: settings.sampleEveryTicks,
      gate, config: file, expect: { configHash: hash, ...code }, ...extra })));
    const incumbent = await playAll(jobsFor(configFile, configHash), workers, `${name} incumbent`, engine, configHash);
    const candidate = await playAll(jobsFor(candidateConfigFile || configFile, candidateHash, domestic), workers,
      `${name} candidate`, engine, candidateHash);
    report.splits[name] = compareSplit(worlds, candidate, incumbent, settings, deriveSeed('bootstrap', name));
    const split = report.splits[name];
    process.stdout.write(`\n[kingdoms:eval] ${name}: gate ${split.means.gate.candidate.toFixed(3)} vs ${split.means.gate.incumbent.toFixed(3)}`
      + ` (${split.gate.mean >= 0 ? '+' : ''}${split.gate.mean.toFixed(2)} points, 95% ${split.gate.low.toFixed(2)}..${split.gate.high.toFixed(2)}),`
      + ` avoidable deaths ${split.deaths.mean >= 0 ? '+' : ''}${split.deaths.mean.toFixed(3)} (high ${split.deaths.high.toFixed(3)}),`
      + ` new extinctions ${split.newExtinctions}, new famines ${split.newFamines}: ${split.passed ? 'PASS' : `FAIL (${split.reasons.join('; ')})`}\n`);
  }
  report.passed = !reduced && Object.values(report.splits).every(({ passed }) => passed);
  const out = values.out || path.join(ROOT, 'debug', 'kingdoms_eval_latest.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`[kingdoms:eval] ${reduced ? 'reduced look (no verdict)' : report.passed ? 'GATE PASSED' : 'GATE FAILED'} -> ${out}\n`);
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
