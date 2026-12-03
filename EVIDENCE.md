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
| S3 Population | first-Age population (from tick 10,000) 300-600; no 20% drop; year-to-year variation at most 0.1 |
| S4 Labour | idle share of able adults 15-35%; hungry or thirsty at most 1% |
| S5 Caps | no cap without a cost or speed reason |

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

Ordered proposal; each step is a separate measured change with its rules written here first.

1. Winter fuel (idle, safety-neutral): household wood burnt in winter, an autumn reserve of its own, released
   by the levy after food and water; no fuel costs health through the existing cold path, never a direct death.
2. Reserves high and delvers high as a council rule, on whole games (idle about -0.09).
3. Deep raids: rune carvers or a strength-scaled ward spending rule (5.1).
4. Levy release of upgrade jobs and an earlier or graded levy (5.4), checked on `compound_crisis` 2800028.
5. Goods that wear out (clothing, leather, tools), if idle is still above the band.
6. Lower output per worker (X3 search on the four safe E117 keys) for what is left of the idle and the
   population gap.
7. Then the learned decisions (X4 levers) and a fresh `npm run ai:train`.

## 7. Tuning surface

`config.json` is the authoritative parameter set. Knobs that matter for the open steps:

| Area | Keys | Current |
|---|---|---|
| Work plan | `workPlan.*` | on; `parallelUpgrades` false, `advanceFirst` false (E119), `helpProviders` false, `upgradeOrder` advance, `rareMinerals` on, `levyWorks` water, sanitation, farm, herd, hunt, preserve, canal, outpost |
| Castes | `castes.quotas`, `castes.levy` | providers 0.45, guards 0.1, delvers 0.1 (lever paths); levy below food sufficiency 0.8 or 1 month in store, helper pace 0.5 |
| Gather trigger | `jobs.gatherTriggerRatio` | lever `reserves`: food and water, low 1, high 2 |
| Underrealm crews | `underrealm.crew` | roles miner 0.12, hauler 0.08, guard 0.1; frontier placement; `escort` off (E120) |
| Deep raids | `underrealm.deepFaction` hostiles | guard mitigation 0.07 per guard, cap 0.9; spawn chance x (1 + crew / 24) x layer difficulty |
| Wards | `underrealm.shrines.ward` | charge every 16 ticks, 1.2 per shrine + 0.3 per guard, store 8 per floor, 2 spent per raid (max 4), strength -0.08 and losses -0.12 per charge, 3 stone + 1 mana crystal per charge |
| Housing | `population.housing.buildTargetRatio` | 1.7 beds per dwarf |
| Ecology | `ecology.*` | one wood trip 1.15 wood for 0.05 forest density; regrowth 0.04 per season |
| Specification | `experiments/spec_probe.js` `SPEC` | section 1 |

The reward, recipe, evaluation and training-loop knobs are described in `TRAINING.md` and the archived
`STRATEGY.md` section 7.

## 8. Evidence rows (from E122)

| Id | Date | Finding | Data | Decision |
|---|---|---|---|---|

## 9. Decision log

| Date | Step | Decision |
|---|---|---|
| 2026-12-03 | - | `STRATEGY.md` archived at commit 350f27d and replaced by this file, focused on idle hands and avoidable deaths (user); E1-E121 and the old plans stay in the archive |
| 2026-12-03 | I6 | Menders held before coding (4.4): what the colony built is about one month of its idle time; the idle gap needs yearly consumption per dwarf or lower output per worker |
