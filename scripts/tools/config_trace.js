'use strict';

// Config read tracer for the config audit (STRATEGY.md step R). Preload it with
//   NODE_OPTIONS="-r /abs/path/scripts/config_trace.js" CONFIG_TRACE_OUT=/abs/file.jsonl
// Every object parsed from config.json (required, loaded or JSON-cloned) is wrapped in a read-only
// recording Proxy; on exit the process appends the set of config paths it read to CONFIG_TRACE_OUT.
// Array indices are recorded as [*]. Reads made by JSON.stringify (hashing, saves) are ignored.
// Measurement only: values and identities seen by the game are unchanged.

const fs = require('fs');
const path = require('path');
const Module = require('module');

const OUT = process.env.CONFIG_TRACE_OUT;
const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const read = new Set();
// Keys probed by runtimes and libraries on any object, never config reads.
const IGNORED_MISSING = new Set(['then', 'toJSON', 'inspect', 'asymmetricMatch', '$$typeof', 'nodeType', 'length']);
const proxies = new WeakMap();
const targets = new WeakMap();
let suspended = 0;

// Heuristic used for JSON clones: a full NodeDwarves config has these top-level sections.
function looksLikeConfig(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && 'resources' in value && 'structures' in value && 'ai' in value && 'population' in value;
}

function childPath(base, key, isArray) {
  if (isArray && /^\d+$/.test(key)) return `${base}[*]`;
  return base ? `${base}.${key}` : key;
}

function wrap(value, base) {
  if (!value || typeof value !== 'object') return value;
  if (targets.has(value)) return value;
  const cached = proxies.get(value);
  if (cached) return cached;
  const isArray = Array.isArray(value);
  const proxy = new Proxy(value, {
    get(target, key, receiver) {
      const result = Reflect.get(target, key, receiver);
      if (typeof key !== 'string' || suspended > 0) return result;
      if (!Object.prototype.hasOwnProperty.call(target, key)) {
        // A read of a key config.json does not hold: the value the game uses lives only in the code (a
        // fallback) or the key is misspelled. Recorded as `?path` for scripts/tools/config_missing.js.
        if (!isArray && !(key in target) && !IGNORED_MISSING.has(key)) read.add(`?${childPath(base, key, isArray)}`);
        return result;
      }
      const p = childPath(base, key, isArray);
      read.add(p);
      const descriptor = Object.getOwnPropertyDescriptor(target, key);
      if (descriptor && descriptor.configurable === false && descriptor.writable === false) {
        read.add(`${p}.**`);
        return result;
      }
      return wrap(result, p);
    },
  });
  proxies.set(value, proxy);
  targets.set(proxy, value);
  return proxy;
}

// Unwrap a proxy for native APIs that cannot handle proxies (structuredClone).
function unwrap(value) {
  return targets.get(value) || value;
}

// Install the hooks (once): JSON.parse, structuredClone, v8.serialize, worker messages and the .json loader.
let installed = false;
function install() {
  if (installed) return;
  installed = true;
  const originalStringify = JSON.stringify;
  JSON.stringify = function stringify(...args) {
    suspended += 1;
    try { return originalStringify.apply(this, args); } finally { suspended -= 1; }
  };
  const originalParse = JSON.parse;
  JSON.parse = function parse(...args) {
    const result = originalParse.apply(this, args);
    return looksLikeConfig(result) ? wrap(result, '') : result;
  };
  // Native cloners (structuredClone, v8.serialize, worker messages) reject proxies: swap every proxy stored
  // in the graph for its target in place, run the native call, then put the proxies back.
  const withRawGraph = (value, call) => {
    const swapped = [];
    const seen = new Set();
    const visit = (node) => {
      const raw = unwrap(node);
      if (!raw || typeof raw !== 'object' || seen.has(raw)) return;
      seen.add(raw);
      if (raw instanceof Map) { raw.forEach((entry) => visit(entry)); return; }
      if (raw instanceof Set) { raw.forEach((entry) => visit(entry)); return; }
      if (ArrayBuffer.isView(raw) || raw instanceof ArrayBuffer) return;
      for (const key of Object.keys(raw)) {
        const child = raw[key];
        if (child && typeof child === 'object' && targets.has(child)) {
          const descriptor = Object.getOwnPropertyDescriptor(raw, key);
          if (descriptor && descriptor.writable) {
            swapped.push([raw, key, child]);
            raw[key] = targets.get(child);
          }
        }
        visit(raw[key]);
      }
    };
    suspended += 1;
    try {
      visit(value);
      return call(unwrap(value));
    } finally {
      for (const [owner, key, proxy] of swapped) owner[key] = proxy;
      suspended -= 1;
    }
  };
  if (typeof globalThis.structuredClone === 'function') {
    const originalClone = globalThis.structuredClone;
    globalThis.structuredClone = function clone(value, options) {
      const result = withRawGraph(value, (raw) => originalClone(raw, options));
      return looksLikeConfig(result) ? wrap(result, '') : result;
    };
  }
  const v8 = require('v8');
  const originalSerialize = v8.serialize;
  v8.serialize = function serialize(value) {
    return withRawGraph(value, (raw) => originalSerialize.call(this, raw));
  };
  const workerThreads = require('worker_threads');
  for (const owner of [workerThreads.MessagePort && workerThreads.MessagePort.prototype, workerThreads.Worker && workerThreads.Worker.prototype]) {
    if (!owner || typeof owner.postMessage !== 'function') continue;
    const originalPost = owner.postMessage;
    owner.postMessage = function postMessage(value, transfer) {
      return withRawGraph(value, (raw) => originalPost.call(this, raw, transfer));
    };
  }
  const originalJsonLoader = Module._extensions['.json'];
  Module._extensions['.json'] = function loadJson(module, filename) {
    originalJsonLoader(module, filename);
    if (path.resolve(filename) === CONFIG_FILE || looksLikeConfig(module.exports)) {
      module.exports = wrap(module.exports, '');
    }
  };
}

// The config paths read since the last call (`?path` for keys config.json lacks), then forgotten.
function takeReads() {
  const result = new Set(read);
  read.clear();
  return result;
}

// Preload mode (NODE_OPTIONS=-r): append the read set to CONFIG_TRACE_OUT when the process exits.
function flush() {
  if (!OUT || read.size === 0) return;
  try {
    fs.appendFileSync(OUT, `${JSON.stringify([...read])}\n`);
  } catch (error) {
    // Measurement must never break the traced program.
  }
  read.clear();
}

if (OUT) {
  install();
  process.on('exit', flush);
}

module.exports = { install, takeReads, flush };
