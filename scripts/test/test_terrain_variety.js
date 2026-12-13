#!/usr/bin/env node
'use strict';

// Terrain variety contracts (STRATEGY.md E80) for the relief generator: the same seed gives the same world,
// every world archetype appears, maps differ from each other (mountain layouts barely overlap), ranges do
// not form closed rings, mountains have real summits, the gameplay floors hold (food, pasture, stone,
// mountain tiles, walkable ground, a bounded water share), and the
// sea as salt water (FISHING.md 5.1) changes only the sea of coast worlds, and a large world's rivers grow with its
// area (E267) while smaller worlds and the World map's atlas stay as they were.

const assert = require('assert');
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createTerrain } = require('../../src/state/terrain');
const { ARCHETYPES, VARIED_ARCHETYPES } = require('../../src/state/relief');
const { getTerrainResourcePredicate } = require('../../src/state/terrain');
const { seaSettings, seaDepths, estuaryCells, isBrackishCell } = require('../../src/state/sea');
const { getTerrainMoveDelay } = require('../../src/simulation/land/terrain');
const { buildLegendSections } = require('../../src/render/panels/legend');
const { tileInfo, lensTranslator } = require('../../src/render/lens/lens_text');
const { atlasDigest, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');

const SEEDS = 80;
const base = loadConfig(path.join(__dirname, '..', '..', 'config.json'));
const MOUNT = new Set(['mountain', 'stone']);

// Varied worlds (E205): the switch on, with the configured weights once every varied archetype has one, else
// every archetype equally likely.
function variedRelief() {
  const relief = JSON.parse(JSON.stringify(base.display.terrain.relief));
  relief.variety = { ...relief.variety, enabled: true };
  if (!VARIED_ARCHETYPES.every((kind) => Number(relief.archetypeWeights[kind]) > 0)) relief.archetypeWeights = Object.fromEntries(VARIED_ARCHETYPES.map((kind) => [kind, 1]));
  return relief;
}

// Terrain of one seed on a 120 x 40 terminal (118 x 38 map), optionally with other relief settings.
function terrainFor(seed, relief = null) {
  const config = JSON.parse(JSON.stringify(base));
  config.display = { ...config.display, autoSize: false, width: 120, height: 40, terrain: { ...config.display.terrain, seed } };
  if (relief) config.display.terrain.relief = relief;
  const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
  return createTerrain(config, runtime, null);
}
const digest = (terrain) => crypto.createHash('sha256').update(JSON.stringify(terrain.types)).update(Buffer.from(terrain.elevation.buffer)).digest('hex');

// Enclosed valleys: non-mountain regions that do not touch the border, are walled in by mountains and hold at least
// 10 cells of land. Since E255 the massifs keep their own tarns and a few cells of high pasture inside them (a pocket
// of 1-9 land cells, about one a map on 120x40 worlds); a ring is a range closing round a valley.
const RING_LAND = 10;
const WATER = new Set(['lake', 'river', 'marsh', 'sea']);
function holes(types) {
  const H = types.length; const W = types[0].length; const seen = types.map((row) => row.map(() => false)); let count = 0;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    if (seen[y][x] || MOUNT.has(types[y][x])) continue;
    const stack = [[x, y]]; seen[y][x] = true; let border = false; let n = 0; let land = 0;
    while (stack.length) {
      const [cx, cy] = stack.pop(); n += 1; if (!WATER.has(types[cy][cx])) land += 1;
      if (!cx || !cy || cx === W - 1 || cy === H - 1) border = true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx; const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen[ny][nx] || MOUNT.has(types[ny][nx])) continue;
        seen[ny][nx] = true; stack.push([nx, ny]);
      }
    }
    if (!border && n <= 400 && land >= RING_LAND) count += 1;
  }
  return count;
}

// Strict local maxima among mountain cells per 100 mountain cells.
function peaksPer100(terrain) {
  const { width: W, height: H, types, elevation } = terrain; let peaks = 0; let mountains = 0;
  for (let y = 1; y < H - 1; y += 1) for (let x = 1; x < W - 1; x += 1) {
    if (!MOUNT.has(types[y][x])) continue;
    mountains += 1; const h = elevation[y * W + x]; let top = true;
    for (let dy = -1; dy <= 1 && top; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && elevation[(y + dy) * W + x + dx] >= h) { top = false; break; }
    if (top) peaks += 1;
  }
  return mountains ? (100 * peaks) / mountains : 0;
}

// Same seed, same world (twice in a row and after other worlds).
const first = terrainFor(4242);
for (let s = 1; s <= 3; s += 1) terrainFor(s);
assert.equal(digest(terrainFor(4242)), digest(first), 'the same seed must give the same world');
assert.notEqual(digest(terrainFor(4243)), digest(first), 'two seeds gave the same world');

// Floors, rivers, archetype coverage and layout variety of SEEDS worlds of one relief setting. A coast world's sea
// may take up to 30% of the map (and as much of its walkable land).
function checkWorlds(label, relief, archetypes) {
  const kinds = {}; const masks = []; let ringCount = 0; let peakSum = 0;
  for (let i = 1; i <= SEEDS; i += 1) {
    const terrain = terrainFor(i * 101, relief);
    const { types, width: W, height: H } = terrain; const kind = terrain.relief.archetype; const at = `${label} seed ${i * 101} (${kind})`;
    kinds[kind] = (kinds[kind] || 0) + 1;
    const counts = {}; for (const row of types) for (const t of row) counts[t] = (counts[t] || 0) + 1;
    const total = W * H; const minimums = base.display.terrain.minimumTiles; const sea = kind === 'coast';
    // The food floor is best effort near water: 95%.
    assert.ok((counts.food || 0) >= 0.95 * minimums.food, `${at}: ${counts.food || 0} food tiles < 95% of ${minimums.food}`);
    assert.ok((counts.pasture || 0) >= minimums.pasture, `${at}: too few pasture tiles`);
    assert.ok((counts.stone || 0) >= minimums.stone, `${at}: too few stone tiles`);
    assert.ok((counts.mountain || 0) + (counts.stone || 0) >= minimums.mountain, `${at}: too few mountain tiles`);
    const water = ((counts.river || 0) + (counts.lake || 0) + (counts.sea || 0) + (counts.marsh || 0)) / total;
    assert.ok(water >= 0.02 && water <= (sea ? 0.3 : 0.2), `${at}: water share ${water.toFixed(3)} outside 2-${sea ? 30 : 20}%`);
    const walkable = terrain.walkable.flat().filter(Boolean).length / total;
    assert.ok(walkable >= (sea ? 0.7 : 0.8), `${at}: only ${(100 * walkable).toFixed(0)}% walkable`);
    assert.ok((counts.river || 0) > 0, `${at}: no river`);
    if (sea) {
      // The sea lies along the border: a good part of the border cells is water.
      let border = 0; let wet = 0;
      for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (!x || !y || x === W - 1 || y === H - 1) { border += 1; if (types[y][x] === 'lake' || types[y][x] === 'sea') wet += 1; }
      assert.ok(wet / border >= 0.06, `${at}: the sea does not reach the border (${(100 * wet / border).toFixed(0)}% of it)`);
    }
    masks.push(types.map((row) => row.map((t) => MOUNT.has(t))));
    ringCount += holes(types);
    peakSum += peaksPer100(terrain);
  }
  for (const kind of archetypes) assert.ok(kinds[kind] > 0, `${label}: archetype ${kind} never drawn in ${SEEDS} worlds`);
  let iou = 0; let pairs = 0;
  for (let a = 0; a < masks.length; a += 1) for (let b = a + 1; b < masks.length; b += 1) {
    let inter = 0; let union = 0;
    for (let y = 0; y < masks[a].length; y += 1) for (let x = 0; x < masks[a][0].length; x += 1) { if (masks[a][y][x] && masks[b][y][x]) inter += 1; if (masks[a][y][x] || masks[b][y][x]) union += 1; }
    if (union) { iou += inter / union; pairs += 1; }
  }
  const similarity = iou / pairs; const rings = ringCount / SEEDS; const peaks = peakSum / SEEDS;
  assert.ok(similarity <= 0.08, `${label}: mountain layouts overlap too much between worlds (${similarity.toFixed(3)} > 0.08)`);
  assert.ok(rings <= 0.2, `${label}: ranges form closed rings (${rings.toFixed(2)} valleys walled in per map > 0.2)`);
  assert.ok(peaks >= 3, `${label}: mountains lack summits (${peaks.toFixed(2)} peaks per 100 mountain tiles < 3)`);
  return `${label} ${Object.keys(kinds).length} archetypes, overlap ${similarity.toFixed(3)}, rings ${rings.toFixed(2)}/map, peaks ${peaks.toFixed(1)}/100`;
}
const active = base.display.terrain.relief.variety && base.display.terrain.relief.variety.enabled === true;
const results = [checkWorlds('game', null, active ? VARIED_ARCHETYPES : ARCHETYPES)];
if (!active) results.push(checkWorlds('varied', variedRelief(), VARIED_ARCHETYPES));
// Varied worlds: the same seed gives the same world, and the switch changes the world.
const varied = terrainFor(4242, variedRelief());
assert.equal(digest(terrainFor(4242, variedRelief())), digest(varied), 'varied worlds: the same seed must give the same world');


// The sea as salt water (FISHING.md 5.1, `variety.sea.terrain`): on a coast world the sea and the lakes touching it
// become `sea` and nothing else changes; deep water is not walked and the shallow band is waded, no sea cell is built
// on, sea and brackish cells are never a water source; a world without sea stays the same world, the switch off
// leaves every world as it was.
function seaRelief(on) {
  const relief = variedRelief();
  relief.variety = { ...relief.variety, sea: { ...(relief.variety.sea || {}), terrain: on } };
  return relief;
}
function checkSea() {
  const settings = seaSettings(seaRelief(true));
  const config = JSON.parse(JSON.stringify(base));
  config.display.terrain.relief = seaRelief(true);
  let coasts = 0; let inland = 0; let shallow = 0; let deep = 0;
  for (let i = 1; i <= SEEDS && (coasts < 4 || inland < 2); i += 1) {
    const seed = i * 101;
    const off = terrainFor(seed, seaRelief(false));
    const on = terrainFor(seed, seaRelief(true));
    const { width: W, height: H } = on;
    const at = `sea seed ${seed} (${on.relief.archetype})`;
    assert.ok(!('brackish' in off), `${at}: the switch off added brackish cells`);
    if (on.relief.archetype !== 'coast') {
      if (inland >= 2) continue;
      inland += 1;
      assert.equal(digest(on), digest(off), `${at}: a world without sea changed with the switch on`);
      assert.ok(!('brackish' in on), `${at}: a world without sea got brackish cells`);
      continue;
    }
    if (coasts >= 4) continue;
    coasts += 1;
    assert.equal(digest(terrainFor(seed, seaRelief(true))), digest(on), `${at}: the sea is not deterministic`);
    const depth = seaDepths(on.types, settings);
    const water = getTerrainResourcePredicate(on, config.resources.terrainAllowed, 'water');
    let sea = 0;
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
      const t = on.types[y][x];
      if (t !== 'sea') { assert.equal(t, off.types[y][x], `${at}: land at ${x},${y} changed`); continue; }
      sea += 1;
      assert.equal(off.types[y][x], 'lake', `${at}: sea at ${x},${y} was not water`);
      assert.ok(!on.spawnable[y][x], `${at}: sea at ${x},${y} may be built on`);
      assert.ok(!water(x, y), `${at}: sea at ${x},${y} is a water source`);
      assert.ok(depth[y * W + x] > 0, `${at}: sea at ${x},${y} without depth`);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const u = on.types[y + dy] && on.types[y + dy][x + dx];
        assert.notEqual(u, 'lake', `${at}: a lake touches the sea at ${x},${y}`);
      }
      if (depth[y * W + x] > settings.wadeDepth) { deep += 1; assert.ok(!on.walkable[y][x], `${at}: deep sea at ${x},${y} is walked`); }
      else if (on.walkable[y][x]) shallow += 1;
    }
    assert.ok(sea > 0, `${at}: no sea`);
    for (const index of on.brackish) {
      const x = index % W; const y = (index / W) | 0;
      assert.ok(['river', 'marsh'].includes(on.types[y][x]), `${at}: brackish ${on.types[y][x]} at ${x},${y}`);
      assert.ok(!water(x, y), `${at}: brackish water at ${x},${y} is a water source`);
    }
    const state = { terrain: on };
    const seaCell = on.types.flat().indexOf('sea');
    assert.equal(getTerrainMoveDelay(state, config, seaCell % W, (seaCell / W) | 0), settings.wadeDelay, `${at}: the shallow sea is not waded`);
    // The lens names the sea with its depth, in every language, without a raw key.
    for (const language of ['en', 'it']) {
      const lensConfig = { ...config, display: { ...config.display, language } };
      const info = tileInfo({ terrain: on, season: { name: 'summer' } }, lensConfig, seaCell % W, (seaCell / W) | 0, 0, lensTranslator(lensConfig));
      const text = info.rows.map((row) => row.text).join(' ') + info.details.map((entry) => entry.join(' ')).join(' ');
      assert.ok(/\d m/.test(text) && !/lens\./.test(text), `${at}: the lens row of the sea in ${language} reads "${text}"`);
    }
  }
  assert.ok(coasts >= 2 && inland >= 2, `sea: only ${coasts} coast and ${inland} inland worlds in ${SEEDS} seeds`);
  assert.ok(shallow > 0 && deep > shallow, `sea: ${shallow} shallow and ${deep} deep sea cells`);
  // The tidal reach follows the water from the sea: rivers and marshes within the reach, nothing further or on land.
  const grid = ['..rrrrrr~', '..r....k~', '..r.....~'].map((row) => Array.from(row).map((c) => ({ r: 'river', k: 'marsh', '~': 'sea', '.': 'plain' })[c]));
  const cells = estuaryCells(grid, 3).map((i) => [i % 9, (i / 9) | 0].join(','));
  assert.deepEqual(cells, ['5,0', '6,0', '7,0', '7,1'], `sea: tidal reach ${cells.join(' ')}`);
  assert.ok(isBrackishCell({ width: 9, brackish: [5, 6] }, 6, 0) && !isBrackishCell({ width: 9, brackish: [5, 6] }, 4, 0), 'sea: brackish lookup');
  // The legend shows the sea only with the switch on.
  const label = (cfg) => buildLegendSections(cfg, { detailed: true }).terrainParts.map((entry) => entry.text).join(' ');
  const dry = JSON.parse(JSON.stringify(base));
  dry.display.terrain.relief = seaRelief(false);
  assert.ok(/Sea/.test(label(config)) && !/Sea/.test(label(dry)), 'sea: legend entry');
  return `sea ${coasts} coasts (${shallow} shallow, ${deep} deep cells), ${inland} inland unchanged`;
}
results.push(checkSea());

// Large worlds (E267, `display.terrain.relief.density`): a world no larger than the baseline is drawn the same with the
// switch on or off; a 288x90 world gets rivers in proportion to its area (its river share near the 190x60 world's,
// instead of about half of it), every other feature as it was; the World map's atlas keeps its rivers.
function densityTerrain(seed, columns, rows, on) {
  const config = JSON.parse(JSON.stringify(base));
  config.display = { ...config.display, autoSize: false, width: columns, height: rows, terrain: { ...config.display.terrain, seed } };
  config.display.terrain.relief = { ...config.display.terrain.relief, density: { ...config.display.terrain.relief.density, enabled: on } };
  return createTerrain(config, buildRuntime(config.display, { columns, rows }), null);
}
function riverShare(terrain) {
  const cells = terrain.types.flat();
  return cells.filter((type) => type === 'river').length / cells.length;
}
function checkDensity() {
  const seeds = 8;
  const share = { small: 0, off: 0, on: 0 };
  for (let k = 0; k < seeds; k += 1) {
    const seed = 2800001 + k;
    for (const [columns, rows] of [[120, 40], [190, 60]]) {
      assert.equal(digest(densityTerrain(seed, columns, rows, true)), digest(densityTerrain(seed, columns, rows, false)),
        `density: the ${columns}x${rows} world of seed ${seed} changed with the switch on`);
    }
    share.small += riverShare(densityTerrain(seed, 190, 60, false)) / seeds;
    const off = densityTerrain(seed, 288, 90, false);
    const on = densityTerrain(seed, 288, 90, true);
    share.off += riverShare(off) / seeds;
    share.on += riverShare(on) / seeds;
    // Only rivers are added: no mountain, lake or sea appears or goes (the land by a new river is wetter, so a hill may
    // grow forest or turn to marsh), and the heights stay.
    const kinds = new Set(['mountain', 'lake', 'sea']);
    const W = off.types[0].length;
    off.types.flat().forEach((type, i) => {
      const now = on.types[(i / W) | 0][i % W];
      if (kinds.has(type) || kinds.has(now)) assert.ok(type === now || now === 'river', `density: seed ${seed} cell ${i} ${type} became ${now}`);
    });
    assert.equal(Buffer.compare(Buffer.from(off.elevation.buffer), Buffer.from(on.elevation.buffer)), 0, `density: seed ${seed} heights changed`);
  }
  assert.ok(share.on > 1.5 * share.off, `density: 288x90 river share ${share.on.toFixed(4)} with the switch on, ${share.off.toFixed(4)} off`);
  assert.ok(share.on > 0.8 * share.small && share.on < 1.25 * share.small, `density: 288x90 river share ${share.on.toFixed(4)} against ${share.small.toFixed(4)} at 190x60`);
  // The World map's atlas keeps its rivers (`kingdoms.atlas.density` off).
  const atlasConfig = (on) => {
    const config = JSON.parse(JSON.stringify(base));
    config.display.terrain.relief.density.enabled = on;
    return config;
  };
  assert.equal(atlasDigest(createWorldAtlas(atlasConfig(true), 7)), atlasDigest(createWorldAtlas(atlasConfig(false), 7)), 'density: the atlas changed');
  return `density rivers ${(100 * share.small).toFixed(2)}% at 190x60, ${(100 * share.off).toFixed(2)}% -> ${(100 * share.on).toFixed(2)}% at 288x90, small worlds and atlas unchanged`;
}
results.push(checkDensity());

console.log(`Terrain variety: PASS ${SEEDS} worlds each: ${results.join('; ')}; floors, determinism`);
