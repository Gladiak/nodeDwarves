# Proposals: a more stimulating game

Design proposals, written on 2026-12-07 after the idle, raid and hunting studies (E197-E199). These are ideas, not
decisions. A proposal the user adopts becomes an open step in `DEVELOPMENT.md` and is measured there with the usual
protocol: rules fixed before the run, a reduced test first, then the complete set.

## 1. Where the game stands

The colony is safe and rich. Over the 96 reference games (E199, council, to the first Age end):

- no extinction, famine or 20% drop; nobody hungry or thirsty; every Age ends within 40,000 ticks with all ten
  artifacts;
- 0.14-0.15 avoidable deaths per 100 dwarf-years, against a ceiling of 1.0;
- the colony makes 1.1-2.2 times the food it needs, with months of it in store;
- half of the able adults are idle (0.50-0.65). That idle time is the colony's slack: work that takes it away
  delays the Age without making the colony safer (E197).

The game is well measured and stable, but it rarely puts the colony under pressure. Most of the danger comes from
raids, and several systems weigh little in the outcome:

- **Surface raids.** A raid kills one dwarf whenever a beast outlives the towers, whatever the guards do (E198).
  Defense is capped at 0.82, so guards and the colony's choices barely matter.
- **Deep raids.** Guard mitigation reaches its cap at 13 guards, and the deep floors carry 22-37. A raid's toll
  depends on depth and on the ward charges, not on how the crew is led.
- **Hunting.** It brings 0.1-0.3% of the food (E196). The wild herds are scenery.
- **Towers.** They clear 77% of the raids on the standard map but only 28-41% on the hard scenarios' larger map.

On a "stimulating" game: the colony should face real decisions, and good play (the champion) should beat
mediocre play (the council) by a wider margin than it does today. Two measures for every proposal below:

- **tension:** the share of games in which the colony falls under 1 month of food or water, or loses 10% of its
  dwarves in a year, at least once, and recovers;
- **skill gap:** the champion's gain over the council (rpp, second-half population, avoidable rate). A system that
  rewards good choices widens it.

Safety rules stay as they are (no extinction in standard, avoidable rate under 1.0). The aim is a colony that
must earn its safety.

## 2. Threats that answer the colony's play

### 2.1 Surface raids decided where the beasts are (high value, medium cost)

Today a raid's toll is one formula over everyone outside at its end. Instead:

- beasts move towards the nearest exposed dwarves, granaries and herds, not at random;
- a beast that reaches a dwarf attacks; a guard within reach fights it (win chance from experience and armory
  gear), and a beast that loses dies;
- the toll is drawn from the encounters, with no minimum of one;
- loot is taken from the stores a beast actually reaches.

Effect: guards, towers, walls and where the houses stand start to matter, and the death rate follows how well the
colony is defended. Measure: surface-raid deaths per tier, the skill gap, the share of raids with no death.

### 2.2 Raids drawn by wealth (high value, low cost)

Make raid chance and strength grow with the colony's visible wealth (stores per dwarf, iron, beer), through a named
factor in the modifier ledger. A rich, idle colony attracts raiders. Its slack then has a use: guards, towers and
wards, or a smaller store kept on purpose. Measure: tension, the avoidable rate, the champion's lever choices.

### 2.3 Deep floors that must be held (medium value, medium cost)

- spend ward charges by the raid's strength (open step 3);
- replace the flat guard cap with diminishing returns: each guard adds a little less, the twentieth still counts;
- raise raid frequency with the noise a floor makes (miners at work), not with its crew size alone;
- Explorers' Guild stage 4: parties that clear a floor and keep it quiet for a while.

Measure: deep-raid deaths by depth, the depth reached at the Age end, the skill gap.

## 3. An economy with pressure

### 3.1 Rare, severe crises (high value, low cost)

The climate already draws droughts and harsh winters. Add one or two severe events per Age, drawn from the game's
seed and announced a season ahead by the elders' omen: a two-year drought, a blight on one crop, a plague, a flood
in the lowlands. The colony's slack and stores become what saves it. Measure: tension, recovery time, famines (still
none in standard), the Age end.

### 3.2 A scarce strategic resource (medium value, medium cost)

Iron and the rare minerals today come in time for everything. Make one of them scarce enough that the colony must
choose between armory gear, tool upgrades and deeper floors. Choices become visible in the lever heads, and a good
policy can win by choosing well. Measure: the skill gap, the Age end, deaths by cause.

### 3.3 Upkeep that grows with size (medium value, low cost)

Large colonies pay more per dwarf: roads and canals wear faster, disease spreads more easily in crowded villages,
water sources run low. Growth stays possible but asks for care (latrines, wells, outposts). Measure: tension, the
avoidable rate, the population curve.

### 3.4 Hunting that matters in lean years (low value, low cost)

Hides for winter clothing (cold protection) and meat that keeps when the harvest fails. Hunting becomes the
colony's insurance against droughts, worth a lodge and a few risks. Measure: hunting's share of food in lean years,
cold deaths, hunting deaths.

## 4. Decisions that matter

### 4.1 Council dilemmas (high value, medium cost)

A few times per Age the council faces a choice with a cost either way: take in refugees (more hands, more mouths),
pay a raider camp's tribute or fight it, send a party to the ruins now or keep the guards home, open a new floor
or seal it. The policy gets a new action head; the council answers with rules. Measure: the skill gap first; a
dilemma whose answer does not change outcomes is cut.

### 4.2 Ambitions per Age (medium value, low cost)

Optional goals drawn at the Age's start (a monument, a floor reached, a trade route, a population mark) with a
reward that carries into the next Age (a legacy effect, a prestige bonus). Choosing which ambition to pursue is a
real decision, and an early Age end stays a merit. Measure: ambitions reached, the Age end, the skill gap.

### 4.3 A threat director (high value, high cost)

A seeded director that raises pressure when the colony is comfortable and eases it after a blow, within fixed
bounds: raid timing and strength, crisis timing. Every colony then meets its own limit. It must stay deterministic
for training (driven by the state and the game's seed). Measure: tension in every tier, the variance of outcomes,
extinctions (none in standard).

## 5. Suggested order

1. **2.2 Raids drawn by wealth** and **3.1 rare crises**: low cost, they use the slack the colony already has, and
   they need no new action head.
2. **2.1 Surface raids decided where the beasts are**: the largest change to the feel of the game; guards and
   towers become a real part of play.
3. **3.2 A scarce strategic resource** and **4.1 council dilemmas**: they widen the skill gap and give training
   something to learn. Train the champion after them.
4. **4.3 A threat director**, once the systems above give it levers to pull.

Every step changes the game: after each adopted one the champion and the council are rescored, and the preset tiers
rechecked when the hard tier moves.

`LIFE_SIM.md` (2026-12-12) takes another direction, a life-sim sandbox where the player follows a family and picks
the tension; its Forge's storytellers (section 5.5) would reuse 2.2, 3.1 and 4.3 once they exist.

## 6. Dwarves on the trails (study of 2026-12-13, after E272)

The cart tracks and footpaths of E272 are scenery: the dwarves walk as before. The user asked what would follow if
they walked the trails. A theoretical study, grounded on the steps the dwarves took over ticks 10,000-14,000 of two
colonies (seeds 2800003 and 2800026, 190x60, 918 and 823 dwarves; every step into a cell counted) and on the trails
as built for them.

**How the dwarves move today.** One cell per tick at most, plus the delay of the cell entered (`display.terrain.
movementDelay`: mountain 1, marsh 1, rock face 3; a river forded 1, a lake swum 4; forest and hills cost nothing).
Every trip follows a travel field (Dijkstra on those times, `people/movement.js`), so a dwarf already takes one of the
fastest ways. Roads give no speed: a guarded preference (`population.pathing.field.roadAffinity`) only for long trips
along a finished road.

**What the steps show.**

| | seed 2800003 | seed 2800026 |
|---|---|---|
| steps per dwarf and tick | 0.18 | 0.24 |
| road cells: share of all steps, steps a cell | 13.0%, 264 | 16.0%, 307 |
| trail cells: share of all steps, steps a cell | 2.0%, 38 | 3.8%, 78 |
| other open land: steps a cell | 42 | 51 |
| trail cells walked at all | 75% | 67% |
| delay paid on slow ground (corrected in section 7) | 1.4% of the colony's surface time (mountains 0.6%, marsh 0.4%, lakes 0.3%) | 0.9% (lakes 0.4%, mountains 0.2%, marsh 0.2%) |
| of it on trail cells | 0.0% | 0.0% |

The first count of this row took every step onto a lake as a swim, the frozen lakes of winter included, and put
lakes at 58-70% of the slow ground (8.0% and 4.9% of the walking time); the trace of section 7 (ticks
10,000-12,000, each slow cell's delay counted once, when it is paid) gives the row above.

The roads carry six times the steps of open land; the trails no more than the land around them: the dwarves reach
the outlying buildings by many nearby lines (the field's crowding and temperature spread them), and the trails were
laid on costs of their own (forest and hills dearer than for a dwarf), so they are rarely the fastest way. The
trails avoid slow ground by design, so they cross almost none of the time the dwarves lose to it.

**Three ways to make the dwarves follow them, and what each would do.**

1. *A preference among equally fast steps.* A dwarf steps onto a trail when no other step is faster. Trips take the
   same ticks, so the economy should not move; the walkers line up on the trails and the map and the movement agree.
   But the trails become part of the simulation: their plan runs in the tick (4-6 ms each time a building, road or
   village changes, measured on the render side), the travel fields' cache must be keyed by the trails' version
   (more rebuilds), crowding on a one-cell trail may stall walkers, and every seeded game changes (the simulation
   fingerprint, the champion and the council rescored). Expected effect on outcomes: none, to be confirmed.
2. *Faster on a trail.* A trail is improved ground: stepping stones at a ford, a causeway over a marsh, steps cut on a
   slope. The gain is bounded by the slow ground the trails cross, today nothing; even laid straight through it, slow
   ground costs 0.8-1.4% of a dwarf's time on the surface (section 7), and a trail could win a part of that at
   most. A faster pace on open land (two cells a tick on a road or a
   trail) is the only change large enough to matter (perhaps 1.5-2.5% of the colony's time), but it touches the
   engine's core: occupancy, beasts faster than a dwarf, flight to shelter, drowning per cell stepped, patrols; a game
   change measured like any other, and it would not cure the longer Ages of the large worlds (E263-E267), which come
   from the distances themselves.
3. *Trails where the dwarves walk.* The other way round: the map draws a trail where the steps concentrate (variant B
   of the previews). The map tells the truth about the walking with no change to the game; the steps must be counted
   somewhere: in the state (a decaying count per cell, saved, a new game version) or in the app only (lost at each
   load, rebuilt as the colony walks).

**Recommendation.** Keep the trails as scenery. If the aim is that the walkers look as if they use them, way 1 is the
cheapest coherent step, measured with the usual protocol (snapshot A/B first, expected neutral). If the aim is a
gameplay effect, slow ground of every kind costs the colony about 1% of its time (sections 7 and 8), so no improved
ground can pay.

## 7. Passages over the lakes (study of 2026-12-13, E271)

Section 6 first pointed at the lakes as the place where the dwarves lose time, and the user asked for a study of
passages over them (causeways, bridges, ferries). A trace of four colonies (seeds 2800001, 2800003, 2800026, 2800040,
190x60, the council, replayed from tick 6,000 to 14,000; every surface dwarf-tick, the ticks spent waiting out a slow
cell by its kind, every run of lake cells a dwarf swam with its job, entry and exit) and an upper-bound test answer
it: the lakes cost the colony little, and no passage over them can pay.

**How water is crossed today.** A lake cell costs a swimmer 4 ticks more than land (`waterCrossing.swimDelay`), a river
1 (`fordDelay`); in winter both are frozen and walked like land. Each lake cell swum carries a small drowning risk
(`swim.risk`, 3 to 15 in a million in the seasons the lakes are open). The travel fields know these times, so a dwarf swims only when going
round is slower. Every cell forded or swum adds a use, halved every 800 ticks; every 50 ticks the busiest cell with 12
uses gets a bridge on the road builders' queue (2 wood and 1 stone), walked dry. Water gatherers draw from the river,
lake and marsh tiles themselves (`resources.terrainAllowed.water`), so they step into the water to fill their buckets.

| | 2800001 | 2800003 | 2800026 | 2800040 |
|---|---|---|---|---|
| lake cells | 840 | 418 | 192 | 416 |
| dwarves on the surface (mean) | 444 | 484 | 449 | 519 |
| share of the surface time moving | 23.7% | 26.4% | 34.6% | 27.8% |
| delay paid on slow ground (ticks 10,000-12,000) | 0.79% | 1.40% | 0.86% | 0.77% |
| of which swimming lakes | 0.36% | 0.33% | 0.38% | 0.20% |
| of which on mountains | 0.26% | 0.59% | 0.24% | 0.34% |
| of which in the marsh | 0.13% | 0.37% | 0.17% | 0.10% |
| lake cells swum into | 3,135 | 3,177 | 3,909 | 1,921 |
| frozen lake and river cells walked | 9,707 | 11,583 | 12,563 | 17,434 |
| swim time spent by water gatherers | 90% | 85% | 94% | 77% |
| swim time in dips (in and out on the same side) | 87% | 79% | 87% | 67% |
| swim time in crossings | 12% | 18% | 12% | 30% |
| crossing length in lake cells (median, 90th percentile, longest) | 2, 4, 12 | 2, 6, 20 | 1, 4, 8 | 2, 4, 11 |
| bridges on lakes, tick 6,000 to 14,000 | 16 to 72 | 1 to 34 | 4 to 79 | 0 to 5 |
| drowned swimming | 0 | 0 | 0 | 0 |

**What it shows.** Most of the time in the lakes is not crossing them: it is water gatherers stepping into the lake's
edge and back. The bridge planner, counting those dips, has been turning the busiest edge cells into piers (up to 53
bridges on one lake of 72 cells). Real crossings are short (one or two cells at the median) and take 0.04-0.06% of the
colony's surface time. In winter the frozen lakes are shortcuts, walked three to nine times as often as the open lakes
are swum. No dwarf drowned swimming. All slow ground together costs the colony 0.8-1.4% of its surface time; the lakes
and the mountains about the same share of it. (A first version of this table counted every tick a dwarf stood on a
slow cell with its delay still to pay, so a miner at work on a mountain counted as waiting, and put the mountains at
1.0-4.8%, ten times the lakes; the delay is paid once, when the dwarf moves on.)

**The upper bound.** Every lake crossed as if bridged (`waterCrossing.swimDelay` 0, drowning unchanged), set D every
fourth game (12, the council, 190x60, to the first Age end) against E267's rows of the same games (replay checked:
game 2800001 equal season by season). Rule fixed before the run: promising if the Age ends sooner by more than one SE
with no new extinction or Age not ended and no fewer dwarves or more avoidable deaths beyond 2 SE. Result: the Age
ended 234 ticks later (SE 290, median +516, sooner in 5 of 12), 11 more dwarves over the common span (SE 6), avoidable
deaths +0.011 per 100 dwarf-years (SE 0.017), no extinction, every Age ended. Not promising: even a lake that costs
nothing to cross does not bring the Age's end sooner.

**Passages considered, each bounded by the trace.**

1. *Water drawn from the shore.* A gatherer at a lake stands on the land beside it. It removes the dips, at most
   0.13-0.40% of the surface time; a small change to the gathering targets, but it changes every game.
2. *Causeways planned whole.* A project like the canals: the busiest line across a lake laid cell by cell in stone.
   At most 0.04-0.06% of the surface time, below anything a test can see.
3. *A quicker bridge planner.* Fewer uses to qualify, more frequent plans: inside the same bound as 1 and 2 together.
4. *Ferries from the jetties.* For the same few crossings, with boats, crews and their risk: no.

**Recommendation.** No passage over the lakes: the upper bound shows no gain, and the existing bridges already serve
the busiest edges. The mountains, measured the same way, are section 8. If the aim is the look, way 1 of section 6 and the shore drawing are the
coherent steps, each a measured game change.

## 8. Paths over the mountains (study of 2026-12-13, E273)

Section 7's first count made the mountains ten times the lakes; the user asked to measure them the same way. A
mountain cell costs a walker one tick more than open land (`display.terrain.movementDelay.mountain` 1; marsh 1, rock
faces 3), paid once, when the walker moves on.

**Who pays it.** In the trace of four colonies (ticks 10,000-12,000, the colonies of section 7) the mountains cost
0.24-0.59% of the surface time. Of the mountain cells entered, 41-68% were entered by dwarves with no job at the moment
(going home or to their next task), 4-44% by water gatherers whose way to the water crosses mountain cells, and 3-24% by
miners. A miner pays the tick once per trip to the mine, not for the time it works there.

**The upper bound.** Mountains walked like open land by every walker (`display.terrain.movementDelay.mountain` 0;
marsh, rock faces and water unchanged), with the set, the reference and the rule of section 7, fixed before the run.
Result: the Age ended 91 ticks later (SE 414, median +201, sooner in 6 of 12; standard +562, SE 359; hard -380, SE
732), 15 more dwarves over the common span (SE 7), avoidable deaths -0.003 per 100 dwarf-years (SE 0.018), the deepest
floor 0.42 shallower (SE 0.29), no extinction, every Age ended. Not promising.

**What both bounds say.** Free mountains and free lakes each bring a dozen more dwarves (about two SE) and nothing
sooner: a quicker walk feeds the colony a little but does not bring its Age to an end. The Age's pace is set by the
mines, the armory and the descent (E267's diagnosis), not by the ground between them. No mountain paths, stairs or
tunnels for gameplay; the slow ground is part of the landscape, as the trails are.
