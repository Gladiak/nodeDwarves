'use strict';

// The Annals' tracker (`LIFE_SIM.md` 5.2): the game app's companion that writes a colony's record in the Annals
// (`src/session/annals.js`) from what the session already holds. It samples the population as the colony plays,
// writes the current Age at each save and freezes it at the Age's end, before the new Age resets the colony: its
// numbers, its population curve, its Chronicle chapters, its champions, its notable dwarves, a picture of its map
// and the snapshot the map export redraws it from. Read-only on the game: it never changes the state or a save and
// never draws a random number, so the simulation and its fingerprint are the same with or without it.

const { createAnnalsRecord, readAnnals, writeAnnals, encodeStyle, CHAPTER_IDS, IMPORTANCE } = require('../session/annals');
const { GAME_VERSION } = require('../session/game_version');
const { colonyName } = require('../identity/place_identity');
const { resolveDwarfIdentity } = require('../identity/dwarf_identity');
const { buildAgeSummary } = require('../render/map/transition');
const { renderMapLayer } = require('../render/index');

const SGR_CELL = /^((?:\x1b\[[0-9;]*m)*)([\s\S]*?)((?:\x1b\[[0-9;]*m)*)$/;
const PLAIN = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
const WATER_GLYPHS = /[≈~]/;
const DEED_WEIGHT = { ambient: 1, notable: 2, major: 4, critical: 8, legendary: 16 };
const DWARF_ID = /\bdwarf_\d+\b/g;
const MAX_NAMES = 512;

// A tracker for one session: `sample` on every frame the colony advances, `checkpoint` at each save, `endAge` when
// the Age ends (before the reset). Each write replaces the colony's file whole; a failed write is reported, never
// thrown into the game.
function createAnnalsTracker(session, settings, { now = () => new Date().toISOString(), onError = () => {} } = {}) {
  if (!settings || !session || !session.state) return null;
  const state = () => session.state;
  let record = readAnnals(settings, session.id) || createAnnalsRecord(colonyFields(session), now());
  backfillAges(record, state());
  let cycle = cycleOf(state());
  const current = record.ages.find((age) => age.cycle === cycle);
  const loadedTick = Number(state().tick || 0);
  // A colony loaded from a save made before its Age ended (the game closed without saving after the end) plays that
  // Age again: its page is open once more.
  if (current && current.ended && loadedTick < current.ticks) Object.assign(current, { ended: false, endedAt: null, endReason: null });
  // The curve goes on from the save the colony was loaded from: samples after its tick belong to a later save.
  let curve = current && !current.ended ? current.curve.filter(([tick]) => tick <= loadedTick) : [];
  let lastSample = curve.length ? curve[curve.length - 1][0] : -Infinity;

  const write = () => {
    try { record = writeAnnals(settings, { ...record, updatedAt: now() }); return true; }
    catch (error) { onError(error); return false; }
  };

  return {
    get record() { return record; },
    // One population sample every `sampleEveryTicks`; a new Age starts a new curve.
    sample() {
      const live = state();
      const tick = Math.max(0, Math.floor(Number(live.tick || 0)));
      if (cycleOf(live) !== cycle) { cycle = cycleOf(live); curve = []; lastSample = -Infinity; }
      if (tick < lastSample) { curve = curve.filter(([at]) => at <= tick); lastSample = curve.length ? curve[curve.length - 1][0] : -Infinity; }
      if (tick - lastSample < settings.sampleEveryTicks) return;
      curve.push([tick, Array.isArray(live.dwarves) ? live.dwarves.length : 0]);
      lastSample = tick;
    },
    // The current Age as it stands, written with the colony's save; an Age already ended stays as it ended.
    checkpoint() {
      const live = state();
      this.sample();
      const existing = record.ages.find((age) => age.cycle === cycleOf(live));
      if (existing && existing.ended) return write();
      putAge(record, buildAgeEntry(session, settings, record, curve, { ended: false }));
      Object.assign(record, refreshFields(record, session));
      return write();
    },
    // The Age that ends, frozen with its end's numbers and the date.
    endAge() {
      const live = state();
      this.sample();
      putAge(record, buildAgeEntry(session, settings, record, curve, { ended: true, endedAt: now() }));
      Object.assign(record, refreshFields(record, session));
      return write();
    },
  };
}

// The colony's own facts for a new record.
function colonyFields(session) {
  const state = session.state;
  return {
    id: String(session.id),
    name: colonyName(state),
    scenario: session.scenario && session.scenario.name ? String(session.scenario.name) : null,
    scenarioId: session.scenario && session.scenario.id ? String(session.scenario.id) : null,
    seed: session.scenario && Number.isFinite(Number(session.scenario.seed)) ? Number(session.scenario.seed) : 0,
    archetype: state.terrain && state.terrain.relief && state.terrain.relief.archetype ? String(state.terrain.relief.archetype) : null,
    width: Number(session.runtime && session.runtime.gridWidth) || 0,
    height: Number(session.runtime && session.runtime.gridHeight) || 0,
    gameVersion: GAME_VERSION,
  };
}

// Facts that may change while the colony plays (its name appears with its first village, the game's version).
function refreshFields(record, session) {
  const fields = colonyFields(session);
  return { name: fields.name || record.name, gameVersion: fields.gameVersion, archetype: record.archetype || fields.archetype,
    width: fields.width || record.width, height: fields.height || record.height };
}

// A colony first seen after some Ages ended (played before the Annals, or a record lost) gets those Ages from the
// Chronicle's archive: their chapters and length, without a curve or a map.
function backfillAges(record, state) {
  const archive = state && state.chronicle && Array.isArray(state.chronicle.archive) ? state.chronicle.archive : [];
  for (const chronicle of archive) {
    const cycle = Math.max(0, Math.floor(Number(chronicle && chronicle.cycle) || 0));
    if (!chronicle || cycle >= cycleOf(state) || record.ages.some((age) => age.cycle === cycle)) continue;
    record.ages.push({ cycle, ended: true, endedAt: null, ticks: Math.max(0, Number(chronicle.completedTick || 0) - Number(chronicle.startedTick || 0)),
      endReason: null, numbers: {}, curve: [], chapters: chaptersOf(chronicle), champions: [], notables: [], map: null, snapshot: null });
  }
  record.ages.sort((a, b) => a.cycle - b.cycle);
}

// Replace the Age of the same cycle, or add it in order.
function putAge(record, entry) {
  const index = record.ages.findIndex((age) => age.cycle === entry.cycle);
  if (index >= 0) record.ages[index] = entry;
  else record.ages.push(entry);
  record.ages.sort((a, b) => a.cycle - b.cycle);
}

function cycleOf(state) {
  return Math.max(0, Math.floor(Number(state && state.cycleStats && state.cycleStats.count) || 0));
}

// The current Age's entry from the live session.
function buildAgeEntry(session, settings, record, curve, { ended, endedAt = null }) {
  const { state, config, runtime } = session;
  const summary = buildAgeSummary(state, config);
  const trigger = config && config.endgame && config.endgame.trigger;
  const chronicle = state.chronicle && state.chronicle.current && Number(state.chronicle.current.cycle) === cycleOf(state)
    ? state.chronicle.current : null;
  return {
    cycle: cycleOf(state),
    // Each Age founds a hold of its own, with its own name.
    hold: colonyName(state) || null,
    ended,
    endedAt,
    ticks: summary.ticks,
    endReason: ended ? (trigger === 'lode' ? 'lode' : 'artifacts') : null,
    numbers: { population: summary.population, peak: summary.peak, births: summary.births, deaths: summary.deaths,
      avoidable: summary.avoidable, depth: summary.depth, maxDepth: summary.maxDepth, lodePct: summary.lodePct },
    curve: curve.slice(),
    ...namedFacts(state, config, chronicle ? chaptersOf(chronicle) : [], notablesOf(state, config, settings)),
    champions: championsOf(state, record),
    map: mapPicture(state, config, runtime, settings),
    snapshot: exportSnapshot(state, runtime),
  };
}

// The chapters and notable dwarves with the names of the dwarves their texts cite by id ("Patrol: dwarf_916 slays a
// beast"), so the Annals can name them once the colony is gone: the texts stay as the Chronicle wrote them.
function namedFacts(state, config, chapters, notables) {
  const ids = new Set();
  const collect = (text) => { for (const id of String(text || '').match(DWARF_ID) || []) ids.add(id); };
  chapters.forEach((chapter) => chapter.claims.forEach((claim) => collect(claim.text)));
  notables.forEach((entry) => { collect(entry.defining); entry.deeds.forEach((deed) => collect(deed.text)); });
  const names = {};
  for (const id of [...ids].sort().slice(0, MAX_NAMES)) {
    const name = dwarfName(state, config, id);
    if (name) names[id] = name;
  }
  return { chapters, notables, names };
}

// A dwarf's name, living or remembered; null when the colony no longer knows it.
function dwarfName(state, config, id) {
  try {
    const name = resolveDwarfIdentity(id, state, config).name;
    return name && name !== 'Unknown' ? String(name) : null;
  } catch (_) { return null; }
}

// The Chronicle's chapters as the Annals keep them: each claim's tick, importance and text, in time order.
function chaptersOf(chronicle) {
  return (Array.isArray(chronicle.chapters) ? chronicle.chapters : [])
    .filter((chapter) => chapter && CHAPTER_IDS.includes(chapter.id))
    .map((chapter) => ({ id: chapter.id, claims: (Array.isArray(chapter.claims) ? chapter.claims : [])
      .map((claim) => ({ tick: Number(claim.tick) || 0, importance: claim.importance, text: String(claim.text || '') }))
      .sort((a, b) => a.tick - b.tick) }));
}

// The Warrior League's champions crowned in this Age: hall of fame entries no earlier Age of the record holds.
function championsOf(state, record) {
  const hall = state.warriors && state.warriors.company && Array.isArray(state.warriors.company.hallOfFame)
    ? state.warriors.company.hallOfFame : [];
  const cycle = cycleOf(state);
  const earlier = new Set(record.ages.filter((age) => age.cycle < cycle).flatMap((age) => age.champions.map((entry) => entry.seasonId)));
  return hall.filter((entry) => entry && Number.isFinite(Number(entry.seasonId)) && !earlier.has(Number(entry.seasonId)))
    .map((entry) => ({ seasonId: Number(entry.seasonId), tick: Number(entry.tick) || 0,
      name: String(entry.identity && entry.identity.name || entry.dwarfId || '') }))
    .sort((a, b) => a.seasonId - b.seasonId);
}

// The Age's notable dwarves from the experience ledger: those whose deeds of this Age weigh most (a legendary deed
// counts sixteen times an ambient one), each with the defining deed and the Age's most important deeds in time order.
function notablesOf(state, config, settings) {
  const byId = state.experience && state.experience.byDwarfId ? state.experience.byDwarfId : {};
  const cycle = cycleOf(state);
  const living = new Set((state.dwarves || []).map((dwarf) => String(dwarf.id)));
  const rank = (deed) => IMPORTANCE.indexOf(deed.importance);
  const entries = [];
  for (const id of Object.keys(byId).sort()) {
    const ledger = byId[id];
    const deeds = (ledger && Array.isArray(ledger.deeds) ? ledger.deeds : []).filter((deed) => Number(deed.cycle) === cycle);
    if (!deeds.length) continue;
    const score = deeds.reduce((sum, deed) => sum + (DEED_WEIGHT[deed.importance] || 1) * Math.max(1, Number(deed.occurrences) || 1), 0);
    const chosen = deeds.slice().sort((a, b) => rank(b) - rank(a) || Number(a.firstTick) - Number(b.firstTick))
      .slice(0, settings.deedsPerNotable).sort((a, b) => Number(a.firstTick) - Number(b.firstTick));
    const defining = deeds.find((deed) => deed.id === ledger.definingDeedId)
      || deeds.slice().sort((a, b) => rank(b) - rank(a) || Number(b.lastTick) - Number(a.lastTick))[0];
    const label = String(ledger.identity && ledger.identity.label || '').replace(/\s*<[^>]*>$/, '').trim();
    const name = label && label !== id && label !== 'Unknown' ? label : dwarfName(state, config, id) || id;
    entries.push({ id, name, alive: living.has(id), score,
      defining: defining ? String(defining.summary || '') : null,
      deeds: chosen.map((deed) => ({ tick: Number(deed.firstTick) || 0, importance: deed.importance, text: String(deed.summary || '') })) });
  }
  return entries.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, settings.notables);
}

// The surface map as it stands, drawn by day without dwarves, the story focus, the lens or the Age's fade, shrunk
// to fit `mapColumns` x `mapRows` with its shape kept. Each picture cell shows one cell of its block of map cells, as
// the map studio's preview does: a house when the block has one (the villages read at any size), else water, else
// the block's most common glyph. Stored as rows of glyphs and of style indices with the palette of styles.
function mapPicture(state, config, runtime, settings) {
  if (!runtime || !runtime.gridWidth || !runtime.gridHeight) return null;
  const view = {
    ...state,
    dwarves: [],
    story: state.story ? { ...state.story, currentFocus: null } : state.story,
    ui: state.ui ? { ...state.ui, transition: null } : state.ui,
    underrealm: state.underrealm ? { ...state.underrealm, activeDepth: 0 } : state.underrealm,
    // The renderer notes which dwarves it drew here: a copy keeps the live frame's notes untouched.
    renderState: { ...(state.renderState || {}) },
  };
  let grid;
  try { grid = renderMapLayer(view, config, runtime, {}).grid; } catch (_) { return null; }
  const height = grid.length; const width = height ? grid[0].length : 0;
  if (!width || !height) return null;
  let columns = Math.min(settings.mapColumns, width);
  let rows = Math.max(1, Math.round(columns * height / width));
  if (rows > settings.mapRows) { rows = settings.mapRows; columns = Math.max(1, Math.round(rows * width / height)); }
  const palette = []; const styleIndex = new Map(); const glyphs = []; const styles = [];
  for (let row = 0; row < rows; row += 1) {
    let glyphRow = ''; let styleRow = '';
    const y0 = Math.floor(row * height / rows); const y1 = Math.max(y0 + 1, Math.floor((row + 1) * height / rows));
    for (let column = 0; column < columns; column += 1) {
      const x0 = Math.floor(column * width / columns); const x1 = Math.max(x0 + 1, Math.floor((column + 1) * width / columns));
      const cell = String(pickCell(grid, x0, x1, y0, y1, config));
      const parts = SGR_CELL.exec(cell) || ['', '', cell, ''];
      const glyph = Array.from(parts[2] || ' ')[0] || ' ';
      const style = parts[1] || '';
      if (!styleIndex.has(style)) { styleIndex.set(style, palette.length); palette.push(style); }
      glyphRow += glyph;
      styleRow += encodeStyle(styleIndex.get(style));
    }
    glyphs.push(glyphRow); styles.push(styleRow);
  }
  return { width: columns, height: rows, palette, glyphs, styles };
}

// The cell a block of the map shows in the picture.
function pickCell(grid, x0, x1, y0, y1, config) {
  const house = String((config.symbols && config.symbols.house) || '⌂');
  const counts = new Map(); let best = null; let bestCount = 0; let water = null;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const cell = grid[y][x];
      const glyph = PLAIN(cell);
      if (glyph === house) return cell;
      if (!water && WATER_GLYPHS.test(glyph)) water = cell;
      if (glyph === ' ' || glyph === '.' || glyph === '·') continue;
      const entry = counts.get(glyph) || { count: 0, cell };
      entry.count += 1;
      counts.set(glyph, entry);
      if (entry.count > bestCount) { bestCount = entry.count; best = entry.cell; }
    }
  }
  return water || best || grid[y0][x0];
}

// What the map export needs to redraw the colony (its world comes from the seed and size): the structures, the
// roads (each row a string: `.` none, else the road type's place in `legend` plus one), the temple, the Underrealm's
// depths, the frame's facts and the season.
function exportSnapshot(state, runtime) {
  const structures = (Array.isArray(state.structures) ? state.structures : [])
    .filter((structure) => structure && typeof structure === 'object')
    .map((structure) => ({ id: structure.id, type: structure.type, x: Number(structure.x || 0), y: Number(structure.y || 0),
      symbol: structure.symbol, level: structure.level, capacity: structure.capacity }));
  let roads = null;
  if (state.roads && Array.isArray(state.roads.types)) {
    const legend = [];
    const rows = state.roads.types.map((row) => (Array.isArray(row) ? row : []).map((type) => {
      if (!type) return '.';
      let index = legend.indexOf(type);
      if (index < 0) { index = legend.length; legend.push(String(type)); }
      return index < 9 ? String(index + 1) : '.';
    }).join(''));
    roads = { width: state.roads.width, height: state.roads.height, legend: legend.slice(0, 9), rows };
  }
  const temple = state.temple && typeof state.temple === 'object' ? {
    enabled: state.temple.enabled !== false,
    stage: Math.max(0, Math.floor(Number(state.temple.stage || 0))),
    maxStage: Math.max(0, Math.floor(Number(state.temple.maxStage || 0))),
    site: state.temple.site && Number.isFinite(Number(state.temple.site.x)) && Number.isFinite(Number(state.temple.site.y))
      ? { x: Math.floor(Number(state.temple.site.x)), y: Math.floor(Number(state.temple.site.y)), terrainType: state.temple.site.terrainType || null }
      : null,
    completedAtTick: state.temple.completedAtTick,
  } : null;
  const underrealm = state.underrealm && typeof state.underrealm === 'object' ? {
    maxDepth: Math.max(0, Math.floor(Number(state.underrealm.maxDepth || 0))),
    maxUnlockedDepth: Math.max(0, Math.floor(Number(state.underrealm.maxUnlockedDepth || 0))),
    activeDepth: 0,
  } : null;
  const season = state.season && state.season.name ? String(state.season.name) : null;
  const seasonProgress = state.season && Number.isFinite(state.season.tickInSeason) && Number.isFinite(state.season.duration)
    ? Math.min(1, Math.max(0, state.season.tickInSeason / Math.max(1, state.season.duration))) : null;
  return {
    seed: state.terrain && Number.isFinite(state.terrain.seed) ? Math.floor(state.terrain.seed) : null,
    width: Number(runtime && runtime.gridWidth) || 0,
    height: Number(runtime && runtime.gridHeight) || 0,
    season, seasonProgress, structures, roads, temple, underrealm,
    frame: { title: colonyName(state), tick: Math.max(0, Math.floor(Number(state.tick || 0))),
      dwarves: Array.isArray(state.dwarves) ? state.dwarves.length : 0 },
  };
}

// The map export's snapshot file from a stored one: the roads back to rows of types.
function exportSnapshotFile(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const roads = snapshot.roads && Array.isArray(snapshot.roads.rows) ? {
    width: snapshot.roads.width, height: snapshot.roads.height,
    types: snapshot.roads.rows.map((row) => Array.from(String(row)).map((code) => (code === '.' ? null
      : (snapshot.roads.legend || [])[Number(code) - 1] || null))),
  } : null;
  return { structures: snapshot.structures || [], roads, temple: snapshot.temple || null,
    underrealm: snapshot.underrealm || null, frame: snapshot.frame || null };
}

module.exports = { createAnnalsTracker, buildAgeEntry, mapPicture, exportSnapshot, exportSnapshotFile, chaptersOf, notablesOf, namedFacts };
