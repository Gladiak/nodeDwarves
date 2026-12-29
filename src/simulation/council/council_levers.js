'use strict';

// Council v2 levers (STRATEGY.md G1 council v2). The colony council sets
// the game v2 lever heads that no policy provides, every `ai.steward.decisionTicks`, with hand-written
// rules on the same signals the policy observes (observation v3): more providers when the slow real food supply
// falls short, a larger winter reserve before a poor year foretold, lighter hunting as wild routes thin,
// lighter logging as forests thin, prudent families during outbreaks, more sanitation when crowded or sick,
// research and ventures while food is safe. Decision chain: policy values first,
// council values fill the rest, engine defaults (u = 0.5) otherwise. RNG-free; the last decision lives in
// `state.councilLevers` for saves and reports.

const { birthsSettings } = require('../people/births');
const { buildV2Features } = require('../../ai/observation_v2');
const { leverValueFor } = require('./levers');
const { barnThin, reserveSettings } = require('./reserve');

const clamp01 = (value) => Math.min(1, Math.max(0, value));

// Lever values (u in [0, 1]) from the v3 signals; 0.5 keeps the config default of a lever. Castes are for life and
// births follow the real supply, so the lifelong choices read slow signals (E71): the three-year real food supply
// per future eater (`state.demography`), not the harvest-to-harvest swing of the one-year ledger.
function decideCouncilLevers(state, config) {
  const f = buildV2Features(state, config);
  const sufficiency = f.foodSufficiency * 2;
  const capacity = f.landCapacity * 3;
  const slow = state.demography && Number.isFinite(Number(state.demography.slowSupply)) ? f.slowFoodSupply * 2 : sufficiency;
  const levers = {};
  const reserve = reserveSettings(config);
  const thinBarn = (reserve.families.enabled || reserve.land.enabled) && barnThin(state, config, reserve);
  // Providers for life: more when the real supply per future eater is thin, never fewer than the default.
  levers.providers = slow < 1.05 ? 0.7 : slow > 1.5 ? 0.5 : 0.6;
  // Under the old birth rule births follow the real supply; the council only adds prudence during outbreaks.
  levers.family = f.outbreakActive || f.sickShare > 0.08 ? 0.35 : 0.5;
  // With births as families live them (`demography.births`) nothing follows the supply: the council preaches restraint
  // when the barn holds less than half a year, a poor harvest is foretold and the barn could not carry it (next
  // harvest under about 0.75 of normal), the land is taken, or sickness runs; with a full barn and land to clear it
  // lets families grow. The yearly supply is not read: a small colony sows what it eats, so its harvests hardly
  // exceed its need however much land lies free, and restraint for that kept colonies of twenty dwarves at twenty.
  if (birthsSettings(config).enabled) {
    const landTaken = f.freeFarmland < 0.1 && capacity < 1.15;
    const thin = f.storeYears < 0.5 || (f.climateOmen < 0.35 && f.storeYears < 0.9) || landTaken || f.outbreakActive;
    levers.family = thin ? 0 : f.storeYears > 0.9 ? 1 : 0.5;
    if (reserve.families.enabled && thinBarn) levers.family = Math.min(levers.family, reserve.families.lever);
  }
  // Droughts and harsh winters kill harvest economies: reserves always a little above the default, far more before a poor year.
  levers.winter = f.climateOmen < 0.5 ? 0.9 : f.climateOmen < 0.7 ? 0.75 : 0.6;
  levers.hunting = f.routeStock < 0.5 ? 0.2 : f.routeStock > 0.8 ? 0.55 : 0.4;
  levers.logging = f.forestNear < 0.6 ? 0.2 : f.forestNear < 0.8 ? 0.4 : 0.55;
  levers.research = slow < 1.1 ? 0.3 : 0.55;
  levers.health = f.outbreakActive || f.sickShare > 0.05 ? 0.85 : 0.6;
  levers.guards = (state.raid && state.raid.active) ? 0.65 : 0.5;
  levers.delvers = slow < 1 ? 0.35 : 0.5;
  levers.expansion = capacity < 1.15 && f.storeYears > 0.2 ? 0.7 : 0.4;
  // Ventures (ruins, Underrealm, camps) open only while food is safe and no outbreak runs (E70).
  levers.ventures = slow >= 1.1 && f.storeYears > 0.25 && !f.outbreakActive ? 0.7 : 0.4;
  // Land to break (STRUGGLE.md 5.2): the council follows custom, one and a half times what is eaten today. How much more a
  // growing colony should break, and when to stop, is left to a policy to learn.
  levers.land = 0.5;
  // With `reserve.land` a thin barn has it break land as for a poor year (`reserve.js`).
  if (reserve.land.enabled && thinBarn && reserve.land.poorYear > 0) {
    levers.land = leverValueFor(config, 'land', Number(config.agriculture.plan.coverage) / reserve.land.poorYear);
  }
  for (const key of Object.keys(levers)) levers[key] = clamp01(levers[key]);
  return levers;
}

// The action whose lever values reach `applyLevers`: policy values first, council values for the rest.
function withCouncilLevers(state, config, action) {
  const decisionTicks = Math.max(1, Math.floor(Number(config.ai.steward.decisionTicks ?? 20)));
  const record = state.councilLevers;
  if (!record || !Number.isFinite(record.decidedTick) || Number(state.tick || 0) - record.decidedTick >= decisionTicks) {
    state.councilLevers = { decidedTick: Number(state.tick || 0), values: decideCouncilLevers(state, config) };
  }
  const policy = action && action.levers && typeof action.levers === 'object' ? action.levers : {};
  return { ...(action || {}), levers: { ...state.councilLevers.values, ...policy } };
}

module.exports = { decideCouncilLevers, withCouncilLevers };
