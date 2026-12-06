'use strict';

// What the lens draws on the map itself: the cursor cell (reverse video, or the cursor symbol without colours)
// and the thematic tints of keys 1-6, which colour the background of the surface map and leave every glyph
// and its colour in place, like the night does:
//   fertility  fertile land from dry to rich, irrigation shading it towards water blue;
//   water      walking distance from water, near to far;
//   forest     forest density;
//   pasture    grazing capacity;
//   danger     closeness to beasts, raider camps and the surface raids of the last year;
//   work       the dwarf under the cursor (or the one followed): the way to its work and the way home.
// Read-only and RNG-free: the tints come from the map layers and the state only.

const { getLensSettings, dwarvesAt } = require('./lens');
const { viewDepth } = require('./lens_panel');
const { resolveYearTicks } = require('../../telemetry/vitals');

const SGR = /\x1b\[[0-9;]*m/g;

// Mix two RGB colours (t in [0, 1]).
function mix(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return [0, 1, 2].map((index) => Math.round(a[index] + (b[index] - a[index]) * k));
}

// A colour setting as RGB (a fallback when missing or malformed).
function rgb(value, fallback) {
  return Array.isArray(value) && value.length === 3 && value.every((part) => Number.isFinite(Number(part)))
    ? value.map((part) => Math.max(0, Math.min(255, Math.round(Number(part))))) : fallback;
}

// A cell with its background replaced by `background` (foreground codes and glyph kept).
function tintCell(cell, background) {
  const text = String(cell);
  const codes = (text.match(SGR) || []).filter((code) => !/^\x1b\[(?:0|48;[0-9;]*|4[0-7])m$/.test(code)).join('');
  const glyph = text.replace(SGR, '');
  return `${codes}\x1b[48;2;${background.join(';')}m${glyph}\x1b[0m`;
}

// The cursor drawn over a cell: its glyph and colours in reverse video (the cursor symbol without colours).
function cursorCell(cell, colorsEnabled, symbol) {
  if (!colorsEnabled) return symbol;
  const text = String(cell);
  const codes = (text.match(SGR) || []).filter((code) => code !== '\x1b[0m').join('');
  const glyph = text.replace(SGR, '') || ' ';
  return `${codes}\x1b[7m\x1b[1m${glyph}\x1b[0m`;
}

// A layer value at a cell (0 without the layer).
function layerValue(layers, name, x, y) {
  if (!layers || !layers[name] || x >= layers.width || y >= layers.height) return 0;
  return Number(layers[name][y * layers.width + x]) || 0;
}

// Cells of a straight line from a to b (inclusive), Bresenham.
function lineCells(a, b) {
  const cells = [];
  let x = a.x;
  let y = a.y;
  const dx = Math.abs(b.x - a.x);
  const dy = -Math.abs(b.y - a.y);
  const sx = a.x < b.x ? 1 : -1;
  const sy = a.y < b.y ? 1 : -1;
  let error = dx + dy;
  for (let guard = 0; guard < 4096; guard += 1) {
    cells.push(`${x},${y}`);
    if (x === b.x && y === b.y) break;
    const e2 = 2 * error;
    if (e2 >= dy) { error += dy; x += sx; }
    if (e2 <= dx) { error += dx; y += sy; }
  }
  return cells;
}

// The danger sources on the surface: beasts, raider camps and the places of surface raids in the last year.
function dangerSources(state, config) {
  const sources = [];
  for (const beast of (state.raid && state.raid.beasts) || []) if (beast) sources.push({ x: beast.x, y: beast.y });
  for (const camp of (state.externalCamps && state.externalCamps.camps) || []) if (camp && camp.role === 'raider') sources.push({ x: camp.x, y: camp.y });
  const yearTicks = resolveYearTicks(config);
  const since = Number(state.tick || 0) - yearTicks;
  for (const entry of state.eventLog || []) {
    const location = entry && entry.location;
    if (!location || location.scope !== 'surface' || Number(entry.tick) < since) continue;
    if (entry.category !== 'combat' && !String(entry.type || '').startsWith('raid')) continue;
    if (Number.isFinite(Number(location.x)) && Number.isFinite(Number(location.y))) sources.push({ x: Number(location.x), y: Number(location.y) });
  }
  return sources;
}

// The theme's value (0..1) at every cell, as a function of (x, y); null when the theme draws nothing here.
function themeField(theme, state, config, lens) {
  const layers = state.mapLayers;
  if (theme.id === 'fertility') return (x, y) => ({ v: layerValue(layers, 'fertility', x, y), accent: layerValue(layers, 'fertility', x, y) > 0 ? layerValue(layers, 'irrigation', x, y) : 0 });
  if (theme.id === 'water') {
    const maxSteps = Math.max(1, Number(theme.max_steps) || 30);
    return (x, y) => ({ v: 1 - Math.min(1, layerValue(layers, 'waterDistance', x, y) / maxSteps), accent: 0 });
  }
  if (theme.id === 'forest') return (x, y) => ({ v: layerValue(layers, 'forest', x, y), accent: 0 });
  if (theme.id === 'pasture') return (x, y) => ({ v: layerValue(layers, 'pastureCapacity', x, y), accent: 0 });
  if (theme.id === 'danger') {
    const radius = Math.max(1, Number(theme.radius) || 12);
    const sources = dangerSources(state, config);
    return (x, y) => {
      let v = 0;
      for (const source of sources) v = Math.max(v, 1 - Math.max(Math.abs(source.x - x), Math.abs(source.y - y)) / radius);
      return { v, accent: 0 };
    };
  }
  if (theme.id === 'work') {
    const dwarf = lens.followId
      ? (state.dwarves || []).find((entry) => entry && entry.id === lens.followId)
      : dwarvesAt(state, lens.x, lens.y)[0];
    const toWork = new Set();
    const toHome = new Set();
    if (dwarf) {
      const target = dwarf.job && dwarf.job.target;
      if (target && Number.isFinite(target.x)) lineCells(dwarf, target).forEach((key) => toWork.add(key));
      const home = (state.structures || []).find((entry) => entry && entry.id === dwarf.homeId);
      if (home) lineCells(dwarf, home).forEach((key) => toHome.add(key));
    }
    return (x, y) => {
      const key = `${x},${y}`;
      if (toWork.has(key)) return { v: 1, accent: 0 };
      if (toHome.has(key)) return { v: 0, accent: 1 };
      return { v: 0, accent: 0 };
    };
  }
  return null;
}

// Tint the surface map with the lens theme (nothing underground, without colours or without a theme).
function applyLensTheme(grid, state, config, runtime, lens, colorsEnabled) {
  if (!lens || !lens.open || !lens.theme || !colorsEnabled || viewDepth(state) > 0) return grid;
  const settings = getLensSettings(config);
  const theme = settings.themes.find((entry) => entry.id === lens.theme);
  if (!theme) return grid;
  const field = themeField(theme, state, config, lens);
  if (!field) return grid;
  const low = rgb(theme.low, [60, 60, 60]);
  const high = rgb(theme.high, [200, 200, 200]);
  const accent = rgb(theme.accent, high);
  const strength = settings.themeStrength;
  const dark = [16, 16, 18];
  for (let y = 0; y < grid.length; y += 1) {
    const rowCells = grid[y];
    if (!rowCells) continue;
    for (let x = 0; x < rowCells.length; x += 1) {
      if (rowCells[x] === undefined) continue;
      const { v, accent: a } = field(x, y);
      const colour = mix(mix(low, high, v), accent, a * 0.6);
      rowCells[x] = tintCell(rowCells[x], mix(dark, colour, strength));
    }
  }
  return grid;
}

// Draw the cursor on its cell.
function applyLensCursor(grid, config, lens, colorsEnabled) {
  if (!lens || !lens.open || !grid[lens.y] || grid[lens.y][lens.x] === undefined) return grid;
  grid[lens.y][lens.x] = cursorCell(grid[lens.y][lens.x], colorsEnabled, getLensSettings(config).cursorSymbol);
  return grid;
}

module.exports = { applyLensTheme, applyLensCursor, tintCell, cursorCell, lineCells };
