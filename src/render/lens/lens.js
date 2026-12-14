'use strict';

// The lens ([x]): a cursor over the map that names what lies on a tile, what stands on it, which dwarves are
// there and why something does not work. Its state lives in the app (never in the game state or a save): the
// cursor cell, the dwarf it follows, the thematic tint and whether opening it paused the game. Every helper
// here reads the game state and changes only the lens object it is given; none draws a random number.

const { isMapInsetCell } = require('../../runtime');
const { wildHerdsView } = require('../map/wild_herds');

// Lens settings (display.lens) with safe bounds.
function getLensSettings(config) {
  const raw = (config && config.display && config.display.lens) || {};
  const int = (value, fallback, min, max) => {
    const number = Math.floor(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  };
  const themes = (Array.isArray(raw.themes) ? raw.themes : [])
    .filter((theme) => theme && typeof theme.id === 'string')
    .map((theme, index) => ({ ...theme, key: String(theme.key || index + 1) }));
  return {
    enabled: raw.enabled !== false,
    autoPause: raw.auto_pause !== false,
    shiftStep: int(raw.shift_step, 5, 1, 40),
    panelWidth: int(raw.panel_width, 46, 28, 80),
    panelMinWidth: int(raw.panel_min_width, 34, 24, 80),
    panelWidthShare: Number.isFinite(Number(raw.panel_width_share)) ? Math.max(0.1, Math.min(1, Number(raw.panel_width_share))) : 0.3,
    panelMaxRows: int(raw.panel_max_rows, 18, 6, 60),
    detailWidth: int(raw.detail_width, 58, 30, 100),
    margin: int(raw.margin, 1, 0, 4),
    dwarvesListed: int(raw.dwarves_listed, 4, 1, 12),
    reasonsListed: int(raw.reasons_listed, 2, 1, 6),
    cursorSymbol: String(raw.cursor_symbol || '+').slice(0, 1) || '+',
    lowShare: Number.isFinite(Number(raw.low_share)) ? Math.max(0, Math.min(1, Number(raw.low_share))) : 0.2,
    themeStrength: Number.isFinite(Number(raw.theme_strength)) ? Math.max(0, Math.min(1, Number(raw.theme_strength))) : 0.75,
    themes,
  };
}

// A closed lens.
function createLens() {
  return { open: false, x: 0, y: 0, followId: null, theme: null, pausedByLens: false, poi: null, detail: false, itemKey: null };
}

// The map size the lens moves over (the grid of the runtime).
function lensBounds(runtime) {
  return {
    width: Math.max(1, Math.floor(Number(runtime && runtime.gridWidth || 1))),
    height: Math.max(1, Math.floor(Number(runtime && runtime.gridHeight || 1))),
  };
}

// Whether the cursor may stand on a cell: inside the map and outside the dashboard carved into it.
function lensCellAllowed(runtime, x, y) {
  const { width, height } = lensBounds(runtime);
  if (x < 0 || y < 0 || x >= width || y >= height) return false;
  return !isMapInsetCell(runtime, x, y);
}

// The village centre (or the map centre) where the lens starts.
function lensHomeCell(state, runtime) {
  const { width, height } = lensBounds(runtime);
  const centre = (state && state.villageCenter) || (state && Array.isArray(state.villages) && state.villages[0] && state.villages[0].center);
  const x = centre && Number.isFinite(Number(centre.x)) ? Number(centre.x) : Math.floor(width / 2);
  const y = centre && Number.isFinite(Number(centre.y)) ? Number(centre.y) : Math.floor(height / 2);
  return nearestAllowedCell(runtime, x, y);
}

// The allowed cell nearest to (x, y), searched ring by ring (the cell itself when allowed).
function nearestAllowedCell(runtime, x, y) {
  const { width, height } = lensBounds(runtime);
  const cx = Math.max(0, Math.min(width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(height - 1, Math.round(y)));
  if (lensCellAllowed(runtime, cx, cy)) return { x: cx, y: cy };
  for (let r = 1; r < Math.max(width, height); r += 1) {
    for (let dy = -r; dy <= r; dy += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (lensCellAllowed(runtime, cx + dx, cy + dy)) return { x: cx + dx, y: cy + dy };
      }
    }
  }
  return { x: 0, y: 0 };
}

// Open the lens at the village centre (or where it last stood, if that cell is still allowed).
function openLens(lens, state, runtime) {
  const start = lens.x || lens.y ? nearestAllowedCell(runtime, lens.x, lens.y) : lensHomeCell(state, runtime);
  Object.assign(lens, { open: true, x: start.x, y: start.y, followId: null, poi: null, detail: false, itemKey: null });
  return lens;
}

// Put the cursor on a cell (a press of the window's mouse, DESKTOP.md step 7): the nearest allowed one, following and
// the point of interest dropped as a move does; returns whether it moved.
function placeLens(lens, runtime, x, y) {
  if (!lens.open) return false;
  const cell = nearestAllowedCell(runtime, x, y);
  const moved = cell.x !== lens.x || cell.y !== lens.y;
  Object.assign(lens, { x: cell.x, y: cell.y, followId: null, poi: null });
  if (moved) lens.itemKey = null;
  return moved;
}

// Close the lens (the tint goes with it); returns whether opening it had paused the game.
function closeLens(lens) {
  const paused = lens.pausedByLens;
  Object.assign(lens, { open: false, followId: null, theme: null, pausedByLens: false, poi: null, detail: false, itemKey: null });
  return paused;
}

// Move the cursor by (dx, dy) cells; cells of the dashboard are stepped over, the map edge stops it.
function moveLens(lens, runtime, dx, dy, steps = 1) {
  if (!lens.open) return false;
  lens.followId = null;
  lens.poi = null;
  let { x, y } = lens;
  for (let step = 0; step < steps; step += 1) {
    let nx = x + dx;
    let ny = y + dy;
    // Step over the dashboard: keep going the same way until the cursor is out of it or the map ends.
    while (isMapInsetCell(runtime, nx, ny) && lensInside(runtime, nx, ny)) { nx += dx; ny += dy; }
    if (!lensCellAllowed(runtime, nx, ny)) break;
    x = nx;
    y = ny;
  }
  const moved = x !== lens.x || y !== lens.y;
  lens.x = x;
  lens.y = y;
  if (moved) lens.itemKey = null;
  return moved;
}

// Whether a cell lies inside the map.
function lensInside(runtime, x, y) {
  const { width, height } = lensBounds(runtime);
  return x >= 0 && y >= 0 && x < width && y < height;
}

// Back to the village centre.
function lensGoHome(lens, state, runtime) {
  if (!lens.open) return false;
  const home = lensHomeCell(state, runtime);
  Object.assign(lens, { x: home.x, y: home.y, followId: null, poi: null, itemKey: null });
  return true;
}

// Dwarves on the surface map (Explorers' Guild parties are off the map).
function surfaceDwarves(state) {
  return (Array.isArray(state && state.dwarves) ? state.dwarves : []).filter((dwarf) => dwarf && !dwarf.guildPartyId && !dwarf.tradeCaravanId);
}

// The surface dwarves standing on a cell, in spawn order.
function dwarvesAt(state, x, y) {
  return surfaceDwarves(state)
    .filter((dwarf) => dwarf.x === x && dwarf.y === y)
    .sort((a, b) => Number(a.spawnIndex || 0) - Number(b.spawnIndex || 0));
}

// The cells worth a look, each once: dwarves, buildings, camps, the merchant, wild herds (the first cell of each
// herd the map draws) and beasts.
function pointsOfInterest(state, runtime, config) {
  const seen = new Set();
  const points = [];
  const add = (x, y) => {
    const key = `${x},${y}`;
    if (seen.has(key) || !lensCellAllowed(runtime, x, y)) return;
    seen.add(key);
    points.push({ x, y });
  };
  for (const dwarf of surfaceDwarves(state)) add(dwarf.x, dwarf.y);
  for (const structure of (state && state.structures) || []) add(structure.x, structure.y);
  for (const camp of (state && state.externalCamps && state.externalCamps.camps) || []) add(camp.x, camp.y);
  const merchant = state && state.merchant;
  if (merchant && merchant.phase && merchant.phase !== 'away' && Number.isFinite(merchant.x)) add(merchant.x, merchant.y);
  for (const herd of wildHerdsView(state, config)) add(herd.x, herd.y);
  for (const beast of (state && state.raid && state.raid.beasts) || []) add(beast.x, beast.y);
  return points;
}

// Jump to the next (dir 1) or previous (dir -1) point of interest, nearest first from where the jumping began.
function cycleLensTarget(lens, state, runtime, dir = 1, config) {
  if (!lens.open) return false;
  if (!lens.poi) lens.poi = { x: lens.x, y: lens.y, index: -1 };
  const anchor = lens.poi;
  const points = pointsOfInterest(state, runtime, config)
    .filter((point) => point.x !== anchor.x || point.y !== anchor.y)
    .map((point) => ({ ...point, d: Math.abs(point.x - anchor.x) + Math.abs(point.y - anchor.y) }))
    .sort((a, b) => a.d - b.d || a.y - b.y || a.x - b.x);
  if (!points.length) return false;
  anchor.index = (anchor.index + (dir < 0 ? -1 : 1) + points.length) % points.length;
  if (anchor.index < 0) anchor.index += points.length;
  lens.x = points[anchor.index].x;
  lens.y = points[anchor.index].y;
  lens.followId = null;
  lens.itemKey = null;
  return true;
}

// Follow the first dwarf on the cursor's cell, or stop following; returns the followed id (or null).
function toggleLensFollow(lens, state) {
  if (!lens.open) return null;
  if (lens.followId) {
    lens.followId = null;
    return null;
  }
  const dwarf = dwarvesAt(state, lens.x, lens.y)[0];
  lens.followId = dwarf ? dwarf.id : null;
  return lens.followId;
}

// Keep the cursor on the followed dwarf; following ends when the dwarf is gone or leaves the map.
function syncLens(lens, state, runtime) {
  if (!lens.open || !lens.followId) return lens;
  const dwarf = surfaceDwarves(state).find((entry) => entry.id === lens.followId);
  if (!dwarf || !lensInside(runtime, dwarf.x, dwarf.y)) {
    lens.followId = null;
    return lens;
  }
  lens.x = dwarf.x;
  lens.y = dwarf.y;
  return lens;
}

// Open or close the detail view ([d]) on the element `key` ("dwarf:<id>", "structure:<id>"; null for the
// first); returns whether it is open. The element is kept by identity, so a followed dwarf stays in view.
function toggleLensDetail(lens, key = null) {
  if (!lens.open) return false;
  lens.detail = !lens.detail;
  lens.itemKey = lens.detail ? key : null;
  return lens.detail;
}

// Pick the thematic tint by its key ("1".."6"); the same key again, or "0", clears it.
function setLensTheme(lens, config, key) {
  if (!lens.open) return null;
  const theme = getLensSettings(config).themes.find((entry) => entry.key === String(key));
  lens.theme = !theme || lens.theme === theme.id ? null : theme.id;
  return lens.theme;
}

// Place the lens on an event: its place, else the dwarf it names (when still on the map).
function lensTargetOfEvent(entry, state, runtime) {
  const location = entry && entry.location;
  if (location && Number.isFinite(Number(location.x)) && Number.isFinite(Number(location.y))
      && !(Number(location.x) === 0 && Number(location.y) === 0 && location.scope !== 'surface')) {
    return {
      ...nearestAllowedCell(runtime, Number(location.x), Number(location.y)),
      depth: location.scope === 'underrealm' ? Math.max(0, Math.floor(Number(location.depth || 0))) : 0,
      followId: null,
    };
  }
  for (const actor of (entry && entry.actors) || []) {
    if (!actor || actor.kind !== 'dwarf') continue;
    const dwarf = surfaceDwarves(state).find((candidate) => candidate.id === actor.id);
    if (dwarf && lensInside(runtime, dwarf.x, dwarf.y)) return { x: dwarf.x, y: dwarf.y, depth: 0, followId: dwarf.id };
  }
  return null;
}

module.exports = {
  getLensSettings, createLens, openLens, closeLens, moveLens, placeLens, lensGoHome, cycleLensTarget, toggleLensFollow, syncLens,
  toggleLensDetail, setLensTheme, lensTargetOfEvent, dwarvesAt, pointsOfInterest, lensCellAllowed, nearestAllowedCell, lensHomeCell,
};
