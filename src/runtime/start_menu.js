'use strict';

const crypto = require('crypto');
const path = require('path');
const { listSavedGames, loadGame, deleteSavedGame, getPreviewSize } = require('../session/persistence');
const { resolveScenario } = require('../session/game_session');
const { GAME_VERSION, compareVersions } = require('../session/game_version');
const { ageName, ageShort, seasonName } = require('../telemetry/calendar');
const { describeScenarioPreview, describeStudioPreview, startPreviewWorker } = require('./scenario_preview');
const {
  STEPS: STUDIO_STEPS, changeStudio, confirmStudioEntry, createStudio, rollStudioSeed, runStudioExport, stepActions,
  studioExportArgs, studioModel, studioPlan, studioSettings, studioWorldConfig,
} = require('./map_studio');
const { getMenuOptions, readPreferences, writePreferences, applyPreferences } = require('../session/preferences');
const { t, slugKey, languageOf } = require('../i18n');
const {
  renderStartMenu, getMenuSettings, resolveDifficulty, estimateListBody, listPanelWidth, scenarioMapSize, grownMapSize,
  cardMapColumns,
} = require('../render/start_menu');
const { festiveMoment } = require('../render/festive_menu');
const { clamp } = require('../utils');
const { getTerminalSize } = require('../runtime');
const { createScreen } = require('../render/screen');
const { getAnnalsSettings, listAnnals, countAnnals, readAnnals, deleteAnnals, keepAnnals } = require('../session/annals');
const { annalsModel, bookMaxScroll } = require('../render/annals');
const { exportAnnalsBook } = require('./annals_export');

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
// Map studio previews kept (each holds a whole map's cells).
const STUDIO_PREVIEW_LIMIT = 6;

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
          bar: value / most[id], gems: true, color, note: compare.note, noteColor: compare.color };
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

// The terminal text that turns one frame's rows of cells into the next one's: every run of changed cells written at
// its place.
function changedCells(before, after) {
  let text = '';
  after.forEach((cells, y) => {
    for (let x = 0; x < cells.length; x += 1) {
      if (cells[x] === before[y][x]) continue;
      if (x === 0 || cells[x - 1] === before[y][x - 1]) text += `\x1b[${y + 1};${x + 1}H`;
      text += cells[x];
    }
  });
  return text;
}

// Keep raw input, resize and menu errors local until a game has actually been selected.
function showStartMenu(config, settings, options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  // The size a colony would be founded at (the host's: the terminal's own, or the desktop window's world), so a
  // scenario card shows the exact world its seed founds.
  const worldSize = options.worldSize || ((display) => getTerminalSize(display, output));
  const preferencesPath = options.preferencesPath || null;
  const menuOptions = getMenuOptions(config);
  const preferences = readPreferences(preferencesPath);
  const slots = listSavedGames(settings);
  let latest = slots.find((slot) => !slot.error);
  const drawSeed = options.drawSeed || rollSeed;
  let scenarioItems = buildScenarioItems(config, drawSeed);
  let liveConfig = config;
  let screen = 'main';
  let returnAction = null;
  // The map studio: its choices (made when it first opens), previews, the preview being drawn and the export running.
  const studioOptions = studioSettings(config);
  let studio = null;
  const studioPreviews = new Map();
  let studioRequested = null;
  let stopStudioPreview = null;
  let studioRun = null;
  // The Annals (LIFE_SIM.md 5.2): the hall, a colony's book or its notable dwarves; the records read when they open.
  const annalsSettings = getAnnalsSettings(config, settings);
  let annalsCount = annalsSettings ? countAnnals(annalsSettings) : 0;
  const annals = { mode: 'hall', from: 'hall', records: [], colony: 0, age: 0, scroll: 0, notable: 0, message: '' };
  let annalsRun = null;
  // The home screen opens on Continue when there is something to continue, else on New colony.
  let selected = latest ? 0 : 1;
  let message = options.message || '';
  let confirmDelete = null;
  let confirmPage = false;
  let pending = '';
  let escapeTimer;
  let animationTimer;
  let frame = 0;
  let finished = false;
  let items;
  // The festive season's day (`startup.menu.festive`), read again at every frame so the menu follows midnight; a caller
  // that gives no clock (`options.now`) always gets the ordinary menu.
  const festive = () => (options.now ? festiveMoment(liveConfig, options.now()) : null);
  const model = () => {
    let title; let keys;
    const tr = (key, params) => t(liveConfig, key, params);
    if (screen === 'annals') {
      items = [];
      return { ...annalsModel({ ...annals, message: annals.message || message }, liveConfig, output.columns || 80,
        Math.max(1, (output.rows || 30) - 1)), frame: getMenuSettings(liveConfig).animations ? frame : null, festive: festive() };
    }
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
    } else if (screen === 'studio') {
      const view = studioView();
      title = view.title; items = view.items; keys = view.keys;
    } else {
      title = tr('menu.titles.main');
      keys = MAIN_KEYS;
      items = [
        latest
          ? { label: tr('menu.main.continue_label'), action: 'continue', hotkey: 'C', hint: colonyHint(latest),
            detail: tr('menu.main.continue_detail', { name: savedScenarioName(liveConfig, latest.scenario),
              when: relativeTime(latest.savedAt, Date.now(), liveConfig) }) }
          : { label: tr('menu.main.continue_label'), action: 'continue', hotkey: 'C', tone: 'muted',
            hint: tr('menu.main.continue_none_hint'), detail: tr('menu.main.continue_none_detail') },
        { label: tr('menu.main.new_label'), action: 'new', hotkey: 'N', hint: tr('menu.main.new_hint', { count: scenarioItems.length }),
          detail: tr('menu.main.new_detail', { count: scenarioItems.length }) },
        { label: tr('menu.main.load_label'), action: 'load', hotkey: 'L', hint: tr('menu.main.load_hint', { count: slots.length }),
          detail: tr('menu.main.load_detail') },
        ...(annalsSettings ? [{ label: tr('menu.main.annals_label'), action: 'annals', hotkey: 'A',
          hint: tr('menu.main.annals_hint', { count: annalsCount }), detail: tr('menu.main.annals_detail') }] : []),
        ...(studioOptions ? [{ label: tr('menu.main.studio_label'), action: 'studio', hotkey: 'M',
          hint: tr('menu.main.studio_hint'), detail: tr('menu.main.studio_detail') }] : []),
        { label: tr('menu.main.options_label'), action: 'options', hotkey: 'O', detail: tr('menu.main.options_detail') },
        { label: tr('menu.main.quit_label'), action: 'quit', hotkey: 'Q', detail: tr('menu.main.quit_detail') },
      ];
    }
    if (returnAction !== null) {
      selected = Math.max(0, items.findIndex((item) => item.action === returnAction));
      returnAction = null;
    }
    return { screen, title, items, selected, message, keys: keyHints(liveConfig, keys), version: `v${GAME_VERSION}`,
      frame: getMenuSettings(liveConfig).animations ? frame : null, festive: festive(),
      empty: screen === 'load' ? tr('menu.empty_load') : undefined, minBody: listBody() };
  };
  // The map studio's screen: its step's rows with the card of the world the choices draw (the preview requested
  // when it is not drawn yet).
  function studioView() {
    const plan = studioPlan(liveConfig, studioOptions, studio);
    selected = Math.min(selected, stepActions(studio, plan).length - 1);
    const job = describeStudioPreview(studioWorldConfig(studio.landscape), { landscape: studio.landscape, seed: studio.seed,
      columns: plan.cells.columns, rows: plan.cells.rows, tick: plan.previewTick });
    requestStudioPreview(job);
    const preview = studioPreviews.get(job.key);
    const view = studioModel(liveConfig, studioOptions, studio, preview, preview && preview.archetype, selected);
    // On a large screen the preview grows as the new colony's map does, from the card's usual size; the preview is
    // already drawn at the picture's own cells, so a larger box only shows more of it. The size stays the same through
    // every step and choice and the card keeps its text's room, so neither the panel nor the map moves.
    const card = view.items[0] && view.items[0].card;
    const size = grownMapSize({ width: cardMapColumns(liveConfig), height: studioOptions.previewRows },
      output.columns || 80, Math.max(1, (output.rows || 30) - 1), card, studioOptions.previewMaxScale);
    if (!size) return view;
    return { ...view, items: view.items.map((item) => ({ ...item,
      card: { ...item.card, mapRows: size.height, mapColumns: size.width, reserveText: true } })) };
  }
  // Draw a studio preview off the main thread; a newer request stops the one still drawing.
  function requestStudioPreview(job) {
    if (finished || options.previews === false || studioPreviews.has(job.key) || studioRequested === job.key) return;
    if (stopStudioPreview) stopStudioPreview();
    studioRequested = job.key;
    stopStudioPreview = startPreviewWorker([job], (key, result) => {
      if (studioRequested === key) { studioRequested = null; stopStudioPreview = null; }
      studioPreviews.set(key, result || null);
      while (studioPreviews.size > STUDIO_PREVIEW_LIMIT) studioPreviews.delete(studioPreviews.keys().next().value);
      if (!finished && screen === 'studio') draw();
    });
  }
  // A saved colony's hint: its scenario, Age and dwarves.
  function colonyHint(save) {
    return `${savedScenarioName(liveConfig, save.scenario)} ${DOT} ${ageShort(save.cycle, liveConfig)} ${DOT} ${save.population} ${DWARF}`;
  }
  // The size a scenario card's map is drawn at: the save preview's, grown on a large screen (`scenarioMapSize`).
  const previewSize = (item) => {
    const base = getPreviewSize(item.scenarioConfig);
    return scenarioMapSize(liveConfig, base, output.columns || 80, Math.max(1, (output.rows || 30) - 1), item.card) || base;
  };
  const describePreview = (item) => describeScenarioPreview(item.scenarioConfig, item.seed, worldSize(item.scenarioConfig.display),
    previewSize(item));
  // Show a cached world preview on a scenario card; until it arrives the card says it is surveying. A grown map keeps
  // its rows and columns while it is drawn, so the panel never jumps.
  const withPreview = (item) => {
    const size = previewSize(item);
    const grown = size.width > getPreviewSize(item.scenarioConfig).width
      ? { ...item, card: { ...item.card, mapRows: size.height, mapColumns: size.width } } : item;
    const cached = previewCache.get(describePreview(item).key);
    if (!cached) return grown;
    // The founded world drawn as the game draws it (E282), its rows kept so the card does not move when it arrives.
    if (cached.map && !Array.isArray(cached.map)) return { ...grown, card: { ...grown.card, preview: cached.map, keepMapRows: true } };
    return { ...grown, card: { ...grown.card, map: cached.map || null,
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
      .map(describePreview)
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
  // Full redraw on input and resize; animation frames rewrite only the cells that changed (each carries its own
  // colours), so falling snow costs the terminal a few kilobytes a frame and not the whole screen.
  // All list screens share the height of the tallest one, so moving between them never resizes the panel.
  const listBody = () => {
    const innerWidth = listPanelWidth(liveConfig, output.columns || 80) - 4;
    const lists = [scenarioItems, buildSlotItems(slots, Date.now(), liveConfig), buildOptionItems(menuOptions, liveConfig)];
    if (studioOptions) lists.push(studioModel(liveConfig, studioOptions, studio || createStudio(studioOptions, 0), null, null).items);
    return Math.max(...lists.map((list) => estimateListBody({ items: list }, innerWidth)));
  };
  const resize = () => { requestPreviews(); draw(); };
  let screenHits = { hits: [], wheel: null };
  // A host with a pointer (`options.onHits`, the desktop window) is told where a press goes on each new screen; a
  // host that takes screens of cells (`options.writeScreen`, DESKTOP.md step 8) gets each frame as one, never as
  // text to read back.
  const draw = (animationOnly = false) => {
    const width = output.columns || 80;
    const height = Math.max(1, (output.rows || 30) - 1);
    const hits = options.onHits && !animationOnly;
    const out = {};
    const text = renderStartMenu(model(), width, height, liveConfig, out);
    if (hits) {
      screenHits = { hits: out.hits || [], wheel: out.wheel || null };
      options.onHits(screenHits.hits, screenHits.wheel);
    }
    if (options.writeScreen && out.lines) {
      // The screen carries its places to press (the last ones computed: an animation frame keeps them).
      options.writeScreen(Object.assign(createScreen(width, out.lines), screenHits));
      previousRows = null;
      return;
    }
    const rows = out.lines ? out.lines.map((line) => line.cells) : null;
    if (animationOnly && previousRows && rows && previousRows.length === rows.length) {
      const changed = changedCells(previousRows, rows);
      if (changed) output.write(changed);
    } else output.write('\x1b[H' + text);
    previousRows = rows;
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
      if (stopStudioPreview) stopStudioPreview();
      if (studioRun) studioRun.cancel();
      if (annalsRun) annalsRun.cancel();
      input.removeListener('data', onData);
      output.removeListener('resize', resize);
      if (options.onHits) options.onHits([]);
      resolve(choice);
    };
    const openSlot = (slot) => {
      if (!slot) { message = t(liveConfig, 'menu.messages.no_saves'); return; }
      try { finish({ loaded: loadGame(slot.filePath, settings) }); }
      catch (error) { message = error.message; }
    };
    // D asks first; D again on the same colony deletes its checkpoint and backup for good. A colony with a page in the
    // Annals is asked about it (decision 9): D again keeps the page, X deletes it too.
    const deleteSelected = (withPage = false) => {
      const slot = items[selected] && items[selected].slot;
      if (!slot) return;
      const name = savedScenarioName(liveConfig, slot.scenario);
      if (confirmDelete !== slot.filePath) {
        confirmDelete = slot.filePath;
        confirmPage = Boolean(annalsSettings && slot.id && readAnnals(annalsSettings, slot.id));
        message = t(liveConfig, confirmPage ? 'menu.messages.delete_confirm_page' : 'menu.messages.delete_confirm', { name });
        return;
      }
      confirmDelete = null;
      try { deleteSavedGame(slot.filePath, settings); }
      catch (error) { message = t(liveConfig, 'menu.messages.delete_failed', { error: error.message }); return; }
      let pageNote = null;
      if (confirmPage) {
        try {
          if (withPage) { deleteAnnals(annalsSettings, slot.id); pageNote = 'deleted_with_page'; }
          else { keepAnnals(annalsSettings, slot.id, new Date().toISOString()); pageNote = 'deleted_page_kept'; }
        } catch (error) { pageNote = null; }
        annalsCount = countAnnals(annalsSettings);
      }
      confirmPage = false;
      slots.splice(slots.indexOf(slot), 1);
      latest = slots.find((entry) => !entry.error);
      if (!slots.length) {
        screen = 'main'; returnAction = 'load';
        message = pageNote ? t(liveConfig, `menu.messages.${pageNote}`, { name }) : t(liveConfig, 'menu.messages.deleted_last');
        return;
      }
      selected = Math.min(selected, slots.length - 1);
      message = t(liveConfig, `menu.messages.${pageNote || 'deleted'}`, { name });
    };
    // Open the Annals on the hall, its records read now (a page whose save is gone shows as kept).
    const openAnnals = () => {
      const saved = new Set(slots.map((slot) => slot.id));
      try { annals.records = listAnnals(annalsSettings).map((record) => ({ ...record, saveDeleted: record.saveDeleted || !saved.has(record.id) })); }
      catch (_) { annals.records = []; }
      annalsCount = annals.records.length;
      Object.assign(annals, { mode: 'hall', from: 'hall', colony: 0, scroll: 0, notable: 0, message: '' });
      annals.age = annals.records.length ? annals.records[0].ages.length - 1 : 0;
      screen = 'annals';
    };
    // Write the chosen colony's book and draw its Ages' maps, the Annals' footer telling how far it is.
    const exportBook = () => {
      const record = annals.records[annals.colony];
      if (!record || annalsRun) return;
      const name = record.name || t(liveConfig, 'menu.annals.unnamed');
      annals.message = t(liveConfig, 'menu.annals.exporting', { name });
      annalsRun = exportAnnalsBook(record, liveConfig, annalsSettings, {
        onProgress: ({ index, total, cycle }) => {
          annals.message = t(liveConfig, 'menu.annals.exporting_map', { age: ageName(cycle, liveConfig), index, total });
          if (!finished && screen === 'annals') draw();
        },
        onDone: (result) => {
          annalsRun = null;
          const file = result.file ? path.relative(process.cwd(), result.file) || result.file : '';
          if (!result.file) annals.message = t(liveConfig, 'menu.annals.export_failed', { error: result.error });
          else if (result.error) annals.message = t(liveConfig, 'menu.annals.export_maps_failed', { error: result.error, file });
          else if (result.maps) annals.message = t(liveConfig, 'menu.annals.exported_maps', { count: result.maps, file });
          else if (!result.cancelled) annals.message = t(liveConfig, 'menu.annals.exported', { file });
          if (!finished && screen === 'annals') draw();
        },
      }, options.spawnProcess);
    };
    // The Annals' keys: the arrows move through the colonies, the Ages, the book's lines or the notable dwarves; Enter
    // opens the book, N the notable dwarves, E exports the book.
    const annalsKey = (key) => {
      const record = annals.records[annals.colony];
      if (!record) return;
      if (!annalsRun) annals.message = '';
      const vertical = key === '\x1b[A' ? -1 : key === '\x1b[B' ? 1 : 0;
      const horizontal = key === '\x1b[D' ? -1 : key === '\x1b[C' ? 1 : 0;
      if (vertical && annals.mode === 'hall') {
        const next = clamp(annals.colony + vertical, 0, annals.records.length - 1);
        if (next !== annals.colony) { annals.colony = next; annals.age = annals.records[next].ages.length - 1; annals.scroll = 0; annals.notable = 0; }
      } else if (vertical && annals.mode === 'book') {
        const max = bookMaxScroll(annals, liveConfig, output.columns || 80, Math.max(1, (output.rows || 30) - 1));
        annals.scroll = clamp(annals.scroll + vertical, 0, max);
      } else if (vertical && annals.mode === 'notables') {
        const count = (record.ages[annals.age] || { notables: [] }).notables.length;
        annals.notable = clamp(annals.notable + vertical, 0, Math.max(0, count - 1));
      } else if (horizontal) {
        const next = clamp(annals.age + horizontal, 0, record.ages.length - 1);
        if (next !== annals.age) { annals.age = next; annals.scroll = 0; annals.notable = 0; }
      } else if ((key === '\r' || key === '\n') && annals.mode === 'hall') {
        annals.mode = 'book'; annals.scroll = 0;
      } else if (key.toLowerCase() === 'n' && annals.mode !== 'notables') {
        annals.from = annals.mode; annals.mode = 'notables'; annals.notable = 0;
      } else if (key.toLowerCase() === 'e') exportBook();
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
    // Make the studio's pictures: the export runs in a child process while the card shows how far it is.
    const startStudioExport = () => {
      const plan = studioPlan(liveConfig, studioOptions, studio);
      const args = studioExportArgs(liveConfig, studioOptions, studio, plan);
      studio.result = null;
      studio.job = { progress: null };
      studioRun = runStudioExport(args, {
        onProgress: (progress) => {
          if (!studio.job) return;
          studio.job.progress = progress;
          if (!finished && screen === 'studio') draw();
        },
        onDone: (result) => {
          studio.job = null;
          studioRun = null;
          studio.result = result;
          const pictures = result.files.filter((file) => file.endsWith('.png')).length;
          if (result.ok) message = t(liveConfig, 'menu.studio.done', { count: pictures, dir: studioOptions.outDir });
          else if (result.cancelled) message = t(liveConfig, 'menu.studio.cancelled');
          else message = t(liveConfig, 'menu.studio.failed', { error: result.error });
          if (!finished) draw();
        },
      }, options.spawnProcess);
    };
    // Enter in the studio: type a seed or a size, make the pictures, or go on to the next step.
    const studioActivate = (item) => {
      if (studio.job) return;
      if (['seed', 'width', 'height'].includes(item.action)) { studio.entry = { field: item.action, text: '' }; return; }
      if (item.action === 'create') { startStudioExport(); return; }
      if (studio.step < STUDIO_STEPS.length - 1) { studio.step += 1; selected = 0; }
    };
    const activate = () => {
      const item = items[selected];
      if (!item) return;
      message = '';
      if (screen === 'studio') { studioActivate(item); return; }
      if (screen === 'new') { finish({ scenarioId: item.scenarioId, seed: item.seed }); return; }
      if (screen === 'load') { openSlot(item.slot); return; }
      if (screen === 'options') { changeOption(item, 1); return; }
      if (item.action === 'quit') { finish(null); return; }
      if (item.action === 'annals') { openAnnals(); return; }
      if (item.action === 'continue') {
        if (!latest) { message = t(liveConfig, 'menu.main.continue_none_detail'); return; }
        openSlot(latest);
        return;
      }
      if (item.action === 'studio') {
        studio ||= createStudio(studioOptions, drawSeed());
        screen = 'studio';
        selected = 0;
        return;
      }
      if (item.action === 'load' && !slots.length) { message = t(liveConfig, 'menu.messages.no_saves'); return; }
      screen = item.action;
      selected = screen === 'new' ? Math.max(0, scenarioItems.findIndex((entry) => entry.scenarioId === 'free')) : 0;
    };
    const back = () => {
      if (screen === 'main') return;
      if (screen === 'annals') {
        // Esc closes the notable dwarves, then the book, then the Annals.
        if (annals.mode === 'notables') annals.mode = annals.from === 'book' ? 'book' : 'hall';
        else if (annals.mode === 'book') annals.mode = 'hall';
        else { returnAction = 'annals'; screen = 'main'; }
        if (!annalsRun) annals.message = '';
        message = '';
        draw();
        return;
      }
      if (screen === 'studio') {
        // Esc stops the pictures being made, a seed or size being typed, or goes back one step (home from the first).
        if (studio.job) { if (studioRun) studioRun.cancel(); }
        else if (studio.entry) studio.entry = null;
        else if (studio.step > 0) { studio.step -= 1; selected = 0; }
        else { returnAction = 'studio'; screen = 'main'; }
        if (!studio.job) message = '';
        draw();
        return;
      }
      returnAction = screen;
      screen = 'main';
      message = ''; draw();
    };
    // The studio's own keys: nothing but Esc while the pictures are made, digits while typing, R and ←→ on the
    // choices. True when the key was the studio's.
    const studioKey = (key) => {
      if (studio.job) return key !== '\x1b';
      if (studio.entry) {
        if (/^\d$/.test(key) && studio.entry.text.length < 10) studio.entry.text += key;
        else if (key === '\x7f' || key === '\b') studio.entry.text = studio.entry.text.slice(0, -1);
        else if (key === '\r' || key === '\n') {
          const problem = confirmStudioEntry(studioOptions, studio);
          message = problem ? t(liveConfig, `menu.studio.messages.${problem}`,
            { min: studioOptions.minPixels, max: studioOptions.maxPixels }) : '';
        } else return key !== '\x1b';
        return true;
      }
      const item = items[selected];
      if (key.toLowerCase() === 'r') { rollStudioSeed(studioOptions, studio, 1, drawSeed); message = ''; return true; }
      if ((key === '\x1b[C' || key === '\x1b[D') && item) {
        changeStudio(liveConfig, studioOptions, studio, item.action, key === '\x1b[C' ? 1 : -1, drawSeed);
        message = '';
        return true;
      }
      return false;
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
        const shifted = /^\x1b\[1;2[ABCD]/.exec(pending);
        if (shifted) length = shifted[0].length; // Shift+arrow: no screen of the menu uses it.
        else if (pending.startsWith('\x1b[')) {
          key = '\x1b[' + pending[2];
          length = 3;
        }
        pending = pending.slice(length);
        if (key === '\u0003' || key.toLowerCase() === 'q') { finish(null); return; }
        if (screen === 'studio' && studioKey(key)) continue;
        if (screen === 'annals') {
          if (key === '\x1b') back();
          else annalsKey(key);
          continue;
        }
        if (screen === 'load' && key.toLowerCase() === 'd') { deleteSelected(); continue; }
        if (screen === 'load' && confirmDelete && confirmPage && key.toLowerCase() === 'x') { deleteSelected(true); continue; }
        if (confirmDelete) { confirmDelete = null; confirmPage = false; message = ''; }
        if (key === '\x1b[A' || key === '\x1b[B') {
          selected = (selected + (key === '\x1b[A' ? -1 : 1) + items.length) % Math.max(1, items.length);
          message = '';
        } else if ((key === '\x1b[C' || key === '\x1b[D') && screen === 'options' && items[selected]) {
          changeOption(items[selected], key === '\x1b[C' ? 1 : -1);
        } else if (key === '\r' || key === '\n') activate();
        else if (key === '\x1b') back();
        else if (screen === 'new' && key.toLowerCase() === 'r') rerollSelected();
        else if (screen === 'main') {
          const index = items.findIndex((item) => item.hotkey.toLowerCase() === key.toLowerCase());
          if (index >= 0) { selected = index; activate(); }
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
