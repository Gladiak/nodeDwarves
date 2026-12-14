'use strict';

// When each trail's source appeared (`display.trails.growth`): the map's cart tracks and footpaths grow from the
// village or building they serve, a cell at a time, so the map needs the tick each source was first seen. Kept in
// `state.trails` (saved, so a loaded colony and a map export draw the same trails): `born` maps a source key
// (`v:<village id>`, `s:<structure id>`) to that tick, or to null for a source that stood before the record began
// (a colony saved before it, the founding village), whose trail is drawn whole. Bookkeeping only: nothing in the game
// reads it, it draws no random number and changes no dwarf, store or building.

function growthSettings(config) {
  const trails = config && config.display && config.display.trails;
  const growth = trails && trails.growth;
  if (!growth || growth.enabled !== true) return null;
  const list = (value) => (Array.isArray(value) ? value.map(String) : []);
  const types = new Set([...list(trails.tracks && trails.tracks.buildings), ...list(trails.footpaths && trails.footpaths.buildings)]);
  return { types };
}

// The trail sources standing now: every village and every building a cart track or a footpath may start from.
function trailSources(state, settings) {
  const keys = [];
  for (const village of state.villages || []) if (village && village.id !== undefined) keys.push(`v:${village.id}`);
  for (const entry of state.structures || []) if (entry && entry.id && settings.types.has(entry.type)) keys.push(`s:${entry.id}`);
  return keys;
}

// Record the tick new trail sources appear and forget the ones gone. Runs in full only when the villages or the
// buildings changed (`signature`).
function recordTrailBirths(state, config) {
  const settings = growthSettings(config);
  if (!settings || !state) return;
  const villages = state.villages || [];
  const last = villages.length ? villages[villages.length - 1] : null;
  const signature = `${Number(state.structureCounter || 0)}|${(state.structures || []).length}|${villages.length}|${last ? last.id : ''}`;
  const fresh = !state.trails || typeof state.trails !== 'object' || !state.trails.born;
  if (!fresh && state.trails.signature === signature) return;
  const before = fresh ? {} : state.trails.born;
  const born = {};
  for (const key of trailSources(state, settings)) {
    if (Object.prototype.hasOwnProperty.call(before, key)) born[key] = before[key];
    else born[key] = fresh ? null : Number(state.tick || 0);
  }
  state.trails = { signature, born };
}

module.exports = { recordTrailBirths, trailSources };
