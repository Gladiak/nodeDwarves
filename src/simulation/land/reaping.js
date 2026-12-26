'use strict';

// Reaping by a gang (STRUGGLE.md 4.6, `agriculture.reaping`, on since E305): a field takes `workTicks` of
// reaping in all, as long as threshing it, shared among `hands` reapers who each cut and bring in their own part. A
// part still standing past the harvest window keeps losing grain (farm_calendar.js); a part nobody cuts before
// winter is lost, the parts brought in are not, nor what is already cut of a part (`bringInCut`). Pure and RNG-free.

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function reapingSettings(config) {
  const raw = (config && config.agriculture && config.agriculture.reaping) || {};
  const hands = Math.max(1, Math.floor(num(raw.hands)));
  return { enabled: raw.enabled === true, workTicks: Math.max(hands, num(raw.workTicks)), hands, bringInCut: raw.bringInCut === true };
}

// The parts of a ripe field still to cut, by number.
function standingParts(crop, settings) {
  const cut = Array.isArray(crop && crop.cut) ? crop.cut : [];
  const parts = [];
  for (let part = 0; part < settings.hands; part += 1) if (!cut.includes(part)) parts.push(part);
  return parts;
}

// One reaping task for every part still standing.
function reapingTasks(field, settings, priority) {
  return standingParts(field.crop, settings).map((part) => ({
    key: `harvest:${field.id}:${part}`, target: { x: field.x, y: field.y }, workTicks: settings.workTicks / settings.hands,
    priority, data: { fieldId: field.id, action: 'harvest', part },
  }));
}

// Book a part as cut; true when it was the field's last.
function cutPart(crop, part, settings) {
  crop.cut = [...(Array.isArray(crop.cut) ? crop.cut : []), part];
  return standingParts(crop, settings).length === 0;
}

module.exports = { reapingSettings, reapingTasks, standingParts, cutPart };
