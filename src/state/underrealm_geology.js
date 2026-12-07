'use strict';

// Geological Underrealm floors (`underrealm.terrain.generator` "geology", E201): each floor is carved the way
// its rock layer forms caves instead of by cellular noise. Limestone (depths 1-3) holds karst: a trunk passage
// across the floor through the lift, tributaries joining it like a river's branches and breakdown chambers.
// Sandstone (4-6) holds a joint maze: two sets of joints opened in stretches, small rooms where they cross.
// Granite (7-8) holds fissures: a few long, nearly straight fractures with lenses along them. Basalt (9-10)
// holds lava tubes: wide sinuous tubes that split and rejoin, with collapse chambers and magma pools.
// The features are placed where they make sense (magma pools in chambers, rifts as short cracks, crystals along
// the walls, shrines in chambers away from the lift) and exactly as many of each as the caves generator would
// have placed: the economy reads only their counts, so the simulation is the same on either generator.
// Dwarven tunnels lead straight out of the lift chamber to the cave. Water (`underrealm.terrain.water`, E202) where
// the rock holds it: a river along the limestone's trunk passage (on the first floor under the surface river, falling
// in through a sinkhole) ending in a sump, pools in chambers, in the sandstone's joint crossings and the granite's
// lenses, hot springs beside the basalt's magma; deep water never cuts the floor, the river is walkable. Pure on
// (size, seed, depth, targets, start, the surface river's course) with its own PRNG; never `Math.random`.

const STRATA = [
  { toDepth: 3, kind: 'karst' },
  { toDepth: 6, kind: 'maze' },
  { toDepth: 8, kind: 'fissure' },
  { toDepth: Infinity, kind: 'tube' },
];

// Below this size a floor is too small for the shapes; the caller keeps the caves generator's floor.
const MIN_WIDTH = 40;
const MIN_HEIGHT = 16;

const STEPS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
// Types nobody walks through: the floor around them must stay in one piece.
const BLOCKING = new Set(['chasm', 'magma', 'pool', 'spring', 'sinkhole']);
// The water types a floor may hold.
const WATER_TYPES = ['stream', 'pool', 'spring', 'sinkhole'];

// The generator's own PRNG (mulberry32), seeded from the floor's seed and depth.
function createGeologyRng(seed, depth) {
  let t = ((Math.floor(Number(seed) || 1) * 2654435761 + depth * 7919 + 101) >>> 0) || 1;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// The cave kind of a depth's rock layer.
function geologyKind(depth) {
  return STRATA.find((stratum) => depth <= stratum.toDepth).kind;
}

// Generate one floor. targets = { chasm, magma, crystal, shrine } cell counts to place; start = the lift cell;
// options.guide = the surface river's course (upstream first) for the karst trunk to follow, options.water = false
// for a dry floor. Returns { types, kind, unplaced } (types a row-major array of type names), or null when the map is
// too small.
function generateGeologicalFloor(width, height, seed, depth, targets, start, options = {}) {
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return null;
  const rng = createGeologyRng(seed, depth);
  const rand = (low, high) => low + (high - low) * rng();
  const randInt = (low, high) => (high <= low ? low : Math.floor(rand(low, high + 1)));
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const shuffled = (list) => {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  const types = Array.from({ length: height }, () => new Array(width).fill('wall'));
  const inside = (x, y) => x >= 1 && y >= 1 && x < width - 1 && y < height - 1;
  const open = (x, y) => inside(x, y) && types[y][x] !== 'wall';
  const displayDistance = (a, b) => Math.hypot((a.x - b.x) / 2, a.y - b.y);

  // Display space: a cell is about twice as tall as wide, so horizontal distances count half.
  const carveDisc = (cx, cy, radius) => {
    const rx = Math.ceil(radius * 2) + 1;
    const ry = Math.ceil(radius) + 1;
    for (let y = Math.floor(cy) - ry; y <= Math.ceil(cy) + ry; y += 1) {
      for (let x = Math.floor(cx) - rx; x <= Math.ceil(cx) + rx; x += 1) {
        if (!inside(x, y)) continue;
        const dx = (x - cx) / 2;
        const dy = y - cy;
        if (dx * dx + dy * dy <= radius * radius && types[y][x] === 'wall') types[y][x] = 'cave';
      }
    }
  };

  // A wandering path from a point with a heading drawn towards a goal, carving as it goes.
  const wander = (from, goal, opts) => {
    let x = from.x;
    let y = from.y;
    let heading = Math.atan2(goal.y - y, (goal.x - x) / 2);
    const points = [];
    for (let step = 0; step < opts.maxSteps; step += 1) {
      const want = Math.atan2(goal.y - y, (goal.x - x) / 2);
      let diff = want - heading;
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;
      heading += diff * opts.pull + (rng() - 0.5) * opts.wiggle;
      x = Math.max(2, Math.min(width - 3, x + Math.cos(heading) * 2 * opts.step));
      y = Math.max(1.5, Math.min(height - 2.5, y + Math.sin(heading) * opts.step));
      points.push({ x, y });
      carveDisc(x, y, opts.radius(step));
      if (opts.stop && opts.stop(x, y, step)) break;
      if (Math.hypot((goal.x - x) / 2, goal.y - y) < 1) break;
    }
    return points;
  };

  // Value noise, smooth over `scale` cells; its lattice values drawn from the PRNG on first use.
  const lattice = new Map();
  const latticeValue = (ix, iy) => {
    const key = ix * 7349 + iy * 131;
    if (!lattice.has(key)) lattice.set(key, rng());
    return lattice.get(key);
  };
  const smoothNoise = (x, y, scale) => {
    const fx = x / scale;
    const fy = y / scale;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const ease = (t) => t * t * (3 - 2 * t);
    const tx = ease(fx - ix);
    const ty = ease(fy - iy);
    const a = latticeValue(ix, iy);
    const b = latticeValue(ix + 1, iy);
    const c = latticeValue(ix, iy + 1);
    const d = latticeValue(ix + 1, iy + 1);
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };

  const kind = geologyKind(depth);
  const chambers = [];
  const guide = kind === 'karst' && Array.isArray(options.guide) && options.guide.length >= 2 ? options.guide : null;
  let trunkPath = [];
  if (kind === 'karst') carveKarst();
  else if (kind === 'maze') carveMaze();
  else if (kind === 'fissure') carveFissures();
  else carveTubes();

  // Limestone: a trunk across the floor through the lift, tributaries, breakdown chambers along the trunk.
  function carveKarst() {
    const left = { x: randInt(3, 10), y: randInt(5, height - 6) };
    const right = { x: width - randInt(4, 11), y: randInt(5, height - 6) };
    const trunkRadius = (step) => 1.1 + 0.8 * smoothNoise(step, 3, 9);
    const trunkOpts = { maxSteps: 400, step: 0.8, pull: 0.12, wiggle: 0.9, radius: trunkRadius };
    let trunk;
    if (guide) {
      // The river passage under the surface river, from where it sinks to where it leaves, then a passage from
      // the lift down to it.
      trunk = [];
      let at = guide[0];
      carveDisc(at.x, at.y, 1.6);
      for (let g = 1; g < guide.length; g += 1) {
        trunk.push(...wander(at, guide[g], { maxSteps: 120, step: 0.8, pull: 0.35, wiggle: 0.6, radius: trunkRadius }));
        if (trunk.length) at = trunk[trunk.length - 1];
      }
      if (trunk.length === 0) trunk.push({ x: guide[0].x, y: guide[0].y });
      let near = trunk[0];
      for (const point of trunk) if (displayDistance(point, start) < displayDistance(near, start)) near = point;
      wander(start, near, { maxSteps: 300, step: 0.8, pull: 0.2, wiggle: 0.8, radius: () => rand(0.9, 1.3) });
    } else {
      trunk = [...wander(left, start, trunkOpts), ...wander(start, right, trunkOpts)];
    }
    trunkPath = trunk;
    const tributaries = 7 + depth * 2;
    for (let i = 0; i < tributaries; i += 1) {
      const from = { x: randInt(3, width - 4), y: randInt(2, height - 3) };
      let near = trunk[0];
      for (const point of trunk) if (displayDistance(point, from) < displayDistance(near, from)) near = point;
      wander(from, near, {
        maxSteps: 260,
        step: 0.7,
        pull: 0.08,
        wiggle: 1.1,
        radius: () => rand(0.55, 0.95),
        stop: (x, y, step) => step > 3 && types[Math.round(y)][Math.round(x)] !== 'wall'
          && Math.hypot((x - near.x) / 2, y - near.y) < 2,
      });
    }
    for (let i = 0; i < 4 && trunk.length > 20; i += 1) {
      const point = trunk[randInt(10, trunk.length - 10)];
      const radius = rand(2.5, 4.2);
      for (let k = 0; k < 4; k += 1) {
        carveDisc(point.x + rand(-2 * radius, 2 * radius) * 0.5, point.y + rand(-radius, radius) * 0.5, radius * rand(0.55, 0.9));
      }
      chambers.push({ x: point.x, y: point.y, r: radius });
    }
  }

  // Sandstone: rows and columns of joints opened in stretches inside an irregular patch of the rock, small rooms
  // where they cross (more of them on floors with more features to hold).
  function carveMaze() {
    const mask = (x, y) => smoothNoise(x / 2, y, 7) * 0.6 + smoothNoise(x / 2, y, 3) * 0.4 > 0.34
      || Math.hypot((x - start.x) / 2, y - start.y) < 8;
    const rows = [];
    for (let y = randInt(2, 4); y < height - 2; y += randInt(3, 5)) rows.push(y);
    const cols = [];
    for (let x = randInt(3, 7); x < width - 3; x += randInt(7, 12)) cols.push(x);
    const tilt = rand(-0.06, 0.06);
    for (const y0 of rows) {
      let x = 2;
      while (x < width - 3) {
        const length = randInt(6, 26);
        const openRun = rng() < 0.62;
        for (let k = 0; k < length && x < width - 3; k += 1, x += 1) {
          const y = Math.round(y0 + tilt * (x - width / 2) + Math.sin(x / 9 + y0) * 0.6);
          if (openRun && inside(x, y) && mask(x, y)) types[y][x] = 'cave';
        }
      }
    }
    for (const x0 of cols) {
      let y = 1;
      while (y < height - 2) {
        const length = randInt(3, 12);
        const openRun = rng() < 0.6;
        for (let k = 0; k < length && y < height - 2; k += 1, y += 1) {
          const x = Math.round(x0 - tilt * 4 * (y - height / 2) + Math.sin(y / 5 + x0) * 1.2);
          if (!openRun || !inside(x, y) || !mask(x, y)) continue;
          types[y][x] = 'cave';
          if (inside(x + 1, y)) types[y][x + 1] = 'cave';
        }
      }
    }
    const roomShare = Math.min(0.6, 0.16 + ((targets.magma || 0) + (targets.chasm || 0)) / 900);
    for (const y of rows) {
      for (const x of cols) {
        if (rng() >= roomShare || !mask(x, y)) continue;
        const radius = rand(1.6, 2.8);
        carveDisc(x, y, radius);
        chambers.push({ x, y, r: radius });
      }
    }
    carveDisc(start.x, start.y, 2.5);
  }

  // Granite: four to six long fractures, the first through the lift, two lens chambers along each.
  function carveFissures() {
    const count = randInt(4, 6);
    for (let i = 0; i < count; i += 1) {
      const angle = rand(-0.9, 0.9) + (i % 2 ? (Math.PI / 2) * rand(0.6, 1) : 0);
      const through = i === 0 ? start : { x: randInt(10, width - 10), y: randInt(5, height - 5) };
      const dx = Math.cos(angle) * 2;
      const dy = Math.sin(angle);
      const points = [];
      for (let t = -200; t <= 200; t += 0.5) {
        const x = through.x + dx * t + Math.sin(t / 7 + i) * 0.8;
        const y = through.y + dy * t + Math.sin(t / 5 + 2 * i) * 0.4;
        if (!inside(Math.round(x), Math.round(y))) continue;
        points.push({ x, y });
        carveDisc(x, y, rand(0.45, 0.75));
      }
      for (let k = 0; k < 2 && points.length >= 10; k += 1) {
        const point = points[randInt(5, points.length - 6)];
        const radius = rand(1.5, 2.8);
        for (let s = -2; s <= 2; s += 1) {
          carveDisc(point.x + dx * s * radius * 0.6, point.y + dy * s * radius * 0.6, radius * (1 - Math.abs(s) * 0.25));
        }
        chambers.push({ x: point.x, y: point.y, r: radius });
      }
    }
    carveDisc(start.x, start.y, 3);
  }

  // Basalt: two or three tubes across the floor (the first through the lift), branches that leave and rejoin
  // them, one collapse chamber each.
  function carveTubes() {
    const count = randInt(2, 3);
    for (let i = 0; i < count; i += 1) {
      const from = { x: randInt(3, 12), y: randInt(4, height - 5) };
      const to = { x: width - randInt(4, 12), y: randInt(4, height - 5) };
      const via = i === 0 ? start : { x: randInt(20, width - 20), y: randInt(6, height - 7) };
      const radius = (step) => 0.85 + 0.6 * smoothNoise(step + i * 50, 5, 11);
      const tubeOpts = { maxSteps: 400, step: 0.8, pull: 0.07, wiggle: 0.7, radius };
      const path = [...wander(from, via, tubeOpts), ...wander(via, to, tubeOpts)];
      if (path.length < 40) continue;
      for (let b = 0; b < 3; b += 1) {
        const index = randInt(5, path.length - 30);
        const a = path[index];
        const c = path[Math.min(path.length - 1, index + randInt(20, 60))];
        wander({ x: a.x, y: a.y + rand(-3, 3) }, c, { maxSteps: 200, step: 0.8, pull: 0.06, wiggle: 0.9, radius: () => rand(0.55, 0.8) });
      }
      const point = path[randInt(10, path.length - 10)];
      const chamberRadius = rand(2.6, 3.8);
      for (let s = 0; s < 4; s += 1) {
        carveDisc(point.x + rand(-chamberRadius, chamberRadius), point.y + rand(-chamberRadius, chamberRadius) * 0.4, chamberRadius * rand(0.6, 0.9));
      }
      chambers.push({ x: point.x, y: point.y, r: chamberRadius });
    }
  }

  // Roughen the walls a little: a rock cell with many open neighbours may open, an open cell almost alone closes.
  {
    const before = types.map((row) => row.slice());
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        let around = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && before[y + dy][x + dx] !== 'wall') around += 1;
        }
        if (before[y][x] === 'wall' && around >= 5 && rng() < 0.5) types[y][x] = 'cave';
        else if (before[y][x] !== 'wall' && around <= 1) types[y][x] = 'wall';
      }
    }
  }
  carveDisc(start.x, start.y, 2.2);

  // The open cells the lift reaches on foot (chasm and magma block the way).
  const reach = () => {
    const seen = new Uint8Array(width * height);
    const first = start.y * width + start.x;
    seen[first] = 1;
    const queue = [first];
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      const x = index % width;
      const y = (index - x) / width;
      for (const [dx, dy] of STEPS4) {
        const nx = x + dx;
        const ny = y + dy;
        const next = ny * width + nx;
        if (!open(nx, ny) || seen[next]) continue;
        const type = types[ny][nx];
        if (type === 'chasm' || type === 'magma') continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    return seen;
  };

  // Connect the larger pockets the lift cannot reach with short tunnels, drop the small ones.
  for (let pass = 0; pass < 30; pass += 1) {
    const seen = reach();
    let target = null;
    for (let y = 1; y < height - 1 && !target; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        if (types[y][x] !== 'wall' && !seen[y * width + x]) { target = { x, y }; break; }
      }
    }
    if (!target) break;
    const pocket = [target];
    const inPocket = new Set([target.y * width + target.x]);
    for (let head = 0; head < pocket.length; head += 1) {
      const cell = pocket[head];
      for (const [dx, dy] of STEPS4) {
        const nx = cell.x + dx;
        const ny = cell.y + dy;
        const key = ny * width + nx;
        if (open(nx, ny) && !inPocket.has(key)) { inPocket.add(key); pocket.push({ x: nx, y: ny }); }
      }
    }
    if (pocket.length < 12) {
      for (const cell of pocket) types[cell.y][cell.x] = 'wall';
      continue;
    }
    let best = null;
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        if (!seen[y * width + x]) continue;
        for (const cell of pocket) {
          const distance = Math.abs(cell.x - x) / 2 + Math.abs(cell.y - y);
          if (!best || distance < best.distance) best = { distance, from: cell, to: { x, y } };
        }
      }
    }
    if (!best) break;
    wander(best.from, best.to, { maxSteps: 300, step: 0.6, pull: 0.35, wiggle: 0.6, radius: () => 0.55 });
  }
  // Whatever the lift still cannot reach goes back to rock.
  const dropUnreached = () => {
    const seen = reach();
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const type = types[y][x];
        if (type !== 'wall' && type !== 'chasm' && type !== 'magma' && !seen[y * width + x]) types[y][x] = 'wall';
      }
    }
  };
  dropUnreached();

  const caveCells = [];
  const collectCave = () => {
    caveCells.length = 0;
    for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) if (types[y][x] === 'cave') caveCells.push({ x, y });
  };
  collectCave();
  const wallNeighbours = (cell) => {
    let count = 0;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && !open(cell.x + dx, cell.y + dy)) count += 1;
    }
    return count;
  };
  // Every open cell is reached from the lift (checked above, and kept by `alcove` and `placeCells`), so a
  // blocking cell cuts the floor only if its walkable neighbours lose touch with each other. Most cells settle it
  // on their ring of eight neighbours; the others search from one neighbour until the rest are found.
  const walkableAt = (x, y) => open(x, y) && !BLOCKING.has(types[y][x]);
  const RING = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
  const cutsFloor = (cell) => {
    const neighbours = STEPS4.filter(([dx, dy]) => walkableAt(cell.x + dx, cell.y + dy));
    if (neighbours.length <= 1) return false;
    const ring = RING.map(([dx, dy]) => walkableAt(cell.x + dx, cell.y + dy));
    if (ring.some((isOpen) => !isOpen)) {
      const firstClosed = ring.indexOf(false);
      const run = new Array(8).fill(-1);
      let runs = 0;
      for (let k = 1; k <= 8; k += 1) {
        const index = (firstClosed + k) % 8;
        if (!ring[index]) continue;
        const previous = (index + 7) % 8;
        run[index] = ring[previous] && run[previous] >= 0 ? run[previous] : runs++;
      }
      const runOf = (dx, dy) => run[RING.findIndex(([rx, ry]) => rx === dx && ry === dy)];
      const first = runOf(neighbours[0][0], neighbours[0][1]);
      if (neighbours.every(([dx, dy]) => runOf(dx, dy) === first)) return false;
    } else {
      return false;
    }
    const goals = new Set(neighbours.slice(1).map(([dx, dy]) => (cell.y + dy) * width + cell.x + dx));
    const from = (cell.y + neighbours[0][1]) * width + cell.x + neighbours[0][0];
    const seen = new Uint8Array(width * height);
    seen[from] = 1;
    seen[cell.y * width + cell.x] = 1;
    const queue = [from];
    for (let head = 0; head < queue.length && goals.size > 0; head += 1) {
      const index = queue[head];
      const x = index % width;
      const y = (index - x) / width;
      for (const [dx, dy] of STEPS4) {
        const next = (y + dy) * width + x + dx;
        if (seen[next] || !walkableAt(x + dx, y + dy)) continue;
        seen[next] = 1;
        goals.delete(next);
        queue.push(next);
      }
    }
    return goals.size > 0;
  };
  // Turn cave cells into a feature, up to `limit`, never next to the lift; blocking cells only where they cut
  // nothing off.
  const placeCells = (cells, type, limit) => {
    let placed = 0;
    for (const cell of cells) {
      if (placed >= limit) break;
      if (!open(cell.x, cell.y) || types[cell.y][cell.x] !== 'cave') continue;
      if (Math.abs(cell.x - start.x) / 2 + Math.abs(cell.y - start.y) < 4) continue;
      if (BLOCKING.has(type) && cutsFloor(cell)) continue;
      types[cell.y][cell.x] = type;
      placed += 1;
    }
    return placed;
  };
  // A cluster grown from a seed: the cave cells nearest it (display distance, a little jitter), a blob, not a line.
  const cluster = (seedCell, size, filter = () => true) => {
    const queue = [seedCell];
    const seen = new Set([seedCell.y * width + seedCell.x]);
    const found = [];
    for (let head = 0; head < queue.length && head < size * 12; head += 1) {
      const cell = queue[head];
      if (types[cell.y][cell.x] === 'cave' && filter(cell)) {
        found.push({ cell, d: ((cell.x - seedCell.x) / 2) ** 2 + (cell.y - seedCell.y) ** 2 + rng() * 0.8 });
      }
      for (const [dx, dy] of STEPS4) {
        const nx = cell.x + dx;
        const ny = cell.y + dy;
        const key = ny * width + nx;
        if (open(nx, ny) && !seen.has(key)) { seen.add(key); queue.push({ x: nx, y: ny }); }
      }
    }
    return found.sort((a, b) => a.d - b.d).slice(0, size).map((item) => item.cell);
  };
  // A side pocket off a passage (a small collapse) joined to it by a short tunnel.
  const alcove = (radius) => {
    for (let tries = 0; tries < 40 && caveCells.length > 0; tries += 1) {
      const cell = pick(caveCells);
      const dir = STEPS4[Math.floor(rng() * 4)];
      const cx = cell.x + dir[0] * (2 * radius + 2);
      const cy = cell.y + dir[1] * (radius + 1);
      if (cx < 3 || cy < 2 || cx > width - 4 || cy > height - 3) continue;
      if (types[Math.round(cy)][Math.round(cx)] !== 'wall') continue;
      carveDisc(cx, cy, radius);
      wander(cell, { x: cx, y: cy }, { maxSteps: 20, step: 0.6, pull: 0.6, wiggle: 0.2, radius: () => 0.6 });
      const pocket = { x: Math.round(cx), y: Math.round(cy) };
      dropUnreached();
      return types[pocket.y][pocket.x] === 'cave' ? pocket : null;
    }
    return null;
  };

  // Room for the features: a floor too small for them gains side pockets.
  {
    const need = 2.6 * ((targets.chasm || 0) + (targets.magma || 0) + (targets.crystal || 0) + (targets.shrine || 0));
    for (let tries = 0; caveCells.length < need && tries < 80; tries += 1) {
      const pocket = alcove(rand(2.2, 3.6));
      if (!pocket) continue;
      chambers.push({ x: pocket.x, y: pocket.y, r: 2.5 });
      collectCave();
    }
  }

  // Magma: pools in the chambers (a lake on the basalt floors), else in the widest cave.
  let magmaLeft = targets.magma || 0;
  const roomy = caveCells.filter((cell) => wallNeighbours(cell) === 0);
  for (let guard = 0; magmaLeft > 0 && guard < 400; guard += 1) {
    const room = chambers.length && rng() < 0.7 ? pick(chambers) : null;
    const seedCell = room ? { x: Math.round(room.x), y: Math.round(room.y) } : pick(roomy.length ? roomy : caveCells);
    if (!seedCell || !open(seedCell.x, seedCell.y)) continue;
    const size = Math.min(magmaLeft, kind === 'tube' ? randInt(8, 30) : randInt(3, 10));
    magmaLeft -= placeCells(cluster(seedCell, size, (cell) => wallNeighbours(cell) <= 2), 'magma', size);
  }
  for (let tries = 0; magmaLeft > 0 && tries < 25; tries += 1) {
    const pocket = alcove(rand(2, 3.2));
    if (!pocket) break;
    magmaLeft -= placeCells(cluster(pocket, Math.min(magmaLeft, randInt(4, 12))), 'magma', magmaLeft);
  }

  // Chasms: rifts, short cracks of a few cells along the cave's floor (longer in the granite).
  let chasmLeft = targets.chasm || 0;
  for (let guard = 0; chasmLeft > 0 && guard < 600 && caveCells.length > 0; guard += 1) {
    const room = chambers.length && rng() < 0.5 ? pick(chambers) : null;
    const from = room
      ? { x: Math.round(room.x + rand(-room.r, room.r)), y: Math.round(room.y + rand(-room.r, room.r) / 2) }
      : pick(caveCells);
    const length = Math.min(chasmLeft, randInt(2, kind === 'fissure' ? 9 : 6));
    const dir = rng() < 0.5 ? [1, 0] : [rng() < 0.5 ? 1 : -1, 1];
    const cells = [];
    for (let k = 0; k < length; k += 1) cells.push({ x: from.x + dir[0] * k, y: from.y + dir[1] * k });
    chasmLeft -= placeCells(cells, 'chasm', length);
  }
  for (let tries = 0; chasmLeft > 0 && tries < 25; tries += 1) {
    const pocket = alcove(rand(1.6, 2.6));
    if (!pocket) break;
    chasmLeft -= placeCells(cluster(pocket, Math.min(chasmLeft, randInt(3, 8))), 'chasm', chasmLeft);
  }

  // Crystals: geodes, clusters along the walls.
  let crystalLeft = targets.crystal || 0;
  const wallSide = caveCells.filter((cell) => wallNeighbours(cell) >= 3);
  for (let guard = 0; crystalLeft > 0 && guard < 600 && wallSide.length > 0; guard += 1) {
    const size = Math.min(crystalLeft, randInt(3, 8));
    crystalLeft -= placeCells(cluster(pick(wallSide), size, (cell) => wallNeighbours(cell) >= 2), 'crystal', size);
  }

  // Shrines: in the chambers first, spread apart, away from the lift.
  let shrineLeft = targets.shrine || 0;
  const shrineSpots = [
    ...shuffled(chambers.map((room) => ({ x: Math.round(room.x), y: Math.round(room.y) }))),
    ...shuffled(roomy),
    ...shuffled(caveCells),
  ].filter((cell) => Math.abs(cell.x - start.x) / 2 + Math.abs(cell.y - start.y) >= 6);
  const shrines = [];
  for (const spacing of [10, 5, 0]) {
    for (const cell of shrineSpots) {
      if (shrineLeft <= 0) break;
      if (shrines.some((other) => Math.abs(other.x - cell.x) / 2 + Math.abs(other.y - cell.y) < spacing)) continue;
      if (placeCells([cell], 'shrine', 1)) {
        shrineLeft -= 1;
        shrines.push(cell);
      }
    }
  }

  // Dwarven works: straight tunnels dug from the lift chamber in the four directions where they meet the cave.
  for (const [dx, dy] of STEPS4) {
    let x = start.x + dx * 3;
    let y = start.y + dy * 2;
    const dug = [];
    for (let k = 0; k < 18 && inside(x, y); k += 1, x += dx, y += dy) {
      if (types[y][x] !== 'wall') {
        if (k > 1) break;
        continue;
      }
      dug.push({ x, y });
    }
    if (dug.length > 0 && dug.length < 18 && inside(x, y) && types[y][x] !== 'wall') {
      for (const cell of dug) types[cell.y][cell.x] = 'corridor';
    }
  }

  if (options.water !== false) placeWater();

  // Water where the rock holds it, on cave cells only (never a feature, a tunnel or the lift chamber): the
  // limestone's river along the trunk passage with a sump where it ends (on the first floor under the surface river,
  // falling in through a sinkhole), pools in its chambers; pools where the sandstone's joints cross and in the
  // granite's lenses; hot springs beside the basalt's magma. Deep water (pools, springs, the sinkhole) never cuts
  // the floor; the river is shallow and walkable.
  function placeWater() {
    const openAround = (x, y) => {
      let count = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && open(x + dx, y + dy)) count += 1;
      return count;
    };
    const nearLift = (x, y) => Math.abs(x - start.x) / 2 + Math.abs(y - start.y) < 3.5;
    const wet = (x, y, type) => {
      if (!inside(x, y) || types[y][x] !== 'cave' || nearLift(x, y)) return;
      if (BLOCKING.has(type) && cutsFloor({ x, y })) return;
      types[y][x] = type;
    };
    const disc = (cx, cy, radius, type, interior = 0) => {
      for (let y = Math.floor(cy - radius - 1); y <= Math.ceil(cy + radius + 1); y += 1) {
        for (let x = Math.floor(cx - 2 * radius - 2); x <= Math.ceil(cx + 2 * radius + 2); x += 1) {
          const dx = (x - cx) / 2;
          const dy = y - cy;
          if (dx * dx + dy * dy <= radius * radius && inside(x, y) && openAround(x, y) >= interior) wet(x, y, type);
        }
      }
    };
    if (kind === 'karst') {
      for (const point of trunkPath) disc(point.x, point.y, guide ? 0.75 : 0.6, 'stream');
      const end = trunkPath[trunkPath.length - 1];
      if (end) disc(end.x, end.y, 1.6, 'pool', 3);
      if (guide) {
        const head = { x: Math.round(guide[0].x), y: Math.round(guide[0].y) };
        if (Math.abs(head.x - start.x) / 2 + Math.abs(head.y - start.y) >= 6) {
          disc(head.x, head.y, 0.9, 'pool');
          if (inside(head.x, head.y) && types[head.y][head.x] === 'pool') types[head.y][head.x] = 'sinkhole';
        }
      }
      for (const room of shuffled(chambers).slice(0, randInt(1, 3))) disc(room.x, room.y + room.r * 0.2, room.r * 0.45, 'pool', 7);
    } else if (kind === 'maze' || kind === 'fissure') {
      // A share of the chambers, at most one per 1,200 cells of the map.
      const share = kind === 'maze' ? 0.35 : 0.5;
      const most = Math.max(2, Math.round((width * height) / 1200));
      const wetRooms = shuffled(chambers).filter(() => rng() < share).slice(0, most);
      for (const room of wetRooms) disc(room.x, room.y, Math.max(kind === 'maze' ? 0.8 : 1, room.r * 0.45), 'pool', 6);
    } else {
      const magma = [];
      for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) if (types[y][x] === 'magma') magma.push({ x, y });
      const springs = [];
      for (let tries = 0; tries < 200 && springs.length < 3 && magma.length > 0; tries += 1) {
        const source = pick(magma);
        const angle = rng() * Math.PI * 2;
        const cx = Math.round(source.x + Math.cos(angle) * 8);
        const cy = Math.round(source.y + Math.sin(angle) * 4);
        if (!inside(cx, cy) || types[cy][cx] !== 'cave' || openAround(cx, cy) < 8) continue;
        if (springs.some((other) => Math.abs(other.x - cx) / 2 + Math.abs(other.y - cy) < 10)) continue;
        springs.push({ x: cx, y: cy });
        disc(cx, cy, 1.6, 'spring', 6);
      }
    }
  }

  return { types, kind, unplaced: { magma: magmaLeft, chasm: chasmLeft, crystal: crystalLeft, shrine: shrineLeft } };
}

// The surface river the first floor's river follows: of the surface's river stretches (8-connected river cells),
// the one whose two farthest cells lie farthest apart in display space (at least `minSpan`), from its higher end to
// its lower one by the surface elevation, sampled every `step` cells. Null when the surface has no such river.
function surfaceRiverCourse(surface, step = 5, minSpan = 12) {
  if (!surface || !Array.isArray(surface.types)) return null;
  const width = Number(surface.width) || (surface.types[0] || []).length;
  const height = Number(surface.height) || surface.types.length;
  const isRiver = (x, y) => x >= 0 && y >= 0 && x < width && y < height && surface.types[y] && surface.types[y][x] === 'river';
  const seen = new Uint8Array(width * height);
  let best = null;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isRiver(x, y) || seen[y * width + x]) continue;
      const cells = new Set([y * width + x]);
      const queue = [y * width + x];
      seen[y * width + x] = 1;
      for (let head = 0; head < queue.length; head += 1) {
        const cx = queue[head] % width;
        const cy = (queue[head] - cx) / width;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (!isRiver(nx, ny) || seen[ny * width + nx]) continue;
            seen[ny * width + nx] = 1;
            cells.add(ny * width + nx);
            queue.push(ny * width + nx);
          }
        }
      }
      if (cells.size < 8) continue;
      // The stretch's course: the walk between its two farthest cells.
      const walk = (from) => {
        const previous = new Map([[from, -1]]);
        const order = [from];
        for (let head = 0; head < order.length; head += 1) {
          const cx = order[head] % width;
          const cy = (order[head] - cx) / width;
          for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              const next = (cy + dy) * width + cx + dx;
              if ((dx || dy) && cells.has(next) && !previous.has(next) && cx + dx >= 0 && cx + dx < width) {
                previous.set(next, order[head]);
                order.push(next);
              }
            }
          }
        }
        return { last: order[order.length - 1], previous };
      };
      const far = walk(queue[0]).last;
      const { last, previous } = walk(far);
      const path = [];
      for (let k = last; k !== -1; k = previous.get(k)) path.push({ x: k % width, y: Math.floor(k / width) });
      const span = displaySpan(path[0], path[path.length - 1]);
      if (span >= minSpan && (!best || span > best.span)) best = { path, span };
    }
  }
  if (!best) return null;
  const elevation = surface.elevation && surface.elevation.length === width * height ? surface.elevation : null;
  const at = (point) => (elevation ? elevation[point.y * width + point.x] : 0);
  const path = at(best.path[0]) < at(best.path[best.path.length - 1]) ? best.path.slice().reverse() : best.path;
  const course = [];
  for (let k = 0; k < path.length; k += step) course.push(path[k]);
  if (course[course.length - 1] !== path[path.length - 1]) course.push(path[path.length - 1]);
  return course;
}

// Distance in display space (a cell is about twice as tall as wide).
function displaySpan(a, b) {
  return Math.hypot((a.x - b.x) / 2, a.y - b.y);
}

// Count the feature cells of a floor (the targets the geology floor must match).
function countFloorFeatures(types) {
  const counts = { chasm: 0, magma: 0, crystal: 0, shrine: 0 };
  for (const row of types) {
    for (const type of row) if (Object.prototype.hasOwnProperty.call(counts, type)) counts[type] += 1;
  }
  return counts;
}

module.exports = { generateGeologicalFloor, countFloorFeatures, geologyKind, surfaceRiverCourse, WATER_TYPES, MIN_WIDTH, MIN_HEIGHT };
