#!/usr/bin/env node
'use strict';

// Training recipe and policy-cadence contracts (STRATEGY.md step T, T1), included in `npm test`:
// the recipe in config.json is valid and is the only source of run-shape knobs for the v2 trainer,
// phase configs carry the episode length exactly as the recipe says, the trainer's numerics and JS
// inference agree (python/test_trainer_v2.py), a policy decides at the cadence recorded in its own file
// everywhere it is played, and ai.training holds only what the v2 stack reads (T4).

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const baseConfig = require('../../config.json');
const { beforeStruggle } = require('./before_struggle');
const { spawnSync } = require('child_process');
const { applySets, validateRecipe, buildPhaseConfig, applyRewardOverrides, withPolicyFeatures, buildTrainerArgs, bankKeyConfig, applyScenarioFocus, focusMultipliers,
  gateScenarios, writeGateBankConfig } = require('../ai/train_recipe');
const { loadPolicy, getPolicyStepTicks } = require('../../src/ai_policy');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { buildRuntime } = require('../../src/runtime');
const { horizonOptions, scorecard, evaluationSettings, gateDecision, comparison, cacheKey, confirmSeedBase, confirmHorizons, combineDecision, screenDecision, pooledHorizon, cacheConfigText, longPathDecision,
  notWorseTest, councilFloorDecision, baselineDecision, lineageDecision,
  screenSeedBase, screenHorizons, breakdown, tierOf, printScorecard, mayPromote, gameOutcome, playedHorizon } = require('../ai/scorecard');
const probe = require('../../experiments/challenge_probe');
const { createTestPolicyPayload } = require('./test_policy_fixture');
const registry = require('../ai/ai_registry');
const champion = require('../ai/ai_champion');
const loop = require('../ai/ai_train');
const report = require('../ai/ai_train_report');
const hardware = require('../ai/hardware');

const passed = [];

// Recipe copy with optional overrides.
function recipeWith(sets = []) {
  return applySets(structuredClone(baseConfig.ai.training.recipe), sets);
}

function testRecipeIsValid() {
  const recipe = validateRecipe(recipeWith());
  assert(recipe.phases.length >= 1, 'recipe has no phases');
  const lastBankTick = Math.max(...recipe.snapshotBank.ticks);
  assert(lastBankTick >= 20000, `snapshot bank must cover the long game (last tick ${lastBankTick})`);
  passed.push('recipe_valid');
}

function testRecipeRejectsMistakes() {
  assert.throws(() => applySets(recipeWith(), ['noSuchKey=1']), /unknown recipe key/);
  assert.throws(() => applySets(recipeWith(), ['phases.0.noSuchKey=1']), /unknown recipe key/);
  assert.throws(() => validateRecipe(recipeWith(['phases.0.episodeTicks=2805'])), /multiple of stepTicks/);
  for (const bad of ['phases.0.checkpoints=[964]', 'phases.0.checkpoints=[1920]', 'phases.0.checkpoints="960"',
    'guardrails.klWindows=0', 'guardrails.ratioCheckEvery=-1', 'guardrails.klAbort="high"']) {
    assert.throws(() => validateRecipe(recipeWith([bad])), /checkpoints|guardrails/, `accepted ${bad}`);
  }
  assert.throws(() => validateRecipe(recipeWith(['phases.0.snapshotProb=1.5'])), /\[0, 1\]/);
  assert.throws(() => validateRecipe(recipeWith(['gamma=1'])), /gamma/);
  assert.throws(() => applySets(recipeWith(), ['stableTermination=true']), /unknown recipe key/);
  assert.throws(() => validateRecipe(recipeWith(['policyLagBatches=-1'])), /policyLagBatches/);
  assert.throws(() => validateRecipe(recipeWith(['leverLogStdInit="wide"'])), /leverLogStdInit/);
  assert.throws(() => validateRecipe(recipeWith(['workers="fast"'])), /workers/);
  assert.throws(() => validateRecipe(recipeWith(['autoWorkers.efficiencyShare=2'])), /efficiencyShare/);
  validateRecipe(recipeWith(['leverLogStdInit=0']));
  // Snapshot window (STRATEGY.md step L, L3): off by default, set as a whole object, needs snapshot starts and
  // at least one bank tick inside it.
  assert(recipeWith().phases.every((phase) => phase.snapshotWindow === null), 'the default recipe must draw snapshots uniformly');
  validateRecipe(recipeWith(['phases.0.snapshotWindow={"fromTick":8000,"toTick":14000,"share":0.6}']));
  validateRecipe(recipeWith(['phases.1.snapshotWindow={"fromTick":8000,"toTick":14000,"share":0}']));
  for (const bad of ['phases.0.snapshotWindow={"fromTick":8000,"toTick":7000,"share":0.6}',
    'phases.0.snapshotWindow={"fromTick":8000,"toTick":14000,"share":1.5}',
    'phases.0.snapshotWindow={"fromTick":-1,"toTick":14000,"share":0.6}',
    'phases.0.snapshotWindow={"fromTick":8000,"toTick":14000,"share":0.6,"weight":2}',
    'phases.0.snapshotWindow={"fromTick":8001,"toTick":9999,"share":0.6}',
    'phases.0.snapshotWindow=[8000,14000]',
    'phases.1.snapshotWindow={"fromTick":8000,"toTick":14000,"share":0.6}']) {
    assert.throws(() => validateRecipe(recipeWith([bad])), /snapshotWindow/, `accepted ${bad}`);
  }
  // Reward overrides (STRATEGY.md step M, M2): off by default, known ai.reward keys with non-negative numbers.
  assert(recipeWith().phases.every((phase) => phase.rewardOverrides === null), 'the default recipe must train on the config reward');
  validateRecipe(recipeWith(['phases.0.rewardOverrides={"deaths":15}']));
  validateRecipe(recipeWith(['phases.1.rewardOverrides={}']));
  for (const bad of ['phases.0.rewardOverrides={"death":15}', 'phases.0.rewardOverrides={"deaths":-1}',
    'phases.0.rewardOverrides={"deaths":"15"}', 'phases.0.rewardOverrides=[15]', 'phases.0.rewardOverrides=15']) {
    assert.throws(() => validateRecipe(recipeWith([bad])), /rewardOverrides/, `accepted ${bad}`);
  }
  for (const bad of ['scenarioFocus.strength=-1', 'scenarioFocus.games=0', 'scenarioFocus.seedBase=1.5', 'scenarioFocus.ticks=0']) {
    assert.throws(() => validateRecipe(recipeWith([bad])), /scenarioFocus/, `accepted ${bad}`);
  }
  // Scenario focus (A5): off by default; multipliers scale only the named catalog weights.
  assert.equal(recipeWith().scenarioFocus.strength, 0, 'the default recipe must train on the catalog weights');
  const focused = applyScenarioFocus(baseConfig, { multipliers: { food_scarce: 2, baseline: 1 } });
  const weight = (config, name) => config.scenarios.find((e) => e.name === name).weight;
  assert.equal(weight(focused, 'food_scarce'), Math.round(weight(baseConfig, 'food_scarce') * 2 * 1e5) / 1e5);
  assert.equal(weight(focused, 'baseline'), weight(baseConfig, 'baseline'));
  assert.equal(weight(focused, 'mid_sim'), weight(baseConfig, 'mid_sim'), 'a scenario without a multiplier changed weight');
  assert.equal(applyScenarioFocus(baseConfig, null), baseConfig);
  const games = (rows) => rows.map(([scenario, rpp], i) => ({ key: `${i}:${scenario}`, rpp }));
  const focus = focusMultipliers(games([['a', 0.30], ['a', 0.30], ['b', 0.20], ['c', 0.10]]), games([['a', 0.1], ['a', 0.1], ['b', 0.1], ['c', 0.1]]), 1);
  assert.deepEqual(focus.advantage, { a: 0.2, b: 0.1, c: 0 });
  assert.deepEqual(focus.multipliers, { a: 1, b: 1, c: 2 }, 'the weakest scenario gets 1 + strength, those at or above the mean keep 1');
  assert.deepEqual(focusMultipliers(games([['a', 0.2]]), games([['a', 0.1]]), 1).multipliers, { a: 1 });
  passed.push('recipe_rejects_mistakes');
}

// A champion promoted from a checkpoint has no trainer state: continuing it starts a fresh optimizer
// instead of failing the next ai:train cycle.
function testContinueWithoutTrainerState() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-nostate-'));
  try {
    const from = path.join(directory, 'champion.json');
    fs.writeFileSync(from, JSON.stringify(createTestPolicyPayload(baseConfig, { stepTicks: 10 })));
    const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'train_recipe.js'), '--out', path.join(directory, 'run'), '--from', from,
      '--dry-run', '--set', 'phases.0.snapshotProb=0', '--set', 'phases.1.snapshotProb=0'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /no trainer state: fresh optimizer/);
    assert.ok(fs.existsSync(path.join(directory, 'run', 'p.json')) && !fs.existsSync(path.join(directory, 'run', 'p.state.pt')));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('continue_without_state');
}

function testTrainerReadsOnlyTheRunFolder() {
  const args = buildTrainerArgs({ name: 'foundation' }, { out: '/tmp/run', rep: 2 });
  assert.deepEqual(args, [path.join('python', 'trainer_v2.py'), '--run', '/tmp/run', '--phase', 'foundation', '--rep', '2']);
  // Run-shape knobs live only in the recipe: the v2 trainer must never read them from ai.training.trainer.
  const runShape = ['episodes', 'maxSteps', 'stepTicks', 'gamma', 'entropyCoef', 'entropyCoefFinal',
    'entropyRampEpisodes', 'lr', 'lrFinal', 'epochs', 'miniBatchSize', 'batchEpisodes', 'workers', 'seed'];
  const sources = ['trainer_v2.py', 'v2/env.py', 'v2/model.py', 'v2/ppo.py', 'v2/rollout.py']
    .map((file) => fs.readFileSync(path.join(__dirname, '..', '..', 'python', file), 'utf8')).join('\n');
  for (const key of runShape) {
    assert(!sources.includes(`trainer["${key}"]`) && !sources.includes(`trainer.get("${key}"`),
      `v2 trainer reads run-shape key ${key} outside the recipe`);
  }
  passed.push('trainer_reads_run_folder');
}

// The training environment's Python, or a failure that says what is wrong with it: a venv keeps a link to the Python it
// was built from and breaks when that Python is removed from the machine.
function venvPython() {
  const python = path.join(__dirname, '..', '..', '.venv', 'bin', 'python');
  const link = fs.lstatSync(python, { throwIfNoEntry: false });
  assert(link, `no training environment at ${python}: run npm run ai:bootstrap`);
  assert(fs.existsSync(python), `the training environment is broken: ${python} points to a Python that is no longer installed (see .venv/pyvenv.cfg)`);
  return python;
}

function testTrainerNumericsAndInference() {
  const python = venvPython();
  const result = spawnSync(python, [path.join(__dirname, '..', '..', 'python', 'test_trainer_v2.py')],
    { cwd: path.join(__dirname, '..', '..'), env: require('../ai/hardware').childEnv(), encoding: 'utf8' });
  assert.equal(result.status, 0, `python/test_trainer_v2.py failed:\n${result.stdout}\n${result.stderr}`);
  passed.push(result.stdout.trim().replace('[test:trainer-v2] PASS ', 'trainer_v2:'));
}

// Train/serve observation parity on the full vector (E82): the same states, saved as snapshots, through
// ai_server.js (what the trainer sees) and through in-game inference (policyForward), must give identical
// raw vectors. The Python parity check feeds both sides the JS vector, so only this check sees a feature
// computed differently by the server. One state carries provisions, the case E82 found.
function testFullObservationParity() {
  const v8 = require('v8');
  const zlib = require('zlib');
  const { loadConfig } = require('../../src/config');
  const { createInitialState } = require('../../src/state');
  const { stepState } = require('../../src/simulation');
  const { policyForward } = require('../../src/ai/policy');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-parity-'));
  const previousRandom = Math.random;
  try {
    const config = loadConfig(path.join(__dirname, '..', '..', 'config.json'));
    config.display = { ...config.display, autoSize: false, width: 120, height: 40, terrain: { ...config.display.terrain, seed: 202 } };
    const payload = createTestPolicyPayload(config);
    payload.observedResources = payload.resources.filter((id) => !id.startsWith('lever_'));
    const policyFile = path.join(directory, 'policy.json');
    fs.writeFileSync(policyFile, JSON.stringify(payload));
    const policy = loadPolicy(policyFile);
    let seed = 7;
    Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
    const state = createInitialState(config, runtime);
    const expected = [];
    const commands = [];
    const save = (name) => {
      const file = path.join(directory, `${name}.v8.gz`);
      fs.writeFileSync(file, zlib.gzipSync(v8.serialize({ version: 1, config, scenarioMeta: null, state })));
      expected.push({ name, vector: policyForward(state, config, policy).rawInput });
      commands.push(JSON.stringify({ cmd: 'reset', seed: 1, snapshot: file, transport: { mode: 'compact', resources: payload.resources,
        observedResources: payload.observedResources, featureNames: payload.featureNames, observationLayout: 'factored' } }));
    };
    for (let tick = 1; tick <= 3000; tick += 1) {
      stepState(state, config, runtime, null);
      if (tick % 500 === 0) save(`tick${tick}`);
    }
    Math.random = previousRandom;
    state.stockpile.provisions = Number(state.stockpile.food || 0) * 3 + 50;
    save('provisions');
    commands.push(JSON.stringify({ cmd: 'close' }));
    const server = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'ai_server.js'), '--config', path.join(__dirname, '..', '..', 'config.json')],
      { cwd: path.join(__dirname, '..', '..'), input: `${commands.join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 28 });
    const vectors = server.stdout.trim().split('\n').map((line) => JSON.parse(line)).filter((response) => response.obsVector);
    assert.equal(vectors.length, expected.length, `ai_server answered ${vectors.length} of ${expected.length} resets: ${server.stderr}`);
    expected.forEach(({ name, vector }, index) => {
      const served = vectors[index].obsVector;
      assert.equal(served.length, vector.length, `${name}: vector sizes differ`);
      served.forEach((value, k) => assert.ok(Math.abs(value - vector[k]) < 1e-12,
        `${name}: observation ${k} is ${value} in training and ${vector[k]} in play`));
    });
  } finally {
    Math.random = previousRandom;
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('full_observation_parity');
}

// One avoidable-death definition (E82): the gate's per-game count equals the reward's, hunt and disease included.
function testAvoidableDeathDefinition() {
  const { gameOutcome } = require('../ai/scorecard');
  const { computeOutcomeSignals } = require('../../src/ai/outcome_reward');
  const deaths = { starvation: 1, raid: 2, disease: 3, hunt: 2, oldAge: 7, childbirth: 1 };
  const reward = computeOutcomeSignals({ dwarves: [], deathsByCause: deaths, stockpile: {} }, baseConfig).avoidableDeaths;
  const gate = gameOutcome({ seed: 1, scenario: 'standard', final_pop: 0, mean_pop_second_half: 0, extinction_tick: null, deaths, outcome_score: 0 }).avoidable;
  assert.equal(reward, 8, 'the reward must count hunt and disease deaths as avoidable');
  assert.equal(gate, reward, 'the scorecard counts avoidable deaths differently from the reward');
  const lived = gameOutcome({ seed: 1, scenario: 'standard', final_pop: 50, mean_pop_second_half: 60, mean_pop: 40,
    extinction_tick: null, deaths, outcome_score: 0 }, 25);
  assert.deepEqual([lived.dwarfYears, lived.avoidable], [1000, 8], 'dwarf-years are the whole-game mean population times the years');
  const probeSource = fs.readFileSync(path.join(__dirname, '..', '..', 'experiments', 'challenge_probe.js'), 'utf8');
  assert.ok(/AVOIDABLE_CAUSES\.reduce/.test(probeSource), 'the probe summary must use the reward\'s avoidable causes');
  passed.push('avoidable_definition');
}

// Snapshot futures (E82): resetting from one snapshot with the same episode seed replays the same future,
// another seed gives another future (the saved random-stream seed is drawn from the episode seed).
function testSnapshotFutures() {
  const v8 = require('v8');
  const zlib = require('zlib');
  const { loadConfig } = require('../../src/config');
  const { createInitialState } = require('../../src/state');
  const { stepState } = require('../../src/simulation');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-futures-'));
  const previousRandom = Math.random;
  try {
    const config = loadConfig(path.join(__dirname, '..', '..', 'config.json'));
    config.display = { ...config.display, autoSize: false, width: 120, height: 40, terrain: { ...config.display.terrain, seed: 303 } };
    let seed = 11;
    Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
    const state = createInitialState(config, runtime);
    for (let tick = 0; tick < 1500; tick += 1) stepState(state, config, runtime, null);
    Math.random = previousRandom;
    const snapshot = path.join(directory, 'start.v8.gz');
    fs.writeFileSync(snapshot, zlib.gzipSync(v8.serialize({ version: 1, config, scenarioMeta: null, state })));
    const payload = createTestPolicyPayload(config);
    const transport = { mode: 'compact', resources: payload.resources, featureNames: payload.featureNames, observationLayout: 'factored',
      observedResources: payload.resources.filter((id) => !id.startsWith('lever_')) };
    const commands = [];
    const ends = [];
    for (const [index, episodeSeed] of [[0, 500001], [1, 500001], [2, 500002]]) {
      const end = path.join(directory, `end${index}.v8.gz`);
      ends.push(end);
      commands.push(JSON.stringify({ cmd: 'reset', seed: episodeSeed, snapshot, transport }));
      commands.push(JSON.stringify({ cmd: 'step', actionValues: payload.resources.map(() => 0), ticks: 400 }));
      commands.push(JSON.stringify({ cmd: 'save_snapshot', path: end }));
    }
    commands.push(JSON.stringify({ cmd: 'close' }));
    const server = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'ai_server.js'), '--config', path.join(__dirname, '..', '..', 'config.json')],
      { cwd: path.join(__dirname, '..', '..'), input: `${commands.join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 28 });
    assert.ok(ends.every((file) => fs.existsSync(file)), `ai_server did not save the three futures: ${server.stderr}`);
    // Structural comparison: v8 byte streams follow property insertion order, which may differ for equal states.
    const [a, b, c] = ends.map((file) => v8.deserialize(zlib.gunzipSync(fs.readFileSync(file))).state);
    assert.deepStrictEqual(a, b, 'the same episode seed must replay the same future from a snapshot');
    assert.notDeepStrictEqual(a.dwarves, c.dwarves, 'two episode seeds from one snapshot gave the same future');
    // Reward weights on a snapshot start are the server's (the run's phase config, step M), not the snapshot's.
    const rewardOf = (configFile) => {
      const run = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'ai_server.js'), '--config', configFile], { cwd: path.join(__dirname, '..', '..'),
        input: `${[commands[0], commands[1], JSON.stringify({ cmd: 'close' })].join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 28 });
      const step = run.stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line)).filter((r) => 'reward' in r)[1];
      assert.ok(step, `no step response after the reset: ${run.stderr}`);
      return step.reward;
    };
    const heavier = path.join(directory, 'heavier.json');
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config.json'), 'utf8'));
    raw.ai.reward.population *= 3;
    fs.writeFileSync(heavier, JSON.stringify(raw));
    const base = rewardOf(path.join(__dirname, '..', '..', 'config.json'));
    assert.equal(rewardOf(path.join(__dirname, '..', '..', 'config.json')), base, 'a snapshot start must replay its reward');
    assert.notEqual(rewardOf(heavier), base, 'a snapshot start ignored the server reward weights');
  } finally {
    Math.random = previousRandom;
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('snapshot_futures');
}

// Score grid (E83): the scorecard sums the outcome score every `rewardEveryTicks` for every player, so a
// player deciding every 5 ticks is scored on the same 10-tick grid as one deciding every 10.
async function testScoreGrid() {
  const settings = evaluationSettings(baseConfig);
  const options = horizonOptions(settings.horizons[0], settings, path.join(__dirname, '..', '..', 'config.json'), 1);
  assert.equal(options.rewardEvery, settings.rewardEveryTicks, 'the scorecard must pass its score grid to the probe');
  const run = { plan: 'standard', seeds: '101', players: 'default', ticks: 100, sampleEvery: 50, workers: 1, stepTicks: 5,
    rewardEvery: 10, recordSignals: true, quiet: true, config: null, set: [] };
  for (const player of ['council', 'const:', 'gov:x', 'policy:', '']) {
    assert.throws(() => probe.buildTasks({ ...run, players: player }, baseConfig), /unknown player|no player/, `player "${player}" must be refused`);
  }
  assert.equal(probe.buildTasks({ ...run, players: 'default,const:0,gov:2,held_levers,policy:x.json' }, baseConfig).length, 5);
  assert.deepEqual(await probe.runPool([], run), [], 'an empty list of games must end');
  const [episode] = await probe.runPool(probe.buildTasks(run, baseConfig), run);
  assert.equal(episode.signals.length, 1 + 100 / 10, 'the score must be summed on the 10-tick grid, not per 5-tick decision');
  passed.push('score_grid');
}

// Gate bank (E83): the snapshot bank plays the gate horizon's games (its scenario list, full difficulty,
// endgame on), while fresh training starts keep the endgame off.
function testGateBank() {
  const recipe = recipeWith();
  assert.equal(recipe.snapshotBank.plan, 'gate', 'the default bank follows the gate');
  assert.throws(() => validateRecipe(recipeWith(['snapshotBank.plan="x"'])), /snapshotBank.plan/);
  const evaluation = baseConfig.ai.evaluation;
  const horizon = evaluation.horizons.find((entry) => entry.name === evaluation.gate.horizon);
  assert.deepEqual(gateScenarios(baseConfig), horizon.plan === 'mixed' ? horizon.scenarios : ['standard']);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-gatebank-'));
  try {
    const phase = recipe.phases[0];
    const phaseConfig = buildPhaseConfig(baseConfig, recipe, phase);
    const { payload } = writeGateBankConfig(phaseConfig, phase, directory);
    assert.equal(payload.endgame.enabled, true);
    assert.equal(payload.ai.training.configOverrides.endgame.enabled, true);
    assert.equal(payload.ai.training.evalOverrides.endgame.enabled, true);
    assert.equal(payload.ai.maxTicks, phase.episodeTicks);
    assert.equal(phaseConfig.ai.training.configOverrides.endgame.enabled, false, 'fresh training starts keep the endgame off');
    // Standard bank games share the scorecard's standard-game size.
    assert.deepEqual(probe.standardSize(baseConfig), baseConfig.ai.evaluation.standardSize);
    // A bank given by hand must be this run's bank (E83): a folder with a matching episode length but another key is refused.
    const zlib = require('zlib');
    const v8 = require('v8');
    const stale = path.join(directory, 'stalebank');
    fs.mkdirSync(stale);
    fs.writeFileSync(path.join(stale, 'snap_g000_t2000.v8.gz'), zlib.gzipSync(v8.serialize({ version: 1, config: phaseConfig, state: {} })));
    const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'train_recipe.js'), '--out', path.join(directory, 'run'), '--dry-run', '--bank', stale],
      { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8' });
    assert.notEqual(run.status, 0, 'a stale --bank was accepted');
    assert.match(run.stderr + run.stdout, /is not the bank of this run/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('gate_bank');
}

// Endgame cycle transitions (E83): the state restarts at tick 0 and its death counters at zero, but the
// server still ends the episode after its tick limit counted in played ticks, and the deaths term keeps the
// ended cycle's deaths after the previous step.
function testCycleTransition() {
  const v8 = require('v8');
  const zlib = require('zlib');
  const { loadConfig } = require('../../src/config');
  const { createInitialState } = require('../../src/state');
  const { stepState } = require('../../src/simulation');
  const { computeOutcomeReward, rebaseForEndedCycles } = require('../../src/ai/outcome_reward');
  // Reward arithmetic: 10 deaths seen at the previous step, the cycle ended at 13, the new one has 2: 5 deaths.
  const signals = { population: 30, avoidableDeaths: 10, distressShare: 0, reserve: 1, depth: 0, prestige: 0, peak: 30 };
  const deathsTerm = (previous) => computeOutcomeReward(previous, { ...signals, avoidableDeaths: 2 }, baseConfig).terms.deaths;
  assert.equal(deathsTerm(rebaseForEndedCycles(signals, 13)), -baseConfig.ai.reward.deaths * 5, 'deaths lost at a cycle transition');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-cycle-'));
  const previousRandom = Math.random;
  try {
    const config = loadConfig(path.join(__dirname, '..', '..', 'config.json'));
    config.display = { ...config.display, autoSize: false, width: 120, height: 40, terrain: { ...config.display.terrain, seed: 404 } };
    config.endgame.enabled = true;
    config.ai.maxTicks = 50;
    config.endgame.minTicksAfterArtifacts = 5;
    config.endgame.trigger = 'artifacts';
    let seed = 5;
    Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const runtime = buildRuntime(config.display, { columns: 120, rows: 40 });
    const state = createInitialState(config, runtime);
    for (let tick = 0; tick < 600; tick += 1) stepState(state, config, runtime, null);
    Math.random = previousRandom;
    // Every artifact found long enough ago: the cycle closes within the first ticks of the episode.
    state.ruins.artifactsFound = Object.fromEntries(Object.keys(config.ruins.artifacts.pool).map((id) => [id, true]));
    state.endgameArtifactsTick = state.tick;
    const snapshot = path.join(directory, 'closing.v8.gz');
    fs.writeFileSync(snapshot, zlib.gzipSync(v8.serialize({ version: 1, config, scenarioMeta: null, state })));
    const payload = createTestPolicyPayload(config);
    const transport = { mode: 'compact', resources: payload.resources, featureNames: payload.featureNames, observationLayout: 'factored',
      observedResources: payload.resources.filter((id) => !id.startsWith('lever_')) };
    const commands = [JSON.stringify({ cmd: 'reset', seed: 9, snapshot, transport })];
    for (let i = 0; i < 6; i += 1) commands.push(JSON.stringify({ cmd: 'step', actionValues: payload.resources.map(() => 0), ticks: 10 }));
    commands.push(JSON.stringify({ cmd: 'close' }));
    const server = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'ai_server.js'), '--config', path.join(__dirname, '..', '..', 'config.json')],
      { cwd: path.join(__dirname, '..', '..'), input: `${commands.join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 28 });
    const responses = server.stdout.trim().split('\n').map((line) => JSON.parse(line)).filter((response) => response.info);
    assert.equal(responses.length, 7, `ai_server answered ${responses.length} of 7: ${server.stderr}`);
    assert.ok(responses[1].info.tick < state.tick, 'the forced cycle transition did not happen');
    assert.deepEqual(responses.slice(1).map((response) => response.done), [false, false, false, false, true, true],
      'the episode must end after its 50-tick limit in played ticks, across the cycle transition');
  } finally {
    Math.random = previousRandom;
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('cycle_transition');
}

function testPhaseConfig() {
  const recipe = validateRecipe(recipeWith());
  const phase = recipe.phases[0];
  const config = buildPhaseConfig(baseConfig, recipe, phase);
  for (const key of ['configOverrides', 'evalOverrides']) {
    assert.equal(config.ai.training[key].ai.maxTicks, phase.episodeTicks, `${key}.ai.maxTicks`);
    assert.equal(config.ai.training[key].endgame.enabled, false, `${key}.endgame`);
  }
  assert.equal(config.ai.termination, undefined, 'stable termination is gone: only extinction ends an episode early');
  const untouched = structuredClone(baseConfig);
  buildPhaseConfig(untouched, recipe, phase);
  assert.deepEqual(untouched, baseConfig, 'buildPhaseConfig mutated the base config');
  // The bank key ignores evaluation settings and the recipe (no game code reads them), not the game.
  const tweaked = structuredClone(config);
  tweaked.ai.evaluation.earlyStopZ = 5;
  tweaked.ai.training.recipe.gamma = 0.5;
  tweaked.ai.training.loop.patience += 1;
  assert.deepEqual(bankKeyConfig(tweaked), bankKeyConfig(config), 'evaluation, recipe or loop changes rebuild the bank');
  tweaked.population.reproduction.baseChance += 0.001;
  assert.notDeepEqual(bankKeyConfig(tweaked), bankKeyConfig(config), 'a game change reuses an old bank');
  // Reward overrides (step M, M2): absent, null or empty leave the phase config itself; otherwise only
  // ai.reward changes, and the snapshot bank of a run with overrides is the bank of the same run without.
  for (const overrides of [undefined, null, {}]) {
    assert.equal(applyRewardOverrides(config, { ...phase, rewardOverrides: overrides }), config, 'no overrides must keep the phase config');
  }
  const rewarded = applyRewardOverrides(config, { ...phase, rewardOverrides: { deaths: 15 } });
  assert.equal(rewarded.ai.reward.deaths, 15);
  assert.equal(config.ai.reward.deaths, baseConfig.ai.reward.deaths, 'applyRewardOverrides mutated the phase config');
  const withoutReward = (c) => { const copy = structuredClone(c); delete copy.ai.reward; return copy; };
  assert.deepEqual(withoutReward(rewarded), withoutReward(config), 'reward overrides changed more than ai.reward');
  // A continued run keeps its start policy's feature list (E240); a fresh run and a policy on the same list
  // keep the phase config itself.
  const featureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-features-'));
  try {
    const listed = config.ai.training.trainer.featureNames;
    const older = path.join(featureDir, 'older.json');
    fs.writeFileSync(older, JSON.stringify({ featureNames: listed.slice(0, -3) }));
    const same = path.join(featureDir, 'same.json');
    fs.writeFileSync(same, JSON.stringify({ featureNames: listed }));
    assert.equal(withPolicyFeatures(config, null), config, 'a fresh run must keep the config feature list');
    assert.equal(withPolicyFeatures(config, same), config, 'a policy on the config list must keep the phase config');
    const continued = withPolicyFeatures(config, older);
    assert.deepEqual(continued.ai.training.trainer.featureNames, listed.slice(0, -3), 'a continued run must learn on its policy\'s features');
    assert.deepEqual(config.ai.training.trainer.featureNames, listed, 'withPolicyFeatures mutated the phase config');
    const withoutFeatures = (c) => { const copy = structuredClone(c); delete copy.ai.training.trainer.featureNames; return copy; };
    assert.deepEqual(withoutFeatures(continued), withoutFeatures(config), 'withPolicyFeatures changed more than the feature list');
  } finally {
    fs.rmSync(featureDir, { recursive: true, force: true });
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-rewardov-'));
  try {
    const dry = (name, sets) => {
      const out = path.join(directory, name);
      const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'train_recipe.js'), '--out', out, '--dry-run', ...sets.flatMap((x) => ['--set', x])],
        { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8' });
      assert.equal(run.status, 0, `dry run failed: ${run.stderr}`);
      return { recipe: JSON.parse(fs.readFileSync(path.join(out, 'recipe.json'), 'utf8')),
        reward: JSON.parse(fs.readFileSync(path.join(out, `config_${phase.name}.json`), 'utf8')).ai.reward };
    };
    const plain = dry('plain', []);
    const over = dry('over', [`phases.0.rewardOverrides={"deaths":15}`]);
    assert.equal(over.reward.deaths, 15, 'the frozen phase config must carry the override');
    assert.deepEqual(plain.reward, baseConfig.ai.reward, 'without overrides the frozen phase config keeps the config reward');
    assert.equal(over.recipe.bank, plain.recipe.bank, 'reward overrides must not change the snapshot bank');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('phase_config');
}

function testPolicyCadence() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-recipe-'));
  try {
    const source = createTestPolicyPayload(baseConfig, { stepTicks: 10 });
    const file = path.join(directory, 'policy.json');
    fs.writeFileSync(file, JSON.stringify(source));
    const trained = loadPolicy(file);
    assert.equal(trained.stepTicks, 10, 'loadPolicy dropped stepTicks');
    assert.equal(getPolicyStepTicks(trained, baseConfig), 10);
    // v1 policies (no cadence, legacy layout, governor heads) are refused, not silently replayed.
    const refuse = (name, payload) => {
      const bad = path.join(directory, `${name}.json`);
      fs.writeFileSync(bad, JSON.stringify(payload));
      assert.throws(() => loadPolicy(bad), /not a v2 policy/, `loadPolicy accepted ${name}`);
    };
    refuse('no_cadence', { ...source, stepTicks: undefined });
    refuse('legacy_layout', { ...source, observationLayout: 'per_resource' });
    refuse('governor_head', { ...source, resources: [...source.resources, 'gov_trade_contest_intent'] });
    refuse('linear', { ...source, type: 'linear' });
    assert.equal(loadPolicy(path.join(directory, 'missing.json')), null);

    // The interactive game decides at the policy's own cadence.
    const runtime = buildRuntime({ ...baseConfig.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const session = createGameSession(structuredClone(baseConfig), runtime, { seed: 404, policy: trained });
    const start = session.state.tick;
    advanceGameSession(session);
    assert.equal(session.controller.nextActionTick, start + 10, 'game ignored the policy cadence');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('policy_cadence');
}

// ai.training holds only what the v2 stack reads (STRATEGY.md T4): the recipe, the trainer's algorithm
// hyperparameters and feature list, the profile overrides and the training randomization. The scenario
// catalog is game content (top-level `scenarios`), the eval plan lives in ai.evaluation.
function testTrainingConfigSurface() {
  const training = baseConfig.ai.training;
  assert.deepEqual(Object.keys(training).sort(), ['configOverrides', 'evalOverrides', 'loop', 'randomization', 'recipe', 'trainer']);
  assert.deepEqual(Object.keys(training.trainer).sort(), ['clipRange', 'featureNames', 'gaeLambda', 'hiddenSizes',
    'logStdInit', 'maxGradNorm', 'obsNorm', 'obsNormClip', 'obsNormEpsilon', 'returnNorm', 'returnNormClip',
    'returnNormEpsilon', 'returnNormMaxCount', 'targetKl', 'valueClipRange', 'valueCoef', 'valueHuberDelta']);
  const count = (value) => (value && typeof value === 'object' ? Object.values(value).reduce((sum, v) => sum + count(v), 0) : 1);
  const withoutFeatures = count(training) - training.trainer.featureNames.length;
  // 110 after T4, +9 for the live guardrail thresholds of step A (recipe.guardrails), +10 for ai.training.loop (A3),
  // +4 for the loop's cycle list and focus kind, +4 for recipe.scenarioFocus (A5), +8 for the loop's cycle
  // estimates and console report (loop.estimate, loop.report, A7), +6 for recipe.autoWorkers (A8) and +2 for
  // the phases' snapshotWindow (step L, L3) and +2 for the phases' rewardOverrides (step M, M2).
  assert(withoutFeatures <= 156, `ai.training grew to ${withoutFeatures} values besides the feature list`);
  assert.equal(baseConfig.ai.termination, undefined, 'ai.termination was removed with stable termination');
  assert(Array.isArray(baseConfig.scenarios) && baseConfig.scenarios.length > 0, 'top-level scenario catalog missing');
  const names = new Set(baseConfig.scenarios.map((entry) => entry.name));
  for (const name of baseConfig.ai.evaluation.scenarios) assert(names.has(name), `eval scenario ${name} not in the catalog`);
  passed.push('training_config_surface');
}

// The evaluation settings are complete and mistakes are refused; the gate applies its rules (E78): 20k rpp
// improvement with a lower bound above zero, no 8k guard metric (extinctions, avoidable deaths) worse beyond
// guardZ SE, the council floor against a champion and the baseline path while the council is the comparator.
// The gate's `age` mode (E237): off by default; the gate horizon played to the first Age end (the probe stops there,
// before the new Age is scored, and plays the same game as an unstopped run up to it); outcomes on the game's own span;
// the Age end and the common-span population paired; the efficiency rule as the primary test.
function testAgeGate() {
  const settings = evaluationSettings(baseConfig);
  assert.equal(settings.gate.mode, 'age', 'the promotion gate judges the Age end (E238)');
  const rpp = evaluationSettings(baseConfig, ['gate.mode="rpp"']);
  assert.equal(screenHorizons(rpp, null), rpp.horizons, 'the rpp mode plays the configured horizons');
  for (const bad of ['gate.mode="x"', 'gate.age=null', 'gate.age.capTicks=0', 'gate.age.minImprove=-1', 'gate.age.guards=["deaths"]',
    'gate.age.councilFloor=[]', 'gate.age.baseline=["ageEnd","ageEnd"]']) {
    assert.throws(() => evaluationSettings(baseConfig, [bad]), undefined, `accepted ${bad}`);
  }
  assert.throws(() => evaluationSettings(baseConfig, ['gate.mode="age"', 'gate.longPath.enabled=true']), undefined, 'age mode with the long path');
  const age = evaluationSettings(baseConfig, ['gate.mode="age"']);
  const played = screenHorizons(age, null);
  const gateHorizon = played.find((h) => h.name === age.gate.horizon);
  assert.deepEqual([gateHorizon.ticks, gateHorizon.stopAtAge], [age.gate.age.capTicks, true], 'the gate horizon runs to the Age end');
  assert.equal(played.find((h) => h.name === age.gate.guardHorizon).stopAtAge, undefined, 'the guard horizon keeps its fixed length');
  assert.equal(horizonOptions(gateHorizon, age, null, 1).stopAtAge, true);
  assert.equal('stopAtAge' in horizonOptions(rpp.horizons[1], rpp, null, 1), false);
  assert.equal(playedHorizon(rpp.horizons[1], rpp), rpp.horizons[1]);
  // The probe: a tiny lode ends the Age early; stopped there, the game is the unstopped game up to that tick.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-agegate-'));
  try {
    const config = structuredClone(baseConfig);
    config.endgame.lode.reserve = 300;
    const file = path.join(directory, 'config.json');
    fs.writeFileSync(file, JSON.stringify(config));
    const options = { ticks: 12000, sampleEvery: 250, workers: 1, stepTicks: 10, rewardEvery: 10, config: file, quiet: true, plan: 'standard',
      seeds: '404', set: [], players: 'default' };
    const task = probe.buildTasks(options, config)[0];
    const stopped = probe.runEpisode(task, { ...options, stopAtAge: true });
    assert.ok(Number.isInteger(stopped.ageEndTick) && stopped.ageEndTick < options.ticks, 'the tiny lode did not end the Age');
    assert.equal(stopped.stoppedTick, stopped.ageEndTick);
    const plain = probe.runEpisode(task, { ...options, ticks: stopped.ageEndTick - 1 });
    assert.equal('ageEndTick' in plain, false, 'an unstopped run carries no Age end');
    const grid = (episode) => episode.samples.filter((s) => s.tick % 250 === 0).map((s) => [s.tick, s.pop, s.births]);
    assert.deepEqual(grid(stopped), grid(plain), 'stopping at the Age end changed the game before it');
    const summary = probe.summarize(stopped);
    assert.equal(summary.age_end_tick, stopped.ageEndTick);
    assert.equal(summary.pop_series.length, Math.floor((stopped.ageEndTick) / 250));
    const outcome = gameOutcome(summary, 12000 / 800, { ...gateHorizon, ticks: 12000 });
    assert.equal(outcome.ageEnd, stopped.ageEndTick);
    assert.ok(outcome.dwarfYears > 0 && outcome.dwarfYears < summary.mean_pop * (12000 / 800) * 2, 'dwarf-years not on the game\'s own span');
    const short = probe.runEpisode(task, { ...options, ticks: 500, stopAtAge: true });
    assert.equal(short.ageEndTick, null, 'an Age not ended by the cap must read null');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  // Paired measures: the common span ignores the small new Age an earlier end would have started.
  const game = (ageEnd, series, extra = {}) => ({ key: 'k', pop: series[series.length - 1], latePop: 0, extinct: false, avoidable: 0, rpp: 0,
    dwarfYears: 100, ageEnd, cap: 40000, series, ...extra });
  const early = game(1000, [10, 20, 30, 40]);
  const late = game(2000, [10, 20, 30, 40, 50, 60, 70, 80]);
  const c = comparison([early, early], [late, game(null, [10, 20, 30, 40, 50, 60, 70, 80])]);
  assert.deepEqual([c.ageEnd.mean, c.spanPop.mean, c.ageMissing.mean], [(-1000 - 39000) / 2, 0, -0.5]);
  assert.equal(comparison([{ ...early, series: undefined }], [late]).ageEnd, undefined, 'age metrics need both players played to the Age end');
  // The primary test: sooner by age.minImprove with the upper bound below zero, the age guards not worse.
  const p = (mean, se) => ({ mean, se });
  const gate = { ...age.gate, horizon: 'a', guardHorizon: 'b', guards: ['extinctions'] };
  const fine = { spanPop: p(0, 10), extinctions: p(0, 0), ageMissing: p(0, 0), avoidableRate: p(0, 0.5), share: { people: 1, avoidableRate: 1 } };
  const card = (ageEnd, more = {}) => ({ a: { vsAgainst: { ageEnd, ...fine, ...more } }, b: { vsAgainst: { extinctions: p(0, 0) } } });
  assert.equal(gateDecision(card(p(-1000, 300)), gate).pass, true);
  assert.equal(gateDecision(card(p(-150, 10)), gate).pass, false, 'passed below age.minImprove');
  assert.equal(gateDecision(card(p(-400, 500)), gate).pass, false, 'passed with the Age end upper bound above zero');
  assert.equal(gateDecision(card(p(-1000, 300), { spanPop: p(-30, 10) }), gate).pass, false, 'passed a smaller colony');
  assert.equal(gateDecision(card(p(-1000, 300), { ageMissing: p(0.1, 0.05) }), gate).pass, false, 'passed more Ages not ended');
  assert.equal(gateDecision(card(p(-1000, 300), { spanPop: p(-5, 10) }), gate).pass, true, 'refused a colony within one SE');
  assert.equal(gateDecision({ a: { vsAgainst: { rpp: p(1, 0) } }, b: { vsAgainst: { extinctions: p(0, 0) } } }, gate).pass, false,
    'passed without Age end games');
  assert.deepEqual(councilFloorDecision({ ...gate, councilFloor: { ...gate.councilFloor, enabled: true } },
    { vsCouncil: { ageEnd: p(500, 100), spanPop: p(0, 1), extinctions: p(0, 0) } }).pass, false, 'the council floor ignored a later Age end');
  // The way of lives (E333): fewer avoidable deaths on the long games, the Age end not later, the people within a share.
  const saved = (rate, share = {}, more = {}) => card(p(300, 400), { avoidableRate: rate, spanPop: p(-60, 20), share: { people: 0.9, avoidableRate: 0.5, ...share }, ...more });
  const byLives = gateDecision(saved(p(-1, 0.4)), gate);
  assert.deepEqual([byLives.pass, byLives.ways], [true, ['lives']], 'fewer avoidable deaths did not pass');
  assert.equal(gateDecision(saved(p(-1, 1.2)), gate).pass, false, 'passed with the avoidable upper bound above zero');
  assert.equal(gateDecision(saved(p(-0.1, 0.05), { avoidableRate: 0.95 }), gate).pass, false, 'passed below lives.minReduction');
  assert.equal(gateDecision(saved(p(-1, 0.4), { people: 0.79 }), gate).pass, false, 'bought safety by hardly growing');
  assert.equal(gateDecision(saved(p(-1, 0.4), {}, { ageEnd: p(900, 400) }), gate).pass, false, 'passed a later Age end');
  assert.equal(gateDecision(saved(p(-1, 0.4), {}, { ageMissing: p(0.1, 0.05) }), gate).pass, false, 'passed more Ages not ended');
  assert.equal(gateDecision(saved(p(NaN, NaN), { avoidableRate: NaN }), gate).pass, false, 'passed without a rate');
  assert.equal(gateDecision(saved(p(-1, 0.4)), { ...gate, age: { ...gate.age, lives: { ...gate.age.lives, enabled: false } } }).pass, false, 'the way of lives played switched off');
  // The fresh games are judged by the way that passed the fixed ones; the training line follows speed alone.
  assert.equal(gateDecision(saved(p(-1, 0.4)), { ...gate, ways: ['speed'] }).pass, false, 'switched ways on the fresh games');
  assert.equal(gateDecision(card(p(-1000, 300)), { ...gate, ways: ['lives'] }).pass === true, false, 'switched ways on the fresh games');
  assert.equal(lineageDecision(gate, { vsAgainst: saved(p(-1, 0.4)).a.vsAgainst, pooled: {} }).ok, false, 'the line led by the way of lives');
  for (const bad of ['gate.age.lives=null', 'gate.age.lives.minReduction=2', 'gate.age.lives.minPeopleShare=-1', 'gate.age.lives.guards=[]', 'gate.seedRound=-1']) {
    assert.throws(() => evaluationSettings(baseConfig, [bad]), undefined, `accepted ${bad}`);
  }
  const shared = comparison([early], [{ ...late, avoidable: 4 }]).share;
  assert.deepEqual([shared.people, shared.avoidableRate], [1, 0]);
  // The line's leader (E250): the lineage score has no minimum gain, only its lower bound above zero and the guards.
  const pooled = (ageEnd, more = {}) => ({ vsAgainst: { ageEnd, ...fine, ...more }, pooled: { fixed: 16, fresh: 24 } });
  const lead = lineageDecision(gate, pooled(p(-150, 100)));
  assert.deepEqual([lead.ok, lead.lower, lead.mean], [true, 50, -150], 'a gain below the gate\'s minimum must still lead the line');
  assert.equal(lineageDecision(gate, pooled(p(-150, 200))).ok, false, 'led with the Age end upper bound above zero');
  assert.equal(lineageDecision(gate, pooled(p(-900, 100), { spanPop: p(-30, 10) })).ok, false, 'a smaller colony led the line');
  assert.equal(lineageDecision(gate, pooled(p(-900, 100), { ageMissing: p(0.1, 0.05) })).ok, false, 'more Ages not ended led the line');
  const start = loop.currentLeader(null, 'c');
  assert.deepEqual([start.file, start.lower], [null, 0], 'the line must start from the champion');
  const first = loop.nextLeader(start, { promoted: false, lineage: lead, policy: 'r/c01/p.json', name: 'r/c01', cycle: 1, championSha: 'c' });
  assert.deepEqual([first.changed, first.leader.file, first.leader.lower], [true, 'r/c01/p.json', 50]);
  const weaker = loop.nextLeader(first.leader, { promoted: false, lineage: { ...lead, lower: 40 }, policy: 'r/c02/p.json', name: 'r/c02', cycle: 2, championSha: 'c' });
  assert.deepEqual([weaker.changed, weaker.leader.file], [false, 'r/c01/p.json'], 'a weaker candidate replaced the leader');
  const refused = loop.nextLeader(first.leader, { promoted: false, lineage: { ...lead, ok: false, lower: 90 }, policy: 'x', name: 'x', cycle: 2, championSha: 'c' });
  assert.equal(refused.changed, false, 'a candidate failing a guard replaced the leader');
  const crowned = loop.nextLeader(first.leader, { promoted: true, lineage: null, policy: 'r/c03/p.json', name: 'r/c03', cycle: 3, championSha: 'n' });
  assert.deepEqual([crowned.changed, crowned.leader.file, crowned.leader.againstSha], [true, null, 'n'], 'a promoted candidate must lead as the champion');
  assert.equal(loop.currentLeader(first.leader, 'other').file, null, 'a leader judged against another champion kept the line');
  assert.equal(loop.currentLeader(first.leader, 'c').file, 'r/c01/p.json');
  passed.push('age_gate');
}

// The rpp mode's rules (the Age mode, the default since E238, has its own test, testAgeGate).
function testEvaluationSettingsAndGate() {
  const settings = evaluationSettings(baseConfig, ['gate.mode="rpp"']);
  assert.deepEqual(settings.horizons.map((h) => [h.plan, h.ticks]), [['eval', 8000], ['mixed', 20000]]);
  assert.deepEqual([settings.gate.horizon, settings.gate.guardHorizon, settings.gate.lcbZ], ['20k', '8k', 1],
    'the gate judges the long game and guards the short one (E78)');
  assert.deepEqual(settings.gate.guards, ['extinctions', 'avoidableRate'], 'the 8k guards protect lives, not early size (E77), per dwarf (E156)');
  assert.equal(settings.staged, true, 'the gate horizon is played first');
  for (const bad of ['horizons.1.name="8k"', 'horizons.0.plan="other"', 'horizons.0.ticks=0', 'gate.horizon="5k"',
    'gate.lcbZ=-1', 'councilStepTicks=0', 'gate.guards=[]', 'gate.guards=["deaths"]', 'gate.guards=["pop","pop"]', 'staged="yes"', 'earlyStopZ="low"',
    'gate.confirm.enabled="yes"', 'gate.confirm.games=0', 'gate.confirm.lcbZ=-1', 'gate.confirm=null', 'gate.confirm.poolGuards=1',
    'gate.longPath=null', 'gate.longPath.enabled=1', 'gate.longPath.minImprove=-1', 'gate.councilFloor=null', 'gate.councilFloor.enabled=1',
    'gate.councilFloor.z=-1', 'gate.councilFloor.metrics=[]', 'gate.baseline.metrics=["deaths"]', 'gate.baseline.metrics=["rpp","rpp"]',
    'gate.baseline=null', 'gate.baseline.z="x"']) {
    assert.throws(() => evaluationSettings(baseConfig, [bad]), undefined, `accepted ${bad}`);
  }
  const gate = { horizon: 'a', guardHorizon: 'b', minImprove: 0.005, lcbZ: 1.96, guardZ: 1,
    guards: ['rpp', 'pop', 'latePop', 'extinctions', 'avoidable'] };
  const p = (mean, se) => ({ mean, se });
  const fine = { rpp: p(0, 0.01), pop: p(0, 10), latePop: p(0, 8), extinctions: p(0, 0.05), avoidable: p(0, 5) };
  const card = (primary, guard = {}) => ({ a: { vsAgainst: { rpp: primary } }, b: { vsAgainst: { ...fine, ...guard } } });
  assert.equal(gateDecision(card(p(0.02, 0.005), { rpp: p(-0.01, 0.02) }), gate).pass, true);
  assert.equal(gateDecision(card(p(0.004, 0.0001)), gate).pass, false, 'passed below minImprove');
  assert.equal(gateDecision(card(p(0.02, 0.02)), gate).pass, false, 'passed with lower bound <= 0');
  assert.equal(gateDecision(card(p(0.02, 0.005), { rpp: p(-0.05, 0.01) }), gate).pass, false, 'passed an rpp regression');
  assert.equal(gateDecision(card(p(0.02, 0.005), { pop: p(-37.4, 36.3) }), gate).pass, false, 'passed a population regression');
  assert.equal(gateDecision(card(p(0.02, 0.005), { latePop: p(-25, 20) }), gate).pass, false, 'passed a late-population regression');
  const staged = gateDecision({ a: { vsAgainst: { rpp: p(0.001, 0.01) } } }, gate);
  assert.equal(staged.pass, false, 'passed without the guard horizon');
  assert.match(staged.reasons.join(' '), /not played/, 'a staged stop must say the guard horizon was not played');
  assert.equal(gateDecision(card(p(0.02, 0.005), { extinctions: p(0.156, 0.101) }), gate).pass, false, 'passed more extinctions');
  assert.equal(gateDecision(card(p(0.02, 0.005), { avoidable: p(23.4, 9.6) }), gate).pass, false, 'passed more avoidable deaths');
  assert.equal(gateDecision(card(p(0.02, 0.005), { pop: p(-20, 30), extinctions: p(0.09, 0.09), avoidable: p(5, 9) }), gate).pass,
    true, 'refused a change within one SE');
  assert.equal(gateDecision(card(p(0.02, 0.005), { extinctions: p(3 / 32, 3 / 32) }), gate).guards.extinctions.ok, true,
    'a bound of exactly zero is not worse');
  assert.equal(gateDecision(card(p(0.02, 0.005), { avoidable: p(23.4, 9.6) }), { ...gate, guards: ['rpp'] }).pass, true,
    'guards outside the configured list must not count');

  // Scenario tiers and the mixed 20k horizon (A5): every eval scenario in one tier, 20k = standard game + hard tier.
  assert.equal(settings.rotateScreen, true, 'the fixed games must rotate with the champion');
  // Official = every setting that changes the games or the verdict (rotation, council cadence, eval scenarios too).
  const digest = registry.settingsDigest(settings);
  for (const changed of ['rotateScreen=false', 'councilStepTicks=1', 'rewardEveryTicks=5', 'scenarios=["baseline","full_sim"]']) {
    const other = evaluationSettings(baseConfig, changed.startsWith('scenarios') ? ['gate.mode="rpp"', changed, 'tiers={"hard":["baseline","full_sim"]}',
      'horizons.1.scenarios=["standard","full_sim"]'] : ['gate.mode="rpp"', changed]);
    assert.notEqual(registry.settingsDigest(other), digest, `${changed} still counts as an official evaluation`);
  }
  // A different score grid set on the command line never reads games cached on the official grid (E83).
  const configText = cacheConfigText(fs.readFileSync(path.join(__dirname, '..', '..', 'config.json'), 'utf8'));
  assert.notEqual(cacheKey('default', settings.horizons[0], evaluationSettings(baseConfig, ['rewardEveryTicks=5']), configText),
    cacheKey('default', settings.horizons[0], settings, configText), 'a --set score grid reused the official cache');
  assert.equal(registry.settingsDigest(evaluationSettings(baseConfig, ['gate.mode="rpp"', 'staged=false', 'cacheDir="x"', 'earlyStopZ=-3'])), digest,
    'verdict-neutral settings changed the official digest');
  const tierNames = Object.values(settings.tiers).flat();
  assert.deepEqual([...tierNames].sort(), [...settings.scenarios].sort(), 'tiers must cover the eval scenarios exactly');
  const long = settings.horizons.find((h) => h.name === settings.gate.horizon);
  assert.equal(long.plan, 'mixed');
  assert.ok(long.scenarios.includes('standard') && long.scenarios.filter((n) => n !== 'standard').every((n) => settings.tiers.hard.includes(n)),
    'the 20k mix is the standard game plus hard-tier scenarios');
  for (const bad of ['rotateScreen="yes"', 'tiers.easy=[]', 'tiers.standard=["baseline"]', 'tiers.extra=["baseline"]',
    'tiers.hard=["no_such"]', 'horizons.1.scenarios=["no_such"]', 'horizons.1.scenarios=[]']) {
    assert.throws(() => evaluationSettings(baseConfig, [bad]), undefined, `accepted ${bad}`);
  }
  assert.equal(tierOf('standard', settings.tiers), 'standard');
  assert.equal(tierOf(settings.tiers.hard[0], settings.tiers), 'hard');
  const g2 = (rows) => rows.map(([scenario, rpp], i) => ({ key: `${i}:${scenario}`, pop: rpp * 1000, latePop: rpp * 1000, extinct: false, avoidable: 0, rpp }));
  const split = breakdown(g2([[settings.tiers.hard[0], 0.3], ['standard', 0.2], [settings.tiers.hard[0], 0.1]]),
    g2([[settings.tiers.hard[0], 0.1], ['standard', 0.2], [settings.tiers.hard[0], 0.1]]), settings.tiers);
  assert.deepEqual([split.byTier.hard.games, +split.byTier.hard.rpp.mean.toFixed(6), split.byTier.standard.rpp.mean], [2, 0.1, 0]);
  assert.equal(split.byScenario[settings.tiers.hard[0]].games, 2);
  const mixedTasks = probe.buildTasks({ plan: 'mixed', players: 'default', seedBase: 7, episodes: 5, scenarios: 'standard,standard,baseline' }, baseConfig);
  assert.deepEqual(mixedTasks.map((t) => `${t.seed}:${t.scenario}`), ['7:standard', '8:standard', '9:standard', '10:standard', '11:baseline'],
    'mixed plan blocks or seeds changed');
  const rotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-rotate-'));
  try {
    const [c1, c2] = ['c1', 'c2'].map((name) => { const f = path.join(rotDir, `${name}.json`); fs.writeFileSync(f, name); return f; });
    assert.equal(screenSeedBase(c1, '8k'), screenSeedBase(c1, '8k'));
    assert.notEqual(screenSeedBase(c1, '8k'), screenSeedBase(c2, '8k'), 'two champions share their fixed games');
    assert.notEqual(screenSeedBase(c1, '8k'), screenSeedBase(c1, '8k', 1), 'a new round of the rule kept the fixed games');
    assert.ok([c1, c2].every((f) => screenSeedBase(f, '8k') > 1000000 && screenSeedBase(f, '8k') <= 1800000));
    // The rpp mode plays the configured horizons as they are; the Age mode's played horizons are checked in testAgeGate.
    const rppSettings = settings;
    const ageSettings = evaluationSettings(baseConfig);
    assert.equal(screenHorizons(rppSettings, 'council'), rppSettings.horizons, 'the council must keep the configured games');
    assert.deepEqual(screenHorizons(rppSettings, c1).map((h) => h.seedBase), rppSettings.horizons.map((h) => screenSeedBase(c1, h.name, rppSettings.gate.seedRound)));
    assert.equal(screenHorizons({ ...rppSettings, rotateScreen: false }, c1), rppSettings.horizons);
    assert.deepEqual(screenHorizons(ageSettings, c1).map((h) => h.seedBase), ageSettings.horizons.map((h) => screenSeedBase(c1, h.name, ageSettings.gate.seedRound)),
      'the Age mode changed the fixed games');
  } finally {
    fs.rmSync(rotDir, { recursive: true, force: true });
  }

  // Confirmation (A4): fresh games per candidate, the same rule at confirm.lcbZ, and the screen alone never promotes.
  assert.deepEqual(settings.gate.confirm, { enabled: true, games: 24, lcbZ: 1, poolGuards: true },
    'the gate confirms on 24 fresh games at z 1 and judges the 20k guards once on all games');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-confirm-'));
  try {
    const [one, two] = ['one', 'two'].map((name, i) => {
      const file = path.join(directory, `${name}.json`);
      fs.writeFileSync(file, JSON.stringify({ stepTicks: 10, weights: i }));
      return file;
    });
    assert.equal(confirmSeedBase(one, '8k'), confirmSeedBase(one, '8k'), 'confirmation seeds are not a pure function of the candidate');
    assert.notEqual(confirmSeedBase(one, '8k'), confirmSeedBase(two, '8k'), 'two candidates share confirmation games');
    assert.notEqual(confirmSeedBase(one, '8k'), confirmSeedBase(one, '8k', 1), 'a new round of the rule kept the fresh games');
    assert.notEqual(confirmSeedBase(one, '8k'), confirmSeedBase(one, '20k'), 'two horizons share confirmation seeds');
    const fresh = confirmHorizons(one, settings);
    assert.deepEqual(fresh.map((h) => [h.name, h.plan, h.ticks, h.games]), [['20k', 'mixed', 20000, 24], ['8k', 'eval', 8000, 24]]);
    assert.ok(fresh.every((h) => h.seedBase > 200000 && h.seedBase <= 1000000), 'confirmation seeds overlap the fixed gate sets');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  const screenPass = gateDecision(card(p(0.02, 0.005), { rpp: p(0.01, 0.02) }), gate);
  const screenFail = gateDecision(card(p(0.001, 0.005)), gate);
  const confirmFail = gateDecision(card(p(0.004, 0.006)), { ...gate, lcbZ: 1 });
  const confirmPass = gateDecision(card(p(0.012, 0.006), { rpp: p(0.01, 0.02) }), { ...gate, lcbZ: 1 });
  assert.deepEqual([combineDecision(screenFail, null).pass, combineDecision(screenFail, null).confirm], [false, null]);
  assert.equal(combineDecision(screenPass, null).pass, true, 'confirmation off: the screen decides');
  const unconfirmed = combineDecision(screenPass, confirmFail);
  assert.deepEqual([unconfirmed.pass, unconfirmed.screenPass, unconfirmed.lowerBound], [false, true, screenPass.lowerBound],
    'a gain that does not hold on fresh games was promoted');
  assert.ok(unconfirmed.reasons.length && unconfirmed.reasons.every((r) => r.startsWith('confirm: ')));
  assert.equal(combineDecision(screenPass, confirmPass).pass, true, 'a confirmed gain was refused');
  // Pooled guards: the screen is the primary test alone; the guard test pairs fixed and fresh games in one sample.
  const pooledGate = { ...gate, confirm: { enabled: true, games: 2, lcbZ: 1, poolGuards: true } };
  const badGuards = card(p(0.02, 0.005), { avoidable: p(23.4, 9.6) });
  assert.equal(gateDecision(badGuards, pooledGate).pass, false);
  assert.deepEqual([screenDecision(badGuards, pooledGate).pass, screenDecision(badGuards, pooledGate).guards], [true, {}],
    'with pooled guards the fixed guard games alone must not decide');
  assert.equal(screenDecision(badGuards, { ...pooledGate, confirm: { ...pooledGate.confirm, poolGuards: false } }).pass, false);
  assert.equal(screenDecision({ a: { vsAgainst: { rpp: p(0.02, 0.005) } } }, pooledGate).pass, true,
    'with pooled guards the guard games are played after the fresh short test, not before the screen');
  const g = (rows) => rows.map(([pop, extinct], i) => ({ key: `k${i}`, pop, latePop: pop, extinct, avoidable: 0, rpp: pop / 1000 }));
  const fixedH = { outcomes: { policy: g([[10, false], [20, false]]), council: g([[10, false], [10, true]]) } };
  const freshH = { plan: 'standard', ticks: 9, outcomes: { policy: g([[30, false]]), against: g([[0, true]]) } };
  const pooledH = pooledHorizon(fixedH, freshH);
  assert.deepEqual([pooledH.pooled, pooledH.policy.games, pooledH.against.extinctions, pooledH.vsAgainst.pop.mean, pooledH.vsAgainst.extinctions.n],
    [{ fixed: 2, fresh: 1 }, 3, 2, 40 / 3, 3], 'pooled guard horizon does not pair fixed and fresh games');
  const pooledFinal = combineDecision(screenDecision(badGuards, pooledGate), gateDecision(card(p(0.012, 0.006), { avoidable: p(1, 5) }), { ...pooledGate, lcbZ: 1 }));
  assert.deepEqual([pooledFinal.pass, Object.keys(pooledFinal.guards).length > 0], [true, true], 'pooled verdict lost the guard results');

  // Council floor and baseline path (E78): non-inferiority at z SE on the listed metrics.
  assert.deepEqual([settings.gate.councilFloor, settings.gate.baseline], [
    { enabled: true, z: 1, metrics: ['rpp', 'latePop', 'extinctions', 'avoidableRate'] },
    { enabled: true, z: 1, metrics: ['rpp', 'latePop', 'extinctions', 'avoidable'] }]);
  // The floor judges avoidable deaths per 100 dwarf-years (E156): a colony twice as large with more deaths in all but a
  // lower rate passes, a smaller one with a higher rate fails; a game without dwarf-years never passes a rate rule.
  const rateFloor = { ...gate, horizon: 'a', councilFloor: { enabled: true, z: 1, metrics: ['avoidableRate'] } };
  const rateGames = (rows) => rows.map(([avoidable, dwarfYears], i) => ({ key: `${i}`, pop: 0, latePop: 0, extinct: false, rpp: 0, avoidable, dwarfYears }));
  const council = rateGames([[17, 400], [16, 420], [18, 380], [17, 410]]);
  const larger = rateGames([[23, 800], [22, 760], [24, 820], [21, 790]]);
  const riskier = rateGames([[20, 400], [19, 420], [21, 380], [22, 410]]);
  assert.equal(councilFloorDecision(rateFloor, { vsCouncil: comparison(larger, council) }).pass, true,
    'a larger colony with a lower death rate failed the per-dwarf floor');
  assert.equal(councilFloorDecision(rateFloor, { vsCouncil: comparison(riskier, council) }).pass, false,
    'a colony with a higher death rate passed the per-dwarf floor');
  assert.equal(councilFloorDecision(rateFloor, { vsCouncil: comparison(rateGames([[1, NaN]]).map(({ dwarfYears, ...g }) => g), rateGames([[1, 10]])) }).pass,
    false, 'a game without dwarf-years passed a rate rule');
  const nw = notWorseTest({ rpp: p(-0.01, 0.02), latePop: p(-30, 20), extinctions: p(3 / 32, 3 / 32), avoidable: p(8, 5) },
    ['rpp', 'latePop', 'extinctions', 'avoidable'], 1, 'x');
  assert.deepEqual(Object.entries(nw.guards).map(([k, g]) => [k, g.ok]),
    [['x:rpp', true], ['x:latePop', false], ['x:extinctions', true], ['x:avoidable', false]], 'non-inferiority bounds');
  const floorGate = { ...gate, horizon: 'a', councilFloor: { enabled: true, z: 1, metrics: ['rpp', 'avoidable'] } };
  assert.equal(councilFloorDecision(floorGate, { vsCouncil: { rpp: p(0.001, 0.01), avoidable: p(2, 5) } }).pass, true);
  assert.equal(councilFloorDecision(floorGate, { vsCouncil: { rpp: p(-0.03, 0.01), avoidable: p(2, 5) } }).pass, false,
    'a candidate below the council passed the floor');
  assert.equal(councilFloorDecision({ ...floorGate, councilFloor: { ...floorGate.councilFloor, enabled: false } }, {}), null);
  const bg = { ...gate, horizon: 'a', guardHorizon: 'b', guards: ['extinctions', 'avoidable'],
    baseline: { enabled: true, z: 1, metrics: ['rpp', 'latePop', 'extinctions', 'avoidable'] } };
  const level = { vsAgainst: { rpp: p(0.003, 0.01), latePop: p(4, 10), extinctions: p(-0.02, 0.04), avoidable: p(-3, 6) } };
  assert.deepEqual([baselineDecision(bg, { pooledPrimary: null, pooledGuard: null }).stage, baselineDecision(bg, { pooledPrimary: null }).pass],
    ['primary', false]);
  assert.equal(baselineDecision(bg, { pooledPrimary: level, pooledGuard: null }).stage, 'guards', 'guard games are asked for after a level primary');
  assert.equal(baselineDecision(bg, { pooledPrimary: level, pooledGuard: level }).pass, true, 'a candidate level with the council was refused as base');
  assert.equal(baselineDecision(bg, { pooledPrimary: { vsAgainst: { ...level.vsAgainst, rpp: p(-0.03, 0.01) } }, pooledGuard: level }).pass, false,
    'a candidate worse than the council became the base');
  const worseGuard = baselineDecision(bg, { pooledPrimary: level, pooledGuard: { vsAgainst: { ...level.vsAgainst, avoidable: p(9, 3) } } });
  assert.deepEqual([worseGuard.pass, worseGuard.stage], [false, 'guards'], 'more short-game avoidable deaths passed the baseline');
  assert.equal(baselineDecision(bg, { pooledPrimary: { vsAgainst: { ...level.vsAgainst, rpp: p(-0.03, 0.01) } } }).stage, 'primary',
    'guard games asked for after a failed primary');

  // Long-game path (A6, off since E78 now that the gate horizon is the long game): not worse at the short
  // horizon, clearly better at the long one on fixed and fresh games, guards over all games.
  assert.deepEqual(settings.gate.longPath, { enabled: false, minImprove: 0.005, lcbZ: 1.96 });
  const lg = { ...gate, horizon: 'a', guardHorizon: 'b', guards: ['rpp', 'latePop', 'extinctions', 'avoidable'],
    confirm: { enabled: true, games: 2, lcbZ: 1, poolGuards: true }, longPath: { enabled: true, minImprove: 0.005, lcbZ: 1.96 } };
  const hz = (rpp, extra = {}) => ({ vsAgainst: { rpp, latePop: p(0, 1), extinctions: p(0, 0.01), avoidable: p(0, 1), ...extra } });
  const level8 = hz(p(-0.002, 0.008));
  const good = { fixed8: level8, fixed20: hz(p(0.06, 0.02)), fresh20: hz(p(0.03, 0.02)), pooled8: hz(p(-0.003, 0.006)), pooled20: hz(p(0.04, 0.012)) };
  assert.equal(longPathDecision(lg, good).pass, true, 'a clear 20k gain level at 8k was refused');
  assert.deepEqual(longPathDecision(lg, { ...good, fixed8: hz(p(-0.03, 0.008)) }).reasons, ['a rpp worse beyond 1 SE on the fixed games']);
  assert.equal(longPathDecision(lg, { ...good, fixed20: null }).reasons[0], 'b not played');
  assert.equal(longPathDecision(lg, { ...good, fixed20: hz(p(0.03, 0.02)) }).pass, false, 'a 20k gain within noise passed');
  assert.equal(longPathDecision(lg, { ...good, fresh20: null }).reasons[0], 'fresh b not played');
  assert.equal(longPathDecision(lg, { ...good, fresh20: hz(p(0.01, 0.02)) }).pass, false, 'a 20k gain that does not hold on fresh games passed');
  assert.equal(longPathDecision(lg, { ...good, pooled8: hz(p(-0.02, 0.006)) }).pass, false, 'an 8k regression over all games passed');
  assert.equal(longPathDecision(lg, { ...good, pooled20: hz(p(0.04, 0.012), { extinctions: p(0.2, 0.05) }) }).pass, false,
    'more 20k extinctions passed the long path');
  // Stages tell the scorecard what to play next: no fresh 8k games after a failed fresh 20k test.
  assert.equal(longPathDecision(lg, { ...good, fresh20: hz(p(0.01, 0.02)), pooled8: null, pooled20: null }).stage, 'fresh20');
  assert.equal(longPathDecision(lg, { ...good, pooled8: null, pooled20: null }).stage, 'guards20');
  assert.equal(longPathDecision(lg, { ...good, pooled8: null }).stage, 'guards8', 'the fresh 8k games come after the 20k guards');
  const extinct = longPathDecision(lg, { ...good, pooled8: null, pooled20: hz(p(0.04, 0.012), { extinctions: p(0.2, 0.05) }) });
  assert.deepEqual([extinct.pass, extinct.stage], [false, 'guards20'], 'a 20k guard failure still asked for fresh 8k games');
  // Promotion into the real champion needs an official evaluation (the CLI follows the ai:train rule).
  const champ = path.join(__dirname, '..', '..', 'models', 'policy_best.json');
  assert.equal(mayPromote({ official: false, gate: { pass: true } }, champ), false, 'a smoke evaluation could replace the champion');
  assert.equal(mayPromote({ official: true, gate: { pass: true } }, champ), true);
  assert.equal(mayPromote({ official: false, gate: { pass: true } }, '/tmp/x/policy_best.json'), true);
  assert.equal(mayPromote({ official: true, gate: { pass: false } }, champ), false);

  // Paired comparison: extinction is a 1/0 per game, avoidable deaths are counts.
  const games = (rows) => rows.map(([pop, extinct, avoidable], i) => ({ key: `g${i}`, pop, latePop: pop / 2, extinct, avoidable, rpp: pop / 1000 }));
  const delta = comparison(games([[0, true, 9], [120, false, 4]]), games([[100, false, 3], [100, false, 4]]));
  assert.deepEqual([delta.extinctions.mean, delta.avoidable.mean, delta.pop.mean, delta.latePop.mean], [0.5, 3, -40, -20]);
  passed.push('evaluation_gate');
}

// Candidate registry (step A): only official verdicts are written, one line per change of verdict, the
// latest line per key wins, checkpoints and comparators are distinct keys, temporary guardrail stops are
// skipped, and ai:status explains every entry.
function checkRegistry(smokeCard, directory) {
  const file = path.join(directory, 'registry.jsonl');
  const card = { ...smokeCard, gate: gateDecision(smokeCard.horizons, smokeCard.settings.gate) };
  assert.equal(smokeCard.official, false, 'smoke settings must not count as an official evaluation');
  assert.equal(registry.recordCard(card, { source: 'test', file }), false, 'a smoke scorecard entered the registry');
  assert.equal(fs.existsSync(file), false);
  const official = { ...card, official: true };
  assert.equal(registry.recordCard(official, { source: 'test', file }), true);
  assert.equal(registry.recordCard(official, { source: 'test', file }), false, 'an unchanged verdict was written twice');
  assert.equal(registry.recordCard(official, { source: 'test', file, verdict: 'promoted' }), true);
  assert.equal(registry.recordCard(official, { source: 'test', file, checkpoint: 960 }), true);
  let entries = registry.readRegistry(file);
  assert.deepEqual(entries.map((e) => [e.kind, e.verdict]), [['candidate', 'promoted'], ['checkpoint', card.gate.pass ? 'pass' : 'fail']]);
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 3, 'the registry is append-only');
  assert.ok(entries.every((e) => e.policySha && e.againstSha === 'council' && e.rule.horizon === '20k' && e.horizons['20k'].vsAgainst.rpp));
  const stop = { phase: 'foundation', rule: 'kl_drift', reason: 'approx KL above 0.1 for 3 windows', episodesCompleted: 640 };
  assert.equal(registry.recordStop(path.join(directory, 'run'), stop, { file }), false, 'a temporary run entered the registry');
  assert.equal(registry.recordEntry(registry.entryFromStop('experiments/runs/x/y_r1', stop, { source: 'test' }), file), true);
  entries = registry.readRegistry(file);
  assert.deepEqual(entries.map((e) => e.verdict), ['promoted', card.gate.pass ? 'pass' : 'fail', 'stopped']);
  assert.equal(registry.shortName('experiments/runs/2026-11-27_e54/long_r1/p.json'), 'e54/long_r1');
  // A promotion overwrites the comparator file: the line must name the champion that was beaten, read before.
  const championFile = path.join(directory, 'champion.json');
  fs.writeFileSync(championFile, JSON.stringify({ name: 'old' }));
  const beaten = registry.playerSha(championFile);
  fs.writeFileSync(championFile, JSON.stringify({ name: 'new' }));
  const promotedEntry = registry.entryFromCard({ ...official, against: championFile }, { source: 'test', verdict: 'promoted', againstSha: beaten });
  assert.equal(promotedEntry.againstSha, beaten, 'a promotion line names the new champion instead of the beaten one');
  assert.notEqual(promotedEntry.key, registry.entryFromCard({ ...official, against: championFile }, { source: 'test' }).key);
  const status = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'ai_status.js'), '--registry', file], { encoding: 'utf8' });
  assert.equal(status.status, 0, status.stderr);
  for (const text of ['PROMOTED', 'STOPPED', 'kl_drift guardrail', 'How to read it']) assert.ok(status.stdout.includes(text), `ai:status lacks ${text}`);
  passed.push('registry');
}

// The ai:train loop (step A3): settings are validated, cycles alternate (fresh without a champion), reps
// never repeat, patience and time budget stop it, a promotion archives the champion and ai:rollback
// restores it, and --dry-run plans without training.
function testTrainingLoop() {
  const settings = loop.loopSettings(baseConfig);
  assert.deepEqual(settings.cycle, ['continue', 'focus', 'continue', 'focus', 'fresh'], 'one fresh run every five cycles (A6)');
  assert.equal(settings.sets.focus['scenarioFocus.strength'] > 0, true, 'the focus cycle must turn the scenario focus on');
  for (const [key, value] of [['cycle', ['bogus']], ['hours', 0], ['patience', 0], ['sets', { fresh: {} }]]) {
    const config = JSON.parse(JSON.stringify(baseConfig));
    config.ai.training.loop[key] = value;
    assert.throws(() => loop.loopSettings(config), new RegExp(`loop\\.${key}`), `loop.${key} ${JSON.stringify(value)} accepted`);
  }
  assert.equal(loop.loopSettings(baseConfig, { hours: 2, patience: 9 }).hours, 2);
  assert.deepEqual(loop.loopSettings(baseConfig, { cycle: ['fresh'] }).cycle, ['fresh'], '--cycle must replace the order');
  assert.throws(() => loop.loopSettings(baseConfig, { cycle: ['fresh', 'bogus'] }), /--cycle must list kinds/, 'an unknown --cycle kind accepted');
  assert.deepEqual([1, 2, 5, 6].map((n) => loop.cycleKind(settings, n, true)), ['continue', 'focus', 'fresh', 'continue']);
  assert.equal(loop.cycleKind(settings, 1, false), 'fresh', 'continue needs a champion');
  assert.equal(loop.cycleKind(settings, 2, false), 'fresh', 'focus needs a champion');
  assert.ok(loop.cycleSets(settings, 'continue', ['phases.0.episodes=16']).at(-1) === 'phases.0.episodes=16', 'command-line sets must win');
  const entries = [{ source: 'ai_train', run: { rep: 107 } }, { source: 'replicates', run: { rep: 300 } }];
  assert.equal(loop.nextRep(settings, entries, [{ rep: 108 }]), 109);
  assert.equal(loop.nextRep(settings, [], []), settings.repBase + 1);
  const judged = (lowerBound, at, againstSha = 'c') => ({ kind: 'candidate', againstSha, recordedAt: at, gate: { lowerBound } });
  const history = [judged(0.5, '1'), { verdict: 'promoted', policySha: 'c', recordedAt: '2' }, judged(-0.02, '3'), judged(-0.01, '4'), judged(9, '5', 'x')];
  assert.equal(loop.bestLowerBound(history, 'c'), -0.01, 'best lower bound counts only candidates since the promotion');
  assert.equal(loop.bestLowerBound([], 'c'), -Infinity);
  // Same protocol only (E55-E58): a bound from other rules, another game version or other fixed games is not comparable.
  const proto = { settings: 's1', sources: 'g1', screenSeed: 5 };
  const judgedOn = (lowerBound, settings, sources, seedBase) => ({ kind: 'candidate', againstSha: 'c', recordedAt: '9', settings, sources,
    rule: { horizon: '8k' }, horizons: { '8k': { seedBase } }, gate: { lowerBound } });
  const mixed = [{ verdict: 'promoted', policySha: 'c', recordedAt: '2' }, judgedOn(0.9, 's0', 'g1', 5), judgedOn(0.8, 's1', 'g0', 5),
    judgedOn(0.7, 's1', 'g1', 4), judgedOn(-0.03, 's1', 'g1', 5)];
  assert.equal(loop.bestLowerBound(mixed, 'c', proto), -0.03, 'the patience bar mixed evaluation protocols');
  const protocol = loop.evaluationProtocol(baseConfig, [], 'council');
  const gateSettings = evaluationSettings(baseConfig);
  assert.equal(protocol.screenSeed, gateSettings.horizons.find((h) => h.name === gateSettings.gate.horizon).seedBase);
  // A cycle starts only if its estimate ends within the budget.
  const state = { cycles: [{ kind: 'fresh', hours: 1 }], resumedWith: 0, stale: 0 };
  assert.equal(loop.stopReason(state, settings, {}, 0, 1), null);
  assert.equal(loop.stopReason(state, settings, {}, settings.hours - 1, 1), null, 'a cycle that ends exactly at the budget must start');
  // E220: cycles resume, so one that would end after the budget starts and is paused there; under 15 min left none starts.
  assert.equal(loop.stopReason(state, settings, {}, settings.hours - 0.5, 1), null, 'a cycle that does not fit must start and be paused');
  assert.match(loop.stopReason(state, settings, {}, settings.hours - 0.2, 1), /time budget/);
  assert.match(loop.stopReason({ ...state, stale: settings.patience }, settings, {}, 0, 0), /patience/);
  assert.match(loop.stopReason(state, settings, { cycles: 1 }, 0, 0), /1 cycles done/);
  assert.equal(loop.measuredPace([{ trainingSeconds: 100, episodes: 10 }, { trainingSeconds: 300, episodes: 30 }, { hours: 1 }]), 10);
  assert.equal(loop.measuredPace([]), null);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-loop-'));
  try {
    const target = path.join(directory, 'models', 'policy_best.json');
    fs.mkdirSync(path.dirname(target));
    const write = (name) => {
      fs.writeFileSync(target, JSON.stringify({ name }));
      fs.writeFileSync(target.replace(/\.json$/, '.meta.json'), JSON.stringify({ policy: `experiments/runs/2026-01-01_x/${name}/p.json` }));
    };
    write('first');
    assert.equal(champion.listArchive(target).length, 0);
    champion.archiveChampion(target);
    write('second');
    assert.equal(champion.listArchive(target).length, 1);
    const file = path.join(directory, 'registry.jsonl');
    assert.deepEqual(champion.rollback(target, file), { restored: 'x/first', replaced: 'x/second' });
    assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).name, 'first', 'rollback did not restore the archived champion');
    assert.equal(champion.listArchive(target).length, 0, 'the restored archive must leave the stack');
    assert.ok(fs.readdirSync(champion.historyDir(target)).some((n) => n.endsWith('_rolledback')), 'the replaced champion was not kept aside');
    assert.deepEqual(registry.readRegistry(file).map((e) => e.verdict), ['rollback']);
    assert.throws(() => champion.rollback(target, file), /no archived champion/);
    const dry = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'ai_train.js'), '--dry-run', '--cycles', '2', '--session', path.join(directory, 's'),
      '--models', path.dirname(target), '--registry', file], { encoding: 'utf8' });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /cycle 1 fresh ~.*trains from scratch.*\(rep 101\)/);
    const short = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'ai_train.js'), '--dry-run', '0.1', '--session', path.join(directory, 's'),
      '--models', path.dirname(target), '--registry', file], { encoding: 'utf8' });
    assert.match(short.stdout, /not enough for one cycle/, 'a budget below 15 minutes must plan none');
    const partial = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'ai_train.js'), '--dry-run', '0.5', '--session', path.join(directory, 's'),
      '--models', path.dirname(target), '--registry', file], { encoding: 'utf8' });
    assert.match(partial.stdout, /cycle 1 fresh .*paused at the end of the budget/, 'a budget below one cycle must plan it paused');
    assert.ok(!fs.existsSync(path.join(directory, 's', 'loop.json')), 'a dry run must not write loop state');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('training_loop');
}

// The loop's console report (scripts/ai/ai_train_report.js): the budget plan, the health verdict of a
// trainer log window, the coloured verdicts (colour only on a terminal) and the stage of a run folder.
function testTrainReport() {
  assert.equal(report.duration(0), 'under 1 min');
  assert.equal(report.duration(0.5), '30 min');
  assert.equal(report.duration(1.6), '1 h 36 min');
  assert.equal(report.duration(2), '2 h');
  const estimate = { secondsPerEpisode: 4, evaluationHours: 0.5, focusHours: 0.25, bankHours: 1 };
  assert.equal(report.cycleHours(estimate, { episodes: 900 }), 1.5);
  assert.equal(report.cycleHours(estimate, { episodes: 900, secondsPerEpisode: 8, focus: true, bank: true }), 3.75, 'pace, focus and bank');
  const kinds = ['continue', 'focus', 'fresh'];
  const plan = report.planCycles({ hours: 3, firstCycle: 1, kindOf: (n) => kinds[(n - 1) % 3],
    estimateFor: (kind) => ({ continue: 1, focus: 1.5, fresh: 3 }[kind]) });
  assert.deepEqual(plan.map((p) => p.kind), ['continue', 'focus'], 'the plan must keep the loop order and stop at the first cycle that does not fit');
  assert.equal(report.planCycles({ hours: 0.5, firstCycle: 4, kindOf: () => 'continue', estimateFor: () => 1 }).length, 0);
  assert.equal(report.planCycles({ hours: 10, firstCycle: 1, kindOf: () => 'continue', estimateFor: () => ({ hours: 1, buildsBank: true }), maxCycles: 2 })
    .map((p) => `${p.cycle}:${p.buildsBank}`).join(','), '1:true,2:true');
  const watch = { kl: 0.05, valueFit: 0.5, colonyLoss: 0.25 };
  const window = { episode: 300, approx_kl: 0.02, explained_variance: 0.9, extinction_share: 0 };
  assert.equal(report.trainingHealth(window, watch, 240).level, 'ok');
  assert.equal(report.trainingHealth(null, watch, 240).level, 'ok');
  assert.match(report.trainingHealth({ ...window, approx_kl: 0.08 }, watch, 240).notes.join(), /large policy updates/);
  assert.match(report.trainingHealth({ ...window, explained_variance: 0.1 }, watch, 240).notes.join(), /critic/);
  assert.equal(report.trainingHealth({ ...window, episode: 100, explained_variance: 0.1 }, watch, 240).level, 'ok', 'value fit is judged only after evAfterEpisodes');
  assert.match(report.trainingHealth({ ...window, extinction_share: 0.5 }, watch, 240).notes.join(), /colonies lost/);
  assert.ok(!report.colorsEnabled({ isTTY: false }, {}), 'no colour outside a terminal');
  assert.ok(!report.colorsEnabled({ isTTY: true }, { NO_COLOR: '1' }), 'NO_COLOR must turn colours off');
  assert.ok(report.colorsEnabled({ isTTY: true }, {}));
  const vs = (rpp) => ({ rpp: { mean: rpp }, latePop: { mean: 3 }, avoidable: { mean: -2 } });
  const entry = { against: 'models/policy_best.json', rule: { horizon: '20k' }, horizons: { '20k': { vsAgainst: vs(0.01) } } };
  const explain = () => ['because'];
  const now = new Date(2026, 0, 1, 9, 5);
  const promoted = report.verdictLines({ now, record: { cycle: 2, kind: 'focus', hours: 1.5, verdict: 'promoted' }, entry, explain,
    championName: 'run/c02' }, true);
  assert.ok(promoted[0].includes('\x1b[32m') && /PROMOTED/.test(promoted[0]) && /run\/c02 is the new champion/.test(promoted[0]), 'promotion must be green');
  const failed = report.verdictLines({ now, record: { cycle: 1, kind: 'continue', hours: 1, verdict: 'fail' }, entry, explain }, true);
  assert.ok(failed[0].includes('\x1b[38;5;208m') && /NOT PROMOTED/.test(failed[0]), 'a failed candidate must be orange');
  assert.ok(failed.some((l) => /reward per tick \+0\.0100/.test(l)) && failed.at(-1).trim() === 'because');
  const plain = report.verdictLines({ now, record: { cycle: 1, kind: 'continue', hours: 1, verdict: 'fail' }, entry, explain }, false);
  assert.ok(!plain.join('').includes('\x1b'), 'no escape codes without colour');
  const stopped = report.verdictLines({ now, record: { cycle: 3, kind: 'fresh', hours: 0.2, verdict: 'stopped', rule: 'kl_drift', reasons: ['why'] } }, false);
  assert.match(stopped[0], /STOPPED.*kl_drift/);
  const line = report.healthLine({ now, cycle: 1, planned: 2, kind: 'continue', health: report.trainingHealth(window, watch, 240),
    stage: { name: 'training', phase: 'foundation', done: 120, total: 480 }, cycleLeft: 0.5, budgetLeft: 2 }, false);
  assert.equal(line, '[09:05] cycle 1/2 continue | training foundation 25% (120/480 episodes) | health OK (update size 0.020, value fit 0.90, '
    + 'colonies lost 0%) | cycle ~30 min left, budget 2 h left');
  // Stage of a run folder: bank lines, then the live metrics of the current phase.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-stage-'));
  try {
    assert.equal(loop.trainingStage(directory, { building: true, done: 3, total: 48 }, true).name, 'bank');
    assert.equal(loop.trainingStage(directory, { building: false }, true).name, 'focus');
    fs.writeFileSync(path.join(directory, 'recipe.json'), JSON.stringify({ recipe: { phases: [{ name: 'foundation', episodes: 480 }, { name: 'finetune', episodes: 50 }] } }));
    assert.deepEqual(loop.trainingStage(directory, {}, false), { name: 'training', phase: 'foundation', done: 0, total: 480, record: null, later: 50 });
    fs.writeFileSync(path.join(directory, 'metrics_foundation.jsonl'), `${JSON.stringify({ episode: 10 })}\n${JSON.stringify({ episode: 20 })}\n`);
    assert.equal(loop.trainingStage(directory, {}, false).done, 20);
    fs.writeFileSync(path.join(directory, 'metrics_finetune.jsonl'), `${JSON.stringify({ episode: 10 })}\n`);
    const finetune = loop.trainingStage(directory, {}, false);
    assert.deepEqual([finetune.phase, finetune.done, finetune.later], ['finetune', 10, 0]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('train_report');
}

// Hardware auto-sensing (scripts/ai/hardware.js, A8): worker counts per chip, fixed counts kept, memory and
// max caps, and a run folder whose frozen recipe holds this machine's training count (the trainer reads a number).
function testHardware() {
  const settings = baseConfig.ai.training.recipe.autoWorkers;
  const chip = (performanceCores, efficiencyCores, memoryGB) => ({ chip: 'test', performanceCores, efficiencyCores, memoryGB });
  assert.deepEqual(hardware.autoWorkers(chip(4, 6, 16), settings), { training: 6, evaluation: 7 }, 'M4');
  assert.deepEqual(hardware.autoWorkers(chip(8, 4, 24), settings), { training: 9, evaluation: 10 }, 'M4 Pro 12-core');
  assert.deepEqual(hardware.autoWorkers(chip(10, 4, 48), settings), { training: 11, evaluation: 12 }, 'M4 Pro 14-core');
  assert.equal(hardware.autoWorkers(chip(10, 4, 8), settings).evaluation, 4, 'memory must cap the count');
  assert.equal(hardware.autoWorkers(chip(64, 0, 512), settings).training, settings.max, 'max must cap the count');
  assert.equal(hardware.autoWorkers(chip(1, 0, 2), settings).training, 1, 'at least one worker');
  assert.equal(hardware.resolveWorkers(5, 'training', settings), 5, 'a fixed count is kept');
  assert.equal(hardware.resolveWorkers('auto', 'evaluation', settings, chip(8, 4, 24)), 10);
  assert.throws(() => hardware.resolveWorkers('many', 'training', settings), /positive integer or "auto"/);
  assert.throws(() => hardware.resolveWorkers('auto', 'bank', settings, chip(8, 4, 24)), /purpose/);
  // Node.js pin (E89): the running major must be the pinned one, children start this very Node.
  assert.equal(hardware.nodeMajor('26.14.0'), 26);
  assert.equal(hardware.pinnedNodeMajor(), 26, 'package.json engines.node pins Node 26.x');
  assert.equal(hardware.checkNodeVersion('26.1.0'), 26);
  assert.throws(() => hardware.checkNodeVersion('22.12.0'), /pins Node 26\.x/);
  assert.equal(hardware.childEnv({ PATH: '/usr/bin' }).PATH.split(path.delimiter)[0], path.dirname(process.execPath));
  assert.throws(() => hardware.validateAutoWorkers({ ...settings, max: 0 }), /max/);
  const profile = hardware.detectHardware();
  assert.ok(profile.performanceCores >= 1 && profile.memoryGB > 0, 'chip detection');
  assert.match(hardware.describe(baseConfig.ai.training.recipe), /training workers, \d+ evaluation workers \(auto\)/);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-hw-'));
  try {
    const out = path.join(directory, 'run');
    const dry = spawnSync(process.execPath, [path.join(__dirname, '..', 'ai', 'train_recipe.js'), '--out', out, '--dry-run', '--phases', 'finetune'], { encoding: 'utf8' });
    assert.equal(dry.status, 0, dry.stderr);
    const frozen = JSON.parse(fs.readFileSync(path.join(out, 'recipe.json'), 'utf8')).recipe.workers;
    assert.equal(frozen, hardware.recipeWorkers(baseConfig.ai.training.recipe).training, 'the run folder must freeze this machine\'s training count');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('hardware');
}

// The scorecard refuses policies without a cadence, is deterministic, caches by player content and
// pairs the same games for every player.
async function testScorecard() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-scorecard-'));
  try {
    const source = createTestPolicyPayload(baseConfig, { stepTicks: 10 });
    const legacy = path.join(directory, 'legacy.json');
    fs.writeFileSync(legacy, JSON.stringify({ ...source, stepTicks: undefined }));
    const file = path.join(directory, 'policy.json');
    fs.writeFileSync(file, JSON.stringify(source));
    // The staging, confirmation, long-path and baseline mechanics below run in the rpp mode on short fixed horizons;
    // the Age mode has its own smoke test at the end.
    const sets = ['gate.mode="rpp"', 'horizons.0.ticks=60', 'horizons.0.games=2', 'horizons.1.ticks=60', 'horizons.1.games=2', 'staged=false',
      `cacheDir=${JSON.stringify(path.join(directory, 'cache'))}`];
    await assert.rejects(scorecard({ policy: legacy, sets, workers: 2 }), /stepTicks/);
    const first = await scorecard({ policy: file, against: 'council', sets, workers: 2 });
    checkRegistry(first, directory);
    const cached = fs.readdirSync(path.join(directory, 'cache')).length;
    assert.equal(cached, 4, 'expected council and policy cached on both horizons');
    const second = await scorecard({ policy: file, against: 'council', sets, workers: 2 });
    assert.deepEqual(second.horizons, first.horizons, 'scorecard is not reproducible');
    assert.equal(fs.readdirSync(path.join(directory, 'cache')).length, cached, 'cached results were played again');
    for (const h of Object.values(first.horizons)) {
      assert.deepEqual(h.outcomes.policy.map((g) => g.key), h.outcomes.council.map((g) => g.key), 'players saw different games');
      assert.ok(h.outcomes.policy.every((g) => Number.isFinite(g.latePop) && g.latePop >= 0), 'missing second-half population');
    }
    // Staged: a candidate that fails the gate test is not played on the guard horizon.
    const stagedCard = await scorecard({ policy: file, against: 'council', workers: 2,
      sets: [...sets.filter((s) => s !== 'staged=false'), 'staged=true', 'gate.minImprove=1000'] });
    assert.deepEqual([Object.keys(stagedCard.horizons), stagedCard.skipped], [['20k'], ['8k']], 'staged evaluation played the guard horizon');
    // The staging, confirmation and long-path mechanics below run on the pre-E78 layout (8k primary, 20k
    // guards, long path on, no baseline path); the E78 layout has its own smoke test after them.
    const legacyGate = ['gate.horizon="8k"', 'gate.guardHorizon="20k"', 'gate.guards=["rpp","latePop","extinctions","avoidable"]',
      'gate.longPath.enabled=true', 'gate.baseline.enabled=false', 'gate.seedRound=0']; // the worlds the fixtures were chosen on
    // Gate with confirmation: a screen pass replays candidate and comparator on fresh games of its own, a screen
    // failure plays nothing more. Over 1,200 ticks the fixture of seed 3 beats the one of seed 1 by a hair (the
    // council floor left out: both are far below the council), so the screen passes and the confirmation is
    // really played; the gate mechanics do not depend on the game. The pair is chosen on the game as it stands:
    // seed 2 led seed 1 until R2 (the farming calendar, E292-E293) changed the seeded game and turned its hair of
    // a lead into a loss; seeds 3, 5 and 7 lead seed 1 now. When a game change flips the lead again, pick another
    // fixture seed that leads rather than loosening the gate.
    // These fixtures are built and judged as before the lode reached the AI (E239: `ai.reward.lode` 0; E240: the
    // feature list without the lode's three features), where seed 2's lead was measured; the lode changes every
    // score and the fixtures' weights, and the gate mechanics do not depend on it.
    const preLode = beforeStruggle(structuredClone(baseConfig));
    preLode.ai.reward.lode = 0;
    preLode.ai.reward.ageEnd = 0;
    preLode.ai.training.trainer.featureNames = preLode.ai.training.trainer.featureNames.filter((name) => !name.startsWith('lode'));
    const candidate = path.join(directory, 'candidate_policy.json');
    fs.writeFileSync(candidate, JSON.stringify(createTestPolicyPayload(preLode, { stepTicks: 10, seed: 3 })));
    const incumbent = path.join(directory, 'incumbent_policy.json');
    fs.writeFileSync(incumbent, JSON.stringify(createTestPolicyPayload(preLode, { stepTicks: 10, seed: 1 })));
    const preLodeFile = path.join(directory, 'pre_lode.json');
    fs.writeFileSync(preLodeFile, JSON.stringify(preLode));
    const gateSets = [...sets.map((x) => x.replace(/ticks=60$/, 'ticks=1200')), ...legacyGate, 'gate.minImprove=0', 'gate.lcbZ=0', 'gate.guardZ=1000',
      'gate.confirm.games=2', 'gate.confirm.lcbZ=0', 'gate.councilFloor.enabled=false'];
    const gated = await scorecard({ configFile: preLodeFile, policy: candidate, against: incumbent, sets: gateSets, workers: 2, gate: true });
    assert.equal(gated.gate.screenPass, true, 'the smoke screen must pass to exercise the confirmation');
    {
      assert.deepEqual(Object.keys(gated.confirm.horizons).sort(), Object.keys(gated.confirm.seeds).filter((h) => !gated.confirm.skipped.includes(h)).sort());
      const fixedKeys = gated.horizons['8k'].outcomes.policy.map((g) => g.key);
      const freshGames = gated.confirm.horizons['8k'].outcomes;
      assert.equal(freshGames.policy.length, 2);
      assert.ok(freshGames.policy.every((g) => !fixedKeys.includes(g.key)), 'confirmation replayed the fixed games');
      assert.deepEqual(freshGames.policy.map((g) => g.key), freshGames.against.map((g) => g.key), 'confirmation players saw different games');
      assert.equal(gated.gate.pass, gated.gate.confirm.pass);
      assert.equal(gated.confirm.horizons['8k'].policy.games, 2);
      if (gated.confirm.horizons['20k']) {
        assert.deepEqual(gated.confirm.pooled.pooled, { fixed: 2, fresh: 2 }, 'the 20k guards were not judged on all games');
        assert.ok(Object.keys(gated.gate.guards).length, 'the final verdict has no guard results');
      }
    }
    // Staged with pooled guards: both short tests first, so a gain that fails on fresh games never plays 20k.
    const stagedSets = [...gateSets.filter((x) => x !== 'staged=false' && !x.startsWith('gate.confirm.lcbZ')), 'staged=true', 'gate.confirm.lcbZ=1000'];
    const shortOnly = await scorecard({ configFile: preLodeFile, policy: candidate, against: incumbent, sets: [...stagedSets, 'gate.longPath.enabled=false'], workers: 2, gate: true });
    assert.deepEqual([shortOnly.gate.screenPass, shortOnly.gate.pass, Object.keys(shortOnly.horizons), shortOnly.skipped, shortOnly.confirm.skipped],
      [true, false, ['8k'], ['20k'], ['20k']], 'a candidate failing the fresh short test played 20k games');
    // With the long-game path the fixed 20k games are played for a candidate level at 8k, and the fresh 20k
    // games only when the fixed 20k gain is clear (here it is not: 1,200-tick games).
    const longTry = await scorecard({ configFile: preLodeFile, policy: candidate, against: incumbent, sets: [...stagedSets, 'gate.longPath.minImprove=1000'], workers: 2, gate: true });
    assert.deepEqual([longTry.gate.pass, Object.keys(longTry.horizons).sort(), Object.keys(longTry.longPath.fresh), longTry.longPath.decision.pass],
      [false, ['20k', '8k'], [], false], 'the long path played fresh 20k games without a clear fixed 20k gain');
    assert.ok(longTry.gate.reasons.some((r) => r.startsWith('long: ')) && Number.isFinite(longTry.cost.plannedTicks));
    // The case A6 exists for: level at 8k (the 8k screen fails), so the staged order skipped 20k; the long
    // path must still play the fixed 20k games and reach its own 20k verdict.
    const level = await scorecard({ configFile: preLodeFile, policy: candidate, against: incumbent, workers: 2, gate: true,
      sets: [...stagedSets, 'gate.minImprove=1000', 'gate.longPath.minImprove=1000'] });
    assert.equal(level.gate.screenPass, false);
    assert.deepEqual([Object.keys(level.horizons).sort(), level.skipped], [['20k', '8k'], []], 'the long path never played the 20k games');
    assert.match(level.longPath.decision.reasons[0], /^20k rpp delta/, 'the long path stopped before its 20k test');
    // A long-path promotion prints, records and explains (synthetic pass on the real card's games).
    const p = (mean, se) => ({ mean, se });
    const hz = (rpp) => ({ vsAgainst: { rpp, latePop: p(0, 1), extinctions: p(0, 0.01), avoidable: p(0, 1) } });
    const lgRule = evaluationSettings(baseConfig, ['gate.mode="rpp"', ...legacyGate]).gate;
    const passing = longPathDecision(lgRule, { fixed8: { vsAgainst: { rpp: p(0, 0.01) } }, fixed20: hz(p(0.06, 0.02)), fresh20: hz(p(0.03, 0.02)),
      pooled8: hz(p(-0.003, 0.006)), pooled20: hz(p(0.04, 0.012)) });
    assert.equal(passing.pass, true);
    const promotedLong = { ...level, official: true, gate: { ...level.gate, pass: true, path: 'long', guards: passing.guards, reasons: [] },
      longPath: { decision: passing, seeds: {}, fresh: { '20k': level.horizons['20k'] }, pooled8: level.horizons['8k'], pooled20: level.horizons['20k'] } };
    const printed = [];
    const log = console.log;
    console.log = (line) => printed.push(line);
    try { printScorecard(promotedLong); } finally { console.log = log; }
    assert.ok(printed.some((line) => /PASS \(long path\)/.test(line)), 'a long-path promotion did not print its verdict');
    const longEntry = registry.entryFromCard(promotedLong, { source: 'test', verdict: 'promoted' });
    assert.deepEqual([longEntry.gate.path, longEntry.longPath.pass], ['long', true]);
    assert.match(require('../ai/ai_status').explain(longEntry)[0], /clearly better at 20k/);
    const blocked = await scorecard({ configFile: preLodeFile, policy: candidate, against: incumbent, sets: [...gateSets.filter((x) => !x.startsWith('gate.minImprove')), 'gate.minImprove=1000'],
      workers: 2, gate: true });
    assert.deepEqual([blocked.gate.pass, blocked.gate.screenPass, blocked.confirm], [false, false, undefined]);
    // E78 layout: 20k primary, 8k guards. A candidate not clearly better than the council takes the baseline
    // path: fresh 20k games pooled with the fixed ones, then the 8k guards on fixed and fresh 8k games.
    const e78Sets = [...sets.map((x) => x.replace(/ticks=60$/, 'ticks=300')).filter((x) => x !== 'staged=false'), 'staged=true',
      'gate.minImprove=1000', 'gate.confirm.games=2', 'gate.baseline.z=1000', 'gate.guardZ=1000'];
    const base = await scorecard({ configFile: preLodeFile, policy: candidate, against: 'council', sets: e78Sets, workers: 2, gate: true });
    assert.deepEqual([base.gate.screenPass, base.gate.pass, base.gate.path, base.councilFloor], [false, true, 'baseline', null],
      'a candidate level with the council did not become the base');
    assert.deepEqual([base.baseline.pooledPrimary.pooled, base.baseline.pooledGuard.pooled, Object.keys(base.horizons).sort(), base.skipped],
      [{ fixed: 2, fresh: 2 }, { fixed: 2, fresh: 2 }, ['20k', '8k'], []], 'the baseline path did not judge fixed and fresh games together');
    const baseEntry = registry.entryFromCard({ ...base, official: true }, { source: 'test', verdict: 'promoted' });
    assert.deepEqual([baseEntry.gate.path, baseEntry.baseline.pass, baseEntry.rule.baseline.enabled], ['baseline', true, true]);
    assert.match(require('../ai/ai_status').explain(baseEntry)[0], /not worse than the council/);
    const strict = await scorecard({ configFile: preLodeFile, policy: candidate, against: 'council', workers: 2, gate: true,
      sets: [...e78Sets.filter((x) => !x.startsWith('gate.baseline.z')), 'gate.baseline.z=0', 'gate.baseline.metrics=["rpp","extinctions"]'] });
    assert.equal(strict.gate.path === 'baseline', strict.baseline.decision.pass, 'the baseline verdict and the gate path disagree');
    if (!strict.baseline.decision.pass) assert.ok(strict.gate.reasons.some((r) => r.startsWith('baseline: ')));
    // Against a champion the council floor is judged on the fixed games and there is no baseline path.
    const rival = path.join(directory, 'rival_policy.json');
    fs.writeFileSync(rival, JSON.stringify(createTestPolicyPayload(preLode, { stepTicks: 10, seed: 7 })));
    const floored = await scorecard({ configFile: preLodeFile, policy: candidate, against: rival, workers: 2, gate: true,
      sets: [...e78Sets, 'gate.councilFloor.z=1000'] });
    assert.deepEqual([floored.councilFloor.pass, floored.baseline, Object.keys(floored.councilFloor.guards).length], [true, undefined, 4],
      'the council floor was not judged against a champion');
    const below = await scorecard({ configFile: preLodeFile, policy: candidate, against: rival, workers: 2, gate: true,
      sets: [...e78Sets.filter((x) => x !== 'gate.minImprove=1000'), 'gate.minImprove=0', 'gate.lcbZ=0', 'gate.councilFloor.z=0',
        'gate.councilFloor.metrics=["rpp","latePop","pop"]'] });
    if (!below.councilFloor.pass) {
      assert.deepEqual([below.gate.screenPass, below.gate.pass], [false, false], 'a candidate below the council floor passed the screen');
      assert.ok(below.gate.reasons.some((r) => r.startsWith('council floor: ')));
    }
    const settings = evaluationSettings(baseConfig, sets);
    const key = (player, horizon) => cacheKey(player, horizon, settings, 'config');
    const changed = path.join(directory, 'changed.json');
    fs.writeFileSync(changed, JSON.stringify({ ...source, stepTicks: 5 }));
    assert.notEqual(key(`policy:${file}`, settings.horizons[0]), key(`policy:${changed}`, settings.horizons[0]));
    assert.notEqual(key('default', settings.horizons[0]), key('default', settings.horizons[1]));
    // Decision settings (gate rule, staging) do not enter the cached games; the eval-plan scenarios do.
    const text = (mutate) => { const c = JSON.parse(JSON.stringify(baseConfig)); mutate(c.ai.evaluation); return cacheConfigText(JSON.stringify(c)); };
    assert.equal(text((e) => { e.gate.confirm.games = 7; e.gate.lcbZ = 3; e.staged = false; }), text(() => {}), 'a gate change replays cached games');
    assert.notEqual(text((e) => { e.scenarios = e.scenarios.slice(1); }), text(() => {}), 'a scenario change kept cached games');
    // The Age mode end to end (E238), on a 300-ore lode: the gate horizon's games stop at the first Age end, the card,
    // the registry entry and the plain-language verdict speak of the Age end, and no number reads undefined.
    const tiny = beforeStruggle(structuredClone(baseConfig));
    tiny.endgame.lode.reserve = 300;
    const tinyFile = path.join(directory, 'tiny_lode.json');
    fs.writeFileSync(tinyFile, JSON.stringify(tiny));
    const ageCard = await scorecard({ policy: candidate, against: 'council', configFile: tinyFile, workers: 2, gate: true,
      sets: ['horizons.0.ticks=60', 'horizons.0.games=2', 'horizons.1.games=2', 'gate.age.capTicks=8000', 'gate.confirm.games=2', 'staged=false',
        `cacheDir=${JSON.stringify(path.join(directory, 'cache_age'))}`] });
    const long = ageCard.horizons[ageCard.settings.gate.horizon];
    assert.equal(long.ticks, 8000, 'the gate horizon was not played to the Age end');
    assert.ok(long.vsCouncil.ageEnd && long.vsCouncil.spanPop && Number.isFinite(long.council.ageEnd), 'the card carries no Age end');
    assert.ok(long.outcomes.council.some((g) => Number.isFinite(g.ageEnd)), 'the council never ended its Age on the tiny lode');
    const ageEntry = registry.entryFromCard(ageCard, { source: 'test' });
    assert.equal(ageEntry.rule.mode, 'age');
    assert.ok(Number.isFinite(ageEntry.horizons[ageCard.settings.gate.horizon].vsAgainst.ageEnd.mean));
    const reasons = require('../ai/ai_status').explain(ageEntry);
    assert.ok(reasons.length && reasons.every((r) => !/undefined|NaN/.test(r)), `the Age verdict reads badly: ${reasons.join(' | ')}`);
    assert.ok(reasons.some((r) => /Age|baseline/.test(r)), `the Age verdict does not speak of the Age: ${reasons.join(' | ')}`);
    const shown = [];
    const keep = console.log;
    console.log = (line) => shown.push(line);
    try { printScorecard(ageCard); } finally { console.log = keep; }
    assert.ok(shown.some((line) => /to the first Age end/.test(line)) && shown.every((line) => !/undefined|NaN/.test(line)), 'the Age card prints badly');
    // The way of lives (E333) in words: a passing card and a refused one speak of the avoidable deaths.
    const won = require('../ai/ai_status').explain(registry.entryFromCard({ ...ageCard,
      gate: { ...ageCard.gate, pass: true, screenPass: true, confirm: null, ways: ['lives'], path: 'lives', reasons: [] }, confirm: undefined, baseline: undefined }, { source: 'test' }));
    assert.ok(/^safer .*avoidable deaths per 100 dwarf-years/.test(won[0]) && !/undefined|NaN/.test(won[0]), `the way of lives reads badly: ${won[0]}`);
    const lost = require('../ai/ai_status').explain(registry.entryFromCard({ ...ageCard,
      gate: { ...ageCard.gate, pass: false, screenPass: false, confirm: null, ways: [], path: null, reasons: ['lives: too few people'] }, confirm: undefined, baseline: undefined }, { source: 'test' }));
    assert.ok(lost.some((r) => r === 'nor clearly safer: too few people'), `a refused way of lives is not told: ${lost.join(' | ')}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  passed.push('scorecard');
}

// Resume (E220): a training phase stopped after its third update and run again with --resume goes on from that
// update and ends with the weights of an uninterrupted run; a resume with other settings is refused. More workers
// than a batch's episodes (E241): the episodes in flight at the stop play an older weight version, which the resume
// point must still hold.
function testRunResume() {
  venvPython();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-resume-'));
  const script = path.join(__dirname, '..', 'ai', 'train_recipe.js');
  const args = (out, extra = []) => [script, '--out', out, '--phases', 'foundation', '--set', 'phases.0.episodes=24',
    '--set', 'phases.0.episodeTicks=200', '--set', 'phases.0.batchEpisodes=4', '--set', 'phases.0.snapshotProb=0',
    '--set', 'workers=6', ...extra];
  const run = (out, extra, env = {}) => spawnSync(process.execPath, args(out, extra),
    { cwd: path.join(__dirname, '..', '..'), env: { ...process.env, ...env }, encoding: 'utf8', timeout: 300000 });
  try {
    const whole = path.join(directory, 'whole');
    const cut = path.join(directory, 'cut');
    const first = run(whole, []);
    assert.equal(first.status, 0, `the uninterrupted tiny run failed: ${first.stderr}`);
    const stopped = run(cut, [], { NODEDWARVES_TRAINER_STOP_AFTER_SAVES: '3' });
    assert.notEqual(stopped.status, 0, 'the test stop did not stop the phase');
    assert.ok(fs.existsSync(path.join(cut, 'resume_foundation.pt')), 'no resume point after the stop');
    const other = run(cut, ['--resume', '--set', 'phases.0.lr=0.0002']);
    assert.match(other.stderr, /resume refused: settings changed/, 'a resume with other settings must be refused');
    const resumed = run(cut, ['--resume']);
    assert.equal(resumed.status, 0, `the resume failed: ${resumed.stderr}`);
    assert.match(fs.readFileSync(path.join(cut, 'phase_foundation.log'), 'utf8'), /resumed foundation after 12 of 24 episodes/);
    assert.ok(!fs.existsSync(path.join(cut, 'resume_foundation.pt')), 'the resume point must go when the phase ends');
    const policy = (out) => { const { trainedAt, ...rest } = JSON.parse(fs.readFileSync(path.join(out, 'p.json'), 'utf8')); return rest; };
    assert.deepStrictEqual(policy(cut), policy(whole), 'a resumed phase must end with the weights of an uninterrupted one');
    const episodes = (out) => fs.readFileSync(path.join(out, 'metrics_foundation.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).episode);
    assert.deepEqual(episodes(cut), episodes(whole), 'log lines after the resume point must not be written twice');
    passed.push('run_resume');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

(async () => {
  testRunResume();
  testRecipeIsValid();
  testRecipeRejectsMistakes();
  testTrainerReadsOnlyTheRunFolder();
  testContinueWithoutTrainerState();
  testTrainerNumericsAndInference();
  testFullObservationParity();
  testAvoidableDeathDefinition();
  testSnapshotFutures();
  await testScoreGrid();
  testCycleTransition();
  testPhaseConfig();
  testGateBank();
  testPolicyCadence();
  testTrainingConfigSurface();
  testEvaluationSettingsAndGate();
  testAgeGate();
  testTrainingLoop();
  testTrainReport();
  testHardware();
  await testScorecard();
  console.log(`[test:recipe] PASS ${passed.join(' ')}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
