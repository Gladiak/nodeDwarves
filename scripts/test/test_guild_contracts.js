'use strict';

// Explorers' Guild contracts (EVIDENCE.md 6.1, stage 1): off means absent; on, parties leave within the
// rank's cap and the home idle reserve, are off the map and count as able adults at work, earn points and
// ranks rated on the party that left (none for a party lost), are recalled by the levy with a measured return,
// lose lives only as avoidable `guild` deaths, are neither victims nor defenders of a surface raid, leave only
// for live offers they can staff, count beer at its relief, may take long trips only from inside a field season,
// and survive a save round trip deterministically; the panel is read-only and RNG-free. The panel's board
// of cards and mission profiles fit every size, use CP437 glyphs and theme colours only, keep the selected card in
// view, move over the card grid with the arrows, scroll a long profile, and trace each route from its village to
// its destination in walking steps with the party on it, and draw each party inside its current phase on the
// trip bar with that phase pointed at. Stage 2: with the
// effects off nothing is granted or recorded; on, a returning party grants its boon once (none when recalled),
// timed boons expire, raider watch lowers a raid's toll, and
// stage 3 seals and charts hold only on their floor, seals capped and wearing away, charts expiring.
// With the guild off the panel shows the sealed gate scene: CP437 glyphs and theme colours only, the large
// gate on a roomy panel and the compact one on a small panel, the caption alone when neither fits or the scene
// is off, still without a clock, animated torches, runes and stars on it, and no random draws
// (included in `npm test`).

const assert = require('assert/strict');
const { isDeepStrictEqual } = require('util');
const baseConfig = require('../../config.json');
const { beforeStruggle } = require('./before_struggle');
const { createGameSession, advanceGameSession } = require('../../src/session/game_session');
const { encodeSave, decodeSave } = require('../../src/session/persistence');
const { buildRuntime } = require('../../src/runtime');
const {
  getGuildSettings, countWorkforce, summarizeGuild, getStoreMonths, departureWindow, testing,
} = require('../../src/simulation/guild/explorers_guild');
const { updateRaidTick } = require('../../src/simulation/conflict/raids');
const { guildFactor, floorFactor, describeBoons } = require('../../src/simulation/guild/guild_effects');
const { workforceState } = require('../../src/simulation/people/life_stages');
const { avoidableDeathCount, AVOIDABLE_CAUSES } = require('../../src/ai/outcome_reward');
const { buildGuildPanel, listGuildItems, guildNeighbour, guildDetailMaxScroll } = require('../../src/render/guild/guild_panel');
const { tracePath, awayShare } = require('../../src/render/guild/guild_route_map');
const { phaseWidths, phaseIndex, markerColumn, tripBar, tripLabels } = require('../../src/render/guild/guild_visuals');
const { resolveKeyBarKeys } = require('../../src/render/panels/key_bar');
const { buildGuildGateLines } = require('../../src/render/guild/guild_gate');
const { getColorConfig } = require('../../src/render/colors');

const RUNTIME = buildRuntime(baseConfig.display, { columns: 120, rows: 40 });

// Every glyph of the panel is a CP437 character (the frame's centre ornament aside) or, in a profile's route box,
// which draws the map's own terrain, a glyph of the map (the extended glyph set, E254).
const CP437 = new Set([...' ☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂'
  + 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■']);
const MAP_GLYPHS = new Set([...Object.values(baseConfig.symbols),
  ...['symbols', 'plainSymbols', 'mountainSymbols', 'hillSymbols', 'forestSymbols', 'riverSymbols', 'roadSymbols', 'roadSpecialSymbols']
    .flatMap((group) => Object.values(baseConfig.display.terrain[group] || {}))]
  .filter((value) => typeof value === 'string').flatMap((value) => [...value]));

// A config with the guild set as given.
function withGuild(overrides = {}) {
  const config = beforeStruggle(structuredClone(baseConfig));
  config.guild = { ...config.guild, enabled: true, ...overrides };
  return config;
}

// The guild is on by default (E142); the off checks play it switched off by hand.
const offConfig = withGuild({ enabled: false });

// Play a session for a number of ticks, calling `each` after every tick.
function play(session, ticks, each) {
  for (let i = 0; i < ticks; i += 1) {
    advanceGameSession(session);
    if (each) each(session.state, session);
  }
  return session;
}

const results = [];
function check(name, fn) {
  fn();
  results.push(name);
}

check('off_means_absent', () => {
  const session = play(createGameSession(offConfig, RUNTIME, { seed: 101 }), 1500);
  assert.equal(session.state.guild, undefined, 'guild state created while off');
  assert.ok(session.state.dwarves.every((dwarf) => !dwarf.guildPartyId), 'a dwarf left with the guild while off');
  assert.ok(!resolveKeyBarKeys(session.state).some(([key]) => key === 'g'), 'guild key shown while off');
  assert.ok(AVOIDABLE_CAUSES.includes('guild'), 'guild deaths are avoidable');
});

// The contracts play the guild from 40 able adults so a party leaves within 5,500 ticks; the adopted
// dispatch (150 able adults, half cap, E133) is checked on its own below.
const config = withGuild({ dispatch: { ...baseConfig.guild.dispatch, minAbleAdults: 40 } });
const settings = getGuildSettings(config);
const session = createGameSession(config, RUNTIME, { seed: 202 });
let maxShare = 0;
let departures = 0;
// The first tick with a party on the road: its explorers are checked there, and later checks start from a
// save of that moment, so they hold whatever the mission calendar.
let firstOut = null;
play(session, 5500, (state, current) => {
  if (!state.guild) return;
  const workforce = countWorkforce(state, config);
  const cap = testing.awayCapShare(settings, state.guild.rank, false);
  if (workforce.able > 0) maxShare = Math.max(maxShare, workforce.explorers / workforce.able - cap);
  departures = state.guild.stats.departures;
  if (!firstOut && state.guild.parties.some((party) => party.phase === 'outbound')) {
    firstOut = { tick: state.tick, save: encodeSave(current), away: state.dwarves.filter((dwarf) => dwarf.guildPartyId) };
  }
});

// A fresh session restored from the first departure.
function fromFirstOut() {
  assert.ok(firstOut, 'no party left in 5,500 ticks');
  return decodeSave(firstOut.save).session;
}

check('parties_leave_within_cap', () => {
  assert.ok(departures > 0, 'no party left in 5,500 ticks');
  // The cap is checked at dispatch against the able adults of that tick; deaths and births move it slightly.
  assert.ok(maxShare <= 0.02, `adults away above the rank cap by ${maxShare.toFixed(3)}`);
});

check('explorers_off_map_and_at_work', () => {
  const state = fromFirstOut().state;
  const away = state.dwarves.filter((dwarf) => dwarf.guildPartyId);
  assert.ok(away.length > 0 && away.length === firstOut.away.length, 'no explorer away at the first departure');
  for (const dwarf of away) {
    assert.equal(dwarf.expedition, true);
    assert.equal(dwarf.job, null);
    assert.equal(workforceState(dwarf, config), 'busy', 'an explorer away does not count as an able adult at work');
  }
  const ids = new Set(state.guild.parties.flatMap((party) => party.memberIds));
  assert.ok(away.every((dwarf) => ids.has(dwarf.id)), 'an explorer belongs to no party');
});

check('points_and_ranks', () => {
  const guild = session.state.guild;
  assert.ok(guild.stats.completed > 0 && guild.points > 0, 'no completed mission');
  assert.equal(guild.points, guild.stats.pointsEarned);
  const expected = settings.ranks.reduce((index, rank, i) => (guild.points >= rank.points ? i : index), 0);
  assert.equal(guild.rank, expected, 'rank does not follow the points');
});

check('save_round_trip_is_deterministic', () => {
  const restored = decodeSave(encodeSave(session)).session;
  play(session, 300);
  play(restored, 300);
  assert.ok(isDeepStrictEqual(session.state.guild, restored.state.guild), 'resumed guild diverged');
  assert.ok(isDeepStrictEqual(session.state.dwarves.map((d) => [d.id, d.guildPartyId || null]),
    restored.state.dwarves.map((d) => [d.id, d.guildPartyId || null])), 'resumed parties diverged');
});

check('levy_recall_is_measured', () => {
  const recallSession = fromFirstOut();
  const state = recallSession.state;
  const out = () => state.guild.parties.filter((party) => !party.recalled && party.phase !== 'returning').length;
  const before = out();
  assert.ok(before > 0, 'no party out to recall');
  const longest = Math.max(...state.guild.parties.map((party) => party.offer.outboundTicks));
  // An empty larder starts the food levy: every party out turns for home.
  state.stockpile.food = 0;
  state.stockpile.provisions = 0;
  play(recallSession, 1);
  const record = state.guild.recalls[state.guild.recalls.length - 1];
  assert.ok(record && record.parties >= before, 'the levy recalled no party');
  assert.ok(record.homeAble > 0 && record.homeIdle >= 0 && record.explorers > 0, 'recall record incomplete');
  play(recallSession, longest + 5, (s) => { s.stockpile.food = 0; s.stockpile.provisions = 0; });
  assert.ok(state.dwarves.every((dwarf) => !dwarf.guildPartyId), 'a party is still away after its way home');
  assert.equal(record.arrived, record.parties, 'not every recalled party arrived');
  assert.ok(record.returnTicks <= record.plannedMaxReturn + 1, 'return took longer than planned');
  assert.ok(state.dwarves.every((dwarf) => dwarf.expedition !== true || !('guildPartyId' in dwarf)));
});

check('guild_deaths_are_avoidable', () => {
  const risky = fromFirstOut();
  risky.config.guild.risk = { deathChancePerMember: 1 };
  const before = avoidableDeathCount(risky.state.deathsByCause);
  play(risky, 600);
  const lost = Number(risky.state.deathsByCause.guild || 0);
  assert.ok(lost > 0, 'no guild death with certain risk');
  assert.equal(risky.state.guild.stats.deaths, lost);
  assert.ok(avoidableDeathCount(risky.state.deathsByCause) - before >= lost, 'guild deaths missing from the avoidable count');
});

// End a surface raid now on a session's state (no beasts left alive to shoot: the raid strikes in full).
function endRaidNow(target) {
  target.state.raid = { ...(target.state.raid || {}), active: true, ticksRemaining: 1, duration: 1, beasts: [], spawned: 0 };
  updateRaidTick(target.state, target.config, RUNTIME);
}

check('raids_spare_explorers_away', () => {
  // A raid at full strength on a valley with every home empty: explorers away are not in the valley.
  const deadly = fromFirstOut();
  // The end-of-raid toll of the old raids (with raids of place the explorers are never among the exposed).
  deadly.config.raids = { ...deadly.config.raids, deathRate: { min: 1, max: 1 }, spatial: { ...deadly.config.raids.spatial, enabled: false } };
  const away = deadly.state.dwarves.filter((dwarf) => dwarf.guildPartyId).map((dwarf) => dwarf.id);
  for (const dwarf of deadly.state.dwarves) dwarf.homeId = null;
  endRaidNow(deadly);
  const alive = new Set(deadly.state.dwarves.map((dwarf) => dwarf.id));
  assert.ok(away.length > 0 && away.every((id) => alive.has(id)), 'a raid killed an explorer away');
  assert.ok(deadly.state.raidStats.lastRaidDeaths > 0, 'the test raid killed nobody at home');
  // Nor do they defend it: the raid's toll is the same as with the explorers gone from the colony.
  const withParty = fromFirstOut();
  const without = fromFirstOut();
  for (const target of [withParty, without]) {
    target.config.raids = {
      ...target.config.raids, deathRate: { min: 0.5, max: 0.5 }, defenseMax: 1, spatial: { ...target.config.raids.spatial, enabled: false },
      castes: { ...(target.config.raids.castes || {}), defenseAdults: 10000 },
    };
    for (const dwarf of target.state.dwarves) dwarf.homeId = null;
  }
  without.state.dwarves = without.state.dwarves.filter((dwarf) => !dwarf.guildPartyId);
  endRaidNow(withParty);
  endRaidNow(without);
  assert.ok(withParty.state.raidStats.lastRaidDeaths > 0, 'the defence test raid killed nobody');
  assert.equal(withParty.state.raidStats.lastRaidDeaths, without.state.raidStats.lastRaidDeaths, 'explorers away changed the raid toll');
});

check('drink_counts_beer_at_its_relief', () => {
  const state = { production: { needPerTick: { food: 1, water: 1 } }, stockpile: { food: 0, provisions: 0, water: 0, beer: 1000 } };
  const months = getStoreMonths(state, config);
  const monthTicks = (config.seasons.durationTicks * config.seasons.order.length) / 12;
  const expected = (1000 * config.consumption.beerRelief / config.consumption.waterRelief) / monthTicks;
  assert.ok(Math.abs(months.water - expected) < 1e-9, `beer counted as ${months.water} months, expected ${expected}`);
});

// A state from the first departure with every party home and exactly `recruits` idle adults the guild may take.
function boardState(recruits) {
  const target = fromFirstOut();
  const state = target.state;
  state.guild.parties = [];
  for (const dwarf of state.dwarves) {
    if (dwarf.guildPartyId) {
      dwarf.expedition = false;
      delete dwarf.guildPartyId;
    }
  }
  const excluded = new Set(settings.dispatch.excludeCastes);
  let left = recruits;
  for (const dwarf of state.dwarves) {
    const eligible = !dwarf.job && workforceState(dwarf, config) === 'idle' && dwarf.lifeStage !== 'elder' && !excluded.has(String(dwarf.caste || ''));
    if (!eligible) continue;
    if (left > 0) left -= 1;
    else dwarf.job = { type: 'test_hold' };
  }
  // Too few idle at that tick (the fishers took some): free working adults from their jobs until there are enough.
  for (const dwarf of state.dwarves) {
    if (left <= 0) break;
    if (!dwarf.job || dwarf.job.type === 'test_hold' || dwarf.expedition || dwarf.lifeStage === 'elder' || excluded.has(String(dwarf.caste || ''))) continue;
    const job = dwarf.job;
    dwarf.job = null;
    if (workforceState(dwarf, config) === 'idle') left -= 1;
    else dwarf.job = job;
  }
  assert.equal(left, 0, 'not enough idle adults for the board test');
  return target;
}

// Settings with no field season, so a test offer fits the departure window at any tick.
const anySeason = { ...settings, dispatch: { ...settings.dispatch, busySeasons: [] } };

// An offer for the board test.
function testOffer(id, rank, sizeMin, sizeMax, expiresTick) {
  return {
    id, type: 'reconnaissance', rank, label: 'Test', titleIndex: 0, loreIndex: 0, place: 'test ground',
    destination: { x: 0, y: 0, steps: 4, villageId: 1 }, sector: `t${id}`, sizeMin, sizeMax,
    outboundTicks: 60, workTicks: 30, totalTicks: 150, repeat: false, points: testing.ratePoints(sizeMax, 150, settings, false),
    createdTick: 0, expiresTick,
  };
}

check('offers_fit_recruits_and_lifetime', () => {
  const target = boardState(5);
  const state = target.state;
  const tick = Number(state.tick);
  state.guild.offers = [testOffer(9001, 3, 6, 8, tick + 100), testOffer(9002, 1, 4, 8, tick + 100), testOffer(9003, 5, 1, 2, tick)];
  testing.dispatchParties(state, config, anySeason, state.guild, { able: 1000, explorers: 0, homeIdle: 1000, homeAble: 1000 });
  const launched = state.guild.parties.map((party) => party.offer.id);
  assert.deepEqual(launched, [9002], `launched ${JSON.stringify(launched)}: an offer too large blocked one it could staff, or an expired one left`);
  const party = state.guild.parties[0];
  assert.equal(party.size, 5);
  assert.equal(party.points, testing.ratePoints(5, 150, settings, false), 'points not rated on the party that left');
  assert.ok(party.points < party.offer.points, 'party rated as the largest party');
});

check('lost_party_earns_no_points', () => {
  const target = boardState(5);
  const state = target.state;
  const tick = Number(state.tick);
  state.guild.offers = [testOffer(9101, 1, 4, 8, tick + 100)];
  testing.dispatchParties(state, config, anySeason, state.guild, { able: 1000, explorers: 0, homeIdle: 1000, homeAble: 1000 });
  const party = state.guild.parties[0];
  assert.ok(party, 'the test party did not leave');
  const before = state.guild.points;
  const risky = { ...settings, riskPerMember: 1 };
  party.phase = 'returning';
  party.phaseTicks = 1;
  testing.advanceParties(state, target.config, risky, state.guild);
  const entry = state.guild.history[0];
  assert.equal(entry.id, party.id);
  assert.equal(entry.deaths, party.size, 'not every member died with certain risk');
  assert.equal(entry.points, 0, 'a lost party earned points');
  assert.equal(state.guild.points, before, 'the guild earned points for a lost party');
  assert.ok(/^lost/.test(entry.outcome), `outcome ${entry.outcome}`);
});

check('long_trips_leave_only_in_a_field_season', () => {
  const duration = config.seasons.durationTicks;
  const order = config.seasons.order;
  const startOf = (name, year = 2) => (year * order.length + order.indexOf(name)) * duration + 1;
  const summer = departureWindow(startOf('summer') + 50, config, settings);
  assert.ok(!summer.busy && summer.open && summer.ticks === duration - 50, `summer window ${JSON.stringify(summer)}`);
  const early = departureWindow(startOf('autumn') + 5, config, settings);
  assert.ok(early.busy && !early.open, 'departures open before the field work is visible');
  const autumn = departureWindow(startOf('autumn') + settings.dispatch.busySeason.settleTicks, config, settings);
  assert.ok(autumn.busy && autumn.open, 'no departure in a settled field season');
  assert.equal(autumn.ticks, 2 * duration - settings.dispatch.busySeason.settleTicks, 'field-season trips must end before the next field season');
  const longest = Math.max(...Object.values(config.guild.missions).map((mission) => {
    const work = Array.isArray(mission.workTicks) ? mission.workTicks[0] : 60;
    return work + 2 * (mission.place === 'underrealm' ? settings.travel.underrealmEntryTicks + settings.travel.ticksPerDepth : Math.ceil((mission.steps || [16])[0] * settings.travel.ticksPerStep));
  }));
  assert.ok(longest <= autumn.ticks, `the shortest trip of some mission (${longest}t) never fits a field-season window`);
});

check('adopted_dispatch_later_start_and_half_cap', () => {
  // Settings with one dispatch value changed.
  const withDispatch = (patch) => getGuildSettings({ ...config, guild: { ...config.guild, dispatch: { ...config.guild.dispatch, ...patch } } });
  const target = fromFirstOut();
  const state = target.state;
  const guild = state.guild;
  // Play on until nothing else holds departures, so each rule below is the only reason.
  const open = withDispatch({});
  for (let i = 0; i < 1600 && testing.dispatchHold(state, target.config, open, countWorkforce(state, config), guild) !== null; i += 1) play(target, 1);
  const workforce = countWorkforce(state, config);
  assert.equal(testing.dispatchHold(state, target.config, open, workforce, guild), null, 'departures never open in 1,600 ticks');
  const late = withDispatch({ startTick: Number(state.tick) + 1000 });
  assert.equal(testing.dispatchHold(state, target.config, late, workforce, guild), 'the guild opens later');
  const fewer = withDispatch({ minAbleAdults: workforce.able + 1 });
  assert.equal(testing.dispatchHold(state, target.config, fewer, workforce, guild), 'too few able adults');
  // The defaults are the adopted v3 dispatch: from 150 able adults, half of every rank's cap.
  const adopted = getGuildSettings(withGuild());
  assert.equal(adopted.dispatch.minAbleAdults, 150, 'the default start is not 150 able adults');
  const full = withDispatch({ awayCapScale: 1 });
  for (const busy of [false, true]) {
    assert.ok(Math.abs(testing.awayCapShare(adopted, guild.rank, busy) - testing.awayCapShare(full, guild.rank, busy) / 2) < 1e-12, 'the default cap is not half the rank cap');
  }
});

// A copy of a session's config with every stage 2 effect on.
function withEffects(target) {
  const effects = structuredClone(target.config.guild.effects);
  for (const key of Object.keys(effects)) effects[key].enabled = true;
  target.config.guild = { ...target.config.guild, effects };
  return target;
}

// A party of a mission type brought to its last returning tick.
function homecoming(target, type, recalled = false, depth = 0) {
  const state = target.state;
  const tick = Number(state.tick);
  const offer = { ...testOffer(9300 + state.guild.nextId, 1, 4, 8, tick + 100), type };
  if (depth > 0) offer.destination = { depth };
  state.guild.offers = [offer];
  testing.dispatchParties(state, target.config, anySeason, state.guild, { able: 1000, explorers: 0, homeIdle: 1000, homeAble: 1000 });
  const party = state.guild.parties[state.guild.parties.length - 1];
  assert.ok(party && party.offer.type === type, `the ${type} party did not leave`);
  party.phase = 'returning';
  party.phaseTicks = 1;
  if (recalled) party.recalled = { tick, reason: 'test', returnTicks: 1 };
  return party;
}

check('effects_off_grant_and_record_nothing', () => {
  // Adopted defaults (E137, E141): raider watch, hunting survey, herb gathering, seals and charts on.
  const defaults = baseConfig.guild.effects;
  assert.deepEqual(Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, value.enabled])),
    { raider_watch: true, hunting_survey: true, herb_gathering: true, seal_burrows: true, frontier_chart: true });
  // With every effect off, a returning party grants nothing and no factor is recorded.
  const target = boardState(5);
  const effects = structuredClone(target.config.guild.effects);
  for (const key of Object.keys(effects)) effects[key].enabled = false;
  target.config.guild = { ...target.config.guild, effects };
  const state = target.state;
  delete state.guild.boons;
  const quantities = ['raidDeathRate', 'huntDeathRisk', 'diseaseMortality', 'deepRaidSpawn', 'deepRaidCasualty'];
  for (const quantity of quantities) if (state.modifierLedger) delete state.modifierLedger[quantity];
  for (const type of ['raider_watch', 'hunting_survey', 'herb_gathering', 'ruins_scouting', 'seal_burrows', 'frontier_chart']) {
    homecoming(target, type, false, type === 'seal_burrows' || type === 'frontier_chart' ? 5 : 0);
    testing.advanceParties(state, target.config, anySeason, state.guild);
  }
  assert.equal(state.guild.boons, undefined, 'a boon was granted with the effects off');
  assert.equal(guildFactor(state, target.config, 'raider_watch', 'surface'), 1);
  assert.equal(floorFactor(state, target.config, 'seal_burrows', 5), 1);
  assert.equal(floorFactor(state, target.config, 'frontier_chart', 5), 1);
  for (const quantity of quantities) {
    assert.ok(!(state.modifierLedger && state.modifierLedger[quantity]), `${quantity} recorded with the effects off`);
  }
  assert.equal(describeBoons(state, target.config).length, 0);
});

check('boons_granted_once_and_expire', () => {
  const target = withEffects(boardState(5));
  const state = target.state;
  const duration = target.config.guild.effects.raider_watch.durationTicks;
  homecoming(target, 'raider_watch');
  testing.advanceParties(state, target.config, anySeason, state.guild);
  const boon = state.guild.boons && state.guild.boons.raider_watch;
  assert.ok(boon, 'a returning raider watch granted no boon');
  assert.equal(boon.granted, 1);
  assert.equal(boon.until, Number(state.tick) + duration);
  testing.advanceParties(state, target.config, anySeason, state.guild);
  assert.equal(boon.granted, 1, 'the same party granted its boon twice');
  assert.equal(guildFactor(state, target.config, 'raider_watch', 'surface'), target.config.guild.effects.raider_watch.factor);
  assert.equal(state.modifierLedger.raidDeathRate.surface.factors.guild, target.config.guild.effects.raider_watch.factor, 'the ledger misses the guild factor');
  // A recalled party grants nothing.
  homecoming(target, 'herb_gathering', true);
  testing.advanceParties(state, target.config, anySeason, state.guild);
  assert.ok(!state.guild.boons.herb_gathering, 'a recalled party granted its boon');
  // A timed boon ends at its end tick.
  state.tick = boon.until;
  assert.equal(guildFactor(state, target.config, 'raider_watch', 'surface'), 1, 'the boon outlived its end tick');
  assert.equal(state.modifierLedger.raidDeathRate.surface.factors.guild, 1);
});

check('seals_hold_on_their_floor_cap_and_wear_away', () => {
  const target = withEffects(boardState(5));
  const state = target.state;
  const effect = target.config.guild.effects.seal_burrows;
  for (let n = 0; n < effect.maxSeals + 1; n += 1) {
    homecoming(target, 'seal_burrows', false, 5);
    testing.advanceParties(state, target.config, anySeason, state.guild);
  }
  const full = effect.factor ** effect.maxSeals;
  assert.ok(Math.abs(floorFactor(state, target.config, 'seal_burrows', 5) - full) < 1e-12, 'seals above their cap or missing');
  assert.equal(floorFactor(state, target.config, 'seal_burrows', 6), 1, 'a seal held on another floor');
  assert.ok(Math.abs(state.modifierLedger.deepRaidSpawn.d5.factors.guild - full) < 1e-12, 'the ledger misses the seal factor');
  const sealed = Number(state.tick);
  state.tick = sealed + effect.erodeTicks;
  assert.ok(Math.abs(floorFactor(state, target.config, 'seal_burrows', 5) - effect.factor ** (effect.maxSeals - 1)) < 1e-12, 'no seal wore away');
  // A new seal adds to the seals still standing and restarts the wear.
  homecoming(target, 'seal_burrows', false, 5);
  testing.advanceParties(state, target.config, anySeason, state.guild);
  assert.ok(Math.abs(floorFactor(state, target.config, 'seal_burrows', 5) - full) < 1e-12, 'a new seal did not rebuild the floor');
  state.tick = Number(state.tick) + effect.erodeTicks * effect.maxSeals;
  assert.equal(floorFactor(state, target.config, 'seal_burrows', 5), 1, 'seals outlived their wear');
  // No floor, no seal: a surface offer of the type grants nothing.
  const before = state.guild.boons.seal_burrows.granted;
  homecoming(target, 'seal_burrows');
  testing.advanceParties(state, target.config, anySeason, state.guild);
  assert.equal(state.guild.boons.seal_burrows.granted, before, 'a seal without a floor was granted');
});

check('charts_hold_on_their_floor_and_expire', () => {
  const target = withEffects(boardState(5));
  const state = target.state;
  const effect = target.config.guild.effects.frontier_chart;
  homecoming(target, 'frontier_chart', false, 7);
  testing.advanceParties(state, target.config, anySeason, state.guild);
  assert.equal(floorFactor(state, target.config, 'frontier_chart', 7), effect.factor);
  assert.equal(floorFactor(state, target.config, 'frontier_chart', 8), 1, 'a chart held on another floor');
  assert.equal(state.modifierLedger.deepRaidCasualty.d7.factors.guild, effect.factor);
  state.tick = Number(state.tick) + effect.durationTicks;
  assert.equal(floorFactor(state, target.config, 'frontier_chart', 7), 1, 'the chart outlived its duration');
  const view = describeBoons(state, target.config).find((boon) => boon.mission === 'frontier_chart');
  assert.ok(view && !view.active && view.floors.length === 0, 'an expired chart still shows');
});

check('raider_watch_lowers_the_raid_toll', () => {
  // The same raid on the same valley, with and without a raider watch in force.
  const tolls = [false, true].map((watched) => {
    const target = withEffects(fromFirstOut());
    // The old raids' end-of-raid toll; with raids of place the watch lowers each strike's death factor the same way.
    target.config.raids = { ...target.config.raids, deathRate: { min: 0.5, max: 0.5 }, spatial: { ...target.config.raids.spatial, enabled: false } };
    for (const dwarf of target.state.dwarves) dwarf.homeId = null;
    if (watched) target.state.guild.boons = { raider_watch: { until: Number(target.state.tick) + 100, granted: 1 } };
    endRaidNow(target);
    return target.state.raidStats.lastRaidDeaths;
  });
  assert.ok(tolls[0] > 0, 'the test raid killed nobody');
  assert.ok(tolls[1] < tolls[0], `raider watch did not lower the toll (${tolls[1]} against ${tolls[0]})`);
});

check('panel_is_read_only', () => {
  const state = session.state;
  state.ui = state.ui || {};
  const items = listGuildItems(state, config);
  assert.ok(items.length > 0, 'nothing to list');
  const before = structuredClone(state.guild);
  const random = Math.random;
  Math.random = () => { throw new Error('the guild panel drew a random number'); };
  try {
    for (const detail of [null, items[0].key, items[items.length - 1].key]) {
      state.ui.guildPanel = { open: true, selected: items[0].key, detail };
      const panel = buildGuildPanel(state, config, RUNTIME);
      assert.ok(panel && panel.lines.length === panel.height, 'panel height');
      assert.ok(panel.lines.every((line) => Array.from(line.text).length === panel.width), 'panel row width');
      assert.ok(resolveKeyBarKeys(state).some(([key]) => key === 'g'), 'guild key missing on the open panel');
    }
  } finally {
    Math.random = random;
    state.ui.guildPanel = { open: false, selected: null, detail: null };
  }
  assert.ok(isDeepStrictEqual(before, state.guild), 'the panel changed the guild');
  assert.ok(summarizeGuild(state, config).parties.every((entry) => entry.progress >= 0 && entry.progress <= 1));
});

check('panel_cards_and_profiles', () => {
  const state = fromFirstOut().state;
  const items = listGuildItems(state, config);
  assert.ok(items.some((item) => item.kind === 'party') && items.some((item) => item.kind === 'offer'), 'no party and offer to draw');
  const themed = Object.keys(baseConfig.display.themes).flatMap((theme) => [false, true].map((colorblind) => {
    const variant = structuredClone(baseConfig);
    variant.display.theme = theme;
    variant.display.colorblind = { ...(variant.display.colorblind || {}), enabled: colorblind };
    return getColorConfig(variant).map;
  }));
  const before = structuredClone(state.guild);
  const random = Math.random;
  Math.random = () => { throw new Error('the guild panel drew a random number'); };
  try {
    for (const [columns, rows] of [[180, 56], [120, 40], [100, 30], [80, 24]]) {
      const runtime = buildRuntime(baseConfig.display, { columns, rows });
      const views = [null, ...items.map((item) => item.key)];
      for (const detail of views) {
        for (const selected of [items[0].key, items[items.length - 1].key]) {
          state.ui = { ...(state.ui || {}), guildPanel: { open: true, selected, detail, scroll: 0 } };
          const panel = buildGuildPanel(state, config, runtime);
          const at = `${columns}x${rows} ${detail || 'board'}`;
          assert.ok(panel && panel.lines.length === panel.height, `panel height at ${at}`);
          assert.ok(panel.lines.every((line) => Array.from(line.text).length === panel.width), `panel row width at ${at}`);
          const text = panel.lines.map((line) => line.text).join('\n');
          for (const char of text) assert.ok(char === '\n' || CP437.has(char) || char === '◆' || (detail && MAP_GLYPHS.has(char)), `${char} is not a CP437 character (${at})`);
          const keys = new Set(panel.lines.flatMap((line) => (line.spans || []).map((span) => span.colorKey)));
          for (const map of themed) for (const key of keys) assert.ok(map[key], `colour ${key} missing from a theme (${at})`);
          if (!detail) {
            // The selected card's title row is on screen, drawn on the selection bar.
            assert.ok(panel.lines.some((line) => (line.spans || []).some((span) => span.colorKey === 'menu_selected')), `selected card off screen at ${at}`);
            if (selected === items[0].key) assert.ok(text.includes('ON THE ROAD'), `parties section missing at ${at}`);
          } else {
            const item = items.find((entry) => entry.key === detail);
            assert.ok(text.includes('TIMELINE'), `no timeline at ${at}`);
            if (item.kind === 'party' && rows >= 40) assert.ok(text.includes('☻'), `the party is not drawn at ${at}`);
          }
        }
      }
    }
    // Arrow keys: left and right walk the board's order, up and down change card row, a profile scrolls.
    const runtime = buildRuntime(baseConfig.display, { columns: 180, rows: 56 });
    state.ui.guildPanel = { open: true, selected: items[0].key, detail: null, scroll: 0 };
    assert.equal(guildNeighbour(state, config, runtime, 1, 0), items[1].key, 'right did not move to the next card');
    assert.equal(guildNeighbour(state, config, runtime, -1, 0), items[0].key, 'left moved past the first card');
    const down = guildNeighbour(state, config, runtime, 0, 1);
    assert.ok(down && down !== items[0].key, 'down did not leave the first card row');
    state.ui.guildPanel.selected = down;
    assert.equal(guildNeighbour(state, config, runtime, 0, -1), items[0].key, 'up did not come back to the first card row');
    const small = buildRuntime(baseConfig.display, { columns: 80, rows: 24 });
    const party = items.find((item) => item.kind === 'party');
    state.ui.guildPanel = { open: true, selected: party.key, detail: party.key, scroll: 0 };
    const max = guildDetailMaxScroll(state, config, small);
    assert.ok(max > 0, 'a long profile on a small panel does not scroll');
    const top = buildGuildPanel(state, config, small).lines.map((line) => line.text).join('\n');
    state.ui.guildPanel.scroll = max;
    const bottom = buildGuildPanel(state, config, small).lines.map((line) => line.text).join('\n');
    assert.ok(top !== bottom && bottom.includes('more above') && top.includes('more below'), 'the profile did not scroll');
    // Routes: a surface path walks from the village centre to the destination one step at a time.
    for (const offer of [...state.guild.offers, ...state.guild.parties.map((entry) => entry.offer)]) {
      if (!offer.destination || offer.destination.depth) continue;
      const village = state.villages.find((entry) => entry.id === offer.destination.villageId);
      const path = tracePath(state, village.center, offer.destination);
      assert.ok(path && path.length - 1 === offer.destination.steps, `route of ${offer.id} is not ${offer.destination.steps} steps`);
      assert.deepEqual(path[0], { x: village.center.x, y: village.center.y }, 'route does not leave the village');
      assert.deepEqual(path[path.length - 1], { x: offer.destination.x, y: offer.destination.y }, 'route does not reach the goal');
      assert.ok(path.every((cell, index) => !index || Math.abs(cell.x - path[index - 1].x) + Math.abs(cell.y - path[index - 1].y) === 1), 'route jumps');
      assert.ok(path.every((cell) => state.terrain.walkable[cell.y][cell.x]), 'route crosses unwalkable ground');
    }
    for (const entry of state.guild.parties) {
      const share = awayShare(entry);
      assert.ok(share >= 0 && share <= 1, 'party position off its route');
      // On the trip bar the party sits inside its current phase, which its label points at.
      for (const width of [20, 51, 110]) {
        const widths = phaseWidths(entry.offer, width);
        const index = phaseIndex(entry);
        const start = widths.slice(0, index).reduce((sum, cells) => sum + cells, 0);
        const column = markerColumn(entry.offer, entry, width);
        assert.ok(column >= start && column < start + widths[index], `party drawn outside its phase at width ${width}`);
        const bar = tripBar(entry.offer, entry, width).map((part) => part.text).join('');
        assert.equal(bar.length, width, 'trip bar width');
        assert.equal(bar[column], '☻', 'party missing from its bar');
        assert.ok(tripLabels(entry.offer, width, ' ', null, false, entry).map((part) => part.text).join('').includes('►'), 'current phase not pointed at');
      }
    }
  } finally {
    Math.random = random;
    state.ui.guildPanel = { open: false, selected: null, detail: null, scroll: 0 };
  }
  assert.ok(isDeepStrictEqual(before, state.guild), 'the panel changed the guild');
});

check('sealed_gate_scene', () => {
  const session = createGameSession(offConfig, RUNTIME, { seed: 101 });
  const state = session.state;
  state.ui = { ...(state.ui || {}), guildPanel: { open: true, selected: null, detail: null } };
  const random = Math.random;
  Math.random = () => { throw new Error('the gate scene drew a random number'); };
  try {
    // Every theme's palette carries every colour the scene uses.
    const themed = Object.keys(baseConfig.display.themes).map((theme) => {
      const config = structuredClone(baseConfig);
      config.display.theme = theme;
      return getColorConfig(config).map;
    });
    const sizes = [[160, 50, 'large'], [120, 40, 'large'], [80, 24, 'compact']];
    for (const [columns, rows, kind] of sizes) {
      const runtime = buildRuntime(baseConfig.display, { columns, rows });
      const panel = buildGuildPanel(state, offConfig, runtime, { animationMs: 12345 });
      assert.ok(panel && panel.lines.length === panel.height, `panel height at ${columns}x${rows}`);
      assert.ok(panel.lines.every((line) => Array.from(line.text).length === panel.width), `panel row width at ${columns}x${rows}`);
      const text = panel.lines.map((line) => line.text).join('\n');
      assert.ok(text.includes('▲') && text.includes('Φ') && text.includes('║║'), `no gate scene at ${columns}x${rows}`);
      assert.ok(text.includes('No guild hall stands'), `caption missing at ${columns}x${rows}`);
      for (const char of text) assert.ok(char === '\n' || CP437.has(char) || char === '◆', `${char} is not a CP437 character`);
      const keys = new Set(panel.lines.flatMap((line) => (line.spans || []).map((span) => span.colorKey)));
      for (const map of themed) for (const key of keys) assert.ok(map[key], `colour ${key} missing from a theme`);
      assert.equal(text.includes('▐██▌') ? 'large' : 'compact', kind, `gate size at ${columns}x${rows}`);
    }
    const still = buildGuildGateLines(100, 26, baseConfig, null);
    assert.ok(still && still.every((row) => Array.from(row.text).length === 100), 'scene row width');
    assert.deepEqual(buildGuildGateLines(100, 26, baseConfig, undefined), still, 'the scene moved without a clock');
    const off = structuredClone(baseConfig);
    off.display.guild_gate.animations = false;
    assert.deepEqual(buildGuildGateLines(100, 26, off, 5000), still, 'the scene moved with the animations off');
    assert.deepEqual(buildGuildGateLines(100, 26, baseConfig, 5000), buildGuildGateLines(100, 26, baseConfig, 5000), 'one clock, two frames');
    const frames = new Set();
    for (let ms = 0; ms < 4000; ms += 160) frames.add(JSON.stringify(buildGuildGateLines(100, 26, baseConfig, ms)));
    assert.ok(frames.size > 4, 'the torches, runes and stars do not move on the clock');
    assert.equal(buildGuildGateLines(30, 10, baseConfig, 0), null, 'a gate drawn where none fits');
    const disabled = structuredClone(baseConfig);
    disabled.display.guild_gate.enabled = false;
    const plain = buildGuildPanel(state, disabled, RUNTIME, { animationMs: 0 }).lines.map((line) => line.text).join('\n');
    assert.ok(!plain.includes('▲') && plain.includes('No guild hall stands'), 'scene drawn while off');
  } finally {
    Math.random = random;
  }
});

console.log(`guild contracts: ${results.length} passed (${results.join(', ')})`);
