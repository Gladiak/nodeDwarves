'use strict';

// Boats on the map (FISHING.md 6.1): a pure view of the jetties' boats (`state.structures` of type `jetty`, their
// `boats`, and the crews' `sail` jobs). A boat with its crew at sea is drawn along a lane of sea cells from its jetty
// out towards deeper water (each boat its own lane), out and back again over its trip; a boat bound for the grounds
// beyond the map's edge leaves the map while it fishes there. A boat in port lies by its jetty. Crew members at sea
// are on their boat, so the map does not draw them at the jetty (`atSea`). Read-only, never in the state or a save,
// no random draw.

const { SEA, seaSettingsOf, seaDepths } = require('../../state/sea');
const { fishBodies } = require('../../simulation/land/fish_stocks');
const { getWaterCrossingSettings, isOpenWaterType, isFrozen, onBridge } = require('../../simulation/land/ice');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// Whether a dwarf is out at sea with a boat (its `sail` trip begun at the jetty).
function atSea(dwarf) {
  const job = dwarf && dwarf.job;
  return Boolean(job && job.type === 'task' && job.task === 'sail' && job.data && job.data.action === 'sail' && job.target
    && dwarf.x === job.target.x && dwarf.y === job.target.y);
}

// A lane of sea cells from a jetty out to sea: from its deepest neighbouring sea cell, each step to the deeper of the
// unvisited sea neighbours (the order of the directions turned by `turn`, so boats fan out), up to `length` cells.
// The lane keeps off the map's border; with `leave` (a boat bound beyond the map) it ends on the border once no
// inner cell is left.
function seaLane(types, depth, width, height, jetty, turn, length, leave = false) {
  const dirs = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  const order = dirs.map((_, i) => dirs[(i + turn) % dirs.length]);
  const isSea = (x, y) => x >= 0 && y >= 0 && x < width && y < height && types[y][x] === SEA;
  const inner = (x, y) => x > 0 && y > 0 && x < width - 1 && y < height - 1;
  let start = null;
  for (const [dx, dy] of order) {
    const x = jetty.x + dx;
    const y = jetty.y + dy;
    if (isSea(x, y) && (!start || depth[y * width + x] > depth[start.y * width + start.x])) start = { x, y };
  }
  if (!start) return [];
  const lane = [start];
  const seen = new Set([start.y * width + start.x]);
  let at = start;
  while (lane.length < length) {
    let next = null;
    let edge = null;
    for (const [dx, dy] of order) {
      const x = at.x + dx;
      const y = at.y + dy;
      if (!isSea(x, y) || seen.has(y * width + x)) continue;
      if (!inner(x, y)) { if (!edge) edge = { x, y }; continue; }
      if (!next || depth[y * width + x] > depth[next.y * width + next.x]) next = { x, y };
    }
    if (!next) {
      if (leave && edge) lane.push(edge);
      break;
    }
    lane.push(next);
    seen.add(next.y * width + next.x);
    at = next;
  }
  return lane;
}

// The boats to draw: [{ x, y, out }] (out: at sea).
function boatsView(state, config) {
  const jetties = (state.structures || []).filter((s) => s && s.type === 'jetty' && Array.isArray(s.boats) && s.boats.length);
  if (!jetties.length || !state.terrain) return [];
  const { types, width, height } = state.terrain;
  const depth = seaDepths(types, seaSettingsOf(config));
  const crews = new Map();
  for (const dwarf of state.dwarves || []) {
    if (!atSea(dwarf)) continue;
    const id = dwarf.job.data.boatId;
    const total = Math.max(1, num(dwarf.job.data.ticks, 6));
    const progress = Math.min(1, Math.max(0, 1 - num(dwarf.job.workRemaining) / total));
    const entry = crews.get(id) || { progress: 0, ground: dwarf.job.data.ground };
    entry.progress = Math.max(entry.progress, progress);
    crews.set(id, entry);
  }
  const out = [];
  for (const jetty of jetties) {
    jetty.boats.forEach((boat, index) => {
      const crew = crews.get(boat.id);
      const offshore = crew && crew.ground === 'offshore';
      const lane = seaLane(types, depth, width, height, jetty, index, offshore ? 80 : 10 + 3 * index, offshore);
      if (!lane.length) return;
      if (!crew) {
        const cell = lane[Math.min(index, lane.length - 1)];
        out.push({ x: cell.x, y: cell.y, out: false });
        return;
      }
      // Out and back: the farthest point at mid-trip.
      const reach = Math.sin(Math.PI * crew.progress);
      const step = Math.round(reach * (lane.length - 1));
      const last = lane[lane.length - 1];
      const leavesMap = offshore && (last.x === 0 || last.y === 0 || last.x === width - 1 || last.y === height - 1);
      if (leavesMap && step >= lane.length - 1) return;
      const cell = lane[step];
      out.push({ x: cell.x, y: cell.y, out: true });
    });
  }
  return out;
}

// The weirs to draw (FISHING.md 14.4): [{ x, y, glyph key, colour key }], the glyph pointing downstream, a broken weir
// in its own colour.
function weirsView(state) {
  const weirs = state.fishery && Array.isArray(state.fishery.weirs) ? state.fishery.weirs : [];
  return weirs.map((weir) => ({
    x: weir.x, y: weir.y, symbolKey: weir.dir < 0 ? 'weir_west' : 'weir_east', colorKey: weir.broken ? 'weir_broken' : 'weir',
  }));
}

// The ice fishing holes to draw while the water is frozen (`waterCrossing.ice.holes`, FISHING.md 14.3): one by each
// fishing hut, on the cell of its own lake or river nearest the hut (ties in reading order). Presentation only.
function iceHolesView(state, config) {
  const settings = getWaterCrossingSettings(config);
  if (!settings.ice.holes || !state.terrain || !isFrozen(state, config)) return [];
  const { bodies, index, width, height } = fishBodies(state.terrain, config);
  const out = [];
  for (const hut of state.structures || []) {
    if (!hut || hut.type !== 'fishing_hut' || !hut.bodyId) continue;
    const bodyIndex = bodies.findIndex((body) => body.id === hut.bodyId);
    if (bodyIndex < 0) continue;
    let best = null;
    for (let y = Math.max(0, hut.y - 2); y <= Math.min(height - 1, hut.y + 2); y += 1) {
      for (let x = Math.max(0, hut.x - 2); x <= Math.min(width - 1, hut.x + 2); x += 1) {
        if (index[y * width + x] !== bodyIndex) continue;
        const d = Math.abs(x - hut.x) + Math.abs(y - hut.y);
        if (!best || d < best.d) best = { x, y, d };
      }
    }
    if (best) out.push({ x: best.x, y: best.y });
  }
  return out;
}

// Whether a dwarf stands in open water (a lake or river not frozen, or the sea's shallow band) with `waterCrossing`
// on: the map draws it on a water-blue background (FISHING.md 14.3).
function inOpenWater(state, config, x, y) {
  if (!getWaterCrossingSettings(config).enabled || !state.terrain || !state.terrain.types[y]) return false;
  const type = state.terrain.types[y][x];
  if (type === SEA) return true;
  return isOpenWaterType(type) && !isFrozen(state, config) && !onBridge(state, x, y);
}

module.exports = { boatsView, atSea, seaLane, weirsView, iceHolesView, inOpenWater };
