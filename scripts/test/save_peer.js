#!/usr/bin/env node
'use strict';

// One side of the saves-between-engines contract (test_save_contracts.js), run on the terminal's Node and on the desktop
// window's Electron (ELECTRON_RUN_AS_NODE). `write <dir>` founds a colony and a World map world, plays and saves both,
// then plays on; `read <dir>` loads what another engine wrote and plays on. Both print, as JSON, the digests of each
// game as saved and after the same further ticks, and the format label of the bytes this engine writes.

const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { encodeSave, decodeSave } = require('../../src/session/persistence');
const { serializeSave } = require('../../src/session/save_bytes');
const { advanceWorld, createWorld } = require('../../src/modes/kingdoms/world');
const { autoAtlasSites, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
const { decodeWorld, encodeWorld } = require('../../src/modes/kingdoms/persistence');
const { canonicalDigest, worldDigest } = require('../../src/modes/kingdoms/digest');

const SEED = 101;
const BEFORE = Number(process.env.SAVE_PEER_BEFORE || 200);
const AFTER = Number(process.env.SAVE_PEER_AFTER || 200);

// Play a colony or a world on by whole ticks.
const playColony = (session, ticks) => { for (let tick = 0; tick < ticks; tick += 1) advanceGameSession(session); };
const playWorld = (world, ticks) => { for (let tick = 0; tick < ticks; tick += 10) advanceWorld(world, 10); };

function main() {
  const [mode, directory] = process.argv.slice(2);
  const files = { colony: path.join(directory, 'colony.json'), world: path.join(directory, 'world.json') };
  const config = loadConfig();
  let colony;
  let world;
  if (mode === 'write') {
    colony = createGameSession(config, buildRuntime(config.display, { columns: 120, rows: 40 }), { seed: SEED });
    playColony(colony, BEFORE);
    fs.writeFileSync(files.colony, encodeSave(colony));
    const locations = autoAtlasSites(createWorldAtlas(config, SEED), 2);
    world = createWorld(config, { seed: SEED, controller: 'council', preset: 'atlas', locations, scenario: 'balanced' });
    playWorld(world, BEFORE);
    fs.writeFileSync(files.world, encodeWorld(world));
  } else {
    colony = decodeSave(fs.readFileSync(files.colony, 'utf8')).session;
    world = decodeWorld(fs.readFileSync(files.world, 'utf8'), config).world;
  }
  const result = { label: serializeSave(colony)[1], saved: { colony: canonicalDigest(colony), world: worldDigest(world).digest } };
  playColony(colony, AFTER);
  playWorld(world, AFTER);
  result.played = { colony: canonicalDigest(colony), world: worldDigest(world).digest };
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main();
