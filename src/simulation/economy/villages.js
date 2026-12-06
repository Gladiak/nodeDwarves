"use strict";

const { clamp } = require("../../utils");
const { getStockpileRatio } = require("./resources");
const {
  buildSecondaryActor,
  buildSecondaryLocation,
  buildSettlementActor,
  emitSecondaryEvent,
} = require("../narrative/secondary_events");
const { getVillageCenter, selectVillageCenter } = require("./structures");
const { buildPlaceLocation, registerPlace } = require('../../identity/place_identity');

function getVillagesConfig(config) {
  const raw = (config && config.villages) || {};
  const populationThresholds = Array.isArray(raw.populationThresholds)
    ? raw.populationThresholds
        .map((value) => Math.max(0, Math.floor(Number(value ?? 0))))
        .filter((value) => Number.isFinite(value) && value > 0)
    : [];
  const trigger = raw.trigger || {};
  const triggerResources =
    Array.isArray(trigger.resources) && trigger.resources.length > 0
      ? trigger.resources.map((value) => String(value))
      : ["food", "water"];
  const triggerRatio = clamp(Number(trigger.ratioBelow ?? 0.4), 0, 1);
  const triggerTicks = Math.max(
    1,
    Math.floor(Number(trigger.ticks ?? 200)),
  );
  const maxCount = Math.max(1, Math.floor(Number(raw.maxCount ?? 3)));
  const founderCount = Math.max(0, Math.floor(Number(raw.founderCount ?? 8)));
  const minDistanceBetween = Math.max(
    0,
    Math.floor(Number(raw.minDistanceBetween ?? 20)),
  );
  const requiredResources =
    Array.isArray(raw.requiredResources) && raw.requiredResources.length > 0
      ? raw.requiredResources.map((value) => String(value))
      : triggerResources;
  const requiredResourceDistance = Math.max(
    0,
    Math.floor(Number(raw.requiredResourceDistance ?? 12)),
  );

  return {
    enabled: raw.enabled !== false,
    maxCount,
    founderCount,
    populationThresholds,
    triggerResources,
    triggerRatio,
    triggerTicks,
    minDistanceBetween,
    requiredResources,
    requiredResourceDistance,
  };
}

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

function updateVillages(state, config, runtime) {
  if (!state || !config || !runtime) {
    return;
  }
  const villagesConfig = getVillagesConfig(config);
  ensureVillageState(state, runtime, config);
  if (villagesConfig.enabled === false) {
    return;
  }
  // Game v2 outposts (V11) found new settlements by decision, not at population thresholds.
  if (config.outposts && config.outposts.enabled === true) {
    return;
  }

  const stats = state.villageStats || { lowResourceTicks: 0 };
  const villages = Array.isArray(state.villages) ? state.villages : [];
  if (villages.length >= villagesConfig.maxCount) {
    state.villageStats = stats;
    return;
  }

  const dwarfCount = Array.isArray(state.dwarves) ? state.dwarves.length : 0;
  const thresholds = villagesConfig.populationThresholds;
  const thresholdIndex = Math.max(0, villages.length - 1);
  if (thresholds.length > 0) {
    const popThreshold = thresholds[thresholdIndex];
    if (!Number.isFinite(popThreshold) || dwarfCount < popThreshold) {
      state.villageStats = stats;
      return;
    }
  } else {
    const triggerResources = villagesConfig.triggerResources;
    let belowThreshold = false;
    for (const resource of triggerResources) {
      const ratio = getStockpileRatio(state, config, resource);
      if (ratio < villagesConfig.triggerRatio) {
        belowThreshold = true;
        break;
      }
    }
    if (belowThreshold) {
      stats.lowResourceTicks =
        Math.max(0, Number(stats.lowResourceTicks || 0)) + 1;
    } else {
      stats.lowResourceTicks = 0;
    }
    if (stats.lowResourceTicks < villagesConfig.triggerTicks) {
      state.villageStats = stats;
      return;
    }
  }

  if (dwarfCount < villagesConfig.founderCount) {
    state.villageStats = stats;
    return;
  }

  const centers = villages.map((village) => village.center);
  const candidate = selectVillageCenter(state, runtime, config, {
    existingCenters: centers,
    minDistanceFromCenters: villagesConfig.minDistanceBetween,
    requiredResources: villagesConfig.requiredResources,
    requiredResourceDistance: villagesConfig.requiredResourceDistance,
  });
  if (!candidate) {
    state.villageStats = stats;
    return;
  }

  foundVillage(state, config, candidate, villagesConfig.founderCount, stats);
}

// Found a settlement at `center` (automatic villages, or game v2 outposts, V11).
function foundVillage(state, config, candidate, founders, stats = state.villageStats || { lowResourceTicks: 0 }) {
  const villagesConfig = { ...getVillagesConfig(config), founderCount: founders };
  const villages = Array.isArray(state.villages) ? state.villages : [];
  const nextId = Math.max(0, Number(state.villageCounter || villages.length)) + 1;
  state.villageCounter = nextId;
  const foundedTick = Math.max(0, Number(state.tick || 0));
  const village = {
    id: nextId,
    center: { x: candidate.x, y: candidate.y },
    foundedTick,
    founders: villagesConfig.founderCount,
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
    message: `${villagesConfig.founderCount} dwarves founded ${villageName}.`,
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
      value: villagesConfig.founderCount,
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

module.exports = { updateVillages, getVillagesConfig, ensureVillageState, foundVillage };

