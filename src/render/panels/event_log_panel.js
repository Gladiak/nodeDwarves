'use strict';

const { buildFramedBox, applyFramedPanel } = require('./panel_frame');
const { clamp } = require('../../utils');
const { fitLine, wrapLine } = require('../format');
const { normalizeEventLogEntry, isDramaEventCategory } = require('../../simulation/narrative/events');
const { createDwarfIdentityCache, resolveDwarfIdentity } = require('../../identity/dwarf_identity');
const { resolvePlace, resolvePlaceLabel, findNearestPlace } = require('../../identity/place_identity');
const { t } = require('../../i18n');
const { seasonName } = require('../../telemetry/calendar');
const { translateEventText, translatePhrase } = require('../event_text');

const FILTER_ORDER = ['all', 'drama'];

const EVENT_IMPORTANCE_LABELS = {
  ambient: 'AMBIENT',
  notable: 'NOTABLE',
  major: 'MAJOR',
  critical: 'CRITICAL',
  legendary: 'LEGENDARY',
};

const IMPORTANCE_COLOR_KEYS = {
  major: 'alert_warning',
  critical: 'alert_critical',
  legendary: 'alert_critical',
};

const CATEGORY_COLOR_KEYS = {
  social: 'dwarf',
  lifecycle: 'dwarf',
  schism: 'hud_header',
  festival: 'brewery',
  myth: 'alchemy_lab',
  warrior: 'armory',
  diplomacy: 'merchant',
  combat: 'alert_warning',
  underrealm: 'underrealm_delver',
  economy: 'workshop',
  world: 'weather_clear',
};

// Build the Event Log panel descriptor when enabled and opened.
function buildEventLogPanel(state, config, runtime) {
  const uiConfig = (config.display && config.display.event_log_panel) || {};
  if (uiConfig.enabled === false) {
    return null;
  }
  const panelState = state && state.ui ? state.ui.eventLog : null;
  if (!panelState || !panelState.open) {
    return null;
  }

  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  if (gridWidth <= 0 || gridHeight <= 0) {
    return null;
  }

  const targetWidth = Number(uiConfig.width || Math.floor(gridWidth * 0.9));
  const targetHeight = Number(uiConfig.height || Math.floor(gridHeight * 0.76));
  const width = clamp(Math.floor(targetWidth), 72, gridWidth);
  const height = clamp(Math.floor(targetHeight), 18, gridHeight);
  const innerWidth = Math.max(1, width - 6);
  const contentWidth = Math.max(1, innerWidth - 1);
  const innerHeight = Math.max(1, height - 2);

  const lines = buildEventLogLines(state, config, contentWidth, innerHeight, panelState);
  const panelLines = buildPanelBox(lines, innerWidth, contentWidth);
  const hits = eventLogHits(lines, contentWidth);
  const x = Math.max(0, Math.floor((gridWidth - width) / 2));
  const y = Math.max(0, Math.floor((gridHeight - height) / 2));

  return {
    lines: panelLines,
    hits,
    x,
    y,
    width,
    height,
  };
}

// Build wrapped content rows for the Event Log panel.
function buildEventLogLines(state, config, width, height, panelState) {
  // Keys live in the key bar of the map frame, so every row holds content.
  const maxContent = Math.max(0, height);
  const lines = [];
  pushLine(lines, t(config, 'panels.event_log.title'), width, 'hud_header');

  const filter = normalizeFilterId(panelState && panelState.filter);
  const allEntries = collectEventEntries(state);
  const filteredEntries = filterEventEntries(allEntries, filter);
  const maxOffset = Math.max(0, filteredEntries.length - 1);
  const offset = clamp(Math.floor(Number(panelState && panelState.offset || 0)), 0, maxOffset);

  pushLine(
    lines,
    t(config, 'panels.event_log.status', { filter: t(config, `panels.event_log.filters.${filter}`),
      position: filteredEntries.length ? offset + 1 : 0, matched: filteredEntries.length }),
    width,
    'weather_clear',
  );
  lines.push({ text: '', colorKey: null, separator: true });

  const availableRows = Math.max(0, maxContent - lines.length);
  const visibleEntries = filteredEntries.slice(offset);
  const bodyRows = [];
  const identityCache = createDwarfIdentityCache();
  if (visibleEntries.length === 0) {
    pushLine(bodyRows, t(config, 'panels.event_log.empty'), width, null);
  } else {
    for (const [index, entry] of visibleEntries.entries()) {
      if (bodyRows.length >= availableRows) {
        break;
      }
      const first = bodyRows.length;
      pushWrappedEventRows(
        bodyRows,
        entry,
        width,
        availableRows - bodyRows.length,
        state,
        config,
        identityCache,
      );
      // Each row knows its entry (0: the one on top), for the window's mouse.
      for (let row = first; row < bodyRows.length; row += 1) bodyRows[row].entry = index;
    }
  }

  const trimmedBody = bodyRows.slice(0, availableRows);
  while (trimmedBody.length < availableRows) {
    trimmedBody.push({ text: '', colorKey: null, separator: false });
  }

  const content = [...lines, ...trimmedBody];
  if (content.length > maxContent) {
    content.splice(maxContent);
  }
  while (content.length < maxContent) {
    content.push({ text: '', colorKey: null, separator: false });
  }
  return content.map((entry) => ({
    text: fitLine(String(entry.text || ''), width),
    colorKey: entry.colorKey || null,
    separator: entry.separator === true,
    hint: entry.hint === true,
    ...(Number.isInteger(entry.entry) ? { entry: entry.entry } : {}),
  }));
}

// The places of the Event Log a pointer can press (DESKTOP.md step 7), in content lines and columns: an entry's rows
// bring it to the top with the keys that scroll there, the top entry's rows send Enter (the lens on its place).
function eventLogHits(lines, width) {
  return lines.flatMap((line, index) => (Number.isInteger(line.entry)
    ? [{ line: index, start: 0, end: width, input: line.entry === 0 ? '\r' : '\x1b[A'.repeat(line.entry) }] : []));
}

// Build normalized event entries from eventLog (fallback to HUD mini-log strings).
function collectEventEntries(state) {
  const log = Array.isArray(state && state.eventLog) ? state.eventLog : [];
  if (log.length > 0) {
    return log
      .map((entry) => normalizeEventLogEntry(entry))
      .filter((entry) => entry && entry.message);
  }
  const miniLog = Array.isArray(state && state.events) ? state.events : [];
  const tick = Math.max(0, Math.floor(Number(state && state.tick || 0)));
  return miniLog
    .map((message) => normalizeEventLogEntry({ tick, message }))
    .filter((entry) => entry && entry.message);
}

// Keep filter id deterministic and bounded.
function normalizeFilterId(value) {
  const id = String(value || 'all').trim().toLowerCase();
  return FILTER_ORDER.includes(id) ? id : 'all';
}

// Apply one log filter mode.
function filterEventEntries(entries, filter) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }
  if (filter === 'drama') {
    return entries.filter((entry) => isDramaEventCategory(entry.category));
  }
  return entries;
}

// The entry at the top of the Event Log view (the one the lens jumps to with Enter), or null.
function eventLogEntryAt(state, panelState) {
  const entries = filterEventEntries(collectEventEntries(state), normalizeFilterId(panelState && panelState.filter));
  if (!entries.length) return null;
  const offset = clamp(Math.floor(Number(panelState && panelState.offset || 0)), 0, entries.length - 1);
  return entries[offset];
}

// Push one colored line entry.
function pushLine(lines, value, width, colorKey = null) {
  lines.push({
    text: fitLine(String(value || ''), width),
    colorKey,
    separator: false,
  });
}

// Push one wrapped event message plus compact structured-fact context.
function pushWrappedEventRows(lines, entry, width, maxRows, state, config, identityCache) {
  if (!entry || maxRows <= 0) {
    return;
  }
  const importance = normalizeImportance(entry.importance);
  const colorKey = IMPORTANCE_COLOR_KEYS[importance]
    || CATEGORY_COLOR_KEYS[entry.category]
    || null;
  const level = t(config, `panels.event_log.importance.${importance}`, null, EVENT_IMPORTANCE_LABELS[importance]);
  const prefix = `${[eventDate(entry.tick, config), `[${level}]`].filter(Boolean).join(' ')} `;
  const safeWidth = Math.max(1, Math.floor(Number(width || 1)));
  const availableMessageWidth = Math.max(1, safeWidth - prefix.length);
  const wrapped = wrapLine(String(translateEventText(entry.message, config, entry) || ''), availableMessageWidth);
  if (wrapped.length === 0) {
    return;
  }
  let count = 0;
  for (let i = 0; i < wrapped.length && count < maxRows; i += 1) {
    const lineText = i === 0
      ? `${prefix}${wrapped[i]}`
      : `${' '.repeat(prefix.length)}${wrapped[i]}`;
    lines.push({
      text: fitLine(lineText, safeWidth),
      colorKey,
      separator: false,
    });
    count += 1;
  }

  const detailPrefix = '  > ';
  const detailWidth = Math.max(1, safeWidth - detailPrefix.length);
  const metadata = buildEventMetadata(entry, state, config, identityCache, detailWidth);
  if (!metadata || count >= maxRows) {
    return;
  }
  const detailRows = wrapLine(metadata, detailWidth);
  for (let i = 0; i < detailRows.length && count < maxRows; i += 1) {
    const lineText = i === 0
      ? `${detailPrefix}${detailRows[i]}`
      : `${' '.repeat(detailPrefix.length)}${detailRows[i]}`;
    lines.push({
      text: fitLine(lineText, safeWidth),
      colorKey,
      separator: false,
    });
    count += 1;
  }
}

// The date of an event in the player's words ("Year 12, winter"), as the dashboard counts the years; '' without seasons.
function eventDate(tick, config) {
  const seasons = (config && config.seasons) || {};
  const order = Array.isArray(seasons.order) ? seasons.order : [];
  const duration = Number(seasons.durationTicks || 0);
  if (!order.length || !(duration > 0)) return '';
  const index = Math.floor(Math.max(0, Number(tick || 0) - 1) / duration);
  return t(config, 'panels.event_log.date', { year: Math.floor(index / order.length) + 1, season: seasonName(order[index % order.length], config) });
}

// Normalize renderer-facing importance without trusting retained or future-version records.
function normalizeImportance(value) {
  const importance = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(EVENT_IMPORTANCE_LABELS, importance)
    ? importance
    : 'ambient';
}

// Build one bounded facts line from actor and location references.
function buildEventMetadata(entry, state, config, identityCache, width) {
  const facts = [];
  const actors = formatEventActors(entry && entry.actors, state, config, identityCache);
  if (actors) {
    facts.push(`${t(config, 'panels.event_log.actors')}: ${actors}`);
  }
  const location = formatEventLocation(entry && entry.location, state, width, config);
  if (location) {
    facts.push(`${t(config, 'panels.event_log.at')}: ${location}`);
  }
  return facts.join(' · ');
}

// Prefer retained display labels while keeping deterministic ID fallbacks.
function formatEventActors(actors, state, config, identityCache) {
  if (!Array.isArray(actors) || actors.length === 0) {
    return '';
  }
  const labels = [];
  for (const actor of actors) {
    if (!actor || typeof actor !== 'object') {
      continue;
    }
    // A name the player can read, never a raw id: an actor without one is left out.
    const identity = actor.kind === 'dwarf' ? resolveDwarfIdentity(actor.id, state, config, { cache: identityCache, snapshot: actor }) : null;
    const label = identity ? (identity.name === 'Unknown' ? '' : identity.displayName)
      : String(translatePhrase(actor.label, config) || structureName(actor.id, config)).trim();
    if (label && !labels.includes(label)) {
      labels.push(label);
    }
  }
  const visible = labels.slice(0, 3);
  const remaining = labels.length - visible.length;
  return remaining > 0 ? `${visible.join(', ')} +${remaining}` : visible.join(', ');
}

// A building's name from its id ("house_133" -> "house"), or ''.
const RAW_ID = /^([a-z][a-z_]*?)_\d+$/;
function structureName(id, config) {
  const match = RAW_ID.exec(String(id || ''));
  return match ? t(config, `events.structures.${match[1]}`, null, '') : '';
}

// Where an event happened, in names: a place with a name of its own, else the building and the village it stands near.
// (Enter opens the lens on the exact cell.)
function formatEventLocation(location, state, width, config = null) {
  if (!location || typeof location !== 'object') {
    return '';
  }
  // An event of the whole world happened everywhere: no place to name.
  if (String(location.scope || '').trim().toLowerCase() === 'world') return '';
  const compact = Number(width || 0) > 0 && Number(width) < 42;
  const kept = String(compact ? location.shortLabel || location.label : location.label || '').trim();
  const retainedLabel = RAW_ID.test(kept) ? '' : kept;
  const label = location.placeId && resolvePlace(state, location.placeId)
    ? resolvePlaceLabel(state, location.placeId, retainedLabel, compact)
    : retainedLabel;
  const scope = String(location.scope || '').trim().toLowerCase();
  let fallback = '';
  if (scope === 'underrealm') {
    const depth = Number(location.depth);
    fallback = Number.isSafeInteger(depth) && depth >= 1 ? t(config, 'panels.places.underrealm_depth', { depth })
      : t(config, 'panels.places.underrealm');
  } else if (scope === 'surface') {
    const village = findNearestPlace(state, location, ['village']);
    const building = structureName(kept, config) || structureName(location.placeId, config);
    const near = village ? t(config, 'panels.event_log.near', { place: compact ? village.shortName || village.name : village.name }) : '';
    fallback = [building, near].filter(Boolean).join(' ') || t(config, 'panels.places.surface');
  }
  return translatePhrase(label, config) || fallback;
}

// Build bordered panel box from inner lines.
function buildPanelBox(lines, innerWidth, contentWidth) {
  return buildFramedBox(lines, innerWidth, contentWidth);
}

// Overlay Event Log panel content onto the current grid.
function applyEventLogPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { buildEventLogPanel, applyEventLogPanel, eventLogEntryAt };
