'use strict';

// Map glyph sets (`display.glyph_set`, an Options choice, E254): the config's own glyphs are the extended set (trees,
// houses, shaded mountains, arched hills and rounded rivers from DejaVu Sans Mono, `npm run font:install`); a named set
// in `display.glyph_sets` overrides some of them, path by path (`classic`: the CP437 characters every terminal shows,
// for a terminal whose font lacks the extended ones). Presentation only: no rule of the game reads a glyph.

const ALLOWED_PREFIXES = ['display.', 'symbols.'];
const UNSAFE_PARTS = ['__proto__', 'constructor', 'prototype'];

// The object holding a dotted path's leaf, without creating branches (null when the path is unknown).
function leafParent(root, key) {
  const parts = key.split('.');
  const last = parts.pop();
  let value = root;
  for (const part of parts) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return null;
    value = value[part];
  }
  return value && typeof value === 'object' && Object.hasOwn(value, last) ? { parent: value, last } : null;
}

// Whether a set's path may be written: a display or glyph-table leaf, never gameplay.
function isGlyphPath(key) {
  return typeof key === 'string' && ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix))
    && !key.split('.').some((part) => UNSAFE_PARTS.includes(part));
}

// Every path any glyph set touches (a loaded colony takes them from the current config before its set applies).
function glyphSetPaths(config) {
  const sets = (config && config.display && config.display.glyph_sets) || {};
  const paths = new Set();
  for (const set of Object.values(sets)) {
    if (set && typeof set === 'object') for (const key of Object.keys(set)) if (isGlyphPath(key)) paths.add(key);
  }
  return [...paths];
}

// Apply the chosen set to a config in place (a set not named, or the extended one, leaves the config's own glyphs).
function applyGlyphSet(config) {
  const display = config && config.display;
  const set = display && display.glyph_sets && display.glyph_sets[display.glyph_set];
  if (!set || typeof set !== 'object') return config;
  for (const [key, value] of Object.entries(set)) {
    if (!isGlyphPath(key)) continue;
    const leaf = leafParent(config, key);
    if (leaf && typeof value === typeof leaf.parent[leaf.last]) leaf.parent[leaf.last] = value;
  }
  return config;
}

// Give a loaded colony's config the current config's glyphs on every path a set touches, in place.
function refreshGlyphs(target, current) {
  for (const key of glyphSetPaths(current)) {
    const from = leafParent(current, key);
    const to = leafParent(target, key);
    if (from && to) to.parent[to.last] = structuredClone(from.parent[from.last]);
  }
  return target;
}

// The surface terrain keeps its glyph table in the state (copied when the world was founded): take the config's.
function syncTerrainGlyphs(state, config) {
  const symbols = config && config.display && config.display.terrain && config.display.terrain.symbols;
  if (!state || !state.terrain || !symbols || typeof symbols !== 'object') return state;
  state.terrain.symbols = { ...(state.terrain.symbols || {}), ...structuredClone(symbols) };
  return state;
}

module.exports = { applyGlyphSet, glyphSetPaths, refreshGlyphs, syncTerrainGlyphs };
