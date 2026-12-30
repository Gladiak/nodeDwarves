'use strict';

// Game v2 task framework (STRATEGY.md G1): seasonal and economic work of the v2 systems (sowing,
// harvesting, herding, hunting from lodges, preserving, digging canals, ...) runs as ordinary dwarf
// jobs of type `task`, so the work is visible on the map: a dwarf walks to the target tile, works there
// for `workRemaining` ticks and the owning system completes it. Systems register a provider:
//   name: task family id (job.task)
//   demand(state, config, runtime) -> [{ key, target: {x, y}, workTicks, priority, data }]
//   resolve(state, config, job) -> {x, y} | null   (current target, null cancels the job)
//   complete(state, config, job, dwarf)           (effect of the finished work)
//   workRate(state, config, job, dwarf) -> number (optional, work done per tick, default 1)
//   start(state, config, task) -> boolean          (optional, when a dwarf takes the task: false leaves it untaken,
//                                                   e.g. a well whose materials an earlier task of the tick took)
// `key` identifies one piece of work (e.g. `sow:field_12`); a key already held by a job is not offered
// again. Providers are RNG-free unless they draw inside their own stream (random_streams).

const { moveWithDetour } = require('../people/movement');
const { getWorkEfficiency } = require('../people/life_stages');
const { taskPace, gainExperience, lineOfTask } = require('../people/castes');
const { getTechniqueFactor, addPractice } = require('../people/knowledge');

const providers = new Map();

// Fixed order in which the providers offer their work each tick (their modules' load order before the import
// cycles were broken), so the order never depends on which module happens to be required first. A provider not
// listed comes after these, in registration order.
const PROVIDER_ORDER = ['farm', 'canal', 'herd', 'hunt', 'fish', 'weir', 'preserve', 'sanitation', 'hospital', 'outpost', 'water',
  'sail', 'saltworks', 'coastal', 'trading_post', 'mend', 'clothing', 'flood'];
let orderedCache = null;

// Register (or replace) a task provider.
function registerTaskProvider(provider) {
  if (!provider || !provider.name || typeof provider.demand !== 'function' || typeof provider.complete !== 'function') {
    throw new Error('task provider needs name, demand and complete');
  }
  providers.set(provider.name, provider);
  orderedCache = null;
}

// The registered providers in PROVIDER_ORDER, then the unlisted ones in registration order (cached).
function orderedProviders() {
  if (orderedCache) return orderedCache;
  const rank = (name) => {
    const index = PROVIDER_ORDER.indexOf(name);
    return index < 0 ? PROVIDER_ORDER.length : index;
  };
  orderedCache = [...providers.values()].map((provider, index) => ({ provider, index }))
    .sort((a, b) => rank(a.provider.name) - rank(b.provider.name) || a.index - b.index)
    .map(({ provider }) => provider);
  return orderedCache;
}

// Names of the registered providers in the order they offer their work (read-only, for contracts).
function taskProviderNames() {
  return orderedProviders().map((provider) => provider.name);
}

function heldKeys(state) {
  const keys = new Set();
  for (const job of state.jobs || []) {
    if (job && job.type === 'task' && job.taskKey) keys.add(job.taskKey);
  }
  return keys;
}

// Offer the pending v2 work to idle dwarves (nearest first, highest priority first); returns the
// dwarves still idle. `eligible(dwarf, task)` lets castes (V9) restrict who may take a task; `landReach` stands in for
// `workPlan.landReach` when given.
function assignV2Tasks(state, config, runtime, idleDwarves, eligible = null, filter = null, landReach = null) {
  if (providers.size === 0 || idleDwarves.length === 0) {
    return idleDwarves;
  }
  const held = heldKeys(state);
  const tasks = [];
  for (const provider of orderedProviders()) {
    for (const task of provider.demand(state, config, runtime) || []) {
      if (!task || !task.key || held.has(task.key) || !task.target) continue;
      if (filter && !filter({ ...task, provider: provider.name })) continue;
      tasks.push({ ...task, provider: provider.name });
    }
  }
  if (tasks.length === 0) {
    return idleDwarves;
  }
  tasks.sort((a, b) => (Number(b.priority || 0) - Number(a.priority || 0)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const free = idleDwarves.slice();
  if (config.workPlan && config.workPlan.nearestWork === true) return handOutNearest(state, config, tasks, free, eligible, landReach);
  for (const task of tasks) {
    if (free.length === 0) break;
    let best = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < free.length; i += 1) {
      const dwarf = free[i];
      if (eligible && !eligible(dwarf, task)) continue;
      const distance = Math.abs(dwarf.x - task.target.x) + Math.abs(dwarf.y - task.target.y);
      if (distance < bestDistance) { bestDistance = distance; best = i; }
    }
    if (best < 0) continue;
    if (!canStart(state, config, task)) continue;
    giveTask(state, free.splice(best, 1)[0], task);
  }
  return free;
}

// Whether a provider lets a dwarf take a task now (its optional `start` hook).
function canStart(state, config, task) {
  const provider = providers.get(task.provider);
  return typeof provider.start !== 'function' || provider.start(state, config, task) !== false;
}

// Put a task into a dwarf's hands as its job.
function giveTask(state, dwarf, task) {
  const job = {
    id: `job_${state.jobCounter++}`,
    type: 'task',
    task: task.provider,
    taskKey: task.key,
    target: { x: task.target.x, y: task.target.y },
    workRemaining: Math.max(1, Number(task.workTicks || 1)),
    data: task.data || null,
    dwarfId: dwarf.id,
  };
  dwarf.job = job;
  state.jobs.push(job);
}

// The work of the fields and of the herds, which each village does for itself.
const LAND_WORK = new Set(['farm', 'herd']);

// The entry of `list` nearest to a place and allowed by `allowed`, or -1 (the first of equals).
function nearestIndex(list, place, at, allowed) {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < list.length; i += 1) {
    const there = at(list[i]);
    const distance = Math.abs(there.x - place.x) + Math.abs(there.y - place.y);
    if (distance < bestDistance && allowed(list[i])) { bestDistance = distance; best = i; }
  }
  return best;
}

// Hand out the tasks with `workPlan.nearestWork` (STRUGGLE.md 4.11): priorities as before, but among tasks of one
// priority, when there are more of them than free hands, each hand takes the work nearest to it, as a village reaps its
// own fields. In the tasks' own order the whole colony would walk to one field after another across the map. With
// hands to spare each task calls the nearest hand, as without the switch. Fields and herds farther than
// `workPlan.landReach` cells from every free hand wait: a village with nobody left near it is left to itself.
function handOutNearest(state, config, tasks, free, eligible, landReach = null) {
  let from = 0;
  const reach = landReach === null ? Number(config.workPlan.landReach) || 0 : landReach;
  const inReach = (dwarf, task) => !(reach > 0) || !LAND_WORK.has(task.provider)
    || Math.abs(dwarf.x - task.target.x) + Math.abs(dwarf.y - task.target.y) <= reach;
  while (from < tasks.length && free.length > 0) {
    let to = from;
    while (to < tasks.length && Number(tasks[to].priority || 0) === Number(tasks[from].priority || 0)) to += 1;
    const group = tasks.slice(from, to);
    from = to;
    if (group.length > free.length) {
      for (const dwarf of free.slice()) {
        let picked = -1;
        do {
          picked = nearestIndex(group, dwarf, (task) => task.target, (task) => inReach(dwarf, task) && (!eligible || eligible(dwarf, task)));
          if (picked < 0) break;
          const [task] = group.splice(picked, 1);
          if (!canStart(state, config, task)) continue;
          giveTask(state, dwarf, task);
          free.splice(free.indexOf(dwarf), 1);
          break;
        } while (group.length > 0);
      }
      continue;
    }
    for (const task of group) {
      if (free.length === 0) break;
      const best = nearestIndex(free, task.target, (dwarf) => dwarf, (dwarf) => inReach(dwarf, task) && (!eligible || eligible(dwarf, task)));
      if (best < 0 || !canStart(state, config, task)) continue;
      giveTask(state, free.splice(best, 1)[0], task);
    }
  }
  return free;
}

function dropJob(state, dwarf) {
  const job = dwarf.job;
  if (job) {
    const index = state.jobs.findIndex((entry) => entry.id === job.id);
    if (index >= 0) state.jobs.splice(index, 1);
  }
  dwarf.job = null;
}

// Advance one dwarf's v2 task: walk to the target, work, complete.
function processTaskJob(dwarf, state, config, runtime) {
  const job = dwarf.job;
  const provider = providers.get(job.task);
  if (!provider) {
    dropJob(state, dwarf);
    return;
  }
  const target = typeof provider.resolve === 'function' ? provider.resolve(state, config, job) : job.target;
  if (!target) {
    dropJob(state, dwarf);
    return;
  }
  job.target = { x: target.x, y: target.y };
  if (dwarf.x !== target.x || dwarf.y !== target.y) {
    moveWithDetour(dwarf, target.x, target.y, runtime, state, config, `task:${job.id}`);
    return;
  }
  const base = typeof provider.workRate === 'function' ? Math.max(0, Number(provider.workRate(state, config, job, dwarf)) || 0) : 1;
  const rate = base * getWorkEfficiency(dwarf, config) * taskPace(dwarf, config, job) * getTechniqueFactor(state, config, 'better_tools');
  job.workRemaining -= rate;
  if (base > 0) {
    gainExperience(state, config, dwarf, lineOfTask(job), base);
    addPractice(state, config, lineOfTask(job), base);
  }
  if (job.workRemaining > 0) {
    return;
  }
  provider.complete(state, config, job, dwarf, runtime);
  dropJob(state, dwarf);
}

// Open v2 work nobody holds: the providers' demand lists minus the keys held by jobs. Read-only, for measurement
// tools (experiments/solidity_probe.js); the game never calls it.
function openTaskCount(state, config, runtime) {
  const held = heldKeys(state);
  let open = 0;
  for (const provider of orderedProviders()) {
    for (const task of provider.demand(state, config, runtime) || []) {
      if (task && task.key && task.target && !held.has(task.key)) open += 1;
    }
  }
  return open;
}

// One provider by name (for the contracts).
const getTaskProvider = (name) => providers.get(name);

module.exports = { LAND_WORK, PROVIDER_ORDER, registerTaskProvider, getTaskProvider, taskProviderNames, assignV2Tasks, processTaskJob, openTaskCount };
