'use strict';

// Per-subsystem random streams (STRATEGY.md G1 V0a). With `simulation.randomStreams.enabled`, every
// system of a tick draws from its own stream, reseeded each tick from (game seed, system name, tick):
// a different decision in one system (jobs, levers) no longer reshuffles the raids, weather, births or
// events of the following ticks, so paired evaluations get common random numbers (D14) and new
// systems stay isolated from each other. The draw sites keep calling Math.random: `inStream` points it
// at the named stream for the duration of one synchronous call, and draws outside any named system
// within a tick come from the `misc` stream. Only the game seed is saved (`state.randomStreams`);
// streams hold no cursor across ticks, so a resumed game draws exactly what an uninterrupted one does.
// Disabled (default until the v2 release), Math.random is left untouched: the game is bit-identical.

const STREAMS_VERSION = 1;

let active = null;
const nameHashes = new Map();

// FNV-1a 32-bit hash of a stream name (memoized; names are a small fixed set).
function hashName(name) {
  let hash = nameHashes.get(name);
  if (hash !== undefined) {
    return hash;
  }
  hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  nameHashes.set(name, hash);
  return hash;
}

// 32-bit avalanche mix of two words (murmur3 finalizer on a ^ rotated b).
function mix(a, b) {
  let h = (a ^ Math.imul(b >>> 0, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

// mulberry32 generator over one seed word.
function generator(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = Math.imul(x ^ (x >>> 15), x | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function streamsEnabled(config) {
  const raw = config && config.simulation && config.simulation.randomStreams;
  return Boolean(raw && raw.enabled === true);
}

// Create the saved stream seed on first use: one draw from the caller's generator, so a seeded
// driver (probe, fingerprint, session) still decides the whole game.
function ensureRandomStreams(state) {
  const current = state.randomStreams;
  if (current && current.version === STREAMS_VERSION && Number.isInteger(current.seed)) {
    return current;
  }
  state.randomStreams = { version: STREAMS_VERSION, seed: Math.floor(Math.random() * 4294967296) >>> 0 };
  return state.randomStreams;
}

function streamFor(name) {
  let draw = active.streams.get(name);
  if (!draw) {
    draw = generator(mix(mix(active.seed, hashName(name)), active.tick));
    active.streams.set(name, draw);
  }
  return draw;
}

// Open the streams of one tick (`tick` = the tick being computed); returns a closer for `finally`.
function beginRandomTick(state, config, tick) {
  if (!streamsEnabled(config) || !state || active) {
    return () => {};
  }
  const { seed } = ensureRandomStreams(state);
  const previous = Math.random;
  active = { seed, tick: Number(tick) >>> 0, streams: new Map() };
  Math.random = streamFor('misc');
  return () => {
    Math.random = previous;
    active = null;
  };
}

// Run `fn` with Math.random drawing from the named stream (a no-op scope when streams are off).
function inStream(name, fn) {
  if (!active) {
    return fn();
  }
  const previous = Math.random;
  Math.random = streamFor(name);
  try {
    return fn();
  } finally {
    Math.random = previous;
  }
}

module.exports = { beginRandomTick, inStream, streamsEnabled };
