'use strict';

// A colony's book from the Annals (`LIFE_SIM.md` 5.2, the E key): a Markdown book in the player's language, every
// Age with its numbers, the narrator's opening, the Chronicle by chapter, its champions and its notable dwarves, and
// each Age's map as PNG and SVG pictures drawn by the map export (`scripts/tools/export_map.js`, in a child process
// one Age after another) from the snapshot the Annals kept at the Age's end or last save: its world from the seed and
// size, its buildings, roads and temple. The book is written at once and again with its maps once they are drawn.
// Writes only inside the data folder's `startup.annals.export_directory`; never touches a colony or a save.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { t, languageOf } = require('../i18n');
const { ageName } = require('../telemetry/calendar');
const { getDataRoot } = require('../session/data_root');
const { exportProcess } = require('./export_process');
const { exportSnapshotFile } = require('./annals_capture');
const { narratorOpening, ageMeta, factText, dwarfLabel, holdName, yearOf, championLine, formatNumber } = require('../render/annals');
const { CHAPTER_IDS } = require('../session/annals');

const ROOT = path.resolve(__dirname, '..', '..');
const EXPORT_SCRIPT = path.join(ROOT, 'scripts', 'tools', 'export_map.js');

// The folder of a colony's book: `<data root>/<export_directory>/<name>-<id>`, never outside the data root.
function bookDirectory(settings, record) {
  const root = getDataRoot(ROOT);
  let base = path.resolve(root, settings.exportDirectory || 'chronicles/books');
  const relative = path.relative(root, base);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) base = path.join(root, 'chronicles', 'books');
  return path.join(base, bookSlug(record));
}

// A file-safe name for a colony's book.
function bookSlug(record) {
  const name = String(record.name || 'colony').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'colony';
  return `${name}-${String(record.id).slice(0, 8)}`;
}

// The book as Markdown; `maps` gives each Age's picture (by cycle) relative to the book's folder.
function bookMarkdown(record, config, maps = {}) {
  const tr = (key, params) => t(config, `menu.annals.${key}`, params);
  const name = record.name || tr('unnamed');
  const kind = record.archetype ? t(config, `legend.export.archetypes.${record.archetype}`, null, record.archetype) : null;
  const lines = [`# ${name}`, '', `_${tr('book_title', { name })}_`, ''];
  lines.push(`- ${tr('book_world', { seed: record.seed, size: `${record.width}×${record.height}` })}${kind ? ` · ${kind}` : ''}`);
  if (record.scenario) {
    const scenario = record.scenarioId ? t(config, `content.scenarios.${record.scenarioId}.name`, null, record.scenario) : record.scenario;
    lines.push(`- ${tr('book_scenario', { scenario })}`);
  }
  lines.push(`- ${tr('book_ages', { count: record.ages.length })}`, '');
  for (const age of record.ages) {
    lines.push(`## ${ageName(age.cycle, config)} · ${escapeMarkdown(holdName(config, record, age))}`, '', `_${ageMeta(config, age)}_`, '');
    if (maps[age.cycle]) lines.push(`![${tr('map_alt', { age: ageName(age.cycle, config) })}](${maps[age.cycle]})`, '');
    lines.push(narratorOpening(config, record, age), '');
    const n = age.numbers;
    lines.push(`| ${tr('stats.population')} | ${tr('stats.births')} | ${tr('stats.deaths')} | ${tr('stats.depth')} | ${tr('stats.lode')} |`,
      '|---:|---:|---:|---:|---:|',
      `| ${formatNumber(config, n.population)} (${tr('peak', { peak: formatNumber(config, n.peak) })}) | ${formatNumber(config, n.births)} | `
        + `${n.deaths ? tr('deaths_value', { deaths: formatNumber(config, n.deaths), avoidable: formatNumber(config, n.avoidable) }) : '0'} | `
        + `${n.depth ? tr('floor', { depth: n.depth }) : '—'} | ${n.lodePct === null ? '—' : `${n.lodePct}%`} |`, '');
    for (const id of CHAPTER_IDS) {
      const chapter = age.chapters.find((entry) => entry.id === id);
      if (!chapter || !chapter.claims.length) continue;
      lines.push(`### ${tr(`chapters.${id}`)}`, '');
      for (const claim of chapter.claims.slice().sort((a, b) => a.tick - b.tick)) {
        lines.push(`- **${tr('year', { year: yearOf(config, claim.tick) })}** ${escapeMarkdown(factText(config, claim.text, age.names))}`);
      }
      lines.push('');
    }
    const champions = championLine(age);
    if (champions) lines.push(`### ${tr('champions')}`, '', escapeMarkdown(champions), '');
    if (age.notables.length) {
      lines.push(`### ${tr('notables_heading')}`, '');
      for (const entry of age.notables) {
        lines.push(`- **${escapeMarkdown(dwarfLabel(config, entry.name, age.names))}** (${tr(entry.alive ? 'alive' : 'fallen')})${entry.defining ? `: ${escapeMarkdown(factText(config, entry.defining, age.names))}` : ''}`);
        for (const deed of entry.deeds) lines.push(`  - ${tr('year', { year: yearOf(config, deed.tick) })}: ${escapeMarkdown(factText(config, deed.text, age.names))}`);
      }
      lines.push('');
    }
  }
  lines.push('---', '', `_${tr('book_footer', { version: record.gameVersion || '' })}_`, '');
  return lines.join('\n');
}

// Markdown's own characters in a fact, escaped so a name never turns into markup.
function escapeMarkdown(text) {
  return String(text || '').replace(/([\\`*_[\]<>|])/g, '\\$1');
}

// The map export's arguments for one Age's picture.
function mapArgs(record, age, config, snapshotPath, outDir) {
  const snapshot = age.snapshot || {};
  const args = [`--width=${snapshot.width || record.width}`, `--height=${snapshot.height || record.height}`, '--layers=surface',
    `--state=${snapshotPath}`, '--includeStructures', `--outDir=${outDir}`, `--name=age-${age.cycle + 1}`, '--time=day'];
  const seed = Number.isFinite(Number(snapshot.seed)) && snapshot.seed !== null ? snapshot.seed : record.seed;
  args.push(`--seed=${Math.floor(Number(seed) || 0)}`);
  if (snapshot.season) args.push(`--season=${snapshot.season}`);
  if (Number.isFinite(snapshot.seasonProgress)) args.push(`--seasonProgress=${snapshot.seasonProgress}`);
  if (record.scenarioId) args.push(`--scenario=${record.scenarioId}`);
  const language = languageOf(config);
  if (/^[a-z]{2}$/.test(language)) args.push(`--language=${language}`);
  return args;
}

// Write a colony's book and draw its Ages' maps. `onProgress({ index, total, cycle })` while the maps are drawn,
// `onDone({ ok, file, maps, error })` at the end; returns `{ cancel }`. `spawnProcess` is replaceable for tests.
function exportAnnalsBook(record, config, settings, handlers = {}, spawnProcess = spawn) {
  const { onProgress = () => {}, onDone = () => {} } = handlers;
  let cancelled = false;
  let child = null;
  let finished = false;
  const done = (result) => { if (!finished) { finished = true; onDone(result); } };
  let directory; let file;
  try {
    directory = bookDirectory(settings, record);
    fs.mkdirSync(directory, { recursive: true });
    file = path.join(directory, 'book.md');
    fs.writeFileSync(file, bookMarkdown(record, config), 'utf8');
  } catch (error) {
    done({ ok: false, file: null, maps: 0, error: error.message });
    return { cancel() {} };
  }
  const ages = settings.exportMaps ? record.ages.filter((age) => age.snapshot && Array.isArray(age.snapshot.structures)) : [];
  const maps = {};
  let failure = null;
  const finish = () => {
    try { if (Object.keys(maps).length) fs.writeFileSync(file, bookMarkdown(record, config, maps), 'utf8'); }
    catch (error) { failure = failure || error.message; }
    done({ ok: !failure, file, maps: Object.keys(maps).length, error: failure });
  };
  const next = (index) => {
    if (cancelled) { done({ ok: false, cancelled: true, file, maps: Object.keys(maps).length, error: null }); return; }
    if (index >= ages.length) { finish(); return; }
    const age = ages[index];
    onProgress({ index: index + 1, total: ages.length, cycle: age.cycle });
    const snapshotPath = path.join(directory, `.age-${age.cycle + 1}.json`);
    let output = ''; let errors = '';
    const clean = () => { try { fs.rmSync(snapshotPath, { force: true }); } catch (_) { /* a leftover snapshot is harmless */ } };
    try {
      fs.writeFileSync(snapshotPath, JSON.stringify(exportSnapshotFile(age.snapshot)), 'utf8');
      const run = exportProcess(EXPORT_SCRIPT, mapArgs(record, age, config, snapshotPath, directory));
      child = spawnProcess(run.command, run.args, { cwd: directory, env: run.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      clean();
      failure = error.message;
      finish();
      return;
    }
    child.stdout.on('data', (data) => { output += data.toString(); });
    child.stderr.on('data', (data) => { errors = `${errors}${data}`.slice(-4000); });
    child.on('error', (error) => { failure = failure || error.message; });
    child.on('close', (code) => {
      child = null;
      clean();
      const png = (output.match(/Map exported to (.+\.png)\s*$/m) || [])[1];
      if (code === 0 && png) maps[age.cycle] = path.relative(directory, path.resolve(directory, png.trim())).split(path.sep).join('/');
      else if (!cancelled) failure = failure || errors.split('\n').map((line) => line.trim()).find(Boolean) || `exit code ${code}`;
      if (failure && !cancelled) { finish(); return; }
      next(index + 1);
    });
  };
  next(0);
  return { cancel() { cancelled = true; if (child) child.kill('SIGTERM'); } };
}

module.exports = { exportAnnalsBook, bookMarkdown, bookDirectory, bookSlug, mapArgs };
