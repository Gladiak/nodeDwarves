'use strict';

// The trade roads (`trade.caravans`, TRADE.md 5.5 and the look 2B): the way a caravan walks from the trading post to
// the map's edge on its town's side, a least-cost 4-connected walk over the land (roads cheap, `trade.caravans.road`
// costs for the land, a river forded at `ford`, a building walked round at `building`, a field at `field`, lakes and
// the sea closed), ending on the first edge cell of that side it reaches. Pure on the terrain, the roads, the
// buildings, the fields and the settings, cached per terrain by them; read by the caravans (the walk's length) and by the map (the road marked in
// gold, the caravans on it, the signposts). Never `Math.random`.

const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const CLOSED = new Set(['lake', 'sea', 'water']);

// The road costs, or null when the caravans are off.
function roadSettings(config) {
  const caravans = config && config.trade && config.trade.caravans;
  if (!caravans || caravans.enabled !== true) return null;
  return caravans.road || {};
}

function createHeap() {
  return { costs: [], cells: [] };
}

function heapPush(heap, c, cell) {
  const { costs, cells } = heap;
  let i = costs.length;
  costs.push(c);
  cells.push(cell);
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (costs[parent] <= costs[i]) break;
    [costs[parent], costs[i]] = [costs[i], costs[parent]];
    [cells[parent], cells[i]] = [cells[i], cells[parent]];
    i = parent;
  }
}

function heapPop(heap) {
  const { costs, cells } = heap;
  const top = [costs[0], cells[0]];
  const lastCost = costs.pop();
  const lastCell = cells.pop();
  if (costs.length) {
    costs[0] = lastCost;
    cells[0] = lastCell;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let best = i;
      if (left < costs.length && costs[left] < costs[best]) best = left;
      if (right < costs.length && costs[right] < costs[best]) best = right;
      if (best === i) break;
      [costs[best], costs[i]] = [costs[i], costs[best]];
      [cells[best], cells[i]] = [cells[i], cells[best]];
      i = best;
    }
  }
  return top;
}

// Whether a cell lies on the map's edge of `side`.
function onSide(side, x, y, width, height) {
  if (side === 'north') return y === 0;
  if (side === 'south') return y === height - 1;
  if (side === 'west') return x === 0;
  if (side === 'east') return x === width - 1;
  return false;
}

// The least-cost walk from `start` to the edge of `side`: the cells after the start, or [] when none is open.
function planRoad(input, start, side, settings) {
  const { width, height, terrain, roads, buildings } = input;
  const fields = input.fields || new Set();
  const terrainCost = settings.terrain || {};
  const step = (cell) => {
    const x = cell % width;
    const y = (cell - x) / width;
    if (roads[y] && roads[y][x]) return Number(settings.road) || 0.25;
    const type = terrain[y] && terrain[y][x];
    if (!type || CLOSED.has(type)) return Infinity;
    const base = type === 'river' ? Number(settings.ford) || 4 : Number(terrainCost[type]);
    if (!Number.isFinite(base)) return Infinity;
    return base + (buildings.has(cell) ? Number(settings.building) || 0 : 0) + (fields.has(cell) ? Number(settings.field) || 0 : 0);
  };
  const size = width * height;
  const dist = new Float64Array(size).fill(Infinity);
  const prev = new Int32Array(size).fill(-1);
  const first = start.y * width + start.x;
  const heap = createHeap();
  dist[first] = 0;
  heapPush(heap, 0, first);
  while (heap.costs.length) {
    const [d, cell] = heapPop(heap);
    if (d > dist[cell]) continue;
    const x = cell % width;
    const y = (cell - x) / width;
    if (cell !== first && onSide(side, x, y, width, height)) {
      const out = [];
      for (let c = cell; c !== first; c = prev[c]) out.push({ x: c % width, y: Math.floor(c / width) });
      return out.reverse();
    }
    for (const [dx, dy] of STEPS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      const c = step(next);
      if (!Number.isFinite(c)) continue;
      if (d + c < dist[next]) {
        dist[next] = d + c;
        prev[next] = cell;
        heapPush(heap, d + c, next);
      }
    }
  }
  return [];
}

function hashText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const cache = new WeakMap();

// The walk from (x, y) to the edge of `side` on this state's surface (cached per terrain by the roads, the buildings
// and the settings); [] when the caravans are off or no way is open.
function tradeRoad(state, config, from, side) {
  const settings = roadSettings(config);
  const terrain = state && state.terrain;
  const roadGrid = state && state.roads;
  if (!settings || !from || !terrain || !Array.isArray(terrain.types)) return [];
  const width = Number(terrain.width) || terrain.types[0].length;
  const height = Number(terrain.height) || terrain.types.length;
  const roads = roadGrid && Array.isArray(roadGrid.types) ? roadGrid.types : [];
  let roadKey = '';
  for (let y = 0; y < height; y += 1) {
    const row = roads[y];
    if (!row) continue;
    for (let x = 0; x < width; x += 1) if (row[x]) roadKey += `${y * width + x},`;
  }
  const buildings = new Set();
  const fields = new Set();
  for (const entry of state.structures || []) {
    if (!entry || !Number.isFinite(entry.x) || !Number.isFinite(entry.y)) continue;
    (entry.type === 'field' ? fields : buildings).add(entry.y * width + entry.x);
  }
  const key = `${from.x},${from.y}|${side}|${hashText(roadKey)}${roadKey.length}|${hashText([...buildings].join(','))}|${hashText([...fields].join(','))}|${hashText(JSON.stringify(settings))}`;
  let entries = cache.get(terrain);
  if (!entries) {
    entries = new Map();
    cache.set(terrain, entries);
  }
  if (entries.has(key)) return entries.get(key);
  const road = planRoad({ width, height, terrain: terrain.types, roads, buildings, fields }, from, side, settings);
  if (entries.size > 16) entries.clear();
  entries.set(key, road);
  return road;
}

module.exports = { planRoad, tradeRoad, onSide };
