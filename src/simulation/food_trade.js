'use strict';

// Rare and costly food trade (STRATEGY.md G1 V13, decided 2026-11-29): with `trade.rareFood.enabled`,
// merchants and trade camps offer food and water only on a share of their chances (`offerChance`) and at
// `priceMultiplier` times the usual price, so the colony feeds itself and trade is an emergency option.
// Off (default until the v2 release): no draw is made and trade is unchanged.

function getRareFoodRule(config) {
  const raw = (config && config.trade && config.trade.rareFood) || {};
  return {
    enabled: raw.enabled === true,
    resources: new Set(Array.isArray(raw.resources) ? raw.resources : ['food', 'water']),
    offerChance: Math.min(1, Math.max(0, Number(raw.offerChance ?? 0.17))),
    priceMultiplier: Math.max(1, Number(raw.priceMultiplier ?? 3)),
  };
}

// True when the rule withholds this resource on this offer (draws from the caller's stream).
function isRareFoodWithheld(rule, resource) {
  if (!rule.enabled || !rule.resources.has(resource)) return false;
  return Math.random() >= rule.offerChance;
}

// Price multiplier for a received resource (1 when the rule is off or the resource is not food/water).
function rareFoodPrice(rule, resource) {
  return rule.enabled && rule.resources.has(resource) ? rule.priceMultiplier : 1;
}

module.exports = { getRareFoodRule, isRareFoodWithheld, rareFoodPrice };
