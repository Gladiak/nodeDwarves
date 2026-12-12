#!/usr/bin/env node
'use strict';
/*
Offline reward screen (STRATEGY.md T5, long horizon). Measurement only: never writes models/ or config.json.

1. --record: plays every player on the 20,000-tick gate horizon of the scorecard (same seeds and
   score grid as scripts/ai/scorecard.js) through experiments/challenge_probe.js and stores, per score-grid
   step (`ai.evaluation.rewardEveryTicks`), the outcome-reward signals plus the age structure (challenge_probe `recordSignals`). One gzip
   file per player in the session folder; finished players are skipped, so recording is resumable.
2. --screen: replays candidate rewards on the recorded signals (seconds) and asks whether each
   candidate ranks players and games the way the long-horizon goal does: by default (`--goal latePop`)
   the mean population over the second half of the 20,000 ticks (0 after extinction), the scorecard's
   20k guard metric since E51; `--goal final` keeps the final population (0 after extinction); `--goal lives`
   (decided with the user 2026-11-29: every life is to be preserved) is the second-half population minus
   `--life-weight` (default 1) x the game's avoidable deaths, so a player that offsets deaths with births ranks lower;
   `--goal age` (the lode Age end, E239) ranks a game by how soon its first Age ends (an Age not ended by the recorded
   ticks ranks after every ended one, an extinction last), the primary test of the promotion gate's Age mode. It reports, per candidate, the share of same-seed game pairs where the
   reward difference and the goal difference agree in sign, Kendall tau of player means, and the paired
   reward delta of the council against every policy player. Returns are measured undiscounted and
   discounted with the recipe gamma from several start ticks (what a critic sees from mid-game states),
   plus an 8,000-tick check against population at 8,000 ticks.

Usage:
  node experiments/reward_screen.js --session experiments/runs/<session> --record
    [--players default,gov:2,random,neglect,policy:<file>,...] [--games 32] [--ticks 20000] [--workers 7]
  node experiments/reward_screen.js --session experiments/runs/<session> --screen [--starts 0,4000,8000,12000] [--gamma 0.9995]
*/
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const probe = require(path.join(__dirname, 'challenge_probe.js'));
const { horizonOptions, evaluationSettings, paired } = require(path.join(ROOT, 'scripts', 'ai', 'scorecard.js'));
const { loadConfig } = require(path.join(ROOT, 'src', 'config'));
const { getOutcomeRewardSettings, lodeGain } = require(path.join(ROOT, 'src', 'ai', 'outcome_reward'));

function parseArgs(argv) {
  const options = { session: null, record: false, screen: false, players: 'default,gov:2,random,neglect',
    games: 32, ticks: 20000, workers: 7, starts: '0,4000,8000,12000', goal: 'latePop', gamma: null, lifeWeight: 1, seedBase: null, pair: null };
  for (let i = 0; i < argv.length; i += 1) {
    // Kebab-case flags (`--life-weight`) map to their camelCase option.
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (m, c) => c.toUpperCase());
    if (key === 'record' || key === 'screen') { options[key] = true; continue; }
    if (!(key in options)) throw new Error(`Unknown option ${argv[i]}`);
    options[key] = argv[i + 1];
    i += 1;
  }
  for (const key of ['games', 'ticks', 'workers', 'lifeWeight']) options[key] = Number(options[key]);
  if (!['latePop', 'final', 'lives', 'age'].includes(options.goal)) throw new Error('--goal must be latePop, final, lives or age');
  if (!options.session || (!options.record && !options.screen)) throw new Error('--session and --record or --screen are required');
  options.session = path.resolve(options.session);
  return options;
}

// Content hash of a player (a policy file's bytes; the name for synthetic players), checked on reuse.
const playerSha = (player) => (player.startsWith('policy:')
  ? require('crypto').createHash('sha256').update(fs.readFileSync(path.resolve(player.slice(7)))).digest('hex').slice(0, 16) : player);
const slug = (player) => player.replace(/^policy:/, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(-60);

// Play each player once on the long horizon and store its per-decision signals.
async function record(options) {
  const configFile = path.join(ROOT, 'config.json');
  const config = loadConfig(configFile);
  const settings = evaluationSettings(config);
  // The scorecard's gate horizon (since E78 the 20,000-tick mix of the standard game and the hard tier, E83),
  // so candidate rewards are ranked on the games that decide promotion.
  const horizon = { ...settings.horizons.find((h) => h.name === settings.gate.horizon), ticks: options.ticks, games: options.games };
  // `--seed-base` plays another fixed set of the same horizon (e.g. the champion's re-seeded screen).
  if (options.seedBase !== null) horizon.seedBase = Number(options.seedBase);
  fs.mkdirSync(options.session, { recursive: true });
  for (const player of options.players.split(',').map((p) => p.trim()).filter(Boolean)) {
    const file = path.join(options.session, `signals_${slug(player)}.json.gz`);
    if (fs.existsSync(file)) {
      // Reuse only a recording of the same games: same plan, seeds, scenarios, ticks and game count.
      const recorded = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
      const stored = recorded.horizon;
      const same = ['plan', 'ticks', 'games', 'seedBase'].every((k) => stored[k] === horizon[k])
        && JSON.stringify(stored.scenarios || null) === JSON.stringify(horizon.scenarios || null);
      if (!same) throw new Error(`${path.basename(file)} holds other games (${stored.plan}, ${stored.ticks} ticks, ${stored.games} games): use a new --session`);
      // Recordings made before the hash was stored are trusted only for synthetic players (no weights).
      const known = recorded.playerSha !== undefined ? recorded.playerSha : (player.startsWith('policy:') ? null : player);
      if (known !== playerSha(player)) throw new Error(`${path.basename(file)} was recorded with other or unknown policy weights: use a new --session`);
      console.log(`[reward-screen] ${player}: recorded already`);
      continue;
    }
    const probeOptions = { ...horizonOptions(horizon, settings, configFile, options.workers), players: player, recordSignals: true };
    const tasks = probe.buildTasks(probeOptions, config);
    const started = Date.now();
    const episodes = await probe.runPool(tasks, probeOptions);
    episodes.sort((a, b) => a.seed - b.seed);
    const payload = { player, playerSha: playerSha(player), horizon, rewardSettings: getOutcomeRewardSettings(config), fields: episodes[0].signalFields,
      games: episodes.map((e) => ({ seed: e.seed, scenario: e.summary.scenario, final: e.summary.final_pop, extinct: e.extinctionTick,
        peak: e.summary.peak_pop, deaths: e.summary.deaths, births: e.summary.births,
        score: e.summary.outcome_score, rows: e.signals })) };
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(payload)));
    console.log(`[reward-screen] ${player}: ${episodes.length} games in ${Math.round((Date.now() - started) / 1000)}s -> ${path.basename(file)}`);
  }
}

// Candidate rewards: step(prev, cur, ctx) on named signal rows; ctx carries the outcome weights and a
// per-game memory (peak population per cycle, for recordings made before the peak was a signal).
// Candidates are defined on the outcome reward of E46 (`v1`: no drawdown, extinction 20); `recorded`
// replays each file with the weights it was recorded under and must reproduce the probe score.
const gain = (current, previous) => (current >= previous ? current - previous : current);
function baseTerms(prev, cur, w) {
  return {
    population: w.population * (cur.pop / w.populationScale),
    deaths: -w.deaths * gain(cur.avoidableDeaths, prev.avoidableDeaths),
    distress: -w.distress * cur.distressShare,
    reserves: cur.pop > 0 ? w.reserves * cur.reserve : 0,
    progress: w.depth * gain(cur.depth, prev.depth)
      + w.prestige * gain(cur.prestige, prev.prestige),
    extinction: cur.pop === 0 && prev.pop > 0 ? -w.extinction : 0,
    // E239: the lode's progress and the Ages ended (recordings made before them carry neither: 0).
    lode: w.lode ? w.lode * lodeGain(prev, cur) : 0,
    ageEnd: w.ageEnd ? w.ageEnd * Math.max(0, (cur.cycle || 0) - (prev.cycle || 0)) : 0,
  };
}
const sum = (terms) => Object.values(terms).reduce((a, b) => a + b, 0);
// One candidate from options: `extinction` replaces the extinction weight; `drawdown` k charges
// k x (running peak of the current cycle - population) / populationScale per step, so a bust after a
// boom costs; `life` counts the population term in remaining lifetime (a dwarf with its whole life
// ahead counts `life`, one at the maximum age 0), so an ageing cohort loses value before it dies;
// `sqrt` makes the population term concave, shrinking what a boom adds; `reserves` replaces the reserve weight.
// `deaths` replaces the avoidable-death weight (a death worth more than a birth's lifetime value when large).
// `lode` and `ageEnd` (E239) replace the lode-progress and Age-end weights; `population` (E249) the population weight.
function candidate({ extinction = null, drawdown = 0, life = 0, sqrt = false, reserves = null, deaths = null, fromWeights = false,
  lode = null, ageEnd = null, population = null } = {}) {
  return (prev, cur, ctx) => {
    const t = baseTerms(prev, cur, ctx.w);
    if (lode !== null) t.lode = lode * lodeGain(prev, cur);
    if (ageEnd !== null) t.ageEnd = ageEnd * Math.max(0, (cur.cycle || 0) - (prev.cycle || 0));
    if (reserves !== null) t.reserves = cur.pop > 0 ? reserves * cur.reserve : 0;
    if (deaths !== null) t.deaths = -deaths * gain(cur.avoidableDeaths, prev.avoidableDeaths);
    if (extinction !== null && t.extinction) t.extinction = -extinction;
    if (population !== null) t.population = population * (cur.pop / ctx.w.populationScale);
    if (life) t.population = ctx.w.population * life * (cur.lifeAhead / ctx.w.populationScale);
    else if (sqrt) t.population = ctx.w.population * Math.sqrt(cur.pop / ctx.w.populationScale);
    let total = sum(t);
    const k = drawdown || (fromWeights ? ctx.w.drawdown || 0 : 0);
    if (k) {
      if (cur.cycle !== ctx.memory.cycle) { ctx.memory.cycle = cur.cycle; ctx.memory.peak = 0; }
      ctx.memory.peak = Math.max(ctx.memory.peak || 0, cur.pop);
      const peak = Number.isFinite(cur.peak) ? cur.peak : ctx.memory.peak;
      if (peak > cur.pop) total -= k * (peak - cur.pop) / ctx.w.populationScale;
    }
    return total;
  };
}

const V1 = { extinction: 20, drawdown: 0 };
const CANDIDATES = {
  recorded: candidate({ fromWeights: true }),
  v1: candidate(),
  ext_200: candidate({ extinction: 200 }),
  ext_1000: candidate({ extinction: 1000 }),
  ext_2000: candidate({ extinction: 2000 }),
  ext_5000: candidate({ extinction: 5000 }),
  drawdown_0_5: candidate({ drawdown: 0.5 }),
  drawdown_1: candidate({ drawdown: 1 }),
  drawdown_2: candidate({ drawdown: 2 }),
  drawdown_0_5_ext_2000: candidate({ drawdown: 0.5, extinction: 2000 }),
  drawdown_1_ext_1000: candidate({ drawdown: 1, extinction: 1000 }),
  drawdown_1_ext_2000: candidate({ drawdown: 1, extinction: 2000 }),
  drawdown_1_ext_5000: candidate({ drawdown: 1, extinction: 5000 }),
  life_2: candidate({ life: 2 }),
  life_2_ext_1000: candidate({ life: 2, extinction: 1000 }),
  life_2_drawdown_1_ext_2000: candidate({ life: 2, drawdown: 1, extinction: 2000 }),
  drawdown_1_ext_10000: candidate({ drawdown: 1, extinction: 10000 }),
  drawdown_2_ext_2000: candidate({ drawdown: 2, extinction: 2000 }),
  drawdown_3_ext_2000: candidate({ drawdown: 3, extinction: 2000 }),
  drawdown_2_ext_5000: candidate({ drawdown: 2, extinction: 5000 }),
  drawdown_3_ext_5000: candidate({ drawdown: 3, extinction: 5000 }),
  life_2_drawdown_2_ext_5000: candidate({ life: 2, drawdown: 2, extinction: 5000 }),
  drawdown_0_5_ext_2000_res_1: candidate({ drawdown: 0.5, extinction: 2000, reserves: 1 }),
  drawdown_1_ext_2000_res_1: candidate({ drawdown: 1, extinction: 2000, reserves: 1 }),
  drawdown_1_ext_2000_res_3: candidate({ drawdown: 1, extinction: 2000, reserves: 3 }),
  sqrt: candidate({ sqrt: true }),
  sqrt_ext_1000: candidate({ sqrt: true, extinction: 1000 }),
  // Lives (2026-11-29): an avoidable death must cost more than the population term a new birth earns.
  deaths_5_dd1_ext2000: candidate({ deaths: 5, drawdown: 1, extinction: 2000 }),
  deaths_10_dd1_ext2000: candidate({ deaths: 10, drawdown: 1, extinction: 2000 }),
  // Step M1 (2026-12-02): the deaths weight that prices a life at two dwarves of late population (`lives2`).
  deaths_15_dd1_ext2000: candidate({ deaths: 15, drawdown: 1, extinction: 2000 }),
  deaths_20_dd1_ext2000: candidate({ deaths: 20, drawdown: 1, extinction: 2000 }),
  deaths_25_dd1_ext2000: candidate({ deaths: 25, drawdown: 1, extinction: 2000 }),
  deaths_30_dd1_ext2000: candidate({ deaths: 30, drawdown: 1, extinction: 2000 }),
  deaths_40_dd1_ext2000: candidate({ deaths: 40, drawdown: 1, extinction: 2000 }),
  deaths_10_life2_dd1_ext2000: candidate({ deaths: 10, life: 2, drawdown: 1, extinction: 2000 }),
  deaths_20_life2_dd1_ext2000: candidate({ deaths: 20, life: 2, drawdown: 1, extinction: 2000 }),
};
// The lode (E239): today's reward (deaths 10, drawdown 1, extinction 2000) plus the lode's progress and an Age-end bonus.
const TODAY = { deaths: 10, drawdown: 1, extinction: 2000 };
CANDIDATES.today = candidate({ ...TODAY, lode: 0, ageEnd: 0 });
for (const lode of [500, 1000, 2000, 5000, 10000, 20000, 30000, 40000, 60000]) CANDIDATES[`lode_${lode}`] = candidate({ ...TODAY, lode, ageEnd: 0 });
for (const ageEnd of [1000, 3000, 10000]) CANDIDATES[`age_${ageEnd}`] = candidate({ ...TODAY, lode: 0, ageEnd });
for (const [lode, ageEnd] of [[1000, 1000], [2000, 2000], [5000, 3000], [5000, 5000], [10000, 5000], [20000, 5000], [20000, 10000],
  [30000, 10000], [5000, 10000], [10000, 10000], [10000, 20000], [20000, 20000]]) {
  CANDIDATES[`lode_${lode}_age_${ageEnd}`] = candidate({ ...TODAY, lode, ageEnd });
}
// E249: the dwarves weighed more against the E243 lode terms (a sooner Age end bought with a smaller colony, E248).
const LODE = { ...TODAY, lode: 10000, ageEnd: 20000 };
for (const population of [1.5, 2, 3, 5]) CANDIDATES[`pop_${population}_lode_10000_age_20000`] = candidate({ ...LODE, population });
for (const drawdown of [2, 3, 5]) CANDIDATES[`dd_${drawdown}_lode_10000_age_20000`] = candidate({ ...LODE, drawdown });
CANDIDATES.pop_2_dd_2_lode_10000_age_20000 = candidate({ ...LODE, population: 2, drawdown: 2 });
// The price of a life kept (E73: an avoidable death costs about one dwarf held through the second half): deaths scale with population.
for (const population of [1.5, 2, 3]) {
  CANDIDATES[`pop_${population}_deaths_${10 * population}_lode_10000_age_20000`] = candidate({ ...LODE, population, deaths: 10 * population });
}
CANDIDATES.recorded.recorded = true;

// Per-step rewards of one game under a candidate, as [tick, reward] pairs; nothing after extinction.
function stepRewards(game, fields, reward, w) {
  const rows = game.rows.map((row) => Object.fromEntries(fields.map((f, i) => [f, row[i]])));
  const ctx = { w: reward.recorded ? w : { ...w, ...V1 }, memory: {} };
  const out = [];
  for (let i = 1; i < rows.length; i += 1) out.push([rows[i].tick, reward(rows[i - 1], rows[i], ctx)]);
  return { steps: out, rows };
}

// Discounted return from the first step at or after `start` (gamma per decision step).
function discounted(steps, start, gamma) {
  let total = 0;
  let factor = 1;
  for (const [tick, reward] of steps) {
    if (tick <= start) continue;
    total += factor * reward;
    factor *= gamma;
  }
  return total;
}

// Mean population over the second half of `ticks` on the decision grid, 0 for the steps after an
// extinction (no rows there), like the probe's mean_pop_second_half.
function latePop(rows, ticks) {
  const step = rows.length > 1 ? rows[1].tick - rows[0].tick : ticks;
  const expected = Math.max(1, Math.round((ticks / 2) / step));
  const late = rows.filter((row) => row.tick > ticks / 2 && row.tick <= ticks);
  return late.reduce((sum, row) => sum + row.pop, 0) / expected;
}

function popAt(rows, tick) {
  let pop = rows[0].pop;
  for (const row of rows) { if (row.tick > tick) break; pop = row.pop; }
  return pop;
}

function kendall(a, b) {
  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < a.length; i += 1) {
    for (let j = i + 1; j < a.length; j += 1) {
      const s = Math.sign(a[i] - a[j]) * Math.sign(b[i] - b[j]);
      if (s > 0) concordant += 1; else if (s < 0) discordant += 1;
    }
  }
  return concordant + discordant ? (concordant - discordant) / (concordant + discordant) : 0;
}

// Share of same-seed pairs of players whose reward difference has the sign of the goal difference.
function pairAgreement(values, goals) {
  let agree = 0;
  let total = 0;
  const players = Object.keys(values);
  for (let i = 0; i < players.length; i += 1) {
    for (let j = i + 1; j < players.length; j += 1) {
      const a = players[i];
      const b = players[j];
      values[a].forEach((value, g) => {
        const dg = goals[a][g] - goals[b][g];
        if (dg === 0) return;
        total += 1;
        if (Math.sign(value - values[b][g]) === Math.sign(dg)) agree += 1;
      });
    }
  }
  return total ? agree / total : 0;
}

function screen(options) {
  const config = loadConfig(path.join(ROOT, 'config.json'));
  const w = getOutcomeRewardSettings(config);
  // --gamma screens another discount than the recipe's (what a critic with that gamma would see).
  const gamma = options.gamma !== null ? Number(options.gamma) : Number(config.ai.training.recipe.gamma);
  if (!(gamma > 0 && gamma <= 1)) throw new Error('--gamma must be in (0, 1]');
  const starts = options.starts.split(',').map(Number);
  const files = fs.readdirSync(options.session).filter((f) => /^signals_.*\.json\.gz$/.test(f)).sort();
  const data = files.map((f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(options.session, f)))));
  if (data.length < 2) throw new Error('record at least two players first');
  const seeds = data[0].games.map((g) => g.seed).join(',');
  for (const d of data) if (d.games.map((g) => g.seed).join(',') !== seeds) throw new Error(`${d.player}: different games`);
  // A policy is named by its run folder, or by session/run folder when two policies share a run folder name.
  const short = data.map((d) => d.player.replace(/^policy:.*\/([^/]+)\/p\.json$/, '$1'));
  const names = data.map((d, i) => (short.filter((n) => n === short[i]).length > 1
    ? d.player.replace(/^policy:.*\/([^/]+\/[^/]+)\/p\.json$/, '$1') : short[i]));
  const ticks = data[0].horizon.ticks;
  const fieldIndex = (d, name) => d.fields.indexOf(name);
  const rowsOf = (d, g) => g.rows.map((r) => ({ tick: r[fieldIndex(d, 'tick')], pop: r[fieldIndex(d, 'pop')] }));
  const avoidableOf = (d, g) => { const i = fieldIndex(d, 'avoidableDeaths'); const last = g.rows[g.rows.length - 1]; return i >= 0 && last ? Number(last[i]) || 0 : 0; };
  // The first Age end (E239): the tick the Age counter first rises; not ended ranks after every ended game, extinct last.
  const ageEndOf = (d, g) => {
    const i = fieldIndex(d, 'cycle');
    const row = i >= 0 ? g.rows.find((r) => Number(r[i]) > 0) : null;
    if (row) return row[fieldIndex(d, 'tick')];
    return g.extinct !== null ? 3 * d.horizon.ticks : 2 * d.horizon.ticks;
  };
  const goal20 = Object.fromEntries(data.map((d, i) => [names[i], d.games.map((g) => (options.goal === 'age' ? -ageEndOf(d, g) : options.goal === 'final'
    ? (g.extinct !== null ? 0 : g.final)
    : options.goal === 'lives' ? latePop(rowsOf(d, g), d.horizon.ticks) - options.lifeWeight * avoidableOf(d, g)
      : latePop(rowsOf(d, g), d.horizon.ticks)))]));
  const goal8 = {};
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  console.log(`[reward-screen] ${data.length} players x ${data[0].games.length} games, ${ticks} ticks, gamma ${gamma} per decision, goal ${options.goal}`);
  console.log('players: ' + names.map((n) => `${n} (pop ${(goal20[n].reduce((a, b) => a + b, 0) / goal20[n].length).toFixed(0)}, `
    + `ext ${data[names.indexOf(n)].games.filter((g) => g.extinct !== null).length})`).join(', '));
  const council = names.indexOf('default');
  const report = { session: options.session, gamma, starts, goal: options.goal, players: names, candidates: {} };
  // --pair a,b (E243): the paired reward difference a - b over the same games (z), e.g. the champion against a candidate
  // the gate ranked behind it, so a reward that ranks that pair the gate's way shows a positive z.
  const pair = options.pair ? options.pair.split(',').map((n) => n.trim()) : null;
  if (pair && (pair.length !== 2 || pair.some((n) => !names.includes(n)))) throw new Error(`--pair needs two of: ${names.join(', ')}`);
  if (pair) console.log(`pair: ${pair[0]} - ${pair[1]}, Age end ${(mean(goal20[pair[0]]) - mean(goal20[pair[1]])).toFixed(0)} goal points for ${pair[0]} (with --goal age: ticks sooner)`);
  // The efficiency rule's clear verdicts (E243, with --goal age): same-seed pairs where one player ends the first Age
  // sooner and keeps no fewer dwarves over the span both lived (the gate's Age mode would rank them that way whatever
  // its thresholds); each candidate is scored on the share of them its return ranks the same way.
  const clearPairs = [];
  const tradePairs = [];
  if (options.goal === 'age') {
    const games = data.map((d) => d.games.map((g) => ({ rows: rowsOf(d, g), end: ageEndOf(d, g) })));
    const spanPop = (rows, span) => { const xs = rows.filter((r) => r.tick <= span); return xs.reduce((a, r) => a + r.pop, 0) / Math.max(1, xs.length); };
    for (let a = 0; a < data.length; a += 1) {
      for (let b = a + 1; b < data.length; b += 1) {
        data[a].games.forEach((_, g) => {
          const A = games[a][g];
          const B = games[b][g];
          if (A.end === B.end) return;
          const span = Math.min(A.end, B.end, ticks);
          const sooner = A.end < B.end ? 1 : -1;
          if (sooner === (spanPop(A.rows, span) >= spanPop(B.rows, span) ? 1 : -1)) clearPairs.push({ a: names[a], b: names[b], g, better: sooner });
          // E249: a trade-off pair, the Age sooner bought with fewer dwarves over the common span; the gate's span guard
          // refuses the sooner player, so a reward that agrees with the gate ranks the larger colony first.
          else tradePairs.push({ a: names[a], b: names[b], g, better: -sooner });
        });
      }
    }
  }
  const efficiency = {};
  const header = ['candidate', 'agree20', 'tau20', ...starts.map((s) => `agr@${s / 1000}k`), 'agree8', ...(pair ? ['pair (z)'] : []), 'council-policies (z)'];
  console.log(header.join(' | '));
  for (const [name, reward] of Object.entries(CANDIDATES)) {
    const total = {};
    const total8 = {};
    const disc = Object.fromEntries(starts.map((s) => [s, {}]));
    data.forEach((d, i) => {
      const key = names[i];
      total[key] = [];
      total8[key] = [];
      goal8[key] = [];
      for (const s of starts) disc[s][key] = [];
      for (const game of d.games) {
        const { steps, rows } = stepRewards(game, d.fields, reward, d.rewardSettings || { ...w, ...V1 });
        total[key].push(steps.reduce((a, [, r]) => a + r, 0));
        total8[key].push(steps.filter(([t]) => t <= 8000).reduce((a, [, r]) => a + r, 0));
        goal8[key].push(popAt(rows, 8000));
        for (const s of starts) disc[s][key].push(discounted(steps, s, gamma));
      }
    });
    const entry = {
      agree20: pairAgreement(total, goal20),
      tau20: kendall(names.map((n) => mean(total[n])), names.map((n) => mean(goal20[n]))),
      discountedAgreement: Object.fromEntries(starts.map((s) => [s, pairAgreement(disc[s], goal20)])),
      agree8: pairAgreement(total8, goal8),
      councilVsPolicies: {},
    };
    if (clearPairs.length) {
      const share = (values) => clearPairs.filter((p) => Math.sign(values[p.a][p.g] - values[p.b][p.g]) === p.better).length / clearPairs.length;
      entry.efficiency = { whole: share(total), ...Object.fromEntries(starts.map((st) => [st, share(disc[st])])) };
      const trade = (values) => tradePairs.filter((p) => Math.sign(values[p.a][p.g] - values[p.b][p.g]) === p.better).length / Math.max(1, tradePairs.length);
      entry.tradeOff = { whole: trade(total), ...Object.fromEntries(starts.map((st) => [st, trade(disc[st])])) };
      efficiency[name] = entry.efficiency;
    }
    if (pair) {
      const p = paired(total[pair[0]], total[pair[1]]);
      entry.pair = { mean: +(p.mean / (ticks / 10)).toFixed(4), z: +p.z.toFixed(2) };
    }
    if (council >= 0) {
      for (const n of names.filter((x) => x !== 'default' && data[names.indexOf(x)].player.startsWith('policy:'))) {
        const p = paired(total.default, total[n]);
        entry.councilVsPolicies[n] = { mean: +(p.mean / (ticks / 10)).toFixed(4), z: +p.z.toFixed(2) };
      }
    }
    if (name === 'recorded') {
      // The replay must reproduce the probe's own outcome score, or the screen measures something else.
      const worst = Math.max(...data.flatMap((d, i) => d.games.map((g, k) => Math.abs(total[names[i]][k] / ticks - g.score))));
      // The signal rows keep the lode's progress to 6 decimals (challenge_probe signalRow): a recording made with a lode
      // weight replays within that rounding (E243), a few ends of the way at most per game.
      const lodeWeight = Math.max(0, ...data.map((d) => Number((d.rewardSettings || {}).lode) || 0));
      const tolerance = 1e-9 + (lodeWeight * 4 * 5e-7) / ticks;
      if (worst > tolerance) throw new Error(`recorded replay differs from the probe outcome score by ${worst}`);
    }
    report.candidates[name] = entry;
    console.log([name.padEnd(20), entry.agree20.toFixed(3), entry.tau20.toFixed(2),
      ...starts.map((s) => entry.discountedAgreement[s].toFixed(3)), entry.agree8.toFixed(3),
      ...(pair ? [`${entry.pair.z >= 0 ? '+' : ''}${entry.pair.z}`] : []),
      Object.entries(entry.councilVsPolicies).map(([n, v]) => `${n} ${v.z >= 0 ? '+' : ''}${v.z}`).join(' ')].join(' | '));
  }
  if (clearPairs.length) {
    console.log(`efficiency rule: ${clearPairs.length} clear pairs (one player ends the Age sooner with no fewer dwarves over the common span)`);
    console.log(['candidate', 'whole', ...starts.map((st) => `@${st / 1000}k`)].join(' | '));
    for (const [name, e] of Object.entries(efficiency)) {
      console.log([name.padEnd(20), e.whole.toFixed(3), ...starts.map((st) => e[st].toFixed(3))].join(' | '));
    }
    console.log(`trade-off pairs: ${tradePairs.length} (the Age sooner with fewer dwarves over the common span; share ranking the larger colony first)`);
    console.log(['candidate', 'whole', ...starts.map((st) => `@${st / 1000}k`)].join(' | '));
    for (const [name, entry] of Object.entries(report.candidates)) {
      const e = entry.tradeOff;
      if (e) console.log([name.padEnd(20), e.whole.toFixed(3), ...starts.map((st) => e[st].toFixed(3))].join(' | '));
    }
  }
  const out = path.join(options.session, 'reward_screen.json');
  fs.writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
  console.log(`[reward-screen] wrote ${path.relative(ROOT, out)}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.record) await record(options);
  if (options.screen) screen(options);
}

if (require.main === module) main().catch((error) => { console.error(`[reward-screen] ${error.message}`); process.exit(1); });

module.exports = { CANDIDATES, stepRewards, latePop };
