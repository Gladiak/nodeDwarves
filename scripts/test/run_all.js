#!/usr/bin/env node
'use strict';

// `npm test`: runs every contract suite as its own Node process, several at once, and reports each when it
// ends. The suites are independent (each writes only under its own temporary folder), so running them side by
// side changes nothing but the wall time. The longest suites start first, ordered by the durations of the last
// run (`.cache/test_times.json`, git-ignored; list order when it is missing).
//
//   node scripts/test/run_all.js [--workers auto|n] [--only a,b] [--verbose]
//
// `--workers 1` runs the suites one after another, `--only` keeps the suites whose file name contains one of
// the given words (`--only kingdoms`), `--verbose` prints every suite's output (a failing suite's always is).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TIMES_FILE = path.join(ROOT, '.cache', 'test_times.json');

// Every suite of `npm test`, in the order the old serial chain ran them.
const SUITES = [
  'scripts/tools/audit_narrative_producers.js',
  'scripts/test/test_architecture_contracts.js',
  'scripts/test/test_narrative_contracts.js',
  'scripts/test/test_time_controls.js',
  'scripts/test/test_desktop_contracts.js',
  'scripts/test/test_chronicle_contracts.js',
  'scripts/test/test_world_legacy_contracts.js',
  'scripts/test/test_epic_conflict_contracts.js',
  'scripts/test/test_core_simulation_contracts.js',
  'scripts/test/test_social_memory_contracts.js',
  'scripts/test/test_saga_refinement_contracts.js',
  'scripts/test/test_legacy_effect_contracts.js',
  'scripts/test/test_road_routing_contracts.js',
  'scripts/test/test_legend_panel.js',
  'scripts/test/test_map_clarity.js',
  'scripts/test/test_ruins_contracts.js',
  'scripts/test/test_trails_contracts.js',
  'scripts/test/test_annals_contracts.js',
  'scripts/test/test_cartography_contracts.js',
  'scripts/test/test_map_studio_contracts.js',
  'scripts/test/test_glyph_font_contracts.js',
  'scripts/test/test_wild_herds.js',
  'scripts/test/test_terrain_variety.js',
  'scripts/test/test_fishery_contracts.js',
  'scripts/test/test_water_salt_contracts.js',
  'scripts/test/test_patrol_contracts.js',
  'scripts/test/test_lode_contracts.js',
  'scripts/test/test_latrine_contracts.js',
  'scripts/test/test_realism_water_contracts.js',
  'scripts/test/test_realism_farm_contracts.js',
  'scripts/test/test_realism_diet_contracts.js',
  'scripts/test/test_realism_disasters_contracts.js',
  'scripts/test/test_struggle_contracts.js',
  'scripts/test/test_trade_contracts.js',
  'scripts/test/test_telemetry_report_contracts.js',
  'scripts/test/test_chronicle_retention_contracts.js',
  'scripts/test/test_config_contracts.js',
  'scripts/test/test_governor_contracts.js',
  'scripts/test/test_recipe_contracts.js',
  'scripts/test/test_save_contracts.js',
  'scripts/test/test_scenario_contracts.js',
  'scripts/test/test_guild_contracts.js',
  'scripts/test/test_i18n_contracts.js',
  'scripts/test/test_event_text.js',
  'scripts/test/test_lens_contracts.js',
  'scripts/test/test_kingdoms_contracts.js',
  'scripts/test/test_kingdoms_trade.js',
  'scripts/test/test_kingdoms_diplomacy.js',
  'scripts/test/test_kingdoms_realm.js',
  'scripts/test/test_kingdoms_world.js',
  'scripts/test/test_kingdoms_executor.js',
];

// Suites split into shards that run as processes of their own (`TEST_SHARD=k/n`): a suite much longer than
// the others would otherwise set the wall time alone.
const SHARDS = {
  'scripts/test/test_core_simulation_contracts.js': 6,
  'scripts/test/test_kingdoms_executor.js': 4,
  'scripts/test/test_kingdoms_world.js': 3,
};

// Parse the command line.
function parseArgs(argv) {
  const options = { workers: 'auto', only: null, verbose: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--workers') { options.workers = argv[i + 1]; i += 1; } else if (arg === '--only') {
      options.only = String(argv[i + 1] || '').split(',').map((word) => word.trim()).filter(Boolean);
      i += 1;
    } else if (arg === '--verbose') options.verbose = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

// Durations of the last run by suite, or an empty map.
function readTimes() {
  try {
    return JSON.parse(fs.readFileSync(TIMES_FILE, 'utf8'));
  } catch (error) {
    return {};
  }
}

// Keep the durations of the processes that passed for the next run's order (only processes that still exist).
function writeTimes(results) {
  const known = new Set(buildJobs(SUITES).map((job) => job.name));
  const times = Object.fromEntries(Object.entries(readTimes()).filter(([name]) => known.has(name)));
  for (const result of results) if (result.code === 0) times[result.name] = Math.round(result.ms);
  fs.mkdirSync(path.dirname(TIMES_FILE), { recursive: true });
  fs.writeFileSync(TIMES_FILE, `${JSON.stringify(times, null, 2)}\n`);
}

// The processes to run: one per suite, or one per shard of a sharded suite.
function buildJobs(suites) {
  return suites.flatMap((suite) => {
    const count = SHARDS[suite] || 1;
    if (count <= 1) return [{ suite, name: path.basename(suite), shard: null }];
    return Array.from({ length: count }, (_, index) => ({ suite, name: `${path.basename(suite)} [${index + 1}/${count}]`,
      shard: `${index}/${count}` }));
  });
}

// Run one suite (or one shard of it) to its end, its output kept.
function runSuite(job) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const env = job.shard ? { ...process.env, TEST_SHARD: job.shard } : process.env;
    const child = spawn(process.execPath, [job.suite], { cwd: ROOT, env });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('close', (code, signal) => resolve({ ...job, code: code === null ? 1 : code, signal,
      ms: Number(process.hrtime.bigint() - started) / 1e6, output: Buffer.concat(chunks).toString('utf8') }));
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { resolvePoolWorkers } = require(path.join(ROOT, 'scripts', 'tools', 'worker_pool'));
  const workers = resolvePoolWorkers(options.workers);
  const suites = SUITES.filter((suite) => !options.only || options.only.some((word) => path.basename(suite).includes(word)));
  if (suites.length === 0) throw new Error('no suite matches --only');
  const times = readTimes();
  const jobs = buildJobs(suites);
  const queue = jobs.slice().sort((a, b) => (times[b.name] || 0) - (times[a.name] || 0));
  const count = Math.min(workers, queue.length);
  process.stdout.write(`[test] ${suites.length} suites (${jobs.length} processes), ${count} at once\n`);
  const started = process.hrtime.bigint();
  const results = [];
  const lane = async () => {
    while (queue.length > 0) {
      const result = await runSuite(queue.shift());
      results.push(result);
      const mark = result.code === 0 ? 'ok  ' : 'FAIL';
      process.stdout.write(`[test] ${mark} ${result.name.padEnd(44)} ${(result.ms / 1000).toFixed(1).padStart(6)}s`
        + ` (${results.length}/${jobs.length})\n`);
      if (result.code !== 0) process.stdout.write(`${result.output.trimEnd()}\n`);
    }
  };
  await Promise.all(Array.from({ length: count }, lane));
  const wall = Number(process.hrtime.bigint() - started) / 1e6;
  if (options.verbose) {
    for (const job of jobs) {
      const result = results.find((entry) => entry.name === job.name);
      process.stdout.write(`\n=== ${job.name}\n${result.output.trimEnd()}\n`);
    }
  }
  writeTimes(results);
  const failed = results.filter((result) => result.code !== 0);
  const sum = results.reduce((total, result) => total + result.ms, 0);
  process.stdout.write(`[test] ${results.length - failed.length}/${results.length} passed in ${(wall / 1000).toFixed(1)}s`
    + ` (${(sum / 1000).toFixed(1)}s of suite time, ${(sum / wall).toFixed(1)}x)\n`);
  if (failed.length > 0) {
    process.stdout.write(`[test] failed: ${failed.map((result) => result.name).join(', ')}\n`);
    process.exit(1);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
