'use strict';

// UI state of the in-game panels (Colony Report, Event Log, dwarf inspect, Warrior League, Explorers' Guild, trade,
// legend and save notice) kept in `state.ui`: opening one closes the others, and the arrow keys page, scroll
// or select inside the open one. Shared by the Classic loop (app.js) and the Seven Kingdoms hold view, which
// runs the same helpers on an app-side `ui` beside a colony's state. UI only: no game state, no RNG.

const { listGuildItems, guildNeighbour, guildDetailMaxScroll } = require('../render/guild/guild_panel');
const { getTelemetryPanelPageCount, moveTelemetryPanelScroll } = require('../telemetry/telemetry_panel');
const { getSpawnOrderedIds } = require('../identity/dwarf_lore');
const { townList, tradePanelMaxScroll, tradeTabs } = require('../render/trade/trade_panel');

const EVENT_LOG_FILTERS = ['all', 'drama'];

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
  closeTradePanel(state);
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
    closeTradePanel(state);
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
    closeTradePanel(state);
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

// Trade panel state (UI only, `trade.money`): open, the tab (Today, Towns, Books, House), the selected town, whether
// its prices are shown and the scroll.
function ensureTradePanelState(state) {
  if (!state.ui) state.ui = {};
  if (!state.ui.tradePanel) state.ui.tradePanel = { open: false, tab: 0, town: null, detail: false, scroll: 0 };
}

// Close the trade panel.
function closeTradePanel(state) {
  if (state.ui && state.ui.tradePanel) state.ui.tradePanel.open = false;
}

// Open or close the trade panel ([t]); opening closes the other panels.
function toggleTradePanel(state) {
  ensureTradePanelState(state);
  ensureTelemetryPanelState(state);
  ensureInspectState(state);
  ensureLegendState(state);
  ensureWarriorPanelState(state);
  ensureEventLogState(state);
  ensureSaveMapState(state);
  if (state.ui.tradePanel.open) {
    closeTradePanel(state);
    return;
  }
  state.ui.tradePanel.open = true;
  state.ui.tradePanel.scroll = 0;
  state.ui.tradePanel.detail = false;
  state.ui.inspect.open = false;
  state.ui.legend.open = false;
  state.ui.telemetryPanel.open = false;
  state.ui.warriorPanel.open = false;
  state.ui.eventLog.open = false;
  closeGuildPanel(state);
  closeSaveMap(state);
}

// Arrow keys on the trade panel: left and right change the tab; up and down select a town on Towns (and scroll a
// town's prices) and scroll the other tabs. False when the panel is closed.
function moveTradePanel(state, config, runtime, dx, dy) {
  const panel = state.ui && state.ui.tradePanel;
  if (!panel || !panel.open) return false;
  const tabs = tradeTabs(config);
  if (dx) {
    panel.tab = clampIndex((Number(panel.tab) || 0) + dx, tabs.length);
    panel.tabId = tabs[panel.tab];
    panel.scroll = 0;
    panel.detail = false;
    return true;
  }
  if (tabs[panel.tab] !== 'towns' || panel.detail) {
    panel.scroll = Math.max(0, Math.min(tradePanelMaxScroll(state, config, runtime), (Number(panel.scroll) || 0) + dy));
    return true;
  }
  const towns = townList(state, config);
  if (!towns.length) return true;
  const current = Math.max(0, towns.findIndex((town) => town.id === panel.town));
  panel.town = towns[clampIndex(current + dy, towns.length)].id;
  return true;
}

// Enter on the trade panel's Towns tab: the selected town's prices. False when nothing opens.
function openTradeDetail(state, config) {
  const panel = state.ui && state.ui.tradePanel;
  if (!panel || !panel.open || panel.detail || tradeTabs(config)[panel.tab] !== 'towns') return false;
  const towns = townList(state, config);
  if (!towns.length) return false;
  if (!towns.some((town) => town.id === panel.town)) panel.town = towns[0].id;
  panel.detail = true;
  panel.scroll = 0;
  return true;
}

// Esc or Backspace on a town's prices: back to the towns.
function closeTradeDetail(state) {
  const panel = state.ui && state.ui.tradePanel;
  if (!panel || !panel.open || !panel.detail) return false;
  panel.detail = false;
  panel.scroll = 0;
  return true;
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
    closeTradePanel(state);
    return;
  }
  state.ui.guildPanel.open = true;
  state.ui.guildPanel.detail = null;
  closeTradePanel(state);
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
    closeTradePanel(state);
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

// Function: closeSaveMap.
function closeSaveMap(state) {
  ensureSaveMapState(state);
  state.ui.saveMap.open = false;
  state.ui.saveMap.message = '';
  state.ui.saveMap.closeAtMs = 0;
}


module.exports = {
  EVENT_LOG_FILTERS,
  ensureInspectState, ensureLegendState, ensureTelemetryPanelState, ensureWarriorPanelState, ensureEventLogState,
  ensureSaveMapState, ensureGuildPanelState, openInspect, closeInspect, toggleLegend, toggleInspect,
  toggleTelemetryPanel, toggleWarriorPanel, closeGuildPanel, toggleGuildPanel, moveGuildSelection, clampIndex,
  openGuildDetail, closeGuildDetail, ensureTradePanelState, closeTradePanel, toggleTradePanel, moveTradePanel, openTradeDetail, closeTradeDetail, toggleEventLogPanel, moveEventLogOffset, cycleEventLogFilter,
  normalizeEventLogFilter, moveTelemetryPanelPage, moveInspect, closeSaveMap, moveTelemetryPanelScroll,
};
