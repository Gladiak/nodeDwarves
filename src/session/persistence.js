'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validateGameSession } = require('./game_session');
const { getYear } = require('../simulation/map_layers');
const { loadConfig } = require('../config');
const { getDataRoot } = require('./data_root');
const { serializeSave, deserializeSave } = require('./save_bytes');
const { GAME_VERSION, getSaveVersion, assertLoadable, upgradeSession } = require('./game_version');

const ROOT = path.join(__dirname, '..', '..');
const FORMAT = 'nodedwarves-game';
const VERSION = 1;
let engineFingerprint;

// Fingerprint of the code that wrote a save, kept in the envelope for diagnosis only: compatibility
// is decided by the game version (src/session/game_version.js), so ordinary code changes never break saves.
function getEngineFingerprint() {
  if (engineFingerprint) return engineFingerprint;
  const files = ['app.js'];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true })) {
      const relative = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(relative);
      else if (entry.name.endsWith('.js')) files.push(relative);
    }
  };
  visit('src');
  const hash = crypto.createHash('sha256');
  for (const file of files.sort()) hash.update(file).update('\0').update(fs.readFileSync(path.join(ROOT, file)));
  engineFingerprint = hash.digest('hex');
  return engineFingerprint;
}

// Bound filesystem work independently of the saved gameplay configuration.
function getSaveSettings(config) {
  const raw = config.persistence || {};
  const positive = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;
  return {
    enabled: raw.enabled !== false,
    directory: path.resolve(getDataRoot(ROOT), raw.directory || 'saves'),
    intervalTicks: positive(raw.autosave_interval_ticks, 600),
    minIntervalMs: positive(raw.autosave_min_interval_ms, 30000),
    saveOnExit: raw.save_on_exit !== false,
    maxBytes: positive(raw.max_save_bytes, 67108864),
    keepBackup: raw.keep_backup !== false,
  };
}

// One letter per terrain type in the save preview map; structures override terrain.
const PREVIEW_CODES = {
  river: 'r', lake: 'l', lakeland: 'l', mountain: 'm', hill: 'h', plain: 'p', grass: 'p', fertile: 'f',
  food: 'o', pasture: 'a', forest: 'w', stone: 's', marsh: 'k', steppe: 't', scarp: 'c', sea: 'e',
};

// Downsample the surface map into a small grid of terrain codes, marking settled blocks with 'X'.
function buildPreviewMap(state, width, height) {
  const types = state.terrain && state.terrain.types;
  const mapHeight = Array.isArray(types) ? types.length : 0;
  const mapWidth = mapHeight ? types[0].length : 0;
  if (!mapWidth || !mapHeight) return [];
  const columns = Math.min(width, mapWidth);
  const rows = Math.min(height, mapHeight);
  const settled = new Set((state.structures || []).filter((entry) => Number.isFinite(entry && entry.x))
    .map((entry) => `${Math.floor(entry.x * columns / mapWidth)},${Math.floor(entry.y * rows / mapHeight)}`));
  const map = [];
  for (let row = 0; row < rows; row += 1) {
    let line = '';
    for (let column = 0; column < columns; column += 1) {
      if (settled.has(`${column},${row}`)) { line += 'X'; continue; }
      const counts = {};
      let best = '.';
      for (let y = Math.floor(row * mapHeight / rows); y < Math.floor((row + 1) * mapHeight / rows); y += 1) {
        for (let x = Math.floor(column * mapWidth / columns); x < Math.floor((column + 1) * mapWidth / columns); x += 1) {
          const code = PREVIEW_CODES[types[y][x]] || '.';
          counts[code] = (counts[code] || 0) + 1;
          if (best === '.' || counts[code] > counts[best]) best = code;
        }
      }
      line += best;
    }
    map.push(line);
  }
  return map;
}

// Preview grid size from config.persistence, bounded.
function getPreviewSize(config) {
  const raw = (config && config.persistence) || {};
  const bounded = (value, fallback, max) => Math.min(max, Number.isSafeInteger(value) && value > 0 ? value : fallback);
  return { width: bounded(raw.preview_width, 60, 120), height: bounded(raw.preview_height, 16, 40),
    historyPoints: bounded(raw.preview_history_points, 24, 120) };
}

// Small read-only picture of the colony for the load screen; never read back into gameplay.
function buildSavePreview(session) {
  const { state, config } = session;
  const size = getPreviewSize(config);
  const history = Array.isArray(state.renderState && state.renderState.telemetryReportHistory)
    ? state.renderState.telemetryReportHistory : [];
  const population = history.map((sample) => Number(sample && sample.population) || 0)
    .slice(-(size.historyPoints - 1));
  population.push(state.dwarves.length);
  const latest = history[history.length - 1] || {};
  const ratio = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null);
  return {
    map: buildPreviewMap(state, size.width, size.height),
    population,
    food: ratio(latest.food),
    water: ratio(latest.water),
    year: getYear(state.tick, config),
    season: state.season && state.season.name ? String(state.season.name) : null,
  };
}

// Describe a slot without using wall time to advance gameplay.
function summarizeSession(session, reason) {
  return {
    id: session.id,
    scenario: session.scenario.name,
    seed: session.scenario.seed,
    tick: session.state.tick,
    cycle: Number(session.state.cycleStats && session.state.cycleStats.count || 0),
    population: session.state.dwarves.length,
    advances: session.controller.advances,
    width: session.runtime.gridWidth,
    height: session.runtime.gridHeight,
    reason,
    preview: buildSavePreview(session),
  };
}

// Preserve shared job references, numeric sentinels, maps and typed arrays losslessly.
function encodeSave(session, reason = 'manual') {
  validateGameSession(session);
  const body = {
    format: FORMAT,
    version: VERSION,
    gameVersion: GAME_VERSION,
    engine: getEngineFingerprint(),
    nodeMajor: Number(process.versions.node.split('.')[0]),
    savedAt: new Date().toISOString(),
    summary: summarizeSession(session, reason),
    data: serializeSave(session).toString('base64'),
  };
  // The envelope is the body's JSON with the checksum as its last key: the same bytes as stringifying
  // { ...body, checksum }, without serializing the multi-megabyte payload a second time.
  const json = JSON.stringify(body);
  const checksum = crypto.createHash('sha256').update(json).digest('hex');
  return `${json.slice(0, -1)},"checksum":${JSON.stringify(checksum)}}\n`;
}

// Verify version, integrity and engine before deserializing a complete session graph.
function decodeSave(text, options = {}) {
  const envelope = JSON.parse(text);
  if (!envelope || envelope.format !== FORMAT || envelope.version !== VERSION) {
    throw new Error('Unsupported saved-game format or version.');
  }
  const { checksum, ...body } = envelope;
  const expected = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  if (typeof checksum !== 'string' || checksum !== expected) throw new Error('Saved-game checksum mismatch.');
  if (typeof body.data !== 'string' || !body.summary || !Number.isFinite(Date.parse(body.savedAt))) {
    throw new Error('Invalid saved-game envelope.');
  }
  const gameVersion = getSaveVersion(body);
  assertLoadable(gameVersion);
  if (options.summaryOnly) return { summary: body.summary, savedAt: body.savedAt, gameVersion };
  // An older release's colony is upgraded in memory before validation; its next checkpoint is written
  // by this version. Missing config keys come from the default config.json.
  const decoded = deserializeSave(Buffer.from(body.data, 'base64'));
  if (!decoded || typeof decoded !== 'object') throw new Error('Incomplete saved game.');
  const defaults = { ...(options.defaults || loadConfig()) };
  delete defaults.kingdoms;
  const { session, upgradedFrom } = upgradeSession(decoded, gameVersion, { defaults });
  validateGameSession(session);
  return { session, summary: summarizeSession(session, body.summary.reason), savedAt: body.savedAt, gameVersion: GAME_VERSION, upgradedFrom };
}

// Check length before allocating or parsing a file from disk.
function readSave(filePath, settings, options) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > settings.maxBytes) {
      throw new Error('Saved-game file is empty, too large or not a regular file.');
    }
    return decodeSave(fs.readFileSync(fd, 'utf8'), options);
  } finally {
    fs.closeSync(fd);
  }
}

// Write and flush a sibling temporary file before replacing the visible checkpoint.
function atomicWrite(filePath, text) {
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, filePath);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

// Checkpoints this process wrote, or loaded and verified, by path: the file identity (inode, size,
// modification time) they had then. A primary that still has it holds exactly those verified bytes.
const verifiedCheckpoints = new Map();

// Identity of a file on disk, or null when it cannot be read.
function fileIdentity(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch (_) {
    return null;
  }
}

// Remember a checkpoint whose content is known to be valid.
function rememberCheckpoint(filePath) {
  const identity = fileIdentity(filePath);
  if (identity) verifiedCheckpoints.set(filePath, identity);
  else verifiedCheckpoints.delete(filePath);
}

// Keep the verified primary as the backup through a hard link (no read, decode or copy; the primary stays in
// place until its replacement is written). False when the primary is not the verified one or the file
// system refuses links, so the caller verifies and copies it instead.
function linkVerifiedBackup(filePath) {
  const known = verifiedCheckpoints.get(filePath);
  if (!known || fileIdentity(filePath) !== known) return false;
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.linkSync(filePath, temporary);
    fs.renameSync(temporary, `${filePath}.bak`);
    return true;
  } catch (_) {
    return false;
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

// Persist one colony; preserve a valid previous checkpoint even after primary corruption.
function saveGame(session, settings, reason = 'manual') {
  if (!settings.enabled) throw new Error('Game saving is disabled in config.json.');
  const text = encodeSave(session, reason);
  if (Buffer.byteLength(text) > settings.maxBytes) throw new Error('Saved game exceeds max_save_bytes.');
  fs.mkdirSync(settings.directory, { recursive: true });
  const filePath = path.join(settings.directory, `${session.id}.json`);
  if (settings.keepBackup && fs.existsSync(filePath) && !linkVerifiedBackup(filePath)) {
    let previous;
    try {
      readSave(filePath, settings);
      previous = fs.readFileSync(filePath, 'utf8');
    } catch (_) { /* Keep the existing backup when the primary is damaged. */ }
    if (previous) atomicWrite(`${filePath}.bak`, previous);
  }
  verifiedCheckpoints.delete(filePath);
  atomicWrite(filePath, text);
  rememberCheckpoint(filePath);
  return filePath;
}

// Recover a damaged checkpoint from its verified previous generation, with explicit notice.
function loadGame(filePath, settings) {
  const resolved = path.resolve(filePath);
  try {
    const loaded = { ...readSave(resolved, settings), filePath: resolved, recovered: false };
    if (!resolved.endsWith('.bak')) rememberCheckpoint(resolved);
    return loaded;
  } catch (primaryError) {
    if (!resolved.endsWith('.bak')) {
      try {
        return { ...readSave(`${resolved}.bak`, settings), filePath: resolved, recovered: true };
      } catch (_) { /* Report the primary failure, keeping both files untouched. */ }
    }
    throw new Error(`Cannot load ${path.basename(resolved)}: ${primaryError.message}`);
  }
}

// Delete one colony at the player's request: its checkpoint and backup, and nothing else. Only save
// files named like a colony id inside the save directory are touched; returns the number of files removed.
function deleteSavedGame(filePath, settings) {
  const directory = path.resolve(settings.directory);
  const resolved = path.resolve(String(filePath || '')).replace(/\.bak$/, '');
  if (path.dirname(resolved) !== directory || !/^[a-f0-9]{24}\.json$/.test(path.basename(resolved))) {
    throw new Error('Only saved colonies in the save folder can be deleted.');
  }
  let removed = 0;
  for (const target of [resolved, `${resolved}.bak`]) {
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      removed += 1;
    }
  }
  return removed;
}

// Include damaged and backup-only slots so the menu explains failures and offers recovery.
function listSavedGames(settings) {
  if (!fs.existsSync(settings.directory)) return [];
  const files = new Set(fs.readdirSync(settings.directory)
    .filter((name) => /^[a-f0-9]{24}\.json(?:\.bak)?$/.test(name))
    .map((name) => name.replace(/\.bak$/, '')));
  const slots = [];
  for (const name of files) {
    const filePath = path.join(settings.directory, name);
    try {
      let result;
      let recovered = false;
      try { result = readSave(filePath, settings, { summaryOnly: true }); }
      catch (primaryError) {
        // Report why the primary failed; a missing backup is not the interesting part.
        try { result = readSave(`${filePath}.bak`, settings, { summaryOnly: true }); }
        catch (_) { throw primaryError; }
        recovered = true;
      }
      slots.push({ ...result.summary, savedAt: result.savedAt, gameVersion: result.gameVersion, filePath, recovered });
    } catch (error) {
      slots.push({ id: name.slice(0, 24), scenario: 'Unavailable save', filePath, error: error.message, savedAt: '' });
    }
  }
  return slots.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.id.localeCompare(b.id));
}

module.exports = {
  getSaveSettings, getEngineFingerprint, encodeSave, decodeSave, atomicWrite,
  saveGame, loadGame, listSavedGames, deleteSavedGame, PREVIEW_CODES, buildPreviewMap, getPreviewSize,
};
