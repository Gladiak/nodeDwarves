'use strict';

// The lens panel: a dashboard in the style of the top-right one, in the bottom-right corner (bottom-left when
// the cursor stands under it), describing the tile under the cursor in three blocks and a "why" line:
//   1. the tile: terrain, distance from water, fertility and irrigation, forest, pasture, herd route, a resource
//      node, a road and the nearest village;
//   2. what stands on it: a building with its level and what it holds, a field's crop, a farm's herd, a canal's
//      wear, a camp, the merchant, wild herds or beasts;
//   3. the dwarves on it: name, caste, work, hunger and thirst bars, sickness;
//   why: plain facts already in the game state that explain a problem (a full house, a dry well, an untended
//   field, a hungry dwarf), judged with the Colony Report's own thresholds.
// Read-only and RNG-free: it reads the state and draws text, nothing else.

const { t, translator } = require('../i18n');
const { padRight } = require('../utils');
const { dimCell } = require('./colors');
const { getShadowDim } = require('./panel_frame');
const { seasonName } = require('../telemetry/calendar');
const { createDwarfIdentityCache, resolveDwarfIdentity } = require('../dwarf_identity');
const { getOutcomeRewardSettings } = require('../ai/outcome_reward');
const { levyActive } = require('../simulation/castes');
const { getLensSettings, dwarvesAt } = require('./lens');
const { STATUS_COLOR, STATUS_MARK } = require('../telemetry/report_dashboard');

const HEADING = 'menu_heading';
const MUTED = 'menu_muted';
const VALUE = 'menu_value';

// The active Underrealm floor drawn on the map (0 on the surface).
function viewDepth(state) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) return 0;
  const max = Math.max(0, Math.floor(Number(underrealm.maxUnlockedDepth || 0)));
  return Math.max(0, Math.min(max, Math.floor(Number(underrealm.activeDepth || 0))));
}

// A row of coloured segments ({ text, key }) as { text, spans }.
function row(segments, priority = 0) {
  let text = '';
  const spans = [];
  for (const segment of segments) {
    if (!segment || !segment.text) continue;
    if (segment.key) spans.push({ start: text.length, end: text.length + segment.text.length, colorKey: segment.key });
    text += segment.text;
  }
  // Every row starts with a capital letter in every language (terrain and building names are lower case in English).
  if (/^\p{Ll}/u.test(text)) text = text.charAt(0).toLocaleUpperCase() + text.slice(1);
  return { text, spans, priority };
}

// A plain segment.
function seg(text, key = null) {
  return { text: String(text), key };
}

// A four-cell need bar (0 full, 1 empty): the higher the need, the more cells filled.
function needBar(value) {
  const filled = Math.max(0, Math.min(4, Math.round(Math.max(0, Math.min(1, Number(value || 0))) * 4)));
  return '▓'.repeat(filled) + '░'.repeat(4 - filled);
}

// A share in whole percent.
function pct(value) {
  return Math.round(Math.max(0, Math.min(1, Number(value || 0))) * 100);
}

// A number with at most one decimal.
function num(value) {
  const number = Number(value || 0);
  return Number.isInteger(number) ? String(number) : String(Math.round(number * 10) / 10);
}

// The terrain grid the map shows now (the surface or the viewed Underrealm floor).
function viewTerrain(state, depth) {
  if (depth > 0) {
    const layer = ((state.underrealm && state.underrealm.layers) || []).find((entry) => Number(entry && entry.depth) === depth);
    if (layer && layer.terrain) return layer.terrain;
  }
  return state.terrain;
}

// The terrain type under the cursor (null outside the terrain).
function terrainAt(terrain, x, y) {
  const types = terrain && terrain.types;
  if (!types || !types[y]) return null;
  return types[y][x] || null;
}

// A value of a map layer at a cell (null without the layer).
function layerAt(state, name, x, y) {
  const layers = state.mapLayers;
  if (!layers || !layers[name] || x < 0 || y < 0 || x >= layers.width || y >= layers.height) return null;
  return Number(layers[name][y * layers.width + x]);
}

// The nearest village to a cell: { id, steps } (null without villages).
function nearestVillage(state, x, y) {
  let best = null;
  for (const village of state.villages || []) {
    const centre = village && village.center;
    if (!centre) continue;
    const steps = Math.max(Math.abs(centre.x - x), Math.abs(centre.y - y));
    if (!best || steps < best.steps) best = { id: village.id, steps };
  }
  return best;
}

// Rows of block 1: the tile itself.
function tileRows(state, config, x, y, depth, tr) {
  const rows = [];
  const terrain = viewTerrain(state, depth);
  const type = terrainAt(terrain, x, y);
  const name = type ? tr(`lens.terrain.${type}`, null, type) : tr('lens.terrain.unknown');
  if (depth > 0) {
    rows.push(row([seg(name, VALUE), seg(` · ${tr('lens.tile.floor', { depth })}`, MUTED)], 0));
    return rows;
  }
  const season = state.season && state.season.name ? seasonName(state.season.name, config) : '';
  const water = layerAt(state, 'waterDistance', x, y);
  const first = [seg(name, VALUE)];
  if (season) first.push(seg(` · ${season}`, MUTED));
  if (water !== null && water > 0) first.push(seg(` · ${tr('lens.tile.water_steps', { count: Math.round(water) })}`, MUTED));
  else if (water === 0) first.push(seg(` · ${tr('lens.tile.water_here')}`, MUTED));
  rows.push(row(first, 0));
  const land = [];
  const fertility = layerAt(state, 'fertility', x, y);
  if (fertility !== null && fertility > 0) {
    land.push(tr('lens.tile.fertile', { pct: pct(fertility) }));
    const irrigation = layerAt(state, 'irrigation', x, y);
    if (irrigation !== null) land.push(tr('lens.tile.irrigated', { pct: pct(irrigation) }));
  }
  const forest = layerAt(state, 'forest', x, y);
  if (type === 'forest' && forest !== null) land.push(tr('lens.tile.forest', { pct: pct(forest) }));
  const pasture = layerAt(state, 'pastureCapacity', x, y);
  if (pasture !== null && pasture > 0) land.push(tr('lens.tile.pasture', { pct: pct(pasture) }));
  if (land.length) rows.push(row([seg(land.join(' · '))], 3));
  const extra = [];
  const route = layerAt(state, 'routeWeight', x, y);
  if (route !== null && route > 0) extra.push(tr('lens.tile.herd_route'));
  const road = state.roads && state.roads.types && state.roads.types[y] && state.roads.types[y][x];
  if (road) extra.push(tr(`lens.roads.${road}`, null, road));
  const village = nearestVillage(state, x, y);
  if (village) extra.push(village.steps === 0 ? tr('lens.tile.village_here', { id: village.id }) : tr('lens.tile.village', { id: village.id, count: village.steps }));
  if (extra.length) rows.push(row([seg(extra.join(' · '), MUTED)], 4));
  return rows;
}

// The resource node on a cell, if any.
function nodeAt(state, x, y) {
  return (state.nodes || []).find((node) => node && node.x === x && node.y === y) || null;
}

// The dwarves at work on a structure or a cell (their job names it or targets it).
function workersOn(state, structure, x, y) {
  let count = 0;
  for (const dwarf of state.dwarves || []) {
    const job = dwarf && dwarf.job;
    if (!job) continue;
    const target = job.target;
    if ((structure && job.structureId === structure.id) || (target && target.x === x && target.y === y)) count += 1;
  }
  return count;
}

// Rows of block 2 and the problems found there ({ status, text }).
function hereRows(state, config, x, y, depth, tr) {
  const rows = [];
  const reasons = [];
  if (depth > 0) {
    const crew = crewOnFloor(state, depth);
    rows.push(row([seg(tr('lens.here.crew', { count: crew }))], 1));
    const raid = deepRaidOn(state, depth);
    if (raid) reasons.push({ status: 'bad', text: tr('lens.why.deep_raid') });
    return { rows, reasons };
  }
  const node = nodeAt(state, x, y);
  for (const structure of (state.structures || []).filter((entry) => entry && entry.x === x && entry.y === y)) {
    const name = tr(`lens.structures.${structure.type}`, null, structure.type);
    const head = [seg(name, VALUE)];
    if (Number(structure.level) > 1) head.push(seg(` ${tr('lens.here.level', { level: structure.level })}`, MUTED));
    const workers = workersOn(state, structure, x, y);
    const facts = [];
    if (structure.type === 'house') {
      const beds = Math.max(0, Number(structure.capacity || 0));
      const occupants = (state.dwarves || []).filter((dwarf) => dwarf && dwarf.homeId === structure.id).length;
      facts.push(tr('lens.here.beds', { occupants, beds }));
      if (beds > 0 && occupants >= beds) reasons.push({ status: 'watch', text: tr('lens.why.house_full', { occupants, beds }) });
    } else if (structure.type === 'field' && structure.crop) {
      const crop = structure.crop;
      facts.push(tr(`lens.crop.${crop.stage}`, null, crop.stage));
      if ((crop.stage === 'sown' || crop.stage === 'growing') && Number(crop.growthTicks) > 0) {
        facts.push(tr('lens.here.growth', { ticks: Math.round(Number(crop.growthTicks)) }));
      }
      if (crop.resting) reasons.push({ status: 'info', text: tr('lens.why.field_resting') });
      const tendTicks = Number(config && config.agriculture && config.agriculture.tend && config.agriculture.tend.workTicks);
      if (state.season && state.season.name === 'summer' && crop.stage === 'growing' && tendTicks > 0 && !crop.tended) {
        reasons.push({ status: 'watch', text: levyActive(state, config) ? tr('lens.why.field_untended_levy') : tr('lens.why.field_untended') });
      }
      if (crop.stage === 'ripe' && state.season && state.season.name === 'winter') reasons.push({ status: 'bad', text: tr('lens.why.field_rotting') });
    } else if (structure.type === 'farm' && structure.herd) {
      const herd = structure.herd;
      facts.push(tr('lens.here.herd', { count: Math.round(Number(herd.animals || 0)) }));
      if (herd.location === 'up') facts.push(tr('lens.here.herd_up'));
    } else if (structure.type === 'canal') {
      const condition = Number(structure.condition);
      if (Number.isFinite(condition)) {
        facts.push(tr('lens.here.condition', { pct: pct(condition) }));
        if (condition < 0.5) reasons.push({ status: 'watch', text: tr('lens.why.canal_worn', { pct: pct(condition) }) });
      }
    } else if (structure.type === 'lodge' && structure.routeId) {
      const route = ((state.hunting && state.hunting.routes) || []).find((entry) => entry.id === structure.routeId);
      if (route) facts.push(tr('lens.here.route_stock', { stock: Math.round(Number(route.stock || 0)), capacity: Math.round(Number(route.capacity || 0)) }));
    }
    if (node && (structure.type === 'well' || structure.type === 'mine')) {
      facts.push(tr('lens.here.node', { resource: tr(`lens.resources.${node.id}`, null, node.id), remaining: num(Math.max(0, node.remaining)), capacity: num(node.capacity) }));
    }
    if (workers > 0) facts.push(tr('lens.here.workers', { count: workers }));
    rows.push(row(head, 1));
    if (facts.length) rows.push(row([seg(facts.join(' · '))], 2));
  }
  const standing = (state.structures || []).some((entry) => entry && entry.x === x && entry.y === y);
  const site = standing ? null : buildSite(state, x, y);
  if (site) {
    const what = site.structure ? tr(`lens.structures.${site.structure}`, null, site.structure).toLowerCase() : '';
    rows.push(row([seg(tr('lens.here.site', { structure: what }), VALUE), seg(` · ${tr('lens.here.workers', { count: site.workers })}`, MUTED)], 1));
  }
  if (node && !(state.structures || []).some((entry) => entry && entry.x === x && entry.y === y && (entry.type === 'well' || entry.type === 'mine'))) {
    rows.push(row([seg(tr(`lens.resources.${node.id}`, null, node.id), VALUE),
      seg(` ${tr('lens.here.node_left', { remaining: num(Math.max(0, node.remaining)), capacity: num(node.capacity) })}`, MUTED)], 2));
  }
  if (node && Number(node.capacity) > 0) {
    if (Number(node.remaining) <= 0) reasons.push({ status: 'bad', text: tr('lens.why.source_dry') });
    else if (Number(node.remaining) < Number(node.capacity) * getLensSettings(config).lowShare) reasons.push({ status: 'watch', text: tr('lens.why.source_low') });
  }
  for (const camp of (state.externalCamps && state.externalCamps.camps) || []) {
    const radius = Math.max(0, Number(camp.radius || 0));
    if (Math.max(Math.abs(camp.x - x), Math.abs(camp.y - y)) > radius) continue;
    rows.push(row([seg(String(camp.factionLabel || camp.factionId || ''), VALUE)], 1));
    rows.push(row([seg(`${tr(`lens.camp_roles.${camp.role}`, null, camp.role)} · ${tr(`lens.camp_phases.${camp.phase}`, null, camp.phase)}`, MUTED)], 2));
    if (camp.role === 'raider') reasons.push({ status: 'bad', text: tr('lens.why.raider_camp') });
  }
  const merchant = state.merchant;
  if (merchant && merchant.x === x && merchant.y === y && merchant.phase && merchant.phase !== 'away') {
    rows.push(row([seg(tr('lens.here.merchant'), VALUE), seg(` · ${tr('lens.here.trades_left', { count: Math.max(0, Number(merchant.tradesRemaining || 0)) })}`, MUTED)], 1));
  }
  for (const herd of (state.wildlife && state.wildlife.herds) || []) {
    if (herd && herd.x === x && herd.y === y) rows.push(row([seg(tr('lens.here.wild_herd'), VALUE)], 2));
  }
  if (((state.raid && state.raid.beasts) || []).some((beast) => beast && beast.x === x && beast.y === y)) {
    rows.push(row([seg(tr('lens.here.beast'), STATUS_COLOR.bad)], 1));
    reasons.push({ status: 'bad', text: tr('lens.why.beasts') });
  }
  return { rows, reasons };
}

// Dwarves working the viewed Underrealm floor.
function crewOnFloor(state, depth) {
  const crew = state.underrealm && state.underrealm.crew;
  const assigned = crew && crew.assignedByDepth ? Number(crew.assignedByDepth[String(depth)] || 0) : 0;
  return Math.max(0, Math.floor(assigned));
}

// Whether a deep raid is under way on the floor.
function deepRaidOn(state, depth) {
  const faction = state.underrealm && state.underrealm.deepFaction;
  return Boolean(faction && faction.activeRaidsByDepth && faction.activeRaidsByDepth[String(depth)]);
}

// The structure a job builds, upgrades or works ("" when none): the job's own type, its structure id, or the
// site key of a v2 build task ("well:12,30").
function jobStructure(job) {
  if (job.structureType) return String(job.structureType);
  if (job.structureId) return String(job.structureId).replace(/_\d+$/, '');
  const action = job.data && job.data.action;
  if (action === 'build' && job.taskKey) return String(job.taskKey).split(':')[0];
  return '';
}

// A dwarf's current work in a few words.
function jobText(dwarf, tr) {
  const job = dwarf && dwarf.job;
  if (!job) return tr('lens.jobs.idle');
  const structure = jobStructure(job);
  const action = (job.data && job.data.action) || job.task || '';
  const params = {
    resource: job.resource ? tr(`lens.resources.${job.resource}`, null, job.resource) : '',
    structure: structure ? tr(`lens.structures.${structure}`, null, structure).toLowerCase() : '',
    task: action ? tr(`lens.tasks.${action}`, null, action) : '',
  };
  if (job.type === 'task' && action === 'build' && structure) return tr('lens.jobs.build', params);
  return tr(`lens.jobs.${job.type}`, params, String(job.type || '').replace(/_/g, ' '));
}

// A building site on a cell (no structure yet): what is built and how many work on it.
function buildSite(state, x, y) {
  let structure = '';
  let workers = 0;
  for (const dwarf of state.dwarves || []) {
    const job = dwarf && dwarf.job;
    if (!job || !job.target || job.target.x !== x || job.target.y !== y) continue;
    const building = job.type === 'build' || (job.data && job.data.action === 'build');
    if (!building) continue;
    structure = structure || jobStructure(job);
    workers += 1;
  }
  return workers ? { structure, workers } : null;
}

// Rows of block 3 (the dwarves on the tile) and their problems.
function dwarfRows(state, config, x, y, depth, tr, settings) {
  if (depth > 0) return { rows: [], reasons: [], count: 0 };
  const dwarves = dwarvesAt(state, x, y);
  const rows = [];
  const reasons = [];
  const distressAt = getOutcomeRewardSettings(config).distressThreshold;
  const cache = createDwarfIdentityCache();
  dwarves.slice(0, settings.dwarvesListed).forEach((dwarf, index) => {
    const identity = resolveDwarfIdentity(dwarf, state, config, { cache });
    const caste = dwarf.role ? tr(`panels.inspect.roles.${dwarf.role}`, null, dwarf.role) : '';
    rows.push(row([seg(identity.name, VALUE), seg(caste ? ` · ${caste}` : '', MUTED)], index === 0 ? 1 : 5));
    const needs = dwarf.needs || {};
    const bars = [seg(`  ${jobText(dwarf, tr)}`), seg(` · ${tr('lens.dwarf.hunger')} `, MUTED), seg(needBar(needs.hunger), Number(needs.hunger || 0) >= distressAt ? STATUS_COLOR.bad : VALUE),
      seg(` ${tr('lens.dwarf.thirst')} `, MUTED), seg(needBar(needs.thirst), Number(needs.thirst || 0) >= distressAt ? STATUS_COLOR.bad : VALUE)];
    if (dwarf.sick) bars.push(seg(` · ${tr('lens.dwarf.sick')}`, STATUS_COLOR.bad));
    rows.push(row(bars, index === 0 ? 2 : 6));
  });
  if (dwarves.length > settings.dwarvesListed) rows.push(row([seg(tr('lens.dwarf.more', { count: dwarves.length - settings.dwarvesListed }), MUTED)], 6));
  // Each problem once, from any dwarf on the tile.
  if (dwarves.some((dwarf) => Number((dwarf.needs || {}).hunger || 0) >= distressAt)) reasons.push({ status: 'bad', text: tr('lens.why.hungry') });
  if (dwarves.some((dwarf) => Number((dwarf.needs || {}).thirst || 0) >= distressAt)) reasons.push({ status: 'bad', text: tr('lens.why.thirsty') });
  if (dwarves.some((dwarf) => dwarf.sick)) reasons.push({ status: 'watch', text: tr('lens.why.sick') });
  if (dwarves.some((dwarf) => !dwarf.job && dwarf.lifeStage === 'adult' && !dwarf.sick)) {
    reasons.push({ status: 'info', text: levyActive(state, config) ? tr('lens.why.idle_levy') : tr('lens.why.idle') });
  }
  return { rows, reasons, count: dwarves.length };
}

// A section heading row: "── TITLE ──" filled to the content width.
function heading(text, width, priority) {
  const label = `── ${text} `;
  return row([seg(label + '─'.repeat(Math.max(0, width - label.length)), HEADING)], priority);
}

// Cut a row to `width` cells, its spans with it.
function fitRow(entry, width) {
  if (entry.text.length <= width) return entry;
  const text = `${entry.text.slice(0, Math.max(0, width - 1))}…`;
  const spans = entry.spans.filter((span) => span.start < width).map((span) => ({ ...span, end: Math.min(width, span.end) }));
  return { ...entry, text, spans };
}

// Break a row too long for `width` at spaces onto at most `maxLines` rows (continuations indented, spans split
// with the text); the last row is cut with an ellipsis if the text still does not fit.
function wrapRow(entry, width, maxLines = 3, indent = 2) {
  if (entry.text.length <= width) return [entry];
  const text = entry.text;
  const out = [];
  let start = 0;
  while (start < text.length && out.length < maxLines) {
    const pad = out.length ? indent : 0;
    const room = Math.max(1, width - pad);
    let end = out.length === maxLines - 1 ? text.length : Math.min(text.length, start + room);
    if (end < text.length) {
      const space = text.lastIndexOf(' ', end);
      if (space > start) end = space;
    }
    const spans = entry.spans
      .filter((span) => span.end > start && span.start < end)
      .map((span) => ({ ...span, start: Math.max(span.start, start) - start + pad, end: Math.min(span.end, end) - start + pad }));
    out.push(fitRow({ text: ' '.repeat(pad) + text.slice(start, end), spans, priority: entry.priority }, width));
    start = end;
    while (text[start] === ' ') start += 1;
  }
  return out;
}

// Keep the most important rows within `room`, in their order (lower priority numbers are kept first).
function keepRows(rows, room) {
  if (rows.length <= room) return rows;
  const order = rows.map((entry, index) => ({ index, priority: entry.priority })).sort((a, b) => a.priority - b.priority || a.index - b.index);
  const kept = new Set(order.slice(0, room).map((entry) => entry.index));
  return rows.filter((_, index) => kept.has(index));
}

// The panel's content rows for the cursor's tile, fitted to `width` and at most `room` rows.
function buildLensLines(state, config, lens, width, room) {
  const tr = translator(config);
  const settings = getLensSettings(config);
  const depth = viewDepth(state);
  const { x, y } = lens;
  const rows = [...tileRows(state, config, x, y, depth, tr)];
  const here = hereRows(state, config, x, y, depth, tr);
  if (here.rows.length) rows.push(heading(tr('lens.sections.here'), width, 1), ...here.rows);
  const dwarves = dwarfRows(state, config, x, y, depth, tr, settings);
  if (dwarves.rows.length) rows.push(heading(tr('lens.sections.dwarves', { count: dwarves.count }), width, 1), ...dwarves.rows);
  const reasons = [...here.reasons, ...dwarves.reasons].slice(0, settings.reasonsListed);
  if (reasons.length) {
    rows.push(heading(tr('lens.sections.why'), width, 0));
    for (const reason of reasons) rows.push(row([seg(`${STATUS_MARK[reason.status]} `, STATUS_COLOR[reason.status]), seg(reason.text)], 0));
  }
  if (lens.theme) rows.push(row([seg(tr(`lens.themes.${lens.theme}.legend`), MUTED)], 2));
  return keepRows(rows.flatMap((entry) => wrapRow(entry, width)), room).map((entry) => fitRow(entry, width));
}

// The panel's title: the lens, the cell (and the floor below ground), or the followed dwarf.
function lensTitle(state, config, lens) {
  const depth = viewDepth(state);
  if (lens.followId) {
    const dwarf = (state.dwarves || []).find((entry) => entry && entry.id === lens.followId);
    if (dwarf) return t(config, 'lens.title_follow', { name: resolveDwarfIdentity(dwarf, state, config).name });
  }
  return depth > 0 ? t(config, 'lens.title_depth', { x: lens.x, y: lens.y, depth }) : t(config, 'lens.title', { x: lens.x, y: lens.y });
}

// Panel geometry and content: bottom-right, or bottom-left when the cursor stands under it; below the dashboard.
function buildLensPanel(state, config, runtime, lens) {
  if (!lens || !lens.open) return null;
  const settings = getLensSettings(config);
  if (!settings.enabled) return null;
  const gridWidth = Math.max(0, Number(runtime && runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime && runtime.gridHeight || 0));
  // A third of the map wide (at least the narrow width), at most panel_width.
  const share = Math.max(settings.panelMinWidth, Math.floor(gridWidth * settings.panelWidthShare));
  const width = Math.min(settings.panelWidth, share, gridWidth - 2 * settings.margin);
  if (width < 20 || gridHeight < 8) return null;
  const inset = runtime.mapInset;
  const top = inset ? inset.y + inset.height + 1 : settings.margin;
  const maxHeight = Math.max(4, Math.min(settings.panelMaxRows, gridHeight - settings.margin - top));
  const contentWidth = width - 4;
  const lines = buildLensLines(state, config, lens, contentWidth, maxHeight - 2);
  const height = lines.length + 2;
  const y = gridHeight - settings.margin - height;
  let x = gridWidth - settings.margin - width;
  // The cursor (and the cell around it) must stay visible: swap to the left corner when the panel would hide it.
  if (lens.x >= x - 1 && lens.x <= x + width && lens.y >= y - 1 && lens.y <= y + height) x = settings.margin;
  return { x, y, width, height, lines, title: lensTitle(state, config, lens), side: x === settings.margin ? 'left' : 'right' };
}

// Draw the panel over the grid in the dashboard's style, with its shadow.
function applyLensPanel(grid, panel, colors, config) {
  if (!panel) return;
  const enabled = Boolean(colors && colors.enabled !== false);
  const map = (colors && colors.map) || {};
  const reset = (colors && colors.reset) || '\x1b[0m';
  const put = (x, y, char, key) => {
    if (!grid[y] || grid[y][x] === undefined) return;
    grid[y][x] = enabled ? `${map[key] || map.menu_text || ''}${map.menu_background || ''}${char}${reset}` : char;
  };
  const { x: minX, y: minY, width, height } = panel;
  const maxX = minX + width - 1;
  const maxY = minY + height - 1;
  for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) put(x, y, ' ', 'menu_text');
  put(minX, minY, '╔', 'menu_border'); put(maxX, minY, '╗', 'menu_border');
  put(minX, maxY, '╚', 'menu_border'); put(maxX, maxY, '╝', 'menu_border');
  for (let x = minX + 1; x < maxX; x += 1) { put(x, minY, '═', 'menu_border'); put(x, maxY, '═', 'menu_border'); }
  for (let y = minY + 1; y < maxY; y += 1) { put(minX, y, '║', 'menu_border'); put(maxX, y, '║', 'menu_border'); }
  const title = ` ${panel.title} `;
  const shown = title.length > width - 4 ? `${title.slice(0, width - 5)}… ` : title;
  Array.from(shown).forEach((char, index) => put(minX + Math.max(1, Math.floor((width - shown.length) / 2)) + index, minY, char, HEADING));
  panel.lines.forEach((line, index) => {
    const y = minY + 1 + index;
    const text = padRight(line.text, width - 4);
    for (let col = 0; col < width - 4; col += 1) {
      const span = line.spans.find((entry) => col >= entry.start && col < entry.end);
      put(minX + 2 + col, y, text[col], span ? span.colorKey : 'menu_text');
    }
  });
  if (!enabled) return;
  const dim = getShadowDim(config);
  for (let y = minY + 1; y <= maxY + 1; y += 1) if (grid[y] && grid[y][maxX + 1] !== undefined) grid[y][maxX + 1] = dimCell(grid[y][maxX + 1], dim);
  if (grid[maxY + 1]) for (let x = minX + 1; x <= maxX; x += 1) if (grid[maxY + 1][x] !== undefined) grid[maxY + 1][x] = dimCell(grid[maxY + 1][x], dim);
}

module.exports = { buildLensPanel, applyLensPanel, buildLensLines, viewDepth };
