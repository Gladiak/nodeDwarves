'use strict';

// Altitude belts on the surface map (`display.terrain.belts`, E184): the zonation of a mountain valley drawn on
// the relief generator's terrain. A belt level is the cell's elevation, raised on slopes in shade and lowered on
// slopes facing the sun (south, the bottom of the map), with a little noise so the lines are ragged:
//   lowland  below `montane`: the map as before;
//   montane  from `montane`: forest drawn as conifers (the dense-forest glyph, evergreen colours);
//   alpine   from `alpine` (the tree line): open land and hills drawn as alpine meadow;
//   snow     from the snow line, which climbs in summer and comes down in winter (`seasonSnowline`, eased over
//            each season): rock, hills and alpine meadow drawn as snowfield.
// Presentation only: glyph classes and their colours change, terrain types never; a pure function of the terrain
// and the settings (cached per terrain object), never in the state or a save, never read by the simulation and
// free of `Math.random`.

const DEFAULTS = {
  enabled: true,
  montane: 0.32,
  alpine: 0.55,
  snowline: 0.72,
  seasonSnowline: { spring: -0.04, summer: 0.08, autumn: 0.02, winter: -0.12 },
  aspect: 0.05,
  aspectGain: 25,
  noise: 0.04,
  noiseScale: 0.15,
  seedOffset: 4093,
};

// Terrain types drawn as alpine meadow above the tree line, and those that take snow above the snow line.
const MEADOW_TYPES = new Set(['plain', 'grass', 'fertile', 'food', 'pasture', 'steppe', 'hill']);
const SNOW_TYPES = new Set(['mountain', 'stone', ...MEADOW_TYPES]);
const BELTS = ['lowland', 'montane', 'alpine', 'snow'];

// Normalized settings, or null when the belts are off.
function beltSettings(config) {
  const raw = config && config.display && config.display.terrain && config.display.terrain.belts;
  if (!raw || raw.enabled === false) return null;
  const number = (key) => (Number.isFinite(Number(raw[key])) ? Number(raw[key]) : DEFAULTS[key]);
  const seasons = { ...DEFAULTS.seasonSnowline };
  for (const [name, value] of Object.entries(raw.seasonSnowline || {})) if (Number.isFinite(Number(value))) seasons[name] = Number(value);
  return {
    montane: number('montane'), alpine: number('alpine'), snowline: number('snowline'), seasonSnowline: seasons,
    aspect: number('aspect'), aspectGain: number('aspectGain'), noise: number('noise'),
    noiseScale: Math.max(0.001, number('noiseScale')), seedOffset: Math.floor(number('seedOffset')),
  };
}

// Integer hash of a lattice point to [0, 1).
function hash(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Smooth value noise in [-1, 1].
function valueNoise(x, y, seed) {
  const x0 = Math.floor(x); const y0 = Math.floor(y);
  const fx = x - x0; const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx); const sy = fy * fy * (3 - 2 * fy);
  const a = hash(x0, y0, seed); const b = hash(x0 + 1, y0, seed);
  const c = hash(x0, y0 + 1, seed); const d = hash(x0 + 1, y0 + 1, seed);
  return 2 * ((a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy) - 1;
}

const cache = new WeakMap();

// Belt levels of a relief terrain: { settings, level (Float32Array), width }, or null (belts off, no relief).
function altitudeBelts(terrain, config) {
  const settings = beltSettings(config);
  if (!settings || !terrain || terrain.generator !== 'relief' || !terrain.elevation) return null;
  const { width, height, elevation } = terrain;
  if (!width || !height || elevation.length !== width * height) return null;
  const key = JSON.stringify(settings);
  const cached = cache.get(terrain);
  if (cached && cached.key === key) return cached.value;
  const aspectRatio = Number((config.display.terrain.relief || {}).aspect) || 2;
  const at = (x, y) => elevation[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
  const seed = (Number(terrain.seed) || 0) + settings.seedOffset;
  const level = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Southward fall per display unit (a row is `aspectRatio` units tall): positive on sunny slopes.
      const fall = (at(x, y - 1) - at(x, y + 1)) / (2 * aspectRatio);
      const sun = Math.max(-1, Math.min(1, fall * settings.aspectGain));
      const s = settings.noiseScale;
      const noise = 0.65 * valueNoise(x * s, y * aspectRatio * s, seed) + 0.35 * valueNoise(x * s * 2.1, y * aspectRatio * s * 2.1, seed + 1);
      level[y * width + x] = at(x, y) - settings.aspect * sun + settings.noise * noise;
    }
  }
  const value = { settings, level, width };
  cache.set(terrain, { key, value });
  return value;
}

// The snow line now: the season's offset eased in from the previous season's over the season.
function snowlineNow(belts, state, config) {
  const { snowline, seasonSnowline } = belts.settings;
  const season = state && state.season;
  if (!season || !season.name) return snowline;
  const order = (config && config.seasons && Array.isArray(config.seasons.order) && config.seasons.order.length)
    ? config.seasons.order : ['spring', 'summer', 'autumn', 'winter'];
  const index = order.indexOf(season.name);
  const current = Number(seasonSnowline[season.name] || 0);
  if (index < 0) return snowline + current;
  const previous = Number(seasonSnowline[order[(index - 1 + order.length) % order.length]] || 0);
  const progress = Math.max(0, Math.min(1, Number(season.tickInSeason || 0) / Math.max(1, Number(season.duration || 1))));
  const eased = progress * progress * (3 - 2 * progress);
  return snowline + previous + (current - previous) * eased;
}

// What a cell of this type looks like at its belt level: 'conifer', 'alpine', 'snow' or null (as before).
function beltLook(type, level, settings, snowline) {
  if (type === 'forest') return level >= settings.montane ? 'conifer' : null;
  if (SNOW_TYPES.has(type) && level >= snowline) return 'snow';
  if (MEADOW_TYPES.has(type) && level >= settings.alpine) return 'alpine';
  return null;
}

// The belt of a cell (lowland, montane, alpine or snow, the snow line of the season in `state`), or null.
function beltAt(state, config, terrain, x, y) {
  const belts = altitudeBelts(terrain, config);
  if (!belts || x < 0 || y < 0 || x >= terrain.width || y >= terrain.height) return null;
  const level = belts.level[y * belts.width + x];
  const { montane, alpine } = belts.settings;
  if (level >= snowlineNow(belts, state, config)) return BELTS[3];
  return level >= alpine ? BELTS[2] : level >= montane ? BELTS[1] : BELTS[0];
}

module.exports = { altitudeBelts, snowlineNow, beltLook, beltAt, beltSettings, BELTS, MEADOW_TYPES, SNOW_TYPES };
