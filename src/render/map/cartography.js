'use strict';

// Cartography (`display.cartography`, E251): the surface map drawn like a printed map rather than a field of glyphs.
//   - quiet land: open land (plain, fertile, steppe, pasture, food) in clusters of grass (fertile land and pasture
//     drawn like the plain, told apart by colour), with faint dots and bare ground between them, so buildings,
//     fields and roads stand out;
//   - water as a mass: lakes and wide rivers on a water background with waves and ripples at the edge, the sea in
//     bands of depth with surf on its shore and sand on the beaches beside it, marsh on a damp background;
//   - rivers by size: the main rivers (the most cells upstream of them) on a water background, brooks as thin lines,
//     a spring `•` heading every tributary and waterfalls `░` at the largest drops of a main river;
//   - rock faces (scarps) stippled: Braille dots (2x4 per cell) set on an ordered screen, dense on the cell's uphill
//     edge and thinning downhill, denser on the faces turned from the light (north-west), in a slate tone lighter on
//     the lit faces; a few dots of scree on the quiet land one and two cells below;
//   - hills sparse at their foot and dense towards their tops, the highest drawn pronounced.
// The plan of every cell is a pure function of the terrain (its types and elevation never change after generation,
// so it is cached per terrain object) and the settings; colours come from the palette (`carto_*` keys) and the
// theme's background at draw time. Off below ground, without colours and on the World map; never in the state, a
// save or the simulation, never `Math.random`.

const { foregroundRgb } = require('../colors');
const { seaDepthAt } = require('../../state/sea');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, value));
const OPEN = new Set(['plain', 'grass', 'fertile', 'food', 'pasture', 'steppe']);
const WATER = new Set(['lake', 'water', 'sea']);
const HIGH = new Set(['hill', 'mountain', 'stone', 'scarp']);
const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const N8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
// One step in each octant: 0 east, 2 south, 4 west, 6 north (display space, y down).
const STEP8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

// The settings, sanitized (null when off).
function cartographySettings(config) {
  const raw = config && config.display && config.display.cartography;
  if (!raw || raw.enabled !== true) return null;
  const part = (value) => (value && typeof value === 'object' ? value : {});
  const land = part(raw.land);
  const water = part(raw.water);
  const rivers = part(raw.rivers);
  const scarps = part(raw.scarps);
  const hills = part(raw.hills);
  const glyphs = part(raw.glyphs);
  const glyph = (value) => (typeof value === 'string' && [...value].length === 1 ? value : ' ');
  const types = {};
  for (const [type, look] of Object.entries(part(land.types))) {
    const entry = part(look);
    types[type] = {
      glyph: typeof entry.glyph === 'string' && [...entry.glyph].length === 1 ? entry.glyph : null,
      cluster: clamp01(num(entry.cluster)), fill: clamp01(num(entry.fill)), dots: clamp01(num(entry.dots)),
      dim: clamp01(num(entry.dim)), dotDim: clamp01(num(entry.dot_dim)),
    };
  }
  const bands = Array.isArray(water.sea_bands) ? water.sea_bands.map((value) => num(value)) : [];
  const seaWaves = (Array.isArray(water.sea_waves) ? water.sea_waves : [])
    .map((pair) => (Array.isArray(pair) ? [clamp01(num(pair[0])), clamp01(num(pair[1]))] : [1, 0]));
  const density = part(scarps.density);
  const shadeDensity = part(scarps.shade_density);
  const scree = (Array.isArray(scarps.scree) ? scarps.scree : []).map((value) => clamp01(num(value)));
  const terrainConfig = (config.display && config.display.terrain) || {};
  const connects = new Set(Array.isArray(terrainConfig.riverConnectsTo) ? terrainConfig.riverConnectsTo : []);
  connects.add('river');
  return {
    seedOffset: Math.floor(num(raw.seed_offset)),
    underDim: clamp01(num(raw.under_dim)),
    land: { enabled: land.enabled === true, scale: Math.max(0.01, num(land.cluster_scale)), types },
    water: {
      enabled: water.enabled === true,
      waveCluster: clamp01(num(water.wave_cluster)), waveShare: clamp01(num(water.wave_share)),
      rippleShare: clamp01(num(water.ripple_share)),
      bands, seaWaves, foamShare: clamp01(num(water.foam_share)),
      marshWaves: clamp01(num(water.marsh_wave_share)), beach: water.beach === true, beachDots: clamp01(num(water.beach_dots)),
    },
    rivers: {
      enabled: rivers.enabled === true,
      mainMin: Math.max(1, Math.floor(num(rivers.main_min))), mainShare: clamp01(num(rivers.main_share)),
      springs: rivers.springs === true, springMinLength: Math.max(1, Math.floor(num(rivers.spring_min_length))),
      falls: Math.max(0, Math.floor(num(rivers.falls))), fallsMinDrop: Math.max(0, num(rivers.falls_min_drop)),
      // Wide rivers (drawn as open water by grid.js) read as lake water.
      connects, wide: terrainConfig.wideRiverAsWater !== false,
    },
    scarps: {
      enabled: scarps.enabled === true,
      band: clamp01(num(scarps.band)),
      density: { rim: clamp01(num(density.rim)), face: clamp01(num(density.face)), foot: clamp01(num(density.foot)) },
      shadeDensity: { face: clamp01(num(shadeDensity.face)), foot: clamp01(num(shadeDensity.foot)) },
      lightOffset: num(scarps.light_offset), shadeDim: clamp01(num(scarps.shade_dim)),
      scree, screeSlope: clamp01(num(scarps.scree_slope)), screeDim: clamp01(num(scarps.scree_dim)),
    },
    hills: {
      enabled: hills.enabled === true,
      base: num(hills.base), perStep: num(hills.per_step), perRank: num(hills.per_rank), maxStep: Math.max(0, Math.floor(num(hills.max_step))),
      topRank: clamp01(num(hills.top_rank)), dots: clamp01(num(hills.dots)),
      dim: clamp01(num(hills.dim)), dimPerStep: clamp01(num(hills.dim_per_step)), dotDim: clamp01(num(hills.dot_dim)),
    },
    glyphs: {
      dot: glyph(glyphs.dot), wave: glyph((terrainConfig.symbols || {}).lake), ripple: glyph(glyphs.ripple),
      spring: glyph(glyphs.spring), falls: glyph(glyphs.falls), pronounced: glyph((terrainConfig.hillSymbols || {}).pronounced),
    },
  };
}

// Deterministic noise on the world seed (integer hash, never Math.random).
function hash2(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise(x, y, seed) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const f = (t) => t * t * (3 - 2 * t);
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  const u = f(fx);
  const v = f(fy);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

// Patches in display space (a cell is about twice as tall as wide), on two octaves.
function cluster(x, y, seed, scale) {
  return 0.65 * valueNoise(x * scale, y * scale * 2, seed) + 0.35 * valueNoise(x * scale * 2.3, y * scale * 4.6, seed + 7);
}

// Stippled rock: a Braille cell (U+2800 + one bit per dot, 2 columns x 4 rows) whose dots are set on an ordered
// (Bayer) screen, so the same tone gives the same even pattern everywhere. `dx`, `dy` is the downhill direction in
// display space (a cell twice as tall as wide); `density(u)` the share of dots at a dot's place along it (-1 on the
// uphill edge, 1 on the downhill edge). A cell keeps at least `min` dots.
const BRAILLE = 0x2800;
const DOTS = [[0, 0, 0x01], [0, 1, 0x02], [0, 2, 0x04], [1, 0, 0x08], [1, 1, 0x10], [1, 2, 0x20], [0, 3, 0x40], [1, 3, 0x80]];
const BAYER = [[0, 4], [6, 2], [1, 5], [7, 3]];
function stipple(dx, dy, density, min = 1) {
  let bits = 0;
  let best = -Infinity;
  let bestBit = 0;
  for (const [c, r, bit] of DOTS) {
    const u = (((c + 0.5) / 2 - 0.5) * dx + ((r + 0.5) / 2 - 1) * dy) / 0.8;
    const p = clamp01(density(u));
    const t = (BAYER[r][c] + 0.5) / 8;
    if (t < p) bits |= bit;
    if (p - t > best) { best = p - t; bestBit = bit; }
  }
  if (!bits && min > 0) bits = bestBit;
  return bits ? String.fromCharCode(BRAILLE + bits) : ' ';
}

// A rock face's dots: dense on the uphill band, thinner on the face and the foot, thicker on a face turned from the
// light (`shade` 0 lit to 1 shaded).
function rockDensity(s, shade) {
  return (u) => (u < -s.band ? s.density.rim
    : u < s.band ? s.density.face + s.shadeDensity.face * shade
      : s.density.foot + s.shadeDensity.foot * shade);
}

// The river network: every river cell's way to its mouth (a lake, the sea or the map's edge; a network with no
// mouth drains from its lowest cell), the river cells upstream of each, its springs and its largest drops.
function riverNetwork(terrain, settings) {
  const { width: W, height: H, types } = terrain;
  const type = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? null : types[y][x]);
  const elevation = terrain.elevation;
  const height = (i) => (elevation ? elevation[i] : 0);
  const cells = [];
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (types[y][x] === 'river') cells.push(y * W + x);
  const touchesWater = (x, y) => D4.some(([dx, dy]) => WATER.has(type(x + dx, y + dy)));
  const parent = new Int32Array(W * H).fill(-2);
  const seen = new Uint8Array(W * H);
  const order = [];
  const walk = (start) => {
    const queue = [];
    for (const r of start) if (!seen[r]) { seen[r] = 1; parent[r] = -1; queue.push(r); }
    for (let k = 0; k < queue.length; k += 1) {
      const i = queue[k];
      order.push(i);
      const x = i % W;
      const y = (i / W) | 0;
      for (const [dx, dy] of D4) {
        if (type(x + dx, y + dy) !== 'river') continue;
        const j = (y + dy) * W + x + dx;
        if (!seen[j]) { seen[j] = 1; parent[j] = i; queue.push(j); }
      }
    }
  };
  walk(cells.filter((i) => {
    const x = i % W;
    const y = (i / W) | 0;
    return touchesWater(x, y) || x === 0 || y === 0 || x === W - 1 || y === H - 1;
  }));
  for (const i of cells.slice().sort((a, b) => height(a) - height(b) || a - b)) if (!seen[i]) walk([i]);
  const upstream = new Int32Array(W * H);
  for (let k = order.length - 1; k >= 0; k -= 1) {
    const i = order[k];
    upstream[i] += 1;
    if (parent[i] >= 0) upstream[parent[i]] += upstream[i];
  }
  const most = cells.reduce((m, i) => Math.max(m, upstream[i]), 0);
  const mainCut = Math.max(settings.mainMin, Math.round(most * settings.mainShare));
  const children = new Uint8Array(W * H);
  for (const i of cells) if (parent[i] >= 0 && children[parent[i]] < 255) children[parent[i]] += 1;
  // A spring heads a real tributary: a leaf away from water and the edge with enough river before its first confluence.
  const stem = (i) => {
    let n = 0;
    for (let c = i; c >= 0 && children[c] <= 1 && n < settings.springMinLength; c = parent[c]) n += 1;
    return n;
  };
  const springs = settings.springs ? cells.filter((i) => {
    const x = i % W;
    const y = (i / W) | 0;
    return !children[i] && !touchesWater(x, y) && x > 0 && y > 0 && x < W - 1 && y < H - 1 && stem(i) >= settings.springMinLength;
  }) : [];
  const falls = elevation && settings.falls > 0
    ? cells.filter((i) => parent[i] >= 0 && upstream[i] >= mainCut / 2)
      .map((i) => ({ i, drop: height(i) - height(parent[i]) }))
      .filter((entry) => entry.drop > settings.fallsMinDrop)
      .sort((a, b) => b.drop - a.drop || a.i - b.i)
      .slice(0, settings.falls)
      .map((entry) => entry.i)
    : [];
  return { cells, upstream, mainCut, springs, falls };
}

// The hills' plan inputs: each hill cell's height rank among the hills (0 lowest, 1 highest) and its steps from the
// edge of its hill mass (1 on the edge; mountains, stone and rock faces count as inside).
function hillShape(terrain) {
  const { width: W, height: H, types } = terrain;
  const elevation = terrain.elevation;
  const list = [];
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (types[y][x] === 'hill') list.push(y * W + x);
  const rank = new Float32Array(W * H);
  list.slice().sort((a, b) => elevation[a] - elevation[b] || a - b)
    .forEach((i, k) => { rank[i] = list.length > 1 ? k / (list.length - 1) : 1; });
  const depth = new Int32Array(W * H);
  const queue = [];
  for (const i of list) {
    const x = i % W;
    const y = (i / W) | 0;
    const edge = D4.some(([dx, dy]) => {
      const t = x + dx < 0 || y + dy < 0 || x + dx >= W || y + dy >= H ? null : types[y + dy][x + dx];
      return t && !HIGH.has(t);
    });
    if (edge) { depth[i] = 1; queue.push(i); }
  }
  for (let k = 0; k < queue.length; k += 1) {
    const i = queue[k];
    const x = i % W;
    const y = (i / W) | 0;
    for (const [dx, dy] of D4) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || types[ny][nx] !== 'hill') continue;
      const j = ny * W + nx;
      if (depth[j]) continue;
      depth[j] = depth[i] + 1;
      queue.push(j);
    }
  }
  return { list, rank, depth };
}

// The style of one cell: `glyph` (null keeps the terrain's), `fg` (null keeps the terrain's colour; `mix` towards the
// background; `key` a palette colour, `moves` with the water's motion, `light` towards the rock's light colour),
// `bg` (a palette background key), `water` (frozen in winter: the ice colour and the ice background), `hill` (the
// pronounced glyph keeps the full colour: `top` is that variant). `id` names the colour recipe; `key`, its number
// among the plan's recipes, indexes the draw-time cache.
function makeStyle(fields) {
  const style = { glyph: null, fg: null, bg: null, water: false, hill: false, ...fields, top: null, key: -1 };
  style.id = JSON.stringify([style.fg, style.bg, style.water]);
  return style;
}

const q = (value) => Math.round(value * 20) / 20;

// The plan of a terrain: one style (or null) per cell.
function buildPlan(terrain, config, settings) {
  const { width: W, height: H, types } = terrain;
  const elevation = terrain.elevation || null;
  const seed = (Number.isFinite(Number(terrain.seed)) ? Number(terrain.seed) : 0) + settings.seedOffset;
  const type = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? null : types[y][x]);
  const elev = (x, y) => elevation[Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x))];
  const n8 = (x, y, pred) => N8.some(([dx, dy]) => pred(type(x + dx, y + dy)));
  const styles = new Array(W * H).fill(null);
  const set = (i, fields) => { styles[i] = makeStyle(fields); };
  const G = settings.glyphs;

  // Quiet open land.
  if (settings.land.enabled) {
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const t = types[y][x];
        const look = settings.land.types[t === 'grass' ? 'plain' : t];
        if (!look || !OPEN.has(t)) continue;
        const r = hash2(x, y, seed + 23);
        if (cluster(x, y, seed + 11, settings.land.scale) >= look.cluster && hash2(x, y, seed + 29) < look.fill) {
          if (look.dim > 0 || look.glyph) set(y * W + x, { glyph: look.glyph, fg: look.dim > 0 ? { mix: q(look.dim) } : null });
        } else if (r < look.dots) set(y * W + x, { glyph: G.dot, fg: { mix: q(look.dotDim) } });
        else set(y * W + x, { glyph: ' ' });
      }
    }
  }

  // Sparse hills, dense towards their tops.
  if (settings.hills.enabled && elevation) {
    const shape = hillShape(terrain);
    const h = settings.hills;
    for (const i of shape.list) {
      const x = i % W;
      const y = (i / W) | 0;
      const step = Math.min(shape.depth[i] - 1, h.maxStep);
      const rank = shape.rank[i];
      const v = 0.55 * hash2(x, y, seed + 81) + 0.45 * cluster(x, y, seed + 83, 0.22);
      if (v < h.base + h.perStep * step + h.perRank * rank) {
        set(i, { glyph: rank > h.topRank ? G.pronounced : null, fg: { mix: q(clamp01(h.dim - h.dimPerStep * step)) }, hill: true });
      } else if (hash2(x, y, seed + 85) < h.dots) set(i, { glyph: G.dot, fg: { mix: q(h.dotDim) } });
      else set(i, { glyph: ' ' });
    }
  }

  // Water as a mass.
  if (settings.water.enabled) {
    const w = settings.water;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const t = types[y][x];
        const i = y * W + x;
        const r = hash2(x, y, seed + 41);
        const n = cluster(x, y, seed + 53, 0.22);
        if (t === 'lake' || t === 'water') {
          const edge = n8(x, y, (u) => u && !WATER.has(u) && u !== 'river');
          const bg = edge ? 'carto_lake_edge_bg' : 'carto_lake_bg';
          if (n > w.waveCluster && r < w.waveShare) set(i, { glyph: G.wave, fg: { key: edge ? 'carto_wave' : 'carto_wave_dim', moves: true }, bg, water: true });
          else if (edge && r < w.rippleShare) set(i, { glyph: G.ripple, fg: { key: 'carto_wave', moves: true }, bg, water: true });
          else set(i, { glyph: ' ', bg, water: true });
        } else if (t === 'sea') {
          const depth = seaDepthAt(terrain, config, x, y) || 1;
          let band = w.bands.findIndex((limit) => depth <= limit);
          if (band < 0) band = w.bands.length;
          band = Math.min(3, band);
          const bg = ['carto_sea_bg_shallow', 'carto_sea_bg', 'carto_sea_bg_open', 'carto_sea_bg_deep'][band];
          const shore = n8(x, y, (u) => u && u !== 'sea');
          const wave = w.seaWaves[band] || [1, 0];
          const waveKey = ['carto_wave', 'carto_wave', 'carto_wave_dim', 'carto_wave_deep'][band];
          if (shore && r < w.foamShare) set(i, { glyph: G.wave, fg: { key: 'carto_foam', moves: true }, bg, water: true });
          else if (n > wave[0] && r < wave[1]) set(i, { glyph: band === 0 ? G.wave : G.ripple, fg: { key: waveKey, moves: true }, bg, water: true });
          else set(i, { glyph: ' ', bg, water: true });
        } else if (t === 'marsh') {
          if (r < w.marshWaves) set(i, { glyph: G.wave, fg: { key: 'carto_wave_dim' }, bg: 'carto_marsh_bg' });
          else set(i, { bg: 'carto_marsh_bg' });
        } else if (w.beach && OPEN.has(t) && n8(x, y, (u) => u === 'sea')) {
          set(i, { glyph: r < w.beachDots ? G.dot : ' ', fg: { key: 'carto_sand' }, bg: 'carto_beach_bg' });
        }
      }
    }
  }

  // Rivers by size, springs and waterfalls.
  if (settings.rivers.enabled) {
    const network = riverNetwork(terrain, settings.rivers);
    for (const i of network.cells) {
      const x = i % W;
      const y = (i / W) | 0;
      // A river widening into a pool (drawn as open water) reads as lake water.
      const wet = (u) => settings.rivers.connects.has(u);
      const wide = settings.rivers.wide && [[-1, -1], [1, -1], [-1, 1], [1, 1]]
        .some(([dx, dy]) => wet(type(x + dx, y)) && wet(type(x, y + dy)) && wet(type(x + dx, y + dy)));
      if (wide) set(i, { fg: { key: 'carto_wave', moves: true }, bg: 'carto_lake_bg', water: true });
      else if (network.upstream[i] >= network.mainCut) set(i, { fg: { key: 'carto_main_river', moves: true }, bg: 'carto_lake_bg', water: true });
      else set(i, { fg: { key: 'carto_brook', moves: true }, water: true });
    }
    for (const i of network.springs) set(i, { glyph: G.spring, fg: { key: 'carto_spring' } });
    for (const i of network.falls) set(i, { glyph: G.falls, fg: { key: 'carto_falls' }, bg: 'carto_lake_edge_bg' });
  }

  // Rock faces: stippled, dense on their uphill edge and thicker in the shade, with a little scree below them.
  if (settings.scarps.enabled && elevation) {
    const s = settings.scarps;
    const sobel = (x, y) => {
      const gx = ((elev(x + 1, y - 1) + 2 * elev(x + 1, y) + elev(x + 1, y + 1)) - (elev(x - 1, y - 1) + 2 * elev(x - 1, y) + elev(x - 1, y + 1))) / 8;
      const gy = ((elev(x - 1, y + 1) + 2 * elev(x, y + 1) + elev(x + 1, y + 1)) - (elev(x - 1, y - 1) + 2 * elev(x, y - 1) + elev(x + 1, y - 1))) / 16;
      return [gx, gy];
    };
    const faces = [];
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        if (types[y][x] !== 'scarp') continue;
        // Downslope direction in display space and the light from the north-west (1 facing it, -1 turned away).
        const [gx, gy] = sobel(x, y);
        const len = Math.hypot(gx, gy) || 1;
        const dx = -gx / len;
        const dy = -gy / len;
        const light = (-dx - dy) / Math.SQRT2;
        const tone = light + s.lightOffset;
        set(y * W + x, {
          glyph: stipple(dx, dy, rockDensity(s, (1 - light) / 2)),
          fg: tone >= 0 ? { key: 'carto_rock', light: q(Math.min(1, tone)) } : { key: 'carto_rock', mix: q(s.shadeDim * Math.min(1, -tone)) },
        });
        faces.push({ x, y, dx, dy, h0: elev(x, y) });
      }
    }
    // Scree on the quiet land (a blank or the land's dot, no background) one and two cells downhill.
    const scree = new Map();
    for (const f of faces) {
      const octant = ((Math.round(Math.atan2(f.dy, f.dx) / (Math.PI / 4)) % 8) + 8) % 8;
      const [sx, sy] = STEP8[octant];
      s.scree.forEach((k, n) => {
        const tx = f.x + sx * (n + 1);
        const ty = f.y + sy * (n + 1);
        const t = type(tx, ty);
        if (!k || !t || t === 'scarp' || elev(tx, ty) >= f.h0) return;
        const i = ty * W + tx;
        const style = styles[i];
        if (!style || style.bg || style.water || (style.glyph !== ' ' && style.glyph !== G.dot)) return;
        const prev = scree.get(i);
        if (!prev || prev.k < k) scree.set(i, { k, f });
      });
    }
    for (const [i, { k, f }] of scree) {
      const glyph = stipple(f.dx, f.dy, (u) => k * (1 - s.screeSlope * u), 0);
      if (glyph !== ' ') set(i, { glyph, fg: { key: 'carto_rock', mix: q(s.screeDim) } });
    }
  }
  // Number the colour recipes; a hill drawn pronounced takes its recipe without the dimming.
  const recipes = new Map();
  const number = (style) => {
    if (!recipes.has(style.id)) recipes.set(style.id, recipes.size);
    style.key = recipes.get(style.id);
  };
  for (const style of styles) {
    if (!style) continue;
    number(style);
    if (style.hill && style.fg) {
      style.top = makeStyle({ glyph: style.glyph, bg: style.bg, water: style.water });
      number(style.top);
    }
  }
  return { width: W, height: H, styles, recipes: recipes.size };
}

// The plan of a terrain, cached per terrain object and settings.
const PLAN_CACHE = new WeakMap();
function cartographyPlan(terrain, config, settings = cartographySettings(config)) {
  if (!settings || !terrain || !Array.isArray(terrain.types) || !terrain.width || !terrain.height) return null;
  const key = JSON.stringify([config.display.cartography, ((config.display.terrain || {}).relief || {}).variety]);
  let byKey = PLAN_CACHE.get(terrain);
  if (!byKey) { byKey = new Map(); PLAN_CACHE.set(terrain, byKey); }
  if (byKey.has(key)) return byKey.get(key);
  const plan = buildPlan(terrain, config, settings);
  if (byKey.size >= 4) byKey.delete(byKey.keys().next().value);
  byKey.set(key, plan);
  return plan;
}

// The map's background colour: the active theme's, else the day's background of the day and night settings.
function mapBackground(config) {
  const display = (config && config.display) || {};
  const theme = display.themes && display.themes[display.theme];
  const pick = (value) => (Array.isArray(value) && value.length === 3 ? value.map((v) => num(v)) : null);
  return pick(theme && theme.background) || pick(display.day_night && display.day_night.base_background) || [0, 0, 0];
}

// The palette keys the cartography draws with.
const PALETTE_KEYS = [
  'carto_lake_bg', 'carto_lake_edge_bg', 'carto_sea_bg_shallow', 'carto_sea_bg', 'carto_sea_bg_open', 'carto_sea_bg_deep',
  'carto_marsh_bg', 'carto_beach_bg', 'carto_ice_bg', 'carto_wave', 'carto_wave_dim', 'carto_wave_deep', 'carto_foam',
  'carto_sand', 'carto_main_river', 'carto_brook', 'carto_spring', 'carto_falls', 'carto_rock', 'carto_rock_light',
];

// The cartography of this frame, or null: off, without colours, below ground or when the caller turns it off.
function resolveCartography(state, config, terrain, colors, presentation = {}) {
  if (!colors || colors.enabled === false || !colors.map || presentation.cartography === false) return null;
  if (!terrain || terrain !== (state && state.terrain)) return null;
  const settings = cartographySettings(config);
  const plan = settings ? cartographyPlan(terrain, config, settings) : null;
  if (!plan) return null;
  // The draw-time cache lives with the plan for one palette and background (the night and the weather work on the
  // drawn cells afterwards, so they never enter it).
  const background = mapBackground(config);
  const paletteKey = `${background.join(',')}|${colors.reset}|${PALETTE_KEYS.map((key) => colors.map[key] || '').join('|')}`;
  if (!plan.drawCache || plan.drawCache.paletteKey !== paletteKey) plan.drawCache = { paletteKey, cache: [] };
  return { plan, colors, background, cache: plan.drawCache.cache };
}

const rgbCode = (rgb, layer) => `\u001b[${layer};2;${rgb.map((v) => Math.min(255, Math.max(0, Math.round(v)))).join(';')}m`;
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// A palette colour as RGB: foreground (38;...) or background (48;...) codes alike.
function paletteRgb(colors, key) {
  const code = colors.map[key];
  if (!code) return null;
  const background = /48;2;(\d+);(\d+);(\d+)/.exec(code);
  return background ? background.slice(1).map(Number) : foregroundRgb(code, true);
}

// The colour codes (foreground and background) of a styled cell. `code` is the colour the terrain layer would use,
// `colorKey` its palette key (frozen water ends in `_ice`), `motion` the water motion factor of the cell (0 still),
// `moving(code, factor)` the water motion's colour function.
function styleCodes(view, style, code, colorKey, motion, moving) {
  const frozen = style.water && typeof colorKey === 'string' && colorKey.includes('_ice');
  let bucket = view.cache[style.key];
  if (!bucket) { bucket = new Map(); view.cache[style.key] = bucket; }
  const cacheKey = frozen ? `${code}|ice` : motion ? `${code}|${motion}` : code;
  const hit = bucket.get(cacheKey);
  if (hit !== undefined) return hit;
  const { colors, background } = view;
  let fg = code || '';
  if (frozen) fg = code || '';
  else if (style.fg && style.fg.key) {
    const base = colors.map[style.fg.key];
    if (base) {
      let rgb = foregroundRgb(style.fg.moves && motion && moving ? moving(base, motion) : base, true);
      if (rgb && style.fg.mix) rgb = mix(rgb, background, style.fg.mix);
      if (rgb && style.fg.light) rgb = mix(rgb, paletteRgb(colors, 'carto_rock_light') || rgb, style.fg.light);
      fg = rgb ? rgbCode(rgb, 38) : base;
    }
  } else if (style.fg && style.fg.mix && code) {
    const rgb = foregroundRgb(code, true);
    if (rgb) fg = rgbCode(mix(rgb, background, style.fg.mix), 38);
  }
  let bg = null;
  if (frozen && style.bg) bg = paletteRgb(colors, 'carto_ice_bg');
  else if (typeof style.bg === 'string') bg = paletteRgb(colors, style.bg);
  const out = { fg, bg: bg ? rgbCode(bg, 48) : '' };
  if (bucket.size > 256) bucket.clear();
  bucket.set(cacheKey, out);
  return out;
}

// One terrain cell drawn by the cartography: `symbol` and `code` are what the terrain layer would draw, `pronounced`
// whether a hill's glyph is the pronounced one. Returns null when the plan leaves the cell as it is.
function cartographyCell(view, x, y, { symbol, code, colorKey, motion = 0, moving = null, pronounced = false }) {
  if (!view || x < 0 || y < 0 || x >= view.plan.width || y >= view.plan.height) return null;
  const style = view.plan.styles[y * view.plan.width + x];
  if (!style) return null;
  const glyph = style.glyph === null ? symbol : style.glyph;
  // A hill drawn pronounced keeps its full colour.
  const effective = style.top && (pronounced || style.glyph !== null) ? style.top : style;
  const { fg, bg } = styleCodes(view, effective, code, colorKey, motion, moving);
  if (!fg && !bg) return glyph;
  return `${fg}${bg}${glyph}${view.colors.reset}`;
}

// Keep the ground under what stands on it: a glyph drawn over a cell the cartography gave a background (water,
// marsh, beach) and carrying none of its own takes that background, dimmed by `under_dim` towards the
// map's like a shadow so the glyph stays readable, and a boat, a weir or a herd on the water does not cut a dark hole
// in it. `base` is the terrain layer as drawn before any gameplay glyph.
const BACKGROUND_CODE = /\u001b\[48;2;(\d+);(\d+);(\d+)m/;
function keepGround(grid, base, width, height, config) {
  const settings = cartographySettings(config);
  if (!grid || !base || !settings) return grid;
  const background = mapBackground(config);
  const shade = new Map();
  const dimmed = (code) => {
    if (!shade.has(code[0])) {
      const rgb = [1, 2, 3].map((k) => Number(code[k]));
      shade.set(code[0], rgbCode(mix(rgb, background, settings.underDim), 48));
    }
    return shade.get(code[0]);
  };
  for (let y = 0; y < height; y += 1) {
    const row = grid[y];
    const ground = base[y];
    if (!row || !ground) continue;
    for (let x = 0; x < width; x += 1) {
      const cell = row[x];
      const under = ground[x];
      if (cell === undefined || cell === under || typeof under !== 'string') continue;
      const code = BACKGROUND_CODE.exec(under);
      if (!code || BACKGROUND_CODE.test(String(cell))) continue;
      row[x] = `${dimmed(code)}${cell}`;
    }
  }
  return grid;
}

// The glyph the cartography draws on a cell in place of `symbol` (a ruin's crop marks keep it).
function cartographyGlyph(view, x, y, symbol) {
  if (!view || x < 0 || y < 0 || x >= view.plan.width || y >= view.plan.height) return symbol;
  const style = view.plan.styles[y * view.plan.width + x];
  return !style || style.glyph === null ? symbol : style.glyph;
}

// Every glyph the cartography can draw (for the map clarity contract and the legend); the stippled rock is drawn in
// Braille patterns (`isRockStipple`), named here by a sample: a face falling south, half in the light.
function cartographyGlyphs(config) {
  const settings = cartographySettings(config);
  if (!settings) return {};
  const G = settings.glyphs;
  const out = { dot: G.dot, ripple: G.ripple, spring: G.spring, falls: G.falls };
  if (settings.scarps.enabled) out.scarp = stipple(0, 1, rockDensity(settings.scarps, 0.5));
  return out;
}

// Whether a glyph is one of the stippled rock's Braille patterns (U+2801-U+28FF).
function isRockStipple(glyph) {
  const code = typeof glyph === 'string' && [...glyph].length === 1 ? glyph.codePointAt(0) : 0;
  return code > BRAILLE && code <= BRAILLE + 0xff;
}

module.exports = {
  PALETTE_KEYS, cartographySettings, cartographyGlyph, keepGround, cartographyPlan, resolveCartography, cartographyCell, cartographyGlyphs, mapBackground,
  riverNetwork, isRockStipple,
};
