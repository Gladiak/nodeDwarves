'use strict';

// Castes and experience (STRATEGY.md G1 V9). With `castes.enabled`, a dwarf takes a caste when it comes
// of age (it can work) and keeps it for life: providers (farming, herding, hunting, preserving, food and
// water gathering), builders (construction, canals, sanitation, wood and stone, mines, crafts, brewing),
// guards (defense, ruins expeditions) and delvers (Underrealm crews, mines). The caste fills the quota
// furthest below target (lever paths `castes.quotas.providers`, `.guards`, `.delvers`; builders take
// the rest); a child takes a parent's caste with `inheritChance` when that caste is not over quota.
// When food runs short (ledger food sufficiency below `levy.belowSufficiency` or stores under
// `levy.belowMonths` of need) the levy lets any caste take provider work at `levy.efficiency` pace.
// Experience per line of work grows with work done (fast first, flattening towards 1) and speeds the
// work by up to `experience.maxBonus` (named factor `experience`); elders keep theirs and, while the
// caste has them, its apprentices learn `experience.mentorBoost` times faster. RNG-free.

const { getLeverSetting } = require('../council/levers');
const { composeModifiers } = require('../modifier_ledger');

const CASTES = ['providers', 'builders', 'guards', 'delvers'];
const PROVIDER_TASKS = new Set(['farm', 'herd', 'hunt', 'preserve', 'fish', 'sail', 'saltworks']);
const BUILD_ACTIONS = new Set(['build']);
const TASK_LINES = {
  farm: 'farming', herd: 'herding', hunt: 'hunting', preserve: 'preserving', canal: 'building', sanitation: 'building',
  fish: 'fishing', sail: 'seafaring', saltworks: 'preserving', coastal: 'building',
};

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function getCasteSettings(config) {
  const raw = (config && config.castes) || {};
  const quotas = raw.quotas || {};
  const levy = raw.levy || {};
  const experience = raw.experience || {};
  return {
    enabled: raw.enabled === true,
    quotas: {
      providers: Math.max(0, num(quotas.providers, 0.45)),
      guards: Math.max(0, num(quotas.guards, 0.1)),
      delvers: Math.max(0, num(quotas.delvers, 0.1)),
    },
    inheritChance: Math.min(1, Math.max(0, num(raw.inheritChance, 0.6))),
    levyBelowSufficiency: Math.max(0, num(levy.belowSufficiency, 0.8)),
    levyBelowMonths: Math.max(0, num(levy.belowMonths, 1)),
    levyEfficiency: Math.min(1, Math.max(0, num(levy.efficiency, 0.5))),
    gainPerWorkTick: Math.max(0, num(experience.gainPerWorkTick, 0.0025)),
    maxBonus: Math.max(0, num(experience.maxBonus, 0.3)),
    mentorBoost: Math.max(1, num(experience.mentorBoost, 1.5)),
    apprenticeEnd: Math.max(0, num(config && config.demography && config.demography.stages && config.demography.stages.apprenticeEnd, 1000)),
  };
}

function castesEnabled(config) {
  return getCasteSettings(config).enabled;
}

// Target share of each caste (builders take what the other three leave).
function casteTargets(state, settings) {
  const providers = Math.min(1, Math.max(0, getLeverSetting(state, 'castes.quotas.providers', settings.quotas.providers)));
  const guards = Math.min(1, Math.max(0, getLeverSetting(state, 'castes.quotas.guards', settings.quotas.guards)));
  const delvers = Math.min(1, Math.max(0, getLeverSetting(state, 'castes.quotas.delvers', settings.quotas.delvers)));
  const sum = providers + guards + delvers;
  const scale = sum > 0.95 ? 0.95 / sum : 1;
  return { providers: providers * scale, guards: guards * scale, delvers: delvers * scale, builders: Math.max(0.05, 1 - (providers + guards + delvers) * scale) };
}

function isAdultAge(dwarf, config) {
  const adultAge = num(config && config.population && config.population.aging && config.population.aging.adultAge, 150);
  return num(dwarf && dwarf.ageTicks) >= adultAge;
}

// Assign castes to dwarves coming of age; keep per-caste counts and mentors for the tick.
function updateCastes(state, config) {
  const settings = getCasteSettings(config);
  if (!settings.enabled) return;
  const counts = { providers: 0, builders: 0, guards: 0, delvers: 0 };
  const elders = { providers: 0, builders: 0, guards: 0, delvers: 0 };
  let adults = 0;
  const pending = [];
  for (const dwarf of state.dwarves) {
    if (dwarf.caste && counts[dwarf.caste] !== undefined) {
      counts[dwarf.caste] += 1;
      adults += 1;
      if (dwarf.lifeStage === 'elder') elders[dwarf.caste] += 1;
    } else if (isAdultAge(dwarf, config)) {
      pending.push(dwarf);
    }
  }
  if (pending.length) {
    const targets = casteTargets(state, settings);
    for (const dwarf of pending) {
      adults += 1;
      const gap = (caste) => targets[caste] * adults - counts[caste];
      let caste = CASTES.slice().sort((a, b) => gap(b) - gap(a) || CASTES.indexOf(a) - CASTES.indexOf(b))[0];
      const inherited = (dwarf.parentCastes || []).find((c) => counts[c] !== undefined && gap(c) > -1);
      // Deterministic inheritance from the dwarf's id (no draw): `inheritChance` of children follow a parent.
      const hash = String(dwarf.id || '').split('').reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
      if (inherited && (hash % 1000) / 1000 < settings.inheritChance) caste = inherited;
      dwarf.caste = caste;
      dwarf.experience = dwarf.experience || {};
      counts[caste] += 1;
    }
  }
  state.castes = { counts, elders, adults };
}

// Levy: food short enough that every caste may help with provider work.
function levyActive(state, config, settings = getCasteSettings(config)) {
  if (!settings.enabled) return false;
  const ledger = state.production;
  // Water is fetched on demand, so its measured supply follows consumption: water is judged by months in store (E71).
  const sufficiency = ledger && ledger.sufficiency ? num(ledger.sufficiency.food, 1) : 1;
  const need = ledger && ledger.needPerTick ? num(ledger.needPerTick.food) : 0;
  const needWater = ledger && ledger.needPerTick ? num(ledger.needPerTick.water) : 0;
  const stores = num(state.stockpile.food) + num(state.stockpile.provisions);
  const months = need > 0 ? stores / (need * 800 / 12) : 99;
  const waterMonths = needWater > 0 ? num(state.stockpile.water) / (needWater * 800 / 12) : 99;
  return sufficiency < settings.levyBelowSufficiency || Math.min(months, waterMonths) < settings.levyBelowMonths;
}

function taskIsProviderWork(task) {
  return PROVIDER_TASKS.has(task.provider) && !(task.data && BUILD_ACTIONS.has(task.data.action));
}

// Which dwarves may take a v2 task (null = anyone, castes off).
function taskEligibility(state, config) {
  const settings = getCasteSettings(config);
  if (!settings.enabled) return null;
  const levy = levyActive(state, config, settings);
  return (dwarf, task) => {
    if (!dwarf.caste) return false;
    // Q1: under the levy every caste helps, delvers too (the work plan already sends them gathering).
    if (taskIsProviderWork(task)) return dwarf.caste === 'providers' || levy;
    return dwarf.caste === 'builders';
  };
}

function lineOfTask(task) {
  if (!task) return null;
  if (task.data && BUILD_ACTIONS.has(task.data.action)) return 'building';
  if (task.task === 'farm' && task.data && task.data.action === 'till') return 'farming';
  return TASK_LINES[task.task] || null;
}

// Work pace from experience (and the levy penalty for non-providers doing provider work).
function getExperiencePace(dwarf, config, line, settings = getCasteSettings(config)) {
  if (!settings.enabled || !line) return 1;
  const share = Math.min(1, Math.max(0, num(dwarf.experience && dwarf.experience[line])));
  return composeModifiers(null, config, 'workPace', null, 1, [['experience', 1 + settings.maxBonus * share]]);
}

function taskPace(dwarf, config, job) {
  const settings = getCasteSettings(config);
  if (!settings.enabled) return 1;
  const line = lineOfTask(job);
  let pace = getExperiencePace(dwarf, config, line, settings);
  if (PROVIDER_TASKS.has(job.task) && !(job.data && BUILD_ACTIONS.has(job.data.action)) && dwarf.caste !== 'providers') pace *= settings.levyEfficiency;
  return pace;
}

// Experience gained by `work` ticks of work in a line (mentored apprentices learn faster).
function gainExperience(state, config, dwarf, line, work) {
  const settings = getCasteSettings(config);
  if (!settings.enabled || !line || !(work > 0) || !dwarf) return;
  dwarf.experience = dwarf.experience || {};
  const mentored = num(dwarf.ageTicks) < settings.apprenticeEnd && state.castes && num(state.castes.elders && state.castes.elders[dwarf.caste]) > 0;
  const rate = settings.gainPerWorkTick * work * (mentored ? settings.mentorBoost : 1);
  const current = Math.min(1, Math.max(0, num(dwarf.experience[line])));
  dwarf.experience[line] = current + (1 - current) * Math.min(1, rate);
}

// Game v2 work plan (E70): the caste is the dwarf's role (the old builder/gatherer/manager/brewmaster
// labels are no longer assigned), so names, titles and Underrealm crews read the caste.
const CASTE_ROLES = { providers: 'provider', builders: 'builder', guards: 'guard', delvers: 'delver' };
function syncCasteRoles(state) {
  for (const dwarf of state.dwarves) {
    if (dwarf.caste && CASTE_ROLES[dwarf.caste]) dwarf.role = CASTE_ROLES[dwarf.caste];
  }
}

module.exports = {
  syncCasteRoles,
  taskIsProviderWork,
  CASTES, getCasteSettings, castesEnabled, updateCastes, levyActive, taskEligibility, lineOfTask, taskPace,
  getExperiencePace, gainExperience, casteTargets,
};
