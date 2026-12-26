'use strict';

// The farming calendar (REALISM.md R2, `agriculture.calendar`), pure and RNG-free. A ripe field stands safe for
// `windowTicks` after it ripens; past the window the part still standing uncut loses `lossPerTick` of its harvest
// every tick (grain shattering), `wetFactor` times as much in rain and storm (lodging, sprouting), up to `maxLoss`. The
// council calls all hands to the field work of `allHands` (the harvest, summer tending, the haymaking's mowing): any
// idle able adult may take those tasks while fields wait for them, at `helperPace` (manorial boon work). Read by
// `agriculture.js` (the window and its yield factor), `work_plan.js` (all hands) and `castes.js` (the pace).

const { standingParts } = require('./reaping');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));

// The settings, read from `agriculture.calendar`.
function calendarSettings(config) {
  const raw = (config && config.agriculture && config.agriculture.calendar) || {};
  return {
    enabled: raw.enabled === true,
    windowTicks: Math.max(0, Math.floor(num(raw.windowTicks))),
    lossPerTick: Math.max(0, num(raw.lossPerTick)),
    wetFactor: Math.max(0, num(raw.wetFactor, 1)),
    maxLoss: clamp01(raw.maxLoss),
    allHands: new Set(Array.isArray(raw.allHands) ? raw.allHands.map(String) : []),
    helperPace: clamp01(raw.helperPace),
  };
}

// Rain and storm make a standing ripe crop lose more.
function isWet(state) {
  const type = state && state.weather && state.weather.type;
  return type === 'rain' || type === 'storm';
}

// The uncut share of every field being reaped (a dwarf holds its harvest task): the work left over the harvest's work.
function uncutShares(state, harvestTicks, gang = null) {
  const shares = new Map();
  for (const job of state.jobs || []) {
    if (!job || job.type !== 'task' || job.task !== 'farm' || !job.data || job.data.action !== 'harvest') continue;
    if (gang && job.data.part !== undefined) {
      // A gang (reaping.js): the mean over the parts still standing, each reaper's part by what is left of it.
      const field = gang.fields.get(job.data.fieldId);
      const standing = field ? standingParts(field.crop, gang).length : 0;
      const before = shares.has(job.data.fieldId) ? shares.get(job.data.fieldId) : 1;
      const left = clamp01(num(job.workRemaining) / (gang.workTicks / gang.hands));
      if (standing > 0) shares.set(job.data.fieldId, clamp01(before - (1 - left) / standing));
      continue;
    }
    shares.set(job.data.fieldId, harvestTicks > 0 ? clamp01(num(job.workRemaining) / harvestTicks) : 1);
  }
  return shares;
}

// One tick of the harvest window on every ripe field: the ticks it has stood ripe and, past the window, the loss of
// the part still standing uncut (the whole field while nobody reaps it).
function advanceWindow(state, settings, fields, harvestTicks, gang = null) {
  const step = settings.lossPerTick * (isWet(state) ? settings.wetFactor : 1);
  let uncut = null;
  for (const field of fields) {
    const crop = field && field.crop;
    if (!crop || crop.stage !== 'ripe') continue;
    crop.ripeTicks = num(crop.ripeTicks) + 1;
    if (!(crop.ripeTicks > settings.windowTicks) || !(step > 0)) continue;
    if (!uncut) uncut = uncutShares(state, harvestTicks, gang ? { ...gang, fields: new Map(fields.map((entry) => [entry.id, entry])) } : null);
    const share = uncut.has(field.id) ? uncut.get(field.id) : 1;
    crop.loss = Math.min(settings.maxLoss, num(crop.loss) + step * share);
  }
}

// The share of a field's harvest still standing (1 inside the window).
function windowFactor(crop) {
  return 1 - clamp01(crop && crop.loss);
}

// The field work all hands may be called to: any field task, and the haymaking's mowing (`herd` `mow`).
function fieldWork(provider, data) {
  return Boolean(data && (provider === 'farm' || (provider === 'herd' && data.action === 'mow')));
}

// Whether a field task is one the council calls all hands to.
function allHandsTask(settings, task, threshingWaiting = false) {
  if (task && task.data && task.data.action === 'thresh' && !threshingWaiting) return false;
  return Boolean(task && fieldWork(task.provider, task.data) && settings.allHands.has(task.data.action));
}

// Whether fields wait for all-hands work this season: ripe fields in autumn for the harvest, growing untended
// fields in summer for tending (offered only when `agriculture.tend.workTicks` is above 0), and meadows in summer
// for the mowing when `hayWaiting` (the haymaking's `hayWorkWaiting`), and sheaves in any season when
// `threshingWaiting` (threshing.js `threshingCall`).
function fieldWorkWaiting(state, settings, tendTicks, hayWaiting = false, threshingWaiting = false) {
  if (threshingWaiting && settings.allHands.has('thresh')) return true;
  const season = state && state.season && state.season.name;
  if (hayWaiting && season === 'summer' && settings.allHands.has('mow')) return true;
  const harvest = season === 'autumn' && settings.allHands.has('harvest');
  const tend = season === 'summer' && tendTicks > 0 && settings.allHands.has('tend');
  if (!harvest && !tend) return false;
  for (const structure of state.structures || []) {
    const crop = structure && structure.crop;
    if (!crop) continue;
    if (harvest && crop.stage === 'ripe') return true;
    if (tend && crop.stage === 'growing' && !crop.tended) return true;
  }
  return false;
}

// The pace of a non-provider on the calendar's all-hands field work, or null for any other work (or the calendar off).
function helperPace(config, job) {
  const raw = config && config.agriculture && config.agriculture.calendar;
  if (!raw || raw.enabled !== true || !job || !fieldWork(job.task, job.data)) return null;
  if (!Array.isArray(raw.allHands) || !raw.allHands.includes(String(job.data.action))) return null;
  return clamp01(raw.helperPace);
}

module.exports = { advanceWindow, helperPace, allHandsTask, calendarSettings, fieldWorkWaiting, isWet, uncutShares, windowFactor };
