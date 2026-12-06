#!/usr/bin/env node
'use strict';

// Contracts for the plain-language telemetry panel ([h]): bounded rendering on every page and
// terminal size, read-only behaviour (no RNG, no simulation-state writes), verdict rules,
// config-driven thresholds, the player-language header and calendar, colour-blind marks and palette, the tab bar, clamped scrolling of long pages, bounded trend history and
// lossless word wrapping.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { getStockpileTarget } = require('../../src/simulation/economy/resources');
const { buildTelemetryPanel, getTelemetryPanelPageCount, moveTelemetryPanelScroll } = require('../../src/telemetry/telemetry_panel');
const { resolveKeyBarKeys } = require('../../src/render/panels/key_bar');
const { collectColonyFacts, assessColony, buildColonyReport } = require('../../src/telemetry/colony_report');
const { buildDiagnosis } = require('../../src/telemetry/report_diagnosis');
const { ageName, ageShort, seasonLabel, nextRenown } = require('../../src/telemetry/calendar');
const { STATUS_COLOR, STATUS_MARK } = require('../../src/telemetry/report_dashboard');
const { getColorConfig } = require('../../src/render/colors');
const { buildLegendPanel } = require('../../src/render/panels/legend_panel');
const { wrapLine } = require('../../src/render/format');
const { visibleLength } = require('../../src/utils');

const clone = (value) => JSON.parse(JSON.stringify(value));
const PAGE_IDS = ['status', 'economy', 'people', 'frontier'];

// Run a short seeded colony and sample telemetry history like the interactive renderer.
function buildColony(config, ticks) {
  let seed = 4242;
  const originalRandom = Math.random;
  Math.random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  try {
    const runtime = buildRuntime(config.display, { columns: 160, rows: 48 });
    const state = createInitialState(config, runtime);
    state.ui = state.ui || {};
    state.ui.telemetryPanel = { open: false, page: 0 };
    for (let tick = 0; tick < ticks; tick += 1) {
      stepState(state, config, runtime, {});
      if (tick % 10 === 0) {
        buildTelemetryPanel(state, config, runtime);
      }
    }
    return state;
  } finally {
    Math.random = originalRandom;
  }
}

// Strip render-only state so simulation state can be compared before and after rendering.
function simulationSnapshot(state) {
  const { renderState, ui, ...rest } = state;
  return JSON.stringify(rest);
}

// Every page renders inside the panel at every size, with valid spans, no RNG and no state writes.
function validateBoundedReadOnlyRendering(state, config) {
  assert.equal(getTelemetryPanelPageCount(), 5, 'expected Overview, Economy, People, Frontier and Technical pages');
  const originalRandom = Math.random;
  Math.random = () => { throw new Error('telemetry rendering consumed simulation RNG'); };
  try {
    for (const [gridWidth, gridHeight] of [[198, 53], [140, 44], [100, 38], [72, 24]]) {
      for (let page = 0; page < getTelemetryPanelPageCount(); page += 1) {
        state.ui.telemetryPanel = { open: true, page };
        const before = simulationSnapshot(state);
        const panel = buildTelemetryPanel(state, config, { gridWidth, gridHeight });
        assert.equal(simulationSnapshot(state), before, 'rendering must not mutate simulation state');
        assert(panel, `page ${page} did not render at ${gridWidth}x${gridHeight}`);
        assert.equal(panel.lines.length, panel.height, 'panel height mismatch');
        assert(panel.x >= 0 && panel.x + panel.width <= gridWidth, 'panel exceeds grid width');
        assert(panel.y >= 0 && panel.y + panel.height <= gridHeight, 'panel exceeds grid height');
        for (const line of panel.lines) {
          assert.equal(visibleLength(line.text), panel.width, `line width mismatch on page ${page}`);
          for (const span of line.spans || []) {
            assert(span.start >= 0 && span.end <= line.text.length && span.start < span.end, 'span out of bounds');
          }
        }
        const text = panel.lines.map((line) => line.text).join('\n');
        assert(/(▲ ALL WELL|▼ SLIPPING|! IN TROUBLE)/.test(text), 'overall verdict missing');
        assert(!/\b(GOOD|WATCH|BAD)\b/.test(text), `page ${page} still shows word badges instead of marks`);
        assert(!/undefined|NaN|;\./.test(text), `page ${page} rendered undefined/NaN or broken punctuation`);
      }
    }
  } finally {
    Math.random = originalRandom;
    state.ui.telemetryPanel = { open: false, page: 0 };
  }
}

// Food and water are judged against need and months in store (not old-game stock targets); an empty
// store or an active raid turns the verdict BAD and leads the attention list; thresholds come from config.
function validateVerdictRules(state, config) {
  const healthy = clone(state);
  const facts = collectColonyFacts(healthy, config, {});
  assert(facts.vitals.measured, 'the 1500-tick colony should have a measured production year');
  for (const id of ['food', 'water']) {
    healthy.stockpile[id] = Math.ceil(facts.vitals[`${id}NeedPerMonth`] * 24);
  }
  healthy.production.sufficiency = { food: 1.5, water: 1.5 };
  healthy.raid = { ...(healthy.raid || {}), active: false };
  const healthyAssessment = assessColony(collectColonyFacts(healthy, config, {}), config);
  const food = healthyAssessment.vitals.find((row) => row.label === 'Food');
  assert.equal(food.status, 'good', 'food at 150% of need with two years stored should be GOOD');
  assert(/of need, .* in store/.test(food.value), `food value should read output and store: ${food.value}`);
  assert(!/[;,]\.$/.test(food.note), 'notes must end cleanly');

  const starving = clone(healthy);
  starving.stockpile.food = 0;
  starving.stockpile.provisions = 0; // v2: provisions are food in store
  const starvingAssessment = assessColony(collectColonyFacts(starving, config, {}), config);
  assert.equal(starvingAssessment.overall, 'bad', 'an empty food store should make the colony BAD');
  assert.equal(starvingAssessment.attention[0].status, 'bad', 'BAD items must come first');
  assert(starvingAssessment.attention[0].text.startsWith('Food'), 'food shortage should lead the attention list');

  const short = clone(healthy);
  short.production.sufficiency.water = 0.5;
  const water = assessColony(collectColonyFacts(short, config, {}), config).vitals.find((row) => row.label === 'Water');
  assert.equal(water.status, 'watch', 'water output below need with a full store should be WATCH');

  const raided = clone(healthy);
  raided.raid = { ...(raided.raid || {}), active: true, ticksRemaining: 30 };
  const safety = assessColony(collectColonyFacts(raided, config, {}), config).vitals.find((row) => row.label === 'Safety');
  assert.equal(safety.status, 'bad', 'an active raid should make Safety BAD');

  const strict = clone(config);
  strict.display.telemetry_panel.status_thresholds = {
    ...(strict.display.telemetry_panel.status_thresholds || {}),
    store_bad_months: 1000,
    store_watch_months: 1000,
  };
  const strictFood = assessColony(collectColonyFacts(healthy, strict, {}), strict).vitals.find((row) => row.label === 'Food');
  assert.equal(strictFood.status, 'bad', 'config status_thresholds must override default store thresholds');

  for (const pageId of PAGE_IDS) {
    const report = buildColonyReport(pageId, healthy, config, {});
    assert(report.blocks.length > 0, `${pageId} page has no blocks`);
    for (const block of report.blocks) {
      for (const row of block.rows || []) {
        assert(['good', 'watch', 'bad', 'info'].includes(row.status), `invalid status on ${pageId}`);
        assert(typeof row.label === 'string' && row.label.length > 0, `row without label on ${pageId}`);
      }
    }
  }
}

// Overview: tiles and the diagnosis (forces and next year) render together, in two columns on a wide panel
// and stacked on a narrow one; the diagnosis names the worst trouble with its evidence, and the prognosis
// uses the elders' omen, never the hidden next-year climate.
function validateOverview(state, config) {
  const runtime = { gridWidth: 140, gridHeight: 44 };
  const pageText = (subject, page) => {
    subject.ui.telemetryPanel = { open: true, page };
    return buildTelemetryPanel(subject, config, runtime).lines.map((line) => line.text).join('\n');
  };
  const subject = clone(state);
  const overview = pageText(subject, 0);
  for (const title of ['FOOD', 'WATER', 'PEOPLE', 'HEALTH', 'THREATS', 'SOCIETY', 'WHAT PULLS IT DOWN', 'WHAT HOLDS IT UP', 'NEXT YEAR']) {
    assert(overview.includes(title), `overview misses ${title}`);
  }
  assert(/[▁▂▃▄▅▆▇█]{4}/.test(overview), 'overview tiles should draw sparklines from the trend history');
  assert(/WHAT PULLS IT DOWN +│ WHAT HOLDS IT UP/.test(overview), 'a wide overview puts the forces in two columns');
  const narrow = clone(state);
  narrow.ui.telemetryPanel = { open: true, page: 0 };
  const narrowText = buildTelemetryPanel(narrow, config, { gridWidth: 72, gridHeight: 60 }).lines.map((line) => line.text).join('\n');
  assert(narrowText.includes('WHAT PULLS IT DOWN') && !narrowText.includes(' │ WHAT HOLDS'), 'a narrow overview stacks the diagnosis');

  const short = clone(state);
  short.production.sufficiency.water = 0.4;
  const facts = collectColonyFacts(short, config, {});
  const diagnosis = buildDiagnosis(facts, assessColony(facts, config));
  const water = diagnosis.down.find((item) => item.text.startsWith('water output'));
  assert(water && water.text.includes('40%') && water.evidence.includes('well'), 'short water should be diagnosed with its sources and wells');
  assert(!diagnosis.up.some((item) => item.text.startsWith('water output')), 'a short supply cannot also hold the colony up');

  if (short.climate && short.climate.next) {
    const before = JSON.stringify(buildDiagnosis(facts, assessColony(facts, config)).prognosis);
    const hidden = clone(short);
    hidden.climate.next = { index: 0.1, drought: true, harshWinter: true };
    const hiddenFacts = collectColonyFacts(hidden, config, {});
    assert.equal(JSON.stringify(buildDiagnosis(hiddenFacts, assessColony(hiddenFacts, config)).prognosis), before,
      'the prognosis must not read the hidden next-year climate');
  }
}

// Trend history is sampled on a fixed interval and bounded by history_points.
function validateHistoryBounds(state, config) {
  const history = state.renderState && state.renderState.telemetryReportHistory;
  const settings = config.display.telemetry_panel.dashboard;
  assert(Array.isArray(history) && history.length >= 2, 'trend history was not sampled');
  for (const key of ['foodNeed', 'waterNeed', 'foodMonths', 'hungryShare', 'sickShare', 'avoidableDeaths', 'population']) {
    assert(key in history[history.length - 1], `trend samples should record ${key}`);
  }
  assert(history.length <= settings.history_points, 'trend history exceeded history_points');
  for (let index = 1; index < history.length; index += 1) {
    assert(history[index].tick - history[index - 1].tick >= settings.snapshot_interval_ticks, 'history sampled too often');
  }
}

// Word wrapping keeps every character of the original text.
function validateLosslessWrap() {
  const samples = [
    'Critically low: dwarves may starve; down 23 pts in a year.',
    'Quick health check. GOOD = fine, WATCH = slipping, BAD = act now.',
    'averyveryverylongtokenwithoutspaces then words',
  ];
  for (const sample of samples) {
    for (const width of [8, 12, 19, 30]) {
      const rows = wrapLine(sample, width);
      assert(rows.every((row) => visibleLength(row) <= width), `wrapped row wider than ${width}`);
      assert.equal(rows.join(' ').replace(/\s+/g, ''), sample.replace(/\s+/g, ''), `wrap lost characters at width ${width}`);
    }
  }
}

// Tab bar names every page and marks the open one; a page taller than the panel scrolls, clamped to its
// end, with a scrollbar and a scroll hint, and scrolling writes only the panel's UI state.
function validateTabsAndScroll(state, config) {
  const subject = clone(state);
  const runtime = { gridWidth: 80, gridHeight: 24 };
  for (let page = 0; page < getTelemetryPanelPageCount(); page += 1) {
    subject.ui.telemetryPanel = { open: true, page, scroll: 0 };
    const panel = buildTelemetryPanel(subject, config, runtime);
    const tabs = panel.lines[1];
    for (const name of ['Overview', 'Economy', 'People', 'Frontier', 'Technical']) {
      assert(tabs.text.includes(` ${name} `), `tab bar misses ${name}`);
    }
    const selected = (tabs.spans || []).filter((span) => span.colorKey === 'menu_selected');
    assert.equal(selected.length, 1, 'exactly one tab is selected');
    assert(tabs.text.slice(selected[0].start, selected[0].end).trim().length > 0, 'the selected tab has a name');
  }
  subject.ui.telemetryPanel = { open: true, page: 1, scroll: 0 };
  const before = simulationSnapshot(subject);
  const top = buildTelemetryPanel(subject, config, runtime);
  assert(top.maxScroll > 0, 'the Economy page should scroll on an 80x24 terminal');
  assert(!top.lines.some((line) => line.kind === 'hint'), 'the report leaves its keys to the key bar');
  assert(resolveKeyBarKeys(subject, { reportScrolls: true }).some(([, label]) => label === 'Scroll'), 'the key bar offers scrolling on a long page');
  assert(!resolveKeyBarKeys(subject, { reportScrolls: false }).some(([, label]) => label === 'Scroll'), 'the key bar offers scrolling only when the page scrolls');
  assert(top.lines.some((line) => line.text.includes('┃')), 'a scrolling page draws a scrollbar thumb');
  assert.equal(moveTelemetryPanelScroll(subject, config, runtime, -5), true);
  assert.equal(subject.ui.telemetryPanel.scroll, 0, 'scrolling stops at the top');
  for (let step = 0; step < top.maxScroll + 20; step += 1) moveTelemetryPanelScroll(subject, config, runtime, 1);
  assert.equal(subject.ui.telemetryPanel.scroll, top.maxScroll, 'scrolling stops at the end');
  const bottom = buildTelemetryPanel(subject, config, runtime);
  assert.notEqual(bottom.lines.map((line) => line.text).join('\n'), top.lines.map((line) => line.text).join('\n'), 'scrolling moves the page');
  assert.equal(simulationSnapshot(subject), before, 'scrolling writes only UI state');
  subject.ui.telemetryPanel.open = false;
  assert.equal(moveTelemetryPanelScroll(subject, config, runtime, 1), false, 'a closed report leaves the arrows to the map');
  subject.ui.telemetryPanel = { open: true, page: 0, scroll: 7 };
  assert.equal(buildTelemetryPanel(subject, config, { gridWidth: 160, gridHeight: 60 }).maxScroll, 0, 'the Overview fits the panel');
}

// The header names time and standing in the player's words (season part, Age, prestige rank) and fits the
// panel; the clock numbers it leaves out (tick, closed cycles, prestige points) are on the Technical page.
function validatePlayerHeader(state, config) {
  assert.equal(ageName(0), 'First Age');
  assert.equal(ageName(2), 'Third Age');
  assert.equal(ageName(20), 'Age 21');
  assert.equal(ageShort(0), 'Age 1');
  assert.equal(seasonLabel({ name: 'winter', duration: 90, tickInSeason: 5 }), 'Early winter');
  assert.equal(seasonLabel({ name: 'winter', duration: 90, tickInSeason: 45 }), 'Mid-winter');
  assert.equal(seasonLabel({ name: 'winter', duration: 90, tickInSeason: 89 }), 'Late winter');
  assert.equal(seasonLabel({ name: 'spring' }), 'Spring');
  const tiers = { prestige: { tiers: [{ name: 'Unproven', min: 0 }, { name: 'Stonebound', min: 250 }] } };
  assert.deepEqual(nextRenown(100, tiers), { name: 'Stonebound', min: 250 });
  assert.equal(nextRenown(300, tiers), null);

  const report = buildColonyReport('status', state, config, {});
  assert(/^Year \d+ · (Early |Mid-|Late )?\w+ · \w+ Age · Prestige: /.test(report.header), `player header: ${report.header}`);
  assert(!/tick|cycle/i.test(report.header), 'the header leaves ticks and cycles to the Technical page');
  const subject = clone(state);
  for (const width of [40, 60, 80, 120, 200]) {
    subject.ui.telemetryPanel = { open: true, page: 0, scroll: 0 };
    const header = buildTelemetryPanel(subject, config, { gridWidth: width, gridHeight: 30 }).lines[2].text;
    assert(/Y(ear )?\d+ · /.test(header), `header keeps the date at width ${width}: ${header}`);
    assert(!header.includes('…'), `header picks a form that fits at width ${width}: ${header}`);
  }
  subject.ui.telemetryPanel = { open: true, page: 4, scroll: 0 };
  const technical = buildTelemetryPanel(subject, config, { gridWidth: 160, gridHeight: 60 }).lines.map((line) => line.text).join('\n');
  assert(technical.includes('COLONY CLOCK'), 'the Technical page opens with the colony clock');
  assert(technical.includes(`Tick ${report.facts.tick} `), 'the colony clock shows the tick');
  assert(/\d+ cycles completed/.test(technical), 'the colony clock shows the closed cycles');
  assert(/Prestige \d+ \(/.test(technical), 'the colony clock shows the prestige points');
}

// sRGB escape "38;2;r;g;b" to OKLab after a colour-vision-deficiency simulation (Machado 2009, severity 1).
const CVD = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
function seenOklab(code, matrix) {
  const match = /38;2;(\d+);(\d+);(\d+)m/.exec(String(code));
  assert(match, `24-bit colour expected: ${JSON.stringify(code)}`);
  const linear = match.slice(1, 4).map((value) => {
    const c = Number(value) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = matrix.map((row) => Math.min(1, Math.max(0, row[0] * linear[0] + row[1] * linear[1] + row[2] * linear[2])));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const q = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * q,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * q,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * q];
}

// Every status reads without colour: good, watch, bad and info have four different marks, the verdict and
// the legend's MARKS section use them; the colour-blind palette (an option, off by default) replaces the
// status colours and keeps them apart in OKLab under protanopia, deuteranopia and tritanopia.
function validateColorBlindMarks(state, config) {
  const marks = ['good', 'watch', 'bad', 'info'].map((status) => STATUS_MARK[status]);
  assert.equal(new Set(marks).size, 4, `status marks must differ by shape: ${marks.join(' ')}`);
  for (const mark of marks) assert.equal([...mark].length, 1, `status mark ${mark} is one cell`);
  const mapGlyphs = new Set();
  (function walk(value) {
    if (typeof value === 'string') mapGlyphs.add(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  })(config.symbols);
  for (const status of ['good', 'watch', 'bad']) {
    assert(!mapGlyphs.has(STATUS_MARK[status]), `status mark ${STATUS_MARK[status]} must not also be a map symbol`);
  }
  const subject = clone(state);
  subject.ui.telemetryPanel = { open: true, page: 0, scroll: 0 };
  const header = buildTelemetryPanel(subject, config, { gridWidth: 120, gridHeight: 40 }).lines[2].text;
  assert(new RegExp(`(${STATUS_MARK.good} ALL WELL|${STATUS_MARK.watch} SLIPPING|${STATUS_MARK.bad} IN TROUBLE)`).test(header), `verdict carries its mark: ${header}`);

  subject.ui.legend = { open: true, page: 0 };
  const legendConfig = clone(config);
  legendConfig.display.legend_panel = { ...(legendConfig.display.legend_panel || {}), height: 400, width: 80 };
  const legend = buildLegendPanel(subject, legendConfig, { gridWidth: 120, gridHeight: 400 });
  const legendText = legend.lines.map((line) => (typeof line === 'string' ? line : line.text || '')).join('\n');
  assert(legendText.includes('MARKS'), 'the legend explains the status marks');
  for (const mark of marks) assert(legendText.includes(`${mark} `), `the legend shows mark ${mark}`);

  const option = (config.startup.options || []).find((entry) => entry.path === 'display.colorblind.enabled');
  assert(option, 'the Options screen offers the colour-blind palette');
  assert.equal(config.display.colorblind.enabled, false, 'the colour-blind palette is off by default');
  const plain = getColorConfig(config).map;
  const palette = clone(config);
  palette.display.colorblind.enabled = true;
  const swapped = getColorConfig(palette).map;
  // The active theme may carry its own colour-blind status colours; otherwise the shared palette applies.
  const theme = (config.display.themes || {})[config.display.theme] || {};
  const expected = theme.colorblind || config.display.colorblind.map;
  for (const status of ['good', 'watch', 'bad']) {
    const key = STATUS_COLOR[status];
    assert.equal(swapped[key], expected[key], `the palette sets ${key}`);
  }
  assert.equal(swapped.menu_text, plain.menu_text, 'the palette touches only the status colours');
  // Every theme's palette (and the shared one) keeps the statuses apart for every kind of colour blindness.
  const palettes = [config.display.colorblind.map,
    ...Object.values(config.display.themes || {}).map((entry) => entry && entry.colorblind).filter(Boolean)];
  for (const [name, matrix] of Object.entries(CVD)) for (const statusColours of palettes) {
    const seen = ['good', 'watch', 'bad'].map((status) => seenOklab(statusColours[STATUS_COLOR[status]], matrix));
    for (let i = 0; i < seen.length; i += 1) {
      for (let j = i + 1; j < seen.length; j += 1) {
        const distance = Math.hypot(...seen[i].map((value, axis) => value - seen[j][axis]));
        assert(distance >= 0.15, `colour-blind palette: statuses ${i} and ${j} too close for ${name} (${distance.toFixed(3)})`);
      }
    }
  }
}

function main() {
  const config = loadConfig();
  const state = buildColony(config, 1500);
  validateBoundedReadOnlyRendering(state, config);
  validateVerdictRules(state, config);
  validateOverview(state, config);
  validatePlayerHeader(state, config);
  validateColorBlindMarks(state, config);
  validateTabsAndScroll(state, config);
  validateHistoryBounds(state, config);
  validateLosslessWrap();
  console.log('[test:telemetry-report] PASS bounded_pages read_only no_rng verdict_rules config_thresholds overview_diagnosis player_header colorblind_marks tabs_scroll history_bounds lossless_wrap');
}

main();
