'use strict';

// The colony's visible wealth (`trade.wealthRaids`, TRADE.md 5.10, the Merchants' stage 4; with money on): the
// treasury and the stores at the towns' base prices, per dwarf. Above `reference` crowns a dwarf the colony draws
// raiders: its excess (wealth / reference - 1, within 0..`maxExcess`) raises the surface raids' chance by
// `chanceSlope` x excess (the named factor `wealth` in the modifier ledger) and their beasts by `strengthSlope` x
// excess. Pure, RNG-free.

const { moneySettings } = require('./towns');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function wealthSettings(config) {
  return (config && config.trade && config.trade.wealthRaids) || {};
}

// Whether wealth draws raiders: money and the switch on.
function wealthRaidsOn(config) {
  return moneySettings(config).enabled === true && wealthSettings(config).enabled === true;
}

// Crowns a dwarf: the treasury plus every good in store at its base price, over the living dwarves.
function wealthPerDwarf(state, config) {
  const base = moneySettings(config).base || {};
  const stock = state.stockpile || {};
  let crowns = state.trade ? num(state.trade.coins) : 0;
  for (const [good, price] of Object.entries(base)) crowns += num(stock[good]) * num(price);
  return crowns / Math.max(1, (state.dwarves || []).length);
}

// The wealth's pull on the raids: { perDwarf, excess, chance, strength }, or null with the switch off.
function wealthPull(state, config) {
  if (!wealthRaidsOn(config)) return null;
  const settings = wealthSettings(config);
  const perDwarf = wealthPerDwarf(state, config);
  const reference = num(settings.reference);
  const excess = reference > 0 ? Math.min(num(settings.maxExcess), Math.max(0, perDwarf / reference - 1)) : 0;
  return {
    perDwarf,
    excess,
    chance: 1 + num(settings.chanceSlope) * excess,
    strength: 1 + num(settings.strengthSlope) * excess,
  };
}

module.exports = { wealthPerDwarf, wealthPull, wealthRaidsOn, wealthSettings };
