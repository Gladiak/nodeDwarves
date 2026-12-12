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
