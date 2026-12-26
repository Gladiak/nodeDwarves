'use strict';

const { clamp } = require('../utils');
const { createScreen, composeLayers } = require('./screen');
const { TRANSPARENT_CELL } = require('./ansi_cells');
const { getShadowDim, CONTENT_START } = require('./panels/panel_frame');
const { buildGridBase } = require('./map/grid');
const { buildHeaderLines } = require('./header');
const { buildFooterLines, getBeastSymbol } = require('./panels/legend');
const { buildLegendPanel, applyLegendPanel } = require('./panels/legend_panel');
const { buildTelemetryPanel, applyTelemetryPanel } = require('../telemetry/telemetry_panel');
const { applyMapInsetPanel } = require('./panels/map_inset_panel');
const { buildStoryRibbon, applyStoryRibbon } = require('./panels/story_ribbon');
const { buildStoryFocusOverlay, applyStoryFocusOverlay } = require('./map/story_focus_overlay');
const { renderEpicConflicts } = require('./map/epic_conflicts');
const { livingStructureGlyph, applyLivingTerrain, renderFarmAnimals } = require('./map/living_map');
const { disasterColorKey, applyDisasterBackgrounds } = require('./map/disasters_view');
const { hardshipColorKey, dwarfWeak, sheafStacks } = require('./map/hardship_view');
const { wildHerdsView, herdColorKey } = require('./map/wild_herds');
const { boatsView, atSea, weirsView, iceHolesView, inOpenWater } = require('./map/fishery_view');
const { caravansView, shipsView, tradeRoadGlyphs, tradeRoadsView, tradeSignposts } = require('./map/trade_view');
const { t } = require('../i18n');
const { getColorConfig, applyColor } = require('./colors');
const { resolveDayNight, applyDayNight, nightPanelColors, frameLight } = require('./map/day_night');
const { resolveUnderrealmView, applyUnderrealmView, isRevealedOpenCell } = require('./map/underrealm_view');
const { resolveWeatherAtmosphere, applyWeatherClouds } = require('./map/weather_atmosphere');
const { resolveWeatherEffects, weatherParticleCell } = require('./map/weather_effects');
const { cartographySettings, keepGround } = require('./map/cartography');
const { formatMapLine } = require('./format');
const { buildKeyBarEdge, keyBarRegions, panelWheelKeys } = require('./panels/key_bar');
const { buildLensPanel, applyLensPanel } = require('./lens/lens_panel');
const { applyLensTheme, applyLensCursor } = require('./lens/lens_map');
const { canShowTip, buildTipPanel, applyTipPanel } = require('./panels/tip_panel');
const { buildInspectPanel, applyInspectPanel } = require('./panels/inspect');
const { buildWarriorPanel, applyWarriorPanel } = require('./panels/warrior_panel');
const { buildGuildPanel, applyGuildPanel } = require('./guild/guild_panel');
const { buildTradePanel, applyTradePanel } = require('./trade/trade_panel');
const { buildSavePanel, applySavePanel } = require('./panels/save_panel');
const { buildEventLogPanel, applyEventLogPanel } = require('./panels/event_log_panel');
const { applyTransitionMask, buildTransitionPanel, applyTransitionPanel } = require('./map/transition');
const { getTempleRenderTiles } = require('../simulation/culture/temple');
const {
  getMaxVisibleDwarves,
  selectPriorityVisibleDwarves,
  sortDwarvesByRenderPriority,
} = require('./map/dwarf_visibility');

// Resolve the currently active underrealm depth for rendering.
function getActiveUnderrealmDepth(state) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) {
    return 0;
  }
  const maxUnlockedDepth = Math.max(0, Math.floor(Number(underrealm.maxUnlockedDepth || 0)));
  const activeDepth = Math.max(0, Math.floor(Number(underrealm.activeDepth || 0)));
  return clamp(activeDepth, 0, maxUnlockedDepth);
}

// Resolve discovered underrealm gate tile for surface rendering.
function getUnderrealmGateRenderData(state, config) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) {
    return null;
  }
  const discovery = underrealm.discovery;
  if (!discovery || discovery.enabled === false || discovery.found !== true) {
    return null;
  }
  const gate = discovery.surfaceGate;
  if (!gate) {
    return null;
  }
  const x = Math.floor(Number(gate.x));
  const y = Math.floor(Number(gate.y));
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  const discoveryConfig = (config.underrealm && config.underrealm.discovery) || {};
  const symbol = String(discoveryConfig.symbol || 'O');
  const colorKey = String(discoveryConfig.color_key || 'underrealm_gate');
  return { x, y, symbol, colorKey };
}

// Resolve center symbol and color key for an external camp role.
function getExternalCampRenderStyle(symbols, role) {
  if (role === 'militia') {
    return {
      symbol: String(symbols.external_camp_militia || 'M'),
      colorKey: 'external_camp_militia',
    };
  }
  if (role === 'raider') {
    return {
      symbol: String(symbols.external_camp_raider || 'R'),
      colorKey: 'external_camp_raider',
    };
  }
  return {
    symbol: String(symbols.external_camp_trade || 'T'),
    colorKey: 'external_camp_trade',
  };
}

// Draw external camp role markers and caravans on the surface map.
function renderExternalCamps(grid, state, config, colors, symbols) {
  const external = state && state.externalCamps && typeof state.externalCamps === 'object'
    ? state.externalCamps
    : null;
  const externalConfig = config && config.externalCamps ? config.externalCamps : {};
  const camps = external && Array.isArray(external.camps) ? external.camps : [];
  const caravans = external && Array.isArray(external.caravans) ? external.caravans : [];
  if (camps.length === 0 && caravans.length === 0) {
    return;
  }

  for (const camp of camps) {
    if (!camp || camp.phase === 'withdrawing') {
      continue;
    }
    const centerX = Math.floor(Number(camp.x || 0));
    const centerY = Math.floor(Number(camp.y || 0));
    const style = getExternalCampRenderStyle(symbols, camp.role);
    if (!grid[centerY] || grid[centerY][centerX] === undefined) {
      continue;
    }
    grid[centerY][centerX] = applyColor(style.symbol, style.colorKey, colors);
  }

  const caravanConfig = externalConfig && externalConfig.caravans ? externalConfig.caravans : {};
  if (caravanConfig.enabled !== false) {
    const caravanSymbol = String(symbols.external_camp_caravan || '*');
    for (const caravan of caravans) {
      if (!caravan) {
        continue;
      }
      const x = Math.floor(Number(caravan.x || 0));
      const y = Math.floor(Number(caravan.y || 0));
      if (!grid[y] || grid[y][x] === undefined) {
        continue;
      }
      grid[y][x] = applyColor(caravanSymbol, 'external_camp_caravan', colors);
    }
  }
}

// Resolve one underrealm terrain layer by depth.
function getUnderrealmLayerByDepth(state, depth) {
  const underrealm = state && state.underrealm;
  if (!underrealm || !Array.isArray(underrealm.layers)) {
    return null;
  }
  return underrealm.layers.find((layer) => Number(layer && layer.depth || 0) === Number(depth)) || null;
}

// Check whether an underrealm terrain type should be considered walkable.
function isUnderrealmWalkableType(type, walkableConfig) {
  if (!type) {
    return false;
  }
  if (walkableConfig && Object.prototype.hasOwnProperty.call(walkableConfig, type)) {
    return walkableConfig[type] === true;
  }
  return type !== 'wall' && type !== 'chasm' && type !== 'magma';
}

// Collect all walkable cell coordinates from a layer terrain.
function collectUnderrealmWalkableCells(terrain, walkableConfig) {
  if (!terrain || !Array.isArray(terrain.types)) {
    return [];
  }
  const cells = [];
  for (let y = 0; y < terrain.types.length; y += 1) {
    const row = terrain.types[y];
    if (!Array.isArray(row)) {
      continue;
    }
    for (let x = 0; x < row.length; x += 1) {
      if (isUnderrealmWalkableType(row[x], walkableConfig)) {
        cells.push({ x, y });
      }
    }
  }
  return cells;
}

// Build a deterministic hash from a string seed.
function hashString(value) {
  const text = String(value || '');
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

// Pick one free cell deterministically from a walkable-cell list.
function pickUnderrealmRenderCell(cells, occupied, seedKey, markOccupied = true) {
  if (!Array.isArray(cells) || cells.length === 0) {
    return null;
  }
  const start = hashString(seedKey) % cells.length;
  for (let step = 0; step < cells.length; step += 1) {
    const index = (start + step) % cells.length;
    const cell = cells[index];
    const key = `${cell.x},${cell.y}`;
    if (occupied && occupied.has(key)) {
      continue;
    }
    if (markOccupied && occupied) {
      occupied.add(key);
    }
    return { x: cell.x, y: cell.y };
  }
  return null;
}

// Pick a deterministic target cell without reserving occupancy.
function pickUnderrealmTargetCell(cells, seedKey) {
  return pickUnderrealmRenderCell(cells, null, seedKey, false);
}

// Build a key string for one map coordinate.
function getUnderrealmCellKey(x, y) {
  return `${Number(x)},${Number(y)}`;
}

// Build a walkable lookup set for fast occupancy/path checks.
function buildUnderrealmWalkableSet(cells) {
  const set = new Set();
  for (const cell of cells) {
    if (!cell) {
      continue;
    }
    set.add(getUnderrealmCellKey(cell.x, cell.y));
  }
  return set;
}

// Resolve persistent render-state storage for one underrealm depth.
function getUnderrealmRenderDepthState(state, depth) {
  if (!state.renderState || typeof state.renderState !== 'object') {
    state.renderState = {};
  }
  if (!state.renderState.underrealmActors || typeof state.renderState.underrealmActors !== 'object') {
    state.renderState.underrealmActors = {};
  }
  const depthKey = String(depth);
  if (!state.renderState.underrealmActors[depthKey]
      || typeof state.renderState.underrealmActors[depthKey] !== 'object') {
    state.renderState.underrealmActors[depthKey] = {};
  }
  return state.renderState.underrealmActors[depthKey];
}

// Validate and normalize one stored render cell.
function normalizeUnderrealmRenderCell(raw, walkableSet) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const x = Math.floor(Number(raw.x));
  const y = Math.floor(Number(raw.y));
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return walkableSet.has(getUnderrealmCellKey(x, y)) ? { x, y } : null;
}

// Resolve a persistent actor cell and reserve it in the occupancy set.
function resolveUnderrealmActorCell(depthState, actorKey, walkableCells, walkableSet, occupied, seedKey) {
  const existing = normalizeUnderrealmRenderCell(depthState[actorKey], walkableSet);
  if (existing) {
    const existingKey = getUnderrealmCellKey(existing.x, existing.y);
    if (!occupied.has(existingKey)) {
      occupied.add(existingKey);
      return existing;
    }
  }
  const spawned = pickUnderrealmRenderCell(
    walkableCells,
    occupied,
    seedKey,
  );
  if (!spawned) {
    return null;
  }
  depthState[actorKey] = spawned;
  return spawned;
}

// Pick one local movement step toward a target while honoring walkability and occupancy.
function pickUnderrealmStep(current, target, walkableSet, occupied, seedKey) {
  if (!current) {
    return null;
  }
  const targetCell = target || current;
  const options = [
    { x: current.x + 1, y: current.y },
    { x: current.x - 1, y: current.y },
    { x: current.x, y: current.y + 1 },
    { x: current.x, y: current.y - 1 },
    { x: current.x, y: current.y },
  ];
  let best = current;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestTie = Number.POSITIVE_INFINITY;
  for (const option of options) {
    const key = getUnderrealmCellKey(option.x, option.y);
    const isCurrent = option.x === current.x && option.y === current.y;
    if (!isCurrent && !walkableSet.has(key)) {
      continue;
    }
    if (!isCurrent && occupied.has(key)) {
      continue;
    }
    const distance = Math.abs(option.x - targetCell.x) + Math.abs(option.y - targetCell.y);
    const tie = hashString(`${seedKey}:${option.x},${option.y}`);
    if (distance < bestDistance || (distance === bestDistance && tie < bestTie)) {
      best = { x: option.x, y: option.y };
      bestDistance = distance;
      bestTie = tie;
    }
  }
  return best;
}

// Advance one actor on the underrealm map, keeping movement local (no teleport).
function advanceUnderrealmActorCell(depthState, actorKey, current, target, walkableSet, occupied, seedKey, allowMove) {
  if (!current) {
    return null;
  }
  if (!allowMove) {
    return current;
  }
  const currentKey = getUnderrealmCellKey(current.x, current.y);
  occupied.delete(currentKey);
  const next = pickUnderrealmStep(
    current,
    target,
    walkableSet,
    occupied,
    seedKey,
  ) || current;
  const nextKey = getUnderrealmCellKey(next.x, next.y);
  occupied.add(nextKey);
  depthState[actorKey] = next;
  return next;
}

// Keep underrealm render-state memory aligned with currently active actors.
function pruneUnderrealmActorState(depthState, activeKeys) {
  for (const key of Object.keys(depthState)) {
    if (!activeKeys.has(key)) {
      delete depthState[key];
    }
  }
}

// Find the nearest target cell by Manhattan distance.
function findNearestUnderrealmCell(origin, targets) {
  if (!origin || !Array.isArray(targets) || targets.length === 0) {
    return null;
  }
  let best = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const target of targets) {
    if (!target) {
      continue;
    }
    const distance = Math.abs(origin.x - target.x) + Math.abs(origin.y - target.y);
    if (distance < bestDistance) {
      best = target;
      bestDistance = distance;
    }
  }
  return best;
}

// Resolve concrete delver ids assigned to a specific underrealm depth.
function getDelverIdsForDepth(state, depth) {
  const underrealm = state && state.underrealm;
  const crew = underrealm && underrealm.crew;
  const depthKey = String(depth);
  if (crew && crew.membersByDepth && Array.isArray(crew.membersByDepth[depthKey])) {
    return crew.membersByDepth[depthKey].slice();
  }
  if (!Array.isArray(state && state.dwarves)) {
    return [];
  }
  const ids = [];
  for (const dwarf of state.dwarves) {
    const duty = dwarf && dwarf.underrealmDuty;
    if (duty && duty.active !== false && Number(duty.depth || 0) === Number(depth)) {
      ids.push(dwarf.id);
    }
  }
  return ids;
}

// Estimate how many hostile markers should be rendered for an active deep raid.
function estimateDeepRaidRenderCount(raid, maxCells) {
  const strength = Math.max(0, Number(raid && raid.strength || 0));
  const count = Math.round(strength * 8) + 2;
  return clamp(count, 1, Math.max(1, Math.min(16, maxCells)));
}

// Overlay delver/hostile markers when rendering a specific underrealm depth.
function renderUnderrealmOccupants(grid, state, config, colors, depth) {
  const actorPositions = new Map();
  const layer = getUnderrealmLayerByDepth(state, depth);
  if (!layer || !layer.terrain) {
    return actorPositions;
  }
  const underrealmConfig = (config && config.underrealm) || {};
  const terrainConfig = underrealmConfig.terrain || {};
  const walkableConfig = terrainConfig.walkable || {};
  // With the Underrealm view's fog (display.underrealm_view) delvers and raiders walk only where the floor is known.
  const view = resolveUnderrealmView(config);
  const walkableCells = collectUnderrealmWalkableCells(layer.terrain, walkableConfig)
    .filter((cell) => !view || isRevealedOpenCell(view, layer, cell.x, cell.y));
  if (walkableCells.length === 0) {
    return actorPositions;
  }
  const walkableSet = buildUnderrealmWalkableSet(walkableCells);
  const symbols = config.symbols || {};
  const tick = Math.floor(Number(state && state.tick || 0));
  const depthState = getUnderrealmRenderDepthState(state, depth);
  const activeActorKeys = new Set();
  const occupied = new Set();
  const delverCells = [];
  const maxVisibleDwarves = getMaxVisibleDwarves(config);
  let delverIds = getDelverIdsForDepth(state, depth)
    .filter((id) => Boolean(id))
    .sort();
  if (maxVisibleDwarves < 0) {
    delverIds = [];
  } else if (maxVisibleDwarves > 0 && delverIds.length > maxVisibleDwarves) {
    const liveById = new Map(
      (Array.isArray(state && state.dwarves) ? state.dwarves : [])
        .map((dwarf) => [String(dwarf && dwarf.id || ''), dwarf]),
    );
    delverIds = sortDwarvesByRenderPriority(
      state,
      delverIds.map((id) => liveById.get(String(id))).filter(Boolean),
    ).slice(0, maxVisibleDwarves).map((dwarf) => dwarf.id);
  }
  const delverColorKey = colors && colors.map && colors.map.underrealm_delver
    ? 'underrealm_delver'
    : 'dwarf';
  const delverSymbol = String(symbols.dwarf || '☻');
  const delverTargetPhase = Math.floor(tick / 30);
  const delverMoveStep = tick % 2 === 0;
  for (const delverId of delverIds) {
    const actorKey = `d:${delverId}`;
    activeActorKeys.add(actorKey);
    const baseCell = resolveUnderrealmActorCell(
      depthState,
      actorKey,
      walkableCells,
      walkableSet,
      occupied,
      `spawn:delver:${depth}:${delverId}`,
    );
    if (!baseCell) {
      continue;
    }
    const target = pickUnderrealmTargetCell(
      walkableCells,
      `target:delver:${depth}:${delverId}:${delverTargetPhase}`,
    );
    const cell = advanceUnderrealmActorCell(
      depthState,
      actorKey,
      baseCell,
      target,
      walkableSet,
      occupied,
      `step:delver:${depth}:${delverId}:${tick}`,
      delverMoveStep,
    );
    if (!cell || !grid[cell.y] || grid[cell.y][cell.x] === undefined) {
      continue;
    }
    delverCells.push(cell);
    grid[cell.y][cell.x] = applyColor(delverSymbol, delverColorKey, colors);
    actorPositions.set(String(delverId), { x: cell.x, y: cell.y });
  }

  const deepFaction = state && state.underrealm && state.underrealm.deepFaction;
  const activeRaid = deepFaction
    && deepFaction.activeRaidsByDepth
    && deepFaction.activeRaidsByDepth[String(depth)];
  if (!activeRaid) {
    pruneUnderrealmActorState(depthState, activeActorKeys);
    return actorPositions;
  }
  const hostileColorKey = colors && colors.map && colors.map.underrealm_hostile
    ? 'underrealm_hostile'
    : 'beast';
  const hostileSymbol = String(symbols.underrealm_hostile || '☠');
  const hostileTargetPhase = Math.floor(tick / 16);
  const hostileCount = estimateDeepRaidRenderCount(activeRaid, walkableCells.length);
  for (let index = 0; index < hostileCount; index += 1) {
    const actorKey = `h:${activeRaid.factionId || 'deep'}:${index}`;
    activeActorKeys.add(actorKey);
    const baseCell = resolveUnderrealmActorCell(
      depthState,
      actorKey,
      walkableCells,
      walkableSet,
      occupied,
      `spawn:hostile:${depth}:${activeRaid.factionId || 'deep'}:${index}`,
    );
    if (!baseCell) {
      continue;
    }
    const nearestDelver = findNearestUnderrealmCell(baseCell, delverCells);
    const roamingTarget = pickUnderrealmTargetCell(
      walkableCells,
      `target:hostile:${depth}:${activeRaid.factionId || 'deep'}:${index}:${hostileTargetPhase}`,
    );
    const target = nearestDelver || roamingTarget;
    const cell = advanceUnderrealmActorCell(
      depthState,
      actorKey,
      baseCell,
      target,
      walkableSet,
      occupied,
      `step:hostile:${depth}:${activeRaid.factionId || 'deep'}:${index}:${tick}`,
      true,
    );
    if (!cell || !grid[cell.y] || grid[cell.y][cell.x] === undefined) {
      continue;
    }
    grid[cell.y][cell.x] = applyColor(hostileSymbol, hostileColorKey, colors);
  }
  pruneUnderrealmActorState(depthState, activeActorKeys);
  return actorPositions;
}

// Check if one underrealm terrain coordinate is walkable.
function isUnderrealmCellWalkable(terrain, xRaw, yRaw) {
  const x = Math.floor(Number(xRaw));
  const y = Math.floor(Number(yRaw));
  if (!terrain || x < 0 || y < 0 || x >= Number(terrain.width || 0) || y >= Number(terrain.height || 0)) {
    return false;
  }
  const map = Array.isArray(terrain.spawnable) ? terrain.spawnable : terrain.walkable;
  return Boolean(map && map[y] && map[y][x] === true);
}

// Resolve a stable elevator anchor for one depth layer.
function resolveUnderrealmLiftAnchor(layer) {
  if (!layer || !layer.terrain) {
    return null;
  }
  const terrain = layer.terrain;
  const start = terrain.start || null;
  if (start && isUnderrealmCellWalkable(terrain, start.x, start.y)) {
    return { x: Math.floor(Number(start.x)), y: Math.floor(Number(start.y)) };
  }
  const width = Math.max(1, Math.floor(Number(terrain.width || 1)));
  const height = Math.max(1, Math.floor(Number(terrain.height || 1)));
  const centerX = Math.floor(width / 2);
  const centerY = Math.floor(height / 2);
  if (isUnderrealmCellWalkable(terrain, centerX, centerY)) {
    return { x: centerX, y: centerY };
  }
  const maxRadius = Math.max(width, height);
  for (let radius = 1; radius <= maxRadius; radius += 1) {
    for (let dy = -radius; dy <= radius; dy += 1) {
      const y = centerY + dy;
      const span = radius - Math.abs(dy);
      const leftX = centerX - span;
      const rightX = centerX + span;
      if (isUnderrealmCellWalkable(terrain, leftX, y)) {
        return { x: leftX, y };
      }
      if (rightX !== leftX && isUnderrealmCellWalkable(terrain, rightX, y)) {
        return { x: rightX, y };
      }
    }
  }
  return null;
}

// Pick a nearby walkable cell around an anchor, avoiding occupied keys when possible.
function pickNearbyLiftCell(terrain, anchor, occupied) {
  if (!terrain || !anchor) {
    return null;
  }
  const options = [
    { x: anchor.x, y: anchor.y },
    { x: anchor.x + 1, y: anchor.y },
    { x: anchor.x - 1, y: anchor.y },
    { x: anchor.x, y: anchor.y + 1 },
    { x: anchor.x, y: anchor.y - 1 },
    { x: anchor.x + 1, y: anchor.y + 1 },
    { x: anchor.x - 1, y: anchor.y - 1 },
    { x: anchor.x + 1, y: anchor.y - 1 },
    { x: anchor.x - 1, y: anchor.y + 1 },
  ];
  for (const option of options) {
    if (!isUnderrealmCellWalkable(terrain, option.x, option.y)) {
      continue;
    }
    const key = `${option.x},${option.y}`;
    if (occupied && occupied.has(key)) {
      continue;
    }
    if (occupied) {
      occupied.add(key);
    }
    return { x: option.x, y: option.y };
  }
  return null;
}

// Draw a single underrealm elevator marker.
function drawUnderrealmLiftMarker(grid, cell, symbol, colorKey, colors) {
  if (!cell || !grid[cell.y] || grid[cell.y][cell.x] === undefined) {
    return;
  }
  grid[cell.y][cell.x] = applyColor(symbol, colorKey, colors);
}

// Render underrealm elevator markers to show vertical progression state.
function renderUnderrealmLifts(grid, state, config, colors, depth) {
  const underrealm = state && state.underrealm;
  if (!underrealm || underrealm.enabled === false) {
    return;
  }
  const layer = getUnderrealmLayerByDepth(state, depth);
  if (!layer || !layer.terrain) {
    return;
  }
  const symbols = config.symbols || {};
  const maxDepth = Math.max(0, Math.floor(Number(underrealm.maxDepth || 0)));
  const maxUnlockedDepth = Math.max(0, Math.floor(Number(underrealm.maxUnlockedDepth || 0)));
  const lift = underrealm.lift || null;
  const anchor = resolveUnderrealmLiftAnchor(layer);
  if (!anchor) {
    return;
  }
  const occupied = new Set();
  const upCell = pickNearbyLiftCell(layer.terrain, anchor, occupied);
  if (upCell) {
    const upSymbol = String(symbols.underrealm_lift_up || '↑');
    drawUnderrealmLiftMarker(grid, upCell, upSymbol, 'underrealm_lift_up', colors);
  }
  if (depth >= maxDepth) {
    return;
  }
  const downCell = pickNearbyLiftCell(layer.terrain, anchor, occupied);
  if (!downCell) {
    return;
  }
  const unlockedBelow = depth < maxUnlockedDepth;
  const activeBuild = lift
    && lift.active === true
    && Number(lift.fromDepth || 0) === depth
    && Number(lift.targetDepth || 0) === depth + 1;
  const downSymbol = String(symbols.underrealm_lift_down || '↓');
  const lockedSymbol = String(symbols.underrealm_lift_locked || downSymbol);
  if (unlockedBelow) {
    drawUnderrealmLiftMarker(grid, downCell, downSymbol, 'underrealm_lift_down', colors);
    return;
  }
  if (activeBuild) {
    drawUnderrealmLiftMarker(grid, downCell, downSymbol, 'underrealm_lift_active', colors);
    return;
  }
  drawUnderrealmLiftMarker(grid, downCell, lockedSymbol, 'underrealm_lift_locked', colors);
}

// The map frame's top edge, with the trade's signposts (`trade.caravans`, the look 2B): one sign for each side of the
// map naming its towns and their days, an arrow pointing the way (north and south signs over the column their road
// or the ship's lane leaves by, the west's from the left, the east's from the right), as many as fit.
function signedTopLine(state, config, frameSymbols, width, colors) {
  const horizontal = String(frameSymbols.horizontal);
  const plain = `${frameSymbols.topLeft}${horizontal.repeat(width)}${frameSymbols.topRight}`;
  const signs = state && !(getActiveUnderrealmDepth(state) > 0) ? tradeSignposts(state, config) : [];
  if (!signs.length) return applyColor(plain, 'frame', colors);
  const arrows = { north: '▲', south: '▼', west: '◄', east: '►' };
  const placed = [];
  const free = (start, length) => start >= 1 && start + length <= width - 1
    && placed.every((sign) => start + length + 1 <= sign.start || start >= sign.start + sign.length + 1);
  let west = 2;
  let east = width - 2;
  for (const side of ['north', 'south', 'west', 'east']) {
    const group = signs.filter((entry) => entry.side === side);
    if (!group.length) continue;
    const names = group.map((sign) => (sign.closed
      ? t(config, 'trade.sign_closed', { town: sign.town.name })
      : t(config, 'trade.sign', { town: sign.town.name, days: sign.town.days })));
    const xs = group.map((sign) => sign.x).filter((x) => Number.isFinite(x));
    const closed = group.every((sign) => sign.closed);
    // As many of the side's towns as fit in a third of the edge.
    let shown = names.length;
    let label = '';
    while (shown > 0) {
      label = `╡ ${arrows[side]} ${names.slice(0, shown).join(' · ')} ╞`;
      if ([...label].length <= Math.max(12, Math.floor(width / 3))) break;
      shown -= 1;
    }
    if (!shown) continue;
    const length = [...label].length;
    let start;
    if (side === 'west') start = west;
    else if (side === 'east') start = east - length;
    else start = Math.round((xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : width / 2) - length / 2);
    if (side === 'north' || side === 'south') start = Math.max(1, Math.min(width - 1 - length, start));
    if (!free(start, length)) continue;
    placed.push({ start, length, label, closed });
    if (side === 'west') west = start + length + 1;
    if (side === 'east') east = start - 1;
  }
  placed.sort((a, b) => a.start - b.start);
  let line = applyColor(String(frameSymbols.topLeft), 'frame', colors);
  let at = 0;
  for (const sign of placed) {
    if (sign.start > at) line += applyColor(horizontal.repeat(sign.start - at), 'frame', colors);
    line += applyColor(sign.label, sign.closed ? 'frame' : 'trading_post', colors);
    at = sign.start + sign.length;
  }
  if (at < width) line += applyColor(horizontal.repeat(width - at), 'frame', colors);
  return line + applyColor(String(frameSymbols.topRight), 'frame', colors);
}

// Render a full frame including map, telemetry overlays, header, and footer.
// Single-tile building types drawn with their configured glyph rather than the one stored at build time.
const CONFIGURED_GLYPH_TYPES = new Set(['watchtower', 'ruins', 'alchemy_lab', 'lodge', 'granary', 'latrine', 'hospital', 'trading_post', 'outpost', 'workshop', 'sawmill',
  'mine', 'brewery', 'mithril_forge', 'armory', 'well', 'farm', 'canal']);

// The map layer of a frame (DESKTOP.md step 5): the world's grid of cell strings (terrain, buildings, figures, the
// cartography, the night and the weather, the story focus, the lens's tints and cursor, the Age transition's mask),
// with what the interface layer needs from it (its colours, the night, the story focus, the lens).
function renderMapLayer(state, config, runtime, options = {}) {
  const symbols = config.symbols || {};
  const colors = getColorConfig(config);
  const emptySymbol = symbols.empty || '.';

  // Weather as atmosphere (display.weather_effects.style "atmosphere"): its clouds are drawn over the composed map.
  const atmosphere = colors.enabled === false || getActiveUnderrealmDepth(state) > 0 ? null
    : resolveWeatherAtmosphere(config, state, options.animationMs, options.timeControls);
  const grid = buildGridBase(state, config, runtime, colors, emptySymbol,
    { animationMs: options.animationMs, timeControls: options.timeControls });
  const structurePositions = new Set();
  const dwarfPositions = new Set();
  let storyActorPositions = new Map();
  // The surface's night and weather passes, run once the story focus overlay is drawn (surface only).
  let surfaceLight = null;
  const activeUnderrealmDepth = getActiveUnderrealmDepth(state);
  const underrealmViewActive = activeUnderrealmDepth > 0;
  // The surface night (null by day and underground): the panels darken with it.
  let surfaceNight = null;
  // The desktop window's own look (DESKTOP.md step 9, `options.windowEffects` from the app on a layered host): the
  // fields it draws smoothly itself, each cell's lantern light, cloud darkness and sea mask; never on the terminal.
  const fx = options.windowEffects && colors.enabled !== false && !underrealmViewActive ? options.windowEffects : null;
  const effects = fx ? { width: runtime.gridWidth, height: runtime.gridHeight, light: null, glow: null, shade: null, sea: null } : null;
  // Cells kept in their day colours at night besides the buildings (the Underrealm gate).
  const nightKeep = new Set();
  if (!underrealmViewActive) {
    // Game v2 living map (V14): what the economy does.
    applyLivingTerrain(grid, state, config, colors);
    // Day and night (display.day_night): the terrain layer as drawn before any gameplay glyph tells land from
    // what stands on it when the map is darkened below.
    const night = colors.enabled === false ? null : resolveDayNight(config, state, options);
    // With the cartography (display.cartography) the same layer gives the ground's background back to what stands
    // on the water, the marsh and the beach.
    const cartography = colors.enabled !== false && cartographySettings(config) !== null;
    const terrainLayer = night || cartography ? grid.map((row) => row.slice()) : null;
    surfaceNight = night;
    for (const node of state.nodes) {
      if (grid[node.y] && grid[node.y][node.x] !== undefined) {
        grid[node.y][node.x] = applyColor(node.symbol, node.id, colors);
      }
    }

    for (const structure of state.structures || []) {
      if (grid[structure.y] && grid[structure.y][structure.x] !== undefined) {
        let symbol = structure.symbol;
        let colorKey = structure.type;
        if (structure.type === 'house') {
          symbol = symbols.house || symbol;
          colorKey = 'house';
        } else if (CONFIGURED_GLYPH_TYPES.has(structure.type) && symbols[structure.type]) {
          // The configured glyph wins over the one stored at build time, so buildings from older saves
          // follow the current symbol table (map clarity E79, CP437 table E80).
          symbol = symbols[structure.type];
        }
        const living = livingStructureGlyph(structure, config, state.season && state.season.name);
        if (living) {
          symbol = living.symbol;
          colorKey = living.colorKey;
        }
        // Floods and fires (REALISM.md R6): a burnt, soaked or stone-walled house, a silted crop, in their colours.
        const disaster = disasterColorKey(structure, config);
        if (disaster && colors.map && colors.map[disaster]) colorKey = disaster;
        // Hunger and drought (STRUGGLE.md): a field left unsown, a well low in a drought.
        const hardship = disaster ? null : hardshipColorKey(structure, state, config);
        if (hardship && colors.map && colors.map[hardship]) colorKey = hardship;
        grid[structure.y][structure.x] = applyColor(symbol, colorKey, colors);
        structurePositions.add(`${structure.x},${structure.y}`);
      }
    }

    const templeTiles = getTempleRenderTiles(state, config, runtime);
    for (const tile of templeTiles) {
      if (!tile || grid[tile.y] === undefined || grid[tile.y][tile.x] === undefined) {
        continue;
      }
      grid[tile.y][tile.x] = applyColor(tile.symbol, tile.colorKey || 'temple_of_ancestors', colors);
      structurePositions.add(`${tile.x},${tile.y}`);
    }

    // The harvest still to thresh, in stacks beside the houses.
    for (const stack of sheafStacks(state, config, structurePositions)) {
      if (grid[stack.y] && grid[stack.y][stack.x] !== undefined) grid[stack.y][stack.x] = applyColor(symbols.sheaves, 'sheaves', colors);
    }

    renderFarmAnimals(grid, state, config, colors, structurePositions);

    const underrealmGate = getUnderrealmGateRenderData(state, config);
    if (underrealmGate && grid[underrealmGate.y] && grid[underrealmGate.y][underrealmGate.x] !== undefined) {
      grid[underrealmGate.y][underrealmGate.x] = applyColor(
        underrealmGate.symbol,
        underrealmGate.colorKey,
        colors,
      );
      nightKeep.add(`${underrealmGate.x},${underrealmGate.y}`);
    }

    renderExternalCamps(grid, state, config, colors, symbols);
    renderEpicConflicts(grid, state, config, colors);

    // The trade roads (`trade.caravans`): the road's own glyphs in gold, the stretches off the roads in the cart
    // tracks' lines; never over a building.
    const tradeRoads = tradeRoadsView(state, config);
    if (tradeRoads.length) {
      const offRoad = tradeRoadGlyphs(state, config, tradeRoads);
      const roadTypes = state.roads && state.roads.types;
      for (const { cells } of tradeRoads) {
        for (const cell of cells) {
          const at = `${cell.x},${cell.y}`;
          if (!grid[cell.y] || grid[cell.y][cell.x] === undefined || structurePositions.has(at)) continue;
          const onRoad = Boolean(roadTypes && roadTypes[cell.y] && roadTypes[cell.y][cell.x]);
          if (!onRoad && state.terrain.types[cell.y][cell.x] === 'river') continue;
          const glyph = onRoad ? String(grid[cell.y][cell.x]).replace(/\x1b\[[0-9;]*m/g, '') : offRoad.get(at);
          if (glyph) grid[cell.y][cell.x] = applyColor(glyph, 'trade_road', colors);
        }
      }
    }

    // Boats (fishing): in port by their jetty or out on the sea with their crews (who are on board, not drawn).
    for (const boat of boatsView(state, config)) {
      if (!grid[boat.y] || grid[boat.y][boat.x] === undefined) continue;
      grid[boat.y][boat.x] = applyColor(symbols.boat || 'b', 'boat', colors);
      structurePositions.add(`${boat.x},${boat.y}`);
      nightKeep.add(`${boat.x},${boat.y}`);
    }

    // Weirs across the rivers and, while the water is frozen, the ice fishing holes (FISHING.md 14.3-14.4); the
    // dwarves who work them are drawn on top.
    for (const weir of weirsView(state)) {
      if (!grid[weir.y] || grid[weir.y][weir.x] === undefined) continue;
      grid[weir.y][weir.x] = applyColor(symbols[weir.symbolKey] || '>', weir.colorKey, colors);
    }
    for (const hole of iceHolesView(state, config)) {
      if (!grid[hole.y] || grid[hole.y][hole.x] === undefined || structurePositions.has(`${hole.x},${hole.y}`)) continue;
      grid[hole.y][hole.x] = applyColor(symbols.ice_hole || 'o', 'ice_hole', colors);
    }

    const visibleDwarves = selectPriorityVisibleDwarves(state, config);
    for (const dwarf of visibleDwarves) {
      // Explorers' Guild parties are off the map, and crews at sea are on their boat.
      if (dwarf.guildPartyId || dwarf.tradeCaravanId || atSea(dwarf)) continue;
      const draw = resolveDwarfRenderPosition(
        dwarf,
        state.structures,
        runtime,
        structurePositions,
        dwarfPositions,
      );
      if (draw && grid[draw.y] && grid[draw.y][draw.x] !== undefined) {
        const swimmer = inOpenWater(state, config, draw.x, draw.y) && colors.enabled !== false && colors.map && colors.map.dwarf_in_water;
        grid[draw.y][draw.x] = `${swimmer ? colors.map.dwarf_in_water : ''}${applyColor(symbols.dwarf || '@', dwarfWeak(dwarf, config) ? 'dwarf_weak' : 'dwarf', colors)}`;
        dwarfPositions.add(`${draw.x},${draw.y}`);
        storyActorPositions.set(String(dwarf.id), { x: draw.x, y: draw.y });
      }
    }

    // The colony's caravans on their trade roads and its trading ships (`trade.caravans`); over a field, never over a
    // building.
    const tradeParts = { carrier: [symbols.dwarf || '@', 'trade_caravan'], animal: [symbols.trade_animal || 'a', 'trade_animal'], cart: [symbols.trade_cart || 'c', 'trade_cart'] };
    const fieldCells = new Set((state.structures || []).filter((entry) => entry.type === 'field').map((entry) => `${entry.x},${entry.y}`));
    for (const part of caravansView(state, config)) {
      const at = `${part.x},${part.y}`;
      if (!grid[part.y] || grid[part.y][part.x] === undefined || (structurePositions.has(at) && !fieldCells.has(at))) continue;
      const [glyph, key] = tradeParts[part.part];
      grid[part.y][part.x] = applyColor(glyph, key, colors);
      dwarfPositions.add(at);
    }
    for (const ship of shipsView(state, config)) {
      if (!grid[ship.y] || grid[ship.y][ship.x] === undefined) continue;
      grid[ship.y][ship.x] = applyColor(symbols.trade_ship || 'S', 'trade_ship', colors);
      nightKeep.add(`${ship.x},${ship.y}`);
    }

    // Wild herds (display.wild_herds): columns on their routes, grazing or resting on their seasonal ranges in
    // between, in the season's coat; never over a building or a dwarf.
    const herdSymbol = symbols.herd || '&';
    for (const herd of wildHerdsView(state, config)) {
      const herdKey = herdColorKey(herd, colors);
      for (const cell of herd.cells) {
        const at = `${cell.x},${cell.y}`;
        if (!grid[cell.y] || grid[cell.y][cell.x] === undefined || structurePositions.has(at) || dwarfPositions.has(at)) continue;
        grid[cell.y][cell.x] = applyColor(herdSymbol, herdKey, colors);
      }
    }

    const raidState = state.raid;
    const beastSymbol = getBeastSymbol(config);
    if (raidState && raidState.active && beastSymbol && Array.isArray(raidState.beasts)) {
      for (const beast of raidState.beasts) {
        if (grid[beast.y] && grid[beast.y][beast.x] !== undefined) {
          grid[beast.y][beast.x] = applyColor(beastSymbol, 'beast', colors);
        }
      }
    }

    const merchant = state.merchant;
    if (merchant && merchant.phase && merchant.phase !== 'idle') {
      if (grid[merchant.y] && grid[merchant.y][merchant.x] !== undefined) {
        grid[merchant.y][merchant.x] = applyColor(symbols.merchant || 'M', 'merchant', colors);
      }
    }

    // Floods (REALISM.md R6): the flooded ground's water and the silt under a flooded crop, before the night.
    applyDisasterBackgrounds(grid, state, config, colors, runtime.gridWidth, runtime.gridHeight);

    // Night and clouds come after the story focus overlay below, so a focused dwarf darkens like every figure.
    surfaceLight = () => {
      if (cartography) keepGround(grid, terrainLayer, runtime.gridWidth, runtime.gridHeight, config);
      if (night) {
        const weather = resolveWeatherEffects(config, state, options.animationMs, options.timeControls);
        const glow = !(fx && fx.nightGlow);
        applyDayNight(grid, terrainLayer, night, {
          state,
          width: runtime.gridWidth,
          height: runtime.gridHeight,
          structures: structurePositions,
          keep: nightKeep,
          particle: weather ? weatherParticleCell(weather) : null,
          glow,
        });
        if (!glow) {
          const light = frameLight(state, night, runtime.gridWidth, runtime.gridHeight);
          effects.light = Uint8Array.from(light, (value) => Math.round(255 * value));
          const { glowBackground, nightBackground, glowStrength } = night.settings;
          effects.glow = { color: glowBackground.map((value, k) => value - nightBackground[k]), strength: glowStrength,
            darkness: night.darkness };
        }
      }
      if (atmosphere) {
        if (fx && fx.clouds) effects.shade = new Uint8Array(runtime.gridWidth * runtime.gridHeight);
        applyWeatherClouds(grid, atmosphere, {
          width: runtime.gridWidth,
          height: runtime.gridHeight,
          darkness: night ? night.darkness : 0,
          shade: effects ? effects.shade : null,
        });
      }
      if (fx && fx.sea && state.terrain && state.terrain.types) {
        const sea = new Uint8Array(runtime.gridWidth * runtime.gridHeight);
        let any = false;
        for (let y = 0; y < runtime.gridHeight; y += 1) {
          const row = state.terrain.types[y];
          if (!row) continue;
          for (let x = 0; x < runtime.gridWidth; x += 1) if (row[x] === 'sea') { sea[y * runtime.gridWidth + x] = 1; any = true; }
        }
        if (any) effects.sea = sea;
      }
    };
  } else {
    // The floor as drawn before any gameplay glyph, so the Underrealm view tells rock and floor from what stands on it.
    const underrealmView = colors.enabled === false ? null : resolveUnderrealmView(config);
    const underTerrain = underrealmView ? grid.map((row) => row.slice()) : null;
    storyActorPositions = renderUnderrealmOccupants(
      grid,
      state,
      config,
      colors,
      activeUnderrealmDepth,
    ) || new Map();
    renderUnderrealmLifts(
      grid,
      state,
      config,
      colors,
      activeUnderrealmDepth,
    );
    if (underrealmView) {
      const layer = getUnderrealmLayerByDepth(state, activeUnderrealmDepth);
      applyUnderrealmView(grid, underTerrain, {
        view: underrealmView,
        layer,
        depth: activeUnderrealmDepth,
        delvers: [...storyActorPositions.values()],
        animationMs: options.animationMs === null || options.animationMs === undefined ? null : Number(options.animationMs),
      });
    }
  }

  const storyFocusOverlay = buildStoryFocusOverlay(
    state,
    config,
    runtime,
    activeUnderrealmDepth,
    storyActorPositions,
  );
  if (storyFocusOverlay) {
    applyStoryFocusOverlay(grid, storyFocusOverlay, colors);
  }
  if (surfaceLight) surfaceLight();

  // The lens (options.lens from the app, never game state): thematic tint and cursor under every panel.
  const lens = options.lens && options.lens.open ? options.lens : null;
  if (lens) {
    applyLensTheme(grid, state, config, runtime, lens, colors.enabled !== false);
    applyLensCursor(grid, config, lens, colors.enabled !== false);
  }

  applyTransitionMask(grid, state.ui ? state.ui.transition : null, runtime);
  return { grid, colors, surfaceNight, storyFocusOverlay, lens, effects };
}

// The interface layer (DESKTOP.md step 5) drawn into `grid`: the dashboard, the story ribbon, the tip, the lens panel
// and every panel, then the frame and its key bar around the grid's rows; `map` is what the map layer hands over.
// In the terminal `grid` is a grid of transparent cells laid over the map layer's (`renderScreen`); in the window
// the two travel apart. Returns the frame as a screen whose map rows are `grid`'s rows.
function drawUiLayer(grid, state, config, runtime, map, options = {}) {
  const { colors, surfaceNight, storyFocusOverlay, lens } = map;
  const frameConfig = (config.display && config.display.frame) || {};
  const frameEnabled = runtime.frameEnabled !== undefined
    ? runtime.frameEnabled
    : frameConfig.enabled === true;
  const frameSymbols = getFrameSymbols(frameConfig);
  const headerLines = buildHeaderLines(config, runtime);
  const footerLines = buildFooterLines(config, runtime);
  const panelColors = nightPanelColors(colors, surfaceNight);
  applyMapInsetPanel(grid, state, config, runtime, panelColors, frameSymbols, {
    timeControls: options.timeControls,
  });

  const storyRibbon = buildStoryRibbon(state, config, runtime, {
    focusCue: storyFocusOverlay && storyFocusOverlay.cue,
  });
  if (storyRibbon) {
    applyStoryRibbon(grid, storyRibbon, panelColors);
  }

  // First-game tour tip (options.tip from the app), only while no other panel is open.
  const tipPanel = !lens && canShowTip(state) ? buildTipPanel(options.tip, runtime, config) : null;
  if (tipPanel) {
    applyTipPanel(grid, tipPanel, panelColors, config);
  }

  const lensPanel = lens ? buildLensPanel(state, config, runtime, lens, options.lensPlace || lens) : null;
  if (lensPanel) {
    applyLensPanel(grid, lensPanel, panelColors, config);
  }

  const legendPanel = buildLegendPanel(state, config, runtime);
  if (legendPanel) {
    applyLegendPanel(grid, legendPanel, panelColors, config);
  }

  const telemetryPanel = buildTelemetryPanel(state, config, runtime);
  if (telemetryPanel) {
    applyTelemetryPanel(grid, telemetryPanel, panelColors, config);
  }

  const warriorPanel = buildWarriorPanel(state, config, runtime);
  if (warriorPanel) {
    applyWarriorPanel(grid, warriorPanel, panelColors, config);
  }

  const guildPanel = buildGuildPanel(state, config, runtime, { animationMs: options.animationMs });
  if (guildPanel) {
    applyGuildPanel(grid, guildPanel, panelColors, config);
  }

  const tradePanel = buildTradePanel(state, config, runtime);
  if (tradePanel) {
    applyTradePanel(grid, tradePanel, panelColors, config);
  }

  const inspectPanel = buildInspectPanel(state, config, runtime);
  if (inspectPanel) {
    applyInspectPanel(grid, inspectPanel, panelColors, config);
  }

  const savePanel = buildSavePanel(state, config, runtime);
  if (savePanel) {
    applySavePanel(grid, savePanel, panelColors, config);
  }

  const eventLogPanel = buildEventLogPanel(state, config, runtime);
  if (eventLogPanel) {
    applyEventLogPanel(grid, eventLogPanel, panelColors, config);
  }

  const transitionPanel = buildTransitionPanel(state, config, runtime);
  if (transitionPanel) {
    applyTransitionPanel(grid, transitionPanel, panelColors, config);
  }

  // The frame as lines of a screen (DESKTOP.md step 4): whole text lines, and the map's rows as their cells.
  const lines = [];

  for (const line of headerLines) {
    lines.push({ text: line });
  }

  if (frameEnabled) {
    const topLine = signedTopLine(state, config, frameSymbols, runtime.gridWidth, colors);
    lines.push({ text: formatMapLine(topLine, '', runtime) });
  }

  const border = frameEnabled ? applyColor(frameSymbols.vertical, 'frame', colors) : '';
  const gridTop = lines.length;
  const gridLeft = frameEnabled ? Array.from(String(frameSymbols.vertical)).length : 0;
  for (let y = 0; y < runtime.gridHeight; y += 1) {
    lines.push({ left: border, cells: grid[y], right: border });
  }

  // The open panel's places a pointer can press (report tabs, guild cards, Event Log entries; DESKTOP.md step 7),
  // from its content lines and columns to the screen's cells.
  let hits = !options.hits ? [] : [telemetryPanel, guildPanel, tradePanel, eventLogPanel].filter(Boolean).flatMap((panel) => (panel.hits || [])
    .map((hit) => ({ x: gridLeft + panel.x + CONTENT_START + hit.start, y: gridTop + panel.y + 1 + hit.line,
      width: Math.max(1, hit.end - hit.start), height: 1, input: hit.input })));
  if (frameEnabled) {
    // The bottom edge carries the context key bar (display.key_bar) inside the frame's own row.
    const keyBarOptions = {
      timeControls: options.timeControls,
      menuAvailable: options.menuAvailable === true,
      legendPages: legendPanel ? { page: legendPanel.page, count: legendPanel.pageCount } : null,
      reportScrolls: telemetryPanel ? telemetryPanel.maxScroll > 0 : null,
      lens,
    };
    const bottomLine = buildKeyBarEdge(state, config, runtime.gridWidth, frameSymbols, colors, keyBarOptions);
    // Its keycaps as places a pointer can press (the window's mouse, DESKTOP.md step 7): each sends its key.
    if (options.hits) {
      const y = lines.length;
      hits = hits.concat(keyBarRegions(state, config, runtime.gridWidth, colors, keyBarOptions)
        .map((region) => ({ x: region.x, y, width: region.width, height: 1, input: region.input })));
    }
    lines.push({ text: formatMapLine(bottomLine, '', runtime) });
  }

  for (const line of footerLines) {
    lines.push({ text: line });
  }

  const screen = createScreen(runtime.totalWidth, lines);
  if (options.hits) {
    screen.hits = hits;
    screen.wheel = panelWheelKeys(state);
  }
  return screen;
}

// A frame's two layers (DESKTOP.md step 5): `map`, the world's grid of cell strings, and `ui`, the interface as a
// screen whose map rows are `uiGrid`, transparent wherever no panel, ribbon or shadow lies (`TRANSPARENT_CELL`),
// `origin`, where the map's first cell sits on the interface's screen, and `cursor`, the lens cursor's world cell
// (null with the lens closed), and `focus`, the Story Director focus's event and a cell of it on this layer (an actor,
// else a marker; null without one), both for the window's camera to keep in view, and `hits`, the places on the
// interface a pointer can press, each with the key it sends ({ x, y, width, height, input }; DESKTOP.md step 7), and
// `wheel`, the keys the wheel sends over an open panel ({ up, down }, or null).
// With `options.uiRuntime` (the desktop window, DESKTOP.md step 5) the interface is laid out on a grid of its own size
// while the map stays the world's: `area` is the interface's map area in its cells, the world shown in it through the
// window's camera, `options.view` the world's rectangle the camera shows ({ x, y, width, height }, the whole world
// without one), which places the lens panel away from where the cursor appears.
function renderLayers(state, config, runtime, options = {}) {
  const map = renderMapLayer(state, config, runtime, options);
  const uiRuntime = options.uiRuntime || runtime;
  const uiGrid = Array.from({ length: uiRuntime.gridHeight }, () => new Array(uiRuntime.gridWidth).fill(TRANSPARENT_CELL));
  const lensPlace = map.lens && uiRuntime !== runtime ? placeOnInterface(map.lens, runtime, uiRuntime, options.view) : null;
  const ui = drawUiLayer(uiGrid, state, config, uiRuntime, map, { ...options, hits: options.hits !== false, lensPlace });
  const firstRow = ui.lines.findIndex((line) => line.cells === uiGrid[0]);
  const origin = { x: Array.from(String(ui.lines[firstRow].left || '').replace(/\x1b\[[0-9;]*m/g, '')).length, y: firstRow };
  const cursor = map.lens ? { x: map.lens.x, y: map.lens.y } : null;
  return { map: map.grid, ui, uiGrid, origin, cursor, focus: focusCell(map.storyFocusOverlay), hits: ui.hits || [],
    wheel: ui.wheel || null, area: { width: uiRuntime.gridWidth, height: uiRuntime.gridHeight }, effects: map.effects || null };
}

// Where a world cell appears on the interface's map area when the camera shows `view` of the world (the whole world
// without one), clamped to the area.
function placeOnInterface(cell, runtime, uiRuntime, view) {
  const shown = view && view.width > 0 && view.height > 0 ? view : { x: 0, y: 0, width: runtime.gridWidth, height: runtime.gridHeight };
  const scale = (value, from, size, cells) => Math.max(0, Math.min(cells - 1, Math.floor(((value + 0.5 - from) / size) * cells)));
  return { x: scale(cell.x, shown.x, shown.width, uiRuntime.gridWidth), y: scale(cell.y, shown.y, shown.height, uiRuntime.gridHeight) };
}

// The story focus's event and one cell of it on the layer drawn (an actor first, else a marker), or null.
function focusCell(overlay) {
  if (!overlay || !overlay.visibleLayer || !Array.isArray(overlay.cells)) return null;
  const cell = overlay.cells.find((entry) => entry.role === 'actor') || overlay.cells.find((entry) => entry.role === 'marker');
  return cell ? { id: overlay.eventId, x: cell.x, y: cell.y } : null;
}

// The frame as a screen of cells (DESKTOP.md steps 4-5): the interface layer laid over the map layer, a transparent
// cell showing the map cell under it (darkened as many times as panel shadows fell on it); `toAnsi()` is the
// terminal's text, `toCells()` the window's.
function renderScreen(state, config, runtime, options = {}) {
  const layers = renderLayers(state, config, runtime, { ...options, hits: false });
  composeLayers(layers.uiGrid, layers.map, getShadowDim(config));
  return layers.ui;
}

// The frame as the terminal's text (every caller but the desktop window).
function renderFrame(state, config, runtime, options = {}) {
  return renderScreen(state, config, runtime, options).toAnsi();
}

// Resolve a stable render center based on housing or the grid.
function getRenderCenter(state, runtime) {
  const houses = (state.structures || []).filter((structure) => structure.type === 'house');
  if (houses.length > 0) {
    const sum = houses.reduce((acc, house) => {
      acc.x += Number(house.x || 0);
      acc.y += Number(house.y || 0);
      return acc;
    }, { x: 0, y: 0 });
    return {
      x: clamp(Math.round(sum.x / houses.length), 0, runtime.gridWidth - 1),
      y: clamp(Math.round(sum.y / houses.length), 0, runtime.gridHeight - 1),
    };
  }
  return {
    x: Math.floor(runtime.gridWidth / 2),
    y: Math.floor(runtime.gridHeight / 2),
  };
}

// Resolve render position for a dwarf, offsetting miners next to their mine.
function resolveDwarfRenderPosition(dwarf, structures, runtime, structurePositions, dwarfPositions) {
  if (!dwarf || !runtime) {
    return null;
  }
  const base = { x: dwarf.x, y: dwarf.y };
  const job = dwarf.job;
  if (!job || job.type !== 'mine') {
    return base;
  }
  const mine = Array.isArray(structures)
    ? structures.find((structure) => structure.id === job.structureId && structure.type === 'mine')
    : null;
  if (!mine) {
    return base;
  }
  const offsets = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
  ];
  for (const offset of offsets) {
    const x = mine.x + offset.x;
    const y = mine.y + offset.y;
    if (x < 0 || y < 0 || x >= runtime.gridWidth || y >= runtime.gridHeight) {
      continue;
    }
    const key = `${x},${y}`;
    if (structurePositions.has(key) || dwarfPositions.has(key)) {
      continue;
    }
    return { x, y };
  }
  return base;
}

// Normalize frame symbol characters.
function getFrameSymbols(frameConfig) {
  const pick = (value, fallback) => {
    const str = String(value || fallback);
    return str.length > 0 ? str[0] : fallback;
  };
  return {
    horizontal: pick(frameConfig.horizontal, '-'),
    vertical: pick(frameConfig.vertical, '|'),
    topLeft: pick(frameConfig.topLeft, '+'),
    topRight: pick(frameConfig.topRight, '+'),
    bottomLeft: pick(frameConfig.bottomLeft, '+'),
    bottomRight: pick(frameConfig.bottomRight, '+'),
  };
}

module.exports = { renderFrame, renderScreen, renderLayers, renderMapLayer, drawUiLayer };
