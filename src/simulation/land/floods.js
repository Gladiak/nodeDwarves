'use strict';

// Floods (REALISM.md R6, `disasters.floods`): at the start of a flood season (spring, the snowmelt) the rivers may
// overflow onto their plain (`flood_plain.js`), with `chance` a season, `wetFactor` times as likely in a wet year (the
// climate index at `wetIndex` or more) and never in a drought year. A flood has a depth drawn in [`minDepth`, 1] (how
// much of the plain it reaches) and lasts `durationTicks`. When the water comes: the fields under it are marked (their
// crop yields `fieldYield`, the named factor `flood` of the harvest, and their sowing waits for the water to go) and
// their soil gains `silt` of fertility (up to `siltMax`), the buildings of `damage` under it are damaged (a house
// sleeps no one until it is mended, `building_damage.js`), a share of the provisions spoils (`granaryLoss` times the
// share of the granaries under water), and each dwarf on the surface caught on the flooded ground drowns with
// `drownRisk` (the avoidable cause `drowning`); while it lasts, a dwarf who steps onto flooded ground, knowing the water
// is there, drowns with `wadeRisk` once a cell. The first flood teaches the council where the water comes (`seen`, read
// by the houses' siting). The Event Log tells each flood and each drowning. Draws only in its own stream; the record
// is `state.disasters.flood`.
// The great flood (`great`, E338): summer floods too, each season with its share of the chance (`seasons`); the river
// gives `warnTicks` of warning, rain falling all the while (`warning`), in which the low stores are carried uphill
// (`flood_works.js`); the water takes `hayLoss` of the hay of the farms it finds and the granaries' share only where
// nobody carried them off, and each bridge over the river goes with `bridgeLoss` times the depth, queued to be built
// again; the dykes hold a flood no deeper than `dykes.holds` times their condition.

const { floodSettings, floodPlain, riseAt, floodedAt } = require('./flood_plain');
const { turnDykes } = require('./flood_works');
const { getClimateIndex } = require('./climate');
const { damageStructure } = require('../economy/building_damage');
const { queueBridge } = require('../economy/roads');
const { recordDeaths } = require('../people/deaths');
const { emitSecondaryEvent, buildSecondaryActor, buildSecondaryLocation } = require('../narrative/secondary_events');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function onSurface(dwarf) {
  const below = dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false && Number(dwarf.underrealmDuty.depth || 0) > 0;
  return !dwarf.expedition && !dwarf.guildPartyId && !dwarf.tradeCaravanId && !below;
}

function ensureFloodRecord(state) {
  if (!state.disasters || typeof state.disasters !== 'object') state.disasters = {};
  const record = state.disasters;
  if (!record.flood || typeof record.flood !== 'object') {
    record.flood = { season: null, active: null, seen: false, last: {}, history: [],
      stats: { floods: 0, fieldsFlooded: 0, buildingsDamaged: 0, provisionsLost: 0, drowned: 0, caught: 0, waded: 0 } };
  }
  return record.flood;
}

function isDrought(state) {
  return Boolean(state.climate && state.climate.current && state.climate.current.drought);
}

// This season's flood chance (0 in a drought year).
function floodChance(state, settings) {
  if (isDrought(state)) return 0;
  const wet = getClimateIndex(state) >= settings.wetIndex;
  const share = settings.great.enabled ? num(settings.great.seasons[state.season.name]) : 1;
  return Math.min(1, settings.chance * (wet ? settings.wetFactor : 1) * share);
}

function drown(state, config, record, victims) {
  if (!victims.length) return;
  const ids = new Set(victims.map((dwarf) => dwarf.id));
  for (const dwarf of victims) dwarf.job = null;
  state.dwarves = state.dwarves.filter((dwarf) => !ids.has(dwarf.id));
  state.jobs = state.jobs.filter((job) => !ids.has(job.dwarfId));
  recordDeaths(state, 'drowning', victims.length);
  record.stats.drowned += victims.length;
  for (const dwarf of victims) {
    emitSecondaryEvent(state, config, {
      type: 'disaster.flood_drowning',
      category: 'world',
      message: `Drowning: ${dwarf.id} was caught by the flood`,
      actors: [buildSecondaryActor('dwarf', dwarf.id, 'primary')],
      location: buildSecondaryLocation(dwarf),
      causes: [{ kind: 'threshold', ref: 'disasters.floods', metric: 'water', value: 'flood' }],
      consequences: [{ kind: 'status', targetKind: 'dwarf', targetId: dwarf.id, metric: 'alive', value: false, unit: null }],
      source: 'water',
      tags: ['water', 'drowning', 'disaster'],
    });
  }
}

// What the Event Log says of a flood: only what the water reached.
function floodMessage(fields, houses) {
  const reached = [fields > 0 ? `fields under water: ${fields}` : '', houses > 0 ? `houses under water: ${houses}` : ''].filter(Boolean);
  return ['Flood: the river overflowed its plain', reached.join(', ')].filter(Boolean).join('; ');
}

function tell(state, config, type, message, metric, value) {
  emitSecondaryEvent(state, config, {
    type, category: 'world', message,
    causes: [{ kind: 'threshold', ref: 'disasters.floods', metric: 'flood', value: metric }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'land', metric, value, unit: null }],
    source: 'water',
    tags: ['water', 'flood', 'disaster'],
  });
}

// The river rises: the rain sets in and the colony has until `comesTick` to carry its low stores uphill.
function warn(state, config, settings, record) {
  const tick = Number(state.tick || 0);
  record.warning = { startTick: tick, comesTick: tick + settings.great.warnTicks, carried: [] };
  if (state.weather) state.weather = { type: 'rain', ticksRemaining: settings.great.warnTicks, duration: settings.great.warnTicks };
  tell(state, config, 'disaster.flood_warning', 'Flood: the rain does not stop and the river is rising', 'warning', true);
}

// The dykes no deeper flood would top: the bank cells the water does not enter.
function heldDykes(record, settings, depth) {
  return Object.entries(record.dykes || {}).filter(([, condition]) => depth <= settings.great.dykes.holds * num(condition)).map(([cell]) => Number(cell));
}

// The river carries off bridges; each is queued to be built again.
function takeBridges(state, settings, depth) {
  const roads = state.roads;
  if (!roads || !Array.isArray(roads.types) || !(settings.great.bridgeLoss > 0)) return 0;
  const lost = [];
  roads.types.forEach((row, y) => (row || []).forEach((type, x) => {
    if (type === 'bridge' && settings.waters.has(state.terrain.types[y][x]) && Math.random() < settings.great.bridgeLoss * depth) lost.push({ x, y });
  }));
  if (!lost.length) return 0;
  for (const { x, y } of lost) roads.types[y][x] = null;
  roads.version = num(roads.version) + 1;
  roads.bridgeVersion = num(roads.bridgeVersion) + 1;
  for (const { x, y } of lost) queueBridge(state, x, y);
  return lost.length;
}

// The water comes: fields, buildings, the granaries' provisions and the dwarves caught on the plain.
function startFlood(state, config, settings, record, plain) {
  const depth = settings.minDepth + (1 - settings.minDepth) * Math.random();
  const limit = depth * settings.riseHeight;
  const tick = Number(state.tick || 0);
  const carried = new Set(record.warning ? record.warning.carried : []);
  const held = settings.great.dykes.enabled ? heldDykes(record, settings, depth) : [];
  record.active = { startTick: tick, untilTick: tick + settings.durationTicks, depth, ...(held.length ? { held } : {}) };
  delete record.warning;
  const under = (x, y) => floodedAt(state, config, x, y, settings);
  let dry = 0;
  let hay = 0;
  let saved = 0;
  const layers = state.mapLayers;
  let fields = 0;
  let damagedCount = 0;
  let granaries = 0;
  let granariesUnder = 0;
  for (const structure of state.structures || []) {
    if (!structure) continue;
    const wet = under(structure.x, structure.y);
    if (structure.type === 'granary') {
      granaries += 1;
      if (wet && !carried.has(structure.id)) granariesUnder += 1;
    }
    if (!wet) {
      if (structure.crop && held.length && riseAt(plain, structure.x, structure.y) < limit) dry += 1;
      continue;
    }
    if (carried.has(structure.id)) saved += 1;
    else if (settings.great.enabled && structure.herd && num(structure.herd.hay) > 0) {
      hay += structure.herd.hay * settings.great.hayLoss;
      structure.herd.hay *= 1 - settings.great.hayLoss;
    }
    if (structure.crop) {
      structure.crop.flooded = true;
      fields += 1;
      const index = structure.y * layers.width + structure.x;
      if (settings.silt > 0 && layers.fertility[index] < settings.siltMax) {
        layers.fertility[index] = Math.min(settings.siltMax, layers.fertility[index] + settings.silt);
      }
    } else if (settings.damage.has(structure.type) && damageStructure(state, structure, 'flood')) {
      damagedCount += 1;
    }
  }
  let lost = 0;
  if (granariesUnder > 0 && settings.granaryLoss > 0) {
    lost = num(state.stockpile.provisions) * settings.granaryLoss * (granariesUnder / granaries);
    state.stockpile.provisions = num(state.stockpile.provisions) - lost;
  }
  let caught = 0;
  const victims = [];
  for (const dwarf of state.dwarves) {
    if (!onSurface(dwarf) || !under(dwarf.x, dwarf.y)) continue;
    caught += 1;
    if (settings.drownRisk > 0 && Math.random() < settings.drownRisk) victims.push(dwarf);
  }
  const bridges = settings.great.enabled ? takeBridges(state, settings, depth) : 0;
  record.seen = true;
  record.stats.floods += 1;
  record.stats.fieldsFlooded += fields;
  record.stats.buildingsDamaged += damagedCount;
  record.stats.provisionsLost += lost;
  record.stats.caught = num(record.stats.caught) + caught;
  if (settings.great.enabled) {
    record.stats.bridgesLost = num(record.stats.bridgesLost) + bridges;
    record.stats.hayLost = num(record.stats.hayLost) + hay;
    record.stats.storesCarried = num(record.stats.storesCarried) + saved;
    record.stats.fieldsHeld = num(record.stats.fieldsHeld) + dry;
  }
  record.history = [...record.history, { tick, depth: Number(depth.toFixed(3)), fields, damaged: damagedCount, caught, drowned: victims.length }].slice(-12);
  emitSecondaryEvent(state, config, {
    type: 'disaster.flood',
    category: 'world',
    message: floodMessage(fields, damagedCount),
    causes: [{ kind: 'threshold', ref: 'disasters.floods', metric: 'flood', value: Number(depth.toFixed(2)) }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'land', metric: 'flood', value: fields, unit: null }],
    source: 'water',
    tags: ['water', 'flood', 'disaster'],
  });
  if (bridges > 0) tell(state, config, 'disaster.flood_bridges', bridges === 1 ? 'Flood: the river carried off a stretch of bridge' : `Flood: the river carried off ${bridges} stretches of bridge`, 'bridges', bridges);
  if (dry > 0) tell(state, config, 'disaster.flood_held', dry === 1 ? 'Flood: the dykes held and kept a field dry' : `Flood: the dykes held and kept ${dry} fields dry`, 'dykes', dry);
  if (saved > 0) tell(state, config, 'disaster.flood_saved', 'Flood: the stores by the river had been carried uphill in time', 'stores', saved);
  drown(state, config, record, victims);
  record.last = {};
  for (const dwarf of state.dwarves) record.last[dwarf.id] = `${dwarf.x},${dwarf.y}`;
}

// While the water stands: a dwarf stepping onto flooded ground runs the wading risk once a cell.
function wade(state, config, settings, record) {
  const previous = record.last || {};
  const last = {};
  const victims = [];
  for (const dwarf of state.dwarves) {
    const cell = `${dwarf.x},${dwarf.y}`;
    last[dwarf.id] = cell;
    if (previous[dwarf.id] === cell || !onSurface(dwarf) || !floodedAt(state, config, dwarf.x, dwarf.y, settings)) continue;
    record.stats.waded = num(record.stats.waded) + 1;
    if (settings.wadeRisk > 0 && Math.random() < settings.wadeRisk) victims.push(dwarf);
  }
  record.last = last;
  drown(state, config, record, victims);
}

// Per tick: a flood season may bring a flood at its start; a flood under way drowns waders and ends at its time.
function updateFloods(state, config) {
  const settings = floodSettings(config);
  if (!settings.enabled || !state.season || !state.mapLayers) return;
  const plain = floodPlain(state, settings);
  if (!plain) return;
  const record = ensureFloodRecord(state);
  const season = state.season.name;
  if (record.active) {
    if (Number(state.tick || 0) >= record.active.untilTick) {
      record.active = null;
      record.last = {};
    } else {
      wade(state, config, settings, record);
    }
  }
  if (record.warning && Number(state.tick || 0) >= record.warning.comesTick) startFlood(state, config, settings, record, plain);
  if (season === record.season) return;
  const first = record.season === null;
  record.season = season;
  // The season the record began in is only noted: a flood comes at a season's start, never in the middle of one.
  if (first) return;
  // The crops' flood marks last for the year: cleared when spring comes again (before a new flood may come).
  if (season === 'spring') {
    for (const structure of state.structures || []) if (structure && structure.crop) delete structure.crop.flooded;
  }
  if (turnDykes(state, settings, plain, record, season) && !record.dykes) {
    record.dykes = {};
    tell(state, config, 'disaster.dykes', 'Flood: the council has dykes raised along the river', 'dykes', record.works.length);
  }
  if (!settings.seasons.has(season) || record.active || record.warning || !plain.cells) return;
  if (!(Math.random() < floodChance(state, settings))) return;
  if (settings.great.enabled && settings.great.warnTicks > 0) warn(state, config, settings, record);
  else startFlood(state, config, settings, record, plain);
}

module.exports = { updateFloods, floodChance, floodMessage };
