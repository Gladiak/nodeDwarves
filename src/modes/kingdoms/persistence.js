'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateGameSession } = require('../../session/game_session');
const { getSaveSettings, getEngineFingerprint } = require('../../session/persistence');
const { loadConfig } = require('../../config');
const { serializeSave, deserializeSave } = require('../../session/save_bytes');
const { GAME_VERSION, getSaveVersion, assertLoadable, upgradeSession } = require('../../session/game_version');
const { atlasDigest } = require('./atlas');
const { buildWorldPlan, colonyConfig, realmColonyConfig } = require('./world');
const { captureColonies } = require('./executor');
const { blockHash, decodeColony } = require('./colony_block');
const { holdPopulation } = require('./hold');

const FORMAT = 'nodedwarves-kingdoms';
const SCHEMA_VERSION = 2;
const WORLD_FILE = /^[a-f0-9]{24}\.json$/;

// World save settings: a folder of their own inside the Classic save folder, so neither archive lists or
// deletes the other's files. Only World map worlds are saved.
function getWorldSaveSettings(config, classic = getSaveSettings(config)) {
  const raw = config.kingdoms?.save || {};
  const positive = (value, fallback) => (Number.isSafeInteger(value) && value > 0 ? value : fallback);
  const folder = typeof raw.directory === 'string' && /^[A-Za-z0-9_-]+$/.test(raw.directory) ? raw.directory : 'kingdoms';
  return {
    enabled: classic.enabled && raw.enabled !== false,
    directory: path.join(classic.directory, folder),
    autosaveTicks: positive(raw.autosaveTicks, 600),
    minAutosaveMs: positive(raw.minAutosaveMs, 30000),
    saveOnExit: raw.saveOnExit !== false,
    keepBackup: raw.keepBackup !== false,
    maxBytes: positive(raw.maxBytes, 134217728),
  };
}

function isSavableWorld(world) {
  return world?.plan?.preset === 'atlas' && /^[a-f0-9]{24}$/.test(world.id || '');
}

// Archive card facts, readable without deserializing the colonies.
function summarizeWorld(world, reason) {
  const holds = world.kingdoms.map((kingdom) => ({ name: kingdom.name, population: holdPopulation(kingdom) }));
  return {
    id: world.id, preset: world.plan.preset, scenario: world.plan.scenario || null, seed: world.plan.seed,
    controller: world.plan.controller, tick: world.tick, holds, ...(world.realm ? { kind: 'realm' } : {}),
    population: holds.reduce((sum, { population }) => sum + population, 0),
    active: holds.filter(({ population }) => population > 0).length,
    trades: world.market?.totals.trades || 0, reason,
  };
}

// World saves, schema 2: JSON lines. The first line is the envelope (format, versions, archive summary, the
// world's choice and atlas, the clock and holds, and every block's kind, length and SHA-256), checksummed;
// each next line is one block as a base64 JSON string: the regional books, the shared domestic policy (once)
// and one block per colony. A pooled world's workers serialize and hash their colonies in parallel and this
// thread only writes the bytes, so the game pauses just for that capture; the file is written afterwards,
// in the background in the terminal loop. Schema 1 (one envelope with the whole world in one v8 payload)
// still loads.
const READABLE_SCHEMAS = [1, 2];
const HEADER_PROBE_BYTES = 1048576;
const policyBlocks = new WeakMap();

function base64Length(bytes) {
  return 4 * Math.ceil(bytes / 3);
}

// The shared policy's block, serialized and hashed once per policy object.
function policyBlock(policy) {
  let block = policyBlocks.get(policy);
  if (!block) {
    const bytes = serializeSave(policy);
    block = { kind: 'policy', bytes, sha256: blockHash(bytes) };
    policyBlocks.set(policy, block);
  }
  return block;
}

// Capture one boundary: the colonies' blocks (from the workers when pooled), the regional books and the
// envelope facts of this tick. Nothing here touches the disk; the capture never changes once taken.
function captureWorld(world, reason = 'manual') {
  if (!isSavableWorld(world)) throw new Error('Only World map worlds can be saved.');
  const { blocks: colonies, policy } = captureColonies(world);
  const blocks = [
    { kind: 'market', bytes: serializeSave(world.market || null), sha256: null },
    ...(policy ? [policyBlock(policy)] : []),
    ...colonies.map(({ id, bytes, sha256 }) => ({ kind: 'colony', id, bytes, sha256 })),
    // A realm world's neighbours, their settings and the player's state of play, in one block.
    ...(world.realm ? [{ kind: 'realm', bytes: serializeSave(realmPayload(world)), sha256: null }] : []),
  ];
  const { atlas } = world.plan;
  const body = {
    format: FORMAT,
    schemaVersion: SCHEMA_VERSION,
    gameVersion: GAME_VERSION,
    engine: getEngineFingerprint(),
    nodeMajor: Number(process.versions.node.split('.')[0]),
    savedAt: new Date().toISOString(),
    summary: summarizeWorld(world, reason),
    spec: world.spec,
    atlas: { width: atlas.width, height: atlas.height, gridWidth: atlas.gridWidth, gridHeight: atlas.gridHeight,
      digest: atlasDigest(atlas) },
    world: { id: world.id, tick: world.tick, kingdoms: world.kingdoms.map(({ id, name, seed }) => ({ id, name, seed })) },
  };
  return { id: world.id, tick: world.tick, body, blocks };
}

// A realm world's own state: its settings and the player's (world.realm) and every neighbour's books.
function realmPayload(world) {
  return { realm: world.realm, neighbours: world.kingdoms.filter((kingdom) => kingdom.neighbour)
    .map(({ id, neighbour, summary, outbox }) => ({ id, neighbour, summary, outbox: outbox || [] })) };
}

// Hash the blocks the capture left unhashed, one block per step (the background writer yields between steps).
function* hashSteps(capture) {
  for (const block of capture.blocks) {
    if (!block.sha256) {
      block.sha256 = blockHash(block.bytes);
      yield;
    }
  }
}

// The envelope line of a hashed capture and the file's exact length.
function envelopeOf(capture) {
  const body = { ...capture.body, blocks: capture.blocks.map(({ kind, id, bytes, sha256 }) => ({
    kind, ...(id ? { id } : {}), bytes: bytes.length, sha256 })) };
  const checksum = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const header = JSON.stringify({ ...body, checksum });
  const size = Buffer.byteLength(header) + 1 + capture.blocks.reduce((sum, { bytes }) => sum + base64Length(bytes.length) + 3, 0);
  return { header, size };
}

function blockLine(block) {
  return `"${block.bytes.toString('base64')}"\n`;
}

function encodeCapture(capture) {
  for (const _ of hashSteps(capture)) { /* hash every block */ }
  const { header } = envelopeOf(capture);
  return `${header}\n${capture.blocks.map(blockLine).join('')}`;
}

// The whole save text of the current boundary (tools and contracts; the game writes through saveWorld).
function encodeWorld(world, reason = 'manual') {
  return encodeCapture(captureWorld(world, reason));
}

// Parse and check an envelope: format, a readable schema, its checksum and its fields.
function verifyEnvelope(envelope) {
  if (!envelope || envelope.format !== FORMAT || !READABLE_SCHEMAS.includes(envelope.schemaVersion)) {
    throw new Error('Unsupported world save format or version.');
  }
  const { checksum, ...body } = envelope;
  const expected = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  if (typeof checksum !== 'string' || checksum !== expected) throw new Error('World save checksum mismatch.');
  const blocksValid = body.schemaVersion === 1 ? typeof body.data === 'string'
    : Array.isArray(body.blocks) && body.blocks.every(({ kind, bytes, sha256 }) => ['market', 'policy', 'colony', 'realm'].includes(kind)
      && Number.isSafeInteger(bytes) && bytes >= 0 && /^[a-f0-9]{64}$/.test(sha256 || ''))
      && body.world && Array.isArray(body.world.kingdoms);
  if (!blocksValid || !body.summary || !body.spec || !body.atlas
      || !Number.isFinite(Date.parse(body.savedAt))) throw new Error('Invalid world save envelope.');
  const gameVersion = getSaveVersion(body);
  assertLoadable(gameVersion);
  return { body, gameVersion };
}

// The exact length of a schema 2 file from its envelope line.
function expectedSize(header, body) {
  return Buffer.byteLength(header) + 1 + body.blocks.reduce((sum, { bytes }) => sum + base64Length(bytes) + 3, 0);
}

// Decode one block line, checking its length and hash against the envelope.
function decodeBlock(line, entry) {
  if (line.length < 2 || line[0] !== '"' || line[line.length - 1] !== '"') throw new Error('Damaged world save block.');
  const bytes = Buffer.from(line.slice(1, -1), 'base64');
  if (bytes.length !== entry.bytes || blockHash(bytes) !== entry.sha256) throw new Error('World save block checksum mismatch.');
  return bytes;
}

// Integrity of a whole save file (envelope checksum and, for schema 2, every block's length and hash), one
// block per step. Used before a primary is kept as the backup.
function* integritySteps(buffer) {
  const newline = buffer.indexOf(10);
  const header = buffer.toString('utf8', 0, newline < 0 ? buffer.length : newline);
  const { body } = verifyEnvelope(JSON.parse(header));
  if (body.schemaVersion === 1) return;
  if (buffer.length !== expectedSize(header, body)) throw new Error('World save length mismatch.');
  let at = newline + 1;
  for (const entry of body.blocks) {
    const end = buffer.indexOf(10, at);
    if (end < 0) throw new Error('Damaged world save block.');
    decodeBlock(buffer.toString('latin1', at, end), entry);
    at = end + 1;
    yield;
  }
}

function payloadOf(text, body) {
  if (body.schemaVersion === 1) return deserializeSave(Buffer.from(body.data, 'base64'));
  const lines = text.slice(text.indexOf('\n') + 1).split('\n');
  if (lines.length !== body.blocks.length + 1 || lines.at(-1) !== '') throw new Error('Incomplete world save.');
  const decoded = body.blocks.map((entry, index) => ({ entry, bytes: decodeBlock(lines[index], entry) }));
  const market = decoded.find(({ entry }) => entry.kind === 'market');
  const policy = decoded.find(({ entry }) => entry.kind === 'policy');
  const shared = policy ? deserializeSave(policy.bytes) : null;
  const colonies = new Map(decoded.filter(({ entry }) => entry.kind === 'colony')
    .map(({ entry, bytes }) => [entry.id, decodeColony(bytes, shared)]));
  const realmBlock = decoded.find(({ entry }) => entry.kind === 'realm');
  const realm = realmBlock ? deserializeSave(realmBlock.bytes) : null;
  const neighbours = new Map((realm?.neighbours || []).map((entry) => [entry.id, entry]));
  return { id: body.world.id, tick: body.world.tick, market: market ? deserializeSave(market.bytes) : null,
    realm: realm ? realm.realm : null,
    kingdoms: body.world.kingdoms.map(({ id, name, seed }) => {
      const neighbour = neighbours.get(id);
      return neighbour ? { id, name, seed, neighbour: neighbour.neighbour, summary: neighbour.summary, outbox: neighbour.outbox }
        : { id, name, seed, session: colonies.get(id) };
    }) };
}

// Rebuild the plan from the saved choice on the saved atlas size, check that the geography is the one the
// world was founded on, then upgrade and validate every colony before exposing the world.
// The archive card of a save: its summary plus where its holds stand on the atlas (from the stored choice), so
// the menu can draw the world without decoding it. Read-only; older saves without sites give an empty list.
function archiveCard(body) {
  const locations = Array.isArray(body.spec?.locations) ? body.spec.locations : [];
  const atlas = body.atlas ? { width: body.atlas.width, height: body.atlas.height,
    gridWidth: body.atlas.gridWidth, gridHeight: body.atlas.gridHeight } : null;
  return { ...body.summary, locations: locations.map(({ x, y }) => ({ x, y })), atlas };
}

function decodeWorld(text, config, options = {}) {
  const newline = text.indexOf('\n');
  const { body, gameVersion } = verifyEnvelope(JSON.parse(newline < 0 ? text : text.slice(0, newline)));
  if (options.summaryOnly) return { summary: archiveCard(body), savedAt: body.savedAt, gameVersion };
  const { width, height, gridWidth, gridHeight, digest } = body.atlas;
  const planConfig = { ...config, kingdoms: { ...config.kingdoms, enabled: true,
    atlas: { ...config.kingdoms?.atlas, width, height, gridWidth, gridHeight } } };
  const plan = buildWorldPlan(planConfig, body.spec);
  if (atlasDigest(plan.atlas) !== digest) throw new Error('The world map generator changed since this world was saved.');
  const payload = payloadOf(text, body);
  if (!payload || !Array.isArray(payload.kingdoms) || payload.kingdoms.length !== plan.sites.length
      || payload.id !== body.summary.id || !Number.isSafeInteger(payload.tick) || payload.tick < 0) {
    throw new Error('Incomplete world save.');
  }
  // The keys a saved hold lacks come from its own rules: a hold's colonyOverrides (so a switch the Classic game turns on
  // and the holds keep off, the Merchants' of 4.1.0, stays off in a hold saved before it), a realm colony's Classic rules.
  const base = options.defaults || loadConfig();
  const defaults = { ...(payload.realm ? realmColonyConfig(base) : colonyConfig(base)) };
  delete defaults.kingdoms;
  const kingdoms = plan.sites.map((site, index) => {
    const saved = payload.kingdoms[index];
    if (!saved || saved.id !== site.id || saved.seed !== site.seed || saved.name !== site.name
        || !(saved.session || (payload.realm && saved.neighbour && saved.summary))) {
      throw new Error('World save holds do not match the world plan.');
    }
    // A realm world's neighbour: its books as saved, at the world's tick.
    if (saved.neighbour) {
      if (!Number.isSafeInteger(saved.summary.tick) || saved.summary.tick > payload.tick) {
        throw new Error('World save neighbours are not at the world tick.');
      }
      return { ...site, neighbour: saved.neighbour, summary: saved.summary, outbox: Array.isArray(saved.outbox) ? saved.outbox : [] };
    }
    const { session } = upgradeSession(saved.session, gameVersion, { defaults });
    validateGameSession(session);
    if (session.state.tick !== payload.tick && session.state.dwarves.length > 0) {
      throw new Error('World save colonies are not at the same tick.');
    }
    return { ...site, session };
  });
  if (payload.market) {
    const routeIds = new Set(payload.market.routes.map(({ id }) => id));
    const sites = new Set(plan.sites.map(({ id }) => id));
    if (!payload.market.routes.every((route) => route.endpoints.every((id) => sites.has(id)))
        || !payload.market.transit.every((shipment) => shipment.path.every((id) => routeIds.has(id)))) {
      throw new Error('World save market does not match the world plan.');
    }
  }
  const world = { id: payload.id, spec: body.spec, plan, kingdoms, tick: payload.tick };
  if (payload.market) world.market = upgradeMarket(payload.market);
  if (payload.realm) world.realm = payload.realm;
  // Learned foreign councils were removed (E180) before any was promoted; a world founded with one cannot be
  // played as it was, so it is refused rather than silently given the rules.
  if (body.spec.foreign) throw new Error('This world was founded with a learned foreign council, which this version no longer plays.');
  return { world, summary: body.summary, savedAt: body.savedAt, gameVersion: GAME_VERSION,
    upgradedFrom: gameVersion === GAME_VERSION ? null : gameVersion };
}

// A market saved before diplomacy (M3, M4) keeps the M3 rules: no diplomatic state.
function upgradeMarket(market) {
  if (!Object.hasOwn(market, 'diplomacy')) market.diplomacy = null;
  return market;
}

// Check the length before allocating or parsing a file from disk. An archive card reads only a schema 2
// envelope line and checks the file's length against it; opening a world checks every block.
function readWorld(filePath, settings, config, options = {}) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > settings.maxBytes) {
      throw new Error('World save is empty, too large or not a regular file.');
    }
    if (options.summaryOnly) {
      const probe = Buffer.alloc(Math.min(stat.size, HEADER_PROBE_BYTES));
      const read = fs.readSync(fd, probe, 0, probe.length, 0);
      const newline = probe.subarray(0, read).indexOf(10);
      if (newline >= 0 && newline < stat.size - 1) {
        const header = probe.toString('utf8', 0, newline);
        const { body, gameVersion } = verifyEnvelope(JSON.parse(header));
        if (body.schemaVersion !== 1 && stat.size !== expectedSize(header, body)) throw new Error('World save length mismatch.');
        return { summary: archiveCard(body), savedAt: body.savedAt, gameVersion };
      }
    }
    return decodeWorld(fs.readFileSync(fd, 'utf8'), config, options);
  } finally {
    fs.closeSync(fd);
  }
}

function temporaryPath(filePath) {
  return `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
}

function worldFilePath(capture, settings) {
  return path.join(settings.directory, `${capture.id}.json`);
}

function checkSize(size, settings) {
  if (size > settings.maxBytes) throw new Error('World save exceeds kingdoms.save.maxBytes.');
}

// Write a capture: the new generation goes to a temporary file first (synced), then a primary whose every
// block checks out becomes the backup by rename and the new file takes its place; a damaged primary never
// becomes the backup.
function writeCapture(capture, settings) {
  for (const _ of hashSteps(capture)) { /* hash every block */ }
  const { header, size } = envelopeOf(capture);
  checkSize(size, settings);
  fs.mkdirSync(settings.directory, { recursive: true });
  const filePath = worldFilePath(capture, settings);
  const temporary = temporaryPath(filePath);
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeSync(fd, `${header}\n`);
    for (const block of capture.blocks) fs.writeSync(fd, blockLine(block));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (settings.keepBackup && fs.existsSync(filePath)) {
      try {
        for (const _ of integritySteps(fs.readFileSync(filePath))) { /* check every block */ }
        fs.renameSync(filePath, `${filePath}.bak`);
      } catch (_) { /* Keep the existing backup when the primary is damaged. */ }
    }
    fs.renameSync(temporary, filePath);
    return filePath;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

// The same write in the background: file work on the I/O threads, hashing and base64 one block per turn of
// the event loop, so the game keeps running while the file is written.
async function writeCaptureAsync(capture, settings) {
  for (const _ of hashSteps(capture)) await nextTurn();
  const { header, size } = envelopeOf(capture);
  checkSize(size, settings);
  await fs.promises.mkdir(settings.directory, { recursive: true });
  const filePath = worldFilePath(capture, settings);
  const temporary = temporaryPath(filePath);
  let handle;
  try {
    handle = await fs.promises.open(temporary, 'wx', 0o600);
    await handle.write(`${header}\n`);
    for (const block of capture.blocks) {
      await handle.write(blockLine(block));
      await nextTurn();
    }
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (settings.keepBackup && fs.existsSync(filePath)) {
      try {
        for (const _ of integritySteps(await fs.promises.readFile(filePath))) await nextTurn();
        await fs.promises.rename(filePath, `${filePath}.bak`);
      } catch (_) { /* Keep the existing backup when the primary is damaged. */ }
    }
    await fs.promises.rename(temporary, filePath);
    return filePath;
  } finally {
    if (handle !== undefined) await handle.close().catch(() => {});
    await fs.promises.unlink(temporary).catch(() => {});
  }
}

// Save one generation now (the menu's first save, tools and contracts).
function saveWorld(world, settings, config, reason = 'manual') {
  if (!settings.enabled) throw new Error('World saving is disabled in config.json.');
  return writeCapture(captureWorld(world, reason), settings);
}

// Capture now and write in the background once the write `after` has settled, so writes of one world never
// overlap: returns the captured tick and the write's promise (the file's path). A capture error throws at
// once; a write error rejects the promise.
function startWorldSave(world, settings, config, reason = 'manual', after = Promise.resolve()) {
  if (!settings.enabled) throw new Error('World saving is disabled in config.json.');
  const capture = captureWorld(world, reason);
  return { tick: capture.tick, written: after.catch(() => {}).then(() => writeCaptureAsync(capture, settings)) };
}

// A damaged primary opens the whole backup generation, with notice; both damaged is an error.
function loadWorld(filePath, settings, config) {
  const resolved = path.resolve(filePath);
  try {
    return { ...readWorld(resolved, settings, config), filePath: resolved, recovered: false };
  } catch (primaryError) {
    if (!resolved.endsWith('.bak')) {
      try {
        return { ...readWorld(`${resolved}.bak`, settings, config), filePath: resolved, recovered: true };
      } catch (_) { /* Report the primary failure, keeping both files untouched. */ }
    }
    throw new Error(`Cannot load ${path.basename(resolved)}: ${primaryError.message}`);
  }
}

// Archive entries, damaged and backup-only worlds included so the menu can explain or recover them.
function listSavedWorlds(settings, config) {
  if (!fs.existsSync(settings.directory)) return [];
  const files = new Set(fs.readdirSync(settings.directory)
    .filter((name) => /^[a-f0-9]{24}\.json(?:\.bak)?$/.test(name))
    .map((name) => name.replace(/\.bak$/, '')));
  const worlds = [];
  for (const name of files) {
    const filePath = path.join(settings.directory, name);
    try {
      let result;
      let recovered = false;
      try { result = readWorld(filePath, settings, config, { summaryOnly: true }); }
      catch (primaryError) {
        try { result = readWorld(`${filePath}.bak`, settings, config, { summaryOnly: true }); }
        catch (_) { throw primaryError; }
        recovered = true;
      }
      worlds.push({ ...result.summary, savedAt: result.savedAt, gameVersion: result.gameVersion, filePath, recovered });
    } catch (error) {
      worlds.push({ id: name.slice(0, 24), filePath, error: error.message, savedAt: '' });
    }
  }
  return worlds.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.id.localeCompare(b.id));
}

// Delete one world at the player's request: its save and backup inside the world folder, nothing else.
function deleteSavedWorld(filePath, settings) {
  const directory = path.resolve(settings.directory);
  const resolved = path.resolve(String(filePath || '')).replace(/\.bak$/, '');
  if (path.dirname(resolved) !== directory || !WORLD_FILE.test(path.basename(resolved))) {
    throw new Error('Only saved worlds in the world save folder can be deleted.');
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

module.exports = {
  captureWorld, decodeWorld, deleteSavedWorld, encodeWorld, getWorldSaveSettings, isSavableWorld, listSavedWorlds,
  loadWorld, saveWorld, startWorldSave, summarizeWorld,
};
