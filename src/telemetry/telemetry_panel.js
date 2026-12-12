'use strict';

// In-game telemetry panel ([h]): a plain-language colony report.
// Pages: Overview (tiles with trend sparklines, then what pulls the colony down and holds it up, with
// evidence, and a one-year prognosis), Economy, People, Frontier & Defense, and a Technical page with AI
// and Story Director internals. Facts come from colony_report.js; the Overview is drawn by
// report_dashboard.js from report_diagnosis.js. A tab bar names every page; the other pages lay their
// blocks out as bordered cards like the Overview tiles, and a page taller than the panel scrolls with the
// up/down arrows (scroll position in state.ui.telemetryPanel.scroll, UI state only).

const { buildFramedBox, applyFramedPanel } = require('../render/panels/panel_frame');
const { padRight, clamp } = require('../utils');
const { fitLine, wrapLine } = require('../render/format');
const { buildTelemetrySections } = require('./telemetry');
const {
  STATUS_GOOD,
  STATUS_WATCH,
  STATUS_BAD,
  STATUS_INFO,
  buildColonyReport,
  buildHistorySample,
} = require('./colony_report');
const { buildDiagnosis } = require('./report_diagnosis');
const { buildOverviewBody, STATUS_COLOR, STATUS_MARK } = require('./report_dashboard');
const { translator } = require('../i18n');

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;
const DEFAULT_HISTORY = {
  history_points: 32,
  snapshot_interval_ticks: 120,
};
// Status marks shared with the Overview and Diagnosis pages; the verdict words head every page.
const STATUS_BADGES = Object.fromEntries([STATUS_GOOD, STATUS_WATCH, STATUS_BAD, STATUS_INFO].map((status) => [status, {
  text: STATUS_MARK[status], colorKey: STATUS_COLOR[status], bullet: STATUS_MARK[status],
}]));
const VERDICT_STATUSES = [STATUS_GOOD, STATUS_WATCH, STATUS_BAD, STATUS_INFO];
const TITLE_COLOR_KEY = 'hud_header';
const MUTED_COLOR_KEY = 'menu_muted';
const HEADING_COLOR_KEY = 'menu_heading';
const BORDER_COLOR_KEY = 'menu_divider';
const VALUE_COLOR_KEY = 'menu_value';
const TAB_COLOR_KEY = 'menu_selected';
const LABEL_WIDTH = 14;
const BADGE_WIDTH = 2;
const BAR_WIDTH = 10;
const MAX_VALUE_WIDTH = 42;
const COLUMN_GAP = 2;
const MIN_COLUMN_WIDTH = 52;
const SCROLLBAR_WIDTH = 2;
// Report pages in tab order; their tab names are the locale keys report.tabs.<id>.
const TELEMETRY_PANEL_PAGES = [
  { id: 'overview', drawn: true },
  { id: 'economy' },
  { id: 'people' },
  { id: 'frontier' },
  { id: 'technical' },
];
const TECHNICAL_BLOCKS = [
  { key: 'explainability', text: 'explainability' },
  { key: 'storyDirector', text: 'story_director' },
];

// The overall verdict with its mark ("▲ ALL WELL"), in the config's language.
function verdictText(status, config) {
  const known = VERDICT_STATUSES.includes(status) ? status : STATUS_INFO;
  return `${STATUS_MARK[known]} ${translator(config)(`report.verdict.${known}`)}`;
}

// Return the number of telemetry panel pages.
function getTelemetryPanelPageCount() {
  return TELEMETRY_PANEL_PAGES.length;
}

// Resolve history sampling settings (display.telemetry_panel.dashboard).
function resolveHistoryConfig(config) {
  const panel = config && config.display && config.display.telemetry_panel;
  const source = panel && panel.dashboard && typeof panel.dashboard === 'object' ? panel.dashboard : {};
  const points = Number(source.history_points);
  const interval = Number(source.snapshot_interval_ticks);
  return {
    historyPoints: clamp(Math.floor(Number.isFinite(points) ? points : DEFAULT_HISTORY.history_points), 8, 240),
    snapshotIntervalTicks: Math.max(1, Math.floor(Number.isFinite(interval) ? interval : DEFAULT_HISTORY.snapshot_interval_ticks)),
  };
}

// Record one trend sample every interval, even while the panel is closed (render-only state).
function updateReportHistory(state, config) {
  if (!state || typeof state !== 'object') {
    return [];
  }
  if (!state.renderState || typeof state.renderState !== 'object') {
    state.renderState = {};
  }
  if (!Array.isArray(state.renderState.telemetryReportHistory)) {
    state.renderState.telemetryReportHistory = [];
  }
  const history = state.renderState.telemetryReportHistory;
  const { historyPoints, snapshotIntervalTicks } = resolveHistoryConfig(config);
  const tick = Math.max(0, Math.floor(Number(state.tick || 0)));
  const last = history[history.length - 1];
  if (last && tick < Number(last.tick || 0)) {
    history.length = 0;
  }
  const latest = history[history.length - 1];
  if (!latest || tick - Number(latest.tick || 0) >= snapshotIntervalTicks) {
    history.push(buildHistorySample(state, config));
  }
  while (history.length > historyPoints) {
    history.shift();
  }
  return history;
}

// Build a telemetry panel descriptor when enabled and opened.
function buildTelemetryPanel(state, config, runtime) {
  const uiConfig = (config.display && config.display.telemetry_panel) || {};
  if (uiConfig.enabled === false) {
    return null;
  }
  const history = updateReportHistory(state, config);
  const telemetryState = state && state.ui ? state.ui.telemetryPanel : null;
  if (!telemetryState || !telemetryState.open) {
    return null;
  }
  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  if (gridWidth <= 0 || gridHeight <= 0) {
    return null;
  }
  const targetWidth = Number(uiConfig.width || Math.floor(gridWidth * 0.98));
  const targetHeight = Number(uiConfig.height || Math.floor(gridHeight * 0.98));
  const width = clamp(Math.floor(targetWidth), 70, gridWidth);
  const height = clamp(Math.floor(targetHeight), 24, gridHeight);
  const innerWidth = Math.max(1, width - 6);
  const contentWidth = Math.max(1, innerWidth - 1);
  const innerHeight = Math.max(1, height - 2);
  const pageCount = getTelemetryPanelPageCount();
  const pageIndex = normalizePanelPageIndex(telemetryState.page, pageCount);
  const page = TELEMETRY_PANEL_PAGES[pageIndex];
  const content = buildTelemetryPanelLines(state, config, contentWidth, innerHeight, {
    pageIndex,
    pageCount,
    page,
    history,
    scroll: telemetryState.scroll,
  });
  return {
    lines: buildPanelBox(content.lines, innerWidth, contentWidth),
    hits: content.hits,
    page: pageIndex,
    pageCount,
    scroll: content.scroll,
    maxScroll: content.maxScroll,
    x: Math.max(0, Math.floor((gridWidth - width) / 2)),
    y: Math.max(0, Math.floor((gridHeight - height) / 2)),
    width,
    height,
  };
}

// Move the open report's scroll position by `delta` lines, clamped to the current page; true when the
// report is open (the arrow key belongs to it), false otherwise.
function moveTelemetryPanelScroll(state, config, runtime, delta) {
  const panelState = state && state.ui && state.ui.telemetryPanel;
  if (!panelState || !panelState.open) return false;
  const panel = buildTelemetryPanel(state, config, runtime);
  if (!panel) return false;
  panelState.scroll = clamp(panel.scroll + Math.trunc(Number(delta || 0)), 0, panel.maxScroll);
  return true;
}

// Tab bar: every page by name, the open one on a selection bar like the start menu. Narrow panels drop
// the title, then show only the open page between arrows. `tabs` gives where each tab (or arrow) lies on the line
// ({ start, end, delta }, delta the pages to move to reach it), for the window's mouse (DESKTOP.md step 7).
function buildTabLine(pageIndex, width, config = null) {
  const tr = translator(config);
  const tab = (entry) => tr(`report.tabs.${entry.id}`);
  const build = (prefix) => {
    let text = prefix;
    const spans = prefix ? [{ start: 0, end: prefix.trimEnd().length, colorKey: TITLE_COLOR_KEY }] : [];
    const tabs = [];
    TELEMETRY_PANEL_PAGES.forEach((entry, index) => {
      if (index > 0) text += ' ';
      const start = text.length;
      text += ` ${tab(entry)} `;
      spans.push({ start, end: text.length, colorKey: index === pageIndex ? TAB_COLOR_KEY : MUTED_COLOR_KEY });
      tabs.push({ start, end: text.length, delta: index - pageIndex });
    });
    return { text, spans, tabs };
  };
  for (const prefix of [`${tr('report.title')}   `, '']) {
    const line = build(prefix);
    if (line.text.length <= width) return line;
  }
  const label = ` ${tab(TELEMETRY_PANEL_PAGES[pageIndex])} `;
  const text = `< ${label} >  ${pageIndex + 1}/${TELEMETRY_PANEL_PAGES.length}`;
  return { text, spans: [{ start: 2, end: 2 + label.length, colorKey: TAB_COLOR_KEY }, { start: 2 + label.length, end: text.length, colorKey: MUTED_COLOR_KEY },
    { start: 0, end: 1, colorKey: MUTED_COLOR_KEY }],
  tabs: [{ start: 0, end: 1, delta: -1 }, { start: 3 + label.length, end: 4 + label.length, delta: 1 }] };
}

// The places of the report a pointer can press, in content lines and columns: each tab sends the page keys that
// open it (the open tab nothing).
function tabHits(tabLine) {
  return (tabLine.tabs || []).filter((tab) => tab.delta !== 0).map((tab) => ({ line: 0, start: tab.start, end: tab.end,
    input: (tab.delta > 0 ? '\x1b[C' : '\x1b[D').repeat(Math.abs(tab.delta)) }));
}

// A scrollbar down the right edge of the visible body: a thin track and a thumb sized to the view.
function addScrollbar(lines, width, scroll, maxScroll, total) {
  const view = lines.length;
  const thumb = Math.max(1, Math.round(view * view / Math.max(1, total)));
  const top = maxScroll > 0 ? Math.round(scroll / maxScroll * (view - thumb)) : 0;
  return lines.map((line, index) => {
    const onThumb = index >= top && index < top + thumb;
    const text = `${padRight(fitLine(line.text || '', width - SCROLLBAR_WIDTH), width - 1)}${onThumb ? '┃' : '│'}`;
    return { text, spans: [...(line.spans || []), { start: width - 1, end: width, colorKey: onThumb ? HEADING_COLOR_KEY : BORDER_COLOR_KEY }] };
  });
}

// Build content lines (tabs, header, page body) for the telemetry panel; the keys are in the map's key bar; returns the lines and
// the clamped scroll position with its maximum.
function buildTelemetryPanelLines(state, config, width, height, context) {
  const { page, pageIndex } = context;
  let cachedSections = null;
  const getSections = () => {
    if (!cachedSections) {
      cachedSections = buildTelemetrySections(state, config, Math.max(40, Math.floor(width / 2)));
    }
    return cachedSections;
  };
  const reportPageId = page.id === 'technical' || page.drawn ? 'status' : page.id;
  const report = buildColonyReport(reportPageId, state, config, {
    history: context.history,
    getSections,
  });
  const badge = STATUS_BADGES[report.overall] || STATUS_BADGES[STATUS_INFO];
  const top = [];
  const tabLine = buildTabLine(pageIndex, width, config);
  top.push(tabLine);
  const overallText = verdictText(report.overall, config);
  const headerRoom = Math.max(0, width - overallText.length - 2);
  const options = Array.isArray(report.headerOptions) && report.headerOptions.length ? report.headerOptions : [report.header];
  const headerText = `${fitLine(options.find((option) => option.length <= headerRoom) || options[options.length - 1], headerRoom).trimEnd()}`;
  const headerLine = `${padRight(headerText, Math.max(0, width - overallText.length))}${overallText}`;
  top.push({
    text: fitLine(headerLine, width),
    spans: [{ start: 0, end: headerText.length, colorKey: MUTED_COLOR_KEY },
      { start: Math.max(0, width - overallText.length), end: width, colorKey: badge.colorKey }],
  });
  if (!page.drawn && report.summary) {
    for (const row of wrapLine(report.summary, width)) {
      top.push(entryWithSpan(row, width, badge.colorKey));
    }
  }
  top.push({ separator: true });

  // Keys live in the key bar of the map frame, so every row below the header holds content.
  const maxContent = Math.max(0, height);
  const available = Math.max(0, maxContent - top.length);
  const layout = (bodyWidth) => {
    if (page.drawn) {
      return buildOverviewBody(report.facts, report.assessment, buildDiagnosis(report.facts, report.assessment), bodyWidth, available);
    }
    const blocks = page.id === 'technical' ? [buildClockBlock(report.facts, config), ...buildTechnicalBlocks(getSections(), config)] : report.blocks;
    return layoutBlocks(blocks, bodyWidth);
  };
  let body = layout(width);
  let scroll = 0;
  let maxScroll = 0;
  if (body.length > available && !page.drawn && available > 0) {
    body = layout(Math.max(1, width - SCROLLBAR_WIDTH));
    maxScroll = Math.max(0, body.length - available);
    const wanted = Math.floor(Number(context.scroll || 0));
    scroll = clamp(Number.isFinite(wanted) ? wanted : 0, 0, maxScroll);
    body = addScrollbar(body.slice(scroll, scroll + available), width, scroll, maxScroll, body.length);
  }
  const lines = [...top, ...body.slice(0, available)];
  while (lines.length < maxContent) {
    lines.push({ text: '', spans: [] });
  }
  lines.length = Math.min(lines.length, maxContent);
  return {
    scroll,
    maxScroll,
    hits: maxContent > 0 ? tabHits(tabLine).filter((hit) => hit.end <= width) : [],
    lines: lines.map((entry) => ({
      text: fitLine(entry.text || '', width),
      colorKey: null,
      separator: entry.separator === true,
      hint: entry.hint === true,
      spans: clampSpans(entry.spans, width),
    })),
  };
}

// The colony clock behind the header's words: ticks, season length left, closed cycles and prestige points.
function buildClockBlock(facts, config = null) {
  const tr = translator(config);
  const next = facts.nextRenown;
  const prestige = next
    ? tr('report.technical.prestige', { points: facts.prestige, rank: facts.prestigeRank, next: next.name, min: next.min })
    : tr('report.technical.prestige_top', { points: facts.prestige, rank: facts.prestigeRank });
  return {
    title: tr('report.technical.clock'),
    plain: [
      tr('report.technical.tick', { tick: facts.tick, year: facts.yearTicks }),
      tr('report.technical.season_left', { season: facts.seasonLabel, ticks: facts.seasonTicksLeft }),
      tr('report.technical.cycles', { age: facts.age, count: facts.cyclesCompleted }),
      prestige,
    ],
  };
}

// Build Technical page blocks from the detailed telemetry sections.
function buildTechnicalBlocks(sections, config = null) {
  const tr = translator(config);
  return TECHNICAL_BLOCKS
    .filter((spec) => sections && sections[spec.key])
    .map((spec) => ({
      title: tr(`report.technical.${spec.text}.title`),
      intro: tr(`report.technical.${spec.text}.intro`),
      plain: (sections[spec.key].rows || []).map((row) => String(row || '').replace(ANSI_PATTERN, '')),
    }));
}

// Lay out report blocks as cards in one or two columns (each card goes under the shorter column).
function layoutBlocks(blocks, width) {
  const safeWidth = Math.max(1, Math.floor(Number(width || 1)));
  const columnCount = Math.floor((safeWidth - COLUMN_GAP) / 2) >= MIN_COLUMN_WIDTH ? 2 : 1;
  const columnWidth = columnCount === 2 ? Math.floor((safeWidth - COLUMN_GAP) / 2) : safeWidth;
  const rendered = (Array.isArray(blocks) ? blocks : [])
    .map((block) => renderCard(block, columnCount === 2 ? columnWidth : safeWidth))
    .filter((lines) => lines.length > 0);
  if (columnCount === 1) {
    return joinBlocks(rendered);
  }
  const columns = [[], []];
  for (const lines of rendered) {
    const target = columns[0].length <= columns[1].length ? 0 : 1;
    if (columns[target].length > 0) {
      columns[target].push({ text: '', spans: [] });
    }
    columns[target].push(...lines);
  }
  const rows = Math.max(columns[0].length, columns[1].length);
  const merged = [];
  const offset = safeWidth - columnWidth;
  for (let index = 0; index < rows; index += 1) {
    const left = columns[0][index] || { text: '', spans: [] };
    const right = columns[1][index] || { text: '', spans: [] };
    merged.push({
      text: `${padRight(left.text, offset)}${right.text}`,
      spans: [
        ...(left.spans || []),
        ...(right.spans || []).map((span) => ({ ...span, start: span.start + offset, end: span.end + offset })),
      ],
    });
  }
  return merged;
}

// Stack rendered blocks vertically with one blank line between them.
function joinBlocks(rendered) {
  const out = [];
  for (const lines of rendered) {
    if (out.length > 0) {
      out.push({ text: '', spans: [] });
    }
    out.push(...lines);
  }
  return out;
}

// Status of a whole card: the worst of its rows and bullet lines (info when none has a verdict).
function cardStatus(block) {
  const rank = { [STATUS_BAD]: 3, [STATUS_WATCH]: 2, [STATUS_GOOD]: 1 };
  const statuses = [...(block.rows || []), ...(block.lines || [])].map((item) => item && item.status).filter((status) => rank[status]);
  return statuses.reduce((worst, status) => (rank[status] > (rank[worst] || 0) ? status : worst), STATUS_INFO);
}

// Render one block as a card like the Overview tiles: a border titled with the card's mark, then the
// intro, status rows, bullet lines or plain lines inside.
function renderCard(block, width) {
  if (!block) {
    return [];
  }
  const inner = Math.max(8, width - 4);
  const content = renderBlockContent(block, inner);
  const status = cardStatus(block);
  const mark = STATUS_MARK[status] || '·';
  const title = fitLine(String(block.title || '').toUpperCase(), Math.max(1, width - 9)).trimEnd();
  const rule = Math.max(0, width - 7 - title.length);
  const topText = `┌─ ${mark} ${title} ${'─'.repeat(rule)}┐`;
  const lines = [{
    text: topText,
    spans: [{ start: 0, end: 2, colorKey: BORDER_COLOR_KEY }, { start: 3, end: 4, colorKey: STATUS_COLOR[status] || MUTED_COLOR_KEY },
      { start: 5, end: 5 + title.length, colorKey: HEADING_COLOR_KEY }, { start: 5 + title.length, end: topText.length, colorKey: BORDER_COLOR_KEY }],
  }];
  for (const line of content) {
    const body = padRight(fitLine(line.text || '', inner), inner);
    lines.push({
      text: `│ ${body} │`,
      spans: [{ start: 0, end: 1, colorKey: BORDER_COLOR_KEY },
        ...(line.spans || []).map((span) => ({ ...span, start: span.start + 2, end: Math.min(inner, span.end) + 2 })),
        { start: inner + 3, end: inner + 4, colorKey: BORDER_COLOR_KEY }],
    });
  }
  lines.push({ text: `└${'─'.repeat(inner + 2)}┘`, spans: [{ start: 0, end: inner + 4, colorKey: BORDER_COLOR_KEY }] });
  return lines;
}

// Inside of a card: the intro in muted type, then status rows, bullet lines or plain lines.
function renderBlockContent(block, width) {
  const lines = [];
  if (block.intro) {
    for (const row of wrapLine(block.intro, width)) {
      lines.push(entryWithSpan(row, width, MUTED_COLOR_KEY));
    }
  }
  if (Array.isArray(block.rows)) {
    lines.push(...renderStatusRows(block.rows, width));
  }
  if (Array.isArray(block.lines)) {
    lines.push(...renderBulletLines(block.lines, width));
  }
  if (Array.isArray(block.plain)) {
    for (const raw of block.plain) {
      for (const row of wrapLine(raw, width)) {
        lines.push({ text: fitLine(row, width), spans: [] });
      }
    }
    if (block.plain.length === 0) {
      lines.push({ text: '-', spans: [] });
    }
  }
  return lines;
}

// Colour of a row's value: its status colour, or the plain value colour for information rows.
function valueColor(status) {
  return status === STATUS_GOOD || status === STATUS_WATCH || status === STATUS_BAD ? STATUS_COLOR[status] : VALUE_COLOR_KEY;
}

// Render aligned status rows: label, mark, (bar), value coloured by status, then the meaning in muted type.
function renderStatusRows(rows, width) {
  const hasBar = rows.some((row) => row && row.bar !== undefined);
  const barWidth = hasBar ? BAR_WIDTH + 1 : 0;
  const valueWidth = Math.min(
    MAX_VALUE_WIDTH,
    Math.max(8, ...rows.map((row) => String(row && row.value || '').length)),
  );
  const prefixWidth = LABEL_WIDTH + BADGE_WIDTH + barWidth;
  const lines = [];
  for (const row of rows) {
    if (!row) {
      continue;
    }
    const badge = STATUS_BADGES[row.status] || STATUS_BADGES[STATUS_INFO];
    const label = padRight(fitLine(String(row.label || ''), LABEL_WIDTH - 1), LABEL_WIDTH);
    const badgeText = padRight(badge.text, BADGE_WIDTH);
    const value = String(row.value || '');
    const note = String(row.note || '');
    const head = `${label}${badgeText}`;
    const spans = [{ start: LABEL_WIDTH, end: LABEL_WIDTH + badge.text.length, colorKey: badge.colorKey }];
    if (hasBar) spans.push(...barSpans(row.bar, row.status, head.length));
    const prefix = `${head}${hasBar ? buildBar(row.bar) : ''}`;
    const valueColorKey = valueColor(row.status);
    const inline = `${prefix}${padRight(value, valueWidth)}  ${note}`.trimEnd();
    if (inline.length <= width && value.length <= valueWidth) {
      const noteStart = prefix.length + valueWidth + 2;
      spans.push({ start: prefix.length, end: prefix.length + value.length, colorKey: valueColorKey });
      if (note) {
        spans.push({ start: noteStart, end: noteStart + note.length, colorKey: MUTED_COLOR_KEY });
      }
      lines.push({ text: fitLine(inline, width), spans });
      continue;
    }
    const valueRows = wrapLine(value, Math.max(8, width - prefixWidth));
    valueRows.forEach((valueRow, index) => {
      const lead = index === 0 ? prefix : ' '.repeat(prefix.length);
      lines.push({
        text: fitLine(`${lead}${valueRow}`, width),
        spans: [...(index === 0 ? spans : []), { start: lead.length, end: lead.length + valueRow.length, colorKey: valueColorKey }],
      });
    });
    if (note) {
      const indent = Math.min(LABEL_WIDTH + BADGE_WIDTH, Math.max(0, width - 20));
      for (const noteRow of wrapLine(note, Math.max(8, width - indent))) {
        const text = `${' '.repeat(indent)}${noteRow}`;
        lines.push({ text: fitLine(text, width), spans: [{ start: indent, end: text.length, colorKey: MUTED_COLOR_KEY }] });
      }
    }
  }
  return lines;
}

// Render bullet lines (status-colored marker + wrapped text).
function renderBulletLines(items, width) {
  const lines = [];
  for (const item of items) {
    const badge = STATUS_BADGES[item && item.status] || STATUS_BADGES[STATUS_INFO];
    const marker = padRight(badge.bullet, 2);
    const rows = wrapLine(String(item && item.text || ''), Math.max(8, width - marker.length));
    rows.forEach((row, index) => {
      const text = `${index === 0 ? marker : '  '}${row}`;
      lines.push({
        text: fitLine(text, width),
        spans: index === 0 ? [{ start: 0, end: badge.bullet.length, colorKey: badge.colorKey }] : [],
      });
    });
  }
  return lines;
}

// Filled cells of a ratio bar (full at or above 100%), or null when the ratio is unknown.
function barFill(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(Number(ratio))) {
    return null;
  }
  return clamp(Math.round(Number(ratio) * BAR_WIDTH), 0, BAR_WIDTH);
}

// A fixed-width bar of block cells and a light track, with one trailing space.
function buildBar(ratio) {
  const filled = barFill(ratio);
  if (filled === null) {
    return ' '.repeat(BAR_WIDTH + 1);
  }
  return `${'█'.repeat(filled)}${'░'.repeat(BAR_WIDTH - filled)} `;
}

// Colour spans of a bar at `start`: the filled part in the row's status colour, the track muted.
function barSpans(ratio, status, start) {
  const filled = barFill(ratio);
  if (filled === null) {
    return [];
  }
  return [{ start, end: start + filled, colorKey: valueColor(status) }, { start: start + filled, end: start + BAR_WIDTH, colorKey: BORDER_COLOR_KEY }];
}

// Build one full-width line colored by a single span.
function entryWithSpan(text, width, colorKey) {
  const fitted = fitLine(String(text || ''), width);
  return { text: fitted, spans: [{ start: 0, end: fitted.trimEnd().length, colorKey }] };
}

// Normalize telemetry page index into a safe wrapped range.
function normalizePanelPageIndex(value, pageCount) {
  const size = Math.max(1, Number(pageCount || 1));
  const numeric = Math.floor(Number(value || 0));
  if (!Number.isFinite(numeric)) {
    return 0;
  }
  return ((numeric % size) + size) % size;
}

// Clamp color spans to line bounds.
function clampSpans(spans, maxLength) {
  if (!Array.isArray(spans) || spans.length === 0 || maxLength <= 0) {
    return [];
  }
  const out = [];
  for (const span of spans) {
    if (!span || !span.colorKey) {
      continue;
    }
    const start = Math.max(0, Math.floor(Number(span.start || 0)));
    const end = Math.min(maxLength, Math.ceil(Number(span.end || 0)));
    if (end > start) {
      out.push({ start, end, colorKey: String(span.colorKey) });
    }
  }
  return out;
}

// Build an ASCII framed panel from content lines.
function buildPanelBox(lines, innerWidth, contentWidth) {
  return buildFramedBox(lines, innerWidth, contentWidth);
}

// Overlay the telemetry panel onto the current grid.
function applyTelemetryPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { buildTelemetryPanel, applyTelemetryPanel, getTelemetryPanelPageCount, moveTelemetryPanelScroll };
