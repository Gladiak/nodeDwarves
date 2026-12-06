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
11. Seven Kingdoms foreign reward (E172, E173): the learned councils trade twice as much as the rules but sign no
    pacts and lose holds the rules keep, short of the +2-point gate. Reward v3 (E174, rules fixed before the run):
    + 0.15 x aid delivered to a hold short of the good (lots over 24, at most 1) to the donor, + 0.1 to each member
    of a pact that ran to its end, - 0.1 to the donor of a request that lapsed after it could answer; everything
    else as v2. Two arms at the E173 budget (20 iterations x 10 episodes x 8,000 ticks, training seeds 1-3, two
    server processes each): IPPO with the league (paired with E173's league runs, so the reward is the only
    change) and MAPPO with the league. Reduced look of each final policy against the rules on the E172 worlds;
    promising: +2 points with the lower bound above 0, no world with a new extinction, avoidable deaths within
    the gate's +0.05. Only a promising candidate goes to the full gate (48 fixed and 48 fresh worlds at 20,000
    ticks); pacts kept, aid answered and requests lapsed are reported.
12. Seven Kingdoms M8 (blueprint 10): migrations, new Ages and coevolution, each its own release, after the
    baseline release of the Seven Kingdoms (M4-M7).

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
| Seven Kingdoms executor | `kingdoms.executor` | `workers` (E170), `auto` threads (one per hold, cores minus one), checkpoint every 1,000 ticks, 60 s timeout, 2 recoveries |
| Seven Kingdoms diplomacy | `kingdoms.atlas.diplomacy`, `kingdoms.atlas.scenarios` | on (E171); trust start 5,000 of 10,000, pact from 5,500 after 2 deliveries for 2,000 ticks, aid under 150 ticks of a vital good (12 lots, 48 a window), contests 600 ticks then a 1,000-tick truce, a quarter of turned-back cargo lost |
| Foreign council | `kingdoms.foreign` | `policy` "rules" (E172, E173); reward v2 weights 0.35/0.25/0.15/0.15/0.1 (autonomy from food output), costs 0.05/0.1/0.2/1; training IPPO (MAPPO and the league from iteration 10 available, E173), 20 iterations x 10 episodes x 8,000 ticks, two holds then seven from iteration 5, gamma 0.99501; gate +2 points of gate metric v2 (alive with 3 months of food and water in store) on 48 fixed and 48 fresh worlds at 20,000 ticks |

The reward, recipe, evaluation and training-loop knobs are described in `TRAINING.md`.

## 7. Evidence rows (from E158)

| Id | Date | Finding | Data | Decision |
|---|---|---|---|---|
| E158 | 2026-12-05 | Why hard colonies with raised houses starved (E152). Traces of 2800027 and 2900041, base (E151) against upgrade-first houses with apartment households: both famines fall inside the first Age (ticks 19,000-23,400 and 26,700), and the long Age follows the collapse; no upgrade job or build site was open during either crisis, so builders were not held by upgrades. Water was the cause: with the houses a water carrier brought about half as much (0.010-0.022 a tick against 0.033-0.045), so 350-465 of about 540 dwarves carried water with stores at zero, while the base fed 800-970 with 300-400 carriers. A carrier picks the nearest source to its home (`createGatherJob`); with 60-88 dwarves in one raised house the wells by the house (2.4 cells away) fill with claims, and carriers walk 29-31 cells a trip to wells (base 11) and up to 45 to river tiles, while the wells stay nearly full (23 of 32 on average). The E152 idle gain is largely this walking (population at ticks 10,000-20,000 -23 to -44 a tier). Candidate `resources.gatherAnchor` "position" (nearest source from where the carrier stands; default "home", fingerprint IDENTICAL). Traces: 2800027 with the houses no famine, 1,092 dwarves at year 29 (base 960); 2900041 no famine, Age ended about year 24 (base 30). Reduced test (27 games: the E152 reduced seeds plus 2800027, 2800028, 2900041, against the fwide rows): anchor alone, set D / fresh: no starvation, extinction or 20% drop, Ages ended 14 -> 14 and 12 -> 13, avoidable rate -0.029 (SE 0.024) and -0.050 (SE 0.052), deep raids -0.6 and -3.8, surface raids +2.0 (SE 2.0) and 0.0, population +13 and +70 (within one SE), idle +0.056 (z +5.0) and +0.075 (z +3.0); standard median Age end 18,169 -> 16,431 and 17,115 -> 18,083. Anchor with the houses: no starvation, extinction or drop, Ages ended 14 -> 14 and 12 -> 13, rate +0.000 (SE 0.026) and -0.051 (SE 0.050), avoidable +1.8 and -5.5 (z -1.75), surface raids +4.9 (z +1.81; hard +8.3, z +1.83) and -1.8, population +60 and +65, idle +0.012 (SE 0.013) and +0.049 (SE 0.029); standard median Age end 16,890 and 16,053. | `experiments/runs/2026-12-05_house_idle/`: `house_trace.js`, `water.js`, `cmp.js` (`{base,apt,pos,aptpos}_<seed>.json`), `trip_trace.js`, `trips.js` (`trip_{base,apt}_<seed>.json`), `reduced.sh`, `{pos,aptpos}_{setd,fresh}_age.json`, `compare_{pos,aptpos}_{setd,fresh}.txt`; controls `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`; contract `gather anchor` in `scripts/test_core_simulation_contracts.js`. | Both arms pass the reduced rules (no famine in the crisis games, no rate rise). With efficient trips the houses no longer cut idle, and both arms shorten the standard Age below 18,000 on set D, which the complete set's S1 rule would fail. `gatherAnchor` stays "home" until the user decides on the complete set. |
| E159 | 2026-12-05 | Complete set of the carrier-position anchor alone (`resources.gatherAnchor` "position") against the E151 fwide rows, 96 games from a frozen copy, judged by specification v3. Set D / fresh: no starvation, extinction or 20% drop; Ages ended 48 -> 48 and 47 -> 48; avoidable rate -0.013 (SE 0.012) and -0.022 (SE 0.022), lower in every tier; deep raids -0.25 (SE 0.93) and -1.15 (SE 1.07); surface raids +0.83 (SE 0.78, z +1.07; hard +1.6, SE 1.5) and +0.08 (SE 0.52; standard +0.38, SE 0.24, z +1.57); population +7 and +32 (within one SE); idle +0.040 (z +7.8) and +0.054 (z +7.2); Age end, paired, +23 ticks (SE 561) and +581 (SE 773), standard -665 (SE 648) and +478 (SE 475): no change beyond one SE either way. Spec judge: set D 16/18 (variation now passes), total gap 1.148 -> 1.365; fresh 15/18, gap 1.168 -> 1.469 (idle). | `experiments/runs/2026-12-05_house_idle/full_pos.sh`, `fpos_{setd,fresh}_age.json`, `fpos_*_spec.{txt,json}`, `compare_fpos_{setd,fresh}.txt`; controls `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`. | Not adopted under the standing rule: surface-raid deaths rise beyond one SE on set D and in the fresh standard tier (small, z 1.1-1.6), and idle rises by 4-5 points. The anchor stays "home"; it remains the piece that removes the E152 famines if the houses are retried. |
| E160 | 2026-12-05 | The fixed wait after the last artifact (`endgame.minTicksAfterArtifacts` 1,800 ticks) at 0, reduced test on the 27 E158 games against the fwide rows, rules fixed before the run: every game is the same as its fwide row at every whole season up to the old Age end minus 1,800 ticks (population, busy, avoidable deaths, births, depth), each of the 26 ended Ages ends exactly 1,800 ticks sooner (set D 14/14, fresh 12/12), and 2900032 ends in neither arm, so no Age is lost. | `experiments/runs/2026-12-05_house_idle/reduced_wait.sh`, `wait_check.js`, `nowait_{setd,fresh}_age.json`; controls `experiments/runs/2026-12-04_discovery/fwide_{setd,fresh}_age.json`. | Adopted (user, specification v3: no constraint on Age length): `endgame.minTicksAfterArtifacts` 0. The colony plays the same game and its Age ends 1,800 ticks (2.25 years) sooner; the deaths of those ticks leave the per-game counts. Section 2's Age medians move by -1,800 (set D 16,642 and 16,025, fresh 15,451 and 17,496). Withdrawn the same day at the user's request (back to the champion's config, 1,800); section 2 keeps the medians with the wait. |
| E161 | 2026-12-05 | Seven Kingdoms M1 on Node 26.14.0. Classic matches the M0 reference (commit `56c76df`) at all 24 checkpoints through tick 8,000 with the mode disabled and enabled. A Classic CLI run with the pinned champion also matches M0 at tick 100 in both configurations. Duel matched 40 isolated holds at tick 1,000 (ten seeds, Council and policy). Terminal checks at 80×24 cover launch, return, pause, single-step and the Italian Options text. The local view and resize preserve the world state. All 26 scripts in `npm test` passed. | `experiments/runs/2026-12-05_seven_kingdoms_m1_xYP0Ew/m1-summary.json`, with comparison reports and test logs. | Keep `kingdoms.enabled` off by default. The opt-in mode runs two autonomous holds on fixed 120×40 local grids and keeps its session in memory. |
| E162 | 2026-12-05 | River basin prototype on Node 26.14.0. Across 10 seeds the regional river and both local channels are connected, site order preserves terrain, and preview and launch use identical terrain. Ten adjacent pairs match outlet to inlet within one local cell and at the same elevation. Classic matches M0 at all 24 checkpoints through tick 8,000 with the mode disabled or enabled. Duel matches 40 M1 holds at tick 1,000 and its regional and local views at 80×24 and 120×40. All 26 scripts in `npm test` passed. | `experiments/runs/2026-12-05_seven_kingdoms_basin_JMvvrY/basin-summary.json`, with test logs and an Italian 80×24 terminal capture. | Keep the cursor-selected Basin as a separate prototype under the Seven Kingdoms flag. |
| E163 | 2026-12-05 | Basin picker usability fix. The terminal checks at 190×60 and 80×24 show the atlas and both previews filling the available map area. The arrow keys reach eligible banks and the suggested second site can be confirmed immediately. The full contract check passed at ten seeds and all 26 scripts in `npm test` passed. | `experiments/runs/2026-12-05_seven_kingdoms_picker_I2y8vf/logs/` and `picker-190x60.txt`. | Use the available terminal area and filter the marked banks at each selection. |
| E164 | 2026-12-05 | Seven Kingdoms World map preset. The 512×192 relief atlas supplies the exact local terrain and elevation in both selected windows. Ten seeded worlds reproduce the geography and both holds advance to tick 100. Tests at 190×60 and 260×78 cover the full-width camera, immediate zoom, hold switching, and the absence of partial ANSI resets at the edge of a hold. Classic matches all 24 M0 checkpoints with the flag enabled or disabled, and Duel matches 40 isolated holds at tick 1,000. All 26 scripts in `npm test` passed. | `experiments/runs/2026-12-05_seven_kingdoms_atlas_2GR0B5/atlas-summary.json`, with terminal capture and comparison logs. | Offer World map as the first Seven Kingdoms choice. The two holds keep fixed local simulation grids inside the atlas. |
| E165 | 2026-12-05 | Seven Kingdoms M2 on Node 26.14.0. Atlas barters food, water, wood and stone along a deterministic weighted surface route. The reference offer at tick 100 debits both holds at 200, stays in transit at 219 and credits both at 220. All 1,000 generated batches replayed identically with no accounting error; tests cover shortage, shared capacity, expiry, blocked returns and extinction. Six 8,000-tick Atlas runs (three seeds, Council and policy) delivered 30 barters: 94 food, 124 water, 32 wood and 69 stone. Classic matches 24 M0 checkpoints per flag state. Duel matches 40 M1 hold states and 40 views at tick 1,000. All 27 scripts in `npm test` passed. | `experiments/runs/2026-12-05_seven_kingdoms_m2_VyLBUL/m2-summary.json`, with seeded runs, terminal capture and comparison logs. | Enable barter for the World map preset under `kingdoms.atlas.trade`. Offer rounds run every 100 ticks, arrival checks every 10 ticks, and caravan volume and safety reserves are configuration-driven. Keep the two domestic controllers on the existing policy and observation contracts. |
| E166 | 2026-12-05 | Seven Kingdoms M3 on Node 26.14.0: the World map founds seven holds (`kingdoms.atlas.holds`), sites marked by the player or suggested (mirror of the first, then the valid site farthest from every marked one, `A` places the rest), joined by a route graph (minimum spanning tree plus 3 cheapest alternatives, at most 4 routes a hold); barter runs over shortest open multi-route paths with capacity on every route, one offer per pair and direction and a rotating half of the holds proposing each round; the `regional_crisis` scenario closes every route of the most connected hold from tick 2,000 to 4,000; World map worlds are saved (`saves/kingdoms/`, tick 0, `S`, every 600 world ticks with 30 s between autosaves, on leaving; two generations). Generation: 20 seeds give seven separate land windows and a connected 9-route network. Two holds: the six M2 reference runs at 8,000 ticks give the same trades, goods and populations. Long check (10 seeds, auto sites, 8,000 ticks, books audited at every barrier, final save reloaded): balanced and crisis with the council, balanced with the champion, 30 worlds, no exception, no accounting problem in 24,000 audited barriers, digest kept by every reload, largest save 35.7 MiB. Balanced council: mean world population 1,533, 38 barters a world (lots delivered in all: food 1,469, water 1,555, wood 425, stone 348), nothing lost; champion: 1,351 and 41.9; crisis: 1,525 and 32.8, 8 lots returned; crisis minus balanced, paired: barters -5.2 (SE 2.6), population -7.9 (SE 12.3). Three holds in two council worlds die out by 8,000; with trade off (6 control runs) the same holds die out, and on seed 47515 trade keeps alive two holds that die without it. Resume at 137, 439 and 441 (first delivery at 440) matches the continuous run at 470; a save at 300 resumed in another process matches a continuous run at 400 (crisis). A damaged primary opens the whole backup generation, both damaged give an error, tampered or oversized saves are refused. Menu to world to save to menu to Continue runs with no leftover listener in the contracts and in the real app (PTY, 80x24, exit 0). Classic matches all 24 M0 checkpoints with the flag on and off; Duel matches 40 isolated holds at tick 1,000 (ten seeds, council and policy). All 28 scripts in `npm test` passed. | `experiments/runs/2026-12-05_seven_kingdoms_m3/`: `m3-validation.json` (from `val-*.json`, `summarize.js`), `notrade-*.json`, `classic-m{2,3}-{on,off}.json` with `compare_classic.js`, `check_world_terminal.py`, frozen `source-m2`, `source-m3`, `logs/` (npm test, Duel `--full`, world `--full`, terminal). | Adopt the seven-hold World map, the route network and its rules-based barter, the two World map scenarios and World map saves behind `kingdoms.enabled`; Duel and River basin stay in memory. The site suggestion maximizes spacing, not habitability: some suggested corner sites cannot sustain a hold. |
| E167 | 2026-12-05 | Seven Kingdoms M4 on Node 26.14.0, Apple M4 Pro (8+4 cores, 24 GiB, AC power); the 10-core M4 was not available. A world now runs on an executor (`kingdoms.executor`): the serial oracle (the M3 loop, unchanged) or a persistent `worker_threads` pool that owns each hold for the whole game, advances blocks ending on regional barriers and returns hold summaries; the market reads and writes holds through one view (`hold.js`), and stock changes reach a worker as ordered operations checked against the value they replace. Serial oracle: the refactored market gives the M3 digests at 8,000 ticks (balanced and crisis, seeds 15839 and 31677, council); with the champion the only difference was the policy file's absolute path, now left out of the digest (schema 2), after which the M3 and M4 trees agree. Executor contracts: the pool gives the serial digest at every barrier to tick 300 with 1, 2, 4 and 7 workers across offers, departures and deliveries, with blocks of 7 ticks and with a world moved between executors; answers collected in reverse or shuffled order, delayed, duplicated or of an older epoch change nothing; a worker that throws, exits or hangs during an advance or halfway through applying a barrier's stock changes stops the world, which is rebuilt from its checkpoint and reaches the same digest. Long parity: 5 worlds to 20,000 ticks (balanced 15839, 31677, 47515 on 7 workers, crisis 23758 on 4, champion seed 1 on 2), digest equal to a serial twin at 100 of 100 samples, books clean at every barrier, worlds of 4,291 to 7,911 dwarves, saves 43 to 71 MiB. Headless (median of 5 rotated repetitions, 1,000 ticks after a 100-tick warm-up, two seeds): standard worlds (1,256 to 1,285 dwarves) run 60 to 61 world ticks/s serial and 179 to 194 on 7 workers (x3.0 to x3.2; 4 workers x2.3); late worlds (tick 8,000, 1,530 to 1,694 dwarves) 47 to 50 serial and 143 to 146 on 7 workers (x2.9 to x3.1); foundation worlds of 7 holds 443 to 446 serial and 1,001 to 1,007 on 7 workers. At 7 workers the slowest hold takes 1.6 to 1.9 times the median hold's time and workers idle 42 to 51% of a block at the barrier. Serial sustains the 0.5x to 5x speed levels, 7 workers also 25x (125 ticks/s); no executor sustains 100x at these sizes. Checkpoint (collect and encode) at 1,256 to 1,694 dwarves: serial 82 to 88 ms, 26 to 28 MiB; pooled 181 to 275 ms, because the holds come back from the workers to be saved. Peak RSS in fresh processes: standard headless 837 MiB serial, 1,479 MiB on 7 workers; terminal 510 and 1,258 MiB. Terminal loop at 1x (fake 120x40 terminal, saving on, a key every 2 s, 600 s from the standard snapshot of seed 15839, 1,110 dwarves growing to 2,158): serial 4.97 world ticks/s, frame interval p95 215 ms (max 361 ms, autosaves included), key-to-frame p95 24 ms, 4 autosaves, exit save 158 ms; 7 workers 4.95 ticks/s, frame p95 215 ms (max 491 ms), key-to-frame p95 53 ms, exit save 281 ms. The loop now starts each frame one delay after the previous one began (before, seven holds would have dropped 1x below 4.75 ticks/s) and shows the measured ticks/s beside the speed. Classic matches all 24 M0 checkpoints with the flag on and off; Duel `--full` matches 40 isolated holds at tick 1,000. All 29 scripts in `npm test` passed. | `experiments/runs/2026-12-05_seven_kingdoms_m4/`: `oracle-council.json`, `oracle-policy.json` (against the M3 `val-*.json`), `parity-20k-{balanced,crisis,policy}.json`, `bench-m4.json` (headless and terminal), `rss-{tui,headless}-{serial,7}.json` (fresh processes), `classic-m4-{on,off}.json` with `compare_classic.js`, frozen `source-m4`, `source-m4-off`, `logs/` (npm test, Duel `--full`). | Adopt the executor layer, the worker pool as an option (`kingdoms.executor.mode` `workers`, `--executor workers` in the headless, validation and benchmark scripts) and `npm run kingdoms:bench`. Keep serial as the default: it passes every Standard gate on this machine, while the pool, three times faster headless and at 25x, breaks the 150 ms capture-pause gate (181 to 275 ms) and roughly doubles memory. Making pooled saves cheap (workers' payloads written without a round trip through the main thread) is the condition for changing the default. |
| E168 | 2026-12-06 | Seven Kingdoms presentation, no simulation change: the K screen now follows the colony menu (Play: Continue world, New world; the next world's seed, scenario and government changed in place with ←→; World archive; Duel), its cards show the world map with each hold's suggested or saved site, surveyed in the preview worker (about 0.7 s a world) whose atlas the site picker then reuses; the site picker draws the atlas in a frame with the lit footprint under a pulsing cursor, founded holds in seven theme colours with outlines and badges, the planned routes and a side panel (ground shares against a hold's needs, verdict, nearest hold, legend, holds list); the World map and Duel views are drawn like the Classic map (frame, the hold's dashboard top right, keys in the bottom border, the village kept clear of the dashboard, the Classic legend on `l` with the view's own keys); the World map overview boxes every hold in its colour with its badge and name (`o` toggles); the legend's MAP section now lists the weather particles (rain, storm, drought heat `^`, snow) in the Classic game too; the River basin preset is removed with its config (`kingdoms.basin`), code and contracts. Checked on terminal captures at 80×24, 120×40 and 200×55 in Italian; the Seven Kingdoms contracts (menu, picker, framed views at three sizes, surroundings, flow) and all 29 scripts in `npm test` passed. | Terminal captures in the session scratchpad; `scripts/test_kingdoms_contracts.js`, `scripts/test_kingdoms_world.js`. | Adopt the new menu, picker and framed views; drop the River basin prototype. |
| E169 | 2026-12-06 | Seven Kingdoms market and world report redrawn, no simulation change: both open over the dimmed World map in the start menu's panel look inside the Classic map frame, keys in its bottom border. Market (`m`): four tabs (←→, ↑↓ scroll): Caravans (tiles: trades, caravans en route, open routes, offers waiting; each caravan on a trip bar between the two holds' badges, red when it turned back; offers with a time-left bar and why they still stand, read from the current stores with the market's own `stockView`: an offer whose two holds are no longer short says it waits for a need or expires), Routes (status mark, holds, length, travel time, load bar, blockade end), Goods (lots delivered per good and their flow, each hold's barter as bars), Chronicle (newest first, icons, hold badges). World report (`r`): world totals, the scenario's blockades on a timeline, one card per hold (dwarves, a status mark from the months of food and water with the Colony Report's thresholds or a shrinking trend, the trend sparkline from samples the terminal loop keeps every `display.kingdoms_report.history_every_ticks` (200) world ticks, 24 kept, never saved; the four stores as bars against the stock target, ▓ amber below the market's reserve or with food or water short, ▓ red when nearly out; months of food (provisions included, a new `foodStore` fact in the hold summary, read by nothing else) and water; barter offered and accepted; main partner in the recent chronicle); the arrows pick a card (↑↓ by a row), Enter visits that hold. Checked on captures at 80×24, 120×40 and 190×55 in Italian and English, 66 panel views with no raw key and exact size; the Seven Kingdoms, i18n, legend and report contracts passed. | Terminal captures in the session scratchpad; `scripts/test_kingdoms_world.js`, `scripts/test_kingdoms_trade.js`, `scripts/test_kingdoms_contracts.js`. | Adopt the new market and world report. |
| E170 | 2026-12-06 | Seven Kingdoms M4 closed: pooled saves no longer pass through the main thread. A world save is schema 2 (a checksummed envelope with spec, atlas digest and each block's length and SHA-256, then one base64 line per block: market, the shared domestic policy once, one per colony; schema 1 still loads); on a pooled world each worker serializes and hashes its colonies' blocks in parallel and transfers them without a copy, and the checkpoint is that same set of blocks; the game pauses only for the capture and the file is written in the background (writes queued, leaving waits for them); the hold in view is drawn by its worker, which returns only the terminal rows. Same machine as E167 (Apple M4 Pro, 8+4 cores, 24 GiB, AC power, Node 26.14.0), `npm run kingdoms:bench` (median of 5 rotated repetitions, 1,000 ticks after 100 of warm-up, seeds 15839 and 31677, council), digest equal on every executor: standard worlds (1,256 to 1,285 dwarves) 59 world ticks/s serial and 182 to 197 on 7 workers (x3.1 to x3.3), late worlds (tick 8,000, 1,530 to 1,694 dwarves) 45 to 46 serial and 135 to 147 on 7 workers (x2.9 to x3.3); foundation worlds of 7 holds 359 to 373 serial and 872 to 910 on 7 workers (E167: 443 to 446 and 1,001 to 1,007; the hold summaries now carry the vital signs and diplomacy adds a round's upkeep, which costs little in big worlds and about a sixth in founding ones). Capture pause (median of 5): serial 62 to 67 ms, 7 workers 13 to 19 ms (E167 pooled: 181 to 275 ms); 40 captures per snapshot and executor, 20 ticks apart: p95 68 ms serial and 20 ms on 7 workers on the standard snapshot (max 72 and 23 ms), 81 and 24 ms on the late one (max 86 and 28 ms). Checkpoint 26 to 30 MiB. Peak RSS in fresh processes (standard snapshot of seed 15839, 1,160 dwarves): headless 1,163 MiB serial and 1,525 MiB on 7 workers; terminal 120 s 800 and 1,260 MiB. Terminal loop at 1x for 600 s (fake 120x40 terminal, saving on, a key every 2 s, 1,267 dwarves growing to 2,331): serial 4.95 world ticks/s, frame interval p95 229 ms (max 295 ms), key-to-frame p95 34 ms, 4 autosaves, exit save 153 ms, RSS 1,462 MiB; 7 workers 4.95 ticks/s, p95 232 ms (max 303 ms), key-to-frame p95 30 ms, exit save 86 ms, RSS 1,704 MiB. Serial memory is higher than in E167 (837 and 510 MiB fresh). The executor contracts now also replay the M5 diplomacy on 2 and 7 workers (aid caravans across threads, digest equal to the serial oracle at every barrier); the trading fixture keeps the M3 barter it was written for. | `experiments/runs/2026-12-05_seven_kingdoms_m4/`: `bench-blocks.json` (headless), `rss2-{headless,tui}-{serial,7}.json` (fresh processes), `bench-tui2.json` (600 s terminal), `capture-p95.json` with `capture_p95.js`, `logs/`. | Adopt the pool as the default (`kingdoms.executor.mode` `workers`, `workers` `auto`: one thread per hold up to the cores minus one): it gives the serial world tick for tick, triples big-world throughput (25x sustained), and now passes every gate of blueprint section 8 on this machine (capture pause, RSS at most 1.7 GiB, terminal 1x); `serial` stays available and remains the test oracle. The 10-core M4 was not available. |
| E171 | 2026-12-06 | Seven Kingdoms M5 (diplomacy, `kingdoms.atlas.diplomacy`) on the serial oracle. Every hold has a foreign council choosing one of eight candidate slots per 100-tick round (noop, two trade proposals, trade acceptance, pact proposal and acceptance, aid request or answer, route contest), chosen by fixed rules and settled by a fixed-order resolver: trust per pair (deliveries +300, expired offers -100, aid +600, a slow drift to the start), pacts from trust 5,500 after two deliveries (2,000 ticks, a 240-lot ceiling, cooldown 1,000; kept +500, broken -2,000), aid to a hold with under 150 ticks of a vital good (at most 12 lots, a cooldown and a 48-lot window, only from a donor above its reserve; a request a pact partner lets lapse breaks the pact), contests of a tense road (600 ticks, a quarter of the cargo turned back is lost, then a 1,000-tick truce); two new scenarios, `border_dispute` (a contest of the busiest road at 3,000) and `famine` (70% of the food of the three westernmost holds lost at 2,500). Fixtures: a pact kept, expired and broken by a lapsed aid request; aid requested and delivered; a contest that seizes cargo, closes the road, ends in a truce and reopens it, then a contest from tension; with diplomacy off the M3 market byte for byte (the 1,000 generated trade batches give the M3 digests). Complete set (rules fixed before the run): the 20 development seeds x {balanced, regional_crisis, border_dispute, famine} to 8,000 ticks, books audited at every barrier and the final save reloaded: 80 worlds, no exception, no accounting problem, every digest kept. Per world: population 1,611 to 1,619, 4 extinct holds in each scenario's 140; trades 21.8 to 23.5, lots delivered (aid included) 369 to 406; pacts in 17 to 19 worlds of 20 (3.5 to 3.9 a world, first after 2,235 to 2,867 ticks), none broken, alliances of three or more holds in 0 to 5 worlds; aid 13.7 to 15.1 caravans (150 to 162 lots) a world; contests only in `border_dispute` (1.45 a world, each ending in a truce, 17 lots seized); 11 to 15 offers or aid answers in each scenario refused at settlement by the reserve check; partner concentration: the busiest pair carries 48 to 50% of a hold's caravans (HHI 0.37 to 0.38, about 4 partners). Controls (same seeds, paired): diplomacy off, balanced: trades -10.9 (SE 2.6) with diplomacy, population +14 (SE 19), extinct holds 4 against 5; crisis: trades -8.2 (SE 3.0), population +20 (SE 12), extinct holds 4 against 7; famine without aid (`aidStoreTicks` 0): extinct holds 9 against 4 with aid (paired -0.25 a world, SE 0.14), population +7 (SE 14). | `experiments/runs/2026-12-06_seven_kingdoms_m5/`: `m5-validation.json` (from `m5-g{1..4}.json`, `m3-{a,b}.json`, `noaid-{a,b}.json` with `summarize.js`, `full.sh`), the reduced look `reduced-{m5,m3,noaid}.json`, `config-{nodiplomacy,noaid}.json`, `logs/`; fixtures in `scripts/test_kingdoms_diplomacy.js`. | Adopt the M5 diplomacy for the World map (on by default) with the two new scenarios: no accounting problem, reserves always enforced, pacts appear in nearly every world without one partner taking all the trade, and aid halves the holds lost to a famine. One action per hold per round costs about a third of the trades (lots delivered rise with aid); populations are unchanged within one SE. |
| E172 | 2026-12-06 | Seven Kingdoms M6, the learned foreign council. Stack: observation v1 (64 values in [0, 1]: 16 of the hold, six neighbours by travel time with 8 fields each; pinned ABI hash `84758b91ab9d`), the eight candidate slots and their mask shared by the game and the trainer, the `nodedwarves-foreign-policy` JSON (64 -> 64 -> 32 -> 8, tanh; SHA-256 computed by the game; masked argmax, ties to the lower slot), `kingdoms_server.js` (reset, step, snapshot, restore; rounds held open for the agents), IPPO with shared parameters in `python/kingdoms/` (per-episode generators seeded by run, iteration and episode), `npm run kingdoms:train` and `kingdoms:eval` (paired worlds, sites in order and mirrored, seeded bootstrap), worlds saved with a policy reloading it by hash. Contracts: JavaScript and Python logits on 144 frames within 4.2e-7 with the same choices; two tiny trainings with 1 and 2 workers give identical weights, and so does a resumed run; a round closed outside the market equals the inline rules. Gate metric fixed before any comparison (v1 to v2): v1 (alive, a month of food, water output at least the need) scores 0.25 on a balanced 8,000-tick world because the ledger books beer apart from water (`honestDrink`, E71), so healthy holds with 2.5 to 2.9 months of water and nobody thirsty make 0.52 to 0.86 of the thirst need in water; one month of food and of water in store is the same as being alive (1.000 balanced, 0.852 against 0.875 alive in famine); three months of each (the Colony Report's watch line) gives 0.934 and 0.809, so gate metric v2 uses three months; reward v2 takes autonomy from the food output only for the same reason. Training (reward v2, `kingdoms.foreign.training` as in config: 20 iterations x 10 episodes x 8,000 ticks, two holds to iteration 5 then seven, the four scenarios in turn; training seeds 1, 2, 3; about 84 minutes each with 4 server processes, three at once): over iterations 6-10 to 16-20 the policies learn to trade and sign more (trades a world 12.5-16.1 to 22.2-28.1, pacts 0.6-1.0 to 1.8-2.9), the critic's explained variance reaches 0.44-0.70, KL stays under 0.004 and the training worlds' gate flat (0.88-0.92). Reduced look against the rules (12 fixed worlds at 8,000 ticks, each twice with the sites mirrored, rules fixed before the run): gate 0.895, 0.899 and 0.919 against 0.906 (-1.09, -0.64 and +1.36 points, 95% intervals -3.68..1.45, -2.72..1.62, -0.04..3.30); worlds with a new extinction 3, 4 and 1; avoidable deaths +0.085, +0.079, +0.045 per 100 dwarf-years; the policies barter twice as much as the rules (41-46 trades a world against 22) with 3 to 4 times the intents refused at settlement, and send fewer aid caravans (2.9 to 15.5 against 18.5). | `experiments/runs/2026-12-06_kingdoms_train/`: `ippo_s{1,2,3}/` (`recipe.json`, frozen `config.json`, `train.jsonl`, `policy_*.json`, `checkpoint.pt`), `reduced_ippo_s{1,2,3}.json`, `train_ippo.sh`, `logs/`; gate v1/v2 shares from a balanced (seed 1) and a famine (seed 31677) world sampled every 100 ticks; contracts in `scripts/test_kingdoms_foreign.js`. | Adopt gate metric v2 and reward v2 (`kingdoms.foreign.evaluation.gate`, three months of food and of water). No candidate is promising on the reduced look (no gain of 2 points, new extinctions in every seed), so none goes to the full gate and the rules council stays the foreign default (`kingdoms.foreign.policy` "rules"). What the policies learned (more barter, fewer aid answers) points at the reward: useful trade pays at delivery while unanswered aid costs nothing until a hold dies. |
| E173 | 2026-12-06 | Seven Kingdoms M7, league, MAPPO and the cross-play matrix. Tooling: `kingdoms_server.js` lets the holds that do not learn play the rules, noop or a frozen foreign policy, and with `critic` "global" adds every hold's 16 local values (founding order, seven slots, zeros for dead or absent holds); MAPPO (`kingdoms.foreign.training.algorithm`) trains the same actor with a centralized critic on the observation, that global state and the hold's index; the league (`league`, from `startIteration`) draws per episode the opponents (rules, noop or one of the run's own earlier policies) and the learning holds (`learnerShare`) from the run seed; `kingdoms:eval --matrix` plays every pair of councils on the same worlds with holds of even and odd founding index on the two sides and the roles swapped on the mirrored copy; `foreign_registry.js` and `npm run kingdoms:rollback` archive every promoted policy by hash and roll back to what a promotion replaced (the rules after the first). Contracts: promotion over the rules and over a policy, rollback to each predecessor replaying the same seed to the same world digest, a predecessor missing from the archive refused; tiny trainings of MAPPO with the league with 1 and 2 workers give identical weights. Runs at the IPPO budget of E172 (same recipe, iterations, episodes and training seeds 1-3; two server processes each, six at once, about three hours): MAPPO (critic explained variance 0.65-0.82 at the end against 0.44-0.70 for IPPO) and IPPO with the league from iteration 10 (half the holds learning, so about 3,000 transitions an iteration against 5,300). Reduced look against the rules (the 12 worlds of E172): MAPPO +1.35, -0.97 and +0.89 points (gate 0.919, 0.896, 0.914; intervals -0.04..3.30, -3.11..1.38, +0.04..2.02; new extinctions 1, 4, 1; avoidable deaths +0.048, +0.083, -0.008); league +1.32, +1.18 and +1.35 (intervals -0.04..3.21, -0.13..3.01, -0.04..3.29; new extinctions 1, 0, 1; avoidable deaths +0.033, +0.022, +0.047). Four of the nine policies (IPPO s3, MAPPO s1, league s1 and s3) land on almost the same result (gate 0.919, +1.32 to +1.36): no pacts, aid answered about as often as the rules, twice the barter. Cross-play matrix (12 worlds at 8,000 ticks, rules and the seed-1 policies): in worlds shared with the rules the learned holds score above the rules' holds (IPPO +1.01, -1.01..3.57; MAPPO +1.63, 0.54..3.35; league +1.27, 0.06..3.20) and the rules' holds there do no worse than in rules-only worlds (0.897-0.908 against 0.898), so the gain is not taken from them; self-play: rules 0.898, IPPO 0.879, MAPPO 0.908, league 0.908; MAPPO against league +0.35 (-0.59..1.18). | `experiments/runs/2026-12-06_kingdoms_train/`: `mappo_s{1,2,3}/`, `league_s{1,2,3}/`, `reduced_{mappo,league}_s{1,2,3}.json`, `matrix_s1.json`, `train_m7.sh`, `logs/chain.log`; contracts in `scripts/test_kingdoms_league.js` and `scripts/test_kingdoms_foreign.js --full`. | Keep the tooling (league, MAPPO, matrix, registry and rollback). No policy reaches the +2-point gain on the reduced look and every one but league s2 adds an extinction, so none goes to the full gate (48 fixed and 48 fresh worlds at 20,000 ticks) and nothing is promoted: the rules council stays the foreign default. MAPPO and the league are steadier than plain IPPO (no policy below -1 point among the league seeds, self-play above the rules) and are the recipe to start from (together they were not measured at this budget); the next measured step is the reward (aid answered and pacts kept), not more of the same training. |
| E175 | 2026-12-06 | Seven Kingdoms hold panels, no simulation change: inside a hold view `h` opens its Colony Report, `e` its Event Log, `i` its dwarf sheets, `w` its Warrior League and `g` its Explorers' Guild, as in a Classic game (from the overview they open the selected hold). The panel state is app-side (shaped like `state.ui`, never in a colony or a save); keys and panel layouts run where the colony lives (`hold_panels.js`: this thread on the serial oracle, the colony's worker on the pool, a `panelKey` request and the frame request's `panel`), on a view of the colony's state laid out for the view's map size, and the coordinator draws the panel over the view with the Classic frame, its keys and the next hold's in the key bar (the Event Log's Enter left out: there is no lens); the local view's key bar lists h, e and i right after the time keys, then r (now "World report"), m and the rest. An open panel follows Tab to the next hold (the dwarf sheets start from its first dwarf); Esc closes it (a guild profile first), the market, world report and legend replace it; arrows a panel has no use for stay with the view. The Colony Report's trend samples are kept beside each colony's state while it is drawn. The Classic panel state helpers moved from `app.js` to `src/runtime/panel_state.js` unchanged. Checks: the five panels at 80x24, 120x40 and 180x56 in English and Italian (exact size, inside the map frame, title, closing key, Esc, Backspace, next hold), the world digest and every colony's random draws unchanged and no `Math.random`; on 3 workers the same panel state after every key and the same panel layout and drawn view as the serial colony; the live loop in Italian (report from the overview, carried by Tab, closed by Esc, Event Log replaced by the world report) and real terminal captures at 80x24 and 120x40 (`node app.js`, Italian). | `scripts/test_kingdoms_world.js` (`holdPanelContracts`, `flowContracts`), `scripts/test_kingdoms_executor.js` (`savesAndViews`), `npm test`. | Adopt the hold panels. |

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
| 2026-12-05 | E161 | Seven Kingdoms M1 passed the Classic and isolated-hold equivalence checks. The Duel preset is available behind the experimental flag. |
| 2026-12-05 | E162 | Add the Basin prototype alongside Duel. The basin provides one shared river and two selected founding windows. |
| 2026-12-05 | E163 | Resize the Basin atlas and previews to the terminal and offer only eligible founding sites. |
| 2026-12-05 | E164 | Add World map site selection and a native-detail camera that opens over the first founded hold. |
| 2026-12-05 | E165 | Add automatic World map barter, a visible terrain route and a market panel. An interruption seen at a regional barrier cancels both deliveries. At the scheduled arrival, the coordinator returns the cargo to surviving senders and accounts for any loss. |
| 2026-12-05 | E166 | Seven Kingdoms M3: seven holds on the World map with player or suggested sites, a 9-route network with multi-route barter, balanced and regional-crisis scenarios, a world report and World map saves with backup recovery; Classic and Duel unchanged. |
| 2026-12-05 | E167 | Seven Kingdoms M4: serial and worker executors with identical worlds, recovery from checkpoints after worker faults, `kingdoms:bench` and the terminal loop's fixed frame cadence; serial stays the default because pooled saves break the capture-pause gate. |
| 2026-12-06 | E168 | Seven Kingdoms in the colony menu's style, a graphic site picker, views framed like the Classic map with the legend, and hold boxes on the World map; the legend lists the weather particles; the River basin prototype is removed. |
| 2026-12-06 | E169 | The World map market and world report become graphic panels: caravans on trip bars, offers with their reason, routes with load bars, goods and chronicle tabs; a card per hold with store bars against target, months of food and water, trend and main partner, blockades on a timeline. |
| 2026-12-06 | E170 | Seven Kingdoms M4 closed: schema 2 world saves (one block per colony, the shared policy once), blocks serialized and hashed by the workers, background writes and worker-drawn frames; the worker pool becomes the default executor (`kingdoms.executor.mode` `workers`), serial stays the oracle. |
| 2026-12-06 | E171 | Seven Kingdoms M5: trust, pacts, alliances, aid caravans and contested roads chosen by a rules-based foreign council per hold (eight candidate slots a round, a fixed-order resolver), the `border_dispute` and `famine` scenarios, and the market's Diplomacy tab; on by default for the World map. |
| 2026-12-06 | E172 | Seven Kingdoms M6: training server, observation v1, shared-parameter IPPO, foreign policy format, evaluation and promotion gate; gate metric v2 and reward v2 (three months of food and water in store; autonomy from food output, since water output leaves beer out). Three IPPO seeds fail the reduced look (no 2-point gain, new extinctions): nothing promoted, the rules council stays. |
| 2026-12-06 | E173 | Seven Kingdoms M7: league opponents and learner roles drawn from the run seed, MAPPO with a centralized critic, cross-play matrix, promotion registry and rollback. MAPPO and IPPO with the league at the plain IPPO budget reach +0.9 to +1.4 points on the reduced look, short of +2: nothing promoted, the rules council stays; MAPPO and the league are the recipe for the next reward step. |
| 2026-12-06 | E175 | A hold's own Colony Report, Event Log, dwarf sheets, Warrior League and Explorers' Guild open inside the Seven Kingdoms views (h, e, i, w, g), computed where the colony lives and carried by Tab from hold to hold. |
