'use strict';

// Seed corn (STRUGGLE.md, `agriculture.seed`): a grain field gives back only a few grains for each one sown (about
// four in the medieval manorial accounts), so part of every harvest is kept as next spring's seed. Each harvest
// fills the seed store first (`perField` for every field to sow, `reserve` times over); sowing a field takes its seed
// from there, or from the food store while that leaves `keepMonths` of food; without seed the field stays unsown.
// A colony with nothing else to eat eats its seed, and sows less next spring. The seed is a store of its own
// (`state.agriculture.seed`), booked as food only when it is eaten; the founding caravan brings seed for
// `foundingFields`. A colony that ate its seed buys it back from the merchant, with up to `buyShare` of the treasury.

const { recordWorkFlow } = require('../economy/production_ledger');

const { sheavesOf } = require('./threshing');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function seedSettings(config) {
  const raw = (config && config.agriculture && config.agriculture.seed) || {};
  return {
    enabled: raw.enabled === true,
    perField: Math.max(0, num(raw.perField)),
    reserve: Math.max(0, num(raw.reserve)),
    keepMonths: Math.max(0, num(raw.keepMonths)),
    foundingFields: Math.max(0, num(raw.foundingFields)),
    buyShare: Math.min(1, Math.max(0, num(raw.buyShare))),
  };
}

// The seed in store; the first read gives a new colony (or an older save) its founding seed.
function seedStock(state, settings) {
  const record = state.agriculture;
  if (record.seed === undefined) record.seed = settings.foundingFields * settings.perField;
  return num(record.seed);
}

const needPerTick = (state) => num(state.production && state.production.needPerTick && state.production.needPerTick.food);
const foodInStore = (state) => num(state.stockpile.food) + num(state.stockpile.provisions);

function addStat(state, key, amount) {
  const stats = state.agriculture.stats;
  stats[key] = num(stats[key]) + amount;
}

// Set a harvest's seed aside for `fields` fields to sow; returns the food left for the stores. Grain threshed from
// `sheaves` gives the seed its share of them, so the last sheaf leaves the seed store full.
function saveSeed(state, settings, amount, fields, sheaves = 0) {
  if (!settings.enabled) return amount;
  const missing = Math.max(0, fields * settings.perField * settings.reserve - seedStock(state, settings));
  const kept = Math.min(amount, missing, sheaves > 0 ? amount * (missing / sheaves) : Infinity);
  state.agriculture.seed += kept;
  addStat(state, 'seedSaved', kept);
  return amount - kept;
}

// Take one field's seed when a dwarf goes to sow it; false when there is none to spare.
function takeSeed(state, settings, monthTicks) {
  if (!settings.enabled) return true;
  const fromStore = Math.min(seedStock(state, settings), settings.perField);
  const fromFood = settings.perField - fromStore;
  if (fromFood > 0) {
    const kept = needPerTick(state) * monthTicks * settings.keepMonths;
    if (num(state.stockpile.food) < fromFood || foodInStore(state) - fromFood < kept) {
      return false;
    }
    state.stockpile.food -= fromFood;
    recordWorkFlow(state, 'food', 'sowing', -fromFood);
  }
  state.agriculture.seed -= fromStore;
  return true;
}

// Eat the seed: with less than a day's food left the colony opens its seed store, a day's need at a time.
function eatSeed(state, settings) {
  if (!settings.enabled) return 0;
  const day = needPerTick(state) * 2;
  if (day <= 0 || foodInStore(state) >= day) return 0;
  const eaten = Math.min(seedStock(state, settings), day);
  if (eaten <= 0) return 0;
  state.agriculture.seed -= eaten;
  state.stockpile.food = num(state.stockpile.food) + eaten;
  addStat(state, 'seedEaten', eaten);
  return eaten;
}

// The seed missing for the fields that stand empty and are to be sown, less the grain still in sheaves.
function seedWanted(state, settings) {
  if (!settings.enabled || !(settings.buyShare > 0) || !state.agriculture) return 0;
  const empty = (state.structures || []).filter((structure) => structure && structure.type === 'field' && structure.crop
    && !structure.crop.resting && !structure.crop.seedTaken && (structure.crop.stage === 'idle' || structure.crop.stage === 'stubble')).length;
  return Math.max(0, Math.ceil(empty * settings.perField - seedStock(state, settings) - sheavesOf(state)));
}

module.exports = { seedWanted, seedSettings, seedStock, saveSeed, takeSeed, eatSeed };
