#!/usr/bin/env node
'use strict';

// Config contracts (maintenance plan, E215): config.json is the one place the game's values live.
// 1. Every override block (the scenarios, the start-menu presets and their test templates, the World map's
//    colony rules, the training and evaluation profiles) names only paths config.json holds, so a renamed
//    or misspelled key fails here instead of being silently ignored.
// 2. `--set` refuses a path config.json does not hold.
// 3. Seeded games read no key that config.json lacks, but those listed in config_missing_allowed.json (each
//    read of a missing key takes its value from a fallback in the code); a new one fails, and so does a
//    listed one nobody reads any more, so the list only shrinks.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const ALLOWED_FILE = path.join(__dirname, 'config_missing_allowed.json');
const { loadConfig, hasConfigPath, unknownOverridePaths, applyConfigSets } = require(path.join(ROOT, 'src', 'config'));
const { beforeStruggle } = require('./before_struggle');

// Every override block of the config, with its name.
function overrideBlocks(config) {
  const blocks = [];
  for (const scenario of config.scenarios || []) {
    if (scenario && scenario.overrides) blocks.push([`scenarios.${scenario.name}`, scenario.overrides]);
  }
  for (const preset of (config.startup && config.startup.scenarios) || []) {
    if (preset && preset.overrides) blocks.push([`startup.scenarios.${preset.id}`, preset.overrides]);
    for (const key of (preset && preset.test_template && preset.test_template.paths) || []) {
      blocks.push([`startup.scenarios.${preset.id}.test_template`, { [key]: null }]);
    }
  }
  const kingdoms = config.kingdoms || {};
  if (kingdoms.colonyOverrides) blocks.push(['kingdoms.colonyOverrides', kingdoms.colonyOverrides]);
  const training = (config.ai && config.ai.training) || {};
  if (training.configOverrides) blocks.push(['ai.training.configOverrides', training.configOverrides]);
  if (training.evalOverrides) blocks.push(['ai.training.evalOverrides', training.evalOverrides]);
  return blocks;
}

function testOverrideBlocks() {
  const config = loadConfig();
  const blocks = overrideBlocks(config);
  assert.ok(blocks.length >= 40, `expected the scenario and profile blocks, found ${blocks.length}`);
  const unknown = [];
  for (const [name, block] of blocks) {
    for (const key of unknownOverridePaths(config, block)) unknown.push(`${name}: ${key}`);
  }
  assert.deepStrictEqual(unknown, [], `override paths config.json does not hold:\n  ${unknown.join('\n  ')}`);
}

function testStrictSets() {
  const config = loadConfig();
  assert.ok(hasConfigPath(config, 'fishing.enabled'));
  assert.ok(hasConfigPath(config, 'startup.scenarios.0.id'));
  assert.ok(!hasConfigPath(config, 'fishing.enabeld'));
  const local = applyConfigSets(structuredClone(config), ['fishing.intensity=0.2', 'startup.scenarios.0.seed=7']);
  assert.strictEqual(local.fishing.intensity, 0.2);
  assert.strictEqual(local.startup.scenarios[0].seed, 7);
  assert.throws(() => applyConfigSets(structuredClone(config), ['fishing.intensityy=0.2']), /not in config\.json/);
  assert.throws(() => applyConfigSets(structuredClone(config), ['noSuchSection.x=1']), /not in config\.json/);
  assert.throws(() => applyConfigSets(structuredClone(config), ['fishing.intensity']), /path=value/);
}

// Play seeded games with the config read tracer and return the missing keys they read: the game as it is, and the
// larger colonies of the game before STRUGGLE.md, which reach more of its systems.
function tracedMissingReads(games, ticks) {
  const { install, takeReads } = require(path.join(ROOT, 'scripts', 'tools', 'config_trace'));
  install();
  const { buildRuntime } = require(path.join(ROOT, 'src', 'runtime'));
  const { createInitialState } = require(path.join(ROOT, 'src', 'state'));
  const { stepState } = require(path.join(ROOT, 'src', 'simulation'));
  for (const [seed, prepare] of games) {
    const config = prepare(loadConfig());
    config.display.terrain.seed = seed;
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const nativeRandom = Math.random;
    let a = seed >>> 0;
    Math.random = () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try {
      const state = createInitialState(config, runtime);
      for (let tick = 0; tick < ticks; tick += 1) stepState(state, config, runtime, null);
    } finally {
      Math.random = nativeRandom;
    }
  }
  return [...takeReads()].filter((entry) => entry.startsWith('?')).map((entry) => entry.slice(1)).sort();
}

function testMissingReads() {
  const seen = tracedMissingReads([[101, beforeStruggle], [606, beforeStruggle], [101, (config) => config]], 6000);
  const allowed = JSON.parse(fs.readFileSync(ALLOWED_FILE, 'utf8'));
  if (process.env.CONFIG_MISSING_WRITE === '1') {
    fs.writeFileSync(ALLOWED_FILE, `${JSON.stringify(seen, null, 2)}\n`);
    console.log(`[config] wrote ${seen.length} allowed missing key(s)`);
    return;
  }
  const allowedSet = new Set(allowed);
  const seenSet = new Set(seen);
  const added = seen.filter((key) => !allowedSet.has(key));
  const gone = allowed.filter((key) => !seenSet.has(key));
  assert.deepStrictEqual(added, [], 'the game reads keys config.json does not hold (add them to config.json, or fix the '
    + `name):\n  ${added.join('\n  ')}`);
  assert.deepStrictEqual(gone, [], 'keys in config_missing_allowed.json no longer read: remove them from the list '
    + `(CONFIG_MISSING_WRITE=1 rewrites it):\n  ${gone.join('\n  ')}`);
}

testOverrideBlocks();
testStrictSets();
testMissingReads();
console.log('[config] override blocks, strict sets and missing reads: ok');
