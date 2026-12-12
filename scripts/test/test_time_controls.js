#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { buildObservation } = require('../../src/ai/observation');
const { renderFrame } = require('../../src/render');
const { buildLegendPanel } = require('../../src/render/panels/legend_panel');
const { buildMapInsetLines } = require('../../src/render/panels/map_inset_panel');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { buildKeyBarEdge, resolveKeyBarKeys } = require('../../src/render/panels/key_bar');
const { canShowTip, buildTipPanel } = require('../../src/render/panels/tip_panel');
const { TIPS, getTourSettings, createTour, noteTourKey, tickTour, currentTip } = require('../../src/runtime/onboarding');
const {
  changeSpeedLevel,
  consumeSimulationAdvance,
  createTimeControls,
  getLoopDelayMs,
  getSimulationTicksPerFrame,
  getTimeControlsSnapshot,
  observeStoryFocus,
  queueSingleStep,
  resetTimeControlsForTransition,
  resolveTimeControlsConfig,
  toggleManualPause,
} = require('../../src/runtime/time_controls');

const ROOT = path.resolve(__dirname, '..', '..');

// Fail fast with one focused runtime-control contract message.
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// Remove terminal color sequences before testing visible labels.
function stripAnsi(value) {
  return String(value || '').replace(/\x1b\[[0-9;]*m/g, '');
}

// Validate config resolution, explicit levels, and absolute safety bounds.
function validateTimeControlConfig() {
  const config = loadConfig();
  const settings = resolveTimeControlsConfig(config, 20);
  assert(settings.enabled === true, 'Time controls are unexpectedly disabled by default.');
  assert(settings.defaultLevel === 'normal', 'Default speed level is not normal.');
  assert(
    JSON.stringify(settings.levels.map((entry) => entry.delayMs))
      === JSON.stringify([40, 20, 10, 5, 4, 4, 4]),
    'Default speed levels do not resolve to the expected visible-loop delays.',
  );
  assert(
    JSON.stringify(settings.levels.map((entry) => entry.ticksPerFrame))
      === JSON.stringify([1, 1, 1, 1, 1, 5, 20]),
    'Default speed levels do not resolve to the expected simulation batches.',
  );
  assert(settings.autoProtect.critical.mode === 'slow', 'Critical focus is not auto-slow protected.');
  assert(settings.autoProtect.legendary.mode === 'hold', 'Legendary focus is not auto-hold protected.');

  const hostile = resolveTimeControlsConfig({
    display: {
      tickMs: 20,
      time_controls: {
        min_delay_ms: -10,
        levels: Array.from({ length: 20 }, (_, index) => ({
          id: `level_${index}`,
          label: 'x'.repeat(40),
          delay_multiplier: index === 0 ? 999 : 0,
        })),
        auto_protect: {
          critical: { mode: 'invalid', duration_ms: 999999 },
          legendary: { mode: 'hold', duration_ms: -5 },
        },
      },
    },
  }, 20);
  assert(hostile.levels.length === 8, 'Time-control level hard cap drifted above eight.');
  assert(hostile.levels[0].delayMs === 320, 'Delay multiplier hard cap drifted above sixteen.');
  assert(hostile.levels[1].delayMs === 1, 'Minimum loop delay clamp is not enforced.');
  assert(hostile.levels[0].label.length === 12, 'Speed label bound is not enforced.');
  assert(hostile.autoProtect.critical.mode === 'slow', 'Invalid protection mode did not fall back.');
  assert(hostile.autoProtect.critical.durationMs === 60000, 'Protection duration hard cap drifted.');
  assert(hostile.autoProtect.legendary.durationMs === 0, 'Negative protection duration was not clamped.');
}

// Validate pause, speed, and exactly-one-tick stepping semantics.
function validateManualControlFlow() {
  const controls = createTimeControls(loadConfig(), 20);
  assert(getLoopDelayMs(controls, 0) === 20, 'Normal speed did not use the configured delay.');
  assert(getSimulationTicksPerFrame(controls, 0) === 1, 'Normal speed batched simulation ticks.');
  assert(changeSpeedLevel(controls, 1).id === 'fast', 'Speed-up did not select 2x speed.');
  for (let index = 0; index < 4; index += 1) changeSpeedLevel(controls, 1);
  assert(getTimeControlsSnapshot(controls, 0).selectedLevel === 'warp', 'Maximum speed did not select warp.');
  assert(getLoopDelayMs(controls, 0) === 4, 'Warp speed did not use the configured delay.');
  assert(getSimulationTicksPerFrame(controls, 0) === 20, 'Warp speed did not batch twenty ticks.');
  assert(changeSpeedLevel(controls, -1).id === 'rapid', 'Slow-down did not select 25x speed.');
  assert(getSimulationTicksPerFrame(controls, 0) === 5, 'Rapid speed did not batch five ticks.');
  assert(changeSpeedLevel(controls, 1).id === 'warp', 'Speed-up did not restore warp speed.');

  assert(toggleManualPause(controls) === true, 'Space did not pause the visible simulation.');
  assert(consumeSimulationAdvance(controls, 0) === false, 'Manual pause allowed a simulation tick.');
  changeSpeedLevel(controls, 99);
  changeSpeedLevel(controls, 99);
  assert(getLoopDelayMs(controls, 0) === 20, 'Paused fast mode busy-looped below base tick delay.');
  assert(queueSingleStep(controls) === true, 'Single-step command was not queued.');
  assert(consumeSimulationAdvance(controls, 0) === true, 'Queued single step did not advance once.');
  assert(getSimulationTicksPerFrame(controls, 0) === 1, 'Single-step command retained a batched speed.');
  assert(getTimeControlsSnapshot(controls, 0).pendingStep === true, 'Completed single step is not visible while paused.');
  assert(consumeSimulationAdvance(controls, 0) === false, 'Single-step command advanced more than once.');
  assert(toggleManualPause(controls) === false, 'Space did not resume after single-step pause.');
  assert(consumeSimulationAdvance(controls, 0) === true, 'Resumed simulation remained blocked.');

  changeSpeedLevel(controls, -99);
  changeSpeedLevel(controls, -99);

  queueSingleStep(controls);
  const selectedBeforeTransition = getTimeControlsSnapshot(controls, 0).selectedLevel;
  resetTimeControlsForTransition(controls);
  const snapshot = getTimeControlsSnapshot(controls, 0);
  assert(snapshot.paused === false && snapshot.pendingStep === false, 'Transition reset retained pause/step state.');
  assert(snapshot.selectedLevel === selectedBeforeTransition, 'Transition reset discarded the operator-selected speed.');

  const disabled = createTimeControls({ display: { tickMs: 20, time_controls: { enabled: false } } }, 20);
  assert(toggleManualPause(disabled) === true, 'Disabling extended controls removed legacy Space pause.');
  assert(consumeSimulationAdvance(disabled, 0) === false, 'Legacy pause failed with extended controls disabled.');
  assert(queueSingleStep(disabled) === false, 'Disabled extended controls accepted a single-step command.');
}

// Validate one-shot critical/legendary protection, expiry, and manual precedence.
function validateAutomaticProtectionFlow() {
  const config = loadConfig();
  const controls = createTimeControls(config, 20);
  const critical = { eventId: 'evt:critical', importance: 'critical' };
  const criticalBefore = JSON.stringify(critical);
  assert(observeStoryFocus(controls, critical, 1000) === true, 'Critical focus did not arm auto-slow.');
  assert(JSON.stringify(critical) === criticalBefore, 'Focus observation mutated Director state.');
  assert(getLoopDelayMs(controls, 1000) === 40, 'Critical auto-slow did not select the slow level.');
  assert(getSimulationTicksPerFrame(controls, 1000) === 1, 'Critical auto-slow retained batched ticks.');
  assert(consumeSimulationAdvance(controls, 1000) === true, 'Critical auto-slow blocked simulation ticks.');
  assert(observeStoryFocus(controls, critical, 1500) === false, 'Same focus re-armed automatic protection.');
  assert(getTimeControlsSnapshot(controls, 2799).autoProtection !== null, 'Critical protection expired early.');
  assert(getTimeControlsSnapshot(controls, 2800).autoProtection === null, 'Critical protection did not expire.');
  assert(getLoopDelayMs(controls, 2800) === 20, 'Expired auto-slow did not restore normal speed.');

  assert(observeStoryFocus(controls, { eventId: 'evt:critical:2', importance: 'critical' }, 2900) === true, 'Second critical focus did not auto-slow.');
  assert(toggleManualPause(controls) === true, 'Space during auto-slow did not become a manual pause.');
  assert(getTimeControlsSnapshot(controls, 2901).autoProtection === null, 'Manual pause retained critical auto-slow.');
  assert(toggleManualPause(controls) === false, 'Space did not resume after overriding auto-slow.');

  const legendary = { eventId: 'evt:legendary', importance: 'legendary' };
  assert(observeStoryFocus(controls, legendary, 3000) === true, 'Legendary focus did not arm auto-hold.');
  assert(consumeSimulationAdvance(controls, 3000) === false, 'Legendary auto-hold allowed a tick.');
  assert(getLoopDelayMs(controls, 3000) === 20, 'Legendary auto-hold busy-looped below base tick delay.');
  const held = getTimeControlsSnapshot(controls, 3000);
  assert(held.paused && held.pauseReason === 'auto', 'Auto-hold status is not explicit.');
  assert(toggleManualPause(controls) === false, 'Space did not dismiss auto-hold and resume.');
  assert(consumeSimulationAdvance(controls, 3001) === true, 'Manual resume did not override auto-hold.');
  assert(observeStoryFocus(controls, legendary, 3002) === false, 'Dismissed focus re-triggered auto-hold.');

  observeStoryFocus(controls, { eventId: 'evt:legendary:2', importance: 'legendary' }, 4000);
  queueSingleStep(controls);
  assert(consumeSimulationAdvance(controls, 4000) === true, 'Single step did not override auto-hold.');
  assert(consumeSimulationAdvance(controls, 4000) === false, 'Auto-hold override did not settle into manual pause.');
  assert(getTimeControlsSnapshot(controls, 4000).autoProtection === null, 'Manual step retained auto protection.');

  const majorControls = createTimeControls(config, 20);
  assert(
    observeStoryFocus(majorControls, { eventId: 'evt:major', importance: 'major' }, 0) === false,
    'Major focus incorrectly crossed the default protection threshold.',
  );
}

// Validate operator feedback and keep controller state outside AI observations.
function validatePresentationAndIsolation() {
  const config = loadConfig();
  const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
  const state = createInitialState(config, runtime);
  const observationBefore = JSON.stringify(buildObservation(state, config));
  const controls = createTimeControls(config, 20);
  observeStoryFocus(controls, { eventId: 'evt:visible', importance: 'critical' }, 1000);
  const snapshot = getTimeControlsSnapshot(controls, 1000);
  const snapshotBefore = JSON.stringify(snapshot);
  const frame = stripAnsi(renderFrame(state, config, runtime, { timeControls: snapshot }));
  assert(frame.includes('AUTO:0.5x'), 'Ops Snapshot did not expose active auto-slow status.');
  assert(frame.includes('Legend') && frame.includes('Report'), 'The key bar must point to the legend and the report.');
  assert(!frame.includes('Legend & keys'), 'The dashboard must not repeat the key bar.');
  // The speed and step keys live in the legend's KEYS section, after the symbols.
  const legendState = { ...state, ui: { ...state.ui, legend: { open: true, page: 0 } } };
  const legendPages = buildLegendPanel(legendState, config, runtime).pageCount;
  let legendFrame = '';
  for (let page = 0; page < legendPages; page += 1) {
    legendState.ui.legend.page = page;
    legendFrame += stripAnsi(renderFrame(legendState, config, runtime, { timeControls: snapshot }));
  }
  assert(legendFrame.includes('KEYS') && legendFrame.includes('Slower or faster') && legendFrame.includes('One step while paused'),
    'Legend omitted the speed/step keys.');
  assert(JSON.stringify(snapshot) === snapshotBefore, 'Renderer mutated the time-control snapshot.');
  assert(
    JSON.stringify(buildObservation(state, config)) === observationBefore,
    'Presentation timing changed the PPO observation contract.',
  );

  for (const columns of [120, 90, 72]) {
    const sizedRuntime = buildRuntime(config.display, { columns, rows: 40 });
    const sizedState = createInitialState(config, sizedRuntime);
    const sizedFrame = stripAnsi(renderFrame(sizedState, config, sizedRuntime, { timeControls: snapshot }));
    assert(sizedFrame.includes('AUTO:0.5x'), `Auto-slow status disappeared at ${columns} columns.`);
  }

  const holdFrame = stripAnsi(renderFrame(state, config, runtime, {
    timeControls: {
      ...snapshot,
      paused: true,
      pauseReason: 'auto',
      autoProtection: { eventId: 'evt:hold', importance: 'legendary', mode: 'hold', remainingMs: 2000 },
    },
  }));
  assert(holdFrame.includes('HOLD'), 'Ops Snapshot did not expose legendary auto-hold status.');
  const pausedFrame = stripAnsi(renderFrame(state, config, runtime, {
    timeControls: { ...snapshot, paused: true, pauseReason: 'manual', autoProtection: null },
  }));
  assert(pausedFrame.includes('PAUSE'), 'Ops Snapshot did not expose manual pause status.');

  const appSource = fs.readFileSync(path.join(ROOT, 'src', 'runtime', 'game_app.js'), 'utf8');
  assert(appSource.includes('consumeSimulationAdvance(timeControls'), 'Terminal loop bypasses time controls.');
  assert(appSource.includes('getSimulationTicksPerFrame(timeControls'), 'Terminal loop bypasses batched speed levels.');
  assert(appSource.includes("char === '['") && appSource.includes("char === ']'") && appSource.includes("char === '.'"), 'Terminal input wiring is incomplete.');
  assert(!/\blet paused\b/.test(appSource), 'Legacy pause state still competes with the controller.');

  for (const relativePath of ['ai_server.js', 'scripts/bench/headless_benchmark.js']) {
    const source = fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
    assert(!source.includes('runtime/time_controls'), `${relativePath} imports presentation timing.`);
  }
}

// The inset's vital counters: output against need only once measured, hungry/sick/avoidable-death
// counts from the state, a status that names the trouble, and no state writes or RNG draws.
function validateInsetVitals() {
  const config = loadConfig();
  const session = createGameSession(config, buildRuntime(config.display, { columns: 120, rows: 40 }), { seed: 7 });
  advanceGameSession(session);
  const state = session.state;
  const text = () => buildMapInsetLines(state, session.config, 36, 6, null, {}).lines.map((line) => line.text);
  const originalRandom = Math.random;
  Math.random = () => { throw new Error('Inset rendering consumed simulation RNG'); };
  try {
    const before = JSON.stringify(state);
    const fresh = text();
    assert(JSON.stringify(state) === before, 'Inset rendering mutated the state.');
    assert(fresh.some((line) => line.startsWith('Food --  Water --')), 'Unmeasured output must read as --, not 0%.');
    assert(fresh.some((line) => line.includes('All is well')), 'A fresh colony must not raise an alarm.');
    assert(!fresh.some((line) => /Morale|━/.test(line)), 'The inset must not draw the old bars.');
    state.tick = Number(state.production.windowTicks);
    state.production.needPerTick = { food: 1, water: 1 };
    state.production.supplyPerTick = { food: 1.12, water: 0.5 };
    state.production.sufficiency = { food: 1.12, water: 0.5 };
    state.dwarves.slice(0, Math.ceil(state.dwarves.length / 2)).forEach((dwarf) => { dwarf.needs.thirst = 0.9; });
    state.dwarves[0].sick = { until: state.tick + 100 };
    state.deathsByCause = { starvation: 2, oldAge: 5 };
    const stressed = text();
    const hungry = Math.ceil(state.dwarves.length / 2);
    assert(stressed.some((line) => line.startsWith('Food 112%  Water 50%')), `Output counters wrong: ${stressed.join(' | ')}`);
    assert(stressed.some((line) => line.startsWith(`Hungry ${hungry}  Sick 1  Avoidable deaths 2`)), `People counters wrong: ${stressed.join(' | ')}`);
    assert(stressed.some((line) => line.includes('Danger: hunger')), `Status must name the worst trouble: ${stressed.join(' | ')}`);
  } finally { Math.random = originalRandom; }
}

// The key bar fills the frame's bottom edge exactly, names the keys of the open panel or the map, shows
// PAUSED while paused, falls back to [key] marks without colours, and never touches the state or RNG.
function validateKeyBar() {
  const config = loadConfig();
  const session = createGameSession(config, buildRuntime(config.display, { columns: 120, rows: 40 }), { seed: 7 });
  const state = session.state;
  const frame = { horizontal: '═', bottomLeft: '╚', bottomRight: '╝' };
  const colors = { enabled: true, reset: '\x1b[0m', map: { frame: '\x1b[33m', menu_key: '\x1b[1m', menu_key_background: '\x1b[44m', menu_muted: '\x1b[2m', alert_warning: '\x1b[31m' } };
  const originalRandom = Math.random;
  Math.random = () => { throw new Error('Key bar consumed simulation RNG'); };
  try {
    const before = JSON.stringify(state);
    for (const width of [12, 40, 78, 118, 200]) {
      for (const paused of [false, true]) {
        const edge = stripAnsi(buildKeyBarEdge(state, config, width, frame, colors, { timeControls: { paused }, menuAvailable: true }));
        assert(Array.from(edge).length === width + 2, `Key bar must fill the edge exactly at width ${width}.`);
        assert(edge.startsWith('╚') && edge.endsWith('╝'), 'Key bar must keep the frame corners.');
        if (width >= 78) assert(edge.includes(paused ? 'Resume' : 'Pause') && edge.includes('Report'), `Map keys missing: ${edge}`);
        if (width >= 40) assert(edge.includes('PAUSED') === paused, 'PAUSED shows only while paused.');
      }
    }
    assert(JSON.stringify(state) === before, 'Key bar rendering mutated the state.');
    state.ui.telemetryPanel = { open: true, page: 0 };
    assert(resolveKeyBarKeys(state, {}).some(([key, label]) => key === 'h' && label === 'Close'), 'An open report offers its own keys.');
    state.ui.telemetryPanel.open = false;
    assert(!resolveKeyBarKeys(state, { menuAvailable: false }).some(([key]) => key === 'Esc'), 'Esc is offered only when the menu exists.');
    const plain = buildKeyBarEdge(state, config, 118, frame, { enabled: false }, {});
    assert(!plain.includes('\x1b') && plain.includes('[h] Report'), `Without colours keys read as [key]: ${plain}`);
    const off = structuredClone(config);
    off.display.key_bar.enabled = false;
    assert(stripAnsi(buildKeyBarEdge(state, off, 50, frame, colors, {})) === `╚${'═'.repeat(50)}╝`, 'A disabled key bar leaves the plain edge.');
  } finally { Math.random = originalRandom; }
}

// The first-game tour: the suggested key or Tab moves it on, time counts only while the tip is visible,
// it ends after the last tip, and the tip panel shows only with no other panel open.
function validateTour() {
  const config = loadConfig();
  const settings = getTourSettings(config);
  assert(settings.enabled === true && settings.secondsPerTip > 0, 'Tips must be on by default with a positive time per tip.');
  const tour = createTour(settings);
  assert(currentTip(tour).index === 0, 'The tour starts at the welcome tip.');
  assert(noteTourKey(tour, 'x') === false && tour.index === 0, 'Other keys leave the tip in place.');
  assert(noteTourKey(tour, '\t') === true && tour.index === 1, 'Tab skips a tip and is consumed.');
  assert(noteTourKey(tour, 'h') === false && tour.index === 2, 'The suggested key moves the tour on without being consumed.');
  tickTour(tour, 0, true);
  tickTour(tour, settings.secondsPerTip * 1000 * 5, false);
  assert(tour.index === 2, 'Time with the tip hidden does not count.');
  tickTour(tour, settings.secondsPerTip * 1000 * 5 + settings.secondsPerTip * 1000, true);
  assert(tour.index === 3, 'A visible tip moves on when its time is up.');
  while (!tour.done) noteTourKey(tour, '\t');
  assert(currentTip(tour) === null && tour.index === TIPS.length, 'The tour ends after the last tip.');
  const state = { ui: { telemetryPanel: { open: false } } };
  assert(canShowTip(state), 'A tip shows over the bare map.');
  state.ui.telemetryPanel.open = true;
  assert(!canShowTip(state), 'A tip hides while a panel is open.');
  for (const [index, tip] of TIPS.entries()) {
    const panel = buildTipPanel({ ...tip, index, count: TIPS.length }, { gridWidth: 118, gridHeight: 38 });
    assert(panel && panel.x + panel.width <= 118 && panel.lines.length === panel.height, `Tip ${index + 1} must fit the map.`);
    const rows = panel.lines.map((line) => line.text.replace('[Tab] next tip', ''));
    assert(!rows.some((row) => /\[[A-Za-z]+\]/.test(row)), `Tip ${index + 1} must draw its keys as keycaps: ${rows.join(' | ')}`);
  }
  assert(buildTipPanel({ ...TIPS[0], index: 0, count: TIPS.length }, { gridWidth: 30, gridHeight: 8 }) === null, 'No tip on a tiny map.');
}

// Execute the dedicated E4.3 runtime-control gate.
// The weather's clock (`weatherMs`) is the wall clock until the first pause and stops while the game is paused
// (manually or by a story hold), so rain and snow freeze with the game; the frame drawn while paused stays the
// same, and running frames move again from where they stopped.
function validateWeatherClock() {
  const config = loadConfig();
  const controls = createTimeControls(config, 20);
  assert(getTimeControlsSnapshot(controls, 1000).weatherMs === 1000, 'The weather clock differs from the wall clock before a pause.');
  assert(getTimeControlsSnapshot(controls, 1500).weatherMs === 1500, 'The weather clock did not run with the game.');
  toggleManualPause(controls);
  assert(getTimeControlsSnapshot(controls, 2000).weatherMs === 1500, 'The weather clock ran during a manual pause.');
  assert(getTimeControlsSnapshot(controls, 9000).weatherMs === 1500, 'The weather clock ran during a long pause.');
  toggleManualPause(controls);
  assert(getTimeControlsSnapshot(controls, 9500).weatherMs === 2000, 'The weather clock did not resume where it stopped.');
  assert(observeStoryFocus(controls, { eventId: 'evt:legend:clock', importance: 'legendary' }, 9500) === true, 'Legendary focus did not hold.');
  assert(getTimeControlsSnapshot(controls, 10000).weatherMs === 2000, 'The weather clock ran during a story hold.');

  // Both weather styles: particles (glyphs, compared without colours) and the atmosphere (colour only: clouds
  // drifting and rain rings on the water, compared with colours).
  for (const style of ['particles', 'atmosphere']) {
    const world = loadConfig();
    world.display.terrain.seed = 222;
    world.display.weather_effects.enabled = true;
    world.display.weather_effects.style = style;
    world.display.map_animations.enabled = false;
    if (world.display.day_night) world.display.day_night.enabled = false;
    const runtime = buildRuntime({ width: 80, height: 24 });
    const state = createInitialState(world, runtime);
    state.weather = { ...(state.weather || {}), type: 'rain' };
    const frames = createTimeControls(world, 20);
    const look = style === 'particles' ? stripAnsi : (frame) => frame;
    const draw = (nowMs) => look(renderFrame(state, world, runtime, { timeControls: getTimeControlsSnapshot(frames, nowMs), animationMs: nowMs }));
    const running = draw(1000);
    assert(draw(1700) !== running, `Rain did not move while the game ran (${style}).`);
    toggleManualPause(frames);
    const paused = draw(2000);
    assert(draw(2600) === paused && draw(5000) === paused, `Rain kept moving while the game was paused (${style}).`);
    toggleManualPause(frames);
    assert(draw(5600) !== paused, `Rain did not move again after the pause (${style}).`);
  }
}

function main() {
  if (process.argv.length > 2) throw new Error('Usage: node scripts/test/test_time_controls.js');
  validateTimeControlConfig();
  validateManualControlFlow();
  validateAutomaticProtectionFlow();
  validatePresentationAndIsolation();
  validateInsetVitals();
  validateKeyBar();
  validateTour();
  validateWeatherClock();
  console.log('[test:time-controls] PASS config levels pause speed step critical_slow legendary_hold expiry manual_override inset_status inset_vitals key_bar tour weather_clock ai_isolation headless_isolation');
}

main();
