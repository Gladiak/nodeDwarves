'use strict';

function before(a, b) {
  return a.score < b.score || (a.score === b.score && a.index <= b.index);
}

function push(heap, item) {
  let index = heap.length;
  heap.push(item);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (before(heap[parent], item)) break;
    heap[index] = heap[parent];
    index = parent;
  }
  heap[index] = item;
}

function pop(heap) {
  const first = heap[0];
  const last = heap.pop();
  if (!heap.length) return first;
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    let child = index * 2 + 1;
    if (child + 1 < heap.length && before(heap[child + 1], heap[child])) child += 1;
    if (before(last, heap[child])) break;
    heap[index] = heap[child];
    index = child;
  }
  heap[index] = last;
  return first;
}

// Weighted four-neighbour search over the static atlas. Equal candidates have a stable cell-id order.
function findTradePath(atlas, from, to, terrainCosts) {
  const { width, height, terrain } = atlas;
  const start = from.y * width + from.x;
  const end = to.y * width + to.x;
  const distance = new Float64Array(width * height).fill(Infinity);
  const previous = new Int32Array(width * height).fill(-1);
  const heap = [];
  distance[start] = 0;
  push(heap, { index: start, cost: 0, score: Math.abs(from.x - to.x) + Math.abs(from.y - to.y) });
  while (heap.length) {
    const { index, cost } = pop(heap);
    if (cost !== distance[index]) continue;
    if (index === end) {
      const path = [];
      for (let at = end; at !== -1; at = previous[at]) path.push({ x: at % width, y: Math.floor(at / width) });
      return { path: path.reverse(), cost };
    }
    const x = index % width;
    const y = Math.floor(index / width);
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height || terrain.walkable?.[ny]?.[nx] === false) continue;
      const type = terrain.types[ny][nx];
      const step = Object.hasOwn(terrainCosts, type) ? terrainCosts[type] : 1;
      if (step === null) continue;
      const next = ny * width + nx;
      const nextCost = cost + step;
      if (nextCost >= distance[next]) continue;
      distance[next] = nextCost;
      previous[next] = index;
      push(heap, { index: next, cost: nextCost, score: nextCost + Math.abs(nx - to.x) + Math.abs(ny - to.y) });
    }
  }
  return null;
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function buildTradeRoute(atlas, sites, settings) {
  // Keep the path orientation stable even if the player marks the same sites in reverse order.
  const [first, second] = sites.slice().sort(byId);
  const result = findTradePath(atlas, first.location, second.location, settings.terrainCosts);
  const travelTicks = result ? Math.max(1, Math.ceil(result.cost * settings.ticksPerTravelCost / settings.barrierTicks))
    * settings.barrierTicks : null;
  return { id: `route:${first.id}~${second.id}`, endpoints: [first.id, second.id], path: result?.path || [],
    cost: result?.cost ?? null, travelTicks, capacityLots: settings.capacityLots, blockedUntilTick: 0 };
}

// Regional route graph: a minimum spanning tree over the land paths between every pair of holds keeps
// all of them connected, then the cheapest remaining pairs add alternatives (up to `extraRoutes`) while
// no hold exceeds `maxDegree` routes. Costs tie on the route id, so the graph is a pure function of the
// atlas and the sites. Pairs without a land path are left out; `connected` reports whether one network
// joins every hold.
function buildRouteGraph(atlas, sites, settings) {
  const ordered = sites.slice().sort(byId);
  const candidates = [];
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = i + 1; j < ordered.length; j += 1) {
      const route = buildTradeRoute(atlas, [ordered[i], ordered[j]], settings);
      if (route.path.length) candidates.push(route);
    }
  }
  candidates.sort((a, b) => a.cost - b.cost || byId(a, b));
  const parent = new Map(ordered.map(({ id }) => [id, id]));
  const find = (id) => {
    while (parent.get(id) !== id) id = parent.get(id);
    return id;
  };
  const degree = new Map(ordered.map(({ id }) => [id, 0]));
  const chosen = new Set();
  for (const route of candidates) {
    const [a, b] = route.endpoints.map(find);
    if (a === b) continue;
    parent.set(a, b);
    chosen.add(route);
    route.endpoints.forEach((id) => degree.set(id, degree.get(id) + 1));
  }
  let extras = settings.extraRoutes ?? 0;
  for (const route of candidates) {
    if (extras <= 0) break;
    if (chosen.has(route) || route.endpoints.some((id) => degree.get(id) >= (settings.maxDegree ?? Infinity))) continue;
    chosen.add(route);
    route.endpoints.forEach((id) => degree.set(id, degree.get(id) + 1));
    extras -= 1;
  }
  const roots = new Set(ordered.map(({ id }) => find(id)));
  return { routes: candidates.filter((route) => chosen.has(route)).sort(byId), connected: roots.size <= 1 };
}

module.exports = { buildRouteGraph, buildTradeRoute, findTradePath };
