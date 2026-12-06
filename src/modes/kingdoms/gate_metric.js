'use strict';

// The World map gate metric (blueprint 11), read by `scripts/kingdoms/kingdoms_eval.js`. A hold scores 1 at a sampled
// tick when it is alive with at least `foodMonths` months of food and `waterMonths` months of water in store,
// else 0 (`kingdoms.evaluation.gate`). v2 (E172) asked for 3 and 3, the Colony Report's watch threshold; v3
// (E177) asks for 3 months of food and 2 of water: a large Classic colony keeps its water at the stockpile
// target (78 + 0.68 a dwarf), under 3 months of need, by design and with nobody thirsty, which was half of what
// v2 counted as lost (E176). v1 asked for one month of food and a water output at least the need, which healthy
// holds never reach (E172). Pure and RNG-free.

const { holdVitals, isHoldActive } = require('./hold');
const gateDefaults = require('../../../config.json').kingdoms.evaluation.gate;

// A complete gate rule (version 2 or 3 and positive months of food and water), returned as given; anything else
// throws, so a rule handed over whole (an evaluation job's) never scores 0 in silence for a missing threshold.
function checkGate(gate) {
  if (!gate || ![2, 3].includes(gate.version) || !(gate.foodMonths > 0) || !(gate.waterMonths > 0)) {
    throw new Error(`Invalid gate metric settings (version 2 or 3 with positive months): ${JSON.stringify(gate)}`);
  }
  return gate;
}

// Gate metric settings (version and the months of food and water in store a hold needs).
function gateSettings(config) {
  return checkGate({ ...gateDefaults, ...config?.kingdoms?.evaluation?.gate });
}

// The gate metric for one hold now: 1 when alive with `foodMonths` of food and `waterMonths` of water in store.
function gateScore(kingdom, gate = gateDefaults) {
  if (!isHoldActive(kingdom)) return 0;
  const vitals = holdVitals(kingdom);
  return vitals.foodMonths >= gate.foodMonths && vitals.waterMonths >= gate.waterMonths ? 1 : 0;
}

// The world's gate sample now: the mean of every founded hold's score.
function gateSample(world, gate = gateDefaults) {
  return world.kingdoms.reduce((sum, kingdom) => sum + gateScore(kingdom, gate), 0) / world.kingdoms.length;
}

module.exports = { checkGate, gateSample, gateScore, gateSettings };
