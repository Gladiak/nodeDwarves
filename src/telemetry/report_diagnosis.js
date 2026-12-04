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

const SOURCE_LABELS = {
  field: 'fields', farm: 'herds', lodge: 'lodges', terrain: 'wild land', pasture: 'pastures', node: 'wells', hunt: 'hunts',
  merchant: 'merchants', camps: 'camps', events: 'events', brewing: 'breweries', work: 'other work',
};
const CAUSE_LABELS = {
  starvation: 'starvation', raid: 'raids', deepRaid: 'deep raids', ruins: 'ruins', hunt: 'hunting',
  warriorLeague: 'the League', disease: 'disease', guild: 'guild missions',
};

// Whole percentage of a ratio.
function pct(ratio) {
  return `${Math.max(0, Math.round(Number(ratio || 0) * 100))}%`;
}

// A span of months in words ("4.2 months", "3 years").
function months(value) {
  if (value === null || !Number.isFinite(value)) return '-';
  if (value >= 24) return `${Math.round(value / 12)} years`;
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} months`;
}

// Plural helper ("1 well", "3 wells").
function count(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// Top production sources of a resource ("wild land 36%, fields 33%").
function describeSources(vitals, resource, limit = 2) {
  return Object.entries((vitals.sources && vitals.sources[resource]) || {})
    .sort((a, b) => b[1] - a[1]).slice(0, limit)
    .map(([kind, share]) => `${SOURCE_LABELS[kind] || kind} ${pct(share)}`).join(', ');
}

// Find an assessment row by label among the vitals and extras.
function findRow(assessment, label) {
  return [...assessment.vitals, ...assessment.extras].find((row) => row && row.label === label) || null;
}

// Food or water: a down force when short, a holding force when output covers need.
function supplyForces(facts, assessment, resource, out) {
  const row = findRow(assessment, resource === 'food' ? 'Food' : 'Water');
  const v = facts.vitals;
  const ratio = v[resource];
  const stored = v[`${resource}Months`];
  const name = resource === 'food' ? 'food' : 'water';
  const sources = describeSources(v, resource);
  const wells = Number(facts.structureCounts.well || 0);
  const waterHint = resource === 'water' ? `${count(wells, 'well', 'wells')} for ${facts.population}` : '';
  if (row && (row.status === STATUS_BAD || row.status === STATUS_WATCH)) {
    if (ratio !== null && ratio < facts.thresholds.sufficiency_watch) {
      out.down.push({ status: row.status, text: `${name} output ${pct(ratio)} of need`,
        evidence: [sources && `from ${sources}`, waterHint].filter(Boolean).join('; ') || 'nothing brought in' });
    } else {
      out.down.push({ status: row.status, text: `${name} store ${months(stored)}`,
        evidence: `the colony uses ${Math.round(v[`${resource}NeedPerMonth`])} a month` });
    }
    return;
  }
  if (ratio !== null && ratio >= facts.thresholds.sufficiency_watch) {
    out.up.push({ status: STATUS_GOOD, text: `${name} output ${pct(ratio)} of need`, evidence: sources ? `from ${sources}` : '' , weight: ratio });
  }
  if (stored !== null && stored >= facts.thresholds.store_watch_months * 2) {
    out.up.push({ status: STATUS_GOOD, text: `${months(stored)} of ${name} in store`, evidence: 'a cushion for bad years', weight: 1 });
  }
}

// Every force with its evidence, worst first, then what holds the colony up.
function collectForces(facts, assessment) {
  const out = { down: [], up: [] };
  const v = facts.vitals;
  supplyForces(facts, assessment, 'food', out);
  supplyForces(facts, assessment, 'water', out);

  const health = findRow(assessment, 'Health');
  if (health && health.status !== STATUS_GOOD && health.status !== STATUS_INFO) {
    if (v.hungry >= v.sick) {
      out.down.push({ status: health.status, text: `${count(v.hungry, 'dwarf', 'dwarves')} hungry or thirsty`,
        evidence: `food ${v.food === null ? '-' : pct(v.food)}, water ${v.water === null ? '-' : pct(v.water)} of need` });
    } else {
      const latrines = Number(facts.structureCounts.latrine || 0);
      const hospitals = Number(facts.structureCounts.hospital || 0);
      out.down.push({ status: health.status, text: `${count(v.sick, 'dwarf', 'dwarves')} sick`,
        evidence: `${count(latrines, 'latrine', 'latrines')}${hospitals ? `, ${count(hospitals, 'hospital', 'hospitals')}` : ''} for ${facts.population}` });
    }
  }

  const causes = Object.entries(facts.deathsByCause || {})
    .filter(([cause, n]) => CAUSE_LABELS[cause] && Number(n) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  if (v.avoidableDeaths > 0) {
    const severe = facts.population > 0 && v.avoidableDeaths / Math.max(1, facts.population + v.avoidableDeaths) >= 0.1;
    out.down.push({ status: severe ? STATUS_BAD : STATUS_WATCH,
      text: `${count(v.avoidableDeaths, 'avoidable death', 'avoidable deaths')} this cycle`,
      evidence: causes.slice(0, 3).map(([cause, n]) => `${CAUSE_LABELS[cause]} ${n}`).join(', ') });
  } else if (facts.population > 0) {
    out.up.push({ status: STATUS_GOOD, text: 'no avoidable deaths this cycle', evidence: 'every life kept', weight: 0.8 });
  }

  const trend = facts.populationTrend;
  const change = trend && trend.known ? Math.round(trend.delta) : 0;
  const population = findRow(assessment, 'Population');
  if (population && (population.status === STATUS_BAD || population.status === STATUS_WATCH)) {
    out.down.push({ status: population.status, text: `population ${change} in a year`,
      evidence: `births ${facts.births}, deaths ${facts.deaths} so far` });
  } else if (change > 0) {
    out.up.push({ status: STATUS_GOOD, text: `+${count(change, 'dwarf', 'dwarves')} in a year`,
      evidence: `births ${facts.births}, deaths ${facts.deaths} so far`, weight: 0.9 });
  }

  const housing = findRow(assessment, 'Housing');
  if (housing && (housing.status === STATUS_BAD || housing.status === STATUS_WATCH)) {
    out.down.push({ status: housing.status, text: 'not enough beds', evidence: `${facts.beds} beds for ${facts.population}` });
  }
  const safety = findRow(assessment, 'Safety');
  if (safety && safety.status === STATUS_BAD) {
    out.down.push({ status: STATUS_BAD, text: safety.value, evidence: safety.note.replace(/\.$/, '') });
  }
  const epic = facts.epic || {};
  if (!epic.activeSiege && Number(epic.activeNemeses || 0) > 0) {
    const stats = epic.stats || {};
    out.down.push({ status: STATUS_WATCH, text: `${count(Number(epic.activeNemeses), 'nemesis', 'nemeses')} at large`,
      evidence: `sieges held ${Number(stats.colonyVictories || 0)}, lost ${Number(stats.nemesisVictories || 0)}` });
  }
  const schism = findRow(assessment, 'Schism');
  if (schism && (schism.status === STATUS_BAD || schism.status === STATUS_WATCH)) {
    out.down.push({ status: schism.status, text: `schism: ${facts.schism.phase}`,
      evidence: `pressure ${pct(facts.schism.pressure)}, legitimacy ${pct(facts.schism.legitimacy)}` });
  }
  const relations = findRow(assessment, 'Relations');
  if (relations && (relations.status === STATUS_BAD || relations.status === STATUS_WATCH)) {
    out.down.push({ status: relations.status, text: 'rivalries and grudges spread',
      evidence: `feud ${pct(facts.social.conflictPressure)}, bonds ${pct(facts.social.cohesion)}` });
  }
  const morale = assessment.morale;
  if (morale && (morale.status === STATUS_BAD || morale.status === STATUS_WATCH)) {
    out.down.push({ status: STATUS_WATCH, text: `morale ${pct(facts.morale)}`, evidence: `stress ${pct(facts.stress)}` });
  }
  const workforce = findRow(assessment, 'Workforce');
  if (workforce && workforce.status === STATUS_WATCH) {
    out.down.push({ status: STATUS_WATCH, text: 'idle hands during a shortage', evidence: workforce.note.replace(/\.$/, '') });
  }
  const climate = facts.climate && facts.climate.current;
  if (climate) {
    const index = Number(climate.index || 1);
    if (index < 0.9 || climate.drought) {
      out.down.push({ status: index < 0.75 ? STATUS_BAD : STATUS_WATCH, text: climate.drought ? 'a drought year' : 'a poor year for crops',
        evidence: `climate x${index.toFixed(2)}` });
    } else if (index >= 1.1) {
      out.up.push({ status: STATUS_GOOD, text: 'a good year for crops', evidence: `climate x${index.toFixed(2)}`, weight: 0.7 });
    }
  }
  out.down.sort((a, b) => RANK[a.status] - RANK[b.status]);
  out.up.sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0));
  out.up = out.up.slice(0, MAX_HOLDS);
  return out;
}

// Words for a climate index ("a good year", "an ordinary year", "a poor year").
function climateWord(index) {
  if (index >= 1.1) return 'a good year';
  if (index >= 0.9) return 'an ordinary year';
  return 'a poor year';
}

// One-year outlook: stores under the current balance, population at the current pace, the omen.
function buildPrognosis(facts) {
  const v = facts.vitals;
  const lines = [];
  for (const resource of ['food', 'water']) {
    const net = v[`${resource}NetPerYear`];
    const store = v[`${resource}Store`];
    if (net === null) {
      lines.push({ status: STATUS_INFO, text: `${resource}: balance known after the first year` });
    } else if (net >= 0) {
      lines.push({ status: STATUS_GOOD, text: `${resource} store grows by ~${Math.round(net)} a year` });
    } else {
      const left = store / -net * 12;
      lines.push({ status: left < 12 ? STATUS_BAD : STATUS_WATCH,
        text: `${resource} store runs out in ~${months(left)}` });
    }
  }
  const trend = facts.populationTrend;
  if (trend && trend.known) {
    const next = Math.max(0, Math.round(facts.population + trend.delta));
    lines.push({ status: trend.delta < 0 ? STATUS_WATCH : STATUS_GOOD, text: `~${next} dwarves a year from now` });
  }
  const climate = facts.climate;
  if (climate && Number.isFinite(Number(climate.omen))) {
    const omen = Number(climate.omen);
    lines.push({ status: omen < 0.9 ? STATUS_WATCH : STATUS_GOOD, text: `elders foresee ${climateWord(omen)} (omen x${omen.toFixed(2)})` });
  }
  return lines;
}

// The whole diagnosis: the headline, the forces and the prognosis.
function buildDiagnosis(facts, assessment) {
  const forces = collectForces(facts, assessment);
  const worst = forces.down[0];
  const headline = worst
    ? { status: worst.status, text: worst.text }
    : { status: STATUS_GOOD, text: facts.population > 0 ? 'nothing pulls the colony down' : 'the colony has died out' };
  return { headline, down: forces.down, up: forces.up, prognosis: buildPrognosis(facts) };
}

module.exports = { buildDiagnosis, describeSources, months, pct };
