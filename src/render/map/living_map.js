'use strict';

// Living map of game v2 (STRATEGY.md G1 V14), read-only. The map shows
// what the economy does: field states, farm animals at home or on their summer pasture, thinned and
// cleared forest.
// Legacy echoes of past cycles are no longer drawn at all (decoration without gameplay, removed 2026-11-29). Every glyph comes from `config.symbols` and is listed in the legend.

const { applyColor } = require('../colors');

const FIELD_STAGES = ['idle', 'sown', 'growing', 'ripe', 'stubble', 'resting', 'fallow_weeds', 'fallow_ploughed'];

// The look of a field resting in fallow through its year off: weeds come up in spring (grazed by the herds of
// old), the fallow is ploughed in summer (the May-June ploughing that gives fallow its name in some languages)
// and lies at rest in autumn and winter. Presentation only: the simulation knows just `crop.resting`.
const FALLOW_BY_SEASON = { spring: 'fallow_weeds', summer: 'fallow_ploughed' };

// Display stage of a field's crop: its simulation stage, or the fallow look of the season while it rests.
function fieldDisplayStage(crop, seasonName) {
  if (!crop) return 'idle';
  if (!(crop.resting && crop.stage === 'idle')) return FIELD_STAGES.includes(crop.stage) ? crop.stage : 'idle';
  return FALLOW_BY_SEASON[seasonName] || 'resting';
}

// Glyph and colour of a structure under the living map (fields by crop stage and, in fallow, by season), or null.
// A fallow look missing from the symbol table falls back to the plain fallow glyph.
function livingStructureGlyph(structure, config, seasonName) {
  if (!structure || structure.type !== 'field' || !structure.crop) return null;
  const symbols = config.symbols || {};
  let key = `field_${fieldDisplayStage(structure.crop, seasonName)}`;
  if (!symbols[key] && key.startsWith('field_fallow_')) key = 'field_resting';
  return { symbol: symbols[key] || symbols.field || ';', colorKey: key };
}

// Thinned and cleared forest tiles (game v2 ecology), drawn over the terrain before structures.
function applyLivingTerrain(grid, state, config, colors) {
  const layers = state && state.mapLayers;
  if (!layers || !layers.ecologyReady || !state.terrain) return;
  const eco = config.ecology || {};
  const cleared = Number(eco.clearedBelow ?? 0.1);
  const symbols = config.symbols || {};
  const forestSymbol = (config.display && config.display.terrain && config.display.terrain.symbols && config.display.terrain.symbols.forest) || '♣';
  for (let y = 0; y < layers.height; y += 1) {
    for (let x = 0; x < layers.width; x += 1) {
      if (state.terrain.types[y][x] !== 'forest' || !grid[y] || grid[y][x] === undefined) continue;
      const density = layers.forest[y * layers.width + x];
      if (density < cleared) grid[y][x] = applyColor(symbols.forest_cleared || ',', 'forest_cleared', colors);
      else if (density < 0.5) grid[y][x] = applyColor(forestSymbol, 'forest_thin', colors);
    }
  }
}

// Farm animals: up to three glyphs around the farm, or around its summer pasture while up in the hills.
function renderFarmAnimals(grid, state, config, colors, occupied) {
  const symbol = (config.symbols && config.symbols.livestock) || 'm';
  const offsets = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1]];
  for (const farm of state.structures || []) {
    if (farm.type !== 'farm' || !farm.herd) continue;
    const at = farm.herd.location === 'summer' && farm.herd.summer ? farm.herd.summer : farm;
    const shown = Math.min(3, Math.ceil(Number(farm.herd.animals || 0) / 8));
    let drawn = 0;
    for (const [dx, dy] of offsets) {
      if (drawn >= shown) break;
      const x = at.x + dx; const y = at.y + dy;
      if (!grid[y] || grid[y][x] === undefined || occupied.has(`${x},${y}`)) continue;
      grid[y][x] = applyColor(symbol, 'livestock', colors);
      drawn += 1;
    }
  }
}

// Legend entries of the living map (glyph, label, colour key).
function livingLegendEntries(config) {
  const s = config.symbols || {};
  const entries = [
    [s.field_sown, 'field sown', 'field_sown'], [s.field_growing, 'field growing', 'field_growing'],
    [s.field_ripe, 'field ripe', 'field_ripe'], [s.field_stubble, 'field harvested', 'field_stubble'],
    [s.field_idle, 'field idle', 'field_idle'], [s.field_fallow_weeds, 'fallow in weeds', 'field_fallow_weeds'],
    [s.field_fallow_ploughed, 'fallow ploughed', 'field_fallow_ploughed'], [s.field_resting, 'field fallow', 'field_resting'],
    [s.canal, 'canal', 'canal'], [s.farm, 'farm', 'farm'], [s.livestock, 'livestock', 'livestock'],
    [s.lodge, 'hunting lodge', 'lodge'], [s.granary, 'granary', 'granary'], [s.latrine, 'latrine', 'latrine'],
    [s.hospital, 'hospital', 'hospital'], [s.outpost, 'outpost hall', 'outpost'], [s.forest_cleared, 'cleared forest', 'forest_cleared'],
  ];
  // Fishing and the coast (FISHING.md 6.5), each with its own switch.
  const fishing = config.fishing || {};
  if (fishing.enabled === true) {
    entries.push([s.fishing_hut, 'fishing hut', 'fishing_hut']);
    if (fishing.boats && fishing.boats.enabled === true) entries.push([s.jetty, 'jetty', 'jetty'], [s.boat, 'boat', 'boat']);
    if (fishing.boats && fishing.boats.enabled === true && fishing.lighthouse && fishing.lighthouse.enabled === true) entries.push([s.lighthouse, 'lighthouse', 'lighthouse']);
    if (config.salt && config.salt.enabled === true) entries.push([s.saltern, 'salt pans', 'saltern']);
    if (fishing.weirs && fishing.weirs.enabled === true) entries.push([`${s.weir_east || ''}${s.weir_west || ''}`, 'weir', 'weir']);
    const crossing = config.waterCrossing || {};
    if (crossing.enabled === true && crossing.ice && crossing.ice.holes === true) entries.push([s.ice_hole, 'ice fishing hole', 'ice_hole']);
  }
  // The colony's trade (`trade.caravans`, TRADE.md 7): the trading post, its roads, caravans and ships.
  const trade = config.trade || {};
  if (trade.money && trade.money.enabled === true && trade.caravans && trade.caravans.enabled === true) {
    const track = (((config.display || {}).trails || {}).tracks || {}).symbols || {};
    entries.push([s.trading_post, 'trading post', 'trading_post'], [track.vertical || '|', 'trade road', 'trade_road'],
      [`${s.dwarf || ''}${s.trade_animal || ''}${s.trade_cart || ''}`, 'trade caravan', 'trade_caravan']);
    if (trade.caravans.ships && trade.caravans.ships.enabled === true) entries.push([s.trade_ship, 'trading ship', 'trade_ship']);
  }
  const coastal = config.coastalWater || {};
  if (coastal.enabled === true && coastal.cistern && coastal.cistern.enabled === true) entries.push([s.cistern, 'cistern', 'cistern']);
  if (coastal.enabled === true && coastal.still && coastal.still.enabled === true) entries.push([s.still, 'still', 'still']);
  return entries.filter(([symbol]) => symbol);
}

module.exports = {
  livingStructureGlyph, fieldDisplayStage, applyLivingTerrain, renderFarmAnimals, livingLegendEntries,
  FIELD_STAGES, FALLOW_BY_SEASON,
};
