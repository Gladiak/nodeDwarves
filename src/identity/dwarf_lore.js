'use strict';

const { t, interpolate, languageOf, SOURCE_LANGUAGE } = require('../i18n');

const NAME_START = [
  'Bal', 'Bor', 'Dor', 'Dur', 'Eld', 'Far', 'Gar', 'Gim',
  'Grim', 'Hild', 'Krag', 'Krom', 'Kor', 'Lod', 'Mor', 'Nain',
  'Nor', 'Orin', 'Rag', 'Rim', 'Skal', 'Stor', 'Thra', 'Tor',
  'Ulf', 'Var', 'Yor', 'Zan', 'Brom', 'Dain', 'Forn', 'Morn',
  'Ald', 'Bald', 'Brand', 'Beld', 'Dran', 'Ebr', 'Fald', 'Gald',
  'Harn', 'Jor', 'Keld', 'Kurn', 'Lorn', 'Marn', 'Norn', 'Odr',
  'Ror', 'Skar', 'Thom', 'Urd', 'Vorn', 'Wald', 'Yarn', 'Zor',
];

const NAME_END = [
  'adin', 'ain', 'ar', 'bek', 'dan', 'dir', 'dor', 'drim',
  'dur', 'fast', 'gar', 'grim', 'grom', 'helm', 'in', 'kar',
  'lak', 'lin', 'mar', 'mir', 'mund', 'rak', 'rik', 'rin',
  'rum', 'son', 'stor', 'thor', 'vik', 'ward', 'win', 'zor',
  'bar', 'born', 'dain', 'dil', 'din', 'dren', 'dror', 'drun',
  'farn', 'gald', 'gath', 'gorn', 'goth', 'gund', 'hild', 'karn',
  'kron', 'larn', 'loth', 'morn', 'norn', 'rann', 'rond', 'sund',
  'tarn', 'thar', 'thir', 'thram', 'thul', 'vorn', 'wulf', 'zorn',
];

const SURNAME_START = [
  'Stone', 'Iron', 'Gold', 'Copper', 'Bronze', 'Granite', 'Flint', 'Ash',
  'Oak', 'Storm', 'Frost', 'Deep', 'Dark', 'Bright', 'High', 'Low',
  'Red', 'Black', 'White', 'Gray', 'Long', 'Broad', 'Hard', 'Swift',
  'Strong', 'Silent', 'Wild', 'Stout', 'True', 'Far', 'Cold', 'Deepen',
  'Steel', 'Rune', 'Hammer', 'Anvil', 'Ember', 'Shadow', 'Ridge', 'Peak',
  'Forge', 'Cinder', 'River', 'Crag', 'Gloom', 'Sun', 'Moon', 'Root',
  'Grim', 'Dawn', 'Dusk', 'Ironroot', 'Stoneveil', 'Stormhold', 'Boulder', 'Cave',
];

const SURNAME_END = [
  'beard', 'hammer', 'shield', 'axe', 'anvil', 'delver', 'breaker', 'forge',
  'singer', 'keeper', 'watch', 'brow', 'runner', 'seeker', 'ward', 'mantle',
  'helm', 'cleaver', 'mason', 'miner', 'carver', 'bearer', 'hand', 'banner',
  'gaze', 'heart', 'root', 'stone', 'cutter', 'tread', 'hold', 'claw',
  'brand', 'guard', 'warden', 'spire', 'fist', 'stride', 'stride', 'song',
  'grip', 'torch', 'oath', 'drum', 'ring', 'crest', 'spear', 'trail',
  'vault', 'path', 'trace', 'glen', 'forge', 'edge', 'spire', 'scar',
];

const ROLE_TITLES = {
  builder: 'Oathwright',
  gatherer: 'Hearthforager',
  manager: 'Hallmaster',
  brewmaster: 'Barrel-Sage',
  provider: 'Hearthkeeper',
  guard: 'Shieldwarden',
  delver: 'Deepdelver',
};

const TRAIT_ADJECTIVES = [
  'stoic', 'fierce', 'patient', 'grim', 'bold', 'wary', 'curious', 'steadfast',
  'stout', 'loyal', 'proud', 'cunning', 'wily', 'brash', 'gentle', 'stern',
  'resolute', 'restless', 'quiet', 'keen', 'hardy', 'methodical', 'reckless', 'humble',
  'vigilant', 'ironwilled', 'kind', 'grizzled', 'practical', 'dour', 'brave', 'thoughtful',
  'unyielding', 'tenacious', 'measured', 'tempered', 'solemn', 'grave', 'gruff', 'steadyhanded',
  'watchful', 'ironbound', 'steelhearted', 'stubborn', 'reserved', 'shrewd', 'patient', 'level',
];

const TRAIT_NOUNS = [
  'hammer', 'stone', 'mason', 'delver', 'shield', 'torch', 'banner', 'anvil',
  'forge', 'pick', 'beard', 'axeblade', 'sentry', 'warden', 'seeker', 'miner',
  'carver', 'brewer', 'keeper', 'runner', 'tactician', 'scout', 'hearth', 'oak',
  'clan', 'river', 'mountain', 'oath', 'drum', 'song', 'root', 'flame',
  'citadel', 'gate', 'ridge', 'vault', 'cairn', 'spire', 'banner', 'ember',
  'crown', 'chain', 'glade', 'bridge', 'path', 'bastion', 'rune', 'stonewall',
];

const EPITHET_PREFIX = [
  'Oath-Bearer', 'Rune-Warden', 'Stone-Seer', 'Gatekeeper', 'Deep-Delver',
  'Ash-Walker', 'Ironbound', 'Forge-Kin', 'Hammer-Sworn', 'Shieldbound',
  'Crown-Guard', 'Anvil-Blessed', 'Grim-Sworn', 'Storm-Keeper', 'Ridge-Watcher',
  'Hearth-Sentinel', 'Vault-Warden', 'Night-Anchor', 'Steel-Root', 'Ember-Voice',
  'Stone-Caller', 'Oath-Keeper', 'Deep-Anchor', 'Hall-Bound', 'Iron-Hearted',
  'Forge-Guard', 'Cinder-Wise', 'Rune-Bound', 'Peak-Holder', 'Wall-Kin',
];

const EPITHET_SUFFIX = [
  'Deep', 'Silent Hall', 'Ash Gate', 'Iron Ridge', 'Black Stone',
  'Frosted Pass', 'Copper Hollow', 'Rune Vault', 'Stone Crown', 'Storm Wall',
  'Sundered Road', 'Hidden Forge', 'Red River', 'Obsidian Stair', 'Oath-Bridge',
  'Hollow Peak', 'Granite Keep', 'Old Hearth', 'Winter Gate', 'Dawn Anvil',
  'Gloom Hollow', 'Wyrm Pass', 'Cinder Rise', 'Stone Sea', 'Ashen Gate',
  'Iron Hollow', 'Frost Hall', 'Thunder Stair', 'Far Forge', 'Crag Watch',
];

const TABOOS = [
  'Never spill the first mug', 'Never break an oath', 'Never leave a comrade behind',
  'Never speak before the elder', 'Never sleep without a blade near',
  'Never boast before the forge', 'Never waste good iron', 'Never cross a sealed gate',
  'Never mock the deep', 'Never refuse a call to the wall',
  'Never dull the clan blade', 'Never lie in a stone hall', 'Never waste winter stores',
  'Never strike the first blow in peace', 'Never refuse a stranger at the hearth',
  'Never carve a name in vain', 'Never drink before duty', 'Never desert the watch',
];

const MARKS = [
  'Rune-scar on the left palm', 'Braided beard bound with iron wire',
  'Hammer-shaped birthmark on the brow', 'Scar across the knuckles',
  'Blackened fingertips from the forge', 'Notch cut into the right ear',
  'Tattoo of a crown on the forearm', 'Ring of copper on the thumb',
  'Ash-gray streak in the beard', 'Chisel mark along the jaw',
  'Split knuckle from a cave-in', 'Line of runes along the collarbone',
  'Bronze rivet stud in the ear', 'Storm-burned wrist', 'Scarred brow ridge',
  'Tattoo of a gate on the shoulder', 'Charcoal mark across the nose',
];

const HOUSE_PREFIX = [
  'Stone', 'Iron', 'Ash', 'Ember', 'Frost', 'Granite', 'Rune', 'Storm',
  'Deep', 'Bright', 'Dark', 'Gold', 'Copper', 'Steel', 'Black', 'White',
  'Red', 'Gray', 'Oak', 'Cinder', 'Crag', 'Boulder', 'Hollow', 'Dawn',
  'Dusk', 'Silver', 'Shadow', 'Flint', 'High', 'Low', 'Torch', 'Vault',
];

const HOUSE_SUFFIX = [
  'Ash', 'Forge', 'Root', 'Hall', 'Gate', 'Crown', 'Ridge', 'Ward',
  'Watch', 'Hearth', 'Stone', 'Anvil', 'Shield', 'Hammer', 'Hold', 'Vale',
  'Deep', 'Reach', 'Run', 'Keep', 'Spire', 'Glen', 'Road', 'Bridge',
  'Bastion', 'Haven', 'Trail', 'Oath', 'Peak', 'Cave', 'Pass', 'Hill',
];

const RANKS = [
  'Oath-Taker', 'Rune-Knight', 'Forge Adept', 'Deep Warden', 'Hall Sentinel',
  'Stone Captain', 'Anvil Marshal', 'Cinder Warden', 'Vault Keeper', 'Iron Guard',
  'Hearth Warden', 'Gate Captain', 'Ridge Keeper', 'Storm Sentinel', 'Rune Adept',
  'Crown Watcher', 'Shield Marshal', 'Dusk Warden', 'Ash Captain', 'Forge Captain',
];

const ARCHETYPES = [
  'Sentinel', 'Delver', 'Wayfarer', 'Hearthkeeper', 'Warden', 'Chronicler',
  'Pathfinder', 'Oathbearer', 'Stonewright', 'Shieldbearer', 'Forgekin',
  'Wardcaller', 'Ridgewatcher', 'Gatebound', 'Vaultseer', 'Hallbinder',
];

const VIRTUES = [
  'Patience', 'Resolve', 'Honor', 'Valor', 'Mercy', 'Discipline', 'Loyalty',
  'Calm', 'Tenacity', 'Wisdom', 'Steadiness', 'Courage', 'Duty', 'Justice',
  'Temperance', 'Focus',
];

const FLAWS = [
  'Pride', 'Wrath', 'Stubbornness', 'Doubt', 'Greed', 'Restlessness',
  'Impulsiveness', 'Ruthlessness', 'Jealousy', 'Fear', 'Rigidity', 'Melancholy',
  'Obsession', 'Vengeance', 'Suspicion', 'Aloofness',
];

const TOTEM_ADJECTIVES = [
  'Black', 'Iron', 'Stone', 'Ashen', 'Frost', 'Ember', 'Rune', 'Silver',
  'Golden', 'Granite', 'Storm', 'Deep', 'Red', 'White', 'Shadow', 'Bright',
];

const TOTEM_BEASTS = [
  'Ram', 'Stag', 'Bear', 'Wolf', 'Boar', 'Eagle', 'Raven', 'Hawk',
  'Serpent', 'Fox', 'Bull', 'Goat', 'Owl', 'Mole', 'Lynx', 'Hound',
];

const VOW_VERBS = [
  'Guard', 'Hold', 'Keep', 'Shield', 'Uphold', 'Carry', 'Protect', 'Forge',
  'Honor', 'Defy', 'Stand', 'Follow', 'Bear', 'Mark', 'Tend', 'Seek',
];

const VOW_OBJECTS = [
  'the last gate', 'the deep hall', 'the clan oath', 'the hearth', 'the old forge',
  'the watch', 'the stone road', 'the iron ridge', 'the forgotten vault', 'the high hall',
  'the silent bridge', 'the ash stair', 'the winter pass', 'the rune vault',
];

const VOW_QUALIFIERS = [
  'to the end', 'in silence', 'without fear', 'by stone', 'by steel',
  'through winter', 'for the fallen', 'for the clan', 'in the deep',
  'under oath', 'through storm', 'beneath the mountain',
];

const RUNES = [
  'ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ',
  'ᚺ', 'ᚾ', 'ᛁ', 'ᛃ', 'ᛇ', 'ᛈ', 'ᛉ', 'ᛋ',
  'ᛏ', 'ᛒ', 'ᛖ', 'ᛗ', 'ᛚ', 'ᛜ', 'ᛟ', 'ᛞ',
];

const BLAZON_FIELDS = [
  'obsidian field', 'granite field', 'iron field', 'ash field', 'storm field',
  'frost field', 'ember field', 'coal field', 'slate field', 'blood-red field',
  'steel field', 'bone field', 'stone field', 'dawn field', 'dusk field',
];

const BLAZON_CHARGES = [
  'golden anvil', 'iron hammer', 'silver pick', 'bronze shield', 'rune crown',
  'stone tower', 'iron gate', 'ember torch', 'black axe', 'oak stag',
  'iron helm', 'broken chain', 'stone ram', 'twin axes', 'rune key',
];

const BLAZON_TRIMS = [
  'iron trim', 'gold trim', 'bronze trim', 'copper trim', 'stone trim',
  'steel trim', 'ash trim', 'rune trim', 'obsidian trim', 'frost trim',
  'ember trim', 'dawn trim', 'coal trim', 'shadow trim', 'storm trim',
];

const OATH_OBJECTS = [
  'the Iron Gate', 'the Deep Hall', 'the Granite Oath', 'the Ember Watch',
  'the Stone Crown', 'the Rune Vault', 'the Black Ridge', 'the Hearth Wall',
  'the Old Forge', 'the Last Bridge', 'the Silent Path', 'the High Anvil',
  'the Storm Wall', 'the Cold Road', 'the Ashen Stair', 'the Warden Keep',
  'the Iron Oath', 'the Deep Watch',
];

const MOTTO_VERBS = [
  'Hold', 'Guard', 'Forge', 'Stand', 'Endure', 'Carve', 'Delve', 'Raise',
  'Keep', 'Strike', 'Honor', 'Tend', 'Drive', 'Seek', 'Lift', 'Temper',
  'Bind', 'Break', 'Build', 'Bear', 'Hew', 'Mine', 'Ward', 'Prove',
  'Mark', 'Anchor', 'Steady', 'Shape', 'Follow', 'Remember', 'Protect', 'Bend',
  'Fortify', 'Shelter', 'Harden', 'Cleave', 'Defy', 'Guard', 'Uphold', 'Light',
];

const MOTTO_OBJECTS = [
  'the deep', 'the line', 'the mountain', 'the hearth', 'the gate', 'the oath', 'the forge', 'the hall',
  'the stone', 'the clan', 'the root', 'the river', 'the fire', 'the hammer', 'the anvil', 'the banner',
  'the shield', 'the path', 'the wall', 'the crown', 'the drum', 'the song', 'the steel', 'the axe',
  'the mark', 'the watch', 'the beacon', 'the vault', 'the code', 'the bridge', 'the ridge', 'the peak',
  'the forgefire', 'the oathstone', 'the deep road', 'the high hall', 'the iron gate', 'the cold wall',
  'the low flame', 'the ember hall',
];

const MOTTO_QUALIFIERS = [
  'with iron', 'with fire', 'with patience', 'with honor', 'in silence', 'in storm',
  'to the end', 'for the clan', 'for the hall', 'for the deep', 'without fear', 'as one',
  'by stone', 'by will', 'by oath', 'through night',
  'in shadow', 'under mountain', 'against the tide', 'for the fallen',
  'with cold steel', 'with steady hands', 'for the old blood', 'for the watch',
];

const SAGA_ACTIONS = [
  'bent', 'forged', 'held', 'carved', 'endured', 'broke', 'raised', 'bound',
  'marked', 'sealed', 'kindled', 'stood', 'guarded', 'tempered', 'shaped', 'bore',
  'lifted', 'bound', 'cleft', 'hardened', 'mended', 'swore', 'kept', 'weathered',
];

const SAGA_OBJECTS = [
  'basalt', 'iron gate', 'stone crown', 'deep hall', 'ash ridge', 'shadow pass',
  'frost bridge', 'rune vault', 'ember wall', 'storm mark', 'granite oath', 'black anvil',
  'iron chain', 'forgotten stair', 'broken helm', 'stone gate', 'rift bridge', 'deep road',
];

const SAGA_PLACES = [
  'the lower halls', 'the ash gate', 'the iron ridge', 'the black stairs',
  'the silent bridge', 'the old forge', 'the frost road', 'the deep watch',
  'the red river', 'the stone crown', 'the hidden vault', 'the iron wall',
  'the ember vault', 'the granite road', 'the hollow keep', 'the storm pass',
  'the rune arch', 'the broken gate',
];

const SAGA_SCENES = [
  'moonless rain', 'emberfall', 'winter hush', 'raid-fire', 'deep silence',
  'iron dusk', 'stone wind', 'cold dawn', 'ash storm', 'sunless watch',
  'long night', 'red tide', 'rune-light', 'black frost', 'ember haze',
  'stormbreak', 'silent thaw',
];

const SAGA_TEMPLATES = [
  'They {action} the {object} in {scene}.',
  'They {action} at {place} during {scene}.',
  'Their oath was {action} through {scene}.',
  'They {action} the {object} by {place}.',
];

// Hash a string into a 32-bit unsigned integer.
function hashString(value) {
  const text = String(value || '');
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

// Mix a numeric seed into a better-distributed 32-bit value.
function mixSeed(seed) {
  let x = Number(seed) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

// Pick a deterministic entry from a list using a seed and salt.
function pickFromList(list, seed, salt) {
  if (!Array.isArray(list) || list.length === 0) {
    return '';
  }
  const mixed = mixSeed(seed + salt);
  return list[mixed % list.length];
}

// Clamp a number to the 0..1 range.
function clampUnit(value) {
  return Math.min(1, Math.max(0, Number(value || 0)));
}

// Resolve a stable lore seed for the current run.
function getLoreSeed(state, config) {
  const terrainSeed = state && state.terrain && Number.isFinite(state.terrain.seed)
    ? Number(state.terrain.seed)
    : null;
  if (terrainSeed !== null) {
    return terrainSeed;
  }
  const displaySeed = config && config.display && config.display.terrain
    ? Number(config.display.terrain.seed || 0)
    : 0;
  return Number.isFinite(displaySeed) ? displaySeed : 0;
}

// Capitalize the first letter of a word.
function capitalize(value) {
  const text = String(value || '');
  if (!text) {
    return '';
  }
  return text[0].toUpperCase() + text.slice(1);
}

// Build a deterministic dwarf name from the seed and id.
function buildDwarfName(baseSeed) {
  const first = `${pickFromList(NAME_START, baseSeed, 11)}${pickFromList(NAME_END, baseSeed, 17)}`;
  const last = `${pickFromList(SURNAME_START, baseSeed, 23)}${pickFromList(SURNAME_END, baseSeed, 29)}`;
  return `${first} ${last}`.trim();
}

// Build deterministic dwarf traits from the seed and id.
function buildDwarfTraits(baseSeed) {
  const traitA = `${pickFromList(TRAIT_ADJECTIVES, baseSeed, 31)} ${pickFromList(TRAIT_NOUNS, baseSeed, 37)}`.trim();
  let traitB = `${pickFromList(TRAIT_ADJECTIVES, baseSeed, 41)} ${pickFromList(TRAIT_NOUNS, baseSeed, 43)}`.trim();
  if (traitB === traitA) {
    traitB = `${pickFromList(TRAIT_ADJECTIVES, baseSeed, 47)} ${pickFromList(TRAIT_NOUNS, baseSeed, 53)}`.trim();
  }
  return [traitA, traitB];
}

// Build a deterministic dwarf epithet.
function buildDwarfEpithet(baseSeed) {
  const prefix = pickFromList(EPITHET_PREFIX, baseSeed, 59);
  const suffix = pickFromList(EPITHET_SUFFIX, baseSeed, 61);
  return `${prefix} of the ${suffix}`.trim();
}

// Build a deterministic dwarf oath.
function buildDwarfOath(baseSeed) {
  const target = pickFromList(OATH_OBJECTS, baseSeed, 67);
  return `Oath of ${target}`.trim();
}

// Build deterministic dwarf taboo and mark.
function buildDwarfTaboo(baseSeed) {
  return pickFromList(TABOOS, baseSeed, 131);
}

function buildDwarfMark(baseSeed) {
  return pickFromList(MARKS, baseSeed, 137);
}

// Build a deterministic house name.
function buildDwarfHouse(baseSeed) {
  const prefix = pickFromList(HOUSE_PREFIX, baseSeed, 71);
  let suffix = pickFromList(HOUSE_SUFFIX, baseSeed, 73);
  if (suffix === prefix) {
    suffix = pickFromList(HOUSE_SUFFIX, baseSeed, 79);
  }
  return `${prefix}-${suffix}`.trim();
}

// Build a deterministic rank.
function buildDwarfRank(baseSeed) {
  return pickFromList(RANKS, baseSeed, 83);
}

// Build a deterministic archetype.
function buildDwarfArchetype(baseSeed) {
  return pickFromList(ARCHETYPES, baseSeed, 89);
}

// Build a deterministic virtue.
function buildDwarfVirtue(baseSeed) {
  return pickFromList(VIRTUES, baseSeed, 97);
}

// Build a deterministic flaw.
function buildDwarfFlaw(baseSeed) {
  return pickFromList(FLAWS, baseSeed, 101);
}

// Build a deterministic totem.
function buildDwarfTotem(baseSeed) {
  const adj = pickFromList(TOTEM_ADJECTIVES, baseSeed, 103);
  const beast = pickFromList(TOTEM_BEASTS, baseSeed, 107);
  return `${adj} ${beast}`.trim();
}

// Build a deterministic vow.
function buildDwarfVow(baseSeed) {
  const verb = pickFromList(VOW_VERBS, baseSeed, 109);
  const object = pickFromList(VOW_OBJECTS, baseSeed, 113);
  const qualifier = pickFromList(VOW_QUALIFIERS, baseSeed, 127);
  return `${verb} ${object}, ${qualifier}`.trim();
}

// Build a deterministic base stat in the 0..1 range.
function buildDwarfBaseStat(baseSeed, salt) {
  const roll = mixSeed(baseSeed + salt) / 4294967295;
  return clampUnit(0.25 + roll * 0.65);
}

// Build a deterministic rune banner.
function buildDwarfRunes(baseSeed, count = 12) {
  const total = Math.max(1, Number(count || 12));
  const parts = [];
  for (let i = 0; i < total; i += 1) {
    parts.push(pickFromList(RUNES, baseSeed, 191 + i * 3));
  }
  return parts.join(' ');
}

// Build a deterministic heraldic blazon string.
function buildDwarfBlazon(baseSeed) {
  const field = pickFromList(BLAZON_FIELDS, baseSeed, 139);
  const charge = pickFromList(BLAZON_CHARGES, baseSeed, 149);
  const trim = pickFromList(BLAZON_TRIMS, baseSeed, 157);
  return `${field}, ${charge}, ${trim}`.trim();
}

// Build a deterministic heraldic motto.
function buildDwarfMotto(baseSeed) {
  const verb = pickFromList(MOTTO_VERBS, baseSeed, 107);
  const object = pickFromList(MOTTO_OBJECTS, baseSeed, 109);
  const qualifier = pickFromList(MOTTO_QUALIFIERS, baseSeed, 113);
  return `${verb} ${object}, ${qualifier}`.trim();
}

// Build a deterministic saga line from templates.
function buildSagaLine(baseSeed, salt) {
  const template = pickFromList(SAGA_TEMPLATES, baseSeed, salt);
  const action = pickFromList(SAGA_ACTIONS, baseSeed, salt + 1);
  const object = pickFromList(SAGA_OBJECTS, baseSeed, salt + 2);
  const place = pickFromList(SAGA_PLACES, baseSeed, salt + 3);
  const scene = pickFromList(SAGA_SCENES, baseSeed, salt + 4);
  return template
    .replace('{action}', action)
    .replace('{object}', object)
    .replace('{place}', place)
    .replace('{scene}', scene)
    .trim();
}

// Build deterministic dwarf saga lines.
function buildDwarfSaga(baseSeed) {
  return [buildSagaLine(baseSeed, 127), buildSagaLine(baseSeed, 137)];
}

// Describe a morale value with a short adjective.
function describeMorale(morale) {
  const value = Number(morale || 0);
  if (value >= 0.85) {
    return 'buoyant';
  }
  if (value >= 0.65) {
    return 'steady';
  }
  if (value >= 0.45) {
    return 'uneasy';
  }
  if (value >= 0.25) {
    return 'sullen';
  }
  return 'grim';
}

// Resolve a role label for display.
function resolveRoleLabel(dwarf) {
  if (!dwarf) {
    return 'idle';
  }
  const role = dwarf.role ? String(dwarf.role) : '';
  return role ? role : 'idle';
}

// Resolve an epic role title for display.
function resolveRoleTitle(dwarf) {
  if (!dwarf) {
    return 'Wayfarer';
  }
  const role = dwarf.role ? String(dwarf.role) : '';
  if (!role) {
    return 'Wayfarer';
  }
  return ROLE_TITLES[role] || capitalize(role);
}

// Build a combined title from morale and role.
function buildDwarfTitle(dwarf) {
  const morale = describeMorale(dwarf && dwarf.state ? dwarf.state.morale : 0);
  const roleTitle = resolveRoleTitle(dwarf);
  return `${capitalize(morale)} ${roleTitle}`.trim();
}

// Resolve a stable spawn index for ordering.
function getSpawnIndex(dwarf) {
  const raw = Number(dwarf && dwarf.spawnIndex);
  if (Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  const id = dwarf && dwarf.id ? String(dwarf.id) : '';
  const match = id.match(/(\d+)/);
  return match ? Number(match[1]) : 0;
}

// Get dwarf ids sorted by spawn order.
function getSpawnOrderedIds(dwarves) {
  if (!Array.isArray(dwarves) || dwarves.length === 0) {
    return [];
  }
  return dwarves
    .slice()
    .sort((a, b) => getSpawnIndex(a) - getSpawnIndex(b))
    .map((dwarf) => dwarf.id);
}

// Build deterministic lore fields for a dwarf.
function buildDwarfLore(dwarf, state, config) {
  if (!dwarf) {
    return {
      name: 'Unknown',
      house: '',
      epithet: '',
      title: '',
      rank: '',
    archetype: '',
    traits: [],
    taboo: '',
    mark: '',
    virtue: '',
    flaw: '',
    totem: '',
    runes: '',
    baseStrength: 0,
    baseDexterity: 0,
    oath: '',
    vow: '',
    blazon: '',
    motto: '',
    saga: [],
    };
  }
  const seed = getLoreSeed(state, config);
  const baseSeed = hashString(`${seed}:${dwarf.id}`);
  return {
    name: buildDwarfName(baseSeed),
    house: buildDwarfHouse(baseSeed),
    epithet: buildDwarfEpithet(baseSeed),
    title: buildDwarfTitle(dwarf),
    rank: buildDwarfRank(baseSeed),
    archetype: buildDwarfArchetype(baseSeed),
    traits: buildDwarfTraits(baseSeed),
    taboo: buildDwarfTaboo(baseSeed),
    mark: buildDwarfMark(baseSeed),
    virtue: buildDwarfVirtue(baseSeed),
    flaw: buildDwarfFlaw(baseSeed),
    totem: buildDwarfTotem(baseSeed),
    runes: buildDwarfRunes(baseSeed, 12),
    baseStrength: buildDwarfBaseStat(baseSeed, 211),
    baseDexterity: buildDwarfBaseStat(baseSeed, 223),
    oath: buildDwarfOath(baseSeed),
    vow: buildDwarfVow(baseSeed),
    blazon: buildDwarfBlazon(baseSeed),
    motto: buildDwarfMotto(baseSeed),
    saga: buildDwarfSaga(baseSeed),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Localized lore (presentation only). buildDwarfLore above stays the English source read by identities, events and
// the simulation; the dwarf sheet of another language composes the same picks (same seeds and salts) from the
// parallel pools in `locales/<language>/lore.json` (`lore.pools.<pool>.<index>`, same length and order as the
// English arrays below, which `locales/en/lore.json` mirrors) with that language's templates
// (`lore.templates.<field>`). Names, houses and runes never change. Nothing here draws random numbers or writes state.
// ---------------------------------------------------------------------------------------------------------------

// The English pools by their locale name (lore.pools.<name>), for the localized sheet and its tooling.
const LORE_POOLS = Object.freeze({
  epithet_prefixes: EPITHET_PREFIX,
  epithet_suffixes: EPITHET_SUFFIX,
  ranks: RANKS,
  archetypes: ARCHETYPES,
  trait_adjectives: TRAIT_ADJECTIVES,
  trait_nouns: TRAIT_NOUNS,
  taboos: TABOOS,
  marks: MARKS,
  totem_adjectives: TOTEM_ADJECTIVES,
  totem_beasts: TOTEM_BEASTS,
  vow_verbs: VOW_VERBS,
  vow_objects: VOW_OBJECTS,
  vow_qualifiers: VOW_QUALIFIERS,
  oath_objects: OATH_OBJECTS,
  blazon_fields: BLAZON_FIELDS,
  blazon_charges: BLAZON_CHARGES,
  blazon_trims: BLAZON_TRIMS,
  motto_verbs: MOTTO_VERBS,
  motto_objects: MOTTO_OBJECTS,
  motto_qualifiers: MOTTO_QUALIFIERS,
  saga_templates: SAGA_TEMPLATES,
  saga_actions: SAGA_ACTIONS,
  saga_objects: SAGA_OBJECTS,
  saga_places: SAGA_PLACES,
  saga_scenes: SAGA_SCENES,
});

// The English role titles by role, plus `wayfarer` for a dwarf without a role (lore.role_titles.<role>).
const LORE_ROLE_TITLES = Object.freeze({ ...ROLE_TITLES, wayfarer: 'Wayfarer' });

// Index of the entry pickFromList returns for the same list, seed and salt (-1 for an empty list).
function pickIndex(list, seed, salt) {
  if (!Array.isArray(list) || list.length === 0) {
    return -1;
  }
  return mixSeed(seed + salt) % list.length;
}

// Indices of the two trait picks, with buildDwarfTraits' reroll when both English traits read the same.
function pickTraitIndices(baseSeed) {
  const pair = (adjSalt, nounSalt) => [pickIndex(TRAIT_ADJECTIVES, baseSeed, adjSalt), pickIndex(TRAIT_NOUNS, baseSeed, nounSalt)];
  const text = ([adj, noun]) => `${TRAIT_ADJECTIVES[adj]} ${TRAIT_NOUNS[noun]}`.trim();
  const first = pair(31, 37);
  let second = pair(41, 43);
  if (text(second) === text(first)) {
    second = pair(47, 53);
  }
  return [first, second];
}

// Indices of one saga line's template and words (buildSagaLine's salts).
function pickSagaIndices(baseSeed, salt) {
  return {
    template: pickIndex(SAGA_TEMPLATES, baseSeed, salt),
    action: pickIndex(SAGA_ACTIONS, baseSeed, salt + 1),
    object: pickIndex(SAGA_OBJECTS, baseSeed, salt + 2),
    place: pickIndex(SAGA_PLACES, baseSeed, salt + 3),
    scene: pickIndex(SAGA_SCENES, baseSeed, salt + 4),
  };
}

// The pool indices behind a dwarf's descriptive lore (the same picks buildDwarfLore makes), or null without a dwarf.
function buildDwarfLorePicks(dwarf, state, config) {
  if (!dwarf) {
    return null;
  }
  const baseSeed = hashString(`${getLoreSeed(state, config)}:${dwarf.id}`);
  return {
    role: dwarf.role ? String(dwarf.role) : '',
    mood: describeMorale(dwarf.state ? dwarf.state.morale : 0),
    epithet: { prefix: pickIndex(EPITHET_PREFIX, baseSeed, 59), suffix: pickIndex(EPITHET_SUFFIX, baseSeed, 61) },
    rank: pickIndex(RANKS, baseSeed, 83),
    archetype: pickIndex(ARCHETYPES, baseSeed, 89),
    traits: pickTraitIndices(baseSeed),
    taboo: pickIndex(TABOOS, baseSeed, 131),
    mark: pickIndex(MARKS, baseSeed, 137),
    totem: { adjective: pickIndex(TOTEM_ADJECTIVES, baseSeed, 103), beast: pickIndex(TOTEM_BEASTS, baseSeed, 107) },
    oath: pickIndex(OATH_OBJECTS, baseSeed, 67),
    vow: {
      verb: pickIndex(VOW_VERBS, baseSeed, 109),
      object: pickIndex(VOW_OBJECTS, baseSeed, 113),
      qualifier: pickIndex(VOW_QUALIFIERS, baseSeed, 127),
    },
    blazon: {
      field: pickIndex(BLAZON_FIELDS, baseSeed, 139),
      charge: pickIndex(BLAZON_CHARGES, baseSeed, 149),
      trim: pickIndex(BLAZON_TRIMS, baseSeed, 157),
    },
    motto: {
      verb: pickIndex(MOTTO_VERBS, baseSeed, 107),
      object: pickIndex(MOTTO_OBJECTS, baseSeed, 109),
      qualifier: pickIndex(MOTTO_QUALIFIERS, baseSeed, 113),
    },
    saga: [pickSagaIndices(baseSeed, 127), pickSagaIndices(baseSeed, 137)],
  };
}

// Italian articulated prepositions: "di il" -> "del", "a l'" -> "all'", "su la" -> "sulla" (joins of templates and pools).
const ITALIAN_CONTRACTIONS = {
  di: { il: 'del', lo: 'dello', la: 'della', i: 'dei', gli: 'degli', le: 'delle', "l'": "dell'" },
  a: { il: 'al', lo: 'allo', la: 'alla', i: 'ai', gli: 'agli', le: 'alle', "l'": "all'" },
  da: { il: 'dal', lo: 'dallo', la: 'dalla', i: 'dai', gli: 'dagli', le: 'dalle', "l'": "dall'" },
  in: { il: 'nel', lo: 'nello', la: 'nella', i: 'nei', gli: 'negli', le: 'nelle', "l'": "nell'" },
  su: { il: 'sul', lo: 'sullo', la: 'sulla', i: 'sui', gli: 'sugli', le: 'sulle', "l'": "sull'" },
};

// Contract every preposition + definite article pair of an Italian text into its articulated form.
function contractItalian(text) {
  return String(text || '')
    .replace(/(?<!\p{L})(di|a|da|in|su) (il|lo|la|i|gli|le) /gu, (match, prep, article) => `${ITALIAN_CONTRACTIONS[prep][article]} `)
    .replace(/(?<!\p{L})(di|a|da|in|su) l'/gu, (match, prep) => ITALIAN_CONTRACTIONS[prep]["l'"]);
}

// Split an Italian noun written with its indefinite article ("una pietra", "un'aquila") into the bare noun and
// its gender; a noun written without an article counts as masculine.
function splitItalianNoun(text) {
  const value = String(text || '').trim();
  const match = value.match(/^(uno|una|un)\s+(.+)$/u) || value.match(/^(un')(.+)$/u);
  if (!match) {
    return { noun: value, feminine: false };
  }
  return { noun: match[2].trim(), feminine: match[1] === 'una' || match[1] === "un'" };
}

// Agree an Italian adjective (or adjectival phrase led by one) with a feminine noun: the first word's final -o
// becomes -a ("stoico" -> "stoica", "cinto di ferro" -> "cinta di ferro"); other endings do not change.
function agreeItalianAdjective(text, feminine) {
  const value = String(text || '');
  if (!feminine) {
    return value;
  }
  return value.replace(/^(\p{L}{2,})o(?=\s|$)/u, '$1a');
}

// Per-language grammar of the composed lore: noun splitting, adjective agreement and contractions.
const LORE_GRAMMAR = {
  it: { splitNoun: splitItalianNoun, agree: agreeItalianAdjective, finish: contractItalian },
};
const PLAIN_GRAMMAR = {
  splitNoun: (text) => ({ noun: String(text || ''), feminine: false }),
  agree: (text) => String(text || ''),
  finish: (text) => String(text || ''),
};

// Descriptive lore of a dwarf in the config's language: buildDwarfLore itself in English, otherwise the same picks
// composed from the language's pools and templates (names, house, runes, stats, virtue and flaw stay as built).
function buildLocalizedLore(dwarf, state, config) {
  const lore = buildDwarfLore(dwarf, state, config);
  const language = languageOf(config);
  const picks = buildDwarfLorePicks(dwarf, state, config);
  if (language === SOURCE_LANGUAGE || !picks) {
    return lore;
  }
  const grammar = LORE_GRAMMAR[language] || PLAIN_GRAMMAR;
  const pool = (name, index) => t(config, `lore.pools.${name}.${index}`, null, LORE_POOLS[name][index] || '');
  const compose = (name, params) => grammar.finish(t(config, `lore.templates.${name}`, params)).trim();
  // A noun and its adjective in the language's order and agreement (traits, totem).
  const pair = (template, adjective, noun) => {
    const split = grammar.splitNoun(noun);
    return compose(template, { adjective: grammar.agree(adjective, split.feminine), noun: split.noun });
  };
  const roleTitle = picks.role
    ? t(config, `lore.role_titles.${picks.role}`, null,
      capitalize(t(config, `panels.inspect.roles.${picks.role}`, null, picks.role)))
    : t(config, 'lore.role_titles.wayfarer');
  const mood = capitalize(t(config, `panels.inspect.moods.${picks.mood}`, null, picks.mood));
  return {
    ...lore,
    title: compose('title', { mood, role: roleTitle }),
    epithet: compose('epithet', {
      prefix: pool('epithet_prefixes', picks.epithet.prefix),
      suffix: pool('epithet_suffixes', picks.epithet.suffix),
    }),
    rank: pool('ranks', picks.rank),
    archetype: pool('archetypes', picks.archetype),
    traits: picks.traits.map(([adjective, noun]) => pair('trait', pool('trait_adjectives', adjective), pool('trait_nouns', noun))),
    taboo: pool('taboos', picks.taboo),
    mark: pool('marks', picks.mark),
    totem: pair('totem', pool('totem_adjectives', picks.totem.adjective), pool('totem_beasts', picks.totem.beast)),
    oath: compose('oath', { target: pool('oath_objects', picks.oath) }),
    vow: compose('vow', {
      verb: pool('vow_verbs', picks.vow.verb),
      object: pool('vow_objects', picks.vow.object),
      qualifier: pool('vow_qualifiers', picks.vow.qualifier),
    }),
    blazon: compose('blazon', {
      field: pool('blazon_fields', picks.blazon.field),
      charge: pool('blazon_charges', picks.blazon.charge),
      trim: pool('blazon_trims', picks.blazon.trim),
    }),
    motto: compose('motto', {
      verb: pool('motto_verbs', picks.motto.verb),
      object: pool('motto_objects', picks.motto.object),
      qualifier: pool('motto_qualifiers', picks.motto.qualifier),
    }),
    saga: picks.saga.map((line) => grammar.finish(interpolate(pool('saga_templates', line.template), {
      action: pool('saga_actions', line.action),
      object: pool('saga_objects', line.object),
      place: pool('saga_places', line.place),
      scene: pool('saga_scenes', line.scene),
    })).trim()),
  };
}

module.exports = {
  buildDwarfLore,
  buildDwarfLorePicks,
  buildLocalizedLore,
  LORE_POOLS,
  LORE_ROLE_TITLES,
  capitalize,
  describeMorale,
  getLoreSeed,
  getSpawnOrderedIds,
  resolveRoleLabel,
  resolveRoleTitle,
};
