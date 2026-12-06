'use strict';
/*
X3 calibration (STRATEGY.md plan X): a budgeted, model-based search over sizing keys of scripts/tools/audit_config.js
CORE_KEYS that moves the game towards the X1 specification with the council as player.

  1. base and screen: set D played to 40,000 ticks and stopped at the first Age end (experiments/solidity_probe.js,
     every `--stride`-th game), once at the current config and once per key moved by one step;
  2. model: the effect of one step of each key on the judged metrics (experiments/spec_probe.js), a linear model;
  3. aim: the smallest move (ridge, minimum norm in steps) that brings every metric inside its band with a margin,
     at most `--max-steps` steps per key and within the key's bounds, played and judged; the model is updated from
     each played point (Broyden) for `--iterations` rounds; the best point by total specification gap is kept.

Every played point is a cached probe file in --dir (an existing file is reused), and the state is in
<dir>/calibrate.json, so the command resumes after a stop. Measurement only: it never writes config.json; the result
is a list of `--set` values to adopt by hand after the confirmation rule of STRATEGY.md.

Usage:
  node experiments/calibrate.js --dir <run dir> [--stride 2] [--workers 11] [--iterations 3] [--max-steps 2.5]
  node experiments/calibrate.js --dir <run dir> --report
*/

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { judgeRun } = require('./spec_probe');

const ROOT = path.resolve(__dirname, '..');
const { CORE_KEYS } = require(path.join(ROOT, 'scripts', 'tools', 'audit_config'));

// The 12 sizing keys searched (agreed with the user: about 8 hours, keys chosen from the missed targets: idle,
// standard population and Age length). One step is the screened move; bounds keep every point a plausible world.
const KEYS = [
  { key: 'jobs.gatherTicks.food', step: 1, int: true, min: 2, max: 8 },
  { key: 'jobs.gatherTicks.water', step: 1, int: true, min: 1, max: 6 },
  { key: 'agriculture.sowTicks', step: 12, int: true, min: 12, max: 120 },
  { key: 'agriculture.harvestTicks', step: 16, int: true, min: 16, max: 160 },
  { key: 'preservation.preserveTicks', step: 4, int: true, min: 4, max: 40 },
  { key: 'herding.tendTicks', step: 4, int: true, min: 4, max: 40 },
  { key: 'agriculture.harvestPerField', step: -7, int: true, min: 12, max: 48 },
  { key: 'jobs.gatherYield.water', step: -0.25, min: 0.4, max: 1.6 },
  { key: 'needs.decayPerTick.hunger', step: 0.0004375, min: 0.0009, max: 0.0035 },
  { key: 'needs.decayPerTick.thirst', step: 0.0007, min: 0.0014, max: 0.0056 },
  { key: 'population.reproduction.baseChance', step: -0.00125, min: 0.002, max: 0.01 },
  { key: 'underrealm.rare_drop_per_depth', step: 0.025, min: 0.04, max: 0.25 },
];

// Judged metrics, their bands with a margin inside (the aim) and the scale that makes their residuals comparable.
const AGE_CAP = 44000;
const METRICS = [
  { name: 'idle_standard', read: (r) => r.tiers.standard.idle, aim: [0.2, 0.3], scale: 0.1 },
  { name: 'idle_hard', read: (r) => r.tiers.hard.idle, aim: [0.2, 0.3], scale: 0.1 },
  { name: 'pop_standard', read: (r) => r.tiers.standard.population, aim: [375, 525], scale: 150 },
  { name: 'pop_hard', read: (r) => r.tiers.hard.population, aim: [375, 525], scale: 150 },
  // Specification v3 (E159): an Age has no set length, so only a very late Age end is pushed back, never an early one.
  { name: 'age_standard', read: (r) => Math.min(AGE_CAP, r.tiers.standard.ageTicks), aim: [0, 28000], scale: 2000 },
  { name: 'age_hard', read: (r) => Math.min(AGE_CAP, r.tiers.hard.ageTicks), aim: [0, 28000], scale: 2000 },
  { name: 'rate_standard', read: (r) => r.tiers.standard.rate, aim: [0, 0.8], scale: 0.5 },
  { name: 'rate_hard', read: (r) => r.tiers.hard.rate, aim: [0, 1.6], scale: 0.5 },
];
const RIDGE = 0.1;

function parseArgs(argv) {
  const options = { dir: null, stride: 2, workers: 11, iterations: 3, maxSteps: 2.5, report: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (key === 'report') { options.report = true; continue; }
    if (!(key in options)) throw new Error(`Unknown argument: ${argv[i]}`);
    options[key] = key === 'dir' ? argv[++i] : Number(argv[++i]);
  }
  if (!options.dir) throw new Error('--dir is required');
  return options;
}

function readPath(object, dotted) {
  return dotted.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), object);
}

// A point: key values in step units from the defaults (u), turned into config values within the bounds.
function pointValues(defaults, units) {
  return KEYS.map((entry, index) => {
    let value = defaults[index] + units[index] * entry.step;
    value = Math.min(entry.max, Math.max(entry.min, value));
    if (entry.int) value = Math.round(value);
    return Number(value.toPrecision(6));
  });
}
const setsOf = (defaults, values) => KEYS.map((entry, i) => (values[i] !== defaults[i] ? `${entry.key}=${values[i]}` : null)).filter(Boolean);
// The units a point really has after bounds and rounding.
const unitsOf = (defaults, values) => values.map((value, i) => (value - defaults[i]) / KEYS[i].step);

// Play (or reuse) set D to the first Age end for a list of sets and judge it.
function evaluate(options, name, sets) {
  const file = path.join(options.dir, `eval_${name}.json`);
  if (!fs.existsSync(file)) {
    const args = [path.join(ROOT, 'experiments', 'solidity_probe.js'), '--player', 'default', '--horizon', '20k',
      '--ticks', '40000', '--stop-at-cycle', '--stride', String(options.stride), '--workers', String(options.workers)];
    for (const set of sets) args.push('--set', set);
    args.push('--out', file);
    const started = Date.now();
    process.stdout.write(`[calibrate] ${name}: ${sets.join(' ') || '(defaults)'}\n`);
    const run = spawnSync(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    if (run.status !== 0) throw new Error(`probe failed for ${name}`);
    process.stdout.write(`[calibrate] ${name} played in ${((Date.now() - started) / 60000).toFixed(1)} min\n`);
  }
  const report = judgeRun(JSON.parse(fs.readFileSync(file, 'utf8')));
  return { name, sets, file: path.relative(ROOT, file), metrics: METRICS.map((m) => m.read(report)),
    totalGap: report.totalGap, passed: report.passed, targets: report.targets,
    extinctions: report.tiers.standard.extinctions + report.tiers.hard.extinctions };
}

// Residual of every metric in scale units: the move that would bring it to the nearest aim edge (0 inside).
function residuals(metrics) {
  return METRICS.map((m, i) => {
    const value = metrics[i];
    if (value === null || !Number.isFinite(value)) return 0;
    if (value < m.aim[0]) return (m.aim[0] - value) / m.scale;
    if (value > m.aim[1]) return (m.aim[1] - value) / m.scale;
    return 0;
  });
}
const scaled = (metrics) => METRICS.map((m, i) => (Number.isFinite(metrics[i]) ? metrics[i] / m.scale : 0));

// Solve (A) x = b for a small dense system (Gaussian elimination with partial pivoting).
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(M[r][c]) > Math.abs(M[pivot][c])) pivot = r;
    [M[c], M[pivot]] = [M[pivot], M[c]];
    for (let r = 0; r < n; r += 1) {
      if (r === c || M[c][c] === 0) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k += 1) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => (row[i] === 0 ? 0 : row[n] / row[i]));
}

// Minimum-norm ridge move: du = J^T (J J^T + ridge I)^-1 r, scaled so no key moves more than maxSteps.
function aim(J, r, maxSteps) {
  const m = J.length;
  const JJt = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, k) => J[i].reduce((a, v, j) => a + v * J[k][j], 0) + (i === k ? RIDGE : 0)));
  const y = solve(JJt, r);
  const du = J[0].map((_, j) => J.reduce((a, row, i) => a + row[j] * y[i], 0));
  const largest = Math.max(...du.map(Math.abs));
  return largest > maxSteps ? du.map((v) => (v * maxSteps) / largest) : du;
}

function save(options, state) {
  fs.writeFileSync(path.join(options.dir, 'calibrate.json'), `${JSON.stringify(state, null, 1)}\n`);
}

function printPoint(point) {
  const parts = METRICS.map((m, i) => `${m.name} ${Number.isFinite(point.metrics[i]) ? +point.metrics[i].toFixed(3) : '-'}`);
  process.stdout.write(`  ${point.name}: gap ${point.totalGap.toFixed(3)}, met ${point.passed}/${point.targets}, extinct ${point.extinctions}; ${parts.join(', ')}\n`);
}

function run(options) {
  fs.mkdirSync(options.dir, { recursive: true });
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const config = loadConfig();
  for (const entry of KEYS) if (!CORE_KEYS.includes(entry.key)) throw new Error(`${entry.key} is not a CORE_KEYS sizing key`);
  const defaults = KEYS.map((entry) => Number(readPath(config, entry.key)));
  const state = { keys: KEYS, defaults, stride: options.stride, base: null, screen: [], steps: [], best: null };
  state.base = evaluate(options, 'base', []);
  save(options, state);
  // Screen: one step per key.
  const J = METRICS.map(() => KEYS.map(() => 0));
  KEYS.forEach((entry, j) => {
    const units = KEYS.map((_, k) => (k === j ? 1 : 0));
    const values = pointValues(defaults, units);
    const point = evaluate(options, `screen_${j}`, setsOf(defaults, values));
    state.screen.push(point);
    const du = unitsOf(defaults, values)[j] || 1;
    const base = scaled(state.base.metrics);
    const moved = scaled(point.metrics);
    METRICS.forEach((_, i) => { J[i][j] = (moved[i] - base[i]) / du; });
    save(options, state);
  });
  state.model = J;
  // Aim and update.
  let current = { units: KEYS.map(() => 0), point: state.base };
  let best = state.base;
  for (let round = 0; round < options.iterations; round += 1) {
    const r = residuals(current.point.metrics);
    if (r.every((v) => v === 0)) break;
    const du = aim(J, r, options.maxSteps);
    const values = pointValues(defaults, current.units.map((u, j) => u + du[j]));
    const units = unitsOf(defaults, values);
    const point = evaluate(options, `step_${round}`, setsOf(defaults, values));
    state.steps.push({ ...point, units, values });
    // Broyden update of the model from the move really made.
    const s = units.map((u, j) => u - current.units[j]);
    const ss = s.reduce((a, v) => a + v * v, 0);
    if (ss > 0) {
      const dy = scaled(point.metrics).map((v, i) => v - scaled(current.point.metrics)[i]);
      METRICS.forEach((_, i) => {
        const err = dy[i] - J[i].reduce((a, v, j) => a + v * s[j], 0);
        KEYS.forEach((__, j) => { J[i][j] += (err * s[j]) / ss; });
      });
    }
    state.model = J;
    if (point.extinctions <= state.base.extinctions && point.totalGap < best.totalGap) best = point;
    current = { units, point };
    save(options, state);
  }
  state.best = best.name;
  save(options, state);
  report(options);
}

function report(options) {
  const state = JSON.parse(fs.readFileSync(path.join(options.dir, 'calibrate.json'), 'utf8'));
  process.stdout.write(`[calibrate] ${options.dir} (stride ${state.stride})\n`);
  printPoint(state.base);
  for (const point of state.screen) { process.stdout.write(`  ${point.sets.join(' ')}\n`); printPoint(point); }
  for (const point of state.steps) { process.stdout.write(`  ${point.sets.join(' ')}\n`); printPoint(point); }
  if (state.best) {
    const best = [state.base, ...state.steps].find((p) => p.name === state.best);
    process.stdout.write(`best: ${best.name}, gap ${best.totalGap.toFixed(3)}; sets ${best.sets.map((s) => `--set ${s}`).join(' ') || '(defaults)'}\n`);
  }
}

if (require.main === module) {
  const options = parseArgs(process.argv.slice(2));
  if (options.report) report(options);
  else run(options);
}

module.exports = { KEYS, METRICS, residuals, aim, pointValues };
