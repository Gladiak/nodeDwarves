'use strict';

// The salt store (FISHING.md 5.7, 14.2): one store, `state.seaWorks.salt` (kept where game 3.6.0 saved it), filled by
// the salt pans on the shore (`seafaring.js`) and, with `salt.rock.enabled`, by the mines (rock salt), and drawn by
// the fish curers on the quay (`fishery.js`), the granaries' salting of meat and cheese (`salt.preserve`, in
// `preservation.js`) and the herds' licks (`salt.herds`, in `herding.js`). Every part needs `salt.enabled`, which
// needs `fishing.enabled`. Pure bookkeeping, RNG-free, no import of the systems that use it.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));

// The salt settings: the store's target and the land uses of salt (each off until measured).
function getSaltSettings(config) {
  const raw = (config && config.salt) || {};
  const enabled = Boolean(config && config.fishing && config.fishing.enabled === true) && raw.enabled === true;
  const rock = raw.rock || {};
  const preserve = raw.preserve || {};
  const herds = raw.herds || {};
  return {
    enabled,
    target: Math.max(0, num(raw.target)),
    rock: { enabled: enabled && rock.enabled === true, perTick: Math.max(0, num(rock.perTick)) },
    preserve: { enabled: enabled && preserve.enabled === true, perFood: Math.max(0, num(preserve.perFood)), loss: clamp01(preserve.loss), herdReserveYears: Math.max(0, num(preserve.herdReserveYears)) },
    herds: { enabled: enabled && herds.enabled === true, perAnimalYear: Math.max(0, num(herds.perAnimalYear)), withoutSalt: clamp01(herds.withoutSalt) },
  };
}

// The sea works' record, which holds the salt store (opened on the first salt made, inland too).
function ensureSaltStore(state) {
  if (!state.seaWorks || typeof state.seaWorks !== 'object') {
    state.seaWorks = { planned: [], salt: 0, stats: { jetties: 0, boats: 0, trips: 0, lost: 0, drowned: 0, worn: 0, lighthouses: 0, pans: 0, salt: 0, fuel: 0, hamlets: 0 } };
  }
  return state.seaWorks;
}

// The salt in store.
function saltStock(state) {
  return num(state && state.seaWorks && state.seaWorks.salt);
}

// Book `amount` salt made by `source`: `pan` (the salt pans' own counter, `stats.salt`) or `rock` (`stats.rockSalt`).
function addSalt(state, amount, source) {
  if (!(amount > 0)) return;
  const record = ensureSaltStore(state);
  record.salt = num(record.salt) + amount;
  const key = source === 'pan' ? 'salt' : `${source}Salt`;
  record.stats[key] = num(record.stats[key]) + amount;
}

// Take up to `amount` salt for a land use (`preserve`, `herds`); returns what was taken, booked in `stats.saltUsed`.
function takeSalt(state, amount, use) {
  const taken = Math.min(Math.max(0, num(amount)), saltStock(state));
  if (!(taken > 0)) return 0;
  const record = state.seaWorks;
  record.salt = num(record.salt) - taken;
  record.stats.saltUsed = record.stats.saltUsed || {};
  record.stats.saltUsed[use] = num(record.stats.saltUsed[use]) + taken;
  return taken;
}

// The salt the herds lick in `years` (with `salt.herds` on; 0 otherwise): the curers leave it in store.
function herdSaltReserve(state, config, years) {
  const settings = getSaltSettings(config);
  if (!settings.herds.enabled) return 0;
  let animals = 0;
  for (const structure of state.structures || []) if (structure && structure.herd) animals += Math.max(0, num(structure.herd.animals));
  return animals * settings.herds.perAnimalYear * years;
}

// A mine at work turns out rock salt (`salt.rock.perTick` a working tick, times the mine's level bonus) while the
// store is under the salt target.
function mineRockSalt(state, config, levelMultiplier) {
  const settings = getSaltSettings(config);
  if (!settings.rock.enabled || saltStock(state) >= settings.target) return;
  addSalt(state, settings.rock.perTick * Math.max(0, num(levelMultiplier)), 'rock');
}

module.exports = { getSaltSettings, ensureSaltStore, saltStock, addSalt, takeSalt, herdSaltReserve, mineRockSalt };
