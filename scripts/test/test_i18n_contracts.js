'use strict';

// Interface translation contracts (src/i18n.js, locales/): every language has every English key with the same
// placeholders, config-driven labels (options, scenarios, difficulty tiers, legend entries, first-game tips) have
// a translation in every language, every key resolves (no raw key on screen) and is used by the code, the start
// menu and every in-game panel render at the supported sizes in each language without overflowing a row, and the
// language is presentation only: rendering never draws Math.random or changes the state.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { renderFrame } = require('../../src/render');
const { buildLegendSections } = require('../../src/render/panels/legend');
const { showStartMenu } = require('../../src/runtime/start_menu');
const { TIPS } = require('../../src/runtime/onboarding');
const { getMenuOptions } = require('../../src/session/preferences');
const { listGuildItems } = require('../../src/render/guild/guild_panel');
const {
  t, maybeT, languageOf, availableLanguages, localeTable, slugKey, SOURCE_LANGUAGE, PLACEHOLDER,
} = require('../../src/i18n');

const ROOT = path.join(__dirname, '..', '..');
// Namespaces whose English text lives in config.json or in code built labels: only other languages list them.
const FALLBACK_PREFIXES = ['content.', 'legend.entries.', 'hud.tips.', 'guild.missions.'];
const RAW_KEY = /\b(?:menu|hud|legend|panels|notices|calendar|content|guild|report|telemetry|events|lore)\.[a-z0-9_]+\.[a-z0-9_.]+/;
const SIZES = [[80, 24], [120, 40], [180, 56]];
// Every panel view of the sweep: the map, the dwarf sheet, the legend, each Colony Report page, the Warrior
// League, the guild board and a mission profile, and the Event Log.
const PANELS = ['', 'inspect', 'legend', 'telemetryPanel:0', 'telemetryPanel:1', 'telemetryPanel:2', 'telemetryPanel:3',
  'telemetryPanel:4', 'warriorPanel', 'guildPanel', 'guildPanel:detail', 'eventLog'];
// A row cut short: an ellipsis at a cut.
const CUT = /…|\.\.\./;

// Strip terminal colour and cursor codes.
function stripAnsi(text) {
  return String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

// The placeholder names of a text, sorted.
function placeholders(text) {
  return [...String(text).matchAll(PLACEHOLDER)].map((match) => match[1]).sort().join(',');
}

// Every language has every English key, with the same placeholders, and no key English lacks.
function checkTables() {
  const languages = availableLanguages();
  assert(languages.includes('en') && languages.includes('it'), `English and Italian must be installed, found ${languages}`);
  const english = localeTable(SOURCE_LANGUAGE);
  assert(Object.keys(english).length > 100, 'The English table looks empty.');
  for (const language of languages.filter((entry) => entry !== SOURCE_LANGUAGE)) {
    const table = localeTable(language);
    for (const [key, text] of Object.entries(english)) {
      assert(Object.hasOwn(table, key), `${language}: missing ${key}`);
      assert.equal(placeholders(table[key]), placeholders(text), `${language}: placeholders differ for ${key}`);
      assert(String(table[key]).trim(), `${language}: empty ${key}`);
    }
    for (const key of Object.keys(table)) {
      if (FALLBACK_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
      assert(Object.hasOwn(english, key), `${language}: ${key} has no English source`);
    }
  }
  return languages;
}

// Config-driven labels: every option, choice, scenario and difficulty tier has a translation in every language.
function checkContent(config, languages) {
  const options = getMenuOptions(config);
  const language = options.find((option) => option.path === 'display.language');
  assert(language, 'The Options screen must offer the language.');
  assert.deepEqual(language.choices.map((choice) => choice.value).sort(), [...languages].sort(),
    'The language option must list exactly the installed languages.');
  for (const lang of languages.filter((entry) => entry !== SOURCE_LANGUAGE)) {
    const table = localeTable(lang);
    const has = (key) => assert(Object.hasOwn(table, key), `${lang}: missing ${key}`);
    for (const option of options) {
      has(`content.options.${option.id}.label`);
      has(`content.options.${option.id}.detail`);
      for (const choice of option.choices) {
        // Numbers, speeds, theme names and language names read the same in every language.
        const plain = /^[0-9.]+x$/.test(choice.label) || option.id === 'language' || /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(choice.label);
        if (!plain) has(`content.options.${option.id}.choices.${String(choice.value)}`);
      }
    }
    for (const scenario of config.startup.scenarios || []) {
      for (const field of ['name', 'focus', 'description']) if (scenario[field]) has(`content.scenarios.${scenario.id}.${field}`);
    }
    for (const tier of config.startup.menu.difficulty || []) {
      has(`content.difficulty.${slugKey(tier.label)}`);
      has(`content.difficulty.${slugKey(tier.group)}`);
    }
    TIPS.forEach((_, index) => { has(`hud.tips.${index}.title`); has(`hud.tips.${index}.text`); });
  }
}

// Every legend entry, with every optional system on, has a translation in every other language.
function checkLegend(config, languages) {
  const full = structuredClone(config);
  full.raids.enabled = true;
  full.wildlife.enabled = true;
  full.externalCamps.enabled = true;
  full.landmarks.enabled = true;
  for (const lang of languages.filter((entry) => entry !== SOURCE_LANGUAGE)) {
    full.display.language = lang;
    for (const underrealmActive of [false, true]) {
      for (const generator of ['relief', 'valley']) {
        full.display.terrain.generator = generator;
        const { legendParts, terrainParts } = buildLegendSections(full, { detailed: true, underrealmActive });
        const english = buildLegendSections({ ...full, display: { ...full.display, language: 'en' } }, { detailed: true, underrealmActive });
        const shown = [...legendParts, ...terrainParts].map((entry) => entry.text);
        const source = [...english.legendParts, ...english.terrainParts].map((entry) => entry.text);
        shown.forEach((text, index) => assert.notEqual(text, source[index], `${lang}: legend entry "${text}" is not translated`));
      }
    }
  }
}

// Every English key is used: its full key, or an ancestor completed at run time (`prefix.${id}`), is in the code.
function checkKeysUsed() {
  const files = [path.join(ROOT, 'app.js')];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) files.push(full);
  });
  walk(path.join(ROOT, 'src'));
  const source = files.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  for (const key of Object.keys(localeTable(SOURCE_LANGUAGE))) {
    const base = key.replace(/_(one|other)$/, '');
    const parts = base.split('.');
    let used = source.includes(`'${base}'`) || source.includes(`\`${base}\``);
    for (let cut = parts.length - 1; !used && cut >= 2; cut -= 1) {
      used = source.includes(`${parts.slice(0, cut).join('.')}.\${`);
    }
    assert(used, `en: ${key} is not used by the code`);
  }
}

// Lookup rules: fallbacks, placeholders, plurals and unknown languages.
function checkLookup() {
  const it = { display: { language: 'it' } };
  assert.equal(t(null, 'menu.titles.options'), 'OPTIONS');
  assert.equal(t(it, 'menu.titles.options'), 'OPZIONI');
  assert.equal(t({ display: { language: 'xx' } }, 'menu.titles.options'), 'OPTIONS', 'Unknown languages fall back to English.');
  assert.equal(languageOf({ display: { language: '../en' } }), 'en');
  assert.equal(t(it, 'menu.time.minutes', { count: 1 }), '1 minuto fa');
  assert.equal(t(it, 'menu.time.minutes', { count: 3 }), '3 minuti fa');
  assert.equal(t(it, 'content.options.no_such.label', null, 'English label'), 'English label');
  assert.equal(t(null, 'content.options.colors.label', null, 'Colors'), 'Colors', 'English keeps the config text.');
  assert.equal(maybeT(null, 'legend.entries.river'), undefined, 'English legend labels stay code-built.');
  assert.equal(t(null, 'no.such.key'), 'no.such.key');
}

// Fake terminal streams for the start menu.
function menuStreams(columns, rows) {
  const input = new EventEmitter();
  Object.assign(input, { setEncoding() {}, resume() {}, isTTY: false });
  const output = new EventEmitter();
  let last = '';
  Object.assign(output, { columns, rows, write(text) { if (text.startsWith('\x1b[H')) last = text.slice(3); } });
  return { input, output, frame: () => stripAnsi(last) };
}

// Every row of a drawn screen has the same visible width, and no raw key shows.
function checkScreen(text, label, width = null) {
  const rows = String(text).split('\n').filter((row, index, all) => index < all.length - 1 || row);
  const expected = width ?? Array.from(rows[0]).length;
  rows.forEach((row, index) => assert.equal(Array.from(row).length, expected, `${label}: row ${index} is ${Array.from(row).length} wide, not ${expected}`));
  const raw = String(text).match(RAW_KEY);
  assert(!raw, `${label}: raw key ${raw && raw[0]} on screen`);
}

// The English lore pools in locales/en/lore.json are the code's pools, entry for entry, and every language has
// as many entries in each pool (the Italian lore is picked with the same seed indices).
function checkLore(languages) {
  const { LORE_POOLS } = require('../../src/identity/dwarf_lore');
  const tables = Object.fromEntries(languages.map((lang) => [lang, localeTable(lang)]));
  for (const [name, list] of Object.entries(LORE_POOLS)) {
    list.forEach((entry, index) => assert.equal(tables.en[`lore.pools.${name}.${index}`], entry, `lore pool ${name}.${index} differs from the code`));
    for (const lang of languages) {
      assert(tables[lang][`lore.pools.${name}.${list.length - 1}`] !== undefined, `${lang}: lore pool ${name} is shorter than the code's`);
      assert.equal(tables[lang][`lore.pools.${name}.${list.length}`], undefined, `${lang}: lore pool ${name} is longer than the code's`);
    }
  }
}

// The rows of a frame cut with an ellipsis.
function cutRows(text) {
  return String(text).split('\n').filter((row) => CUT.test(row)).length;
}

// The start menu's screens (home, the colony door, scenarios, archive, options) in every language and size.
async function checkMenu(config, languages) {
  const settings = { enabled: false, directory: fs.mkdtempSync(path.join(require('os').tmpdir(), 'i18n-')) };
  // The home screen, the colony door, the scenario list on its first and a hard-tier card, the archive and the options.
  const screens = { main: [], colony: ['u'], new: ['n'], newHard: ['n', ...Array(6).fill('\x1b[B')], load: ['l'], options: ['o'] };
  const seen = {};
  for (const lang of languages) {
    const menuConfig = structuredClone(config);
    menuConfig.display.language = lang;
    for (const [columns, rows] of SIZES) {
      for (const [screen, keys] of Object.entries(screens)) {
        const io = menuStreams(columns, rows);
        const done = showStartMenu(menuConfig, settings, { input: io.input, output: io.output, previews: false, drawSeed: () => 4242 });
        keys.forEach((key) => io.input.emit('data', key));
        const frame = io.frame();
        checkScreen(frame, `menu ${lang} ${screen} ${columns}x${rows}`);
        seen[`${screen}${columns}`] = seen[`${screen}${columns}`] || {};
        seen[`${screen}${columns}`][lang] = frame;
        io.input.emit('data', 'q');
        await done;
      }
    }
  }
  for (const [label, frames] of Object.entries(seen)) {
    for (const lang of languages) assert(cutRows(frames[lang]) <= cutRows(frames.en), `menu ${label} ${lang}: ${cutRows(frames[lang])} rows cut, English ${cutRows(frames.en)}`);
    if (label.startsWith('load')) continue;
    assert.notEqual(frames.it, frames.en, `menu ${label}: Italian matches English`);
  }
  fs.rmSync(settings.directory, { recursive: true, force: true });
}

// Every in-game panel in every language and size: rows fit, no raw key, no RNG draw, no state change.
function checkPanels(config, languages) {
  for (const [columns, rows] of SIZES) {
    const baseRuntime = buildRuntime(config.display, { columns, rows });
    const session = createGameSession(config, baseRuntime, { scenarioId: 'free', seed: 4242 });
    for (let tick = 0; tick < 1500; tick += 1) advanceGameSession(session);
    const { state, runtime } = session;
    for (const panel of PANELS) {
      const frames = {};
      for (const lang of languages) {
        const panelConfig = structuredClone(session.config);
        panelConfig.display.language = lang;
        const ui = structuredClone(state.ui || {});
        const [name, variant] = panel.split(':');
        if (name === 'inspect') ui.inspect = { open: true, index: 0, ids: state.dwarves.map((dwarf) => dwarf.id) };
        else if (name === 'guildPanel' && variant === 'detail') {
          const first = listGuildItems(state, panelConfig)[0];
          ui.guildPanel = { open: true, selected: first ? first.key : null, detail: Boolean(first), scroll: 0 };
        } else if (name) ui[name] = { open: true, page: Number(variant || 0), offset: 0, filter: 'all', scroll: 0 };
        const view = { ...state, ui };
        const before = JSON.stringify(state);
        const random = Math.random;
        Math.random = () => { throw new Error('Rendering drew Math.random'); };
        try {
          frames[lang] = stripAnsi(renderFrame(view, panelConfig, runtime, {
            timeControls: { enabled: true, paused: true, pauseReason: 'manual', selectedLabel: '1x' }, menuAvailable: true,
            tip: panel ? null : { ...TIPS[1], index: 1, count: TIPS.length },
          }));
        } finally {
          Math.random = random;
        }
        assert.equal(JSON.stringify(state), before, `${panel || 'map'} ${lang}: rendering changed the state`);
        checkScreen(frames[lang], `${panel || 'map'} ${lang} ${columns}x${rows}`);
      }
      assert.notEqual(frames.it, frames.en, `${panel || 'map'} ${columns}x${rows}: Italian matches English`);
      // Longer translations are worded to fit: no language cuts more rows than English in the same view.
      for (const lang of languages) {
        assert(cutRows(frames[lang]) <= cutRows(frames.en), `${panel || 'map'} ${lang} ${columns}x${rows}: ${cutRows(frames[lang])} rows cut, English ${cutRows(frames.en)}`);
      }
    }
  }
}

async function main() {
  const config = loadConfig();
  const languages = checkTables();
  checkContent(config, languages);
  checkLegend(config, languages);
  checkKeysUsed();
  checkLookup();
  checkLore(languages);
  await checkMenu(config, languages);
  checkPanels(config, languages);
  console.log(`[test:i18n] PASS tables placeholders content legend keys_used lookup lore menu panels cuts (${languages.join(', ')})`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
