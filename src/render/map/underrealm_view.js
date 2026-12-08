'use strict';

// The look of an Underrealm floor (`display.underrealm_view`): the rock drawn as a mass of stone without a glyph (its
// layer's tone with a grain of noise, darker deeper into the rock, its edge and the faces above the cave lighter, E204),
// the cave carved into it as a dark hollow, darker in its narrow parts, the colours of the floor's rock layer
// (limestone, sandstone, granite, basalt by depth), the cave lit by the delvers' torches, the lift's lantern, the
// crystals, the magma and the shrines, and the fog of exploration (the open cells revealed in order of
// walking distance from the lift as the floor's exploration progresses). Presentation only: it reads the state and
// the presentation clock, never `Math.random`, and changes neither the state nor the simulation; caches are keyed by
// the terrain object and the settings. The cells a gameplay glyph covers keep their glyph and colour and only take
// the floor's background. Water (E202): the river, deep pools, hot springs and the sinkhole in their own glyphs and
// colours, rippling on the presentation clock (colour only) and catching the torches' light, with dripping water
// along the walls (more in the granite), damp floor by the pools, steam over the hot springs and spray around the
// sinkhole drawn on the cave floor.

const DEFAULT_STRATA = [
  { to_depth: 3, name: 'limestone', rock: [214, 200, 172], floor: [150, 140, 120], floor_background: [58, 57, 70], drip: 0.02 },
  { to_depth: 6, name: 'sandstone', rock: [226, 170, 150], floor: [166, 124, 114], floor_background: [64, 52, 66], drip: 0.03 },
  { to_depth: 8, name: 'granite', rock: [170, 186, 220], floor: [120, 132, 162], floor_background: [50, 57, 80], drip: 0.12 },
  { to_depth: 99, name: 'basalt', rock: [172, 148, 192], floor: [132, 106, 136], floor_background: [56, 44, 66], drip: 0 },
];
const DEFAULT_LIGHTS = {
  delver: { radius: 6, strength: 1, color: [255, 196, 120] },
  lift: { radius: 7, strength: 1, color: [255, 196, 120] },
  crystal: { radius: 3, strength: 0.7, color: [120, 220, 235] },
  magma: { radius: 4, strength: 0.9, color: [255, 110, 60] },
  shrine: { radius: 4.5, strength: 0.85, color: [240, 200, 110] },
};
const DEFAULT_FEATURES = {
  crystal: { glyph: '♦', color: [150, 232, 240], background: [60, 110, 130], alt_glyph: '*', alt_share: 0.45, alt_color: 0.8, tint: 0.22 },
  magma: { glyph: '≈', color: [255, 170, 90], background: [120, 40, 24], alt_glyph: '~', alt_share: 0.5, background_alt: [150, 52, 20], tint: 0.5 },
  chasm: { glyph: '∙', color: [74, 58, 100], background: [9, 7, 14], mark_share: 0.22 },
  shrine: { glyph: '+', color: [245, 210, 130], background: [110, 84, 40] },
  stream: { glyph: '~', color: [120, 186, 230], background: [34, 74, 116] },
  pool: { glyph: '~', color: [104, 160, 214], background: [20, 44, 84] },
  spring: { glyph: '~', color: [178, 236, 220], background: [40, 104, 108] },
  sinkhole: { glyph: '○', color: [226, 244, 255], background: [52, 104, 150] },
};
const WATER = new Set(['stream', 'pool', 'spring', 'sinkhole']);

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : fallback);
const rgb = (v, fallback) => (Array.isArray(v) && v.length === 3 && v.every((c) => Number.isFinite(Number(c)))
  ? v.map((c) => Math.min(255, Math.max(0, Math.round(Number(c))))) : fallback.slice());
const glyphOf = (v, fallback) => (typeof v === 'string' && v.length > 0 ? v : fallback);
const scale = (c, f) => [Math.round(c[0] * f), Math.round(c[1] * f), Math.round(c[2] * f)].map((v) => Math.min(255, Math.max(0, v)));
const mix = (a, b, t) => [0, 1, 2].map((i) => Math.min(255, Math.max(0, Math.round(a[i] + (b[i] - a[i]) * t))));

// A light source setting ({ radius, strength, color }), or null when it gives no light.
function lightSetting(raw, fallback) {
  const source = raw && typeof raw === 'object' ? raw : fallback;
  if (!source) return null;
  const radius = Math.min(20, Math.max(0, num(source.radius, fallback ? fallback.radius : 0)));
  const strength = clamp01(num(source.strength, fallback ? fallback.strength : 0));
  if (radius <= 0 || strength <= 0) return null;
  return { radius, strength, color: rgb(source.color, fallback ? fallback.color : [255, 255, 255]) };
}

// Normalized settings with the active theme's own (`display.themes.<id>.underrealm_view`) on top, or null when the
// option is off or colours are off (the silhouette and the light are colours).
function resolveUnderrealmView(config) {
  const display = (config && config.display) || {};
  const base = display.underrealm_view;
  if (!base || typeof base !== 'object' || base.enabled === false) return null;
  if (display.colors && display.colors.enabled === false) return null;
  const theme = (display.themes || {})[display.theme];
  const own = theme && theme.underrealm_view && typeof theme.underrealm_view === 'object' ? theme.underrealm_view : {};
  const raw = { ...base, ...own };
  const strata = (Array.isArray(raw.strata) && raw.strata.length > 0 ? raw.strata : DEFAULT_STRATA)
    .map((entry, index) => {
      const fallback = DEFAULT_STRATA[Math.min(index, DEFAULT_STRATA.length - 1)];
      return {
        toDepth: Math.max(1, Math.floor(num(entry && entry.to_depth, fallback.to_depth))),
        name: String((entry && entry.name) || fallback.name),
        rock: rgb(entry && entry.rock, fallback.rock),
        floor: rgb(entry && entry.floor, fallback.floor),
        floorBackground: rgb(entry && entry.floor_background, fallback.floor_background),
        drip: clamp01(num(entry && entry.drip, fallback.drip)),
      };
    })
    .sort((a, b) => a.toDepth - b.toDepth);
  const rawLights = raw.lights && typeof raw.lights === 'object' ? raw.lights : {};
  const lights = {};
  for (const [type, fallback] of Object.entries(DEFAULT_LIGHTS)) {
    lights[type] = lightSetting(rawLights[type], fallback);
  }
  const rawFeatures = raw.features && typeof raw.features === 'object' ? raw.features : {};
  const features = {};
  for (const [type, fallback] of Object.entries(DEFAULT_FEATURES)) {
    const entry = rawFeatures[type] && typeof rawFeatures[type] === 'object' ? rawFeatures[type] : {};
    features[type] = {
      glyph: glyphOf(entry.glyph, fallback.glyph),
      color: rgb(entry.color, fallback.color),
      background: rgb(entry.background, fallback.background),
      // Crystals and magma alternate two glyphs so a vein or a pool never reads as a row of text; rifts show their
      // mark on a share of their cells only.
      altGlyph: glyphOf(entry.alt_glyph, fallback.alt_glyph || fallback.glyph),
      altShare: clamp01(num(entry.alt_share, fallback.alt_share || 0)),
      altColor: clamp01(num(entry.alt_color, fallback.alt_color === undefined ? 1 : fallback.alt_color)),
      backgroundAlt: rgb(entry.background_alt, fallback.background_alt || fallback.background),
      tint: clamp01(num(entry.tint, fallback.tint === undefined ? 0.5 : fallback.tint)),
      markShare: clamp01(num(entry.mark_share, fallback.mark_share === undefined ? 1 : fallback.mark_share)),
    };
  }
  const fog = raw.fog && typeof raw.fog === 'object' ? raw.fog : {};
  const animation = raw.animation && typeof raw.animation === 'object' ? raw.animation : {};
  const glyphs = raw.glyphs && typeof raw.glyphs === 'object' ? raw.glyphs : {};
  const water = raw.water && typeof raw.water === 'object' ? raw.water : {};
  const rock = raw.rock && typeof raw.rock === 'object' ? raw.rock : {};
  const floor = raw.floor && typeof raw.floor === 'object' ? raw.floor : {};
  return {
    deepBackground: rgb(raw.deep_background, [24, 25, 37]),
    ambient: clamp01(num(raw.ambient, 0.42)),
    glow: clamp01(num(raw.glow, 0.45)),
    floorMarks: clamp01(num(raw.floor_marks, 0.12)),
    floorGlyph: glyphOf(glyphs.floor, '·'),
    rubbleGlyph: glyphOf(glyphs.rubble, ','),
    // The rock: the share of the layer's rock tone over the deep background, a grain of noise, darker by `fade` per
    // cell into the rock (up to `fade_cells`), lighter at the cave's edge (`rim`) and on faces above the cave
    // (`face`), and a share (`lit`) following the light.
    rock: {
      tone: clamp01(num(rock.tone, 0.3)),
      grain: clamp01(num(rock.grain, 0.14)),
      grainScale: Math.max(1, num(rock.grain_scale, 6)),
      fade: clamp01(num(rock.fade, 0.025)),
      fadeCells: Math.min(MAX_ROCK_DISTANCE, Math.max(1, Math.floor(num(rock.fade_cells, 5)))),
      rim: clamp01(num(rock.rim, 0.05)),
      face: clamp01(num(rock.face, 0.08)),
      lit: clamp01(num(rock.lit, 0.2)),
    },
    // The cave floor: the share of the layer's floor tone over the deep background in the dark and the share the
    // light adds, the light's colour (`glow` above, at `glow_scale` of its strength) and how much darker the narrow
    // parts of the cave are (`occlusion`), with the floor's marks at `ink` of the rock layer's floor colour.
    floor: {
      dark: clamp01(num(floor.dark, 0.25)),
      light: clamp01(num(floor.light, 0.5)),
      glowScale: clamp01(num(floor.glow_scale, 0.3)),
      occlusion: clamp01(num(floor.occlusion, 0.25)),
      ink: Math.max(0, num(floor.ink, 0.8)),
    },
    fog: fog.enabled !== false,
    fogMinCells: Math.max(1, Math.floor(num(fog.min_cells, 60))),
    magmaPulse: clamp01(num(animation.magma_pulse, 0.18)),
    magmaSeconds: Math.max(0.2, num(animation.magma_seconds, 2.4)),
    crystalTwinkle: clamp01(num(animation.crystal_twinkle, 0.3)),
    crystalSeconds: Math.max(0.2, num(animation.crystal_seconds, 3.5)),
    torchFlicker: clamp01(num(animation.torch_flicker, 0.08)),
    water: {
      ripple: clamp01(num(water.ripple, 0.12)),
      rippleSeconds: Math.max(0.2, num(water.ripple_seconds, 2.8)),
      marks: {
        stream: clamp01(num(water.stream_marks, 0.55)),
        pool: clamp01(num(water.pool_marks, 0.25)),
        spring: clamp01(num(water.spring_marks, 0.5)),
      },
      reflect: clamp01(num(water.reflect, 0.45)),
      dropGlyph: glyphOf(water.drop_glyph, '°'),
      dripColor: rgb(water.drip_color, [150, 200, 236]),
      steamColor: rgb(water.steam_color, [206, 206, 216]),
      dampRadius: Math.max(0, num(water.damp_radius, 4)),
      dampShare: clamp01(num(water.damp_share, 0.12)),
      steamShare: clamp01(num(water.steam_share, 0.35)),
      sprayShare: clamp01(num(water.spray_share, 0.45)),
    },
    strata,
    lights,
    features,
    key: JSON.stringify(raw),
  };
}

// The rock layer of a depth.
function stratumAt(view, depth) {
  return view.strata.find((entry) => depth <= entry.toDepth) || view.strata[view.strata.length - 1];
}

// Integer hash of a cell, in [0, 1).
function cellHash(x, y, salt) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(salt, 2147483)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const isOpenType = (type) => typeof type === 'string' && type !== 'wall';
const MAX_ROCK_DISTANCE = 8;

// Value noise in [0, 1) on a lattice of `sx` by `sy` cells, smoothly interpolated.
function valueNoise(x, y, salt, sx, sy) {
  const fx = x / sx;
  const fy = y / sy;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const ease = (t) => t * t * (3 - 2 * t);
  const tx = ease(fx - x0);
  const ty = ease(fy - y0);
  const top = cellHash(x0, y0, salt) + (cellHash(x0 + 1, y0, salt) - cellHash(x0, y0, salt)) * tx;
  const bottom = cellHash(x0, y0 + 1, salt) + (cellHash(x0 + 1, y0 + 1, salt) - cellHash(x0, y0 + 1, salt)) * tx;
  return top + (bottom - top) * ty;
}

// Per-terrain shape facts, cached by the terrain object: every wall's distance from the open cave (8 neighbours,
// capped at MAX_ROCK_DISTANCE), the open neighbours of every cell, the openness of every open cell (its share of open
// cells in a 7x3 window, cells being twice as tall as wide) and the open cells in order of walking distance from the
// start.
const shapeCache = new WeakMap();
function terrainShape(terrain) {
  const cached = shapeCache.get(terrain);
  if (cached) return cached;
  const width = Math.max(0, Math.floor(Number(terrain.width) || 0));
  const height = Math.max(0, Math.floor(Number(terrain.height) || 0));
  const types = terrain.types || [];
  const typeAt = (x, y) => (types[y] ? types[y][x] : undefined);
  const distance = new Uint8Array(width * height).fill(255);
  const openAround = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (isOpenType(typeAt(x, y))) { distance[y * width + x] = 0; continue; }
      let open = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if ((dx || dy) && isOpenType(typeAt(x + dx, y + dy))) open += 1;
        }
      }
      openAround[y * width + x] = open;
      if (open > 0) distance[y * width + x] = 1;
    }
  }
  let frontier = [];
  for (let i = 0; i < width * height; i += 1) if (distance[i] === 1) frontier.push(i);
  for (let ring = 2; ring <= MAX_ROCK_DISTANCE && frontier.length > 0; ring += 1) {
    const next = [];
    for (const i of frontier) {
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (distance[j] !== 255) continue;
          distance[j] = ring;
          next.push(j);
        }
      }
    }
    frontier = next;
  }
  for (let i = 0; i < width * height; i += 1) if (distance[i] === 255) distance[i] = MAX_ROCK_DISTANCE;
  const openness = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (distance[y * width + x] !== 0) continue;
      let open = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -3; dx <= 3; dx += 1) if (isOpenType(typeAt(x + dx, y + dy))) open += 1;
      openness[y * width + x] = open / 21;
    }
  }
  // Walking order from the start over the open cells (4 neighbours); unreached cells come last.
  const order = [];
  const seen = new Uint8Array(width * height);
  const start = terrain.start || { x: Math.floor(width / 2), y: Math.floor(height / 2) };
  const sx = Math.floor(Number(start.x));
  const sy = Math.floor(Number(start.y));
  if (sx >= 0 && sy >= 0 && sx < width && sy < height && isOpenType(typeAt(sx, sy))) {
    let queue = [sy * width + sx];
    seen[queue[0]] = 1;
    while (queue.length > 0) {
      const next = [];
      for (const i of queue) {
        order.push(i);
        const x = i % width;
        const y = (i - x) / width;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (seen[j] || !isOpenType(typeAt(nx, ny))) continue;
          seen[j] = 1;
          next.push(j);
        }
      }
      queue = next;
    }
  }
  const rank = new Int32Array(width * height).fill(-1);
  order.forEach((i, index) => { rank[i] = index; });
  const shape = { width, height, distance, openAround, openness, rank, reachable: order.length, start: { x: sx, y: sy } };
  shapeCache.set(terrain, shape);
  return shape;
}

// The water's marks on a floor's cave cells, cached by terrain, settings and depth: 1 dripping water by a wall (the
// rock layer's `drip` share), 2 damp floor near a deep pool, 3 steam over a hot spring, 4 spray around the sinkhole.
const waterMarkCache = new WeakMap();
function waterMarks(terrain, view, shape, depth) {
  const key = `${view.key}|${depth}`;
  const cached = waterMarkCache.get(terrain);
  if (cached && cached.key === key) return cached.marks;
  const { width, height } = shape;
  const types = terrain.types || [];
  const typeAt = (x, y) => (types[y] ? types[y][x] : undefined);
  const marks = new Uint8Array(width * height);
  const settings = view.water;
  const drip = stratumAt(view, depth).drip;
  const near = (x, y, type, rx, ry) => {
    for (let dy = -ry; dy <= ry; dy += 1) {
      for (let dx = -rx; dx <= rx; dx += 1) {
        if ((dx / 2) * (dx / 2) / ((rx / 2) * (rx / 2) || 1) + (dy * dy) / (ry * ry || 1) > 1) continue;
        if (typeAt(x + dx, y + dy) === type) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (typeAt(x, y) !== 'cave') continue;
      let open = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && isOpenType(typeAt(x + dx, y + dy))) open += 1;
      const h = cellHash(x, y, 53);
      let mark = 0;
      if (h < settings.sprayShare && near(x, y, 'sinkhole', 8, 2)) mark = 4;
      else if (h < settings.steamShare && near(x, y, 'spring', 10, 3)) mark = 3;
      else if (h < settings.dampShare && open <= 6 && settings.dampRadius > 0
        && near(x, y, 'pool', Math.round(settings.dampRadius * 2), Math.round(settings.dampRadius))) mark = 2;
      else if (open <= 5 && cellHash(x, y, 59) < drip) mark = 1;
      marks[y * width + x] = mark;
    }
  }
  waterMarkCache.set(terrain, { key, marks });
  return marks;
}

// The share of a floor revealed by exploration, 0..1 (1 once explored or without an exploration record).
function exploredShare(layer) {
  const economy = layer && layer.economy;
  if (!economy || economy.explored === true) return 1;
  const target = Number(economy.explorationTarget);
  const progress = Number(economy.explorationProgress);
  if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(progress)) return 1;
  return clamp01(progress / target);
}

// How many of a floor's open cells are revealed (`Infinity` when the whole floor is), from its exploration.
function revealedCount(view, layer, shape) {
  if (!view || !view.fog) return Infinity;
  const share = exploredShare(layer);
  if (share >= 1) return Infinity;
  return Math.max(view.fogMinCells, Math.round(shape.reachable * share));
}

// Whether an open terrain cell is revealed on a floor (a revealed open cell; with the fog off or the floor explored,
// every cell). Read by the occupants' placement so delvers and raiders walk where the floor is known.
function isRevealedOpenCell(view, layer, x, y) {
  if (!layer || !layer.terrain) return true;
  const shape = terrainShape(layer.terrain);
  const count = revealedCount(view, layer, shape);
  if (count === Infinity) return true;
  if (x < 0 || y < 0 || x >= shape.width || y >= shape.height) return false;
  const rank = shape.rank[y * shape.width + x];
  return rank >= 0 && rank < count;
}

// Whether a cell can be seen: a revealed open cell, or rock next to one.
function cellSeen(shape, count, x, y) {
  if (count === Infinity) return true;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= shape.width || ny >= shape.height) continue;
      const rank = shape.rank[ny * shape.width + nx];
      if (rank >= 0 && rank < count) return true;
    }
  }
  return false;
}

// Splat one light into the light map (strength and the colour of the strongest light per cell). Cells are about
// twice as tall as wide, so the vertical distance counts double.
function splatLight(map, width, height, x, y, light, strength) {
  const r = light.radius;
  const rx = Math.ceil(r * 2);
  const ry = Math.ceil(r);
  for (let dy = -ry; dy <= ry; dy += 1) {
    const ny = y + dy;
    if (ny < 0 || ny >= height) continue;
    for (let dx = -rx; dx <= rx; dx += 1) {
      const nx = x + dx;
      if (nx < 0 || nx >= width) continue;
      const d = Math.sqrt((dx / 2) * (dx / 2) + dy * dy);
      if (d > r) continue;
      const v = strength * (1 - d / r) ** 1.5;
      if (v <= 0) continue;
      const i = ny * width + nx;
      map.level[i] = 1 - (1 - map.level[i]) * (1 - v);
      if (v > map.best[i]) { map.best[i] = v; map.color[i] = light.color; }
    }
  }
}

// The still lights of a floor (lift, crystals, magma, shrines), cached by terrain and settings.
const staticLightCache = new WeakMap();
function staticLights(terrain, view, shape) {
  const cached = staticLightCache.get(terrain);
  if (cached && cached.key === view.key) return cached.map;
  const size = shape.width * shape.height;
  const map = { level: new Float32Array(size), best: new Float32Array(size), color: new Array(size).fill(null) };
  const types = terrain.types || [];
  for (let y = 0; y < shape.height; y += 1) {
    for (let x = 0; x < shape.width; x += 1) {
      const type = types[y] ? types[y][x] : null;
      const light = type === 'crystal' || type === 'magma' || type === 'shrine' ? view.lights[type] : null;
      if (light) splatLight(map, shape.width, shape.height, x, y, light, light.strength);
    }
  }
  if (view.lights.lift && shape.start.x >= 0) splatLight(map, shape.width, shape.height, shape.start.x, shape.start.y, view.lights.lift, view.lights.lift.strength);
  staticLightCache.set(terrain, { key: view.key, map });
  return map;
}

// The light map of a frame: the still lights plus the delvers' torches (flickering on the presentation clock).
function frameLights(terrain, view, shape, delvers, seconds) {
  const still = staticLights(terrain, view, shape);
  const torch = view.lights.delver;
  if (!torch || delvers.length === 0) return still;
  const map = { level: Float32Array.from(still.level), best: Float32Array.from(still.best), color: still.color.slice() };
  for (const cell of delvers) {
    const flicker = seconds === null || view.torchFlicker <= 0 ? 1
      : 1 - view.torchFlicker * (0.5 + 0.5 * Math.sin(seconds * 9.1 + cellHash(cell.x, cell.y, 7) * 6.28));
    splatLight(map, shape.width, shape.height, cell.x, cell.y, torch, torch.strength * flicker);
  }
  return map;
}

// The floor's background at a light level (0 dark, 1 full light) under the strongest light's colour: the rock
// layer's floor tone over the deep background, a dark hollow in the rock, warmed or cooled by the light.
function floorBackground(view, stratum, level, glowColor) {
  const floor = view.floor;
  const base = mix(view.deepBackground, stratum.floorBackground, floor.dark + floor.light * Math.max(0, level));
  if (!glowColor || level <= 0) return base;
  return mix(base, scale(glowColor, floor.glowScale), level * view.glow);
}

// A rock cell's background: the layer's rock tone with its grain, darker deeper into the rock, lighter at the cave's
// edge and on a face above the cave, partly following the light.
function rockBackground(view, stratum, shape, x, y, salt, faceBelow, bright) {
  const rock = view.rock;
  const d = shape.distance[y * shape.width + x];
  const grain = valueNoise(x, y, salt, rock.grainScale, rock.grainScale / 2) * 0.6
    + valueNoise(x, y, salt + 2, rock.grainScale / 3, rock.grainScale / 6) * 0.4;
  const tone = rock.tone + rock.grain * grain - rock.fade * Math.min(d, rock.fadeCells)
    + (d === 1 ? rock.rim : 0) + (d === 1 && faceBelow ? rock.face : 0);
  return scale(mix(view.deepBackground, stratum.rock, clamp01(tone)), 1 - rock.lit + rock.lit * bright);
}

// The background of a water cell: the water's own colour over the floor, lit by the strongest light near it.
function waterBackground(view, type, floorBg, level, glowColor) {
  const share = { stream: 0.8, pool: 0.88, spring: 0.85, sinkhole: 1 }[type];
  const bg = mix(floorBg, view.features[type].background, share);
  return glowColor ? mix(bg, scale(glowColor, 0.55), level * 0.25) : bg;
}

// One water cell: its glyph on a share of the cells (fixed per cell), its colour rippling on the presentation clock
// and catching the light's colour.
function paintWater(view, type, x, y, floorBg, level, bright, glowColor, seconds) {
  const settings = view.water;
  const feature = view.features[type];
  if (type === 'sinkhole') return paint(feature.glyph, feature.color, feature.background);
  const ripple = seconds === null || settings.ripple <= 0 ? 0
    : settings.ripple * Math.sin((seconds / settings.rippleSeconds) * Math.PI * 2 - x * 0.35 + cellHash(x, y, 17) * 2);
  const glyph = cellHash(x, y, 19) < settings.marks[type] ? feature.glyph : ' ';
  let fg = type === 'spring' ? scale(feature.color, 1 + ripple) : scale(feature.color, (0.75 + 0.25 * bright) * (1 + ripple));
  if (glowColor) fg = mix(fg, glowColor, level * settings.reflect);
  return paint(glyph, fg, waterBackground(view, type, floorBg, level, glowColor));
}

const codeCache = new Map();
// One cell's ANSI text (truecolour foreground and background), cached.
function paint(glyph, fg, bg) {
  const key = `${glyph}|${fg ? fg.join(',') : ''}|${bg ? bg.join(',') : ''}`;
  let text = codeCache.get(key);
  if (text === undefined) {
    const parts = [];
    if (fg) parts.push(`38;2;${fg[0]};${fg[1]};${fg[2]}`);
    if (bg) parts.push(`48;2;${bg[0]};${bg[1]};${bg[2]}`);
    text = parts.length > 0 ? `\x1b[${parts.join(';')}m${glyph}\x1b[0m` : glyph;
    if (codeCache.size > 20000) codeCache.clear();
    codeCache.set(key, text);
  }
  return text;
}

// A gameplay cell with a background put under it (its glyph and foreground kept); a cell that already carries a
// background (a story focus mark) is left as drawn.
function underlay(cell, bg) {
  const text = String(cell);
  if (/\x1b\[[0-9;]*48;/.test(text) || /\x1b\[4[0-7]m/.test(text)) return text;
  return `\x1b[48;2;${bg[0]};${bg[1]};${bg[2]}m${text.replace(/\x1b\[0m/g, `\x1b[0m\x1b[48;2;${bg[0]};${bg[1]};${bg[2]}m`)}\x1b[0m`;
}

// Draw an Underrealm floor's look over the frame's grid. `terrainLayer` is the grid as drawn before any gameplay
// glyph (cells that still equal it are terrain), `delvers` the cells of the delvers drawn on the floor, `offset` the
// terrain's place in the grid, `animationMs` the presentation clock (null: a still frame).
function applyUnderrealmView(grid, terrainLayer, context) {
  const { view, layer, depth, delvers = [], offset = { x: 0, y: 0 }, animationMs = null } = context || {};
  if (!view || !layer || !layer.terrain || !Array.isArray(grid)) return;
  const terrain = layer.terrain;
  const shape = terrainShape(terrain);
  const count = revealedCount(view, layer, shape);
  const stratum = stratumAt(view, depth);
  const seconds = Number.isFinite(Number(animationMs)) && animationMs !== null ? Number(animationMs) / 1000 : null;
  const lights = frameLights(terrain, view, shape, delvers, seconds);
  const wet = waterMarks(terrain, view, shape, depth);
  const types = terrain.types || [];
  const deep = view.deepBackground;
  for (let y = 0; y < shape.height; y += 1) {
    const gy = y + offset.y;
    const row = grid[gy];
    if (!row) continue;
    const baseRow = terrainLayer && terrainLayer[gy];
    for (let x = 0; x < shape.width; x += 1) {
      const gx = x + offset.x;
      if (row[gx] === undefined) continue;
      const i = y * shape.width + x;
      const type = types[y] ? types[y][x] : null;
      const covered = baseRow ? row[gx] !== baseRow[gx] : false;
      const level = lights.level[i];
      const bright = view.ambient + (1 - view.ambient) * level;
      if (!cellSeen(shape, count, x, y)) {
        row[gx] = covered ? underlay(row[gx], deep) : paint(' ', null, deep);
        continue;
      }
      if (!isOpenType(type)) {
        const bg = rockBackground(view, stratum, shape, x, y, depth * 7 + 3, isOpenType(types[y + 1] ? types[y + 1][x] : undefined), bright);
        row[gx] = covered ? underlay(row[gx], bg) : paint(' ', null, bg);
        continue;
      }
      const floorBg = scale(floorBackground(view, stratum, level, lights.color[i]), 1 - view.floor.occlusion * (1 - shape.openness[i]));
      if (WATER.has(type)) {
        row[gx] = covered ? underlay(row[gx], waterBackground(view, type, floorBg, level, lights.color[i]))
          : paintWater(view, type, x, y, floorBg, level, bright, lights.color[i], seconds);
        continue;
      }
      if (covered) { row[gx] = underlay(row[gx], floorBg); continue; }
      if (type === 'cave' && wet[i]) {
        const settings = view.water;
        const mark = wet[i];
        const tone = mark === 3 ? settings.steamColor : settings.dripColor;
        const fg = scale(tone, 0.6 + 0.35 * bright);
        const bg = mark === 2 ? mix(floorBg, view.features.pool.background, 0.25)
          : mark === 4 ? mix(floorBg, view.features.stream.background, 0.35) : floorBg;
        row[gx] = paint(settings.dropGlyph, fg, bg);
        continue;
      }
      if (type === 'cave') {
        const h = cellHash(x, y, depth);
        const glyph = h < view.floorMarks ? view.floorGlyph : h < view.floorMarks * 1.25 ? view.rubbleGlyph : ' ';
        row[gx] = paint(glyph, scale(stratum.floor, bright * view.floor.ink), floorBg);
      } else if (type === 'crystal') {
        const f = view.features.crystal;
        const twinkle = seconds === null || view.crystalTwinkle <= 0 ? 0
          : view.crystalTwinkle * Math.max(0, Math.sin((seconds / view.crystalSeconds + cellHash(x, y, 11)) * Math.PI * 2)) ** 6;
        const alt = cellHash(x, y, 91) < f.altShare;
        row[gx] = paint(alt ? f.altGlyph : f.glyph, mix(alt ? scale(f.color, f.altColor) : f.color, [255, 255, 255], twinkle),
          mix(floorBg, f.background, f.tint));
      } else if (type === 'magma') {
        const f = view.features.magma;
        const pulse = seconds === null || view.magmaPulse <= 0 ? 0
          : view.magmaPulse * Math.sin((seconds / view.magmaSeconds + cellHash(x, y, 13)) * Math.PI * 2);
        const glyph = cellHash(x, y, 93) < f.altShare ? f.altGlyph : f.glyph;
        row[gx] = paint(glyph, scale(f.color, 1 + pulse * 0.4),
          scale(mix(f.background, f.backgroundAlt, cellHash(x, y, 95) * f.tint), 1 + pulse));
      } else if (type === 'chasm') {
        const f = view.features.chasm;
        row[gx] = paint(cellHash(x, y, 97) < f.markShare ? f.glyph : ' ', f.color, f.background);
      } else if (type === 'shrine') {
        const f = view.features.shrine;
        row[gx] = paint(f.glyph, f.color, mix(floorBg, f.background, 0.5));
      } else {
        // Corridors and any other open type keep their glyph and colour on the lit floor.
        row[gx] = underlay(row[gx], floorBg);
      }
    }
  }
}

// The glyph a terrain type is drawn with by the view (the legend's entries), or null when it draws none.
function underrealmViewGlyph(view, type) {
  if (!view) return null;
  if (type === 'cave') return view.floorGlyph;
  if (type === 'wall') return '█';
  if (type === 'drip') return view.water.dropGlyph;
  return view.features[type] ? view.features[type].glyph : null;
}

module.exports = {
  resolveUnderrealmView,
  waterBackground,
  applyUnderrealmView,
  isRevealedOpenCell,
  underrealmViewGlyph,
  exploredShare,
  terrainShape,
  stratumAt,
  floorBackground,
  rockBackground,
};
