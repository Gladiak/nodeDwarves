#!/usr/bin/env node
'use strict';

// One side of the saves-between-engines contract (test_save_contracts.js), run on the terminal's Node and on the desktop
// window's Electron (ELECTRON_RUN_AS_NODE). `write <dir>` founds a colony, plays and saves it, then plays on;
// `read <dir>` loads what another engine wrote and plays on. Both print, as JSON, the colony's digest as saved and
// after the same further ticks, and the format label of the bytes this engine writes.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { encodeSave, decodeSave } = require('../../src/session/persistence');
const { serializeSave } = require('../../src/session/save_bytes');
const SEED = 101;
const BEFORE = Number(process.env.SAVE_PEER_BEFORE || 200);
const AFTER = Number(process.env.SAVE_PEER_AFTER || 200);

// Canonical content encoding independent of V8's integer/double storage choices: arrays, maps and sets keep their order, plain-object keys are sorted, shared references are
// numbered, -0, NaN and the infinities are spelled out.
function canonicalDigest(value) {
  const references = new Map();
  function encode(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'undefined') return ['undefined'];
    if (typeof item === 'bigint') return ['bigint', String(item)];
    if (typeof item === 'number') {
      if (Object.is(item, -0)) return ['number', '-0'];
      return Number.isFinite(item) ? item : ['number', String(item)];
    }
    if (typeof item !== 'object') throw new Error(`Unsupported ${typeof item}.`);
    if (references.has(item)) return ['reference', references.get(item)];
    references.set(item, references.size);
    if (item instanceof Map) return ['map', Array.from(item, ([key, entry]) => [encode(key), encode(entry)])];
    if (item instanceof Set) return ['set', Array.from(item, encode)];
    if (item instanceof ArrayBuffer) return ['buffer', Buffer.from(item).toString('base64')];
    if (ArrayBuffer.isView(item)) return ['typedArray', item.constructor.name, Array.from(item, encode)];
    if (Array.isArray(item)) return ['array', item.length, Object.keys(item).map((key) => [key, encode(item[key])])];
    return ['object', Object.getPrototypeOf(item) === null, Object.keys(item).sort().map((key) => [key, encode(item[key])])];
  }
  return crypto.createHash('sha256').update(JSON.stringify(encode(value))).digest('hex');
}

function main() {
  const [mode, directory] = process.argv.slice(2);
  const file = path.join(directory, 'colony.json');
  const play = (session, ticks) => { for (let tick = 0; tick < ticks; tick += 1) advanceGameSession(session); };
  let colony;
  if (mode === 'write') {
    const config = loadConfig();
    colony = createGameSession(config, buildRuntime(config.display, { columns: 120, rows: 40 }), { seed: SEED });
    play(colony, BEFORE);
    fs.writeFileSync(file, encodeSave(colony));
  } else colony = decodeSave(fs.readFileSync(file, 'utf8')).session;
  const result = { label: serializeSave(colony)[1], saved: canonicalDigest(colony) };
  play(colony, AFTER);
  result.played = canonicalDigest(colony);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main();
