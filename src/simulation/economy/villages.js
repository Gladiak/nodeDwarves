"use strict";

const {
  buildSecondaryActor,
  buildSecondaryLocation,
  buildSettlementActor,
  emitSecondaryEvent,
} = require("../narrative/secondary_events");
const { getVillageCenter } = require("./structures");
const { buildPlaceLocation, registerPlace } = require('../../identity/place_identity');

function ensureVillageState(state, runtime, config) {
  if (!state) {
    return;
  }
  if (!Array.isArray(state.villages) || state.villages.length === 0) {
    const center = getVillageCenter(state, runtime);
    state.villages = [
      {
        id: 1,
        center: { x: center.x, y: center.y },
        foundedTick: Math.max(0, Number(state.tick || 0)),
        founders: 0,
      },
    ];
    state.villageCounter = 1;
  }
  for (const village of state.villages) {
    registerPlace(state, config, {
      id: `village_${village.id}`,
      kind: 'village',
      shortName: `V${village.id}`,
      x: village.center && village.center.x,
      y: village.center && village.center.y,
    });
  }
  if (!state.villageStats) {
    state.villageStats = {
      lowResourceTicks: 0,
      lastFoundedTick: Math.max(0, Number(state.tick || 0)),
    };
  }
  state.lastConfig = config;
}

// Keep the settlement records current. New settlements are founded by decision (outposts, game v2 V11).
function updateVillages(state, config, runtime) {
  if (!state || !config || !runtime) {
    return;
  }
  ensureVillageState(state, runtime, config);
}

// Found a settlement at `center` (automatic villages, or game v2 outposts, V11).
function foundVillage(state, config, candidate, founders, stats = state.villageStats || { lowResourceTicks: 0 }) {
  const villages = Array.isArray(state.villages) ? state.villages : [];
  const nextId = Math.max(0, Number(state.villageCounter || villages.length)) + 1;
  state.villageCounter = nextId;
  const foundedTick = Math.max(0, Number(state.tick || 0));
  const village = {
    id: nextId,
    center: { x: candidate.x, y: candidate.y },
    foundedTick,
    founders: founders,
  };
  villages.push(village);
  state.villages = villages;
  stats.lowResourceTicks = 0;
  stats.lastFoundedTick = foundedTick;
  state.villageStats = stats;

  const place = registerPlace(state, config, {
    id: `village_${nextId}`,
    kind: 'village',
    shortName: `V${nextId}`,
    x: village.center.x,
    y: village.center.y,
  });
  const villageName = place ? place.name : `Village V${nextId}`;

  emitSecondaryEvent(state, config, {
    type: "village.founded",
    category: "lifecycle",
    message: `${founders} dwarves founded ${villageName}.`,
    actors: [
      buildSecondaryActor("settlement", `village_${nextId}`, "primary", villageName),
      buildSettlementActor("founder"),
    ],
    location: buildPlaceLocation(
      state,
      `village_${nextId}`,
      buildSecondaryLocation({ id: `village_${nextId}`, ...village.center }, `Village V${nextId}`),
    ),
    causes: [{
      kind: "threshold",
      ref: "villages.founding",
      metric: "founder_count",
      value: founders,
    }],
    consequences: [{
      kind: "create",
      targetKind: "settlement",
      targetId: `village_${nextId}`,
      metric: null,
      value: null,
      unit: null,
    }],
    source: "villages",
    tags: ["village", "founded"],
  });
  return village;
}

module.exports = { updateVillages, ensureVillageState, foundVillage };

