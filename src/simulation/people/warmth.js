'use strict';

// Warm clothing (REALISM.md R5, `health.warmth`): the herds' wool, shorn when `shearSeason` starts, and the hides of
// slaughtered animals and of game become suits, sewn at the houses in the cold seasons by `handShare` of the hands
// before they go out gathering, and by every hand nothing else calls.
// A suit wears out in `suitYears` of use. A dwarf without one loses health out of doors in winter, `harshFactor` times
// as much in a harsh one (`chillLoss`, read by health.js). Everything is counted in suits: `raw` (wool and hides) and
// `suits` in `state.health.warmth`; the books of the herds and of the hunt are read, never changed. The council keeps
// more farms while the herds give less wool and hides than the colony wears out (`wantsHerds`, read by herding.js).
// RNG-free.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { emitSecondaryEvent } = require('../narrative/secondary_events');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const share = (value) => Math.min(1, Math.max(0, num(value)));
const WINTER = 'winter';

function warmthSettings(config) {
  const raw = (config && config.health && config.health.warmth) || {};
  const hides = raw.hides || {};
  return {
    enabled: raw.enabled === true,
    suitYears: Math.max(0.1, num(raw.suitYears)),
    woolPerAnimal: Math.max(0, num(raw.woolPerAnimal)),
    shearSeason: String(raw.shearSeason),
    hides: { slaughter: Math.max(0, num(hides.slaughter)), cullShare: share(hides.cullShare), game: Math.max(0, num(hides.game)) },
    workTicks: Math.max(1, num(raw.workTicks)),
    handShare: share(raw.handShare),
    sewSeasons: new Set(Array.isArray(raw.sewSeasons) ? raw.sewSeasons.map(String) : []),
    spare: Math.max(0, num(raw.spare)),
    outdoorLoss: Math.max(0, num(raw.outdoorLoss)),
    harshFactor: Math.max(1, num(raw.harshFactor)),
    tellBelow: share(raw.tellBelow),
    herds: raw.herds === true,
  };
}

const recordOf = (state) => (state && state.health && state.health.warmth) || null;
const herdAnimals = (state) => (state.structures || []).reduce((sum, farm) => sum + (farm && farm.type === 'farm' && farm.herd ? num(farm.herd.animals) : 0), 0);

// The share of the colony with a suit (1 before the first count).
function clothedShare(state) {
  const record = recordOf(state);
  const living = ((state && state.dwarves) || []).length;
  return record && living > 0 ? Math.min(1, num(record.suits) / living) : 1;
}

// Whether a dwarf has a suit: the same dwarves go without while the share stays the same (from the id alone).
function isClothed(dwarf, covered) {
  let hash = 7;
  for (const letter of String(dwarf.id)) hash = Math.imul(hash ^ letter.charCodeAt(0), 0x01000193) >>> 0;
  return (((hash ^ (hash >>> 15)) >>> 0) % 1000) / 1000 < covered;
}

// Under the open sky: neither at home nor below ground.
function isOutdoors(dwarf, homes) {
  const duty = dwarf.underrealmDuty;
  if (duty && duty.active !== false && num(duty.depth) > 0) return false;
  const home = dwarf.homeId ? homes.get(dwarf.homeId) : null;
  return !home || home.x !== dwarf.x || home.y !== dwarf.y;
}

// The health a dwarf loses to the cold in one health step: a function of the dwarf, null when nobody can lose any.
function chillLoss(state, config) {
  const settings = warmthSettings(config);
  if (!settings.enabled || !(state.season && state.season.name === WINTER)) return null;
  const covered = clothedShare(state);
  if (covered >= 1) return null;
  const homes = new Map((state.structures || []).filter((entry) => entry.type === 'house').map((house) => [house.id, house]));
  const harsh = Boolean(state.climate && state.climate.current && state.climate.current.harshWinter);
  const loss = settings.outdoorLoss * (harsh ? settings.harshFactor : 1);
  return (dwarf) => (isClothed(dwarf, covered) || !isOutdoors(dwarf, homes) ? 0 : loss);
}

function yearTicksOf(config) {
  const seasons = (config && config.seasons) || {};
  return Math.max(1, num(seasons.durationTicks) * (Array.isArray(seasons.order) ? seasons.order.length : 1));
}

// Whether the herds give less wool and hides in a year than the colony wears out.
function wantsHerds(state, config) {
  const settings = warmthSettings(config);
  if (!settings.enabled || !settings.herds || !recordOf(state)) return false;
  const yearly = herdAnimals(state) * (settings.woolPerAnimal + settings.hides.cullShare * settings.hides.slaughter);
  return yearly < state.dwarves.length / settings.suitYears;
}

function tell(state, config, bare) {
  emitSecondaryEvent(state, config, {
    type: 'clothing.short',
    category: 'world',
    message: `Winter comes: ${bare} dwarves have no warm clothes`,
    causes: [{ kind: 'threshold', ref: 'health.warmth', metric: 'suits', value: 'short' }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'health', metric: 'unclothed', value: bare, unit: null }],
    source: 'health',
    tags: ['clothing', 'winter'],
  });
}

// One tick: hides from the herds' and the hunt's books, wool at the shearing, wear. The founders come clothed.
function updateWarmth(state, config) {
  const settings = warmthSettings(config);
  if (!settings.enabled || !state.health) return;
  const culled = num(state.herding && state.herding.stats && state.herding.stats.culled);
  const game = num(state.hunting && state.hunting.stats && state.hunting.stats.food);
  const season = state.season && state.season.name;
  const living = state.dwarves.length;
  if (!state.health.warmth) state.health.warmth = { suits: living, raw: 0, season, culled, game, made: 0, worn: 0 };
  const record = state.health.warmth;
  // The books start again with a new Age.
  record.raw += Math.max(0, culled - record.culled) * settings.hides.slaughter + Math.max(0, game - record.game) * settings.hides.game;
  record.culled = culled;
  record.game = game;
  const worn = Math.min(record.suits, living) / (settings.suitYears * yearTicksOf(config));
  record.suits -= worn;
  record.worn += worn;
  if (season === record.season) return;
  record.season = season;
  if (season === settings.shearSeason) record.raw += herdAnimals(state) * settings.woolPerAnimal;
  if (season !== WINTER) return;
  record.raw += herdAnimals(state) * settings.hides.cullShare * settings.hides.slaughter;
  const covered = clothedShare(state);
  if (living > 0 && covered < settings.tellBelow) tell(state, config, Math.round(living * (1 - covered)));
}

registerTaskProvider({
  name: 'clothing',
  // One suit a task, at the houses in turn, while there is wool and somebody to clothe.
  demand(state, config) {
    const settings = warmthSettings(config);
    const record = recordOf(state);
    if (!settings.enabled || !record || !settings.sewSeasons.has(state.season && state.season.name)) return [];
    const wanted = Math.min(Math.floor(record.raw), Math.ceil(state.dwarves.length * (1 + settings.spare) - record.suits));
    const houses = wanted > 0 ? state.structures.filter((entry) => entry.type === 'house') : [];
    if (!houses.length) return [];
    return Array.from({ length: wanted }, (unused, n) => {
      const house = houses[n % houses.length];
      return { key: `sew:${n}`, target: { x: house.x, y: house.y }, workTicks: settings.workTicks, priority: 0, data: { action: 'sew' } };
    });
  },
  resolve(state, config, job) {
    const record = recordOf(state);
    return record && record.raw >= 1 ? job.target : null;
  },
  complete(state) {
    const record = recordOf(state);
    if (!record || record.raw < 1) return;
    record.raw -= 1;
    record.suits += 1;
    record.made += 1;
  },
});

// Work of the fireside, handed out apart from the builders' (work_plan.js `sewByTheFire`).
const isFiresideTask = (task) => task.provider === 'clothing';

module.exports = { warmthSettings, clothedShare, isClothed, isOutdoors, chillLoss, wantsHerds, updateWarmth, isFiresideTask };
