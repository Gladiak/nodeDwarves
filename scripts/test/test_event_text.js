'use strict';

// Event text translation contracts (src/render/event_text.js): every English message template has a pattern that
// a sample message reaches (no template shadowed by a looser one), at least 95% of the event types seen in short
// seeded games translate every message they wrote (the untranslated ones are listed), English comes back as the
// same string, cut messages and saga chapters translate or fall back, the transition messages and Chronicle
// chapter titles translate, and translating or drawing the Event Log, story ribbon and transition panel in
// Italian never draws Math.random, never changes the events and never overflows a row.

const assert = require('assert');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { renderFrame } = require('../../src/render');
const { localeTable, PLACEHOLDER } = require('../../src/i18n');
const { buildCurrentChronicleSnapshot } = require('../../src/simulation/narrative/chronicle');

const IT = { display: { language: 'it' } };
const EN = { display: { language: 'en' } };
const GAMES = [['free', 4242, 3000], ['raider_frontier', 7, 4000]];
const SIZES = [[80, 24], [120, 40], [160, 48]];
const MIN_TYPE_COVERAGE = 0.95;
const SAMPLES = {
  n: '7', structure: 'brewery_27', res: 'stone', id: 'stoic', goods: 'stone x3, beer x2',
  list: 'Granary Compact | Forge Quota Mandate', text: 'Borin Stonefist',
};

// Strip terminal colour and cursor codes.
function stripAnsi(text) {
  return String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

// Run fn with Math.random throwing, so any draw fails the test.
function withoutRandom(fn) {
  const random = Math.random;
  Math.random = () => { throw new Error('Event text drew Math.random'); };
  try {
    return fn();
  } finally {
    Math.random = random;
  }
}

// The kind of a placeholder, as event_text reads it.
function kindOf(name) {
  const base = name.replace(/\d+$/, '');
  return Object.hasOwn(SAMPLES, base) ? base : 'text';
}

// Every template reaches its own pattern with sample values and translates to text without placeholders.
function checkTemplates(event) {
  const english = localeTable('en');
  const italian = localeTable('it');
  const prefix = 'events.patterns.';
  const ids = Object.keys(english).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  assert(ids.length >= 150, `Only ${ids.length} event patterns.`);
  for (const id of ids) {
    const sample = english[`${prefix}${id}`].replace(PLACEHOLDER, (match, name) => SAMPLES[kindOf(name)]);
    const entry = { type: id === 'landmark_condition' ? 'landmark.damaged' : 'test.sample' };
    assert.equal(event.eventPatternId(sample, entry), id, `"${sample}" does not reach pattern ${id}`);
    const translated = event.translateEventText(sample, IT, entry);
    assert.notEqual(translated, sample, `${id}: not translated`);
    assert(!/\{[A-Za-z0-9_]+\}/.test(translated), `${id}: placeholder left in "${translated}"`);
    assert(Object.hasOwn(italian, `${prefix}${id}`), `it: missing pattern ${id}`);
  }
  return ids.length;
}

// Play the short games and collect every distinct message with its event (the log is bounded, so read it often).
function playGames(config) {
  const seen = new Map();
  const sessions = [];
  for (const [scenarioId, seed, ticks] of GAMES) {
    const session = createGameSession(config, buildRuntime(config.display, { columns: 120, rows: 40 }), { scenarioId, seed });
    for (let tick = 0; tick < ticks; tick += 1) {
      advanceGameSession(session);
      if (tick % 100 !== 0 && tick !== ticks - 1) continue;
      for (const entry of session.state.eventLog || []) {
        if (entry && entry.message && !seen.has(entry.message)) seen.set(entry.message, entry);
      }
    }
    sessions.push(session);
  }
  return { seen, sessions };
}

// Coverage by event type, English unchanged, no RNG and no mutation while translating.
function checkCoverage(event, seen) {
  const byType = new Map();
  const missing = [];
  withoutRandom(() => {
    for (const [message, entry] of seen) {
      const before = JSON.stringify(entry);
      assert.equal(event.translateEventText(message, EN, entry), message, 'English must come back unchanged.');
      assert.equal(event.translateEventText(message, null, entry), message, 'No config means English.');
      const translated = event.translateEventText(message, IT, entry);
      assert.equal(JSON.stringify(entry), before, 'Translation changed the event.');
      const type = String(entry.type || 'none');
      const counts = byType.get(type) || { total: 0, translated: 0 };
      counts.total += 1;
      if (translated !== message) counts.translated += 1;
      else missing.push(`${type}: ${message}`);
      byType.set(type, counts);
    }
  });
  const types = [...byType.values()];
  const full = types.filter((counts) => counts.translated === counts.total).length;
  const share = types.length ? full / types.length : 1;
  if (missing.length) console.log(`[test:event-text] untranslated (${missing.length}):\n  ${missing.slice(0, 40).join('\n  ')}`);
  assert(share >= MIN_TYPE_COVERAGE, `Only ${full}/${types.length} event types fully translated.`);
  return { full, types: types.length, messages: seen.size, missing: missing.length };
}

// Cut messages, saga chapters, transition messages, chapter titles and the small helpers.
function checkSpecialTexts(event, config) {
  const long = 'Skarn the Unforgotten of the Seventh Ember Gate, seeks dominion over the hold, rises for '
    + 'Underrealm Depth 4 and the long-forgotten hosts of the Shardbound Heresy beneath the Iron Crown.';
  const cut = long.slice(0, 180);
  const translated = event.translateEventText(cut, IT);
  assert(translated.includes('che brama il dominio sulla rocca'), `cut message not translated: ${translated}`);
  assert.equal(event.translateEventText('Zq'.repeat(100).slice(0, 180), IT), 'Zq'.repeat(100).slice(0, 180));
  const chapter = event.translateEventText('Weather: Rain Then: Merchant arrived', IT);
  assert.equal(chapter, 'Meteo: Pioggia Poi: Arriva il mercante');
  assert.equal(event.translateEventText('Something the game never says', IT), 'Something the game never says');
  assert.equal(event.translateEventText('', IT), '');
  assert.equal(event.translateEventText(undefined, IT), undefined);
  for (const message of config.endgame.transition.messages) {
    assert.notEqual(event.translateTransitionMessage(message, IT), message, `transition message not translated: ${message}`);
    assert.equal(event.translateTransitionMessage(message, EN), message);
  }
  for (const title of ['Settlement Growth', 'Crises', 'Politics', 'Expeditions', 'Heroes', 'Deaths', 'Legacy']) {
    assert.notEqual(event.translateChapterTitle(title, IT), title, `chapter ${title} not translated`);
    assert.equal(event.translateChapterTitle(title, EN), title);
  }
  assert.equal(event.translatePhrase('house_12', IT), 'casa 12');
  assert.equal(event.translatePhrase('Borin Stonefist', IT), 'Borin Stonefist');
  assert.equal(event.formatConsequenceText([{ kind: 'status', metric: 'weather', value: 'rain' }], EN), null);
  assert.equal(event.formatConsequenceText([{ kind: 'status', metric: 'weather', value: 'rain' }], IT), 'meteo: pioggia');
  assert.equal(event.formatConsequenceText([{ kind: 'progress', metric: 'grudge', value: 0.25, unit: 'ratio' }], IT), 'rancore 25%');
}

// Every row of a drawn screen has the same visible width and no placeholder or event key shows.
function checkScreen(text, label) {
  const rows = String(text).split('\n').filter((row, index, all) => index < all.length - 1 || row);
  const width = Array.from(rows[0]).length;
  rows.forEach((row, index) => assert.equal(Array.from(row).length, width, `${label}: row ${index} is ${Array.from(row).length} wide`));
  assert(!/\{[A-Za-z0-9_]+\}|events\.[a-z_]+\./.test(text), `${label}: placeholder or raw key on screen`);
}

// The Event Log, ribbon and transition panel in Italian at every size: rows fit, no RNG, no state change.
function checkPanels(config) {
  for (const [columns, rows] of SIZES) {
    const session = createGameSession(config, buildRuntime(config.display, { columns, rows }), { scenarioId: 'raider_frontier', seed: 7 });
    for (let tick = 0; tick < 2500; tick += 1) advanceGameSession(session);
    const { state, runtime } = session;
    const panelConfig = structuredClone(session.config);
    panelConfig.display.language = 'it';
    panelConfig.display.storyRibbon = { ...(panelConfig.display.storyRibbon || {}), enabled: true };
    const summary = buildCurrentChronicleSnapshot(state).summary;
    const views = {
      ribbon: {},
      eventLog: { eventLog: { open: true, offset: 0, filter: 'all' } },
      drama: { eventLog: { open: true, offset: 3, filter: 'drama' } },
      transition: { transition: { active: true, showPanel: true, phase: 'hold', progress: 1,
        message: config.endgame.transition.messages[1], chronicleSummary: summary, legacySummary: { records: 1, echoes: 1, memorials: 1, nemeses: 1 } } },
    };
    const before = JSON.stringify(state);
    for (const [label, ui] of Object.entries(views)) {
      const view = { ...state, ui: { ...structuredClone(state.ui || {}), ...ui } };
      const frame = withoutRandom(() => stripAnsi(renderFrame(view, panelConfig, runtime, {
        timeControls: { enabled: true, paused: true, pauseReason: 'manual', selectedLabel: '1x' }, menuAvailable: true,
      })));
      checkScreen(frame, `${label} ${columns}x${rows}`);
      if (label === 'transition') assert(frame.includes('NUOVA FRONTIERA'), `${label} ${columns}x${rows}: panel missing`);
      if (label === 'eventLog') assert(/Nascita|Costruzione|Meteo|Unione|Sociale/.test(frame), `${label} ${columns}x${rows}: no Italian event text`);
    }
    assert.equal(JSON.stringify(state), before, `${columns}x${rows}: drawing changed the state`);
  }
}

function main() {
  const config = loadConfig();
  // Load the module with Math.random disabled, so compiling the tables cannot draw either.
  const event = withoutRandom(() => require('../../src/render/event_text'));
  const patterns = withoutRandom(() => checkTemplates(event));
  const { seen } = playGames(config);
  const coverage = checkCoverage(event, seen);
  withoutRandom(() => checkSpecialTexts(event, config));
  checkPanels(config);
  console.log(`[test:event-text] PASS templates(${patterns}) coverage(${coverage.full}/${coverage.types} types, `
    + `${coverage.messages - coverage.missing}/${coverage.messages} messages) english special_texts panels`);
}

main();
