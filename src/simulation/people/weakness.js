'use strict';

// Weakness (STRUGGLE.md, `health.weakness`): a dwarf in poor health works and walks more slowly, whatever the work.
// Health falls with hunger, thirst, cold, disease and a poor diet (health.js) and comes back slowly, so a famine
// leaves a weak colony for months: less work brings in less food. The pace is 1 at health `below` and above and falls
// in a straight line to `minPace` at health 0; a dwarf at pace p acts on that share of the ticks, spread evenly and
// from its id and the tick alone. Pure, RNG-free, nothing kept in the state.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const share = (value) => Math.min(1, Math.max(0, num(value)));

function weaknessSettings(config) {
  const raw = (config && config.health && config.health.weakness) || {};
  return { enabled: raw.enabled === true, below: share(raw.below), minPace: share(raw.minPace) };
}

// The pace of one dwarf from its health (1 with the switch off).
function weaknessPace(dwarf, settings) {
  if (!settings.enabled || settings.below <= 0) return 1;
  const raw = dwarf && dwarf.state ? dwarf.state.health : undefined;
  const health = raw === undefined || raw === null ? 1 : share(raw);
  if (health >= settings.below) return 1;
  return settings.minPace + (1 - settings.minPace) * (health / settings.below);
}

// Whether the dwarf acts this tick: over any stretch of ticks it acts on `pace` of them.
function actsThisTick(dwarf, state, config) {
  const settings = weaknessSettings(config);
  if (!settings.enabled) return true;
  const pace = weaknessPace(dwarf, settings);
  if (pace >= 1) return true;
  const offset = num(String(dwarf.id).replace(/\D+/g, '')) % 97;
  const tick = num(state.tick) + offset;
  return Math.floor(tick * pace) > Math.floor((tick - 1) * pace);
}

// The colony's mean pace and the share of its dwarves slowed (for the report and the probe).
function colonyWeakness(state, config) {
  const settings = weaknessSettings(config);
  const dwarves = (state && state.dwarves) || [];
  if (!settings.enabled || dwarves.length === 0) return { enabled: settings.enabled, pace: 1, weak: 0 };
  let pace = 0;
  let weak = 0;
  for (const dwarf of dwarves) {
    const own = weaknessPace(dwarf, settings);
    pace += own;
    if (own < 1) weak += 1;
  }
  return { enabled: true, pace: pace / dwarves.length, weak: weak / dwarves.length };
}

module.exports = { weaknessSettings, weaknessPace, actsThisTick, colonyWeakness };
