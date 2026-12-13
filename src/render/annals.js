'use strict';

// The Annals on the start menu (`LIFE_SIM.md` 5.2): the hall, a timeline of every colony with a page, each colony a
// band of its Ages drawn as their population curves, the chosen Age's map, the narrator's opening and its main facts
// below; the book of one colony, an Age on two pages (its map and numbers, its Chronicle by chapter) turned with the
// arrows; and the Age's notable dwarves with their deeds. Drawn inside the menu's own panel (`renderStartMenu` with
// `drawPanel`), from the records of `src/session/annals.js`. The facts are the Chronicle's own texts in the player's
// language; the narrator writes only each Age's opening, from its numbers. Pure, read-only, never `Math.random`.

const { t, languageOf } = require('../i18n');
const { ageName } = require('../telemetry/calendar');
const { resolveYearTicks } = require('../telemetry/vitals');
const { translateEventText } = require('./event_text');
const { mapBackground } = require('./map/cartography');
const { hasBackgroundColor } = require('./colors');
const { clip, wrapText, sparkline, drawKeycaps, drawTitleDivider } = require('./start_menu');
const { decodeStyle, CHAPTER_IDS, IMPORTANCE } = require('../session/annals');

const DOT = '·';
const DWARF = '☻';
const POINTER = '►';
const EIGHTHS = '▁▂▃▄▅▆▇█';
// Esc before the extras, so a narrow panel that drops keys from the end still shows the way back.
const HALL_KEYS = [['↑↓', 'colony'], ['←→', 'age'], ['Enter', 'read'], ['Esc', 'back'], ['N', 'notables'], ['E', 'export']];
const BOOK_KEYS = [['←→', 'turn'], ['↑↓', 'scroll'], ['Esc', 'hall'], ['N', 'notables'], ['E', 'export']];
const NOTABLE_KEYS = [['↑↓', 'choose'], ['←→', 'age'], ['Esc', 'back'], ['E', 'export']];
const EMPTY_KEYS = [['Esc', 'back']];
// The largest panel the Annals open (the map studio's poster cards are as wide).
const MAX_PANEL_WIDTH = 180;
const MAX_PANEL_HEIGHT = 56;
// Year marks on the timeline's scale, the smallest step whose labels stand apart.
const YEAR_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];

// The menu model of the Annals screen for `renderStartMenu`: a panel of its own and the wheel's keys.
function annalsModel(view, config, width, height) {
  const panel = annalsPanel(width, height);
  return {
    screen: 'annals', items: [], selected: 0, keys: [],
    panelWidth: panel.width, panelHeight: panel.height,
    wheel: view.records.length ? { up: '\x1b[A', down: '\x1b[B' } : null,
    drawPanel: (ui) => drawAnnals(ui, view, config),
  };
}

// The Annals' panel: the hall, the book or the notable dwarves.
function drawAnnals(ui, view, config) {
  const record = view.records[view.colony] || null;
  const age = record ? record.ages[view.age] || null : null;
  const frame = panelFrame(ui);
  if (!record || !age) return drawEmpty(ui, frame, config, view);
  if (view.mode === 'book') return drawBook(ui, frame, config, view, record, age);
  if (view.mode === 'notables') return drawNotables(ui, frame, config, view, record, age);
  return drawHall(ui, frame, config, view, record, age);
}

// The panel's rows: the title at the top, the keys at the bottom with the message and a rule above them.
function panelFrame(ui) {
  const top = ui.panel.top + 1;
  const keys = ui.panel.top + ui.panel.height - 2;
  const compact = ui.panel.height < 18;
  return { top, keys, message: keys - 1, rule: compact ? null : keys - 2, bottom: keys - (compact ? 2 : 3) };
}

// The keys, the message and the rule above them.
function drawFooter(ui, frame, config, list, message) {
  if (frame.rule !== null) ui.put(ui.x, frame.rule, '─'.repeat(ui.innerWidth), 'menu_divider', 'menu_background');
  if (message) {
    const text = clip(message, ui.innerWidth);
    ui.put(ui.x + Math.floor((ui.innerWidth - Array.from(text).length) / 2), frame.message, text, 'menu_value', 'menu_background');
  }
  drawKeycaps(ui, frame.keys, list.map(([key, id]) => [key, t(config, `menu.annals.keys.${id}`)]));
}

// No colony has a page yet.
function drawEmpty(ui, frame, config, view) {
  drawTitleDivider(ui, frame.top, t(config, 'menu.annals.title'));
  const lines = wrapText(t(config, 'menu.annals.empty'), Math.max(10, Math.min(ui.innerWidth, 64)));
  const y0 = frame.top + Math.max(2, Math.floor((frame.bottom - frame.top - lines.length) / 2));
  lines.forEach((line, index) => centerAt(ui, ui.x, y0 + index, ui.innerWidth, line, 'menu_muted'));
  drawFooter(ui, frame, config, EMPTY_KEYS, view.message);
}

// ---------- the hall: the timeline ----------

// Every colony as a band of its Ages along a shared scale of years, the chosen Age's page below.
function drawHall(ui, frame, config, view, record, age) {
  drawTitleDivider(ui, frame.top, t(config, 'menu.annals.title'));
  const { x } = ui; const width = ui.innerWidth;
  const space = frame.bottom - frame.top;
  const chartRows = space >= 30 ? 3 : space >= 16 ? 2 : 1;
  const band = chartRows + 1;
  const detail = space >= 30 ? Math.floor(space * 0.48) : space >= 16 ? Math.max(5, Math.floor(space * 0.4)) : Math.max(2, space - band - 3);
  // The bands take the rows they need, up to their share; the Age's detail gets the rest.
  const bandsRoom = Math.min(Math.max(band, space - detail - 2), view.records.length * (band + 1));
  const shown = Math.max(1, Math.min(view.records.length, Math.floor((bandsRoom + 1) / (band + 1))));
  const first = Math.max(0, Math.min(view.colony - Math.floor(shown / 2), view.records.length - shown));
  const nameWidth = Math.max(10, Math.min(22, Math.floor(width * 0.18)));
  const scaleX = x + nameWidth + 2;
  const scaleWidth = Math.max(4, width - nameWidth - 3);
  const yearTicks = resolveYearTicks(config);
  const longest = Math.max(yearTicks, ...view.records.map((entry) => colonyTicks(entry)));
  const column = (tick) => scaleX + Math.round(Math.min(1, tick / longest) * (scaleWidth - 1));
  let y = frame.top + 1;
  drawYearScale(ui, scaleX, scaleWidth, y, longest, yearTicks, config);
  y += 1;
  for (let index = first; index < first + shown; index += 1) {
    drawColonyBand(ui, config, view, index, y, chartRows, nameWidth, column);
    y += band + 1;
  }
  if (first > 0) ui.put(x + width - 1, frame.top + 2, '▲', 'menu_muted', 'menu_background');
  if (first + shown < view.records.length) ui.put(x + width - 1, y - 2, '▼', 'menu_muted', 'menu_background');
  const detailTop = frame.top + 2 + bandsRoom;
  ui.put(x, detailTop, '─'.repeat(width), 'menu_divider', 'menu_background');
  drawAgeDetail(ui, config, record, age, x, detailTop + 1, width, frame.bottom - detailTop);
  drawFooter(ui, frame, config, HALL_KEYS, view.message);
}

// The scale of years above the bands.
function drawYearScale(ui, x, width, y, longest, yearTicks, config) {
  const years = longest / yearTicks;
  const step = YEAR_STEPS.find((value) => (value / years) * width >= 7) || YEAR_STEPS[YEAR_STEPS.length - 1];
  ui.put(x - 1 - Array.from(t(config, 'menu.annals.years_axis')).length, y, t(config, 'menu.annals.years_axis'), 'menu_muted', 'menu_background');
  for (let year = 0; year * yearTicks <= longest; year += step) {
    const at = x + Math.round(((year * yearTicks) / longest) * (width - 1));
    const label = `╷${year}`;
    if (at + Array.from(label).length <= x + width) ui.put(at, y, label, 'menu_muted', 'menu_background');
  }
}

// One colony's band: its name and kind of world, then each Age's population curve in eighth blocks, its name below.
function drawColonyBand(ui, config, view, index, y, chartRows, nameWidth, column) {
  const record = view.records[index];
  const chosen = index === view.colony;
  const x = ui.x;
  if (chosen) ui.put(x - 1, y + Math.min(1, chartRows - 1), POINTER, 'menu_selected', 'menu_background');
  ui.put(x + 1, y + Math.min(1, chartRows - 1), clip(record.name || t(config, 'menu.annals.unnamed'), nameWidth - 1),
    chosen ? 'menu_heading' : 'menu_text', 'menu_background');
  const kind = record.archetype ? t(config, `legend.export.archetypes.${record.archetype}`, null, record.archetype) : '';
  const note = record.saveDeleted ? t(config, 'menu.annals.page_kept') : kind;
  if (chartRows >= 2) ui.put(x + 1, y + Math.min(2, chartRows), clip(note, nameWidth - 1), 'menu_muted', 'menu_background');
  if (ui.hits) ui.hits.push({ x, y, width: nameWidth + 1, height: chartRows + 1, input: colonyInput(view, index), priority: 3 });
  const peak = Math.max(1, ...record.ages.map((age) => age.numbers.peak), ...record.ages.flatMap((age) => age.curve.map((point) => point[1])));
  let start = 0;
  record.ages.forEach((age, ageIndex) => {
    const x0 = column(start);
    const x1 = Math.max(x0 + 1, column(start + age.ticks));
    const selected = chosen && ageIndex === view.age;
    const key = selected ? 'menu_selected' : age.ended ? 'menu_bar_population' : 'menu_better';
    const background = selected ? 'menu_selected_background' : 'menu_background';
    const values = age.curve.length ? age.curve.map((point) => point[1]) : [age.numbers.population];
    for (let c = 0; c < x1 - x0; c += 1) {
      const value = values[Math.min(values.length - 1, Math.floor((c * values.length) / (x1 - x0)))] || 0;
      const level = Math.round((value / peak) * chartRows * 8);
      for (let row = 0; row < chartRows; row += 1) {
        const fill = Math.max(0, Math.min(8, level - (chartRows - 1 - row) * 8));
        ui.put(x0 + c, y + row, fill ? EIGHTHS[fill - 1] : ' ', key, background);
      }
    }
    if (age.ended) for (let row = 0; row < chartRows; row += 1) ui.put(x1, y + row, '┃', 'menu_ornament', 'menu_background');
    else ui.put(x1, y + chartRows - 1, '▸', 'menu_better', 'menu_background');
    ui.put(x0, y + chartRows, `│${clip(ageName(age.cycle, config), Math.max(0, x1 - x0 - 1))}`,
      selected ? 'menu_heading' : 'menu_muted', 'menu_background');
    if (ui.hits) {
      ui.hits.push({ x: x0, y, width: Math.max(1, x1 - x0), height: chartRows + 1,
        input: selected ? '\r' : `${colonyInput(view, index)}${ageInput(chosen ? view.age : record.ages.length - 1, ageIndex)}`, priority: 2 });
    }
    start += age.ticks;
  });
}

// The keys that bring colony `index` to the selection (its last Age chosen).
function colonyInput(view, index) {
  const delta = index - view.colony;
  return (delta > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(delta));
}

// The keys that move the chosen Age from `from` to `to`.
function ageInput(from, to) {
  return (to > from ? '\x1b[C' : '\x1b[D').repeat(Math.abs(to - from));
}

// The chosen Age's page in the hall: its map on the left when there is room, its name, numbers, the narrator's
// opening, its main facts and champions.
function drawAgeDetail(ui, config, record, age, x, y, width, rows) {
  if (rows < 2) return;
  let textX = x; let textWidth = width;
  if (age.map && rows >= 8 && width >= 90) {
    const size = fitMap(age.map, Math.floor(width * 0.42) - 2, rows - 2);
    drawStoredMap(ui, config, age.map, x, y, size.columns, size.rows);
    textX = x + size.columns + 5; textWidth = width - size.columns - 5;
  }
  const bottom = y + rows - 1;
  let at = y;
  ui.put(textX, at, clip(`${holdName(config, record, age)} ${DOT} ${ageName(age.cycle, config)}`.toUpperCase(), textWidth), 'menu_heading', 'menu_background');
  at += 1;
  if (at <= bottom) ui.put(textX, at, clip(ageMeta(config, age), textWidth), 'menu_muted', 'menu_background');
  at += 2;
  for (const line of wrapText(narratorOpening(config, record, age), textWidth)) {
    if (at > bottom) return;
    ui.put(textX, at, line, 'menu_value', 'menu_background');
    at += 1;
  }
  at += 1;
  // As many facts as the rows left can hold (a few lines wrap), at least eight.
  const facts = mainFacts(age, Math.max(8, Math.min(24, Math.floor((bottom - at - 4) * 0.8))));
  if (facts.length && at + 1 <= bottom) {
    drawHeading(ui, textX, at, textWidth, t(config, 'menu.annals.main_facts'));
    at += 1;
    at = drawClaims(ui, config, facts, textX, at, textWidth, bottom, age.names);
    at += 1;
  }
  const champions = championLine(age);
  if (champions && at + 1 <= bottom) {
    drawHeading(ui, textX, at, textWidth, t(config, 'menu.annals.champions'));
    ui.put(textX, at + 1, clip(champions, textWidth), 'menu_value', 'menu_background');
  }
}

// ---------- the book ----------

// One Age of a colony on two pages: its map and numbers on the left, its Chronicle on the right; one page with the
// Chronicle alone when the panel is narrow.
function drawBook(ui, frame, config, view, record, age) {
  drawTitleDivider(ui, frame.top, t(config, 'menu.annals.book_title', { name: record.name || t(config, 'menu.annals.unnamed') }));
  const { x } = ui; const width = ui.innerWidth;
  drawAgeTabs(ui, config, view, record, x, frame.top + 1, width);
  ui.put(x, frame.top + 2, '─'.repeat(width), 'menu_divider', 'menu_background');
  const top = frame.top + 3;
  const page = bookGeometry(ui.panel.width, ui.panel.height);
  if (page.twoPages) {
    const gutter = x + Math.floor(width / 2);
    for (let row = top; row <= frame.bottom; row += 1) ui.put(gutter, row, '┃', 'menu_divider', 'menu_background');
    drawLeftPage(ui, config, record, age, x + 1, top + 1, gutter - x - 3, page.rows - 1);
  }
  const pageX = page.twoPages ? x + Math.floor(width / 2) + 3 : x;
  const lines = chronicleLines(config, record, age, page.textWidth, !page.twoPages);
  const scroll = Math.max(0, Math.min(view.scroll, lines.length - page.room));
  const textTop = top + (page.twoPages ? 1 : 0);
  drawLines(ui, lines.slice(scroll, scroll + page.room), pageX, textTop, page.textWidth);
  if (lines.length > page.room) drawScrollbar(ui, pageX + page.textWidth, textTop, page.room, scroll, lines.length);
  drawFooter(ui, frame, config, BOOK_KEYS, view.message);
}

// The book's pages for a panel: two pages on a wide, tall panel, else the Chronicle alone; the Chronicle's text width
// and the rows it shows.
function bookGeometry(panelWidth, panelHeight) {
  const inner = panelWidth - 4;
  const rows = panelHeight - 5 - (panelHeight < 18 ? 2 : 3);
  const twoPages = inner >= 100 && rows >= 18;
  const pageWidth = twoPages ? inner - Math.floor(inner / 2) - 4 : inner;
  return { twoPages, rows, room: Math.max(1, rows - (twoPages ? 1 : 0)), textWidth: Math.max(8, pageWidth - 1) };
}

// The panel `renderStartMenu` draws the Annals in on a screen of `width` x `height` (its menu rows).
function annalsPanel(width, height) {
  const framed = width >= 30 && height >= 16;
  const shadow = width >= 40 ? 1 : 0;
  return {
    width: Math.max(10, Math.min(MAX_PANEL_WIDTH, width - (width >= 40 ? 4 : 2))),
    height: Math.max(6, Math.min(MAX_PANEL_HEIGHT, height - (framed ? 2 : 0) - shadow)),
  };
}

// One bookmark per Age, the chosen one lit; a window around it when they do not all fit.
function drawAgeTabs(ui, config, view, record, x, y, width) {
  const labels = record.ages.map((age) => ` ${ageName(age.cycle, config)}${age.ended ? '' : ` (${t(config, 'menu.annals.running')})`} `);
  let first = 0;
  const span = (from, to) => labels.slice(from, to + 1).reduce((sum, label) => sum + Array.from(label).length + 1, 0);
  while (first < view.age && span(first, view.age) > width) first += 1;
  let at = x;
  for (let index = first; index < labels.length; index += 1) {
    const label = labels[index];
    if (at + Array.from(label).length > x + width) break;
    const chosen = index === view.age;
    ui.put(at, y, label, chosen ? 'menu_selected' : 'menu_muted', chosen ? 'menu_selected_background' : 'menu_background');
    if (ui.hits && !chosen) ui.hits.push({ x: at, y, width: Array.from(label).length, height: 1, input: ageInput(view.age, index), priority: 1 });
    at += Array.from(label).length + 1;
  }
}

// The left page: the Age's name and years, its map at its end (or today), its numbers.
function drawLeftPage(ui, config, record, age, x, y, width, rows) {
  const bottom = y + rows - 1;
  centerAt(ui, x, y, width, `❧  ${ageName(age.cycle, config).toUpperCase()} ${DOT} ${holdName(config, record, age).toUpperCase()}  ☙`, 'menu_heading');
  centerAt(ui, x, y + 1, width, ageMeta(config, age), 'menu_muted');
  let at = y + 3;
  const statsRows = 5;
  if (age.map && bottom - at - statsRows - 2 >= 4) {
    const size = fitMap(age.map, width - 2, bottom - at - statsRows - 3);
    drawStoredMap(ui, config, age.map, x + Math.floor((width - size.columns - 2) / 2), at, size.columns, size.rows);
    at += size.rows + 2;
    centerAt(ui, x, at, width, t(config, age.ended ? 'menu.annals.map_end' : 'menu.annals.map_today'), 'menu_ornament');
    at += 2;
  }
  const n = age.numbers;
  const half = Math.floor(width / 2);
  const label = (column, row, key, value) => {
    if (row > bottom) return;
    ui.put(x + column, row, clip(t(config, `menu.annals.stats.${key}`), 13), 'menu_muted', 'menu_background');
    ui.put(x + column + 14, row, clip(value, Math.max(1, half - 15)), 'menu_value', 'menu_background');
  };
  if (at <= bottom) {
    ui.put(x, at, clip(t(config, 'menu.annals.stats.population'), 13), 'menu_muted', 'menu_background');
    const curve = sparkline(age.curve.map((point) => point[1]), Math.max(0, Math.min(40, width - 32)));
    ui.put(x + 14, at, curve, 'menu_bar_population', 'menu_background');
    ui.put(x + 15 + Array.from(curve).length, at, clip(t(config, 'menu.annals.peak', { peak: formatNumber(config, n.peak) }), width - 16 - Array.from(curve).length), 'menu_value', 'menu_background');
  }
  label(0, at + 1, age.ended ? 'at_end' : 'today', `${formatNumber(config, n.population)} ${DWARF}`);
  label(half, at + 1, 'depth', n.depth ? t(config, 'menu.annals.floor', { depth: n.depth }) : '—');
  label(0, at + 2, 'births', formatNumber(config, n.births));
  label(half, at + 2, 'deaths', n.deaths ? t(config, 'menu.annals.deaths_value', { deaths: formatNumber(config, n.deaths), avoidable: formatNumber(config, n.avoidable) }) : '0');
  label(0, at + 3, 'champions', String(age.champions.length));
  label(half, at + 3, 'lode', n.lodePct === null ? '—' : `${n.lodePct}%`);
}

// The Chronicle of an Age as lines: the narrator's opening, then each chapter with its facts by year and the
// champions; on a single page the Age's numbers first.
function chronicleLines(config, record, age, width, single) {
  const lines = [];
  const push = (text, key = 'menu_text', extra = {}) => lines.push({ text, key, ...extra });
  if (single) {
    push(ageMeta(config, age), 'menu_muted');
    push('');
  }
  push(t(config, 'menu.annals.chronicle'), 'menu_heading', { center: true });
  push('');
  for (const line of wrapText(narratorOpening(config, record, age), width)) push(line, 'menu_value');
  push('');
  const chapters = CHAPTER_IDS.map((id) => age.chapters.find((chapter) => chapter.id === id)).filter((chapter) => chapter && chapter.claims.length);
  if (!chapters.length) push(t(config, 'menu.annals.nothing_yet'), 'menu_muted');
  for (const chapter of chapters) {
    push(`${t(config, `menu.annals.chapters.${chapter.id}`)} (${chapter.claims.length})`, 'menu_ornament', { heading: true });
    for (const claim of chapter.claims.slice().sort((a, b) => a.tick - b.tick)) claimLines(config, claim, width, age.names).forEach((line) => lines.push(line));
    push('');
  }
  const champions = championLine(age);
  if (champions) {
    push(t(config, 'menu.annals.champions'), 'menu_ornament', { heading: true });
    for (const line of wrapText(champions, width)) push(line, 'menu_value');
  }
  return lines;
}

// One fact as lines: its year in the gutter, its text wrapped beside it.
function claimLines(config, claim, width, names) {
  const label = t(config, 'menu.annals.year', { year: yearOf(config, claim.tick) });
  // One gutter for every fact of a page (the widest two-digit year), so the texts start in one column.
  const gutter = Math.max(8, Array.from(t(config, 'menu.annals.year', { year: 99 })).length + 2, Array.from(label).length + 2);
  const strong = claim.importance === 'legendary' || claim.importance === 'critical';
  return wrapText(factText(config, claim.text, names), Math.max(8, width - gutter)).map((line, index) => ({
    text: line, key: strong ? 'menu_value' : 'menu_text', gutter, label: index === 0 ? label : '' }));
}

// Draw prepared lines.
function drawLines(ui, lines, x, y, width) {
  lines.forEach((line, index) => {
    const row = y + index;
    if (line.heading) { drawHeading(ui, x, row, width, line.text); return; }
    if (line.center) { centerAt(ui, x, row, width, line.text, line.key); return; }
    if (line.gutter) {
      if (line.label) ui.put(x, row, line.label, 'menu_ornament', 'menu_background');
      ui.put(x + line.gutter, row, clip(line.text, width - line.gutter), line.key, 'menu_background');
      return;
    }
    ui.put(x, row, clip(line.text, width), line.key, 'menu_background');
  });
}

// A page's scrollbar.
function drawScrollbar(ui, x, y, rows, scroll, total) {
  const size = Math.max(1, Math.round((rows * rows) / total));
  const at = Math.round(((rows - size) * scroll) / Math.max(1, total - rows));
  for (let row = 0; row < rows; row += 1) {
    ui.put(x, y + row, row >= at && row < at + size ? '█' : '│', row >= at && row < at + size ? 'menu_ornament' : 'menu_divider', 'menu_background');
  }
}

// How far the book's Chronicle scrolls on a screen of `width` x `height` (for the menu's arrows).
function bookMaxScroll(view, config, width, height) {
  const record = view.records[view.colony];
  const age = record && record.ages[view.age];
  if (!age) return 0;
  const panel = annalsPanel(width, height);
  const page = bookGeometry(panel.width, panel.height);
  return Math.max(0, chronicleLines(config, record, age, page.textWidth, !page.twoPages).length - page.room);
}

// ---------- the notable dwarves ----------

// The Age's notable dwarves, the chosen one's deeds beside the list.
function drawNotables(ui, frame, config, view, record, age) {
  drawTitleDivider(ui, frame.top, t(config, 'menu.annals.notables_title', { name: holdName(config, record, age), age: ageName(age.cycle, config) }));
  const { x } = ui; const width = ui.innerWidth;
  const top = frame.top + 2;
  const rows = frame.bottom - top + 1;
  const list = age.notables;
  if (!list.length) {
    centerAt(ui, x, top + Math.floor(rows / 2), width, t(config, 'menu.annals.no_notables'), 'menu_muted');
    drawFooter(ui, frame, config, NOTABLE_KEYS, view.message);
    return;
  }
  const chosen = Math.max(0, Math.min(view.notable, list.length - 1));
  const listWidth = width >= 70 ? Math.min(34, Math.floor(width * 0.34)) : width;
  const shown = Math.max(1, Math.min(list.length, width >= 70 ? rows : Math.max(1, Math.floor(rows / 3))));
  const first = Math.max(0, Math.min(chosen - Math.floor(shown / 2), list.length - shown));
  for (let index = first; index < first + shown; index += 1) {
    const entry = list[index];
    const on = index === chosen;
    const row = top + index - first;
    const background = on ? 'menu_selected_background' : 'menu_background';
    ui.put(x, row, ' '.repeat(listWidth), 'menu_text', background);
    if (on) ui.put(x + 1, row, POINTER, 'menu_selected', background);
    const mark = entry.alive ? '' : ' †';
    ui.put(x + 3, row, clip(dwarfLabel(config, entry.name, age.names), listWidth - 4 - mark.length), on ? 'menu_selected' : 'menu_text', background);
    if (mark) ui.put(x + listWidth - 2, row, '†', on ? 'menu_selected_hint' : 'menu_muted', background);
    if (ui.hits && index !== chosen) {
      const delta = index - chosen;
      ui.hits.push({ x, y: row, width: listWidth, height: 1, input: (delta > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(delta)), priority: 2 });
    }
  }
  const entry = list[chosen];
  const bioX = width >= 70 ? x + listWidth + 3 : x;
  const bioTop = width >= 70 ? top : top + shown + 1;
  const bioWidth = width >= 70 ? width - listWidth - 3 : width;
  const bottom = frame.bottom;
  let at = bioTop;
  if (at > bottom) { drawFooter(ui, frame, config, NOTABLE_KEYS, view.message); return; }
  ui.put(bioX, at, clip(dwarfLabel(config, entry.name, age.names).toUpperCase(), bioWidth), 'menu_heading', 'menu_background');
  at += 1;
  if (at <= bottom) ui.put(bioX, at, clip(t(config, entry.alive ? 'menu.annals.alive' : 'menu.annals.fallen'), bioWidth), 'menu_muted', 'menu_background');
  at += 2;
  if (entry.defining && at + 1 <= bottom) {
    drawHeading(ui, bioX, at, bioWidth, t(config, 'menu.annals.defining'));
    at += 1;
    for (const line of wrapText(factText(config, entry.defining, age.names), bioWidth)) {
      if (at > bottom) break;
      ui.put(bioX, at, line, 'menu_value', 'menu_background');
      at += 1;
    }
    at += 1;
  }
  if (entry.deeds.length && at + 1 <= bottom) {
    drawHeading(ui, bioX, at, bioWidth, t(config, 'menu.annals.deeds'));
    at += 1;
    drawClaims(ui, config, entry.deeds, bioX, at, bioWidth, bottom, age.names);
  }
  drawFooter(ui, frame, config, NOTABLE_KEYS, view.message);
}

// ---------- shared pieces ----------

// Facts by year, wrapped beside their year; returns the next free row.
function drawClaims(ui, config, claims, x, y, width, bottom, names) {
  let at = y;
  for (const claim of claims) {
    const lines = claimLines(config, claim, width, names);
    if (at + lines.length - 1 > bottom) break;
    drawLines(ui, lines, x, at, width);
    at += lines.length;
  }
  return at;
}

// A section heading: a short rule and the title in capitals.
function drawHeading(ui, x, y, width, text) {
  ui.put(x, y, '── ', 'menu_divider', 'menu_background');
  ui.put(x + 3, y, clip(String(text).toUpperCase(), Math.max(1, width - 3)), 'menu_ornament', 'menu_background');
}

function centerAt(ui, x, y, width, value, key) {
  const text = clip(value, width);
  ui.put(x + Math.floor((width - Array.from(text).length) / 2), y, text, key, 'menu_background');
}

// A stored map within `columns` x `rows`, its shape kept and never larger than it was stored.
function fitMap(map, columns, rows) {
  const ratio = map.width / Math.max(1, map.height);
  let width = Math.max(1, Math.min(map.width, columns, Math.round(rows * ratio)));
  let height = Math.max(1, Math.min(map.height, rows, Math.round(width / ratio)));
  width = Math.max(1, Math.min(width, Math.round(height * ratio) || 1));
  return { columns: width, rows: height };
}

// A stored map in a thin frame: each cell one of its block of stored cells (a house first, then water, else the
// block's most common glyph), on the map's ground where it has no background of its own.
function drawStoredMap(ui, config, map, x, y, columns, rows) {
  const colored = ui.colors && ui.colors.enabled !== false;
  ui.put(x, y, `┌${'─'.repeat(columns)}┐`, 'menu_divider', 'menu_background');
  ui.put(x, y + rows + 1, `└${'─'.repeat(columns)}┘`, 'menu_divider', 'menu_background');
  const ground = colored ? `\x1b[48;2;${mapBackground(config).join(';')}m` : '';
  const reset = (ui.colors && ui.colors.reset) || '\x1b[0m';
  const house = String((config.symbols && config.symbols.house) || '⌂');
  const glyphRows = map.glyphs.map((row) => Array.from(row));
  for (let row = 0; row < rows; row += 1) {
    ui.put(x, y + 1 + row, '│', 'menu_divider', 'menu_background');
    ui.put(x + columns + 1, y + 1 + row, '│', 'menu_divider', 'menu_background');
    const y0 = Math.floor((row * map.height) / rows); const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * map.height) / rows));
    for (let column = 0; column < columns; column += 1) {
      const x0 = Math.floor((column * map.width) / columns); const x1 = Math.max(x0 + 1, Math.floor(((column + 1) * map.width) / columns));
      const [cx, cy] = pickStored(glyphRows, x0, x1, y0, y1, house);
      const glyph = glyphRows[cy][cx];
      if (!colored) { ui.put(x + 1 + column, y + 1 + row, glyph, 'menu_text', 'menu_background'); continue; }
      const style = map.palette[decodeStyle(map.styles[cy], cx)] || '';
      ui.cell(x + 1 + column, y + 1 + row, `${style}${hasBackgroundColor(style) ? '' : ground}${glyph}${reset}`);
    }
  }
}

// The stored cell a block shows.
function pickStored(glyphRows, x0, x1, y0, y1, house) {
  const counts = new Map(); let best = null; let bestCount = 0; let water = null;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const glyph = glyphRows[y][x];
      if (glyph === house) return [x, y];
      if (!water && /[≈~]/.test(glyph)) water = [x, y];
      if (glyph === ' ' || glyph === '.' || glyph === DOT) continue;
      const count = (counts.get(glyph) || 0) + 1;
      counts.set(glyph, count);
      if (count > bestCount) { bestCount = count; best = [x, y]; }
    }
  }
  return water || best || [x0, y0];
}

// The name of the hold an Age founded (each Age founds its own); the colony's name for an Age kept without it.
function holdName(config, record, age) {
  return (age && age.hold) || record.name || t(config, 'menu.annals.unnamed');
}

// The narrator's opening of an Age, from its numbers only: how long it lasted and how it ended, its height, its
// depth, its dead and its first champion.
function narratorOpening(config, record, age) {
  const tr = (key, params) => t(config, `menu.annals.opening.${key}`, params);
  const name = holdName(config, record, age);
  const years = Math.max(1, Math.round(age.ticks / resolveYearTicks(config)));
  const ageLabel = ageName(age.cycle, config);
  const n = age.numbers;
  const parts = [];
  if (!age.ended) parts.push(tr('running', { age: ageLabel, name, count: years }));
  else parts.push(tr(age.endReason === 'lode' ? 'ended_lode' : 'ended', { age: ageLabel, name, count: years }));
  if (n.peak > 0) parts.push(tr('peak', { peak: formatNumber(config, n.peak) }));
  if (n.depth) parts.push(tr('depth', { depth: n.depth }));
  if (n.deaths > 0) parts.push(tr(n.avoidable > 0 ? 'deaths' : 'deaths_none_avoidable', { count: n.deaths, deaths: formatNumber(config, n.deaths), avoidable: formatNumber(config, n.avoidable) }));
  const champion = age.champions[0];
  if (champion && champion.name) parts.push(tr('champion', { name: champion.name }));
  return parts.join(' ');
}

// An Age's years, ticks, peak and end in one line.
function ageMeta(config, age) {
  const years = Math.max(1, Math.round(age.ticks / resolveYearTicks(config)));
  const status = age.ended ? t(config, age.endReason === 'lode' ? 'menu.annals.status_lode' : 'menu.annals.status_ended') : t(config, 'menu.annals.running');
  return [t(config, 'menu.annals.years_range', { from: 1, to: years }), t(config, 'menu.annals.ticks', { ticks: formatNumber(config, age.ticks) }),
    t(config, 'menu.annals.peak', { peak: formatNumber(config, age.numbers.peak) }), status].join(` ${DOT} `);
}

// The facts of an Age that matter most: the most important first, then the earliest, shown in time order.
function mainFacts(age, count) {
  return age.chapters.flatMap((chapter) => chapter.claims)
    .sort((a, b) => IMPORTANCE.indexOf(b.importance) - IMPORTANCE.indexOf(a.importance) || a.tick - b.tick)
    .slice(0, count).sort((a, b) => a.tick - b.tick);
}

// The Age's champions with their crowns ("Bordur Grimspire ×3 · Eldbek Stormgaze").
function championLine(age) {
  const counts = new Map();
  for (const entry of age.champions) if (entry.name) counts.set(entry.name, (counts.get(entry.name) || 0) + 1);
  return [...counts].map(([name, crowns]) => (crowns > 1 ? `${name} ×${crowns}` : name)).join(` ${DOT} `);
}

// A fact in the player's language, without the dwarf ids the panels use; a dwarf cited by its bare id is named from
// the Age's `names`, or called "a dwarf" when the colony no longer knew its name.
function factText(config, text, names = {}) {
  return String(translateEventText(String(text || ''), config) || '').replace(/\s*<[A-Za-z]+_[0-9]+>/g, '')
    .replace(/\bdwarf_\d+\b/g, (id) => (names && names[id]) || t(config, 'menu.annals.a_dwarf'));
}

// A notable dwarf's name; one the colony no longer knew is named from the Age's `names` or left unnamed.
function dwarfLabel(config, name, names = {}) {
  if (!/^dwarf_\d+$/.test(String(name || ''))) return String(name || '');
  return (names && names[name]) || t(config, 'menu.annals.unnamed_dwarf');
}

function yearOf(config, tick) {
  return Math.floor(Math.max(0, Number(tick) || 0) / resolveYearTicks(config)) + 1;
}

function colonyTicks(record) {
  return record.ages.reduce((sum, age) => sum + age.ticks, 0);
}

function formatNumber(config, value) {
  return Number(value || 0).toLocaleString(languageOf(config) === 'it' ? 'it-IT' : 'en-US');
}

module.exports = {
  annalsModel, bookMaxScroll, narratorOpening, ageMeta, mainFacts, championLine, factText, dwarfLabel, holdName, yearOf, chronicleLines,
  formatNumber, annalsPanel, bookGeometry,
};
