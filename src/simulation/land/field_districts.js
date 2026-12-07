'use strict';

// Field districts (`agriculture.districts`, off by default): a village's fields stand together in ordered
// rectangular blocks away from the houses instead of on the best single cells between them. A block is `width` x
// `height` cells either way round (`grow` columns wider where that fits, narrower where it does not), its middle within `farmRadius` of its village
// centre and every cell at least `minDistance` steps from it, placed on
// the best farmland the village reaches (fertility x water of the cells a field can take, standing forest at the
// cleared fertility when clearing is on), next to the village's earlier blocks when it can. A `lane` of cells
// around each block stays free: no house or other building is raised in a block or its lane (canals may run along
// the lanes), so the farmland is kept for the fields. Fields fill a block row by row; a new block opens when the open
// ones are full, and with no block site left the planner falls back to the single-cell choice. Blocks live in
// `state.agriculture.districts` ({ id, village, x, y, w, h }); RNG-free, no imports (structures.js reads the
// reservation, agriculture.js plans).

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// Normalized settings from `agriculture.districts`.
function getDistrictSettings(config) {
  const raw = (config && config.agriculture && config.agriculture.districts) || {};
  return {
    enabled: raw.enabled === true,
    width: Math.max(1, Math.floor(num(raw.width, 4))),
    grow: Math.max(0, Math.floor(num(raw.grow, 1))),
    height: Math.max(1, Math.floor(num(raw.height, 3))),
    lane: Math.max(0, Math.floor(num(raw.lane, 1))),
    minDistance: Math.max(0, Math.floor(num(raw.minDistance, 4))),
    minUsable: Math.min(1, Math.max(0, num(raw.minUsable, 0.75))),
    adjacencyBonus: Math.max(0, num(raw.adjacencyBonus, 0.5)),
    distanceWeight: Math.max(0, num(raw.distanceWeight, 0.02)),
  };
}

function districtsOf(state) {
  const record = state && state.agriculture;
  return record && Array.isArray(record.districts) ? record.districts : [];
}

// True when (x, y) lies in a field block or its lane (only in a block with `coreOnly`, for canals running along
// the lanes) while districts are on (read by isBuildableCell).
function isDistrictReserved(state, config, x, y, coreOnly = false) {
  const blocks = districtsOf(state);
  if (!blocks.length) return false;
  const settings = getDistrictSettings(config);
  if (!settings.enabled) return false;
  const lane = coreOnly ? 0 : settings.lane;
  for (const block of blocks) {
    if (x >= block.x - lane && x < block.x + block.w + lane && y >= block.y - lane && y < block.y + block.h + lane) return true;
  }
  return false;
}

// The next cell of the open blocks a field can take, in block order and row by row: { x, y, clear } or null.
// `canField(x, y)` returns null (not usable), 'field' or 'clear' (standing forest to fell first).
function nextDistrictCell(state, reserved, canField) {
  for (const block of districtsOf(state)) {
    for (let y = block.y; y < block.y + block.h; y += 1) {
      for (let x = block.x; x < block.x + block.w; x += 1) {
        if (reserved.has(`${x},${y}`)) continue;
        const use = canField(x, y);
        if (use) return { x, y, ...(use === 'clear' ? { clear: true } : {}), district: block.id };
      }
    }
  }
  return null;
}

// How many cells of the open blocks a field can still take, counted up to `limit`.
function freeDistrictCells(state, reserved, canField, limit = Infinity) {
  let count = 0;
  for (const block of districtsOf(state)) {
    for (let y = block.y; y < block.y + block.h; y += 1) {
      for (let x = block.x; x < block.x + block.w; x += 1) {
        if (reserved.has(`${x},${y}`) || !canField(x, y)) continue;
        count += 1;
        if (count >= limit) return count;
      }
    }
  }
  return count;
}

// Open a new block for the village with the fewest block cells that can place one. `centers` are the villages'
// { id, x, y }; `value(x, y)` is a cell's farming value or 0 when no field can stand there; `free(x, y, inside)`
// says whether a cell of the block (`inside`) or of its lane is open (no building but fields, inside the map for
// block cells). A block's cells stay off the other blocks and their lanes; lanes may be shared. Returns the new
// block or null.
function openDistrict(state, config, centers, farmRadius, value, free) {
  const settings = getDistrictSettings(config);
  const record = state.agriculture;
  if (!Array.isArray(record.districts)) record.districts = [];
  const blocks = record.districts;
  const cellsOf = (id) => blocks.filter((block) => block.village === id).reduce((sum, block) => sum + block.w * block.h, 0);
  const order = centers.map((center, index) => ({ center, index, cells: cellsOf(center.id) }))
    .sort((a, b) => a.cells - b.cells || a.index - b.index);
  const r = Math.floor(farmRadius);
  const lane = settings.lane;
  // A block cell may not lie in another block or its lane; a lane cell may not lie in another block.
  const overlaps = (x, y, inside) => blocks.some((block) => {
    const pad = inside ? lane : 0;
    return x >= block.x - pad && x < block.x + block.w + pad && y >= block.y - pad && y < block.y + block.h + pad;
  });
  // Block sizes, largest first: the full block either way round, then narrower ones where it does not fit.
  const sizes = [];
  const shrink = [[settings.width + settings.grow, settings.height], [settings.width, settings.height],
    [Math.max(1, settings.width - 1), settings.height], [Math.max(1, settings.width - 1), Math.max(1, settings.height - 1)]];
  for (const [w, h] of shrink) {
    for (const size of [[w, h], [h, w]]) if (!sizes.some((s) => s[0] === size[0] && s[1] === size[1])) sizes.push(size);
  }
  const classes = [];
  for (const size of sizes) {
    const area = size[0] * size[1];
    const group = classes.find((entry) => entry.area === area);
    if (group) group.sizes.push(size); else classes.push({ area, sizes: [size] });
  }
  for (const { center } of order) for (const { sizes: group } of classes) {
    let best = null;
    let bestScore = -Infinity;
    for (const [w, h] of group) {
      for (let y0 = center.y - r - h; y0 <= center.y + r; y0 += 1) {
        for (let x0 = center.x - r - w; x0 <= center.x + r; x0 += 1) {
          // The block's middle within the farm radius, every cell at least `minDistance` from the centre.
          const middle = Math.abs(x0 + (w - 1) / 2 - center.x) + Math.abs(y0 + (h - 1) / 2 - center.y);
          if (middle > r) continue;
          let usable = 0;
          let sum = 0;
          let fits = true;
          for (let y = y0 - settings.lane; y < y0 + h + settings.lane && fits; y += 1) {
            for (let x = x0 - settings.lane; x < x0 + w + settings.lane; x += 1) {
              const inside = x >= x0 && x < x0 + w && y >= y0 && y < y0 + h;
              if (!free(x, y, inside) || overlaps(x, y, inside)) { fits = false; break; }
              if (!inside) continue;
              if (Math.abs(x - center.x) + Math.abs(y - center.y) < settings.minDistance) { fits = false; break; }
              const cell = value(x, y);
              if (cell > 0) { usable += 1; sum += cell; }
            }
          }
          if (!fits || usable < settings.minUsable * w * h) continue;
          const touches = blocks.some((block) => block.village === center.id
            && x0 <= block.x + block.w + settings.lane && x0 + w + settings.lane >= block.x
            && y0 <= block.y + block.h + settings.lane && y0 + h + settings.lane >= block.y);
          const score = sum / (w * h) + (touches ? settings.adjacencyBonus : 0) - settings.distanceWeight * middle;
          if (score > bestScore || (score === bestScore && best && (y0 < best.y || (y0 === best.y && x0 < best.x)))) {
            bestScore = score;
            best = { x: x0, y: y0, w, h };
          }
        }
      }
    }
    if (best) {
      record.districtCounter = num(record.districtCounter) + 1;
      const block = { id: record.districtCounter, village: center.id, ...best };
      blocks.push(block);
      return block;
    }
  }
  return null;
}

module.exports = { getDistrictSettings, isDistrictReserved, nextDistrictCell, freeDistrictCells, openDistrict, districtsOf };
