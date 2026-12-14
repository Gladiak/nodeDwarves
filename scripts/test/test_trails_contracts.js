#!/usr/bin/env node
'use strict';

// Cart tracks and footpaths contracts (`display.trails`, src/render/map/trails.js, E272): scenery of the surface map.
// On seeded worlds with a road, a village beside it, a village far from it and outlying buildings: a cart track joins
// the far village to the road, the logging camp, the watchtower and the fishing hut get a trail unless one passes
// near them, the farm beside the road gets none; every group of trail cells touches a road or a village centre and starts at a
// village or a building it serves; no trail lies on a building or on ground it may not cross (a ford only on a river,
// without a glyph). The plan is a pure function of the terrain, the roads, the buildings and the settings (the cached
// plan equal to a fresh one, a new plan when a building is added, the older trails kept when an outlying building is
// added after them); drawing changes only trail cells (never a road), nothing is drawn with the option off or below
// ground; the lens and the legend name them in English and Italian without a raw key; nothing calls Math.random or
// changes the state; the classic glyph set gives CP437 trail glyphs.

const assert = require('assert/strict');
const path = require('path');
const { loadConfig } = require('../../src/config');
const { getColorConfig } = require('../../src/render/colors');
const { buildGridBase } = require('../../src/render/map/grid');
const { createInitialState } = require('../../src/state');
const { applyGlyphSet } = require('../../src/session/glyph_set');
const trails = require('../../src/render/map/trails');
const { tileInfo, lensTranslator } = require('../../src/render/lens/lens_text');
const { buildLegendSections } = require('../../src/render/panels/legend');
const { recordTrailBirths } = require('../../src/simulation/economy/trail_births');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');
const SEEDS = [101, 222, 8888, 4242];
const RUNTIME = { gridWidth: 150, gridHeight: 45 };
const OPEN = new Set(['plain', 'grass', 'fertile', 'food', 'pasture', 'steppe']);
const strip = (cell) => String(cell).replace(/\x1b\[[0-9;]*m/g, '');
const CP437 = new Set([...' ☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂'
  + 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■']);

// The default config with a world seed and the weather still.
function configFor(seed, tweak) {
  const config = loadConfig(CONFIG_PATH);
  config.display.terrain.seed = seed;
  if (config.display.weather_effects) config.display.weather_effects.enabled = false;
  if (tweak) tweak(config);
  return config;
}

// The comparable parts of a state (the trails may read but never write them).
function stateDigest(state) {
  return JSON.stringify({ terrain: state.terrain, roads: state.roads, structures: state.structures, villages: state.villages,
    season: state.season, keys: Object.keys(state).sort(), ui: state.ui });
}

// Chebyshev distance between two cells.
const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// A seeded world laid out for the trails: a road through a village centre, a second village far from it and, far from
// both, a logging camp, a watchtower and a fishing hut; a farm beside the road. Sites are open land of the largest
// region reached from the road, picked in a fixed order.
function layout(seed) {
  const config = configFor(seed);
  const state = createInitialState(config, RUNTIME);
  const { width, height, types } = state.terrain;
  const open = (x, y) => x >= 0 && y >= 0 && x < width && y < height && OPEN.has(types[y][x]);
  // Founding outside a game session places the mine and the ruins' entrance with Math.random: the suite lays out its
  // own buildings only, so every run plans the same trails.
  state.structures = [];
  const taken = new Set();
  let centre = null;
  for (let r = 0; r < Math.max(width, height) && !centre; r += 1) {
    for (let dy = -r; dy <= r && !centre; dy += 1) {
      for (let dx = -r; dx <= r && !centre; dx += 1) {
        const x = Math.floor(width / 2) + dx;
        const y = Math.floor(height / 2) + dy;
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        let run = 0;
        for (let k = -8; k <= 8; k += 1) run += open(x + k, y) ? 1 : 0;
        if (run === 17) centre = { x, y };
      }
    }
  }
  assert(centre, `seed ${seed}: no open stretch for a road`);
  const roads = state.roads;
  for (let k = -8; k <= 8; k += 1) roads.types[centre.y][centre.x + k] = 'road';
  // Open cells reached from the road over land the trails may cross, nearest first by steps.
  const reach = new Map([[`${centre.x},${centre.y}`, 0]]);
  const queue = [centre];
  const crossable = new Set([...Object.keys(config.display.trails.costs.terrain)]);
  while (queue.length) {
    const cell = queue.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = cell.x + dx;
      const y = cell.y + dy;
      if (x < 0 || y < 0 || x >= width || y >= height || reach.has(`${x},${y}`) || !crossable.has(types[y][x])) continue;
      reach.set(`${x},${y}`, reach.get(`${cell.x},${cell.y}`) + 1);
      queue.push({ x, y });
    }
  }
  const sites = [...reach.keys()].map((key) => { const [x, y] = key.split(',').map(Number); return { x, y }; })
    .filter(({ x, y }) => open(x, y) && !taken.has(`${x},${y}`));
  const roadCells = Array.from({ length: 17 }, (_, k) => ({ x: centre.x + k - 8, y: centre.y }));
  const fromRoad = (site) => Math.min(...roadCells.map((cell) => cheb(cell, site)));
  const pick = (test, used) => sites.find((site) => test(site) && used.every((other) => cheb(other, site) >= 8)) || null;
  const used = [];
  const far = pick((site) => fromRoad(site) >= 18 && fromRoad(site) <= 30, used);
  assert(far, `seed ${seed}: no site for a far village`);
  used.push(far);
  const camp = pick((site) => fromRoad(site) >= 10 && fromRoad(site) <= 22, used);
  used.push(camp);
  const tower = pick((site) => fromRoad(site) >= 10 && fromRoad(site) <= 22, used);
  used.push(tower);
  const hut = pick((site) => fromRoad(site) >= 6 && fromRoad(site) <= 16, used);
  assert(camp && tower && hut, `seed ${seed}: no sites for the outlying buildings`);
  const farm = { x: centre.x + 3, y: centre.y + 1 };
  state.villages = [{ id: 1, center: { ...centre } }, { id: 2, center: { ...far } }];
  state.structures = [
    { id: 'house_1', type: 'house', x: centre.x - 2, y: centre.y - 1 },
    { id: 'farm_1', type: 'farm', x: farm.x, y: farm.y },
    { id: 'sawmill_1', type: 'sawmill', x: camp.x, y: camp.y },
    { id: 'watchtower_1', type: 'watchtower', x: tower.x, y: tower.y },
    { id: 'fishing_hut_1', type: 'fishing_hut', x: hut.x, y: hut.y }];
  return { config, state, centre, far, camp, tower, hut, farm };
}

// The 4-connected groups of trail cells of a plan.
function groupsOf(plan) {
  const seen = new Uint8Array(plan.kind.length);
  const groups = [];
  for (let start = 0; start < plan.kind.length; start += 1) {
    if (!plan.kind[start] || seen[start]) continue;
    const group = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const cell = stack.pop();
      group.push(cell);
      const x = cell % plan.width;
      for (const next of [x > 0 ? cell - 1 : -1, x < plan.width - 1 ? cell + 1 : -1, cell - plan.width, cell + plan.width]) {
        if (next < 0 || next >= plan.kind.length || seen[next] || !plan.kind[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    groups.push(group);
  }
  return groups;
}

// The cells next to a group (4-connected).
function borderOf(plan, group) {
  const out = new Set();
  for (const cell of group) {
    const x = cell % plan.width;
    for (const next of [x > 0 ? cell - 1 : -1, x < plan.width - 1 ? cell + 1 : -1, cell - plan.width, cell + plan.width]) {
      if (next >= 0 && next < plan.kind.length && !plan.kind[next]) out.add(next);
    }
  }
  return out;
}

// Settings: on by default, off with the switch or with both kinds off.
function validateSettings() {
  const config = configFor(SEEDS[0]);
  const settings = trails.trailsSettings(config);
  assert(settings && settings.tracks && settings.footpaths, 'the trails are on by default with tracks and footpaths');
  for (const symbols of [settings.tracks.symbols, settings.footpaths.symbols]) {
    for (const glyph of Object.values(symbols)) assert.equal([...glyph].length, 1, `trail glyph ${glyph} is not one character`);
  }
  assert.equal(trails.trailsSettings(configFor(SEEDS[0], (c) => { c.display.trails.enabled = false; })), null, 'off still gives settings');
  assert.equal(trails.trailsSettings(configFor(SEEDS[0], (c) => {
    c.display.trails.tracks.enabled = false;
    c.display.trails.footpaths.enabled = false;
  })), null, 'both kinds off still give settings');
  // The classic glyph set draws every trail with CP437 characters.
  const classic = configFor(SEEDS[0], (c) => { c.display.glyph_set = 'classic'; });
  const glyphs = trails.trailsGlyphs(applyGlyphSet(classic));
  for (const [kind, symbols] of Object.entries(glyphs)) {
    for (const glyph of Object.values(symbols)) assert(CP437.has(glyph), `classic ${kind} glyph ${glyph} is not CP437`);
  }
}

// Plans: the far village and the logging camp by a cart track, the watchtower and the hut by footpaths, the farm
// beside the road by nothing; every group joined to a road or a village centre and to what it serves; never on a
// building or on ground it may not cross; pure and cached.
function validatePlans() {
  const totals = { track: 0, footpath: 0 };
  for (const seed of SEEDS) {
    const { config, state, centre, far, camp, tower, hut, farm } = layout(seed);
    const settings = trails.trailsSettings(config);
    const before = stateDigest(state);
    const random = Math.random;
    Math.random = () => { throw new Error('planning the trails called Math.random'); };
    let plan;
    let fresh;
    try {
      plan = trails.getTrailsPlan(state, config);
      fresh = trails.planTrails({ width: state.roads.width, height: state.roads.height, terrain: state.terrain.types,
        roads: state.roads.types, structures: state.structures, villages: state.villages }, settings);
    } finally {
      Math.random = random;
    }
    assert(plan, `seed ${seed}: no plan`);
    assert.deepEqual([...fresh.kind], [...plan.kind], `seed ${seed}: the cached plan differs from a fresh one`);
    assert.equal(trails.getTrailsPlan(state, config), plan, `seed ${seed}: the plan is not cached`);
    assert.equal(stateDigest(state), before, `seed ${seed}: planning changed the state`);
    const kindAt = (site) => plan.kind[site.y * plan.width + site.x];
    const leadsOf = (type) => [...plan.leads.values()].filter((serves) => serves.type === type).length;
    assert(leadsOf('village') > 0, `seed ${seed}: no cart track to the far village`);
    assert.equal(leadsOf('farm'), 0, `seed ${seed}: a footpath to the farm beside the road`);
    // The far village has a track beside it; the camp, the tower and the hut each a trail beside them, or a road,
    // a village centre or a trail laid before them within the reach that spares them one.
    const besideTrail = ({ x, y }) => [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].some(([nx, ny]) => plan.kind[ny * plan.width + nx]);
    const near = (site, reach) => {
      for (let y = site.y - reach; y <= site.y + reach; y += 1) {
        for (let x = site.x - reach; x <= site.x + reach; x += 1) {
          if (x < 0 || y < 0 || x >= plan.width || y >= plan.height) continue;
          if (plan.kind[y * plan.width + x] || state.roads.types[y][x]) return true;
          if (state.villages.some((village) => village.center.x === x && village.center.y === y)) return true;
        }
      }
      return false;
    };
    assert(besideTrail(far), `seed ${seed}: no track leaves the far village`);
    for (const [site, reach] of [[camp, settings.tracks.reach], [tower, settings.footpaths.reach], [hut, settings.footpaths.reach]]) {
      assert(besideTrail(site) || near(site, reach), `seed ${seed}: the building at ${site.x},${site.y} is left alone`);
    }
    for (const site of [centre, far, camp, tower, hut, farm]) assert.equal(kindAt(site), 0, `seed ${seed}: a trail on a building or centre`);
    const roadCell = (cell) => Boolean(state.roads.types[Math.floor(cell / plan.width)][cell % plan.width]);
    const centres = new Set(state.villages.map((village) => village.center.y * plan.width + village.center.x));
    const served = new Set(state.structures.map((entry) => entry.y * plan.width + entry.x));
    const crossable = new Set([...Object.keys(settings.costs.terrain), ...settings.fordTerrain]);
    for (const group of groupsOf(plan)) {
      const border = borderOf(plan, group);
      assert([...border].some((cell) => roadCell(cell) || centres.has(cell)), `seed ${seed}: a trail touches no road and no village`);
      assert([...border].some((cell) => centres.has(cell) || served.has(cell)), `seed ${seed}: a trail serves nothing`);
      for (const cell of group) {
        const type = state.terrain.types[Math.floor(cell / plan.width)][cell % plan.width];
        assert(crossable.has(type), `seed ${seed}: a trail on ${type}`);
        assert(!roadCell(cell), `seed ${seed}: a trail on a road`);
        const glyph = plan.glyphs.get(cell);
        if (settings.fordTerrain.includes(type)) assert.equal(glyph, undefined, `seed ${seed}: a ford with a glyph`);
        else {
          const symbols = plan.kind[cell] === trails.KIND_TRACK ? settings.tracks.symbols : settings.footpaths.symbols;
          assert(glyph && Object.values(symbols).includes(glyph.symbol), `seed ${seed}: a trail cell without its glyph`);
          assert.equal(glyph.colorKey, trails.COLOR_KEYS[plan.kind[cell]], `seed ${seed}: a trail cell's colour key`);
        }
        totals[plan.kind[cell] === trails.KIND_TRACK ? 'track' : 'footpath'] += 1;
      }
    }
    for (const entry of state.structures) {
      if (entry.type !== 'field') assert.equal(plan.kind[entry.y * plan.width + entry.x], 0, `seed ${seed}: a trail on a ${entry.type}`);
    }
    // A new building is a new plan; an outlying building added later keeps the older trails where they were.
    const wider = sitesAway(state, plan, [centre, far, camp, tower, hut]);
    state.structures.push({ id: 'watchtower_2', type: 'watchtower', x: wider.x, y: wider.y });
    const later = trails.getTrailsPlan(state, config);
    assert.notEqual(later, plan, `seed ${seed}: adding a building kept the old plan`);
    for (let cell = 0; cell < plan.kind.length; cell += 1) {
      if (plan.kind[cell]) assert.equal(later.kind[cell], plan.kind[cell], `seed ${seed}: a later watchtower moved an older trail`);
    }
  }
  assert(totals.track > 0 && totals.footpath > 0, 'no tracks or no footpaths over the worlds');
  return totals;
}

// An open cell far from the given sites and from every trail, for a later building.
function sitesAway(state, plan, sites) {
  const { width, height, types } = state.terrain;
  for (let y = 2; y < height - 2; y += 1) {
    for (let x = 2; x < width - 2; x += 1) {
      if (!OPEN.has(types[y][x]) || plan.kind[y * width + x]) continue;
      if (sites.every((site) => cheb(site, { x, y }) >= 6)) return { x, y };
    }
  }
  throw new Error('no free site for a later building');
}

// Drawing: only trail cells change, never a road; fords keep the river; off and below ground nothing.
function validateDrawing() {
  const worlds = SEEDS.slice(0, 2).map((seed) => ({ seed, ...layout(seed) }));
  const random = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls += 1; return random(); };
  try {
    for (const { seed, config, state } of worlds) {
      const palette = getColorConfig(config);
      const before = stateDigest(state);
      const on = buildGridBase(state, config, RUNTIME, palette, '.', {});
      const offConfig = configFor(seed, (c) => { c.display.trails.enabled = false; });
      assert.equal(trails.trailsView(state, offConfig), null, 'trails off still give a view');
      const off = buildGridBase(state, offConfig, RUNTIME, palette, '.', {});
      const view = trails.trailsView(state, config);
      let drawn = 0;
      for (let y = 0; y < RUNTIME.gridHeight; y += 1) {
        for (let x = 0; x < RUNTIME.gridWidth; x += 1) {
          const cell = trails.trailCell(view, x, y);
          if (!cell) {
            assert.equal(on[y][x], off[y][x], `seed ${seed}: trails changed a cell off their plan at ${x},${y}`);
            continue;
          }
          drawn += 1;
          assert.equal(strip(on[y][x]), cell.symbol, `seed ${seed}: trail glyph missing at ${x},${y}`);
          if (palette.enabled !== false) assert(on[y][x].startsWith(palette.map[cell.colorKey]), `seed ${seed}: trail colour missing at ${x},${y}`);
        }
      }
      assert(drawn > 0, `seed ${seed}: no trail drawn`);
      assert.equal(stateDigest(state), before, `seed ${seed}: drawing the trails changed the state`);
      if (state.underrealm) {
        const saved = { ...state.underrealm };
        state.underrealm.enabled = true;
        state.underrealm.maxUnlockedDepth = Math.max(1, Number(saved.maxUnlockedDepth) || 0);
        state.underrealm.activeDepth = 1;
        assert.deepEqual(buildGridBase(state, config, RUNTIME, palette, '.', {}), buildGridBase(state, offConfig, RUNTIME, palette, '.', {}),
          `seed ${seed}: trails drawn below ground`);
        Object.assign(state.underrealm, saved);
      }
    }
  } finally {
    Math.random = random;
  }
  assert.equal(randomCalls, 0, `planning or drawing the trails called Math.random ${randomCalls} times`);
}

// The lens names the trail under the cursor and what it leads to; the legend lists both kinds; English and Italian.
function validateText() {
  const { state } = layout(SEEDS[0]);
  for (const language of ['en', 'it']) {
    const config = configFor(SEEDS[0], (c) => { c.display.language = language; });
    const plan = trails.getTrailsPlan(state, config);
    const kinds = new Set();
    for (const [cell] of plan.leads) {
      const x = cell % plan.width;
      const y = Math.floor(cell / plan.width);
      const at = trails.trailAt(state, config, x, y);
      if (!at || kinds.has(`${at.kind}:${at.leadsTo}`)) continue;
      kinds.add(`${at.kind}:${at.leadsTo}`);
      const info = tileInfo(state, config, x, y, 0, lensTranslator(config));
      const text = JSON.stringify(info);
      assert(!/lens\.(trails|detail)|\{target\}|\{name\}/.test(text), `${language}: raw lens key on a ${at.kind}`);
      const word = at.kind === 'track' ? (language === 'it' ? 'Sterrata' : 'Cart track') : (language === 'it' ? 'Sentiero' : 'Footpath');
      assert(info.rows.some((row) => row.text.includes(word)), `${language}: the lens does not name the ${at.kind}`);
      assert(info.details.some(([label]) => label === (language === 'it' ? 'Tracciato' : 'Trail')), `${language}: no trail detail`);
    }
    assert(kinds.size >= 3, `${language}: too few kinds of trail under the lens (${[...kinds].join(', ')})`);
    const legend = JSON.stringify(buildLegendSections(config, { color: false }));
    for (const word of language === 'it' ? ['Sterrata', 'Sentiero'] : ['CartTrack', 'Footpath']) {
      assert(legend.includes(word), `${language}: the legend misses ${word}`);
    }
  }
  const offConfig = configFor(SEEDS[0], (c) => { c.display.trails.enabled = false; });
  const legendOff = JSON.stringify(buildLegendSections(offConfig, { color: false }));
  assert(!legendOff.includes('Footpath') && !legendOff.includes('CartTrack'), 'the legend lists trails with the option off');
  const plan = trails.getTrailsPlan(state, configFor(SEEDS[0]));
  const [cell] = plan.leads.keys();
  assert.equal(trails.trailAt(state, offConfig, cell % plan.width, Math.floor(cell / plan.width)), null, 'the lens names trails with the option off');
}

// The trails' growth (`display.trails.growth`): the simulation records when each source appeared (a source standing
// when the record began drawn whole), and a trail grows from its source a cell every `ticks_per_cell`, its newest
// `trodden_ticks` of cells trodden (the trodden glyph in the faint colour), the rest of the plan's glyphs; nothing
// with the growth off; pure, free of Math.random and of state changes.
function validateGrowth() {
  const { config, state } = layout(SEEDS[0]);
  const growth = config.display.trails.growth;
  const plan = trails.getTrailsPlan(state, config);
  assert.equal(trails.trailsView(state, config), plan, 'without a record every trail is whole');
  // The recorder: the sources standing at its first call whole, a new one born at its tick, a gone one forgotten.
  state.structureCounter = state.structures.length;
  state.tick = 0;
  recordTrailBirths(state, config);
  const keys = Object.keys(state.trails.born).sort();
  assert.deepEqual(keys, ['s:fishing_hut_1', 's:sawmill_1', 's:watchtower_1', 'v:1', 'v:2', 's:farm_1'].sort(), 'the sources recorded');
  assert(Object.values(state.trails.born).every((tick) => tick === null), 'sources standing at the first record are whole');
  assert.equal(trails.trailsView(state, config).glyphs.size, plan.glyphs.size, 'whole trails drawn whole');
  state.tick = 40;
  state.structures.push({ id: 'lodge_9', type: 'lodge', x: 0, y: 0 });
  state.structureCounter += 1;
  recordTrailBirths(state, config);
  assert.equal(state.trails.born['s:lodge_9'], 40, 'a new source born at its tick');
  state.structures.pop();
  state.structureCounter += 1;
  recordTrailBirths(state, config);
  assert(!('s:lodge_9' in state.trails.born), 'a source gone forgotten');
  const offConfig = configFor(SEEDS[0], (c) => { c.display.trails.growth.enabled = false; });
  const bare = { ...state, trails: undefined };
  recordTrailBirths(bare, offConfig);
  assert.equal(bare.trails, undefined, 'no record with the growth off');
  // Every trail born at tick 100: at each later tick a prefix of each trail, trodden at its tip.
  const born = Object.fromEntries(Object.keys(state.trails.born).map((key) => [key, 100]));
  state.trails = { signature: 'contract', born };
  const pace = { track: growth.ticks_per_cell.track, footpath: growth.ticks_per_cell.footpath };
  const longest = Math.max(...[...plan.leads.values()].map((lead) => lead.index));
  const random = Math.random;
  Math.random = () => { throw new Error('the growth drew Math.random'); };
  try {
    let sawTrodden = false;
    let sawHidden = false;
    for (const elapsed of [0, 7, 20, 45, 90, 160, longest * Math.max(pace.track, pace.footpath) + growth.trodden_ticks]) {
      state.tick = 100 + elapsed;
      const before = stateDigest(state);
      const view = trails.trailsView(state, config);
      assert.equal(trails.trailsView(state, config), view, 'the same tick the same view');
      for (const [cell, lead] of plan.leads) {
        const kind = plan.kind[cell] === trails.KIND_TRACK ? 'track' : 'footpath';
        const age = elapsed - lead.index * pace[kind];
        const glyph = view.glyphs.get(cell);
        if (age < 0) {
          sawHidden = true;
          assert(!glyph && !view.kind[cell], `cell ${cell} drawn ${-age} ticks before its trail reaches it`);
        } else if (age < growth.trodden_ticks) {
          if (!plan.glyphs.has(cell)) continue;
          sawTrodden = true;
          assert.equal(glyph.symbol, growth.trodden_symbol, `cell ${cell} not trodden`);
          assert.equal(glyph.colorKey, trails.TRODDEN_KEYS[plan.kind[cell]], `cell ${cell} not in the trodden colour`);
        } else {
          assert.equal(glyph, plan.glyphs.get(cell), `cell ${cell} not whole once trodden long enough`);
        }
      }
      assert.equal(stateDigest(state), before, 'the growth changed the state');
    }
    assert(sawTrodden && sawHidden, 'the growth never showed a trodden tip or an unreached cell');
    assert.equal(trails.trailsView(state, config).glyphs.size, plan.glyphs.size, 'grown trails drawn whole');
    state.tick = 110;
    assert.equal(trails.trailsView(state, offConfig), trails.getTrailsPlan(state, offConfig), 'the growth off draws the plan');
  } finally {
    Math.random = random;
  }
  for (const [language, word] of [['en', 'TroddenTrail'], ['it', 'Sentiero appena calpestato']]) {
    const legend = JSON.stringify(buildLegendSections(configFor(SEEDS[0], (c) => { c.display.language = language; }), { color: false }));
    assert(legend.includes(word), `${language}: the legend misses the trodden trail`);
  }
  assert(!JSON.stringify(buildLegendSections(offConfig, { color: false })).includes('TroddenTrail'), 'the trodden trail in the legend with the growth off');
}

validateSettings();
const totals = validatePlans();
validateDrawing();
validateText();
validateGrowth();
console.log(`Trails contracts: PASS settings classic_cp437 tracks(${totals.track}) footpaths(${totals.footpath}) joined served ground pure cached stable draw_only_plan off underground lens legend growth RNG_purity read_only`);
