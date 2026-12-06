'use strict';

// Hardware auto-sensing for training and evaluation (STRATEGY.md A8): reads the chip once (on macOS the
// performance and efficiency core counts from sysctl hw.perflevel0/1, elsewhere every logical CPU as a
// performance core) and turns `"workers": "auto"` (ai.training.recipe.workers) into worker counts:
//   training   = performance cores + efficiencyShare x efficiency cores - trainingReserve
//                (each worker plays one game: a Node simulation and a one-thread Python policy; the main
//                 trainer keeps cores for the PPO update)
//   evaluation = performance cores + efficiencyShare x efficiency cores - evaluationReserve
//                (plain Node games in worker threads: scorecards, snapshot banks, the focus check)
// both capped by memory ((memory - systemMemoryGB) / memoryPerWorkerGB) and by `max`, at least 1.
// Worker counts change speed only, never results: games are seeded per game and training episodes use
// weight versions fixed by rule, collected in episode order.
// The Node.js major version does change results in the last digit (V8's Math.pow differs between Node 22
// and 26, E89), so it is pinned in package.json `engines.node`, checked by the training and evaluation
// entry points and part of every cache key (snapshot banks, scorecards, benchmark baseline).

const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Major version of the running Node.js.
function nodeMajor(version = process.versions.node) {
  return Number(String(version).split('.')[0]);
}

// Node.js major the project pins (package.json engines.node, "26.x"), or null when none is set.
function pinnedNodeMajor() {
  const pkg = require(path.join(__dirname, '..', '..', 'package.json'));
  const match = /^(\d+)\.x$/.exec(String((pkg.engines && pkg.engines.node) || '').trim());
  return match ? Number(match[1]) : null;
}

// Refuse to train or evaluate on another Node.js major than the pinned one: its games differ in the last
// digit and would be mixed with cached games of the pinned version.
function checkNodeVersion(version = process.versions.node) {
  const pinned = pinnedNodeMajor();
  if (pinned !== null && nodeMajor(version) !== pinned) {
    throw new Error(`Node.js ${version} is running but the project pins Node ${pinned}.x (package.json engines): `
      + `switch with \`nvm use\` so games match the cached banks and scorecards`);
  }
  return nodeMajor(version);
}

// Environment for child processes that start \`node\` by name (the Python trainer starts ai_server.js):
// this process's own Node binary comes first on PATH, so every game of a run plays on one Node.
function childEnv(env = process.env) {
  return { ...env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${env.PATH || ''}` };
}

// One sysctl value as a number, or null.
function sysctlNumber(name) {
  const result = spawnSync('sysctl', ['-n', name], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const value = Number(String(result.stdout).trim());
  return Number.isFinite(value) ? value : null;
}

// Chip profile: name, performance and efficiency cores, memory in GB.
let cached = null;
function detectHardware() {
  if (cached) return cached;
  const cpus = os.cpus();
  const chip = (cpus[0] && cpus[0].model ? cpus[0].model : 'unknown CPU').trim();
  const memoryGB = os.totalmem() / 2 ** 30;
  let performanceCores = null;
  let efficiencyCores = 0;
  if (process.platform === 'darwin') {
    performanceCores = sysctlNumber('hw.perflevel0.physicalcpu');
    efficiencyCores = sysctlNumber('hw.perflevel1.physicalcpu') || 0;
  }
  if (!performanceCores) {
    performanceCores = Math.max(1, cpus.length);
    efficiencyCores = 0;
  }
  cached = { chip, performanceCores, efficiencyCores, cores: performanceCores + efficiencyCores, memoryGB: Math.round(memoryGB) };
  return cached;
}

// Validate the auto-worker settings (ai.training.recipe.autoWorkers); throws on a mistake.
function validateAutoWorkers(settings) {
  if (!settings || typeof settings !== 'object') throw new Error('recipe.autoWorkers is missing');
  if (!(settings.efficiencyShare >= 0 && settings.efficiencyShare <= 1)) throw new Error('recipe.autoWorkers.efficiencyShare must be in [0, 1]');
  for (const key of ['trainingReserve', 'evaluationReserve', 'systemMemoryGB']) {
    if (!(Number.isFinite(settings[key]) && settings[key] >= 0)) throw new Error(`recipe.autoWorkers.${key} must be a number >= 0`);
  }
  if (!(settings.memoryPerWorkerGB > 0)) throw new Error('recipe.autoWorkers.memoryPerWorkerGB must be positive');
  if (!(Number.isInteger(settings.max) && settings.max >= 1)) throw new Error('recipe.autoWorkers.max must be a positive integer');
  return settings;
}

// Worker counts of a chip profile under the auto-worker settings.
function autoWorkers(profile, settings) {
  const usable = profile.performanceCores + Math.round(settings.efficiencyShare * profile.efficiencyCores);
  const memoryCap = Math.max(1, Math.floor((profile.memoryGB - settings.systemMemoryGB) / settings.memoryPerWorkerGB));
  const fit = (reserve) => Math.max(1, Math.min(settings.max, memoryCap, usable - reserve));
  return { training: fit(settings.trainingReserve), evaluation: fit(settings.evaluationReserve) };
}

// Worker count of `purpose` ('training' or 'evaluation'): a positive integer setting as given, 'auto'
// from the chip.
function resolveWorkers(value, purpose, settings, profile = null) {
  if (Number.isInteger(value) && value > 0) return value;
  if (value !== 'auto') throw new Error(`workers must be a positive integer or "auto" (got ${JSON.stringify(value)})`);
  if (!['training', 'evaluation'].includes(purpose)) throw new Error(`unknown worker purpose ${purpose}`);
  return autoWorkers(profile || detectHardware(), validateAutoWorkers(settings))[purpose];
}

// Worker counts of a recipe ({ training, evaluation }), for both purposes at once.
function recipeWorkers(recipe, profile = null) {
  return { training: resolveWorkers(recipe.workers, 'training', recipe.autoWorkers, profile),
    evaluation: resolveWorkers(recipe.workers, 'evaluation', recipe.autoWorkers, profile) };
}

// One line describing the chip and the counts in use.
function describe(recipe, profile = detectHardware()) {
  const counts = recipeWorkers(recipe, profile);
  const cores = profile.efficiencyCores ? `${profile.performanceCores} performance + ${profile.efficiencyCores} efficiency cores`
    : `${profile.performanceCores} cores`;
  return `${profile.chip}, ${cores}, ${profile.memoryGB} GB: ${counts.training} training workers, ${counts.evaluation} evaluation workers`
    + `${recipe.workers === 'auto' ? ' (auto)' : ' (fixed in the recipe)'}, Node ${process.versions.node}`;
}

module.exports = { nodeMajor, pinnedNodeMajor, checkNodeVersion, childEnv, detectHardware, validateAutoWorkers, autoWorkers, resolveWorkers, recipeWorkers, describe };
