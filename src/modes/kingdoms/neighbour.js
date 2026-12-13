'use strict';

// A neighbour kingdom of a realm world (`kingdoms.realm`, LIFE_SIM.md 5.8): an abstract kingdom of a few numbers
// on its atlas site, in place of a whole colony. Its population grows towards what the land of its site carries,
// its four traded stores fill with what its dwarves produce (by season, the year's climate and its land) and empty
// with what they need; empty food or water stores cost lives. It offers the market the facts a hold offers
// (KingdomSummaryV1, `hold.js`) and the market's stock changes land in that summary, so the market, the diplomacy
// and the foreign council treat it as any hold. Pure on the world seed and the market's changes: its yearly
// climate comes from a random stream of its own; never `Math.random`.

const { siteQuality } = require('./atlas');
const { createSessionRandom, withSessionRandom } = require('../../session/session_random');
const { drawYear, getClimateSettings } = require('../../simulation/land/climate');
const { getStockpileTarget } = require('../../simulation/economy/resources');
const { getResourceMapScale } = require('../../state/index');

const GOODS = ['food', 'water', 'wood', 'stone'];
const MONTHS_PER_YEAR = 12;

// The land of a site: each kind's weighted share of the footprint (farmland, water, forest, rock).
function siteLand(atlas, bounds) {
  return Object.fromEntries(siteQuality(atlas, bounds).map(({ id, share }) => [id, Math.round(share * 1e4) / 1e4]));
}

// The land's bar of each kind (its share over the share of a site rich in it), as the site picker draws it.
function landBars(atlas, bounds) {
  return Object.fromEntries(siteQuality(atlas, bounds).map(({ id, bar }) => [id, Math.round(bar * 1e4) / 1e4]));
}

function yearTicksOf(config) {
  const seasons = config.seasons || {};
  return Math.max(1, Number(seasons.durationTicks || 200)) * Math.max(1, (seasons.order || []).length || 4);
}

// The season at `tick` (the Classic calendar: tick 1 opens the first spring).
function seasonAt(config, tick) {
  const seasons = config.seasons || {};
  const order = seasons.order || ['spring', 'summer', 'autumn', 'winter'];
  const duration = Math.max(1, Number(seasons.durationTicks || 200));
  return order[Math.floor(Math.max(0, tick - 1) / duration) % order.length];
}

// The neighbour's settings (`kingdoms.realm.neighbour`).
function neighbourSettings(config) {
  const realm = config.kingdoms?.realm || {};
  return { every: Math.max(1, Math.trunc(Number(realm.updateEveryTicks) || 1)), ...realm.neighbour };
}

// Each good's land factor: `base` plus `slope` times the site's bar of the land that yields it.
function landFactor(settings, bars, good) {
  const rule = settings.land[good];
  return rule.base + rule.slope * (bars[rule.from] || 0);
}

// What the land carries: `capacity.base` dwarves on a site of average land, more or fewer with the mean of its
// four bars (`landWeight` per unit of the mean above or below `capacity.meanBar`), at least `capacity.min`.
function capacity(settings, bars) {
  const values = Object.values(bars);
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const { base, landWeight, meanBar, min } = settings.capacity;
  return Math.max(min, base * (1 + landWeight * (mean - meanBar)));
}

// A new neighbour on `site` (an atlas plan's site with its bounds) with its character, founded as a hold is:
// the Classic founders and stores, scaled to the footprint as a colony's are.
function createNeighbour(config, plan, site, character) {
  const settings = neighbourSettings(config);
  const bars = landBars(plan.atlas, site.bounds);
  const { multiplier } = getResourceMapScale(config, { gridWidth: site.bounds.width, gridHeight: site.bounds.height });
  const start = config.resources.stockpile;
  const scale = config.resources.mapScale?.applyTo?.stockpile === false ? 1 : multiplier;
  const random = createSessionRandom(site.seed);
  const climate = withSessionRandom(random, () => drawYear(getClimateSettings(config), 1));
  // Its fortune: a growth rate of its own around `growthPerYear` (spread `growthSpread`), as colonies of the same
  // land grow apart.
  const fortune = withSessionRandom(random, () => {
    const u = Math.max(1e-12, Math.random());
    const v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  });
  const neighbour = {
    character, reserveScale: Number(config.kingdoms.realm.characters?.[character]?.reserveScale ?? 1),
    land: siteLand(plan.atlas, site.bounds), bars, capacity: Math.round(capacity(settings, bars)),
    growth: Math.max(0, settings.growthPerYear * (1 + settings.growthSpread * fortune)),
    population: Number(config.dwarves.count), random, climate: { year: 1, ...climate },
    year: { supply: { food: 0, water: 0 }, need: { food: 0, water: 0 }, ticks: 0 },
    births: 0, deaths: 0, avoidableDeaths: 0, hungryTicks: 0,
  };
  const stockpile = Object.fromEntries(GOODS.map((good) => [good, Number(start[good] || 0) * scale]));
  return { neighbour, summary: summarize(config, neighbour, stockpile, 0), outbox: [] };
}

// The yearly climate: a new year draws its index from the neighbour's own stream (the Classic AR(1) years).
function climateAt(config, neighbour, tick) {
  const year = Math.floor(Math.max(0, tick - 1) / yearTicksOf(config)) + 1;
  if (neighbour.climate.year !== year) {
    const drawn = withSessionRandom(neighbour.random, () => drawYear(getClimateSettings(config), neighbour.climate.index));
    neighbour.climate = { year, ...drawn };
  }
  return neighbour.climate;
}

// Food and water need per tick of `population` dwarves in this season and climate.
function needPerTick(config, settings, population, season, climate) {
  const modifiers = config.seasons?.modifiers?.[season] || {};
  const harsh = climate.harshWinter && season === 'winter' ? getClimateSettings(config).harshWinterNeed : 1;
  const factor = Number(modifiers.needDecay || 1) * harsh;
  return Object.fromEntries(GOODS.map((good) => [good, population * settings.needPerDwarf[good] * factor]));
}

// The store a neighbour works to keep: months of need for food and water, a stock per dwarf for wood and stone.
function desiredStock(settings, good, need, population, yearTicks) {
  const months = settings.desired.months[good];
  if (months !== undefined) return months * need[good] * yearTicks / MONTHS_PER_YEAR;
  return settings.desired.perDwarf[good] * population;
}

// Production per tick: a kingdom works to keep its desired stores, as a colony's work plan does: its output is
// the need times a ratio that rises when a store is below what it wants and falls above it (`regulation`), times
// the season's yield (`gatherYield` against the year's mean, for the goods in `seasonal`), the year's climate
// (food) and the land of its site.
function supplyPerTick(config, settings, neighbour, stocks, need, season, climate, yearTicks) {
  const modifiers = config.seasons?.modifiers || {};
  const yields = Object.values(modifiers).map((entry) => Number(entry.gatherYield || 1));
  const meanYield = yields.reduce((sum, value) => sum + value, 0) / Math.max(1, yields.length);
  const { gain, min, max } = settings.regulation;
  return Object.fromEntries(GOODS.map((good) => {
    const desired = desiredStock(settings, good, need, neighbour.population, yearTicks);
    const gap = desired > 0 ? (desired - stocks[good]) / desired : 0;
    const ratio = Math.min(max, Math.max(min, 1 + gain * gap));
    const seasonal = settings.seasonal.includes(good) ? Number(modifiers[season]?.gatherYield || 1) / meanYield : 1;
    const weather = good === 'food' ? climate.index : 1;
    return [good, need[good] * ratio * seasonal * weather * landFactor(settings, neighbour.bars, good)];
  }));
}

// The summary the market reads (KingdomSummaryV1), from the neighbour's numbers and its stores.
function summarize(config, neighbour, stockpile, tick) {
  const settings = neighbourSettings(config);
  const population = Math.max(0, Math.round(neighbour.population));
  const season = seasonAt(config, Math.max(1, tick));
  const need = needPerTick(config, settings, neighbour.population, season, neighbour.climate);
  const yearTicks = yearTicksOf(config);
  const months = (good) => (need[good] > 0 ? stockpile[good] / (need[good] * yearTicks / MONTHS_PER_YEAR) : null);
  const measured = neighbour.year.ticks >= yearTicks;
  const ratio = (good) => (measured && neighbour.year.need[good] > 0 ? neighbour.year.supply[good] / neighbour.year.need[good] : null);
  const view = { dwarves: { length: population } };
  return {
    tick,
    population,
    stockpile,
    targets: Object.fromEntries(GOODS.map((good) => [good, getStockpileTarget(view, config, good)])),
    winter: season === 'winter',
    needPerTick: { food: need.food, water: need.water },
    foodStore: stockpile.food,
    vitals: { foodMonths: population ? months('food') : null, waterMonths: population ? months('water') : null,
      food: ratio('food'), water: ratio('water'), hungry: neighbour.hungryTicks > 0 ? population : 0,
      avoidableDeaths: neighbour.avoidableDeaths, yearTicks },
  };
}

// Advance a neighbour to `tick`: every `updateEveryTicks` ticks its stores take that span's production and need,
// its population grows or starves, and its summary is rebuilt. The market's stock changes are already in the
// summary's stores (`setHoldStock`), so its outbox is simply emptied.
function advanceNeighbour(config, kingdom, tick) {
  const { neighbour, summary } = kingdom;
  kingdom.outbox.length = 0;
  const settings = neighbourSettings(config);
  if (tick % settings.every || neighbour.population <= 0) {
    summary.tick = tick;
    return;
  }
  const span = settings.every;
  const yearTicks = yearTicksOf(config);
  const season = seasonAt(config, tick);
  const climate = climateAt(config, neighbour, tick);
  const need = needPerTick(config, settings, neighbour.population, season, climate);
  const stocks = summary.stockpile;
  const supply = supplyPerTick(config, settings, neighbour, stocks, need, season, climate, yearTicks);
  const short = [];
  for (const good of GOODS) {
    const spoil = Number(config.resources.decayPerTick?.[good] || 0) * stocks[good];
    const next = stocks[good] + (supply[good] - need[good] - spoil) * span;
    if (next < 0 && (good === 'food' || good === 'water')) short.push(good);
    stocks[good] = Math.max(0, next);
  }
  // The year's books, a moving window of one year (the vitals' output against need).
  const keep = Math.max(0, 1 - span / yearTicks);
  for (const good of ['food', 'water']) {
    neighbour.year.supply[good] = neighbour.year.supply[good] * keep + supply[good] * (1 - keep);
    neighbour.year.need[good] = neighbour.year.need[good] * keep + need[good] * (1 - keep);
  }
  neighbour.year.ticks = Math.min(yearTicks, neighbour.year.ticks + span);
  const share = span / yearTicks;
  if (short.length) {
    // Empty food or water stores: a share of the kingdom is lost (avoidable deaths, as hunger in a colony).
    const lost = neighbour.population * settings.hungerLossPerYear * share;
    neighbour.population = Math.max(0, neighbour.population - lost);
    neighbour.deaths += lost;
    neighbour.avoidableDeaths += lost;
    neighbour.hungryTicks = span;
  } else {
    neighbour.hungryTicks = 0;
    // Logistic growth towards what the land carries once the founders' children grow up, slower while the
    // stores are thin.
    const settled = tick > settings.settleTicks ? 1 : 0;
    const stored = Math.min(1, Math.min(...['food', 'water'].map((good) =>
      (need[good] > 0 ? stocks[good] / (need[good] * settings.comfortMonths * yearTicks / MONTHS_PER_YEAR) : 1))));
    const born = settled * neighbour.growth * neighbour.population * (1 - neighbour.population / neighbour.capacity) * stored * share;
    neighbour.population = Math.max(0, neighbour.population + born);
    if (born > 0) neighbour.births += born; else neighbour.deaths -= born;
  }
  if (neighbour.population < 1) neighbour.population = 0;
  kingdom.summary = summarize(config, neighbour, stocks, tick);
}

module.exports = { advanceNeighbour, createNeighbour, landBars, neighbourSettings, seasonAt, siteLand, summarize };
