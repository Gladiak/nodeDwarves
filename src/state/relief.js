'use strict';

// Relief terrain generator (STRATEGY.md E80, the only surface generator since E215): every world draws an
// archetype from its seed (great range, twin ranges with a pass, lone massif, highland rim, broken hills,
// basin, canyon plateau, lakeland) plus, for a third of the worlds, a secondary range. Ranges are curved
// spines with one crest along their axis (summits and saddles along the way, so no closed rings), measured
// in display space (terminal cells are about twice as tall as wide). Rivers start on real slopes and follow
// the drainage down (priority-flood filling, D8 flow) to the border or a lake, joining each other instead
// of running in parallel and widening into reed marshes in flat hollows. A prevailing wind dries the lee
// of the ranges (rain shadow): steppe there, forests and floodplains where it is wet, marshes in wet
// hollows, berries at forest edges, rock faces on the steepest table edges. Pure on (width, height, seed,
// settings): its own seeded PRNG, never Math.random. Returns the terrain classes; terrain.js adds stone,
// minimum tile guarantees, walkability and the shared terrain fields.
//
// Varied worlds (`variety.enabled`, E205): the big shapes stand anywhere on the map and may run off its edge,
// no shape is drawn whole (a massif has two to four uneven arms, a basin and a highland rim wander and are cut by
// passes, cliffs come in separate faces, a canyon changes width and may branch, twin ranges differ in length and
// bearing), and four low-relief worlds join the draw: coast (a sea along one side), river valley (a broad valley
// with a great meandering river), foothills (a high range along one edge) and rolling plains. Off, the
// generator is the one of E80, byte for byte.

const ARCHETYPES = ['great_range', 'twin_ranges_pass', 'lone_massif', 'highland_rim', 'broken_hills', 'basin', 'canyon_plateau', 'lakeland'];
// The archetypes of varied worlds: the eight above and four low-relief worlds.
const VARIED_ARCHETYPES = [...ARCHETYPES, 'rolling_plains', 'river_valley', 'coast', 'foothills'];

const DEFAULTS = {
  aspect: 2,
  archetypeWeights: { great_range: 0.18, twin_ranges_pass: 0.16, lone_massif: 0.13, highland_rim: 0.13, broken_hills: 0.13, basin: 0.09, canyon_plateau: 0.09, lakeland: 0.09, rolling_plains: 0, river_valley: 0, coast: 0, foothills: 0 },
  // [mountain share, hill share] per archetype.
  shares: { great_range: [0.085, 0.15], twin_ranges_pass: [0.09, 0.15], lone_massif: [0.065, 0.15], highland_rim: [0.07, 0.2], broken_hills: [0.045, 0.2], basin: [0.09, 0.14], canyon_plateau: [0.06, 0.18], lakeland: [0.03, 0.14], rolling_plains: [0.012, 0.13], river_valley: [0.05, 0.14], coast: [0.045, 0.14], foothills: [0.06, 0.22] },
  secondaryRangeChance: 0.35,
  crest: { frequency: 0.12, octaves: 4, weight: 2 },
  lakeShare: 0.04,
  lakelandLakeShare: 0.08,
  marshShare: 0.04,
  lakelandMarshShare: 0.07,
  rivers: { min: 3, max: 5, minLength: 18, headSlope: 0.006, meander: 0.007 },
  scarpShare: { canyon_plateau: 0.03, highland_rim: 0.015 },
  climate: { windReach: 28, mountainDry: 0.09, hillDry: 0.02, lakeWet: 0.05, waterDecay: 12, base: 0.42, noise: 0.3 },
  biomes: { marsh: 0.74, fertileMoisture: 0.42, fertileDistance: 5, forest: 0.6, steppe: 0.3, groveMoisture: 0.5, food: 0.48, pasture: 0.46 },
  // Altitude zonation of the land cover (DEVELOPMENT.md open step 10, off until measured): a range dries only the land below its
  // crest (`shadowMargin`), cooler ground keeps more moisture (rising from `coolFrom` to `coolGain` at the tree
  // line), hills below the tree line wetter than the forest's moisture by `hillMargin` grow forest (the rest stay
  // open pasture), and above it no forest or steppe grows: open ground there is pasture (alpine meadow) and hills
  // stay open.
  zonation: { enabled: false, coolFrom: 0.16, treeline: 0.55, coolGain: 0.2, shadowMargin: 0.03, hillForest: true, hillMargin: 0 },
  // Massifs (E255, off until measured): the mountain and hill shares of `shares` (per archetype, as the base
  // `shares`; null keeps them) and the crest weight `crestWeight` in place of the base ones; a range's band bent by its own warp (`warp` display cells at
  // `warpFrequency`), its width changing along it between `width[0]` and `width[1]` times its own (at
  // `widthFrequency`), and ridged noise inside it (`ridges` at `ridgeFrequency`) raising spurs and cutting side
  // valleys, and its height rising and falling along it between `lift[0]` and `lift[1]` (at `liftFrequency`) into
  // summits and saddles (`liftContrast` sharpening the noise between them), so the mountains form massifs with ragged edges instead of even stripes. Long ranges are cut
  // by passes (one for every `passStep` spine points at most) into pieces set off sideways by up to `echelon`, and
  // `density` massifs per 10,000 display cells are added (a share `nearRange` beside a range, the rest anywhere):
  // a wandering core with a few spurs, drawn from a random stream of their own so the archetype's layout is kept.
  // The archetypes of `keepRelief` keep their own relief: no added massifs and the base crest weight (on the canyon
  // plateau the massifs' steep flanks would take the gorges' rock faces, and mountains follow the gorges' rims).
  // Higher summits flatten the normalized hollows, so lakes take hollows deeper than `poolDepth` (0.02 without
  // massifs); mountain patches smaller than `minMassif` cells become hills and holes that small inside a massif
  // become mountain, and lakes smaller than `minLake` cells are left dry. The tall summits also press every other
  // height down (the land's median from 0.25 to 0.10): once the classes, lakes and rivers are drawn the heights are
  // remapped so the foot of the mountains stands at `mountainElevation` again, as without massifs.
  massifs: {
    enabled: false, shares: null, crestWeight: 0.5, mountainElevation: 0.51, warp: 18, warpFrequency: 0.028, width: [0.4, 2], widthFrequency: 0.07, lift: [0.15, 1.6], liftFrequency: 0.06, liftContrast: 1.6,
    ridges: 0.8, ridgeFrequency: 0.09, poolDepth: 0.005, minMassif: 6, minLake: 4, passStep: 6, echelon: 16, density: 2.2, keepRelief: ['canyon_plateau'], nearRange: 0.65,
    core: [8, 20], coreWidth: [5, 8], coreLift: [0.45, 0.65], spurs: [2, 4], spurLength: [8, 18], spurWidth: [3, 5], spurLift: [0.3, 0.45],
  },
  // Woods (E255, off until measured): moisture from regional rain (`regional`, a field at `regionalFrequency`, so
  // whole valleys are wooded or open), a weaker pull of the water (`water`, 0.5 without woods) and the windward
  // flanks of the ranges wetter (`windward` for every mountain cell downwind within `windwardReach`, up to
  // `windwardMax`), with its own `base` moisture and the rain shadow scaled by `shadow`; montane forest on the hills
  // comes from `zonation`.
  woods: { enabled: false, regional: 0.3, regionalFrequency: 0.016, water: 0.3, base: 0.41, shadow: 0.5, windward: 0.04, windwardReach: 16, windwardMax: 0.2 },
  // Large worlds (E267, off until measured): on a world larger than `baselineWidth` x `baselineHeight` cells the
  // features drawn by number grow with its area (the rivers traced), so its land is as well watered as the baseline
  // world's instead of the same rivers spread over more land; a world no larger is drawn exactly as before.
  density: { enabled: false, baselineWidth: 188, baselineHeight: 58 },
  // Varied worlds (E205, off until measured): the coast's sea as a share of the map's breadth across the shore
  // ([min, max]), the inland lake share of a coast world, and the noise level below which a cliff cell is left out
  // (so the steepest band breaks into separate faces). `sea` is the coast's sea as salt water (FISHING.md 5.1, off
  // until measured; applied by `src/state/sea.js` after the generator, which draws the same world either way).
  variety: {
    enabled: false, seaShare: [0.1, 0.2], coastLakeShare: 0.02, cliffGap: -0.05,
    sea: { terrain: false, estuaryReach: 3, depthPerStep: 0.5, maxDepth: 30, wadeDepth: 1, wadeDelay: 2, midDepth: 6 },
  },
};

// Merge `display.terrain.relief` over the defaults.
function normalizeReliefSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const merge = (base, extra) => {
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return extra === undefined ? base : extra;
    const out = { ...base };
    for (const [key, value] of Object.entries(extra)) out[key] = base && typeof base[key] === 'object' && !Array.isArray(base[key]) ? merge(base[key], value) : value;
    return out;
  };
  return merge(DEFAULTS, source);
}

// How many times the baseline world's area this world covers (`density`), never below 1.
function areaScale(settings, W, H) {
  const density = settings.density || {};
  if (density.enabled !== true) return 1;
  const base = Math.max(0, Number(density.baselineWidth || 0)) * Math.max(0, Number(density.baselineHeight || 0));
  return base > 0 ? Math.max(1, (W * H) / base) : 1;
}

// Small seeded PRNG.
function rng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// 2D gradient (Perlin) noise in about [-1, 1].
function gradNoise(seed) {
  const hash = (x, y) => {
    let h = (seed >>> 0) ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
  };
  const grad = (x, y, dx, dy) => { const a = (hash(x, y) / 4294967296) * Math.PI * 2; return Math.cos(a) * dx + Math.sin(a) * dy; };
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y) => {
    const x0 = Math.floor(x); const y0 = Math.floor(y); const fx = x - x0; const fy = y - y0;
    const u = fade(fx); const v = fade(fy);
    const a = grad(x0, y0, fx, fy) + u * (grad(x0 + 1, y0, fx - 1, fy) - grad(x0, y0, fx, fy));
    const b = grad(x0, y0 + 1, fx, fy - 1) + u * (grad(x0 + 1, y0 + 1, fx - 1, fy - 1) - grad(x0, y0 + 1, fx, fy - 1));
    return (a + v * (b - a)) * 1.41;
  };
}

// Fractal sum of a noise function.
function fbm(noise, x, y, octaves, gain = 0.5, lacunarity = 2.05) {
  let sum = 0; let amp = 1; let freq = 1; let max = 0;
  for (let i = 0; i < octaves; i += 1) { sum += noise(x * freq, y * freq) * amp; max += amp; amp *= gain; freq *= lacunarity; }
  return sum / max;
}

// Distance to a polyline and the arc length of the nearest point along it.
function nearestOnPolyline(px, py, pts) {
  let best = Infinity; let along = 0; let run = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [ax, ay] = pts[i]; const [bx, by] = pts[i + 1];
    const dx = bx - ax; const dy = by - ay; const l2 = dx * dx + dy * dy || 1; const len = Math.sqrt(l2);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best) { best = d; along = run + t * len; }
    run += len;
  }
  return [best, along];
}

// A wandering spine from a start point along an angle.
function spine(r, sx, sy, angle, length, wander, steps = 24) {
  const pts = [[sx, sy]]; let a = angle; const step = length / steps;
  for (let i = 0; i < steps; i += 1) { a += (r() - 0.5) * wander; const [x, y] = pts[pts.length - 1]; pts.push([x + Math.cos(a) * step, y + Math.sin(a) * step]); }
  return pts;
}

// Ranges and extra relief features of an archetype, in display space (W x H * aspect).
function layout(kind, r, W, H, settings) {
  const D = H * settings.aspect; const ranges = [];
  const extra = { plateau: null, basin: null, canyon: null, pits: null, table: null, pass: null };
  const angle = r() * Math.PI; const cx = W * (0.3 + 0.4 * r()); const cy = D * (0.3 + 0.4 * r());
  const across = (a, len) => [cx - (Math.cos(a) * len) / 2, cy - (Math.sin(a) * len) / 2];
  const addSpurs = (main, count, width, lift) => {
    for (let i = 0; i < count; i += 1) {
      const p = main.pts[2 + Math.floor(r() * (main.pts.length - 4))]; const side = r() < 0.5 ? -1 : 1;
      ranges.push({ pts: spine(r, p[0], p[1], main.angle + side * (0.9 + r() * 0.7), 18 + r() * 26, 0.6, 8), width, lift });
    }
  };
  if (kind === 'great_range') {
    const len = Math.hypot(W, D) * (0.8 + 0.3 * r()); const [sx, sy] = across(angle, len);
    const main = { pts: spine(r, sx, sy, angle, len, 0.35), width: 9 + 4 * r(), lift: 0.62, angle };
    ranges.push(main); addSpurs(main, 3 + Math.floor(r() * 3), 4.5, 0.32);
  } else if (kind === 'twin_ranges_pass') {
    const len = Math.hypot(W, D) * 0.75; const off = 16 + 10 * r(); const nx = -Math.sin(angle) * off; const ny = Math.cos(angle) * off;
    for (const s of [-1, 1]) {
      const [sx, sy] = across(angle, len);
      const main = { pts: spine(r, sx + s * nx, sy + s * ny, angle, len, 0.3), width: 7 + 3 * r(), lift: 0.55, angle };
      ranges.push(main); addSpurs(main, 2, 4, 0.28);
    }
    extra.pass = { t: 0.35 + 0.3 * r() };
  } else if (kind === 'lone_massif') {
    const arms = 4 + Math.floor(r() * 3);
    for (let i = 0; i < arms; i += 1) {
      const a = angle + (i / arms) * Math.PI * 2 + (r() - 0.5) * 0.7;
      ranges.push({ pts: spine(r, cx, cy, a, 24 + 22 * r(), 0.45, 10), width: 4.5 + 2 * r(), lift: 0.48 + 0.1 * r() });
    }
    ranges.push({ pts: [[cx, cy], [cx + 1, cy + 1]], width: 5, lift: 0.75 });
  } else if (kind === 'highland_rim') {
    const corner = [[0, 0], [W, 0], [0, D], [W, D]][Math.floor(r() * 4)];
    extra.plateau = { x: corner[0], y: corner[1], radius: Math.hypot(W, D) * (0.38 + 0.12 * r()) };
    const a0 = Math.atan2(cy - corner[1], cx - corner[0]); const rad = extra.plateau.radius;
    const arc = [];
    for (let i = 0; i <= 16; i += 1) { const a = a0 - 1.1 + (2.2 * i) / 16; arc.push([corner[0] + Math.cos(a) * rad, corner[1] + Math.sin(a) * rad]); }
    ranges.push({ pts: arc, width: 6, lift: 0.4 });
  } else if (kind === 'broken_hills') {
    for (let i = 0; i < 9; i += 1) ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI * 2, 14 + 22 * r(), 0.8, 8), width: 4 + 3 * r(), lift: 0.3 + 0.25 * r() });
  } else if (kind === 'canyon_plateau') {
    const len = Math.hypot(W, D) * 1.1; const [sx, sy] = across(angle, len);
    extra.canyon = spine(r, sx, sy, angle, len, 0.5, 30);
    extra.table = { nx: Math.cos(angle + Math.PI / 2), ny: Math.sin(angle + Math.PI / 2), off: (r() - 0.5) * 30 };
    for (let i = 0; i < 3; i += 1) ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI, 8 + 8 * r(), 0.3, 4), width: 4, lift: 0.3 });
  } else if (kind === 'lakeland') {
    extra.pits = [];
    for (let i = 0; i < 14; i += 1) extra.pits.push([W * r(), D * r(), 4 + 7 * r()]);
    for (let i = 0; i < 4; i += 1) ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI * 2, 18 + 20 * r(), 0.7, 8), width: 4 + 2 * r(), lift: 0.28 + 0.15 * r() });
  } else {
    // basin: a horseshoe of ranges around a lowland with a lake, open towards one side
    const rad = Math.min(W, D) * (0.42 + 0.1 * r()); const open = r() * Math.PI * 2; const arc = [];
    for (let i = 0; i <= 26; i += 1) { const a = open + 1.1 + (Math.PI * 2 - 2.2) * (i / 26); arc.push([W / 2 + Math.cos(a) * rad * 1.3, D / 2 + Math.sin(a) * rad]); }
    const main = { pts: arc, width: 8 + 3 * r(), lift: 0.6, angle: open };
    ranges.push(main); addSpurs(main, 3, 4, 0.3);
    extra.basin = { x: W / 2, y: D / 2, radius: rad * 0.55 };
  }
  if (kind !== 'broken_hills' && r() < settings.secondaryRangeChance) {
    ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI * 2, 26 + 24 * r(), 0.5, 10), width: 5 + 2 * r(), lift: 0.32 + 0.12 * r() });
  }
  return { ranges, extra };
}

// Ranges and extra relief features of an archetype on a varied world (`variety.enabled`), in display space: the
// shapes stand anywhere (partly off the map), none is drawn whole, and the four low-relief worlds have their own.
function layoutVaried(kind, r, W, H, settings) {
  const D = H * settings.aspect; const ranges = [];
  const extra = { plateau: null, basin: null, canyons: null, pits: null, table: null, pass: null, sea: null, valley: null };
  const angle = r() * Math.PI; const cx = W * (0.12 + 0.76 * r()); const cy = D * (0.12 + 0.76 * r());
  const across = (a, len, ox = cx, oy = cy) => [ox - (Math.cos(a) * len) / 2, oy - (Math.sin(a) * len) / 2];
  const addSpurs = (main, count, width, lift, side0 = 0) => {
    for (let i = 0; i < count; i += 1) {
      const p = main.pts[2 + Math.floor(r() * (main.pts.length - 4))]; const side = side0 || (r() < 0.5 ? -1 : 1);
      ranges.push({ pts: spine(r, p[0], p[1], main.angle + side * (0.9 + r() * 0.7), 14 + r() * 30, 0.7, 8), width: width * (0.7 + 0.6 * r()), lift: lift * (0.7 + 0.6 * r()) });
    }
  };
  // An arc whose radius wanders, so it is never a drawn circle.
  const arcPts = (ox, oy, rx, ry, a0, span, steps, wob) => {
    const pts = []; let k = 1;
    for (let i = 0; i <= steps; i += 1) { k = Math.max(0.78, Math.min(1.22, k + (r() - 0.5) * wob)); const a = a0 + (span * i) / steps; pts.push([ox + Math.cos(a) * rx * k, oy + Math.sin(a) * ry * k]); }
    return pts;
  };
  // A range cut by gaps (passes) into pieces.
  const broken = (pts, width, lift, gaps, angleOf) => {
    const cut = new Set();
    for (let g = 0; g < gaps; g += 1) { const at = 3 + Math.floor(r() * (pts.length - 7)); const len = 1 + Math.floor(r() * 3); for (let j = 0; j < len; j += 1) cut.add(at + j); }
    let cur = []; const pieces = [];
    for (let i = 0; i < pts.length; i += 1) { if (cut.has(i)) { if (cur.length >= 2) pieces.push(cur); cur = []; } else cur.push(pts[i]); }
    if (cur.length >= 2) pieces.push(cur);
    for (const p of pieces) ranges.push({ pts: p, width: width * (0.75 + 0.5 * r()), lift: lift * (0.8 + 0.4 * r()), angle: angleOf });
    return pieces;
  };
  if (kind === 'great_range') {
    const len = Math.hypot(W, D) * (0.8 + 0.3 * r()); const [sx, sy] = across(angle, len);
    const main = { pts: spine(r, sx, sy, angle, len, 0.35), width: 9 + 4 * r(), lift: 0.62, angle };
    ranges.push(main); addSpurs(main, 3 + Math.floor(r() * 3), 4.5, 0.32);
  } else if (kind === 'twin_ranges_pass') {
    // Two ranges of their own length and bearing: they close in, draw apart or overlap only in part.
    for (const s of [-1, 1]) {
      const len = Math.hypot(W, D) * (0.45 + 0.4 * r()); const a = angle + (r() - 0.5) * 0.5; const off = 12 + 18 * r();
      const ox = cx - Math.sin(angle) * off * s + (r() - 0.5) * 40; const oy = cy + Math.cos(angle) * off * s;
      const [sx, sy] = across(a, len, ox, oy);
      const main = { pts: spine(r, sx, sy, a, len, 0.4), width: 6 + 4 * r(), lift: 0.45 + 0.15 * r(), angle: a };
      ranges.push(main); addSpurs(main, 1 + Math.floor(r() * 3), 4, 0.28);
    }
    extra.pass = { t: 0.25 + 0.5 * r() };
  } else if (kind === 'lone_massif') {
    // An elongated core with two to four uneven arms: one long ridge, the others short spurs.
    const core = spine(r, cx, cy, angle, 8 + 8 * r(), 0.4, 4);
    ranges.push({ pts: core, width: 5 + 2 * r(), lift: 0.72 });
    const arms = 2 + Math.floor(r() * 3);
    for (let i = 0; i < arms; i += 1) {
      const a = angle + (i / arms) * Math.PI * 2 + (r() - 0.5) * 1.4; const from = core[Math.floor(r() * core.length)];
      const len = i === 0 ? 40 + 30 * r() : 12 + 22 * r();
      ranges.push({ pts: spine(r, from[0], from[1], a, len, 0.9, 10), width: 3.5 + 3.5 * r(), lift: 0.4 + 0.18 * r() });
    }
  } else if (kind === 'highland_rim') {
    // A plateau on a corner or along an edge, its rim wandering and cut by passes.
    const anchors = [[0, 0], [W, 0], [0, D], [W, D], [W / 2, -D * 0.25], [W / 2, D * 1.25], [-W * 0.2, D / 2], [W * 1.2, D / 2]];
    const corner = anchors[Math.floor(r() * anchors.length)];
    extra.plateau = { x: corner[0], y: corner[1], radius: Math.hypot(W, D) * (0.3 + 0.18 * r()) };
    const a0 = Math.atan2(D / 2 - corner[1], W / 2 - corner[0]); const rad = extra.plateau.radius; const span = 1.6 + 1.2 * r();
    broken(arcPts(corner[0], corner[1], rad, rad, a0 - span / 2, span, 22, 0.14), 4 + 3 * r(), 0.38, 1 + Math.floor(r() * 2), a0);
  } else if (kind === 'broken_hills') {
    for (let i = 0; i < 9; i += 1) ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI * 2, 14 + 22 * r(), 0.8, 8), width: 4 + 3 * r(), lift: 0.3 + 0.25 * r() });
  } else if (kind === 'canyon_plateau') {
    // A winding gorge of changing width, sometimes with a side gorge, on a tilted table.
    const len = Math.hypot(W, D) * 1.1; const [sx, sy] = across(angle, len);
    const main = spine(r, sx, sy, angle, len, 0.9, 30);
    extra.canyons = [{ pts: main, width: 2 + 1.4 * r(), depth: 0.34 }];
    if (r() < 0.6) {
      const p = main[8 + Math.floor(r() * 14)]; const side = r() < 0.5 ? -1 : 1;
      extra.canyons.push({ pts: spine(r, p[0], p[1], angle + side * (0.6 + 0.6 * r()), 25 + 30 * r(), 0.8, 12), width: 1.4 + r(), depth: 0.24 });
    }
    extra.table = { nx: Math.cos(angle + Math.PI / 2), ny: Math.sin(angle + Math.PI / 2), off: (r() - 0.5) * 30 };
    for (let i = 0; i < 3; i += 1) ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI, 8 + 8 * r(), 0.3, 4), width: 4, lift: 0.3 });
  } else if (kind === 'lakeland') {
    extra.pits = [];
    for (let i = 0; i < 14; i += 1) extra.pits.push([W * r(), D * r(), 4 + 7 * r()]);
    for (let i = 0; i < 4; i += 1) ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI * 2, 18 + 20 * r(), 0.7, 8), width: 4 + 2 * r(), lift: 0.28 + 0.15 * r() });
  } else if (kind === 'basin') {
    // A wide hollow anywhere on the map, its rim uneven, open on a broad side and cut by passes.
    const rad = Math.min(W, D) * (0.45 + 0.2 * r()); const open = r() * Math.PI * 2; const ratio = 1.1 + 0.5 * r(); const span = Math.PI * 2 - (1.6 + 1.2 * r());
    const pieces = broken(arcPts(cx, cy, rad * ratio, rad, open + (Math.PI * 2 - span) / 2, span, 26, 0.16), 7 + 3 * r(), 0.55, 1 + Math.floor(r() * 2), open);
    if (pieces[0]) addSpurs({ pts: pieces[0].length >= 6 ? pieces[0] : pieces[pieces.length - 1], angle: open }, 2, 4, 0.3);
    extra.basin = { x: cx, y: cy, radius: rad * 0.55 };
  } else if (kind === 'rolling_plains') {
    // Open rolling country: low swells and a few rock knolls, no range.
    for (let i = 0; i < 6; i += 1) ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI * 2, 16 + 26 * r(), 0.9, 8), width: 6 + 4 * r(), lift: 0.12 + 0.1 * r() });
  } else if (kind === 'river_valley') {
    // A broad valley across the map with a great meandering river; its sides rise to ranges near the edges.
    const len = Math.hypot(W, D) * 1.3; const [sx, sy] = across(angle, len);
    const axis = spine(r, sx, sy, angle, len, 0.25, 20);
    const nx = -Math.sin(angle); const ny = Math.cos(angle); const amp = 3 + 4 * r(); const wave = 22 + 14 * r(); const phase = r() * 6.28;
    const course = []; let run = 0;
    for (let k = 0; k < axis.length - 1; k += 1) {
      const [ax, ay] = axis[k]; const [bx, by] = axis[k + 1]; const seg = Math.hypot(bx - ax, by - ay);
      for (let s = 0; s < 6; s += 1) { const t = s / 6; const along = run + seg * t; const o = amp * Math.sin(along / wave * 6.28 + phase) * (0.6 + 0.4 * Math.sin(along / 57)); course.push([ax + (bx - ax) * t + nx * o, ay + (by - ay) * t + ny * o]); }
      run += seg;
    }
    extra.valley = { pts: axis, width: 20 + 12 * r(), course };
    for (const s of [-1, 1]) {
      const off = 34 + 14 * r(); const a = angle + (r() - 0.5) * 0.3;
      const [qx, qy] = across(a, len * 0.8, cx + nx * off * s, cy + ny * off * s);
      const main = { pts: spine(r, qx, qy, a, len * (0.5 + 0.3 * r()), 0.35), width: 8 + 5 * r(), lift: 0.4 + 0.15 * r(), angle: a };
      ranges.push(main); addSpurs(main, 2, 4, 0.25);
    }
  } else if (kind === 'coast') {
    // A sea or great lake along one side, with bays and islands; the land rises inland.
    const a = r() * Math.PI * 2; const sx = Math.cos(a); const sy = Math.sin(a);
    const proj = [[0, 0], [W, 0], [0, D], [W, D]].map(([x, y]) => x * sx + y * sy);
    const pmin = Math.min(...proj); const pmax = Math.max(...proj);
    const [seaMin, seaMax] = settings.variety.seaShare;
    extra.sea = { nx: sx, ny: sy, coast: pmax - (seaMin + (seaMax - seaMin) * r()) * (pmax - pmin) };
    const inland = pmin + (0.15 + 0.2 * r()) * (pmax - pmin); const ra = a + Math.PI / 2;
    const ox = W / 2 + sx * (inland - (W / 2) * sx - (D / 2) * sy); const oy = D / 2 + sy * (inland - (W / 2) * sx - (D / 2) * sy);
    const len = Math.hypot(W, D) * (0.5 + 0.4 * r()); const [qx, qy] = across(ra, len, ox, oy);
    const main = { pts: spine(r, qx, qy, ra, len, 0.4), width: 7 + 4 * r(), lift: 0.45 + 0.15 * r(), angle: ra };
    ranges.push(main); addSpurs(main, 2 + Math.floor(r() * 2), 4, 0.28);
  } else {
    // foothills: a high range along one edge, mostly beyond the map, its spurs and foothills reaching in.
    const edge = Math.floor(r() * 4); const horizontal = edge < 2; const t = (r() - 0.5) * 12;
    const along = horizontal ? W : D; const fixed = [-4 + t, D + 4 + t, -4 + t, W + 4 + t][edge];
    const a = horizontal ? 0 : Math.PI / 2; const inward = [Math.PI / 2, -Math.PI / 2, 0, Math.PI][edge];
    const start = horizontal ? [-along * 0.15, fixed] : [fixed, -along * 0.15];
    const main = { pts: spine(r, start[0], start[1], a, along * 1.3, 0.25), width: 13 + 5 * r(), lift: 0.7, angle: a };
    ranges.push(main);
    const spurs = 4 + Math.floor(r() * 3);
    for (let i = 0; i < spurs; i += 1) {
      const p = main.pts[3 + Math.floor(r() * (main.pts.length - 6))];
      ranges.push({ pts: spine(r, p[0], p[1], inward + (r() - 0.5) * 0.9, 18 + 30 * r(), 0.7, 8), width: 4 + 3 * r(), lift: 0.28 + 0.15 * r() });
    }
  }
  if (kind !== 'broken_hills' && kind !== 'rolling_plains' && r() < settings.secondaryRangeChance) {
    ranges.push({ pts: spine(r, W * r(), D * r(), r() * Math.PI * 2, 26 + 24 * r(), 0.5, 10), width: 5 + 2 * r(), lift: 0.32 + 0.12 * r() });
  }
  return { ranges, extra };
}

// The 8-connected patches of cells for which `inside(i)` holds, as lists of indices.
function patches(W, H, inside) {
  const seen = new Uint8Array(W * H); const out = [];
  for (let i = 0; i < W * H; i += 1) {
    if (seen[i] || !inside(i)) continue;
    const patch = [i]; seen[i] = 1;
    for (let k = 0; k < patch.length; k += 1) {
      const cx = patch[k] % W; const cy = (patch[k] / W) | 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = cx + dx; const ny = cy + dy; const j = ny * W + nx;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen[j] || !inside(j)) continue;
        seen[j] = 1; patch.push(j);
      }
    }
    out.push(patch);
  }
  return out;
}

// Massifs (`massifs.enabled`): long ranges cut by passes into pieces set off en echelon, and compact massifs (a core
// and its spurs) beside the ranges or anywhere, from a random stream of their own; the layout's ranges are kept.
// Massifs: a monotone remap of the heights (in place) that puts the foot of the mountains, the 5th percentile of the
// mountain cells' heights, at `foot`, the lowest cell staying at 0 and the highest at 1; returns the remap. A few tall
// peaks would otherwise press every other height down, and the climate, the zonation and every later reader of the
// heights (the altitude belts, the map layers) were tuned on the heights of the ranges without massifs.
function remapHeights(elev, types, W, H, foot) {
  const heights = [];
  for (let i = 0; i < W * H; i += 1) if (types[(i / W) | 0][i % W] === 'mountain') heights.push(elev[i]);
  if (!heights.length || !(foot > 0 && foot < 1)) return (v) => v;
  heights.sort((a, b) => a - b);
  let lo = Infinity; let hi = -Infinity;
  for (const v of elev) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const at = heights[Math.floor(0.05 * (heights.length - 1))];
  if (!(at > lo && at < hi)) return (v) => v;
  const remap = (v) => (v <= at ? foot * (v - lo) / (at - lo) : foot + (1 - foot) * (v - at) / (hi - at));
  for (let i = 0; i < elev.length; i += 1) elev[i] = remap(elev[i]);
  return remap;
}

function addMassifs(ranges, W, H, settings, seed, kind) {
  const ms = settings.massifs; const D = H * settings.aspect; const q = rng(seed * 104729 + 7);
  const span = ([a, b]) => a + (b - a) * q();
  const out = [];
  for (const g of ranges) {
    if (!(ms.passStep > 0) || g.pts.length < 2 * ms.passStep) { out.push(g); continue; }
    const gaps = 1 + Math.floor(q() * Math.floor(g.pts.length / ms.passStep));
    const cut = new Set();
    for (let k = 0; k < gaps; k += 1) { const at = 2 + Math.floor(q() * (g.pts.length - 5)); const len = 1 + Math.floor(q() * 2); for (let j = 0; j < len; j += 1) cut.add(at + j); }
    let cur = []; const pieces = [];
    for (let i = 0; i < g.pts.length; i += 1) { if (cut.has(i)) { if (cur.length >= 2) pieces.push(cur); cur = []; } else cur.push(g.pts[i]); }
    if (cur.length >= 2) pieces.push(cur);
    for (const piece of pieces) {
      const [ax, ay] = piece[0]; const [bx, by] = piece[piece.length - 1]; const len = Math.hypot(bx - ax, by - ay) || 1;
      const off = (q() - 0.5) * 2 * ms.echelon; const nx = -(by - ay) / len; const ny = (bx - ax) / len;
      out.push({ ...g, pts: piece.map(([x, y]) => [x + nx * off, y + ny * off]), width: g.width * (0.8 + 0.4 * q()), lift: g.lift * (0.85 + 0.3 * q()) });
    }
  }
  const count = (ms.keepRelief || []).includes(kind) ? 0 : Math.round((ms.density * W * D) / 10000);
  const anchors = out.filter((g) => g.lift >= 0.3);
  for (let k = 0; k < count; k += 1) {
    let cx = W * q(); let cy = D * q();
    if (anchors.length && q() < ms.nearRange) {
      const g = anchors[Math.floor(q() * anchors.length)]; const p = g.pts[Math.floor(q() * g.pts.length)];
      const a = q() * Math.PI * 2; const dist = g.width * (1.2 + 1.6 * q());
      cx = p[0] + Math.cos(a) * dist; cy = p[1] + Math.sin(a) * dist;
    }
    const core = spine(q, cx, cy, q() * Math.PI * 2, span(ms.core), 1.0, 5);
    out.push({ pts: core, width: span(ms.coreWidth), lift: span(ms.coreLift) });
    const spurs = Math.round(span(ms.spurs));
    for (let i = 0; i < spurs; i += 1) {
      const from = core[Math.floor(q() * core.length)];
      out.push({ pts: spine(q, from[0], from[1], q() * Math.PI * 2, span(ms.spurLength), 0.9, 5), width: span(ms.spurWidth), lift: span(ms.spurLift) });
    }
  }
  return out;
}

// Priority-flood depression filling and D8 flow directions and accumulation.
function flow(elev, W, H) {
  const filled = elev.slice(); const done = new Uint8Array(W * H); const heap = [];
  const push = (i, v) => { heap.push([v, i]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] < heap[k][0] || (heap[p][0] === heap[k][0] && heap[p][1] <= heap[k][1])) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
  const less = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const pop = () => {
    const top = heap[0]; const last = heap.pop();
    if (heap.length) {
      heap[0] = last; let k = 0;
      for (;;) { const l = 2 * k + 1; const rr = l + 1; let m = k; if (l < heap.length && less(heap[l], heap[m])) m = l; if (rr < heap.length && less(heap[rr], heap[m])) m = rr; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; }
    }
    return top;
  };
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { done[y * W + x] = 1; push(y * W + x, filled[y * W + x]); }
  const order = [];
  while (heap.length) {
    const [v, i] = pop(); order.push(i); const x = i % W; const y = (i / W) | 0;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx; const ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx; if (done[j]) continue; done[j] = 1; filled[j] = Math.max(filled[j], v + 1e-5); push(j, filled[j]);
    }
  }
  const acc = new Float32Array(W * H).fill(1); const down = new Int32Array(W * H).fill(-1);
  for (let i = 0; i < W * H; i += 1) {
    const x = i % W; const y = (i / W) | 0; let best = filled[i]; let bj = -1;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx; const ny = y + dy; if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx; if (filled[j] < best) { best = filled[j]; bj = j; }
    }
    down[i] = bj;
  }
  for (let k = order.length - 1; k >= 0; k -= 1) { const i = order[k]; if (down[i] >= 0) acc[down[i]] += acc[i]; }
  return { filled, acc, down };
}

// The relief map of one world.
// Returns { types (2D), baseTypes (2D), elevation (Float32Array), heights (2D), waterDistance (2D), archetype, wind, rivers }.
function generateRelief(width, height, seed, rawSettings) {
  const settings = normalizeReliefSettings(rawSettings);
  const W = width; const H = height; const A = settings.aspect;
  const r = rng(seed * 7919 + 13);
  const varied = settings.variety && settings.variety.enabled === true;
  const kinds = varied ? VARIED_ARCHETYPES : ARCHETYPES;
  const weights = kinds.map((k) => Math.max(0, Number(settings.archetypeWeights[k] || 0)));
  const total = weights.reduce((s, v) => s + v, 0) || 1;
  let u = r() * total; let pick = 0;
  while (pick < weights.length - 1 && u > weights[pick]) { u -= weights[pick]; pick += 1; }
  const kind = kinds[pick];
  const n1 = gradNoise(seed + 1); const n2 = gradNoise(seed + 2); const n3 = gradNoise(seed + 3); const n4 = gradNoise(seed + 4);
  const laid = (varied ? layoutVaried : layout)(kind, r, W, H, settings);
  const { extra } = laid;
  const crest = settings.crest;
  const massifs = settings.massifs && settings.massifs.enabled === true ? settings.massifs : null;
  const ranges = massifs ? addMassifs(laid.ranges, W, H, settings, seed, kind) : laid.ranges;
  const n5 = massifs ? gradNoise(seed + 21) : null; const n6 = massifs ? gradNoise(seed + 22) : null;
  const elev = new Float32Array(W * H); const sea = varied ? new Uint8Array(W * H) : null;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const px = x; const py = y * A;
      const wx = px + 6 * n4(px * 0.03, py * 0.03); const wy = py + 6 * n4(px * 0.03 + 9, py * 0.03 + 9);
      let h = 0.32 + 0.22 * fbm(n1, wx * 0.018, wy * 0.018, 3) + 0.06 * fbm(n2, wx * 0.09, wy * 0.09, 3);
      // With massifs the ranges are measured from a point bent by a warp of their own.
      const rx = massifs ? wx + massifs.warp * fbm(n5, px * massifs.warpFrequency, py * massifs.warpFrequency, 3) : wx;
      const ry = massifs ? wy + massifs.warp * fbm(n5, px * massifs.warpFrequency + 40, py * massifs.warpFrequency + 40, 3) : wy;
      for (const g of ranges) {
        const [d, along] = nearestOnPolyline(rx, ry, g.pts);
        const spread = massifs
          ? massifs.width[0] + (massifs.width[1] - massifs.width[0]) * Math.min(1, Math.max(0, 0.5 + 0.8 * fbm(n3, along * massifs.widthFrequency + g.lift * 31, 7.3, 2)))
          : 0.75 + 0.5 * (0.5 + 0.5 * n3(along * 0.05 + g.lift * 31, 7.3));
        const width2 = g.width * spread;
        const m = Math.exp(-((d / width2) ** 1.6));
        if (m < 0.01) continue;
        const crestline = 0.5 + 0.5 * fbm(n3, along * crest.frequency + g.lift * 17, 3.1, crest.octaves);
        const swell = massifs
          ? massifs.lift[0] + (massifs.lift[1] - massifs.lift[0]) * Math.min(1, Math.max(0, 0.5 + massifs.liftContrast * fbm(n5, wx * massifs.liftFrequency + g.lift * 13, wy * massifs.liftFrequency + 21.7, 2)))
          : 1;
        h += m * g.lift * swell * (0.35 + 0.95 * crestline) + m * m * 0.06 * fbm(n2, wx * 0.15, wy * 0.15, 2);
        if (massifs) {
          // Ridged noise: sharp spurs and the side valleys between them.
          const ridge = 1 - Math.abs(fbm(n6, wx * massifs.ridgeFrequency, wy * massifs.ridgeFrequency, 3));
          h += m * g.lift * massifs.ridges * (ridge * ridge - 0.55);
        }
      }
      if (extra.plateau) {
        // On a varied world the plateau's edge wanders instead of following a circle.
        const d = Math.hypot(px - extra.plateau.x, py - extra.plateau.y) + (varied ? 14 * fbm(n1, px * 0.03 + 50, py * 0.03 + 50, 3) : 0);
        h += 0.22 / (1 + Math.exp((d - extra.plateau.radius) / 2.5));
      }
      if (extra.basin) {
        const d = Math.hypot(px - extra.basin.x, py - extra.basin.y) + (varied ? 8 * fbm(n1, px * 0.04 + 30, py * 0.04, 2) : 0);
        h -= 0.18 * Math.exp(-((d / extra.basin.radius) ** 2));
      }
      if (extra.canyons) {
        // Varied canyons: a tilted table cut by gorges whose width changes along their course.
        const side = (px - W / 2) * extra.table.nx + (py - (H * A) / 2) * extra.table.ny - extra.table.off;
        h += 0.2 / (1 + Math.exp(-side / 6));
        for (const c of extra.canyons) {
          const [d, along] = nearestOnPolyline(wx, wy, c.pts);
          const gorge = c.width * (0.55 + 0.9 * (0.5 + 0.5 * n3(along * 0.06 + 11, 3.3)));
          h -= c.depth * Math.exp(-((d / gorge) ** 2));
        }
      }
      if (extra.valley) { const [d] = nearestOnPolyline(wx, wy, extra.valley.pts); h -= 0.17 * Math.exp(-((d / extra.valley.width) ** 2)); }
      if (extra.sea) {
        // The coast: land sloping down to a shore made ragged by noise (bays, capes, islands).
        const p = px * extra.sea.nx + py * extra.sea.ny + 18 * fbm(n2, px * 0.022 + 70, py * 0.022, 3);
        h -= 0.3 / (1 + Math.exp(-(p - extra.sea.coast) / 6));
        if (p > extra.sea.coast) sea[y * W + x] = 1;
      }
      if (extra.canyon) {
        const [d] = nearestOnPolyline(wx, wy, extra.canyon);
        const side = (px - W / 2) * extra.table.nx + (py - (H * A) / 2) * extra.table.ny - extra.table.off;
        h += 0.2 / (1 + Math.exp(-side / 6)) - 0.34 * Math.exp(-((d / 2.6) ** 2));
      }
      if (extra.pits) for (const [qx, qy, rad] of extra.pits) h -= 0.11 * Math.exp(-(((px - qx) ** 2 + (py - qy) ** 2) / (rad * rad)));
      if (extra.pass) { const t = px / W; if (Math.abs(t - extra.pass.t) < 0.05) h -= 0.12 * (1 - Math.abs(t - extra.pass.t) / 0.05); }
      elev[y * W + x] = h;
    }
  }
  let lo = Infinity; let hi = -Infinity;
  for (const v of elev) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (let i = 0; i < elev.length; i += 1) elev[i] = (elev[i] - lo) / (hi - lo || 1);

  // Mountains follow crests: elevation plus how far a cell stands above its surroundings (a window that
  // is round on screen); high flanks become upland hills. Shares are quantiles per archetype.
  const share = ((massifs && massifs.shares) || settings.shares)[kind] || [0.08, 0.15];
  const crestWeight = massifs && !(massifs.keepRelief || []).includes(kind) ? massifs.crestWeight : crest.weight;
  const local = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    let s = 0; let n = 0;
    for (let dy = -3; dy <= 3; dy += 1) for (let dx = -6; dx <= 6; dx += 1) { const xx = x + dx; const yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; s += elev[yy * W + xx]; n += 1; }
    local[y * W + x] = s / n;
  }
  const byElev = Array.from(elev).sort((a, b) => b - a);
  const highland = byElev[Math.min(byElev.length - 1, Math.floor(byElev.length * (share[0] + share[1]) * 1.3))];
  const score = new Float32Array(W * H);
  for (let i = 0; i < W * H; i += 1) score[i] = elev[i] >= highland ? elev[i] + crestWeight * (elev[i] - local[i]) : -1;
  const byScore = Array.from(score).sort((a, b) => b - a);
  const mS = byScore[Math.floor(byScore.length * share[0])];
  const hT = byElev[Math.floor(byElev.length * (share[0] + share[1]))];
  const meander = gradNoise(seed + 9); const route = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) route[y * W + x] = elev[y * W + x] + settings.rivers.meander * fbm(meander, x * 0.18, y * A * 0.18, 2);
  const { filled, acc, down } = flow(route, W, H);
  const types = Array.from({ length: H }, () => new Array(W).fill('plain'));
  const hillNoise = gradNoise(seed + 6);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const i = y * W + x;
    if (score[i] >= mS) types[y][x] = 'mountain';
    else if (elev[i] >= hT && fbm(hillNoise, x * 0.12, y * A * 0.12, 2) > -0.25) types[y][x] = 'hill';
  }
  // Massifs: mountain crumbs (patches smaller than `minMassif` cells, 8-connected) become hills.
  if (massifs && massifs.minMassif > 1) {
    const at = (i) => types[(i / W) | 0][i % W];
    for (const patch of patches(W, H, (i) => at(i) === 'mountain')) if (patch.length < massifs.minMassif) for (const j of patch) types[(j / W) | 0][j % W] = 'hill';
    // Holes: small patches of other land with only mountain around them (the map's edge counts as mountain).
    for (const patch of patches(W, H, (i) => at(i) !== 'mountain')) {
      if (patch.length >= massifs.minMassif) continue;
      const own = new Set(patch); let enclosed = true;
      for (const j of patch) {
        const cx = j % W; const cy = (j / W) | 0;
        for (let dy = -1; dy <= 1 && enclosed; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
          const nx = cx + dx; const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H || own.has(ny * W + nx)) continue;
          if (types[ny][nx] !== 'mountain') { enclosed = false; break; }
        }
      }
      if (enclosed) for (const j of patch) types[(j / W) | 0][j % W] = 'mountain';
    }
  }
  // The sea of a coast world.
  if (sea) for (let i = 0; i < W * H; i += 1) if (sea[i]) types[(i / W) | 0][i % W] = 'lake';
  // Lakes: the deepest filled hollows, within the water budget.
  const pools = [];
  const poolDepth = massifs ? massifs.poolDepth : 0.02;
  for (let i = 0; i < W * H; i += 1) if (filled[i] - elev[i] > poolDepth && types[(i / W) | 0][i % W] !== 'mountain') pools.push([filled[i] - elev[i], i]);
  pools.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const lakeCells = pools.slice(0, Math.floor(W * H * (kind === 'lakeland' ? settings.lakelandLakeShare : (kind === 'coast' ? settings.variety.coastLakeShare : settings.lakeShare))));
  const before = massifs && massifs.minLake > 1 ? lakeCells.map(([, i]) => types[(i / W) | 0][i % W]) : null;
  for (const [, i] of lakeCells) types[(i / W) | 0][i % W] = 'lake';
  if (before) {
    // Massifs: lakes smaller than `minLake` cells are left dry (the sea of a coast world is never touched).
    const was = new Map(lakeCells.map(([, i], k) => [i, before[k]]));
    for (const patch of patches(W, H, (i) => was.has(i) && types[(i / W) | 0][i % W] === 'lake')) if (patch.length < massifs.minLake) for (const j of patch) types[(j / W) | 0][j % W] = was.get(j);
  }
  // Rivers from heads on real slopes down to the border or a lake, 4-connected, joining existing rivers.
  const river = new Uint8Array(W * H);
  const heads = [];
  const headLevel = byElev[Math.floor(byElev.length * 0.4)];
  for (let i = 0; i < W * H; i += 1) {
    if (acc[i] >= 8 && elev[i] >= headLevel && types[(i / W) | 0][i % W] !== 'mountain' && down[i] >= 0 && elev[i] - elev[down[i]] > settings.rivers.headSlope) heads.push(i);
  }
  heads.sort((a, b) => elev[b] - elev[a] || a - b);
  const maxRivers = Math.round((settings.rivers.min + Math.floor(r() * (settings.rivers.max - settings.rivers.min + 1))) * areaScale(settings, W, H));
  let rivers = 0;
  for (const head of heads) {
    if (rivers >= maxRivers) break;
    const path = []; let i = head; let joins = false;
    while (i >= 0 && path.length < W * H) {
      const x = i % W; const y = (i / W) | 0;
      if (types[y][x] === 'lake') break;
      if (river[i]) { joins = true; break; }
      path.push(i);
      let beside = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx; const yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && river[yy * W + xx]) { beside = true; break; } }
      if (beside && path.length > 3) { joins = true; break; }
      if (x <= 0 || y <= 0 || x >= W - 1 || y >= H - 1) break;
      i = down[i];
    }
    if (path.length < (joins ? 8 : settings.rivers.minLength)) continue;
    let near = false;
    for (const c of path.slice(0, 10)) {
      const cx = c % W; const cy = (c / W) | 0;
      for (let dy = -3; dy <= 3 && !near; dy += 1) for (let dx = -5; dx <= 5; dx += 1) { const xx = cx + dx; const yy = cy + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && river[yy * W + xx]) { near = true; break; } }
      if (near) break;
    }
    if (near) continue;
    for (let k = 0; k < path.length; k += 1) {
      const c = path[k]; const x = c % W; const y = (c / W) | 0;
      if (filled[c] - route[c] > 0.0015) { river[c] = 2; continue; } // reed pool in a flat hollow
      river[c] = 1;
      const nIndex = path[k + 1]; if (nIndex === undefined) continue;
      const nx = nIndex % W; const ny = (nIndex / W) | 0;
      if (nx !== x && ny !== y) river[y * W + nx] = 1;
    }
    rivers += 1;
  }
  // The canyon floor carries a river of its own along the gorge axis; on a varied world every gorge does, and the
  // great valley's river follows its meandering course two cells wide.
  const courses = extra.canyon ? [[extra.canyon, false]] : [...(extra.canyons || []).map((c) => [c.pts, false]), ...(extra.valley ? [[extra.valley.course, true]] : [])];
  for (const [pts, wide] of courses) {
    let px = null; let py = null;
    for (let k = 0; k < pts.length - 1; k += 1) {
      const [ax, ay] = pts[k]; const [bx, by] = pts[k + 1]; const steps = Math.ceil(Math.hypot(bx - ax, (by - ay) / A)) * 2 + 1;
      for (let s = 0; s <= steps; s += 1) {
        const x = Math.round(ax + ((bx - ax) * s) / steps); const y = Math.round((ay + ((by - ay) * s) / steps) / A);
        if (x < 0 || y < 0 || x >= W || y >= H) { px = null; continue; }
        if (px !== null && x !== px && y !== py) river[y * W + px] = 1;
        river[y * W + x] = 1; if (wide && x + 1 < W) river[y * W + x + 1] = 1;
        px = x; py = y;
      }
    }
  }
  for (let i = 0; i < W * H; i += 1) {
    const t = types[(i / W) | 0][i % W];
    if (!river[i] || t === 'lake' || t === 'mountain') continue;
    types[(i / W) | 0][i % W] = river[i] === 2 ? 'marsh' : 'river';
  }
  const baseTypes = types.map((row) => row.map((t) => (t === 'marsh' ? 'plain' : t)));
  // Massifs: the heights remapped from here on, the foot of the mountains at `mountainElevation` (the classes,
  // lakes and rivers above keep the heights they were drawn on; the hill line follows the remap).
  const hillLine = massifs && massifs.mountainElevation > 0 ? remapHeights(elev, types, W, H, massifs.mountainElevation)(hT) : hT;
  // Climate: rain shadow along the prevailing wind, water distance, moisture.
  const cl = settings.climate;
  const wind = r() * Math.PI * 2; const wdx = Math.cos(wind); const wdy = Math.sin(wind) / A;
  const shadow = new Float32Array(W * H);
  const zone = settings.zonation && settings.zonation.enabled === true ? settings.zonation : null;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    let dry = 0; let px = x; let py = y;
    for (let k = 1; k <= cl.windReach; k += 1) {
      px -= wdx; py -= wdy; const xi = Math.round(px); const yi = Math.round(py);
      if (xi < 0 || yi < 0 || xi >= W || yi >= H) break;
      // With zonation a range dries only the land below it: ground as high as the crest gets the rain.
      if (zone && elev[yi * W + xi] <= elev[y * W + x] + zone.shadowMargin) continue;
      const t = types[yi][xi];
      if (t === 'mountain') dry += cl.mountainDry; else if (t === 'hill') dry += cl.hillDry; else if (t === 'lake') dry -= cl.lakeWet;
    }
    shadow[y * W + x] = Math.max(0, Math.min(0.75, dry));
  }
  // Woods: the windward flanks, where the air rises over a range downwind, get wetter.
  const woods = settings.woods && settings.woods.enabled === true ? settings.woods : null;
  const windward = woods ? new Float32Array(W * H) : null;
  if (woods) for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    let wet = 0; let px = x; let py = y;
    for (let k = 1; k <= woods.windwardReach; k += 1) {
      px += wdx; py += wdy; const xi = Math.round(px); const yi = Math.round(py);
      if (xi < 0 || yi < 0 || xi >= W || yi >= H) break;
      if (types[yi][xi] === 'mountain') wet += woods.windward;
    }
    windward[y * W + x] = Math.min(woods.windwardMax, wet);
  }
  const rain = woods ? gradNoise(seed + 23) : null;
  const waterDist = new Float32Array(W * H).fill(99); const queue = [];
  for (let i = 0; i < W * H; i += 1) { const t = types[(i / W) | 0][i % W]; if (t === 'river' || t === 'lake' || t === 'marsh') { waterDist[i] = 0; queue.push(i); } }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q]; const x = i % W; const y = (i / W) | 0;
    for (const [dx, dy, c] of [[1, 0, 1], [-1, 0, 1], [0, 1, 2], [0, -1, 2]]) {
      const xx = x + dx; const yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const j = yy * W + xx; if (waterDist[j] > waterDist[i] + c) { waterDist[j] = waterDist[i] + c; queue.push(j); }
    }
  }
  const moistNoise = gradNoise(seed + 5); const grove = gradNoise(seed + 8); const bio = settings.biomes;
  const marshCandidates = [];
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const i = y * W + x; const t = types[y][x];
    // With zonation wet hills below the tree line take forest; everything else about hills stays as it was.
    const hillCover = zone && zone.hillForest && t === 'hill' && elev[i] < zone.treeline;
    if (t !== 'plain' && !hillCover) continue;
    const slope = Math.abs(elev[Math.min(W * H - 1, i + 1)] - elev[Math.max(0, i - 1)]) + Math.abs(elev[Math.min(W * H - 1, i + W)] - elev[Math.max(0, i - W)]);
    let moisture = (woods ? woods.water : 0.5) * Math.exp(-waterDist[i] / cl.waterDecay) + (woods ? woods.base : cl.base) + cl.noise * fbm(moistNoise, x * 0.06, y * A * 0.06, 3) - shadow[i] * (woods ? woods.shadow : 1);
    if (woods) moisture += woods.regional * fbm(rain, x * woods.regionalFrequency, y * A * woods.regionalFrequency, 2) + windward[i];
    if (zone) {
      // Cooler ground loses less water: up to `coolGain` more moisture from `coolFrom` to the tree line.
      const cool = Math.max(0, Math.min(1, (elev[i] - zone.coolFrom) / Math.max(1e-6, zone.treeline - zone.coolFrom)));
      if (elev[i] < zone.treeline) moisture += zone.coolGain * cool;
      if (hillCover) { if (moisture > bio.forest + zone.hillMargin) types[y][x] = 'forest'; continue; }
      if (elev[i] >= zone.treeline) {
        // Above the tree line no forest or steppe grows: open ground is alpine meadow (pasture).
        types[y][x] = 'pasture'; continue;
      }
    }
    const depth = filled[i] - route[i];
    if ((depth > 0.004 || (waterDist[i] <= 2 && slope < 0.012)) && moisture > bio.marsh && elev[i] < hillLine) {
      // Wet hollow: a marsh if it is among the wettest within the marsh budget, otherwise a floodplain.
      types[y][x] = 'fertile'; marshCandidates.push([moisture + 10 * Math.max(0, depth), i]); continue;
    }
    if (waterDist[i] <= bio.fertileDistance && slope < 0.035 && moisture > bio.fertileMoisture) { types[y][x] = 'fertile'; continue; }
    if (moisture > bio.forest) { types[y][x] = 'forest'; continue; }
    if (moisture < bio.steppe) { types[y][x] = 'steppe'; continue; }
    if (moisture < bio.groveMoisture && fbm(grove, x * 0.22, y * A * 0.22, 2) > 0.38) { types[y][x] = 'forest'; continue; }
    if (moisture > bio.food && waterDist[i] <= 8 && fbm(grove, x * 0.3 + 40, y * A * 0.3, 2) > 0.12) { types[y][x] = 'food'; continue; }
    if (moisture > bio.pasture && fbm(grove, x * 0.16 + 80, y * A * 0.16, 2) > 0.22) types[y][x] = 'pasture';
  }
  marshCandidates.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  let marshes = 0; for (const row of types) for (const t of row) if (t === 'marsh') marshes += 1;
  const marshBudget = Math.floor(W * H * (kind === 'lakeland' ? settings.lakelandMarshShare : settings.marshShare));
  for (const [, i] of marshCandidates) { if (marshes >= marshBudget) break; types[(i / W) | 0][i % W] = 'marsh'; marshes += 1; }
  // Rock faces on the steepest open ground of table-land worlds.
  const scarpShare = Number(settings.scarpShare[kind] || 0);
  if (scarpShare > 0) {
    const steep = [];
    for (let y = 1; y < H - 1; y += 1) for (let x = 1; x < W - 1; x += 1) {
      const t = types[y][x]; if (t !== 'plain' && t !== 'hill' && t !== 'steppe' && t !== 'pasture' && t !== 'forest') continue;
      const gx = (elev[y * W + x + 1] - elev[y * W + x - 1]) / 2; const gy = (elev[(y + 1) * W + x] - elev[(y - 1) * W + x]) / (2 * A);
      steep.push([Math.hypot(gx, gy), x, y]);
    }
    steep.sort((a, b) => b[0] - a[0] || a[2] - b[2] || a[1] - b[1]);
    // On a varied world a noise mask breaks the steepest band into separate faces.
    const cliff = varied ? gradNoise(seed + 12) : null;
    for (const [g, x, y] of steep.slice(0, Math.floor(W * H * scarpShare))) {
      if (g > 0.02 && (!cliff || fbm(cliff, x * 0.09, y * A * 0.09, 2) > settings.variety.cliffGap)) types[y][x] = 'scarp';
    }
  }
  // Berries along forest edges.
  for (let y = 1; y < H - 1; y += 1) for (let x = 1; x < W - 1; x += 1) {
    if (types[y][x] !== 'plain') continue;
    let woods = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (types[y + dy][x + dx] === 'forest') woods += 1;
    if (woods >= 1 && fbm(grove, x * 0.4 + 120, y * A * 0.4, 2) > 0.05) types[y][x] = 'food';
  }
  const heights = Array.from({ length: H }, (_, y) => Array.from(elev.subarray(y * W, (y + 1) * W)));
  const distance = Array.from({ length: H }, (_, y) => Array.from(waterDist.subarray(y * W, (y + 1) * W)));
  return { types, baseTypes, elevation: elev, heights, waterDistance: distance, archetype: kind, wind, rivers, seaMask: sea };
}

module.exports = { generateRelief, normalizeReliefSettings, ARCHETYPES, VARIED_ARCHETYPES };
