'use strict';

const { buildFramedBox, applyFramedPanel } = require('./panel_frame');
const { clamp } = require('../../utils');
const { fitLine, wrapLine } = require('../format');
const { buildTelemetrySections } = require('../../telemetry/telemetry');
const { t } = require('../../i18n');

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;

// Build the Warrior League panel descriptor when enabled and opened.
function buildWarriorPanel(state, config, runtime) {
  const uiConfig = (config.display && config.display.warrior_panel) || {};
  if (uiConfig.enabled === false) {
    return null;
  }
  const panelState = state && state.ui ? state.ui.warriorPanel : null;
  if (!panelState || !panelState.open) {
    return null;
  }

  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  if (gridWidth <= 0 || gridHeight <= 0) {
    return null;
  }

  const targetWidth = Number(uiConfig.width || Math.floor(gridWidth * 0.9));
  const targetHeight = Number(uiConfig.height || Math.floor(gridHeight * 0.78));
  const width = clamp(Math.floor(targetWidth), 72, gridWidth);
  const height = clamp(Math.floor(targetHeight), 20, gridHeight);
  const innerWidth = Math.max(1, width - 6);
  const contentWidth = Math.max(1, innerWidth - 1);
  const innerHeight = Math.max(1, height - 2);

  const lines = buildWarriorPanelLines(state, config, contentWidth, innerHeight);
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

// Build wrapped content lines for Warrior League analytics.
function buildWarriorPanelLines(state, config, width, height) {
  // Keys live in the key bar of the map frame, so every row holds content.
  const maxContent = Math.max(0, height);
  const lines = [];
  pushLine(lines, t(config, 'panels.warrior.title'), width, 'hud_header');
  pushLine(
    lines,
    t(config, 'panels.warrior.subtitle'),
    width,
    'weather_clear',
  );
  lines.push({ text: '', colorKey: null, separator: true });

  const sections = buildTelemetrySections(state, config, width, {
    includeRuins: true,
    includeMyths: true,
  });
  const warriorSection = sections && sections.warriorLeague ? sections.warriorLeague : null;
  pushLine(
    lines,
    `[${warriorSection && warriorSection.label ? warriorSection.label : t(config, 'telemetry.sections.warriorLeague')}]`,
    width,
    'hud_header',
  );
  const rows = warriorSection && Array.isArray(warriorSection.rows) ? warriorSection.rows : [];
  if (rows.length === 0) {
    pushLine(lines, '-', width, null);
  } else {
    const rowEntries = buildWarriorPanelRowEntries(rows, warriorSection.rowIds);
    for (const entry of rowEntries) {
      if (entry.separator) {
        lines.push({ text: '', colorKey: null });
        continue;
      }
      pushWrappedLines(lines, entry.text, width, entry.colorKey);
    }
  }

  const trimmed = lines.slice(0, maxContent);
  while (trimmed.length < maxContent) {
    trimmed.push({ text: '', colorKey: null });
  }
  return trimmed.map((entry) => ({
    text: fitLine(String(entry.text || ''), width),
    colorKey: entry.colorKey || null,
    separator: entry.separator === true,
    hint: entry.hint === true,
  }));
}

// Push one colored line entry.
function pushLine(lines, value, width, colorKey = null) {
  lines.push({
    text: fitLine(String(value || ''), width),
    colorKey,
    separator: false,
  });
}

// Push wrapped lines from one long value while keeping one color style.
function pushWrappedLines(lines, value, width, colorKey = null) {
  const safeWidth = Math.max(1, Math.floor(Number(width || 1)));
  const wrapped = wrapLine(String(value || ''), safeWidth);
  for (const row of wrapped) {
    pushLine(lines, row, safeWidth, colorKey);
  }
}

// Strip ANSI escapes from telemetry rows before re-wrapping.
function stripAnsi(value) {
  return String(value || '').replace(ANSI_PATTERN, '');
}

// Rows that open a new visual block of the panel, by their stable telemetry row id.
const SPACER_ROW_IDS = new Set(['champion', 'company_identity', 'top_fighters', 'clan_board', 'hall_of_fame', 'lineage_ledger']);

// Highlight colours of key rows, by their stable telemetry row id (the text is translated).
const ROW_COLOR_KEYS = {
  disabled: 'alert_warning',
  champion: 'temple_of_ancestors',
  company_identity: 'temple_of_ancestors',
  carry_over: 'armory',
  league_metrics: 'armory',
  champion_marks: 'temple_of_ancestors',
  fighter_1: 'temple_of_ancestors',
  hall_of_fame: 'temple_of_ancestors',
  lineage_ledger: 'armory',
  lineage_memory: 'armory',
};

// Build color-aware row entries and spacing hints for Warrior League content; rows are recognised by the
// section's parallel row ids, so colours and spacing hold in every language.
function buildWarriorPanelRowEntries(rows, rowIds = []) {
  const ids = Array.isArray(rowIds) ? rowIds : [];
  const entries = [];
  let hasVisibleRow = false;
  let previousBlank = true;
  rows.forEach((rawRow, index) => {
    const text = stripAnsi(rawRow);
    const id = ids[index] || null;
    const blankRow = text.trim().length === 0;
    if (
      !blankRow
      && hasVisibleRow
      && !previousBlank
      && SPACER_ROW_IDS.has(id)
    ) {
      entries.push({ separator: true, text: '', colorKey: null });
      previousBlank = true;
    }
    entries.push({
      separator: false,
      text,
      colorKey: blankRow || !id ? null : ROW_COLOR_KEYS[id] || null,
    });
    if (!blankRow) {
      hasVisibleRow = true;
    }
    previousBlank = blankRow;
  });
  return entries;
}

// Build framed panel box from inner content lines.
function buildPanelBox(lines, innerWidth, contentWidth) {
  return buildFramedBox(lines, innerWidth, contentWidth);
}

// Overlay warrior panel content onto the active grid.
function applyWarriorPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { buildWarriorPanel, applyWarriorPanel };
