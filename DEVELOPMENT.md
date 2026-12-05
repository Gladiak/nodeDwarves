# NodeDwarves Development

The working document for the next changes to the game and its AI: what the game must be (specification), where
it stands, how a change is measured and adopted, what is still open, the knobs that matter, and the evidence
rows and decisions of new work.

History stays in git, out of the way:

```bash
git show e7c6c35:EVIDENCE.md    # E122-E157: idle-hands and avoidable-death studies, the Explorers' Guild plan as built, full decision log to v3.3.0
```

```bash
git show 350f27d:STRATEGY.md    # E1-E121: the game v2 plans (G1, P, Q, W, X, I, T, S, A, R, ...) and their decision log
```

Tags in code comments and `AGENTS.md` point into those archives: `EVIDENCE.md E<n>` or `EVIDENCE.md 6.1` (the
guild plan) into the first, `STRATEGY.md G1 V3`, `E69` (up to E121) or `plan X` into the second. New evidence
rows here continue from E158.

Contents:
1. Goal and game specification
2. Where the game stands (v3.3.0)
3. Measurement protocol
4. What is known (summary of the archive)
5. Open steps
6. Tuning surface
7. Evidence rows (from E158)
8. Decision log

---

## 1. Goal and game specification

Goal (user): a solid colony base, then a solid endgame. An Age has no set length (user, 2026-12-05): a colony
that ends its Age sooner plays better than one that takes longer, so an earlier Age end is a merit, never a miss
(800 ticks a year).

Specification v3 (agreed with the user on 2026-12-03, population bound lifted on 2026-12-04, Age length band and hard Age ratio dropped on 2026-12-05), judged per tier by
`experiments/spec_probe.js` (standard = the standard game; hard = `compound_crisis`,
`underrealm_late_gauntlet`, `full_sim`):

| Target | Rule |
|---|---|
| S1 Age end | an Age ends within 40,000 ticks in at least 6 of 8 games of each scenario; the median first Age end of each tier is reported as a merit (earlier is better), never a target band |
| S2 Survival | avoidable deaths at most 1.0 per 100 dwarf-years; hard rate at most 2 x standard; no extinction in standard, at most 1 of 24 in hard; the founders of a new Age never die out |
| S3 Population | first-Age population (from tick 10,000) at least 300, no upper bound; no 20% drop; year-to-year variation at most 0.1 |
| S4 Labour | idle share of able adults 15-35%; hungry or thirsty at most 1% |
| S5 Caps | no cap without a cost or speed reason |

Population: a colony grows as far as its land, water and work allow, and the policy chooses how large; the
reward weighs growth against avoidable deaths (E73). A large colony costs machine time (a tick costs roughly in
proportion to the dwarves alive: about 1 s per 1,000 ticks at 110 dwarves, 6 s at 650), so `spec_probe.js`
raises an alarm, outside the targets and the total gap, when the median first-Age dwarf-years of a tier exceed
15,000.

Avoidable deaths: every death except old age (starvation, thirst, cold, disease, surface raids, deep raids,
ruins expeditions, hunting accidents, guild missions; `AVOIDABLE_CAUSES` in `src/ai/outcome_reward.js`). Every
life counts: an avoidable death must cost more than a new life can earn (E73).

## 2. Where the game stands (v3.3.0)

**Game.** Reference runs: E151 (`experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`,
git-ignored; council play, 48 games each, played to 40,000 ticks and stopped at the first Age end; set D seeds
from 2,800,001, fresh set from 2,900,001). Under specification v3 set D meets 15 of 18 targets (total gap 1.148), the fresh
set 15 of 18 (1.168):

| Target | Set D standard | Set D hard | Fresh standard | Fresh hard | Band |
|---|---:|---:|---:|---:|---|
| Median first Age end | 18,442 | 17,825 | 17,251 | 19,295 | merit: earlier is better |
| Ages ended within 40,000 | 24/24 | 24/24 | 24/24 | 23/24 | at least 6 of 8 per scenario |
| Avoidable deaths per 100 dwarf-years | 0.133 | 1.52 x | 0.143 | 1.61 x | at most 1.0; hard at most 2 x |
| First-Age population | 711 | 620 | 652 | 581 | at least 300 |
| Year-to-year variation | **0.104** | 0.090 | **0.113** | 0.081 | at most 0.1 |
| Idle share of able adults | **0.580** | **0.509** | **0.574** | **0.490** | 0.15-0.35 |

No extinction, no famine, no 20% drop; hungry or thirsty at most 0.1%; median first-Age dwarf-years 7,700-9,300
(alarm at 15,000). The Explorers' Guild reaches rank V in a median game (about 270 departures).

Avoidable deaths per game to the first Age end, by cause:

| Cause | Set D standard | Set D hard | Fresh standard | Fresh hard |
|---|---:|---:|---:|---:|
| Deep raids (Underrealm) | 8.2 | 9.2 | 6.8 | 11.2 |
| Surface raids | 0.6 | 7.0 | 0.5 | 10.4 |
| Hunting | 3.3 | 1.5 | 3.2 | 1.5 |
| Disease | 1.3 | 2.2 | 1.3 | 2.2 |
| Ruins expeditions | 0.9 | 1.0 | 0.5 | 1.0 |
| Starvation, thirst, cold, guild | 0 | 0 | 0 | 0 |
| **Total** | **14.3** | **20.8** | **12.2** | **26.3** |

**AI.** Champion `early_credit/control` (E157, promoted 2026-12-05; previous champions in `models/history/`, every
verdict in `models/registry.jsonl`). Against the previous champion `train/c01_continue` it keeps 24-63 more
dwarves at 8,000 ticks and about 145 more in the second half of a 20,000-tick game at the same avoidable deaths
per 100 dwarf-years; against the council about 250 more in the second half, 0.21 avoidable deaths per 100
dwarf-years against 0.23. The gate judges avoidable deaths per 100 dwarf-years in the council floor and the
8,000-tick guards (E156-E157).

## 3. Measurement protocol

Rules are fixed before any number, written here before the run, and a change is adopted only by them.

- Pinned Node.js major (`.nvmrc`, `package.json` `engines.node`); the major is part of every cache key (E89).
- Refactors and optimizations are bit-identical: `node scripts/sim_fingerprint.js --save <file>` before,
  `--compare <file>` after must report IDENTICAL, plus `npm test`.
- New behaviour enters behind a config switch that is off until measured; with the switch off the
  fingerprint stays IDENTICAL.
- Long runs play a frozen copy of the code (a git worktree of the commit under test), so other work on `main`
  cannot change a run halfway.
- Reduced test first, complete set only if promising (`AGENTS.md`):
  - snapshot A/B for point changes: a bank of mid-game states of set D (`experiments/snapshot_probe.js build`,
    for example at tick 8,000, or later for the Underrealm and the guild ranks), 3,000-4,000 ticks, paired
    against the council base:

    ```bash
    node experiments/snapshot_probe.js run --bank <bank> --from 8000 --ticks 3000 --workers 11 --set <path>=<json> --out <variant>.json
    ```

    ```bash
    node experiments/snapshot_probe.js compare <base>.json <variant>.json
    ```

  - or only the games that reach the phase under study (`experiments/solidity_probe.js --seeds`);
  - council lever paths (`castes.quotas.*`, `jobs.gatherTriggerRatio`, ... in `ai.levers.definitions`) cannot
    be tested with `--set`: the council writes them at every decision; hold them with
    `--profile '{"<lever>":{"u":0|1}}'`.
- Complete set: set D and the fresh set played to the first Age end, paired per game against the reference
  rows of section 2, judged by the specification:

  ```bash
  node experiments/solidity_probe.js --horizon 20k --ticks 40000 --games 48 --stop-at-cycle --workers 11 --set <path>=<json> --out <run>_age.json
  ```

  ```bash
  node experiments/spec_probe.js --age <run>_age.json --json <run>.json
  ```

  `--games 48` is required (the default plays 32 and breaks the pairing); the fresh set adds `--seed-base 2900001`
  as in the E151 `full.sh`.
- Adoption rules for game changes (complete set, each tier):
  - the avoidable rate does not rise beyond one SE; deep-raid and surface-raid deaths do not rise beyond one SE;
  - Ages ended within 40,000 ticks are not fewer; an earlier median Age end counts in a change's favour, a later
    one against it, never as a band;
  - no extinction in standard, at most 1 in 24 in hard, no famine and no game with a new 20% drop;
  - artifacts are not lower;
  - idle, population and the total spec gap are reported for every run, never as the reason to adopt;
  - standing instruction of the user: adopt what is green, hold anything that fails a rule.
- Snapshot screens: signal = the target falls with z <= -2; unsafe = avoidable rate up beyond one SE (all games or a
  tier), hungry or thirsty above 1%, or raid deaths up with z >= 2; slows the advance = depth or artifacts down
  with z <= -2. Only safe signals go to the complete set. Treat |z| < 1 as no effect; report paired deltas with SE
  and z, per tier.
- Training changes keep the protocol of `TRAINING.md` and the promotion gate of `scripts/scorecard.js`
  (`ai.evaluation`).
- Every simulation, reward, action/observation or training-recipe change gets an evidence row (section 7) and a
  decision-log row (section 8) in the same change set.

## 4. What is known (summary of the archive)

**Idle hands** (S4, the largest miss; archive sections 4 and 6.1-6.2):
- idle is slack in a safe colony, not a sizing or caste gap: colonies make 1.1-2.2 x their food with months in
  store, every caste is idle about equally, and the largest job is fetching water (E118);
- Q1's gathering rules (provisions counted in the food trigger, tile and well-trip reservations) raised idle by
  about 46 points but removed wasted trips; the user keeps them (E122-E125);
- what the colony builds is worth about one month of its idle time, so upkeep, small trades and lever settings
  move idle by a few hundredths; only yearly needs per dwarf (winter fuel, goods that wear out) or lower output
  per worker can fill the gap (sizing of 2026-12-03);
- the Explorers' Guild cut idle by about 7 points (E142); upgrade-first houses with apartment households cut it
  by another 8-9 points but brought two late famines and three 20% drops in the hard tier (E152, not adopted).

**Avoidable deaths** (archive section 5 and E137-E151):
- deep raids are the first cause: about 70% fall at depths 7-10, guard mitigation sits at its 0.9 cap, every
  raid spends exactly two ward charges whatever its strength (the spending rule is the limit); the guild's seals
  and charts (E140-E141) and the `held` crew placement (E148) cut them by about a third;
- surface raids are the hard-tier cause (7-10 a game); guards stand idle most of the peace;
- famine was a crisis path of very old colonies (granaries and wells capped by the 10-cell site radius) and is
  gone since the wider searches (E144, E151).

**Guild designs not built** (archive 6.1): *clear a floor* (rank V: a party ends an active raid and keeps the
floor quiet for 800 ticks; Monte Carlo deaths x0.09), *terror marks* (VI: raids at half strength for 800 ticks)
and *ruins revisits* (VII). Clearing parties would lose about 0.5 lives per 4,000 ticks of a held floor.

**Training** (E153-E157): the 8,000-tick training episodes end before births pay off, so a policy learns a
prudent early family lever; plain continued training largely fixes it, longer episodes at equal compute do not.

## 5. Open steps

Each step is a separate measured change, with its rules written here before the run.

1. Idle (S4): retry upgrade-first houses with apartment households together with the carrier-position anchor
   (`resources.gatherAnchor` "position", E158). Reduced test (rules fixed before the run): every fourth game of
   set D and of the fresh set (the E152 reduced seeds) plus 2800027, 2800028 and 2900041, two arms (anchor alone;
   anchor with the houses), paired against the E151 fwide rows. Promising when, in each arm: no starvation death
   and no new 20% drop in any game; the avoidable rate (all games, each tier) not up beyond one SE; deep-raid and
   surface-raid deaths not up with z >= 2; Ages ended within 40,000 not fewer. Idle, population and Age ends are
   reported. Promising arms go to the complete set. Done (E158): both arms pass; with efficient trips the houses no
   longer cut idle. The user chose the anchor alone for the complete set: not adopted (E159).
2. An earlier or graded levy, checked on `compound_crisis` 2800028; any change that adds long work must be released
   by the levy. (Releasing upgrade jobs is not needed for the houses: in the E152 famines no upgrade or build site
   was open during the crisis, E158.)
3. Winter fuel (idle, safety-neutral): household wood burnt in winter, an autumn reserve of its own, released by
   the levy after food and water; no fuel costs health through the cold path, never a direct death. Goods that
   wear out (clothing, leather, tools) only if idle is still above the band.
4. Deep raids: a strength-scaled ward spending rule or rune carvers (charges carved as work), then guild stage 4
   (clear a floor, terror marks).
5. Surface raids in the hard tier: which scenarios and raid sizes kill; guard drills.
6. Year-to-year variation (S3, standard 0.104-0.113).
7. A readable map (map density): levels for the utilities that grow with the colony (deeper wells, larger
   latrines and granaries), a footprint budget per village, fields drawn as worked land.
8. Lower output per worker (the four safe E117 sizing keys, about -0.1 idle at 2.5 steps) for what is left.
9. Training: further `npm run ai:train` cycles on the current game; learned decisions for the levers the council
   still fills.
10. Age pace in training (2026-12-05): an Age ended sooner is a merit, but the reward and the gate's `rpp` pay a
    policy to delay the Age end: a new Age restarts at `endgame.resetPopulation` 30 dwarves, so each 1,800 ticks
    sooner cost a colony of about 250 roughly 400 reward (population term, 1/100 per dwarf every 10 ticks), against
    24 for the Age end itself (`prestige.cycleResetBonus` 120 x weight 0.2). Not measured yet (the paired run was
    stopped at the user's request); give the Age end its own credit before the wait is removed again (E160).

## 6. Tuning surface

`config.json` is the authoritative parameter set. Knobs that matter for the open steps:

| Area | Keys | Current |
|---|---|---|
| Work plan | `workPlan.*` | on; `parallelUpgrades` false, `advanceFirst` false (E119), `helpProviders` false, `upgradeOrder` advance, `rareMinerals` on, `levyWorks` water, sanitation, farm, herd, hunt, preserve, canal, outpost |
| Castes | `castes.quotas`, `castes.levy` | providers 0.45, guards 0.1, delvers 0.1 (lever paths); levy below food sufficiency 0.8 or 1 month in store, helper pace 0.5 |
| Gather trigger | `jobs.gatherTriggerRatio` | lever `reserves`: food and water, low 1, high 2 |
| Underrealm crews | `underrealm.crew` | roles miner 0.12, hauler 0.08, guard 0.1; `held` placement (E148, `held_residual_strength` 0.3); `escort` off (E120) |
| Deep raids | `underrealm.deepFaction` hostiles | guard mitigation 0.07 per guard, cap 0.9; spawn chance x (1 + crew / 24) x layer difficulty |
| Wards | `underrealm.shrines.ward` | charge every 16 ticks, 1.2 per shrine + 0.3 per guard, store 8 per floor, 2 spent per raid (max 4), strength -0.08 and losses -0.12 per charge, 3 stone + 1 mana crystal per charge |
| Water works | `waterWorks.siteRadius`, `maxSiteRadius` | wells within 10 of a village, out to 25 once none is left (E151) |
| Granaries | `preservation.plan` | sites within 10 of the village, out to 25 (`maxSiteRadius`, E144); 150 provisions each |
| Age end | `endgame.minTicksAfterArtifacts` | 1,800 (the champion's game; 0 tried in E160 and withdrawn) |
| Gathering anchor | `resources.gatherAnchor` | `home` (nearest source from the carrier's home); `position` measured in E158 |
| Housing | `population.housing.buildTargetRatio`, `structures.house.upgradeFirstAt`, `health.outbreak.householdBeds` | 1.7 beds per dwarf; upgrade-first houses off (0; 8 measured, E152); apartment households off (0; 6 measured, E152) |
| Ecology | `ecology.*` | one wood trip 1.15 wood for 0.05 forest density; regrowth 0.04 per season |
| Explorers' Guild | `guild.*` | on (E142); dispatch from 150 able adults on half the rank cap; surface boons x0.6/0.6/0.7 for 400 ticks; seals x0.5 (max 3, one worn per 1,200 ticks), charts x0.6 for 800 ticks |
| Weather | `weather.seasonal` | on (E146): summer excludes cold, winter excludes drought |
| Pathing | `population.pathing.field` | travel-time field in an 18-cell window; `stayInWindow` on (E147) |
| Promotion gate | `ai.evaluation.gate` | `guards` extinctions and `avoidableRate` (E157); `councilFloor` rpp, latePop, extinctions, `avoidableRate` (E156) |
| Specification | `experiments/spec_probe.js` `SPEC` | section 1 |

The reward, recipe, evaluation and training-loop knobs are described in `TRAINING.md`.

## 7. Evidence rows (from E158)

| Id | Date | Finding | Data | Decision |
|---|---|---|---|---|
| E158 | 2026-12-05 | Why hard colonies with raised houses starved (E152). Traces of 2800027 and 2900041, base (E151) against upgrade-first houses with apartment households: both famines fall inside the first Age (ticks 19,000-23,400 and 26,700), and the long Age follows the collapse; no upgrade job or build site was open during either crisis, so builders were not held by upgrades. Water was the cause: with the houses a water carrier brought about half as much (0.010-0.022 a tick against 0.033-0.045), so 350-465 of about 540 dwarves carried water with stores at zero, while the base fed 800-970 with 300-400 carriers. A carrier picks the nearest source to its home (`createGatherJob`); with 60-88 dwarves in one raised house the wells by the house (2.4 cells away) fill with claims, and carriers walk 29-31 cells a trip to wells (base 11) and up to 45 to river tiles, while the wells stay nearly full (23 of 32 on average). The E152 idle gain is largely this walking (population at ticks 10,000-20,000 -23 to -44 a tier). Candidate `resources.gatherAnchor` "position" (nearest source from where the carrier stands; default "home", fingerprint IDENTICAL). Traces: 2800027 with the houses no famine, 1,092 dwarves at year 29 (base 960); 2900041 no famine, Age ended about year 24 (base 30). Reduced test (27 games: the E152 reduced seeds plus 2800027, 2800028, 2900041, against the fwide rows): anchor alone, set D / fresh: no starvation, extinction or 20% drop, Ages ended 14 -> 14 and 12 -> 13, avoidable rate -0.029 (SE 0.024) and -0.050 (SE 0.052), deep raids -0.6 and -3.8, surface raids +2.0 (SE 2.0) and 0.0, population +13 and +70 (within one SE), idle +0.056 (z +5.0) and +0.075 (z +3.0); standard median Age end 18,169 -> 16,431 and 17,115 -> 18,083. Anchor with the houses: no starvation, extinction or drop, Ages ended 14 -> 14 and 12 -> 13, rate +0.000 (SE 0.026) and -0.051 (SE 0.050), avoidable +1.8 and -5.5 (z -1.75), surface raids +4.9 (z +1.81; hard +8.3, z +1.83) and -1.8, population +60 and +65, idle +0.012 (SE 0.013) and +0.049 (SE 0.029); standard median Age end 16,890 and 16,053. | `experiments/runs/2026-12-05_house_idle/`: `house_trace.js`, `water.js`, `cmp.js` (`{base,apt,pos,aptpos}_<seed>.json`), `trip_trace.js`, `trips.js` (`trip_{base,apt}_<seed>.json`), `reduced.sh`, `{pos,aptpos}_{setd,fresh}_age.json`, `compare_{pos,aptpos}_{setd,fresh}.txt`; controls `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`; contract `gather anchor` in `scripts/test_core_simulation_contracts.js`. | Both arms pass the reduced rules (no famine in the crisis games, no rate rise). With efficient trips the houses no longer cut idle, and both arms shorten the standard Age below 18,000 on set D, which the complete set's S1 rule would fail. `gatherAnchor` stays "home" until the user decides on the complete set. |
| E159 | 2026-12-05 | Complete set of the carrier-position anchor alone (`resources.gatherAnchor` "position") against the E151 fwide rows, 96 games from a frozen copy, judged by specification v3. Set D / fresh: no starvation, extinction or 20% drop; Ages ended 48 -> 48 and 47 -> 48; avoidable rate -0.013 (SE 0.012) and -0.022 (SE 0.022), lower in every tier; deep raids -0.25 (SE 0.93) and -1.15 (SE 1.07); surface raids +0.83 (SE 0.78, z +1.07; hard +1.6, SE 1.5) and +0.08 (SE 0.52; standard +0.38, SE 0.24, z +1.57); population +7 and +32 (within one SE); idle +0.040 (z +7.8) and +0.054 (z +7.2); Age end, paired, +23 ticks (SE 561) and +581 (SE 773), standard -665 (SE 648) and +478 (SE 475): no change beyond one SE either way. Spec judge: set D 16/18 (variation now passes), total gap 1.148 -> 1.365; fresh 15/18, gap 1.168 -> 1.469 (idle). | `experiments/runs/2026-12-05_house_idle/full_pos.sh`, `fpos_{setd,fresh}_age.json`, `fpos_*_spec.{txt,json}`, `compare_fpos_{setd,fresh}.txt`; controls `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`. | Not adopted under the standing rule: surface-raid deaths rise beyond one SE on set D and in the fresh standard tier (small, z 1.1-1.6), and idle rises by 4-5 points. The anchor stays "home"; it remains the piece that removes the E152 famines if the houses are retried. |
| E160 | 2026-12-05 | The fixed wait after the last artifact (`endgame.minTicksAfterArtifacts` 1,800 ticks) at 0, reduced test on the 27 E158 games against the fwide rows, rules fixed before the run: every game is the same as its fwide row at every whole season up to the old Age end minus 1,800 ticks (population, busy, avoidable deaths, births, depth), each of the 26 ended Ages ends exactly 1,800 ticks sooner (set D 14/14, fresh 12/12), and 2900032 ends in neither arm, so no Age is lost. | `experiments/runs/2026-12-05_house_idle/reduced_wait.sh`, `wait_check.js`, `nowait_{setd,fresh}_age.json`; controls `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`. | Adopted (user, specification v3: no constraint on Age length): `endgame.minTicksAfterArtifacts` 0. The colony plays the same game and its Age ends 1,800 ticks (2.25 years) sooner; the deaths of those ticks leave the per-game counts. Section 2's Age medians move by -1,800 (set D 16,642 and 16,025, fresh 15,451 and 17,496). Withdrawn the same day at the user's request (back to the champion's config, 1,800); section 2 keeps the medians with the wait. |

## 8. Decision log

The state of the game as of v3.3.0 (each line an adopted decision; the reasons are in the archive rows):

- Gathering: Q1's provisions-aware food trigger and tile and well-trip reservations kept (E122-E125); the stock
  and water rules held unchanged by the user.
- Explorers' Guild on for every new game (game 3.2.0, E142): dispatch v3 (E133), surface boons (E137), seals and
  charts (E141); ruins scouting and the post-levy hold removed.
- Granaries and wells searched out to 25 cells (E144, E151); seasonal weather (E146); walkers stay in their
  travel window (E147); `held` Underrealm crews (E148).
- Not adopted: parallel upgrades (E119), guard escorts (E120), climate-neutral births (E145), upgrade-first
  houses with apartment households (E152, switches off).
- Specification v2: no upper bound on the population, a machine-cost alarm instead (2026-12-04).
- AI: champion `early_credit/control` (E157); the gate judges avoidable deaths per 100 dwarf-years (E156-E157).
- Interface (presentation only, fingerprint identical): English and Italian (`display.language`), the lens
  (`x`, details on `d`), the guild panel's mission cards, day and night, weather and water motion.

| Date | Step | Decision |
|---|---|---|
| 2026-12-05 | - | `EVIDENCE.md` slimmed and renamed `DEVELOPMENT.md` (user): specification, current state, protocol, open steps and tuning kept; E122-E157 and the full decision log archived at `e7c6c35`. The map export draws the map alone after seeded play, at any resolution or paper size (`npm run map:*`); presentation only. |
| 2026-12-05 | E158 | The E152 famines come from water trips, not from builders held by upgrades: raised houses anchor too many carriers on the same wells. The carrier-position anchor (`resources.gatherAnchor`, off) removes them in the reduced test, but takes the houses' idle gain with it and shortens the standard Age; complete set pending the user's decision. |
| 2026-12-05 | E159 | Specification v3 (user): an Age has no set length, an earlier Age end is a merit; the 18,000-22,000 band and the hard Age ratio are gone from the judge and the adoption rules. The carrier-position anchor alone is not adopted (surface raids up a little beyond one SE, idle up 4-5 points); it stays off. |
| 2026-12-05 | E160 | No fixed wait after the last artifact (`endgame.minTicksAfterArtifacts` 0): the same game, each Age 1,800 ticks shorter; adopted at the user's request (no constraint on Age length). Champion scores and the scorecard cache follow the new config. |
| 2026-12-05 | E160 | Withdrawn at the user's request: back to the champion's training and game config (`endgame.minTicksAfterArtifacts` 1,800); the reward still pays a later Age end (open step 10). |
