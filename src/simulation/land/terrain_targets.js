'use strict';

// Gather targets on terrain tiles: the tile a gatherer heads for, sampled from the terrain index (tiles on
// cooldown, claimed by another gatherer, depleted pastures and forests below the logging floor left out), the
// quickest to reach on foot from the anchor (people/movement.js travel times), or the nearest in straight lines
// when no travel field can be built. Split from land/terrain.js so the tile queries there need no movement code.

const {
  ensureTerrainIndex, isForestBelowFloor, isPastureDepleted, isSpawnableTile, isTerrainTileOnCooldown, isWalkableTile,
} = require('./terrain');
const { getTravelField, getTravelTime } = require('../people/movement');

// Pick a terrain tile that yields the requested resource.
function pickTerrainResourceTarget(state, config, resourceId, anchor, options) {
  const resources = config.resources || {};
  const allowed = Array.isArray(resources.terrainAllowed && resources.terrainAllowed[resourceId])
    ? resources.terrainAllowed[resourceId]
    : null;
  if (!allowed || allowed.length === 0) {
    return null;
  }
  const index = ensureTerrainIndex(state);
  if (!index) {
    return null;
  }
  const ignoreCooldown = options && options.ignoreCooldown === true;
  // Tiles another gather job already heads for (Q1): a tile serves one gatherer per cooldown.
  const claimed = options && options.claimed instanceof Set && options.claimed.size ? options.claimed : null;
  const samples = [];
  const pushIfReady = (pos, type) => {
    if (!isSpawnableTile(state, pos.x, pos.y)) {
      return;
    }
    if (claimed && claimed.has(`${pos.x},${pos.y}`)) {
      return;
    }
    if (!ignoreCooldown && isTerrainTileOnCooldown(state, pos.x, pos.y)) {
      return;
    }
    if (resourceId === 'food' && type === 'pasture' && isPastureDepleted(state, pos.x, pos.y)) {
      return;
    }
    if (isForestBelowFloor(state, config, resourceId, type, pos.x, pos.y)) {
      return;
    }
    samples.push(pos);
  };
  const samplePerType = 200;
  const maxFullScan = 8000;
  let totalPositions = 0;
  for (const type of allowed) {
    const list = index.typePositions[type] || [];
    totalPositions += list.length;
  }
  const useFullScan = totalPositions > 0 && totalPositions <= maxFullScan;
  for (const type of allowed) {
    const list = index.typePositions[type] || [];
    if (list.length === 0) {
      continue;
    }
    if (useFullScan || list.length <= samplePerType) {
      for (const pos of list) {
        pushIfReady(pos, type);
      }
    } else {
      for (let i = 0; i < samplePerType; i += 1) {
        pushIfReady(list[Math.floor(Math.random() * list.length)], type);
      }
    }
  }
  if (samples.length === 0) {
    return null;
  }
  if (!anchor) {
    return samples[Math.floor(Math.random() * samples.length)];
  }
  // The nearest tile is the quickest to reach from the anchor on foot (terrain delays counted), and tiles that cannot
  // be reached are left out (X2 D-d).
  const travel = travelFieldFrom(state, config, anchor);
  const distanceOf = travel
    ? (pos) => {
      const value = getTravelTime(travel, pos.x, pos.y);
      return value === null ? Infinity : value;
    }
    : (pos) => Math.abs(pos.x - anchor.x) + Math.abs(pos.y - anchor.y);
  let best = samples[0];
  let bestDistance = distanceOf(best);
  for (let i = 1; i < samples.length; i += 1) {
    const candidate = samples[i];
    const dist = distanceOf(candidate);
    if (dist < bestDistance) {
      best = candidate;
      bestDistance = dist;
    }
  }
  return travel && bestDistance === Infinity ? null : best;
}

// Travel-time field from an anchor (a home or a dwarf): from its own cell, or from the first walkable neighbour when
// the anchor stands on a cell that cannot be walked; null when neither works (the caller keeps straight lines).
function travelFieldFrom(state, config, anchor) {
  const x = Math.floor(Number(anchor.x));
  const y = Math.floor(Number(anchor.y));
  for (const [cx, cy] of [[x, y], [x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
    if (!isWalkableTile(state, cx, cy)) continue;
    const field = getTravelField(state, config, cx, cy);
    if (field) return field;
  }
  return null;
}

module.exports = { pickTerrainResourceTarget };
