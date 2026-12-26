#!/usr/bin/env node
'use strict';

// Raids of place and guard patrols (`raids.spatial`, `raids.patrols`, off until measured). With the switches off a
// game keeps no patrol state and no beast hunts. The work areas: blocks with enough workers beyond the village radius,
// busiest first, a watchtower's cover weighted down. The patrol plan: in the raid seasons the strongest share of the
// able guards (by the Warrior League's rating) walks the busiest areas, off their jobs and out of the job pool, counted
// at work; out of the raid seasons the patrols end. A dwarf in danger runs to the nearest house with raids of place,
// and the alarm bell keeps the village's dwarves inside. On a seeded game with a raid every season: patrols only in the
// raid seasons, guards in pairs, beasts slain and guards fallen or wounded (a League injury, off patrol) within the
// fights, every raid death booked once (the colony's books and the raids' agree), the dwarves away from a beast's
// alarm range at work during a raid, the Event Log in English and Italian; the same seed plays the same raids.

const assert = require('assert/strict');
const { loadConfig } = require('../../src/config');
const { beforeStruggle } = require('./before_struggle');
const { buildRuntime } = require('../../src/runtime');
const { createInitialState } = require('../../src/state');
const { stepState } = require('../../src/simulation');
const { getPatrolSettings, updatePatrols, workAreas, interceptStrike } = require('../../src/simulation/conflict/patrols');
const { raidShelter, raidAlarm } = require('../../src/simulation/conflict/raids');
const { canWork, workforceState } = require('../../src/simulation/people/life_stages');
const { translateEventText } = require('../../src/render/event_text');

const SEED = 303;
const TICKS = 5000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The game's config with the two switches set; `busy` brings a raid every raid season from tick 800.
function gameConfig(on, busy = false) {
  const config = beforeStruggle(loadConfig());
  config.display.terrain = { ...(config.display.terrain || {}), seed: SEED };
  config.raids.spatial.enabled = on;
  config.raids.patrols.enabled = on;
  // The Merchants (game 4.1.0) change the seeded game; the patrols' fights are pinned on the game without them.
  for (const key of ['money', 'caravans', 'export', 'spending', 'house']) config.trade[key].enabled = false;
  if (busy) {
    config.raids.chance = { min: 1, max: 1 };
    config.raids.minSeasonsBetween = 0;
    config.raids.minTick = 800;
    config.raids.minPopulation = 10;
  }
  return config;
}

function play(config, ticks, onTick) {
  const original = Math.random;
  Math.random = mulberry32(SEED);
  try {
    const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
    const state = createInitialState(config, runtime);
    for (let t = 1; t <= ticks; t += 1) {
      stepState(state, config, runtime, null);
      if (onTick) onTick(state, t);
    }
    return { state, runtime };
  } finally {
    Math.random = original;
  }
}

function checkOff() {
  const config = gameConfig(false, true);
  assert.equal(getPatrolSettings(config).enabled, false, 'patrols off');
  const patrolsAlone = gameConfig(false, true);
  patrolsAlone.raids.patrols.enabled = true;
  assert.equal(getPatrolSettings(patrolsAlone).enabled, false, 'patrols need raids of place');
  const { state } = play(config, 2500, (s) => {
    assert.ok(!s.dwarves.some((dwarf) => dwarf.patrol), 'no dwarf on patrol with the switches off');
  });
  assert.equal(state.patrols, undefined, 'and no patrol books');
}

// Work areas and the patrol plan on a small synthetic colony.
function checkPlan() {
  const config = gameConfig(true);
  const settings = getPatrolSettings(config);
  const far = settings.villageRadius + settings.areaCell * 2;
  const worker = (id, x, y) => ({ id, x, y, job: { id: `j${id}` }, ageTicks: 100000, caste: 'providers' });
  const guard = (id, rating) => ({ id, x: 1, y: 1, ageTicks: 100000, caste: 'guards', warrior: { rating }, job: { id: `g${id}` } });
  const busy = Array.from({ length: settings.minWorkers + 2 }, (_, i) => worker(`a${i}`, far, far + (i % 2)));
  const quiet = Array.from({ length: settings.minWorkers }, (_, i) => worker(`b${i}`, far + settings.areaCell * 3, far));
  const home = Array.from({ length: 6 }, (_, i) => worker(`c${i}`, 1, 1));
  const guards = [guard('g1', 0.2), guard('g2', 0.9), guard('g3', 0.5), guard('g4', 0.1)];
  const state = {
    tick: settings.replanTicks * 100,
    season: { name: settings.seasons[0] },
    villages: [{ center: { x: 1, y: 1 } }],
    structures: [],
    dwarves: [...busy, ...quiet, ...home, ...guards],
    jobs: [...busy, ...quiet, ...home, ...guards].map((dwarf) => ({ id: dwarf.job.id, dwarfId: dwarf.id })),
  };
  const areas = workAreas(state, settings, config);
  assert.equal(areas.length, 2, 'two areas beyond the village radius, none at home');
  assert.ok(areas[0].workers > areas[1].workers, 'the busiest first');
  const covered = workAreas({ ...state, structures: [{ type: 'watchtower', x: areas[0].x, y: areas[0].y }] }, settings, config);
  assert.equal(covered[0].x, areas[1].x, 'a watchtower\'s cover weighs an area down');
  updatePatrols(state, config);
  const sent = guards.filter((dwarf) => dwarf.patrol);
  assert.equal(sent.length, Math.floor(guards.length * settings.share), 'the share of the able guards');
  assert.deepEqual(sent.map((dwarf) => dwarf.id).sort(), ['g2', 'g3'], 'the strongest by rating');
  assert.equal(guards.find((dwarf) => dwarf.id === 'g2').patrol.x, areas[0].x, 'the strongest to the busiest area');
  assert.equal(guards.find((dwarf) => dwarf.id === 'g3').patrol.leader, 'g2', 'in pairs behind the stronger guard');
  assert.equal(guards.find((dwarf) => dwarf.id === 'g3').patrol.x, areas[0].x, 'on the same area');
  for (const dwarf of sent) {
    assert.equal(dwarf.job, null, 'off its job');
    assert.ok(!state.jobs.some((job) => job.dwarfId === dwarf.id), 'its job removed');
    assert.equal(canWork(dwarf, config), false, 'out of the job pool');
    assert.equal(workforceState(dwarf, config), 'busy', 'counted at work');
  }
  state.season = { name: 'winter' };
  updatePatrols(state, config);
  assert.ok(!guards.some((dwarf) => dwarf.patrol), 'out of the raid seasons every patrol ends');
}

// The run from a beast: to the dwarf's own home in the old raids, to the nearest house with raids of place.
function checkShelter() {
  const houses = [{ id: 'h1', type: 'house', x: 2, y: 2 }, { id: 'h2', type: 'house', x: 40, y: 20 }];
  const state = { structures: houses };
  const dwarf = { id: 'd', x: 38, y: 19, homeId: 'h1' };
  assert.equal(raidShelter(state, gameConfig(false), dwarf).id, 'h1', 'the old raids: home');
  assert.equal(raidShelter(state, gameConfig(true), dwarf).id, 'h2', 'raids of place: the nearest house');
  const config = gameConfig(true);
  const bell = config.raids.spatial.bellRange;
  const raid = { active: true, beasts: [{ x: 70, y: 30 }] };
  const village = { structures: houses, villages: [{ center: { x: 2, y: 2 } }], raid };
  assert.equal(raidAlarm(village, config, { x: 2 + bell, y: 2 }), true, 'the alarm bell reaches the village');
  assert.equal(raidAlarm(village, config, { x: 3 + bell, y: 2 }), false, 'and no farther, with no beast near');
  assert.equal(raidAlarm(village, config, { x: 69, y: 30 }), true, 'a beast near raises the alarm');
}

// A fight by hand: a beast striking a dwarf meets the pair beside it; won, the beast is slain; lost and not fatal, the
// guard who took it is wounded as in the League (an injury healing off patrol).
function checkFight() {
  const config = gameConfig(true);
  const settings = getPatrolSettings(config);
  const make = () => {
    const guard = (id, x) => ({ id, x, y: 5, ageTicks: 100000, caste: 'guards', warrior: { rating: 0.5 }, patrol: { x, y: 5, stun: 0 } });
    return { tick: 900, dwarves: [guard('g1', 5), guard('g2', 6)], jobs: [], events: [], raid: { active: true, victims: [] }, raidStats: { deaths: 0 } };
  };
  const original = Math.random;
  try {
    let state = make();
    let beast = { x: 4, y: 5 };
    Math.random = () => 0;
    assert.ok(interceptStrike(state, config, beast, { x: 4, y: 6 }), 'the guard beside the prey takes the fight');
    assert.equal(beast.dead, true, 'won: the beast is slain');
    assert.equal(state.patrols.helped, 1, 'with the other guard of the pair beside it');
    state = make();
    beast = { x: 4, y: 5 };
    Math.random = () => 0.99;
    interceptStrike(state, config, beast, { x: 4, y: 6 });
    const wounded = state.dwarves.find((dwarf) => dwarf.id === 'g1');
    assert.ok(!beast.dead && wounded, 'lost and not fatal');
    assert.ok(wounded.warrior.injury && wounded.warrior.injury.recoveryTicks > 0 && wounded.warrior.injury.source === 'patrol', 'a League injury');
    assert.equal(wounded.patrol, undefined, 'off patrol to heal');
    assert.equal(state.patrols.wounded, 1, 'booked');
    assert.equal(settings.groupSize, 2, 'pairs');
  } finally {
    Math.random = original;
  }
}

function checkOn() {
  const config = gameConfig(true, true);
  const settings = getPatrolSettings(config);
  let patrolled = 0;
  let working = 0;
  const told = new Map();
  const { state } = play(config, TICKS, (s) => {
    for (const dwarf of s.dwarves) {
      const injury = dwarf.warrior && dwarf.warrior.injury;
      if (injury && injury.source === 'patrol' && Number(injury.recoveryTicks) > 0) {
        assert.ok(!dwarf.patrol, 'no wounded guard on patrol');
      }
    }
    for (const event of s.events || []) {
      const text = String(event.message || event);
      if (text.startsWith('Patrol:')) told.set(text, event);
    }
    const onPatrol = s.dwarves.filter((dwarf) => dwarf.patrol).length;
    if (!settings.seasons.includes(s.season.name)) assert.equal(onPatrol, 0, 'no patrol out of the raid seasons');
    patrolled += onPatrol;
    if (s.raid && s.raid.active) working += s.dwarves.filter((dwarf) => dwarf.job && !dwarf.patrol).length;
    assert.equal(Number(s.deathsByCause.raid || 0), Number((s.raidStats && s.raidStats.deaths) || 0), 'every raid death booked once');
  });
  const books = state.patrols;
  assert.ok(state.raidStats.count >= 3, `raids came (${state.raidStats.count})`);
  assert.ok(patrolled > 0, 'guards patrolled');
  assert.ok(working > 0, 'dwarves far from the beasts kept working during a raid');
  assert.ok(books.fights > 0, `guards fought (${JSON.stringify(books)})`);
  assert.equal(books.fights, books.slain + books.fallen + books.wounded + books.stunned, 'every fight slays, kills, wounds or stuns');
  assert.ok(told.size > 0, 'the Event Log tells the patrols\' fights');
  for (const [text, event] of told) {
    const italian = translateEventText(text, { ...config, display: { ...config.display, language: 'it' } }, event);
    assert.ok(italian.startsWith('Pattuglia:'), `and the Italian Event Log translates them: ${italian}`);
  }
}

function checkReplay() {
  const a = play(gameConfig(true, true), 2500).state;
  const b = play(gameConfig(true, true), 2500).state;
  assert.deepEqual(a.patrols, b.patrols, 'the same seed patrols the same way');
  assert.deepEqual(a.raidStats, b.raidStats, 'and plays the same raids');
}

checkOff();
checkPlan();
checkShelter();
checkFight();
checkOn();
checkReplay();
console.log('[patrols] contracts passed');
