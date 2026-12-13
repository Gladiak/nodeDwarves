'use strict';

// The Annals' records on disk (`LIFE_SIM.md` 5.2): one JSON file per colony in `<saves>/annals/`, holding its Ages
// (numbers, population curve, Chronicle chapters, champions, notable dwarves, the Age-end map), written by the game
// app at each save and each Age's end and read by the start menu. Presentation only: nothing here is read back into
// a colony, a save, training or the measurement tools, and nothing draws a random number.

const fs = require('fs');
const path = require('path');
const { getSaveSettings } = require('./persistence');

const SCHEMA_VERSION = 1;
const ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
const IMPORTANCE = ['ambient', 'notable', 'major', 'critical', 'legendary'];
const CHAPTER_IDS = ['settlement_growth', 'crises', 'politics', 'expeditions', 'heroes', 'deaths', 'legacy'];
// Characters of a map cell's style index (two per cell, up to 4,096 styles).
const STYLE_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// The Annals' settings from `startup.annals`, with the folder under the save folder; null when they are off.
function getAnnalsSettings(config, saveSettings = getSaveSettings(config)) {
  const raw = config && config.startup && config.startup.annals;
  if (!raw || raw.enabled !== true || !saveSettings || saveSettings.enabled === false) return null;
  const count = (value, min, max) => Math.max(min, Math.min(max, Math.floor(Number(value) || 0)));
  const folder = typeof raw.directory === 'string' && /^[A-Za-z0-9_-]+$/.test(raw.directory) ? raw.directory : null;
  if (!folder) return null;
  return {
    directory: path.join(saveSettings.directory, folder),
    sampleEveryTicks: count(raw.sample_every_ticks, 1, 100000),
    maxCurvePoints: count(raw.max_curve_points, 8, 4096),
    maxAges: count(raw.max_ages, 1, 1024),
    maxClaimsPerChapter: count(raw.max_claims_per_chapter, 0, 64),
    notables: count(raw.notables, 0, 64),
    deedsPerNotable: count(raw.deeds_per_notable, 0, 32),
    mapColumns: count(raw.map_columns, 8, 400),
    mapRows: count(raw.map_rows, 4, 200),
    maxBytes: count(raw.max_record_bytes, 4096, 268435456),
    exportDirectory: String(raw.export_directory || ''),
    exportMaps: raw.export_maps === true,
  };
}

// The file of one colony's record; null for an id that could leave the folder.
function annalsFile(settings, id) {
  if (!settings || !ID_PATTERN.test(String(id || ''))) return null;
  return path.join(settings.directory, `${id}.json`);
}

// An empty record for a colony.
function createAnnalsRecord(fields, nowIso) {
  return sanitizeAnnals({
    schemaVersion: SCHEMA_VERSION, ...fields, createdAt: nowIso, updatedAt: nowIso, saveDeleted: false, ages: [],
  }, null);
}

// Read one colony's record; null when there is none or it cannot be read.
function readAnnals(settings, id) {
  const file = annalsFile(settings, id);
  if (!file || !fs.existsSync(file)) return null;
  try {
    const stat = fs.statSync(file);
    if (stat.size > settings.maxBytes) return null;
    return sanitizeAnnals(JSON.parse(fs.readFileSync(file, 'utf8')), settings);
  } catch (_) {
    return null;
  }
}

// Every readable record, the most recently written first.
function listAnnals(settings) {
  if (!settings || !fs.existsSync(settings.directory)) return [];
  const records = [];
  for (const name of fs.readdirSync(settings.directory)) {
    const match = /^([A-Za-z0-9_-]{4,64})\.json$/.exec(name);
    if (!match) continue;
    const record = readAnnals(settings, match[1]);
    if (record && record.id === match[1]) records.push(record);
  }
  return records.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id));
}

// How many colonies have a page (the home screen's hint), without reading them.
function countAnnals(settings) {
  if (!settings || !fs.existsSync(settings.directory)) return 0;
  return fs.readdirSync(settings.directory).filter((name) => /^[A-Za-z0-9_-]{4,64}\.json$/.test(name)).length;
}

// Write a record whole, atomically (a temporary file renamed over the old one). A record past the size bound loses
// the export snapshots of its oldest Ages first, then their map pictures, until it fits (their texts stay); one that
// still does not fit is refused.
function writeAnnals(settings, record) {
  const clean = sanitizeAnnals(record, settings);
  const file = clean && annalsFile(settings, clean.id);
  if (!file) throw new Error('Invalid Annals record.');
  const text = fitAnnals(clean, settings.maxBytes);
  if (text === null) throw new Error('Annals record too large.');
  fs.mkdirSync(settings.directory, { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text, 'utf8');
  fs.renameSync(temporary, file);
  return clean;
}

// The record's text within `maxBytes`: the oldest Ages' snapshots, then their maps, dropped until it fits; null
// when it cannot.
function fitAnnals(clean, maxBytes) {
  const text = `${JSON.stringify(clean)}\n`;
  let size = Buffer.byteLength(text);
  if (size <= maxBytes) return text;
  for (const field of ['snapshot', 'map']) {
    for (const age of clean.ages) {
      if (size <= maxBytes) break;
      if (!age[field]) continue;
      size -= Buffer.byteLength(JSON.stringify(age[field])) - 4; // the value becomes `null`
      age[field] = null;
    }
  }
  const fitted = `${JSON.stringify(clean)}\n`;
  return Buffer.byteLength(fitted) <= maxBytes ? fitted : null;
}

// Remove a colony's record (only its own file, inside the Annals folder).
function deleteAnnals(settings, id) {
  const file = annalsFile(settings, id);
  if (file && fs.existsSync(file)) fs.unlinkSync(file);
}

// A colony whose save was deleted keeps its page: the record is marked and stays.
function keepAnnals(settings, id, nowIso) {
  const record = readAnnals(settings, id);
  if (!record) return null;
  return writeAnnals(settings, { ...record, saveDeleted: true, updatedAt: nowIso || record.updatedAt });
}

// A population curve within `max` points: every k-th point kept, the first and the last always.
function boundCurve(points, max) {
  const list = Array.isArray(points) ? points : [];
  if (list.length <= max) return list.slice();
  const step = Math.ceil((list.length - 1) / (max - 1));
  const kept = list.filter((_, index) => index % step === 0);
  if (kept[kept.length - 1] !== list[list.length - 1]) kept.push(list[list.length - 1]);
  return kept.slice(-max);
}

// Encode a style index as two characters; decode them back.
function encodeStyle(index) {
  return STYLE_DIGITS[Math.floor(index / 64) % 64] + STYLE_DIGITS[index % 64];
}
function decodeStyle(text, at) {
  return STYLE_DIGITS.indexOf(text[at * 2]) * 64 + STYLE_DIGITS.indexOf(text[at * 2 + 1]);
}

// A record cleaned and bounded: unknown fields dropped, numbers made finite, lists cut to the settings' bounds
// (without settings only shapes are checked). Null when it is not a record.
function sanitizeAnnals(raw, settings) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Number(raw.schemaVersion) !== SCHEMA_VERSION) return null;
  if (!ID_PATTERN.test(String(raw.id || ''))) return null;
  const bound = (list, max) => (Array.isArray(list) ? (settings ? list.slice(0, max) : list.slice()) : []);
  const ages = (Array.isArray(raw.ages) ? raw.ages : []).map((age) => sanitizeAge(age, settings, bound)).filter(Boolean);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: String(raw.id),
    name: text(raw.name, 64),
    scenario: text(raw.scenario, 96),
    scenarioId: typeof raw.scenarioId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.scenarioId) ? raw.scenarioId : null,
    seed: int(raw.seed),
    archetype: text(raw.archetype, 48),
    width: int(raw.width),
    height: int(raw.height),
    gameVersion: text(raw.gameVersion, 24),
    createdAt: text(raw.createdAt, 32),
    updatedAt: text(raw.updatedAt, 32),
    saveDeleted: raw.saveDeleted === true,
    ages: settings ? ages.slice(-settings.maxAges) : ages,
  };
}

// One Age cleaned and bounded.
function sanitizeAge(raw, settings, bound) {
  if (!raw || typeof raw !== 'object') return null;
  const numbers = raw.numbers && typeof raw.numbers === 'object' ? raw.numbers : {};
  const maybe = (value) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : int(value));
  const curve = (Array.isArray(raw.curve) ? raw.curve : [])
    .filter((point) => Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])))
    .map(([tick, population]) => [int(tick), int(population)]);
  return {
    cycle: int(raw.cycle),
    hold: text(raw.hold, 64),
    ended: raw.ended === true,
    endedAt: text(raw.endedAt, 32),
    ticks: int(raw.ticks),
    endReason: ['lode', 'artifacts'].includes(raw.endReason) ? raw.endReason : null,
    numbers: {
      population: int(numbers.population), peak: int(numbers.peak), births: int(numbers.births),
      deaths: int(numbers.deaths), avoidable: int(numbers.avoidable), depth: maybe(numbers.depth),
      maxDepth: maybe(numbers.maxDepth), lodePct: maybe(numbers.lodePct),
    },
    curve: settings ? boundCurve(curve, settings.maxCurvePoints) : curve,
    chapters: (Array.isArray(raw.chapters) ? raw.chapters : [])
      .filter((chapter) => chapter && CHAPTER_IDS.includes(chapter.id))
      .map((chapter) => ({ id: chapter.id,
        claims: bound(chapter.claims, settings && settings.maxClaimsPerChapter).filter((claim) => claim && typeof claim === 'object')
          .map((claim) => ({ tick: int(claim.tick), importance: importance(claim.importance), text: text(claim.text, 240) || '' })) })),
    champions: bound(raw.champions, 64).filter((entry) => entry && typeof entry === 'object')
      .map((entry) => ({ seasonId: int(entry.seasonId), name: text(entry.name, 64) || '', tick: int(entry.tick) })),
    notables: bound(raw.notables, settings && settings.notables).filter((entry) => entry && typeof entry === 'object')
      .map((entry) => ({
        id: text(entry.id, 64) || '', name: text(entry.name, 64) || '', alive: entry.alive === true,
        score: int(entry.score), defining: text(entry.defining, 240),
        deeds: bound(entry.deeds, settings && settings.deedsPerNotable).filter((deed) => deed && typeof deed === 'object')
          .map((deed) => ({ tick: int(deed.tick), importance: importance(deed.importance), text: text(deed.text, 240) || '' })),
      })),
    names: sanitizeNames(raw.names),
    map: sanitizeMap(raw.map),
    snapshot: raw.snapshot && typeof raw.snapshot === 'object' && !Array.isArray(raw.snapshot) ? raw.snapshot : null,
  };
}

// The names of the dwarves an Age's texts cite by id: `dwarf_<n>` to a name, at most 512.
function sanitizeNames(raw) {
  const names = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return names;
  for (const id of Object.keys(raw).filter((key) => /^dwarf_\d+$/.test(key)).sort().slice(0, 512)) {
    if (typeof raw[id] === 'string' && raw[id]) names[id] = plain(raw[id]).slice(0, 64);
  }
  return names;
}

// A stored map picture: rows of glyphs and of style indices, with the palette of styles; null when malformed.
function sanitizeMap(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const width = int(raw.width); const height = int(raw.height);
  const glyphs = Array.isArray(raw.glyphs) ? raw.glyphs.map(plain) : [];
  const styles = Array.isArray(raw.styles) ? raw.styles.map(String) : [];
  // A style that is not a run of SGR codes is drawn plain, so the indices after it keep their meaning.
  const palette = Array.isArray(raw.palette) ? raw.palette.map(String).map((entry) => (/^(\x1b\[[0-9;]*m)*$/.test(entry) ? entry : '')) : [];
  if (!width || !height || glyphs.length !== height || styles.length !== height) return null;
  if (glyphs.some((row) => Array.from(row).length !== width) || styles.some((row) => row.length !== width * 2)) return null;
  return { width, height, palette, glyphs, styles };
}

function int(value) { return Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0; }
// A stored text without control characters (a record is drawn on the terminal), cut to `max`.
function text(value, max) { return typeof value === 'string' && value ? plain(value).slice(0, max) : null; }
function plain(value) { return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '); }
function importance(value) { return IMPORTANCE.includes(value) ? value : 'ambient'; }

module.exports = {
  SCHEMA_VERSION, IMPORTANCE, CHAPTER_IDS, getAnnalsSettings, annalsFile, createAnnalsRecord, readAnnals, listAnnals, countAnnals,
  writeAnnals, deleteAnnals, keepAnnals, boundCurve, encodeStyle, decodeStyle, sanitizeAnnals,
};
