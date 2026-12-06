#!/usr/bin/env node
'use strict';

// Seven Kingdoms M7 contracts: the foreign policy registry (promotion over the rules and over a policy, both
// archived by hash, rollback to the previous policy and then to the rules, each line recorded) and the rollback
// replay (the same seed played with the restored policy gives the world it gave before the promotion), plus the
// cross-play matrix of `kingdoms:eval --matrix` on one short world (every pair and the diagonal, gates in
// [0, 1]). The league and MAPPO trainings are checked by `test_kingdoms_foreign.js --full`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { advanceWorld, createWorld } = require('../src/modes/kingdoms/world');
const { autoAtlasSites, createWorldAtlas } = require('../src/modes/kingdoms/atlas');
const { OBSERVATION_HASH, OBSERVATION_SIZE, OBSERVATION_VERSION } = require('../src/modes/kingdoms/foreign_observation');
const { validatePolicy } = require('../src/modes/kingdoms/foreign_policy');
const {
  promoteForeignPolicy, promotedHash, readRegistry, rollbackForeignPolicy,
} = require('../src/modes/kingdoms/foreign_registry');
const { worldDigest } = require('../src/modes/kingdoms/digest');
const { gateSettings } = require('../src/modes/kingdoms/foreign_reward');
const { loadConfig } = require('../src/config');

const ROOT = path.resolve(__dirname, '..');

// A deterministic fixture policy (a tiny LCG, never Math.random), 64 -> 64 -> 32 -> 8.
function fixturePolicy(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 2 ** 32 - 0.5) * 0.6;
  };
  const sizes = [OBSERVATION_SIZE, 64, 32, 8];
  const layers = sizes.slice(1).map((size, index) => ({
    weights: Array.from({ length: size }, () => Array.from({ length: sizes[index] }, next)),
    bias: Array.from({ length: size }, next), activation: index === sizes.length - 2 ? 'linear' : 'tanh' }));
  return validatePolicy({ format: 'nodedwarves-foreign-policy', version: 1,
    observation: { version: OBSERVATION_VERSION, size: OBSERVATION_SIZE, hash: OBSERVATION_HASH }, slots: 8, layers });
}

function settingsIn(directory) {
  const config = structuredClone(require('../config.json'));
  config.kingdoms.enabled = true;
  config.kingdoms.executor = { ...config.kingdoms.executor, mode: 'serial' };
  config.kingdoms.atlas = { ...config.kingdoms.atlas, holds: 3 };
  config.kingdoms.foreign = { ...config.kingdoms.foreign, policy: 'promoted',
    policyPath: path.join(directory, 'foreign_best.json'), historyDir: path.join(directory, 'history') };
  return config;
}

// The digest of seed 11 after 1,200 ticks with whatever the registry promotes (the rules when nothing is).
function playPromoted(config) {
  const settings = promotedHash(config) === 'rules'
    ? { ...config, kingdoms: { ...config.kingdoms, foreign: { ...config.kingdoms.foreign, policy: 'rules' } } } : config;
  const locations = autoAtlasSites(createWorldAtlas(settings, 11), 3);
  const world = createWorld(settings, { seed: 11, controller: 'council', preset: 'atlas', locations, scenario: 'balanced' });
  advanceWorld(world, 1200);
  return worldDigest(world).digest;
}

function registryContracts() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-registry-'));
  try {
    const config = settingsIn(directory);
    const files = [3, 9].map((seed) => {
      const file = path.join(directory, `candidate-${seed}.json`);
      fs.writeFileSync(file, JSON.stringify(fixturePolicy(seed)));
      return file;
    });
    assert.equal(promotedHash(config), 'rules');
    assert.throws(() => rollbackForeignPolicy(config), /No promoted/);
    const rules = playPromoted(config);
    const first = promoteForeignPolicy(config, files[0], { note: 'fixture' }, '2026-12-06T00:00:00.000Z');
    assert.equal(first.replaced, 'rules');
    const withFirst = playPromoted(config);
    const second = promoteForeignPolicy(config, files[1], {}, '2026-12-06T00:00:01.000Z');
    assert.equal(second.replaced, first.candidate);
    const withSecond = playPromoted(config);
    assert.notEqual(withFirst, withSecond);
    for (const hash of [first.candidate, second.candidate]) {
      assert(fs.existsSync(path.join(directory, 'history', `${hash}.json`)));
    }
    // Rollback replays the earlier world on the same seed, then the rules.
    assert.deepEqual(rollbackForeignPolicy(config, '2026-12-06T00:00:02.000Z'),
      { date: '2026-12-06T00:00:02.000Z', action: 'rollback', from: second.candidate, to: first.candidate });
    assert.equal(promotedHash(config), first.candidate);
    assert.equal(playPromoted(config), withFirst);
    assert.equal(rollbackForeignPolicy(config).to, 'rules');
    assert.equal(promotedHash(config), 'rules');
    assert.equal(playPromoted(config), rules);
    assert.deepEqual(readRegistry(config).map(({ action }) => action), ['promote', 'promote', 'rollback', 'rollback']);
    // A predecessor missing from the archive stops the rollback and leaves the promoted file in place.
    promoteForeignPolicy(config, files[0]);
    promoteForeignPolicy(config, files[1]);
    fs.rmSync(path.join(directory, 'history', `${first.candidate}.json`));
    assert.throws(() => rollbackForeignPolicy(config), /missing from the archive/);
    assert.equal(promotedHash(config), second.candidate);
    return { rules: rules.slice(0, 12), first: withFirst.slice(0, 12) };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function matrixContracts() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdoms-matrix-'));
  try {
    const file = path.join(directory, 'fixture.json');
    fs.writeFileSync(file, JSON.stringify(fixturePolicy(3)));
    const out = path.join(directory, 'matrix.json');
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'kingdoms_eval.js'), '--matrix', `rules,${file}`,
      '--worlds', '1', '--ticks', '300', '--workers', '2', '--out', out], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(Object.keys(report.conditions).sort(), ['config', 'configHash', 'engine', 'evaluator', 'gate']);
    assert.equal(report.conditions.gate.version, gateSettings(loadConfig()).version);
    // A job refuses an incomplete gate rule and a config or code other than the run's.
    const job = { seed: 1, scenario: 'balanced', mirrored: false, ticks: 100, sampleEvery: 100, gate: report.conditions.gate,
      expect: { configHash: report.conditions.configHash, engine: report.conditions.engine,
        evaluator: report.conditions.evaluator } };
    const runJob = (spec) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'kingdoms_eval.js'), '--job',
      JSON.stringify(spec)], { cwd: ROOT, encoding: 'utf8' });
    const changed = runJob({ ...job, expect: { ...job.expect, configHash: 'other' } });
    assert.notEqual(changed.status, 0);
    assert.match(changed.stderr, /conditions changed since the evaluation started \(configHash\)/);
    const incomplete = runJob({ ...job, gate: { version: 3, waterMonths: 2 } });
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /Invalid gate metric settings/);
    assert.deepEqual(report.cells.map(({ row, column }) => [row, column]),
      [['rules', 'rules'], ['rules', report.entries[1].label], [report.entries[1].label, report.entries[1].label]]);
    for (const cell of report.cells) {
      assert(cell.rowGate >= 0 && cell.rowGate <= 1 && cell.columnGate >= 0 && cell.columnGate <= 1);
      if (cell.row === cell.column) assert.equal(cell.difference.mean, 0);
    }
    return report.cells.length;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const replay = registryContracts();
const cells = matrixContracts();
console.log(`Seven Kingdoms league: PASS registry (promote, archive, rollback to ${replay.first} then rules ${replay.rules}),`
  + ` matrix ${cells} cells`);
