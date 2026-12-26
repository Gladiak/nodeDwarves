#!/usr/bin/env node
'use strict';

// The lode Age end (LODE.md, `endgame.trigger` "lode") and the mines' places that grow with their level (BALANCE.md
// B1, `structures.mine.minersPerLevel`, `maxPerVillage`), all off by default. Off: a game keeps no lode, its mines
// hold `minersPerMine` places and at most `maxCount` mines. The books: only weighed ore counts, stone never, never
// above the reserve, each unit booked once under its source. On a seeded game with the lode and the council's mining
// rule: the books add up, the mines are worked while the stone in store is at its target, and the Age ends once the
// end share is worked out; the same seed mines the same ore.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { beforeStruggle } = require('./before_struggle');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const lode = require('../../src/simulation/economy/lode');
const { assignMineJobs } = require('../../src/simulation/economy/jobs');
const { getStockpileRatio } = require('../../src/simulation/economy/resources');
const { regenLayerNodes, getUnderrealmEconomyConfig } = require('../../src/simulation/conflict/underrealm');
const { buildColonyReport, buildHistorySample } = require('../../src/telemetry/colony_report');
const { buildTelemetryPanel } = require('../../src/telemetry/telemetry_panel');
const { resolveYearTicks } = require('../../src/telemetry/vitals');
const { buildMapInsetLines } = require('../../src/render/panels/map_inset_panel');
const { lensTranslator, structureInfo } = require('../../src/render/lens/lens_text');
const { translateEventText } = require('../../src/render/event_text');
const { buildV2Features } = require('../../src/ai/observation_v2');
const { computeOutcomeSignals, computeOutcomeReward, lodeGain } = require('../../src/ai/outcome_reward');

const RAW = /(lens|report|hud)\.[a-z_]+\.|\{[a-z_0-9]+\}/;

const SEED = 101;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The game's config, with the lode and the mining rule on when `on`.
function gameConfig(on, reserve = 1e9) {
  const config = beforeStruggle(loadConfig());
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  if (on) {
    config.endgame.trigger = 'lode';
    config.endgame.lode.reserve = reserve;
    config.workPlan.lodeMining.enabled = true;
  } else {
    // The game of 3.7.0: the artifacts end the Age, no mining rule, B1 off.
    config.endgame.trigger = 'artifacts';
    config.workPlan.lodeMining.enabled = false;
    config.structures.mine.minersPerLevel = 0;
    config.structures.mine.maxPerVillage = 0;
    config.underrealm.economy.veins.miner_pace = 0;
  }
  return config;
}

function play(config, ticks, onTick) {
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try {
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const state = createInitialState(config, runtime);
    for (let t = 1; t <= ticks; t += 1) {
      stepState(state, config, runtime, null);
      if (onTick && onTick(state, t) === false) break;
    }
    return state;
  } finally {
    Math.random = original;
  }
}

function checkDefaults() {
  const config = loadConfig();
  // The layered lode with B1 ends the Age by default (E225).
  assert.equal(config.endgame.trigger, 'lode', 'the lode ends the Age by default');
  assert.equal(lode.lodeActive(config), true, 'the lode is on by default');
  assert.ok(config.endgame.lode.reserve > 0 && config.endgame.lode.surfaceShare < 1, 'a calibrated reserve split by layer');
  assert.equal(config.workPlan.lodeMining.enabled, true, 'the mining rule is on by default');
  assert.ok(config.structures.mine.minersPerLevel > 0 && config.structures.mine.maxPerVillage > 0, 'B1 on by default');
  assert.ok(config.underrealm.economy.veins.miner_pace > 0, 'B1 below ground on by default');
  assert.equal(lode.lodeActive(gameConfig(false)), false, 'the artifacts mode keeps no lode');
  const off = { endgame: { ...config.endgame, enabled: false, trigger: 'lode', lode: { ...config.endgame.lode, reserve: 10 } } };
  assert.equal(lode.lodeActive(off), false, 'no lode while the endgame is off');
}

function checkBooks() {
  const config = gameConfig(true, 100);
  const state = { stockpile: {} };
  assert.equal(lode.addOre(state, config, 'stone', 50, 'surface'), 0, 'stone is not ore');
  assert.equal(state.lode, undefined, 'nothing booked, no state');
  assert.equal(lode.addOre(state, config, 'iron', 10, 'surface'), 10, 'iron at weight 1');
  assert.equal(lode.addOre(state, config, 'mithril', 2, 'deep'), 10, 'mithril at its weight');
  assert.equal(lode.addOre(state, config, 'iron', -5, 'deep'), 0, 'nothing negative');
  assert.equal(lode.addOre(state, config, 'iron', 500, 'deep'), 80, 'never above the reserve');
  assert.equal(state.lode.extracted, 100);
  assert.deepEqual(state.lode.bySource, { surface: 10, deep: 90 });
  assert.equal(lode.lodeShare(state), 1);
  assert.equal(lode.lodeWorkedOut(state, config), true);
  const offState = { stockpile: {} };
  assert.equal(lode.addOre(offState, gameConfig(false), 'iron', 10, 'surface'), 0, 'off books nothing');
  assert.equal(offState.lode, undefined, 'and writes no state');
  const snapshot = lode.oreSnapshot({ stockpile: { iron: 3, stone: 9 } }, config);
  assert.equal(snapshot.stone, undefined, 'the snapshot holds the weighed resources only');
  assert.equal(snapshot.iron, 3);
}

// The lode split by layer: the surface veins hold their share, then the surface mines bring up stone only.
function checkLayers() {
  const config = gameConfig(true, 100);
  assert.equal(config.endgame.lode.surfaceShare, 0.5, 'split in half by default (E225)');
  config.endgame.lode.surfaceShare = 0.3;
  const state = { stockpile: {} };
  assert.equal(lode.surfaceVeinsDry(state, config), false, 'the surface veins start full');
  assert.equal(lode.addOre(state, config, 'iron', 50, 'surface'), 30, 'the surface gives its share only');
  assert.equal(lode.surfaceVeinsDry(state, config), true, 'then its veins are dry');
  assert.equal(lode.addOre(state, config, 'iron', 5, 'surface'), 0, 'no more ore from the surface');
  assert.equal(lode.addOre(state, config, 'iron', 50, 'deep'), 50, 'the deep floors carry the rest');
  assert.deepEqual(lode.surfaceOutput(state, config, { stone: 2, iron: 1, mithril: 1 }), { stone: 2 }, 'stone only once dry');
  const fresh = { stockpile: {} };
  assert.deepEqual(lode.surfaceOutput(fresh, config, { stone: 2, iron: 1 }), { stone: 2, iron: 1 }, 'ore while the veins hold');
  assert.equal(lode.surfaceVeinsDry(state, gameConfig(true, 100)), false, 'never dry without a split');
}

// B1 below ground: a vein's face refills faster with every miner on its floor (`veins.miner_pace`, off at 0).
function checkVeinPace() {
  const refill = (pace, miners) => {
    const config = loadConfig();
    config.underrealm.economy.veins.miner_pace = pace;
    const economy = getUnderrealmEconomyConfig(config);
    const node = { resource: 'iron', capacity: 50, remaining: 0, reserve: 300, richness: 1 };
    const layer = { depth: 2, economy: { nodes: [node], lastWorkedTick: 0 } };
    const state = { tick: economy.nodeRegenInterval, underrealm: { crew: { rolesByDepth: { 2: { miner: miners } } } } };
    regenLayerNodes(state, layer, economy);
    return node.remaining;
  };
  assert.equal(loadConfig().underrealm.economy.veins.miner_pace, 0.1, '0.1 a miner by default (E225)');
  assert.equal(refill(0, 20), refill(0, 0), 'off: the miners do not change the refill');
  assert.ok(refill(0.1, 20) > refill(0.1, 0), 'on: more miners, a faster refill');
  assert.equal(refill(0.1, 0), refill(0, 0), 'on with no miner: as off');
}

function checkMinePlaces() {
  const config = loadConfig();
  const mine = { id: 'm1', type: 'mine', level: 5, x: 1, y: 1 };
  const dwarves = () => Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, job: null }));
  const run = (perLevel) => {
    const cfg = { ...config, structures: { ...config.structures, mine: { ...config.structures.mine, minersPerLevel: perLevel } } };
    const state = { structures: [mine], jobs: [], jobCounter: 0 };
    assignMineJobs(state, cfg, dwarves(), { enabled: false }, false);
    return state.jobs.length;
  };
  assert.equal(run(0), config.structures.mine.minersPerMine, 'off: minersPerMine places');
  assert.equal(run(0.5), config.structures.mine.minersPerMine + 2, 'level 5 at 0.5 a level: two more places');
}

function checkOff() {
  const config = gameConfig(false);
  const state = play(config, 3000);
  assert.equal(state.lode, undefined, 'no lode state with the switch off');
  const mines = state.structures.filter((s) => s.type === 'mine').length;
  assert.ok(mines <= config.structures.mine.maxCount, 'no more mines than maxCount');
}

function checkOn() {
  const config = gameConfig(true);
  let minedAtTarget = 0;
  const state = play(config, 6000, (s) => {
    if (s.lode) {
      const sum = Object.values(s.lode.bySource).reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(sum - s.lode.extracted) < 1e-6, 'the sources add up to the lode');
      assert.ok(s.lode.extracted <= s.lode.reserve, 'never above the reserve');
    }
    if (getStockpileRatio(s, config, 'stone') >= 1 && s.jobs.some((job) => job.type === 'mine')) minedAtTarget += 1;
  });
  assert.ok(state.lode && state.lode.extracted > 0, 'ore booked');
  assert.ok(state.lode.bySource.surface > 0, 'the surface mines feed the lode');
  assert.ok(minedAtTarget > 0, 'the mines are worked with the stone at its target');
  const again = play(gameConfig(true), 6000);
  assert.equal(again.lode.extracted, state.lode.extracted, 'the same seed mines the same ore');

  // A small lode ends the Age once its end share is worked out.
  const small = gameConfig(true, 200);
  let endedAt = null;
  let shareBefore = 0;
  let books = null;
  const notices = new Set();
  play(small, 12000, (s, t) => {
    for (const event of s.eventLog || []) if (/^endgame\.lode_/.test(event.type)) notices.add(event.type);
    if (Number(s.cycleStats && s.cycleStats.count || 0) > 0) { endedAt = t; return false; }
    shareBefore = lode.lodeShare(s);
    books = s.lode || null;
    return true;
  });
  assert.ok(endedAt !== null, 'the Age ends with the lode');
  assert.ok(notices.has('endgame.lode_surface_dry'), 'the Event Log tells when the surface veins run dry');
  assert.ok(notices.has('endgame.lode_worked_out'), 'and when the lode is worked out');
  // The trigger reads the books after the tick's mining, and the reset drops them from the state; the books object
  // held from the tick before is the one the last tick's mining wrote to (`addOre` books in place), so it holds the
  // share the trigger read. The Age ends on the tick the share crosses the end share: not before (the last tick's
  // books reach it) and not after (the tick before stood below it). One tick's ore can be a whole heavy unit
  // (mithril weighs 5, 2.5% of this small lode), so the crossing is checked exactly rather than within a margin.
  const endShare = small.endgame.lode.endShare;
  assert.ok(books && books.reserve === 200, 'the books of the ended Age are held');
  const shareAtEnd = lode.lodeShare({ lode: books });
  assert.ok(shareAtEnd >= endShare && shareAtEnd > shareBefore, `and only once the end share is worked out (${shareAtEnd} at the end)`);
  assert.ok(shareBefore < endShare, `on the tick it is worked out, not later (${shareBefore} the tick before)`);
}

// What the player sees: the dashboard's lode, the Colony Report's row, the lens on a mine and the two notices, in
// English and Italian, with no raw key; nothing without the lode.
function checkView() {
  const config = gameConfig(true, 5000);
  const state = play(config, 5000);
  const view = lode.lodeView(state, config);
  assert.ok(view && view.progress > 0 && view.surfaceCap > 0, 'the view reads the books');
  assert.equal(lode.lodeView(state, gameConfig(false)), null, 'no view without the lode');
  const mine = state.structures.find((structure) => structure.type === 'mine');
  assert.ok(mine, 'a mine stands');
  for (const language of ['en', 'it']) {
    const lang = { ...config, display: { ...config.display, language } };
    const tr = lensTranslator(lang);
    const inset = JSON.stringify(buildMapInsetLines(state, lang, 38, 6, null).lines);
    assert.ok(inset.includes(tr('hud.inset.lode', { pct: Math.floor(100 * view.progress) })), `the dashboard in ${language} shows the lode: ${inset}`);
    // The Colony Report panel: the Overview's lode tile and the Frontier page's lode card, with the time left at
    // the pace of the trend samples (two samples a year apart, 1,000 units mined between them).
    const yearTicks = resolveYearTicks(lang);
    const now = buildHistorySample(state, lang);
    assert.equal(now.lodeExtracted, view.extracted, 'the trend samples carry the ore worked out');
    state.renderState = { telemetryReportHistory: [{ ...now, tick: now.tick - yearTicks, lodeExtracted: view.extracted - 1000 }, now] };
    const target = view.reserve * config.endgame.lode.endShare;
    const years = Math.round((target - view.extracted) / 1000);
    const runtime = buildRuntime({ ...lang.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const pageText = (page) => {
      state.ui = { ...(state.ui || {}), telemetryPanel: { open: true, page, scroll: 0 } };
      return buildTelemetryPanel(state, lang, runtime).lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n');
    };
    const overview = pageText(0);
    const span = tr('report.lode.years', { count: years });
    assert.ok(overview.includes(tr('report.tiles.lode')) && overview.includes(span), `the Overview in ${language} shows the lode tile and the time left`);
    assert.ok(overview.includes(tr('report.diagnosis.lode_end', { span })), `next year in ${language} tells the Age's end`);
    const frontier = pageText(3);
    for (const row of ['lode', 'lode_surface', 'lode_deep', 'lode_pace', 'lode_end']) {
      assert.ok(frontier.includes(tr(`report.rows.${row}`)), `the Frontier page in ${language} has its ${row} row`);
    }
    assert.ok(!/report\.[a-z_]+\.|\{[a-z]+\}/.test(overview + frontier), `the report panel in ${language} has no raw key`);
    state.renderState = { telemetryReportHistory: [] };
    assert.ok(pageText(0).includes(tr('report.tiles.lode_pace_unknown')), `without samples the tile in ${language} says the pace is not measured`);
    state.ui.telemetryPanel.open = false;
    const report = JSON.stringify(buildColonyReport('status', state, lang));
    assert.ok(report.includes(tr('report.rows.lode')), `the report in ${language} has its lode row`);
    assert.ok(!/report\.(rows|progress)\./.test(report), `the report in ${language} has no raw key`);
    const lens = JSON.stringify(structureInfo(mine, state, lang, tr));
    assert.ok(lens.includes(tr('lens.detail.lode')) && !RAW.test(lens), `the lens in ${language} shows the lode on a mine: ${lens}`);
    for (const message of [
      'The lode: the surface veins ran dry after 2500 weighed ore; the miners must follow it below',
      "Endgame: the mountain's lode was worked out (90% of its ore, 4500 weighed); the colony moves on",
    ]) {
      const text = translateEventText(message, lang);
      assert.ok(language === 'en' ? text === message : text !== message && /2500|4500/.test(text), `the notice in ${language}: ${text}`);
    }
  }
}

// The lode for the AI (E239): the observation's lode features read the books (in [0, 1], 0 without the lode), and the
// reward's lode term pays the way to the Age's end exactly once: over a game that ends its Age, the steps' gains add up
// to one whole Age plus the new Age's progress, and the Age-end bonus is paid once, at the end.
function checkAiSignals() {
  const config = gameConfig(true, 200);
  config.ai.reward.lode = 100;
  config.ai.reward.ageEnd = 50;
  let previous = null;
  let gained = 0;
  let lodePaid = 0;
  let bonus = 0;
  let endedAt = null;
  let last = null;
  play(config, 12000, (s, t) => {
    const signals = computeOutcomeSignals(s, config);
    const features = buildV2Features(s, config);
    for (const name of ['lodeProgress', 'lodeSurfaceLeft', 'lodeDeepShare']) {
      assert.ok(features[name] >= 0 && features[name] <= 1, `${name} in [0, 1]`);
    }
    assert.equal(features.lodeProgress, signals.lodeProgress, 'the observation and the reward read the same progress');
    if (previous) {
      const step = computeOutcomeReward(previous, signals, config);
      gained += lodeGain(previous, signals);
      lodePaid += step.terms.lode;
      bonus += step.terms.ageEnd;
      if (step.terms.ageEnd) assert.equal(endedAt, null, 'the Age-end bonus is paid once');
      if (step.terms.ageEnd) endedAt = t;
    }
    previous = signals;
    last = signals;
    return endedAt === null || t < endedAt + 300;
  });
  assert.ok(endedAt !== null, 'the small lode ends the Age');
  assert.ok(Math.abs(gained - (1 + last.lodeProgress)) < 1e-9, `the lode term paid ${gained} of the way, not one Age plus the new one's ${last.lodeProgress}`);
  assert.ok(Math.abs(lodePaid - 100 * gained) < 1e-6 && bonus === 50, 'the weights scale the terms');
  const off = gameConfig(false);
  const state = play(off, 200);
  const features = buildV2Features(state, off);
  assert.deepEqual([features.lodeProgress, features.lodeSurfaceLeft, features.lodeDeepShare], [0, 0, 0], 'no lode features without the lode');
  const signals = computeOutcomeSignals(state, off);
  assert.deepEqual([computeOutcomeReward(signals, signals, loadConfig()).terms.lode, loadConfig().ai.reward.lode >= 0], [0, true]);
}

// What the spare builders raise first under the lode (`workPlan.lodeMining.upgrades`, E233): `mines` puts the mines
// first, `advance` the armory and the mithril forge (the gear of the floors' champion fights) while the ruins are
// unfinished; the same seeded game, played both ways.
function checkUpgradeOrder() {
  const highest = (state, type) => Math.max(0, ...state.structures.filter((s) => s.type === type).map((s) => Number(s.level || 1)));
  const played = {};
  for (const order of ['mines', 'advance']) {
    const config = gameConfig(true);
    config.workPlan.lodeMining.upgrades = order;
    const state = play(config, 7000);
    played[order] = { armory: highest(state, 'armory') + highest(state, 'mithril_forge'), mine: highest(state, 'mine') };
  }
  assert.equal(loadConfig().workPlan.lodeMining.upgrades, 'mines', 'the mines first by default until measured');
  assert.ok(played.advance.armory >= played.mines.armory, `the advance order raises the armory and the forge at least as soon: ${JSON.stringify(played)}`);
  assert.ok(played.mines.mine > played.advance.mine, `the mines order raises the mines higher, the advance order leaves them for the gear: ${JSON.stringify(played)}`);
}

const checks = [checkDefaults, checkBooks, checkLayers, checkVeinPace, checkMinePlaces, checkOff, checkOn, checkView, checkAiSignals, checkUpgradeOrder];
for (const check of checks) {
  const started = Date.now();
  check();
  console.log(`ok ${check.name} (${Date.now() - started} ms)`);
}
console.log('lode contracts passed');
