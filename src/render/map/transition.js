'use strict';

const { buildFramedBox, applyFramedPanel } = require('../panels/panel_frame');
const { clamp } = require('../../utils');
const { fitLine, wrapLine } = require('../format');
const { t } = require('../../i18n');
const { translateEventText, translateChapterTitle, translateTransitionMessage } = require('../event_text');
const { collectVitals } = require('../../telemetry/vitals');
const { ageName } = require('../../telemetry/calendar');
const { getPopulationPeak } = require('../../simulation/people/population');
const { lodeView } = require('../../simulation/economy/lode');

// Facts of the Age that ends, read before the reset and kept by the transition for its panel: its length, the
// colony at its end and at its peak, births and deaths, the deepest floor opened and the share of the lode worked
// out. Read-only.
function buildAgeSummary(state, config) {
  const vitals = collectVitals(state, config);
  const ticks = Math.max(0, Number(state && state.tick || 0));
  const underrealm = (state && state.underrealm) || null;
  const underrealmOn = Boolean(config && config.underrealm && config.underrealm.enabled && underrealm);
  const lode = lodeView(state, config);
  return {
    cycle: Math.max(0, Number(state && state.cycleStats && state.cycleStats.count || 0)),
    ticks,
    years: Math.max(1, Math.round(ticks / Math.max(1, vitals.yearTicks))),
    population: vitals.population,
    peak: getPopulationPeak(state),
    births: vitals.births,
    deaths: vitals.deaths,
    avoidable: vitals.avoidableDeaths,
    depth: underrealmOn ? Math.max(0, Number(underrealm.maxUnlockedDepth || 0)) : null,
    maxDepth: underrealmOn ? Math.max(0, Number(underrealm.maxDepth || 0)) : null,
    lodePct: lode && lode.reserve > 0 ? Math.round((100 * lode.extracted) / lode.reserve) : null,
  };
}

// Event texts name dwarves with their id for the panels that look them up (`<dwarf_11>`); the transition panel
// only tells the story, so the ids are left out.
function withoutIds(text) {
  return String(text || '').replace(/\s*<[A-Za-z]+_[0-9]+>/g, '');
}

// Apply a diagonal fade mask to the map grid.
function applyTransitionMask(grid, transition, runtime) {
  if (!grid || !transition || !transition.active) {
    return;
  }
  const width = Math.max(0, Number(runtime.gridWidth || 0));
  const height = Math.max(0, Number(runtime.gridHeight || 0));
  if (width === 0 || height === 0) {
    return;
  }

  const maxDiag = (width - 1) + (height - 1);
  const progress = clamp(Number(transition.progress || 0), 0, 1);
  const phase = transition.phase;

  let threshold = maxDiag;
  let inclusive = true;

  if (phase === 'fadeIn') {
    threshold = Math.floor(progress * maxDiag);
    inclusive = false;
  } else if (phase === 'fadeOut') {
    threshold = Math.floor(maxDiag - progress * maxDiag);
    inclusive = true;
  } else if (phase === 'hold') {
    threshold = -1;
    inclusive = true;
  }

  for (let y = 0; y < height; y += 1) {
    const row = grid[y];
    if (!row) {
      continue;
    }
    for (let x = 0; x < width; x += 1) {
      const diag = x + y;
      const shouldMask = inclusive ? diag >= threshold : diag > threshold;
      if (shouldMask && row[x] !== undefined) {
        row[x] = ' ';
      }
    }
  }
}

// Build a transition panel descriptor when enabled.
function buildTransitionPanel(state, config, runtime) {
  const uiConfig = (config.display && config.display.transition_panel) || {};
  if (uiConfig.enabled === false) {
    return null;
  }
  const transition = state && state.ui ? state.ui.transition : null;
  if (!transition || !transition.active || !transition.showPanel) {
    return null;
  }

  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  if (gridWidth <= 0 || gridHeight <= 0) {
    return null;
  }

  const targetWidth = Number(uiConfig.width || 70);
  const targetHeight = Number(uiConfig.height || 9);
  const width = clamp(Math.floor(targetWidth), 36, gridWidth);
  const height = clamp(Math.floor(targetHeight), 7, gridHeight);
  const innerWidth = Math.max(1, width - 6);
  const contentWidth = Math.max(1, innerWidth - 1);
  const innerHeight = Math.max(1, height - 2);

  const message = String(translateTransitionMessage(transition.message, config) || t(config, 'panels.transition.default_message'));
  const lines = buildTransitionLines(
    message,
    transition.chronicleSummary,
    transition.legacySummary,
    contentWidth,
    innerHeight,
    config,
    transition.ageSummary || null,
  );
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

// Build inner lines for the transition panel.
function buildTransitionLines(message, chronicleSummary, legacySummary, width, height, config = null, ageSummary = null) {
  // The key hint keeps the last row.
  const maxContent = Math.max(1, Number(height || 1) - 1);
  const content = [];

  const title = ageSummary
    ? t(config, 'panels.transition.title_age', { age: ageName(ageSummary.cycle, config) }).toUpperCase()
    : t(config, 'panels.transition.title');
  pushLine(content, title, width, 'hud_header');
  content.push({ text: '', colorKey: null });

  const wrapped = wrapLine(message, width);
  const remaining = Math.max(1, maxContent - content.length);
  for (let i = 0; i < wrapped.length && i < remaining; i += 1) {
    pushLine(content, wrapped[i], width);
  }

  if (ageSummary && content.length < maxContent - 1) {
    content.push({ text: '', colorKey: null });
    const parts = [t(config, 'panels.transition.age_years', { count: ageSummary.years })];
    if (ageSummary.lodePct !== null) parts.push(t(config, 'panels.transition.age_lode', { pct: ageSummary.lodePct }));
    if (ageSummary.depth !== null) {
      parts.push(t(config, 'panels.transition.age_depth', { depth: ageSummary.depth, max: ageSummary.maxDepth }));
    }
    const facts = [
      parts.join(' · '),
      t(config, 'panels.transition.age_people', { population: ageSummary.population, peak: ageSummary.peak }),
      t(config, 'panels.transition.age_lives', { births: ageSummary.births, deaths: ageSummary.deaths,
        avoidable: ageSummary.avoidable }),
    ];
    for (const fact of facts) {
      for (const line of wrapLine(fact, width)) {
        if (content.length >= maxContent) break;
        pushLine(content, line, width);
      }
    }
  }

  if (chronicleSummary && content.length < maxContent) {
    content.push({ text: '', colorKey: null });
    pushLine(
      content,
      t(config, 'panels.transition.cycle_legacy', { claims: Number(chronicleSummary.claimCount || 0),
        chapters: Number(chronicleSummary.chapterCount || 0) }),
      width,
      'hud_header',
    );
    for (const highlight of Array.isArray(chronicleSummary.highlights) ? chronicleSummary.highlights : []) {
      const legacySlots = legacySummary ? 1 : 0;
      if (content.length >= maxContent - legacySlots) break;
      const summaryLine = `${translateChapterTitle(highlight.chapter, config)}: ${withoutIds(translateEventText(highlight.text, config))}`;
      const summaryWrapped = wrapLine(summaryLine, width);
      for (const line of summaryWrapped) {
        if (content.length >= maxContent - legacySlots) break;
        pushLine(content, line, width);
      }
    }
  }

  if (legacySummary && content.length < maxContent) {
    pushLine(
      content,
      t(config, 'panels.transition.world_legacy', { records: Number(legacySummary.records || 0),
        echoes: Number(legacySummary.echoes || 0), memorials: Number(legacySummary.memorials || 0),
        nemeses: Number(legacySummary.nemeses || 0) }),
      width,
      'hud_header',
    );
  }

  while (content.length < maxContent) {
    content.push({ text: '', colorKey: null });
  }
  content.push({ text: t(config, 'panels.transition.hint'), colorKey: null, hint: true });

  return content.map((entry) => ({
    text: fitLine(entry.text, width),
    colorKey: entry.colorKey || null,
    hint: Boolean(entry.hint),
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

// Overlay the transition panel onto the grid.
function applyTransitionPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { applyTransitionMask, buildTransitionPanel, applyTransitionPanel, buildAgeSummary };
