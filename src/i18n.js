'use strict';

const fs = require('fs');
const path = require('path');

// Interface translations (presentation only): every player-facing string of the menus and panels is looked up
// by key in `locales/<language>/<namespace>.json`, the namespace being the file name ("menu.json" holds the
// keys "menu.*"). English is the source language and the fallback for any missing key; config-driven labels
// (options, scenarios, difficulty tiers) stay English in config.json and are looked up with that English text as
// their fallback. The language is `display.language`, an Options choice. Never read by the simulation, saves,
// training or exports: changing the language changes what is drawn and nothing else.

const LOCALES_DIR = path.join(__dirname, '..', 'locales');
const SOURCE_LANGUAGE = 'en';
const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;
const tables = new Map();

// Flatten a nested locale object into dotted keys ("menu" + { main: { title } } -> "menu.main.title").
function flatten(prefix, value, out) {
  if (typeof value === 'string') {
    out[prefix] = value;
    return out;
  }
  if (!value || typeof value !== 'object') return out;
  // Arrays flatten by index ("calendar.ordinals.0").
  for (const [key, child] of Object.entries(value)) flatten(prefix ? `${prefix}.${key}` : key, child, out);
  return out;
}

let installed = null;

// The installed languages: one folder per language under locales/ (read once).
function availableLanguages() {
  if (installed) return installed.slice();
  try {
    installed = fs.readdirSync(LOCALES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[a-z]{2}$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (_) {
    installed = [SOURCE_LANGUAGE];
  }
  return installed.slice();
}

// Load (once) every namespace file of a language into one flat key table; a missing folder gives an empty table.
function loadTable(language) {
  if (tables.has(language)) return tables.get(language);
  const table = {};
  const dir = path.join(LOCALES_DIR, language);
  let files = [];
  try { files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort(); } catch (_) { files = []; }
  for (const file of files) {
    const namespace = file.slice(0, -'.json'.length);
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    flatten(namespace, parsed, table);
  }
  tables.set(language, table);
  return table;
}

// The active language of a config: `display.language` when installed, else English.
function languageOf(config) {
  const wanted = String((config && config.display && config.display.language) || SOURCE_LANGUAGE).toLowerCase();
  if (wanted === SOURCE_LANGUAGE) return SOURCE_LANGUAGE;
  if (!installed) availableLanguages();
  return /^[a-z]{2}$/.test(wanted) && installed.includes(wanted)
    ? wanted : SOURCE_LANGUAGE;
}

// Replace {name} placeholders with params; an unknown placeholder stays visible so a gap is easy to spot.
function interpolate(text, params) {
  if (!params) return text;
  return text.replace(PLACEHOLDER, (match, name) => (Object.hasOwn(params, name) && params[name] !== undefined
    && params[name] !== null ? String(params[name]) : match));
}

// The raw entry for a key in one table, honouring plurals: with a numeric `count`, "<key>_one" when count
// is 1 and "<key>_other" otherwise, before the plain key.
function lookup(table, key, params) {
  const count = params && Number.isFinite(Number(params.count)) ? Number(params.count) : null;
  if (count !== null) {
    const plural = count === 1 ? `${key}_one` : `${key}_other`;
    if (Object.hasOwn(table, plural)) return table[plural];
  }
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

// Translate `key` into the config's language with {placeholders} filled from params. Falls back to the
// English table, then to `fallback` (English text from config.json), then to the key itself.
function t(config, key, params = null, fallback = undefined) {
  const language = languageOf(config);
  let text = language === SOURCE_LANGUAGE ? undefined : lookup(loadTable(language), key, params);
  if (text === undefined && fallback === undefined) text = lookup(loadTable(SOURCE_LANGUAGE), key, params);
  if (text === undefined) text = fallback !== undefined && fallback !== null ? String(fallback) : key;
  return interpolate(text, params);
}

// A config label's key segment from its English text ("Gentle start" -> "gentle_start").
function slugKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

// The text for `key` in the config's language or in English, or undefined when neither has it. For labels
// whose English form is built by code (legend entries), so only a real translation replaces it.
function maybeT(config, key, params = null) {
  const language = languageOf(config);
  let text = language === SOURCE_LANGUAGE ? undefined : lookup(loadTable(language), key, params);
  if (text === undefined) text = lookup(loadTable(SOURCE_LANGUAGE), key, params);
  return text === undefined ? undefined : interpolate(text, params);
}

// A translator bound to one config, for modules that draw many strings: tr('menu.title').
function translator(config) {
  return (key, params = null, fallback = undefined) => t(config, key, params, fallback);
}

// Every key of a language as a flat table (for the contract test).
function localeTable(language) {
  return { ...loadTable(language) };
}

module.exports = {
  t, maybeT, translator, slugKey, languageOf, availableLanguages, localeTable, interpolate, SOURCE_LANGUAGE, LOCALES_DIR, PLACEHOLDER,
};
