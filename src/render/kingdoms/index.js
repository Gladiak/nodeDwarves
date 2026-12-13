'use strict';

const { renderAtlasFrame, renderAtlasLayers } = require('./atlas');

// The Seven Kingdoms frame: the World map's overview, a hold's local view and the panels over them
// (renderAtlasFrame); the World map is the mode's only world since the Duel was removed (game 3.4.0).
// With `out` ({}), the frame's screen lines and keycaps are left in it (DESKTOP.md step 8).
function renderKingdomsFrame(world, view, config, width, height, nowMs, out = null) {
  return renderAtlasFrame(world, view, config, width, height, nowMs, out);
}

module.exports = { renderKingdomsFrame, renderKingdomsLayers: renderAtlasLayers };
