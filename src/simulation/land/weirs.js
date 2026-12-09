'use strict';

// River weirs (FISHING.md 5.3, 14.4; `fishing.weirs.enabled`, needs `fishing.enabled`, off until measured). A weir is a
// V-shaped wattle fence across a river cell with a trap at its apex, pointing downstream; it stands in the water, so it
// is kept in `state.fishery.weirs`, not among the buildings. Weirs go only on rivers with a salmon and eel run, within
// a fishing hut's reach of a village, at most one for every `riverCells` cells of the river and `spacing` cells
// apart. In the open seasons a weir's trap fills by itself: with `runPerTick` of a passing run (sharing the run's
// `runs.share` with the huts, so weirs never empty a river) and a little between runs (`catchPerTick` of the stock's
// ratio, from the river's quota). A `weir` task empties a trap holding `emptyAt` food and lands the catch as the
// huts' does; a storm in the flood seasons breaks a weir (`breakChance` a tick), and a `weir` task mends it. Draws
// only in its own stream (the floods).

const { registerTaskProvider } = require('../economy/v2_tasks');
const { hasInputs, consumeInputs } = require('../economy/resources');
const { getFishingSettings, ensureBooks, takeFromBody, catchFactor, landFish, villageCenters, seasonName, weatherType } = require('./fishery');
const { fishBodies } = require('./fish_stocks');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));
const list = (value) => (Array.isArray(value) ? value.map(String) : []);

// The weirs' settings (`fishing.weirs`).
function getWeirSettings(config) {
  const fishing = getFishingSettings(config);
  const raw = (config && config.fishing && config.fishing.weirs) || {};
  return {
    fishing,
    enabled: fishing.enabled && raw.enabled === true,
    cost: raw.cost || {},
    buildTicks: Math.max(1, num(raw.buildTicks)),
    riverCells: Math.max(1, num(raw.riverCells)),
    spacing: Math.max(1, num(raw.spacing)),
    seasons: list(raw.seasons),
    runPerTick: Math.max(0, num(raw.runPerTick)),
    catchPerTick: Math.max(0, num(raw.catchPerTick)),
    trapCap: Math.max(0, num(raw.trapCap)),
    emptyAt: Math.max(0, num(raw.emptyAt)),
    emptyTicks: Math.max(1, num(raw.emptyTicks)),
    breakChance: clamp01(raw.breakChance),
    breakSeasons: list(raw.breakSeasons),
    repairCost: raw.repairCost || {},
    repairTicks: Math.max(1, num(raw.repairTicks)),
  };
}

function weirsOf(state) {
  return (state.fishery && Array.isArray(state.fishery.weirs)) ? state.fishery.weirs : [];
}

// Downstream along the river at a cell: -1 when the river falls to the west, 1 otherwise (the glyph's point), from
// the elevation layer (the lowest neighbouring river cell; without a fall, away from the highest).
function downstreamSide(state, config, x, y) {
  const layers = state.mapLayers;
  const { index, width, height } = fishBodies(state.terrain, config);
  if (!layers || !layers.elevation || layers.width !== width) return 1;
  const here = index[y * width + x];
  const own = layers.elevation[y * width + x];
  let low = null;
  let high = null;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx;
      const ny = y + dy;
      if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= width || ny >= height || index[ny * width + nx] !== here) continue;
      const e = layers.elevation[ny * width + nx];
      if (!low || e < low.e) low = { e, dx };
      if (!high || e > high.e) high = { e, dx };
    }
  }
  if (low && low.e < own && low.dx) return low.dx < 0 ? -1 : 1;
  if (high && high.dx) return high.dx > 0 ? -1 : 1;
  return 1;
}

// Plan the next weir: on a river with a run that still has room for one, its free cell nearest a village.
function planWeir(state, config, settings, record) {
  if (record.weirPlan || state.dwarves.length < settings.fishing.hut.minDwarves) return;
  const centers = villageCenters(state);
  if (!centers.length) return;
  const { bodies, index, width } = fishBodies(state.terrain, config);
  const weirs = weirsOf(state);
  let best = null;
  let bestDistance = Infinity;
  bodies.forEach((body, bodyIndex) => {
    if (body.kind !== 'river' || !body.run) return;
    if (weirs.filter((weir) => weir.bodyId === body.id).length >= Math.floor(body.cells / settings.riverCells)) return;
    for (let i = 0; i < index.length; i += 1) {
      if (index[i] !== bodyIndex) continue;
      const x = i % width;
      const y = (i / width) | 0;
      const distance = Math.min(...centers.map((c) => Math.abs(c.x - x) + Math.abs(c.y - y)));
      if (distance > settings.fishing.hut.reach || distance >= bestDistance) continue;
      if (weirs.some((weir) => Math.abs(weir.x - x) + Math.abs(weir.y - y) < settings.spacing)) continue;
      bestDistance = distance;
      best = { x, y, bodyId: body.id };
    }
  });
  if (best) record.weirPlan = { ...best, dir: downstreamSide(state, config, best.x, best.y) };
}

// Per tick: the traps fill in the open seasons, a storm in the flood seasons may break a weir (one draw a weir), and
// the plan.
function updateWeirs(state, config) {
  const settings = getWeirSettings(config);
  if (!settings.enabled || !state.terrain || !state.season) return;
  const record = ensureBooks(state, config, settings.fishing);
  if (!Array.isArray(record.weirs)) record.weirs = [];
  record.weirStats = record.weirStats || { built: 0, caught: 0, runFish: 0, emptied: 0, broken: 0, mended: 0 };
  const season = seasonName(state);
  const flood = weatherType(state) === 'storm' && settings.breakSeasons.includes(season);
  const open = settings.seasons.includes(season);
  const { bodies } = fishBodies(state.terrain, config);
  for (const weir of record.weirs) {
    if (flood && !weir.broken && Math.random() < settings.breakChance) {
      weir.broken = true;
      record.weirStats.broken += 1;
    }
    if (!open || weir.broken || num(weir.trap) >= settings.trapCap) continue;
    const body = bodies.find((entry) => entry.id === weir.bodyId);
    const book = body && record.books[body.id];
    if (!book || !(body.K > 0)) continue;
    const factor = catchFactor(state, config, settings.fishing, 'river');
    const room = settings.trapCap - num(weir.trap);
    const run = Math.min(room, Math.max(0, num(book.runPassing) * settings.fishing.runs.share - num(book.runTaken)), settings.runPerTick * factor);
    book.runTaken = num(book.runTaken) + run;
    const stock = takeFromBody(state, settings.fishing, book, Math.min(room - run, settings.catchPerTick * clamp01(num(book.N) / body.K) * factor));
    weir.trap = num(weir.trap) + run + stock;
    record.weirStats.caught += run + stock;
    record.weirStats.runFish += run;
  }
  if (Number(state.tick || 0) % settings.fishing.planInterval === 0) planWeir(state, config, settings, record);
}

// Weir work: build the planned weir once its wood is in store, empty a full trap, mend a broken weir.
registerTaskProvider({
  name: 'weir',
  demand(state, config) {
    const settings = getWeirSettings(config);
    if (!settings.enabled || !state.fishery) return [];
    const record = state.fishery;
    const out = [];
    const plan = record.weirPlan;
    if (plan && hasInputs(state.stockpile, settings.cost)) {
      out.push({ key: `weir:build:${plan.x},${plan.y}`, target: { x: plan.x, y: plan.y }, workTicks: settings.buildTicks, priority: 1, data: { action: 'build', x: plan.x, y: plan.y } });
    }
    for (const weir of weirsOf(state)) {
      if (weir.broken && hasInputs(state.stockpile, settings.repairCost)) {
        out.push({ key: `weir:mend:${weir.id}`, target: { x: weir.x, y: weir.y }, workTicks: settings.repairTicks, priority: 1, data: { action: 'mend', weirId: weir.id } });
      } else if (num(weir.trap) >= settings.emptyAt) {
        out.push({ key: `weir:empty:${weir.id}`, target: { x: weir.x, y: weir.y }, workTicks: settings.emptyTicks, priority: 1, data: { action: 'empty', weirId: weir.id } });
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.action === 'build') {
      const plan = state.fishery && state.fishery.weirPlan;
      return plan && plan.x === job.data.x && plan.y === job.data.y ? { x: plan.x, y: plan.y } : null;
    }
    const weir = weirsOf(state).find((entry) => entry.id === job.data.weirId);
    return weir ? { x: weir.x, y: weir.y } : null;
  },
  complete(state, config, job) {
    const settings = getWeirSettings(config);
    const record = state.fishery;
    if (!record) return;
    if (job.data.action === 'build') {
      const plan = record.weirPlan;
      if (!plan || plan.x !== job.data.x || plan.y !== job.data.y || !hasInputs(state.stockpile, settings.cost)) return;
      consumeInputs(state.stockpile, settings.cost);
      record.weirs.push({ id: `weir:${plan.x},${plan.y}`, x: plan.x, y: plan.y, bodyId: plan.bodyId, dir: plan.dir, trap: 0, broken: false });
      record.weirPlan = null;
      record.weirStats.built += 1;
      return;
    }
    const weir = weirsOf(state).find((entry) => entry.id === job.data.weirId);
    if (!weir) return;
    if (job.data.action === 'mend') {
      if (!weir.broken || !hasInputs(state.stockpile, settings.repairCost)) return;
      consumeInputs(state.stockpile, settings.repairCost);
      weir.broken = false;
      record.weirStats.mended += 1;
      return;
    }
    const catchFish = num(weir.trap);
    weir.trap = 0;
    record.weirStats.emptied += 1;
    landFish(state, config, catchFish, 'weir');
  },
});

module.exports = { getWeirSettings, updateWeirs, weirsOf, downstreamSide };
