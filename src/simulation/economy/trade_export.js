'use strict';

// Work for export (`trade.export`, TRADE.md 5.7, the Merchants' stage 3; with money on): the work plan's last tier.
// Once everything else has its hands, up to `maxShare` of the idle able adults gather the export goods (`goods`,
// gathered like any material) up to `targetRatio` times their stock target, each only while some open town pays at
// least `minPremium` times its home price for it, so the surplus the council sells is made by hands that stood idle;
// with `raidSeasons` false, never in the surface raids' seasons (E283).
// Pure: reads the state, draws nothing.

const { homePrice, getStockpileTarget, openTowns, reputationOf } = require('./coin_trade');
const { moneySettings, quote } = require('./towns');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

function exportSettings(config) {
  return (config && config.trade && config.trade.export) || {};
}

function exportOn(config) {
  return moneySettings(config).enabled === true && exportSettings(config).enabled === true;
}

// The export goods worth gathering now, as the work plan's shortages ({ resource, score }), the most missing first.
function exportShortages(state, config) {
  if (!exportOn(config) || !state.trade) return [];
  const settings = exportSettings(config);
  // Not in the raid seasons (E283): the export's gatherers worked far from the houses when the beasts came.
  if (settings.raidSeasons === false && inRaidSeason(state, config)) return [];
  const towns = openTowns(state, config);
  if (!towns.length) return [];
  const out = [];
  for (const good of settings.goods || []) {
    const target = getStockpileTarget(state, config, good) * Math.max(1, num(settings.targetRatio, 3));
    const stock = num(state.stockpile[good]);
    if (!(target > stock)) continue;
    const best = Math.max(...towns.map((town) => quote(config, town, good, 1, 'sell', reputationOf(state, town))));
    if (best < homePrice(state, config, good) * Math.max(0, num(settings.minPremium, 1.2))) continue;
    out.push({ resource: good, score: (target - stock) / target });
  }
  return out.sort((a, b) => b.score - a.score);
}

// The surface raids can come this season (`raids.seasonNames`).
function inRaidSeason(state, config) {
  const raids = (config && config.raids) || {};
  const season = state.season && state.season.name;
  return raids.enabled !== false && Array.isArray(raids.seasonNames) && raids.seasonNames.includes(season);
}

// How many idle hands the export tier may take.
function exportHands(config, idle) {
  return Math.floor(Math.max(0, Math.min(1, num(exportSettings(config).maxShare, 0.3))) * idle);
}

module.exports = { exportHands, exportOn, exportShortages };
