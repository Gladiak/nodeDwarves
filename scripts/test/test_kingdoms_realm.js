#!/usr/bin/env node
'use strict';

// The Seven Kingdoms reborn (`kingdoms.realm`, LIFE_SIM.md 5.8): one realm, a whole Classic colony, among six
// neighbours of a few numbers. Contracts: nothing changes with the switch off; a neighbour's books (stores never
// negative, its population inside what its land carries, the summary the market reads with every fact a hold
// offers, hunger costing lives when its stores run dry, no `Math.random`); a realm world (the first site a Classic
// colony with every Classic rule, the others neighbours with their characters dealt, always on this thread, the
// market's books audited at every barrier, trades with the neighbours, a replay giving the same digest).

const assert = require('node:assert/strict');
const baseConfig = require('../../config.json');
const { advanceWorld, createWorld, realmColonyConfig } = require('../../src/modes/kingdoms/world');
const { autoAtlasSites, buildAtlasPlan, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
const { advanceNeighbour, createNeighbour } = require('../../src/modes/kingdoms/neighbour');
const { auditMarket } = require('../../src/modes/kingdoms/market');
const { worldDigest } = require('../../src/modes/kingdoms/digest');
const { decodeWorld, encodeWorld } = require('../../src/modes/kingdoms/persistence');
const { attachExecutor } = require('../../src/modes/kingdoms/executor');
const hold = require('../../src/modes/kingdoms/hold');
const { roundFrame } = require('../../src/modes/kingdoms/foreign_council');
const {
  answerEnvoy, liveEnvoys, playerState, realmCandidates, realmId, setPick,
} = require('../../src/modes/kingdoms/realm_diplomacy');

const { EventEmitter } = require('node:events');
const { t } = require('../../src/i18n');
const { stripAnsi } = require('../../src/utils');
const { renderKingdomsFrame } = require('../../src/render/kingdoms');
const { playKingdoms } = require('../../src/modes/kingdoms/launch');

const SEED = 101;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A terminal the World map loop draws on: keys in, the last frame's text out.
function terminal(columns, rows) {
  const input = new EventEmitter();
  Object.assign(input, { isTTY: true, setEncoding() {}, setRawMode() {}, resume() {} });
  const output = new EventEmitter();
  let latest = '';
  Object.assign(output, { columns, rows, write(text) {
    if (text.startsWith('\x1b[H')) latest = stripAnsi(text.slice(3));
  } });
  return {
    input, output, frame: () => latest, key: (text) => input.emit('data', text),
    clean() {
      assert.equal(input.listenerCount('data'), 0, 'input listener left behind');
      assert.equal(output.listenerCount('resize'), 0, 'resize listener left behind');
    },
  };
}

function configFor(realm) {
  const config = structuredClone(baseConfig);
  config.kingdoms.enabled = true;
  config.kingdoms.executor = { ...config.kingdoms.executor, mode: 'serial' };
  config.kingdoms.realm.enabled = realm;
  return config;
}

const atlasCache = new Map();
function sites(config) {
  if (!atlasCache.has(SEED)) atlasCache.set(SEED, autoAtlasSites(createWorldAtlas(config, SEED), 7));
  return atlasCache.get(SEED);
}

function realmWorld(config = configFor(true), executor = {}) {
  return createWorld(config, { seed: SEED, controller: 'council', preset: 'atlas', locations: sites(config), kind: 'realm' },
    { executor });
}

// Calls to Math.random during `callback` fail the contract.
function withoutMathRandom(callback) {
  const original = Math.random;
  Math.random = () => { throw new Error('Math.random called'); };
  try {
    return callback();
  } finally {
    Math.random = original;
  }
}

// A config value by its dotted path.
function read(config, path) {
  return path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), config);
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('seven colonies: every hold a colony, no realm; the realm refused when it is off', () => {
  const config = configFor(true);
  const world = createWorld(config, { seed: SEED, controller: 'council', preset: 'atlas', locations: sites(config) });
  assert.equal(world.realm, undefined);
  assert.equal(world.spec.kind, undefined, 'a seven-colony world keeps the spec it always had');
  assert.throws(() => createWorld(configFor(false), { seed: SEED, controller: 'council', preset: 'atlas',
    locations: sites(config), kind: 'realm' }), /off/);
  assert.ok(world.kingdoms.every((kingdom) => kingdom.session && !kingdom.neighbour));
  for (const [path, value] of Object.entries(config.kingdoms.colonyOverrides)) {
    assert.deepEqual(read(world.kingdoms[0].session.config, path), value, `the holds keep ${path}`);
  }
});

test('neighbour books: stores, population, summary, no Math.random', () => {
  const config = configFor(true);
  const atlas = createWorldAtlas(config, SEED);
  const plan = buildAtlasPlan(config, SEED, 'council', sites(config), 'balanced');
  const kingdom = { ...plan.sites[2], ...createNeighbour(config, plan, plan.sites[2], 'merchant') };
  assert.equal(atlas.width, plan.atlas.width);
  const summaryKeys = ['tick', 'population', 'stockpile', 'targets', 'winter', 'needPerTick', 'foodStore', 'vitals'];
  assert.deepEqual(Object.keys(kingdom.summary).sort(), summaryKeys.slice().sort());
  let peak = 0;
  withoutMathRandom(() => {
    for (let tick = 1; tick <= 12000; tick += 1) {
      // The market takes a little wood now and then, through the hold boundary.
      if (tick % 250 === 0) hold.setHoldStock(kingdom, 'wood', Math.max(0, hold.holdStocks(kingdom).wood - 3));
      advanceNeighbour(config, kingdom, tick);
      assert.equal(kingdom.outbox.length, 0);
      for (const good of hold.GOODS) assert.ok(kingdom.summary.stockpile[good] >= 0, `${good} negative at ${tick}`);
      assert.ok(kingdom.neighbour.population <= kingdom.neighbour.capacity + 1e-9);
      assert.equal(kingdom.summary.population, Math.round(kingdom.neighbour.population));
      peak = Math.max(peak, kingdom.summary.population);
    }
  });
  assert.equal(kingdom.summary.tick, 12000);
  assert.ok(peak > config.dwarves.count * 10, `a neighbour on fair land grows (peak ${peak})`);
  const { vitals } = kingdom.summary;
  assert.ok(vitals.foodMonths > 1 && vitals.waterMonths > 1, 'a calm neighbour keeps months of food and water');
  assert.ok(vitals.food > 0.5 && vitals.food < 2, 'output against need is measured after a year');
  assert.equal(vitals.avoidableDeaths, 0);
  assert.ok(hold.holdReserveFacts(kingdom, 'food').need > 0);
  assert.equal(hold.holdFoodStore(kingdom), kingdom.summary.stockpile.food);
});

test('neighbour hunger: dry stores and a blight cost lives', () => {
  const config = configFor(true);
  const plan = buildAtlasPlan(config, SEED, 'council', sites(config), 'balanced');
  const kingdom = { ...plan.sites[1], ...createNeighbour(config, plan, plan.sites[1], 'proud') };
  for (let tick = 1; tick <= 4000; tick += 1) advanceNeighbour(config, kingdom, tick);
  const before = kingdom.neighbour.population;
  // A blight: its fields yield a fifth of the need at best, and the market takes its store.
  const blighted = structuredClone(config);
  blighted.kingdoms.realm.neighbour.land.food = { from: 'farmland', base: 0.2, slope: 0 };
  blighted.kingdoms.realm.neighbour.regulation.max = 1;
  for (let tick = 4001; tick <= 4800; tick += 1) {
    hold.setHoldStock(kingdom, 'food', 0);
    advanceNeighbour(blighted, kingdom, tick);
  }
  assert.ok(kingdom.neighbour.population < before, 'the kingdom shrinks');
  assert.ok(kingdom.summary.vitals.avoidableDeaths > 0);
  assert.ok(kingdom.summary.vitals.hungry > 0);
});

test('realm world: one Classic colony, six neighbours, books audited, replay', () => {
  const config = configFor(true);
  const world = realmWorld(config, { mode: 'workers' });
  assert.equal(world.executor.mode, 'serial', 'a realm world runs on this thread');
  const [realm, ...neighbours] = world.kingdoms;
  assert.ok(realm.session && !realm.neighbour);
  // Every Classic rule: none of the holds' overrides, only the Age end off (the world owns the clock).
  for (const path of Object.keys(config.kingdoms.colonyOverrides)) {
    assert.deepEqual(read(realm.session.config, path), read(config, path), `the realm keeps the Classic ${path}`);
  }
  assert.equal(realm.session.config.endgame.enabled, false);
  assert.equal(realmColonyConfig(config).endgame.enabled, false);
  assert.equal(neighbours.length, 6);
  assert.ok(neighbours.every((kingdom) => kingdom.neighbour && !kingdom.session));
  const characters = new Set(neighbours.map(({ neighbour }) => neighbour.character));
  assert.deepEqual([...characters].sort(), Object.keys(config.kingdoms.realm.characters).sort());
  const barrier = world.market.settings.barrierTicks;
  while (world.tick < 3000) {
    advanceWorld(world, barrier);
    assert.deepEqual(auditMarket(world), []);
  }
  assert.ok(world.market.totals.trades > 0, 'the neighbours trade');
  const traded = new Set(world.market.chronicle.filter(({ type }) => type === 'delivered')
    .flatMap(({ senderId, receiverId }) => [senderId, receiverId]));
  assert.ok(neighbours.some(({ id }) => traded.has(id)));
  const twin = realmWorld(config);
  advanceWorld(twin, 3000);
  assert.equal(worldDigest(twin).digest, worldDigest(world).digest);
});

test('realm save: the realm, its neighbours and the player state round-trip, and play on alike', () => {
  const config = configFor(true);
  const world = realmWorld(config);
  advanceWorld(world, 1700);
  setPick(world, { action: 'noop' });
  const text = encodeWorld(world);
  const loaded = attachExecutor(decodeWorld(text, config, { defaults: baseConfig }).world, config);
  assert.equal(loaded.spec.kind, 'realm');
  assert.ok(loaded.realm && loaded.kingdoms.slice(1).every(({ neighbour, session }) => neighbour && !session));
  assert.deepEqual(playerState(loaded).pick, { action: 'noop' });
  assert.equal(worldDigest(loaded).digest, worldDigest(world).digest);
  advanceWorld(world, 900);
  advanceWorld(loaded, 900);
  assert.equal(worldDigest(loaded).digest, worldDigest(world).digest, 'the loaded realm plays on as the one never saved');
  // A seven-colony world keeps no realm block.
  const colonies = createWorld(configFor(false), { seed: SEED, controller: 'council', preset: 'atlas', locations: sites(config) });
  assert.ok(!encodeWorld(colonies).includes('"kind":"realm"'));
});

// Advance a world to the tick just before its next foreign round.
function toRoundEve(world) {
  const round = world.market.settings.roundTicks;
  advanceWorld(world, round - (world.tick % round) - 1 || round);
}

test('characters: the neighbours play their own rules', () => {
  const world = realmWorld();
  advanceWorld(world, 6000);
  const characterOf = new Map(world.kingdoms.filter(({ neighbour }) => neighbour).map(({ id, neighbour }) => [id, neighbour.character]));
  const offered = {};
  for (const event of world.market.chronicle) {
    if (event.type === 'offered') offered[characterOf.get(event.senderId)] = (offered[characterOf.get(event.senderId)] || 0) + 1;
    if (event.type === 'pact_offered') assert.notEqual(characterOf.get(event.proposerId), 'cautious', 'a cautious kingdom proposes no pact');
    if (event.type === 'aid_requested') assert.notEqual(characterOf.get(event.requesterId), 'proud', 'a proud kingdom asks no aid');
  }
  const merchant = [...characterOf.values()].filter((c) => c === 'merchant').length;
  const cautious = [...characterOf.values()].filter((c) => c === 'cautious').length;
  assert.ok((offered.merchant || 0) / merchant > (offered.cautious || 0) / cautious, 'merchant kingdoms offer more than cautious ones');
  for (const kingdom of world.kingdoms.filter(({ neighbour }) => neighbour)) {
    assert.equal(kingdom.neighbour.reserveScale, configFor(true).kingdoms.realm.characters[kingdom.neighbour.character].reserveScale);
  }
});

test('player diplomacy: a pick is played, silence is the council, envoys answered', () => {
  const world = realmWorld();
  advanceWorld(world, 1500);
  // Silent: the council plays the realm.
  toRoundEve(world);
  advanceWorld(world, 1);
  assert.equal(playerState(world).last.by, 'council');
  // A pick among the realm's candidates as they stand is played at the next round.
  let played = false;
  for (let attempt = 0; attempt < 30 && !played; attempt += 1) {
    toRoundEve(world);
    world.tick += 1;
    const { candidates, rules } = realmCandidates(world, roundFrame(world));
    world.tick -= 1;
    const choice = candidates.find((candidate, slot) => candidate.valid && slot !== 0 && slot !== rules);
    if (!choice) { advanceWorld(world, 1); continue; }
    const pick = { action: choice.action, targetId: choice.targetId, offerId: choice.offerId,
      pactOfferId: choice.pactOfferId, requestId: choice.requestId, routeId: choice.routeId };
    Object.keys(pick).forEach((key) => pick[key] === undefined && delete pick[key]);
    setPick(world, pick);
    advanceWorld(world, 1);
    assert.equal(playerState(world).last.by, 'player');
    assert.equal(playerState(world).last.action, choice.action);
    assert.equal(playerState(world).pick, null, 'a pick lasts one round');
    played = true;
  }
  assert.ok(played, 'the realm had a move the rules would not make');
  // Envoys: a neighbour's proposal to the realm waits for an answer; a refusal is never taken up.
  let refused = null;
  while (world.tick < 9000 && !refused) {
    advanceWorld(world, world.market.settings.roundTicks);
    const [envoy] = liveEnvoys(world);
    if (envoy?.kind === 'trade') refused = envoy.offerId;
    else if (envoy) answerEnvoy(world, 'council');
  }
  assert.ok(refused !== null, 'a neighbour sent the realm an envoy');
  assert.ok(answerEnvoy(world, 'refuse'));
  assert.deepEqual(playerState(world).refused.offers, [refused]);
  const before = world.market.chronicle.length;
  advanceWorld(world, world.market.settings.offerLifetimeTicks);
  assert.ok(!world.market.chronicle.slice(before).some((event) => event.type === 'departed' && event.offerId === refused),
    'the refused offer was not accepted');
  assert.equal(realmId(world), world.kingdoms[0].id);
});

test('player diplomacy off: the realm plays the rules', () => {
  const config = configFor(true);
  config.kingdoms.realm.player.enabled = false;
  const world = realmWorld(config);
  advanceWorld(world, 2000);
  assert.equal(world.realm.player, undefined);
});

// A realm world on the eve of an envoy: played until a neighbour's proposal to the realm waits.
let envoyWorldCache = null;
function envoyWorld() {
  if (!envoyWorldCache) {
    const world = realmWorld();
    while (!liveEnvoys(world).length && world.tick < 9000) advanceWorld(world, 10);
    assert.ok(liveEnvoys(world).length, 'a neighbour sent the realm an envoy');
    envoyWorldCache = world;
  }
  return envoyWorldCache;
}

function viewConfig(language) {
  const config = configFor(true);
  config.display.language = language;
  config.display.tickMs = 60000; // Only the step key advances the world in input tests.
  return config;
}

test('realm views: banners, council hall, cards, page, dealings and envoy at three sizes in English and Italian', () => {
  const world = envoyWorld();
  const time = { paused: true, delayMs: 200, ticksPerFrame: 1, effectiveLabel: '1x' };
  const history = Object.fromEntries(world.kingdoms.map(({ id }) => [id, [10, 20, 30, 40]]));
  const before = worldDigest(world).digest;
  const views = {
    overview: { local: false, selected: 2 },
    moves: { local: false, selected: 0, councilOpen: true, council: { tab: 0, cursor: 0, page: null } },
    cards: { local: false, selected: 0, councilOpen: true, council: { tab: 1, cursor: 4, page: null } },
    page: { local: false, selected: 0, councilOpen: true, council: { tab: 1, cursor: 2, page: 3 } },
    dealings: { local: false, selected: 0, councilOpen: true, council: { tab: 2, cursor: 0, page: null } },
    envoy: { local: false, selected: 0, envoy: { remaining: 5000, total: 12000 } },
    report: { local: false, selected: 3, reportOpen: true },
    market: { local: false, selected: 0, marketOpen: true, marketTab: 4, panelScroll: 0 },
  };
  for (const language of ['en', 'it']) {
    const config = viewConfig(language);
    const expect = {
      overview: t(config, 'menu.kingdoms.realm.trust'),
      moves: t(config, 'menu.kingdoms.realm.title', { name: world.kingdoms[0].name }),
      cards: t(config, 'menu.kingdoms.realm.character_merchant'),
      page: t(config, 'menu.kingdoms.realm.their_land'),
      dealings: t(config, 'menu.kingdoms.realm.tab_chronicle'),
      envoy: t(config, 'menu.kingdoms.realm.envoy_from'),
      report: world.kingdoms[3].name,
      market: t(config, 'menu.kingdoms.trade.title'),
    };
    for (const [columns, rows] of [[80, 24], [120, 40], [190, 60]]) {
      for (const [name, view] of Object.entries(views)) {
        const text = withoutMathRandom(() => stripAnsi(renderKingdomsFrame(world, { ...view, time, history, boxes: true },
          config, columns, rows, 0)));
        const lines = text.split('\n');
        assert.equal(lines.length, rows, `${name} ${columns}x${rows} ${language}`);
        for (const line of lines) assert.equal(Array.from(line).length, columns, `${name} ${columns}x${rows} ${language}`);
        assert.doesNotMatch(text, /menu\.kingdoms|\{[a-z_]+\}/, `${name} ${columns}x${rows} ${language}: no raw key`);
        if (columns >= 120) assert.ok(text.includes(expect[name]), `${name} ${columns}x${rows} ${language}: ${expect[name]}`);
      }
    }
  }
  assert.equal(worldDigest(world).digest, before, 'drawing changes nothing');
});

test('realm loop: an envoy pauses and is answered, the council hall picks moves, neighbours open as pages', async () => {
  const world = envoyWorld();
  const config = viewConfig('en');
  const term = terminal(190, 60);
  const playing = playKingdoms(world, config, term);
  try {
    assert.match(term.frame(), /An envoy from/);
    term.key('h'); // Nothing but an answer while an envoy waits.
    assert.match(term.frame(), /An envoy from/);
    const first = liveEnvoys(world)[0];
    term.key('r');
    if (first.kind === 'trade') assert.ok(playerState(world).refused.offers.includes(first.offerId));
    for (let guard = 0; guard < 10 && liveEnvoys(world).length; guard += 1) term.key('d');
    assert.doesNotMatch(term.frame(), /An envoy from/);
    term.key('\x1b');
    await delay(120);
    assert.match(term.frame(), /Merchant|Cautious|Proud|Generous/, 'the neighbours as banners');
    term.key('c');
    assert.match(term.frame(), new RegExp(`Council of ${world.kingdoms[0].name}`));
    term.key('\r'); // The first move becomes the player's.
    assert.ok(playerState(world).pick, 'Enter sets the move');
    term.key('\r'); // Again: dropped, the council decides.
    assert.equal(playerState(world).pick, null);
    term.key('\t');
    term.key('\r');
    assert.match(term.frame(), new RegExp(`${world.kingdoms[1].name} · neighbouring kingdom`));
    term.key('t');
    assert.deepEqual(playerState(world).pick, { action: 'proposeTrade', targetId: world.kingdoms[1].id });
    term.key('\x1b[C');
    assert.match(term.frame(), new RegExp(`${world.kingdoms[2].name} · neighbouring kingdom`));
    term.key('\x1b');
    await delay(120);
    term.key('\x1b');
    await delay(120);
    assert.doesNotMatch(term.frame(), /Council of/);
    term.key('\x1b[B\x1b[B\r'); // A neighbour on the World map opens its page.
    assert.match(term.frame(), new RegExp(`${world.kingdoms[2].name} · neighbouring kingdom`));
    term.key('c');
    term.key('h'); // The realm's own panels: its neighbours have no colony.
    assert.match(term.frame(), new RegExp(`${world.kingdoms[0].name} · Local view`));
  } finally {
    term.key('q');
    await playing;
  }
  term.clean();
});

(async () => {
  let failed = 0;
  for (const [name, fn] of cases) {
    try {
      await fn();
      process.stdout.write(`ok   ${name}\n`);
    } catch (error) {
      failed += 1;
      process.stdout.write(`FAIL ${name}\n${error.stack}\n`);
    }
  }
  if (failed) process.exit(1);
})();
