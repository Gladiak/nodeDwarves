#!/usr/bin/env node
'use strict';

// Map realism probe: measures the Classic map generator (display.terrain) on many seeds against reference
// ranges from geomorphology and landscape ecology, so map changes can be judged by numbers and not only by
// eye. Read-only: it builds terrains the way a new game does and never runs the simulation.
//
//   node experiments/map_realism_probe.js [--seed-base 1 --count 200 | --seeds a,b,...] [--cols 120 --rows 40]
//        [--config file] [--threshold 12] [--out debug/map_realism_latest.json] [--workers auto|n]
//
// `--workers` measures maps on several worker threads at once (default auto, from the chip; 1 measures them one
// after another here); the maps are pure functions of their seed, so the report is the same.
//
// Distances and areas are in display space: a terminal cell is `aspect` (2) times as tall as it is wide, so a
// vertical step counts `aspect` and a cell's area is `aspect`.

const fs = require('fs');
const path = require('path');
const { isMainThread, workerData } = require('worker_threads');

const ROOT = path.join(__dirname, '..');
const VEGETATION = ['plain', 'fertile', 'forest', 'steppe', 'pasture', 'food', 'marsh'];
const WATER = new Set(['river', 'lake', 'marsh']);
const LAND_COVER = ['plain', 'fertile', 'forest', 'steppe', 'pasture', 'food', 'marsh', 'hill', 'mountain', 'stone', 'scarp', 'lake', 'river'];

// Reference bands. Natural landscapes fall inside them at the scale of whole catchments; a terminal map of
// a few thousand cells is coarse, so read them as directions, not pass marks.
const REFERENCE = {
  hypsometricIntegral: { band: [0.35, 0.6], source: 'Strahler 1952: mature catchments ~0.35-0.6' },
  hurst: { band: [0.65, 0.9], source: 'DEM variograms: fractal dimension ~2.1-2.35 (Mark & Aronson 1984)' },
  pitsPer1000: { band: [0, 1], source: 'fluvial terrain has almost no closed hollows outside karst and glacial land' },
  bifurcationRatio: { band: [3, 5], source: 'Horton 1945, Strahler 1957' },
  hackExponent: { band: [0.5, 0.65], source: 'Hack 1957: main-stream length ~ area^0.57' },
  riverSinuosity: { band: [1.05, 1.5], source: 'Leopold & Wolman 1957: sinuous 1.05-1.5, meandering above' },
  lakesWithOutlet: { band: [0.7, 1], source: 'most temperate lakes drain through a river' },
  patchFractal: { band: [1.25, 1.5], source: 'Krummel et al. 1987: natural patches ~1.3-1.5, managed ~1.1-1.2' },
  singletonShare: { band: [0, 0.08], source: 'land-cover maps at this grain rarely hold single isolated cells' },
  elevationNMI: { band: [0.15, 1], source: 'vegetation sorts by altitude in mountain valleys (zonation)' },
  visibleElevationNMI: { band: [0.15, 1], source: 'the same, for the land cover as drawn (altitude belts included)' },
};

// Parse `--flag value` pairs.
function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, '')] = argv[i + 1];
  return options;
}

// Build the terrain a new game founds on this seed and terminal size.
function buildTerrain(config, seed, size) {
  const { buildRuntime } = require('../src/runtime');
  const { createTerrain } = require('../src/state/terrain');
  const local = structuredClone(config);
  local.display.terrain.seed = seed;
  const runtime = buildRuntime(local.display, size);
  return createTerrain(local, runtime, null);
}

// Neighbour offsets with their display-space step lengths.
function neighbours(aspect, eight) {
  const list = [[1, 0, 1], [-1, 0, 1], [0, 1, aspect], [0, -1, aspect]];
  if (eight) { const d = Math.hypot(1, aspect); list.push([1, 1, d], [1, -1, d], [-1, 1, d], [-1, -1, d]); }
  return list;
}

// Least-squares slope of y on x.
function slope(xs, ys) {
  const n = xs.length; if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n; const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0; let sxx = 0;
  for (let i = 0; i < n; i += 1) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  return sxx > 0 ? sxy / sxx : null;
}

// Hypsometric integral, Hurst exponent from the variogram and closed hollows of the raw elevation.
function measureRelief(elev, types, W, H, A) {
  const mean = elev.reduce((s, v) => s + v, 0) / elev.length;
  const lags = []; const gammas = [];
  for (const [dx, dy] of [[1, 0], [2, 0], [3, 0], [4, 0], [6, 0], [8, 0], [0, 1], [0, 2], [0, 3], [0, 4]]) {
    let sum = 0; let n = 0;
    for (let y = 0; y + dy < H; y += 1) for (let x = 0; x + dx < W; x += 1) { sum += (elev[(y + dy) * W + x + dx] - elev[y * W + x]) ** 2; n += 1; }
    if (n) { lags.push(Math.log(Math.hypot(dx, dy * A))); gammas.push(Math.log(sum / n / 2)); }
  }
  const s = slope(lags, gammas);
  let pits = 0; let land = 0;
  for (let y = 1; y < H - 1; y += 1) for (let x = 1; x < W - 1; x += 1) {
    if (types[y][x] === 'lake') continue;
    land += 1;
    const v = elev[y * W + x]; let lowest = true;
    for (let dy = -1; dy <= 1 && lowest; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && elev[(y + dy) * W + x + dx] <= v) { lowest = false; break; }
    if (lowest) pits += 1;
  }
  return { hypsometricIntegral: mean, hurst: s === null ? null : s / 2, pitsPer1000: (1000 * pits) / Math.max(1, land) };
}

// Priority-flood filling with a small epsilon and D8 flow in display space: the drainage the relief implies.
function drainage(elev, W, H, A, threshold) {
  const N = W * H; const filled = Float64Array.from(elev); const done = new Uint8Array(N);
  const heap = []; const eps = 1e-6;
  const push = (i) => { heap.push(i); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (filled[heap[p]] <= filled[heap[c]]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1; const r = l + 1; let m = c; if (l < heap.length && filled[heap[l]] < filled[heap[m]]) m = l; if (r < heap.length && filled[heap[r]] < filled[heap[m]]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { done[y * W + x] = 1; push(y * W + x); }
  const steps = neighbours(A, true); const order = [];
  while (heap.length) {
    const i = pop(); order.push(i); const x = i % W; const y = (i / W) | 0;
    for (const [dx, dy] of steps) {
      const xx = x + dx; const yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const j = yy * W + xx; if (done[j]) continue;
      done[j] = 1; if (filled[j] <= filled[i]) filled[j] = filled[i] + eps; push(j);
    }
  }
  const down = new Int32Array(N).fill(-1); const stepLen = new Float64Array(N);
  for (let i = 0; i < N; i += 1) {
    const x = i % W; const y = (i / W) | 0; if (x === 0 || y === 0 || x === W - 1 || y === H - 1) continue;
    let best = 0;
    for (const [dx, dy, d] of steps) { const j = (y + dy) * W + x + dx; const g = (filled[i] - filled[j]) / d; if (g > best) { best = g; down[i] = j; stepLen[i] = d; } }
  }
  // Upstream first: cells in decreasing filled height.
  const upFirst = order.slice().reverse();
  const acc = new Float64Array(N).fill(1); const longest = new Float64Array(N);
  for (const i of upFirst) if (down[i] >= 0) { acc[down[i]] += acc[i]; longest[down[i]] = Math.max(longest[down[i]], longest[i] + stepLen[i]); }
  // Strahler orders on the network (acc >= threshold) and segment counts per order.
  const net = (i) => acc[i] >= threshold;
  const strahler = new Int32Array(N); const best = new Int32Array(N); const ties = new Int32Array(N);
  for (const i of upFirst) {
    if (!net(i)) continue;
    strahler[i] = best[i] === 0 ? 1 : (ties[i] >= 2 ? best[i] + 1 : best[i]);
    const j = down[i]; if (j < 0 || !net(j)) continue;
    if (strahler[i] > best[j]) { best[j] = strahler[i]; ties[j] = 1; } else if (strahler[i] === best[j]) ties[j] += 1;
  }
  const segments = {};
  for (const i of upFirst) {
    if (!net(i)) continue;
    // A segment starts where no upstream network cell carries the same order.
    if (best[i] !== strahler[i] || (best[i] === strahler[i] && ties[i] >= 2)) segments[strahler[i]] = (segments[strahler[i]] || 0) + 1;
  }
  const orders = Object.keys(segments).map(Number).sort((a, b) => a - b);
  const ratios = [];
  for (const o of orders) if (segments[o + 1]) ratios.push(segments[o] / segments[o + 1]);
  const logA = []; const logL = []; let length = 0;
  for (let i = 0; i < N; i += 1) {
    if (!net(i)) continue;
    if (down[i] >= 0) length += stepLen[i];
    if (longest[i] > 0) { logA.push(Math.log(acc[i] * A)); logL.push(Math.log(longest[i])); }
  }
  return {
    bifurcationRatio: ratios.length ? ratios.reduce((s, v) => s + v, 0) / ratios.length : null,
    maxOrder: orders.length ? orders[orders.length - 1] : 0,
    hackExponent: slope(logA, logL),
    drainageDensity: length / (N * A),
  };
}

// Connected components of the cells matching `test` (4- or 8-connected).
function components(types, W, H, test, eight) {
  const seen = new Uint8Array(W * H); const list = []; const steps = neighbours(1, eight);
  for (let s = 0; s < W * H; s += 1) {
    if (seen[s] || !test(types[(s / W) | 0][s % W])) continue;
    const cells = [s]; seen[s] = 1;
    for (let k = 0; k < cells.length; k += 1) {
      const x = cells[k] % W; const y = (cells[k] / W) | 0;
      for (const [dx, dy] of steps) {
        const xx = x + dx; const yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx; if (!seen[j] && test(types[yy][xx])) { seen[j] = 1; cells.push(j); }
      }
    }
    list.push(cells);
  }
  return list;
}

// Drawn rivers (sinuosity of their longest course) and lakes (with an outlet or inlet river).
function measureWater(types, W, H, A) {
  const isRiver = (t) => t === 'river';
  const sinuosities = []; let riverCells = 0;
  for (const cells of components(types, W, H, isRiver, true)) {
    riverCells += cells.length;
    if (cells.length < 6) continue;
    const inside = new Set(cells); const steps = neighbours(A, true);
    // Weighted shortest paths inside the river; the longest of them from a far end is its course.
    const far = (from) => {
      const dist = new Map([[from, 0]]); const open = new Set([from]);
      while (open.size) {
        let i = -1; for (const k of open) if (i < 0 || dist.get(k) < dist.get(i)) i = k;
        open.delete(i); const x = i % W; const y = (i / W) | 0;
        for (const [dx, dy, d] of steps) { const j = (y + dy) * W + x + dx; if (x + dx < 0 || x + dx >= W || !inside.has(j)) continue; const nd = dist.get(i) + d; if (!dist.has(j) || nd < dist.get(j)) { dist.set(j, nd); open.add(j); } }
      }
      let end = from; for (const [j, d] of dist) if (d > dist.get(end)) end = j;
      return [end, dist.get(end)];
    };
    const [a] = far(cells[0]); const [b, course] = far(a);
    const straight = Math.hypot((a % W) - (b % W), (((a / W) | 0) - ((b / W) | 0)) * A);
    if (straight > 0) sinuosities.push(course / straight);
  }
  const lakes = components(types, W, H, (t) => t === 'lake', false);
  let drained = 0;
  for (const cells of lakes) {
    let touches = false;
    for (const i of cells) {
      const x = i % W; const y = (i / W) | 0;
      for (const [dx, dy] of neighbours(1, true)) { const xx = x + dx; const yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && (types[yy][xx] === 'river' || types[yy][xx] === 'marsh')) touches = true; }
      if (touches) break;
    }
    if (touches) drained += 1;
  }
  return {
    riverSinuosity: sinuosities.length ? sinuosities.reduce((s, v) => s + v, 0) / sinuosities.length : null,
    riverShare: riverCells / (W * H),
    lakes: lakes.length,
    lakesWithOutlet: lakes.length ? drained / lakes.length : null,
  };
}

// Land-cover shares, patch structure, and how strongly vegetation follows altitude and water.
function measureCover(types, elev, W, H, A) {
  const N = W * H; const shares = {};
  for (const row of types) for (const t of row) shares[t] = (shares[t] || 0) + 1 / N;
  // Patch structure of the vegetation classes.
  let singles = 0; let vegCells = 0; const logArea = []; const logPerim = []; const largest = {};
  for (const cls of VEGETATION) {
    const patches = components(types, W, H, (t) => t === cls, false);
    let biggest = 0; let total = 0;
    for (const cells of patches) {
      total += cells.length; biggest = Math.max(biggest, cells.length);
      if (cells.length === 1) singles += 1;
      if (cells.length >= 4) {
        let perimeter = 0;
        for (const i of cells) {
          const x = i % W; const y = (i / W) | 0;
          // A left or right edge is a cell side `aspect` long, a top or bottom edge is 1 long.
          for (const [dx, dy, len] of [[1, 0, A], [-1, 0, A], [0, 1, 1], [0, -1, 1]]) { const xx = x + dx; const yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H || types[yy][xx] !== cls) perimeter += len; }
        }
        logArea.push(Math.log(cells.length * A)); logPerim.push(Math.log(perimeter));
      }
    }
    vegCells += total; if (total) largest[cls] = biggest / total;
  }
  let edges = 0;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    if (x + 1 < W && types[y][x] !== types[y][x + 1]) edges += A;
    if (y + 1 < H && types[y][x] !== types[y + 1][x]) edges += 1;
  }
  const s = slope(logArea, logPerim);
  // Water distance in steps (8-connected) from rivers, lakes and marshes.
  const water = new Int32Array(N).fill(-1); const queue = [];
  for (let i = 0; i < N; i += 1) if (WATER.has(types[(i / W) | 0][i % W])) { water[i] = 0; queue.push(i); }
  for (let k = 0; k < queue.length; k += 1) {
    const i = queue[k]; const x = i % W; const y = (i / W) | 0;
    for (const [dx, dy] of neighbours(1, true)) { const xx = x + dx; const yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (water[j] < 0) { water[j] = water[i] + 1; queue.push(j); } }
  }
  // Normalized mutual information between the vegetation class and elevation or water-distance deciles,
  // over the vegetated land (not hills, mountains or water bodies).
  const veg = []; for (let i = 0; i < N; i += 1) { const t = types[(i / W) | 0][i % W]; if (VEGETATION.includes(t) && t !== 'marsh') veg.push(i); }
  const decile = (values) => {
    const sorted = veg.map((i) => values[i]).sort((a, b) => a - b);
    // Count of values below v by binary search.
    return (v) => { let lo = 0; let hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; } return Math.min(9, ((lo * 10) / sorted.length) | 0); };
  };
  const nmi = (bin) => {
    const joint = new Map(); const pc = new Map(); const pb = new Map(); const n = veg.length;
    for (const i of veg) { const c = types[(i / W) | 0][i % W]; const b = bin(i); const k = `${c}|${b}`; joint.set(k, (joint.get(k) || 0) + 1); pc.set(c, (pc.get(c) || 0) + 1); pb.set(b, (pb.get(b) || 0) + 1); }
    let mi = 0; let hc = 0;
    for (const [k, v] of joint) { const [c, b] = k.split('|'); mi += (v / n) * Math.log((v * n) / (pc.get(c) * pb.get(Number(b)))); }
    for (const v of pc.values()) hc -= (v / n) * Math.log(v / n);
    return hc > 0 ? mi / hc : 0;
  };
  const elevBin = decile(elev); const waterBin = decile(water);
  // Mean elevation percentile of each class among all land cells (0 lowest, 1 highest).
  const landCells = []; for (let i = 0; i < N; i += 1) { const t = types[(i / W) | 0][i % W]; if (t !== 'lake' && t !== 'river') landCells.push(i); }
  const rank = new Map(landCells.slice().sort((a, b) => elev[a] - elev[b]).map((i, k) => [i, k / Math.max(1, landCells.length - 1)]));
  const levels = {};
  for (const i of landCells) { const t = types[(i / W) | 0][i % W]; (levels[t] ||= []).push(rank.get(i)); }
  const elevationRank = Object.fromEntries(Object.entries(levels).map(([t, list]) => [t, list.reduce((sum, v) => sum + v, 0) / list.length]));
  // Altitude zonation: the share of each class in each fifth of the land by elevation.
  const zones = Array.from({ length: 5 }, () => ({}));
  for (const i of landCells) { const q = Math.min(4, Math.floor(rank.get(i) * 5)); const t = types[(i / W) | 0][i % W]; zones[q][t] = (zones[q][t] || 0) + 5 / landCells.length; }
  return {
    shares,
    singletonShare: singles / Math.max(1, vegCells),
    patchFractal: s === null ? null : 2 * s,
    edgeDensity: edges / (N * A),
    largestPatch: largest,
    elevationNMI: nmi((i) => elevBin(elev[i])),
    waterNMI: nmi((i) => waterBin(water[i])),
    elevationRank,
    zones,
  };
}

// Normalized mutual information between a label and the elevation decile over the given cells.
function elevationNMI(cells, label, elev) {
  const sorted = cells.map((i) => elev[i]).sort((a, b) => a - b);
  const bin = (v) => { let lo = 0; let hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; } return Math.min(9, ((lo * 10) / sorted.length) | 0); };
  const joint = new Map(); const pc = new Map(); const pb = new Map(); const n = cells.length;
  for (const i of cells) { const c = label(i); const b = bin(elev[i]); const k = `${c}|${b}`; joint.set(k, (joint.get(k) || 0) + 1); pc.set(c, (pc.get(c) || 0) + 1); pb.set(b, (pb.get(b) || 0) + 1); }
  let mi = 0; let hc = 0;
  for (const [k, v] of joint) { const [c, b] = k.split('|'); mi += (v / n) * Math.log((v * n) / (pc.get(c) * pb.get(Number(b)))); }
  for (const v of pc.values()) hc -= (v / n) * Math.log(v / n);
  return hc > 0 ? mi / hc : 0;
}

// The land cover as the map draws it: altitude belts (display.terrain.belts, annual snow line) turn forest into
// conifers, open land and hills into alpine meadow and high ground into snowfield. Compares how much the cover
// follows altitude by type (with hills) and as drawn, and tabulates the drawn cover by elevation fifth.
function measureVisible(terrain, config, elev) {
  const { altitudeBelts, beltLook } = require('../src/render/map/altitude_belts');
  const W = terrain.width; const N = W * terrain.height; const types = terrain.types;
  const belts = altitudeBelts(terrain, config);
  const drawn = (i) => {
    const t = types[(i / W) | 0][i % W];
    const look = belts ? beltLook(t, belts.level[i], belts.settings, belts.settings.snowline) : null;
    return look || t;
  };
  const cover = []; const land = [];
  for (let i = 0; i < N; i += 1) {
    const t = types[(i / W) | 0][i % W];
    if (t !== 'lake' && t !== 'river') land.push(i);
    if ((VEGETATION.includes(t) && t !== 'marsh') || t === 'hill') cover.push(i);
  }
  const order = land.slice().sort((a, b) => elev[a] - elev[b]);
  const visibleZones = Array.from({ length: 5 }, () => ({}));
  order.forEach((i, k) => { const q = Math.min(4, Math.floor((k * 5) / order.length)); const c = drawn(i); visibleZones[q][c] = (visibleZones[q][c] || 0) + 5 / order.length; });
  return {
    beltsOn: Boolean(belts),
    coverElevationNMI: elevationNMI(cover, (i) => types[(i / W) | 0][i % W], elev),
    visibleElevationNMI: elevationNMI(cover, drawn, elev),
    visibleZones,
  };
}

// Measure one seed (the per-seed rows keep everything but the zonation, which the summary averages).
function measureSeed(config, seed, size, threshold) {
  const terrain = buildTerrain(config, seed, size);
  const W = terrain.width; const H = terrain.height; const A = Number(config.display.terrain.relief.aspect || 2);
  const elev = terrain.elevation;
  return {
    seed, archetype: terrain.relief ? terrain.relief.archetype : 'valley', width: W, height: H,
    ...measureRelief(elev, terrain.types, W, H, A),
    ...drainage(elev, W, H, A, threshold),
    ...measureWater(terrain.types, W, H, A),
    ...measureCover(terrain.types, elev, W, H, A),
    ...measureVisible(terrain, config, elev),
  };
}

// Mean and 10th/90th percentiles of a numeric field over rows.
function spread(rows, key) {
  const values = rows.map((row) => row[key]).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!values.length) return null;
  const at = (q) => values[Math.min(values.length - 1, Math.floor(q * values.length))];
  return { mean: values.reduce((s, v) => s + v, 0) / values.length, p10: at(0.1), p90: at(0.9), n: values.length };
}

// Mean of nested per-class maps over rows.
function meanMap(rows, key) {
  const out = {};
  for (const row of rows) for (const [k, v] of Object.entries(row[key] || {})) (out[k] ||= []).push(v);
  return Object.fromEntries(Object.entries(out).map(([k, list]) => [k, list.reduce((s, v) => s + v, 0) / rows.length]));
}

// Every seed's measurement in seed order: here one after another with one worker, else on a pool of worker
// threads that each read the config once and measure maps until none is left.
async function measureSeeds(configFile, seeds, size, threshold, workers) {
  if (workers <= 1 || seeds.length <= 1) {
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    return seeds.map((seed) => measureSeed(config, seed, size, threshold));
  }
  const { runWorkerPool } = require('../scripts/tools/worker_pool');
  return runWorkerPool(__filename, seeds.map((seed) => ({ seed, size, threshold })), { workers, workerData: { configFile } });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const configFile = options.config ? path.resolve(options.config) : path.join(ROOT, 'config.json');
  const { resolvePoolWorkers } = require('../scripts/tools/worker_pool');
  const workers = resolvePoolWorkers(options.workers);
  const seeds = options.seeds ? String(options.seeds).split(',').map(Number)
    : Array.from({ length: Number(options.count || 200) }, (_, i) => Number(options['seed-base'] || 1) + i);
  const size = { columns: Number(options.cols || 120), rows: Number(options.rows || 40) };
  const threshold = Number(options.threshold || 12);
  const rows = await measureSeeds(configFile, seeds, size, threshold, workers);
  const keys = ['hypsometricIntegral', 'hurst', 'pitsPer1000', 'bifurcationRatio', 'maxOrder', 'hackExponent', 'drainageDensity',
    'riverSinuosity', 'riverShare', 'lakes', 'lakesWithOutlet', 'patchFractal', 'singletonShare', 'edgeDensity', 'elevationNMI', 'waterNMI', 'coverElevationNMI', 'visibleElevationNMI'];
  const summarize = (list) => ({ games: list.length, ...Object.fromEntries(keys.map((k) => [k, spread(list, k)])),
    shares: meanMap(list, 'shares'), elevationRank: meanMap(list, 'elevationRank'),
    zones: [0, 1, 2, 3, 4].map((q) => meanMap(list.map((row) => ({ zone: row.zones[q] })), 'zone')),
    visibleZones: [0, 1, 2, 3, 4].map((q) => meanMap(list.map((row) => ({ zone: row.visibleZones[q] })), 'zone')) });
  const archetypes = [...new Set(rows.map((row) => row.archetype))].sort();
  const report = { generatedAt: new Date().toISOString(), size, threshold, seeds: [seeds[0], seeds[seeds.length - 1]], reference: REFERENCE,
    all: summarize(rows), byArchetype: Object.fromEntries(archetypes.map((a) => [a, summarize(rows.filter((row) => row.archetype === a))])), rows };
  const out = path.resolve(options.out || path.join(ROOT, 'debug', 'map_realism_latest.json'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  const f = (v) => (v === null || v === undefined ? '-' : v.toFixed(2));
  process.stdout.write(`map realism: ${rows.length} maps ${rows[0].width}x${rows[0].height} -> ${path.relative(ROOT, out)}\n`);
  process.stdout.write(`${'metric'.padEnd(20)}${'mean'.padStart(7)}${'p10'.padStart(7)}${'p90'.padStart(7)}   reference\n`);
  for (const key of keys) {
    const s = report.all[key]; if (!s) continue;
    const ref = REFERENCE[key]; const band = ref ? `[${ref.band.join(', ')}]${s.mean >= ref.band[0] && s.mean <= ref.band[1] ? '' : '  OUT'}` : '';
    process.stdout.write(`${key.padEnd(20)}${f(s.mean).padStart(7)}${f(s.p10).padStart(7)}${f(s.p90).padStart(7)}   ${band}\n`);
  }
  process.stdout.write(`\n${'archetype'.padEnd(18)}games   HI  hurst  pits   Rb  hack  sinu  lakesOut  fractal singles elevNMI\n`);
  for (const [name, s] of Object.entries(report.byArchetype)) {
    const m = (k) => f(s[k] && s[k].mean).padStart(6);
    process.stdout.write(`${name.padEnd(18)}${String(s.games).padStart(5)}${m('hypsometricIntegral')}${m('hurst')}${m('pitsPer1000')}${m('bifurcationRatio')}${m('hackExponent')}${m('riverSinuosity')}${m('lakesWithOutlet')}   ${m('patchFractal')}${m('singletonShare')}${m('elevationNMI')}\n`);
  }
  process.stdout.write('\nmean elevation rank of each class (0 lowest land, 1 highest):\n  ');
  process.stdout.write(Object.entries(report.all.elevationRank).filter(([t]) => LAND_COVER.includes(t)).sort((a, b) => a[1] - b[1]).map(([t, v]) => `${t} ${v.toFixed(2)}`).join('  '));
  process.stdout.write('\n\nland cover by elevation fifth (% of the fifth):\n');
  const shown = LAND_COVER.filter((t) => t !== 'lake' && t !== 'river');
  process.stdout.write(`${'fifth'.padEnd(8)}${shown.map((t) => t.padStart(9)).join('')}\n`);
  report.all.zones.forEach((zone, q) => process.stdout.write(`${`${q * 20}-${q * 20 + 20}%`.padEnd(8)}${shown.map((t) => (100 * (zone[t] || 0)).toFixed(1).padStart(9)).join('')}\n`));
  if (rows.some((row) => row.beltsOn)) {
    const drawnClasses = [...shown, 'conifer', 'alpine', 'snow'];
    process.stdout.write('\nland cover as drawn, altitude belts at the annual snow line (% of the fifth):\n');
    process.stdout.write(`${'fifth'.padEnd(8)}${drawnClasses.map((t) => t.padStart(9)).join('')}\n`);
    report.all.visibleZones.forEach((zone, q) => process.stdout.write(`${`${q * 20}-${q * 20 + 20}%`.padEnd(8)}${drawnClasses.map((t) => (100 * (zone[t] || 0)).toFixed(1).padStart(9)).join('')}\n`));
  }
}

if (isMainThread) {
  if (require.main === module) main().catch((error) => { console.error(error); process.exit(1); });
} else if (workerData && workerData.poolWorker) {
  const { serveWorkerJobs } = require('../scripts/tools/worker_pool');
  const config = JSON.parse(fs.readFileSync(workerData.data.configFile, 'utf8'));
  serveWorkerJobs((job) => measureSeed(config, job.seed, job.size, job.threshold));
}

module.exports = { measureSeed, REFERENCE };
