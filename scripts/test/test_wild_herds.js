#!/usr/bin/env node
'use strict';

// Wild herd contracts. Stage 1, the map (`display.wild_herds`, src/render/map/wild_herds.js), with the herds' ranges
// off in the simulation. On two seeded games played through a year: a herd on its way is a column on its route led by the herd itself; between the migrations every route's
// stock grazes on its seasonal range (summer range in spring and summer, winter range in autumn and winter), in
// as many glyphs as its animals ask for (one per `head_per_glyph`, at most `max_glyphs`), on open land or a forest
// edge inside the map, away from what the dwarves built and use; it grazes spread out by day and rests close
// together at night; its coat is the winter one in autumn and winter, drawn on the map in the `herd_winter`
// colour; the lens names what each herd is doing in every language without a raw key; with the option off, or
// without routes, herds keep the old drawing; and the view is the same for the same state, never calls
// Math.random and never changes the state.
// Stage 2, the herds on their ranges in the simulation (`hunting.ranges`, src/simulation/land/hunting.js, E195),
// on two seeded games played three years tick by tick: every route has a summer and a winter range with a calm in
// [0, 1] and a carrying capacity within its capacity; each route's herd (on its ranges and on the move) changes
// only by what the hunters take, by the logistic growth of the spring (exactly growthRate x N x (1 - N / K), the
// growth scaled by the year's climate) and by the loss of a harsh winter (forced once); the residents stay on the
// winter range through the summer; a hunt starts only while the route's yearly quota is open; the map draws each
// group on its range; the same seed plays the same herds; and with the ranges off the routes gain no new field.

const assert = require('assert/strict');
const path = require('path');
const { loadConfig } = require('../../src/config');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { renderFrame } = require('../../src/render');
const { getColorConfig } = require('../../src/render/colors');
const { normalizeDayNight, darknessAt, midnightNear } = require('../../src/render/map/day_night');
const { wildHerdSettings, wildHerdsView, herdsAtCell } = require('../../src/render/map/wild_herds');
const { herdInfo, lensTranslator } = require('../../src/render/lens/lens_text');
const { getHuntingSettings } = require('../../src/simulation/land/hunting');
const { getLeverSetting } = require('../../src/simulation/council/levers');
const { getClimateIndex } = require('../../src/simulation/land/climate');
const { lensItems } = require('../../src/render/lens/lens_detail');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');
const SEEDS = [404, 101];
const CHECKS = [120, 360, 560, 760];
const OPEN = new Set(['pasture', 'grass', 'plain', 'fertile', 'food', 'steppe', 'hill']);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The herds' ranges in the simulation off (stage 1) or on (stage 2, with the measured hunt death chance).
function rangesOff(config) {
  config.hunting.ranges = { ...(config.hunting.ranges || {}), enabled: false };
}
function rangesOn(config) {
  config.hunting.ranges = { ...(config.hunting.ranges || {}), enabled: true };
  config.hunting.risk = { ...(config.hunting.risk || {}), deathChance: 0.01 };
}

// A seeded game at the standard size (stage 1 unless the tweak turns the ranges on).
function game(seed, tweak) {
  const config = loadConfig(CONFIG_PATH);
  config.display.terrain.seed = seed;
  rangesOff(config);
  if (tweak) tweak(config);
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  return { config, runtime, state: createInitialState(config, runtime) };
}

// Play to each check tick with a seeded Math.random, calling `visit` there.
function play(seed, visit, tweak) {
  const { config, runtime, state } = game(seed, tweak);
  const random = Math.random;
  Math.random = mulberry32(seed);
  try {
    for (const until of CHECKS) {
      while (Number(state.tick || 0) < until) stepState(state, config, runtime);
      Math.random = random;
      visit(state, config, runtime);
      Math.random = mulberry32(seed + until);
    }
  } finally {
    Math.random = random;
  }
}

// The view, checked pure: no Math.random, no state change, the same for the same state and for a copy of it.
function pureView(state, config) {
  const before = JSON.stringify(state);
  const random = Math.random;
  Math.random = () => { throw new Error('the wild herd view called Math.random'); };
  let view; let again; let copy;
  try {
    view = wildHerdsView(state, config);
    again = wildHerdsView(state, config);
    copy = wildHerdsView(JSON.parse(before), config);
  } finally {
    Math.random = random;
  }
  assert.equal(JSON.stringify(state), before, 'the view changed the state');
  assert.deepEqual(again, view, 'the view is not the same twice');
  assert.deepEqual(copy, view, 'the view differs on a copy of the state');
  return view;
}

// Steps from (x, y) to the nearest building, road, camp or summer pasture (Manhattan).
function quietAt(state, x, y) {
  let best = Infinity;
  const near = (px, py) => { best = Math.min(best, Math.abs(px - x) + Math.abs(py - y)); };
  for (const s of state.structures || []) {
    near(s.x, s.y);
    if (s.herd && s.herd.summer) near(s.herd.summer.x, s.herd.summer.y);
  }
  const roads = state.roads && state.roads.types;
  if (roads) roads.forEach((row, ry) => row && row.forEach((cell, rx) => { if (cell) near(rx, ry); }));
  for (const camp of (state.externalCamps && state.externalCamps.camps) || []) near(camp.x, camp.y);
  return best;
}

function spread(cells) {
  let total = 0; let pairs = 0;
  for (let i = 0; i < cells.length; i += 1) for (let j = i + 1; j < cells.length; j += 1) {
    total += Math.abs(cells[i].x - cells[j].x) + Math.abs(cells[i].y - cells[j].y);
    pairs += 1;
  }
  return pairs ? total / pairs : 0;
}

const seen = { migrating: 0, grazing: 0, resting: 0, summer: 0, winter: 0, stopover: 0 };

// Every herd of one check: glyphs, cells, modes, ranges and coat.
function checkView(state, config, seed) {
  const settings = wildHerdSettings(config);
  const view = pureView(state, config);
  const routes = state.hunting.routes;
  assert(routes.length > 0, `seed ${seed}: no hunting routes`);
  const season = state.season.name;
  const label = `seed ${seed} tick ${state.tick} (${season})`;
  const width = state.mapLayers.width; const height = state.mapLayers.height;
  const onMap = new Set(state.wildlife.herds.filter((herd) => herd.remaining > 0).map((herd) => herd.routeId));
  for (const route of routes) {
    if (onMap.has(route.id) || Math.floor(route.stock) < 1) continue;
    assert(view.some((herd) => herd.id === `range:${route.id}`), `${label}: the stock of ${route.id} grazes nowhere`);
  }
  for (const herd of view) {
    seen[herd.mode] += 1;
    const want = Math.min(settings.maxGlyphs, Math.ceil(herd.remaining / settings.headPerGlyph));
    assert(herd.cells.length >= 1 && herd.cells.length <= want, `${label}: ${herd.id} draws ${herd.cells.length} glyphs for ${herd.remaining} animals`);
    assert.equal(new Set(herd.cells.map((c) => `${c.x},${c.y}`)).size, herd.cells.length, `${label}: ${herd.id} draws a cell twice`);
    assert.equal(herd.coat, season === 'autumn' || season === 'winter' ? 'winter' : 'summer', `${label}: ${herd.id} coat`);
    for (const { x, y } of herd.cells) assert(x >= 0 && y >= 0 && x < width && y < height, `${label}: ${herd.id} off the map`);
    if (herd.mode === 'migrating') {
      const route = routes.find((entry) => entry.id === herd.routeId);
      assert.deepEqual(herd.cells[0], { x: herd.x, y: herd.y }, `${label}: ${herd.id} is not led by the herd`);
      for (const cell of herd.cells) assert(route.path.some((t) => t.x === cell.x && t.y === cell.y), `${label}: ${herd.id} leaves its route`);
      assert(herd.heading, `${label}: ${herd.id} has no heading`);
    }
    if (herd.mode === 'grazing' || herd.mode === 'resting') {
      seen[herd.range] += 1;
      assert.equal(herd.range, season === 'spring' || season === 'summer' ? 'summer' : 'winter', `${label}: ${herd.id} on the wrong range`);
      assert.equal(herd.cells.length, Math.min(settings.maxGlyphs, Math.ceil(herd.remaining / settings.headPerGlyph)), `${label}: ${herd.id} lacks room`);
      for (const { x, y } of herd.cells) {
        const type = state.terrain.types[y][x];
        const edge = type === 'forest' && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => OPEN.has((state.terrain.types[y + dy] || [])[x + dx]));
        assert(OPEN.has(type) || (herd.mode === 'resting' && edge), `${label}: ${herd.id} stands on ${type}`);
        const quiet = quietAt(state, x, y);
        assert(quiet >= settings.minDistance - (herd.mode === 'resting' ? 4 : 1), `${label}: ${herd.id} grazes ${quiet} steps from the dwarves`);
      }
    }
  }
  // Day and night on the ranges: spread out by day, close together at night.
  const cycle = normalizeDayNight(config);
  const base = Math.floor(state.tick / cycle.cycleTicks) * cycle.cycleTicks + (cycle.sky ? cycle.cycleTicks * 0.35 : 0);
  const midnight = midnightNear(cycle, base);
  const at = (tick) => { const copy = { ...state, tick }; return wildHerdsView(copy, config).filter((herd) => herd.range); };
  const day = at(base + 5); const night = at(midnight);
  seen.grazing += day.length;
  seen.resting += night.length;
  assert.equal(darknessAt(cycle, midnight), 1, 'the night tick is not night');
  for (const herd of day) {
    assert.equal(herd.mode, 'grazing', `${label}: ${herd.id} not grazing by day`);
    const rest = night.find((entry) => entry.id === herd.id);
    assert(rest && rest.mode === 'resting', `${label}: ${herd.id} not resting at night`);
    if (herd.cells.length > 2) assert(spread(rest.cells) < spread(herd.cells), `${label}: ${herd.id} rests no closer than it grazes`);
  }
  return view;
}

// The map draws every herd in its coat; the lens names it in every language.
function checkDrawingAndLens(state, config, runtime, view, seed) {
  const colors = getColorConfig(config);
  const random = Math.random;
  Math.random = () => { throw new Error('drawing the wild herds called Math.random'); };
  let frame;
  try {
    frame = renderFrame(state, config, runtime, {});
  } finally {
    Math.random = random;
  }
  if (view.some((herd) => herd.coat === 'winter')) {
    assert(colors.map.herd_winter && frame.includes(`${colors.map.herd_winter}${config.symbols.herd}`), `seed ${seed}: no herd in its winter coat`);
  }
  for (const herd of view.filter((entry) => entry.mode)) {
    const cell = herd.cells[herd.cells.length - 1];
    assert(herdsAtCell(view, cell.x, cell.y).some((entry) => entry.id === herd.id), `seed ${seed}: ${herd.id} not found at its cell`);
    assert(lensItems(state, cell.x, cell.y, 0, config).some((item) => item.kind === 'herd' && item.id === herd.id), `seed ${seed}: the lens misses ${herd.id}`);
    const texts = {};
    for (const language of ['en', 'it']) {
      const local = { ...config, display: { ...config.display, language } };
      const facts = herdInfo(herd, lensTranslator(local)).facts;
      assert(facts.length >= 2, `seed ${seed}: ${herd.id} says nothing of what it does`);
      for (const fact of facts) assert(!/lens\.|\{|\}/.test(fact), `seed ${seed}: raw text "${fact}"`);
      texts[language] = facts.join(' ');
    }
    assert.notEqual(texts.en, texts.it, `seed ${seed}: ${herd.id} not translated`);
  }
}

// Each route's herd: on the winter range (stock), on the summer range (away) and on the move.
function herdBook(state) {
  const moving = new Map();
  for (const herd of (state.wildlife && state.wildlife.herds) || []) if (herd.routeId) moving.set(herd.routeId, (moving.get(herd.routeId) || 0) + herd.remaining);
  return new Map(((state.hunting && state.hunting.routes) || []).map((route) => [route.id, {
    stock: Number(route.stock || 0), away: Number(route.away || 0), moving: moving.get(route.id) || 0,
    taken: Number(route.yearTaken || 0), start: Number(route.yearStart || 0),
  }]));
}

const total = (entry) => entry.stock + entry.away + entry.moving;

// Stage 2 on one seed: the herd books tick by tick for three years. Returns the counts seen.
function checkRanges(seed) {
  const random = Math.random;
  Math.random = mulberry32(seed);
  const { config, runtime, state } = game(seed, rangesOn);
  const settings = getHuntingSettings(config);
  const rs = settings.ranges;
  const seasonTicks = Number(config.seasons.durationTicks || 200);
  const seen2 = { springs: 0, harsh: 0, hunts: 0, residents: 0, groups: 0 };
  try {
    let before = herdBook(state);
    let lastSeason = state.season ? state.season.globalIndex : null;
    let forced = false;
    while (Number(state.tick || 0) < 2400) {
      // One harsh winter, forced on the last tick of the second autumn.
      const harsh = !forced && state.tick > 800 && state.season && state.season.name === 'autumn' && state.season.tickInSeason === seasonTicks;
      if (harsh) { state.climate.current.harshWinter = true; forced = true; }
      const intensityBefore = getLeverSetting(state, 'hunting.intensity', settings.intensity);
      stepState(state, config, runtime);
      const after = herdBook(state);
      const intensity = Math.max(intensityBefore, getLeverSetting(state, 'hunting.intensity', settings.intensity));
      const label = `seed ${seed} tick ${state.tick} (${state.season.name})`;
      const start = state.season.globalIndex !== lastSeason;
      lastSeason = state.season.globalIndex;
      for (const route of state.hunting.routes) {
        const was = before.get(route.id); const now = after.get(route.id);
        if (!was) continue;
        assert(route.ranges && route.ranges.summer && route.ranges.winter, `${label}: ${route.id} has no ranges`);
        for (const kind of ['summer', 'winter']) {
          const calm = route.ranges[kind].calm;
          assert(calm >= 0 && calm <= 1, `${label}: ${route.id} ${kind} calm ${calm}`);
        }
        assert(route.carrying >= 0 && route.carrying <= route.capacity + 1e-9, `${label}: ${route.id} carrying ${route.carrying} of ${route.capacity}`);
        for (const value of [now.stock, now.away, now.moving]) assert(value >= 0, `${label}: ${route.id} negative herd`);
        // The yearly quota: a hunt only while it was open.
        if (start && state.season.name === 'spring') {
          seen2.springs += 1;
          const n = was.stock + was.away + was.moving;
          const k = route.carrying;
          let growth = k > 0 ? rs.growthRate * n * (1 - n / k) : -rs.growthRate * n;
          if (growth > 0) growth *= getClimateIndex(state);
          assert(Math.abs(now.start - Math.max(0, n + growth)) < 1e-9, `${label}: ${route.id} spring herd ${now.start} for ${n} (K ${k})`);
          assert(Math.abs(total(now) - (now.start - now.taken)) < 1e-6, `${label}: ${route.id} herd ${total(now)} after the spring`);
          if (now.taken > 0) seen2.hunts += 1;
          continue;
        }
        const took = now.taken - was.taken;
        assert(took >= 0, `${label}: ${route.id} yearly take went down`);
        if (took > 0) {
          seen2.hunts += 1;
          assert(was.taken < was.start * intensity, `${label}: ${route.id} hunted with its quota closed (${was.taken} of ${was.start} x ${intensity})`);
        }
        let expected = total(was) - took;
        if (start && state.season.name === 'winter' && state.climate.current.harshWinter) {
          expected = (was.stock + was.away) * (1 - rs.harshWinterLoss) + was.moving - took;
          seen2.harsh += 1;
        }
        assert(Math.abs(total(now) - expected) < 1e-6, `${label}: ${route.id} herd ${total(now)}, expected ${expected}`);
        if (state.season.name === 'summer' && now.start >= 4) {
          assert(now.stock >= 1, `${label}: ${route.id} no resident left on the winter range`);
          seen2.residents += 1;
        }
      }
      // The map draws each group on its range.
      if (state.tick % 200 === 0) {
        const view = pureView(state, config);
        for (const route of state.hunting.routes) {
          for (const [kind, heads] of [['winter', route.stock], ['summer', route.away]]) {
            if (Math.floor(heads) < 1) continue;
            const herd = view.find((entry) => entry.id === `range:${route.id}:${kind}`);
            assert(herd && herd.range === kind && herd.remaining === Math.floor(heads), `seed ${seed} tick ${state.tick}: ${route.id} ${kind} group not drawn`);
            const site = route.ranges[kind];
            const reach = wildHerdSettings(config).grazeRadius + wildHerdSettings(config).wanderRadius * 2 + 4;
            for (const cell of herd.cells) assert(Math.abs(cell.x - site.x) + Math.abs(cell.y - site.y) <= reach, `seed ${seed}: ${route.id} ${kind} drawn off its range`);
            seen2.groups += 1;
          }
        }
      }
      before = after;
    }
  } finally {
    Math.random = random;
  }
  return { seen2, hunting: JSON.stringify(state.hunting) };
}

function main() {
  for (const seed of SEEDS) {
    play(seed, (state, config, runtime) => {
      const view = checkView(state, config, seed);
      checkDrawingAndLens(state, config, runtime, view, seed);
    });
  }
  for (const key of ['migrating', 'grazing', 'resting', 'summer', 'winter']) assert(seen[key] > 0, `no herd ${key} in the checks`);
  // The option off, or no routes: the old drawing (the herd and its fixed offsets).
  play(SEEDS[0], (state, config) => {
    const view = wildHerdsView(state, config);
    const herds = state.wildlife.herds.filter((herd) => herd.remaining > 0);
    assert.equal(view.length, herds.length, 'with the option off only the herds on the map are drawn');
    for (const herd of herds) {
      const drawn = view.find((entry) => entry.id === herd.id);
      assert.deepEqual(drawn.cells, (herd.offsets || [{ dx: 0, dy: 0 }]).map((o) => ({ x: herd.x + o.dx, y: herd.y + o.dy })));
    }
  }, (config) => { config.display.wild_herds.enabled = false; });
  const { config, state } = game(SEEDS[0]);
  state.wildlife = { herds: [{ id: 'old', x: 5, y: 5, remaining: 4, offsets: [{ dx: 0, dy: 0 }, { dx: 1, dy: 0 }] }] };
  state.hunting = { routes: [] };
  assert.deepEqual(wildHerdsView(state, config).map((herd) => herd.cells), [[{ x: 5, y: 5 }, { x: 6, y: 5 }]], 'without routes: the old drawing');
  // Stage 2: the herds on their ranges in the simulation.
  const counts = { springs: 0, harsh: 0, hunts: 0, residents: 0, groups: 0 };
  let first = null;
  for (const seed of SEEDS) {
    const { seen2, hunting } = checkRanges(seed);
    for (const key of Object.keys(counts)) counts[key] += seen2[key];
    if (first === null) first = hunting;
  }
  for (const key of Object.keys(counts)) assert(counts[key] > 0, `stage 2: no ${key} in the checks`);
  assert.equal(checkRanges(SEEDS[0]).hunting, first, 'stage 2: the same seed played other herds');
  play(SEEDS[0], (state) => {
    for (const route of state.hunting.routes) {
      for (const key of ['ranges', 'away', 'carrying', 'yearStart', 'yearTaken']) assert(!(key in route), `ranges off: ${route.id} gained ${key}`);
    }
  });
  console.log(`Wild herds: PASS columns ranges(summer ${seen.summer}, winter ${seen.winter}) glyph_counts quiet day_night coat lens(en,it) legacy purity`
    + ` | stage 2: springs ${counts.springs} harsh ${counts.harsh} hunts ${counts.hunts} residents ${counts.residents} groups ${counts.groups} replay off`);
}

main();
