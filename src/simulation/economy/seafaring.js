'use strict';

// Sea fishing, the lighthouse and the salt pans (FISHING.md 5.4, 5.5, 5.7; `fishing.boats.enabled`,
// `fishing.lighthouse.enabled`, `salt.enabled`, all needing `fishing.enabled` and off until measured). The first
// village is rarely by the sea, so once the colony has `hamlet.minDwarves` dwarves and no settlement lies within
// `hamlet.seaReach` of the sea, the outpost planner is handed a fishing hamlet on the shore (by fresh water when it
// can, the nearest such shore to the colony). A village by the sea gets a jetty on its shore (glyph by the side the
// sea lies on), builders build boats at it (`perJetty` at most, as many as the fishery's share of the food asks), and
// providers crew them: a `sail` task is one crew member's trip, out to the on-map sea or, with `boats.offshore`, to
// the grounds beyond the map's edge (longer trips), the catch per hour falling with the ground's stock. No boat leaves
// in a storm; each trip carries a loss risk by the weather of its return (a storm that caught the boat out the
// worst), lowered by seafaring experience and a lit lighthouse in reach; a lost boat drowns its crew at sea (avoidable
// cause `drowning`). Boats wear with every trip and are rebuilt. The lighthouse stands on the headland with the most
// sea in sight near a jetty and burns wood while lit. Salt pans on low flat shore are raked in the dry months of the
// warm seasons (`saltworks` tasks); the salt cures fish (`fishery.js`). Draws only in its own stream.

const { registerTaskProvider } = require('./v2_tasks');
const { createStructure, isBuildableCell } = require('./structures');
const { hasInputs, consumeInputs } = require('./resources');
const { getFishingSettings, ensureFisheryState, ensureBooks, takeFromBody, quotaLeft, catchFactor, landFish, villageCenters,
  seasonName, weatherType, fishSupplyPerYear, haulTreasure } = require('../land/fishery');
const { fishBodies } = require('../land/fish_stocks');
const { SEA, seaSettingsOf, seaDepths } = require('../../state/sea');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, value));

function getSeafaringSettings(config) {
  const fishing = getFishingSettings(config);
  const raw = (config && config.fishing) || {};
  const boats = raw.boats || {};
  const jetty = raw.jetty || {};
  const light = raw.lighthouse || {};
  const salt = (config && config.salt) || {};
  return {
    fishing,
    enabled: fishing.enabled && boats.enabled === true,
    boats: {
      crew: Math.max(1, Math.floor(num(boats.crew, 3))),
      cost: boats.cost || { wood: 6 },
      buildTicks: Math.max(1, num(boats.buildTicks, 40)),
      perJetty: Math.max(1, Math.floor(num(boats.perJetty, 3))),
      fishTicks: Math.max(1, num(boats.fishTicks, 4)),
      travelTicks: Math.max(0, num(boats.travelTicks, 2)),
      offshore: boats.offshore !== false,
      offshoreTravel: Math.max(0, num(boats.offshoreTravelTicks, 4)),
      catchPerTick: Math.max(0, num(boats.catchPerTick, 0.08)),
      yearCatch: Math.max(1, num(boats.yearCatch, 80)),
      wearPerTrip: Math.max(0, num(boats.wearPerTrip, 0.0015)),
      risk: { clear: 0.000007, rain: 0.00002, cold: 0.00002, drought: 0.000007, storm: 0.0035, ...(boats.risk || {}) },
      noDeparture: Array.isArray(boats.noDeparture) ? boats.noDeparture : ['storm'],
      experienceRelief: clamp01(num(boats.experienceRelief, 0.5)),
    },
    jetty: {
      cost: jetty.cost || { wood: 8 },
      buildTicks: Math.max(1, num(jetty.buildTicks, 60)),
      reach: Math.max(1, num(jetty.reach, 10)),
      perVillage: Math.max(1, Math.floor(num(jetty.perVillage, 2))),
    },
    lighthouse: {
      enabled: fishing.enabled && boats.enabled === true && light.enabled === true,
      cost: light.cost || { stone: 16, wood: 8 },
      buildTicks: Math.max(1, num(light.buildTicks, 150)),
      reach: Math.max(1, num(light.reach, 15)),
      sight: Math.max(1, Math.floor(num(light.sight, 8))),
      fuelPerTick: Math.max(0, num(light.fuelPerTick, 0.006)),
      factor: clamp01(num(light.factor, 0.6)),
      minBoats: Math.max(1, Math.floor(num(light.minBoats, 2))),
    },
    salt: {
      enabled: fishing.enabled && salt.enabled === true,
      cost: (salt.pan && salt.pan.cost) || { stone: 4, wood: 2 },
      buildTicks: Math.max(1, num(salt.pan && salt.pan.buildTicks, 80)),
      workTicks: Math.max(1, num(salt.pan && salt.pan.workTicks, 8)),
      yieldPerTask: Math.max(0, num(salt.pan && salt.pan.yieldPerTask, 1)),
      droughtFactor: Math.max(0, num(salt.pan && salt.pan.droughtFactor, 1.3)),
      seasons: Array.isArray(salt.seasons) ? salt.seasons : ['spring', 'summer', 'autumn'],
      weather: Array.isArray(salt.weather) ? salt.weather : ['clear', 'drought'],
      maxPans: Math.max(0, Math.floor(num(salt.maxPans, 2))),
      target: Math.max(0, num(salt.target, 40)),
      terrain: new Set(Array.isArray(salt.terrain) ? salt.terrain : ['plain', 'steppe', 'marsh', 'pasture', 'grass', 'forest']),
    },
  };
}

function ensureSeaState(state) {
  if (!state.seaWorks || typeof state.seaWorks !== 'object') {
    state.seaWorks = { planned: [], salt: 0, stats: { jetties: 0, boats: 0, trips: 0, lost: 0, drowned: 0, worn: 0, lighthouses: 0, pans: 0, salt: 0, fuel: 0, hamlets: 0 } };
  }
  return state.seaWorks;
}

function structuresOf(state, type) {
  return (state.structures || []).filter((structure) => structure && structure.type === type);
}

const SEA_DISTANCE = new WeakMap();
// Steps (4-neighbour) from every cell to the nearest sea cell, cached by the type grid; Infinity on a map without sea.
function seaDistance(types) {
  const hit = SEA_DISTANCE.get(types);
  if (hit) return hit;
  const height = types.length;
  const width = height ? types[0].length : 0;
  const distance = new Float64Array(width * height).fill(Infinity);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < width * height; i += 1) {
    if (types[(i / width) | 0][i % width] === SEA) { distance[i] = 0; queue[tail++] = i; }
  }
  while (head < tail) {
    const i = queue[head++];
    const x = i % width;
    const y = (i / width) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1]) {
      if (j < 0 || distance[j] <= distance[i] + 1) continue;
      distance[j] = distance[i] + 1;
      queue[tail++] = j;
    }
  }
  const value = { distance, width, height };
  SEA_DISTANCE.set(types, value);
  return value;
}

function seaDistanceAt(state, x, y) {
  const { distance, width } = seaDistance(state.terrain.types);
  return distance[y * width + x];
}

// The fishery's yearly food target from the sea: `share` of the year's food need.
function shareTarget(state, config, settings) {
  const seasons = (config && config.seasons) || {};
  const yearTicks = Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
  return need * yearTicks * settings.fishing.share;
}

// Villages within `hamlet.seaReach` of the sea.
function coastalCenters(state, settings) {
  return villageCenters(state).filter((c) => seaDistanceAt(state, c.x, c.y) <= settings.fishing.hamlet.seaReach);
}

// Hand the outpost planner a fishing hamlet: a shore cell `minShore`-`maxShore` steps from the sea, away from the other
// settlements, nearest fresh water and then the colony; only once the colony has founded `afterOutposts` farming
// outposts, so the hamlet comes on top of the expansion and never in its place.
function planHamlet(state, config, runtime, settings) {
  const hamlet = settings.fishing.hamlet;
  const outposts = config.outposts || {};
  if (outposts.enabled !== true || state.dwarves.length < hamlet.minDwarves || coastalCenters(state, settings).length) return;
  if (require('./outposts').farmSettlementCount(state) < 1 + hamlet.afterOutposts) return;
  if (!state.outposts || typeof state.outposts !== 'object') state.outposts = { planned: null, stats: { founded: 0 } };
  if (state.outposts.planned) return;
  const { distance, width, height } = seaDistance(state.terrain.types);
  const centers = villageCenters(state);
  const layers = state.mapLayers;
  let best = null;
  let bestScore = Infinity;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const d = distance[y * width + x];
      if (d < hamlet.minShore || d > hamlet.maxShore) continue;
      const near = Math.min(...centers.map((c) => Math.abs(c.x - x) + Math.abs(c.y - y)));
      if (near < hamlet.minDistance) continue;
      const type = state.terrain.types[y][x];
      if (type === 'fertile' || type === 'marsh') continue;
      const fresh = layers ? num(layers.waterDistance[y * width + x], 50) : 50;
      const score = near + 4 * Math.min(fresh, 30);
      if (score >= bestScore || !isBuildableCell(state, runtime, x, y)) continue;
      bestScore = score;
      best = { x, y, reason: 'fishing' };
    }
  }
  if (best) {
    state.outposts.planned = best;
    ensureSeaState(state).stats.hamlets += 1;
  }
}

// The sea cells next to a land cell, deepest first: [{ x, y, dx, dy, depth }].
function seaNeighbours(state, config, x, y) {
  const depth = seaDepths(state.terrain.types, seaSettingsOf(config));
  const out = [];
  for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    const nx = x + dx;
    const ny = y + dy;
    const row = state.terrain.types[ny];
    if (!row || row[nx] !== SEA) continue;
    out.push({ x: nx, y: ny, dx, dy, depth: depth[ny * state.terrain.width + nx] });
  }
  return out.sort((a, b) => b.depth - a.depth);
}

const JETTY_GLYPHS = { '0,1': '╥', '0,-1': '╨', '1,0': '╞', '-1,0': '╡' };

function planJetty(state, config, runtime, settings, record) {
  const jetties = structuresOf(state, 'jetty');
  const boats = jetties.reduce((sum, jetty) => sum + (jetty.boats || []).length, 0);
  const full = jetties.length > 0 && boats >= jetties.length * settings.boats.perJetty;
  for (const center of coastalCenters(state, settings)) {
    const mine = jetties.filter((jetty) => Math.abs(jetty.x - center.x) + Math.abs(jetty.y - center.y) <= settings.jetty.reach * 2);
    if (mine.length >= settings.jetty.perVillage || (mine.length > 0 && !full)) continue;
    let best = null;
    let bestScore = Infinity;
    const r = Math.floor(settings.jetty.reach);
    for (let y = center.y - r; y <= center.y + r; y += 1) {
      for (let x = center.x - r; x <= center.x + r; x += 1) {
        const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
        if (distance > r || !state.terrain.types[y] || state.terrain.types[y][x] === undefined) continue;
        const sea = seaNeighbours(state, config, x, y);
        if (!sea.length) continue;
        if (jetties.some((jetty) => Math.abs(jetty.x - x) + Math.abs(jetty.y - y) < 4)) continue;
        const score = distance - Math.min(3, sea[0].depth) * 2;
        if (score >= bestScore || !isBuildableCell(state, runtime, x, y)) continue;
        bestScore = score;
        best = { x, y, kind: 'jetty', glyph: JETTY_GLYPHS[`${sea[0].dx},${sea[0].dy}`] };
      }
    }
    if (best) { record.planned.push(best); return; }
  }
}

// The lighthouse site near a jetty without one in reach: the land cell with the most sea in sight, off fertile land.
function planLighthouse(state, config, runtime, settings, record) {
  const lighthouses = structuresOf(state, 'lighthouse');
  for (const jetty of structuresOf(state, 'jetty')) {
    if ((jetty.boats || []).length < settings.lighthouse.minBoats) continue;
    if (lighthouses.some((l) => Math.abs(l.x - jetty.x) + Math.abs(l.y - jetty.y) <= settings.lighthouse.reach)) continue;
    let best = null;
    let bestScore = -Infinity;
    const r = Math.floor(settings.lighthouse.reach / 2);
    const s = settings.lighthouse.sight;
    for (let y = jetty.y - r; y <= jetty.y + r; y += 1) {
      for (let x = jetty.x - r; x <= jetty.x + r; x += 1) {
        const row = state.terrain.types[y];
        if (!row || row[x] === undefined || row[x] === SEA || row[x] === 'fertile') continue;
        if (seaDistanceAt(state, x, y) > 2) continue;
        let sight = 0;
        for (let dy = -s; dy <= s; dy += 1) for (let dx = -2 * s; dx <= 2 * s; dx += 1) {
          const other = state.terrain.types[y + dy];
          if (other && other[x + dx] === SEA) sight += 1;
        }
        const score = sight - (Math.abs(x - jetty.x) + Math.abs(y - jetty.y));
        if (score <= bestScore || !isBuildableCell(state, runtime, x, y)) continue;
        bestScore = score;
        best = { x, y, kind: 'lighthouse' };
      }
    }
    if (best) { record.planned.push(best); return; }
  }
}

// A salt pan on low flat shore near a coastal village, while salt is short of its target.
function planSaltPan(state, config, runtime, settings, record) {
  const pans = structuresOf(state, 'saltern');
  if (pans.length >= settings.salt.maxPans || num(record.salt) >= settings.salt.target) return;
  for (const center of coastalCenters(state, settings)) {
    let best = null;
    let bestDistance = Infinity;
    const r = Math.floor(settings.jetty.reach * 1.5);
    for (let y = center.y - r; y <= center.y + r; y += 1) {
      for (let x = center.x - r; x <= center.x + r; x += 1) {
        const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
        const row = state.terrain.types[y];
        if (distance > r || distance >= bestDistance || !row || !settings.salt.terrain.has(row[x])) continue;
        if (seaDistanceAt(state, x, y) !== 1 || !isBuildableCell(state, runtime, x, y)) continue;
        bestDistance = distance;
        best = { x, y, kind: 'saltern' };
      }
    }
    if (best) { record.planned.push(best); return; }
  }
}

// Boats the sea's share of the food asks for, at least one a jetty.
function boatsWanted(state, config, settings) {
  const target = shareTarget(state, config, settings);
  return Math.max(1, Math.ceil(target / settings.boats.yearCatch));
}

// The ground a boat makes for: the on-map sea or the grounds beyond the edge, the most fish per hour of the trip
// with quota open; null when none is open.
function pickGround(state, config, settings, record) {
  const { bodies } = fishBodies(state.terrain, config);
  let best = null;
  let bestValue = 0;
  for (const body of bodies) {
    if (body.kind !== 'sea' && !(body.kind === 'offshore' && settings.boats.offshore)) continue;
    const book = record.books[body.id];
    if (!book || !(quotaLeft(state, settings.fishing, book) > 0) || !(body.K > 0)) continue;
    const travel = settings.boats.travelTicks + (body.kind === 'offshore' ? settings.boats.offshoreTravel : 0);
    const value = (num(book.N) / body.K) * settings.boats.fishTicks / (settings.boats.fishTicks + travel);
    if (value > bestValue) { bestValue = value; best = { body, book, travel }; }
  }
  return best;
}

function lighthouseLit(state, settings, jetty) {
  return settings.lighthouse.enabled && structuresOf(state, 'lighthouse')
    .some((l) => l.lit && Math.abs(l.x - jetty.x) + Math.abs(l.y - jetty.y) <= settings.lighthouse.reach);
}

// A crew member's trip ends: its loss risk (one draw from the work stream); a lost boat drowns everyone of its crew
// out at sea.
function tripLost(state, config, settings, jetty, dwarf) {
  const roll = Math.random();
  const experience = clamp01(num(dwarf && dwarf.experience && dwarf.experience.seafaring));
  const risk = num(settings.boats.risk[weatherType(state)], 0) * (1 - settings.boats.experienceRelief * experience)
    * (lighthouseLit(state, settings, jetty) ? settings.lighthouse.factor : 1);
  return roll < risk;
}

function drownCrew(state, settings, record, jetty, boatId, dwarf) {
  const atSea = new Set([dwarf.id]);
  for (const other of state.dwarves) {
    const job = other.job;
    if (job && job.task === 'sail' && job.data && job.data.boatId === boatId && other.x === jetty.x && other.y === jetty.y) atSea.add(other.id);
  }
  for (const other of state.dwarves) if (atSea.has(other.id)) other.job = null;
  state.dwarves = state.dwarves.filter((entry) => !atSea.has(entry.id));
  state.jobs = state.jobs.filter((entry) => !atSea.has(entry.dwarfId));
  state.deathsByCause.drowning = num(state.deathsByCause.drowning) + atSea.size;
  state.deathsCount = num(state.deathsCount) + atSea.size;
  state.lastDeathTick = Number(state.tick || 0);
  jetty.boats = (jetty.boats || []).filter((boat) => boat.id !== boatId);
  record.stats.lost += 1;
  record.stats.drowned += atSea.size;
}

// Per tick: the hamlet, jetty, lighthouse and salt pan plans, and the lighthouse's fuel.
function updateSeafaring(state, config, runtime) {
  const settings = getSeafaringSettings(config);
  if (!settings.enabled || !state.terrain || !state.season) return;
  const record = ensureSeaState(state);
  ensureBooks(state, config, settings.fishing);
  for (const light of structuresOf(state, 'lighthouse')) {
    const fuel = settings.lighthouse.fuelPerTick;
    light.lit = num(state.stockpile.wood) >= fuel;
    if (light.lit) { state.stockpile.wood = num(state.stockpile.wood) - fuel; record.stats.fuel += fuel; }
  }
  if (Number(state.tick || 0) % settings.fishing.planInterval !== 0) return;
  record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
  planHamlet(state, config, runtime, settings);
  if (record.planned.length) return;
  planJetty(state, config, runtime, settings, record);
  if (!record.planned.length && settings.lighthouse.enabled) planLighthouse(state, config, runtime, settings, record);
  if (!record.planned.length && settings.salt.enabled) planSaltPan(state, config, runtime, settings, record);
}

function costOf(settings, kind) {
  if (kind === 'jetty') return settings.jetty.cost;
  if (kind === 'lighthouse') return settings.lighthouse.cost;
  if (kind === 'saltern') return settings.salt.cost;
  return settings.boats.cost;
}

function ticksOf(settings, kind) {
  if (kind === 'jetty') return settings.jetty.buildTicks;
  if (kind === 'lighthouse') return settings.lighthouse.buildTicks;
  if (kind === 'saltern') return settings.salt.buildTicks;
  return settings.boats.buildTicks;
}

function payFor(state, cost) {
  if (!Object.keys(cost).length) return true;
  if (!hasInputs(state.stockpile, cost)) return false;
  consumeInputs(state.stockpile, cost);
  return true;
}

registerTaskProvider({
  name: 'sail',
  demand(state, config) {
    const settings = getSeafaringSettings(config);
    if (!settings.enabled || !state.seaWorks) return [];
    const record = ensureSeaState(state);
    const fishery = ensureFisheryState(state);
    const out = [];
    for (const site of record.planned) {
      if (!hasInputs(state.stockpile, costOf(settings, site.kind))) continue;
      out.push({ key: `${site.kind}:${site.x},${site.y}`, target: { x: site.x, y: site.y }, workTicks: ticksOf(settings, site.kind), priority: 1, data: { action: 'build', site } });
    }
    const jetties = structuresOf(state, 'jetty');
    const boats = jetties.reduce((sum, jetty) => sum + (jetty.boats || []).length, 0);
    const wanted = boatsWanted(state, config, settings);
    for (const jetty of jetties) {
      if ((jetty.boats || []).length < settings.boats.perJetty && boats < wanted && hasInputs(state.stockpile, settings.boats.cost)) {
        out.push({ key: `boat:${jetty.id}`, target: { x: jetty.x, y: jetty.y }, workTicks: settings.boats.buildTicks, priority: 1, data: { action: 'build', site: { kind: 'boat', jettyId: jetty.id } } });
      }
    }
    if (settings.boats.noDeparture.includes(weatherType(state))) return out;
    const ground = pickGround(state, config, settings, fishery);
    if (!ground) return out;
    for (const jetty of jetties) {
      for (const boat of jetty.boats || []) {
        for (let n = 0; n < settings.boats.crew; n += 1) {
          out.push({ key: `sail:${boat.id}:${n}`, target: { x: jetty.x, y: jetty.y }, workTicks: settings.boats.fishTicks + ground.travel, priority: 1, data: { action: 'sail', jettyId: jetty.id, boatId: boat.id, ground: ground.body.id, ticks: settings.boats.fishTicks + ground.travel } });
        }
      }
    }
    return out;
  },
  resolve(state, config, job) {
    const record = ensureSeaState(state);
    if (job.data.action === 'build') {
      const { site } = job.data;
      if (site.kind === 'boat') {
        const jetty = structuresOf(state, 'jetty').find((entry) => entry.id === site.jettyId);
        return jetty ? { x: jetty.x, y: jetty.y } : null;
      }
      return record.planned.some((entry) => entry.x === site.x && entry.y === site.y) ? { x: site.x, y: site.y } : null;
    }
    const jetty = structuresOf(state, 'jetty').find((entry) => entry.id === job.data.jettyId);
    if (!jetty || !(jetty.boats || []).some((boat) => boat.id === job.data.boatId)) return null;
    return { x: jetty.x, y: jetty.y };
  },
  complete(state, config, job, dwarf) {
    const settings = getSeafaringSettings(config);
    const record = ensureSeaState(state);
    if (job.data.action === 'build') {
      const { site } = job.data;
      if (site.kind === 'boat') {
        const jetty = structuresOf(state, 'jetty').find((entry) => entry.id === site.jettyId);
        if (!jetty || (jetty.boats || []).length >= settings.boats.perJetty || !payFor(state, settings.boats.cost)) return;
        record.boatCounter = num(record.boatCounter) + 1;
        jetty.boats = [...(jetty.boats || []), { id: `boat_${record.boatCounter}`, wear: 0 }];
        record.stats.boats += 1;
        return;
      }
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
      if (!payFor(state, costOf(settings, site.kind))) return;
      const structure = createStructure(state, config, site.kind, site.x, site.y);
      if (site.kind === 'jetty') {
        if (site.glyph) structure.symbol = site.glyph;
        const { bodyAt } = require('../land/fish_stocks');
        const sea = seaNeighbours(state, config, site.x, site.y)[0];
        const body = sea ? bodyAt(state.terrain, config, sea.x, sea.y) : null;
        structure.bodyId = body ? body.id : null;
        structure.boats = [];
        record.stats.jetties += 1;
      } else if (site.kind === 'lighthouse') {
        structure.lit = false;
        record.stats.lighthouses += 1;
      } else {
        record.stats.pans += 1;
      }
      state.structures.push(structure);
      return;
    }
    const jetty = structuresOf(state, 'jetty').find((entry) => entry.id === job.data.jettyId);
    const boat = jetty && (jetty.boats || []).find((entry) => entry.id === job.data.boatId);
    if (!boat) return;
    const fishery = ensureFisheryState(state);
    record.stats.trips += 1;
    if (tripLost(state, config, settings, jetty, dwarf)) {
      drownCrew(state, settings, record, jetty, boat.id, dwarf);
      return;
    }
    const { bodies } = fishBodies(state.terrain, config);
    const body = bodies.find((entry) => entry.id === job.data.ground);
    const book = body && fishery.books[body.id];
    if (book && body.K > 0) {
      const ratio = clamp01(num(book.N) / body.K);
      const amount = takeFromBody(state, settings.fishing, book, settings.boats.catchPerTick * settings.boats.fishTicks * ratio * catchFactor(state, config, settings.fishing, body.kind));
      landFish(state, config, amount, body.kind === 'offshore' ? 'offshore' : 'boat');
      haulTreasure(state, config, body.kind === 'offshore' ? 'offshore' : 'boat', dwarf, jetty);
    }
    boat.wear = num(boat.wear) + settings.boats.wearPerTrip;
    if (boat.wear >= 1) {
      jetty.boats = jetty.boats.filter((entry) => entry.id !== boat.id);
      record.stats.worn += 1;
    }
  },
});

registerTaskProvider({
  name: 'saltworks',
  demand(state, config) {
    const settings = getSeafaringSettings(config);
    if (!settings.salt.enabled || !state.seaWorks) return [];
    if (num(state.seaWorks.salt) >= settings.salt.target * 2) return [];
    if (!settings.salt.seasons.includes(seasonName(state)) || !settings.salt.weather.includes(weatherType(state))) return [];
    return structuresOf(state, 'saltern').map((pan) => ({ key: `salt:${pan.id}`, target: { x: pan.x, y: pan.y }, workTicks: settings.salt.workTicks, priority: 1, data: { action: 'rake', panId: pan.id } }));
  },
  resolve(state, config, job) {
    const pan = structuresOf(state, 'saltern').find((entry) => entry.id === job.data.panId);
    return pan ? { x: pan.x, y: pan.y } : null;
  },
  complete(state, config) {
    const settings = getSeafaringSettings(config);
    const record = ensureSeaState(state);
    // Rain spoils the pans' brine: only dry weather finishes a harvest.
    if (!settings.salt.weather.includes(weatherType(state))) return;
    const amount = settings.salt.yieldPerTask * (weatherType(state) === 'drought' ? settings.salt.droughtFactor : 1);
    record.salt = num(record.salt) + amount;
    record.stats.salt += amount;
  },
});

module.exports = { getSeafaringSettings, updateSeafaring, seaDistance, structuresOf, fishSupplyPerYear };
