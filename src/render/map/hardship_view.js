'use strict';

// Hunger and drought on the map (STRUGGLE.md, `display.hardship_view`), said with colours on the glyphs already there
// and one new mark, so a glance tells how the colony stands:
//   a dwarf worn down by hunger, thirst or illness is drawn pale (`dwarf_weak`, only with `health.weakness`);
//   a well that gives little because of the drought is drawn dusty (`well_low`, `health.waterQuality`);
//   a field left unsown when spring is over is drawn grey (`field_unsown`, only with `agriculture.seed`);
//   the harvest still to thresh stands in stacks beside the houses (`sheaves`, only with `agriculture.threshing`),
//   one for each `food_per_stack` up to `max_stacks`, the last ones gone first.
// Each look only while its switch is on. Read-only, pure, never `Math.random`; never in the state or a save.

const { weaknessSettings } = require('../../simulation/people/weakness');
const { waterQualitySettings, wellYieldFactor } = require('../../simulation/people/water_quality');
const { threshingSettings, sheavesOf } = require('../../simulation/land/threshing');

const UNSOWN_SEASONS = new Set(['summer', 'autumn']);
const AROUND = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
const OPEN_LAND = new Set(['plain', 'fertile']);

// The view's settings, or null when it is off.
function hardshipViewSettings(config) {
  const raw = (config && config.display && config.display.hardship_view) || {};
  if (raw.enabled !== true) return null;
  return { foodPerStack: Math.max(1, Number(raw.food_per_stack) || 1), maxStacks: Math.max(0, Math.floor(Number(raw.max_stacks) || 0)) };
}

const seedOn = (config) => Boolean(config && config.agriculture && config.agriculture.seed && config.agriculture.seed.enabled === true);

// Whether a field was left unsown this year.
function fieldUnsown(field, state, config) {
  return seedOn(config) && Boolean(field.crop) && field.crop.stage === 'idle' && !field.crop.resting
    && UNSOWN_SEASONS.has(state.season && state.season.name);
}

// The colour key a structure is drawn in under the view, or null for its own.
function hardshipColorKey(structure, state, config) {
  if (!structure || !hardshipViewSettings(config)) return null;
  if (structure.type === 'field') return fieldUnsown(structure, state, config) ? 'field_unsown' : null;
  if (structure.type === 'well') return wellYieldFactor(state, waterQualitySettings(config), structure) < 1 ? 'well_low' : null;
  return null;
}

// Whether a dwarf is worn down enough to work slowly.
function dwarfWeak(dwarf, config) {
  const settings = weaknessSettings(config);
  if (!settings.enabled || !hardshipViewSettings(config)) return false;
  const health = dwarf && dwarf.state && dwarf.state.health;
  return health !== undefined && health !== null && Number(health) < settings.below;
}

// The cells of the stacks waiting to be threshed: open land beside the houses, in the order the houses were built.
function sheafStacks(state, config, occupied) {
  const settings = hardshipViewSettings(config);
  if (!settings || !threshingSettings(config).enabled) return [];
  const count = Math.min(settings.maxStacks, Math.ceil(sheavesOf(state) / settings.foodPerStack));
  const types = (state.terrain && state.terrain.types) || [];
  const roads = state.roads && state.roads.types;
  const taken = new Set();
  const out = [];
  for (const house of state.structures || []) {
    if (out.length >= count) break;
    if (house.type !== 'house') continue;
    for (const [dx, dy] of AROUND) {
      const x = house.x + dx;
      const y = house.y + dy;
      const at = `${x},${y}`;
      if (!types[y] || !OPEN_LAND.has(types[y][x]) || occupied.has(at) || taken.has(at) || (roads && roads[y] && roads[y][x])) continue;
      taken.add(at);
      out.push({ x, y });
      break;
    }
  }
  return out;
}

// The legend's entries of the view, only those whose switch is on.
function hardshipLegendEntries(config) {
  if (!hardshipViewSettings(config)) return [];
  const symbols = config.symbols || {};
  const out = [];
  if (weaknessSettings(config).enabled) out.push([symbols.dwarf, 'dwarf weak from hunger', 'dwarf_weak']);
  if (seedOn(config)) out.push([symbols.field_idle, 'field left unsown', 'field_unsown']);
  if (threshingSettings(config).enabled) out.push([symbols.sheaves, 'sheaves to thresh', 'sheaves']);
  // A drought's well is older than this view: it joins the section only beside the others.
  if (out.length && waterQualitySettings(config).enabled) out.push([symbols.well, 'well low in a drought', 'well_low']);
  return out;
}

module.exports = { hardshipViewSettings, hardshipColorKey, fieldUnsown, dwarfWeak, sheafStacks, hardshipLegendEntries };
