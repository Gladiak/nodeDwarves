'use strict';

// The merchant house (`trade.house`, TRADE.md 5.9, the Merchants' stage 3): founded by the leader of the colony's
// first caravan (the house carries the leader's family name), it earns points with the coins its caravans and ships
// trade over the Age and climbs seven ranks (`trade.house.ranks`), each adding to the trade: better prices
// (`spreadCut`), a Kontor in the towns (`kontor`: goods a caravan cannot sell at a fair price wait there for the
// next caravan), more caravans and ships (`maxActive`, `ships`), an escort (`escort`: a share of the robbers' chance)
// and lower tolls (`tollCut`). Its story is a bounded list of typed entries the panel words. Pure bookkeeping: no
// random draw.

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function houseSettings(config) {
  return (config && config.trade && config.trade.house) || {};
}

function houseOn(config) {
  return houseSettings(config).enabled === true;
}

function ranksOf(config) {
  const ranks = houseSettings(config).ranks;
  return Array.isArray(ranks) && ranks.length ? ranks : [{ id: 'shop', points: 0 }];
}

// The rank index a number of points reaches.
function rankFor(config, points) {
  let index = 0;
  ranksOf(config).forEach((rank, i) => {
    if (num(points) >= num(rank.points)) index = i;
  });
  return index;
}

// What the house's ranks give, added up to its rank (with the house off: nothing, the caravans' own settings and
// ships allowed).
function houseEffects(state, config) {
  const caravans = (config.trade && config.trade.caravans) || {};
  const base = { maxActive: Math.max(1, Math.floor(num(caravans.maxActive, 1))), spreadCut: 0, kontor: false, ships: true, escort: 1, tollCut: 0 };
  if (!houseOn(config)) return base;
  const house = state && state.trade && state.trade.house;
  const rank = house ? house.rank : 0;
  const effects = { ...base, ships: false };
  ranksOf(config).slice(0, rank + 1).forEach((entry) => {
    // A rank names only what it adds (an absent field adds nothing).
    if ('maxActive' in entry) effects.maxActive = Math.max(effects.maxActive, Math.floor(num(entry.maxActive)));
    if ('spreadCut' in entry) effects.spreadCut += num(entry.spreadCut);
    if ('kontor' in entry && entry.kontor) effects.kontor = true;
    if ('ships' in entry && entry.ships) effects.ships = true;
    if ('escort' in entry) effects.escort *= num(entry.escort, 1);
    if ('tollCut' in entry) effects.tollCut = Math.min(1, effects.tollCut + num(entry.tollCut));
  });
  return effects;
}

// A line of the house's story (newest last), bounded.
function tellStory(state, config, type, params = {}) {
  const house = state.trade && state.trade.house;
  if (!house) return;
  house.story.push({ tick: num(state.tick), type, params });
  const limit = Math.max(1, Math.floor(num(houseSettings(config).storyLimit, 12)));
  if (house.story.length > limit) house.story.splice(0, house.story.length - limit);
}

// Found the house with its first caravan's leader ({ name, house, id }) bound for `town`.
function foundHouse(state, config, leader, town) {
  if (!houseOn(config) || !state.trade || state.trade.house) return state.trade && state.trade.house;
  const family = String(leader && leader.house || '').trim() || String(leader && leader.name || 'the colony').trim();
  state.trade.house = {
    name: family,
    head: String(leader && leader.name || '').trim(),
    headId: leader && leader.id ? String(leader.id) : null,
    foundedTick: num(state.tick),
    points: 0,
    rank: 0,
    story: [],
    kontore: {},
  };
  tellStory(state, config, 'founded', { name: state.trade.house.head, town: town ? town.name : '' });
  return state.trade.house;
}

// Points for coins the house traded; the new rank index when it rose, else null.
function addPoints(state, config, coins) {
  const house = state.trade && state.trade.house;
  if (!houseOn(config) || !house) return null;
  house.points += Math.max(0, num(coins));
  const rank = rankFor(config, house.points);
  if (rank <= house.rank) return null;
  house.rank = rank;
  tellStory(state, config, 'rank', { rank: rank + 1, id: ranksOf(config)[rank].id });
  return rank;
}

module.exports = { addPoints, foundHouse, houseEffects, houseOn, houseSettings, rankFor, ranksOf, tellStory };
