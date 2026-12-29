'use strict';

// Health and disease (STRATEGY.md G1 V7). Every `intervalTicks` each dwarf's
// health (the formerly unused `dwarf.state.health`) falls with hunger, thirst and winter cold without a
// home, and recovers otherwise. At each season start an outbreak may begin, with a chance that grows with
// crowding (dwarves per bed), the sanitation deficit (too few latrines) and the share of hungry dwarves;
// it spreads among housemates and, more weakly, through the colony; the sick stop working (jobs
// `canWork`), the frail (children, elders, low health) may die (cause `disease`, an avoidable death),
// and survivors stay immune for `immunityTicks`. Latrines are planned from the health-investment lever
// (`health.sanitation.investment`: planned dwarves per latrine between `perLatrineLow` and `perLatrineHigh`);
// a built latrine always serves `capacityPerLatrine` dwarves, so raising the lever adds latrines and never
// shrinks the ones standing (E82). Close contacts at home are capped at `outbreak.homeContacts` sick housemates
// (Q3: in a forty-bed hall every resident caught it at once and the outbreak never ended). With
// `health.hospital.enabled` (Q3, the user's idea) a hospital is planned for every `perHospital` dwarves and built
// as a task; each has `beds`: the frail sick first, a patient keeps the bed until recovered, recovers in
// `treatedRecovery` of the remaining time, dies at `treatedMortality` of the usual rate and infects nobody.
// Draws come from the health stream.

const { recordDeaths } = require('./deaths');
const { registerTaskProvider } = require('../economy/v2_tasks');
const { createStructure, getVillageCenter, isBuildableCell } = require('../economy/structures');
const { hasInputs, consumeInputs } = require('../economy/resources');
const { getLeverSetting } = require('../council/levers');
const { getTechniqueFactor, addPractice } = require('./knowledge');
const { guildFactor } = require('../guild/guild_effects');
const { waterQualitySettings, waterThreat, foulingSources, siteGuard, sitingActive } = require('./water_quality');
const { emitSecondaryEvent } = require('../narrative/secondary_events');
const { deficiencyEffects } = require('./diet');
const { chillLoss } = require('./warmth');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getHealthSettings(config) {
  const raw = (config && config.health) || {};
  const outbreak = raw.outbreak || {};
  const sanitation = raw.sanitation || {};
  const hospital = raw.hospital || {};
  return {
    interval: Math.max(1, Math.floor(num(raw.intervalTicks, 10))),
    recovery: Math.max(0, num(raw.recovery, 0.02)),
    stressLoss: Math.max(0, num(raw.stressLoss, 0.05)),
    coldLoss: Math.max(0, num(raw.coldLoss, 0.02)),
    baseChance: Math.min(1, Math.max(0, num(outbreak.baseChance, 0.12))),
    minPopulation: Math.max(0, num(outbreak.minPopulation, 30)),
    seedShare: Math.min(1, Math.max(0, num(outbreak.seedShare, 0.03))),
    homeSpread: Math.min(1, Math.max(0, num(outbreak.homeSpread, 0.15))),
    // Q3: close contacts per home; null keeps every sick housemate a contact (a forty-bed hall then fell ill at once).
    homeContacts: outbreak.homeContacts === null || outbreak.homeContacts === undefined ? Infinity : Math.max(0, num(outbreak.homeContacts, Infinity)),
    // Map density (EVIDENCE.md 6.2): a raised house is a block of `householdBeds`-bed households (capacity /
    // householdBeds of them, rounded); each resident belongs to one by a fixed hash of its id and meets only the
    // sick of that household, as in a small house. 0 = off (the whole house is one household).
    householdBeds: Math.max(0, num(outbreak.householdBeds, 0)),
    colonySpread: Math.max(0, num(outbreak.colonySpread, 0.04)),
    sickTicks: Math.max(1, num(outbreak.sickTicks, 100)),
    mortality: Math.min(1, Math.max(0, num(outbreak.mortalityPerInterval, 0.008))),
    frailtyFactor: Math.max(1, num(outbreak.frailtyFactor, 2.5)),
    immunityTicks: Math.max(0, num(outbreak.immunityTicks, 600)),
    perLatrineLow: Math.max(1, num(sanitation.perLatrineLow, 30)),
    perLatrineHigh: Math.max(1, num(sanitation.perLatrineHigh, 10)),
    capacityPerLatrine: Math.max(1, num(sanitation.capacityPerLatrine, 20)),
    investment: Math.min(1, Math.max(0, num(sanitation.investment, 0.5))),
    buildCost: sanitation.buildCost || { wood: 2 },
    buildTicks: Math.max(1, num(sanitation.buildTicks, 15)),
    siteRadius: Math.max(2, num(sanitation.siteRadius, 12)),
    // Latrine levels (open step 18, the user: fewer latrines raised in level, as houses are): a latrine of level L
    // serves L x `capacityPerLatrine`; while one stands below `levelMax`, the plan raises the lowest instead of
    // building another. Off: every latrine is level 1 and the plan only builds.
    levels: {
      enabled: Boolean(sanitation.levels && sanitation.levels.enabled === true),
      levelMax: Math.max(1, Math.floor(num(sanitation.levels && sanitation.levels.levelMax, 1))),
      raiseCost: (sanitation.levels && sanitation.levels.raiseCost) || {},
      raiseTicks: Math.max(1, num(sanitation.levels && sanitation.levels.raiseTicks, 1)),
    },
    marshRadius: Math.max(0, Math.floor(num(outbreak.marsh && outbreak.marsh.radius, 0))),
    marshFactor: Math.max(0, num(outbreak.marsh && outbreak.marsh.factor, 0)),
    hospital: {
      enabled: hospital.enabled === true,
      beds: Math.max(0, Math.floor(num(hospital.beds, 8))),
      perHospital: Math.max(1, num(hospital.perHospital, 80)),
      minPopulation: Math.max(0, num(hospital.minPopulation, 40)),
      treatedMortality: Math.min(1, Math.max(0, num(hospital.treatedMortality, 0.35))),
      treatedRecovery: Math.min(1, Math.max(0.05, num(hospital.treatedRecovery, 0.6))),
      buildCost: hospital.buildCost || { wood: 20, stone: 16 },
      buildTicks: Math.max(1, num(hospital.buildTicks, 120)),
      siteRadius: Math.max(2, num(hospital.siteRadius, 10)),
    },
  };
}

// Chebyshev distance from every tile to the nearest marsh tile, per terrain object (pure cache: the
// terrain's marsh tiles never change after generation; a new map is a new object).
const marshDistanceCache = new WeakMap();
function marshDistance(terrain) {
  if (!terrain || !Array.isArray(terrain.types)) return null;
  if (marshDistanceCache.has(terrain)) return marshDistanceCache.get(terrain);
  const height = terrain.types.length; const width = height ? terrain.types[0].length : 0;
  const distance = new Uint16Array(width * height).fill(65535);
  const queue = [];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (terrain.types[y][x] === 'marsh') { distance[y * width + x] = 0; queue.push(y * width + x); }
  const result = queue.length ? { width, height, distance } : null;
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head]; const x = index % width; const y = (index - x) / width;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx; const ny = y + dy; if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx; if (distance[next] <= distance[index] + 1) continue;
      distance[next] = distance[index] + 1; queue.push(next);
    }
  }
  marshDistanceCache.set(terrain, result);
  return result;
}

// Share of dwarves living within `marshRadius` tiles of a marsh (E80: marshes are unhealthy ground).
function marshExposure(state, settings) {
  if (!(settings.marshFactor > 0) || !(settings.marshRadius > 0) || !state.dwarves.length) return 0;
  const field = marshDistance(state.terrain);
  if (!field) return 0;
  let near = 0;
  for (const dwarf of state.dwarves) {
    const x = Math.round(num(dwarf.x, -1)); const y = Math.round(num(dwarf.y, -1));
    if (x < 0 || y < 0 || x >= field.width || y >= field.height) continue;
    if (field.distance[y * field.width + x] <= settings.marshRadius) near += 1;
  }
  return near / state.dwarves.length;
}

function latrines(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'latrine');
}

function hospitals(state) {
  return (state.structures || []).filter((structure) => structure && structure.type === 'hospital');
}

function ensureHealthState(state) {
  if (!state.health || typeof state.health !== 'object') {
    state.health = { season: null, outbreak: null, planned: [], stats: { outbreaks: 0, infected: 0, deaths: 0, recovered: 0, built: 0 } };
  }
  return state.health;
}

// A latrine's level (1 unless latrine levels raised it).
function latrineLevel(structure) {
  return Math.max(1, Math.floor(num(structure && structure.level, 1)));
}

// Dwarves the colony's latrines serve: their levels times `capacityPerLatrine`.
function sanitationCapacity(state, settings) {
  return latrines(state).reduce((sum, structure) => sum + latrineLevel(structure), 0) * settings.capacityPerLatrine;
}

// Planned dwarves per latrine from the investment lever (planning only).
function perLatrine(state, settings) {
  const investment = Math.min(1, Math.max(0, getLeverSetting(state, 'health.sanitation.investment', settings.investment)));
  return settings.perLatrineLow + (settings.perLatrineHigh - settings.perLatrineLow) * investment;
}

// Sanitation deficit in [0, 2]: how far the population outgrows its latrines (fixed capacity per latrine).
function sanitationDeficit(state, settings) {
  const capacity = sanitationCapacity(state, settings);
  const population = state.dwarves.length;
  if (population <= 0) return 0;
  return Math.min(2, Math.max(0, population / Math.max(1, capacity) - 1));
}

// Key of a dwarf's household for home contacts: its home id, or with `householdBeds` on, the home id and one of
// the house's capacity / householdBeds households chosen by a fixed hash of the dwarf's id (pure, no RNG).
function householdKeyOf(state, settings) {
  if (!(settings.householdBeds > 0)) return (dwarf) => dwarf.homeId;
  const units = new Map();
  for (const s of state.structures || []) {
    if (s.type === 'house') units.set(s.id, Math.max(1, Math.round(num(s.capacity, 1) / settings.householdBeds)));
  }
  return (dwarf) => {
    const count = units.get(dwarf.homeId) || 1;
    if (count <= 1) return dwarf.homeId;
    const text = String(dwarf.id);
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    return `${dwarf.homeId}#${hash % count}`;
  };
}

function crowding(state) {
  const beds = (state.structures || []).filter((s) => s.type === 'house').reduce((sum, h) => sum + Math.max(0, num(h.capacity)), 0);
  return beds > 0 ? state.dwarves.length / beds : 2;
}

function isFrail(dwarf) {
  return dwarf.lifeStage === 'child' || dwarf.lifeStage === 'elder' || num(dwarf.state && dwarf.state.health, 1) < 0.5;
}

function killByDisease(state, dwarf, record) {
  recordDeaths(state, 'disease', 1);
  state.dwarves = state.dwarves.filter((entry) => entry.id !== dwarf.id);
  state.jobs = state.jobs.filter((job) => job.dwarfId !== dwarf.id);
  record.stats.deaths += 1;
}

function infect(state, dwarf, settings, record) {
  const tick = Number(state.tick || 0);
  if (dwarf.sick || num(dwarf.immuneUntil) > tick) return false;
  dwarf.sick = { until: tick + settings.sickTicks };
  if (dwarf.job) {
    state.jobs = state.jobs.filter((job) => job.id !== dwarf.job.id);
    dwarf.job = null;
  }
  record.stats.infected += 1;
  return true;
}

// REALISM.md R1: the season's water outbreak. The threat (`water_quality.js` `waterThreat`) is kept in
// `record.water` for the lens and the report; an outbreak is seeded among the dwarves who drink fouled water and, when
// a fouled well is among their sources, traced to the wells (the council then moves the latrines that foul them).
function waterOutbreak(state, config, quality, settings, record, tick) {
  const threat = waterThreat(state, config, quality);
  record.water = { ...(record.water || {}), fouledWells: threat.fouledWells, wellShare: +threat.wellShare.toFixed(4),
    riverShare: +threat.riverShare.toFixed(4), chance: +threat.chance.toFixed(4) };
  if (!(threat.chance > 0) || !threat.drinkers.length || !(Math.random() < threat.chance)) return;
  record.stats.outbreaks += 1;
  record.stats.waterOutbreaks = num(record.stats.waterOutbreaks) + 1;
  if (!record.outbreak) record.outbreak = { startedTick: tick };
  const seeds = Math.max(1, Math.ceil(threat.drinkers.length * settings.seedShare));
  for (let n = 0; n < seeds; n += 1) infect(state, threat.drinkers[Math.floor(Math.random() * threat.drinkers.length)], settings, record);
  waterEvent(state, config, 'outbreak', `Dysentery: fouled water sickened ${seeds} dwarves`, seeds);
  // Traced to the wells (with `learn`, each such outbreak with `traceChance`; without it at once).
  if (!(threat.wellShare > 0) || record.water.traced) return;
  if (quality.learn && quality.traceChance < 1 && !(Math.random() < quality.traceChance)) return;
  record.water.traced = true;
  record.water.tracedTick = tick;
  const fouled = threat.fouledWells;
  waterEvent(state, config, 'traced', `Dysentery traced to ${fouled} fouled wells: the latrines beside them will be moved`, fouled);
}

// An R1 water event in the Event Log (the outbreak, its tracing, a latrine moved).
function waterEvent(state, config, kind, message, value) {
  emitSecondaryEvent(state, config, {
    type: `water.${kind}`,
    category: 'world',
    message,
    causes: [{ kind: 'threshold', ref: 'health.waterQuality', metric: 'water', value: kind }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'health', metric: kind, value, unit: null }],
    source: 'health',
    tags: ['water', 'disease'],
  });
}

function updateHealth(state, config, runtime) {
  const settings = getHealthSettings(config);
  const record = ensureHealthState(state);
  const tick = Number(state.tick || 0);
  const season = state.season && state.season.name;
  // Outbreak chance at each season start.
  if (season && season !== record.season) {
    record.season = season;
    const population = state.dwarves.length;
    if (population >= settings.minPopulation) {
      const hungry = state.dwarves.filter((d) => num(d.needs && d.needs.hunger) >= 0.6 || num(d.needs && d.needs.thirst) >= 0.6).length / population;
      const chance = Math.min(1, settings.baseChance * Math.max(0.5, crowding(state)) * (1 + sanitationDeficit(state, settings)) * (1 + 2 * hungry)
        * getTechniqueFactor(state, config, 'sanitation') * (1 + settings.marshFactor * marshExposure(state, settings)));
      if (Math.random() < chance) {
        record.stats.outbreaks += 1;
        record.outbreak = { startedTick: tick };
        const seeds = Math.max(1, Math.ceil(population * settings.seedShare));
        for (let n = 0; n < seeds; n += 1) infect(state, state.dwarves[Math.floor(Math.random() * state.dwarves.length)], settings, record);
      }
      // REALISM.md R1: fouled water seeds its own outbreak among the dwarves who drink it (a draw only with the switch on).
      const quality = waterQualitySettings(config);
      if (quality.enabled) waterOutbreak(state, config, quality, settings, record, tick);
    }
  }
  if (tick % settings.interval !== 0) return;
  const winterCold = season === 'winter';
  admitPatients(state, settings, tick);
  let sick = 0;
  const sickByHome = new Map();
  const homeKey = householdKeyOf(state, settings);
  for (const dwarf of state.dwarves) {
    // A patient in a hospital bed is kept apart: no housemate or colony contact.
    if (dwarf.sick && !dwarf.sick.treated) {
      sick += 1;
      if (dwarf.homeId) { const key = homeKey(dwarf); sickByHome.set(key, num(sickByHome.get(key)) + 1); }
    }
  }
  const population = Math.max(1, state.dwarves.length);
  // Stage 2 guild herbs (1 without them); read once per health step, before any sick dwarf rolls.
  const herbs = guildFactor(state, config, 'herb_gathering', 'colony');
  // REALISM.md R3: a deficient diet costs health like the cold and makes outbreaks deadlier (none with the diet off).
  const deficiency = deficiencyEffects(state, config);
  // REALISM.md R5: the cold out of doors without warm clothes (nobody's with the switch off).
  const chill = chillLoss(state, config);
  const colonyPressure = settings.colonySpread * (sick / population) * Math.max(0.5, crowding(state)) * (1 + sanitationDeficit(state, settings));
  for (const dwarf of state.dwarves.slice()) {
    const needs = dwarf.needs || {};
    const stress = Math.max(0, num(needs.hunger) - 0.5) * 2 + Math.max(0, num(needs.thirst) - 0.5) * 2;
    const cold = winterCold && !dwarf.homeId ? 1 : 0;
    const bare = chill ? chill(dwarf) : 0;
    const current = num(dwarf.state && dwarf.state.health, 1);
    const next = stress > 0 || cold > 0 || bare > 0 || dwarf.sick || deficiency.healthLoss > 0
      ? current - stress * settings.stressLoss - cold * settings.coldLoss - bare - (dwarf.sick ? settings.stressLoss : 0) - deficiency.healthLoss
      : current + settings.recovery;
    if (dwarf.state) dwarf.state.health = Math.min(1, Math.max(0, next));
    if (dwarf.sick) {
      const care = dwarf.sick.treated ? settings.hospital.treatedMortality : 1;
      if (Math.random() < settings.mortality * care * (isFrail(dwarf) ? settings.frailtyFactor : 1) * getTechniqueFactor(state, config, 'herbal_healing') * herbs * deficiency.mortality) {
        killByDisease(state, dwarf, record);
        continue;
      }
      if (tick >= dwarf.sick.until) {
        delete dwarf.sick;
        dwarf.immuneUntil = tick + settings.immunityTicks;
        record.stats.recovered += 1;
        addPractice(state, config, 'healing', 5);
      }
      continue;
    }
    if (sick === 0) continue;
    const housemates = dwarf.homeId ? Math.min(settings.homeContacts, num(sickByHome.get(homeKey(dwarf)))) : 0;
    const chance = 1 - (1 - settings.homeSpread) ** housemates * (1 - colonyPressure);
    if (Math.random() < chance) infect(state, dwarf, settings, record);
  }
  if (sick === 0 && !state.dwarves.some((dwarf) => dwarf.sick)) record.outbreak = null;
  // Latrine planning from the investment lever.
  if (tick % (settings.interval * 10) === 0) {
    record.planned = record.planned.filter((site) => isBuildableCell(state, runtime, site.x, site.y));
    const wanted = Math.ceil(state.dwarves.length / perLatrine(state, settings));
    const quality = waterQualitySettings(config);
    if (quality.enabled && planLatrineMove(state, config, runtime, settings, quality, record)) {
      // A latrine moved away from a well this round; the plan goes on at the next.
    } else if (settings.levels.enabled) {
      planLatrineLevels(state, runtime, settings, record, wanted, latrineSiting(state, config));
    } else if (record.planned.length === 0 && latrines(state).length < wanted) {
      const best = findLatrineSite(state, runtime, record, settings, latrineSiting(state, config));
      if (best) record.planned.push(best);
    }
    planHospital(state, runtime, settings, record);
  }
}

// Latrine levels: the wanted latrines counted in levels; while one is short, the lowest latrine below `levelMax`
// (the nearest to the village centre among equals) is raised, and only when every latrine is at its maximum is a
// new one built. One raise or one site at a time; a raise whose latrine is gone is dropped. `record.raises` exists
// only with the switch on.
function planLatrineLevels(state, runtime, settings, record, wanted, siting = null) {
  const built = latrines(state);
  record.raises = (record.raises || []).filter((id) => built.some((structure) => structure.id === id && latrineLevel(structure) < settings.levels.levelMax));
  if (record.planned.length > 0 || record.raises.length > 0) return;
  const levels = built.reduce((sum, structure) => sum + latrineLevel(structure), 0);
  if (levels >= wanted) return;
  const center = getVillageCenter(state, runtime) || { x: 0, y: 0 };
  const dist = (structure) => Math.abs(structure.x - center.x) + Math.abs(structure.y - center.y);
  const raisable = built.filter((structure) => latrineLevel(structure) < settings.levels.levelMax)
    .sort((a, b) => (latrineLevel(a) - latrineLevel(b)) || (dist(a) - dist(b)) || String(a.id).localeCompare(String(b.id)));
  if (raisable.length) {
    record.raises.push(raisable[0].id);
    return;
  }
  const best = findLatrineSite(state, runtime, record, settings, siting);
  if (best) record.planned.push(best);
}

// REALISM.md R1 siting: with water quality on, a latrine keeps `reach` from every well, the planned well site and the
// rivers, and the search widens to `latrineMaxRadius` once none is left within `siteRadius`; null when off.
function latrineSiting(state, config) {
  const quality = waterQualitySettings(config);
  if (!sitingActive(state, quality)) return null;
  const planned = state.waterWorks && state.waterWorks.planned ? [state.waterWorks.planned] : [];
  return { guard: siteGuard(state, ['well'], planned, quality.reach, true), maxRadius: quality.latrineMaxRadius };
}

// A latrine site: `findSite` within `siteRadius`, with R1's siting the guard and the wider search.
function findLatrineSite(state, runtime, record, settings, siting) {
  const best = findSite(state, runtime, record, settings.siteRadius, siting && siting.guard);
  if (best || !siting || !(siting.maxRadius > settings.siteRadius)) return best;
  return findSite(state, runtime, record, siting.maxRadius, siting.guard);
}

// REALISM.md R1: once an outbreak was traced to a fouled well (`record.water.traced`), the council moves the latrines
// that foul a well, one at a time: a new site is planned (`moves` names the latrine it replaces) and the old latrine
// comes down when the new one is built, which takes its level. True when a move was planned this round.
function planLatrineMove(state, config, runtime, settings, quality, record) {
  if (!quality.relocate || !sitingActive(state, quality) || !(record.water && record.water.traced)) return false;
  if (record.planned.some((site) => site.moves)) return true;
  if (record.planned.length > 0 || (record.raises || []).length > 0) return false;
  const fouling = foulingSources(state, quality.reach, quality.sources).filter((structure) => structure.type === 'latrine');
  if (!fouling.length) return false;
  const best = findLatrineSite(state, runtime, record, settings, latrineSiting(state, config));
  if (!best) return false;
  record.planned.push({ ...best, moves: fouling[0].id });
  return true;
}

// Nearest buildable non-fertile cell 3 to `radius` steps from the village centre, apart from planned sites (and, with
// a `guard`, from the cells it refuses).
function findSite(state, runtime, record, radius, guard = null) {
  const center = getVillageCenter(state, runtime) || { x: 0, y: 0 };
  const taken = new Set([...record.planned, ...(record.hospitalPlanned || [])].map((site) => `${site.x},${site.y}`));
  let best = null;
  let bestDistance = Infinity;
  const r = Math.floor(radius);
  for (let y = center.y - r; y <= center.y + r; y += 1) {
    for (let x = center.x - r; x <= center.x + r; x += 1) {
      const distance = Math.abs(x - center.x) + Math.abs(y - center.y);
      if (distance > r || distance < 3 || distance >= bestDistance) continue;
      if (taken.has(`${x},${y}`)) continue;
      const type = state.terrain && state.terrain.types[y] && state.terrain.types[y][x];
      if (!type || type === 'fertile') continue;
      if (!isBuildableCell(state, runtime, x, y)) continue;
      if (guard && guard(x, y)) continue;
      best = { x, y };
      bestDistance = distance;
    }
  }
  return best;
}

// Hospitals (Q3, the user's idea): one per `perHospital` dwarves once the colony has `minPopulation`.
// A site no longer needed (the colony shrank, the switch went off) is dropped. The planned list exists only once a
// hospital was planned, so a colony with hospitals off keeps its old state shape.
function planHospital(state, runtime, settings, record) {
  const care = settings.hospital;
  const needed = care.enabled && state.dwarves.length >= care.minPopulation
    && hospitals(state).length < Math.ceil(state.dwarves.length / care.perHospital);
  if (!needed) {
    if (record.hospitalPlanned) record.hospitalPlanned = [];
    return;
  }
  record.hospitalPlanned = (record.hospitalPlanned || []).filter((site) => isBuildableCell(state, runtime, site.x, site.y));
  if (record.hospitalPlanned.length > 0) return;
  const best = findSite(state, runtime, record, care.siteRadius);
  if (best) record.hospitalPlanned.push(best);
}

// Fill the hospital beds: patients keep their bed until they recover; free beds go to the frail first, then in
// dwarf order. A patient's remaining illness shortens by `treatedRecovery`.
function admitPatients(state, settings, tick) {
  const care = settings.hospital;
  const away = (dwarf) => dwarf.expedition || (dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false);
  const beds = care.enabled ? hospitals(state).length * care.beds : 0;
  // Discharge patients who left the village, then any beyond the beds still standing (a hospital lost or the switch off).
  const patients = state.dwarves.filter((dwarf) => dwarf.sick && dwarf.sick.treated);
  let used = 0;
  for (const dwarf of patients.sort((a, b) => String(a.id).localeCompare(String(b.id)))) {
    if (away(dwarf) || used >= beds) delete dwarf.sick.treated;
    else used += 1;
  }
  if (used >= beds) return;
  const waiting = state.dwarves.filter((dwarf) => dwarf.sick && !dwarf.sick.treated && !away(dwarf))
    .sort((a, b) => (Number(isFrail(b)) - Number(isFrail(a))) || String(a.id).localeCompare(String(b.id)));
  for (const dwarf of waiting) {
    if (used >= beds) break;
    dwarf.sick.treated = true;
    dwarf.sick.until = tick + Math.ceil(Math.max(0, num(dwarf.sick.until) - tick) * care.treatedRecovery);
    used += 1;
  }
}

registerTaskProvider({
  name: 'sanitation',
  demand(state, config) {
    const settings = getHealthSettings(config);
    const out = [];
    for (const site of ensureHealthState(state).planned) {
      if (Object.keys(settings.buildCost).length && !hasInputs(state.stockpile, settings.buildCost)) break;
      out.push({ key: `latrine:${site.x},${site.y}`, target: site, workTicks: settings.buildTicks, priority: 1, data: { site } });
    }
    for (const id of ensureHealthState(state).raises || []) {
      const latrine = latrines(state).find((structure) => structure.id === id);
      if (!latrine || !hasInputs(state.stockpile, settings.levels.raiseCost)) break;
      out.push({ key: `latrine_raise:${id}`, target: { x: latrine.x, y: latrine.y }, workTicks: settings.levels.raiseTicks, priority: 1, data: { raiseId: id } });
    }
    return out;
  },
  resolve(state, config, job) {
    if (job.data.raiseId) {
      const record = ensureHealthState(state);
      const latrine = (record.raises || []).includes(job.data.raiseId) && latrines(state).find((structure) => structure.id === job.data.raiseId);
      return latrine ? { x: latrine.x, y: latrine.y } : null;
    }
    const { site } = job.data;
    return ensureHealthState(state).planned.some((entry) => entry.x === site.x && entry.y === site.y) ? site : null;
  },
  complete(state, config, job) {
    const settings = getHealthSettings(config);
    const record = ensureHealthState(state);
    if (job.data.raiseId) {
      record.raises = (record.raises || []).filter((id) => id !== job.data.raiseId);
      const latrine = latrines(state).find((structure) => structure.id === job.data.raiseId);
      if (!latrine || latrineLevel(latrine) >= settings.levels.levelMax || !hasInputs(state.stockpile, settings.levels.raiseCost)) return;
      consumeInputs(state.stockpile, settings.levels.raiseCost);
      latrine.level = latrineLevel(latrine) + 1;
      record.stats.raised = num(record.stats.raised) + 1;
      return;
    }
    const { site } = job.data;
    record.planned = record.planned.filter((entry) => entry.x !== site.x || entry.y !== site.y);
    if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) return;
    if (Object.keys(settings.buildCost).length) {
      if (!hasInputs(state.stockpile, settings.buildCost)) return;
      consumeInputs(state.stockpile, settings.buildCost);
    }
    const latrine = createStructure(state, config, 'latrine', site.x, site.y);
    state.structures.push(latrine);
    record.stats.built += 1;
    // REALISM.md R1: a moved latrine comes down once its new site stands, and the new one takes its level.
    const moved = site.moves ? latrines(state).find((structure) => structure.id === site.moves) : null;
    if (moved) {
      if (latrineLevel(moved) > 1) latrine.level = latrineLevel(moved);
      state.structures = state.structures.filter((structure) => structure !== moved);
      record.raises = record.raises ? record.raises.filter((id) => id !== moved.id) : record.raises;
      record.stats.moved = num(record.stats.moved) + 1;
      waterEvent(state, config, 'latrine_moved', `Sanitation: ${moved.id} moved away from the wells (now ${latrine.id})`, latrine.id);
    }
  },
});

registerTaskProvider({
  name: 'hospital',
  demand(state, config) {
    const settings = getHealthSettings(config);
    if (!settings.hospital.enabled) return [];
    const cost = settings.hospital.buildCost;
    if (Object.keys(cost).length && !hasInputs(state.stockpile, cost)) return [];
    return (ensureHealthState(state).hospitalPlanned || []).map((site) => ({ key: `hospital:${site.x},${site.y}`, target: site,
      workTicks: settings.hospital.buildTicks, priority: 1, data: { site } }));
  },
  resolve(state, config, job) {
    const { site } = job.data;
    return (ensureHealthState(state).hospitalPlanned || []).some((entry) => entry.x === site.x && entry.y === site.y) ? site : null;
  },
  complete(state, config, job) {
    const settings = getHealthSettings(config);
    const record = ensureHealthState(state);
    const { site } = job.data;
    const unplan = () => { record.hospitalPlanned = (record.hospitalPlanned || []).filter((entry) => entry.x !== site.x || entry.y !== site.y); };
    if ((state.structures || []).some((s) => s.x === site.x && s.y === site.y)) {
      unplan();
      return;
    }
    const cost = settings.hospital.buildCost;
    if (Object.keys(cost).length) {
      if (!hasInputs(state.stockpile, cost)) return;
      consumeInputs(state.stockpile, cost);
    }
    unplan();
    state.structures.push(createStructure(state, config, 'hospital', site.x, site.y));
    record.stats.hospitals = num(record.stats.hospitals) + 1;
  },
});

module.exports = { getHealthSettings, updateHealth, latrines, latrineLevel, sanitationCapacity, hospitals, sanitationDeficit, admitPatients, householdKeyOf };
