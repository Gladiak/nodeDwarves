'use strict';

// Explorers' Guild (EVIDENCE.md plan 6.1; stage 1: the board and its work; stage 2: surface missions grant
// boons, `src/simulation/guild/guild_effects.js`).
// The guild keeps a board of mission offers (local reconnaissance up to long frontier expeditions and
// Underrealm missions), sends parties of idle able adults off the map, earns points on completed returns
// and climbs seven ranks that unlock new missions and a larger share of adults away. Parties leaving outside
// sowing and harvest are home before them; inside those seasons, once the field work is visible, a smaller
// budget may leave on longer trips. Explorers are off the map: no raid touches them. Parties are recalled
// when the food levy starts or the stores fall short, and every recall is measured (how many were away,
// how many able adults stayed at home, how long the parties took to come back).
// Off with `guild.enabled` false: nothing is created, read or drawn. Draws use the `updateGuild` stream.

const { canWork } = require('../economy/jobs');
const { isAdult } = require('../people/population');
const { levyActive } = require('../people/castes');
const { clearDeadSocialLinks } = require('../culture/social_drama');
const { grantBoon } = require('./guild_effects');

const HISTORY_LIMIT = 16;
const RECALL_LIMIT = 40;
const RECENT_LIMIT = 30;
const DIRECTIONS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];

// Whether the guild runs in this game.
function guildEnabled(config) {
  return Boolean(config && config.guild && config.guild.enabled === true);
}

// Number with a fallback.
function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Guild settings with defaults (config.guild).
function getGuildSettings(config) {
  const raw = (config && config.guild) || {};
  const dispatch = raw.dispatch || {};
  const recall = raw.recall || {};
  const board = raw.board || {};
  const travel = raw.travel || {};
  const points = raw.points || {};
  return {
    enabled: raw.enabled === true,
    dispatch: {
      checkEveryTicks: Math.max(1, Math.floor(num(dispatch.checkEveryTicks, 10))),
      minAbleAdults: Math.max(0, num(dispatch.minAbleAdults, 150)),
      foodMonths: Math.max(0, num(dispatch.foodMonths, 3)),
      waterMonths: Math.max(0, num(dispatch.waterMonths, 2)),
      minFoodSufficiency: Math.max(0, num(dispatch.minFoodSufficiency, 1.2)),
      homeIdleReserve: Math.min(1, Math.max(0, num(dispatch.homeIdleReserve, 0.2))),
      maxDeparturesPerCheck: Math.max(1, Math.floor(num(dispatch.maxDeparturesPerCheck, 3))),
      excludeCastes: Array.isArray(dispatch.excludeCastes) ? dispatch.excludeCastes.map(String) : ['guards', 'providers'],
      excludeElders: dispatch.excludeElders !== false,
      holdDuringRaid: dispatch.holdDuringRaid !== false,
      busySeasons: Array.isArray(dispatch.busySeasons) ? dispatch.busySeasons.map(String) : ['spring', 'autumn'],
      busySeasonSlackTicks: Math.max(0, Math.floor(num(dispatch.busySeasonSlackTicks, 0))),
      holdAfterRecallTicks: Math.max(0, Math.floor(num(dispatch.holdAfterRecallTicks, 200))),
      busySeason: normalizeBusySeason(dispatch.busySeason),
      startTick: Math.max(0, Math.floor(num(dispatch.startTick, 0))),
      awayCapScale: Math.min(1, Math.max(0, num(dispatch.awayCapScale, 0.5))),
    },
    recall: {
      onLevy: recall.onLevy !== false,
      foodMonths: Math.max(0, num(recall.foodMonths, 1.5)),
      waterMonths: Math.max(0, num(recall.waterMonths, 1)),
      foodSufficiency: Math.max(0, num(recall.foodSufficiency, 1)),
      onSurfaceRaid: recall.onSurfaceRaid === true,
    },
    board: {
      refreshEveryTicks: Math.max(1, Math.floor(num(board.refreshEveryTicks, 25))),
      baseOffers: Math.max(1, Math.floor(num(board.baseOffers, 6))),
      offersPerRank: Math.max(0, num(board.offersPerRank, 2)),
      offerLifetimeTicks: Math.max(1, Math.floor(num(board.offerLifetimeTicks, 400))),
    },
    travel: {
      ticksPerStep: Math.max(0.1, num(travel.ticksPerStep, 1.25)),
      underrealmEntryTicks: Math.max(0, num(travel.underrealmEntryTicks, 20)),
      ticksPerDepth: Math.max(0, num(travel.ticksPerDepth, 12)),
    },
    points: {
      explorerTicksPerPoint: Math.max(1, num(points.explorerTicksPerPoint, 75)),
      repeatFactor: Math.min(1, Math.max(0, num(points.repeatFactor, 0.5))),
    },
    riskPerMember: Math.min(1, Math.max(0, num(raw.risk && raw.risk.deathChancePerMember, 0))),
    // Measurement only: lift the guild to at least this rank (0-based) so later missions can be judged from
    // early snapshots; null in every real game.
    testMinRank: raw.testMinRank === null || raw.testMinRank === undefined ? null : Math.max(0, Math.floor(num(raw.testMinRank, 0))),
    ranks: normalizeRanks(raw.ranks),
    missions: raw.missions && typeof raw.missions === 'object' ? raw.missions : {},
  };
}

// Departures inside a busy season (sowing, harvest), when the field work is visible: allowed after
// `settleTicks`, on a tighter budget (a share of the rank's cap, a larger idle reserve at home, a higher food
// output), for trips home before the next busy season after this one. Long missions fit only here.
function normalizeBusySeason(raw) {
  const busy = raw && typeof raw === 'object' ? raw : {};
  return {
    departures: busy.departures !== false,
    settleTicks: Math.max(0, Math.floor(num(busy.settleTicks, 20))),
    awayCapShare: Math.min(1, Math.max(0, num(busy.awayCapShare, 0.5))),
    homeIdleReserve: Math.min(1, Math.max(0, num(busy.homeIdleReserve, 0.3))),
    minFoodSufficiency: Math.max(0, num(busy.minFoodSufficiency, 1.3)),
  };
}

// Share of the able adults the guild may keep away now: the rank's cap, scaled by `awayCapScale`, and halved
// (by `busySeason.awayCapShare`) inside a field season.
function awayCapShare(settings, rank, busy) {
  const rankCap = (settings.ranks[rank] || settings.ranks[0]).awayCap * settings.dispatch.awayCapScale;
  return rankCap * (busy ? settings.dispatch.busySeason.awayCapShare : 1);
}

// Rank table sorted by points (at least one rank).
function normalizeRanks(raw) {
  const ranks = (Array.isArray(raw) ? raw : [])
    .map((rank, index) => ({
      id: String(rank.id || `rank_${index + 1}`),
      label: String(rank.label || `Rank ${index + 1}`),
      points: Math.max(0, num(rank.points, 0)),
      awayCap: Math.min(1, Math.max(0, num(rank.awayCap, 0.2))),
    }))
    .sort((a, b) => a.points - b.points);
  return ranks.length ? ranks : [{ id: 'scouts', label: 'Scouts', points: 0, awayCap: 0.2 }];
}

// The guild's state, created on first use.
function ensureGuildState(state) {
  if (!state.guild || typeof state.guild !== 'object') {
    state.guild = {
      points: 0,
      rank: 0,
      nextId: 1,
      offers: [],
      parties: [],
      history: [],
      recent: [],
      recalls: [],
      hold: null,
      stats: {
        departures: 0, completed: 0, recalled: 0, explorerTicks: 0, pointsEarned: 0, deaths: 0,
        recallEvents: 0, recallReturnTicks: 0, recallReturnMax: 0,
      },
    };
  }
  return state.guild;
}

// Year and month length in ticks.
function getMonthTicks(config) {
  const seasons = (config && config.seasons) || {};
  const year = Math.max(1, num(seasons.durationTicks, 200) * Math.max(1, Array.isArray(seasons.order) ? seasons.order.length : 4));
  return year / 12;
}

// Ticks from `tick` until the next busy season (sowing, harvest) begins: 0 inside one, Infinity without any.
// Parties that leave outside a busy season must be home by then, so the colony has its hands for the field
// work (E127: away at harvest, the open field tasks doubled and the levy came 1,200 ticks earlier on
// compound_crisis 2800028).
function ticksUntilBusySeason(tick, config, busySeasons) {
  const seasons = (config && config.seasons) || {};
  if (seasons.enabled === false || !busySeasons.length) return Infinity;
  const order = Array.isArray(seasons.order) && seasons.order.length ? seasons.order : ['spring', 'summer', 'autumn', 'winter'];
  const duration = Math.max(1, num(seasons.durationTicks, 200));
  const number = Math.floor((Math.max(1, tick) - 1) / duration);
  const elapsed = (Math.max(1, tick) - 1) % duration;
  for (let ahead = 0; ahead <= order.length; ahead += 1) {
    if (busySeasons.includes(order[(number + ahead) % order.length])) return ahead === 0 ? 0 : ahead * duration - elapsed;
  }
  return Infinity;
}

// The departure window at a tick: outside a busy season, the ticks until the next one; inside one (after its
// settle ticks), the ticks left in it plus the ticks from its end to the next busy season.
function departureWindow(tick, config, settings) {
  const dispatch = settings.dispatch;
  const until = ticksUntilBusySeason(tick, config, dispatch.busySeasons);
  if (until > 0) return { busy: false, open: true, ticks: until + dispatch.busySeasonSlackTicks };
  const duration = Math.max(1, num(config && config.seasons && config.seasons.durationTicks, 200));
  const elapsed = (Math.max(1, tick) - 1) % duration;
  const left = duration - elapsed;
  const open = dispatch.busySeason.departures && elapsed >= dispatch.busySeason.settleTicks;
  return { busy: true, open, ticks: left + ticksUntilBusySeason(tick + left, config, dispatch.busySeasons) + dispatch.busySeasonSlackTicks };
}

// Months of food (fresh and provisions) and drink in store at the current need. The need is in water units,
// so beer counts at its thirst relief against water's (`consumption.beerRelief / waterRelief`).
function getStoreMonths(state, config) {
  const need = (state.production && state.production.needPerTick) || {};
  const stock = state.stockpile || {};
  const month = getMonthTicks(config);
  const consumption = (config && config.consumption) || {};
  const beerAsWater = Math.max(0, num(consumption.beerRelief, 0.5)) / Math.max(1e-6, num(consumption.waterRelief, 0.35));
  const food = Math.max(0, num(stock.food)) + Math.max(0, num(stock.provisions));
  const drink = Math.max(0, num(stock.water)) + Math.max(0, num(stock.beer)) * beerAsWater;
  return {
    food: num(need.food) > 0 ? food / (num(need.food) * month) : 99,
    water: num(need.water) > 0 ? drink / (num(need.water) * month) : 99,
  };
}

// One-year food supply over need from the production ledger (1 when not measured yet).
function getFoodSufficiency(state) {
  const sufficiency = state.production && state.production.sufficiency;
  return sufficiency && Number.isFinite(Number(sufficiency.food)) ? Number(sufficiency.food) : 1;
}

// Measurement view of the workforce at home and away (EVIDENCE.md 6.1 rule: explorers count as able
// adults at work even off the map).
function countWorkforce(state, config) {
  let homeAble = 0;
  let homeIdle = 0;
  let explorers = 0;
  for (const dwarf of state.dwarves || []) {
    if (dwarf.guildPartyId) {
      if (isAdult(dwarf, config)) explorers += 1;
      continue;
    }
    if (!canWork(dwarf, config)) continue;
    homeAble += 1;
    if (!dwarf.job) homeIdle += 1;
  }
  return { homeAble, homeIdle, explorers, able: homeAble + explorers };
}

// Current rank index from the points earned.
function rankIndexFor(points, ranks) {
  let index = 0;
  for (let i = 0; i < ranks.length; i += 1) if (points >= ranks[i].points) index = i;
  return index;
}

// Mission catalog entries unlocked at a rank (and possible in this world).
function unlockedMissionTypes(state, settings, rank) {
  const deepOpen = num(state.underrealm && state.underrealm.maxUnlockedDepth) > 0;
  return Object.entries(settings.missions)
    .map(([id, mission]) => ({ id, ...mission }))
    .filter((mission) => num(mission.rank, 1) - 1 <= rank && num(mission.weight, 1) > 0)
    .filter((mission) => mission.place !== 'underrealm' || deepOpen);
}

// Pick an item by weight with the current random stream.
function pickWeighted(items, weightOf) {
  const total = items.reduce((sum, item) => sum + Math.max(0, weightOf(item)), 0);
  if (total <= 0) return null;
  let roll = Math.random() * total;
  for (const item of items) {
    roll -= Math.max(0, weightOf(item));
    if (roll < 0) return item;
  }
  return items[items.length - 1];
}

// Integer in [min, max] with the current random stream.
function randomInt(range, fallback) {
  const low = Math.floor(num(Array.isArray(range) ? range[0] : fallback, fallback));
  const high = Math.max(low, Math.floor(num(Array.isArray(range) ? range[1] : fallback, low)));
  return low + Math.floor(Math.random() * (high - low + 1));
}

// Walking steps from a village centre to every reachable cell (cached per terrain grid and centre).
const distanceCache = new WeakMap();
function walkingSteps(state, center) {
  const walkable = state.terrain && state.terrain.walkable;
  if (!Array.isArray(walkable) || !walkable.length) return null;
  let perGrid = distanceCache.get(walkable);
  if (!perGrid) {
    perGrid = new Map();
    distanceCache.set(walkable, perGrid);
  }
  const key = `${center.x},${center.y}`;
  if (perGrid.has(key)) return perGrid.get(key);
  const height = walkable.length;
  const width = walkable[0].length;
  const steps = new Int32Array(width * height).fill(-1);
  const sx = Math.max(0, Math.min(width - 1, Math.floor(center.x)));
  const sy = Math.max(0, Math.min(height - 1, Math.floor(center.y)));
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  steps[sy * width + sx] = 0;
  queue[tail++] = sy * width + sx;
  while (head < tail) {
    const cell = queue[head++];
    const x = cell % width;
    const y = (cell - x) / width;
    const next = steps[cell] + 1;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const index = ny * width + nx;
      if (steps[index] >= 0 || !walkable[ny][nx]) continue;
      steps[index] = next;
      queue[tail++] = index;
    }
  }
  const result = { width, height, steps };
  if (perGrid.size > 16) perGrid.clear();
  perGrid.set(key, result);
  return result;
}

// A reachable surface destination between the mission's step bounds, or null.
function pickSurfaceDestination(state, mission) {
  const villages = Array.isArray(state.villages) && state.villages.length ? state.villages : null;
  if (!villages) return null;
  const village = villages[Math.floor(Math.random() * villages.length)];
  const field = walkingSteps(state, village.center);
  if (!field) return null;
  const [minSteps, maxSteps] = Array.isArray(mission.steps) ? mission.steps : [16, 60];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const index = Math.floor(Math.random() * field.steps.length);
    const steps = field.steps[index];
    if (steps < minSteps || steps > maxSteps) continue;
    const x = index % field.width;
    const y = (index - x) / field.width;
    return { x, y, steps, villageId: village.id, origin: { x: village.center.x, y: village.center.y } };
  }
  return null;
}

// The Underrealm floor a deep mission serves: the deepest staffed floor, else the deepest open one.
function pickDeepFloor(state) {
  const underrealm = state.underrealm || {};
  const assigned = (underrealm.crew && underrealm.crew.assignedByDepth) || {};
  let deepest = 0;
  for (const [depth, count] of Object.entries(assigned)) if (num(count) > 0) deepest = Math.max(deepest, num(depth));
  return deepest || Math.max(0, Math.floor(num(underrealm.maxUnlockedDepth)));
}

// A short place label: direction and land type from the village, or the Underrealm floor.
function describePlace(state, destination) {
  if (destination.depth) return `Underrealm depth ${destination.depth}`;
  const dx = destination.x - destination.origin.x;
  const dy = destination.y - destination.origin.y;
  const angle = Math.atan2(dy, dx);
  const direction = DIRECTIONS[((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8];
  const types = state.terrain && state.terrain.types;
  const type = types && types[destination.y] ? String(types[destination.y][destination.x] || 'land') : 'land';
  return `the ${type.replace(/_/g, ' ')} ${direction} of V${destination.villageId}`;
}

// Points a mission is rated at: booked explorer-ticks of its nominal party.
function ratePoints(size, totalTicks, settings, repeat) {
  const base = (size * totalTicks) / settings.points.explorerTicksPerPoint;
  return Math.max(1, Math.round(base * (repeat ? settings.points.repeatFactor : 1)));
}

// Whether the guild already explored this objective lately.
function isRepeat(guild, type, sectorKey) {
  return (guild.recent || []).some((entry) => entry.type === type && entry.sector === sectorKey);
}

// Build one mission offer of a type, or null when the world offers no destination for it.
function createOffer(state, settings, guild, mission) {
  let destination;
  let outboundTicks;
  if (mission.place === 'underrealm') {
    const depth = pickDeepFloor(state);
    if (depth <= 0) return null;
    destination = { depth };
    outboundTicks = Math.round(settings.travel.underrealmEntryTicks + settings.travel.ticksPerDepth * depth);
  } else {
    destination = pickSurfaceDestination(state, mission);
    if (!destination) return null;
    outboundTicks = Math.max(1, Math.round(destination.steps * settings.travel.ticksPerStep));
  }
  const workTicks = randomInt(mission.workTicks, 60);
  const sizeMin = Math.max(1, Math.floor(num(mission.size && mission.size[0], 4)));
  const sizeMax = Math.max(sizeMin, Math.floor(num(mission.size && mission.size[1], sizeMin)));
  const totalTicks = outboundTicks * 2 + workTicks;
  const sectorKey = destination.depth ? `d${destination.depth}` : `${Math.floor(destination.x / 10)}:${Math.floor(destination.y / 10)}`;
  const repeat = isRepeat(guild, mission.id, sectorKey);
  const titles = Array.isArray(mission.titles) && mission.titles.length ? mission.titles : [mission.label || mission.id];
  const lore = Array.isArray(mission.lore) ? mission.lore : [];
  const id = guild.nextId;
  guild.nextId += 1;
  return {
    id,
    type: mission.id,
    rank: Math.max(1, Math.floor(num(mission.rank, 1))),
    label: String(mission.label || mission.id),
    titleIndex: Math.floor(Math.random() * titles.length),
    loreIndex: lore.length ? Math.floor(Math.random() * lore.length) : 0,
    place: describePlace(state, destination),
    destination: destination.depth
      ? { depth: destination.depth }
      : { x: destination.x, y: destination.y, steps: destination.steps, villageId: destination.villageId },
    sector: sectorKey,
    sizeMin,
    sizeMax,
    outboundTicks,
    workTicks,
    totalTicks,
    repeat,
    points: ratePoints(sizeMax, totalTicks, settings, repeat),
    createdTick: num(state.tick),
    expiresTick: num(state.tick) + settings.board.offerLifetimeTicks,
  };
}

// Keep the board filled: drop expired offers, then add offers of the unlocked missions up to its size.
function refreshBoard(state, settings, guild) {
  const tick = num(state.tick);
  guild.offers = (guild.offers || []).filter((offer) => offer.expiresTick > tick);
  const target = Math.round(settings.board.baseOffers + settings.board.offersPerRank * guild.rank);
  const types = unlockedMissionTypes(state, settings, guild.rank);
  let attempts = 0;
  while (guild.offers.length < target && types.length && attempts < target * 3) {
    attempts += 1;
    const mission = pickWeighted(types, (entry) => num(entry.weight, 1));
    const offer = mission ? createOffer(state, settings, guild, mission) : null;
    if (offer) guild.offers.push(offer);
  }
}

// Why departures are held now (null when the guild may send parties).
function dispatchHold(state, config, settings, workforce, guild) {
  if (num(state.tick) < settings.dispatch.startTick) return 'the guild opens later';
  if (settings.dispatch.holdDuringRaid && state.raid && state.raid.active) return 'surface raid';
  const lastRecall = guild.recalls.length ? guild.recalls[guild.recalls.length - 1].tick : null;
  if (lastRecall !== null && num(state.tick) - lastRecall < settings.dispatch.holdAfterRecallTicks) return 'recent recall';
  const window = departureWindow(num(state.tick), config, settings);
  if (!window.open) return 'field season';
  if (levyActive(state, config)) return 'food levy';
  if (workforce.able < settings.dispatch.minAbleAdults) return 'too few able adults';
  const months = getStoreMonths(state, config);
  if (months.food < settings.dispatch.foodMonths) return 'food stores low';
  if (months.water < settings.dispatch.waterMonths) return 'water stores low';
  const sufficiency = window.busy ? settings.dispatch.busySeason.minFoodSufficiency : settings.dispatch.minFoodSufficiency;
  if (getFoodSufficiency(state) < sufficiency) return 'food output too lean';
  return null;
}

// Idle able adults at home the guild may recruit, shuffled with the guild stream.
function recruitPool(state, config, settings) {
  const excluded = new Set(settings.dispatch.excludeCastes);
  const pool = (state.dwarves || []).filter((dwarf) => !dwarf.job && !dwarf.guildPartyId && canWork(dwarf, config)
    && !(settings.dispatch.excludeElders && dwarf.lifeStage === 'elder')
    && !excluded.has(String(dwarf.caste || '')));
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

// Send parties for the best offers that fit the budget: the rank's cap on adults away and the idle reserve
// kept at home (inside a busy season: a share of the cap and a larger reserve), the departure window, the
// offer's lifetime and the recruits actually available.
function dispatchParties(state, config, settings, guild, workforce) {
  const tick = num(state.tick);
  const window = departureWindow(tick, config, settings);
  const busy = settings.dispatch.busySeason;
  const cap = Math.floor(awayCapShare(settings, guild.rank, window.busy) * workforce.able);
  const reserve = Math.ceil((window.busy ? busy.homeIdleReserve : settings.dispatch.homeIdleReserve) * workforce.able);
  let pool = null;
  let away = workforce.explorers;
  let idle = workforce.homeIdle;
  for (let launched = 0; launched < settings.dispatch.maxDeparturesPerCheck; launched += 1) {
    const room = Math.min(cap - away, idle - reserve);
    const fitting = guild.offers.filter((offer) => offer.expiresTick > tick && offer.sizeMin <= room && offer.totalTicks <= window.ticks);
    if (!fitting.length) return;
    if (!pool) pool = recruitPool(state, config, settings);
    const recruits = Math.min(room, pool.length);
    const offers = fitting
      .filter((offer) => offer.sizeMin <= recruits)
      .sort((a, b) => b.rank - a.rank || b.points / b.totalTicks - a.points / a.totalTicks || a.id - b.id);
    if (!offers.length) return;
    const offer = offers[0];
    const size = Math.min(offer.sizeMax, recruits);
    const members = pool.splice(0, size);
    launchParty(state, settings, guild, offer, members);
    away += size;
    idle -= size;
  }
}

// Turn an offer into a party on the road: the members leave their home and the map.
// The party's reward is rated on the dwarves who actually left, not on the offer's largest party.
function launchParty(state, settings, guild, offer, members) {
  guild.offers = guild.offers.filter((entry) => entry.id !== offer.id);
  const party = {
    id: offer.id,
    offer,
    memberIds: members.map((dwarf) => dwarf.id),
    size: members.length,
    points: ratePoints(members.length, offer.totalTicks, settings, offer.repeat),
    departTick: num(state.tick),
    phase: 'outbound',
    phaseTicks: offer.outboundTicks,
    elapsed: 0,
    travelled: 0,
    recalled: null,
  };
  for (const dwarf of members) {
    dwarf.expedition = true;
    dwarf.guildPartyId = party.id;
  }
  guild.parties.push(party);
  guild.stats.departures += 1;
}

// Planned ticks left before a party is home.
function ticksToHome(party) {
  if (party.phase === 'returning') return party.phaseTicks;
  if (party.phase === 'onSite') return party.phaseTicks + party.offer.outboundTicks;
  return party.phaseTicks + party.offer.workTicks + party.offer.outboundTicks;
}

// Completion share of a party's planned trip (recalled parties: share of the way home).
function partyProgress(party) {
  if (party.recalled) {
    const total = Math.max(1, party.recalled.returnTicks);
    return Math.min(1, Math.max(0, 1 - party.phaseTicks / total));
  }
  return Math.min(1, Math.max(0, party.elapsed / Math.max(1, party.offer.totalTicks)));
}

// Why every party must come home now (null when none).
function recallReason(state, config, settings) {
  if (settings.recall.onLevy && levyActive(state, config)) return 'food levy';
  const months = getStoreMonths(state, config);
  if (months.food < settings.recall.foodMonths) return 'food stores low';
  if (months.water < settings.recall.waterMonths) return 'water stores low';
  if (getFoodSufficiency(state) < settings.recall.foodSufficiency) return 'food output below need';
  if (settings.recall.onSurfaceRaid && state.raid && state.raid.active) return 'surface raid';
  return null;
}

// Recall every party not already coming home, and open a measured recall record.
function recallParties(state, config, guild, reason) {
  const outbound = guild.parties.filter((party) => !party.recalled && party.phase !== 'returning');
  if (!outbound.length) return;
  const workforce = countWorkforce(state, config);
  const record = {
    tick: num(state.tick),
    reason,
    parties: outbound.length,
    explorers: outbound.reduce((sum, party) => sum + aliveMembers(state, party).length, 0),
    homeAble: workforce.homeAble,
    homeIdle: workforce.homeIdle,
    plannedMaxReturn: 0,
    arrived: 0,
    lastArrivalTick: null,
  };
  for (const party of outbound) {
    // Outbound parties turn round where they stand; parties on site walk the whole way back.
    const returnTicks = party.phase === 'outbound' ? Math.max(1, party.travelled) : party.offer.outboundTicks;
    party.recalled = { tick: record.tick, reason, returnTicks };
    party.phase = 'returning';
    party.phaseTicks = returnTicks;
    record.plannedMaxReturn = Math.max(record.plannedMaxReturn, returnTicks);
  }
  guild.stats.recallEvents += 1;
  guild.recalls.push(record);
  if (guild.recalls.length > RECALL_LIMIT) guild.recalls.shift();
}

// The members of a party still alive.
function aliveMembers(state, party) {
  const ids = new Set(party.memberIds);
  return (state.dwarves || []).filter((dwarf) => ids.has(dwarf.id));
}

// Advance every party by one tick and close the ones that are home.
function advanceParties(state, config, settings, guild) {
  const home = [];
  for (const party of guild.parties) {
    const alive = aliveMembers(state, party);
    if (!alive.length) {
      home.push(party);
      continue;
    }
    party.elapsed += 1;
    guild.stats.explorerTicks += alive.length;
    if (party.phase === 'outbound') party.travelled += 1;
    party.phaseTicks -= 1;
    if (party.phaseTicks > 0) continue;
    if (party.phase === 'outbound') {
      party.phase = 'onSite';
      party.phaseTicks = party.offer.workTicks;
    } else if (party.phase === 'onSite') {
      party.phase = 'returning';
      party.phaseTicks = party.offer.outboundTicks;
    } else {
      home.push(party);
    }
  }
  if (!home.length) return;
  const closing = new Set(home.map((party) => party.id));
  guild.parties = guild.parties.filter((party) => !closing.has(party.id));
  for (const party of home) closeParty(state, config, settings, guild, party);
}

// A party is home: release the members, book the outcome, points and any recall measurement.
function closeParty(state, config, settings, guild, party) {
  const alive = aliveMembers(state, party);
  const tick = num(state.tick);
  let deaths = 0;
  if (!party.recalled && settings.riskPerMember > 0 && alive.length) {
    const dead = alive.filter(() => Math.random() < settings.riskPerMember).map((dwarf) => dwarf.id);
    deaths = applyGuildDeaths(state, dead);
    guild.stats.deaths += deaths;
  }
  const survivors = aliveMembers(state, party);
  for (const dwarf of survivors) {
    dwarf.expedition = false;
    delete dwarf.guildPartyId;
  }
  let points = 0;
  let outcome;
  if (party.recalled) {
    outcome = `recalled (${party.recalled.reason})`;
    guild.stats.recalled += 1;
    const record = guild.recalls.find((entry) => entry && entry.tick === party.recalled.tick);
    if (record) {
      record.arrived += 1;
      record.lastArrivalTick = tick;
      record.returnTicks = tick - record.tick;
    }
    const took = tick - party.recalled.tick;
    guild.stats.recallReturnTicks += took;
    guild.stats.recallReturnMax = Math.max(guild.stats.recallReturnMax, took);
  } else if (!survivors.length) {
    outcome = deaths > 0 ? `lost, ${deaths} dead` : 'lost';
  } else {
    points = Number.isFinite(Number(party.points)) ? Number(party.points) : party.offer.points;
    outcome = deaths > 0 ? `returned, ${deaths} lost` : 'returned';
    guild.points += points;
    guild.stats.pointsEarned += points;
    guild.stats.completed += 1;
    guild.recent.push({ type: party.offer.type, sector: party.offer.sector });
    if (guild.recent.length > RECENT_LIMIT) guild.recent.shift();
    const rank = rankIndexFor(guild.points, settings.ranks);
    if (rank > guild.rank) guild.rank = rank;
    // Stages 2-3: the mission's boon, when its effect is on (EVIDENCE.md 6.1).
    grantBoon(state, config, party.offer.type, party.offer);
  }
  guild.history.unshift({
    id: party.id, type: party.offer.type, label: party.offer.label, titleIndex: party.offer.titleIndex,
    place: party.offer.place, size: party.size, departTick: party.departTick, endTick: tick, outcome, points, deaths,
  });
  if (guild.history.length > HISTORY_LIMIT) guild.history.pop();
}

// Remove dwarves lost on a guild mission; every such death counts as avoidable (cause `guild`).
function applyGuildDeaths(state, ids) {
  if (!ids.length) return 0;
  const dead = new Set(ids);
  const before = state.dwarves.length;
  state.dwarves = state.dwarves.filter((dwarf) => !dead.has(dwarf.id));
  const removed = before - state.dwarves.length;
  if (removed <= 0) return 0;
  state.jobs = (state.jobs || []).filter((job) => !dead.has(job.dwarfId));
  state.deathsCount = num(state.deathsCount) + removed;
  state.lastDeathTick = num(state.tick);
  state.deathsByCause = state.deathsByCause || {};
  state.deathsByCause.guild = num(state.deathsByCause.guild) + removed;
  clearDeadSocialLinks(state, dead);
  return removed;
}

// One guild tick: recall when the colony needs its people, advance the parties, refresh the board, dispatch.
function updateGuild(state, config) {
  if (!guildEnabled(config) || !state) return;
  const settings = getGuildSettings(config);
  const guild = ensureGuildState(state);
  if (settings.testMinRank !== null && guild.rank < settings.testMinRank) {
    guild.rank = Math.min(settings.testMinRank, settings.ranks.length - 1);
  }
  const reason = recallReason(state, config, settings);
  if (reason) recallParties(state, config, guild, reason);
  advanceParties(state, config, settings, guild);
  const tick = num(state.tick);
  if (tick % settings.board.refreshEveryTicks === 0) refreshBoard(state, settings, guild);
  if (tick % settings.dispatch.checkEveryTicks !== 0) return;
  const workforce = countWorkforce(state, config);
  guild.hold = reason || dispatchHold(state, config, settings, workforce, guild);
  if (!guild.hold) dispatchParties(state, config, settings, guild, workforce);
}

// Read-only summary for panels and reports.
function summarizeGuild(state, config) {
  if (!guildEnabled(config) || !state || !state.guild) return null;
  const settings = getGuildSettings(config);
  const guild = state.guild;
  const workforce = countWorkforce(state, config);
  const rank = settings.ranks[guild.rank] || settings.ranks[0];
  const next = settings.ranks[guild.rank + 1] || null;
  const window = departureWindow(num(state.tick), config, settings);
  const busy = settings.dispatch.busySeason;
  const awayCap = awayCapShare(settings, guild.rank, window.busy);
  return {
    rank: guild.rank,
    rankLabel: rank.label,
    points: guild.points,
    nextRank: next ? { label: next.label, points: next.points } : null,
    awayCap,
    fieldSeason: window.busy,
    windowTicks: window.ticks,
    workforce,
    capCount: Math.floor(awayCap * workforce.able),
    reserveCount: Math.ceil((window.busy ? busy.homeIdleReserve : settings.dispatch.homeIdleReserve) * workforce.able),
    hold: guild.hold,
    parties: guild.parties.map((party) => ({ party, progress: partyProgress(party), ticksToHome: ticksToHome(party) })),
    offers: guild.offers.slice(),
    history: guild.history.slice(),
    recalls: guild.recalls.slice(),
    stats: { ...guild.stats },
  };
}

module.exports = {
  guildEnabled, getGuildSettings, updateGuild, summarizeGuild, countWorkforce, partyProgress, ticksToHome,
  getStoreMonths, rankIndexFor, ticksUntilBusySeason, departureWindow, walkingSteps,
  // Internal steps, exported for the contracts only.
  testing: { dispatchParties, advanceParties, ratePoints, ensureGuildState, dispatchHold, awayCapShare },
};
