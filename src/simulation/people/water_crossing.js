'use strict';

// The water's danger (FISHING.md 14.3; `waterCrossing.enabled`, off until measured): after the dwarves moved, each
// dwarf on the surface standing in a lake or river runs that water's risk for the tick: thin ice at the start and end
// of the frost (`ice.thinRisk`), cold water while swimming a lake (`swim.risk` by season) or a river in flood while
// fording it (`ford.stormRisk`, a storm). Sound ice and a ford in calm weather carry none. A dwarf who drowns dies of
// `drowning` (avoidable, as at sea) and the Event Log says how. The ticks spent fording, swimming and on the ice are
// counted for the measurements. Draws only in its own stream, and only for a dwarf in risky water.

const { recordDeaths } = require('./deaths');
const { getWaterCrossingSettings, isOpenWaterType, isFrozenSeason, isThinIce, onBridge } = require('../land/ice');
const { emitSecondaryEvent, buildSecondaryActor, buildSecondaryLocation } = require('../narrative/secondary_events');

const MESSAGES = {
  thinIce: (name) => `Drowning: ${name} fell through thin ice`,
  ford: (name) => `Drowning: ${name} was swept away fording a flooded river`,
  swim: (name) => `Drowning: ${name} drowned swimming in cold water`,
};

function onSurface(dwarf) {
  const below = dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false && Number(dwarf.underrealmDuty.depth || 0) > 0;
  return !dwarf.expedition && !dwarf.guildPartyId && !below;
}

function ensureCrossingState(state) {
  if (!state.waterCrossing || typeof state.waterCrossing !== 'object') {
    state.waterCrossing = { stats: { ford: 0, swim: 0, ice: 0, thinIce: 0, drowned: { ford: 0, swim: 0, thinIce: 0 } } };
  }
  return state.waterCrossing;
}

// What water a dwarf stands in and its risk this tick: null on land.
function waterAt(state, settings, dwarf, frozen, thin, storm) {
  const row = state.terrain.types[dwarf.y];
  const type = row && row[dwarf.x];
  if (!isOpenWaterType(type) || onBridge(state, dwarf.x, dwarf.y)) return null;
  if (frozen) return thin ? { kind: 'thinIce', risk: settings.ice.thinRisk } : { kind: 'ice', risk: 0 };
  if (type === 'river') return { kind: 'ford', risk: storm ? settings.fordStormRisk : 0 };
  return { kind: 'swim', risk: settings.swimRisk[state.season.name] || 0 };
}

function tellDrowning(state, config, dwarf, kind) {
  emitSecondaryEvent(state, config, {
    type: `water.drowning_${kind}`,
    category: 'world',
    message: MESSAGES[kind](dwarf.id),
    actors: [buildSecondaryActor('dwarf', dwarf.id, 'primary')],
    location: buildSecondaryLocation(dwarf),
    causes: [{ kind: 'threshold', ref: 'waterCrossing.risk', metric: 'water', value: kind }],
    consequences: [{ kind: 'status', targetKind: 'dwarf', targetId: dwarf.id, metric: 'alive', value: false, unit: null }],
    source: 'water',
    tags: ['water', 'drowning'],
  });
}

// Per tick, after the dwarves moved: count the water underfoot and roll the risk of those in risky water.
function updateWaterCrossing(state, config) {
  const settings = getWaterCrossingSettings(config);
  if (!settings.enabled || !state.terrain || !Array.isArray(state.terrain.types) || !state.season) return;
  const frozen = isFrozenSeason(settings, state.season.name);
  const thin = frozen && isThinIce(state, settings);
  const storm = Boolean(state.weather && state.weather.type === 'storm');
  const drowned = [];
  for (const dwarf of state.dwarves) {
    if (!onSurface(dwarf)) continue;
    const water = waterAt(state, settings, dwarf, frozen, thin, storm);
    if (!water) continue;
    const record = ensureCrossingState(state);
    record.stats[water.kind] += 1;
    if (water.risk > 0 && Math.random() < water.risk) drowned.push({ dwarf, kind: water.kind });
  }
  if (!drowned.length) return;
  const ids = new Set(drowned.map((entry) => entry.dwarf.id));
  for (const { dwarf } of drowned) dwarf.job = null;
  state.dwarves = state.dwarves.filter((entry) => !ids.has(entry.id));
  state.jobs = state.jobs.filter((entry) => !ids.has(entry.dwarfId));
  recordDeaths(state, 'drowning', drowned.length);
  const record = ensureCrossingState(state);
  for (const { dwarf, kind } of drowned) {
    record.stats.drowned[kind] += 1;
    tellDrowning(state, config, dwarf, kind);
  }
}

module.exports = { updateWaterCrossing };
