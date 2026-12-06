'use strict';

const { renderAtlasFrame } = require('./atlas');

// The Seven Kingdoms frame: the World map's overview, a hold's local view and the panels over them
// (renderAtlasFrame); the World map is the mode's only world since the Duel was removed (game 3.4.0).
function renderKingdomsFrame(world, view, config, width, height, nowMs) {
  return renderAtlasFrame(world, view, config, width, height, nowMs);
}

module.exports = { renderKingdomsFrame };
