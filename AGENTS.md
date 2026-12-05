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
- The repository keeps exactly four Markdown files: `README.md` (product overview, quick start,
  controls, essential commands; technical but playful, with emojis), `AGENTS.md` (these rules),
  `DEVELOPMENT.md` (game specification, where the game stands, measurement protocol, open steps, tuning
  surface, evidence rows and decision log) and
  `TRAINING.md` (the training guide: routine, commands, console output and how to read it, hardware,
  theory and best practices; keep it aligned with `ai:train`'s output and the `ai.training` settings).
  Do not add other Markdown files, manuals, workbooks or completion reports; scripts write JSON reports.
- Every simulation, reward, action/observation or training-recipe change is measured with the
  `DEVELOPMENT.md` protocol and recorded there (evidence row + decision log) in the same change set.
- Two documents are archived in git: `STRATEGY.md` (2026-12-03, `git show 350f27d:STRATEGY.md`, E1-E121 and
  the game v2 plans) and `EVIDENCE.md` (2026-12-05, `git show e7c6c35:EVIDENCE.md`, E122-E157, the Explorers'
  Guild plan and the full decision log to v3.3.0). Tags such as `STRATEGY.md G1 V3`, `E69` or `plan X` point to
  the first, `EVIDENCE.md E<n>` or `EVIDENCE.md 6.1` in this file and in code comments to the second; new
  evidence rows in `DEVELOPMENT.md` continue from E158.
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

- Keep this section always aligned with the real repository layout.
- `app.js`: entrypoint and main loop.
- `config.json`: single source of truth for tunables.
- `.nvmrc`: the pinned Node.js major (26), kept equal to `package.json` `engines.node` (E89).
- `README.md`: product overview, quick start, controls and essential commands.
- `AGENTS.md`: contributor and agent guidelines.
- `DEVELOPMENT.md`: game specification, where the game stands (v3.3.0 reference runs and champion), measurement protocol, a summary of what is known, open steps, tuning surface, evidence rows from E158 and decision log (replaced `EVIDENCE.md`, archived at commit e7c6c35, which had replaced `STRATEGY.md`, archived at commit 350f27d).
- `TRAINING.md`: training guide: routine, npm commands, annotated console output, hardware auto-sensing, theory and best practices.
- `scripts/review_chronicle_retention.js`: read-only snapshot/replay study of Chronicle density, source integrity, saga-status coverage, bounds and deterministic export hashes.
- `scripts/test_chronicle_retention_contracts.js`: Chronicle retention study contracts: retained claims, source integrity, bounds, replay and RNG purity (included in `npm test`).
- `scripts/test_legend_panel.js`: complete surface/deep symbol visibility, the closing KEYS section reachable at every size, responsive pagination, color bounds and real arrow-dispatch contracts (included in `npm test`).
- `scripts/test_map_clarity.js`: map clarity contracts (against the active theme's `background`): per season, terrain groups (open land, forest, water, rock) apart in OKLab colour, gameplay glyphs apart from every terrain colour and readable on a dark terminal, roads unlike mountains, watchtower glyph unlike road glyphs, every map glyph a CP437 character and no two map symbols sharing a glyph, moving water apart from the other terrain groups and the gameplay glyphs at its brightest and darkest frame, and the animated map colour-only, frame-stable for one clock, still without a clock and free of `Math.random`, weather particle glyphs of their own and weather drawn only on terrain (never roads), frame-stable, absent without a clock or with the option off and free of `Math.random`, and day and night on the full renderer: nothing without a clock, with the option off, in daylight or at speeds where a day flashes by (every speed level checked), the day longer than the night, glyphs and building colours unchanged at night while fields, wild herds and the merchant darken, roads gold and buildings, roads and lit cells readable on their night background, warm lantern light near the village and dark land far from it, soft dusk and dawn and no `Math.random` (included in `npm test`; `--config <file>` checks a palette draft).
- `scripts/test_terrain_variety.js`: relief generator contracts: same seed same world, all world archetypes drawn, low mountain-layout overlap between worlds, few closed rings, real summits, food/pasture/stone/mountain floors, walkable and water shares, valley generator still selectable (included in `npm test`).
- `scripts/test_telemetry_report_contracts.js`: Colony Report bounded pages, read-only/no-RNG rendering, verdict rules (food and water against need and months in store), config thresholds, Overview tiles and diagnosis forces (two columns when wide, evidence, no hidden next-year climate), the player-language header and calendar, status marks that differ by shape and the colour-blind palette (apart in OKLab under protanopia, deuteranopia and tritanopia), the tab bar, clamped scrolling of long pages, history bounds and samples, and lossless wrapping (included in `npm test`).
- `src/config.js`: config loader.
- `src/game_session.js`: scenario resolution, interactive session creation and resumable AI/tick cadence.
- `src/session_random.js`: serializable scoped gameplay PRNG, isolated from exports, training and benchmarks.
- `src/persistence.js`: versioned integrity-checked session graph saves (compatibility by game version; the code fingerprint and Node.js major are kept for diagnosis only), upgrade on load, atomic replacement, backup recovery, deletion of one colony at the player's request (its checkpoint and backup only, save-named files in the save folder only) and the read-only colony preview (mini-map, population trend, stores, season) stored in each save summary.
- `src/game_version.js`: the game version (`package.json` `version`, shown on the start screen and save cards), ordered save migrations, missing-config defaults filled on every load and the pinned saved-session shape (`SESSION_SHAPE`).
- `src/i18n.js`: interface translations (presentation only): `t(config, key, params, fallback)` looks keys up in `locales/<language>/<namespace>.json` for `display.language`, with `{placeholders}`, `_one`/`_other` plurals and English as the source and fallback; config-driven labels (options, scenarios, difficulty tiers, guild missions) stay English in `config.json` and are translated by id with that text as fallback; never read by the simulation, saves, training or exports.
- `locales/`: one folder per language (`en`, `it`), one JSON file per namespace (`menu`, `content`, `calendar`, `hud`, `legend`, `panels`, `notices`, `guild`, `report` (Colony Report), `telemetry` (Warrior League and Technical rows), `events` (event texts translated at draw time), `lore` (the dwarf sheet's lore pools), `lens` (the lens panel)); `en` holds every key the code uses, other languages every English key plus the config-driven ones.
- `scripts/test_lens_contracts.js`: lens contracts: settings, opening at the village centre, the cursor on allowed cells only (the dashboard stepped over, the map edge stopping it, Shift by `shift_step`), Tab nearest first and Shift+Tab back, following and its end, the panel inside the map and below the dashboard, never over the cursor, rows within width with no raw key or placeholder at 80x24, 120x40 and 180x56 in every language, every terrain (Underrealm floors included) and building named, tints that keep every glyph, are frame-stable and stay off without colours and underground, event targets, the Event Log entry on top, the lens key bar and `setManualPause`, the detail view (d on and off, the followed dwarf first, Tab and Shift+Tab over every element in order, the element reset by a move, Enter's dwarf, the full-height panel inside the map, off the dashboard and the cursor, rows and title within width with no raw key or placeholder for every element of many tiles at three sizes in every language) and a description for every building; no `Math.random`, no state change (included in `npm test`).
- `scripts/test_event_text.js`: event-text translation contracts: every template round trip, at least 95% of the event types of two short seeded games translated, English unchanged, no `Math.random` and no event change, cut and unknown messages, chapter titles and transition messages, and the Italian Event Log, story ribbon and transition panel at three sizes (included in `npm test`).
- `scripts/test_i18n_contracts.js`: translation contracts: every language has every English key with the same placeholders, config-driven labels, legend entries and tips translated, every English key used by the code, the start menu and the English lore pools equal to the code's and every language's pools of the same length, the start menu and every in-game panel (each Colony Report page and a guild mission profile included) drawn in each language at 80x24, 120x40 and 180x56 with no row overflow, no raw key and no more rows cut with an ellipsis than in English, and rendering free of `Math.random` and state changes (included in `npm test`).
- `src/preferences.js`: player menu options (`startup.options`): validated paths under `display.`, `persistence.` and `startup.` only, stored in `saves/preferences.json` and applied to the base config (display paths also to loaded colonies, where an option never chosen takes the default config's value, after `refreshPresentation` gives them the current palettes and map effects); never gameplay.
- `src/runtime/start_menu.js`: responsive ASCII welcome screen with main menu, difficulty-grouped scenario selection (cards with the exact world a scenario's seed founds at the current terminal size, cached, and the founding caravan against the standard colony; the free colony's seed is rolled when the menu opens, `R` rolls another, and the game is founded on that seed), saved-colony archive with preview cards (`D` asks, `D` again deletes the selected colony), options screen and the decorative animation timer (`startup.menu.animations`).
- `src/runtime/scenario_preview.js`: scenario world previews for the start menu: the terrain a seed founds, drawn in a worker thread from the moment the menu opens (timer fallback without workers) inside its own session random stream.
- `src/render/start_menu.js`: start menu renderer: cached terrain atlas sharing the first playable frame's seasonal palette and active theme, dimmed by `startup.menu.background_dim`, villages kept beside the panel, solid panel with drop shadow, block-letter title with torches, selection bars, keycaps, two-column list screens with detail cards and mini-maps; decorative animation is deterministic and never touches `Math.random`.
- `scripts/test_guild_contracts.js`: Explorers' Guild contracts: absent when off, parties within the rank cap, explorers off the map (checked at the first real departure) and counted at work, points and ranks, deterministic save round trip, measured levy recall, guild deaths avoidable, explorers away neither victims nor defenders of a surface raid, beer counted at its thirst relief, only live offers the recruits at hand can staff, points rated on the party that left and none for a lost party, long trips only from inside a field season, the adopted later start and half cap, stage 2 effects (adopted defaults, nothing granted or recorded when off, a boon granted once per returning party and none when recalled, timed expiry, raider watch lowering a raid's toll; stage 3 seals and charts holding only on their floor, seals capped and wearing away, charts expiring), read-only RNG-free panel, the panel's cards and profiles at every size (CP437 glyphs and theme colours only, the selected card in view, card-grid arrows, profile scrolling, routes traced step by step from the village to the destination), and the sealed gate scene with the guild off (CP437 glyphs, theme colours, large and compact gate, caption fallback, still without a clock, animated on it) (included in `npm test`).
- `scripts/test_save_contracts.js`: lossless graph, resume, recovery, presentation, menu, save deletion and AI isolation contracts.
- `scripts/validate_save_continuity.js`: milestone-only short/long deterministic uninterrupted-versus-resumed validation.
- `scripts/test_scenario_contracts.js`: curated scenario, filtered test-template reuse, precedence, save pinning and standard-game/PPO isolation contracts.
- `scripts/validate_scenarios.js`: milestone-only two-seed catalog validation, long pressure runs, checkpoint restoration and policy compatibility (promoted policy, or the test fixture while none is promoted).
- `debug/scenario_validation_latest.json` (written by `scripts/validate_scenarios.js`): latest scenario-catalog validation.
- `saves/`: git-ignored per-colony checkpoints, previous valid backups and the menu `preferences.json`.
- `models/`: the promoted policy (`policy_best.json`, `.state.pt`, `.meta.json`), written only by `npm run ai:promote` or `npm run ai:train`; since 2026-12-05 `early_credit/control` (E157), which replaced `train/c01_continue` (E153), which replaced `fixed_train/c02_focus` (E84), which had replaced the first v2 champion `g4_v2/hcont_r2` (baseline path, E78; the old-game champion c08 is archived in `history/` and stays as the fixed reference), `history/` (git-ignored archive of previous champions for `npm run ai:rollback`), `reference/` (tracked fixed reference models for direct comparison across game versions: `c08_old_game/`, the champion of the stock-driven game, with `reference.json`) and `registry.jsonl`, the append-only candidate registry (one JSON line per verdict, tracked in git).
- `.cache/snapshot_bank/`: git-ignored snapshot banks keyed by game config, game code (`src/`, `ai_server.js`, bank builder), bank plan and shape and start policy (built by `scripts/train_recipe.js`).
- `.cache/scorecard/`: git-ignored scorecard results per (simulation sources, config, horizon, player content), written by `scripts/scorecard.js`.
- `src/simulation/`: simulation systems split by theme.
- `src/simulation/index.js`: simulation orchestrator.
- `src/simulation/tick_config_cache.js`: per-tick, deep-frozen memo for pure config normalizers (warriors, landmarks, temple stages) and the tick-scope flag that lets the Story Director skip re-repairing an already normalized story; active only inside `stepState`.
- `src/simulation/narrative_contract.js`: strict schema-v1 validator and deterministic event identity helpers used by narrative contract gates and the runtime event core.
- `src/simulation/narrative_normalizer.js`: bounded structured-event draft normalization, config-driven importance resolution, and deterministic optional-payload reduction.
- `src/simulation/story_director.js`: bounded per-cycle Story Director state, deterministic event scoring/focus selection, cooldown/escalation budgets, reason traces, serialization repair, and hard-cap enforcement.
- `src/simulation/story_sagas.js`: deterministic saga grouping, lifecycle transitions, bounded evidence indexes, fact-backed chapter summaries, and capacity eviction.
- `src/simulation/experience_ledger.js`: bounded source-backed per-dwarf deed ledger, deterministic merge/retention rules, and read-only biography views.
- `src/simulation/chronicle.js`: fixed cycle chapters, compact evidence, factual-integrity verification, summaries, and bounded cross-cycle Chronicle archives.
- `src/simulation/world_legacy.js`: versioned bounded cross-cycle summaries, archived identities/places, memorials, inherited institutions, deterministic geographic remapping, and saga hooks.
- `src/simulation/legacy_effects.js`: typed, source-verified, capped and decaying Builders' Guild construction effects.
- `src/simulation/road_routing.js`: pure destination-progress, terrain, crowd and ordinary-cost guards for road-step substitution.
- `src/simulation/epic_conflicts.js`: bounded deterministic nemesis registry, staged surface sieges, hero rivalry branches, recovery, and legacy restoration.
- `src/simulation/nemesis_events.js`: canonical structured nemesis promotion, reappearance, siege-stage, battle, and aftermath event boundary.
- `src/simulation/landmarks.js`: bounded multi-stage monumental landmarks, deterministic final-footprint reservation, district conditions, and render-tile projection.
- `src/simulation/landmark_events.js`: canonical structured landmark construction and condition-transition boundary.
- `src/simulation/secondary_events.js`: shared structured boundary and actor/location/resource-fact helpers for secondary world, culture, environment, economy, and development producers.
- `src/simulation/lifecycle_events.js`: structured founding, birth, natural-death, and partnership event builders with deterministic actor snapshots and causal facts.
- `src/simulation/social_events.js`: structured mentorship, rivalry, grudge, and reconciliation incident builders with pair evidence and typed outcomes.
- `src/simulation/combat_events.js`: structured surface-raid, ruins-expedition, Underrealm battle, deep-raid, and Dwarf Champion event builders.
- `src/simulation/warrior_events.js`: structured Warrior League marks, vows, injuries, retirements, deaths, tournament crowns, Hall of Fame, and command-transition event builders.
- `src/simulation/political_events.js`: structured schism doctrine, phase, ritual, decree, and climax event builders with committed state evidence.
- `src/simulation/endgame_events.js`: structured artifact, cycle-transition, cycle-closure, and Warrior Company carry-over event builders.
- `src/simulation/underrealm.js`: underrealm crew assignment (the dwarves who may go down, sent to the deepest open floor with `underrealm.crew.placement` `frontier`, with `held` (the default, E148) to the frontier only while it has an advance to make and otherwise to the deepest floor the crew's guards can hold (`held_residual_strength`), or spread over the open depths with `spread`), deep economy, exploration unlocks, and hostile deep raids.
- `src/simulation/world_events.js`: world event lifecycle, timed opportunities, and temporary world modifiers.
- `src/simulation/external_camps.js`: long-lived external faction camps with trade, militia support, and raider pressure.
- `src/simulation/random_streams.js`: per-subsystem random streams (STRATEGY.md G1 V0a): each system of a tick draws from its own stream reseeded from (game seed, system, tick), only the seed is saved; `simulation.randomStreams.enabled` (off = Math.random untouched).
- `src/simulation/map_layers.js`: game v2 map layers (STRATEGY.md G1 V0d): flat typed arrays in `state.mapLayers` (elevation, water distance, and the fertility, irrigation, forest, herd-route and pasture layers of later components), rebuilt when the terrain changes; `getYear`; `simulation.mapLayers.enabled`.
- `src/simulation/v2_tasks.js`: game v2 task framework (STRATEGY.md G1): systems register providers whose work (sowing, harvesting, tilling, herding, ...) becomes visible dwarf jobs of type `task`; `assignV2Tasks` (nearest idle dwarf, priority order), `processTaskJob` (walk, work, complete) and the read-only `openTaskCount` (tasks demanded that nobody holds).
- `src/simulation/agriculture.js`: game v2 farming (STRATEGY.md G1 V1): fields on fertile/plain land planned from the yearly need and tilled as tasks, spring sowing, weather-driven growth, autumn harvest into the `harvestYield` ledger quantity, summer tending tasks (`agriculture.tend`, W2: an untended field yields `untendedYield`, off with `workTicks` 0), fertility and fallow on the map layers, rain-fed share plus irrigation; `agriculture.enabled` (needs `simulation.mapLayers`).
- `src/simulation/canals.js`: game v2 irrigation canals (STRATEGY.md G1 V2): projects planned outwards from water or a canal tip towards the dry fertile ground they would irrigate most, dug tile by tile as `dig` tasks, irrigation through agriculture `refreshIrrigation`, yearly wear and `repair` tasks; `canals.enabled`.
- `src/simulation/herding.js`: game v2 herding (STRATEGY.md G1 V3): farms with herds grazing the pasture-capacity layer (logistic growth, overgrazing and recovery), produce brought in by `tend` tasks, summer hill pastures driven `up` and `down`, winter losses for herds left up; planner for a share of the food need; `herding.enabled`.
- `src/simulation/hunting.js`: game v2 hunting (STRATEGY.md G1 V4): least-cost migration routes across the map with a regrowing wild stock, seasonal route herds, lodges next to routes whose hunters wait for approaching herds and take up to the hunting-intensity share (`hunting.intensity` lever path), experience-reduced death risk; the old free-roaming hunts are off; `hunting.enabled`.
- `src/simulation/preservation.js`: game v2 food preservation (STRATEGY.md G1 V5): fresh-food and provisions spoilage, granaries (sites within `plan.siteRadius` of the village, then out to `plan.maxSiteRadius` 25 once none is left, E144), `preserve` tasks up to the winter reserve target (`preservation.reserveYears` lever path); provisions eaten after fresh food; `preservation.enabled`.
- `src/simulation/food_trade.js`: game v2 rare and costly food trade (STRATEGY.md G1 V13) for merchants and trade camps; `trade.rareFood.enabled`.
- `src/simulation/climate.js`: game v2 climate years (STRATEGY.md G1 V6): seeded AR(1) yearly index with droughts and harsh winters, drawn a year ahead for the elders' omen; scales harvests, herds and wild regrowth; `climate.enabled`.
- `src/simulation/health.js`: game v2 health and disease (STRATEGY.md G1 V7): per-dwarf health from hunger, thirst and cold, seasonal outbreaks from crowding, sanitation deficit and hunger, spread among housemates, sick dwarves off work, `disease` deaths (avoidable), immunity, latrines planned from the `health.investment` lever path (each built latrine serves a fixed `capacityPerLatrine`), home spread through at most `outbreak.homeContacts` housemates (with `outbreak.householdBeds`, off at 0, only those of the dwarf's own household of that many beds inside a raised house), hospitals (`health.hospital`, Q3: built as a task once the colony is large enough, beds for the frail first, treated dwarves isolated, sooner well and less likely to die); `health.enabled`.
- `src/simulation/demography.js`: game v2 demography (STRATEGY.md G1 V8): age-stage need shares and work pace, stage-weighted need population, birth prosperity from land food capacity (fields, free farmable land, herds, sustainable hunting) and stores, family-policy shift lever path, and the water capacity behind wells (`waterWorks.honestCapacity`, P1b: cheapest sources first within a labour share of the able adults, off by default), births slowed once fetching food and water takes most of the able hands (`demography.prosperity.labor`, W2, off by default); `demography.enabled`.
- `src/simulation/castes.js`: game v2 castes and experience (STRATEGY.md G1 V9): lifelong castes assigned at coming of age from quotas (`castes.*` lever paths) with inheritance, caste-restricted v2 tasks and job pools (jobs.js), delvers below ground, guards on expeditions, the food levy, experience per line of work (named `experience` factor) with elder mentors; `castes.enabled`.
- `src/simulation/knowledge.js`: game v2 knowledge and techniques (STRATEGY.md G1 V10): practice points from work and research by scholars (`knowledge.research` lever path, scholars leave other work; none under the food levy, once every technique is known, or among dwarves away), techniques unlocked by line cost, capped named factors read by agriculture, canals, preservation, herding, hunting, health and v2 tasks; `knowledge.enabled`.
- `src/simulation/outposts.js`: game v2 expansion (STRATEGY.md G1 V11): outposts founded by decision when land capacity runs short (`outposts.expansion` lever path), best fertile valley far from settlements, outpost hall built as a task, then `villages.foundVillage`; automatic threshold villages off; `outposts.enabled`.
- `src/simulation/ecology.js`: game v2 forest ecology (STRATEGY.md G1 V12): forest-density layer, logging floor from the `ecology.logging` lever path, seasonal regrowth, cleared land farmable, herd-route habitat factor, and logging camps (the v2 sawmills) placed by the forest that fell the trees around them and move on when it is spent; `ecology.enabled`.
- `src/simulation/explorers_guild.js`: Explorers' Guild (EVIDENCE.md 6.1, stage 1 the board and its work, stage 2 boons granted by returning surface parties through `guild_effects.js`; `guild.testMinRank` lifts the rank for measurements only): a board of mission offers from the `guild.missions` catalog (surface destinations at walking distance, Underrealm missions on the staffed floor), parties of idle able adults (no guards, providers or elders) sent off the map within the rank's cap on adults away and the home idle reserve, departures only when stores (beer at its thirst relief) and the year's food output are safe, for live offers the recruits at hand can staff, parties home before the busy seasons or, from inside one once the field work is visible, longer trips on a smaller budget (`guild.dispatch.busySeason`), the adopted dispatch (E133): departures from 150 able adults (`dispatch.minAbleAdults`) on half of every rank's cap (`dispatch.awayCapScale`), plus a tick-based later start (`dispatch.startTick`, off), points rated on the party that left and seven ranks on completed returns, recall by the levy or short stores with each recall measured (parties, explorers, adults at home, return ticks), deaths as the avoidable cause `guild`; `guild.enabled` (on since E142, game 3.2.0), own random stream.
- `src/simulation/guild_effects.js`: Explorers' Guild stage 2 effects (EVIDENCE.md 6.1): a returning raider watch, hunting-route survey or herb gathering grants a timed boon (renewed, never stacked); each lowers one avoidable cause (surface-raid death rate, hunt death risk, disease mortality) as the factor `guild` in the modifier ledger, read by `raids.js`, `hunting.js` and `health.js` (the ruins scouting charges were removed in E142); stage 3 boons on the Underrealm floor a party served (sealed burrows compounding a factor on the floor's deep-raid spawn chance, capped and wearing away; frontier charts lowering its deep-raid casualty chance for a while; `floorFactor`, ledger keys `d<depth>`, read by `underrealm.js`, on since E141); each effect behind `guild.effects.<mission>.enabled` (the three surface boons on since E137, seals and charts since E141), exactly 1 and unrecorded when off, no random draws; read-only boon view for the panel.
- `src/simulation/work_plan.js`: game v2 work plan (STRATEGY.md G1, E69): with `workPlan.enabled` and castes it replaces the old job assignment: one hunger signal (caste levy), houses first (with `structures.house.upgradeFirstAt`, off at 0, a village with that many houses standing or being built raises one of them, lowest level first, before it builds another), then v2 construction (wells and latrines also under the levy, `workPlan.levyWorks`), mine/logging/brewery work in shifts, brewing and surplus builds only when food and water are safe (or, with the beer reserve on, brewing for the reserve), spare builders work the mines deep enough for rare drops while the ruins or artifacts are unfinished (`workPlan.rareMinerals`, Q2), surplus upgrades in advance order while rare minerals are still needed (`workPlan.upgradeOrder` `advance`: `advanceStructures` first, `climbStructures` raising their highest structure, Q3), the armory's gear and the rare-mineral mining before the upgrades when `workPlan.advanceFirst` is on (X3, off by default), spare hands of every caste take the provider tasks the providers left open (`workPlan.helpProviders`, W2), peacetime guards gather materials.
- `src/simulation/beer_reserve.js`: beer as the colony's drink reserve (STRATEGY.md P1c, `workPlan.brewing.reserve`): `months` of the water need in beer units brewed outside the lean seasons while water in store allows, reserve beer drunk only without water and comfort beer first; read by work_plan, resources and population, RNG-free.
- `src/simulation/council_levers.js`: game v2 council (STRATEGY.md G1): rule-based values for the v3 lever heads no policy sets, from the observation v3 signals, every steward decision; `ai.steward.levers.enabled`.
- `src/simulation/water_works.js`: game v2 water works (STRATEGY.md G1): wells planned from water capacity (demography `potentialWaterPerTick`), dug as tasks near the village core (sites within `siteRadius` of a village, then out to `maxSiteRadius` 25 once none is left, E151), each tapping a water node; `waterWorks.enabled`.
- `src/simulation/production_ledger.js`: production ledger (STRATEGY.md G0): per-tick books of food, water, beer and meal by source and use, one-year supply average and food/drink sufficiency (supply / need, the need pace averaged over the same year with season and weather), read-only, in `state.production` and the Colony Report.
- `src/simulation/modifier_ledger.js`: named, bounded multiplier stacks for gather yield, need decay, birth chance and raid chance (STRATEGY.md R3), with the latest breakdown in `state.modifierLedger` for the Colony Report.
- `src/simulation/levers.js`: strategic levers of action space v2 (STRATEGY.md S4b): `lever_<name>` heads map u in [0, 1] to low/default/high settings read at their config paths, or open council-restrained groups.
- `src/simulation/world_profile.js`: per-game world character (STRATEGY.md S3d) drawn from `variety.ranges` with a private PRNG seeded by the map seed; enters the ledger as the `world` factor.
- `src/simulation/steward.js`: Colony Council posture (STRATEGY.md S2): fills the action groups no policy provides, restrained/cautious governor groups from `ai.steward`, RNG-free, `council.posture_changed` decrees.
- `src/simulation/schism.js`: run-scale social schism arc (pressure/legitimacy, doctrine shifts, ritual windows, decrees, climax lifecycle, and committed structured-event integration).
- `src/simulation/social_drama.js`: social-drama runtime for friendship/rivalry/mentorship/grudge inference and aggregate social pressure/cohesion metrics.
- `src/simulation/temple.js`: Temple of Ancestors stages, site selection, bonuses, and prestige.
- `src/simulation/warriors.js`: Warrior League helpers for deterministic per-dwarf combat profiles, risk-aware expedition dispatch, seasonal tournament runtime/champion sync, and committed structured-event integration.
- `src/simulation.js`: thin wrapper for `src/simulation/index.js`.
- `src/state/`: state creation and terrain generation (`terrain.js`: the valley generator of the old game and the shared helpers; `display.terrain.generator` picks it or the relief generator).
- `src/state/relief.js`: relief terrain generator (E80): seeded world archetypes, crest ranges in display space, traced rivers, rain shadow, marshes, steppe and rock faces, pure on (size, seed, settings) with its own PRNG; settings in `display.terrain.relief`.
- `src/state/index.js`: state orchestrator.
- `src/state.js`: thin wrapper for `src/state/index.js`.
- `src/render/`: render helpers (grid, header, legend, colors, format, overlays).
- `src/render/index.js`: render orchestrator.
- `src/render/key_bar.js`: context key bar inside the bottom edge of the map frame (`display.key_bar`): the keys of the open panel or of the map as keycaps, most useful first, fitted to the width, the legend's page number, `PAUSED` badge while paused; the only key row in the game (panels and the dashboard carry none) and the map keeps every cell.
- `src/render/tip_panel.js`: first-game tip card in the top-left corner of the map (keys in the text drawn as keycaps), shown only with no other panel open.
- `src/render/panel_frame.js`: shared frame of every in-game overlay panel (legend, Colony Report, inspect, Warrior League, Event Log, save notices, cycle transition) in the start menu's style: solid panel, gold double border with centre ornaments, thin dividers, menu-gold headings, centred keycap hints (lines marked `hint`), spans coloured `menu_selected` on the menu's selection bar (report tabs) and a drop shadow (`startup.menu.shadow_dim`); panel geometry and colour spans are unchanged.
- `src/render/dwarf_visibility.js`: deterministic bounded story-priority selection shared by surface
  and Underrealm dwarf rendering.
- `src/render/story_ribbon.js`: read-only responsive in-map presentation of the active Story Director
  focus with actor/action/place/consequence fallbacks and overlay collision handling.
- `src/render/story_focus_overlay.js`: deterministic bounded actor/location emphasis and off-layer
  direction cues for the active Story Director focus.
- `src/render/epic_conflicts.js`: read-only active nemesis-front and siege-damage map overlays.
- `src/render/landmarks.js`: read-only evolving landmark footprints and compact district-state overlays.
- `src/render/living_map.js`: game v2 living map (STRATEGY.md G1 V14): field-stage glyphs, farm livestock, thinned and cleared forest, v2 legend entries, overlays (legacy echoes, landmark districts) only with key `o`; `display.livingMap.enabled`.
- `src/render/water_motion.js`: map water motion (`display.map_animations`, an Options choice): rivers shimmer downstream (steps from each stretch's high ends) and lakes ripple, colour only, driven by the wall-clock presentation time the game loop passes to the renderer, never the simulation or a random stream; still without a clock (exports, menu atlas).
- `src/render/weather_effects.js`: weather on the map (`display.weather_effects`, an Options choice): the simulation's `state.weather.type` drawn as falling particles (rain, storm gusts, rising drought heat, snow) in glyphs no map symbol uses, on terrain cells only (never roads; gameplay glyphs drawn on top), no terrain tint (E98), driven by the presentation clock, never the simulation or a random stream; nothing without a clock.
- `src/render/day_night.js`: day and night on the map (`display.day_night`, an Options choice, E101): the hour from `state.tick` (`day_ticks`, `night_ticks`, soft smootherstep dusk and dawn over `transition_ticks`), the whole surface map darkened at night (backgrounds and light colours from the active theme's `day_night`) with lantern light pooled around village centres, lit buildings and roads (a light map cached by its sources), land far from light dark grey, roads gold, dwarves and every other figure on the map (wild herds, livestock, merchant, camps, caravans, beasts) dim away from light, fields darkened with the land, buildings in their own colours, the panels' colour darkened with the night towards the theme's `panel_background` (`nightPanelColors`); applied in `renderFrame` after the gameplay glyphs and before the panels, only with a presentation clock and on the surface, daylight when a whole day would pass in under `min_cycle_seconds`; read-only, never `Math.random`.
- `src/render/map_inset_panel.js`: carved top-right in-map colony dashboard in the start menu's panel style (part of the season, year and Age with the speed, dwarves by age, the vital counters read the way the game judges a colony (food and water output against need over the last year, months of food in store, hungry or thirsty and sick dwarves, avoidable deaths this cycle; from `src/telemetry/vitals.js`, thresholds in `display.telemetry_panel.status_thresholds`), weather and depth, a status built from those counters and raids; rows kept by priority on short terminals; the bottom border shows the tick); its size is fixed by `display.mapInset` because it reserves simulation space.
- `src/render/guild_panel.js`: Explorers' Guild panel ([g], `display.guild_panel`): a header (returns tally, rank ladder with the bar to the next rank, adults away as a slot gauge against the cap and the home reserve, departures, boons in force), then the parties on the road and the board as a grid of cards (mission icon, title, rank and depth badges, a three-phase trip bar: finished phases solid, the current one solid up to the party and shaded after it, later ones dotted, the phase names below with the finished ones ticked and the current one pointed at, plus the current phase and its ticks left; effect and time left on offers) and the latest returns with points bars; the arrow keys move over the cards (`guildNeighbour`), Enter opens a mission profile: emblem, lore and status, the timeline (a pointer above the party with the phase, ticks done and left), the facts (destination, party, reward with the share of the way to the next rank, effect, outcome), the roster (name, caste, life stage, best line of work) and the route box, scrolled with up/down (`guildDetailMaxScroll`), left/right open the next mission; with the guild off, the sealed gate scene of `guild_gate.js` above the caption; read-only and RNG-free.
- `src/render/guild_visuals.js`: drawing pieces of the guild panel: coloured row segments, mission cards, the three-phase trip bar (the party always inside its current phase's segment, a recalled party's earlier phases hatched as cut short) and its labels, slot gauges, share bars, section rules and the mission emblems (peaks, forest, tower, ruins, deep); CP437 glyphs and theme colour keys only, pure.
- `src/render/guild_route_map.js`: route box of a mission profile: a surface mission's shortest walk from its village to the destination traced on the guild's walking-step field (cached by terrain grid) and drawn on a scaled map of the terrain (open land blank, roads, villages, the walked stretch and the party), or an Underrealm mission's shaft down to its floor (the party's depth, the crew and the seals there); read-only and RNG-free.
- `src/render/lens.js`: the lens ([x], `display.lens`): app-side cursor state (cell, followed dwarf, tint, whether it paused the game), never in the game state or a save; opening at the village centre, moving over allowed cells (the dashboard stepped over), Shift steps, Home, Tab through points of interest (dwarves, buildings, camps, merchant, wild herds, beasts) nearest first, following a dwarf, the 1-6 tint keys and the place of an Event Log entry; read-only on the state, RNG-free.
- `src/render/lens_text.js`: the lens's shared text pieces: rows, labelled facts, bars, wrapping and priority fitting, the lens translator (English names rather than raw ids), and the describers of a tile, a building (facts, labelled details per type and the reasons behind a problem), a building site, a node, camps, the merchant, wild herds, a dwarf and an Underrealm floor; read-only and RNG-free.
- `src/render/lens_detail.js`: the lens detail view ([d]): the elements of the cursor's tile (buildings, a building site, a node, camps, the merchant, wild herds, beasts, the dwarves, the tile; below ground the floor and the tile), the element shown kept by identity (`itemKey`, so a followed dwarf stays in view), Tab and Shift+Tab through them, the dwarf shown for Enter, and the full card: head rows, a sentence on what a building is for, the labelled details, the reasons and the other elements of the tile when they fit; read-only and RNG-free.
- `src/render/lens_panel.js`: the lens panel, bottom-right below the dashboard (bottom-left when the cursor stands under it), in the dashboard's frame: the tile (terrain, season, water steps, fertility, irrigation, forest, pasture, herd route, road, nearest village; the floor below ground), what stands on it (building facts, building sites and their workers, nodes, camps, merchant, herds, beasts, crews and deep raids), the dwarves there (caste, work, hunger and thirst bars at the distress threshold) and why something is off (full house, dry or low source, resting, untended or rotting field, worn canal, raiders, beasts, deep raids, hungry, thirsty, sick, idle, idle under the levy) with the report's status marks; long rows wrapped, rows dropped by priority on short terminals; with the detail view open, a full-height panel (`detail_width`) on the side away from the cursor, left of the dashboard or below it, its title shortened to the element's place in the list when the name does not fit; pure.
- `src/render/lens_map.js`: what the lens draws on the map: the cursor (reverse video, `cursor_symbol` without colours) and the 1-6 tints (fertility and irrigation, water distance, forest, pasture, danger from beasts, raider camps and the last year's surface raids, a dwarf's way to work and home) as background colours only, glyphs and their colours kept, surface only; pure, never `Math.random`.
- `src/render/guild_gate.js`: Explorers' Guild gate scene (`display.guild_gate`): a sealed dwarven gate carved into a snowy peak between two farther ranges in CP437 shaded relief (lit and shaded faces, sparser and dimmer with distance), mountains generated for the panel size, a large or compact gate template (nothing when neither fits), colours from the active theme (`guild_*` keys), torches, runes and stars animated on the presentation clock, still without one; pure, cached by size, never `Math.random`.
- `src/render/warrior_panel.js`: Warrior League analytics modal overlay (champion lineage, top-5 fighters, marks/legacy summary).
- `src/render/event_text.js`: event texts in the player's language at draw time (`translateEventText`): the English messages kept in the state and saves matched against ordered templates from `locales/<language>/events.json` (numbers, structure ids, resources, tokens and lists translated, proper names kept, unknown messages left English, messages cut at 180 or 220 characters translated up to the cut), plus chapter titles, transition messages and the ribbon's consequences; English returned unchanged, pure, cached, never `Math.random`.
- `src/render/event_log_panel.js`: Event Log modal overlay with scrollable real-time events,
  all/drama filters, importance badges, and compact actor/place/saga context.
- `src/telemetry/`: telemetry section and Colony Report panel builders.
- `src/telemetry/telemetry.js`: telemetry section builders and formatting helpers.
- `src/telemetry/refinement.js`: opt-in read-only headless economy/social/saga/movement/legacy counters and bounded travel histograms, isolated from saves, gameplay RNG, and PPO.
- `src/telemetry/story_director.js`: read-only Story Director telemetry rows plus deterministic headless counter tracking and report summaries.
- `src/telemetry/colony_report.js`: read-only plain-language colony report (GOOD/WATCH/BAD rows with explanations, food and water judged against need and months in store, attention list, config-driven thresholds in `display.telemetry_panel.status_thresholds`, yearly trends, trend-history samples of the vital signs).
- `src/telemetry/calendar.js`: the colony's calendar in the player's words, shared by the Colony Report header, the map inset and the save cards: part of the season ("Late winter"), the Age (one per cycle, "First Age"), the next prestige rank.
- `src/telemetry/vitals.js`: the colony's vital signs shared by the map inset, the Colony Report and its trend history: food and water output against need (null until a full ledger year), months in store, yearly balance, hungry or thirsty and sick dwarves, avoidable deaths this cycle.
- `src/telemetry/report_diagnosis.js`: Colony Report diagnosis: forces pulling the colony down and holding it up, each with its evidence, and a one-year prognosis from the production balance, the stores and the elders' omen (never the hidden next-year climate).
- `src/telemetry/report_dashboard.js`: draws the Overview page: status tiles with a big number, a trend sparkline and a detail line, then the diagnosis (what pulls the colony down, what holds it up, next year) in two columns on wide panels, fitted to the panel; owns the status marks (▲ good, ▼ watch, ! bad, · info: different shapes, so they read without colour) and their colour keys, shared by the report, the map inset and the legend's MARKS section; `display.colorblind` (an Options choice) swaps the status colours for a colour-blind palette.
- `src/telemetry/telemetry_panel.js`: in-game Colony Report overlay ([h]): a tab bar over the Overview, Economy, People, Frontier & Defense and Technical pages, a header with the date and prestige rank in the player's words (the Technical page opens with the colony clock: tick, closed cycles, prestige points), the text pages laid out as bordered cards like the Overview tiles, long pages scrolled with up/down and a scrollbar (`state.ui.telemetryPanel.scroll`, UI state only), render-only trend history.
- `src/render.js`: thin wrapper for `src/render/index.js`.
- `src/runtime.js`: terminal sizing and layout.
- `src/runtime/time_controls.js`: ephemeral interactive speed, pause, single-step, and
  Story Director critical/legendary presentation-protection controller.
- `src/runtime/onboarding.js`: first-game tour (`startup.tips`): seven tips introducing the keys, moved on by the suggested key, Tab or `seconds_per_tip` of visible time; app state only, never saved; when it ends the "Tips for new players" option turns itself off.
- `src/chronicle_export.js`: deterministic safe-path Markdown/JSON Chronicle serialization and export.
- `src/terminal.js`: terminal helpers; interactive runs draw on the alternate screen, left on every exit so the player's console comes back untouched.
- `src/dwarf_identity.js`: shared deterministic dwarf identity resolver and named-event formatter with
  bounded caches, historical snapshot lookup, collision disambiguation, and explicit fallbacks.
- `src/place_identity.js`: bounded authoritative registry for deterministic place names, compact
  labels, coordinates, and event/UI location lookup.
- `src/ai/`: AI modules (policy and observation).
- `src/ai/observation_layout.js`: shared legacy/factored observation layout plans used by the training server and in-game policy inference.
- `src/ai/observation_v2.js`: game v2 observation features (STRATEGY.md G1, observation v3), all in [0, 1], joined to the strategic features so the training server and in-game inference compute them with the same code.
- `src/ai/outcome_reward.js`: compact outcome-tied training reward (population, avoidable deaths (`AVOIDABLE_CAUSES`, the single list the probes read; guild missions included), distress, reserves, progress, drawdown below the cycle population peak, extinction) used by `ai_server.js` and the evaluators.
- `src/ai_policy.js`: thin wrapper for `src/ai/policy.js`.
- `src/clans.js`: clan helpers and weighted clan distribution.
- `src/dwarf_lore.js`: deterministic lore seed and generation for identity, inspect, and narrative consumers.
- `src/utils.js`: shared helpers.
- `ai_server.js`: JS inference bridge for training.
- `scripts/config_trace.js`: preload (`NODE_OPTIONS=-r`) that records which config paths a run reads, for the config audit.
- `scripts/audit_config.js`: config audit (trace-based never-read keys, section classes) the `CORE_KEYS` tuning surface and the screened `FROZEN_KEYS`.
- `scripts/export_map.js`: CLI map export pipeline (PNG + SVG): the map alone (no frame, key bar, dashboard, ribbon or panels), by day and by night (`--time`, default both: the night version is the same state at the middle of the night, cell backgrounds kept), optionally after `--ticks` of seeded play by the council (structures, fields and roads kept; dwarves, herds, raids and the merchant left out) stopping at the next settled spring or summer unless `--season` is given (the season's end by default, its transition finished), the PNG and SVG at an exact `--resolution` (pixels) or `--paper` size and `--dpi`, about `--rows` (90) map rows at any size (or rows of `--fontPx` pixels, or an explicit `--scale`), behind `npm run map:export` and the presets `map:screen`, `map:4k`, `map:poster:a3`, `map:poster:a2` and `map:poster:seasons` (12,000 played ticks, output in the git-ignored `maps/`).
- `scripts/build_snapshot_bank.js`: mid-game snapshot bank for training starts (STRATEGY.md S4d): plays games through `ai_server.js` (council or a policy; `--plan gate`, the default of `ai.training.recipe.snapshotBank.plan` since E83, plays the gate horizon's games at full difficulty with the endgame on, `--plan training` randomized training resets; with `--scenarios` game g plays scenario g mod n, recorded in the manifest) and saves gzip states at fixed ticks.
- `scripts/ai_registry.js`: candidate registry (STRATEGY.md step A): official gated verdicts from `scripts/scorecard.js` and `experiments/replicates.js` and live-guardrail stops from `scripts/train_recipe.js` appended to `models/registry.jsonl`; `--backfill` records past replicate scorecards.
- `scripts/ai_train.js`: autonomous training loop (STRATEGY.md step A3, `npm run ai:train -- --hours <h>`): alternating fresh and continuation cycles from `ai.training.loop`, the hour budget sized into a cycle plan from `ai.training.loop.estimate` (cached snapshot banks known in advance, measured pace once a cycle ran; `--dry-run` shows the plan), staged gate against the champion, automatic promotion with the champion archived, patience stop, a short console report (health lines and coloured verdicts) with the full output in `<session>/train.log`, resumable state in `<session>/loop.json` and `debug/ai_train_latest.json`.
- `scripts/hardware.js`: hardware auto-sensing (STRATEGY.md A8): chip, performance/efficiency cores and memory (macOS `sysctl hw.perflevel0/1`), and the training and evaluation worker counts of `"workers": "auto"` from `ai.training.recipe.autoWorkers` (speed only, never results); the Node.js pin (E89): `checkNodeVersion` against `package.json` `engines.node`, `nodeMajor` for cache keys, `childEnv` so the Python trainer starts this same Node; used by `train_recipe.js`, `scorecard.js` and `ai_train.js`.
- `scripts/ai_train_report.js`: console report helpers of the loop: cycle estimates and budget plan, training health of the trainer's latest log window against `ai.training.loop.report.watch`, health line and green/orange verdict lines (colour only on a terminal, never with `NO_COLOR`).
- `scripts/ai_champion.js`: champion archive (`models/history/`, git-ignored) filled before every promotion and `npm run ai:rollback`.
- `scripts/ai_status.js`: read-only plain-language training status (`npm run ai:status`): champion and its latest numbers, last preflight, last loop, every candidate with its verdict and reasons, progress since the last promotion.
- `scripts/ai_preflight.js`: preflight before training (STRATEGY.md step A, `npm run ai:preflight`): config, champion, registry, trainer tests (parity, zero-update ratio, guardrails) and a two-run determinism check; report in `debug/ai_preflight_latest.json`.
- `scripts/train_recipe.js`: single training entry point (STRATEGY.md T1, `npm run ai:train:recipe`): runs `ai.training.recipe` into a self-contained run folder (frozen phase configs, effective recipe, logs, policy; with `scenarioFocus` the phase configs carry scenario weights shifted toward the `--from` policy's weak scenarios), builds or reuses the cached snapshot bank (`--bank-only` stops after it; a `--bank` given by hand must carry the run's bank key), never writes `models/`.
- `scripts/test_recipe_contracts.js`: recipe validation, recipe-only train arguments, phase configs, policy-owned cadence, v1-policy refusal, the `ai.training` key surface, full-vector train/play observation parity, the shared avoidable-death definition, seeded snapshot futures and scorecard contracts (included in `npm test`).
- `scripts/release_v2.js`: game v2 release (STRATEGY.md G1/G4): writes the `scripts/v2_profile.js` values into config.json in place (only those value spans change; `--check` dry run).
- `scripts/v2_profile.js`: game v2 release profile (STRATEGY.md G1): the config sets that turned v2 on (systems, biology, living map, levers v3, observation v3 feature list, 94 features since E71); written into `config.json` by `scripts/release_v2.js` on 2026-11-29 and kept as the record of the release (applying it to the released config changes nothing).
- `scripts/old_game_profile.js`: the pre-v2 (stock-driven) game: the values the release replaced, restored over `config.json` by `oldGameConfig()`; used for the c08 reference's own game, the G1-M base rows and the contracts of old-game engine paths.
- `scripts/test_policy_fixture.js`: deterministic small v2 policy (trainer file schema, seeded weights) used by contracts and validators instead of a promoted policy.
- `scripts/scorecard.js`: single evaluator and promotion gate (STRATEGY.md T3, `npm run ai:scorecard`, `npm run ai:promote`): plays a policy at its own cadence and the council on the `ai.evaluation` horizons (20,000-tick mix of the standard game and the hard scenario tier as the gate horizon, 8,000-tick eval plan as the guard horizon; fixed games re-seeded from the champion, per-scenario and per-tier breakdown, council floor and baseline path) through `experiments/challenge_probe.js`, caches results by simulation sources, config, horizon and player content in `.cache/scorecard/`, and promotes to `models/policy_best.*` only when the gate passes.
- `scripts/headless_benchmark.js`: deterministic headless benchmark CLI for long-run tuning and validation.
- `scripts/sim_fingerprint.js`: full-state canonical fingerprint of seeded no-AI games at fixed checkpoints (`--save` before, `--compare` after; `--ignore <keys>` leaves a write-only measurement block out of the hash) for bit-identical refactors and optimizations (`npm run sim:fingerprint`).
- `scripts/ensure_benchmark_baseline.js`: baseline cache guard that auto-refreshes cached baseline reports when benchmark profile metadata mismatches.
- `scripts/compare_benchmark_reports.js`: report-to-report benchmark diff CLI for cached baseline/candidate economy, Underrealm, legacy, and epic-conflict comparisons.
- `scripts/clean_debug.js`: debug artifact housekeeping utility (transient cleanup + run retention).
- `scripts/audit_narrative_producers.js`: deterministic source audit that reports direct legacy-only `pushEvent` producers outside approved structured boundaries.
- `scripts/test_narrative_contracts.js`: deterministic structured-event, identity, legacy, retention, serialization, renderer, and isolation contract suite (included in `npm test`).
- `scripts/test_time_controls.js`: deterministic E4.3 speed, pause, single-step, auto-protection,
  supported-width rendering, manual precedence, inset vitals, key bar, first-game tour and tip panel, and
  AI/headless isolation suite (included in `npm test`).
- `scripts/test_chronicle_contracts.js`: deterministic E5 ledger, biography, Chronicle integrity,
  reset, export-hash, density-bound, and AI-observation isolation suite (included in `npm test`).
- `scripts/test_world_legacy_contracts.js`: deterministic E6 schema, migration, retention, remapping,
  rendering, multi-cycle, and AI-observation isolation suite (included in `npm test`).
- `scripts/validate_world_legacy.js`: deterministic two-/five-/ten-cycle E6 state-growth, balance-signal, and stop-rule validator.
- `scripts/validate_road_routing.js`: fixed P3.3 per-seed/aggregate economy, travel, gathering, invalid-value and optional timing gate (`node scripts/validate_road_routing.js`).
- `scripts/test_epic_conflict_contracts.js`: deterministic E7 identity, promotion, siege lifecycle,
  rivalry, legacy, rendering, retention, serialization, and AI-observation isolation suite (included in `npm test`).
- `scripts/validate_epic_conflicts.js`: deterministic full-siege, collapse-guard, and repeated-siege E7 validator.
- `scripts/test_landmark_contracts.js`: deterministic E8 schema, placement, progression, collision, rendering/export, condition, serialization, and AI-observation isolation suite (included in `npm test`).
- `scripts/validate_landmarks.js`: deterministic multi-seed/size E8 organic-construction, population, and bounded-state validator.
- `scripts/test_saga_refinement_contracts.js`: bounded cause diagnostics, actor-family guards, political identity/outcome, dormant grace, terminal retention, serialization, RNG and observation contracts (included in `npm test`).
- `scripts/test_legacy_effect_contracts.js`: inherited-effect evidence, consumer, decay, caps, migration, serialization, RNG and PPO isolation contracts (included in `npm test`).
- `scripts/test_road_routing_contracts.js`: deterministic road dominance, actual-mover, RNG, work-family, cache, reload and PPO contracts (included in `npm test`).
- `scripts/test_social_memory_contracts.js`: focused long-arc support/burden, mood, shock, decay, disabled-mode, and save contracts for M1.
- `scripts/test_core_simulation_contracts.js`: deterministic economy, consumption, population, structure, movement, raid, save, and read-only measurement contracts (included in `npm test`).
- `scripts/test_governor_contracts.js`: game governor action-envelope contracts (external camps, contracts, ruins, Underrealm, warriors, social) and warrior/social observation parity across JS, JSON and compact transports (included in `npm test`).
- `benchmark_cache/headless_benchmark_baseline.json`: versioned cached headless benchmark baseline used for report diffs.
- `debug/ai_preflight_latest.json` (written by `scripts/ai_preflight.js`): latest preflight report.
- `debug/ai_train_latest.json` (written by `scripts/ai_train.js`): state of the latest training loop.
- `debug/headless_benchmark_candidate.json`, `debug/headless_benchmark_diff.json`: latest canonical `4 x 8000` candidate and its cached-baseline comparison.
- `chronicles/`: git-ignored deterministic Markdown/JSON Chronicle exports created on demand.
- `python/bootstrap.py`: venv bootstrap with pinned torch and numpy versions (runs reproduce bit for bit only with the same versions).
- `python/trainer_v2.py`: lean deterministic PPO trainer for action space v2 (STRATEGY.md T2); runs one phase of a `scripts/train_recipe.js` run folder (`--run`, `--phase`, `--rep`).
- `python/v2/`: trainer modules: `env.py` (ai_server compact protocol, action ids, pure per-episode settings), `model.py` (actor-critic, running statistics, PopArt rescaling, policy JSON), `ppo.py` (GAE, PPO update), `rollout.py` (versioned-weight workers, lever noise hold, stored log-prob read-back check), `guardrails.py` (live stop rules with thresholds from `ai.training.recipe.guardrails`, STRATEGY.md step A).
- `python/test_trainer_v2.py`: JS/Python inference parity, policy round trip and pure episode settings (run by `scripts/test_recipe_contracts.js`).
- `python/agent.py`: example Python agent for the `ai_server.js` JSON transport.
- `experiments/`: measurement tools used by the `DEVELOPMENT.md` protocol.
  - `challenge_probe.js`: in-process scorecard for synthetic players and trained policies (`policy:<file>`, game JS inference): stock flows, reserve autonomy, labor mix, deaths, outcome-reward score, progress; eval plan, the `npm start` game or a mixed list of both (`--plan mixed --scenarios`), with `--set` A/B overrides; optional per-decision signal rows (`recordSignals`) for the reward screen; `runEpisode` is exported with optional read-only hooks (`action`, `after`, `stop`) for other probes and starts from a saved snapshot when the task names one (`task.snapshot`, snapshot_probe).
  - `snapshot_probe.js`: snapshot A/B for point changes (STRATEGY.md Q3): `build` saves mid-game states of the scorecard's games at fixed ticks (gzip v8, manifest with the advance at each tick), `run` plays a variant from those states with `--set`/`--sets-file` up to the first Age end and records milestones (rooms, artifacts, depth), readiness-gate time shares, deaths and the workforce (mean population, idle (guild explorers away counted at work) and hungry-or-thirsty shares, avoidable rate per 100 dwarf-years, W), `compare` gives paired effects overall and per tier.
  - `solidity_probe.js`: solidity scorecard of plan P (STRATEGY.md P0): plays the scorecard's episodes with a read-only tracker (every 20 ticks, closed per season) and judges stability, self-sufficiency, workforce and advance with the fixed P0 thresholds, population reported only; season rows also carry wells, houses and all structures standing, settlements, upgrades and build sites at once, lodges, explorers away, avoidable deaths by cause, the guild rank and the share of samples each guild boon is in force; Explorers' Guild members away count as able adults at work (`jobs.workforceState`) and each game carries the guild's counters and measured recalls; forced lever profiles (`--profile`), long runs stopped at the first cycle end (`--stop-at-cycle`), every k-th game of the plan (`--stride`) or listed games only (`--seeds`), `--report` prints the axis tables.
  - `calibrate.js`: the X3 calibration search (STRATEGY.md plan X): plays set D to the first Age end (every `--stride`-th game) at the current config and with each of 12 sizing keys moved one step, fits a linear model of their effect on the judged specification metrics, then aims ridge minimum-norm moves into the bands for a few Broyden-updated rounds; cached, resumable (`<dir>/calibrate.json`), `--report`, never writes config.json.
  - `spec_probe.js`: the X1 game specification judge (STRATEGY.md plan X): reads a solidity-probe run played to 40,000 ticks and stopped at the first Age end (`--age`) and optionally a 20,000-tick run (`--long`, new-Age founders), and reports per tier (standard, hard) every target S1-S4 with its value, band, gap (0 inside the band, else the relative distance) and the total gap the X3 calibration drives down.
  - `reward_screen.js`: offline reward screen (STRATEGY.md T5): records outcome signals on the score grid (`ai.evaluation.rewardEveryTicks`), age structure and growth/reserves lever values (plus per-game scenario, deaths by cause and peak) of several players on the 20,000-tick gate horizon (`challenge_probe` `recordSignals`), then replays candidate rewards and reports how well each ranks players and games like the second-half mean population at 20,000 ticks (`--goal final`: final population; `--goal lives`: second-half population minus `--life-weight` x avoidable deaths, the goal for reward changes since E73) (undiscounted, discounted from mid-game starts with the recipe gamma or `--gamma`, and at 8,000 ticks).
  - `replicates.js`: one resumable command for replicated recipe runs: trains each replicate with `scripts/train_recipe.js`, scores it with `scripts/scorecard.js` (council cached), reads the policy's lever choices and writes a pooled paired summary with each replicate's gate verdict; `--from`/`--against` chain replicates from an incumbent policy and judge them against it.
  - `pairing_probe.py`: variance of lever-effect estimates from bank snapshots (antithetic lever noise, shared vs different game seeds); tells whether paired branches or a given exploration scale can carry learning signal.
  - `sensitivity_screen.js`: resumable one-at-a-time +/-25% screen of `CORE_KEYS` (`--keys all` adds `FROZEN_KEYS`) with paired effects on population, avoidable deaths and progress.
  - `runs/`: git-ignored session outputs.

## Config-first changes

- Add new parameters to `config.json` with sensible defaults.
- Record difficulty, reward, gate and trainer knobs in the `DEVELOPMENT.md` tuning surface; keep only player-facing impact in `README.md`. The authoritative complete parameter set is `config.json`.
- Avoid comments in JSON.
- Keep ratios in [0, 1] where possible to simplify tuning.
- `ai.training.configOverrides` and `evalOverrides` hold profile keys only (`events`, `ai`, `merchant`, `endgame`); the economy comes from the base config and scenarios (enforced by a core contract).
- `ai.training` holds only what the v2 stack reads: `recipe`, `trainer` (algorithm hyperparameters and feature list), `loop` (the `ai:train` cycle settings), the two profile overrides and `randomization` (enforced by `scripts/test_recipe_contracts.js`). The scenario catalog is the top-level `scenarios` section; the eval-plan scenario names are `ai.evaluation.scenarios`.
- New economic effects from any system enter through `src/simulation/modifier_ledger.js` with a named factor, never as a new inline multiplier.
- Decision chain: policy, then council (steward), then engine defaults; the engine may only add last-resort guards (today: emergency gathering), never adjust a policy's choices.
- Before deleting config keys, trace real reads with `scripts/config_trace.js` and `scripts/audit_config.js`; a key absent from the trace may be content that never triggered.

## Saves and game versions

- Saves belong to a game version (`package.json` `version`), never to a code build: refactors, tuning and UI
  work keep every save of the same version loadable.
- A release that changes the saved session graph (new or renamed state, dwarf or session fields) raises the
  version, adds a migration to `MIGRATIONS` in `src/game_version.js` that lifts older sessions, and pins the
  new `SESSION_SHAPE` digest; the save contract fails until all three are done.
- Loaded colonies (same version or upgraded) keep their saved config values and gain only new keys from the default
  `config.json`, so new display keys such as colours reach existing saves without a version bump; their palettes and
  map effects (`display.themes`, `colors`, `colorblind`, `day_night`, `weather_effects`, `map_animations`) are
  taken from the current config on load, and the display values behind the Options screen follow the player
  (stored choice, else the default config) in every colony.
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
- Avoid circular dependencies; use small, single-purpose helpers.

## AI training

- PPO only (2x128 MLP). Keep JSON weights for JS inference. Training is `python/trainer_v2.py` / `python/v2/` driven by `scripts/train_recipe.js`; only v2 policies (factored layout, job-weight and lever heads, own `stepTicks`) load anywhere.
- Measurements and training run on the pinned Node.js major only (`package.json` `engines.node`, `.nvmrc`): V8's `Math.pow` differs in the last digit between majors (E89), so the major is part of every cache key (snapshot banks, scorecards, benchmark baseline) and the entry points refuse another major. Changing the pin is a measured change (fingerprint, council and champion rescored, `DEVELOPMENT.md` row).
- Training runs must be deterministic: episode settings are pure functions of the run seed and episode number, each episode reseeds its RNG, and each episode plays a weight version fixed by rule (`policyLagBatches`), never whatever a worker happens to hold. Two runs of the same recipe must give identical weights.
- Observations for training come only from the JS server (compact transport); never re-implement observation features in Python.
- Every run-shape knob (cadence, gamma, episodes, episode ticks, snapshot starts, entropy and learning-rate schedules, noise hold) lives in `ai.training.recipe` and reaches the trainer only through `scripts/train_recipe.js`; never pass them as ad-hoc flags in a measured run.
- The decision cadence belongs to the policy: the trainer writes `stepTicks` into the policy file, and every consumer (game, `ai_server`, evaluators, gate) must use it or refuse to run, never override it silently.
- Training must not cut game phases out: there is no early stop for settled colonies, only extinction is terminal, time limits bootstrap, and the snapshot bank covers the long game.
- Chained runs start from a policy file (`scripts/train_recipe.js --from`, e.g. the promoted `models/policy_best.json`).
- If observation/action shapes change, require `--fresh` training.
- Keep the observation layout identical across `ai_server.js`, `src/ai/policy.js` and `python/v2/env.py` (shared plan in `src/ai/observation_layout.js`); the observed stockpile resources travel as `observedResources` in the policy file and the transport, separate from the action heads (E53).
- Training and in-game inference must see the same observation values: share helpers between `ai_server.js` and `src/ai/observation.js` (e.g. `getObservationNodeRatio`) and re-run the S1 parity check (archived `STRATEGY.md` S1, `full_observation_parity` in `npm test`) after any observation change.
- The critic predicts normalized returns with output-preserving rescaling; only true terminal states (extinction) cut bootstrap, time limits bootstrap.
- The reward is the compact outcome reward (`src/ai/outcome_reward.js`, weights in `ai.reward`); keep it short and tied to colony outcomes. Every life counts: an avoidable death must cost more than a new life can earn, so growth never offsets deaths (E73). Check new terms with `experiments/challenge_probe.js` (score vs final population and avoidable deaths) before training.
- Promotion judges the long game (E78): the `rpp` (reward per planned tick, so an early extinction scores zero for the ticks it did not live) gain over 20,000 ticks (standard game plus the hard tier, endgame on) must reach `minImprove` with its lower bound above zero, and over 8,000 ticks the candidate may grow more slowly but may not have more extinctions or avoidable deaths per 100 dwarf-years beyond one SE (E157; a prudent early colony is a choice, not a fault, E77); a pass on the fixed games must be confirmed on fresh, candidate-specific games (`ai.evaluation.gate.confirm`: the 20k gain on fresh games, the 8k guards once on fixed and fresh games together) before promotion. Against a champion the candidate must also stay above the council floor (`gate.councilFloor`: not worse than the council at 20k on the fixed games in reward, second-half population, extinctions and avoidable deaths per 100 dwarf-years, so a larger colony is judged by each dwarf's risk, E156), so champions never drift below the hand-written rules; while no champion exists, a candidate not worse than the council over the fixed and fresh 20k games and within the 8k guards may become the first champion (`gate.baseline`), recorded as such and never presented as a win over the council. v2 policies are scored and promoted only through `scripts/scorecard.js` (one evaluator, settings in `ai.evaluation`).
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
- Performance work must be bit-identical unless it is a measured game change: save `node scripts/sim_fingerprint.js --save <file>` before and require `--compare <file>` to report IDENTICAL after, plus `npm test`; caches must be pure (eviction never changes results) and keyed by the data they depend on.
- Prefer early exits and precomputed counts.
- Keep telemetry lines short enough for the configured width.
- Every time telemetry sections, labels, or metrics are changed, verify the Colony Report (`src/telemetry/colony_report.js`, `src/telemetry/telemetry_panel.js`) is coherent with the current telemetry and update it in the same change set. Keep its rows plain-language: a status, a value and one sentence on what it means.
- Update the ASCII legend when new entities are added.

## Validation checklist

- Run `npm start` and confirm the telemetry/legend renders.
- Run deterministic headless benchmark before finalizing balance defaults:
  `node scripts/headless_benchmark.js --ticks 8000 --seeds 101,202,303,404 --progress --progress-every 2000`.
- The cached baseline is realigned with the active candidate profile automatically by
  `npm run bench:diff` (via `scripts/ensure_benchmark_baseline.js`).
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
  (`scripts/test_i18n_contracts.js` fails otherwise). Config keys, ids and log lines stay English.
