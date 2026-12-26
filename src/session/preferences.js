'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { applyGlyphSet, refreshGlyphs } = require('./glyph_set');

// Player preferences may only touch presentation and save settings, never gameplay.
const ALLOWED_PREFIXES = ['display.', 'persistence.', 'startup.'];
const PATH_PATTERN = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
const UNSAFE_PARTS = ['__proto__', 'constructor', 'prototype'];

// Read an existing leaf without prototype traversal; undefined when the path is unknown.
function readLeaf(root, key) {
  let value = root;
  for (const part of key.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

// Validate the configured option list: known leaf paths under the allowed prefixes, typed choices.
function getMenuOptions(config) {
  const raw = Array.isArray(config && config.startup && config.startup.options) ? config.startup.options : [];
  const options = [];
  for (const entry of raw) {
    const key = String(entry && entry.path || '');
    if (!PATH_PATTERN.test(key) || key.split('.').some((part) => UNSAFE_PARTS.includes(part))) continue;
    if (!ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    const current = readLeaf(config, key);
    if (current === undefined || (current !== null && typeof current === 'object')) continue;
    const choices = (Array.isArray(entry.choices) ? entry.choices : [])
      .filter((choice) => choice && ['string', 'number', 'boolean'].includes(typeof choice.value))
      .map((choice) => ({ label: String(choice.label ?? choice.value), value: choice.value }));
    if (choices.length < 2) continue;
    options.push({ id: String(entry.id || key), label: String(entry.label || key), path: key,
      detail: String(entry.detail || ''), choices });
  }
  return options;
}

// Resolve the preferences file next to the saves; null when saving is disabled.
function getPreferencesPath(config, saveSettings) {
  if (!saveSettings || !saveSettings.enabled) return null;
  const name = path.basename(String(config && config.persistence && config.persistence.preferences_file || 'preferences.json'));
  return path.join(saveSettings.directory, name);
}

// Read stored values tolerantly: a missing or damaged file means defaults.
function readPreferences(filePath) {
  if (!filePath) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed.values === 'object' && !Array.isArray(parsed.values) ? { ...parsed.values } : {};
  } catch (_) {
    return {};
  }
}

// Replace the preferences file atomically so a crash never leaves a half-written file.
function writePreferences(filePath, values) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ format: 'nodedwarves-preferences', version: 1, values }, null, 2) + '\n',
      { mode: 0o600 });
    fs.renameSync(temporary, filePath);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

// Write stored choices into target in place; only listed options whose value is a valid choice apply.
function applyPreferences(target, values, options, prefixes = ALLOWED_PREFIXES) {
  for (const option of options) {
    if (!prefixes.some((prefix) => option.path.startsWith(prefix))) continue;
    if (!Object.hasOwn(values || {}, option.id)) continue;
    const value = values[option.id];
    if (!option.choices.some((choice) => choice.value === value)) continue;
    const parts = option.path.split('.');
    const last = parts.pop();
    const parent = readLeafParent(target, parts);
    if (parent && Object.hasOwn(parent, last)) parent[last] = value;
  }
  return target;
}

// Walk to the object holding a leaf, without creating missing branches.
function readLeafParent(root, parts) {
  let value = root;
  for (const part of parts) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return null;
    value = value[part];
  }
  return value && typeof value === 'object' ? value : null;
}

// Presentation sections of a colony's display config: palettes and map effects only (never grid size, inset
// size or terrain, which shape the world). A loaded colony takes them from the current config, so a theme or
// colour change reaches old saves; the Options choices are applied on top (displayChoices).
const PRESENTATION_KEYS = ['themes', 'colors', 'colorblind', 'day_night', 'weather_effects', 'ruins', 'trails', 'underrealm_view', 'cartography', 'disasters_view', 'hardship_view'];

// Replace a loaded colony's presentation sections with the current config's, in place, its map glyph
// table (`symbols`) and every terrain glyph a glyph set touches (`display.glyph_sets`), so a glyph change (the other
// characters' hollow face, the extended glyphs of E254) reaches old saves too; the player's glyph set applies after.
function refreshPresentation(target, current) {
  const display = target && target.display;
  const source = current && current.display;
  if (!display || !source) return target;
  for (const key of PRESENTATION_KEYS) {
    if (source[key] && typeof source[key] === 'object') display[key] = structuredClone(source[key]);
  }
  if (current.symbols && typeof current.symbols === 'object') target.symbols = structuredClone(current.symbols);
  if (source.glyph_sets && typeof source.glyph_sets === 'object') display.glyph_sets = structuredClone(source.glyph_sets);
  if (!Object.hasOwn(display, 'glyph_set') && typeof source.glyph_set === 'string') display.glyph_set = source.glyph_set;
  refreshGlyphs(target, current);
  return target;
}

// The player's current display choices: stored preferences, else the value of the given (default) config.
// A loaded colony takes these, so its look follows the Options screen and new defaults such as a theme.
function displayChoices(config, values) {
  const choices = {};
  for (const option of getMenuOptions(config)) {
    if (!option.path.startsWith('display.')) continue;
    const parts = option.path.split('.');
    const last = parts.pop();
    const parent = readLeafParent(config, parts);
    if (parent && Object.hasOwn(parent, last)) choices[option.id] = parent[last];
  }
  return { ...choices, ...(values || {}) };
}

// Return a configuration copy with the player's stored preferences applied (the chosen map glyph set included).
function withPreferences(config, values) {
  return applyGlyphSet(applyPreferences(structuredClone(config), values, getMenuOptions(config)));
}

module.exports = {
  getMenuOptions, getPreferencesPath, readPreferences, writePreferences, applyPreferences, withPreferences, displayChoices,
  refreshPresentation, PRESENTATION_KEYS,
};
