#!/usr/bin/env node
'use strict';

// Seven Kingdoms M3 contracts: seven-hold World map generation and route graph, multi-route barter,
// the regional crisis, world saves (resume at 137 and around a delivery, backup recovery, corruption,
// bounds, deletion) and the menu -> world -> save -> menu -> resume flow without leftover listeners.
// `--full` checks 20 generation seeds instead of 5.

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v8 = require('node:v8');
const { setTimeout: delay } = require('node:timers/promises');
const baseConfig = require('../../config.json');
const { getSaveSettings } = require('../../src/session/persistence');
const { showStartMenu } = require('../../src/runtime/start_menu');
const { advanceWorld, createWorld } = require('../../src/modes/kingdoms/world');
const { atlasSiteIssue, autoAtlasSites, buildAtlasPlan, createWorldAtlas } = require('../../src/modes/kingdoms/atlas');
const { buildRouteGraph } = require('../../src/modes/kingdoms/trade_route');
const {
  acceptBarter, advanceMarket, auditMarket, createMarket, findRoutePath, proposeBarter, routeStatus, usedCapacity,
} = require('../../src/modes/kingdoms/market');
const {
  decodeWorld, deleteSavedWorld, encodeWorld, getWorldSaveSettings, listSavedWorlds, loadWorld, saveWorld,
} = require('../../src/modes/kingdoms/persistence');
const { worldDigest } = require('../../src/modes/kingdoms/digest');
const { playKingdoms } = require('../../src/modes/kingdoms/launch');
const { renderKingdomsFrame } = require('../../src/render/kingdoms');
const { kingdomPanelKey } = require('../../src/modes/kingdoms/executor');
const { closeHoldPanels, openHoldPanel } = require('../../src/modes/kingdoms/hold_panels');
const { getSpawnOrderedIds } = require('../../src/identity/dwarf_lore');
const { stripAnsi } = require('../../src/utils');
const { runSections } = require('./shard');

function configForTests(language = 'en') {
  const config = structuredClone(baseConfig);
  config.kingdoms.enabled = true;
  // These contracts read and edit colonies in this thread: the serial oracle (the pool has its own contracts).
  config.kingdoms.executor = { ...config.kingdoms.executor, mode: 'serial' };
  config.display.language = language;
  config.display.tickMs = 60000; // Only the explicit step key advances the world in input tests.
  config.startup.menu.animations.enabled = false;
  return config;
}

function terminal(columns = 80, rows = 24) {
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

function assertFits(text, columns, rows) {
  const lines = text.split('\n');
  assert.equal(lines.length, rows);
  for (const line of lines) assert.equal(Array.from(line).length, columns);
}

function sevenSites(config, seed) {
  const locations = autoAtlasSites(createWorldAtlas(config, seed), 7);
  assert(locations, `seed ${seed} has room for seven holds`);
  return locations;
}

// 20 (or 5) seeds found seven separate land windows joined by one valid route network.
function generationContracts(config, full) {
  const seeds = full ? Array.from({ length: 20 }, (_, i) => i * 7919 + 1) : [1, 7920, 15839, 23758, 0xffffffff];
  const settings = { ...baseConfig.kingdoms.atlas.trade };
  const counts = [];
  for (const seed of seeds) {
    const plan = buildAtlasPlan(config, seed, 'council', sevenSites(config, seed), 'balanced');
    const { atlas, sites } = plan;
    assert.equal(new Set(sites.map(({ name }) => name)).size, 7);
    assert.equal(new Set(sites.map(({ id }) => id)).size, 7);
    sites.forEach((site, index) => assert.equal(atlasSiteIssue(atlas, site.location, sites.slice(0, index).map(({ location }) => location)), null));
    const graph = buildRouteGraph(atlas, sites, settings);
    assert(graph.connected, `seed ${seed}: route network must join every hold`);
    assert(graph.routes.length >= 6 && graph.routes.length <= 6 + settings.extraRoutes);
    assert.deepEqual(buildRouteGraph(atlas, sites.slice().reverse(), settings), graph, 'graph independent of site order');
    const pairs = new Set();
    const degree = new Map();
    for (const route of graph.routes) {
      const key = route.endpoints.join('~');
      assert(!pairs.has(key), 'duplicate route');
      pairs.add(key);
      route.endpoints.forEach((id) => degree.set(id, (degree.get(id) || 0) + 1));
      assert(route.travelTicks > 0 && route.travelTicks % settings.barrierTicks === 0);
      const [from, to] = route.endpoints.map((id) => sites.find((site) => site.id === id).location);
      assert.deepEqual(route.path[0], from);
      assert.deepEqual(route.path.at(-1), to);
      route.path.slice(1).forEach((point, index) => {
        const previous = route.path[index];
        assert.equal(Math.abs(previous.x - point.x) + Math.abs(previous.y - point.y), 1);
        assert.notEqual(atlas.terrain.walkable?.[point.y]?.[point.x], false);
      });
    }
    assert([...degree.values()].every((value) => value <= settings.maxDegree));
    counts.push(graph.routes.length);
  }
  console.log(`Seven Kingdoms world: PASS ${seeds.length} seeds found seven holds on a connected network (${counts.join(',')} routes)`);
}

// A three-hold line: a barter between the ends crosses the middle hold's two routes.
function lineFixture(options = {}) {
  const local = { kingdoms: { atlas: { trade: { enabled: true, ticksPerTravelCost: 10, extraRoutes: 0, ...options } } } };
  const sites = ['a', 'b', 'c'].map((id, index) => ({ id, name: id.toUpperCase(), location: { x: index * 2, y: 1 } }));
  const atlas = { width: 5, height: 3, terrain: { types: Array.from({ length: 3 }, () => Array(5).fill('plain')) } };
  const plan = { seed: 7, sites, atlas, scenario: 'balanced' };
  const goods = (amount) => ({ food: amount, water: amount, wood: amount, stone: amount });
  const kingdoms = sites.map((site) => ({ ...site, session: { config: local,
    state: { dwarves: [{}], stockpile: goods(50), resourceTargets: goods(10) } } }));
  return { tick: 0, plan, kingdoms, market: createMarket(local, plan) };
}

function networkContracts() {
  const world = lineFixture();
  const advanceTo = (tick) => {
    while (world.tick < tick) {
      world.tick += 1;
      advanceMarket(world);
      assert.deepEqual(auditMarket(world), []);
    }
  };
  assert.deepEqual(world.market.routes.map(({ id }) => id), ['route:a~b', 'route:b~c']);
  advanceTo(100);
  const offer = proposeBarter(world, 'a', { good: 'food', lots: 6 }, { good: 'stone', lots: 6 }, 'c');
  assert(offer);
  assert.equal(proposeBarter(world, 'a', { good: 'wood', lots: 6 }, { good: 'stone', lots: 6 }, 'c'), null, 'one offer per pair and direction');
  assert(proposeBarter(world, 'a', { good: 'wood', lots: 6 }, { good: 'stone', lots: 6 }, 'b'), 'another partner may get an offer');
  advanceTo(200);
  const path = findRoutePath(world, 'a', 'c');
  assert.deepEqual(path.path, ['route:a~b', 'route:b~c']);
  const { shipment } = acceptBarter(world, 'c', offer.id);
  assert.equal(shipment.arrivalTick, 200 + path.ticks);
  assert.equal(usedCapacity(world.market, 'route:a~b'), 12);
  assert.equal(usedCapacity(world.market, 'route:b~c'), 12);
  // The middle hold dies out: both of its routes close, the caravan returns to the living senders.
  world.kingdoms[1].session.state.dwarves.length = 0;
  assert.equal(routeStatus(world, world.market.routes[0]), 'closed');
  advanceTo(shipment.arrivalTick);
  assert.equal(world.market.transit.length, 0);
  assert.deepEqual(world.market.totals.returned, { food: 6, water: 0, wood: 0, stone: 6 });
  assert.equal(findRoutePath(world, 'a', 'c'), null);
  assert.equal(world.kingdoms[0].session.state.stockpile.food, 50);

  // The regional crisis closes every route of the hub (the most connected hold), then reopens them.
  const crisis = lineFixture();
  crisis.market.blockades = [{ id: 'blockade-1', startTick: 300, endTick: 500, routeIds: ['route:a~b', 'route:b~c'] }];
  crisis.tick = 300;
  advanceMarket(crisis);
  assert(crisis.market.routes.every((route) => routeStatus(crisis, route) === 'blocked'));
  assert.equal(crisis.market.chronicle.at(-1).type, 'blockade');
  crisis.tick = 500;
  advanceMarket(crisis);
  assert(crisis.market.routes.every((route) => routeStatus(crisis, route) === 'open'));
  assert.equal(crisis.market.chronicle.at(-1).type, 'reopened');
  console.log('Seven Kingdoms world: PASS multi-route barter, shared capacity, hub closure and crisis blockade');
}

function crisisPlan(config) {
  const world = createWorld(config, { seed: 101, controller: 'council', preset: 'atlas',
    locations: sevenSites(config, 101), scenario: 'regional_crisis' });
  const [blockade] = world.market.blockades;
  assert.equal(blockade.startTick, 2000);
  assert.equal(blockade.endTick, 4000);
  const degree = new Map();
  for (const route of world.market.routes) route.endpoints.forEach((id) => degree.set(id, (degree.get(id) || 0) + 1));
  const hub = [...degree].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
  assert.deepEqual(blockade.routeIds, world.market.routes.filter((route) => route.endpoints.includes(hub)).map(({ id }) => id));
  return world;
}

// Saving at 137, one tick before and one tick after the first delivery gives the continuous run's digest.
// Save settings and world spec shared by the resume and persistence contracts.
function saveFixture(config, directory) {
  const settings = { ...getWorldSaveSettings(config, { ...getSaveSettings(config), directory }) };
  const spec = { seed: 101, controller: 'council', preset: 'atlas', locations: sevenSites(config, 101) };
  return { settings, spec };
}

function resumeContracts(config, directory) {
  const { settings, spec } = saveFixture(config, directory);
  const reference = createWorld(config, spec);
  let delivery = null;
  while (!delivery && reference.tick < 3000) {
    advanceWorld(reference, 10);
    delivery = reference.market.chronicle.find(({ type }) => type === 'delivered');
  }
  assert(delivery, 'a barter is delivered within 3,000 ticks');
  const horizon = delivery.tick + 30;
  advanceWorld(reference, horizon - reference.tick);
  const expected = worldDigest(reference).digest;
  for (const at of [137, delivery.tick - 1, delivery.tick + 1]) {
    const world = createWorld(config, spec);
    advanceWorld(world, at);
    const before = worldDigest(world).digest;
    const file = saveWorld(world, settings, config, 'manual');
    const { world: resumed, recovered } = loadWorld(file, settings, config);
    assert.equal(recovered, false);
    assert.equal(worldDigest(resumed).digest, before, `digest after loading at ${at}`);
    advanceWorld(resumed, horizon - at);
    assert.equal(worldDigest(resumed).digest, expected, `resume at ${at} matches the continuous run at ${horizon}`);
    assert.deepEqual(auditMarket(resumed), []);
    deleteSavedWorld(file, settings);
  }
  console.log(`Seven Kingdoms world: PASS resume at 137, ${delivery.tick - 1} and ${delivery.tick + 1} matches the continuous run at ${horizon}`);
}

// The schema 1 text of a world, as saves were written before colony blocks: one checksummed envelope with
// every colony and the market in one v8 payload.
function legacySave(world) {
  const text = encodeWorld(world, 'manual');
  const { checksum: _, blocks, world: saved, ...body } = JSON.parse(text.slice(0, text.indexOf('\n')));
  const payload = { id: saved.id, tick: saved.tick, market: world.market || null,
    kingdoms: world.kingdoms.map(({ id, name, seed, session }) => ({ id, name, seed, session })) };
  const legacy = { ...body, schemaVersion: 1, data: v8.serialize(payload).toString('base64') };
  return `${JSON.stringify({ ...legacy, checksum: crypto.createHash('sha256').update(JSON.stringify(legacy)).digest('hex') })}\n`;
}

function persistenceContracts(config, { settings, spec }) {
  const world = createWorld(config, spec);
  const file = saveWorld(world, settings, config, 'start');
  advanceWorld(world, 20);
  saveWorld(world, settings, config, 'manual');
  assert(fs.existsSync(`${file}.bak`), 'two generations');
  // A damaged primary opens the whole previous generation.
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 1000));
  const recovered = loadWorld(file, settings, config);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.world.tick, 0);
  assert(recovered.world.kingdoms.every(({ session }) => session.state.tick === 0), 'never mixes generations');
  const listed = listSavedWorlds(settings, config);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].recovered, true);
  // The damaged primary is not promoted to backup by the next save.
  saveWorld(recovered.world, settings, config, 'manual');
  assert.equal(loadWorld(`${file}.bak`, settings, config).world.tick, 0);
  // Both damaged: an error, files untouched.
  fs.writeFileSync(file, '{');
  fs.writeFileSync(`${file}.bak`, '{');
  assert.throws(() => loadWorld(file, settings, config), /Cannot load/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  const broken = listSavedWorlds(settings, config);
  assert(broken[0].error);
  assert.equal(deleteSavedWorld(file, settings), 2);
  assert.throws(() => deleteSavedWorld(path.join(os.tmpdir(), 'x.json'), settings), /Only saved worlds/);

  // A world on a changed geography, a tampered payload and an oversized save are refused.
  const text = encodeWorld(world, 'manual');
  const newline = text.indexOf('\n');
  const envelope = JSON.parse(text.slice(0, newline));
  assert.equal(envelope.schemaVersion, 2);
  const { checksum, ...body } = envelope;
  body.atlas.digest = '0'.repeat(64);
  const forged = JSON.stringify({ ...body, checksum: crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex') })
    + text.slice(newline);
  assert.throws(() => decodeWorld(forged, config), /generator changed/);
  assert.throws(() => decodeWorld(text.replace('"tick":20', '"tick":21'), config), /checksum/);
  // A changed colony block fails its own hash, and a truncated file its length check in the archive.
  const lines = text.split('\n');
  const block = lines[2];
  lines[2] = `"${block[1] === 'A' ? 'B' : 'A'}${block.slice(2)}`;
  assert.throws(() => decodeWorld(lines.join('\n'), config), /block checksum/);
  const short = path.join(settings.directory, `${world.id}.json`);
  fs.mkdirSync(settings.directory, { recursive: true });
  fs.writeFileSync(short, text.slice(0, -10));
  assert.match(listSavedWorlds(settings, config)[0].error, /length mismatch/);
  fs.writeFileSync(short, lines.join('\n'));
  assert.equal(listSavedWorlds(settings, config)[0].error, undefined, 'an archive card reads the envelope only');
  assert.throws(() => loadWorld(short, settings, config), /Cannot load/);
  // The next save does not keep a primary with a damaged block as the backup.
  saveWorld(world, settings, config, 'manual');
  assert(!fs.existsSync(`${short}.bak`), 'a damaged primary never becomes the backup');
  deleteSavedWorld(short, settings);
  // A schema 1 save (one envelope, the whole world in one payload) still loads.
  const legacy = legacySave(world);
  assert.equal(worldDigest(decodeWorld(legacy, config).world).digest, worldDigest(world).digest, 'schema 1 loads');
  assert.throws(() => saveWorld(world, { ...settings, maxBytes: 1000 }, config), /exceeds/);
  assert.throws(() => encodeWorld({ ...world, plan: { ...world.plan, preset: 'duel' } }), /Only World map/);
  const bytes = Buffer.byteLength(text);
  assert(bytes < settings.maxBytes);
  console.log(`Seven Kingdoms world: PASS two generations, backup recovery, double corruption, tamper, damaged block and truncation, schema 1 load, bounds and deletion (${(bytes / 1048576).toFixed(1)} MiB at tick 20)`);
}

function renderContracts(config) {
  const world = crisisPlan(config);
  advanceWorld(world, 120);
  const before = worldDigest(world).digest;
  const draws = world.kingdoms.map(({ session }) => session.random.draws);
  const time = { paused: true, effectiveLabel: '1x' };
  for (const [columns, rows] of [[80, 23], [120, 39], [190, 59]]) {
    const map = stripAnsi(renderKingdomsFrame(world, { local: false, selected: 3, time }, config, columns, rows, 0));
    assertFits(map, columns, rows);
    const body = map.split('\n').slice(2, -2).join('\n');
    for (const mark of ['1', '2', '3', '4', '5', '6', '7']) assert(body.includes(mark), `hold ${mark} drawn at ${columns}x${rows}`);
    assert.match(map, /4 Greenhall/);
    assert.match(map, /7\/7 holds/);
    // The local view as the Classic map: frame, the hold's dashboard top right, the keys in the bottom border.
    const local = stripAnsi(renderKingdomsFrame(world, { local: true, selected: 3, time }, config, columns, rows, 0)).split('\n');
    assertFits(local.join('\n'), columns, rows);
    assert.match(local[0], /^╔═ Greenhall · Local view ═+.*World tick 120.*╗$/);
    assert(local.slice(1, -1).every((line) => line.startsWith('║') && line.endsWith('║')));
    assert.match(local.at(-1), /^╚═ +Esc +World map +Tab +Next hold.*PAUSED ═╝$/);
    assert(local.some((line) => /╔═+ ᚦ Greenhall ᛞ ═+╗.║$/.test(line)), `dashboard top right at ${columns}x${rows}`);
    // Every hold boxed and named on the overview as on the site picker (o turns the boxes off).
    if (columns >= 120) for (const { name } of world.kingdoms) assert(map.includes(name), `${name} named at ${columns}x${rows}`);
    const plain = stripAnsi(renderKingdomsFrame(world, { local: false, selected: 3, time, boxes: false }, config, columns, rows, 0));
    const plainBody = plain.split('\n').slice(1, -1).join('\n');
    assert(!world.kingdoms.some(({ name }) => plainBody.includes(name)), 'boxes off leaves the numbers alone');
    // The legend (l) over both views, the weather particles in it when the map draws them, its pages and closing key
    // in the key bar.
    for (const local of [false, true]) {
      const pages = [0, 1, 2].map((page) => stripAnsi(renderKingdomsFrame(world, { local, selected: 3, time, legend: { page } },
        config, columns, rows, 0)));
      pages.forEach((page) => assertFits(page, columns, rows));
      assert.match(pages[0], /LEGEND/);
      assert.match(pages[0].split('\n').at(-1), /l\]? +Close/);
      if (config.display.weather_effects.style === 'particles') assert.match(pages.join('\n'), /Drought/);
      assert.match(pages.join('\n'), /World map|Hold boxes|View hold/);
    }
    // The world report over the dimmed map: totals, the blockade ahead on its timeline, a card per hold with
    // its stores as bars and its trend from the loop's samples, the selected card in gold double lines and in view.
    const history = Object.fromEntries(world.kingdoms.map(({ id, session }) => [id, [1, 2, 3].map((step) => session.state.dwarves.length - 3 + step)]));
    for (const selected of [0, 6]) {
      const drawn = stripAnsi(renderKingdomsFrame(world, { local: false, selected, time, reportOpen: true, history }, config,
        columns, rows, 0));
      assertFits(drawn, columns, rows);
      assert.match(drawn, /◆ World report ◆/);
      assert.match(drawn, /Regional crisis · \d+ dwarves in 7\/7 holds/);
      assert.match(drawn, /Blockades [·◆]+▓+·* next: \d routes closed 2000–4000/);
      const name = world.kingdoms[selected].name;
      assert.match(drawn, new RegExp(`╔═ +${selected + 1} +${name} ═+╗`), `selected card in view at ${columns}x${rows}`);
      assert.match(drawn, /Food +[█▓░│]+ +\d+ +[\d.]+ months? /);
      assert.match(drawn, /\d+ dwarves [▲▼!] [▁▂▃▄▅▆▇█]+ \+\d/);
      assert.match(drawn.split('\n').at(-1), /Enter +View hold.*r +Close/);
    }
    if (columns >= 120) {
      const all = stripAnsi(renderKingdomsFrame(world, { local: false, selected: 0, time, reportOpen: true, history }, config,
        columns, rows, 0));
      for (const { name } of world.kingdoms) assert(all.includes(name), `${name} has a card at ${columns}x${rows}`);
    }
    // The market's five tabs over the dimmed map, the keys of the tabs in the bottom border.
    const tabs = [0, 1, 2, 3, 4].map((marketTab) => stripAnsi(renderKingdomsFrame(world,
      { local: false, selected: 0, time, marketOpen: true, marketTab }, config, columns, rows, 0)));
    tabs.forEach((drawn) => assertFits(drawn, columns, rows));
    assert.match(tabs[0], /Caravans +Routes +Goods +Diplomacy +Chronicle/);
    assert.match(tabs[0], /─ Trades ─[^]*─ En route ─[^]*─ Routes ─[^]*─ Offers ─/);
    assert.match(tabs[0], /CARAVANS ON THE ROAD/);
    assert.match(tabs[0].split('\n').at(-1), /←→ +Pages +↑↓ +Scroll/);
    const count = world.market.routes.length;
    assert.match(tabs[1], new RegExp(`${count} routes · ${count} open`));
    assert.match(tabs[2], /LOTS DELIVERED/);
    assert.match(tabs[3], /pacts \d+ \(kept \d+, broken \d+\)[^]*TRUST BETWEEN HOLDS/);
    assert.match(tabs[4], /Offer|Nothing has happened/);
  }
  assert.equal(worldDigest(world).digest, before, 'rendering is read-only');
  assert.deepEqual(world.kingdoms.map(({ session }) => session.random.draws), draws);
  console.log('Seven Kingdoms world: PASS seven-hold map with hold boxes, framed local view with its dashboard, legend, world report cards and the five market tabs at 80x24, 120x40 and 190x60, read-only');
}

// The world drawn around a colony in the local view is in the colony's season and at its hour: its colours
// change with the season, and at night it darkens like the colony (none of it without a presentation clock); it is
// drawn in the colony's own look (the cartography, E282).
function surroundingsContracts(baseConfig) {
  const config = structuredClone(baseConfig);
  // A short day, so the night falls within a few ticks of play: dusk at 100, night from 110 to 160.
  Object.assign(config.display.day_night, { enabled: true, seasonal: { enabled: false }, day_ticks: 100, night_ticks: 50, transition_ticks: 10,
    min_cycle_seconds: 0 });
  config.display.mapInset.enabled = false; // The map cells only: the dashboard has contracts of its own.
  const locations = autoAtlasSites(createWorldAtlas(config, 101), 2);
  const world = createWorld(config, { seed: 101, controller: 'council', preset: 'atlas', locations });
  const time = { paused: false, delayMs: 200, ticksPerFrame: 1, effectiveLabel: '1x' };
  // The map's cells, without the frame's two sides.
  const cellsOf = (text) => text.split('\n').slice(2, -2).map((line) => (line.replace(/(?:\x1b\[[0-9;]*m)+$/, '').match(/(?:\x1b\[[0-9;]*m)*[^\x1b]/gu) || []).slice(1, -1));
  // Cells outside the colony's own map (the colony's cells carry the frame's extra reset).
  const around = (text) => cellsOf(text).flatMap((row) => row.filter((cell) => !cell.startsWith('\x1b[0m\x1b[0m')));
  const draw = (nowMs) => renderKingdomsFrame(world, { local: true, selected: 0, time }, config, 160, 48, nowMs);
  const first = around(draw(undefined));
  assert(first.length > 500, 'the local view shows the world around the colony');
  advanceWorld(world, 130);
  const later = around(draw(undefined));
  assert.equal(later.length, first.length);
  assert(later.some((cell, index) => cell !== first[index]), 'the surroundings change colour with the season');
  // No night without a presentation clock: the surroundings as they are with day and night off.
  const dayNightConfigs = [config, ...world.kingdoms.map(({ session }) => session.config)].map((c) => c.display.day_night);
  dayNightConfigs.forEach((settings) => { settings.enabled = false; });
  const daylight = around(draw(undefined));
  dayNightConfigs.forEach((settings) => { settings.enabled = true; });
  assert.deepEqual(later, daylight, 'no night without a presentation clock');
  // The night alone: the weather's clouds would shade the night backgrounds (checked below).
  const weatherConfigs = [config, ...world.kingdoms.map(({ session }) => session.config)].map((c) => c.display.weather_effects);
  weatherConfigs.forEach((settings) => { settings.enabled = false; });
  const night = draw(1000);
  weatherConfigs.forEach((settings) => { settings.enabled = true; });
  const nightBackground = (cell) => (/48;2;([\d;]+)m/.exec(cell) || [])[1];
  const outside = around(night).map(nightBackground);
  assert(outside.every(Boolean), 'every cell around the colony is darkened at night');
  const inside = cellsOf(night).flat().filter((cell) => cell.startsWith('\x1b[0m\x1b[0m')).map(nightBackground);
  assert(inside.filter(Boolean).length > 0, 'the colony itself is darkened at night');
  // The surroundings are drawn in the colony's own look (E282): their unlit land shares the colony's night background
  // (water, marsh and beach keep a little of their tint, as on the colony's map).
  const counts = new Map();
  for (const background of outside) counts.set(background, (counts.get(background) || 0) + 1);
  const [land] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  assert(inside.includes(land), 'the colony\'s unlit land and its surroundings match');
  // The water around the colony is still (E278); the colony's weather falls on the surroundings, on the
  // presentation clock only.
  const glyphOf = (cell) => cell.replace(/\x1b\[[0-9;]*m/g, '');
  const still = around(draw(undefined));
  assert.deepEqual(around(draw(undefined)), still, 'the surroundings are still without a clock');
  const { state } = world.kingdoms[0].session;
  const weather = state.weather;
  state.weather = { ...weather, type: 'clear', duration: 200, ticksRemaining: 100 };
  const [early, late] = [around(draw(1000)), around(draw(1700))];
  state.weather = weather;
  assert.deepEqual(late, early, 'the water around the colony moves with the clock');
  if (config.display.weather_effects.style === 'particles') {
    state.weather = { ...weather, type: 'rain' };
    const { glyph } = config.display.weather_effects.types.rain;
    const rainy = around(draw(1000));
    state.weather = weather;
    assert(rainy.filter((cell) => glyphOf(cell) === glyph).length > rainy.length * 0.005, 'rain falls around the colony');
    assert(!still.some((cell) => glyphOf(cell) === glyph), 'no rain drawn without a clock');
  } else {
    // The atmosphere: a storm's clouds over the surroundings by day, backgrounds only, gone by night (the night keeps
    // its own even backgrounds), still without a clock.
    const nightConfigs = [config, ...world.kingdoms.map(({ session }) => session.config)].map((c) => c.display.day_night);
    const storm = () => {
      state.weather = { ...weather, type: 'clear', duration: 200, ticksRemaining: 100 };
      const fair = around(draw(1000));
      state.weather = { ...weather, type: 'storm', duration: 200, ticksRemaining: 100 };
      const stormy = around(draw(1000));
      state.weather = weather;
      return [fair, stormy];
    };
    const [fairNight, stormyNight] = storm();
    assert.deepEqual(stormyNight, fairNight, 'the storm\'s clouds shade the surroundings at night');
    nightConfigs.forEach((settings) => { settings.enabled = false; });
    const [fair, stormy] = storm();
    nightConfigs.forEach((settings) => { settings.enabled = true; });
    state.weather = { ...weather, type: 'storm', duration: 200, ticksRemaining: 100 };
    const stormStill = around(draw(undefined));
    state.weather = weather;
    assert(stormy.every((cell, index) => glyphOf(cell) === glyphOf(fair[index])), 'the storm changed a glyph around the colony');
    assert(stormy.filter((cell, index) => cell !== fair[index]).length > stormy.length * 0.1, 'the storm\'s clouds shade the surroundings');
    assert.deepEqual(stormStill, still, 'weather drawn around the colony without a clock');
  }
  console.log('Seven Kingdoms world: PASS local-view surroundings follow the colony\'s season, night, water and weather');
}

// Menu -> seven-hold World map -> play, save, report -> leave (saved) -> menu Continue -> same world ->
// archive delete; no listener survives any screen.
// The Classic panels of the hold in view (h Colony Report, e Event Log, i dwarf sheets, w Warrior League,
// g Explorers' Guild) over its map at three sizes in both languages: framed inside the map, their keys and
// the next hold's in the bottom border, Esc (and a guild profile's Backspace) closing them, keys they have no
// use for left to the world view, the dwarf sheets following the view to another hold, the market, report
// and legend closing them; never a colony change or a Math.random draw.
function holdPanelContracts() {
  const panels = [
    ['h', 'telemetryPanel', { en: /Overview +Economy +People/, it: /Panoramica +Economia +Popolo/ }],
    ['e', 'eventLog', { en: /NODEDWARVES EVENT LOG/, it: /REGISTRO EVENTI DI NODEDWARVES/ }],
    ['i', 'inspect', { en: /OF [A-Z]+ ?\)|\(/, it: /\(/ }],
    ['w', 'warriorPanel', { en: /NODEDWARVES WARRIOR LEAGUE/, it: /LEGA DEI GUERRIERI DI NODEDWARVES/ }],
    ['g', 'guildPanel', { en: /EXPLORERS' GUILD/, it: /GILDA DEGLI ESPLORATORI/ }],
  ];
  for (const language of ['en', 'it']) {
    const config = configForTests(language);
    const close = language === 'en' ? 'Close' : 'Chiudi';
    const world = createWorld(config, { seed: 101, controller: 'council', preset: 'atlas', locations: sevenSites(config, 101) });
    advanceWorld(world, 300);
    const before = worldDigest(world).digest;
    const draws = world.kingdoms.map(({ session }) => session.random.draws);
    const random = Math.random;
    Math.random = () => { throw new Error('Math.random in a hold panel'); };
    try {
      for (const [columns, rows] of [[80, 23], [120, 39], [180, 55]]) {
        const size = { width: columns - 2, height: rows - 2 };
        const time = { paused: true, effectiveLabel: '1x' };
        const draw = (ui, selected = 2) => stripAnsi(renderKingdomsFrame(world,
          { local: true, selected, time, holdPanel: openHoldPanel(ui) ? { ui, ...size } : null }, config, columns, rows, 0));
        const press = (ui, key, selected = 2) => kingdomPanelKey(world, selected, ui, key, size);
        const plain = draw({});
        for (const [key, kind, title] of panels) {
          const opened = press({}, key);
          assert(opened.used && openHoldPanel(opened.ui) === kind, `${key} opens ${kind}`);
          const drawn = draw(opened.ui);
          assertFits(drawn, columns, rows);
          const lines = drawn.split('\n');
          const body = lines.slice(1, -1).join('\n');
          assert(lines.slice(1, -1).every((line) => line.startsWith('║') && line.endsWith('║')), `${kind} inside the map frame`);
          assert.match(body, /╔═+ ◆ ═+╗/, `${kind} framed at ${columns}x${rows} (${language})`);
          assert.match(body, title[language], `${kind} title at ${columns}x${rows} (${language})`);
          assert.notEqual(drawn, plain);
          assert.match(lines.at(-1), new RegExp(`${key}\\]? +${close}`), `${kind} closing key in the key bar`);
          assert(!/Enter/.test(lines.at(-1)) || kind === 'guildPanel', `${kind}: no Enter without a use`);
          assert.equal(press(opened.ui, ' ').used, false, 'Space stays with the world view');
          assert.equal(press(opened.ui, '\t').used, false, 'Tab stays with the world view');
          const closed = press(opened.ui, '\x1b');
          assert(closed.used && openHoldPanel(closed.ui) === null, `Esc closes ${kind}`);
          assert.equal(press(opened.ui, key).ui[kind].open, false, `${key} closes ${kind}`);
          assert.equal(openHoldPanel(closeHoldPanels(structuredClone(opened.ui))), null);
        }
        // Inside the panels: the report's pages, the Event Log's filter, the next dwarf, a guild profile.
        const report = press(press({}, 'h').ui, '\x1b[C');
        assert.equal(report.ui.telemetryPanel.page, 1);
        const log = press(press({}, 'e').ui, 'f');
        assert.equal(log.ui.eventLog.filter, 'drama');
        const sheets = press({}, 'i');
        assert.equal(press(sheets.ui, '\x1b[C').ui.inspect.index, 1);
        assert.equal(press(sheets.ui, '\x1b[A').used, false, 'the sheets leave up and down to the world view');
        const profile = press(press({}, 'g').ui, '\r');
        assert(profile.ui.guildPanel.detail, 'Enter opens a guild mission profile');
        assert.match(draw(profile.ui).split('\n').at(-1), language === 'en' ? /Esc +Back/ : /Esc/);
        const board = press(profile.ui, '\x7f');
        assert(board.used && board.ui.guildPanel.open && !board.ui.guildPanel.detail, 'Backspace back to the board');
        // The dwarf sheets follow the view to the next hold.
        const moved = press(sheets.ui, 'retarget', 3);
        assert.deepEqual(moved.ui.inspect.ids, getSpawnOrderedIds(world.kingdoms[3].session.state.dwarves));
        assert.equal(moved.ui.inspect.index, 0);
        assert.match(draw(moved.ui, 3).split('\n')[0], new RegExp(world.kingdoms[3].name));
      }
    } finally {
      Math.random = random;
    }
    assert.equal(worldDigest(world).digest, before, 'hold panels are read-only');
    assert.deepEqual(world.kingdoms.map(({ session }) => session.random.draws), draws);
  }
  console.log('Seven Kingdoms world: PASS hold panels (report, events, dwarves, league, guild) over the local view at 80x24, 120x40 and 180x56 in English and Italian, keys, Esc, next hold, read-only, RNG-free');
}

async function flowContracts(directory) {
  const config = configForTests('it');
  const classic = { ...getSaveSettings(config), directory };
  const settings = getWorldSaveSettings(config, classic);
  const menu = (options = {}) => {
    const term = terminal();
    const choice = showStartMenu(config, classic, { input: term.input, output: term.output, previews: false,
      drawSeed: () => 101, ...options });
    return { term, choice };
  };
  const first = menu();
  first.term.key('k');
  assert.match(first.term.frame(), /Continua mondo/);
  first.term.key('\x1b[A\r'); // Continue without a saved world explains why and stays on the screen.
  assert.match(first.term.frame(), /Nessun mondo salvato/);
  first.term.key('\x1b[B'); // Back on New world.
  first.term.key('\x1b[B\x1b[C'); // Kind of world: the realm reborn -> seven colonies.
  assert.match(first.term.frame(), /Sette colonie/);
  first.term.key('\x1b[B\x1b[B\r'); // Scenario: Balanced -> Regional crisis.
  assert.match(first.term.frame(), /Scenario +Crisi regionale/);
  first.term.key('\x1b[A\x1b[A\x1b[A\r');
  assert.match(first.term.frame(), /MAPPA DEL MONDO/);
  assert.match(first.term.frame(), / 1\/7 +1 +Ironhold/);
  first.term.key('\r');
  assert.match(first.term.frame(), / 2\/7 +2 +Stonepeak/, 'Enter marks the suggested site');
  first.term.key('a');
  assert.match(first.term.frame(), /Tutte le 7 rocche hanno un sito/);
  assert.match(first.term.frame(), /Enter +fonda il mondo/);
  first.term.key('\x7f');
  assert.match(first.term.frame(), / 7\/7 +7 +Bloodstone/);
  first.term.key('\r\r');
  const choice = await first.choice;
  first.term.clean();
  assert.equal(choice.spec.preset, 'atlas');
  assert.equal(choice.spec.scenario, 'regional_crisis');
  assert.equal(choice.spec.kind, 'colonies');
  assert.equal(choice.spec.locations.length, 7);

  const world = createWorld(config, choice.spec);
  saveWorld(world, settings, config, 'start');
  const live = terminal();
  const playing = playKingdoms(world, config, { ...live, saveSettings: settings });
  try {
    assert.match(live.frame(), /Ironhold · Vista locale/);
    live.key('...');
    live.key('s');
    for (let wait = 0; wait < 100 && !/Mondo salvato al tick 3/.test(live.frame()); wait += 1) await delay(20);
    assert.match(live.frame(), /Mondo salvato al tick 3/);
    live.key('r');
    assert.match(live.frame(), /Rapporto del mondo/);
    assert.match(live.frame(), /╔═ +1 +Ironhold ═+╗/);
    // ← wraps to the last hold's card and keeps it in view; Enter visits that hold.
    live.key('\x1b[D');
    await delay(120);
    assert.match(live.frame(), /╔═ +7 +Bloodstone ═+╗/);
    live.key('\r');
    assert.match(live.frame(), /Bloodstone · Vista locale/);
    live.key('r');
    live.key('\x1b');
    await delay(120);
    assert.match(live.frame(), /Bloodstone · Vista locale/);
    live.key('\x1b');
    await delay(120);
    assert.match(live.frame(), /Mappa del mondo/);
    // From the overview, h opens the selected hold's Colony Report, which follows Tab to the next hold; Esc
    // closes it and keeps the hold in view; e opens the Event Log, and the world report (r) takes its place.
    live.key('h');
    assert.match(live.frame(), /Bloodstone · Vista locale/);
    assert.match(live.frame(), /Panoramica +Economia/);
    live.key('\t');
    assert.match(live.frame(), /Ironhold · Vista locale/);
    assert.match(live.frame(), /Panoramica +Economia/);
    live.key('\x1b');
    await delay(120);
    assert.doesNotMatch(live.frame(), /Panoramica +Economia/);
    assert.match(live.frame(), /Ironhold · Vista locale/);
    live.key('e');
    assert.match(live.frame(), /REGISTRO EVENTI DI NODEDWARVES/);
    live.key('r');
    assert.match(live.frame(), /Rapporto del mondo/);
    assert.doesNotMatch(live.frame(), /REGISTRO EVENTI DI NODEDWARVES/);
    live.key('\x1b');
    await delay(120);
    live.key('\x1b');
    await delay(120);
    assert.match(live.frame(), /^╔═ Mappa del mondo/);
    live.key('.');
    live.key('\x1b');
    await delay(120);
    assert.match(live.frame(), /Premi ancora Esc per salvare e uscire/);
    live.key('\x1b');
    assert.equal(await playing, 'back');
    live.clean();
  } finally {
    live.key('q');
    await playing;
  }
  const saved = worldDigest(world).digest;
  assert.equal(world.tick, 4);

  const second = menu({ initialScreen: 'kingdoms', kingdomsDraft: world.spec });
  assert.match(second.term.frame(), /► Continua mondo/);
  assert.match(second.term.frame(), /7 rocche su 7 resistono ancora/);
  second.term.key('\r');
  const resume = await second.choice;
  second.term.clean();
  assert.equal(resume.action, 'load');
  const loaded = loadWorld(resume.filePath, settings, config);
  assert.equal(loaded.world.id, world.id);
  assert.equal(worldDigest(loaded.world).digest, saved);

  // The home screen's Continue resumes the latest game of either kind: here the world just saved.
  const home = menu();
  assert.match(home.term.frame(), /► Continua[^\n]*Sette Regni/);
  assert.match(home.term.frame(), /mondo dei Sette Regni \d+, salvato/);
  home.term.key('c');
  const homeResume = await home.choice;
  home.term.clean();
  assert.equal(homeResume.action, 'load');
  assert.equal(homeResume.filePath, resume.filePath);

  const third = menu({ initialScreen: 'kingdoms' });
  third.term.key('\x1b[A\r'); // Wraps to the World archive, the last row.
  assert.match(third.term.frame(), /ARCHIVIO DEI MONDI|Archivio dei mondi/i);
  third.term.key('d');
  assert.match(third.term.frame(), /D di nuovo elimina/);
  third.term.key('d');
  assert.match(third.term.frame(), /eliminato/);
  assert.equal(listSavedWorlds(settings, config).length, 0);
  third.term.key('q');
  assert.equal(await third.choice, null);
  third.term.clean();
  console.log('Seven Kingdoms world: PASS menu, seven-site picker, save on S and on leaving, Continue, archive deletion, no leftover listeners');
}

async function main() {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === '--full'));
  const config = configForTests();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-kingdoms-world-'));
  try {
    // With TEST_SHARD (scripts/test/shard.js) each process runs only its own sections.
    await runSections([
      ['generation', () => generationContracts(config, args.length > 0), 5.5],
      ['network', () => networkContracts(), 0.1],
      ['render', () => renderContracts(config), 2.9],
      ['hold panels', () => holdPanelContracts(), 6.8],
      ['surroundings', () => surroundingsContracts(config), 1.3],
      ['resume', () => resumeContracts(config, directory), 15],
      ['persistence', () => persistenceContracts(config, saveFixture(config, directory)), 5],
      ['flow', () => flowContracts(directory), 4.3],
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
