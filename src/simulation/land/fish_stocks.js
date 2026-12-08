'use strict';

// Fish stocks (FISHING.md 5.2): the water bodies of a map and what each can hold, pure on the terrain and the
// settings (cached by the terrain's type grid, like the sea's depths). Each lake (4-connected) is a body, each river
// (its 8-connected cells, brackish reach included) is a body with a salmon and eel run when it meets the sea or the
// map's edge and is at least `runs.minCells` long, the on-map sea is one body and the grounds beyond the map's edge (`offshore.reach` cells out along the
// sea's border) another. A body's carrying capacity K is in food units: area (ha) x `kPerHa` (kg of whole fish) /
// the kg of fish a food is worth (400 for freshwater fish, 300 for the sea's). The simulation keeps only the books
// (`src/simulation/land/fishery.js`); no random draw here.

const { SEA, seaSettingsOf, seaDepths } = require('../../state/sea');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const STOCK_DEFAULTS = {
  lake: { kPerHa: 300, r: 0.5, haPerCell: 2, winterkill: 0.2 },
  river: { kPerHa: 200, r: 0.5, haPerCell: 0.3, throughMarsh: true },
  sea: { kPerHa: 250, r: 0.4, haPerCell: 2, shelfDepth: 20, deepFactor: 0.5 },
  offshore: { reach: 30, kPerHa: 250, r: 0.4, haPerCell: 2, deepFactor: 0.5 },
};

// The stock settings of `fishing.stocks` over the defaults, with the kg of fish a food is worth.
function stockSettings(config) {
  const raw = (config && config.fishing) || {};
  const stocks = raw.stocks || {};
  const kg = raw.kgPerFood || {};
  const merge = (kind) => ({ ...STOCK_DEFAULTS[kind], ...(stocks[kind] || {}) });
  return {
    lake: merge('lake'),
    river: merge('river'),
    sea: merge('sea'),
    offshore: merge('offshore'),
    // A run needs a river of its own (a short stream meeting the sea carries none).
    runMinCells: Math.max(1, num(raw.runs && raw.runs.minCells, 15)),
    kgFresh: Math.max(1, num(kg.fresh, 400)),
    kgSea: Math.max(1, num(kg.sea, 300)),
  };
}

function settingsKey(settings) {
  return JSON.stringify(settings);
}

const BODY_CACHE = new WeakMap();

// Every water body of the map: [{ id, kind, cells, K, r, run, x, y }] plus `index` (Int32Array, the body's position in
// the list for each cell, -1 on land). `x, y` is the body's cell nearest its centre of mass.
function fishBodies(terrain, config) {
  if (!terrain || !Array.isArray(terrain.types)) return { bodies: [], index: new Int32Array(0) };
  const settings = stockSettings(config);
  const sea = seaSettingsOf(config);
  const key = `${settingsKey(settings)}|${sea.depthPerStep}:${sea.maxDepth}`;
  const hit = BODY_CACHE.get(terrain.types);
  if (hit && hit.key === key) return hit.value;
  const value = buildBodies(terrain.types, settings, sea);
  BODY_CACHE.set(terrain.types, { key, value });
  return value;
}

function buildBodies(types, settings, sea) {
  const height = types.length;
  const width = height ? types[0].length : 0;
  const index = new Int32Array(width * height).fill(-1);
  const bodies = [];
  const typeAt = (i) => types[(i / width) | 0][i % width];
  const depth = seaDepths(types, sea);
  const queue = new Int32Array(width * height);
  // Marsh cells a river crossed (the body's id): walked to join the river's stretches, never part of a body.
  const marsh = new Int32Array(width * height).fill(-1);
  const joinMarsh = settings.river.throughMarsh !== false;
  const neighbours = (i, diagonal) => {
    const x = i % width;
    const y = (i / width) | 0;
    const out = [];
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if ((!dx && !dy) || (!diagonal && dx && dy)) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) out.push(ny * width + nx);
      }
    }
    return out;
  };
  let seaBody = -1;
  for (let start = 0; start < width * height; start += 1) {
    const type = typeAt(start);
    if (index[start] >= 0 || (type !== 'lake' && type !== 'river' && type !== SEA)) continue;
    const id = bodies.length;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    index[start] = id;
    let cells = 0;
    let sx = 0;
    let sy = 0;
    let weighted = 0;
    let edge = 0;
    let meetsSea = false;
    let meetsEdge = false;
    // Walk a marsh from cell `m`: the river cells around it join this body.
    const wade = (m) => {
      const stack = [m];
      while (stack.length) {
        const c = stack.pop();
        for (const j of neighbours(c, true)) {
          const other = typeAt(j);
          if (other === SEA) meetsSea = true;
          if (other === 'marsh' && marsh[j] < 0) {
            marsh[j] = id;
            stack.push(j);
          } else if (other === 'river' && index[j] < 0) {
            index[j] = id;
            queue[tail++] = j;
          }
        }
      }
    };
    while (head < tail) {
      const i = queue[head++];
      const x = i % width;
      const y = (i / width) | 0;
      cells += 1;
      sx += x;
      sy += y;
      if (type === SEA) {
        weighted += depth[i] <= settings.sea.shelfDepth ? 1 : settings.sea.deepFactor;
      }
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        meetsEdge = true;
        edge += 1;
      }
      // A river's cells run diagonally too, and on through the marshes it crosses: one river is one body.
      for (const j of neighbours(i, type === 'river')) {
        const other = typeAt(j);
        if (type === 'river' && other === SEA) meetsSea = true;
        if (type === 'river' && joinMarsh && other === 'marsh' && marsh[j] < 0) {
          marsh[j] = id;
          wade(j);
          continue;
        }
        if (other !== type || index[j] >= 0) continue;
        index[j] = id;
        queue[tail++] = j;
      }
    }
    const cx = sx / cells;
    const cy = sy / cells;
    let best = start;
    let bestDistance = Infinity;
    for (let q = 0; q < tail; q += 1) {
      const i = queue[q];
      const d = Math.abs((i % width) - cx) + Math.abs(((i / width) | 0) - cy);
      if (d < bestDistance) { bestDistance = d; best = i; }
    }
    const kind = type === SEA ? 'sea' : type;
    const stock = settings[kind];
    const kg = kind === 'sea' ? settings.kgSea : settings.kgFresh;
    const area = (kind === 'sea' ? weighted : cells) * stock.haPerCell;
    bodies.push({
      id: `${kind}:${start}`, kind, cells, K: area * stock.kPerHa / kg, r: num(stock.r, 0.5),
      run: kind === 'river' && (meetsSea || meetsEdge) && cells >= settings.runMinCells, edge, x: best % width, y: (best / width) | 0,
    });
    if (kind === 'sea' && (seaBody < 0 || cells > bodies[seaBody].cells)) seaBody = id;
  }
  // The grounds beyond the map's edge: `reach` cells out along the largest sea's border cells.
  if (seaBody >= 0 && bodies[seaBody].edge > 0) {
    const off = settings.offshore;
    const area = bodies[seaBody].edge * Math.max(0, num(off.reach, 30)) * off.haPerCell * off.deepFactor;
    bodies.push({ id: 'offshore', kind: 'offshore', cells: 0, K: area * off.kPerHa / settings.kgSea, r: num(off.r, 0.4), run: false, edge: 0, x: bodies[seaBody].x, y: bodies[seaBody].y, of: bodies[seaBody].id });
  }
  return { bodies, index, width, height };
}

// The body of a water cell (null on land).
function bodyAt(terrain, config, x, y) {
  const { bodies, index, width } = fishBodies(terrain, config);
  const i = y * width + x;
  return index[i] >= 0 ? bodies[index[i]] : null;
}

// Logistic growth of a stock over one spawning: `N + r g N (1 - N / K)`, never below 0 or above K.
function logisticGrowth(stock, K, r, growth = 1) {
  if (!(K > 0)) return 0;
  const n = Math.max(0, num(stock));
  return Math.min(K, Math.max(0, n + r * growth * n * (1 - n / K)));
}

module.exports = { stockSettings, fishBodies, bodyAt, logisticGrowth, STOCK_DEFAULTS };
