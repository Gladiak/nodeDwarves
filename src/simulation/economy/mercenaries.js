'use strict';

// Mercenaries (`trade.spending`, TRADE.md 5.8, the Merchants' stage 3): while the council's hired company serves
// (`state.trade.mercenaries.untilTick`), the surface raids' death factor is multiplied by
// `trade.spending.mercenaries.factor`; exactly 1 otherwise. Pure, no import, read by `conflict/raids.js`.

function mercenaryFactor(state, config) {
  const spending = config && config.trade && config.trade.spending;
  const hired = state && state.trade && state.trade.mercenaries;
  if (!spending || spending.enabled !== true || !hired) return 1;
  if (!(Number(state.tick || 0) < Number(hired.untilTick || 0))) return 1;
  const factor = Number(spending.mercenaries && spending.mercenaries.factor);
  return Number.isFinite(factor) ? Math.max(0, factor) : 1;
}

module.exports = { mercenaryFactor };
