'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { loadConfig } = require('./src/config');
const { buildRuntime, getTerminalSize, setupResizeHandler } = require('./src/runtime');
const { fitStateToGrid } = require('./src/state');
const { createGameSession, advanceGameSession } = require('./src/game_session');
const { withSessionRandom } = require('./src/session_random');
const { getSaveSettings, saveGame, loadGame, listSavedGames } = require('./src/persistence');
const { showStartMenu } = require('./src/runtime/start_menu');
const { getMenuOptions, getPreferencesPath, readPreferences, writePreferences, applyPreferences, withPreferences, displayChoices, refreshPresentation } = require('./src/preferences');
const { getTourSettings, createTour, noteTourKey, tickTour, currentTip } = require('./src/runtime/onboarding');
const { canShowTip } = require('./src/render/tip_panel');
const { renderFrame } = require('./src/render');
const { moveLegendPage } = require('./src/render/legend_panel');
const {
  getLensSettings, createLens, openLens, closeLens, moveLens, lensGoHome, cycleLensTarget, toggleLensFollow, syncLens,
  toggleLensDetail, setLensTheme, lensTargetOfEvent, dwarvesAt, lensCellAllowed, nearestAllowedCell,
} = require('./src/render/lens');
const { startItem, cycleDetailItem, detailDwarfId } = require('./src/render/lens_detail');
const { viewDepth } = require('./src/render/lens_panel');
const { eventLogEntryAt } = require('./src/render/event_log_panel');
const { listGuildItems, guildNeighbour, guildDetailMaxScroll } = require('./src/render/guild_panel');
const { getTelemetryPanelPageCount, moveTelemetryPanelScroll } = require('./src/telemetry/telemetry_panel');
const { clearScreen, moveCursorHome, hideCursor, showCursor, enterAlternateScreen, leaveAlternateScreen } = require('./src/terminal');
const { loadPolicy } = require('./src/ai_policy');
const { getSpawnOrderedIds } = require('./src/dwarf_lore');
const { shouldTriggerEndgameReset, runEndgameReset } = require('./src/simulation/endgame');
const { exportChronicle } = require('./src/chronicle_export');
const { t } = require('./src/i18n');
const { buildCurrentChronicleSnapshot } = require('./src/simulation/chronicle');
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
  setManualPause,
  toggleManualPause,
} = require('./src/runtime/time_controls');
const {
  emitEndgameTransitionStarted,
  emitEndgameTransitionCompleted,
} = require('./src/simulation/endgame_events');

let session = null;
let config;
let runtime;
let state;
let tickMs;
let maxTicks;
let timeControls;
let saveSettings;
let lastSaveAdvance = 0;
let lastSaveAtMs = 0;
let saveFailure = '';
let shuttingDown = false;
let running = true;
let fileConfig;
let preferencesPath = null;
let loopTimer = null;
let inputListener = null;
let removeResizeHandler = null;
let menuConfirmUntilMs = 0;
const MENU_CONFIRM_MS = 3000;
// First-game tour (startup.tips): app state only, never saved with a colony.
let tour = null;
// The lens ([x]): app state only, never part of the game state or a save.
let lens = createLens();
let tourSeen = false;
const EVENT_LOG_FILTERS = ['all', 'drama'];

const DEFAULT_ENDGAME_MESSAGES = [
  'With relics secured, the halls grow quiet. A new caravan departs to found a distant hold.',
  'The forge embers fade, yet the clan marches on. A fresh settlement rises beyond the rim.',
  'Songs are packed and banners lifted. The dwarves set forth to carve a new home in stone.',
  'When the last rune is sealed, a new road opens. The colony journeys toward another mountain.',
  'The ancient cycle turns once more. A new outpost is sworn beneath a far-off peak.',
];

process.on('SIGINT', () => {
  running = false;
  shutdown();
});
process.on('SIGTERM', () => {
  running = false;
  shutdown();
});
// Whatever ends the process, the player's console comes back as it was before launch.
process.on('exit', () => leaveAlternateScreen());

main().catch((error) => {
  running = false;
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdin.pause();
  leaveAlternateScreen();
  showCursor();
  process.stderr.write(`\nNodeDwarves: ${error.message}\n`);
  process.exitCode = 1;
});

// Select a colony before world generation; loaded geometry and config remain authoritative.
async function main() {
  const options = parseStartupOptions(process.argv.slice(2));
  if (options.help) {
    process.stdout.write('NodeDwarves\n  --new [--scenario ID] [--seed N]\n  --resume | --load FILE\n  --config FILE | --ai FILE\nWithout flags: ASCII colony menu (interactive terminals).\n');
    return;
  }
  fileConfig = loadConfig(options.configPath);
  if (process.stdin.isTTY) enterAlternateScreen();
  // Player options (start menu) only touch display, save and menu settings, never gameplay.
  preferencesPath = getPreferencesPath(fileConfig, getSaveSettings(fileConfig));
  const baseConfig = withPreferences(fileConfig, readPreferences(preferencesPath));
  saveSettings = getSaveSettings(baseConfig);
  let choice;
  if (options.loadPath) choice = { loaded: loadGame(options.loadPath, saveSettings) };
  else if (options.resume) {
    const latest = listSavedGames(saveSettings).find((slot) => !slot.error);
    if (!latest) throw new Error('No compatible saved colony. Use --new to found one.');
    choice = { loaded: loadGame(latest.filePath, saveSettings) };
  } else if (options.newGame || !isMenuAvailable(baseConfig)) {
    choice = { scenarioId: options.scenarioId || 'free', seed: options.seed };
  } else choice = await showStartMenu(baseConfig, saveSettings, { preferencesPath });
  startSession(choice);
}

// The start menu needs an interactive terminal and may be switched off in config.json.
function isMenuAvailable(baseConfig) {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && baseConfig.startup?.enabled !== false);
}

// Build or resume the chosen colony with the player's current options, then start the frame loop.
function startSession(choice) {
  if (!choice) { shutdown(); return; }
  const preferences = readPreferences(preferencesPath);
  const baseConfig = withPreferences(fileConfig, preferences);
  const tourSettings = getTourSettings(baseConfig);
  if (!tour && !tourSeen && tourSettings.enabled && isMenuAvailable(fileConfig)) tour = createTour(tourSettings);
  saveSettings = getSaveSettings(baseConfig);
  if (choice.loaded) {
    session = choice.loaded.session;
    // A loaded colony keeps its own config; its palettes and map effects come from the current config and
    // its display options follow the player's current choice (an option never chosen takes the default).
    refreshPresentation(session.config, fileConfig);
    applyPreferences(session.config, displayChoices(fileConfig, preferences), getMenuOptions(fileConfig), ['display.']);
  } else {
    const policyPath = resolvePolicyPath(baseConfig);
    const policy = policyPath ? loadPolicy(policyPath) : null;
    if (policyPath && !policy) {
      throw new Error(`No policy at ${policyPath}. Train a v2 policy with npm run ai:train:recipe and promote it`
        + ' with npm run ai:promote (STRATEGY.md T5).');
    }
    session = createGameSession(baseConfig, buildRuntime(baseConfig.display, getTerminalSize(baseConfig.display)), {
      scenarioId: choice.scenarioId,
      seed: choice.seed,
      policy,
    });
  }
  config = session.config;
  runtime = session.runtime;
  state = session.state;
  tickMs = Number(config.display.tickMs || 200);
  maxTicks = Number(config.simulation.maxTicks || 0);
  timeControls = restorePresentation(session.presentation, config, tickMs);
  lastSaveAdvance = session.controller.advances;
  lastSaveAtMs = Date.now();
  menuConfirmUntilMs = 0;
  lens = createLens();
  removeResizeHandler = setupResizeHandler(config.display, () => {
    if (!isResizeHandlingEnabled(config)) return;

    const nextRuntime = buildRuntime(config.display, getTerminalSize(config.display));
    const gridChanged = nextRuntime.gridWidth !== runtime.gridWidth
      || nextRuntime.gridHeight !== runtime.gridHeight;

    if (!gridChanged) {
      runtime = nextRuntime;
      clearScreen();
      return;
    }
    if (shouldReflowWorldOnResize(config)) {
      runtime = nextRuntime;
      withSessionRandom(session.random, () => fitStateToGrid(state, runtime, config));
    }
    clearScreen();
  });

  hideCursor();
  clearScreen();
  setupInput();
  if (choice.loaded) {
    // An external map-export process cannot be resumed after restarting the game.
    ensureSaveMapState(state);
    state.ui.saveMap.busy = false;
    closeSaveMap(state);
    const { recovered, upgradedFrom, gameVersion } = choice.loaded;
    notifyGameSave(recovered ? t(config, 'notices.recovered')
      : upgradedFrom ? t(config, 'notices.upgraded', { from: upgradedFrom, to: gameVersion })
        : t(config, 'notices.loaded'));
  } else if (saveSettings.enabled) checkpointGame('initial');
  running = true;
  loop();
}

// The tour tip to draw this frame (null when none): its time runs only while it can be seen. When the
// tour ends the "Tips for new players" option turns itself off, so the tour shows once.
function visibleTip(nowMs) {
  if (!tour) return null;
  const visible = canShowTip(state) && !lens.open;
  tickTour(tour, nowMs, visible);
  if (tour.done) {
    finishTour();
    return null;
  }
  return visible ? currentTip(tour) : null;
}

// Close the tour and remember it in the player's preferences (Options can turn it back on).
function finishTour() {
  tour = null;
  tourSeen = true;
  if (!preferencesPath) return;
  try {
    const preferences = readPreferences(preferencesPath);
    preferences.tips = false;
    writePreferences(preferencesPath, preferences);
  } catch (_) { /* The tour simply shows again next time. */ }
}

// Close any open overlay; returns true when one was open.
function closeOverlays(state) {
  const ui = state.ui || {};
  const open = ['inspect', 'legend', 'telemetryPanel', 'warriorPanel', 'guildPanel', 'eventLog'].filter((key) => ui[key] && ui[key].open);
  for (const key of open) ui[key].open = false;
  return open.length > 0;
}

// Esc: close an overlay, otherwise ask once, then save (when allowed) and go back to the start menu.
function handleMenuEscape() {
  if (closeOverlays(state)) return;
  if (lens.open && lens.detail) {
    toggleLensDetail(lens);
    return;
  }
  if (lens.open) {
    closeLensMode();
    return;
  }
  if (!isMenuAvailable(fileConfig)) return;
  const nowMs = Date.now();
  if (nowMs > menuConfirmUntilMs) {
    menuConfirmUntilMs = nowMs + MENU_CONFIRM_MS;
    const saving = saveSettings.enabled && saveSettings.saveOnExit;
    ensureSaveMapState(state);
    Object.assign(state.ui.saveMap, {
      title: t(config, 'notices.leave_title'), open: true, closeAtMs: menuConfirmUntilMs,
      message: saving ? t(config, 'notices.leave_save') : t(config, 'notices.leave_nosave'),
    });
    return;
  }
  returnToMenu().catch((error) => {
    leaveAlternateScreen();
    process.stderr.write(`\nNodeDwarves: ${error.message}\n`);
    shutdown();
  });
}

// Stop the colony at a frame boundary, checkpoint it and show the start menu again.
async function returnToMenu() {
  running = false;
  clearTimeout(loopTimer);
  if (inputListener) process.stdin.removeListener('data', inputListener);
  inputListener = null;
  if (removeResizeHandler) removeResizeHandler();
  removeResizeHandler = null;
  if (session && saveSettings.enabled && saveSettings.saveOnExit) checkpointGame('exit');
  if (saveFailure) {
    process.stderr.write(`Game save failed: ${saveFailure}\n`);
    saveFailure = '';
  }
  session = null;
  clearScreen();
  const baseConfig = withPreferences(fileConfig, readPreferences(preferencesPath));
  saveSettings = getSaveSettings(baseConfig);
  startSession(await showStartMenu(baseConfig, saveSettings, { preferencesPath }));
}

// Function: loop.
function loop() {
  if (!running) {
    return;
  }

  updateUiTimers(state, config);

  const nowMs = Date.now();
  const transitionState = getTransitionState(state);
  if (transitionState && transitionState.active) {
    withSessionRandom(session.random, () => advanceEndgameTransition(state, config, runtime));
  } else if (consumeSimulationAdvance(timeControls, nowMs)) {
    const ticksThisFrame = getSimulationTicksPerFrame(timeControls, nowMs);
    for (let batchTick = 0; batchTick < ticksThisFrame; batchTick += 1) {
      session.runtime = runtime;
      advanceGameSession(session);
      if (shouldTriggerEndgameReset(state, config)) {
        withSessionRandom(session.random, () => startEndgameTransition(state, config, runtime));
        break;
      }
      if (observeStoryFocus(timeControls, state.story && state.story.currentFocus, nowMs)) {
        break;
      }
    }
  }

  const activeTransition = Boolean(getTransitionState(state)?.active);
  if (!activeTransition) {
    observeStoryFocus(timeControls, state.story && state.story.currentFocus, nowMs);
  }
  if (saveSettings.enabled
      && session.controller.advances - lastSaveAdvance >= saveSettings.intervalTicks
      && nowMs - lastSaveAtMs >= saveSettings.minIntervalMs) checkpointGame('autosave');

  if (lens.open) {
    syncLens(lens, state, runtime);
    if (!lensCellAllowed(runtime, lens.x, lens.y)) Object.assign(lens, nearestAllowedCell(runtime, lens.x, lens.y));
  }
  const frame = renderFrame(state, config, runtime, {
    lens,
    timeControls: getTimeControlsSnapshot(timeControls, nowMs),
    menuAvailable: isMenuAvailable(fileConfig),
    tip: visibleTip(nowMs),
    // Presentation clock for map animations (water motion); wall-clock, never the simulation tick.
    animationMs: nowMs,
  });
  moveCursorHome();
  process.stdout.write(frame);

  if (maxTicks > 0 && state.tick >= maxTicks) {
    running = false;
    shutdown();
    return;
  }

  loopTimer = setTimeout(loop, activeTransition ? tickMs : getLoopDelayMs(timeControls, nowMs));
}

// Function: shutdown.
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (session && saveSettings.enabled && saveSettings.saveOnExit) checkpointGame('exit');
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }
  if (process.stdout.isTTY) leaveAlternateScreen();
  else process.stdout.write('\n');
  showCursor();
  if (saveFailure) process.stderr.write(`Game save failed: ${saveFailure}\n`);
  process.exit(saveFailure ? 1 : 0);
}

// Parse explicit launch choices before touching any colony or save file.
function parseStartupOptions(args) {
  const options = {};
  const values = { '--load': 'loadPath', '--scenario': 'scenarioId', '--seed': 'seed', '--config': 'configPath', '--ai': 'aiPath' };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--new') options.newGame = true;
    else if (flag === '--resume') options.resume = true;
    else if (flag === '--help' || flag === '-h') options.help = true;
    else if (values[flag]) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}.`);
      options[values[flag]] = flag === '--seed' ? Number(value) : value;
    } else throw new Error(`Unknown option: ${flag}`);
  }
  if (options.seed !== undefined && (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff)) {
    throw new Error('Seed must be an integer between 0 and 4294967295.');
  }
  if (options.scenarioId || options.seed !== undefined) options.newGame = true;
  if ([options.newGame, options.resume, Boolean(options.loadPath)].filter(Boolean).length > 1) {
    throw new Error('Choose one of --new, --resume or --load.');
  }
  return options;
}

// Store wall-clock protection as remaining time; downtime must not consume a story beat.
function capturePresentation(controls, nowMs = Date.now()) {
  const snapshot = structuredClone(controls);
  if (snapshot.autoProtection) {
    snapshot.autoProtection.untilMs = Math.max(0, snapshot.autoProtection.untilMs - nowMs);
    snapshot.autoProtection.startedAtMs = Math.max(0, nowMs - snapshot.autoProtection.startedAtMs);
  }
  return snapshot;
}

// Rebase presentation timers while retaining selected speed, pause and pending single-step.
function restorePresentation(snapshot, savedConfig, baseTickMs, nowMs = Date.now()) {
  const controls = createTimeControls(savedConfig, baseTickMs);
  if (!snapshot) return controls;
  const restored = structuredClone(snapshot);
  Object.assign(controls, restored, { settings: controls.settings });
  if (controls.autoProtection) {
    controls.autoProtection.untilMs += nowMs;
    controls.autoProtection.startedAtMs = nowMs - controls.autoProtection.startedAtMs;
    if (controls.autoProtection.untilMs <= nowMs) controls.autoProtection = null;
  }
  return controls;
}

// Save only at frame boundaries, without advancing simulation or its random stream.
function checkpointGame(reason) {
  lastSaveAtMs = Date.now();
  try {
    session.runtime = runtime;
    session.presentation = capturePresentation(timeControls);
    // A pause the lens made is not the player's: the colony resumes running when loaded.
    if (lens.pausedByLens) session.presentation.manualPaused = false;
    const filePath = saveGame(session, saveSettings, reason);
    lastSaveAdvance = session.controller.advances;
    saveFailure = '';
    if (reason === 'manual') notifyGameSave(t(config, 'notices.saved', { file: path.basename(filePath) }));
    return true;
  } catch (error) {
    saveFailure = error.message;
    if (reason !== 'exit') notifyGameSave(t(config, 'notices.save_failed', { error: error.message }));
    return false;
  }
}

// Reuse the transient archive confirmation panel without covering the map on autosave.
function notifyGameSave(message) {
  ensureSaveMapState(state);
  Object.assign(state.ui.saveMap, {
    title: t(config, 'notices.archive_title'), open: true, message, closeAtMs: Date.now() + 2800,
  });
}

// Function: resolvePolicyPath.
function resolvePolicyPath(config) {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--ai' && args[i + 1]) {
      return args[i + 1];
    }
  }
  if (process.env.AI_POLICY) {
    return process.env.AI_POLICY;
  }
  const runtimeConfig = config.ai && config.ai.runtime;
  if (runtimeConfig && runtimeConfig.enabled && runtimeConfig.policyPath) {
    return runtimeConfig.policyPath;
  }
  return null;
}

// Function: isResizeHandlingEnabled.
function isResizeHandlingEnabled(config) {
  const display = (config && config.display) || {};
  const resize = display.resize || {};
  return resize.enabled !== false;
}

// Function: shouldReflowWorldOnResize.
function shouldReflowWorldOnResize(config) {
  const display = (config && config.display) || {};
  const resize = display.resize || {};
  return resize.reflow_world === true;
}

// Function: setupInput.
function setupInput() {
  if (!process.stdin.isTTY) {
    return;
  }
  process.stdin.setRawMode(true);
  process.stdin.resume();
  inputListener = (chunk) => {
    handleInput(chunk.toString('utf8'));
  };
  process.stdin.on('data', inputListener);
}

// Function: ensureInspectState.
function ensureInspectState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.inspect) {
    state.ui.inspect = { open: false, index: 0, ids: [] };
  }
  if (!Array.isArray(state.ui.inspect.ids)) {
    state.ui.inspect.ids = [];
  }
  if (!Number.isFinite(state.ui.inspect.index)) {
    state.ui.inspect.index = 0;
  }
}

// Function: ensureLegendState.
function ensureLegendState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.legend) {
    state.ui.legend = { open: false, page: 0 };
  }
}

// Function: ensureTelemetryPanelState.
function ensureTelemetryPanelState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.telemetryPanel) {
    state.ui.telemetryPanel = { open: false, page: 0 };
  }
  if (!Number.isFinite(Number(state.ui.telemetryPanel.page))) {
    state.ui.telemetryPanel.page = 0;
  }
  const pageCount = Math.max(1, Number(getTelemetryPanelPageCount() || 1));
  const page = Math.floor(Number(state.ui.telemetryPanel.page || 0));
  state.ui.telemetryPanel.page = ((page % pageCount) + pageCount) % pageCount;
}

// Function: ensureWarriorPanelState.
function ensureWarriorPanelState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.warriorPanel) {
    state.ui.warriorPanel = { open: false };
  }
}

// Function: ensureEventLogState.
function ensureEventLogState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.eventLog) {
    state.ui.eventLog = {
      open: false,
      offset: 0,
      filter: 'all',
    };
  }
  if (!Number.isFinite(Number(state.ui.eventLog.offset))) {
    state.ui.eventLog.offset = 0;
  }
  const maxOffset = Math.max(
    0,
    (Array.isArray(state.eventLog) ? state.eventLog.length : 0) - 1,
  );
  state.ui.eventLog.offset = Math.min(
    maxOffset,
    Math.max(0, Math.floor(Number(state.ui.eventLog.offset || 0))),
  );
  state.ui.eventLog.filter = normalizeEventLogFilter(state.ui.eventLog.filter);
}

// Function: ensureSaveMapState.
function ensureSaveMapState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.saveMap) {
    state.ui.saveMap = {
      open: false,
      busy: false,
      message: '',
      closeAtMs: 0,
    };
  }
}

// Function: openInspect.
function openInspect(state) {
  ensureInspectState(state);
  ensureLegendState(state);
  ensureTelemetryPanelState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  ensureSaveMapState(state);
  state.ui.legend.open = false;
  state.ui.telemetryPanel.open = false;
  state.ui.warriorPanel.open = false;
  closeGuildPanel(state);
  state.ui.eventLog.open = false;
  closeSaveMap(state);
  state.ui.inspect.ids = getSpawnOrderedIds(state.dwarves || []);
  state.ui.inspect.index = 0;
  state.ui.inspect.open = true;
}

// Function: closeInspect.
function closeInspect(state) {
  ensureInspectState(state);
  state.ui.inspect.open = false;
}

// Function: toggleLegend.
function toggleLegend(state) {
  ensureLegendState(state);
  ensureInspectState(state);
  ensureTelemetryPanelState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  ensureSaveMapState(state);
  const next = !state.ui.legend.open;
  state.ui.legend.open = next;
  if (next) {
    state.ui.legend.page = 0;
    state.ui.inspect.open = false;
    state.ui.telemetryPanel.open = false;
    state.ui.warriorPanel.open = false;
    closeGuildPanel(state);
    state.ui.eventLog.open = false;
    closeSaveMap(state);
  }
}

// Function: toggleInspect.
function toggleInspect(state) {
  ensureInspectState(state);
  ensureTelemetryPanelState(state);
  if (state.ui.inspect.open) {
    closeInspect(state);
    return;
  }
  openInspect(state);
}

// Function: toggleTelemetryPanel.
function toggleTelemetryPanel(state) {
  ensureTelemetryPanelState(state);
  ensureInspectState(state);
  ensureLegendState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  ensureSaveMapState(state);
  const next = !state.ui.telemetryPanel.open;
  state.ui.telemetryPanel.open = next;
  if (next) {
    state.ui.telemetryPanel.page = 0;
    state.ui.telemetryPanel.scroll = 0;
    state.ui.inspect.open = false;
    state.ui.legend.open = false;
    state.ui.warriorPanel.open = false;
    closeGuildPanel(state);
    state.ui.eventLog.open = false;
    closeSaveMap(state);
  }
}

// Function: toggleWarriorPanel.
function toggleWarriorPanel(state) {
  ensureWarriorPanelState(state);
  ensureTelemetryPanelState(state);
  ensureInspectState(state);
  ensureLegendState(state);
  ensureEventLogState(state);
  ensureSaveMapState(state);
  const next = !state.ui.warriorPanel.open;
  state.ui.warriorPanel.open = next;
  if (next) {
    state.ui.inspect.open = false;
    state.ui.legend.open = false;
    state.ui.telemetryPanel.open = false;
    state.ui.eventLog.open = false;
    closeSaveMap(state);
  }
}

// Explorers' Guild panel state (UI only): open, the selected row and the mission shown in detail.
function ensureGuildPanelState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.guildPanel) {
    state.ui.guildPanel = { open: false, selected: null, detail: null, scroll: 0 };
  }
}

// Close the Explorers' Guild panel.
function closeGuildPanel(state) {
  if (state.ui && state.ui.guildPanel) {
    state.ui.guildPanel.open = false;
    state.ui.guildPanel.detail = null;
  }
}

// Open or close the Explorers' Guild panel ([g]); opening closes the other panels.
function toggleGuildPanel(state) {
  ensureGuildPanelState(state);
  ensureTelemetryPanelState(state);
  ensureInspectState(state);
  ensureLegendState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  ensureSaveMapState(state);
  const next = !state.ui.guildPanel.open;
  if (!next) {
    closeGuildPanel(state);
    return;
  }
  state.ui.guildPanel.open = true;
  state.ui.guildPanel.detail = null;
  state.ui.inspect.open = false;
  state.ui.legend.open = false;
  state.ui.telemetryPanel.open = false;
  state.ui.warriorPanel.open = false;
  state.ui.eventLog.open = false;
  closeSaveMap(state);
}

// Arrow keys on the guild panel: on the board, move over the cards (dx along the board, dy one card row); on a
// mission profile, up and down scroll it and left and right open the previous or next mission. False when closed.
function moveGuildSelection(state, config, runtime, dx, dy) {
  const panel = state.ui && state.ui.guildPanel;
  if (!panel || !panel.open) return false;
  const items = listGuildItems(state, config);
  if (!items.length) return true;
  if (panel.detail) {
    if (dy) {
      const max = guildDetailMaxScroll(state, config, runtime);
      panel.scroll = clampIndex(Math.max(0, Number(panel.scroll) || 0) + dy, max + 1);
      return true;
    }
    const current = Math.max(0, items.findIndex((item) => item.key === panel.detail));
    const next = items[clampIndex(current + dx, items.length)].key;
    if (next !== panel.detail) {
      panel.detail = next;
      panel.selected = next;
      panel.scroll = 0;
    }
    return true;
  }
  const key = guildNeighbour(state, config, runtime, dx, dy);
  if (key) panel.selected = key;
  return true;
}

// Index kept inside [0, length).
function clampIndex(index, length) {
  return Math.max(0, Math.min(length - 1, index));
}

// Enter on the guild panel: show the selected mission in detail.
function openGuildDetail(state, config) {
  const panel = state.ui && state.ui.guildPanel;
  if (!panel || !panel.open || panel.detail) return false;
  const items = listGuildItems(state, config);
  const selected = items.find((item) => item.key === panel.selected) || items[0];
  if (selected) {
    panel.selected = selected.key;
    panel.detail = selected.key;
    panel.scroll = 0;
  }
  return true;
}

// Esc or Backspace on a mission detail: back to the guild list.
function closeGuildDetail(state) {
  const panel = state.ui && state.ui.guildPanel;
  if (!panel || !panel.open || !panel.detail) return false;
  panel.detail = null;
  panel.scroll = 0;
  return true;
}

// Function: toggleEventLogPanel.
function toggleEventLogPanel(state) {
  ensureEventLogState(state);
  ensureTelemetryPanelState(state);
  ensureInspectState(state);
  ensureLegendState(state);
  ensureWarriorPanelState(state);
  ensureSaveMapState(state);
  const next = !state.ui.eventLog.open;
  state.ui.eventLog.open = next;
  if (next) {
    state.ui.eventLog.offset = 0;
    state.ui.eventLog.filter = normalizeEventLogFilter(state.ui.eventLog.filter);
    state.ui.inspect.open = false;
    state.ui.legend.open = false;
    state.ui.telemetryPanel.open = false;
    state.ui.warriorPanel.open = false;
    closeGuildPanel(state);
    closeSaveMap(state);
  }
}

// Function: moveEventLogOffset.
function moveEventLogOffset(state, delta) {
  ensureEventLogState(state);
  if (!state.ui.eventLog.open) {
    return;
  }
  const maxOffset = Math.max(
    0,
    (Array.isArray(state.eventLog) ? state.eventLog.length : 0) - 1,
  );
  const current = Math.max(0, Math.floor(Number(state.ui.eventLog.offset || 0)));
  const next = Math.min(
    maxOffset,
    Math.max(0, current + Math.floor(Number(delta || 0))),
  );
  state.ui.eventLog.offset = next;
}

// Function: cycleEventLogFilter.
function cycleEventLogFilter(state, delta) {
  ensureEventLogState(state);
  if (!state.ui.eventLog.open) {
    return;
  }
  const currentFilter = normalizeEventLogFilter(state.ui.eventLog.filter);
  const size = EVENT_LOG_FILTERS.length;
  const currentIndex = EVENT_LOG_FILTERS.indexOf(currentFilter);
  const nextIndex = ((currentIndex + Math.floor(Number(delta || 0))) % size + size) % size;
  state.ui.eventLog.filter = EVENT_LOG_FILTERS[nextIndex];
  state.ui.eventLog.offset = 0;
}

// Function: normalizeEventLogFilter.
function normalizeEventLogFilter(value) {
  const raw = String(value || '').trim().toLowerCase();
  return EVENT_LOG_FILTERS.includes(raw) ? raw : 'all';
}

// Function: moveTelemetryPanelPage.
function moveTelemetryPanelPage(state, delta) {
  ensureTelemetryPanelState(state);
  if (!state.ui.telemetryPanel.open) {
    return;
  }
  const pageCount = Math.max(1, Number(getTelemetryPanelPageCount() || 1));
  const current = Math.floor(Number(state.ui.telemetryPanel.page || 0));
  const next = ((current + Number(delta || 0)) % pageCount + pageCount) % pageCount;
  state.ui.telemetryPanel.page = next;
  state.ui.telemetryPanel.scroll = 0;
}

// Function: moveInspect.
function moveInspect(state, delta) {
  ensureInspectState(state);
  if (!state.ui.inspect.open) {
    return;
  }
  const ids = state.ui.inspect.ids || [];
  if (ids.length === 0) {
    return;
  }
  const size = ids.length;
  const next = (Number(state.ui.inspect.index || 0) + delta + size) % size;
  state.ui.inspect.index = next;
}

// Function: updateUiTimers.
function updateUiTimers(state, config) {
  ensureSaveMapState(state);
  const closeAt = Number(state.ui.saveMap.closeAtMs || 0);
  if (state.ui.saveMap.open && closeAt > 0 && Date.now() >= closeAt) {
    closeSaveMap(state);
  }
}

// Function: closeSaveMap.
function closeSaveMap(state) {
  ensureSaveMapState(state);
  state.ui.saveMap.open = false;
  state.ui.saveMap.message = '';
  state.ui.saveMap.closeAtMs = 0;
}

// Function: openSaveMap.
function openSaveMap(state, config, message, options = {}) {
  ensureSaveMapState(state);
  ensureInspectState(state);
  ensureLegendState(state);
  ensureTelemetryPanelState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  const uiConfig = (config.display && config.display.save_panel) || {};
  const autoCloseMs = Math.max(0, Number(uiConfig.autoCloseMs || 3000));
  const holdOpen = options.holdOpen === true;
  state.ui.saveMap.title = '';
  state.ui.saveMap.message = String(message || t(config, 'notices.map_saved'));
  state.ui.saveMap.open = true;
  state.ui.saveMap.closeAtMs = holdOpen ? 0 : Date.now() + autoCloseMs;
  state.ui.inspect.open = false;
  state.ui.legend.open = false;
  state.ui.telemetryPanel.open = false;
  state.ui.warriorPanel.open = false;
  closeGuildPanel(state);
  state.ui.eventLog.open = false;
}

// Function: triggerMapExport.
function triggerMapExport(state, config, runtime, options = {}) {
  ensureSaveMapState(state);
  ensureInspectState(state);
  ensureLegendState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  if (state.ui.saveMap.busy) {
    return;
  }
  const width = Math.max(0, Number(runtime.gridWidth || 0));
  const height = Math.max(0, Number(runtime.gridHeight || 0));
  if (width <= 0 || height <= 0) {
    openSaveMap(state, config, t(config, 'notices.map_unavailable'));
    return;
  }
  const layerTags = getExportLayerTags(state);
  state.ui.saveMap.busy = true;
  state.ui.inspect.open = false;
  state.ui.legend.open = false;
  state.ui.warriorPanel.open = false;
  closeGuildPanel(state);
  state.ui.eventLog.open = false;
  openSaveMap(
    state,
    config,
    buildExportInProgressMessage(layerTags, options.includeStructures === true),
    { holdOpen: true },
  );

  let snapshotPath = null;
  if (options.includeStructures) {
    try {
      snapshotPath = writeMapExportSnapshot(state);
    } catch (err) {
      state.ui.saveMap.busy = false;
      const message = err && err.message
        ? t(config, 'notices.map_failed_reason', { error: err.message })
        : t(config, 'notices.map_failed');
      openSaveMap(state, config, message);
      return;
    }
  }

  const args = buildMapExportArgs(state, runtime, {
    includeStructures: options.includeStructures === true,
    snapshotPath,
    layerTags,
  });
  const scriptPath = path.join(__dirname, 'scripts', 'export_map.js');
  args.unshift(scriptPath);

  const child = spawn(process.execPath, args, {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let errorOutput = '';

  child.stdout.on('data', (data) => {
    output += data.toString();
  });
  child.stderr.on('data', (data) => {
    errorOutput += data.toString();
  });
  const cleanupSnapshot = () => {
    if (snapshotPath) {
      fs.unlink(snapshotPath, () => {});
    }
  };

  child.on('error', (err) => {
    state.ui.saveMap.busy = false;
    cleanupSnapshot();
    const message = err && err.message ? t(config, 'notices.map_failed_reason', { error: err.message }) : t(config, 'notices.map_failed');
    openSaveMap(state, config, message);
  });
  child.on('close', (code) => {
    state.ui.saveMap.busy = false;
    cleanupSnapshot();
    const message = code === 0
      ? buildSaveMessage(output)
      : buildFailureMessage(code, errorOutput);
    openSaveMap(state, config, message);
  });
}

// Export the latest factual Chronicle in configured deterministic formats.
function triggerChronicleExport(state, config) {
  try {
    const result = exportChronicle(state, config, { rootDir: __dirname });
    const relative = path.relative(__dirname, result.outputDir) || '.';
    openSaveMap(state, config, t(config, 'notices.chronicle_saved', { count: result.files.length, dir: relative }));
  } catch (error) {
    openSaveMap(state, config, t(config, 'notices.chronicle_failed', { error: error.message || t(config, 'notices.unknown_error') }));
  }
}

// Function: buildMapExportArgs.
function buildMapExportArgs(state, runtime, options = {}) {
  const args = [];
  const width = Math.max(0, Number(runtime.gridWidth || 0));
  const height = Math.max(0, Number(runtime.gridHeight || 0));
  args.push(`--width=${width}`, `--height=${height}`);
  const layerTags = Array.isArray(options.layerTags) && options.layerTags.length > 0
    ? options.layerTags
    : ['surface'];
  args.push(`--layers=${layerTags.join(',')}`);

  const season = state.season && state.season.name ? String(state.season.name) : '';
  if (season) {
    args.push(`--season=${season}`);
  }
  if (state.season && Number.isFinite(state.season.tickInSeason) && Number.isFinite(state.season.duration)) {
    const progress = clampUnit(state.season.tickInSeason / state.season.duration);
    args.push(`--seasonProgress=${progress}`);
  }

  const seed = state.terrain && Number.isFinite(state.terrain.seed) ? state.terrain.seed : null;
  if (seed !== null) {
    args.push(`--seed=${Math.floor(seed)}`);
  }
  const underrealmBounds = getUnderrealmDepthBounds(state);
  if (underrealmBounds) {
    args.push(`--underrealmMaxDepth=${underrealmBounds.maxDepth}`);
    args.push(`--underrealmUnlockedDepth=${underrealmBounds.maxUnlockedDepth}`);
  }

  if (options.snapshotPath) {
    args.push(`--state=${options.snapshotPath}`);
  }
  if (options.includeStructures) {
    args.push('--includeStructures');
  }

  return args;
}

// Function: buildMapExportSnapshot.
function buildMapExportSnapshot(state) {
  const structures = Array.isArray(state.structures)
    ? state.structures
      .filter((structure) => structure && typeof structure === 'object')
      .map((structure) => ({
        id: structure.id,
        type: structure.type,
        x: Number(structure.x || 0),
        y: Number(structure.y || 0),
        symbol: structure.symbol,
        level: structure.level,
        capacity: structure.capacity,
      }))
    : [];
  const roads = state.roads && state.roads.types
    ? {
      width: state.roads.width,
      height: state.roads.height,
      types: state.roads.types,
    }
    : null;
  const temple = state.temple && typeof state.temple === 'object'
    ? {
      enabled: state.temple.enabled !== false,
      stage: Math.max(0, Math.floor(Number(state.temple.stage || 0))),
      maxStage: Math.max(0, Math.floor(Number(state.temple.maxStage || 0))),
      site: state.temple.site && Number.isFinite(Number(state.temple.site.x)) && Number.isFinite(Number(state.temple.site.y))
        ? {
          x: Math.floor(Number(state.temple.site.x)),
          y: Math.floor(Number(state.temple.site.y)),
          terrainType: state.temple.site.terrainType || null,
        }
        : null,
      completedAtTick: state.temple.completedAtTick,
    }
    : null;
  const underrealm = state.underrealm && typeof state.underrealm === 'object'
    ? {
      maxDepth: Math.max(0, Math.floor(Number(state.underrealm.maxDepth || 0))),
      maxUnlockedDepth: Math.max(0, Math.floor(Number(state.underrealm.maxUnlockedDepth || 0))),
      activeDepth: Math.max(0, Math.floor(Number(state.underrealm.activeDepth || 0))),
    }
    : null;

  return { structures, roads, temple, underrealm };
}

// Function: writeMapExportSnapshot.
function writeMapExportSnapshot(state) {
  const snapshot = buildMapExportSnapshot(state);
  const fileName = `node_dwarves_map_${Date.now()}_${Math.floor(Math.random() * 1000000)}.json`;
  const filePath = path.join(os.tmpdir(), fileName);
  fs.writeFileSync(filePath, JSON.stringify(snapshot));
  return filePath;
}

// Function: buildSaveMessage.
function buildSaveMessage(output) {
  const matches = [];
  const regex = /Map exported to ([^\n\r]+)/g;
  let match = null;
  while ((match = regex.exec(output)) !== null) {
    matches.push(match[1].trim());
  }
  if (matches.length === 0) {
    return t(config, 'notices.map_saved');
  }
  const pngPaths = matches.filter((value) => value.toLowerCase().endsWith('.png'));
  const svgPaths = matches.filter((value) => value.toLowerCase().endsWith('.svg'));
  const rawPath = pngPaths[0] || matches[matches.length - 1];
  const relative = path.relative(process.cwd(), rawPath);
  const displayPath = relative && !relative.startsWith('..') ? relative : rawPath;
  const levelCount = Math.max(pngPaths.length, svgPaths.length, 1);
  if (levelCount > 1) {
    const pngDir = path.dirname(displayPath);
    if (svgPaths.length > 0) {
      return t(config, 'notices.map_layers_svg', { count: levelCount, dir: pngDir });
    }
    return t(config, 'notices.map_layers', { count: levelCount, dir: pngDir });
  }
  if (pngPaths.length > 0 && svgPaths.length > 0) {
    return t(config, 'notices.map_saved_to_svg', { path: displayPath });
  }
  return t(config, 'notices.map_saved_to', { path: displayPath });
}

// Function: getExportLayerTags.
function getExportLayerTags(state) {
  const tags = ['surface'];
  const bounds = getUnderrealmDepthBounds(state);
  if (!bounds || bounds.maxUnlockedDepth <= 0) {
    return tags;
  }
  for (let depth = 1; depth <= bounds.maxUnlockedDepth; depth += 1) {
    tags.push(`d${depth}`);
  }
  return tags;
}

// Function: formatExportLayerSummary.
function formatExportLayerSummary(layerTags) {
  const surface = t(config, 'panels.places.surface');
  if (!Array.isArray(layerTags) || layerTags.length === 0) {
    return surface;
  }
  const hasSurface = layerTags.some((tag) => String(tag).toLowerCase() === 'surface');
  const depths = layerTags
    .map((tag) => {
      const match = String(tag).toLowerCase().match(/^d(\d+)$/);
      return match ? Number(match[1]) : null;
    })
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  const depthText = depths.length > 0
    ? depths.length <= 3
      ? depths.map((depth) => `D${depth}`).join('+')
      : `D${depths[0]}..D${depths[depths.length - 1]}`
    : '';
  if (hasSurface && depthText) {
    return `${surface}+${depthText}`;
  }
  if (depthText) {
    return depthText;
  }
  return surface;
}

// Function: buildExportInProgressMessage.
function buildExportInProgressMessage(layerTags, includeStructures) {
  const layers = formatExportLayerSummary(layerTags);
  const mode = t(config, includeStructures ? 'notices.mode_builds' : 'notices.mode_terrain');
  return t(config, 'notices.exporting', { layers, mode });
}

// Function: getTransitionState.
function getTransitionState(state) {
  if (!state || !state.ui) {
    return null;
  }
  return state.ui.transition || null;
}

// Function: ensureTransitionState.
function ensureTransitionState(state) {
  if (!state.ui) {
    state.ui = {};
  }
  if (!state.ui.transition) {
    state.ui.transition = {
      active: false,
      phase: 'idle',
      phaseTick: 0,
      progress: 0,
      showPanel: false,
      fadeOutTicks: 0,
      holdTicks: 0,
      fadeInTicks: 0,
      message: '',
      chronicleSummary: null,
    };
  }
  return state.ui.transition;
}

// Function: getTransitionConfig.
function getTransitionConfig(config) {
  const endgame = (config && config.endgame) || {};
  const transition = endgame.transition || {};
  const fadeOutTicks = Math.max(0, Math.floor(Number(transition.fadeOutTicks ?? 80)));
  const holdTicks = Math.max(0, Math.floor(Number(transition.holdTicks ?? 40)));
  const fadeInTicks = Math.max(0, Math.floor(Number(transition.fadeInTicks ?? 80)));
  const messages = Array.isArray(transition.messages)
    ? transition.messages.map((value) => String(value))
    : [];
  return {
    enabled: transition.enabled !== false,
    fadeOutTicks,
    holdTicks,
    fadeInTicks,
    messages,
  };
}

// Function: pickTransitionMessage.
function pickTransitionMessage(messages, state) {
  const pool = Array.isArray(messages) && messages.length > 0
    ? messages
    : DEFAULT_ENDGAME_MESSAGES;
  const cycleCount = state && state.cycleStats ? Number(state.cycleStats.count || 0) : 0;
  const seed = state && state.terrain && Number.isFinite(state.terrain.seed)
    ? Math.floor(state.terrain.seed)
    : 0;
  const index = Math.abs(seed + cycleCount * 11) % pool.length;
  return pool[index];
}

// Function: startEndgameTransition.
function startEndgameTransition(state, config, runtime) {
  const transitionConfig = getTransitionConfig(config);
  if (transitionConfig.enabled === false) {
    session.controller.currentAction = null;
    session.controller.nextActionTick = 0;
    runEndgameReset(state, config, runtime);
    return;
  }
  const transition = ensureTransitionState(state);
  if (transition.active) {
    return;
  }
  ensureInspectState(state);
  ensureLegendState(state);
  ensureTelemetryPanelState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  ensureSaveMapState(state);
  transition.active = true;
  transition.phase = 'fadeOut';
  transition.phaseTick = 0;
  transition.progress = 0;
  transition.showPanel = false;
  transition.fadeOutTicks = transitionConfig.fadeOutTicks;
  transition.holdTicks = transitionConfig.holdTicks;
  transition.fadeInTicks = transitionConfig.fadeInTicks;
  transition.message = pickTransitionMessage(transitionConfig.messages, state);
  transition.chronicleSummary = null;
  transition.sourceCycle = Math.max(0, Number(state.cycleStats && state.cycleStats.count || 0));
  state.ui.inspect.open = false;
  state.ui.legend.open = false;
  state.ui.telemetryPanel.open = false;
  state.ui.warriorPanel.open = false;
  if (state.ui.guildPanel) state.ui.guildPanel.open = false;
  state.ui.eventLog.open = false;
  closeSaveMap(state);
  session.controller.currentAction = null;
  session.controller.nextActionTick = 0;
  resetTimeControlsForTransition(timeControls);
  emitEndgameTransitionStarted(state, config, {
    sourceCycle: transition.sourceCycle,
  });
  transition.chronicleSummary = buildCurrentChronicleSnapshot(state).summary;
}

// Function: advanceEndgameTransition.
function advanceEndgameTransition(state, config, runtime) {
  const transition = getTransitionState(state);
  if (!transition || !transition.active) {
    return;
  }

  const phase = transition.phase;
  transition.phaseTick += 1;

  if (phase === 'fadeOut') {
    const duration = Math.max(1, Number(transition.fadeOutTicks || 0));
    transition.progress = clampUnit(transition.phaseTick / duration);
    transition.showPanel = false;
    if (transition.phaseTick >= duration) {
      transition.phase = 'hold';
      transition.phaseTick = 0;
      transition.progress = 1;
    }
    return;
  }

  if (phase === 'hold') {
    const duration = Math.max(0, Number(transition.holdTicks || 0));
    transition.progress = 1;
    transition.showPanel = true;
    if (duration === 0 || transition.phaseTick >= duration) {
      const nextTransition = {
        ...transition,
        phase: 'fadeIn',
        phaseTick: 0,
        progress: 0,
        showPanel: true,
        active: true,
      };
      runEndgameReset(state, config, runtime, {
        preserveUi: { transition: nextTransition },
      });
    }
    return;
  }

  if (phase === 'fadeIn') {
    const duration = Math.max(1, Number(transition.fadeInTicks || 0));
    transition.progress = clampUnit(transition.phaseTick / duration);
    transition.showPanel = true;
    if (transition.phaseTick >= duration) {
      transition.active = false;
      transition.showPanel = false;
      transition.phase = 'done';
      transition.progress = 1;
      emitEndgameTransitionCompleted(state, config, {
        sourceCycle: transition.sourceCycle,
      });
    }
  }
}

// Function: buildFailureMessage.
function buildFailureMessage(code, errorOutput) {
  const firstLine = errorOutput.trim().split('\n')[0];
  const suffix = firstLine ? ` (${firstLine})` : '';
  return t(config, 'notices.map_failed_code', { suffix, code });
}

// Function: clampUnit.
function clampUnit(value) {
  return Math.min(1, Math.max(0, Number(value || 0)));
}

// Clamp underrealm depth metadata and return active bounds.
function getUnderrealmDepthBounds(state) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) {
    return null;
  }
  const maxDepth = Math.max(0, Math.floor(Number(underrealm.maxDepth || 0)));
  const maxUnlockedDepth = Math.min(
    maxDepth,
    Math.max(0, Math.floor(Number(underrealm.maxUnlockedDepth || 0))),
  );
  return {
    maxDepth,
    maxUnlockedDepth,
  };
}

// Shift active underrealm depth while staying inside unlocked bounds.
function shiftUnderrealmDepth(state, delta) {
  const bounds = getUnderrealmDepthBounds(state);
  if (!bounds) {
    return false;
  }
  const current = Math.max(0, Math.floor(Number(state.underrealm.activeDepth || 0)));
  const next = Math.min(
    bounds.maxUnlockedDepth,
    Math.max(0, current + Math.floor(Number(delta || 0))),
  );
  if (next === current) {
    return false;
  }
  state.underrealm.activeDepth = next;
  return true;
}

// Whether any in-game overlay panel is open (the lens keys wait while one is).
function overlayOpen(state) {
  const ui = state.ui || {};
  return ['inspect', 'legend', 'telemetryPanel', 'warriorPanel', 'guildPanel', 'eventLog'].some((key) => ui[key] && ui[key].open);
}

// Open the lens ([x]) over the map, pausing the game when the option asks for it and the player has not paused.
function openLensMode() {
  const settings = getLensSettings(config);
  if (!settings.enabled) return false;
  closeOverlays(state);
  openLens(lens, state, runtime);
  if (settings.autoPause && !timeControls.manualPaused) {
    setManualPause(timeControls, true);
    lens.pausedByLens = true;
  }
  return true;
}

// Close the lens; time runs again only when the lens paused it and it is still paused.
function closeLensMode() {
  if (closeLens(lens) && timeControls.manualPaused) setManualPause(timeControls, false);
}

// [x]: open the lens, or close it together with any panel opened from it.
function toggleLensMode() {
  if (!lens.open) {
    openLensMode();
    return;
  }
  closeOverlays(state);
  closeLensMode();
}

// Enter on the lens: the dwarf sheet of the dwarf shown in the detail view, else the one followed or standing
// under the cursor.
function openLensSheet() {
  const here = viewDepth(state) === 0 ? dwarvesAt(state, lens.x, lens.y)[0] : null;
  const id = (lens.detail && detailDwarfId(lens, state)) || lens.followId || (here && here.id);
  if (!id) return false;
  openInspect(state);
  const index = state.ui.inspect.ids.indexOf(id);
  state.ui.inspect.index = Math.max(0, index);
  return true;
}

// Enter in the Event Log: put the lens on the event's place (or the dwarf it names) and follow that dwarf.
function jumpLensToEvent() {
  ensureEventLogState(state);
  const entry = eventLogEntryAt(state, state.ui.eventLog);
  const target = entry && lensTargetOfEvent(entry, state, runtime);
  if (!target) return false;
  const bounds = getUnderrealmDepthBounds(state);
  if (bounds) state.underrealm.activeDepth = Math.min(bounds.maxUnlockedDepth, target.depth);
  if (!lens.open && !openLensMode()) return false;
  closeOverlays(state);
  Object.assign(lens, { x: target.x, y: target.y, followId: target.followId, poi: null });
  return true;
}

const LENS_SHIFT_ARROWS = [['\u001b[1;2A', 0, -1], ['\u001b[1;2B', 0, 1], ['\u001b[1;2C', 1, 0], ['\u001b[1;2D', -1, 0]];
const LENS_ARROWS = [['\u001b[A', 0, -1], ['\u001b[B', 0, 1], ['\u001b[C', 1, 0], ['\u001b[D', -1, 0]];
const LENS_HOME = ['\u001b[H', '\u001bOH', '\u001b[1~', '\u001b[7~'];

// The lens keys (while it is open and no panel covers it); returns how many characters were used (0: not a lens key).
function handleLensKey(text, i) {
  if (!lens.open || overlayOpen(state)) return 0;
  const char = text[i];
  const settings = getLensSettings(config);
  // In the detail view Tab walks through the tile's elements; otherwise it jumps to the next point of interest.
  if (char === '\t') {
    if (lens.detail) cycleDetailItem(lens, state, 1);
    else cycleLensTarget(lens, state, runtime, 1);
    return 1;
  }
  if (char === 'd' || char === 'D') { toggleLensDetail(lens, startItem(lens)); return 1; }
  if (char === '\r' || char === '\n') { openLensSheet(); return 1; }
  if (char === 'f' || char === 'F') { toggleLensFollow(lens, state); return 1; }
  if (char === '0') { lens.theme = null; return 1; }
  if (settings.themes.some((theme) => theme.key === char)) { setLensTheme(lens, config, char); return 1; }
  if (char !== '\u001b') return 0;
  for (const [seq, dx, dy] of LENS_SHIFT_ARROWS) {
    if (text.startsWith(seq, i)) { moveLens(lens, runtime, dx, dy, settings.shiftStep); return seq.length; }
  }
  for (const [seq, dx, dy] of LENS_ARROWS) {
    if (text.startsWith(seq, i)) { moveLens(lens, runtime, dx, dy, 1); return seq.length; }
  }
  for (const seq of LENS_HOME) {
    if (text.startsWith(seq, i)) { lensGoHome(lens, state, runtime); return seq.length; }
  }
  if (text.startsWith('\u001b[Z', i)) {
    if (lens.detail) cycleDetailItem(lens, state, -1);
    else cycleLensTarget(lens, state, runtime, -1);
    return 3;
  }
  return 0;
}

// Function: handleInput.
function handleInput(text) {
  if (!text) {
    return;
  }
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    const transitionActive = Boolean(getTransitionState(state)?.active);
    if (char === '\u0003') {
      running = false;
      shutdown();
      return;
    }
    // The tour moves on with the key its tip suggests; Tab skips a tip and does nothing else.
    if (tour && char !== '\u001b' && !(lens.open && char === '\t') && noteTourKey(tour, char)) {
      i += 1;
      continue;
    }
    if (char === 's' || char === 'S') {
      checkpointGame('manual');
      i += 1;
      continue;
    }
    if (transitionActive) {
      i += 1;
      continue;
    }
    const lensUsed = handleLensKey(text, i);
    if (lensUsed) {
      i += lensUsed;
      continue;
    }
    if (char === 'x' || char === 'X') {
      toggleLensMode();
      i += 1;
      continue;
    }
    if (char === ' ') {
      // A pause or resume by the player makes the pause theirs: closing the lens leaves it alone.
      lens.pausedByLens = false;
      toggleManualPause(timeControls);
      i += 1;
      continue;
    }
    if (char === '[' || char === '{') {
      changeSpeedLevel(timeControls, -1);
      i += 1;
      continue;
    }
    if (char === ']' || char === '}') {
      changeSpeedLevel(timeControls, 1);
      i += 1;
      continue;
    }
    if (char === '.') {
      queueSingleStep(timeControls);
      i += 1;
      continue;
    }
    if (char === 'i' || char === 'I') {
      toggleInspect(state);
      i += 1;
      continue;
    }
    if (char === 'l' || char === 'L') {
      toggleLegend(state);
      i += 1;
      continue;
    }
    if (char === 'o' || char === 'O') {
      // Game v2 living map (V14): show legacy echoes and district rings on request.
      state.ui = state.ui || {};
      state.ui.overlays = !state.ui.overlays;
      i += 1;
      continue;
    }
    if (char === 'h' || char === 'H') {
      toggleTelemetryPanel(state);
      i += 1;
      continue;
    }
    if (char === 'w' || char === 'W') {
      toggleWarriorPanel(state);
      i += 1;
      continue;
    }
    if (char === 'g' || char === 'G') {
      toggleGuildPanel(state);
      i += 1;
      continue;
    }
    if (char === '\r' || char === '\n') {
      ensureEventLogState(state);
      if (state.ui.eventLog.open && !(state.ui.guildPanel && state.ui.guildPanel.open)) jumpLensToEvent();
      else openGuildDetail(state, config);
      i += 1;
      continue;
    }
    if (char === '\u007f' || char === '\b') {
      closeGuildDetail(state);
      i += 1;
      continue;
    }
    if (char === 'e' || char === 'E') {
      toggleEventLogPanel(state);
      i += 1;
      continue;
    }
    if (char === 'c' || char === 'C') {
      triggerChronicleExport(state, config);
      i += 1;
      continue;
    }
    if (char === 'f' || char === 'F') {
      ensureEventLogState(state);
      if (state.ui.eventLog.open) {
        cycleEventLogFilter(state, 1);
      }
      i += 1;
      continue;
    }
    if (char === 'm') {
      triggerMapExport(state, config, runtime);
      i += 1;
      continue;
    }
    if (char === 'M') {
      triggerMapExport(state, config, runtime, { includeStructures: true });
      i += 1;
      continue;
    }
    if (char === '\u001b' && text[i + 1] !== '[' && text[i + 1] !== 'O') {
      // A lone Esc (not the start of an arrow-key sequence): back from a guild mission detail first.
      if (closeGuildDetail(state)) { i += 1; continue; }
      handleMenuEscape();
      if (!running) return;
      i += 1;
      continue;
    }
    if (char === '\u001b') {
      const seq = text.slice(i, i + 3);
      if (seq === '\u001b[A') {
        if (moveGuildSelection(state, config, runtime, 0, -1)) { i += 3; continue; }
        if (moveLegendPage(state, config, runtime, -1)) { i += 3; continue; }
        ensureEventLogState(state);
        if (state.ui.eventLog.open) {
          moveEventLogOffset(state, 1);
          i += 3;
          continue;
        }
        if (moveTelemetryPanelScroll(state, config, runtime, -1)) { i += 3; continue; }
        shiftUnderrealmDepth(state, -1);
        i += 3;
        continue;
      }
      if (seq === '\u001b[B') {
        if (moveGuildSelection(state, config, runtime, 0, 1)) { i += 3; continue; }
        if (moveLegendPage(state, config, runtime, 1)) { i += 3; continue; }
        ensureEventLogState(state);
        if (state.ui.eventLog.open) {
          moveEventLogOffset(state, -1);
          i += 3;
          continue;
        }
        if (moveTelemetryPanelScroll(state, config, runtime, 1)) { i += 3; continue; }
        shiftUnderrealmDepth(state, 1);
        i += 3;
        continue;
      }
      if (seq === '\u001b[C') {
        if (moveGuildSelection(state, config, runtime, 1, 0)) { i += 3; continue; }
        if (moveLegendPage(state, config, runtime, 1)) { i += 3; continue; }
        ensureEventLogState(state);
        if (state.ui.eventLog.open) {
          cycleEventLogFilter(state, 1);
          i += 3;
          continue;
        }
        ensureTelemetryPanelState(state);
        if (state.ui.telemetryPanel.open) {
          moveTelemetryPanelPage(state, 1);
          i += 3;
          continue;
        }
        ensureInspectState(state);
        if (state.ui.inspect.open) {
          moveInspect(state, 1);
        }
        i += 3;
        continue;
      }
      if (seq === '\u001b[D') {
        if (moveGuildSelection(state, config, runtime, -1, 0)) { i += 3; continue; }
        if (moveLegendPage(state, config, runtime, -1)) { i += 3; continue; }
        ensureEventLogState(state);
        if (state.ui.eventLog.open) {
          cycleEventLogFilter(state, -1);
          i += 3;
          continue;
        }
        ensureTelemetryPanelState(state);
        if (state.ui.telemetryPanel.open) {
          moveTelemetryPanelPage(state, -1);
          i += 3;
          continue;
        }
        ensureInspectState(state);
        if (state.ui.inspect.open) {
          moveInspect(state, -1);
        }
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    i += 1;
  }
}
