'use strict';

const { buildFramedBox, applyFramedPanel } = require('./panel_frame');
const { padRight, clamp } = require('../../utils');
const { fitLine, wrapLine } = require('../format');
const { buildLegendSections } = require('./legend');
const { STATUS_COLOR, STATUS_MARK } = require('../../telemetry/report_dashboard');
const { t } = require('../../i18n');

const SECTION_RUNES = {
  LEGEND: 'ᛚ',
  MAP: 'ᚨ',
  RUINS: 'ᚱ',
  MARKS: 'ᛗ',
  KEYS: 'ᚲ',
};

// In-game keys, listed in the legend's last section (the map inset only points here).
// Labels are locale ids (legend.game_keys.<id>).
const GAME_KEYS = [
  ['Space', 'pause'],
  ['[ ]', 'speed'],
  ['.', 'step'],
  ['s', 'save'],
  ['h', 'report'],
  ['l', 'legend'],
  ['i', 'inspect'],
  ['x', 'lens'],
  ['e', 'events'],
  ['w', 'league'],
  ['g', 'guild'],
  ['c', 'chronicle'],
  ['m M', 'map_export'],
  ['\u2191 \u2193', 'depth'],
  ['Esc', 'escape'],
];

// The report and map-dashboard status marks: each shape means one thing, the colour repeats it.
const STATUS_MEANINGS = ['good', 'watch', 'bad', 'info'];

// Marks section rows: the coloured mark and its meaning, in two columns when they fit.
function buildMarkColumns(width, config = null) {
  const entries = STATUS_MEANINGS.map((status) => ({ mark: STATUS_MARK[status], colorKey: STATUS_COLOR[status],
    label: t(config, `legend.marks.${status}`) }));
  const longest = Math.max(...entries.map((entry) => entry.label.length + 2));
  const gap = 3;
  const columns = longest * 2 + gap <= width ? 2 : 1;
  const colWidth = columns === 2 ? Math.floor((width - gap) / 2) : width;
  const rows = Math.ceil(entries.length / columns);
  const lines = [];
  for (let row = 0; row < rows; row += 1) {
    let text = '';
    const spans = [];
    for (let column = 0; column < columns; column += 1) {
      const entry = entries[column * rows + row];
      if (!entry) continue;
      const start = column * (colWidth + gap);
      text = text.padEnd(start);
      spans.push({ start, end: start + 1, colorKey: entry.colorKey });
      text += fitLine(`${entry.mark} ${entry.label}`, colWidth);
    }
    lines.push({ text: text.trimEnd(), spans: clampSpans(spans, text.trimEnd().length) });
  }
  return lines;
}

// Keys section rows: keycaps and descriptions in as many columns as fit; `keys` ([key, label] pairs) replaces
// the Classic game's keys in views with keys of their own (the Seven Kingdoms).
function buildKeyColumns(width, config = null, keys = null) {
  const pairs = keys || GAME_KEYS.map(([key, id]) => [key, t(config, `legend.game_keys.${id}`)]);
  // Each key is a padded cap (" Space "), so it reads as a keycap in colour and as a column without.
  const keyWidth = Math.max(...pairs.map(([key]) => key.length)) + 2;
  const entries = pairs.map(([key, label]) => ({ key: ` ${key} `.padEnd(keyWidth + 1), cap: key.length + 2, label }));
  const longest = Math.max(...entries.map((entry) => entry.key.length + entry.label.length));
  const gap = 3;
  const columns = Math.max(1, Math.min(2, Math.floor((width + gap) / (longest + gap))));
  const colWidth = Math.floor((width - gap * (columns - 1)) / columns);
  const lines = [];
  if (columns === 1) {
    // Narrow panels: one key per line, long descriptions wrap under themselves.
    const indent = Math.min(keyWidth + 1, Math.max(0, width - 4));
    for (const entry of entries) {
      const wrapped = wrapLine(entry.label, Math.max(4, width - indent));
      wrapped.forEach((part, index) => {
        const text = fitLine(`${index ? ' '.repeat(indent) : entry.key.slice(0, indent).padEnd(indent)}${part}`, width);
        lines.push({ text, spans: index ? [] : clampSpans([{ start: 0, end: Math.min(entry.cap, indent), colorKey: 'menu_key' }], text.length) });
      });
    }
    return lines;
  }
  const rows = Math.ceil(entries.length / columns);
  for (let row = 0; row < rows; row += 1) {
    let text = '';
    const spans = [];
    for (let column = 0; column < columns; column += 1) {
      const entry = entries[column * rows + row];
      if (!entry) continue;
      const start = column * (colWidth + gap);
      text = text.padEnd(start);
      spans.push({ start, end: start + entry.cap, colorKey: 'menu_key' });
      text += fitLine(`${entry.key}${entry.label}`, colWidth);
    }
    lines.push({ text: text.trimEnd(), spans: clampSpans(spans, text.trimEnd().length) });
  }
  return lines;
}

function getActiveUnderrealmDepth(state) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) {
    return 0;
  }
  const maxUnlockedDepth = Math.max(0, Math.floor(Number(underrealm.maxUnlockedDepth || 0)));
  const activeDepth = Math.max(0, Math.floor(Number(underrealm.activeDepth || 0)));
  return clamp(activeDepth, 0, maxUnlockedDepth);
}

// Build a legend panel descriptor when enabled; `options.keys` lists the view's own keys (see buildKeyColumns).
function buildLegendPanel(state, config, runtime, options = {}) {
  const uiConfig = (config.display && config.display.legend_panel) || {};
  if (uiConfig.enabled === false) {
    return null;
  }
  const legendState = state && state.ui ? state.ui.legend : null;
  if (!legendState || !legendState.open) {
    return null;
  }

  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  if (gridWidth < 8 || gridHeight < 4) {
    return null;
  }

  const targetWidth = Number(uiConfig.width || 60);
  const targetHeight = Number(uiConfig.height || 18);
  const width = clamp(Math.floor(targetWidth), 30, gridWidth);
  const height = clamp(Math.floor(targetHeight), 10, gridHeight);
  const innerWidth = Math.max(1, width - 6);
  const contentWidth = Math.max(1, innerWidth - 1);
  const innerHeight = Math.max(1, height - 2);

  const { legendParts, terrainParts, weatherParts, ruinParts, disasterParts, hardshipParts } = buildLegendSections(config, {
    detailed: true,
    underrealmActive: getActiveUnderrealmDepth(state) > 0,
  });
  const content = [];
  pushSection(content, 'LEGEND', contentWidth, buildColumns(legendParts, contentWidth, 4, 2), config);
  // The weather particles (display.weather_effects) close the MAP section in a row of four.
  const mapRows = buildColumns(terrainParts, contentWidth, 4, 2);
  if (weatherParts.length) mapRows.push(...buildColumns(weatherParts, contentWidth, 4, 2));
  pushSection(content, 'MAP', contentWidth, mapRows, config);
  // What floods and fires leave on the map for a while (display.disasters_view).
  if (disasterParts && disasterParts.length) pushSection(content, 'DISASTERS', contentWidth, buildColumns(disasterParts, contentWidth, 2, 2), config);
  // Hunger and drought (display.hardship_view).
  if (hardshipParts && hardshipParts.length) pushSection(content, 'HARDSHIP', contentWidth, buildColumns(hardshipParts, contentWidth, 2, 2), config);
  // The ruins (display.ruins) are scenery: their section follows the map's, on the next page when it is full.
  if (ruinParts && ruinParts.length) pushSection(content, 'RUINS', contentWidth, buildColumns(ruinParts, contentWidth, 3, 2), config);
  pushSection(content, 'MARKS', contentWidth, buildMarkColumns(contentWidth, config), config);
  pushSection(content, 'KEYS', contentWidth, buildKeyColumns(contentWidth, config, options.keys || null), config);
  const pageCapacity = Math.max(1, innerHeight);
  const pageCount = Math.max(1, Math.ceil(content.length / pageCapacity));
  const requestedPage = Number(legendState.page);
  const page = clamp(Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 0, 0, pageCount - 1);
  const lines = buildLegendLines(content, contentWidth, innerHeight, page, pageCount);
  const panelLines = buildPanelBox(lines, innerWidth, contentWidth);

  const x = Math.max(0, Math.floor((gridWidth - width) / 2));
  const y = Math.max(0, Math.floor((gridHeight - height) / 2));

  return {
    lines: panelLines,
    x,
    y,
    width,
    height,
    page,
    pageCount,
  };
}

// Build inner lines for the legend panel.
function buildLegendLines(entries, width, height, page, pageCount) {
  // Keys and the page number live in the key bar of the map frame, so every row holds content.
  const maxContent = Math.max(0, height);
  const trimmed = entries.slice(page * maxContent, (page + 1) * maxContent);
  while (trimmed.length < maxContent) {
    trimmed.push({ text: '', spans: [] });
  }
  return trimmed.map((entry) => {
    const text = fitLine(entry.text, width);
    const spans = clampSpans(entry.spans, text.length);
    return {
      text,
      spans,
      colorKey: entry.colorKey || null,
      separator: entry.separator,
      hint: entry.hint === true,
    };
  });
}

// Browse only the legend's UI page, leaving map depth and simulation state untouched.
function moveLegendPage(state, config, runtime, direction) {
  const panel = buildLegendPanel(state, config, runtime);
  if (!panel) return false;
  const delta = Number.isFinite(Number(direction)) ? Math.trunc(Number(direction)) : 0;
  state.ui.legend.page = ((panel.page + delta) % panel.pageCount + panel.pageCount) % panel.pageCount;
  return true;
}

// Push a section with a colored header and separator.
function pushSection(lines, title, width, entries, config = null) {
  if (lines.length > 0) {
    lines.push({ text: '', colorKey: null, separator: true });
  }
  const rune = SECTION_RUNES[title] ? `${SECTION_RUNES[title]} ` : '';
  pushLine(lines, `${rune}${t(config, `legend.sections.${String(title || '').toLowerCase()}`, null, String(title || ''))}`, width, 'hud_header');
  lines.push({ text: '', spans: [] });
  for (const entry of entries || []) {
    if (!entry) {
      continue;
    }
    pushLine(lines, entry, width);
  }
}

// Push a single line into the buffer.
function pushLine(lines, value, width, colorKey = null) {
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'text')) {
    const text = fitLine(value.text || '', width);
    const spans = clampSpans(value.spans, text.length);
    lines.push({ text, spans, colorKey: value.colorKey || colorKey || null });
    return;
  }
  const text = fitLine(value, width);
  lines.push({ text, spans: [], colorKey });
}

// Build column layout for a list of entries.
function buildColumns(items, width, columnCount, gap) {
  const entries = Array.isArray(items) ? items.filter((item) => item) : [];
  if (entries.length === 0) {
    return [];
  }
  const normalized = entries.map((entry) => {
    if (entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'text')) {
      return { text: String(entry.text || ''), colorKey: entry.colorKey || null };
    }
    return { text: String(entry), colorKey: null };
  });
  const gapWidth = Math.max(0, Number(gap || 0));
  const longest = Math.max(1, ...normalized.map((entry) => entry.text.length));
  const columns = Math.max(1, Math.min(Number(columnCount || 1),
    Math.floor((width + gapWidth) / (longest + gapWidth))));
  const usable = Math.max(0, width - gapWidth * (columns - 1));
  const colWidth = Math.floor(usable / columns);
  if (columns === 1 || colWidth < 12) {
    return normalized.flatMap((entry) => {
      const lines = [];
      for (let offset = 0; offset < Math.max(1, entry.text.length); offset += width) {
        const text = entry.text.slice(offset, offset + width);
        lines.push({ text, spans: entry.colorKey ? [{ start: 0, end: text.length, colorKey: entry.colorKey }] : [] });
      }
      return lines;
    });
  }

  const rows = Math.ceil(normalized.length / columns);
  const cols = [];
  for (let c = 0; c < columns; c += 1) {
    cols.push(normalized.slice(c * rows, (c + 1) * rows));
  }

  const lines = [];
  for (let r = 0; r < rows; r += 1) {
    const parts = [];
    const spans = [];
    let cursor = 0;
    for (let c = 0; c < columns; c += 1) {
      const entry = cols[c][r] || { text: '', colorKey: null };
      const valueText = fitLine(entry.text, colWidth);
      parts.push(padRight(valueText, colWidth));
      if (entry.colorKey && valueText.length > 0) {
        spans.push({ start: cursor, end: cursor + valueText.length, colorKey: entry.colorKey });
      }
      cursor += colWidth;
      if (c < columns - 1) {
        cursor += gapWidth;
      }
    }
    const text = parts.join(' '.repeat(gapWidth)).trimEnd();
    lines.push({ text, spans: clampSpans(spans, text.length) });
  }
  return lines;
}

// Build a bordered panel from inner lines.
function buildPanelBox(lines, innerWidth, contentWidth) {
  return buildFramedBox(lines, innerWidth, contentWidth);
}

// Overlay the legend panel onto the grid, the weather entries in their particles' colours.
function applyLegendPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, withWeatherColors(colors, config), config);
}

// The colours with a weather_<type> key per weather particle (display.weather_effects.types), for the legend.
function withWeatherColors(colors, config) {
  const types = (config && config.display && config.display.weather_effects && config.display.weather_effects.types) || {};
  if (!colors || colors.enabled === false) return colors;
  const extra = {};
  for (const [type, look] of Object.entries(types)) {
    if (look && Array.isArray(look.color)) extra[`weather_${type}`] = `\u001b[38;2;${look.color.join(';')}m`;
  }
  return { ...colors, map: { ...colors.map, ...extra } };
}

// Clamp span ranges to a maximum length.
function clampSpans(spans, maxLength) {
  const limit = Math.max(0, Number(maxLength || 0));
  const result = [];
  for (const span of Array.isArray(spans) ? spans : []) {
    if (!span || !span.colorKey) {
      continue;
    }
    const start = Math.max(0, Math.min(limit, Number(span.start || 0)));
    const end = Math.max(0, Math.min(limit, Number(span.end || 0)));
    if (end > start) {
      result.push({ start, end, colorKey: span.colorKey });
    }
  }
  return result;
}

module.exports = { buildLegendPanel, applyLegendPanel, moveLegendPage };
