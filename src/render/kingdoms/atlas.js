'use strict';

const { t } = require('../../i18n');
const { clamp, padRight } = require('../../utils');
const { updateSeason } = require('../../simulation/season');
const { localFrame } = require('./local_frame');
const { buildGridBase } = require('../map/grid');
const { getColorConfig, applyColor, dimCell } = require('../colors');
const { dashboardRect, framedView, mapCells, worldViewKeys } = require('./view_frame');
const { holdBadge, holdOutline } = require('./hold_marks');
const { drawKingdomPanel, openPanel, panelKeys, speedLabel } = require('./trade');
const { drawBanners, drawEnvoy } = require('./realm_view');
const { paintCell } = require('./panel_kit');
const { routeStatus } = require('../../modes/kingdoms/market');
const { holdPopulation, holdTick, isHoldActive } = require('../../modes/kingdoms/hold');
const { resolveDayNight, nightTerrainCell } = require('../map/day_night');
const { resolveWeatherEffects, particlePositions, weatherParticleCell } = require('../map/weather_effects');
const { resolveWeatherAtmosphere, weatherSnowDrop, groundCell, cloudAt, atNight } = require('../map/weather_atmosphere');
const { TRANSPARENT_CELL } = require('../ansi_cells');
const { createScreen } = require('../screen');

const atlasCache = new WeakMap();
// Rows kept between the dashboard and the village it would otherwise crowd.
const DASHBOARD_CLEARANCE = 3;

// The tick the atlas is drawn at for a world tick: the start of its step of the season (a fortieth of a
// season), so the seasonal palette follows the colonies without redrawing the whole atlas every tick. Pure.
function atlasSeasonTick(config, tick) {
  const at = Math.max(1, Math.floor(Number(tick) || 1));
  const duration = Math.max(1, Number(config.seasons?.durationTicks || 200));
  const step = Math.max(1, Math.round(duration / 40));
  return at - (((at - 1) % duration) % step);
}

// The atlas terrain drawn still in the game's glyphs and the seasonal palette of `tick` (tick 1 before a world
// runs) with its ruin cells (`ruins`), cached per atlas and look for the latest season step drawn. The overview keeps
// the classic look; a hold's local view draws the world around the colony in the colony's own look (`cartography`
// true: the map's cartography when the player's options have it, E282), so no seam shows at the colony's border.
function atlasLayers(atlas, config, colors, tick = 1, snowDrop = 0, cartography = false) {
  const seasonTick = atlasSeasonTick(config, tick);
  const looks = atlasCache.get(atlas.terrain) || {};
  const look = cartography ? 'cartography' : 'classic';
  const cached = looks[look];
  if (cached?.config === config && cached.colors === colors.enabled && cached.tick === seasonTick
    && cached.snowDrop === snowDrop) return cached;
  const state = { terrain: atlas.terrain, tick: seasonTick, roads: null };
  updateSeason(state, config);
  const runtime = { gridWidth: atlas.width, gridHeight: atlas.height, mapInset: null };
  // The snow line brought down by the colony's cold weather (weather_atmosphere.js), as on the colony's own map.
  const ruins = new Set();
  const grid = buildGridBase(state, config, runtime, colors, '.', { ruinLayer: ruins, snowDrop,
    ...(cartography ? {} : { cartography: false }) });
  const layers = { config, colors: colors.enabled, tick: seasonTick, snowDrop, grid, ruins };
  atlasCache.set(atlas.terrain, { ...looks, [look]: layers });
  return layers;
}

function atlasGrid(atlas, config, colors, tick = 1) {
  return atlasLayers(atlas, config, colors, tick).grid;
}

// One cell of the world around a colony in this frame, the way the colony's own map draws its terrain: weather
// particles falling (open terrain only), the weather's dried grass, darkened at the colony's hour, then the
// weather's clouds; the weather is sampled in the colony's own map positions (`origin`,
// the colony's corner in the atlas), so clouds and dry patches run on across the border.
function surroundingCell(layers, atlas, x, y, frameLook, colors) {
  const { particles, particle, night, atmosphere, clouds, origin } = frameLook;
  const index = y * atlas.width + x;
  if (particles && particles.has(index)) return nightTerrainCell(particle, night, 'particle');
  const cell = layers.grid[y][x];
  if (!atmosphere) return nightTerrainCell(cell, night);
  const terrain = (atlas.terrain.types[y] && atlas.terrain.types[y][x]) || '';
  // Ruins and the belts' snowfield are left as they are, as on the colony's map.
  const snowCode = colors.map && colors.map.terrain_snow;
  const open = !layers.ruins.has(index) && !(snowCode && cell.startsWith(snowCode));
  const ground = open ? groundCell(cell, terrain, atmosphere, x - origin.x, y - origin.y) : cell;
  const dark = nightTerrainCell(ground, night);
  return cloudAt(dark, clouds, x - origin.x, y - origin.y);
}

function resizeHint(config, width, height) {
  return Array.from({ length: height }, (_, row) => padRight(row ? '' : t(config, 'menu.resize'), width)).join('\n');
}

// Cells a shipment travels, from its sender's site to its receiver's, across every route of its path.
function shipmentCells(world, shipment) {
  const cells = [];
  let at = shipment.senderId;
  for (const routeId of shipment.path) {
    const route = world.market.routes.find(({ id }) => id === routeId);
    if (!route) break;
    const forward = route.endpoints[0] === at;
    const leg = forward ? route.path : route.path.slice().reverse();
    cells.push(...(cells.length ? leg.slice(1) : leg));
    at = forward ? route.endpoints[1] : route.endpoints[0];
  }
  return cells;
}

// A hold's number on the map: a badge on its colour when selected, the digit in its colour otherwise.
function holdMark(index, selected, colors) {
  const text = String(index + 1);
  if (!colors.enabled) return text;
  if (!selected) return applyColor(text, `hold_${index + 1}`, colors);
  return `${colors.map.hold_badge_text || ''}${colors.map[`hold_${index + 1}_background`] || ''}${text}${colors.reset}`;
}

// Draw a geographically reduced view of a running world as rows of cells, preserving the game's terrain glyphs
// and palette, with the routes and the caravans on them and every hold in its colour: with `boxes`, its
// footprint outlined (double lines for the selected hold, muted once extinct) and its numbered badge with its
// name, as on the site picker; otherwise its number alone. A realm world's neighbours are drawn as banners
// (realm_view.js, with the population samples of `history`) and only the realm is boxed. With `labels` false the
// badges, marks and banners are left out (the desktop window draws them on its interface, `drawHoldLabels`).
function overview(atlas, config, colors, width, height, locations, world, selected = -1, boxes = false, history = null,
  labels = true) {
  const grid = atlasGrid(atlas, config, colors, world ? world.tick : 1);
  const screenX = (x) => clamp(Math.floor(x * width / atlas.width), 0, width - 1);
  const screenY = (y) => clamp(Math.floor(y * height / atlas.height), 0, height - 1);
  const marker = (point) => screenY(point.y) * width + screenX(point.x);
  const routeCells = new Set();
  const blockedCells = new Set();
  const wagons = new Set();
  if (world?.market) {
    const { routes, transit } = world.market;
    for (const route of routes) {
      // Blockaded and contested routes are drawn as closed.
      const cells = ['blocked', 'contested'].includes(routeStatus(world, route)) ? blockedCells : routeCells;
      for (const point of route.path) cells.add(marker(point));
    }
    for (const shipment of transit) {
      const cells = shipmentCells(world, shipment);
      if (!cells.length) continue;
      const progress = (world.tick - shipment.departureTick) / (shipment.arrivalTick - shipment.departureTick);
      const step = Math.round(clamp(progress, 0, 1) * (cells.length - 1));
      wagons.add(marker(cells[step]));
      wagons.add(marker(cells[cells.length - 1 - step]));
    }
  }
  const cells = Array.from({ length: height }, (_, y) => {
    const row = grid[Math.floor((y + 0.5) * atlas.height / height)];
    return Array.from({ length: width }, (_, x) => {
      const key = y * width + x;
      if (blockedCells.has(key)) return applyColor('×', 'alert_warning', colors);
      if (routeCells.has(key)) return applyColor('·', 'menu_heading', colors);
      return row[Math.floor((x + 0.5) * atlas.width / width)];
    });
  });
  const kingdoms = world ? world.kingdoms : [];
  const realm = Boolean(world?.realm);
  if (boxes) {
    kingdoms.forEach((kingdom, index) => {
      const { bounds } = kingdom;
      if (!bounds || (realm && index > 0)) return;
      const rect = { left: screenX(bounds.x), right: screenX(bounds.x + bounds.width - 1),
        top: screenY(bounds.y), bottom: screenY(bounds.y + bounds.height - 1) };
      holdOutline(cells, rect, isHoldActive(kingdom) ? `hold_${index + 1}` : 'menu_muted', colors, index === selected);
    });
  }
  for (const key of wagons) cells[Math.floor(key / width)][key % width] = applyColor('◆', 'menu_heading', colors);
  if (!labels) return cells;
  locations.forEach((site, index) => {
    const [x, y] = [screenX(site.x), screenY(site.y)];
    if (realm && index > 0 && boxes) return;
    if (boxes) holdBadge(cells, x, y, index, colors, kingdoms[index] ? kingdoms[index].name : '');
    else cells[y][x] = holdMark(index, index === selected, colors);
  });
  if (realm && boxes) {
    drawBanners(cells, world, config, (char, key, bg) => paintCell(colors, char, key, bg), screenX, screenY, selected, history);
  }
  return cells;
}

// The holds' badges (or marks) and a realm's banners drawn on the window's interface over the overview (`cells`, the
// map area's cells), where the camera shows each site: `camera` the atlas rectangle it shows ({ x, y, width, height },
// the whole atlas before the window has told it), a site out of view left out, so they keep the interface's size at
// every zoom. Returns the places a press goes to, in the map area's cells: a hold's label sends the keys that select
// it (Tab in a realm world, the down arrow otherwise), the selected one's Enter, as a press on the map would.
function drawHoldLabels(cells, atlas, config, colors, world, view, camera) {
  const height = cells.length;
  const width = height ? cells[0].length : 0;
  const shown = camera && camera.width > 0 && camera.height > 0 ? camera : { x: 0, y: 0, width: atlas.width, height: atlas.height };
  const axis = (value, start, span, size) => {
    const at = Math.floor((value + 0.5 - start) * size / span);
    return at >= 0 && at < size ? at : null;
  };
  const screenX = (x) => axis(x, shown.x, shown.width, width);
  const screenY = (y) => axis(y, shown.y, shown.height, height);
  const kingdoms = world.kingdoms;
  const count = kingdoms.length;
  const realm = Boolean(world.realm);
  const boxes = view.boxes !== false;
  const keysTo = (index) => (index === view.selected ? '\r'
    : (realm ? '\t' : '\x1b[B').repeat((index - view.selected + count) % count));
  const hits = [];
  world.plan.sites.forEach((site, index) => {
    const x = screenX(site.location.x);
    const y = screenY(site.location.y);
    if (x === null || y === null || (realm && index > 0 && boxes)) return;
    if (boxes) {
      const name = kingdoms[index] ? kingdoms[index].name : '';
      holdBadge(cells, x, y, index, colors, name);
      const start = Math.max(0, Math.min(width - 3, x - 1));
      const span = start + 3 + name.length + 1 <= width ? 3 + name.length + 1 : 3;
      hits.push({ x: start, y, width: span, height: 1, input: keysTo(index) });
    } else {
      cells[y][x] = holdMark(index, index === view.selected, colors);
      hits.push({ x, y, width: 1, height: 1, input: keysTo(index) });
    }
  });
  if (realm && boxes) {
    const placed = drawBanners(cells, world, config, (char, key, bg) => paintCell(colors, char, key, bg), screenX, screenY,
      view.selected, view.history);
    for (const banner of placed) hits.push({ x: banner.x, y: banner.y, width: banner.width, height: banner.height, input: keysTo(banner.index) });
  }
  return hits;
}

function cameraAxis(size, available, focus) {
  const span = Math.min(size, available);
  const start = clamp(focus - Math.floor(span / 2), 0, size - span);
  return Array.from({ length: available }, (_, index) => start + Math.floor(index * span / available));
}

// Draw the colony at native scale as rows of cells and surround its simulation rectangle with the same world,
// in the colony's season and at its hour: the surroundings take the colony's seasonal palette and darken with
// its night.
function colonyView(atlas, site, frame, config, colors, width, height, view, nowMs) {
  const { bounds } = site;
  // When the centre of the map lies under the dashboard or close to it, the village is shown in the middle of
  // the rows below it.
  const rect = dashboardRect(frame.dashboard, config, width, height);
  const centre = { x: Math.floor(width / 2), y: Math.floor(height / 2) };
  const covered = rect && centre.x >= rect.left - DASHBOARD_CLEARANCE * 2
    && centre.y < rect.top + rect.height + DASHBOARD_CLEARANCE;
  const shift = covered ? rect.top + rect.height + Math.floor((height - rect.top - rect.height) / 2) - centre.y : 0;
  const columns = cameraAxis(atlas.width, width, bounds.x + frame.village.x);
  const rows = cameraAxis(atlas.height, height, bounds.y + frame.village.y - shift);
  const tick = holdTick(site);
  const animated = colors.enabled !== false;
  const atmosphere = animated && frame.weatherState
    ? resolveWeatherAtmosphere(config, { weather: frame.weatherState }, nowMs, view.time)
    : null;
  const layers = atlasLayers(atlas, config, colors, tick, weatherSnowDrop(atmosphere), true);
  const weather = animated ? resolveWeatherEffects(config, { weather: { type: frame.weather } }, nowMs, view.time) : null;
  const frameLook = {
    night: animated ? resolveDayNight(config, { tick }, { animationMs: nowMs, timeControls: view.time }) : null,
    particles: weather
      ? new Set(particlePositions(weather, atlas.width, atlas.height).map(([x, y]) => y * atlas.width + x))
      : null,
    particle: weather ? weatherParticleCell(weather) : null,
    origin: { x: bounds.x, y: bounds.y },
  };
  frameLook.atmosphere = atmosphere;
  frameLook.clouds = atNight(atmosphere, frameLook.night ? frameLook.night.darkness : 0);
  const around = (y, x) => surroundingCell(layers, atlas, x, y, frameLook, colors);
  const local = frame.text.split('\n').slice(0, bounds.height).map(mapCells);
  const cells = rows.map((y, row) => columns.map((x, col) => {
    // At sizes larger than the source atlas, expand the surroundings without cloning live actors.
    if (x < bounds.x || x >= bounds.x + bounds.width || y === rows[row - 1] || x === columns[col - 1]) return around(y, x);
    const value = local[y - bounds.y]?.[x - bounds.x];
    return value ? value + (colors.enabled ? colors.reset : '') : around(y, x);
  }));
  // The village's cell in the view, for a camera that keeps it in sight (DESKTOP.md step 8).
  cells.village = { x: Math.max(0, columns.indexOf(bounds.x + frame.village.x)), y: Math.max(0, rows.indexOf(bounds.y + frame.village.y)) };
  return cells;
}

// A realm world's envoy (2A) over the map, dimmed as under a panel; true when one was drawn.
function envoyOver(cells, world, view, config, colors) {
  if (!view.envoy || !world.realm) return false;
  const dim = Number(config.startup?.menu?.background_dim ?? 0.5);
  for (const row of cells) row.forEach((cell, x) => { row[x] = dimCell(cell, dim); });
  return drawEnvoy(cells, world, config, (char, key, bg) => paintCell(colors, char, key, bg), view.envoy);
}

// The envoy's keys: accept, refuse, leave it to the council.
function envoyKeys(config) {
  const tr = (id) => t(config, `menu.kingdoms.realm.${id}`);
  return [['A', tr('key_accept')], ['R', tr('key_refuse')], ['D', tr('key_council')]]; // Esc answers as D does.
}

// The view's facts in the top border, shared by the frame and its layers.
function atlasFacts(world, view, config) {
  const selected = world.kingdoms[view.selected];
  const tr = (key, params) => t(config, `menu.kingdoms.${key}`, params);
  const active = world.kingdoms.filter(isHoldActive).length;
  const paused = Boolean(view.time && view.time.paused);
  const facts = [tr('clock', { tick: world.tick }), paused && !view.ended ? '' : speedLabel(config, view.time, view.ended)];
  if (!view.local) facts.push(`${view.selected + 1} ${selected.name} · ${tr('population', { count: holdPopulation(selected) })}`);
  if (world.kingdoms.length > 2) facts.push(tr('holds_active', { active, total: world.kingdoms.length }));
  if (!view.local && world.market && !openPanel(world, view)) facts.push(tr('trade.map_key'));
  return facts;
}

// The World map views in two layers for the desktop window (DESKTOP.md step 8): the map under the window's camera
// and the frame, dashboard, panels and keys over it at the interface's own size (`width` x `height`), transparent
// where the map shows. The overview's map is the whole atlas at its own cells (the camera zooms into it); a hold's
// local view is the colony at native scale with the world around it, `worldSize` cells ({ width, height }).
// Returns { ui, map, origin, area, focus, hits } for a layered host, or null on a screen too small for the frame.
function renderAtlasLayers(world, view, config, width, height, nowMs, worldSize) {
  if (width < 32 || height < 7) return null;
  const colors = getColorConfig(config);
  const selected = world.kingdoms[view.selected];
  const { atlas } = world.plan;
  const tr = (key, params) => t(config, `menu.kingdoms.${key}`, params);
  const paused = Boolean(view.time && view.time.paused);
  const facts = atlasFacts(world, view, config);
  const mapWidth = width - 2;
  const mapHeight = height - 2;
  const cells = Array.from({ length: mapHeight }, () => new Array(mapWidth).fill(TRANSPARENT_CELL));
  const locations = world.plan.sites.map((site) => site.location);
  const panel = openPanel(world, view);
  const frame = view.local && !panel ? view.frame || localFrame(selected.session, view.time, nowMs, selected.name, view.holdPanel) : null;
  let map;
  let focus;
  if (frame) {
    map = colonyView(atlas, selected, frame, config, colors, Math.max(8, worldSize.width), Math.max(4, worldSize.height), view, nowMs);
    focus = { id: `hold-${view.selected}`, x: map.village.x, y: map.village.y };
  } else {
    map = overview(atlas, config, colors, atlas.width, atlas.height, locations, world, view.selected, view.boxes !== false, view.history,
      false);
    const site = locations[view.selected] || { x: Math.floor(atlas.width / 2), y: Math.floor(atlas.height / 2) };
    focus = { id: `world-${view.selected}`, x: site.x, y: site.y };
  }
  const out = {};
  let labelHits = [];
  if (panel) {
    drawKingdomPanel(cells, world, view, config, colors);
    const envoy = drawEnvoy(cells, world, config, (char, key, bg) => paintCell(colors, char, key, bg), view.envoy);
    framedView(cells, { title: tr('atlas'), facts, dashboard: null,
      keys: envoy ? envoyKeys(config) : panelKeys(config, panel, paused, view), paused,
      notice: view.message }, config, colors, width, height, out);
  } else {
    // The overview's labels on the interface, so they keep its size at every zoom; under an envoy's card.
    const labels = frame ? [] : drawHoldLabels(cells, atlas, config, colors, world, view, view.camera || null);
    const envoy = drawEnvoy(cells, world, config, (char, key, bg) => paintCell(colors, char, key, bg), view.envoy);
    if (!envoy) labelHits = labels.map((hit) => ({ ...hit, x: hit.x + 1, y: hit.y + 1 }));
    framedView(cells, {
      title: frame ? tr('atlas_local', { name: selected.name }) : tr('atlas'),
      facts,
      dashboard: frame && !envoy ? frame.dashboard : null,
      panel: frame && !envoy ? frame.panel || null : null,
      keys: envoy ? envoyKeys(config) : worldViewKeys(config, { local: Boolean(frame), paused, report: true,
        market: Boolean(world.market), saving: view.saving, council: Boolean(world.realm) }),
      paused,
      notice: view.message,
      legend: envoy ? null : view.legend || null,
    }, config, colors, width, height, out);
  }
  return { ui: createScreen(width, out.lines), map, origin: { x: 1, y: 1 }, area: { width: mapWidth, height: mapHeight },
    focus, hits: [...(out.hits || []), ...labelHits], cursor: null };
}

// The World map views in the Classic map frame: the hold's local view with its dashboard, or the overview. With
// `out` ({}), `out.lines` and `out.hits` are left as `framedView` gives them (DESKTOP.md step 8).
function renderAtlasFrame(world, view, config, width, height, nowMs, out = null) {
  if (width < 32 || height < 7) return resizeHint(config, width, height);
  const colors = getColorConfig(config);
  const selected = world.kingdoms[view.selected];
  const { atlas } = world.plan;
  const tr = (key, params) => t(config, `menu.kingdoms.${key}`, params);
  const active = world.kingdoms.filter(isHoldActive).length;
  const paused = Boolean(view.time && view.time.paused);
  // While paused the PAUSED badge of the key bar says so; the border keeps its room for the holds.
  const facts = [tr('clock', { tick: world.tick }), paused && !view.ended ? '' : speedLabel(config, view.time, view.ended)];
  if (!view.local) facts.push(`${view.selected + 1} ${selected.name} · ${tr('population', { count: holdPopulation(selected) })}`);
  if (world.kingdoms.length > 2) facts.push(tr('holds_active', { active, total: world.kingdoms.length }));
  if (!view.local && world.market && !openPanel(world, view)) facts.push(tr('trade.map_key'));
  const mapWidth = width - 2;
  const mapHeight = height - 2;
  // The market (M) and the world report (R) open over the dimmed World map, their keys in the bottom border.
  const panel = openPanel(world, view);
  if (panel) {
    const cells = overview(atlas, config, colors, mapWidth, mapHeight, world.plan.sites.map((site) => site.location), world,
      view.selected, view.boxes !== false, view.history);
    drawKingdomPanel(cells, world, view, config, colors);
    const envoy = envoyOver(cells, world, view, config, colors);
    return framedView(cells, { title: tr('atlas'), facts, dashboard: null,
      keys: envoy ? envoyKeys(config) : panelKeys(config, panel, paused, view), paused,
      notice: view.message }, config, colors, width, height, out);
  }
  // A pooled world passes the frame its worker drew; a serial world draws the live colony here.
  const frame = view.local ? view.frame || localFrame(selected.session, view.time, nowMs, selected.name, view.holdPanel) : null;
  const cells = view.local ? colonyView(atlas, selected, frame, config, colors, mapWidth, mapHeight, view, nowMs)
    : overview(atlas, config, colors, mapWidth, mapHeight, world.plan.sites.map((site) => site.location), world,
      view.selected, view.boxes !== false, view.history);
  const envoy = envoyOver(cells, world, view, config, colors);
  return framedView(cells, {
    title: view.local ? tr('atlas_local', { name: selected.name }) : tr('atlas'),
    facts,
    dashboard: frame && !envoy ? frame.dashboard : null,
    panel: frame && !envoy ? frame.panel || null : null,
    keys: envoy ? envoyKeys(config) : worldViewKeys(config, { local: view.local, paused, report: true,
      market: Boolean(world.market), saving: view.saving, council: Boolean(world.realm) }),
    paused,
    notice: view.message,
    legend: envoy ? null : view.legend || null,
  }, config, colors, width, height, out);
}

module.exports = { atlasGrid, renderAtlasFrame, renderAtlasLayers };
