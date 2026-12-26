# Realism in the Classic colony

Design analysis written on 2026-12-15 on game 4.2.0, after the user asked to push the realism of the single colony
(the Classic game). It looks for the places where the colony stops behaving like a pre-industrial community and
proposes systems that close the gap. Lore, families, Houses and the player's verbs are out of scope (the user,
2026-12-15). This is an analysis with proposals, not a decision. A stage the user adopts becomes an open step in
`DEVELOPMENT.md` and is measured there with the usual protocol: rules fixed before the run, a switch that stays off
until measured, a reduced test first, then the complete set. Glyphs, panels and map looks are shown as previews and
chosen with the user before any rendering code is written.

As in `FISHING.md` and `TRADE.md` (both archived in git, at 19a7d4a and 7383b13), realism is the rule for every
number. A mechanic starts from how pre-industrial communities worked, with the source or the arithmetic given, and
only then is scaled to the game. A rule with no real counterpart is marked as a design choice.

Contents:
1. Summary
2. Evidence from the game
3. Evidence from the real world, and the game's scale
4. Design principles
5. The design, system by system
6. Impacts on the current game
7. The look: map, lens, report
8. Config sketch
9. Code plan
10. Measurement plan
11. Stages and order
12. Open decisions for the user
13. Sources

---

## 1. Summary

- **The colony's year runs backwards.** In three council games (section 2.2), summer is the idlest season, with
  0.70-0.81 of the able adults idle. Winter is the busiest, at 0.46-0.50. A farming community works hardest from
  haymaking to the harvest and rests in winter. In the game the fields need almost no summer work, because summer
  tending is off (`agriculture.tend.workTicks` 0), the herds need no hay, and the grain is food the moment it is
  harvested. A ripe field that nobody harvests rots, but only 0-1.3% of the sown fields ever rot, so the harvest is
  never a race against the weather.
- **Water and waste never meet.** Every game had a latrine one cell from a well. Between a third and nine tenths of
  the latrines stood within three cells of one. The colony drinks 63-83% of its water from wells, yet disease reads
  only crowding, the latrine count and hunger. The most common killer of pre-industrial settlements, faecal
  contamination of drinking water, is absent.
- **Food is one number.** Fields give 70-73% of the food and the farm herds 21-26%. Gathering from the land gives
  2-6%, fish about 1% and hunting 0.4-0.6%. Measured in calories, fishing and hunting look useless. In a real diet
  they mattered for protein and for getting through late winter. Nothing in the game reads the variety of what
  dwarves eat.
- **Cold does nothing.** Winter cold harms only dwarves without a home (`health.coldLoss`), and no adult was
  homeless in any winter sample. Houses need no fuel, dwarves need no clothes, and a harsh winter only raises
  hunger (`weather.states.cold`).
- **Dwarves die only of old age.** Old age caused 97-99% of the deaths in every game. No dwarf dies in infancy, in
  childbirth, in a flood or in a fire. Disasters of place (floods, fires, wolves) do not exist. The only threats of
  place are the raiding beasts.
- **One store feeds every village.** Six to eight villages, the farthest 57-88 cells from the founding one, all
  draw from one global stockpile. Roads carry walkers, never goods.
- **The proposal** has nine stages, each a separate measured change behind its own switch, run by the council's
  rules (no training): water and disease (R1), the farming calendar (R2), diet (R3), daylight and the working day
  (R4), warmth (R5), disasters of place (R6), predators (R7), life and death (R8) and stores of place (R9). R1-R3
  are cheap and build on systems that already exist. R4 and R6 are the most visible. R8 needs a decision on the
  specification first. R9 changes the whole economy and needs a design pass of its own.
- **One lesson from the archive shapes every stage.** Winter fuel was removed because it delayed the Age without
  making the colony safer (open step 1). The survey suggests one reason: it added work in winter, the colony's
  busiest season. Every stage here puts its work where the colony has the most slack (summer, autumn), and gives
  every threat a remedy the council can build. A realism that only costs will fail the efficiency rule, and it
  should.

## 2. Evidence from the game

### 2.1 How the colony lives today

| Area | What the game does | Where |
|---|---|---|
| Needs | hunger and thirst only; meals, raw food, water and beer relieve them | `needs`, `consumption` |
| Health | falls with hunger, thirst and winter cold for the homeless; outbreaks from crowding, the latrine deficit and hunger; spread among housemates; marsh nearby adds risk | `people/health.js`, `health.outbreak`, `health.sanitation` |
| Water | wells dug near the village core, each tapping a water node; rivers and lakes gathered directly; coastal wells turn brackish when overdrawn | `economy/water_works.js`, `economy/coastal_water.js` |
| Farming | fields sown in spring, grown by the weather, harvested in autumn; a ripe field left in winter rots; summer tending exists but is off; fertility, fallow, irrigation | `land/agriculture.js`, `agriculture.tend` |
| Herds | grazing, logistic growth, summer hill pastures, winter losses for herds left up; no fodder | `land/herding.js` |
| Food stores | fresh food and provisions, spoilage, granaries, preserving to a winter reserve, salt | `land/preservation.js`, `economy/salt.js` |
| Seasons and weather | 200 ticks a season; climate years with droughts and harsh winters; weather states with yield and need factors | `seasons`, `land/climate.js`, `weather` |
| Day and night | on the map only (presentation): a day cycle of 280 ticks, lanterns, darker land | `render/map/day_night.js` |
| Cold | a homeless dwarf loses health in winter; nothing else | `health.coldLoss` |
| Deaths | old age between `oldAgeStart` and `maxAge`; starvation; disease; raids, deep raids, hunting, ruins, guild, drowning, trade | `people/population.js`, `people/deaths.js` |
| Births | prosperity from land food capacity and stores; gestation 50 ticks; no risk to mother or child | `people/demography.js`, `population.reproduction` |
| Stores | one global stockpile (257 reads of `state.stockpile` in `src/simulation`) | `economy/resources.js` |
| Tools | one colony-wide tool level | `tools` |

### 2.2 The colony's year (scratch survey)

A read-only survey written for this analysis: a scratch script on `experiments/challenge_probe.js` `runEpisode`
hooks, nothing kept in the repository. Council play of the standard game with the endgame on, seeds 2,800,001,
2,800,002 (set D) and 2,900,001 (the fresh set), game 4.2.0, 12,000 ticks each (about 45 s a game). Every 20 ticks
it counted the able adults busy or idle by season (`life_stages.workforceState`), and at the end it read the
fields' books, deaths by cause, the production ledger's totals and the positions of wells, latrines and villages.

| Measure | 2,800,001 | 2,900,001 | 2,800,002 |
|---|---:|---:|---:|
| Dwarves at tick 12,000 | 696 | 622 | 869 |
| Idle share, spring | 0.65 | 0.42 | 0.50 |
| Idle share, summer | **0.81** | **0.71** | **0.80** |
| Idle share, autumn | 0.51 | 0.40 | 0.61 |
| Idle share, winter | 0.50 | 0.50 | 0.46 |
| Gathering, share of winter work | 0.57 | 0.54 | 0.62 |
| Fields sown / rotted | 668 / 7 | 902 / 12 | 919 / 0 |
| Food: fields, farm herds | 73%, 21% | 70%, 26% | 72%, 21% |
| Food: land, fish, hunting | 4.4%, 1.0%, 0.35% | 2.4%, 1.2%, 0.59% | 5.7%, 0.9%, 0.62% |
| Water: wells, rivers and lakes | 83%, 17% | 73%, 27% | 63%, 36% |
| Wells / latrines | 73 / 10 | 70 / 9 | 62 / 13 |
| Latrines within 3 (5) cells of a well | 6 (9) of 10 | 8 (8) of 9 | 4 (6) of 13 |
| Closest latrine to a well | 1 cell | 1 cell | 1 cell |
| Deaths of old age / all deaths | 132 / 133 | 115 / 118 | 128 / 131 |
| Adults homeless in winter samples | 0% | 0% | 0% |
| Villages; farthest from the first | 6; 88 cells | 6; 57 cells | 8; 83 cells |

Read with care: three games, no pairing, a council colony. The direction is the same in all three.

### 2.3 Hooks the design can use

- **Task framework** (`economy/v2_tasks.js`): new work becomes visible dwarf jobs through a provider added to
  `PROVIDER_ORDER`, such as haymaking, threshing, carting or fire fighting.
- **Modifier ledger** (`simulation/modifier_ledger.js`): named factors on gather yield, need decay, birth chance and
  raid chance, such as `daylight` or `diet`.
- **Production ledger** (`economy/production_ledger.js`): food by source, the basis of a diet score without
  splitting the food resource.
- **Health** (`people/health.js`): per-dwarf health, outbreaks with a seed share and home spread, immunity,
  hospitals. A contaminated well is one more seed of an outbreak.
- **Map layers** (`simulation/map_layers.js`): elevation, water distance, fertility, forest. Floods read elevation
  and the river network; fires read forest density.
- **Climate** (`land/climate.js`): drought and harsh-winter years drawn a year ahead (the elders' omen). Disasters
  can follow them, and the omen gives the council time to answer.
- **Wild herds** (`land/hunting.js`, `land/wild_ranges.js`): routes, ranges and stocks. Predators follow the prey.
- **Deaths** (`people/deaths.js` `recordDeaths`) and the avoidable list (`AVOIDABLE_CAUSES` in
  `src/ai/outcome_reward.js`).
- **Narrative boundaries** (`narrative/secondary_events.js`): floods, fires and outbreaks as structured events in
  the Event Log and the Chronicle, translated in `locales/*/events.json`.
- **Lens and Colony Report**: one row per cause, with a status and a sentence.

### 2.4 What was tried before

| Attempt | Result | Lesson |
|---|---|---|
| Winter fuel (four reduced rounds, open step 1) | idle down by up to 0.25, the Age later, the colony no safer; removed | work added in the busiest season costs the Age; a need must come with a reason the colony is safer for meeting it |
| A gathering floor at the safe months of food and water | a larger colony, more raid deaths, the Age about 830 ticks later; removed | more stores alone do not make a colony safer |
| Upgrade-first houses with apartment households (E152) | idle down 8-9 points, two late famines and three 20% drops in the hard tier; not adopted | long work must be released by the levy |
| Hill forest zonation, variant B (E185) | villages boxed in by forest, more raid deaths; not adopted | terrain realism changes where villages can grow |
| Wild herds on ranges (E195-E196) | turned on by the user's decision without the complete set | realism can be adopted for the game's sake, with the evidence recorded |
| Raids of place, water crossings (E218-E219) | the credibility release; surface-raid deaths fell | a threat of place with a remedy of place (the bell, patrols) works |

### 2.5 What other games taught

- **Farthest Frontier** (Crate Entertainment, 2022): dysentery from contaminated water, diet variety that lowers
  disease, wells and latrines placed with care, house fires, wolves and bears. It is the closest model for R1, R3,
  R6 and R7. The lesson is that every threat comes with a building that answers it (a well away from the outhouse,
  a fire well, a hunter's camp), so the player learns the cause by seeing the remedy work.
- **Banished** (Shining Rock, 2014): firewood and coats from leather and wool, diet variety for health, the
  harvest lost when not gathered before winter. Its lesson is that a single missed harvest is a real crisis.
- **Dwarf Fortress**: miasma from rotting matter, contamination tracked on tiles, and a deep model that costs a lot
  of machine time. Its lesson is to keep each system a few numbers per building or per season, never per tile per
  tick.
- **RimWorld**: food poisoning from the cook's skill and hygiene, light and sleep schedules. Its lesson is that a
  daily rhythm reads well on screen but needs its own time scale (section 3.2).

## 3. Evidence from the real world, and the game's scale

### 3.1 Facts

- **The farming year.** The labours of the months in medieval calendars (for example the *Tres Riches Heures du Duc
  de Berry*, about 1412-1416) show haymaking in June, the grain harvest in July and August, sowing and the vintage in
  autumn, the pig slaughter in late autumn, and threshing, mending and feasting in winter. Manors called extra
  labour services at harvest (boon works), because the harvest needed more hands than any other season.
- **The harvest window.** Ripe grain left in the field loses yield. It shatters (drops its seed), lodges (falls flat
  in wind and rain) and sprouts in the ear in wet weather. Every farming society treated the harvest as a race
  against the weather.
- **Hay and the winter herd.** A herd overwinters on stored fodder. In northern Europe the number of animals kept
  through winter was set by the hay made in summer, and the surplus was slaughtered in late autumn.
- **Water and waste.** John Snow traced the London cholera outbreak of 1854 to the Broad Street pump, a well a few
  metres from a cesspit (*On the Mode of Communication of Cholera*, 1855). Today the Sphere humanitarian standard
  asks for pit latrines at least 30 metres from any groundwater source. Waterborne disease (dysentery, typhoid,
  cholera) was among the main killers in pre-industrial settlements.
- **Wells in a drought.** Shallow wells follow the water table, which falls in a dry year and recovers with rain.
  Deeper wells cost more labour and hold through droughts.
- **Diet.** In pre-industrial Europe grain gave most of the calories (often three quarters or more). Meat, fish,
  dairy and vegetables gave protein, fat and vitamins. Scurvy appears after about one to three months without
  vitamin C, a classic late-winter and long-voyage disease.
- **Daylight.** At 45 degrees north a day lasts about 15.5 hours at midsummer and under 9 hours at midwinter, so
  outdoor work time at midwinter is less than 60% of midsummer's. Pre-industrial work followed daylight, and winter
  work moved indoors.
- **Fire.** Towns of timber and thatch burned often. London required stone party walls after its fires (the
  building assizes of 1189 and 1212), and the Great Fire of 1666 is the best-known case. Bucket chains from wells
  and the demolition of houses to make firebreaks were the remedies.
- **Floods.** Floodplains are the most fertile land and the most exposed. The St. Mary Magdalene flood of 1342
  carried away soil across central Europe. Settlements kept their houses above the flood line and their fields on
  the plain.
- **Wolves.** French parish records show wolf attacks on livestock and people for centuries, most often in hard
  winters, near forests and on shepherds and children alone (Jean-Marc Moriceau, *Histoire du mechant loup*, 2007).
  Dogs, folds at night and the community's hunts were the remedies.
- **Mortality.** In early modern Europe about a fifth to a quarter of children died before their first birthday,
  and about 1-1.5% of births killed the mother (England, parish register studies, Wrigley and Schofield). Adult
  mortality rose with age roughly as Gompertz's law says, doubling about every eight years (Gompertz, 1825).

### 3.2 The game's scale (derived)

| Quantity | In the game | Real equivalent |
|---|---|---|
| A year | 800 ticks | 365 days |
| A tick | 1 | about 11 hours |
| A season | 200 ticks | about 91 days |
| The map's day cycle | 200 ticks since E305, one a season, the dark share following the season (280 before; presentation only) | about 91 days: a convention of the map, not a day |
| Coming of age | 600 ticks | 0.75 years |
| The longest life | 7,600 ticks | 9.5 years |
| A generation (survey of `LIFE_SIM.md` 2.4) | about 2,800 ticks | 3.5 years |

Two consequences follow. A tick is about half a day, so a literal day and night (sleeping at home each night) cannot
be simulated at this scale. Daylight can only enter as a seasonal share of a tick's work (R4). Lives are compressed
about ten times against the year. The user kept that compression (`LIFE_SIM.md` decision 7, childhood kept short),
so R8 scales mortality risks per life stage, never per calendar year. The map has no fixed scale in metres either.
Distances below (a latrine three cells from a well, a fire spreading to the next house) are design choices, marked
as such.

### 3.3 The game's three clocks (analysis, 2026-12-22; the sky built in E305, the rest not)

The user asked for the day and night, ageing and the other times to be read together. The game runs on three clocks
that do not agree with each other. All figures below are derived from `config.json` on that date.

| Clock | What runs on it | One real unit in ticks | Agrees with the season's clock |
|---|---|---|---|
| Work and seasons | seasons, harvests, food and water needs, hunger (60 ticks, 27 days), sickness (100 ticks, 46 days), building (a house 16 ticks, a week; a well 45, three weeks) | a day is 2.2 ticks, a year 800 | yes |
| Lives | coming of age 600, fertile years 1,000-5,000, old age from 5,200, the longest life 7,600; a pregnancy 50, the pause after a birth 300 | a year of life is about 105 ticks, if the longest life is 72 years | no: 7.6 times faster |
| The sky | the map's day and night | a day was 280 ticks, 200 since E305 | no: 128 times slower, 91 since E305 |

**Inside the life clock** the parts agree roughly: old age starts at 49 years, fertility ends at 48, the pause after a
birth is 2.9 years. Two parts do not: a dwarf comes of age at 5.7 years, and a pregnancy lasts half a year (nine
months would be 79 ticks).

**What the life clock does to hardship.** This is the part that matters for `STRUGGLE.md`. A colony that doubles in
about 2,800 ticks does it in 3.5 harvests. On the life clock that is 27 years, close to the 25 of a population with
free land, so the births are right on their own clock. Against the harvests they are not: a famine that takes half
the colony is made good in 3 or 4 harvests, where a real village needed about a generation of them. Losses heal about
seven times too fast, and the mouths grow seven times too fast between one harvest and the next. The first softens
hardship, the second sharpens it.

**What the sky did before E305.** 280 does not divide 800, so nights fell at a different point of the year each time and repeat
only every 7 years. Over those years the 20 nights fall five in each season, all equally long, so a winter night means
nothing. At 25x and above the map stays in daylight already, because a day would pass in 2.2 seconds.

**The choices.**

1. **The sky follows the seasons (presentation only; built and on since E305, `display.day_night.seasonal`).** One day of the map every 200 ticks, one a season,
   its midnight at the turn of the season (71 dark ticks at the start of summer, 129 at the start of winter). The dark part takes the season's real share at 45 degrees north: 8.6 hours of
   24 at midsummer, 12 at the equinoxes, 15.4 at midwinter. Winter then looks like winter. No rule changes, so no
   measurement is needed, only previews. At 1x a day lasts 40 seconds instead of 56.
2. **A real day of about 2 ticks:** not possible on the map. At 1x it would flash more than twice a second.
3. **Longer lives (a change of the game).** Stretching ages, pregnancies and pauses by the same factor and dividing the
   birth and old-age chances by it brings the life clock nearer the harvests'. A factor of 2 makes a colony recover in 7
   harvests instead of 3.5. It also makes an Age later, the colony smaller and the champion's training out of date. It
   touches principle 7 below, which is the user's, so it needs the user's decision and a reduced test. It should come
   after hunger and thirst are settled, or the two effects cannot be told apart.
4. **The two odd parts of the life clock:** a pregnancy of 79 ticks is a small, safe correction. Coming of age stays
   short by the user's earlier decision (`LIFE_SIM.md` decision 7).

R4 (a daylight pace on work, removed in E295) is not proposed again. Choice 1 changes what is seen, not the work.

## 4. Design principles

1. **A cause the player can see, a remedy the colony can build.** Each threat (a fouled well, a lost harvest, a
   fire) shows its cause on the map and in the lens, and has an answer among the colony's structures or work. A
   threat with no remedy is noise.
2. **Work goes where the slack is.** New work falls in summer and autumn, where up to 81% of the able adults stand
   idle, and is released by the levy (open step 2). Winter work is indoor work that replaces gathering.
3. **The council decides.** New decisions are council rules (`src/simulation/council/`), so no training is needed.
   The policy's inputs stay as they are. A new observation, if a rescore asks for one, is grafted (`AGENTS.md`).
4. **A few numbers per building or per season.** No per-tile per-tick model. Every system is timed in the reduced
   test.
5. **Switches, ledger, boundaries.** One config block per stage with an `enabled` switch, off until measured.
   Economic effects through named ledger factors, deaths through `recordDeaths`, events through the narrative
   boundaries.
6. **A cost bound judges** (the user, 2026-12-21, E298; until then the efficiency rule). Section 3 of
   `DEVELOPMENT.md`: a stage that adds a hardship may cost the colony up to 5% (the Age end up to 5% later, the
   second-half population and the population over the common span up to 5% lower, point estimates per set and
   tier), with no catastrophe (extinction, famine, 20% drop, an Age not ended). The efficiency rule held each stage
   to a neutral effect, so the stages added realism without difficulty. Deaths are the diagnosis; a stage inside one
   SE of zero everywhere is neutral and flagged as adding no difficulty.
7. **The time scale stays.** Ages, lives and seasons keep their lengths. Realism comes from what happens inside them.
8. **Out of scope:** lore, families as Houses, aspirations, the player's verbs, sandbox tools.

## 5. The design, system by system

### 5.1 R1, water and disease

**Contamination.** A well is fouled when a latrine, or optionally a graveyard or a farm's fold, stands within
`reach` cells of it (design choice: 3 cells), or upstream of it on the same river within `riverReach` cells. A
fouled well keeps working. It seeds dysentery: each outbreak check adds a seed chance per fouled well in use, scaled
by the share of the colony that drinks from it. The disease uses the existing outbreak model (sick ticks, home
spread, immunity, the hospital), so deaths stay the cause `disease`. River water drawn downstream of a village
carries a smaller seed (design choice: half).

**Siting.** The latrine site search (`health.js` `findSite`) and the well site search (`water_works.js`) both skip
cells within `reach` of the other. This is the remedy, and it is cheap. A colony that siting cannot satisfy (a
crowded core) moves its latrines outward, as real towns moved their cesspits and tanneries downstream.

**The water table.** In a drought year a shallow well yields less (the factor `droughtYield`, applied to its node's
regrowth). A well raised in level (open step 6, "deeper wells") holds its yield. The council raises the wells of
the villages whose water ran short in the last drought. With the omen it raises them a year ahead.

**What the colony learns.** In the first games the council's old siting fouls wells and an outbreak follows. The
siting rule stops new fouling. Fouled wells are reported in the lens and the Colony Report, and the council moves a
latrine (demolish and rebuild) when an outbreak traces back to a well. The measured question is whether the
remedy wins back what the threat costs.

**As built (2026-12-15, `people/water_quality.js`, E289).** Latrines are the only fouling source (decision 2, the
recommendation). Where the sketch was open, the build chose:

- Each dwarf drinks from the source nearest its home: a well, or a fresh river or lake cell within `drinkReach` 12.
- The season's water outbreak has the chance `1 - prod(1 - seedPerFouledWell x share)`. Here `share` is the part of
  the colony drinking from each fouled well, and river water counts at `riverShare` of the seed.
  `seedPerFouledWell` is 0.6, the chance for a fouled well the whole colony drinks from. The sketch's 0.01 per check
  would not be seen against the base chance of 0.06.
- An outbreak is seeded among the drinkers, and counted in `waterOutbreaks`.
- A fouled river is followed downhill on the elevation layer.
- The siting rule has its own switch (`siting`), so the threat can be measured without its remedy. With the rule on:
  - latrines also keep `reach` from rivers;
  - the latrine search widens to `latrineMaxRadius` 20;
  - a moved latrine keeps its level.
- The council deepens shallow wells as `water` tasks (`deepen`: wood 6, stone 8, 40 ticks), once the colony's water
  ran short in a drought, while the year is a drought or the omen is below 0.85. Deepening on the omen alone spent
  the stone of 20-99 wells an Age (E289's first run).
- A deepened well holds its regrowth. A shallow one regrows at `droughtYield` (the factor `drought` of `wellRegen`).
- The siting is learned (`learn`, E291). With siting from the start the threat never fired: no fouled well and no
  water outbreak in 96 games (E290). Now wells and latrines stand where they fall, as in today's game, until an
  outbreak is traced to a well: each well outbreak is traced with `traceChance` 0.5 (river outbreaks are not). From
  then on the council sites wells and latrines apart and moves the latrines that foul a well, one at a time. The
  Event Log tells each water outbreak, the tracing and each latrine moved, in English and Italian.

### 5.2 R2, the farming calendar

Three parts, each its own switch, that bring the work curve back to a farming year:

1. **Summer tending on** (`agriculture.tend.workTicks` above 0, W2 already built): weeding and guarding the crop.
   An untended field yields `untendedYield` (0.7 today). This is the cheapest part: the code exists.
2. **Haymaking**: in summer the farms' meadows are mown as `hay` tasks into a hay store (a herding record, not a
   stockpile resource). In winter each herd eats hay. Animals without hay are slaughtered in late autumn into
   provisions (a real practice) or lose weight and milk (the herd's yield falls). Herds then follow the summer's
   work, and a dry summer, with less hay, shrinks the winter herd.
3. **The harvest window**: a ripe field loses yield for every tick past `windowTicks` after ripening (shattering).
   In rain and storm it loses more (lodging, sprouting). The council moves the levy forward at harvest, so all
   hands go to the fields (manorial boon work). Optionally the harvest goes into sheaves (a share of the harvest
   kept as unthreshed grain) that the colony threshes in winter as indoor work into food. This replaces part of
   the winter gathering with real winter work, and keeps food from being instant at harvest.

Expected: summer idle down from 0.71-0.81, autumn harvest work concentrated, winter gathering partly replaced by
threshing, a few percent of the harvest lost in wet autumns and none in a well-run dry one.

**As built (2026-12-16, `land/farm_calendar.js`, E292).** Parts 1 and 3, without sheaves, behind
`agriculture.calendar` (off), measured with summer tending at 24 ticks:

- The window: a ripe field stands safe for `windowTicks` 60, then the part still uncut loses `lossPerTick` 0.0008 a
  tick, 2.5 times as much in rain and storm, at most 0.8 (the named factor `window` on the harvest). A field being
  reaped loses only on what is left to cut.
- All hands: after the levy step, while fields wait to be reaped or tended, any idle able adult takes that work, at
  `helperPace` (1: at the levy's 0.5 pace the helpers held fields too long and more of them rotted).
- The lens shows a ripe field's window and what it has lost.
- Measured: today's harvest waits a median 83 ticks after ripening and 3.4% of the fields rot unharvested. With the
  calendar 2.9% rot and the window takes 2.6% of the harvest. Summer idle falls only from 0.69 to 0.63 (the target
  asked for 0.15), and the first Age ends about 200 ticks later over 96 games (later beyond one SE in set D's hard
  tier and the fresh set): held, off. The fields alone are too little summer work; haymaking (part 2) is the larger
  part left.

**Haymaking (2026-12-16, `land/herding.js`, E293).** Part 2 behind `herding.hay` (off):

- In summer each farm mows its home meadow (`mow` tasks, up to 4 at once) into its own hay store, up to its herd's
  winter ration and a reserve. The meadow gives its hay in full while the herd is up on the hill pasture and half
  when grazed, less in a dry summer.
- When winter starts the animals the hay cannot feed are slaughtered into provisions, a breeding stock kept. Through
  the winter the herd eats its hay; short of it, it yields less and loses animals.
- With the calendar on, all hands mow too. The lens shows a farm's hay against the winter's ration.
- Measured on 24 games: with the rest of R2 summer idle falls by 0.144 (the target), about 900 animals are
  slaughtered and 50 starve an Age, and the first Age ends about 430 ticks sooner. The population over the span both
  colonies lived is unchanged, but the second-half population is lower beyond one SE because the Age ends earlier:
  not promising by the letter of the rules. Adopted by the user as the evidence stands (2026-12-16): the whole of
  R2 on (tending 24, the calendar, haymaking), off on the World map's holds.

### 5.3 R3, diet

**A variety score, not five resources.** Splitting `food` into grain, meat, fish, dairy and greens would touch every
reader of the stockpile. Instead, at each season's end the production ledger's food by source over the season
gives the shares of four groups: grain (`field`), dairy and meat (`farm`), meat and fish (`lodge`, `fishery`, salted
fish and meat), greens (`terrain` gathering in spring and summer). Provisions eaten in winter carry the group of
the source they came from (a share kept per source in the provisions record).

**Deficiency.** A season whose diet lacks a group below `minShare` (design choice: 5% for the protein group, 2% for
greens outside winter) raises a deficiency level that lowers health a little each tick (like `coldLoss`) and raises
the outbreak mortality (the frail die more). A long late winter on grain alone is the typical case: scurvy in all
but name. Salted fish and meat, dairy from the herds and the spring's first greens end it.

**What it changes.** Hunting, fishing, the herds and salt keep their calorie shares, but now they also protect the
colony's health. The council keeps a protein share in its plans (the herds' share of the food need, the hunting
quota, preserving salted meat before winter). The Colony Report shows the diet as four bars.

**As built (2026-12-17, `people/diet.js`; calibrated and adopted 2026-12-18, E294).** Behind `health.diet`, on since
E294 (off on the World map's holds). The build
differs from the sketch in four places:
- The diet is a running average of what is eaten, not a season-end score.
- The groups come from a split of each source.
- The council forages for greens; it does not plan protein.
- The report has one row, not four bars.

How it works:
- **The stores' mixes.** The fresh food store and the provisions each keep how much of each group (grain, milk and
  meat from the herds, game and fish, greens) they hold. The stockpile is not split.
- **What comes in.** Every tick the production ledger's books say what came in by source, and `sources` splits each
  source among the groups:
  - `farm` and `herding` (the herds' provisions, the slaughter too) are milk and meat;
  - `lodge`, `fishery` and `curing` are game and fish;
  - `terrain`, the land's food, is 0.7 greens and 0.3 game, because foraging also brings small game, eggs and fish
    from the shallows;
  - whatever `sources` does not name is grain.
- **Seasons and preserving.** The land's greens count as greens only in spring, summer and autumn (`greensSeasons`),
  as grain otherwise. Preserving carries the fresh store's mix into the provisions.
- **The founding stores.** They carry `foundingMix` (0.15 milk and meat). Without it every new colony was short of
  protein for its first two years, before its herds.
- **What is eaten.** Eating takes from each store at its mix. Both mixes are rescaled to their stocks every tick, so
  spoilage and other uses take every group alike. The eaten amounts by group are averaged over `windowTicks` 200 (a
  season): these are the diet's shares.
- **The needs.** Two needs: protein (milk, meat, game and fish at least 5%, all year) and greens (at least 2%, outside
  winter).
- **Deficiency.** A need below its bound raises its level to 1 over `onsetTicks` 130, and the level falls over
  `recoverTicks` 60 once the diet is varied again. A deficiency costs `healthLoss` 0.01 a health step at level 1 and
  stops recovery, so the deficient grow frail. It multiplies outbreak mortality by up to `mortalityFactor` 1.5.
- **The council's answer.** While the greens run within `forage.margin` (50%) of their bound, the council sends
  `forage.maxShare` 20% of the idle hands foraging, even when nothing else is short.
- **Foraging ahead (the calibration of 2026-12-18).** In autumn the council also forages while the greens the next
  season would eat from the stores fall below `forage.ahead.storeShare` 0.03. The winter eats the fresh store first,
  then the provisions, for a season of the colony's food need (`storedGreensShare`). This stands for roots, cabbages
  and nuts kept through the winter, the cellars and the sauerkraut of real farming communities.
- **The Event Log** tells each deficiency and its end ("Scurvy", "Want of meat"), in English and Italian.
- **The Colony Report** shows a Diet row on the Economy page: the four shares and a status.
- **The probe** (`solidity_probe.js`, `realism.diet`) reports the mean protein and greens shares and the share of
  seasons, winters and springs with a deficiency.
- **Contracts:** `test_realism_diet_contracts.js`.

Checks so far:
- With the switch off the fingerprint is IDENTICAL to the reference (HEAD efe2bbb with the fix below).
- The import check finds no cycle.
- The diet contracts, the config contracts and the R1/R2 realism suites pass.

A fix found on the way, outside the diet's switch, so it changes today's game a little: the slaughter's meat (R2
haymaking) was booked twice in the ledger's provisions, once by the herding flow and once explicitly. That
inflated the food supply that births read. It is now booked once (`herding.js` `slaughterUnfed`). The references
below were played with the fix.

What today's game eats (reference, 24 games): fields give a median 72% of the food produced, the herds 26% (at least
12%), the land 0.7%, fish 1%, hunting 0.1%. Protein is never short. The diet bites through greens.

Reduced test (2026-12-17, set D's 24 odd seeds, to the first Age end, paired with the reference on the same seeds):

| Measure | All 24 games | Standard | Hard |
|---|---|---|---|
| Age end | −583 (SE 188, z −3.1), sooner | −586 (SE 258) | −581 (SE 283) |
| Second-half population | −8.0 (SE 9.1) | −14.8 (SE 13.7), just beyond one SE | −1.3 (SE 12.4) |
| Population over the common span | +13.2 (z 2.3) | +10.3 | +16.1 |

- No extinction, famine or 20% drop. Ages ended 23 of 24 in both arms.
- Summer idle falls by 0.019.
- Disease deaths are +0.38 a game (SE 0.30).
- Protein averages 32% of what is eaten and is never short.
- Greens average 9% (the land's food rises from 0.7% to 6.5% of the food produced). 16% of the seasons have a
  greens deficiency at some sample, about half the springs: the average falls through the greenless winter and
  recovers only once spring foraging has run a while.
- Promising by the efficiency rule, but the spring scurvy misses the stage's target (at most one season in ten).

**The spring scurvy and its calibration (2026-12-18).** A one-game trace showed the cause. Through the winter the
land gives no greens and the stores hold almost none, so the greens eaten fall to 1-2% by the end of winter. The
need counts again in spring, while the season-long average still carries the winter, so the deficiency starts and
lasts until spring foraging has run a while. When the council happened to forage in late autumn (the greens near
their bound), the next winter stayed above 2% and the spring had no scurvy. The remedy is therefore winter stores
of greens: foraging ahead (above).

The rules were fixed before the runs (`experiments/runs/2026-12-18_r3/rules.md`): the springs with a greens
deficiency at most 0.10, and no veto of `DEVELOPMENT.md` section 3 per tier. The runs:
- reference f2f223f with the diet off, and the variants from a frozen worktree of f2f223f with the calibration;
- set D's 24 odd seeds, council, to the first Age end;
- 16 minutes per arm with 6 workers (Node 26);
- judged by `experiments/runs/2026-12-18_r3/judge.js` (rewritten: the runs of 2026-12-15 to 2026-12-17 and the
  earlier `judge.js` were lost from disk).

| Arm, against the diet off | Springs with scurvy | Age end | Second-half population | Common span | Verdict |
|---|---|---|---|---|---|
| The first build (no foraging ahead) | 0.50 | −559 (SE 182) | −8.0 (SE 9.1); standard −14.8 (SE 13.7) | +13.2 (SE 5.8) | standard's second half beyond one SE |
| `storeShare` 0.04 | 0.023 | −258 (SE 203) | −19.5 (SE 10.2); both tiers beyond one SE | −11.0 (SE 7.5); hard −21.8 (SE 11.7) | held |
| `storeShare` 0.03 | 0.027 | −352 (SE 182); standard −187, hard −518 | −2.2 (SE 11.3); standard −8.1, hard +3.7 | +8.9 (SE 8.2) | no veto failed |

- The first build replays the reduced test of 2026-12-17 closely (it reported −583 and +13.2).
- No extinction, famine or 20% drop in any arm; 23 Ages of 24 ended in every arm.
- At 0.04 the foraging took about 10 points of the autumn's idle hands. Against the first build it cost population
  over the common span (−24.4, SE 10.5; hard −37.9, SE 19.0) and the hard tier's Age end (+506, SE 200).
- At 0.03 the target is met and no veto fails. Disease deaths are +0.17 a game (SE 0.39). The seasons short of
  greens are 1.4%.
- 0.03 was chosen after seeing these seeds, so the reduced test favours it. The complete set (set D's even seeds
  and the 48 fresh games, neither played with the calibration) is the honest check.

**The complete set at 0.03 (E294, 2026-12-18).** The reference and R3 on set D's 24 even seeds and on the 48 fresh
games, about an hour with 6 workers an arm (27 minutes for set D, 36 for the fresh set; `complete.sh`, `judge_complete.txt`):

| Set | Age end | Second-half population | Common span | Springs with scurvy | Verdict |
|---|---|---|---|---|---|
| Set D, even seeds | +107 (SE 173) | +6.9 (SE 9.1) | +2.1 | 0.020 | no veto failed |
| Fresh set | −266 (SE 205); standard −381 (SE 167) | −4.1 (SE 6.8); standard −11.1 (SE 10.1) | −0.2 | 0.033 | standard's second half beyond one SE |
| Both sets, 96 games | −195 (SE 121); standard −245 (SE 108), hard −144 (SE 217) | −0.9 (SE 4.9); standard −8.2 (SE 6.5), hard +6.4 | +2.6 (SE 3.5) | 0.028 | standard's second half beyond one SE |

- No extinction or famine. Ages ended 94 -> 95, one 20% drop fewer. The hard tier is still slower than the standard.
- Protein is 33% of what is eaten and never short; greens 8.8%, short in 1.4% of the seasons.
- Disease deaths −0.19 a game (SE 0.16), the avoidable rate unchanged.
- **Verdict by the letter: held.** The standard tier's second-half population is lower at 1.10 SE in the fresh set and
  1.26 SE over both sets. Its Age ends sooner (z −2.3) and its population over the span both colonies lived is not
  lower (+3.1, SE 4.2), so the second half falls in younger years of the colony, as in E293.
- **Adopted by the user as the evidence stands (2026-12-18, "Adotta R3").** `health.diet.enabled` is on, and off on
  the World map's holds (`kingdoms.colonyOverrides`). The diet's record moved into the health record
  (`state.health.diet`), so the saved session's shape and the game version are unchanged; two seeded games played
  identically before and after the move.

### 5.4 R4, daylight and the working day

**A seasonal factor on outdoor work.** Daylight hours by season from the world's latitude (a design value per
world, from `world_profile.js`, default 45 degrees north): 1.0 at midsummer and about 0.6 at midwinter, eased
across the seasons. It enters the modifier ledger as the factor `daylight` on the gather ticks of
outdoor work (gathering, fields, building, logging, herding). Mines, the brewery, the workshop, threshing (R2) and
the Underrealm are indoor work and do not read it. A climate drawn per game (open step 10) can move the latitude.

**Why it is realistic and cheap.** It is one factor per season. It makes winter the season of indoor work, as in the
calendars. It also puts a real cost on building in winter, so the council's plan should move construction to the
long days.

**The map's day.** The map's day cycle stays a presentation convention (280 ticks, 1.4 seasons; section 3.3). A
decision for the user: whether the map's nights should get longer in winter and shorter in summer (presentation
only), so the window shows what the factor does.

**The user's choices (2026-12-18).** The factor keeps the year's mean at 1 (the day's hours over the year's mean
day, not over midsummer's), so the year's outdoor work stays the same and only moves towards the long days. One
latitude for every world (45 degrees); a latitude per world can come later. On gathering the day's length replaces
the season's `gatherTicks` modifier, so winter is not counted twice. The map's seasonal nights wait for previews after
the rule is measured.

**As built (2026-12-18, `src/simulation/daylight.js`, removed the same day).** Behind `seasons.daylight` (off).
- The hours of daylight at the latitude on the tick's day of the year (the year starts at the spring equinox; the
  sun's declination a sine of the year), over the year's mean day: x1.29 at midsummer, x0.72 at midwinter, x1.18 in
  spring and summer on average and x0.82 in autumn and winter.
- Read by gathering (the gather ticks, in place of the season's), building and raising structures (the work done each
  tick), the v2 tasks (fields, herds, hunting, fishing, canals, wells, latrines, ...) and the logging camps' wood.
  Indoor work never reads it: `indoorJobs` (the workshop, the tools, the armory, the mines, the brewery) and
  `indoorTasks` (curing in the granary). Nothing in the Underrealm reads it.
- The modifier ledger records it once a tick (quantity `workPace`, key `outdoor`); the Colony Report shows the day's
  hours and the outdoor pace (the Daylight row).
- The solidity probe counts the dwarves at construction work at each sample, and reports the share done in each
  season (`realism.building`).

**Reduced test (2026-12-18, set D's 24 odd seeds, rules fixed before the run, `experiments/runs/2026-12-18_r4`).**
Reference a825359 (R1-R3 on) against the same code with daylight on:

| | Reference | Daylight |
|---|---|---|
| Construction work in spring and summer (share of the dwarves at it) | 0.503 | 0.516 |
| Idle share: spring, summer, autumn, winter | 0.455, 0.545, 0.423, 0.507 | 0.459, 0.563, 0.402, 0.487 |
| Age end, paired (SE) | | +5 (178) |
| Second-half population, paired (SE) | | -11.6 (13.4) |
| Common span, paired (SE) | | -14.0 (12.6) |
| Avoidable rate per 100 dwarf-years, paired (SE) | | +0.015 (0.008) |

No extinction, famine or new 20% drop in either; Ages ended 23 and 23. No veto failed in either tier and the target
holds (more construction in the long days), so the test is promising by its rules. The effect is small: summer, the
idlest season, gets idler (the long days finish the work sooner) and autumn and winter busier; the colony is a little
smaller over the span both lived and loses a few more dwarves to raids and the ruins, all within about one SE.

**Tweak 1, the building season (2026-12-18, the user's choice).** On one game (seed 2800001) the builders stood idle
0.55 of the summer against 0.21 of the winter: the council's safety check (the year's food supply at least 1.05 of
the need) failed in 76% of the summer samples with about nine months of food in store, so upgrades, comforts and
brewing stopped in the long days. `seasons.daylight.buildingSeason` lets spring and summer count as safe while the
food in store lasts 6 months and the supply is at least 0.85 of the need (on that game: safe in 85% of summer
samples, builders idle 0.38). Reduced test against the same reference:

| | Reference | Daylight | Daylight + building season |
|---|---|---|---|
| Construction work in spring and summer | 0.503 | 0.516 | 0.479 |
| Idle share in summer | 0.545 | 0.563 | 0.561 |
| Age end, paired (SE) | | +5 (178) | -247 (152) |
| Second-half population, paired (SE) | | -11.6 (13.4) | -23.5 (10.2) |
| Common span, standard / hard (SE) | | -5.8 (10.5) / -22.1 (23.2) | +3.6 (6.4) / -27.5 (11.7) |

**Held**: the second-half population is lower beyond one SE in both tiers, the hard tier's common span too, and the
target missed (less construction in the long days, summer as idle as before). The surplus work it frees ends the Age
sooner with a smaller colony; the summer's idle hands are mostly providers, whom it does not reach.

**Complete set of R4 base (E295, 2026-12-18; set D's even seeds and 48 fresh games added, 96 games; seed 2800001
replayed identically).**

| | Set D, even | Fresh | All 96 | Standard | Hard |
|---|---|---|---|---|---|
| Age end, paired (SE) | +494 (196) | +221 (222) | +235 (129) | +233 (137) | +237 (222) |
| Second-half population (SE) | +11.3 (12.8) | -10.9 (6.9) | -5.5 (5.8) | +1.8 (9.0) | -12.8 (7.1) |
| Common span (SE) | -10.9 (8.0) | -12.0 (4.1) | -12.2 (4.2) | -7.9 (4.7) | -16.5 (6.9) |
| Ages ended | 24 -> 24 | 48 -> 47 | 95 -> 94 | 47 -> 47 | 48 -> 47 |

No extinction, famine or new 20% drop; the avoidable rate +0.007 (SE 0.006). Construction in spring and summer 0.517
-> 0.520, summer idle 0.526 -> 0.545, winter idle 0.510 -> 0.493. **Held**: the Age ends later beyond one SE in both
tiers, the hard tier's second half is lower and one of its Ages does not end. Unlike R2 and R3, R4 costs in both
directions: the short days slow the winter's building and gathering, and the long days' extra pace mostly turns
into idle summer hands, since the council's plan does not follow the season.

**Removed (2026-12-18, the user: "Rimuovi R4").** The code was never committed: `src/simulation/daylight.js`,
`seasons.daylight`, its contracts, the Colony Report's Daylight row and the probe's construction counter are gone,
and the game is a825359's. What is described above under "As built" is the record of the experiment. A later
attempt would need the council's plan to follow the season (the summer's idle hands are mostly providers), not a
pace factor alone.

### 5.5 R5, warmth

Lower priority, because winter fuel failed once (section 2.4). It returns only with a reason the colony is safer for
meeting it:

- **Clothing from wool and hides.** Herds give wool (a herding yield), hunting gives hides, and the workshop makes
  clothing as indoor winter work. A dwarf without warm clothing loses health in cold weather (the existing
  `coldLoss`, now also read outdoors) and is more likely to fall sick. Clothing wears out over a year or two (design
  choice). Surplus clothing is an export good for the Merchants' towns (`trade_export.js`).
- **Fuel only where it is cold.** House fuel in winter only on cold worlds and above the altitude belts' montane
  line (`render/map/altitude_belts.js` reads the same elevation), scaled by the harsh-winter years. It is not a
  universal need.

Judged first on its own reduced test. If it fails like winter fuel did, it stays out.

### 5.6 R6, disasters of place

**Floods.** In spring (snowmelt) and in very wet years (climate index high, storms), river cells overflow onto the
floodplain: the cells within `plainReach` of a river and less than `riseHeight` above it on the elevation layer. A
flood lowers the year's yield of fields under it (silt raises their fertility the next year, as on the Nile), damages
buildings (repair work) and can drown dwarves caught on the plain (the existing `drowning` cause). Remedies: houses
sited above the flood line (a siting rule for houses and granaries), dykes along the busiest stretch as a task
(design choice), the alarm bell.

**Fires.** A house fire starts with a small chance per house per winter tick, raised by the house's level (more
hearths), wood construction and a drought year. It spreads to neighbouring houses within `spread` cells (design
choice: 1) unless dwarves fight it. The fire is fought as a task by the nearest able adults, with water from the
nearest well (a bucket chain: the distance to the well sets the speed). A burnt house loses its level and its
residents need beds. Forest fires in drought years burn the forest layer (it regrows, `ecology.js`), threaten
logging camps and can drive the wild herds. Remedies: a well near the houses (R1's siting keeps wells near houses
and away from latrines, which fits), stone upgrades (a house of level 4 or more counts as stone, design choice),
firebreaks between village blocks (the field districts' lanes already leave some).

**Deaths.** Floods use `drowning`; fires add the avoidable cause `fire`. Both are rare by design (calibrated to well
below one death a game for a well-run colony) and appear in the Event Log and the Chronicle.

**As built (2026-12-21, `land/flood_plain.js`, `land/floods.js`, `economy/fires.js`, `economy/building_damage.js`).**
Floods and fires each behind their own switch (`disasters.floods`, `disasters.fires`, both on since E298, off on the World map's holds), with the mending of
what they damage shared (`disasters.mend`).

- **The plain.** The land within 3 steps of a river and less than 0.04 above the river beside it on the elevation
  layer (lakes do not flood). On the 190x60 worlds it holds 300-1,000 cells; the fields often stand on it, the houses
  seldom (a scratch survey of five council games: 1-21 houses of 100-140 within 3 cells of a river).
- **The flood.** One roll at each spring's start: 0.3, doubled in a wet year (climate index 1.1 or more), none in a
  drought year. Its depth is drawn in [0.4, 1] and covers the plain's cells whose rise is below depth x 0.04; it
  stands 24 ticks. Under it: the crops yield 0.7 that year (the harvest's named factor `flood`) and their sowing waits
  for the water to go, their soil gains 0.1 of fertility (silt, up to 1.1), a house is soaked and sleeps no one until
  the builders mend it (20 ticks, 4 wood), the provisions of the granaries under water lose 0.15 by their share of the
  granaries, a dwarf caught on the flooded ground drowns with 0.004 and one stepping onto it with 0.00005 a cell
  (`drowning`). A first calibration (0.02 and 0.001) drowned 0-6 dwarves a game, almost all wading. The first flood
  teaches the council the flood line: from then on a house goes above it while the village's shape has a site there.
- **The fire.** A tick is half a day, so a fire is decided within its tick. In winter each house below level 4 (wood)
  catches fire with 0.00002 a tick, +25% a level above the first, three times in a drought year. The able adults
  within 8 cells run a bucket chain from the nearest well or fresh water: the fire is put out with 0.85 x min(1, hands
  / 4) x 1 / (1 + (steps to water - 1) / 6). A house not saved burns down, sleeps no one and is rebuilt at level 1 (30
  ticks, 6 wood and 2 stone); each resident dies with 0.01 (`fire`, added to the avoidable causes, decision 11 as
  recommended); the wooden houses within one cell catch with 0.3, at most 6 a fire. Stone houses (level 4 and above)
  never burn. Forest fires are not built.
- **Where the player sees it.** The Event Log ("Flood: ...", "Fire: ...", the drownings), the Colony Report's Floods
  and fires row (Economy page), the lens (a soaked or burnt building, a flooded field, the plain and the flood on a
  tile, a house's walls of wood or stone) and the map (`display.disasters_view`, the looks the user chose from
  previews on 2026-12-21, A, G, D and H): the flooded ground in shallow water with every glyph kept, a crop the flood
  covered on silt until its harvest, a burnt house in embers (its colour only, the background kept) and a soaked one
  in water blue until mended, a house with stone walls in stone grey.
- **Scratch games (190x60, 15,000 ticks, both on).** 3-7 floods and 8-240 fields covered a game, no house soaked,
  7-15 fires with 6-22 houses burnt and
  rebuilt, 0-1 fire deaths; with the first drowning risks, 0-6 flood drownings.
- **Reduced test (E296, each switch alone on the 24 odd games of set D).** Floods: 7.9 an Age, 225 fields covered,
  3.1 houses soaked, 0.46 drownings a game (0.08 without); the Age end +70 (SE 134), later in the hard tier (+272, SE
  189). Fires: 17 an Age, 14 houses burnt, 0.25 deaths a game; the Age end +127 (SE 90), later in the hard tier
  (+253, SE 123), the hard tier's colony smaller over the common span (-27, SE 18). Both held by the letter. The fires'
  remedy is out of reach in practice: at the Age end 0.2 houses a game stand at level 4 or above.
- **Retuned (E297).** The first house burnt down teaches the council stone walls (`learn`; every house built and every
  burnt one rebuilt with them, 2 stone more a house; stone walls never burn), the fire chance halved to 0.00001, a
  flooded crop's yield 0.85, drowning 0.002 caught and 0.00002 wading. Floods: drownings 0.17 a game, the Age end -9
  (SE 177), the colony unchanged: promising. Fires: 5.3 an Age, 3.9 houses burnt, 0.08 deaths a game, stone walls
  learned in 21 games of 24; the Age end +156 (SE 124, two hard games carrying most of it), the second half +7.3 (SE
  6.1): held by the letter, the colony no smaller.

### 5.7 R7, predators

Wolves live where the wild herds range (`wild_ranges.js`), in packs whose number follows the prey. In a harsh winter
or when the herds are hunted down, packs come to the farms. They take animals from herds left out at night, and very
rarely attack a lone dwarf far from the villages (cause: a new avoidable cause `predator`, or the user may keep them
to livestock only, decision 7). Remedies: a fold at each farm (a cheap upgrade), shepherds' dogs (a herd level), the
guards' patrols (`conflict/patrols.js`, extended to the farms in winter), and a hunt of the pack as a guild-style
party when it keeps returning. The surface raids' beasts stay as they are: predators are the land's own pressure,
the raids are the enemy's.

This builds on open step 12's stage 3 (the wild herds against the farm herds) and should come after it.

### 5.8 R8, life and death

Needs decision 8 before any code, because it touches specification S2.

- **A mortality curve.** Adult deaths follow a Gompertz-Makeham curve over the life stages instead of a flat
  window between `oldAgeStart` and `maxAge`. A few adults die of natural causes in their prime, most die old. The
  median life stays where it is (calibrated to today's median age at death, 6,610-6,740 ticks).
- **Birth and infancy.** A small risk at each birth for mother and child, lowered by a hospital (`health.hospital`)
  and by the mother's health. A child's risk falls with its age stage and rises with the colony's hunger, disease
  and diet (R3). Calibration is a design choice. The real values (a fifth to a quarter of infants, 1-1.5% of
  mothers) would make deaths the colony's main event and swamp the measured game, so they would be scaled down a
  lot.
- **Orphans and widows.** A child whose parents died is taken in by a household (needs parent links in the saved
  dwarf record, a game version and a migration, `LIFE_SIM.md` 2.3). A widowed adult may pair again. No story layer
  is built on top.
- **Migration.** Newcomers arrive when the colony is prosperous and short of hands (a few adults at the spring or
  autumn fair, `trade.townEvents`). Some families leave after a famine or a disaster. It joins the colony to the
  towns beyond the map's edge.

**The specification question.** Are infant and childbirth deaths natural (like old age) or avoidable? If avoidable,
they enter `AVOIDABLE_CAUSES` and the reward. They would then dominate the avoidable rate, and the S2 bound (at most
1.0 per 100 dwarf-years) would need to be read again. If natural, the colony is not judged for them, but a hospital
and a good diet still lower them, which the efficiency rule rewards through the population.

### 5.9 R9, stores of place

The most realistic change and the largest. Each village keeps its own store (its granaries, its woodpile, its well
water). A dwarf eats and drinks from the store of the village they live in. Goods move between villages by carts on
the roads (a `cart` task with a load and a travel time) when the council's transfer rule sees one village short and
another in surplus. A remote outpost then depends on its road, and a road cut by a flood (R6) or held by brigands
(the Merchants' stage 4) leaves a village hungry while another is full. The production ledger, the work plan, the
levy, trade and the Colony Report all read the global stockpile today (257 reads in `src/simulation`), so R9 needs
its own design document, a migration path (one store as the special case of one village) and probably a refactor
with an identical fingerprint before any game change. It is listed here so the other stages do not close the door
on it.

## 6. Impacts on the current game

| Area | What changes | Risk | Answer |
|---|---|---|---|
| Labour | summer and autumn work (tending, hay, harvest window), winter threshing and clothing | the Age later if work is added where hands are short | work in the slack seasons, released by the levy; idle by season reported |
| Food | harvest losses in wet autumns, slaughter of unfed animals, threshing delay | less food, famine in a bad year | the levy at harvest, provisions reserve unchanged, food sufficiency watched |
| Health | dysentery (R1), deficiency (R3), cold (R5) | more disease deaths, a higher avoidable rate | each threat has a remedy; deaths reported as the diagnosis |
| Avoidable deaths | new causes `fire`, `predator` (R6, R7); R8 maybe infant and maternal | the reward and S2 move | causes added to `AVOIDABLE_CAUSES` only by the user's decision; the reward unchanged until a measured step |
| Building | siting rules (latrines, wells, houses above floods), fire repairs, dykes, folds | villages with less room, slower growth | rules fall back to the old site when nothing else is in reach (as the 25-cell searches do) |
| Council | rules for siting, the levy at harvest, wells raised before droughts, protein in the plan, fire fighting | the council's tuning disturbed | each rule fixed before the run, measured with its stage |
| AI policy | the game it plays changes; its inputs do not | the champion may play worse | champion and council rescored after an adopted stage; a graft if a rescore asks for a new input |
| Saves | new state (hay store, diet record, fire damage, parent links) | old saves | game version bump, migration, `SESSION_SHAPE` pinned; switches on in loaded colonies only by a migration |
| World map | none | holds diverge from Classic | every switch off in `kingdoms.colonyOverrides` |
| Performance | per-season passes (diet, contamination), rare events (fires, floods) | small | timed in the reduced test (ticks per second within 2%); R9 timed separately |
| Interface | lens rows, report rows, Event Log, legend, map marks | layout at 80x24, translations | tested at 80x24, 120x40 and 180x56 in English and Italian |

## 7. The look: map, lens, report

Previews first; these are proposals.

- **Map**: a fouled well tinted (lens tint, not a new glyph), haystacks by the farms in summer and autumn, sheaves on
  harvested fields until threshed, flood water drawn over the plain during a flood, a burnt house as rubble until
  rebuilt, wolf tracks near a farm after an attack. Every glyph checked by `test_map_clarity.js`.
- **Lens**: on a well, "fouled by the latrine 2 cells west" or "holds in a drought (level 2)"; on a field, "ripe for 6
  ticks, losing yield in the rain"; on a house, "stone, safe from fire"; a new tint for water safety (wells and
  latrines, the reach drawn).
- **Colony Report**: Economy page rows for the harvest (lost share, sheaves left), hay (months for the herds); People
  page rows for the diet (four bars), water safety (fouled wells, dysentery cases), warmth; a disasters row (floods,
  fires, attacks this year). Each with a status and one sentence.
- **Event Log and Chronicle**: outbreaks traced to a well, a harvest saved or lost, a fire fought, a flood, a pack
  driven off.

## 8. Config sketch

Values are first guesses, every switch off.

```json
{
  "health": {
    "waterQuality": { "enabled": false, "reach": 3, "riverReach": 12, "riverShare": 0.5, "seedPerFouledWell": 0.6,
      "sources": ["latrine"], "drinkReach": 12, "siting": true, "latrineMaxRadius": 20, "relocate": true,
      "droughtYield": 0.6, "deepWellLevel": 2, "deepen": { "enabled": true, "cost": { "wood": 6, "stone": 8 },
      "ticks": 40, "omenBelow": 0.85 } },
    "diet": { "enabled": false, "sources": { "farm": { "herd": 1 }, "herding": { "herd": 1 }, "lodge": { "wild": 1 },
      "fishery": { "wild": 1 }, "curing": { "wild": 1 }, "terrain": { "greens": 0.7, "wild": 0.3 } },
      "foundingMix": { "herd": 0.15 }, "greensSeasons": ["spring", "summer", "autumn"],
      "needs": { "protein": { "groups": ["herd", "wild"], "minShare": 0.05 }, "greens": { "groups": ["greens"],
      "minShare": 0.02, "seasons": ["spring", "summer", "autumn"] } }, "windowTicks": 200, "onsetTicks": 130,
      "recoverTicks": 60, "healthLoss": 0.01, "mortalityFactor": 1.5, "forage": { "margin": 0.5, "maxShare": 0.2,
      "ahead": { "seasons": ["autumn"], "storeShare": 0.03 } } },
    "warmth": { "enabled": false, "clothingYears": 1.5, "coldOutdoors": true, "fuel": { "enabled": false,
      "minBelt": "montane", "woodPerHouseLevel": 0.002 } }
  },
  "agriculture": {
    "calendar": { "enabled": false, "windowTicks": 40, "lossPerTick": 0.004, "wetFactor": 2.5,
      "sheaves": { "enabled": false, "share": 0.5, "threshTicks": 10 }, "levyAtHarvest": true }
  },
  "herding": { "hay": { "enabled": false, "perAnimal": 1, "mowTicks": 12, "slaughterUnfed": true } },
  "seasons": { "daylight": { "enabled": false, "latitude": 45, "indoorJobs": ["craft", "upgrade_tools", "armory", "mine", "brewery"], "indoorTasks": ["preserve"] } },
  "disasters": {
    "enabled": false,
    "floods": { "enabled": false, "plainReach": 3, "riseHeight": 0.04, "springChance": 0.15, "fertilityGain": 0.1 },
    "fires": { "enabled": false, "chancePerHouseTick": 0.00002, "stoneLevel": 4, "spread": 1, "droughtFactor": 3 }
  },
  "wildlife": { "predators": { "enabled": false, "packPerPrey": 0.02, "harshWinterFactor": 3, "attackDwarves": false } },
  "population": {
    "mortality": { "enabled": false, "gompertzSlope": 0.0009, "makeham": 0.00001 },
    "birthRisk": { "enabled": false, "mother": 0.001, "infant": 0.01, "hospitalFactor": 0.5 },
    "migration": { "enabled": false, "inPerFair": 2, "outAfterFamine": 0.02 }
  }
}
```

## 9. Code plan

| Stage | New modules | Changed modules | Contracts |
|---|---|---|---|
| R1 | `people/water_quality.js` (pure: fouled wells, siting test, drought yield) | `people/health.js` (seed), `economy/water_works.js` (siting, drought yield), the council (raise wells before a drought) | `test_realism_water_contracts.js`: off identical, fouling by reach and river, siting never inside reach, outbreak seeded, drought yield, lens and report in English and Italian |
| R2 | `land/farm_calendar.js` (window losses, sheaves), a `hay` provider in `land/herding.js`, a `thresh` provider | `land/agriculture.js`, `land/herding.js`, `economy/work_plan.js` (levy at harvest), `economy/v2_tasks.js` `PROVIDER_ORDER` | window losses by weather, hay books, slaughter, threshing, levy release, replay |
| R3 | `people/diet.js` (seasonal shares, deficiency) | `land/preservation.js` (provisions' source shares), `people/health.js` | shares from the ledger, deficiency only below the bounds, no `Math.random` |
| R4 | none (a ledger factor) | `simulation/season.js` or `modifier_ledger.js`, the job pace | factor per season, indoor jobs exempt, off identical |
| R5 | `people/warmth.js` | `people/health.js`, `land/herding.js` (wool), the workshop | clothing books, cold outdoors, fuel only on cold land |
| R6 | `land/floods.js`, `economy/fires.js` | `people/water_crossing.js` (flood drowning), `land/ecology.js` (forest fires), structures (damage, repair) | floodplain from the layers, fire spread and fighting, deaths booked once, replay |
| R7 | `land/predators.js` | `land/herding.js`, `conflict/patrols.js` | packs follow prey, attacks in harsh winters, folds and patrols reduce them |
| R8 | none | `people/population.js` (deaths, births, parent links), `people/demography.js`, `session/game_version.js` | curve keeps the median life, birth risk, orphans placed, migration bounded |
| R9 | own design document | most of `economy/` | refactor first with an identical fingerprint |

Every new module imports lower layers only, deaths go through `recordDeaths`, and each switch off keeps the
simulation fingerprint IDENTICAL. Every new string goes into `locales/en` and `locales/it`.

## 10. Measurement plan

Rules are proposals here; the real ones are fixed in `DEVELOPMENT.md` before each run.

- **Identity.** Each switch off: `sim_fingerprint` IDENTICAL.
- **Probe counters first (no game change).** `experiments/solidity_probe.js` gains a realism block: idle share by
  season, the fields' rotted share, fouled wells and latrines within reach, dysentery outbreaks, the diet's group
  shares by season, fires and floods, predator attacks. Today's game is measured with it before any stage, as the
  reference rows.
- **Reduced test first**: set D every 4th game (12 games), council, to the first Age end, both arms on one frozen
  copy, paired per game. Promising when the stage's own target moves the right way, its cost stays inside the bound
  of principle 6 (the Age end at most 5% later, the second-half population and the common span at most 5% lower) and
  no veto fails (no extinction, famine or new 20% drop; Ages ended not fewer). Targets:
  - R1: fouled wells at the Age end down to near zero after siting; disease deaths reported.
  - R2: summer idle share down by at least 0.15; rotted or lost harvest between 1% and 5% over the Age; hungry or
    thirsty at most 1%.
  - R3: deficiency seasons rare in a well-run colony (at most one in ten winters) and the protein share above the
    bound in the median game.
  - R4: construction moved towards summer (the share of build work in winter down); the Age end not later beyond
    one SE.
  - R6: fire and flood deaths together under 0.5 a game on average; buildings lost reported.
  - R7: livestock lost reported; dwarves attacked at most 0.2 a game if attacks are on.
- **Complete set** (set D and the fresh set, 48 games each) only for a promising stage, then the champion and the
  council rescored and the preset tiers rechecked.
- **Time.** Each stage's runs are timed on one game first and announced with an estimate.

## 11. Stages and order

| Order | Stage | Value | Cost | Note |
|---|---|---|---|---|
| 0 | probe counters | knowledge | low | no game change; built and measured (E288) |
| 1 | R1 water and disease | high (cause and remedy the player sees) | low | builds on health and wells; built behind its switch, reduced test E289, complete set E290 (neutral, held by a fresh hard-tier veto; the threat never fires with the siting on), learned siting E291 (the threat bites; neutral over both sets, held per set; adopted by the user, on by default) |
| 2 | R2 farming calendar | high (fixes the inverted year) | medium | tending first (code exists), then the harvest window, then hay and sheaves; tending and the harvest window built behind their switch, held (E292: summer idle down 0.06, the Age end later); haymaking built (E293: with the rest of R2 summer idle down 0.144, the Age end sooner); adopted by the user, on |
| 3 | R3 diet | medium-high (gives fishing and hunting a purpose) | low-medium | built behind its switch (2026-12-17); spring scurvy calibrated by foraging ahead in autumn (`storeShare` 0.03, springs with scurvy 0.50 -> 0.03); complete set E294: the Age end 195 ticks sooner and the common span unchanged, the standard tier's second half beyond one SE; adopted by the user as the evidence stands, on |
| 4 | R4 daylight | medium | low | built behind its switch (2026-12-18); a building season tried and removed; complete set E295 held (the Age end +235, SE 129, later in both tiers; a smaller colony over the common span; one Age fewer); removed at the user's decision |
| 5 | R6 disasters | high to watch | medium | floods and fires apart; built behind their switches (2026-12-21); reduced test E296: each held (the hard tier's Age end later beyond one SE: floods +272, fires +253), fire and flood deaths about 0.6 a game; retuned (E297: stone walls learned, half the fires, milder floods): floods promising, fires held by the letter (Age end +156, 1.26 SE), deaths 0.25 a game; complete set for the floods (E298, 96 games): neutral (Age end -75, SE 98; common span +1.5, SE 3.6; 0.30 drownings a game), realism without difficulty; the fires' complete set stopped; the cost bound of principle 6 adopted; both switches on at the user's decision (E298, off on the World map's holds); how to make the disasters bite next |
| 6 | R7 predators | medium | medium | after open step 12, stage 3 |
| 7 | R5 warmth | medium | medium | only with a safety reason; may stay out |
| 8 | R8 life and death | high for realism | medium | decision 8 first |
| 9 | R9 stores of place | very high | very high | its own design document |

## 12. Open decisions for the user

| # | Question | Options | Recommended |
|---|---|---|---|
| 1 | The order of the stages | as section 11; another | as section 11, R1 first |
| 2 | What fouls a well | latrines only; plus graveyards and folds | latrines first, the others later (taken: latrines only, 2026-12-15) |
| 3 | The farming calendar's parts | tending only; plus the harvest window; plus hay and sheaves | all three, each with its own switch and test |
| 4 | Diet | a variety score from the ledger; food split into kinds | the score |
| 5 | Daylight | seasons only; a latitude per world; also longer winter nights on the map | a latitude per world, the map's nights to preview |
| 6 | Warmth | clothing only; clothing and fuel on cold land; nothing | clothing first, fuel only if it passes |
| 7 | Predators | livestock only; also lone dwarves | livestock first |
| 8 | Infant and childbirth deaths | none; natural; avoidable (S2 read again) | natural, scaled down, lowered by the hospital and diet |
| 9 | Migration | none; newcomers at fairs and leavers after famines | yes, bounded |
| 10 | Stores of place | a design document now; later; never | later, after R1-R4 |
| 11 | Death causes added to the avoidable list (`fire`, `predator`) | yes; no | yes, with the reward unchanged until measured |

## 13. Sources

- John Snow, *On the Mode of Communication of Cholera*, 2nd ed. (London, 1855): the Broad Street pump.
- Sphere Association, *The Sphere Handbook: Humanitarian Charter and Minimum Standards in Humanitarian Response*
  (Geneva, 2018), water supply, sanitation and hygiene: latrines and groundwater sources.
- E.A. Wrigley and R.S. Schofield, *The Population History of England 1541-1871* (Cambridge, 1981), and E.A.
  Wrigley et al., *English Population History from Family Reconstitution 1580-1837* (Cambridge, 1997): infant and
  maternal mortality.
- Benjamin Gompertz, "On the nature of the function expressive of the law of human mortality", *Philosophical
  Transactions of the Royal Society* 115 (1825).
- Jean-Marc Moriceau, *Histoire du mechant loup: 3000 attaques sur l'homme en France, XVe-XXe siecle* (Paris, 2007).
- The *Tres Riches Heures du Duc de Berry* (about 1412-1416), the labours of the months.
- Kenneth J. Carpenter, *The History of Scurvy and Vitamin C* (Cambridge, 1986).
- Games: Farthest Frontier (Crate Entertainment, 2022), Banished (Shining Rock Software, 2014), Dwarf Fortress (Bay
  12 Games), RimWorld (Ludeon Studios).
- The game's own evidence: the scratch survey of section 2.2 (three council games, seeds 2,800,001, 2,800,002 and
  2,900,001, 12,000 ticks, game 4.2.0); `DEVELOPMENT.md` sections 2 and 5 (open steps 1, 2, 6, 10, 12, 17);
  `LIFE_SIM.md` 2.4-2.5 for lives and the pace of a life (archived: `git show 7383b13:LIFE_SIM.md`).
