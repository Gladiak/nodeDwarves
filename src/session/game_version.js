'use strict';

const crypto = require('crypto');
const { version: GAME_VERSION } = require('../../package.json');

// Saves written before game versions existed (engine-fingerprint saves) belong to this release.
const LEGACY_SAVE_VERSION = '3.0.0';

// Save upgrades, oldest first. Each entry lifts a session saved by any earlier version to `to`;
// `upgradeSession` runs every step above the save's version up to the running game version.
// Add one whenever a release changes the saved session graph (new state, renamed or removed fields).
// The switches the 3.7.0 release turns on in saved colonies.
const RELEASE_3_7_SWITCHES = [
  'raids.spatial.enabled', 'raids.patrols.enabled', 'waterCrossing.enabled', 'waterCrossing.flightByPath',
  'waterCrossing.bridges.enabled', 'salt.rock.enabled', 'salt.preserve.enabled', 'salt.herds.enabled',
  'fishing.weirs.enabled',
];

// The rules a colony saved before 3.8.0 keeps: its Age began under the artifacts, so the lode (whose books would start
// empty mid-Age) and the mine rules tuned for it stay off; it gains the release's other new keys (latrine levels, no
// building in rivers and lakes) from the defaults on load.
const RELEASE_3_8_KEEP = {
  'endgame.trigger': 'artifacts',
  'workPlan.lodeMining.enabled': false,
  'structures.mine.minersPerLevel': 0,
  'structures.mine.maxPerVillage': 0,
  'underrealm.economy.veins.miner_pace': 0,
};

// The terrain switch a colony saved before 3.8.1 turns on (E255): its saved config has the altitude zonation off,
// while the massifs and the woods, keys it lacks, come on from the defaults; with the zonation on its next Age draws
// the release's whole terrain, not massifs and woods without their hill pastures and montane forest.
const RELEASE_3_8_1_SWITCHES = ['display.terrain.relief.zonation.enabled'];

// The Merchants' switches the 4.1.0 release turns on in saved colonies (TRADE.md, E281-E283).
const RELEASE_4_1_SWITCHES = [
  'trade.money.enabled', 'trade.caravans.enabled', 'trade.export.enabled', 'trade.spending.enabled', 'trade.house.enabled',
];

// The rules 4.3.0 changes in saved colonies (REALISM.md R1-R3 and R6, E288-E301): dropped from the saved config, so the
// load takes them from the running rules.
// A 4.2.0 colony holds only the first, saved as 0; the others are those of a development build saved with them off.
const RELEASE_4_3_FROM_DEFAULTS = [
  'agriculture.tend.workTicks', 'agriculture.calendar.enabled', 'herding.hay.enabled', 'health.waterQuality.enabled',
  'health.diet.enabled', 'disasters.floods.enabled', 'disasters.fires.enabled', 'outposts.dryPopulationPer',
];

// The food, water and family rules of a colony saved before 4.4.0 (STRUGGLE.md, E299-E305). They belong together: the
// new costs on the old yields would starve a colony no one led into it, so it keeps the economy it was founded on, in
// its later Ages too. Only values its saved config lacks are written.
const RELEASE_4_4_KEEP = {
  'demography.births.enabled': false,
  'demography.prosperity.ploughableOnly': false,
  'population.death.frailty.enabled': false,
  'agriculture.reaping.enabled': false,
  'agriculture.sowToReap.enabled': false,
  'agriculture.clearing.workTicks': 100,
  'agriculture.clearing.hands': 1,
  'agriculture.threshing.enabled': false,
  'agriculture.seed.enabled': false,
  'disasters.floods.great.enabled': false,
  'schism.balance.enabled': false,
  'agriculture.plan.perVillage': false,
  'herding.murrain.enabled': false,
  'herding.hay.slaughterYield': 4,
  'climate.irrigatedYears.enabled': false,
  'climate.longRains.enabled': false,
  'health.weakness.enabled': false,
  'health.shortRations.enabled': false,
  'health.famine.enabled': false,
  'health.warmth.enabled': false,
  'health.diet.needs.protein.minShare': 0.05,
  'health.diet.needs.greens.minShare': 0.02,
  'health.diet.forage.ahead.storeShare': 0.03,
  'preservation.spoilage.grainPerTick': 0,
  'raids.spatial.bellSight': 0,
  'workPlan.thirstFirst.share': 0,
  'workPlan.nearestWork': false,
  'workPlan.brewing.breadFirst': false,
  'waterWorks.perVillage': false,
  'resources.nodeRegen.scale.water': 1,
  'resources.claimRefill': false,
  'resources.openRivers': false,
  'jobs.gatherYield.water': 1,
  'jobs.seasonalWater': true,
};

// The prevention package (E346-E347, on since 2026-12-30) changes the balance of a colony already under way: one saved
// before its switches existed, at any version, keeps playing without them.
const PREVENTION_KEEP = {
  'agriculture.sowToReap.weighHands': false,
  'agriculture.barn.fields.enabled': false,
  'agriculture.barn.ale.enabled': false,
  'agriculture.barn.births.enabled': false,
  'workPlan.harvestFirst.enabled': false,
};

// Whether a config holds a dotted path.
function hasPath(config, path) {
  let node = config;
  for (const key of path.split('.')) {
    if (!node || typeof node !== 'object' || !(key in node)) return false;
    node = node[key];
  }
  return true;
}

// Drop a dotted config path, if the config has it.
function dropPath(config, path) {
  const keys = path.split('.');
  let node = config;
  for (const key of keys.slice(0, -1)) {
    node = node && typeof node[key] === 'object' ? node[key] : null;
    if (!node) return;
  }
  delete node[keys[keys.length - 1]];
}

// Set a dotted config path, creating the objects on the way.
function setPath(config, path, value) {
  const keys = path.split('.');
  let node = config;
  for (const key of keys.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== 'object') node[key] = {};
    node = node[key];
  }
  node[keys[keys.length - 1]] = value;
}

// Write the values a saved config lacks from a list of its old rules; what it holds stays.
function keepOwnRules(config, rules) {
  for (const [path, value] of Object.entries(rules)) if (!hasPath(config, path)) setPath(config, path, value);
}

const MIGRATIONS = [
  // 3.2.0: the Explorers' Guild is on (E142). A 3.1.0 colony has no guild state and no `guild` config: it gains
  // the section from the defaults on load (`fillMissingConfig`) and its guild starts empty (rank I, no parties,
  // `ensureGuildState`) on its next tick, so nothing in the saved graph needs lifting.
  { to: '3.2.0', migrate: () => {} },
  // 3.3.0: no saved field changed (presentation, gate and tuning). A 3.2.0 colony keeps its saved values (its crew
  // placement and weather included) and gains the new keys from the defaults on load: seasonal weather
  // (`weather.seasonal`), the walker window (`population.pathing.field.stayInWindow`), the wider well search
  // (`waterWorks.maxSiteRadius`), the house and household switches (off), the interface language and the lens.
  { to: '3.3.0', migrate: () => {} },
  // 3.4.0: no saved field of a colony changed: a 3.3.0 colony keeps its saved values
  // and gains the new keys from the defaults on load (the well switches `waterWorks.gatherCost` and `payAtStart`,
  // off, and the ruins option).
  { to: '3.4.0', migrate: () => {} },
  // 3.5.0: no saved field of the session graph changed (the shape digest is the 3.4.0 one). A 3.4.0 colony keeps its
  // saved values and gains the new keys from the defaults on load (village shapes, field districts and levels, the
  // wild herds' ranges, the raids' `shelterBelow`, the Underrealm's geology and water); Underrealm floors already
  // carved stay as saved, and floors drawn by the new view keep their cave terrain.
  { to: '3.5.0', migrate: () => {} },
  // 3.6.0: the sea and fishing (E212). New saved state appears once a colony plays with the new switches: `fishery`
  // (stock books, fresh fish, cured fish), `seaWorks` (boats, salt) and `coastalWater` (well salinity, cisterns); each
  // is created on the first tick that needs it, so nothing in a 3.5.0 colony needs lifting. A 3.5.0 colony gains the
  // `fishing`, `salt` and `coastalWater` sections from the defaults on load (switched on) and fishes its lakes and
  // rivers; its map was drawn before the sea existed, so its coast stays a lake and no boat sails there.
  { to: '3.6.0', migrate: () => {} },
  // 3.7.0: the credibility release (E218-E219). Raids of place with the alarm bell and guard patrols, the water's
  // crossings with bridges, salt for the land and the weirs are switched on. A 3.6.0 colony saved its config with
  // these switches off: they are turned on here so every colony plays the release's rules (keys it lacks come from
  // the defaults on load, on). New saved state (`patrols`, `waterCrossing`, the weirs, `dwarf.patrol`) is created on
  // the first tick that needs it, so nothing else in the graph needs lifting.
  { to: '3.7.0', migrate: (session) => {
    const config = session && session.config;
    if (!config) return;
    for (const path of RELEASE_3_7_SWITCHES) {
      const keys = path.split('.');
      let node = config;
      for (const key of keys.slice(0, -1)) node = node && typeof node[key] === 'object' ? node[key] : null;
      if (node && keys[keys.length - 1] in node) node[keys[keys.length - 1]] = true;
    }
  } },
  // 3.8.0: the lode Age end (LODE.md, E224-E228). A colony saved before it lived its Age under the artifacts; it
  // keeps that rule and the old mines (`RELEASE_3_8_KEEP`) until its Age ends, and every later Age too, since a
  // loaded colony keeps its saved rules. New saved state (`state.lode`, the latrines' `health.raises`) is created on
  // the first tick that needs it, so nothing else in the graph needs lifting.
  { to: '3.8.0', migrate: (session) => {
    const config = session && session.config;
    if (!config) return;
    for (const [path, value] of Object.entries(RELEASE_3_8_KEEP)) setPath(config, path, value);
  } },
  // 3.8.1: massifs, valley and montane woods and the altitude zonation (E255). The map a colony stands on is kept in
  // its state, so only its next Age draws the new terrain; the zonation is turned on (`RELEASE_3_8_1_SWITCHES`) and
  // the new keys come from the defaults on load. No saved state is added.
  { to: '3.8.1', migrate: (session) => {
    const config = session && session.config;
    if (!config) return;
    for (const path of RELEASE_3_8_1_SWITCHES) setPath(config, path, true);
  } },
  // 4.0.0: the desktop window (DESKTOP.md, E256-E276), cart tracks and footpaths drawn as scenery (E272) and larger
  // worlds that play like the measured one (E267, nothing changes up to 190x60). No saved state is added and no saved
  // value changes: a 3.8 colony plays on as it was.
  { to: '4.0.0', migrate: () => {} },
  // 4.1.0: the Merchants (TRADE.md, E281-E283): money, the council's trade with the towns beyond the map's edge,
  // caravans and ships, work for export, what money buys and the merchant house. A 4.0.0 colony has no `trade`
  // section and gains it from the defaults on load (switched on); one saved with the switches off (a development
  // build) has them turned on here (`RELEASE_4_1_SWITCHES`). The new saved state (`state.trade`, a dwarf's
  // `tradeCaravanId`) is created on the first tick that needs it, so nothing else in the graph needs lifting. The
  // trails' births (`state.trails`, `display.trails.growth`) start on a loaded colony's first tick with every source
  // standing then drawn whole.
  { to: '4.1.0', migrate: (session) => {
    const config = session && session.config;
    if (!config || !config.trade) return;
    for (const path of RELEASE_4_1_SWITCHES) setPath(config, path, true);
  } },
  // 4.2.0: the inert fields the maintenance pass kept (E215) are dropped: `houseStorage` (house storage, never
  // adopted), the landmarks' record (the landmark system, off since game v2) and the old birth rule's
  // `resourceFactorSum` and `crowdingFactorSum` (both factors 1 since game v2). Nothing reads them.
  { to: '4.2.0', migrate: (session) => {
    const state = session && session.state;
    if (!state) return;
    delete state.houseStorage;
    delete state.landmarks;
    if (state.reproductionStats) {
      delete state.reproductionStats.resourceFactorSum;
      delete state.reproductionStats.crowdingFactorSum;
    }
  } },
  // 4.3.0: realism (REALISM.md R1-R3 and R6, E288-E301): water and disease, the farming calendar and haymaking, diet,
  // floods and fires, and the second village of a colony short of water. The rules come from the defaults on load
  // (`RELEASE_4_3_FROM_DEFAULTS`). The new saved state (`state.disasters`, the health, herd and crop records) is
  // created on the first tick that needs it, so nothing else in the graph needs lifting.
  { to: '4.3.0', migrate: (session) => {
    const config = session && session.config;
    if (!config) return;
    for (const path of RELEASE_4_3_FROM_DEFAULTS) dropPath(config, path);
  } },
  // 4.4.0: a colony that struggles (STRUGGLE.md, E299-E305): seed corn, threshing, reaping by a gang, droughts that
  // reach watered fields, the long rains, murrain, weakness, births as families live them, yields on one scale and the
  // mends of the water and field work. New colonies play it; one saved before keeps its own rules
  // (`RELEASE_4_4_KEEP`). The new saved state is created on the first tick that needs it.
  { to: '4.4.0', migrate: (session) => {
    const config = session && session.config;
    if (!config) return;
    keepOwnRules(config, RELEASE_4_4_KEEP);
  } },
];

// The saved-graph shape a version crystallizes: a digest of the session, state and dwarf keys of a
// fixed reference game (`scripts/test/test_save_contracts.js` recomputes it). A change to that shape needs a
// new game version in package.json, a migration above and the new digest here. Q1 re-pinned the digest at the
// same version: no key was added or removed in code, but the reference game no longer has an idle dwarf at its
// end, so the optional `idleTarget*` dwarf keys (set only while a dwarf wanders) are absent from the sample.
const SESSION_SHAPE = { version: '4.4.0', digest: 'fc05a482731480c6' };

// Compare dotted numeric versions: negative when a < b, zero when equal, positive when a > b.
function compareVersions(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] || 0) - (right[index] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

// A save's game version; saves from before versioning count as the legacy release.
function getSaveVersion(body) {
  return typeof body.gameVersion === 'string' && /^\d+(\.\d+)*$/.test(body.gameVersion) ? body.gameVersion : LEGACY_SAVE_VERSION;
}

// Refuse saves from a newer release: this build cannot know what they contain.
function assertLoadable(saveVersion, gameVersion = GAME_VERSION) {
  if (compareVersions(saveVersion, gameVersion) > 0) {
    throw new Error(`Saved by NodeDwarves v${saveVersion}; this is v${gameVersion}. Update the game to load it.`);
  }
}

// Add config keys the saved colony does not have yet from the running game's defaults; never
// overwrite a saved value, so the colony keeps its own rules and gains only what is new.
function fillMissingConfig(saved, defaults) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved) || !defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return saved;
  for (const [key, value] of Object.entries(defaults)) {
    if (!(key in saved)) saved[key] = structuredClone(value);
    else fillMissingConfig(saved[key], value);
  }
  return saved;
}

// Bring a loaded session up to the running release: every migration step above its version in order,
// then the config keys it lacks (also for a save of the same version). Returns the version it came from
// (null when it was already this version).
function upgradeSession(session, saveVersion, options = {}) {
  const gameVersion = options.gameVersion || GAME_VERSION;
  const migrations = options.migrations || MIGRATIONS;
  assertLoadable(saveVersion, gameVersion);
  const same = compareVersions(saveVersion, gameVersion) === 0;
  if (!same) {
    for (const step of migrations) {
      if (compareVersions(step.to, saveVersion) > 0 && compareVersions(step.to, gameVersion) <= 0) step.migrate(session);
    }
  }
  if (options.defaults && session.config && hasPath(options.defaults, 'agriculture.barn')) keepOwnRules(session.config, PREVENTION_KEEP);
  // Keys added to config.json since the save was written (new colours, new thresholds) reach every loaded
  // colony, of the same version too; saved values are never overwritten.
  if (options.defaults) fillMissingConfig(session.config, options.defaults);
  return { session, upgradedFrom: same ? null : saveVersion };
}

// Sorted key list of an object (or the union over a list of objects).
function keysOf(values) {
  const keys = new Set();
  for (const value of values) if (value && typeof value === 'object') Object.keys(value).forEach((key) => keys.add(key));
  return [...keys].sort();
}

// Digest of the saved-graph shape of a session (top-level session, state and dwarf keys).
function sessionShapeDigest(session) {
  const shape = { session: keysOf([session]), state: keysOf([session.state]), dwarf: keysOf(session.state.dwarves || []) };
  return crypto.createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 16);
}

module.exports = {
  GAME_VERSION, LEGACY_SAVE_VERSION, MIGRATIONS, SESSION_SHAPE,
  compareVersions, getSaveVersion, assertLoadable, fillMissingConfig, upgradeSession, sessionShapeDigest,
};
