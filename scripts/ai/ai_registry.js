#!/usr/bin/env node
'use strict';

// Candidate registry (STRATEGY.md step A, guardrail level 5): one JSON line per judged candidate in
// models/registry.jsonl, so every hour of training ends in a recorded verdict that `npm run ai:status`
// can explain. Writers: scripts/ai/scorecard.js (--gate, --promote), experiments/replicates.js (every
// replicate and checkpoint) and scripts/ai/train_recipe.js (a phase stopped by a live guardrail).
//
//   node scripts/ai/ai_registry.js --backfill [experiments/runs]   record past replicate scorecards and stops
//
// Only official evaluations are recorded: the horizons and gate of `ai.evaluation` in config.json
// (`staged`, `earlyStopZ` and `cacheDir` may differ); smoke settings and --config runs are skipped.
// The file is append-only. An entry is identified by (candidate content, comparator content, simulation
// sources, evaluation settings, checkpoint); a later line with the same key replaces the earlier one
// when read (a promotion after a passing gate, a full scorecard after a staged one). Unchanged repeats
// (a resumed replicate run re-reading the cache) are not written again.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const REGISTRY_FILE = path.join(ROOT, 'models', 'registry.jsonl');
const CHAMPION_FILE = path.join(ROOT, 'models', 'policy_best.json');
const REGISTRY_VERSION = 1;
// The gate's Age mode adds the Age end, the common-span population and the Ages not ended (E237).
const METRICS = ['pop', 'latePop', 'rpp', 'avoidable', 'avoidableRate', 'extinctions', 'ageEnd', 'spanPop', 'ageMissing'];

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const label = (file) => (path.relative(ROOT, file).startsWith('..') ? file : path.relative(ROOT, file));
const round = (x, digits) => (Number.isFinite(x) ? +x.toFixed(digits) : x);
const digits = (metric) => (metric === 'rpp' ? 5 : 2);

// Content hash of a policy file (null when it is missing), 'council' for the council.
function playerSha(file) {
  if (!file || file === 'council') return 'council';
  const resolved = path.resolve(ROOT, file);
  return fs.existsSync(resolved) ? sha(fs.readFileSync(resolved)).slice(0, 16) : null;
}

// Digest of the settings that decide which games are played and how they are judged: horizons, gate rule,
// eval-plan scenarios, council cadence, score grid and screen rotation. Left out: staging, early stop, cache folder and
// tiers (labels), which change neither the games nor the verdict.
function settingsDigest(settings) {
  return sha(JSON.stringify({ horizons: settings.horizons, gate: settings.gate, scenarios: settings.scenarios,
    councilStepTicks: settings.councilStepTicks, rewardEveryTicks: settings.rewardEveryTicks, rotateScreen: settings.rotateScreen })).slice(0, 16);
}

// Short display name: experiments/runs/2026-11-27_e54/long_r1/p.json -> e54/long_r1.
function shortName(file) {
  return String(file).replace(/^experiments\/runs\//, '').replace(/^\d{4}-\d{2}-\d{2}_/, '')
    .replace(/\/p\.json$/, '').replace(/\.json$/, '');
}

// Training facts of the run folder that holds a policy (train_recipe.js run.json), when present.
function runInfo(policyFile) {
  const file = path.join(path.dirname(path.resolve(ROOT, policyFile)), 'run.json');
  if (!fs.existsSync(file)) return null;
  const run = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { recipe: run.recipe && run.recipe.name, rep: run.rep, sets: run.sets || [], from: run.from || null,
    commit: run.commit ? run.commit.slice(0, 10) : null,
    trainingSeconds: Math.round((run.timing || []).reduce((s, t) => s + t.seconds, 0)) };
}

const pick = (stats) => (stats ? Object.fromEntries(METRICS.filter((m) => m in stats).map((m) => [m, round(stats[m], digits(m))])) : null);
// Per-tier summary of a horizon breakdown: games, reward-per-tick and population deltas, extinctions.
const tierSummary = (h) => (h && h.breakdown ? Object.fromEntries(Object.entries(h.breakdown.byTier).map(([tier, t]) => [tier, {
  games: t.games, rpp: round(t.rpp.mean, 5), rppSe: round(t.rpp.se, 5), pop: round(t.pop.mean, 1),
  extinctions: [t.policy.extinctions, t.other.extinctions] }])) : null);
const pairedSummary = (cmp) => (cmp ? Object.fromEntries(METRICS.filter((m) => cmp[m]).map((m) => [m,
  { mean: round(cmp[m].mean, digits(m)), se: round(cmp[m].se, digits(m)), z: round(cmp[m].z, 2) }])) : null);

// Confirmation games of a gated scorecard (step A4): seeds, per-horizon numbers and decision; null when not played.
function confirmSummary(card) {
  if (!card.confirm || !card.gate.confirm) return null;
  const decision = card.gate.confirm;
  return { seeds: card.confirm.seeds, skipped: card.confirm.skipped, pass: decision.pass, lowerBound: round(decision.lowerBound, 5),
    failedGuards: Object.entries(decision.guards || {}).filter(([, g]) => !g.ok).map(([m]) => m),
    horizons: Object.fromEntries(Object.entries(card.confirm.horizons).map(([name, h]) => [name, {
      ticks: h.ticks, games: h.policy.games, seedBase: h.seedBase, policy: pick(h.policy), against: pick(h.against),
      vsAgainst: pairedSummary(h.vsAgainst), tiers: tierSummary(h) }])),
    pooled: card.confirm.pooled ? { horizon: card.settings.gate.guardHorizon, ticks: card.confirm.pooled.ticks,
      games: card.confirm.pooled.policy.games, fixed: card.confirm.pooled.pooled.fixed, fresh: card.confirm.pooled.pooled.fresh,
      policy: pick(card.confirm.pooled.policy), against: pick(card.confirm.pooled.against),
      vsAgainst: pairedSummary(card.confirm.pooled.vsAgainst), tiers: tierSummary(card.confirm.pooled) } : null };
}

// Long-game path of a gated scorecard (A6): decision, bounds and the fresh/pooled numbers; null when not tried.
function longPathSummary(card) {
  if (!card.longPath) return null;
  const d = card.longPath.decision;
  const brief = (h) => (h ? { games: h.policy.games, policy: pick(h.policy), against: pick(h.against), vsAgainst: pairedSummary(h.vsAgainst),
    tiers: tierSummary(h) } : null);
  return { pass: d.pass, reasons: d.reasons, lowerBound: Number.isFinite(d.lowerBound) ? round(d.lowerBound, 5) : null,
    confirmLowerBound: Number.isFinite(d.confirmLowerBound) ? round(d.confirmLowerBound, 5) : null,
    failedGuards: Object.entries(d.guards || {}).filter(([, g]) => !g.ok).map(([m]) => m),
    fresh20: brief(card.longPath.fresh[card.settings.gate.guardHorizon]), pooled8: brief(card.longPath.pooled8),
    pooled20: brief(card.longPath.pooled20) };
}

// Baseline path of a gated scorecard (E78): decision and the pooled numbers; null when not tried.
function baselineSummary(card) {
  if (!card.baseline) return null;
  const d = card.baseline.decision;
  const brief = (h) => (h ? { games: h.policy.games, fixed: h.pooled.fixed, fresh: h.pooled.fresh, policy: pick(h.policy), against: pick(h.against),
    vsAgainst: pairedSummary(h.vsAgainst), tiers: tierSummary(h) } : null);
  return { pass: d.pass, reasons: d.reasons, stage: d.stage, seeds: card.baseline.seeds,
    failedGuards: Object.entries(d.guards || {}).filter(([, g]) => !g.ok).map(([m]) => m),
    primary: brief(card.baseline.pooledPrimary), guard: brief(card.baseline.pooledGuard) };
}

// Registry entry for a gated scorecard (card.gate set). `verdict` is 'promoted', 'pass' or 'fail'.
// `againstSha` is the comparator's content hash taken when it was judged: a promotion replaces the
// comparator file (models/policy_best.json), so promoters pass the hash they read before promoting.
function entryFromCard(card, { source, verdict = null, checkpoint = null, recordedAt = null, againstSha: judgedSha = null } = {}) {
  if (!card.gate) throw new Error('only gated scorecards are recorded');
  const policySha = playerSha(card.policy);
  const againstSha = judgedSha || playerSha(card.against || 'council');
  const settings = settingsDigest(card.settings);
  // Cards played on a known Node.js major (E89) carry it in the key; older cards keep their recorded keys.
  const parts = [policySha, againstSha, card.sources, settings, checkpoint || ''];
  const key = sha((card.node ? [...parts, `node${card.node}`] : parts).join('|')).slice(0, 16);
  const horizons = Object.fromEntries(Object.entries(card.horizons).map(([name, h]) => [name, {
    ticks: h.ticks, games: h.policy.games, policy: pick(h.policy), against: pick(h.against || (card.against === 'council' ? h.council : null)),
    council: pick(h.council), vsAgainst: pairedSummary(h.vsAgainst), seedBase: h.seedBase || null, tiers: tierSummary(h) }]));
  return {
    v: REGISTRY_VERSION, key, recordedAt: recordedAt || new Date().toISOString(), source,
    kind: checkpoint ? 'checkpoint' : 'candidate', checkpoint,
    name: shortName(card.policy), policy: card.policy, policySha, against: card.against || 'council', againstSha,
    sources: String(card.sources).slice(0, 16), node: card.node || null, settings, run: runInfo(card.policy),
    rule: { mode: card.settings.gate.mode || 'rpp', age: card.settings.gate.age || null,
      horizon: card.settings.gate.horizon, guardHorizon: card.settings.gate.guardHorizon,
      minImprove: card.settings.gate.minImprove, guards: card.settings.gate.guards, confirm: card.settings.gate.confirm || null,
      longPath: card.settings.gate.longPath || null, councilFloor: card.settings.gate.councilFloor || null,
      baseline: card.settings.gate.baseline || null, seedRound: card.settings.gate.seedRound || 0 },
    horizons, skipped: card.skipped || [],
    gate: { pass: card.gate.pass, lowerBound: round(card.gate.lowerBound, 5),
      failedGuards: Object.entries(card.gate.guards || {}).filter(([, g]) => !g.ok).map(([m]) => m), reasons: card.gate.reasons,
      screenPass: card.gate.screenPass === undefined ? card.gate.pass : card.gate.screenPass, path: card.gate.path || null,
      ways: card.gate.ways || null },
    confirm: confirmSummary(card),
    longPath: longPathSummary(card),
    councilFloor: card.councilFloor ? { pass: card.councilFloor.pass,
      failed: Object.entries(card.councilFloor.guards).filter(([, g]) => !g.ok).map(([m]) => m.split(':').pop()) } : null,
    baseline: baselineSummary(card),
    cost: card.cost || null,
    verdict: verdict || (card.gate.pass ? 'pass' : 'fail'),
  };
}

// Registry entry for a training phase stopped by a live guardrail (guardrail_<phase>.json).
function entryFromStop(runDir, stop, { source, recordedAt = null } = {}) {
  const dir = label(path.resolve(ROOT, runDir));
  return {
    v: REGISTRY_VERSION, key: sha(['stop', dir, stop.phase, stop.rule].join('|')).slice(0, 16),
    recordedAt: recordedAt || new Date().toISOString(), source, kind: 'stopped',
    name: shortName(`${dir}/p.json`), run: runInfo(path.join(dir, 'p.json')) || null, dir,
    phase: stop.phase, rule: stop.rule, reason: stop.reason, episodes: stop.episodesCompleted, verdict: 'stopped',
  };
}

// Every line of the registry, oldest first (an unreadable line is reported, not fatal).
function readLines(file = REGISTRY_FILE) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line, i) => {
    try { return [JSON.parse(line)]; } catch (error) {
      console.warn(`[registry] ${label(file)} line ${i + 1} is not JSON: skipped`);
      return [];
    }
  });
}

// Current registry: the latest line per key, in the order those latest lines were written.
function readRegistry(file = REGISTRY_FILE) {
  const latest = new Map();
  for (const entry of readLines(file)) {
    latest.delete(entry.key);
    latest.set(entry.key, entry);
  }
  return [...latest.values()];
}

// Append an entry unless the latest line with its key already says the same thing. Returns true when written.
function recordEntry(entry, file = REGISTRY_FILE) {
  const previous = readRegistry(file).find((e) => e.key === entry.key);
  const same = (e) => JSON.stringify([e.verdict, Object.keys(e.horizons || {}), Boolean(e.confirm), Boolean(e.longPath)]);
  if (previous && same(previous) === same(entry)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
  return true;
}

// Record a gated scorecard when its evaluation is official (card.official, set by scorecard()); prints why not otherwise.
function recordCard(card, options = {}) {
  const file = options.file || REGISTRY_FILE;
  if (!card.official && options.requireOfficial !== false) {
    console.log('[registry] not recorded: evaluation settings or config differ from ai.evaluation (smoke run)');
    return false;
  }
  const entry = entryFromCard(card, options);
  const written = recordEntry(entry, file);
  if (written) console.log(`[registry] ${entry.name}${entry.checkpoint ? ` @${entry.checkpoint}` : ''}: ${entry.verdict} vs ${entry.against}`);
  return written;
}

// Record a guardrail stop unless the run lives in a temporary folder (preflight micro trainings).
function recordStop(runDir, stop, options = {}) {
  if (path.resolve(runDir).startsWith(fs.realpathSync(os.tmpdir())) || path.resolve(runDir).startsWith(os.tmpdir())) return false;
  return recordEntry(entryFromStop(runDir, stop, { source: options.source || 'train_recipe' }), options.file || REGISTRY_FILE);
}

// Record past replicate scorecards (<session>/<run>/scorecard.json with a gate rule) and guardrail stops.
// Old cards are judged by their own gate settings; the champion's card is marked promoted.
function backfill(runsDir, file = REGISTRY_FILE) {
  const { gateDecision } = require('./scorecard');
  const metaFile = CHAMPION_FILE.replace(/\.json$/, '.meta.json');
  const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : null;
  const found = [];
  for (const session of fs.readdirSync(runsDir).sort()) {
    const sessionDir = path.join(runsDir, session);
    if (!fs.statSync(sessionDir).isDirectory()) continue;
    for (const run of fs.readdirSync(sessionDir).sort()) {
      const dir = path.join(sessionDir, run);
      if (!fs.statSync(dir).isDirectory()) continue;
      const cardFile = path.join(dir, 'scorecard.json');
      if (fs.existsSync(cardFile)) {
        const card = JSON.parse(fs.readFileSync(cardFile, 'utf8'));
        if (card.settings && card.settings.gate && Array.isArray(card.settings.gate.guards) && card.horizons[card.settings.gate.horizon]
          && card.horizons[card.settings.gate.horizon].vsAgainst) {
          card.gate = card.gate || gateDecision(card.horizons, card.settings.gate);
          const promoted = meta && meta.policy === card.policy && card.gate.pass && playerSha(card.policy) === playerSha(CHAMPION_FILE);
          found.push({ at: fs.statSync(cardFile).mtime, entry: entryFromCard(card, { source: 'backfill',
            verdict: promoted ? 'promoted' : null, recordedAt: (promoted ? new Date(meta.promotedAt) : fs.statSync(cardFile).mtime).toISOString() }) });
        }
      }
      for (const stopFile of fs.readdirSync(dir).filter((f) => /^guardrail_.*\.json$/.test(f))) {
        const at = fs.statSync(path.join(dir, stopFile)).mtime;
        found.push({ at, entry: entryFromStop(dir, JSON.parse(fs.readFileSync(path.join(dir, stopFile), 'utf8')),
          { source: 'backfill', recordedAt: at.toISOString() }) });
      }
    }
  }
  found.sort((a, b) => new Date(a.entry.recordedAt) - new Date(b.entry.recordedAt));
  const written = found.filter(({ entry }) => recordEntry(entry, file)).length;
  console.log(`[registry] backfill: ${found.length} entries found, ${written} written to ${label(file)}`);
  return written;
}

module.exports = { REGISTRY_FILE, CHAMPION_FILE, settingsDigest, shortName, playerSha, entryFromCard, entryFromStop,
  readRegistry, recordEntry, recordCard, recordStop, backfill };

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv[0] !== '--backfill') {
    console.error('usage: node scripts/ai/ai_registry.js --backfill [experiments/runs] [--registry <file>]');
    process.exit(1);
  }
  const at = argv.indexOf('--registry');
  const registry = at >= 0 ? path.resolve(argv[at + 1]) : REGISTRY_FILE;
  const dir = argv[1] && !argv[1].startsWith('--') ? path.resolve(argv[1]) : path.join(ROOT, 'experiments', 'runs');
  backfill(dir, registry);
}
