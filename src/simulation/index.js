'use strict';

const { applySteward } = require('./council/steward');
const { composeModifiers } = require('./modifier_ledger');
const { getWorldFactor } = require('./land/world_profile');
const { applyLevers } = require('./council/levers');
const { updateSeason, getSeasonModifier } = require('./season');
const { updateWeather, getWeatherModifier, getWeatherNeedMultipliers } = require('./land/weather');
const { updateRaidStart, updateRaidTick } = require('./conflict/raids');
const { updateFestivals, getFestivalModifier } = require('./culture/festivals');
const { updatePastureBirths } = require('./land/wildlife');
const { getClanEffects } = require('../identity/clans');
const { updateContracts } = require('./economy/contracts');
const {
  advanceAge,
  applyNeedDecay,
  consumeResources,
  consumeByNeed,
  updateDerivedState,
  handleDeaths,
  updateRelationships,
  handleReproduction,
  assignHousing,
  cohouseCouples,
  getWinterHousingPenalty,
  trackPopulationPeak,
} = require('./people/population');
const { shortRationsSettings, easeHunger } = require('./people/short_rations');
const { planWork } = require('./economy/work_plan');
const { processDwarfAction } = require('./people/dwarf_actions');
const { updateMerchant } = require('./economy/merchant');
const { regenerateNodes, applyStockpileDecay } = require('./economy/resources');
const { tickTerrainCooldowns } = require('./land/terrain');
const { updateRuins } = require('./conflict/ruins');
const { updateEndgameDifficulty, maybeHandleEndgameReset } = require('./conflict/endgame');
const { updateMyths, getMythMultiplier } = require('./culture/myths');
const { updateAlchemy, getAlchemyMultiplier } = require('./economy/alchemy');
const { updateTemple, getTempleNeedDecayMultiplier } = require('./culture/temple');
const { updateSchism, getSchismModifier } = require('./culture/schism');
const { updateSocialDrama } = require('./culture/social_drama');
const { updateVillages } = require('./economy/villages');
const { updateRoads } = require('./economy/roads');
const { recordTrailBirths } = require('./economy/trail_births');
const { updateUnderrealm } = require('./conflict/underrealm');
const { updateWarriors } = require('./conflict/warriors');
const { updateWorldEvents, getWorldEventModifier } = require('./conflict/world_events');
const { updateExternalCamps } = require('./conflict/external_camps');
const { updateEpicConflicts } = require('./conflict/epic_conflicts');
const { ensureSettlementFoundingEvent } = require('./narrative/lifecycle_events');
const { advanceStoryDirector } = require('./narrative/story_director');
const { resolveLegacyEffects } = require('./narrative/legacy_effects');
const { clamp } = require('../utils');
const { withTickConfigScope } = require('./tick_config_cache');
const { beginProductionTick, measureFlow, endProductionTick } = require('./economy/production_ledger');
const { beginRandomTick, inStream } = require('./random_streams');
const { ensureMapLayers } = require('./map_layers');
const { updateAgriculture } = require('./land/agriculture');
const { updateCanals } = require('./land/canals');
const { updateHerding } = require('./land/herding');
const { updateHunting } = require('./land/hunting');
const { updatePreservation } = require('./land/preservation');
const { updateClimate, getClimateNeedFactor } = require('./land/climate');
const { tellLongRains } = require('./land/long_rains');
const { updateHealth } = require('./people/health');
const { updateDiet } = require('./people/diet');
const { updateFamine } = require('./people/famine');
const { updateWarmth } = require('./people/warmth');
const { updateFloods } = require('./land/floods');
const { updateFires } = require('./economy/fires');
const { updateDemography } = require('./people/demography');
const { getStageNeedFactor, getDemographySettings } = require('./people/life_stages');
const { updateCastes, syncCasteRoles } = require('./people/castes');
const { updateKnowledge } = require('./people/knowledge');
const { updateOutposts } = require('./economy/outposts');
const { updateEcology } = require('./land/ecology');
const { withCouncilLevers } = require('./council/council_levers');
const { updateWaterWorks, wellSitesSpent } = require('./economy/water_works');
const { updateFishery } = require('./land/fishery');
const { updateWeirs } = require('./land/weirs');
const { updateWaterCrossing } = require('./people/water_crossing');
const { updatePatrols } = require('./conflict/patrols');
const { updateSeafaring } = require('./economy/seafaring');
const { updateCoastalWater } = require('./economy/coastal_water');
const { updateGuild } = require('./guild/explorers_guild');
const { updateTrade } = require('./economy/coin_trade');
const { updateCaravans } = require('./economy/caravans');
const { updateTradeRisks } = require('./economy/trade_risks');
const { updateSpending } = require('./economy/trade_spending');

const BUILD_CLASS_ORDER = ['housing', 'economy', 'defense', 'special'];

// Advance the simulation by one tick inside a per-tick config-normalizer cache scope.
// Each system of the tick draws from its own random stream (G1 V0a).
function stepState(state, config, runtime, action, options = {}) {
  const closeRandomTick = beginRandomTick(state, Number((state && state.tick) || 0) + 1);
  try {
    return withTickConfigScope(() => stepStateInner(state, config, runtime, action, options));
  } finally {
    closeRandomTick();
  }
}

// Advance the simulation by one tick.
function stepStateInner(state, config, runtime, action, options = {}) {
  // Production ledger (G0): books every food/water/beer/meal change of this tick by kind, read-only.
  beginProductionTick(state, config);
  // Game v2 map layers (V0d): rebuilt only when the terrain was replaced.
  ensureMapLayers(state, config);
  ensureSettlementFoundingEvent(state, config);
  // Game v2 council (G1): lever heads no policy sets come from the council's rules.
  applyLevers(state, config, withCouncilLevers(state, config, action));
  const resolvedAction = normalizeActionEnvelope(applySteward(state, config, action));
  state.lastGovernorSignals = buildGovernorSignals(config, resolvedAction);
  state.lastConfig = config;
  state.tick += 1;
  inStream('advanceStoryDirector', () => advanceStoryDirector(state, config));
  const endgameDifficulty = inStream('updateEndgameDifficulty', () => updateEndgameDifficulty(state, config));
  inStream('updateSeason', () => updateSeason(state, config));
  const rainsBefore = state.climate && state.climate.current ? state.climate.current.rains : 0;
  inStream('updateClimate', () => updateClimate(state, config));
  tellLongRains(state, config, rainsBefore);
  // The Merchants (TRADE.md stage 1, `trade.money`): the treasury's year and the towns beyond the map; off by default.
  inStream('updateTrade', () => updateTrade(state, config));
  inStream('updateTradeRisks', () => updateTradeRisks(state, config));
  inStream('updateWarriors', () => updateWarriors(state, config, resolvedAction));
  inStream('updateWeather', () => updateWeather(state, config));
  measureFlow(state, 'raids', () => inStream('updateRaidStart', () => updateRaidStart(state, config, runtime)));
  measureFlow(state, 'events', () => inStream('updateWorldEvents', () => updateWorldEvents(state, config, runtime, resolvedAction)));
  measureFlow(state, 'camps', () => inStream('updateExternalCamps', () => updateExternalCamps(state, config, runtime, resolvedAction)));
  measureFlow(state, 'schism', () => inStream('updateSchism', () => updateSchism(state, config)));
  measureFlow(state, 'festivals', () => inStream('updateFestivals', () => updateFestivals(state, config, runtime, resolvedAction)));
  measureFlow(state, 'contracts', () => inStream('updateContracts', () => updateContracts(state, config, resolvedAction)));
  measureFlow(state, 'alchemy', () => inStream('updateAlchemy', () => updateAlchemy(state, config)));
  measureFlow(state, 'temple', () => inStream('updateTemple', () => updateTemple(state, config, runtime)));
  measureFlow(state, 'farming', () => inStream('updateAgriculture', () => updateAgriculture(state, config, runtime)));
  inStream('updateEcology', () => updateEcology(state, config));
  // REALISM.md R6: floods on the rivers' plains and house fires (off by default).
  measureFlow(state, 'floods', () => inStream('updateFloods', () => updateFloods(state, config)));
  inStream('updateFires', () => updateFires(state, config));
  measureFlow(state, 'canals', () => inStream('updateCanals', () => updateCanals(state, config, runtime)));
  measureFlow(state, 'herding', () => inStream('updateHerding', () => updateHerding(state, config, runtime)));
  measureFlow(state, 'hunting', () => inStream('updateHunting', () => updateHunting(state, config, runtime)));
  measureFlow(state, 'fishery', () => inStream('updateFishery', () => updateFishery(state, config, runtime)));
  inStream('updateWeirs', () => updateWeirs(state, config));
  measureFlow(state, 'fishery', () => inStream('updateSeafaring', () => updateSeafaring(state, config, runtime)));
  measureFlow(state, 'spoilage', () => inStream('updatePreservation', () => updatePreservation(state, config, runtime)));
  const housingPenalty = getWinterHousingPenalty(state, config);
  const weatherNeedMultiplier = getWeatherModifier(state, config, 'needDecay', 1);
  const weatherNeedByNeed = getWeatherNeedMultipliers(state, config);
  const mythNeedMultiplier = getMythMultiplier(state, config, 'needDecay', 1);
  const alchemyNeedMultiplier = getAlchemyMultiplier(state, config, 'needDecay', 1);
  const worldNeedMultiplier = getWorldEventModifier(state, 'needDecay', 1);
  const festivalNeedMultiplier = getFestivalModifier(state, 'needDecay', 1);
  const templeNeedMultiplier = getTempleNeedDecayMultiplier(state, config);
  const schismNeedMultiplier = getSchismModifier(state, 'needDecay', 1);
  const stormColdActive = state.weather
    ? state.weather.type === 'storm' || state.weather.type === 'cold'
    : false;

  const seasonNeedMultiplier = getSeasonModifier(state, 'needDecay', 1);
  // Need-decay factors in their historical multiplication order (bit-identical when unbounded).
  const profileNeedMultiplier = getWorldFactor(state, 'needDecay');
  const demographySettings = getDemographySettings(config);
  const needFactors = (clanNeedMultiplier) => [
    ['housing', housingPenalty.needDecay], ['weather', weatherNeedMultiplier], ['endgame', endgameDifficulty],
    ['clan', clanNeedMultiplier], ['myths', mythNeedMultiplier], ['alchemy', alchemyNeedMultiplier],
    ['worldEvents', worldNeedMultiplier], ['festival', festivalNeedMultiplier], ['temple', templeNeedMultiplier],
    ['schism', schismNeedMultiplier], ['world', profileNeedMultiplier],
    // Game v2 climate (V6): harsh winters raise the need pace.
    ['climate', getClimateNeedFactor(state, config)],
  ];
  composeModifiers(state, config, 'needDecay', 'colony', seasonNeedMultiplier, needFactors(1),
    [['season', seasonNeedMultiplier], ...needFactors(1).filter(([name]) => name !== 'clan')]);

  // Fair order (P0): eat and drink by need after every need has decayed; off = each dwarf in turn.
  const fairOrder = Boolean(config.consumption && config.consumption.fairOrder === true);
  const shortRations = shortRationsSettings(config);
  measureFlow(state, 'eating', () => inStream('needs', () => { for (const dwarf of state.dwarves) {
    const clanEffects = getClanEffects(config, dwarf.clanId);
    const stormColdBonus = Math.max(0, Number(clanEffects.storm_cold_need_decay_bonus || 0));
    const clanNeedMultiplier = stormColdActive && stormColdBonus > 0
      ? 1 + stormColdBonus
      : 1;
    advanceAge(dwarf, config);
    const hungerBefore = Number(dwarf.needs.hunger || 0);
    applyNeedDecay(
      dwarf,
      config.needs.decayPerTick || {},
      // Game v2 demography (V8): children and apprentices eat a share (factor 1 when off).
      composeModifiers(null, config, 'needDecay', null, seasonNeedMultiplier, needFactors(clanNeedMultiplier))
        * getStageNeedFactor(dwarf, config, demographySettings),
      weatherNeedByNeed,
    );
    if (shortRations.enabled) easeHunger(dwarf, hungerBefore, shortRations);
    if (fairOrder) continue;
    consumeResources(dwarf, state, config);
    updateDerivedState(dwarf);
  }
  if (fairOrder) consumeByNeed(state, config);
  }));

  inStream('updateWaterCrossing', () => updateWaterCrossing(state, config));
  inStream('handleDeaths', () => handleDeaths(state, config));
  inStream('updateHealth', () => updateHealth(state, config, runtime));
  // REALISM.md R5: warm clothes (wool, hides, sewing and wear).
  updateWarmth(state, config);
  // Game v2 work plan (E70): castes replace the old roles.
  syncCasteRoles(state);
  measureFlow(state, 'underrealm', () => inStream('updateUnderrealm', () => updateUnderrealm(state, config, resolvedAction)));
  measureFlow(state, 'ruins', () => inStream('updateRuins', () => updateRuins(state, config, runtime, resolvedAction)));
  // Explorers' Guild (EVIDENCE.md 6.1): recalls, parties on the road, the board and dispatch; off by default.
  inStream('updateGuild', () => updateGuild(state, config));
  // The Merchants' stages 2 and 3 (`trade.caravans`, `trade.spending`): the colony's caravans and ships, then what
  // the treasury buys; off by default.
  inStream('updateCaravans', () => updateCaravans(state, config, runtime));
  inStream('updateSpending', () => updateSpending(state, config));
  measureFlow(state, 'sieges', () => inStream('updateEpicConflicts', () => updateEpicConflicts(state, config)));
  inStream('assignHousing', () => assignHousing(state, config));
  inStream('updateRelationships', () => updateRelationships(state, config));
  inStream('updateSocialDrama', () => updateSocialDrama(state, config, resolvedAction));
  inStream('cohouseCouples', () => cohouseCouples(state, config));
  updateDemography(state, config);
  measureFlow(state, 'births', () => inStream('handleReproduction', () => handleReproduction(state, config)));
  inStream('updateVillages', () => updateVillages(state, config, runtime));
  inStream('updateRoads', () => updateRoads(state, config, runtime));

  inStream('updateKnowledge', () => updateKnowledge(state, config));
  inStream('updateOutposts', () => updateOutposts(state, config, runtime, () => wellSitesSpent(state, config, runtime)));
  inStream('updateWaterWorks', () => updateWaterWorks(state, config, runtime));
  inStream('updateCastes', () => updateCastes(state, config));
  inStream('updatePatrols', () => updatePatrols(state, config));
  state.lastPriorities = [];
  inStream('assignJobs', () => planWork(state, config, runtime, resolvedAction));
  state.lastDecisionTrace = buildDecisionTrace(state, config);

  const legacyEffects = resolveLegacyEffects(state, config);
  measureFlow(state, 'work', () => inStream('work', () => {
    for (const dwarf of state.dwarves) {
      processDwarfAction(dwarf, state, config, runtime, legacyEffects);
    }
  }));

  measureFlow(state, 'merchant', () => inStream('updateMerchant', () => updateMerchant(state, config, runtime, resolvedAction)));
  measureFlow(state, 'decay', () => inStream('applyStockpileDecay', () => applyStockpileDecay(state, config)));
  inStream('tickTerrainCooldowns', () => tickTerrainCooldowns(state));
  inStream('regenerateNodes', () => regenerateNodes(state, config));
  inStream('updateCoastalWater', () => updateCoastalWater(state, config, runtime));
  measureFlow(state, 'raids', () => inStream('updateRaidTick', () => updateRaidTick(state, config, runtime)));
  inStream('updatePastureBirths', () => updatePastureBirths(state, config));
  inStream('updateMyths', () => updateMyths(state, config));
  if (!options.suppressEndgameReset) {
    measureFlow(state, 'cycleReset', () => inStream('maybeHandleEndgameReset', () => maybeHandleEndgameReset(state, config, runtime)));
  }
  recordTrailBirths(state, config);
  trackPopulationPeak(state);
  endProductionTick(state, config);
  // REALISM.md R3: what the colony ate this tick, by food group, from the ledger's closed books (off by default).
  updateDiet(state, config);
  updateFamine(state, config);
}

// Normalize incoming AI action to governor envelope with legacy fallback.
function normalizeActionEnvelope(action) {
  if (!action || typeof action !== 'object') {
    return null;
  }

  const normalized = {};
  const jobsSource = action.jobs && typeof action.jobs === 'object' ? action.jobs : null;
  const jobsWeights = resolveJobsWeights(action, jobsSource);

  if (jobsSource) {
    normalized.jobs = { ...jobsSource };
  }
  if (jobsWeights) {
    const weights = { ...jobsWeights };
    normalized.jobs = normalized.jobs || {};
    normalized.jobs.weights = weights;
    normalized.weights = { ...weights };
  } else if (normalized.jobs && Object.prototype.hasOwnProperty.call(normalized.jobs, 'weights')) {
    delete normalized.jobs.weights;
  }

  if (Object.prototype.hasOwnProperty.call(action, 'festivalIntent')) {
    normalized.festivalIntent = action.festivalIntent;
  }
  if (action.levers && typeof action.levers === 'object') {
    normalized.levers = { ...action.levers };
  }
  if (action.trade && typeof action.trade === 'object') {
    normalized.trade = { ...action.trade };
  }
  if (action.building && typeof action.building === 'object') {
    normalized.building = { ...action.building };
  }
  if (action.contracts && typeof action.contracts === 'object') {
    normalized.contracts = { ...action.contracts };
  }
  if (action.ruins && typeof action.ruins === 'object') {
    normalized.ruins = { ...action.ruins };
  }
  if (action.underrealm && typeof action.underrealm === 'object') {
    normalized.underrealm = { ...action.underrealm };
  }
  if (action.externalCamps && typeof action.externalCamps === 'object') {
    normalized.externalCamps = { ...action.externalCamps };
  }
  if (action.social && typeof action.social === 'object') {
    normalized.social = { ...action.social };
  }
  if (action.warriors && typeof action.warriors === 'object') {
    normalized.warriors = { ...action.warriors };
  }

  if (normalized.jobs && Object.keys(normalized.jobs).length === 0) {
    delete normalized.jobs;
  }

  return Object.keys(normalized).length > 0 ? normalized : null;
}

// Resolve jobs weights from envelope or legacy action fields.
function resolveJobsWeights(action, jobsSource) {
  const jobsWeights = jobsSource && jobsSource.weights && typeof jobsSource.weights === 'object'
    ? jobsSource.weights
    : null;
  if (jobsWeights && Object.keys(jobsWeights).length > 0) {
    return jobsWeights;
  }

  const legacyWeights = action.weights && typeof action.weights === 'object'
    ? action.weights
    : null;
  if (legacyWeights && Object.keys(legacyWeights).length > 0) {
    return legacyWeights;
  }

  return null;
}

// Build compact governor telemetry signals from action envelope + config defaults.
function buildGovernorSignals(config, action) {
  return {
    jobs: buildJobsGovernorSignals(config, action),
    trade: buildTradeGovernorSignals(config, action),
    building: buildBuildingGovernorSignals(config, action),
    contracts: buildContractsGovernorSignals(config, action),
    ruins: buildRuinsGovernorSignals(config, action),
    underrealm: buildUnderrealmGovernorSignals(config, action),
    externalCamps: buildExternalCampsGovernorSignals(config, action),
    social: buildSocialGovernorSignals(config, action),
    warriors: buildWarriorsGovernorSignals(config, action),
  };
}

// Build jobs-governor telemetry summary.
function buildJobsGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const minWeight = Number(aiConfig.minWeight ?? 0);
  const maxWeight = Number(aiConfig.maxWeight ?? 2);
  const defaults = aiConfig.defaultWeights && typeof aiConfig.defaultWeights === 'object'
    ? aiConfig.defaultWeights
    : {};
  const jobs = action && action.jobs && typeof action.jobs === 'object' ? action.jobs : null;
  const rawWeights = resolveJobsWeights(action || {}, jobs) || defaults;
  const source = rawWeights === defaults ? 'default' : 'action';
  const entries = Object.entries(rawWeights)
    .map(([resource, value]) => {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) {
        return null;
      }
      const clamped = maxWeight > minWeight
        ? clamp(numeric, minWeight, maxWeight)
        : numeric;
      return {
        resource: String(resource || ''),
        weight: clamped,
      };
    })
    .filter(Boolean)
    .filter((entry) => entry.resource.length > 0);
  entries.sort((left, right) => {
    if (right.weight !== left.weight) {
      return right.weight - left.weight;
    }
    return left.resource.localeCompare(right.resource);
  });
  return {
    source,
    entries,
    top: entries.slice(0, 2),
  };
}

// Build trade-governor telemetry summary.
function buildTradeGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const tradeConfig = governors.trade && typeof governors.trade === 'object'
    ? governors.trade
    : {};
  const enabled = tradeConfig.enabled !== false;
  const tradeAction = action && action.trade && typeof action.trade === 'object'
    ? action.trade
    : null;
  const reserveRatioBiasMax = clamp(Number(tradeConfig.reserveRatioBiasMax ?? 0), 0, 1);
  const reserveRatioBias = enabled && tradeAction && Object.prototype.hasOwnProperty.call(tradeAction, 'reserveRatioBias')
    ? clamp(
      normalizeSignedIntent(tradeAction.reserveRatioBias, config) * reserveRatioBiasMax,
      -reserveRatioBiasMax,
      reserveRatioBiasMax,
    )
    : 0;
  return {
    enabled,
    source: tradeAction ? 'action' : 'default',
    reserveRatioBias,
    contestIntent: enabled && tradeAction && Object.prototype.hasOwnProperty.call(tradeAction, 'contestIntent')
      ? normalizeIntent(tradeAction.contestIntent, config, 1)
      : 1,
    opportunityIntent: enabled && tradeAction && Object.prototype.hasOwnProperty.call(tradeAction, 'opportunityIntent')
      ? normalizeIntent(tradeAction.opportunityIntent, config, 1)
      : 1,
  };
}

// Build building-governor telemetry summary.
function buildBuildingGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const minWeight = Number(aiConfig.minWeight ?? 0);
  const maxWeight = Number(aiConfig.maxWeight ?? 2);
  const fallbackWeight = maxWeight > minWeight
    ? clamp(1, minWeight, maxWeight)
    : 1;
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const buildingConfig = governors.building && typeof governors.building === 'object'
    ? governors.building
    : {};
  const defaults = buildingConfig.defaultWeights && typeof buildingConfig.defaultWeights === 'object'
    ? buildingConfig.defaultWeights
    : {};
  const enabled = buildingConfig.enabled !== false;
  const buildingAction = action && action.building && typeof action.building === 'object'
    ? action.building
    : null;
  const weights = {
    housing: clampGovernorWeight(defaults.housing, minWeight, maxWeight, fallbackWeight),
    economy: clampGovernorWeight(defaults.economy, minWeight, maxWeight, fallbackWeight),
    defense: clampGovernorWeight(defaults.defense, minWeight, maxWeight, fallbackWeight),
    special: clampGovernorWeight(defaults.special, minWeight, maxWeight, fallbackWeight),
  };
  if (enabled && buildingAction) {
    weights.housing = clampGovernorWeight(
      buildingAction.housingWeight,
      minWeight,
      maxWeight,
      weights.housing,
    );
    weights.economy = clampGovernorWeight(
      buildingAction.economyWeight,
      minWeight,
      maxWeight,
      weights.economy,
    );
    weights.defense = clampGovernorWeight(
      buildingAction.defenseWeight,
      minWeight,
      maxWeight,
      weights.defense,
    );
    weights.special = clampGovernorWeight(
      buildingAction.specialWeight,
      minWeight,
      maxWeight,
      weights.special,
    );
  }
  const classOrder = BUILD_CLASS_ORDER
    .slice()
    .sort((left, right) => {
      const leftWeight = Number(weights[left] || 0);
      const rightWeight = Number(weights[right] || 0);
      if (rightWeight !== leftWeight) {
        return rightWeight - leftWeight;
      }
      return BUILD_CLASS_ORDER.indexOf(left) - BUILD_CLASS_ORDER.indexOf(right);
    });
  const mineBiasMax = clamp(Number(buildingConfig.mineBiasMax ?? 0), 0, 1);
  const upgradeBiasMax = clamp(Number(buildingConfig.upgradeBiasMax ?? 0), 0, 1);
  const mineBias = enabled && buildingAction && Object.prototype.hasOwnProperty.call(buildingAction, 'mineBias')
    ? clamp(
      normalizeSignedIntent(buildingAction.mineBias, config) * mineBiasMax,
      -mineBiasMax,
      mineBiasMax,
    )
    : 0;
  const upgradeBias = enabled && buildingAction && Object.prototype.hasOwnProperty.call(buildingAction, 'upgradeBias')
    ? clamp(
      normalizeSignedIntent(buildingAction.upgradeBias, config) * upgradeBiasMax,
      -upgradeBiasMax,
      upgradeBiasMax,
    )
    : 0;
  return {
    enabled,
    source: buildingAction ? 'action' : 'default',
    weights,
    classOrder,
    mineBias,
    upgradeBias,
  };
}

// Build contracts-governor telemetry summary.
function buildContractsGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const contractsConfig = governors.contracts && typeof governors.contracts === 'object'
    ? governors.contracts
    : {};
  const enabled = contractsConfig.enabled !== false;
  const contractsAction = action && action.contracts && typeof action.contracts === 'object'
    ? action.contracts
    : null;
  return {
    enabled,
    source: contractsAction ? 'action' : 'default',
    commitIntent: enabled
      && contractsAction
      && Object.prototype.hasOwnProperty.call(contractsAction, 'commitIntent')
      ? normalizeIntent(contractsAction.commitIntent, config, 1)
      : 1,
  };
}

// Build ruins-governor telemetry summary.
function buildRuinsGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const ruinsConfig = governors.ruins && typeof governors.ruins === 'object'
    ? governors.ruins
    : {};
  const enabled = ruinsConfig.enabled !== false;
  const ruinsAction = action && action.ruins && typeof action.ruins === 'object'
    ? action.ruins
    : null;
  return {
    enabled,
    source: ruinsAction ? 'action' : 'default',
    warningDispatchIntent: enabled
      && ruinsAction
      && Object.prototype.hasOwnProperty.call(ruinsAction, 'warningDispatchIntent')
      ? normalizeIntent(ruinsAction.warningDispatchIntent, config, 1)
      : 1,
    mithrilReinforcementIntent: enabled
      && ruinsAction
      && Object.prototype.hasOwnProperty.call(ruinsAction, 'mithrilReinforcementIntent')
      ? normalizeIntent(ruinsAction.mithrilReinforcementIntent, config, 1)
      : 1,
  };
}

// Build underrealm-governor telemetry summary.
function buildUnderrealmGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const underrealmConfig = governors.underrealm && typeof governors.underrealm === 'object'
    ? governors.underrealm
    : {};
  const enabled = underrealmConfig.enabled !== false;
  const underrealmAction = action && action.underrealm && typeof action.underrealm === 'object'
    ? action.underrealm
    : null;
  return {
    enabled,
    source: underrealmAction ? 'action' : 'default',
    surfaceReserveBias: enabled
      && underrealmAction
      && Object.prototype.hasOwnProperty.call(underrealmAction, 'surfaceReserveBias')
      ? normalizeSignedIntent(underrealmAction.surfaceReserveBias, config)
      : 0,
    depthAllocationBias: enabled
      && underrealmAction
      && Object.prototype.hasOwnProperty.call(underrealmAction, 'depthAllocationBias')
      ? normalizeSignedIntent(underrealmAction.depthAllocationBias, config)
      : 0,
    minerMixBias: enabled
      && underrealmAction
      && Object.prototype.hasOwnProperty.call(underrealmAction, 'minerMixBias')
      ? normalizeSignedIntent(underrealmAction.minerMixBias, config)
      : 0,
    haulerMixBias: enabled
      && underrealmAction
      && Object.prototype.hasOwnProperty.call(underrealmAction, 'haulerMixBias')
      ? normalizeSignedIntent(underrealmAction.haulerMixBias, config)
      : 0,
    guardMixBias: enabled
      && underrealmAction
      && Object.prototype.hasOwnProperty.call(underrealmAction, 'guardMixBias')
      ? normalizeSignedIntent(underrealmAction.guardMixBias, config)
      : 0,
  };
}

// Build external-camps-governor telemetry summary.
function buildExternalCampsGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const externalCampsConfig = governors.externalCamps && typeof governors.externalCamps === 'object'
    ? governors.externalCamps
    : {};
  const enabled = externalCampsConfig.enabled !== false;
  const externalCampsAction = action && action.externalCamps && typeof action.externalCamps === 'object'
    ? action.externalCamps
    : null;
  return {
    enabled,
    source: externalCampsAction ? 'action' : 'default',
    militiaSupportIntent: enabled
      && externalCampsAction
      && Object.prototype.hasOwnProperty.call(externalCampsAction, 'militiaSupportIntent')
      ? normalizeIntent(externalCampsAction.militiaSupportIntent, config, 1)
      : 1,
    raiderTributeIntent: enabled
      && externalCampsAction
      && Object.prototype.hasOwnProperty.call(externalCampsAction, 'raiderTributeIntent')
      ? normalizeIntent(externalCampsAction.raiderTributeIntent, config, 1)
      : 1,
  };
}

// Build social-governor telemetry summary.
function buildSocialGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const socialConfig = governors.social && typeof governors.social === 'object'
    ? governors.social
    : {};
  const enabled = socialConfig.enabled !== false;
  const socialAction = action && action.social && typeof action.social === 'object'
    ? action.social
    : null;
  const mediationBiasMax = clamp(Number(socialConfig.mediationBiasMax ?? 0), 0, 1);
  const mentorshipBiasMax = clamp(Number(socialConfig.mentorshipBiasMax ?? 0), 0, 1);
  const accountabilityBiasMax = clamp(Number(socialConfig.accountabilityBiasMax ?? 0), 0, 1);
  const mediationBias = enabled && socialAction && Object.prototype.hasOwnProperty.call(socialAction, 'mediationBias')
    ? clamp(
      normalizeSignedIntent(socialAction.mediationBias, config) * mediationBiasMax,
      -mediationBiasMax,
      mediationBiasMax,
    )
    : 0;
  const mentorshipBias = enabled && socialAction && Object.prototype.hasOwnProperty.call(socialAction, 'mentorshipBias')
    ? clamp(
      normalizeSignedIntent(socialAction.mentorshipBias, config) * mentorshipBiasMax,
      -mentorshipBiasMax,
      mentorshipBiasMax,
    )
    : 0;
  const accountabilityBias = enabled && socialAction && Object.prototype.hasOwnProperty.call(socialAction, 'accountabilityBias')
    ? clamp(
      normalizeSignedIntent(socialAction.accountabilityBias, config) * accountabilityBiasMax,
      -accountabilityBiasMax,
      accountabilityBiasMax,
    )
    : 0;
  return {
    enabled,
    source: socialAction ? 'action' : 'default',
    mediationBias,
    mentorshipBias,
    accountabilityBias,
  };
}

// Build warriors-governor telemetry summary.
function buildWarriorsGovernorSignals(config, action) {
  const aiConfig = (config && config.ai) || {};
  const governors = aiConfig.governors && typeof aiConfig.governors === 'object'
    ? aiConfig.governors
    : {};
  const warriorsConfig = governors.warriors && typeof governors.warriors === 'object'
    ? governors.warriors
    : {};
  const enabled = warriorsConfig.enabled !== false;
  const warriorsAction = action && action.warriors && typeof action.warriors === 'object'
    ? action.warriors
    : null;
  const hasIntent = (field) => Boolean(
    enabled
      && warriorsAction
      && Object.prototype.hasOwnProperty.call(warriorsAction, field),
  );
  const intentOrFallback = (field) => (hasIntent(field)
    ? normalizeIntent(warriorsAction[field], config, 1)
    : 1);
  const trainingIntent = intentOrFallback('trainingIntent');
  const rotationIntent = intentOrFallback('rotationIntent');
  const tournamentRiskIntent = intentOrFallback('tournamentRiskIntent');
  const championChallengeIntent = intentOrFallback('championChallengeIntent');
  const recoveryPriorityIntent = intentOrFallback('recoveryPriorityIntent');
  const trainingIntentThreshold = clamp(Number(warriorsConfig.trainingIntentThreshold ?? 0.5), 0, 1);
  const rotationIntentThreshold = clamp(Number(warriorsConfig.rotationIntentThreshold ?? 0.5), 0, 1);
  const tournamentRiskIntentThreshold = clamp(
    Number(warriorsConfig.tournamentRiskIntentThreshold ?? 0.5),
    0,
    1,
  );
  const championChallengeIntentThreshold = clamp(
    Number(warriorsConfig.championChallengeIntentThreshold ?? 0.5),
    0,
    1,
  );
  const recoveryPriorityIntentThreshold = clamp(
    Number(warriorsConfig.recoveryPriorityIntentThreshold ?? 0.5),
    0,
    1,
  );
  const dominantIntent = [
    { id: 'training', value: trainingIntent },
    { id: 'rotation', value: rotationIntent },
    { id: 'tournamentRisk', value: tournamentRiskIntent },
    { id: 'championChallenge', value: championChallengeIntent },
    { id: 'recoveryPriority', value: recoveryPriorityIntent },
  ]
    .sort((left, right) => {
      if (right.value !== left.value) {
        return right.value - left.value;
      }
      return left.id.localeCompare(right.id);
    })[0].id;
  return {
    enabled,
    source: warriorsAction ? 'action' : 'default',
    trainingIntent,
    rotationIntent,
    tournamentRiskIntent,
    championChallengeIntent,
    recoveryPriorityIntent,
    trainingIntentThreshold,
    rotationIntentThreshold,
    tournamentRiskIntentThreshold,
    championChallengeIntentThreshold,
    recoveryPriorityIntentThreshold,
    trainingApplied: enabled && trainingIntent >= trainingIntentThreshold,
    rotationApplied: enabled && rotationIntent >= rotationIntentThreshold,
    tournamentRiskApplied: enabled && tournamentRiskIntent >= tournamentRiskIntentThreshold,
    championChallengeApplied: enabled && championChallengeIntent >= championChallengeIntentThreshold,
    recoveryPriorityApplied: enabled && recoveryPriorityIntent >= recoveryPriorityIntentThreshold,
    dominantIntent,
  };
}

// Normalize governor intent into 0..1 based on global AI action scaling.
function normalizeIntent(value, config, fallback) {
  const aiConfig = (config && config.ai) || {};
  const minWeight = Number(aiConfig.minWeight ?? 0);
  const maxWeight = Number(aiConfig.maxWeight ?? 1);
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return clamp(Number(fallback || 0), 0, 1);
  }
  if (maxWeight > minWeight) {
    return clamp((numeric - minWeight) / (maxWeight - minWeight), 0, 1);
  }
  return clamp(numeric, 0, 1);
}

// Normalize governor intent into -1..1.
function normalizeSignedIntent(value, config) {
  return clamp(normalizeIntent(value, config, 0.5) * 2 - 1, -1, 1);
}

// Clamp one governor class weight to configured AI ranges.
function clampGovernorWeight(value, minWeight, maxWeight, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  if (maxWeight > minWeight) {
    return clamp(numeric, minWeight, maxWeight);
  }
  return fallback;
}

// Build a compact decision trace used by telemetry explainability rows.
function buildDecisionTrace(state, config) {
  const shortagesRaw = Array.isArray(state && state.lastPriorities) ? state.lastPriorities : [];
  const shortages = shortagesRaw.slice(0, 3).map((entry) => ({
    resource: String(entry && entry.resource || ''),
    score: Number(entry && entry.score || 0),
    ratio: clamp(Number(entry && entry.ratio || 0), 0, 1),
    missing: Math.max(0, Number(entry && entry.missing || 0)),
    current: Math.max(0, Number(entry && entry.current || 0)),
    target: Math.max(0, Number(entry && entry.target || 0)),
    weight: Math.max(0, Number(entry && entry.weight || 0)),
    baseWeight: Math.max(0, Number(entry && entry.baseWeight || 0)),
    boostApplied: entry && entry.boostApplied === true,
    boostSeverity: clamp(Number(entry && entry.boostSeverity || 0), 0, 1),
    boostMultiplier: Math.max(1, Number(entry && entry.boostMultiplier || 1)),
  })).filter((entry) => entry.resource.length > 0);

  const governorSignals = state && state.lastGovernorSignals && typeof state.lastGovernorSignals === 'object'
    ? state.lastGovernorSignals
    : {};
  const jobsGovernor = governorSignals.jobs && typeof governorSignals.jobs === 'object'
    ? governorSignals.jobs
    : {};
  const tradeGovernor = governorSignals.trade && typeof governorSignals.trade === 'object'
    ? governorSignals.trade
    : {};
  const buildingGovernor = governorSignals.building && typeof governorSignals.building === 'object'
    ? governorSignals.building
    : {};
  const contractsGovernor = governorSignals.contracts && typeof governorSignals.contracts === 'object'
    ? governorSignals.contracts
    : {};
  const ruinsGovernor = governorSignals.ruins && typeof governorSignals.ruins === 'object'
    ? governorSignals.ruins
    : {};
  const underrealmGovernor = governorSignals.underrealm && typeof governorSignals.underrealm === 'object'
    ? governorSignals.underrealm
    : {};
  const externalCampsGovernor = governorSignals.externalCamps && typeof governorSignals.externalCamps === 'object'
    ? governorSignals.externalCamps
    : {};
  const socialGovernor = governorSignals.social && typeof governorSignals.social === 'object'
    ? governorSignals.social
    : {};
  const warriorsGovernor = governorSignals.warriors && typeof governorSignals.warriors === 'object'
    ? governorSignals.warriors
    : {};
  const jobs = Array.isArray(state && state.jobs) ? state.jobs : [];
  const jobsByType = {};
  for (const job of jobs) {
    const type = String(job && job.type || 'other');
    jobsByType[type] = Number(jobsByType[type] || 0) + 1;
  }
  const worldEvent = state && state.worldEvents && state.worldEvents.active
    ? state.worldEvents.active
    : null;
  const tick = Math.max(0, Number(state && state.tick || 0));
  const worldEventTicksLeft = worldEvent
    ? Math.max(
      0,
      Number(worldEvent.expiresAt || 0) > 0
        ? Number(worldEvent.expiresAt || 0) - tick
        : Number(worldEvent.ticksRemaining || 0),
    )
    : 0;
  const socialConfig = config && config.population && config.population.socialDrama
    ? config.population.socialDrama
    : {};
  const social = state && state.social && typeof state.social === 'object'
    ? state.social
    : null;
  const socialEnabled = Boolean(
    social
    && social.enabled === true
    && socialConfig.enabled !== false,
  );
  const incidentsConfig = socialConfig && socialConfig.incidents && typeof socialConfig.incidents === 'object'
    ? socialConfig.incidents
    : {};
  const socialIntervalTicks = Math.max(
    1,
    Number(incidentsConfig.intervalTicks || socialConfig.tickInterval || 12),
  );
  const socialRecencyWindow = Math.max(1, socialIntervalTicks * 4);
  const socialLastIncidentTick = socialEnabled
    ? Math.max(0, Number(social.lastIncidentTick || 0))
    : 0;
  const socialIncidentRecency = socialEnabled && socialLastIncidentTick > 0
    ? clamp(1 - Math.max(0, tick - socialLastIncidentTick) / socialRecencyWindow, 0, 1)
    : 0;
  const context = {
    weather: state && state.weather && state.weather.type ? String(state.weather.type) : 'clear',
    raidActive: Boolean(state && state.raid && state.raid.active === true),
    raidTicksLeft: Math.max(0, Number(state && state.raid && state.raid.ticksRemaining || 0)),
    worldEventActive: Boolean(worldEvent),
    worldEventLabel: worldEvent && worldEvent.label ? String(worldEvent.label) : '',
    worldEventPhase: worldEvent && worldEvent.phase ? String(worldEvent.phase) : '',
    worldEventTicksLeft,
    festivalActive: Boolean(state && state.festival && state.festival.active === true),
    contractActive: Boolean(state && state.contracts && state.contracts.active === true),
    socialCohesion: socialEnabled ? clamp(Number(social.cohesion || 0), 0, 1) : 0,
    socialConflictPressure: socialEnabled ? clamp(Number(social.conflictPressure || 0), 0, 1) : 0,
    socialMentorshipCoverage: socialEnabled ? clamp(Number(social.mentorshipCoverage || 0), 0, 1) : 0,
    socialGrudgeLoad: socialEnabled ? clamp(Number(social.grudgeLoad || 0), 0, 1) : 0,
    socialIncidentRecency,
  };

  return {
    tick,
    governors: {
      jobsSource: jobsGovernor.source === 'action' ? 'action' : 'default',
      tradeSource: tradeGovernor.source === 'action' ? 'action' : 'default',
      buildingSource: buildingGovernor.source === 'action' ? 'action' : 'default',
      contractsSource: contractsGovernor.source === 'action' ? 'action' : 'default',
      ruinsSource: ruinsGovernor.source === 'action' ? 'action' : 'default',
      underrealmSource: underrealmGovernor.source === 'action' ? 'action' : 'default',
      externalCampsSource: externalCampsGovernor.source === 'action' ? 'action' : 'default',
      socialSource: socialGovernor.source === 'action' ? 'action' : 'default',
      warriorsSource: warriorsGovernor.source === 'action' ? 'action' : 'default',
      jobsTop: Array.isArray(jobsGovernor.top)
        ? jobsGovernor.top.slice(0, 2).map((entry) => ({
          resource: String(entry && entry.resource || ''),
          weight: Math.max(0, Number(entry && entry.weight || 0)),
        })).filter((entry) => entry.resource.length > 0)
        : [],
      buildingClassOrder: Array.isArray(buildingGovernor.classOrder)
        ? buildingGovernor.classOrder.slice(0, 4).map((name) => String(name || '')).filter(Boolean)
        : [],
      tradeReserveBias: Number(tradeGovernor.reserveRatioBias || 0),
      tradeContestIntent: clamp(Number(tradeGovernor.contestIntent || 0), 0, 1),
      tradeOpportunityIntent: clamp(Number(tradeGovernor.opportunityIntent || 0), 0, 1),
      contractCommitIntent: clamp(Number(contractsGovernor.commitIntent || 0), 0, 1),
      ruinsWarningDispatchIntent: clamp(Number(ruinsGovernor.warningDispatchIntent || 0), 0, 1),
      ruinsMithrilReinforcementIntent: clamp(Number(ruinsGovernor.mithrilReinforcementIntent || 0), 0, 1),
      underrealmSurfaceReserveBias: clamp(Number(underrealmGovernor.surfaceReserveBias || 0), -1, 1),
      underrealmDepthAllocationBias: clamp(Number(underrealmGovernor.depthAllocationBias || 0), -1, 1),
      underrealmMinerMixBias: clamp(Number(underrealmGovernor.minerMixBias || 0), -1, 1),
      underrealmHaulerMixBias: clamp(Number(underrealmGovernor.haulerMixBias || 0), -1, 1),
      underrealmGuardMixBias: clamp(Number(underrealmGovernor.guardMixBias || 0), -1, 1),
      buildMineBias: Number(buildingGovernor.mineBias || 0),
      buildUpgradeBias: Number(buildingGovernor.upgradeBias || 0),
      militiaSupportIntent: clamp(Number(externalCampsGovernor.militiaSupportIntent || 0), 0, 1),
      raiderTributeIntent: clamp(Number(externalCampsGovernor.raiderTributeIntent || 0), 0, 1),
      socialMediationBias: clamp(Number(socialGovernor.mediationBias || 0), -1, 1),
      socialMentorshipBias: clamp(Number(socialGovernor.mentorshipBias || 0), -1, 1),
      socialAccountabilityBias: clamp(Number(socialGovernor.accountabilityBias || 0), -1, 1),
      warriorTrainingIntent: clamp(Number(warriorsGovernor.trainingIntent || 0), 0, 1),
      warriorRotationIntent: clamp(Number(warriorsGovernor.rotationIntent || 0), 0, 1),
      warriorTournamentRiskIntent: clamp(Number(warriorsGovernor.tournamentRiskIntent || 0), 0, 1),
      warriorChampionChallengeIntent: clamp(Number(warriorsGovernor.championChallengeIntent || 0), 0, 1),
      warriorRecoveryPriorityIntent: clamp(Number(warriorsGovernor.recoveryPriorityIntent || 0), 0, 1),
      warriorTrainingIntentThreshold: clamp(Number(warriorsGovernor.trainingIntentThreshold || 0.5), 0, 1),
      warriorRotationIntentThreshold: clamp(Number(warriorsGovernor.rotationIntentThreshold || 0.5), 0, 1),
      warriorTournamentRiskIntentThreshold: clamp(
        Number(warriorsGovernor.tournamentRiskIntentThreshold || 0.5),
        0,
        1,
      ),
      warriorChampionChallengeIntentThreshold: clamp(
        Number(warriorsGovernor.championChallengeIntentThreshold || 0.5),
        0,
        1,
      ),
      warriorRecoveryPriorityIntentThreshold: clamp(
        Number(warriorsGovernor.recoveryPriorityIntentThreshold || 0.5),
        0,
        1,
      ),
      warriorTrainingApplied: warriorsGovernor.trainingApplied === true,
      warriorRotationApplied: warriorsGovernor.rotationApplied === true,
      warriorTournamentRiskApplied: warriorsGovernor.tournamentRiskApplied === true,
      warriorChampionChallengeApplied: warriorsGovernor.championChallengeApplied === true,
      warriorRecoveryPriorityApplied: warriorsGovernor.recoveryPriorityApplied === true,
      warriorDominantIntent: warriorsGovernor.dominantIntent
        ? String(warriorsGovernor.dominantIntent)
        : '-',
    },
    shortages,
    jobs: {
      total: jobs.length,
      byType: jobsByType,
    },
    context,
    drivers: buildDecisionDrivers(shortages, context, governorSignals),
  };
}

// Build ranked decision drivers so telemetry can explain top pressures quickly.
function buildDecisionDrivers(shortages, context, governorSignals) {
  const drivers = [];
  const shortageList = Array.isArray(shortages) ? shortages : [];
  for (const shortage of shortageList) {
    const resource = String(shortage && shortage.resource || '');
    if (!resource) {
      continue;
    }
    drivers.push({
      key: `shortage:${resource}`,
      label: `Shortage ${resource}`,
      kind: 'shortage',
      score: Math.max(0, Number(shortage && shortage.score || 0)),
    });
  }

  const weatherType = context && context.weather ? String(context.weather) : 'clear';
  const weatherScore = scoreWeatherPressure(weatherType);
  if (weatherScore > 0) {
    drivers.push({
      key: `weather:${weatherType}`,
      label: `Weather ${weatherType}`,
      kind: 'weather',
      score: weatherScore,
    });
  }

  if (context && context.raidActive) {
    const ticksLeft = Math.max(0, Number(context.raidTicksLeft || 0));
    drivers.push({
      key: 'raid:active',
      label: ticksLeft > 0 ? `Raid active (${ticksLeft}t left)` : 'Raid active',
      kind: 'raid',
      score: 1,
    });
  }

  if (context && context.worldEventActive) {
    const label = String(context.worldEventLabel || 'World event');
    drivers.push({
      key: 'world_event:active',
      label,
      kind: 'world_event',
      score: 0.7,
    });
  }

  const socialPressureScore = scoreSocialPressure(context);
  if (socialPressureScore > 0) {
    const cohesion = Math.round(clamp(Number(context.socialCohesion || 0), 0, 1) * 100);
    const conflict = Math.round(clamp(Number(context.socialConflictPressure || 0), 0, 1) * 100);
    const grudge = Math.round(clamp(Number(context.socialGrudgeLoad || 0), 0, 1) * 100);
    const incident = Math.round(clamp(Number(context.socialIncidentRecency || 0), 0, 1) * 100);
    drivers.push({
      key: 'social:pressure',
      label: `Social pressure (coh ${cohesion}% / conf ${conflict}% / grd ${grudge}% / rec ${incident}%)`,
      kind: 'social',
      score: socialPressureScore,
    });
  }

  const signals = governorSignals && typeof governorSignals === 'object' ? governorSignals : {};
  const jobsSource = signals.jobs && signals.jobs.source === 'action';
  const tradeSource = signals.trade && signals.trade.source === 'action';
  const buildingSource = signals.building && signals.building.source === 'action';
  const contractsSource = signals.contracts && signals.contracts.source === 'action';
  const ruinsSource = signals.ruins && signals.ruins.source === 'action';
  const underrealmSource = signals.underrealm && signals.underrealm.source === 'action';
  const externalCampsSource = signals.externalCamps && signals.externalCamps.source === 'action';
  const socialSource = signals.social && signals.social.source === 'action';
  const warriorsSource = signals.warriors && signals.warriors.source === 'action';
  const actionDrivenCount = Number(jobsSource)
    + Number(tradeSource)
    + Number(buildingSource)
    + Number(contractsSource)
    + Number(ruinsSource)
    + Number(underrealmSource)
    + Number(externalCampsSource)
    + Number(socialSource)
    + Number(warriorsSource);
  if (actionDrivenCount > 0) {
    drivers.push({
      key: 'governor:action',
      label: `Policy action envelope (${actionDrivenCount}/9)`,
      kind: 'policy',
      score: 0.45 + actionDrivenCount * 0.1,
    });
  }

  return drivers
    .sort((left, right) => Number(right.score || 0) - Number(left.score || 0))
    .slice(0, 4);
}

// Score social pressure for explainability ranking.
function scoreSocialPressure(context) {
  const safe = context && typeof context === 'object' ? context : {};
  const cohesion = clamp(Number(safe.socialCohesion || 0), 0, 1);
  const conflict = clamp(Number(safe.socialConflictPressure || 0), 0, 1);
  const mentorship = clamp(Number(safe.socialMentorshipCoverage || 0), 0, 1);
  const grudge = clamp(Number(safe.socialGrudgeLoad || 0), 0, 1);
  const incidentRecency = clamp(Number(safe.socialIncidentRecency || 0), 0, 1);
  const pressure = clamp(
    conflict * 0.5
      + grudge * 0.3
      + incidentRecency * 0.2
      + (1 - cohesion) * 0.14
      - mentorship * 0.08,
    0,
    1.2,
  );
  if (pressure < 0.2) {
    return 0;
  }
  return pressure;
}

// Score weather pressure for explainability ranking.
function scoreWeatherPressure(type) {
  const key = String(type || 'clear');
  if (key === 'storm') {
    return 0.9;
  }
  if (key === 'drought') {
    return 0.85;
  }
  if (key === 'cold') {
    return 0.8;
  }
  if (key === 'rain') {
    return 0.35;
  }
  return 0;
}

module.exports = { stepState };
