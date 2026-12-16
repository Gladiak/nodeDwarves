'use strict';

// Water quality (REALISM.md R1, `health.waterQuality`). A well is fouled when a fouling source (a latrine; the
// `sources` list) stands within `reach` cells of it (Chebyshev distance; design choice: 3 cells), as the Broad Street
// pump stood beside a cesspit. A river cell is fouled when a source stands within `reach` of the river upstream of it,
// within `riverReach` river cells (downhill on the elevation layer). Fouled water keeps flowing: each dwarf drinks
// from the source nearest its home (a well or a fresh natural water cell within `drinkReach`), and at every season
// start `health.js` rolls a water outbreak with the chance `1 - prod(1 - seed x share)` over the fouled wells and
// fouled river water (`seedPerFouledWell` for a well the whole colony drinks from, `riverShare` of it for river
// water), seeded among the dwarves who drink fouled water. The remedies are siting (wells and latrines never placed
// within `reach` of each other, latrines kept `reach` from a river) and, once an outbreak was traced to a well, moving
// the latrine that fouls it. In a drought year a shallow well's regrowth is scaled by `droughtYield`; a well raised
// to `deepWellLevel` holds its yield. Pure and RNG-free: the probe reads the fouling with the switch off too.

const { isBrackishCell } = require('../../state/sea');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.min(1, Math.max(0, num(value)));

// The settings, read from `health.waterQuality`.
function waterQualitySettings(config) {
  const raw = (config && config.health && config.health.waterQuality) || {};
  const deepen = raw.deepen || {};
  return {
    enabled: raw.enabled === true,
    reach: Math.max(0, Math.floor(num(raw.reach))),
    riverReach: Math.max(0, Math.floor(num(raw.riverReach))),
    riverShare: clamp01(raw.riverShare),
    seedPerFouledWell: clamp01(raw.seedPerFouledWell),
    sources: Array.isArray(raw.sources) ? raw.sources.map(String) : [],
    drinkReach: Math.max(0, Math.floor(num(raw.drinkReach))),
    // The siting rule on its own switch, so the threat can be measured without its remedy.
    siting: raw.siting === true,
    // With `learn` the siting rule (and the moves) hold only once the colony traced an outbreak to its wells, each
    // well outbreak traced with `traceChance`: until then wells and latrines stand where they fall, as in today's game.
    learn: raw.learn === true,
    traceChance: clamp01(raw.traceChance),
    latrineMaxRadius: Math.max(0, Math.floor(num(raw.latrineMaxRadius))),
    relocate: raw.relocate === true,
    droughtYield: clamp01(raw.droughtYield),
    deepWellLevel: Math.max(1, Math.floor(num(raw.deepWellLevel, 1))),
    deepen: {
      enabled: deepen.enabled === true,
      cost: deepen.cost && typeof deepen.cost === 'object' ? deepen.cost : {},
      ticks: Math.max(1, Math.floor(num(deepen.ticks, 1))),
      omenBelow: num(deepen.omenBelow),
    },
  };
}

const chebyshev = (a, b) => Math.max(Math.abs(num(a.x) - num(b.x)), Math.abs(num(a.y) - num(b.y)));

function ofTypes(state, types) {
  const set = new Set(types);
  return (state.structures || []).filter((structure) => structure && set.has(structure.type));
}

// A well's level (1 unless deepened).
function wellLevel(structure) {
  return Math.max(1, Math.floor(num(structure && structure.level, 1)));
}

// Each well with the fouling sources within `reach` of it: [{ well, sources: [{ source, distance }] }], only the
// fouled wells, the nearest source first; wells in the order the colony holds them.
function fouledWells(state, reach, types = ['latrine']) {
  const sources = ofTypes(state, types);
  if (!sources.length || !(reach > 0)) return [];
  const out = [];
  for (const well of ofTypes(state, ['well'])) {
    const near = sources.map((source) => ({ source, distance: chebyshev(well, source) }))
      .filter((entry) => entry.distance <= reach)
      .sort((a, b) => a.distance - b.distance || String(a.source.id).localeCompare(String(b.source.id)));
    if (near.length) out.push({ well, sources: near });
  }
  return out;
}

// The sources within `reach` of at least one well, in the order they first foul one.
function foulingSources(state, reach, types = ['latrine']) {
  const ids = new Set();
  const out = [];
  for (const entry of fouledWells(state, reach, types)) {
    for (const { source } of entry.sources) {
      if (ids.has(source.id)) continue;
      ids.add(source.id);
      out.push(source);
    }
  }
  return out;
}

// Whether a structure of one of `types` stands, or a site in `sites` lies, within `reach` of cell (x, y).
function nearTypes(state, types, x, y, reach, sites = []) {
  if (!(reach > 0)) return false;
  const cell = { x, y };
  return ofTypes(state, types).some((structure) => chebyshev(structure, cell) <= reach)
    || sites.some((site) => site && chebyshev(site, cell) <= reach);
}

// Whether the siting rule holds now: with the switch and `siting` on, always, or with `learn` once the colony traced a
// water outbreak to its wells (`state.health.water.traced`).
function sitingActive(state, settings) {
  if (!settings.enabled || !settings.siting) return false;
  return !settings.learn || Boolean(state && state.health && state.health.water && state.health.water.traced);
}

// A site guard for the R1 siting rule: a function (x, y) -> true when the cell lies within `reach` of a structure of
// `types` or a site in `sites`, or with `river` within `reach` of a river cell. The structures are read once.
function siteGuard(state, types, sites, reach, river = false) {
  if (!(reach > 0)) return () => false;
  const points = [...ofTypes(state, types), ...sites.filter(Boolean)].map((p) => ({ x: num(p.x), y: num(p.y) }));
  return (x, y) => points.some((p) => Math.abs(p.x - x) <= reach && Math.abs(p.y - y) <= reach)
    || (river && nearRiver(state, x, y, reach));
}

// Whether a river cell lies within `reach` of cell (x, y).
function nearRiver(state, x, y, reach) {
  const types = state.terrain && state.terrain.types;
  if (!types || !(reach > 0)) return false;
  for (let yy = y - reach; yy <= y + reach; yy += 1) {
    const row = types[yy];
    if (!row) continue;
    for (let xx = x - reach; xx <= x + reach; xx += 1) if (row[xx] === 'river') return true;
  }
  return false;
}

// River cells fouled by a source: from every river cell within `reach` of a source, downhill along the river (8
// neighbours, elevation not rising) for `riverReach` steps. A Set of `y * width + x`.
function fouledRiverCells(state, settings) {
  const terrain = state.terrain;
  const types = terrain && terrain.types;
  const sources = ofTypes(state, settings.sources);
  const out = new Set();
  if (!types || !sources.length || !(settings.reach > 0) || !(settings.riverReach > 0)) return out;
  const height = types.length;
  const width = height ? types[0].length : 0;
  const layers = state.mapLayers;
  const elevation = layers && layers.width === width && layers.elevation && layers.elevation.length === width * height ? layers.elevation : null;
  const heightAt = (index) => (elevation ? elevation[index] : 0);
  const queue = [];
  const steps = new Map();
  for (const source of sources) {
    for (let y = source.y - settings.reach; y <= source.y + settings.reach; y += 1) {
      for (let x = source.x - settings.reach; x <= source.x + settings.reach; x += 1) {
        if (!types[y] || types[y][x] !== 'river') continue;
        const index = y * width + x;
        if (steps.has(index)) continue;
        steps.set(index, 0);
        queue.push(index);
      }
    }
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    out.add(index);
    const step = steps.get(index);
    if (step >= settings.riverReach) continue;
    const x = index % width;
    const y = (index - x) / width;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= width || ny >= height || types[ny][nx] !== 'river') continue;
        const next = ny * width + nx;
        if (steps.has(next) || heightAt(next) > heightAt(index)) continue;
        steps.set(next, step + 1);
        queue.push(next);
      }
    }
  }
  return out;
}

// Where each house drinks: the nearest well or fresh natural water cell within `drinkReach` of it (wells first among
// equals). Returns Map houseId -> { kind: 'well', well } | { kind: 'river' | 'lake', index }.
function houseSources(state, config, settings) {
  const terrain = state.terrain;
  const types = terrain && terrain.types;
  const width = types && types.length ? types[0].length : 0;
  const allowed = config.resources && config.resources.terrainAllowed && config.resources.terrainAllowed.water;
  const natural = new Set(Array.isArray(allowed) ? allowed : ['river', 'lake']);
  const wells = ofTypes(state, ['well']);
  const out = new Map();
  const r = settings.drinkReach;
  for (const house of ofTypes(state, ['house'])) {
    let best = null;
    let bestDistance = Infinity;
    for (const well of wells) {
      const distance = chebyshev(well, house);
      if (distance <= r && distance < bestDistance) { best = { kind: 'well', well }; bestDistance = distance; }
    }
    if (types) {
      for (let y = house.y - r; y <= house.y + r; y += 1) {
        const row = types[y];
        if (!row) continue;
        for (let x = house.x - r; x <= house.x + r; x += 1) {
          const type = row[x];
          if (!natural.has(type)) continue;
          const distance = Math.max(Math.abs(x - house.x), Math.abs(y - house.y));
          if (distance >= bestDistance || isBrackishCell(terrain, x, y)) continue;
          best = { kind: type === 'river' ? 'river' : 'lake', index: y * width + x };
          bestDistance = distance;
        }
      }
    }
    if (best) out.set(house.id, best);
  }
  return out;
}

// The season's water threat: the outbreak chance from fouled water, the dwarves who drink it and the fouled wells.
function waterThreat(state, config, settings = waterQualitySettings(config)) {
  const fouled = fouledWells(state, settings.reach, settings.sources);
  const population = (state.dwarves || []).length;
  const empty = { chance: 0, drinkers: [], fouledWells: fouled.length, wellShare: 0, riverShare: 0 };
  if (!population) return empty;
  const fouledIds = new Set(fouled.map((entry) => entry.well.id));
  const river = fouledRiverCells(state, settings);
  if (!fouledIds.size && !river.size) return empty;
  const sources = houseSources(state, config, settings);
  const byWell = new Map();
  let riverDrinkers = 0;
  const drinkers = [];
  for (const dwarf of state.dwarves) {
    const source = dwarf.homeId ? sources.get(dwarf.homeId) : null;
    if (!source) continue;
    if (source.kind === 'well' && fouledIds.has(source.well.id)) {
      byWell.set(source.well.id, (byWell.get(source.well.id) || 0) + 1);
      drinkers.push(dwarf);
    } else if (source.kind === 'river' && river.has(source.index)) {
      riverDrinkers += 1;
      drinkers.push(dwarf);
    }
  }
  let clean = 1;
  let wellDrinkers = 0;
  for (const count of byWell.values()) {
    clean *= 1 - settings.seedPerFouledWell * (count / population);
    wellDrinkers += count;
  }
  clean *= 1 - settings.seedPerFouledWell * settings.riverShare * (riverDrinkers / population);
  return { chance: 1 - clean, drinkers, fouledWells: fouled.length, wellShare: wellDrinkers / population, riverShare: riverDrinkers / population };
}

// A well node's regrowth factor this year: `droughtYield` in a drought year for a well below `deepWellLevel`, else 1.
function wellYieldFactor(state, settings, well) {
  const drought = Boolean(state.climate && state.climate.current && state.climate.current.drought);
  if (!drought || !settings.enabled) return 1;
  return well && wellLevel(well) >= settings.deepWellLevel ? 1 : settings.droughtYield;
}

module.exports = {
  chebyshev, fouledRiverCells, fouledWells, foulingSources, houseSources, nearRiver, nearTypes, siteGuard, sitingActive,
  waterQualitySettings,
  waterThreat, wellLevel, wellYieldFactor,
};
