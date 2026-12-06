'use strict';

const { getColorConfig, applyColor } = require('../colors');
const { clamp, padRight, sliceVisible } = require('../../utils');
const { t } = require('../../i18n');
const { renderAtlasFrame } = require('./atlas');
const { speedLabel } = require('./trade');
const { localFrame } = require('./local_frame');
const { framedView, linesToCells, worldViewKeys } = require('./view_frame');
const { holdPopulation, holdTick } = require('../../modes/kingdoms/hold');

// The colony's frame cut to the body, centred on its village.
function renderLocalMap(frame, width, height) {
  const { village, gridWidth, gridHeight } = frame;
  const left = clamp(village.x - Math.floor(width / 2), 0, Math.max(0, gridWidth - width));
  const top = clamp(village.y - Math.floor(height / 2), 0, Math.max(0, gridHeight - height));
  const lines = frame.text.trimEnd().split('\n');
  return lines.slice(top, Math.min(top + height, gridHeight))
    .map((line) => line.slice(sliceVisible(line, left).length));
}

// The Duel's views in the Classic map frame: the regional list of both holds, or one hold's own map with its
// dashboard; the World map has its own views (renderAtlasFrame).
function renderKingdomsFrame(world, view, config, width, height, nowMs) {
  if (world.plan.atlas) return renderAtlasFrame(world, view, config, width, height, nowMs);
  if (width < 32 || height < 9) {
    return Array.from({ length: height }, (_, row) => padRight(row ? '' : t(config, 'menu.resize'), width)).join('\n');
  }
  const colors = getColorConfig(config);
  const tr = (key, params) => t(config, `menu.kingdoms.${key}`, params);
  const selected = world.kingdoms[view.selected];
  const mapWidth = width - 2;
  const mapHeight = height - 2;
  // A pooled world passes the frame its worker drew; a serial world draws the live colony here.
  const frame = view.local ? view.frame || localFrame(selected.session, view.time, nowMs, selected.name, view.holdPanel) : null;
  const lines = frame ? renderLocalMap(frame, mapWidth, mapHeight) : [
    '',
    ` ${world.kingdoms.map(({ name }) => `■ ${name}`).join('       ')}`,
    '',
    ...world.kingdoms.map((kingdom, index) => {
      const { name } = kingdom;
      const population = holdPopulation(kingdom);
      const summary = `${name} · ${population ? tr('population', { count: population }) : tr('extinct')}`
        + ` · ${tr('local_tick', { tick: holdTick(kingdom) })}`;
      return view.selected === index ? ` ${applyColor(`> ${summary}`, 'menu_selected', colors)}` : `   ${summary}`;
    }),
  ];
  const paused = Boolean(view.time && view.time.paused);
  return framedView(linesToCells(lines, mapWidth, mapHeight), {
    title: view.local ? selected.name : tr('regional'),
    // While paused the PAUSED badge of the key bar says so.
    facts: [tr('clock', { tick: world.tick }), paused && !view.ended ? '' : speedLabel(config, view.time, view.ended)],
    dashboard: frame ? frame.dashboard : null,
    panel: frame ? frame.panel || null : null,
    keys: worldViewKeys(config, { atlas: false, local: view.local, paused }),
    paused,
    notice: view.message,
    legend: view.legend || null,
  }, config, colors, width, height);
}

module.exports = { renderKingdomsFrame };
