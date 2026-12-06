#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { loadConfig } = require('../src/config');
const { advanceWorld, createWorld } = require('../src/modes/kingdoms/world');
const { atlasHoldCount, autoAtlasSites, createWorldAtlas } = require('../src/modes/kingdoms/atlas');
const { auditMarket } = require('../src/modes/kingdoms/market');
const { decodeWorld, encodeWorld } = require('../src/modes/kingdoms/persistence');
const { worldDigest } = require('../src/modes/kingdoms/digest');
const { attachExecutor, closeExecutor, collectSessions } = require('../src/modes/kingdoms/executor');

// Seeded Duel or World map runs with a JSON summary. A World map takes its founding sites from --sites
// (x,y:x,y:...) or places --auto N of them (default kingdoms.atlas.holds); --save writes the world at the
// end, --resume continues a saved world. --audit checks the regional books at every barrier. --executor
// workers (with --workers N or auto) runs the colonies on the worker pool instead of the serial oracle.
let world;
try {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      seed: { type: 'string' },
      ticks: { type: 'string', default: '1000' },
      controller: { type: 'string', default: 'council' },
      preset: { type: 'string', default: 'duel' },
      scenario: { type: 'string', default: 'balanced' },
      sites: { type: 'string' },
      auto: { type: 'string' },
      save: { type: 'string' },
      resume: { type: 'string' },
      audit: { type: 'boolean', default: false },
      executor: { type: 'string' },
      workers: { type: 'string' },
    },
  });
  const config = loadConfig(values.config);
  if (!/^\d+$/.test(values.ticks)) throw new Error('Provide a non-negative --ticks N.');
  const executor = {};
  if (values.executor) executor.mode = values.executor;
  if (values.workers) executor.workers = values.workers === 'auto' ? 'auto' : Number(values.workers);
  if (values.resume) {
    world = attachExecutor(decodeWorld(fs.readFileSync(values.resume, 'utf8'), config).world, config, executor);
  } else {
    if (!/^\d+$/.test(values.seed || '')) throw new Error('Provide --seed N or --resume FILE.');
    if (values.preset !== 'duel' && values.preset !== 'atlas') throw new Error('Choose --preset duel or atlas.');
    const seed = Number(values.seed);
    let locations;
    if (values.preset === 'atlas') {
      if (values.sites) {
        if (!/^\d+,\d+(?::\d+,\d+)+$/.test(values.sites)) throw new Error('Provide --sites x,y:x,y[:x,y...].');
        locations = values.sites.split(':').map((site) => {
          const [x, y] = site.split(',').map(Number);
          return { x, y };
        });
      } else {
        const count = values.auto === undefined ? atlasHoldCount(config) : Number(values.auto);
        locations = autoAtlasSites(createWorldAtlas(config, seed), count);
        if (!locations) throw new Error(`The atlas of seed ${seed} has no room for ${count} holds.`);
      }
    }
    world = createWorld(config, { seed, controller: values.controller, preset: values.preset, locations,
      scenario: values.scenario }, { executor });
  }
  const problems = [];
  const target = world.tick + Number(values.ticks);
  const step = world.market?.settings.barrierTicks || 10;
  while (world.tick < target) {
    const before = world.tick;
    advanceWorld(world, Math.min(step - (world.tick % step), target - world.tick));
    if (values.audit && world.market) problems.push(...auditMarket(world).map((problem) => `${world.tick}: ${problem}`));
    if (world.tick === before) break;
  }
  if (values.save) {
    fs.mkdirSync(path.dirname(path.resolve(values.save)), { recursive: true });
    fs.writeFileSync(values.save, encodeWorld(world, 'manual'));
  }
  const sessions = collectSessions(world);
  const kingdoms = world.kingdoms.map(({ id, name, seed }, index) => ({
    id, name, seed, tick: sessions[index].state.tick, population: sessions[index].state.dwarves.length,
    nextActionTick: sessions[index].controller.nextActionTick, rngDraws: sessions[index].random.draws,
  }));
  const { atlas, ...plan } = world.plan;
  if (atlas) plan.atlas = { width: atlas.width, height: atlas.height };
  const market = world.market && { ...world.market, chronicle: world.market.chronicle.slice(-16),
    routes: world.market.routes.map(({ path: cells, ...route }) => ({ ...route, cells: cells.length })) };
  const { digest, parts } = worldDigest(world);
  const run = { executor: world.executor.mode, ...(world.executor.mode === 'workers'
    ? { workers: world.executor.pool.entries.length, stats: world.executor.stats } : {}) };
  process.stdout.write(`${JSON.stringify({ plan, tick: world.tick, digest, parts, audit: values.audit ? problems : undefined,
    run, kingdoms, market }, null, 2)}\n`);
  if (problems.length) process.exitCode = 2;
} catch (error) {
  process.stderr.write(`Seven Kingdoms: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (world) closeExecutor(world);
}
