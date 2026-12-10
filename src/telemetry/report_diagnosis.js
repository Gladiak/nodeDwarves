'use strict';

// Colony diagnosis for the Colony Report: the forces pulling the colony down and holding it up, each with
// the evidence behind it, and a one-year prognosis from the production balance, the stores and the elders'
// omen (never the hidden next-year climate). Built from collectColonyFacts/assessColony; pure, no RNG.

const STATUS_GOOD = 'good';
const STATUS_WATCH = 'watch';
const STATUS_BAD = 'bad';
const STATUS_INFO = 'info';
const RANK = { [STATUS_BAD]: 0, [STATUS_WATCH]: 1, [STATUS_GOOD]: 2, [STATUS_INFO]: 3 };
const MAX_HOLDS = 4;

const { translator, maybeT } = require('../i18n');

// Death causes the diagnosis names (the avoidable ones), in words through report.avoidable_causes.<cause>.
const CAUSE_KEYS = ['starvation', 'raid', 'deepRaid', 'ruins', 'hunt', 'warriorLeague', 'disease', 'guild'];

// Whole percentage of a ratio.
function pct(ratio) {
  return `${Math.max(0, Math.round(Number(ratio || 0) * 100))}%`;
}

// A span of months in words ("4.2 months", "3 years").
function months(value, config = null) {
  if (value === null || !Number.isFinite(value)) return '-';
  const tr = translator(config);
  if (value >= 24) return tr('report.span.years', { count: Math.round(value / 12) });
  return tr('report.span.months', { count: value >= 10 ? Math.round(value) : value.toFixed(1) });
}

// A production source in words ("fields"; wells alone for the node kind); unknown kinds pass through.
function sourceLabel(kind, config) {
  return maybeT(config, kind === 'node' ? 'report.sources.wells' : `report.sources.${kind}`) || kind;
}

// Top production sources of a resource ("wild land 36%, fields 33%").
function describeSources(vitals, resource, limit = 2, config = null) {
  return Object.entries((vitals.sources && vitals.sources[resource]) || {})
    .sort((a, b) => b[1] - a[1]).slice(0, limit)
    .map(([kind, share]) => `${sourceLabel(kind, config)} ${pct(share)}`).join(', ');
}

// Find an assessment row by id among the vitals and extras.
function findRow(assessment, id) {
  return [...assessment.vitals, ...assessment.extras].find((row) => row && row.id === id) || null;
}

// Food or water: a down force when short, a holding force when output covers need.
function supplyForces(facts, assessment, resource, out) {
  const config = facts.configForText;
  const tr = translator(config);
  const row = findRow(assessment, resource === 'food' ? 'food' : 'water');
  const v = facts.vitals;
  const ratio = v[resource];
  const stored = v[`${resource}Months`];
  const name = tr(resource === 'food' ? 'report.diagnosis.food' : 'report.diagnosis.water');
  const sources = describeSources(v, resource, 2, config);
  const wells = Number(facts.structureCounts.well || 0);
  const waterHint = resource === 'water' ? tr('report.diagnosis.wells', { count: wells, population: facts.population }) : '';
  const from = sources ? tr('report.diagnosis.from', { sources }) : '';
  if (row && (row.status === STATUS_BAD || row.status === STATUS_WATCH)) {
    if (ratio !== null && ratio < facts.thresholds.sufficiency_watch) {
      out.down.push({ status: row.status, text: tr('report.diagnosis.output', { name, pct: pct(ratio) }),
        evidence: [from, waterHint].filter(Boolean).join('; ') || tr('report.diagnosis.nothing_in') });
    } else {
      out.down.push({ status: row.status, text: tr('report.diagnosis.store', { name, span: months(stored, config) }),
        evidence: tr('report.diagnosis.uses', { amount: Math.round(v[`${resource}NeedPerMonth`]) }) });
    }
    return;
  }
  if (ratio !== null && ratio >= facts.thresholds.sufficiency_watch) {
    out.up.push({ status: STATUS_GOOD, text: tr('report.diagnosis.output', { name, pct: pct(ratio) }), evidence: from, weight: ratio });
  }
  if (stored !== null && stored >= facts.thresholds.store_watch_months * 2) {
    out.up.push({ status: STATUS_GOOD, text: tr('report.diagnosis.in_store', { span: months(stored, config), name }),
      evidence: tr('report.diagnosis.cushion'), weight: 1 });
  }
}

// Every force with its evidence, worst first, then what holds the colony up.
function collectForces(facts, assessment) {
  const config = facts.configForText;
  const tr = translator(config);
  const out = { down: [], up: [] };
  const v = facts.vitals;
  supplyForces(facts, assessment, 'food', out);
  supplyForces(facts, assessment, 'water', out);

  const health = findRow(assessment, 'health');
  if (health && health.status !== STATUS_GOOD && health.status !== STATUS_INFO) {
    if (v.hungry >= v.sick) {
      out.down.push({ status: health.status, text: tr('report.diagnosis.hungry', { count: v.hungry }),
        evidence: tr('report.diagnosis.hungry_evidence', { food: v.food === null ? '-' : pct(v.food), water: v.water === null ? '-' : pct(v.water) }) });
    } else {
      const latrines = Number(facts.structureCounts.latrine || 0);
      const hospitals = Number(facts.structureCounts.hospital || 0);
      const what = `${tr('report.diagnosis.latrines', { count: latrines })}${hospitals ? `, ${tr('report.diagnosis.hospitals', { count: hospitals })}` : ''}`;
      out.down.push({ status: health.status, text: tr('report.diagnosis.sick', { count: v.sick }),
        evidence: tr('report.diagnosis.for_population', { what, population: facts.population }) });
    }
  }

  const causes = Object.entries(facts.deathsByCause || {})
    .filter(([cause, n]) => CAUSE_KEYS.includes(cause) && Number(n) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  if (v.avoidableDeaths > 0) {
    const severe = facts.population > 0 && v.avoidableDeaths / Math.max(1, facts.population + v.avoidableDeaths) >= 0.1;
    out.down.push({ status: severe ? STATUS_BAD : STATUS_WATCH,
      text: tr('report.diagnosis.avoidable', { count: v.avoidableDeaths }),
      evidence: causes.slice(0, 3).map(([cause, n]) => `${tr(`report.avoidable_causes.${cause}`)} ${n}`).join(', ') });
  } else if (facts.population > 0) {
    out.up.push({ status: STATUS_GOOD, text: tr('report.diagnosis.no_avoidable'), evidence: tr('report.diagnosis.every_life'), weight: 0.8 });
  }

  const trend = facts.populationTrend;
  const change = trend && trend.known ? Math.round(trend.delta) : 0;
  const population = findRow(assessment, 'population');
  const birthsDeaths = tr('report.diagnosis.births_deaths', { births: facts.births, deaths: facts.deaths });
  if (population && (population.status === STATUS_BAD || population.status === STATUS_WATCH)) {
    out.down.push({ status: population.status, text: tr('report.diagnosis.population_change', { change }), evidence: birthsDeaths });
  } else if (change > 0) {
    out.up.push({ status: STATUS_GOOD, text: tr('report.diagnosis.growth', { count: change }), evidence: birthsDeaths, weight: 0.9 });
  }

  const housing = findRow(assessment, 'housing');
  if (housing && (housing.status === STATUS_BAD || housing.status === STATUS_WATCH)) {
    out.down.push({ status: housing.status, text: tr('report.diagnosis.beds'),
      evidence: tr('report.housing.value', { beds: facts.beds, population: facts.population }) });
  }
  const safety = findRow(assessment, 'safety');
  if (safety && safety.status === STATUS_BAD) {
    out.down.push({ status: STATUS_BAD, text: safety.value, evidence: safety.note.replace(/\.$/, '') });
  }
  const epic = facts.epic || {};
  if (!epic.activeSiege && Number(epic.activeNemeses || 0) > 0) {
    const stats = epic.stats || {};
    out.down.push({ status: STATUS_WATCH, text: tr('report.diagnosis.nemeses', { count: Number(epic.activeNemeses) }),
      evidence: tr('report.diagnosis.sieges', { held: Number(stats.colonyVictories || 0), lost: Number(stats.nemesisVictories || 0) }) });
  }
  const schism = findRow(assessment, 'schism');
  if (schism && (schism.status === STATUS_BAD || schism.status === STATUS_WATCH)) {
    const phase = maybeT(config, `report.schism_phases.${facts.schism.phase}`) || facts.schism.phase;
    out.down.push({ status: schism.status, text: tr('report.diagnosis.schism', { phase }),
      evidence: tr('report.diagnosis.schism_evidence', { pressure: pct(facts.schism.pressure), legitimacy: pct(facts.schism.legitimacy) }) });
  }
  const relations = findRow(assessment, 'relations');
  if (relations && (relations.status === STATUS_BAD || relations.status === STATUS_WATCH)) {
    out.down.push({ status: relations.status, text: tr('report.diagnosis.rivalries'),
      evidence: tr('report.diagnosis.rivalries_evidence', { feud: pct(facts.social.conflictPressure), bonds: pct(facts.social.cohesion) }) });
  }
  const morale = assessment.morale;
  if (morale && (morale.status === STATUS_BAD || morale.status === STATUS_WATCH)) {
    out.down.push({ status: STATUS_WATCH, text: tr('report.diagnosis.morale', { morale: pct(facts.morale) }),
      evidence: tr('report.diagnosis.stress', { stress: pct(facts.stress) }) });
  }
  const workforce = findRow(assessment, 'workforce');
  if (workforce && workforce.status === STATUS_WATCH) {
    out.down.push({ status: STATUS_WATCH, text: tr('report.diagnosis.idle'), evidence: workforce.note.replace(/\.$/, '') });
  }
  const climate = facts.climate && facts.climate.current;
  if (climate) {
    const index = Number(climate.index || 1);
    const evidence = tr('report.diagnosis.climate', { index: index.toFixed(2) });
    if (index < 0.9 || climate.drought) {
      out.down.push({ status: index < 0.75 ? STATUS_BAD : STATUS_WATCH,
        text: tr(climate.drought ? 'report.diagnosis.drought' : 'report.diagnosis.poor_year'), evidence });
    } else if (index >= 1.1) {
      out.up.push({ status: STATUS_GOOD, text: tr('report.diagnosis.good_year'), evidence, weight: 0.7 });
    }
  }
  out.down.sort((a, b) => RANK[a.status] - RANK[b.status]);
  out.up.sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0));
  out.up = out.up.slice(0, MAX_HOLDS);
  return out;
}

// Words for a climate index ("a good year", "an ordinary year", "a poor year").
function climateWord(index, config = null) {
  const tr = translator(config);
  if (index >= 1.1) return tr('report.economy.year_good');
  if (index >= 0.9) return tr('report.economy.year_ordinary');
  return tr('report.economy.year_poor');
}

// One-year outlook: stores under the current balance, population at the current pace, the omen.
function buildPrognosis(facts) {
  const config = facts.configForText;
  const tr = translator(config);
  const v = facts.vitals;
  const lines = [];
  // The Age's end at the lode's pace of the last year (LODE.md).
  if (facts.lode && facts.lode.leftText !== null) {
    lines.push({ status: STATUS_INFO, text: tr('report.diagnosis.lode_end', { span: facts.lode.leftText }) });
  }
  for (const resource of ['food', 'water']) {
    const net = v[`${resource}NetPerYear`];
    const store = v[`${resource}Store`];
    const name = tr(`report.diagnosis.${resource}`);
    if (net === null) {
      lines.push({ status: STATUS_INFO, text: tr('report.diagnosis.balance_unknown', { resource: name }) });
    } else if (net >= 0) {
      lines.push({ status: STATUS_GOOD, text: tr('report.diagnosis.store_grows', { resource: name, amount: Math.round(net) }) });
    } else {
      const left = store / -net * 12;
      lines.push({ status: left < 12 ? STATUS_BAD : STATUS_WATCH,
        text: tr('report.diagnosis.store_runs_out', { resource: name, span: months(left, config) }) });
    }
  }
  const trend = facts.populationTrend;
  if (trend && trend.known) {
    const next = Math.max(0, Math.round(facts.population + trend.delta));
    lines.push({ status: trend.delta < 0 ? STATUS_WATCH : STATUS_GOOD, text: tr('report.diagnosis.population_next', { count: next }) });
  }
  const climate = facts.climate;
  if (climate && Number.isFinite(Number(climate.omen))) {
    const omen = Number(climate.omen);
    lines.push({ status: omen < 0.9 ? STATUS_WATCH : STATUS_GOOD,
      text: tr('report.diagnosis.omen', { year: climateWord(omen, config), omen: omen.toFixed(2) }) });
  }
  return lines;
}

// The whole diagnosis: the headline, the forces and the prognosis.
function buildDiagnosis(facts, assessment) {
  const tr = translator(facts.configForText);
  const forces = collectForces(facts, assessment);
  const worst = forces.down[0];
  const headline = worst
    ? { status: worst.status, text: worst.text }
    : { status: STATUS_GOOD, text: tr(facts.population > 0 ? 'report.diagnosis.headline_calm' : 'report.diagnosis.headline_dead') };
  return { headline, down: forces.down, up: forces.up, prognosis: buildPrognosis(facts) };
}

module.exports = { buildDiagnosis, describeSources, months, pct };
