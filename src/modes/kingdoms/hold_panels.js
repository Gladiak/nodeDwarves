'use strict';

// The Classic colony panels inside a Seven Kingdoms hold view: the Colony Report (h), the Event Log (e), the
// dwarf sheets (i), the Warrior League (w) and the Explorers' Guild (g). Their UI state is app-side (`ui`,
// shaped like a Classic `state.ui`, never in the colony's state or a save); keys and panels run where the
// colony lives (this thread for a serial world, the colony's worker for a pooled one) on a view of the
// colony's state that carries that `ui`, and only the new `ui` or the panel's rows cross threads. The panel
// is laid out for the view's map size and drawn over it by the coordinator. Read-only on the colony, RNG-free.

const {
  closeGuildDetail, cycleEventLogFilter, moveEventLogOffset, moveGuildSelection, moveInspect,
  moveTelemetryPanelPage, moveTelemetryPanelScroll, openGuildDetail, openInspect, toggleEventLogPanel,
  toggleGuildPanel, toggleInspect, toggleTelemetryPanel, toggleWarriorPanel,
} = require('../../runtime/panel_state');
const { buildTelemetryPanel } = require('../../telemetry/telemetry_panel');
const { buildEventLogPanel } = require('../../render/panels/event_log_panel');
const { buildInspectPanel } = require('../../render/panels/inspect');
const { buildWarriorPanel } = require('../../render/panels/warrior_panel');
const { buildGuildPanel } = require('../../render/guild/guild_panel');

// The panels in the Classic renderer's drawing order; at most one is open at a time.
const HOLD_PANELS = ['telemetryPanel', 'warriorPanel', 'guildPanel', 'inspect', 'eventLog'];
// The keys that open or close a panel, and the panel each one toggles.
const TOGGLES = { h: toggleTelemetryPanel, e: toggleEventLogPanel, i: toggleInspect, w: toggleWarriorPanel, g: toggleGuildPanel };
const ARROWS = { '\x1b[A': [0, -1], '\x1b[B': [0, 1], '\x1b[C': [1, 0], '\x1b[D': [-1, 0] };

// Render-only caches of each colony (the Colony Report's trend samples), kept beside the colony's state and
// never in it, so the report's trends grow while the hold is watched.
const presentations = new WeakMap();

// Whether `key` opens or closes one of the hold panels.
function isHoldPanelKey(key) {
  return Object.hasOwn(TOGGLES, String(key).toLowerCase());
}

// The open hold panel's name in `ui`, or null.
function openHoldPanel(ui) {
  return HOLD_PANELS.find((name) => ui && ui[name] && ui[name].open) || null;
}

// Close every hold panel (pure on `ui`: the market, the world report or the legend take the view).
function closeHoldPanels(ui) {
  for (const name of HOLD_PANELS) if (ui && ui[name]) ui[name].open = false;
  if (ui && ui.guildPanel) ui.guildPanel.detail = null;
  return ui;
}

// The colony's state seen with the app-side `ui` and its render-only caches.
function panelView(state, ui) {
  let renderState = presentations.get(state);
  if (!renderState) presentations.set(state, renderState = {});
  return { ...state, ui, renderState };
}

// The panel runtime: the colony's own runtime laid out for the view's map size.
function panelRuntime(session, size) {
  return { ...session.runtime, gridWidth: Math.max(0, Math.floor(size.width)), gridHeight: Math.max(0, Math.floor(size.height)) };
}

// Arrow keys in the open panel, as in the Classic game (no legend pages or Underrealm depth here); false for an
// arrow the panel has no use for (up and down on the dwarf sheets or a report that fits, any on the League),
// which the view keeps.
function movePanel(view, config, runtime, dx, dy) {
  if (moveGuildSelection(view, config, runtime, dx, dy)) return true;
  const open = openHoldPanel(view.ui);
  if (open === 'eventLog') {
    if (dy) moveEventLogOffset(view, -dy);
    else cycleEventLogFilter(view, dx);
    return true;
  }
  if (open === 'telemetryPanel') {
    if (!dx) {
      // Up and down scroll a long report; a report that fits leaves them to the view.
      const panel = buildTelemetryPanel(view, config, runtime);
      return Boolean(panel && panel.maxScroll > 0) && moveTelemetryPanelScroll(view, config, runtime, dy);
    }
    moveTelemetryPanelPage(view, dx);
    return true;
  }
  if (open === 'inspect' && dx) {
    moveInspect(view, dx);
    return true;
  }
  return false;
}

// The same panel for another hold: the dwarf sheets start again from its first dwarf, the guild from its
// board, the Event Log from its newest entry and the report from its top.
function retarget(view) {
  const { ui } = view;
  if (ui.inspect && ui.inspect.open) openInspect(view);
  if (ui.guildPanel) Object.assign(ui.guildPanel, { selected: null, detail: null, scroll: 0 });
  if (ui.eventLog) ui.eventLog.offset = 0;
  if (ui.telemetryPanel) ui.telemetryPanel.scroll = 0;
}

// Apply one key to the hold panels of `session` and return { ui, used }: `used` is false when the key does
// nothing here and the world view should handle it. `key` is a terminal key, or 'retarget' after the view
// moved to this hold. `size` is the view's map size. The colony is left untouched.
function applyHoldPanelKey(session, ui, key, size) {
  const { config } = session;
  const view = panelView(session.state, structuredClone(ui || {}));
  const runtime = panelRuntime(session, size);
  const open = openHoldPanel(view.ui);
  const lower = String(key).toLowerCase();
  let used = true;
  if (key === 'retarget') retarget(view);
  else if (isHoldPanelKey(key)) TOGGLES[lower](view);
  else if (!open) used = false;
  else if (ARROWS[key]) used = movePanel(view, config, runtime, ...ARROWS[key]);
  else if (key === '\x1b') { if (!closeGuildDetail(view)) closeHoldPanels(view.ui); }
  else if (key === '\x7f' || key === '\b') used = closeGuildDetail(view);
  else if (key === '\r' || key === '\n') used = open === 'guildPanel' && openGuildDetail(view, config);
  else if (lower === 'f' && open === 'eventLog') cycleEventLogFilter(view, 1);
  else used = false;
  return { ui: view.ui, used };
}

// The open hold panel laid out for the view's map size, as plain rows the coordinator draws over the view
// (`kind` names it; `maxScroll` tells the key bar whether the report scrolls), or null when none is open.
function buildHoldPanel(session, ui, size, animationMs) {
  const kind = openHoldPanel(ui);
  if (!kind) return null;
  const { config } = session;
  const view = panelView(session.state, structuredClone(ui));
  const runtime = panelRuntime(session, size);
  const builders = {
    telemetryPanel: () => buildTelemetryPanel(view, config, runtime),
    warriorPanel: () => buildWarriorPanel(view, config, runtime),
    guildPanel: () => buildGuildPanel(view, config, runtime, { animationMs }),
    inspect: () => buildInspectPanel(view, config, runtime),
    eventLog: () => buildEventLogPanel(view, config, runtime),
  };
  const panel = builders[kind]();
  // `detail`: a guild mission profile is open, which changes the panel's keys.
  return panel ? { ...panel, kind, detail: kind === 'guildPanel' ? ui.guildPanel.detail || null : null } : null;
}

module.exports = { HOLD_PANELS, applyHoldPanelKey, buildHoldPanel, closeHoldPanels, isHoldPanelKey, openHoldPanel };
