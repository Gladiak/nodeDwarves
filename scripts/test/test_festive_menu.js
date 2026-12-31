#!/usr/bin/env node
'use strict';

// The start menu's festive dress (`startup.menu.festive`, `src/render/festive_menu.js`): the calendar (8 December to
// 6 January over New Year, the countdown, nothing outside it or with the option off), the greetings in every language,
// the frames (the screen's own size, the ordinary menu untouched on an ordinary day, names, houses and menu rows never
// covered, still without a clock, plain without colours, classic glyphs every terminal shows, no Math.random) and the
// menu itself (its clock given by the caller, midnight, the option, cell-by-cell animation equal to a full redraw).

const assert = require('assert/strict');
const { EventEmitter } = require('events');
const baseConfig = require('../../config.json');
const { renderStartMenu } = require('../../src/render/start_menu');
const { festiveMoment } = require('../../src/render/festive_menu');
const { showStartMenu } = require('../../src/runtime/start_menu');
const { applyGlyphSet } = require('../../src/session/glyph_set');
const { t, availableLanguages } = require('../../src/i18n');

const strip = (text) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const CLASSIC = new Set([...'•☼¡∙·_*/\\^|│▀']);
const SIZES = [[132, 42], [80, 23], [60, 20], [40, 16], [24, 12], [200, 60]];
const DAYS = [[2026, 11, 8], [2026, 11, 23], [2026, 11, 25], [2026, 11, 31], [2027, 0, 1], [2027, 0, 6]];

// A config with the language, glyph set and other choices of a case.
function configFor({ language = 'en', glyphs = 'extended', theme, colors = true } = {}) {
  const config = structuredClone(baseConfig);
  config.display.language = language;
  config.display.glyph_set = glyphs;
  if (theme) config.display.theme = theme;
  config.display.colors.enabled = colors;
  return applyGlyphSet(config);
}

// The home screen's model with a day's moment.
function homeModel(config, date, frame = 7) {
  return { screen: 'main', title: 'A MOUNTAIN AWAITS', selected: 0, version: 'v1.0.0', frame, keys: [['Enter', 'confirm']],
    items: ['Continue', 'New colony', 'Options', 'Quit'].map((label) => ({ label, detail: 'A line about it.' })),
    festive: date ? festiveMoment(config, new Date(...date)) : null };
}

// Run a render and fail if it touched the game's randomness.
function withoutRandom(run) {
  const native = Math.random;
  Math.random = () => { throw new Error('the festive menu used Math.random'); };
  try { return run(); } finally { Math.random = native; }
}

// Every day of two seasons (one with a leap year ahead) has its moment, and no other day of the year has one.
function calendarContracts() {
  for (const year of [2026, 2027]) {
    let days = 0;
    for (let day = 0; day < 366; day += 1) {
      const date = new Date(year, 6, 1 + day, 12);
      const [month, number] = [date.getMonth() + 1, date.getDate()];
      const inside = (month === 12 && number >= 8) || (month === 1 && number <= 6);
      const moment = festiveMoment(baseConfig, date);
      assert.equal(Boolean(moment), inside, `${date.toDateString()}`);
      if (!moment) continue;
      assert.equal(moment.day, days, 'days since the season began');
      if (month === 12 && number <= 25) assert.equal(moment.count, 25 - number, 'days left to Christmas');
      days += 1;
    }
    assert.equal(days, 30);
  }
  const id = (...date) => (festiveMoment(baseConfig, new Date(...date)) || {}).id;
  assert.equal(id(2026, 11, 8, 0, 0, 0), 'wait'); assert.equal(id(2026, 11, 7, 23, 59, 59), undefined);
  assert.equal(id(2026, 11, 23), 'eve'); assert.equal(id(2026, 11, 24), 'christmas');
  assert.equal(id(2026, 11, 31, 23, 59), 'year_end'); assert.equal(id(2027, 0, 1), 'new_year');
  assert.equal(id(2027, 0, 6, 23, 59), 'epiphany'); assert.equal(id(2027, 0, 7), undefined);
  const off = structuredClone(baseConfig); off.startup.menu.festive.enabled = false;
  assert.equal(festiveMoment(off, new Date(2026, 11, 25)), null, 'off, no moment');
  assert.equal(festiveMoment(baseConfig, new Date(NaN)), null);
  assert.equal(festiveMoment({}, new Date(2026, 11, 25)), null);
}

// Every moment greets in every language, whole on the smallest usual terminal.
function greetingContracts() {
  for (const language of availableLanguages()) {
    const config = configFor({ language });
    for (const { id, from } of config.startup.menu.festive.moments) {
      const [month, day] = from.split('-').map(Number);
      const model = homeModel(config, [month === 12 ? 2026 : 2027, month - 1, day]);
      const wish = t(config, `menu.festive.${id}.wish`, { count: model.festive.count });
      const text = `${t(config, `menu.festive.${id}.lead`)} · ${wish}`;
      assert(!/[{}]|menu\.festive/.test(text), `${language}: ${text}`);
      const frame = strip(renderStartMenu(model, 80, 23, config));
      assert(frame.includes(text), `${language}: ${id} is not whole at 80 columns`);
      assert(!frame.includes(t(config, 'menu.tagline')), 'the greeting takes the tagline\'s place');
    }
  }
}

// The frames: their size, what they keep, when they stand still.
function frameContracts() {
  const plainConfig = configFor();
  const offConfig = configFor(); offConfig.startup.menu.festive.enabled = false;
  const ordinary = renderStartMenu(homeModel(plainConfig, null), 132, 42, plainConfig);
  assert.equal(renderStartMenu(homeModel(plainConfig, [2027, 0, 7]), 132, 42, plainConfig), ordinary, 'the day after is an ordinary day');
  assert.equal(renderStartMenu({ ...homeModel(offConfig, null), festive: festiveMoment(plainConfig, new Date(2026, 11, 25)) }, 132, 42, offConfig),
    ordinary, 'switched off, nothing of it is drawn');
  const landmarks = /COPPERHEARTH|OLD STONEGATE|IRONMERE|THE LOWER HALLS|\+---\+---\+|THE WORLD OF NODEDWARVES|A MOUNTAIN AWAITS|► Continue|New colony|Options|Quit/g;
  const variants = [{}, { language: 'it', glyphs: 'classic', theme: 'forge_default' }, { colors: false }];
  for (const variant of variants) {
    const config = configFor(variant);
    for (const [width, height] of SIZES) {
      const before = strip(renderStartMenu(homeModel(config, null), width, height, config)).split('\n');
      for (const date of DAYS) {
        for (const frame of width === 132 ? Array.from({ length: 20 }, (_, index) => index) : [0, 9]) {
          const out = {};
          const text = withoutRandom(() => renderStartMenu(homeModel(config, date, frame), width, height, config, out));
          const label = `${JSON.stringify(variant)} ${width}x${height} ${date} frame ${frame}`;
          const rows = strip(text).split('\n');
          assert.equal(rows.length, height, label);
          rows.forEach((row) => assert.equal(Array.from(row).length, width, label));
          assert(out.lines.every(({ cells }) => cells.length === width && cells.every((cell) => Array.from(strip(cell)).length === 1)), label);
          before.forEach((row, y) => { for (const found of row.matchAll(landmarks)) {
            assert.equal(rows[y].slice(found.index, found.index + found[0].length), found[0], `${label}: ${found[0]} covered`);
          } });
          if (variant.colors === false) assert(!text.includes('\x1b'), `${label}: escapes without colours`);
          if (variant.glyphs === 'classic') {
            const old = new Set(before.join(''));
            const winter = new Set(Object.values(config.display.terrain.symbols).join(''));
            for (const char of rows.join('')) {
              assert(old.has(char) || CLASSIC.has(char) || winter.has(char) || /[A-ZÈ0-9’]/.test(char), `${label}: ${char} is not a classic glyph`);
            }
          }
        }
      }
    }
  }
  const at = (date, frame, config = plainConfig) => renderStartMenu(homeModel(config, date, frame), 132, 42, config);
  assert.equal(at([2026, 11, 25], 5), at([2026, 11, 25], 5), 'the same frame, the same picture');
  assert.notEqual(at([2026, 11, 25], 5), at([2026, 11, 25], 6), 'the snow falls');
  assert.equal(at([2026, 11, 31], null), at([2026, 11, 31], null));
  const still = configFor(); still.startup.menu.animations.enabled = false;
  assert.equal(at([2026, 11, 31], 5, still), at([2026, 11, 31], 9, still), 'animations off, nothing moves');
  // One more fire every three days of the wait, all of them by the eve; the star from the 24th; coal on Epiphany.
  const fires = (date) => strip(at(date, 0)).split('').filter((char) => char === '¡').length;
  assert.deepEqual([[2026, 11, 8], [2026, 11, 11], [2026, 11, 23], [2026, 11, 25]].map((date) => fires(date) - fires([2026, 11, 8])), [0, 1, 5, 5]);
  const { star } = plainConfig.startup.menu.festive.symbols.extended;
  assert(!at([2026, 11, 23], 0).includes(star) && at([2026, 11, 24], 0).includes(star) && !at([2027, 0, 6], 0).includes(star));
}

// A fake terminal that keeps what each cell shows.
function fakeTerminal(columns, rows) {
  const input = Object.assign(new EventEmitter(), { isTTY: true, setEncoding() {}, setRawMode() {}, resume() {} });
  const screen = Array.from({ length: rows }, () => Array(columns).fill(' '));
  const sizes = [];
  const output = Object.assign(new EventEmitter(), { columns, rows, write(text) {
    sizes.push(text.length);
    let x = 0; let y = 0;
    for (const [, move, style, line, char] of text.matchAll(/\x1b\[([0-9;]*H)|(\x1b\[[0-9;?]*[A-Za-z])|(\n)|([\s\S])/gu)) {
      if (move !== undefined) { const [row, column] = move.slice(0, -1).split(';').map(Number); y = (row || 1) - 1; x = (column || 1) - 1; }
      else if (line) { y += 1; x = 0; } else if (char && screen[y]) { screen[y][x] = char; x += 1; }
      else assert(style !== undefined || !char, 'unexpected output');
    }
  } });
  return { input, output, sizes, text: () => screen.map((row) => row.join('')).join('\n') };
}

// The menu on a clock of its own: the ordinary one without a clock, the day's one with it, across midnight, the option.
async function menuContracts() {
  const config = configFor();
  config.startup.menu.animations.frame_ms = 60;
  const settings = { enabled: false, directory: '/nonexistent' };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const plain = fakeTerminal(132, 43);
  const first = showStartMenu(config, settings, { input: plain.input, output: plain.output, previews: false });
  assert(plain.text().includes(t(config, 'menu.tagline')), 'without a clock the menu is the ordinary one');
  plain.input.emit('data', 'q'); await first;
  const term = fakeTerminal(132, 43);
  let clock = new Date(2026, 11, 31, 23, 59, 59);
  const done = showStartMenu(config, settings, { input: term.input, output: term.output, previews: false, now: () => clock });
  assert(term.text().includes(t(config, 'menu.festive.year_end.wish')));
  const full = Math.max(...term.sizes);
  const drawn = term.sizes.length;
  await wait(700);
  const steps = term.sizes.slice(drawn);
  assert(steps.length >= 4 && Math.max(...steps) < full / 4, `an animation frame writes only what changed (${Math.max(...steps)} of ${full})`);
  const animated = term.text();
  term.output.emit('resize');
  assert.equal(term.text(), animated, 'the cells written one by one are the full frame');
  clock = new Date(2027, 0, 1, 0, 0, 1);
  await wait(200);
  assert(term.text().includes(t(config, 'menu.festive.new_year.wish')), 'the greeting changes at midnight');
  // The option switches it off at once, in the menu that is open.
  term.input.emit('data', 'o');
  const { options } = config.startup;
  term.input.emit('data', '\x1b[B'.repeat(options.findIndex((entry) => entry.id === 'seasonal_decor')) + '\x1b[C');
  term.input.emit('data', '\x1b[D');
  term.input.emit('data', '\x1b[C');
  term.input.emit('data', '\x1b');
  await wait(300);
  assert(term.text().includes(t(config, 'menu.tagline')), 'switched off, the ordinary menu is back');
  term.input.emit('data', 'q');
  await done;
}

(async () => {
  calendarContracts();
  greetingContracts();
  frameContracts();
  await menuContracts();
  console.log('Festive menu contracts passed.');
})().catch((error) => { console.error(error); process.exit(1); });
