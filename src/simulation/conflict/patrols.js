'use strict';

// Guard patrols (`raids.patrols`, off until measured; only with raids of place, `raids.spatial`, on): in the
// raid seasons (`raids.seasonNames`, once raids can come) a share of the able guards leaves its work to walk the
// colony's exposed work areas: blocks of `areaCell` cells where `minWorkers` or more dwarves work beyond
// `villageRadius` of every village centre, the busiest first and a block a watchtower covers counted at
// `towerWeight`. The guards walk in groups of `groupSize` (pairs), the strongest groups (the Warrior League's
// rating) on the busiest areas: the group's leader walks round its area within `radius` and the others keep beside
// it. In a raid a guard runs at the nearest beast within `alertRange` and fights it, and a beast striking a dwarf
// within `shieldRadius` of a guard meets the guard instead (`interceptStrike`). Every other patrolling guard within
// `fight.helpRange` of the beast (at most `groupSize - 1`) fights beside it. A guard alone wins with
// `fight.base + fight.ratingWeight x rating` (within `fight.min`-`fight.max`), several win unless every one of them
// fails: the beast is slain. A lost fight kills the guard who took it with `fight.guardDeath` (a surface-raid death,
// avoidable); otherwise the guard is wounded as in the League's tournaments (severity by
// `warriors.tournaments.consequences.severity_weights`, healing `recovery_ticks`), leaves the patrol and heals; with
// no League it is stunned `fight.stunTicks`.
// Out of the raid seasons the patrols end and the guards go back to work. Kept on the dwarves (`dwarf.patrol`) and in
// `state.patrols` (counts), both only with the switch on.

const { recordDeaths } = require('../people/deaths');
const { isAdult } = require('../people/life_stages');
const { moveTowardsStep, moveWithDetour, worldStepsThisTick } = require('../people/movement');
const { isWalkableTile } = require('../land/terrain');
const { emitSecondaryEvent, buildSecondaryActor, buildSecondaryLocation } = require('../narrative/secondary_events');
const { ensureDwarfWarriorState, setWarriorInjuryState } = require('./warriors');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// A guard's steps towards a beast or its leader this tick, stopping beside it (one step, more on a large world).
function stepTowards(dwarf, target, runtime, state, config) {
  const steps = worldStepsThisTick(state, config, runtime);
  for (let step = 0; step < steps && Math.abs(target.x - dwarf.x) + Math.abs(target.y - dwarf.y) > 1; step += 1) {
    moveTowardsStep(dwarf, target, runtime, state, config);
  }
}

// The `raids.patrols` settings.
function getPatrolSettings(config) {
  const raids = (config && config.raids) || {};
  const raw = raids.patrols || {};
  const fight = raw.fight || {};
  return {
    enabled: raids.enabled === true && raw.enabled === true && Boolean(raids.spatial && raids.spatial.enabled === true),
    share: clamp(num(raw.share), 0, 1),
    replanTicks: Math.max(1, Math.floor(num(raw.replanTicks))),
    areaCell: Math.max(1, Math.floor(num(raw.areaCell))),
    minWorkers: Math.max(1, Math.floor(num(raw.minWorkers))),
    villageRadius: Math.max(0, num(raw.villageRadius)),
    towerWeight: clamp(num(raw.towerWeight), 0, 1),
    radius: Math.max(1, Math.floor(num(raw.radius))),
    alertRange: Math.max(0, Math.floor(num(raw.alertRange))),
    shieldRadius: Math.max(0, Math.floor(num(raw.shieldRadius))),
    groupSize: Math.max(1, Math.floor(num(raw.groupSize))),
    fight: {
      base: clamp(num(fight.base), 0, 1),
      ratingWeight: clamp(num(fight.ratingWeight), 0, 1),
      min: clamp(num(fight.min), 0, 1),
      max: clamp(num(fight.max), 0, 1),
      guardDeath: clamp(num(fight.guardDeath), 0, 1),
      helpRange: Math.max(0, Math.floor(num(fight.helpRange))),
      stunTicks: Math.max(0, Math.floor(num(fight.stunTicks))),
    },
    seasons: Array.isArray(raids.seasonNames) ? raids.seasonNames.map(String) : [],
    minTick: Math.max(0, num(raids.minTick)),
    minPopulation: Math.max(0, num(raids.minPopulation)),
  };
}

function patrolStats(state) {
  if (!state.patrols || typeof state.patrols !== 'object') {
    state.patrols = { guards: 0, areas: 0, fights: 0, slain: 0, fallen: 0, wounded: 0, stunned: 0, shielded: 0, helped: 0 };
  }
  return state.patrols;
}

function onUnderrealm(dwarf) {
  return Boolean(dwarf.underrealmDuty && dwarf.underrealmDuty.active !== false);
}

// A guard able to patrol: an adult of the guards on the map, well, not studying and not injured.
function canPatrol(dwarf, config) {
  if (dwarf.caste !== 'guards' || !isAdult(dwarf, config)) return false;
  if (dwarf.sick || dwarf.scholar || dwarf.expedition || dwarf.guildPartyId || dwarf.tradeCaravanId || onUnderrealm(dwarf)) return false;
  const warrior = dwarf.warrior;
  return !(warrior && (warrior.retired === true || (warrior.injury && num(warrior.injury.recoveryTicks) > 0)));
}

function rating(dwarf) {
  return clamp(num(dwarf.warrior && dwarf.warrior.rating), 0, 1);
}

// The exposed work areas: blocks where `minWorkers` or more dwarves with a job stand beyond `villageRadius` of every
// village centre, weighted by their workers (a block within a watchtower's range by `towerWeight`), busiest first.
function workAreas(state, settings, config) {
  const centres = (state.villages || []).map((village) => village.center).filter(Boolean);
  const towers = (state.structures || []).filter((structure) => structure.type === 'watchtower');
  const range = num(config.structures && config.structures.watchtower && config.structures.watchtower.raid && config.structures.watchtower.raid.range);
  const blocks = new Map();
  for (const dwarf of state.dwarves) {
    if (!dwarf.job || dwarf.patrol || dwarf.guildPartyId || dwarf.tradeCaravanId || dwarf.expedition || onUnderrealm(dwarf)) continue;
    const near = centres.some((centre) => Math.abs(centre.x - dwarf.x) + Math.abs(centre.y - dwarf.y) <= settings.villageRadius);
    if (near) continue;
    const bx = Math.floor(dwarf.x / settings.areaCell);
    const by = Math.floor(dwarf.y / settings.areaCell);
    const key = `${bx},${by}`;
    const block = blocks.get(key) || { bx, by, workers: 0, sx: 0, sy: 0 };
    block.workers += 1;
    block.sx += dwarf.x;
    block.sy += dwarf.y;
    blocks.set(key, block);
  }
  const areas = [];
  for (const block of blocks.values()) {
    if (block.workers < settings.minWorkers) continue;
    const x = Math.round(block.sx / block.workers);
    const y = Math.round(block.sy / block.workers);
    const covered = towers.some((tower) => Math.abs(tower.x - x) + Math.abs(tower.y - y) <= range);
    areas.push({ x, y, workers: block.workers, weight: block.workers * (covered ? settings.towerWeight : 1) });
  }
  areas.sort((a, b) => b.weight - a.weight || a.y - b.y || a.x - b.x);
  return areas.filter((area) => area.weight > 0);
}

function endPatrol(dwarf) {
  delete dwarf.patrol;
}

// Per tick, before the work plan: in the raid seasons send the strongest share of the able guards to the exposed
// work areas (replanned every `replanTicks`), out of them call every patrol home.
function updatePatrols(state, config) {
  const settings = getPatrolSettings(config);
  if (!settings.enabled) return;
  const season = state.season && state.season.name;
  const open = settings.seasons.includes(season) && num(state.tick) >= settings.minTick
    && state.dwarves.length >= settings.minPopulation;
  const stats = patrolStats(state);
  if (!open) {
    for (const dwarf of state.dwarves) if (dwarf.patrol) endPatrol(dwarf);
    stats.guards = 0;
    stats.areas = 0;
    return;
  }
  for (const dwarf of state.dwarves) if (dwarf.patrol && !canPatrol(dwarf, config)) endPatrol(dwarf);
  if (num(state.tick) % settings.replanTicks !== 0 && state.dwarves.some((dwarf) => dwarf.patrol)) return;
  const guards = state.dwarves.filter((dwarf) => canPatrol(dwarf, config))
    .sort((a, b) => rating(b) - rating(a) || String(a.id).localeCompare(String(b.id)));
  const count = Math.floor(guards.length * settings.share);
  for (const dwarf of guards) if (dwarf.patrol) endPatrol(dwarf);
  const areas = count > 0 ? workAreas(state, settings, config) : [];
  stats.guards = 0;
  stats.areas = 0;
  if (!areas.length) return;
  const groups = Math.floor(count / settings.groupSize);
  stats.areas = Math.min(areas.length, groups);
  for (let i = 0; i < groups * settings.groupSize; i += 1) {
    const guard = guards[i];
    const group = Math.floor(i / settings.groupSize);
    const area = areas[group % areas.length];
    const leader = guards[group * settings.groupSize];
    if (guard.job) {
      state.jobs = state.jobs.filter((job) => job.id !== guard.job.id);
      guard.job = null;
    }
    guard.patrol = { x: area.x, y: area.y, wx: null, wy: null, stun: 0, leader: guard === leader ? null : leader.id };
    stats.guards += 1;
  }
}

// A waypoint round the patrol's area: a walkable cell within `radius` of its centre.
function nextWaypoint(state, runtime, patrol, settings) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const x = clamp(patrol.x + Math.floor((Math.random() * 2 - 1) * settings.radius), 0, runtime.gridWidth - 1);
    const y = clamp(patrol.y + Math.floor((Math.random() * 2 - 1) * settings.radius), 0, runtime.gridHeight - 1);
    if (isWalkableTile(state, x, y)) return { x, y };
  }
  return { x: patrol.x, y: patrol.y };
}

function tellPatrol(state, config, dwarf, kind) {
  const messages = {
    slain: `Patrol: ${dwarf.id} slew a raiding beast`,
    fallen: `Patrol: ${dwarf.id} fell fighting a raiding beast`,
    wounded: `Patrol: ${dwarf.id} was wounded fighting a raiding beast`,
  };
  emitSecondaryEvent(state, config, {
    type: `raid.patrol_${kind}`,
    category: 'combat',
    message: messages[kind],
    actors: [buildSecondaryActor('dwarf', dwarf.id, 'primary')],
    location: buildSecondaryLocation(dwarf),
    causes: [{ kind: 'threshold', ref: 'raids.patrols.fight', metric: 'fight', value: kind }],
    consequences: kind === 'fallen'
      ? [{ kind: 'status', targetKind: 'dwarf', targetId: dwarf.id, metric: 'alive', value: false, unit: null }]
      : [],
    source: 'raids',
    tags: ['raid', 'patrol'],
  });
}

function chanceOf(guard, fight) {
  return clamp(fight.base + fight.ratingWeight * rating(guard), fight.min, fight.max);
}

// A lost fight not fatal: a wound as in the League's tournaments (the guard leaves the patrol to heal), or a stun
// when the League keeps no state for the guard.
function woundGuard(state, config, guard, settings) {
  const stats = patrolStats(state);
  const consequences = (((config.warriors || {}).tournaments || {}).consequences) || {};
  const weights = consequences.severity_weights || {};
  const ticks = consequences.recovery_ticks || {};
  const warrior = config.warriors && config.warriors.enabled === true ? ensureDwarfWarriorState(guard, config) : null;
  const names = Object.keys(weights).filter((name) => num(weights[name]) > 0 && num(ticks[name]) > 0);
  if (!warrior || !names.length) {
    stats.stunned += 1;
    guard.patrol.stun = settings.fight.stunTicks;
    return 'stunned';
  }
  const total = names.reduce((sum, name) => sum + num(weights[name]), 0);
  let roll = Math.random() * total;
  let severity = names[names.length - 1];
  for (const name of names) {
    roll -= num(weights[name]);
    if (roll < 0) { severity = name; break; }
  }
  setWarriorInjuryState(warrior, severity, num(ticks[severity]), num(state.tick), 'patrol');
  stats.wounded += 1;
  endPatrol(guard);
  tellPatrol(state, config, guard, 'wounded');
  return 'wounded';
}

// A guard fights a beast with every other patrolling guard within `helpRange` of it (at most `groupSize - 1`): won
// unless every one of them fails, the beast is slain; lost, the guard who took the fight dies with `guardDeath` or
// is wounded.
function fightBeast(state, config, guard, beast, settings) {
  const stats = patrolStats(state);
  stats.fights += 1;
  const fight = settings.fight;
  const away = (dwarf) => Math.abs(dwarf.x - beast.x) + Math.abs(dwarf.y - beast.y);
  const helpers = state.dwarves
    .filter((dwarf) => dwarf !== guard && dwarf.patrol && !(dwarf.patrol.stun > 0) && away(dwarf) <= fight.helpRange)
    .sort((a, b) => away(a) - away(b) || String(a.id).localeCompare(String(b.id)))
    .slice(0, Math.max(0, settings.groupSize - 1));
  if (helpers.length) stats.helped += 1;
  const lose = [guard, ...helpers].reduce((product, dwarf) => product * (1 - chanceOf(dwarf, fight)), 1);
  if (Math.random() < 1 - lose) {
    beast.dead = true;
    stats.slain += 1;
    tellPatrol(state, config, guard, 'slain');
    return 'slain';
  }
  if (Math.random() < fight.guardDeath) {
    stats.fallen += 1;
    recordDeaths(state, 'raid', 1);
    if (state.raidStats) state.raidStats.deaths = num(state.raidStats.deaths) + 1;
    if (state.raid) state.raid.victims = [...(state.raid.victims || []), guard];
    state.dwarves = state.dwarves.filter((dwarf) => dwarf !== guard);
    state.jobs = state.jobs.filter((job) => job.dwarfId !== guard.id);
    tellPatrol(state, config, guard, 'fallen');
    return 'fallen';
  }
  return woundGuard(state, config, guard, settings);
}

// Called by a beast about to strike `prey`: a patrolling guard within `shieldRadius` of the prey, not stunned, meets
// the beast instead. True when a guard took the fight.
function interceptStrike(state, config, beast, prey) {
  const settings = getPatrolSettings(config);
  if (!settings.enabled) return false;
  let guard = null;
  let best = Infinity;
  for (const dwarf of state.dwarves) {
    if (!dwarf.patrol || dwarf.patrol.stun > 0) continue;
    const distance = Math.abs(dwarf.x - prey.x) + Math.abs(dwarf.y - prey.y);
    if (distance <= settings.shieldRadius && distance < best) { best = distance; guard = dwarf; }
  }
  if (!guard) return false;
  patrolStats(state).shielded += 1;
  fightBeast(state, config, guard, beast, settings);
  return true;
}

// A patrolling guard's tick: stunned, it waits; in a raid it runs at the nearest beast within `alertRange` and fights
// it when beside it; otherwise it walks round its area.
function handlePatrol(dwarf, state, config, runtime) {
  const settings = getPatrolSettings(config);
  const patrol = dwarf.patrol;
  if (!settings.enabled || !patrol) return false;
  if (patrol.stun > 0) { patrol.stun -= 1; return true; }
  const raid = state.raid;
  if (raid && raid.active) {
    let beast = null;
    let best = Infinity;
    for (const candidate of raid.beasts || []) {
      if (candidate.dead) continue;
      const distance = Math.abs(candidate.x - dwarf.x) + Math.abs(candidate.y - dwarf.y);
      if (distance <= settings.alertRange && distance < best) { best = distance; beast = candidate; }
    }
    if (beast) {
      if (best <= 1) fightBeast(state, config, dwarf, beast, settings);
      else stepTowards(dwarf, beast, runtime, state, config);
      return true;
    }
  }
  const leader = patrol.leader ? state.dwarves.find((other) => other.id === patrol.leader && other.patrol) : null;
  if (leader) {
    stepTowards(dwarf, leader, runtime, state, config);
    return true;
  }
  if (patrol.wx === null || (dwarf.x === patrol.wx && dwarf.y === patrol.wy)) {
    const waypoint = nextWaypoint(state, runtime, patrol, settings);
    patrol.wx = waypoint.x;
    patrol.wy = waypoint.y;
  }
  moveWithDetour(dwarf, patrol.wx, patrol.wy, runtime, state, config, `patrol:${patrol.wx},${patrol.wy}`);
  return true;
}

module.exports = { getPatrolSettings, updatePatrols, handlePatrol, interceptStrike, workAreas };
