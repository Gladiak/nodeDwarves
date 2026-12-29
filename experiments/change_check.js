'use strict';
/*
Change check: the quick first exam of one change to the game (about ten minutes, no training). It never adopts a
change: it says whether whole games (DEVELOPMENT.md section 3, the complete set) are worth their hours.

  1. untouched   the game with the switch off is the reference game: the simulation fingerprint and two reference
                 games (the champion's, a hard world's) replay identical
  2. acts        on 4 worlds the change does something, and every counter the check file names moves its way in at
                 least one game (not asked of a counter marked `rare`)
  3. harm        24 worlds of set D for 15 years, led by the council and by the champion, people paired by world with
                 the reference: STOP, GO ON or NOT PROVED by the rule below

The reference games are played once and kept in `.cache/change_check/`: as long as step 1 passes, code may change and
a check plays only the variant.

Check file (JSON), written before the games; a copy goes to the run folder:
  { "name": "great_floods", "why": "one sentence",
    "set": ["disasters.floods.great.enabled=true"],
    "expect": [{ "counter": "disasters.floods.fields", "direction": "up", "rare": false }] }
  set      config paths as `--set` takes them; a council lever's path is refused (the council writes it at every decision)
  expect   a number of the solidity probe's game row by its path (`judged.realism.sown`, `summary.births`,
           `disasters.floods.fields`, ...); a value a game lacks counts as 0. None declared: only harm is judged.

Usage:
  node experiments/change_check.js <check.json> [--workers auto|n] [--new-reference]
  node experiments/change_check.js --reference [--workers auto|n]      record the reference only
  (--new-reference: the game itself has changed on purpose, its games are the reference from now on)

Measurement only: it never writes models/ or config.json.
*/

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const { loadConfig, applyConfigSets } = require('../src/config');
const { getLeverDefinitions } = require('../src/simulation/council/levers');
const { resolvePoolWorkers } = require('../scripts/tools/worker_pool');
const { checkNodeVersion, nodeMajor } = require('../scripts/ai/hardware');
const { playGames, probeOptions } = require('./solidity_probe');

const REFERENCE_VERSION = 1;
const CHAMPION = 'policy:models/policy_best.json';
// The rule, fixed with the user on 2026-12-29 before the tool's first check (DEVELOPMENT.md E341). `harm` is the cost
// bound of the realism stages; the council's years 10-15 are too noisy to judge and are only reported.
const RULE = {
  seedBase: 2800001, games: 48, stride: 2, ticks: 12000,
  // Places in the 24 worlds: two standard and two compound_crisis worlds play first.
  firstWorlds: [0, 1, 12, 13],
  // Reference games replayed by step 1, as leader and place in the 24 worlds.
  replays: [['champion', 12], ['council', 16]],
  harm: 0.05, stopAt: 0.10, expectZ: 2,
  windows: [
    { name: 'years 5-10', from: 5, to: 10, judges: ['council', 'champion'] },
    { name: 'years 10-15', from: 10, to: 15, judges: ['champion'] },
  ],
  fingerprint: ['--seeds', '101,202,303,404', '--checkpoints', '1000,4000,8000'],
};
const LEADERS = [['champion', CHAMPION], ['council', 'default']];

const mean = (list) => list.reduce((a, x) => a + x, 0) / list.length;

// Mean, standard error and count of the finite values of a list.
function stat(values) {
  const list = values.filter(Number.isFinite);
  if (!list.length) return { mean: null, se: null, n: 0 };
  const m = mean(list);
  const sd = list.length > 1 ? Math.sqrt(list.reduce((a, x) => a + (x - m) ** 2, 0) / (list.length - 1)) : Infinity;
  return { mean: m, se: sd / Math.sqrt(list.length), n: list.length };
}

// Log of the mean people over a span of years; the years after an extinction count as empty. Null when the game
// (ended by its Age) never reached the span.
function logPeople(result, from, to) {
  const rows = result.seasons.slice(from * 4, to * 4).map((season) => Number(season.pop) || 0);
  if (result.judged.stability.extinct) while (rows.length < (to - from) * 4) rows.push(0);
  return rows.length ? Math.log(Math.max(1, mean(rows))) : null;
}

// Verdict of one window from the paired log differences: `stop` when the loss passes the harm bound beyond one SE or
// its mean passes `stopAt`, `go` when the bound is excluded by one SE, else `unproved`.
function judgeWindow(differences, rule = RULE) {
  const s = stat(differences);
  if (s.n < 2) return { ...s, verdict: 'unproved' };
  const bound = Math.log(1 - rule.harm);
  const verdict = s.mean + s.se < bound || s.mean < Math.log(1 - rule.stopAt) ? 'stop' : s.mean - s.se > bound ? 'go' : 'unproved';
  return { ...s, verdict };
}

// Read a dotted path of a game row as a number; what the row lacks is 0.
function counterOf(result, dottedPath) {
  const value = String(dottedPath).split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), result);
  return value === undefined || value === null ? 0 : Number(value);
}

// Whether any game row holds a number at a dotted path.
function counterExists(results, dottedPath) {
  return results.some((result) => {
    const value = String(dottedPath).split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), result);
    return typeof value === 'number';
  });
}

const signOf = (expectation) => (expectation.direction === 'down' ? -1 : 1);

// How a declared counter moved over all pairs: the leaders' differences averaged by world, since two games of one
// world are not independent; `shown` at `expectZ` standard errors its way, `opposite` as many the other way.
function judgeExpectation(expectation, pairs, rule = RULE) {
  const byWorld = new Map();
  for (const { world, reference, variant } of pairs) {
    byWorld.set(world, [...(byWorld.get(world) || []), counterOf(variant, expectation.counter) - counterOf(reference, expectation.counter)]);
  }
  const s = stat([...byWorld.values()].map(mean));
  const z = s.mean === 0 || s.n < 2 ? 0 : s.se === 0 ? Math.sign(s.mean) * Infinity : s.mean / s.se;
  const signed = z * signOf(expectation);
  return { ...expectation, reference: mean(pairs.map((p) => counterOf(p.reference, expectation.counter))),
    variant: mean(pairs.map((p) => counterOf(p.variant, expectation.counter))), z,
    verdict: signed >= rule.expectZ ? 'shown' : signed <= -rule.expectZ ? 'opposite' : 'not shown' };
}

// Step 2 on the first games: why the change does not act, or null when it does.
function idleReason(pairs, expectations) {
  if (pairs.every(({ reference, variant }) => sameWhereKnown(reference, variant))) return 'every game is the reference game: the change does nothing here';
  for (const expectation of expectations.filter((e) => !e.rare)) {
    const moved = pairs.some(({ reference, variant }) =>
      (counterOf(variant, expectation.counter) - counterOf(reference, expectation.counter)) * signOf(expectation) > 0);
    if (!moved) return `${expectation.counter} never goes ${expectation.direction} in the first ${pairs.length} games`;
  }
  return null;
}

// Whether a fresh row equals the reference's wherever the reference has a value (a counter added to the probe since
// then is no difference in the game).
function sameWhereKnown(reference, fresh) {
  if (reference === null || typeof reference !== 'object') return Object.is(reference, fresh);
  if (fresh === null || typeof fresh !== 'object' || Array.isArray(reference) !== Array.isArray(fresh)) return false;
  if (Array.isArray(reference) && reference.length !== fresh.length) return false;
  return Object.keys(reference).every((key) => sameWhereKnown(reference[key], fresh[key]));
}

// Colonies lost: died out, or at the end a third or less of their peak.
function fallen(result) {
  return result.judged.stability.extinct || Number(result.judged.population.final) <= Number(result.judged.population.peak) / 3;
}

// The whole verdict from the pairs of every game ({ leader, world, reference, variant }).
function judge(pairs, expectations, rule = RULE) {
  const leaders = {};
  for (const [leader] of LEADERS) {
    const own = pairs.filter((pair) => pair.leader === leader);
    const windows = rule.windows.map((window) => ({ name: window.name, judged: window.judges.includes(leader),
      ...judgeWindow(own.map((pair) => {
        const a = logPeople(pair.reference, window.from, window.to);
        const b = logPeople(pair.variant, window.from, window.to);
        return a === null || b === null ? NaN : b - a;
      }), rule) }));
    const verdicts = windows.filter((window) => window.judged).map((window) => window.verdict);
    leaders[leader] = { verdict: verdicts.includes('stop') ? 'stop' : verdicts.every((v) => v === 'go') ? 'go' : 'unproved', windows,
      fallen: [own.filter((pair) => fallen(pair.reference)).length, own.filter((pair) => fallen(pair.variant)).length],
      avoidable: [own.reduce((sum, pair) => sum + Number(pair.reference.summary.avoidable_deaths || 0), 0),
        own.reduce((sum, pair) => sum + Number(pair.variant.summary.avoidable_deaths || 0), 0)] };
  }
  const expected = expectations.map((expectation) => judgeExpectation(expectation, pairs, rule));
  const { council, champion } = leaders;
  const missing = expected.filter((e) => e.verdict !== 'shown');
  let verdict = 'NOT PROVED';
  let advice = 'The harm is neither shown nor excluded: whole games are the user\'s call.';
  if (council.verdict === 'stop' && champion.verdict === 'stop') {
    verdict = 'STOP';
    advice = 'Both leaders lose people: the rule itself does harm.';
  } else if (council.verdict === 'stop') {
    verdict = 'LEADERS DISAGREE';
    advice = 'Only the council loses people: look at the council\'s rules before the change.';
  } else if (champion.verdict === 'stop') {
    verdict = 'LEADERS DISAGREE';
    advice = 'Only the champion loses people: it may not know the new rule yet; list it for the next training.';
  } else if (missing.length) {
    advice = `No clear harm, but the change is not shown to do what was declared (${missing.map((e) => `${e.counter}: ${e.verdict}`).join(', ')}).`;
  } else if (council.verdict === 'go' && champion.verdict === 'go') {
    verdict = 'GO ON';
    advice = 'No harm of the bound\'s size in the first 15 years: worth whole games, which alone see the late famines.';
  }
  return { verdict, advice, leaders, expected };
}

// Read and validate a check file against config.json.
function readCheck(file, config = loadConfig()) {
  const check = JSON.parse(fs.readFileSync(file, 'utf8'));
  const known = ['name', 'why', 'set', 'expect'];
  const strange = Object.keys(check).filter((key) => !known.includes(key));
  if (strange.length) throw new Error(`${file}: unknown key ${strange.join(', ')} (known: ${known.join(', ')})`);
  if (!/^[a-z0-9_-]+$/i.test(String(check.name || ''))) throw new Error(`${file}: "name" must be letters, digits, - or _`);
  if (!Array.isArray(check.set) || !check.set.length) throw new Error(`${file}: "set" must list at least one path=value`);
  const expect = check.expect || [];
  for (const entry of expect) {
    if (!entry.counter || !['up', 'down'].includes(entry.direction)) throw new Error(`${file}: an expectation is { "counter", "direction": "up"|"down" }`);
  }
  const before = JSON.stringify(config);
  const changed = applyConfigSets(JSON.parse(before), check.set);
  if (JSON.stringify(changed) === before) throw new Error(`${file}: "set" leaves the config as it is`);
  const levers = getLeverDefinitions(config).flatMap((lever) => lever.paths.map((leverPath) => [leverPath, lever.name]));
  for (const entry of check.set) {
    const lever = levers.find(([leverPath]) => leverPath === entry.split('=')[0]);
    if (lever) throw new Error(`${file}: ${lever[0]} is written by the council at every decision (lever ${lever[1]}): hold it with solidity_probe.js --profile`);
  }
  return { name: check.name, why: check.why || '', set: check.set, expect };
}

const sha = (...parts) => { const hash = crypto.createHash('sha256'); parts.forEach((part) => hash.update(part)); return hash.digest('hex').slice(0, 16); };
const championDigest = () => sha(fs.readFileSync(path.join(ROOT, CHAMPION.slice('policy:'.length))));

// Digest of every file a game reads: taken before and after the games, since each game loads the code as it starts.
function gameDigest() {
  const files = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.js')) files.push(full);
  });
  walk(path.join(ROOT, 'src'));
  files.push(path.join(ROOT, 'config.json'), path.join(__dirname, 'challenge_probe.js'), path.join(__dirname, 'solidity_probe.js'),
    path.join(ROOT, CHAMPION.slice('policy:'.length)));
  return sha(...files.sort().flatMap((file) => [path.relative(ROOT, file), fs.readFileSync(file)]));
}

// The simulation fingerprint of the working tree, by its own script.
function fingerprint(rule, folder) {
  const file = path.join(folder, 'fingerprint.json');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'bench', 'sim_fingerprint.js'), ...rule.fingerprint, '--save', file], { cwd: ROOT, stdio: 'ignore' });
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// The commit of the working tree and whether the game's files differ from it.
function gitState() {
  try {
    const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return { commit: git('rev-parse', '--short', 'HEAD'), dirty: git('status', '--porcelain', '--', 'src', 'config.json', 'models/policy_best.json') !== '' };
  } catch (error) { return { commit: null, dirty: null }; }
}

// Every game of the check, the champion's first (they last longer): leader, world place, task and options.
function plannedGames(rule, config, set) {
  const { buildTasks } = require('./challenge_probe');
  return LEADERS.flatMap(([leader, player]) => {
    const options = probeOptions({ horizon: '20k', ticks: rule.ticks, games: rule.games, seedBase: rule.seedBase, set, player, workers: 1 }, config);
    return buildTasks(options, config).filter((_, index) => index % rule.stride === 0)
      .map((task, world) => ({ leader, world, game: { task, options, stopAtCycle: true } }));
  });
}

// One check or one reference recording. `rule`, `cacheDir` and `runsDir` are replaced only by the contracts.
async function runCheck({ checkFile = null, newReference = false, workers = 'auto', rule = RULE, log = console.log,
  cacheDir = path.join(ROOT, '.cache', 'change_check'), runsDir = path.join(ROOT, 'experiments', 'runs') } = {}) {
  const config = loadConfig();
  const check = checkFile ? readCheck(checkFile, config) : null;
  const count = resolvePoolWorkers(workers);
  const started = Date.now();
  const clock = () => `${((Date.now() - started) / 60000).toFixed(1)} min`;
  const play = async (planned, label) => {
    let done = 0;
    const step = Math.max(1, Math.ceil(planned.length / 6));
    return playGames(planned.map((entry) => entry.game), count, () => {
      done += 1;
      if (done % step === 0 || done === planned.length) log(`[check] ${label}: ${done}/${planned.length} games, ${clock()}`);
    });
  };
  fs.mkdirSync(cacheDir, { recursive: true });
  const digest = gameDigest();
  const untouchedFiles = () => {
    if (gameDigest() !== digest) throw new Error('the game\'s files changed while the games were played: no verdict, run it again');
  };
  const referenceFile = path.join(cacheDir, 'reference.json');
  const base = plannedGames(rule, config, []);
  const print = fingerprint(rule, cacheDir);
  const ruleText = JSON.stringify(rule);
  let reference = fs.existsSync(referenceFile) ? JSON.parse(fs.readFileSync(referenceFile, 'utf8')) : null;
  const recorded = !reference || newReference || !check;
  if (recorded) {
    log(`[check] recording the reference: ${base.length} games of the game as it is now, ${count} at once`);
    const results = await play(base, 'reference');
    untouchedFiles();
    reference = { version: REFERENCE_VERSION, node: nodeMajor(), ...gitState(), recordedAt: new Date().toISOString(), digest,
      champion: championDigest(), rule: ruleText, fingerprint: print.games, results };
    fs.writeFileSync(`${referenceFile}.tmp`, JSON.stringify(reference));
    fs.renameSync(`${referenceFile}.tmp`, referenceFile);
    if (!check) { log(`[check] reference recorded in ${clock()}`); return { verdict: null, reference }; }
  }

  // The run folder, the check frozen in it before any variant game.
  const day = new Date().toLocaleDateString('sv');
  let folder = path.join(runsDir, `${day}_check_${check.name}`);
  for (let i = 2; fs.existsSync(folder); i += 1) folder = path.join(runsDir, `${day}_check_${check.name}_${i}`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'check.json'), `${JSON.stringify({ ...check, rule }, null, 2)}\n`);
  const finish = (outcome, rows = []) => {
    const { results, ...about } = reference;
    fs.writeFileSync(path.join(folder, 'report.json'), `${JSON.stringify({ check, rule, reference: about, digest, minutes: +((Date.now() - started) / 60000).toFixed(1), ...outcome })}\n`);
    if (rows.length) fs.writeFileSync(path.join(folder, 'variant.json'), `${JSON.stringify({ check, results: rows })}\n`);
    printOutcome(check, outcome, log);
    log(`[check] ${clock()}, report in ${path.relative(ROOT, folder)}`);
    return { ...outcome, folder };
  };

  // Step 1, first half: the same rule, Node, champion and fingerprint as the reference's.
  const differs = [];
  if (!recorded) {
    if (reference.version !== REFERENCE_VERSION || reference.rule !== ruleText) differs.push('the check\'s own rule or games');
    if (reference.node !== nodeMajor()) differs.push(`Node ${nodeMajor()} against ${reference.node}`);
    if (reference.champion !== championDigest()) differs.push('the champion');
    if (JSON.stringify(reference.fingerprint) !== JSON.stringify(print.games)) differs.push('the simulation fingerprint');
  }
  const changedGame = () => finish({ verdict: 'GAME CHANGED', differs,
    advice: `With the switch off this is not the reference game any more (${differs.join(', ')}; reference of commit ${reference.commit}${reference.dirty ? ' with local changes' : ''}). `
      + 'If the change should be silent when off, it is a bug; if the game was changed on purpose, run again with --new-reference.' });
  if (differs.length) return changedGame();

  // Steps 1 and 2 together: the replayed reference games beside the first worlds of the variant.
  const at = (leader, world) => base.findIndex((entry) => entry.leader === leader && entry.world === world);
  const variant = plannedGames(rule, config, check.set);
  const replays = recorded ? [] : rule.replays.map(([leader, world]) => at(leader, world));
  const first = variant.map((_, index) => index).filter((index) => rule.firstWorlds.includes(variant[index].world));
  const rest = variant.map((_, index) => index).filter((index) => !first.includes(index));
  const opening = await play([...replays.map((index) => base[index]), ...first.map((index) => variant[index])], 'steps 1 and 2');
  replays.forEach((index, i) => {
    if (!sameWhereKnown(reference.results[index], opening[i])) differs.push(`the ${base[index].leader}'s game on world ${base[index].game.task.seed}`);
  });
  untouchedFiles();
  if (differs.length) return changedGame();
  const rows = [];
  first.forEach((index, i) => { rows[index] = opening[replays.length + i]; });
  const pairsOf = (indexes) => indexes.map((index) => ({ leader: variant[index].leader, world: variant[index].world, reference: reference.results[index], variant: rows[index] }));
  const untouched = recorded ? 'the reference was recorded now: whether the code is silent with the switch off was not checked' : 'identical to the reference';
  const opened = pairsOf(first);
  const unknown = check.expect.filter((e) => !e.rare && !counterExists(opened.flatMap((p) => [p.reference, p.variant]), e.counter));
  if (unknown.length) throw new Error(`no game row holds the counter ${unknown.map((e) => e.counter).join(', ')} (its keys: ${Object.keys(opened[0].variant).join(', ')})`);
  const idle = idleReason(opened, check.expect);
  if (idle) return finish({ verdict: 'STOP', untouched, idle, advice: `The change does not act: ${idle}.` }, rows.filter(Boolean));

  // Step 3: the other worlds, then the verdict.
  (await play(rest.map((index) => variant[index]), 'step 3')).forEach((row, i) => { rows[rest[i]] = row; });
  untouchedFiles();
  return finish({ untouched, ...judge(pairsOf(variant.map((_, index) => index)), check.expect, rule) }, rows);
}

// The report on the console: the verdict, then what it rests on.
function printOutcome(check, outcome, log) {
  const share = (value) => `${value > 0 ? '+' : ''}${(100 * (Math.exp(value) - 1)).toFixed(1)}%`;
  log(`\n${check.name}: ${check.set.join(' ')}`);
  log(`  VERDICT: ${outcome.verdict}`);
  log(`  ${outcome.advice}`);
  if (outcome.untouched) log(`  switch off: ${outcome.untouched}`);
  for (const entry of outcome.expected || []) {
    log(`  ${entry.counter} ${entry.direction}: ${entry.verdict} (${entry.reference.toFixed(2)} -> ${entry.variant.toFixed(2)} a game, z ${entry.z.toFixed(1)})`);
  }
  for (const [leader, row] of Object.entries(outcome.leaders || {})) {
    log(`  led by the ${leader}: ${row.verdict}`);
    for (const window of row.windows) {
      if (window.mean === null) { log(`    people, ${window.name}: no game reached them`); continue; }
      log(`    people, ${window.name}: ${share(window.mean)} (1 SE: ${share(window.mean - window.se)} to ${share(window.mean + window.se)}, ${window.n} worlds) ${window.judged ? window.verdict : 'reported only'}`);
    }
    log(`    reported only: colonies fallen ${row.fallen.join(' -> ')}, avoidable deaths ${row.avoidable.join(' -> ')}`);
  }
}

// Parse the command line.
function parseArgs(argv) {
  const options = { checkFile: null, newReference: false, workers: 'auto' };
  let reference = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--new-reference') options.newReference = true;
    else if (argv[i] === '--reference') reference = true;
    else if (argv[i] === '--workers') { options.workers = argv[i + 1]; i += 1; }
    else if (argv[i].startsWith('--') || options.checkFile) throw new Error(`unknown argument ${argv[i]}`);
    else options.checkFile = argv[i];
  }
  if (reference === Boolean(options.checkFile)) throw new Error('give a check file, or --reference alone (see the top of experiments/change_check.js)');
  return options;
}

if (require.main === module) {
  Promise.resolve().then(() => { checkNodeVersion(); return runCheck(parseArgs(process.argv.slice(2))); })
    .catch((error) => { console.error(`[check] ${error.message}`); process.exit(1); });
}

module.exports = { RULE, counterOf, idleReason, judge, judgeExpectation, judgeWindow, logPeople, parseArgs, readCheck, runCheck, sameWhereKnown };
