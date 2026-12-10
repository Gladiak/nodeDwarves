'use strict';

// Game v2 observation features (STRATEGY.md G1, observation v3), all in [0, 1], read-only and RNG-free:
// the colony's means (food sufficiency, land capacity, prosperity, stores, provisions), the season and
// climate (time to winter, this year's index, the elders' omen), the land (field fertility and water,
// free farmland, canals, forest), herds and wild routes, health, castes and experience, techniques and
// outposts, the lode (E239: the way to the Age's end, the surface veins left, the ore from below). Features of systems that are off read 0. They join the strategic features (observation.js),
// so the training server and in-game inference compute them with the same code.

const V2_FEATURE_NAMES = [
  'foodSufficiency', 'landCapacity', 'prosperity', 'storeYears', 'provisionsMonths', 'winterNear',
  'climateIndex', 'climateOmen', 'fieldFertility', 'fieldWater', 'freeFarmland', 'canalCoverage', 'forestNear',
  'herdFill', 'routeStock', 'meanHealth', 'sickShare', 'outbreakActive', 'providerShare', 'guardShare',
  'delverShare', 'apprenticeShare', 'meanExperience', 'retiringExperience', 'techniqueProgress', 'outposts',
  // E71: the slow (three-year) real food supply per future eater that births and the council read.
  'slowFoodSupply',
  // E239: the lode Age end (game 3.8.0): the share of the way to the Age's end worked out, the share of the surface
  // veins still to mine (0 once dry), and the ore brought up from below as a share of the way. A policy reads them only
  // when its feature list names them (a fresh training: the observation's shape changes).
  'lodeProgress', 'lodeSurfaceLeft', 'lodeDeepShare',
];

const { lodeView } = require('../simulation/economy/lode');

const clamp01 = (value) => Math.min(1, Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0));
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function yearTicksOf(config) {
  const seasons = (config && config.seasons) || {};
  return Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
}

function buildV2Features(state, config) {
  const out = Object.fromEntries(V2_FEATURE_NAMES.map((name) => [name, 0]));
  if (!state || !config) return out;
  const dwarves = state.dwarves || [];
  const population = dwarves.length;
  const yearTicks = yearTicksOf(config);
  const ledger = state.production;
  const need = ledger && ledger.needPerTick ? num(ledger.needPerTick.food) : 0;
  if (ledger && ledger.sufficiency) out.foodSufficiency = clamp01(num(ledger.sufficiency.food) / 2);
  const demo = state.demography;
  if (demo) {
    out.landCapacity = clamp01(num(demo.capacity) / 3);
    out.prosperity = clamp01(demo.prosperity);
    out.storeYears = clamp01(demo.storeYears);
    if (Number.isFinite(Number(demo.slowSupply))) out.slowFoodSupply = clamp01(num(demo.slowSupply) / Math.max(1, num(demo.future, 1)) / 2);
  }
  if (need > 0) out.provisionsMonths = clamp01(num(state.stockpile && state.stockpile.provisions) / (need * yearTicks / 12) / 12);
  const season = state.season || {};
  const order = Array.isArray(config.seasons && config.seasons.order) ? config.seasons.order : ['spring', 'summer', 'autumn', 'winter'];
  const duration = num(season.duration, num(config.seasons && config.seasons.durationTicks, 200));
  const winterIndex = order.indexOf('winter');
  if (winterIndex >= 0 && season.name) {
    const current = order.indexOf(season.name);
    const seasonsAhead = (winterIndex - current + order.length) % order.length;
    const ticks = seasonsAhead * duration - num(season.tickInSeason) * (seasonsAhead > 0 ? 1 : 0);
    out.winterNear = clamp01(1 - Math.max(0, ticks) / yearTicks);
  }
  const climate = state.climate;
  if (climate && climate.current) {
    out.climateIndex = clamp01(num(climate.current.index, 1) - 0.4);
    out.climateOmen = clamp01(num(climate.omen, 1) - 0.4);
  }
  const layers = state.mapLayers;
  const structures = state.structures || [];
  const fields = structures.filter((s) => s.type === 'field' && s.crop);
  if (layers && fields.length) {
    const rainfed = num(config.agriculture && config.agriculture.irrigation && config.agriculture.irrigation.rainfedYield, 0.45);
    let fert = 0; let water = 0;
    for (const f of fields) {
      const i = f.y * layers.width + f.x;
      fert += layers.fertility[i];
      water += rainfed + (1 - rainfed) * Math.min(1, layers.irrigation[i]);
    }
    out.fieldFertility = clamp01(fert / fields.length);
    out.fieldWater = clamp01(water / fields.length);
  }
  if (state.demographyLand && need > 0) out.freeFarmland = clamp01(num(state.demographyLand.value) / need / 3);
  out.canalCoverage = clamp01(structures.filter((s) => s.type === 'canal').length / 80);
  if (layers && layers.ecologyReady && state.terrain) {
    let sum = 0; let n = 0;
    for (let y = 0; y < layers.height; y += 1) for (let x = 0; x < layers.width; x += 1) {
      if (state.terrain.types[y][x] !== 'forest') continue;
      sum += layers.forest[y * layers.width + x]; n += 1;
    }
    out.forestNear = n ? clamp01(sum / n) : 0;
  }
  const farms = structures.filter((s) => s.type === 'farm' && s.herd);
  if (farms.length) out.herdFill = clamp01(farms.reduce((a, f) => a + num(f.herd.animals), 0) / farms.length / 40);
  const routes = state.hunting && Array.isArray(state.hunting.routes) ? state.hunting.routes : [];
  if (routes.length) {
    const capacity = routes.reduce((a, r) => a + num(r.capacity), 0);
    out.routeStock = capacity > 0 ? clamp01(routes.reduce((a, r) => a + num(r.stock) + num(r.away), 0) / capacity) : 0;
  }
  if (population > 0) {
    out.meanHealth = clamp01(dwarves.reduce((a, d) => a + num(d.state && d.state.health, 1), 0) / population);
    out.sickShare = clamp01(dwarves.filter((d) => d.sick).length / population);
    const adultAge = num(config.population && config.population.aging && config.population.aging.adultAge, 150);
    const apprenticeEnd = num(config.demography && config.demography.stages && config.demography.stages.apprenticeEnd, 1000);
    out.apprenticeShare = clamp01(dwarves.filter((d) => num(d.ageTicks) >= adultAge && num(d.ageTicks) < apprenticeEnd).length / population);
    const oldAge = num(config.population && config.population.aging && config.population.aging.oldAgeStart, 5200);
    let exp = 0; let retiring = 0; let experienced = 0;
    for (const d of dwarves) {
      const values = Object.values(d.experience || {});
      if (!values.length) continue;
      const best = Math.max(...values.map((v) => num(v)));
      exp += best; experienced += 1;
      if (num(d.ageTicks) >= oldAge - yearTicks) retiring += best;
    }
    if (experienced) {
      out.meanExperience = clamp01(exp / experienced);
      out.retiringExperience = exp > 0 ? clamp01(retiring / exp) : 0;
    }
  }
  out.outbreakActive = state.health && state.health.outbreak ? 1 : 0;
  const castes = state.castes;
  if (castes && castes.adults > 0) {
    out.providerShare = clamp01(castes.counts.providers / castes.adults);
    out.guardShare = clamp01(castes.counts.guards / castes.adults);
    out.delverShare = clamp01(castes.counts.delvers / castes.adults);
  }
  const knowledge = state.knowledge;
  const techniques = config.knowledge && config.knowledge.techniques ? Object.keys(config.knowledge.techniques).length : 0;
  if (knowledge && techniques) out.techniqueProgress = clamp01(Object.keys(knowledge.unlocked || {}).length / techniques);
  out.outposts = clamp01((Array.isArray(state.villages) ? state.villages.length - 1 : 0) / 4);
  const lode = lodeView(state, config);
  if (lode) {
    out.lodeProgress = clamp01(lode.progress);
    if (lode.surfaceCap > 0) out.lodeSurfaceLeft = lode.surfaceDry ? 0 : clamp01(1 - num(lode.surface) / lode.surfaceCap);
    const goal = num(lode.reserve) * num(config.endgame && config.endgame.lode && config.endgame.lode.endShare);
    if (goal > 0) out.lodeDeepShare = clamp01(num(lode.deep) / goal);
  }
  return out;
}

module.exports = { V2_FEATURE_NAMES, buildV2Features };
