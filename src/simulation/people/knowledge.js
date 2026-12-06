'use strict';

// Knowledge and techniques (STRATEGY.md G1 V10). With `knowledge.enabled`, practice in each line of work
// (work done on v2 tasks and construction) and research by scholars accumulate points towards a fixed
// list of techniques; a technique unlocks when the points of its line reach its cost. Scholars are a
// share of adults (lever path `knowledge.research`), chosen elders first then by id, who leave other work
// (jobs `canWork`); their research goes to the cheapest technique still locked. Each technique is one
// named, capped effect read by its system through `getTechniqueFactor`. RNG-free.

const { getLeverSetting } = require('../council/levers');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const DEFAULT_TECHNIQUES = {
  crop_rotation: { line: 'farming', cost: 400, factor: 0.5 },
  irrigation_works: { line: 'building', cost: 500, factor: 1.4 },
  smoking: { line: 'preserving', cost: 400, factor: 0.5 },
  selective_breeding: { line: 'herding', cost: 500, factor: 1.25 },
  better_tools: { line: 'building', cost: 700, factor: 1.1 },
  sanitation: { line: 'healing', cost: 500, factor: 0.6 },
  herbal_healing: { line: 'healing', cost: 650, factor: 0.6 },
  tracking: { line: 'hunting', cost: 400, factor: 0.6 },
};

function getKnowledgeSettings(config) {
  const raw = (config && config.knowledge) || {};
  return {
    enabled: raw.enabled === true,
    research: Math.min(1, Math.max(0, num(raw.research, 0.03))),
    pointsPerScholarTick: Math.max(0, num(raw.pointsPerScholarTick, 0.05)),
    practicePerWorkTick: Math.max(0, num(raw.practicePerWorkTick, 0.01)),
    techniques: raw.techniques && typeof raw.techniques === 'object' ? raw.techniques : DEFAULT_TECHNIQUES,
  };
}

function ensureKnowledgeState(state) {
  if (!state.knowledge || typeof state.knowledge !== 'object') {
    state.knowledge = { points: {}, unlocked: {}, scholars: 0 };
  }
  return state.knowledge;
}

// Effect of a technique: its factor once unlocked, 1 otherwise (or when the system is off).
function getTechniqueFactor(state, config, name) {
  const settings = getKnowledgeSettings(config);
  if (!settings.enabled) return 1;
  const record = state && state.knowledge;
  if (!record || !record.unlocked || !record.unlocked[name]) return 1;
  return num(settings.techniques[name] && settings.techniques[name].factor, 1);
}

function unlockReady(state, settings) {
  const record = ensureKnowledgeState(state);
  for (const [name, tech] of Object.entries(settings.techniques)) {
    if (record.unlocked[name]) continue;
    if (num(record.points[tech.line]) >= num(tech.cost, Infinity)) record.unlocked[name] = Number(state.tick || 0);
  }
}

// Practice from `work` ticks of work in a line.
function addPractice(state, config, line, work) {
  const settings = getKnowledgeSettings(config);
  if (!settings.enabled || !line || !(work > 0)) return;
  const record = ensureKnowledgeState(state);
  record.points[line] = num(record.points[line]) + work * settings.practicePerWorkTick;
}

// Per tick: pick the scholars, add their research to the cheapest locked technique, unlock.
function updateKnowledge(state, config) {
  const settings = getKnowledgeSettings(config);
  if (!settings.enabled) return;
  const record = ensureKnowledgeState(state);
  const adultAge = num(config.population && config.population.aging && config.population.aging.adultAge, 150);
  // Q1: dwarves away (expeditions, Underrealm duty) cannot study at home; with every technique known, or
  // under the food levy (every caste helps), nobody sits out work as a scholar.
  const away = (dwarf) => dwarf.expedition
    || (dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false && num(dwarf.underrealmDuty.depth) > 0);
  const adults = state.dwarves.filter((dwarf) => num(dwarf.ageTicks) >= adultAge && !dwarf.sick && !away(dwarf));
  const share = Math.min(1, Math.max(0, getLeverSetting(state, 'knowledge.research', settings.research)));
  const anyLocked = Object.keys(settings.techniques).some((name) => !record.unlocked[name]);
  const levy = require('./castes').levyActive(state, config);
  const wanted = anyLocked && !levy ? Math.floor(adults.length * share) : 0;
  const ranked = adults.slice().sort((a, b) => (Number(b.lifeStage === 'elder') - Number(a.lifeStage === 'elder')) || (a.id < b.id ? -1 : 1));
  const chosen = new Set(ranked.slice(0, wanted).map((dwarf) => dwarf.id));
  for (const dwarf of state.dwarves) {
    const scholar = chosen.has(dwarf.id);
    if (scholar && !dwarf.scholar && dwarf.job) {
      state.jobs = state.jobs.filter((job) => job.id !== dwarf.job.id);
      dwarf.job = null;
    }
    if (scholar) dwarf.scholar = true; else if (dwarf.scholar) delete dwarf.scholar;
  }
  record.scholars = chosen.size;
  const locked = Object.entries(settings.techniques).filter(([name]) => !record.unlocked[name])
    .sort((a, b) => num(a[1].cost) - num(b[1].cost) || (a[0] < b[0] ? -1 : 1));
  if (locked.length && chosen.size) {
    const line = locked[0][1].line;
    record.points[line] = num(record.points[line]) + chosen.size * settings.pointsPerScholarTick;
  }
  unlockReady(state, settings);
}

module.exports = { getKnowledgeSettings, getTechniqueFactor, addPractice, updateKnowledge, DEFAULT_TECHNIQUES };
