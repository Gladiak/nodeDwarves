#!/usr/bin/env node
'use strict';

// Roll the promoted Seven Kingdoms foreign policy back to the one its promotion replaced (`npm run
// kingdoms:rollback`, M7), or list the registry (`--list`). The rules council comes back when the first
// promoted policy is rolled back. Every rollback is appended to models/kingdoms/registry.jsonl.
//   node scripts/kingdoms_rollback.js [--list] [--config <file>]

const { parseArgs } = require('node:util');
const { loadConfig } = require('../src/config');
const { promotedHash, readRegistry, rollbackForeignPolicy } = require('../src/modes/kingdoms/foreign_registry');

function main() {
  const { values } = parseArgs({ options: { list: { type: 'boolean', default: false }, config: { type: 'string' } } });
  const config = loadConfig(values.config);
  if (values.list) {
    const lines = readRegistry(config);
    if (!lines.length) process.stdout.write('[kingdoms:rollback] the registry is empty: the rules council plays.\n');
    for (const line of lines) {
      const text = line.action === 'rollback'
        ? `rollback ${line.from.slice(0, 12)} -> ${line.to.slice(0, 12)}`
        : `promote  ${line.candidate.slice(0, 12)} (replaced ${String(line.replaced).slice(0, 12)})`;
      process.stdout.write(`[kingdoms:rollback] ${line.date} ${text}\n`);
    }
    process.stdout.write(`[kingdoms:rollback] promoted now: ${promotedHash(config).slice(0, 12)}\n`);
    return;
  }
  const record = rollbackForeignPolicy(config);
  process.stdout.write(`[kingdoms:rollback] ${record.from.slice(0, 12)} -> ${record.to.slice(0, 12)}`
    + `${record.to === 'rules' ? ' (the rules council plays again)' : ''}\n`);
}

try {
  main();
} catch (error) {
  console.error(`[kingdoms:rollback] ${error.message}`);
  process.exitCode = 1;
}
