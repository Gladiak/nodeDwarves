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
  'sail', 'saltworks', 'coastal', 'trading_post', 'mend'];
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
// dwarves still idle. `eligible(dwarf, task)` lets castes (V9) restrict who may take a task.
function assignV2Tasks(state, config, runtime, idleDwarves, eligible = null, filter = null) {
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
    const provider = providers.get(task.provider);
    if (typeof provider.start === 'function' && provider.start(state, config, task) === false) continue;
    const dwarf = free.splice(best, 1)[0];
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

module.exports = { PROVIDER_ORDER, registerTaskProvider, taskProviderNames, assignV2Tasks, processTaskJob, openTaskCount };
