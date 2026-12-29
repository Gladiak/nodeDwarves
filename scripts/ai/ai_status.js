#!/usr/bin/env node
'use strict';

// Plain-language training status (STRATEGY.md step A, `npm run ai:status`): the champion, the last
// preflight, every judged candidate with its verdict and the reason in words, and the progress since the
// last promotion. Read-only: it reads models/registry.jsonl (scripts/ai/ai_registry.js), the champion's
// meta and debug/ai_preflight_latest.json.
//
//   node scripts/ai/ai_status.js [--last 12] [--all] [--json] [--registry <file>]

const fs = require('fs');
const path = require('path');
const registry = require('./ai_registry');

const ROOT = path.resolve(__dirname, '..', '..');
const PREFLIGHT_FILE = path.join(ROOT, 'debug', 'ai_preflight_latest.json');
const LOOP_FILE = path.join(ROOT, 'debug', 'ai_train_latest.json');

function parseArgs(argv) {
  const options = { last: 12, all: false, json: false, file: registry.REGISTRY_FILE };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--last') options.last = Number(argv[++i]);
    else if (argv[i] === '--all') options.all = true;
    else if (argv[i] === '--json') options.json = true;
    else if (argv[i] === '--registry') options.file = path.resolve(argv[++i]);
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  if (!Number.isInteger(options.last) || options.last <= 0) throw new Error('--last needs a positive integer');
  return options;
}

const pad = (n) => String(n).padStart(2, '0');
// Local "MM-DD HH:MM" of an ISO time.
function when(iso) {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const signed = (x, digits) => `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`;
const nameOf = (e) => `${e.name}${e.checkpoint ? `@${e.checkpoint}` : ''}`;
const againstName = (e) => (e.against === 'council' ? 'council' : registry.shortName(e.against).replace(/^models\/policy_best$/, 'champion'));

// The reasons of a verdict in words.
function explain(entry) {
  if (entry.kind === 'stopped') {
    return [`training stopped by the ${entry.rule} guardrail in ${entry.phase} after ${entry.episodes} episodes: ${entry.reason}`];
  }
  if (entry.kind === 'rollback') return [`champion restored by ai:rollback (replaced ${entry.replaced})`];
  const { rule, gate, confirm } = entry;
  const primary = entry.horizons[rule.horizon];
  const screenPass = gate.screenPass === undefined ? gate.pass : gate.screenPass;
  // Pooled guards (A4): the fixed games screen only the primary gain, the guards come with the confirmation.
  const pooledRule = Boolean(rule.confirm && rule.confirm.enabled && rule.confirm.poolGuards);
  const fixed = 'on the fixed games ';
  // The way of lives (E333): passed the fixed games by fewer avoidable deaths, not by an earlier Age end.
  const lives = ageMode(rule) && Array.isArray(gate.ways) && gate.ways.length > 0 && !gate.ways.includes('speed');
  const gain = (vs, bound) => (lives ? livesText(vs) : gainText(rule, vs, bound));
  const screenLine = `${lives ? 'safer' : 'better'} at ${rule.horizon} ${fixed}(${gain(primary.vsAgainst, gate.lowerBound)})`
    + `${pooledRule ? '' : ` and not worse at ${rule.guardHorizon}`}`;
  const plain = (h) => h;
  const long = entry.longPath;
  if (gate.path === 'long' && long) {
    return [`not clearly better at ${rule.horizon}, but clearly better at ${rule.guardHorizon}: reward per tick `
      + `${signed(entry.horizons[rule.guardHorizon].vsAgainst.rpp.mean, 4)} on the fixed games (lower bound ${signed(long.lowerBound, 4)}), `
      + `${signed(long.fresh20.vsAgainst.rpp.mean, 4)} on ${long.fresh20.games} fresh games (lower bound ${signed(long.confirmLowerBound, 4)})`,
    `and not worse at ${rule.horizon} or in the other ${rule.guardHorizon} guards over all games`];
  }
  // Baseline path (E78): the first champion, level with the council over all games.
  const baseline = entry.baseline;
  if (gate.path === 'baseline' && baseline) {
    const d = baseline.primary.vsAgainst;
    // With the Age mode the first number is the Age end and the population over the common span (E238).
    const level = ageMode(rule) && d.ageEnd && d.spanPop
      ? `${ageShift(-d.ageEnd.mean)}, ${signed(d.spanPop.mean, 1)} dwarves over the common span`
      : `reward per tick ${signed(d.rpp.mean, 4)}, second-half population ${signed(d.latePop.mean, 1)}`;
    return [`not clearly better than the council at ${rule.horizon}, but not worse than the council over all ${baseline.primary.games} games `
      + `(${baseline.primary.fixed} fixed + ${baseline.primary.fresh} fresh): ${level}, `
      + `avoidable deaths ${signed(d.avoidable.mean, 1)} per game`,
    `${baseline.guard ? `and no more extinctions or avoidable deaths at ${rule.guardHorizon} over all ${baseline.guard.games} games; ` : ''}`
      + 'it becomes the base champion every later candidate must beat'];
  }
  const floorLine = entry.councilFloor && !entry.councilFloor.pass
    ? [`below the council floor at ${rule.horizon} on the fixed games (${entry.councilFloor.failed.join(', ')} worse than the council)`] : [];
  const baselineLine = baseline && !baseline.pass ? [`baseline path: ${baseline.reasons.join('; ')}`] : [];
  const longLine = long && !long.pass && long.reasons.length && long.reasons[0] !== `${rule.horizon} rpp worse beyond ${rule.guardZ} SE on the fixed games`
    ? [`long-game path: ${long.reasons.join('; ')}`] : [];
  if (!screenPass) {
    return [...testReasons(entry.horizons, rule, gate.lowerBound, gate.failedGuards, entry.skipped, plain, plain), ...livesLine(gate), ...floorLine, ...longLine, ...baselineLine];
  }
  if (!confirm) return [gate.pass ? screenLine : `${screenLine}, but not confirmed`, ...longLine, ...baselineLine];
  const fresh = confirm.horizons[rule.horizon];
  const pooled = confirm.pooled;
  const guardWhere = pooled ? `${rule.guardHorizon} over all ${pooled.games} games, fixed and fresh` : `fresh ${rule.guardHorizon}`;
  if (gate.pass) {
    return [screenLine, `confirmed on ${fresh.games} fresh games (${gain(fresh.vsAgainst, confirm.lowerBound)} at z ${rule.confirm.lcbZ}) `
      + `and not worse at ${guardWhere}`];
  }
  const horizons = pooled ? { ...confirm.horizons, [rule.guardHorizon]: pooled } : confirm.horizons;
  return [`${screenLine}, but:`, ...testReasons(horizons, rule, confirm.lowerBound, confirm.failedGuards, confirm.skipped,
    (h) => `fresh ${h}`, (h) => (h === rule.guardHorizon && pooled ? guardWhere : `fresh ${h}`)), ...livesLine(gate), ...longLine, ...baselineLine];
}

// Why the way of lives did not pass either (the gate's own reasons carry its tests).
function livesLine(gate) {
  const failed = (gate.reasons || []).filter((reason) => /^(confirm: )?lives: /.test(reason)).map((reason) => reason.replace(/^(confirm: )?lives: /, ''));
  return failed.length ? [`nor clearly safer: ${failed.join('; ')}`] : [];
}

// The gain of the way of lives in words.
function livesText(vs) {
  return `${signed(vs.avoidableRate.mean, 2)} avoidable deaths per 100 dwarf-years, ${ageShift(-vs.ageEnd.mean)}, `
    + `${signed(vs.spanPop.mean, 1)} dwarves over the common span`;
}

// True when an entry was judged by the gate's Age mode (E237); older entries carry no mode and are rpp.
const ageMode = (rule) => rule.mode === 'age';

// How much sooner (positive) or later (negative) an Age ended, in words.
function ageShift(sooner) {
  const ticks = Math.round(sooner);
  if (ticks === 0) return 'the Age ends at the same tick';
  return `the Age ends ${Math.abs(ticks)} ticks ${ticks > 0 ? 'sooner' : 'later'}`;
}

// The primary gain of a test in words: reward per tick, or with the Age mode how much sooner the Age ended.
function gainText(rule, vs, lowerBound) {
  if (ageMode(rule)) {
    return `${ageShift(-vs.ageEnd.mean)}, at least ${Math.round(lowerBound)} sooner at 1 SE, `
      + `${signed(vs.spanPop.mean, 1)} dwarves over the common span`;
  }
  return `reward per tick ${signed(vs.rpp.mean, 4)}, lower bound ${signed(lowerBound, 4)}`;
}

// Plain-language reasons of a failed test (fixed, fresh or pooled games): primary gain, then failed guards.
function testReasons(horizons, rule, lowerBound, failedGuards, skipped, primaryAt, guardAt) {
  const primary = horizons[rule.horizon];
  const guard = horizons[rule.guardHorizon];
  const reasons = [];
  const at = primaryAt(rule.horizon);
  const gat = guardAt(rule.guardHorizon);
  if (ageMode(rule)) {
    const sooner = primary.vsAgainst.ageEnd ? -primary.vsAgainst.ageEnd.mean : 0;
    if (sooner < rule.age.minImprove) reasons.push(`no clear gain at ${at} (${ageShift(sooner)}, needs ${rule.age.minImprove} sooner)`);
    else if (lowerBound <= 0) reasons.push(`gain at ${at} not certain yet (${ageShift(sooner)}, but it could still be later: lower bound ${Math.round(lowerBound)})`);
  } else {
    const delta = primary.vsAgainst.rpp.mean;
    if (delta < rule.minImprove) reasons.push(`no clear gain at ${at} (reward per tick ${signed(delta, 4)}, needs +${rule.minImprove})`);
    else if (lowerBound <= 0) reasons.push(`gain at ${at} not certain yet (${signed(delta, 4)}, but it could still be zero: lower bound ${signed(lowerBound, 4)})`);
  }
  const of = (metric) => guard && guard.vsAgainst[metric];
  const pof = (metric) => primary.vsAgainst[metric];
  const words = {
    rpp: () => `lower reward per tick at ${gat} (${signed(of('rpp').mean, 4)})`,
    latePop: () => `fewer dwarves in the second half at ${gat} (${signed(of('latePop').mean, 1)})`,
    pop: () => `fewer dwarves at the end at ${gat} (${signed(of('pop').mean, 1)})`,
    extinctions: () => `more extinctions at ${gat} (${guard.policy.extinctions} vs ${guard.against.extinctions} of ${guard.games})`,
    avoidable: () => `more avoidable deaths at ${gat} (${signed(of('avoidable').mean, 1)} per game)`,
  };
  // The Age mode's guards on the gate horizon, keyed `<horizon>:<metric>`.
  const ageWords = {
    spanPop: () => `fewer dwarves over the common span at ${at} (${signed(pof('spanPop').mean, 1)})`,
    ageMissing: () => `more Ages not ended at ${at} (${primary.policy.ageMissing} vs ${primary.against.ageMissing} of ${primary.games})`,
    extinctions: () => `more extinctions at ${at} (${primary.policy.extinctions} vs ${primary.against.extinctions} of ${primary.games})`,
  };
  for (const key of failedGuards) {
    const [where, metric] = key.includes(':') ? key.split(':') : [null, key];
    if (where !== null && where === rule.horizon && ageWords[metric] && pof(metric)) reasons.push(ageWords[metric]());
    else reasons.push(words[metric] && of(metric) ? words[metric]() : `${metric} worse at ${where || gat}`);
  }
  if (skipped.length) reasons.push(`${skipped.map(primaryAt).join(', ')} not played: the ${at} test failed first`);
  return reasons;
}

// Display order of tiers: easy to hard, then the standard game and anything else.
const TIER_ORDER = ['easy', 'medium', 'hard', 'standard'];
const tierRank = (tier) => (TIER_ORDER.includes(tier) ? TIER_ORDER.indexOf(tier) : TIER_ORDER.length);

// Per-tier reward-per-tick deltas of the games that decided an entry (fresh games when confirmed).
function tierLines(entry) {
  if (!entry.horizons) return [];
  const line = (where, tiers) => (tiers ? `by tier at ${where} (reward per tick vs ${againstName(entry)}): `
    + Object.entries(tiers).sort(([a], [b]) => tierRank(a) - tierRank(b)).map(([tier, t]) => `${tier} ${signed(t.rpp, 4)}`).join(', ') : null);
  const primary = entry.confirm && entry.confirm.horizons[entry.rule.horizon];
  return [line(primary ? `fresh ${entry.rule.horizon}` : entry.rule.horizon, primary ? primary.tiers : entry.horizons[entry.rule.horizon].tiers),
    entry.confirm && entry.confirm.pooled ? line(`${entry.rule.guardHorizon}, all games`, entry.confirm.pooled.tiers) : null].filter(Boolean);
}

// One table row of the key numbers.
function row(entry) {
  const verdict = entry.verdict.toUpperCase();
  if (entry.kind === 'stopped' || entry.kind === 'rollback') return `${when(entry.recordedAt)}  ${nameOf(entry).padEnd(24)} ${verdict.padEnd(9)}`;
  const primary = entry.horizons[entry.rule.horizon];
  // Population and extinctions from the longest horizon played (the gate horizon since E78).
  const guard = Object.values(entry.horizons).reduce((a, h) => (!a || h.ticks > a.ticks ? h : a), null);
  const rpp = primary.vsAgainst.rpp;
  // Cards before E51 have no second-half population: '-' instead.
  const late = guard && guard.vsAgainst.latePop
    ? `${String(Math.round(guard.policy.latePop)).padStart(4)} (${signed(guard.vsAgainst.latePop.mean, 0).padStart(4)})` : '        -  ';
  const long = guard ? `${late}  ${String(guard.policy.extinctions).padStart(2)}/${guard.games}` : '   not played';
  return `${when(entry.recordedAt)}  ${nameOf(entry).padEnd(24)} ${verdict.padEnd(9)} ${againstName(entry).padEnd(9)}`
    + ` ${signed(rpp.mean, 4)} (z ${signed(rpp.z, 1).padStart(4)})  ${long}`;
}

// The champion: promotion facts and its latest measured numbers.
function championSummary(entries) {
  const sha = registry.playerSha(registry.CHAMPION_FILE);
  if (!sha) return { lines: ['Champion: none yet (candidates are judged against the council)'], promotedAt: null };
  const metaFile = registry.CHAMPION_FILE.replace(/\.json$/, '.meta.json');
  const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
  const promotion = entries.find((e) => e.verdict === 'promoted' && e.policySha === sha);
  const name = promotion ? promotion.name : registry.shortName(meta.policy || 'models/policy_best.json');
  const lines = [`Champion: ${name} (promoted ${meta.promotedAt ? when(meta.promotedAt) : '?'}, judged against ${meta.against || '?'})`];
  const measured = [...entries].reverse().find((e) => e.againstSha === sha && e.horizons);
  if (measured) {
    const late = (x) => (Number.isFinite(x.latePop) ? `, ${Math.round(x.latePop)} in the second half` : '');
    const parts = Object.entries(measured.horizons).map(([h, x]) => `${h}: ${Math.round(x.against.pop)} dwarves at the end`
      + `${late(x.against)}, ${x.against.extinctions}/${x.games} extinct `
      + `(council ${Math.round(x.council.pop)}${late(x.council)}, ${x.council.extinctions}/${x.games})`);
    lines.push(`  latest measure (${when(measured.recordedAt)}, game ${measured.sources.slice(0, 8)}):`, ...parts.map((p) => `    ${p}`));
  }
  return { lines, promotedAt: (promotion && promotion.recordedAt) || meta.promotedAt || null, sha };
}

function preflightLine() {
  if (!fs.existsSync(PREFLIGHT_FILE)) return 'Preflight: never run (npm run ai:preflight)';
  const report = JSON.parse(fs.readFileSync(PREFLIGHT_FILE, 'utf8'));
  const failed = report.checks.find((c) => !c.pass);
  return `Preflight: ${report.pass ? 'PASS' : `FAIL at ${failed ? failed.name : '?'}`} (${when(report.startedAt)}, `
    + `${report.checks.map((c) => c.name).join(', ')}${report.quick ? ', quick' : ''})`;
}

// State of the latest ai:train loop (debug/ai_train_latest.json), when one ran.
function loopLines() {
  if (!fs.existsSync(LOOP_FILE)) return ['Training loop: never run (npm run ai:train)'];
  const state = JSON.parse(fs.readFileSync(LOOP_FILE, 'utf8'));
  const cycles = state.cycles || [];
  const promoted = cycles.filter((c) => c.verdict === 'promoted').length;
  const alive = state.status === 'running' && (() => { try { process.kill(state.pid, 0); return true; } catch (e) { return false; } })();
  const status = state.status === 'running' && !alive ? 'interrupted (process gone)' : state.status;
  const lines = [`Training loop: ${status}${state.stopReason ? ` (${state.stopReason})` : ''}, session ${state.session}, `
    + `started ${when(state.startedAt)}, ${cycles.length} cycles, ${promoted} promoted`];
  lines.push(`  no-progress streak ${state.stale}/${state.patience}; budget ${state.hours} h per call`
    + (state.current ? `; now: cycle ${state.current.cycle} (${state.current.kind}) since ${when(state.current.startedAt)}`
      + `${state.current.stage ? `, ${state.current.stage}` : ''}` : ''));
  if (state.logFile) lines.push(`  full log: ${state.logFile}`);
  return lines;
}

// Candidates since the champion's promotion: counts, the closest miss and the streak without a promotion.
function progressLines(entries, champion) {
  const since = entries.filter((e) => e.kind !== 'checkpoint' && (!champion.promotedAt || e.recordedAt > champion.promotedAt));
  const judged = since.filter((e) => e.kind === 'candidate' && e.againstSha === champion.sha);
  const stopped = since.filter((e) => e.kind === 'stopped');
  const passed = judged.filter((e) => e.verdict === 'pass');
  const lines = [`Since the promotion: ${judged.length} candidates judged against the champion, ${passed.length} passed, `
    + `${stopped.length} training runs stopped by a guardrail.`];
  if (judged.length) {
    const closest = judged.reduce((a, b) => (b.gate.lowerBound > a.gate.lowerBound ? b : a));
    // The primary gain of an entry in its own mode's units (bigger is better): reward per tick, or ticks sooner.
    const gain = (e) => { const vs = e.horizons[e.rule.horizon].vsAgainst; return ageMode(e.rule) ? -(vs.ageEnd ? vs.ageEnd.mean : 0) : vs.rpp.mean; };
    const best = judged.reduce((a, b) => (gain(b) > gain(a) ? b : a));
    lines.push(`  closest to promotion: ${closest.name} (lower bound ${signed(closest.gate.lowerBound, 4)}; promotion needs it above 0)`);
    lines.push(ageMode(best.rule)
      ? `  best ${best.rule.horizon} gain: ${best.name} (${ageShift(gain(best))}; needs ${best.rule.age.minImprove} sooner)`
      : `  best ${best.rule.horizon} gain: ${best.name} (reward per tick ${signed(gain(best), 4)}; needs +${best.rule.minImprove})`);
  }
  return lines;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const entries = registry.readRegistry(options.file).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
  if (options.json) { console.log(JSON.stringify(entries, null, 2)); return; }
  const champion = championSummary(entries);
  const shownFile = path.relative(ROOT, options.file).startsWith('..') ? options.file : path.relative(ROOT, options.file);
  console.log(`NodeDwarves training status (${shownFile}: ${entries.length} entries)\n`);
  champion.lines.forEach((l) => console.log(l));
  console.log(preflightLine());
  loopLines().forEach((l) => console.log(l));
  console.log('');
  const shown = options.all ? entries : entries.slice(-options.last);
  if (!shown.length) console.log('No candidate judged yet: train one with npm run ai:train:recipe and judge it with npm run ai:scorecard -- --gate.');
  else {
    if (shown.length < entries.length) console.log(`Last ${shown.length} of ${entries.length} entries (--all for every one):`);
    console.log(`${'when'.padEnd(11)}  ${'candidate'.padEnd(24)} ${'verdict'.padEnd(9)} ${'vs'.padEnd(9)} gate reward/tick   long 2nd-half extinct`);
    let previous = null;
    for (const entry of shown) {
      const version = entry.horizons ? `${entry.sources}/${entry.settings}` : null;
      if (previous && version && version !== previous) {
        console.log(`  -- game or evaluation changed (game ${entry.sources.slice(0, 8)}): rows below are not comparable with rows above --`);
      }
      if (version) previous = version;
      console.log(row(entry));
      explain(entry).forEach((reason) => console.log(`${' '.repeat(13)}- ${reason}`));
      tierLines(entry).forEach((line) => console.log(`${' '.repeat(13)}  ${line}`));
    }
  }
  console.log('');
  progressLines(entries, champion).forEach((l) => console.log(l));
  const gate = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')).ai.evaluation.gate;
  const confirmText = gate.confirm && gate.confirm.enabled
    ? `\nThen the ${gate.horizon} gain must hold on ${gate.confirm.games} fresh games that no other candidate was judged on (lower`
      + `\nbound at z ${gate.confirm.lcbZ})${gate.confirm.poolGuards
        ? `, and the ${gate.guardHorizon} guards are judged once on the fixed and ${gate.confirm.games} fresh ${gate.guardHorizon} games together`
        : `, and the ${gate.guardHorizon} guards hold again on ${gate.confirm.games} fresh games`}.`
    : '';
  const guardWhere = gate.confirm && gate.confirm.enabled && gate.confirm.poolGuards ? '' : ' on the fixed games';
  // The Age mode's two ways (E237, E333), or the reward per tick of the rpp mode.
  const { age } = gate;
  const gainRule = gate.mode === 'age'
    ? `on the ${gate.horizon} games, played to the first Age end, either the Age ends at least ${age.minImprove} ticks\nsooner with no `
      + `${age.guards.join(', ')} worse${age.lives.enabled ? `, or avoidable deaths per 100 dwarf-years are at least ${100 * age.lives.minReduction}% fewer`
        + `\nwith no ${age.lives.guards.join(', ')} worse and at least ${100 * age.lives.minPeopleShare}% of the people` : ''}; the gain's bound (z ${age.lcbZ})`
      + '\nmust be on the right side on the fixed games, and no'
    : `the gain at ${gate.horizon} is at least +${gate.minImprove} reward per tick and its lower bound`
      + `\n(z ${gate.lcbZ}) is above zero on the fixed games, and no`;
  const floorMetrics = gate.mode === 'age' ? age.councilFloor : gate.councilFloor.metrics;
  const baseMetrics = gate.mode === 'age' ? age.baseline : gate.baseline.metrics;
  console.log(`\nHow to read it: PASS = ${gainRule} ${gate.guardHorizon} guard (${gate.guards.join(', ')}) is worse`
    + `\nbeyond ${gate.guardZ} standard error(s)${guardWhere}.${confirmText}`
    + (gate.longPath && gate.longPath.enabled
      ? `\nLong-game path: a candidate not worse at ${gate.horizon} also passes when its ${gate.guardHorizon} gain is at least +${gate.longPath.minImprove}`
        + `\nwith lower bound (z ${gate.longPath.lcbZ}) above zero on the fixed games, holds on fresh games and keeps every guard over all games.` : '')
    + (gate.councilFloor && gate.councilFloor.enabled
      ? `\nCouncil floor: against a champion the candidate must also be no worse than the council at ${gate.horizon} (${floorMetrics.join(', ')},`
        + `\nz ${gate.councilFloor.z}) on the fixed games.` : '')
    + (gate.baseline && gate.baseline.enabled
      ? `\nBaseline path: while there is no champion, a candidate not worse than the council at ${gate.horizon} (${baseMetrics.join(', ')},`
        + `\nz ${gate.baseline.z}) over the fixed and fresh games, and within the ${gate.guardHorizon} guards, becomes the first champion.` : '')
    + '\nPROMOTED = a PASS copied to models/policy_best.*; STOPPED = a training run ended by a live guardrail;'
    + '\nROLLBACK = a champion restored by ai:rollback. Columns compare the candidate with its "vs" player.');
}

module.exports = { explain, row, tierLines, ageShift };

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`[ai:status] ${error.message}`);
    process.exit(1);
  }
}
