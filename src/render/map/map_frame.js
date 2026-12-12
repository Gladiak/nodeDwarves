'use strict';

// The cartographic frame of an exported map (`display.cartography.frame`, E251): a double border with ticks every
// `tick_every` cells like a graticule, a title cartouche (the colony's first village, the year, the season and the
// dwarves), a compass rose in the bottom right corner and a legend with a scale of walking steps in the bottom left
// one, drawn over the map's edges on the parsed cells of the export ({ char, color, background }). Texts in the
// config's language; pure, never `Math.random`.

const { t, maybeT } = require('../../i18n');
const { foregroundRgb } = require('../colors');
const { cartographySettings, cartographyGlyphs } = require('./cartography');

// The legend's entries: glyph source, label (legend.entries.<slug>, English otherwise) and colour key.
const LEGEND = [
  ['forest', 'Forest', 'terrain_forest'],
  ['mountain', 'Mountain', 'terrain_mountain_medium'],
  ['water', 'Water', 'carto_wave'],
  ['spring', 'Spring', 'carto_spring'],
  ['house', 'House', 'house'],
  ['field', 'Field', 'field_growing'],
  ['road', 'Road', 'terrain_road'],
  ['rock_face', 'Rock face', 'carto_rock'],
];

// The frame settings, sanitized (null when off).
function frameSettings(config) {
  const raw = config && config.display && config.display.cartography && config.display.cartography.frame;
  if (!raw || raw.enabled !== true || !cartographySettings(config)) return null;
  const rgb = (value) => (Array.isArray(value) && value.length === 3 ? value.map((v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)))) : [0, 0, 0]);
  const colors = raw.colors || {};
  return {
    tickEvery: Math.max(2, Math.floor(Number(raw.tick_every) || 0)),
    scaleCells: Math.max(0, Math.floor(Number(raw.scale_cells) || 0)),
    scaleEvery: Math.max(1, Math.floor(Number(raw.scale_every) || 0)),
    colors: {
      border: rgb(colors.border), dim: rgb(colors.border_dim), panel: rgb(colors.panel),
      title: rgb(colors.title), text: rgb(colors.text),
    },
  };
}

// The glyph each legend entry shows on the map.
function legendGlyph(config, slug) {
  const symbols = config.symbols || {};
  const terrain = (config.display && config.display.terrain) || {};
  const glyphs = (config.display && config.display.cartography && config.display.cartography.glyphs) || {};
  switch (slug) {
    case 'forest': return (terrain.forestSymbols && terrain.forestSymbols.primary) || (terrain.symbols || {}).forest;
    case 'mountain': return (terrain.mountainSymbols && terrain.mountainSymbols.medium) || (terrain.symbols || {}).mountain;
    case 'water': return (terrain.symbols || {}).lake;
    case 'spring': return glyphs.spring;
    case 'house': return symbols.house;
    case 'field': return symbols.field_growing;
    case 'road': return terrain.roadSymbols && terrain.roadSymbols.horizontal;
    case 'rock_face': return cartographyGlyphs(config).scarp || null;
    default: return null;
  }
}

const capitalize = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

// Draw the frame on the parsed cells, in place. `facts`: { title, year, season, dwarves, seed, archetype };
// `makeColor(r, g, b)` builds a cell colour.
function drawMapFrame(rows, config, facts, makeColor) {
  const settings = frameSettings(config);
  const height = rows.length;
  const width = height ? rows[0].length : 0;
  if (!settings || width < 40 || height < 16) return rows;
  const palette = (config.display && config.display.colors && config.display.colors.map) || {};
  const color = (rgb) => makeColor(rgb[0], rgb[1], rgb[2]);
  const C = settings.colors;
  const panel = color(C.panel);
  const put = (x, y, char, rgb, background = panel) => {
    const cell = rows[y] && rows[y][x];
    if (!cell) return;
    cell.char = char;
    cell.color = color(rgb);
    cell.background = background;
  };
  const write = (x, y, text, rgb) => [...text].forEach((char, k) => put(x + k, y, char, rgb));
  // A box: its border, and its inside filled with the panel unless `hollow` (the outer border).
  const box = (x0, y0, w, h, rgb, double, hollow = false) => {
    const [tl, tr, bl, br, hz, vt] = double ? ['╔', '╗', '╚', '╝', '═', '║'] : ['┌', '┐', '└', '┘', '─', '│'];
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        const top = y === y0;
        const bottom = y === y0 + h - 1;
        const left = x === x0;
        const right = x === x0 + w - 1;
        if (hollow && !top && !bottom && !left && !right) continue;
        const char = (top || bottom) && (left || right)
          ? (top ? (left ? tl : tr) : (left ? bl : br))
          : top || bottom ? hz : left || right ? vt : ' ';
        put(x, y, char, rgb);
      }
    }
  };

  // Outer double border with graticule ticks.
  box(0, 0, width, height, C.border, true, true);
  for (let x = settings.tickEvery; x < width - 1; x += settings.tickEvery) {
    put(x, 0, '╤', C.border);
    put(x, height - 1, '╧', C.border);
  }
  const rowTick = Math.max(2, Math.round(settings.tickEvery / 2));
  for (let y = rowTick; y < height - 1; y += rowTick) {
    put(0, y, '╟', C.border);
    put(width - 1, y, '╢', C.border);
  }

  // Title cartouche, joined to the border at the top.
  const title = `♦  ${String(facts.title || t(config, 'legend.export.untitled')).toUpperCase()}  ♦`;
  const season = facts.season ? capitalize(t(config, `calendar.seasons.${facts.season}`)) : '';
  const subtitle = t(config, 'legend.export.subtitle', { year: facts.year, season, count: facts.dwarves });
  const titleWidth = Math.min(width - 4, Math.max([...title].length, [...subtitle].length) + 8);
  const titleX = Math.floor((width - titleWidth) / 2);
  box(titleX, 0, titleWidth, 5, C.border, true);
  put(titleX, 0, '╦', C.border);
  put(titleX + titleWidth - 1, 0, '╦', C.border);
  const centred = (text) => titleX + Math.max(1, Math.floor((titleWidth - [...text].length) / 2));
  write(centred(title), 1, title, C.title);
  write(titleX + 2, 2, '─'.repeat(Math.max(0, titleWidth - 4)), C.dim);
  write(centred(subtitle), 3, subtitle, C.text);

  // Compass rose, bottom right.
  if (height >= 30 && width >= 90) {
    const [n, s, e, w] = ['north', 'south', 'east', 'west'].map((key) => t(config, `legend.export.${key}`).slice(0, 1));
    const rose = [`    ${n}    `, '    ▲    ', `${w} ◄─┼─► ${e}`, '    ▼    ', `    ${s}    `];
    const roseX = width - 15;
    const roseY = height - 8;
    box(roseX, roseY, 13, 7, C.dim, false);
    rose.forEach((line, k) => write(roseX + 2, roseY + 1 + k, line, k === 0 ? C.title : C.border));
  }

  // Legend and scale, bottom left.
  if (height >= 30 && width >= 120) {
    const entries = LEGEND.map(([slug, english, key]) => {
      const glyph = legendGlyph(config, slug);
      const label = maybeT(config, `legend.entries.${slug}`) || english;
      const rgb = foregroundRgb(palette[key], true) || C.text;
      return glyph ? { glyph, label, rgb } : null;
    }).filter(Boolean);
    const columns = 4;
    const legendRows = Math.ceil(entries.length / columns);
    // Each column as wide as its longest label.
    const columnWidth = Array.from({ length: columns }, (_, c) => Math.max(0, ...entries
      .filter((_, k) => k % columns === c).map((entry) => [...entry.label].length)) + 5);
    const columnX = columnWidth.map((_, c) => columnWidth.slice(0, c).reduce((sum, w) => sum + w, 0));
    const scale = settings.scaleCells;
    const steps = t(config, 'legend.export.steps');
    const world = facts.archetype
      ? t(config, 'legend.export.world', { seed: facts.seed, world: t(config, `legend.export.archetypes.${facts.archetype}`, null, facts.archetype) })
      : t(config, 'legend.export.world_seed', { seed: facts.seed });
    const boxWidth = Math.max(columnX[columns - 1] + columnWidth[columns - 1] + 1, scale + steps.length + 8, [...world].length + 5);
    // Rows: border, entries, a gap, the scale bar and its numbers, the world, border.
    const boxHeight = legendRows + (scale > 0 ? 6 : 3);
    const boxX = 2;
    const boxY = height - boxHeight - 1;
    box(boxX, boxY, boxWidth, boxHeight, C.dim, false);
    write(boxX + 2, boxY, ` ${t(config, 'legend.sections.legend')} `, C.border);
    entries.forEach((entry, k) => {
      const x = boxX + 2 + columnX[k % columns];
      const y = boxY + 1 + Math.floor(k / columns);
      put(x, y, entry.glyph, entry.rgb);
      write(x + 2, y, entry.label, C.text);
    });
    if (scale > 0) {
      const y = boxY + legendRows + 2;
      let bar = '';
      for (let k = 0; k <= scale; k += 1) bar += k === 0 ? '├' : k === scale ? '┤' : k % settings.scaleEvery === 0 ? '┼' : '─';
      write(boxX + 2, y, bar, C.border);
      let labels = '';
      for (let k = 0; k <= scale; k += settings.scaleEvery) labels = labels.padEnd(k) + String(k);
      write(boxX + 2, y + 1, `${labels} ${steps}`, C.text);
    }
    write(boxX + 2, boxY + boxHeight - 2, world, C.dim);
  }
  return rows;
}

module.exports = { drawMapFrame, frameSettings, legendGlyph, LEGEND };
