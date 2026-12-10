#!/usr/bin/env node
'use strict';

// Snapshot bank builder (STRATEGY.md S4d). Plays training games through ai_server (the same reset
// and scenario configs the trainer uses) with the council or a policy, and saves gzip snapshots at
// fixed ticks. scripts/ai/train_recipe.js builds and caches the bank; python/trainer_v2.py starts
// `snapshotProb` of its episodes from these mid-game states. Outputs stay outside models/.
//
// Usage:
//   node scripts/ai/build_snapshot_bank.js --config <session config> --out <dir>
//     [--games 24] [--ticks 2000,4000,6000,8000,10000,12000,14000,16000] [--policy <file>]
//     [--policy-share 0.5] [--step-ticks <n>, default: the policy's own cadence] [--workers 7] [--seed 1]
//     [--plan training|gate] [--scenarios a,b,...]
//
// Plans: `training` plays training resets (randomized, difficulty drawn in [0.3, 1]); `gate` plays the games
// of the scorecard's gate horizon (E83): `standard` is the npm start game (no profile overrides), any other
// name its scenario on the evaluation reset (training and eval overrides, no randomization), both at full
// difficulty; the endgame follows the --config file (train_recipe.js turns it on for a gate bank).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const options = { games: 24, ticks: '2000,4000,6000,8000,10000,12000,14000,16000', policy: null,
    policyShare: 0.5, stepTicks: 0, workers: 7, seed: 1, plan: 'training' };
  // stepTicks 0 = each policy decides at its own trained cadence (policy JSON `stepTicks`).
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    options[key] = argv[i + 1];
    i += 1;
  }
  for (const key of ['games', 'policyShare', 'stepTicks', 'workers', 'seed']) options[key] = Number(options[key]);
  options.ticks = String(options.ticks).split(',').map(Number).filter((t) => t > 0).sort((a, b) => a - b);
  // --scenarios a,b,...: game g plays scenario g mod n (recorded in the manifest); none = the base training game.
  options.scenarios = options.scenarios ? String(options.scenarios).split(',').map((name) => name.trim()).filter(Boolean) : [];
  if (!options.config || !options.out) throw new Error('--config and --out are required');
  if (!['training', 'gate'].includes(options.plan)) throw new Error('--plan must be training or gate');
  if (options.plan === 'gate' && options.scenarios.length === 0) throw new Error('--plan gate needs --scenarios');
  return options;
}

// One ai_server process speaking JSON lines.
function startServer(config) {
  const proc = spawn(process.execPath, [path.join(ROOT, 'ai_server.js'), '--config', config], { cwd: ROOT });
  let buffer = '';
  const waiting = [];
  proc.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const resolve = waiting.shift();
      if (resolve) resolve(JSON.parse(line));
    }
  });
  const send = (message) => new Promise((resolve) => {
    waiting.push(resolve);
    proc.stdin.write(`${JSON.stringify(message)}\n`);
  });
  return { send, close: () => send({ cmd: 'close' }) };
}

// Deterministic per-game draw in [0, 1).
function unit(seed, salt) {
  let t = (seed * 2654435761 + salt * 40503) >>> 0;
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

async function playGame(server, options, gameIndex, manifest) {
  const seed = (options.seed * 100003 + gameIndex * 7919) >>> 0;
  const usePolicy = options.policy && unit(seed, 1) < options.policyShare;
  const gate = options.plan === 'gate';
  const difficulty = gate ? 1 : Math.round((0.3 + 0.7 * unit(seed, 2)) * 100) / 100;
  const scenario = options.scenarios.length ? options.scenarios[gameIndex % options.scenarios.length] : null;
  let request;
  if (!gate) request = { cmd: 'reset', seed, training: true, difficulty, ...(scenario ? { scenario } : {}) };
  else if (scenario === 'standard') request = { cmd: 'reset', seed, training: false, difficulty, mapSize: options.standardSize };
  else request = { cmd: 'reset', seed, training: true, eval: true, randomize: false, difficulty, scenario };
  const reset = await server.send(request);
  if (reset.error) throw new Error(`reset failed: ${reset.error}`);
  // Ticks played (not the state tick, which restarts at 0 after an endgame cycle transition, E83).
  let played = 0;
  for (const target of options.ticks) {
    const step = await server.send({ cmd: 'autostep', ticks: target - played,
      policy: usePolicy ? path.resolve(options.policy) : null, stepTicks: options.stepTicks });
    if (step.error) throw new Error(`autostep failed: ${step.error}`);
    played += Number(step.played || 0);
    if (step.population === 0) break;
    const file = path.join(options.out, `snap_g${String(gameIndex).padStart(3, '0')}_t${target}.v8.gz`);
    const saved = await server.send({ cmd: 'save_snapshot', path: file });
    if (saved.error) throw new Error(`save failed: ${saved.error}`);
    manifest.push({ file: path.basename(file), game: gameIndex, seed, difficulty, ...(scenario ? { scenario } : {}),
      player: usePolicy ? 'policy' : 'council',
      tick: saved.tick, played, population: saved.population, bytes: saved.bytes });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  // The scorecard's standard-game size, read from the game config (gate banks, E83).
  options.standardSize = require(path.join(ROOT, 'experiments', 'challenge_probe.js')).standardSize(JSON.parse(fs.readFileSync(path.resolve(options.config), 'utf8')));
  fs.mkdirSync(options.out, { recursive: true });
  const manifest = [];
  // Resume: a game recorded as finished (game_<g>.json, written when its last snapshot is saved, with every one
  // of its snapshots still on disk) is kept; any other game is played again from its reset (games are independent).
  const gameFile = (index) => path.join(options.out, `game_${String(index).padStart(3, '0')}.json`);
  const finished = new Set();
  for (let index = 0; index < options.games; index += 1) {
    if (!fs.existsSync(gameFile(index))) continue;
    const entries = JSON.parse(fs.readFileSync(gameFile(index), 'utf8'));
    if (!entries.every((entry) => fs.existsSync(path.join(options.out, entry.file)))) continue;
    manifest.push(...entries);
    finished.add(index);
  }
  if (finished.size) process.stdout.write(`[bank] resuming: ${finished.size}/${options.games} games already done\n`);
  let next = 0;
  const worker = async () => {
    const server = startServer(path.resolve(options.config));
    try {
      while (next < options.games) {
        const gameIndex = next;
        next += 1;
        if (finished.has(gameIndex)) continue;
        const entries = [];
        await playGame(server, options, gameIndex, entries);
        const tmp = `${gameFile(gameIndex)}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(entries)}\n`);
        fs.renameSync(tmp, gameFile(gameIndex));
        manifest.push(...entries);
        process.stdout.write(`[bank] game ${gameIndex + 1}/${options.games} done\n`);
      }
    } finally {
      await server.close();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.workers) }, worker));
  manifest.sort((a, b) => a.file.localeCompare(b.file));
  fs.writeFileSync(path.join(options.out, 'manifest.json'), `${JSON.stringify({ options, snapshots: manifest }, null, 1)}\n`);
  const bytes = manifest.reduce((sum, entry) => sum + entry.bytes, 0);
  process.stdout.write(`[bank] ${manifest.length} snapshots, ${(bytes / 1e6).toFixed(1)} MB in ${options.out}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exit(1);
});
