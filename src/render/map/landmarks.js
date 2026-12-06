'use strict';

const { getLandmarkRenderTiles } = require('../../simulation/culture/landmarks');
const { applyColor } = require('../colors');

// Draw landmark footprints and compact district markers without mutating simulation state.
function renderLandmarks(grid, state, config, runtime, colors, structurePositions, options = {}) {
  for (const tile of getLandmarkRenderTiles(state, config, runtime)) {
    if (!tile || !grid[tile.y] || grid[tile.y][tile.x] === undefined) continue;
    // Game v2 living map (V14): district rings only in overlay mode.
    if (tile.district && options.districts === false) continue;
    grid[tile.y][tile.x] = applyColor(tile.symbol, tile.colorKey, colors);
    if (structurePositions) structurePositions.add(`${tile.x},${tile.y}`);
  }
}

module.exports = { renderLandmarks };
