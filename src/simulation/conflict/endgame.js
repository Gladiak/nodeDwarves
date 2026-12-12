'use strict';

const { clamp } = require('../../utils');
const { createInitialState } = require('../../state');
const { finalizeCycleChronicle, carryChronicleAcrossCycle } = require('../narrative/chronicle');
const { carryWorldLegacyAcrossCycle } = require('../narrative/world_legacy');
const { restoreLegacyNemeses } = require('./epic_conflicts');
const { carryMythsAcrossCycle } = require('../culture/myths');
const { carryTemplePrestigeAcrossCycle } = require('../culture/temple');
const { carryWarriorCompanyAcrossCycle } = require('./warriors');
const { carryRefinementTracker } = require('../../telemetry/refinement');
const { lodeActive, lodeWorkedOut, lodeShare, surfaceVeinsDry } = require('../economy/lode');
const {
  emitEndgameArtifactCollectionCompleted,
  emitEndgameLodeSurfaceDry,
  emitEndgameLodeWorkedOut,
  emitEndgameCycleClosed,
  emitEndgameWarriorCompanyCarriedOver,
} = require('../narrative/endgame_events');

function getEndgameConfig(config) {
  return (config && config.endgame) || {};
}

function getTransitionConfig(endgame) {
  if (!endgame || typeof endgame !== 'object') {
    return {};
  }
  return endgame.transition || {};
}

function getEndgameMinTicks(endgame) {
  if (!endgame || typeof endgame !== 'object') {
    return 0;
  }
  if (Number.isFinite(endgame.minTicksAfterArtifacts)) {
    return Math.max(0, Number(endgame.minTicksAfterArtifacts));
  }
  return Math.max(0, Number(endgame.minStableTicks || 0));
}

function getCycleStats(state) {
  const stats = state && state.cycleStats ? state.cycleStats : null;
  return {
    count: Math.max(0, Number(stats && stats.count || 0)),
    lastTicks: Math.max(0, Number(stats && stats.lastTicks || 0)),
  };
}

function areAllArtifactsFound(config, state) {
  const ruinsConfig = (config && config.ruins) || {};
  if (ruinsConfig.enabled === false) {
    return false;
  }
  const pool = (ruinsConfig.artifacts && ruinsConfig.artifacts.pool) || {};
  const entries = Object.keys(pool);
  if (entries.length === 0) {
    return true;
  }
  const ruinsState = state && state.ruins ? state.ruins : null;
  if (!ruinsState) {
    return false;
  }
  const found = ruinsState.artifactsFound || {};
  for (const id of entries) {
    if (!found[id]) {
      return false;
    }
  }
  return true;
}

function ensureArtifactsCompletionTick(state, config) {
  if (!state) {
    return 0;
  }
  const existing = state.endgameArtifactsTick;
  if (Number.isFinite(existing) && existing >= 0) {
    return existing;
  }
  const now = Math.max(0, Number(state.tick || 0));
  state.endgameArtifactsTick = now;
  const pool = (config && config.ruins && config.ruins.artifacts && config.ruins.artifacts.pool) || {};
  emitEndgameArtifactCollectionCompleted(state, config, {
    artifactCount: Object.keys(pool).length,
  });
  return now;
}

function clearArtifactsCompletionTick(state) {
  if (!state) {
    return;
  }
  state.endgameArtifactsTick = null;
}

function buildRandomSeed() {
  return Math.floor(Math.random() * 2147483647);
}

function buildResetConfig(config) {
  const endgame = getEndgameConfig(config);
  const transition = getTransitionConfig(endgame);
  const resetPopulation = Math.max(0, Math.floor(Number(endgame.resetPopulation || 0)));
  let configOverride = resetPopulation > 0
    ? {
      ...config,
      dwarves: {
        ...(config.dwarves || {}),
        count: resetPopulation,
      },
    }
    : config;

  const randomizeSeed = transition.randomizeSeed !== false;
  if (randomizeSeed) {
    const display = { ...(configOverride.display || {}) };
    const terrain = { ...(display.terrain || {}) };
    terrain.seed = buildRandomSeed();
    display.terrain = terrain;
    configOverride = { ...configOverride, display };
  }

  return configOverride;
}

function computeEndgameDifficultyMultiplier(state, config) {
  const endgame = getEndgameConfig(config);
  const difficulty = endgame.difficulty || {};
  if (difficulty.enabled === false) {
    return 1;
  }
  const perCycle = Math.max(0, Number(difficulty.perCycle || 0));
  if (perCycle <= 0) {
    return 1;
  }
  const maxMultiplier = Math.max(1, Number(difficulty.maxMultiplier || 1));
  const count = getCycleStats(state).count;
  return clamp(1 + count * perCycle, 1, maxMultiplier);
}

function updateEndgameDifficulty(state, config) {
  const multiplier = computeEndgameDifficultyMultiplier(state, config);
  if (state) {
    state.endgameDifficulty = multiplier;
  }
  return multiplier;
}

// The lode's notice that the surface veins ran dry, once an Age (the tick kept in the lode's books as
// `surfaceDryTick`, which a new Age starts afresh). The lode worked out is told by the reset, in the new Age's log.
function announceLode(state, config) {
  const lode = state && state.lode;
  if (!lode) return;
  if (!Number.isFinite(lode.surfaceDryTick) && surfaceVeinsDry(state, config)) {
    lode.surfaceDryTick = Math.max(0, Number(state.tick || 0));
    emitEndgameLodeSurfaceDry(state, config, { mined: Number(lode.bySource && lode.bySource.surface || 0) });
  }
}

function shouldTriggerEndgameReset(state, config) {
  const endgame = getEndgameConfig(config);
  if (endgame.enabled === false) {
    return false;
  }
  // `endgame.trigger` "lode" (LODE.md): the Age ends once the mountain's lode is worked out to its end share.
  if (lodeActive(config)) {
    announceLode(state, config);
    return lodeWorkedOut(state, config);
  }
  if (!areAllArtifactsFound(config, state)) {
    clearArtifactsCompletionTick(state);
    return false;
  }
  const completionTick = ensureArtifactsCompletionTick(state, config);
  const minTicks = getEndgameMinTicks(endgame);
  if (minTicks <= 0) {
    return true;
  }
  return Number(state.tick || 0) - completionTick >= minTicks;
}

function resetStateInPlace(state, nextState) {
  for (const key of Object.keys(state)) {
    delete state[key];
  }
  Object.assign(state, nextState);
}

function runEndgameReset(state, config, runtime, options = {}) {
  const stats = getCycleStats(state);
  const completedTicks = Math.max(0, Number(state && state.tick || 0));
  const foundArtifacts = state && state.ruins && state.ruins.artifactsFound
    ? Object.values(state.ruins.artifactsFound).filter(Boolean).length
    : 0;
  const workedOut = lodeActive(config) && state && state.lode
    ? { extracted: Number(state.lode.extracted || 0), share: lodeShare(state) } : null;
  const configOverride = buildResetConfig(config);
  const completedChronicle = finalizeCycleChronicle(state, config, { completedTicks });
  const nextState = createInitialState(configOverride, runtime);
  carryRefinementTracker(state, nextState);
  carryMythsAcrossCycle(state, nextState, config);
  carryTemplePrestigeAcrossCycle(state, nextState, config);
  const warriorCarryover = carryWarriorCompanyAcrossCycle(state, nextState, config);
  nextState.cycleStats = {
    count: stats.count + 1,
    lastTicks: completedTicks,
  };
  carryChronicleAcrossCycle(state, nextState, config, completedChronicle);
  const legacySummary = carryWorldLegacyAcrossCycle(
    state,
    nextState,
    config,
    completedChronicle,
  );
  restoreLegacyNemeses(nextState, config);
  nextState.lastDeathTick = 0;
  nextState.endgameArtifactsTick = null;
  updateEndgameDifficulty(nextState, config);
  resetStateInPlace(state, nextState);
  if (options && options.preserveUi && typeof options.preserveUi === 'object') {
    state.ui = state.ui || {};
    for (const [key, value] of Object.entries(options.preserveUi)) {
      state.ui[key] = key === 'transition' && value && typeof value === 'object'
        ? { ...value, chronicleSummary: completedChronicle.summary, legacySummary }
        : value;
    }
  }
  if (workedOut) emitEndgameLodeWorkedOut(state, config, workedOut);
  const cycleEvent = emitEndgameCycleClosed(state, config, {
    sourceCycle: stats.count,
    completedCycles: stats.count + 1,
    completedTicks,
    artifactCount: foundArtifacts,
  });
  const carryoverEvent = emitEndgameWarriorCompanyCarriedOver(
    state,
    config,
    warriorCarryover,
  );
  return { cycleEvent, carryoverEvent, warriorCarryover, completedChronicle, legacySummary };
}

function maybeHandleEndgameReset(state, config, runtime) {
  if (!shouldTriggerEndgameReset(state, config)) {
    return false;
  }
  runEndgameReset(state, config, runtime);
  return true;
}

module.exports = {
  computeEndgameDifficultyMultiplier,
  updateEndgameDifficulty,
  areAllArtifactsFound,
  ensureArtifactsCompletionTick,
  shouldTriggerEndgameReset,
  runEndgameReset,
  maybeHandleEndgameReset,
};
