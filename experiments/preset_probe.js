#!/usr/bin/env node
'use strict';

// Start-menu preset calibration (DEVELOPMENT.md E182): plays every preset of `startup.scenarios` with the council
// (the `npm start` driver) on the same seeds as the free colony, to the first Age end, and judges each preset's
// difficulty tier against the free colony by fixed rules.
//
//   node experiments/preset_probe.js run [--presets id,id|all] [--seeds a,b,...|--seed-base N --games n]
//        [--cap 30000] [--workers n] [--config file] [--cols 120 --rows 40] [--out file.jsonl]
//   node experiments/preset_probe.js report <rows.jsonl> [--json file]
//
// `run` appends one JSON line per game to --out and skips games already there (resumable).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEFAULT_OUT = path.join(ROOT, 'experiments', 'runs', 'preset_probe.jsonl');
const TIERS = ['Gentle', 'Standard', 'Challenging', 'Hard', 'Expert'];

// Tier rules, fixed before the E182 roster run. Prosperity is the paired mean ratio of the first-Age population
// (from tick 10,000) to the free colony's; danger is the avoidable rate per 100 dwarf-years over the free colony's;
// stress counts 20% drops, Ages not ended by the cap and extinctions (an extinction counts three). A preset's tier
// is the hardest of the three; Gentle needs all three (prosperity at least 1.08, danger at most 1.2, no stress).
const RULES = {
  prosperity: [[1.08, 'Gentle'], [0.92, 'Standard'], [0.75, 'Challenging'], [0.55, 'Hard'], [-Infinity, 'Expert']],
  danger: [[1.2, 'Gentle'], [1.5, 'Standard'], [2.5, 'Challenging'], [4, 'Hard'], [Infinity, 'Expert']],
  stress: [[0, 'Gentle'], [1, 'Standard'], [3, 'Challenging'], [5, 'Hard'], [Infinity, 'Expert']],
};

// Parse `--flag value` pairs after the command.
function parseArgs(argv) {
  const options = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) { options[argv[i].slice(2)] = argv[i + 1]; i += 1; } else options._.push(argv[i]);
  }
  return options;
}

// Load the config a run plays: config.json, or a candidate file given with --config.
function loadConfig(file) {
  return JSON.parse(fs.readFileSync(file ? path.resolve(file) : path.join(ROOT, 'config.json'), 'utf8'));
}

// Play one preset on one seed to the first Age end (or the cap) and return its row.
function playGame(config, presetId, seed, cap, size) {
  const { createGameSession, advanceGameSession } = require('../src/session/game_session');
  const { buildRuntime } = require('../src/runtime');
  const { AVOIDABLE_CAUSES } = require('../src/ai/outcome_reward');
  const { shouldTriggerEndgameReset } = require('../src/simulation/conflict/endgame');
  const runtime = buildRuntime(config.display, size);
  const session = createGameSession(config, runtime, { scenarioId: presetId, seed });
  const { state } = session;
  const startDwarves = state.dwarves.length;
  let peak = startDwarves; let maxDrop = 0; let extinctAt = null; let ageEnd = null;
  let popTicks = 0; let agePop = 0; let agePopTicks = 0; let tick = 0;
  for (; tick < cap; tick += 1) {
    advanceGameSession(session);
    const pop = state.dwarves.length;
    popTicks += pop;
    if (pop > peak) peak = pop;
    if (tick >= 2000 && peak > 0) maxDrop = Math.max(maxDrop, (peak - pop) / peak);
    if (tick >= 10000) { agePop += pop; agePopTicks += 1; }
    if (pop === 0) { extinctAt = tick; break; }
    if (shouldTriggerEndgameReset(state, session.config)) { ageEnd = tick; break; }
  }
  const causes = Object.fromEntries(Object.entries(state.deathsByCause || {}).filter(([, value]) => value > 0));
  const avoidable = AVOIDABLE_CAUSES.reduce((sum, cause) => sum + Number(causes[cause] || 0), 0);
  return { presetId, seed, cap, played: tick, startDwarves, final: state.dwarves.length,
    peak, agePop: agePopTicks ? Math.round(agePop / agePopTicks) : 0, dwarfYears: Math.round(popTicks / 800), avoidable,
    maxDrop: +maxDrop.toFixed(3), extinctAt, ageEnd, causes };
}

// Child mode: play the jobs given on the command line and print one JSON line each.
function child(options) {
  const config = loadConfig(options.config);
  const size = { columns: Number(options.cols), rows: Number(options.rows) };
  for (const job of String(options.jobs).split(';')) {
    const [presetId, seed] = job.split(':');
    const started = Date.now();
    const row = playGame(config, presetId, Number(seed), Number(options.cap), size);
    process.stdout.write(`${JSON.stringify({ ...row, cols: size.columns, rows: size.rows, ms: Date.now() - started })}\n`);
  }
}

// Run every (preset, seed) game not yet in the output file over a pool of child processes.
async function run(options) {
  const config = loadConfig(options.config);
  const ids = config.startup.scenarios.map((entry) => entry.id);
  const presets = !options.presets || options.presets === 'all' ? ids : String(options.presets).split(',');
  for (const id of presets) if (!ids.includes(id)) throw new Error(`Unknown preset: ${id}`);
  if (!presets.includes('free')) presets.unshift('free');
  const seeds = options.seeds ? String(options.seeds).split(',').map(Number)
    : Array.from({ length: Number(options.games || 8) }, (_, i) => Number(options['seed-base'] || 3001) + i);
  const out = path.resolve(options.out || DEFAULT_OUT);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const done = new Set(fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean)
    .map((line) => JSON.parse(line)).map((row) => `${row.presetId}:${row.seed}`) : []);
  const jobs = [];
  for (const id of presets) for (const seed of seeds) if (!done.has(`${id}:${seed}`)) jobs.push(`${id}:${seed}`);
  const workers = Math.max(1, Number(options.workers || Math.max(1, os.availableParallelism() - 2)));
  const common = ['--cap', String(options.cap || 30000), '--cols', String(options.cols || 120), '--rows', String(options.rows || 40)];
  if (options.config) common.push('--config', path.resolve(options.config));
  process.stdout.write(`preset_probe: ${jobs.length} games (${presets.length} presets x ${seeds.length} seeds, ${done.size} done), ${workers} workers -> ${out}\n`);
  let next = 0; let finished = 0;
  const startOne = () => new Promise((resolve, reject) => {
    const loop = () => {
      if (next >= jobs.length) { resolve(); return; }
      const job = jobs[next]; next += 1;
      const proc = spawn(process.execPath, [__filename, 'child', '--jobs', job, ...common], { stdio: ['ignore', 'pipe', 'inherit'] });
      let text = '';
      proc.stdout.on('data', (chunk) => { text += chunk; });
      proc.on('close', (code) => {
        if (code !== 0) { reject(new Error(`Game ${job} failed with code ${code}`)); return; }
        fs.appendFileSync(out, text);
        finished += 1;
        process.stdout.write(`  ${finished}/${jobs.length} ${job}\n`);
        loop();
      });
    };
    loop();
  });
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, startOne));
}

// Pick the tier a value falls in from ordered [threshold, tier] pairs (value >= threshold for prosperity).
function tierOf(pairs, value, descending) {
  for (const [threshold, tier] of pairs) if (descending ? value >= threshold : value <= threshold) return tier;
  return pairs[pairs.length - 1][1];
}

// Judge every preset against the free colony on the seeds both played.
function judge(rows) {
  const by = {};
  for (const row of rows) (by[row.presetId] ||= {})[row.seed] = row;
  const base = by.free || {};
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
  const rate = (list) => 100 * list.reduce((s, r) => s + r.avoidable, 0) / Math.max(1, list.reduce((s, r) => s + r.dwarfYears, 0));
  const result = [];
  for (const [id, games] of Object.entries(by)) {
    const seeds = Object.keys(games).filter((seed) => base[seed]);
    if (!seeds.length) continue;
    const mine = seeds.map((seed) => games[seed]);
    const theirs = seeds.map((seed) => base[seed]);
    const ratios = seeds.map((seed) => games[seed].agePop / Math.max(1, base[seed].agePop));
    const prosperity = mean(ratios);
    const se = Math.sqrt(ratios.reduce((s, r) => s + (r - prosperity) ** 2, 0) / Math.max(1, ratios.length - 1) / ratios.length);
    const danger = rate(mine) / Math.max(1e-9, rate(theirs));
    const extinctions = mine.filter((row) => row.extinctAt !== null).length;
    const drops = mine.filter((row) => row.maxDrop > 0.2).length;
    const noAge = mine.filter((row) => row.ageEnd === null && row.extinctAt === null).length;
    const stress = drops + noAge + 3 * extinctions;
    const tiers = [tierOf(RULES.prosperity, prosperity, true), tierOf(RULES.danger, danger, false), tierOf(RULES.stress, stress, false)];
    const tier = TIERS[Math.max(...tiers.map((name) => TIERS.indexOf(name)))];
    const ages = mine.filter((row) => row.ageEnd !== null).map((row) => row.ageEnd).sort((a, b) => a - b);
    const cause = (key) => +mean(mine.map((row) => row.causes[key] || 0)).toFixed(2);
    result.push({ id, games: mine.length, prosperity: +prosperity.toFixed(3), prosperitySE: +se.toFixed(3),
      agePop: Math.round(mean(mine.map((row) => row.agePop))), rate: +rate(mine).toFixed(3), danger: +danger.toFixed(2),
      drops, noAge, extinctions, stress, ageEnds: ages.length, medianAgeEnd: ages.length ? ages[Math.floor(ages.length / 2)] : null,
      starvation: cause('starvation'), thirst: cause('thirst'), raid: cause('raid'), deepRaid: cause('deepRaid'),
      hunt: cause('hunt'), disease: cause('disease'), tier });
  }
  return result.sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || b.prosperity - a.prosperity);
}

// Print the tier table and optionally write it as JSON.
function report(options) {
  const file = path.resolve(options._[1] || DEFAULT_OUT);
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const judged = judge(rows);
  const pad = (value, width) => String(value).padStart(width);
  process.stdout.write(`${'preset'.padEnd(18)} games  agePop  ratio(SE)      rate danger drops noAge ext  ageEnd  tier\n`);
  for (const row of judged) {
    process.stdout.write(`${row.id.padEnd(18)}${pad(row.games, 6)}${pad(row.agePop, 8)}  ${pad(`${row.prosperity.toFixed(2)}(${row.prosperitySE.toFixed(2)})`, 10)}`
      + `${pad(row.rate.toFixed(2), 9)}${pad(row.danger.toFixed(2), 7)}${pad(row.drops, 6)}${pad(row.noAge, 6)}${pad(row.extinctions, 4)}`
      + `${pad(row.medianAgeEnd ?? '-', 8)}  ${row.tier}\n`);
  }
  if (options.json) fs.writeFileSync(path.resolve(options.json), `${JSON.stringify({ source: file, rules: RULES, presets: judged }, null, 2)}\n`);
}

if (require.main === module) {
  const [command, ...rest] = process.argv.slice(2);
  const options = parseArgs(rest);
  options._.unshift(command);
  if (command === 'child') child(options);
  else if (command === 'run') run(options).catch((error) => { process.stderr.write(`${error.stack}\n`); process.exit(1); });
  else if (command === 'report') report(options);
  else { process.stderr.write('Usage: preset_probe.js run|report (see the header)\n'); process.exit(2); }
}

module.exports = { judge, RULES, TIERS };
