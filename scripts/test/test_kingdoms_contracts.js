#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const baseConfig = require('../../config.json');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { getSaveSettings, saveGame } = require('../../src/session/persistence');
const { loadPolicy } = require('../../src/ai_policy');
const { showStartMenu } = require('../../src/runtime/start_menu');
const {
  advanceWorld, buildLocalRuntime, buildWorldPlan, colonyConfig, createWorld,
} = require('../../src/modes/kingdoms/world');
const { playKingdoms } = require('../../src/modes/kingdoms/launch');
const { renderKingdomsFrame } = require('../../src/render/kingdoms');
const {
  atlasSiteIssue, autoAtlasSites, buildAtlasTerrain, createWorldAtlas, suggestAtlasSite,
} = require('../../src/modes/kingdoms/atlas');
const { sitePickerStep } = require('../../src/render/kingdoms/site_picker');
const { stripAnsi } = require('../../src/utils');
const { assertSessionEqual } = require('./test_save_contracts');

function configForTests(language = 'en') {
  const config = structuredClone(baseConfig);
  config.kingdoms.enabled = true;
  // These contracts read and edit colonies in this thread: the serial oracle (the pool has its own contracts).
  config.kingdoms.executor = { ...config.kingdoms.executor, mode: 'serial' };
  config.display.language = language;
  config.display.tickMs = 60000; // Only the explicit step key advances the world in input tests.
  config.startup.menu.animations.enabled = false;
  return config;
}

function terminal() {
  const input = new EventEmitter();
  Object.assign(input, { isTTY: true, setEncoding() {}, setRawMode() {}, resume() {} });
  const output = new EventEmitter();
  let latest = '';
  Object.assign(output, { columns: 80, rows: 24, write(text) {
    if (text.startsWith('\x1b[H')) latest = stripAnsi(text.slice(3));
  } });
  return {
    input, output,
    frame: () => latest,
    key: (text) => input.emit('data', text),
    clean() {
      assert.equal(input.listenerCount('data'), 0);
      assert.equal(output.listenerCount('resize'), 0);
    },
  };
}

function assertFits(term) {
  const lines = term.frame().split('\n');
  assert.equal(lines.length, term.output.rows - 1);
  for (const line of lines) assert.equal(Array.from(line).length, term.output.columns);
}

async function menuContracts(directory) {
  const config = configForTests('it');
  const settings = { ...getSaveSettings(config), directory };
  const begin = (term, settingsConfig = config) => showStartMenu(settingsConfig, settings, {
    input: term.input, output: term.output, previews: false, drawSeed: () => 101,
  });
  const off = terminal();
  const disabled = begin(off, { ...config, kingdoms: { enabled: false } });
  assert.doesNotMatch(off.frame(), /Sette Regni/);
  off.key('k');
  assert.doesNotMatch(off.frame(), /Nuovo mondo/);
  off.key('n\r');
  assert.deepEqual(await disabled, { scenarioId: 'free', seed: 101 });
  off.clean();

  const term = terminal();
  const choice = begin(term);
  // The home screen: Continue, then one door per way to play; with nothing saved it opens on One colony.
  assert.match(term.frame(), /Continua[^\n]*nessuna partita salvata[^\n]*\n[^\n]*► Una colonia[^\n]*\n[^\n]*I Sette Regni/);
  term.key('\x1b[A\x1b[A\x1b[A');
  assert.match(term.frame(), /Personalizza le impostazioni del gioco\./);
  term.key('\x1b[B\x1b[B\x1b[B\x1b[B');
  term.key('\r');
  // No saved world yet: the screen opens on New world, its groups and settings in place.
  assert.match(term.frame(), /► Nuovo mondo/);
  for (const text of [/GIOCA/, /IL PROSSIMO MONDO/, /Tipo di mondo/, /Il regno rinato/, /◄ 101 ►/, /◄ Bilanciato ►/, /◄ Policy IA ►/]) {
    assert.match(term.frame(), text);
  }
  assertFits(term);
  term.key('\x1b');
  await delay(120);
  term.key('\r'); // Return focuses the mode's main-menu row.
  assert.match(term.frame(), /► Nuovo mondo/);
  term.key('\x1b[B\x1b[B\r4294967296\r'); // Past the kind of world to the seed: one above uint32.
  assert.match(term.frame(), /Inserisci un seme/);
  term.key('\x7f'.repeat(10) + '0\r'); // Seed zero must become the launch seed.
  assert.match(term.frame(), /◄ 0 ►/);
  term.key('\x1b[C'); // → rolls a new seed, ← steps back to the one before it.
  assert.doesNotMatch(term.frame(), /◄ 0 ►/);
  term.key('\x1b[D');
  assert.match(term.frame(), /◄ 0 ►/);
  term.key('\x1b[B\x1b[C');
  assert.match(term.frame(), /Scenario +Crisi regionale/); // Too long for its arrows at 80 columns.
  term.key('\x1b[D');
  assert.match(term.frame(), /◄ Bilanciato ►/);
  term.key('\x1b[B\r');
  assert.match(term.frame(), /◄ Consiglio ►/);
  assert.doesNotMatch(term.frame(), /Duel/); // The two-hold Duel was removed before game 3.4.0.
  // The kind of world: → turns the realm reborn into seven colonies and back.
  term.key('\x1b[A\x1b[A\x1b[A\x1b[C');
  assert.match(term.frame(), /Sette colonie/);
  term.key('\x1b[C');
  assert.match(term.frame(), /Il regno rinato/);
  term.key('\x1b[A\r'); // Up to New world: the site picker on seed zero.
  assert.match(term.frame(), /MAPPA DEL MONDO/);
  term.key('a\r'); // Every hold placed automatically, then founded with the chosen seed and government.
  const founded = await choice;
  assert.equal(founded.mode, 'kingdoms');
  assert.deepEqual({ ...founded.spec, locations: undefined },
    { seed: 0, controller: 'council', preset: 'atlas', locations: undefined, scenario: 'balanced', kind: 'realm' });
  assert.equal(founded.spec.locations.length, config.kingdoms.atlas.holds);
  term.clean();

  const session = createGameSession(config, { gridWidth: 120, gridHeight: 40 }, { seed: 42 });
  saveGame(session, settings);
  for (const shortcut of ['n', 'c', 'l', 'o', 'q']) {
    const classic = terminal();
    const result = begin(classic);
    classic.key(shortcut);
    if (shortcut === 'n') classic.key('\r');
    if (shortcut === 'o') assert.match(classic.frame(), /OPZIONI/);
    if (shortcut === 'l') {
      assert.match(classic.frame(), /ARCHIVI DELLA ROCCA/);
      classic.key('\r');
    }
    if (shortcut === 'o') classic.key('q');
    if (shortcut === 'n') assert.deepEqual(await result, { scenarioId: 'free', seed: 101 });
    else if (shortcut === 'c' || shortcut === 'l') assert.equal((await result).loaded.session.id, session.id);
    else assert.equal(await result, null);
    classic.clean();
  }

  // The colony door (U): continue the colony, a new one or the archive; Esc goes back one screen at a time.
  const door = terminal();
  const doorResult = begin(door);
  assert.match(door.frame(), /► Continua[^\n]*Colonia libera/, 'the home screen opens on Continue with a save');
  door.key('u');
  assert.match(door.frame(), /UNA COLONIA/);
  assert.match(door.frame(), /► Continua colonia[^\n]*\n[^\n]*Nuova colonia[^\n]*\n[^\n]*Archivio colonie/);
  door.key('n');
  assert.match(door.frame(), /FONDA UNA NUOVA ROCCA/);
  const back = async () => { door.key('\x1b'); await new Promise((resolve) => setTimeout(resolve, 150)); };
  await back();
  assert.match(door.frame(), /UNA COLONIA/);
  assert.match(door.frame(), /► Nuova colonia/, 'Esc from the scenario list returns to its row in the colony door');
  await back();
  assert.match(door.frame(), /UNA MONTAGNA TI ATTENDE/);
  assert.match(door.frame(), /► Una colonia/);
  door.key('u\r');
  assert.equal((await doorResult).loaded.session.id, session.id);
  door.clean();
}

function assertAtlasFrame(term) {
  assertFits(term);
  const rows = term.frame().split('\n').slice(2, -2);
  assert(rows.every((row) => row.trim().length > 0), 'The terrain must fill the vertical viewport');
  assert(rows.every((row) => !row.startsWith(' ') && !row.endsWith(' ')), 'The terrain must reach both edges');
  assert(rows.every((row) => !/\[\d+(?:;\d+)*m?/.test(row)), 'Partial ANSI colour sequences must not appear as terrain');
}

async function atlasContracts(directory) {
  const config = configForTests('it');
  config.kingdoms.atlas.holds = 2; // The M2 two-hold World map; seven holds are checked in test_kingdoms_world.js.
  const term = terminal();
  term.output.columns = 190;
  term.output.rows = 60;
  const start = showStartMenu(config, { ...getSaveSettings(config), directory }, {
    input: term.input, output: term.output, previews: false, drawSeed: () => 101,
  });
  let choice;
  try {
    term.key('k\r');
    // The picker opens on the suggested site for the first hold; arrows move it one map cell.
    assert.match(term.frame(), /MAPPA DEL MONDO/);
    assert.match(term.frame(), /Rocca 1 di 2/);
    assert.match(term.frame(), /Buon terreno per una rocca/);
    assertAtlasFrame(term);
    const atlas = createWorldAtlas(config, 101);
    const original = suggestAtlasSite(atlas, []);
    const step = sitePickerStep(atlas, 190, 59);
    const before = term.frame();
    term.key('\x1b[C');
    assert.notEqual(term.frame(), before);
    term.key('\x1b[D');
    assert.equal(term.frame(), before);
    term.key('\x1b[1;2C'); // Shift jumps several cells; Tab goes back to the suggested site.
    assert.notEqual(term.frame(), before);
    term.key('\t');
    assert.equal(term.frame(), before);
    term.key('\r');
    assert.match(term.frame(), /Rocca 2 di 2/);
    const second = suggestAtlasSite(atlas, [original]);
    term.key('\r');
    assert.match(term.frame(), /Tutte le 2 rocche hanno un sito/);
    assert.match(term.frame(), /Ironhold/);
    assert.match(term.frame(), /Stonepeak/);
    assertAtlasFrame(term);
    term.key('\x7f'); // Backspace takes the last hold back.
    assert.match(term.frame(), /Rocca 2 di 2/);
    term.key('\r');
    assert(step.x >= 1 && step.y >= 1);
    term.key('\r');
    choice = await start;
    assert.deepEqual(choice, { mode: 'kingdoms', spec: { seed: 101, controller: 'policy', preset: 'atlas',
      locations: [original, second], scenario: 'balanced', kind: 'realm' } });
    term.clean();
  } finally {
    term.key('q');
    await start;
  }

  // The seven colonies' controls (the realm reborn has its own suite, test_kingdoms_realm.js).
  const world = createWorld(config, { ...choice.spec, kind: 'colonies' });
  const { atlas, sites } = world.plan;
  assert(atlas.width > sites[0].bounds.width && atlas.height > sites[0].bounds.height);
  assert(Math.abs(sites[0].location.x - sites[1].location.x) >= atlas.gridWidth);
  assert.equal(atlasSiteIssue(atlas, sites[0].location, [sites[0].location]), 'overlap');
  assert.equal(atlasSiteIssue(atlas, { x: 0, y: 0 }, []), 'edge');
  for (const { bounds, session } of world.kingdoms) {
    const expected = atlas.terrain.types.slice(bounds.y, bounds.y + bounds.height)
      .map((row) => row.slice(bounds.x, bounds.x + bounds.width));
    assert.deepEqual(session.state.terrain.types, expected);
    for (let y = 0; y < bounds.height; y += 1) {
      const start = (bounds.y + y) * atlas.width + bounds.x;
      assert.deepEqual(session.state.terrain.elevation.slice(y * bounds.width, (y + 1) * bounds.width),
        atlas.terrain.elevation.slice(start, start + bounds.width));
    }
  }
  const live = terminal();
  live.output.columns = 190;
  live.output.rows = 60;
  const playing = playKingdoms(world, config, live);
  try {
    assert.match(live.frame(), /Ironhold · Vista locale/);
    assertAtlasFrame(live);
    live.key('\t');
    assert.match(live.frame(), /Stonepeak · Vista locale/);
    live.key('l'); // The legend opens over the map, ←→ page it, Esc closes it before anything else.
    assert.match(live.frame(), /LEGENDA/);
    assert.match(live.frame(), /Pagina 1\/\d/);
    live.key('\x1b[C');
    assert.match(live.frame(), /Pagina 2\/\d/);
    live.key('\x1b');
    await delay(120);
    assert.doesNotMatch(live.frame(), /LEGENDA/);
    assert.match(live.frame(), /Stonepeak · Vista locale/);
    live.output.columns = 80;
    live.output.rows = 24;
    live.output.emit('resize');
    assertAtlasFrame(live);
    live.key('m');
    assert.match(live.frame(), /Mercato delle rocche/);
    assert.match(live.frame(), /CAROVANE IN VIAGGIO/);
    live.key('\x1b[C');
    assert.match(live.frame(), /1 rotta · 1 aperta/);
    assert.match(live.frame(), /Pagine +↑↓ +Scorri/);
    assertFits(live);
    live.key('\x1b');
    await delay(120);
    assert.match(live.frame(), /Stonepeak · Vista locale/);
    live.key('\x1b');
    await delay(120);
    assert.match(live.frame(), /Mappa del mondo/);
    assertAtlasFrame(live);
    live.key('q');
    assert.equal(await playing, 'quit');
    live.clean();
  } finally {
    live.key('q');
    await playing;
  }
  console.log('Seven Kingdoms atlas: PASS cursor sites, exact terrain windows, initial zoom, Tab, Esc and full-size views');
}

// A two-hold World map founded on the auto-placed sites of seed 101 (the World map is the only preset).
function twoHoldSpec(config, seed = 101, controller = 'council') {
  const locations = autoAtlasSites(createWorldAtlas(config, seed), 2);
  assert(locations, `seed ${seed} has room for two holds`);
  return { seed, controller, preset: 'atlas', locations, scenario: 'balanced' };
}

async function runtimeContracts(config) {
  const world = createWorld(config, twoHoldSpec(config));
  const before = structuredClone(world);
  const term = terminal();
  const playing = playKingdoms(world, config, term);
  try {
    // The world opens on the first hold's local view.
    assert.match(term.frame(), /Ironhold · Local view[ ═]+World tick 0/);
    term.key(' '); // Pause.
    assert.match(term.frame(), /Ironhold · Local view[ ═]+World tick 0[^\n]*\n[^]*PAUSED/);
    term.key('\t');
    assert.match(term.frame(), /Stonepeak · Local view[ ═]+World tick 0[^\n]*\n[^]*PAUSED/);
    term.output.columns = 120;
    term.output.rows = 40;
    term.output.emit('resize');
    assertFits(term);
    assert.deepEqual(world, before, 'Selection and resize must be read-only');
    term.key('.');
    assert.match(term.frame(), /Stonepeak · Local view[ ═]+World tick 1[^\n]*\n[^]*PAUSED/);
    assert.deepEqual(world.kingdoms.map(({ session }) => session.state.tick), [1, 1]);
    assert.equal(world.tick, 1);
    term.key('\x1b');
    await delay(120);
    assert.match(term.frame(), /World map[ ═]+/);
    term.key('\x1b');
    await delay(120);
    assert.match(term.frame(), /Esc again/);
    term.key('\x1b');
    assert.equal(await playing, 'back');
    term.clean();
    assert.equal(world.tick, 1, 'No tick advances during pause or menu exit');
  } finally {
    term.key('q');
    await playing;
  }
}

function worldContracts(config, full) {
  const disabled = { ...config, kingdoms: { ...config.kingdoms, enabled: false } };
  assert.throws(() => buildWorldPlan(disabled, { seed: 0, controller: 'council' }), /disabled/);
  assert.throws(() => buildWorldPlan(config, { seed: -1, controller: 'council' }), /seed/);
  assert.throws(() => buildWorldPlan(config, { seed: 0x100000000, controller: 'council' }), /seed/);
  assert.throws(() => buildWorldPlan(config, { seed: 0xffffffff, controller: 'council' }), /land sites/);
  assert.throws(() => buildWorldPlan(config, { ...twoHoldSpec(config), preset: 'duel' }), /Unknown Seven Kingdoms preset/);
  assert.throws(() => createWorld({ ...config, ai: {} }, twoHoldSpec(config, 101, 'policy')), /missing/);
  const seeds = full ? [0, 101, 202, 303, 404, 505, 606, 707, 808, 0xffffffff] : [0, 101];
  const ticks = full ? 1000 : 100;
  const policy = loadPolicy(config.ai.runtime.policyPath);
  assert(policy);
  // Without trade the holds share nothing: each colony plays exactly as alone on its own window of the atlas.
  const isolated = { ...config, kingdoms: { ...config.kingdoms,
    atlas: { ...config.kingdoms.atlas, trade: { ...config.kingdoms.atlas.trade, enabled: false } } } };
  const localConfig = colonyConfig(isolated); // The holds' config: local Age off and the World map's overrides.
  for (const controller of ['council', 'policy']) {
    for (const seed of seeds) {
      const spec = twoHoldSpec(isolated, seed, controller);
      const world = createWorld(isolated, spec);
      assert.equal(world.market, undefined);
      assert.deepEqual(world.plan, buildWorldPlan(isolated, spec));
      assert.notEqual(world.kingdoms[0].seed, world.kingdoms[1].seed);
      assert.notEqual(world.kingdoms[0].session.random, world.kingdoms[1].session.random);
      assert.equal(advanceWorld(world, ticks), ticks);
      const runtime = buildLocalRuntime(localConfig, world.plan);
      for (const site of world.plan.sites) {
        const { id, seed: localSeed } = site;
        const { session } = world.kingdoms.find((kingdom) => kingdom.id === id);
        const alone = createGameSession(localConfig, runtime, {
          seed: localSeed, scenarioId: 'free', policy: controller === 'policy' ? policy : null,
          terrain: buildAtlasTerrain(localConfig, runtime, world.plan.atlas, site),
        });
        for (let tick = 0; tick < ticks; tick += 1) advanceGameSession(alone);
        alone.id = session.id; // Archive IDs are allocated independently of gameplay.
        assertSessionEqual(session, alone, `${controller} seed ${seed}, ${id} at ${ticks}`);
      }
    }
  }
  const extinct = createWorld(isolated, twoHoldSpec(isolated, 0));
  extinct.kingdoms[0].session.state.dwarves.length = 0;
  advanceWorld(extinct);
  assert.deepEqual(extinct.kingdoms.map(({ session }) => session.state.tick), [0, 1]);
  extinct.kingdoms[1].session.state.dwarves.length = 0;
  assert.equal(advanceWorld(extinct), 1);
  console.log(`Seven Kingdoms: PASS ${seeds.length} seeds × 2 controllers × 2 holds at ${ticks} ticks`);
}

// The holds' colony config (E177): the local Age switched off, `kingdoms.colonyOverrides` applied to the holds only,
// the shared config untouched and an unknown path refused.
function colonyConfigContracts(config) {
  const plain = colonyConfig({ ...config, kingdoms: { ...config.kingdoms, colonyOverrides: {} } });
  assert.equal(plain.endgame.enabled, false);
  assert.equal(plain.waterWorks, config.waterWorks, 'no override: the sections are shared as before');
  const before = structuredClone(config);
  const local = colonyConfig({ ...config, kingdoms: { ...config.kingdoms,
    colonyOverrides: { 'waterWorks.gatherCost': true, 'waterWorks.buildCost.wood': 20 } } });
  assert.equal(local.waterWorks.gatherCost, true);
  assert.equal(local.waterWorks.buildCost.wood, 20);
  assert.equal(local.waterWorks.payAtStart, config.waterWorks.payAtStart);
  assert.deepEqual(config, before, 'the shared config is not written');
  assert.throws(() => colonyConfig({ ...config, kingdoms: { ...config.kingdoms, colonyOverrides: { 'waterWorks.nope': 1 } } }),
    /unknown config path/);
  // A path through an array keeps it an array, the shared one unwritten.
  const allowed = config.resources.terrainAllowed.water;
  assert(Array.isArray(allowed) && allowed.length > 0);
  const element = colonyConfig({ ...config, kingdoms: { ...config.kingdoms,
    colonyOverrides: { 'resources.terrainAllowed.water.0': 'override' } } });
  assert(Array.isArray(element.resources.terrainAllowed.water), 'an array stays an array');
  assert.deepEqual(element.resources.terrainAllowed.water, ['override', ...allowed.slice(1)]);
  assert.deepEqual(config, before, 'the shared config is not written');
  const world = createWorld({ ...config, kingdoms: { ...config.kingdoms, colonyOverrides: { 'waterWorks.gatherCost': true } } },
    twoHoldSpec(config));
  assert(world.kingdoms.every(({ session }) => session.config.waterWorks.gatherCost === true));
}

async function main() {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === '--full'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-kingdoms-'));
  try {
    await menuContracts(directory);
    await runtimeContracts(configForTests());
    await atlasContracts(directory);
    console.log('Seven Kingdoms: PASS menu and viewport, flag, keys, preview, seed, pause, step and teardown');
    colonyConfigContracts(configForTests());
    worldContracts(configForTests(), args.length > 0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
