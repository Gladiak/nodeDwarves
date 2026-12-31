'use strict';

// House fires (REALISM.md R6, `disasters.fires`). In the fire seasons (winter, the hearths) each wooden house (below
// `stoneLevel`, not already damaged) catches fire with `chancePerHouseTick`, raised by its level (more hearths,
// `levelFactor` a level above the first) and `droughtFactor` times in a drought year. A tick is half a day, so a fire
// is decided within the tick it starts: the able adults on the surface within `fightReach` cells run a bucket chain
// from the nearest water (a well, or a river, lake or marsh by the water-distance layer), and the fire is put out with
// `saveMax` x min(1, helpers / `fighters`) x 1 / (1 + (steps to water - 1) / `chainCells`). A house not saved burns
// down: it sleeps no one and is rebuilt at level 1 (`building_damage.js`), each of its residents dies with `deathRisk`
// (the avoidable cause `fire`), and every wooden house within `spread` cells catches with `spreadChance` and is fought
// the same way, at most `maxSpread` houses a fire. Stone houses never burn: from the first house burnt down (`learn`)
// the council builds and rebuilds its houses with stone walls (`stoneWalls` more to a house, `structures.js`), and wells
// near the houses put fires out sooner. The Event Log tells each fire. Draws only in its own stream; the record is `state.disasters.fires`.

const { canWork } = require('../people/life_stages');
const { getHouseCapacity } = require('./structures');
const { damageStructure } = require('./building_damage');
const { recordDeaths } = require('../people/deaths');
const { emitSecondaryEvent, buildSecondaryLocation } = require('../narrative/secondary_events');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// The fires' settings from `disasters.fires`.
function fireSettings(config) {
  const raw = (config && config.disasters && config.disasters.fires) || {};
  return {
    enabled: raw.enabled === true,
    seasons: new Set(Array.isArray(raw.seasons) ? raw.seasons.map(String) : []),
    chancePerHouseTick: clamp01(raw.chancePerHouseTick),
    levelFactor: Math.max(0, num(raw.levelFactor)),
    stoneLevel: Math.max(1, Math.floor(num(raw.stoneLevel, 1))),
    droughtFactor: Math.max(0, num(raw.droughtFactor, 1)),
    spread: Math.max(0, Math.floor(num(raw.spread))),
    spreadChance: clamp01(raw.spreadChance),
    maxSpread: Math.max(0, Math.floor(num(raw.maxSpread))),
    fightReach: Math.max(0, Math.floor(num(raw.fightReach))),
    fighters: Math.max(1, num(raw.fighters, 1)),
    chainCells: Math.max(1, num(raw.chainCells, 1)),
    saveMax: clamp01(raw.saveMax),
    deathRisk: clamp01(raw.deathRisk),
    learn: raw.learn === true,
  };
}

// Whether a house can burn: wooden (below the stone level, without stone walls) and standing whole.
function canBurn(settings, house) {
  return house && house.type === 'house' && !house.damage && house.walls !== 'stone' && num(house.level, 1) < settings.stoneLevel;
}

function ensureFireRecord(state) {
  if (!state.disasters || typeof state.disasters !== 'object') state.disasters = {};
  const record = state.disasters;
  if (!record.fires || typeof record.fires !== 'object') {
    record.fires = { history: [], stats: { fires: 0, saved: 0, burnt: 0, spread: 0, deaths: 0 } };
  }
  return record.fires;
}

function onSurface(dwarf) {
  return !dwarf.guildPartyId && !dwarf.tradeCaravanId;
}

// Whether a dwarf is far from its house whatever the hour: off the map or below ground (as in floods.js).
function isAway(dwarf) {
  const below = dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false && Number(dwarf.underrealmDuty.depth || 0) > 0;
  return Boolean(dwarf.expedition || below) || !onSurface(dwarf);
}

// Steps from a house to the water a bucket chain draws on: the nearest well, or fresh water by the layer.
function waterSteps(state, wells, house) {
  let best = Infinity;
  for (const well of wells) best = Math.min(best, chebyshev(well, house));
  const layers = state.mapLayers;
  if (layers && layers.waterDistance) best = Math.min(best, layers.waterDistance[house.y * layers.width + house.x]);
  return best;
}

// The chance a fire at a house is put out by the hands near it and the water's distance.
function saveChance(state, config, settings, wells, house) {
  let helpers = 0;
  for (const dwarf of state.dwarves) {
    if (onSurface(dwarf) && canWork(dwarf, config) && chebyshev(dwarf, house) <= settings.fightReach) helpers += 1;
  }
  const steps = waterSteps(state, wells, house);
  const chain = Number.isFinite(steps) ? 1 / (1 + Math.max(0, steps - 1) / settings.chainCells) : 0;
  return { chance: settings.saveMax * Math.min(1, helpers / settings.fighters) * chain, helpers, steps };
}

// One fire, from the house it starts in through the houses it spreads to.
function burn(state, config, settings, record, start) {
  const houses = (state.structures || []).filter((structure) => structure && structure.type === 'house');
  const wells = (state.structures || []).filter((structure) => structure && structure.type === 'well');
  const first = saveChance(state, config, settings, wells, start);
  const queue = [start];
  const caught = new Set([start.id]);
  const burnt = [];
  let saved = 0;
  while (queue.length) {
    const house = queue.shift();
    const fight = house === start ? first : saveChance(state, config, settings, wells, house);
    if (Math.random() < fight.chance) {
      saved += 1;
      continue;
    }
    burnt.push(house);
    damageStructure(state, house, 'fire');
    if (burnt.length > settings.maxSpread) continue;
    for (const other of houses) {
      if (caught.has(other.id) || !canBurn(settings, other) || chebyshev(other, house) > settings.spread) continue;
      if (Math.random() >= settings.spreadChance) continue;
      caught.add(other.id);
      queue.push(other);
    }
  }
  const burntIds = new Set(burnt.map((house) => house.id));
  const victims = [];
  for (const dwarf of state.dwarves) {
    if (!dwarf.homeId || !burntIds.has(dwarf.homeId) || settings.deathRisk <= 0) continue;
    // The draw is made for every resident; one away with a caravan, a party or below ground is not in the house.
    if (Math.random() < settings.deathRisk && !isAway(dwarf)) victims.push(dwarf);
  }
  if (victims.length) {
    const ids = new Set(victims.map((dwarf) => dwarf.id));
    for (const dwarf of victims) dwarf.job = null;
    state.dwarves = state.dwarves.filter((dwarf) => !ids.has(dwarf.id));
    state.jobs = state.jobs.filter((job) => !ids.has(job.dwarfId));
    recordDeaths(state, 'fire', victims.length);
  }
  record.stats.fires += 1;
  record.stats.saved += saved;
  record.stats.burnt += burnt.length;
  record.stats.spread += Math.max(0, caught.size - 1);
  record.stats.deaths += victims.length;
  // The first house burnt down teaches the council to build in stone (`learn`): new and rebuilt houses get stone walls.
  if (settings.learn && burnt.length && !record.stoneWalls) {
    record.stoneWalls = true;
    record.stoneWallsTick = Number(state.tick || 0);
    emitSecondaryEvent(state, config, {
      type: 'disaster.stone_walls',
      category: 'world',
      message: 'Fire: from now on the council builds its houses with stone walls',
      causes: [{ kind: 'threshold', ref: 'disasters.fires.learn', metric: 'fire', value: start.id }],
      consequences: [{ kind: 'status', targetKind: 'system', targetId: 'houses', metric: 'walls', value: 'stone', unit: null }],
      source: 'fire',
      tags: ['fire', 'disaster'],
    });
  }
  const tick = Number(state.tick || 0);
  record.history = [...record.history, { tick, house: start.id, helpers: first.helpers, water: first.steps, burnt: burnt.length, saved, deaths: victims.length }].slice(-12);
  const message = burnt.length
    ? `Fire: ${start.id} burnt down; houses lost: ${burnt.length}, dead: ${victims.length}`
    : `Fire: ${start.id} caught fire; ${first.helpers} dwarves put it out`;
  emitSecondaryEvent(state, config, {
    type: burnt.length ? 'disaster.fire' : 'disaster.fire_out',
    category: 'world',
    message,
    location: buildSecondaryLocation(start),
    causes: [{ kind: 'threshold', ref: 'disasters.fires', metric: 'fire', value: start.id }],
    consequences: [{ kind: 'status', targetKind: 'structure', targetId: start.id, metric: 'burnt', value: burnt.length, unit: null }],
    source: 'fire',
    tags: ['fire', 'disaster'],
  });
}

// Per tick in the fire seasons: each wooden house may catch fire.
function updateFires(state, config) {
  const settings = fireSettings(config);
  if (!settings.enabled || !state.season || !settings.seasons.has(state.season.name)) return;
  const drought = Boolean(state.climate && state.climate.current && state.climate.current.drought);
  const base = settings.chancePerHouseTick * (drought ? settings.droughtFactor : 1);
  if (!(base > 0)) return;
  let record = null;
  for (const house of (state.structures || []).slice()) {
    if (!canBurn(settings, house)) continue;
    const chance = base * (1 + settings.levelFactor * (num(house.level, 1) - 1));
    if (Math.random() >= chance) continue;
    record = record || ensureFireRecord(state);
    burn(state, config, settings, record, house);
  }
}

// The beds a house will sleep once rebuilt (for the lens and the report).
function rebuiltBeds(config, house) {
  const houseConfig = (config.structures && config.structures.house) || {};
  return getHouseCapacity(houseConfig, num(house.level, 1), houseConfig.capacity);
}

module.exports = { fireSettings, canBurn, updateFires, saveChance, rebuiltBeds, isAway };
