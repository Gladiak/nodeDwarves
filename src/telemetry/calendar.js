'use strict';

// The colony's calendar in the player's words: the part of the season ("Late winter"), the Age (one per
// cycle: the First Age until the first cycle closes) and the renown rank with the next one to reach. Shared
// by the Colony Report header, the map dashboard and the save cards so they all name time the same way.
// Read-only: no RNG, no state writes.

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth'];

// The Age a colony lives in after `cyclesCompleted` closed cycles: "First Age", ..., then "Age 13".
function ageName(cyclesCompleted) {
  const index = Math.max(0, Math.floor(Number(cyclesCompleted) || 0));
  return index < ORDINALS.length ? `${ORDINALS[index]} Age` : `Age ${index + 1}`;
}

// Short form of the Age for tight rows: "Age 1".
function ageShort(cyclesCompleted) {
  return `Age ${Math.max(0, Math.floor(Number(cyclesCompleted) || 0)) + 1}`;
}

// "Early", "Mid" or "Late" from how far the season has run (thirds of its length); '' when unknown.
function seasonPhase(season) {
  const duration = Number(season && season.duration);
  const elapsed = Number(season && season.tickInSeason);
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(elapsed)) return '';
  const share = Math.max(0, Math.min(1, elapsed / duration));
  if (share < 1 / 3) return 'Early';
  if (share < 2 / 3) return 'Mid';
  return 'Late';
}

// "Early winter", "Mid-winter", "Late winter" (or "Winter" when the phase is unknown, '' without a season name).
function seasonLabel(season) {
  const name = season && season.name ? String(season.name).toLowerCase() : '';
  if (!name) return '';
  const phase = seasonPhase(season);
  if (phase === 'Mid') return `Mid-${name}`;
  return phase ? `${phase} ${name}` : `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

// The next prestige rank above `points` in the prestige tiers ({ name, min }), or null at the top.
function nextRenown(points, config) {
  const tiers = Array.isArray(config && config.prestige && config.prestige.tiers) ? config.prestige.tiers : [];
  const value = Number(points) || 0;
  return tiers
    .filter((tier) => tier && Number(tier.min) > value)
    .sort((a, b) => Number(a.min) - Number(b.min))
    .map((tier) => ({ name: String(tier.name), min: Number(tier.min) }))[0] || null;
}

module.exports = { ageName, ageShort, seasonPhase, seasonLabel, nextRenown };
