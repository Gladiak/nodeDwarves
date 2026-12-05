# NodeDwarves Evidence: Idle Hands and Avoidable Deaths

This file replaced `STRATEGY.md` on 2026-12-03 as the project's evidence document: the game specification, what
was measured, how to measure, the open steps and the decision log. It starts clean from the two problems left
open by the specification: dwarves standing idle and deaths that could be avoided.

History: the old file holds 121 evidence rows (E1-E121), the plans behind the game v2 systems (G1, P, Q, W, X,
I, T, S, A, R, ...) and the decision log up to 2026-12-03. It stays in git:

```bash
git show 350f27d:STRATEGY.md
```

Section tags such as `STRATEGY.md G1 V3`, `E69` or `plan X` in `AGENTS.md`, `TRAINING.md` and code comments
point to that archive. New evidence rows here continue the numbering from E122.

Contents:
1. Goal and game specification
2. Where the game stands (reference run)
3. Measurement protocol
4. Evidence: idle hands
5. Evidence: avoidable deaths
6. Open steps
7. Tuning surface
8. Evidence rows (from E122)
9. Decision log

---

## 1. Goal and game specification

Goal (user): a solid colony base, then a solid endgame; one Age lasts about 25 game years (about 20,000
ticks, 800 ticks a year).

Specification v1 (agreed with the user on 2026-12-03, judged by `experiments/spec_probe.js` per tier:
standard = the standard game, hard = `compound_crisis`, `underrealm_late_gauntlet`, `full_sim`):

| Target | Rule |
|---|---|
| S1 Age length | standard median first Age end 18,000-22,000 ticks; hard median at most 1.5 x standard; an Age ends within 40,000 ticks in at least 6 of 8 games of each scenario |
| S2 Survival | avoidable deaths at most 1.0 per 100 dwarf-years; hard rate at most 2 x standard; no extinction in standard, at most 1 of 24 in hard; the founders of a new Age never die out |
| S3 Population | first-Age population (from tick 10,000) at least 300, no upper bound (v2); no 20% drop; year-to-year variation at most 0.1 |
| S4 Labour | idle share of able adults 15-35%; hungry or thirsty at most 1% |
| S5 Caps | no cap without a cost or speed reason; alarm (not a target): median first-Age dwarf-years per game at most 15,000 in each tier |

Specification v2 (user, 2026-12-04): the population has no upper bound. A colony grows as far as its land,
water and work allow, and the policy is free to choose how large it grows; the reward already weighs growth
against avoidable deaths (E73). What a large colony costs is machine time (a simulated tick costs roughly in
proportion to the dwarves alive: about 1 s per 1,000 ticks at 110 dwarves, 6 s at 650), so `spec_probe.js`
raises an alarm, outside the targets and the total gap, when the median first-Age dwarf-years of a tier exceed
15,000 (about twice the E148 medians of 7,100-8,100; the largest single games reach 24,000-40,000). Ten
dwarf-years of a crowded map are also a readability cost, handled by the map-occupancy work (open steps).

Avoidable deaths: every death except old age (starvation, thirst, cold, disease, surface raids, deep raids,
ruins expeditions, hunting accidents). Every life counts: an avoidable death must cost more than a new life
can earn (reward rule E73, `src/ai/outcome_reward.js`).

## 2. Where the game stands (reference run)

Reference: E116 (`experiments/runs/2026-12-03_x3/spec_cap_age.json`, git-ignored; commit 58a42c8 game,
council play, set D: 48 games, seeds from 2,800,001, played to 40,000 ticks and stopped at the first Age end).
16 of 20 measured targets pass at the first-Age level; the four misses:

| Target | Standard | Hard | Band |
|---|---|---|---|
| Idle share of able adults | **0.645** | **0.549** | 0.15-0.35 |
| First-Age population | **692** | 579 | 300-600 |
| Year-to-year variation | **0.105** | 0.057 | at most 0.1 |

Passing with margin: median Age end 19,251 (standard), hard 1.13 x; Ages within 40,000 ticks in 22 of 24
standard and 21 of 24 hard games; avoidable rate 0.142 (standard) and 0.193 (hard) per 100 dwarf-years;
no extinction; hungry or thirsty 0.1%.

Avoidable deaths per game to the first Age end, by cause:

| Cause | Standard | Hard |
|---|---|---|
| Deep raids (Underrealm) | 8.9 | 13.9 |
| Surface raids | 1.6 | 9.6 |
| Hunting | 4.2 | 2.6 |
| Disease | 2.5 | 2.1 |
| Ruins expeditions | 1.0 | 0.7 |
| Starvation | 0.1 | 0 |
| **Total** | **18.3** | **28.9** |

The rate already passes S2 by a wide margin, so "fewer avoidable deaths" is now about the largest cause, deep
raids (about half), and surface raids in the hard tier, not about famine.

## 3. Measurement protocol

Rules are fixed before any number, written here before the run, and a change is adopted only by them.

- Pinned Node.js major (`.nvmrc`, `package.json` `engines.node`); the major is part of every cache key (E89).
- Refactors and optimizations are bit-identical: `node scripts/sim_fingerprint.js --save <file>` before,
  `--compare <file>` after must report IDENTICAL, plus `npm test`.
- New behaviour enters behind a config switch that is off until measured; with the switch off the
  fingerprint stays IDENTICAL.
- Point changes first on snapshots (short, paired), whole games only to validate a solid batch:
  - Snapshot A/B: the E117 bank `experiments/runs/2026-12-03_x3/bank` (48 snapshots at tick 8,000 of set D,
    E116 game), 3,000 ticks, paired against the council base `pilot/base.json`:

    ```bash
    node experiments/snapshot_probe.js run --bank experiments/runs/2026-12-03_x3/bank --from 8000 --ticks 3000 --workers 11 --set <path>=<json> --out <variant>.json
    ```

    ```bash
    node experiments/snapshot_probe.js compare experiments/runs/2026-12-03_x3/pilot/base.json <variant>.json
    ```

  - Council lever paths (`castes.quotas.*`, `jobs.gatherTriggerRatio`, ... in `ai.levers.definitions`) cannot
    be tested with `--set`: the council writes them at every decision. Hold them with
    `--profile '{"<lever>":{"u":0|1}}'` instead.
  - Whole games: set D played to the first Age end, paired per game against the reference, judged by the spec:

    ```bash
    node experiments/solidity_probe.js --horizon 20k --ticks 40000 --games 48 --stop-at-cycle --workers 11 --set <path>=<json> --out <run>_age.json
    ```

    ```bash
    node experiments/spec_probe.js --age <run>_age.json --json <run>.json
    ```

    `--games 48` is required (the default plays 32 and breaks the pairing).
- Adoption rules for idle and safety changes (whole games, each tier):
  - the avoidable rate does not rise beyond one SE; deep-raid and surface-raid deaths do not rise beyond one SE;
  - Ages ended within 40,000 ticks are not fewer, and the standard median Age end stays within 18,000-22,000;
  - no extinction in standard, at most 1 in 24 in hard, no game with a new 20% drop;
  - artifacts are not lower;
  - idle, population and the total spec gap are reported for every run, never as the reason to adopt.
- Snapshot screens (rules of E121): signal = idle falls with z <= -2 (or deep-raid deaths for a safety change);
  unsafe = avoidable rate up beyond one SE (all games or a tier), hungry or thirsty above 1%, or raid deaths up
  with z >= 2; slows the advance = depth or artifacts down with z <= -2. Only safe signals go to whole games.
- Treat |z| < 1 as no effect. Report paired deltas with SE and z, per tier.
- Every simulation, reward, action/observation or training-recipe change gets an evidence row (section 8)
  and a decision-log row (section 9) in the same change set.
- Training changes keep the protocol of `TRAINING.md` and the promotion gate of `scripts/scorecard.js`
  (`ai.evaluation`); the archived `STRATEGY.md` section 6 holds the full history of those rules.

## 4. Evidence: idle hands

### 4.1 Size of the gap
At ticks 8,000-11,000 (standard, council) the able adults are 76% of the population and idle 65% of their time.
Reaching the band's upper edge (0.35) takes about 0.30 of the able time in new work: about 23% of the
population, about 115 dwarves in a colony of 500. In hard games idle is 0.55 (gap about 0.20).

### 4.2 Why dwarves stand idle (E118)
Idle is slack in a safe colony, not a sizing gap and not a caste problem:
- colonies make 1.1-2.2 x their food (median about 1.4) with 3-19 months in store, water about 3 months, wood
  and stone at 0.89-1.00 of target: no stock is short, so the work plan sends nobody to gather;
- every caste is idle about equally (providers 0.17-0.78, builders 0.19-0.73, guards 0.22-0.88);
- the largest job is fetching water (about half the busy dwarves), then farm tasks;
- the food chain needs about a third of the providers once the fields stand;
- spare builders find one upgrade at a time and nothing else.

### 4.3 What was tried

| Attempt | Where | Effect on idle | Verdict |
|---|---|---|---|
| 12 sizing keys, one step each (water gathering ticks, harvest per field, hunger decay, birth chance, yields, decays) | E117, snapshots | at most -0.03 per key; about -0.1 for the four safe keys together at 2.5 steps | sizing alone cannot close 0.26 |
| Providers quota 0.45 -> 0.35 (by `--set`) | E118 | none (the council overwrote it; E121 method note) | invalid test |
| Parallel upgrades, advance work first (`workPlan.parallelUpgrades`, `advanceFirst`) | E118 snapshots, E119 whole games | -0.15 on snapshots, -0.08 on whole games | not adopted: avoidable rate up beyond one SE (+0.074), a `compound_crisis` famine game never recovers |
| Guard escorts below ground (`underrealm.crew.escort`) | E120 | 0 | held: delver crews already reach the 0.9 mitigation cap; the guard caste is too small |
| Every council lever held low and high | E121, snapshots | reserves high -0.05, delvers high -0.04, family high -0.03, providers low -0.02, winter low -0.02, others 0 | reserves high and delvers high are safe candidates; family high overgrows the population; providers low and winter low unsafe in hard |
| All castes may take open provider work (`workPlan.helpProviders`) | E121 | 0 | little provider work is ever open |
| Menders: upkeep of houses, wells and workshops | sizing check, before code | about -0.01 to -0.02 at a plausible scale | held (4.4) |
| Q1 well-trip reservations, on versus off | E122, historical A/B | +0.041 with reservations | a real but small part of Q1's idle increase |
| Q1 provisions in the gathering trigger and non-water tile reservations | E123, historical paired A/B | provisions +0.184 over whole games; +0.245 and +0.125 separately, +0.341 together in the short screen | chiefly less redundant gathering and fewer conflicting trips |

**Counting provisions in the food gathering trigger.** Fresh food and provisions satisfy the same hunger need.
Q1 counts both when deciding whether to send out gatherers. The old rule saw a shortage every time fresh
stock fell below its target, even with food in the granaries. In the five paired games at 8,000 ticks,
counting provisions cut the share of able-adult time spent gathering fresh food from 27.0% to 6.6% and cut
fresh spoilage by about 944 units per colony in years 3–10. The whole-game test put idle at 34.19% without
the rule and 52.63% with it, an increase in all 48 games. A separate fresh buffer is a candidate
only where it serves a seasonal need. The user held that candidate and the separate water target trial
(E124). Keep both the food and water rules in the baseline for the Explorers' Guild plan (6.1).

**Reserving gathering tiles.** A terrain tile normally supports one harvest per cooldown window. Q1 skips a tile that
another dwarf is already heading to, including when a job needs a new target. In the short screen,
reservations on non-water tiles alone raised idle by 12.45 points. Together with counting provisions in the
gathering trigger, they raised it by 34.08 points against the full early Q1 increase of 34.50. Over whole
games, river reservations raised idle by 12.47 points; the non-water rules and node limits together raised
it by 14.36 (E125). Tile reservations are separate from reservations for units on well nodes (E122).
Keep the reservations and judge follow-up work by what it delivers. A gatherer committed to a contested
tile counts as busy even if the trip delivers nothing.

### 4.4 The scale argument (menders sizing check, 2026-12-03)
Standard game 2800001 at tick 8,000, 511 dwarves: 252 houses (1,602 beds: `buildTargetRatio` 1.7 and houses
are never pulled down), 342 fields, 89 wells, 65 canal tiles, 29 latrines, 28 farms, 12 watchtowers, 10
granaries, 7 hospitals and a few workshops. Their whole build work is about 28,500 dwarf-ticks (house 16 ticks,
field 40, well 45). The able adults have about 312,000 dwarf-ticks a year and leave about 200,000 idle. So
everything the colony ever built is worth about one month of its idle time; upkeep at 10-20% of the build
work a year moves idle by 0.01-0.02, and rebuilding the whole colony every year would move it by about 0.09.

Conclusion: only two things can fill a gap of 0.30:
- needs consumed every year in proportion to the dwarves (like food and water today): winter fuel, goods that
  wear out (clothing, tools), each with its own production chain;
- lower output per worker (sizing keys of the work per unit, X3), so feeding the colony takes more hands.

One-off construction, upkeep, small trades and lever settings are each worth a few hundredths at most.

### 4.5 Remaining candidates and their estimate (not targets)
- Reserves high plus delvers high as a council rule: about -0.09 (E121, whole games not yet played).
- Winter fuel (household wood burnt in winter, gathered in autumn into its own reserve): about -0.05 at a dose
  within the regrowth of the poorest set-D forest (standard minimum 411 density units, about 1,500 wood a year).
- Goods that wear out (clothing from herd wool, leather from hunting hides, tools from iron): open size, grows
  with the population; designed only after fuel.
- Caravaneers: about -0.02, cargo to be chosen (4.6).
- Lower output per worker: the four safe E117 keys, about -0.1 at 2.5 steps.

### 4.6 Trade designs kept for later (I6)
- Rune carvers: a safety trade, not an idle fix (5.2).
- Caravaneers: today trade camps send their own caravans and trade only food, water, wood and stone (food and
  water never given), so no dwarf works for trade. Colony caravans would carry surplus to a camp and back
  (raider interception applies). The cargo decides the risk: rare minerals or gear speed the advance (the
  standard Age median is only about 1,250 ticks above 18,000); iron and mana crystal only are safe and small;
  livestock and seed grain add land capacity to a population already above the band.
- Explorers' Guild mission board (plan 6.1): the read-only sizing study
  (`experiments/runs/2026-12-03_q1_breakdown/explorer_guild_sizing.json`, E116,
  ticks 10,000–16,000) estimates about 47 standard and 21 hard explorers busy at a time (11 and 9 points of
  total labour) with 60% occupancy, a 20% cap on adults away, and a 30% reserve of capable adults idle at home
  after recruitment. It assumes adequate mission demand and spends no supplies. A 10-dwarf party taking 100
  ticks would require about nine departures per standard season; the E117 snapshots have a median of one
  active trade camp. A terrain-only reachability check finds a median of 42 standard and 81 hard sectors
  16–60 walking steps from a settlement at tick 8,000 (10 by 10 cells, at least eight reachable tiles).
  There is room for varied sites. At that dispatch pace, one-time caches last only a few seasons,
  so recurring offers need a reason to return, such as a changed route or a new salvage opportunity.
  Test actual dispatch, rewards and emergency recall before treating the estimate as a balance result.
  These two studies size the first, small board; the large guild of plan 6.1 (v2) has its own sizing.
  The rank sizing study (`explorer_guild_levels.json` in the same run folder) estimates that with the trial
  thresholds in 6.1, 60% occupancy, and about one point per 75 explorer ticks, rank IV arrives around tick
  13,000 in standard (24 of 24 games) and 14,400 in hard (18 of 24). These are medians among games that reach
  rank IV. The estimate accrues points continuously and omits actual return times, mission mix and costs.
- Not pursued: lookouts (surface raids kill 1.6 a game in standard), healers (hospitals exist), storekeepers
  (the reserves lever does it).

## 5. Evidence: avoidable deaths

### 5.1 Deep raids: the first cause (half of the avoidable deaths)
Ward study (read-only, E117 bank, 48 snapshots, ticks 8,000-11,000, council, 1,271 deep raids):
- 71% of deep-raid deaths fall at depths 7-10, where raid strength is 0.65-1.04;
- crews on raided floors are 40-67 dwarves with 13-23 guard-role delvers, so mitigation sits at its 0.9 cap
  (0.07 per guard);
- each casualty roll kills at least one delver (`max(1, floor(members x lossRatio))`), and the spawn chance
  grows with the crew (`1 + assigned / 24`) and the layer difficulty (1.0-1.72): large frontier crews draw
  more raids;
- shrines stand on every staffed floor below depth 1; ward charges sit at 7.5 of 8 (empty 5% of the time) and
  mana crystal at about 1,070, yet every raid spends exactly `consume_on_raid_start` 2 charges (strength
  x 0.84). The spending rule is the limit, not charges or materials.

What did not help: more guards (E120 escorts: the cap is already reached). What the archive measured before:
more guard roles replaced miners and slowed the advance (E31); guarded deep crews and Q3 placement (E110).

Candidate: rune carvers (`underrealm.shrines.ward.carving`, not built). Ward charges are carved as work (a
workshop task, stone and mana crystal as today) and carried to the staffed floors deepest first; a raid spends
charges in proportion to its strength, up to a higher per-raid maximum, with a larger store per floor. At
depths 7-10 six charges instead of two cut raid strength by about 0.48 instead of 0.16. Labour 1-3 dwarves.
Carving stops under the food levy. Snapshot rule: deep-raid deaths fall with z <= -2, then whole games.
Simpler alternatives to weigh against it: a strength-scaled spending rule alone (no new work), or a smaller
frontier crew at the deepest floors.

### 5.2 Surface raids: the hard-tier cause
9.6 deaths a game in hard against 1.6 in standard. Guards count as full defenders and other adults as 0.25;
`raids.castes.defenseAdults` 8 guard-equivalents give full defense. Guards stand idle 60-88% of the time in
peace. Not yet studied: which hard scenarios and which raid sizes kill, and whether guard drills (experience
scaling defense, archived plan I2) would change it.

### 5.3 Hunting, disease, ruins
Hunting 4.2 a game in standard (experience lowers the risk), disease 2.5 (hospitals, latrines), ruins
expeditions about 1 (parties picked before departure, E112-E115). Not yet studied in detail.

### 5.4 Famine as a crisis path (E119)
With parallel upgrades the `compound_crisis` game 2800028 lost 250 dwarves to starvation: it diverged in year 4
(2-7 upgrades at once), entered the year-11 food levy like the base but never recovered (food in store 0-3
months for 4 years). Open suspect, not measured: the levy releases only shift jobs (mine, sawmill, brewery),
not upgrade jobs, so builders stay locked in long upgrades when a crisis begins. Any change that adds long work
(fuel, goods, carving) must be released by the levy and checked on this game.

## 6. Open steps

Each step is a separate measured change, with its rules written here first. The user chose the Explorers'
Guild as additive work (6.1) and kept the present stock, water and gathering rules. The other proposals
remain independent candidates.

1. Winter fuel (idle, safety-neutral): household wood burnt in winter, an autumn reserve of its own, released
   by the levy after food and water; no fuel costs health through the existing cold path, never a direct death.
2. The earlier reserves-high and delvers-high proposal is held. E121 and E124 stay as evidence.
3. Deep raids: rune carvers or a strength-scaled ward spending rule (5.1).
4. Levy release of upgrade jobs and an earlier or graded levy (5.4), checked on `compound_crisis` 2800028.
5. Goods that wear out (clothing, leather, tools), if idle is still above the band.
6. Lower output per worker (X3 search on the four safe E117 keys) for what is left of the idle and the
   population gap.
7. Then the learned decisions (X4 levers) and a fresh `npm run ai:train`.

### 6.1 Plan: Explorers' Guild (v2, large guild)

The guild gives settled colonies a large body of meaningful work and makes the Underrealm, the hunting
grounds and the valley safer through what its parties do. The user lifted the limits of the first draft
(more ranks, more expeditions, larger parties) and asked for missions that clear, scare off or seal the
deep monsters with few or no deaths. It runs alongside the existing economy. Keep the current stock targets,
food and provision accounting, water production and regeneration, well capacity and gathering reservations.
Stable population, food and water security and fewer avoidable deaths come first; report Age length and
what changed it.

**Size.** The guild is sized to bring idle into the band, not to the bottom of it. Design values (trial,
to be measured):
- dispatch while the colony has at least 40 able adults, three months of food and two of water after
  paying for the party, and no active levy;
- keep at least 20% of the able adults idle and available at home (the band's floor is 15%);
- the cap on able adults away grows with rank: 20%, 30%, 40%, then 50%;
- the board offers enough recurring missions to keep about 90% of the open places filled;
- guards are never recruited; the rest of the castes may be.

Sizing on the E116 season rows (`experiments/runs/2026-12-03_q1_breakdown/explorer_guild_v2_sizing.json`,
read-only, no guild simulated): whole-Age idle falls from 0.645 to a median of **0.311** in standard (games
0.273-0.484) and from 0.546 to **0.286** in hard (0.196-0.392), with about 190 standard and 95 hard
explorers away after tick 10,000 (27% and 21% of the population). That throughput needs about 10 parties
of 20 away at once in standard: the board must generate offers, not wait for them (recurring patrols,
surveys, seals and clearings below).

**Ranks.** Points: one per 75 booked explorer-ticks of a completed mission, none for an aborted one, less
for repeating an objective without new information. Median tick of each rank in the same sizing
(standard / hard, games reaching it):

| Rank | Points | Median tick | New missions | Party | Ticks |
|---|---:|---|---|---:|---:|
| I Scouts | 0 | from about 3,600 | local reconnaissance, valley patrols | 4-8 | 40-80 |
| II Pathfinders | 150 | 5,200 / 5,400 | hunting-route surveys, herb gathering | 6-10 | 60-120 |
| III Outriders | 600 | 6,800 / 7,400 | raider watch, trade approaches, ruins scouting | 8-14 | 80-160 |
| IV Delvewardens | 1,500 | 8,400 / 9,200 | seal the burrows, frontier charts | 10-20 | 120-240 |
| V Brood-breakers | 3,000 | 9,900 / 11,300 | clear a floor | 16-30 | 160-280 |
| VI Dread-wardens | 5,500 | 11,800 / 14,300 | terror marks | 16-30 | 160-280 |
| VII Frontier Masters | 9,000 | 13,500 (24/24) / 15,000 (16/24) | long expeditions, rare boons, ruins revisits | 20-40 | 200-400 |

Depth 7, where 71% of deep-raid deaths fall, is reached at a median 12,863 (standard) and 14,446 (hard):
the clearing rank comes about 3,000 ticks earlier in both tiers.

**Underrealm missions.** All of them act on the staffed floors, the frontier first (with `frontier`
placement the whole crew is there; a mission on an abandoned floor protects nobody). Guild parties are
not crew members and are not hit by deep raids; their only risk is the mission's own outcome.
- *Seal the burrows* (IV): each success closes one passage of the floor, up to three; each seal multiplies
  the floor's raid spawn chance by 0.7; one seal erodes every 600 ticks, so seals need upkeep.
- *Frontier charts* (IV): escape routes known to the crew; casualty chance x0.6 on the charted floor until
  the crew moves deeper.
- *Clear a floor* (V): a party hunts the lairs; success (0.9, lower on deeper floors) ends any active raid
  and keeps the floor quiet (no spawn) for 800 ticks; failure costs one life with chance 0.5, success with
  chance 0.05. The board re-offers the mission so the next party arrives as the quiet window ends.
- *Terror marks* (VI): trophies and wards left by a clearing party; raids on the floor start at half
  strength for 800 ticks.
- *Ruins revisits* (VII): the five-point artifact-roll increase of the first draft, on a successful repeat
  expedition into a cleared room while the floor's chart is current.

Monte Carlo of one frontier floor (depth 9, difficulty 1.5, crew 50, guard mitigation at its 0.9 cap,
2 ward charges, 4,000 ticks x 400 runs, formulas of `tickDeepRaids` and `tickDeepRaid`), deaths against
the base:

| Variant | Deaths | Raids |
|---|---:|---:|
| ward spends 6 charges (5.1 alternative) | x0.60 | x1.00 |
| cooldown x1.25 (first draft) | x0.92 | x0.91 |
| 3 seals | x0.72 | x0.71 |
| 3 seals + chart | x0.43 | x0.71 |
| clearing | x0.09 | x0.11 |
| seals + chart + clearing | x0.05 | x0.09 |
| seals + chart + terror, no clearing | x0.21 | x0.71 |

Clearing parties lose about 0.5 lives per 4,000 ticks of a held floor (1-2 per game). With the stack from
rank V and about 85% of deep-raid deaths after that rank (at least the 71% at depths 7-10), deep-raid
deaths would fall from 8.9 to about 3 a game in standard and from 13.9 to about 4 in hard, party losses
included. Lowering the spawn chance alone does little because the raid duration and cooldown fill most
of the cycle; what counts is the quiet window and the raid strength.

**Surface and other missions.** The multipliers below are design choices, not derived:
- explorers away are not in the valley when a raid ends, so they are not exposed (`finishRaid` kills a
  share of the exposed dwarves); *raider watch* adds a named guild factor of x0.6 to the raid death rate;
- *hunting-route surveys* multiply the hunting death risk by 0.6 for the next season;
- *herb gathering* multiplies the disease death chance by 0.7 while the herbs last;
- *ruins scouting* multiplies the ruins expedition losses by 0.7.

Estimate per game to the first Age end, if every effect works as designed:

| Cause | Standard now | Standard with guild | Hard now | Hard with guild |
|---|---:|---:|---:|---:|
| Deep raids (incl. party losses) | 8.9 | ~3.2 | 13.9 | ~4.2 |
| Surface raids | 1.6 | ~0.7 | 9.6 | ~4.6 |
| Hunting | 4.2 | ~2.5 | 2.6 | ~1.6 |
| Disease | 2.5 | ~1.8 | 2.1 | ~1.5 |
| Ruins | 1.0 | ~0.7 | 0.7 | ~0.5 |
| Starvation | 0.1 | 0.1 | 0 | 0 |
| **Total** | **18.3** | **~9** | **28.9** | **~12** |

**Risks to measure.**
- Age length: deep raids steal rare minerals and mana crystal; quiet floors and ruins revisits speed
  the advance, and the standard median Age end (19,251) is only 1,251 ticks above the band. If it falls
  below 18,000, shorten the quiet window first, then drop the revisit bonus.
- The Underrealm can become too quiet (raids x0.09): keep clearing failures and success falling with depth.
- Population: fewer deaths add dwarves to a standard colony already above the band (692); whether
  explorers away should delay partnerships and births is a separate candidate.
- Food: about a quarter of the population eats provisions away from home; book them once, net of what
  they would eat anyway, and let the levy recall every party.
- Surface raids take precedence: no departures during a raid; guards stay home.

**Delivery and evidence.** Put the board and each effect behind its own off-by-default config switch
(effects through `src/simulation/modifier_ledger.js` with a named `guild` factor). Save parties, points,
rank, seals, charts and quiet windows as part of the session, with the migration the new shape needs.
Mission draws use the guild's own random stream; reading the board, restoring a save or pressing launch
twice cannot pay out again. Count explorers in a separate workforce breakdown so sending a dwarf off-map
does not hide them. The E117 bank (tick 8,000, 3,000 ticks) never reaches ranks IV-VII: build a later bank
(about tick 12,000) and add a test switch that sets the rank, then play whole games. Stages, each against
the baseline: (1) the board with work only, no effects (idle, food, Age); (2) surface and other missions;
(3) seals and charts; (4) clearing and terror marks; (5) ruins revisits. Adopt a stage only when it keeps
the survival guards of section 3; stages 3-4 must also cut deep-raid deaths. Include `compound_crisis`
2800028 and emergency recalls.

**Stage 1 as built (E126-E133).** `src/simulation/explorers_guild.js`, `guild.enabled` (on since E142, game 3.2.0), own random
stream; panel on key `g` (`src/render/guild_panel.js`). The dispatch differs from the design above:
- adopted dispatch (v3, E133, adopted by the user on 2026-12-04): parties leave only once the colony has 150
  able adults (`dispatch.minAbleAdults`) and every rank's cap is halved (`dispatch.awayCapScale` 0.5);
- outside spring and autumn, parties must be home before the next of them, within the rank's cap and the
  20% idle reserve;
- inside spring and autumn, once the field work is visible (`dispatch.busySeason.settleTicks`, 20), parties
  may leave on half the rank's cap with 30% of the able adults idle at home and food output at 1.3 times the
  need, for trips home before the next field season (up to 380 ticks): this is where the long and
  Underrealm missions fit;
- providers and guards are never recruited, nor elders; recruits are idle able adults; an offer leaves only
  while it is live and only if the recruits at hand can staff it;
- departures need the last year's food output at 1.2 times the need or more, three months of food and two of
  drink (beer at its thirst relief against water's), and no recall in the last 200 ticks; a recall comes from
  the levy, food below 1.5 months, drink below 1 month or output below the need;
- explorers away count as able adults at work, are neither victims nor defenders of a surface raid, and
  their deaths are avoidable (`guild`); points are rated on the party that left, none for a party lost;
  every recall is recorded (parties, explorers, adults at home, return ticks).
- `dispatch.startTick` (0, off) remains as a tick-based later start; the field-work hold of E132
  (`dispatch.maxFieldOpenShare`) was removed with the adoption of v3.

**Stage 2 as built (E134-E137, adopted by the user on 2026-12-04).** `src/simulation/guild_effects.js`: raider
watch, hunting-route surveys and herb gathering are on by default (`guild.effects.<mission>.enabled`), each a
400-tick boon renewed by the next return; ruins scouting was built but left off (no ruins death falls after its
rank, E134) and removed in E142. In whole games they keep every guard and cut hunting deaths by about 0.4 a game and hard-tier
surface-raid deaths by about 0.6 (E137). Faster ranks are held for stage 3 (E136). The plan as written
before the build follows.

**Stage 3 as built (E138-E141, adopted).** `guild_effects.js` `floorFactor`: a returning *Seal the burrows*
party adds a seal on the floor it served (at most three; one wears away every 1,200 ticks after the last seal;
each multiplies the floor's deep-raid spawn chance by 0.5; the design's 0.7 and 600 ticks did nothing measurable,
E139), a *Frontier chart* party makes the floor's deep-raid casualty chance x0.6 for 800 ticks; both on the
ledger as the `guild` factor under `d<depth>`, on by default since E141. In whole games they cut deep-raid deaths by
about 1.3-1.5 a game, but two very long standard games starved after mass departures right after a harvest (E140). A year's hold on
departures after the food levy (`dispatch.holdAfterLevyTicks`, removed in E142) lost that gain and moved the famine to another
very old colony with nobody away (E141).

**Stage 2 plan: surface missions that save lives.** Stage 1 keeps dwarves at work
but brings nothing home: the idle fall is partly the counting rule, and the fewer surface-raid deaths
(about −0.5 a game) come from fewer dwarves at home. Stage 2 gives the four surface missions of the design
above a measured effect, each on one avoidable cause. Goods brought home (food, minerals) stay out of
stage 2: the standard population is already above the band.

What the stage can win, from the stage 1 runs (E132, per game to the Age end, standard / hard; E116 in
brackets): surface raids 1.4-1.5 / 8.8-8.9 (1.6 / 9.6), hunting 4.0 / 2.3-2.9 (4.2 / 2.6), disease
1.5-2.8 / 3.1-7.3 (2.5 / 2.1; the hard 7.3 of the half cap is to be explained), ruins 1.0 / 0.7. If every
effect covered the whole Age, the ceiling is about −3.4 deaths a game in standard and −5.6 in hard,
two thirds of it from surface raids in hard. Deep raids (8.9-11.8 / 12.5-15.4) stay the larger cause and
belong to stages 3-4. The stage 1 v1 run had 2.9 more deep-raid deaths a game in standard than E116;
the fresh-game confirmation must say whether that is real before stage 2 starts.

Ranks arrive late with the later start (estimated from season samples, median tick, standard / hard):
first departure 7,300 / 7,600; rank II 8,300-9,200 / 9,400-10,000; rank III 9,900-11,000 /
11,700-13,100. Raider watch (rank III) would cover only the second half of the Age.

Steps:
0. Close stage 1 (done, E133): the later start with half the cap is the adopted dispatch and the field-work
   hold is removed.
1. Read-only sizing: add avoidable deaths by cause to the solidity probe's season rows (read-only
   tracker), then measure on the chosen stage 1 run what share of each cause falls after the tick each
   mission's rank arrives. This gives the reachable saving per effect and decides whether hunting
   surveys and herb gathering move to rank I and raider watch to rank II (a rank change is a design
   choice measured like an effect).
2. Build the effects, each behind its own off-by-default switch in `guild.effects.<mission>`:
   - a completed mission grants a *boon* kept in `state.guild.boons`: an end tick (or charges), set or
     extended by the completion, never stacked, none for a recalled or lost party; reading the board,
     loading a save or a second party on the same mission cannot add strength;
   - *raider watch*: while the boon lasts (trial 400 ticks), the surface-raid death rate is multiplied by
     0.6 (`raidDeathFactor`);
   - *hunting-route survey*: hunt death risk x0.6 (`huntRiskFactor`) for 400 ticks;
   - *herb gathering*: disease mortality x0.7 (`mortalityFactor`) for 400 ticks, applied on top of
     hospital care;
   - *ruins scouting*: one charge (at most two) that multiplies the losses of the next ruins expedition by
     0.7 (`lossFactor`), on top of the ruins' own casualty reduction;
   - each effect enters through `src/simulation/modifier_ledger.js` as a new quantity (`raidDeathRate`,
     `huntDeathRisk`, `diseaseMortality`, `ruinsLosses`) with the factor named `guild`, composed only
     while the guild is on, so an off guild leaves `state.modifierLedger` and the game unchanged;
   - no new random draws: effects are deterministic multipliers, success is the completed mission;
   - panel: the active boons with their remaining ticks, the effect on each offer and each party; the
     Colony Report shows the `guild` factor through the ledger.
3. Checks: `npm test` with new guild contracts (each boon granted once, none for a recall or a loss,
   expiry, save round trip, ledger factor present only while active, panel read-only); fingerprint with
   the guild off IDENTICAL to main; with the guild on and every effect off, identical to stage 1 (add
   `--set` to `scripts/sim_fingerprint.js` for that).
4. Snapshot A/B: a guild bank at about tick 12,000 played with the chosen stage 1 dispatch (ranks II-III
   reached), plus a test switch that sets the rank so raider watch can be judged from the same states;
   each effect on against off, 3,000-4,000 ticks. Keep an effect when its cause falls with z <= -2 and
   no other cause, food or idle moves against it. Ruins (about one death a game) cannot reach that power:
   keep it only if the ledger shows the factor applied and nothing else moves.
5. Whole games: the kept effects together on set D and on the fresh set (seeds from 2,900,001), against
   the chosen stage 1 dispatch and against the guild off, with the section 3 guards (no extinction, no new
   20% drop, no late famine in 2800004, 2800018 or 2800028), Age length (S1), population (S3) and idle.
   Evidence rows and a decision-log row; the guild stays off until the user adopts a stage.

Risks: fewer deaths add dwarves to a standard colony above the population band; a 400-tick boon renewed
by recurring missions covers almost every tick once the rank is reached, so the duration is the real
strength knob; raider watch only helps the hard tier if most of its raid deaths fall after rank III.

### 6.2 Proposal: a readable map (structure density, 2026-12-04)

The user asked that structures do not fill the whole map now that the population has no upper bound (spec
v2). Read-only trace `experiments/runs/2026-12-04_map_occupancy/occ_trace.js` (every 2,000 ticks: structures
by type, road cells, share of land cells holding a structure or a road, house levels). The map is 118 x 38
(about 4,000 land cells). Standard 2800010 at tick 14,000 (795 dwarves, 7 villages): 716 structures and 105
road cells, 19% of the land and 27% within 12 cells of a village; fields 272, houses 229, wells 77, latrines
44, farms 27. Standard 2900009 at its Age end (tick 14,000, 735 dwarves): 900 structures and 238 road cells,
27% of the land (35% near the villages); fields 394, houses 240, wells 85, canals 56, latrines 41.

The houses are the clearest waste: at tick 12,000 2800010 has 228 houses at level 1 and one at level 2
(1,380 beds for 595 dwarves), although a house climbs to 88 beds at level 9. The work plan builds a new
house first and upgrades only when no free spot is left (`work_plan.js`, step 2), the bed target is 1.7 x
the population (`population.housing.buildTargetRatio`), and disease crowding stops falling below 0.5
dwarves per bed. Latrines (20 dwarves each), granaries (150 provisions) and wells (one water node each) have
no levels, so their number grows in proportion to the colony.

Proposed stages, each behind its own switch (off), fingerprint-checked, reduced test first:

1. Houses upgrade first: once a village has `structures.house.upgradeFirstAt` houses, the work plan raises an
   existing house before it builds a new one (same beds, about 35% more wood and stone per bed). Expected
   houses at 800 dwarves: about 25-30 instead of 230.
2. Levels for the utilities that grow with the colony: deeper wells (more water per node), larger latrines
   and granaries, each level multiplying the capacity at a rising cost; the planners upgrade before they place
   a new copy once a village holds a set number.
3. A footprint budget per village: buildings (not fields, canals or roads) may cover at most a share of the
   land within `villages.structureRadius`; past it the planners must upgrade or the colony founds an outpost.
4. Display only: fields drawn as worked land (a coloured ground with a light glyph) rather than as building
   symbols, so the farmland reads as landscape.

## 7. Tuning surface

`config.json` is the authoritative parameter set. Knobs that matter for the open steps:

| Area | Keys | Current |
|---|---|---|
| Work plan | `workPlan.*` | on; `parallelUpgrades` false, `advanceFirst` false (E119), `helpProviders` false, `upgradeOrder` advance, `rareMinerals` on, `levyWorks` water, sanitation, farm, herd, hunt, preserve, canal, outpost |
| Castes | `castes.quotas`, `castes.levy` | providers 0.45, guards 0.1, delvers 0.1 (lever paths); levy below food sufficiency 0.8 or 1 month in store, helper pace 0.5 |
| Gather trigger | `jobs.gatherTriggerRatio` | lever `reserves`: food and water, low 1, high 2 |
| Underrealm crews | `underrealm.crew` | roles miner 0.12, hauler 0.08, guard 0.1; `held` placement (E148: frontier while it has an advance to make, else the deepest floor the crew's guards hold at residual raid strength 0.3, `held_residual_strength`); `escort` off (E120) |
| Deep raids | `underrealm.deepFaction` hostiles | guard mitigation 0.07 per guard, cap 0.9; spawn chance x (1 + crew / 24) x layer difficulty |
| Wards | `underrealm.shrines.ward` | charge every 16 ticks, 1.2 per shrine + 0.3 per guard, store 8 per floor, 2 spent per raid (max 4), strength -0.08 and losses -0.12 per charge, 3 stone + 1 mana crystal per charge |
| Water works | `waterWorks.siteRadius`, `maxSiteRadius` | wells within 10 of a village, out to 25 once none is left (E151) |
| Housing | `population.housing.buildTargetRatio`, `structures.house.upgradeFirstAt` | 1.7 beds per dwarf; upgrade-first houses off (0; 8 measured in E150-E152, not adopted): a village with that many houses raises one of them before it builds another; `health.outbreak.householdBeds` off (0; 6 measured with the houses, E152): a raised house holds capacity / 6 households, each resident meets only its own household's sick |
| Ecology | `ecology.*` | one wood trip 1.15 wood for 0.05 forest density; regrowth 0.04 per season |
| Explorers' Guild | `guild.*` | on (E142); dispatch from 150 able adults on half the rank cap; surface boons x0.6/0.6/0.7 for 400 ticks; seals x0.5 (max 3, one worn per 1,200 ticks), charts x0.6 for 800 ticks |
| Granaries | `preservation.plan` | sites within 10 of the village, then out to 25 (`maxSiteRadius`, E144); 150 provisions each |
| Weather | `weather.seasonal` | on (E146): summer excludes cold, winter excludes drought; an excluded spell ends at the turn of the season |
| Pathing | `population.pathing.field` | travel-time field (`weighted`) in an 18-cell window, wide field outside it; `stayInWindow` on (E147): a walker with a window distance stays inside the window |
| Specification | `experiments/spec_probe.js` `SPEC` | section 1 |

The reward, recipe, evaluation and training-loop knobs are described in `TRAINING.md` and the archived
`STRATEGY.md` section 7.

## 8. Evidence rows (from E122)

| Id | Date | Finding | Data | Decision |
|---|---|---|---|---|
| E122 | 2026-12-03 | Q1's well-trip reservations raised idle by 4.07 percentage points, about one eleventh of Q1's 45.87-point increase. | `experiments/runs/2026-12-03_q1_well_claims/comparison.json`, Node 26.14.0, council, set D, 48 paired games to 20,000 ticks. Q1 was reconstructed from `47ad354` with pre-Q2 readiness and crew sizing and Q2's rare-mineral shifts disabled. The control matched the archived E108 report exactly across five reruns covering all four scenarios. The trial ignores only pending trips to well-sourced water nodes, while keeping the minimum useful yield, river reservations, water regeneration, and all other Q1 fixes. With reservations versus without: idle 52.63% vs 48.55% (paired SE 0.40 points, z 10.18, median +3.87 points, 46/48 games up), standard +3.99 (SE 0.65, z 6.16), hard +4.15 (SE 0.48, z 8.60). The five-game 8,000-tick check gave +4.46 points (SE 1.90, z 2.35). Avoidable deaths per 100 dwarf-years were 0.58 with reservations vs 0.85 without (paired SE 0.20). Without reservations, `compound_crisis` 2800028 ended with 5 dwarves rather than 290 and logged 319 rather than 32 deaths in the combined hunger-and-thirst counter. | Keep well-trip reservations. This is their marginal effect with the other Q1 fixes present. The rest of Q1's idle increase remains unattributed. |
| E123 | 2026-12-03 | Q1's food gathering trigger and non-water tile reservations account for most of the idle increase in the short screen. The provisions effect persists over full games. | `experiments/runs/2026-12-03_q1_breakdown/comparison.json` and `setup.json`. Same reconstructed Q1 and E100 fair-order reference. The five 8,000-tick games cover all four scenarios and reproduce every shared season field at both historical endpoints. With the correction on, paired idle rises by 24.47 points for counting provisions in the food gathering trigger (SE 1.60), 12.45 for non-water tile reservations (SE 1.97), and 6.27 for the lean-season well capacity estimate (SE 2.27). The first two together account for 34.08 points (SE 1.93) of the 34.50-point early Q1 jump. Starting from the pre-Q1 game, the provisions fix alone raises idle by 11.49 points (SE 3.35), so effects depend on the other rules present. The provisions fix reduced gathering of fresh food from 27.0% to 6.6% of able-adult time and avoided about 944 units of fresh spoilage per game in years 3–10. On 48 games at 20,000 ticks, the same fix raised idle by 18.44 points (SE 0.79, 48/48 games; standard +16.80, SE 1.08; hard +20.07, SE 1.06), with no extinction or 20% within-year drop in either arm. | Keep both corrections. Test alternatives against useful output, spoilage and survival as well as idle. |
| E124 | 2026-12-03 | Split the food and water targets of the reserves lever. The water-only increase showed a better safety signal; the food-only increase failed the hard-tier safety screen. | `experiments/runs/2026-12-03_q1_breakdown/reserves_comparison.json`. Twelve E117 snapshots (six standard and two per hard scenario), ticks 8,000–11,000, all 12 control runs identical to the archived reference. Hold `reserves` at 1 on one resource path at a time (target multiplier 2), with the other at its council default. Food-only idle −2.9 points (SE 0.9), hard avoidable rate +0.037 (SE 0.024). Water-only idle −2.3 points (SE 0.9), hard avoidable rate −0.056 (SE 0.037), mean population +20.6 (SE 6.1), no distress or measured drop in advance at the E121 screen thresholds. On the same subset the archived combined increase moved idle by −6.5 points and population by +23.4. | Hold both changes. The user kept the current stock and water rules. |
| E125 | 2026-12-03 | Whole games confirm that river and other gathering reservations freed hands and protected stability. The contribution of the lean-season well estimate is smaller and concentrated in hard games. | Same historical A/B and report as E123, 48 pairs at 20,000 ticks per arm. Corrected Q1 minus each rollback, idle in points (paired SE): river reservations +12.47 (1.26), standard +12.37 (1.17), hard +12.57 (2.26); non-water reservations with remaining source limits +14.36 (1.26), standard +14.80 (1.82), hard +13.91 (1.79); lean-season well estimate +3.94 (0.83), standard +1.62 (0.84), hard +6.26 (1.27). The short split gave +12.45 (1.97) for non-water tile reservations alone. Provision accounting and river reservations together give +28.12 points (SE 1.11), less than the 30.91 points from adding the separate effects. The river rollback caused one extinction and four games with a 20% within-year drop; the combined provision-and-river rollback caused three extinctions; the non-water rollback caused five games with a 20% drop. Full Q1 had no extinction or 20% drop. | Keep the historic fixes. Their effects interact, so individual deltas cannot partition the original jump by addition. Add useful work on top of them. |
| E126 | 2026-12-03 | Two measurement rules fixed before the guild trial: explorers away count as able adults at work, and guild deaths are avoidable. Both are neutral while the guild is off. | `src/simulation/jobs.js` `workforceState` (a dwarf on a guild party counts as `busy`; job assignment still uses `canWork`), read by `experiments/solidity_probe.js`, `experiments/snapshot_probe.js` and the Colony Report; `AVOIDABLE_CAUSES` in `src/ai/outcome_reward.js` gains `guild`, the single list the probes now import. With `guild.enabled` false, `node scripts/sim_fingerprint.js --compare` against main reports IDENTICAL (`--ignore lastConfig`), and the off runs of 2800001, 2800002 and 2800028 reproduce E116 exactly (Age end 17,773 / 19,553 / 32,165; avoidable 18 / 12 / 38). | Keep both rules for every guild measurement. Reward weights unchanged. |
| E127 | 2026-12-03 | Stage 1 without seasonal or output guards: emergency recalls bring parties home in a median 67 ticks (max 133), but during those ticks the colony had only about 2% of its able adults idle at home, not the 20% reserve. On `compound_crisis` 2800028 the guild turned a stable game into a famine. | `experiments/runs/2026-12-03_guild/recall_2800028_v0.json` (`recall_probe.js`), guild board with parties dispatched on stores, levy and the 20% idle reserve at departure. 15 recalls (14 by the food levy, 1 by low stores): return ticks median 67, min 6, max 133 (planned and measured match within one tick); explorers away at the recall median 32% of the able adults (14-299 dwarves); home able adults 60%; home idle at the recall median 2.2% of all able adults, near 0 for the first 20-40 ticks of most recalls because the levy puts the reserve straight to food work. Parties left again within 20 ticks of a recall when the levy flickered off. Whole game against E116: idle 0.13 vs 0.58, avoidable 58 vs 38 (disease 33 vs 3), final population 766 vs 1,381, levy from tick 6,865 instead of 8,103. Cause: open field tasks doubled in spring and autumn with parties away; field food in ticks 6,000-9,000 fell from 2,615 to 2,175. | The reserve measured at departure does not protect the colony in an emergency: what matters is not sending the hands the fields need. Add guards (E128). |
| E128 | 2026-12-03 | Four dispatch guards removed the famine on 2800028. Explorers fell to about 10-17 on average per game, so stage 1 is now a small guild. | Same probe, guards added in order: no departure within 200 ticks of a recall (`holdAfterRecallTicks`) and parties home before spring and autumn (`busySeasons`): still 148 starvation deaths; providers and guards excluded from recruitment: 174 (field food 2,337); departures only while the last year's food output covers at least 1.2 times the need and recall below 1.0 (`minFoodSufficiency`, `recall.foodSufficiency`): no famine. Guild against off (`recall_<seed>_final.json`, `_off.json`): 2800028 probe idle 0.39 vs 0.58, avoidable 23 vs 38, Age end 29,969 vs 32,165, population 907 vs 1,381, no recall (no party out when the levy started); 2800001 idle 0.52 vs 0.59, avoidable 25 vs 18, Age end 20,827 vs 17,773; 2800002 idle 0.62 vs 0.67, avoidable 16 vs 12, Age end 16,922 vs 19,553 (below the 18,000 band). The probe's idle is not the spec idle; compare only pairs. Long and Underrealm missions (200-400 ticks out and back) rarely fit between the busy seasons. | Keep the four guards in the trial. Judge stage 1 on set D (E130). |
| E129 | 2026-12-04 | A code review found five faults in stage 1. All five are fixed, each has a contract, and the game with the guild off is unchanged. | (1) Surface raids picked victims and counted defenders over all dwarves, so an explorer away could die at its departure cell (confirmed on a test state); `finishRaid` now leaves guild parties out of both. (2) Beer counted as one unit of water in the dispatch and recall stores; it now counts at `beerRelief / waterRelief` (0.625): a declared 2.01 months was 1.71. (3) The board picked the highest-rank offer before checking the recruits at hand, so an offer needing six blocked one needing four, and an expired offer could leave between two board refreshes; dispatch now keeps only live offers the recruits can staff. (4) Points were rated on the offer's largest party, and a party whose members all died on the risk roll still scored; points are now rated on the dwarves who left, and a party with no survivors is lost with no points. (5) With no departure in spring and autumn a trip had at most 200 ticks, while the shortest clearing needs 204 at depth 1, so long and repeat missions never left. Parties may now leave inside a field season after 20 settle ticks, on half the rank's cap, with 30% of the able adults idle at home and food output at least 1.3 times the need, for trips home before the next field season (up to 380 ticks; `guild.dispatch.busySeason`). The contracts check the explorers at the first real departure rather than at tick 5,500. `scripts/test_guild_contracts.js` has 13 checks (the raid check fails on the old `raids.js`). `npm test` passes, and with the guild off `sim_fingerprint --compare` against main is IDENTICAL. The first stage-1 set-D run was stopped at 12/48 and discarded. | Keep the fixes. Measure the fixed stage 1 on set D (E130). |
| E130 | 2026-12-04 | The fixed stage 1 cut idle by 11.4 points and reached the upper ranks, but it fails the adoption rules: two standard games starved late and three new 20% drops appeared. | `experiments/runs/2026-12-03_guild/guild_s1b_age.json` and `guild_s1b.json`, set D, 48 games paired with E116 (`compare_guild.py`). Paired deltas: idle −0.114 (SE 0.008; standard −0.120, hard −0.107); avoidable rate +0.068 per 100 dwarf-years (SE 0.045; standard +0.125, SE 0.086; hard +0.012); starvation +23.5 deaths a game (SE 18.1), all in standard 2800004 (816) and 2800018 (316); deep-raid deaths −0.17 (SE 1.0; no effects yet); final population −58.5 (SE 47.8). Ages ended within 40,000 ticks fell from 43 to 42; median Age end 18,997 standard (from 19,251) and 22,725 hard (from 21,663); no extinction; drops 0→3, all in standard. Specification: 16/20 targets met, total gap 0.959 (E116: 1.619), with standard idle 0.543 and hard 0.417. Workload after tick 10,000: 65 explorers away in standard field seasons and 73 in the others (11.7% and 13.0% of the able adults); hard 58 and 69 (11.5% and 13.6%). About 400 departures a game; median rank VI in standard and V in hard. Recalls: 5 in 48 games, all because food output fell below the need; median return 43 ticks, maximum 90. Both famines came at ticks 35,000-38,800 in colonies past the Age target, with 1,600-1,900 dwarves, while food was levied in spring and summer and no explorer was away. Before the famine, the guild arms held more dwarves than the paired E116 colonies, which had the same levy and stress and survived by a small margin. | Do not adopt stage 1 as configured. See E131 for the population effect, then retest with a work-based dispatch signal. |
| E131 | 2026-12-04 | The guild lowers population through births in the middle game, not deaths: fewer births from about tick 8,000, −4.6% median population at 16,000 ticks, mostly made up by 20,000. On 2800028, the hands taken in the early years delayed canals and herds, so the colony entered the year-10 crisis without stores. | Same 48 pairs. Population difference at fixed ticks: 8,000 −1.7 (SE 2.1), 12,000 −16.3 (SE 8.9), 16,000 −46.9 (SE 15.2, 36 of 48 games lower, median −4.6%), 20,000 −18.6 (SE 28.3). Births per game: ticks 8,000-12,000 −14.6 (SE 7.9), 12,000-16,000 −22.5 (SE 10.7), 16,000-20,000 +35.2 (SE 35.4). Avoidable deaths did not rise before tick 16,000, and food sufficiency differed by −0.03 or less. On 2800028 (`pop_trace.js`, `pop_2800028_*.json`), a guild-on run with no departures is identical to the guild off (1,381 dwarves, 3,372 births), so the parties caused the effect. With 1-6 explorers away on average in ticks 3,600-8,000, the colony had 46 canals instead of 53 and 8 farms instead of 11 by tick 8,000. In ticks 6,400-11,200 field food fell from 3,017 to 2,450 and herd food from 2,265 to 1,862. Food in store reached 0.5 months at 9,600 and 0 at 11,200 (without the guild: 2.3 and 1.3), and birth prosperity fell to 0.11. The colony shrank from 307 to 274 while the guild-off colony grew to 354, and it stayed about 30% smaller (908 against 1,381 at the Age end, births 2,202 against 3,372). An idle adult at a dispatch check is not spare labour while construction tasks come in bursts. | Retest with a dispatch rule that reads unmet work (open tasks, construction backlog) and with a later start, before any effect stage. |
| E132 | 2026-12-04 | A later start removes the mid-game birth loss. Only the later start with the full cap, and the later start with half the cap, pass the famine and drop guards. Halving the cap alone does not help, and the field-work hold brought the late famines back. The two fragile standard games (2800004 and 2800018, which starve after tick 34,000 in colonies that never end the Age) need confirmation on fresh games. | `experiments/runs/2026-12-03_guild/guild_v{1,2,3,4}_age.json`, `compare_v*.txt` and `guild_v*.json`. Set D, 48 games paired with E116; new switches `guild.dispatch.startTick`, `awayCapScale` and `maxFieldOpenShare` (all off by default, contract `later_start_smaller_cap_and_field_work_hold`, guild-off fingerprint IDENTICAL, `npm test` passes). Variants: **v1** later start (`minAbleAdults` 150); **v2** half cap (`awayCapScale` 0.5); **v3** both; **v4** both plus the field-work hold (`maxFieldOpenShare` 0.05). Paired against E116, with E130 (stage 1 at 40 able adults and the full cap) in brackets: idle v1 −0.097 (SE 0.008), v2 −0.077, v3 −0.064, v4 −0.056 (−0.114); explorers away, mean per season, 39 / 30 / 27 / 22 (39); avoidable rate v1 +0.018 (SE 0.014), v2 +0.033 (SE 0.040; avoidable +4.75 a game, SE 2.47), v3 +0.002 (SE 0.011), v4 +0.015 (SE 0.017) (+0.068); starvation +23.5 in E130, −0.04 in v1-v3, +6.9 in v4 (2800004 87, 2800018 248); 20% drops E130 3, v1-v3 0, v4 1; Ages ended within 40,000 ticks 43 → v1 44, v2 40, v3 42, v4 42 (E130 42); median Age end standard / hard v1 19,251 / 24,249, v2 19,613 / 23,321, v3 18,675 / 20,838, v4 18,566 / 21,447; population at tick 16,000 v1 −19.1 (SE 12.6), v2 −24.5 (SE 15.2), v3 +4.8 (SE 11.1) (E130 −46.9); surface-raid deaths v1 −0.46 (SE 0.26), v3 −0.46 (SE 0.21), v4 −0.81 (SE 0.32), v2 +1.21 (SE 0.94); specification met 17/20 for v1-v3 (gap 1.059 / 1.042 / 1.222), 14/20 for v4 (1.408). Recalls stayed rare: 1-3 per 48 games, median return 34-55 ticks, at most 67. On 2800028 a guild-on run that sends nobody is identical to the guild off; with a later start the colony matches the guild-off one until tick 10,400. | Keep all three switches off. Candidates are v1 (larger idle cut, more Ages ended, avoidable rate +1.3 SE) and v3 (no measurable cost, smaller idle cut, one Age fewer). Confirm both on fresh games before any adoption, watching 2800004 and 2800018. Drop v2 and the field-work hold. |
| E133 | 2026-12-04 | On 48 fresh games the later start with half the cap (v3) passes every guard: no famine, no new 20% drop, no measurable cost in avoidable deaths or population, idle down 6.8 points. The later start with the full cap (v1) cuts idle by 10.3 points but one hard game fell by more than 20% (2900034, deep raids 97 against 77) and hard population trends lower at tick 20,000. The E132 signals (v1 deep raids +2.9 in standard, v3 hard disease 7.3) did not repeat: noise. Both arms slow the hard Ages. | `experiments/runs/2026-12-04_guild_confirm/{off,v1,v3}_age.json`, `compare_v1.txt`, `compare_v3.txt`, `{off,v1,v3}_spec.txt`. Fresh set: 48 games from seed 2,900,001 (24 standard, 8 per hard scenario), 40,000 ticks stopped at the first Age end, council, Node 26.14.0; the guild-off arm on the same seeds is the pair. **v1** (`minAbleAdults` 150): idle −0.103 (SE 0.008; standard −0.115, hard −0.090), avoidable rate +0.021 (SE 0.023), raid deaths −0.44 (SE 0.32), deep raids +0.44 (SE 1.32), starvation 0, games with a 20% drop 1 → 2 (hard 0 → 1), population at tick 20,000 −28 (SE 20; hard −48, SE 25), standard median Age end 20,485 → 20,791, hard 25,208 → 27,094, Ages ended 38 → 39, explorers away 40, one recall (44 ticks). Specification 14/20 (gap 0.976) against 14/20 (1.959) off. **v3** (`minAbleAdults` 150, `awayCapScale` 0.5): idle −0.068 (SE 0.006; standard −0.082, hard −0.054), avoidable rate +0.014 (SE 0.023), raid deaths −0.23 (SE 0.37), deep raids +0.60 (SE 1.42), starvation 0, drops unchanged, population at tick 20,000 −17 (SE 17), standard Age end 19,436, hard 27,833, Ages ended 38 → 39, explorers away 26, one recall (84 ticks). Specification 15/20 (gap 1.314): `full_sim` reaches its Age-share target. | Keep v3 as the stage 1 dispatch candidate; the guild stays off until the user adopts it. |
| E134 | 2026-12-04 | Stage 2 sizing (read-only): with the adopted dispatch the ranks arrive at a median 7,300 (first departure), 9,000 (II) and 11,000 (III) in standard and 7,600, 9,600 and 13,000 in hard. After rank III fall 62-63% of the surface-raid deaths; after rank II 42-51% of the hunting deaths and 46% (standard) or 94% (hard) of the disease deaths; no ruins death falls after rank III (20% of the standard ones after the first departure), so ruins scouting cannot save lives at its rank. Reachable saving with every boon in force from its rank: surface raids −0.4 / −2.2 a game (standard / hard), hunting −0.7 / −0.6, disease −0.2 / −2.1 (hard driven by late outbreaks), ruins about 0; about −1.3 standard and −4.9 hard. Deep raids keep 84% / 65% of their deaths after rank III. Moving raider watch to rank II or the hunting survey to rank I would add at most 0.1-0.3 a game. | `experiments/runs/2026-12-04_guild_stage2/sizing_v3_age.json` and `sizing.py`; set D, 48 games, 40,000 ticks stopped at the first Age end, guild on with the adopted dispatch, effects off (the same games as the E132 v3 arm, now with avoidable deaths by cause and the guild rank in the solidity probe's season rows). Saving = deaths after the rank x (1 - the effect's factor). | Keep the mission ranks. Ruins scouting stays built but off: no measured case for it. The snapshot A/B judges the other three. |
| E135 | 2026-12-04 | Stage 2 effects from tick-12,000 snapshots: the hunting-route survey cuts hunting deaths by 29% (−0.17 of 0.58 a game in 4,000 ticks, SE 0.06, 7 games changed); raider watch cuts surface-raid deaths by 10% (−0.08 of 0.81, SE 0.05; hard −0.17 of 1.38), changing only 3 games; herb gathering cannot be judged (0.17 disease deaths a game in the window). All three together: avoidable deaths −0.29 a game (SE 0.12, z −2.5; hard −0.42, z −2.0), births, population and idle unchanged. Each boon works as built; the saving is small because the causes are rare in the window and raider watch is seldom in force when a raid ends. | `experiments/runs/2026-12-04_guild_stage2/ab_{control,raid,hunt,herbs,all}.json`; bank `.cache/snapshot_bank/guild_s2_12k` (set D at tick 12,000, guild on with the adopted dispatch; built after fixing `snapshot_probe.js build`, which had ignored `--set`: the first bank had the guild off and its runs are set aside in `invalid_bank_guild_off/`); 4,000 ticks, every arm with `guild.testMinRank` 2 (rank III), ruins scouting not run (E134). | Keep the three effects for whole games; check how often raider watch is in force before a longer boon is considered. |
| E136 | 2026-12-04 | Doubled guild points (`guild.points.explorerTicksPerPoint` 37.5) bring the ranks 1,600-2,600 ticks earlier (median standard / hard: III 9,400 / 10,300 against 11,000 / 13,000; V 12,600 / 14,400 against 15,000 / 16,400) but cost more than they give while the deep missions have no effect: hard deep-raid deaths +4.1 a game (SE 1.5, z 2.7) and hard median Age end 20,838 → 24,495, population at tick 12,000 −9.6 (SE 3.6), idle only −1.1 points; 2800018 starved 565 dwarves at tick 38,000. That famine follows the pattern of the same game without the change: a colony of 1,700 living harvest to harvest, the levy on in most winters and springs, up to 200 explorers sent off right after each harvest; both arms are at rank VI there, so the cap is the same. | `experiments/runs/2026-12-04_guild_stage2/points2_age.json`, `compare_points2.txt`, `points2_spec.txt` against `sizing_v3_age.json` (same set D, same code, effects off). Specification 16/20 (gap 1.107) against 17/20 (1.222). | Do not adopt faster ranks now; revisit with the stage 3 deep effects, together with a cap that does not follow the rank. Candidate stage 1 safety rule: hold departures while the levy ran in the last year. |
| E137 | 2026-12-04 | Whole games with the three surface boons on pass every guard (no extinction, no new 20% drop, no famine, population, idle and Age unchanged on set D) and save a few lives, mostly hunters and hard-tier raid victims. Pooled over 96 games (set D and the fresh set): hunting deaths −0.46 a game in standard (SE 0.16, z −3.0) and −0.42 in hard (SE 0.20), surface-raid deaths −0.63 in hard (SE 0.31, z −2.0), disease −0.19 / −2.2 (z −1.4; one `underrealm_late_gauntlet` game, 2800036, lost 81 fewer dwarves), deep raids +0.0 / +0.7 (SE 0.5). Avoidable rate −0.007 (set D, z −1.7) and −0.005 (fresh, z −1.3) per 100 dwarf-years. Boons are in force 42-66% of the time after tick 12,000 (raider watch the least). On the fresh set the hard median Age end moved 27,833 → 29,638 with 16 of 24 Ages ended either way, so the hard/standard ratio reads 1.525 against the 1.5 band (specification 14/20 against 15/20); on set D it is unchanged (20,838 → 20,856, 17/20). | `experiments/runs/2026-12-04_guild_stage2/boons_{setd,fresh}_age.json`, `compare_boons_{setd,fresh}.txt`, `boons_*_spec.txt`; guild on with the adopted dispatch and `guild.effects.{raider_watch,hunting_survey,herb_gathering}.enabled` true, against the same games with the effects off (`sizing_v3_age.json`, `2026-12-04_guild_confirm/v3_age.json`); solidity season rows now carry the share of samples each boon is in force. | Stage 2 is safe and modestly useful; adoption of the three boons is left to the user. The hard Age ratio on the fresh set is a single censored median at the band edge; watch it in the next whole-game run. |
| E138 | 2026-12-04 | Stage 3 sizing (read-only, the E137 set D run with the stage 2 boons): rank IV arrives at a median 13,000 (standard, 23 of 24 games) and 15,000 (hard, 19 of 24); after it fall 74% of the standard deep-raid deaths (9.9 a game) and 43% of the hard ones (12.2). With doubled points (E136) rank IV comes at 11,000 / 13,200 and the shares are 82% / 75%. With the design's Monte Carlo (3 seals x0.72, seals and chart x0.43 at full coverage of the crew's floor) the reachable saving is about −2.1 / −1.5 deep-raid deaths a game for seals alone and −4.2 / −3.0 for seals and charts, more in hard with faster ranks. | `experiments/runs/2026-12-04_guild_stage2/boons_setd_age.json` and `points2_age.json` season rows (deaths by cause, guild rank); `crew.placement` is `frontier`, so the deepest staffed floor the missions serve holds the whole crew. | Build seals and charts behind their switches (`guild.effects.seal_burrows`, `frontier_chart`) and judge them from tick-14,000 snapshots at rank IV. |
| E139 | 2026-12-04 | Stage 3 from tick-14,000 snapshots at rank IV: frontier charts cut deep-raid deaths by 12% (−0.46 of 3.85 a game in 4,000 ticks, SE 0.14, z −3.2; standard −0.54, hard −0.38); seals as designed (x0.7 per seal, one worn every 600 ticks) do nothing measurable (−0.02, SE 0.12), because they seldom stand on the crew's floor: in 8 sampled games the crew's floor carried a seal 0-71% of the time (mean 0.55 seals), the crew moved deeper two to four times in 4,000 ticks and deep parties were 0.1-2.8 at a time. Stronger, longer seals (x0.5, one worn every 1,200 ticks) cut deep-raid deaths by −0.29 (SE 0.15, z −2.0); with charts −0.56 (SE 0.19, z −3.0; standard −0.75, z −3.0; hard −0.38, z −1.3) and avoidable deaths −0.69 (z −3.4), births, population, idle, depth, artifacts and Age ends unchanged. | `experiments/runs/2026-12-04_guild_stage3/ab_{control,seals,chart,both,seals_strong,both_strong}.json`, `seal_cover.js`; bank `.cache/snapshot_bank/guild_s3_14k` (set D at tick 14,000, guild on with the adopted dispatch and stage 2 boons), 4,000 ticks, `guild.testMinRank` 3 in every arm. | Seal defaults set to x0.5 and 1,200 ticks (still off); next, whole games with seals and charts on. |
| E140 | 2026-12-04 | Whole games with seals (x0.5, 1,200 ticks) and frontier charts on, against the E137 runs (stage 2 boons): deep-raid deaths −1.52 a game on set D (SE 0.54, z −2.8; standard −2.58, hard −0.46) and −1.25 on fresh games (SE 0.54, z −2.3; hard −1.42, z −2.5); fresh games avoidable deaths −1.13 (z −2.1), rate per 100 dwarf-years −0.010 (z −2.9); hard tier on set D avoidable −2.4 (z −1.4); no extinction on either set. Two set D standard games starve in their last two seasons (2800012: 298 deaths at tick 39,600; 2800018: 215 at 38,000), both past the 34,000-tick mark of colonies of 1,300-1,900 living harvest to harvest, with 100-200 explorers sent off right after each harvest and the full levy back within two seasons (no explorers away at the famine); in the E137 run 2800012's Age ended at 36,065, before that regime, and 2800018 lived it without deaths. Without these two games set D avoidable deaths −2.0 (SE 1.0, z −2.0). Departures of more than 100 explorers within a year of a full levy: 21 seasons in 3 games (E137: 7 in 1). Spec judge: set D 16/20 (E137 17/20: the 20% drop share 0.083, the two famine games), fresh 13/20 (E137 14/20: full_sim Ages ended within 40,000 0.625, one game; hard Age ratio 1.59 against 1.525). Median Age end a little earlier (set D 19,665 against 20,432; fresh 21,391 against 22,142). | `experiments/runs/2026-12-04_guild_stage3/deep_{setd,fresh}_age.json`, `deep_*_spec.txt`, `compare_deep_{setd,fresh}.txt` (compare script `experiments/runs/2026-12-04_guild_confirm/compare.py`), against `experiments/runs/2026-12-04_guild_stage2/boons_{setd,fresh}_age.json`. | The deep boons work in whole games; the late famines are the known harvest-to-harvest weakness (2800018, E128) that mass departures after each harvest make worse. Next: hold departures for a year after the levy ran, then whole games again before adoption. |
| E141 | 2026-12-04 | The post-levy hold (`guild.dispatch.holdAfterLevyTicks` 800: no departures for a year after the food levy ran) with seals, charts and the surface boons, whole games against E137 and E140. Explorers away fell from about 26 to 19 a game, idle rose (+0.017 on set D, z +4.1; +0.013 fresh, z +3.6) and the deep gain of E140 vanished (deep-raid deaths +0.19 against E137 on both sets; +1.71 and +1.44 against E140); surface-raid deaths rose (+0.50 set D, +0.79 fresh, z +2.0) and fresh-game avoidable deaths +2.6 against E140 (z +2.1). The famine moved rather than went: 2800012 and 2800018 lived, but 2800004 (Age ended at 28,433 in E137, unfinished at 40,000 here) starved 1,239 dwarves at 37,000-37,200 with no explorer away and departures held. Across the whole-game runs since 2026-12-03, famines above 50 deaths fall only on set D standard games 2800004, 2800012 and 2800018 after tick 34,000 with the guild on (in 5 of 10 set D guild runs; none in the 2 guild-off set D runs, none on fresh games), always in colonies of 1,300-1,900 that did not end their Age and live harvest to harvest. Spec judge: set D 16/20, fresh 15/20. | `experiments/runs/2026-12-04_guild_stage3/hold_{setd,fresh}_age.json`, `hold_*_spec.txt`, `compare_hold_{setd,fresh}.txt` (against E137), `compare_hold_vs_deep_{setd,fresh}.txt` (against E140). | The hold is rejected (stays 0): it costs the deep gain and work and does not stop the late famines, which come from very old colonies past their Age, not from the departures. |
| E142 | 2026-12-04 | The guild as adopted (dispatch v3, the three surface boons, seals and charts) against the guild off on the 48 fresh games (E140 `deep_fresh` against E133 `off`): idle share of able adults −0.068 (z −10.6; standard 0.636 → 0.548, hard 0.508 → 0.455), avoidable deaths −1.25 a game (SE 1.70; standard −3.17, z −2.2; hard +0.67, SE 3.06), deep-raid deaths standard −2.29 (z −1.8), hard +2.08 (SE 2.45), population −35 (SE 29), no extinction, 20% drops 2 → 2; median Age end standard 20,485 → 19,454, hard 25,208 → 30,937 (Ages ended within 40,000 unchanged, 15 of 24); spec judge 14/20 → 13/20 (the hard Age ratio 1.59 against the 1.5 bound). The ruins scouting charges (off, no ruins death after their rank, E134) and the post-levy hold (rejected, E141) are removed from code and config; both were inert at their defaults, so the E137-E141 runs stand for the game as shipped. | `experiments/runs/2026-12-04_guild_stage3/compare_deep_fresh_vs_off.txt` (`deep_fresh_age.json` against `experiments/runs/2026-12-04_guild_confirm/off_age.json`). | `guild.enabled` on by default, game version 3.2.0 (the saved graph gains `state.guild`; 3.1.0 colonies gain the guild config and start an empty guild). The old-game profile keeps the guild off. |
| E143 | 2026-12-04 | Late famines of very old colonies (2800004, 2800012, 2800018 past tick 34,000, E140-E141). Season traces (guild on and off): almost all food comes from the autumn field harvest (3,000-6,800), fresh food spoils, so a colony crosses the year on provisions; its granaries stop at 12-13 from about tick 14,000 (1,800-1,950 provisions, 3-4 months) while the council's reserve target asks 3,000-4,200, with wood and stone in store: `pickGranarySite` finds no buildable non-fertile cell within `plan.siteRadius` 10 of a village of 1,300-1,900. Births follow the three-year realized supply, so good climate years (1.14-1.2) grow the colony past what normal years feed (2800018: 1,400 to 1,900 in 2,000 ticks); then the levy runs every spring and summer and a dry year (0.81-0.89) starves it. Guild off, 2800018 lives the same regime (levy at full every summer, 2 starvation deaths). Reduced test (AGENTS.md: reduced subset first): `preservation.plan.maxSiteRadius` 25 (granary sites searched out to 25 when none is left within 10) on the 9 games that reach the late regime (3 set D famine games, 2800035, 2900022, 2900037-40) against their E140 rows: 2800012 starvation 298 → 0, avoidable 307 → 17, Age now ends at 30,602; 2800018 starvation 215 → 0, avoidable 245 → 28, 20% drops 3 → 0; seasons at full levy after tick 30,000 9 → 0, 11 → 6, 3 → 1; the six games without famine within −9..+7 avoidable deaths, two Ages end earlier (2900037 33,112 → 28,149; 2900022 34,401 → 32,649). | `experiments/runs/2026-12-04_late_famine/` (`trace.js`, `t{18,12}_guild.json`, `t18_off.json`, `t04_off.json`, `dump.js`, `dump18.txt`, `gran_t_{setd,fresh}_age.json`); controls `experiments/runs/2026-12-04_guild_stage3/deep_{setd,fresh}_age.json`. | Promising: `maxSiteRadius` stays 10 (off) until the complete set (set D plus fresh games) validates 25. The birth overshoot after good years is a second, separate cause. |
| E144 | 2026-12-04 | Complete set with `preservation.plan.maxSiteRadius` 25 against the current game (E140 rows, guild on). Set D: no famine (starvation −10.7 a game, all in standard: 2800012 and 2800018 starve no more), 20% drops 4 → 0, avoidable deaths −8.3 (SE 7.6; standard −20.4; hard +3.8, SE 2.1, z +1.8), rate per 100 dwarf-years −0.025 (z −1.4), population +68 (z +2.8; hard +107, z +2.5). Hard set D Ages end later (median 20,432 → 23,993, ended within 40,000 21 → 20: 2800033 24,614 → 32,700, 2800042 17,608 → 27,128, 2800036 30,093 → unfinished), and the longer games carry the extra deaths (2800036 +43 disease, 2800033 +19 deep raids). Fresh games: avoidable −0.63 (SE 0.41; hard −1.17, z −2.5), rate −0.004 (z −2.0), deep raids −0.65 (z −1.8), population −31 (SE 33), hard median Age end 30,937 → 29,133, standard 19,454 → 18,956; no extinction on either set. Spec judge: set D 16/20 (the 20% drop share now passes, the hard first-Age population 654 leaves its 300-600 band), fresh 13/20 with a smaller gap (1.528 → 1.497; hard Age ratio 1.59 → 1.537). | `experiments/runs/2026-12-04_late_famine/gran_{setd,fresh}_age.json`, `gran_*_spec.txt`, `compare_gran_{setd,fresh}.txt`; controls `experiments/runs/2026-12-04_guild_stage3/deep_{setd,fresh}_age.json`. | The wider granary search ends the late famines and lowers avoidable deaths on both sets; its cost is larger, longer hard set D games (Age later, population above the band, +3.8 avoidable deaths) not seen on fresh games. For the user to decide. |
| E145 | 2026-12-04 | Birth overshoot after rich years, in the game with the wider granary search (E144): seasons at full levy after tick 10,000 are 0.6% (set D) and 0.9% (fresh) of all, in 5 of 96 games at 3 or more, with no starvation; 2800018 stays the worst (11 seasons, up to 55% of dwarves in distress). Births read the three-year realized supply (rich climate years included) plus a store bonus that larger granaries now feed. Candidate: climate-neutral births (the slow supply divided by a slow climate average, the land potential at climate 1). Reduced test (every fourth game of both sets plus the 5 levy games, 29 games, against E144 rows): full-levy seasons unchanged (set D 14 → 14, fresh 29 → 28; 2800018 11 → 4 but 2800029 2 → 10), population not lower (set D −61, SE 91; fresh +165, SE 107), and fresh 2900007 starves 578 dwarves in a late regime (its Age, ended at 38,945, no longer ends). | `experiments/runs/2026-12-04_births/neutral_{setd,fresh}_age.json`, `compare_neutral_{setd,fresh}.txt`, `reduced.sh`; controls `experiments/runs/2026-12-04_late_famine/gran_{setd,fresh}_age.json`. | Rejected at the reduced test, code removed: it neither lowers the levy seasons nor the population and opens a famine. The remaining overshoot costs no lives; the late famines come from colonies that never end their Age, which the Age-length work should address. |
| E146 | 2026-12-04 | Snow in summer. The `cold` weather (drawn as snow) has weight 0.45 in every season, and a spell lasts 180-260 ticks against a 200-tick season, so spells run into the next season and the season biases are mostly smeared. A Monte Carlo of the weather draws (2,000,000 ticks) gives cold in 10.3% of summer (5.4 points carried from spring) and drought in 10.5% of winter. Seasonal weather (`weather.seasonal`: summer excludes cold, winter excludes drought, and an excluded spell ends at the turn of the season): summer cold and winter drought 0; cold over the year 11.8% → 8.6% and drought 11.6% → 8.4% (autumn cold 10.5 → 5.1, spring drought 10.2 → 5.2, winter cold 12.6 → 15.3). Reduced test (every fourth game of set D and of the fresh set, 24 games, against the E144 rows): no extinction, no famine, Ages ended within 40,000 12 → 12 (set D) and 10 → 11 (fresh). Set D: avoidable deaths +2.75 a game (SE 3.35), rate per 100 dwarf-years +0.061 (SE 0.052, z +1.2), population −59 (SE 84), 20% drops 0 → 7, all in full_sim 2800045, a colony of about 100 with old-age waves (avoidable 2 → 1). Fresh: avoidable +4.42 (SE 2.83, z +1.6; hard +7.7, SE 4.8), rate +0.026 (SE 0.050), population +213 (SE 159). | `experiments/runs/2026-12-04_seasonal_weather/season_{setd,fresh}_age.json`, `compare_season_{setd,fresh}.txt`, `reduced.sh`; controls `experiments/runs/2026-12-04_late_famine/gran_{setd,fresh}_age.json`; contract `seasonal weather` in `scripts/test_core_simulation_contracts.js`. | Adopted by the user after the reduced test; the complete set was stopped. A realism fix: summer cold and winter drought are gone. The set D rate rose slightly more than one SE (+0.061 against 0.052), so the adoption rules are not met in full; the rises are within the noise of a changed weather stream, and the next complete run of the game re-checks them. |
| E147 | 2026-12-04 | Ages of the hard scenarios. Gate traces of the 13 slowest hard games: the readiness gate holds room 2 because gear stays at tier 1 (tier 2 needs mithril), and the Underrealm stays at depth 2 because the depth-2 champion is never beaten (contested 100% of the time from about tick 8,000). At depth 2 mithril comes only from a surface mine at level 5 or more (Underrealm drops from depth 3, nodes from depth 4), and the mines stay at level 1-3 for 20,000-36,000 ticks although the work plan finds the colony safe with spare materials about all the time and 50-60 builders idle (2900033). Cause: a pathing loop. With the travel-time field (`weighted`) a walker on the edge of the target's 18-cell window scored the cells outside it by their straight distance, always below the travel time inside, so it stepped out, the wide field sent it back, and so on: the holder of mine_1's level-2 upgrade in 2900033 oscillated between (73,21) and (74,22) from tick 4,800 to past 14,000 with the mine reachable, and with one structure upgrade at a time no structure rose. Fix `population.pathing.field.stayInWindow`: a walker with a distance on the window field steps only to cells inside it. 2900033: mine level 5 at tick 6,000 (was 1 at 36,000), armory 7 at 12,000 (was 2). Reduced test (9 set D and 10 fresh games: the 11 slow hard games, 2 fast hard, 5 standard, 1 compound_crisis): Ages ended 7 → 19 of 19, hard median Age 40,000 → about 21,800, no starvation or extinction; small colonies that now go deep lose more to deep raids (2800027, about 90 dwarves: avoidable 2 → 179). Complete set (48 + 48 games; most of set D and all fresh games ran after the seasonal weather of E146 entered `config.json`, so the variant carries that change too, accepted by the user): Ages ended within 40,000 42 → 47 (set D) and 38 → 47 (fresh); hard median Age 23,993 → 20,424 and 29,133 → 20,303; standard 19,103 → 17,789 and 18,956 → 17,349; avoidable deaths a game −1.4 (SE 3.4) and −2.0 (SE 3.0); surface raid deaths −0.9 and −1.9 (z −2.6 fresh); deep raid deaths +1.9 and +1.3, concentrated in small colonies (2800027 2 → 138, 2900032 42 → 125, 2900045 50 → 82, 2800041 28 → 47); population at fixed ticks equal (set D) or +3-6% (fresh); idle share +0.7 and +2.9 points. Spec gap 1.364 → 1.295 (set D, 16 → 15 targets met) and 1.497 → 1.475 (fresh, 13 → 13): S1 Ages ended pass in every tier; new misses: hard/standard avoidable rate 2.17 and 2.29 (limit 2.0), standard median Age 17,789 and 17,349 (band from 18,000), a hard 20% drop in 2 and 1 games. Standard 2800013 now stalls below its Underrealm discovery threshold (about 80 dwarves, depth 0, no Age), as 2800027 and 2800045 already did in the controls. | `experiments/runs/2026-12-04_hard_ages/`: `gate_trace.js` (`g_<seed>.json`), `depth_trace.js` (`d_<seed>.json`), `plan_trace.js`, `up_trace.js`, `stuck_probe.js`, `reach_probe.js`; `siw/siw_{setd,fresh}_age.json` (reduced), `siw/full_{setd,fresh}_age.json` (complete), `compare_*.txt`, `full_*_spec.txt`; controls `experiments/runs/2026-12-04_late_famine/gran_{setd,fresh}_age.json`. | Adopted by the user on the complete set: `stayInWindow` on. A pathing bug fix (the switch off is bit-identical to the old game); its price is the deep-raid toll of small colonies that now reach depth, the next step (5.1). |
| E148 | 2026-12-04 | Deep raids on small colonies. Raid traces of 6 games (`deep_trace.js`): colonies of 90-240 dwarves send a single frontier crew of 5-18 with 2-7 guards (mitigation 0.15-0.5) to the deepest floor and lose 1.5-3.5 delvers a raid at depths 8-10 (2800027: 54 raids, 110 deaths; 2900045: 42 raids, 68); a colony of about 1,000 (2800035) sends 90-110 with 30+ guards (mitigation at its 0.9 cap) and loses 0.3 a raid. The frontier is contested by its champion most of the time, and the champion falls to ruins expeditions from the surface, so the crew below has no advance to make there. Candidate `underrealm.crew.placement` "held": as `frontier`, but while the frontier floor is contested (or it is the last floor) the crew works the deepest floor whose raid strength after its own guards stays at or below `held_residual_strength` 0.3 (depth 1 when none does); crews at the 0.9 cap stay at the frontier. Reduced test (12 games, both arms on the current game): deep-raid deaths −17.2 (set D) and −18.1 (fresh, z −2.2) a game, big colonies and standard games identical, Ages 11 → 12 ended. Complete set (48 + 48 games, both arms on the current game, E146 weather and E147 pathing): 14 of 96 games change; avoidable deaths −2.0 (SE 1.3, set D) and −3.0 (SE 1.6, fresh) a game, pooled −2.5 (SE 1.0, z −2.5), hard tier −5.0 (SE 2.0, z −2.5), all of it deep raids (2800027 110 → 50, 2900032 99 → 55, 2900045 69 → 26, 2900042 71 → 34, 2800041 38 → 13, 2800046 44 → 27; worse: 2900030 +4, 2800005 +3, 2800006 +2); Ages ended 48 → 48 and 47 → 48 (2900032 now ends), medians unchanged; population at fixed ticks unchanged; no extinction or famine. Spec: S2 hard/standard rate 1.864 → 1.567 (set D) and 2.294 → 2.004 (fresh); total gap 1.269 → 1.279 (set D, hard idle +0.3 points) and 1.475 → 1.346 (fresh). The controls (`fctl_*`) are the clean reference of the current game: set D 16 of 20 targets, gap 1.269; fresh 13 of 20, gap 1.475. | `experiments/runs/2026-12-04_deep_raids/`: `deep_trace.js` (`r_<seed>.json`, `rsum.py`), `reduced.sh` (`ctl_*`, `held_*`), `full.sh` (`fctl_{setd,fresh}_age.json` control, `fheld_{setd,fresh}_age.json` variant), `compare_held_*.txt`, `compare_full_*.txt`, `f{ctl,held}_*_spec.txt`. | Passes the protocol on the complete set (fewer avoidable deaths, z −2.5; no Age, population or famine cost). `placement` stays `frontier` until the user decides. |
| E149 | 2026-12-04 | Underrealm discovery stall. The gate is found a set delay after the colony first reaches a per-game threshold drawn in 100-150 dwarves. In the E148 reference (96 games) every game finds it, but 2800045 only at tick 19,000 (peak 117) and 2900012 at 14,800 (116); in earlier runs 2800013, 2800027 and 2800045 never did. Water trace of 2800045 (`water_trace.js`): births stop on water capacity (0.58 a tick against a need of about 0.9, prosperity 0), and no well site is left within `waterWorks.siteRadius` 10 of the village (216 cells: 95 refused terrain, about 51 built, about 70 within `minSourceDistance` 8 of a river, 0 left), so the colony keeps one well and about 110 dwarves for 19,000 ticks: the granary pattern of E143. Candidate `waterWorks.maxSiteRadius`: once no site is left within 10, the search widens to 25. 2800045 alone: discovery at 3,500, 71 wells and 610 dwarves at tick 11,500 (was 1 well, 110). Reduced test (every fourth game of both sets, 24 games incl. 2800045 and 2900012, against the E148 `fheld_*` rows, the current game): discovery 19,000 → 3,200 (2800045) and 14,800 → 5,400 (2900012), 13 of 24 games change; avoidable deaths −0.6 (SE 2.3, set D) and −1.6 (SE 1.6, fresh); 20% drops 3 → 0; population at tick 16,000 +159 (SE 74, set D) and +122 (SE 52, fresh), final +210 and +155 (z +2.6, +3.0); Ages ended 24 → 23 (2900032, compound_crisis, no longer ends by 40,000). | `experiments/runs/2026-12-04_discovery/`: `water_trace.js` (`w_2800045.json`, `w25_2800045.json`), `reduced.sh`, `wide_{setd,fresh}_age.json`, `compare_wide_*.txt`; controls `experiments/runs/2026-12-04_deep_raids/fheld_{setd,fresh}_age.json`. | The wider well search removes the stall's cause and costs no lives, but colonies whose inner well sites run out grow 20-40% larger, against a first-Age population already at or above the 600 band. `maxSiteRadius` stays 10 until the user decides. |
| E150 | 2026-12-05 | Upgrade-first houses (6.2 stage 1). In the current game the work plan builds a new house first and raises one only when no free spot is left: 2800010 has 228 houses at level 1 and one at level 2 at tick 12,000 (1,380 beds for 595 dwarves), 2800014 456 houses at 1,797 dwarves. With `structures.house.upgradeFirstAt` 8 a village that already has 8 houses standing or being built raises one of them (lowest level first), waits when every house left to raise is under work or unpaid, and builds anew only when none is left to raise; queued sites count, or a new village got some 70 sites in one tick. Reduced test (every fourth game of set D and of the fresh set, 24 games, against the E148 fheld rows): houses at the Age end 16-74 a colony; idle −0.062 on both sets (SE 0.010 and 0.014), population +172 and +99, 20% drops 1 → 0 and 2 → 0, but avoidable deaths +11.5 (z +2.1) and +8.9 (z +1.7), almost all disease (16 → 164 and 15 → 131): home contacts count up to four sick housemates of the whole house, which a large house nearly always has. With `health.outbreak.householdBeds` 6 (a raised house is a block of 6-bed households; a dwarf meets the house's sick scaled by 6 / capacity, so a level-1 house is unchanged): idle −0.070 (SE 0.010) and −0.052 (SE 0.014), avoidable +2.1 (SE 2.4) and +3.4 (SE 2.9), rate −0.014 and +0.056 per 100 dwarf-years (SE 0.051 and 0.086), disease 16 → 39 and 15 → 33, population +143 and +41, drops 1 → 0 and 2 → 0, Ages ended 12 → 12 on both sets, no extinction, no famine. Scaled contacts still let an outbreak grow without bound inside a large house (2800017 with the wider wells: 227 sick at tick 15,600, 22.7 sick per sick home, against a peak of 20 without the houses; combined reduced test against the E151 rows: disease 18 → 37 and 13 → 40, rate +0.019 and +0.033, SE 0.021 and 0.022). Final version, households as apartments: a house of capacity c holds round(c / 6) households, each resident belongs to one by a fixed hash of its id and meets only that household's sick, as in a small house. Reduced test on the E151 game (wider wells) against the fwide rows: 2800017 peaks at 61 sick; disease 18 → 14 and 13 → 10; idle −0.079 (SE 0.009, z −9.0) and −0.059 (SE 0.015); avoidable +0.75 (SE 1.6) and −0.67 (SE 1.6); rate +0.018 (SE 0.024) and −0.013 (SE 0.016); population −38 and +43 (both within one SE); Ages ended 12 → 12 and 11 → 12; no drop, extinction or famine. | `experiments/runs/2026-12-05_houses/{up8,hh,combo,apt}_{setd,fresh}_age.json`, `compare_{up8,hh,combo,apt}_{setd,fresh}.txt`, `reduced*.sh`, `health_trace.js` (`ht_{wide,combo,apt}_2800017.txt`); map trace `experiments/runs/2026-12-04_map_occupancy/` (`occ_trace.js`, `house_where.js`); solidity season rows now carry houses and all structures standing. Fingerprint with both switches off IDENTICAL to the E148 reference. | Upgrade-first houses need the apartment households; with them the reduced test is green on both sets and the complete set runs next (`experiments/runs/2026-12-05_houses/fapt_*`, both switches on, wider wells adopted). |
| E151 | 2026-12-05 | Complete set of the wider well search (`waterWorks.maxSiteRadius` 25, E149) against the current game (E148 fheld rows), 96 games from a frozen copy of the code. Set D: avoidable rate −0.094 per 100 dwarf-years (SE 0.044, z −2.2), avoidable deaths −1.9 (SE 1.3), deep raids −2.4 (z −2.0), population +166 (z +4.2), 20% drops 3 → 0, idle +0.002, Ages ended 48 → 48 (median 18,455 → 18,195). Fresh games: rate −0.103 (SE 0.036, z −2.9), avoidable −2.2 (z −1.9; hard −4.6, z −2.2), deep raids −2.6 (z −2.3), population +149 (z +4.6), drops 2 → 0, Ages ended 48 → 47 (2900032, compound_crisis, ended at 35,122 before, not by 40,000 now; median 18,619 → 17,781). No extinction, no famine. Spec judge: set D 17/20, total gap 1.222 → 1.148 (the hard 20% drop share passes, standard year-to-year variation 0.104 misses); fresh 14/20 → 16/20, gap 1.297 → 1.210 (hard rate ratio 2.004 → passes, drop share passes). Cost alarm clear (median first-Age dwarf-years 9,301 and 9,186 on set D, 7,706 and 9,240 on fresh games, against 15,000). | `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`, `fwide_*_spec.{txt,json}`, `compare_fwide_{setd,fresh}.txt`, `full.sh`; controls `experiments/runs/2026-12-04_deep_raids/fheld_{setd,fresh}_age.json`. | Every adoption check passes (no extinction, famine or new 20% drop; avoidable rate down beyond two SE on both sets; specification better on both sets). Adopted by the standing instruction of the user (adopt what is green): `waterWorks.maxSiteRadius` 25. |
| E152 | 2026-12-05 | Complete set of upgrade-first houses (8) with apartment households (6) on the E151 game, against the fwide rows, 96 games from a frozen copy. Idle −0.092 (SE 0.009, z −10.2) on set D and −0.081 (SE 0.008, z −9.6) on fresh games; houses late in the Age median 52-54 a colony (at most 83); disease 84 → 61 and 85 → 43. Standard tier unchanged in lives (rate −0.005 and −0.001, SE 0.017 and 0.011). Hard tier worse: set D rate +0.093 (SE 0.052), avoidable +8.3 (SE 5.0), surface raids +3.3 (z +2.5); fresh avoidable +13.8 (SE 12.6), deep raids +2.7 (z +1.9). Two new famines, both in hard games whose first Age now runs much longer: 2800027 (compound_crisis, Age 28,944 → 38,244, 98 starved at about tick 37,000) and 2900041 (full_sim, 24,031 → 37,873, 230 starved in one season); 20% drops 0 → 2 and 0 → 1; no extinction. Hard median Age end 17,825 → 19,233 and 19,295 → 21,589. Spec judge: set D 16/20, total gap 1.148 → 0.720 (idle 0.512 and 0.402); fresh 14/20 (from 16), gap 1.210 → 0.938 (hard rate ratio 2.34 and the drop share miss). Cost alarm clear (8,114-11,192). | `experiments/runs/2026-12-05_houses/fapt_{setd,fresh}_age.json`, `fapt_*_spec.{txt,json}`, `compare_fapt_{setd,fresh}.txt`, `full_apt.sh`; controls `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`; contracts `map density` in `scripts/test_core_simulation_contracts.js`. | Not adopted: the adoption checks fail on new famines and 20% drops in the hard tier. Both switches stay off (`structures.house.upgradeFirstAt` 0, `health.outbreak.householdBeds` 0). The idle gain is the largest yet; next, find why hard colonies with raised houses live longer Ages into famine and raids (houses built late, builders spent on upgrades during crises?). |
| E153 | 2026-12-05 | Overnight training on the E151 game (`npm run ai:train -- --hours 7`, session `experiments/runs/2026-12-05_train`, from commit e3a7049 in a separate worktree; preflight PASS, start snapshots rebuilt for the new game). Cycle 1 continue (`train/c01_continue`) against the champion `fixed_train/c02_focus` at 20k on the fixed games: rpp +0.0446 (lower bound +0.0299), second-half population +88.2, avoidable deaths −2.8 per game; confirmed on 48 fresh games (rpp +0.0377, lower bound +0.0240) and not worse at 8k over all 72 games; promoted. Cycle 2 focus (`train/c02_focus`) against the new champion at 20k: rpp +0.0958 (z +5.1), second-half population +153.8 (767 against 614), but avoidable deaths +2.4 per game (z +1.9; 22.5 against 20.1, the council 17.1): below the council floor on avoidable deaths, not promoted. The loop stopped after 5 h 24 min with too little budget for a third cycle. | `models/registry.jsonl` (last two rows), `experiments/runs/2026-12-05_train/train.log`, `debug/ai_train_latest.json`. | `train/c01_continue` is the champion (the gate promotes on its own); `train/c02_focus` stays a registry row. |
| E154 | 2026-12-05 | Slow early growth of the champion `train/c01_continue` (E153: 134 dwarves against the council's 192 at 8k). Traces of 12 eval-plan games (one per scenario, seeds 1086077-1086088, 8,000 ticks, a row every 250 ticks): both players are equal to tick 2,000 (36 dwarves, 20 births); from tick 3,000 to 6,000 the champion sets the family lever to 0.03-0.11 (council 0.5) while its slow food supply is 1.8-2.0 times the need (council 1.6), so the birth prosperity factor falls to 0.20-0.30 (council 0.60-0.93); it also keeps 27-33% providers (council 50%), 22% delvers (10%) and more builders. No hunger, no work shortage (idle a little lower). At 8k: 228 births against 342, 215 dwarves against 328. Counterfactual on the same 12 games to 20,000 ticks, the family head left to the council: for the first 8,000 ticks only, 8k population +77 (z +4.6), second-half population +90 (z +5.4, 12/12 games), outcome score +0.06 per tick (z +4.4, 12/12), avoidable deaths +2.7 per game (z +1.2, rate per dwarf unchanged); for the whole game, second-half population −180 (z −3.9) and score −0.08: the champion's late family prudence is right, its early prudence is a mistake its own reward condemns. | `experiments/runs/2026-12-05_early_growth/` (`trace.js`, `out/`, `variant.js`, `var/`). | A learning gap, not a game or reward fault: early births pay off only after the 8,000-tick training episodes end (adults at 600 ticks, colony growth compounding past 8k), while depth and per-capita reserves pay at once. Next: a training-recipe test that lets fresh starts see the payoff (longer fresh-start episodes or early-game weight), measured by the gate. |
| E155 | 2026-12-05 | Early-credit recipe test (E154), two runs from the champion `train/c01_continue` with the same seeds (rep 135, frozen worktree of e3a7049 with the 03965dc champion): control = the `ai:train` continue recipe (8,000-tick episodes, 480 + 50); long16k = 16,000-tick episodes at the same machine time (240 + 25). Reduced test on the E154 12 games to 20,000 ticks: control against the champion 8k population +60 (z +5.9), second-half population +143 (z +5.3, 12/12), score +0.083 (z +5.1, 12/12), avoidable +1.7 (z +0.6), family lever back to 0.4-0.6 from tick 5,000; long16k against the control 8k population −37 (z −3.4), second-half −47 (z −1.4), score −0.032 (z −1.5): longer episodes at half the episodes learn less, not judged further. Gate of the control (fixed games re-seeded from the champion, 1528849): against the champion rpp +0.080 (z +5.1, lower bound +0.065), second-half population +148 (z +4.9), avoidable +2.6 (z +1.8); against the council rpp +0.108 (z +6.4), second-half population +248 (762 against 514), avoidable +5.5 per game (22.7 against 17.1, z +4.4): council floor FAIL on avoidable deaths, not promoted. Per 100 second-half dwarves the control loses 3.18 lives, the council 3.98 (z −2.4) and the champion 3.56; the champion itself is +3.0 avoidable deaths above the council on these games (z +2.3). | `experiments/runs/2026-12-05_early_credit/` (`control/`, `long16k/`, `probe/`, `control_gate.log`), `models/registry.jsonl` (last row). | Champion unchanged. The council floor counts avoidable deaths per game, so a colony half again as large fails it while losing fewer lives per dwarf (also `train/c02_focus`, E153); whether the floor should judge deaths per dwarf is a gate-rule decision left to the user. |
| E156 | 2026-12-05 | Council floor judged per dwarf (the user's choice after E155): `gate.councilFloor.metrics` lists `avoidableRate`, avoidable deaths per 100 dwarf-years (whole-game mean population on the 250-tick grid times the horizon in years, at least one dwarf-year), in place of `avoidable` per game; the probe summary carries `mean_pop`, the scorecard outcome `dwarfYears`, `EVALUATION_VERSION` 4 (caches replayed); the baseline path and the 8k guards keep `avoidable`. The E155 control rejudged (frozen worktree, fixed 20k games 1528849): council floor ok (rate 0.21 against the council's 0.23 per 100 dwarf-years, −0.017, z −1.2; rpp, second-half population and extinctions ok as before), 20k gain against the champion rpp +0.080 (lower bound +0.065), confirmed on 48 fresh games (rpp +0.081, lower bound +0.066, second-half population +141); 8k guards on all 72 games against the champion: extinctions ok, avoidable +0.69 per game (4.78 against 4.08, SE 0.33, lower bound +0.37) FAIL, with 8k population +24 to +63 dwarves (z 9); per 100 dwarf-years the same 72 games give +0.025 (SE 0.038, z +0.65, lower bound −0.014), not worse. Not promoted. | `scripts/scorecard.js`, `experiments/challenge_probe.js`, `config.json`, `scripts/test_recipe_contracts.js`; `experiments/runs/2026-12-05_early_credit/control/scorecard_e156.json`, `control_gate_e156.log`; `models/registry.jsonl` (last row). | Rule adopted for the council floor. The control fails only the 8k avoidable-count guard, where it grows faster than the champion; whether the 8k guards should also count deaths per dwarf is left to the user. |
| E157 | 2026-12-05 | The 8k guards judged per dwarf too (the user's choice after E156): `gate.guards` lists `extinctions` and `avoidableRate`. The E155 control rejudged on the same cached games: 8k guards on all 72 games against the champion extinctions ok, avoidable deaths per 100 dwarf-years +0.025 (lower bound −0.014) ok; 20k gain and fresh confirmation as in E156 (lower bounds +0.065 and +0.066), council floor ok: PASS, promoted as `early_credit/control` (champion `train/c01_continue` archived in `models/history/20261205T132538Z_8ae12db1`). Against the old champion it keeps more dwarves at every horizon (8k +24 to +63, second half at 20k +141 to +148) at the same risk per dwarf; on the reduced E154 games its family lever returns to 0.4-0.6 from tick 5,000. | `experiments/runs/2026-12-05_early_credit/control/scorecard_e156b.json`, `control_gate_e156b.log`; `models/registry.jsonl` (last row). | Champion `early_credit/control`. Every avoidable-death test of the gate except the baseline path now judges deaths per 100 dwarf-years. |

## 9. Decision log

| Date | Step | Decision |
|---|---|---|
| 2026-12-03 | - | `STRATEGY.md` archived at commit 350f27d and replaced by this file, focused on idle hands and avoidable deaths (user); E1-E121 and the old plans stay in the archive |
| 2026-12-03 | I6 | Menders held before coding (4.4): what the colony built is about one month of its idle time; the idle gap needs yearly consumption per dwarf or lower output per worker |
| 2026-12-03 | E122 | Isolated the historical well-trip reservations from the other Q1 fixes and Q2's Underrealm changes. The reservations account for about four points of the idle increase under Q1 and stay in place. |
| 2026-12-03 | E123 | The short decomposition points to counting provisions and removing redundant gathering trips. Preserve that efficiency and test bounded seasonal demand for useful work. |
| 2026-12-03 | E124 | Split the reserve targets in the trial. A blanket food target increase failed the safety screen in hard games. The user held any changes to the current stock and water rules. |
| 2026-12-03 | E125 | Whole-game rollbacks confirmed the effect of gathering reservations. Keep the safety base and investigate the guild on top of it. |
| 2026-12-03 | Explorers' Guild | Develop the guild as extra work, with parallel missions and ranks leading to safer deep routes and better artifact searches. Keep the existing stock, gathering and water fixes. Prefer a stable colony, even if a measured result closes an Age slightly earlier. Plan in 6.1; no gameplay change adopted. |
| 2026-12-03 | Explorers' Guild v2 | The user lifted the limits: more ranks, larger parties and missions that seal, clear and scare the deep monsters. Plan 6.1 rewritten as a seven-rank guild sized to bring idle into the band (read-only sizing: 0.311 standard, 0.286 hard), with deep-raid deaths estimated at about a third of today by a frontier-floor Monte Carlo. Design only; no gameplay change adopted. |
| 2026-12-04 | E126-E128 | Measurement rules fixed before the trial: explorers away count as adults at work, and guild deaths are avoidable. Stage 1 of the guild is built behind `guild.enabled` (off) with a panel on `g`. Seasonal, provider and food-output guards were added after the first recall measurement starved 2800028. |
| 2026-12-04 | E129 | Review fixes: explorers away are out of raids, beer counts at its thirst relief, dispatch uses only live offers it can staff, points follow the party that left and a lost party earns none, and field-season departures fit the long missions. The guild-off game is unchanged. |
| 2026-12-04 | E130-E131 | Stage 1 is not adopted: two late famines and three 20% drops in standard, and fewer births in the middle game. The guild stays off. Next: a dispatch rule that reads unmet work, with the user deciding before any effect stage. |
| 2026-12-04 | E132 | The user asked to start the guild later or send fewer dwarves. A later start is the lever that protects births. Halving the cap alone costs Ages and lives, and the field-work hold brings back the late famines. v1 (later start) and v3 (later start, half cap) go to confirmation on fresh games. The guild stays off. |
| 2026-12-04 | Explorers' Guild stage 2 | Stage 2 plan written in 6.1 (design only): raider watch, hunting surveys, herb gathering and ruins scouting each grant a timed boon that lowers one avoidable cause through a `guild` factor in the modifier ledger, every effect behind its own switch. It starts after the fresh-game confirmation of stage 1, with a read-only sizing of when each cause's deaths fall against the rank ticks. |
| 2026-12-04 | E133 | Fresh-game confirmation: the later start with half the cap (v3) is the stage 1 dispatch without a measured cost; the later start with the full cap gives more work but one hard collapse and a lower hard population. The late famines of set D did not appear on fresh games. Guild still off; adoption of v3 and removal of the field-work hold left to the user. |
| 2026-12-04 | E133 adopted | The user adopted v3 as the guild's dispatch: `guild.dispatch.minAbleAdults` 150 and `awayCapScale` 0.5 are the defaults, the field-work hold (`maxFieldOpenShare`) is removed. `guild.enabled` stays off; stage 1 is closed and stage 2 is next. |
| 2026-12-04 | E134-E136 | Stage 2 sized and measured: the three surface boons work and cut avoidable deaths a little (−0.3 a game in 4,000 ticks), ruins scouting stays off, faster ranks are held until the deep missions have effects. Next: whole games with the three boons on. |
| 2026-12-04 | E137 | Whole games: the three surface boons keep every guard and cut hunting and hard-tier raid deaths; small gain, no measured cost besides one marginal hard Age-ratio reading on the fresh set. Awaiting the user's adoption decision. |
| 2026-12-04 | E137 adopted | The user adopted the three surface boons: `guild.effects.raider_watch`, `hunting_survey` and `herb_gathering` are on by default, ruins scouting stays off. `guild.enabled` stays off; stage 2 is closed and the deep missions (stages 3-4) are next. |
| 2026-12-04 | E140 | Whole games: seals and charts cut deep-raid deaths by about 1.4 a game on both sets and avoidable deaths on fresh games, but two set D games past tick 34,000 starve after mass post-harvest departures. Seals and charts stay off; next, a dispatch hold for a year after the levy ran, measured with all boons on. |
| 2026-12-04 | E141 | The post-levy dispatch hold is rejected (`holdAfterLevyTicks` stays 0): fewer explorers, no deep gain, more surface-raid deaths, and a famine in another set D colony past tick 34,000 with departures held. The late famines are a weakness of very old colonies that never end their Age, to study on its own. |
| 2026-12-04 | E141 adopted | The user adopted seals and frontier charts: `guild.effects.seal_burrows` (x0.5 per seal, at most three, one worn every 1,200 ticks) and `frontier_chart` (x0.6 for 800 ticks) are on by default, ruins scouting stays off and the post-levy hold stays 0. `guild.enabled` stays off; the late famines of very old colonies are a step of their own. |
| 2026-12-04 | E142 | The user turned the Explorers' Guild on for every new game (game 3.2.0) and asked to remove what is unused: the ruins scouting charges and the post-levy hold are gone. Ranks, boons and the late famines of very old colonies stay open steps. |
| 2026-12-04 | - | The guild panel is redrawn as a board of mission cards with three-phase trip bars and a mission profile with emblem, timeline, roster and the route on a terrain map or down the Underrealm shaft (`display.guild_panel`, chosen by the user from three proposals). Presentation only: read-only, RNG-free, no simulation or save change. |
| 2026-12-04 | E143 | Late famines traced to granaries that stop at 12-13 when the village fills the 10-cell site radius; a wider search (25) removes both famines of the reduced test. Next: the complete set before adoption. |
| 2026-12-04 | E144 | Complete set: the wider granary search (25) removes the late famines and the 20% drops of set D and cuts avoidable deaths on both sets; hard set D games grow larger and end their Age later. `maxSiteRadius` stays 10 until the user decides. |
| 2026-12-04 | E144 adopted | The user adopted the wider granary search: `preservation.plan.maxSiteRadius` 25 is the default. The birth overshoot after good years and the longer hard Ages stay open steps. |
| 2026-12-04 | E145 | Climate-neutral births rejected at the reduced test (no fewer levy seasons, no smaller colonies, a new late famine); not built into the game. The birth overshoot now costs no lives and is left as it is. |
| 2026-12-04 | E146 | The user adopted seasonal weather (`weather.seasonal` on: no snow in summer, no drought in winter) after the reduced test and stopped the complete set; the slight rise in avoidable deaths is left to the next complete run to confirm or clear. |
| 2026-12-04 | E147 | The slow hard Ages came from a pathing loop that held the single structure-upgrade slot for tens of thousands of ticks (no level-5 mine, no mithril, no tier-2 gear, the depth-2 champion never beaten). The user adopted the fix (`population.pathing.field.stayInWindow` on) on the complete set, taking the runs that mixed in the seasonal weather as valid: 94 of 96 Ages now end, hard Ages near 20,000 ticks, avoidable deaths not higher overall. Next: deep raids on small colonies that now reach depth, and the colonies that stall below the Underrealm discovery threshold. |
| 2026-12-04 | E148 | Small colonies lost their frontier crews to deep raids while the frontier waited for its champion. The `held` crew placement keeps a crew its guards cannot protect on a floor they can while there is no advance to make below: about half the deep-raid deaths of the colonies it touches, nothing else changes. `placement` stays `frontier` until the user decides. |
| 2026-12-04 | E148 adopted | The user adopted the held crew placement: `underrealm.crew.placement` `held` (`held_residual_strength` 0.3) is the default. The `fctl_*` runs stay the reference of the game before it. |
| 2026-12-04 | E149 | The slow Underrealm discoveries come from colonies that run out of well sites within 10 of the village and stop growing on water below their discovery threshold. A wider well search (25) ends the stall at the reduced test without costing lives, but makes the affected colonies 20-40% larger; `maxSiteRadius` stays 10 until the user decides. |
| 2026-12-04 | Spec v2 | The user lifted the 600 upper bound of the first-Age population (S3 is now at least 300): the colony grows as far as its land allows and the policy chooses its size. Machine time is watched by a cost alarm in `spec_probe.js` (median first-Age dwarf-years per tier at most 15,000, reported apart from the targets and the gap), and the map's crowding by structures becomes an open step. |
| 2026-12-05 | E150 | Upgrade-first houses cut the houses of a colony from hundreds to a few dozen and idle by 5-7 points; alone they multiply disease deaths through home contacts, so they go together with apartment households (`health.outbreak.householdBeds` 6: each resident meets only its own 6-bed household; scaling the contacts alone was not enough). Both switches stay off until the complete set. |
| 2026-12-05 | E151 adopted | The wider well search passes the complete set (avoidable rate −0.09 and −0.10 per 100 dwarf-years, no 20% drop left, specification better on both sets) and is the default: `waterWorks.maxSiteRadius` 25. The population upper bound it exceeded was lifted by spec v2. |
| 2026-12-05 | E152 | Upgrade-first houses with apartment households cut idle by 8-9 points and the houses to about 50 a colony, but bring two late famines and three 20% drops in the hard tier; not adopted under the standing rule (adopt only what is green). Training runs on the E151 game with both switches off. |
| 2026-12-05 | E153 | `train/c01_continue` is the champion of the E151 game (promoted by the gate: more dwarves and fewer avoidable deaths than `fixed_train/c02_focus`, confirmed on fresh games). The focus candidate grew larger colonies but lost more lives than the council allows; growth never offsets deaths (E73), so it stays a registry row. |
| 2026-12-05 | UI languages | Interface translations (`src/i18n.js`, `locales/en`, `locales/it`) with a Language choice in Options (`display.language`), phase 1: start menu, Options, map dashboard, key bar, tips, legend, dwarf sheet, Guild panel, panel headers and notices. Presentation only: the simulation fingerprint is identical and no save or training input reads the language. Phase 3 (same day): the Colony Report, the Warrior League and Technical rows (stable row ids, so colours and report lookups no longer read English prefixes), event texts, saga beats, the story ribbon and the cycle-transition panel (translated at draw time from the English messages in the state, `src/render/event_text.js`: 172 templates, every one of 78,854 messages of eight 24,000-tick games translated) and the dwarf sheet's lore (Italian pools picked with the English seed indices). Italian texts worded to fit: the contract test fails when a language cuts more rows than English. English renders byte-identical, simulation fingerprint identical. Proper names (dwarves, places, factions, nemeses) stay as generated. |
| 2026-12-05 | E154 | The champion's slow start comes from its early family lever (near 0 from tick 3,000 to 6,000 with food to spare); with the council's early family value it scores better on its own reward in 12 of 12 games. Not a game change: the fix belongs to training (early-game credit). |
| 2026-12-05 | E155 | Longer training episodes rejected at the reduced test. The plain continue run grows early and wins the gate's reward test clearly, but fails the council floor on avoidable deaths counted per game; not promoted. |
| 2026-12-05 | E156 | The user chose to judge the council floor by avoidable deaths per 100 dwarf-years, so a larger colony is judged by each dwarf's risk. The E155 control then passes the floor and the 20k confirmation but fails the 8k avoidable-count guard (+0.69 per game, not worse per dwarf); champion unchanged. |
| 2026-12-05 | E157 | The user extended the per-dwarf judgement to the 8k guards; the control passes the whole gate and is the new champion `early_credit/control`. |
| 2026-12-05 | Lens | The lens ([x], `display.lens`): a cursor over the map with a bottom-corner panel naming the tile, what stands on it, the dwarves there and why something is off (the report's status marks and the distress threshold), `Tab` through points of interest, `Enter` to the dwarf sheet, `f` to follow, `1`-`6` thematic tints (fertility and irrigation, water distance, forest, pasture, danger, a dwarf's way to work and home), `Enter` in the Event Log to put the lens on an event; it pauses the game while open (`display.lens.auto_pause`, an Options choice). Presentation only: lens state lives in the app, never in the game state or saves; read-only and RNG-free (`scripts/test_lens_contracts.js`), simulation fingerprint IDENTICAL. |
| 2026-12-05 | Lens details | The lens summary carries more per element (a house's level and residents, a field's crop quality and harvest, a farm's herd at home or up, a granary's provisions, a hospital's patients, latrines served, ruins rooms and relics, the merchant's phase and trades, a dwarf's health and pregnancy), and `d` opens a full-height detail view of one element of the tile (a dwarf's age, clan, health, mood and fatigue, partner, home, work and best skills; a building's purpose, workers, colony totals and village; a village's founding year and houses; a tile's layers as bars), `Tab` / `Shift+Tab` through the tile's elements, kept by identity (`display.lens.detail_width`). Presentation only: app-side state, read-only and RNG-free (`scripts/test_lens_contracts.js`), simulation fingerprint IDENTICAL. |
