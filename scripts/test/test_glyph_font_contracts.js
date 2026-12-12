#!/usr/bin/env node
'use strict';

// Map glyph sets and the shipped map font (E254): the shipped font (`display.font`, DejaVu Sans Mono with its licence)
// draws every glyph of every glyph set; the classic set reverts only the glyph paths it names, never gameplay; the
// Options choice reaches new colonies (config and the terrain's glyph table in the state) and loaded ones (an old save's
// glyphs refreshed from the current config, then the player's set); a world founded with either set is the same world
// but for its glyphs; the full frame of the classic set carries no extended glyph and the extended one shows them;
// `npm run font:install` installs, checks, keeps a different file, replaces it with --force and uninstalls, in a
// scratch folder (the per-user folder, registry name and terminal hints checked without touching the system).

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('../../src/config');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { buildRuntime } = require('../../src/runtime');
const { renderFrame } = require('../../src/render');
const { applyGlyphSet, glyphSetPaths, refreshGlyphs, syncTerrainGlyphs } = require('../../src/session/glyph_set');
const { getMenuOptions, withPreferences, applyPreferences, displayChoices, refreshPresentation } = require('../../src/session/preferences');
const { readFont } = require('../tools/font_cmap');
const installer = require('../tools/install_font');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const RUNTIME = { gridWidth: 150, gridHeight: 45 };
const strip = (text) => String(text).replace(/\x1b\[[0-9;]*m/g, '');

// Every glyph a config draws the map with (buildings, figures, terrain groups, rivers and roads).
function mapGlyphs(config) {
  const terrain = config.display.terrain;
  const groups = ['symbols', 'plainSymbols', 'mountainSymbols', 'hillSymbols', 'forestSymbols', 'riverSymbols', 'roadSymbols', 'roadSpecialSymbols'];
  const values = [...Object.values(config.symbols),
    ...groups.flatMap((group) => Object.values(terrain[group] || {}))].filter((value) => typeof value === 'string');
  return new Set(values.flatMap((value) => [...value]));
}

// A config with a glyph set chosen, as withPreferences builds it.
function withSet(setId) {
  const config = loadConfig(CONFIG_PATH);
  config.display.glyph_set = setId;
  return applyGlyphSet(config);
}

// The value at a dotted path.
const at = (root, key) => key.split('.').reduce((node, part) => (node && Object.hasOwn(node, part) ? node[part] : undefined), root);

// The shipped font: present with its licence, named as the config says, drawing every glyph of every set.
function checkFont() {
  const config = loadConfig(CONFIG_PATH);
  const font = config.display.font;
  for (const file of Object.values(font.files)) assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} is missing`);
  const licence = path.join(path.dirname(path.join(ROOT, font.files.regular)), 'LICENSE');
  assert.ok(fs.existsSync(licence) && /Bitstream Vera/.test(fs.readFileSync(licence, 'utf8')), 'the font licence is missing');
  const regular = readFont(path.join(ROOT, font.files.regular));
  assert.equal(regular.name, font.family, `the regular face is ${regular.name}`);
  assert.equal(readFont(path.join(ROOT, font.files.bold)).name, `${font.family} Bold`, 'the bold face is not the family\'s');
  for (const setId of Object.keys(config.display.glyph_sets)) {
    const missing = [...mapGlyphs(withSet(setId))].filter((glyph) => !regular.codePoints.has(glyph.codePointAt(0)));
    assert.equal(missing.join(''), '', `${setId}: the map font lacks ${missing.join(' ')}`);
  }
}

// Applying a set: the extended set and an unknown one leave the config alone; the classic set changes exactly its
// paths; a path outside display and the glyph table, or a value of another type, is never written.
function checkApply() {
  const base = loadConfig(CONFIG_PATH);
  assert.equal(base.display.glyph_set, 'extended', 'the default glyph set is not the extended one');
  assert.deepEqual(base.display.glyph_sets.extended, {}, 'the extended set is not the config\'s own glyphs');
  assert.deepEqual(withSet('extended'), base, 'the extended set changed the config');
  assert.deepEqual(withSet('nonexistent'), { ...base, display: { ...base.display, glyph_set: 'nonexistent' } }, 'an unknown set changed the config');
  const classic = withSet('classic');
  const paths = Object.keys(base.display.glyph_sets.classic);
  assert.ok(paths.length > 10, 'the classic set names too few glyphs');
  for (const key of paths) assert.equal(at(classic, key), base.display.glyph_sets.classic[key], `${key} not set`);
  const changed = [];
  (function walk(a, b, prefix) {
    for (const key of Object.keys(a)) {
      const where = prefix ? `${prefix}.${key}` : key;
      if (a[key] && typeof a[key] === 'object') walk(a[key], b[key], where);
      else if (a[key] !== b[key]) changed.push(where);
    }
  }(base, classic, ''));
  assert.deepEqual(changed.filter((key) => key !== 'display.glyph_set').sort(),
    paths.filter((key) => at(base, key) !== base.display.glyph_sets.classic[key]).sort(), 'the classic set changed other paths');
  assert.ok(paths.every((key) => key.startsWith('display.') || key.startsWith('symbols.')), 'a set names a gameplay path');
  assert.deepEqual(glyphSetPaths(base).sort(), [...paths].sort(), 'glyphSetPaths');
  const rogue = loadConfig(CONFIG_PATH);
  rogue.display.glyph_sets.rogue = { 'simulation.maxTicks': 5, 'symbols.house': 7, 'symbols.__proto__.x': 'y', 'symbols.mine': 'M' };
  rogue.display.glyph_set = 'rogue';
  applyGlyphSet(rogue);
  assert.equal(rogue.simulation.maxTicks, base.simulation.maxTicks, 'a set wrote a gameplay value');
  assert.equal(rogue.symbols.house, base.symbols.house, 'a set wrote a value of another type');
  assert.equal(rogue.symbols.mine, 'M', 'a valid glyph path was not written');
  assert.equal({}.x, undefined, 'a set reached the prototype');
}

// The Options choice: listed with one choice per set, applied by withPreferences, and followed by loaded colonies (an
// old save's glyphs, written before E254, take the current config's, then the player's set).
function checkPreferences() {
  const base = loadConfig(CONFIG_PATH);
  const option = getMenuOptions(base).find((entry) => entry.id === 'glyph_set');
  assert.ok(option, 'the Options screen has no glyph set choice');
  assert.deepEqual(option.choices.map((choice) => choice.value).sort(), Object.keys(base.display.glyph_sets).sort());
  assert.equal(withPreferences(base, {}).symbols.house, base.symbols.house, 'no choice changed the glyphs');
  const classicConfig = withPreferences(base, { glyph_set: 'classic' });
  assert.equal(classicConfig.symbols.house, base.display.glyph_sets.classic['symbols.house'], 'the classic choice was not applied');
  assert.equal(base.symbols.house, loadConfig(CONFIG_PATH).symbols.house, 'withPreferences changed its source');

  // A colony saved before E254: the old glyphs, no glyph sets, its terrain table in the state.
  const old = withSet('classic');
  delete old.display.glyph_set;
  delete old.display.glyph_sets;
  for (const [preferences, expected] of [[{}, 'extended'], [{ glyph_set: 'classic' }, 'classic']]) {
    const config = structuredClone(old);
    const state = { terrain: { symbols: { ...old.display.terrain.symbols, scarp: '⌠' } } };
    refreshPresentation(config, base);
    applyPreferences(config, displayChoices(base, preferences), getMenuOptions(base), ['display.']);
    applyGlyphSet(config);
    syncTerrainGlyphs(state, config);
    const want = withSet(expected);
    for (const key of glyphSetPaths(base)) assert.equal(at(config, key), at(want, key), `${expected}: a loaded colony has ${key} ${at(config, key)}`);
    assert.equal(state.terrain.symbols.mountain, want.display.terrain.symbols.mountain, `${expected}: the state's terrain glyphs were not refreshed`);
    assert.equal(state.terrain.symbols.scarp, '⌠', 'a terrain glyph only the state holds was lost');
  }
  const target = structuredClone(old);
  refreshGlyphs(target, base);
  assert.equal(target.display.terrain.hillSymbols.primary, base.display.terrain.hillSymbols.primary, 'refreshGlyphs');
}

// A colony founded on the same seed with either set is the same colony, tick by tick, but for its glyphs, and its full
// frame draws its own set's glyphs.
function checkWorld() {
  const extendedOnly = new Set([...mapGlyphs(withSet('extended'))].filter((glyph) => !mapGlyphs(withSet('classic')).has(glyph)));
  assert.ok(extendedOnly.size > 8, 'the extended set adds too few glyphs');
  const frames = {};
  const states = {};
  for (const setId of ['extended', 'classic']) {
    const config = withSet(setId);
    config.display.terrain.seed = 4;
    if (config.display.weather_effects) config.display.weather_effects.enabled = false;
    const runtime = buildRuntime(config.display, { columns: 160, rows: 48 });
    const session = createGameSession(config, runtime, { scenarioId: 'free', seed: 4 });
    const { state } = session;
    assert.equal(state.terrain.symbols.mountain, config.display.terrain.symbols.mountain, `${setId}: the state's terrain glyphs`);
    frames[setId] = new Set([...strip(renderFrame(state, session.config, session.runtime, { animationMs: 1000 }))]);
    for (let tick = 0; tick < 300; tick += 1) advanceGameSession(session);
    states[setId] = state;
  }
  const shown = [...extendedOnly].filter((glyph) => frames.extended.has(glyph));
  assert.ok(shown.length >= 3, `the extended frame shows only ${shown.join(' ')} of its glyphs`);
  const leaked = [...extendedOnly].filter((glyph) => frames.classic.has(glyph));
  assert.equal(leaked.join(''), '', `the classic frame draws extended glyphs ${leaked.join(' ')}`);
  const bare = (state) => JSON.stringify({ ...state, lastConfig: null, terrain: { ...state.terrain, symbols: null },
    structures: (state.structures || []).map((structure) => ({ ...structure, symbol: null })) });
  assert.ok(states.extended.tick >= 300, 'the colony did not play');
  assert.ok(bare(states.extended) === bare(states.classic), 'the glyph set changed the colony');
}

// The installer, in a scratch folder: install, check, a different file kept, --force, uninstall; and the system's
// per-user folders, registry names and terminal hints, without touching the system.
function checkInstaller() {
  const config = loadConfig(CONFIG_PATH);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'font-install-'));
  try {
    const faces = installer.shippedFaces(config);
    let result = installer.run({ dir }, config);
    assert.equal(result.code, 0, result.lines.join('\n'));
    for (const face of faces) {
      assert.ok(fs.readFileSync(path.join(dir, face.name)).equals(fs.readFileSync(face.source)), `${face.name} not copied`);
    }
    assert.equal(installer.run({ dir, check: true }, config).code, 0, 'check after install');
    assert.ok(installer.run({ dir }, config).lines.some((line) => /already installed/.test(line)), 'a second install copied again');
    fs.writeFileSync(path.join(dir, faces[0].name), 'another font');
    result = installer.run({ dir }, config);
    assert.equal(result.code, 1, 'a different file was not reported');
    assert.equal(fs.readFileSync(path.join(dir, faces[0].name), 'utf8'), 'another font', 'a different file was replaced');
    assert.equal(installer.run({ dir, uninstall: true }, config).code, 0);
    assert.equal(fs.readFileSync(path.join(dir, faces[0].name), 'utf8'), 'another font', 'uninstall removed a file it did not install');
    assert.ok(!fs.existsSync(path.join(dir, faces[1].name)), 'uninstall left an installed face');
    assert.equal(installer.run({ dir, force: true }, config).code, 0, 'force');
    assert.ok(fs.readFileSync(path.join(dir, faces[0].name)).equals(fs.readFileSync(faces[0].source)), 'force did not replace');
    assert.equal(installer.run({ dir, check: true }, config).code, 0, 'check after force');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(installer.userFontDir('darwin', {}, '/h'), path.join('/h', 'Library', 'Fonts'));
  assert.equal(installer.userFontDir('linux', {}, '/h'), path.join('/h', '.local', 'share', 'fonts'));
  assert.equal(installer.userFontDir('linux', { XDG_DATA_HOME: '/x' }, '/h'), path.join('/x', 'fonts'));
  assert.equal(installer.userFontDir('win32', { LOCALAPPDATA: 'C:\\L' }, '/h'), path.join('C:\\L', 'Microsoft', 'Windows', 'Fonts'));
  const [regular, bold] = installer.shippedFaces(config);
  assert.equal(installer.registryName(regular), 'DejaVu Sans Mono (TrueType)');
  assert.equal(installer.registryName(bold), 'DejaVu Sans Mono Bold (TrueType)');
  assert.match(installer.terminalHint('DejaVu Sans Mono', { TERM_PROGRAM: 'iTerm.app' }), /iTerm2.*Profiles > Text/);
  assert.match(installer.terminalHint('DejaVu Sans Mono', { WT_SESSION: '1' }), /Windows Terminal/);
  assert.match(installer.terminalHint('DejaVu Sans Mono', {}), /DejaVu Sans Mono/);
}

const checks = { font: checkFont, apply: checkApply, preferences: checkPreferences, world: checkWorld, installer: checkInstaller };
for (const fn of Object.values(checks)) fn();
console.log(`Glyph and font contracts: PASS ${Object.keys(checks).join(' ')}`);
