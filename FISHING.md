# Fishing, salt and fresh water on the coast

Design analysis written on 2026-12-08, after the varied worlds (E205) made the coast the most common world. It
covers river, lake and sea fishing (fish, fishing huts, weirs, jetties, boats, lighthouses), the processing of
fish (drying, smoking, salting), salt works, the ways a coastal colony gets drinkable water when the sea is salt,
and swimming. It is an analysis with proposals, not a decision: a stage the user adopts becomes an open step in
`DEVELOPMENT.md` and is measured there with the usual protocol (rules fixed before the run, a switch off until
measured, a reduced test first, then the complete set). Map and glyph choices are shown as preview images and
chosen with the user before any rendering code is written.

Realism is the rule for every number below: each mechanic starts from how fishing, salt making and coastal water
worked before industry, with the source or the arithmetic given, and only then is scaled to the game.

Contents:
1. Summary
2. Evidence from the game
3. Evidence from the real world, and the game's scale
4. Design principles
5. The design, system by system
6. Glyphs, colours and the look of the map
7. The game loop
8. Config sketch
9. Code plan
10. Measurement plan
11. Stages and order
12. Decisions of the user
13. What was built (2026-12-08)
14. Sources

---

## 1. Summary

- **The sea is not water yet.** A coast world's sea is written as terrain `lake` (`src/state/relief.js:452`): the
  dwarves drink it, walk across it at full speed, build road bridges over it, dig canals from it, and the wells
  planner treats it as a fresh source. Every later stage needs the sea as its own terrain, with depth and
  salinity. That first step is also the one that touches balance most, because water, not food, is what binds the
  colony today.
- **Food is plentiful, water is tight.** On the E205 reference games the colony makes 2.1 times the food it needs
  with 14 months in store, but only 1.07 times its drink with 3 months in store. Fish must not add calories to a
  colony already twice fed: it must replace part of the fields (the food planners share one target) and earn its
  place by what grain cannot give: food that does not fail in a drought, reserves that keep for years, salt, trade
  goods and new decisions.
- **Realistic numbers give a sensible size.** Lean fish is poor in calories (cod 75-82 kcal per 100 g against about
  340 for grain): one game food unit is about 63 kg of grain or 550 kg of whole cod. The rivers and lakes of a map
  can sustain roughly 30-60 food a year (1-3% of a 600-dwarf colony's need), more than hunting gives today
  (0.2-0.4%) but still a supplement. The sea can sustain 5-25% of the need, depending on how far beyond the map's
  edge the boats may fish. Stocks are logistic and the yearly take is bound by the maximum sustainable yield
  (rK/4), so a colony that overfishes sees its catches fall.
- **Fish spoils in a day.** Fresh fish keeps hours in summer and one to two days in cool weather (about 2-4 ticks),
  so the catch must be eaten at once or cured: dried on racks in cold windy weather (stockfish, 23% of its fresh
  weight, keeps more than two years), smoked (the existing `smoking` technique) or salted (25 kg of salt per 100 kg
  of herring, keeps a year). Seasonal gluts (the autumn herring, the eel run) turn salt and curing hands into the
  bottleneck.
- **Salt from the sea.** Salt pans on a flat, low shore make salt in summer when the weather is dry (a good
  Guérande pan gives 1.5-2 t a year; rain stops the harvest, a drought is a good salt year); boiling brine works
  all year but burns 6-8 t of fuel per t of salt. Salt cures fish and meat and is a trade good.
- **Fresh water on the coast**, ranked by realism and use: wells on the fresh-water lens behind the shore (the lens
  reaches about 40 m below sea level for every metre of water table above it; a well that draws too much turns
  brackish and recovers only slowly), rain cisterns (a house roof catches about 34 m³ a year in a temperate
  climate, enough for six dwarves, if it can store it), and distillation as an emergency (about 0.65 kWh per litre,
  roughly a tonne of firewood per cubic metre with a simple still). Solar stills need glass and sea ice is too salty
  in a temperate sea: both are left out.
- **Seven stages**, each its own measured change: (0) the sea as salt water with the coastal water sources, (1) river
  and lake fishing, (2) curing and salt, (3) sea fishing with jetties and boats, (4) the lighthouse and the harbour,
  (5) swimming, ice and drowning, (6) fish ponds and the salt trade. Stage 0 is a change of the game on coast
  worlds only; with its switch off the game stays bit-identical.
- **The user's decisions** (section 12, 2026-12-08): boats may fish beyond the map's edge, cured fish joins the
  provisions, salt comes only from the sea, the dwarves swim prudently, fish counts for its calories only, a fishing
  hamlet reaches the sea, and a coast colony may be thirstier within the safety rules.

## 2. Evidence from the game

### 2.1 Water on the maps

Measured on the worlds a new game founds (relief generator, varied worlds on), with a scratch survey script
(`createInitialState` plus one tick, so the first village stands; sea = a `lake` component touching the border with
at least 1.2% of the map; distances in display steps, 1 across and 2 down a row, as the generator's own water
distance). Standard size 120x40 (map 118x38, 300 seeds) and hard size 190x60 (map 188x58, 120 seeds).

| Archetype (118x38) | Worlds | Sea % | Lakes % | River % | Marsh % | Shore cells | River-bank cells | Lakes | Village to sea | Village to river | Village within 10 of a river |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coast | 46 | 8.5 | 1.2 | 2.9 | 2.7 | 43 | 199 | 3 | 73 | 12 | 0.37 |
| great range | 38 | 0 | 1.9 | 2.9 | 2.8 | 0 | 202 | 5 | - | 13 | 0.24 |
| river valley | 25 | 0 | 3.1 | 5.4 | 3.1 | 0 | 310 | 4 | - | 14 | 0.40 |
| lakeland | 23 | 0 | 7.6 | 1.9 | 4.8 | 0 | 142 | 9 | - | 19 | 0.13 |
| all 12 archetypes | 300 | 1.3 | 2.9 | 2.9 | 3.2 | 7 | 204 | 6 | 73 | 14 | 0.27 |

At 188x58 the coast worlds hold 9.4% sea (2-18%), 1.8% lakes and 1.3% river, with 36-186 shore cells (mean 67).

What it means for fishing:

- **Every world has rivers** (none without), about 200 river-bank cells at 118x38; 27% of the first villages stand
  within 10 steps of a river and 83% within 20. River fishing is reachable from almost every colony.
- **Lakes** are 1-8% of the map (lakeland the most), from a few to about 30 separate bodies: each is its own fish
  stock.
- **The sea** is 2-22% of a coast world (mean 8.5%), along one side, sometimes only a corner bay. Its shore is short:
  40-70 land cells.
- **The colony is founded far from the sea**: median 73 display steps at 118x38 (p10 26, p90 107) and 116 at 188x58;
  only 1 coast world in 46 has its village within 10 steps of the sea. The site scoring (`selectVillageCenter` in
  `src/simulation/economy/structures.js`: open ground, resource proximity, nearness to the map centre) gives the
  coast no value, and the sea lies along an edge. Sea fishing therefore needs either a fishing hamlet on the shore
  (an outpost) or a founding rule that values the coast; the first changes far less.
- **River mouths** into the sea: about one per coast world (the estuary, where the water is brackish).

### 2.2 How water is modelled today

| Fact | Where | Consequence for this design |
|---|---|---|
| The sea is terrain `lake`; the sea mask is a local variable of the generator and is thrown away | `relief.js:371,409,452` | No system can tell sea from lake; stage 0 must store it |
| Water is gathered from `river`, `lake`, `marsh` | `resources.terrainAllowed.water` | Dwarves drink sea water |
| Water capacity behind births counts every `river`/`lake` cell near the village | `demography.js:240` (`potentialWaterPerTick`) | Coast worlds overstate their water |
| No well within 8 cells of a water source, sea included | `waterWorks.minSourceDistance` 8, `water_works.js:76-99` | No wells by the shore, where the fresh-water lens is |
| Canals start from any `river`/`lake`/`marsh` cell | `canals.js:17` | Irrigation with sea water |
| Roads bridge `lake` cells | `roads.waterTerrain` `["lake","water","shore"]` | Road bridges across the sea |
| All water is walkable at full speed (`movementDelay` only for mountain, marsh, scarp) | `config.json` terrain `walkable`, `movementDelay` | Dwarves cross lakes and the sea as if on grass |
| Only stored per cell: type, walkable, spawnable, elevation | `terrain.js:76` | No depth, flow order or distance to the shore in the state; the generator's `filled` (lake depth) and `down` (flow) are discarded |
| Sea cells keep falling in elevation for 6-18 cells offshore (a sigmoid) | `relief.js:405-410` | The only depth proxy for the sea |
| Downstream order exists only in the renderer (`getRiverFlow`) | `water_motion.js:43-97` | The simulation needs it for weirs and fish runs |
| Weather: clear, rain, storm, drought, cold; no wind in the simulation | `weather.js`, `config.weather` | Storms keep boats ashore; the prevailing wind is `terrain.relief.wind` (an angle) |
| The World map atlas uses the same generator (about 14% coast worlds); a hold's colony map loses `relief` | `src/modes/kingdoms/atlas.js` | Fishing stays off on the World map's holds (`kingdoms.colonyOverrides`) until measured there |
| No drowning, swimming, boat, fish or salt code anywhere | grep | Everything below is new |

### 2.3 The food and water economy

From `config.json` and the code (arithmetic marked *derived*):

- **Need.** An adult eats about 3.9 food and drinks about 5.7 water a year (*derived* from the hunger and thirst
  decay, 0.00175 and 0.0028 a tick, and the relief of one unit, 0.37 and 0.4). Children count 0.4, apprentices 0.7.
  A year is 800 ticks in four seasons of 200; winter multiplies the need by 1.12.
- **Fields.** 28 food a year per field at full fertility and water (`agriculture.harvestPerField`), sowing 36 and
  harvesting 48 worker-ticks: about 0.33 food per worker-tick (*derived*), 0.6 at level 3; fallow brings a field to
  about 0.35 of nominal over the long run. The planner keeps `ceil(1.5 x yearly need / expected yield)` fields: the
  need, not the need net of other sources.
- **Herds.** About 144 food a year from a full 50-animal herd; the planner aims farms at 40% of the need, on top of
  the fields.
- **Hunting** (the closest analogue to fishing): three routes, a lodge each, logistic herds on their ranges, a yearly
  quota of `hunting.intensity` 0.15 (council lever 0.02-0.5) of the herd after the spring growth, 2-3 food a hunt,
  ledger source `lodge`, a death chance of 0.01 a hunt reduced by experience, the `tracking` technique and the
  guild's survey. It brings 0.2-0.4% of the food (E196; `PROPOSALS.md` calls the herds scenery).
- **Preservation.** Fresh food spoils 0.0015 a tick (about 26% a season); provisions 0.0001 (about 7.7% a year, halved
  by `smoking`). A `preserve` task turns 10 food into 9 provisions in 12 ticks at a granary (150 provisions each).
- **Trade.** The merchant and the camps trade food and water only 17% of the time and at three times the price
  (`trade.rareFood`).
- **No meal, cooking or salt** exists: `meal` is eaten and booked but nothing makes it; there is no salt resource.
- **Castes.** Providers (0.45 of the adults) take the farm, herd, hunt and preserve tasks; builders build everything;
  under the levy (food sufficiency below 0.8 or under one month in store) every caste helps at half pace. Experience
  lines: farming, herding, hunting, preserving, building, healing.

Measured:

| Measure | Value | Source |
|---|---|---|
| Food sufficiency (supply / need), mean from tick 4,000 | median 2.14 (p10 1.97, p90 2.30) | E205 set D, 48 games, council (`experiments/runs/2026-12-08_variety/full_on_setd.json`) |
| Drink sufficiency | median 1.07 (1.05-1.10) | same |
| Months of food in store | median 14.2 (11.0-15.9) | same |
| Months of drink in store | median 3.1 (2.6-3.4) | same |
| One coast game (seed 3, 118x38, council, 12,800 ticks, 661 dwarves): food produced | fields 78.6%, farm herds 15.7%, merchant 3.7%, foraging 1.6%, camps 0.5%, lodges 0 | scratch ledger probe, `state.production.totals` |
| Same game: food used | eaten fresh 13,636, eaten as provisions 2,583, fresh spoilage 8,019 (26% of the food produced), preserving 5,252 | same |
| Same game: drink sufficiency | 0.63 at year 10, 0.92 at year 16, 675 water in store; water from water nodes 78%, from water cells (river, lake and sea) 22% | same |
| Idle share of able adults | 0.53-0.63 (the colony's slack, reported only since E197) | `DEVELOPMENT.md` section 2 |

Two conclusions drive the design. Fish must not be a third food source stacked on fields and herds that are already
planned on the whole need: the food planners must share one target. And making the sea undrinkable takes water from
the very resource that binds: on a coast world it must arrive together with the coastal water sources of 5.8.

### 2.4 Hooks the design can use

- `src/simulation/economy/v2_tasks.js`: providers register tasks (walk, work, complete) with an optional `start`
  hook; fishing, weirs, boat trips, curing and salt raking are v2 tasks.
- `src/simulation/modifier_ledger.js`: named factors; a new effect enters as a factor (for example `fishWork`, or a
  `harbour` and `lighthouse` factor on the storm loss risk), never as an inline multiplier.
- `src/simulation/economy/production_ledger.js`: new food source `fishery` (counted as supply like `lodge`), new
  uses (`curing`, fish spoilage), a `salt` line.
- `src/simulation/people/demography.js` (`potentialFoodPerTick`): a fishery capacity term like hunting's
  `min(capacity x intensity x 2, growth x K / 4)`.
- `src/simulation/people/castes.js`: providers fish; a new experience line `fishing` (and `seafaring` for boats).
- `src/simulation/people/knowledge.js`: techniques by line (new: net making, seamanship, salt curing).
- `src/simulation/land/wild_ranges.js` and `src/render/map/wild_herds.js`: the pattern for a pure stock model
  shared by the simulation and a pure map view (fish shoals).
- `src/render/map/day_night.js`: any structure type listed in `display.day_night.lights` becomes a light source
  (`radius` up to 40); a lighthouse halo is free, a sweeping beam needs a presentation pass.
- `src/render/map/water_motion.js`: river flow and lake ripples, colour only, on the presentation clock.
- `src/simulation/random_streams.js`: each new system draws from its own stream.
- Council levers (`ai.levers.definitions`, `src/simulation/council/council_levers.js`): `hunting.intensity` is the
  model for a `fishing.intensity` lever that the council fills by rule; the policy's heads stay unchanged at first.

## 3. Evidence from the real world, and the game's scale

### 3.1 Facts

| Topic | Fact | Source |
|---|---|---|
| Lean fish energy | cod 75-82 kcal per 100 g raw (18 g protein, 0.6 g fat) | patient.info, USDA via happyforks |
| Fat fish energy | herring 158-195 kcal per 100 g raw; eel about 362 | patient.info, happyforks, matvaretabellen |
| Fresh fish spoilage | about 14 hours of good quality and one day edible at 32 °C; temperature is the main factor | Oregon State retail guide; FAO |
| Stockfish | dried outdoors about three months (March to May-June); stable at 23-24% of the fresh weight; producers label two years, real shelf life longer | Nofima |
| Salt herring | 100 kg of fish to 25 kg of salt in a barrel; keeps up to a year | Food Research via ckbk; herripedia |
| Smoked fish | cold-smoked keeps weeks only if cool; heavily smoked, dried fish keeps without cooling (no day counts in the sources) | Global Seafood Alliance; Food Safety |
| River and floodplain yields | large rivers 30-100 kg/ha/yr and floodplains 200-2,000 (tropics); African floodplains' commercial catch 37 +- 23 kg/ha/yr; a Danube arm produced 1,066 kg/ha/yr of which about 204 (19%) harvestable | FAO; Springer |
| Fish weirs | salmon basket weirs and hedge weirs caught 1-2 fish per tide; medieval weirs were V-shaped wattle fences with a basket at each apex | Gloucestershire Archives; Allen 2004 |
| Fish ponds | a medieval Burgundian pond gave about 20,000 kg of carp over two drainings; unfertilised ponds 500-1,100 kg/ha/yr in the 20th century | archaeofauna; FAO |
| Surplus production | the Schaefer model: maximum sustainable yield rK/4 at half the unfished stock, fishing mortality r/2 | FAO; CMSY |
| Sea productivity | North Sea landings 2-4 Mt a year over 750,000 km²: about 2.7-5.3 t/km²/yr (industrial era) | EEA; ICES (*derived*) |
| Inshore fishing | open boats rowed or sailed to nearby grounds each morning and returned several times a day; mackerel craft carried 2-13 men | Heritage Newfoundland; US Fish Commission |
| Herring drift nets | crews of eight or nine with eight nets, laid overnight and hauled by hand; a cran of herring is about 170 kg (to verify) | Wikipedia (Scottish east coast fishery); general knowledge |
| Fishing deaths | 19th-century Gloucester schooners lost more than 1 in 25 men a year (about 40 per 1,000); UK 1992-2006 1.26 per 1,000 a year, 87% drowned | BLS; International Maritime Health |
| Lighthouses | fires on towers; after the fall of Rome only dim monastic beacons until trade revived about 1100; coal lights burned 300 t or more a year; Lowestoft (1609) was built because of wrecks; no source quantifies the wrecks avoided | Britannica; Wikipedia |
| Sea salt (solar) | Guérande: 270-300 paludiers make 8,000-16,000 t of coarse salt a year; 0.1-3 t per crystallising pan (œillet), 1.5-2 t on a good farm; harvest in summer only, marsh upkeep in winter, 3-4 seasonal helpers per salt worker; a drought is a good salt year | Ville de Guérande; Réussir; Le Guérandais; Yahoo News |
| Sea salt (boiled) | brine boiled in lead pans over wood or peat; 6-8 t of fuel per t of salt; solar evaporation seasons of 15-20 weeks | Whatley via citcem; Gittins 2005 |
| Coastal fresh water | Ghyben-Herzberg: about 40 m of fresh water below sea level for every metre of water table above it; a 1 m drawdown thins the lens by about 40 m; pumping raises salt water (upconing), usually for a long time | USGS; Wikipedia |
| Distillation | about 0.65 kWh of heat to evaporate one litre; losses keep real output well below that | solar still literature |
| Solar stills | 3-5 litres per m² a day in good sun (2-5 for simple basins); need glass | Wikipedia; USPTO; Aston |
| Sea ice | first-year ice holds 4-6 ppt of salt at the end of winter; only old multi-year ice drains below about 3 ppt | Journal of Glaciology; Wikipedia |
| Grain yield | a priory's wheat averaged 13 bushels an acre (3.26 times the seed) in 1304-44, about 0.9 t/ha gross | Medieval Crop Yields Database; *derived* |

General knowledge used without a fetched source, to verify before the numbers are fixed: a person needs about
2,300 kcal a day; dry cereal gives about 340 kcal per 100 g; a filleted cod yields about half its weight in flesh,
a herring about 60%; dry firewood gives about 15 MJ (4.2 kWh) per kg; basic domestic water use is about 15-20
litres a person a day; diets with more than about 35-40% of their energy from protein are harmful, so lean fish
cannot be a staple on its own.

### 3.2 The game's scale (derived)

| Game quantity | Real equivalent | Reasoning |
|---|---|---|
| 1 tick | about 11 hours | 800 ticks a year |
| 1 food | about 215,000 kcal: 63 kg of grain, 275 kg of cod flesh (about 550 kg whole), 125 kg of herring flesh (about 205 kg whole), 60 kg of eel, about 400 kg of whole freshwater fish | an adult eats 3.9 food a year at 2,300 kcal a day |
| 1 field cell | 1-3 ha; working scale 2 ha (100 m across by 200 m down, the terminal cell's 1:2 shape) | 28 food = 1.8 t of grain at full yield; medieval wheat 0.6-0.9 t/ha |
| The 118x38 map | about 90 km² (12 by 8 km) | 4,484 cells of 2 ha |
| 1 water | about 1 m³ | 5.7 units a year is about 15 litres a day, basic domestic use |
| Fresh fish's life | 2-4 ticks in cool weather, 1-2 in summer, 6-10 in winter | one to two days, temperature-driven |
| A river cell's water | about 0.3 ha (a 15 m wide river along 200 m) | a cell is far wider than most rivers |
| 1 salt (proposed unit) | about 50 kg: enough to salt 1 food of herring | 25 kg of salt per 100 kg of fish |

The visual day (`display.day_night`: 150 ticks of day, 50 of night) is presentation only: a drawn day lasts a
season. Simulation numbers follow the calendar (a tick is half a day); the map draws boats out and the lighthouse lit
on the visual clock, as it already draws lanterns.

### 3.3 What a map's waters can sustain (derived)

| Water | Area at 118x38 | Sustainable take | Food a year | Share of a 600-dwarf colony's need (about 2,340 a year) |
|---|---|---|---|---|
| Lakes | about 134 cells, 270 ha | 30-50 kg/ha/yr of whole fish, the low end of the temperate and floodplain range | 20-35 | 1-1.5% |
| Rivers (resident fish) | about 130 cells, 40 ha of water | same | 3-5 | 0.2% |
| River runs (salmon and sea trout up in spring and autumn, eels down in autumn), weirs taking a quarter of a run | one run of about 2,000 salmon a river reaching the sea or the map's edge; 43 salmon of 4 kg make 1 food | | 10-15 a river | 0.5-1% |
| Sea on the map | about 380 cells, 7.6 km² | 2-3 t/km²/yr (preindustrial gear, below the industrial North Sea average) | 50-70 | 2-3% |
| Sea beyond the map, within a day's row or sail (5 km out along 4-13 km of shore) | 20-65 km² | same | 170-550 | 7-23% |

The rivers and lakes are a supplement, between hunting (0.2-0.4%) and the herds (16%); the sea can be a real
second source when the boats fish beyond the map. That is how coastal Europe lived: grain first, fish as the second
food and the reserve, with whole regions (Lofoten, Shetland, the herring coasts) living mostly from the sea.

### 3.4 Work per food (derived)

| Work | Food per worker-tick | Notes |
|---|---:|---|
| Fields | 0.33 (0.6 at level 3) | full fertility and water |
| Fishing hut on a lake (nets, lines) | 0.02-0.06 | 20-50 kg of whole fish a day |
| River weir in a run | 0.05-0.09 | 2-4 salmon a day, one worker-tick a day to empty and mend |
| Inshore line boat (crew 3, cod) | 0.05-0.2 | 50-150 cod a good day, many days lost to weather |
| Herring drift boat in the autumn run (crew 8) | 0.4-1.5, plus curing work | a good night 10-30 crans; weeks a year only |

Grain beats fish on calories per hour of work, as it did historically; only the herring glut beats the fields, for a
few weeks a year, and it needs salt and many hands to cure. Labour is not scarce in the game (half the able adults are
idle), so the cost of fishing is the colony's slack, not its safety; the Age end and idle are reported to see it.

## 4. Design principles

1. **Realism first.** Every rate starts from a real value (section 3) scaled to the game; a game rule that has no
   real counterpart is marked as a design choice.
2. **Fish replaces, it does not stack.** Fields, herds and the fishery are planned on one food target: the fields
   are sized on the need minus the expected fishery supply (never below `(1 - maxShare)` of their usual count), so
   the colony's food sufficiency stays where it is (about 2) and fish takes a share of it.
3. **Stocks bound the catch.** Every water body holds a logistic stock; the colony's yearly take is a quota on it (the
   `fishing.intensity` lever, like hunting's), and the demography capacity counts at most `r K / 4`.
4. **Effort bounds the catch.** Huts, weirs, boats and crews set how much can be landed; storms, ice and darkness
   take fishing days away.
5. **Seasons shape it.** Runs, shoals, ice, storms, drying and salt making each have their season (section 7).
6. **Fish must be cured or eaten.** Fresh fish spoils in ticks; gluts need salt, racks, smoke and hands.
7. **Water binds, so the sea's salt comes with fresh sources.** The sea stops being drinkable only together with the
   coastal wells and cisterns.
8. **Every death counts.** Drowning joins the avoidable causes (`AVOIDABLE_CAUSES` in `src/ai/outcome_reward.js`);
   fishing deaths are held to hunting's level or below.
9. **Measured, switched, deterministic.** Each stage behind its own switch, off until measured (the fingerprint
   identical when off), its own random stream, named factors in the modifier ledger, no `Math.random`.
10. **Previews before visuals.** Sea colours, glyphs, boats and the lighthouse's light are rendered as images outside
    the game and chosen with the user before the rendering code.

## 5. The design, system by system

### 5.1 The sea as salt water (stage 0)

Built behind `display.terrain.relief.variety.sea.terrain` (`src/state/sea.js`, off; `DEVELOPMENT.md` open step 13):

- **Terrain `sea`.** After the generator, the coast's sea mask (`relief.seaMask`) and every lake touching it (a
  lagoon) become `sea`; the generator itself is unchanged, so the switch draws the same world, and a world without
  sea is left untouched.
- **Depth.** From the display steps to the shore (1 across, 2 down): 0.5 m a step (`depthPerStep`, a gently
  shelving coast, 1:200) up to 30 m (`maxDepth`); computed from the type grid when needed (`seaDepths`), not stored.
  Lake and river depths come with stage 5 (swimming), where they matter.
- **Salinity.** Sea cells are salt; the rivers and marshes within `estuaryReach` (3) cells of the sea, walking along
  the water from it, are brackish (the tidal reach and the salt marsh), kept as `terrain.brackish`; everything else
  is fresh. Found while building: the generator's rivers reach the sea in only 14 of 62 coast worlds (seeds 1-400
  at 188x58), so most coast colonies meet no estuary; rivers that run to the sea are a separate generator change.
- **Drinking.** Sea and brackish cells are never a water source: gathering's terrain index files brackish cells
  apart, and the water capacity (`potentialWaterPerTick`), the wells' distance rule (`naturalSourceWithin`) and the
  first nodes skip them.
- **Wells.** Never dug on the sea; `minSourceDistance` counts only fresh sources, so wells may stand by the shore
  (where 5.8's lens rule will apply).
- **Canals** start only from fresh water (salt kills crops). Fertile land by the sea stays fertile (the generator's
  moisture still counts the sea, as the sea's humidity is real), but the fresh-water distance of the map layers
  (irrigation, herds, outposts) ignores the sea.
- **Building and roads.** The sea is unbuildable (`display.terrain.unbuildable`), so no building, road or village
  stands on it; the placement lists name it too.
- **Walking.** Sea deeper than `wadeDepth` (1 m) is not walked; the shallow band is waded at `wadeDelay` (2) extra
  ticks a step (a delay applied only with the switch on, so the movement table of other games is unchanged). Lakes
  and rivers keep their walkability until stage 5 (swimming).
- **Look.** For now the lake's glyph `≈` and colour (`terrain_sea`); its own colours (`terrain_sea`,
  `terrain_sea_deep`, `terrain_surf`) and motion (6.3) come from the previews. The lens names the sea with its
  depth and every water cell's salinity; the legend shows the sea with the switch on.

### 5.2 Fish stocks

A pure module (`src/simulation/land/fish_stocks.js`, like `wild_ranges.js`) defines the stocks and their numbers;
the simulation keeps only their books.

- **Water bodies.** Each lake (4-connected component) is a stock; each river from its head to its mouth is a stock
  of resident fish plus its runs; the sea is one stock for the on-map sea plus one for the grounds beyond the map
  (`sea.offshoreReach` 30 cells, about 5 km, out along the shore, fished by sailing boats: section 12, decision 1).
- **Carrying capacity.** `K = area (ha) x kPerHa` by water type: lakes `kPerHa` 300 kg (r 0.5, so MSY 37 kg/ha),
  rivers 200 kg on their water area, the sea 1,000 kg/ha on the shallow shelf (depth under 20 m), less deeper. The
  books are in food units (kg divided by the kg per food of the stock's fish mix: 400 freshwater, 300 sea).
- **Growth.** Logistic once a year in spring (spawning): `N += r x climate x N x (1 - N / K)`; drought years lower
  the rivers' growth (low water), harsh winters kill a share of shallow lakes' fish under the ice (winterkill,
  `lake.winterkill` 0.2 in a harsh winter for lakes under 3 m), the sea is barely touched by the colony's climate
  (r scaled by `0.5 + 0.5 x climate`).
- **Runs.** A river that reaches the sea or leaves the map (towards a sea beyond it) gets a spring and an autumn
  salmon run and an autumn eel run: fish arriving from off the map, `runSize` food each, drawn from the river's own run stock (logistic, so a run fished too hard
  shrinks in later years, as real salmon runs did behind weirs).
- **Shoals.** The sea's pelagic shoals (herring) come inshore in autumn for about 40 ticks; the demersal fish (cod)
  come close in winter and spring. In between the sea stock is fished at a base availability.
- **Quota.** The yearly take of a stock is at most `fishing.intensity` (0.15; council lever 0.02-0.5) of the stock
  after the spring growth, counted per body; a hut or boat stops when its body's quota is used up.
- **Catch per unit of effort.** A task's catch scales with `N / K`, so an overfished body yields less per hour: the
  colony sees it before the stock collapses (the lens and the report show it).

### 5.3 River and lake fishing (stage 1)

- **Fishing hut** (`fishing_hut`): on a land cell next to a lake or river, within `hutReach` (28) of a village, at
  most one per lake (two on lakes over 60 cells) and one per 12 river cells; cost 4 wood, 30 ticks. Two fishers.
  Task `fish`: walk to the hut, fish `fishTicks` (10), catch `catchPerTask` x `N / K` x `fishWork` x season x
  weather (rain helps a little, storms stop it) from the body's quota.
- **Weir** (`weir`): a V-shaped wattle fence across a river cell with a trap at its apex, pointing downstream (needs
  the flow order in the simulation: `down` kept from the generator). Cost 3 wood, 20 ticks; at most one weir per 15
  river cells (real weirs blocked the river and were regulated). It catches passively in the runs (a share of each
  run passing it, the upstream weirs getting what the lower ones let through) and a little in between; a provider
  empties it (`weir` task, 4 ticks) when its trap holds `weirEmptyAt` food. A flood (a storm in spring or autumn)
  may break it (`weir.breakChance`), needing a repair task.
- **Ice fishing.** In winter, lakes and slow rivers that freeze (the climate's winter, the harsh winter more) are
  fished through holes from the ice: `fish` tasks continue at `iceFactor` 0.6, the fishers walking on the ice (5.10).
- **Ledger.** Source `fishery` (with sub-books `hut`, `weir`, `boat`); counted in the supply like `lodge`.

### 5.4 Sea fishing (stage 3)

- **Fishing hamlet.** The first village is rarely near the sea (2.1), so the sea needs a hamlet on the shore: an
  outpost founded for the sea (`outposts` with a `fishing` reason: the best low, flat shore cell with fresh water
  within reach, by the river mouth when there is one) once the colony has `minDwarvesForSea` (120) dwarves and the
  fishery's planned share is not met inland. No founding rule for the coast is planned (section 12, decision 6).
- **Landing and jetty** (`jetty`): a timber jetty from a shore cell into the sea, one cell long (two where the water
  is shallow); cost 8 wood, 60 ticks; up to `boatsPerJetty` (3) boats. Upgrade to a **harbour** (a stone mole, 20
  stone and 6 wood, 120 ticks): shelter in storms (5.6).
- **Boats** (`boat`): built at the jetty by builders (6 wood, 40 ticks), a crew of 3 providers, worn by use
  (`boat.wearPerTrip`, repaired by a `repair` task, lost if not mended). Two kinds, the second with a technique:
  - rowing boat (lines and small nets): day trips to the on-map sea within `rowReach` (12) cells of the jetty;
  - sailing boat (`seamanship` technique): reaches the grounds beyond the map's edge and carries drift nets for the
    herring run.
- **A trip.** Task `sail`: the crew boards at the jetty, the boat moves over sea cells to the chosen ground (the
  ground with the most fish per distance), fishes `tripTicks` (2-4), comes back and lands the catch into the fresh
  fish store. No departure in a storm or when the omen gives a storm for the next ticks; a boat at sea when a storm
  begins runs for the jetty.
- **Storm losses.** A boat out in a storm risks `boat.stormLoss` per tick (design choice: set so that a crew's yearly
  death risk lands near 2-5 per 1,000, between modern UK and the old deep-sea fleets), multiplied by named factors:
  `seafaring` experience (down to 0.5), `harbour` (0.7 when the boat's jetty is a harbour), `lighthouse` (0.6 at
  night and in storms within the light's reach). A lost boat costs its crew's lives (cause `drowning`) unless a
  swimmer reaches the shore (stage 5).
- **Winter.** Fewer fishing days (cold, storms, short days); the cod comes inshore, so a winter trip is the richest
  and the most dangerous, which is where the lighthouse and the harbour pay.

### 5.5 Lighthouse (stage 4)

- **Where.** On a headland or cape within `lighthouseReach` (15) of a jetty: the land cell nearest the sea with the
  most sea in sight (sea cells within radius 8), never on fertile land. One per hamlet.
- **Cost.** 16 stone and 8 wood, 150 ticks; a keeper (any caste) lights it; it burns `fuelPerTick` wood while lit
  (design choice: about 4-6 wood a year, the largest fuel use of any building, as real coal lights burned 300 t a
  year).
- **Effect.** The `lighthouse` factor (0.6) on the storm loss of boats within its reach, and returns after dark in
  winter (`winterDays` longer by a quarter): no source quantifies the wrecks a light avoided, so the size is a design
  choice measured on the deaths it saves.
- **Look.** A light source (`display.day_night.lights.lighthouse`, radius 14, strength 1) and a slow sweeping beam at
  the visual night (6.4).

### 5.6 Curing and the fresh fish store (stage 2)

- **Fresh fish.** Landed fish enters a `freshFish` store (part of the food in the reports, eaten first after meals),
  spoiling `spoilPerTick` by season: summer 0.3, spring and autumn 0.15, winter 0.06 (half-lives of about 2, 4 and 11
  ticks, from the one-to-two days of the sources). Rain does not change it; a cold spell slows it.
- **Curing house** (`curing_house`: racks and a smoke shed, 6 wood and 2 stone, 50 ticks, by a hut or jetty). Task
  `cure`: a batch of 5 fresh fish becomes provisions in three ways:
  - **dry** (stockfish): only in the cold dry months (winter and early spring, cold or clear weather), no salt, loss
    0.05, the provisions marked `dried` spoil at a fifth of the usual rate (they keep more than two years);
  - **smoke**: any season, 0.2 wood per batch, loss 0.1 (0.05 with `smoking`), usual provisions;
  - **salt**: any season, 1 salt per food, loss 0.05, spoil at half the usual rate; the only way to save a summer or
    autumn glut.
  The curing plan raises its work when fresh fish piles up (fresh fish over `cureAbove` ticks of need) and stops
  when granaries are full.
- **Granaries.** Dried fish is light (a quarter of its fresh weight): `granaryCapacity` counts dried fish at
  `driedSpace` 0.5, so a granary holds more of it.
- **Diet**: not now (section 12, decision 5). Fish counts for its calories; a small `diet` factor (for example
  disease mortality x0.95 when fish or meat was at least a tenth of the season's food) stays an idea for later.
- **Share cap.** Lean fish cannot feed a dwarf alone (protein above about 35-40% of the energy is harmful): eating
  stays mixed by rule, and the planner's share (5.9) stays at most `maxShare` 0.35.

### 5.7 Salt (stage 2)

- **Resource `salt`** (1 unit about 50 kg, enough for 1 food of fish), a stockpile resource like wood: not observed by
  the policy at first.
- **Salt pans** (`saltern`): on a flat, low land cell (plain, steppe or marsh) next to the sea, elevation below the
  shore band; cost 4 stone and 2 wood, 80 ticks; a `saltworks` task in late spring, summer and early autumn (the
  15-20 weeks of the sources) only in clear or drought weather (`salt.yieldPerTask`, drought x1.3); rain stops the
  harvest for the weather spell, a storm floods the pans (no salt for the spell, a repair task). Winter is upkeep
  only. Design target from Guérande: about 30-40 units a pan-year, one pan per hamlet usually enough.
- **Boiling** (`salt_boiling`, the same building with a pan and a hearth): any season, `woodPerSalt` 0.3 (6-8 t of
  fuel per t of salt), the fallback when the summer was wet.
- **Uses.** Salting fish (5.6) and the hunters' meat; salted provisions; a trade good with the merchant (a high
  value, low weight good) and later on the World map, where inland holds have none.
- **Inland salt**: none (section 12, decision 3). Salt comes only from the sea; worlds without sea cure fish by
  drying and smoking.

### 5.8 Fresh water on the coast (stage 0, with the sea)

| Method | Real basis | In the game | Verdict |
|---|---|---|---|
| Coastal wells on the fresh-water lens | rain soaks into the ground and floats on the salt water; about 40 m of fresh water below sea level per metre above; over-pumping raises salt water (upconing), usually for a long time | a well within `lens.reach` (10) of the sea draws from a lens per stretch of shore: recharge from rain (rain and storm weather fill it, drought drains it); each well's draw above the recharge raises its `salinity`; above 0.5 the well gives nothing until the lens recovers (slowly: `lens.recoverPerSeason` 0.15); the lens shows in the lens panel | **Yes**: the main coastal source, and a real management choice |
| Rain cisterns | the coast and islands of the Mediterranean, Venice: roofs and paved courts led into stone tanks | a `cistern` structure (6 stone and 2 wood, 60 ticks) beside houses: fills from the roofs around it during rain and storm weather (a house roof about 34 m³, i.e. 34 water, a year at 700 mm of rain), holds `capacity` (15); counted in the water capacity at its yearly mean | **Yes**: cheap, weather-bound, storage-limited |
| Rivers and lakes | fresh unless tidal | gathered as today, except the estuary cells (salinity 0.5) | **Yes** (unchanged) |
| Springs at the foot of dunes and cliffs | the lens's outflow at the shore | a few `water` nodes on the shore where the lens is high (optional) | Maybe, with the lens |
| Distillation (still) | boiling sea water and condensing the steam: about 0.65 kWh a litre, a tonne or more of firewood per m³ with a simple still; on ships since the 16th-18th centuries | a `still` (copper: 4 stone, 2 iron, 60 ticks) turning `woodPerWater` (0.15, design choice) wood into 1 water, run only when drink is below one month in store | **Emergency only**: realistic but costly in wood |
| Salt boiling with a condensing lid | the same physics as the still: the salt pan's steam condensed | the salt boiling house gives `waterPerSalt` water as a by-product | Maybe, a small bonus |
| Solar stills | 3-5 L per m² a day in good sun; glass panes | needs glass, which the game has no way to make | **No** |
| Sea ice | first-year ice 4-6 ppt (too salty to drink); only old multi-year ice is fresh | a temperate sea does not freeze into old ice | **No** |
| Snow melting | fresh, but winter is not the dry season | adds nothing the wells do not give | **No** |

### 5.9 The food plan and the levers (stages 1-3)

- **One food target.** The fishery planner sizes huts, weirs and boats for `fishing.share` of the yearly need (council
  default 0.1 inland, 0.2 on a coast with a hamlet, capped at `maxShare` 0.35 and at the stocks' quota), and the
  agriculture planner subtracts the fishery's expected supply from the need it plans fields for (with the switch off,
  the planner is the current one). Herds keep their 40%.
- **Levers.** `fishing.intensity` (quota, 0.02-0.5) and `fishing.share` (0-0.35) are council-filled lever paths
  (`ai.levers.definitions`, `council_levers.js`), so the policy's heads stay unchanged and the champion keeps playing;
  a learned head for them needs fresh training and is a later decision.
- **Demography.** `potentialFoodPerTick` gains a fishery term per stock: `min(capacity x intensity x 2, r x K / 4)` a
  year, like hunting's.
- **Levy.** Fishing is provider work, released by the levy like farming (`workPlan.levyWorks` gains `fish`).
- **Castes.** Providers fish, cure and rake salt; builders build huts, weirs, jetties, boats, salt pans, cisterns,
  the lighthouse; the keeper is any caste.
- **Experience and techniques.** New lines `fishing` and `seafaring` (pace up to +30%, the latter also lowering the
  storm loss). Techniques: `net_making` (fishing, 400: catch x1.2), `seamanship` (seafaring, 600: sailing boats, the
  grounds beyond the map, herring drift nets), `salt_curing` (preserving, 400: salted provisions spoil at a quarter
  of the usual rate).

### 5.10 Swimming, ice and drowning (stage 5)

The dwarves can swim (the user), as people in fishing communities often could not (many old-time fishermen never
learned), so the rules keep it slow, tiring and risky in cold water:

- **Paths.** Rivers are forded where shallow (1 m: `movementDelay` 1), the great river and lakes are swum
  (`movementDelay` 4, path cost high enough that a dwarf walks round unless the detour is long), the sea is swum only
  in its shallow band.
- **Cold water.** In winter no dwarf swims (cold water kills in minutes); in spring and autumn a crossing carries
  `swim.coldRisk`. Ice: lakes and slow rivers frozen in winter are walked; the first and last ticks of the frozen
  spell carry `ice.thinRisk` per crossing (thin ice), lowered by experience and by keeping to the fishers' paths.
- **Drowning.** A new avoidable cause `drowning` (crossings, thin ice, storm losses), in `AVOIDABLE_CAUSES` and the
  report; the target is fewer drownings and fishing deaths together than the hunt deaths before E196 (1-4 a game).
- **Rescue.** A wrecked boat within `rescueReach` (4) of the shore: each crew member swims ashore with a chance from
  the season and experience; the others drown.

### 5.11 Fish ponds and the salt trade (stage 6, later)

- **Fish ponds** (stew ponds): dug next to a river, stocked with fish, drained every two or three years for a harvest
  (500-1,100 kg/ha/yr unfertilised); an inland source that needs no river run and no sea. A monastery-style
  institution of the temple, perhaps.
- **Trade.** Salt and dried or salted fish as goods with the merchant and on the World map's market (vital for inland
  holds), once fishing is measured on the World map's holds (`kingdoms_eval`, the 8,000-tick confirmation for cost).

## 6. Glyphs, colours and the look of the map

### 6.1 Glyphs

All CP437, none used today by any map symbol, terrain group, ruin, weather particle or panel of the map (checked by
grep on `config.json` and `src/`); `scripts/test/test_map_clarity.js` must still pass (unique in `symbols`, apart
from terrain and gameplay colours).

| Element | Glyph | Alternative | Colour (key) | Why |
|---|---|---|---|---|
| Sea | `≈` (as the lake) | none | `terrain_sea`, deeper offshore `terrain_sea_deep`, foam on the shore row `terrain_surf` | the sea reads by colour, motion and depth, not by a new glyph |
| Fish shoal (view only) | `α` | none | silver on the water's colour (`shoal`) | a fish in profile; a few glyphs per shoal or run, like the wild herds |
| Fishing hut | `¿` | `⌐` | timber (`fishing_hut`) | a hook |
| Weir | `»` or `«` | `>` `<` | wattle (`weir`) | the V points downstream, as real weirs did |
| Jetty | `╥` `╨` `╞` `╡` by the direction of the sea | none | timber (`jetty`), stone grey as a harbour | a pier from the shore |
| Boat | `ü` | `û` (a sailing boat, with `seamanship`) | timber, white sail (`boat`) | a hull with two rowers |
| Lighthouse | `♀` | `ï` | stone white, warm lantern (`lighthouse`) | a tower with its lamp |
| Curing house and racks | `♫` | `♪` | timber (`curing_house`) | fish hanging from a pole |
| Salt pans | `▒` | `÷`-like grids are taken | salt white on the shore's colour (`saltern`) | crystallising pans |
| Cistern | `◙` | none | stone (`cistern`) | a round tank |
| Still | `σ` | none | copper (`still`) | a pot with a spout |
| Coastal well | `°` (the well) | none | the well's colour, teal-grey when brackish | the same building, its state in colour |
| Swimming dwarf | `☻` (the dwarf) | none | the dwarf's colour on the water's background | no new glyph; the lens says "swimming" |

### 6.2 Colours

- The sea gets its own keys in every theme (`forge_default`, `catppuccin_macchiato` and the presets): `terrain_sea`
  (a little deeper and greener than the lake), `terrain_sea_deep` (blended by the depth, `seaDepths`), `terrain_surf` (the
  shore row's foam), winter keys `terrain_sea_winter_*` (the sea does not freeze; the `ice_fantasy` preset keeps
  only a fringe of shore ice in sheltered bays).
- New gameplay keys go into the clarity test's GAMEPLAY list: at least 6 OKLab ΔE from every terrain colour, moving
  water at its brightest and darkest included, readable on the dark background.

### 6.3 Sea motion

- **Swell** towards the shore: the phase from `shoreDistance`, a slow wave (`sea_speed` 0.8, wavelength 9; the shore distance is `shoreSteps` of `src/state/sea.js`), brighter
  crests; storm and rain raise the amplitude (the atmosphere's `ripple` already does it for lakes).
- **Breakers**: the surf row flickers white on the presentation clock (deterministic, colour only, still without a
  clock), stronger in storms.
- **Shoals**: in a run or the herring season, `α` glyphs drift with the shoal, and a few cells flash silver (fish
  jumping); drawn under boats and buildings.

### 6.4 Night

- Lighthouse: a light source (radius 14) and a slow beam, a narrow sector turning once every `beam_seconds` (6) on the
  presentation clock, brightening the sea cells' background it crosses, frozen while paused, nothing without a clock
  or with `day_night` off; no flashing (the beam is soft-edged).
- Huts, jetties, salt pans: small lanterns (radius 2-3); boats at sea carry a dim lantern at night.

### 6.5 Legend, lens and report

- **Legend**: a WATER section (sea, shallow sea, surf, estuary) and a FISHING section (shoal, hut, weir, jetty, boat,
  lighthouse, curing house, salt pans, cistern, still), English and Italian (`locales/*/legend.json`).
- **Lens**: the tile row adds depth, salinity (fresh, brackish, sea), the water body and its fish ("plenty", "fair",
  "scarce", against its carrying capacity) and the catch per hour of the last season; the detail view describes every
  new building (`lens.about.<type>`), a boat (crew, trip, wear), a coastal well (lens and salinity), a cistern (fill).
- **Colony Report**: on the Economy page a fishery row (share of the food, stocks against capacity, the catch per
  hour trend: GOOD from 0.4 of capacity, WATCH below, BAD under 0.15, like the herds' row), a salt row and a coastal
  water row (cisterns, wells turning brackish); drownings among the avoidable deaths.

## 7. The game loop

### 7.1 The year

| Season | Rivers and lakes | Sea | Processing and salt | Water |
|---|---|---|---|---|
| Spring (ticks 0-199) | spawning: the stocks grow; pike and perch in the shallows; the spring salmon run at the weirs | the cod still inshore early in the season; storms ease | stockfish racks full (drying from late winter); salt pans cleaned | the rains fill the cisterns and recharge the lens |
| Summer (200-399) | steady fishing; low water in a drought (rivers' growth down) | the best weather: most fishing days | fresh fish spoils fastest: eat or salt it; salt harvest in dry weather, a drought a good salt year | wells drawn hard; brackish wells appear in droughts |
| Autumn (400-599) | the autumn salmon run up, the eels down on dark rainy nights: the weirs' best weeks; floods may break a weir | the herring shoals come in for about 40 ticks: the glut; storms begin | salting and smoking the glut, salt is the bottleneck; boats mended | rains return |
| Winter (600-799) | ice: fishing through holes, walking on the ice, thin ice at the start and end; winterkill in shallow lakes in a harsh winter | few fishing days, the richest (the cod comes inshore to spawn) and the most dangerous; the lighthouse and the harbour pay | stockfish racks in the cold dry wind; salt boiling if the summer was wet | lens recovers if not drawn |

### 7.2 A tick

1. Season start: the stocks' spring growth, runs and shoals scheduled from the stream of the fishery, lens recharge
   per season.
2. Weather: storms end trips and send boats home; rain fills cisterns and the lens; dry weather lets the salt pans
   work.
3. Planners (every `plan.intervalTicks`): the fishery share against the food target; huts, weirs, jetties, boats,
   salt pans, curing houses, cisterns, a still in an emergency; the fishing hamlet when the share is not met inland.
4. Tasks (v2): `fish`, `weir`, `sail`, `cure`, `saltworks`, `repair`, `keep` (the lighthouse's fuel), each taking
   from the body's quota and scaled by its catch per hour.
5. Landing: the catch into the fresh fish store; spoilage of fresh fish; eating order meal, fresh fish, fresh food,
   provisions.
6. Hazards: boats at sea in a storm, crossings, thin ice; deaths booked as `drowning`.
7. Books: the production ledger (`fishery`, `curing`, `salt`), the stocks' books, the report's samples.

### 7.3 The loop of decisions

```
stocks (K, r, runs, shoals) --> quota (intensity lever) --> effort (huts, weirs, boats, crews)
       ^                                                              |
       |                                                              v
 overfishing lowers catch per hour  <--  catch  -->  fresh fish (spoils in ticks)
                                                          |
                         salt pans (summer, dry) --> salt --> curing (dry / smoke / salt) --> provisions (keep for years)
                                                          |
                     fields planned on need minus fish <--+--> food sufficiency stays about 2
```

The decisions that matter, for the council and later the policy: how hard to fish each body (intensity), how much of
the food to ask of the water (share), when to found the fishing hamlet, whether to build the harbour and the
lighthouse before the winter fishery, how much salt to make before the autumn glut, how hard to draw the coastal
wells.

## 8. Config sketch

Every block off until measured; names and values are proposals to be fixed with the user.

```json
{
  "display": { "terrain": { "relief": { "variety": { "sea": { "terrain": false, "estuaryReach": 3, "depthPerStep": 0.5, "maxDepth": 30, "wadeDepth": 1, "wadeDelay": 2 } } } } },
  "sea": { "enabled": false, "offshoreReach": 30, "lens": { "reach": 10, "recoverPerSeason": 0.15, "brackishAt": 0.5 } },
  "fishing": {
    "enabled": false, "intensity": 0.15, "share": 0.1, "maxShare": 0.35,
    "stocks": { "lake": { "kPerHa": 300, "r": 0.5, "winterkill": 0.2 }, "river": { "kPerHa": 200, "r": 0.5 }, "sea": { "kPerHa": 1000, "r": 0.4 } },
    "kgPerFood": { "fresh_water": 400, "sea": 300 },
    "runs": { "salmon": { "seasons": ["spring", "autumn"], "runSize": 45 }, "eel": { "seasons": ["autumn"], "runSize": 30 } },
    "hut": { "cost": { "wood": 4 }, "buildTicks": 30, "fishers": 2, "fishTicks": 10, "reach": 28 },
    "weir": { "cost": { "wood": 3 }, "buildTicks": 20, "spacing": 15, "runShare": 0.25, "emptyAt": 2, "breakChance": 0.1 },
    "ice": { "factor": 0.6, "thinRisk": 0.001 },
    "boats": { "enabled": false, "crew": 3, "cost": { "wood": 6 }, "buildTicks": 40, "rowReach": 12, "tripTicks": 3, "stormLoss": 0.02, "wearPerTrip": 0.01 },
    "jetty": { "cost": { "wood": 8 }, "buildTicks": 60, "boats": 3, "harbour": { "cost": { "stone": 20, "wood": 6 }, "buildTicks": 120, "factor": 0.7 } },
    "lighthouse": { "enabled": false, "cost": { "stone": 16, "wood": 8 }, "buildTicks": 150, "reach": 15, "fuelPerTick": 0.012, "factor": 0.6 },
    "hamlet": { "minDwarves": 120 }
  },
  "curing": { "enabled": false, "batch": 5, "spoilPerTick": { "spring": 0.15, "summer": 0.3, "autumn": 0.15, "winter": 0.06 },
    "dry": { "loss": 0.05, "spoilFactor": 0.2, "weather": ["cold", "clear"], "seasons": ["winter", "spring"] },
    "smoke": { "loss": 0.1, "wood": 0.2 }, "salt": { "loss": 0.05, "saltPerFood": 1, "spoilFactor": 0.5 } },
  "salt": { "enabled": false, "pan": { "cost": { "stone": 4, "wood": 2 }, "buildTicks": 80, "yieldPerTask": 1, "droughtFactor": 1.3 }, "boiling": { "woodPerSalt": 0.3, "waterPerSalt": 0 } },
  "coastalWater": { "cistern": { "enabled": false, "capacity": 15, "roofYear": 34 }, "still": { "enabled": false, "woodPerWater": 0.15, "belowMonths": 1 } },
  "swimming": { "enabled": false, "delay": { "ford": 1, "swim": 4, "seaShallow": 2 }, "coldRisk": 0.002, "rescueReach": 4 }
}
```

## 9. Code plan

| Area | Files | What |
|---|---|---|
| Terrain | `src/state/relief.js`, `src/state/terrain.js`, `src/state/sea.js` (built, stage 0) | `sea` from the sea mask, depth from the shore steps, brackish cells; later keep `filled` and `down` for lake depths and the flow order |
| Map layers | `src/simulation/map_layers.js` | `flowDown` and the lakes' depth when stage 1 needs them (the sea's depth and salinity live in `src/state/sea.js`) |
| Water | `src/simulation/economy/water_works.js`, `src/simulation/people/demography.js`, `src/simulation/land/canals.js`, `src/simulation/economy/roads.js`, `src/simulation/culture/temple.js`, gathering | fresh water only; wells by the shore; the lens; cisterns; the still |
| Stocks | new `src/simulation/land/fish_stocks.js` | pure: bodies, K, growth, runs, shoals, quota (shared with the map view) |
| Fishing | new `src/simulation/land/fishery.js` | huts, weirs, ice fishing, tasks, books, planner |
| Sea | new `src/simulation/economy/seafaring.js` | the hamlet (via `outposts.js`), jetties, harbour, boats, trips, storms, the lighthouse |
| Curing and salt | `src/simulation/land/preservation.js` (fresh fish, curing), new `src/simulation/economy/salt_works.js` | the fresh fish store, dry, smoke, salt; salt pans and boiling |
| Movement | `src/simulation/people/movement.js` (and path costs) | fords, swimming, the sea's shallow band, ice, cold-water rule |
| People | `castes.js`, `knowledge.js`, `health.js` | provider tasks, `fishing` and `seafaring` lines, techniques, `drowning` |
| AI | `src/ai/outcome_reward.js`, `src/simulation/council/council_levers.js`, `ai.levers.definitions` | `drowning` avoidable; council-filled `fishing.intensity` and `fishing.share`; observation unchanged (a later fresh training if it changes) |
| Ledgers | `production_ledger.js`, `modifier_ledger.js` | `fishery`, `curing`, `salt`; factors `fishWork`, `harbour`, `lighthouse`, `seafaring`, `diet` |
| Render | `src/render/map/water_motion.js` (sea), new `src/render/map/fishery_view.js` (shoals, boats, weirs), `day_night.js` (lighthouse beam), `render/index.js` (`CONFIGURED_GLYPH_TYPES`), legend, lens | as section 6 |
| i18n | `locales/en`, `locales/it`: `legend`, `lens`, `report`, `events`, `hud` | every new string in both |
| Saves | `src/session/game_version.js` | new state (stocks, boats, fresh fish, salt, lens, wells' salinity): game version bump, migration, `SESSION_SHAPE` |
| World map | `kingdoms.colonyOverrides` | every new switch off on the holds until measured there |
| Tests | new `scripts/test/test_fishery_contracts.js`; `test_core_simulation_contracts.js`, `test_map_clarity.js`, `test_legend_panel.js`, `test_lens_contracts.js`, `test_i18n_contracts.js`, `test_save_contracts.js` | stock books and quota, rK/4 bound, replay, saves; sea not drunk, no road over the sea, wells by the shore, lens salinity; glyphs and colours; legend and lens entries; off = fingerprint IDENTICAL |
| Probes | `experiments/solidity_probe.js` (a `fishery` block per game like `hunting`), a permanent `experiments/water_survey.js` from the scratch survey of 2.1 | measurement |

## 10. Measurement plan

Rules are written here as proposals; the real ones are fixed in `DEVELOPMENT.md` before each run.

- **Identity.** Each switch off: `sim_fingerprint` IDENTICAL. Stage 0 on, the worlds without sea should also stay
  identical (the change touches only sea cells): checked on non-coast seeds, a strong test of the change's reach.
- **Reduced test first.** The coast worlds are about 14% of the games, too few in set D for a reduced test: the
  stage 0 and sea stages use a coast set (24 coast worlds from seeds after set D's range, chosen by archetype before
  the run, at the standard and hard sizes, council, to the first Age end), the inland stages set D with `--stride 4`.
- **Stage 0 (sea and coastal water)**, promising when: drink sufficiency on coast worlds at least 1.0 from tick 4,000
  (median) and no game below 0.8 for a year; hungry or thirsty at most 1%; no thirst death; the avoidable rate (all,
  each tier) not up beyond one SE; Ages ended not fewer; no extinction, famine or new 20% drop. Reported: wells
  turned brackish, cisterns, stills, the Age end, population, idle.
- **Stages 1-3 (fishing, curing, salt, sea)**, promising when: fishing between 1% and 4% of the food on inland worlds
  and between 5% and 20% on coast worlds with a hamlet (mean over the first Age, the default levers); food
  sufficiency not up by more than 0.1 (fish replaces fields); at the Age end at least three quarters of the water
  bodies keep at least 30% of their carrying capacity; fishing deaths plus drownings at most 1 a game on average;
  the avoidable rate not up beyond one SE; Ages ended not fewer; artifacts not lower. Reported: fish spoiled, salt
  made, boats lost, the Age end, idle, the second-half population.
- **Complete set** (set D and the fresh set, 48 games each) only for a promising stage; then the champion and the
  council rescored, the preset tiers rechecked when the hard tier moves, the World map left off until its own
  `kingdoms_eval` (8,000-tick confirmation).
- **Time.** A complete set takes about two hours (open step 12 of `DEVELOPMENT.md`), a reduced run less; each
  stage's runs are timed on one game first and announced with an estimate. The coast set is chosen once (seeds
  listed in the run's script).

## 11. Stages and order

| Stage | Content | Value | Cost | Note |
|---|---|---|---|---|
| 0 | the sea as salt water (terrain, depth, salinity, estuary), coastal wells on the lens, cisterns, the still; the sea's look | high (realism, coast worlds' water) | medium | a game change on coast worlds only; previews of the sea first |
| 1 | river and lake fishing: stocks, huts, weirs, ice fishing, fresh fish, the share in the food plan | medium | medium | every world; the fishery's first measured share |
| 2 | curing (dry, smoke, salt) and salt (pans, boiling) | medium | low-medium | makes gluts worth catching; salt as a good |
| 3 | sea fishing: the fishing hamlet, jetties, boats, grounds, the herring run, storms, `drowning` | high on coasts | high | the largest change; previews of boats and jetties |
| 4 | the lighthouse and the harbour | medium | low | measured on the deaths they save |
| 5 | swimming, fords, ice, cold water, rescue | medium (realism) | medium | movement changes touch every world: own reduced test |
| 6 | fish ponds; salt and fish on the World map's market | low-medium | medium | after the Classic stages |

Stage 0 comes first because every later stage needs the sea, and it settles the water balance on coasts before fish
changes the food balance; stages 1 and 2 can be measured together; 3 and 4 likewise.

## 12. Decisions of the user

The open questions of the first version, answered by the user on 2026-12-08 (each answer was the recommended
option). They fix the design above; its numbers stay proposals until measured.

| # | Question | Decision |
|---|---|---|
| 1 | May sea boats fish beyond the map's edge? | Yes: sailing boats (with `seamanship`) fish the grounds beyond the edge within a day's sail (`sea.offshoreReach`); the sea may give 5-25% of the food, always within the food plan's share |
| 2 | Fish as its own stock? | No: a short-lived fresh fish store, and cured fish becomes the existing provisions; no new resource observed by the policy, so the champion keeps playing without retraining |
| 3 | Salt inland? | No: salt only from the sea (pans and boiling); worlds without sea cure fish by drying and smoking only |
| 4 | How freely do the dwarves swim? | Prudently: rivers forded where shallow, lakes and the great river swum slowly, the sea only in its shallow band, nobody swims in winter, ice walked with a thin-ice risk at the start and end of the frost |
| 5 | A health factor for a varied diet? | Not now: fish counts for its calories; the diet factor stays an idea for later |
| 6 | How does the colony reach the sea? | With a fishing hamlet: the first village stays where it is, an outpost is founded on the shore (by a river mouth when there is one) from about 120 dwarves; no founding rule for the coast is planned |
| 7 | May a coast colony be thirstier than an inland one? | Yes, within the safety rules: drink at least the need (median from tick 4,000), no game below 0.8 for a year, no thirst death, the avoidable rate not up beyond one SE (the stage 0 rules of section 10) |

## 13. What was built (2026-12-08)

The stages 0-4 were built in one change on the branch `salt-sea`, every part behind a switch that is off until
measured (with all of them off the simulation fingerprint is IDENTICAL); they were turned on in game 3.6.0 (E212). The numbers are the config's
(`fishing`, `salt`, `coastalWater`); the measurements are in `DEVELOPMENT.md` (open step 13 and the evidence
rows from E206). Where the build differs from the design above, the build is said here.

**Stocks** (`src/simulation/land/fish_stocks.js`): the fish bodies are found once per terrain (cached): lakes,
rivers (8-connected, so a river drawn on the diagonal stays one body, and joined across the marshes it crosses,
`stocks.river.throughMarsh`, E210: the generator's rivers run through marshes that would otherwise cut one river into
many short bodies; the marsh adds no K), the sea and, beyond the map's edge, the
offshore grounds (the sea's cells on the map's border times a reach of 30 cells). Carrying capacity K is the area
(2 ha a lake or sea cell, 0.3 ha a river cell) times 300 kg/ha in lakes and 200 in rivers and the sea, divided by
the kilograms in a food unit (400 fresh-water, 300 sea); sea water beyond the shelf (20 m) counts half. Growth is
logistic (r 0.5 fresh-water, 0.4 sea) once a year in spring; a harsh winter kills 20% of a lake's fish. A river
of at least 15 cells that meets the sea or the map's edge has a run (K 24, r 0.5) passing in spring and autumn,
a quarter of which can be taken. The yearly quota is the intensity (0.15) times the stock after spring growth, so
a fished body settles well above half its K; catches per hour fall with N/K.

**Fishing** (`src/simulation/land/fishery.js`): fishing huts (4 wood, 30 ticks) by a lake or river within 28 steps
of a village, from 30 dwarves and only on a body whose quota is at least 1 food a year, one more on a lake for every
60 cells and on a river for every 12; two fishers per hut, 10-tick trips while the body's quota or a passing run is
open (the huts' task provider was missing until E210: E207-E208 ran without inland fishing). Weirs, ice fishing and the curing house were not built. Fresh fish is eaten first
at up to 0.35 of the food need's pace; whatever the colony will not eat within a tick is cured at landing, by salt
when there is salt in store (1 salt a food, 5% loss, spoils at half the provisions' rate), by drying in clear or
cold weather in winter and spring (5% loss, a fifth of the rate) and otherwise by smoking (0.2 wood a food, 10%
loss); cured fish joins the provisions. Fresh fish left over spoils at 6-30% a tick by season. The fields are
planned on the need minus the fish landed (the three-year mean), never below 65% of the need (`maxShare` 0.35).
Fish counts for its calories only (decision 5); there is no new resource.

**The fishing hamlet, jetties and boats** (`src/simulation/economy/seafaring.js`): a colony of 120 dwarves with no
village within 12 cells of the sea, once it has founded its first farming outpost (`afterOutposts`, E207: a hamlet
founded first took that outpost's place and slowed the colony), asks the outpost planner for a hamlet on the shore (2-5 cells from the water, 15
or more from the other settlements, off fertile land and marsh, nearest fresh water); each village by the sea builds
up to two jetties (8 wood, 60 ticks, on a land cell touching the sea within 10 of the village, deeper water
preferred; `╥` drawn towards the sea), the second once the first has its three boats (6 wood, 40 ticks each). A boat sails with a crew of three: two ticks
out, four fishing, two back on the coastal grounds, or four out to the grounds beyond the map's edge; no boat
leaves in a storm. Each trip risks the boat by the weather (7 in a million in clear weather, 20 in rain or cold, a
third of a percent in a storm that catches it at sea), halved by the crew's seafaring experience; a lost boat
drowns its crew (`drowning`, an avoidable cause). Boats wear out (0.15% a trip) and are rebuilt. The swimming of
stage 5 was not built: the dwarves wade the shallow band only.

**The lighthouse**: one stone tower (16 stone, 8 wood, 150 ticks) by a jetty with two boats or more, burning
0.006 wood a tick; a lit lighthouse cuts the loss risk of the boats within 15 cells to 0.6. The harbour and the
keeper were not built.

**Salt** (`src/simulation/economy/seafaring.js`): up to two salt pans (`▒`, 4 stone and 2 wood, 80 ticks) on flat
land touching the sea (plain, steppe, marsh, pasture, grass or forest: the generator's shores are mostly forest),
raked in spring, summer and autumn in clear or dry weather (8 ticks for 1 salt, 1.3 in a drought) up to 40 salt in
store. No brine boiling.

**Fresh water on the coast** (`src/simulation/economy/coastal_water.js`): a well within 10 cells of the sea draws
on the fresh-water lens: its salinity rises with every unit drawn (0.012, less near the lens's inner edge) and
falls back with rain (0.006 a tick) or slowly in clear weather; at 0.5 it is brackish and nobody draws from it
until it is back under 0.25. Cisterns (`◙`, 6 stone and 2 wood, 60 ticks, up to 12, built when water is under 3
months in store) hold 15 water and fill only in rain and storms (0.16 a tick); the births count them at their wet-weather mean
(`inCapacity`; off, they are a reserve only). The still (`σ`, 4 stone and 2 iron)
turns wood into water (0.15 wood a unit, two hands, batches of 2) when water in store is under one month.

**Map, lens and report**: boats are drawn on their lanes (out and back, leaving the map for the offshore grounds;
crews at sea are on their boat); the lighthouse `♀` keeps its light at night; the lens shows a fished body's stock
(plenty, fair, scarce), the year's catch against the quota, a jetty's boats and losses, a well's salinity, a
cistern's fill and the still's output; the Colony Report's Economy page has a fishing row and a coastal water
row. The Seven Kingdoms' holds keep fishing and coastal water off (`kingdoms.colonyOverrides`).

**Measured** (`DEVELOPMENT.md` E206-E211, council, to the first Age end): safe on coast worlds once the hamlet comes
after the first farming outpost (avoidable rate 0.138 -> 0.110 on 24 coast worlds), a drowning every 10-25 games.
With the inland huts built and the marsh-joined rivers (E210-E211), every world with water fishes: about 430 huts in
48 games, fish 1% of the food (median; up to 8-11% on the coast, more in small and crisis colonies), every fished
stock at 0.37 of its capacity or more; on the complete set the avoidable rate is flat on set D (-0.001, SE 0.008) and
down on the fresh set (-0.007, SE 0.009), one slow late-gauntlet Age past 40,000 ticks. Inland fish is the
realistic supplement of section 3.3, not a staple: the colony's food is already twice its need. Turned on by the
user as measured (E212, game 3.6.0); the World map's holds and atlas keep it off until their own evaluation.

**Fished treasures** (`fishing.treasure`, the user's idea, E213): now and then a haul brings up a treasure: a
fishing hut's haul with a chance of 0.001, a boat's 0.0004 (0.0006 on the grounds beyond the edge), both doubled
within 60 ticks of a storm. Three out of four are crates (4-10 wood, 2-6 stone, 1-3 iron), one in five a chest (3-6
iron and a rare mineral), three in a hundred the ancestors' coffer (2-3 rare minerals and 40 prestige). They go into
the stores, the Event Log and the Colony Report's fishery row: about 3 a game (none in one game of five, up to 15-18).
On the complete set the goods change nothing measurable (against an empty placebo); on by the user's decision.

**Not built**: the curing house as a building, the herring glut as an event, the harbour, rescue (stage 5;
weirs, ice fishing and swimming were built behind switches in section 14), fish ponds and the salt trade (stage 6), the `seamanship` technique (the boats
fish offshore from the start), and council levers for fishing (the defaults are used).

## 14. Salt for the land, ice, swimming and weirs (2026-12-09)

Before trade and money, the user asked for three more steps of realism (2026-12-09): salt for everything that kept
with it, ice and swimming (stage 5, section 5.10) and river weirs (section 5.3). Each part has its own switch, off
until measured; with all of them off the simulation fingerprint is IDENTICAL.

### 14.1 The user's decisions

| # | Question | Decision |
|---|---|---|
| 8 | Livestock need salt, but salt came only from the sea (decision 3): would inland worlds pay for it? | Rock salt in the mines, as at Hallstatt and Wieliczka: every world has some salt, the sea gives more with its pans. Decision 3 changes: salt comes from the sea and from the mines |
| 9 | The weir's glyph | `»` or `«`, pointing downstream as real weirs did |
| 10 | The ice fishing hole's glyph | `º`, a small light ring on the ice, drawn by a hut's lake or river in winter |
| 11 | How a dwarf in the water looks | `☻` as on land, on a water-blue background |

### 14.2 Salt (`salt.rock`, `salt.preserve`, `salt.herds`)

- **One store.** Salt stays one store (`state.seaWorks.salt`, kept for the saves of 3.6.0), now behind
  `src/simulation/economy/salt.js` (`saltStock`, `addSalt`, `takeSalt`), which every producer and consumer uses;
  an inland colony opens the store when it mines its first salt.
- **Rock salt.** A mine at work turns out `salt.rock.perTick` salt (0.08 a working tick, times the mine's level
  bonus) while salt in store is under `salt.target`. The first value, 0.03, left inland herds without salt by the
  Age's end (the reduced test, 14.5: the store empty and the herds' factor at its floor in 19 of 24 games, the herds
  growing faster than the mines' output); at 0.08 a 16,000-tick game keeps the store near its target and the herds
  salted in all but 2 of 312 samples.
  Salt was mined like any ore (Hallstatt from the Bronze Age, Wieliczka from the 13th century); in the game the
  mountain holds it everywhere, a simplification that keeps inland worlds level with the coast.
- **Salted provisions.** The granaries' `preserve` work salts the meat and cheese of a batch when there is salt in
  store: `salt.preserve.perFood` salt a food (0.3: dry-cured meat takes about a tenth of its weight in salt and only
  part of the provisions is meat), the batch losing `salt.preserve.loss` (0.05 instead of 0.1) and keeping at the
  salted fish's rate (half the provisions' spoilage). Salted provisions join the fishery's slow-keeping books, so
  this needs `fishing.enabled`.
- **Livestock.** Cattle need about 25-30 g of salt a day, sheep about 10 g (a lick or salt in the fodder); without it
  they eat less and give less milk. A farm's herd takes `salt.herds.perAnimalYear` (0.2, about 10 kg an animal) from
  the store as it grazes; a herd that found none this tick yields `salt.herds.withoutSalt` (0.8) of its produce,
  the named factor `salt` of the new ledger quantity `herdYield`. Herds take their salt before the curers (the
  herds' tick comes first).

### 14.3 Ice, fords and swimming (`waterCrossing`)

Today a dwarf walks over lakes and rivers as over grass (both are walkable without delay). With the switch on:

- **Fords.** Entering a river cell costs `fordDelay` extra ticks (1): rivers are waded where the path crosses them.
- **Swimming.** Entering a lake cell costs `swimDelay` (4): lakes are swum slowly, so the paths go round a lake
  unless the detour is long (the travel fields and the terrain targets count the same delays). The sea keeps its
  shallow band waded (`wadeDelay`) and its deep water out of reach.
- **Ice.** In `ice.seasons` (winter) lakes and rivers are frozen and walked like land (`ice.delay` 0). The first and
  last `ice.thinTicks` (30) of the frost the ice is thin: each cell of it a dwarf steps onto carries `ice.thinRisk`.
- **Cold water.** Each lake or river cell (not frozen) a dwarf steps into carries `swim.risk[season]` (spring and
  autumn cold water, summer much less), a river cell in a storm (flood) `ford.stormRisk`. The risk is rolled once
  for the cell entered: a dwarf standing still in the shallows (drawing water, waiting out a slow swim) runs none.
  The first version rolled it every tick a dwarf stood in the water and drowned about twelve dwarves a game (the
  reduced test, 14.5): idle dwarves and water carriers stand in lakes for long spells. A dwarf who drowns dies of
  `drowning` (an avoidable cause, as at sea). Draws only in its own stream (`updateWaterCrossing`, after movement).
- **The look.** A dwarf in open water is drawn on a water-blue background (decision 11); frozen water keeps the
  winter ice colours the map already has; by a fishing hut on a frozen lake or river a hole `º` shows the ice
  fishing (presentation only, decision 10).
- **Target.** Fewer drownings from crossings and the sea together than the hunt deaths before E196 (1-4 a game),
  and no rise of the avoidable rate beyond one SE.

### 14.4 Weirs (`fishing.weirs`)

- **The weir.** A V-shaped wattle fence across a river cell with a trap at its apex (3 wood, 20 ticks), kept in
  `state.fishery.weirs` (not a building: it stands in the water). Only on rivers with a salmon and eel run, within
  `hut.reach` of a village, at most one for every `weirs.riverCells` (15) cells of the river and `weirs.spacing`
  cells apart. Its glyph points downstream (`»` or `«`, from the river's fall on the elevation layer).
- **Catch.** While a run passes (spring and autumn) a weir's trap fills with `weirs.runPerTick` of the run, and a
  little between runs (`weirs.catchPerTick` from the river's quota); the weirs and the huts share the run's
  `runs.share`, so a river is never emptied by its weirs (real weirs were regulated for that reason). A `weir` task
  empties a trap holding `weirs.emptyAt` food (4 ticks of one dwarf) and lands the catch: about a tenth of a hut's
  work for the same fish.
- **Floods.** A storm in spring or autumn breaks a weir with `weirs.breakChance` a tick; a broken weir catches
  nothing until a `weir` task mends it (1 wood, 10 ticks).

### 14.5 Measurement

Each part on its own against the game as it is (council, the reduced set first: 24 games of set D to the first Age
end with `solidity_probe.js --seeds`), then the three together on the complete set (set D plus 48 fresh games).
Judged on: avoidable deaths per 100 dwarf-years (the drownings named), the Age's end, food and drink against need,
salt made and used by source, herd yield, the cells forded, swum and walked on the ice, the weirs' catch against the
huts'. Cost: CPU seconds of the fingerprint games with the switches off and on.

**Reduced test (`DEVELOPMENT.md` E216).** The first versions failed: rock salt at 0.03 left the inland herds without
salt by the Age's end, and the crossing risk rolled every tick a dwarf stood in water drowned about twelve dwarves a
game. Fixed (rock salt 0.08, the risk rolled on entering a water cell), each part passed on its own: the avoidable
rate -0.006 (salt), +0.001 (weirs), -0.001 (crossing), about 0.17 drownings a game from the crossings.

**Complete set (`DEVELOPMENT.md` E217).** Together, no extinction, famine or new 20% drop and every Age ended; the
avoidable rate +0.010 on set D (SE 0.010) and -0.002 on the fresh set; 0.23-0.25 more drownings a game. Set D's hard
tier fails the surface-raid rule: +2.25 deaths a game (SE 0.94; the fresh set's hard tier +0.08). On those 24 games
the crossing alone gives +1.63 (SE 0.77) and salt with the weirs +1.17 (SE 0.94). A dwarf is safe from a raid only at
home when it ends, and fords and swims slow the run home: the crossing has a real path to these deaths, salt and the
weirs none. The switches with the three on cost about 16% more CPU time (the travel fields rebuilt with the roads,
for the bridges). All three stay off; next, if the user wants them: salt and the weirs alone on the fresh set, and
the crossing with a safe way home (a bridge where the paths ford most, or shelter in any house) before it is measured
again.

**Bridges, raids of place and game 3.7.0 (`DEVELOPMENT.md` E218-E219).** Bridges on the busiest crossings and the
run home by the quickest way cut the fords and swims by two thirds but not the raid deaths: the old raids killed
everyone off the exact cell of their own house, so the crossing's extra deaths were the raid model's, not the
water's. With raids of place (the beasts hunt the dwarves where they are, the village's alarm bell, shelter in the
nearest house) and guard patrols, everything on keeps set D's Age end unchanged, cuts its raid deaths from 3.4 to 2.0
a game and leaves 0.17 drownings a game. Judged by the colony's efficiency (the user's rule, E219), salt for the land,
the weirs and the water's crossings with bridges are on since game 3.7.0 (off on the World map's holds). The machine
cost is about 17% (the weighted travel times over water, keyed by the bridges' version only).

## 15. Sources

Fetched for this analysis (2026-12-08):

- [FAO: fish yields of floodplain rivers](https://www.fao.org/4/F9051E/F9051E07.htm),
  [FAO: the influence of dams on river fisheries](https://www.fao.org/4/y2785e/y2785e02.htm),
  [Springer: fish production in a Danube floodplain arm](https://link.springer.com/article/10.1007/BF00005217)
- [ckbk: salt herring](https://app.ckbk.com/reference/food00011c04s001e010se002se002/salt-herring),
  [herripedia: salt](https://www.herripedia.com/salt/),
  [Wikipedia: salted fish](https://EN.wikipedia.com/wiki/Salt_fish)
- [Nofima: is old stockfish a new specialty](https://nofima.com/results/is-old-stockfish-a-new-specialty/),
  [Nofima: end-drying of stockfish](https://nofima.com/publication/1578556/),
  [Wikipedia: stockfish](https://Www.wikipedia.org/wiki/Stockfish)
- [BLS: fishing for a living is dangerous work](https://www.bls.gov/iif/additional-publications/archive/fishing-for-a-living-is-dangerous-work.txt),
  [International Maritime Health: fatal accident rates in fishing](https://journals.viamedica.pl/international_maritime_health/article/view/IMH.2014.0011/34424)
- [Gloucestershire Archives: fixed trap fishing on the Severn](https://www.gloucestershire.gov.uk/media/k02ltwvz/6-2a-fishing-on-the-estuary-1-fixed-trap-fishing.pdf),
  [Allen 2004: fishtraps](https://archaeologydataservice.ac.uk/catalogue/adsdata/arch-2776-1/dissemination/pdf/VOL_15_2004/Allen_2004_Fishtraps.pdf)
- [archaeofauna: medieval fish ponds](https://revistas-new.uam.es/archaeofauna/article/download/8412/8783/18193),
  [FAO: pond fish culture](https://www.fao.org/4/61036T/61036T06.htm)
- [Heritage Newfoundland: 19th-century cod fisheries](https://www.heritage.nf.ca/articles/economy/19th-century-cod.php),
  [US Fish Commission (Goode 1884)](https://webarchive.library.unt.edu/eot2008/20090513125706/http:/www.nefsc.noaa.gov/publications/classics/goode1884/5-1-2.pdf),
  [Wikipedia: Scottish east coast fishery](https://en.wikipedia.org/wiki/Scottish_east_coast_fishery)
- [Oregon State: retail seafood temperature control](https://agsci.oregonstate.edu/sites/agscid7/files/snic/retail-seafood-temperature-control.pdf),
  [FAO: quality changes and shelf life of chilled fish](https://www.fao.org/3/v7180e/V7180E07.HTM),
  [Global Seafood Alliance: smoked fish storage](https://www.globalseafood.org/advocate/smoked-fish-part-3/)
- [patient.info: cod, raw](https://patient.info/nutrition/foods/cod-flesh-only-raw),
  [patient.info: herring, raw](https://patient.info/nutrition/foods/herring-flesh-only-raw),
  [matvaretabellen: eel, raw](https://matvaretabellen.no/en/eel-raw)
- [Gittins 2005 (salt)](https://www.Gwern.net/doc/economics/2005-gittins.pdf),
  [Greenwood (Scottish salt, Whatley)](https://www.citcem.org/encontro/pdf/new_01/TEXTO%20-%20Jeremy%20Greenwood.pdf),
  [Wikipedia: open-pan salt making](https://Www.wikipedia.org/wiki/Open_pan_salt_making)
- [FAO: surplus production models](https://www.fao.org/4/X8498E/x8498e0d.htm),
  [CNR: CMSY](https://iris.cnr.it/retrieve/a308adef-5167-45d0-a331-8da575d54f63/prod_359708-doc_147110.pdf)
- [Wikipedia: history of lighthouses](https://en.wikipedia.org/wiki/History_of_lighthouses),
  [Britannica: lighthouse](https://www.britannica.com/technology/lighthouse/Introduction)
- [EEA: the North Sea](https://www.eea.europa.eu/publications/report_2002_0524_154909/regional-seas-around-europe/NorthSea.pdf),
  [ICES: Greater North Sea ecoregion](https://www.ices.dk/advice/ESD/Pages/Greater-North-Sea-Selective-extraction-of-species.aspx)
- [BAHS: medieval crop yields database](https://www.bahs.org.uk/crop-yields-database/the-data/)
- [Ville de Guérande: the salt marshes](https://www.ville-guerande.fr/pratique-vos-demarches/tourisme-et-decouvertes/visiter-les-marais-salants/pdf),
  [Réussir: the Guérande salt works in figures](https://www.reussir.fr/lesmarches/les-salines-de-guerande-en-chiffres),
  [Le Guérandais: salt workers](https://www.leguerandais.fr/en/salt-workers),
  [Yahoo News: salt farmers and the drought](https://ca.news.yahoo.com/unwitting-winners-frances-drought-salt-090156670.html)
- [Wikipedia: solar still](https://Www.wikipedia.org/wiki/Solar_still),
  [Aston: solar stills](https://publications.aston.ac.uk/id/eprint/28467/1/Solar_stills.pdf),
  [USPTO: solar distillation apparatus](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/5628879)
- [USGS: Long Island fresh and salt water](https://www.usgs.gov/centers/ny-water/science/long-island-fresh-and-saltwater-relationsinteractions),
  [Wikipedia: saltwater intrusion](https://en.wikipedia.org/wiki/Saltwater_intrusion)
- [Journal of Glaciology: salinity variations in sea ice](https://resolve.cambridge.org/core/journals/journal-of-glaciology/article/salinity-variations-in-sea-ice/0976B42E5B21CAE25BE26A0DD811513F),
  [Wikipedia: sea ice growth processes](https://en.wikipedia.org/wiki/Sea_ice_growth_processes)

Game evidence: the scratch water survey and ledger probe of this analysis (session scratchpad, not kept), the E205
set D runs (`experiments/runs/2026-12-08_variety/full_on_setd.json`, git-ignored) and the code and config cited in
section 2.
