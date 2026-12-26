'use strict';

// The long rains (STRUGGLE.md 4.5, `climate.longRains`): now and then the rain does not stop for a whole year and the
// next, and the harvest fails twice in a row, as in 1315 and 1316 (`harvests`: the most a year of the run may give,
// against a normal year). Water is no remedy, so irrigated ground loses as much as dry land. The run is drawn a year
// ahead with the climate (land/climate.js), so the elders' omen darkens before it starts, and once the first year has
// failed the colony knows the second. The remedies are stores, fewer births, other food (fish, game, herds bought
// feed) and the towns. The rule is pure; the only draw is one a year in the climate's own stream, with the switch on.

const { emitSecondaryEvent } = require('../narrative/secondary_events');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function longRainsSettings(config) {
  const raw = (config && config.climate && config.climate.longRains) || {};
  const harvests = (Array.isArray(raw.harvests) ? raw.harvests : []).map((value) => Math.max(0, num(value)));
  return { enabled: raw.enabled === true && harvests.length > 0, chance: Math.min(1, Math.max(0, num(raw.chance))), harvests };
}

// The year drawn ahead, under the rains or not: the run goes on after `previous`, or starts with `chance`.
function drawLongRains(year, previous, settings) {
  if (!settings.enabled) return year;
  const before = previous && previous.rains ? previous.rains : 0;
  const starts = before === 0 && Math.random() < settings.chance;
  const at = before > 0 && before < settings.harvests.length ? before + 1 : starts ? 1 : 0;
  if (at === 0) return year;
  return { ...year, drought: false, rains: at, index: Math.min(year.index, settings.harvests[at - 1]) };
}

// The Event Log: the first wet year, the harvest failing again, the end.
function tellLongRains(state, config, previousRains) {
  const settings = longRainsSettings(config);
  if (!settings.enabled || !state.climate || !state.climate.current) return;
  const rains = num(state.climate.current.rains);
  if (rains === num(previousRains)) return;
  const message = rains === 1 ? 'Long rains: the sky does not clear and the grain rots in the fields'
    : rains > 1 ? 'Long rains: the harvest fails for another year' : 'Long rains: the sky clears at last';
  emitSecondaryEvent(state, config, {
    type: rains > 0 ? 'climate.long_rains' : 'climate.long_rains_end',
    category: 'world',
    message,
    causes: [{ kind: 'threshold', ref: 'climate.longRains', metric: 'climate', value: Number(num(state.climate.current.index).toFixed(2)) }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'land', metric: 'harvest', value: rains, unit: null }],
    source: 'climate',
    tags: ['climate', 'harvest', 'famine'],
  });
}

module.exports = { longRainsSettings, drawLongRains, tellLongRains };
