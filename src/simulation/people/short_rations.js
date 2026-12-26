'use strict';

// Short rations (STRUGGLE.md 4.13, `health.shortRations`): a body kept short of food burns less. In the Minnesota
// experiment half a ration held for six months took a quarter of the men's weight, their resting burn fell by about
// two fifths and their weight came to rest. A dwarf's hunger therefore grows at the usual pace up to `from` and more
// slowly above it, down to `need` of that pace at `full`. A colony on half its food is weak, sick and childless for as
// long as it lasts, instead of dying at one stroke. Pure, RNG-free, nothing kept in the state.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const share = (value) => Math.min(1, Math.max(0, num(value)));

function shortRationsSettings(config) {
  const raw = (config && config.health && config.health.shortRations) || {};
  return { enabled: raw.enabled === true, from: share(raw.from), full: share(raw.full), need: share(raw.need) };
}

// The share of the usual need a dwarf this hungry burns.
function burnShare(hunger, settings) {
  if (!settings.enabled || settings.full <= settings.from) return 1;
  const depth = share((num(hunger) - settings.from) / (settings.full - settings.from));
  return 1 - (1 - settings.need) * depth;
}

// Slow this tick's growth of a dwarf's hunger, which stood at `before`.
function easeHunger(dwarf, before, settings) {
  const grown = num(dwarf.needs.hunger) - before;
  if (!settings.enabled || grown <= 0) return;
  dwarf.needs.hunger = before + grown * burnShare(before, settings);
}

module.exports = { shortRationsSettings, burnShare, easeHunger };
