'use strict';

// Ruins of a lost civilization on the surface map (`display.ruins`): castles on rises above water, legion
// camps on open ground, short walls across the narrowest open ground of mountain passes, buried towns shown
// by crop marks and a few columns, lone towers, old roads with broken bridges and a necropolis, shrines,
// abandoned hamlets, elven ruins deep in forests, dark pits under cliffs and a catacomb around the game's
// own ruins entrance. Presentation only: the plan is a pure function of the terrain, its map layers and the
// settings (cached by them), never stored in the state or a save, never read by the simulation and free of
// `Math.random`. Ruins stand only on open land, hills and forest (never rock, water or marsh), at the scale of
// the village's buildings, in the thin CP437 line glyphs Dwarf Fortress uses for smoothed walls and its
// world-map sites, in stone greys. A feature the colony builds over disappears whole (see `hiddenFeatures`).

const ROCK = new Set(['mountain', 'stone', 'scarp']);
const FLAT = new Set(['plain', 'fertile', 'food', 'pasture', 'steppe']);
// Ground a ruin may stand on: open land, hills and forest edges; never rock, water or marsh.
const BUILDABLE = new Set([...FLAT, 'hill', 'forest']);
const OPEN_WATER = new Set(['river', 'lake', 'sea']);

const DEFAULT_SYMBOLS = {
  tower: 'o', keep: '#', rubble: '%', wall_top: '╤', wall_bottom: '╧', wall_side: '║',
  corner_nw: '╔', corner_ne: '╗', corner_sw: '╚', corner_se: '╝', column: 'î', fallen_column: '_',
  road: '•', bridge: '╪', tomb: '0', shrine: 'Å', hamlet: 'æ', hamlet_large: 'Æ', elven: '₧', pit: 'ª',
};
const DEFAULT_CATALOGUE = {
  closures_max: 2, second_closure: 0.5, castle_large: 0.5, castrum: 0.55, town: 0.6, towers_min: 2,
  towers_max: 4, shrine: 0.7, hamlet: 0.65, elven: 0.55, pit: 0.5, road_max_steps: 45, traces_in_winter: false,
};

// Colour key of each glyph kind (display.colors.map); walls take ruin_worn when weathered, ruin_ivy in forest.
const COLOR_KEYS = {
  wall: 'ruin_wall', worn: 'ruin_worn', rubble: 'ruin_rubble', tower: 'ruin_tower', keep: 'ruin_tower',
  column: 'ruin_tower', shrine: 'ruin_tower', road: 'ruin_path', bridge: 'ruin_worn', tomb: 'ruin_worn',
  hamlet: 'ruin_worn', elven: 'ruin_ivy', pit: 'ruin_rubble', ivy: 'ruin_ivy',
};
const TRACE_KEY = 'ruin_trace';
// Share of the ruin colour over the colour of the land under it (the rest is the land), so ruins sit in the
// ground they stand on: walls mostly stone, rubble and crop marks closer to the land.
const BLEND = {
  ruin_wall: 0.8, ruin_worn: 0.7, ruin_rubble: 0.6, ruin_tower: 0.85, ruin_path: 0.6, ruin_ivy: 0.7, ruin_trace: 0.5,
};

// Plans of the walled sites at building scale (a cell is about twice as tall as it is wide, so 3x2 cells is
// close to a square): T tower, K keep, W wall, g gate (left open), . courtyard (crop marks only).
const TEMPLATES = {
  castle: ['TWWT', 'WK.g', 'TWWT'],
  castle_large: ['TWWWWT', 'W.K..g', 'TWWgWT'],
  castrum: ['WWWgWWW', 'g..K..g', 'WWWgWWW'],
};

// Normalized settings, or null when ruins are off.
function ruinsSettings(config) {
  const raw = config && config.display && config.display.ruins;
  if (!raw || raw.enabled !== true) return null;
  const symbols = { ...DEFAULT_SYMBOLS };
  for (const [key, value] of Object.entries(raw.symbols || {})) {
    if (typeof value === 'string' && value.length > 0) symbols[key] = [...value][0];
  }
  const catalogue = { ...DEFAULT_CATALOGUE, ...(raw.catalogue || {}) };
  const seedOffset = Number.isFinite(Number(raw.seed_offset)) ? Math.floor(Number(raw.seed_offset)) : 7919;
  return { symbols, catalogue, seedOffset };
}

// Integer hash of a cell to [0, 1): the plan's only source of variety.
function hash2(seed, x, y, salt) {
  let h = (seed ^ salt) >>> 0;
  h = Math.imul(h ^ Math.imul(x, 374761393), 668265263);
  h = Math.imul(h ^ Math.imul(y, 1274126177), 2246822519);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489917);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Smooth value noise in [0, 1], for patches of decay that run along a wall.
function smooth(seed, x, y, scale, salt) {
  const fx = x * scale;
  const fy = y * scale;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const fade = (t) => t * t * (3 - 2 * t);
  const tx = fade(fx - x0);
  const ty = fade(fy - y0);
  const a = hash2(seed, x0, y0, salt);
  const b = hash2(seed, x0 + 1, y0, salt);
  const c = hash2(seed, x0, y0 + 1, salt);
  const d = hash2(seed, x0 + 1, y0 + 1, salt);
  const top = a + (b - a) * tx;
  return top + (c + (d - c) * tx - top) * ty;
}

// Read access to the terrain and its layers.
function terrainView(terrain, layers, seed) {
  const { width, height } = terrain;
  return {
    w: width,
    h: height,
    seed,
    type: (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? null : terrain.types[y][x]),
    elev: (x, y) => Number(layers.elevation[y * width + x]) || 0,
    wd: (x, y) => Number(layers.waterDistance[y * width + x]) || 0,
  };
}

const dist = (a, b) => Math.hypot((a[0] - b[0]) / 2, a[1] - b[1]);

// Least-cost path over the grid (8 neighbours, diagonals x1.4) with a binary heap.
function leastCostPath(v, from, to, cost) {
  const n = v.w * v.h;
  const best = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const heap = [];
  const push = (index, d) => {
    heap.push([d, index]);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p][0] <= heap[k][0]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        const r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]];
        k = m;
      }
    }
    return top;
  };
  const start = from[1] * v.w + from[0];
  const goal = to[1] * v.w + to[0];
  best[start] = 0;
  push(start, 0);
  while (heap.length) {
    const [d, index] = pop();
    if (d > best[index]) continue;
    if (index === goal) break;
    const x = index % v.w;
    const y = (index / v.w) | 0;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= v.w || ny >= v.h) continue;
        const next = ny * v.w + nx;
        const step = d + cost(nx, ny) * (dx && dy ? 1.4 : 1);
        if (step < best[next]) {
          best[next] = step;
          prev[next] = index;
          push(next, step);
        }
      }
    }
  }
  if (prev[goal] === -1 && goal !== start) return [];
  const out = [];
  for (let index = goal; index !== -1; index = prev[index]) out.push([index % v.w, (index / v.w) | 0]);
  return out.reverse();
}

// Local prominence over open ground: how far a cell rises above the land it overlooks (rock left out).
function prominence(v, x, y) {
  let sum = 0;
  let count = 0;
  for (let dy = -4; dy <= 4; dy += 2) {
    for (let dx = -8; dx <= 8; dx += 4) {
      const t = v.type(x + dx, y + dy);
      if (t === null || ROCK.has(t)) continue;
      sum += v.elev(x + dx, y + dy);
      count += 1;
    }
  }
  return count ? v.elev(x, y) - sum / count : 0;
}

// Passes: short runs of open ground between two rock masses along a row or a column, with open land beyond
// on both sides, so the run really is the way through. Best first.
function findPasses(v) {
  const out = [];
  const rockMass = (x, y) => {
    let n = 0;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -4; dx <= 4; dx += 1) if (ROCK.has(v.type(x + dx, y + dy))) n += 1;
    return n;
  };
  const scan = (horizontal) => {
    const outer = horizontal ? v.h : v.w;
    const inner = horizontal ? v.w : v.h;
    const maxRun = horizontal ? 9 : 4;
    const minRun = horizontal ? 3 : 2;
    for (let a = 2; a < outer - 2; a += 1) {
      let start = -1;
      for (let b = 0; b < inner; b += 1) {
        const at = (k) => (horizontal ? [k, a] : [a, k]);
        const rock = ROCK.has(v.type(...at(b)));
        if (!rock) {
          if (start < 0 && b > 0 && ROCK.has(v.type(...at(b - 1)))) start = b;
          continue;
        }
        if (start >= 0) {
          const len = b - start;
          if (len >= minRun && len <= maxRun) {
            const cells = [];
            for (let k = start; k < b; k += 1) cells.push(at(k));
            const mid = cells[cells.length >> 1];
            const across = horizontal ? [[mid[0], mid[1] - 2], [mid[0], mid[1] + 2]] : [[mid[0] - 3, mid[1]], [mid[0] + 3, mid[1]]];
            if (cells.every(([x, y]) => BUILDABLE.has(v.type(x, y)))
              && across.every(([x, y]) => BUILDABLE.has(v.type(x, y)))) {
              const endA = at(start - 1);
              const endB = at(b);
              const mass = Math.min(rockMass(endA[0], endA[1]), rockMass(endB[0], endB[1]));
              if (mass >= 10) out.push({ cells, horizontal, mid, score: mass + hash2(v.seed, mid[0], mid[1], 0x9a55) * 4 });
            }
          }
        }
        start = -1;
      }
    }
  };
  scan(true);
  scan(false);
  return out.sort((p, q) => q.score - p.score || p.mid[1] - q.mid[1] || p.mid[0] - q.mid[0]);
}

// The ruins of one world: every glyph cell (index -> { glyph, key, kind, feature }), the crop-mark cells
// (index -> feature) and the features ({ kind, cells: [index], glyphCells: [index] }).
function planRuins(terrain, layers, settings, entrance) {
  const v = terrainView(terrain, layers, ((Number(terrain.seed) || 1) ^ settings.seedOffset) >>> 0);
  const S = settings.symbols;
  const C = settings.catalogue;
  const cells = new Map();
  const traces = new Map();
  const taken = new Set();
  const features = [];
  const sites = [];
  let current = null;
  const begin = (kind) => {
    current = { kind, cells: [], glyphCells: [] };
    features.push(current);
    return features.length - 1;
  };
  const put = (x, y, glyph, kind, key) => {
    const index = y * v.w + x;
    cells.set(index, { glyph, kind, key: key || COLOR_KEYS[kind], feature: features.length - 1 });
    taken.add(index);
    current.cells.push(index);
    current.glyphCells.push(index);
  };
  const trace = (x, y) => {
    const index = y * v.w + x;
    traces.set(index, features.length - 1);
    taken.add(index);
    current.cells.push(index);
  };
  const reserve = (x, y) => {
    taken.add(y * v.w + x);
    current.cells.push(y * v.w + x);
  };
  // Condition of a wall cell: standing, worn, rubble or gone; forests overgrow, hills keep their stone.
  const condition = (x, y, base) => {
    const t = v.type(x, y);
    const forest = t === 'forest';
    const n = smooth(v.seed, x, y, 0.4, 0xdeca) * 0.6 + hash2(v.seed, x, y, 0xbeef) * 0.4 + base
      - (forest ? 0.12 : 0) + (t === 'hill' ? 0.06 : 0);
    if (n > 0.5) return forest ? 'ivy' : 'wall';
    if (n > 0.34) return forest ? 'ivy' : 'worn';
    if (n > 0.22) return 'rubble';
    return null;
  };
  const wallGlyph = (tpl, tx, ty) => {
    const row = tpl[ty];
    const left = tx === 0 || row[tx - 1] === ' ';
    const right = tx === row.length - 1 || row[tx + 1] === ' ';
    if (ty === 0) return left ? S.corner_nw : right ? S.corner_ne : S.wall_top;
    if (ty === tpl.length - 1) return left ? S.corner_sw : right ? S.corner_se : S.wall_bottom;
    return S.wall_side;
  };
  const footprintOk = (ox, oy, tpl) => {
    for (let y = 0; y < tpl.length; y += 1) {
      for (let x = 0; x < tpl[y].length; x += 1) {
        if (tpl[y][x] === ' ') continue;
        if (!BUILDABLE.has(v.type(ox + x, oy + y)) || taken.has((oy + y) * v.w + ox + x)) return false;
      }
    }
    // A ring of one cell around it may hold rock (a castle under a cliff) but no open water.
    for (let y = -1; y <= tpl.length; y += 1) {
      for (let x = -1; x <= tpl[0].length; x += 1) {
        const t = v.type(ox + x, oy + y);
        if (t === null || OPEN_WATER.has(t)) return false;
      }
    }
    return true;
  };
  const farFromAll = (c, gap) => sites.every((s) => dist(s, c) >= gap);
  // Best site for a template by a score function (null score: unfit); ties go to the first in reading order.
  const bestSite = (tpl, score, gap) => {
    let best = null;
    for (let y = 2; y < v.h - tpl.length - 2; y += 1) {
      for (let x = 2; x < v.w - tpl[0].length - 2; x += 1) {
        const c = [x + (tpl[0].length >> 1), y + (tpl.length >> 1)];
        if (!farFromAll(c, gap) || !footprintOk(x, y, tpl)) continue;
        const s = score(x, y, c);
        if (s !== null && (!best || s > best.s)) best = { x, y, s };
      }
    }
    return best;
  };
  const stamp = (kind, tpl, ox, oy, base) => {
    begin(kind);
    tpl.forEach((row, ty) => [...row].forEach((c, tx) => {
      const x = ox + tx;
      const y = oy + ty;
      if (c === 'T') put(x, y, S.tower, 'tower');
      else if (c === 'K') put(x, y, S.keep, 'keep');
      else if (c === 'W') {
        const state = condition(x, y, base);
        if (state === 'rubble') put(x, y, S.rubble, 'rubble');
        else if (state) put(x, y, wallGlyph(tpl, tx, ty), state === 'wall' ? 'wall' : state);
        else reserve(x, y);
      } else if (c === '.' || c === 'g') trace(x, y);
    }));
    const centre = [ox + (tpl[0].length >> 1), oy + (tpl.length >> 1)];
    sites.push(centre);
    current.centre = centre;
    return centre;
  };
  const chance = (salt, p) => hash2(v.seed, 1, 2, salt) < p;
  const one = ['.'];

  // 1. Pass walls: a wall across the narrowest open ground of a pass, a tower against each cliff, a gate.
  const passes = findPasses(v);
  const closures = passes.length ? Math.min(passes.length, C.closures_max, 1 + (chance(0x51, C.second_closure) ? 1 : 0)) : 0;
  let built = 0;
  for (const pass of passes) {
    if (built >= closures) break;
    if (!farFromAll(pass.mid, 18) || pass.cells.some(([x, y]) => taken.has(y * v.w + x))) continue;
    begin('pass_wall');
    const n = pass.cells.length;
    pass.cells.forEach(([x, y], i) => {
      if (i === 0 || i === n - 1) put(x, y, S.tower, 'tower');
      else if (n >= 4 && i === n >> 1) trace(x, y);
      else {
        const state = condition(x, y, 0.12);
        if (state === 'rubble') put(x, y, S.rubble, 'rubble');
        else if (state) put(x, y, pass.horizontal ? S.wall_top : S.wall_side, state === 'wall' ? 'wall' : state);
        else reserve(x, y);
      }
    });
    sites.push(pass.mid);
    current.centre = pass.mid;
    built += 1;
  }

  // 2. Castle: the most prominent open ground with water in sight; the larger plan when it fits.
  const castleScore = (x, y, c) => {
    const t = v.type(c[0], c[1]);
    if (t !== 'hill' && !FLAT.has(t)) return null;
    const p = prominence(v, c[0], c[1]);
    if (p <= 0.02) return null;
    const w = v.wd(c[0], c[1]);
    return p + (w >= 2 && w <= 8 ? 0.05 : 0) + hash2(v.seed, x, y, 7) * 0.01;
  };
  let castleTpl = chance(0x56, C.castle_large) ? TEMPLATES.castle_large : TEMPLATES.castle;
  let site = bestSite(castleTpl, castleScore, 16);
  if (!site && castleTpl !== TEMPLATES.castle) {
    castleTpl = TEMPLATES.castle;
    site = bestSite(castleTpl, castleScore, 16);
  }
  if (site) stamp('castle', castleTpl, site.x, site.y, 0.18);

  // 3. Legion camp: a square camp on flat ground a few steps from water.
  const flatScore = (tpl, lo, hi, salt) => (x, y, c) => {
    const w = v.wd(c[0], c[1]);
    if (w < lo || w > hi) return null;
    let flat = 0;
    tpl.forEach((row, ty) => [...row].forEach((_, tx) => { if (FLAT.has(v.type(x + tx, y + ty))) flat += 1; }));
    return flat + hash2(v.seed, x, y, salt) * 2;
  };
  if (chance(0x52, C.castrum)) {
    site = bestSite(TEMPLATES.castrum, flatScore(TEMPLATES.castrum, 3, 10, 13), 22);
    if (site) stamp('castrum', TEMPLATES.castrum, site.x, site.y, 0.1);
  }

  // 4. Buried town: crop marks of its streets and blocks, two columns, a fallen drum and a broken podium.
  let town = null;
  if (chance(0x54, C.town)) {
    const area = ['..........', '..........', '..........', '..........'];
    site = bestSite(area, flatScore(area, 2, 9, 19), 20);
    if (site) {
      const { x: ox, y: oy } = site;
      begin('town');
      for (let dy = 0; dy < 4; dy += 1) {
        for (let dx = 0; dx < 10; dx += 1) {
          const x = ox + dx;
          const y = oy + dy;
          if (FLAT.has(v.type(x, y)) && smooth(v.seed, x, y, 0.3, 0xc17) >= 0.3) trace(x, y);
        }
      }
      const drop = (x, y) => { traces.delete(y * v.w + x); };
      const marks = [[4, 1, S.column, 'column'], [6, 1, hash2(v.seed, ox, oy, 0xc0) < 0.5 ? S.column : S.fallen_column, 'column'],
        [5, 3, S.fallen_column, 'column'], [8, 1, S.keep, 'worn'], [1, 3, S.rubble, 'rubble']];
      for (const [dx, dy, glyph, kind] of marks) {
        if (!FLAT.has(v.type(ox + dx, oy + dy))) continue;
        drop(ox + dx, oy + dy);
        put(ox + dx, oy + dy, glyph, kind);
      }
      town = [ox + 5, oy + 2];
      sites.push(town);
      current.centre = town;
    }
  }

  // 5. Lone towers on hilltops, single cells, some with a heap of rubble beside them.
  const towers = C.towers_min + Math.floor(hash2(v.seed, 3, 4, 0x55) * (C.towers_max - C.towers_min + 1));
  for (let i = 0; i < towers; i += 1) {
    site = bestSite(one, (x, y) => {
      if (v.type(x, y) !== 'hill') return null;
      const p = prominence(v, x, y);
      return p > 0.03 ? p + hash2(v.seed, x, y, 0x70 + i) * 0.05 : null;
    }, 14);
    if (!site) break;
    begin('lone_tower');
    put(site.x, site.y, S.tower, 'tower');
    if (hash2(v.seed, site.x, site.y, 0x71) < 0.6 && BUILDABLE.has(v.type(site.x + 1, site.y)) && !taken.has(site.y * v.w + site.x + 1)) {
      put(site.x + 1, site.y, S.rubble, 'rubble');
    }
    sites.push([site.x, site.y]);
    current.centre = [site.x, site.y];
  }

  // 6. Old roads between the main sites: worn paving stones every third step, broken bridges at rivers, and
  // the tombs of a necropolis along the road out of the town.
  const majors = features.filter((f) => ['castle', 'castrum', 'town', 'pass_wall'].includes(f.kind) && f.centre);
  const roadCost = (x, y) => {
    const t = v.type(x, y);
    if (t === 'lake' || t === 'sea') return 80;
    if (t === 'river') return 7;
    if (ROCK.has(t)) return 14;
    if (t === 'marsh') return 6;
    if (t === 'forest') return 2.4;
    if (t === 'hill') return 1.8;
    return 1;
  };
  const linked = majors.length ? [majors[0]] : [];
  const links = [];
  for (const m of majors.slice(1)) {
    let near = null;
    for (const l of linked) {
      const d = dist(l.centre, m.centre);
      if (!near || d < near.d) near = { l, d };
    }
    if (near && near.d <= C.road_max_steps) links.push([near.l, m]);
    linked.push(m);
  }
  if (links.length) {
    begin('old_road');
    const roadFeature = current;
    const necropolisFrom = [];
    for (const [a, b] of links) {
      const way = leastCostPath(v, a.centre, b.centre, roadCost);
      if (a.kind === 'town') necropolisFrom.push(way);
      else if (b.kind === 'town') necropolisFrom.push(way.slice().reverse());
      way.forEach(([x, y], i) => {
        const t = v.type(x, y);
        const index = y * v.w + x;
        if (taken.has(index)) return;
        if (t === 'river') {
          if (hash2(v.seed, x, y, 0xb1) < 0.6) put(x, y, S.bridge, 'bridge');
          return;
        }
        if (BUILDABLE.has(t) && i % 3 === 0 && smooth(v.seed, x, y, 0.25, 0x20ad) > 0.3) put(x, y, S.road, 'road');
      });
    }
    if (!roadFeature.glyphCells.length) features.pop();
    for (const way of necropolisFrom) {
      begin('necropolis');
      let side = 1;
      for (let i = 5; i < Math.min(way.length - 3, 20); i += 3) {
        const [x, y] = way[i];
        const [nx] = way[i + 1];
        const ty = y + (nx !== x ? side : 0);
        const tx = x + (nx !== x ? 0 : side * 2);
        side = -side;
        if (BUILDABLE.has(v.type(tx, ty)) && !taken.has(ty * v.w + tx)) put(tx, ty, S.tomb, 'tomb');
      }
      if (!current.glyphCells.length) features.pop();
    }
  }

  // 7. Wayside shrine on a rise above water.
  if (chance(0x57, C.shrine)) {
    site = bestSite(one, (x, y) => {
      const t = v.type(x, y);
      const w = v.wd(x, y);
      if ((t !== 'hill' && !FLAT.has(t)) || w < 1 || w > 3) return null;
      return prominence(v, x, y) + hash2(v.seed, x, y, 0x5a) * 0.03;
    }, 14);
    if (site) {
      begin('shrine');
      put(site.x, site.y, S.shrine, 'shrine');
      sites.push([site.x, site.y]);
    }
  }
  // 8. Abandoned hamlet: house ruins scattered over a fertile valley by the water.
  if (chance(0x58, C.hamlet)) {
    const area = ['......', '......', '......'];
    site = bestSite(area, (x, y, c) => {
      const w = v.wd(c[0], c[1]);
      if (w < 1 || w > 4) return null;
      let good = 0;
      area.forEach((row, ty) => [...row].forEach((_, tx) => {
        const t = v.type(x + tx, y + ty);
        if (t === 'fertile' || t === 'food') good += 2;
        else if (FLAT.has(t)) good += 1;
      }));
      return good + hash2(v.seed, x, y, 0x5b) * 3;
    }, 14);
    if (site) {
      begin('hamlet');
      for (let dy = 0; dy < 3; dy += 1) {
        for (let dx = 0; dx < 6; dx += 1) {
          const x = site.x + dx;
          const y = site.y + dy;
          if (!FLAT.has(v.type(x, y))) continue;
          const r = hash2(v.seed, x, y, 0x5c);
          if (r < 0.28) put(x, y, r < 0.12 ? S.hamlet_large : S.hamlet, 'hamlet');
          else if (r < 0.36) put(x, y, S.rubble, 'rubble');
        }
      }
      if (current.glyphCells.length) sites.push([site.x + 3, site.y + 1]);
      else features.pop();
    }
  }
  // 9. Elven ruin in the thickest forest.
  if (chance(0x59, C.elven)) {
    site = bestSite(one, (x, y) => {
      if (v.type(x, y) !== 'forest') return null;
      let n = 0;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -4; dx <= 4; dx += 1) if (v.type(x + dx, y + dy) === 'forest') n += 1;
      return n >= 38 ? n + hash2(v.seed, x, y, 0x5d) : null;
    }, 14);
    if (site) {
      begin('elven_ruin');
      put(site.x, site.y, S.elven, 'elven');
      sites.push([site.x, site.y]);
    }
  }
  // 10. Dark pit on a hill at the foot of a cliff.
  if (chance(0x5e, C.pit)) {
    site = bestSite(one, (x, y) => {
      if (v.type(x, y) !== 'hill') return null;
      let rock = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -2; dx <= 2; dx += 1) if (ROCK.has(v.type(x + dx, y + dy))) rock += 1;
      return rock >= 6 ? rock + hash2(v.seed, x, y, 0x5f) : null;
    }, 14);
    if (site) {
      begin('dark_pit');
      put(site.x, site.y, S.pit, 'pit');
      sites.push([site.x, site.y]);
    }
  }
  // 11. The game's own ruins entrance gets two tombs and broken walls around it: the old catacomb.
  if (entrance) {
    begin('catacomb');
    const ring = [[-2, 0, S.tomb, 'tomb'], [2, 0, S.tomb, 'tomb'], [-1, -1, S.rubble, 'rubble'], [1, 1, S.rubble, 'rubble'],
      [0, -1, S.wall_side, 'worn']];
    for (const [dx, dy, glyph, kind] of ring) {
      const x = entrance.x + dx;
      const y = entrance.y + dy;
      if (BUILDABLE.has(v.type(x, y)) && !taken.has(y * v.w + x)) put(x, y, glyph, kind);
    }
    if (!current.glyphCells.length) features.pop();
  }
  current = null;
  return { width: v.w, height: v.h, cells, traces, features, traceInWinter: C.traces_in_winter === true };
}

const planCache = new Map();
const PLAN_CACHE_LIMIT = 8;

// The ruins of this state's surface (cached by terrain, layers and settings), or null when off or unplannable.
function getRuinsPlan(state, config) {
  const settings = ruinsSettings(config);
  const terrain = state && state.terrain;
  const layers = state && state.mapLayers;
  if (!settings || !terrain || !Array.isArray(terrain.types) || !layers || !layers.elevation || !layers.waterDistance) return null;
  if (layers.width !== terrain.width || layers.height !== terrain.height) return null;
  const entrance = (state.structures || []).find((entry) => entry && entry.type === 'ruins') || null;
  const key = `${terrain.seed}:${terrain.width}x${terrain.height}:${terrain.generator || ''}:${entrance ? `${entrance.x},${entrance.y}` : '-'}:${JSON.stringify(settings)}`;
  const cached = planCache.get(key);
  if (cached) return cached;
  const plan = planRuins(terrain, layers, settings, entrance ? { x: entrance.x, y: entrance.y } : null);
  if (planCache.size >= PLAN_CACHE_LIMIT) planCache.delete(planCache.keys().next().value);
  planCache.set(key, plan);
  return plan;
}

// Features the colony has built over: any of their cells under or next to a building, a field or a road
// (the old roads themselves only lose the cells a building or road covers, in the drawing order).
function hiddenFeatures(state, plan) {
  const hidden = new Set();
  if (!plan) return hidden;
  const blocked = new Set();
  const mark = (x, y) => {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < plan.width && ny < plan.height) blocked.add(ny * plan.width + nx);
      }
    }
  };
  for (const entry of state.structures || []) {
    if (!entry || entry.type === 'mine' || entry.type === 'ruins') continue;
    if (Number.isFinite(entry.x) && Number.isFinite(entry.y)) mark(entry.x, entry.y);
  }
  const roads = state.roads && Array.isArray(state.roads.types) ? state.roads.types : null;
  if (roads) roads.forEach((row, y) => (row || []).forEach((road, x) => { if (road) blocked.add(y * plan.width + x); }));
  if (!blocked.size) return hidden;
  plan.features.forEach((feature, index) => {
    if (feature.kind === 'old_road') return;
    if (feature.cells.some((cell) => blocked.has(cell))) hidden.add(index);
  });
  return hidden;
}

// What the map draws at a terrain cell: { glyph, key, kind, feature } for a ruin glyph, { trace: true, key,
// feature } for crop marks, or null. `view` comes from `ruinsView`.
function ruinCell(view, x, y) {
  if (!view) return null;
  const index = y * view.plan.width + x;
  const cell = view.plan.cells.get(index);
  if (cell) return view.hidden.has(cell.feature) ? null : cell;
  if (!view.traces) return null;
  const feature = view.plan.traces.get(index);
  if (feature === undefined || view.hidden.has(feature)) return null;
  return { trace: true, key: TRACE_KEY, feature };
}

// The ruins as drawn this frame: the plan, the features hidden by the colony, and whether crop marks show
// (not in winter unless the settings say so). Null when ruins are off or the view is underground.
function ruinsView(state, config) {
  const plan = getRuinsPlan(state, config);
  if (!plan) return null;
  const season = state.season && typeof state.season === 'object' ? state.season.name : state.season;
  const traces = plan.traceInWinter || String(season || '').toLowerCase() !== 'winter';
  return { plan, hidden: hiddenFeatures(state, plan), traces };
}

// The ruin feature at a surface cell for the lens: its kind ("castle", "pass_wall", ...) or null.
function ruinFeatureAt(state, config, x, y) {
  const view = ruinsView(state, config);
  const cell = ruinCell(view, x, y);
  return cell ? view.plan.features[cell.feature].kind : null;
}

// RGB of a colour code (truecolor or 256-colour), or null.
function codeRgb(code) {
  const truecolor = String(code || '').match(/38;2;(\d+);(\d+);(\d+)/);
  if (truecolor) return truecolor.slice(1).map(Number);
  const indexed = String(code || '').match(/38;5;(\d+)/);
  if (!indexed) return null;
  const n = Number(indexed[1]);
  if (n >= 232) { const g = 8 + 10 * (n - 232); return [g, g, g]; }
  if (n < 16) return null;
  const levels = [0, 95, 135, 175, 215, 255];
  const m = n - 16;
  return [levels[Math.floor(m / 36)], levels[Math.floor(m / 6) % 6], levels[m % 6]];
}

const mixCache = new Map();
// The colour code of a ruin cell: its key's colour mixed into the land's colour by the key's share; the
// ruin's own code when either colour cannot be read, null without one.
function ruinColorCode(colors, ruinKey, landKey) {
  const ruinCode = colors && colors.map ? colors.map[ruinKey] : null;
  if (!ruinCode) return null;
  const landCode = landKey ? colors.map[landKey] : null;
  const cacheKey = `${ruinCode}|${landCode}|${ruinKey}`;
  if (mixCache.has(cacheKey)) return mixCache.get(cacheKey);
  const ruin = codeRgb(ruinCode);
  const land = codeRgb(landCode);
  const share = BLEND[ruinKey] === undefined ? 0.8 : BLEND[ruinKey];
  const out = ruin && land
    ? `\u001b[38;2;${ruin.map((c, i) => Math.round(land[i] * (1 - share) + c * share)).join(';')}m`
    : ruinCode;
  if (mixCache.size > 2048) mixCache.clear();
  mixCache.set(cacheKey, out);
  return out;
}

// Legend entries of the ruins: [symbols, label, colour key], or none when ruins are off.
function ruinsLegendEntries(config) {
  const settings = ruinsSettings(config);
  if (!settings) return [];
  const S = settings.symbols;
  return [
    [`${S.wall_top}${S.wall_side}`, 'old walls', 'ruin_wall'],
    [S.tower, 'ruined tower', 'ruin_tower'],
    [S.keep, 'ruined keep', 'ruin_tower'],
    [S.rubble, 'rubble', 'ruin_rubble'],
    [`${S.column}${S.fallen_column}`, 'old columns', 'ruin_tower'],
    [S.road, 'old road', 'ruin_path'],
    [S.bridge, 'broken bridge', 'ruin_worn'],
    [S.tomb, 'tomb', 'ruin_worn'],
    [S.shrine, 'wayside shrine', 'ruin_tower'],
    [`${S.hamlet}${S.hamlet_large}`, 'abandoned hamlet', 'ruin_worn'],
    [S.elven, 'elven ruin', 'ruin_ivy'],
    [S.pit, 'dark pit', 'ruin_rubble'],
  ];
}

// Every glyph the ruins can draw (for the map clarity contract).
function ruinsGlyphs(config) {
  const settings = ruinsSettings(config);
  return settings ? { ...settings.symbols } : {};
}

module.exports = {
  ruinsSettings, planRuins, getRuinsPlan, hiddenFeatures, ruinsView, ruinCell, ruinFeatureAt,
  ruinsLegendEntries, ruinsGlyphs, ruinColorCode, COLOR_KEYS, TRACE_KEY,
};
