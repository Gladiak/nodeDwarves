#!/usr/bin/env node
'use strict';

// Architecture contracts: no import cycle under src/ (relative requires, top-level and lazy alike, checked by
// scripts/tools/import_cycles.js), the checker itself finding a cycle in a small graph, and the game v2 task
// providers registered exactly in their declared order (economy/v2_tasks.js `PROVIDER_ORDER`), so the order in
// which they offer work never follows which module happens to be required first.

const assert = require('node:assert/strict');
const path = require('path');
const { findCycles, importCycles } = require('../tools/import_cycles');

const ROOT = path.resolve(__dirname, '..', '..');

// The checker finds a three-file loop and a self-import, and nothing in a tree.
function checkerContracts() {
  const loop = new Map([['a', ['b']], ['b', ['c']], ['c', ['a', 'd']], ['d', []], ['e', ['e']]]);
  assert.deepEqual(findCycles(loop), [['a', 'b', 'c'], ['e']]);
  const tree = new Map([['a', ['b', 'c']], ['b', ['c']], ['c', []]]);
  assert.deepEqual(findCycles(tree), []);
}

// No module under src/ reaches itself through its requires.
function noCycleContracts() {
  const cycles = importCycles(path.join(ROOT, 'src'));
  const text = cycles.map((cycle) => `${cycle.files.join(', ')}\n${cycle.edges.map(([a, b]) => `  ${a} -> ${b}`).join('\n')}`);
  assert.equal(cycles.length, 0, `import cycles under src/:\n${text.join('\n')}`);
}

// Every task provider the simulation registers is listed in PROVIDER_ORDER, and they offer work in that order.
function providerOrderContracts() {
  require(path.join(ROOT, 'src', 'simulation'));
  const { PROVIDER_ORDER, taskProviderNames } = require(path.join(ROOT, 'src', 'simulation', 'economy', 'v2_tasks'));
  assert.deepEqual(taskProviderNames(), PROVIDER_ORDER);
}

checkerContracts();
noCycleContracts();
providerOrderContracts();
console.log('Architecture: PASS import-cycle checker, no import cycle under src/, task provider order');
