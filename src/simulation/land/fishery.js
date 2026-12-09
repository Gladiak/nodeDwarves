'use strict';

// Fishing (FISHING.md 5.2, 5.3, 5.6, 5.9; `fishing.enabled`, off until measured). The water bodies of
// `fish_stocks.js` keep books here: a stock N that grows once a year in spring (logistic, the climate's index on
// lakes and rivers, half of it on the sea), a yearly quota of `intensity` (lever path `fishing.intensity`) of the
// stock after the spring growth, the year's take, and on rivers that meet the sea or the map's edge a salmon and eel
// run (a run stock of its own, half of it passing in spring and half in autumn, huts taking at most `runs.share` of
// each run). Fishing huts stand by lakes and rivers within `hut.reach` of a village, as many on a body as its quota
// keeps busy; providers fish there (`fish` tasks), the catch per hour falling with the stock (N / K), with the
// season (ice fishing in winter) and the weather. Landed fish goes into a fresh fish store that spoils within days by
// season; the colony eats it first (moved into the food store at `fresh.eatShare` of the need's pace: a diet stays mixed)
// and the crews cure on the quay what will not be eaten within a few ticks (salted with salt in store, dried in the
// cold dry months, smoked otherwise) into provisions, the salted and dried ones spoiling more slowly. The field planner counts the fish
// the colony landed in the last years (`fishSupplyPerYear`), so fish replaces fields instead of adding to them.
// A haul may bring up a treasure (`fishing.treasure`, off until measured): a crate, a chest or, rarely, an ancestors'
// coffer, more likely at sea and after a storm. The sea's boats, jetties and lighthouse are
// `src/simulation/economy/seafaring.js`. Draws only in its own stream.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { recordWorkFlow } = require('../economy/production_ledger');
const { createStructure, isBuildableCell } = require('../economy/structures');
const { hasInputs, consumeInputs, getFoodWorkMultiplier } = require('../economy/resources');
const { getLeverSetting } = require('../council/levers');
const { getClimateIndex } = require('./climate');
const { fishBodies, logisticGrowth } = require('./fish_stocks');
const { getSaltSettings, saltStock, herdSaltReserve } = require('../economy/salt');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, value));

const SEASON_DEFAULTS = {
  lake: { spring: 1, summer: 1, autumn: 1, winter: 0.6 },
  river: { spring: 1, summer: 0.9, autumn: 1, winter: 0.6 },
  sea: { spring: 0.9, summer: 1, autumn: 1.6, winter: 1.3 },
};

function getFishingSettings(config) {
  const raw = (config && config.fishing) || {};
  const hut = raw.hut || {};
  const runs = raw.runs || {};
  const fresh = raw.fresh || {};
  const cure = raw.cure || {};
  const hamlet = raw.hamlet || {};
  const season = raw.season || {};
  return {
    enabled: raw.enabled === true,
    intensity: clamp01(num(raw.intensity, 0.15)),
    share: clamp01(num(raw.share, 0.15)),
    maxShare: clamp01(num(raw.maxShare, 0.35)),
    replaceFields: raw.replaceFields !== false,
    planInterval: Math.max(1, Math.floor(num(raw.planIntervalTicks, 100))),
    historyYears: Math.max(1, Math.floor(num(raw.historyYears, 3))),
    season: {
      lake: { ...SEASON_DEFAULTS.lake, ...(season.lake || {}) },
      river: { ...SEASON_DEFAULTS.river, ...(season.river || {}) },
      sea: { ...SEASON_DEFAULTS.sea, ...(season.sea || {}) },
    },
    weather: { clear: 1, rain: 1.05, storm: 0.5, cold: 0.9, drought: 0.9, ...(raw.weather || {}) },
    hut: {
      cost: hut.cost || { wood: 4 },
      buildTicks: Math.max(1, num(hut.buildTicks, 30)),
      fishers: Math.max(1, Math.floor(num(hut.fishers, 2))),
      fishTicks: Math.max(1, num(hut.fishTicks, 10)),
      catchPerTick: Math.max(0, num(hut.catchPerTick, 0.04)),
      runPerTick: Math.max(0, num(hut.runPerTick, 0.07)),
      reach: Math.max(2, num(hut.reach, 28)),
      yearCatch: Math.max(0.1, num(hut.yearCatch, 6)),
      lakeCells: Math.max(1, num(hut.lakeCells, 60)),
      riverCells: Math.max(1, num(hut.riverCells, 12)),
      minDwarves: Math.max(0, num(hut.minDwarves, 30)),
      minQuota: Math.max(0, num(hut.minQuota, 1)),
    },
    runs: {
      K: Math.max(0, num(runs.K, 24)),
      r: Math.max(0, num(runs.r, 0.5)),
      share: clamp01(num(runs.share, 0.25)),
      seasons: Array.isArray(runs.seasons) ? runs.seasons : ['spring', 'autumn'],
    },
    fresh: {
      spoil: { spring: 0.15, summer: 0.3, autumn: 0.15, winter: 0.06, ...(fresh.spoil || {}) },
      eatShare: Math.max(0, num(fresh.eatShare, 0.35)),
    },
    cure: {
      batch: Math.max(0.1, num(cure.batch, 5)),
      bufferTicks: Math.max(0, num(cure.bufferTicks, 1)),
      smokeWood: Math.max(0, num(cure.smokeWood, 0.2)),
      saltPerFood: Math.max(0, num(cure.saltPerFood, 1)),
      loss: { dry: 0.05, smoke: 0.1, salt: 0.05, ...(cure.loss || {}) },
      spoilFactor: { dry: 0.2, salt: 0.5, ...(cure.spoilFactor || {}) },
      drySeasons: Array.isArray(cure.drySeasons) ? cure.drySeasons : ['winter', 'spring'],
      dryWeather: Array.isArray(cure.dryWeather) ? cure.dryWeather : ['clear', 'cold'],
    },
    hamlet: {
      minDwarves: Math.max(0, num(hamlet.minDwarves, 120)),
      seaReach: Math.max(1, num(hamlet.seaReach, 12)),
      minShore: Math.max(1, num(hamlet.minShore, 2)),
      maxShore: Math.max(1, num(hamlet.maxShore, 5)),
      minDistance: Math.max(1, num(hamlet.minDistance, 15)),
      afterOutposts: Math.max(0, Math.floor(num(hamlet.afterOutposts, 1))),
    },
  };
}

function fishingEnabled(config) {
  return getFishingSettings(config).enabled;
}

function ensureFisheryState(state) {
  if (!state.fishery || typeof state.fishery !== 'object') {
    state.fishery = {
      books: {}, fresh: 0, slow: { dried: 0, salted: 0 }, planned: [], yearSupply: 0, history: [],
      stats: { huts: 0, landed: 0, eaten: 0, spoiled: 0, cured: 0, curedBy: { dry: 0, smoke: 0, salt: 0 }, tasks: 0, runFish: 0 },
    };
  }
  return state.fishery;
}

function fishingHuts(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'fishing_hut');
}

function villageCenters(state) {
  const villages = Array.isArray(state.villages) ? state.villages.map((village) => village.center).filter(Boolean) : [];
  return villages.length ? villages : [state.villageCenter].filter(Boolean);
}

function seasonName(state) {
  return (state.season && state.season.name) || 'spring';
}

function weatherType(state) {
  return (state.weather && state.weather.type) || 'clear';
}

function intensityOf(state, settings) {
  return clamp01(getLeverSetting(state, 'fishing.intensity', settings.intensity));
}

// The books of every body of the map (opened at the body's carrying capacity), keyed by body id.
function ensureBooks(state, config, settings) {
  const record = ensureFisheryState(state);
  const { bodies } = fishBodies(state.terrain, config);
  for (const body of bodies) {
    if (record.books[body.id]) continue;
    const book = { N: body.K, yearStart: body.K, yearTaken: 0 };
    if (body.run) Object.assign(book, { runStock: settings.runs.K, runPassing: 0, runTaken: 0 });
    record.books[body.id] = book;
  }
  return record;
}

// The share of a body's quota still open this year (0 when the year's take reached it).
function quotaLeft(state, settings, book) {
  return Math.max(0, num(book.yearStart) * intensityOf(state, settings) - num(book.yearTaken));
}

// Take up to `wanted` fish from a body within its stock and quota; returns what was taken.
function takeFromBody(state, settings, book, wanted) {
  const amount = Math.max(0, Math.min(wanted, quotaLeft(state, settings, book), num(book.N)));
  book.N = num(book.N) - amount;
  book.yearTaken = num(book.yearTaken) + amount;
  return amount;
}

// Catch per worker-tick on a body before the stock's ratio: the season's and the weather's factors and the colony's
// food-work bonuses.
function catchFactor(state, config, settings, kind) {
  const table = settings.season[kind === 'offshore' ? 'sea' : kind] || {};
  const season = num(table[seasonName(state)], 1);
  const weather = num(settings.weather[weatherType(state)], 1);
  return season * weather * getFoodWorkMultiplier(state, config);
}

// Land a catch into the fresh fish store; what the colony will not eat within `cure.bufferTicks` is gutted and cured on
// the quay by the crew that landed it (salted, dried or smoked), while the granaries have room.
function landFish(state, config, amount, source) {
  if (!(amount > 0)) return;
  const record = ensureFisheryState(state);
  record.fresh = num(record.fresh) + amount;
  record.stats.landed += amount;
  record.stats[`landed_${source}`] = num(record.stats[`landed_${source}`]) + amount;
  const settings = getFishingSettings(config);
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
  const surplus = record.fresh - need * settings.fresh.eatShare * settings.cure.bufferTicks;
  if (surplus > 0) cureFish(state, config, settings, record, Math.min(surplus, granaryRoom(state, config)));
}

// Cure `amount` fresh fish into provisions by the method the season, the weather and the stores allow.
function cureFish(state, config, settings, record, amount) {
  if (!(amount > 0)) return;
  const method = cureMethod(state, config, settings, amount);
  if (!method) return;
  if (method === 'salt') state.seaWorks.salt = saltStock(state) - amount * settings.cure.saltPerFood;
  if (method === 'smoke') state.stockpile.wood = num(state.stockpile.wood) - settings.cure.smokeWood * amount / settings.cure.batch;
  const made = amount * (1 - clamp01(num(settings.cure.loss[method], 0.1)));
  record.fresh = num(record.fresh) - amount;
  state.stockpile.provisions = num(state.stockpile.provisions) + made;
  recordWorkFlow(state, 'provisions', 'curing', made);
  if (method === 'dry') record.slow.dried = num(record.slow.dried) + made;
  if (method === 'salt') record.slow.salted = num(record.slow.salted) + made;
  record.stats.cured += made;
  record.stats.curedBy[method] = num(record.stats.curedBy[method]) + made;
  record.yearSupply = num(record.yearSupply) + made;
}

// Spring: the stocks spawn and the year's quota opens; run seasons: half of a run stock passes up the river.
function onSeasonStart(state, config, settings, record) {
  const season = seasonName(state);
  const { bodies } = fishBodies(state.terrain, config);
  const climate = num(getClimateIndex(state), 1);
  if (season === 'spring') {
    for (const body of bodies) {
      const book = record.books[body.id];
      if (!book) continue;
      const growth = body.kind === 'sea' || body.kind === 'offshore' ? 0.5 + 0.5 * climate : climate;
      book.N = logisticGrowth(book.N, body.K, body.r, growth);
      book.yearStart = book.N;
      book.yearTaken = 0;
      if (body.run) book.runStock = logisticGrowth(book.runStock, settings.runs.K, settings.runs.r, climate);
    }
    record.history = [...(record.history || []), num(record.yearSupply)].slice(-settings.historyYears);
    record.yearSupply = 0;
  }
  if (season === 'winter' && state.climate && state.climate.current && state.climate.current.harshWinter) {
    const kill = clamp01(num(config.fishing && config.fishing.stocks && config.fishing.stocks.lake && config.fishing.stocks.lake.winterkill, 0.2));
    for (const body of bodies) {
      if (body.kind === 'lake' && record.books[body.id]) record.books[body.id].N *= 1 - kill;
    }
  }
  for (const body of bodies) {
    const book = record.books[body.id];
    if (!book || !body.run) continue;
    // The run that passed (its uncaught fish spawned upstream) leaves; a new one comes in a run season.
    book.runStock = Math.max(0, num(book.runStock) - num(book.runTaken));
    book.runTaken = 0;
    book.runPassing = settings.runs.seasons.includes(season) ? num(book.runStock) / Math.max(1, settings.runs.seasons.length) : 0;
  }
}

// The colony eats fresh fish first (moved into the food store at the pace of the need) and the rest spoils by season.
function eatAndSpoil(state, config, settings, record) {
  const fresh = num(record.fresh);
  if (!(fresh > 0)) return;
  const need = num(state.production && state.production.needPerTick && state.production.needPerTick.food);
  const eaten = Math.min(fresh, need * settings.fresh.eatShare);
  if (eaten > 0) {
    state.stockpile.food = num(state.stockpile.food) + eaten;
    record.stats.eaten += eaten;
    record.yearSupply = num(record.yearSupply) + eaten;
  }
  const left = fresh - eaten;
  const spoiled = left * clamp01(num(settings.fresh.spoil[seasonName(state)], 0.15));
  record.stats.spoiled += spoiled;
  record.fresh = left - spoiled;
}

// Shore cells (land, 4-adjacent to the body) where a hut could stand.
function shoreCells(state, config, bodyIndex) {
  const { index, width, height } = fishBodies(state.terrain, config);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < index.length; i += 1) {
    if (index[i] !== bodyIndex) continue;
    const x = i % width;
    const y = (i / width) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const j = ny * width + nx;
      if (index[j] >= 0 || seen.has(j)) continue;
      seen.add(j);
      out.push({ x: nx, y: ny });
    }
  }
  return out;
}

// The number of huts a body's quota keeps busy (at least one), bounded by its size.
function hutsWanted(settings, body) {
  const quota = body.K * settings.intensity + (body.run ? settings.runs.K * settings.runs.share : 0);
  const byQuota = Math.max(1, Math.round(quota / settings.hut.yearCatch));
  const bySize = body.kind === 'lake' ? 1 + Math.floor(body.cells / settings.hut.lakeCells) : Math.max(1, Math.floor(body.cells / settings.hut.riverCells));
  return Math.min(byQuota, bySize);
}

// Plan the next fishing hut: the body in reach with the fewest huts against what it wants, its shore cell nearest a
// village (off fertile land when it can).
function planHuts(state, config, runtime, settings, record) {
  record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
  if (record.planned.length > 0 || state.dwarves.length < settings.hut.minDwarves) return;
  const centers = villageCenters(state);
  if (!centers.length) return;
  const { bodies } = fishBodies(state.terrain, config);
  const huts = fishingHuts(state);
  let best = null;
  let bestScore = Infinity;
  bodies.forEach((body, bodyIndex) => {
    if (body.kind !== 'lake' && body.kind !== 'river') return;
    const have = huts.filter((hut) => hut.bodyId === body.id).length;
    // A body whose yearly quota cannot keep a fisher busy a few days gets no hut.
    const quota = body.K * settings.intensity + (body.run ? settings.runs.K * settings.runs.share : 0);
    if (quota < settings.hut.minQuota || have >= hutsWanted(settings, body)) return;
    for (const cell of shoreCells(state, config, bodyIndex)) {
      const distance = Math.min(...centers.map((c) => Math.abs(c.x - cell.x) + Math.abs(c.y - cell.y)));
      if (distance > settings.hut.reach || distance < 2) continue;
      const type = state.terrain.types[cell.y][cell.x];
      const score = distance + (type === 'fertile' ? 10 : 0) + have * 30
        + (huts.some((hut) => Math.abs(hut.x - cell.x) + Math.abs(hut.y - cell.y) < 6) ? 40 : 0);
      if (score >= bestScore || !isBuildableCell(state, runtime, cell.x, cell.y)) continue;
      bestScore = score;
      best = { x: cell.x, y: cell.y, bodyId: body.id };
    }
  });
  if (best) record.planned.push(best);
}

// Per tick: the season's stock books, eating and spoiling the fresh fish, and the hut plan.
function updateFishery(state, config, runtime) {
  const settings = getFishingSettings(config);
  if (!settings.enabled || !state.terrain || !state.season) return;
  const record = ensureBooks(state, config, settings);
  if (weatherType(state) === 'storm' && treasureSettings(config).enabled) record.stormTick = Number(state.tick || 0);
  if (Number(state.season.tickInSeason || 0) === 1) onSeasonStart(state, config, settings, record);
  eatAndSpoil(state, config, settings, record);
  if (Number(state.tick || 0) % settings.planInterval === 0) planHuts(state, config, runtime, settings, record);
}

// Fish the colony landed and ate or cured a year, the mean of the last `historyYears` years (0 with fishing off).
function fishSupplyPerYear(state, config) {
  const settings = getFishingSettings(config);
  if (!settings.enabled || !state.fishery) return 0;
  const history = Array.isArray(state.fishery.history) ? state.fishery.history : [];
  return history.length ? history.reduce((sum, value) => sum + num(value), 0) / history.length : 0;
}

// Food per tick the fished bodies can give for good: each body with a hut or jetty on it at most `r K / 4` a year
// (the maximum sustainable yield) and at most its quota at the carrying capacity (demography's land capacity).
function fishCapacityPerTick(state, config, yearTicks) {
  const settings = getFishingSettings(config);
  if (!settings.enabled || !state.fishery || !state.terrain) return 0;
  const { bodies } = fishBodies(state.terrain, config);
  const fished = new Set((state.structures || []).filter((s) => s && s.bodyId).map((s) => s.bodyId));
  const intensity = intensityOf(state, settings);
  let total = 0;
  for (const body of bodies) {
    const reached = fished.has(body.id) || (body.kind === 'offshore' && fished.has(body.of));
    if (!reached) continue;
    total += Math.min(body.K * intensity, body.r * body.K / 4) + (body.run ? settings.runs.K * settings.runs.share : 0);
  }
  return total / Math.max(1, yearTicks);
}

// Provisions' spoilage factor from the slow-keeping cured fish (dried and salted) among them (1 with fishing off).
function slowProvisionFactor(state, config) {
  const record = state.fishery;
  const provisions = num(state.stockpile && state.stockpile.provisions);
  if (!record || !(provisions > 0)) return 1;
  const settings = getFishingSettings(config);
  const dried = Math.min(provisions, num(record.slow && record.slow.dried));
  const salted = Math.min(provisions - dried, num(record.slow && record.slow.salted));
  return 1 - (dried / provisions) * (1 - settings.cure.spoilFactor.dry) - (salted / provisions) * (1 - settings.cure.spoilFactor.salt);
}

// The slow-keeping cured fish spoils at its own rate (`rate` the provisions' rate this tick) and is never more than the
// provisions left (eaten last).
function settleSlowProvisions(state, config, rate) {
  const record = state.fishery;
  if (!record || !record.slow) return;
  const settings = getFishingSettings(config);
  const dried = num(record.slow.dried) * (1 - rate * settings.cure.spoilFactor.dry);
  const salted = num(record.slow.salted) * (1 - rate * settings.cure.spoilFactor.salt);
  const provisions = num(state.stockpile.provisions);
  const scale = dried + salted > provisions ? (dried + salted > 0 ? provisions / (dried + salted) : 0) : 1;
  record.slow.dried = dried * scale;
  record.slow.salted = salted * scale;
}

// Room left for provisions in the granaries (none without a granary).
function granaryRoom(state, config) {
  const capacity = Math.max(1, num(config.preservation && config.preservation.granaryCapacity, 150));
  const granaries = (state.structures || []).filter((s) => s && s.type === 'granary').length;
  return Math.max(0, granaries * capacity - num(state.stockpile.provisions));
}

// How a batch is cured now: salted with salt in store, dried in the cold dry months, smoked otherwise (with wood).
function cureMethod(state, config, settings, amount) {
  // The herds' half-year lick stays in store (`salt.herds`, FISHING.md 14.2; 0 with it off).
  const reserve = herdSaltReserve(state, config, getSaltSettings(config).preserve.herdReserveYears);
  if (settings.cure.saltPerFood > 0 && saltStock(state) >= amount * settings.cure.saltPerFood + reserve) return 'salt';
  if (settings.cure.drySeasons.includes(seasonName(state)) && settings.cure.dryWeather.includes(weatherType(state))) return 'dry';
  if (num(state.stockpile.wood) >= settings.cure.smokeWood * amount / settings.cure.batch) return 'smoke';
  return null;
}

const TREASURE_GRADES = ['crate', 'chest', 'coffer'];

// Fished treasures (`fishing.treasure`): the chance a haul brings one up by where it was fished (raised for a while
// after a storm at sea, which drives wrecks ashore), the grades' weights and what each grade holds.
function treasureSettings(config) {
  const raw = (config && config.fishing && config.fishing.treasure) || {};
  const chance = raw.chance || {};
  const grades = raw.grades || {};
  const range = (value, lo, hi) => {
    const pair = Array.isArray(value) ? value : [lo, hi];
    const low = Math.max(0, Math.floor(num(pair[0], lo)));
    return [low, Math.max(low, Math.floor(num(pair[1], hi)))];
  };
  // What a grade holds: resource ids (or `rare`, one of the rare minerals) to [low, high] amounts; prestige apart.
  const contents = (table, defaults) => Object.fromEntries(Object.entries(table || defaults)
    .filter(([key]) => key !== 'prestige').map(([key, value]) => [key, range(value, 0, 0)]));
  return {
    enabled: raw.enabled === true,
    chance: { hut: clamp01(num(chance.hut, 0.001)), boat: clamp01(num(chance.boat, 0.0006)), offshore: clamp01(num(chance.offshore, 0.001)) },
    stormTicks: Math.max(0, num(raw.stormTicks, 60)),
    stormFactor: Math.max(1, num(raw.stormFactor, 2)),
    weights: TREASURE_GRADES.map((grade) => Math.max(0, num(grades[grade], { crate: 0.75, chest: 0.22, coffer: 0.03 }[grade]))),
    crate: contents(raw.crate, { wood: [4, 10], stone: [2, 6], iron: [1, 3] }),
    chest: contents(raw.chest, { iron: [3, 6], rare: [1, 1] }),
    coffer: contents(raw.coffer, { rare: [2, 3] }),
    prestige: Math.max(0, num(raw.coffer && raw.coffer.prestige, 40)),
    rare: Array.isArray(raw.rare) && raw.rare.length ? raw.rare.map(String) : ['mithril', 'adamantio', 'mana_crystal', 'embersteel', 'ironshade'],
  };
}

// A haul may bring up a treasure: one draw for the chance, and only when one comes up, one for its grade, one for
// each amount and one for its rare mineral. Crates hold wood, stone and iron; chests iron and a rare mineral; the
// ancestors' coffer rare minerals and prestige. Booked in the stockpile at once, told in the Event Log. Nothing is
// drawn with the switch off. Returns the treasure or null.
function haulTreasure(state, config, source, dwarf, site) {
  const settings = treasureSettings(config);
  if (!settings.enabled) return null;
  const record = ensureFisheryState(state);
  const tick = Number(state.tick || 0);
  const afterStorm = source !== 'hut' && record.stormTick !== undefined && tick - record.stormTick <= settings.stormTicks;
  const chance = num(settings.chance[source], 0) * (afterStorm ? settings.stormFactor : 1);
  if (!(chance > 0) || Math.random() >= chance) return null;
  const total = settings.weights.reduce((sum, weight) => sum + weight, 0);
  let roll = Math.random() * total;
  let grade = TREASURE_GRADES[TREASURE_GRADES.length - 1];
  for (let i = 0; i < TREASURE_GRADES.length; i += 1) {
    roll -= settings.weights[i];
    if (roll < 0) { grade = TREASURE_GRADES[i]; break; }
  }
  const goods = {};
  for (const [key, [low, high]] of Object.entries(settings[grade])) {
    const amount = low + Math.floor(Math.random() * (high - low + 1));
    if (!(amount > 0)) continue;
    const resource = key === 'rare' ? settings.rare[Math.floor(Math.random() * settings.rare.length)] : key;
    goods[resource] = (goods[resource] || 0) + amount;
  }
  for (const [resource, amount] of Object.entries(goods)) state.stockpile[resource] = num(state.stockpile[resource]) + amount;
  const prestige = grade === 'coffer' ? require('../culture/temple').awardPrestige(state, config, settings.prestige, 'treasure') : 0;
  const stats = record.stats;
  stats.treasures = stats.treasures || { crate: 0, chest: 0, coffer: 0 };
  stats.treasures[grade] += 1;
  const list = Object.entries(goods).map(([resource, amount]) => `${amount} ${resource}`).join(', ');
  const who = dwarf && dwarf.id ? dwarf.id : 'a fisher';
  const message = grade === 'coffer'
    ? `Treasure: ${who} hauled up an ancestors' coffer: +${prestige} prestige (${list})`
    : `Treasure: ${who} hauled up a ${grade} (${list})`;
  const { emitSecondaryEvent, buildSecondaryActor, buildSecondaryLocation, buildSettlementActor, buildResourceConsequences } = require('../narrative/secondary_events');
  emitSecondaryEvent(state, config, {
    type: `fishery.treasure_${grade}`,
    category: 'economy',
    message,
    actors: [buildSecondaryActor('dwarf', who, 'primary'), buildSettlementActor('beneficiary')],
    location: buildSecondaryLocation(site || dwarf),
    causes: [{ kind: 'action', ref: 'fishery.haul', metric: 'source', value: source }],
    consequences: buildResourceConsequences(goods),
    source: 'fishery',
    tags: ['fishery', `treasure_${grade}`],
  });
  return { grade, goods, prestige };
}

// The year's run fish a hut may still take from a passing run (`runs.share` of what passes this season).
function runLeft(settings, book) {
  return Math.max(0, num(book.runPassing) * settings.runs.share - num(book.runTaken));
}

// Fishing huts: a planned hut is built once its wood is in store; each hut keeps `hut.fishers` fishers at work while
// its body's quota (or a passing run) is open. A haul is `catchPerTick` per tick of work times the stock's ratio (N / K),
// the season and the weather, plus `runPerTick` from a passing salmon and eel run.
registerTaskProvider({
  name: 'fish',
  demand(state, config) {
    const settings = getFishingSettings(config);
    if (!settings.enabled || !state.fishery) return [];
    const record = state.fishery;
    const out = [];
    for (const site of record.planned) {
      if (!hasInputs(state.stockpile, settings.hut.cost)) break;
      out.push({ key: `hut:${site.x},${site.y}`, target: { x: site.x, y: site.y }, workTicks: settings.hut.buildTicks, priority: 1, data: { action: 'build', site } });
    }
    for (const hut of fishingHuts(state)) {
      const book = record.books[hut.bodyId];
      if (!book || !(quotaLeft(state, settings, book) > 0 || runLeft(settings, book) > 0)) continue;
      for (let n = 0; n < settings.hut.fishers; n += 1) {
        out.push({ key: `fish:${hut.id}:${n}`, target: { x: hut.x, y: hut.y }, workTicks: settings.hut.fishTicks, priority: 1, data: { action: 'fish', hutId: hut.id } });
      }
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.action === 'build') {
      const { site } = job.data;
      return ensureFisheryState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y) ? { x: site.x, y: site.y } : null;
    }
    const hut = fishingHuts(state).find((entry) => entry.id === job.data.hutId);
    return hut ? { x: hut.x, y: hut.y } : null;
  },
  complete(state, config, job, dwarf) {
    const settings = getFishingSettings(config);
    const record = ensureFisheryState(state);
    if (job.data.action === 'build') {
      const { site } = job.data;
      record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
      if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
      if (!hasInputs(state.stockpile, settings.hut.cost)) return;
      consumeInputs(state.stockpile, settings.hut.cost);
      const structure = createStructure(state, config, 'fishing_hut', site.x, site.y);
      structure.bodyId = site.bodyId;
      state.structures.push(structure);
      record.stats.huts += 1;
      return;
    }
    const hut = fishingHuts(state).find((entry) => entry.id === job.data.hutId);
    const { bodies } = fishBodies(state.terrain, config);
    const body = hut && bodies.find((entry) => entry.id === hut.bodyId);
    const book = body && record.books[body.id];
    if (!book || !(body.K > 0)) return;
    record.stats.tasks += 1;
    const factor = catchFactor(state, config, settings, body.kind);
    const ratio = clamp01(num(book.N) / body.K);
    let amount = takeFromBody(state, settings, book, settings.hut.catchPerTick * settings.hut.fishTicks * ratio * factor);
    if (body.run) {
      const run = Math.min(runLeft(settings, book), settings.hut.runPerTick * settings.hut.fishTicks * factor);
      book.runTaken = num(book.runTaken) + run;
      record.stats.runFish += run;
      amount += run;
    }
    landFish(state, config, amount, 'hut');
    haulTreasure(state, config, 'hut', dwarf, hut);
  },
});

module.exports = {
  getFishingSettings, fishingEnabled, ensureFisheryState, ensureBooks, updateFishery, fishSupplyPerYear, fishCapacityPerTick,
  slowProvisionFactor, settleSlowProvisions, takeFromBody, quotaLeft, catchFactor, landFish, fishingHuts, villageCenters,
  intensityOf, seasonName, weatherType, haulTreasure, treasureSettings,
};
