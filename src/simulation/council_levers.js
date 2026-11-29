'use strict';

// Council v2 levers (STRATEGY.md G1 council v2). With `ai.steward.levers.enabled`, the colony council sets
// the game v2 lever heads that no policy provides, every `ai.steward.decisionTicks`, with hand-written
// rules on the same signals the policy observes (observation v3): more providers when food production
// falls short, a larger winter reserve before a poor year foretold, lighter hunting as wild routes thin,
// lighter logging as forests thin, prudent families during outbreaks or when the land is full, more
// sanitation when crowded or sick, research while food is safe, ventures only while food is safe. Decision chain: policy values first,
// council values fill the rest, engine defaults (u = 0.5) otherwise. RNG-free; the last decision lives in
// `state.councilLevers` for saves and reports.

const { buildV2Features } = require('../ai/observation_v2');

const clamp01 = (value) => Math.min(1, Math.max(0, value));

function councilLeversEnabled(config) {
  const raw = config && config.ai && config.ai.steward && config.ai.steward.levers;
  return Boolean(raw && raw.enabled === true);
}

// Lever values (u in [0, 1]) from the v3 signals; 0.5 keeps the config default of a lever.
function decideCouncilLevers(state, config) {
  const f = buildV2Features(state, config);
  const sufficiency = f.foodSufficiency * 2;
  const capacity = f.landCapacity * 3;
  const levers = {};
  levers.providers = sufficiency < 1 ? 0.75 : sufficiency > 1.4 ? 0.4 : 0.55;
  // Prudence only during outbreaks: stopping births where land is short let colonies age out (E68).
  levers.family = f.outbreakActive || f.sickShare > 0.08 ? 0.35 : capacity > 1.8 && f.storeYears > 0.3 ? 0.6 : 0.5;
  levers.winter = f.climateOmen < 0.5 ? 0.8 : f.climateOmen > 0.7 ? 0.4 : 0.55;
  levers.hunting = f.routeStock < 0.5 ? 0.2 : f.routeStock > 0.8 ? 0.55 : 0.4;
  levers.logging = f.forestNear < 0.6 ? 0.2 : f.forestNear < 0.8 ? 0.4 : 0.55;
  levers.research = sufficiency < 1 ? 0.25 : 0.55;
  levers.health = f.outbreakActive || f.sickShare > 0.05 ? 0.85 : 0.55;
  levers.guards = (state.raid && state.raid.active) ? 0.65 : 0.45;
  levers.delvers = sufficiency < 1 ? 0.3 : 0.5;
  levers.expansion = capacity < 1.15 && f.storeYears > 0.2 ? 0.7 : 0.4;
  // Ventures (ruins, Underrealm, camps) open only while food is safe and no outbreak runs (E70).
  levers.ventures = sufficiency >= 1.1 && f.storeYears > 0.25 && !f.outbreakActive ? 0.7 : 0.4;
  for (const key of Object.keys(levers)) levers[key] = clamp01(levers[key]);
  return levers;
}

// The action whose lever values reach `applyLevers`: policy values first, council values for the rest.
function withCouncilLevers(state, config, action) {
  if (!councilLeversEnabled(config)) return action;
  const decisionTicks = Math.max(1, Math.floor(Number(config.ai.steward.decisionTicks ?? 20)));
  const record = state.councilLevers;
  if (!record || !Number.isFinite(record.decidedTick) || Number(state.tick || 0) - record.decidedTick >= decisionTicks) {
    state.councilLevers = { decidedTick: Number(state.tick || 0), values: decideCouncilLevers(state, config) };
  }
  const policy = action && action.levers && typeof action.levers === 'object' ? action.levers : {};
  return { ...(action || {}), levers: { ...state.councilLevers.values, ...policy } };
}

module.exports = { councilLeversEnabled, decideCouncilLevers, withCouncilLevers };
