'use strict';

// The colony's death books: every system that kills dwarves (old age and starvation, disease, raids, ruins
// expeditions, the Underrealm, the Warrior League, hunts, the sea, guild missions) books its deaths here. The
// counter, the tally by cause and the tick of the last death are written in one place; removing the dwarves, their
// jobs and social links, events and each system's own statistics stay with the system. RNG-free.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

// Book `count` deaths of one cause at the current tick: `deathsCount`, `deathsByCause[cause]` and `lastDeathTick`
// (the tick as it is: always a whole, non-negative number). Nothing when `count` is not positive.
function recordDeaths(state, cause, count = 1) {
  if (!(count > 0)) return;
  state.deathsCount = num(state.deathsCount) + count;
  state.lastDeathTick = num(state.tick);
  if (!state.deathsByCause || typeof state.deathsByCause !== 'object') state.deathsByCause = {};
  state.deathsByCause[cause] = num(state.deathsByCause[cause]) + count;
}

module.exports = { recordDeaths };
