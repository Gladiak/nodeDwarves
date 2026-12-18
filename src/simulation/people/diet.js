'use strict';

// Diet (REALISM.md R3, `health.diet`), RNG-free. What the colony eats is followed by food group (grain, milk and
// meat from the herds, game and fish, greens) without splitting the stockpile: the fresh food store and the
// provisions each keep the amount of every group in them. Every tick the production ledger's books tell what came in
// by source (`sources` splits a source's food among the groups, the rest is grain; the greens of a source count as
// greens only in `greensSeasons`, as grain otherwise; preserving moves the fresh store's mix into the provisions; the
// founding stores carry `foundingMix`) and what the dwarves ate from each
// store (the record kept in `state.health.diet`); both stores' mixes are rescaled to their stocks (spoilage and other uses take every group alike). The
// eaten amounts by group enter an exponential average over `windowTicks`, whose shares are the colony's diet. A need
// (`needs`: protein from the herds and the wild, greens outside winter) whose share stays below its `minShare`
// raises its deficiency level, to 1 over `onsetTicks`, and a varied diet lowers it again over `recoverTicks`. The
// levels cost health (`healthLoss` at level 1 each health step, so the deficient grow frail) and make outbreaks
// deadlier (`mortalityFactor` at level 1); `health.js` reads them. The council sends a share of the idle hands to
// forage (`forage`) while the greens run short, and in autumn while the stores the winter will eat hold too few
// greens (`forage.ahead`). Read by `health.js`, `work_plan.js`, the Colony Report and the probe.

const { emitSecondaryEvent } = require('../narrative/secondary_events');

const GROUPS = ['grain', 'herd', 'wild', 'greens'];
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));

// The diet settings from `health.diet`.
function dietSettings(config) {
  const raw = (config && config.health && config.health.diet) || {};
  const sourceMix = new Map();
  for (const [source, mix] of Object.entries(raw.sources || {})) sourceMix.set(String(source), normalMix(mix));
  const needs = [];
  for (const [name, need] of Object.entries(raw.needs || {})) {
    if (!need || !Array.isArray(need.groups)) continue;
    needs.push({
      name,
      groups: need.groups.filter((group) => GROUPS.includes(group)),
      minShare: clamp01(need.minShare),
      seasons: Array.isArray(need.seasons) ? new Set(need.seasons.map(String)) : null,
    });
  }
  const forage = raw.forage || {};
  return {
    enabled: raw.enabled === true,
    sourceMix,
    foundingMix: normalMix(raw.foundingMix),
    greensSeasons: new Set(Array.isArray(raw.greensSeasons) ? raw.greensSeasons.map(String) : []),
    needs,
    windowTicks: Math.max(1, num(raw.windowTicks, 1)),
    onsetTicks: Math.max(1, num(raw.onsetTicks, 1)),
    recoverTicks: Math.max(1, num(raw.recoverTicks, 1)),
    healthLoss: Math.max(0, num(raw.healthLoss)),
    mortalityFactor: Math.max(1, num(raw.mortalityFactor, 1)),
    forageMargin: Math.max(0, num(forage.margin)),
    forageShare: clamp01(forage.maxShare),
    aheadSeasons: new Set(Array.isArray(forage.ahead && forage.ahead.seasons) ? forage.ahead.seasons.map(String) : []),
    aheadShare: clamp01(forage.ahead && forage.ahead.storeShare),
    seasonTicks: Math.max(1, num(config && config.seasons && config.seasons.durationTicks, 1)),
  };
}

const emptyMix = () => Object.fromEntries(GROUPS.map((group) => [group, 0]));

// A mix of groups as shares summing to 1 (the groups it does not name are grain).
function normalMix(raw) {
  const mix = emptyMix();
  let named = 0;
  for (const [group, value] of Object.entries(raw || {})) {
    if (group === 'grain' || !GROUPS.includes(group)) continue;
    mix[group] = clamp01(value);
    named += mix[group];
  }
  if (named > 1) for (const group of GROUPS) mix[group] /= named;
  mix.grain = Math.max(0, 1 - Math.min(1, named));
  return mix;
}

const scaled = (mix, amount) => Object.fromEntries(GROUPS.map((group) => [group, mix[group] * Math.max(0, num(amount))]));

// The diet record, kept in the health record (`state.health.diet`), or null.
function dietOf(state) {
  const diet = state && state.health && state.health.diet;
  return diet && typeof diet === 'object' ? diet : null;
}

// The diet record, created with both stores carrying the founding caravan's mix (null until the health record exists).
function ensureDiet(state, settings) {
  if (!state.health || typeof state.health !== 'object') return null;
  if (!dietOf(state)) {
    state.health.diet = {
      fresh: scaled(settings.foundingMix, state.stockpile && state.stockpile.food),
      provisions: scaled(settings.foundingMix, state.stockpile && state.stockpile.provisions),
      seen: null,
      eaten: emptyMix(),
      weight: 0,
      levels: {},
      stats: { onsets: {}, deficientTicks: {} },
    };
  }
  return state.health.diet;
}

// How a ledger source's food splits among the groups this season (grain when `sources` does not name it; its
// greens as grain out of `greensSeasons`).
function mixOf(settings, source, season) {
  const mix = settings.sourceMix.get(source);
  if (!mix) return { ...emptyMix(), grain: 1 };
  if (mix.greens > 0 && !settings.greensSeasons.has(season)) return { ...mix, grain: mix.grain + mix.greens, greens: 0 };
  return mix;
}

// Add an amount of food of a mix to a store.
function addMix(store, mix, amount) {
  for (const group of GROUPS) store[group] = num(store[group]) + mix[group] * amount;
}

// A store's shares by group (grain alone when it is empty).
function sharesOf(mix) {
  const total = GROUPS.reduce((sum, group) => sum + Math.max(0, num(mix && mix[group])), 0);
  if (!(total > 0)) return { ...emptyMix(), grain: 1 };
  return Object.fromEntries(GROUPS.map((group) => [group, Math.max(0, num(mix[group])) / total]));
}

// Rescale a store's mix to its stock: what left it (eaten, spoiled, used) left every group alike.
function rescale(mix, stock) {
  const total = GROUPS.reduce((sum, group) => sum + Math.max(0, num(mix[group])), 0);
  const target = Math.max(0, num(stock));
  if (!(total > 0)) {
    for (const group of GROUPS) mix[group] = group === 'grain' ? target : 0;
    return;
  }
  for (const group of GROUPS) mix[group] = Math.max(0, num(mix[group])) * target / total;
}

// The ledger's running books this tick: produced by source and eaten, for food and provisions.
function readBooks(state) {
  const totals = state.production && state.production.totals;
  if (!totals) return null;
  const produced = totals.produced || {};
  const used = totals.used || {};
  return {
    food: { ...(produced.food || {}) },
    provisions: { ...(produced.provisions || {}) },
    eatenFood: num(used.food && used.food.eating),
    eatenProvisions: num(used.provisions && used.provisions.eating),
  };
}

// The colony's diet now: the shares of each group in the averaged eaten food (null before anything was eaten).
function dietShares(state) {
  const diet = dietOf(state);
  if (!diet || !(num(diet.weight) > 0)) return null;
  const total = GROUPS.reduce((sum, group) => sum + num(diet.eaten[group]), 0);
  if (!(total > 0)) return null;
  return Object.fromEntries(GROUPS.map((group) => [group, num(diet.eaten[group]) / total]));
}

// Whether a need is short now: its groups' share below its bound in a season it counts.
function needShort(need, shares, season) {
  if (need.seasons && !need.seasons.has(season)) return false;
  if (!shares) return false;
  const share = need.groups.reduce((sum, group) => sum + num(shares[group]), 0);
  return share < need.minShare;
}

// One tick of the diet, after the production ledger closed its books.
function updateDiet(state, config) {
  const settings = dietSettings(config);
  if (!settings.enabled) return;
  const diet = ensureDiet(state, settings);
  const books = readBooks(state);
  if (!diet || !books) return;
  const season = state.season && state.season.name;
  const seen = diet.seen;
  diet.seen = books;
  if (!seen) return;
  const delta = (now, before) => Math.max(0, num(now) - num(before));
  // What came in, by group, into each store (preserving carries the fresh store's mix into the provisions).
  const freshShares = sharesOf(diet.fresh);
  for (const [source, value] of Object.entries(books.food)) {
    const amount = delta(value, seen.food[source]);
    if (amount > 0) addMix(diet.fresh, mixOf(settings, source, season), amount);
  }
  for (const [source, value] of Object.entries(books.provisions)) {
    const amount = delta(value, seen.provisions[source]);
    if (!(amount > 0)) continue;
    addMix(diet.provisions, source === 'preserving' ? freshShares : mixOf(settings, source, season), amount);
  }
  // What was eaten, by group, from the mixes as they stand.
  const fresh = sharesOf(diet.fresh);
  const kept = sharesOf(diet.provisions);
  const eatenFood = delta(books.eatenFood, seen.eatenFood);
  const eatenProvisions = delta(books.eatenProvisions, seen.eatenProvisions);
  const alpha = 1 / settings.windowTicks;
  diet.weight = (1 - alpha) * num(diet.weight) + alpha;
  for (const group of GROUPS) {
    diet.eaten[group] = (1 - alpha) * num(diet.eaten[group]) + alpha * (eatenFood * fresh[group] + eatenProvisions * kept[group]);
  }
  rescale(diet.fresh, state.stockpile && state.stockpile.food);
  rescale(diet.provisions, state.stockpile && state.stockpile.provisions);
  // The deficiency levels.
  const shares = dietShares(state);
  for (const need of settings.needs) {
    const before = num(diet.levels[need.name]);
    const short = needShort(need, shares, season);
    const after = short ? Math.min(1, before + 1 / settings.onsetTicks) : Math.max(0, before - 1 / settings.recoverTicks);
    diet.levels[need.name] = after;
    if (short) diet.stats.deficientTicks[need.name] = num(diet.stats.deficientTicks[need.name]) + 1;
    if (before === 0 && after > 0) {
      diet.stats.onsets[need.name] = num(diet.stats.onsets[need.name]) + 1;
      dietEvent(state, config, 'deficiency', need.name);
    } else if (before > 0 && after === 0) {
      dietEvent(state, config, 'recovered', need.name);
    }
  }
}

// The Event Log's entry when a deficiency begins or ends.
function dietEvent(state, config, kind, need) {
  const messages = {
    deficiency: {
      greens: 'Scurvy: too few greens for weeks; the council sends foragers out',
      protein: 'Want of meat: too little milk, meat and fish; the weak grow frail',
    },
    recovered: {
      greens: 'Greens again: the scurvy is over',
      protein: 'Milk, meat and fish again: the want of meat is over',
    },
  };
  const message = (messages[kind] && messages[kind][need]) || `Diet: ${kind} ${need}`;
  emitSecondaryEvent(state, config, {
    type: `diet.${kind}`,
    category: 'world',
    message,
    causes: [{ kind: 'threshold', ref: 'health.diet', metric: 'diet', value: need }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'health', metric: kind, value: need, unit: null }],
    source: 'health',
    tags: ['diet', 'disease'],
  });
}

// The deficiency's effects for the health step: the health lost each step and the outbreak mortality factor.
function deficiencyEffects(state, config) {
  const settings = dietSettings(config);
  const diet = dietOf(state);
  if (!settings.enabled || !diet) return { healthLoss: 0, mortality: 1 };
  let total = 0;
  let worst = 0;
  for (const need of settings.needs) {
    const level = clamp01(diet.levels && diet.levels[need.name]);
    total += level;
    worst = Math.max(worst, level);
  }
  return { healthLoss: settings.healthLoss * total, mortality: 1 + (settings.mortalityFactor - 1) * worst };
}

// The greens share the next season would eat from the stores as they stand: the fresh store first, then the
// provisions, for a season of the colony's food need (null with nothing in store or no need yet).
function storedGreensShare(state, settings) {
  const diet = dietOf(state);
  const need = num(state && state.production && state.production.needPerTick && state.production.needPerTick.food);
  if (!diet || !(need > 0)) return null;
  const season = need * settings.seasonTicks;
  const fromFresh = Math.min(Math.max(0, num(state.stockpile && state.stockpile.food)), season);
  const fromKept = Math.min(Math.max(0, num(state.stockpile && state.stockpile.provisions)), season - fromFresh);
  if (!(fromFresh + fromKept > 0)) return null;
  return (sharesOf(diet.fresh).greens * fromFresh + sharesOf(diet.provisions).greens * fromKept) / (fromFresh + fromKept);
}

// Whether the council sends foragers: a greens need's share near its bound (within `forage.margin`) in a season it
// counts, or, in a season of `forage.ahead` (autumn: roots, cabbages and nuts kept through the winter), the greens
// the next season would eat from the stores below `forage.ahead.storeShare`.
function forageWanted(state, config) {
  const settings = dietSettings(config);
  if (!settings.enabled || !(settings.forageShare > 0)) return false;
  const season = state.season && state.season.name;
  const shares = dietShares(state);
  const short = settings.needs.some((need) => need.groups.includes('greens') && (!need.seasons || need.seasons.has(season))
    && (!shares || need.groups.reduce((sum, group) => sum + num(shares[group]), 0) < need.minShare * (1 + settings.forageMargin)));
  if (short || !settings.aheadSeasons.has(season) || !(settings.aheadShare > 0)) return short;
  const stored = storedGreensShare(state, settings);
  return stored !== null && stored < settings.aheadShare;
}

// The share of the idle hands the council sends foraging.
function forageHands(config, idle) {
  return Math.floor(dietSettings(config).forageShare * Math.max(0, idle));
}

module.exports = { GROUPS, deficiencyEffects, dietOf, dietSettings, dietShares, forageHands, forageWanted, mixOf, needShort,
  sharesOf, storedGreensShare, updateDiet };
