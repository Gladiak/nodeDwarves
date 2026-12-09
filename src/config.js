'use strict';

const fs = require('fs');
const path = require('path');

// Function: loadConfig.
function loadConfig(configPath) {
  const resolvedPath = configPath || path.join(__dirname, '..', 'config.json');
  return JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
}

// Whether `a.b.0.c` names a value the config holds (array items by index).
function hasConfigPath(config, dottedPath) {
  let node = config;
  for (const key of String(dottedPath).split('.')) {
    if (node === null || typeof node !== 'object' || !Object.prototype.hasOwnProperty.call(node, key)) return false;
    node = node[key];
  }
  return true;
}

// The paths of an override block (nested objects, dotted keys or both) the config does not hold. An object
// value is checked key by key; any other value (arrays included) replaces the config's value whole.
function unknownOverridePaths(config, overrides, prefix = '') {
  const unknown = [];
  for (const [key, value] of Object.entries(overrides || {})) {
    const fullPath = prefix ? `${prefix}.${key}` : key;
    if (!hasConfigPath(config, fullPath)) {
      unknown.push(fullPath);
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) unknown.push(...unknownOverridePaths(config, value, fullPath));
  }
  return unknown;
}

// Apply `path=value` sets (the value read as JSON, else kept as text) to a config in place. Every path must
// name a value config.json holds, so a misspelled `--set` fails instead of adding a key nothing reads.
function applyConfigSets(config, sets) {
  for (const entry of sets || []) {
    const text = String(entry);
    const index = text.indexOf('=');
    if (index <= 0) throw new Error(`a set is path=value, got ${text}`);
    const dottedPath = text.slice(0, index);
    if (!hasConfigPath(config, dottedPath)) throw new Error(`--set ${dottedPath}: not in config.json`);
    let value = text.slice(index + 1);
    try { value = JSON.parse(value); } catch (error) { /* keep the raw string */ }
    const keys = dottedPath.split('.');
    let node = config;
    for (const key of keys.slice(0, -1)) node = node[key];
    node[keys[keys.length - 1]] = value;
  }
  return config;
}

module.exports = { loadConfig, hasConfigPath, unknownOverridePaths, applyConfigSets };
