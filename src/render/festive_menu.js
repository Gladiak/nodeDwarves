'use strict';

// The start menu's season's dress (`startup.menu.festive`, the Options choice "Seasonal decorations"): from the first
// moment of `moments` to the last (8 December to 6 January) the menu's world turns to winter, snow falls and settles on
// the panel and the title, coloured bulbs light the gold frame, fires burn on the peaks, fireworks go up around New Year
// and the tagline becomes the day's greeting. Which day it is comes from the caller (`festiveMoment(config, date)`), so
// the renderer stays a pure function of its model. Presentation only: never the simulation, a save or `Math.random`.

const { foregroundRgb } = require('./colors');

const DAY_MS = 24 * 60 * 60 * 1000;
const RESET = '\x1b[0m';
const PEAK_TYPES = new Set(['mountain', 'stone']);
const LOW_GROUND = new Set(['river', 'lake', 'sea', 'marsh']);
const HEIGHTS = new Set(['mountain', 'stone', 'hill', 'scarp']);

// Deterministic hash of a place and a time; never touches gameplay randomness.
function hash(x, y, z = 0) {
  let value = (Math.imul(x + 1, 73856093) ^ Math.imul(y + 1, 19349663) ^ Math.imul(z + 1, 83492791)) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 1274126177) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

// Blend two RGB triples.
function mix(a, b, share) {
  return a.map((value, index) => Math.round(value + (b[index] - value) * share));
}

// The festive settings, or null when they are off or missing.
function festiveSettings(config) {
  const raw = config && config.startup && config.startup.menu && config.startup.menu.festive;
  return raw && raw.enabled === true && Array.isArray(raw.moments) && raw.moments.length ? raw : null;
}

// Days from the season's first day to a "MM-DD" date, the season running over New Year; null for a malformed date.
function daysFrom(start, year, monthDay) {
  const parse = (text) => { const found = /^(\d{2})-(\d{2})$/.exec(String(text)); return found ? [Number(found[1]), Number(found[2])] : null; };
  const from = parse(start); const to = parse(monthDay);
  if (!from || !to) return null;
  const next = to[0] < from[0] || (to[0] === from[0] && to[1] < from[1]) ? 1 : 0;
  return Math.round((Date.UTC(year + next, to[0] - 1, to[1]) - Date.UTC(year, from[0] - 1, from[1])) / DAY_MS);
}

// The festive moment a date falls in (the computer's own calendar), or null outside the season: its config entry with
// `day` (days since the season began) and `count` (days left to Christmas).
function festiveMoment(config, date) {
  const settings = festiveSettings(config);
  if (!settings || !(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const start = settings.moments[0].from;
  const today = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  // The season's own year: January belongs to the one that began in December.
  const year = today < start ? date.getFullYear() - 1 : date.getFullYear();
  const day = daysFrom(start, year, today);
  const moment = settings.moments.find((entry) => {
    const from = daysFrom(start, year, entry.from); const until = daysFrom(start, year, entry.until);
    return from !== null && until !== null && day >= from && day <= until;
  });
  return moment ? { ...moment, day, count: daysFrom(start, year, settings.christmas) - day } : null;
}

// The glyphs of the chosen map glyph set (the classic one keeps to the characters every terminal shows).
function festiveSymbols(config) {
  const { symbols } = config.startup.menu.festive;
  return symbols[config.display.glyph_set] || symbols.extended;
}

// Split a coloured cell into its character and its RGB foreground and background (null when it has none).
function readCell(cell) {
  const text = String(cell);
  const background = /48;2;(\d+);(\d+);(\d+)/.exec(text);
  const style = background ? text.replace(background[0], '') : text;
  return { char: text.replace(/\x1b\[[0-9;]*m/g, ''), fg: foregroundRgb(style, true), bg: background ? background.slice(1).map(Number) : null };
}

// Join a character and its RGB colours into a cell of its own style.
function writeCell(char, fg, bg = null) {
  return `${fg ? `\x1b[38;2;${fg.join(';')}m` : ''}${bg ? `\x1b[48;2;${bg.join(';')}m` : ''}${char}${RESET}`;
}

// A dusting of snow on the land behind the menu, more of it on the heights; water keeps its colour. Baked into the
// cached world, so it costs nothing a frame.
function dustWithSnow(grid, types, colors, settings) {
  if (!colors.enabled) return grid;
  const snow = foregroundRgb(colors.map.festive_snow);
  return grid.map((row, y) => row.map((cell, x) => {
    const type = types[y] && types[y][x];
    if (!snow || LOW_GROUND.has(type)) return cell;
    const { char, fg, bg } = readCell(cell);
    if (!fg || char === ' ') return cell;
    const share = (HEIGHTS.has(type) ? settings.dusting.heights : settings.dusting.land) + (hash(x >> 2, y >> 1) % 100) / 100 * settings.dusting.grain;
    return writeCell(char, mix(fg, snow, Math.min(1, share)), bg);
  }));
}

// The dress of one frame: `drawWorld` on the land around the panel, `drawBorder` on the panel's frame, `capLogo` on the
// title and `greeting` for the tagline. `frame` null (the menu's animations off) leaves everything still.
function createFestive({ rows, types, villages, colors, config, moment, panel, width, height, framed, frame, ground }) {
  const settings = festiveSettings(config);
  const symbols = festiveSymbols(config);
  const animated = frame !== null;
  const tick = animated ? frame : 0;
  const color = (key) => foregroundRgb(colors.map[key], true) || [255, 255, 255];
  const paint = (char, fg, bg = null) => (colors.enabled ? writeCell(char, fg, bg) : char);
  // Only a theme that names its background gets a glow behind the glyphs: a guess would leave dark patches on the terminal.
  const theme = config.display.themes && config.display.themes[config.display.theme];
  const glows = Boolean(theme && Array.isArray(theme.background));
  const right = panel.left + panel.width - 1; const bottom = panel.top + panel.height - 1;
  const margin = framed ? 1 : 0;
  const world = (x, y) => x >= margin && y >= margin && x < width - margin && y < height - margin
    && !(x >= panel.left && x <= right && y >= panel.top && y <= bottom);
  // Names, houses, dwarves, the fir and the fires: nothing falls or bursts over them.
  const kept = new Set();
  const keep = (x, y) => kept.add(y * width + x);
  const free = (x, y) => world(x, y) && !kept.has(y * width + x);
  const flames = ['menu_torch_a', 'menu_torch_c', 'menu_torch_a', 'menu_torch_b'];
  const flame = (place) => color(flames[hash(place, 3, (tick + place) >> 2) % flames.length]);
  const bulbs = ['festive_bulb_a', 'festive_bulb_b', 'festive_bulb_c', 'festive_bulb_d'];

  // White roofs, and everything of the villages kept clear.
  function drawVillages() {
    for (const { x, y, name } of villages) {
      for (let dx = 0; dx < name.length; dx += 1) keep(x - Math.floor(name.length / 2) + dx, y - 3);
      for (let dy = -2; dy <= 0; dy += 1) for (let dx = -4; dx <= 4; dx += 1) keep(x + dx, y + dy);
      keep(x + 4, y + 1);
      if (colors.enabled) for (let dx = -4; dx <= 4; dx += 1) rows[y - 2][x + dx] = paint(readCell(rows[y - 2][x + dx]).char, color('festive_snow'));
    }
  }

  // One small fir drawn in lines like the houses, beside the first village with room for it.
  function drawFir() {
    const lines = ['*', '/^\\', '/^^^\\', '/^^^^^\\', '|'];
    const home = villages.find(({ x, y }) => x + 13 < panel.left && world(x + 13, y + 1));
    if (!home) return;
    const centre = home.x + 9; const top = home.y - 3;
    const green = color('festive_fir'); const shade = mix(green, ground, 0.45);
    lines.forEach((line, row) => {
      const half = (line.length - 1) / 2;
      for (let dx = -half - 1; dx <= half + 1; dx += 1) { rows[top + row][centre + dx] = ' '; keep(centre + dx, top + row); }
      Array.from(line).forEach((char, index) => {
        const fg = row === 0 ? color(moment.star ? 'menu_logo_top' : 'menu_muted') : row === 4 ? color('festive_trunk') : char === '^' ? shade : green;
        rows[top + row][centre - half + index] = paint(char, fg);
      });
    });
    [[0, 2], [-1, 3], [1, 3]].forEach(([dx, row], index) => {
      rows[top + row][centre + dx] = paint(moment.coal ? '\u00b7' : symbols.lamp, moment.coal ? color('festive_coal') : flame(30 + index));
    });
  }

  // Fires on the peaks from hold to hold, one more every `days_each` days of the wait, with a warm glow on the land.
  function drawBeacons() {
    const { places, days_each: daysEach, reach, spacing } = settings.beacons;
    const peak = (x, y) => PEAK_TYPES.has(types[y] && types[y][x]);
    const found = [];
    for (const [shareX, shareY] of places) {
      let best = null;
      for (let y = margin + 1; y < height - margin; y += 1) {
        for (let x = margin + 1; x < width - margin - 1; x += 1) {
          if (!peak(x, y) || peak(x, y - 1) || !free(x, y) || !free(x, y - 1)) continue;
          const distance = Math.hypot(x - shareX * width, (y - shareY * height) * 2);
          if (distance > width * 0.12 || (best && distance >= best[0])) continue;
          if (found.every(([ox, oy]) => Math.hypot(ox - x, (oy - y) * 2) > spacing)) best = [distance, x, y];
        }
      }
      if (best) found.push([best[1], best[2]]);
    }
    const lit = found.slice(0, 1 + Math.floor(moment.day / Math.max(1, daysEach)));
    lit.forEach(([x, y], index) => {
      if (colors.enabled) {
        const radius = reach + hash(index, 9, tick >> 2) % 2;
        for (let dy = -Math.ceil(radius / 2); dy <= Math.ceil(radius / 2); dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            const strength = 1 - Math.hypot(dx, dy * 2) / radius;
            if (strength <= 0 || !free(x + dx, y + dy)) continue;
            const { char, fg, bg } = readCell(rows[y + dy][x + dx]);
            rows[y + dy][x + dx] = writeCell(char, mix(fg || ground, color('menu_torch_a'), strength * 0.7),
              glows || bg ? mix(bg || ground, color('menu_torch_b'), strength * 0.2) : null);
          }
        }
      }
      const under = readCell(rows[y - 1][x]).bg;
      rows[y - 1][x] = paint(symbols.fire, flame(index * 7), under);
    });
    lit.forEach(([x, y]) => keep(x, y - 1));
  }

  // Fireworks of the year's last night and first day: a rising spark, then a burst that opens, drops and fades.
  function drawFireworks() {
    const { places, cycle_frames: cycle, size } = settings.fireworks;
    const spark = (x, y, char, fg) => { if (free(x, y)) { rows[y][x] = paint(char, fg, readCell(rows[y][x]).bg); keep(x, y); } };
    places.forEach(([shareX, shareY], index) => {
      const time = tick + index * 4; const life = time % cycle;
      const x = Math.round(shareX * width); const y = Math.max(5, Math.round(shareY * height));
      const tint = color(bulbs[(index + Math.floor(time / cycle)) % bulbs.length]);
      if (life < 4) { spark(x, y + 4 - life, '\u2502', color('menu_torch_c')); return; }
      const age = life - 3; if (age > size + 4) return;
      const radius = Math.min(age, size); const fade = Math.max(0, (age - size) / size);
      if (age < 3) spark(x, y, '*', color('festive_snow'));
      for (let ring = radius; ring >= Math.max(1, age - 3); ring -= 1) {
        for (let ray = 0; ray < 12; ray += 1) {
          const angle = ray / 12 * Math.PI * 2; const edge = ring === radius;
          spark(Math.round(x + Math.cos(angle) * ring * 2), Math.round(y + Math.sin(angle) * ring * 0.9 + fade * 1.5),
            edge ? (age <= size ? '*' : '\u2022') : '\u2219', mix(edge ? mix(tint, color('festive_snow'), 0.25) : tint, ground, fade * 0.8));
        }
      }
    });
  }

  // Snow falling at three depths, the nearest flakes the brightest and the fastest.
  function drawSnow() {
    const count = Math.round(width * height * settings.snow.density * moment.snow);
    const rowsInside = height - margin * 2;
    for (let index = 0; index < count; index += 1) {
      const depth = index % symbols.flakes.length; const step = Math.floor(tick / (depth + 1));
      const y = margin + (hash(index, 9) + step) % rowsInside;
      const drift = Math.round(Math.sin((y + index) * 0.6) * 1.4) - Math.floor(y / 6);
      const x = ((hash(index, 5) % width + drift) % width + width) % width;
      if (free(x, y)) rows[y][x] = paint(symbols.flakes[depth], mix(color('festive_flake'), ground, depth * 0.18), readCell(rows[y][x]).bg);
    }
  }

  // A low, broken line of snow settled on the panel's upper edge.
  function drawDrift() {
    for (let x = panel.left + 2; x < right - 1; x += 1) {
      const depth = Math.sin(x * 0.21 + 1) + Math.sin(x * 0.57) * 0.6 + (hash(x, 1) % 10) / 20;
      if (depth > 0.15 && free(x, panel.top - 1)) {
        rows[panel.top - 1][x] = paint(symbols.drift[depth > 1.15 ? 1 : 0], color('festive_snow'), readCell(rows[panel.top - 1][x]).bg);
      }
    }
  }

  function drawWorld() {
    drawVillages();
    drawFir();
    drawBeacons();
    if (animated && colors.enabled && moment.fireworks) drawFireworks();
    if (animated && colors.enabled) drawSnow();
    drawDrift();
  }

  // Coloured bulbs on the gold frame, with a second row under it when `rowBelow` says there is room (the home screen's
  // roomy layout), a star in place of the top ornament while `star`; on Epiphany the bulbs are coal.
  function drawBorder(put, rowBelow) {
    const spacing = Math.max(2, Math.floor(settings.bulbs.spacing));
    const middle = panel.left + Math.floor(panel.width / 2);
    const inside = foregroundRgb(String(colors.map.menu_background || '').replace('48;', '38;'), true) || ground;
    let index = 0;
    const lamp = (x, y) => {
      const tint = color(bulbs[index % bulbs.length]);
      const dark = animated && (index + (tick >> 2)) % 3 === 0;
      if (y >= 0 && y < height) rows[y][x] = paint(symbols.bulb, moment.coal ? color('festive_coal') : dark ? mix(tint, inside, 0.62) : tint, inside);
    };
    for (let x = panel.left + 3; x < right - 1; x += spacing, index += 1) if (Math.abs(x - middle) > 2) lamp(x, panel.top);
    if (rowBelow) for (let x = panel.left + 5; x < right - 3; x += spacing, index += 1) lamp(x, panel.top + 1);
    if (moment.star && panel.width >= 9) put(middle, panel.top, symbols.star, 'menu_logo_top', 'menu_background');
  }

  // Snow on the title: the upper half of every letter of its first row turns white.
  function capLogo(x, y, line) {
    if (!colors.enabled) return;
    const inside = foregroundRgb(String(colors.map.menu_background || '').replace('48;', '38;'), true) || ground;
    Array.from(line).forEach((char, index) => {
      if (char === ' ' || x + index < 0 || x + index >= width) return;
      const full = char === '\u2588';
      rows[y][x + index] = writeCell(full ? '\u2580' : char, color('festive_snow'), full ? color('menu_logo_top') : inside);
    });
  }

  return { moment, drawWorld, drawBorder, capLogo };
}

module.exports = { festiveMoment, festiveSettings, createFestive, dustWithSnow };
