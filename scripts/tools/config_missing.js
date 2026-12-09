#!/usr/bin/env node
'use strict';

// Config keys the game reads but config.json does not hold (the `?path` entries of a config read trace,
// scripts/tools/config_trace.js). Such a read takes the value from a fallback in the code, or the key is
// misspelled: either way config.json no longer holds the value the game plays with.
//
// Usage:
//   NODE_OPTIONS="-r $PWD/scripts/tools/config_trace.js" CONFIG_TRACE_OUT=$PWD/trace.jsonl npm test
//   node scripts/tools/config_missing.js --trace trace.jsonl [--trace more.jsonl] [--json out.json]

const fs = require('fs');

// Parse --trace (repeatable) and --json.
function parseArgs(argv) {
  const options = { traces: [], json: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--trace') options.traces.push(argv[++i]);
    else if (argv[i] === '--json') options.json = argv[++i];
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  if (options.traces.length === 0) throw new Error('give at least one --trace file');
  return options;
}

// The missing paths of trace files, each with the number of traced processes that read it.
function missingReads(files) {
  const counts = new Map();
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      for (const entry of JSON.parse(line)) {
        if (!entry.startsWith('?')) continue;
        const key = entry.slice(1);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([path, processes]) => ({ path, processes }));
}

if (require.main === module) {
  const options = parseArgs(process.argv.slice(2));
  const rows = missingReads(options.traces);
  for (const row of rows) console.log(`${row.path}  (${row.processes})`);
  console.log(`[config_missing] ${rows.length} key(s) read but not in config.json`);
  if (options.json) fs.writeFileSync(options.json, `${JSON.stringify(rows, null, 2)}\n`);
}

module.exports = { missingReads };
