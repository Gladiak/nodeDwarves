'use strict';

// Floods and fires on the map (REALISM.md R6, `display.disasters_view`; the looks A, G, D and H the user chose on
// 2026-12-21): while a flood stands, the flooded cells' backgrounds turn to shallow water (`flood_water_bg`, mixed
// into the ground's background by `flood_mix`) with every glyph kept; a crop the flood covered keeps a silt
// background (`field_silt_bg`, `silt_mix`) and a silt colour (`field_silt`) until it is harvested; a burnt house is
// drawn in embers (`house_burnt`) and a soaked one in water blue (`house_soaked`) until mended, and a house with stone
// walls in stone grey (`house_stone`). Each look only while its switch (`disasters.floods`, `disasters.fires`) is on.
// Read-only, pure, never `Math.random`; never in the state or a save.

const { floodSettings, floodedAt } = require('../../simulation/land/flood_plain');
const { mapBackground } = require('./cartography');

const BACKGROUND_CODE = /\u001b\[48;2;(\d+);(\d+);(\d+)m/;
const ANY_BACKGROUND = /\u001b\[(?:48;[25];[0-9;]*|4[0-7]|10[0-7])m/g;
// A crop still in the ground (the silt shows until the harvest).
const GROWING = new Set(['sown', 'growing', 'ripe']);

// The view's settings, or null when it is off.
function disastersViewSettings(config) {
  const raw = (config && config.display && config.display.disasters_view) || {};
  if (raw.enabled !== true) return null;
  const share = (value) => Math.max(0, Math.min(1, Number(value) || 0));
  return { floodMix: share(raw.flood_mix), siltMix: share(raw.silt_mix) };
}

const firesOn = (config) => Boolean(config && config.disasters && config.disasters.fires && config.disasters.fires.enabled === true);

// The colour key a structure is drawn in under the view, or null for its own: a burnt or soaked house, a house with
// stone walls, a field whose crop the flood covered.
function disasterColorKey(structure, config, seasonName) {
  if (!structure || !disastersViewSettings(config)) return null;
  if (structure.type === 'house') {
    if (structure.damage && structure.damage.kind === 'fire') return firesOn(config) ? 'house_burnt' : null;
    if (structure.damage) return floodSettings(config).enabled ? 'house_soaked' : null;
    if (structure.walls === 'stone' && firesOn(config)) return 'house_stone';
    return null;
  }
  if (structure.type === 'field' && structure.crop && structure.crop.flooded && GROWING.has(structure.crop.stage)
    && floodSettings(config).enabled) return 'field_silt';
  return null;
}

const rgbOf = (code) => {
  const match = BACKGROUND_CODE.exec(String(code || ''));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};
const mix = (a, b, t) => a.map((value, k) => Math.round(value + (b[k] - value) * t));

// A cell with its background mixed towards `target`: the background it has (or the map's), every other background
// code dropped, the glyph and its colour kept.
function tintCell(cell, target, share, page) {
  const text = String(cell);
  const ground = rgbOf(text) || page;
  const rgb = mix(ground, target, share);
  return `\u001b[48;2;${rgb[0]};${rgb[1]};${rgb[2]}m${text.replace(ANY_BACKGROUND, '')}`;
}

// The backgrounds under the view: the flood's water over every flooded cell, the silt under a silted crop.
// Applied to the composed map before the night and the clouds, so they darken it like any land.
function applyDisasterBackgrounds(grid, state, config, colors, width, height) {
  const settings = disastersViewSettings(config);
  if (!settings || !colors || colors.enabled === false || !colors.map || !grid) return grid;
  const page = mapBackground(config);
  const silt = rgbOf(colors.map.field_silt_bg);
  if (silt) {
    for (const field of state.structures || []) {
      if (disasterColorKey(field, config) !== 'field_silt' || !grid[field.y] || grid[field.y][field.x] === undefined) continue;
      grid[field.y][field.x] = tintCell(grid[field.y][field.x], silt, settings.siltMix, page);
    }
  }
  const flood = floodSettings(config);
  const water = rgbOf(colors.map.flood_water_bg);
  const active = state.disasters && state.disasters.flood && state.disasters.flood.active;
  if (!flood.enabled || !water || !active) return grid;
  for (let y = 0; y < height; y += 1) {
    const row = grid[y];
    if (!row) continue;
    for (let x = 0; x < width; x += 1) {
      if (row[x] === undefined || !floodedAt(state, config, x, y, flood)) continue;
      row[x] = tintCell(row[x], water, settings.floodMix, page);
    }
  }
  return grid;
}

// The legend's entries of the view, only those whose switch is on (the flood's water as a swatch of its colour).
function disastersLegendEntries(config) {
  if (!disastersViewSettings(config)) return [];
  const house = (config.symbols && config.symbols.house) || 'H';
  const field = (config.symbols && (config.symbols.field_growing || config.symbols.field)) || ';';
  const out = [];
  if (floodSettings(config).enabled) {
    out.push(['█', 'flood water', 'flood_water'], [field, 'field silted by a flood', 'field_silt'], [house, 'house soaked by a flood', 'house_soaked']);
  }
  if (firesOn(config)) out.push([house, 'house burnt down', 'house_burnt'], [house, 'house with stone walls', 'house_stone']);
  return out;
}

module.exports = { disastersViewSettings, disasterColorKey, applyDisasterBackgrounds, disastersLegendEntries };
