'use strict';

// Wild herds on the map (`display.wild_herds`, E194): where the map draws the wild herds of the hunting routes
// (src/simulation/land/hunting.js) and how. Presentation only: the simulation keeps each route's stock and moves
// it as one herd along its route in spring and autumn; this view reads that state and nothing else.
//   - A herd on its way is a column along its route, dense at the head and thinning at the tail, one glyph for
//     every `head_per_glyph` animals (at most `max_glyphs`); at a resting place on the route it spreads out.
//   - Between the migrations the route's stock, which the simulation keeps off the map, grazes on its seasonal
//     range: the quietest good grazing within `range_radius` of the half of its route it went to (the far half in
//     spring and summer, the near half in autumn and winter). Quiet is the distance from anything the dwarves
//     built or use (buildings, roads, camps, summer pastures); summer ranges favour high ground, winter ranges low
//     ground with forest for shelter, both water nearby, away from the map's edge. Two routes keep their ranges
//     apart.
//   - On its range a herd grazes spread out at dawn, by day and at dusk, wandering slowly around its range, and
//     rests close together by the forest edge or the water at night and in the middle of the day.
//   - The herd's coat follows the season: the `herd` colour in spring and summer, `herd_winter` in autumn and winter.
// Every position is a pure function of the state (terrain, map layers, buildings, roads, routes, herds, season and
// tick) and the settings, with an integer hash of its own (never `Math.random`); the quiet field and the ranges
// are cached by the data they are built from. Without the routes (hunting off) or with the option off the herds
// keep the old drawing (the head and its fixed offsets).

const { normalizeDayNight, darknessAt } = require('./day_night');

// Grazing value of each open land type; forest only shelters a resting herd at its edge.
const GRAZING = { pasture: 1, grass: 0.9, plain: 0.85, fertile: 0.8, food: 0.8, steppe: 0.7, hill: 0.6 };
const DEFAULT_CYCLE = { dayTicks: 150, nightTicks: 50, transitionTicks: 40, cycleTicks: 280 };
const CACHE_LIMIT = 8;
const quietCache = new Map();
const rangeCache = new Map();

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// Settings of the view, or null when it is off (the herds keep the old drawing).
function wildHerdSettings(config) {
  const raw = (config && config.display && config.display.wild_herds) || {};
  if (raw.enabled === false) return null;
  return {
    headPerGlyph: Math.max(1, num(raw.head_per_glyph, 9)),
    maxGlyphs: Math.max(1, Math.floor(num(raw.max_glyphs, 8))),
    quietDistance: Math.max(2, num(raw.quiet_distance, 12)),
    minDistance: Math.max(1, num(raw.min_distance, 5)),
    rangeRadius: Math.max(2, Math.floor(num(raw.range_radius, 20))),
    grazeRadius: Math.max(1, Math.floor(num(raw.graze_radius, 3))),
    wanderRadius: Math.max(0, Math.floor(num(raw.wander_radius, 3))),
    wanderTicks: Math.max(1, Math.floor(num(raw.wander_ticks, 80))),
    rangeSpacing: Math.max(0, num(raw.range_spacing, 8)),
  };
}

// Integer hash of up to four integers to [0, 1).
function hash01(a, b = 0, c = 0, d = 0) {
  let h = 0x811c9dc5;
  for (const v of [a, b, c, d]) {
    h = Math.imul(h ^ (v | 0), 0x01000193);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
  }
  return (h >>> 0) / 4294967296;
}

// A stable integer from a route id ("route_2" and the like).
function idNumber(id) {
  let h = 7;
  for (const ch of String(id)) h = Math.imul(h, 31) + ch.charCodeAt(0);
  return h | 0;
}

function terrainType(state, x, y) {
  const row = state.terrain && state.terrain.types && state.terrain.types[y];
  return row ? row[x] : undefined;
}

// Open land a herd grazes on.
function grazable(state, x, y) {
  return GRAZING[terrainType(state, x, y)] > 0;
}

// Forest next to open land: shelter for a resting herd.
function forestEdge(state, x, y) {
  if (terrainType(state, x, y) !== 'forest') return false;
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => grazable(state, x + dx, y + dy));
}

// The cells anything of the dwarves stands on or uses: buildings, roads, camps and the farms' summer pastures.
function disturbanceCells(state, width, height) {
  const cells = [];
  const add = (x, y) => {
    const cx = Math.round(Number(x)); const cy = Math.round(Number(y));
    if (Number.isFinite(cx) && Number.isFinite(cy) && cx >= 0 && cy >= 0 && cx < width && cy < height) cells.push(cy * width + cx);
  };
  for (const structure of state.structures || []) {
    if (!structure) continue;
    add(structure.x, structure.y);
    if (structure.herd && structure.herd.summer) add(structure.herd.summer.x, structure.herd.summer.y);
  }
  const roads = state.roads && state.roads.types;
  if (roads && state.roads.width === width) {
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (roads[y] && roads[y][x]) cells.push(y * width + x);
  }
  for (const camp of (state.externalCamps && state.externalCamps.camps) || []) if (camp) add(camp.x, camp.y);
  return cells.sort((a, b) => a - b);
}

function remember(cache, key, value) {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

// Steps from every cell to the nearest disturbance (capped), cached by the map and the disturbance cells.
function quietField(state, width, height) {
  const sources = disturbanceCells(state, width, height);
  const key = `${width}x${height}:${(state.mapLayers && state.mapLayers.terrainKey) || ''}:${sources.join(',')}`;
  const cached = quietCache.get(key);
  if (cached) return cached;
  const cap = 255;
  const distance = new Uint8Array(width * height).fill(cap);
  const queue = new Int32Array(width * height);
  let head = 0; let tail = 0;
  for (const index of sources) {
    if (distance[index] === 0) continue;
    distance[index] = 0;
    queue[tail++] = index;
  }
  while (head < tail) {
    const index = queue[head++];
    const x = index % width; const y = (index - x) / width;
    const next = distance[index] + 1;
    if (next >= cap) continue;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const at = ny * width + nx;
      if (distance[at] <= next) continue;
      distance[at] = next;
      queue[tail++] = at;
    }
  }
  return remember(quietCache, key, { key, distance });
}

// Normalised elevation (0 lowest, 1 highest of the map), or null without an elevation layer.
function elevationAt(layers, index, span) {
  if (!span) return null;
  return (layers.elevation[index] - span.min) / span.range;
}

function elevationSpan(layers) {
  if (!layers || !layers.elevation || !layers.elevation.length) return null;
  let min = Infinity; let max = -Infinity;
  for (const value of layers.elevation) { if (value < min) min = value; if (value > max) max = value; }
  return max - min > 1e-6 ? { min, range: max - min } : null;
}

// How good a cell is as the heart of a seasonal range (0 when the herd would not graze there).
function rangeScore(state, settings, layers, span, quiet, kind, x, y, steps) {
  const { width } = layers;
  const index = y * width + x;
  const forage = GRAZING[terrainType(state, x, y)] || 0;
  if (forage <= 0) return 0;
  const d = quiet.distance[index];
  if (d < settings.minDistance) return 0;
  const calm = Math.min(1, (d - settings.minDistance + 1) / Math.max(1, settings.quietDistance - settings.minDistance + 1));
  let room = 0;
  let shelter = 0;
  const r = settings.grazeRadius;
  for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
    if (Math.abs(dx) + Math.abs(dy) > r) continue;
    const nx = x + dx; const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= layers.height) continue;
    if (grazable(state, nx, ny) && quiet.distance[ny * width + nx] >= settings.minDistance - 1) room += 1;
    else if (forestEdge(state, nx, ny)) shelter += 1;
  }
  const roomFactor = Math.min(1, room / (settings.maxGlyphs * 1.5));
  const water = layers.waterDistance && layers.waterDistance[index] <= 4 ? 1.15 : 1;
  const e = elevationAt(layers, index, span);
  let season = 1;
  if (e !== null) season = kind === 'summer' ? 0.5 + e : 1.5 - e;
  if (kind === 'winter' && shelter > 0) season *= 1.2;
  // Away from the map's edge, so a range lies inside the valley rather than along its frame.
  const edge = Math.min(x, y, width - 1 - x, layers.height - 1 - y);
  const inside = Math.min(1, (edge + 1) / 5);
  return forage * calm * roomFactor * water * season * inside * (1 - 0.01 * steps);
}

// The heart of each route's range for a season kind ('summer' or 'winter'), routes in order and kept
// `range_spacing` apart; cached by the quiet field, the routes and the kind.
function rangeSites(state, settings, layers, quiet, routes, kind) {
  const key = `${quiet.key}|${kind}|${JSON.stringify(settings)}|${routes.map((route) => `${route.id}:${route.path.length}`).join(',')}`;
  const cached = rangeCache.get(key);
  if (cached) return cached;
  const { width, height } = layers;
  const span = elevationSpan(layers);
  const sites = new Map();
  const taken = [];
  for (const route of routes) {
    const path = Array.isArray(route.path) ? route.path : [];
    if (path.length < 2) continue;
    const half = Math.floor(path.length / 2);
    const seeds = kind === 'summer' ? path.slice(half) : path.slice(0, half + 1);
    const steps = new Int16Array(width * height).fill(-1);
    const queue = [];
    for (const tile of seeds) {
      const index = tile.y * width + tile.x;
      if (tile.x < 0 || tile.y < 0 || tile.x >= width || tile.y >= height || steps[index] >= 0) continue;
      steps[index] = 0;
      queue.push(index);
    }
    let best = null;
    let bestScore = 0;
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      const x = index % width; const y = (index - x) / width;
      let score = rangeScore(state, settings, layers, span, quiet, kind, x, y, steps[index]);
      for (const site of taken) if (Math.abs(site.x - x) + Math.abs(site.y - y) < settings.rangeSpacing) score *= 0.3;
      if (score > bestScore) { bestScore = score; best = { x, y }; }
      if (steps[index] >= settings.rangeRadius) continue;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const at = ny * width + nx;
        if (steps[at] >= 0) continue;
        const type = terrainType(state, nx, ny);
        if (!(GRAZING[type] > 0) && type !== 'forest') continue;
        steps[at] = steps[index] + 1;
        queue.push(at);
      }
    }
    if (!best) continue;
    // Where the herd rests: the nearest forest edge, else open land by the water, within the graze radius.
    let rest = best;
    let restDistance = Infinity;
    const r = settings.grazeRadius + 1;
    for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
      const nx = best.x + dx; const ny = best.y + dy;
      const d = Math.abs(dx) + Math.abs(dy);
      if (d > r || d >= restDistance || nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nearWater = layers.waterDistance && layers.waterDistance[ny * width + nx] <= 1 && grazable(state, nx, ny);
      if ((forestEdge(state, nx, ny) || nearWater) && quiet.distance[ny * width + nx] >= settings.minDistance) { rest = { x: nx, y: ny }; restDistance = d; }
    }
    sites.set(route.id, { x: best.x, y: best.y, rest });
    taken.push(best);
  }
  return remember(rangeCache, key, sites);
}

// Where in its day a herd on its range is: resting at night and in the middle of the day, else grazing.
function restingNow(config, tick) {
  const cycle = normalizeDayNight(config) || DEFAULT_CYCLE;
  if (darknessAt(cycle, tick) >= 0.5) return true;
  const phase = ((Math.floor(Number(tick) || 0) % cycle.cycleTicks) + cycle.cycleTicks) % cycle.cycleTicks;
  return phase >= cycle.dayTicks * 0.4 && phase < cycle.dayTicks * 0.6;
}

function glyphCount(settings, animals) {
  return Math.max(1, Math.min(settings.maxGlyphs, Math.ceil(Math.max(0, animals) / settings.headPerGlyph)));
}

// Cells of a herd spread out around (cx, cy): open land within the graze radius in a hashed order, first
// keeping a free cell between glyphs, then filling.
function spreadCells(state, settings, quiet, width, height, cx, cy, count, salt, minDistance) {
  const r = settings.grazeRadius;
  const candidates = [];
  for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
    if (Math.abs(dx) + Math.abs(dy) > r) continue;
    const x = cx + dx; const y = cy + dy;
    if (x < 0 || y < 0 || x >= width || y >= height || !grazable(state, x, y)) continue;
    if (quiet && quiet.distance[y * width + x] < minDistance) continue;
    candidates.push({ x, y, order: hash01(salt, x, y, 17) });
  }
  candidates.sort((a, b) => a.order - b.order || a.y - b.y || a.x - b.x);
  const chosen = [];
  const near = (c) => chosen.some((o) => Math.abs(o.x - c.x) + Math.abs(o.y - c.y) <= 1);
  for (const c of candidates) { if (chosen.length >= count) break; if (!near(c)) chosen.push(c); }
  for (const c of candidates) { if (chosen.length >= count) break; if (!chosen.includes(c)) chosen.push(c); }
  return chosen.map(({ x, y }) => ({ x, y }));
}

// Cells of a herd resting close together around (cx, cy): open land or forest edge, nearest first.
function clusterCells(state, width, height, cx, cy, count, salt) {
  const candidates = [];
  for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) {
    const x = cx + dx; const y = cy + dy;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    if (!grazable(state, x, y) && !forestEdge(state, x, y)) continue;
    candidates.push({ x, y, d: Math.abs(dx) + Math.abs(dy), order: hash01(salt, x, y, 29) });
  }
  candidates.sort((a, b) => a.d - b.d || a.order - b.order);
  return candidates.slice(0, count).map(({ x, y }) => ({ x, y }));
}

// The heading of a herd on its way: from its position towards its target, or along its route's whole length
// when it stands on the target already.
function headingOf(herd, route) {
  let dx = Number(herd.targetX) - Number(herd.x);
  let dy = Number(herd.targetY) - Number(herd.y);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) {
    const first = route.path[0]; const last = route.path[route.path.length - 1];
    const sign = Number(herd.direction) < 0 ? -1 : 1;
    dx = sign * (last.x - first.x); dy = sign * (last.y - first.y);
  }
  if (dx === 0 && dy === 0) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'east' : 'west';
  return dy > 0 ? 'south' : 'north';
}

// Column cells of a herd on its route: the head, then the cells behind it, every other one in the last part.
function columnCells(route, herd, count) {
  const path = route.path;
  const dense = Math.ceil(count * 0.6);
  const cells = [];
  for (let i = 0; i < count; i += 1) {
    const back = i < dense ? i : dense + 2 * (i - dense);
    const index = Number(herd.pathIndex) - Number(herd.direction || 1) * back;
    if (index < 0 || index >= path.length) break;
    cells.push({ x: path[index].x, y: path[index].y });
  }
  return cells;
}

// The legacy drawing: the herd's head and its fixed offsets.
function legacyCells(herd) {
  const offsets = Array.isArray(herd.offsets) && herd.offsets.length > 0 ? herd.offsets : [{ dx: 0, dy: 0 }];
  return offsets.map((offset) => ({ x: Number(herd.x) + Number(offset.dx || 0), y: Number(herd.y) + Number(offset.dy || 0) }));
}

// Every wild herd the map draws: [{ id, routeId, mode, range, heading, remaining, initial, taken, coat, x, y,
// cells }]. `mode` is 'migrating', 'stopover' (resting at a place on its route), 'grazing' or 'resting' (on its
// range), null for the legacy drawing; `range` 'summer' or 'winter' on a range; `coat` 'summer' or 'winter'.
function wildHerdsView(state, config) {
  if (!state) return [];
  const herds = ((state.wildlife && state.wildlife.herds) || []).filter((herd) => herd && Number(herd.remaining || 0) > 0);
  const settings = wildHerdSettings(config);
  const layers = state.mapLayers;
  const routes = state.hunting && Array.isArray(state.hunting.routes) ? state.hunting.routes : [];
  const legacy = (herd) => ({
    id: herd.id, routeId: herd.routeId || null, mode: null, range: null, heading: null, remaining: Number(herd.remaining || 0),
    initial: Number(herd.initial || 0), taken: Number(herd.taken || 0), coat: 'summer', x: herd.x, y: herd.y, cells: legacyCells(herd),
  });
  if (!settings || !layers || !layers.width || !routes.length || !state.terrain) return herds.map(legacy);
  const { width, height } = layers;
  const season = state.season && state.season.name;
  const coat = season === 'autumn' || season === 'winter' ? 'winter' : 'summer';
  const tick = Math.floor(Number(state.tick) || 0);
  const byId = new Map(routes.map((route) => [route.id, route]));
  const view = [];
  const onMap = new Set();
  for (const herd of herds) {
    const route = herd.routeId ? byId.get(herd.routeId) : null;
    if (!route || !Array.isArray(route.path) || !route.path.length) { view.push(legacy(herd)); continue; }
    onMap.add(route.id);
    const count = glyphCount(settings, herd.remaining);
    const stopover = Number(herd.restRemaining || 0) > 0;
    const cells = stopover
      ? spreadCells(state, settings, null, width, height, herd.x, herd.y, count, idNumber(herd.id), 0)
      : columnCells(route, herd, count);
    if (!cells.length) cells.push({ x: herd.x, y: herd.y });
    view.push({
      id: herd.id, routeId: route.id, mode: stopover ? 'stopover' : 'migrating', range: null, heading: headingOf(herd, route),
      remaining: Number(herd.remaining || 0), initial: Number(herd.initial || 0), taken: Number(herd.taken || 0), coat,
      x: herd.x, y: herd.y, cells,
    });
  }
  const grazingRoutes = routes.filter((route) => !onMap.has(route.id) && Math.floor(Number(route.stock) || 0) >= 1);
  if (!grazingRoutes.length || !season) return view;
  const kind = season === 'spring' || season === 'summer' ? 'summer' : 'winter';
  const quiet = quietField(state, width, height);
  const sites = rangeSites(state, settings, layers, quiet, routes, kind);
  const resting = restingNow(config, tick);
  for (const route of grazingRoutes) {
    const site = sites.get(route.id);
    if (!site) continue;
    const salt = idNumber(route.id);
    const animals = Math.floor(Number(route.stock));
    const count = glyphCount(settings, animals);
    let cells;
    let anchor;
    if (resting) {
      anchor = site.rest;
      cells = clusterCells(state, width, height, anchor.x, anchor.y, count, salt);
    } else {
      // The grazing centre drifts from one hashed point of the range to the next over `wander_ticks`.
      const period = Math.floor(tick / settings.wanderTicks);
      const t = (tick - period * settings.wanderTicks) / settings.wanderTicks;
      const point = (k) => {
        const w = settings.wanderRadius;
        return [Math.round((hash01(salt, k, 1) * 2 - 1) * w), Math.round((hash01(salt, k, 2) * 2 - 1) * w)];
      };
      const [ax, ay] = point(period);
      const [bx, by] = point(period + 1);
      const cx = site.x + Math.round(ax + (bx - ax) * t);
      const cy = site.y + Math.round(ay + (by - ay) * t);
      anchor = cx >= 0 && cy >= 0 && cx < width && cy < height && grazable(state, cx, cy) && quiet.distance[cy * width + cx] >= settings.minDistance
        ? { x: cx, y: cy } : { x: site.x, y: site.y };
      cells = spreadCells(state, settings, quiet, width, height, anchor.x, anchor.y, count, salt + period, settings.minDistance - 1);
    }
    if (!cells.length) cells = [{ x: site.x, y: site.y }];
    view.push({
      id: `range:${route.id}`, routeId: route.id, mode: resting ? 'resting' : 'grazing', range: kind, heading: null,
      remaining: animals, initial: 0, taken: 0, coat, x: cells[0].x, y: cells[0].y, cells,
    });
  }
  return view;
}

// The herds of the view with a glyph on (x, y).
function herdsAtCell(view, x, y) {
  return view.filter((herd) => herd.cells.some((cell) => cell.x === x && cell.y === y));
}

// Colour key of a herd's coat: `herd_winter` when the palette has it and the coat is the winter one.
function herdColorKey(herd, colors) {
  return herd && herd.coat === 'winter' && colors && colors.map && colors.map.herd_winter ? 'herd_winter' : 'herd';
}

module.exports = { wildHerdSettings, wildHerdsView, herdsAtCell, herdColorKey };
