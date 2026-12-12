'use strict';

// The lode (LODE.md): the mountain's ore as one account. With `endgame.trigger` "lode" every unit of ore mined (the
// surface mines, the Underrealm's nodes, rare drops and prospection) is weighed (`endgame.lode.weights`, stone does
// not count) and drawn from a fixed reserve (`endgame.lode.reserve`); the Age ends once `endShare` of it is worked
// out. With "artifacts" (today's rule) nothing here runs and no state is written. Pure bookkeeping, RNG-free.

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// The lode's settings, read from config.json.
function getLodeSettings(config) {
  const endgame = (config && config.endgame) || {};
  const lode = endgame.lode || {};
  const weights = {};
  for (const [resource, weight] of Object.entries(lode.weights || {})) {
    const w = Math.max(0, num(weight));
    if (w > 0) weights[resource] = w;
  }
  return {
    active: endgame.enabled !== false && endgame.trigger === 'lode',
    reserve: Math.max(0, num(lode.reserve)),
    endShare: Math.min(1, Math.max(0, num(lode.endShare))),
    // Layers (LODE.md 13): the surface veins hold `surfaceShare` of the reserve (1: no split); once worked out the
    // surface mines bring up stone only and the rest of the lode lies below ground.
    surfaceShare: Math.min(1, Math.max(0, num(lode.surfaceShare))),
    weights,
  };
}

// Whether the Age ends with the lode.
function lodeActive(config) {
  return getLodeSettings(config).active;
}

// The lode's state, created on first use.
function ensureLode(state, settings) {
  if (!state.lode || typeof state.lode !== 'object') {
    state.lode = { reserve: settings.reserve, extracted: 0, bySource: {}, byResource: {} };
  }
  return state.lode;
}

// Book `amount` of `resource` mined from `source` ('surface' or 'deep') against the lode; ignored when the lode is
// off or the resource carries no weight. Returns the units booked.
function addOre(state, config, resource, amount, source) {
  if (!state || !(amount > 0)) return 0;
  const settings = getLodeSettings(config);
  if (!settings.active) return 0;
  const weight = settings.weights[resource];
  if (!weight) return 0;
  const lode = ensureLode(state, settings);
  let room = Math.max(0, num(lode.reserve) - num(lode.extracted));
  if (source === 'surface') room = Math.min(room, Math.max(0, num(lode.reserve) * settings.surfaceShare - num(lode.bySource.surface)));
  const units = Math.min(room, amount * weight);
  if (!(units > 0)) return 0;
  lode.extracted = num(lode.extracted) + units;
  lode.bySource[source] = num(lode.bySource[source]) + units;
  lode.byResource[resource] = num(lode.byResource[resource]) + units;
  return units;
}

// Book the weighed resources a stockpile gained between two snapshots (`before` from `oreSnapshot`).
function addOreGained(state, config, before, source) {
  if (!before) return 0;
  let booked = 0;
  for (const [resource, amount] of Object.entries(before)) {
    booked += addOre(state, config, resource, num(state.stockpile[resource]) - amount, source);
  }
  return booked;
}

// The stockpile's weighed resources before an output is applied, or null when the lode is off.
function oreSnapshot(state, config) {
  const settings = getLodeSettings(config);
  if (!settings.active) return null;
  const snapshot = {};
  for (const resource of Object.keys(settings.weights)) snapshot[resource] = num(state.stockpile[resource]);
  return snapshot;
}

// Whether the surface veins are worked out (only with the lode split by layer, `surfaceShare` below 1).
function surfaceVeinsDry(state, config) {
  const settings = getLodeSettings(config);
  if (!settings.active || settings.surfaceShare >= 1 || !(settings.reserve > 0)) return false;
  const lode = state && state.lode;
  const mined = lode ? num(lode.bySource.surface) : 0;
  return mined >= settings.reserve * settings.surfaceShare - 1e-9;
}

// A surface mine's output without the ore once the surface veins are worked out (stone and the rest kept).
function surfaceOutput(state, config, output) {
  if (!output || !surfaceVeinsDry(state, config)) return output;
  const weights = getLodeSettings(config).weights;
  const kept = {};
  for (const [resource, amount] of Object.entries(output)) if (!weights[resource]) kept[resource] = amount;
  return kept;
}

// Share of the lode worked out, in [0, 1] (0 without a lode).
function lodeShare(state) {
  const lode = state && state.lode;
  if (!lode || !(num(lode.reserve) > 0)) return 0;
  return Math.min(1, num(lode.extracted) / num(lode.reserve));
}

// Whether the lode is worked out to its end share.
function lodeWorkedOut(state, config) {
  const settings = getLodeSettings(config);
  if (!settings.active || !(settings.reserve > 0)) return false;
  return lodeShare(state) >= settings.endShare;
}

// What the player sees of the lode (read-only): the way to the Age's end (ore worked out against the end share), the
// surface veins (mined against their share, and the tick they ran dry) and the ore brought up from below. Null when
// the lode does not end the Age.
function lodeView(state, config) {
  if (!lodeActive(config)) return null;
  const settings = getLodeSettings(config);
  const lode = (state && state.lode) || {};
  const extracted = num(lode.extracted);
  const surface = num(lode.bySource && lode.bySource.surface);
  const deep = num(lode.bySource && lode.bySource.deep);
  const goal = settings.reserve * settings.endShare;
  const split = settings.surfaceShare < 1;
  return {
    reserve: settings.reserve,
    extracted,
    progress: goal > 0 ? Math.min(1, extracted / goal) : 0,
    surface,
    surfaceCap: split ? settings.reserve * settings.surfaceShare : null,
    surfaceDry: split && surfaceVeinsDry(state, config),
    surfaceDryTick: Number.isFinite(lode.surfaceDryTick) ? lode.surfaceDryTick : null,
    deep,
  };
}

module.exports = {
  lodeView,
  getLodeSettings,
  lodeActive,
  addOre,
  addOreGained,
  oreSnapshot,
  lodeShare,
  lodeWorkedOut,
  surfaceVeinsDry,
  surfaceOutput,
};
