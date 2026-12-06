#!/usr/bin/env node
'use strict';

// Preflight before a training run (STRATEGY.md step A, guardrail level 1): answers "is the training
// chain correct?" in about a minute, before hours are spent asking "is the model better?".
//
//   node scripts/ai/ai_preflight.js [--quick] [--report <file>]     (npm run ai:preflight)
//
// Checks, cheapest first; the first failure stops the run with its reason:
//   config       the training recipe and the evaluation settings validate
//   incumbent    models/policy_best.json, when present, loads as a v2 policy with a cadence
//   registry     models/registry.jsonl, when present, reads (every line is JSON)
//   trainer      python/test_trainer_v2.py: JS/Python train/serve parity, zero-update PPO ratio,
//                guardrail rules, policy round trip, pure episode settings
//   determinism  two identical micro trainings give identical weights (skipped with --quick)
// The report (default debug/ai_preflight_latest.json) records every check, its time and its detail.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PYTHON = path.join(ROOT, '.venv', 'bin', 'python');
// Micro training: a 2-game bank and a few episodes, enough to exercise every code path in ~30 s.
const MICRO_SETS = ['snapshotBank.games=2', 'snapshotBank.ticks=[2000,4000]', 'phases.0.episodes=16', 'phases.1.episodes=8'];

function parseArgs(argv) {
  const options = { quick: false, report: path.join(ROOT, 'debug', 'ai_preflight_latest.json') };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--quick') options.quick = true;
    else if (argv[i] === '--report') options.report = path.resolve(argv[++i]);
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  return options;
}

// Run a command from the repository root; return its status and the tail of its output.
function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, env: require('./hardware').childEnv(), encoding: 'utf8' });
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim().split('\n');
  return { ok: result.status === 0, tail: output.slice(-3).join(' | ') };
}

function checkConfig() {
  const { validateRecipe } = require('./train_recipe');
  const { evaluationSettings } = require('./scorecard');
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  validateRecipe(JSON.parse(JSON.stringify(config.ai.training.recipe)));
  const settings = evaluationSettings(config);
  return `recipe ${config.ai.training.recipe.name}, gate on ${settings.gate.horizon}, guards ${settings.gate.guards.join('/')}`;
}

function checkIncumbent() {
  const file = path.join(ROOT, 'models', 'policy_best.json');
  if (!fs.existsSync(file)) return 'no champion yet: candidates are gated against the council';
  const { loadPolicy } = require(path.join(ROOT, 'src', 'ai', 'policy'));
  const policy = loadPolicy(file);
  return `${policy.resources.length} heads, ${policy.featureNames.length} features, ${policy.stepTicks} ticks per decision`;
}

function checkRegistry() {
  const registry = require('./ai_registry');
  if (!fs.existsSync(registry.REGISTRY_FILE)) return 'no registry yet: the first gated scorecard creates it';
  const lines = fs.readFileSync(registry.REGISTRY_FILE, 'utf8').split('\n').filter(Boolean);
  lines.forEach((line, i) => { try { JSON.parse(line); } catch (error) { throw new Error(`registry line ${i + 1} is not JSON`); } });
  return `${registry.readRegistry().length} entries (${lines.length} lines)`;
}

function checkTrainer() {
  if (!fs.existsSync(PYTHON)) throw new Error('Python venv missing: run npm run ai:bootstrap');
  const result = run(PYTHON, [path.join('python', 'test_trainer_v2.py')]);
  if (!result.ok) throw new Error(result.tail);
  return result.tail;
}

function checkDeterminism() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-preflight-'));
  try {
    const weights = [];
    for (const name of ['a', 'b']) {
      const out = path.join(directory, name);
      const result = run(process.execPath, [path.join('scripts', 'ai', 'train_recipe.js'), '--out', out,
        ...MICRO_SETS.flatMap((s) => ['--set', s])]);
      if (!result.ok) throw new Error(`micro training failed: ${result.tail}`);
      const policy = JSON.parse(fs.readFileSync(path.join(out, 'p.json'), 'utf8'));
      delete policy.trainedAt;
      weights.push(JSON.stringify(policy));
    }
    if (weights[0] !== weights[1]) throw new Error('two identical micro trainings gave different weights');
    return 'two micro trainings gave identical weights';
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const checks = [['config', checkConfig], ['incumbent', checkIncumbent], ['registry', checkRegistry], ['trainer', checkTrainer]];
  if (!options.quick) checks.push(['determinism', checkDeterminism]);
  const report = { startedAt: new Date().toISOString(), quick: options.quick, checks: [], pass: true };
  for (const [name, check] of checks) {
    const started = Date.now();
    try {
      const detail = check();
      report.checks.push({ name, pass: true, seconds: (Date.now() - started) / 1000, detail });
      console.log(`[preflight] ok   ${name.padEnd(11)} ${detail}`);
    } catch (error) {
      report.checks.push({ name, pass: false, seconds: (Date.now() - started) / 1000, detail: error.message });
      report.pass = false;
      console.log(`[preflight] FAIL ${name.padEnd(11)} ${error.message}`);
      break;
    }
  }
  fs.mkdirSync(path.dirname(options.report), { recursive: true });
  fs.writeFileSync(options.report, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`[preflight] ${report.pass ? 'PASS' : 'FAIL'}: report in ${path.relative(ROOT, options.report)}`);
  if (!report.pass) process.exitCode = 1;
}

main();
