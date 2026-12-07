'use strict';
/*
Specification probe (STRATEGY.md plan X, X1 specification v1 agreed with the user on 2026-12-03): judges solidity-probe
runs against the game specification, per tier (standard; hard = every other scenario), and gives each target its gap
(0 inside the band, else the distance from it relative to the band edge), the number the X3 calibration drives to zero.

Inputs (solidity-probe outputs of the same games):
  --age <file>   games played to 40,000 ticks and stopped at the first Age end
                 (`solidity_probe.js --horizon 20k --ticks 40000 --stop-at-cycle`): S1, S2 rate and extinctions, S3, S4
  --long <file>  optional 20,000-tick games (`solidity_probe.js --horizon 20k`): the founders of a new Age (S2)

Usage:
  node experiments/spec_probe.js --age <file> [--long <file>] [--json <out>]

Measurement only: it reads probe files and never writes models/ or config.json.
*/

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
// X1 specification v1 (STRATEGY.md), fixed with the user before any calibration number; v2 (2026-12-04, E149): no
// upper population bound, the colony grows as far as its land allows, and machine cost is watched by an alarm instead;
// v3 (2026-12-05, E159): an Age has no set length, the sooner it ends the better, so the median Age end is a merit
// reported per tier (never a band) and only the share of Ages ended within 40,000 ticks stays a target; v4 (2026-12-07,
// E197): idle is the colony's slack, not a fault (taking it away delayed the Age without making the colony safer), so
// the idle share is reported per tier at its accepted level (about 0.5-0.65 of the able adults), never a target.
const SPEC = {
  ageWithinTicks: 40000,
  ageWithinShare: 6 / 8,
  avoidableRateMax: 1.0,
  hardRateRatioMax: 2,
  hardExtinctionsMax: 1,
  population: { min: 300, max: null, fromTick: 10000 },
  // Alarm, not a target: median first-Age dwarf-years per game (machine time grows with them, about 10 s per 1,000).
  costDwarfYearsAlarm: 15000,
  dropShare: 0.8,
  yearVariationMax: 0.1,
  distressMax: 0.01,
  foundersMin: 1,
};

function parseArgs(argv) {
  const options = { age: null, long: null, json: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '');
    if (!(key in options)) throw new Error(`Unknown argument: ${argv[i]}`);
    options[key] = argv[++i];
  }
  if (!options.age) throw new Error('--age is required');
  return options;
}

const mean = (values) => (values.length ? values.reduce((a, v) => a + v, 0) / values.length : null);
// Median of numbers where Infinity stands for "not within the horizon".
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
// Gap of a value from a band [min, max]: 0 inside, else the distance relative to the edge it missed.
// A value that cannot be measured (null, NaN) has no gap and never passes; Infinity (not within the horizon) misses an
// upper bound by a gap of 1. An edge of 0 (no extinction, no drop) gives the plain distance.
function bandGap(value, min, max) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  if (value === Infinity) return max !== null ? 1 : 0;
  const scale = (edge) => (Math.abs(edge) > 0 ? Math.abs(edge) : 1);
  if (min !== null && value < min) return (min - value) / scale(min);
  if (max !== null && value > max) return (value - max) / scale(max);
  return 0;
}
const tierOf = (result) => (result.scenario === 'standard' ? 'standard' : 'hard');

// Per-game values over the first Age (cycle 0 seasons) of an --age run.
function gameValues(result, seasonTicks) {
  const seasons = (result.seasons || []).filter((s) => s.cycle === 0);
  const ends = (result.judged.advance.cycleEnds || []);
  const ageEnd = ends.length ? ends[0] : Infinity;
  const late = seasons.filter((s) => s.s * seasonTicks >= SPEC.population.fromTick);
  const able = seasons.reduce((a, s) => a + s.able, 0);
  const busy = seasons.reduce((a, s) => a + s.busy, 0);
  const popSum = seasons.reduce((a, s) => a + s.pop, 0);
  const distress = popSum > 0 ? seasons.reduce((a, s) => a + s.distress * s.pop, 0) / popSum : 0;
  const stability = result.judged.stability;
  return {
    scenario: result.scenario,
    seed: result.seed,
    ageEnd,
    rate: stability.rate,
    avoidable: stability.avoidable,
    dwarfYears: stability.dwarfYears,
    extinct: stability.extinct,
    drops: stability.drops,
    variation: stability.variation,
    population: late.length ? mean(late.map((s) => s.pop)) : null,
    // Idle share of the able adults' time over the whole first Age (able-weighted, every season).
    idle: able > 0 ? (able - busy) / able : null,
    distress,
  };
}

// The founders of a new Age in a --long run: games that reached a second Age and the lowest population after it.
function foundersValues(result) {
  const rows = (result.seasons || []).filter((s) => s.cycle >= 1).slice(1);
  if (!rows.length) return null;
  return { scenario: result.scenario, seed: result.seed, lowest: Math.min(...rows.map((s) => s.pop)) };
}

function judgeTier(games, founders) {
  const ageTicks = median(games.map((g) => g.ageEnd));
  const byScenario = {};
  for (const g of games) {
    const entry = byScenario[g.scenario] || (byScenario[g.scenario] = { games: 0, within: 0 });
    entry.games += 1;
    if (g.ageEnd <= SPEC.ageWithinTicks) entry.within += 1;
  }
  const avoidable = games.reduce((a, g) => a + g.avoidable, 0);
  const dwarfYears = games.reduce((a, g) => a + g.dwarfYears, 0);
  const rate = dwarfYears > 0 ? (100 * avoidable) / dwarfYears : null;
  const pops = games.map((g) => g.population).filter((v) => v !== null);
  return {
    games: games.length,
    ageTicks,
    ageWithin: byScenario,
    rate,
    extinctions: games.filter((g) => g.extinct).length,
    founders: founders ? { games: founders.length, lowest: founders.length ? Math.min(...founders.map((f) => f.lowest)) : null,
      diedOut: founders.filter((f) => f.lowest < SPEC.foundersMin).length } : null,
    population: median(pops),
    dwarfYears: median(games.map((g) => g.dwarfYears).filter((v) => Number.isFinite(v))),
    populationRange: pops.length ? [Math.min(...pops), Math.max(...pops)] : null,
    gamesWithDrops: games.filter((g) => g.drops > 0).length,
    variation: median(games.map((g) => g.variation).filter((v) => v !== null)),
    idle: median(games.map((g) => g.idle).filter((v) => v !== null)),
    distress: mean(games.map((g) => g.distress)),
  };
}

// Targets S1-S4 for both tiers: value, band, gap and pass.
function judge(tiers) {
  const std = tiers.standard;
  const hard = tiers.hard;
  const rows = [];
  const add = (id, tier, label, value, min, max, extra = {}) => {
    const gap = bandGap(value, min, max);
    rows.push({ id, tier, label, value, min, max, gap, pass: gap === 0, ...extra });
  };
  for (const tier of ['standard', 'hard']) {
    for (const [scenario, entry] of Object.entries(tiers[tier].ageWithin)) {
      add('S1', tier, `${scenario}: share of Ages ended within ${SPEC.ageWithinTicks}`, entry.within / entry.games, SPEC.ageWithinShare, null);
    }
  }
  add('S2', 'standard', 'avoidable deaths per 100 dwarf-years', std.rate, null, SPEC.avoidableRateMax);
  add('S2', 'hard', 'avoidable rate / standard rate', std.rate > 0 ? hard.rate / std.rate : null, null, SPEC.hardRateRatioMax);
  add('S2', 'standard', 'extinctions', std.extinctions, null, 0);
  add('S2', 'hard', 'extinctions', hard.extinctions, null, SPEC.hardExtinctionsMax);
  for (const tier of ['standard', 'hard']) {
    if (tiers[tier].founders) add('S2', tier, 'new-Age founders died out', tiers[tier].founders.diedOut, null, 0);
    add('S3', tier, `median first-Age population (from tick ${SPEC.population.fromTick})`, tiers[tier].population, SPEC.population.min, SPEC.population.max);
    add('S3', tier, 'share of games with a 20% drop', tiers[tier].games ? tiers[tier].gamesWithDrops / tiers[tier].games : null, null, 0);
    add('S3', tier, 'median year-to-year variation', tiers[tier].variation, null, SPEC.yearVariationMax);
    add('S4', tier, 'hungry or thirsty share', tiers[tier].distress, null, SPEC.distressMax);
  }
  return rows;
}

function fmt(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return '-';
  if (value === Infinity) return '>40000';
  if (Math.abs(value) >= 100) return value.toFixed(0);
  return value.toFixed(3);
}

// The specification report of an --age run (and optional --long run), both parsed probe outputs.
function judgeRun(age, long = null) {
  const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
  const { resolveYearTicks } = require(path.join(ROOT, 'src', 'telemetry', 'vitals'));
  const seasonTicks = Math.round(resolveYearTicks(loadConfig()) / 4);
  const tiers = {};
  for (const tier of ['standard', 'hard']) {
    const games = age.results.filter((r) => tierOf(r) === tier).map((r) => gameValues(r, seasonTicks));
    const founders = long ? long.results.filter((r) => tierOf(r) === tier).map(foundersValues).filter(Boolean) : null;
    tiers[tier] = judgeTier(games, founders);
  }
  const rows = judge(tiers);
  // Alarms are reported, never counted in the targets or the gap.
  const alarms = ['standard', 'hard'].map((tier) => ({ tier, label: 'median first-Age dwarf-years (machine cost)',
    value: tiers[tier].dwarfYears, max: SPEC.costDwarfYearsAlarm, raised: tiers[tier].dwarfYears > SPEC.costDwarfYearsAlarm }));
  // Merits are reported, never counted in the targets or the gap: lower is better.
  const merits = ['standard', 'hard'].map((tier) => ({ tier, label: 'median first Age end (ticks, earlier is better)',
    value: tiers[tier].ageTicks }));
  // Reported values, never counted in the targets or the gap (v4: idle is slack, E197).
  const reported = ['standard', 'hard'].map((tier) => ({ tier, label: 'median idle share of able adults',
    value: tiers[tier].idle }));
  const gaps = rows.map((r) => r.gap).filter((g) => g !== null);
  return { spec: SPEC, tiers, rows, alarms, merits, reported, passed: rows.filter((r) => r.pass).length, targets: rows.length,
    totalGap: gaps.reduce((a, g) => a + g, 0) };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const age = JSON.parse(fs.readFileSync(options.age, 'utf8'));
  const long = options.long ? JSON.parse(fs.readFileSync(options.long, 'utf8')) : null;
  const report = judgeRun(age, long);
  const rows = report.rows;
  for (const row of rows) {
    const band = `${row.min === null ? '' : fmt(row.min)}..${row.max === null ? '' : fmt(row.max)}`;
    process.stdout.write(`${row.pass ? 'PASS' : 'MISS'} ${row.id} ${row.tier.padEnd(8)} ${row.label.padEnd(58)} ${fmt(row.value).padStart(8)}  [${band}]${row.pass ? '' : `  gap ${fmt(row.gap)}`}\n`);
  }
  process.stdout.write(`targets met ${report.passed}/${report.targets}, total gap ${fmt(report.totalGap)}\n`);
  for (const merit of report.merits) {
    process.stdout.write(`merit ${merit.tier.padEnd(8)} ${merit.label.padEnd(58)} ${fmt(merit.value).padStart(8)}\n`);
  }
  for (const entry of report.reported) {
    process.stdout.write(`info  ${entry.tier.padEnd(8)} ${entry.label.padEnd(58)} ${fmt(entry.value).padStart(8)}\n`);
  }
  for (const alarm of report.alarms) {
    process.stdout.write(`${alarm.raised ? 'ALARM' : 'ok   '} ${alarm.tier.padEnd(8)} ${alarm.label.padEnd(58)} ${fmt(alarm.value).padStart(8)}  [..${fmt(alarm.max)}]\n`);
  }
  if (options.json) fs.writeFileSync(options.json, `${JSON.stringify(report, null, 1)}\n`);
}

if (require.main === module) main();

module.exports = { SPEC, bandGap, gameValues, judgeTier, judge, judgeRun };
