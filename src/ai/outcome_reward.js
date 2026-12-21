'use strict';

// Compact outcome-tied reward (redesign R1, drawdown added in T5). Seven explainable terms, all read from simulation state:
//   population  + weight x population / populationScale        (sustained colony size, every step)
//   deaths      - weight x avoidable deaths this step         (starvation, raids, deep raids, ruins,
//                                                               hunts, Warrior League, disease, guild
//                                                               missions; not old age)
//   distress    - weight x share of dwarves with hunger or thirst >= distressThreshold
//   reserves    + weight x min over food/water of stock / (reservePerCapita x population), capped at 1
//   progress    + depthWeight per Underrealm depth unlocked, prestigeWeight x prestige gained
//   drawdown    - weight x (population peak of the cycle - population) / populationScale, every step:
//                 a bust after a boom costs (STRATEGY.md E46)
//   extinction  - weight once, when the last dwarf dies (large: losing the colony must outweigh the
//                 population area a boom earned before it, E46)
//   lode        + weight x share of the way to the Age's end worked out this step (the lode Age end, E239:
//                 the ore booked against the reserve's end share; an Age ending in the step counts its rest)
//   ageEnd      + weight once per Age ended (the lode worked out, E239)
// Weights live in `ai.reward`. Pure functions: no RNG, no state writes. Used by ai_server.js.

const { getPopulationPeak } = require('../simulation/people/population');
const { lodeView } = require('../simulation/economy/lode');

const AVOIDABLE_CAUSES = ['starvation', 'raid', 'deepRaid', 'ruins', 'hunt', 'warriorLeague', 'disease', 'guild', 'drowning', 'trade', 'fire'];

const DEFAULTS = {
  population: 1,
  populationScale: 100,
  // E73 (decided with the user: every life is to be preserved): an avoidable death costs more than a new life
  // can ever earn in the population term, so a boom cannot offset deaths.
  deaths: 10,
  distress: 1,
  distressThreshold: 0.6,
  reserves: 0.3,
  reservePerCapita: 2,
  depth: 20,
  prestige: 0.2,
  drawdown: 1,
  extinction: 2000,
  lode: 0,
  ageEnd: 0,
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

// Resolve reward weights from `ai.reward`, falling back to documented defaults.
function getOutcomeRewardSettings(config) {
  const raw = (config && config.ai && config.ai.reward) || {};
  const settings = {};
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = Number(raw[key]);
    settings[key] = Number.isFinite(value) ? value : fallback;
  }
  settings.populationScale = Math.max(1, settings.populationScale);
  settings.reservePerCapita = Math.max(0, settings.reservePerCapita);
  return settings;
}

// Read the cumulative signals the reward compares between two steps.
function computeOutcomeSignals(state, config) {
  const settings = getOutcomeRewardSettings(config);
  const dwarves = Array.isArray(state && state.dwarves) ? state.dwarves : [];
  const population = dwarves.length;
  let distressed = 0;
  for (const dwarf of dwarves) {
    const needs = dwarf.needs || {};
    if (num(needs.hunger) >= settings.distressThreshold || num(needs.thirst) >= settings.distressThreshold) {
      distressed += 1;
    }
  }
  const avoidableDeaths = avoidableDeathCount(state && state.deathsByCause);
  const stockpile = (state && state.stockpile) || {};
  let reserve = 1;
  if (settings.reservePerCapita > 0 && population > 0) {
    const need = settings.reservePerCapita * population;
    // Game v2 preservation (E70): provisions are food in store.
    const food = num(stockpile.food) + num(stockpile.provisions);
    reserve = Math.min(clamp(food / need, 0, 1), clamp(num(stockpile.water) / need, 0, 1));
  }
  return {
    population,
    peak: getPopulationPeak(state),
    distressShare: population > 0 ? distressed / population : 0,
    avoidableDeaths,
    reserve,
    depth: Math.max(0, Math.floor(num(state && state.underrealm && state.underrealm.maxUnlockedDepth))),
    prestige: Math.max(0, num(state && state.prestige && state.prestige.total)),
    // The lode Age end (E239): Ages ended so far and the share of the way to this Age's end worked out.
    cycle: Math.max(0, Math.floor(num(state && state.cycleStats && state.cycleStats.count))),
    lodeProgress: lodeProgressOf(state, config),
  };
}

// Share of the way to the Age's end worked out (0 when the lode does not end the Age).
function lodeProgressOf(state, config) {
  const view = state ? lodeView(state, config) : null;
  return view ? clamp(num(view.progress), 0, 1) : 0;
}

// The lode's progress over one step: within an Age the share gained; across Age ends the rest of the old Age's way
// (each ended Age counts in full) plus the new Age's progress, so nothing is lost or counted twice at a reset.
function lodeGain(previous, current) {
  const ended = Math.max(0, num(current.cycle) - num(previous.cycle));
  if (ended > 0) return Math.max(0, ended - num(previous.lodeProgress) + num(current.lodeProgress));
  return Math.max(0, num(current.lodeProgress) - num(previous.lodeProgress));
}

// Avoidable deaths in a deaths-by-cause record (one cycle's counters).
function avoidableDeathCount(causes) {
  const record = causes || {};
  return AVOIDABLE_CAUSES.reduce((sum, cause) => sum + Math.max(0, num(record[cause])), 0);
}

// Previous-step signals re-based for a step in which cycles ended (E83): `endedCycleDeaths` is the final
// avoidable-death count of each cycle that closed since the previous step (summed), so the deaths term
// charges the old cycle's deaths after the previous step plus the new cycle's deaths, none lost at the reset.
function rebaseForEndedCycles(previous, endedCycleDeaths) {
  if (!previous || !(endedCycleDeaths > 0)) return previous;
  return { ...previous, avoidableDeaths: previous.avoidableDeaths - endedCycleDeaths };
}

// Positive progress since the previous step; counters that reset (new cycle) count from zero.
function counterDelta(current, previous) {
  if (current >= previous) return current - previous;
  return current;
}

// Reward for one decision step plus a per-term breakdown for diagnostics.
function computeOutcomeReward(previous, current, config) {
  const settings = getOutcomeRewardSettings(config);
  const prev = previous || current;
  const terms = {
    population: settings.population * (current.population / settings.populationScale),
    deaths: -settings.deaths * counterDelta(current.avoidableDeaths, prev.avoidableDeaths),
    distress: -settings.distress * current.distressShare,
    reserves: current.population > 0 ? settings.reserves * current.reserve : 0,
    progress: settings.depth * counterDelta(current.depth, prev.depth)
      + settings.prestige * counterDelta(current.prestige, prev.prestige),
    drawdown: current.peak > current.population
      ? -settings.drawdown * (num(current.peak) - current.population) / settings.populationScale : 0,
    extinction: current.population === 0 && prev.population > 0 ? -settings.extinction : 0,
    lode: settings.lode ? settings.lode * lodeGain(prev, current) : 0,
    ageEnd: settings.ageEnd ? settings.ageEnd * Math.max(0, num(current.cycle) - num(prev.cycle)) : 0,
  };
  const total = Object.values(terms).reduce((sum, value) => sum + value, 0);
  return { total, terms };
}

module.exports = {
  AVOIDABLE_CAUSES,
  avoidableDeathCount,
  rebaseForEndedCycles,
  getOutcomeRewardSettings,
  computeOutcomeSignals,
  computeOutcomeReward,
  lodeGain,
};
