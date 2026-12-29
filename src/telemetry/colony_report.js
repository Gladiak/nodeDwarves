'use strict';

// Plain-language colony report for the in-game telemetry panel ([h]).
// Pure, read-only builders: they turn simulation state into short rows with a
// GOOD / WATCH / BAD verdict and one sentence explaining what the value means.
// Every player-facing word is in the config's language (locales/<lang>/report.json, see src/i18n.js);
// rows carry a stable `id` so lookups never depend on the translated label.

const { describeModifiers } = require('../simulation/modifier_ledger');
const { getSaltSettings, saltStock } = require('../simulation/economy/salt');
const { getStockpileTarget } = require('../simulation/economy/resources');
const { getFestivalStatus } = require('../simulation/culture/festivals');
const { getWorldEventStatus } = require('../simulation/conflict/world_events');
const { getExternalCampStatus } = require('../simulation/conflict/external_camps');
const { getSchismStatus } = require('../simulation/culture/schism');
const { getSocialDramaStatus } = require('../simulation/culture/social_drama');
const { getEpicConflictStatus } = require('../simulation/conflict/epic_conflicts');
const { getProductionSummary } = require('../simulation/economy/production_ledger');
const { lodeView } = require('../simulation/economy/lode');
const { waterQualitySettings, fouledWells, wellLevel } = require('../simulation/people/water_quality');
const { dietSettings, dietShares } = require('../simulation/people/diet');
const { floodSettings, activeFlood } = require('../simulation/land/flood_plain');
const { fireSettings } = require('../simulation/economy/fires');
const { seedSettings } = require('../simulation/land/seed_corn');
const { warmthSettings, clothedShare } = require('../simulation/people/warmth');
const { threshingSettings, sheavesOf } = require('../simulation/land/threshing');
const { colonyWeakness } = require('../simulation/people/weakness');
const { collectVitals, resolveYearTicks } = require('./vitals');
const { getSectionValue } = require('./telemetry');
const { ageName, seasonLabel, seasonName, nextRenown } = require('./calendar');
const { translator, maybeT, slugKey } = require('../i18n');

const STATUS_GOOD = 'good';
const STATUS_WATCH = 'watch';
const STATUS_BAD = 'bad';
const STATUS_INFO = 'info';
const STATUS_RANK = { [STATUS_INFO]: 0, [STATUS_GOOD]: 1, [STATUS_WATCH]: 2, [STATUS_BAD]: 3 };
const ESSENTIAL_RESOURCES = ['food', 'water', 'beer'];
const MATERIAL_RESOURCES = ['wood', 'stone', 'iron'];
const TRACKED_HISTORY_RESOURCES = [...ESSENTIAL_RESOURCES, ...MATERIAL_RESOURCES];
const RARE_RESOURCES = ['mithril', 'adamantio', 'mana_crystal', 'embersteel', 'ironshade', 'void_shard', 'ember_resin', 'expedition_kit'];
const THRESHOLD_KEYS = [
  'stock_watch_ratio', 'stock_bad_ratio', 'morale_watch', 'morale_bad', 'shortage_watch_score', 'shortage_bad_score',
  'runway_watch_ticks', 'housing_watch_ratio', 'housing_bad_ratio', 'population_decline_watch',
  'population_decline_bad', 'conflict_watch', 'conflict_bad', 'sufficiency_watch', 'sufficiency_bad',
  'store_watch_months', 'store_bad_months', 'hungry_watch_share', 'hungry_bad_share', 'sick_watch_share',
  'sick_bad_share',
];
const MAX_ATTENTION_ITEMS = 5;
const CRITICAL_STOCK_EFFECTS = ['food', 'water', 'beer'];

// What a critically low essential stock does to the colony, in the config's language.
function criticalEffect(resourceId, config) {
  const tr = translator(config);
  return CRITICAL_STOCK_EFFECTS.includes(resourceId) ? tr(`report.effects.${resourceId}`) : tr('report.effects.default');
}

// A prestige rank name from config.prestige.tiers in the config's language (the config text as fallback).
function prestigeRankName(name, config) {
  return translator(config)(`report.prestige.${slugKey(name)}`, null, name);
}

// Resolve report thresholds from config (display.telemetry_panel.status_thresholds).
function resolveReportThresholds(config) {
  const source = config?.display?.telemetry_panel?.status_thresholds || {};
  const resolved = {};
  for (const key of THRESHOLD_KEYS) {
    resolved[key] = Number(source[key]);
  }
  resolved.stock_watch_ratio = Math.max(resolved.stock_bad_ratio, resolved.stock_watch_ratio);
  resolved.morale_watch = Math.max(resolved.morale_bad, resolved.morale_watch);
  resolved.housing_watch_ratio = Math.max(resolved.housing_bad_ratio, resolved.housing_watch_ratio);
  resolved.conflict_bad = Math.max(resolved.conflict_watch, resolved.conflict_bad);
  resolved.sufficiency_watch = Math.max(resolved.sufficiency_bad, resolved.sufficiency_watch);
  resolved.store_watch_months = Math.max(resolved.store_bad_months, resolved.store_watch_months);
  resolved.hungry_bad_share = Math.max(resolved.hungry_watch_share, resolved.hungry_bad_share);
  resolved.sick_bad_share = Math.max(resolved.sick_watch_share, resolved.sick_bad_share);
  return resolved;
}

// Return the worse of two statuses (info < good < watch < bad).
function worstStatus(...statuses) {
  return statuses.reduce((worst, status) => (
    (STATUS_RANK[status] || 0) > (STATUS_RANK[worst] || 0) ? status : worst
  ), STATUS_INFO);
}

// Resolve the length of one in-game year in ticks (used as the trend window).
// Return one history-sample payload: the vital signs (output against need, months in store, hungry and
// sick shares, avoidable deaths), tracked stock ratios, morale and population. Output figures stay null
// until the production ledger has measured a full year.
function buildHistorySample(state, config) {
  const vitals = collectVitals(state, config);
  const share = (count) => (vitals.population > 0 ? count / vitals.population : 0);
  const sample = {
    tick: Math.max(0, Math.floor(Number(state && state.tick || 0))),
    morale: averageDwarfValue(state, (dwarf) => dwarf.state && dwarf.state.morale),
    population: vitals.population,
    foodNeed: vitals.food,
    waterNeed: vitals.water,
    foodMonths: vitals.foodMonths,
    waterMonths: vitals.waterMonths,
    hungryShare: share(vitals.hungry),
    sickShare: share(vitals.sick),
    avoidableDeaths: vitals.avoidableDeaths,
  };
  const lode = lodeView(state, config);
  if (lode) sample.lodeExtracted = lode.extracted;
  for (const id of TRACKED_HISTORY_RESOURCES) {
    sample[id] = resolveStock(state, config, id).ratio;
  }
  return sample;
}

// Read the trend of one history key over a tick window (delta and slope per tick).
function readHistoryTrend(history, key, lookbackTicks) {
  const list = Array.isArray(history) ? history : [];
  if (list.length < 2) {
    return { delta: 0, slopePerTick: 0, ticks: 0, known: false };
  }
  const latest = list[list.length - 1];
  const latestValue = Number(latest && latest[key]);
  if (!Number.isFinite(latestValue)) {
    return { delta: 0, slopePerTick: 0, ticks: 0, known: false };
  }
  const targetTick = Math.max(0, Number(latest.tick || 0) - Math.max(1, lookbackTicks));
  let baseline = list[0];
  for (let index = list.length - 2; index >= 0; index -= 1) {
    baseline = list[index];
    if (Number(baseline && baseline.tick || 0) <= targetTick) {
      break;
    }
  }
  const baselineValue = Number(baseline && baseline[key]);
  const ticks = Math.max(0, Number(latest.tick || 0) - Number(baseline && baseline.tick || 0));
  if (!Number.isFinite(baselineValue) || ticks <= 0) {
    return { delta: 0, slopePerTick: 0, ticks: 0, known: false };
  }
  const delta = latestValue - baselineValue;
  return { delta, slopePerTick: delta / ticks, ticks, known: true };
}

// The lode's way to the Age's end (LODE.md): the view of `lodeView`, the ore still to work out, the pace of the
// last year from the report's trend samples (known once half a year is sampled) and the years left at that pace,
// with the span in words; null when the lode does not end the Age.
function describeLode(state, config, history, yearTicks) {
  const view = lodeView(state, config);
  if (!view) return null;
  const tr = translator(config);
  const endShare = Math.min(1, Math.max(0, Number(config.endgame.lode.endShare)));
  const target = view.reserve * endShare;
  const remaining = Math.max(0, target - view.extracted);
  const trend = readHistoryTrend(history, 'lodeExtracted', yearTicks);
  const paceKnown = trend.known && trend.ticks >= yearTicks / 2;
  const perYear = paceKnown ? Math.max(0, trend.slopePerTick * yearTicks) : null;
  const yearsLeft = perYear !== null && perYear > 0 ? remaining / perYear : null;
  let leftText = null;
  if (yearsLeft !== null) {
    leftText = yearsLeft < 1 ? tr('report.lode.under_year') : tr('report.lode.years', { count: Math.round(yearsLeft) });
  }
  return { ...view, endShare, target, remaining, perYear, yearsLeft, leftText };
}

// Average one numeric dwarf property, ignoring missing values.
function averageDwarfValue(state, selector) {
  const dwarves = Array.isArray(state && state.dwarves) ? state.dwarves : [];
  let total = 0;
  let count = 0;
  for (const dwarf of dwarves) {
    const value = Number(dwarf ? selector(dwarf) : Number.NaN);
    if (Number.isFinite(value)) {
      total += value;
      count += 1;
    }
  }
  return count > 0 ? total / count : 0;
}

// Resolve current stock, target and ratio for one resource (ratio null when no target).
function resolveStock(state, config, resourceId) {
  let current = Math.max(0, Number(state && state.stockpile ? state.stockpile[resourceId] || 0 : 0));
  // Game v2 preservation (E70): provisions in the granaries are food in store.
  if (resourceId === 'food' && state && state.stockpile) {
    current += Math.max(0, Number(state.stockpile.provisions || 0));
  }
  const target = Math.max(0, Number(getStockpileTarget(state, config, resourceId) || 0));
  return {
    id: resourceId,
    label: resolveResourceLabel(config, resourceId),
    current,
    target,
    ratio: target > 0 ? current / target : null,
  };
}

// Resolve the configured player-facing label for a resource, in the config's language (the config label
// as fallback).
function resolveResourceLabel(config, resourceId) {
  const labels = (config && config.resources && config.resources.labels) || {};
  const configured = String(labels[resourceId] || '').trim();
  const english = configured || String(resourceId || '-')
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return translator(config)(`report.resources.${resourceId}`, null, english);
}

// Count adults by what they are doing right now.
function collectWorkforce(dwarves) {
  const counts = { adults: 0, idle: 0, working: 0, underrealm: 0, expedition: 0, guild: 0 };
  for (const dwarf of dwarves) {
    if (!dwarf || (dwarf.lifeStage && dwarf.lifeStage !== 'adult')) {
      continue;
    }
    counts.adults += 1;
    const deepDuty = dwarf.underrealmDuty
      && dwarf.underrealmDuty.active !== false
      && Number(dwarf.underrealmDuty.depth || 0) > 0;
    if (deepDuty) {
      counts.underrealm += 1;
    } else if (dwarf.guildPartyId) {
      // Explorers' Guild parties: away from the map, counted at work (EVIDENCE.md 6.1).
      counts.guild += 1;
    } else if (dwarf.expedition) {
      counts.expedition += 1;
    } else if (dwarf.job) {
      counts.working += 1;
    } else {
      counts.idle += 1;
    }
  }
  return counts;
}

// Group active jobs into a few readable categories.
function collectJobMix(jobs) {
  const mix = { gather: 0, mine: 0, build: 0, craft: 0, other: 0, total: 0 };
  for (const job of jobs) {
    const type = String(job && job.type || '');
    mix.total += 1;
    if (type === 'gather' || type === 'hunt') {
      mix.gather += 1;
    } else if (type === 'mine') {
      mix.mine += 1;
    } else if (type === 'build' || type.startsWith('upgrade')) {
      mix.build += 1;
    } else if (type === 'craft' || type === 'brew') {
      mix.craft += 1;
    } else {
      mix.other += 1;
    }
  }
  return mix;
}

// Count dwarves per life stage.
function countLifeStages(dwarves) {
  const counts = { adult: 0, child: 0, elder: 0 };
  for (const dwarf of dwarves) {
    const stage = String(dwarf && dwarf.lifeStage || 'adult');
    counts[Object.prototype.hasOwnProperty.call(counts, stage) ? stage : 'adult'] += 1;
  }
  return counts;
}

// Count structures by type.
function countStructures(structures) {
  const counts = {};
  for (const structure of structures) {
    const type = String(structure && structure.type || '');
    if (type) {
      counts[type] = (counts[type] || 0) + 1;
    }
  }
  return counts;
}

// The value of a telemetry-section row by its stable id (language-independent), without colour codes.
function findSectionValue(sections, sectionKey, rowId) {
  return getSectionValue(sections, sectionKey, rowId).replace(/\u001b\[[0-9;]*m/g, '').trim();
}

// Collect every fact the report pages need in one read-only pass.
function collectColonyFacts(state, config, context = {}) {
  const safeState = state && typeof state === 'object' ? state : {};
  const safeConfig = config && typeof config === 'object' ? config : {};
  const dwarves = Array.isArray(safeState.dwarves) ? safeState.dwarves : [];
  const jobs = Array.isArray(safeState.jobs) ? safeState.jobs : [];
  const structures = Array.isArray(safeState.structures) ? safeState.structures : [];
  const thresholds = resolveReportThresholds(safeConfig);
  const history = Array.isArray(context.history) ? context.history : [];
  const yearTicks = resolveYearTicks(safeConfig);
  const housingEnabled = !(safeConfig.population && safeConfig.population.housing
    && safeConfig.population.housing.enabled === false);
  const beds = structures
    .filter((structure) => structure && structure.type === 'house')
    .reduce((sum, house) => sum + Math.max(0, Number(house.capacity || 0)), 0);
  const stocks = {};
  for (const id of [...TRACKED_HISTORY_RESOURCES, ...RARE_RESOURCES]) {
    stocks[id] = resolveStock(safeState, safeConfig, id);
    stocks[id].trend = readHistoryTrend(history, id, yearTicks);
  }
  const season = safeState.season || {};
  const underrealm = safeState.underrealm && typeof safeState.underrealm === 'object' ? safeState.underrealm : null;
  const discovery = underrealm && underrealm.discovery ? underrealm.discovery : {};
  const deepRaids = underrealm && underrealm.deepFaction && underrealm.deepFaction.activeRaidsByDepth
    ? Object.values(underrealm.deepFaction.activeRaidsByDepth)
      .filter((entry) => entry && Number(entry.ticksRemaining || 0) > 0).length
    : 0;
  const ruins = safeState.ruins && typeof safeState.ruins === 'object' ? safeState.ruins : null;
  const temple = safeState.temple && typeof safeState.temple === 'object' ? safeState.temple : null;
  const contracts = safeState.contracts && typeof safeState.contracts === 'object' ? safeState.contracts : null;
  const worldEvents = safeState.worldEvents && typeof safeState.worldEvents === 'object' ? safeState.worldEvents : null;
  const tick = Math.max(0, Math.floor(Number(safeState.tick || 0)));
  const sections = typeof context.getSections === 'function' ? context.getSections() : null;

  return {
    tick,
    year: Math.floor(Math.max(0, tick - 1) / yearTicks) + 1,
    season: season.name ? capitalize(seasonName(season.name, safeConfig)) : '-',
    seasonLabel: seasonLabel(season, safeConfig) || '-',
    seasonTicksLeft: Math.max(0, Number(season.duration || 0) - Number(season.tickInSeason || 0)),
    age: ageName(safeState.cycleStats && safeState.cycleStats.count, safeConfig),
    cyclesCompleted: Math.max(0, Number(safeState.cycleStats && safeState.cycleStats.count || 0)),
    prestige: Math.round(Math.max(0, Number(safeState.prestige && safeState.prestige.total || 0))),
    prestigeRank: prestigeRankName(safeState.prestige && safeState.prestige.rank ? String(safeState.prestige.rank) : 'Unproven', safeConfig),
    nextRenown: localRenown(nextRenown(safeState.prestige && safeState.prestige.total, safeConfig), safeConfig),
    yearTicks,
    configForText: safeConfig,
    history,
    historyKnown: history.length >= 2,
    vitals: collectVitals(safeState, safeConfig),
    thresholds,
    stocks,
    morale: averageDwarfValue(safeState, (dwarf) => dwarf.state && dwarf.state.morale),
    stress: averageDwarfValue(safeState, (dwarf) => dwarf.state && dwarf.state.stress),
    moraleTrend: readHistoryTrend(history, 'morale', yearTicks),
    population: dwarves.length,
    populationTrend: readHistoryTrend(history, 'population', yearTicks),
    stages: countLifeStages(dwarves),
    births: Math.max(0, Number(safeState.birthsCount || 0)),
    deaths: Math.max(0, Number(safeState.deathsCount || 0)),
    deathsByCause: safeState.deathsByCause || {},
    council: safeState.steward && typeof safeState.steward === 'object' ? safeState.steward : null,
    modifiers: {
      foodYield: describeModifiers(safeState, 'gatherYield', 'food'),
      waterYield: describeModifiers(safeState, 'gatherYield', 'water'),
      needPace: describeModifiers(safeState, 'needDecay', 'colony'),
    },
    production: getProductionSummary(safeState),
    provisions: Number((safeState.stockpile || {}).provisions || 0),
    climate: safeState.climate && safeState.climate.current ? safeState.climate : null,
    wildHerds: describeWildHerds(safeState, config),
    fishery: describeFishery(safeState, config),
    salt: describeSalt(safeState, config),
    coastalWater: describeCoastalWater(safeState, config),
    waterQuality: describeWaterQuality(safeState, config),
    diet: describeDiet(safeState, config),
    disasters: describeDisasters(safeState, config),
    barn: describeBarn(safeState, config),
    clothes: describeClothes(safeState, config),
    trade: describeTrade(safeState),
    castes: safeState.castes && safeState.castes.counts ? safeState.castes : null,
    housingEnabled,
    beds,
    workforce: collectWorkforce(dwarves),
    jobMix: collectJobMix(jobs),
    shortages: (Array.isArray(safeState.lastPriorities) ? safeState.lastPriorities : [])
      .filter((entry) => entry && entry.resource)
      .slice(0, 2)
      .map((entry) => ({
        id: String(entry.resource),
        label: resolveResourceLabel(safeConfig, String(entry.resource)),
        urgency: Math.max(0, Number(entry.score || 0)),
      })),
    raid: {
      active: Boolean(safeState.raid && safeState.raid.active),
      ticksLeft: Math.max(0, Number(safeState.raid && safeState.raid.ticksRemaining || 0)),
      stats: safeState.raidStats || {},
    },
    deepRaids,
    epic: getEpicConflictStatus(safeState),
    social: getSocialDramaStatus(safeState, safeConfig),
    socialCounts: sections ? findSectionValue(sections, 'social', 'status_counts') : '',
    schism: getSchismStatus(safeState, safeConfig),
    lode: describeLode(safeState, safeConfig, history, yearTicks),
    schismConfig: safeConfig.schism || {},
    festival: getFestivalStatus(safeState, safeConfig),
    worldEvent: getWorldEventStatus(safeState, safeConfig),
    worldEventNextIn: worldEvents && Number(worldEvents.nextSpawnTick || 0) > tick
      ? Number(worldEvents.nextSpawnTick) - tick
      : 0,
    camps: getExternalCampStatus(safeState, safeConfig),
    underrealm: {
      enabled: Boolean(underrealm && underrealm.enabled !== false),
      gateFound: discovery.enabled === false || discovery.found === true,
      gatePopulation: Math.max(0, Number(discovery.populationThreshold || 0)),
      unlocked: Math.max(0, Number(underrealm && underrealm.maxUnlockedDepth || 0)),
      maxDepth: Math.max(0, Number(underrealm && underrealm.maxDepth || 0)),
      crew: Math.max(0, Number(underrealm && underrealm.crew && underrealm.crew.totalAssigned || 0)),
      progression: sections ? findSectionValue(sections, 'underrealm', 'depth_progression') : '',
    },
    ruins: ruins && ruins.enabled !== false ? {
      cleared: Math.max(0, Number(ruins.roomsCleared || 0)),
      rooms: Math.max(0, Number(ruins.roomCount || 0)),
      expeditions: Array.isArray(ruins.expeditions) ? ruins.expeditions.length : 0,
      artifacts: Math.max(0, Number(ruins.stats && ruins.stats.artifacts || 0)),
      gate: ruins.readinessGate || null,
    } : null,
    temple: temple && temple.enabled !== false ? {
      stage: Math.max(0, Number(temple.stage || 0)),
      maxStage: Math.max(0, Number(temple.maxStage || 0)),
    } : null,
    tools: safeState.tools ? {
      level: Math.max(0, Number(safeState.tools.level || 0)),
      maxLevel: Math.max(1, Number(safeState.tools.maxLevel || 1)),
    } : null,
    structureCounts: countStructures(structures),
    trades: Math.max(0, Number(safeState.merchantStats && safeState.merchantStats.trades || 0)),
    contractActive: contracts && contracts.active ? {
      label: String(contracts.active.factionLabel || contracts.active.factionId || translator(safeConfig)('report.rows.contracts')),
      ticksLeft: Math.max(0, Math.round(Number(contracts.active.expiresAt || 0) - tick)),
    } : null,
    contractStats: contracts && contracts.stats ? contracts.stats : {},
    warriors: sections ? {
      league: findSectionValue(sections, 'warriorLeague', 'league'),
      champion: findSectionValue(sections, 'warriorLeague', 'champion').replace(/\s*<[^>]*>/g, ''),
      season: findSectionValue(sections, 'warriorLeague', 'season'),
    } : null,
  };
}

// The first letter in upper case ("winter" -> "Winter").
function capitalize(text) {
  const value = String(text || '');
  return value.charAt(0).toUpperCase() + value.slice(1);
}

// The next prestige rank with its name in the config's language, or null at the top.
function localRenown(next, config) {
  return next ? { ...next, name: prestigeRankName(next.name, config) } : null;
}

// Format a ratio as a whole percentage.
function pct(ratio) {
  return `${Math.max(0, Math.round(Number(ratio || 0) * 100))}%`;
}

// Format a compact count (1.2k, 3.4M).
function compact(value) {
  const numeric = Math.max(0, Number(value || 0));
  if (numeric >= 1e6) {
    return `${(numeric / 1e6).toFixed(1)}M`;
  }
  if (numeric >= 1e4) {
    return `${Math.round(numeric / 1e3)}k`;
  }
  if (numeric >= 1e3) {
    return `${(numeric / 1e3).toFixed(1)}k`;
  }
  return String(Math.round(numeric));
}

// Describe a tick span in seasons for readability ("~2 seasons").
function describeTicks(ticks, config) {
  const tr = translator(config);
  const seasonTicks = Math.max(1, Number(config && config.seasons && config.seasons.durationTicks || 200));
  const seasons = ticks / seasonTicks;
  if (seasons < 1) {
    return tr('report.span.ticks', { count: Math.max(1, Math.round(ticks)) });
  }
  return tr('report.span.seasons', { count: Math.round(seasons) });
}

// Describe a one-year ratio change in words ("up 12 pts in a year").
function describeTrend(delta, config) {
  const tr = translator(config);
  const points = Math.round(Number(delta || 0) * 100);
  if (points === 0) {
    return tr('report.trend.steady');
  }
  return tr(points > 0 ? 'report.trend.up' : 'report.trend.down', { points: Math.abs(points) });
}

// Evaluate one essential or building stock: status, value and meaning.
function assessStock(stock, facts, config, essential) {
  const t = facts.thresholds;
  const tr = translator(config);
  if (stock.ratio === null) {
    return {
      id: stock.id,
      label: stock.label,
      status: STATUS_INFO,
      value: tr('report.stock.in_store', { amount: compact(stock.current) }),
      note: tr('report.stock.no_target'),
    };
  }
  const trend = stock.trend;
  const value = tr('report.stock.of_target', { pct: pct(stock.ratio) });
  const withTrend = (text) => (trend.known
    ? `${text} ${describeTrend(trend.delta, config)}.`
    : `${text.replace(/[;,]\s*$/, '')}.`);
  const runway = trend.known && trend.slopePerTick < 0
    ? Math.max(0, (stock.ratio - t.stock_watch_ratio) / Math.abs(trend.slopePerTick))
    : Number.POSITIVE_INFINITY;
  if (stock.ratio <= t.stock_bad_ratio) {
    return {
      id: stock.id,
      label: stock.label,
      status: essential ? STATUS_BAD : STATUS_WATCH,
      value,
      note: withTrend(essential
        ? tr('report.stock.critical', { effect: criticalEffect(stock.id, config) })
        : tr('report.stock.very_low')),
    };
  }
  if (stock.ratio <= t.stock_watch_ratio) {
    return {
      id: stock.id,
      label: stock.label,
      status: STATUS_WATCH,
      value,
      note: withTrend(tr('report.stock.below_half')),
    };
  }
  if (essential && stock.ratio < 1.5 && runway < t.runway_watch_ticks) {
    return {
      id: stock.id,
      label: stock.label,
      status: STATUS_WATCH,
      value,
      note: tr('report.stock.falling', { span: describeTicks(runway, config) }),
    };
  }
  if (stock.ratio < 1) {
    return { id: stock.id, label: stock.label, status: STATUS_GOOD, value, note: withTrend(tr('report.stock.close')) };
  }
  return { id: stock.id, label: stock.label, status: STATUS_GOOD, value, note: withTrend(tr('report.stock.comfortable')) };
}

// A production source kind in words ("fields"); unknown kinds pass through.
function sourceLabel(kind, config) {
  return maybeT(config, `report.sources.${kind}`) || kind;
}

// Production (STRATEGY.md G0): where last year's food or drink came from. Informational: the Food and
// Water rows above carry the verdict, so the two never disagree.
function assessProduction(facts, resource, label, effect) {
  const production = facts.production;
  if (!production) {
    return null;
  }
  const tr = translator(facts.configForText);
  const t = facts.thresholds;
  const ratio = facts.vitals[resource];
  const sources = Object.entries(production.sources[resource] || {})
    .sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([kind, share]) => `${sourceLabel(kind, facts.configForText)} ${pct(share)}`);
  const value = sources.length > 0 ? sources.join(', ') : tr('report.production.nothing_yet');
  if (ratio === null) {
    return { label, status: STATUS_INFO, value, note: tr('report.production.after_first_year') };
  }
  const note = ratio < t.sufficiency_bad ? tr('report.production.short', { pct: pct(ratio), effect })
    : `${tr('report.common.of_need', { pct: pct(ratio) })}.`;
  return { label, status: STATUS_INFO, value, note };
}

// Describe a span of months in words ("4.2 months", "3 years").
function describeMonths(months, config = null) {
  if (months === null || !Number.isFinite(months)) {
    return '-';
  }
  const tr = translator(config);
  if (months >= 24) {
    return tr('report.span.years', { count: Math.round(months / 12) });
  }
  return tr('report.span.months', { count: months >= 10 ? Math.round(months) : months.toFixed(1) });
}

// Food or water against what the colony needs: output over the last year and months in store (the
// numbers the outcome reward judges; stock targets of the old game are not used here).
function assessSupply(facts, resource) {
  const tr = translator(facts.configForText);
  const t = facts.thresholds;
  const v = facts.vitals;
  const id = resource === 'food' ? 'food' : 'water';
  const row = (status, value, note) => ({ id, label: tr(`report.rows.${id}`), status, value, note });
  const ratio = v[resource];
  const months = v[`${resource}Months`];
  const net = v[`${resource}NetPerYear`];
  if (facts.population === 0) {
    return row(STATUS_INFO, '-', tr('report.common.no_dwarves'));
  }
  const stored = months === null ? tr('report.supply.nothing_measured')
    : tr('report.supply.in_store', { span: describeMonths(months, facts.configForText) });
  const value = ratio === null ? stored : tr('report.supply.value', { pct: pct(ratio), stored });
  const emptyIn = net !== null && net < 0 && months !== null ? (v[`${resource}Store`] / -net) * 12 : null;
  if (months !== null && months < t.store_bad_months) {
    return row(STATUS_BAD, value, tr('report.supply.nearly_empty', { effect: criticalEffect(resource, facts.configForText) }));
  }
  if (ratio !== null && ratio < t.sufficiency_bad) {
    const runway = emptyIn !== null ? ` ${tr('report.supply.empties_in', { span: describeMonths(emptyIn, facts.configForText) })}` : '';
    return row(months !== null && months < t.store_watch_months ? STATUS_BAD : STATUS_WATCH, value,
      `${tr('report.supply.below_need')}${runway}`);
  }
  if (months !== null && months < t.store_watch_months) {
    return row(STATUS_WATCH, value, tr('report.supply.little'));
  }
  if (ratio === null) {
    return row(STATUS_GOOD, value, tr('report.supply.first_year'));
  }
  if (ratio < t.sufficiency_watch) {
    return row(STATUS_WATCH, value, tr('report.supply.barely'));
  }
  return row(STATUS_GOOD, value, tr('report.supply.covers'));
}

// Dwarves in distress now: hungry or thirsty (the reward's distress term) and sick.
function assessHealth(facts) {
  const tr = translator(facts.configForText);
  const t = facts.thresholds;
  const v = facts.vitals;
  const row = (status, value, note) => ({ id: 'health', label: tr('report.rows.health'), status, value, note });
  const value = tr('report.health.value', { hungry: v.hungry, sick: v.sick });
  if (facts.population === 0) {
    return row(STATUS_INFO, '-', tr('report.common.no_dwarves'));
  }
  const hungry = v.hungry / facts.population;
  const sick = v.sick / facts.population;
  if ((v.hungry > 0 && hungry >= t.hungry_bad_share) || (v.sick > 0 && sick >= t.sick_bad_share)) {
    return row(STATUS_BAD, value, tr(hungry >= sick ? 'report.health.hunger_bad' : 'report.health.sick_bad'));
  }
  if ((v.hungry > 0 && hungry >= t.hungry_watch_share) || (v.sick > 0 && sick >= t.sick_watch_share)) {
    return row(STATUS_WATCH, value, tr(hungry >= sick ? 'report.health.hunger_watch' : 'report.health.sick_watch'));
  }
  return row(STATUS_GOOD, value, tr('report.health.good'));
}

// Evaluate average morale.
function assessMorale(facts) {
  const tr = translator(facts.configForText);
  const t = facts.thresholds;
  const row = (status, value, note) => ({ id: 'morale', label: tr('report.rows.morale'), status, value, note });
  const value = tr('report.morale.value', { morale: pct(facts.morale), stress: pct(facts.stress) });
  if (facts.population === 0) {
    return row(STATUS_INFO, '-', tr('report.common.no_dwarves'));
  }
  if (facts.morale <= t.morale_bad) {
    return row(STATUS_BAD, value, tr('report.morale.bad'));
  }
  if (facts.morale <= t.morale_watch) {
    return row(STATUS_WATCH, value, tr('report.morale.watch'));
  }
  return row(STATUS_GOOD, value, tr('report.morale.good'));
}

// Evaluate population size and its yearly trend.
function assessPopulation(facts) {
  const tr = translator(facts.configForText);
  const t = facts.thresholds;
  const row = (status, value, note) => ({ id: 'population', label: tr('report.rows.population'), status, value, note });
  const trend = facts.populationTrend;
  const change = trend.known ? Math.round(trend.delta) : 0;
  const changeText = trend.known ? tr('report.population.change', { change: `${change > 0 ? '+' : ''}${change}` }) : '';
  const value = tr('report.population.value', { count: facts.population, change: changeText });
  if (facts.population === 0) {
    return row(STATUS_BAD, value, tr('report.population.died_out'));
  }
  const base = Math.max(1, facts.population - change);
  const decline = trend.known && change < 0 ? -change / base : 0;
  if (decline >= t.population_decline_bad) {
    return row(STATUS_BAD, value, tr('report.population.shrinking_fast'));
  }
  if (decline >= t.population_decline_watch) {
    return row(STATUS_WATCH, value, tr('report.population.shrinking'));
  }
  if (change > 0) {
    return row(STATUS_GOOD, value, tr('report.population.growing'));
  }
  return row(STATUS_GOOD, value, tr(trend.known ? 'report.population.stable' : 'report.population.no_trend'));
}

// Evaluate housing (beds per dwarf).
function assessHousing(facts) {
  const tr = translator(facts.configForText);
  const t = facts.thresholds;
  const row = (status, value, note) => ({ id: 'housing', label: tr('report.rows.housing'), status, value, note });
  if (!facts.housingEnabled) {
    return row(STATUS_INFO, tr('report.housing.disabled'), tr('report.housing.off'));
  }
  const ratio = facts.population > 0 ? facts.beds / facts.population : 1;
  const value = tr('report.housing.value', { beds: facts.beds, population: facts.population });
  if (ratio < t.housing_bad_ratio) {
    return row(STATUS_BAD, value, tr('report.housing.bad'));
  }
  if (ratio < t.housing_watch_ratio) {
    return row(STATUS_WATCH, value, tr('report.housing.watch'));
  }
  return row(STATUS_GOOD, value, tr('report.housing.good'));
}

// Evaluate current physical threats (raids, deep raids, sieges).
function assessSafety(facts) {
  const tr = translator(facts.configForText);
  const row = (status, value, note) => ({ id: 'safety', label: tr('report.rows.safety'), status, value, note });
  const siege = facts.epic && facts.epic.activeSiege;
  if (siege) {
    const stage = maybeT(facts.configForText, `report.siege_stages.${siege.stage}`) || siege.stage;
    return row(STATUS_BAD, tr('report.safety.siege', { name: siege.nemesisName }), tr('report.safety.siege_note', { stage }));
  }
  if (facts.raid.active) {
    return row(STATUS_BAD, tr('report.safety.raid'), tr('report.safety.raid_note', { ticks: facts.raid.ticksLeft }));
  }
  if (facts.deepRaids > 0) {
    return row(STATUS_BAD, tr('report.safety.deep_raids', { count: facts.deepRaids }), tr('report.safety.deep_note'));
  }
  const stats = facts.raid.stats || {};
  const lastTick = Number(stats.lastRaidTick || 0);
  const note = lastTick > 0
    ? tr('report.safety.last_raid', {
      span: describeTicks(Math.max(0, facts.tick - lastTick), facts.configForText),
      deaths: Math.max(0, Number(stats.lastRaidDeaths || 0)),
    })
    : tr('report.safety.no_raid');
  return row(STATUS_GOOD, tr('report.safety.calm'), note);
}

// Evaluate how much of the adult workforce is busy.
function assessWorkforce(facts) {
  const tr = translator(facts.configForText);
  const row = (status, value, note) => ({ id: 'workforce', label: tr('report.rows.workforce'), status, value, note });
  const w = facts.workforce;
  const busy = w.working + w.underrealm + w.expedition + (w.guild || 0);
  const share = w.adults > 0 ? busy / w.adults : 0;
  const value = tr('report.workforce.value', { busy, adults: w.adults, pct: pct(share) });
  const topShortage = facts.shortages[0];
  if (topShortage && topShortage.urgency >= facts.thresholds.shortage_watch_score && w.idle > busy) {
    return row(STATUS_WATCH, value, tr('report.workforce.short', { label: topShortage.label, idle: w.idle }));
  }
  return row(STATUS_INFO, value, tr(share < 0.35 ? 'report.workforce.free_hands' : 'report.workforce.busy'));
}

// Evaluate the social schism arc (pressure phases and climax).
function assessSchism(facts) {
  const s = facts.schism;
  if (!s || s.enabled === false) {
    return null;
  }
  const tr = translator(facts.configForText);
  const row = (status, note) => ({ id: 'schism', label: tr('report.rows.schism'), status, value, note });
  const phase = String(s.phase || 'concord');
  const value = tr('report.schism.value', { phase: schismPhaseName(phase, facts.configForText), pressure: pct(s.pressure), legitimacy: pct(s.legitimacy) });
  if (s.climaxActive) {
    return row(STATUS_BAD, tr('report.schism.climax'));
  }
  if (phase === 'reckoning') {
    return row(STATUS_BAD, tr('report.schism.reckoning'));
  }
  if (phase === 'fracture') {
    return row(STATUS_WATCH, tr('report.schism.fracture'));
  }
  if (phase === 'murmurs') {
    return row(STATUS_GOOD, tr('report.schism.murmurs'));
  }
  return row(STATUS_GOOD, tr('report.schism.concord'));
}

// A schism phase in words ("fracture"); unknown phases pass through.
function schismPhaseName(phase, config) {
  return maybeT(config, `report.schism_phases.${phase}`) || phase;
}

// Evaluate social conflict between dwarves.
function assessConflict(facts) {
  const social = facts.social;
  if (!social || !social.enabled) {
    return null;
  }
  const tr = translator(facts.configForText);
  const t = facts.thresholds;
  const value = tr('report.relations.value', { conflict: pct(social.conflictPressure), bonds: pct(social.cohesion) });
  const row = (status, note) => ({ id: 'relations', label: tr('report.rows.relations'), status, value, note });
  if (social.conflictPressure >= t.conflict_bad) {
    return row(STATUS_BAD, tr('report.relations.bad'));
  }
  if (social.conflictPressure >= t.conflict_watch) {
    return row(STATUS_WATCH, tr('report.relations.watch'));
  }
  return row(STATUS_GOOD, tr('report.relations.good'));
}

// Explain one modifier-ledger quantity: combined multiplier and its strongest factors.
function describeModifierRow(label, entry, meaning, config = null) {
  if (!entry) {
    return null;
  }
  const tr = translator(config);
  const movers = entry.movers
    .map(([name, value]) => tr('report.modifiers.mover', { name: maybeT(config, `report.factors.${name}`) || name, value: value.toFixed(2) }))
    .join(', ');
  const capped = entry.multiplier !== entry.raw ? tr('report.modifiers.capped') : '';
  return {
    label,
    status: STATUS_INFO,
    value: `x${entry.multiplier.toFixed(2)}${capped}`,
    note: movers ? tr('report.modifiers.note', { meaning, movers }) : tr('report.modifiers.none', { meaning }),
  };
}

// Describe the council (steward) posture when no AI policy decides the governors.
function assessCouncil(facts) {
  const council = facts.council;
  if (!council) {
    return null;
  }
  const tr = translator(facts.configForText);
  const row = (value, note) => ({ id: 'council', label: tr('report.rows.council'), status: STATUS_INFO, value, note });
  const held = Number(council.restrained || 0);
  const sources = council.sources || null;
  const heldText = (held > 0 ? tr('report.council.held', { count: held }) : tr('report.council.nothing_held'))
    + (sources ? tr('report.council.sources', { policy: sources.policy, council: sources.council, defaults: sources.default }) : '');
  if (council.posture === 'cautious' && Number(council.cautious || 0) > 0) {
    return row(tr('report.council.cautious'), tr('report.council.cautious_note', {
      reserve: Number(council.reservePerCapita || 0).toFixed(1), threshold: council.threshold, held: heldText,
    }));
  }
  return row(tr(held > 0 ? 'report.council.restrained' : 'report.council.open'), tr('report.council.posture', { held: heldText }));
}

// Build the overall verdict and the "needs attention" list.
function assessColony(facts, config) {
  const tr = translator(config);
  const vitals = [
    assessSupply(facts, 'food'),
    assessSupply(facts, 'water'),
    assessHealth(facts),
    assessPopulation(facts),
    assessHousing(facts),
    assessSafety(facts),
    assessWorkforce(facts),
  ];
  // Morale has secondary effects in game v2: it can raise a WATCH but never the BAD verdict alone.
  const morale = assessMorale(facts);
  const extras = [{ ...morale, status: morale.status === STATUS_BAD ? STATUS_WATCH : morale.status },
    assessSchism(facts), assessConflict(facts), assessCouncil(facts)].filter(Boolean);
  const overall = worstStatus(...vitals.map((row) => row.status), ...extras.map((row) => row.status));
  const attention = [];
  for (const row of [...vitals, ...extras]) {
    if (row.status === STATUS_BAD) {
      attention.push({ status: STATUS_BAD, text: tr('report.attention.row', { label: row.label, note: row.note }) });
    }
  }
  for (const row of [...vitals, ...extras]) {
    if (row.status === STATUS_WATCH) {
      attention.push({ status: STATUS_WATCH, text: tr('report.attention.row', { label: row.label, note: row.note }) });
    }
  }
  if (facts.worldEvent && facts.worldEvent.active) {
    // The event label and request come from the world-event catalog (config text).
    attention.push({
      status: STATUS_INFO,
      text: tr('report.attention.world_event', {
        label: facts.worldEvent.label,
        ticks: facts.worldEvent.ticksLeft,
        request: facts.worldEvent.requestSummary ? `: ${facts.worldEvent.requestSummary}` : '',
      }),
    });
  }
  let summary;
  if (overall === STATUS_BAD) {
    summary = tr('report.summary.bad');
  } else if (overall === STATUS_WATCH) {
    summary = tr('report.summary.watch');
  } else {
    summary = tr('report.summary.good');
  }
  if (attention.length === 0) {
    attention.push({ status: STATUS_GOOD, text: tr('report.attention.calm') });
  }
  return { overall, summary, vitals, extras, morale, attention: attention.slice(0, MAX_ATTENTION_ITEMS) };
}

// Build the long-term progress rows shown on the status page.
function buildProgressRows(facts) {
  const tr = translator(facts.configForText);
  const rows = [];
  // The lode first: it ends the Age (LODE.md).
  if (facts.lode) {
    const lode = facts.lode;
    let note = tr('report.progress.lode_note');
    if (lode.surfaceDry) note = tr('report.progress.lode_dry', { deep: Math.round(lode.deep) });
    else if (lode.surfaceCap) note = tr('report.progress.lode_surface', { pct: Math.floor(100 * Math.min(1, lode.surface / lode.surfaceCap)) });
    rows.push({ id: 'lode', label: tr('report.rows.lode'), status: STATUS_INFO, value: tr('report.progress.lode', { pct: Math.floor(100 * lode.progress) }), note });
  }
  const u = facts.underrealm;
  if (u.enabled) {
    let value;
    let note;
    if (!u.gateFound) {
      value = tr('report.progress.gate_hidden');
      note = u.gatePopulation > 0 ? tr('report.progress.gate_appears', { count: u.gatePopulation }) : tr('report.progress.gate_unknown');
    } else {
      value = tr('report.progress.depth', { unlocked: u.unlocked, max: u.maxDepth });
      note = u.crew > 0 ? tr('report.progress.crew', { count: u.crew }) : tr('report.progress.no_crew');
    }
    rows.push({ id: 'underrealm', label: tr('report.rows.underrealm'), status: STATUS_INFO, value, note });
  }
  if (facts.temple) {
    rows.push({
      id: 'temple',
      label: tr('report.rows.temple'),
      status: STATUS_INFO,
      value: tr('report.progress.temple', { stage: facts.temple.stage, max: facts.temple.maxStage }),
      note: tr('report.progress.temple_note'),
    });
  }
  if (facts.ruins) {
    rows.push({
      id: 'ruins',
      label: tr('report.rows.ruins'),
      status: STATUS_INFO,
      value: tr('report.progress.ruins', { cleared: facts.ruins.cleared, rooms: facts.ruins.rooms }),
      note: tr('report.progress.artifacts', { count: facts.ruins.artifacts }),
    });
  }
  if (facts.tools) {
    rows.push({
      id: 'tools',
      label: tr('report.rows.tools'),
      status: STATUS_INFO,
      value: tr('report.progress.tools', { level: facts.tools.level, max: facts.tools.maxLevel }),
      note: tr('report.progress.tools_note'),
    });
  }
  return rows;
}

// A report block's title and intro from its locale keys (report.blocks.<id>).
function blockText(id, config) {
  const tr = translator(config);
  return { title: tr(`report.blocks.${id}.title`), intro: tr(`report.blocks.${id}.intro`) };
}

// Build the Colony Status page blocks.
function buildStatusPage(facts, assessment) {
  const config = facts.configForText;
  return [
    { ...blockText('vitals', config), rows: assessment.vitals },
    { ...blockText('attention', config), lines: assessment.attention },
    {
      ...blockText('progress', config),
      rows: [assessment.extras.find((row) => row.id === 'council'), ...buildProgressRows(facts)].filter(Boolean),
    },
  ];
}

// Wild herds on their ranges (E195): every route's herd (on its ranges and on the move) against what its ranges
// carry and its full capacity; null when the herds live off the map.
function describeWildHerds(state, config) {
  const ranges = config && config.hunting && config.hunting.ranges;
  const routes = state && state.hunting && Array.isArray(state.hunting.routes) ? state.hunting.routes : [];
  if (!ranges || ranges.enabled !== true || !routes.some((route) => route.carrying !== undefined)) return null;
  const moving = ((state.wildlife && state.wildlife.herds) || []).reduce((a, herd) => a + (herd && herd.routeId ? Number(herd.remaining || 0) : 0), 0);
  return {
    heads: routes.reduce((a, route) => a + Number(route.stock || 0) + Number(route.away || 0), moving),
    carrying: routes.reduce((a, route) => a + Number(route.carrying || 0), 0),
    capacity: routes.reduce((a, route) => a + Number(route.capacity || 0), 0),
    routes: routes.length,
  };
}

// The Economy page's wild-herd row: the herds against what their ranges carry.
function assessWildHerds(herds, tr) {
  const share = herds.carrying > 0 ? herds.heads / herds.carrying : 0;
  const value = tr('report.economy.wild_herds', { heads: Math.round(herds.heads), share: pct(share) });
  if (herds.heads < 0.1 * herds.capacity) return { label: tr('report.rows.wild_herds'), status: STATUS_BAD, value, note: tr('report.economy.wild_herds_gone') };
  if (share < 0.4) return { label: tr('report.rows.wild_herds'), status: STATUS_WATCH, value, note: tr('report.economy.wild_herds_thin') };
  return { label: tr('report.rows.wild_herds'), status: STATUS_GOOD, value, note: tr('report.economy.wild_herds_good') };
}

// The fishery's facts (FISHING.md 6.5): its share of last year's food, the fished waters' stocks against their
// carrying capacity and the treasures fished up; null with fishing off or nothing fished yet.
function describeFishery(state, config) {
  const fishing = config && config.fishing;
  const record = state && state.fishery;
  if (!fishing || fishing.enabled !== true || !record || !record.books || !state.terrain) return null;
  const { fishBodies } = require('../simulation/land/fish_stocks');
  const { bodies } = fishBodies(state.terrain, config);
  const fished = new Set((state.structures || []).filter((s) => s && s.bodyId).map((s) => s.bodyId));
  let stock = 0;
  let capacity = 0;
  for (const body of bodies) {
    const book = record.books[body.id];
    if (!book || !(fished.has(body.id) || (body.kind === 'offshore' && fished.has(body.of)))) continue;
    stock += Number(book.N) || 0;
    capacity += body.K;
  }
  if (!(capacity > 0)) return null;
  const history = Array.isArray(record.history) ? record.history : [];
  const lastYear = history.length ? Number(history[history.length - 1]) || 0 : 0;
  const need = Number(state.production && state.production.needPerTick && state.production.needPerTick.food) || 0;
  const yearNeed = need * resolveYearTicks(config);
  const treasures = Object.values((record.stats && record.stats.treasures) || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
  return { stock, capacity, share: yearNeed > 0 ? lastYear / yearNeed : 0, drowned: Number(state.deathsByCause && state.deathsByCause.drowning) || 0, treasures };
}

// The salt store's facts with a land use of salt on (FISHING.md 14.2): salt in store against its target and whether
// the herds found their lick at the last count (the ledger's `herdYield` salt factor); null otherwise.
function describeSalt(state, config) {
  const settings = getSaltSettings(config);
  if (!(settings.rock.enabled || settings.preserve.enabled || settings.herds.enabled) || !state || !state.seaWorks) return null;
  const ledger = state.modifierLedger && state.modifierLedger.herdYield && state.modifierLedger.herdYield.food;
  const herdFactor = settings.herds.enabled && ledger && ledger.factors ? Number(ledger.factors.salt) : 1;
  return { stock: saltStock(state), target: settings.target, herdsShort: Number.isFinite(herdFactor) && herdFactor < 1 };
}

// The Economy page's salt row: the store and the herds' licks.
function assessSalt(salt, tr) {
  const value = tr('report.economy.salt', { count: Math.round(salt.stock), target: Math.round(salt.target) });
  if (salt.herdsShort) return { label: tr('report.rows.salt'), status: STATUS_WATCH, value, note: tr('report.economy.salt_short') };
  return { label: tr('report.rows.salt'), status: STATUS_GOOD, value, note: tr('report.economy.salt_good') };
}

// The treasury's facts (`trade.money`): the coins and the year's income and expense (the last year's while the new
// one is young), the main good sold; null with money off.
function describeTrade(state) {
  const trade = state && state.trade;
  if (!trade || !trade.year) return null;
  const sum = (map) => Object.values(map || {}).reduce((total, value) => total + Number(value || 0), 0);
  const year = trade.lastYear && sum(trade.year.income) + sum(trade.year.expense) === 0 ? trade.lastYear : trade.year;
  const top = Object.entries(year.sold || {}).sort((a, b) => b[1].coins - a[1].coins)[0];
  return { coins: Math.round(Number(trade.coins) || 0), income: Math.round(sum(year.income)), expense: Math.round(sum(year.expense)), top: top ? top[0] : null };
}

// The Economy page's trade row: the treasury and the year's balance in plain words.
function assessTrade(trade, tr) {
  const balance = trade.income - trade.expense;
  const value = tr('report.economy.trade', { coins: trade.coins, balance: `${balance >= 0 ? '+' : ''}${balance}` });
  if (trade.income + trade.expense === 0) return { label: tr('report.rows.trade'), status: STATUS_INFO, value, note: tr('report.economy.trade_quiet') };
  if (balance < 0) return { label: tr('report.rows.trade'), status: STATUS_WATCH, value, note: tr('report.economy.trade_costs') };
  return { label: tr('report.rows.trade'), status: STATUS_GOOD, value,
    note: tr('report.economy.trade_pays', { good: trade.top ? tr(`trade.goods.${trade.top}`) : '—' }) };
}

// The Economy page's fishery row: the stocks against what the waters hold, and fish's share of the food.
function assessFishery(fishery, tr) {
  const ratio = fishery.stock / fishery.capacity;
  // Fished treasures (`fishing.treasure`) join the value once the first comes up.
  const value = fishery.treasures > 0
    ? tr('report.economy.fishery_treasures', { share: pct(fishery.share), stock: pct(ratio), count: fishery.treasures })
    : tr('report.economy.fishery', { share: pct(fishery.share), stock: pct(ratio) });
  if (ratio < 0.15) return { label: tr('report.rows.fishery'), status: STATUS_BAD, value, note: tr('report.economy.fishery_gone') };
  if (ratio < 0.4) return { label: tr('report.rows.fishery'), status: STATUS_WATCH, value, note: tr('report.economy.fishery_thin') };
  return { label: tr('report.rows.fishery'), status: STATUS_GOOD, value, note: tr('report.economy.fishery_good') };
}

// Coastal water's facts: cisterns built and coastal wells turned brackish; null with it off or nothing to show.
function describeCoastalWater(state, config) {
  const coastal = config && config.coastalWater;
  if (!coastal || coastal.enabled !== true || !state || !state.coastalWater) return null;
  const nodes = state.nodes || [];
  const cisterns = nodes.filter((node) => node && node.source === 'cistern').length;
  const coastalWells = nodes.filter((node) => node && node.source === 'well' && Number.isFinite(Number(node.salinity))).length;
  const brackish = nodes.filter((node) => node && node.brackish).length;
  const stills = (state.structures || []).filter((s) => s && s.type === 'still').length;
  if (!cisterns && !coastalWells && !stills) return null;
  return { cisterns, coastalWells, brackish, stills };
}

// REALISM.md R1: the wells fouled by a latrine, the deepened wells, the water outbreaks so far and whether this is a
// drought year; null with water quality off.
function describeWaterQuality(state, config) {
  const quality = waterQualitySettings(config);
  if (!quality.enabled || !state) return null;
  const wells = (state.structures || []).filter((s) => s && s.type === 'well');
  if (!wells.length) return null;
  const health = state.health || {};
  return { wells: wells.length, fouled: fouledWells(state, quality.reach, quality.sources).length,
    deep: wells.filter((well) => wellLevel(well) >= quality.deepWellLevel).length,
    outbreaks: Number(health.stats && health.stats.waterOutbreaks || 0),
    drought: Boolean(state.climate && state.climate.current && state.climate.current.drought) };
}

// REALISM.md R3: the colony's diet by food group (as whole percentages) and its deficiency levels; null with the diet
// off or before anything was eaten.
function describeDiet(state, config) {
  if (!dietSettings(config).enabled || !state) return null;
  const shares = dietShares(state);
  if (!shares) return null;
  const record = state.health && state.health.diet;
  const levels = (record && record.levels) || {};
  return { shares, protein: Number(levels.protein || 0), greens: Number(levels.greens || 0) };
}

function assessDiet(diet, tr) {
  const label = tr('report.rows.diet');
  const pct = (value) => Math.round(100 * value);
  const value = tr('report.economy.diet', { grain: pct(diet.shares.grain), herd: pct(diet.shares.herd), wild: pct(diet.shares.wild), greens: pct(diet.shares.greens) });
  const worst = Math.max(diet.protein, diet.greens);
  if (worst > 0) {
    const status = worst >= 0.5 ? STATUS_BAD : STATUS_WATCH;
    return { label, status, value, note: tr(diet.protein >= diet.greens ? 'report.economy.diet_protein' : 'report.economy.diet_greens') };
  }
  return { label, status: STATUS_GOOD, value, note: tr('report.economy.diet_good') };
}

// REALISM.md R6: the floods and fires of this Age, the houses burnt, whether the river stands over its plain now and
// the buildings waiting to be mended; null with both switches off.
function describeDisasters(state, config) {
  const floods = floodSettings(config).enabled;
  if ((!floods && !fireSettings(config).enabled) || !state) return null;
  const record = state.disasters || {};
  const flood = (record.flood && record.flood.stats) || {};
  const fires = (record.fires && record.fires.stats) || {};
  return { floods: Number(flood.floods || 0), fires: Number(fires.fires || 0), burnt: Number(fires.burnt || 0),
    flooding: floods && Boolean(activeFlood(state)), rising: floods && Boolean(record.flood && record.flood.warning),
    dykes: Object.keys((record.flood && record.flood.dykes) || {}).length, damaged: (state.structures || []).filter((structure) => structure && structure.damage).length };
}

// REALISM.md R5: the dwarves with warm clothes and the wool and hides (in suits) still to sew.
function describeClothes(state, config) {
  const settings = warmthSettings(config);
  const record = state.health && state.health.warmth;
  if (!settings.enabled || !record) return null;
  return { share: clothedShare(state), raw: Math.floor(Number(record.raw) || 0), tellBelow: settings.tellBelow };
}

function assessClothes(clothes, tr) {
  const label = tr('report.rows.clothes');
  const value = tr('report.economy.clothes', { share: Math.round(clothes.share * 100), raw: clothes.raw });
  if (clothes.share >= clothes.tellBelow) return { label, status: STATUS_GOOD, value, note: tr('report.economy.clothes_good') };
  const note = clothes.raw > 0 ? tr('report.economy.clothes_sew') : tr('report.economy.clothes_wool');
  return { label, status: STATUS_WATCH, value, note };
}

// STRUGGLE.md: the barn: the sheaves still to thresh, the seed kept against what the fields take, and the share of the
// dwarves too weak to work at full pace; null with threshing, seed corn and weakness all off.
function describeBarn(state, config) {
  const seed = seedSettings(config);
  const weak = colonyWeakness(state, config);
  if (!seed.enabled && !threshingSettings(config).enabled && !weak.enabled) return null;
  const fields = (state.structures || []).filter((s) => s && s.type === 'field' && s.crop && !s.crop.resting).length;
  const stock = state.agriculture && state.agriculture.seed !== undefined ? Number(state.agriculture.seed) : seed.foundingFields * seed.perField;
  const need = fields * seed.perField;
  return { sheaves: Math.round(sheavesOf(state)), seedShare: seed.enabled && need > 0 ? stock / need : 1, weak: weak.weak,
    season: state.season && state.season.name };
}

function assessBarn(barn, tr) {
  const label = tr('report.rows.barn');
  const pct = (value) => Math.round(value * 100);
  const value = tr('report.economy.barn', { sheaves: barn.sheaves, seed: Math.min(999, pct(barn.seedShare)), weak: pct(barn.weak) });
  if (barn.weak >= 0.2) return { label, status: STATUS_BAD, value, note: tr('report.economy.barn_weak') };
  // The seed is judged from the harvest to the sowing; in summer the store is empty by right.
  if (barn.seedShare < 0.8 && barn.season === 'winter') return { label, status: STATUS_WATCH, value, note: tr('report.economy.barn_seed') };
  return { label, status: STATUS_GOOD, value, note: tr('report.economy.barn_good') };
}

function assessDisasters(disasters, tr) {
  const label = tr('report.rows.disasters');
  const value = tr('report.economy.disasters', { floods: disasters.floods, fires: disasters.fires, burnt: disasters.burnt });
  if (disasters.rising) return { label, status: STATUS_WATCH, value, note: tr('report.economy.disasters_rising') };
  if (disasters.flooding) return { label, status: STATUS_WATCH, value, note: tr('report.economy.disasters_flood') };
  if (disasters.damaged > 0) return { label, status: STATUS_WATCH, value, note: tr('report.economy.disasters_damaged', { count: disasters.damaged }) };
  if (disasters.dykes > 0) return { label, status: STATUS_GOOD, value, note: tr('report.economy.disasters_dykes', { count: disasters.dykes }) };
  return { label, status: STATUS_GOOD, value, note: tr('report.economy.disasters_good') };
}

function assessWaterQuality(water, tr) {
  const label = tr('report.rows.water_quality');
  const value = tr('report.economy.water_quality', { fouled: water.fouled, wells: water.wells, deep: water.deep });
  if (water.fouled > 0) return { label, status: STATUS_BAD, value, note: tr('report.economy.water_quality_fouled', { count: water.outbreaks }) };
  if (water.drought && water.deep < water.wells) return { label, status: STATUS_WATCH, value, note: tr('report.economy.water_quality_drought') };
  return { label, status: STATUS_GOOD, value, note: tr('report.economy.water_quality_good') };
}

function assessCoastalWater(water, tr) {
  const value = tr('report.economy.coastal_water', { cisterns: water.cisterns, wells: water.coastalWells, brackish: water.brackish });
  if (water.brackish > 0) return { label: tr('report.rows.coastal_water'), status: STATUS_WATCH, value, note: tr('report.economy.coastal_water_brackish') };
  return { label: tr('report.rows.coastal_water'), status: STATUS_GOOD, value, note: tr('report.economy.coastal_water_good') };
}

// Build the Economy page blocks.
function buildEconomyPage(facts, config) {
  const tr = translator(config);
  const blocks = [];
  blocks.push({
    ...blockText('supply', config),
    rows: [assessSupply(facts, 'food'), assessSupply(facts, 'water'), {
      label: tr('report.rows.beer'),
      status: STATUS_INFO,
      value: tr('report.stock.in_store', { amount: compact(facts.stocks.beer.current) }),
      note: tr('report.economy.beer_note'),
    }],
  });
  // Game v2 provisions (V5): preserved food in store, in months of the colony's food need.
  if (facts.production) {
    const stock = Math.max(0, Number(facts.provisions || 0));
    const monthly = Number(facts.production.needPerTick.food || 0) * resolveYearTicks(config) / 12;
    const months = monthly > 0 ? stock / monthly : 0;
    blocks[blocks.length - 1].rows.push({
      label: tr('report.rows.provisions'),
      status: months >= 3 ? STATUS_GOOD : months >= 1 ? STATUS_WATCH : STATUS_BAD,
      value: tr('report.economy.provisions', { amount: compact(stock), months: months.toFixed(1) }),
      note: tr(months >= 3 ? 'report.economy.provisions_good' : 'report.economy.provisions_low'),
    });
  }
  const productionRows = [
    assessProduction(facts, 'food', tr('report.rows.food_output'), tr('report.effects.stores_run_down')),
    assessProduction(facts, 'water', tr('report.rows.drink_output'), tr('report.effects.stores_run_down')),
  ].filter(Boolean);
  // Game v2 climate (V6): this year's index and the elders' omen for the next one.
  const climate = facts.climate;
  if (climate && climate.current) {
    const word = (v) => tr(v >= 1.1 ? 'report.economy.year_good' : v >= 0.9 ? 'report.economy.year_ordinary' : 'report.economy.year_poor');
    productionRows.push({
      label: tr('report.rows.climate'),
      status: climate.current.index >= 0.9 ? STATUS_GOOD : climate.current.index >= 0.75 ? STATUS_WATCH : STATUS_BAD,
      value: `x${climate.current.index.toFixed(2)}${climate.current.drought ? tr('report.economy.drought') : ''}${climate.current.rains ? tr('report.economy.long_rains') : ''}`,
      note: tr('report.economy.climate_note', { now: word(climate.current.index), next: word(climate.omen) }),
    });
  }
  if (facts.wildHerds) productionRows.push(assessWildHerds(facts.wildHerds, tr));
  if (facts.fishery) productionRows.push(assessFishery(facts.fishery, tr));
  if (facts.salt) productionRows.push(assessSalt(facts.salt, tr));
  if (facts.coastalWater) productionRows.push(assessCoastalWater(facts.coastalWater, tr));
  if (facts.waterQuality) productionRows.push(assessWaterQuality(facts.waterQuality, tr));
  if (facts.diet) productionRows.push(assessDiet(facts.diet, tr));
  if (facts.disasters) productionRows.push(assessDisasters(facts.disasters, tr));
  if (facts.barn) productionRows.push(assessBarn(facts.barn, tr));
  if (facts.clothes) productionRows.push(assessClothes(facts.clothes, tr));
  if (facts.trade) productionRows.push(assessTrade(facts.trade, tr));
  if (productionRows.length > 0) {
    blocks.push({ ...blockText('production', config), rows: productionRows });
  }
  const modifierRows = [
    describeModifierRow(tr('report.rows.food_yield'), facts.modifiers.foodYield, tr('report.modifiers.per_trip'), config),
    describeModifierRow(tr('report.rows.water_yield'), facts.modifiers.waterYield, tr('report.modifiers.per_trip'), config),
    describeModifierRow(tr('report.rows.need_pace'), facts.modifiers.needPace, tr('report.modifiers.need_speed'), config),
  ].filter(Boolean);
  if (modifierRows.length > 0) {
    blocks.push({ ...blockText('modifiers', config), rows: modifierRows });
  }
  blocks.push({
    ...blockText('materials', config),
    rows: MATERIAL_RESOURCES.map((id) => ({ ...assessStock(facts.stocks[id], facts, config, false), bar: facts.stocks[id].ratio })),
  });
  const rare = RARE_RESOURCES
    .map((id) => facts.stocks[id])
    .filter((stock) => stock && stock.current > 0)
    .map((stock) => `${stock.label} ${compact(stock.current)}`);
  blocks.push({
    ...blockText('rare', config),
    lines: [{ status: STATUS_INFO, text: rare.length > 0 ? rare.join(' | ') : tr('report.economy.no_rare') }],
  });
  const w = facts.workforce;
  const mix = facts.jobMix;
  const topShortage = facts.shortages[0];
  const workRows = [
    {
      label: tr('report.rows.adults'),
      status: STATUS_INFO,
      value: tr('report.economy.adults', { working: w.working, idle: w.idle }),
      note: tr('report.economy.adults_note', {
        below: w.underrealm, away: w.expedition, guild: w.guild ? tr('report.economy.adults_guild', { count: w.guild }) : '',
      }),
    },
    {
      label: tr('report.rows.jobs'),
      status: STATUS_INFO,
      value: tr('report.economy.jobs', { count: mix.total }),
      note: tr('report.economy.jobs_note', { gather: mix.gather, mine: mix.mine, build: mix.build, craft: mix.craft, other: mix.other }),
    },
  ];
  if (topShortage) {
    const t = facts.thresholds;
    const status = topShortage.urgency >= t.shortage_bad_score
      ? STATUS_BAD
      : topShortage.urgency >= t.shortage_watch_score ? STATUS_WATCH : STATUS_GOOD;
    workRows.push({
      label: tr('report.rows.top_priority'),
      status,
      value: tr('report.economy.priority', { label: topShortage.label, urgency: topShortage.urgency.toFixed(1) }),
      note: status === STATUS_GOOD
        ? tr('report.economy.priority_routine')
        : tr('report.economy.priority_real', { score: t.shortage_watch_score }),
    });
  } else {
    workRows.push({ label: tr('report.rows.top_priority'), status: STATUS_GOOD, value: tr('report.economy.no_priority'), note: tr('report.economy.priority_none') });
  }
  blocks.push({ ...blockText('work', config), rows: workRows });
  const stats = facts.contractStats || {};
  const contractTotal = Math.max(0, Number(stats.successes || 0)) + Math.max(0, Number(stats.failures || 0));
  const camps = facts.camps && facts.camps.byRole ? facts.camps.byRole : {};
  blocks.push({
    ...blockText('trade', config),
    rows: [
      { label: tr('report.rows.merchants'), status: STATUS_INFO, value: tr('report.economy.trades', { count: facts.trades }), note: tr('report.economy.trades_note') },
      {
        label: tr('report.rows.contracts'),
        status: contractTotal > 0 && Number(stats.failures || 0) / contractTotal > 0.34 ? STATUS_WATCH : STATUS_INFO,
        value: contractTotal > 0
          ? tr('report.economy.contracts', { won: Number(stats.successes || 0), failed: Number(stats.failures || 0) })
          : tr('report.economy.contracts_none'),
        note: facts.contractActive
          ? tr('report.economy.contract_open', { label: facts.contractActive.label, ticks: facts.contractActive.ticksLeft })
          : tr('report.economy.contract_closed'),
      },
      {
        label: tr('report.rows.camps'),
        status: Number(camps.raider || 0) > Number(camps.militia || 0) ? STATUS_WATCH : STATUS_INFO,
        value: tr('report.economy.camps', { trade: Number(camps.trade || 0), militia: Number(camps.militia || 0), raider: Number(camps.raider || 0) }),
        note: tr(Number(camps.raider || 0) > 0 ? 'report.economy.camps_raiders' : 'report.economy.camps_calm'),
      },
    ],
  });
  const counts = facts.structureCounts;
  const named = ['house', 'field', 'well', 'mine', 'brewery', 'workshop', 'sawmill', 'armory', 'watchtower']
    .filter((type) => counts[type] > 0)
    .map((type) => tr(`report.buildings.${type}`, { count: counts[type] }));
  blocks.push({
    ...blockText('buildings', config),
    lines: [{ status: STATUS_INFO, text: named.length > 0 ? named.join(', ') : tr('report.economy.no_buildings') }],
  });
  return blocks;
}

// Build the People page blocks.
function buildPeoplePage(facts, assessment) {
  const config = facts.configForText;
  const tr = translator(config);
  const blocks = [];
  const pick = (id) => assessment.vitals.find((row) => row.id === id);
  const festival = facts.festival || {};
  const moodRows = [assessment.morale];
  // The festival's name comes from the festival catalog (config text).
  moodRows.push({
    label: tr('report.rows.festival'),
    status: STATUS_INFO,
    value: festival.active ? tr('report.people.festival_on', { label: festival.label || tr('report.people.festival_default') }) : tr('report.people.no_festival'),
    note: festival.active
      ? tr('report.people.festival_left', { ticks: Math.max(0, Number(festival.ticksLeft || 0)) })
      : tr('report.people.festival_none'),
  });
  blocks.push({ ...blockText('mood', config), rows: moodRows });
  // Game v2 castes and experience (V9).
  if (facts.castes && facts.castes.adults > 0) {
    const c = facts.castes;
    const share = (k) => `${Math.round((100 * c.counts[k]) / c.adults)}%`;
    blocks.push({
      ...blockText('castes', config),
      rows: [{
        label: tr('report.rows.trades'),
        status: STATUS_INFO,
        value: tr('report.people.trades', { providers: c.counts.providers, builders: c.counts.builders }),
        note: tr('report.people.trades_note', {
          guards: c.counts.guards,
          delvers: c.counts.delvers,
          share: share('providers'),
          elders: c.elders.providers + c.elders.builders + c.elders.guards + c.elders.delvers,
        }),
      }],
    });
  }

  const causes = Object.entries(facts.deathsByCause || {})
    .filter(([, value]) => Number(value) > 0)
    .sort((left, right) => Number(right[1]) - Number(left[1]))
    .map(([cause, value]) => `${humanizeCause(cause, config)} ${value}`);
  blocks.push({
    ...blockText('population', config),
    rows: [
      pick('population'),
      {
        label: tr('report.rows.ages'),
        status: STATUS_INFO,
        value: tr('report.people.ages', { adults: facts.stages.adult, children: facts.stages.child }),
        note: tr('report.people.elders', { count: facts.stages.elder }),
      },
      {
        label: tr('report.rows.births_deaths'),
        status: STATUS_INFO,
        value: `${facts.births} / ${facts.deaths}`,
        note: causes.length > 0 ? tr('report.people.deaths', { causes: causes.join(', ') }) : tr('report.people.no_deaths'),
      },
      pick('housing'),
    ],
  });

  const community = [];
  const conflict = assessment.extras.find((row) => row.id === 'relations');
  if (conflict) {
    community.push(conflict);
  }
  if (facts.socialCounts) {
    community.push({ label: tr('report.rows.ties'), status: STATUS_INFO, value: facts.socialCounts.replace(/,\s*/g, ', '), note: '' });
  }
  const schism = assessment.extras.find((row) => row.id === 'schism');
  if (schism) {
    community.push(schism);
    const s = facts.schism;
    const acts = [];
    // Rite and decree names come from the schism catalog (config text).
    if (s.ritualActive && s.ritualLabel) {
      acts.push(tr('report.people.rite', { label: s.ritualLabel }));
    }
    if (s.decreeActive && s.decreeLabel) {
      acts.push(tr('report.people.decree', { label: s.decreeLabel }));
    }
    const doctrine = String(s.doctrine || '-');
    community.push({
      label: tr('report.rows.doctrine'),
      status: STATUS_INFO,
      value: maybeT(config, `report.doctrines.${doctrine}`) || doctrine,
      note: acts.length > 0 ? tr('report.people.in_force', { acts: acts.join(', ') }) : tr('report.people.nothing_in_force'),
    });
  }
  if (community.length > 0) {
    blocks.push({ ...blockText('community', config), rows: community });
  }
  return blocks;
}

// Turn a death-cause key into words.
function humanizeCause(cause, config = null) {
  return maybeT(config, `report.causes.${cause}`) || String(cause).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

// Build the Frontier & Defense page blocks.
function buildFrontierPage(facts, assessment) {
  const config = facts.configForText;
  const tr = translator(config);
  const blocks = [];
  const raidStats = facts.raid.stats || {};
  const epic = facts.epic || {};
  const epicStats = epic.stats || {};
  const lode = facts.lode;
  if (lode) {
    const number = (value) => Math.round(value).toLocaleString(config && config.display && config.display.language === 'it' ? 'it-IT' : 'en-US', { useGrouping: 'always' });
    const rows = [{
      label: tr('report.rows.lode'), status: STATUS_INFO,
      value: tr('report.lode.progress', { pct: Math.floor(100 * lode.progress) }),
      note: tr('report.lode.progress_note', { end: Math.round(100 * lode.endShare), extracted: number(lode.extracted), target: number(lode.target) }),
    }];
    if (lode.surfaceCap) {
      rows.push({
        label: tr('report.rows.lode_surface'), status: lode.surfaceDry ? STATUS_WATCH : STATUS_INFO,
        value: lode.surfaceDry ? tr('report.lode.surface_dry') : tr('report.lode.surface', { pct: Math.floor(100 * Math.min(1, lode.surface / lode.surfaceCap)) }),
        note: tr(lode.surfaceDry ? 'report.lode.surface_dry_note' : 'report.lode.surface_note'),
      });
    }
    rows.push({ label: tr('report.rows.lode_deep'), status: STATUS_INFO, value: tr('report.lode.deep', { amount: number(lode.deep) }), note: tr('report.lode.deep_note') });
    rows.push({
      label: tr('report.rows.lode_pace'), status: STATUS_INFO,
      value: lode.perYear === null ? '--' : tr('report.lode.pace', { amount: number(lode.perYear) }),
      note: tr(lode.perYear === null ? 'report.lode.pace_unknown' : 'report.lode.pace_note'),
    });
    rows.push({
      label: tr('report.rows.lode_end'), status: STATUS_INFO,
      value: lode.leftText === null ? '--' : tr('report.lode.end', { span: lode.leftText }),
      note: tr(lode.leftText === null ? 'report.lode.end_unknown' : 'report.lode.end_note'),
    });
    blocks.push({ ...blockText('lode', config), rows });
  }

  const threatRows = [assessment.vitals.find((row) => row.id === 'safety')];
  threatRows.push({
    label: tr('report.rows.raid_record'),
    status: STATUS_INFO,
    value: tr('report.frontier.raids', { raids: Math.max(0, Number(raidStats.count || 0)), deaths: Math.max(0, Number(raidStats.deaths || 0)) }),
    note: tr('report.frontier.raids_note'),
  });
  threatRows.push({
    label: tr('report.rows.nemeses'),
    status: epic.activeSiege ? STATUS_BAD : STATUS_INFO,
    value: tr('report.frontier.nemeses', { count: Math.max(0, Number(epic.activeNemeses || 0)) }),
    note: tr('report.frontier.sieges', {
      held: Math.max(0, Number(epicStats.colonyVictories || 0)), lost: Math.max(0, Number(epicStats.nemesisVictories || 0)),
    }),
  });
  blocks.push({ ...blockText('threats', config), rows: threatRows });

  const u = facts.underrealm;
  if (u.enabled) {
    const rows = buildProgressRows(facts).filter((row) => row.id === 'underrealm');
    if (u.gateFound && u.progression) {
      rows.push({ label: tr('report.rows.next_depth'), status: STATUS_INFO, value: u.progression, note: '' });
    }
    if (facts.deepRaids > 0) {
      rows.push({ label: tr('report.rows.deep_raids'), status: STATUS_BAD, value: tr('report.frontier.deep_raids', { count: facts.deepRaids }), note: tr('report.frontier.deep_note') });
    }
    blocks.push({ ...blockText('underrealm', config), rows });
  }

  if (facts.ruins) {
    const gate = facts.ruins.gate;
    const rows = buildProgressRows(facts).filter((row) => row.id === 'ruins');
    if (gate && gate.status) {
      const blocked = String(gate.status) === 'blocked';
      rows.push({
        label: tr('report.rows.expedition'),
        status: blocked ? STATUS_WATCH : STATUS_GOOD,
        value: tr('report.frontier.party', { score: Number(gate.score || 0).toFixed(0), min: Number(gate.minScore || 0).toFixed(0) }),
        note: tr(blocked ? 'report.frontier.party_weak' : 'report.frontier.party_ready'),
      });
    }
    blocks.push({ ...blockText('ruins', config), rows });
  }

  if (facts.warriors && facts.warriors.champion) {
    blocks.push({
      ...blockText('warriors', config),
      rows: [
        { label: tr('report.rows.league'), status: STATUS_INFO, value: facts.warriors.league || '-', note: facts.warriors.season },
        { label: tr('report.rows.champion'), status: STATUS_INFO, value: facts.warriors.champion, note: '' },
      ],
    });
  }

  const event = facts.worldEvent || {};
  blocks.push({
    ...blockText('world_events', config),
    rows: [event.active
      ? {
        label: tr('report.rows.now'),
        status: STATUS_WATCH,
        value: tr('report.frontier.event', { label: event.label, ticks: event.ticksLeft }),
        note: event.requestSummary || tr('report.frontier.event_note'),
      }
      : {
        label: tr('report.rows.now'),
        status: STATUS_INFO,
        value: tr('report.common.none'),
        note: facts.worldEventNextIn > 0 ? tr('report.frontier.next_event', { ticks: facts.worldEventNextIn }) : '',
      }],
  });
  return blocks;
}

// Build a complete report (header facts, verdict and the requested page blocks).
function buildColonyReport(pageId, state, config, context = {}) {
  const facts = collectColonyFacts(state, config, context);
  const assessment = assessColony(facts, config);
  let blocks = [];
  if (pageId === 'status') {
    blocks = buildStatusPage(facts, assessment);
  } else if (pageId === 'economy') {
    blocks = buildEconomyPage(facts, config);
  } else if (pageId === 'people') {
    blocks = buildPeoplePage(facts, assessment);
  } else if (pageId === 'frontier') {
    blocks = buildFrontierPage(facts, assessment);
  }
  // The date and standing in the player's words, longest first; the clock numbers are on the Technical page.
  const tr = translator(config);
  const date = { year: facts.year, season: facts.seasonLabel, age: facts.age, rank: facts.prestigeRank };
  const headerOptions = [
    tr('report.header.full', date),
    tr('report.header.age', date),
    tr('report.header.season', date),
    tr('report.header.short', { year: facts.year, season: facts.season }),
  ];
  return {
    header: headerOptions[0],
    headerOptions,
    overall: assessment.overall,
    summary: assessment.summary,
    trendNote: facts.historyKnown ? '' : tr('report.trend_note'),
    facts,
    assessment,
    blocks: blocks.map((block) => ({
      ...block,
      rows: Array.isArray(block.rows) ? block.rows.filter(Boolean) : undefined,
    })),
  };
}

module.exports = {
  STATUS_GOOD,
  STATUS_WATCH,
  STATUS_BAD,
  STATUS_INFO,
  buildColonyReport,
  buildHistorySample,
  collectColonyFacts,
  assessColony,
  resolveReportThresholds,
  resolveYearTicks,
};
