'use strict';

// First-game tip panel: a small framed card in the top-left corner of the map (the colony dashboard holds
// the top-right one, the story ribbon the bottom) with the tip's title, its text and the skip key. Shown
// only while no other panel is open. Read-only: no RNG, no state writes.

const { buildFramedBox, applyFramedPanel } = require('./panel_frame');
const { fitLine, wrapLine } = require('../format');
const { t } = require('../../i18n');

const MAX_WIDTH = 52;
const MIN_WIDTH = 30;
const OVERLAYS = ['inspect', 'legend', 'telemetryPanel', 'warriorPanel', 'guildPanel', 'eventLog', 'saveMap'];

// Whether a tip can show: no overlay open and no cycle transition under way.
function canShowTip(state) {
  const ui = (state && state.ui) || {};
  if (ui.transition && ui.transition.active) return false;
  return !OVERLAYS.some((key) => ui[key] && ui[key].open);
}

// A text row whose [key] marks become keycaps: the brackets turn into padding, the key gets a keycap span.
function keycapRow(row) {
  const spans = [];
  const pattern = /\[(\[|\]|[^\]]+)\]/g;
  let match;
  while ((match = pattern.exec(row))) {
    spans.push({ start: match.index, end: match.index + match[0].length, colorKey: 'menu_key' });
  }
  const text = spans.reduce((value, span) => `${value.slice(0, span.start)} ${value.slice(span.start + 1, span.end - 1)} ${value.slice(span.end)}`, row);
  return { text, spans };
}

// Build the tip panel for `tip` ({ title, text, index, count }), or null when it does not fit. Its title
// and text come from the tip's locale entry (`hud.tips.<index>`) in `config`'s language, else the tour's English.
function buildTipPanel(tip, runtime, config = null) {
  if (!tip) return null;
  const gridWidth = Math.max(0, Number(runtime && runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime && runtime.gridHeight || 0));
  const width = Math.min(MAX_WIDTH, gridWidth - 4);
  if (width < MIN_WIDTH || gridHeight < 10) return null;
  const innerWidth = width - 6;
  const contentWidth = innerWidth - 1;
  const title = t(config, `hud.tips.${tip.index}.title`, null, tip.title);
  const text = t(config, `hud.tips.${tip.index}.text`, null, tip.text);
  const heading = `${t(config, 'hud.tip_heading', { index: tip.index + 1, count: tip.count })}  ${String(title).toUpperCase()}`;
  const lines = [{ text: fitLine(heading, contentWidth), spans: [{ start: 0, end: Math.min(contentWidth, heading.length), colorKey: 'hud_header' }] }];
  for (const row of wrapLine(String(text), contentWidth).slice(0, 4)) lines.push(keycapRow(row));
  lines.push({ text: t(config, 'hud.tip_next'), hint: true });
  return { lines: buildFramedBox(lines, innerWidth, contentWidth), x: 2, y: 1, width, height: lines.length + 2 };
}

// Overlay the tip panel onto the grid.
function applyTipPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { canShowTip, buildTipPanel, applyTipPanel };
