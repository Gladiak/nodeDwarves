'use strict';
/*
Solidity probe (STRATEGY.md plan P, step P0): how solid is a colony, not how large. Plays the scorecard's own
episodes (experiments/challenge_probe.js runEpisode) with a read-only tracker sampled every 20 ticks and closed
every season, then judges four axes with the thresholds fixed with the user before any number:
  stability         avoidable deaths per 100 dwarf-years, extinction, 20% drops, year-to-year variation
  self-sufficiency  food and drink produced against need in the worst season of each year, food months in store
  workforce         able adults against the labor asked, dependants per adult
  advance           Underrealm depth, ruins, expeditions, artifacts, cycle ends (measured only)
  realism           REALISM.md stage 0, measured only: idle by season, fields rotted, outbreaks (from wells too),
                    wells fouled by a latrine, food by source, deaths by cause
Population is reported only. Measurement only: it never writes models/ or config.json, and the tracker only reads
the state (a tracked game is identical to an untracked one).

Usage:
  node experiments/solidity_probe.js --player default|policy:<file> [--profile '{"family":{"u":0,"from":9600}}']
    [--horizon 20k] [--ticks <n>] [--games 48] [--seed-base 2800001] [--stride 1] [--seeds a,b,...] [--stop-at-cycle]
    [--size <width>x<height>] [--workers 10] --out <file>
  (--stride k plays every k-th game of the plan: set D with --stride 2 keeps 12 standard games and 4 of each hard scenario;
  --seeds plays only the listed games of the plan, each the same game it is in the full set;
  --size founds every game's world at that terminal size instead of the measured 190x60, E261)
  node experiments/solidity_probe.js --report <file> [<file> ...]
*/

const fs = require('fs');
const path = require('path');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
const SAMPLE = 20;
const SETTLED_FROM_TICK = 1600;
// The reward's avoidable causes, the single definition (src/ai/outcome_reward.js; guild missions included, EVIDENCE.md 6.1).
const { AVOIDABLE_CAUSES: AVOIDABLE } = require('../src/ai/outcome_reward');
const { dietShares } = require('../src/simulation/people/diet');
// Thresholds fixed with the user on 2026-12-02 (STRATEGY.md P0), before any number.
const THRESHOLDS = {
  avoidablePer100DwarfYears: 3.0,
  dropShare: 0.8,
  yearVariation: 0.10,
  worstSeasonSufficiency: 1.0,
  foodMonths: 6,
  laborRatioMin: 0.9,
  laborRatioMax: 1.2,
  dependantsPerAdult: 0.8,
  yearsShare: 0.9,
  distress: 0.6,
};

function parseArgs(argv) {
  const options = { player: 'default', profile: '', horizon: '20k', ticks: null, games: null, seedBase: 2800001, stride: 1, seeds: null,
    stopAtCycle: false, set: [], workers: Math.max(1, Math.min(10, os.cpus().length - 2)), out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (key === 'stopAtCycle') { options.stopAtCycle = true; continue; }
    if (key === 'set') { options.set.push(argv[i + 1]); i += 1; continue; }
    options[key] = argv[i + 1];
    i += 1;
  }
  for (const key of ['ticks', 'games', 'seedBase', 'workers', 'stride']) if (options[key] !== null) options[key] = Number(options[key]);
  if (!options.out) throw new Error('--out is required');
  return options;
}

// Probe options for the horizon: the scorecard's games (plan, scenarios, cadence, score grid), endgame on.
function probeOptions(options, config) {
  const ev = config.ai.evaluation;
  const horizon = ev.horizons.find((h) => h.name === options.horizon);
  if (!horizon) throw new Error(`unknown horizon ${options.horizon}`);
  return { plan: horizon.plan, ticks: options.ticks || horizon.ticks, episodes: options.games || horizon.games,
    seedBase: options.seedBase, sampleEvery: 250, stepTicks: ev.councilStepTicks, rewardEvery: ev.rewardEveryTicks,
    ...(horizon.plan === 'mixed' ? { scenarios: horizon.scenarios.join(',') } : {}), set: ['endgame.enabled=true', ...options.set],
    players: options.player, workers: options.workers, ...(options.size ? { size: parseSize(options.size) } : {}) };
}

// A `--size` value, "<width>x<height>" in terminal cells.
function parseSize(text) {
  const match = /^(\d+)x(\d+)$/.exec(String(text).trim());
  if (!match) throw new Error(`--size must be <width>x<height>, not ${text}`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

// Sum of a ledger book (cumulative per cycle), transfers and trade out left out.
function bookTotal(state, side, resource, skip = ['transfer', 'trade_out']) {
  const book = state.production && state.production.totals && state.production.totals[side] && state.production.totals[side][resource];
  if (!book) return 0;
  let total = 0;
  for (const [key, value] of Object.entries(book)) if (!skip.includes(key)) total += Number(value) || 0;
  return total;
}

// Drink produced so far this cycle in water units: water drawn, less the water brewed, plus the beer brewed at
// its relief (a unit of beer quenches beerRelief / waterRelief of a unit of water).
function drinkTotal(state, beerWeight) {
  const water = bookTotal(state, 'produced', 'water');
  const brewed = Number(state.production && state.production.totals && state.production.totals.used
    && state.production.totals.used.water && state.production.totals.used.water.brewing) || 0;
  return water - brewed + beerWeight * bookTotal(state, 'produced', 'beer');
}

// The read-only per-game tracker: hooks for runEpisode plus the season rows it closes.
function createTracker(config, profile, stopAtCycle) {
  const sim = { lifeStages: require(path.join(ROOT, 'src', 'simulation', 'people', 'life_stages')),
    castes: require(path.join(ROOT, 'src', 'simulation', 'people', 'castes')),
    tasks: require(path.join(ROOT, 'src', 'simulation', 'economy', 'v2_tasks')),
    water: require(path.join(ROOT, 'src', 'simulation', 'people', 'water_quality')) };
  // REALISM.md stage 0: the reach at which a latrine fouls a well, read with the switch off too.
  const foulReach = sim.water.waterQualitySettings(config).reach || 3;
  const { resolveYearTicks } = require(path.join(ROOT, 'src', 'telemetry', 'vitals'));
  const yearTicks = resolveYearTicks(config);
  const consumption = config.consumption || {};
  const beerWeight = Number(consumption.beerRelief ?? 0.5) / Math.max(1e-6, Number(consumption.waterRelief ?? 0.35));
  const seasonTicks = Math.max(1, Math.round(yearTicks / 4));
  const names = Object.keys(profile || {});
  const seasons = [];
  const milestones = { depth: {}, rooms: {}, artifacts: {}, cycles: [] };
  let cur = null;
  let last = null;
  let cycle = 0;
  const pops = [];
  const counter = (now, before) => (now >= before ? now - before : now);
  const read = (state) => ({
    deaths: { ...(state.deathsByCause || {}) },
    births: Number(state.birthsCount || 0),
    food: bookTotal(state, 'produced', 'food') + bookTotal(state, 'produced', 'provisions'),
    drink: drinkTotal(state, beerWeight),
    brewed: Number(state.production && state.production.totals && state.production.totals.used
      && state.production.totals.used.water && state.production.totals.used.water.brewing) || 0,
    drawn: bookTotal(state, 'produced', 'water'),
    started: Number(state.ruins && state.ruins.stats && state.ruins.stats.started || 0),
    won: Number(state.ruins && state.ruins.stats && state.ruins.stats.successes || 0),
    lost: Number(state.ruins && state.ruins.stats && state.ruins.stats.failures || 0),
    // REALISM.md stage 0: fields sown and rotted, outbreaks (from a fouled well too) and food produced by source.
    sown: Number(state.agriculture && state.agriculture.stats && state.agriculture.stats.sown || 0),
    rotted: Number(state.agriculture && state.agriculture.stats && state.agriculture.stats.rotted || 0),
    // REALISM.md R2: fields harvested and tended, the food harvested and the food the harvest window took.
    harvested: Number(state.agriculture && state.agriculture.stats && state.agriculture.stats.harvested || 0),
    tended: Number(state.agriculture && state.agriculture.stats && state.agriculture.stats.tended || 0),
    harvestedFood: Number(state.agriculture && state.agriculture.stats && state.agriculture.stats.harvestedFood || 0),
    windowLost: Number(state.agriculture && state.agriculture.stats && state.agriculture.stats.windowLost || 0),
    // REALISM.md R2 part 2: the meadows mown, the hay made, the animals slaughtered for want of hay and their meat,
    // and the animals lost to a hungry winter.
    mown: Number(state.herding && state.herding.stats && state.herding.stats.mown || 0),
    hay: Number(state.herding && state.herding.stats && state.herding.stats.hay || 0),
    culled: Number(state.herding && state.herding.stats && state.herding.stats.culled || 0),
    slaughterFood: Number(state.herding && state.herding.stats && state.herding.stats.slaughterFood || 0),
    starved: Number(state.herding && state.herding.stats && state.herding.stats.starved || 0),
    outbreaks: Number(state.health && state.health.stats && state.health.stats.outbreaks || 0),
    waterOutbreaks: Number(state.health && state.health.stats && state.health.stats.waterOutbreaks || 0),
    foodBy: { ...((state.production && state.production.totals && state.production.totals.produced
      && state.production.totals.produced.food) || {}) },
  });
  const openSeason = (index) => ({ s: index, n: 0, pop: 0, adults: 0, children: 0, elders: 0, able: 0, busy: 0, open: 0,
    distress: 0, hungry: 0, thirsty: 0, levy: 0, needFood: 0, needDrink: 0, food: 0, drink: 0, avoidable: 0, deaths: {}, births: 0,
    expeditions: 0, won: 0, lost: 0, foodMonths: null, drinkMonths: null, beerMonths: null, brewed: 0, drawn: 0, depth: 0, cycle: 0, wells: 0, houses: 0, structures: 0, settlements: 0, upgrades: 0, sites: 0, lodges: 0, parties: 0, members: 0, short: 0, explorers: 0, rank: null, boons: {},
    name: null, sown: 0, rotted: 0, harvested: 0, tended: 0, harvestedFood: 0, windowLost: 0, mown: 0, hay: 0, culled: 0, slaughterFood: 0, starved: 0, outbreaks: 0, waterOutbreaks: 0, foodBy: {}, fouled: 0, fouling: 0, latrines: 0,
    dietN: 0, protein: 0, greens: 0, defProtein: 0, defGreens: 0 });
  const seenParties = new WeakSet();
  let barnSince = null;
  let wantSeen = 0;
  const guild = {};
  const partyMin = Math.max(1, Math.floor(Number(config.ruins && config.ruins.expedition && config.ruins.expedition.partySizeMin || 1)));
  const hooks = {
    action(state, cfg, tick, action) {
      if (!names.length) return action;
      const forced = {};
      for (const name of names) if (tick >= Number(profile[name].from || 0)) forced[name] = Number(profile[name].u);
      if (!Object.keys(forced).length) return action;
      return { ...(action || {}), levers: { ...((action && action.levers) || {}), ...forced } };
    },
    after(state, cfg, tick, runtime) {
      const index = Math.floor((tick - 1) / seasonTicks);
      if (!cur || cur.s !== index) {
        cur = openSeason(index);
        seasons.push(cur);
      }
      const now = read(state);
      const cycleNow = Number(state.cycleStats && state.cycleStats.count || 0);
      if (cycleNow !== cycle) {
        // A cycle end replaces the state: its counters start again from zero.
        milestones.cycles.push(tick);
        cycle = cycleNow;
        last = { deaths: {}, births: 0, food: 0, drink: 0, brewed: 0, drawn: 0, started: 0, won: 0, lost: 0,
          sown: 0, rotted: 0, harvested: 0, tended: 0, harvestedFood: 0, windowLost: 0, mown: 0, hay: 0, culled: 0, slaughterFood: 0, starved: 0, outbreaks: 0, waterOutbreaks: 0, foodBy: {} };
      }
      if (last) {
        for (const [cause, count] of Object.entries(now.deaths)) {
          const delta = counter(Number(count) || 0, Number(last.deaths[cause] || 0));
          if (delta > 0) {
            cur.deaths[cause] = (cur.deaths[cause] || 0) + delta;
            if (AVOIDABLE.includes(cause)) cur.avoidable += delta;
          }
        }
        cur.births += counter(now.births, last.births);
        cur.food += Math.max(0, counter(now.food, last.food));
        cur.drink += Math.max(0, counter(now.drink, last.drink));
        cur.brewed += Math.abs(counter(Math.abs(now.brewed), Math.abs(last.brewed)));
        cur.drawn += Math.max(0, counter(now.drawn, last.drawn));
        cur.expeditions += counter(now.started, last.started);
        cur.won += counter(now.won, last.won);
        cur.lost += counter(now.lost, last.lost);
        for (const key of ['sown', 'rotted', 'harvested', 'tended', 'harvestedFood', 'windowLost', 'mown', 'hay', 'culled', 'slaughterFood', 'starved', 'outbreaks', 'waterOutbreaks']) cur[key] += Math.max(0, counter(now[key], last[key]));
        for (const [source, value] of Object.entries(now.foodBy)) {
          const delta = Math.max(0, counter(Number(value) || 0, Number(last.foodBy[source] || 0)));
          if (delta > 0) cur.foodBy[source] = (cur.foodBy[source] || 0) + delta;
        }
      }
      last = now;
      const depth = Number(state.underrealm && state.underrealm.maxUnlockedDepth || 0);
      const key = `${cycle}:${depth}`;
      if (depth > 0 && !milestones.depth[key]) milestones.depth[key] = tick;
      const rooms = Number(state.ruins && state.ruins.roomsCleared || 0);
      if (rooms > 0 && !milestones.rooms[`${cycle}:${rooms}`]) milestones.rooms[`${cycle}:${rooms}`] = tick;
      const artifacts = state.ruins && state.ruins.artifactsFound ? Object.values(state.ruins.artifactsFound).filter(Boolean).length : 0;
      if (artifacts > 0 && !milestones.artifacts[`${cycle}:${artifacts}`]) milestones.artifacts[`${cycle}:${artifacts}`] = tick;
      cur.depth = depth;
      cur.cycle = cycle;
      // X2 D-c: the size of every party that leaves, and how many leave below `partySizeMin`.
      for (const expedition of (state.ruins && state.ruins.expeditions) || []) {
        if (!expedition || seenParties.has(expedition)) continue;
        seenParties.add(expedition);
        const size = Array.isArray(expedition.dwarfIds) ? expedition.dwarfIds.length : 0;
        cur.parties += 1;
        cur.members += size;
        if (size < partyMin) cur.short += 1;
      }
      if (tick % SAMPLE !== 0) return;
      const dwarves = state.dwarves || [];
      const ledger = state.production || {};
      const need = ledger.needPerTick || {};
      cur.n += 1;
      // REALISM.md R3: the diet's protein and greens shares and the samples with a deficiency (only with the diet on).
      if (state.health && state.health.diet) {
        const shares = dietShares(state);
        if (shares) { cur.dietN += 1; cur.protein += shares.herd + shares.wild; cur.greens += shares.greens; }
        const levels = state.health.diet.levels || {};
        if (Number(levels.protein) > 0) cur.defProtein += 1;
        if (Number(levels.greens) > 0) cur.defGreens += 1;
      }
      cur.pop += dwarves.length;
      pops.push([tick, dwarves.length, cycle]);
      let able = 0;
      let busy = 0;
      let explorers = 0;
      for (const dwarf of dwarves) {
        if (dwarf.lifeStage === 'child') cur.children += 1;
        else if (dwarf.lifeStage === 'elder') cur.elders += 1;
        else cur.adults += 1;
        // Explorers' Guild members away count as able adults at work (EVIDENCE.md 6.1 rule).
        const work = sim.lifeStages.workforceState(dwarf, cfg);
        if (work) {
          able += 1;
          if (work === 'busy') busy += 1;
        }
        if (dwarf.guildPartyId) explorers += 1;
        const needs = dwarf.needs || {};
        const hungry = Number(needs.hunger || 0) >= THRESHOLDS.distress;
        const thirsty = Number(needs.thirst || 0) >= THRESHOLDS.distress;
        if (hungry || thirsty) cur.distress += 1;
        if (hungry) cur.hungry += 1;
        if (thirsty) cur.thirsty += 1;
      }
      cur.able += able;
      cur.busy += busy;
      cur.explorers += explorers;
      cur.open += sim.tasks.openTaskCount(state, cfg, runtime);
      if (sim.castes.levyActive(state, cfg)) cur.levy += 1;
      cur.needFood += Number(need.food || 0) * SAMPLE;
      cur.needDrink += Number(need.water || 0) * SAMPLE;
      const monthTicks = yearTicks / 12;
      const stock = state.stockpile || {};
      const food = Math.max(0, Number(stock.food || 0)) + Math.max(0, Number(stock.provisions || 0));
      const drink = Math.max(0, Number(stock.water || 0)) + Math.max(0, Number(stock.beer || 0));
      cur.foodMonths = Number(need.food) > 0 ? food / (Number(need.food) * monthTicks) : null;
      // STRUGGLE.md: food still in sheaves (threshing), in months of need.
      cur.sheafMonths = Number(need.food) > 0 ? (Number(state.agriculture && state.agriculture.sheaves) || 0) / (Number(need.food) * monthTicks) : 0;
      // Its dead of want while a month of food, ready or in sheaves, has lain there for a whole month (thirst counts as
      // want): a fault of the council, not a famine.
      const want = Number((state.deathsByCause || {}).starvation || 0);
      if (barnSince !== null && tick - barnSince >= monthTicks) cur.besideBarn = (cur.besideBarn || 0) + Math.max(0, want - wantSeen);
      barnSince = (cur.foodMonths || 0) + cur.sheafMonths >= 1 ? (barnSince === null ? tick : barnSince) : null;
      wantSeen = want;
      cur.drinkMonths = Number(need.water) > 0 ? drink / (Number(need.water) * monthTicks) : null;
      cur.beerMonths = Number(need.water) > 0 ? Math.max(0, Number(stock.beer || 0)) * beerWeight / (Number(need.water) * monthTicks) : null;
      cur.wells = (state.structures || []).filter((structure) => structure.type === 'well').length;
      // REALISM.md stage 0: the season's name, the wells fouled by a latrine and the latrines fouling one.
      cur.name = state.season && state.season.name ? state.season.name : cur.name;
      cur.fouled = sim.water.fouledWells(state, foulReach).length;
      cur.fouling = sim.water.foulingSources(state, foulReach).length;
      cur.latrines = (state.structures || []).filter((structure) => structure.type === 'latrine').length;
      // Map crowding (EVIDENCE.md 6.2): houses and all structures standing at the last sample.
      cur.houses = (state.structures || []).filter((structure) => structure.type === 'house').length;
      cur.structures = (state.structures || []).length;
      // Use of the X2 caps: settlements, and the most structure upgrades, build sites and lodges at once in the season.
      cur.settlements = Array.isArray(state.villages) ? state.villages.length : 1;
      const jobs = state.jobs || [];
      cur.upgrades = Math.max(cur.upgrades, jobs.filter((job) => job.type === 'upgrade_structure').length);
      cur.sites = Math.max(cur.sites, jobs.filter((job) => job.type === 'build' || job.type === 'upgrade').length);
      cur.lodges = (state.structures || []).filter((structure) => structure.type === 'lodge').length;
      // Explorers' Guild (EVIDENCE.md 6.1): its counters and measured recalls in the first Age.
      cur.rank = state.guild ? state.guild.rank : null;
      // Stage 2 boons in force at this sample (timed: before their end tick).
      if (state.guild && state.guild.boons) {
        for (const [mission, boon] of Object.entries(state.guild.boons)) {
          const active = Number(boon.until || 0) > tick || Number(boon.charges || 0) > 0;
          if (active) cur.boons[mission] = (cur.boons[mission] || 0) + 1;
        }
      }
      if (state.guild && cycle === 0) {
        guild.points = state.guild.points;
        guild.rank = state.guild.rank;
        guild.stats = { ...state.guild.stats };
        guild.recalls = (state.guild.recalls || []).map((record) => ({ ...record }));
      }
    },
    stop(state) {
      return stopAtCycle && milestones.cycles.length > 0;
    },
  };
  return { hooks, seasons, milestones, pops, yearTicks, seasonTicks, guild };
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const share = (flags) => (flags.length ? flags.filter(Boolean).length / flags.length : null);

// Judge one game on the four axes from its season rows.
function judgeGame(tracker, episode) {
  const { seasons, pops, yearTicks, seasonTicks, milestones } = tracker;
  const ticks = episode.stoppedTick || (episode.extinctionTick || episode.ticks);
  const perYear = Math.round(yearTicks / seasonTicks);
  const years = [];
  for (let i = 0; i < seasons.length; i += perYear) years.push(seasons.slice(i, i + perYear));
  const settledYears = years.filter((list, y) => (y + 1) * yearTicks > SETTLED_FROM_TICK && list.length === perYear);
  // Stability.
  const dwarfYears = seasons.reduce((a, s) => a + s.pop * SAMPLE, 0) / yearTicks;
  const avoidable = seasons.reduce((a, s) => a + s.avoidable, 0);
  const rate = dwarfYears > 0 ? (100 * avoidable) / dwarfYears : null;
  let drops = 0;
  let inDrop = false;
  const window = Math.round(yearTicks / SAMPLE);
  for (let i = 0; i < pops.length; i += 1) {
    const [tick, pop, cycleOf] = pops[i];
    if (tick <= SETTLED_FROM_TICK) continue;
    // A new Age starts again from a founding colony: a drop is judged within one Age only.
    let high = 0;
    for (let j = Math.max(0, i - window); j < i; j += 1) if (pops[j][2] === cycleOf) high = Math.max(high, pops[j][1]);
    const dropping = high > 0 && pop < THRESHOLDS.dropShare * high;
    if (dropping && !inDrop) drops += 1;
    inDrop = dropping;
  }
  const fullYears = years.filter((list) => list.length === perYear);
  const yearMeans = fullYears.map((list) => mean(list.map((s) => (s.n ? s.pop / s.n : 0))));
  const changes = [];
  const halfYear = Math.floor(ticks / 2 / yearTicks);
  for (let y = Math.max(1, halfYear); y < yearMeans.length; y += 1) {
    // Year pairs across an Age end compare two different colonies and are left out.
    const ages = new Set([...fullYears[y - 1], ...fullYears[y]].map((s) => s.cycle));
    if (yearMeans[y - 1] > 0 && ages.size === 1) changes.push(Math.abs(yearMeans[y] - yearMeans[y - 1]) / yearMeans[y - 1]);
  }
  const variation = mean(changes);
  const extinct = Boolean(episode.extinctionTick);
  const stability = { rate, avoidable, dwarfYears, extinct, drops, variation,
    pass: rate !== null && rate <= THRESHOLDS.avoidablePer100DwarfYears && !extinct && drops === 0
      && (variation === null || variation <= THRESHOLDS.yearVariation) };
  // Self-sufficiency.
  const ratio = (made, need) => (need > 0 ? made / need : null);
  const yearRows = settledYears.map((list) => ({
    worstFood: Math.min(...list.map((s) => ratio(s.food, s.needFood) ?? Infinity)),
    worstDrink: Math.min(...list.map((s) => ratio(s.drink, s.needDrink) ?? Infinity)),
    foodMonthsMin: Math.min(...list.map((s) => (s.foodMonths === null ? Infinity : s.foodMonths))),
    yearFood: ratio(list.reduce((a, s) => a + s.food, 0), list.reduce((a, s) => a + s.needFood, 0)) ?? Infinity,
    yearDrink: ratio(list.reduce((a, s) => a + s.drink, 0), list.reduce((a, s) => a + s.needDrink, 0)) ?? Infinity,
  }));
  // Read beside the fixed rule: the same conditions on the whole year (the harvest comes in one season).
  const yearFoodYears = share(yearRows.map((r) => r.yearFood >= THRESHOLDS.worstSeasonSufficiency));
  const yearDrinkYears = share(yearRows.map((r) => r.yearDrink >= THRESHOLDS.worstSeasonSufficiency));
  const foodYears = share(yearRows.map((r) => r.worstFood >= THRESHOLDS.worstSeasonSufficiency));
  const drinkYears = share(yearRows.map((r) => r.worstDrink >= THRESHOLDS.worstSeasonSufficiency));
  const storeYears = share(yearRows.map((r) => r.foodMonthsMin >= THRESHOLDS.foodMonths));
  const samples = seasons.reduce((a, s) => a + s.pop, 0);
  const distressShare = samples > 0 ? seasons.reduce((a, s) => a + s.distress, 0) / samples : 0;
  const hungryShare = samples > 0 ? seasons.reduce((a, s) => a + s.hungry, 0) / samples : 0;
  const thirstyShare = samples > 0 ? seasons.reduce((a, s) => a + s.thirsty, 0) / samples : 0;
  const selfSufficiency = { foodYears, drinkYears, storeYears, distressShare, hungryShare, thirstyShare,
    yearFoodYears, yearDrinkYears,
    yearFood: mean(yearRows.map((r) => r.yearFood).filter(Number.isFinite)),
    yearDrink: mean(yearRows.map((r) => r.yearDrink).filter(Number.isFinite)),
    passYearly: [yearFoodYears, yearDrinkYears, storeYears].every((v) => v !== null && v >= THRESHOLDS.yearsShare),
    worstFood: mean(yearRows.map((r) => r.worstFood).filter(Number.isFinite)),
    worstDrink: mean(yearRows.map((r) => r.worstDrink).filter(Number.isFinite)),
    foodMonthsMin: mean(yearRows.map((r) => r.foodMonthsMin).filter(Number.isFinite)),
    pass: [foodYears, drinkYears, storeYears].every((v) => v !== null && v >= THRESHOLDS.yearsShare) };
  // Workforce.
  const laborRows = settledYears.map((list) => {
    const able = list.reduce((a, s) => a + s.able, 0);
    const asked = list.reduce((a, s) => a + s.busy + s.open, 0);
    const adults = list.reduce((a, s) => a + s.adults, 0);
    const dependants = list.reduce((a, s) => a + s.children + s.elders, 0);
    return { labor: asked > 0 ? able / asked : null, dependants: adults > 0 ? dependants / adults : null,
      idle: able > 0 ? (able - list.reduce((a, s) => a + s.busy, 0)) / able : null,
      levy: list.reduce((a, s) => a + s.levy, 0) / Math.max(1, list.reduce((a, s) => a + s.n, 0)) };
  });
  const laborYears = share(laborRows.map((r) => r.labor !== null && r.labor >= THRESHOLDS.laborRatioMin && r.labor <= THRESHOLDS.laborRatioMax));
  const dependantYears = share(laborRows.map((r) => r.dependants !== null && r.dependants <= THRESHOLDS.dependantsPerAdult));
  const workforce = { laborYears, dependantYears,
    labor: mean(laborRows.map((r) => r.labor).filter(Number.isFinite)),
    dependants: mean(laborRows.map((r) => r.dependants).filter(Number.isFinite)),
    idle: mean(laborRows.map((r) => r.idle).filter(Number.isFinite)),
    levy: mean(laborRows.map((r) => r.levy)),
    pass: [laborYears, dependantYears].every((v) => v !== null && v >= THRESHOLDS.yearsShare) };
  // Advance (measured only).
  const deaths = episode.deaths || {};
  const firstOf = (map) => Object.fromEntries(Object.entries(map).filter(([key]) => key.startsWith('0:')).map(([key, tick]) => [key.slice(2), tick]));
  const advance = { maxDepth: Math.max(0, ...seasons.map((s) => s.depth)), depthTicks: firstOf(milestones.depth),
    roomTicks: firstOf(milestones.rooms), artifactTicks: firstOf(milestones.artifacts), cycleEnds: milestones.cycles,
    expeditions: seasons.reduce((a, s) => a + s.expeditions, 0), won: seasons.reduce((a, s) => a + s.won, 0),
    lost: seasons.reduce((a, s) => a + s.lost, 0), ruinsDeaths: Number(deaths.ruins || 0), deepRaidDeaths: Number(deaths.deepRaid || 0) };
  const second = pops.filter(([tick]) => tick > ticks / 2).map(([, pop]) => pop);
  const population = { secondHalf: mean(second), peak: Math.max(0, ...pops.map(([, pop]) => pop)), final: pops.length ? pops[pops.length - 1][1] : 0 };
  return { ticks, stability, selfSufficiency, workforce, advance, population, realism: realismSummary(seasons),
    solid: stability.pass && selfSufficiency.pass && workforce.pass };
}

// REALISM.md stage 0, measured only: the idle share of the able adults by season, the fields rotted against the
// fields sown (and, R2, harvested, tended and the food the harvest window took; the meadows mown, the hay made, the
// animals slaughtered for want of hay, their meat and the animals a hungry winter took), outbreaks (and those a fouled well seeded), the wells fouled by a latrine and the latrines fouling a
// well at the last sample, the food produced by source, and the deaths by cause.
function realismSummary(seasons) {
  const idle = {};
  for (const name of ['spring', 'summer', 'autumn', 'winter']) {
    const list = seasons.filter((s) => s.name === name && s.able > 0);
    const able = list.reduce((a, s) => a + s.able, 0);
    idle[name] = able > 0 ? +((able - list.reduce((a, s) => a + s.busy, 0)) / able).toFixed(4) : null;
  }
  const sum = (key) => seasons.reduce((a, s) => a + (Number(s[key]) || 0), 0);
  const food = {};
  for (const s of seasons) for (const [source, value] of Object.entries(s.foodBy || {})) food[source] = (food[source] || 0) + value;
  const foodTotal = Object.values(food).reduce((a, b) => a + b, 0);
  const deaths = {};
  for (const s of seasons) for (const [cause, count] of Object.entries(s.deaths || {})) deaths[cause] = (deaths[cause] || 0) + count;
  const last = seasons.length ? seasons[seasons.length - 1] : {};
  const lost = sum('windowLost');
  return { idle, sown: sum('sown'), rotted: sum('rotted'), rottedShare: sum('sown') > 0 ? +(sum('rotted') / sum('sown')).toFixed(4) : null,
    harvested: sum('harvested'), tended: sum('tended'), harvestedFood: +sum('harvestedFood').toFixed(1), windowLost: +lost.toFixed(1),
    lostShare: sum('harvestedFood') + lost > 0 ? +(lost / (sum('harvestedFood') + lost)).toFixed(4) : null,
    mown: sum('mown'), hay: +sum('hay').toFixed(1), culled: +sum('culled').toFixed(1), slaughterFood: +sum('slaughterFood').toFixed(1), starved: +sum('starved').toFixed(1),
    outbreaks: sum('outbreaks'), waterOutbreaks: sum('waterOutbreaks'), fouled: Number(last.fouled || 0), fouling: Number(last.fouling || 0),
    wells: Number(last.wells || 0), latrines: Number(last.latrines || 0),
    diet: dietSummary(seasons),
    food: Object.fromEntries(Object.entries(food).sort((a, b) => b[1] - a[1]).map(([source, value]) => [source, +(foodTotal > 0 ? value / foodTotal : 0).toFixed(4)])),
    deaths };
}

// REALISM.md R3: the mean protein and greens shares of the diet over the seasons, and the share of seasons (and of
// winters and springs) with a deficiency at some sample; null with the diet off.
function dietSummary(seasons) {
  const list = seasons.filter((s) => s.dietN > 0);
  if (!list.length) return null;
  const mean = (key) => +(list.reduce((a, s) => a + s[key] / s.dietN, 0) / list.length).toFixed(4);
  const shareOf = (rows, key) => (rows.length ? +(rows.filter((s) => s[key] > 0).length / rows.length).toFixed(4) : null);
  const named = (name) => list.filter((s) => s.name === name);
  return { protein: mean('protein'), greens: mean('greens'), seasons: list.length,
    proteinSeasons: shareOf(list, 'defProtein'), greensSeasons: shareOf(list, 'defGreens'),
    greensSprings: shareOf(named('spring'), 'defGreens'), proteinWinters: shareOf(named('winter'), 'defProtein') };
}

// Compact season rows for later reading.
function seasonRows(seasons) {
  return seasons.map((s) => {
    const k = Math.max(1, s.n);
    return { s: s.s, pop: +(s.pop / k).toFixed(1), adults: +(s.adults / k).toFixed(1), dep: +((s.children + s.elders) / k).toFixed(1),
      able: +(s.able / k).toFixed(1), busy: +(s.busy / k).toFixed(1), open: +(s.open / k).toFixed(1), explorers: +(s.explorers / k).toFixed(1), levy: +(s.levy / k).toFixed(2),
      distress: +(s.distress / Math.max(1, s.pop)).toFixed(3), food: +(s.needFood > 0 ? s.food / s.needFood : 0).toFixed(3),
      drink: +(s.needDrink > 0 ? s.drink / s.needDrink : 0).toFixed(3), foodMo: s.foodMonths === null ? null : +s.foodMonths.toFixed(1), sheafMo: +(s.sheafMonths || 0).toFixed(1),
      drinkMo: s.drinkMonths === null ? null : +s.drinkMonths.toFixed(1), beerMo: s.beerMonths === null ? null : +s.beerMonths.toFixed(2),
      brewed: +s.brewed.toFixed(1), drawn: +s.drawn.toFixed(1), avoid: s.avoidable, births: s.births, depth: s.depth, cycle: s.cycle,
      wells: s.wells, houses: s.houses, structures: s.structures, settlements: s.settlements, upgrades: s.upgrades, sites: s.sites, lodges: s.lodges, parties: s.parties, members: s.members, short: s.short,
      // Avoidable deaths by cause and the guild rank at the last sample (stage 2 sizing, EVIDENCE.md 6.1).
      besideBarn: s.besideBarn || 0,
      causes: Object.fromEntries(Object.entries(s.deaths || {}).filter(([cause, count]) => count > 0 && AVOIDABLE.includes(cause))), rank: s.rank,
      boons: Object.fromEntries(Object.entries(s.boons || {}).map(([mission, count]) => [mission, +(count / k).toFixed(2)])),
      // REALISM.md stage 0.
      name: s.name, sown: s.sown, rotted: s.rotted, harvested: s.harvested, tended: s.tended, windowLost: +s.windowLost.toFixed(1), mown: s.mown, culled: +s.culled.toFixed(1), outbreaks: s.outbreaks, waterOutbreaks: s.waterOutbreaks, fouled: s.fouled, fouling: s.fouling, latrines: s.latrines,
      protein: s.dietN ? +(s.protein / s.dietN).toFixed(3) : null, greens: s.dietN ? +(s.greens / s.dietN).toFixed(3) : null,
      defProtein: s.defProtein, defGreens: s.defGreens };
  });
}

function runWorker() {
  const { task, options, profile, stopAtCycle } = workerData;
  const probe = require(path.join(ROOT, 'experiments', 'challenge_probe.js'));
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const tracker = createTracker(loadConfig(), profile, stopAtCycle);
  // The wild herds and the hunting of the first Age (E195), read every 20 ticks until its end (an Age end replaces
  // the state and its counters).
  let hunting = null;
  let fishery = null;
  // The Merchants' trade of the first Age (`trade.money`): the treasury, its income and expense, goods sold and bought.
  let trade = null;
  // Surface raids of the first Age and, with `raids.patrols`, the guards' patrols (fights, beasts slain, guards fallen).
  let raids = null;
  // REALISM.md R1 of the first Age: water outbreaks, whether one was traced to a well, latrines moved, wells deepened.
  let water = null;
  // REALISM.md R6 of the first Age: floods (fields under water, houses damaged, drownings) and house fires.
  let disasters = null;
  // The wealth's pull on the raids (`trade.wealthRaids`, E285): the mean and the highest chance factor of the first Age.
  const { wealthPull } = require(path.join(ROOT, 'src', 'simulation', 'economy', 'wealth'));
  const pull = { samples: 0, chance: 0, max: 1, perDwarf: 0 };
  const after = tracker.hooks.after;
  const hooks = { ...tracker.hooks, after(state, config, ...rest) {
    if (!Number(state.cycleStats && state.cycleStats.count || 0) && Number(state.tick || 0) % SAMPLE === 0) {
      hunting = huntingSummary(state);
      fishery = fisherySummary(state, config);
      trade = tradeSummary(state);
      water = waterSummary(state);
      disasters = disasterSummary(state, config);
      const wealth = wealthPull(state, config);
      if (wealth) {
        pull.samples += 1;
        pull.chance += wealth.chance;
        pull.perDwarf += wealth.perDwarf;
        pull.max = Math.max(pull.max, wealth.chance);
      }
      raids = { count: Number((state.raidStats && state.raidStats.count) || 0), deaths: Number((state.raidStats && state.raidStats.deaths) || 0),
        ...(state.patrols ? { patrols: { ...state.patrols } } : {}) };
    }
    return after ? after(state, config, ...rest) : undefined;
  } };
  const episode = probe.runEpisode(task, options, hooks);
  const summary = probe.summarize(episode);
  parentPort.postMessage({ seed: task.seed, scenario: task.scenario, player: task.player, summary: {
    final_pop: summary.final_pop, avoidable_deaths: summary.avoidable_deaths, mean_pop_second_half: summary.mean_pop_second_half,
    extinction_tick: summary.extinction_tick, outcome_score: summary.outcome_score, births: summary.births, deaths: summary.deaths },
  stoppedTick: episode.stoppedTick || null, judged: judgeGame(tracker, episode), seasons: seasonRows(tracker.seasons),
  ...(tracker.guild.stats ? { guild: tracker.guild } : {}), ...(hunting ? { hunting } : {}), ...(fishery ? { fishery } : {}), ...(raids ? { raids } : {}),
  ...(trade ? { trade } : {}), ...(water ? { water } : {}), ...(disasters ? { disasters } : {}),
  ...(pull.samples ? { wealth: { chance: +(pull.chance / pull.samples).toFixed(4), max: +pull.max.toFixed(4), perDwarf: Math.round(pull.perDwarf / pull.samples) } } : {}) });
}

// The treasury and its books so far (TRADE.md stages 1-3): coins, income and expense (by kind), every good's units
// and coins sold and bought, and with their switches the caravans' tally, the merchant house's rank and the
// mercenaries hired; null with money off.
function tradeSummary(state) {
  const record = state.trade;
  if (!record || !record.total) return null;
  const round = (map) => Object.fromEntries(Object.entries(map || {}).map(([good, entry]) => [good, { units: Math.round(entry.amount), coins: Math.round(entry.coins) }]));
  const caravans = record.caravans ? { ...record.caravans.stats, ships: record.caravans.ships.length, shipsBuilt: record.caravans.shipsBuilt } : null;
  const house = record.house ? { rank: record.house.rank, points: Math.round(record.house.points) } : null;
  const mercenaries = record.mercenaries ? { hired: record.mercenaries.hired, paid: Math.round(record.mercenaries.paid) } : null;
  const risks = record.risks ? { ...record.risks.stats, goodwill: record.towns.map((town) => +Number(town.goodwill || 0).toFixed(2)) } : null;
  const rounded = (map) => Object.fromEntries(Object.entries(map || {}).map(([kind, coins]) => [kind, Math.round(Number(coins) || 0)]));
  const byKind = { income: rounded(record.total.incomeByKind), expense: rounded(record.total.expenseByKind) };
  return { coins: Math.round(record.coins), income: Math.round(record.total.income), expense: Math.round(record.total.expense),
    sold: round(record.total.sold), bought: round(record.total.bought), byKind,
    ...(caravans ? { caravans } : {}), ...(house ? { house } : {}), ...(mercenaries ? { mercenaries } : {}), ...(risks ? { risks } : {}) };
}

// Water quality so far (REALISM.md R1): water outbreaks, traced (and when, with the learned siting of E291), latrines moved, wells deepened and deep, and whether
// the water ran short in a drought; null while none of it happened.
function waterSummary(state) {
  const health = state.health || {};
  const works = state.waterWorks || {};
  const out = { waterOutbreaks: Number(health.stats && health.stats.waterOutbreaks || 0), traced: Boolean(health.water && health.water.traced),
    tracedTick: health.water && Number.isFinite(health.water.tracedTick) ? health.water.tracedTick : null,
    moved: Number(health.stats && health.stats.moved || 0), deepened: Number(works.stats && works.stats.deepened || 0),
    deepWells: (state.structures || []).filter((s) => s.type === 'well' && Number(s.level || 1) >= 2).length,
    droughtShort: works.droughtShort === true };
  return Object.values(out).some(Boolean) ? out : null;
}

// Floods and fires so far (REALISM.md R6): floods, the fields they covered, the buildings they damaged, the
// provisions spoiled and the dwarves drowned; fires, put out, houses burnt, spread and the dead; buildings mended and
// rebuilt; the plain's cells, the houses standing on it at the last sample and whether the council learned the flood
// line; null with both switches off.
function disasterSummary(state, config) {
  const plain = require(path.join(ROOT, 'src', 'simulation', 'land', 'flood_plain'));
  const flood = plain.floodSettings(config);
  const fires = config.disasters && config.disasters.fires && config.disasters.fires.enabled === true;
  if (!flood.enabled && !fires) return null;
  const record = state.disasters || {};
  const out = {};
  if (flood.enabled) {
    const stats = (record.flood && record.flood.stats) || {};
    const cells = plain.floodPlain(state, flood);
    const houses = (state.structures || []).filter((s) => s.type === 'house');
    out.floods = { floods: Number(stats.floods || 0), fields: Number(stats.fieldsFlooded || 0), damaged: Number(stats.buildingsDamaged || 0),
      provisionsLost: +Number(stats.provisionsLost || 0).toFixed(1), drowned: Number(stats.drowned || 0), plainCells: cells ? cells.cells : 0,
      housesOnPlain: houses.filter((h) => plain.riseAt(cells, h.x, h.y) < Infinity).length, houses: houses.length,
      learned: Boolean(record.flood && record.flood.seen),
      ...(flood.great.enabled ? { bridges: Number(stats.bridgesLost || 0), hay: +Number(stats.hayLost || 0).toFixed(1),
        carried: Number(stats.storesCarried || 0), held: Number(stats.fieldsHeld || 0), dykes: Number(stats.dykesRaised || 0) } : {}) };
  }
  if (fires) {
    const stats = (record.fires && record.fires.stats) || {};
    out.fires = { fires: Number(stats.fires || 0), saved: Number(stats.saved || 0), burnt: Number(stats.burnt || 0),
      spread: Number(stats.spread || 0), deaths: Number(stats.deaths || 0),
      stone: (state.structures || []).filter((s) => s.type === 'house' && (s.walls === 'stone' || Number(s.level || 1) >= Number(config.disasters.fires.stoneLevel))).length,
      houses: (state.structures || []).filter((s) => s.type === 'house').length, stoneWalls: Boolean(record.fires && record.fires.stoneWalls) };
  }
  out.mended = Number((record.stats && record.stats.mended) || 0);
  out.rebuilt = Number((record.stats && record.stats.rebuilt) || 0);
  out.damagedNow = (state.structures || []).filter((s) => s.damage).length;
  return out;
}

// Wild herds and hunting so far (E195): food hunted (at the ranges too) against the fields' harvest,
// hunts and hunt deaths, and each route's herd (on its ranges and on the move) against its carrying capacity.
function huntingSummary(state) {
  const record = state.hunting;
  if (!record || !Array.isArray(record.routes)) return null;
  const stats = record.stats || {};
  const moving = new Map();
  for (const herd of (state.wildlife && state.wildlife.herds) || []) {
    if (herd && herd.routeId) moving.set(herd.routeId, (moving.get(herd.routeId) || 0) + Number(herd.remaining || 0));
  }
  return {
    food: Math.round(Number(stats.food || 0)), rangeFood: Math.round(Number(stats.rangeFood || 0)), hunts: Number(stats.hunts || 0),
    deaths: Number(stats.deaths || 0), fields: Math.round(Number((state.agriculture && state.agriculture.stats && state.agriculture.stats.harvestedFood) || 0)),
    routes: record.routes.map((route) => ({ herd: +(Number(route.stock || 0) + Number(route.away || 0) + (moving.get(route.id) || 0)).toFixed(1),
      carrying: route.carrying === undefined ? null : +Number(route.carrying).toFixed(1), capacity: +Number(route.capacity || 0).toFixed(1) })),
  };
}

// Fishing, the sea and coastal water so far (FISHING.md 10): fish landed, eaten, cured and spoiled, its share of the
// food produced, the fished bodies' stocks against their capacity, boats, trips, losses and drownings, salt, and the
// coastal wells, cisterns and stills; null when none of it is on.
function fisherySummary(state, config) {
  const record = state.fishery;
  const sea = state.seaWorks;
  const coast = state.coastalWater;
  if (!record && !coast && !state.waterCrossing) return null;
  const out = { drowned: Number(state.deathsByCause && state.deathsByCause.drowning || 0) };
  if (record) {
    const stats = record.stats || {};
    const food = bookTotal(state, 'produced', 'food');
    const eaten = Number(stats.eaten || 0);
    const cured = Number(stats.cured || 0);
    const { fishBodies } = require(path.join(ROOT, 'src', 'simulation', 'land', 'fish_stocks'));
    const { bodies } = fishBodies(state.terrain, config);
    const fished = new Set((state.structures || []).filter((s) => s && s.bodyId).map((s) => s.bodyId));
    const stocks = bodies.filter((b) => b.K > 0 && (fished.has(b.id) || (b.kind === 'offshore' && fished.has(b.of))))
      .map((b) => ({ kind: b.kind, share: +(Number(record.books[b.id] ? record.books[b.id].N : 0) / b.K).toFixed(3) }));
    Object.assign(out, {
      landed: Math.round(Number(stats.landed || 0)), eaten: Math.round(eaten), cured: Math.round(cured), spoiled: Math.round(Number(stats.spoiled || 0)),
      curedBy: Object.fromEntries(Object.entries(stats.curedBy || {}).map(([k, v]) => [k, Math.round(Number(v))])),
      hut: Math.round(Number(stats.landed_hut || 0)), boat: Math.round(Number(stats.landed_boat || 0)), offshore: Math.round(Number(stats.landed_offshore || 0)),
      share: food + cured > 0 ? +((eaten + cured) / (food + cured)).toFixed(4) : 0, stocks,
      huts: (state.structures || []).filter((s) => s.type === 'fishing_hut').length,
      treasures: { crate: 0, chest: 0, coffer: 0, ...(stats.treasures || {}) },
      // Salted provisions (FISHING.md 14.2) and the river weirs (14.4), when on.
      salted: Math.round(Number(record.slow && record.slow.salted || 0)),
      ...(record.weirStats ? { weirs: (record.weirs || []).length, weirStats: record.weirStats } : {}),
    });
  }
  // The herds' salt factor at the last count and the water crossings (FISHING.md 14.2-14.3), when on.
  const herdLedger = state.modifierLedger && state.modifierLedger.herdYield && state.modifierLedger.herdYield.food;
  if (herdLedger && herdLedger.factors && herdLedger.factors.salt !== undefined) out.herdSalt = +Number(herdLedger.factors.salt).toFixed(3);
  if (state.waterCrossing) out.crossing = state.waterCrossing.stats;
  if (sea) Object.assign(out, { sea: sea.stats, salt: Math.round(Number(sea.salt || 0)) });
  if (coast) Object.assign(out, { coast: coast.stats });
  return out;
}

// Play games side by side, each in a fresh worker thread ({ task, options, profile, stopAtCycle } per game, the
// options as probeOptions gives them); resolves with their results in game order (also read by change_check.js).
function playGames(games, workers, onResult = null) {
  const results = new Array(games.length);
  let next = 0;
  return new Promise((resolve, reject) => {
    let active = 0;
    const launch = () => {
      if (next >= games.length) { if (active === 0) resolve(results); return; }
      const index = next;
      next += 1;
      active += 1;
      const worker = new Worker(__filename, { workerData: { profile: {}, stopAtCycle: false, ...games[index] } });
      worker.once('message', (result) => {
        results[index] = result;
        if (onResult) onResult(result, index);
      });
      worker.once('error', reject);
      worker.once('exit', () => { active -= 1; launch(); });
    };
    if (!games.length) { resolve(results); return; }
    for (let i = 0; i < Math.min(workers, games.length); i += 1) launch();
  });
}

async function run(options) {
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const config = loadConfig();
  const probe = require(path.join(ROOT, 'experiments', 'challenge_probe.js'));
  const popts = probeOptions(options, config);
  const stride = Math.max(1, Math.floor(options.stride || 1));
  const only = options.seeds ? new Set(String(options.seeds).split(',').map(Number)) : null;
  const tasks = probe.buildTasks(popts, config).filter((task, index) => index % stride === 0 && (!only || only.has(Number(task.seed))));
  const profile = options.profile ? JSON.parse(options.profile) : {};
  const started = Date.now();
  let done = 0;
  const results = await playGames(tasks.map((task) => ({ task, options: popts, profile, stopAtCycle: options.stopAtCycle })), options.workers, (result) => {
    done += 1;
    const j = result.judged;
    console.log(`[solidity] ${done}/${tasks.length} ${result.scenario} seed=${result.seed} ticks=${j.ticks} `
      + `pop=${result.summary.final_pop} rate=${j.stability.rate === null ? '-' : j.stability.rate.toFixed(2)} `
      + `depth=${j.advance.maxDepth} cycles=${j.advance.cycleEnds.length} ${((Date.now() - started) / 1000).toFixed(0)}s`);
  });
  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  fs.writeFileSync(options.out, `${JSON.stringify({ options, probe: popts, profile, thresholds: THRESHOLDS, results })}\n`);
  console.log(`[solidity] wrote ${options.out}`);
}

// Mean and standard error of a list (nulls left out).
function stat(values) {
  const list = values.filter((v) => v !== null && Number.isFinite(v));
  if (!list.length) return { mean: null, se: null, n: 0 };
  const m = mean(list);
  const sd = list.length > 1 ? Math.sqrt(list.reduce((a, v) => a + (v - m) ** 2, 0) / (list.length - 1)) : 0;
  return { mean: m, se: sd / Math.sqrt(list.length), n: list.length };
}

// Per-player axis table from one or more probe outputs (all games, standard and hard apart).
function report(files) {
  const fmt = (s, d = 2) => (s.mean === null ? '-' : `${s.mean.toFixed(d)}±${s.se.toFixed(d)}`);
  const pct = (v) => (v === null ? '-' : `${Math.round(v * 100)}%`);
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const label = `${data.options.player}${data.options.profile ? ` ${data.options.profile}` : ''}${(data.options.set || []).map((x) => ` --set ${x}`).join('')}`;
    for (const [name, filter] of [['all', () => true], ['standard', (r) => r.scenario === 'standard'], ['hard', (r) => r.scenario !== 'standard']]) {
      const list = data.results.filter(filter);
      if (!list.length) continue;
      const g = (f) => stat(list.map((r) => f(r.judged)));
      const pass = (f) => share(list.map((r) => f(r.judged)));
      console.log(`\n${path.basename(file)} ${label} [${name}, ${list.length} games]`);
      console.log(`  solid (stability+self-sufficiency+workforce) ${pct(pass((j) => j.solid))}, `
        + `with the yearly food/drink reading ${pct(pass((j) => j.stability.pass && j.selfSufficiency.passYearly && j.workforce.pass))}`);
      console.log(`  stability ${pct(pass((j) => j.stability.pass))}: rate ${fmt(g((j) => j.stability.rate))} /100dy, extinct ${list.filter((r) => r.judged.stability.extinct).length}, `
        + `games with drops ${list.filter((r) => r.judged.stability.drops > 0).length}, variation ${fmt(g((j) => j.stability.variation), 3)}`);
      console.log(`  self-sufficiency ${pct(pass((j) => j.selfSufficiency.pass))}: worst food ${fmt(g((j) => j.selfSufficiency.worstFood))} (years ok ${fmt(g((j) => j.selfSufficiency.foodYears))}), `
        + `worst drink ${fmt(g((j) => j.selfSufficiency.worstDrink))} (years ok ${fmt(g((j) => j.selfSufficiency.drinkYears))}), `
        + `food months min ${fmt(g((j) => j.selfSufficiency.foodMonthsMin), 1)} (years ok ${fmt(g((j) => j.selfSufficiency.storeYears))}), `
        + `hungry ${fmt(g((j) => j.selfSufficiency.hungryShare), 3)}, thirsty ${fmt(g((j) => j.selfSufficiency.thirstyShare), 3)}`);
      console.log(`    yearly reading ${pct(pass((j) => j.selfSufficiency.passYearly))}: food ${fmt(g((j) => j.selfSufficiency.yearFood))} (years ok ${fmt(g((j) => j.selfSufficiency.yearFoodYears))}), `
        + `drink ${fmt(g((j) => j.selfSufficiency.yearDrink))} (years ok ${fmt(g((j) => j.selfSufficiency.yearDrinkYears))})`);
      console.log(`  workforce ${pct(pass((j) => j.workforce.pass))}: able/asked ${fmt(g((j) => j.workforce.labor))} (years ok ${fmt(g((j) => j.workforce.laborYears))}), `
        + `dependants/adult ${fmt(g((j) => j.workforce.dependants))} (years ok ${fmt(g((j) => j.workforce.dependantYears))}), idle ${fmt(g((j) => j.workforce.idle))}, levy ${fmt(g((j) => j.workforce.levy))}`);
      console.log(`  advance: depth ${fmt(g((j) => j.advance.maxDepth))}, expeditions ${fmt(g((j) => j.advance.expeditions), 1)} (won ${fmt(g((j) => j.advance.won), 1)}, lost ${fmt(g((j) => j.advance.lost), 1)}), `
        + `rooms ${fmt(g((j) => Object.keys(j.advance.roomTicks).length), 1)}, artifacts ${fmt(g((j) => Object.keys(j.advance.artifactTicks).length), 1)}, `
        + `cycle ends ${list.filter((r) => r.judged.advance.cycleEnds.length > 0).length}/${list.length}, ruins deaths ${fmt(g((j) => j.advance.ruinsDeaths), 1)}`);
      const idleOf = (name) => fmt(g((j) => (j.realism ? j.realism.idle[name] : null)));
      console.log(`  realism (stage 0): idle spring ${idleOf('spring')}, summer ${idleOf('summer')}, autumn ${idleOf('autumn')}, winter ${idleOf('winter')}; `
        + `rotted ${fmt(g((j) => (j.realism ? j.realism.rottedShare : null)), 4)} of sown, harvest lost to the window ${fmt(g((j) => (j.realism ? j.realism.lostShare : null)), 4)}; meadows mown ${fmt(g((j) => (j.realism ? j.realism.mown : null)), 0)}, animals slaughtered ${fmt(g((j) => (j.realism ? j.realism.culled : null)), 1)} and starved ${fmt(g((j) => (j.realism ? j.realism.starved : null)), 1)}; outbreaks ${fmt(g((j) => (j.realism ? j.realism.outbreaks : null)), 1)} `
        + `(from wells ${fmt(g((j) => (j.realism ? j.realism.waterOutbreaks : null)), 1)}); fouled wells ${fmt(g((j) => (j.realism ? j.realism.fouled : null)), 1)} `
        + `of ${fmt(g((j) => (j.realism ? j.realism.wells : null)), 1)}, latrines fouling ${fmt(g((j) => (j.realism ? j.realism.fouling : null)), 1)} `
        + `of ${fmt(g((j) => (j.realism ? j.realism.latrines : null)), 1)}; disease deaths ${fmt(g((j) => (j.realism ? Number(j.realism.deaths.disease || 0) : null)), 2)}`);
      const diet = (key) => fmt(g((j) => (j.realism && j.realism.diet ? j.realism.diet[key] : null)), 3);
      if (list.some((r) => r.judged && r.judged.realism && r.judged.realism.diet)) {
        console.log(`  diet (R3): protein share ${diet('protein')}, greens ${diet('greens')}; seasons short of protein ${diet('proteinSeasons')} `
          + `(winters ${diet('proteinWinters')}), short of greens ${diet('greensSeasons')} (springs ${diet('greensSprings')})`);
      }
      const dis = (f) => stat(list.map((r) => (r.disasters ? f(r.disasters) : null)));
      if (list.some((r) => r.disasters)) {
        const d = (f, digits = 2) => fmt(dis(f), digits);
        console.log(`  disasters (R6): floods ${d((x) => (x.floods ? x.floods.floods : null))}, fields flooded ${d((x) => (x.floods ? x.floods.fields : null), 1)}, `
          + `houses damaged ${d((x) => (x.floods ? x.floods.damaged : null))}, drowned ${d((x) => (x.floods ? x.floods.drowned : null))}, `
          + `houses on the plain ${d((x) => (x.floods ? x.floods.housesOnPlain : null), 1)}; fires ${d((x) => (x.fires ? x.fires.fires : null))}, `
          + `put out ${d((x) => (x.fires ? x.fires.saved : null))}, houses burnt ${d((x) => (x.fires ? x.fires.burnt : null))}, `
          + `fire deaths ${d((x) => (x.fires ? x.fires.deaths : null))}`);
      }
      console.log(`  population (reported only): second half ${fmt(g((j) => j.population.secondHalf), 1)}, peak ${fmt(g((j) => j.population.peak), 1)}, final ${fmt(g((j) => j.population.final), 1)}`);
    }
  }
}

if (isMainThread) {
  if (require.main === module) {
    if (process.argv[2] === '--report') report(process.argv.slice(3));
    else run(parseArgs(process.argv.slice(2))).catch((error) => { console.error(error); process.exit(1); });
  }
} else {
  runWorker();
}

module.exports = { createTracker, judgeGame, playGames, probeOptions, THRESHOLDS };
