#!/usr/bin/env node
'use strict';

// Import cycle checker: builds the static graph of relative `require('./...')` calls under src/ (top-level and
// lazy in-function requires alike), finds its strongly connected components with Tarjan's algorithm and prints
// every cycle with the edges inside it. Exits 1 when any cycle exists. Used by
// scripts/test/test_architecture_contracts.js.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const REQUIRE_PATTERN = /require\(\s*["'](\.[^"']+)["']\s*\)/g;

// Every .js file under a folder, in a stable order.
function listSources(dir) {
  const files = [];
  const walk = (current) => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (full.endsWith('.js')) files.push(full);
    }
  };
  walk(dir);
  return files;
}

// Resolve a relative require target the way Node does for this codebase (file, file.js or folder index.js).
function resolveTarget(fromFile, request) {
  const base = path.resolve(path.dirname(fromFile), request);
  if (base.endsWith('.js') && fs.existsSync(base)) return base;
  if (fs.existsSync(`${base}.js`)) return `${base}.js`;
  if (fs.existsSync(path.join(base, 'index.js'))) return path.join(base, 'index.js');
  return base;
}

// The import graph of a source folder: file -> files it requires (inside the folder only).
function buildGraph(dir) {
  const files = listSources(dir);
  const known = new Set(files);
  const graph = new Map();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const targets = [];
    for (const match of text.matchAll(REQUIRE_PATTERN)) {
      const target = resolveTarget(file, match[1]);
      if (known.has(target) && !targets.includes(target)) targets.push(target);
    }
    graph.set(file, targets);
  }
  return graph;
}

// Strongly connected components with more than one file (or a file requiring itself), by Tarjan's algorithm.
function findCycles(graph) {
  let counter = 0;
  const stack = [];
  const onStack = new Set();
  const index = new Map();
  const low = new Map();
  const cycles = [];
  const visit = (node) => {
    index.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) || []) {
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node), low.get(next)));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node), index.get(next)));
      }
    }
    if (low.get(node) !== index.get(node)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    if (component.length > 1 || (graph.get(node) || []).includes(node)) cycles.push(component.sort());
  };
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return cycles;
}

// The cycles under a folder, each as its files and the edges between them, paths relative to the repository.
function importCycles(dir = path.join(ROOT, 'src')) {
  const graph = buildGraph(dir);
  return findCycles(graph).map((component) => {
    const members = new Set(component);
    const edges = [];
    for (const file of component) {
      for (const target of graph.get(file)) {
        if (members.has(target)) edges.push([path.relative(ROOT, file), path.relative(ROOT, target)]);
      }
    }
    return { files: component.map((file) => path.relative(ROOT, file)), edges };
  });
}

// Print the cycles and exit 1 when there is any.
function main() {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'src');
  const cycles = importCycles(dir);
  if (cycles.length === 0) {
    console.log(`No import cycle under ${path.relative(ROOT, dir) || '.'}.`);
    return;
  }
  for (const [n, cycle] of cycles.entries()) {
    console.log(`Cycle ${n + 1} (${cycle.files.length} files):`);
    for (const [from, to] of cycle.edges) console.log(`  ${from} -> ${to}`);
  }
  process.exitCode = 1;
}

if (require.main === module) main();

module.exports = { buildGraph, findCycles, importCycles };
