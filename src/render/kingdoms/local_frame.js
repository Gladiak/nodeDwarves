'use strict';

const { renderFrame } = require('../../render');
const { getVillageCenter } = require('../../simulation/economy/structures');
const { getColorConfig } = require('../colors');
const { applyMapInsetPanel } = require('../panels/map_inset_panel');
const { resolveDayNight, nightPanelColors } = require('../map/day_night');
const { buildHoldPanel } = require('../../modes/kingdoms/hold_panels');

// The frame symbols of the Classic map frame (display.frame), shared by the colony dashboard's border.
function frameSymbols(config) {
  const frame = (config.display && config.display.frame) || {};
  const pick = (value, fallback) => (typeof value === 'string' && value.length ? Array.from(value)[0] : fallback);
  return {
    horizontal: pick(frame.horizontal, '-'), vertical: pick(frame.vertical, '|'),
    topLeft: pick(frame.topLeft, '+'), topRight: pick(frame.topRight, '+'),
    bottomLeft: pick(frame.bottomLeft, '+'), bottomRight: pick(frame.bottomRight, '+'),
  };
}

// The colony dashboard of the Classic map (display.mapInset) as rows of cells, titled with the hold's name and
// darkened with the colony's night like every panel; null when the dashboard is off.
function dashboardCells(presentation, config, timeControls, animationMs, title) {
  const settings = (config.display && config.display.mapInset) || {};
  if (settings.enabled === false) return null;
  const width = Math.max(24, Math.floor(Number(settings.width || 40)));
  const height = Math.max(6, Math.floor(Number(settings.height || 8)));
  const colors = getColorConfig(config);
  const night = colors.enabled === false ? null : resolveDayNight(config, presentation, { animationMs, timeControls });
  const grid = Array.from({ length: height }, () => Array.from({ length: width }, () => ' '));
  const mapInset = { x: 0, y: 0, width, height, title: title ? `ᚦ ${title} ᛞ` : String(settings.title || '') };
  applyMapInsetPanel(grid, presentation, config, { mapInset }, nightPanelColors(colors, night), frameSymbols(config),
    { timeControls });
  return grid;
}

// One colony's Classic frame and the facts the regional views place it with: the village centre, the colony's
// grid size, its weather, its dashboard (titled `title`) and, when `panel` carries the view's panel state and
// map size ({ ui, width, height }), the open Classic panel laid out for that size (hold_panels.js). Drawn where
// the colony lives: in this thread for a serial world, in the colony's worker for a pooled one (only this small
// result crosses threads). Read-only: the renderer's presentation caches go to a throwaway copy of the state.
function localFrame(session, timeControls, animationMs, title = '', panel = null) {
  const { state, config, runtime } = session;
  const presentation = { ...state, renderState: {} };
  const village = getVillageCenter(presentation, runtime);
  return {
    village: { x: village.x, y: village.y },
    gridWidth: runtime.gridWidth,
    gridHeight: runtime.gridHeight,
    // The colony's weather, so the world drawn around it in the local view shares its rain or snow (the type, and
    // how long it has lasted for the atmosphere's snow and drought cover).
    weather: state.weather?.type ?? null,
    weatherState: state.weather ? { type: state.weather.type, duration: state.weather.duration,
      ticksRemaining: state.weather.ticksRemaining } : null,
    text: renderFrame(presentation, config, runtime, { timeControls, animationMs }),
    dashboard: dashboardCells(presentation, config, timeControls, animationMs, title),
    panel: panel && panel.ui ? buildHoldPanel(session, panel.ui, panel, animationMs) : null,
  };
}

module.exports = { frameSymbols, localFrame };
