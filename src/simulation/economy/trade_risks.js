'use strict';

// Wealth with consequences (TRADE.md 5.10, the Merchants' stage 4; with money on), drawn once a season:
// - brigands (`trade.wealthRaids.brigands`): a band settles for `seasons` seasons on the road the colony's caravans
//   walked most among their latest trips (at least `minTrips` of them), with a chance of `chance` a season;
//   `caravans.js` adds their `extra` robbery chance on that road, and the council counts the cargo they may take;
// - the towns' events (`trade.townEvents`): each town without an event may raise its toll (`toll`, its rise added to
//   the caravans' toll there), close to the colony in a war (`embargo`) or suffer a famine (`famine`: its stocks of
//   the famine's goods fall to `stockShare` of what it wants and its makers make `make` of their output); in the
//   fair seasons one open town holds a fair (`fair`: its prices as if it wanted `demand` times as much). A famine
//   asks for grain: the council sends `relief.lot` of `relief.good` from what it may sell (above its reserve), at
//   `relief.priceRatio` times the base price the town's purse pays, and the town's goodwill rises by
//   `relief.goodwill` (better prices there, `reputationOf`); with nothing to spare it falls by `refusedGoodwill`.
//   Goodwill fades by `goodwillDecayPerYear`.
// The events live on the towns (`town.event`, `town.goodwill`) and the brigands in `state.trade.risks`, only while
// their switch is on; turning the towns' events off clears them. Draws from its own stream (the caller's `inStream`).

const { earn, recordDeal } = require('./treasury');
const { isTownClosed, moneySettings, wantedStock } = require('./towns');
const { sellable } = require('./coin_trade');
const { buildSecondaryActor, buildSettlementActor, emitSecondaryEvent } = require('../narrative/secondary_events');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function wealthSettings(config) {
  return (config && config.trade && config.trade.wealthRaids) || {};
}

function eventSettings(config) {
  return (config && config.trade && config.trade.townEvents) || {};
}

function brigandsOn(config) {
  return wealthSettings(config).enabled === true;
}

function eventsOn(config) {
  return eventSettings(config).enabled === true;
}

function seasonOf(config, tick) {
  return Math.floor(Math.max(0, num(tick) - 1) / Math.max(1, num((config.seasons || {}).durationTicks)));
}

// A whole number of seasons in [low, high].
function drawSeasons(range) {
  const [low, high] = Array.isArray(range) ? range.map(num) : [num(range), num(range)];
  return low + Math.floor(Math.random() * (Math.max(low, high) - low + 1));
}

function emitRisk(state, config, type, message) {
  return emitSecondaryEvent(state, config, {
    type: `trade.${type}`,
    category: 'diplomacy',
    message,
    actors: [buildSecondaryActor('system', 'colony_council', 'primary', 'Colony council'), buildSettlementActor('secondary')],
    causes: [{ kind: 'state', ref: 'trade.risks', metric: 'event', value: type }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'trade', metric: 'risk', value: type, unit: null }],
    source: 'trade',
    tags: ['trade', type],
  });
}

// The town the colony's land caravans visited most among their latest trips, with its count.
function busiestRoad(state) {
  const caravans = state.trade.caravans;
  if (!caravans) return null;
  const counts = new Map();
  for (const trip of caravans.log || []) {
    if (trip.kind !== 'caravan') continue;
    counts.set(trip.town, (counts.get(trip.town) || 0) + 1);
  }
  let best = null;
  for (const town of state.trade.towns) {
    const count = counts.get(town.name) || 0;
    if (count > 0 && (!best || count > best.count)) best = { town, count };
  }
  return best;
}

// The brigands' season: the band leaves when its time is up; a new one may settle on the busiest road.
function seasonBrigands(state, config, risks, season) {
  const settings = wealthSettings(config).brigands || {};
  const current = risks.brigands;
  if (current && season >= current.until) {
    const town = state.trade.towns.find((entry) => entry.id === current.townId);
    risks.brigands = null;
    if (town) emitRisk(state, config, 'brigands_gone', `The road to ${town.name} is safe again`);
  }
  if (risks.brigands) return;
  const busiest = busiestRoad(state);
  if (!busiest || busiest.count < num(settings.minTrips)) return;
  if (Math.random() >= num(settings.chance)) return;
  risks.brigands = { townId: busiest.town.id, since: season, until: season + Math.max(1, num(settings.seasons)) };
  risks.stats.brigands += 1;
  emitRisk(state, config, 'brigands', `Brigands settle on the road to ${busiest.town.name}`);
}

// A famine's call for grain, answered by the council's rule: relief from what it may sell, at a fair price.
function answerFamine(state, config, settings, town) {
  const relief = settings.relief || {};
  const good = relief.good;
  const price = num((moneySettings(config).base || {})[good]) * num(relief.priceRatio);
  let units = Math.min(Math.floor(num(relief.lot)), sellable(state, config, good));
  if (price > 0) units = Math.min(units, Math.floor(num(town.purse) / price));
  if (units <= 0) {
    town.goodwill = Math.max(-1, Math.min(1, num(town.goodwill) + num(settings.refusedGoodwill)));
    emitRisk(state, config, 'famine_refused', `Famine in ${town.name}: the colony has no grain to spare`);
    return;
  }
  const coins = Math.round(units * price * 100) / 100;
  state.stockpile[good] = num(state.stockpile[good]) - units;
  town.stock[good] = num(town.stock[good]) + units;
  town.purse = Math.max(0, num(town.purse) - coins);
  town.traded.sold += coins;
  earn(state, 'relief', good, units, coins);
  recordDeal(state, config, { who: 'relief', town: town.name, sold: { [good]: units }, bought: {}, coins: Math.round(coins) });
  town.goodwill = Math.max(-1, Math.min(1, num(town.goodwill) + num(relief.goodwill)));
  state.trade.risks.stats.relief += units;
  emitRisk(state, config, 'famine_relief', `Famine in ${town.name}: the council sends ${units} ${good} (${Math.round(coins)} crowns)`);
}

// An event begins in a town.
function startEvent(state, config, town, type, season) {
  const settings = eventSettings(config);
  const entry = settings[type] || {};
  const until = season + (type === 'fair' ? 1 : Math.max(1, drawSeasons(entry.seasons)));
  town.event = { type, since: season, until };
  state.trade.risks.stats[type] = num(state.trade.risks.stats[type]) + 1;
  if (type === 'toll') {
    town.event.extra = num(entry.extra);
    emitRisk(state, config, 'toll', `${town.name} raises its toll`);
  } else if (type === 'embargo') {
    emitRisk(state, config, 'embargo', `War closes the roads to ${town.name}`);
  } else if (type === 'fair') {
    emitRisk(state, config, 'fair', `${town.name} holds its ${state.season ? state.season.name : ''} fair`);
  } else if (type === 'famine') {
    for (const good of entry.goods || []) {
      town.stock[good] = Math.min(num(town.stock[good]), wantedStock(config, town, good) * num(entry.stockShare));
    }
    answerFamine(state, config, entry, town);
  }
}

// The towns' season: goodwill fades, events end, a fair opens in its seasons, new events are drawn.
function seasonTowns(state, config, season) {
  const settings = eventSettings(config);
  const perYear = Math.max(1, ((config.seasons || {}).order || []).length);
  const fade = num(settings.goodwillDecayPerYear) / perYear;
  const towns = state.trade.towns;
  for (const town of towns) {
    if (num(town.goodwill) !== 0) {
      const goodwill = num(town.goodwill);
      town.goodwill = Math.sign(goodwill) * Math.max(0, Math.abs(goodwill) - fade);
    }
    if (town.event && season >= town.event.until) {
      if (town.event.type === 'embargo') emitRisk(state, config, 'embargo_lifted', `The roads to ${town.name} open again`);
      delete town.event;
    }
  }
  const seasonName = state.season ? state.season.name : null;
  if ((settings.fair.seasons || []).includes(seasonName)) {
    const open = towns.filter((town) => !town.event && !isTownClosed(config, state, town));
    if (open.length) startEvent(state, config, open[Math.floor(Math.random() * open.length)], 'fair', season);
  }
  const kinds = ['toll', 'embargo', 'famine'];
  for (const town of towns) {
    if (town.event) continue;
    const roll = Math.random();
    let edge = 0;
    for (const type of kinds) {
      edge += num((settings[type] || {}).chance);
      if (roll < edge) {
        startEvent(state, config, town, type, season);
        break;
      }
    }
  }
}

// Clear what the towns' events left once they are turned off.
function clearTownEvents(state) {
  for (const town of state.trade.towns) {
    delete town.event;
    delete town.goodwill;
  }
}

// The risks' tick: once a season, the brigands and the towns' events.
function updateTradeRisks(state, config) {
  if (moneySettings(config).enabled !== true || !state.trade) return;
  const brigands = brigandsOn(config);
  const events = eventsOn(config);
  if (!brigands && !events) {
    if (state.trade.risks) {
      clearTownEvents(state);
      delete state.trade.risks;
    }
    return;
  }
  const risks = state.trade.risks || (state.trade.risks = {
    season: null, brigands: null, stats: { brigands: 0, toll: 0, embargo: 0, famine: 0, fair: 0, relief: 0 },
  });
  if (!events) clearTownEvents(state);
  if (!brigands) risks.brigands = null;
  const season = seasonOf(config, state.tick);
  if (risks.season === season) return;
  risks.season = season;
  if (brigands) seasonBrigands(state, config, risks, season);
  if (events) seasonTowns(state, config, season);
}

module.exports = { busiestRoad, seasonOf, updateTradeRisks };
