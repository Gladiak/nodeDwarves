'use strict';

// Explorers' Guild effects (EVIDENCE.md plan 6.1, stages 2-3): a completed mission grants the colony a
// boon that lowers one avoidable cause of death. Timed boons (raider watch, hunting-route survey, herb
// gathering) last `durationTicks` from the party's return, renewed by the next completion, never stacked.
// Stage 3 boons hold on the Underrealm floor the party served: each sealed burrow multiplies the floor's
// deep-raid spawn chance (up to `maxSeals`, one wearing away every `erodeTicks`), a frontier chart multiplies
// the floor's deep-raid casualty chance for `durationTicks`. (The ruins scouting charges of stage 2 were
// removed in E142: no ruins death fell after their rank, E134.) Each effect has its own switch in
// `guild.effects.<mission>` (all on since E137 and E141) and enters the consumer through the
// modifier ledger as the factor `guild`. With the guild or the effect off, nothing is read or recorded and the
// factor is exactly 1. No random draws.

const { composeModifiers } = require('../modifier_ledger');

// Mission id -> ledger quantity and kind of boon.
const EFFECTS = {
  raider_watch: { quantity: 'raidDeathRate', kind: 'timed', factor: 0.6 },
  hunting_survey: { quantity: 'huntDeathRisk', kind: 'timed', factor: 0.6 },
  herb_gathering: { quantity: 'diseaseMortality', kind: 'timed', factor: 0.7 },
  seal_burrows: { quantity: 'deepRaidSpawn', kind: 'seals', factor: 0.5 },
  frontier_chart: { quantity: 'deepRaidCasualty', kind: 'chart', factor: 0.6 },
};

// Number with a fallback.
function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Settings of one mission's effect, or null when the guild or the effect is off.
function effectSettings(config, mission) {
  const guild = config && config.guild;
  const spec = EFFECTS[mission];
  if (!spec || !guild || guild.enabled !== true) return null;
  const raw = guild.effects && guild.effects[mission];
  if (!raw || raw.enabled !== true) return null;
  return {
    mission,
    quantity: spec.quantity,
    kind: spec.kind,
    factor: Math.min(1, Math.max(0, num(raw.factor, spec.factor))),
    durationTicks: Math.max(0, Math.floor(num(raw.durationTicks, spec.kind === 'chart' ? 800 : 400))),
    maxSeals: Math.max(1, Math.floor(num(raw.maxSeals, 3))),
    erodeTicks: Math.max(1, Math.floor(num(raw.erodeTicks, 1200))),
  };
}

// The boon record of a mission (created on first grant).
function boonOf(state, mission, create) {
  const guild = state && state.guild;
  if (!guild) return null;
  if (!guild.boons && !create) return null;
  guild.boons = guild.boons || {};
  if (!guild.boons[mission] && create) guild.boons[mission] = { until: 0, granted: 0 };
  return guild.boons[mission] || null;
}

// Seals still standing on a floor record at `tick`: one wears away every `erodeTicks` since the last seal.
function sealsStanding(record, tick, settings) {
  if (!record) return 0;
  const worn = Math.floor(Math.max(0, tick - num(record.since)) / settings.erodeTicks);
  return Math.max(0, Math.min(settings.maxSeals, num(record.count) - worn));
}

// A completed party grants its mission's boon (no-op when the effect is off). Called only for a party that
// came home with survivors and was not recalled, once per party; Underrealm boons hold on the party's floor.
function grantBoon(state, config, mission, offer = null) {
  const settings = effectSettings(config, mission);
  if (!settings) return false;
  const tick = num(state.tick);
  const depth = Math.floor(num(offer && offer.destination && offer.destination.depth, 0));
  if ((settings.kind === 'seals' || settings.kind === 'chart') && depth <= 0) return false;
  const boon = boonOf(state, mission, true);
  if (settings.kind === 'timed') boon.until = Math.max(num(boon.until), tick + settings.durationTicks);
  else {
    boon.byDepth = boon.byDepth || {};
    const key = String(depth);
    if (settings.kind === 'seals') {
      boon.byDepth[key] = { count: Math.min(settings.maxSeals, sealsStanding(boon.byDepth[key], tick, settings) + 1), since: tick };
    } else {
      boon.byDepth[key] = Math.max(num(boon.byDepth[key]), tick + settings.durationTicks);
    }
  }
  boon.granted += 1;
  return true;
}

// The guild factor on one Underrealm floor (seals: the factor per standing seal, compounded; chart: the
// factor while the floor's chart is current), recorded in the ledger under `d<depth>` whenever the effect is
// on; exactly 1 and unrecorded when the guild or the effect is off.
function floorFactor(state, config, mission, depth) {
  const settings = effectSettings(config, mission);
  if (!settings) return 1;
  const boon = boonOf(state, mission, false);
  const record = boon && boon.byDepth ? boon.byDepth[String(depth)] : null;
  const tick = num(state.tick);
  let factor = 1;
  if (settings.kind === 'seals') factor = settings.factor ** sealsStanding(record, tick, settings);
  else if (settings.kind === 'chart' && record && tick < num(record)) factor = settings.factor;
  return composeModifiers(state, config, settings.quantity, `d${depth}`, 1, [['guild', factor]]);
}

// Whether a mission's boon is in force now (timed: before its end tick; floors: on any floor).
function boonActive(state, settings) {
  const boon = boonOf(state, settings.mission, false);
  if (!boon) return false;
  const tick = num(state.tick);
  if (settings.kind === 'timed') return tick < num(boon.until);
  return floorsInForce(boon, tick, settings).length > 0;
}

// Floors where an Underrealm boon holds now: [{ depth, seals }] or [{ depth, ticksLeft }].
function floorsInForce(boon, tick, settings) {
  return Object.entries((boon && boon.byDepth) || {})
    .map(([depth, record]) => (settings.kind === 'seals'
      ? { depth: Number(depth), seals: sealsStanding(record, tick, settings) }
      : { depth: Number(depth), ticksLeft: Math.max(0, num(record) - tick) }))
    .filter((entry) => (settings.kind === 'seals' ? entry.seals > 0 : entry.ticksLeft > 0))
    .sort((a, b) => b.depth - a.depth);
}

// The guild factor on a quantity for a mission's effect: the effect's factor while its boon is in force,
// else 1; recorded in the modifier ledger under `key` whenever the effect is on. Exactly 1 and no record
// when the guild or the effect is off.
function guildFactor(state, config, mission, key) {
  const settings = effectSettings(config, mission);
  if (!settings) return 1;
  const factor = boonActive(state, settings) ? settings.factor : 1;
  return composeModifiers(state, config, settings.quantity, key, 1, [['guild', factor]]);
}

// Read-only view of the boons for panels: every effect that is on, with its state at this tick.
function describeBoons(state, config) {
  return Object.keys(EFFECTS)
    .map((mission) => effectSettings(config, mission))
    .filter(Boolean)
    .map((settings) => {
      const boon = boonOf(state, settings.mission, false);
      const tick = num(state && state.tick);
      return {
        mission: settings.mission,
        quantity: settings.quantity,
        factor: settings.factor,
        kind: settings.kind,
        active: boonActive(state, settings),
        ticksLeft: settings.kind === 'timed' && boon ? Math.max(0, num(boon.until) - tick) : 0,
        floors: settings.kind === 'seals' || settings.kind === 'chart' ? floorsInForce(boon, tick, settings) : [],
        granted: boon ? num(boon.granted) : 0,
      };
    });
}

// The effect a mission would grant, for offer and party texts (null when it grants none).
function missionEffect(config, mission) {
  const settings = effectSettings(config, mission);
  if (!settings) return null;
  return { quantity: settings.quantity, factor: settings.factor, kind: settings.kind,
    durationTicks: settings.durationTicks, maxSeals: settings.maxSeals, erodeTicks: settings.erodeTicks };
}

module.exports = { EFFECTS, effectSettings, grantBoon, guildFactor, floorFactor, describeBoons, missionEffect };
