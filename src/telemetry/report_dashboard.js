'use strict';

// The Colony Report Overview, drawn as a picture rather than rows: a grid of tiles, each with a big number,
// a sparkline of the trend history and one detail line, then the diagnosis (what pulls the colony down and
// holds it up, with the evidence, and the one-year prognosis) in two columns.
// Read-only: lines are { text, spans } inside the panel content width.

const { fitLine } = require('../render/format');
const { translator, maybeT } = require('../i18n');

// One mark set for every status in the report and the map inset, readable without colour: ▲ green = going
// well, ▼ amber = slipping, ! red = act now, · = information only. The shape alone tells the three apart
// (colour-blind players, terminals without colour); the colour repeats it.
const STATUS_COLOR = { good: 'report_good', watch: 'report_watch', bad: 'report_bad', info: 'menu_muted' };
const STATUS_MARK = { good: '▲', watch: '▼', bad: '!', info: '·' };
const STATUS_RANK = { info: 0, good: 1, watch: 2, bad: 3 };
const SPARK = '▁▂▃▄▅▆▇█';
const TILE_GAP = 2;
const MIN_TILE_WIDTH = 26;
const TILE_HEIGHT = 5;
const BORDER_KEY = 'menu_divider';
const HEADING_KEY = 'menu_heading';
const MUTED_KEY = 'menu_muted';
const VALUE_KEY = 'menu_value';

// Worst of several statuses (info < good < watch < bad).
function worst(...statuses) {
  return statuses.filter(Boolean).reduce((a, b) => (STATUS_RANK[b] > STATUS_RANK[a] ? b : a), 'info');
}

// One content line from coloured segments, cut and padded to the width.
function segLine(segments, width) {
  let text = '';
  const spans = [];
  for (const segment of segments) {
    if (!segment || segment.text === undefined || segment.text === null || segment.text === '') continue;
    const part = String(segment.text);
    if (segment.colorKey) spans.push({ start: text.length, end: text.length + part.length, colorKey: segment.colorKey });
    text += part;
  }
  const fitted = fitLine(text, width);
  return {
    text: fitted.padEnd(width),
    spans: spans.map((span) => ({ ...span, end: Math.min(span.end, fitted.length) })).filter((span) => span.end > span.start),
  };
}

// Visible length of a segment list.
function segLength(segments) {
  return segments.reduce((sum, segment) => sum + (segment && segment.text ? String(segment.text).length : 0), 0);
}

// Colour of a value that is better when higher (output against need, months in store).
function floorStatus(value, watch, bad) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'info';
  if (value < bad) return 'bad';
  if (value < watch) return 'watch';
  return 'good';
}

// Colour of a share that is worse when higher (hungry, sick).
function ceilingStatus(value, watch, bad) {
  if (!Number.isFinite(value) || value <= 0) return 'good';
  if (value >= bad) return 'bad';
  if (value >= watch) return 'watch';
  return 'good';
}

// A span of months in words ("4.2 mo", "3 yr").
function shortMonths(value, config = null) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  const tr = translator(config);
  if (value >= 24) return tr('report.span.short_years', { count: Math.round(value / 12) });
  return tr('report.span.short_months', { count: value >= 10 ? Math.round(value) : value.toFixed(1) });
}

// Whole percentage, or -- when unknown.
function percent(value) {
  return value === null || value === undefined || !Number.isFinite(value) ? '--' : `${Math.round(value * 100)}%`;
}

// Series of one history key with the live value appended, as numbers or null.
function series(history, key, current) {
  const values = (Array.isArray(history) ? history : []).map((sample) => {
    const value = sample ? sample[key] : null;
    return value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
  });
  values.push(current === null || current === undefined || !Number.isFinite(current) ? null : current);
  return values;
}

// Years covered by the history window ("5 yr"), or '' when under a year.
function spanLabel(history, tick, yearTicks, config = null) {
  const first = Array.isArray(history) && history[0] ? Number(history[0].tick || 0) : tick;
  const years = Math.floor((tick - first) / Math.max(1, yearTicks));
  return years >= 1 ? translator(config)('report.tiles.span', { count: years }) : '';
}

// Sparkline segments: one block per sample, scaled to [min, max], coloured per point by statusOf.
function sparkline(values, width, scale, statusOf, colorKey) {
  const shown = values.slice(-Math.max(1, width));
  const known = shown.filter((value) => value !== null);
  const min = scale && Number.isFinite(scale.min) ? scale.min : Math.min(...known, 0);
  const max = scale && Number.isFinite(scale.max) ? scale.max : Math.max(...known, min + 1e-9);
  const segments = [];
  for (const value of shown) {
    let char = '·';
    let key = MUTED_KEY;
    if (value !== null) {
      const level = Math.max(0, Math.min(1, (value - min) / Math.max(1e-9, max - min)));
      char = SPARK[Math.round(level * (SPARK.length - 1))];
      key = statusOf ? STATUS_COLOR[statusOf(value)] : colorKey;
    }
    const last = segments[segments.length - 1];
    if (last && last.colorKey === key) last.text += char;
    else segments.push({ text: char, colorKey: key });
  }
  return segments;
}

// Arrow for the change over a year: ▲ up, ▼ down, ▶ steady, coloured by whether up is good.
function trendArrow(values, history, tick, yearTicks, upIsGood, tolerance, statusNow) {
  const list = Array.isArray(history) ? history : [];
  let past = null;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (Number(list[index].tick || 0) <= tick - yearTicks) { past = values[index]; break; }
  }
  const now = values[values.length - 1];
  if (past === null || now === null || past === undefined) return { text: '', colorKey: MUTED_KEY };
  const delta = now - past;
  if (Math.abs(delta) <= tolerance) return { text: ' ▶', colorKey: MUTED_KEY };
  const good = upIsGood ? delta > 0 : delta < 0;
  const warn = !good && statusNow !== 'good';
  return { text: delta > 0 ? ' ▲' : ' ▼', colorKey: good ? STATUS_COLOR.good : warn ? STATUS_COLOR.watch : MUTED_KEY };
}

// Scale of an output-against-need line: from zero to at least 150%, so the 100% line sits mid-height.
function needScale(values) {
  return { min: 0, max: Math.max(1.5, ...values.filter((value) => value !== null)) };
}

// A tile's sparkline row: the line, then the years it covers at the right edge.
function sparkRow(spark, label, width) {
  const room = Math.max(1, width - (label ? label.length + 1 : 0));
  const segments = spark(room);
  if (!label) return segments;
  const pad = Math.max(1, width - segLength(segments) - label.length);
  return [...segments, { text: `${' '.repeat(pad)}${label}`, colorKey: MUTED_KEY }];
}

// A schism phase in words ("fracture"); unknown phases pass through.
function schismPhase(phase, config) {
  return maybeT(config, `report.schism_phases.${phase}`) || phase;
}

// The Overview tiles from the report facts, in priority order.
function buildTiles(facts, assessment) {
  const tr = translator(facts.configForText);
  const muted = (key, before = '', after = '', params = null) => ({ text: `${before}${tr(`report.tiles.${key}`, params)}${after}`, colorKey: MUTED_KEY });
  const v = facts.vitals;
  const t = facts.thresholds;
  const history = facts.history || [];
  const tick = facts.tick;
  const yearTicks = facts.yearTicks;
  const span = spanLabel(history, tick, yearTicks, facts.configForText);
  const row = (id) => [...assessment.vitals, ...assessment.extras].find((entry) => entry && entry.id === id);
  const needStatus = (value) => floorStatus(value, t.sufficiency_watch, t.sufficiency_bad);
  const tiles = [];

  for (const resource of ['food', 'water']) {
    const values = series(history, `${resource}Need`, v[resource]);
    const assessed = row(resource === 'food' ? 'food' : 'water');
    const stored = v[`${resource}Months`];
    tiles.push({
      title: tr(resource === 'food' ? 'report.tiles.food' : 'report.tiles.water'),
      status: assessed ? assessed.status : 'info',
      rows: [
        v[resource] === null
          ? [{ text: '--', colorKey: MUTED_KEY }, muted('first_year', ' ')]
          : [{ text: percent(v[resource]), colorKey: STATUS_COLOR[needStatus(v[resource])] }, muted('of_need', ' '),
            trendArrow(values, history, tick, yearTicks, true, 0.05, needStatus(v[resource]))],
        (width) => sparkRow((room) => sparkline(values, room, needScale(values), needStatus), span, width),
        [muted('store', '', ' '),
          { text: shortMonths(stored, facts.configForText), colorKey: STATUS_COLOR[floorStatus(stored, t.store_watch_months, t.store_bad_months)] }],
      ],
    });
  }

  const populationValues = series(history, 'population', facts.population);
  const trend = facts.populationTrend;
  const change = trend && trend.known ? Math.round(trend.delta) : null;
  tiles.push({
    title: tr('report.tiles.people'),
    status: worst(row('population') && row('population').status, row('housing') && row('housing').status),
    rows: [
      [{ text: String(facts.population), colorKey: VALUE_KEY }, muted('dwarves', ' '),
        change === null ? null : { text: `  ${tr('report.tiles.per_year', { change: `${change > 0 ? '+' : ''}${change}` })}`, colorKey: change < 0 ? STATUS_COLOR.watch : STATUS_COLOR.good }],
      (width) => sparkRow((room) => sparkline(populationValues, room, null, null, 'menu_bar_water'), span, width),
      [{ text: `${facts.stages.adult}`, colorKey: VALUE_KEY }, muted('adult', ' ', ' '),
        { text: `${facts.stages.child}`, colorKey: VALUE_KEY }, muted('kid', ' ', ' '),
        { text: `${facts.stages.elder}`, colorKey: VALUE_KEY }, muted('old', ' ')],
    ],
  });

  const population = Math.max(1, facts.population);
  const sickShares = series(history, 'sickShare', v.sick / population);
  const distress = series(history, 'hungryShare', v.hungry / population)
    .map((value, index) => (value === null ? null : value + (sickShares[index] || 0)));
  const distressStatus = (value) => ceilingStatus(value, t.hungry_watch_share, t.hungry_bad_share);
  const health = row('health');
  // The lode (LODE.md): the way to the Age's end, its line over the years and the time left at the last year's pace.
  const lode = facts.lode;
  if (lode) {
    const extracted = series(history, 'lodeExtracted', lode.extracted);
    tiles.push({
      title: tr('report.tiles.lode'),
      status: 'info',
      rows: [
        [{ text: `${Math.floor(100 * lode.progress)}%`, colorKey: VALUE_KEY }, muted('lode_to_end', ' ')],
        (width) => sparkRow((room) => sparkline(extracted, room, null, null, 'menu_bar_stone'), span, width),
        lode.leftText === null ? [muted('lode_pace_unknown')]
          : [muted('lode_end', '', ' '), { text: lode.leftText, colorKey: VALUE_KEY }],
      ],
    });
  }

  tiles.push({
    title: tr('report.tiles.health'),
    status: worst(health && health.status, v.avoidableDeaths > 0 ? 'watch' : 'good'),
    rows: [
      [{ text: String(v.hungry), colorKey: STATUS_COLOR[ceilingStatus(v.hungry / population, t.hungry_watch_share, t.hungry_bad_share)] },
        muted('hungry', ' ', '  '),
        { text: String(v.sick), colorKey: STATUS_COLOR[ceilingStatus(v.sick / population, t.sick_watch_share, t.sick_bad_share)] },
        muted('sick', ' ')],
      (width) => sparkRow((room) => sparkline(distress, room, { min: 0, max: Math.max(t.hungry_bad_share, ...distress.filter((x) => x !== null)) }, distressStatus), span, width),
      [muted('lost', '', ' '), { text: String(v.avoidableDeaths), colorKey: v.avoidableDeaths > 0 ? STATUS_COLOR.watch : VALUE_KEY },
        muted('born', '  ', ' '), { text: String(v.births), colorKey: VALUE_KEY }],
    ],
  });

  const safety = row('safety');
  const epic = facts.epic || {};
  const epicStats = epic.stats || {};
  const raidStats = (facts.raid && facts.raid.stats) || {};
  const nemeses = Math.max(0, Number(epic.activeNemeses || 0));
  tiles.push({
    title: tr('report.tiles.threats'),
    status: worst(safety && safety.status, nemeses > 0 ? 'watch' : 'good'),
    rows: [
      [{ text: safety ? safety.value : tr('report.safety.calm'), colorKey: STATUS_COLOR[safety ? safety.status : 'good'] }],
      [muted('nemeses', '', ' '), { text: String(nemeses), colorKey: nemeses > 0 ? STATUS_COLOR.watch : VALUE_KEY },
        muted('sieges', '  ', ' '),
        { text: `${Number(epicStats.colonyVictories || 0)}/${Number(epicStats.siegesCompleted || 0)}`, colorKey: VALUE_KEY },
        muted('held', ' ')],
      [muted('raids', '', ' '), { text: String(Number(raidStats.count || 0)), colorKey: VALUE_KEY },
        muted('raid_deaths', '  ', ' '), { text: String(Number(raidStats.deaths || 0)), colorKey: VALUE_KEY }],
    ],
  });

  const schism = facts.schism && facts.schism.enabled !== false ? facts.schism : null;
  const schismRow = row('schism');
  const relations = row('relations');
  const morale = assessment.morale;
  const pressure = schism ? Math.max(0, Math.min(1, Number(schism.pressure || 0))) : 0;
  tiles.push({
    title: tr('report.tiles.society'),
    status: worst(schismRow && schismRow.status, relations && relations.status, morale && morale.status === 'bad' ? 'watch' : morale && morale.status),
    rows: [
      schism
        ? [muted('schism', '', ' '), { text: schismPhase(String(schism.phase || 'concord'), facts.configForText), colorKey: STATUS_COLOR[schismRow ? schismRow.status : 'good'] }]
        : [muted('no_schism')],
      (width) => {
        const label = ` ${percent(pressure)}`;
        const head = muted('pressure', '', ' ');
        const cells = Math.max(1, width - head.text.length - label.length);
        const filled = Math.round(pressure * cells);
        const key = STATUS_COLOR[schismRow ? schismRow.status : 'good'];
        return [head, { text: '█'.repeat(filled), colorKey: key },
          { text: '░'.repeat(cells - filled), colorKey: BORDER_KEY }, { text: label, colorKey: MUTED_KEY }];
      },
      [muted('morale', '', ' '), { text: percent(facts.morale), colorKey: STATUS_COLOR[morale ? morale.status : 'info'] },
        facts.social && facts.social.enabled ? muted('feud', '  ', ' ') : null,
        facts.social && facts.social.enabled ? { text: percent(facts.social.conflictPressure), colorKey: STATUS_COLOR[relations ? relations.status : 'info'] } : null],
    ],
  });

  const climate = facts.climate && facts.climate.current ? facts.climate : null;
  const index = climate ? Number(climate.current.index || 1) : null;
  const omen = climate && Number.isFinite(Number(climate.omen)) ? Number(climate.omen) : null;
  const climateStatus = (value) => (value === null ? 'info' : value >= 0.9 ? 'good' : value >= 0.75 ? 'watch' : 'bad');
  tiles.push({
    title: tr('report.tiles.year'),
    status: climateStatus(index),
    rows: [
      [{ text: tr('report.tiles.year_value', { year: facts.year }), colorKey: VALUE_KEY }, { text: ` · ${facts.seasonLabel || facts.season}`, colorKey: MUTED_KEY }],
      index === null ? [muted('steady_climate')]
        : [muted('climate', '', ' '), { text: `x${index.toFixed(2)}`, colorKey: STATUS_COLOR[climateStatus(index)] },
          climate.current.drought ? { text: ` ${tr('report.tiles.drought')}`, colorKey: STATUS_COLOR.bad } : null],
      omen === null ? [muted('prestige', '', ` ${facts.prestige}`)]
        : [muted('omen', '', ' '), { text: `x${omen.toFixed(2)}`, colorKey: STATUS_COLOR[climateStatus(omen)] },
          muted('next_year', ' ')],
    ],
  });

  const w = facts.workforce;
  const busy = w.working + w.underrealm + w.expedition + (w.guild || 0);
  const mix = facts.jobMix || {};
  const workforce = row('workforce');
  const castes = facts.castes && facts.castes.counts ? facts.castes.counts : null;
  tiles.push({
    title: tr('report.tiles.work'),
    status: workforce ? workforce.status : 'info',
    rows: [
      [{ text: `${busy}`, colorKey: VALUE_KEY }, muted('busy', ' ', '', { adults: w.adults })],
      [muted('gather', '', ' '), { text: String(mix.gather || 0), colorKey: VALUE_KEY },
        muted('build', '  ', ' '), { text: String(mix.build || 0), colorKey: VALUE_KEY },
        muted('other', '  ', ' '), { text: String((mix.mine || 0) + (mix.craft || 0) + (mix.other || 0)), colorKey: VALUE_KEY }],
      castes
        ? [muted('providers', '', ' '), { text: String(castes.providers), colorKey: VALUE_KEY },
          muted('builders', '  ', ' '), { text: String(castes.builders), colorKey: VALUE_KEY }]
        : [muted('idle', '', '', { count: w.idle })],
    ],
  });

  const u = facts.underrealm;
  tiles.push({
    title: tr('report.tiles.frontier'),
    status: 'info',
    rows: [
      !u.enabled ? [muted('no_underrealm')]
        : u.gateFound ? [muted('depth', '', ' '), { text: `${u.unlocked}/${u.maxDepth}`, colorKey: VALUE_KEY }, muted('open', ' ')]
          : [muted('gate_at', '', ' '), { text: String(u.gatePopulation), colorKey: VALUE_KEY }, muted('dwarves', ' ')],
      [facts.temple ? muted('temple', '', ' ') : null,
        facts.temple ? { text: `${facts.temple.stage}/${facts.temple.maxStage}`, colorKey: VALUE_KEY } : null,
        facts.ruins ? muted('ruins', facts.temple ? '  ' : '', ' ') : null,
        facts.ruins ? { text: `${facts.ruins.cleared}/${facts.ruins.rooms}`, colorKey: VALUE_KEY } : null],
      [muted('prestige', '', ' '), { text: String(facts.prestige), colorKey: VALUE_KEY },
        { text: ` ${facts.prestigeRank}`, colorKey: MUTED_KEY }],
    ],
  });
  return tiles;
}

// Draw one tile as TILE_HEIGHT lines of the given width.
function renderTile(tile, width) {
  const inner = Math.max(1, width - 4);
  const title = ` ${STATUS_MARK[tile.status] || '·'} ${tile.title} `;
  const topRule = Math.max(0, width - 3 - title.length);
  const lines = [segLine([
    { text: '┌─', colorKey: BORDER_KEY },
    { text: ` ${STATUS_MARK[tile.status] || '·'}`, colorKey: STATUS_COLOR[tile.status] || MUTED_KEY },
    { text: ` ${tile.title} `, colorKey: HEADING_KEY },
    { text: `${'─'.repeat(topRule)}┐`, colorKey: BORDER_KEY },
  ], width)];
  for (const content of tile.rows) {
    const segments = typeof content === 'function' ? content(inner) : content;
    const body = segLine(segments.filter(Boolean), inner);
    lines.push({
      text: `│ ${body.text} │`,
      spans: [{ start: 0, end: 1, colorKey: BORDER_KEY }, ...body.spans.map((span) => ({ ...span, start: span.start + 2, end: span.end + 2 })),
        { start: width - 1, end: width, colorKey: BORDER_KEY }],
    });
  }
  lines.push(segLine([{ text: `└${'─'.repeat(Math.max(0, width - 2))}┘`, colorKey: BORDER_KEY }], width));
  return lines;
}

// Place rendered tiles side by side (each tile's lines carry its own width).
function joinTiles(rendered, width) {
  const lines = [];
  for (let row = 0; row < TILE_HEIGHT; row += 1) {
    let text = '';
    const spans = [];
    let offset = 0;
    rendered.forEach((tile, index) => {
      if (index > 0) offset += rendered[index - 1][row].text.length + TILE_GAP;
      text = text.padEnd(offset) + tile[row].text;
      spans.push(...tile[row].spans.map((span) => ({ ...span, start: span.start + offset, end: span.end + offset })));
    });
    lines.push({ text: fitLine(text, width).padEnd(width), spans: spans.filter((span) => span.end <= width) });
  }
  return lines;
}

// A section heading line.
function heading(text, width, extra) {
  return segLine([{ text, colorKey: HEADING_KEY }, extra || null], width);
}

// One force or outlook item inside a column: the coloured mark and the text, then the evidence on its own
// indented line in muted type (full), inline and cut to the column (compact) or left out (bare).
function columnItem(item, width, markChar, mode) {
  const mark = markChar || STATUS_MARK[item.status] || '·';
  const head = [{ text: `  ${mark} `, colorKey: STATUS_COLOR[item.status] || MUTED_KEY }, { text: item.text, colorKey: 'menu_text' }];
  if (!item.evidence || mode === 'bare') return [segLine(head, width)];
  if (mode === 'compact') {
    const room = width - segLength(head) - 2;
    if (room < 8) return [segLine(head, width)];
    const evidence = item.evidence.length > room ? `${item.evidence.slice(0, room - 1).trimEnd()}…` : item.evidence;
    return [segLine([...head, { text: `  ${evidence}`, colorKey: MUTED_KEY }], width)];
  }
  return [segLine(head, width), segLine([{ text: `    ${item.evidence}`, colorKey: MUTED_KEY }], width)];
}

// A titled column section; `limit` cuts the items, the rest counted in a muted "+N more" line.
function columnSection(title, items, width, markChar, mode, limit, empty, config = null) {
  const lines = [heading(title, width)];
  if (items.length === 0) {
    lines.push(segLine([{ text: `  ${empty}`, colorKey: MUTED_KEY }], width));
    return lines;
  }
  const shown = items.slice(0, limit);
  for (const item of shown) lines.push(...columnItem(item, width, markChar, mode));
  if (items.length > shown.length) {
    lines.push(segLine([{ text: `    ${translator(config)('report.diagnosis.more', { count: items.length - shown.length })}`, colorKey: MUTED_KEY }], width));
  }
  return lines;
}

// Stack sections with a blank line between them.
function stack(sections, width) {
  const lines = [];
  for (const section of sections) {
    if (lines.length > 0) lines.push(segLine([], width));
    lines.push(...section);
  }
  return lines;
}

// Lay out one column of sections in `room` lines: full evidence first, then inline evidence, then fewer
// items, cutting the lowest-priority section first (spec.priority, higher kept longer), so every section
// keeps its heading and its worst items.
function fitColumn(specs, width, room, config = null) {
  const render = (mode, limits) => stack(specs.map((spec, index) => columnSection(spec.title, spec.items, width, spec.mark, mode, limits[index], spec.empty, config)), width);
  for (const mode of ['full', 'compact']) {
    const lines = render(mode, specs.map(() => Infinity));
    if (lines.length <= room) return lines;
  }
  const limits = specs.map((spec) => spec.items.length);
  const order = specs.map((spec, index) => index).sort((x, y) => Number(specs[x].priority || 0) - Number(specs[y].priority || 0));
  for (;;) {
    const lines = render('compact', limits);
    if (lines.length <= room) return lines;
    const index = order.find((i) => limits[i] > 1);
    if (index === undefined) return lines.slice(0, room);
    limits[index] -= 1;
  }
}

// Two columns side by side, separated by a thin rule.
function joinColumns(left, right, leftWidth, width) {
  const rows = Math.max(left.length, right.length);
  const lines = [];
  for (let row = 0; row < rows; row += 1) {
    const a = left[row] || segLine([], leftWidth);
    const b = right[row] || { text: '', spans: [] };
    const offset = leftWidth + 3;
    lines.push({
      text: fitLine(`${a.text.padEnd(leftWidth)} │ ${b.text}`, width).padEnd(width),
      spans: [...a.spans, { start: leftWidth + 1, end: leftWidth + 2, colorKey: BORDER_KEY },
        ...b.spans.map((span) => ({ ...span, start: span.start + offset, end: span.end + offset }))].filter((span) => span.end <= width),
    });
  }
  return lines;
}

// The diagnosis under the tiles: what pulls the colony down, what holds it up and next year, in two
// columns on wide panels and stacked on narrow ones, fitted to `room` lines.
function buildDiagnosisArea(diagnosis, width, room, config = null) {
  const tr = translator(config);
  const down = { title: tr('report.diagnosis.down'), items: diagnosis.down, mark: null, empty: tr('report.diagnosis.down_empty'), priority: 2 };
  const up = { title: tr('report.diagnosis.up'), items: diagnosis.up, mark: '▲', empty: tr('report.diagnosis.up_empty'), priority: 0 };
  const next = { title: tr('report.diagnosis.next'), items: diagnosis.prognosis, mark: '→', empty: tr('report.diagnosis.next_empty'), priority: 1 };
  if (room <= 0) return [];
  if (width >= 84) {
    const leftWidth = Math.floor((width - 3) / 2);
    const rightWidth = width - leftWidth - 3;
    return joinColumns(fitColumn([down], leftWidth, room, config), fitColumn([up, next], rightWidth, room, config), leftWidth, width);
  }
  return fitColumn([down, up, next], width, room, config);
}

// Overview page body: the status tiles in as many rows as fit, then the diagnosis in the space left.
function buildOverviewBody(facts, assessment, diagnosis, width, height) {
  const columns = Math.max(1, Math.min(3, Math.floor((width + TILE_GAP) / (MIN_TILE_WIDTH + TILE_GAP))));
  const base = Math.floor((width - TILE_GAP * (columns - 1)) / columns);
  const extra = width - TILE_GAP * (columns - 1) - base * columns;
  const tileWidth = (column) => base + (column < extra ? 1 : 0);
  const tiles = buildTiles(facts, assessment);
  const diagnosisMin = 4;
  const tileRows = Math.min(Math.ceil(tiles.length / columns),
    Math.max(0, Math.floor((height - diagnosisMin) / (TILE_HEIGHT + 1))));
  const gap = tileRows * (TILE_HEIGHT + 1) + diagnosisMin <= height ? 1 : 0;
  const lines = [];
  for (let row = 0; row < tileRows; row += 1) {
    const group = tiles.slice(row * columns, (row + 1) * columns).map((tile, column) => renderTile(tile, tileWidth(column)));
    lines.push(...joinTiles(group, width));
    if (gap && row < tileRows - 1) lines.push(segLine([], width));
  }
  if (lines.length > 0 && lines.length + 1 < height) lines.push(segLine([], width));
  return [...lines, ...buildDiagnosisArea(diagnosis, width, Math.max(0, height - lines.length), facts.configForText)];
}

module.exports = { buildOverviewBody, sparkline, STATUS_COLOR, STATUS_MARK };
