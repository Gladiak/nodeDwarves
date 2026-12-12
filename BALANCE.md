# Labour and balance: what a dwarf is worth

Analysis, 2026-12-10 (the user: "more dwarves, more workforce; the whole game should be tuned to be well balanced").
The measurements are recorded as E222 in `DEVELOPMENT.md`; the proposals here are ideas until the user adopts them
and each is measured.

## 1. How it was measured

- **A catalog of every labour sink in the code** (work plan, castes, task providers, structures, Underrealm crew,
  guild, patrols, scholars, gathering): who may do it, what triggers it, how many workers it can absorb.
- **A labour census of real games** (`experiments/runs/2026-12-10_labour/labour_census.js`, game 3.7.0, council,
  16 set D games: every third, 8 standard and 8 hard, to the first Age end): every 100 ticks, by caste, who is
  able, busy, idle, below ground, and at what job; the stores and their flows; the births' capacity terms; the ore
  coming in.
- **The same games with the family lever forced** (`demography.prosperity.shift`, the council's `family` lever):
  `u` 0, fewer births (shift +0.3), and `u` 1, more births (shift -0.25), beside the council's own choice. Same
  worlds, same rules, only the number of dwarves changes.

## 2. Findings

### 2.1 Half the colony is idle, at every size

| Population | Adults | Idle share of able adults | Below ground | Providers idle | Builders idle | Delvers idle (surface) | Guards idle |
|---|---:|---:|---:|---:|---:|---:|---:|
| 0-100 | 31 | 36% | 1% | 47% | 22% | 21% | 38% |
| 100-200 | 113 | 57% | 7% | 68% | 43% | 40% | 51% |
| 200-400 | 247 | 56% | 10% | 65% | 44% | 75% | 49% |
| 400-700 | 485 | 56% | 10% | 64% | 45% | 50% | 53% |
| 700-1,000 | 729 | 61% | 10% | 72% | 47% | 56% | 57% |
| 1,000+ | 1,088 | 60% | 10% | 68% | 51% | 82% | 55% |

From 100 dwarves on, the idle share stays between 56% and 61% however large the colony grows. Forcing more or
fewer births leaves it where it is (0.51-0.59 in every arm).

### 2.2 What the busy do

The adults' jobs at 400-1,000 dwarves (share of all adults): **fetching water 16.6%**, guild parties 7.4%, the
Underrealm crew 9.9% (miners 3.9, guards 3.5, haulers 2.5), fields 3.6%, patrols 1.9%, granaries 1.7%, surface
mines 0.9%, wood 0.9%, herds 0.8%, houses 0.5%, fishing 0.5%, stone 0.3%, structure upgrades 0.2%, the armory 0.1%,
the temple 0.1%. Water hauling is the largest single job of the colony; the production of materials, crafts and
upgrades together takes under 3% of the adults.

### 2.3 Why: work is capped, gathering stops, castes are locked

- **Fixed caps that do not grow with the colony**: 2 mines of 4 miners (8 workers), the armory's 2, one structure
  upgrade and one tool upgrade in the whole colony at a time, 2-6 logging camps, 3 hunting lodges, breweries up to
  16, one workshop, forge, alchemy lab and temple, 12 watchtowers, fishing huts and weirs set by the map, one canal
  digger, one ruins expedition at a time (3 after the last room), and one site at a time for wells, latrines, the
  hospital and outposts.
- **Gathering stops at the targets**: food and water are gathered up to 1.28 times a target of 76 + 0.74 a dwarf
  and 78 + 0.68 a dwarf, wood and stone up to 8 + 0.08 and 6 + 0.06 a dwarf; once there, `computeShortages` returns
  nothing and the gatherers stand. Mines and logging camps work their shifts only while stone or wood is under its
  target.
- **Castes lock the work**: provider tasks go to providers only (outside the levy), every other task to builders
  only; guards and delvers take no task at all; providers never gather wood or stone. The fields' work is seasonal
  (sowing in spring, harvest in autumn), so providers stand in summer and winter: 64-72% of them idle.
- **The guild keeps 20-30% of the able adults at home** by rule, and sends 10-25% away.

### 2.4 Water is the only limit to growth

- The births' capacity is the smallest of three terms (the land's food, the water, the food really produced). From
  100 dwarves on, **water is the smallest 80-100% of the time**; the land's food never is.
- **The land is far from full**: the food need is 0.34-0.39 of the land's potential at every size.
- **Food is twice the need**: food sufficiency 1.3-2.1 and 10-17 months of food in store, against water
  sufficiency 0.4-1.0 and 2.2 months of water. Fields are planned at 1.5 times the need (`agriculture.plan.coverage`).
- **Wells set the pace**: 100 wells at tick 16,000 for 828 dwarves (one for 8), planned one site at a time when the
  water's potential falls under 1.3 times the need. Housing is never short: 2.1-2.2 beds a dwarf at every size.

### 2.5 The ore does not grow with the dwarves

- Iron coming in per 1,000 ticks: 47 (under 100 dwarves), 270 (100-200), 632 (200-400), 1,069 (400-700), 1,194
  (700-1,000), 1,199 (1,000+). **It stops growing at about 500 dwarves.**
- Iron mined to tick 12,000: 5,578 with fewer births, 5,932 with the council, 5,789 with more (standard), with
  259, 633 and 801 dwarves. Three times the dwarves, the same ore: the mines (8 places) and the floors' nodes bound it,
  not the workforce.
- The Underrealm crew is the delver caste (about 10% of the adults), all of it below ground once a floor is open.

### 2.6 More dwarves do not end the Age sooner

| Standard (8 games) | Fewer births | Council | More births | More - fewer (SE) |
|---|---:|---:|---:|---:|
| Population at 12,000 | 259 | 633 | 801 | +541 (29) |
| Population at the Age end | 476 | 1,166 | 1,425 | +949 (139) |
| Age end | 18,439 | 19,257 | 20,299 | +1,859 (2,338) |
| All artifacts found | 16,688 | 17,500 | 18,550 | +1,863 (2,333) |
| Tools level at the Age end | 15 | 17 | 17 | +1.6 (0.5) |
| Avoidable deaths a game | 15 | 12 | 15 | -0.5 (5) |
| Machine time a game | 85 s | 215 s | 444 s | |

| Hard (8 games) | Fewer births | Council | More births | More - fewer (SE) |
|---|---:|---:|---:|---:|
| Population at the Age end | 500 | 1,129 | 1,873 | +1,373 (301) |
| Age end | 19,391 | 19,468 | 24,238 | +4,902 (2,534) |
| Deep floor 8 reached | 15,971 | 15,225 | 18,388 | +2,100 (1,887) |
| Avoidable deaths a game | 17 | 14 | 23 | +6 (6) |

A colony of under 500 dwarves ends its Age as soon as one of 1,200, and in the hard tier sooner than one of 1,900;
it costs a fifth of the machine time. Today the extra dwarves eat, drink, fetch water and stand.

### 2.7 Surpluses with no use

Over the first Age a game takes in 16,830 wood, 24,450 stone, 13,937 iron and 2,379 mithril; it spends 97% of the
wood and 99% of the stone, 79% of the iron and 56% of the mithril. At tick 16,000 the store holds 1,885 stone,
3,650 iron and 897 mithril, and 16.7 months of food.

### 2.8 A precedent

Winter fuel (E197, removed) gave the idle hands a real job (firewood for the winter): idle fell by 0.17-0.25, but the
Age ended 1,600-2,800 ticks later. With today's Age end anything that asks the economy for more work competes with
the ruins (wood and stone under half their target stop the expeditions) and gives nothing back on the Age's path.

### 2.9 Without castes (E223)

The same 16 games played twice more on a scratch copy of the game (`castes.mode`, not in the game): **open work**
(providers, builders and delvers take any work at full pace; the guards stay soldiers who gather in peace) and **no
castes** (the guards work too, and the Underrealm crew, of the delvers' size, and the ruins' parties are drawn from
every adult, guards first for the parties). Paired by game against today's castes:

| All 16 games | Today | Open work | No castes | Open - today (SE) | None - today (SE) |
|---|---:|---:|---:|---:|---:|
| Idle share of able adults | 0.51 | 0.46 | 0.45 | -0.05 (0.01) | -0.06 (0.01) |
| Idle share from tick 8,000 | 0.58 | 0.56 | 0.55 | -0.03 (0.01) | -0.03 (0.01) |
| Stone mined to 12,000 | 11,023 | 12,029 | 11,875 | +1,006 (472) | +852 (349) |
| Iron mined to 12,000 | 5,494 | 5,936 | 5,893 | +442 (346) | +399 (250) |
| Tools level at 12,000 | 14 | 15 | 15 | +1.1 (0.2) | +0.9 (0.3) |
| Age end | 19,362 | 22,419 | 19,595 | +3,057 (1,744) | +233 (1,097) |
| Age end, standard | 19,257 | 20,159 | 17,431 | +902 (1,932) | -1,825 (791) |
| Age end, hard | 19,468 | 24,679 | 21,758 | +5,211 (2,825) | +2,291 (1,823) |
| Second-half population, common span | | | | +1 (11) | +6 (13) |
| Avoidable deaths a game | 13 | 16 | 12 | +3 (2) | -1.6 (1.1) |
| Ruins deaths a game | 1.1 | 0.4 | 0.3 | -0.75 (0.25) | -0.81 (0.29) |

Castes are not why the colony stands idle: without them idle falls by 3-6 points and the job mix hardly moves
(fetching water still 18% of the adults). The few hands they free mine a little more stone and iron (+8%) and raise
the tools a level sooner, but the Age does not end sooner: with open work the hard tier ends later (deep floors
later, more deep raid deaths); with no castes the standard tier ends 1,800 ticks sooner and the hard tier 2,300
later, the same on the whole. Neither passes the efficiency rule in every tier. The idle hands have no work to take,
with or without castes.

## 3. Diagnosis

The colony's size is decoupled from its goals. Production capacity is fixed (a handful of buildings with a handful
of places each), gathering stops at small targets (the castes add little: without them idle falls by only 3-6 points, 2.9), and the
Age's path (the ruins and the deep floors) is gated by readiness and fixed node counts, not by labour. The only limit
to growth is water, met by building wells one at a time. So a colony grows until water stops it, and every dwarf
beyond about 500 adds consumption, deaths and machine time, and no progress.

## 4. What a balanced game would look like

1. **Every dwarf has a use, with diminishing returns.** The marginal worker adds less than the one before, never
   nothing: capacity grows with what the colony invests (buildings, levels, depth), so labour and investment
   together set the pace.
2. **The Age's goal is fed by labour.** More well-employed dwarves end the Age sooner, up to the limits of land,
   water and safety.
3. **A visible limit to size, chosen by the colony.** Water, land and housing are real constraints the player sees in
   the Colony Report; growing beyond them costs (crowding disease, thirst, raids drawn by wealth).
4. **Surpluses have a use.** What is produced beyond need serves the goal or the next Age (the lode, the caravan,
   trade), or it is not produced.
5. **The castes steer, they do not lock.** A caste is a vocation (pace, experience), and an idle dwarf helps other
   work at a lower pace.

Proposed balance measures (for specification v5, the user's decision), read from the census added to
`experiments/solidity_probe.js`:

| Measure | Today | Proposed band |
|---|---|---|
| Idle share of able adults, first Age | 0.56-0.61 | 0.20-0.40 (slack for crises stays) |
| Labour elasticity: Age end, more births against fewer | +1,859 standard, +4,902 hard | earlier, or equal within one SE |
| Ore intake per 1,000 ticks, 1,000 dwarves against 500 | x1.1 | x1.4 or more |
| Births' binding term | water 80-100% | reported (the colony's limit, shown to the player) |
| Unspent share of the Age's intake | iron 21%, mithril 44% | reported |
| Machine time per first Age | 215 s a game (council) | reported (alarm as today at 15,000 dwarf-years) |

## 5. Proposals

Each behind a switch, off until measured, in this order (it follows the dependencies):

- **B1. Work that grows with investment** (built behind switches and measured with the lode in E224: the same lode
  worked out about 6,400 ticks sooner at the same population; labour counts up to the council's size; `LODE.md` 13). A mine's places grow with its level (for example `minersPerMine` 4 plus
  one every two levels), mines per settlement near rock instead of 2 in the colony, the armory's workers with its
  level, the Underrealm's nodes per floor with the exploration of the floor. Upgrades then buy work places as well
  as a percent, which gives them the payback E221 did not find (`LODE.md` decision 6).
- **B2. The lode as the Age end** (`LODE.md`), with B1: the Age becomes labour-elastic, because mining capacity
  grows with mines, levels and depth, and the miners fill it.
- **B3. Castes that steer** (low priority after E223: open work frees few hands and does not end the Age sooner;
  worth a second look only once B1 and B4 create work to take). Outside the levy an idle dwarf with no work of its caste helps the nearest open work of
  another (gathering materials, mine shifts, builder tasks) at a pace penalty (`castes.helpPace`); the quotas still
  set the vocations.
- **B4. Demand that grows with the colony, and a use for the surplus.** Tools wear with the workers who use them
  (an upkeep in iron per worker), the caravan of the next Age provisioned from the stores (`LODE.md`, later stage),
  the fields planned closer to the need (`agriculture.plan.coverage` below 1.5) once B3 lets idle providers help
  elsewhere. Winter fuel (E197) is worth a second look under the lode, where the work it takes no longer competes with
  the ruins.
- **B5. Water as the land's visible limit.** Wells planned in parallel by need (one site at a time today), the
  births' binding limit in the Colony Report, the gathering targets for water held at the months the work plan asks
  for.
- **B6. The cost of size.** Crowding disease and raids drawn by the colony's wealth (`PROPOSALS.md`), so an optimal
  size exists and the family lever is a real choice.

## 6. Measurement plan

1. **The census in the probe** (no game change): idle by caste, job families, the births' binding term, ore intake,
   unspent intake, in `experiments/solidity_probe.js` and its `--compare`.
2. **The balance check**: the family-lever triad (fewer, council, more) on the 16 set D games, about 40 minutes,
   run for the current game and for every proposal; it shows whether labour feeds the goal.
3. **Each proposal**: the efficiency rule of `DEVELOPMENT.md` section 3 on its reduced test, then the complete set;
   the balance measures of section 4 reported beside it, and judged once the user adopts them into the
   specification.
4. **Order**: the census (1), the lode's trigger as a mode (`LODE.md` stage 0), B1 with the lode (they are measured
   together, since each needs the other to show its worth), then B3, B4, B5, B6.

## 7. Decisions (the user)

1. The balance measures and bands of section 4 as part of the specification (v5), or reported only.
2. B1 and the lode measured together (proposed), or the lode first with today's caps.
3. B3: castes that steer or castes that lock as today; after E223 kept as today until B1 and B4 create work.
4. The target size: no cap, the colony grows as far as its limits allow (today's rule), with B6 making size a choice.

## 8. Risks

- **Machine time.** A colony with real work keeps its workers busy; if balance makes larger colonies worth it, the
  first Age costs more machine time (444 s a game at 1,400-1,900 dwarves against 85 s at 500). B6 and the balance
  measures keep it watched.
- **The council and the champion.** New work needs council rules (where idle hands help, how many miners), and the
  champion, trained on today's game, is rescored after every adopted step; a fresh training follows the
  observation changes.
- **Many moving parts.** Each proposal is a switch and a measured step; none is adopted on another's evidence.
