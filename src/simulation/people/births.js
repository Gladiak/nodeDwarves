'use strict';

// Births as families live them (STRUGGLE.md section 4.4, `demography.births`), in place of births that foresee the
// colony's food and water capacity (`demography.prosperity`, whose capacity the council and the outposts still read):
//   natural    the chance a healthy couple conceives in a tick, the same in every world, set by the fastest growth on
//              record and not by the stores;
//   hunger     conceptions follow what the couple has eaten lately, below a threshold and not above it: the weaker
//              one's hunger holds them back from `hunger.from` and stops them at `hunger.to` (about two months behind a
//              short ration), and they come back as soon as both eat again. Health is too slow for this: it kept
//              conceptions up through the hungry summer and down after the harvest (STRUGGLE.md 4.16);
//   store      an empty store forbids no child: what a birth takes and the store lacks the mother goes without
//              (`payBirth`), and the hunger it leaves her holds back the next one;
//   prudence   custom (late marriage, a holding first) holds births back by at most `prudence.max`; the family lever
//              (`demography.prosperity.shift`) sets how much, so restraint has to be chosen before the hunger comes.
//   barn       with `agriculture.barn.births` couples also wait while the barn is not full (`full_barn.js`).
// Pure and RNG-free; nothing kept in the state.

const { getLeverSetting } = require('../council/levers');
const { barnGap, barnSettings } = require('../land/full_barn');

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const share = (value) => Math.min(1, Math.max(0, num(value)));

function birthsSettings(config) {
  const raw = (config && config.demography && config.demography.births) || {};
  const prudence = raw.prudence || {};
  const hunger = raw.hunger || {};
  return { enabled: raw.enabled === true, natural: Math.max(0, num(raw.natural)), hunger: { from: share(hunger.from), to: share(hunger.to) },
    prudence: { max: share(prudence.max), noneAt: num(prudence.noneAt), fullAt: num(prudence.fullAt) } };
}

// The share of births custom holds back, from the family lever.
function prudenceCut(state, settings) {
  const { max, noneAt, fullAt } = settings.prudence;
  if (fullAt === noneAt) return 0;
  return max * share((num(getLeverSetting(state, 'demography.prosperity.shift', 0)) - noneAt) / (fullAt - noneAt));
}

// A couple's fertility from the hunger of the hungrier of the two (1 with the switch off).
function coupleFertility(a, b, settings) {
  const { from, to } = settings.hunger;
  if (!settings.enabled || to <= from) return 1;
  const hunger = Math.max(...[a, b].map((dwarf) => num(dwarf && dwarf.needs && dwarf.needs.hunger)));
  return 1 - share((hunger - from) / (to - from));
}

// The colony's named factors of the birth chance.
function birthFactors(state, settings, config) {
  const factors = [['prudence', 1 - prudenceCut(state, settings)]];
  const barn = barnSettings(config);
  if (barn.births.enabled) factors.push(['barn', 1 - barn.births.cut * barnGap(state, config, barn).share]);
  return factors;
}

// Take a birth's food (fresh food, then provisions) and water from the stores; what they lack becomes the mother's
// hunger and thirst, at the relief a unit of each would have given her.
function payBirth(stockpile, mother, cost, relief) {
  const take = (resource, amount) => {
    const taken = Math.min(Math.max(0, amount), Math.max(0, num(stockpile[resource])));
    if (taken > 0) stockpile[resource] = num(stockpile[resource]) - taken;
    return amount - taken;
  };
  const food = take('provisions', take('food', num(cost.food)));
  const water = take('water', num(cost.water));
  if (food > 0) mother.needs.hunger = Math.min(1, num(mother.needs.hunger) + food * num(relief.food));
  if (water > 0) mother.needs.thirst = Math.min(1, num(mother.needs.thirst) + water * num(relief.water));
}

module.exports = { payBirth, birthsSettings, birthFactors, coupleFertility, prudenceCut };
