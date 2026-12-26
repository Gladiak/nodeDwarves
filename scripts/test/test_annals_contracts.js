#!/usr/bin/env node
'use strict';

// The Annals contracts (LIFE_SIM.md 5.2, `startup.annals`): the hall of every colony and Age on the start menu.
// Storage: the settings (none with the Annals or saves off), file names that cannot leave the folder, atomic writes,
// round trips, records bounded and cleaned (no control character reaches the terminal), a record past the size bound
// trimmed (its oldest Ages' snapshots, then their maps) or refused with the old file kept, a page kept or deleted
// with its save and nothing else touched. The tracker on a
// seeded game played to its first Age end with a tiny lode: the game exactly the game without the Annals, no
// `Math.random`, the Age frozen at its end (numbers, curve, chapters, notables, the hold's name, the dwarves the facts
// cite named, a map picture, an export snapshot), the next Age written beside it, a reload going on from the record and
// a save made before an Age's end reopening it. The screens (hall, book, notable dwarves, empty) at 80x24, 120x40 and
// 180x56 in English and Italian: every row the screen's width, no raw key, placeholder or dwarf id, the way back
// always shown, the book scrolled to its last line, pointer places for the colonies and the Ages, no `Math.random` and
// the record unchanged. The menu: the Annals' door on the home screen, hall, book and notable dwarves and back with
// Esc, a deleted colony asked about its page (D keeps it, X deletes it too) and the book exported from the hall. The
// export: the book's Markdown in both languages, each Age's map drawn by the export script (a stand-in process here)
// and linked, a failing or cancelled drawing leaving the book without the link, the book's folder inside the data root.

const assert = require('assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const { loadConfig } = require('../../src/config');
const { beforeStruggle } = require('./before_struggle');
const { buildRuntime } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { withSessionRandom } = require('../../src/session/session_random');
const { getSaveSettings, saveGame, listSavedGames } = require('../../src/session/persistence');
const { setDataRoot } = require('../../src/session/data_root');
const { shouldTriggerEndgameReset, runEndgameReset } = require('../../src/simulation/conflict/endgame');
const annals = require('../../src/session/annals');
const { createAnnalsTracker } = require('../../src/runtime/annals_capture');
const { exportAnnalsBook, bookMarkdown, bookDirectory, mapArgs } = require('../../src/runtime/annals_export');
const { annalsModel, bookMaxScroll, chronicleLines, annalsPanel, bookGeometry } = require('../../src/render/annals');
const { renderStartMenu } = require('../../src/render/start_menu');
const { showStartMenu } = require('../../src/runtime/start_menu');

const baseConfig = loadConfig();
const strip = (text) => String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const RAW = /menu\.annals|menu\.main|legend\.export|content\.scenarios|\{[a-z_]+\}|undefined|NaN|\[object/;
const SIZES = [[80, 24], [120, 40], [180, 56]];

// Run `fn` with Math.random replaced by a trap.
function withoutRandom(fn, what) {
  const native = Math.random;
  Math.random = () => { throw new Error(`Math.random called by ${what}`); };
  try { return fn(); } finally { Math.random = native; }
}

// A scratch folder removed at the end.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-annals-'));

// The Annals' settings on a scratch folder.
function settingsIn(directory, change = () => {}) {
  const config = structuredClone(baseConfig);
  change(config);
  return { config, settings: annals.getAnnalsSettings(config, { enabled: true, directory }) };
}

// A small but complete record, its Ages built by hand.
function handRecord(id, fields = {}) {
  const map = { width: 4, height: 2, palette: ['', '\x1b[32m'], glyphs: ['♣♣≈≈', '⌂ ▲▲'], styles: ['ABABAAAA', 'ABAAABAB'] };
  return {
    schemaVersion: annals.SCHEMA_VERSION, id, name: 'Stone Rest', scenario: 'Free colony', scenarioId: 'free', seed: 7,
    archetype: 'coast', width: 120, height: 39, gameVersion: '4.0.0', createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z', saveDeleted: false,
    ages: [{
      cycle: 0, hold: 'Stone Rest', ended: true, endedAt: '2026-12-01T11:00:00.000Z', ticks: 8000, endReason: 'lode',
      numbers: { population: 40, peak: 120, births: 200, deaths: 190, avoidable: 3, depth: 4, maxDepth: 4, lodePct: 90 },
      curve: [[0, 30], [4000, 120], [8000, 40]],
      chapters: [{ id: 'crises', claims: [{ tick: 900, importance: 'major', text: 'Patrol: dwarf_77 slays a raiding beast' }] }],
      champions: [{ seasonId: 1, name: 'Borin Deepaxe', tick: 1200 }],
      notables: [{ id: 'dwarf_77', name: 'dwarf_77', alive: false, score: 9, defining: 'Patrol: dwarf_77 slays a raiding beast',
        deeds: [{ tick: 900, importance: 'major', text: 'Patrol: dwarf_77 slays a raiding beast' }] }],
      names: {}, map, snapshot: null,
    }],
    ...fields,
  };
}

// ---------- storage ----------

function storageContracts() {
  const directory = path.join(scratch, 'storage');
  const { config, settings } = settingsIn(directory);
  assert.equal(settings.directory, path.join(directory, 'annals'), 'the Annals live in the save folder');
  assert.equal(annals.getAnnalsSettings(config, { enabled: false, directory }), null, 'no Annals without saves');
  assert.equal(settingsIn(directory, (c) => { c.startup.annals.enabled = false; }).settings, null, 'the switch turns them off');
  assert.equal(settingsIn(directory, (c) => { c.startup.annals.directory = '../out'; }).settings, null, 'a folder that leaves the saves');
  for (const id of ['../escape', 'abc', 'a/b/c/d', '', 'x'.repeat(65)]) assert.equal(annals.annalsFile(settings, id), null, `id ${id}`);

  const record = handRecord('aaaaaaaaaaaaaaaaaaaaaaaa');
  const written = annals.writeAnnals(settings, record);
  assert.deepEqual(annals.readAnnals(settings, record.id), written, 'a record reads back as written');
  assert.deepEqual(written.ages[0].names, {}, 'names default to none');
  assert(!fs.readdirSync(settings.directory).some((name) => name.endsWith('.tmp')), 'no temporary file left');
  annals.writeAnnals(settings, handRecord('bbbbbbbbbbbbbbbbbbbbbbbb', { updatedAt: '2026-12-02T10:00:00.000Z' }));
  assert.deepEqual(annals.listAnnals(settings).map((entry) => entry.id), ['bbbbbbbbbbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaaaaaaaaaa'],
    'the most recently written first');
  assert.equal(annals.countAnnals(settings), 2);

  // Bounds and cleaning.
  const long = handRecord('cccccccccccccccccccccccc');
  const age = long.ages[0];
  long.ages = Array.from({ length: settings.maxAges + 5 }, (_, cycle) => ({ ...age, cycle }));
  age.curve = Array.from({ length: 1000 }, (_, index) => [index * 10, index]);
  long.ages[long.ages.length - 1] = { ...age, cycle: long.ages.length - 1,
    curve: Array.from({ length: 1000 }, (_, index) => [index * 10, index]),
    chapters: [{ id: 'crises', claims: Array.from({ length: 40 }, (_, tick) => ({ tick, importance: 'epic', text: `fact\x1b[31m ${tick}` })) },
      { id: 'gossip', claims: [{ tick: 1, importance: 'major', text: 'not a chapter' }] }],
    notables: Array.from({ length: 40 }, (_, index) => ({ ...age.notables[0], id: `dwarf_${index}`,
      deeds: Array.from({ length: 20 }, (_, tick) => ({ tick, importance: 'major', text: 'deed' })) })),
    names: { dwarf_1: 'Gimra\x07 Stone', 'not-an-id': 'x', dwarf_2: 5 },
    map: { ...age.map, palette: ['', 'rm -rf'], glyphs: ['♣\x1b≈≈', '⌂ ▲▲'] } };
  const clean = annals.sanitizeAnnals(long, settings);
  assert.equal(clean.ages.length, settings.maxAges, 'at most max_ages, the latest kept');
  const last = clean.ages[clean.ages.length - 1];
  assert.equal(last.cycle, long.ages.length - 1);
  assert(last.curve.length <= settings.maxCurvePoints, 'the curve bounded');
  assert.deepEqual(last.curve[0], [0, 0]);
  assert.deepEqual(last.curve[last.curve.length - 1], [9990, 999], 'the curve keeps its first and last point');
  assert.deepEqual(last.chapters.map((chapter) => chapter.id), ['crises'], 'unknown chapters dropped');
  assert.equal(last.chapters[0].claims.length, settings.maxClaimsPerChapter, 'claims bounded');
  assert(last.chapters[0].claims.every((claim) => claim.importance === 'ambient' && !/[\x00-\x1f]/.test(claim.text)),
    'unknown importance is ambient and no control character survives');
  assert.equal(last.notables.length, settings.notables, 'notable dwarves bounded');
  assert(last.notables.every((entry) => entry.deeds.length === settings.deedsPerNotable), 'deeds bounded');
  assert.deepEqual(last.names, { dwarf_1: 'Gimra  Stone' }, 'names only for dwarf ids, cleaned');
  assert.deepEqual(last.map.palette, ['', ''], 'a palette entry that is not SGR is drawn plain');
  assert.equal(last.map.glyphs[0], '♣ ≈≈', 'no control character in the map');
  assert.equal(annals.sanitizeAnnals({ ...long, schemaVersion: 99 }, settings), null, 'another schema is not read');
  assert.equal(annals.sanitizeAnnals({ ...long, id: '../x' }, settings), null);

  // The size bound refuses a record and keeps the old file.
  const small = { ...settings, maxBytes: 4096 };
  const before = fs.readFileSync(annals.annalsFile(settings, 'aaaaaaaaaaaaaaaaaaaaaaaa'), 'utf8');
  const big = handRecord('aaaaaaaaaaaaaaaaaaaaaaaa');
  big.ages[0].chapters[0].claims = Array.from({ length: 12 }, (_, tick) => ({ tick, importance: 'major', text: 'x'.repeat(240) }));
  assert.throws(() => annals.writeAnnals(small, big), /too large/);
  assert.equal(fs.readFileSync(annals.annalsFile(settings, 'aaaaaaaaaaaaaaaaaaaaaaaa'), 'utf8'), before, 'the old record kept');
  // A record past the bound loses its oldest Ages' snapshots first, then their maps; the texts stay.
  const heavy = handRecord('gggggggggggggggggggggggg');
  const snapshot = { structures: Array.from({ length: 60 }, (_, index) => ({ type: 'house', x: index, y: 1 })) };
  heavy.ages = [0, 1, 2].map((cycle) => ({ ...heavy.ages[0], cycle, snapshot }));
  const full = Buffer.byteLength(JSON.stringify(annals.sanitizeAnnals(heavy, settings)));
  const one = Buffer.byteLength(JSON.stringify(snapshot));
  const fitted = annals.writeAnnals({ ...settings, maxBytes: full - one + 8 }, heavy);
  assert.deepEqual(fitted.ages.map((age) => Boolean(age.snapshot)), [false, true, true], 'the oldest snapshot dropped first');
  assert(fitted.ages.every((age) => age.map && age.chapters.length), 'maps and facts kept');
  const tight = annals.writeAnnals({ ...settings, maxBytes: full - 3 * one + 8 }, heavy);
  assert(tight.ages.every((age) => !age.snapshot) && tight.ages.some((age) => age.map), 'then every snapshot, the maps last');
  annals.deleteAnnals(settings, 'gggggggggggggggggggggggg');

  // A corrupt file is skipped; keeping and deleting touch only the colony's own file.
  fs.writeFileSync(path.join(settings.directory, 'dddddddddddddddddddddddd.json'), '{ not json');
  fs.writeFileSync(path.join(settings.directory, 'notes.txt'), 'mine');
  assert.equal(annals.readAnnals(settings, 'dddddddddddddddddddddddd'), null);
  assert.equal(annals.listAnnals(settings).length, 2, 'a corrupt record is not listed');
  const kept = annals.keepAnnals(settings, 'aaaaaaaaaaaaaaaaaaaaaaaa', '2026-12-03T10:00:00.000Z');
  assert.equal(kept.saveDeleted, true);
  assert.deepEqual(kept.ages, written.ages, 'a kept page keeps its Ages');
  annals.deleteAnnals(settings, 'bbbbbbbbbbbbbbbbbbbbbbbb');
  annals.deleteAnnals(settings, '../storage');
  assert.deepEqual(fs.readdirSync(settings.directory).sort(),
    ['aaaaaaaaaaaaaaaaaaaaaaaa.json', 'dddddddddddddddddddddddd.json', 'notes.txt'], 'only the chosen page deleted');
}

// ---------- the tracker on a played game ----------

// A seeded colony whose lode ends the first Age within a few thousand ticks.
function playedSession(seed) {
  const config = beforeStruggle(structuredClone(baseConfig));
  config.endgame.lode.reserve = 12;
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  return createGameSession(config, runtime, { scenarioId: 'free', seed });
}

// One tick of the game as the game app plays it; true when an Age ended.
function tick(session, tracker) {
  advanceGameSession(session);
  if (tracker) withoutRandom(() => tracker.sample(), 'the Annals sample');
  if (!shouldTriggerEndgameReset(session.state, session.config)) return false;
  if (tracker) withoutRandom(() => assert(tracker.endAge(), 'the ended Age is written'), 'the Annals at an Age end');
  withSessionRandom(session.random, () => runEndgameReset(session.state, session.config, session.runtime));
  return true;
}

function trackerContracts() {
  const { settings } = settingsIn(path.join(scratch, 'played'));
  const played = playedSession(31);
  const twin = playedSession(31);
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const now = () => new Date(clock += 60000).toISOString();
  const errors = [];
  const tracker = createAnnalsTracker(played, settings, { now, onError: (error) => errors.push(error) });
  let endedAt = null;
  for (let step = 0; step < 9000 && endedAt === null; step += 1) {
    const ended = tick(played, tracker);
    assert.equal(tick(twin, null), ended, 'the twin ends its Age on the same tick');
    if (ended) endedAt = played.state.tick;
    else if (played.state.tick % 1500 === 0) withoutRandom(() => assert(tracker.checkpoint()), 'the Annals checkpoint');
  }
  assert(endedAt !== null, 'the tiny lode ends the first Age');
  const first = structuredClone(annals.readAnnals(settings, played.id).ages[0]);
  assert.equal(first.cycle, 0);
  assert.equal(first.ended, true);
  assert.equal(first.endReason, 'lode');
  assert(typeof first.hold === 'string' && first.hold.length > 0, 'the Age keeps its hold\'s name');
  assert(first.ticks > 0 && first.numbers.peak >= first.numbers.population && first.numbers.peak > 0);
  assert(first.curve.length > 3 && first.curve.length <= settings.maxCurvePoints);
  assert(first.curve.every((point, index) => index === 0 || point[0] > first.curve[index - 1][0]), 'the curve in time order');
  assert(first.chapters.length > 0 && first.chapters.every((chapter) => annals.CHAPTER_IDS.includes(chapter.id)
    && chapter.claims.length <= settings.maxClaimsPerChapter));
  assert(first.notables.length > 0 && first.notables.length <= settings.notables);
  const cited = new Set(JSON.stringify([first.chapters, first.notables]).match(/\bdwarf_\d+\b/g) || []);
  assert(Object.keys(first.names).every((id) => cited.has(id)), 'names only for the dwarves the texts cite');
  assert(first.map && first.map.width <= settings.mapColumns && first.map.height <= settings.mapRows && first.map.glyphs.some((row) => /\S/.test(row)),
    'a map picture of the Age');
  assert(first.snapshot && Array.isArray(first.snapshot.structures) && first.snapshot.structures.length > 0, 'an export snapshot');

  for (let step = 0; step < 300; step += 1) { tick(played, tracker); tick(twin, null); }
  withoutRandom(() => assert(tracker.checkpoint()), 'the Annals checkpoint');
  assert.equal(errors.length, 0, errors.join('\n'));
  assert(isDeepStrictEqual(played.state, twin.state), 'the game with the Annals is exactly the game without them');
  const record = annals.readAnnals(settings, played.id);
  assert.equal(record.ages.length, 2, 'the next Age written beside the ended one');
  assert.deepEqual(record.ages[0], first, 'an ended Age stays as it ended');
  assert.equal(record.ages[1].ended, false);
  assert(record.ages[1].curve.every(([at]) => at <= played.state.tick));

  // A reload goes on from the record; a save made before an Age's end opens that Age again.
  const reloaded = createAnnalsTracker(played, settings, { now });
  assert.deepEqual(reloaded.record.ages, record.ages, 'a reload reads the record');
  reloaded.checkpoint();
  assert.deepEqual(annals.readAnnals(settings, played.id).ages[0], first);
  const reopened = structuredClone(record);
  Object.assign(reopened.ages[1], { ended: true, endReason: 'lode', ticks: played.state.tick + 500 });
  annals.writeAnnals(settings, reopened);
  assert.equal(createAnnalsTracker(played, settings, { now }).record.ages[1].ended, false, 'the Age is open once more');
  annals.writeAnnals(settings, record);
  return { settings, record };
}

// ---------- the screens ----------

function screenContracts(played) {
  const kept = annals.sanitizeAnnals(handRecord('eeeeeeeeeeeeeeeeeeeeeeee', { saveDeleted: true }), null);
  const bare = annals.sanitizeAnnals(handRecord('ffffffffffffffffffffffff', { name: null }), null);
  bare.ages[0] = { ...bare.ages[0], hold: null, map: null, chapters: [], champions: [], notables: [], ended: false };
  const records = [played, kept, bare];
  const snapshot = structuredClone(records);
  for (const language of ['en', 'it']) {
    const config = structuredClone(baseConfig);
    config.display.language = language;
    for (const [width, rows] of SIZES) {
      const height = rows - 1;
      const views = [];
      records.forEach((record, colony) => record.ages.forEach((_, age) => {
        for (const mode of ['hall', 'book', 'notables']) views.push({ mode, from: 'hall', records, colony, age, scroll: 0, notable: 0, message: '' });
      }));
      views.push({ mode: 'hall', from: 'hall', records: [], colony: 0, age: 0, scroll: 0, notable: 0, message: '' });
      views.push({ mode: 'hall', from: 'hall', records, colony: 0, age: 0, scroll: 0, notable: 0, message: 'Book saved: /tmp/x/book.md' });
      for (const view of views) {
        const label = `${view.mode} ${view.records.length ? `${view.colony}/${view.age}` : 'empty'} ${width}x${rows} ${language}`;
        const out = {};
        const frame = withoutRandom(() => renderStartMenu(annalsModel(view, config, width, height), width, height, config, out), label);
        const lines = strip(frame).split('\n');
        assert.equal(lines.length, height, label);
        assert(lines.every((line) => Array.from(line).length === width), `${label}: a row overflows`);
        const text = lines.join('\n');
        assert.doesNotMatch(text, RAW, `${label}: a raw key or placeholder`);
        assert.doesNotMatch(text, /\bdwarf_\d+\b/, `${label}: a dwarf id`);
        assert(/\bEsc\b/.test(text), `${label}: the way back is shown`);
        if (!view.records.length) continue;
        assert(out.hits && out.hits.length > 0, `${label}: pointer places`);
        if (view.mode === 'hall') {
          assert(out.hits.some((hit) => /\r$/.test(hit.input)), `${label}: Enter on the selected Age`);
          assert(text.includes(view.records[view.colony].name || (language === 'en' ? 'Unnamed colony' : '')) || width < 100, `${label}: the colony's name`);
        }
      }
      // The book scrolled to its end shows its last line.
      const config2 = config;
      const view = { mode: 'book', from: 'hall', records, colony: 0, age: 0, scroll: 0, notable: 0, message: '' };
      view.scroll = bookMaxScroll(view, config2, width, height);
      const panel = annalsPanel(width, height);
      const page = bookGeometry(panel.width, panel.height);
      const lines = chronicleLines(config2, played, played.ages[0], page.textWidth, !page.twoPages).filter((line) => line.text.trim());
      const frame = strip(renderStartMenu(annalsModel(view, config2, width, height), width, height, config2, {}));
      assert(view.scroll > 0, `${width}x${rows} ${language}: the Chronicle is longer than its page`);
      assert(frame.includes(lines[lines.length - 1].text.trim()), `${width}x${rows} ${language}: the book's last line`);
    }
    if (language === 'en') {
      const text = strip(renderStartMenu(annalsModel({ mode: 'notables', from: 'hall', records, colony: 1, age: 0, scroll: 0, notable: 0, message: '' },
        config, 120, 39), 120, 39, config, {}));
      assert(text.includes('Unnamed dwarf') && text.includes('a dwarf'), 'a dwarf the colony no longer knew is left unnamed');
    }
  }
  assert.deepEqual(records, snapshot, 'drawing leaves the records unchanged');
}

// ---------- the menu ----------

function terminal(columns = 120, rows = 40) {
  const input = new EventEmitter();
  Object.assign(input, { isTTY: true, setEncoding() {}, setRawMode() {}, resume() {} });
  const output = new EventEmitter();
  let latest = '';
  Object.assign(output, { columns, rows, write(text) { if (text.startsWith('\x1b[H')) latest = strip(text.slice(3)); } });
  return { input, output, frame: () => latest, key: (text) => input.emit('data', text) };
}

async function menuContracts() {
  const directory = path.join(scratch, 'menu');
  const config = structuredClone(baseConfig);
  config.display.language = 'en';
  config.startup.menu.animations.enabled = false;
  config.startup.annals.export_maps = false;
  const saveSettings = { ...getSaveSettings(config), directory };
  const settings = annals.getAnnalsSettings(config, saveSettings);
  const runtime = buildRuntime(config.display, { columns: 100, rows: 38 });
  const colonies = [303, 404].map((seed) => {
    const session = createGameSession(config, runtime, { seed });
    for (let step = 0; step < 50; step += 1) advanceGameSession(session);
    saveGame(session, saveSettings, 'manual');
    createAnnalsTracker(session, settings).checkpoint();
    return session;
  });
  const dataRoot = path.join(scratch, 'data');
  setDataRoot(dataRoot);
  const term = terminal();
  const choice = showStartMenu(config, saveSettings, { input: term.input, output: term.output, previews: false, drawSeed: () => 101 });
  try {
    assert.match(term.frame(), /The Annals[^\n]*2 colonies/, 'the Annals\' door on the home screen');
    term.key('a');
    assert.match(term.frame(), /The Annals/);
    assert.match(term.frame(), /First Age/);
    term.key('\r');
    assert.match(term.frame(), /the colony’s book/, 'Enter opens the book');
    term.key('n');
    assert.match(term.frame(), /notable dwarves/, 'N opens the notable dwarves');
    term.key('\x1b'); await delay(120);
    assert.match(term.frame(), /the colony’s book/, 'Esc goes back to the book');
    term.key('\x1b'); await delay(120);
    term.key('e');
    const books = fs.readdirSync(path.join(dataRoot, 'chronicles', 'books'));
    assert.equal(books.length, 1, 'E writes the colony\'s book');
    assert(fs.existsSync(path.join(dataRoot, 'chronicles', 'books', books[0], 'book.md')));
    assert.match(term.frame(), /Book saved/);
    term.key('\x1b'); await delay(120);
    assert.match(term.frame(), /► The Annals/, 'Esc from the hall goes home on the Annals\' door');

    // A colony with a page is asked about it: D again keeps the page, X deletes it too.
    term.key('l');
    const first = listSavedGames(saveSettings)[0];
    term.key('d');
    assert.match(term.frame(), /D again: its page stays in the Annals/);
    term.key('d');
    assert(!fs.existsSync(first.filePath), 'D twice deletes the save');
    assert.equal(annals.readAnnals(settings, first.id).saveDeleted, true, 'its page stays, marked');
    const second = listSavedGames(saveSettings)[0];
    term.key('d');
    term.key('x');
    assert(!fs.existsSync(second.filePath), 'X deletes the save');
    assert.equal(annals.readAnnals(settings, second.id), null, 'and its page');
    assert.match(term.frame(), /and its page in the Annals deleted/);
    term.key('\x1b'); await delay(120);
    term.key('a');
    assert.match(term.frame(), /page kept/, 'the kept page in the hall');
    term.key('\x1b'); await delay(120);
    term.key('q');
    assert.equal(await choice, null);
    assert.equal(term.input.listenerCount('data'), 0);
    assert(colonies.every((session) => session.id), 'colonies founded');
  } finally {
    setDataRoot(null);
  }
}

// ---------- the export ----------

// A stand-in for the export script: draws nothing, writes the picture's file and tells where, or fails.
function fakeSpawn(calls, mode = 'ok') {
  return (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
    if (mode === 'hang') return child;
    setImmediate(() => {
      const outDir = args.find((arg) => arg.startsWith('--outDir=')).slice(9);
      const name = args.find((arg) => arg.startsWith('--name=')).slice(7);
      assert(fs.existsSync(args.find((arg) => arg.startsWith('--state=')).slice(8)), 'the snapshot is written before the drawing');
      if (mode === 'fail') { child.stderr.emit('data', 'Error: no browser\n'); child.emit('close', 1); return; }
      const png = path.join(outDir, 'png', `${name}.png`);
      fs.mkdirSync(path.dirname(png), { recursive: true });
      fs.writeFileSync(png, 'png');
      child.stdout.emit('data', `Map exported to ${png}\n`);
      child.emit('close', 0);
    });
    return child;
  };
}

// Export a book and wait for its end.
function exportBook(record, config, settings, spawn) {
  return new Promise((resolve) => {
    const progress = [];
    const handle = exportAnnalsBook(record, config, settings, { onProgress: (entry) => progress.push(entry), onDone: (result) => resolve({ result, progress, handle }) }, spawn);
    if (spawn.cancelSoon) setImmediate(() => handle.cancel());
  });
}

async function exportContracts(played) {
  const dataRoot = path.join(scratch, 'export');
  setDataRoot(dataRoot);
  try {
    for (const language of ['en', 'it']) {
      const config = structuredClone(baseConfig);
      config.display.language = language;
      const markdown = bookMarkdown(played, config);
      assert.doesNotMatch(markdown, RAW, `${language}: a raw key in the book`);
      assert.doesNotMatch(markdown, /\bdwarf_\d+\b/, `${language}: a dwarf id in the book`);
      assert(markdown.includes(played.ages[0].hold), 'each Age under its hold\'s name');
      if (language === 'it') assert(markdown.includes('Colonia libera'), 'the scenario in the player\'s language');
    }
    const config = structuredClone(baseConfig);
    config.display.language = 'en';
    const settings = annals.getAnnalsSettings(config, { enabled: true, directory: path.join(scratch, 'export-saves') });
    const calls = [];
    const { result, progress } = await exportBook(played, config, settings, fakeSpawn(calls));
    const directory = bookDirectory(settings, played);
    assert(directory.startsWith(path.join(dataRoot, 'chronicles', 'books')), 'the book inside the data root');
    assert.equal(result.ok, true, result.error);
    assert.equal(result.maps, played.ages.length);
    assert.deepEqual(progress.map((entry) => entry.index), played.ages.map((_, index) => index + 1));
    const book = fs.readFileSync(result.file, 'utf8');
    played.ages.forEach((age) => assert(book.includes(`](png/age-${age.cycle + 1}.png)`), 'each Age\'s map linked'));
    assert(!fs.readdirSync(directory).some((name) => name.startsWith('.age-')), 'the snapshots removed');
    const args = calls[0].args;
    for (const wanted of ['--layers=surface', '--includeStructures', '--scenario=free', '--language=en', '--time=day']) {
      assert(args.includes(wanted), `the export gets ${wanted}`);
    }
    assert.deepEqual(mapArgs(played, played.ages[0], config, 'x.json', 'out').filter((arg) => arg.startsWith('--seed=')),
      [`--seed=${played.ages[0].snapshot.seed}`], 'each Age drawn on its own world');

    const failed = await exportBook(played, config, settings, fakeSpawn([], 'fail'));
    assert.equal(failed.result.ok, false);
    assert.match(failed.result.error, /no browser/);
    assert(!fs.readFileSync(failed.result.file, 'utf8').includes('.png)'), 'no link to a map that was not drawn');
    const hanging = fakeSpawn([], 'hang');
    hanging.cancelSoon = true;
    const cancelled = await exportBook(played, config, settings, hanging);
    assert.equal(cancelled.result.cancelled, true, 'Esc or leaving stops the drawing');

    const escaping = { ...settings, exportDirectory: '../../outside' };
    assert(bookDirectory(escaping, played).startsWith(path.join(dataRoot, 'chronicles', 'books')), 'a folder outside the data root is not used');
  } finally {
    setDataRoot(null);
  }
}

async function main() {
  const watchdog = setTimeout(() => { throw new Error('Annals contracts stalled.'); }, 240000);
  try {
    storageContracts();
    const { record } = trackerContracts();
    screenContracts(record);
    await menuContracts();
    await exportContracts(record);
    console.log('Annals contracts passed.');
  } finally {
    clearTimeout(watchdog);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
