'use strict';

// Threshing (STRUGGLE.md, `agriculture.threshing`): a harvest comes in as sheaves and becomes food only once it is
// threshed, the great work of the pre-industrial winter. The sheaves lie in `state.agriculture.sheaves`, counted in
// food; each threshing task beats out `batch` of them in `ticksPerFood` ticks each, at the houses, as the last of the
// field work. The providers thresh whenever there are sheaves; all hands are called while the threshed stores hold
// less than `callBelowMonths` of food. Bread first (STRUGGLE.md 4.11, `firstBelowMonths`, 0: off): while less than that
// is ready to eat, the threshing that fills the gap and feeds the hungry back up comes before every other field work.
// Seed is kept back in proportion as the sheaves are threshed. Pure rules on the state, RNG-free.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function threshingSettings(config) {
  const raw = (config && config.agriculture && config.agriculture.threshing) || {};
  return {
    enabled: raw.enabled === true,
    ticksPerFood: Math.max(0, num(raw.ticksPerFood)),
    batch: Math.max(0.1, num(raw.batch)),
    callBelowMonths: Math.max(0, num(raw.callBelowMonths)),
    firstBelowMonths: Math.max(0, num(raw.firstBelowMonths)),
  };
}

const sheavesOf = (state) => num(state && state.agriculture && state.agriculture.sheaves);

// Bring a harvest in as sheaves.
function stackSheaves(state, amount) {
  state.agriculture.sheaves = sheavesOf(state) + amount;
}

// Food of `months` of the colony's need that is not ready to eat (threshed grain, fresh food and provisions).
function readyGap(state, config, months) {
  const seasons = config.seasons || {};
  const monthTicks = num(seasons.durationTicks) * (Array.isArray(seasons.order) ? seasons.order.length : 0) / 12;
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
  return need * monthTicks * months - num(state.stockpile.food) - num(state.stockpile.provisions);
}

// The food the hungry still have to catch up on: what would bring each of them back to a fed dwarf's hunger.
function hungerDebt(state, config) {
  const eating = config.consumption || {};
  const relief = num(eating.rawFoodRelief);
  if (!(relief > 0)) return 0;
  return (state.dwarves || []).reduce((sum, dwarf) => sum + Math.max(0, num(dwarf.needs && dwarf.needs.hunger) - num(eating.hungerThreshold)), 0) / relief;
}

// The threshing waiting now: one task a batch, spread over the houses (the village's centre before the first one). The
// batches that fill an empty pot carry `URGENT`, above the harvest's priority.
const URGENT = 4;
function threshingTasks(state, config, settings, center) {
  if (!settings.enabled || sheavesOf(state) < 0.01) return [];
  const houses = (state.structures || []).filter((structure) => structure && structure.type === 'house');
  const places = houses.length ? houses : (center ? [center] : []);
  if (!places.length) return [];
  const wanted = Math.min(Math.ceil(sheavesOf(state) / settings.batch), (state.dwarves || []).length);
  const urgent = settings.firstBelowMonths > 0 ? Math.ceil(Math.max(0, readyGap(state, config, settings.firstBelowMonths) + hungerDebt(state, config)) / settings.batch) : 0;
  const tasks = [];
  for (let n = 0; n < wanted; n += 1) {
    const place = places[n % places.length];
    tasks.push({ key: `thresh:${n}`, target: { x: place.x, y: place.y }, workTicks: settings.batch * settings.ticksPerFood, priority: n < urgent ? URGENT : 0, data: { action: 'thresh' } });
  }
  return tasks;
}

// Take one batch off the sheaves; returns the grain it gives.
function threshBatch(state, settings) {
  const grain = Math.min(settings.batch, sheavesOf(state));
  state.agriculture.sheaves = Math.max(0, sheavesOf(state) - grain);
  const stats = state.agriculture.stats;
  stats.threshed = num(stats.threshed) + grain;
  return grain;
}

// Whether every hand is called to thresh: sheaves in the barn while the threshed stores run low.
function threshingCall(state, config) {
  const settings = threshingSettings(config);
  if (!settings.enabled || sheavesOf(state) < settings.batch) return false;
  return readyGap(state, config, settings.callBelowMonths) > 0;
}

module.exports = { threshingSettings, sheavesOf, stackSheaves, threshingTasks, threshBatch, threshingCall };
