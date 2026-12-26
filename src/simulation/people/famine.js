'use strict';

// The famine told (STRUGGLE.md 4.8, `health.famine`): the Event Log says when hunger and thirst begin to kill the
// colony, when it opens its seed store, and when the dying ends, with the count of the dead and of those left. A
// famine opens at `minDead` dead of want and `minShare` of the colony, each less than `quietTicks` after the last, and closes once that long has
// passed without another; the seed is told once in each. It reads the death books and the farm's; it changes nothing
// in the game but its own record (`state.health.famine`). RNG-free.

const { emitSecondaryEvent } = require('../narrative/secondary_events');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function famineSettings(config) {
  const raw = (config && config.health && config.health.famine) || {};
  return { enabled: raw.enabled === true, minDead: Math.max(1, num(raw.minDead)), minShare: Math.max(0, num(raw.minShare)), quietTicks: Math.max(1, num(raw.quietTicks)) };
}

function tell(state, config, kind, message, dead) {
  emitSecondaryEvent(state, config, {
    type: `famine.${kind}`,
    category: 'world',
    message,
    causes: [{ kind: 'threshold', ref: 'health.famine', metric: 'starvation', value: dead }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'health', metric: kind, value: dead, unit: null }],
    source: 'health',
    tags: ['famine', 'hunger'],
  });
}

// Read the books once a tick and tell what changed.
function updateFamine(state, config) {
  const settings = famineSettings(config);
  if (!settings.enabled || !state.health) return;
  const booked = num(state.deathsByCause && state.deathsByCause.starvation);
  const eaten = num(state.agriculture && state.agriculture.stats && state.agriculture.stats.seedEaten);
  if (!state.health.famine) state.health.famine = { booked, eaten, dead: 0, lastTick: null, open: false, seedTold: false };
  const record = state.health.famine;
  // The books start again with a new Age.
  const died = Math.max(0, booked - record.booked);
  const ate = eaten > record.eaten;
  record.booked = booked;
  record.eaten = eaten;
  const left = (state.dwarves || []).length;
  if (died > 0) {
    record.dead += died;
    record.lastTick = num(state.tick);
    if (!record.open && record.dead >= Math.max(settings.minDead, settings.minShare * (left + record.dead))) {
      record.open = true;
      tell(state, config, 'begins', `Famine: ${record.dead} dwarves have died of hunger and thirst`, record.dead);
    }
  }
  if (ate) {
    record.lastTick = num(state.tick);
    if (!record.seedTold) {
      record.seedTold = true;
      tell(state, config, 'seed_eaten', 'Hunger: the colony eats the seed kept for the spring', record.dead);
    }
  }
  if (record.lastTick === null || num(state.tick) - record.lastTick < settings.quietTicks) return;
  if (record.open && left > 0) tell(state, config, 'ends', `The famine is over: ${record.dead} dead, ${left} dwarves left`, record.dead);
  Object.assign(record, { dead: 0, lastTick: null, open: false, seedTold: false });
}

module.exports = { famineSettings, updateFamine };
