'use strict';

// A learned foreign council (blueprint 9.1, M6): the actor of a PPO foreign policy, 64 inputs -> 64 -> 32 -> 8
// logits (tanh hidden layers), stored as JSON (`nodedwarves-foreign-policy`, its own format, never a Classic
// policy). The game picks the valid slot with the largest logit, ties to the lower slot; the trainer samples
// the same masked logits. A policy records the observation ABI hash and its own SHA-256, so a world founded
// with it reloads exactly that file (promoted policies are archived by hash). Pure inference, RNG-free.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { OBSERVATION_HASH, OBSERVATION_SIZE, candidateMask, observeHold } = require('./foreign_observation');
const { SLOTS } = require('./foreign_council');

const FORMAT = 'nodedwarves-foreign-policy';
const ROOT = path.resolve(__dirname, '..', '..', '..');

// SHA-256 of a policy's layers, observation and slots: the identity a world spec records.
function policyHash(policy) {
  const body = { format: policy.format, version: policy.version, observation: policy.observation, slots: policy.slots,
    layers: policy.layers };
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

// Check a parsed policy: format, observation ABI, layer shapes, finite weights; returns it with its hash.
function validatePolicy(policy) {
  if (!policy || policy.format !== FORMAT || policy.version !== 1) throw new Error('Not a foreign policy file.');
  if (policy.observation?.hash !== OBSERVATION_HASH || policy.observation?.size !== OBSERVATION_SIZE) {
    throw new Error('The foreign policy was trained on another observation layout.');
  }
  if (policy.slots !== SLOTS.length || !Array.isArray(policy.layers) || policy.layers.length < 1) {
    throw new Error('The foreign policy has an incompatible action shape.');
  }
  let inputs = OBSERVATION_SIZE;
  for (const [index, layer] of policy.layers.entries()) {
    const { weights, bias, activation } = layer;
    const last = index === policy.layers.length - 1;
    if (!Array.isArray(weights) || !weights.length || !Array.isArray(bias) || bias.length !== weights.length
        || !bias.every(Number.isFinite) || activation !== (last ? 'linear' : 'tanh')
        || !weights.every((row) => Array.isArray(row) && row.length === inputs && row.every(Number.isFinite))) {
      throw new Error('The foreign policy has invalid layer dimensions or weights.');
    }
    inputs = weights.length;
  }
  if (inputs !== SLOTS.length) throw new Error('The foreign policy has an incompatible action shape.');
  const sha256 = policyHash(policy);
  if (policy.sha256 && policy.sha256 !== sha256) throw new Error('The foreign policy file does not match its hash.');
  return { ...policy, sha256 };
}

function loadForeignPolicy(file) {
  return validatePolicy(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// The eight logits of an observation.
function policyLogits(policy, observation) {
  let values = observation;
  for (const { weights, bias, activation } of policy.layers) {
    values = weights.map((row, unit) => {
      let sum = bias[unit];
      for (let index = 0; index < row.length; index += 1) sum += row[index] * values[index];
      return activation === 'tanh' ? Math.tanh(sum) : sum;
    });
  }
  return values;
}

// The valid slot with the largest logit; ties go to the lower slot.
function maskedArgmax(logits, mask) {
  let best = -1;
  for (let slot = 0; slot < logits.length; slot += 1) {
    if (mask[slot] && (best < 0 || logits[slot] > logits[best])) best = slot;
  }
  if (best < 0) throw new Error('No valid foreign action: slot 0 must always be valid.');
  return best;
}

// A chooser for `world.foreignChoose`: the policy's slot for every hold.
function policyChooser(policy, world) {
  return (actorId, candidates, frame) => maskedArgmax(policyLogits(policy, observeHold(world, frame, actorId)),
    candidateMask(candidates));
}

// Where policies live: the promoted one and the archive by hash (`kingdoms.foreign`).
function foreignPaths(config) {
  const settings = config.kingdoms?.foreign || {};
  return {
    promoted: path.resolve(ROOT, settings.policyPath || 'models/kingdoms/foreign_best.json'),
    history: path.resolve(ROOT, settings.historyDir || 'models/kingdoms/history'),
  };
}

// The foreign policy a new world uses: null for the rules council (`kingdoms.foreign.policy` "rules"), else the
// promoted policy.
function foreignPolicyForNewWorld(config) {
  if ((config.kingdoms?.foreign?.policy || 'rules') === 'rules') return null;
  const { promoted } = foreignPaths(config);
  if (!fs.existsSync(promoted)) throw new Error('No promoted foreign policy: train and promote one, or use the rules.');
  return loadForeignPolicy(promoted);
}

// The policy a saved world was founded with, by hash: the promoted file if it matches, else the archive.
function foreignPolicyByHash(config, sha256) {
  const { promoted, history } = foreignPaths(config);
  for (const file of [promoted, path.join(history, `${sha256}.json`)]) {
    if (!fs.existsSync(file)) continue;
    const policy = loadForeignPolicy(file);
    if (policy.sha256 === sha256) return policy;
  }
  throw new Error(`The foreign policy ${sha256.slice(0, 12)} of this world is missing.`);
}

// Attach a policy to a world (or the rules when null): the chooser and the spec entry a save keeps.
function attachForeignPolicy(world, policy) {
  if (!policy) {
    delete world.foreignChoose;
    delete world.spec.foreign;
    return world;
  }
  world.foreignChoose = policyChooser(policy, world);
  world.spec.foreign = { kind: 'ppo', sha256: policy.sha256 };
  return world;
}

module.exports = {
  FORMAT, attachForeignPolicy, foreignPaths, foreignPolicyByHash, foreignPolicyForNewWorld, loadForeignPolicy,
  maskedArgmax, policyChooser, policyHash, policyLogits, validatePolicy,
};
