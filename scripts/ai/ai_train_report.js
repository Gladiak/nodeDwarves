'use strict';

// Console report of the autonomous training loop (`npm run ai:train`): the hour budget turned into a cycle
// plan, a periodic health line (where the cycle is, whether training looks sound, time left) and one
// coloured verdict per cycle (green promoted, orange not promoted). Pure formatting and estimation helpers;
// scripts/ai/ai_train.js owns the process, the files and the full log (<session>/train.log).

const { ageShift } = require('./ai_status');

const COLORS = { green: '\x1b[32m', orange: '\x1b[38;5;208m', red: '\x1b[31m', dim: '\x1b[2m', bold: '\x1b[1m' };
const RESET = '\x1b[0m';

// Colour only on a terminal, never when NO_COLOR is set (logs and pipes stay plain text).
function colorsEnabled(stream = process.stdout, env = process.env) {
  return Boolean(stream && stream.isTTY) && !('NO_COLOR' in env);
}

// Wrap `text` in a colour when colours are on.
function paint(text, color, enabled) {
  return enabled && COLORS[color] ? `${COLORS[color]}${text}${RESET}` : text;
}

const pad = (n) => String(n).padStart(2, '0');
// Local "HH:MM" of a Date.
function clock(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Hours as "1 h 35 min" / "25 min" / "under 1 min".
function duration(hours) {
  const minutes = Math.max(0, Math.round(hours * 60));
  if (minutes === 0) return 'under 1 min';
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}

const signed = (x, digits) => `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`;

// Estimated hours of one cycle: its training episodes at the measured (or configured) pace, the
// evaluation, the weak-scenario check of a focus cycle and a snapshot bank build when none is cached.
function cycleHours(estimate, { episodes, secondsPerEpisode = null, focus = false, bank = false }) {
  const pace = secondsPerEpisode || estimate.secondsPerEpisode;
  return (episodes * pace) / 3600 + estimate.evaluationHours + (focus ? estimate.focusHours : 0) + (bank ? estimate.bankHours : 0);
}

// The cycles that fit the budget, in loop order: cycle n starts only if its estimate ends within the
// budget. `estimateFor(kind, n)` gives a cycle's estimated hours, or an object with `hours` and other facts
// kept in the plan entry; at most `maxCycles` when set.
function planCycles({ hours, firstCycle, kindOf, estimateFor, maxCycles = null }) {
  const plan = [];
  let used = 0;
  for (let n = firstCycle; maxCycles === null || plan.length < maxCycles; n += 1) {
    const kind = kindOf(n);
    const estimate = estimateFor(kind, n);
    const facts = typeof estimate === 'number' ? { hours: estimate } : estimate;
    if (used + facts.hours > hours) break;
    plan.push({ cycle: n, kind, ...facts });
    used += facts.hours;
    if (plan.length > 1000) throw new Error('planCycles: runaway plan');
  }
  return plan;
}

// Training health from the latest log window of the trainer (metrics_<phase>.jsonl record): OK while
// updates stay small, the critic fits returns (once past `evAfterEpisodes`) and colonies survive;
// WATCH with the reasons otherwise. The guardrails still stop a broken run on their own thresholds.
function trainingHealth(record, watch, evAfterEpisodes) {
  if (!record) return { level: 'ok', notes: ['no log window yet'] };
  const notes = [];
  const kl = record.approx_kl;
  const ev = record.explained_variance;
  const lost = Number(record.extinction_share || 0);
  if (Number.isFinite(kl) && kl > watch.kl) notes.push(`large policy updates (${kl.toFixed(3)} > ${watch.kl})`);
  if (Number.isFinite(ev) && record.episode >= evAfterEpisodes && ev < watch.valueFit) {
    notes.push(`critic fits returns poorly (${ev.toFixed(2)} < ${watch.valueFit})`);
  }
  if (lost > watch.colonyLoss) notes.push(`${Math.round(lost * 100)}% of training colonies lost`);
  if (notes.length) return { level: 'watch', notes };
  const parts = [];
  if (Number.isFinite(kl)) parts.push(`update size ${kl.toFixed(3)}`);
  if (Number.isFinite(ev)) parts.push(`value fit ${ev.toFixed(2)}`);
  parts.push(`colonies lost ${Math.round(lost * 100)}%`);
  return { level: 'ok', notes: parts };
}

// What the cycle is doing now, in words.
function stageText(stage) {
  switch (stage.name) {
    case 'preflight': return 'checking the training chain';
    case 'bank': return `building start snapshots (${stage.done || 0}/${stage.total || '?'} games)`;
    case 'focus': return "finding the champion's weak scenarios";
    case 'preparing': return 'preparing the run';
    case 'training': {
      const pct = stage.total ? Math.floor((100 * (stage.done || 0)) / stage.total) : 0;
      return `training ${stage.phase} ${pct}% (${stage.done || 0}/${stage.total || '?'} episodes)`;
    }
    case 'evaluation': return `judging the candidate${stage.detail ? ` (${stage.detail})` : ''}`;
    default: return stage.name;
  }
}

// One health line: time, cycle, stage, health (training only) and time left in the cycle and budget.
function healthLine({ now, cycle, planned, kind, stage, health, cycleLeft, budgetLeft }, color) {
  const parts = [`cycle ${cycle}/${Math.max(cycle, planned)} ${kind}`, stageText(stage)];
  if (health) {
    const label = health.level === 'ok' ? paint('health OK', 'green', color) : paint('health WATCH', 'orange', color);
    parts.push(`${label} (${health.notes.join(', ')})`);
  }
  const left = [];
  if (cycleLeft !== null && cycleLeft !== undefined) left.push(`cycle ~${duration(cycleLeft)} left`);
  left.push(`budget ${duration(budgetLeft)} left`);
  parts.push(left.join(', '));
  return `${paint(`[${clock(now)}]`, 'dim', color)} ${parts.join(' | ')}`;
}

// Verdict of one cycle: a coloured headline and a few plain lines (the main numbers against the
// comparator and the gate's reasons in words from ai_status's explain()).
function verdictLines({ now, record, entry, explain, championName }, color) {
  const time = paint(`[${clock(now)}]`, 'dim', color);
  const took = duration(record.hours);
  if (record.verdict === 'stopped') {
    return [`${time} ${paint('STOPPED', 'orange', color)} cycle ${record.cycle} ${record.kind} after ${took}: `
      + `safety check "${record.rule}" ended the training`, ...record.reasons.map((r) => `    ${r}`)];
  }
  const promoted = record.verdict === 'promoted';
  const head = promoted
    ? `${paint(paint('PROMOTED', 'bold', color), 'green', color)} cycle ${record.cycle} ${record.kind} in ${took}: `
      + paint(`${championName} is the new champion`, 'green', color)
    : `${paint('NOT PROMOTED', 'orange', color)} cycle ${record.cycle} ${record.kind} in ${took}: the champion stays`;
  const lines = [`${time} ${head}`];
  if (entry && entry.horizons && entry.rule) {
    const h = entry.horizons[entry.rule.horizon];
    const d = h && h.vsAgainst;
    if (d) {
      const who = entry.against === 'council' ? 'the council' : 'the champion';
      lines.push(entry.rule.mode === 'age' && d.ageEnd
        ? `    vs ${who} to the first Age end: ${ageShift(-d.ageEnd.mean)}, `
          + `${signed(d.spanPop.mean, 1)} dwarves over the common span, avoidable deaths ${signed(d.avoidable.mean, 1)} per game`
        : `    vs ${who} at ${entry.rule.horizon}: reward per tick ${signed(d.rpp.mean, 4)}, `
          + `second-half population ${signed(d.latePop.mean, 1)}, avoidable deaths ${signed(d.avoidable.mean, 1)} per game`);
    }
    explain(entry).forEach((reason) => lines.push(`    ${reason}`));
  }
  return lines;
}

// The candidate's lineage score in words (E250): its gain against the champion over the fixed and fresh games
// together, at the gate's lower bound, and whether it now leads the line.
function lineageText(lineage) {
  if (!Number.isFinite(lineage.mean)) return 'not played to the Age end';
  const lower = Math.round(lineage.lower);
  const bound = !Number.isFinite(lineage.lower) ? '' : lower >= 0 ? `, at least ${lower} sooner at 1 SE` : `, up to ${-lower} later at 1 SE`;
  const span = Number.isFinite(lineage.spanPop) ? `, ${signed(lineage.spanPop, 1)} dwarves over the common span` : '';
  return `${ageShift(-lineage.mean)}${bound}${span}`;
}

function lineageLine(lineage, change, leader, color) {
  const games = lineage.games ? ` (${lineage.games.fixed} fixed + ${lineage.games.fresh} fresh games)` : '';
  if (change && change.changed && leader.file) {
    return paint(`    NEW LEADER of the line${games}: ${lineageText(lineage)}; the next cycles continue it`, 'green', color);
  }
  if (change && change.changed) return paint('    the new champion leads the line', 'green', color);
  const why = lineage.ok ? `not above the leader (${leader.file ? leader.name : 'the champion'})` : lineage.reasons.join('; ');
  return `    line${games}: ${lineageText(lineage)}; the leader stays (${why})`;
}

// The leader chosen with --leader, scored against the champion.
function leaderLine(leader, lineage, color) {
  return paint(`    the line starts from ${leader.name}: ${lineageText(lineage)}`, 'bold', color);
}

module.exports = { colorsEnabled, paint, clock, duration, cycleHours, planCycles, trainingHealth, stageText, healthLine, verdictLines,
  lineageLine, leaderLine };
