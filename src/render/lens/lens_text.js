'use strict';

// What the lens says about a tile, shared by its quick panel (lens_panel.js) and its detail view (lens_detail.js):
// row and segment helpers, wrapping and priority trimming, and the facts of every element the lens can name
// (terrain, buildings, building sites, resource nodes, camps, the merchant, wild herds, dwarves, Underrealm
// floors). Each describer returns short `facts` for the quick panel, labelled `details` for the detail view and
// the `reasons` behind a problem ({ status, text }), judged with the Colony Report's thresholds.
// Read-only and RNG-free: it reads the state and the config, nothing else.

const { createDwarfIdentityCache, resolveDwarfIdentity } = require('../../identity/dwarf_identity');
const { getOutcomeRewardSettings } = require('../../ai/outcome_reward');
const { levyActive } = require('../../simulation/people/castes');
const { fieldUnsown } = require('../map/hardship_view');
const { weaknessSettings, weaknessPace } = require('../../simulation/people/weakness');
const { warmthSettings, clothedShare, isClothed } = require('../../simulation/people/warmth');
const { threshingSettings, sheavesOf } = require('../../simulation/land/threshing');
const { ruinFeatureAt } = require('../map/ruins');
const { trailAt } = require('../map/trails');
const { beltAt } = require('../map/altitude_belts');
const { salinityAt, seaDepthAt } = require('../../state/sea');
const { getWaterCrossingSettings, isOpenWaterType, isFrozenSeason, isThinIce, onBridge } = require('../../simulation/land/ice');
const { fieldDisplayStage } = require('../map/living_map');
const { getHaySettings } = require('../../simulation/land/herding');
const { getClanLabel } = require('../../identity/clans');
const { describeMorale } = require('../../identity/dwarf_lore');
const { getHealthSettings, latrineLevel, sanitationCapacity } = require('../../simulation/people/health');
const { waterQualitySettings, fouledWells, wellLevel } = require('../../simulation/people/water_quality');
const { floodSettings, floodPlain, riseAt, floodedAt, dykeAt } = require('../../simulation/land/flood_plain');
const { fireSettings } = require('../../simulation/economy/fires');
const { lodeView } = require('../../simulation/economy/lode');
const { slugKey, maybeT } = require('../../i18n');
const { resolveYearTicks } = require('../../telemetry/vitals');
const { seasonName } = require('../../telemetry/calendar');
const { getLensSettings, dwarvesAt } = require('./lens');
const { STATUS_COLOR } = require('../../telemetry/report_dashboard');

const HEADING = 'menu_heading';
const MUTED = 'menu_muted';
const VALUE = 'menu_value';
const BAD = STATUS_COLOR.bad;

// The lens's translator: the key in the player's language, else in English, else `fallback` (the raw id), else
// the key. Unlike `t`, English reads its own table even when a fallback is given, so ids never show as names.
function lensTranslator(config) {
  return (key, params = null, fallback = undefined) => {
    const text = maybeT(config, key, params);
    if (text !== undefined) return text;
    return fallback !== undefined && fallback !== null ? String(fallback) : key;
  };
}

// The active Underrealm floor drawn on the map (0 on the surface).
function viewDepth(state) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) return 0;
  const max = Math.max(0, Math.floor(Number(underrealm.maxUnlockedDepth || 0)));
  return Math.max(0, Math.min(max, Math.floor(Number(underrealm.activeDepth || 0))));
}

// A row of coloured segments ({ text, key }) as { text, spans, priority }.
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

// A labelled fact row of the detail view: the label padded to `labelWidth` (values in one column), wrapped lines
// indented under the value.
function fact(label, value, valueKey = VALUE, priority = 3, labelWidth = 0) {
  const shown = String(label).padEnd(labelWidth);
  return { ...row([seg(`${shown} `, MUTED), seg(value, valueKey)], priority), indent: shown.length + 1 };
}

// A section heading row: "── TITLE ──" filled to the content width.
function heading(text, width, priority) {
  const label = `── ${text} `;
  return row([seg(label + '─'.repeat(Math.max(0, width - label.length)), HEADING)], priority);
}

// A four-cell bar (0 empty, 1 full).
function bar(value) {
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
    const pad = out.length ? (Number.isFinite(entry.indent) ? Math.min(entry.indent, Math.floor(width / 2)) : indent) : 0;
    const room = Math.max(1, width - pad);
    let end = out.length === maxLines - 1 ? text.length : Math.min(text.length, start + room);
    if (end < text.length) {
      // Break at a " · " separator when it keeps at least half the row, else at the last space.
      const separator = text.lastIndexOf(' · ', end - 1);
      const space = text.lastIndexOf(' ', end);
      if (separator > start + room / 2) end = separator;
      else if (space > start) end = space;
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

// A village's short and full name ("V1", "Flint Spire") from the place registry.
function villageNames(state, village) {
  const place = state.places && state.places.byId && state.places.byId[`village_${village.id}`];
  return { short: (place && place.shortName) || `V${village.id}`, name: (place && place.name) || '' };
}

// The nearest village to a cell: { village, steps, short, name } (null without villages).
function nearestVillage(state, x, y) {
  let best = null;
  for (const village of state.villages || []) {
    const centre = village && village.center;
    if (!centre) continue;
    const steps = Math.max(Math.abs(centre.x - x), Math.abs(centre.y - y));
    if (!best || steps < best.steps) best = { village, steps };
  }
  return best ? { ...best, ...villageNames(state, best.village) } : null;
}

// The village line: "Flint Spire (V1), 3 steps away" or "centre of Flint Spire (V1)".
function villageText(state, x, y, tr) {
  const near = nearestVillage(state, x, y);
  if (!near) return '';
  const label = near.name ? tr('lens.tile.village_name', { name: near.name, id: near.short }) : near.short;
  return near.steps === 0 ? tr('lens.tile.village_here', { village: label }) : tr('lens.tile.village', { village: label, count: near.steps });
}

// The resource node on a cell, if any.
function nodeAt(state, x, y) {
  return (state.nodes || []).find((node) => node && node.x === x && node.y === y) || null;
}

// The dwarves at work on a structure or a cell (their job names it or targets it).
function workersAt(state, structure, x, y) {
  return (state.dwarves || []).filter((dwarf) => {
    const job = dwarf && dwarf.job;
    if (!job) return false;
    const target = job.target;
    return (structure && job.structureId === structure.id) || (target && target.x === x && target.y === y);
  });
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
  if (dwarf && dwarf.patrol) return tr('lens.jobs.patrol');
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

// A building site on a cell (no structure yet): what is built and who works on it.
function buildSite(state, x, y) {
  let structure = '';
  const builders = [];
  for (const dwarf of state.dwarves || []) {
    const job = dwarf && dwarf.job;
    if (!job || !job.target || job.target.x !== x || job.target.y !== y) continue;
    const building = job.type === 'build' || (job.data && job.data.action === 'build');
    if (!building) continue;
    structure = structure || jobStructure(job);
    builders.push(dwarf);
  }
  return builders.length ? { structure, builders, workers: builders.length } : null;
}

// A dwarf's name (no id), cached per call site.
function dwarfName(dwarf, state, config, cache) {
  return resolveDwarfIdentity(dwarf, state, config, { cache }).name;
}

// Up to `limit` names, then "+N".
function nameList(dwarves, state, config, limit = 4) {
  const cache = createDwarfIdentityCache();
  const names = dwarves.slice(0, limit).map((dwarf) => dwarfName(dwarf, state, config, cache));
  if (dwarves.length > limit) names.push(`+${dwarves.length - limit}`);
  return names.join(', ');
}

// The worker places of a building type (0 when the config sets none).
function workerSlots(type, config) {
  const settings = (config.structures && config.structures[type]) || {};
  if (type === 'granary') return Number(config.preservation && config.preservation.workersPerGranary) || 0;
  return Number(settings.workersPerBrewery || settings.workersPerSawmill || settings.workersPerArmory || 0) || 0;
}

// "level 12/20", "level 3" or "" (level 1 without a maximum).
function levelText(structure, config, tr) {
  const max = Number(config.structures && config.structures[structure.type] && config.structures[structure.type].levelMax) || 0;
  const level = Math.max(1, Math.floor(Number(structure.level || 1)));
  if (max > 0) return tr('lens.here.level_of', { level, max });
  return level > 1 ? tr('lens.here.level', { level }) : '';
}

// The resources a building turns out (its config's outputPerTick, the armory's kits).
function producedResources(structure, config) {
  const settings = (config.structures && config.structures[structure.type]) || {};
  const output = Object.keys(settings.outputPerTick || {});
  if (structure.type === 'armory' && settings.kitOutput) output.push('expedition_kit');
  return output;
}

// The founding facts of a village: "year 7 · 8 founders".
function villageFounding(village, config, tr) {
  const year = Math.floor(Math.max(0, Number(village.foundedTick || 0)) / Math.max(1, resolveYearTicks(config))) + 1;
  const founders = Math.max(0, Number(village.founders || 0));
  return founders ? tr('lens.detail.founded_value', { year, count: founders }) : tr('lens.detail.founded_year', { year });
}

// Everything the lens knows about one building: short facts, labelled details and the reasons behind a problem.
function structureInfo(structure, state, config, tr) {
  const facts = [];
  const details = [];
  const reasons = [];
  const level = levelText(structure, config, tr);
  if (level) facts.push(level);
  const workers = workersAt(state, structure, structure.x, structure.y);
  const slots = workerSlots(structure.type, config);
  const dwarves = state.dwarves || [];
  const type = structure.type;
  if (type === 'house') {
    const beds = Math.max(0, Number(structure.capacity || 0));
    const residents = dwarves.filter((dwarf) => dwarf && dwarf.homeId === structure.id);
    facts.push(tr('lens.here.beds', { occupants: residents.length, beds }));
    if (residents.length) details.push([tr('lens.detail.residents'), nameList(residents, state, config, 6)]);
    const children = residents.filter((dwarf) => dwarf.lifeStage === 'child').length;
    const elders = residents.filter((dwarf) => dwarf.lifeStage === 'elder').length;
    details.push([tr('lens.detail.household'), tr('lens.detail.household_value', { adults: residents.length - children - elders, children, elders })]);
    const sick = residents.filter((dwarf) => dwarf.sick).length;
    if (sick) details.push([tr('lens.detail.sick_inside'), String(sick), BAD]);
    if (beds > 0 && residents.length >= beds) reasons.push({ status: 'watch', text: tr('lens.why.house_full', { occupants: residents.length, beds }) });
    // REALISM.md R6: a house of wood can burn, one of stone cannot.
    const fires = fireSettings(config);
    if (fires.enabled) details.push([tr('lens.detail.walls'), tr(structure.walls === 'stone' || Number(structure.level || 1) >= fires.stoneLevel ? 'lens.detail.walls_stone' : 'lens.detail.walls_wood')]);
  } else if (type === 'field' && structure.crop) {
    const crop = structure.crop;
    // The stage as the map draws it: a field in fallow shows the season's fallow look.
    const shown = fieldDisplayStage(crop, state.season && state.season.name);
    facts.push(tr(`lens.crop.${shown}`, null, shown));
    const growing = crop.stage === 'sown' || crop.stage === 'growing' || crop.stage === 'ripe';
    if (growing && Number(crop.growthTicks) > 0) facts.push(tr('lens.here.quality', { pct: pct(Number(crop.growth || 0) / Number(crop.growthTicks)) }));
    if (crop.harvestedThisYear) facts.push(tr('lens.here.harvested'));
    if (growing && Number(crop.growthTicks) > 0) details.push([tr('lens.detail.growing_for'), tr('lens.detail.ticks', { count: Math.round(Number(crop.growthTicks)) })]);
    const tending = Number(config.agriculture && config.agriculture.tend && config.agriculture.tend.workTicks) > 0;
    if (tending && crop.stage === 'growing') details.push([tr('lens.detail.tended'), crop.tended ? tr('lens.detail.yes') : tr('lens.detail.no')]);
    const grain = Number(state.agriculture && state.agriculture.grain);
    if (Number.isFinite(grain)) details.push([tr('lens.detail.grain_store'), num(Math.round(grain))]);
    if (crop.resting) reasons.push({ status: 'info', text: tr('lens.why.field_resting') });
    // STRUGGLE.md: a field nobody sowed, the harvest still in sheaves.
    if (fieldUnsown(structure, state, config)) reasons.push({ status: 'bad', text: tr('lens.why.field_unsown') });
    if (threshingSettings(config).enabled) details.push([tr('lens.detail.sheaves'), num(Math.round(sheavesOf(state)))]);
    // REALISM.md R6: a crop the spring flood covered yields less; the silt feeds the soil.
    if (crop.flooded) reasons.push({ status: 'watch', text: tr('lens.why.field_flooded', { pct: pct(floodSettings(config).fieldYield) }) });
    const tendTicks = Number(config.agriculture && config.agriculture.tend && config.agriculture.tend.workTicks);
    if (state.season && state.season.name === 'summer' && crop.stage === 'growing' && tendTicks > 0 && !crop.tended) {
      reasons.push({ status: 'watch', text: levyActive(state, config) ? tr('lens.why.field_untended_levy') : tr('lens.why.field_untended') });
    }
    if (crop.stage === 'ripe' && state.season && state.season.name === 'winter') reasons.push({ status: 'bad', text: tr('lens.why.field_rotting') });
    // REALISM.md R2: a ripe field past its harvest window loses part of its crop.
    const calendar = config.agriculture && config.agriculture.calendar;
    if (calendar && calendar.enabled === true && crop.stage === 'ripe') {
      const window = Math.max(0, Number(calendar.windowTicks) || 0);
      const left = Math.max(0, window - (Number(crop.ripeTicks) || 0));
      details.push([tr('lens.detail.harvest_window'), left > 0 ? tr('lens.detail.ticks', { count: Math.round(left) }) : tr('lens.detail.window_past')]);
      if (Number(crop.loss) > 0) reasons.push({ status: 'watch', text: tr('lens.why.field_shattering', { pct: pct(Number(crop.loss)) }) });
    }
  } else if (type === 'farm' && structure.herd) {
    const herd = structure.herd;
    facts.push(tr('lens.here.herd', { count: Math.round(Number(herd.animals || 0)) }));
    facts.push(herd.location === 'summer' ? tr('lens.here.herd_up') : tr('lens.here.herd_home'));
    details.push([tr('lens.detail.produce'), tr('lens.detail.food_units', { amount: num(Math.round(Number(herd.store || 0) * 10) / 10) })]);
    if (herd.summer && Number.isFinite(Number(herd.summer.x))) {
      const steps = Math.max(Math.abs(herd.summer.x - structure.x), Math.abs(herd.summer.y - structure.y));
      details.push([tr('lens.detail.summer_pasture'), tr('lens.detail.at_steps', { x: herd.summer.x, y: herd.summer.y, count: steps })]);
    }
    // REALISM.md R2: the farm's hay against the winter's ration (`herding.hay`).
    const hay = getHaySettings(config.herding && config.herding.hay);
    if (hay.enabled && hay.perAnimal > 0) {
      const need = Number(herd.animals || 0) * hay.perAnimal;
      const stored = Number(herd.hay || 0);
      details.push([tr('lens.detail.hay'), tr('lens.detail.hay_of', { hay: Math.round(stored), need: Math.round(need) })]);
      const season = state.season && state.season.name;
      if ((season === 'autumn' || season === 'winter') && need > 0 && stored < need) reasons.push({ status: 'watch', text: tr('lens.why.herd_short_hay', { pct: pct(stored / need) }) });
    }
  } else if (type === 'canal') {
    const condition = Number(structure.condition);
    if (Number.isFinite(condition)) {
      facts.push(tr('lens.here.condition', { pct: pct(condition) }));
      if (condition < 0.5) reasons.push({ status: 'watch', text: tr('lens.why.canal_worn', { pct: pct(condition) }) });
    }
  } else if (type === 'lodge' && structure.routeId) {
    const route = ((state.hunting && state.hunting.routes) || []).find((entry) => entry.id === structure.routeId);
    if (route) {
      facts.push(tr('lens.here.route_stock', { stock: Math.round(Number(route.stock || 0)), capacity: Math.round(Number(route.capacity || 0)) }));
      if (Array.isArray(route.path)) details.push([tr('lens.detail.route_length'), tr('lens.detail.steps', { count: route.path.length })]);
    }
  } else if (type === 'granary') {
    const granaries = (state.structures || []).filter((entry) => entry && entry.type === 'granary').length;
    const capacity = granaries * Math.max(1, Number(config.preservation && config.preservation.granaryCapacity) || 150);
    const stored = Math.max(0, Number(state.stockpile && state.stockpile.provisions) || 0);
    facts.push(tr('lens.here.provisions', { stored: Math.round(stored), capacity: Math.round(capacity) }));
    details.push([tr('lens.detail.granaries'), String(granaries)]);
    const preserved = Number(state.preservation && state.preservation.stats && state.preservation.stats.preserved);
    if (Number.isFinite(preserved)) details.push([tr('lens.detail.preserved_total'), num(Math.round(preserved))]);
  } else if (type === 'trading_post') {
    const caravans = (state.trade && state.trade.caravans) || null;
    const active = caravans ? caravans.active.length : 0;
    facts.push(tr('lens.here.trading_post', { active, coins: num(Math.round(Number(state.trade && state.trade.coins) || 0)) }));
    if (caravans) details.push([tr('lens.detail.trade_trips'), num(caravans.stats.trips + caravans.stats.voyages)]);
    const house = state.trade && state.trade.house;
    if (house) details.push([tr('lens.detail.trade_house'), house.name]);
  } else if (type === 'hospital') {
    const hospitals = (state.structures || []).filter((entry) => entry && entry.type === 'hospital').length;
    const beds = hospitals * Math.max(0, Number(config.health && config.health.hospital && config.health.hospital.beds) || 0);
    const patients = dwarves.filter((dwarf) => dwarf && dwarf.sick && dwarf.sick.treated);
    facts.push(tr('lens.here.patients', { patients: patients.length, beds }));
    if (patients.length) details.push([tr('lens.detail.patients'), nameList(patients, state, config, 6)]);
    const waiting = dwarves.filter((dwarf) => dwarf && dwarf.sick && !dwarf.sick.treated).length;
    details.push([tr('lens.detail.sick_waiting'), String(waiting), waiting ? BAD : VALUE]);
  } else if (type === 'latrine') {
    const settings = getHealthSettings(config);
    const serves = settings.capacityPerLatrine * latrineLevel(structure);
    const latrines = (state.structures || []).filter((entry) => entry && entry.type === 'latrine').length;
    const capacity = sanitationCapacity(state, settings);
    facts.push(tr('lens.here.serves', { count: serves }));
    details.push([tr('lens.detail.latrines'), tr('lens.detail.latrines_value', { count: latrines, dwarves: capacity, people: dwarves.length }),
      capacity < dwarves.length ? STATUS_COLOR.watch : VALUE]);
  } else if (type === 'ruins') {
    const ruins = state.ruins || {};
    const relics = Object.keys((config.ruins && config.ruins.artifacts && config.ruins.artifacts.pool) || {}).length;
    const found = Object.keys(ruins.artifactsFound || {}).length;
    facts.push(tr('lens.here.rooms', { cleared: Number(ruins.roomsCleared || 0), count: Number(ruins.roomCount || 0) }));
    if (relics) facts.push(tr('lens.here.relics', { found, count: relics }));
    const parties = Array.isArray(ruins.expeditions) ? ruins.expeditions.length : 0;
    details.push([tr('lens.detail.expeditions'), String(parties)]);
  } else if (type === 'temple_of_ancestors') {
    const temple = state.temple || {};
    facts.push(tr('lens.here.stage', { stage: Number(temple.stage || 0), max: Number(temple.maxStage || 0) }));
  }
  const output = producedResources(structure, config);
  if (output.length) {
    details.push([tr('lens.detail.produces'), output.map((resource) => tr(`lens.resources.${resource}`, null, resource)).join(', ')]);
    details.push([tr('lens.detail.colony_store'), output.map((resource) => `${tr(`lens.resources.${resource}`, null, resource)} ${num(Math.round(Number(state.stockpile && state.stockpile[resource]) || 0))}`).join(' · ')]);
  }
  if (type === 'workshop' && state.tools) facts.push(tr('lens.here.tools', { level: Number(state.tools.level || 0), max: Number(state.tools.maxLevel || 0) }));
  if (type === 'alchemy_lab' && state.alchemy) {
    const stats = state.alchemy.stats || {};
    facts.push(state.alchemy.active ? tr('lens.here.brewing_now') : tr('lens.here.lab_idle'));
    details.push([tr('lens.detail.activations'), String(Number(stats.activations || 0))]);
  }
  if (type === 'well') {
    const water = Number(state.stockpile && state.stockpile.water);
    if (Number.isFinite(water)) details.push([tr('lens.detail.colony_store'), `${tr('lens.resources.water')} ${num(Math.round(water))}`]);
  }
  // REALISM.md R6: a building a flood soaked or a fire burnt sleeps no one until it is mended or rebuilt.
  if (structure.damage) reasons.push({ status: 'bad', text: tr(structure.damage.kind === 'fire' ? 'lens.why.burnt' : 'lens.why.flooded') });
  // REALISM.md R1: a well fouled by a latrine, a deepened well, a latrine fouling a well (with water quality on).
  const quality = waterQualitySettings(config);
  if (quality.enabled && (type === 'well' || type === 'latrine')) {
    const fouled = fouledWells(state, quality.reach, quality.sources);
    if (type === 'well') {
      const entry = fouled.find((item) => item.well.id === structure.id);
      const deep = wellLevel(structure) >= quality.deepWellLevel;
      details.push([tr('lens.detail.well_depth'), tr(deep ? 'lens.detail.well_deep' : 'lens.detail.well_shallow'), VALUE]);
      if (entry) reasons.push({ status: 'bad', text: tr('lens.why.well_fouled', { count: entry.sources[0].distance }) });
      const drought = Boolean(state.climate && state.climate.current && state.climate.current.drought);
      if (drought && !deep) reasons.push({ status: 'watch', text: tr('lens.why.well_drought', { pct: pct(quality.droughtYield) }) });
    } else {
      const near = fouled.map((item) => item.sources.find((source) => source.source.id === structure.id)).filter(Boolean);
      if (near.length) reasons.push({ status: 'bad', text: tr('lens.why.latrine_fouls', { count: near.length }) });
    }
  }
  // Fishing and the coast (FISHING.md 6.5).
  if (type === 'well') {
    const wellNode = nodeAt(state, structure.x, structure.y);
    if (wellNode && Number.isFinite(Number(wellNode.salinity))) {
      details.push([tr('lens.detail.lens_salinity'), `${pct(Number(wellNode.salinity))}%`, wellNode.brackish ? BAD : VALUE]);
      if (wellNode.brackish) reasons.push({ status: 'bad', text: tr('lens.why.well_brackish') });
    }
  }
  if ((type === 'fishing_hut' || type === 'jetty') && state.fishery && structure.bodyId) {
    fishFacts(state, config, structure.bodyId, facts, details, reasons, tr);
  }
  if (type === 'jetty') {
    const boats = Array.isArray(structure.boats) ? structure.boats.length : 0;
    const out = new Set((state.dwarves || []).filter((dwarf) => dwarf.job && dwarf.job.task === 'sail' && dwarf.job.data && dwarf.job.data.jettyId === structure.id
      && dwarf.x === structure.x && dwarf.y === structure.y).map((dwarf) => dwarf.job.data.boatId)).size;
    facts.push(tr('lens.here.boats', { count: boats, out }));
    const lost = Number(state.seaWorks && state.seaWorks.stats && state.seaWorks.stats.lost) || 0;
    details.push([tr('lens.detail.boats_lost'), String(lost), lost ? BAD : VALUE]);
  }
  if (type === 'lighthouse') facts.push(structure.lit ? tr('lens.here.lit') : tr('lens.here.unlit'));
  if (type === 'lighthouse' && !structure.lit) reasons.push({ status: 'watch', text: tr('lens.why.lighthouse_dark') });
  if (type === 'saltern' || type === 'jetty' || type === 'fishing_hut') {
    const salt = Number(state.seaWorks && state.seaWorks.salt);
    if (Number.isFinite(salt) && (type === 'saltern' || salt > 0)) details.push([tr('lens.detail.salt'), num(Math.round(salt))]);
  }
  if (type === 'cistern') {
    const cisternNode = (state.nodes || []).find((node) => node.source === 'cistern' && node.x === structure.x && node.y === structure.y);
    if (cisternNode) facts.push(tr('lens.here.cistern', { amount: num(Math.round(Number(cisternNode.remaining) * 10) / 10), capacity: num(cisternNode.capacity) }));
  }
  if (type === 'still' && state.coastalWater && state.coastalWater.stats) {
    details.push([tr('lens.detail.distilled'), num(Math.round(Number(state.coastalWater.stats.distilled) || 0))]);
  }
  if (type === 'canal' && state.canals && state.canals.stats) {
    details.push([tr('lens.detail.canal_works'), tr('lens.detail.canal_works_value', { dug: Number(state.canals.stats.dug || 0), repaired: Number(state.canals.stats.repaired || 0) })]);
  }
  if (type === 'watchtower' && state.raidStats) {
    details.push([tr('lens.detail.raids'), tr('lens.detail.raids_value', { count: Number(state.raidStats.count || 0), deaths: Number(state.raidStats.deaths || 0) })]);
  }
  const node = (type === 'well' || type === 'mine') ? nodeAt(state, structure.x, structure.y) : null;
  if (node) facts.push(tr('lens.here.node', { resource: tr(`lens.resources.${node.id}`, null, node.id), remaining: num(Math.max(0, node.remaining)), capacity: num(node.capacity) }));
  // A mine and the lode: the way to the Age's end and the surface veins left (LODE.md).
  const lode = type === 'mine' ? lodeView(state, config) : null;
  if (lode) {
    details.push([tr('lens.detail.lode'), tr('lens.detail.lode_value', { pct: Math.floor(100 * lode.progress) })]);
    if (lode.surfaceCap) {
      const left = Math.max(0, Math.ceil(100 * (1 - lode.surface / lode.surfaceCap)));
      details.push([tr('lens.detail.surface_veins'), lode.surfaceDry ? tr('lens.detail.surface_veins_dry') : tr('lens.detail.surface_veins_left', { pct: left }),
        lode.surfaceDry ? STATUS_COLOR.watch : VALUE]);
      if (lode.surfaceDry) reasons.push({ status: 'watch', text: tr('lens.why.surface_veins_dry') });
    }
  }
  if (slots > 0) facts.push(tr('lens.here.workers_of', { count: workers.length, slots }));
  else if (workers.length > 0) facts.push(tr('lens.here.workers', { count: workers.length }));
  if (workers.length) details.push([tr('lens.detail.at_work'), nameList(workers, state, config, 4)]);
  const near = nearestVillage(state, structure.x, structure.y);
  if (near) details.push([tr('lens.detail.village'), near.name ? tr('lens.tile.village_name', { name: near.name, id: near.short }) : near.short]);
  if (near && (type === 'outpost' || type === 'outpost_hall')) details.push([tr('lens.detail.founded'), villageFounding(near.village, config, tr)]);
  return { facts, details, reasons };
}

// A fished body's stock and this year's catch against its quota.
function fishFacts(state, config, bodyId, facts, details, reasons, tr) {
  const { fishBodies } = require('../../simulation/land/fish_stocks');
  const body = fishBodies(state.terrain, config).bodies.find((entry) => entry.id === bodyId);
  const book = state.fishery.books && state.fishery.books[bodyId];
  if (!body || !book || !(body.K > 0)) return;
  const share = Math.max(0, Math.min(1, Number(book.N) / body.K));
  const level = share >= 0.4 ? 'plenty' : share >= 0.15 ? 'fair' : 'scarce';
  facts.push(tr('lens.here.fish', { level: tr(`lens.fish.${level}`), pct: pct(share) }));
  const intensity = Number(config.fishing && config.fishing.intensity) || 0.15;
  details.push([tr('lens.detail.year_catch'), tr('lens.detail.year_catch_value', { taken: num(Math.round(Number(book.yearTaken) * 10) / 10), quota: num(Math.round(Number(book.yearStart) * intensity * 10) / 10) })]);
  if (body.kind === 'sea') {
    const offshore = state.fishery.books.offshore;
    const off = fishBodies(state.terrain, config).bodies.find((entry) => entry.id === 'offshore');
    if (offshore && off && off.K > 0) details.push([tr('lens.detail.offshore'), `${pct(Math.max(0, Math.min(1, Number(offshore.N) / off.K)))}%`]);
  }
  if (level === 'scarce') reasons.push({ status: 'watch', text: tr('lens.why.fish_scarce') });
}

// The problems of a resource node.
function nodeReasons(node, config, tr) {
  if (!node || !(Number(node.capacity) > 0)) return [];
  if (Number(node.remaining) <= 0) return [{ status: 'bad', text: tr('lens.why.source_dry') }];
  if (Number(node.remaining) < Number(node.capacity) * getLensSettings(config).lowShare) return [{ status: 'watch', text: tr('lens.why.source_low') }];
  return [];
}

// The camps whose ground covers a cell.
function campsAt(state, x, y) {
  return ((state.externalCamps && state.externalCamps.camps) || [])
    .filter((camp) => camp && Math.max(Math.abs(camp.x - x), Math.abs(camp.y - y)) <= Math.max(0, Number(camp.radius || 0)));
}

// A camp's facts.
function campInfo(camp, state, tr) {
  const facts = [tr(`lens.camp_roles.${camp.role}`, null, camp.role), tr(`lens.camp_phases.${camp.phase}`, null, camp.phase)];
  const details = [];
  const left = Number(camp.phaseTicksRemaining);
  if (Number.isFinite(left) && left > 0) facts.push(tr('lens.here.ticks_left', { count: Math.round(left) }));
  const caravan = Number(camp.nextCaravanTick) - Number(state.tick || 0);
  if (camp.role === 'trade' && Number.isFinite(caravan) && caravan > 0) details.push([tr('lens.detail.next_caravan'), tr('lens.detail.ticks', { count: Math.round(caravan) })]);
  const actions = Array.isArray(camp.tradeActions) ? camp.tradeActions.length : Number(camp.tradeActions);
  if (Number.isFinite(actions)) details.push([tr('lens.detail.trades_made'), String(actions)]);
  const reasons = camp.role === 'raider' ? [{ status: 'bad', text: tr('lens.why.raider_camp') }] : [];
  return { facts, details, reasons };
}

// The merchant's facts.
function merchantInfo(merchant, tr) {
  const done = Math.max(0, Number(merchant.tradeCount || 0));
  const max = Math.max(0, Number(merchant.tradesMax || 0));
  const facts = [tr(`lens.merchant_phases.${merchant.phase}`, null, merchant.phase),
    max ? tr('lens.here.trades_of', { done, max }) : tr('lens.here.trades_left', { count: Math.max(0, Number(merchant.tradesRemaining || 0)) })];
  const details = [];
  const log = Object.entries(merchant.tradeLog || {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
  if (log.length) {
    details.push([tr('lens.detail.traded'), log.map(([pair, count]) => {
      const [give, take] = pair.split('->');
      return `${tr(`lens.resources.${give}`, null, give)}→${tr(`lens.resources.${take}`, null, take)} ×${count}`;
    }).join(', ')]);
  }
  return { facts, details, reasons: [] };
}

// A wild herd's facts: its head count and, for a herd of the map's view (src/render/map/wild_herds.js), what
// it is doing (on its way and where to, resting on its way, grazing or resting on its summer or winter range).
function herdInfo(herd, tr) {
  const facts = [tr('lens.here.herd', { count: Math.round(Number(herd.remaining || 0)) })];
  const heading = { east: 'lens.here.herd_migrating_east', west: 'lens.here.herd_migrating_west', north: 'lens.here.herd_migrating_north', south: 'lens.here.herd_migrating_south' };
  const doing = { grazing: 'lens.here.herd_grazing', resting: 'lens.here.herd_resting' };
  const range = { summer: 'lens.here.herd_range_summer', winter: 'lens.here.herd_range_winter' };
  if (herd.mode === 'migrating' && heading[herd.heading]) facts.push(tr(heading[herd.heading]));
  else if (herd.mode === 'stopover') facts.push(tr('lens.here.herd_stopover'));
  else if (doing[herd.mode]) {
    facts.push(tr(doing[herd.mode]));
    if (range[herd.range]) facts.push(tr(range[herd.range]));
  }
  const details = [];
  if (Number(herd.initial) > 0) details.push([tr('lens.detail.hunted'), tr('lens.detail.hunted_value', { taken: Math.round(Number(herd.taken || 0)), initial: Math.round(Number(herd.initial)) })]);
  return { facts, details, reasons: [] };
}

// Age in whole years.
function ageYears(dwarf, config) {
  return Math.floor(Math.max(0, Number(dwarf.ageTicks || 0)) / Math.max(1, resolveYearTicks(config)));
}

// The lines of work a dwarf knows best: [{ line, share }] above 1%, best first.
function bestLines(dwarf, limit = 3) {
  return Object.entries(dwarf.experience || {})
    .map(([line, share]) => ({ line, share: Number(share) || 0 }))
    .filter((entry) => entry.share >= 0.01)
    .sort((a, b) => b.share - a.share || a.line.localeCompare(b.line))
    .slice(0, limit);
}

// The quick panel's two rows of a dwarf and its detail rows and reasons.
function dwarfInfo(dwarf, state, config, tr, cache = createDwarfIdentityCache()) {
  const distressAt = getOutcomeRewardSettings(config).distressThreshold;
  const identity = resolveDwarfIdentity(dwarf, state, config, { cache });
  const caste = dwarf.role ? tr(`panels.inspect.roles.${dwarf.role}`, null, dwarf.role) : '';
  const needs = dwarf.needs || {};
  const health = Number(dwarf.state && dwarf.state.health);
  const tick = Number(state.tick || 0);
  const years = ageYears(dwarf, config);
  const stage = tr(`panels.inspect.stages.${slugKey(dwarf.lifeStage || 'unknown')}`, null, dwarf.lifeStage || '');
  const head = [seg(identity.name, VALUE)];
  if (caste) head.push(seg(` · ${caste}`, MUTED));
  // The life stage only when it is not the usual one (children and elders).
  if (stage && dwarf.lifeStage && dwarf.lifeStage !== 'adult') head.push(seg(` · ${stage.toLocaleLowerCase()}`, MUTED));
  const line = [seg(`  ${jobText(dwarf, tr)}`), seg(` · ${tr('lens.dwarf.hunger')} `, MUTED),
    seg(bar(needs.hunger), Number(needs.hunger || 0) >= distressAt ? BAD : VALUE),
    seg(` ${tr('lens.dwarf.thirst')} `, MUTED), seg(bar(needs.thirst), Number(needs.thirst || 0) >= distressAt ? BAD : VALUE)];
  if (Number.isFinite(health) && health < 0.95) line.push(seg(` ${tr('lens.dwarf.health')} `, MUTED), seg(bar(health), health < 0.5 ? BAD : VALUE));
  if (dwarf.sick) line.push(seg(` · ${dwarf.sick.treated ? tr('lens.dwarf.in_hospital') : tr('lens.dwarf.sick')}`, BAD));
  if (dwarf.pregnancy) line.push(seg(` · ${tr('lens.dwarf.expecting')}`, VALUE));

  const details = [];
  if (identity.house) details.push([tr('lens.detail.house_name'), identity.house]);
  details.push([tr('lens.detail.caste'), [caste, stage.toLocaleLowerCase()].filter(Boolean).join(' · ')]);
  details.push([tr('lens.detail.age'), tr('lens.detail.age_value', { ticks: Math.round(Number(dwarf.ageTicks || 0)), years })]);
  if (dwarf.clanId) details.push([tr('lens.detail.clan'), getClanLabel(config, dwarf.clanId)]);
  if (Number.isFinite(health)) details.push([tr('lens.detail.health'), `${bar(health)} ${pct(health)}%`, health < 0.5 ? BAD : VALUE]);
  details.push([tr('lens.detail.hunger'), `${bar(needs.hunger)} ${pct(needs.hunger)}%`, Number(needs.hunger || 0) >= distressAt ? BAD : VALUE]);
  details.push([tr('lens.detail.thirst'), `${bar(needs.thirst)} ${pct(needs.thirst)}%`, Number(needs.thirst || 0) >= distressAt ? BAD : VALUE]);
  const morale = Number(dwarf.state && dwarf.state.morale);
  if (Number.isFinite(morale)) {
    const mood = tr(`panels.inspect.moods.${slugKey(describeMorale(morale))}`, null, describeMorale(morale));
    details.push([tr('lens.detail.mood'), `${mood} · ${tr('lens.detail.fatigue_value', { pct: pct(dwarf.state.fatigue) })}`]);
  }
  if (dwarf.sick) {
    const left = Math.max(0, Math.round(Number(dwarf.sick.until || 0) - tick));
    details.push([tr('lens.detail.illness'), `${dwarf.sick.treated ? tr('lens.dwarf.in_hospital') : tr('lens.dwarf.sick')} · ${tr('lens.detail.ticks', { count: left })}`, BAD]);
  }
  if (dwarf.pregnancy) {
    const due = Math.max(0, Math.round(Number(dwarf.pregnancy.dueTick || 0) - tick));
    details.push([tr('lens.detail.expecting'), tr('lens.detail.due_in', { count: due })]);
  }
  const partner = dwarf.partnerId && (state.dwarves || []).find((entry) => entry && entry.id === dwarf.partnerId);
  if (partner) details.push([tr('lens.detail.partner'), dwarfName(partner, state, config, cache)]);
  const home = dwarf.homeId && (state.structures || []).find((entry) => entry && entry.id === dwarf.homeId);
  if (home) {
    const homeVillage = nearestVillage(state, home.x, home.y);
    const where = homeVillage ? (homeVillage.name || homeVillage.short) : '';
    details.push([tr('lens.detail.home'), tr('lens.detail.home_value', { x: home.x, y: home.y, village: where })]);
  } else if (dwarf.lifeStage !== 'child') details.push([tr('lens.detail.home'), tr('lens.detail.homeless'), BAD]);
  details.push([tr('lens.detail.work'), jobText(dwarf, tr)]);
  const target = dwarf.job && dwarf.job.target;
  if (target && Number.isFinite(Number(target.x))) {
    const steps = Math.max(Math.abs(target.x - dwarf.x), Math.abs(target.y - dwarf.y));
    details.push([tr('lens.detail.heading_to'), tr('lens.detail.at_steps', { x: target.x, y: target.y, count: steps })]);
  }
  const lines = bestLines(dwarf);
  if (lines.length) details.push([tr('lens.detail.skills'), lines.map((entry) => `${tr(`lens.lines.${entry.line}`, null, entry.line)} ${pct(entry.share)}%`).join(' · ')]);

  const reasons = [];
  if (Number(needs.hunger || 0) >= distressAt) reasons.push({ status: 'bad', text: tr('lens.why.hungry') });
  if (Number(needs.thirst || 0) >= distressAt) reasons.push({ status: 'bad', text: tr('lens.why.thirsty') });
  if (dwarf.sick) reasons.push({ status: 'watch', text: tr('lens.why.sick') });
  const pace = weaknessPace(dwarf, weaknessSettings(config));
  if (pace < 1) reasons.push({ status: 'watch', text: tr('lens.why.weak', { pct: pct(pace) }) });
  if (warmthSettings(config).enabled && state.season && state.season.name === 'winter' && !isClothed(dwarf, clothedShare(state))) {
    reasons.push({ status: 'watch', text: tr('lens.why.unclothed') });
  }
  if (!dwarf.job && !dwarf.patrol && dwarf.lifeStage === 'adult' && !dwarf.sick) {
    reasons.push({ status: 'info', text: levyActive(state, config) ? tr('lens.why.idle_levy') : tr('lens.why.idle') });
  }
  return { name: identity.name, head, line, details, reasons };
}

// The tile's first rows (terrain, season, water; land; herd route, road, village) and its detail facts.
function tileInfo(state, config, x, y, depth, tr) {
  const terrain = viewTerrain(state, depth);
  const type = terrainAt(terrain, x, y);
  const name = type ? tr(`lens.terrain.${type}`, null, type) : tr('lens.terrain.unknown');
  const rows = [];
  const details = [];
  if (depth > 0) {
    rows.push(row([seg(name, VALUE), seg(` · ${tr('lens.tile.floor', { depth })}`, MUTED)], 0));
    return { name, rows, details };
  }
  const season = state.season && state.season.name ? seasonName(state.season.name, config) : '';
  const water = layerAt(state, 'waterDistance', x, y);
  const first = [seg(name, VALUE)];
  if (season) first.push(seg(` · ${season}`, MUTED));
  // The sea as salt water (FISHING.md 5.1): its depth, and the rivers' brackish tidal reach, instead of the water's steps.
  const salinity = salinityAt(terrain, x, y);
  const seaDepth = salinity === 'sea' ? seaDepthAt(terrain, config, x, y) : null;
  if (seaDepth !== null) first.push(seg(` · ${tr('lens.tile.sea', { depth: seaDepth })}`, MUTED));
  else if (salinity === 'brackish') first.push(seg(` · ${tr('lens.tile.brackish')}`, MUTED));
  else if (water !== null && water > 0) first.push(seg(` · ${tr('lens.tile.water_steps', { count: Math.round(water) })}`, MUTED));
  else if (water === 0) first.push(seg(` · ${tr('lens.tile.water_here')}`, MUTED));
  rows.push(row(first, 0));
  const land = [];
  const fertility = layerAt(state, 'fertility', x, y);
  const irrigation = layerAt(state, 'irrigation', x, y);
  if (fertility !== null && fertility > 0) {
    land.push(tr('lens.tile.fertile', { pct: pct(fertility) }));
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
  // How the water is crossed now (`waterCrossing`, FISHING.md 14.3) and a weir across it (14.4).
  const crossing = crossingKind(state, config, type, x, y);
  if (crossing) extra.push(tr(`lens.tile.crossing.${crossing}`));
  const weir = ((state.fishery && state.fishery.weirs) || []).find((entry) => entry.x === x && entry.y === y) || null;
  if (weir) extra.push(weir.broken ? tr('lens.tile.weir_broken') : tr('lens.tile.weir', { n: Math.round(Number(weir.trap || 0) * 10) / 10 }));
  const road = state.roads && state.roads.types && state.roads.types[y] && state.roads.types[y][x];
  if (road) extra.push(tr(`lens.roads.${road}`, null, road));
  // A cart track or a footpath (display.trails): scenery, named by what it leads to.
  const trail = road ? null : trailAt(state, config, x, y);
  const trailName = trail
    ? tr(trail.kind === 'track' ? 'lens.trails.track_to' : 'lens.trails.footpath_to',
      { target: tr(`lens.trails.targets.${trail.leadsTo}`, null, trail.leadsTo) })
    : null;
  if (trailName) extra.push(trailName);
  // Ruins of a lost civilization (display.ruins): scenery drawn on the land, under roads and buildings.
  const ruin = road ? null : ruinFeatureAt(state, config, x, y);
  const ruinName = ruin ? tr(`lens.ruins.${ruin}`, null, ruin) : null;
  if (ruinName) extra.push(ruinName);
  // Altitude belt (display.terrain.belts): presentation, shown above the lowland only.
  const belt = beltAt(state, config, terrain, x, y);
  const beltName = belt ? tr(`lens.belts.${belt}`) : null;
  if (beltName && belt !== 'lowland') extra.push(beltName);
  // REALISM.md R6: the rivers' flood plain, and the flood standing over it now.
  const flood = floodSettings(config);
  const onPlain = flood.enabled && riseAt(floodPlain(state, flood), x, y) < Infinity;
  const plainName = onPlain ? tr(floodedAt(state, config, x, y, flood) ? 'lens.tile.flooded' : 'lens.tile.flood_plain') : null;
  if (plainName) extra.push(plainName);
  const dyke = onPlain && flood.great.dykes.enabled ? dykeAt(state, floodPlain(state, flood), x, y) : 0;
  if (dyke > 0) extra.push(tr('lens.tile.dyke'));
  const village = villageText(state, x, y, tr);
  if (village) extra.push(village);
  if (extra.length) rows.push(row([seg(extra.join(' · '), MUTED)], 4));
  if (fertility !== null) details.push([tr('lens.detail.fertility'), `${bar(fertility)} ${pct(fertility)}%`]);
  if (irrigation !== null) details.push([tr('lens.detail.irrigation'), `${bar(irrigation)} ${pct(irrigation)}%`]);
  if (forest !== null) details.push([tr('lens.detail.forest'), `${bar(forest)} ${pct(forest)}%`]);
  if (pasture !== null) details.push([tr('lens.detail.pasture'), `${bar(pasture)} ${pct(pasture)}%`]);
  const elevation = layerAt(state, 'elevation', x, y);
  if (elevation !== null) details.push([tr('lens.detail.elevation'), `${bar(elevation)} ${pct(elevation)}%`]);
  if (beltName) details.push([tr('lens.detail.belt'), beltName]);
  if (water !== null) details.push([tr('lens.detail.water'), water === 0 ? tr('lens.tile.water_here') : tr('lens.detail.steps', { count: Math.round(water) })]);
  // On a world with a salt sea every water cell says what water it holds.
  if (salinity && (salinity !== 'fresh' || Array.isArray(terrain.brackish))) {
    details.push([tr('lens.detail.water_kind'), tr(`lens.detail.water_kinds.${salinity}`)]);
  }
  if (seaDepth !== null) details.push([tr('lens.detail.sea_depth'), tr('lens.detail.sea_depth_value', { count: seaDepth })]);
  if (route !== null && route > 0) details.push([tr('lens.detail.herd_route'), tr('lens.detail.yes')]);
  if (crossing) details.push([tr('lens.detail.crossing'), tr(`lens.tile.crossing.${crossing}`)]);
  if (plainName) details.push([tr('lens.detail.flood_plain'), plainName]);
  if (dyke > 0) details.push([tr('lens.detail.dyke'), `${bar(dyke)} ${pct(dyke)}%`]);
  if (weir) details.push([tr('lens.detail.weir'), weir.broken ? tr('lens.tile.weir_broken') : tr('lens.tile.weir', { n: Math.round(Number(weir.trap || 0) * 10) / 10 })]);
  if (ruinName) details.push([tr('lens.detail.ruins'), tr('lens.detail.ruins_value', { name: ruinName })]);
  if (trailName) details.push([tr('lens.detail.trail'), tr('lens.detail.trail_value', { name: trailName })]);
  if (village) details.push([tr('lens.detail.village'), village]);
  const near = nearestVillage(state, x, y);
  if (near && near.steps === 0) {
    details.push([tr('lens.detail.founded'), villageFounding(near.village, config, tr)]);
    const houses = (state.structures || []).filter((entry) => entry && entry.type === 'house'
      && nearestVillage(state, entry.x, entry.y).village === near.village).length;
    details.push([tr('lens.detail.houses'), String(houses)]);
  }
  return { name, rows, details };
}

// How a lake or river cell is crossed now with `waterCrossing` on: a bridge, sound or thin ice, a ford or a swim
// (null on land or with the switch off).
function crossingKind(state, config, type, x, y) {
  const settings = getWaterCrossingSettings(config);
  if (!settings.enabled || !isOpenWaterType(type)) return null;
  if (onBridge(state, x, y)) return 'bridge';
  if (isFrozenSeason(settings, state.season && state.season.name)) return isThinIce(state, settings) ? 'thin_ice' : 'ice';
  return type === 'river' ? 'ford' : 'swim';
}

// The dwarves on an Underrealm floor (on duty there).
function crewOn(state, depth) {
  return (state.dwarves || []).filter((dwarf) => dwarf && dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false
    && Number(dwarf.underrealmDuty.depth) === depth);
}

// Whether a deep raid is under way on the floor.
function deepRaidOn(state, depth) {
  const faction = state.underrealm && state.underrealm.deepFaction;
  return Boolean(faction && faction.activeRaidsByDepth && faction.activeRaidsByDepth[String(depth)]);
}

// An Underrealm floor's facts: its crew, guards and raids.
function floorInfo(state, config, depth, tr) {
  const crew = crewOn(state, depth);
  const assigned = state.underrealm && state.underrealm.crew && state.underrealm.crew.assignedByDepth;
  const count = crew.length || Math.max(0, Math.floor(Number(assigned && assigned[String(depth)]) || 0));
  const guards = crew.filter((dwarf) => dwarf.underrealmDuty.role === 'guard').length;
  const facts = [tr('lens.here.crew', { count })];
  const details = [];
  if (crew.length) details.push([tr('lens.detail.crew'), nameList(crew, state, config, 6)]);
  details.push([tr('lens.detail.guards'), String(guards)]);
  const raid = deepRaidOn(state, depth);
  details.push([tr('lens.detail.deep_raid'), raid ? tr('lens.detail.yes') : tr('lens.detail.no'), raid ? BAD : VALUE]);
  const reasons = raid ? [{ status: 'bad', text: tr('lens.why.deep_raid') }] : [];
  return { facts, details, reasons };
}

module.exports = {
  HEADING, MUTED, VALUE, BAD,
  lensTranslator, viewDepth, row, seg, fact, heading, bar, pct, num, fitRow, wrapRow, keepRows,
  viewTerrain, terrainAt, layerAt, nearestVillage, villageText, nodeAt, workersAt, jobStructure, jobText, buildSite,
  nameList, structureInfo, nodeReasons, campsAt, campInfo, merchantInfo, herdInfo, dwarfInfo, tileInfo, floorInfo,
  crewOn, deepRaidOn, dwarvesAt,
};
