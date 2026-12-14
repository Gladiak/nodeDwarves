'use strict';

// The colony's trade on the map (`trade.caravans`, TRADE.md 7, the looks 2A and 2B the user chose): the trade roads
// from the trading post to the map's edge marked in gold (the road's own glyphs recoloured, the stretches off the
// roads drawn in the cart tracks' lines), the caravans walking them (a column of carriers, each with a pack animal,
// or with carts on a road town's way) while they are on the map, the trading ship on its lane from the jetty out to
// sea (and by the jetty in port), and the signposts on the map frame's edge naming each town, its way and its days.
// A pure view of the state: never in the state or a save, never `Math.random`.

const { caravansOn, roadIndex, seaSide, shipJetty, tradingPost } = require('../../simulation/economy/caravans');
const { tradeRoad } = require('../../simulation/economy/trade_roads');
const { isTownClosed } = require('../../simulation/economy/towns');
const { SEA, seaSettingsOf, seaDepths } = require('../../state/sea');
const { seaLane } = require('./fishery_view');
const { lineGlyph, symbolsOf } = require('./trails');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const COLUMN = 6;

function active(state, config) {
  return Boolean(state && state.trade && state.trade.caravans && caravansOn(config) && tradingPost(state));
}

// The trade road to each land town: [{ town, cells }] (one road per side).
function tradeRoadsView(state, config) {
  if (!active(state, config)) return [];
  const post = tradingPost(state);
  const seen = new Set();
  const out = [];
  for (const town of state.trade.towns) {
    if (town.way === 'sea' || seen.has(town.side)) continue;
    seen.add(town.side);
    const cells = tradeRoad(state, config, post, town.side);
    if (cells.length) out.push({ town, cells });
  }
  return out;
}

// The glyph of each off-road trade road cell (the cart tracks' lines, joined along the road): Map 'x,y' -> glyph.
function tradeRoadGlyphs(state, config, roads) {
  const symbols = symbolsOf(config.display && config.display.trails && config.display.trails.tracks && config.display.trails.tracks.symbols);
  const out = new Map();
  if (!symbols) return out;
  const post = tradingPost(state);
  for (const { cells } of roads) {
    const path = [post, ...cells];
    for (let i = 1; i < path.length; i += 1) {
      const at = path[i];
      const links = [path[i - 1], path[i + 1]].filter(Boolean);
      const up = links.some((p) => p.x === at.x && p.y === at.y - 1) || (i === path.length - 1 && at.y === 0);
      const down = links.some((p) => p.x === at.x && p.y === at.y + 1);
      const left = links.some((p) => p.x === at.x - 1 && p.y === at.y);
      const right = links.some((p) => p.x === at.x + 1 && p.y === at.y);
      out.set(`${at.x},${at.y}`, lineGlyph(symbols, up, down, left, right));
    }
  }
  return out;
}

// The caravans on the map: [{ x, y, part: 'carrier' | 'animal' | 'cart' }].
function caravansView(state, config) {
  if (!active(state, config)) return [];
  const post = tradingPost(state);
  const out = [];
  for (const caravan of state.trade.caravans.active) {
    if (caravan.kind !== 'caravan') continue;
    const index = roadIndex(caravan);
    if (index < 0) continue;
    const town = state.trade.towns.find((entry) => entry.id === caravan.townId);
    if (!town) continue;
    const road = tradeRoad(state, config, post, town.side);
    if (!road.length) continue;
    const size = Math.min(COLUMN, caravan.memberIds.length + num(caravan.animals));
    const behind = caravan.phase === 'out' ? -1 : 1;
    for (let k = 0; k < size; k += 1) {
      const cell = road[Math.min(road.length - 1, index + k * behind)];
      if (!cell || (index + k * behind) < 0) continue;
      const part = k % 2 === 0 ? 'carrier' : (town.way === 'road' ? 'cart' : 'animal');
      out.push({ x: cell.x, y: cell.y, part });
    }
  }
  return out;
}

// The trading ships: [{ x, y, out }] (out: under sail).
function shipsView(state, config) {
  if (!active(state, config)) return [];
  const caravans = state.trade.caravans;
  if (!caravans.ships.length || !state.terrain) return [];
  const jetty = shipJetty(state);
  if (!jetty) return [];
  const { types, width, height } = state.terrain;
  const depth = seaDepths(types, seaSettingsOf(config));
  const lane = seaLane(types, depth, width, height, jetty, 2, 80, true);
  if (!lane.length) return [];
  const out = [];
  caravans.ships.forEach((ship, index) => {
    const voyage = caravans.active.find((entry) => entry.shipId === ship.id);
    if (!voyage) {
      const cell = lane[Math.min(index, lane.length - 1)];
      out.push({ x: cell.x, y: cell.y, out: false });
      return;
    }
    const map = Math.max(1, num(voyage.mapTicks, 20));
    let step = -1;
    if (voyage.phase === 'out' && voyage.elapsed < map) step = voyage.elapsed;
    else if (voyage.phase === 'back' && voyage.phaseTicks <= map) step = voyage.phaseTicks - 1;
    if (step < 0) return;
    const cell = lane[Math.min(lane.length - 1, Math.floor((step / map) * lane.length))];
    out.push({ x: cell.x, y: cell.y, out: true });
  });
  return out;
}

// The signposts on the frame: [{ side, x (the column a north or south road or the ship's jetty stands at, else null),
// town, closed }].
function tradeSignposts(state, config) {
  if (!active(state, config)) return [];
  const post = tradingPost(state);
  const sea = seaSide(state);
  return state.trade.towns.map((town) => {
    const road = town.way === 'sea' ? [] : tradeRoad(state, config, post, town.side);
    const last = town.way === 'sea' ? shipJetty(state) : road[road.length - 1];
    const side = town.way === 'sea' ? sea || town.side : town.side;
    return { side, x: last && (side === 'north' || side === 'south') ? last.x : null, town, closed: isTownClosed(config, state, town) };
  });
}

// Whether a world cell is sea (for the ship's lane), exported for the contracts.
function isSeaCell(state, x, y) {
  const row = state && state.terrain && state.terrain.types[y];
  return Boolean(row && row[x] === SEA);
}

module.exports = { caravansView, isSeaCell, shipsView, tradeRoadGlyphs, tradeRoadsView, tradeSignposts };
