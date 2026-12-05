'use strict';

const crypto = require('crypto');
const { listSavedGames, loadGame, deleteSavedGame, getPreviewSize } = require('../persistence');
const { resolveScenario } = require('../game_session');
const { GAME_VERSION, compareVersions } = require('../game_version');
const { ageName, ageShort, seasonName } = require('../telemetry/calendar');
const { describeScenarioPreview, startPreviewWorker } = require('./scenario_preview');
const { getMenuOptions, readPreferences, writePreferences, applyPreferences } = require('../preferences');
const { t, slugKey, languageOf } = require('../i18n');
const { renderStartMenu, getMenuSettings, resolveDifficulty, estimateListBody, listPanelWidth } = require('../render/start_menu');

const DWARF = '☻';
const DOT = '·';
const MAIN_KEYS = [['↑↓', 'choose'], ['Enter', 'confirm'], ['Q', 'quit']];
const CARAVAN = [
  { id: 'food', color: 'menu_bar_food' },
  { id: 'water', color: 'menu_bar_water' },
  { id: 'wood', color: 'menu_bar_wood' },
  { id: 'stone', color: 'menu_bar_stone' },
];
const PREVIEW_CACHE_LIMIT = 48;
const NEW_KEYS = [['↑↓', 'choose'], ['Enter', 'found'], ['Esc', 'back']];
const REROLL_KEYS = [['↑↓', 'choose'], ['Enter', 'found'], ['R', 'new_world'], ['Esc', 'back']];
const LOAD_KEYS = [['↑↓', 'choose'], ['Enter', 'load'], ['D', 'delete'], ['Esc', 'back']];
const OPTION_KEYS = [['↑↓', 'choose'], ['←→', 'change'], ['Esc', 'back']];

// Keycap hints in the config's language: [key, label id] pairs become [key, label].
function keyHints(config, list) {
  return list.map(([key, id]) => [key, t(config, `menu.keys.${id}`)]);
}

// A scenario's name, focus or description in the config's language (English from config.json otherwise).
function scenarioText(config, scenario, field) {
  const english = scenario && scenario[field];
  if (!english || !scenario.id) return english;
  return t(config, `content.scenarios.${scenario.id}.${field}`, null, english);
}

// A saved colony's scenario name in the config's language: saves keep the English name they were founded with.
function savedScenarioName(config, name) {
  const scenarios = (config && config.startup && config.startup.scenarios) || [];
  const scenario = scenarios.find((entry) => entry && entry.name === name);
  return scenario ? scenarioText(config, scenario, 'name') : name;
}

// A difficulty tier label in the config's language.
function difficultyLabel(config, label) {
  return t(config, `content.difficulty.${slugKey(label)}`, null, label);
}
// Scenario world previews by seed and grid size; pure, so eviction never changes a result.
const previewCache = new Map();

// A fresh world seed for the free colony, drawn like the game draws one (crypto, never Math.random).
function rollSeed() {
  return crypto.randomBytes(4).readUInt32LE();
}

// Give a scenario entry its world seed and the card captions that name it.
function seedItem(item, seed, config = null) {
  item.seed = seed;
  item.card = { ...item.card, mapCaption: t(config, 'menu.scenario.map_caption', { seed }),
    mapNote: t(config, 'menu.scenario.map_note', { seed }) };
  return item;
}

// Percent difference from the standard colony, as a short signed note.
function compareNote(value, base, config = null) {
  if (!Number.isFinite(value) || !Number.isFinite(base) || base <= 0) return { note: '', color: 'menu_muted' };
  const change = Math.round((value - base) / base * 100);
  if (change === 0) return { note: t(config, 'menu.scenario.standard'), color: 'menu_muted' };
  return { note: t(config, 'menu.scenario.vs_standard', { change: `${change > 0 ? '+' : '\u2212'}${Math.abs(change)}` }),
    color: change > 0 ? 'menu_better' : 'menu_worse' };
}

// Plain-language age of a save ("3 hours ago"), from wall time; presentation only.
function relativeTime(iso, nowMs, config = null) {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return t(config, 'menu.time.unknown');
  const minutes = Math.max(0, Math.round((nowMs - then) / 60000));
  const unit = (count, name) => t(config, `menu.time.${name}`, { count });
  if (minutes < 1) return t(config, 'menu.time.just_now');
  if (minutes < 60) return unit(minutes, 'minutes');
  if (minutes < 60 * 24) return unit(Math.round(minutes / 60), 'hours');
  if (minutes < 60 * 24 * 14) return unit(Math.round(minutes / 1440), 'days');
  return unit(Math.round(minutes / 10080), 'weeks');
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
    const name = scenarioText(config, scenario, 'name');
    const focus = scenarioText(config, scenario, 'focus');
    const description = scenarioText(config, scenario, 'description');
    const rows = [
      { heading: t(config, 'menu.scenario.caravan') },
      { icon: symbols.dwarf || DWARF, iconColor: 'dwarf', label: t(config, 'menu.scenario.dwarves'), lead: dwarves, icons: dwarves,
        symbol: symbols.dwarf || DWARF, color: 'dwarf' },
      ...CARAVAN.map(({ id, color }) => {
        const value = stockOf(position, id);
        const compare = position === baseIndex ? { note: t(config, 'menu.scenario.standard'), color: 'menu_muted' }
          : compareNote(value, stockOf(baseIndex, id), config);
        return { icon: symbols[id] || '*', iconColor: color, label: t(config, `menu.scenario.${id}`), lead: value,
          bar: value / most[id], color, note: compare.note, noteColor: compare.color };
      }),
    ];
    return seedItem({
      position, rank: rank(tier.group),
      label: name, hint: pips, hintColor: tier.color, group: difficultyLabel(config, tier.group), groupColor: tier.color,
      detail: `${focus ? `${focus} | ` : ''}${description || ''}`,
      scenarioId: scenario.id, rerollable: !seeded, scenarioConfig: resolved[position],
      card: {
        title: name,
        badge: { text: `${pips} ${difficultyLabel(config, tier.label)}`, color: tier.color },
        subtitle: focus ? t(config, 'menu.scenario.focus', { focus: String(focus).toLowerCase() }) : '',
        text: description,
        mapRows: previewRows,
        rows,
      },
    }, seeded ? scenario.seed : drawSeed(scenario.id), config);
  }).sort((a, b) => a.rank - b.rank || a.position - b.position);
}

// Save-slot entries with a two-line summary and a preview card.
function buildSlotItems(slots, nowMs, config = null) {
  const tr = (key, params) => t(config, `menu.slot.${key}`, params);
  return slots.map((slot) => {
    if (slot.error) {
      return {
        label: `✕ ${slot.id.slice(0, 8)}`, tone: 'danger', sub: /Update the game/.test(slot.error) ? tr('newer') : tr('damaged'), slot,
        detail: slot.error,
        card: { title: tr('unavailable'), subtitle: slot.id, text: tr('unavailable_text', { error: slot.error }) },
      };
    }
    const preview = slot.preview || {};
    const version = slot.gameVersion || GAME_VERSION;
    const older = compareVersions(version, GAME_VERSION) < 0;
    const scenario = savedScenarioName(config, slot.scenario);
    const year = Number.isFinite(preview.year) ? ` ${DOT} ${tr('year_short', { year: preview.year })}` : '';
    const rows = [
      { label: tr('population'), spark: preview.population || [slot.population], value: `${slot.population}`, color: 'menu_bar_population' },
    ];
    if (Number.isFinite(preview.food)) rows.push({ label: tr('food'), bar: preview.food, color: 'menu_bar_food' });
    if (Number.isFinite(preview.water)) rows.push({ label: tr('water'), bar: preview.water, color: 'menu_bar_water' });
    rows.push({ label: tr('season'), value: `${preview.season ? `${titleCase(seasonName(preview.season, config))} ${DOT} ` : ''}${preview.year ? `${tr('year', { year: preview.year })} ${DOT} ` : ''}${ageName(slot.cycle, config)}` });
    rows.push({ label: tr('saved'), value: `${slot.savedAt.replace('T', ' ').slice(0, 16)} UTC` });
    return {
      label: scenario, hint: slot.recovered ? tr('backup') : '', hintColor: 'menu_selected_hint',
      sub: `${ageShort(slot.cycle, config)}${year} ${DOT} ${slot.population} ${DWARF} ${DOT} ${relativeTime(slot.savedAt, nowMs, config)}`,
      detail: `${slot.savedAt.replace('T', ' ').slice(0, 19)} UTC | ${tr('seed', { seed: slot.seed })} | ${slot.width}x${slot.height} | ${slot.id.slice(0, 8)}`,
      slot,
      card: {
        title: scenario,
        badge: slot.recovered ? { text: tr('from_backup'), color: 'alert_warning' }
          : older ? { text: `v${version} \u2192 v${GAME_VERSION}`, color: 'menu_value' } : { text: `v${version}`, color: 'menu_muted' },
        subtitle: `${tr('seed', { seed: slot.seed })} ${DOT} ${slot.width}x${slot.height} ${DOT} ${slot.id.slice(0, 8)}`,
        map: Array.isArray(preview.map) && preview.map.length ? preview.map : null,
        text: [older ? tr('upgraded', { from: version, to: GAME_VERSION }) : '',
          preview.map ? '' : tr('no_preview')].filter(Boolean).join(' '),
        rows,
      },
    };
  });
}

// An option's label, detail or choice label in the config's language (English from config.json otherwise).
function optionText(config, option, field, choice = null) {
  if (choice) return t(config, `content.options.${option.id}.choices.${String(choice.value)}`, null, choice.label);
  return t(config, `content.options.${option.id}.${field}`, null, option[field]);
}

// Option entries showing the current choice, with all choices on the card.
function buildOptionItems(options, config) {
  return options.map((option) => {
    const current = readPath(config, option.path);
    const choice = option.choices.find((entry) => entry.value === current) || { label: String(current), value: current };
    const label = optionText(config, option, 'label');
    const detail = optionText(config, option, 'detail');
    return {
      label, hint: `◄ ${optionText(config, option, null, choice)} ►`, hintColor: 'menu_value', detail, option,
      card: {
        title: label, text: detail,
        rows: option.choices.map((entry) => ({
          label: entry.value === current ? '●' : '○', value: optionText(config, option, null, entry),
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
  let scenarioItems = buildScenarioItems(config, drawSeed);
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
    const tr = (key, params) => t(liveConfig, key, params);
    if (screen === 'new') {
      title = tr('menu.titles.new');
      items = scenarioItems.map((item) => withPreview(item));
      keys = scenarioItems[selected]?.rerollable ? REROLL_KEYS : NEW_KEYS;
    } else if (screen === 'load') {
      title = tr('menu.titles.load');
      items = buildSlotItems(slots, Date.now(), liveConfig);
      keys = LOAD_KEYS;
    } else if (screen === 'options') {
      title = tr('menu.titles.options');
      items = buildOptionItems(menuOptions, liveConfig);
      keys = OPTION_KEYS;
    } else {
      title = tr('menu.titles.main');
      keys = MAIN_KEYS;
      const archives = slots.length;
      const latestName = latest ? savedScenarioName(liveConfig, latest.scenario) : '';
      items = [
        { label: tr('menu.main.new_label'), action: 'new', hotkey: 'N',
          detail: tr('menu.main.new_detail', { count: scenarioItems.length }) },
        latest
          ? { label: tr('menu.main.continue_label'), action: 'continue', hotkey: 'C',
            hint: `${latestName} ${DOT} ${ageShort(latest.cycle, liveConfig)} ${DOT} ${latest.population} ${DWARF}`,
            detail: tr('menu.main.continue_detail', { name: latestName, when: relativeTime(latest.savedAt, Date.now(), liveConfig) }) }
          : { label: tr('menu.main.continue_label'), action: 'continue', hotkey: 'C', tone: 'muted', hint: tr('menu.main.continue_none_hint'),
            detail: tr('menu.main.continue_none_detail') },
        { label: tr('menu.main.load_label'), action: 'load', hotkey: 'L', hint: tr('menu.main.load_hint', { count: archives }),
          detail: tr('menu.main.load_detail') },
        { label: tr('menu.main.options_label'), action: 'options', hotkey: 'O', detail: tr('menu.main.options_detail') },
        { label: tr('menu.main.quit_label'), action: 'quit', hotkey: 'Q', detail: tr('menu.main.quit_detail') },
      ];
    }
    return { screen, title, items, selected, message, keys: keyHints(liveConfig, keys), version: `v${GAME_VERSION}`,
      frame: getMenuSettings(liveConfig).animations ? frame : null,
      empty: screen === 'load' ? tr('menu.empty_load') : undefined, minBody: listBody() };
  };
  // Show a cached world preview on a scenario card; until it arrives the card says it is surveying.
  const withPreview = (item) => {
    const cached = previewCache.get(describeScenarioPreview(item.scenarioConfig, item.seed).key);
    if (!cached) return item;
    return { ...item, card: { ...item.card, map: cached.map || null,
      mapNote: cached.map ? item.card.mapNote : t(liveConfig, 'menu.scenario.no_preview') } };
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
    if (!item || !item.rerollable) { message = t(liveConfig, 'menu.messages.own_world'); return; }
    seedItem(item, drawSeed(), liveConfig);
    message = '';
    requestPreviews();
  };
  let previousRows = null;
  // Full redraw on input and resize; animation frames rewrite only the rows that changed.
  // All list screens share the height of the tallest one, so moving between them never resizes the panel.
  const listBody = () => {
    const innerWidth = listPanelWidth(liveConfig, output.columns || 80) - 4;
    return Math.max(...[scenarioItems, buildSlotItems(slots, Date.now(), liveConfig), buildOptionItems(menuOptions, liveConfig)]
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
      if (!slot) { message = t(liveConfig, 'menu.messages.no_saves'); return; }
      try { finish({ loaded: loadGame(slot.filePath, settings) }); }
      catch (error) { message = error.message; }
    };
    // D asks first; D again on the same colony deletes its checkpoint and backup for good.
    const deleteSelected = () => {
      const slot = items[selected] && items[selected].slot;
      if (!slot) return;
      if (confirmDelete !== slot.filePath) {
        confirmDelete = slot.filePath;
        message = t(liveConfig, 'menu.messages.delete_confirm', { name: savedScenarioName(liveConfig, slot.scenario) });
        return;
      }
      confirmDelete = null;
      try { deleteSavedGame(slot.filePath, settings); }
      catch (error) { message = t(liveConfig, 'menu.messages.delete_failed', { error: error.message }); return; }
      slots.splice(slots.indexOf(slot), 1);
      latest = slots.find((entry) => !entry.error);
      if (!slots.length) {
        screen = 'main'; selected = 2;
        message = t(liveConfig, 'menu.messages.deleted_last');
        return;
      }
      selected = Math.min(selected, slots.length - 1);
      message = t(liveConfig, 'menu.messages.deleted', { name: savedScenarioName(liveConfig, slot.scenario) });
    };
    const changeOption = (item, direction) => {
      const { option } = item;
      const current = readPath(liveConfig, option.path);
      const index = option.choices.findIndex((entry) => entry.value === current);
      const next = option.choices[(Math.max(0, index) + direction + option.choices.length) % option.choices.length];
      preferences[option.id] = next.value;
      try { writePreferences(preferencesPath, preferences); }
      catch (error) { message = t(liveConfig, 'menu.messages.options_failed', { error: error.message }); }
      const language = languageOf(liveConfig);
      liveConfig = applyPreferences(structuredClone(liveConfig), { [option.id]: next.value }, menuOptions);
      // A new language redraws the scenario cards in it; every world keeps its seed.
      if (languageOf(liveConfig) !== language) {
        const seeds = new Map(scenarioItems.map((entry) => [entry.scenarioId, entry.seed]));
        scenarioItems = buildScenarioItems(liveConfig, (id) => seeds.get(id) ?? drawSeed());
      }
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
      if (item.action === 'load' && !slots.length) { message = t(liveConfig, 'menu.messages.no_saves'); return; }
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
