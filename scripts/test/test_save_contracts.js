#!/usr/bin/env node
'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');
const { isDeepStrictEqual } = require('util');
const baseConfig = require('../../config.json');
const { createGameSession, advanceGameSession, resolveScenario } = require('../../src/session/game_session');
const { createSessionRandom, withSessionRandom } = require('../../src/session/session_random');
const { encodeSave, decodeSave, getSaveSettings, saveGame, loadGame, listSavedGames, deleteSavedGame, buildPreviewMap, getPreviewSize } = require('../../src/session/persistence');
const { buildRuntime, getTerminalSize } = require('../../src/runtime');
const { renderStartMenu, showStartMenu } = require('../../src/runtime/start_menu');
const { describeScenarioPreview, computeScenarioPreview, startPreviewWorker, colonyPreview } = require('../../src/runtime/scenario_preview');
const { getMenuOptions, readPreferences, writePreferences, withPreferences, applyPreferences, displayChoices, refreshPresentation } = require('../../src/session/preferences');
const gameVersion = require('../../src/session/game_version');
const { getMenuSettings, dimCell } = require('../../src/render/start_menu');
const { mapBackground } = require('../../src/render/map/cartography');
const { createTimeControls, resetTimeControlsForTransition, observeStoryFocus } = require('../../src/runtime/time_controls');
const { runEndgameReset } = require('../../src/simulation/conflict/endgame');
const { buildCurrentChronicleSnapshot } = require('../../src/simulation/narrative/chronicle');
const events = require('../../src/simulation/narrative/endgame_events');
const { loadPolicy, selectAction } = require('../../src/ai_policy');
const { writeTestPolicy } = require('./test_policy_fixture');
const { buildObservation } = require('../../src/ai/observation');
const { createTerrain } = require('../../src/state/terrain');
const { updateSeason } = require('../../src/simulation/season');
const { buildGridBase } = require('../../src/render/map/grid');
const { getColorConfig } = require('../../src/render/colors');
const { buildAgeSummary } = require('../../src/render/map/transition');

const runtime = { gridWidth: 60, gridHeight: 30, playableArea: 1800,
  totalWidth: 60, totalHeight: 30, frameEnabled: false, mapInset: null };
const appSource = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'runtime', 'game_app.js'), 'utf8');

// Use the real terminal transition and presentation functions without starting the app.
function appHelpers(session) {
  const context = {
    session, structuredClone, Date, createTimeControls, resetTimeControlsForTransition,
    timeControls: createTimeControls(session.config), buildCurrentChronicleSnapshot,
    DEFAULT_ENDGAME_MESSAGES: ['The caravan departs.'], runEndgameReset, buildAgeSummary,
    ...events,
    ensureInspectState() {}, ensureLegendState() {}, ensureTelemetryPanelState() {},
    ensureWarriorPanelState() {}, ensureEventLogState() {}, ensureSaveMapState() {},
    writeAnnals() {}, // The Annals' page at an Age end has its own contracts (test_annals_contracts.js).
    closeSaveMap(state) { Object.assign(state.ui.saveMap, { open: false, busy: false, message: '', closeAtMs: 0 }); },
    clampUnit: (value) => Math.min(1, Math.max(0, Number(value || 0))),
  };
  const source = appSource.slice(appSource.indexOf('function getTransitionState('),
    appSource.indexOf('// Function: buildFailureMessage.'))
    + appSource.slice(appSource.indexOf('function capturePresentation('), appSource.indexOf('// Save only at frame boundaries'))
    + appSource.slice(appSource.indexOf('function parseStartupOptions('), appSource.indexOf('// Store wall-clock protection'));
  // Compile repository functions in this realm so prototype identity remains meaningful.
  return Function(...Object.keys(context), `${source}\nreturn { startEndgameTransition, advanceEndgameTransition, capturePresentation, restorePresentation, parseStartupOptions };`)(...Object.values(context));
}

// Fail compactly for large worlds while checking all saved state, not just counters.
function assertSessionEqual(actual, expected, label) {
  assert(isDeepStrictEqual(actual, expected), `${label}: complete session differs`);
  for (const dwarf of actual.state.dwarves) {
    if (!dwarf.job) continue;
    const expectedJob = expected.state.jobs.find((job) => job === expected.state.dwarves.find((entry) => entry.id === dwarf.id)?.job);
    if (expectedJob) assert(actual.state.jobs.includes(dwarf.job), 'Shared live job reference was detached');
  }
}

// Interpret terminal background colors so foreground resets cannot hide grey text patches.
function readBackgroundCells(frame) {
  let background = 'terminal-default';
  let foreground = 'terminal-default';
  const rows = [[]];
  for (const token of frame.match(/\x1b\[[0-9;]*m|[^\x1b]/gu) || []) {
    if (token.startsWith('\x1b')) {
      const codes = token.slice(2, -1).split(';').map(Number);
      for (let index = 0; index < codes.length; index += 1) {
        const code = codes[index];
        if (code === 0 || code === 49) background = 'terminal-default';
        if (code === 0 || code === 39) foreground = 'terminal-default';
        if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) foreground = `ansi:${code}`;
        if ((code === 38 || code === 48) && codes[index + 1] === 2) {
          if (code === 48) background = codes.slice(index + 2, index + 5).join(',');
          else foreground = codes.slice(index + 2, index + 5).join(',');
          index += 4;
        } else if ((code === 38 || code === 48) && codes[index + 1] === 5) {
          if (code === 48) background = `indexed:${codes[index + 2]}`;
          else foreground = `indexed:${codes[index + 2]}`;
          index += 2;
        }
      }
    } else if (token === '\n') rows.push([]);
    else rows[rows.length - 1].push({ char: token, background, foreground });
  }
  return rows;
}

// Compare visible atlas terrain with the gameplay renderer, including seasonal and theme overrides.
function homeTerrainPaletteContracts() {
  const model = { title: 'A MOUNTAIN AWAITS', selected: 0, items: [{ label: '[N] New colony' }] };
  const width = 140; const height = 60;
  for (const variant of ['active-theme', 'custom-theme', 'seasons-disabled']) {
    const config = structuredClone(baseConfig);
    config.display.terrain.seed = config.startup.background_seed;
    if (variant === 'seasons-disabled') config.seasons.enabled = false;
    if (variant === 'custom-theme') {
      config.display.themes[config.display.theme].colors.map.terrain_forest_winter_ice = '\x1b[38;2;110;140;150m';
    }
    const mapRuntime = { gridWidth: width, gridHeight: height, mapInset: null };
    const terrain = withSessionRandom(createSessionRandom(707), () => createTerrain(config, mapRuntime));
    const gameState = { terrain, tick: 1, roads: null };
    updateSeason(gameState, config);
    const gameplay = buildGridBase(gameState, config, mapRuntime, getColorConfig(config), '.');
    // The home atlas is the gameplay palette dimmed by startup.menu.background_dim, the cartography's backgrounds
    // fading towards the map's own by the same factor (E251).
    const dim = getMenuSettings(config).backgroundDim;
    const ground = mapBackground(config);
    const expected = readBackgroundCells(gameplay.map((row) => row.map((cell) => dimCell(cell, dim, ground)).join('')).join('\n'));
    const actual = readBackgroundCells(renderStartMenu(model, width, height, config));
    // These rows are above the gatehouse, villages and decorative road network.
    for (let y = 1; y <= 10; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        assert.deepEqual(actual[y][x], expected[y][x], `${variant}: home/game terrain mismatch at ${x},${y}`);
      }
    }
  }
}

// Check the actual colored gatehouse: every bar shares one background across letters and padding.
function gatehouseContracts() {
  const model = { screen: 'main', title: 'A MOUNTAIN AWAITS', selected: 0, message: '', items: [
    { label: 'New colony', hotkey: 'N', detail: 'Choose a free colony or a configured scenario.' },
    { label: 'Continue', hotkey: 'C', hint: 'Free colony \u00b7 C1 \u00b7 12 \u263b' },
    { label: 'Load colony', hotkey: 'L', hint: '3 archives' }, { label: 'Options', hotkey: 'O' }, { label: 'Quit', hotkey: 'Q' },
  ] };
  const config = structuredClone(baseConfig);
  // The active theme's colours sit over display.colors, so the reset goes where menu_text resolves.
  const themeMap = (((config.display.themes || {})[config.display.theme] || {}).colors || {}).map || {};
  const textMap = typeof themeMap.menu_text === 'string' ? themeMap : config.display.colors.map;
  textMap.menu_text = '\x1b[0m' + textMap.menu_text;
  const backgroundOf = (key) => readBackgroundCells(`${getColorConfig(config).map[key]}x`)[0][0].background;
  const nativeRandom = Math.random;
  for (const [width, height] of [[190, 60], [120, 45], [100, 37], [80, 30], [80, 28], [60, 24], [40, 16], [24, 12]]) {
    for (const frameIndex of [undefined, 7]) {
      const frame = renderStartMenu({ ...model, frame: frameIndex }, width, height, config);
      assert.strictEqual(Math.random, nativeRandom, 'Gatehouse leaked its decorative random stream');
      const rows = readBackgroundCells(frame);
      assert.equal(rows.length, height);
      assert(rows.every((row) => row.length === width));
      if (width < 40) continue;
      for (const [phrase, key] of [['New colony', 'menu_selected_background'], ['Load colony', 'menu_background']]) {
        const row = rows.find((cells) => cells.map((cell) => cell.char).join('').includes(phrase));
        assert(row, `${width}x${height} hid a primary menu option`);
        const text = row.map((cell) => cell.char).join('');
        const index = text.indexOf(phrase);
        const end = text.lastIndexOf(key === 'menu_background' ? 'L' : 'N');
        assert(row.slice(index - 2, end + 2).every((cell) => cell.background === backgroundOf(key)),
          `${width}x${height} used a different background inside the ${phrase} bar`);
      }
    }
  }
  const large = renderStartMenu(model, 120, 45);
  assert(large.includes('\u2588\u2584 \u2588') && large.includes('A MOUNTAIN AWAITS') && large.includes('\u25ba New colony'));
  assert(!large.includes('\x1b'), 'Plain gatehouse contains terminal escapes');
}

// Preferences apply only listed display/save/menu paths with listed values.
function preferenceContracts(directory) {
  const config = structuredClone(baseConfig);
  config.startup.options.push({ id: 'cheat', label: 'Cheat', path: 'needs.decayPerTick.thirst', choices: [{ value: 0 }, { value: 1 }] });
  const options = getMenuOptions(config);
  assert(!options.some((option) => option.id === 'cheat'), 'A gameplay path was accepted as a player option');
  const applied = withPreferences(config, { speed: 'fast', colors: 'maybe', cheat: 0, autosave: 1200 });
  assert.equal(applied.display.time_controls.default_level, 'fast');
  assert.equal(applied.display.colors.enabled, config.display.colors.enabled, 'An unlisted value was applied');
  assert.equal(applied.persistence.autosave_interval_ticks, 1200);
  assert.deepEqual(applied.needs, config.needs);
  // A loaded colony's display follows the player: a stored choice, else the default config's value (a new
  // default theme reaches old colonies), never its saved display value; gameplay keeps the colony's own.
  const colony = structuredClone(config);
  colony.display.theme = 'forge_default';
  colony.display.time_controls.default_level = 'slow';
  colony.needs.decayPerTick.thirst = 0.5;
  const themeId = config.display.theme;
  colony.display.themes[themeId].colors.map.menu_background = '\x1b[48;2;1;2;3m';
  colony.display.width = 77;
  colony.symbols.merchant = '$';
  colony.display.underrealm_view = { enabled: true, edge_tone: 0.42 };
  refreshPresentation(colony, config);
  assert.deepEqual(colony.display.themes, config.display.themes, 'A loaded colony kept an old palette');
  assert.deepEqual(colony.display.underrealm_view, config.display.underrealm_view, 'A loaded colony kept an old Underrealm look');
  assert.deepEqual(colony.symbols, config.symbols, 'A loaded colony kept an old map glyph');
  assert.equal(colony.display.width, 77, 'Presentation refresh touched the world size');
  applyPreferences(colony, displayChoices(config, { speed: 'fast' }), getMenuOptions(config), ['display.']);
  assert.equal(colony.display.theme, config.display.theme, 'An unchosen display option kept the colony value');
  assert.equal(colony.display.time_controls.default_level, 'fast', 'A stored display choice was not applied');
  assert.equal(colony.needs.decayPerTick.thirst, 0.5, 'Display choices touched the colony gameplay config');
  const file = path.join(directory, 'prefs', 'preferences.json');
  writePreferences(file, { speed: 'slow' });
  assert.deepEqual(readPreferences(file), { speed: 'slow' });
  fs.writeFileSync(file, '{broken');
  assert.deepEqual(readPreferences(file), {}, 'A damaged preferences file must fall back to defaults');
}

// A scenario card's world preview is exactly the map its seed founds, drawn as the game draws it (fixed-seed scenarios and the free
// colony's rolled seed alike), without touching Math.random; the worker draws the same map.
async function scenarioPreviewContracts() {
  const nativeRandom = Math.random;
  // Presets roll their seed like the free colony (E182); green_valley also shapes its relief.
  const cases = [{ id: 'green_valley', seed: 101 }, { id: 'dry_stone', seed: 202 }, { id: 'free', seed: 2998024571 }];
  for (const { id, seed } of cases) {
    const { config } = resolveScenario(baseConfig, id);
    const job = describeScenarioPreview(config, seed);
    const preview = computeScenarioPreview(job);
    assert.strictEqual(Math.random, nativeRandom, 'Scenario preview leaked its random stream');
    const gameRuntime = buildRuntime(baseConfig.display, getTerminalSize(baseConfig.display));
    const session = createGameSession(baseConfig, gameRuntime, { scenarioId: id, seed });
    const size = getPreviewSize(baseConfig);
    // The founded world drawn as the game draws it, shrunk with its shape kept (E282).
    assert.deepEqual(preview, colonyPreview(session.state.terrain, config, session.runtime, size.width, size.height),
      `${id}: menu preview differs from the founded world`);
    assert(preview.width <= size.width && preview.height <= size.height && preview.cells.length === preview.height
      && preview.cells.every((row) => row.length === preview.width), `${id}: the preview within its size`);
    const shape = (preview.width / preview.height) / (session.runtime.gridWidth / session.runtime.gridHeight);
    assert(shape > 0.85 && shape < 1.15, `${id}: the preview keeps the world's shape`);
    if (id === 'free') {
      const fromWorker = await new Promise((resolve) => startPreviewWorker([job], (key, map) => resolve({ key, map })));
      assert.deepEqual(fromWorker, { key: job.key, map: preview }, 'Worker preview differs from the main-thread preview');
    }
  }
}

// Game versions crystallize the saved graph: migrations run in order from the save's version up to the
// running one, new config keys are added without touching saved values, and the shape is pinned.
// Saves between engines (E303): the bytes carry the lowest format label, a save the window wrote before that (label 16)
// opens, one of a newer format is refused in plain words, and, where the desktop window's Electron is installed, a
// colony saved by each engine loads in the other and plays on alike.
async function saveBytesContracts(directory) {
  const { PORTABLE_VERSION, deserializeSave, probeValue, serializeSave, writesPortableBytes } = require('../../src/session/save_bytes');
  assert(writesPortableBytes(), 'this engine writes a different save format: compare it with src/session/save_bytes.js before raising the pin');
  const bytes = serializeSave(probeValue());
  assert.equal(bytes[1], PORTABLE_VERSION, 'saves carry the portable label');
  const read = deserializeSave(bytes);
  assert.deepStrictEqual(read, probeValue(), 'every kind of value comes back');
  assert.strictEqual(read.shared[0], read.shared[1], 'and shared references stay shared');
  assert.strictEqual(read.map.get('k'), read.shared[0]);
  const relabelled = (version) => { const copy = Buffer.from(bytes); copy[1] = version; return copy; };
  const window = relabelled(16);
  assert.deepStrictEqual(deserializeSave(window), probeValue(), 'a save the window wrote before E303 opens');
  assert.equal(window[1], 16, 'and its bytes are left as they were');
  assert.throws(() => deserializeSave(relabelled(99)), /saved by a newer engine/, 'a newer format is refused in plain words');

  let electron = null;
  try { electron = require('../../desktop/node_modules/electron'); } catch { /* the window's package is optional */ }
  if (typeof electron !== 'string' || !fs.existsSync(electron)) {
    process.stdout.write('Save contracts: Electron not installed, saves between engines not checked (npm --prefix desktop install)\n');
    return;
  }
  const engines = [['node', process.execPath, {}], ['electron', electron, { ELECTRON_RUN_AS_NODE: '1' }]];
  const peer = ([name, command, env], mode, folder) => new Promise((resolve, reject) => {
    const child = spawn(command, [path.join(__dirname, 'save_peer.js'), mode, folder], { env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`${name} ${mode}: ${err}`))));
  });
  await Promise.all(engines.map(async (engine, index) => {
    const folder = path.join(directory, `saved_by_${engine[0]}`);
    fs.mkdirSync(folder);
    const wrote = await peer(engine, 'write', folder);
    const readBack = await peer(engines[1 - index], 'read', folder);
    assert.equal(wrote.label, PORTABLE_VERSION, `${engine[0]} writes the portable label`);
    assert.deepEqual(readBack, wrote, `games saved by ${engine[0]} load and play alike in the other engine`);
  }));
}

function gameVersionContracts() {
  const { compareVersions, upgradeSession, fillMissingConfig, sessionShapeDigest, SESSION_SHAPE, GAME_VERSION } = gameVersion;
  assert(compareVersions('3.0.0', '3.0.1') < 0 && compareVersions('3.10.0', '3.9.9') > 0 && compareVersions('3.1', '3.1.0') === 0);
  const applied = [];
  const migrations = [
    { to: '3.1.0', migrate: (session) => { applied.push('3.1.0'); session.state.added = 1; } },
    { to: '3.2.0', migrate: (session) => { applied.push('3.2.0'); session.state.added += 1; } },
    { to: '4.0.0', migrate: () => applied.push('4.0.0') },
  ];
  const session = { config: { display: { width: 80 }, kept: 'saved' }, state: {} };
  const result = upgradeSession(session, '3.0.0', { gameVersion: '3.2.0', migrations,
    defaults: { display: { width: 120, height: 40 }, kept: 'new', fresh: { on: true } } });
  assert.deepEqual(applied, ['3.1.0', '3.2.0'], 'Migrations must run in order, only up to the running version');
  assert.equal(result.upgradedFrom, '3.0.0');
  assert.equal(session.state.added, 2);
  assert.deepEqual(session.config, { display: { width: 80, height: 40 }, kept: 'saved', fresh: { on: true } });
  assert.equal(upgradeSession({ config: {} }, '3.2.0', { gameVersion: '3.2.0', migrations }).upgradedFrom, null);
  const sameVersion = upgradeSession({ config: { display: { colors: { map: { kept: 'saved' } } } } }, '3.2.0',
    { gameVersion: '3.2.0', migrations, defaults: { display: { colors: { map: { kept: 'default', added: 'new' } } } } });
  assert.equal(sameVersion.upgradedFrom, null, 'a same-version load is not an upgrade');
  assert.deepEqual(sameVersion.session.config.display.colors.map, { kept: 'saved', added: 'new' },
    'a same-version load gains new config keys and keeps saved values');
  assert.throws(() => upgradeSession({}, '3.3.0', { gameVersion: '3.2.0', migrations }), /Update the game/);
  assert.deepEqual(fillMissingConfig({ list: [1] }, { list: [1, 2, 3] }), { list: [1] }, 'Saved arrays are values, never merged');
  // 3.7.0: a 3.6.0 colony saved with the release's switches off plays them on; a key it lacks comes from the defaults.
  const old = { config: { raids: { spatial: { enabled: false }, patrols: { enabled: false } }, salt: { rock: { enabled: false } } }, state: {} };
  upgradeSession(old, '3.6.0', { gameVersion: '3.7.0', defaults: baseConfig });
  assert.equal(old.config.raids.spatial.enabled, true, '3.7.0 turns raids of place on in a 3.6.0 colony');
  assert.equal(old.config.raids.patrols.enabled, true, 'and the patrols');
  assert.equal(old.config.salt.rock.enabled, true, 'and rock salt');
  assert.equal(old.config.waterCrossing.enabled, true, 'and a missing section comes on from the defaults');
  // 3.8.0: a 3.7.0 colony began its Age under the artifacts: it keeps them and the old mines, and gains the rest.
  const before = { config: { endgame: { enabled: true, minTicksAfterArtifacts: 1800 }, structures: { mine: { minersPerMine: 4 } } }, state: {} };
  upgradeSession(before, '3.7.0', { gameVersion: '3.8.0', defaults: baseConfig });
  assert.equal(before.config.endgame.trigger, 'artifacts', '3.8.0 keeps the artifacts\' Age end in a 3.7.0 colony');
  assert.equal(before.config.workPlan.lodeMining.enabled, false, 'without the lode\'s mining rule');
  assert.equal(before.config.structures.mine.minersPerLevel, 0, 'with the old mine places');
  assert.equal(before.config.structures.mine.maxPerVillage, 0, 'and the old mine count');
  assert.equal(before.config.underrealm.economy.veins.miner_pace, 0, 'and the old veins');
  assert.equal(before.config.health.sanitation.levels.enabled, baseConfig.health.sanitation.levels.enabled, 'latrine levels come from the defaults');
  const current = upgradeSession({ config: structuredClone(baseConfig), state: {} }, '3.8.0', { gameVersion: '3.8.0', defaults: baseConfig });
  assert.equal(current.session.config.endgame.trigger, baseConfig.endgame.trigger, 'a 3.8.0 colony keeps its own Age end');
  // 3.8.1: a 3.8.0 colony's next Age draws the whole new terrain: the zonation on, the massifs and woods from the defaults.
  const relief = baseConfig.display.terrain.relief;
  const terrain = { config: { display: { terrain: { relief: { zonation: { enabled: false, treeline: 0.55 } } } } }, state: {} };
  upgradeSession(terrain, '3.8.0', { gameVersion: '3.8.1', defaults: baseConfig });
  const lifted = terrain.config.display.terrain.relief;
  assert.equal(lifted.zonation.enabled, true, '3.8.1 turns the altitude zonation on in a 3.8.0 colony');
  assert.equal(lifted.zonation.hillMargin, relief.zonation.hillMargin, 'with the hill pastures from the defaults');
  assert.equal(lifted.massifs.enabled, relief.massifs.enabled, 'the massifs come from the defaults');
  assert.equal(lifted.woods.enabled, relief.woods.enabled, 'and the woods');
  // 4.1.0: the Merchants on in a colony saved with them off, from the defaults in one saved before them.
  const merchants = { config: { trade: { money: { enabled: false }, caravans: { enabled: false }, export: { enabled: false },
    spending: { enabled: false }, house: { enabled: false } } }, state: {} };
  upgradeSession(merchants, '4.0.0', { gameVersion: '4.1.0', defaults: baseConfig });
  for (const key of ['money', 'caravans', 'export', 'spending', 'house']) {
    assert.equal(merchants.config.trade[key].enabled, true, `4.1.0 turns trade.${key} on`);
  }
  const before41 = upgradeSession({ config: {}, state: {} }, '4.0.0', { gameVersion: '4.1.0', defaults: baseConfig }).session;
  assert.equal(before41.config.trade.money.enabled, baseConfig.trade.money.enabled, 'a 4.0.0 colony gains trade from the defaults');
  // 4.2.0: the inert fields of the maintenance pass dropped, the other birth statistics kept.
  const inert = { config: {}, state: { houseStorage: null, landmarks: { order: [] },
    reproductionStats: { resourceFactorSum: 3, crowdingFactorSum: 3, moraleFactorSum: 2 } } };
  upgradeSession(inert, '4.1.0', { gameVersion: '4.2.0' });
  assert.ok(!('houseStorage' in inert.state) && !('landmarks' in inert.state), '4.2.0 drops houseStorage and the landmarks');
  assert.deepEqual(inert.state.reproductionStats, { moraleFactorSum: 2 }, '4.2.0 drops the old birth factors only');
  // 4.3.0: the realism rules on in a colony saved before them (or by a development build with them off); its other
  // saved values stay.
  const lift = (defaults, config) => upgradeSession({ config, state: {} }, '4.2.0', { gameVersion: '4.3.0', defaults }).session.config;
  const released = () => ({ agriculture: { tend: { workTicks: 0, untendedYield: 0.5 } } });
  const built = () => ({ ...released(), health: { diet: { enabled: false } }, disasters: { floods: { enabled: false }, fires: { enabled: false } } });
  for (const config of [released(), built()]) {
    const classic = lift(baseConfig, structuredClone(config));
    assert.equal(classic.agriculture.tend.workTicks, baseConfig.agriculture.tend.workTicks, '4.3.0 brings the summer tending');
    assert.equal(classic.agriculture.tend.untendedYield, 0.5, 'and keeps the other saved values');
    assert.ok(classic.agriculture.calendar.enabled && classic.herding.hay.enabled && classic.health.waterQuality.enabled
      && classic.health.diet.enabled && classic.disasters.floods.enabled && classic.disasters.fires.enabled, 'and the realism rules');
  }
  // 4.4.0: a colony saved before it keeps the economy it was founded on, whole; what its config holds stays.
  const { beforeStruggle } = require('./before_struggle');
  const older = { jobs: { gatherYield: { food: 0.8 } }, agriculture: { harvestPerField: 28, levels: { yieldGain: 0.4 } },
    herding: { yieldPerAnimalTick: 0.004, tendAt: 8, storeCap: 30 } };
  for (const from of ['4.2.0', '4.3.0']) {
    const kept = upgradeSession({ config: structuredClone(older), state: {} }, from, { gameVersion: '4.4.0', defaults: baseConfig }).session.config;
    assert.deepEqual(kept, beforeStruggle(structuredClone(baseConfig)), `a ${from} colony plays on by its own rules`);
  }
  const chosen = upgradeSession({ config: { ...structuredClone(older), climate: { longRains: { enabled: true } } }, state: {} }, '4.3.0', { gameVersion: '4.4.0', defaults: baseConfig });
  assert.equal(chosen.session.config.climate.longRains.enabled, true, 'a saved value is never overwritten');
  // The prevention package (E347): off in a colony saved before its switches existed, of this version too; on in a new one.
  const prevention = (config) => [config.agriculture.barn.fields, config.agriculture.barn.ale, config.agriculture.barn.births,
    config.workPlan.harvestFirst].map((block) => block.enabled).concat(config.agriculture.sowToReap.weighHands);
  const young = structuredClone(baseConfig);
  delete young.agriculture.barn; delete young.workPlan.harvestFirst; delete young.agriculture.sowToReap.weighHands;
  const load = (config) => prevention(upgradeSession({ config: structuredClone(config), state: {} }, GAME_VERSION, { defaults: baseConfig }).session.config);
  assert.deepEqual(load(young), Array(5).fill(false), 'a colony under way keeps playing without the prevention package');
  assert.deepEqual(load(baseConfig), Array(5).fill(true), 'a colony founded with it keeps it');
  const reference = createGameSession(baseConfig, buildRuntime(baseConfig.display, { columns: 120, rows: 40 }), { seed: 101 });
  for (let tick = 0; tick < 300; tick += 1) advanceGameSession(reference);
  assert.equal(SESSION_SHAPE.version, GAME_VERSION,
    'package.json version changed: pin the new SESSION_SHAPE in src/session/game_version.js');
  assert.equal(sessionShapeDigest(reference), SESSION_SHAPE.digest,
    `The saved session shape changed (${sessionShapeDigest(reference)}): raise the game version in package.json, add a migration and pin the new digest in src/session/game_version.js`);
}

// Exercise real input listeners and fragmented escape sequences with a fake terminal.
async function menuContracts(settings, directory) {
  const input = new EventEmitter();
  Object.assign(input, { isTTY: true, setEncoding() {}, setRawMode() {}, resume() {} });
  const output = new EventEmitter();
  Object.assign(output, { columns: 100, rows: 38, write() {} });
  const choice = showStartMenu(baseConfig, settings, { input, output });
  input.emit('data', 'n');
  input.emit('data', '\x1b'); input.emit('data', '['); input.emit('data', 'B');
  input.emit('data', '\r\r');
  // The scenario list opens on the free colony and is ordered by difficulty group: one step down is the next
  // Standard preset in config order, read from the config so that a relabel (E348) does not break it.
  const presets = baseConfig.startup.scenarios;
  const below = presets.slice(presets.findIndex((entry) => entry.id === 'free') + 1)
    .find((entry) => entry.difficulty === 'Standard').id;
  assert.equal((await choice).scenarioId, below);
  assert.equal(input.listenerCount('data'), 0);
  assert.equal(output.listenerCount('resize'), 0);
  // The free colony shows a world rolled when the menu opens; R rolls another and Enter founds exactly it.
  // Every rolled preset draws its own seed when the menu opens (R draws without an id): the free colony gets 111, then 222.
  const seeds = [111, 222];
  const free = showStartMenu(baseConfig, settings, { input, output, previews: false, drawSeed: (id) => (id === 'free' || id === undefined ? seeds.shift() : 5) });
  input.emit('data', 'n');
  input.emit('data', 'r');
  input.emit('data', '\r');
  assert.deepEqual(await free, { scenarioId: 'free', seed: 222 });
  // The shipped presets roll their seed (E182); a preset given its own seed keeps it.
  const rolled = showStartMenu(baseConfig, settings, { input, output, previews: false, drawSeed: () => 9 });
  input.emit('data', 'n\x1b[B');
  input.emit('data', 'r\r');
  assert.deepEqual(await rolled, { scenarioId: below, seed: 9 });
  const seededConfig = structuredClone(baseConfig);
  seededConfig.startup.scenarios.find((entry) => entry.id === below).seed = 505;
  const fixed = showStartMenu(seededConfig, settings, { input, output, previews: false, drawSeed: () => 7 });
  input.emit('data', 'n\x1b[B');
  input.emit('data', 'r\r');
  const fixedChoice = await fixed;
  assert.deepEqual(fixedChoice, { scenarioId: below, seed: 505 }, 'R must not change the world of a scenario with its own seed');
  const load = showStartMenu(baseConfig, settings, { input, output });
  input.emit('data', 'l\r');
  assert.equal((await load).loaded.session.scenario.id, 'free');
  const preferencesPath = path.join(directory, 'menu-preferences.json');
  const frames = [];
  Object.assign(output, { write(text) { frames.push(text); } });
  const options = showStartMenu(baseConfig, settings, { input, output, preferencesPath });
  input.emit('data', 'o');
  // Language heads the list; the speed option comes next.
  input.emit('data', '\x1b[B\x1b[C');
  input.emit('data', '\x1b[B\r');
  assert.deepEqual(readPreferences(preferencesPath), { speed: 'fast', colors: !baseConfig.display.colors.enabled });
  assert(frames[frames.length - 1].includes('\u25c4 2x \u25ba'), 'Options screen does not show the new value');
  input.emit('data', 'q');
  assert.equal(await options, null);
  // Deleting a colony asks first (D), any other key keeps it, and D again removes its checkpoint and backup only.
  const doomed = createGameSession(baseConfig, buildRuntime(baseConfig.display, { columns: 100, rows: 38 }), { seed: 909 });
  advanceGameSession(doomed);
  const doomedPath = saveGame(doomed, settings, 'manual');
  saveGame(doomed, settings, 'manual');
  const countBefore = listSavedGames(settings).length;
  assert.equal(listSavedGames(settings)[0].filePath, doomedPath, 'the newest colony is listed first');
  const removal = showStartMenu(baseConfig, settings, { input, output });
  input.emit('data', 'l');
  input.emit('data', 'd');
  assert(fs.existsSync(doomedPath), 'one D only asks');
  assert(frames[frames.length - 1].replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').includes('Press D again'), 'the menu asks before deleting');
  input.emit('data', 'x');
  input.emit('data', 'd');
  assert(fs.existsSync(doomedPath), 'another key cancels the request');
  input.emit('data', 'd');
  assert(!fs.existsSync(doomedPath) && !fs.existsSync(`${doomedPath}.bak`), 'D twice deletes the checkpoint and its backup');
  assert.equal(listSavedGames(settings).length, countBefore - 1, 'only the chosen colony is deleted');
  input.emit('data', 'q');
  assert.equal(await removal, null);
  fs.writeFileSync(path.join(directory, 'notes.json'), '{}');
  assert.throws(() => deleteSavedGame(path.join(directory, 'notes.json'), settings), /Only saved colonies/);
  assert.throws(() => deleteSavedGame(path.join(os.tmpdir(), 'aaaaaaaaaaaaaaaaaaaaaaaa.json'), settings), /Only saved colonies/);
  assert(fs.existsSync(path.join(directory, 'notes.json')), 'files that are not saves are never deleted');
  for (const [width, height] of [[120, 45], [80, 30], [40, 16], [24, 12]]) {
    const frame = renderStartMenu({ screen: 'load', title: 'THE HOLD ARCHIVES', selected: 10, message: '',
      items: Array.from({ length: 20 }, (_, index) => ({ label: `Colony ${index}`, sub: 'C1 \u00b7 12 \u263b', detail: 'A remembered hold.',
        card: { title: `Colony ${index}`, map: ['wwpp', 'ppXm'], rows: [{ label: 'Population', spark: [1, 2, 3], value: '3' }, { label: 'Food', bar: 0.5 }] } })) },
    width, height);
    const rows = frame.split('\n');
    assert.equal(rows.length, height);
    assert(rows.every((row) => Array.from(row).length === width));
    assert(frame.includes('\u25ba Colony 10'), 'Selected item is not visible');
    assert(!frame.includes('\x1b'), 'ASCII view contains terminal escape injection');
  }
}

// Run short save, crash-recovery, policy and transition checks together at the milestone.
async function main() {
  const watchdog = setTimeout(() => { throw new Error('Save contracts stalled while awaiting terminal input.'); }, 120000);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-save-contracts-'));
  const settings = { ...getSaveSettings(baseConfig), directory };
  const nativeRandom = Math.random;
  try {
    const config = structuredClone(baseConfig);
    Object.assign(config.endgame.transition, { fadeOutTicks: 2, holdTicks: 2, fadeInTicks: 2 });
    const session = createGameSession(config, runtime, { seed: 101 });
    for (let i = 0; i < 75; i += 1) advanceGameSession(session);
    const job = session.state.dwarves.find((dwarf) => dwarf.job && session.state.jobs.includes(dwarf.job));
    assert(job, 'Fixture did not exercise a shared active job');
    session.state.saveSentinels = { nan: NaN, infinity: Infinity, absent: undefined,
      minusZero: -0, typed: new Int32Array([1, 2, -1]), values: new Set(['stone']) };
    const serialized = encodeSave(session);
    const restored = decodeSave(serialized).session;
    assertSessionEqual(restored, session, 'Graph round trip');
    assert.strictEqual(restored.state.lastConfig, restored.config);
    assert.strictEqual(Math.random, nativeRandom);
    assert.throws(() => withSessionRandom(createSessionRandom(0), () => { throw new Error('scope failure'); }), /scope failure/);
    assert.strictEqual(Math.random, nativeRandom);
    delete session.state.saveSentinels; delete restored.state.saveSentinels;
    const beforeRandom = { ...session.random };
    const filePath = saveGame(session, settings, 'manual');
    assert.deepEqual(session.random, beforeRandom, 'Saving consumed gameplay RNG');
    const slot = listSavedGames(settings).find((entry) => entry.id === session.id);
    assert(slot && slot.preview && slot.preview.map.length > 0 && slot.preview.map.every((row) => row.length === slot.preview.map[0].length),
      'Save summary lacks its colony preview map');
    assert.equal(slot.preview.population[slot.preview.population.length - 1], session.state.dwarves.length);
    const observation = buildObservation(session.state, session.config);
    assert.deepEqual(buildObservation(loadGame(filePath, settings).session.state, session.config), observation);
    for (let i = 0; i < 90; i += 1) { advanceGameSession(session); advanceGameSession(restored); }
    assertSessionEqual(restored, session, 'Autonomous continuation');

    const policy = loadPolicy(writeTestPolicy(path.join(directory, 'policy.json'), baseConfig));
    assert(policy, 'Missing fixture policy');
    const governed = createGameSession(config, runtime, { seed: 303, policy });
    for (let i = 0; i < 27; i += 1) advanceGameSession(governed);
    const governedCopy = decodeSave(encodeSave(governed)).session;
    assert.deepEqual(selectAction(governedCopy.state, governedCopy.config, governedCopy.policy),
      selectAction(governed.state, governed.config, governed.policy));
    assert.deepEqual(governedCopy.controller, governed.controller);
    for (let i = 0; i < 65; i += 1) { advanceGameSession(governed); advanceGameSession(governedCopy); }
    assertSessionEqual(governedCopy, governed, 'Canonical policy continuation');
    const policyFile = saveGame(governed, settings);
    const worker = spawnSync(process.execPath, ['-e', `
      const { loadGame, saveGame } = require('./src/session/persistence');
      const { advanceGameSession } = require('./src/session/game_session');
      const settings = JSON.parse(process.argv[2]);
      const session = loadGame(process.argv[1], settings).session;
      for (let index = 0; index < 150; index += 1) advanceGameSession(session);
      saveGame(session, settings);
    `, policyFile, JSON.stringify(settings)], { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8', timeout: 60000 });
    assert.equal(worker.status, 0, worker.stderr || worker.error?.message);
    for (let i = 0; i < 150; i += 1) advanceGameSession(governed);
    assertSessionEqual(loadGame(policyFile, settings).session, governed, 'Fresh-process canonical policy continuation');

    // The checkpoint this process wrote becomes the backup without being read again (a hard link), byte for byte.
    const previousText = fs.readFileSync(filePath, 'utf8');
    saveGame(session, settings, 'autosave');
    assert(fs.existsSync(`${filePath}.bak`));
    assert.equal(fs.readFileSync(`${filePath}.bak`, 'utf8'), previousText, 'Backup does not hold the previous checkpoint');
    assert.notEqual(fs.statSync(`${filePath}.bak`).ino, fs.statSync(filePath).ino, 'Backup shares the new checkpoint');
    fs.writeFileSync(filePath, 'interrupted checkpoint');
    const recovered = loadGame(filePath, settings);
    assert(recovered.recovered);
    assert.equal(recovered.session.state.tick, 75);
    saveGame(session, settings);
    assert.equal(loadGame(`${filePath}.bak`, settings).session.state.tick, 75, 'Good backup was overwritten by corrupt primary');
    const goodText = fs.readFileSync(filePath, 'utf8');
    const originalRename = fs.renameSync;
    try {
      fs.renameSync = (source, target) => {
        if (target === filePath) throw new Error('Injected atomic replacement failure');
        return originalRename(source, target);
      };
      assert.throws(() => saveGame(session, settings), /atomic replacement failure/);
    } finally { fs.renameSync = originalRename; }
    assert.equal(fs.readFileSync(filePath, 'utf8'), goodText, 'Failed replacement damaged the existing checkpoint');
    assert.throws(() => saveGame(session, { ...settings, maxBytes: 32 }), /max_save_bytes/);
    assert.equal(fs.readFileSync(filePath, 'utf8'), goodText);
    assert.throws(() => saveGame(session, { ...settings, enabled: false }), /disabled/);
    const damaged = JSON.parse(goodText); damaged.data = damaged.data.slice(0, -4) + 'AAAA';
    assert.throws(() => decodeSave(JSON.stringify(damaged)), /checksum/);
    const version = JSON.parse(goodText); version.version = 999;
    assert.throws(() => decodeSave(JSON.stringify(version)), /version/);
    // Compatibility follows the game version, not the code: another build of the same version loads,
    // a pre-version save counts as the legacy release, and a save from a newer release is refused.
    const restamp = (edit) => {
      const envelope = JSON.parse(goodText); edit(envelope); delete envelope.checksum;
      envelope.checksum = require('crypto').createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
      return JSON.stringify(envelope);
    };
    assert.equal(decodeSave(restamp((envelope) => { envelope.engine = 'other-build'; envelope.nodeMajor = 0; })).session.id, session.id);
    assert.equal(JSON.parse(goodText).gameVersion, gameVersion.GAME_VERSION);
    const legacy = decodeSave(restamp((envelope) => { delete envelope.gameVersion; }), { summaryOnly: true });
    assert.equal(legacy.gameVersion, gameVersion.LEGACY_SAVE_VERSION);
    assert.throws(() => decodeSave(restamp((envelope) => { envelope.gameVersion = '999.0.0'; })), /v999\.0\.0.*Update the game/);
    const newerDirectory = path.join(directory, 'newer');
    fs.mkdirSync(newerDirectory);
    fs.writeFileSync(path.join(newerDirectory, `${session.id}.json`), restamp((envelope) => { envelope.gameVersion = '999.0.0'; }));
    const [newerSlot] = listSavedGames({ ...settings, directory: newerDirectory });
    assert(/v999\.0\.0/.test(newerSlot.error), 'The archive must explain a save from a newer release');
    assert.throws(() => loadGame(filePath, { ...settings, maxBytes: 16 }), /too large/);
    assert(!fs.readdirSync(directory).some((name) => name.endsWith('.tmp')));

    for (const phase of ['fadeOut', 'hold', 'fadeIn']) {
      const original = createGameSession(config, runtime, { seed: 202 });
      const driver = appHelpers(original);
      withSessionRandom(original.random, () => driver.startEndgameTransition(original.state, original.config, original.runtime));
      while (original.state.ui.transition.phase !== phase) {
        withSessionRandom(original.random, () => driver.advanceEndgameTransition(original.state, original.config, original.runtime));
      }
      withSessionRandom(original.random, () => driver.advanceEndgameTransition(original.state, original.config, original.runtime));
      const copy = decodeSave(encodeSave(original)).session;
      const copyDriver = appHelpers(copy);
      for (let i = 0; i < 8; i += 1) {
        withSessionRandom(original.random, () => driver.advanceEndgameTransition(original.state, original.config, original.runtime));
        withSessionRandom(copy.random, () => copyDriver.advanceEndgameTransition(copy.state, copy.config, copy.runtime));
      }
      for (let i = 0; i < 12; i += 1) { advanceGameSession(original); advanceGameSession(copy); }
      assertSessionEqual(copy, original, `Cycle transition ${phase}`);
      assert.equal(copy.state.cycleStats.count, 1);
    }

    // Enter (the transition's `skip`) ends one phase at a time: the fade out, the panel's wait, then the fade in;
    // the Age's summary is kept across the reset for the panel.
    {
      const skipped = createGameSession(config, runtime, { seed: 202 });
      const driver = appHelpers(skipped);
      const step = () => withSessionRandom(skipped.random, () => driver.advanceEndgameTransition(skipped.state, skipped.config, skipped.runtime));
      withSessionRandom(skipped.random, () => driver.startEndgameTransition(skipped.state, skipped.config, skipped.runtime));
      const summary = skipped.state.ui.transition.ageSummary;
      assert(summary && summary.cycle === 0 && summary.population > 0, 'The transition keeps the ending Age summary');
      for (const [from, to] of [['fadeOut', 'hold'], ['hold', 'fadeIn'], ['fadeIn', 'done']]) {
        assert.equal(skipped.state.ui.transition.phase, from);
        skipped.state.ui.transition.skip = true;
        step();
        assert.equal(skipped.state.ui.transition.phase, to, `Enter ends the transition's ${from}`);
      }
      assert.equal(skipped.state.cycleStats.count, 1);
      assert.deepEqual(skipped.state.ui.transition.ageSummary, summary, 'The Age summary survives the reset');
      assert.equal(skipped.state.ui.transition.active, false);
    }

    const helpers = appHelpers(session);
    const controls = createTimeControls(config);
    controls.levelIndex = 3; controls.manualPaused = true; controls.pendingSteps = 1;
    observeStoryFocus(controls, { eventId: 'resume-story', importance: 'legendary' }, 1000);
    const presentation = helpers.capturePresentation(controls, 1500);
    const rebased = helpers.restorePresentation(presentation, config, 200, 100000);
    assert.equal(rebased.autoProtection.untilMs, 101900);
    assert.equal(rebased.levelIndex, 3);
    assert(rebased.manualPaused); assert.equal(rebased.pendingSteps, 1);
    assert.throws(() => helpers.parseStartupOptions(['--resume', '--new']), /Choose one/);
    assert.throws(() => helpers.parseStartupOptions(['--seed', '-1']), /Seed/);
    assert.throws(() => helpers.parseStartupOptions(['--load']), /Missing/);
    assert.equal(helpers.parseStartupOptions(['--scenario', 'green_valley']).newGame, true);

    const baseBefore = JSON.stringify(baseConfig);
    for (const preset of baseConfig.startup.scenarios) {
      const resolved = resolveScenario(baseConfig, preset.id);
      const world = createGameSession(baseConfig, runtime, { scenarioId: preset.id, seed: 404 });
      for (let i = 0; i < 30; i += 1) advanceGameSession(world);
      assert.equal(world.scenario.id, preset.id);
      assert.equal(resolved.config.resources.targets.food, baseConfig.resources.targets.food);
      assert.equal(resolved.config.population.aging.maxAge, baseConfig.population.aging.maxAge);
    }
    assert.equal(JSON.stringify(baseConfig), baseBefore);
    homeTerrainPaletteContracts();
    gatehouseContracts();
    preferenceContracts(directory);
    gameVersionContracts();
    await saveBytesContracts(directory);
    await scenarioPreviewContracts();
    await menuContracts(settings, directory);
    assert.strictEqual(Math.random, nativeRandom);
    process.stdout.write('Save contracts: PASS graph identity, RNG, autonomous/AI resume, backups, corruption, bounds, all cycle phases, time controls, scenarios, ASCII menu and save deletion\n');
  } finally {
    clearTimeout(watchdog);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
module.exports = { appHelpers, assertSessionEqual };
