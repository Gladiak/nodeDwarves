'use strict';

// Cart tracks and footpaths on the map (`display.trails`, E272): scenery that links what the roads leave out. Roads
// join only the first villages and the mines; here a cart track runs from every village farther than
// `tracks.village_reach` from a road, and from every logging camp, to the nearest road, village or track, and a
// footpath runs from every outlying building (watchtowers, fishing huts, lodges, farms, ...) to the nearest road,
// village, track or footpath. Both are least-cost walks over the land (`costs`), laid in a fixed order (villages by
// id, buildings in the order they were built), so older ones stay put as the colony grows. A pure function of the
// terrain, the roads, the buildings and the settings, cached by them; never in the state, a save or the simulation,
// never `Math.random`. Dwarves walk as they always did: the trails change nothing in the game.

const KIND_TRACK = 1;
const KIND_FOOTPATH = 2;
const COLOR_KEYS = { [KIND_TRACK]: 'terrain_track', [KIND_FOOTPATH]: 'terrain_footpath' };
const SYMBOL_KEYS = ['horizontal', 'vertical', 'corner_ne', 'corner_nw', 'corner_se', 'corner_sw', 'tee_north', 'tee_south',
  'tee_east', 'tee_west', 'cross'];
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// The glyphs of one kind of trail, each a single character, or null when one is missing.
function symbolsOf(raw) {
  const out = {};
  for (const key of SYMBOL_KEYS) {
    const value = raw && raw[key];
    if (typeof value !== 'string' || value.length === 0) return null;
    out[key] = [...value][0];
  }
  return out;
}

// A list of strings from the config, or none.
function stringList(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
}

// A non-negative number from the config, or null.
function cost(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Normalized settings, or null when the trails are off.
// The trails' growth (`display.trails.growth`): ticks a cell for each kind, how long a new cell stays trodden and its
// glyph; null when off (every trail drawn whole).
function growthOf(raw) {
  if (!raw || raw.enabled !== true) return null;
  const pace = raw.ticks_per_cell || {};
  const symbol = typeof raw.trodden_symbol === 'string' && raw.trodden_symbol.length ? raw.trodden_symbol : null;
  if (!symbol) return null;
  return {
    pace: { [KIND_TRACK]: Math.max(0, Number(pace.track) || 0), [KIND_FOOTPATH]: Math.max(0, Number(pace.footpath) || 0) },
    trodden: Math.max(0, Number(raw.trodden_ticks) || 0),
    symbol,
  };
}

function trailsSettings(config) {
  const raw = config && config.display && config.display.trails;
  if (!raw || raw.enabled !== true) return null;
  const tracks = raw.tracks || {};
  const footpaths = raw.footpaths || {};
  const costs = raw.costs || {};
  const terrain = {};
  for (const [type, value] of Object.entries(costs.terrain || {})) {
    const n = cost(value);
    if (n !== null) terrain[type] = n;
  }
  const settings = {
    tracks: tracks.enabled === true ? {
      villageReach: Math.max(0, Math.floor(Number(tracks.village_reach) || 0)),
      reach: Math.max(0, Math.floor(Number(tracks.reach) || 0)),
      buildings: stringList(tracks.buildings),
      maxCost: Math.max(0, Number(tracks.max_cost) || 0),
      symbols: symbolsOf(tracks.symbols),
    } : null,
    footpaths: footpaths.enabled === true ? {
      reach: Math.max(0, Math.floor(Number(footpaths.reach) || 0)),
      buildings: stringList(footpaths.buildings),
      maxCost: Math.max(0, Number(footpaths.max_cost) || 0),
      symbols: symbolsOf(footpaths.symbols),
    } : null,
    costs: {
      road: cost(costs.road) ?? 0,
      trail: cost(costs.trail) ?? 0,
      field: cost(costs.field) ?? 0,
      ford: cost(costs.ford),
      terrain,
    },
    fordTerrain: stringList(raw.ford_terrain),
    growth: growthOf(raw.growth),
  };
  if (settings.tracks && !settings.tracks.symbols) settings.tracks = null;
  if (settings.footpaths && !settings.footpaths.symbols) settings.footpaths = null;
  return settings.tracks || settings.footpaths ? settings : null;
}

// Binary min-heap of (cost, cell) pairs on two parallel arrays.
function createHeap() {
  return { costs: [], cells: [] };
}

function heapPush(heap, c, cell) {
  const { costs, cells } = heap;
  let i = costs.length;
  costs.push(c);
  cells.push(cell);
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (costs[p] < costs[i] || (costs[p] === costs[i] && cells[p] <= cells[i])) break;
    [costs[p], costs[i]] = [costs[i], costs[p]];
    [cells[p], cells[i]] = [cells[i], cells[p]];
    i = p;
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
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      const less = (a, b) => costs[a] < costs[b] || (costs[a] === costs[b] && cells[a] < cells[b]);
      if (l < costs.length && less(l, m)) m = l;
      if (r < costs.length && less(r, m)) m = r;
      if (m === i) break;
      [costs[m], costs[i]] = [costs[i], costs[m]];
      [cells[m], cells[i]] = [cells[i], cells[m]];
      i = m;
    }
  }
  return top;
}

// Whether a marked cell lies within `reach` cells (in both axes) of `cell`.
function nearMarked(mask, width, height, cell, reach) {
  const x0 = cell % width;
  const y0 = (cell - x0) / width;
  for (let y = Math.max(0, y0 - reach); y <= Math.min(height - 1, y0 + reach); y += 1) {
    for (let x = Math.max(0, x0 - reach); x <= Math.min(width - 1, x0 + reach); x += 1) {
      if (mask[y * width + x]) return true;
    }
  }
  return false;
}

// The least-cost 4-connected walk from `start` to the first goal cell: the cells walked, start excluded and goal
// included, or null past `maxCost` or when no goal is reachable. `step(cell)` is the cost of entering a cell
// (Infinity when closed), `isGoal(cell)` marks where the walk may end.
function walk(width, height, start, step, isGoal, maxCost) {
  const size = width * height;
  const dist = new Float64Array(size).fill(Infinity);
  const prev = new Int32Array(size).fill(-1);
  const heap = createHeap();
  dist[start] = 0;
  heapPush(heap, 0, start);
  while (heap.costs.length) {
    const [d, cell] = heapPop(heap);
    if (d > dist[cell]) continue;
    if (cell !== start && isGoal(cell)) {
      const out = [];
      for (let c = cell; c !== start; c = prev[c]) out.push(c);
      return out.reverse();
    }
    if (d > maxCost) return null;
    const x = cell % width;
    const y = (cell - x) / width;
    for (const [dx, dy] of STEPS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      const c = isGoal(next) ? 1 : step(next);
      if (!Number.isFinite(c)) continue;
      const nd = d + c;
      if (nd < dist[next]) {
        dist[next] = nd;
        prev[next] = cell;
        heapPush(heap, nd, next);
      }
    }
  }
  return null;
}

// The glyph of a line cell from the four neighbours it joins.
function lineGlyph(symbols, up, down, left, right) {
  const key = (up ? 1 : 0) + (down ? 2 : 0) + (left ? 4 : 0) + (right ? 8 : 0);
  switch (key) {
    case 1: case 2: case 3: return symbols.vertical;
    case 5: return symbols.corner_nw;
    case 6: return symbols.corner_sw;
    case 9: return symbols.corner_ne;
    case 10: return symbols.corner_se;
    case 7: return symbols.tee_west;
    case 11: return symbols.tee_east;
    case 13: return symbols.tee_north;
    case 14: return symbols.tee_south;
    case 15: return symbols.cross;
    default: return symbols.horizontal;
  }
}

// Plan the trails of one map. `input`: { width, height, terrain (rows of terrain types), roads (rows, a truthy
// cell is a road), structures ([{ id, type, x, y }] in the order they were built), villages ([{ id, center }]) };
// `settings` from `trailsSettings`. Returns { width, height, kind (Uint8Array: 0, KIND_TRACK, KIND_FOOTPATH),
// leads (Map cell -> what the trail serves: { type }), glyphs (Map cell -> { symbol, colorKey, kind }) }; ford
// cells (a trail through a river) carry a kind but no glyph, so the river shows through.
function planTrails(input, settings) {
  const { width, height } = input;
  const size = width * height;
  const kind = new Uint8Array(size);
  const leads = new Map();
  const network = new Uint8Array(size);
  const building = new Map();
  const anchors = new Set();
  const typeAt = (cell) => {
    const x = cell % width;
    const row = input.terrain[(cell - x) / width];
    return row ? row[x] : undefined;
  };
  const roadAt = (cell) => {
    const x = cell % width;
    const row = input.roads[(cell - x) / width];
    return Boolean(row && row[x]);
  };
  for (const entry of input.structures) {
    if (entry.x >= 0 && entry.y >= 0 && entry.x < width && entry.y < height) building.set(entry.y * width + entry.x, entry);
  }
  for (let cell = 0; cell < size; cell += 1) if (roadAt(cell)) network[cell] = 1;
  const fords = new Set(settings.fordTerrain);
  // The cost of stepping into a cell for a trail that may follow `cheap` kinds of trail cheaply.
  const stepCost = (cheap) => (cell) => {
    if (network[cell]) return settings.costs.road;
    if (kind[cell] && cheap.has(kind[cell])) return settings.costs.trail;
    const entry = building.get(cell);
    if (entry && entry.type !== 'field') return Infinity;
    const type = typeAt(cell);
    let base = settings.costs.terrain[type];
    if (base === undefined && fords.has(type) && settings.costs.ford !== null) base = settings.costs.ford;
    if (base === undefined) return Infinity;
    return 1 + base + (entry ? settings.costs.field : 0);
  };
  // Lay the walk's cells as `trailKind`, recording what they serve, the source they start from and how far along
  // the walk each lies (the trail grows from its source in that order); a cell already a trail keeps its kind.
  const lay = (cells, trailKind, serves) => {
    cells.forEach((cell, index) => {
      if (network[cell] || building.has(cell)) return;
      if (!kind[cell]) {
        kind[cell] = trailKind;
        leads.set(cell, { ...serves, index });
      }
    });
  };
  const villages = [...input.villages]
    .filter((village) => village && village.center && Number.isFinite(village.center.x) && Number.isFinite(village.center.y))
    .sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
  if (settings.tracks) {
    const roadsOnly = Uint8Array.from(network);
    const loose = [];
    for (const village of villages) {
      const cell = village.center.y * width + village.center.x;
      if (cell < 0 || cell >= size) continue;
      if (nearMarked(roadsOnly, width, height, cell, settings.tracks.villageReach)) network[cell] = 1;
      else loose.push({ cell, source: `v:${village.id}` });
    }
    const trackStep = stepCost(new Set([KIND_TRACK]));
    const isTrackGoal = (cell) => Boolean(network[cell]) || kind[cell] === KIND_TRACK;
    // A village with no road near it joins the nearest road, village or track; once reached for, it joins the network
    // itself, so the next one may end there.
    for (const { cell: start, source } of loose) {
      const cells = walk(width, height, start, trackStep, isTrackGoal, settings.tracks.maxCost);
      if (cells) {
        lay(cells, KIND_TRACK, { type: 'village', source });
        anchors.add(start);
        anchors.add(cells[cells.length - 1]);
      }
      network[start] = 1;
    }
    const camps = input.structures.filter((entry) => settings.tracks.buildings.includes(entry.type));
    for (const entry of camps) {
      const start = entry.y * width + entry.x;
      if (start < 0 || start >= size) continue;
      const reach = settings.tracks.reach;
      if (nearMarked(network, width, height, start, reach) || nearMarked(kind, width, height, start, reach)) continue;
      const cells = walk(width, height, start, trackStep, isTrackGoal, settings.tracks.maxCost);
      if (!cells) continue;
      lay(cells, KIND_TRACK, { type: entry.type, source: `s:${entry.id}` });
      anchors.add(start);
    }
  } else {
    for (const village of villages) {
      const cell = village.center.y * width + village.center.x;
      if (cell >= 0 && cell < size) network[cell] = 1;
    }
  }
  if (settings.footpaths) {
    const pathStep = stepCost(new Set([KIND_TRACK, KIND_FOOTPATH]));
    const isPathGoal = (cell) => Boolean(network[cell]) || kind[cell] !== 0;
    for (const village of villages) {
      const cell = village.center.y * width + village.center.x;
      if (cell >= 0 && cell < size) network[cell] = 1;
    }
    const outlying = input.structures.filter((entry) => settings.footpaths.buildings.includes(entry.type));
    for (const entry of outlying) {
      const start = entry.y * width + entry.x;
      if (start < 0 || start >= size) continue;
      const reach = settings.footpaths.reach;
      if (nearMarked(network, width, height, start, reach) || nearMarked(kind, width, height, start, reach)) continue;
      const cells = walk(width, height, start, pathStep, isPathGoal, settings.footpaths.maxCost);
      if (!cells) continue;
      lay(cells, KIND_FOOTPATH, { type: entry.type, source: `s:${entry.id}` });
      anchors.add(start);
      anchors.add(cells[cells.length - 1]);
    }
  }
  // Glyphs: a trail cell joins the roads, the other trails (fords included) and the buildings and village centres
  // its trails start or end at.
  const joins = (cell) => roadAt(cell) || kind[cell] !== 0 || anchors.has(cell);
  const glyphs = new Map();
  for (let cell = 0; cell < size; cell += 1) {
    if (!kind[cell] || fords.has(typeAt(cell))) continue;
    const x = cell % width;
    const y = (cell - x) / width;
    const symbols = kind[cell] === KIND_TRACK ? settings.tracks.symbols : settings.footpaths.symbols;
    const symbol = lineGlyph(symbols,
      y > 0 && joins(cell - width), y < height - 1 && joins(cell + width),
      x > 0 && joins(cell - 1), x < width - 1 && joins(cell + 1));
    glyphs.set(cell, { symbol, colorKey: COLOR_KEYS[kind[cell]], kind: kind[cell] });
  }
  return { width, height, kind, leads, glyphs };
}

// A short integer hash of a string, for the cache key.
function hashText(text, seed = 0) {
  let h = seed ^ 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

// What the plan depends on, as a compact key: the road cells, the buildings (type and place, in order), the villages
// and the settings.
function planKey(state, settings, width, height) {
  let roads = '';
  for (let y = 0; y < height; y += 1) {
    const row = state.roads.types[y];
    for (let x = 0; x < width; x += 1) if (row && row[x]) roads += `${y * width + x},`;
  }
  const structures = (state.structures || []).map((entry) => `${entry.type}@${entry.x},${entry.y}`).join(';');
  const villages = (state.villages || []).map((village) => `${village.id}@${village.center && village.center.x},${village.center && village.center.y}`).join(';');
  return `${width}x${height}|${hashText(roads)}${roads.length}|${hashText(structures)}${structures.length}|${villages}|${hashText(JSON.stringify(settings))}`;
}

// One plan per terrain (the latest asked for), keyed by what it depends on: pure, so an evicted plan is the same
// plan when it is planned again.
const planCache = new WeakMap();

// The trails of this state's surface, or null when off, without roads or when the terrain and roads differ in size.
function getTrailsPlan(state, config) {
  const settings = trailsSettings(config);
  const terrain = state && state.terrain;
  const roads = state && state.roads;
  if (!settings || !terrain || !Array.isArray(terrain.types) || !roads || !Array.isArray(roads.types)) return null;
  const width = Number(roads.width);
  const height = Number(roads.height);
  if (!(width > 0 && height > 0) || terrain.width !== width || terrain.height !== height) return null;
  const key = planKey(state, settings, width, height);
  const cached = planCache.get(terrain);
  if (cached && cached.key === key) return cached.plan;
  const structures = (state.structures || [])
    .filter((entry) => entry && Number.isFinite(entry.x) && Number.isFinite(entry.y))
    .map((entry) => ({ id: entry.id, type: entry.type, x: entry.x, y: entry.y }));
  const plan = planTrails({ width, height, terrain: terrain.types, roads: roads.types, structures, villages: state.villages || [] }, settings);
  planCache.set(terrain, { key, plan });
  return plan;
}

// The trails as they have grown by this tick: each trail drawn from its source as far as `ticks_per_cell` has taken
// it since the source appeared (`state.trails.born`, recorded by the simulation), its newest `trodden_ticks` of cells
// only trodden (the trodden glyph in the trail's faint colour). A source without a birth tick (it stood before the
// record began) has its trail whole. Pure on the plan, the tick and the births; cached per plan for the latest tick.
const grownCache = new WeakMap();
const TRODDEN_KEYS = { [KIND_TRACK]: 'trail_trodden_track', [KIND_FOOTPATH]: 'trail_trodden_footpath' };

function grownView(plan, state, settings) {
  const growth = settings.growth;
  const record = state && state.trails;
  const born = record && record.born;
  if (!growth || !born) return plan;
  const tick = Number(state.tick || 0);
  const key = `${tick}|${record.signature}`;
  const cached = grownCache.get(plan);
  if (cached && cached.key === key) return cached.view;
  let kind = null;
  let glyphs = null;
  plan.leads.forEach((lead, cell) => {
    const start = lead && Object.prototype.hasOwnProperty.call(born, lead.source) ? born[lead.source] : null;
    if (start === null || start === undefined) return;
    const cellKind = plan.kind[cell];
    const age = tick - Number(start) - lead.index * (growth.pace[cellKind] || 0);
    if (age >= growth.trodden) return;
    if (!glyphs) { glyphs = new Map(plan.glyphs); kind = Uint8Array.from(plan.kind); }
    if (age < 0) {
      glyphs.delete(cell);
      kind[cell] = 0;
      return;
    }
    if (glyphs.has(cell)) glyphs.set(cell, { symbol: growth.symbol, colorKey: TRODDEN_KEYS[cellKind], kind: cellKind, trodden: true });
  });
  const view = glyphs ? { ...plan, kind, glyphs } : plan;
  grownCache.set(plan, { key, view });
  return view;
}

// The trails as drawn this frame (the plan, grown to this tick), or null when off.
function trailsView(state, config) {
  const plan = getTrailsPlan(state, config);
  return plan ? grownView(plan, state, trailsSettings(config)) : plan;
}

// What the map draws at a cell: { symbol, colorKey, kind } or null (no trail, or a ford where the river shows).
function trailCell(view, x, y) {
  if (!view || x < 0 || y < 0 || x >= view.width || y >= view.height) return null;
  return view.glyphs.get(y * view.width + x) || null;
}

// The trail at a cell for the lens: { kind: 'track' | 'footpath', leadsTo } or null.
function trailAt(state, config, x, y) {
  const view = trailsView(state, config);
  if (!view || x < 0 || y < 0 || x >= view.width || y >= view.height) return null;
  const cell = y * view.width + x;
  if (!view.kind[cell]) return null;
  const serves = view.leads.get(cell);
  return { kind: view.kind[cell] === KIND_TRACK ? 'track' : 'footpath', leadsTo: serves ? serves.type : null };
}

// Legend entries of the trails: [symbol, label, colour key], or none when off.
function trailsLegendEntries(config) {
  const settings = trailsSettings(config);
  if (!settings) return [];
  const out = [];
  if (settings.tracks) out.push([settings.tracks.symbols.horizontal, 'cart track', COLOR_KEYS[KIND_TRACK]]);
  if (settings.footpaths) out.push([settings.footpaths.symbols.horizontal, 'footpath', COLOR_KEYS[KIND_FOOTPATH]]);
  if (settings.growth) out.push([settings.growth.symbol, 'trodden trail', TRODDEN_KEYS[settings.footpaths ? KIND_FOOTPATH : KIND_TRACK]]);
  return out;
}

// The trodden glyph and its colour keys of the trails' growth, or null when off (for the map clarity contract).
function troddenLook(config) {
  const settings = trailsSettings(config);
  return settings && settings.growth ? { symbol: settings.growth.symbol, colorKeys: Object.values(TRODDEN_KEYS) } : null;
}

// Every glyph the trails can draw, by kind (for the map clarity contract).
function trailsGlyphs(config) {
  const settings = trailsSettings(config);
  if (!settings) return {};
  return {
    ...(settings.tracks ? { track: { ...settings.tracks.symbols } } : {}),
    ...(settings.footpaths ? { footpath: { ...settings.footpaths.symbols } } : {}),
  };
}

module.exports = {
  lineGlyph, symbolsOf, trailsSettings, planTrails, getTrailsPlan, trailsView, trailCell, trailAt, trailsLegendEntries, trailsGlyphs,
  troddenLook, COLOR_KEYS, TRODDEN_KEYS, KIND_TRACK, KIND_FOOTPATH,
};
