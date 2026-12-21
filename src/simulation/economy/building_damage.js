'use strict';

// Buildings a disaster damaged (REALISM.md R6, `disasters.mend`): a flooded house is soaked and a burnt one is a
// shell, and neither sleeps anyone (`capacity` 0, its residents find beds elsewhere) until the builders mend it as a
// `mend` task (`workTicks` and `cost` after a flood, `rebuildTicks` and `rebuildCost` after a fire); a burnt house
// is rebuilt at level 1, its upgrades lost. The damage is kept on the structure (`structure.damage`: its kind and
// tick). RNG-free; read by the floods, the fires, the lens and the probe.

const { registerTaskProvider } = require('./v2_tasks');
const { hasInputs, consumeInputs } = require('./resources');
const { getHouseCapacity } = require('./structures');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

// The mending settings from `disasters.mend`.
function mendSettings(config) {
  const raw = (config && config.disasters && config.disasters.mend) || {};
  return {
    workTicks: Math.max(1, num(raw.workTicks, 1)),
    cost: raw.cost && typeof raw.cost === 'object' ? raw.cost : {},
    rebuildTicks: Math.max(1, num(raw.rebuildTicks, 1)),
    rebuildCost: raw.rebuildCost && typeof raw.rebuildCost === 'object' ? raw.rebuildCost : {},
  };
}

// Damage a building (`kind` flood or fire); a house loses its beds, a burnt one its level too. False when it was
// damaged already.
function damageStructure(state, structure, kind) {
  if (!structure || structure.damage) return false;
  structure.damage = { kind, tick: Number(state.tick || 0) };
  if (structure.type === 'house') {
    structure.capacity = 0;
    if (kind === 'fire' && num(structure.level, 1) > 1) structure.level = 1;
  }
  return true;
}

function damaged(state) {
  return (state.structures || []).filter((structure) => structure && structure.damage);
}

registerTaskProvider({
  name: 'mend',
  demand(state, config) {
    // Only floods and fires damage buildings, and they keep their record in `state.disasters` first.
    if (!state.disasters) return [];
    const list = damaged(state);
    if (!list.length) return [];
    const settings = mendSettings(config);
    const out = [];
    for (const structure of list) {
      const fire = structure.damage.kind === 'fire';
      if (!hasInputs(state.stockpile, fire ? settings.rebuildCost : settings.cost)) continue;
      out.push({
        key: `mend:${structure.id}`,
        target: { x: structure.x, y: structure.y },
        workTicks: fire ? settings.rebuildTicks : settings.workTicks,
        priority: 3,
        data: { structureId: structure.id, action: 'mend' },
      });
    }
    return out;
  },
  resolve(state, config, job) {
    const structure = (state.structures || []).find((entry) => entry && entry.id === (job.data && job.data.structureId));
    return structure && structure.damage ? { x: structure.x, y: structure.y } : null;
  },
  complete(state, config, job) {
    const structure = (state.structures || []).find((entry) => entry && entry.id === (job.data && job.data.structureId));
    if (!structure || !structure.damage) return;
    const settings = mendSettings(config);
    const cost = structure.damage.kind === 'fire' ? settings.rebuildCost : settings.cost;
    if (!hasInputs(state.stockpile, cost)) return;
    consumeInputs(state.stockpile, cost);
    if (structure.type === 'house') {
      // REALISM.md R6: once the council builds in stone, a burnt house is rebuilt with stone walls.
      if (structure.damage.kind === 'fire' && state.disasters && state.disasters.fires && state.disasters.fires.stoneWalls) structure.walls = 'stone';
      const houseConfig = (config.structures && config.structures.house) || {};
      structure.capacity = getHouseCapacity(houseConfig, structure.level, houseConfig.capacity);
    }
    const record = state.disasters;
    if (record) {
      record.stats = record.stats || {};
      const key = structure.damage.kind === 'fire' ? 'rebuilt' : 'mended';
      record.stats[key] = num(record.stats[key]) + 1;
    }
    delete structure.damage;
  },
});

module.exports = { mendSettings, damageStructure };
