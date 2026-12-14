'use strict';

// What money buys (`trade.spending`, TRADE.md 5.8, the Merchants' stage 3; with money on). Mercenaries: at the
// start of each raid season (`raids.seasonNames`, once the colony is large and old enough for raids) the council hires a
// company for the season (`mercenaries.perSeason` crowns) when the treasury holds `reserveSeasons` seasons' pay; while
// it serves the surface raids' death factor is cut (`mercenaries.js`). The next upgrades' materials (E283): what the
// next upgrade of a structure or of the tools needs and the stores lack, the rare minerals at ruinous prices (the
// user's decision 2, 2026-12-13). Draws nothing.

const { buyFromTown, openTowns } = require('./coin_trade');
const { isRareGood, moneySettings } = require('./towns');
const { pay, recordDeal } = require('./treasury');
const { nextUpgradeNeeds } = require('./upgrade_needs');
const { buildSecondaryActor, buildSettlementActor, emitSecondaryEvent } = require('../narrative/secondary_events');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function spendingSettings(config) {
  return (config && config.trade && config.trade.spending) || {};
}

function spendingOn(config) {
  return moneySettings(config).enabled === true && spendingSettings(config).enabled === true;
}

function emitSpending(state, config, type, message) {
  return emitSecondaryEvent(state, config, {
    type: `trade.${type}`,
    category: 'diplomacy',
    message,
    actors: [buildSecondaryActor('system', 'colony_council', 'primary', 'Colony council'), buildSettlementActor('secondary')],
    causes: [{ kind: 'state', ref: 'trade.spending', metric: 'event', value: type }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'trade', metric: 'spending', value: type, unit: null }],
    source: 'trade',
    tags: ['trade', type],
  });
}

// Hire the season's mercenaries when a raid season begins and the treasury can afford it.
function hireMercenaries(state, config, settings) {
  const mercenaries = settings.mercenaries || {};
  const raids = config.raids || {};
  const season = state.season && state.season.name;
  const record = state.trade.mercenaries || (state.trade.mercenaries = { season: null, untilTick: 0, hired: 0, paid: 0 });
  if (record.season === season) return;
  record.season = season;
  if (raids.enabled === false || !Array.isArray(raids.seasonNames) || !raids.seasonNames.includes(season)) return;
  // Only once raids can come: the colony large and old enough for them.
  if ((state.dwarves || []).length < num(raids.minPopulation) || num(state.tick) < num(raids.minTick)) return;
  const cost = num(mercenaries.perSeason, 600);
  if (cost <= 0 || num(state.trade.coins) < cost * Math.max(1, num(mercenaries.reserveSeasons, 4))) return;
  if (!pay(state, 'services', 'mercenaries', cost)) return;
  const duration = Math.max(1, num((config.seasons || {}).durationTicks, 200));
  record.untilTick = num(state.tick) + duration;
  record.hired += 1;
  record.paid += cost;
  recordDeal(state, config, { who: 'mercenaries', town: '', sold: {}, bought: {}, coins: -Math.round(cost) });
  emitSpending(state, config, 'mercenaries', `Mercenaries hired for the season (${Math.round(cost)} crowns)`);
}

// Buy what the next upgrades lack (E283, replacing the rare minerals kept at 30 units, which never fired: the stores
// held more than that while the mines' next levels waited for iron and stone). Every `upgrades.everyTicks`, each good
// the next upgrade of a structure or of the tools needs (`nextUpgradeNeeds`) and the stores lack is bought, a `lot`
// at most, from the open town holding most of it: the rare minerals at `rarePriceFactor` times their price with no cap
// (the user's decision 2, 2026-12-13: ruinous prices for what ends an Age), the common goods within the stage 1 cap;
// each deal within `spendShare`, while the treasury stays above `reserveShare` of what it held before the round.
function buyForUpgrades(state, config, settings) {
  const rule = settings.upgrades || {};
  if (num(state.tick) % Math.max(1, Math.floor(num(rule.everyTicks, 100)))) return;
  const needs = nextUpgradeNeeds(state, config);
  const money = moneySettings(config);
  const factor = Math.max(1, num(rule.rarePriceFactor, 4));
  const lot = Math.max(1, Math.floor(num(rule.lot, 200)));
  const floor = num(state.trade.coins) * Math.min(1, Math.max(0, num(rule.reserveShare, 0.5)));
  const bought = {};
  const ruinous = {};
  let coins = 0;
  let ruinousCoins = 0;
  let from = '';
  for (const good of money.goods || []) {
    const short = Math.ceil(num(needs[good]) - num(state.stockpile[good]));
    if (short <= 0) continue;
    if (num(state.trade.coins) <= floor) break;
    const town = [...openTowns(state, config)].sort((a, b) => num(b.stock[good]) - num(a.stock[good]))[0];
    if (!town) continue;
    const rare = isRareGood(config, good);
    const deal = buyFromTown(state, config, town, good, Math.min(short, lot), 'imports', 0,
      rare ? { factor, priceCap: Infinity } : {});
    if (!deal) continue;
    if (rare) {
      ruinous[good] = deal.units;
      ruinousCoins += deal.coins;
    } else {
      bought[good] = deal.units;
    }
    coins += deal.coins;
    from = from || town.name;
  }
  if (!coins) return;
  recordDeal(state, config, { who: 'imports', town: from, sold: {}, bought: { ...bought, ...ruinous }, coins: -Math.round(coins) });
  const list = (goods) => Object.entries(goods).map(([good, units]) => `${units} ${good}`).join(', ');
  if (Object.keys(bought).length) {
    emitSpending(state, config, 'upgrade_bought', `Bought ${list(bought)} for the upgrades (${Math.round(coins - ruinousCoins)} crowns)`);
  }
  if (Object.keys(ruinous).length) {
    emitSpending(state, config, 'rare_bought', `Bought ${list(ruinous)} at a ruinous price (${Math.round(ruinousCoins)} crowns)`);
  }
}

// The spending's tick.
function updateSpending(state, config) {
  if (!spendingOn(config) || !state.trade) return;
  const settings = spendingSettings(config);
  hireMercenaries(state, config, settings);
  buyForUpgrades(state, config, settings);
}

module.exports = { spendingOn, spendingSettings, updateSpending };
