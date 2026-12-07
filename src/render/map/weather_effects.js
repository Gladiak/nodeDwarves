'use strict';

// Weather on the map (`display.weather_effects`, an Options choice): the weather the simulation reports in
// `state.weather.type` falls over the land as particles (raindrops, storm gusts, rising drought heat,
// snowflakes). Particles only, in glyphs no map symbol uses: the terrain colours never change, because the
// palette has no room for a tint (STRATEGY.md E98: any visible tint brings a terrain group or a building
// colour under the clarity thresholds). Drawn on the terrain layer, so every gameplay glyph (dwarves,
// buildings, resources) is drawn on top of it, and roads are never touched. Driven by the wall-clock
// presentation time, never the simulation tick or any random stream; without a clock (map exports, the menu
// atlas, tests) nothing is drawn. No flashes.

// Clamp a number to [min, max], falling back when it is not finite.
function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

// Normalized particles of one weather type, or null when it draws nothing.
function normalizeWeatherLook(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled === false) return null;
  const glyph = typeof raw.glyph === 'string' && raw.glyph.length > 0 ? [...raw.glyph][0] : '';
  const density = clampNumber(raw.density, 0, 0.2, 0);
  if (!glyph || density <= 0) return null;
  const color = Array.isArray(raw.color) && raw.color.length === 3
    ? raw.color.map((v) => Math.round(clampNumber(v, 0, 255, 220)))
    : [220, 220, 220];
  return {
    glyph,
    color,
    density,
    speed: clampNumber(raw.speed, -100, 100, 10),
    slant: clampNumber(raw.slant, -2, 2, 0),
    wobble: clampNumber(raw.wobble, 0, 5, 0),
  };
}

// The clock of the weather particles: the time controls' running clock (`weatherMs`, stopped while the game
// is paused) when the frame has one, else the presentation clock; none without a presentation clock.
function weatherClockMs(animationMs, timeControls) {
  if (!Number.isFinite(animationMs)) return undefined;
  const running = timeControls && Number(timeControls.weatherMs);
  return Number.isFinite(running) ? running : animationMs;
}

// Weather effects for this frame, or null when the map is drawn without weather. `timeControls` (the time
// controls' snapshot) freezes the particles while the game is paused.
function resolveWeatherEffects(config, state, animationMs, timeControls = null) {
  const settings = config && config.display && config.display.weather_effects;
  animationMs = weatherClockMs(animationMs, timeControls);
  if (!settings || settings.enabled === false || !Number.isFinite(animationMs)) return null;
  if (settings.style === 'atmosphere') return null;
  if (config.weather && config.weather.enabled === false) return null;
  const type = state && state.weather && state.weather.type ? String(state.weather.type) : '';
  const look = normalizeWeatherLook((settings.types || {})[type]);
  return look ? { type, seconds: animationMs / 1000, look } : null;
}

// Deterministic hash in [0, 1) of a particle index and a channel.
function particleHash(index, channel) {
  let h = Math.imul(index + 1, 374761393) ^ Math.imul(channel + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Positions of this frame's particles on a width x height grid: each moves at its own speed from its own
// start (down when the speed is positive, up when negative), drifting sideways by the slant (wind) and a
// gentle wobble, wrapping around the map.
function particlePositions(effects, width, height) {
  const look = effects && effects.look;
  if (!look || width <= 0 || height <= 0) return [];
  const count = Math.round(look.density * width * height);
  const positions = [];
  for (let index = 0; index < count; index += 1) {
    const fall = particleHash(index, 2) * height + effects.seconds * look.speed * (0.7 + 0.6 * particleHash(index, 3));
    const y = ((Math.floor(fall) % height) + height) % height;
    const drift = particleHash(index, 1) * width + look.slant * fall + look.wobble * Math.sin(1.3 * effects.seconds + index);
    const x = ((Math.floor(drift) % width) + width) % width;
    positions.push([x, y]);
  }
  return positions;
}

// The map cell of one particle of this weather.
function weatherParticleCell(effects) {
  return `\u001b[38;2;${effects.look.color.join(';')}m${effects.look.glyph}\u001b[0m`;
}

// Draw this frame's particles on the base grid. `open[y * width + x]` marks the cells weather may touch
// (terrain inside the map, never roads); everything else is left as it is.
function applyWeatherEffects(grid, effects, open, width, height) {
  if (!effects) return grid;
  const cell = weatherParticleCell(effects);
  for (const [x, y] of particlePositions(effects, width, height)) {
    if (open[y * width + x]) grid[y][x] = cell;
  }
  return grid;
}

module.exports = {
  weatherClockMs, resolveWeatherEffects, applyWeatherEffects, weatherParticleCell, normalizeWeatherLook, particlePositions };
