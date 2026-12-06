#!/usr/bin/env node
'use strict';

// Seven Kingdoms foreign-council training (`npm run kingdoms:train`, blueprint 9.2, M6): freezes
// `kingdoms.foreign.training` (with --set overrides and the shortcuts below) and the config into a run folder
// (`recipe.json`, `config.json`), then runs python/kingdoms_trainer.py on it with this same Node. --resume
// continues a run folder from its checkpoint (its frozen recipe wins). Never writes models/: a trained policy
// reaches the game only through `npm run kingdoms:eval -- --promote`.
//   node scripts/kingdoms_train.js --run experiments/runs/<name> [--iterations N] [--episodes N] [--ticks N]
//     [--seed N] [--workers N|auto] [--set path=value ...] [--resume]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { loadConfig } = require('../src/config');
const { checkNodeVersion, childEnv } = require('./hardware');
const { OBSERVATION_HASH, OBSERVATION_SIZE, OBSERVATION_VERSION } = require('../src/modes/kingdoms/foreign_observation');

const ROOT = path.resolve(__dirname, '..');
const PYTHON = path.join(ROOT, '.venv', 'bin', 'python');

function setPath(target, dotted, raw) {
  const keys = dotted.split('.');
  let node = target;
  for (const key of keys.slice(0, -1)) node = node[key] ??= {};
  let value = raw;
  try { value = JSON.parse(raw); } catch { /* a plain string */ }
  node[keys.at(-1)] = value;
}

function main() {
  checkNodeVersion();
  const { values } = parseArgs({ options: {
    run: { type: 'string' }, config: { type: 'string' }, iterations: { type: 'string' }, episodes: { type: 'string' },
    ticks: { type: 'string' }, seed: { type: 'string' }, workers: { type: 'string' }, set: { type: 'string', multiple: true },
    resume: { type: 'boolean', default: false },
  } });
  if (!values.run) throw new Error('Provide --run <folder>.');
  const run = path.resolve(values.run);
  const recipePath = path.join(run, 'recipe.json');
  if (values.resume) {
    if (!fs.existsSync(recipePath)) throw new Error(`No recipe in ${run} to resume.`);
  } else {
    if (fs.existsSync(recipePath)) throw new Error(`${run} already holds a run: use --resume or another folder.`);
    const config = loadConfig(values.config);
    for (const entry of values.set || []) {
      const [key, ...rest] = entry.split('=');
      setPath(config, key, rest.join('='));
    }
    const training = structuredClone(config.kingdoms.foreign.training);
    if (values.iterations) training.iterations = Number(values.iterations);
    if (values.episodes) training.episodesPerIteration = Number(values.episodes);
    if (values.ticks) training.ticks = Number(values.ticks);
    if (values.seed) training.seed = Number(values.seed);
    if (values.workers) training.workers = values.workers === 'auto' ? 'auto' : Number(values.workers);
    const workers = training.workers === 'auto'
      ? Math.max(1, Math.min(training.episodesPerIteration, os.availableParallelism() - 1)) : Number(training.workers);
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
    const recipe = { training, seed: training.seed, workers, config: path.join(run, 'config.json'),
      observation: { version: OBSERVATION_VERSION, size: OBSERVATION_SIZE, hash: OBSERVATION_HASH },
      node: process.version };
    fs.writeFileSync(recipePath, `${JSON.stringify(recipe, null, 2)}\n`);
  }
  const args = [path.join(ROOT, 'python', 'kingdoms_trainer.py'), '--run', run, '--node', process.execPath];
  if (values.resume) args.push('--resume');
  const result = spawnSync(PYTHON, args, { cwd: ROOT, stdio: 'inherit', env: childEnv() });
  if (result.status !== 0) process.exitCode = result.status || 1;
}

main();
