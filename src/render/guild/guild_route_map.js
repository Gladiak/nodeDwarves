'use strict';

// Route views of the Explorers' Guild detail page (EVIDENCE.md 6.1): a surface mission's walk from its village
// to the destination on a scaled map of the real terrain (the walked stretch, the party, villages and roads), or
// an Underrealm mission's shaft down to its floor (the party's depth, the crew and the seals on the target
// floor). Read-only and RNG-free; the traced path is cached by the terrain grid it was traced on.

const { walkingSteps } = require('../../simulation/guild/explorers_guild');
const { describeBoons, missionEffect } = require('../../simulation/guild/guild_effects');
const { seg, rowLength, fitRow, cut } = require('./guild_visuals');
const { clamp } = require('../../utils');
const { translator } = require('../../i18n');
const { terrainGlyph } = require('../../state/sea');

const pathCache = new WeakMap();
const PATH_CACHE_LIMIT = 32;

// Village a surface offer leaves from (the first village when the recorded one is gone).
function originVillage(state, offer) {
  const villages = Array.isArray(state.villages) ? state.villages : [];
  const id = offer.destination && offer.destination.villageId;
  return villages.find((village) => village.id === id) || villages[0] || null;
}

// Cells from the village centre to the destination along shortest walking steps (null when unreachable).
function tracePath(state, origin, destination) {
  const walkable = state.terrain && state.terrain.walkable;
  if (!Array.isArray(walkable) || !origin || !destination) return null;
  let perGrid = pathCache.get(walkable);
  if (!perGrid) {
    perGrid = new Map();
    pathCache.set(walkable, perGrid);
  }
  const key = `${origin.x},${origin.y}>${destination.x},${destination.y}`;
  if (perGrid.has(key)) return perGrid.get(key);
  const field = walkingSteps(state, origin);
  let path = null;
  if (field) {
    const { width, height, steps } = field;
    let x = destination.x;
    let y = destination.y;
    if (x >= 0 && y >= 0 && x < width && y < height && steps[y * width + x] >= 0) {
      path = [{ x, y }];
      // Walk down the step field: each step moves to a neighbour one step closer to the village.
      while (steps[y * width + x] > 0) {
        const want = steps[y * width + x] - 1;
        const next = [[1, 0], [-1, 0], [0, 1], [0, -1]]
          .map(([dx, dy]) => ({ x: x + dx, y: y + dy }))
          .find((cell) => cell.x >= 0 && cell.y >= 0 && cell.x < width && cell.y < height && steps[cell.y * width + cell.x] === want);
        if (!next) break;
        x = next.x;
        y = next.y;
        path.push({ x, y });
      }
      path.reverse();
    }
  }
  if (perGrid.size >= PATH_CACHE_LIMIT) perGrid.clear();
  perGrid.set(key, path);
  return path;
}

// How far from home a party is, as a share of the way out (null for an offer still on the board).
function awayShare(party) {
  if (!party) return null;
  const out = Math.max(1, Number(party.offer.outboundTicks) || 1);
  if (party.phase === 'outbound') return clamp((Number(party.travelled) || 0) / out, 0, 1);
  if (party.phase === 'onSite') return 1;
  return clamp((Number(party.phaseTicks) || 0) / out, 0, 1);
}

// Open land drawn blank at map scale, so the route stands out against the landmarks that shape it.
const OPEN_LAND = new Set(['plain', 'steppe', 'grass', 'pasture']);

// Glyph and colour key of one terrain type at map scale.
function terrainCell(type, config, colorMap) {
  if (OPEN_LAND.has(type)) return { symbol: ' ', key: null };
  const terrain = (config.display && config.display.terrain) || {};
  const symbols = terrain.symbols || {};
  const mountain = terrain.mountainSymbols || {};
  let symbol = terrainGlyph(symbols, type);
  if (type === 'stone') symbol = mountain.medium || symbols.mountain;
  if (type === 'river') symbol = symbols.water || symbols.lake;
  const key = colorMap[`terrain_${type}`] ? `terrain_${type}` : 'menu_muted';
  return { symbol: symbol || '.', key };
}

// A titled box of `width` x `height` cells around content rows.
function frameBox(title, rows, width, height) {
  const inner = Math.max(1, width - 2);
  const head = [seg('┌─', 'menu_divider'), seg(` ${cut(title, Math.max(0, inner - 4))} `, 'hud_header')];
  const top = fitRow([...head, seg('─'.repeat(Math.max(0, inner + 1 - rowLength(head))), 'menu_divider'), seg('┐', 'menu_divider')], width);
  const out = [top];
  for (let index = 0; index < height - 2; index += 1) {
    out.push([seg('│', 'menu_divider'), ...fitRow(rows[index] || [], inner), seg('│', 'menu_divider')]);
  }
  out.push([seg(`└${'─'.repeat(inner)}┘`, 'menu_divider')]);
  return out;
}

// The surface route: a scaled map around the village and the destination, the path dotted on it.
function surfaceRoute(state, config, offer, party, width, height, colorMap) {
  const innerWidth = width - 2;
  const innerHeight = height - 3;
  const types = state.terrain && state.terrain.types;
  const origin = originVillage(state, offer);
  const goal = offer.destination;
  if (!Array.isArray(types) || !types.length || !origin || !goal || innerWidth < 8 || innerHeight < 3) return null;
  const mapHeight = types.length;
  const mapWidth = types[0].length;
  const path = tracePath(state, origin.center, goal) || [origin.center, { x: goal.x, y: goal.y }];
  // Viewport: the path's box with a margin, grown to the box's shape, scaled down when it is larger.
  const xs = path.map((cell) => cell.x);
  const ys = path.map((cell) => cell.y);
  const minX = Math.min(...xs) - 3;
  const maxX = Math.max(...xs) + 3;
  const minY = Math.min(...ys) - 2;
  const maxY = Math.max(...ys) + 2;
  const scale = Math.max(1, (maxX - minX + 1) / innerWidth, (maxY - minY + 1) / innerHeight);
  const viewWidth = Math.min(mapWidth, innerWidth * scale);
  const viewHeight = Math.min(mapHeight, innerHeight * scale);
  const left = clamp((minX + maxX + 1) / 2 - viewWidth / 2, 0, Math.max(0, mapWidth - viewWidth));
  const top = clamp((minY + maxY + 1) / 2 - viewHeight / 2, 0, Math.max(0, mapHeight - viewHeight));
  const cellOf = (x, y) => {
    const cx = Math.floor((x + 0.5 - left) * innerWidth / viewWidth);
    const cy = Math.floor((y + 0.5 - top) * innerHeight / viewHeight);
    return cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight ? cy * innerWidth + cx : -1;
  };
  const cells = new Array(innerWidth * innerHeight).fill(null);
  const roads = state.roads && Array.isArray(state.roads.types) ? state.roads.types : null;
  for (let cy = 0; cy < innerHeight; cy += 1) {
    for (let cx = 0; cx < innerWidth; cx += 1) {
      const x = Math.min(mapWidth - 1, Math.floor(left + (cx + 0.5) * viewWidth / innerWidth));
      const y = Math.min(mapHeight - 1, Math.floor(top + (cy + 0.5) * viewHeight / innerHeight));
      const road = roads && roads[y] && roads[y][x];
      cells[cy * innerWidth + cx] = road ? { symbol: '░', key: 'terrain_road' } : terrainCell(String(types[y][x] || 'plain'), config, colorMap);
    }
  }
  const share = awayShare(party);
  const reached = share === null ? -1 : Math.round(share * (path.length - 1));
  path.forEach((point, index) => {
    const cell = cellOf(point.x, point.y);
    if (cell < 0) return;
    cells[cell] = index <= reached ? { symbol: '•', key: 'menu_heading' } : { symbol: '∙', key: 'menu_value' };
  });
  for (const village of state.villages || []) {
    const cell = cellOf(village.center.x, village.center.y);
    if (cell >= 0) cells[cell] = { symbol: '⌂', key: village.id === origin.id ? 'menu_heading' : 'house' };
  }
  const goalCell = cellOf(goal.x, goal.y);
  if (goalCell >= 0) cells[goalCell] = { symbol: '♦', key: 'alert_warning' };
  if (reached >= 0) {
    const at = cellOf(path[reached].x, path[reached].y);
    if (at >= 0) cells[at] = { symbol: '☻', key: 'guild_rune_glow' };
  }
  const rows = [];
  for (let cy = 0; cy < innerHeight; cy += 1) {
    rows.push(cells.slice(cy * innerWidth, (cy + 1) * innerWidth).map((cell) => seg(cell.symbol, cell.key)));
  }
  const tr = translator(config);
  const legend = [seg(' ⌂', 'menu_heading'), seg(` V${origin.id}  `, 'menu_muted'), seg('♦', 'alert_warning'), seg(` ${tr('guild.route.goal')}  `, 'menu_muted')];
  if (party) legend.push(seg('☻', 'guild_rune_glow'), seg(` ${tr('guild.route.party')}  `, 'menu_muted'), seg('•', 'menu_heading'), seg(` ${tr('guild.route.walked')}`, 'menu_muted'));
  else legend.push(seg('∙', 'menu_value'), seg(` ${tr('guild.route.the_way')}`, 'menu_muted'));
  rows.push(legend);
  return frameBox(tr('guild.route.title', { count: path.length - 1 }), rows, width, height);
}

// The Underrealm shaft: surface, the floors down to the target, the party's depth, crew and seals.
function deepRoute(state, config, offer, party, width, height) {
  const depth = Math.max(1, Number(offer.destination && offer.destination.depth) || 1);
  const innerWidth = width - 2;
  const floors = Math.min(depth, Math.max(1, height - 4));
  if (innerWidth < 16 || height < 5) return null;
  // Floors shown: the deepest ones when the shaft is taller than the box.
  const first = depth - floors + 1;
  const share = awayShare(party);
  const partyDepth = share === null ? -1 : Math.round(share * depth);
  const crew = (state.underrealm && state.underrealm.crew && state.underrealm.crew.assignedByDepth) || {};
  const seals = describeBoons(state, config).find((boon) => boon.kind === 'seals');
  const sealsHere = seals ? (seals.floors.find((floor) => floor.depth === depth) || { seals: 0 }).seals : 0;
  const sealEffect = seals ? missionEffect(config, 'seal_burrows') : null;
  const maxSeals = sealEffect ? Math.max(0, Number(sealEffect.maxSeals) || 0) : 0;
  const shaft = Math.min(10, Math.floor(innerWidth / 3));
  const band = (text, key) => seg(text, key);
  const tr = translator(config);
  const rows = [];
  const surface = [seg(` ${tr('guild.route.surface_short')} `, 'menu_muted'), band('"'.repeat(shaft - 1), 'terrain_plain'), seg(partyDepth === 0 ? '☻' : '⌂', partyDepth === 0 ? 'guild_rune_glow' : 'house'), band('"'.repeat(shaft), 'terrain_plain')];
  rows.push(surface);
  for (let level = first; level <= depth; level += 1) {
    const here = level === partyDepth;
    const target = level === depth;
    const core = here ? seg('☻', 'guild_rune_glow') : target ? seg('♦', 'alert_warning') : seg('║', 'guild_stone');
    const row = [seg(` ${tr('guild.depth_letter')}${String(level).padEnd(2)} `, target ? 'menu_heading' : 'menu_muted'), band('▓'.repeat(shaft - 1), 'guild_rock_shade'), core, band('▓'.repeat(shaft), 'guild_rock_shade')];
    const notes = [];
    if (target) notes.push(seg(` ◄ ${tr('guild.route.goal')}`, 'alert_warning'));
    const delvers = Number(crew[level] || 0);
    if (delvers > 0) notes.push(seg(` ${tr('guild.route.delvers', { count: delvers })}`, 'menu_muted'));
    if (target && seals) notes.push(seg(` ${tr('guild.route.seals')} `, 'menu_muted'), seg('■'.repeat(sealsHere), 'armory'), seg('∙'.repeat(Math.max(0, maxSeals - sealsHere)), 'menu_divider'));
    rows.push([...row, ...notes]);
  }
  const legend = [seg(' ♦', 'alert_warning'), seg(` ${tr('guild.route.goal')}  `, 'menu_muted')];
  const where = partyDepth === 0 ? tr('guild.route.the_surface') : tr('guild.depth_short', { depth: partyDepth });
  if (party) legend.push(seg('☻', 'guild_rune_glow'), seg(` ${tr('guild.route.party_at', { where })}`, 'menu_muted'));
  while (rows.length < height - 3) rows.push([]);
  rows.push(legend);
  return frameBox(tr('guild.route.shaft_title', { depth }), rows, width, height);
}

// The route box of a mission (null when it does not fit).
function buildRouteBox(state, config, offer, party, width, height, colorMap = {}) {
  if (width < 18 || height < 5) return null;
  if (offer.destination && offer.destination.depth) {
    // The shaft is as tall as its floors (frame, surface, floors and legend).
    const depth = Math.max(1, Number(offer.destination.depth) || 1);
    return deepRoute(state, config, offer, party, width, Math.min(height, depth + 4));
  }
  return surfaceRoute(state, config, offer, party, width, height, colorMap);
}

module.exports = { buildRouteBox, tracePath, awayShare };
