# Agent Guidelines (NodeDwarves)

This file defines how to implement new features in a consistent, stable way.

## Core principles

- Prefer stability and long-term equilibrium over short-term spikes.
- Keep logic explicit and readable; avoid hidden behavior.
- Use config-driven tuning for all gameplay parameters.
- Favor gather-first economy; build structures only when shortages justify them.
- Keep the simulation deterministic enough for training comparison.
- Use one cached headless benchmark baseline in `benchmark_cache/` for all report-to-report comparisons.
- Refresh the cached baseline automatically whenever benchmark profile metadata changes (config hash, ticks, seeds, resources, width, or height).
- Avoid rerunning a baseline inside every candidate benchmark run when a cached baseline can be reused.
- Continuously improve model intelligence and learning capability in measured, stable steps.
- Validate every substantial change with dedicated short-run and long-run checks, and include explicit model non-regression tests before considering the change complete.
- Prefer reliability over speed: there is no rush to finish runs quickly when quality evidence is still missing.
- Spend machine time in two steps: test every change first on a reduced subset (mid-game snapshots with short
  runs, or only the games that reach the phase under study, e.g. `solidity_probe.js --seeds`), and validate on a
  complete set of games (set D plus fresh games) only when the reduced test is promising. When a change cannot be
  tested on a reduced subset, run the complete set straight away.
- When implementation details are unclear, ask for clarifications before coding changes.
- The main Markdown files are `README.md` (product overview, quick start,
  controls, essential commands; technical but playful, with emojis), `AGENTS.md` (these rules),
  `DEVELOPMENT.md` (game specification, where the game stands, measurement protocol, open steps, tuning
  surface, evidence rows and decision log) and
  `TRAINING.md` (the training guide: routine, commands, console output and how to read it, hardware,
  theory and best practices; keep it aligned with `ai:train`'s output and the `ai.training` settings).
  Other Markdown files may be added when they serve a lasting purpose (today `PROPOSALS.md`, design proposals,
  `TRADE.md`, the trade and money analysis, `BALANCE.md`, labour and the game's balance, `LIFE_SIM.md`, the
  life-sim sandbox analysis, and `DESKTOP.md`, the plan for the native desktop window);
  each is listed in the project structure below. A design document whose plan is built and released is archived
  in git (deleted, with its last commit named below and in `DEVELOPMENT.md`), and its open remainder moves to an
  open step in `DEVELOPMENT.md`. Measurements and evidence still go to `DEVELOPMENT.md`, and
  scripts write JSON reports.
- Every simulation, reward, action/observation or training-recipe change is measured with the
  `DEVELOPMENT.md` protocol and recorded there (evidence row + decision log) in the same change set.
- Four documents are archived in git: `STRATEGY.md` (2026-12-03, `git show 350f27d:STRATEGY.md`, E1-E121 and
  the game v2 plans), `EVIDENCE.md` (2026-12-05, `git show e7c6c35:EVIDENCE.md`, E122-E157, the Explorers'
  Guild plan and the full decision log to v3.3.0), `FISHING.md` (2026-12-12, `git show 19a7d4a:FISHING.md`,
  fishing, the sea, salt, coastal water, weirs, ice and swimming, built in games 3.6.0 and 3.7.0) and `LODE.md`
  (2026-12-12, `git show 19a7d4a:LODE.md`, the lode Age end, built in game 3.8.0). Tags such as
  `STRATEGY.md G1 V3`, `E69` or `plan X` point to the first, `EVIDENCE.md E<n>` or `EVIDENCE.md 6.1` to the
  second, `FISHING.md 13` or `FISHING.md 14.4` to the third and `LODE.md 13.2` to the fourth, in this file and in
  code comments; new evidence rows in `DEVELOPMENT.md` continue from E158.
- Update `README.md` only for player-facing or command changes; keep formulas and numbers in `DEVELOPMENT.md`.
- Keep the project structure below, README's Project layout and the files on disk aligned whenever
  files or folders are added, renamed, moved or removed.
- Always write documentation in English.
- Commits and git commands carry no AI attribution: no `Co-Authored-By` trailer, "generated with" note or tool
  reference in commit messages, tags or PR texts; the author is the repository owner.
- Reports to the user: every technical analysis or step report (experiment results, verdicts, measurements,
  changes made) ends with a short plain-language summary (a few sentences, no jargon, in the user's
  language) that says what happened, what it means and what comes next.

## Project structure

- Keep this section always aligned with the real repository layout: one heading per folder, one entry per file
  worth knowing.

### Top level

- `app.js`: entrypoint and main loop.
- `config.json`: single source of truth for tunables.
- `.nvmrc`: the pinned Node.js major (26), kept equal to `package.json` `engines.node` (E89).
- `README.md`: product overview, quick start, controls and essential commands.
- `AGENTS.md`: contributor and agent guidelines.
- `DEVELOPMENT.md`: game specification, where the game stands (v3.8.0), measurement protocol, a summary of what is known, open steps, tuning surface, evidence rows from E158 and decision log (replaced `EVIDENCE.md`, archived at commit e7c6c35, which had replaced `STRATEGY.md`, archived at commit 350f27d).
- `TRAINING.md`: training guide: routine, npm commands, annotated console output, hardware auto-sensing, theory and best practices.
- `PROPOSALS.md`: design proposals to make the game more stimulating (threats that answer the colony's play, economic pressure, choices that matter), each with how it would be measured; ideas, not decisions: an adopted proposal becomes an open step in `DEVELOPMENT.md`.
- `TRADE.md`: design analysis for trade and money in the Classic colony (a treasury in coins, prices from scarcity, abstract towns beyond the map's edge, the colony's caravans and ships, automatic routes run by the council, work for export, what wealth buys, the merchant house's ranks, wealth drawing raiders, households and wages as an optional last stage), with the game's evidence (a survey of today's trade and surpluses), real-world sources, its impacts on the current game, the look, a config sketch, code and measurement plans, staged order and the user's open decisions; ideas, not decisions.
- `BALANCE.md`: labour and balance analysis (what a dwarf is worth): the labour sinks in the code and their caps, a census of real games by caste and job, the family lever's arms (fewer, council, more births), why half the colony stands idle and more dwarves do not end the Age sooner, what a balanced game would look like with proposed measures, proposals B1-B6, a measurement plan, the user's decisions and risks; ideas, not decisions.
- `LIFE_SIM.md`: design analysis for turning the Classic colony into a life-sim sandbox without long training runs (the player as the colony's author and ancestor with expressive verbs, never the policy's competitor; three rings keeping the measured game safe): the theory (story generators, self-determination, software toys, a camera for attachment), the story material the game already holds and a survey of lives, families and generations, then eight sections (the House, a family named and followed across generations, steered by a family plan and a few cards; the Annals, a start-menu hall of every colony and Age; private life, wants, aspirations, leisure and moods; the Ancestors' Spirit, gifts and sandbox trials; the Forge, a world and rules editor with storytellers and share codes; the Merchants of `TRADE.md`; the Colony Lab; the Seven Kingdoms reborn without training, one whole Classic realm among six abstract neighbours plugged into the existing market and diplomacy, with the player's diplomacy and rivals' characters), how they fit together, a config sketch, code and measurement plans, staged order and the user's decisions of 2026-12-12 (the order of the sections, thirteen of fifteen design decisions; open step 21 in `DEVELOPMENT.md`).
- `DESKTOP.md`: plan for the native desktop window (solution B, the user's choice of 2026-12-12): an Electron app drawing the game cell by cell with WebGL in two layers (the world, zoomed and panned by a camera, and the interface at its own size) with the font embedded and the mouse; today's facts (the world as large as the terminal at founding, the measured 190x60 game, frames as ANSI strings, the IO points), the target architecture (main process, the game in a utility process, a renderer that never imports game code, frames as transferred typed arrays), the screen model shared with the terminal, ten steps in order with what done means for each, the flow every step follows, risks, tests and measurements (the render fingerprint keeping the terminal byte for byte), the key map and the user's open decisions; a plan, adopted as `DEVELOPMENT.md` open step 20.
- `locales/`: one folder per language (`en`, `it`), one JSON file per namespace (`menu`, `content`, `calendar`, `hud`, `legend`, `panels`, `notices`, `guild`, `report` (Colony Report), `telemetry` (Warrior League and Technical rows), `events` (event texts translated at draw time), `lore` (the dwarf sheet's lore pools), `lens` (the lens panel)); `en` holds every key the code uses, other languages every English key plus the config-driven ones.
- `ai_server.js`: JS inference bridge for training.

### `src/`: shared modules and the stable wrappers

- `src/config.js`: config loader and its guards: `hasConfigPath`, `unknownOverridePaths` (override paths config.json does not hold) and `applyConfigSets` (strict `path=value` sets, used by the probes' `--set`).
- `src/i18n.js`: interface translations (presentation only): `t(config, key, params, fallback)` looks keys up in `locales/<language>/<namespace>.json` for `display.language`, with `{placeholders}`, `_one`/`_other` plurals and English as the source and fallback; config-driven labels (options, scenarios, difficulty tiers, guild missions) stay English in `config.json` and are translated by id with that text as fallback; never read by the simulation, saves, training or exports.
- `src/simulation.js`: thin wrapper for `src/simulation/index.js`.
- `src/state.js`: thin wrapper for `src/state/index.js`.
- `src/render.js`: thin wrapper for `src/render/index.js`.
- `src/runtime.js`: terminal sizing and layout.
- `src/chronicle_export.js`: deterministic safe-path Markdown/JSON Chronicle serialization and export.
- `src/terminal.js`: terminal helpers; interactive runs draw on the alternate screen, left on every exit so the player's console comes back untouched.
- `src/ai_policy.js`: thin wrapper for `src/ai/policy.js`.
- `src/utils.js`: shared helpers.

### `src/session/`: game sessions, saves, versions and preferences

- `src/session/game_session.js`: scenario resolution, interactive session creation and resumable AI/tick cadence.
- `src/session/session_random.js`: serializable scoped gameplay PRNG, isolated from exports, training and benchmarks.
- `src/session/persistence.js`: versioned integrity-checked session graph saves (compatibility by game version; the code fingerprint and Node.js major are kept for diagnosis only), upgrade on load, atomic replacement, backup recovery (a checkpoint this process wrote or loaded, still unchanged on disk, becomes the backup by a hard link, without being read again), deletion of one colony at the player's request (its checkpoint and backup only, save-named files in the save folder only) and the read-only colony preview (mini-map, population trend, stores, season) stored in each save summary.
- `src/session/game_version.js`: the game version (`package.json` `version`, shown on the start screen and save cards), ordered save migrations, missing-config defaults filled on every load and the pinned saved-session shape (`SESSION_SHAPE`).
- `src/session/preferences.js`: player menu options (`startup.options`): validated paths under `display.`, `persistence.` and `startup.` only, stored in `saves/preferences.json` and applied to the base config (display paths also to loaded colonies, where an option never chosen takes the default config's value, after `refreshPresentation` gives them the current palettes, map effects and map glyphs); the chosen map glyph set applied on top (`glyph_set.js`); never gameplay.
- `src/session/glyph_set.js`: map glyph sets (`display.glyph_set`, an Options choice, E254): the config's own glyphs are the extended set (trees, houses, shaded mountains, arched hills, rounded river and road bends, drawn by the shipped DejaVu Sans Mono, `display.font`); a set of `display.glyph_sets` overrides glyph paths under `display.` and `symbols.` only, a value of the same type only (`classic`: the CP437 characters every terminal shows, the stippled rock off); `applyGlyphSet`, `refreshGlyphs` (a loaded colony takes the current config's glyphs on every path a set names) and `syncTerrainGlyphs` (the terrain's glyph table kept in the state follows the config); presentation only.

### `src/identity/`: dwarf, clan and place identities and lore

- `src/identity/dwarf_identity.js`: shared deterministic dwarf identity resolver and named-event formatter with
  bounded caches, historical snapshot lookup, collision disambiguation, and explicit fallbacks.
- `src/identity/place_identity.js`: bounded authoritative registry for deterministic place names, compact
  labels, coordinates, and event/UI location lookup; `colonyName` (the founding village's name, for the export's title).
- `src/identity/clans.js`: clan helpers and weighted clan distribution.
- `src/identity/dwarf_lore.js`: deterministic lore seed and generation for identity, inspect, and narrative consumers.

### `src/simulation/`: the engine and its plumbing

- `src/simulation/`: simulation systems grouped by theme in `economy/`, `land/`, `people/`, `culture/`, `conflict/`,
  `council/`, `guild/` and `narrative/`; the engine plumbing below stays at the top.
- `src/simulation/index.js`: simulation orchestrator.
- `src/simulation/tick_config_cache.js`: per-tick, deep-frozen memo for pure config normalizers (warriors, temple stages) and the tick-scope flag that lets the Story Director skip re-repairing an already normalized story; active only inside `stepState`.
- `src/simulation/random_streams.js`: per-subsystem random streams (STRATEGY.md G1 V0a): each system of a tick draws from its own stream reseeded from (game seed, system, tick), only the seed is saved.
- `src/simulation/map_layers.js`: game v2 map layers (STRATEGY.md G1 V0d): flat typed arrays in `state.mapLayers` (elevation, water distance, and the fertility, irrigation, forest, herd-route and pasture layers of later components), rebuilt when the terrain changes; `getYear`.
- `src/simulation/modifier_ledger.js`: named, bounded multiplier stacks for gather yield, need decay, birth chance and raid chance (STRATEGY.md R3), with the latest breakdown in `state.modifierLedger` for the Colony Report.

### `src/simulation/economy/`: work, structures, roads, villages, water and trade

- `src/simulation/economy/road_routing.js`: pure destination-progress, terrain, crowd and ordinary-cost guards for road-step substitution.
- `src/simulation/economy/v2_tasks.js`: game v2 task framework (STRATEGY.md G1): systems register providers whose work (sowing, harvesting, tilling, herding, ...) becomes visible dwarf jobs of type `task`; `assignV2Tasks` (nearest idle dwarf, priority order, a provider's optional `start` hook able to refuse the task), `processTaskJob` (walk, work, complete) and the read-only `openTaskCount` (tasks demanded that nobody holds); the providers offer their work in the fixed `PROVIDER_ORDER` (a new provider must be added there, checked by the architecture contract), never in the order their modules happened to load.
- `src/simulation/economy/food_trade.js`: game v2 rare and costly food trade (STRATEGY.md G1 V13) for merchants and trade camps.
- `src/simulation/economy/outposts.js`: game v2 expansion (STRATEGY.md G1 V11): outposts founded by decision when land capacity runs short (`outposts.expansion` lever path), best fertile valley far from settlements, outpost hall built as a task, then `villages.foundVillage` (the only way a new village is founded).
- `src/simulation/economy/village_shape.js`: village shapes (`villages.shape`, on since E186): houses fill a shape of their village's own (an axis along the open land, elongation, lobes, a ragged edge, display-space distances, no house on water, marsh or scarp) instead of Manhattan rings; the cell order a pure cached function of the world seed, the centre, the open land around it (the key holds the land axis, E191), the map size and the settings, never `Math.random`.
- `src/simulation/economy/work_plan.js`: game v2 work plan (STRATEGY.md G1, E69), the colony's job assignment (`planWork`, called by the orchestrator; the job helpers it uses are in `jobs.js`): one hunger signal (caste levy), houses first (with `structures.house.upgradeFirstAt`, off at 0, a village with that many houses standing or being built raises one of them, lowest level first, before it builds another), then v2 construction (wells and latrines also under the levy, `workPlan.levyWorks`), mine/logging/brewery work in shifts, brewing and surplus builds only when food and water are safe, spare builders work the mines deep enough for rare drops while the ruins or artifacts are unfinished (`workPlan.rareMinerals`, Q2), surplus upgrades in advance order while rare minerals are still needed (`workPlan.upgradeOrder` `advance`: `advanceStructures` first, `climbStructures` raising their highest structure, Q3), peacetime guards gather materials; with the lode Age end (`workPlan.lodeMining`, on since E228) the mines are worked whatever the stone while food and water are safe, spare builders mine and the mines are raised first (`lodeMining.upgrades` `mines`; `advance` keeps the armory and the mithril forge first, E233).
- `src/simulation/economy/water_works.js`: game v2 water works (STRATEGY.md G1): wells planned from water capacity (demography `potentialWaterPerTick`), dug as tasks near the village core (sites within `siteRadius` of a village, then out to `maxSiteRadius` 25 once none is left, E151), each tapping a water node, a waiting well's materials gathered up to its cost (`gatherCost`, read by `work_plan.js`) and paid when a builder takes it (`payAtStart`), both off (E176); `waterWorks.enabled`.
- `src/simulation/economy/production_ledger.js`: production ledger (STRATEGY.md G0): per-tick books of food, water, beer and meal by source and use, one-year supply average and food/drink sufficiency (supply / need, the need pace averaged over the same year with season and weather), read-only, in `state.production` and the Colony Report.
- `src/simulation/economy/seafaring.js`: the sea's work (`FISHING.md` 13, `fishing.boats`, `fishing.lighthouse`, `salt`, on since game 3.6.0, off on the World map's holds): the fishing hamlet handed to the outpost planner (`reason: 'fishing'`), jetties and their boats built as `sail` tasks, crews of three sailing to the coastal grounds or beyond the map's edge, loss risk per trip by the weather (cut by a lit lighthouse within reach and the crew's experience) with the crew drowned (`drowning`, avoidable), boat wear, the lighthouse burning wood, salt pans raked as `saltworks` tasks; `seaDistance` (steps to the sea, cached by the terrain); own random stream.
- `src/simulation/economy/salt.js`: the salt store (`FISHING.md` 14.2, kept in `state.seaWorks.salt`): `saltStock`, `addSalt` (the pans' salt and, with `salt.rock`, the mines' rock salt), `takeSalt` (the granaries' salting of meat and cheese, `salt.preserve`, and the herds' licks, `salt.herds`), the herds' half-year reserve the curers leave in store; pure bookkeeping, RNG-free.
- `src/simulation/economy/lode.js`: the lode (`LODE.md`, `endgame.trigger` `lode`, on since E228 with the reserve split by layer, `surfaceShare` 0.5): the mountain's ore as one account (`state.lode`, only with the lode on): `addOre` books every unit of weighed ore mined (`endgame.lode.weights`: the surface mines and the Underrealm's nodes, rare drops and prospection; stone never) against a fixed `reserve`, by source; `lodeWorkedOut` ends the Age at `endShare`; pure bookkeeping, RNG-free.; `lodeView` (read-only: the way to the Age's end, the surface veins and the ore from below) for the dashboard, the Colony Report and the lens; the Event Log tells when the surface veins run dry and, in the new Age's log, that the lode was worked out (`endgame.js`, `endgame_events.js`); colonies saved before game 3.8.0 keep the artifacts' Age end (`game_version.js`)
- `src/simulation/economy/coastal_water.js`: fresh water on the coast (`coastalWater`, on since game 3.6.0, off on the World map's holds): the fresh-water lens under the wells near the sea (salinity rising with what is drawn, `node.drawn`, falling with rain; a brackish well left alone until it recovers), rain cisterns (water nodes of source `cistern` filled only in rain and storms, skipped by the nodes' regrowth) and the still (wood into water when water in store runs short), built and worked as `coastal` tasks.

### `src/simulation/land/`: farming, herds, hunting, food stores, forests and climate

- `src/simulation/land/terrain_targets.js`: the terrain tile a gatherer heads for (`pickTerrainResourceTarget`: sampled from the terrain index, tiles on cooldown, claimed, depleted or below the logging floor left out; the quickest to reach on foot by the travel times of `people/movement.js`, straight lines when no travel field can be built); split from `land/terrain.js`, whose tile queries need no movement code.
- `src/simulation/land/agriculture.js`: game v2 farming (STRATEGY.md G1 V1): fields on fertile/plain land planned from the yearly need and tilled as tasks, spring sowing, weather-driven growth, autumn harvest into the `harvestYield` ledger quantity, summer tending tasks (`agriculture.tend`, W2: an untended field yields `untendedYield`, off with `workTicks` 0), fertility and fallow on the map layers, rain-fed share plus irrigation, clearing forest for fields when no farmland is left in reach (`agriculture.clearing`), fields in the villages' blocks (`agriculture.districts`) and field levels raised by `raise` tasks (`agriculture.levels`, the named factor `level`), all three on since E186.
- `src/simulation/land/field_districts.js`: field districts (`agriculture.districts`, on since E186): ordered rectangular blocks of fields per village on its best farmland, filled row by row, a free lane around each that houses and other buildings leave alone (read by `isBuildableCell`), the next block reserved ahead; RNG-free.
- `src/simulation/land/canals.js`: game v2 irrigation canals (STRATEGY.md G1 V2): projects planned outwards from water or a canal tip towards the dry fertile ground they would irrigate most, dug tile by tile as `dig` tasks, irrigation through agriculture `refreshIrrigation`, yearly wear and `repair` tasks.
- `src/simulation/land/herding.js`: game v2 herding (STRATEGY.md G1 V3): farms with herds grazing the pasture-capacity layer (logistic growth, overgrazing and recovery), produce brought in by `tend` tasks, summer hill pastures driven `up` and `down`, winter losses for herds left up; planner for a share of the food need.
- `src/simulation/land/hunting.js`: game v2 hunting (STRATEGY.md G1 V4): least-cost migration routes across the map with a regrowing wild stock, seasonal route herds, lodges next to routes whose hunters wait for approaching herds and take up to the hunting-intensity share (`hunting.intensity` lever path), experience-reduced death risk; with `hunting.ranges.enabled` (on since E196, off on the World map's holds) the herds live on summer and winter ranges all year (residents, logistic growth towards a carrying capacity from the ranges' calm, harsh-winter losses, ambushes at the ranges, the intensity as a yearly quota per route).
- `src/simulation/land/fish_stocks.js`: fish bodies (`FISHING.md` 13): lakes, rivers (8-connected and joined across the marshes they cross), the sea and the offshore grounds beyond the map's edge found once per terrain (cached), each with its carrying capacity from its area and depth, growth rate and river run; logistic growth; pure, no random draw.
- `src/simulation/land/fishery.js`: fishing (`fishing.enabled`, on since game 3.6.0, off on the World map's holds): the yearly stock books (spring growth, winterkill, runs, the quota as `intensity` of the stock), fishing huts on lakes and rivers built and fished as `fish` tasks, catches falling with the stock, fresh fish eaten at once and the rest cured at landing (salt, drying or smoking) into the provisions, spoilage, the fish landed taken off the fields' plan (`maxShare`), `fishCapacityPerTick` for demography; booked as the ledger's `fishery` source; fished treasures (`fishing.treasure`, off: crates, chests and the ancestors' coffer hauled up now and then by huts and boats, more often after a storm, booked into the stores and the Event Log, `haulTreasure`).
- `src/simulation/land/weirs.js`: river weirs (`fishing.weirs`, `FISHING.md` 14.4, on since game 3.7.0, off on the World map's holds): wattle fences across a river with a run (`state.fishery.weirs`, not buildings), at most one for every `riverCells` cells and `spacing` apart near a village, their traps filling by themselves from the passing runs (sharing the run's share with the huts) and a little between runs, emptied and mended as `weir` tasks, broken by storms in the flood seasons; the glyph points downstream (`downstreamSide`, from the elevation layer); own random stream.
- `src/simulation/land/ice.js`: ice, fords and swimming (`waterCrossing`, `FISHING.md` 14.3, on since game 3.7.0, off on the World map's holds), pure: the settings, frozen seasons, thin ice at the ends of the frost, the extra ticks to ford a river or swim a lake (none on the ice), bridges walked dry; read by the moves, the travel fields, the risk roll, the map and the lens.
- `src/simulation/land/wild_ranges.js`: the wild herds' seasonal ranges (E195), pure and shared by `hunting.js` and the map's `wild_herds.js`: the quiet field (steps from buildings, roads, camps and the farms' summer pastures), each route's summer and winter range site with its resting place and calm; no cache, no random draw.
- `src/simulation/land/preservation.js`: game v2 food preservation (STRATEGY.md G1 V5): fresh-food and provisions spoilage, granaries (sites within `plan.siteRadius` of the village, then out to `plan.maxSiteRadius` 25 once none is left, E144), `preserve` tasks up to the winter reserve target (`preservation.reserveYears` lever path); provisions eaten after fresh food.
- `src/simulation/land/climate.js`: game v2 climate years (STRATEGY.md G1 V6): seeded AR(1) yearly index with droughts and harsh winters, drawn a year ahead for the elders' omen; scales harvests, herds and wild regrowth.
- `src/simulation/land/ecology.js`: game v2 forest ecology (STRATEGY.md G1 V12): forest-density layer, logging floor from the `ecology.logging` lever path, seasonal regrowth, cleared land farmable, herd-route habitat factor, and logging camps (the v2 sawmills) placed by the forest that fell the trees around them and move on when it is spent, `clearForestTile` for agriculture's clearing.
- `src/simulation/land/world_profile.js`: per-game world character (STRATEGY.md S3d) drawn from `variety.ranges` with a private PRNG seeded by the map seed; enters the ledger as the `world` factor.

### `src/simulation/people/`: population, demography, castes, health, knowledge and movement

- `src/simulation/people/health.js`: game v2 health and disease (STRATEGY.md G1 V7): per-dwarf health from hunger, thirst and cold, seasonal outbreaks from crowding, sanitation deficit and hunger, spread among housemates, sick dwarves off work, `disease` deaths (avoidable), immunity, latrines planned from the `health.investment` lever path (each built latrine serves a fixed `capacityPerLatrine`; with `health.sanitation.levels`, on since E227, a latrine of level L serves L times as many and the plan raises the lowest latrine before it builds another), home spread through at most `outbreak.homeContacts` housemates (with `outbreak.householdBeds`, off at 0, only those of the dwarf's own household of that many beds inside a raised house), hospitals (`health.hospital`, Q3: built as a task once the colony is large enough, beds for the frail first, treated dwarves isolated, sooner well and less likely to die).
- `src/simulation/people/life_stages.js`: life stages and the workforce, pure and free of simulation imports: the demography settings, a dwarf's need share and work pace by age stage (`getStageNeedFactor`, `getWorkEfficiency`), the stage-weighted need population (`getNeedPopulation`), `isAdult`, `canWork` (able adults on the map: not sick, not a scholar, not away) and `workforceState` (the measurements' busy/idle/null, Explorers' Guild members away counted at work); read by the low-level economy (v2 tasks, the production ledger, jobs) without demography's capacity code.
- `src/simulation/people/housing.js`: housing coverage (`getHousingStats`: beds against the population; `getHousingNeed`: beds still needed for `population.housing.buildTargetRatio`), pure, read by population, structures and the work plan.
- `src/simulation/people/water_crossing.js`: the water's danger (`waterCrossing`): after the moves, a dwarf on thin ice, swimming cold water or fording a river in flood may drown, once for every water cell stepped into (`drowning`, avoidable, told in the Event Log; standing still in the shallows adds no risk); the cells forded, swum and walked on the ice counted in `state.waterCrossing`; bridges planned on the busiest crossings (`planBridges`, `waterCrossing.bridges`); own random stream.
- `src/simulation/people/deaths.js`: the colony's death books: `recordDeaths(state, cause, count)` writes `deathsCount`, `deathsByCause[cause]` and `lastDeathTick` for every system that kills dwarves (population, health, hunting, raids, ruins, the Underrealm, the Warrior League, the sea, the Explorers' Guild); removing the dwarves, events and each system's statistics stay with the system.
- `src/simulation/people/demography.js`: game v2 demography (STRATEGY.md G1 V8): age-stage need shares and work pace (helpers in `life_stages.js`), stage-weighted need population, birth prosperity from land food capacity (fields, free farmable land, herds, sustainable hunting) and stores, family-policy shift lever path, and the water capacity behind wells.
- `src/simulation/people/castes.js`: game v2 castes and experience (STRATEGY.md G1 V9): lifelong castes assigned at coming of age from quotas (`castes.*` lever paths) with inheritance, caste-restricted v2 tasks and job pools (jobs.js), delvers below ground, guards on expeditions, the food levy, experience per line of work (named `experience` factor) with elder mentors.
- `src/simulation/people/knowledge.js`: game v2 knowledge and techniques (STRATEGY.md G1 V10): practice points from work and research by scholars (`knowledge.research` lever path, scholars leave other work; none under the food levy, once every technique is known, or among dwarves away), techniques unlocked by line cost, capped named factors read by agriculture, canals, preservation, herding, hunting, health and v2 tasks.

### `src/simulation/culture/`: temple, festivals, myths, schism and social drama

- `src/simulation/culture/schism.js`: run-scale social schism arc (pressure/legitimacy, doctrine shifts, ritual windows, decrees, climax lifecycle, and committed structured-event integration).
- `src/simulation/culture/social_drama.js`: social-drama runtime for friendship/rivalry/mentorship/grudge inference and aggregate social pressure/cohesion metrics.
- `src/simulation/culture/temple.js`: Temple of Ancestors stages, site selection, bonuses, and prestige.

### `src/simulation/conflict/`: raids, warriors, sieges, camps, the Underrealm, ruins and the Age end

- `src/simulation/conflict/epic_conflicts.js`: bounded deterministic nemesis registry, staged surface sieges, hero rivalry branches, recovery, and legacy restoration.
- `src/simulation/conflict/underrealm.js`: underrealm crew assignment (the dwarves who may go down, sent to the deepest open floor with `underrealm.crew.placement` `frontier`, with `held` (the default, E148) to the frontier only while it has an advance to make and otherwise to the deepest floor the crew's guards can hold (`held_residual_strength`), or spread over the open depths with `spread`), deep economy, exploration unlocks, and hostile deep raids.
- `src/simulation/conflict/world_events.js`: world event lifecycle, timed opportunities, and temporary world modifiers.
- `src/simulation/conflict/external_camps.js`: long-lived external faction camps with trade, militia support, and raider pressure.
- `src/simulation/conflict/raids.js`: surface raids: the start each raid season, the beasts, the watchtowers' shots, the defense and death factor, the end (deaths, loot, the Event Log); with `raids.spatial` (on since game 3.7.0, off on the World map's holds) raids of place: beasts hunt the nearest exposed dwarf, faster than a dwarf, strike beside it; the dwarves run to the nearest house (`raidShelter`) when a beast is within the alarm range or the village's alarm bell reaches them (`raidAlarm`).
- `src/simulation/conflict/patrols.js`: guard patrols (`raids.patrols`, on since game 3.7.0, off on the World map's holds, only with raids of place): in the raid seasons the strongest share of the able guards (the Warrior League's rating) walks the busiest work areas beyond the villages in pairs, runs at beasts in reach and meets a beast striking a dwarf near it; the guards near a beast fight together, won by rating, a lost fight kills the guard or wounds it as in the League's tournaments; out of the raid seasons the guards go back to work.
- `src/simulation/conflict/warriors.js`: Warrior League helpers for deterministic per-dwarf combat profiles, risk-aware expedition dispatch, seasonal tournament runtime/champion sync, and committed structured-event integration.

### `src/simulation/council/`: steward, council and strategic levers

- `src/simulation/council/council_levers.js`: game v2 council (STRATEGY.md G1): rule-based values for the v3 lever heads no policy sets, from the observation v3 signals, every steward decision.
- `src/simulation/council/levers.js`: strategic levers of action space v2 (STRATEGY.md S4b): `lever_<name>` heads map u in [0, 1] to low/default/high settings read at their config paths, or open council-restrained groups.
- `src/simulation/council/steward.js`: Colony Council posture (STRATEGY.md S2): fills the action groups no policy provides, restrained/cautious governor groups from `ai.steward`, RNG-free, `council.posture_changed` decrees.

### `src/simulation/guild/`: the Explorers' Guild

- `src/simulation/guild/explorers_guild.js`: Explorers' Guild (EVIDENCE.md 6.1, stage 1 the board and its work, stage 2 boons granted by returning surface parties through `guild_effects.js`; `guild.testMinRank` lifts the rank for measurements only): a board of mission offers from the `guild.missions` catalog (surface destinations at walking distance, Underrealm missions on the staffed floor), parties of idle able adults (no guards, providers or elders) sent off the map within the rank's cap on adults away and the home idle reserve, departures only when stores (beer at its thirst relief) and the year's food output are safe, for live offers the recruits at hand can staff, parties home before the busy seasons or, from inside one once the field work is visible, longer trips on a smaller budget (`guild.dispatch.busySeason`), the adopted dispatch (E133): departures from 150 able adults (`dispatch.minAbleAdults`) on half of every rank's cap (`dispatch.awayCapScale`), plus a tick-based later start (`dispatch.startTick`, off), points rated on the party that left and seven ranks on completed returns, recall by the levy or short stores with each recall measured (parties, explorers, adults at home, return ticks), deaths as the avoidable cause `guild`; `guild.enabled` (on since E142, game 3.2.0), own random stream.
- `src/simulation/guild/guild_effects.js`: Explorers' Guild stage 2 effects (EVIDENCE.md 6.1): a returning raider watch, hunting-route survey or herb gathering grants a timed boon (renewed, never stacked); each lowers one avoidable cause (surface-raid death rate, hunt death risk, disease mortality) as the factor `guild` in the modifier ledger, read by `raids.js`, `hunting.js` and `health.js` (the ruins scouting charges were removed in E142); stage 3 boons on the Underrealm floor a party served (sealed burrows compounding a factor on the floor's deep-raid spawn chance, capped and wearing away; frontier charts lowering its deep-raid casualty chance for a while; `floorFactor`, ledger keys `d<depth>`, read by `underrealm.js`, on since E141); each effect behind `guild.effects.<mission>.enabled` (the three surface boons on since E137, seals and charts since E141), exactly 1 and unrecorded when off, no random draws; read-only boon view for the panel.

### `src/simulation/narrative/`: events, Story Director, sagas, Chronicle and legacy

- `src/simulation/narrative/narrative_contract.js`: strict schema-v1 validator and deterministic event identity helpers used by narrative contract gates and the runtime event core.
- `src/simulation/narrative/narrative_normalizer.js`: bounded structured-event draft normalization, config-driven importance resolution, and deterministic optional-payload reduction.
- `src/simulation/narrative/story_director.js`: bounded per-cycle Story Director state, deterministic event scoring/focus selection, cooldown/escalation budgets, reason traces, serialization repair, and hard-cap enforcement.
- `src/simulation/narrative/story_sagas.js`: deterministic saga grouping, lifecycle transitions, bounded evidence indexes, fact-backed chapter summaries, and capacity eviction.
- `src/simulation/narrative/experience_ledger.js`: bounded source-backed per-dwarf deed ledger, deterministic merge/retention rules, and read-only biography views.
- `src/simulation/narrative/chronicle.js`: fixed cycle chapters, compact evidence, factual-integrity verification, summaries, and bounded cross-cycle Chronicle archives.
- `src/simulation/narrative/world_legacy.js`: versioned bounded cross-cycle summaries, archived identities/places, memorials, inherited institutions, deterministic geographic remapping, and saga hooks.
- `src/simulation/narrative/legacy_effects.js`: typed, source-verified, capped and decaying Builders' Guild construction effects.
- `src/simulation/narrative/nemesis_events.js`: canonical structured nemesis promotion, reappearance, siege-stage, battle, and aftermath event boundary.
- `src/simulation/narrative/secondary_events.js`: shared structured boundary and actor/location/resource-fact helpers for secondary world, culture, environment, economy, and development producers.
- `src/simulation/narrative/lifecycle_events.js`: structured founding, birth, natural-death, and partnership event builders with deterministic actor snapshots and causal facts.
- `src/simulation/narrative/social_events.js`: structured mentorship, rivalry, grudge, and reconciliation incident builders with pair evidence and typed outcomes.
- `src/simulation/narrative/combat_events.js`: structured surface-raid, ruins-expedition, Underrealm battle, deep-raid, and Dwarf Champion event builders.
- `src/simulation/narrative/warrior_events.js`: structured Warrior League marks, vows, injuries, retirements, deaths, tournament crowns, Hall of Fame, and command-transition event builders.
- `src/simulation/narrative/political_events.js`: structured schism doctrine, phase, ritual, decree, and climax event builders with committed state evidence.
- `src/simulation/narrative/endgame_events.js`: structured artifact, cycle-transition, cycle-closure, and Warrior Company carry-over event builders.

### `src/state/`: state creation and terrain generation

- `src/state/`: state creation and terrain generation (`terrain.js`: the relief world's finishing passes, resource tiles and shared helpers; `relief.js` the generator).
- `src/state/relief.js`: relief terrain generator (E80): seeded world archetypes, crest ranges in display space, traced rivers, rain shadow, marshes, steppe and rock faces, pure on (size, seed, settings) with its own PRNG; varied worlds (`display.terrain.relief.variety`, E205): the big shapes anywhere on the map and partly off it, none drawn whole (uneven massif arms, wandering rims cut by passes, cliffs in separate faces, gorges of changing width that may branch, twin ranges of their own length and bearing) and four more archetypes (coast with a sea along one side, river valley with a great meandering river, foothills along one edge, rolling plains), off byte for byte the E80 generator; settings in `display.terrain.relief`.
- `src/state/underrealm_geology.js`: geological Underrealm floors (`underrealm.terrain.generator` `geology`, E201): karst passages in the limestone (depths 1-3), a joint maze in the sandstone (4-6), fissures in the granite (7-8), lava tubes in the basalt (9-10), every open cell reached from the lift, magma pools, rifts, crystal clusters and shrines placed where they make sense and exactly as many as the caves floor of the same seed holds (the economy reads only their counts, so the game is the same on either generator), dwarven tunnels from the lift; water (`underrealm.terrain.water`, E202): a walkable river along the limestone's trunk (on the first floor following the surface river above it, `surfaceRiverCourse`, falling in through a sinkhole), deep pools in chambers and the sandstone's and granite's crossings and lenses, hot springs beside the basalt's magma, deep water never cutting the floor; maps below 40x16 keep the caves floor; the World map's holds keep `caves` (`kingdoms.colonyOverrides`); pure on (size, seed, depth, targets, start) with its own PRNG.
- `src/state/sea.js`: the sea as salt water (`FISHING.md` 5.1, `display.terrain.relief.variety.sea.terrain`, on since game 3.6.0, off on the World map's atlas): on a coast world the relief generator's sea mask (`seaMask`) and the lakes touching it become the terrain `sea`, its depth from the display steps to the shore (`seaDepths`, cached by the type grid), water deeper than `wadeDepth` not walked and the shallow band waded (`wadeDelay`, read by movement), the rivers and marshes within `estuaryReach` of the sea brackish (`terrain.brackish`, `isBrackishCell`: never a water source, a canal's start or the water capacity), the lens's salinity and depth, the sea's glyph falling back to the lake's (`terrainGlyph`); a world without sea untouched; pure, no random draw.
- `src/state/index.js`: state orchestrator.

### `src/render/`: the frame and shared render pieces

- `src/render/start_menu.js`: start menu renderer: cached terrain atlas sharing the first playable frame's seasonal palette and active theme, dimmed by `startup.menu.background_dim`, villages kept beside the panel, solid panel with drop shadow, block-letter title with torches, selection bars (a setting's short value when its arrows do not fit), keycaps, two-column list screens with detail cards (text cut at whole sentences), mini-maps with optional badges and the map studio's coloured preview (the map's shape kept, each block of cells shown by a river cell or its most common kind of land); the world behind the menu stands still (only the torches flicker, `startup.menu.animations`), deterministic and never touching `Math.random`.
- `src/render/`: the frame, colours, header, event texts and start menu at the top; the map in `map/`, the in-game
  panels in `panels/`, the lens in `lens/`, the guild panel in `guild/` and the Seven Kingdoms views in `kingdoms/`.
- `src/render/index.js`: render orchestrator.
- `src/render/event_text.js`: event texts in the player's language at draw time (`translateEventText`): the English messages kept in the state and saves matched against ordered templates from `locales/<language>/events.json` (numbers, structure ids, resources, tokens and lists translated, proper names kept, unknown messages left English, messages cut at 180 or 220 characters translated up to the cut), plus chapter titles, transition messages and the ribbon's consequences; English returned unchanged, pure, cached, never `Math.random`.

### `src/render/map/`: the map grid, its overlays and effects

- `src/render/map/dwarf_visibility.js`: deterministic bounded story-priority selection shared by surface
  and Underrealm dwarf rendering.
- `src/render/map/story_focus_overlay.js`: deterministic bounded actor/location emphasis and off-layer
  direction cues for the active Story Director focus.
- `src/render/map/transition.js`: the passage between Ages on screen: the diagonal fade mask and the panel over the empty map (the Age that ends, its summary from `buildAgeSummary`, read before the reset: years, the lode worked out, the deepest floor, dwarves at the end and at the peak, births and deaths; the Chronicle's moments without dwarf ids; the `Enter` hint); the phases and the skip run in `app.js`; read-only.
- `src/render/map/epic_conflicts.js`: read-only active nemesis-front and siege-damage map overlays.
- `src/render/map/living_map.js`: game v2 living map (STRATEGY.md G1 V14): field-stage glyphs (a field in fallow by season: weeds in spring, ploughed in summer, at rest in autumn and winter, E192; shared with the lens), farm livestock, thinned and cleared forest, v2 legend entries.
- `src/render/map/water_motion.js`: map water motion (`display.map_animations`, an Options choice): rivers shimmer downstream (steps from each stretch's high ends) and lakes ripple, colour only, driven by the wall-clock presentation time the game loop passes to the renderer, never the simulation or a random stream; still without a clock (exports, menu atlas).
- `src/render/map/weather_effects.js`: weather on the map (`display.weather_effects`, an Options choice) in the `particles` style: the simulation's `state.weather.type` drawn as falling particles (rain, storm gusts, rising drought heat, snow) in glyphs no map symbol uses, on terrain cells only (never roads; gameplay glyphs drawn on top), no terrain tint (E98), driven by the presentation clock, frozen while the game is paused (the time controls' `weatherMs`), never the simulation or a random stream; nothing without a clock.
- `src/render/map/weather_atmosphere.js`: weather as atmosphere (`display.weather_effects.style` `atmosphere`, the default since E187; `particles` keeps the falling particles of `weather_effects.js`): no tint of the whole map; clouds in two layers drifting with the weather's wind and darkening backgrounds only: broad banks (`bank_scale`, `bank_cover` per weather) over a good part of the map, darker at heart (`bank_depth`) and drifting more slowly (`bank_drift`), and small clouds of irregular size between them (`cloud_scale`, domain-warped noise), rain rings as brief background flashes on the river and lake cells no glyph covers, both fading out by night and drawn after the night pass (`applyWeatherClouds`); in a drought patches of grass turning to straw and in the cold patches of frost on the grass (`groundCell`; snow on the trees, `snow_trees`, off since E200, a cover like the belts' snowfield from the same noise field; drawn by `grid.js` into the terrain layer, so the night darkens them like any land); in cold weather the altitude belts' snow line coming down (`weatherSnowDrop`, read by `grid.js`); shared with the World map's local view (`render/kingdoms/atlas.js`, sampled in the colony's own map positions); glyph colours of terrain groups and gameplay symbols never changed but the dried grass (E98); on the weather's running clock (frozen while paused), nothing without a clock, read-only, never `Math.random`.
- `src/render/map/cartography.js`: the map drawn like a map (`display.cartography`, an Options choice, E251): open land quiet (grass in clusters, faint dots, bare ground), lakes and the sea as masses of water on their own backgrounds (the sea in depth bands from `seaDepthAt`, foam on the shore, waves thinning offshore, sandy beaches on the land beside it), marsh tinted, rivers by size from their network (upstream counts traced from the mouths: great rivers on their water, brooks as thin lines, springs `•` at their heads, the steepest falls `░`), rock faces stippled (E253: Braille dots, the map's one exception to CP437, on an ordered screen, dense on the face's uphill edge and thinning downhill, denser on the faces turned from the north-west light, in a slate tone, with a little scree on the quiet land below), hills sparse at the edges of their masses and their tops pronounced; a plan per terrain cached purely (WeakMap, keyed by the settings), drawn by `grid.js` into the terrain layer (never roads; a ruin's crop marks keep its glyph) with the water's motion and ice kept, and `keepGround` giving the ground's background, dimmed by `under_dim`, back to what stands on it; off with colours off, below ground and on the World map (`presentation.cartography` false); presentation only, never in the state or a save, never `Math.random`.
- `src/render/map/map_frame.js`: the cartographic frame of an exported map (`display.cartography.frame`): a gold double border with graduation ticks, a title cartouche (the colony's name, the year, the season and the dwarves), a compass rose, a legend and a scale in steps with the world's seed and kind, drawn on the export's parsed cells in the config's language; pure, never `Math.random`.
- `src/render/map/map_export.js`: the map export's shared pieces, read by `scripts/tools/export_map.js` and the map studio: the export's config (the map alone, its palette, a chosen world seed), its language, one kind of world (`withArchetype`, `worldArchetypes`), paper sizes and resolutions, the map cells for a picture (`cellsForResolution`), the year's ticks and seasons (`yearTicks`, `seasonAtTick`, the next settled season); pure.
- `src/render/map/ruins.js`: ruins of a lost civilization on the surface map (`display.ruins`, an Options choice): castles on rises above water, legion camps, walls across mountain passes, buried towns (crop marks, columns), lone towers, old roads with broken bridges and roadside tombs, shrines, abandoned hamlets, elven ruins, dark pits and a catacomb around the game's ruins entrance, planned on open land, hills and forest only as a pure function of the terrain, its map layers and the settings (cached by them, own integer hash, never `Math.random`), drawn by `grid.js` in the terrain layer in thin CP437 lines and stone greys mixed into the land's colour (`ruin_*` colour keys), under roads and everything drawn later; a feature next to a colony building or road hidden whole; legend entries and the lens's ruin name; never in the state, a save or the simulation.
- `src/render/map/wild_herds.js`: wild herds on the map (`display.wild_herds`, E194): a pure view of the hunting routes' herds (`state.wildlife.herds`, `state.hunting.routes`; with `hunting.ranges` on, each group drawn on the simulation's range, E195): a herd on the move drawn as a column along its route led by its head, a herd at rest on its way by water or a forest edge, and between the migrations a herd on its summer or winter range (sites far from buildings, farm pastures, roads and camps by a quiet field, on forage near water, away from the map's edge), grazing spread out by day and resting close together at night (from `day_night`), a range herd's centre wandering slowly; one `&` per `head_per_glyph` head up to `max_glyphs`, a winter coat colour (`herd_winter`) in autumn and winter; the same items for the map, the lens's points of interest, panel and detail view (heading, stopover, grazing, resting, range); caches keyed by the terrain and the disturbance cells, own integer hash, never in the state, a save or the simulation, never `Math.random`.
- `src/render/map/fishery_view.js`: boats on the map (`FISHING.md` 6.1): each jetty's boats in port beside it or out at sea on a lane towards deeper water (out and back over the trip, keeping off the map's border, leaving the map for the offshore grounds), crews at sea not drawn at the jetty (`atSea`); the weirs (`»`/`«` pointing downstream, a broken one greyed), the ice fishing holes `º` by the huts while the water is frozen, and whether a dwarf stands in open water (drawn on a water-blue background, `FISHING.md` 14); read-only, never `Math.random`.
- `src/render/map/altitude_belts.js`: altitude belts on the map (`display.terrain.belts`, E184): a belt level from the relief generator's elevation, lower on slopes facing the sun (south) and higher on shaded ones, with a little noise; forest above the montane line drawn as conifers (the dense-forest glyph, evergreen `terrain_conifer` colours), open land and hills above the tree line as alpine meadow (`terrain_alpine`), rock, hills and meadow above a snow line that climbs in summer and comes down in winter (eased over each season) as snowfield (`terrain_snow`); presentation only (terrain types untouched), pure, cached per terrain, never in the state or a save, never `Math.random`; read by `grid.js`, the legend, the lens and `experiments/map_realism_probe.js`.
- `src/render/map/underrealm_view.js`: the look of an Underrealm floor (`display.underrealm_view`, E200, E204): the rock as a mass of stone without a glyph (`rock`: its layer's tone with a grain of value noise, darker deeper into the rock, lighter at the cave's edge and on the faces above the cave, partly following the light) and the cave carved into it as a dark hollow (`floor`: darker in its narrow parts, `occlusion`), the colours of the floor's rock layer by depth (`strata`: limestone, sandstone, granite, basalt), a dark cave (`ambient`) lit by the delvers' torches, the lift's lantern, crystals, magma and shrines (`lights`, a light map with the still lights cached by terrain), crystals, magma, rifts and shrines in their own glyphs and colours (`features`; crystals and magma alternating two glyphs, rifts marked on a share of their cells), magma pulsing, crystals twinkling and torches flickering on the presentation clock (still without one), the water (E202: the river, deep pools, hot springs and the sinkhole in their own glyphs and colours, rippling in colour and catching the torches' light, dripping water by the walls by rock layer, damp floor, steam and spray), and the fog of exploration (`fog`: the open cells revealed in order of walking distance from the lift as the floor's exploration progresses, delvers and raiders drawn only where the floor is known, `isRevealedOpenCell`); a theme may carry its own `underrealm_view`; off with colours off; applied by `renderFrame` after the occupants and lifts, gameplay glyphs kept with the floor's background under them; read-only, never in the state or a save, never `Math.random`.
- `src/render/map/day_night.js`: day and night on the map (`display.day_night`, an Options choice, E101): the hour from `state.tick` (`day_ticks`, `night_ticks`, soft smootherstep dusk and dawn over `transition_ticks`), the whole surface map darkened at night (backgrounds and light colours from the active theme's `day_night`) with lantern light pooled around village centres, lit buildings and roads (a light map cached by its sources), land far from light dark grey, the cartography's water, marsh and beach backgrounds darkened with the land keeping `ground_keep` of their tint (also under what stands on them), roads gold, dwarves and every other figure on the map (wild herds, livestock, merchant, camps, caravans, beasts) dim away from light, fields darkened with the land, buildings in their own colours, the panels' colour darkened with the night towards the theme's `panel_background` (`nightPanelColors`); applied in `renderFrame` after the gameplay glyphs and before the panels, only with a presentation clock and on the surface, daylight when a whole day would pass in under `min_cycle_seconds`; read-only, never `Math.random`.

### `src/render/panels/`: in-game panels, legend, dashboard and key bar

- `src/render/panels/key_bar.js`: context key bar inside the bottom edge of the map frame (`display.key_bar`; `buildKeyEdge` draws any list of keys, used by the Seven Kingdoms views): the keys of the open panel or of the map as keycaps, most useful first, fitted to the width, the legend's page number, `PAUSED` badge while paused; the only key row in the game (panels and the dashboard carry none) and the map keeps every cell.
- `src/render/panels/tip_panel.js`: first-game tip card in the top-left corner of the map (keys in the text drawn as keycaps), shown only with no other panel open.
- `src/render/panels/panel_frame.js`: shared frame of every in-game overlay panel (legend, Colony Report, inspect, Warrior League, Event Log, save notices, cycle transition) in the start menu's style: solid panel, gold double border with centre ornaments, thin dividers, menu-gold headings, centred keycap hints (lines marked `hint`), spans coloured `menu_selected` on the menu's selection bar (report tabs) and a drop shadow (`startup.menu.shadow_dim`); panel geometry and colour spans are unchanged.
- `src/render/panels/story_ribbon.js`: read-only responsive in-map presentation of the active Story Director
  focus with actor/action/place/consequence fallbacks and overlay collision handling.
- `src/render/panels/map_inset_panel.js`: carved top-right in-map colony dashboard in the start menu's panel style (part of the season, year and Age with the speed, dwarves by age, the vital counters read the way the game judges a colony (food and water output against need over the last year, months of food in store, hungry or thirsty and sick dwarves, avoidable deaths this cycle; from `src/telemetry/vitals.js`, thresholds in `display.telemetry_panel.status_thresholds`), weather and depth, a status built from those counters and raids; rows kept by priority on short terminals; the bottom border shows the tick); its size is fixed by `display.mapInset` because it reserves simulation space.
- `src/render/panels/warrior_panel.js`: Warrior League analytics modal overlay (champion lineage, top-5 fighters, marks/legacy summary).
- `src/render/panels/event_log_panel.js`: Event Log modal overlay with scrollable real-time events,
  all/drama filters, importance badges, and compact actor/place/saga context.

### `src/render/lens/`: the lens

- `src/render/lens/lens.js`: the lens ([x], `display.lens`): app-side cursor state (cell, followed dwarf, tint, whether it paused the game), never in the game state or a save; opening at the village centre, moving over allowed cells (the dashboard stepped over), Shift steps, Home, Tab through points of interest (dwarves, buildings, camps, merchant, wild herds, beasts) nearest first, following a dwarf, the 1-6 tint keys and the place of an Event Log entry; read-only on the state, RNG-free.
- `src/render/lens/lens_text.js`: the lens's shared text pieces: rows, labelled facts, bars, wrapping and priority fitting, the lens translator (English names rather than raw ids), and the describers of a tile, a building (facts, labelled details per type and the reasons behind a problem), a building site, a node, camps, the merchant, wild herds, a dwarf and an Underrealm floor; read-only and RNG-free.
- `src/render/lens/lens_detail.js`: the lens detail view ([d]): the elements of the cursor's tile (buildings, a building site, a node, camps, the merchant, wild herds, beasts, the dwarves, the tile; below ground the floor and the tile), the element shown kept by identity (`itemKey`, so a followed dwarf stays in view), Tab and Shift+Tab through them, the dwarf shown for Enter, and the full card: head rows, a sentence on what a building is for, the labelled details, the reasons and the other elements of the tile when they fit; read-only and RNG-free.
- `src/render/lens/lens_panel.js`: the lens panel, bottom-right below the dashboard (bottom-left when the cursor stands under it), in the dashboard's frame: the tile (terrain, season, water steps, fertility, irrigation, forest, pasture, herd route, road, nearest village; the floor below ground), what stands on it (building facts, building sites and their workers, nodes, camps, merchant, herds, beasts, crews and deep raids), the dwarves there (caste, work, hunger and thirst bars at the distress threshold) and why something is off (full house, dry or low source, resting, untended or rotting field, worn canal, raiders, beasts, deep raids, hungry, thirsty, sick, idle, idle under the levy) with the report's status marks; long rows wrapped, rows dropped by priority on short terminals; with the detail view open, a full-height panel (`detail_width`) on the side away from the cursor, left of the dashboard or below it, its title shortened to the element's place in the list when the name does not fit; pure.
- `src/render/lens/lens_map.js`: what the lens draws on the map: the cursor (reverse video, `cursor_symbol` without colours) and the 1-6 tints (fertility and irrigation, water distance, forest, pasture, danger from beasts, raider camps and the last year's surface raids, a dwarf's way to work and home) as background colours only, glyphs and their colours kept, surface only; pure, never `Math.random`.

### `src/render/guild/`: the Explorers' Guild panel

- `src/render/guild/guild_panel.js`: Explorers' Guild panel ([g], `display.guild_panel`): a header (returns tally, rank ladder with the bar to the next rank, adults away as a slot gauge against the cap and the home reserve, departures, boons in force), then the parties on the road and the board as a grid of cards (mission icon, title, rank and depth badges, a three-phase trip bar: finished phases solid, the current one solid up to the party and shaded after it, later ones dotted, the phase names below with the finished ones ticked and the current one pointed at, plus the current phase and its ticks left; effect and time left on offers) and the latest returns with points bars; the arrow keys move over the cards (`guildNeighbour`), Enter opens a mission profile: emblem, lore and status, the timeline (a pointer above the party with the phase, ticks done and left), the facts (destination, party, reward with the share of the way to the next rank, effect, outcome), the roster (name, caste, life stage, best line of work) and the route box, scrolled with up/down (`guildDetailMaxScroll`), left/right open the next mission; with the guild off, the sealed gate scene of `guild_gate.js` above the caption; read-only and RNG-free.
- `src/render/guild/guild_visuals.js`: drawing pieces of the guild panel: coloured row segments, mission cards, the three-phase trip bar (the party always inside its current phase's segment, a recalled party's earlier phases hatched as cut short) and its labels, slot gauges, share bars, section rules and the mission emblems (peaks, forest, tower, ruins, deep); CP437 glyphs and theme colour keys only, pure.
- `src/render/guild/guild_route_map.js`: route box of a mission profile: a surface mission's shortest walk from its village to the destination traced on the guild's walking-step field (cached by terrain grid) and drawn on a scaled map of the terrain (open land blank, roads, villages, the walked stretch and the party), or an Underrealm mission's shaft down to its floor (the party's depth, the crew and the seals there); read-only and RNG-free.
- `src/render/guild/guild_gate.js`: Explorers' Guild gate scene (`display.guild_gate`): a sealed dwarven gate carved into a snowy peak between two farther ranges in CP437 shaded relief (lit and shaded faces, sparser and dimmer with distance), mountains generated for the panel size, a large or compact gate template (nothing when neither fits), colours from the active theme (`guild_*` keys), torches, runes and stars animated on the presentation clock, still without one; pure, cached by size, never `Math.random`.

### `src/telemetry/`: telemetry and the Colony Report

- `src/telemetry/`: telemetry section and Colony Report panel builders.
- `src/telemetry/telemetry.js`: telemetry section builders and formatting helpers.
- `src/telemetry/refinement.js`: opt-in read-only headless economy/social/saga/movement/legacy counters and bounded travel histograms, isolated from saves, gameplay RNG, and PPO.
- `src/telemetry/story_director.js`: read-only Story Director telemetry rows plus deterministic headless counter tracking and report summaries.
- `src/telemetry/colony_report.js`: read-only plain-language colony report (the lode's way to the Age's end with its pace over the last year from the trend samples and the years left, on the Frontier page's Lode card; GOOD/WATCH/BAD rows with explanations, food and water judged against need and months in store, the wild herds against what their ranges carry, the fishery (fish landed, its share of the food, the stocks and the treasures hauled up), attention list, config-driven thresholds in `display.telemetry_panel.status_thresholds`, yearly trends, trend-history samples of the vital signs).
- `src/telemetry/calendar.js`: the colony's calendar in the player's words, shared by the Colony Report header, the map inset and the save cards: part of the season ("Late winter"), the Age (one per cycle, "First Age"), the next prestige rank.
- `src/telemetry/vitals.js`: the colony's vital signs shared by the map inset, the Colony Report and its trend history: food and water output against need (null until a full ledger year), months in store, yearly balance, hungry or thirsty and sick dwarves, avoidable deaths this cycle.
- `src/telemetry/report_diagnosis.js`: Colony Report diagnosis: forces pulling the colony down and holding it up, each with its evidence, and a one-year prognosis from the production balance, the stores and the elders' omen (never the hidden next-year climate).
- `src/telemetry/report_dashboard.js`: draws the Overview page: status tiles with a big number, a trend sparkline and a detail line (the Lode tile after the people's: the way to the Age's end and the years left), then the diagnosis (what pulls the colony down, what holds it up, next year) in two columns on wide panels, fitted to the panel; owns the status marks (▲ good, ▼ watch, ! bad, · info: different shapes, so they read without colour) and their colour keys, shared by the report, the map inset and the legend's MARKS section; `display.colorblind` (an Options choice) swaps the status colours for a colour-blind palette.
- `src/telemetry/telemetry_panel.js`: in-game Colony Report overlay ([h]): a tab bar over the Overview, Economy, People, Frontier & Defense and Technical pages, a header with the date and prestige rank in the player's words (the Technical page opens with the colony clock: tick, closed cycles, prestige points), the text pages laid out as bordered cards like the Overview tiles, long pages scrolled with up/down and a scrollbar (`state.ui.telemetryPanel.scroll`, UI state only), render-only trend history.

### `src/runtime/`: menus, time controls and UI state

- `src/runtime/start_menu.js`: responsive ASCII welcome screen with the home screen (Continue: the latest game of either kind; one door per way to play: One colony, the Seven Kingdoms; the map studio (`M`); options), the colony door (Continue colony, New colony, Colony archive; `N` and `L` also reach the last two from home), difficulty-grouped scenario selection (cards with the exact world a scenario's seed founds at the current terminal size, cached, and the founding caravan against the standard colony; the free colony's seed is rolled when the menu opens, `R` rolls another, and the game is founded on that seed), saved-colony archive with preview cards (`D` asks, `D` again deletes the selected colony), options screen, the Seven Kingdoms screen in the colony menu's style (Play: Continue world, New world; the next world's seed, scenario and government changed in place with ←→, → or `R` rolling a seed and ← stepping back; World archive; the government starting at `kingdoms.controller`, the trained policy by default; cards with the world map and the holds' suggested sites or saved population, surveyed in the preview worker) and the World map site picker (arrows, Shift jumps, Tab to the suggested site, `A` auto-placing, Backspace undoing), the map studio's screen (`map_studio.js`: its keys, its preview requested from the preview worker, the export run as a child process and stopped by Esc or on leaving the menu) and the torches' timer (`startup.menu.animations`).
- `src/runtime/map_studio.js`: the start menu's map studio (`startup.map_studio`): four steps (format: wallpapers, 4K, A3-A1 posters with print quality and orientation, a free size typed in pixels, the detail in map rows, the frame; world: any kind or one archetype, the seed, rolled, stepped back or typed (1 to the last seed a batch may start from), and how many worlds, the seed and the seeds after it as one batch (`--count`); moment: years played, season, day, night or both; create), the plan (pixels, map cells of the picture's shape from `cell_aspect`, ticks, the preview's season, the pictures), the export's arguments, the child-process runner reading the export's progress (each world played, then drawn) and files, and the list rows and card; menu state only, never saved, no random draw.
- `src/runtime/scenario_preview.js`: scenario world previews for the start menu: the terrain a seed founds, drawn in a worker thread from the moment the menu opens (timer fallback without workers) inside its own session random stream, the map studio's world (`describeStudioPreview`: the export's own config and terrain at the export's cells, drawn as the map draws it in the season asked for, with each cell's kind of land and the world's archetype), and the Seven Kingdoms worlds (`describeKingdomsPreview`: the atlas a seed founds, reduced to the card's map, with the suggested or saved hold sites; the new world's atlas handed back so the site picker opens without surveying it again).
- `src/runtime/time_controls.js`: ephemeral interactive speed, pause, single-step, and
  Story Director critical/legendary presentation-protection controller, plus the weather's running clock
  (`weatherMs` in the snapshot: the wall clock until the first pause, stopped while the game is paused).
- `src/runtime/panel_state.js`: UI state of the in-game panels in `state.ui` (Colony Report, Event Log, dwarf
  inspect, Warrior League, Explorers' Guild, legend, save notice): opening one closes the others, the arrows page,
  scroll or select inside the open one; used by `app.js` and the Seven Kingdoms hold panels; UI only, RNG-free.
- `src/runtime/onboarding.js`: first-game tour (`startup.tips`): seven tips introducing the keys, moved on by the suggested key, Tab or `seconds_per_tip` of visible time; app state only, never saved; when it ends the "Tips for new players" option turns itself off.

### `src/modes/kingdoms/`: the Seven Kingdoms

- `src/modes/kingdoms/world.js`: flag-gated World map plan (the only preset), derived local seeds, fixed geometry, domestic policy
  selection, the holds' colony config (local Age off, `kingdoms.colonyOverrides` for World map-only rules: the wells' materials, E179; the village layout and the wild herds' ranges off), serial founding and the world tick on the chosen executor: the serial oracle (every colony one
  tick, then the regional books) or worker blocks that end on regional barriers, with recovery from the last
  checkpoint after a worker fault.
- `src/modes/kingdoms/hold.js`: the coordinator's view of one hold (KingdomSummaryV1: clock, population, the
  four traded stores, their targets and reserve facts, and all food in store for the world report's months of
  food), read from the live session or from the summary a worker returned, with ordered stock changes recorded
  for remote holds.
- `src/modes/kingdoms/executor.js`, `src/modes/kingdoms/worker.js`: executors of a world (`kingdoms.executor`):
  serial, or a persistent `worker_threads` pool owning each colony for the whole game (blocking exchange on a
  shared signal, operation ids and pool epochs, duplicate and late answers discarded, timeout as an execution
  fault), summaries per block, colony blocks serialized and hashed by the workers in parallel and transferred
  without a copy (a save's capture, which is also the checkpoint; interval checkpoints), the hold in view's
  frame and the hold panels' keys and layouts handled by its worker, per-colony digests, full copies for tools and whole-world restore; test-only
  fault, order, delay and duplicate rules.
- `src/modes/kingdoms/hold_panels.js`: the Classic colony panels inside a hold view (h Colony Report, e Event
  Log, i dwarf sheets, w Warrior League, g Explorers' Guild): app-side panel state shaped like `state.ui`, keys
  and panel layouts run where the colony lives (this thread or its worker) on a view of its state for the view's
  map size, the Colony Report's trend samples kept beside the colony's state, an open panel following the view
  to the next hold; read-only on the colony, RNG-free.
- `src/modes/kingdoms/colony_block.js`: one colony serialized on its own (validated, the shared domestic policy
  left out and marked), its SHA-256 and decoding with the shared policy put back; the unit of World map saves
  and pooled checkpoints.
- `src/modes/kingdoms/atlas.js`, `src/render/kingdoms/atlas.js`: a seeded relief atlas, 2-7 independent founding
  footprints (`kingdoms.atlas.holds`, seven by default; no sea as salt water unless `kingdoms.atlas.sea`) with suggested and auto-placed sites, the atlas digest
  kept in world saves, native-resolution local terrain crops, a colony-centered camera over the surrounding
  world (drawn in the colony's season, darkened with its night, its water moving and its weather falling,
  the village kept clear of the dashboard) and the overview of routes, blockades, caravans and the holds (boxed
  in their colours with badges and names as on the site picker, `o` leaving their numbers alone), both in the
  Classic map frame.
- `src/modes/kingdoms/trade_route.js`, `src/modes/kingdoms/market.js`: deterministic weighted terrain routing,
  the route graph (minimum spanning tree plus `extraRoutes` alternatives under `maxDegree`) and the rules-based
  barter of food, water, wood and stone over it: one offer per pair and direction, shortest open multi-route
  paths with capacity on every route, reserve checks, a vital good's desired stock in ticks of need
  (`vitalDesiredTicks`, off, E175), atomic settlement, extinct holds closing their routes,
  the scenario's scheduled blockades (`kingdoms.atlas.scenarios`), per-good and per-hold books checked by
  `auditMarket`, and a bounded market chronicle; with diplomacy on (M5) contested routes, one-way aid caravans
  (a contested road keeps `contestLossShare` of turned-back cargo) and the foreign council's round, without it the M3 rules
  byte for byte; `market.js` keeps the market's creation, barrier loop, settlement and audit, and re-exports the
  primitives of `market_core.js`.
- `src/modes/kingdoms/market_core.js`: the market's primitives shared by the barrier loop and the foreign council
  (route status, capacity in transit, shortest open paths, the market chronicle, a hold's stock view, barter offers
  and their acceptance, the best barter for one pair), so neither imports the other; RNG-free.
- `src/modes/kingdoms/diplomacy.js`: the World map's diplomatic state in the market (`kingdoms.atlas.diplomacy`,
  M5): trust per pair in basis points, pacts with an end, a lot ceiling and a cooldown, alliances read as networks
  of three or more pacts, aid allowances (cooldown and a per-window cap), route contest states (calm, contest,
  truce) the scenario plots (contests of the busiest road, blights of the westernmost holds), and the market's
  hooks (deliveries, expired offers, aid, departures) as diplomatic bookkeeping; RNG-free.
- `src/modes/kingdoms/foreign_council.js`: the foreign council of every hold (M5): barrier upkeep (plots, contest
  stages, pact and request expiry, a lapsed request breaking its donor's pact), round upkeep (trust drift, route
  tension), the market's hooks (re-exported from `diplomacy.js`), one frame per round, eight candidate
  slots per hold (noop, two trade proposals, trade acceptance, pact proposal and acceptance, aid request or answer,
  route contest) with their mask, the rules choice (the World map's foreign councils are rules only, learned ones
  removed in E180) and a fixed-order resolver with typed outcomes.
- `src/modes/kingdoms/gate_metric.js`: the World map gate metric v3 (alive with three months of food and two of
  water in store, `kingdoms.evaluation.gate`, E177) that `kingdoms_eval` samples; pure.
- `src/modes/kingdoms/persistence.js`: World map saves in `saves/kingdoms/` (`kingdoms.save`): one generation
  holds every colony and the market of one tick, schema 2 JSON lines (a checksummed `nodedwarves-kingdoms`
  envelope with spec, atlas digest and every block's length and hash, then one base64 line per block: market,
  shared policy once, one per colony; schema 1 still loads), captured at once and written synchronously or in
  the background (`startWorldSave`, writes queued one after another), the previous save whose every block
  checks out kept as backup by rename and opened whole when the primary is damaged, size bound, archive cards
  read from the envelope line and the file length (with the holds' sites for the card's map), deletion confined to the world folder.
- `src/modes/kingdoms/digest.js`: versioned canonical world digest (per hold and market parts, schema 2),
  without presentation caches, UI state, storage ids or the policy file's path; a pooled world computes the
  hold parts in its workers.
- `src/modes/kingdoms/launch.js`, `src/render/kingdoms/`: regional terminal loop, world-wide time controls
  (frames due one loop delay after the previous began, measured world ticks per second beside the speed),
  World map saving (S, autosave, on leaving; the game pauses only for the capture, files written in the
  background, leaving waits for every write), market and report panels (the market's tabs on ←→ and scroll on
  ↑↓, the report's cards on the arrows with Enter visiting a hold, every hold's population sampled every
  `display.kingdoms_report.history_every_ticks` for the report's trend, never saved), the hold panels (h, e, i,
  w, g; from the overview they open the selected hold, Tab carries an open one to the next hold, Esc closes it,
  the market, report and legend replace it), teardown and local-map viewports over the Classic renderer
  (`render/kingdoms/local_frame.js`: one colony's frame with its village centre, its dashboard titled with the
  hold's name and the open hold panel laid out for the view, drawn by the colony's worker on a pooled world).

### `src/render/kingdoms/`: the Seven Kingdoms views

- `src/render/kingdoms/view_frame.js`: the Classic map frame around the Seven Kingdoms World map
  views: title and world facts in the top border, the hold's dashboard in the map's top-right corner
  (`display.mapInset` size and margins), the open hold panel over the map with its Classic keys and the next
  hold's in the key bar, the Classic legend over the map on `l` (its KEYS section listing the
  view's own keys, its pages and closing key in the key bar) and the view's keys as keycaps in the bottom border
  (`buildKeyEdge`), or a notice in their place.
- `src/render/kingdoms/hold_marks.js`: a hold's footprint outline (single lines, double for the selected hold) and
  its numbered badge with its name, in the hold's colour; shared by the site picker and the World map overview.
- `src/render/kingdoms/site_picker.js`: the World map site picker: the atlas filling a framed map (dimmed but
  for the lit footprint under a pulsing cursor), founded holds in their colours (`hold_<n>` keys) with outlines
  and badges, the planned caravan routes, a side panel (the hold being placed, region, centre terrain, farmland,
  water, forest and rock against a hold's needs, the verdict, the nearest hold, a legend and the holds list) or a
  status row on narrow terminals, and the keys below; read-only, never `Math.random`.
- `src/render/kingdoms/trade.js`: the World map's panels (the market on `m`, the world report on `r`) drawn over
  the dimmed overview inside the Classic map frame with their keys in its bottom border, their scroll limit and
  the report's grid for the terminal loop, and the speed label the views share.
- `src/render/kingdoms/market_panel.js`: the market panel's five tabs: Caravans (tiles with trades, caravans
  en route, open routes and offers waiting; every caravan on a trip bar from hold to hold, red when it turned
  back, aid caravans marked; the offers waiting with their time left and why they still stand), Routes (status,
  the two holds, length, travel time, load bar, a blockade's, contest's or truce's end), Goods (lots delivered per
  good with their whole flow, every hold's barter as bars), Diplomacy (the tally, trust between every pair with
  its pacts, pacts in force and alliances, aid requests open, roads under contest, truce or tension) and Chronicle
  (newest first, icons and hold badges, who did what to whom for every diplomatic event); read-only, RNG-free.
- `src/render/kingdoms/world_report.js`: the world report: world totals and the scenario's blockades on a
  timeline, then one card per hold in its colour (dwarves with a status mark and the trend the loop sampled, the
  four stores as bars against the stock target with warnings filled ▓, months of food and water at the current
  need with the Colony Report's thresholds, barter offered and accepted, main partner in the recent chronicle),
  the selected card in gold and kept in view; read-only, RNG-free.
- `src/render/kingdoms/panel_kit.js`: drawing pieces of the Seven Kingdoms panels: rows of coloured segments,
  fitting and wrapping, bars, hold badges, section rules, bordered cards and tiles in a grid, and the panel in
  the start menu's look (gold double border with its ornament, tab bar, scrolled body with a scrollbar, drop
  shadow over the dimmed map); theme colour keys only, pure.

### `src/ai/`: policy inference, observations and reward

- `src/ai/`: AI modules (policy and observation).
- `src/ai/observation_layout.js`: shared legacy/factored observation layout plans used by the training server and in-game policy inference.
- `src/ai/observation_v2.js`: game v2 observation features (STRATEGY.md G1, observation v3), all in [0, 1], joined to the strategic features so the training server and in-game inference compute them with the same code; the lode's (E239: the way to the Age's end, the surface veins left, the ore from below) are read only by a policy whose feature list names them (in `ai.training.trainer.featureNames` since E240, so a fresh training learns on them).
- `src/ai/outcome_reward.js`: compact outcome-tied training reward (population, avoidable deaths (`AVOIDABLE_CAUSES`, the single list the probes read; guild missions included), distress, reserves, progress, drawdown below the cycle population peak, extinction, and with the lode the way to the Age's end worked out and a bonus per Age ended, E239) used by `ai_server.js` and the evaluators.

### `scripts/test/`: contract suites (`npm test`) and their fixture

- `scripts/test/run_all.js`: `npm test`: every contract suite as its own Node process, several at once (`--workers`, auto from the chip; `npm run test:serial` one after another), the longest first by the durations of the last run (`.cache/test_times.json`), long suites split into shards (`SHARDS`), each suite reported as it ends and a failing suite's output printed in full; `--only <words>` (`npm run kingdoms:test`), `--verbose`.
- `scripts/test/shard.js`: shards of a long suite (`TEST_SHARD=k/n`, set by the runner): cases dealt round the shards by position, sections by their expected seconds (`runSections`); each case or section stands on its own; `TEST_TIMES=1` prints section durations.

- `scripts/test/test_config_contracts.js`: config contracts: every override block (scenarios, presets and their test templates, the World map's colony rules, the training and evaluation profiles) names only paths config.json holds, `--set` refuses unknown paths, and two traced seeded games read no key config.json lacks beyond `scripts/test/config_missing_allowed.json` (a list that may only shrink; `CONFIG_MISSING_WRITE=1` rewrites it) (included in `npm test`).
- `scripts/test/test_architecture_contracts.js`: architecture contracts: no import cycle under `src/` (`scripts/tools/import_cycles.js`, the checker itself tested on a small graph) and the game v2 task providers registered exactly in `PROVIDER_ORDER` (included in `npm test`).
- `scripts/test/test_chronicle_retention_contracts.js`: Chronicle retention study contracts: retained claims, source integrity, bounds, replay and RNG purity (included in `npm test`).
- `scripts/test/test_legend_panel.js`: complete surface/deep symbol visibility (the weather particles when the map draws them and the ruins' own section included), the closing KEYS section reachable at every size, responsive pagination, color bounds and real arrow-dispatch contracts (included in `npm test`).
- `scripts/test/test_map_clarity.js`: map clarity contracts (against the active theme's `background`): per season, terrain groups (open land, forest, water, rock) apart in OKLab colour, gameplay glyphs apart from every terrain colour and readable on a dark terminal, roads unlike mountains, watchtower glyph unlike road glyphs, every map glyph of the classic glyph set a CP437 character and of the other sets a CP437 character or one of the shipped map font (but the cartography's stippled rock, Braille patterns no other map symbol uses), every path a glyph set names a config value of its type and in every glyph set no two map symbols sharing a glyph but the listed groups (the other characters, merchant, camp caravans and Underrealm hostiles, share the hollow face ☺ while the dwarves keep ☻, each character's colour apart from the dwarves, the story focus colours, the delvers and the other characters in every theme), moving water apart from the other terrain groups and the gameplay glyphs at its brightest and darkest frame, and the animated map colour-only, frame-stable for one clock, still without a clock and free of `Math.random`, weather particle glyphs of their own and weather drawn only on terrain (never roads), weather as atmosphere (the drought's straw and the cold's frost apart from the other terrain groups and every gameplay glyph in the seasons the weather comes, the snowy trees apart from water, rock, the frost and every gameplay glyph, gameplay glyphs readable under the darkest cloud; on the full renderer every glyph kept, buildings and roads in their colours, frame-stable, nothing without a clock or with the option off, a storm's night equal to a night without weather, no `Math.random`), ruin glyphs of their own (CP437, apart from every map symbol, terrain glyph and weather particle) readable on a dark terminal mixed into every open-land, hill and forest colour, frame-stable, absent without a clock or with the option off and free of `Math.random`, and altitude belts (conifers in the forest group and alpine meadow in the open-land group every season, the snowfield apart from every gameplay glyph; on a highland world conifers, meadow and snow present, more snow in winter than in summer and in cold weather, only the conifers changing glyph, terrain types untouched, levels pure and cached, nothing with the option off, no `Math.random`), the spring blossom on broadleaf forest only (never on a fir, with either glyph set), the cartography (its glyphs CP437, the stippled rock's Braille patterns apart, and its own but for the empty ground, the field at rest and the shore, never a ruin's or a weather particle's, its lines readable on a dark terminal, its water backgrounds apart from the map's, every gameplay glyph readable on the marsh and the beach and the figures, boats, weirs and ice holes on the water, on the ground kept under them), the Underrealm view (rock drawn without a glyph as a mass of stone lighter than the unlit cave floor, its edge never the dark background, CP437 glyphs, the delvers, raiders and lifts readable on every rock layer's floor and in its river from darkness to full light, the water drawn, the fog hiding the unexplored floor and the delvers walking only the explored one, the same clock the same floor and a still floor without one, the animation colour-only, the old wall glyph with the option off, the state unchanged, no `Math.random`), and day and night on the full renderer: nothing without a clock, with the option off, in daylight or at speeds where a day flashes by (every speed level checked), the day longer than the night, glyphs and building colours unchanged at night while fields, wild herds, the merchant and a dwarf the story follows darken, roads gold and buildings, roads and lit cells readable on their night background, warm lantern light near the village and dark land far from it, soft dusk and dawn, a foreground ending in 40-47 never read as a background (the cell still darkens) and no `Math.random` (included in `npm test`; `--config <file>` checks a palette draft).
- `scripts/test/test_ruins_contracts.js`: ruins contracts on six seeded worlds: the plan deterministic and cached purely, on open land, hills and forest only (broken bridges on rivers), inside the map with no empty feature and at least six kinds of ruin, drawing changing only the plan's terrain cells (never a road; crop marks keep the glyph and leave in winter), nothing with the option off or below ground, a feature built over hidden whole, the lens naming the ruin in English and Italian without a raw key, no `Math.random` and no state change (included in `npm test`).
- `scripts/test/test_cartography_contracts.js`: cartography contracts on five seeded worlds (coast, canyon plateau, lakeland, river valley, great range): the plan pure and cached (same world same plan, no `Math.random`, the state untouched), the classic map with the option off, the classic look asked for, no colours and below ground, the World map's holds off, road cells kept exactly, every glyph classic, blank or the cartography's, springs on the rivers and falls within their count, stippled rock faces on the canyon plateau (every rock face a Braille pattern, the sample face denser on its uphill half, scree only on quiet land), sea bands, foam and beaches on the coast, the ground kept under a boat (dimmed) and left alone under a swimmer or on plain land, no day background left at night and the water still reading as water, the legend's springs, falls and stippled rock only with the option on, the export's frame in English and Italian (border, title, compass, legend, scale, no raw key, the middle of the map uncovered, nothing with its switch off or on a small map) and a real export embedding the shipped map font byte for byte, drawing with it first and pinning the stippled rock's Braille to its cells (included in `npm test`).
- `scripts/test/test_glyph_font_contracts.js`: map glyph sets and the shipped map font (E254): the font's regular and bold faces and their licence present, named as `display.font` says and drawing every glyph of every set; the extended set the config's own glyphs, the classic set changing exactly its paths, a set never writing a gameplay path, a value of another type or the prototype; the Options choice listed and applied, loaded colonies (an old save's glyphs) following the current config and the player's set, the state's terrain glyphs with them; a colony founded with either set the same colony tick by tick but for its glyphs, the classic frame free of extended glyphs and the extended one showing them; `npm run font:install` in a scratch folder (install, check, a different file kept, `--force`, uninstall) and its per-user folders, registry names and terminal hints (included in `npm test`).
- `scripts/test/test_map_studio_contracts.js`: map studio contracts: every format inside the studio's bounds with map cells of the picture's shape and a name in every language, the export's arguments carrying exactly the choices made, the preview the export's own world (terrain and archetype, any kind of world and a chosen one, no `Math.random`), the keys through the four steps (choices, typed seed and size checked, Esc back and home), the export as a child process with its progress, files, failure and Esc stopping it, batches of worlds (the seeds after the chosen one, `--count`, the seed range on the card, the progress over the worlds never going back, seeds kept inside the batch's range), every step in English and Italian at three sizes (no raw key, Italian cutting no more rows than English), the preview's shape kept, and one small real batch of two worlds writing a PNG and an SVG for each seed (included in `npm test`).
- `scripts/test/test_wild_herds.js`: wild herd view contracts on two seeded games in every season: columns on the route led by the herd with a heading, summer and winter ranges in the right seasons, glyph counts within the settings, cells inside the map on open land (a forest edge only at rest) and away from disturbance, tighter at night than by day, the winter coat in the frame, the lens's items and facts in English and Italian without a raw key, the old drawing with the option off or without routes, no `Math.random` and no state change; stage 2 with `hunting.ranges` on (E195): herd books tick by tick, the exact spring growth, the harsh-winter loss, the yearly quota, residents, groups drawn on their ranges, replay, no new route field with the ranges off (included in `npm test`).
- `scripts/test/test_terrain_variety.js`: relief generator contracts, for the game's worlds and for varied worlds (E205): same seed same world, all world archetypes drawn, low mountain-layout overlap between worlds, few closed rings, real summits, food/pasture/stone/mountain floors, walkable and water shares (a coast's sea up to 30% and reaching the border); the sea as salt water (only sea cells change and only on coast worlds, none built on or a water source, deep water not walked, the shallow band waded, the tidal reach along the water, brackish cells no source, the lens's depth in English and Italian, the legend entry only with the switch on) (included in `npm test`).
- `scripts/test/test_fishery_contracts.js`: fishing, sea and coastal water contracts: no new state or building with the switches off, fish bodies (every water cell in one body of its kind, a diagonal river one body and one across a marsh, the sea and the grounds beyond the edge with a capacity), logistic growth within [0, K], on a coast world played with everything on: stores never negative, huts built, fished and by their water, jetties on the shore with boats within their number, a village by the sea, every fished body's stock within [0, K] and its take within the year's quota, fish landed, eaten and cured (some salted), boats sailing with their crews drawn on the sea, salt raked, drowning an avoidable death, the frame, the lens rows and the report rows in English and Italian without a raw key, the legend entries only with the switches on, replay; the lens turning a hard-drawn well brackish and rain bringing it back, cisterns filling only in rain up to their capacity and counted at their wet-weather mean; fished treasures (no draw when off, contents within their ranges, prestige only from a coffer, every grade, the Event Log entry) (included in `npm test`).
- `scripts/test/test_water_salt_contracts.js`: salt for the land, weirs, ice and swimming (`FISHING.md` 14): no state with the switches off, the crossing rules (ford, swim, ice, bridge, thin ice at the ends of the frost), bridges planned on the busiest water cells and uses fading, the run home before a raid on the travel field with `flightByPath`, the salt store and the herds' reserve; on a seeded game with everything on: rock salt mined, licked and used to salt provisions, the store within bounds every tick, weirs on run rivers within their number and spacing and the run's share kept, crossings walked, bridges raised over the water, no structure in a river or a lake (`display.terrain.buildBlocked`), frozen water in its ice colours, a swimmer on its water background, the lens and the report's salt row in English and Italian, a thin-ice drowning avoidable, told and translated, replay (included in `npm test`).
- `scripts/test/test_patrol_contracts.js`: raids of place and guard patrols: nothing with the switches off (patrols need raids of place), work areas beyond the village radius busiest first and a watchtower's cover weighted down, the strongest share of the able guards sent off their jobs, out of the job pool and counted at work, every patrol ended out of the raid seasons; on a seeded game with a raid every season: patrols only in the raid seasons, dwarves far from the beasts at work during a raid, fights that slay, kill or stun, every raid death booked once, the Event Log in English and Italian, replay (included in `npm test`).
- `scripts/test/test_lode_contracts.js`: the lode Age end (`endgame.trigger` `lode`) and the mines' places by level (`structures.mine.minersPerLevel`, `maxPerVillage`), on by default since E228 (the artifacts mode kept as the off case): no lode state and `minersPerMine` places when off; the books (weighed ore only, stone never, never above the reserve, booked once by source); on a seeded game with the council's mining rule the books add up, the mines are worked with the stone at its target, the Age ends at the end share and the Event Log tells when the surface veins ran dry and that the lode was worked out, replay; the dashboard, the Colony Report and the lens on a mine show the lode in English and Italian without a raw key; the AI's lode (E239): the observation's lode features in [0, 1] and equal to the reward's progress, the reward's lode term paying one whole Age plus the new Age's progress across an Age end and the Age-end bonus once (included in `npm test`).
- `scripts/test/test_latrine_contracts.js`: latrine levels (`health.sanitation.levels`, on by default since E227): off every latrine level 1 and no raises kept; on a seeded game the lowest latrine raised while one stands below `levelMax`, a new one built only when every latrine is at its maximum, fewer latrines serving about as many dwarves, the lens showing what a raised latrine serves in English and Italian, replay (included in `npm test`).
- `scripts/test/test_telemetry_report_contracts.js`: Colony Report bounded pages, read-only/no-RNG rendering, verdict rules (food and water against need and months in store), config thresholds, Overview tiles and diagnosis forces (two columns when wide, evidence, no hidden next-year climate), the player-language header and calendar, status marks that differ by shape and the colour-blind palette (apart in OKLab under protanopia, deuteranopia and tritanopia), the tab bar, clamped scrolling of long pages, history bounds and samples, and lossless wrapping (included in `npm test`).
- `scripts/test/test_kingdoms_executor.js`: Seven Kingdoms M4 executor contracts: digest parity with 1, 2, 4 and 7
  workers at every barrier across offers, departures and deliveries, reordered, delayed, duplicated and stale
  answers, apply and advance faults (throw, exit, hang) recovered from the checkpoint, saves across executors,
  save blocks equal to the checkpoint, the shared policy stored once, projections, worker-drawn frames and hold
  panels (the serial colony's panel state and layout),
  the terminal loop with background saves and the wait on leaving, settings and pool teardown (included
  in `npm test`, in shards; `--full` plays 1,000 ticks).
- `scripts/test/test_kingdoms_world.js`: Seven Kingdoms M3 contracts: seven-hold generation and route graph (5 seeds,
  20 with `--full`), multi-route barter and crisis blockades, seven-hold views at three sizes (the local view
  framed like the Classic map, with the hold's dashboard top right and the keys in the bottom border; the world
  report's cards with the selected one in view, its blockade timeline and trends, the market's four tabs), the
  hold panels (report, events, dwarves, league, guild) at three sizes in English and Italian (keys, Esc,
  Backspace, the next hold, read-only, no `Math.random`), resume at
  137 and around a delivery equal to the continuous run, backup recovery, corruption, bounds and deletion, the
  menu to site picker to world to save to menu to resume flow without leftover listeners (a hold's report and
  Event Log opened from the overview and carried to the next hold included), and the local view's
  surroundings in the colony's season, night, water motion and weather (included in `npm test`, in shards).
- `scripts/test/test_kingdoms_diplomacy.js`: Seven Kingdoms M5 contracts: a pact kept and expired and one broken by a
  lapsed aid request, aid requested and delivered, a scenario contest that seizes part of a caravan, closes the
  road, ends in a truce and reopens it, then a contest from the road's tension, the candidates and mask (slot 0
  always valid, read-only, invalid choices refused) and the M3 rules with diplomacy off, books audited at every
  barrier (included in `npm test`).
- `scripts/test/test_kingdoms_contracts.js`: flag, the home screen and the colony door (Continue, U, N and L, Esc back one screen at a time), the Seven Kingdoms menu (groups, ←→ settings, seed entry and
  history), the site picker (cursor moves, Shift jumps, Tab back to the suggestion, marking, undo, the
  founded spec), world controls, viewport/resize purity and isolated colony equivalence (two-hold World maps
  without trade; short in `npm test`, ten seeds with `--full`).
- `scripts/test/test_kingdoms_trade.js`: market timing, routes, reserves, capacity, recovery, Atlas rendering (a
  caravan on its trip bar and the market's tabs at 80x23 in Italian) and
  1,000 seeded conservation batches with deterministic replay (included in `npm test`).
- `scripts/test/test_lens_contracts.js`: lens contracts: settings, opening at the village centre, the cursor on allowed cells only (the dashboard stepped over, the map edge stopping it, Shift by `shift_step`), Tab nearest first and Shift+Tab back, following and its end, the panel inside the map and below the dashboard, never over the cursor, rows within width with no raw key or placeholder at 80x24, 120x40 and 180x56 in every language, every terrain (Underrealm floors included) and building named, tints that keep every glyph, are frame-stable and stay off without colours and underground, event targets, the Event Log entry on top, the lens key bar and `setManualPause`, the detail view (d on and off, the followed dwarf first, Tab and Shift+Tab over every element in order, the element reset by a move, Enter's dwarf, the full-height panel inside the map, off the dashboard and the cursor, rows and title within width with no raw key or placeholder for every element of many tiles at three sizes in every language) and a description for every building; no `Math.random`, no state change (included in `npm test`).
- `scripts/test/test_event_text.js`: event-text translation contracts: every template round trip, at least 95% of the event types of two short seeded games translated, English unchanged, no `Math.random` and no event change, cut and unknown messages, chapter titles and transition messages, and the Italian Event Log, story ribbon and transition panel at three sizes (included in `npm test`).
- `scripts/test/test_i18n_contracts.js`: translation contracts: every language has every English key with the same placeholders, config-driven labels, legend entries and tips translated, every English key used by the code, the start menu and the English lore pools equal to the code's and every language's pools of the same length, the start menu and every in-game panel (each Colony Report page and a guild mission profile included) drawn in each language at 80x24, 120x40 and 180x56 with no row overflow, no raw key and no more rows cut with an ellipsis than in English, and rendering free of `Math.random` and state changes (included in `npm test`).
- `scripts/test/test_guild_contracts.js`: Explorers' Guild contracts: absent when off, parties within the rank cap, explorers off the map (checked at the first real departure) and counted at work, points and ranks, deterministic save round trip, measured levy recall, guild deaths avoidable, explorers away neither victims nor defenders of a surface raid, beer counted at its thirst relief, only live offers the recruits at hand can staff, points rated on the party that left and none for a lost party, long trips only from inside a field season, the adopted later start and half cap, stage 2 effects (adopted defaults, nothing granted or recorded when off, a boon granted once per returning party and none when recalled, timed expiry, raider watch lowering a raid's toll; stage 3 seals and charts holding only on their floor, seals capped and wearing away, charts expiring), read-only RNG-free panel, the panel's cards and profiles at every size (CP437 glyphs and theme colours only, the selected card in view, card-grid arrows, profile scrolling, routes traced step by step from the village to the destination), and the sealed gate scene with the guild off (CP437 glyphs, theme colours, large and compact gate, caption fallback, still without a clock, animated on it) (included in `npm test`).
- `scripts/test/test_save_contracts.js`: lossless graph, resume, recovery, presentation, menu, save deletion and AI isolation contracts.
- `scripts/test/test_scenario_contracts.js`: curated scenario, filtered test-template reuse, precedence, save pinning and standard-game/PPO isolation contracts.
- `scripts/test/test_recipe_contracts.js`: recipe validation, recipe-only train arguments, phase configs, policy-owned cadence, v1-policy refusal, the `ai.training` key surface, full-vector train/play observation parity, the shared avoidable-death definition, seeded snapshot futures, the gate's Age mode (a game stopped at the first Age end equal to the unstopped one up to it, the common-span population, the efficiency rule as the primary test) and scorecard contracts (included in `npm test`).
- `scripts/test/test_policy_fixture.js`: deterministic small v2 policy (trainer file schema, seeded weights) used by contracts and validators instead of a promoted policy.
- `scripts/test/test_narrative_contracts.js`: deterministic structured-event, identity, legacy, retention, serialization, renderer, and isolation contract suite (included in `npm test`).
- `scripts/test/test_time_controls.js`: deterministic E4.3 speed, pause, single-step, auto-protection,
  supported-width rendering, manual precedence, inset vitals, key bar, first-game tour and tip panel, the
  weather clock (stopped by a manual pause or a story hold, rain frozen on the map while paused and falling
  again after), and AI/headless isolation suite (included in `npm test`).
- `scripts/test/test_chronicle_contracts.js`: deterministic E5 ledger, biography, Chronicle integrity,
  reset, export-hash, density-bound, and AI-observation isolation suite (included in `npm test`).
- `scripts/test/test_world_legacy_contracts.js`: deterministic E6 schema, migration, retention, remapping,
  rendering, multi-cycle, and AI-observation isolation suite (included in `npm test`).
- `scripts/test/test_epic_conflict_contracts.js`: deterministic E7 identity, promotion, siege lifecycle,
  rivalry, legacy, rendering, retention, serialization, and AI-observation isolation suite (included in `npm test`).
- `scripts/test/test_saga_refinement_contracts.js`: bounded cause diagnostics, actor-family guards, political identity/outcome, dormant grace, terminal retention, serialization, RNG and observation contracts (included in `npm test`).
- `scripts/test/test_legacy_effect_contracts.js`: inherited-effect evidence, consumer, decay, caps, migration, serialization, RNG and PPO isolation contracts (included in `npm test`).
- `scripts/test/test_road_routing_contracts.js`: deterministic road dominance, actual-mover, RNG, work-family, cache, reload and PPO contracts (included in `npm test`).
- `scripts/test/test_social_memory_contracts.js`: focused long-arc support/burden, mood, shock, decay, disabled-mode, and save contracts for M1.
- `scripts/test/test_core_simulation_contracts.js`: deterministic economy, consumption, population, structure, movement, raid, save, and read-only measurement contracts, geological Underrealm floors (the caves floor's features, every open cell reached from the lift, same seed same floors, no `Math.random`) and their water (where its rock holds it, the river walkable and deep water not, the first floor's river under the surface river, dry floors with the switch off) (included in `npm test`, in shards).
- `scripts/test/test_governor_contracts.js`: game governor action-envelope contracts (external camps, contracts, ruins, Underrealm, warriors, social) and warrior/social observation parity across JS, JSON and compact transports (included in `npm test`).

### `scripts/validate/`: milestone validators

- `scripts/validate/validate_kingdoms_world.js`: milestone-only World map validation: seeds × scenarios played to 8,000
  ticks with the books audited at every barrier and a save round trip (`npm run kingdoms:validate`, report in
  `debug/kingdoms_world_validation_latest.json` or `--out`); `--executor workers` with `--parity-every K`
  plays a serial twin and compares the world digests every K ticks; each row carries the deliveries by pair and
  their concentration and, with diplomacy, pacts, alliances, aid, contests and reserve refusals (`--seeds dev20`:
  the 20 development seeds).
- `scripts/validate/validate_save_continuity.js`: milestone-only short/long deterministic uninterrupted-versus-resumed validation.
- `scripts/validate/validate_scenarios.js`: milestone-only two-seed catalog validation, long pressure runs, checkpoint restoration and policy compatibility (promoted policy, or the test fixture while none is promoted); each case in a fresh worker thread with its own save folder (`--workers`, auto from the chip).
- `scripts/validate/validate_world_legacy.js`: deterministic two-/five-/ten-cycle E6 state-growth, balance-signal, and stop-rule validator; baseline and candidate runs in fresh worker threads (`--workers`, auto from the chip).
- `scripts/validate/validate_road_routing.js`: fixed P3.3 per-seed/aggregate economy, travel, gathering, invalid-value and optional timing gate (`node scripts/validate/validate_road_routing.js`).
- `scripts/validate/validate_epic_conflicts.js`: deterministic full-siege, collapse-guard, and repeated-siege E7 validator.

### `scripts/ai/`: training, evaluation and the champion

- `scripts/ai/build_snapshot_bank.js`: mid-game snapshot bank for training starts (STRATEGY.md S4d; each finished game recorded in `game_<g>.json`, so an interrupted build resumes, E220): plays games through `ai_server.js` (council or a policy; `--plan gate`, the default of `ai.training.recipe.snapshotBank.plan` since E83, plays the gate horizon's games at full difficulty with the endgame on, `--plan training` randomized training resets; with `--scenarios` game g plays scenario g mod n, recorded in the manifest) and saves gzip states at fixed ticks.
- `scripts/ai/ai_registry.js`: candidate registry (STRATEGY.md step A): official gated verdicts from `scripts/ai/scorecard.js` and `experiments/replicates.js` and live-guardrail stops from `scripts/ai/train_recipe.js` appended to `models/registry.jsonl`; `--backfill` records past replicate scorecards.
- `scripts/ai/ai_train.js`: autonomous training loop (STRATEGY.md step A3, `npm run ai:train -- --hours <h>`): alternating fresh and continuation cycles from `ai.training.loop`, the hour budget sized into a cycle plan from `ai.training.loop.estimate` (cached snapshot banks known in advance, measured pace once a cycle ran; `--dry-run` shows the plan), staged gate against the champion, automatic promotion with the champion archived, an incremental line (E250: the continuing cycles start from the leader, the best candidate by its gain against the champion over the fixed and its own fresh games, at first the champion; `--leader <policy>` starts it from an earlier run), the hour budget a deadline at which a running cycle is paused and an interrupted cycle resumed at the next call when its settings are unchanged (E220), patience stop, a short console report (health lines and coloured verdicts) with the full output in `<session>/train.log`, resumable state in `<session>/loop.json` and `debug/ai_train_latest.json`.
- `scripts/ai/hardware.js`: hardware auto-sensing (STRATEGY.md A8): chip, performance/efficiency cores and memory (macOS `sysctl hw.perflevel0/1`), and the training and evaluation worker counts of `"workers": "auto"` from `ai.training.recipe.autoWorkers` (speed only, never results); the Node.js pin (E89): `checkNodeVersion` against `package.json` `engines.node`, `nodeMajor` for cache keys, `childEnv` so the Python trainer starts this same Node; used by `train_recipe.js`, `scorecard.js` and `ai_train.js`.
- `scripts/ai/ai_train_report.js`: console report helpers of the loop: cycle estimates and budget plan, training health of the trainer's latest log window against `ai.training.loop.report.watch`, health line and green/orange verdict lines (colour only on a terminal, never with `NO_COLOR`).
- `scripts/ai/ai_champion.js`: champion archive (`models/history/`, git-ignored) filled before every promotion and `npm run ai:rollback`.
- `scripts/ai/ai_status.js`: read-only plain-language training status (`npm run ai:status`): champion and its latest numbers, last preflight, last loop, every candidate with its verdict and reasons, progress since the last promotion.
- `scripts/ai/ai_preflight.js`: preflight before training (STRATEGY.md step A, `npm run ai:preflight`): config, champion, registry, trainer tests (parity, zero-update ratio, guardrails) and a two-run determinism check; report in `debug/ai_preflight_latest.json`.
- `scripts/ai/train_recipe.js`: single training entry point (STRATEGY.md T1, `npm run ai:train:recipe`; a continued run (`--from`) learns on its start policy's feature list, a fresh run on `ai.training.trainer.featureNames`, E240; `--resume` goes on with an interrupted run folder started with the same settings (`start.json` fingerprint): finished phases kept (`phase_<name>.done.json`), the trainer from its last update, E220): runs `ai.training.recipe` into a self-contained run folder (frozen phase configs, effective recipe, logs, policy; with `scenarioFocus` the phase configs carry scenario weights shifted toward the `--from` policy's weak scenarios), builds or reuses the cached snapshot bank (`--bank-only` stops after it; a `--bank` given by hand must carry the run's bank key), never writes `models/`.
- `scripts/ai/scorecard.js`: single evaluator and promotion gate (STRATEGY.md T3, `npm run ai:scorecard`, `npm run ai:promote`): plays a policy at its own cadence and the council on the `ai.evaluation` horizons (20,000-tick mix of the standard game and the hard scenario tier as the gate horizon, 8,000-tick eval plan as the guard horizon; fixed games re-seeded from the champion, per-scenario and per-tier breakdown, council floor and baseline path) through `experiments/challenge_probe.js`, caches results by simulation sources, config, horizon and player content in `.cache/scorecard/` (each game kept in `<key>.parts/` as it ends, so an interrupted evaluation resumes, E220), and promotes to `models/policy_best.*` only when the gate passes; `ai.evaluation.gate.mode` `age` (E237, the default since E238; `rpp` the fixed 20,000-tick gate) plays the gate horizon to the first Age end and judges it by the efficiency rule (the Age end sooner, the common-span population, extinctions and Ages not ended); with `lineage` (the training loop's leader, E250) the candidate's fresh gate-horizon games are played even after a failed screen and scored with the fixed ones (`lineageDecision`).

### `scripts/kingdoms/`: Seven Kingdoms runs, benchmarks and evaluation

- `scripts/kingdoms/kingdoms_headless.js`: seeded World map runs (given or auto-placed sites, scenario, save and
  resume, per-barrier audit, `--executor workers`) with a JSON summary and world digest, through the same world
  coordinator.
- `scripts/kingdoms/kingdoms_bench.js`: Seven Kingdoms performance profiles (`npm run kingdoms:bench`): foundation (2, 4
  and 7 holds), standard (about 1,050 dwarves) and late (tick 8,000) worlds on the serial oracle and 1, 2, 4
  and 7 workers in rotating repetitions (world and colony ticks per second, block percentiles, barrier idle
  share, colony imbalance, GC, peak RSS, save capture pause, save time and size, digest parity, sustained speed
  levels) and the terminal loop at 1x (`--tui`: ticks per second, frame intervals, key-to-frame latency,
  autosaves, the wait on leaving);
  snapshots cached in `.cache/kingdoms_bench/`, report in `debug/kingdoms_bench_latest.json`.
- `scripts/kingdoms/kingdoms_eval.js`: World map evaluation and gate (`npm run kingdoms:eval`): the current game against a
  candidate (another full config, `--candidate-config <file>`, and/or the candidate's holds run by the Classic
  champion, `--domestic policy`, E178) on paired worlds (sites in order and mirrored), gate metric v3,
  extinctions, famines and avoidable deaths per 100 dwarf-years, seeded bootstrap intervals, no minimum gain
  (E179); `--split reduced` (12 worlds at 8,000 ticks) or `gate` (48 fixed and 48 fresh at 20,000, about 43
  hours; `--ticks` and `--worlds` for a shorter confirmation); each world cached in `.cache/kingdoms_eval/` as it
  ends, report in `debug/kingdoms_eval_latest.json`.

### `scripts/bench/`: benchmarks and the simulation fingerprint

- `scripts/bench/headless_benchmark.js`: deterministic headless benchmark CLI for long-run tuning and validation; every (variant, seed) game in a fresh worker thread of its own (`--workers`, auto from the chip; 1 plays them one after another), rows in seed order.
- `scripts/bench/sim_fingerprint.js`: full-state canonical fingerprint of seeded no-AI games at fixed checkpoints (`--save` before, `--compare` after; `--ignore <keys>` leaves a write-only measurement block out of the hash; each game in a fresh worker thread, `--workers`, auto from the chip) for bit-identical refactors and optimizations (`npm run sim:fingerprint`).
- `scripts/bench/ensure_benchmark_baseline.js`: baseline cache guard that auto-refreshes cached baseline reports when benchmark profile metadata mismatches.
- `scripts/bench/compare_benchmark_reports.js`: report-to-report benchmark diff CLI for cached baseline/candidate economy, Underrealm, legacy, and epic-conflict comparisons.

### `scripts/tools/`: audits, map export and housekeeping

- `scripts/tools/review_chronicle_retention.js`: read-only snapshot/replay study of Chronicle density, source integrity, saga-status coverage, bounds and deterministic export hashes.
- `scripts/tools/config_trace.js`: preload (`NODE_OPTIONS=-r`) that records which config paths a run reads, for the config audit, and the reads of keys config.json lacks (`?path`); `install` and `takeReads` for in-process use.
- `scripts/tools/config_missing.js`: the keys a traced run read but config.json lacks (the `?path` entries of one or more trace files), each with the number of processes that read it.
- `scripts/tools/audit_config.js`: config audit (trace-based never-read keys, section classes) the `CORE_KEYS` tuning surface and the screened `FROZEN_KEYS`.
- `scripts/tools/export_map.js`: CLI map export pipeline (PNG + SVG, its config and season helpers in `src/render/map/map_export.js`): the map alone (no game frame, key bar, dashboard, ribbon or panels) inside the cartographic frame of `src/render/map/map_frame.js` on the surface (`--frame=false` without it, `--language` for its texts; the game passes the player's language and the colony's name, tick and dwarves in its snapshot), by day and by night (`--time`, default both: the night version is the same state at the middle of the night, cell backgrounds kept), optionally after `--ticks` of seeded play by the council (structures, fields and roads kept; dwarves, herds, raids and the merchant left out) stopping at the next settled spring or summer unless `--season` is given (the season's end by default, its transition finished), the shipped map font (`display.font`) embedded in the PNG's page and the SVG so a picture looks the same on every machine (`--font` uses installed fonts instead), glyphs a fallback font draws (the stippled rock's Braille) pinned to their cells, the PNG and SVG at an exact `--resolution` (pixels) or `--paper` size and `--dpi`, about `--rows` (90) map rows at any size (or rows of `--fontPx` pixels, or an explicit `--scale`), a scenario's world and rules (`--scenario`) or one kind of world (`--archetype`), progress lines for the map studio (`--progress`), the founding picture (`--ticks=0`) as deterministic as a played one, behind `npm run map:export` and the presets `map:screen`, `map:4k`, `map:poster:a3`, `map:poster:a2` and `map:poster:seasons` (12,000 played ticks, output in the git-ignored `maps/`).
- `scripts/tools/install_font.js`: `npm run font:install`: the shipped map font (`display.font`) copied into the user's fonts folder without administrator rights (macOS `~/Library/Fonts`, Linux `~/.local/share/fonts` then `fc-cache`, Windows `%LOCALAPPDATA%\Microsoft\Windows\Fonts` with its per-user registry entry), a file with the same bytes left alone and a different one replaced only with `--force`, `--check`, `--uninstall` (only files it installed), `--dir` for another folder; ends with where to choose the font in the terminal it runs in (a program cannot set a terminal's font).
- `scripts/tools/font_cmap.js`: a TrueType font's full name and the characters it draws (`cmap` formats 4 and 12), for the glyph and map clarity contracts.
- `scripts/tools/import_cycles.js`: import cycle checker: Tarjan's algorithm over the relative `require` graph of `src/` (top-level and lazy requires alike), prints every cycle with its edges and exits 1 when there is one; used by `scripts/test/test_architecture_contracts.js`.
- `scripts/tools/clean_debug.js`: debug artifact housekeeping utility (transient cleanup + run retention).
- `scripts/tools/worker_pool.js`: shared worker-thread pool of the measurement tools (`runWorkerPool`, `serveWorkerJobs`): independent jobs on several cores, results in job order, a fresh worker per game (`fresh`) or a few long-lived workers for many short pure jobs; `--workers auto` is the evaluation count of `scripts/ai/hardware.js`; speed only, never results.
- `scripts/tools/audit_narrative_producers.js`: deterministic source audit that reports direct legacy-only `pushEvent` producers outside approved structured boundaries.

### `experiments/`: measurement tools

- `experiments/`: measurement tools used by the `DEVELOPMENT.md` protocol.
  - `challenge_probe.js`: in-process scorecard for synthetic players and trained policies (`policy:<file>`, game JS inference): stock flows, reserve autonomy, labor mix, deaths, outcome-reward score, progress; eval plan, the `npm start` game or a mixed list of both (`--plan mixed --scenarios`), with `--set` A/B overrides; optional per-decision signal rows (`recordSignals`) for the reward screen; `runEpisode` is exported with optional read-only hooks (`action`, `after`, `stop`) for other probes and starts from a saved snapshot when the task names one (`task.snapshot`, snapshot_probe); `stopAtAge` (an option sent to the workers, the scorecard's Age mode) ends a game at the first Age end and adds its tick and population series to the summary.
  - `snapshot_probe.js`: snapshot A/B for point changes (STRATEGY.md Q3): `build` saves mid-game states of the scorecard's games at fixed ticks (gzip v8, manifest with the advance at each tick), `run` plays a variant from those states with `--set`/`--sets-file` up to the first Age end and records milestones (rooms, artifacts, depth), readiness-gate time shares, deaths and the workforce (mean population, idle (guild explorers away counted at work) and hungry-or-thirsty shares, avoidable rate per 100 dwarf-years, W), `compare` gives paired effects overall and per tier.
  - `solidity_probe.js`: solidity scorecard of plan P (STRATEGY.md P0): plays the scorecard's episodes with a read-only tracker (every 20 ticks, closed per season) and judges stability, self-sufficiency, workforce and advance with the fixed P0 thresholds, population reported only; season rows also carry wells, houses and all structures standing, settlements, upgrades and build sites at once, lodges, explorers away, avoidable deaths by cause, the guild rank and the share of samples each guild boon is in force; Explorers' Guild members away count as able adults at work (`life_stages.workforceState`) and each game carries the guild's counters and measured recalls and its hunting and wild herds over the first Age (`hunting`, E195) its surface raids and the guards' patrols (`raids`: raids, deaths, fights, beasts slain, guards fallen and wounded) and, when they are on, its fishing, sea and coastal water (`fishery`: fish landed, eaten, cured and spoiled, the share of the food, the fished bodies' stocks, boats, trips, losses, drownings, salt, cisterns, stills and treasures); forced lever profiles (`--profile`), long runs stopped at the first cycle end (`--stop-at-cycle`), every k-th game of the plan (`--stride`) or listed games only (`--seeds`), `--report` prints the axis tables.
  - `spec_probe.js`: the X1 game specification judge (STRATEGY.md plan X): reads a solidity-probe run played to 40,000 ticks and stopped at the first Age end (`--age`) and optionally a 20,000-tick run (`--long`, new-Age founders), and reports per tier (standard, hard) every target S1-S4 with its value, band, gap (0 inside the band, else the relative distance) and the total gap the X3 calibration drove down (its search, `calibrate.js`, is in git at the v3.4.0 tag).
  - `preset_probe.js`: start-menu preset calibration (E182): `run` plays every preset of `startup.scenarios` with the council on the same seeds as the free colony to the first Age end (child processes, resumable JSON lines, `--config` for a candidate file), `report` judges each preset's tier against the free colony by the fixed rules in the script (first-Age population ratio, avoidable-rate ratio, 20% drops, Ages not ended, extinctions).
  - `map_realism_probe.js`: map realism probe (E183): builds the Classic terrain a new game founds on many seeds (`--count`, `--seeds`, `--cols`/`--rows`) and measures it in display space against reference bands from geomorphology and landscape ecology (hypsometric integral, variogram Hurst exponent, closed hollows, Horton bifurcation ratio, Hack's exponent, river sinuosity, lakes with an outlet, patch fractal dimension, single-cell patches, how much the land cover follows altitude and water, land cover by elevation fifth, and the same for the cover as drawn with the altitude belts), per archetype; maps measured on a pool of worker threads (`--workers`, auto from the chip); read-only, report in `debug/map_realism_latest.json`.
  - `reward_screen.js`: offline reward screen (STRATEGY.md T5): records outcome signals on the score grid (`ai.evaluation.rewardEveryTicks`), age structure and growth/reserves lever values (plus per-game scenario, deaths by cause and peak) of several players on the 20,000-tick gate horizon (`challenge_probe` `recordSignals`), then replays candidate rewards and reports how well each ranks players and games like the second-half mean population at 20,000 ticks (`--goal final`: final population; `--goal lives`: second-half population minus `--life-weight` x avoidable deaths, the goal for reward changes since E73; `--goal age`: how soon the first Age ends, E239, with a table of the efficiency rule's clear pairs, a player ending the Age sooner with no fewer dwarves over the common span, E243; `--pair a,b` the paired reward difference of two players) (undiscounted, discounted from mid-game starts with the recipe gamma or `--gamma`, and at 8,000 ticks).
  - `replicates.js`: one resumable command for replicated recipe runs: trains each replicate with `scripts/ai/train_recipe.js`, scores it with `scripts/ai/scorecard.js` (council cached), reads the policy's lever choices and writes a pooled paired summary with each replicate's gate verdict; `--from`/`--against` chain replicates from an incumbent policy and judge them against it.
  - `sensitivity_screen.js`: resumable one-at-a-time +/-25% screen of `CORE_KEYS` (`--keys all` adds `FROZEN_KEYS`) with paired effects on population, avoidable deaths and progress.
  - `runs/`: git-ignored session outputs.

### `python/`: the PPO trainer

- `python/bootstrap.py`: venv bootstrap with pinned torch and numpy versions (runs reproduce bit for bit only with the same versions).
- `python/trainer_v2.py`: lean deterministic PPO trainer for action space v2 (STRATEGY.md T2); runs one phase of a `scripts/ai/train_recipe.js` run folder (`--run`, `--phase`, `--rep`); saves `resume_<phase>.pt` after every update, so a stopped phase resumes and ends with the weights of an uninterrupted run (E220).
- `python/v2/`: trainer modules: `env.py` (ai_server compact protocol, action ids, pure per-episode settings), `model.py` (actor-critic, running statistics, PopArt rescaling, policy JSON), `ppo.py` (GAE, PPO update), `rollout.py` (versioned-weight workers, lever noise hold, stored log-prob read-back check), `guardrails.py` (live stop rules with thresholds from `ai.training.recipe.guardrails`, STRATEGY.md step A).
- `python/expand_policy.py`: adds observation features to a trained v2 policy without changing its play (E246): the new inputs of the actor's and the critic's first layer weigh 0, their normalization statistics come from a donor policy trained with them, and the optimizer state (`.state.pt`) gets zero moments for them; a continued run then learns them.
- `python/test_trainer_v2.py`: JS/Python inference parity, policy round trip, pure episode settings and the widened policy's identical outputs (run by `scripts/test/test_recipe_contracts.js`).
- `python/agent.py`: example Python agent for the `ai_server.js` JSON transport.

### Data and output folders

- `debug/scenario_validation_latest.json` (written by `scripts/validate/validate_scenarios.js`): latest scenario-catalog validation.
- `saves/`: git-ignored per-colony checkpoints, previous valid backups, the menu `preferences.json` and the
  Seven Kingdoms world saves in `saves/kingdoms/`.
- `models/`: the promoted policy (`policy_best.json`, `.state.pt`, `.meta.json`), written only by `npm run ai:promote` or `npm run ai:train`; since 2026-12-12 `continue/c03_continue` (E245), which replaced `train/c01_continue` (E214, a different policy from the earlier one of that name), which replaced `train/c02_focus` (E203), which replaced `train/c01_continue` (E203, the same night), which replaced `early_credit/control` (E157), which replaced `train/c01_continue` (E153), which replaced `fixed_train/c02_focus` (E84), which had replaced the first v2 champion `g4_v2/hcont_r2` (baseline path, E78), `history/` (git-ignored archive of previous champions for `npm run ai:rollback`) and `registry.jsonl`, the append-only candidate registry (one JSON line per verdict, tracked in git).
- `.cache/kingdoms_eval/`: git-ignored World map evaluation results per engine, config and world.
- `.cache/kingdoms_bench/`: git-ignored Seven Kingdoms benchmark snapshots (standard and late seven-hold worlds) keyed by simulation sources, config and Node major (built by `scripts/kingdoms/kingdoms_bench.js`).
- `.cache/snapshot_bank/`: git-ignored snapshot banks keyed by game config, game code (`src/`, `ai_server.js`, bank builder), bank plan and shape and start policy (built by `scripts/ai/train_recipe.js`).
- `.cache/test_times.json`: git-ignored durations of the last `npm test` processes, for longest-first ordering (written by `scripts/test/run_all.js`).
- `.cache/scorecard/`: git-ignored scorecard results per (simulation sources, config, horizon, player content), written by `scripts/ai/scorecard.js`.
- `benchmark_cache/headless_benchmark_baseline.json`: versioned cached headless benchmark baseline used for report diffs.
- `debug/ai_preflight_latest.json` (written by `scripts/ai/ai_preflight.js`): latest preflight report.
- `debug/ai_train_latest.json` (written by `scripts/ai/ai_train.js`): state of the latest training loop.
- `debug/kingdoms_bench_latest.json` (written by `scripts/kingdoms/kingdoms_bench.js`): latest Seven Kingdoms performance report.
- `debug/kingdoms_eval_latest.json` (written by `scripts/kingdoms/kingdoms_eval.js`): latest World map evaluation.
- `debug/map_realism_latest.json` (written by `experiments/map_realism_probe.js`): latest map realism measurement.
- `debug/headless_benchmark_candidate.json`, `debug/headless_benchmark_diff.json`: latest canonical `4 x 8000` candidate and its cached-baseline comparison.
- `chronicles/`: git-ignored deterministic Markdown/JSON Chronicle exports created on demand.
- `maps/`: git-ignored map exports and the map studio's pictures (`maps/studio/`).
- `assets/`: the README's screenshots (`NodeDwarves_<n>.png`) and `assets/fonts/`, the shipped map font: DejaVu Sans Mono 2.37 regular and bold, unmodified, with its licence (`LICENSE`, Bitstream Vera and public domain), installed by `npm run font:install` and embedded in map exports.
## Config-first changes

- Add new parameters to `config.json` with sensible defaults.
- Record difficulty, reward, gate and trainer knobs in the `DEVELOPMENT.md` tuning surface; keep only player-facing impact in `README.md`. The authoritative complete parameter set is `config.json`.
- Avoid comments in JSON.
- Keep ratios in [0, 1] where possible to simplify tuning.
- `ai.training.configOverrides` and `evalOverrides` hold profile keys only (`events`, `ai`, `merchant`, `endgame`); the economy comes from the base config and scenarios (enforced by a core contract).
- `ai.training` holds only what the v2 stack reads: `recipe`, `trainer` (algorithm hyperparameters and feature list), `loop` (the `ai:train` cycle settings), the two profile overrides and `randomization` (enforced by `scripts/test/test_recipe_contracts.js`). The scenario catalog is the top-level `scenarios` section; the eval-plan scenario names are `ai.evaluation.scenarios`.
- New economic effects from any system enter through `src/simulation/modifier_ledger.js` with a named factor, never as a new inline multiplier.
- Decision chain: policy, then council (steward), then engine defaults; the engine may only add last-resort guards (today: emergency gathering), never adjust a policy's choices.
- Before deleting config keys, trace real reads with `scripts/tools/config_trace.js` and `scripts/tools/audit_config.js`; a key absent from the trace may be content that never triggered.
- Every value the game plays or draws with lives in `config.json`, once. Code may sanitize a value it reads (`Number`,
  clamp, floor) but never supply a different default of its own; one spelling per key (no snake_case/camelCase aliases).
  Optional fields of catalog entries (a rule's requirement, a clan's effect) may be absent, meaning "none".
  `scripts/test/test_config_contracts.js` guards this: override blocks and `--set` paths must name keys config.json
  holds (`src/config.js` `applyConfigSets`), and the keys seeded games read but config.json lacks are listed in
  `scripts/test/config_missing_allowed.json`, a list that may only shrink. A full check runs the read trace over
  `npm test` (`scripts/tools/config_missing.js`).

## Adding a system

- One config section of its own (or one block in an existing section), with an `enabled` switch, off until measured.
- Its module imports lower layers only (pure helpers such as `people/life_stages.js` and `people/housing.js`, the
  task framework `v2_tasks.js`, the ledgers); orchestrators (`simulation/index.js`, `work_plan.js`, `demography.js`)
  import it, never the other way round; `scripts/test/test_architecture_contracts.js` fails on any import cycle.
  A task provider is added to `PROVIDER_ORDER` in `v2_tasks.js`.
- Deaths go through `people/deaths.js` `recordDeaths`, economic effects through the modifier ledger, events through
  the narrative boundaries.
- Its contracts cover it on and off; its cost in machine time (fingerprint or benchmark seconds) is measured before it
  is turned on and recorded with its evidence row.
- A switch measured and not adopted is removed in the next maintenance pass (code, config keys, tests), not left off
  for good; inert saved-state fields it leaves are dropped at the next game version.

## Saves and game versions

- Saves belong to a game version (`package.json` `version`), never to a code build: refactors, tuning and UI
  work keep every save of the same version loadable.
- A release that changes the saved session graph (new or renamed state, dwarf or session fields) raises the
  version, adds a migration to `MIGRATIONS` in `src/session/game_version.js` that lifts older sessions, and pins the
  new `SESSION_SHAPE` digest; the save contract fails until all three are done.
- Loaded colonies (same version or upgraded) keep their saved config values and gain only new keys from the default
  `config.json`, so new display keys such as colours reach existing saves without a version bump; their palettes and
  map effects (`display.themes`, `colors`, `colorblind`, `day_night`, `weather_effects`, `map_animations`, `ruins`, `underrealm_view`, `cartography`) and the
  map glyph table (`symbols`) and every glyph a glyph set names are taken from the current config on load (the terrain's
  glyph table in the state follows), and the display values behind the Options screen follow the player
  (stored choice, else the default config) in every colony, the map glyph set applied last.
- Never delete or rewrite player saves to work around a load error; fix the migration instead.

## Simulation rules

- New resources must update:
  - `config.json` (`resources.*`, `jobs.*`, `symbols.*`, `display.colors.map` when colors are enabled)
  - `src/state/` (initial stockpile, nodes, terrain source constraints)
  - `src/simulation/` (gathering, regen, consumption, shortages/jobs)
  - `src/render/` (legend, telemetry, symbols/colors usage)
  - `DEVELOPMENT.md` (measured effect) + `README.md` (high-level player-facing mention only if relevant)
- New structures must update:
  - `config.json` (`structures.*`, costs, build ticks, guardrails, `symbols.*`, `display.colors.map` when colors are enabled)
  - `src/simulation/` (build jobs, placement, upgrades/effects)
  - `src/render/` (symbols, legend, telemetry counts)
  - `DEVELOPMENT.md` (measured effect) + `README.md` (high-level player-facing mention only if relevant)
- Guardrails should use stockpile ratios, not absolute counts.

## Modularization and refactoring

- Split large files into small, thematic modules (resources, structures, movement, population, raids, rendering, AI).
- Keep wrappers as stable public APIs to avoid import churn and reduce regression risk.
- Prefer explicit data flow between modules over implicit shared state.
- Avoid circular dependencies; use small, single-purpose helpers. `src/` has no import cycle (`node scripts/tools/import_cycles.js`,
  enforced by `scripts/test/test_architecture_contracts.js`): move shared pure helpers down a layer instead of
  requiring a module lazily inside a function.

## AI training

- PPO only (2x128 MLP). Keep JSON weights for JS inference. The Seven Kingdoms has no training of its own (its PPO foreign council was
  removed in E180: the code is in git at commit 31f62a1); its holds run the Classic champion or the council. Training is `python/trainer_v2.py` / `python/v2/` driven by `scripts/ai/train_recipe.js`; only v2 policies (factored layout, job-weight and lever heads, own `stepTicks`) load anywhere.
- Measurements and training run on the pinned Node.js major only (`package.json` `engines.node`, `.nvmrc`): V8's `Math.pow` differs in the last digit between majors (E89), so the major is part of every cache key (snapshot banks, scorecards, benchmark baseline) and the entry points refuse another major. Changing the pin is a measured change (fingerprint, council and champion rescored, `DEVELOPMENT.md` row).
- Training runs must be deterministic: episode settings are pure functions of the run seed and episode number, each episode reseeds its RNG, and each episode plays a weight version fixed by rule (`policyLagBatches`), never whatever a worker happens to hold. Two runs of the same recipe must give identical weights.
- Observations for training come only from the JS server (compact transport); never re-implement observation features in Python.
- Every run-shape knob (cadence, gamma, episodes, episode ticks, snapshot starts, entropy and learning-rate schedules, noise hold) lives in `ai.training.recipe` and reaches the trainer only through `scripts/ai/train_recipe.js`; never pass them as ad-hoc flags in a measured run.
- The decision cadence belongs to the policy: the trainer writes `stepTicks` into the policy file, and every consumer (game, `ai_server`, evaluators, gate) must use it or refuse to run, never override it silently.
- Training must not cut game phases out: there is no early stop for settled colonies, only extinction is terminal, time limits bootstrap, and the snapshot bank covers the long game.
- Chained runs start from a policy file (`scripts/ai/train_recipe.js --from`, e.g. the promoted `models/policy_best.json`).
- Observation features added to the list are grafted onto the champion by default, never trained from scratch (the user, 2026-12-12, after E246-E247): `python/expand_policy.py` gives the new inputs zero weights (the same play bit for bit, checked on the gate's games before the widened file is installed), their normalization statistics from a donor policy trained with them, and the champion, archived first, is then continued (`continue`, `focus` cycles). `--fresh` training is required only when inputs are removed, reordered or change meaning, or when the action shape changes. The loop's own `fresh` cycles (`ai.training.loop`) stay as a search, not as the way to add features.
- Keep the observation layout identical across `ai_server.js`, `src/ai/policy.js` and `python/v2/env.py` (shared plan in `src/ai/observation_layout.js`); the observed stockpile resources travel as `observedResources` in the policy file and the transport, separate from the action heads (E53).
- Training and in-game inference must see the same observation values: share helpers between `ai_server.js` and `src/ai/observation.js` (e.g. `getObservationNodeRatio`) and re-run the S1 parity check (archived `STRATEGY.md` S1, `full_observation_parity` in `npm test`) after any observation change.
- The critic predicts normalized returns with output-preserving rescaling; only true terminal states (extinction) cut bootstrap, time limits bootstrap.
- The reward is the compact outcome reward (`src/ai/outcome_reward.js`, weights in `ai.reward`); keep it short and tied to colony outcomes. Every life counts: an avoidable death must cost more than a new life can earn, so growth never offsets deaths (E73). Check new terms with `experiments/challenge_probe.js` (score vs final population and avoidable deaths) before training.
- Promotion judges the long game (E78): the `rpp` (reward per planned tick, so an early extinction scores zero for the ticks it did not live) gain over 20,000 ticks (standard game plus the hard tier, endgame on) must reach `minImprove` with its lower bound above zero, and over 8,000 ticks the candidate may grow more slowly but may not have more extinctions or avoidable deaths per 100 dwarf-years beyond one SE (E157; a prudent early colony is a choice, not a fault, E77); a pass on the fixed games must be confirmed on fresh, candidate-specific games (`ai.evaluation.gate.confirm`: the 20k gain on fresh games, the 8k guards once on fixed and fresh games together) before promotion. Against a champion the candidate must also stay above the council floor (`gate.councilFloor`: not worse than the council at 20k on the fixed games in reward, second-half population, extinctions and avoidable deaths per 100 dwarf-years, so a larger colony is judged by each dwarf's risk, E156), so champions never drift below the hand-written rules; while no champion exists, a candidate not worse than the council over the fixed and fresh 20k games and within the 8k guards may become the first champion (`gate.baseline`), recorded as such and never presented as a win over the council. v2 policies are scored and promoted only through `scripts/ai/scorecard.js` (one evaluator, settings in `ai.evaluation`).
- Under the lode (game 3.8.0) the gate's fixed horizon marks an earlier Age end down (the new Age restarts from the founders, E236); `ai.evaluation.gate.mode` `age` (E237, the default since E238) plays the long game to the first Age end and judges it by the efficiency rule of `DEVELOPMENT.md` section 3: the Age end sooner, no fewer dwarves over the span both players lived, no more extinctions or Ages not ended. The reward is unchanged until a measured step (open step 19).
- Keep logs low-noise: `diag` should be averaged per log window.
- Track model quality over time and prefer steady, incremental improvements over sudden unstable jumps.

## Logging and diagnostics

- Use the `diag` line for compact, comparable summaries.
- Avoid per-episode debug spam; log on `logEvery`.
- Keep log formatting stable so it can be parsed later.

## Debug housekeeping

- Keep `debug/` clean and ordered after every development/optimization cycle.
- Retain only current JSON reports (benchmark, scenario validation) and at
  most the latest 2-3 `debug/run_*` folders; delete reports that describe a superseded game or policy.
- Remove transient artifacts once their numbers are in `DEVELOPMENT.md`: smoke logs, per-seed
  regression folders (`debug/regression_eval_*`, `debug/regression_random_*`), finished
  `experiments/runs/` sessions.
- Cleanup commands: `npm run debug:clean` (keeps 3 runs; `--keep-runs 2`, `--dry-run`),
  `rm -rf debug/regression_eval_* debug/regression_random_*`, `du -sh debug experiments/runs`.

## Performance and UX

- Avoid O(n^2) scans in per-tick logic when possible.
- Performance work must be bit-identical unless it is a measured game change: save `node scripts/bench/sim_fingerprint.js --save <file>` before and require `--compare <file>` to report IDENTICAL after, plus `npm test`; caches must be pure (eviction never changes results) and keyed by the data they depend on.
- Prefer early exits and precomputed counts.
- Keep telemetry lines short enough for the configured width.
- Every time telemetry sections, labels, or metrics are changed, verify the Colony Report (`src/telemetry/colony_report.js`, `src/telemetry/telemetry_panel.js`) is coherent with the current telemetry and update it in the same change set. Keep its rows plain-language: a status, a value and one sentence on what it means.
- Update the ASCII legend when new entities are added.

## Validation checklist

- Run `npm start` and confirm the telemetry/legend renders.
- Run deterministic headless benchmark before finalizing balance defaults:
  `node scripts/bench/headless_benchmark.js --ticks 8000 --seeds 101,202,303,404 --progress --progress-every 2000`.
- The cached baseline is realigned with the active candidate profile automatically by
  `npm run bench:diff` (via `scripts/bench/ensure_benchmark_baseline.js`).
- For A/B tuning, run candidate-only benchmark and diff against cached baseline:
  `npm run bench:candidate -- --set path=value && npm run bench:diff`.
- Always compare against `benchmark_cache/headless_benchmark_baseline.json` instead of writing ad-hoc baseline copies in `debug/`.
- Do not stop long-running validations early just because they take longer than expected; keep them running when they are making progress so results remain statistically reliable over wide horizons.
- Colonies may shrink or die out after bad play by design; judge collapses against the `DEVELOPMENT.md`
  specification (section 1) rather than treating every collapse as a bug.
- Confirm no crashes on resize and no negative stockpile values.
- Check that shortages drive gathering priorities as expected.

## Style guidelines

- Small pure helpers over large monolithic blocks.
- Use consistent naming: `snake_case` only for config keys, `camelCase` in code.
- Use ASCII only unless a file already uses Unicode.
- For terminal map readability, avoid near-black foreground colors for gameplay-critical symbols on dark consoles; prefer medium/high-contrast colors.
- Prefer early returns and guard clauses.
- Add short English comments above top-level functions to aid onboarding.
- Write player-facing in-game strings in English in code and `config.json`; menus and panels look them up through
  `src/i18n.js` and every new key goes into `locales/en` and every other language in the same change set
  (`scripts/test/test_i18n_contracts.js` fails otherwise). Config keys, ids and log lines stay English.
