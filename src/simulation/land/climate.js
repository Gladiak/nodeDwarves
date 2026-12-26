'use strict';

// Climate years (STRATEGY.md G1 V6): each game draws a yearly climate index from
// a seeded AR(1) process around 1 (persistence `persistence`, spread `noise`), with rare droughts and harsh
// winters; the index of the current year scales harvests (agriculture `harvestYield` factor `climate`),
// herd growth (herding) and wild-herd regrowth (hunting). The sequence is drawn one year ahead, so at
// each new year the elders' omen (next year's index plus `omenNoise`) is known: foresight is possible
// but imperfect. Draws come from the climate stream once per year; short weather stays as it is.

const { longRainsSettings, drawLongRains } = require('./long_rains');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getClimateSettings(config) {
  const raw = (config && config.climate) || {};
  return {
    persistence: Math.min(0.95, Math.max(0, num(raw.persistence, 0.6))),
    noise: Math.max(0, num(raw.noise, 0.12)),
    droughtChance: Math.min(1, Math.max(0, num(raw.droughtChance, 0.08))),
    droughtDrop: Math.max(0, num(raw.droughtDrop, 0.3)),
    harshWinterChance: Math.min(1, Math.max(0, num(raw.harshWinterChance, 0.08))),
    min: Math.max(0, num(raw.min, 0.45)),
    max: Math.max(0, num(raw.max, 1.4)),
    omenNoise: Math.max(0, num(raw.omenNoise, 0.15)),
    harshWinterNeed: Math.max(1, num(raw.harshWinterNeed, 1.15)),
    irrigatedYears: Boolean(raw.irrigatedYears && raw.irrigatedYears.enabled === true),
    droughtCover: Math.min(1, Math.max(0, num(raw.irrigatedYears && raw.irrigatedYears.droughtCover))),
  };
}

function yearOf(state, config) {
  const seasons = (config && config.seasons) || {};
  const yearTicks = Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
  return Math.floor(Math.max(0, Number(state.tick || 0) - 1) / yearTicks) + 1;
}

// Standard normal from two uniforms (Box-Muller), drawn from the active stream.
function gaussian() {
  const u = Math.max(1e-12, Math.random());
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function drawYear(settings, previousIndex) {
  let index = 1 + settings.persistence * (previousIndex - 1) + settings.noise * gaussian();
  const drought = Math.random() < settings.droughtChance;
  if (drought) index -= settings.droughtDrop;
  const harshWinter = Math.random() < settings.harshWinterChance;
  index = Math.min(settings.max, Math.max(settings.min, index));
  return { index, drought, harshWinter };
}

// Advance the climate at each new year: the drawn-ahead year becomes current, a new one is drawn ahead.
function updateClimate(state, config) {
  const settings = getClimateSettings(config);
  const year = yearOf(state, config);
  let record = state.climate;
  if (!record || typeof record !== 'object') {
    const current = drawYear(settings, 1);
    const next = drawYear(settings, current.index);
    record = state.climate = { year, current, next, omen: next.index + settings.omenNoise * gaussian(), history: [] };
    return;
  }
  if (record.year === year) return;
  record.history = [...(record.history || []), { year: record.year, index: record.current.index, drought: record.current.drought }].slice(-12);
  record.year = year;
  record.current = record.next;
  record.next = drawLongRains(drawYear(settings, record.current.index), record.current, longRainsSettings(config));
  record.omen = record.next.index + settings.omenNoise * gaussian();
}

// Climate multiplier of the current year (1 when the system is off).
function getClimateIndex(state) {
  const record = state && state.climate;
  return record && record.current ? num(record.current.index, 1) : 1;
}

// The year's yield factor on irrigated ground. Off (`climate.irrigatedYears`): 1, water shields a crop from every
// year. On (STRUGGLE.md): water answers a drought only, and only in part, since the rivers run low (`droughtCover` of
// the drought's drop); a cold, wet or blighted year, like a good one, reaches every field alike.
function getIrrigatedClimate(state, config) {
  const settings = getClimateSettings(config);
  if (!settings.irrigatedYears) return 1;
  const current = state && state.climate && state.climate.current;
  return getClimateIndex(state) + (current && current.drought ? settings.droughtCover * settings.droughtDrop : 0);
}

// Need-decay multiplier of a harsh winter (1 otherwise).
function getClimateNeedFactor(state, config) {
  const record = state && state.climate;
  if (!record || !record.current || !record.current.harshWinter) return 1;
  if (!state.season || state.season.name !== 'winter') return 1;
  return getClimateSettings(config).harshWinterNeed;
}

module.exports = { getClimateSettings, updateClimate, getClimateIndex, getIrrigatedClimate, getClimateNeedFactor, drawYear };
