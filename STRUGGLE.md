# A colony that struggles

Design written on 2026-12-21 on game 4.2.0 (branch `realism`, E298). It answers the user's aim for the game: a colony
that fights to survive, an Age whose end is never a given, and a model that learns to get the best out of the scenario
and the events. Evidence and decisions go to `DEVELOPMENT.md`; the realism stages stay in `REALISM.md`. The pieces of
section 4 are on since 2026-12-23 (game 4.4.0, not released): section 4.14 has the results, section 5 what is left.

## 1. The rule of realism

The user, 2026-12-21: do not build fictitious things only to make dwarves fall ill or die; use realism to complicate
things in a way that makes sense. So a piece enters only when:

1. it happened to pre-industrial communities, and its source is named here;
2. its number comes from the source or from arithmetic shown here; a number with neither is marked **design choice**,
   kept mild, and never tuned upwards to reach a target;
3. it works through a cause the colony can see and answer (work, stores, land, trade), and deaths are a consequence of
   that cause, never a roll added for difficulty;
4. it replaces a comfort the game gave for free before it adds a threat;
5. it can be learnt (the user, 2026-12-22: the fixed point is that the colony learns to survive and to react to events,
   realism and learning together): the player sees it coming in what the game shows and observes, has something to do
   about it in time, and a player who answers it well outlives one who chooses at random.

If the game turns out to have no challenge or nothing to learn (section 2), the next realistic mechanism is added. The
climate, disease chances and death rolls are not raised to make it harder.

## 2. The aim

The user chose "one in four" on 2026-12-21 (a well-led colony fails one Age in four) and made its meaning clear on
2026-12-25: the figure was indicative, a way to say that the game needs some challenge and a margin for learning, not to
be taken literally. So nothing is judged by how close it comes to 25%; what counts is that:

- **there is challenge:** the end of an Age is not a given, even for a colony led with sense;
- **there is a margin for learning:** better play does visibly better, and the model can find it.

The figures below stay as an order of size. An Age fails when the colony dies out or does not end it within 40,000 ticks.

| Player | Ages ended | Set by |
|---|---|---|
| The trained model | about 3 of 4 | the user |
| The council's rules | about 1 of 2 | proposal shown beside the user's choice |
| Neglect or random choices | fewer than 1 of 5 | proposal shown beside the user's choice |

The order of the rows matters more than the figures: a mechanism that hurts every player alike adds hardship and
teaches nothing.

**Where it stands (2026-12-26, sections 5.3 and 5.4): the challenge and the margin are there, and the model learns.**
The council fails 16 Ages of 96 on four sets of worlds never used (6, 5, 2 and 3 of 24; the true share may lie between
about 11% and 25%), then 2 of 36 on hard worlds alone (E322): the share moves a lot from set to set. But the same
council with land for four times today's need, one setting held all game, fails 1 of 48, where the council fails 7 on
the same worlds. So the council's failures come mostly from its own custom, not from the worlds. What is new is that
play now matters: there is something to learn, and the policies continued from the old champion have not learnt it: on
those 36 worlds they fail 6 and 8 Ages. Two trained from nothing on this game beat it on 72 new worlds: as many Ages
ended, 4 and 7 years sooner, with more people but also more avoidable deaths (E326); the second also passes the official gate against the champion (E327). The challenge does not show in the Ages alone: on 11 of the 36 the council's
colony loses over half its dwarves within two years.

This replaces specification S1-S3 and the 5% cost bound of E298 for the pieces of this document, now that a set of them
is adopted.

## 3. Why the colony is safe today

Measured on 2026-12-21 (E299). Ninety-six council games: no extinction, 95 Ages ended, almost every death of old age,
the worst food store of any game 2.7 months. On ten games a player making random choices ended every Age, sooner than
the council. The causes, in the code:

- **The climate is already harsh enough; the colony does not feel it.** The yearly index varies by 19% (its standard
  deviation over its mean) and falls under three quarters of the mean one year in ten. Irrigated ground ignores it.
- **Sowing is free.** A field returns its whole harvest, for ever.
- **Hunger costs nothing until it kills.** A starving dwarf works like a fed one.
- **The planner over-provides.** Fields are planned for 1.5 times the need, and half the able adults stand idle.

Making the climate harsher and the margin of fields smaller does not change this. A scan of 63 games (nine player and
level pairs, 12,000 ticks) with a drought chance up to 0.15 and drops of half the harvest starved nobody.

## 4. The first pieces

| Piece | Switch | What happens | Real counterpart |
|---|---|---|---|
| Seed corn | `agriculture.seed` | A harvest first refills the seed store; sowing takes 7 food a field; without seed a field stays unsown; a colony with nothing else eats its seed | Manorial accounts give about four grains reaped for one sown (3.75 in the Bahs database's worked barley example). A failed harvest raised the chance of another by 20-30% (Bekar) |
| Irrigation answers droughts | `climate.irrigatedYears` | Irrigated ground shares good and bad years; in a drought water makes good 0.6 of the drop | Water helps against drought, not against cold, rain or blight: the famine of 1315-1317 came from rain |
| Weakness | `health.weakness` | Below health 0.8 a dwarf works and walks more slowly, down to 0.35 of its pace at health 0 | The Minnesota experiment: strength and aerobic capacity fall markedly from a 10-16% loss of weight, and recovery is slow |

Numbers:

- `perField` 7: `harvestPerField` 28 over a yield ratio of 4. The better fields and field levels raise the ratio to
  about 7, which the accounts call uncommon.
- `droughtCover` 0.6: the share a shallow well keeps in a drought (`health.waterQuality`, `droughtYield`).
- `below` 0.8, `minPace` 0.35, `reserve` 1.1, `keepMonths` 1, `foundingFields` 20: **design choices**. Health falls
  slowly: with no food at all a dwarf weakens after about 290 ticks (four months) and dies after about 430.

The remedies exist already: more providers, a larger reserve, fewer births, food bought from the towns, hunting,
fishing and gathering. A colony that sees the bad year coming (the elders' omen) and stores for it keeps its seed.

**Dropped: food rotting beyond the granaries' room.** It was built and removed the same day. Its rate had no source,
and fresh food already loses about 70% a year in the game, against 1.7-5.5% over 6-9 months in farm stores today.

### 4.1 Result of the reduced test (2026-12-21, E299)

Not promising: rules 1 and 2 of section 6 fail. The three pieces stay off.

| Player | Ages ended by 30,000 ticks | Died out | Games under 2 months of food | Disease deaths a game | Age end against the council |
|---|---|---|---|---|---|
| Council | 8 of 10 | 0 | 1 | 2.4 | reference |
| Champion | 10 of 10 | 0 | 1 | 3.0 | 4,333 ticks sooner (SE 1,655) |
| Neglect | 8 of 10 | 0 | 5 | 9.3 | 1,819 sooner (SE 1,743) |
| Random | 9 of 10 | 0 | 0 | 1.6 | 2,156 sooner (SE 940) |

- Nobody starved. Neglect now meets real hunger (four games under one month), and all four recovered.
- The colony pays for the seed with idle hands and new fields. Two council games surveyed in their tenth year show
  43% and 67% of the able adults idle in winter and no farm work at all but tilling.
- The free winter is the cushion to look at next, which puts threshing first in section 5.

### 4.2 Threshing (`agriculture.threshing`, built on 2026-12-21)

A harvest comes in as sheaves (`state.agriculture.sheaves`) and becomes food only once threshed, at the houses. The
providers thresh as the last of the field work; the council calls every idle hand while the threshed stores hold less
than `callBelowMonths` of food. Seed is kept back in proportion as the grain is threshed. The council's purchases and
the births count the sheaves as food the colony owns; the levy counts only what is ready to eat.

`ticksPerFood` 5, from this arithmetic:

- A person living on cereals alone needs 250-350 kg a year (Shukurov et al., section 5). The game's 3.8 food a year
  make one food about 80 kg.
- Threshing and winnowing take about as much labour as reaping, 10-30 days a hectare (the same study, section 8.1). At
  its yield of 700 kg a hectare that is 23-70 kg a day, 35 kg at the middle: 2.3 days for one food, 5 ticks.
- Two other sources bracket it. The labour service of a bushel a day (about 27 kg of wheat) gives 6-7 ticks. The
  nineteenth-century flail, 5-8 bushels a day, gives about 1 tick.

`batch` 4 and `callBelowMonths` 3 are **design choices**.

### 4.3 Result of the reduced test with threshing (2026-12-21, E300)

Not promising: rules 1 and 2 fail again, with the four pieces on. All four stay off.

| Player | Ages ended by 30,000 ticks | Died out | Games under 2 months of food | Able adults idle (three pieces, then four) | Disease deaths a game | Age end against the council |
|---|---|---|---|---|---|---|
| Council | 8 of 10 | 0 | 1 | 42%, 34% | 3.5 | reference |
| Champion | 10 of 10 | 0 | 1 | 38%, 31% | 5.6 | 4,345 ticks sooner (SE 1,486) |
| Neglect | 8 of 10 | 0 | 5 | 36%, 28% | 10.4 | 2,338 sooner (SE 1,224) |
| Random | 10 of 10 | 0 | 0 | 40%, 33% | 2.9 | 2,560 sooner (SE 1,287) |

- Threshing takes 7-8 points of idle time and no food: the council's Age end moves by +388 ticks (SE 485), which is
  no measurable change. Nobody starved.
- **A trap in the council's rules** (present with every piece off too): seed 2800021 stays near 100 dwarves for
  30,000 ticks with 15-33 months of food. No well site is left within reach of its only village, so water stops the
  births at about 105 dwarves; a second village needs 120 (`outposts.minPopulationPer`). Random and neglect fall into
  it in some runs. It is one of the council's two unfinished games. Mended in E301 (`outposts.dryPopulationPer`).
- **Hypothesis, tested in section 4.4:** the births are the deepest cushion. They follow the colony's measured food and water
  (`computeProsperity`) and nearly stop before either runs short, so each new cost may be paid in children not born
  rather than in hunger.

### 4.4 Births, water and frailty (2026-12-22, E304)

**The hypothesis holds.** With the births' brake taken out (and nothing else changed) the same ten games go from ten
Ages ended to six for the council, eight for the champion, five for neglect and five for random. But most of those
deaths were of thirst with food in store, because a well served about five dwarves. So the brake hid two things: a
birth rule no family follows, and wells far too poor.

| Piece | Switch | What happens | Real counterpart |
|---|---|---|---|
| Births as families live them | `demography.births` | One natural chance in every world (0.0025), times the couple's fertility: since E308 from the hungrier one's hunger (section 4.16), before that the weaker one's health over 0.8. The council's family lever cuts it by at most 0.6 (0.4 before E330, section 4.17). Food in store no longer stops births by itself | Conceptions fell by about half in the Dutch Hunger Winter (Stein and Susser 1975). Marrying later in bad years is the preventive check (Kelly and O Grada) |
| Wells at a real yield | `resources.nodeRegen.scale.water` 20 | A well serves about 100-130 dwarves instead of 5 | Sphere standard: up to 400 people an open well |
| Water by the pail | `jobs.gatherYield.water` 2 | A trip brings 2 instead of 1 | Two 20-litre pails; about 15 litres a head a day (Sphere) |
| Thirst first | `workPlan.thirstFirst` | While water is under a month and shorter than food, a quarter of the colony's hands fetch it before the harvest. A council rule, not a hardship | - |
| Frailty in hunger | `population.death.frailty` | Past the hunger threshold a dwarf dies with a chance each tick instead of all at the same tick; children and elders 2.5 times as likely | Dying one by one instead of all at once is plain. The higher risk of children and elders is **not settled by the sources**: they start from a higher risk of death, but in South Asian famines the largest proportional rise was among older children and adults (Dyson 1991, through the summaries in section 7). The factor 2.5 is a design choice, the one already used for disease |

`natural` was set so that a colony on free land doubles in about 2,800 ticks (Malthus's 25
years, taken from the North American colonies, are about 2,600 on the compressed life clock). `prudence.max`
and the quarter of the hands are **design choices**.

**First series (r1, without the long rains and with one unit a trip).** Council: 8 Ages ended of 10, none died out, 3
games under 2 months of food, so rule 1 fails. Neglect: 6 ended, 1 died out, 9 games under 2 months. The champion (7
games played) and random (9 played) were stopped, because the council's two failures were again thirst with 9-15 months
of food in store. That was a fault of the water work, not a hardship. The pails and the share of all hands mend it.

That series also ran with restraint asked for far too often: the council's family rule read any omen under 0.9 of a
normal year as a threat (43% and 57% of the decisions of two games, with a year of food in store). It now reads one
under about 0.75 (from the sixth series on).

### 4.5 The long rains (`climate.longRains`, 2026-12-22, E304)

Rule 1 failing calls for the next realistic mechanism, never a harsher number. The rain does not stop for a year and
the next, and the harvest gives at most 0.6 and then 0.4 of a normal one, as in 1315 and 1316 (section 7; section 4.12
corrects both figures to 0.82 and 0.66). Irrigation is no remedy. The elders' omen darkens a year ahead, and once the first harvest fails the second is certain.
The remedies are stores, fewer births, fish and game, and the towns.

`chance` 0.035 a year is a **design choice**: about one run in an Age of 28 years, and none in 37% of Ages.

### 4.6 Reaping by a gang (`agriculture.reaping`, 2026-12-22, E304)

The game threshed a field in 140 ticks and reaped it in 48. The study that sets the threshing (Shukurov et al.,
section 8.1, read in the text) gives reaping 10-30 days a hectare and says threshing and winnowing take about as much.
So reaping a field takes 140 ticks too, shared by a gang of three who each cut and bring in a part. The old 48 sits at
the Roman low end in the same section (Columella, 5.7 days a hectare). A part still standing after the harvest window
keeps losing grain, and one nobody cuts before winter is lost.

Ploughing and sowing stay at 36 ticks: the ard's 260 square metres an hour and the ox team's 150 give 27-47.
The three hands are a **design choice**.

A reaper who had cut most of a part when winter came used to bring nothing home (mended on 2026-12-23, E306). In one
council game 80 of 104 adults were reaping at the season's end, 13 fields of 53 were finished, and the colony starved
on corn already cut. A real gang carts its sheaves as it goes. With `bringInCut` the share already cut comes in, and
only the corn still standing is lost. The next spring's sowing (4.9) counts that share as reaped.

### 4.7 Murrain (`herding.murrain`, 2026-12-22, E304)

A cattle plague comes with the spring now and then. It reaches 0.65 of the farms and kills 0.95 of their animals, 62%
in all: the share of cattle that died in England and Wales in 1319-1320 (Slavin 2012, read as a summary). Nearly every
animal that caught it died, while whole herds were spared. The survivors breed back at the herds' own pace. The
remedies are other foods, stores and more than one farm.

`chance` 0.035 a year is a **design choice**, the same as the long rains. Both are far more frequent than in history,
where events of this size came once in some centuries: an Age is about 28 years and lives are compressed.

### 4.8 On the map and in the panels (`display.hardship_view`)

Each look shows only while its piece is on: weak dwarves turn pink, a well that runs low turns red-brown, a field left
unsown for want of seed turns grey, and sheaves waiting for the flail stand beside the houses. The legend has a section
for them, the lens gives the reason, and the Colony Report has a row for the barn and the seed. The Event Log tells the
long rains and, with `health.famine` (E305), the famine itself: when hunger and thirst begin to kill, when the colony
eats the seed kept for the spring, and when the dying ends, with the dead and the living. It changes nothing in the game.

### 4.9 Sowing what the hands can reap (`agriculture.sowToReap`, 2026-12-22, E304)

This is good sense the farmers lacked, not a hardship. With reaping at its real cost the hard games sowed two to four
times as many fields as they reaped, and the seed rotted with the corn. Now a village that left corn standing sows the
next spring no more than its hands could cut, plus a tenth. The poorest fields lie fallow, their seed stays in store,
and the builders raise the good fields instead of tilling new ones. After an autumn with nothing left standing the
estimate grows by 15%, so one bad autumn is forgotten in a few good years. The margin and the growth are **design
choices**.

The rule read any corn left standing as too few hands (mended on 2026-12-23, E306). In one large council colony 1 to 5
fields of 700 stayed standing winter after winter, forgotten at the far end of a village, while 2,112 of 3,193 adults
were idle. The estimate stuck at a quarter of a field a hand, no new land was opened, and the colony starved beside its
idle hands. With `stray` up to a twentieth of the corn left standing counts as a harvest brought in. The twentieth is a
**design choice**.

### 4.10 Results of the reduced tests (2026-12-22, E304)

The same ten games to 30,000 ticks. Each series adds to the one before. "Not ended" also counts an Age that was only
slow: section 2's target allows 40,000 ticks, so these counts overstate the failures.

| Series | Adds | Council: ended | Council: felt | Others: ended | Verdict |
|---|---|---|---|---|---|
| r1 | births, wells, thirst first, frailty, with section 4's pieces and threshing | 8 | 3 | neglect 6 | rule 1 fails |
| r2 | pails, long rains | 10 | 2 | champion 8, neglect 7, random 7 | rule 1 fails |
| r3 | reaping | 6 | 5 | champion 6, neglect 6, random 7 | rules 2 and 3 fail |
| r4 | sowing to reap | 7 | 4 | not played | rule 1 fails by one game |
| r5 | murrain | 6 | 4 | not played | rules 1 and 3 fail |
| r6 | the council's family rule mended | 8 | 4 | champion 8, neglect 5, random 8 | rule 1 fails by one game |

**Where it stands.** With r6 rules 2, 3 and 4 hold and rule 1 misses by one game, so nothing is turned on and the
complete set is not played. The other three players of r6 were played for information, against the rule written before
that run, which asked for rules 1 and 3 first.

**What skill buys.** Council, champion and random end the same number of Ages, but in hunger and thirst the council
loses 0 dwarves a game, random 311, the champion 501 and neglect 833. Ages ended alone barely tells good rule from
chance; lives do. Random redraws every lever at each decision, so it plays close to the defaults.

**Why the council's stores stay full.** It keeps about a year of food. Storing more than a year against a bad harvest
is what the farmers of the sources did (Halstead and Jones, in Shukurov et al.), so rule 1 partly asks a prudent
village to be imprudent. Whether rule 1 stays as it is belongs to the user.

**Limits.** Six series were read on the same ten games, so r6 needs fresh games before any of it is turned on.

### 4.11 Faults that looked like hardship (2026-12-22, E305)

The complete set of r6 was started and stopped after its 24 fresh games: rules 1 and 2 failed (section 4.14). Reading
its lost colonies year by year showed that part of the hunger came from faults of the simulation or of the council, not
from the world. They are mended before anything is judged again. None of them adds a hardship.

| Mend | Switch | The fault |
|---|---|---|
| Work near at hand | `workPlan.nearestWork` | Tasks of one priority were handed out in the order of their keys, so the whole colony marched from field to field across the map: 30-68 cells a walk with three villages |
| No work across the map | `workPlan.landReach` 40, with `nearestWork` | Fourteen survivors of a famine lived ten years without a full pail: they walked 80-100 cells from the wells of one village to the herds and fields of another where nobody lived any more. A field or a herd farther than 40 cells from every free hand (a month there and back, **design choice**) now waits, as the deserted villages of the 14th century went back to grass |
| The bell rings while beasts are near | `raids.spatial.bellSight` 30 | A raid's bell kept every dwarf within 10 cells of a village indoors for the raid's 100 ticks (45 days), whatever the beasts did. 30 cells is the way home (10 ticks) at a beast's 2 cells a tick, plus the 10 |
| Each village plans its own fields | `agriculture.plan.perVillage` | The council planned at most 40 new fields a year for 20 dwarves or for 1,600, and big colonies starved beside free land |
| Families follow the barn | with `demography.births` | Births were held back unless the harvests beat the need by 15%, which a colony that sows what it eats never does. The rule now reads the barn, the omen against the barn, free land and sickness |
| Bread first | `agriculture.threshing.firstBelowMonths` 1 | With the pot empty all hands went on reaping, sowing and tending; threshing came last. In 23 fresh games 6,037 of the 7,074 dead of want fell with over a month of sheaves in the barn. While less than a month of food is ready (**design choice**, the month the seed rule keeps), the threshing that fills the gap, and what the hungry still have to catch up on, comes before the harvest |
| Water whatever the food | `workPlan.thirstFirst.floorMonths` 0.25 | Hands went first for water only when it was scarcer than food; with both stores empty nobody went, and thirst killed the survivors of the hunger. Under a week of water (**design choice**) the pails go out, more hands of them when the colony is weak |
| An empty store forbids no child | with `demography.births` | A conception still asked for 0.54 food in store, so a healthy colony living from hand to mouth had no children and died of old age. Now the mother goes hungry for what the store lacks |
| Seed bought back | `agriculture.seed.buyShare` 1 | A colony that had eaten its seed never sowed again: one lived 17 years on fish and wild food beside its empty fields, with coins in the chest. It now buys seed from the visiting merchant before anything else, with all its coins if it must (**design choice**) |
| A pail is a pail | `jobs.seasonalWater` false | The season's gather factor (0.45 in winter) also cut the water a carrier brought home. The season acts on what wells give, not on the pail |
| Wells refill while people walk | `resources.claimRefill` | A well admitted only the carriers its water served at that moment, sixteen, though it refills on their way. The others walked across the map or stood idle: a colony of 1,300 with 17 full wells and 40 months of food lost 1,280 to thirst in a winter |
| A river does not run dry | `resources.openRivers` | Each cell of a river, a lake or a marsh gave one pail every 55 ticks, 25 days. Only the walk limits them now |
| Each village its own wells | `waterWorks.perVillage` | The council counted the water of the whole colony: the river of three villages answered on paper for twelve dry ones, so 2,900 dwarves in 17 villages had 7 wells and 1,941 died of thirst beside 34 months of food. A village farther than 8 cells from fresh water now digs wells for the dwarves housed in it. Most villages stand by water, so wells become rare |
| No ale without bread | `workPlan.brewing.breadFirst` | Grain went to the brewery while the food in store did not reach the next harvest. Edward II's government limited the grain for brewing in the famine of 1315 (Sharp 2013, abstract) |

### 4.12 Yields on one scale (2026-12-22, E305)

**The scale.** A dwarf eats 3.8 food a year, so one food is 96 days of food: about 240,000 kcal or 76-80 kg of grain,
the scale section 4.2 already uses. Every source of food was put on it. Some gave far too much, and some numbers were
harsher than their source. Both kinds are corrected.

| Yield | Was | Is | From |
|---|---|---|---|
| A trip for wild food (`jobs.gatherYield.food`) | 0.8 | 0.07 | 12,000 kcal a day of gathering (Lee, the !Kung), a trip of 1.37 days |
| A head of cattle, milk and a fifth culled (`herding.yieldPerAnimalTick`) | 0.004 | 0.0008 | Half the cows in milk, 400 litres, 100 kg of meat a head: 152,000 kcal a year |
| A slaughtered animal (`herding.hay.slaughterYield`) | 4 | 0.67 | 100 kg at 1,600 kcal |
| The herd's lot (`herding.tendAt`, `storeCap`) | 8, 30 | 1.6, 6 | The same days of milk as before |
| A field (`agriculture.harvestPerField`) | 28 | 38 | 28 was the best case. A first field gave 460 kg a hectare and 2.6 grains for one; now about 630 kg and 3.6. The Winchester manors gave 515-755 kg and 2.3-4.0 (Pretty, table 2) |
| A better field (`agriculture.levels.yieldGain`) | 0.4 | 0.3 | The best field stays near 1,000 kg a hectare, north-east Norfolk's mean (Pretty) |
| Grain in store (`preservation.spoilage.grainPerTick`) | 70% a year | 7.7% a year | It spoiled like milk. Farm stores lose 1.7-5.5% in 6-9 months |
| The long rains (`climate.longRains.harvests`) | 0.6, 0.4 | 0.82, 0.66 | Campbell and O Grada (p. 31, read in the text): 1315 and 1316 fell more than 25% and 47% **net of seed**, "as bad as it could get". The game took 40% and 60% off the gross harvest, which is 56% and 83% net |
| Greens a dwarf needs (`health.diet.needs.greens.minShare`; `forage.ahead.storeShare`) | 0.02; 0.03 | 0.005; 0.0075 | The shares stood on the old weight of wild food. 10 mg of vitamin C a day keep scurvy away (the Sorby study); at 37 mg in 100 g of raw cabbage, half of it lost in the pot, that is 55 g, 0.5% of the calories |
| Milk, meat, game and fish (`needs.protein.minShare`) | 0.05 | 0.01 | The same design choice over the five times lighter milk |

**A choice, not a fact:** the long rains follow the figures for all England. On single manors yields varied by 31-40% a
year (Pretty, table 2), against 18-20% for England and 19% in the game. A colony lies between a manor and a country.

### 4.13 Short rations (`health.shortRations`, 2026-12-22, E305)

A hungry body burns less. In the Minnesota experiment half rations for six months took a quarter of the men's weight,
their resting burn fell by about two fifths, and their weight came to rest. So a dwarf's hunger grows at its usual pace
up to `from` 0.6 and more slowly above it, down to `need` 0.5 of that pace at `full` 0.9. A colony on half its food is
weak, sick and childless for as long as it lasts; before, all its dwarves reached the end on the same days. `from` and
`full` are **design choices**.

### 4.14 Results on fresh games (2026-12-23, E305)

Every test played worlds nobody had read, for the four players, to 40,000 ticks or the first Age end, judged by the
rules of section 6 written down before the run. A loss is an Age not ended. "Beside food" is the share of the dead of
hunger and thirst who died with a month of food in the barn: a fault, not a hardship, and at most 5% may be such.

| Test | Council | Champion | Neglect | Random | Deaths of want per 100 dwarf-years (same order) | Beside food | Verdict |
|---|---|---|---|---|---|---|---|
| r6, 24 worlds | 22 of 24 | 23 | 23 | 24 | 0.88, 3.38, 3.84, 2.95 | not measured | Rules 1 and 2 fail |
| Second, 12 worlds | 10 of 12 | 9 | 9 | 10 | 1.22, 2.32, 4.51, 1.86 | 42% (coarse measure) | Rule 5 fails |
| Third, 12 worlds | 10 of 12 | 10 | 9 | 9 | 3.96, 3.65, 5.62, 5.21 | 13% (sheaves only) | Rule 5 fails: thirst |
| Fourth, 12 worlds | 10 of 12 | 10 | 10 | 12 | 4.16, 4.34, 4.20, 2.89 | 56% (ready food too) | Rules 2 and 5 fail: thirst |
| **Fifth, 24 worlds** | **24 of 24** | 22 of 24 | 20 of 24 | 22 of 24 | **0.44**, 7.81, 5.44, 6.35 | **1.9%** | **All five rules hold** |

The first test after r6 was stopped at 23 of 48 games, when the unthreshed barns were found; it has no verdict. Each
failure was read colony by colony, mended (section 4.11) and judged again only on new worlds.

**The fifth test** (seeds 2904001-2904047, odd; all 96 games).
In 18 of the council's 24 games the food fell under 2 months and under 1 month, and all 18 climbed back over 3. Four of
its games had a famine that killed, 335 to 833 dwarves each. The champion had eleven, neglect seven and random
choices six, with up to 9,652 dead in one game. By the rule written before the run the pieces went on in the working tree. A
colony saved before 4.4.0 keeps the economy it was founded on.

**What it does not show.**

- **The target is missed.** The council loses no Age of 24 (0-14%), where a well-led colony should lose one in four.
  The earlier tests lost 2 in 12, but part of those losses came from the thirst faults, not from hardship.
- **Skill shows on hard worlds more than on standard ones.** Deaths of want per 100 dwarf-years on the 12 standard
  worlds: council 0.58, random 0.65, neglect 3.64, champion 4.90. On the 12 hard ones: 0.34, 8.77, 6.51, 8.85. The
  deaths fall in a few famines (28 games of 96 with 30 dead or more), so these rates move a lot with one game.
- **Rule 2 is a weak measure of skill.** Reckless play rushes the mines and ends its Age 4,500 ticks sooner (20,465
  against 24,978), at 12 times the deaths. Judging lives beside Ages is a proposal; the choice is the user's.
- **The champion does no better than random choices.** It was trained on the easier game, and must learn this one
  (section 5, last item).
- **Wells matter less.** Most villages stand by fresh water, so dysentery from fouled wells (`REALISM.md` R1) and the
  deepening of wells in a drought are rarer than when they were measured. Droughts now act through the crops.

### 4.15 Work on the land, and the days of rain (2026-12-23, E306; rain removed)

**The premise was wrong.** This piece was to raise the work of the fields, because 78% of adult men in England in 1381
were in farming and half of the colony stood idle. That 78% counts occupations, not working time. The arithmetic says
the game's fields are not too cheap. A field is about 3.2 hectares and takes about 325 ticks of work a year, 47 days a
hectare sown. The manors used 20-34 days a hectare with the fallow (8-14 days an arable acre, from a search summary).
So the work of a field stays as it is. Doubling it, without a source and only to see the upper bound, slowed the
colony and killed by hunger in one council game of six.

**What the game did miss** is the days nobody works in the fields. White counts 250 working days a year, for weather
and holidays. Southern England has 1 mm of rain or more on 92.4 of the 275 days from March to November. The game is
wet 28% of the time. With twice the rainy days in a wet spell as in a dry one (**design choice**), 26% of the days are
lost in dry weather and 53% in rain or storm. So tilling, sowing, tending, reaping and mowing went at 0.74 and 0.47 of
their pace. Holidays were left out, since no count was read.

**The first tries found two faults**, mended in sections 4.6 and 4.9. Each try had its rules written before it, but
the mends were made between tries on the same six worlds, so only the last test counts.

**The verdict** was 24 worlds nobody had read (seeds 2906001-2906047, odd), four players, 96 games:

| With the days of rain | Council | Champion | Neglect | Random |
|---|---|---|---|---|
| Ages ended, of 24 | 20 | 17 | 17 | **21** |
| Dead of want per 100 dwarf-years | 2.02 | 6.38 | 3.95 | **1.98** |

Rules 1, 3, 4 and 5 hold (food under 2 months in 21 council games, 4 Ages lost, 18 of 19 back over 3 months, 2.5% dead
beside food). **Rule 2 fails:** random choices end one Age more than the council. By the rule written before the run
the piece was removed, with no harsher number and no further try. One Age is a small margin, but the lives say the
same.

On the same 24 worlds without the rain the council loses 2 Ages instead of 4 and ends them 1,262 ticks sooner (4.2
paired standard errors). So the rain is a real hardship, close to the target for the council. What it lacks is an
answer: nothing the council does about a wet autumn beats choosing at random.

**The two mends stay on** (`agriculture.reaping.bringInCut`, `agriculture.sowToReap.stray`), judged by themselves by
rules written before the run. The council played the 24 worlds with and without them: 2 Ages lost against 1, the rate
of deaths the same world by world (+0.02 per 100 dwarf-years, 0.03 standard errors), the Age end 422 ticks sooner (0.6
standard errors). They do no measurable harm, and no gain is proven. Then the other three players, 96 games in all:

| With the mends, no rain | Council | Champion | Neglect | Random |
|---|---|---|---|---|
| Ages ended, of 24 | 22 | 20 | 20 | 22 |
| Dead of want per 100 dwarf-years | **1.23** | 4.74 | 6.19 | 2.59 |
| on the 12 standard worlds | 0.06 | 0.09 | 0.61 | 0.20 |
| on the 12 hard worlds | 1.85 | 7.14 | 8.07 | 3.93 |

All five rules hold: food under 2 months in 23 council games, 20 of 20 back over 3 months, 0.8% dead beside food. The
council only equals random choices in Ages, and leads in lives. Together with the 24
worlds of section 4.14, played before the mends, it loses 2 Ages of 48 (4%).

**Left to look at (4.16):** in one lost council colony (2906027) 39 to 47 children were born each year while the barn
had been empty for years, until 202 dwarves died in one year.

### 4.16 Births that follow hunger (2026-12-23, E307-E308; adopted)

**The fault is real.** An empty barn is not yet hunger, so the births were read again against what the dwarves ate, on
seven replayed famines. In seasons on under 60% of the usual need, conceptions per dwarf fell by 1% with the rule of 4.4.
Fertility read health, which wears down and heals too slowly: conceptions go on through the hungry summer and stay
low after the harvest. In the Dutch Hunger Winter they followed the rations below a threshold, about two months
behind, and came back at once with relief (Stein and Susser 1975, abstract). Births fell by about 46%: 12,804 from
August 1945 to January 1946 against 23,891 a year before (a 2023 paper, read as a search summary).

**The rule tried.** The hungrier one's hunger holds conceptions back from 0.41 (two months on 40% of the need) and
stops them at 0.59. The second number was worked out from the Dutch winter as a fall by half. A first try stopped them
at 0.9, a design choice, and gave 15%. With 0.59 conceptions fell by 40% in the same famines.

**The reduced test held** (council, eight worlds already read: no Age lost against 2, no measurable change in deaths
world by world). **The first verdict did not.** It was 24 worlds nobody had read (seeds 2907001-2907047, odd), 96 games:

| Births that follow hunger | Council | Champion | Neglect | Random |
|---|---|---|---|---|
| Ages ended, of 24 | 21 | 22 | 22 | **23** |
| Dead of want per 100 dwarf-years | **0.57** | 4.95 | 7.41 | 1.02 |

Rules 1, 3 and 4 hold. **Rule 2 fails:** neglect and random choices end more Ages than the council. **Rule 5 fails by
a little:** 5.2% of the dead of want beside a month of food, against 5%, nearly all in autumn seasons of two neglected
colonies. The count goes by season, so some of them may have died before that harvest came in. By the rule written
before the run the old rule came back, with no number moved.

**The direct comparison (E308).** The old rule had not been played on those worlds, so nothing said that the new one was
what failed. The user chose to play it there. This was a second chance after a failure, with the new rule's games
already read, so the criterion was written before any of the old rule's: the new rule enters if, for the council, world
by world, it loses at most one more Age, its deaths of want do not rise by more than one paired standard error, and its
Ages do not end more than 5% later. All three hold:

| Council, 24 worlds | Health (old) | Hunger (new) | World by world |
|---|---|---|---|
| Ages lost | 3 | 3 | the same three worlds |
| Dead of want per 100 dwarf-years | 3.34 | **0.57** | -1.93 (SE 0.93) |
| Mean Age end, where both end it | 26,011 | 25,627 | -1.5% |

So the new rule is on. The old rule's other games, which decided nothing:

| Old rule | Council | Champion | Neglect | Random |
|---|---|---|---|---|
| Ages ended, of 24 | 21 | 21 | **24** | 23 |
| Dead of want per 100 dwarf-years | 3.34 | **2.48** | 5.50 | 3.38 |

**What it says, and what it does not.** Rule 2 fails with the old births too, so the births are not its cause. Rule 5
held with them (2.8% beside food) and fails by a little with the new ones (5.2%). The council's gain in lives comes
almost all from three worlds of 24. The others do not share it alike: random choices lose fewer dwarves with the new
rule (1.02 against 3.38), the champion and neglect more (4.95 against 2.48, 7.41 against 5.50). The rule is on because
it follows the record and does not harm the council, not because it makes the game safer or harder. **Rule 2 stays
open:** on these worlds the council ends no more Ages than careless players with either rule. With the new one it at
least loses the fewest dwarves; with the old one the champion lost fewer.

### 4.17 Why the great colonies fall (2026-12-27, E329)

The champion ends its Ages sooner than the council but with more avoidable deaths (E326). On those worlds **84% of its
deaths come from 14 collapses in 10 worlds**, nearly all of the scenario `full_sim`: 5,000 to 14,000 dwarves, nine in ten
dead within a few years. Nine such colonies (seven of trained policies, two of the council) were saved 4 to 8 years
before the fall and played on with one thing changed at a time, each reading written before its games.

| Changed from the saved state on | Starved at most half as much, of 9 |
|---|---|
| Diet cannot harm (a diagnosis, not a remedy) | 2 |
| Rations: portions cut so that the bread lasts to the harvest, down to hunger 0.5, 0.6, 0.8 | 1, 1, 4 |
| Kitchen gardens beside every house (greens for all) | 1, and 1 worse |
| Gardens and rations at 0.6 | 4 |
| Honest land, the council's rule for births, `prudence.max` 0.4 | 3 |
| The same with `prudence.max` 0.6 | **6** |
| `prudence.max` 0.6 and full restraint from the first day | **7** |

In the last three rows a colony also counts only if at least half of its peak is alive at the end.

**The cause is land.** In all nine the fields stop at 1,750-2,120 because no site is left, while the colony grows 17-26% a
year. It falls when each field has to feed four to seven dwarves; the stores sink two to four years before. Scurvy and
portions only decide how it falls. Rations at 0.6 even kill quietly: nobody starves, but on one world no child is
born for five years and the colony dies out of old age.

Two faults kept every player from stopping in time:

1. **The free land was counted wrong.** The lanes between the field blocks, which no field may take, counted as land to
   break, so a full country still showed 20-30% of its need as free. `demography.prosperity.ploughableOnly`
   leaves them out.
2. **Full restraint did not restrain.** With `prudence.max` 0.4 a colony that holds back all it can still grows 10-13% a
   year. Natural births are about 26% a year and a life lasts about eight years, so about 12% a year keep a colony still:
   custom has to be able to hold back about 0.6 of the births.

**What the sources say.** In Törbel, a Swiss village at the limit of its land, people married when they inherited some
(Netting). In England marriages followed the harvests, mainly among the poor (Kelly and O Grada). No source found gives
the size of the brake, so 0.6 is a **design choice**, worked out from the game's own births and length of life. It is
likely larger than real custom needed: the game has no child mortality, which
in the past did a good part of that work.

**On new worlds (E330): adopted.** Honest land and `prudence.max` 0.6 together, whole games on worlds nobody had read, the
rule written before them:

| | Council, 24 hard worlds: before | with the remedy | Champion, 16 hard worlds: before | with the remedy |
|---|---|---|---|---|
| Ages ended | 18 | **22** | 14 | 14 |
| Colonies died out | 3 | 1 | 1 | 0 |
| Worlds where the colony fell to a third | 7 | **3** | 6 | 6 |
| Dead of want | 15,274 | **1,082** | 36,702 | 40,424 |
| Avoidable deaths per 100 dwarf-years, mean of worlds | 4.11 | **1.42** | 6.42 | 5.83 |

- The council, which uses the brake, is far safer, and its Age does not end later (1,115 ticks sooner, SE 1,136).
- **The champion is not helped.** It learnt a game where restraint did little and hardly ever asks for it, so its great
  colonies still fall. What the brake is worth to a policy can only be seen by training one on the changed game.
- The game is a little easier for the council: 2 Ages of 24 lost here instead of 6. Which of the two changes does the
  work was not measured apart on new worlds.

**Removed:** rations and kitchen gardens, built for this study and not promising.

## 5. Next realistic pieces, in order

0. **Built and on:** every piece of section 4 but the days of rain (4.15). With the land a choice (5.3) the council fails
   16 Ages of 96 and one fixed setting of land fails 1 of 48 (5.4), so there is challenge and better play to learn: land
   must first weigh differently from world to world, or a mechanism below must follow.
1. **Threshing:** built, section 4.2.
2. **Winter fuel** (R5): firewood per person, about 4 cubic metres of loose wood a year in nineteenth-century Sweden.
   E197 measured it under the old aim (a later Age, no gain in safety) and dropped it. Set aside again on 2026-12-22:
   at that quantity it should cost only a few days of work a head a year (an estimate, not a source).
3. **Work on the land:** the premise was wrong (E306). The 78% of adult men in farming in England in 1381 counts
   occupations, not working time, so it says nothing against an idle half of the colony. The days of rain, the part with
   a source, were built, failed rule 2 and were removed (section 4.15).
4. **Large, rare, announced events:** floods and fires (R6) with their real weight, epidemics after famines.
5. **A price for every choice**, so that no lever setting is best everywhere. The first one missing is found: section 5.1.
6. **Training** on the new game, last.

### 5.1 Why a small colony pays no price (2026-12-24, E312)

The Age ends when the lode is worked out, and **the ore hardly depends on the hands**. Fifteen games of E311 were
replayed with a read-only recorder (five worlds; restraint, the council, growth; every replay equal to its game):

| Miners below ground | Years seen | Mean dwarves | Ore a year | Ore a miner a year |
|---|---|---|---|---|
| under 10 | 36 | 173 | 1,433 | 228 |
| 10 to 20 | 32 | 366 | 2,494 | 176 |
| 20 to 40 | 43 | 842 | 1,814 | 58 |
| 40 to 80 | 36 | 1,407 | 3,562 | 66 |
| 80 and more | 29 | 5,742 | 4,886 | 23 |

- **Below ground the veins set the pace.** A vein's face fills again by the clock, a little faster with more miners
  (`veins.miner_pace`, 0.1 each). The faces stand at 4% to 34% of their capacity, so a tenth miner finds little left
  and a hundredth almost nothing. Thirty times the dwarves bring up 3.4 times the ore. The lode's own design had
  already seen it ("births no longer count: the deep veins bind", E225).
- **On the surface a handful is enough.** Half of the lode is cut by 4 to 21 miners at a time, on places that stand
  about half empty: the mines wait for food and water to be safe, not for hands.
- **The rest have nothing to do.** 36% to 69% of the able adults hold no job over a game.
- **Raids do not weigh on the few either.** From 60 dwarves on, a raid without the pull of wealth is the same four beasts.

So more dwarves bring more mouths, more famine and almost no more ore, and restraint wins without being a choice.

**What would change it: ore that follows the hands.** A crew cuts what its hands can cut, until the reserve is spent,
in place of faces that refill by the clock. It adds no threat and no death: it takes away a comfort (rule 4 of section 1).
Arithmetic on the replays, all else as played, with the deep half of the lode worth 400 miner-years:

| World | Restraint: last year of the Age | Council | Growth |
|---|---|---|---|
| 2904009 | after 38 | after 42 | after 49 |
| 2904015 | after 31 | 26 | 23 |
| 2904047 | 26 | 22 | 33 |
| 2906041 | 27 | 19 | 18 |
| 2906043 | 31 | 32 | 35 |

No line is best everywhere: growth pays where the land feeds it and costs where it does not. This is arithmetic and
not a test; a colony would also play differently. **The number is open.** The 400 is an example, not a proposal: no source
found gives the ore a pre-industrial miner cut in a year. The principle has only a weak one: Cornish tin output plunged
during the Black Death and many mines paused ([English mining in the Middle Ages](https://en.wikipedia.org/wiki/Economics_of_English_mining_in_the_Middle_Ages)),
which does not separate hands from trade. Without a source the number is a design choice, best taken from the game:
the 200 or so a year a small crew cuts today, which is about 200 miner-years.

**Built and tried (E313): not enough on its own.** The switch `underrealm.economy.veins.by_hands` (removed on 2026-12-24, see E315 below) took its pace from
the yields already in `config.json`, about what a small crew cuts today. On eight worlds restraint still led on five and
growth on one, a miner of a large crew still brought up less than a tenth of one in a small crew, and Ages became easier
to end (23 of 24 against 20). The hands are there and the ore is not: large crews stand on the first two floors, cut
out, while the next one waits behind its champion. The party that fights it needs the armory's gear, and the colony raises one
building at a time, the mines first (`workPlan.lodeMining.upgrades` `mines`), so the armory stays at level 1 until the
surface veins are dry. Mines first or armory first is a decision a colony could learn; today a fixed rule takes it.

**With the armory first (E314), births become a choice.** On the same eight worlds restraint led on four and growth on
three, and a miner in a crew of 40 to 80 brought up 0.8 of one in a small crew, seen for two years only. Two reservations. One colony more died out, against the
rule, on a world where the famine comes with either order (11 of 12 varied games each). And the Age ends 3,700 to 7,500
ticks sooner: this piece makes choices, not hardship, and the target needs another mechanism besides. Both switches
stayed as they were until the complete set.

**On the complete set good play still does not pay (E315): not adopted.** On 24 new worlds, both pieces on, the council
won 3 worlds and lost 3 against neglect (18 drawn), and won 3 and lost 2 against random choices (19 drawn). It lost no
more colonies than without them and its Age ended 4,473 ticks sooner. The pieces act too late. The three colonies it
lost died in years 7 to 17, the same with and without them. On those worlds the food runs out in years 3 to 6 and all
four players fall to 16 dwarves or fewer; who then ends the Age is who has a few dwarves left to start again. So the
fate of a hard world is settled by its first famine, and nothing the players do differently today averts it (looked at after the games, on worlds picked because
the council died there; why, in 5.2).

**Removed (2026-12-24, the user's decision).** The code, the switch and its contracts are out of the game, which plays
exactly as before the piece was built. `workPlan.lodeMining.upgrades` was there before and stays at `mines`.

### 5.2 The first famine of the hard worlds (2026-12-25, E316)

The council's three losses of E315, year by year and then with one cause changed at a time (12 years, four replays a
world with a harmless change of a tick or two; "ruin": the colony dies out or 30 die of want). **It is not chance:** the
game as it stands ruins them 12 times of 12.

**What happens.** The young colony eats its founding stores and grows by about a fifth to a half a year. Fields are
planned for the mouths of today (`agriculture.plan.coverage` 1.5 times the need): a field broken this year is sown
next spring and reaped next autumn, so it feeds the mouths of a year or two ago. By years 4 to 6 the store is empty, the
seed is eaten, the hungry reap late and slowly, and the corn left standing is the next famine. Meanwhile about half of
the hands look for wild food, which gives the same few dozen units a year whoever goes: 30 foragers brought in 31
food in a year in which their colony needed 291.

| One cause changed | Ruins of 12 | 2909029 | 2909041 | 2909043 |
|---|---|---|---|---|
| The game as it stands | 12 | 4 | 4 | 4 |
| Fields for 2.25 times the need | 5 | 0 | 4 | 1 |
| Fields for 3 times the need | 7 | 0 | 4 | 3 |
| Births always held back | 7 | 0 | 3 | 4 |
| Fields 2.25 and births held back | 5 | 0 | 4 | 1 |
| No failed harvests in a row | 8 | 0 | 4 | 4 |
| Half the reaping work (diagnostic) | 8 | 0 | 4 | 4 |
| No distance limit on field work | 9 | 1 | 4 | 4 |
| Sowing takes no seed (diagnostic) | 0 | 0 | 0 | 0 |

- **A missing choice on two worlds.** How much land to break is fixed by a number nobody decides: neither the council
  nor the model has a lever for it, which is why all four players fell together in E315. On six other hard worlds (two replays
  each) 2.25 ruined nobody, with colonies of about the same size at year 12.
- **Not the seed.** Over the 24 games of E315 a grain sown gave back 3.6, inside the source's 2.3 to 4.0. The price of
  seed is what makes a famine feed itself, and it is realistic.
- **A small fault.** In the first weeks of autumn some hands far from home take another foraging trip instead of the
  harvest, because fields beyond `workPlan.landReach` do not call them (14 to 36 trips an autumn on two of the worlds). Mending it alone does not
  save the colonies.
- **2909041 is not explained.** Its fields gave back 1.6 grains and then 1.0 for one sown in years 4 and 5, and nothing
  realistic tried here saves it. It may be an honest risk.

A higher fixed number would only make the game easier. **What would serve the aim is a lever**, with a price on both
sides: too little land and the colony starves, too much and seed and hands go to corn nobody reaps. The second half is only hinted
at (3 times did no better than 2.25, 7 ruins against 5, within chance), so it has to be measured first (5.3).

### 5.3 The land to break is a choice (2026-12-25, E317; adopted)

The user asked to measure it and gave the night to go on with the result. The council played, `agriculture.plan.coverage` held
at one value; two replays a world; "ruin" as in 5.2. Rules written before each set, all on worlds never used.

**Clearing a wood was five times too cheap.** Opening forest took about 32 man-days an acre in 1860, grassland about
1.5 (Primack's table, as cited by a later paper; another author lowers the first to 20). Primack's own open page says
five acres of forest a year, beside the crops, was about the limit for a farm family. A field is 3.2 hectares, 7.9
acres, and a tick 11 hours: 26 ticks for open ground (the game's 20 stays) and 550 for a wood, against 120 in the game. So
`agriculture.clearing.workTicks` is 530, shared by `hands` 5 (**design choice**: five men fell a wood, each his part). About a third of
a young colony's fields come from the forest. The mend changes little by itself: 7 ruins of 64 against 6.

**Both sides have a price.** 32 worlds, clearing at its price (1.5 is the custom, 16 only maps the curve):

| Land for how many times today's need | 1 (old clearing) | 1.5 | 2.25 | 4 | 8 | 16 |
|---|---|---|---|---|---|---|
| Ruins of 64 | 11 | 7 | 5 | 0 | 1 | 9 |
| Dwarves in year 12 | 130 | 179 | 223 | 244 | 161 | 100 |
| Ore worked by year 12 | 1,101 | 2,953 | 5,624 | 8,887 | 3,638 | 1,370 |
| Hands on the fields | 18% | 27% | 32% | 38% | 48% | 58% |
| Corn left standing | 7% | 8% | 10% | 14% | 26% | 36% |

Too little starves the colony; too much takes the hands from everything else and leaves the corn standing. The best was
found by looking, so it was tested again on two other sets of 32 worlds, with 1, 4 and 8:

| Set | Ruins of 64 (1, 4, 8) | Dwarves in year 12, 1 against 4 | 8 against 4 | Verdict by its rule |
|---|---|---|---|---|
| 2911001 | 8, 4, 7 | x0.65 (3.7 SE) | x0.57 (2.9 SE) | **fails**: "too little" was to be judged by ruins alone, 5 worlds to 2 |
| 2912001 | 12, 1, 4 | x0.55 (4.8 SE) | x0.43 (3.3 SE) | **holds**: one measure for both sides, people |

The first rule measured its two sides differently, which was my mistake; the second set was declared the last one
before it was played.

**Adopted:** the council lever `land`, from 1 to 8 times today's need, with the custom of 1.5 in the middle. The council keeps the
custom. So the game is no easier for it, and breaking land ahead of the mouths is something a player can learn. In
whole Ages (12 hard worlds, old clearing) the council ends 7 with 1.5, 11 with 2.25 and 10 with 4, with as many avoidable
deaths (3.8, 3.3, 3.9 per 100 dwarf-years): land saves the young colony, not the grown one from its later famines.

**Tried and removed:** fields planned by the growth the cradles foretell, 1.5 years ahead (4 ruins of 64 against 6, worse
on 3 worlds and better on 2: not promising by its rule). The planner's estimate of a field's yield was checked too: right
on average, wrong in the poor years.

### 5.4 Does the model learn it? (2026-12-25 and 26, E318-E327)

The champion, with the `land` head grafted, was continued for 480 episodes (85 minutes) on the game of 5.3. Then the council, the
champion and the trained policy played 24 worlds never used (12 hard, 12 standard) to the first Age end or 40,000 ticks. Rule written before
training: it learns when it beats the council world by world (section 6, rule 2) with p <= 0.05 and ends no fewer Ages.

| Player | Ages ended of 24 | Died out | Avoidable deaths per 100 dwarf-years, mean of worlds | Dead of want |
|---|---|---|---|---|
| Council | 18 | 2 | 1.9 | 1,794 |
| Champion | 17 | 2 | 3.2 | 18,690 |
| Trained | 20 | 2 | 2.7 | 13,849 |

- The council fails 6 Ages of 24 on this set, with no number raised for it (16 of 96 over the four sets, E321 included).
- **Not yet learnt.** The trained policy is better than the council on 3 worlds and worse on 5 (p 0.86). Two more Ages are
  within chance.
- **How it loses.** Both policies let the colony overshoot (peaks of 5,000 to 7,000 dwarves on some hard worlds), and
  a famine then takes thousands. The trained one also breaks less land than custom in the first five years, the opposite of what 5.3 found
  best.

**Is there something to learn?** Twenty-four other new worlds, rule written before: play pays when one of two fixed ways of
playing beats the council world by world with p <= 0.025 and ends no fewer Ages.

| Player | Ages ended of 24 | Died out | Avoidable deaths per 100 dwarf-years, mean of worlds | Dead of want |
|---|---|---|---|---|
| Council | 19 | 2 | 1.6 | 7,823 |
| `land`: the council with land for 4 times today's need | 23 | 0 | 1.5 | 15,903 |
| `wise`: the same land, and restraint in births all game | 21 | 0 | 0.7 | 158 |

- **Not shown by the rule:** `land` is better on 6 worlds and worse on 4 (p 0.38), `wise` 7 to 4 (p 0.27).
- **Seen, not proved:** `land` ends 4 more Ages, and `wise` loses hardly anyone to hunger. Each has its cost: `land` still
  overshoots on some hard worlds, `wise` ends its Ages later than `land` (x1.19).

**A second cycle (E319).** 270 more episodes from the first trained policy, then 24 other new worlds. Rules written before:
the learning rule as above; and, for land, only the worlds where one of the two ends its Age.

| Player | Ages ended of 24 | Died out | Avoidable deaths per 100 dwarf-years, mean of worlds | Dead of want |
|---|---|---|---|---|
| Council | 22 | 0 | 2.5 | 26,063 |
| `land` | 24 | 0 | 0.2 | 253 |
| Trained, second cycle | 21 | 0 | 2.0 | 18,476 |

- **Not learnt:** better than the council on 5 worlds and worse on 3 (p 0.36), with one Age fewer. It breaks even less
  land in the first five years (lever 0.21, about 1.2 times the need) and more only later.
- **Land saves Ages: not shown** by the rule for this set (2 worlds to 0, p 0.25). By the measure of section 6, not
  declared for land here, it is better on 7 worlds and worse on none (p 0.008).
- **What it means.** Both ends of the land lever cost, but one value near 4 is good on nearly every world tried. That is a
  setting, as family and providers were (section 6), and not yet a decision that depends on the world.
- **Why the training misses it** is found below (E320).

**Why the training misses it (E320).** The trainer gives a choice credit for what follows it within about 0.4 years
(`gaeLambda` 0.97, 33 decisions); what comes later reaches it only through the critic. Breaking land costs hands at once and pays
years later.

- **The push is missing.** On 192 exploring episodes the push towards more land in the first 3.5 years is nil (-0.4
  standard errors); with a reach of 4 to 5 years (0.997), on the same episodes, it is there (2.7).
- **It is the cause.** Four pairs of small trainings from the same policy, the reach the only difference: the short one lowers
  the early land lever from 0.31 to 0.16, the long one raises it to 0.42, in all four pairs.
- **Not yet better play.** At year 10 people and ore are level, and 0.42 is still only 1.4 times the need. Winning more
  Ages is untested.
- **A second fault, not this cause:** training episodes that start from the founding have the Age's end off, so working the lode pays
  nothing there and the policy does not see it, while every judged game has it.

**A full training with the longer reach (E321).** The second cycle again, `gaeLambda` 0.997 the only change, then 24
other new worlds. Rules written before: the learning rule as above, and the same comparison with the second cycle.

| Player | Ages ended of 24 | Died out | Avoidable deaths per 100 dwarf-years, mean of worlds | Dead of want |
|---|---|---|---|---|
| Council | 21 | 1 | 2.5 | 7,385 |
| Trained, second cycle (short reach) | 19 | 2 | 3.5 | 14,363 |
| Trained, long reach | 23 | 1 | 3.3 | 17,199 |

- **Not learnt:** better than the council on 3 worlds and worse on 5 (p 0.86).
- **The longer reach plays better: not shown:** 5 worlds to 3 over the second cycle (p 0.36).
- **Seen, not proved:** it ends 4 Ages the second cycle loses and loses none the other ends (p 0.06, a comparison not
  declared before). It breaks more land early here too (lever 0.43 against 0.22).
- **How it loses:** by famine, on two standard worlds too, where the other two players do not starve so. On one it
  holds births wide open and falls from 689 dwarves to 145 in two years; on the other it keeps births low but gives
  almost no hands to food and no weight to reserves, and falls from 98 to 11.

**The hint checked (E322).** Ages alone, declared before, on 36 hard worlds never used, the same three players.

| Player | Ages ended of 36 | Died out | Avoidable deaths per 100 dwarf-years, mean of worlds | Dead of want |
|---|---|---|---|---|
| Council | 34 | 0 | 1.9 | 15,102 |
| Trained, second cycle (short reach) | 30 | 0 | 3.1 | 26,399 |
| Trained, long reach | 28 | 2 | 3.4 | 26,562 |

- **The longer reach does not end more Ages:** 3 worlds to 5 against the short one (p 0.86). The 4-0 of E321 did not
  come back.
- **Neither trained policy keeps up with the council:** 0-6 and 1-5 on Ages, though where both end the Age the trained ones
  end it sooner (x0.87 and x0.89).
- **Where they lose it (seen, not declared before):** a fall below half the dwarves within two years comes to every
  player, on 10 to 12 worlds of 36. The council meets it mostly early, in a small colony that recovers in time; the
  trained policies mostly from year 20 on, in colonies of hundreds or thousands.
- **Next:** whether the reward pays the play that ends Ages: it does (E323, below).

**Why the training did not beat the council (E323-E325, 2026-12-26).** A night of tests on the frozen game, each rule written
before its games.

- **The reward is not at fault.** It scores land for four times the need above the council (+6,085 a world, t 3.2), and on
  all 16 worlds where one player ends its Age and the other does not, the one that ends it earns more.
- **Small batches are mostly noise.** Twin trainings on 8 episodes an update move in directions of their own (cosine
  0.10-0.17); on 64 they agree (0.67), but gain nothing measurable in ten years. Not the whole cause.
- **Three suspects dropped:** the old habits on births and food hands (handing them to the council does not beat the policy),
  the lode missing from the founding episodes, and the land lever, which does not pay for the trained policy (-11 a world,
  t -0.1).
- **The trained policy fails late, by how it leads.** Sixty new hard worlds, the lead changing hands at year 20:

| Leads to year 20 | Leads after | Ages ended of 60 | Late failures | Died out | Median end, year |
|---|---|---|---|---|---|
| Council | Council | 53 | 10 | 2 | 35.9 |
| Trained (long reach) | Trained | 49 | 20 | 2 | 32.0 |
| Trained | Council | 57 | 12 | 1 | 32.8 |
| Council | Trained | 45 | 21 | 3 | 35.7 |
| From nothing, on this game | the same | 54 | 12 | 3 | 32.0 |

  A late failure is an Age not ended by year 50, or a fall of the people to a third or less after year 20. Led by the trained policy
  after year 20 the failures rise by 0.16 a world (t 3.8); led by it before, by 0.01 (t 0.2), with the Age ended 3 years
  sooner (t -4.4). So it did learn the first half of the game.
- **From nothing it plays level with the council.** A policy trained on this game alone (2,048 episodes of fifteen years, the
  lode on, no earlier policy, two hours) is not told apart from the council on Ages (4 worlds to 3), and
  ends them about 4 years sooner (t -5.6, a comparison not declared before). More of its dwarves die of avoidable causes. It is one training.
- **Still open:** why the older policy leads badly late. Not having seen late colonies is not enough to explain it, since the
  one trained from nothing never saw one either.
- **Next:** a second training from nothing with another seed, and both against the council on new worlds, with the Age's end
  declared as the measure: done, below.

**From nothing, the model beats the council (E326, 2026-12-26).** The second training differs from the first only in its
seed. Seventy-two worlds never used, 48 hard and 24 standard; the rule was written before the training: the Age ended clearly
sooner, and no worse on people, Ages not ended and colonies died out.

| Player | Ages ended of 72 | Hard, of 48 | Standard, of 24 | Died out | Median end, year | Age end against the council |
|---|---|---|---|---|---|---|
| Council | 63 | 40 | 23 | 3 | 32.4 | |
| First from nothing | 66 | 42 | 24 | 3 | 29.0 | 4.2 years sooner (t -7.9) |
| Second from nothing | 67 | 43 | 24 | 4 | 25.1 | 7.0 years sooner (t -9.4) |

- **Both pass, so it is not one training's luck.** They also have more people over the years both lived (x1.39 and x1.37).
- **More Ages ended is not shown** (3 worlds to 0 and 5 to 1): what they gain is time.
- **They pay in lives.** Their avoidable deaths a dwarf-year exceed the council's on 55 and 59 of the 72 worlds; over all
  worlds the second's cost is 3.6 times the council's, most of it in the few colonies that grow to thousands.
- **Still open:** whether a longer training closes the Ages still lost and spares lives.

**The second passes the official gate against the champion (E327, 2026-12-26).** The gate's own rule, unchanged. The Age ended
sooner than the champion's on 16 worlds (6.9 years, t -3.6) and again on 24 fresh ones (9.3 years, t -5.5), with no fewer
people and no more colonies died out; over the first ten years, on 40 worlds, it loses no more dwarves to avoidable causes.
Counted afterwards, it ends 39 Ages of 40 against the champion's 30. The champion learnt the easier game before this
document, so the gate says that it is out of date; how well the new policy plays is better read against the council
(E326). It is the champion since the same day, on the user's yes.

## 6. How a set of pieces is judged

Fixed on 2026-12-21, before the reduced test. Reduced test: ten games of set D (every fifth, five standard and five
hard), to 30,000 ticks, stopped at the first Age end, for four players: council, trained champion, neglect, random.
The champion was trained on the easier game, so its result is a floor.

The pieces are promising when all of these hold:

1. **Felt:** in at least half of the council's games the food store falls under 2 months in some season.
2. **Skill:** the council ends at least as many Ages as neglect and as random, and ends more than at least one of them.
3. **Not a slaughter:** the council loses at most 3 of 10 colonies.
4. **A way out:** of the council's games with under 1 month of food in some season, at least half later reach 3 months.
5. **Honest deaths:** no cause of death rises that the pieces do not explain (hunger, and disease among the weak).
   Made measurable on 2026-12-22 and stricter before each fresh test: of the dwarves dead of hunger and thirst, all
   players together, at most 5% may die while a month of food, ready or in sheaves, has lain there for a whole month.

On the fresh tests (24 worlds, to 40,000 ticks) rule 1 asks 12 of the council's 24 games and rule 3 at most 7 lost.

With threshing on, food still in sheaves counts as food in store in rules 1 and 4 (fixed before that test): a full barn
with little of it threshed is not hunger.

**Rule 2 since 2026-12-23 (E309), for the tests to come.** Counting Ages ended hangs on one or two games of 24, and a
colony that loses thousands counts like one that loses nobody. So the council is compared with neglect and with random
choices world by world, the most serious difference first: who ends the Age (then who is still alive), then fewer
avoidable deaths per 100 dwarf-years by at least 0.5 (**design choice**), else a draw. The council must win more worlds
than it loses against both, one-sided sign test p <= 0.05. The three series played on nearly today's game fail it:

| Council, worlds won - lost (draws), of 24 | Neglect | Random |
|---|---|---|
| E305, fifth test | 7 - 1 (16) | 6 - 1 (17) |
| E306, the mends | 7 - 3 (14) | 4 - 1 (19) |
| E307, births that follow hunger | 10 - 3 (11) | 4 - 3 (17) |

The council is ahead every time, by little: in 37 of the 72 worlds no player suffers. **The levers matter too little.**
A player who draws every lever once and keeps it all game ended 17 Ages of 22 against the council's 19, and the council
won 6 of those worlds, lost 3 and drew 13. Holding every lever at its default drew 12 of 16 with the council. (Both
series stopped by the user at 38 of 48 games, when the missing ones could not change the first result.) So before a new
hardship, the choices need a weight of their own (section 5, item 5).

**Which levers weigh (2026-12-24, E310, first step).** One lever at its lowest or highest for the whole game, the others
at their default, on four hard worlds (104 games). By the rule written before the games (one end better on at least 3 of
4 worlds and never worse) four of twelve pass:

| Lever | Better end | Worlds won - lost (draws) |
|---|---|---|
| family | restraint | 4 - 0 (0) |
| delvers | few | 4 - 0 (0) |
| guards | many | 3 - 0 (1) |
| providers | few | 3 - 0 (1) |

Luck alone would pass about two of twelve, so this is a list to confirm on new worlds, not a verdict. Luck is large:
every lever moved by 0.01 takes one world from 1.3 to 8.6 avoidable deaths per 100 dwarf-years. The other eight levers
are **not seen**, which is not "useless": four worlds show large effects only. Family stands out: with restraint 0 to
0.6 dead of want per 100 dwarf-years on each world, with growth 8 to 21, and the Age ends no later on the whole. The
council preaches growth whenever the barn holds more than 0.9 years of food; the second step tests whether that costs
it lives. A lever with the same best end everywhere is a setting to learn once, not a choice: item 5 of section 5
stands.

**The second step (2026-12-24, E311).** The four on eight other worlds prone to trouble (80 games), the better end
named and the rule written before the games (one-sided sign test, p at most 0.05):

| Lever | End expected better | Worlds won - lost (draws) | Verdict |
|---|---|---|---|
| family | restraint | 7 - 0 (1) | confirmed |
| providers | few | 7 - 1 (0) | confirmed |
| delvers | few | 4 - 4 (0) | not confirmed |
| guards | many | 1 - 5 (2) | not confirmed, the other way round if anything |

So two levers of twelve are known to weigh, and each has one better end on nearly every world. With restraint all eight
games end the Age and nobody dies of want; with growth five of eight end it, with 9.5 dead of want per 100 dwarf-years
on average. The council with its family rule replaced by restraint wins five worlds and loses two (1 draw, p 0.23): **not
enough by the rule, so the council's rule stays**. Restraint is no cure either: on one world the council so held grew to
567 dwarves and then lost 406 of them to hunger.

Not planned, so a hint only: the default levers with restraint, held all game, beat the council on six of the eight
worlds and lose none (2 draws). If new worlds say the same, a fixed line plays better than the council that reads the
colony, which is the opposite of what the game is for. What is missing is a price for restraint: a small colony gives up
nothing the Age needs (its Age ended sooner on three of the five worlds where both ends finished it).

A promising set goes to the complete set (set D and the fresh games). Missing rule 1 or 2 means the next piece of
section 5 is needed; it never means a harsher number.

## 7. Sources

- Yield per seed: [British Agricultural History Society, crop yields database](https://www.bahs.org.uk/crop-yields-database/the-data/);
  [review of nearly 3,000 harvests](https://informahealthcare.com/doi/abs/10.1080/03044181.2023.2250952).
- Failed harvests in a row: [Bekar, Persistence of harvest shocks in medieval England](https://resolve.cambridge.org/core/journals/journal-of-economic-history/article/persistence-of-harvest-shocks-in-medieval-england/6FA43B18979CF1BFB857A9F91D1379AB).
- 1315-1316, harvests about 40% and 60% below normal: [summary of Campbell](https://www.medievalists.net/?p=26302).
- Work under hunger: [National Academies, Not Eating Enough](https://www.nationalacademies.org/read/5002/chapter/19).
- Threshing by the day: [British History Online, Medieval agriculture](https://prod.british-history.ac.uk/node/88475).
- Cereals a person, labour by the hectare: Shukurov et al. 2015, [Productivity of pre-modern agriculture in the
  Cucuteni-Trypillia area](https://arxiv.org/pdf/1505.05121) (the passages used, in sections 5 and 8.1, read in the text).
- The flail's day: [Tools and Tillage, Threshing machines](https://digi.ub.uni-heidelberg.de/diglit/tools_tillage1972_1975/0023).
- Storage: [Royal Society review, table](https://pmc.ncbi.nlm.nih.gov/articles/PMC2935112/table/RSTB20100126TB5);
  [McCloskey and Nash, Corn at Interest](https://deirdremccloskey.com/docs/graham/nash.pdf).
- Water: [Sphere standard, access and water quantity](https://sphereprototype.conted.ox.ac.uk/standards/watersupply/accessAndWaterQuantity.html).
- Births in hunger: [Stein and Susser 1975](https://digitalcommons.wayne.edu/humbiol/vol47/iss1/11), abstract only, and
  [births in the famine area, 2023](https://www.nature.com/articles/s41537-023-00416-2), as a search summary;
  [Kelly and O Grada, the preventive check](https://www.ucd.ie/economics/t4media/WP11_10.pdf).
- Marriage and land in a full village: Netting, through [Törbel](https://en.wikipedia.org/wiki/T%C3%B6rbel) (encyclopedia summary).
- Doubling in 25 years: [Malthus, Essay on Population, 1798](https://www.marxists.org/reference/subject/economics/malthus/ch06.htm).
- Deaths by age in famines: [Dutch Hunger Winter study](https://pmc.ncbi.nlm.nih.gov/articles/PMC10927613/);
  [The physics of large-scale food crises](https://ar5iv.labs.arxiv.org/html/1807.05100).
- The cattle plague of 1319-1320: [Slavin 2012](https://ehs.org.uk/article/the-great-bovine-pestilence-and-its-economic-and-environmental-consequences-in-england-and-wales-1318-501/).
- Wild food by the day: Lee's figures in [Original affluent society](https://en.wikipedia.org/wiki/Original_affluent_society).
- Manorial yields, their variation: [Pretty, Sustainable agriculture in the Middle Ages](https://eprints.bbk.ac.uk/id/eprint/17662/1/sustainable.pdf) (read in the text).
- 1315-1316 net of seed, harvest variation: [Campbell and O Grada, 2009 draft](https://pseweb.eu/ydepot/semin/texte0910/OGR2010HAR.pdf) (read in the text).
- Brewing in the famine: [Sharp 2013](https://ehs.org.uk/article/royal-paternalism-and-the-moral-economy-in-the-reign-of-edward-ii-the-response-to-the-great-famine/) (abstract).
- Scurvy: [the Sorby study and its new analysis](https://www.washington.edu/news/2021/08/16/new-analysis-of-landmark-scurvy-study-leads-to-update-on-vitamin-c-needs/) (summary; the cabbage's content comes from a table of unstated basis).
- Half rations: [the Minnesota experiment, FAO](https://www.fao.org/4/M2758E/M2758E00.htm).
- Working days: White 1965, 250 a year, in Shukurov et al. 2015, section 8.2 (above, read in the text).
- Rainy days: [Met Office, averages 1991-2020](https://www.metoffice.gov.uk/research/climate/maps-and-data/location-specific-long-term-averages/gcrjm9u5n).
- Occupations in 1381: [Campop, Agriculture](https://www.campop.geog.cam.ac.uk/blog/2024/12/12/agriculture/) (read in the text).
- Labour on the manors by the acre: [Allen 2005](http://piketty.pse.ens.fr/files/Allen2005.pdf) (search summary only, the text could not be opened).
- Clearing land: [Primack 1962](https://www.cambridge.org/core/journals/journal-of-economic-history/article/land-clearing-under-nineteenthcentury-techniques-some-preliminary-calculations/B4206F7511C1FACD578653E74A11C095)
  (open page: the family's five acres a year); his man-days an acre as cited by
  [Vandenbroucke 2006](https://economics.ucr.edu/wp-content/uploads/2019/11/Vandenbroucke12-4-06.pdf) (search summary).
- Firewood: [Swedish household estimates](https://journals.ub.umu.se/index.php/jns/article/download/639/338).
- Farm labour: [Cambridge Group, agriculture](https://www.campop.geog.cam.ac.uk/blog/2024/12/12/agriculture/).

Apart from those marked as read in the text and Shukurov et al., these were read as search summaries, not as full texts. Check the figure in the text before relying on it further.
