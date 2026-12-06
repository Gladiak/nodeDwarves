#!/usr/bin/env node
'use strict';

// Milestone-only Seven Kingdoms World map validation: seven auto-placed holds per seed, played to
// --ticks (8,000) for every listed scenario, with the regional books audited at every barrier, the final
// world saved and reloaded (digest kept) and one JSON row per world written to --out. With --executor workers
// (--workers N or auto) the world runs on the worker pool; --parity-every K also plays a serial twin and
// compares the two world digests every K ticks (the M4 long-run executor parity check). Each row also carries
// the partners of every hold (deliveries by pair, read from the chronicle at every barrier, and how concentrated
// they are) and, with diplomacy on (M5), the pacts, alliances, aid, contests, blights and the reserve checks.

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { loadConfig } = require('../../src/config');
const { checkNodeVersion } = require('../ai/hardware');
const { advanceWorld, createWorld } = require('../../src/modes/kingdoms/world');
const { autoAtlasSites, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
const { auditMarket, GOODS } = require('../../src/modes/kingdoms/market');
const { decodeWorld, encodeWorld } = require('../../src/modes/kingdoms/persistence');
const { worldDigest } = require('../../src/modes/kingdoms/digest');
const { closeExecutor } = require('../../src/modes/kingdoms/executor');
const { holdPopulation } = require('../../src/modes/kingdoms/hold');
const { alliances, pairKey } = require('../../src/modes/kingdoms/diplomacy');

// Deliveries by pair (barter and aid) from the chronicle entries newer than `seen`; returns the newest id.
function countDeliveries(world, tally, seen) {
  let newest = seen;
  for (const event of world.market.chronicle) {
    if (event.id <= seen) continue;
    newest = Math.max(newest, event.id);
    if (event.type !== 'delivered' && event.type !== 'aid_delivered') continue;
    const key = pairKey(event.senderId, event.receiverId);
    const entry = tally[key] ||= { barter: 0, aid: 0 };
    entry[event.type === 'delivered' ? 'barter' : 'aid'] += 1;
  }
  return newest;
}

// How concentrated each hold's deliveries are: the share of its busiest partner and the Herfindahl index of
// its partners' shares (1 = one partner only), over holds with at least one delivery.
function partnerConcentration(world, tally) {
  const holds = world.kingdoms.map(({ id }) => {
    const counts = world.kingdoms.filter((other) => other.id !== id)
      .map((other) => tally[pairKey(id, other.id)]).map((entry) => (entry ? entry.barter + entry.aid : 0));
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (!total) return null;
    const shares = counts.map((count) => count / total);
    return { top: Math.max(...shares), hhi: shares.reduce((sum, share) => sum + share * share, 0),
      partners: counts.filter(Boolean).length };
  }).filter(Boolean);
  const mean = (key) => (holds.length ? holds.reduce((sum, hold) => sum + hold[key], 0) / holds.length : null);
  return { holds: holds.length, topShare: mean('top'), hhi: mean('hhi'), partners: mean('partners') };
}

// The diplomatic outcome of a world, or null without diplomacy.
function diplomacyRow(world) {
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return null;
  const status = (name) => diplomacy.pacts.filter((pact) => pact.status === name).length;
  return {
    totals: diplomacy.totals,
    pacts: { signed: diplomacy.pacts.length, active: status('active'), expired: status('expired'), broken: status('broken'),
      ended: status('ended'), lots: diplomacy.pacts.reduce((sum, pact) => sum + pact.lots, 0),
      firstTick: diplomacy.pacts[0]?.startTick ?? null },
    largestAlliance: Math.max(0, ...alliances(diplomacy).map((group) => group.length)),
    trust: Object.values(diplomacy.relations).map(({ trust }) => trust),
    reserveRejections: Object.entries(diplomacy.totals.rejected).filter(([key]) => key.endsWith(':reserve'))
      .reduce((sum, [, count]) => sum + count, 0),
  };
}

function playWorld(config, seed, scenario, controller, ticks, executor = {}, parityEvery = 0) {
  const started = Date.now();
  const row = { seed, scenario, controller, ticks, executor: executor.mode || 'serial', problems: [] };
  let world;
  let twin;
  try {
    const locations = autoAtlasSites(createWorldAtlas(config, seed), config.kingdoms.atlas.holds);
    if (!locations) throw new Error('no room for every hold');
    const enabled = { ...config, kingdoms: { ...config.kingdoms, enabled: true } };
    const spec = { seed, controller, preset: 'atlas', locations, scenario };
    world = createWorld(enabled, spec, { executor });
    if (parityEvery) {
      twin = createWorld(enabled, spec, { executor: { mode: 'serial' } });
      row.parity = { every: parityEvery, samples: 0, mismatches: 0, firstMismatch: null };
    }
    row.routes = world.market.routes.length;
    row.blockades = world.market.blockades.map(({ startTick, endTick, routeIds }) => ({ startTick, endTick, routes: routeIds.length }));
    const step = world.market.settings.barrierTicks;
    let barriers = 0;
    const tally = {};
    let seen = 0;
    while (world.tick < ticks) {
      const before = world.tick;
      advanceWorld(world, Math.min(step, ticks - world.tick));
      barriers += 1;
      for (const problem of auditMarket(world)) row.problems.push(`${world.tick}: ${problem}`);
      seen = countDeliveries(world, tally, seen);
      if (twin) {
        advanceWorld(twin, world.tick - twin.tick);
        if (world.tick % parityEvery === 0 || world.tick === ticks) {
          row.parity.samples += 1;
          if (worldDigest(world).digest !== worldDigest(twin).digest) {
            row.parity.mismatches += 1;
            row.parity.firstMismatch ??= world.tick;
            row.problems.push(`${world.tick}: pooled and serial digests differ`);
          }
        }
      }
      if (world.tick === before) break;
    }
    const text = encodeWorld(world, 'manual');
    const reloaded = decodeWorld(text, config).world;
    row.saveBytes = Buffer.byteLength(text);
    row.reloadDigestKept = worldDigest(reloaded).digest === worldDigest(world).digest;
    if (!row.reloadDigestKept) row.problems.push('reload changed the world digest');
    const { totals, chronicle } = world.market;
    Object.assign(row, {
      tick: world.tick, barriers, digest: worldDigest(world).digest,
      populations: world.kingdoms.map(holdPopulation),
      extinct: world.kingdoms.filter((kingdom) => holdPopulation(kingdom) === 0).length,
      trades: totals.trades, delivered: totals.delivered, returned: totals.returned, lost: totals.lost,
      cancelled: GOODS.reduce((sum, good) => sum + totals.returned[good] + totals.lost[good], 0),
      partners: Object.values(world.market.holdTotals).map(({ sent, received }) => sent + received),
      firstDelivery: chronicle.find(({ type }) => type === 'delivered')?.tick ?? null,
      pairs: tally, concentration: partnerConcentration(world, tally), diplomacy: diplomacyRow(world),
    });
  } catch (error) {
    row.problems.push(`exception: ${error.stack || error.message}`);
  } finally {
    if (world) closeExecutor(world);
  }
  row.seconds = Math.round((Date.now() - started) / 100) / 10;
  return row;
}

function main() {
  checkNodeVersion();
  const { values } = parseArgs({ options: {
    config: { type: 'string' },
    // The ten M3 seeds; M5 adds ten more on the same stride for its 20 development seeds (--seeds dev20).
    seeds: { type: 'string', default: '1,7920,15839,23758,31677,39596,47515,55434,63353,71272' },
    scenarios: { type: 'string', default: 'balanced,regional_crisis' },
    controller: { type: 'string', default: 'council' },
    ticks: { type: 'string', default: '8000' },
    out: { type: 'string', default: 'debug/kingdoms_world_validation_latest.json' },
    executor: { type: 'string', default: 'serial' },
    workers: { type: 'string', default: 'auto' },
    'parity-every': { type: 'string', default: '0' },
  } });
  const config = loadConfig(values.config);
  const executor = values.executor === 'workers'
    ? { mode: 'workers', workers: values.workers === 'auto' ? 'auto' : Number(values.workers) } : { mode: 'serial' };
  const parityEvery = Number(values['parity-every']);
  const rows = [];
  const seeds = values.seeds === 'dev20' ? Array.from({ length: 20 }, (_, index) => 1 + 7919 * index)
    : values.seeds.split(',').map(Number);
  for (const scenario of values.scenarios.split(',')) {
    for (const seed of seeds) {
      const row = playWorld(config, seed, scenario, values.controller, Number(values.ticks), executor, parityEvery);
      rows.push(row);
      process.stdout.write(`[kingdoms:validate] ${scenario} seed=${seed} ${row.problems.length ? 'FAIL' : 'PASS'}`
        + ` tick=${row.tick} pop=${(row.populations || []).join('/')} trades=${row.trades}`
        + `${row.diplomacy ? ` pacts=${row.diplomacy.pacts.signed} aid=${row.diplomacy.totals.aidDelivered}` : ''}`
        + `${row.parity ? ` parity=${row.parity.samples - row.parity.mismatches}/${row.parity.samples}` : ''} ${row.seconds}s\n`);
    }
  }
  const report = { node: process.version, ticks: Number(values.ticks), controller: values.controller,
    executor: executor.mode, workers: executor.workers ?? null, parityEvery,
    passed: rows.every(({ problems }) => problems.length === 0), rows };
  fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  fs.writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`[kingdoms:validate] ${report.passed ? 'PASS' : 'FAIL'} ${rows.length} worlds -> ${values.out}\n`);
  if (!report.passed) process.exitCode = 1;
}

main();
