'use strict';

const { fitLine } = require('../format');
const { dimCell } = require('../colors');
const { getShadowDim } = require('./panel_frame');
const { resolveReportThresholds } = require('../../telemetry/colony_report');
const { collectVitals } = require('../../telemetry/vitals');
const { ageName, ageShort, seasonLabel, seasonName } = require('../../telemetry/calendar');
const { translator, slugKey } = require('../../i18n');
const { STATUS_COLOR, STATUS_MARK } = require('../../telemetry/report_dashboard');
const { lodeView } = require('../../simulation/economy/lode');

const DEFAULT_FOCUS = {
  enabled: false,
  compact_inset_on_critical: false,
  emphasize_inset_frame: true,
};

// Clamp inset highlight spans to the visible line length.
function clampInsetSpans(spans, maxLength) {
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
    if (end <= start) {
      continue;
    }
    out.push({
      start,
      end,
      colorKey: String(span.colorKey),
    });
  }
  return out;
}

// Resolve alert/focus settings from the active color profile (the alert block only feeds the report
// thresholds the counters share with the Colony Report).
function resolveInsetThemeState(colors) {
  const rawAlerts = colors && colors.alerts ? colors.alerts : {};
  const rawFocus = colors && colors.focus ? colors.focus : {};

  return {
    alerts: rawAlerts,
    focus: {
      enabled: rawFocus.enabled === true,
      compact_inset_on_critical: rawFocus.compact_inset_on_critical === true,
      emphasize_inset_frame: rawFocus.emphasize_inset_frame !== false,
    },
  };
}

// Check if at least one underrealm deep raid is currently active.
function hasActiveDeepRaid(state) {
  const raids = state
    && state.underrealm
    && state.underrealm.deepFaction
    && state.underrealm.deepFaction.activeRaidsByDepth;
  if (!raids || typeof raids !== 'object') {
    return false;
  }
  return Object.values(raids).some((entry) => entry && Number(entry.ticksRemaining || 0) > 0);
}

// Resolve one alert color key from a semantic severity level.
function getAlertColorKey(level) {
  if (level === 'critical') {
    return STATUS_COLOR.bad;
  }
  if (level === 'warning') {
    return STATUS_COLOR.watch;
  }
  return STATUS_COLOR.good;
}

// Resolve the currently active weather id for inset display.
function resolveInsetWeatherType(state, config) {
  const weatherConfig = config && config.weather ? config.weather : {};
  if (weatherConfig.enabled === false) {
    return 'off';
  }
  const type = state && state.weather && state.weather.type
    ? String(state.weather.type)
    : String(weatherConfig.default || 'clear');
  return type.trim().toLowerCase() || 'clear';
}

// Resolve a compact ASCII weather token for the inset runtime line.
function resolveInsetWeatherToken(weatherType) {
  const type = String(weatherType || 'clear').toLowerCase();
  if (type === 'off') {
    return 'Off';
  }
  if (type.includes('storm') || type.includes('thunder')) {
    return 'Storm';
  }
  if (type.includes('rain') || type.includes('shower') || type.includes('drizzle')) {
    return 'Rain';
  }
  if (type.includes('drought') || type.includes('heat') || type.includes('hot')) {
    return 'Drought';
  }
  if (type.includes('cold') || type.includes('snow') || type.includes('frost') || type.includes('blizzard')) {
    return 'Cold';
  }
  if (type.includes('fog') || type.includes('mist') || type.includes('haze')) {
    return 'Fog';
  }
  if (type.includes('wind') || type.includes('gust')) {
    return 'Wind';
  }
  if (type.includes('clear') || type.includes('sun')) {
    return 'Clear';
  }
  return 'Mild';
}

// Resolve weather color key used by the inset weather token.
function resolveInsetWeatherColorKey(weatherType) {
  const type = String(weatherType || 'clear').toLowerCase();
  if (type.includes('rain') || type.includes('shower') || type.includes('drizzle')) {
    return 'weather_rain';
  }
  if (type.includes('storm') || type.includes('thunder')) {
    return 'weather_storm';
  }
  if (type.includes('drought') || type.includes('heat') || type.includes('hot')) {
    return 'weather_drought';
  }
  if (type.includes('cold') || type.includes('snow') || type.includes('frost') || type.includes('blizzard')) {
    return 'weather_cold';
  }
  return 'weather_clear';
}

// Resolve the compact visible-loop timing token supplied by the terminal runtime.
function resolveTimeControlsToken(timeControls) {
  if (!timeControls || timeControls.enabled === false) return '';
  const label = String(timeControls.effectiveLabel || timeControls.selectedLabel || '1x');
  if (timeControls.pendingStep) return 'STEP';
  if (timeControls.pauseReason === 'manual') return 'PAUSE';
  if (timeControls.pauseReason === 'auto') return 'HOLD';
  if (timeControls.autoProtection && timeControls.autoProtection.mode === 'slow') {
    return `AUTO:${label}`;
  }
  return label;
}


// Alert level of the colony from the same vitals the counters show, plus raids on the hold: each
// trouble carries its own level, the worst one sets the panel's.
function resolveInsetAlertState(state, facts) {
  const { vitals, reportThresholds: report, population } = facts;
  const troubles = [];
  const add = (level, text) => troubles.push({ level, text });
  const deepRaidActive = hasActiveDeepRaid(state);
  if (deepRaidActive) add('critical', 'deep raid');
  if (state && state.raid && state.raid.active) add('critical', 'raid');
  const share = (count) => (population > 0 ? count / population : 0);
  if (vitals.hungry > 0 && share(vitals.hungry) >= report.hungry_bad_share) add('critical', 'hunger');
  else if (vitals.hungry > 0 && share(vitals.hungry) >= report.hungry_watch_share) add('warning', 'hunger');
  if (vitals.foodMonths !== null && vitals.foodMonths < report.store_bad_months) add('critical', 'food store empty');
  else if (vitals.foodMonths !== null && vitals.foodMonths < report.store_watch_months) add('warning', 'food store low');
  if (vitals.sick > 0 && share(vitals.sick) >= report.sick_bad_share) add('critical', 'sickness');
  else if (vitals.sick > 0 && share(vitals.sick) >= report.sick_watch_share) add('warning', 'sickness');
  // Water comes in all year round, so output a little under need is no trouble while the store holds (E338).
  if (vitals.water !== null && vitals.water < report.sufficiency_bad && vitals.waterMonths !== null && vitals.waterMonths < report.store_watch_months) {
    add('warning', 'low water output');
  }
  if (vitals.food !== null && vitals.food < report.sufficiency_bad) add('warning', 'low food output');
  const level = troubles.some((entry) => entry.level === 'critical') ? 'critical' : troubles.length > 0 ? 'warning' : 'stable';
  return {
    level,
    colorKey: getAlertColorKey(level),
    deepRaidActive,
    reasons: troubles.filter((entry) => entry.level === level).concat(troubles.filter((entry) => entry.level !== level))
      .map((entry) => entry.text),
  };
}

// Status row: a coloured mark (the Colony Report's set) and a short sentence ("All is well", "Danger: hunger, sickness"); as many
// reasons as fit the width, then the rest counted ("+2") when the count still fits.
function describeInsetStatus(alertState, width = Infinity, tr = translator(null)) {
  if (!alertState || alertState.level === 'stable') return { marker: STATUS_MARK.good, text: tr('hud.inset.all_well'), colorKey: STATUS_COLOR.good };
  const critical = alertState.level === 'critical';
  const prefix = `${tr(critical ? 'hud.inset.danger' : 'hud.inset.watch')} `;
  const reasons = (Array.isArray(alertState.reasons) && alertState.reasons.length > 0 ? alertState.reasons : ['trouble'])
    .map((reason) => tr(`hud.inset.troubles.${slugKey(reason)}`, null, reason));
  const room = width - 2 - prefix.length;
  let text = reasons[0];
  let shown = 1;
  while (shown < reasons.length) {
    const next = `${text}, ${reasons[shown]}`;
    if (next.length > room) break;
    text = next;
    shown += 1;
  }
  if (shown < reasons.length && `${text} +${reasons.length - shown}`.length <= room) text += ` +${reasons.length - shown}`;
  return critical
    ? { marker: STATUS_MARK.bad, text: `${prefix}${text}`, colorKey: STATUS_COLOR.bad }
    : { marker: STATUS_MARK.watch, text: `${prefix}${text}`, colorKey: STATUS_COLOR.watch };
}

// Capitalize the first letter of a label.
function capitalize(value) {
  const text = String(value || '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Collect the facts the inset shows, without touching game state.
function collectInsetFacts(state, config, themeState, options) {
  const seasonOrder = Array.isArray(config && config.seasons && config.seasons.order) && config.seasons.order.length > 0
    ? config.seasons.order : ['spring', 'summer', 'autumn', 'winter'];
  const seasonGlobal = Math.max(0, Number(state && state.season ? state.season.globalIndex : 0));
  const dwarves = Array.isArray(state && state.dwarves) ? state.dwarves : [];
  const ages = { adults: 0, children: 0, elders: 0 };
  for (const dwarf of dwarves) {
    const stage = dwarf && dwarf.lifeStage ? dwarf.lifeStage : '';
    if (stage === 'child') ages.children += 1;
    else if (stage === 'elder') ages.elders += 1;
    else ages.adults += 1;
  }
  const underrealm = state && state.underrealm ? state.underrealm : null;
  const underrealmEnabled = Boolean(underrealm && underrealm.enabled !== false);
  const activeDepth = Math.max(0, Number(underrealm && underrealm.activeDepth || 0));
  const weatherType = resolveInsetWeatherType(state, config);
  const tr = translator(config);
  const facts = {
    config,
    tr,
    tick: Math.max(0, Number(state && state.tick || 0)),
    season: capitalize(seasonName(state && state.season && state.season.name ? state.season.name : seasonOrder[seasonGlobal % seasonOrder.length], config)),
    year: Math.floor(seasonGlobal / Math.max(1, seasonOrder.length)) + 1,
    cycle: Math.max(0, Number(state && state.cycleStats && state.cycleStats.count || 0)),
    seasonLabel: state && state.season && state.season.name ? seasonLabel(state.season, config) : '',
    population: dwarves.length,
    ages,
    vitals: collectVitals(state, config),
    reportThresholds: resolveReportThresholds(config),
    weatherToken: resolveInsetWeatherToken(weatherType),
    weatherColorKey: resolveInsetWeatherColorKey(weatherType),
    view: activeDepth > 0 ? tr('hud.inset.depth', { depth: activeDepth }) : tr('hud.inset.surface'),
    deep: underrealmEnabled ? `${Math.max(0, Number(underrealm.maxUnlockedDepth || 0))}/${Math.max(0, Number(underrealm.maxDepth || 0))}` : null,
    timeToken: resolveTimeControlsToken(options.timeControls),
    timeControls: options.timeControls || null,
    lode: lodeView(state, config),
    coins: state && state.trade ? Math.round(Number(state.trade.coins) || 0) : null,
  };
  facts.alertState = resolveInsetAlertState(state, facts);
  return facts;
}

// One inset row: segments of text with optional colour keys, cut to the width.
function insetRow(segments, width) {
  let text = '';
  const spans = [];
  for (const segment of segments) {
    if (!segment || !segment.text) continue;
    const part = String(segment.text);
    if (segment.colorKey) spans.push({ start: text.length, end: text.length + part.length, colorKey: segment.colorKey });
    text += part;
  }
  const fitted = fitLine(text, width);
  return { text: fitted, spans: clampInsetSpans(spans, fitted.length) };
}

// Colour of a value that is better when higher (output against need, months in store).
function floorColorKey(value, watch, bad) {
  if (value === null) return 'menu_muted';
  if (value < bad) return STATUS_COLOR.bad;
  if (value < watch) return STATUS_COLOR.watch;
  return 'menu_value';
}

// Colour of a head count that is worse when higher, judged as a share of the colony.
function shareColorKey(count, population, watch, bad) {
  const share = population > 0 ? count / population : 0;
  if (count > 0 && share >= bad) return STATUS_COLOR.bad;
  if (count > 0 && share >= watch) return STATUS_COLOR.watch;
  return 'menu_value';
}

// Counter rows from labelled values: the widest label set that fits, values coloured only when they warn.
function insetCounterRow(variants, width) {
  const chosen = variants.find((parts) => parts.map((part) => part.label + part.value).join('').length <= width)
    || variants[variants.length - 1];
  return insetRow(chosen.flatMap((part) => [
    { text: part.label, colorKey: 'menu_muted' },
    { text: part.value, colorKey: part.colorKey },
  ]), width);
}

// "Food 112%  Water 98%  Store 4.2mo": output against need over the last year and food in store.
function buildSupplyRow(facts, width) {
  const { vitals, reportThresholds: report } = facts;
  const percent = (value) => (value === null ? '--' : `${Math.round(value * 100)}%`);
  const months = vitals.foodMonths === null ? '--' : facts.tr('hud.inset.months', {
    value: vitals.foodMonths >= 10 ? Math.round(vitals.foodMonths) : vitals.foodMonths.toFixed(1) });
  const food = { value: percent(vitals.food), colorKey: floorColorKey(vitals.food, report.sufficiency_watch, report.sufficiency_bad) };
  const water = { value: percent(vitals.water), colorKey: floorColorKey(vitals.water, report.sufficiency_watch, report.sufficiency_bad) };
  const store = { value: months, colorKey: floorColorKey(vitals.foodMonths, report.store_watch_months, report.store_bad_months) };
  const label = (key) => facts.tr(`hud.inset.${key}`);
  return insetCounterRow([
    [{ label: `${label('food')} `, ...food }, { label: `  ${label('water')} `, ...water }, { label: `  ${label('store')} `, ...store }],
    [{ label: `${label('food')} `, ...food }, { label: ` ${label('water')} `, ...water }, { label: ` ${label('store')} `, ...store }],
    [{ label: `${label('food_short')} `, ...food }, { label: ` ${label('water_short')} `, ...water }, { label: ` ${label('store_short')} `, ...store }],
  ], width);
}

// "Hungry 3  Sick 2  Avoidable deaths 1": dwarves in distress now and lives lost this cycle.
function buildPeopleRow(facts, width) {
  const { vitals, reportThresholds: counters, population } = facts;
  const hungry = { value: String(vitals.hungry), colorKey: shareColorKey(vitals.hungry, population, counters.hungry_watch_share, counters.hungry_bad_share) };
  const sick = { value: String(vitals.sick), colorKey: shareColorKey(vitals.sick, population, counters.sick_watch_share, counters.sick_bad_share) };
  const deaths = { value: String(vitals.avoidableDeaths), colorKey: 'menu_value' };
  const label = (key) => facts.tr(`hud.inset.${key}`);
  return insetCounterRow([
    [{ label: `${label('hungry')} `, ...hungry }, { label: `  ${label('sick')} `, ...sick }, { label: `  ${label('avoidable_deaths')} `, ...deaths }],
    [{ label: `${label('hungry')} `, ...hungry }, { label: ` ${label('sick')} `, ...sick }, { label: ` ${label('avoidable_deaths')} `, ...deaths }],
    [{ label: `${label('hungry')} `, ...hungry }, { label: ` ${label('sick')} `, ...sick }, { label: ` ${label('lost')} `, ...deaths }],
  ], width);
}

// Inset rows in display order, each with a priority for short terminals (lower is kept first).
function buildInsetRows(facts, width, focusCritical) {
  const alertState = facts.alertState;
  const timeKey = facts.timeControls && facts.timeControls.autoProtection
    || facts.timeToken === 'PAUSE' || facts.timeToken === 'HOLD' ? 'alert_warning' : 'menu_value';
  const tr = facts.tr || translator(null);
  const token = facts.timeToken && /^(STEP|PAUSE|HOLD)$/.test(facts.timeToken) ? tr(`hud.inset.time.${facts.timeToken.toLowerCase()}`)
    : facts.timeToken && facts.timeToken.startsWith('AUTO:') ? `${tr('hud.inset.time.auto')}:${facts.timeToken.slice(5)}` : facts.timeToken;
  const time = token ? `▶ ${token}` : '';
  const year = tr('hud.inset.year', { year: facts.year });
  const yearShort = tr('hud.inset.year_short', { year: facts.year });
  const dateOptions = [
    `${facts.seasonLabel || facts.season} · ${year} · ${ageName(facts.cycle, facts.config)}`,
    `${facts.seasonLabel || facts.season} · ${yearShort} · ${ageShort(facts.cycle, facts.config)}`,
    `${facts.season} · ${yearShort} · ${ageShort(facts.cycle, facts.config)}`,
    `${facts.season} ${yearShort}`,
  ];
  const date = dateOptions.find((option) => option.length + time.length + 2 <= width) || dateOptions[dateOptions.length - 1];
  const dateGap = Math.max(1, width - date.length - time.length);
  const { adults, children, elders } = facts.ages;
  const ageOptions = [`  (${tr('hud.inset.ages', { adults, children, elders })})`, `  (${adults}/${children}/${elders})`, ''];
  const head = `${tr('hud.inset.dwarves')} ${facts.population}`;
  const ages = ageOptions.find((option) => head.length + option.length <= width);
  const weatherLabel = tr(`hud.inset.weather.${slugKey(facts.weatherToken === 'Clear' ? 'Clear sky' : facts.weatherToken)}`, null,
    facts.weatherToken === 'Clear' ? 'Clear sky' : facts.weatherToken);
  // Weather, the view, the depths opened, the lode's way to the Age's end and, with money, the treasury; the view and
  // then the depths give way when the row is too narrow, the lode and the treasury stay.
  const weatherPart = { text: weatherLabel, colorKey: facts.weatherColorKey };
  const viewPart = { text: facts.view, colorKey: 'menu_text' };
  const deepPart = facts.deep ? { text: tr('hud.inset.deep', { deep: facts.deep }), colorKey: alertState.deepRaidActive ? STATUS_COLOR.bad : 'menu_text' } : null;
  const lodePart = facts.lode ? { text: tr('hud.inset.lode', { pct: Math.floor(100 * facts.lode.progress) }), colorKey: 'menu_value' } : null;
  const coinPart = facts.coins === null ? null : { text: tr('hud.inset.coins', { coins: facts.coins.toLocaleString(tr('guild.number_locale')) }), colorKey: 'menu_heading' };
  const weatherOptions = [[weatherPart, viewPart, deepPart, lodePart, coinPart], [weatherPart, deepPart, lodePart, coinPart],
    [weatherPart, lodePart, coinPart], [weatherPart, coinPart]]
    .map((parts) => parts.filter(Boolean));
  const weather = weatherOptions.find((parts) => parts.reduce((sum, part, index) => sum + part.text.length + (index ? 3 : 0), 0) <= width)
    || weatherOptions[weatherOptions.length - 1];
  const status = describeInsetStatus(alertState, width, tr);
  const rows = [
    { priority: 0, line: insetRow([{ text: date, colorKey: 'menu_heading' }, { text: ' '.repeat(dateGap) }, { text: time, colorKey: timeKey }], width) },
    { priority: 2, line: insetRow([{ text: `${tr('hud.inset.dwarves')} `, colorKey: 'menu_muted' }, { text: String(facts.population), colorKey: 'menu_value' },
      { text: ages, colorKey: 'menu_muted' }], width) },
    { priority: 3, line: buildSupplyRow(facts, width) },
    { priority: 4, line: buildPeopleRow(facts, width) },
    { priority: 5, line: insetRow(weather.map((part, index) => ({ text: `${index ? ' · ' : ''}${part.text}`, colorKey: part.colorKey })), width) },
    { priority: 1, line: insetRow([{ text: `${status.marker} `, colorKey: status.colorKey }, { text: status.text, colorKey: status.colorKey }], width) },
  ];
  // In a crisis the status moves up, right under the date.
  if (focusCritical) rows.splice(1, 0, rows.pop());
  return rows;
}

// Concise inset rows that fit the available height, highest priority first, display order kept.
function buildMapInsetLines(state, config, width, height, themeState, options = {}) {
  const facts = { ...collectInsetFacts(state, config, themeState, options), themeState };
  const safeHeight = Math.max(0, Math.floor(Number(height || 0)));
  const focus = themeState && themeState.focus ? themeState.focus : DEFAULT_FOCUS;
  const focusCritical = focus.enabled && focus.compact_inset_on_critical && facts.alertState.level === 'critical';
  const rows = buildInsetRows(facts, width, focusCritical);
  const kept = new Set(rows.map((row, index) => ({ row, index })).sort((a, b) => a.row.priority - b.row.priority)
    .slice(0, safeHeight).map((entry) => entry.index));
  return { lines: rows.filter((_, index) => kept.has(index)).map((row) => row.line), alertState: facts.alertState, facts };
}

// Draw the inset in the start menu's panel style: solid panel, gold border with the title on top, the
// tick on the bottom border, and a drop shadow over the map.
function applyMapInsetPanel(grid, state, config, runtime, colors, frameSymbols, options = {}) {
  const inset = runtime && runtime.mapInset;
  if (!inset) return;
  const minX = Math.max(0, Math.floor(Number(inset.x || 0)));
  const minY = Math.max(0, Math.floor(Number(inset.y || 0)));
  const width = Math.max(0, Math.floor(Number(inset.width || 0)));
  const height = Math.max(0, Math.floor(Number(inset.height || 0)));
  if (width < 6 || height < 3) return;
  const maxX = minX + width - 1;
  const maxY = minY + height - 1;
  const symbols = frameSymbols && typeof frameSymbols === 'object' ? frameSymbols
    : { horizontal: '-', vertical: '|', topLeft: '+', topRight: '+', bottomLeft: '+', bottomRight: '+' };
  const contentWidth = Math.max(1, width - 4);
  const themeState = resolveInsetThemeState(colors);
  const insetData = buildMapInsetLines(state, config, contentWidth, height - 2, themeState, options);
  const alertState = insetData.alertState;
  const focusState = themeState.focus || DEFAULT_FOCUS;
  const alertFrame = focusState.enabled && focusState.emphasize_inset_frame && alertState.level !== 'stable';
  const enabled = Boolean(colors && colors.enabled !== false);
  const map = (colors && colors.map) || {};
  const reset = (colors && colors.reset) || '\x1b[0m';
  const put = (x, y, char, key, backgroundKey = 'menu_background') => {
    if (!grid[y] || grid[y][x] === undefined) return;
    grid[y][x] = enabled ? `${map[key] || map.menu_text || ''}${map[backgroundKey] || map.menu_background || ''}${char}${reset}` : char;
  };
  const write = (x, y, text, key, backgroundKey) => Array.from(String(text)).forEach((char, index) => put(x + index, y, char, key, backgroundKey));
  const borderKey = alertFrame ? alertState.colorKey : 'menu_border';

  for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) put(x, y, ' ', 'menu_text');
  put(minX, minY, symbols.topLeft, borderKey); put(maxX, minY, symbols.topRight, borderKey);
  put(minX, maxY, symbols.bottomLeft, borderKey); put(maxX, maxY, symbols.bottomRight, borderKey);
  for (let x = minX + 1; x < maxX; x += 1) { put(x, minY, symbols.horizontal, borderKey); put(x, maxY, symbols.horizontal, borderKey); }
  for (let y = minY + 1; y < maxY; y += 1) { put(minX, y, symbols.vertical, borderKey); put(maxX, y, symbols.vertical, borderKey); }

  const title = fitLine(` ${String(inset.title || 'ᚦ NodeDwarves ᛞ')} `, Math.max(0, width - 4));
  write(minX + Math.max(1, Math.floor((width - title.length) / 2)), minY, title, alertFrame ? alertState.colorKey : 'menu_heading');

  // Bottom border: the tick for reference (the keys live in the key bar of the map frame).
  const tick = ` T ${insetData.facts.tick} `;
  if (width - 4 >= tick.length) write(maxX - 1 - tick.length, maxY, tick, 'menu_muted');

  insetData.lines.forEach((line, row) => {
    const y = minY + 1 + row;
    if (y >= maxY) return;
    const text = String(line.text || '');
    for (let col = 0; col < text.length && col < contentWidth; col += 1) {
      const span = (line.spans || []).find((entry) => col >= entry.start && col < entry.end);
      put(minX + 2 + col, y, text[col], span ? span.colorKey : 'menu_text');
    }
  });

  if (!enabled) return;
  const dim = getShadowDim(config);
  for (let y = minY + 1; y <= maxY + 1; y += 1) if (grid[y] && grid[y][maxX + 1] !== undefined) grid[y][maxX + 1] = dimCell(grid[y][maxX + 1], dim);
  if (grid[maxY + 1]) for (let x = minX + 1; x <= maxX; x += 1) if (grid[maxY + 1][x] !== undefined) grid[maxY + 1][x] = dimCell(grid[maxY + 1][x], dim);
}

module.exports = { applyMapInsetPanel, buildMapInsetLines };
