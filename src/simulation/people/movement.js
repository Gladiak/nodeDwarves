'use strict';

const { clamp } = require('../../utils');
const { randomBetween } = require('../random');
const { getTerrainMoveDelay, isWalkableTile, isSpawnableTile } = require('../land/terrain');
const { SEA, seaSettings } = require('../../state/sea');
const { getWaterCrossingSettings, isFrozenSeason, crossingDelay } = require('../land/ice');
const { performance } = require('perf_hooks');
const { getMovementObserver, recordMovement, recordPathRebuild } = require('../../telemetry/refinement');
const { chooseCostGuardedRoadStep, isRoadTravelCell, hasProgressingRoadContinuation,
  chooseProtectedRoadTripStep, getRoadTargetConnections, isTargetConnectedRoadCell,
  isProtectedRoadGather } = require('../economy/road_routing');

const MAX_PATH_FIELD_CACHE_ENTRIES = 256;
const MAX_FIELD_MEMO_ENTRIES = 2048;
// walkability grid -> Map(window key -> distances); the grid never changes during a game.
const fieldMemos = new WeakMap();

// A walker's pace on this world (`population.pathing.worldSpeed`): 1 on a world no larger than the baseline grid; on a
// larger one the square root of its area over the baseline's, up to `maxSpeed`, so the land a dwarf reaches in a given
// time grows with the world.
function getWorldSpeed(config, runtime) {
  const pathing = (config && config.population && config.population.pathing) || {};
  const settings = pathing.worldSpeed || {};
  if (settings.enabled !== true) return 1;
  const baseArea = Math.max(0, Number(settings.baselineWidth || 0)) * Math.max(0, Number(settings.baselineHeight || 0));
  const area = Math.max(0, Number(runtime && runtime.gridWidth || 0)) * Math.max(0, Number(runtime && runtime.gridHeight || 0));
  if (baseArea <= 0 || area <= baseArea) return 1;
  return Math.min(Math.max(1, Number(settings.maxSpeed || 1)), Math.sqrt(area / baseArea));
}

// Steps a walker takes this tick: the world's pace spread evenly over the ticks (one or two at a pace of 1.5), from
// the tick alone, so nothing is kept in the state.
function worldStepsThisTick(state, config, runtime) {
  const speed = getWorldSpeed(config, runtime);
  if (speed <= 1) return 1;
  const tick = Math.max(0, Math.floor(Number(state && state.tick || 0)));
  return Math.max(1, Math.floor((tick + 1) * speed) - Math.floor(tick * speed));
}

// Move an entity toward a target, respecting movement cooldowns (one step a tick, more on a large world).
function moveTowards(entity, target, runtime, state, config) {
  if (runtime.gridWidth <= 0 || runtime.gridHeight <= 0) {
    return;
  }

  const steps = worldStepsThisTick(state, config, runtime);
  for (let step = 0; step < steps; step += 1) {
    if (step > 0 && entity.x === Number(target.x) && entity.y === Number(target.y)) {
      return;
    }
    if (shouldPauseForMoveCooldown(entity)) {
      continue;
    }
    moveTowardsStep(entity, target, runtime, state, config);
  }
}

// Execute one movement step toward the target.
function moveTowardsStep(entity, target, runtime, state, config) {
  const targetX = clamp(Number(target.x || 0), 0, runtime.gridWidth - 1);
  const targetY = clamp(Number(target.y || 0), 0, runtime.gridHeight - 1);
  const currentDistance = Math.abs(targetX - entity.x) + Math.abs(targetY - entity.y);
  const options = [
    { x: entity.x, y: entity.y },
    { x: entity.x + 1, y: entity.y },
    { x: entity.x - 1, y: entity.y },
    { x: entity.x, y: entity.y + 1 },
    { x: entity.x, y: entity.y - 1 },
  ];
  const valid = options.filter((pos) => {
    if (pos.x < 0 || pos.y < 0 || pos.x >= runtime.gridWidth || pos.y >= runtime.gridHeight) {
      return false;
    }
    return isWalkableTile(state, pos.x, pos.y);
  });
  if (valid.length === 0) {
    return;
  }

  let bestDistance = Infinity;
  let best = [];
  for (const pos of valid) {
    const dist = Math.abs(targetX - pos.x) + Math.abs(targetY - pos.y);
    if (dist < bestDistance) {
      bestDistance = dist;
      best = [pos];
    } else if (dist === bestDistance) {
      best.push(pos);
    }
  }
  let pick = null;
  const hasStall = bestDistance === currentDistance;
  const candidates = hasStall
    ? valid.filter((pos) => !(pos.x === entity.x && pos.y === entity.y))
    : best;
  if (candidates.length > 0) {
    pick = pickMoveWithInertia(entity, candidates, targetX, targetY, currentDistance);
  }
  if (!pick) {
    return;
  }
  applyMoveWithCooldown(entity, pick.x, pick.y, state, config);
}

// Move toward a target using the configured pathing strategy: one step a tick, more on a large world
// (`worldStepsThisTick`), stopping at the target.
function moveWithDetour(entity, targetX, targetY, runtime, state, config, pathKey) {
  const steps = worldStepsThisTick(state, config, runtime);
  let moved = moveWithDetourStep(entity, targetX, targetY, runtime, state, config, pathKey);
  for (let step = 1; step < steps; step += 1) {
    if (entity.x === targetX && entity.y === targetY) break;
    moved = moveWithDetourStep(entity, targetX, targetY, runtime, state, config, pathKey) || moved;
  }
  return moved;
}

// One step of `moveWithDetour`.
function moveWithDetourStep(entity, targetX, targetY, runtime, state, config, pathKey) {
  const pathing = (config.population && config.population.pathing) || {};
  const mode = String(pathing.mode || 'detour');
  const observer = getMovementObserver(state);
  const beforeX = entity.x;
  const beforeY = entity.y;
  const cooldown = Number(entity.moveCooldown || 0);
  const started = observer ? performance.now() : 0;
  const moved = mode === 'field'
    ? moveWithField(entity, targetX, targetY, runtime, state, config, pathKey, pathing)
    : moveWithDetourLegacy(entity, targetX, targetY, runtime, state, config, pathKey);
  if (observer) {
    observer.pathingMs += performance.now() - started;
    recordMovement(observer, state, entity, targetX, targetY, beforeX, beforeY, cooldown, pathKey);
  }
  return moved;
}

// Move toward a target using a detour when stalled.
function moveWithDetourLegacy(entity, targetX, targetY, runtime, state, config, pathKey) {
  if (runtime.gridWidth <= 0 || runtime.gridHeight <= 0) {
    return false;
  }

  if (shouldPauseForMoveCooldown(entity)) {
    return false;
  }

  const pathing = (config.population && config.population.pathing) || {};
  const stallThreshold = Math.max(1, Number(pathing.stallThreshold || 6));
  const detourTicks = Math.max(0, Number(pathing.detourTicks || 4));
  const bfsRadius = Math.max(3, Number(pathing.bfsRadius || 10));
  const key = pathKey || `${targetX},${targetY}`;

  if (entity.pathTargetKey !== key) {
    entity.pathTargetKey = key;
    entity.pathStallTicks = 0;
    entity.pathDetourTicks = 0;
  }

  const beforeX = entity.x;
  const beforeY = entity.y;
  const beforeDistance = Math.abs(targetX - beforeX) + Math.abs(targetY - beforeY);
  const useDetour = Number(entity.pathDetourTicks || 0) > 0
    || Number(entity.pathStallTicks || 0) >= stallThreshold;

  if (useDetour && Number(entity.pathDetourTicks || 0) === 0 && detourTicks > 0) {
    entity.pathDetourTicks = detourTicks;
  }

  let moved = false;
  if (useDetour) {
    const step = findLocalPathStep(state, runtime, entity.x, entity.y, targetX, targetY, bfsRadius);
    if (step) {
      moved = applyMoveWithCooldown(entity, step.x, step.y, state, config);
    }
  }

  if (!moved) {
    moveTowardsStep(entity, { x: targetX, y: targetY }, runtime, state, config);
    moved = entity.x !== beforeX || entity.y !== beforeY;
  }

  const afterDistance = Math.abs(targetX - entity.x) + Math.abs(targetY - entity.y);
  if (moved && afterDistance < beforeDistance) {
    entity.pathStallTicks = 0;
  } else if (!moved && Number(entity.moveCooldown || 0) > 0) {
    // Cooling down from slow terrain; do not count as a stall.
  } else {
    entity.pathStallTicks = Number(entity.pathStallTicks || 0) + 1;
  }

  if (Number(entity.pathDetourTicks || 0) > 0 && useDetour) {
    entity.pathDetourTicks = Math.max(0, Number(entity.pathDetourTicks || 0) - 1);
  }

  return moved;
}

// Move toward a target using a potential-field step with detour fallback.
function moveWithField(entity, targetX, targetY, runtime, state, config, pathKey, pathing) {
  if (runtime.gridWidth <= 0 || runtime.gridHeight <= 0) {
    return false;
  }

  if (shouldPauseForMoveCooldown(entity)) {
    return false;
  }

  const key = pathKey || `${targetX},${targetY}`;
  if (entity.roadRoute && (entity.roadRoute.targetKey !== key
    || entity.roadRoute.jobId !== (entity.job?.id || null))) delete entity.roadRoute;
  if (entity.pathTargetKey !== key) {
    entity.pathTargetKey = key;
    entity.pathStallTicks = 0;
    entity.pathDetourTicks = 0;
  }

  const baseFieldConfig = getFieldConfig(pathing);
  // Travel-time fields (X2 D-d): a step costs 1 plus the entered cell's terrain delay, so walkers take the easy way
  // round slow ground whenever it is quicker.
  const fieldConfig = { ...baseFieldConfig, delays: getTerrainDelays(config, state) };
  let field = fieldConfig.radius > 0
    ? getPathField(state, runtime, targetX, targetY, key, fieldConfig)
    : null;
  // A walker outside the target's window, or cut off from the target inside it, walks on a field over the whole
  // map instead of stepping straight at the target.
  if (field && getFieldDistance(field, entity.x, entity.y) === null) {
    const wideRadius = Math.max(runtime.gridWidth, runtime.gridHeight);
    const wide = getPathField(state, runtime, targetX, targetY, `${key}|wide`, { ...fieldConfig, radius: wideRadius });
    if (wide && getFieldDistance(wide, entity.x, entity.y) !== null) field = wide;
  }

  const beforeDistance = getTargetDistance(field, targetX, targetY, entity.x, entity.y);
  const stallThreshold = Math.max(1, Number(pathing.stallThreshold || 6));
  const detourTicks = Math.max(0, Number(pathing.detourTicks || 4));
  const bfsRadius = Math.max(3, Number(pathing.bfsRadius || 10));

  const useDetour = Number(entity.pathDetourTicks || 0) > 0
    || Number(entity.pathStallTicks || 0) >= stallThreshold;

  if (useDetour && Number(entity.pathDetourTicks || 0) === 0 && detourTicks > 0) {
    entity.pathDetourTicks = detourTicks;
  }

  let moved = false;
  if (useDetour) {
    const step = findLocalPathStep(state, runtime, entity.x, entity.y, targetX, targetY, bfsRadius);
    if (step) {
      moved = applyMoveWithCooldown(entity, step.x, step.y, state, config);
    }
  }

  if (!moved) {
    moved = moveWithFieldStep(entity, targetX, targetY, runtime, state, config, field, fieldConfig, key);
  }

  const afterDistance = getTargetDistance(field, targetX, targetY, entity.x, entity.y);
  if (moved && afterDistance < beforeDistance) {
    entity.pathStallTicks = 0;
  } else if (!moved && Number(entity.moveCooldown || 0) > 0) {
    // Cooling down from slow terrain; do not count as a stall.
  } else {
    entity.pathStallTicks = Number(entity.pathStallTicks || 0) + 1;
  }

  if (Number(entity.pathDetourTicks || 0) > 0 && useDetour) {
    entity.pathDetourTicks = Math.max(0, Number(entity.pathDetourTicks || 0) - 1);
  }

  return moved;
}

// Apply a move and record terrain cooldown data.
function applyMoveWithCooldown(entity, x, y, state, config) {
  const fromX = entity.x;
  const fromY = entity.y;
  const dx = x - fromX;
  const dy = y - fromY;
  if (dx === 0 && dy === 0) {
    return false;
  }
  updateOccupancyOnMove(state, fromX, fromY, x, y);
  entity.lastMoveDx = dx;
  entity.lastMoveDy = dy;
  entity.x = x;
  entity.y = y;
  const delay = getTerrainMoveDelay(state, config, x, y);
  if (delay > 0) {
    entity.moveCooldown = delay;
  }
  return true;
}

// Choose a potential-field step toward the target.
function moveWithFieldStep(entity, targetX, targetY, runtime, state, config, field, fieldConfig, pathKey) {
  const candidates = [
    { x: entity.x, y: entity.y },
    { x: entity.x + 1, y: entity.y },
    { x: entity.x - 1, y: entity.y },
    { x: entity.x, y: entity.y + 1 },
    { x: entity.x, y: entity.y - 1 },
  ].filter((pos) => {
    if (pos.x < 0 || pos.y < 0 || pos.x >= runtime.gridWidth || pos.y >= runtime.gridHeight) {
      return false;
    }
    return isWalkableTile(state, pos.x, pos.y);
  });

  if (candidates.length === 0) {
    return false;
  }

  const currentTargetDistance = getTargetDistance(field, targetX, targetY, entity.x, entity.y);
  const roadAffinity = fieldConfig.roadAffinity || null;
  const useRoadAffinity = Boolean(
    roadAffinity
      && roadAffinity.enabled
      && currentTargetDistance >= roadAffinity.minTargetDistance,
  );
  const guardedRouting = roadAffinity && roadAffinity.enabled && roadAffinity.routingMode === 'cost_guarded'
    && !isProtectedRoadGather(entity, roadAffinity.protectedGatherResources)
    && !(entity.underrealmDuty && entity.underrealmDuty.active !== false);
  const canChooseRoad = useRoadAffinity && guardedRouting;
  const connections = guardedRouting && roadAffinity.completedConnectionsOnly
    ? getRoadTargetConnections(state, targetX, targetY, roadAffinity.destinationRadius, roadAffinity.regionalNetworkOnly) : null;
  const isRoutingRoad = (x, y) => connections
    ? isTargetConnectedRoadCell(state, x, y, connections) : isRoadTravelCell(state, x, y);
  const costGuarded = canChooseRoad
    && (!roadAffinity.continuationOnly || isRoutingRoad(entity.x, entity.y));
  const targetCrowdExemption = guardedRouting && roadAffinity.targetCrowdExemption
    && (roadAffinity.wholeTripProtection || isRoadTravelCell(state, entity.x, entity.y))
    && entity.roadRoute?.targetKey === pathKey && entity.roadRoute.jobId === (entity.job?.id || null)
    && (entity.job || String(pathKey).startsWith('home:'));
  const occupancy = fieldConfig.crowdWeight > 0 || guardedRouting ? ensureOccupancyMap(state, runtime) : null;
  const roadDistanceMap = useRoadAffinity && roadAffinity.routingMode !== 'cost_guarded'
    ? ensureRoadDistanceMap(state, runtime) : null;
  const scored = [];
  let bestCost = Infinity;
  const inWindow = fieldConfig.stayInWindow && getFieldDistance(field, entity.x, entity.y) !== null;

  for (const pos of candidates) {
    if (inWindow && getFieldDistance(field, pos.x, pos.y) === null) continue;
    const dist = getTargetDistance(field, targetX, targetY, pos.x, pos.y);
    let cost = dist;
    const delay = getTerrainMoveDelay(state, config, pos.x, pos.y);
    const crowd = occupancy ? getOccupancyCount(occupancy, pos.x, pos.y, entity) : 0;

    // On a travel-time field a step costs the full delay of the cell it enters (the field counts the rest).
    cost += delay;

    if (occupancy && fieldConfig.crowdWeight > 0) {
      if (crowd > 0 && !(targetCrowdExemption && pos.x === targetX && pos.y === targetY)) {
        cost += fieldConfig.crowdWeight * crowd;
      }
    }

    if (roadDistanceMap && roadDistanceMap.hasRoad && roadAffinity) {
      const roadType = getRoadOverlayType(state, pos.x, pos.y);
      if (roadType) {
        cost -= roadAffinity.onRoadBonus;
      } else if (roadAffinity.offRoadPenalty > 0) {
        const roadDistance = getRoadDistance(roadDistanceMap, pos.x, pos.y);
        if (roadDistance !== null) {
          const overflow = Math.max(
            0,
            roadDistance - roadAffinity.offRoadGraceDistance,
          );
          if (overflow > 0) {
            const capped = Math.min(overflow, roadAffinity.maxDistancePenalty);
            cost += roadAffinity.offRoadPenalty * capped;
          }
        }
      }
    }

    if (pos.x === entity.x && pos.y === entity.y) {
      cost += fieldConfig.stayPenalty;
    }

    const lastDx = Number(entity.lastMoveDx);
    const lastDy = Number(entity.lastMoveDy);
    const dx = pos.x - entity.x;
    const dy = pos.y - entity.y;
    if (fieldConfig.inertiaWeight > 0 && dx === lastDx && dy === lastDy && (dx !== 0 || dy !== 0)) {
      cost -= fieldConfig.inertiaWeight;
    }

    if (cost < bestCost) {
      bestCost = cost;
    }
    scored.push({ x: pos.x, y: pos.y, cost, distance: dist, delay, crowd,
      road: guardedRouting && isRoutingRoad(pos.x, pos.y) });
  }

  if (scored.length === 0) {
    return false;
  }

  let pick = null;
  if (fieldConfig.temperature <= 0) {
    const best = scored.filter((pos) => pos.cost === bestCost);
    pick = best[Math.floor(Math.random() * best.length)];
  } else {
    const scale = Math.max(0.05, fieldConfig.temperature);
    let total = 0;
    for (const pos of scored) {
      const weight = Math.exp(-(pos.cost - bestCost) / scale);
      pos.weight = weight;
      total += weight;
    }
    if (total > 0) {
      let roll = Math.random() * total;
      for (const pos of scored) {
        roll -= pos.weight || 0;
        if (roll <= 0) {
          pick = pos;
          break;
        }
      }
    }
    if (!pick) {
      pick = scored[Math.floor(Math.random() * scored.length)];
    }
  }

  if (!pick) {
    return false;
  }
  if (costGuarded) {
    const ordinary = pick;
    const approveRoad = (candidate) =>
      hasProgressingRoadContinuation(candidate, roadAffinity.minimumRoadSteps, (x, y) => {
        if (x < 0 || y < 0 || x >= runtime.gridWidth || y >= runtime.gridHeight
          || !isRoutingRoad(x, y) || !isWalkableTile(state, x, y)) return null;
        return { road: true, distance: getTargetDistance(field, targetX, targetY, x, y),
          delay: getTerrainMoveDelay(state, config, x, y),
          crowd: occupancy ? getOccupancyCount(occupancy, x, y, entity) : 0 };
      }, ordinary.delay, ordinary.crowd);
    pick = chooseCostGuardedRoadStep(scored, ordinary, currentTargetDistance, approveRoad,
      roadAffinity.minimumCostImprovement, roadAffinity.preserveProgressingSteps);
    if (pick !== ordinary || (roadAffinity.wholeTripProtection && !entity.roadRoute
      && pick.road && pick.distance < currentTargetDistance && approveRoad(pick))) {
      const observer = getMovementObserver(state);
      if (observer && !entity.roadRoute) {
        observer.movement.roadTripsStarted += 1;
        if (observer.movement.firstRoadTripTick === null) observer.movement.firstRoadTripTick = state.tick;
      }
      entity.roadRoute = { targetKey: pathKey, jobId: entity.job?.id || null };
    }
    const observer = getMovementObserver(state);
    if (observer) {
      observer.movement.roadEvaluations += 1;
      if (pick !== ordinary) observer.movement.roadSubstitutions += 1;
    }
  }
  if (guardedRouting && roadAffinity.wholeTripProtection
    && entity.roadRoute?.targetKey === pathKey && entity.roadRoute.jobId === (entity.job?.id || null)) {
    const ordinary = pick;
    pick = chooseProtectedRoadTripStep(scored, ordinary, currentTargetDistance);
    const observer = getMovementObserver(state);
    if (observer && pick !== ordinary) observer.movement.roadProgressProtections += 1;
  }
  return applyMoveWithCooldown(entity, pick.x, pick.y, state, config);
}

// Pick a candidate move while preserving movement inertia when useful.
function pickMoveWithInertia(entity, candidates, targetX, targetY, currentDistance) {
  if (!candidates || candidates.length === 0) {
    return null;
  }
  const lastDx = Number(entity.lastMoveDx);
  const lastDy = Number(entity.lastMoveDy);
  let available = candidates;
  if (Number.isFinite(lastDx) && Number.isFinite(lastDy) && (lastDx !== 0 || lastDy !== 0)) {
    const noBacktrack = candidates.filter(
      (pos) => (pos.x - entity.x) !== -lastDx || (pos.y - entity.y) !== -lastDy,
    );
    if (noBacktrack.length > 0) {
      available = noBacktrack;
    }
  }
  const hasTarget = Number.isFinite(targetX) && Number.isFinite(targetY) && Number.isFinite(currentDistance);
  if (Number.isFinite(lastDx) && Number.isFinite(lastDy) && (lastDx !== 0 || lastDy !== 0)) {
    const inertia = available.filter((pos) => (pos.x - entity.x) === lastDx && (pos.y - entity.y) === lastDy);
    if (inertia.length > 0 && hasTarget) {
      const dist = Math.abs(targetX - inertia[0].x) + Math.abs(targetY - inertia[0].y);
      if (dist < currentDistance) {
        return inertia[Math.floor(Math.random() * inertia.length)];
      }
    } else if (inertia.length > 0 && !hasTarget) {
      return inertia[Math.floor(Math.random() * inertia.length)];
    }
  }
  return available[Math.floor(Math.random() * available.length)];
}

// Resolve field pathing parameters with safe defaults.
function getFieldConfig(pathing) {
  const field = pathing && pathing.field ? pathing.field : {};
  const roadAffinityRaw = field.roadAffinity && typeof field.roadAffinity === 'object'
    ? field.roadAffinity
    : {};
  const radius = Math.max(0, Math.floor(Number(field.radius ?? 0)));
  const ttlTicks = Math.max(0, Math.floor(Number(field.ttlTicks ?? 6)));
  const temperature = clamp(Number(field.temperature ?? 0.25), 0, 1);
  const crowdWeight = clamp(Number(field.crowdWeight ?? 0.2), 0, 1);
  const inertiaWeight = clamp(Number(field.inertiaWeight ?? 0.2), 0, 1);
  const stayPenalty = clamp(Number(field.stayPenalty ?? 0.3), 0, 1);
  const hasRoadAffinityConfig = Object.keys(roadAffinityRaw).length > 0;
  const roadAffinityEnabled = hasRoadAffinityConfig && roadAffinityRaw.enabled !== false;
  const roadAffinityMinTargetDistance = Math.max(0, Math.floor(Number(roadAffinityRaw.minTargetDistance)));
  const roadAffinityOnRoadBonus = clamp(Number(roadAffinityRaw.onRoadBonus), 0, 2);
  const roadAffinityOffRoadPenalty = clamp(Number(roadAffinityRaw.offRoadPenalty), 0, 2);
  const roadAffinityOffRoadGraceDistance = Math.max(0, Math.floor(Number(roadAffinityRaw.offRoadGraceDistance)));
  const roadAffinityMaxDistancePenalty = Math.max(0, Math.floor(Number(roadAffinityRaw.maxDistancePenalty)));
  return {
    radius,
    // A walker with a distance on the target's window field steps only to cells inside it: a cell outside has no
    // field distance and was scored by its straight distance, which a travel-time field always exceeds, so walkers
    // on the window's edge stepped out and were sent back by the wide field for ever (hard Ages study).
    stayInWindow: field.stayInWindow === true,
    ttlTicks,
    temperature,
    crowdWeight,
    inertiaWeight,
    stayPenalty,
    roadAffinity: {
      enabled: roadAffinityEnabled,
      routingMode: roadAffinityRaw.routing_mode === 'cost_guarded' ? 'cost_guarded' : 'attraction',
      targetCrowdExemption: roadAffinityRaw.target_crowd_exemption === true,
      wholeTripProtection: roadAffinityRaw.whole_trip_protection === true,
      completedConnectionsOnly: roadAffinityRaw.completed_connections_only === true,
      regionalNetworkOnly: roadAffinityRaw.regional_network_only === true,
      protectedGatherResources: Array.isArray(roadAffinityRaw.protected_gather_resources)
        ? roadAffinityRaw.protected_gather_resources : [],
      destinationRadius: Math.max(0, Math.min(16, Math.floor(Number(roadAffinityRaw.destination_radius ?? 3)) || 0)),
      minimumRoadSteps: Math.max(1, Math.min(8, Math.floor(Number(roadAffinityRaw.minimum_road_steps)) || 1)),
      minimumCostImprovement: clamp(Number(roadAffinityRaw.minimum_cost_improvement) || 0, 0, 2),
      continuationOnly: roadAffinityRaw.road_continuation_only === true,
      preserveProgressingSteps: roadAffinityRaw.preserve_progressing_steps === true,
      minTargetDistance: roadAffinityMinTargetDistance,
      onRoadBonus: roadAffinityOnRoadBonus,
      offRoadPenalty: roadAffinityOffRoadPenalty,
      offRoadGraceDistance: roadAffinityOffRoadGraceDistance,
      maxDistancePenalty: roadAffinityMaxDistancePenalty,
    },
  };
}

// Find cached path field for a target, rebuilding when stale.
function getPathField(state, runtime, targetX, targetY, key, fieldConfig) {
  if (!state || !runtime || fieldConfig.radius <= 0) {
    return null;
  }
  const ttlTicks = Math.max(0, Number(fieldConfig.ttlTicks || 0));
  const delays = fieldConfig.delays || null;
  const delayKey = delays ? delays.key : '';
  if (ttlTicks <= 0) {
    return buildPathField(state, runtime, targetX, targetY, fieldConfig.radius, delays);
  }
  const tick = Number(state.tick || 0);
  const pathing = ensurePathingState(state);
  const fields = pathing.fields;
  const existing = fields[key];
  const sameTarget = existing
    && existing.targetX === targetX
    && existing.targetY === targetY
    && existing.radius === fieldConfig.radius
    && (existing.delayKey || '') === delayKey
    && existing.width === runtime.gridWidth
    && existing.height === runtime.gridHeight;
  if (sameTarget && tick - existing.builtTick <= ttlTicks) {
    existing.lastUsed = tick;
    return existing;
  }
  const built = buildPathField(state, runtime, targetX, targetY, fieldConfig.radius, delays);
  if (!built) {
    if (fields[key]) {
      delete fields[key];
    }
    return null;
  }
  built.targetX = targetX;
  built.targetY = targetY;
  built.radius = fieldConfig.radius;
  if (delayKey) built.delayKey = delayKey;
  built.builtTick = tick;
  built.lastUsed = tick;
  fields[key] = built;
  if (pathing.lastFieldPruneTick !== tick) {
    prunePathFields(fields, tick, ttlTicks);
    pathing.lastFieldPruneTick = tick;
  }
  return built;
}

// Remove stale path fields from cache.
function prunePathFields(fields, tick, ttlTicks) {
  if (!fields || ttlTicks <= 0) {
    return;
  }
  const expiry = ttlTicks * 2;
  for (const [key, entry] of Object.entries(fields)) {
    if (!entry || Number.isFinite(entry.lastUsed) === false) {
      delete fields[key];
      continue;
    }
    if (tick - entry.lastUsed > expiry) {
      delete fields[key];
    }
  }
  const keys = Object.keys(fields);
  if (keys.length <= MAX_PATH_FIELD_CACHE_ENTRIES) {
    return;
  }
  keys
    .sort(
      (a, b) => Number((fields[a] && fields[a].lastUsed) || 0)
        - Number((fields[b] && fields[b].lastUsed) || 0),
    )
    .slice(0, keys.length - MAX_PATH_FIELD_CACHE_ENTRIES)
    .forEach((key) => {
      delete fields[key];
    });
}

// Build a BFS distance field centered on the target.
function buildPathField(state, runtime, targetX, targetY, radius, delays = null) {
  recordPathRebuild(state, 'field');
  const width = runtime.gridWidth;
  const height = runtime.gridHeight;
  const safeRadius = Math.max(1, Math.floor(Number(radius || 0)));
  if (safeRadius <= 0 || width <= 0 || height <= 0) {
    return null;
  }

  const anchorX = clamp(Math.floor(Number(targetX || 0)), 0, width - 1);
  const anchorY = clamp(Math.floor(Number(targetY || 0)), 0, height - 1);
  if (!isWalkableTile(state, anchorX, anchorY)) {
    return null;
  }

  const minX = Math.max(0, anchorX - safeRadius);
  const maxX = Math.min(width - 1, anchorX + safeRadius);
  const minY = Math.max(0, anchorY - safeRadius);
  const maxY = Math.min(height - 1, anchorY + safeRadius);
  const localWidth = maxX - minX + 1;
  const localHeight = maxY - minY + 1;
  const total = localWidth * localHeight;
  if (total <= 0) {
    return null;
  }

  // A field depends only on the walkability grid, the anchor and the window, so identical requests
  // reuse one BFS (gather jobs share a key but send each dwarf to its own cell, which used to rebuild
  // the same fields hundreds of times per tick). Callers always get their own distances array.
  const walkableGrid = state && state.terrain && state.terrain.walkable;
  const memo = walkableGrid ? getFieldMemo(walkableGrid) : null;
  const memoKey = memo ? `${anchorX},${anchorY},${minX},${minY},${maxX},${maxY}${delays ? `|${delays.key}` : ''}` : null;
  const cached = memo ? memo.get(memoKey) : null;
  if (cached) {
    return { minX, minY, width: localWidth, height: localHeight, distances: cached.slice() };
  }

  if (delays) {
    const travel = buildTravelTimes(state, anchorX, anchorY, minX, minY, localWidth, localHeight, delays);
    if (memo) {
      if (memo.size >= MAX_FIELD_MEMO_ENTRIES) memo.delete(memo.keys().next().value);
      memo.set(memoKey, travel.slice());
    }
    return { minX, minY, width: localWidth, height: localHeight, distances: travel };
  }

  const distances = new Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const targetIndex = (anchorY - minY) * localWidth + (anchorX - minX);
  distances[targetIndex] = 0;
  queue[tail++] = targetIndex;

  // Allocation-free BFS; neighbor order (+x, -x, +y, -y) is kept for determinism.
  // Walkability is precomputed once per local window (1 = walkable) to keep the hot loop branch-light.
  const walkable = state && state.terrain && state.terrain.walkable;
  const open = new Uint8Array(total);
  for (let y = minY; y <= maxY; y += 1) {
    const row = walkable ? walkable[y] : null;
    const base = (y - minY) * localWidth - minX;
    for (let x = minX; x <= maxX; x += 1) {
      const isOpen = walkable ? (!row || Boolean(row[x])) : isWalkableTile(state, x, y);
      open[base + x] = isOpen ? 1 : 0;
    }
  }

  while (head < tail) {
    const index = queue[head++];
    const lx = index % localWidth;
    const ly = (index - lx) / localWidth;
    const nextDist = distances[index] + 1;
    if (lx + 1 < localWidth) {
      const next = index + 1;
      if (open[next] === 1 && distances[next] === -1) {
        distances[next] = nextDist;
        queue[tail++] = next;
      }
    }
    if (lx > 0) {
      const next = index - 1;
      if (open[next] === 1 && distances[next] === -1) {
        distances[next] = nextDist;
        queue[tail++] = next;
      }
    }
    if (ly + 1 < localHeight) {
      const next = index + localWidth;
      if (open[next] === 1 && distances[next] === -1) {
        distances[next] = nextDist;
        queue[tail++] = next;
      }
    }
    if (ly > 0) {
      const next = index - localWidth;
      if (open[next] === 1 && distances[next] === -1) {
        distances[next] = nextDist;
        queue[tail++] = next;
      }
    }
  }

  if (memo) {
    if (memo.size >= MAX_FIELD_MEMO_ENTRIES) {
      memo.delete(memo.keys().next().value);
    }
    memo.set(memoKey, distances.slice());
  }
  return {
    minX,
    minY,
    width: localWidth,
    height: localHeight,
    distances,
  };
}

// Terrain move delays of `display.terrain.movementDelay` (whole ticks, as getTerrainMoveDelay reads them), with a key;
// with `waterCrossing` on, the rivers' fords and the lakes' swims of the season (none on the ice).
function getTerrainDelays(config, state = null) {
  const terrainConfig = (config && config.display && config.display.terrain) || {};
  const raw = terrainConfig.movementDelay || {};
  const byType = {};
  // The shallow sea is waded (FISHING.md 5.1), only with the sea as salt water on.
  const sea = seaSettings(terrainConfig.relief);
  const entries = Object.entries(raw);
  if (sea.terrain && sea.wadeDelay > 0) entries.push([SEA, sea.wadeDelay]);
  const crossing = getWaterCrossingSettings(config);
  if (crossing.enabled) {
    const frozen = isFrozenSeason(crossing, state && state.season && state.season.name);
    for (const type of ['river', 'lake']) {
      const index = entries.findIndex(([name]) => name === type);
      if (index >= 0) entries.splice(index, 1);
      entries.push([type, crossingDelay(crossing, type, frozen)]);
    }
  }
  // Bridges are walked dry: the travel times read the roads, so the key carries the bridges' version (a road off the
  // water changes no travel time).
  const bridges = crossing.enabled && state && state.roads && Array.isArray(state.roads.types) ? state.roads.types : null;
  for (const [type, value] of entries) {
    const delay = Math.max(0, Math.floor(Number(value || 0)));
    if (delay > 0) byType[type] = delay;
  }
  const base = Object.keys(byType).sort().map((type) => `${type}:${byType[type]}`).join(',') || 'flat';
  const key = bridges ? `${base}|bridges:${Number(state.roads.bridgeVersion || 0)}` : base;
  return bridges ? { byType, key, bridges } : { byType, key };
}

// Travel time to the anchor from every cell of a window (Dijkstra; a step costs 1 plus the delay of the cell it
// enters), -1 where the anchor cannot be reached. Distances are unique, so the result does not depend on queue order.
function buildTravelTimes(state, anchorX, anchorY, minX, minY, localWidth, localHeight, delays) {
  const total = localWidth * localHeight;
  const types = state && state.terrain && state.terrain.types;
  const walkable = state && state.terrain && state.terrain.walkable;
  const open = new Uint8Array(total);
  const cost = new Int32Array(total);
  for (let ly = 0; ly < localHeight; ly += 1) {
    const y = ly + minY;
    const row = walkable ? walkable[y] : null;
    const typeRow = types ? types[y] : null;
    for (let lx = 0; lx < localWidth; lx += 1) {
      const x = lx + minX;
      const index = ly * localWidth + lx;
      open[index] = (walkable ? (!row || Boolean(row[x])) : isWalkableTile(state, x, y)) ? 1 : 0;
      cost[index] = delays.bridges && delays.bridges[y] && delays.bridges[y][x] === 'bridge'
        ? 1 : 1 + (typeRow ? (delays.byType[typeRow[x]] || 0) : 0);
    }
  }
  const distances = new Array(total).fill(-1);
  const best = new Float64Array(total).fill(Infinity);
  // Binary heap of (distance, index); every cell enters at most four times.
  const heapD = new Float64Array(total * 4 + 4);
  const heapI = new Int32Array(total * 4 + 4);
  let size = 0;
  const push = (d, i) => {
    let k = size;
    size += 1;
    while (k > 0) {
      const parent = (k - 1) >> 1;
      if (heapD[parent] <= d) break;
      heapD[k] = heapD[parent];
      heapI[k] = heapI[parent];
      k = parent;
    }
    heapD[k] = d;
    heapI[k] = i;
  };
  const pop = () => {
    const top = heapI[0];
    size -= 1;
    const lastD = heapD[size];
    const lastI = heapI[size];
    let k = 0;
    for (;;) {
      let child = 2 * k + 1;
      if (child >= size) break;
      if (child + 1 < size && heapD[child + 1] < heapD[child]) child += 1;
      if (heapD[child] >= lastD) break;
      heapD[k] = heapD[child];
      heapI[k] = heapI[child];
      k = child;
    }
    heapD[k] = lastD;
    heapI[k] = lastI;
    return top;
  };
  const start = (anchorY - minY) * localWidth + (anchorX - minX);
  best[start] = 0;
  push(0, start);
  while (size > 0) {
    const d = heapD[0];
    const index = pop();
    if (distances[index] !== -1) continue;
    distances[index] = d;
    const lx = index % localWidth;
    const ly = (index - lx) / localWidth;
    // A neighbour reaches the anchor through this cell for this cell's entry cost.
    const step = d + cost[index];
    if (lx + 1 < localWidth) visitTravel(index + 1, step, open, distances, best, push);
    if (lx > 0) visitTravel(index - 1, step, open, distances, best, push);
    if (ly + 1 < localHeight) visitTravel(index + localWidth, step, open, distances, best, push);
    if (ly > 0) visitTravel(index - localWidth, step, open, distances, best, push);
  }
  return distances;
}

// Relax one neighbour of the travel-time search.
function visitTravel(next, step, open, distances, best, push) {
  if (open[next] === 1 && distances[next] === -1 && step < best[next]) {
    best[next] = step;
    push(step, next);
  }
}

// Travel times from a cell over the whole map (a memoized field), or null when the cell is not walkable.
function getTravelField(state, config, x, y) {
  const types = state && state.terrain && state.terrain.types;
  if (!types || !types.length) return null;
  const width = types[0].length;
  const height = types.length;
  return buildPathField(state, { gridWidth: width, gridHeight: height }, x, y, Math.max(width, height), getTerrainDelays(config, state));
}

// Travel time to a cell on a field from getTravelField (null when it cannot be reached).
function getTravelTime(field, x, y) {
  return getFieldDistance(field, x, y);
}

// Per-walkability-grid memo of BFS distance arrays (pure cache: eviction never changes results).
function getFieldMemo(walkableGrid) {
  let memo = fieldMemos.get(walkableGrid);
  if (!memo) {
    memo = new Map();
    fieldMemos.set(walkableGrid, memo);
  }
  return memo;
}

// Resolve distance to target using field data when available.
function getTargetDistance(field, targetX, targetY, x, y) {
  const fieldDistance = getFieldDistance(field, x, y);
  if (fieldDistance !== null) {
    return fieldDistance;
  }
  return Math.abs(targetX - x) + Math.abs(targetY - y);
}

// Read a cached distance from a field.
function getFieldDistance(field, x, y) {
  if (!field) {
    return null;
  }
  if (x < field.minX || y < field.minY || x >= field.minX + field.width || y >= field.minY + field.height) {
    return null;
  }
  const index = (y - field.minY) * field.width + (x - field.minX);
  const value = field.distances[index];
  if (value === -1 || value === undefined) {
    return null;
  }
  return value;
}

// Ensure pathing state container exists.
function ensurePathingState(state) {
  if (!state) {
    return {
      fields: {},
      occupancy: null,
      roadDistance: null,
      lastFieldPruneTick: Number.NaN,
    };
  }
  if (!state.pathing) {
    state.pathing = {
      fields: {},
      occupancy: null,
      roadDistance: null,
      lastFieldPruneTick: Number.NaN,
    };
  } else if (!state.pathing.fields) {
    state.pathing.fields = {};
  }
  if (state.pathing.roadDistance === undefined) {
    state.pathing.roadDistance = null;
  }
  if (state.pathing.lastFieldPruneTick === undefined) {
    state.pathing.lastFieldPruneTick = Number.NaN;
  }
  return state.pathing;
}

// Build or reuse a per-tick occupancy map for dwarves.
function ensureOccupancyMap(state, runtime) {
  if (!state || !runtime) {
    return null;
  }
  const width = runtime.gridWidth;
  const height = runtime.gridHeight;
  if (width <= 0 || height <= 0) {
    return null;
  }
  const tick = Number(state.tick || 0);
  const pathing = ensurePathingState(state);
  const existing = pathing.occupancy;
  if (existing && existing.tick === tick && existing.width === width && existing.height === height) {
    return existing;
  }

  const total = width * height;
  const counts = new Array(total).fill(0);
  const dwarves = state.dwarves || [];
  for (const dwarf of dwarves) {
    const x = Number(dwarf.x);
    const y = Number(dwarf.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      continue;
    }
    if (x < 0 || y < 0 || x >= width || y >= height) {
      continue;
    }
    counts[y * width + x] += 1;
  }

  const merchant = state.merchant;
  if (merchant && merchant.phase && merchant.phase !== 'idle') {
    const x = Number(merchant.x);
    const y = Number(merchant.y);
    if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < width && y < height) {
      counts[y * width + x] += 1;
    }
  }

  const raid = state.raid;
  if (raid && raid.active && Array.isArray(raid.beasts)) {
    for (const beast of raid.beasts) {
      const x = Number(beast.x);
      const y = Number(beast.y);
      if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < width && y < height) {
        counts[y * width + x] += 1;
      }
    }
  }

  const occupancy = {
    tick,
    width,
    height,
    counts,
  };
  pathing.occupancy = occupancy;
  return occupancy;
}

// Read the number of dwarves occupying a tile, excluding the mover.
function getOccupancyCount(occupancy, x, y, entity) {
  if (!occupancy) {
    return 0;
  }
  const width = occupancy.width;
  const height = occupancy.height;
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return 0;
  }
  let count = Number(occupancy.counts[y * width + x] || 0);
  if (entity && entity.x === x && entity.y === y) {
    count = Math.max(0, count - 1);
  }
  return count;
}

// Update occupancy map when an entity moves.
function updateOccupancyOnMove(state, fromX, fromY, toX, toY) {
  if (!state || !state.pathing || !state.pathing.occupancy) {
    return;
  }
  const occupancy = state.pathing.occupancy;
  const tick = Number(state.tick || 0);
  if (occupancy.tick !== tick) {
    return;
  }
  const width = occupancy.width;
  const height = occupancy.height;
  if (fromX >= 0 && fromY >= 0 && fromX < width && fromY < height) {
    const fromIndex = fromY * width + fromX;
    occupancy.counts[fromIndex] = Math.max(0, Number(occupancy.counts[fromIndex] || 0) - 1);
  }
  if (toX >= 0 && toY >= 0 && toX < width && toY < height) {
    const toIndex = toY * width + toX;
    occupancy.counts[toIndex] = Number(occupancy.counts[toIndex] || 0) + 1;
  }
}

// Return the road overlay type at a tile, if any.
function getRoadOverlayType(state, x, y) {
  const roads = state && state.roads;
  if (!roads || !Array.isArray(roads.types)) {
    return null;
  }
  const row = roads.types[y];
  if (!row) {
    return null;
  }
  const type = row[x];
  if (type === 'road' || type === 'bridge' || type === 'ford') {
    return type;
  }
  return null;
}

// Build or reuse a road-distance map used by movement road affinity.
function ensureRoadDistanceMap(state, runtime) {
  if (!state || !runtime) {
    return null;
  }
  const width = runtime.gridWidth;
  const height = runtime.gridHeight;
  if (width <= 0 || height <= 0) {
    return null;
  }

  const pathing = ensurePathingState(state);
  const existing = pathing.roadDistance;
  const roads = state.roads;
  const hasRoadOverlay = Boolean(
    roads
      && Array.isArray(roads.types)
      && roads.width === width
      && roads.height === height,
  );
  const roadVersion = hasRoadOverlay
    ? Math.max(0, Number(roads.version || 0))
    : -1;
  if (
    existing
    && existing.width === width
    && existing.height === height
    && Number(existing.roadVersion) === roadVersion
  ) {
    return existing;
  }
  if (!hasRoadOverlay) {
    recordPathRebuild(state, 'road');
    const emptyRoadDistance = {
      width,
      height,
      hasRoad: false,
      distances: null,
      roadVersion,
    };
    pathing.roadDistance = emptyRoadDistance;
    return emptyRoadDistance;
  }

  recordPathRebuild(state, 'road');
  const total = width * height;
  const distances = new Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  let hasRoad = false;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!getRoadOverlayType(state, x, y)) {
        continue;
      }
      const index = y * width + x;
      if (distances[index] !== -1) {
        continue;
      }
      distances[index] = 0;
      queue[tail++] = index;
      hasRoad = true;
    }
  }

  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = Math.floor(index / width);
    const nextDistance = distances[index] + 1;
    const neighbors = [
      { x: x + 1, y },
      { x: x - 1, y },
      { x, y: y + 1 },
      { x, y: y - 1 },
    ];
    for (const next of neighbors) {
      if (next.x < 0 || next.y < 0 || next.x >= width || next.y >= height) {
        continue;
      }
      const nextIndex = next.y * width + next.x;
      if (distances[nextIndex] !== -1) {
        continue;
      }
      distances[nextIndex] = nextDistance;
      queue[tail++] = nextIndex;
    }
  }

  const roadDistance = {
    width,
    height,
    hasRoad,
    distances,
    roadVersion,
  };
  pathing.roadDistance = roadDistance;
  return roadDistance;
}

// Read the Manhattan distance from a tile to the nearest road tile.
function getRoadDistance(roadDistance, x, y) {
  if (!roadDistance || roadDistance.hasRoad !== true) {
    return null;
  }
  if (x < 0 || y < 0 || x >= roadDistance.width || y >= roadDistance.height) {
    return null;
  }
  const index = y * roadDistance.width + x;
  const value = Number(roadDistance.distances[index]);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

// Run a local BFS to find a nearby path step.
function findLocalPathStep(state, runtime, startX, startY, targetX, targetY, radius) {
  const width = runtime.gridWidth;
  const height = runtime.gridHeight;
  if (startX === targetX && startY === targetY) {
    return null;
  }

  const maxRadius = Math.max(1, Math.floor(radius || 0));
  const minX = Math.max(0, startX - maxRadius);
  const maxX = Math.min(width - 1, startX + maxRadius);
  const minY = Math.max(0, startY - maxRadius);
  const maxY = Math.min(height - 1, startY + maxRadius);
  const localWidth = maxX - minX + 1;
  const localHeight = maxY - minY + 1;
  if (localWidth <= 0 || localHeight <= 0) {
    return null;
  }

  const total = localWidth * localHeight;
  const visited = new Array(total).fill(false);
  const parent = new Array(total).fill(-1);
  const queue = new Array(total);
  let head = 0;
  let tail = 0;

  const toIndex = (x, y) => (y - minY) * localWidth + (x - minX);
  const toCoord = (index) => ({
    x: (index % localWidth) + minX,
    y: Math.floor(index / localWidth) + minY,
  });

  const startIndex = toIndex(startX, startY);
  queue[tail++] = startIndex;
  visited[startIndex] = true;

  let targetIndex = -1;
  let bestIndex = startIndex;
  let bestDistance = Math.abs(targetX - startX) + Math.abs(targetY - startY);

  while (head < tail) {
    const index = queue[head++];
    const pos = toCoord(index);
    const dist = Math.abs(targetX - pos.x) + Math.abs(targetY - pos.y);
    if (dist < bestDistance) {
      bestDistance = dist;
      bestIndex = index;
    }
    if (pos.x === targetX && pos.y === targetY) {
      targetIndex = index;
      break;
    }

    const neighbors = [
      { x: pos.x + 1, y: pos.y },
      { x: pos.x - 1, y: pos.y },
      { x: pos.x, y: pos.y + 1 },
      { x: pos.x, y: pos.y - 1 },
    ];
    for (const next of neighbors) {
      if (next.x < minX || next.x > maxX || next.y < minY || next.y > maxY) {
        continue;
      }
      if (!isWalkableTile(state, next.x, next.y)) {
        continue;
      }
      const nextIndex = toIndex(next.x, next.y);
      if (visited[nextIndex]) {
        continue;
      }
      visited[nextIndex] = true;
      parent[nextIndex] = index;
      queue[tail++] = nextIndex;
    }
  }

  const goalIndex = targetIndex !== -1 ? targetIndex : bestIndex;
  if (goalIndex === startIndex) {
    return null;
  }

  let current = goalIndex;
  let prev = parent[current];
  if (prev === -1) {
    return null;
  }
  while (prev !== startIndex && prev !== -1) {
    current = prev;
    prev = parent[current];
  }
  if (prev === -1) {
    return null;
  }
  return toCoord(current);
}

// Move a dwarf with random wandering choices.
function moveDwarf(dwarf, runtime, state, config) {
  if (runtime.gridWidth <= 0 || runtime.gridHeight <= 0) {
    return;
  }

  if (shouldPauseForMoveCooldown(dwarf)) {
    return;
  }

  const dirs = [
    { dx: 0, dy: 0 },
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
  ];
  const candidates = dirs
    .map((dir) => ({
      x: dwarf.x + dir.dx,
      y: dwarf.y + dir.dy,
    }))
    .filter((pos) => {
      if (pos.x < 0 || pos.y < 0 || pos.x >= runtime.gridWidth || pos.y >= runtime.gridHeight) {
        return false;
      }
      return isWalkableTile(state, pos.x, pos.y);
    });
  if (candidates.length === 0) {
    return;
  }
  const pick = pickMoveWithInertia(dwarf, candidates);
  if (pick) {
    applyMoveWithCooldown(dwarf, pick.x, pick.y, state, config);
  }
}

// Decrement movement cooldown and report whether movement is blocked.
function shouldPauseForMoveCooldown(entity) {
  const cooldown = Math.max(0, Number(entity.moveCooldown || 0));
  if (cooldown <= 0) {
    return false;
  }
  entity.moveCooldown = cooldown - 1;
  return true;
}

// Find a walkable tile near an anchor within a Manhattan radius.
function findNearbyWalkablePosition(state, runtime, anchorX, anchorY, radius, attempts) {
  const width = runtime.gridWidth;
  const height = runtime.gridHeight;
  if (width <= 0 || height <= 0) {
    return null;
  }
  const maxRadius = Math.max(0, Math.floor(Number(radius || 0)));
  if (maxRadius <= 0) {
    return null;
  }
  const maxAttempts = Math.max(1, Math.floor(Number(attempts || 0)));
  const originX = clamp(Math.floor(Number(anchorX || 0)), 0, width - 1);
  const originY = clamp(Math.floor(Number(anchorY || 0)), 0, height - 1);
  for (let i = 0; i < maxAttempts; i += 1) {
    const dx = randomBetween(-maxRadius, maxRadius);
    const dy = randomBetween(-maxRadius, maxRadius);
    if (dx === 0 && dy === 0) {
      continue;
    }
    if (Math.abs(dx) + Math.abs(dy) > maxRadius) {
      continue;
    }
    const x = originX + dx;
    const y = originY + dy;
    if (x < 0 || y < 0 || x >= width || y >= height) {
      continue;
    }
    if (!isWalkableTile(state, x, y)) {
      continue;
    }
    return { x, y };
  }
  return null;
}

// Find any walkable tile by random sampling.
function findAnyWalkablePosition(state, runtime) {
  const width = runtime.gridWidth;
  const height = runtime.gridHeight;
  const attempts = Math.max(50, width * height);
  for (let i = 0; i < attempts; i += 1) {
    const x = randomBetween(0, width - 1);
    const y = randomBetween(0, height - 1);
    if (isWalkableTile(state, x, y)) {
      return { x, y };
    }
  }
  return null;
}

// Find a walkable tile on a given map edge.
function findEdgeWalkablePosition(state, runtime, side) {
  const positions = getEdgePositions(runtime, side);
  if (positions.length === 0) {
    return null;
  }
  const candidates = positions.filter((pos) => isSpawnableTile(state, pos.x, pos.y));
  if (candidates.length === 0) {
    return null;
  }
  return candidates[Math.floor(Math.random() * candidates.length)];
}

// Find a spawnable position on a map edge with fallback.
function findEdgeSpawnPosition(state, runtime, side) {
  const positions = getEdgePositions(runtime, side);
  if (positions.length === 0) {
    return { x: 0, y: 0 };
  }

  const candidates = positions.filter((pos) => isSpawnableTile(state, pos.x, pos.y));
  if (candidates.length > 0) {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
  return findAnyWalkablePosition(state, runtime) || positions[Math.floor(Math.random() * positions.length)];
}

// Build positions along the edge of the map for a side.
function getEdgePositions(runtime, side) {
  const positions = [];
  if (runtime.gridWidth <= 0 || runtime.gridHeight <= 0) {
    return positions;
  }
  if (side === 'north' || side === 'south') {
    const y = side === 'north' ? 0 : runtime.gridHeight - 1;
    for (let x = 0; x < runtime.gridWidth; x += 1) {
      positions.push({ x, y });
    }
    return positions;
  }
  const x = side === 'west' ? 0 : runtime.gridWidth - 1;
  for (let y = 0; y < runtime.gridHeight; y += 1) {
    positions.push({ x, y });
  }
  return positions;
}

// Return the 8-neighborhood positions around a point.
function getAdjacentPositions(x, y) {
  return [
    { x: x + 1, y },
    { x: x - 1, y },
    { x, y: y + 1 },
    { x, y: y - 1 },
    { x: x + 1, y: y + 1 },
    { x: x + 1, y: y - 1 },
    { x: x - 1, y: y + 1 },
    { x: x - 1, y: y - 1 },
  ];
}

module.exports = {
  getWorldSpeed,
  worldStepsThisTick,
  moveTowards,
  moveTowardsStep,
  moveWithDetour,
  applyMoveWithCooldown,
  pickMoveWithInertia,
  findLocalPathStep,
  moveDwarf,
  shouldPauseForMoveCooldown,
  findNearbyWalkablePosition,
  findAnyWalkablePosition,
  findEdgeWalkablePosition,
  findEdgeSpawnPosition,
  getEdgePositions,
  getAdjacentPositions,
  getTravelField,
  getTravelTime,
};
