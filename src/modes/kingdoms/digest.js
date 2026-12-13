'use strict';

const crypto = require('node:crypto');

const DIGEST_SCHEMA = 2;

// Canonical content encoding independent of V8's integer/double storage choices (the M0 baseline
// encoding): arrays, maps and sets keep their order, plain-object keys are sorted, shared references are
// numbered, -0, NaN and the infinities are spelled out.
function canonicalDigest(value) {
  const references = new Map();
  function encode(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'undefined') return ['undefined'];
    if (typeof item === 'bigint') return ['bigint', String(item)];
    if (typeof item === 'number') {
      if (Object.is(item, -0)) return ['number', '-0'];
      return Number.isFinite(item) ? item : ['number', String(item)];
    }
    if (typeof item !== 'object') throw new Error(`Unsupported ${typeof item} in the world digest.`);
    if (references.has(item)) return ['reference', references.get(item)];
    references.set(item, references.size);
    if (item instanceof Map) return ['map', Array.from(item, ([key, entry]) => [encode(key), encode(entry)])];
    if (item instanceof Set) return ['set', Array.from(item, encode)];
    if (item instanceof ArrayBuffer) return ['buffer', Buffer.from(item).toString('base64')];
    if (ArrayBuffer.isView(item)) return ['typedArray', item.constructor.name, Array.from(item, encode)];
    if (Array.isArray(item)) return ['array', item.length, Object.keys(item).map((key) => [key, encode(item[key])])];
    return ['object', Object.getPrototypeOf(item) === null, Object.keys(item).sort().map((key) => [key, encode(item[key])])];
  }
  return crypto.createHash('sha256').update(JSON.stringify(encode(value))).digest('hex');
}

// Gameplay projection of one colony: presentation caches, UI state, the storage id (the save slot's
// name, drawn at random) and the policy file's location on disk (schema 2) are left out, so two worlds
// founded from the same choice compare equal in any checkout.
function projectSession(session) {
  const { config, runtime, scenario, state, random, controller } = session;
  const { ui, renderState, ...simulation } = state;
  let policy = session.policy;
  if (policy) {
    const { path, ...weights } = policy;
    policy = weights;
  }
  return { config, runtime, scenario, simulation, random, controller, policy };
}

// Versioned digest of a world: clock, every colony (a realm world's neighbours by their numbers) and the regional
// books. `parts` gives one digest per hold and one for the market, to find the first divergence.
// A pooled world computes each colony's part in the worker that holds it (the same projection and encoding).
function worldDigest(world) {
  const parts = world.executor?.mode === 'workers'
    ? require('./executor').digestParts(world)
    : Object.fromEntries(world.kingdoms.map(({ id, session, neighbour, summary }) => [id,
      canonicalDigest(neighbour ? { neighbour, summary } : projectSession(session))]));
  parts.market = canonicalDigest(world.market || null);
  // A realm world's neighbours read the config they were founded with (world.realm.config).
  if (world.realm) parts.realm = canonicalDigest(world.realm);
  return { schema: DIGEST_SCHEMA, tick: world.tick, digest: canonicalDigest({ tick: world.tick, parts }), parts };
}

module.exports = { DIGEST_SCHEMA, canonicalDigest, projectSession, worldDigest };
