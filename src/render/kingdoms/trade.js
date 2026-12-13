'use strict';

// The World map's panels: the market (M) and the world report (R), drawn over the dimmed overview inside the
// Classic map frame, their keys in its bottom border; and the speed label the views share.

const { t } = require('../../i18n');
const { buildMarketPanel } = require('./market_panel');
const { buildWorldReport, reportColumns } = require('./world_report');
const { bodyHeight, drawPanel, panelRect } = require('./panel_kit');
const { buildCouncilPanel } = require('./realm_view');

function speedLabel(config, time, ended) {
  if (ended) return t(config, 'menu.kingdoms.ended');
  if (time.paused) return t(config, 'menu.kingdoms.paused');
  // The sustained world ticks per second the loop measured, next to the chosen speed.
  if (!Number.isFinite(time.rate)) return time.effectiveLabel;
  const rate = time.rate < 10 ? time.rate.toFixed(1) : String(Math.round(time.rate));
  return t(config, 'menu.kingdoms.rate', { label: time.effectiveLabel, rate });
}

// The panel open in this view: 'council' (a realm world's council hall), 'market', 'report' or null.
function openPanel(world, view) {
  if (world.realm && world.market?.diplomacy && view.councilOpen) return 'council';
  if (world.market && view.marketOpen) return 'market';
  return view.reportOpen && world.plan.atlas ? 'report' : null;
}

// Width of a panel's body rows on a map of this size (room kept for the scrollbar).
function panelBodyWidth(mapWidth, mapHeight) {
  return Math.max(10, panelRect(mapWidth, mapHeight).width - 6);
}

// The open panel's description (title, tabs, header, body, scroll) on a map of this size.
function kingdomPanel(world, view, config, mapWidth, mapHeight) {
  const kind = openPanel(world, view);
  const width = panelBodyWidth(mapWidth, mapHeight);
  if (kind === 'council') return buildCouncilPanel(world, config, width, view, mapHeight);
  if (kind === 'market') return buildMarketPanel(world, config, width, view.marketTab, view.panelScroll);
  if (kind === 'report') return buildWorldReport(world, config, view, width, panelRect(mapWidth, mapHeight).height);
  return null;
}

// How far the open panel's body scrolls on a map of this size (0 when it fits).
function panelScrollLimit(world, view, config, mapWidth, mapHeight) {
  const panel = kingdomPanel(world, view, config, mapWidth, mapHeight);
  if (!panel) return 0;
  return Math.max(0, panel.body.length - bodyHeight(panelRect(mapWidth, mapHeight).height, panel));
}

// Cards per row of the world report on a map of this size.
function reportGridColumns(mapWidth, mapHeight) {
  return reportColumns(panelBodyWidth(mapWidth, mapHeight));
}

// Draw the open panel over the map cells.
function drawKingdomPanel(cells, world, view, config, colors) {
  const panel = cells.length ? kingdomPanel(world, view, config, cells[0].length, cells.length) : null;
  if (panel) drawPanel(cells, panel, colors, config);
  return panel;
}

// The keys of an open panel, most useful first (the closing key before the time controls), for the key bar.
function panelKeys(config, kind, paused, view = {}) {
  const hud = (id) => t(config, `hud.keys.${id}`);
  if (kind === 'council') return councilKeys(config, paused, view.council || {});
  const keys = kind === 'market'
    ? [['←→', hud('pages')], ['↑↓', hud('scroll')]]
    : [['←→↑↓', hud('select')], ['Enter', t(config, 'menu.kingdoms.key_visit')]];
  keys.push([kind === 'market' ? 'm' : 'r', hud('close')], ['Space', hud(paused ? 'resume' : 'pause')]);
  if (paused) keys.push(['.', hud('step')]);
  keys.push(['[ ]', hud('speed')]);
  return keys;
}

// The council hall's keys: by tab, and on a neighbour's page.
function councilKeys(config, paused, council) {
  const hud = (id) => t(config, `hud.keys.${id}`);
  const tr = (id) => t(config, `menu.kingdoms.realm.${id}`);
  const tab = council.tab || 0;
  let keys;
  if (tab === 1 && Number.isInteger(council.page)) {
    keys = [['←→', tr('key_other')], ['t', tr('key_trade')], ['p', tr('key_pact')], ['Esc', hud('back')]];
  } else if (tab === 1) keys = [['←→↑↓', hud('select')], ['Enter', tr('key_page')], ['Tab', hud('pages')], ['c', hud('close')]];
  else if (tab === 0) keys = [['↑↓', hud('select')], ['Enter', tr('key_move')], ['Tab', hud('pages')], ['c', hud('close')]];
  else keys = [['Tab', hud('pages')], ['c', hud('close')]];
  keys.push(['Space', hud(paused ? 'resume' : 'pause')]);
  if (paused) keys.push(['.', hud('step')]);
  keys.push(['[ ]', hud('speed')]);
  return keys;
}

module.exports = {
  drawKingdomPanel, kingdomPanel, openPanel, panelKeys, panelScrollLimit, reportGridColumns, speedLabel,
};
