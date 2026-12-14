'use strict';

// The water's danger (FISHING.md 14.3; `waterCrossing.enabled`, off until measured): after the dwarves moved, each
// dwarf on the surface who has just stepped into a lake or river cell runs that water's risk once for the cell: thin
// ice at the start and end of the frost (`ice.thinRisk`), cold water while swimming a lake (`swim.risk` by season) or
// a river in flood while fording it (`ford.stormRisk`, a storm). Standing still in the shallows (drawing water,
// waiting out a slow swim) adds no risk; sound ice and a ford in calm weather carry none. A dwarf who drowns dies of
// `drowning` (avoidable, as at sea) and the Event Log says how. The cells forded, swum and walked on the ice are
// counted for the measurements; each dwarf's last cell is kept in `state.waterCrossing.last`. Draws only in its own
// stream, and only for a dwarf entering risky water.
// Bridges on the ways in use (`bridges.enabled`): each river or lake cell forded or swum adds one use
// (`state.waterCrossing.use`, halved every `halfLifeTicks`), and every `planEveryTicks` the busiest cell with
// `minUses` or more and no road tile gets a bridge on the road builders' queue (`roads.queueBridge`).

const { recordDeaths } = require('./deaths');
const { getWaterCrossingSettings, isOpenWaterType, isFrozenSeason, isThinIce, onBridge } = require('../land/ice');
const { emitSecondaryEvent, buildSecondaryActor, buildSecondaryLocation } = require('../narrative/secondary_events');
const { queueBridge } = require('../economy/roads');

const MESSAGES = {
  thinIce: (name) => `Drowning: ${name} fell through thin ice`,
  ford: (name) => `Drowning: ${name} was swept away fording a flooded river`,
  swim: (name) => `Drowning: ${name} drowned swimming in cold water`,
};

function onSurface(dwarf) {
  const below = dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false && Number(dwarf.underrealmDuty.depth || 0) > 0;
  return !dwarf.expedition && !dwarf.guildPartyId && !dwarf.tradeCaravanId && !below;
}

function ensureCrossingState(state) {
  if (!state.waterCrossing || typeof state.waterCrossing !== 'object') {
    state.waterCrossing = { stats: { ford: 0, swim: 0, ice: 0, thinIce: 0, drowned: { ford: 0, swim: 0, thinIce: 0 } }, last: {} };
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

// Halve the uses every `halfLifeTicks` (dropping the faded ones) and, every `planEveryTicks`, queue a bridge on the
// busiest water cell with `minUses` or more that holds no road tile (ties by cell, so the choice is RNG-free).
function planBridges(state, bridges, crossing) {
  const use = crossing.use;
  if (!use) return;
  const tick = Number(state.tick || 0);
  if (tick % bridges.halfLifeTicks === 0) {
    for (const cell of Object.keys(use)) {
      use[cell] /= 2;
      if (use[cell] < 0.5) delete use[cell];
    }
  }
  if (tick % bridges.planEveryTicks !== 0) return;
  const types = state.roads && state.roads.types;
  if (!types) return;
  let best = null;
  for (const [cell, uses] of Object.entries(use)) {
    if (uses < bridges.minUses) continue;
    const [x, y] = cell.split(',').map(Number);
    if (types[y] && types[y][x]) continue;
    if (state.roads.planned && state.roads.planned[cell]) continue;
    if (!best || uses > best.uses || (uses === best.uses && cell < best.cell)) best = { cell, x, y, uses };
  }
  if (!best || !queueBridge(state, best.x, best.y)) return;
  crossing.bridgesQueued = Number(crossing.bridgesQueued || 0) + 1;
  delete use[best.cell];
}

// Per tick, after the dwarves moved: count the water cells stepped into and roll the risk of those entering risky water.
function updateWaterCrossing(state, config) {
  const settings = getWaterCrossingSettings(config);
  if (!settings.enabled || !state.terrain || !Array.isArray(state.terrain.types) || !state.season) return;
  const frozen = isFrozenSeason(settings, state.season.name);
  const thin = frozen && isThinIce(state, settings);
  const storm = Boolean(state.weather && state.weather.type === 'storm');
  const drowned = [];
  const crossing = ensureCrossingState(state);
  const previous = crossing.last || {};
  const last = {};
  for (const dwarf of state.dwarves) {
    const cell = `${dwarf.x},${dwarf.y}`;
    last[dwarf.id] = cell;
    if (!onSurface(dwarf) || previous[dwarf.id] === cell) continue;
    const water = waterAt(state, settings, dwarf, frozen, thin, storm);
    if (!water) continue;
    crossing.stats[water.kind] += 1;
    if (settings.bridges.enabled && (water.kind === 'ford' || water.kind === 'swim')) {
      const use = crossing.use || (crossing.use = {});
      use[cell] = (use[cell] || 0) + 1;
    }
    if (water.risk > 0 && Math.random() < water.risk) drowned.push({ dwarf, kind: water.kind });
  }
  crossing.last = last;
  if (settings.bridges.enabled) planBridges(state, settings.bridges, crossing);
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

module.exports = { updateWaterCrossing, planBridges };
