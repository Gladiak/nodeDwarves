'use strict';

const { clamp } = require('../../utils');

// Regenerate pasture stock via births.
function updatePastureBirths(state, config) {
  const pastureConfig = (config && config.pasture) || {};
  if (pastureConfig.enabled === false) {
    return;
  }
  const pasture = state && state.pasture;
  if (!pasture || !pasture.mask || !pasture.remaining) {
    return;
  }
  const birth = pastureConfig.birth || {};
  const interval = Math.max(1, Math.floor(Number(birth.interval_ticks ?? 0)));
  const amount = Math.max(0, Number(birth.amount ?? 0));
  if (interval <= 0 || amount <= 0) {
    return;
  }
  if (Number(state.tick || 0) % interval !== 0) {
    return;
  }
  const capacity = Math.max(0, Number(pasture.capacity || 0));
  if (capacity <= 0) {
    return;
  }
  const remaining = pasture.remaining;
  const mask = pasture.mask;
  for (let i = 0; i < remaining.length; i += 1) {
    if (!mask[i]) {
      continue;
    }
    const current = Number(remaining[i] || 0);
    if (current >= capacity) {
      continue;
    }
    remaining[i] = clamp(current + amount, 0, capacity);
  }
}

module.exports = {
  updatePastureBirths,
  };
