'use strict';

const crypto = require('crypto');
const { listSavedGames, loadGame, deleteSavedGame, getPreviewSize } = require('../persistence');
const { resolveScenario } = require('../game_session');
const { GAME_VERSION, compareVersions } = require('../game_version');
const { ageName, ageShort } = require('../telemetry/calendar');
const { describeScenarioPreview, startPreviewWorker } = require('./scenario_preview');
const { getMenuOptions, readPreferences, writePreferences, applyPreferences } = require('../preferences');
const { renderStartMenu, getMenuSettings, resolveDifficulty, estimateListBody, listPanelWidth } = require('../render/start_menu');

const DWARF = '☻';
const DOT = '·';
const MAIN_KEYS = [['↑↓', 'choose'], ['Enter', 'confirm'], ['Q', 'quit']];
const CARAVAN = [
  { id: 'food', label: 'Food', color: 'menu_bar_food' },
  { id: 'water', label: 'Water', color: 'menu_bar_water' },
  { id: 'wood', label: 'Wood', color: 'menu_bar_wood' },
  { id: 'stone', label: 'Stone', color: 'menu_bar_stone' },
];
const PREVIEW_CACHE_LIMIT = 48;
const NEW_KEYS = [['↑↓', 'choose'], ['Enter', 'found'], ['Esc', 'back']];
const REROLL_KEYS = [['↑↓', 'choose'], ['Enter', 'found'], ['R', 'new world'], ['Esc', 'back']];
// Scenario world previews by seed and grid size; pure, so eviction never changes a result.
const previewCache = new Map();

// A fresh world seed for the free colony, drawn like the game draws one (crypto, never Math.random).
function rollSeed() {
  return crypto.randomBytes(4).readUInt32LE();
}

// Give a scenario entry its world seed and the card captions that name it.
function seedItem(item, seed) {
  item.seed = seed;
  item.card = { ...item.card, mapCaption: `World of seed ${seed}`, mapNote: `Surveying seed ${seed}…` };
  return item;
}

// Percent difference from the standard colony, as a short signed note.
function compareNote(value, base) {
  if (!Number.isFinite(value) || !Number.isFinite(base) || base <= 0) return { note: '', color: 'menu_muted' };
  const change = Math.round((value - base) / base * 100);
  if (change === 0) return { note: 'standard', color: 'menu_muted' };
  return { note: `${change > 0 ? '+' : '\u2212'}${Math.abs(change)}% vs standard`, color: change > 0 ? 'menu_better' : 'menu_worse' };
}

// Plain-language age of a save ("3 hours ago"), from wall time; presentation only.
function relativeTime(iso, nowMs) {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'unknown time';
  const minutes = Math.max(0, Math.round((nowMs - then) / 60000));
  const unit = (value, name) => `${value} ${name}${value === 1 ? '' : 's'} ago`;
  if (minutes < 1) return 'just now';
  if (minutes < 60) return unit(minutes, 'minute');
  if (minutes < 60 * 24) return unit(Math.round(minutes / 60), 'hour');
  if (minutes < 60 * 24 * 14) return unit(Math.round(minutes / 1440), 'day');
  return unit(Math.round(minutes / 10080), 'week');
}

// Capitalize the first letter of a label.
function titleCase(value) {
  const text = String(value || '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Scenario entries grouped and ordered by difficulty, each with its founding caravan and world seed.
// Scenarios without a fixed seed (the free colony) get one from `drawSeed` and can roll another.
function buildScenarioItems(config, drawSeed = rollSeed) {
  const scenarios = config.startup?.scenarios?.length ? config.startup.scenarios
    : [{ id: 'free', name: 'Free colony', difficulty: 'Standard', description: 'A fresh mountain awaits.' }];
  const order = getMenuSettings(config).difficulty.map((entry) => entry.group);
  const rank = (group) => (order.includes(group) ? order.indexOf(group) : order.length);
  const resolved = scenarios.map((scenario) => {
    try { return resolveScenario(config, scenario.id).config; } catch (_) { return config; }
  });
  const stockOf = (index, id) => Number(resolved[index].resources?.stockpile?.[id]) || 0;
  const baseIndex = Math.max(0, scenarios.findIndex((scenario) => scenario.id === 'free'));
  const most = Object.fromEntries(CARAVAN.map(({ id }) => [id, Math.max(1, ...scenarios.map((_, index) => stockOf(index, id)))]));
  const symbols = config.symbols || {};
  const previewRows = getPreviewSize(config).height;
  return scenarios.map((scenario, position) => {
    const tier = resolveDifficulty(config, scenario.difficulty || 'Standard');
    const pips = '\u25c6'.repeat(tier.pips) + '\u25c7'.repeat(5 - tier.pips);
    const dwarves = Number(resolved[position].dwarves?.count) || 0;
    const seeded = Number.isSafeInteger(scenario.seed);
    const rows = [
      { heading: 'FOUNDING CARAVAN' },
      { icon: symbols.dwarf || DWARF, iconColor: 'dwarf', label: 'Dwarves', lead: dwarves, icons: dwarves,
        symbol: symbols.dwarf || DWARF, color: 'dwarf' },
      ...CARAVAN.map(({ id, label, color }) => {
        const value = stockOf(position, id);
        const compare = position === baseIndex ? { note: 'standard', color: 'menu_muted' } : compareNote(value, stockOf(baseIndex, id));
        return { icon: symbols[id] || '*', iconColor: color, label, lead: value, bar: value / most[id], color,
          note: compare.note, noteColor: compare.color };
      }),
    ];
    return seedItem({
      position, rank: rank(tier.group),
      label: scenario.name, hint: pips, hintColor: tier.color, group: tier.group, groupColor: tier.color,
      detail: `${scenario.focus ? `${scenario.focus} | ` : ''}${scenario.description || ''}`,
      scenarioId: scenario.id, rerollable: !seeded, scenarioConfig: resolved[position],
      card: {
        title: scenario.name,
        badge: { text: `${pips} ${tier.label}`, color: tier.color },
        subtitle: scenario.focus ? `Focus: ${String(scenario.focus).toLowerCase()}` : '',
        text: scenario.description,
        mapRows: previewRows,
        rows,
      },
    }, seeded ? scenario.seed : drawSeed());
  }).sort((a, b) => a.rank - b.rank || a.position - b.position);
}

// Save-slot entries with a two-line summary and a preview card.
function buildSlotItems(slots, nowMs) {
  return slots.map((slot) => {
    if (slot.error) {
      return {
        label: `✕ ${slot.id.slice(0, 8)}`, tone: 'danger', sub: /Update the game/.test(slot.error) ? 'From a newer game version' : 'Damaged save', slot,
        detail: slot.error,
        card: { title: 'Unavailable save', subtitle: slot.id, text: `${slot.error} The file is kept untouched.` },
      };
    }
    const preview = slot.preview || {};
    const version = slot.gameVersion || GAME_VERSION;
    const older = compareVersions(version, GAME_VERSION) < 0;
    const year = Number.isFinite(preview.year) ? ` ${DOT} Y${preview.year}` : '';
    const rows = [
      { label: 'Population', spark: preview.population || [slot.population], value: `${slot.population}`, color: 'menu_bar_population' },
    ];
    if (Number.isFinite(preview.food)) rows.push({ label: 'Food', bar: preview.food, color: 'menu_bar_food' });
    if (Number.isFinite(preview.water)) rows.push({ label: 'Water', bar: preview.water, color: 'menu_bar_water' });
    rows.push({ label: 'Season', value: `${preview.season ? `${titleCase(preview.season)} ${DOT} ` : ''}${preview.year ? `Year ${preview.year} ${DOT} ` : ''}${ageName(slot.cycle)}` });
    rows.push({ label: 'Saved', value: `${slot.savedAt.replace('T', ' ').slice(0, 16)} UTC` });
    return {
      label: slot.scenario, hint: slot.recovered ? 'backup' : '', hintColor: 'menu_selected_hint',
      sub: `${ageShort(slot.cycle)}${year} ${DOT} ${slot.population} ${DWARF} ${DOT} ${relativeTime(slot.savedAt, nowMs)}`,
      detail: `${slot.savedAt.replace('T', ' ').slice(0, 19)} UTC | Seed ${slot.seed} | ${slot.width}x${slot.height} | ${slot.id.slice(0, 8)}`,
      slot,
      card: {
        title: slot.scenario,
        badge: slot.recovered ? { text: 'from backup', color: 'alert_warning' }
          : older ? { text: `v${version} \u2192 v${GAME_VERSION}`, color: 'menu_value' } : { text: `v${version}`, color: 'menu_muted' },
        subtitle: `Seed ${slot.seed} ${DOT} ${slot.width}x${slot.height} ${DOT} ${slot.id.slice(0, 8)}`,
        map: Array.isArray(preview.map) && preview.map.length ? preview.map : null,
        text: [older ? `Saved by v${version}: upgraded to v${GAME_VERSION} when loaded.` : '',
          preview.map ? '' : 'Saved before colony previews existed.'].filter(Boolean).join(' '),
        rows,
      },
    };
  });
}

// Option entries showing the current choice, with all choices on the card.
function buildOptionItems(options, config) {
  return options.map((option) => {
    const current = readPath(config, option.path);
    const choice = option.choices.find((entry) => entry.value === current) || { label: String(current) };
    return {
      label: option.label, hint: `◄ ${choice.label} ►`, hintColor: 'menu_value', detail: option.detail, option,
      card: {
        title: option.label, text: option.detail,
        rows: option.choices.map((entry) => ({
          label: entry.value === current ? '●' : '○', value: entry.label,
          color: entry.value === current ? 'menu_selected' : 'menu_muted',
        })),
      },
    };
  });
}

// Read a dotted config path (validated option paths only).
function readPath(config, key) {
  return key.split('.').reduce((value, part) => (value && typeof value === 'object' ? value[part] : undefined), config);
}

// Keep raw input, resize and menu errors local until a game has actually been selected.
function showStartMenu(config, settings, options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const preferencesPath = options.preferencesPath || null;
  const menuOptions = getMenuOptions(config);
  const preferences = readPreferences(preferencesPath);
  const slots = listSavedGames(settings);
  let latest = slots.find((slot) => !slot.error);
  const drawSeed = options.drawSeed || rollSeed;
  const scenarioItems = buildScenarioItems(config, drawSeed);
  let liveConfig = config;
  let screen = 'main';
  let selected = 0;
  let message = '';
  let confirmDelete = null;
  let pending = '';
  let escapeTimer;
  let animationTimer;
  let frame = 0;
  let finished = false;
  let items;
  const model = () => {
    let title; let keys;
    if (screen === 'new') {
      title = 'FOUND A NEW HOLD';
      items = scenarioItems.map((item) => withPreview(item));
      keys = scenarioItems[selected]?.rerollable ? REROLL_KEYS : NEW_KEYS;
    } else if (screen === 'load') {
      title = 'THE HOLD ARCHIVES';
      items = buildSlotItems(slots, Date.now());
      keys = [['↑↓', 'choose'], ['Enter', 'load'], ['D', 'delete'], ['Esc', 'back']];
    } else if (screen === 'options') {
      title = 'OPTIONS';
      items = buildOptionItems(menuOptions, liveConfig);
      keys = [['↑↓', 'choose'], ['←→', 'change'], ['Esc', 'back']];
    } else {
      title = 'A MOUNTAIN AWAITS';
      keys = MAIN_KEYS;
      const archives = slots.length;
      items = [
        { label: 'New colony', action: 'new', hotkey: 'N',
          detail: `Found a hold on a fresh mountain, or pick one of ${scenarioItems.length} scenarios.` },
        latest
          ? { label: 'Continue', action: 'continue', hotkey: 'C',
            hint: `${latest.scenario} ${DOT} ${ageShort(latest.cycle)} ${DOT} ${latest.population} ${DWARF}`,
            detail: `Resume ${latest.scenario}, saved ${relativeTime(latest.savedAt, Date.now())}.` }
          : { label: 'Continue', action: 'continue', hotkey: 'C', tone: 'muted', hint: 'no saved colony',
            detail: 'No saved colonies yet. Found a new hold first.' },
        { label: 'Load colony', action: 'load', hotkey: 'L', hint: `${archives} ${archives === 1 ? 'archive' : 'archives'}`,
          detail: 'Browse every saved colony with its map, population and stores.' },
        { label: 'Options', action: 'options', hotkey: 'O', detail: 'Starting speed, colors and theme, menu and map animations, weather on the map, day and night, autosave and tips for new players.' },
        { label: 'Quit', action: 'quit', hotkey: 'Q', detail: 'The mountain can wait.' },
      ];
    }
    return { screen, title, items, selected, message, keys, version: `v${GAME_VERSION}`, frame: getMenuSettings(liveConfig).animations ? frame : null,
      empty: screen === 'load' ? 'No saved colonies yet.' : undefined, minBody: listBody() };
  };
  // Show a cached world preview on a scenario card; until it arrives the card says it is surveying.
  const withPreview = (item) => {
    const cached = previewCache.get(describeScenarioPreview(item.scenarioConfig, item.seed).key);
    if (!cached) return item;
    return { ...item, card: { ...item.card, map: cached.map || null, mapNote: cached.map ? item.card.mapNote : 'No preview for this seed' } };
  };
  const requested = new Set();
  const stopWorkers = [];
  // Survey every scenario's world off the main thread as soon as the menu opens (and again after a
  // resize or a new free-colony seed), the default selection first, so the cards are ready on arrival.
  const requestPreviews = () => {
    if (finished || options.previews === false) return;
    const first = scenarioItems.filter((item) => item.rerollable);
    const jobs = [...first, ...scenarioItems.filter((item) => !item.rerollable)]
      .map((item) => describeScenarioPreview(item.scenarioConfig, item.seed))
      .filter((job) => !previewCache.has(job.key) && !requested.has(job.key));
    if (!jobs.length) return;
    jobs.forEach((job) => requested.add(job.key));
    stopWorkers.push(startPreviewWorker(jobs, (key, map) => {
      requested.delete(key);
      previewCache.set(key, { map });
      while (previewCache.size > PREVIEW_CACHE_LIMIT) previewCache.delete(previewCache.keys().next().value);
      if (!finished && screen === 'new') draw();
    }));
  };
  // Roll a new world for the selected free colony; scenarios with their own world keep it.
  const rerollSelected = () => {
    const item = scenarioItems[selected];
    if (!item || !item.rerollable) { message = 'This scenario keeps its own world.'; return; }
    seedItem(item, drawSeed());
    message = '';
    requestPreviews();
  };
  let previousRows = null;
  // Full redraw on input and resize; animation frames rewrite only the rows that changed.
  // All list screens share the height of the tallest one, so moving between them never resizes the panel.
  const listBody = () => {
    const innerWidth = listPanelWidth(liveConfig, output.columns || 80) - 4;
    return Math.max(...[scenarioItems, buildSlotItems(slots, Date.now()), buildOptionItems(menuOptions, liveConfig)]
      .map((list) => estimateListBody({ items: list }, innerWidth)));
  };
  const resize = () => { requestPreviews(); draw(); };
  const draw = (animationOnly = false) => {
    const text = renderStartMenu(model(), output.columns || 80, (output.rows || 30) - 1, liveConfig);
    const lines = text.split('\n');
    if (animationOnly && previousRows && previousRows.length === lines.length) {
      const changed = lines.map((line, index) => (line === previousRows[index] ? '' : `\x1b[${index + 1};1H${line}`)).join('');
      if (changed) output.write(changed);
    } else output.write('\x1b[H' + text);
    previousRows = lines;
  };
  const syncAnimation = () => {
    clearInterval(animationTimer);
    animationTimer = undefined;
    const menu = getMenuSettings(liveConfig);
    if (finished || !menu.animations) return;
    animationTimer = setInterval(() => { frame += 1; draw(true); }, menu.frameMs);
    if (animationTimer.unref) animationTimer.unref();
  };
  return new Promise((resolve) => {
    const finish = (choice) => {
      if (finished) return;
      finished = true;
      clearTimeout(escapeTimer);
      clearInterval(animationTimer);
      stopWorkers.forEach((stop) => stop());
      input.removeListener('data', onData);
      output.removeListener('resize', resize);
      resolve(choice);
    };
    const openSlot = (slot) => {
      if (!slot) { message = 'No saved colonies yet. Found a new hold first.'; return; }
      try { finish({ loaded: loadGame(slot.filePath, settings) }); }
      catch (error) { message = error.message; }
    };
    // D asks first; D again on the same colony deletes its checkpoint and backup for good.
    const deleteSelected = () => {
      const slot = items[selected] && items[selected].slot;
      if (!slot) return;
      if (confirmDelete !== slot.filePath) {
        confirmDelete = slot.filePath;
        message = `Delete ${slot.scenario} for good? Press D again to confirm.`;
        return;
      }
      confirmDelete = null;
      try { deleteSavedGame(slot.filePath, settings); }
      catch (error) { message = `Could not delete: ${error.message}`; return; }
      slots.splice(slots.indexOf(slot), 1);
      latest = slots.find((entry) => !entry.error);
      if (!slots.length) {
        screen = 'main'; selected = 2;
        message = 'Colony deleted. No saved colonies left.';
        return;
      }
      selected = Math.min(selected, slots.length - 1);
      message = `${slot.scenario} deleted.`;
    };
    const changeOption = (item, direction) => {
      const { option } = item;
      const current = readPath(liveConfig, option.path);
      const index = option.choices.findIndex((entry) => entry.value === current);
      const next = option.choices[(Math.max(0, index) + direction + option.choices.length) % option.choices.length];
      preferences[option.id] = next.value;
      try { writePreferences(preferencesPath, preferences); }
      catch (error) { message = `Could not save options: ${error.message}`; }
      liveConfig = applyPreferences(structuredClone(liveConfig), { [option.id]: next.value }, menuOptions);
      syncAnimation();
    };
    const activate = () => {
      const item = items[selected];
      if (!item) return;
      message = '';
      if (screen === 'new') { finish({ scenarioId: item.scenarioId, seed: item.seed }); return; }
      if (screen === 'load') { openSlot(item.slot); return; }
      if (screen === 'options') { changeOption(item, 1); return; }
      if (item.action === 'quit') { finish(null); return; }
      if (item.action === 'continue') { openSlot(latest); return; }
      if (item.action === 'load' && !slots.length) { message = 'No saved colonies yet. Found a new hold first.'; return; }
      screen = item.action;
      selected = screen === 'new' ? Math.max(0, scenarioItems.findIndex((entry) => entry.scenarioId === 'free')) : 0;
    };
    const back = () => {
      if (screen === 'main') return;
      selected = { new: 0, load: 2, options: 3 }[screen] ?? 0;
      screen = 'main'; message = ''; draw();
    };
    const onData = (chunk) => {
      if (finished) return;
      clearTimeout(escapeTimer);
      pending += chunk;
      while (pending.length) {
        model();
        if (pending === '\x1b' || pending === '\x1b[') {
          escapeTimer = setTimeout(() => { pending = ''; back(); }, 100);
          break;
        }
        let key = pending[0];
        let length = 1;
        if (pending.startsWith('\x1b[')) { key = pending.slice(0, 3); length = 3; }
        pending = pending.slice(length);
        if (key === '\u0003' || key.toLowerCase() === 'q') { finish(null); return; }
        if (screen === 'load' && key.toLowerCase() === 'd') { deleteSelected(); continue; }
        if (confirmDelete) { confirmDelete = null; message = ''; }
        if (key === '\x1b[A' || key === '\x1b[B') {
          selected = (selected + (key === '\x1b[A' ? -1 : 1) + items.length) % Math.max(1, items.length);
          message = '';
        } else if ((key === '\x1b[C' || key === '\x1b[D') && screen === 'options' && items[selected]) {
          changeOption(items[selected], key === '\x1b[C' ? 1 : -1);
        } else if (key === '\r' || key === '\n') activate();
        else if (key === '\x1b') back();
        else if (screen === 'new' && key.toLowerCase() === 'r') rerollSelected();
        else if (screen === 'main' && ['n', 'c', 'l', 'o'].includes(key.toLowerCase())) {
          selected = { n: 0, c: 1, l: 2, o: 3 }[key.toLowerCase()];
          activate();
        }
        if (finished) return;
      }
      draw();
    };
    input.setEncoding('utf8');
    if (input.isTTY) input.setRawMode(true);
    input.resume();
    output.write('\x1b[?25l\x1b[2J');
    input.on('data', onData);
    output.on('resize', resize);
    draw();
    syncAnimation();
    requestPreviews();
  });
}

module.exports = { renderStartMenu, showStartMenu, relativeTime, buildScenarioItems };
