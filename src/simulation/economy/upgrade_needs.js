'use strict';

// The materials the colony's next upgrades take, pure and RNG-free: the structure upgrade formulas shared by the work
// plan's upgrade jobs (`jobs.js`) and the council's trade (`coin_trade.js`, `trade_spending.js`, the Merchants' fix
// round E283), and `nextUpgradeNeeds`, the most of each good the next upgrade of any upgradable structure or of the
// tools takes: what the council keeps before it sells a unit and buys when the stores lack it.

// The structure types the work plan raises (`assignStructureUpgradeJob`).
const UPGRADE_TYPES = new Set(['mine', 'sawmill', 'brewery', 'armory', 'mithril_forge']);

// Resolve a structure level config entry for upgrades.
function getStructureLevelConfig(structConfig, level) {
  if (!structConfig || !structConfig.levels) {
    return null;
  }
  const levels = structConfig.levels;
  return levels[level] || levels[String(level)] || null;
}

// Scale a base cost by `scale` per level above the first, each amount rounded up.
function scaledCost(baseCost, scaleValue, currentLevel) {
  const scale = Math.max(1, Number(scaleValue || 1));
  const factor = Math.pow(scale, Math.max(0, currentLevel - 1));
  const cost = {};
  for (const [resource, amount] of Object.entries(baseCost || {})) {
    const scaled = Math.max(0, Number(amount || 0) * factor);
    if (scaled > 0) {
      cost[resource] = Math.ceil(scaled);
    }
  }
  return cost;
}

// Compute upgrade costs for a structure level.
function getStructureUpgradeCost(structConfig, levelConfig, currentLevel) {
  if (levelConfig && levelConfig.upgradeCost) {
    return levelConfig.upgradeCost;
  }
  return scaledCost(structConfig.upgradeBaseCost, structConfig.upgradeCostScale, currentLevel);
}

// The next tools upgrade's cost, or null at the top level.
function toolUpgradeCost(state, config) {
  const toolsConfig = (config && config.tools) || {};
  if (!state.tools) return null;
  const maxLevel = Math.max(1, Number(toolsConfig.maxLevel || state.tools.maxLevel || 1));
  const current = Math.max(1, Number(state.tools.level || 1));
  if (current >= maxLevel) return null;
  return scaledCost(toolsConfig.upgradeBaseCost, toolsConfig.upgradeCostScale, current);
}

// The most of each good the next upgrade of any upgradable structure below its top level, or of the tools, takes.
function nextUpgradeNeeds(state, config) {
  const needs = {};
  const add = (cost) => {
    for (const [good, units] of Object.entries(cost || {})) needs[good] = Math.max(needs[good] || 0, Number(units) || 0);
  };
  for (const structure of (state && state.structures) || []) {
    if (!structure || !UPGRADE_TYPES.has(structure.type)) continue;
    const structConfig = config.structures && config.structures[structure.type];
    if (!structConfig) continue;
    const current = Math.max(1, Number(structure.level || 1));
    if (current >= Math.max(1, Number(structConfig.levelMax || 1))) continue;
    add(getStructureUpgradeCost(structConfig, getStructureLevelConfig(structConfig, current + 1), current));
  }
  add(toolUpgradeCost(state, config));
  return needs;
}

module.exports = { UPGRADE_TYPES, getStructureLevelConfig, getStructureUpgradeCost, nextUpgradeNeeds, toolUpgradeCost };
