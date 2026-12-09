'use strict';

// Ice, fords and swimming (FISHING.md 5.10, 14.3; `waterCrossing.enabled`, off until measured): the settings and the
// pure questions the movement, the risk roll and the map ask. In `ice.seasons` lakes and rivers are frozen and walked
// like land; the first and last `ice.thinTicks` of the frost the ice is thin. Out of the frost a river is forded
// (`fordDelay` extra ticks a cell) and a lake swum (`swimDelay`); a road's bridge is walked dry. Pure, RNG-free, no
// simulation import.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));
const WATER = new Set(['river', 'lake']);

// The `waterCrossing` settings.
function getWaterCrossingSettings(config) {
  const raw = (config && config.waterCrossing) || {};
  const ice = raw.ice || {};
  const swim = raw.swim || {};
  const ford = raw.ford || {};
  const risk = swim.risk || {};
  const bridges = raw.bridges || {};
  return {
    enabled: raw.enabled === true,
    order: Array.isArray(config && config.seasons && config.seasons.order) ? config.seasons.order.map(String) : [],
    fordDelay: Math.max(0, Math.floor(num(raw.fordDelay))),
    swimDelay: Math.max(0, Math.floor(num(raw.swimDelay))),
    ice: {
      seasons: Array.isArray(ice.seasons) ? ice.seasons.map(String) : [],
      delay: Math.max(0, Math.floor(num(ice.delay))),
      thinTicks: Math.max(0, num(ice.thinTicks)),
      thinRisk: clamp01(ice.thinRisk),
      colors: ice.colors && typeof ice.colors === 'object' ? ice.colors : {},
      holes: ice.holes === true,
    },
    swimRisk: Object.fromEntries(Object.entries(risk).map(([season, value]) => [season, clamp01(value)])),
    fordStormRisk: clamp01(ford.stormRisk),
    flightByPath: raw.enabled === true && raw.flightByPath === true,
    bridges: {
      enabled: bridges.enabled === true,
      planEveryTicks: Math.max(1, Math.floor(num(bridges.planEveryTicks))),
      halfLifeTicks: Math.max(1, Math.floor(num(bridges.halfLifeTicks))),
      minUses: Math.max(0, num(bridges.minUses)),
    },
  };
}

function isOpenWaterType(type) {
  return WATER.has(type);
}

// Whether lakes and rivers are frozen in `season` (always false with the switch off).
function isFrozenSeason(settings, season) {
  return settings.enabled && settings.ice.seasons.includes(season);
}

// Whether the colony's lakes and rivers are frozen now.
function isFrozen(state, config) {
  const settings = getWaterCrossingSettings(config);
  return isFrozenSeason(settings, state && state.season && state.season.name);
}

// Whether the frozen water is thin now: the first `thinTicks` of the first frozen season and the last of the last
// (a frost of several seasons in a row thins only at its ends).
function isThinIce(state, settings) {
  const season = state && state.season;
  if (!season || !isFrozenSeason(settings, season.name)) return false;
  const order = settings.order;
  const tick = num(season.tickInSeason);
  const duration = Math.max(1, num(season.duration));
  const index = order.indexOf(season.name);
  const prev = index >= 0 ? order[(index - 1 + order.length) % order.length] : null;
  const next = index >= 0 ? order[(index + 1) % order.length] : null;
  const opensFrost = !prev || !isFrozenSeason(settings, prev);
  const closesFrost = !next || !isFrozenSeason(settings, next);
  return (opensFrost && tick <= settings.ice.thinTicks) || (closesFrost && tick > duration - settings.ice.thinTicks);
}

// The extra ticks to enter a cell of `type` with the switch on (null when the crossing rules do not apply to it).
function crossingDelay(settings, type, frozen) {
  if (!settings.enabled || !WATER.has(type)) return null;
  if (frozen) return settings.ice.delay;
  return type === 'river' ? settings.fordDelay : settings.swimDelay;
}

// Whether a road crosses the water at a cell on a bridge (walked dry: no ford, no swim, no risk).
function onBridge(state, x, y) {
  const types = state && state.roads && state.roads.types;
  return Boolean(types && types[y] && types[y][x] === 'bridge');
}

module.exports = { getWaterCrossingSettings, isOpenWaterType, isFrozenSeason, isFrozen, isThinIce, crossingDelay, onBridge };
