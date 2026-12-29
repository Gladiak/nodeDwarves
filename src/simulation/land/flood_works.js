'use strict';

// The colony's answers to the river (`disasters.floods.great`, E338), as `flood` tasks. While the river is rising
// (`state.disasters.flood.warning`) the goods in the low buildings are carried uphill, one task a building
// (`carryTicks`): a granary's provisions and a farm's hay carried in time are not lost. Once the council has seen a
// flood it raises dykes along the bank in the idle season (`dykes.seasons`, summer): at the season's start it lists the
// bank cells that would keep its fields on the plain dry, the fields with the fewest cells still to raise first, so
// each field is closed before the next is begun; `crew` cells at a time, `raiseTicks` of work each, or `repairTicks`
// where a worn dyke (below `repairBelow`) still stands. A dyke is a bank of earth along the water's edge: the field,
// road or meadow on its cell stays, and it costs only work. It wears by `decayPerYear`; its condition is kept by cell
// in `state.disasters.flood.dykes`. RNG-free.

const { registerTaskProvider } = require('../economy/v2_tasks');
const { isSpawnableTile } = require('./terrain');
const { floodSettings, floodPlain, riseAt, banksBefore, dykeAt } = require('./flood_plain');

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const floodRecord = (state) => (state.disasters && state.disasters.flood) || null;

// The low buildings with goods the river could take: granaries while there are provisions, farms with hay.
function lowStores(state, plain) {
  return (state.structures || []).filter((structure) => structure && riseAt(plain, structure.x, structure.y) < Infinity
    && ((structure.type === 'granary' && num(state.stockpile.provisions) > 0)
      || (structure.type === 'farm' && structure.herd && num(structure.herd.hay) > 0)));
}

// The bank cells to raise or mend this season, in the order they are worked.
function planDykes(state, settings, plain) {
  const { width } = plain;
  const sound = (index) => dykeAt(state, plain, index % width, Math.floor(index / width)) >= settings.great.dykes.repairBelow
    && dykeAt(state, plain, index % width, Math.floor(index / width)) > 0;
  let waiting = (state.structures || []).filter((s) => s && s.type === 'field' && riseAt(plain, s.x, s.y) < Infinity)
    .map((field) => ({ id: String(field.id), banks: banksBefore(plain, settings, field.x, field.y) }))
    .filter((field) => field.banks.length && field.banks.every((index) => isSpawnableTile(state, index % width, Math.floor(index / width))));
  const works = [];
  const listed = new Set();
  const left = (field) => field.banks.filter((index) => !sound(index) && !listed.has(index));
  while (waiting.length) {
    let best = null;
    for (const field of waiting) {
      const cells = left(field);
      if (!best || cells.length < best.cells.length || (cells.length === best.cells.length && field.id < best.field.id)) best = { field, cells };
    }
    for (const index of best.cells) { listed.add(index); works.push(index); }
    waiting = waiting.filter((field) => field !== best.field && left(field).length > 0);
  }
  return works;
}

// At a season's start: the dykes wear once a year, in spring, and the season's works are listed.
function turnDykes(state, settings, plain, record, season) {
  const dykes = settings.great.dykes;
  if (!dykes.enabled) return false;
  if (season === 'spring' && record.dykes) {
    for (const cell of Object.keys(record.dykes)) {
      record.dykes[cell] = num(record.dykes[cell]) - dykes.decayPerYear;
      if (!(record.dykes[cell] > 0)) delete record.dykes[cell];
    }
  }
  record.works = record.seen && dykes.seasons.has(season) ? planDykes(state, settings, plain) : [];
  return record.works.length > 0;
}

registerTaskProvider({
  name: 'flood',
  demand(state, config) {
    const record = floodRecord(state);
    if (!record || (!record.warning && !(record.works && record.works.length))) return [];
    const settings = floodSettings(config);
    const plain = settings.great.enabled ? floodPlain(state, settings) : null;
    if (!plain) return [];
    const out = [];
    if (record.warning) {
      for (const store of lowStores(state, plain)) {
        if (record.warning.carried.includes(store.id)) continue;
        out.push({ key: `flood:carry:${store.id}`, target: { x: store.x, y: store.y }, workTicks: settings.great.carryTicks, priority: 5,
          data: { action: 'carry', structureId: store.id } });
      }
    }
    if (record.active || !settings.great.dykes.enabled) return out;
    for (const index of (record.works || []).slice(0, settings.great.dykes.crew)) {
      const x = index % plain.width;
      const y = Math.floor(index / plain.width);
      out.push({ key: `flood:dyke:${index}`, target: { x, y }, priority: 0, data: { action: 'dyke', index },
        workTicks: dykeAt(state, plain, x, y) > 0 ? settings.great.dykes.repairTicks : settings.great.dykes.raiseTicks });
    }
    return out;
  },
  resolve(state, config, job) {
    const record = floodRecord(state);
    if (!record) return null;
    if (job.data.action === 'dyke') return !record.active && (record.works || []).includes(job.data.index) ? job.target : null;
    return record.warning && (state.structures || []).some((entry) => entry && entry.id === job.data.structureId) ? job.target : null;
  },
  complete(state, config, job) {
    const record = floodRecord(state);
    if (!record) return;
    if (job.data.action === 'carry') {
      if (record.warning && !record.warning.carried.includes(job.data.structureId)) record.warning.carried.push(job.data.structureId);
      return;
    }
    record.works = record.works.filter((index) => index !== job.data.index);
    record.dykes = record.dykes || {};
    record.dykes[job.data.index] = 1;
    record.stats.dykesRaised = num(record.stats.dykesRaised) + 1;
  },
});

module.exports = { lowStores, planDykes, turnDykes };
