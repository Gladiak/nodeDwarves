'use strict';

// Sowing what the hands can reap (STRUGGLE.md 4.9, `agriculture.sowToReap`, on since E305): the farmers' own
// good sense, not a hardship. Reaping is the busiest work of the year, so a village that saw corn rot standing sows
// the next spring no more than its hands could cut, plus `margin`; the other fields lie fallow and their seed stays
// in store. After an autumn with next to nothing left standing (`stray`) the estimate grows by `regain`, so one bad
// autumn is forgotten in a few good years. With `weighHands` a weak hand counts for its pace (`weakness.js`), so a
// starved autumn teaches how little weak hands reap, not that the same hands, fed again, can reap no more. The estimate (fields an able hand can cut) lives in
// `state.agriculture.reapPerHand`, only with
// the switch on and only once some corn was lost. RNG-free.

const { canWork } = require('../people/life_stages');
const { weaknessPace, weaknessSettings } = require('../people/weakness');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function sowToReapSettings(config) {
  const raw = (config && config.agriculture && config.agriculture.sowToReap) || {};
  return { enabled: raw.enabled === true, margin: Math.max(1, num(raw.margin)), regain: Math.max(1, num(raw.regain)),
    stray: Math.min(1, Math.max(0, num(raw.stray))), weighHands: raw.weighHands === true };
}

function ableHands(state, config) {
  const weakness = weaknessSettings(config);
  const weigh = sowToReapSettings(config).weighHands;
  return (state.dwarves || []).reduce((sum, dwarf) => sum + (canWork(dwarf, config) ? (weigh ? weaknessPace(dwarf, weakness) : 1) : 0), 0);
}

// The new estimate from an autumn: `cut` fields brought in and `left` still standing at its end, by `able` hands. Up to
// the share `stray` of the corn left standing says nothing about the hands: a far field forgotten, not too few reapers.
function nextEstimate(estimate, cut, left, able, settings) {
  if (!(able > 0) || !(cut + left > 0)) return estimate;
  const seen = cut / able;
  if (left > (cut + left) * num(settings.stray)) return estimate > 0 ? (estimate + seen) / 2 : seen;
  return estimate > 0 ? Math.max(estimate, seen) * settings.regain : 0;
}

// Winter: what this autumn taught. `parts` is the number of parts a ripe field is cut in (1 without the gang), `begun`
// the share of a field cut in parts not finished, by its id.
function learnHarvest(state, config, fields, parts, begun = new Map()) {
  const settings = sowToReapSettings(config);
  if (!settings.enabled) return;
  let cut = 0;
  let left = 0;
  for (const field of fields) {
    const share = field.crop.stage === 'ripe' ? (Array.isArray(field.crop.cut) ? field.crop.cut.length : 0) / parts + num(begun.get(field.id)) : 1;
    if (field.crop.stage === 'ripe') { cut += share; left += 1 - share; } else if (field.crop.harvestedThisYear) cut += 1;
  }
  const estimate = nextEstimate(num(state.agriculture.reapPerHand), cut, left, ableHands(state, config), settings);
  if (estimate > 0) state.agriculture.reapPerHand = estimate;
}

// How many fields to sow this spring; Infinity while no corn was ever lost.
function fieldsToSow(state, config) {
  const settings = sowToReapSettings(config);
  const estimate = num(state.agriculture && state.agriculture.reapPerHand);
  if (!settings.enabled || !(estimate > 0)) return Infinity;
  return Math.max(1, Math.ceil(estimate * settings.margin * ableHands(state, config)));
}

// Spring: the fields worth least beyond the number the hands can reap lie fallow. `value` rates a field's harvest.
function restSpareFields(state, config, fields, value) {
  const wanted = fieldsToSow(state, config);
  const open = fields.filter((field) => !field.crop.resting);
  if (open.length <= wanted) return 0;
  const rated = open.map((field, order) => ({ field, order, value: value(field) })).sort((a, b) => b.value - a.value || a.order - b.order);
  for (const entry of rated.slice(wanted)) entry.field.crop.resting = true;
  return open.length - wanted;
}

module.exports = { fieldsToSow, learnHarvest, nextEstimate, restSpareFields, sowToReapSettings };
