'use strict';

const { buildFramedBox, applyFramedPanel } = require('./panel_frame');
const { clamp } = require('../../utils');
const { fitLine, wrapLine } = require('../format');
const { t } = require('../../i18n');

// Build a save confirmation panel when enabled.
function buildSavePanel(state, config, runtime) {
  const uiConfig = (config.display && config.display.save_panel) || {};
  if (uiConfig.enabled === false) {
    return null;
  }
  const saveState = state && state.ui ? state.ui.saveMap : null;
  if (!saveState || !saveState.open) {
    return null;
  }

  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  if (gridWidth <= 0 || gridHeight <= 0) {
    return null;
  }

  const targetWidth = Number(uiConfig.width || 54);
  const targetHeight = Number(uiConfig.height || 7);
  const width = clamp(Math.floor(targetWidth), 26, gridWidth);
  const height = clamp(Math.floor(targetHeight), 6, gridHeight);
  const innerWidth = Math.max(1, width - 6);
  const contentWidth = Math.max(1, innerWidth - 1);
  const innerHeight = Math.max(1, height - 2);

  const message = String(saveState.message || t(config, 'notices.map_saved'));
  const lines = buildSaveLines(message, contentWidth, innerHeight, saveState.title || `ᛗ ${t(config, 'notices.map_title')}`);
  const panelLines = buildPanelBox(lines, innerWidth, contentWidth);

  const x = Math.max(0, Math.floor((gridWidth - width) / 2));
  const y = Math.max(0, Math.floor((gridHeight - height) / 2));

  return {
    lines: panelLines,
    x,
    y,
    width,
    height,
  };
}

// Build inner lines for the save panel.
function buildSaveLines(message, width, height, title) {
  const maxContent = Math.max(1, Number(height || 1));
  const content = [];

  pushLine(content, title, width, 'hud_header');
  content.push({ text: '', colorKey: null });

  const wrapped = wrapLine(message, width);
  const remaining = Math.max(1, maxContent - content.length);
  for (let i = 0; i < wrapped.length && i < remaining; i += 1) {
    pushLine(content, wrapped[i], width);
  }

  while (content.length < maxContent) {
    content.push({ text: '', colorKey: null });
  }

  return content.map((entry) => ({
    text: fitLine(entry.text, width),
    colorKey: entry.colorKey || null,
  }));
}

// Push a single line into the buffer.
function pushLine(lines, value, width, colorKey = null) {
  const text = fitLine(value, width);
  lines.push({ text, colorKey });
}

// Build a bordered panel from inner lines.
function buildPanelBox(lines, innerWidth, contentWidth) {
  return buildFramedBox(lines, innerWidth, contentWidth);
}

// Overlay the save panel onto the grid.
function applySavePanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { buildSavePanel, applySavePanel };
