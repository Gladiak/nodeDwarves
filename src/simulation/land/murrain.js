'use strict';

// Murrain (STRUGGLE.md 4.7, `herding.murrain`, on since E305): now and then a cattle plague comes with the
// spring, as in 1319-1320, when about 62% of the cattle of England and Wales died. It reaches a farm with `reach` and
// kills `loss` of a herd it reaches (almost every animal that caught it died, but whole herds were spared). The
// remedies: more than one farm, the other foods (fields, fish, game, the land), the stores, and time, since the
// survivors breed back at the herds' own pace. Draws only with the switch on, once a year and once a farm it visits.

const { emitSecondaryEvent } = require('../narrative/secondary_events');

const share = (value) => Math.min(1, Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0));

function murrainSettings(config) {
  const raw = (config && config.herding && config.herding.murrain) || {};
  return { enabled: raw.enabled === true, chance: share(raw.chance), reach: share(raw.reach), loss: share(raw.loss) };
}

// Spring: the plague comes or not. Returns the animals lost (0 without one).
function springMurrain(state, config, farms, stats) {
  const settings = murrainSettings(config);
  if (!settings.enabled || !farms.length || !(Math.random() < settings.chance)) return 0;
  let lost = 0;
  let reached = 0;
  for (const farm of farms) {
    if (!(Math.random() < settings.reach)) continue;
    const dead = Number(farm.herd.animals || 0) * settings.loss;
    farm.herd.animals -= dead;
    lost += dead;
    reached += 1;
  }
  if (reached === 0) return 0;
  stats.murrains = Number(stats.murrains || 0) + 1;
  stats.murrainLost = Number(stats.murrainLost || 0) + lost;
  emitSecondaryEvent(state, config, {
    type: 'herding.murrain',
    category: 'world',
    message: `Murrain: the cattle plague reached ${reached} farms and killed ${Math.round(lost)} animals`,
    causes: [{ kind: 'threshold', ref: 'herding.murrain', metric: 'herds', value: reached }],
    consequences: [{ kind: 'status', targetKind: 'system', targetId: 'land', metric: 'herds', value: Math.round(lost), unit: null }],
    source: 'herding',
    tags: ['herds', 'disease', 'famine'],
  });
  return lost;
}

module.exports = { murrainSettings, springMurrain };
