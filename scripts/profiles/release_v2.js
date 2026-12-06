#!/usr/bin/env node
'use strict';

// Game v2 release (STRATEGY.md G1/G4): writes the v2 profile (`scripts/profiles/v2_profile.js` V2_SETS) into config.json in
// place. Only the values the profile sets change: each value's text span is found with a small JSON tokenizer and
// replaced, so the rest of the file keeps its formatting. `--check` reports what would change without writing.
//
// Usage: node scripts/profiles/release_v2.js [--check]

const fs = require('fs');
const path = require('path');
const { V2_SETS } = require('./v2_profile');

const CONFIG = path.join(__dirname, '..', '..', 'config.json');

// Map every value path (dot-joined object keys and array indices) to its [start, end) span in the text.
function valueSpans(text) {
  const spans = new Map();
  let i = 0;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };
  const str = () => { const start = i; i += 1; while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1; i += 1; return JSON.parse(text.slice(start, i)); };
  function value(p) {
    ws();
    const start = i;
    const ch = text[i];
    if (ch === '{') {
      i += 1; ws();
      if (text[i] === '}') { i += 1; } else {
        for (;;) {
          ws(); const key = str(); ws(); i += 1; // colon
          value(p ? `${p}.${key}` : key);
          ws();
          if (text[i] === ',') { i += 1; continue; }
          i += 1; break;
        }
      }
    } else if (ch === '[') {
      i += 1; ws();
      if (text[i] === ']') { i += 1; } else {
        for (let index = 0; ; index += 1) { value(p ? `${p}.${index}` : String(index)); ws(); if (text[i] === ',') { i += 1; continue; } i += 1; break; }
      }
    } else if (ch === '"') {
      str();
    } else {
      while (i < text.length && !/[\s,\]}]/.test(text[i])) i += 1;
    }
    if (p) spans.set(p, [start, i]);
  }
  value('');
  return spans;
}

// Format a value at the indentation of its line: scalars as JSON, short primitive arrays inline, objects 2-space.
function format(value, indent) {
  const next = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every((x) => x === null || typeof x !== 'object')) {
      const inline = `[${value.map((x) => JSON.stringify(x)).join(', ')}]`;
      if (inline.length + indent.length <= 100) return inline;
    }
    return `[\n${value.map((x) => next + format(x, next)).join(',\n')}\n${indent}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    return `{\n${keys.map((k) => `${next}${JSON.stringify(k)}: ${format(value[k], next)}`).join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value);
}

function parseSet(entry) {
  const index = entry.indexOf('=');
  let value = entry.slice(index + 1);
  try { value = JSON.parse(value); } catch (error) { /* raw string */ }
  return { path: entry.slice(0, index), value };
}

function main() {
  const check = process.argv.includes('--check');
  let text = fs.readFileSync(CONFIG, 'utf8');
  const spans = valueSpans(text);
  const edits = [];
  for (const entry of V2_SETS) {
    const { path: key, value } = parseSet(entry);
    const span = spans.get(key);
    if (!span) throw new Error(`config.json has no ${key}`);
    const lineStart = text.lastIndexOf('\n', span[0]) + 1;
    const indent = text.slice(lineStart).match(/^\s*/)[0];
    const current = JSON.parse(text.slice(span[0], span[1]));
    if (JSON.stringify(current) === JSON.stringify(value)) continue;
    edits.push({ key, span, replacement: format(value, indent) });
  }
  for (const edit of edits.sort((a, b) => b.span[0] - a.span[0])) {
    text = text.slice(0, edit.span[0]) + edit.replacement + text.slice(edit.span[1]);
  }
  JSON.parse(text);
  process.stdout.write(`[release-v2] ${edits.length} of ${V2_SETS.length} profile values ${check ? 'would change' : 'written'}\n`);
  if (!check) fs.writeFileSync(CONFIG, text);
}

main();
