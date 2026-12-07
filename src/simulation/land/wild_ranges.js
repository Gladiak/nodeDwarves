'use strict';

// Seasonal ranges of the wild herds (stage 2 of the wild-herd plan, E195): pure helpers shared by the simulation
// (src/simulation/land/hunting.js, `hunting.ranges`) and the map (src/render/map/wild_herds.js).
//   - The quiet field: steps from every cell to the nearest thing the dwarves built or use (buildings, roads,
//     camps, the farms' summer pastures), capped at 255.
//   - A range's heart: within `rangeRadius` steps of the half of its route the herd spends the season at (the far
//     half in summer, the near half in winter), the open land with the best forage, calm, room to graze, water
//     nearby, high ground in summer and low sheltered ground in winter, away from the map's edge; two routes keep
//     their ranges `rangeSpacing` apart. Its resting place is the nearest forest edge or open land by the water.
//   - A range's calm in [0, 1]: 0 within `minDistance` of a disturbance, 1 from `quietDistance` on.
// Every function is pure on the state and the settings: no cache, no random draw.

// Grazing value of each open land type; forest only shelters a resting herd at its edge.
const GRAZING = { pasture: 1, grass: 0.9, plain: 0.85, fertile: 0.8, food: 0.8, steppe: 0.7, hill: 0.6 };
const QUIET_CAP = 255;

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

// The cells anything of the dwarves stands on or uses: buildings, roads, camps and the farms' summer pastures,
// as sorted cell indices.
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

// Steps from every cell to the nearest of the given disturbance cells (multi-source BFS, capped).
function quietDistances(width, height, sources) {
  const distance = new Uint8Array(width * height).fill(QUIET_CAP);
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
    if (next >= QUIET_CAP) continue;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const at = ny * width + nx;
      if (distance[at] <= next) continue;
      distance[at] = next;
      queue[tail++] = at;
    }
  }
  return distance;
}

// Calm of a cell in [0, 1] from its steps to the nearest disturbance.
function calmOf(settings, steps) {
  if (steps < settings.minDistance) return 0;
  return Math.min(1, (steps - settings.minDistance + 1) / Math.max(1, settings.quietDistance - settings.minDistance + 1));
}

function elevationSpan(layers) {
  if (!layers || !layers.elevation || !layers.elevation.length) return null;
  let min = Infinity; let max = -Infinity;
  for (const value of layers.elevation) { if (value < min) min = value; if (value > max) max = value; }
  return max - min > 1e-6 ? { min, range: max - min } : null;
}

// How good a cell is as the heart of a seasonal range (0 when the herd would not graze there).
// `distance` is the quiet field; `settings.roomCells` the grazing room a full range needs.
function rangeScore(state, settings, layers, span, distance, kind, x, y, steps) {
  const { width } = layers;
  const index = y * width + x;
  const forage = GRAZING[terrainType(state, x, y)] || 0;
  if (forage <= 0) return 0;
  const calm = calmOf(settings, distance[index]);
  if (calm <= 0) return 0;
  let room = 0;
  let shelter = 0;
  const r = settings.grazeRadius;
  for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
    if (Math.abs(dx) + Math.abs(dy) > r) continue;
    const nx = x + dx; const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= layers.height) continue;
    if (grazable(state, nx, ny) && distance[ny * width + nx] >= settings.minDistance - 1) room += 1;
    else if (forestEdge(state, nx, ny)) shelter += 1;
  }
  const roomFactor = Math.min(1, room / Math.max(1, settings.roomCells));
  const water = layers.waterDistance && layers.waterDistance[index] <= 4 ? 1.15 : 1;
  const e = span ? (layers.elevation[index] - span.min) / span.range : null;
  let season = 1;
  if (e !== null) season = kind === 'summer' ? 0.5 + e : 1.5 - e;
  if (kind === 'winter' && shelter > 0) season *= 1.2;
  // Away from the map's edge, so a range lies inside the valley rather than along its frame.
  const edge = Math.min(x, y, width - 1 - x, layers.height - 1 - y);
  const inside = Math.min(1, (edge + 1) / 5);
  return forage * calm * roomFactor * water * season * inside * (1 - 0.01 * steps);
}

// The heart of each route's range for a season kind ('summer' or 'winter'), routes in order:
// Map routeId -> { x, y, rest: { x, y }, calm }.
function computeRangeSites(state, settings, layers, distance, routes, kind) {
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
      let score = rangeScore(state, settings, layers, span, distance, kind, x, y, steps[index]);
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
      if ((forestEdge(state, nx, ny) || nearWater) && distance[ny * width + nx] >= settings.minDistance) { rest = { x: nx, y: ny }; restDistance = d; }
    }
    sites.set(route.id, { x: best.x, y: best.y, rest, calm: calmOf(settings, distance[best.y * width + best.x]) });
    taken.push(best);
  }
  return sites;
}

module.exports = {
  GRAZING, QUIET_CAP, terrainType, grazable, forestEdge, disturbanceCells, quietDistances, calmOf, elevationSpan,
  rangeScore, computeRangeSites,
};
