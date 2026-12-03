# NodeDwarves Strategy: State of the Art, Evidence and Plan

The single source of truth for simulation quality, training quality, measurements and the step plan.
Every change to difficulty, reward, action/observation design or the training recipe is measured
with the protocol in section 6 and recorded here (section 8). `README.md` describes the product;
`AGENTS.md` holds contributor rules. No other Markdown is kept in the repository.

Status date: 2026-11-26.

---

## 1. Goal: what "a real quality jump" means

Two axes, both measurable:

1. **Simulation quality.** Every game is its own story: it can be lost, it rewards foresight, its
   dangers are readable before they strike, and progress (Underrealm depth, landmarks, prestige) is
   earned. Concretely: a wide, stable spread between bad, default, good and trained play, no
   unavoidable collapses, and no hidden mechanics that make decisions irrelevant.
2. **Training quality.** Each training run produces a policy that is measurably better than the
   strongest hand-written strategy, and chained runs keep improving instead of flattening after the
   first one.

North-star scorecard (8,000-tick eval plan, section 6): final population and avoidable deaths for
`neglect` < `default` < `steward` (S2) < trained policy, with the trained-minus-steward gap
growing run after run. Companion metric, the **AI control share**: per scenario, the spread of final
population between the best and the worst player on the same seeds (trained or steward vs neglect),
relative to default. It measures how much of the outcome decisions control and must grow with S2-S4.

---

## 2. State of the art

### 2.1 Simulation

- Economy (since 2026-11-24, E18): fractional gather yields (food/water base 1.0 per trip, seasons,
  weather and bonuses scale every trip); lean winter (yield x0.45, node regen x0.25, births x0.5,
  needs x1.12); water is the everyday drink and beer a luxury (0.5 beer per 0.1 food, relief 0.25 vs
  water 0.35-0.4, breweries stop at 1.5x the drinking reserve); idle dwarves are split across
  shortages in proportion to weight x severity (a weight of 0 ignores a resource); births need
  2 food and 2 water in store per dwarf for full chances.
- The game can be lost. Ignoring resources ends in extinction in 11 of 24 games; the no-AI game
  survives all 24 but shrinks after its peak.
- Standard `npm start` game (4 seeds x 8,000 ticks, no AI): population 111 (65-158), deaths 43,
  idle adults 5%, beer average 3. Before the tightening: population 679, idle 22%, beer 13,272.
- Known weaknesses (section 4): synchronized founders cause a demographic cliff after
  ~4,500 ticks; progress collapsed with population (Underrealm depth 2.5 -> 0.5, completed landmarks
  -80% in the standard game); deep raids are the largest avoidable killer and have little counterplay.

### 2.2 AI interface

- 29 continuous action heads in [0, 2]: 4 job weights (food, water, wood, stone), festival intent,
  3 trade, 6 building, 1 contracts, 2 ruins, 5 Underrealm, 2 external camps, 5 warriors (social heads
  disabled). Governor intents are thresholds on value/2 (usually >= 0.5); a missing action means
  intent 1, so the default posture is "everything on".
- Observation: 81 named features in an 87-value factored vector (`src/ai/observation_layout.js`),
  including clan shares, social and warrior signals, the age structure, births last year, growth
  budget, food/water autonomy (S4e) and population against the cycle peak (`populationToPeak`, T5);
  the simulation tracks that peak in `state.populationPeak` (bookkeeping only, games unchanged).
- Decisions every 2 ticks in training and promotion (5 in the interactive game).

### 2.3 Training

- PPO, 2x128 MLP, JSON weights for JS inference (`src/ai/policy.js`).
- Reward (`src/ai/outcome_reward.js`, weights in `ai.reward`): population per 100 dwarves every step,
  -10 per avoidable death (starvation, raids, deep raids, ruins, hunts, Warrior League, disease; not old
  age; -2 until E73, so a birth no longer offsets a death),
  -1 x share of dwarves with hunger or thirst >= 0.6, +0.3 x food/water reserve per dwarf (2 units =
  full), +20 per Underrealm depth, +5 per landmark stage, +0.2 per prestige point, -1 per 100 dwarves
  below the population peak of the current cycle every step (drawdown), -2,000 on extinction (T5, E46:
  until then -20 and no drawdown, which made the reward the area under the population curve).
- Recipe `v2-base` (`ai.training.recipe`, section 7), run by `scripts/train_recipe.js` and the lean
  deterministic trainer `python/trainer_v2.py`: 9 heads (4 job weights, 5 levers), decisions every
  10 ticks, gamma 0.9995, foundation 1,920 episodes of 8,000 ticks (half from a 2,000-40,000-tick
  snapshot bank), finetune 50 episodes of 8,000 ticks, 7 workers, ~2 h of foundation on an M4 Pro (the
  long horizon of E75-E78; until then gamma 0.999 and 2,800-tick episodes, ~35 min, E42). The old
  stack (`train.py`, wrapper profiles, continuous training, regression harness, v1 heads and the
  per-resource observation layout) was deleted in T4.
- Promotion gate (`scripts/scorecard.js --promote`, settings in `ai.evaluation`, T3, judged on the long
  game since E78): 32 games x 20,000 ticks (standard game plus the hard tier, endgame on), `rpp` score
  (reward per planned tick, so an early extinction scores zero for the ticks it did not live), paired
  delta >= 0.005 with lower confidence bound (z 1) > 0 on the fixed games and again (z 1) on 48 fresh
  candidate-specific games, two independent tests at about the error rate of one z 1.96 test; on the 24
  eval-plan games x 8,000 ticks (fixed and 48 fresh together) no more extinctions or avoidable deaths
  beyond one SE, while slower early growth is allowed (E77). Against a champion the candidate must also
  be no worse than the council at 20k on the fixed games (council floor: `rpp`, second-half population,
  extinctions, avoidable deaths at one SE); while no champion exists, a candidate not worse than the
  council on those four over the fixed and fresh 20k games together, and within the 8k guards, becomes
  the first champion (baseline path). Until E78 the gate horizon was 8k with the 20k games as guards
  (T5, E45, E51, A4, A6). The incumbent is the best v2 policy, or the council while `models/` holds none.
- `models/` was empty from T4 (the v1 policies were trained on the old, easy game and no longer
  load) until T5 promoted the first v2 policy, E48 r3 (2026-11-27), so `npm run ai:play` runs again.

### 2.4 Measurement tooling (`experiments/`, outputs in git-ignored `experiments/runs/`)

| Tool | Purpose | Cost |
|---|---|---|
| `challenge_probe.js` | In-process scorecard: synthetic players (`default`, `const:X`, `random`, `neglect`, `gov:X`) and trained ones (`policy:<file>`, the game's JS inference), stock flows, reserve autonomy, labor mix, deaths, outcome-reward score, progress (max Underrealm depth, landmark stages, prestige); `--set path=value` A/B on the effective config; `--plan eval` or `standard` | 48 games x 8,000 ticks in ~3 min |
| `scripts/scorecard.js` | The single evaluator (T3): a policy at its own cadence and the council on the `ai.evaluation` horizons through `challenge_probe.js`, paired population and `rpp`, results cached per game version in `.cache/scorecard/`; `--gate`/`--promote` | 24 x 8,000 + 32 x 20,000 ticks per new player |
| `replicates.js` | Replicated recipe runs (training, scorecard, lever readout, pooled paired summary), resumable | ~45 min training + ~8 min scorecard per replicate |
| `pairing_probe.py` | Variance of lever-effect estimates from bank snapshots (E40) | ~30 min |
| `sensitivity_screen.js` | One-at-a-time +/-25% screen of `CORE_KEYS` (E28) | ~1-2 h |

`eval_paired.py`, `exp_run.js`, `leverage_probe.py` and `analyze.py` served the v1 stack and were
deleted in T4; earlier evidence rows that cite them stay as recorded.

Bit-identity checks (E17-E19, E43): `challenge_probe.js` reproduced `eval_paired.py` for default,
constant and council players and the cached benchmark rows for the standard game.

---

## 3. Evidence

Paired by seed. "Pop" = final population; "avoidable" = deaths excluding old age.

| ID | Date | Finding | Numbers | Consequence |
|---|---|---|---|---|
| E1 | 11-23 | JS simulation dominates training time | env ~95% of time; bit-identical optimizations 35.8 -> 128.6 ticks/s | Optimize JS, not PPO hardware |
| E2 | 11-23 | Worker scaling saturates at ~7 on M4 Pro | 1: 246, 4: 875, 6: 1,148, 8: 1,230, 10: 1,276 steps/s | 7 workers; 12 gave no speed-up (E16) |
| E3 | 11-23 | Old gate noise | per-episode SD 0.23; +0.06-0.08 needed to promote | Larger, longer evals |
| E5 | 11-23 | 20,000-tick endgame phase: 60% of time, no gain | long horizon -0.040 (z -1.61) | Removed from `m4-pro` |
| E7 | 11-23 | Gains scale with foundation length (old game) | 160/320/640 eps: +0.005/+0.031/+0.059 | Foundation 640 |
| E8-E9 | 11-23 | Lower entropy, more epochs: no gain | z -0.98, z -0.12 | Not adopted |
| E10 | 11-23 | Short-horizon training erodes long-horizon play | -0.024 (z -1.4) at 20k ticks | Horizon mismatch is real |
| E13 | 11-24 | M4 PPO knee at 7 workers | 192 eps: 4w 170 s, 7w 143 s | `m4` profile |
| E14 | 11-24 | Old policy vs no-AI game | 3.6k ticks: tie; 20k: pop 565 vs 450 | Short gate cannot see quality |
| E15 | 11-24 | Trivial policies matched the trained one | const 0 beat it; reward vs pop r = 0.52; weight 0 became 1 | Action space and reward redesign |
| E16 | 11-24 | Per-group leverage | leverage: jobs, ruins, Underrealm, external camps (via deep raids), trade (harmful); none: festival, building, contracts, warriors; 5 intents identical to default at value 2 | Prune and discretize heads (S4) |
| E17 | 11-24 | Old game could not be lost | 0 extinctions, 0 starvation for every player; neglect -5% pop; beer 0.028 vs water 0.0005 per dwarf-tick; idle 21-37% | Tighten economy |
| E18 | 11-24 | Tight economy applied | 12 games: default 70, gov:0 96, random 89, neglect 23 (7 ext.), const 0 1 (11 ext.); yields were rounded to >= 1 unit (bug); stronger raids rejected (tax without counterplay); node regen inert (terrain tiles) | Current game |
| E19 | 11-24 | Outcome reward + 8k `rpp` gate | reward vs pop r = 0.89, 93% pairs ranked like pop; table below | Training learns again |
| E20 | 11-25 | Train/serve skew: the game fed policies different inputs than training | `nodeScarcity` (4 of 79 inputs) was ~0.85-0.98 in training (terrain tiles counted) and always 0 in game inference; first decisions differed across governor thresholds; JS vs Python on 24 games: replicate 2 84.0 vs 71.5 (z ~-2), replicate ranking reversed | Shared `getObservationNodeRatio`; after the fix first decisions match to 1e-7 and JS/Python means agree within one SE (+1.0, -7.3, +1.8) |
| E22 | 11-25 | The emergency reflex is a poverty trap and the only growth brake | eval plan 24 games: emergency off -> default 57 -> 94 (z 5.6), gov:0 96 -> 124; standard game 20k ticks, 8 seeds, emergency at 0.15: default and gov:0 4/8 extinctions (boom to 200-370 dwarves by 6k ticks, empty larder, famine, aging collapse); water x3 boost off rescues neglect (crowds out food) | Keep `emergencyMinRatio` 0.52 until a growth lever exists (S3/S4a) |
| E23 | 11-25 | Steward: a fixed "hold every venture back" posture beats state-aware variants | eval 24 games: 96.4 (gov:0 96.0, default 57.0), avoidable 10.0, 0 extinctions; standard 8 seeds: 8k 201 (gov:0 182, default 116), 20k 128 (default 69, gov:0 73, 2/8 extinctions vs 1 and 2); opening ventures when reserves >= 3 per dwarf: 87.8 eval, 101 at 20k | Steward on by default with all governor groups restrained; the difference with gov:0 is the social group, which gov:0 leaves on defaults |
| E24 | 11-25 | Config read trace: few keys are dead, much content is unreachable | proxy trace over `npm test`, 120 eval games (5 players incl. a trained policy), 20k-tick games, eval server and a mini training: of 4,326 values 3,959 read; dead (no code path): the whole `population.relationships.socialDrama` block (53 values, an old duplicate of `population.socialDrama`), armory `equipment_tier_max` (10), 3 house storage keys, 1 ritual context key, external-camp influence/outline symbols and colors (6); deleted, games bit-identical. Never triggered in 120 games: festivals, alchemy formulas (78 values), traveling bards, ruin set/combo bonuses, forge/armory upgrades | Dead keys removed; unreachable content listed for S3 |
| E25 | 11-25 | System ablation (R1, 24 games, steward) | economic (|z| >= 2): raids (off: +21.6 pop, -7.9 avoidable deaths), landmarks, Underrealm and ruins (progress -75, -31, -18); narrative drags (off: +10 to +13 pop, z 1.3-1.9): schism, social drama, wildlife; schism, social drama, warriors and temple each write 14-17% of events; no effect within 8,000 ticks: endgame, festivals, prestige, villages, world legacy | Systems labelled; festivals are dead content |
| E26 | 11-25 | Job weights had leverage only through the water boost | water priority boost applied on top of policy weights; with boosts limited to default weights (R4) neglect 59.5 -> 94.2 (z 3.5), default unchanged (24/24 identical) | Job weights are a weak AI lever (S4a); bad-play reference becomes "everything on" (gov:2) |
| E27 | 11-25 | The AI was trained and evaluated on other economies than the game | training and eval overrides restated needs, consumption, stocks, targets, 60 explicit food nodes (game: terrain), reproduction (soft cap 32/48 vs 620, birth chance x3.6), structure caps, expedition rules and 20 founders; removed (R5). Scorecard v2 on the game economy, 24 games x 8,000 ticks: steward 181.8, gov:0 181.8 (identical), everything on 93.2 (-49%, 1 extinction, 23 starvation), random 114.2 (-37%), neglect 163.4 (-10%, z -0.6) | All earlier eval-plan numbers (S0-S2) describe the old eval economy |
| E28 | 11-25 | Sensitivity screen (R6): water is the binding constraint, 18 of 50 core keys move outcomes | steward, eval plan, 24 games x 8,000 ticks, each key at -25% and +25% (paired high minus low; baseline pop 181.8); strongest (|z| >= 3): thirst decay (pop -157, progress -35), thirst threshold (pop +97, avoidable +37), water yield (pop +102, progress +24), hunger decay (pop -70), old-age start (+50) and max age (+38), housing build target (pop -61, progress -18), birth food reserve ratio (progress +9); marginal (2 <= |z| < 3): base birth chance (progress -14), food yield, food gather ticks, food trigger ratio, raw food relief, water relief, hunger threshold, birth water per dwarf, emergency ratio (progress -12), raid chance max (avoidable +22); inert (exactly 0): raid chance/death minimums (eval runs at difficulty 1) and the steward reserve (no cautious group); no measurable effect: beer, brewery, winter/autumn modifiers, stock targets and starting stocks, founders, wood/stone, roles, soft cap; ~7 of 150 tests are expected above |z| 2 by chance, so marginal single-metric keys are provisional | `CORE_KEYS` = the 18 sensitive keys, the other 32 move to `FROZEN_KEYS`; S3 starts from the water economy, lifespan and housing labor |
| E29 | 11-25 | S3-0: colonies collapse from one synchronized generation, not famine; a growth cap fixes it | standard game, steward, 20,000 ticks, 16 seeds: 4,455 of ~5,000 deaths are old age; a boom (14 -> 290 dwarves in ~3,000 ticks) fills the water limit, births stop for ~5,000 ticks and the cohort dies together at 8,000-12,000 ticks (3/16 extinctions, median drawdown 51%). Emergency reflex 0.15 alone: 3/8 vs 2/8 extinctions, avoidable deaths +82 (z 2.5). Birth budget at 25% a year: 0/16 extinctions, pop +74 (z 2.2), avoidable -47 (z -5.5), but -37% pop on the 8,000-tick eval (z -3.0); 35%, 50% and 100% a year do not help. Adopted: 25% a year with a floor of 20 births a year and emergency 0.15: eval 24 games pop 173 vs 182 (z -0.5), avoidable 12 vs 27 (z -4.5), progress 116 vs 77 (z 4.6); standard 20k 1/16 extinctions, pop 175 vs 114 (z 2.1), progress 180 vs 138 (z 3.1); floor 30: 2/16, pop 134 | `population.reproduction.growthCap` on (0.25, floor 20), `emergencyMinRatio` 0.15; the cap without floor (20k pop 209) is headroom for the S4 growth lever |
| E30 | 11-25 | S3-0 at long horizon, S3a and S3b: the cap delays the water wall, it does not remove it | 16 harsher seeds at 20,000 ticks: old config 7/16 extinctions, adopted cap 6/16 (pop +43, progress +39, z 3.5), cap without floor 3/16; pooled 32 seeds: 10, 7 and 3 extinctions. 40,000 ticks (16 seeds): floor 20 6/16, no floor 5/16, both with lifespan jitter 0.15 4/16 and 5/16, starvation 440-680 deaths per run. Mechanism (seed 1717 trace): the colony overuses its water tiles, the stock stays below `minStockpileRatio` for ~4,000 ticks, births are blocked longer than the fertile window (101 fertile adults -> 0) and the colony ages out with stocks recovered. S3a: per-dwarf lifespan jitter 0.15 (new `population.aging.lifespanJitter`) 20k extinctions 7 -> 3 of 32 (discordant 6 vs 2, p ~0.3), 40k 5 vs 3, eval pop -8 (z -0.9); jitter 0.3 and founder ages up to 2,500 ticks: no effect. S3b: median Underrealm depth at 8,000 ticks 2 (eval), 5 at 20,000 (pass >= 1 already met); landmark stages hit the maximum (15) in 46 of 48 games | Jitter and founder spread not adopted (below z 2; jitter stays available at 0 for S3d); the long-run water trap is the decision the S4 growth lever must learn, with S5 snapshot starts; landmark stages no longer separate good from bad play (reward term `landmarkStage` is nearly constant) |
| E31 | 11-25 | S3c guards and S3d world variety | S3c: Underrealm guard share 0.01 -> 0.25: deep-raid deaths 24.5 -> 9.0 per 20,000-tick game (z -3.6), 0.7 -> 0.2 on the eval plan (z -2.5), progress -34 (z -4.3): a real defense trade-off, already exposed as `guardMixBias` but restrained by the council. S3d: world profile drawn from the map seed (`src/simulation/world_profile.js`, `variety.ranges`), entering the ledger as `world`; off = bit-identical. On the 8,000-tick eval variety does not change which posture wins (steward beats gov:1/gov:2 in 71-79% of games with narrow or wide ranges; growth 50% a year beats 25% in 20-21 of 24 games because its cost lands later). At 20,000 ticks (16 seeds) no growth rate dominates: best per game 15%/25%/50% = 2/6/8, 25% vs 50% wins 50%; with wide variety 50% a year falls to pop 99 and 4/16 extinctions (188 and 3/16 without) | Wide variety on by default (food 0.7-1.3, water 0.8-1.2, winter 0.5-1.5, needs 0.9-1.1, raids 0.25-1.75); guards and growth rate are S4 lever candidates whose best setting depends on the game only at long horizon |
| E32 | 11-25 | Scorecard v3 (S3 defaults: growth cap, emergency 0.15, wide variety) | eval 24 games x 8,000 ticks: steward 166.1 (avoidable 13.5, progress 112, 0 extinctions, drawdown 4-8k median 3%), gov:0 identical, everything on 147.4 (-11%, z -2.1), random 151.2 (-9%), neglect 166.0 (=); standard game 32 seeds x 20,000 ticks: steward 169.6 with 4/32 extinctions, everything on 101.8 (-40%, z -3.0, 2/32), neglect 165.2 (3/32, avoidable +19); median Underrealm depth at 8,000 ticks 2 | S3 pass: drawdown, 8k extinctions, depth and defense lever met; 20k extinctions 4/32 (target 3/48) and neglect gap (E26) not met. The growth cap also slows weak players, so skill now shows mainly at 20,000 ticks: S5 must add a 20k check to the gate |
| E33 | 11-26 | S4a lever audit: horizon-dependent levers and two council inefficiencies | council, 24 eval games x 8,000 ticks and 16 standard games x 20,000, each candidate low/high vs scorecard v3 (paired z; best/game = share of games won by the most frequent setting): growth 50%/yr +39 pop at 8k (z 2.5) but -86 at 20k (z -2.1, avoidable +42, 4 extinctions), best/game 88% at 8k vs 50% at 20k; ventures open (ruins, Underrealm, camps) avoidable +68 (z 3.9) and progress +38 (z 5.0) at 20k, best/game 56-58%; reserves 1.8x target +24 at 8k (z 2.8), best/game 62%; builders 0.10 avoidable +6 (z 3.0) and progress +12 (z 2.2) at 8k, best/game 42-44%; Underrealm share 0.45 -17 pop at 8k (z -2.1), 0.10 progress -16 at 20k (z -2.9), best/game 50-62%; guard share and merchant reserve: no outcome |z| >= 2. Housing target 1.2 (vs 1.7) +122 at 20k (z 4.5, best in 14/16) and later meals (thresholds +40%) +38 at 8k (z 4.2), +97 at 20k (best in 19/24 and 14/16): council inefficiencies, not levers. Both as defaults: council 202 vs 166 at 8k (z 4.0), 352 vs 185 at 20k (z 5.5), 0/16 extinctions; everything-on -87 at 20k (z -3.6) with avoidable +52 and progress +49 | Levers for S4b: growth rate, reserves, builders, Underrealm share, ventures (risk). Housing target and meal thresholds stay at the v3 values and stay out of the AI's reach: adopting them made the council colony nearly immortal (0/16 extinctions at 20k), and the game must stay a challenge (decision 2026-11-26). Open: eating later is free (no morale or work cost); a real cost would turn rationing into a lever |
| E34 | 11-26 | S4b-S4f built; cadence sweep (one replicate each, 640 episodes, half the episodes from snapshots, gamma for a ~10,000-tick horizon) | action space v2: 9 heads (4 job weights + growth, reserves, builders, Underrealm share, ventures) instead of 33; 7 strategic inputs (age shares, births last year, growth budget, food/water autonomy); snapshot bank of 368 states (48 council games, 2,000-16,000 ticks, 156 MB); training 12-14 min per 640 episodes. vs council, eval 24 x 8,000: every 10 ticks +21 pop (z 2.1), 20 ticks +9, 40 ticks +12 (z 1.8); standard 16 x 20,000: -15, -9, -21 (all n.s.), avoidable +16, +27 (z 2.0), +1; extinctions 0, 1, 1 (council 2). Levers stay near the council midpoint (0.3-0.75) after 640 episodes: growth and reserves slightly up, Underrealm share low early and higher late | Cadence 10 ticks (gamma 0.999); 3 replicates of 1,920 episodes; dual-horizon gate in `promote_best.py` (`canonical.longHorizon`: 16 games x 20,000 ticks, block if paired mean + 1 SE < 0) |
| E35 | 11-26 | S4 verdict: the v2 stack works, the trained policies do not beat the council at 20,000 ticks | 2 of 3 planned replicates (cadence 10, gamma 0.999, 1,920 episodes, half from snapshots; replicate 3 stopped): eval 24 x 8,000 vs council 166: r1 190 (+14%, z 1.95), r2 156 (-6%, z -1.3); standard 32 x 20,000 vs council 170 (4/32 extinctions): r1 137 (z -1.4, 1/32, median drawdown 54% vs 34%), r2 150 (z -0.7, avoidable +23 z 2.1, 4/32). Training diagnostics: critic explained variance 0 -> 0.93 (the value side learns), but policy entropy rose 5.57 -> 5.90 in both runs: with entropy coefficient 0.008 ramped over 15,000 episodes the exploration bonus outweighs the weak per-decision advantage of 9 strategic heads, so lever means stay near the council midpoint (0.3-0.75) and runs diverge | S4 pass not met (needs +10% at 20,000 with z >= 2 over 3 replicates). Kept: action space v2, strategic inputs, snapshot bank, dual-horizon gate, cadence 10. Next: fix the entropy schedule for v2 (ramp within the run, lower final coefficient), then longer runs, before S5 |
| E36 | 11-26 | S4 fix screen: the entropy schedule is not what keeps v2 levers at the midpoint | E35 recipe rebuilt (cadence 10, gamma 0.999, 280 steps = 2,800 ticks per foundation episode, 50% starts from a fresh 368-state council bank), 320 foundation episodes, 1 replicate each: old schedule (0.008, ramp 15,000) entropy 5.569 -> 5.609, ramp within the run 0.008 -> 0 flat (5.568 -> 5.566), 0.002 -> 0 falling (5.563 -> 5.534); per-head log std -0.79 to -0.81 in all three (init -0.80), mean reward 427/428/434. One run makes ~1,500-2,000 Adam steps at lr <= 2.5e-4, so log std can move at most ~0.3-0.4 whatever the schedule (E35 moved +0.04 per head): exploration noise is set by `logStdInit`. Likely bottleneck: noise is drawn independently every 10 ticks while levers act over years, so one decision's effect is lost in game variance. Training speed 30-41 episodes/min (1,920 episodes ~50-65 min) | Entropy schedule unchanged (a 3+3 replicate test would cost ~7 h for an expected null); next step is temporally correlated exploration (S5) |
| E37 | 11-26 | T1: the old trainer is not deterministic | `scripts/train_recipe.js` driving the old `train.py`, default recipe with the E36 bank: two 16 + 8-episode runs gave identical weights, but two 64-episode runs did not. Workers pick up new weights whenever they arrive (an episode plays whichever version is in the queue when it starts) and the adaptive scenario sampler reweights scenarios at timing-dependent moments | Every earlier training replicate mixed seed variance with timing variance; determinism becomes a T2 requirement of the new trainer |
| E38 | 11-26 | T2: the lean v2 trainer matches the old numerics, the game's inference and itself | `python/trainer_v2.py` + `python/v2/` (~700 lines instead of `train.py`'s 5,200): GAE, running statistics, PopArt return rescaling and two full PPO updates bit-identical to the old functions; a saved policy gives the same outputs in the JS game inference (max difference 4-9e-8 on real states); two 64-episode runs give identical weights. Integration vs the E36 control (old trainer), same settings (stable termination on, E36 bank, 320 foundation episodes, 1 replicate each): mean reward per window 370/351 (episodes 1-160/161-320) vs 353/362, entropy +0.024 vs +0.040 under the same schedule, critic explained variance 0.60 vs 0.17 over episodes 161-320, wall clock 600 s vs 526 s. Found on the way: fresh episodes start at tick 300-800 (random season start) but `ai.maxTicks` counted from tick 0, so they were cut short (old recipe headroom hid it); the limit now counts ticks played in the episode | Lean trainer adopted for v2 runs (`scripts/train_recipe.js`); the gate's 8,200-tick canonical config is affected by the tick-limit fix and is rebuilt in T3; `policyLagBatches` (1) is the knob if throughput matters |
| E39 | 11-26 | Simulation hot spots removed, bit-identical | Profile of a 510-dwarf state (11.3 ms/tick): path fields 23% (gather jobs share one cache key but send each dwarf to its own cell, so the same BFS ran up to 260 times per tick), housing 12% plus couple lookups 10% (O(n^2) partner `find` and slot scans), Underrealm crew scoring 14% (every pick rescored the whole pool); narrative systems together ~5%. Fixes: pure memo of BFS fields per walkability grid (`movement.js`), id index and monotone slot cursors (`population.js`), score-once stable selection (`underrealm.js`). Checks: full state and RNG stream identical on 61 bank snapshots x 300 ticks and a fresh 3,000-tick game, `scripts/sim_fingerprint.js` identical to the previous commit (4 seeds x 1,000/4,000/8,000 ticks), headless benchmark reports identical, a 64-episode training run gives the same weights. Speed: heavy state 11.3 -> 5.4 ms/tick, snapshot set 1.86x, standard benchmark 67 -> 46 s, short training run 148 -> 127 s (colonies of 80-150 dwarves gain least). The profile is now flat (top function 6%) | `scripts/sim_fingerprint.js` becomes the gate for every performance change; found on the way: `assignHousing` lists every couple twice (from both partners), wasting house slots; kept for identity, a candidate game fix |
| E40 | 11-26 | Paired branches do not reduce variance; trainer-scale lever noise is invisible in an episode | `experiments/pairing_probe.py`: 48 bank snapshots, 2,800 ticks, four rollouts each (antithetic lever noise +e/-e, two game seeds), job weights neutral. Seasonal noise at the trainer's sigma (0.45 pre-tanh, held 20 decisions): Var(return difference) paired 34.1k, unpaired 35.2k, game noise alone (same noise, other seed) 41.7k; efficiency multiplier 1.03 and no lever effect above game noise. Strong noise (sigma 1.5 held all episode): paired 58.5k, unpaired 58.7k, game noise 44.7k, multiplier 1.00; lever effect variance ~14k (SD ~117 on mean return 595, about 0.55 of the game-noise SD per pair). The game draws everything from one `Math.random` stream, so a single different choice shifts every later draw and a shared seed gives no common randomness | Paired branches dropped. The S4 failure has a measured cause: with the exploration the trainer uses, a lever choice does not change an episode's return detectably, so the lever gradient is mostly noise. Options: persistent, larger lever exploration (episode-level hold, wider sigma), per-system RNG streams (would make pairing and paired evaluation effective, a game-identity change), or a black-box optimizer for the 5 levers |
| E41 | 11-26 | Persistent wide lever exploration makes the levers learn; the learned levers pay at 8,000 ticks, not at 20,000 | One replicate each, lean trainer, E36 bank (2,000-16,000 ticks), 960 foundation + 50 finetune episodes; control = default recipe (lever noise redrawn every decision, sigma 0.45), persistent = noise held all episode (`leverNoiseHold` 280) and lever sigma 1.0 (`leverLogStdInit` 0). Deterministic lever choice on 62 bank states (u, 0.5 = council): control growth 0.58, reserves 0.56, builders 0.47, Underrealm share 0.56, ventures 0.52 (spread 0.08-0.13); persistent 0.76, 0.60, 0.75, 0.34, 0.38 (spread 0.16-0.34, state-dependent). vs council, eval 24 x 8,000: control 175.7 vs 166.1 (+9.5, z 1.0, 13/24), persistent 221.3 (+55.2, +33%, z 3.7, 18/24), avoidable 17.3 vs 14.8 both, 0 extinctions. Standard 16 x 20,000: council 185.3 (2 extinctions, avoidable 47), control 161.1 (-24, z -0.7, 2 ext.), persistent 180.8 (-4, z -0.1, 4 ext., avoidable 76). PPO KL higher with held noise (0.007-0.018, no early stops); foundation 1,176 s vs 1,309 s | First trained policy whose levers move and react to the state. The levers it learned (high growth and builders, fewer ventures) are the E33 short-horizon optimum, so the next lever on quality is the horizon: the 40,000-tick bank and stable termination off of the default recipe, then 3 replicates before adoption |
| E42 | 11-26 | Persistent wide lever exploration on the default recipe: large, replicable gain at 8,000 ticks, worse at 20,000 | `experiments/replicates.js` (session `2026-11-27_e42`, a797a67, game identical to e77e8f7), 3 replicates, default recipe (1,920 foundation + 50 finetune episodes, 40,000-tick bank of 753 council snapshots, stable termination off) with `leverNoiseHold` 280 and `leverLogStdInit` 0, scored by `scripts/scorecard.js` vs the council. 8k (24 games, council 166.1, avoidable 13.5, 0 ext.): replicates 268.5 / 210.2 / 256.5 (+102 z 4.1, +44 z 2.2, +90 z 3.4); pooled 245.1, +78.9 (SE 19.2, z 4.1, 20/24), replicate SD 30.8; avoidable 15.3 / 19.2 / 37.7 (mean 24.0); 0 extinctions. 20k (32 standard games, council 169.6, 4 ext., avoidable 43.8): 132.2 / 124.8 / 167.8 (-37 z -1.0, -45 z -1.6, -2 z -0.1); pooled 141.6, -28.0 (SE 25.4, z -1.1, 14/32), replicate SD 23.0; extinctions 9 / 6 / 7 (22 of 96 = 23% vs 12.5%); avoidable 61.8 / 52.7 / 67.2 (mean 60.6). `rpp` vs council at 20k +0.019 / -0.011 / +0.008: two of three replicates would pass today's gate (8k `rpp` LCB > 0, 20k guard) while doubling extinctions. Levers (u on 60 bank states, 0.5 = council): growth 0.83 / 0.69 / 0.81, reserves 0.78 / 0.49 / 0.56, builders 0.58 / 0.45 / 0.30, Underrealm share 0.21 / 0.22 / 0.22, ventures 0.23 / 0.46 / 0.46 (state SD 0.16-0.34). Foundation 2,007-2,126 s per replicate on an M4 Pro (critic EV 0.96-0.98); whole session 3 h 22 min including the bank | Not adopted as the recipe default: 20,000 ticks is worse (population z -1.1, extinctions and avoidable deaths up well beyond one SE). The 40,000-tick bank and gamma 0.999 did not teach the long horizon: every replicate learned high growth and a small Underrealm share, the E33 short-horizon optimum. Persistent exploration stays the way levers learn at all (E41); the horizon is the open problem, and the gate must see extinctions before T5 promotes anything |
| E43 | 11-26 | T3: one in-process evaluator reproduces the old ones and is faster | `scripts/scorecard.js` on the E41 persistent-exploration policy. Council at 8,000 ticks: the same 24 games as `eval_paired.py` give the same final population game by game (166.1, 24/24 identical); council 24 x 8,000 ticks in 75 s (`eval_paired.py` ~3 min), 32 x 20,000 standard ticks in 413 s. Policy at 8,000 ticks: 243.3 vs 221.3 through `ai_server` + Python inference, per-game difference +22.0 (SE 16.1, z 1.4), chaotic both ways (-113 to +212): float32 Python vs float64 JS inference, not a bias. Full scorecard vs council: 8k pop +77.1 (z 4.8, 20/24), `rpp` +0.0096 (z 1.4); 20k (32 games) pop +17.9 (z 0.5), `rpp` +0.029 (z 2.8), extinctions 8 vs 4, avoidable 63.5 vs 43.8. The gate would refuse it vs the council (8k `rpp` lower bound < 0) while population is far ahead, and its 20k `rpp` guard does not see the doubled extinctions | Scorecard adopted as the only evaluator and gate for v2 policies; `rpp` vs population/extinctions disagreement left as a gate-metric question for T5 |
| E44 | 11-26 | T4: deleting the old stack changes no game, training run or evaluation | Removed `train.py`, `train_wrapper.js`, `train_continuous.js`, `regression.js`, `regression_rollout.py`, `promote_best.py`, `validate_extended_optimized.js`, the CI workflow and its artifact assembler, `eval_paired.py`, `exp_run.js`, `leverage_probe.py`, `analyze.py`, the v1 models and regression baselines; v1 heads (festival, `gov_*`), the per-resource layout, stable termination and `leverRaw` decoding left `ai_server.js` and `src/ai/policy.js`, which now refuse v1 policies. ~14,300 lines of code removed (models and baselines aside). `ai.training` 772 -> 185 values (80 are the feature list); the 19-scenario catalog (455 values) moved to a top-level `scenarios` section, the eval plan names to `ai.evaluation.scenarios`. Checks against the pre-T4 tree (a797a67): `sim_fingerprint.js` identical (4 seeds x 1,000/4,000/8,000 ticks); a 16 + 8-episode recipe run on the E42 bank gives identical weights; scorecard outcomes of the E42 r1 policy identical game by game on both horizons (smoke size); `npm test` green | Old stack gone; tests that used the v1 model now use a seeded v2 fixture (`scripts/test_policy_fixture.js`); the bank and scorecard caches rebuild once because the config hash changed |
| E45 | 11-26 | T5 gate: a 20k `rpp` guard alone promotes policies that double extinctions; the section 6 guards refuse them | Replay on the cached E42 scorecards (no games played), candidate minus council, bounds at 1 SE on 32 standard games x 20,000 ticks. Old gate (8k `rpp` LCB z 1.96 > 0, 20k `rpp` upper bound >= 0): r1 PASS, r2 FAIL (8k LCB -0.0004), r3 PASS. New 20k guards: r1 `rpp` +0.033 ok, population upper bound -1.0 FAIL, extinctions lower bound +0.055 FAIL (9 vs 4), avoidable +5.1 FAIL; r2 `rpp` -0.0009 FAIL, population -16.0 FAIL, extinctions -0.027 ok, avoidable +1.4 FAIL; r3 `rpp` +0.022 ok, population +28.7 ok, extinctions 0.000 ok (7 vs 4: 32 games cannot see it), avoidable +13.8 FAIL (+23.4, SE 9.6). All three refused. An avoidable-death guard at 8k would refuse even r1 (+1.7, SE 1.5): there deaths grow with a much larger colony, so the avoidable guard stays on the 20k horizon. 8k primary stays `rpp` (E43's population-vs-`rpp` disagreement left as is: the 20k guards now catch the long-horizon damage that a population primary would let through) | Gate = 8k `rpp` LCB > 0 with minImprove 0.005, plus 20k guards `rpp`, population, extinctions, avoidable deaths at guardZ 1 (`ai.evaluation.gate.guards`); bounds rounded to 1e-9 so an exact zero is not worse |
| E46 | 11-26 | T5 long horizon: the reward itself prefers boom-and-bust; extinction and drawdown terms realign it | 20k replay, council vs E42 r1 (32 standard games): `rpp` +0.019 for r1 comes from the population term (+0.031 per tick, SE 0.012; area under the population curve), offset by progress -0.007, reserves -0.003, avoidable deaths -0.002, extinction -0.0002 (a -20 extinction costs about one decision of a 170-dwarf colony). Mean population every 2,000 ticks: council 42 89 147 187 193 168 153 148 162 170 (4 ext.), r1 40 106 220 296 302 239 168 126 130 132 (9 ext., all at 13,000-19,000 ticks: the boom cohort ages out, life is at most 7,600 ticks); r1 beats the council on population area in 20/32 games and on final population in 10/32. Offline screen (`experiments/reward_screen.js`, session `2026-11-27_t5_reward`): 7 players (council 170 / 4 ext., `gov:2` 102 / 2, `random` 71 / 9, `neglect` 165 / 3, E42 r1-r3 132 / 9, 125 / 6, 168 / 7) x 32 games x 20,000 ticks, per-decision signals; share of same-seed player pairs where the candidate's return agrees in sign with final population at 20k (0 if extinct), undiscounted / discounted with gamma 0.999 from tick 0 / 8k-check; council-minus-policy z for r1, r2, r3. Today's reward 0.749 / 0.652 / 0.824, z -1.28 +1.08 -0.58 (prefers r1 and r3). Extinction 2,000: 0.793 / 0.712 / 0.824, z -0.15 +1.10 +0.06; extinction 5,000: 0.793 / 0.740 / 0.824, z +0.56 +0.97 +0.48. Drawdown (k x (cycle peak - population) / 100 per decision) 1: 0.763 / 0.692 / 0.833; drawdown 1 + extinction 2,000: 0.807 / 0.745 / 0.833, z +0.98 +1.16 +1.30; drawdown 1 + extinction 5,000: 0.807 / 0.766 / 0.833, z +1.25 +1.04 +1.28; population in remaining lifetime (x2) + drawdown 1 + extinction 2,000: 0.817 / 0.743 / 0.866, Kendall tau of player means 0.81 (today 0.52). Lifetime-weighted population alone (0.766 / 0.659) and sqrt population (8k agreement falls to 0.745) do not fix the ranking | The long-horizon failure is a reward misalignment, not only a credit-assignment horizon: the outcome reward is area under the population curve. A heavy extinction penalty plus a drawdown term makes the council beat every E42 replicate and raises agreement from tick 0 by ~0.09-0.11 without losing the 8k ranking; the drawdown term needs the cycle peak (or population/peak) in the observation to stay Markov, which a fresh training cycle allows |
| E47 | 11-27 | T5 long horizon: with the drawdown + extinction reward, persistent lever exploration wins at 20k too; 2 of 3 replicates pass the gate | `experiments/replicates.js`, session `2026-11-27_e47` (HEAD 5c5320a + reward/observation diff), recipe with `leverNoiseHold` 280, `leverLogStdInit` 0, reward drawdown 1 + extinction 2,000, observation +`populationToPeak` (87 inputs, fresh), bank rebuilt (753 snapshots); 3 replicates vs council, same scorecard games as E42. 8k (24 games): council pop 166; replicates 207 / 250 / 301, pooled +86.5 (SE 15.6, z 5.5, 21/24), no extinctions, avoidable 13.3 / 18.5 / 18.9 vs 13.5. 20k (32 games): council pop 170, 4 ext., avoidable 43.8; replicates 218 / 202 / 218, pooled +43.1 (SE 26.3, z 1.6, 20/32, replicate SD 9.2), extinctions 3 / 7 / 4, avoidable 46.1 / 39.6 / 38.5. E42 at 20k on the same games: 132 / 125 / 168, pooled -28.0, extinctions 9 / 6 / 7, avoidable 61.8 / 52.7 / 67.2. Gate (new reward): r1 FAIL (8k `rpp` +0.0008, LCB -0.010; 20k guards ok), r2 PASS (8k LCB +0.004; 20k extinctions +0.094, SE 0.094, bound exactly 0), r3 PASS (8k LCB +0.021, `rpp` z 4.0; 20k population +48.4, extinctions 0.000, avoidable -5.2). Levers (mean over play): growth 0.87 / 0.79 / 0.73 (E42 0.83 / 0.69 / 0.81), reserves 0.36 / 0.51 / 0.76, builders 0.60 / 0.49 / 0.55, deep 0.15 / 0.15 / 0.11, ventures 0.17 / 0.49 / 0.23. Training stable in r2 and r3 (KL <= 0.06); r1 drifted from episode 1,320 (KL 0.06-0.37 every window to the end, clip fraction up to 0.37; E42 max 0.07) and is the replicate that fails the 8k gate | The reward was the long-horizon problem: the same recipe that lost 28 dwarves at 20k under the old reward gains 43 with fewer avoidable deaths. The extinction gap is closed only partly (14/96 vs 12/96 for the council), and r2 passes the extinction guard on its bound. Growth stays high; what changed is reserves and the bust after the boom. One replicate in three runs away in KL late in foundation; E48 traces it to a log-probability bug, not to the learning rate |
| E48 | 11-27 | T5: the late KL drift was a log-probability bug; with it fixed training is stable, 8k unchanged, 20k gain smaller | Zero-update check (scratch probe, final policies of E47, 16 late-foundation episodes each, real rollouts, weights unchanged): KL r1 0.286, r2 0.0045, r3 0.0009; share of decisions with the deep lever at |tanh| > 0.999: 27% / 4.5% / 2.6%. Cause: `log_prob_of` rebuilt the pre-tanh sample from the stored squashed action clamped to +/-0.999, so a sample at pre-tanh -8 was read as -3.8 (log-ratio down to -8.8). Fix: rollouts store the exact pre-tanh sample and the PPO ratio uses it (`python/v2/model.py`, `ppo.py`, `rollout.py`, `trainer_v2.py`; zero-update ratio exactly 1 in `python/test_trainer_v2.py`; two 64-episode runs give identical weights; `npm test` green). E48 = E47 recipe and reward with the fix, session `2026-11-27_e48`, same bank and scorecard games. Training: max window KL 0.024 / 0.022 / 0.025, no window above 0.05, no early stops (E47 r1: 16 windows above 0.05, max 0.37). 8k (24 games): replicates 217 / 232 / 290, pooled +80.3 vs council (SE 14.8, z 5.4, 23/24), no extinctions, avoidable 10.5 / 14.8 / 21.7 vs 13.5; `rpp` vs council +0.007 / +0.010 / +0.031. 20k (32 games): replicates 177 / 167 / 203, pooled +12.6 (SE 22.7, z 0.55, 19/32, replicate SD 18.7), extinctions 4 / 5 / 4 vs 4, avoidable 41.1 / 37.8 / 35.1 vs 43.8. Gate: r1 FAIL (8k `rpp` LCB -0.0047), r2 FAIL (-0.0039), r3 PASS (LCB +0.0079; 20k population +33.3, avoidable -8.6). Levers: growth 0.85 / 0.83 / 0.75, reserves 0.38 / 0.35 / 0.66, builders 0.47 / 0.82 / 0.24, deep 0.16 / 0.17 / 0.07, ventures 0.29 / 0.24 / 0.14. E47 + E48 (6 replicates, persistent exploration, new reward): 20k population 218 / 202 / 218 / 177 / 167 / 203, mean 198 vs council 170, extinctions 27/192 vs 24/192, avoidable deaths below the council in 5 of 6 | The fix is a correctness fix and stays: the old ratio trained the saturated lever on actions never played. It does not improve outcomes: 8k is unchanged and the 20k gain is smaller than E47's (+13 vs +43; the difference is within about two replicate SEs, and E47's lead rests on three runs). The recipe with persistent exploration and the new reward beats the council at 20k in 5 of 6 replicates on population and in 5 of 6 on avoidable deaths, with extinctions level; 3 of 6 pass the gate (E47 r2, r3; E48 r3) |
| E49 | 11-27 | S5 chained runs: retraining the promoted policy with the full recipe makes it worse at 20k; 0 of 3 pass | `experiments/replicates.js --from models/policy_best.json --against models/policy_best.json` (new options), session `2026-11-27_e49`: each replicate starts from E48 r3's weights and optimizer state, default recipe (1,920 + 50 episodes, full learning-rate schedule), bank rebuilt with E48 r3 playing half of the 48 games (735 snapshots). Against E48 r3, same games: 8k population +6.8 / -6.0 / -37.1 (z 0.5 / -0.2 / -2.6), pooled -12.1 (SE 14.6); 20k population +4.2 / -20.9 / +6.8, pooled -3.3 (SE 25.0), extinctions 9 / 7 / 5 vs 4, avoidable deaths 62.5 / 49.2 / 41.5 vs 35.1. Gate vs E48 r3: all FAIL (8k `rpp` LCB -0.007 / -0.018 / -0.033; r1 also fails the 20k `rpp`, extinction and avoidable guards, r2 the avoidable guard). Levers drift apart: growth 0.84 / 0.66 / 0.87 (E48 r3 0.76), builders 0.71 / 0.33 / 0.20 (0.26), reserves 0.82 / 0.63 / 0.78 (0.68). Training stable (KL <= 0.025). Foundation took 35-47 min per replicate (slower while the E50 probes ran) | A full-recipe chained run is a retraining from a warm start, not a refinement: the replicates leave the incumbent in different lever directions and all three lose at 20k on extinctions or avoidable deaths. Not adopted; chained improvement (S5) is paused until long-horizon measurement can see the effects it is meant to build |
| E50 | 11-27 | Training analysis: the 20k measurement is mostly noise, job-weight heads are inert, the long-run killer is the hard birth block | Session `2026-11-27_s5_analysis` (`challenge_probe`, 20k standard games 101 x i, 32 games; 8k eval plan, 24 games) plus cached scorecards and the E46 signals. (1) Noise: final population at 20k has a per-game SD of 120-220 (CV 0.88); the per-seed correlation between council and a policy is 0.0-0.44 (all game randomness comes from one stream, 85 draw sites, so any different action changes every later raid, birth and event); the paired SD is 170-230, so 32 games detect only differences above ~60-80 dwarves at z 2. Mean population over the second half has CV 0.58, final 8k population 0.31, mean 4k-8k 0.18. (2) Job weights: `neglect` (food/water weights 0.05) ties the council (20k 165 vs 170, 8k 184 vs 183); weights only reorder `computeShortages`. (3) Fixed levers: the council with E48 r3's mean levers as config values (growth 0.426, gather trigger 1.51, builders 0.132, Underrealm crew 0.083) gains +87.3 at 8k over the council (z 5.3) but trails E48 r3 by 36.6 (z -1.3, 5/24 wins); at 20k population ties E48 r3 (+3.2, z 0.1) with avoidable deaths +26.3 (z 2.4) and 6 extinctions vs 4. (4) Causes: council extinctions (4/32, ticks 13,000-18,400) die of old age (89 per game in the last 3,000 ticks, starvation 6); E48 r3 and fixed-lever extinctions add a famine (old age 99-116, starvation 74-75). (5) Triggers (council, 20k): `population.reproduction.minStockpileRatio` 0 (only the graded per-capita factor left): extinctions 4 -> 1, mean second-half population 165 -> 190, final +15.5 (z 0.5), avoidable +13.8 (z 2.6; starvation 4.7 -> 9.8, deep raids 22.6 -> 27.6). `population.aging.lifespanJitter` 0.15: extinctions 4 -> 8, final -48.0 (z -1.6), avoidable +16.3 (z 2.2). (6) Learning curve: in all six E47/E48 runs training reward rises from Q1 to Q2 (~280 -> ~325) and is flat from Q3 to Q4 | Long-horizon decisions so far (E42 rejection, E47 vs E48, E30 jitter) were taken inside the 20k noise; the 8k signal is reliable. The policy's value is ~70% a fixed lever setting at 8k, while its state-dependent part is what keeps avoidable deaths down at 20k, so PPO stays. The four job-weight heads add exploration noise without leverage. The hard 60% birth block converts a passing shortage into a demographic death (births stop longer than the fertile window); removing it trades fewer extinctions for more starvation, a game decision to measure with the simulation protocol. Lifespan jitter is rejected again on the current game |
| E51 | 11-27 | Measurement v3: 20k guards on second-half mean population, staged evaluation, early-stopped replicates | `challenge_probe` summaries gain `mean_pop_second_half` (mean on the 250-tick grid over the second half, 0 after an extinction); the scorecard keeps it per game (`latePop`, evaluator version 2) and guards on it instead of final population; `ai.evaluation.staged` true plays 20k only after a passing 8k test; `ai.evaluation.earlyStopZ` -1 stops `experiments/replicates.js` once every finished replicate has 8k `rpp` z <= -1 against the comparator; the snapshot-bank key ignores `ai.evaluation` and `ai.training.recipe` (no game code reads them). Precision on the E50 games (32 x 20k, paired): SE ratio second-half/final 0.79 (E48 r3 - council), 0.58 (fixed levers - council), 0.57 (no birth block - council), 0.68 (jitter - council), 0.68 (fixed levers - E48 r3); per-seed correlation 0.11-0.46 -> 0.46-0.61; E48 r3 - council +33.3 (z 1.13) final -> +43.8 (z 1.89) second-half. Re-gate of E48 r3 vs council under the new rules (games replayed after the cache change, outcomes identical to E48): PASS (8k `rpp` LCB +0.0079; 20k `rpp` +0.016, second-half population +43.8 (SE 23.2), extinctions 0.000, avoidable -8.6). Contracts: staged stop, missing-guard-horizon refusal, late-population guard, bank key | Adopted: the long-horizon guard now sees effects 1.3-1.8 times smaller for the same 32 games, a failing candidate costs one 8k evaluation (~2 min) instead of 8k + 20k (~10 min), and evaluator or recipe changes no longer replay the 48 bank games |
| E52 | 11-27 | Birth gate: removing the hard 60% block cuts 20k extinctions and lifts every player at 8k, at a starvation cost; the graded gate is worse than both | Session `2026-11-27_e52`, `challenge_probe`; variants of `population.reproduction`: block (today: no conception below 60% food or water stock), none (`minStockpileRatio` 0, only the per-capita reserve factor), graded (new `stockpileGate` "graded": birth chance x stock/minimum below 60%; default stays "block", fingerprint IDENTICAL). 8k eval plan, 48 games, paired vs block, final population: none council +8.6 (z 2.0), gov:2 +20.2 (z 3.5), random +14.2 (z 2.3), neglect +14.7 (z 2.2), E48 r3 +20.4 (z 1.6); graded +4.0 / +15.7 / +9.4 / +16.2 / +14.0; no extinctions anywhere; avoidable deaths none +0.9 / +6.2 (z 2.5) / +3.2 / -0.6 / -1.4, graded +1.9 / +4.3 / +2.1 / -2.2 / -1.6. 20k standard, 32 games, paired vs block: none council extinctions 4 -> 1, second-half population +25.8 (z 1.5), avoidable +13.8 (z 2.6; starvation 4.7 -> 9.8); none E48 r3 extinctions 4 -> 2, second-half +16.8 (z 0.8), avoidable +25.7 (z 2.4; starvation 10.1 -> 28.3); graded council extinctions 3, second-half +11.7, avoidable +31.3 (z 2.9; starvation 26.0); graded E48 r3 extinctions 10, second-half -19.1, avoidable +39.9 (z 3.2; starvation 44.6) | The hard block is the extinction trigger: without it extinctions fall from 8 to 3 of 64 long games and every player gains at 8k; the price is more starvation and raid deaths in larger colonies (+14 to +26 avoidable deaths per 20k game). A graded gate keeps births trickling while stocks stay low and is worse than both (its code was removed). Adopted 2026-11-27: `minStockpileRatio` food and water 0; `npm test` green, `validate_scenarios.js` PASS 25/25 (canonical `compound_crisis` final population 168 -> 185), headless benchmark (no AI, 4 x 8,000) population 167 -> 199, baseline refreshed |
| E53 | 11-27 | Levers-only actions in the no-block game: 8k level with E48 r3 and far more repeatable, 20k clearly worse; second half of foundation still needed | `ai.levers.jobWeightHeads` false (5 lever heads; observation unchanged at 87 inputs through the new `observedResources` list in the policy file and transport, absent = old behaviour), game of E52 (no hard birth block), default recipe, foundation checkpoint at 960 episodes; `experiments/replicates.js --against models/policy_best.json`, staged scoring, session `2026-11-27_e53`, bank rebuilt (813 snapshots). 8k vs E48 r3 (re-played in the new game: 280 dwarves): replicates 278 / 287 / 278, `rpp` +0.0017 / +0.0035 / -0.0015 (z 0.1 / 0.3 / -0.1), pooled population +0.7 (z 0.04), vs council +112 (z 6.0, 22/24); replicate SD 5.4 dwarves (E48 38.5, E47 47.2); avoidable deaths 29.4 / 34.7 / 32.8 vs 23.1. All three FAIL the gate on minImprove (no 20k played). Checkpoint at 960 episodes vs E48 r3: `rpp` -0.017 (z -1.8), -0.002, -0.036 (z -3.9). Levers: growth 0.84 / 0.94 / 0.72, reserves 0.76 / 0.82 / 0.67, builders 0.73 / 0.71 / 0.33. Full scorecard of the best (r2, `--set staged=false`), 20k: council second-half 190, 1 extinction, avoidable 57.5; E48 r3 225, 2, 60.8; r2 189, 6, 89.8; r2 vs E48 r3 second-half -36.0 (z -2.0), extinctions +0.125 (z 1.4), avoidable +29.1 (z 2.0), `rpp` -0.033 (z -1.6): every 20k guard fails; r2 vs council: extinctions 6 vs 1 (z 2.4), avoidable +32.3 (z 2.6) | The job-weight heads add nothing at 8k (same result with 5 heads, and replicates agree far better), but the levers-only policy trained without the birth block pushes growth to the top of its range and collapses at 20k, while E48 r3 (trained with the block, growth 0.74) stays the best long-run player in the new game (+35 second-half population over the council). Two things changed at once (game and action space), so the 20k loss is not attributed to the heads; the remaining limit is again the training horizon (D4): 2,800-tick episodes reward the boom that only fails after ~10,000 ticks. Not adopted: `jobWeightHeads` back to true, the 960 checkpoint removed from the default recipe (both mechanisms kept); E48 r3 stays the incumbent |
| E54 | 11-27 | Long training episodes (8,000 ticks at equal simulated ticks): no promotion, replicates split into a slow-and-steady and a boom-and-bust player, more 20k extinctions than E48 r3 | Default recipe (job-weight and lever heads) in the E52 game with foundation `episodeTicks` 8,000, 672 episodes (= 1,920 x 2,800 simulated ticks), `batchEpisodes` 4, `entropyRampEpisodes` 5,250; bank rebuilt for 8,000-tick snapshot episodes (813 snapshots; the first launch reused the 2,800-tick bank and was stopped, hence the new `--bank` episode-length check); `experiments/replicates.js --against models/policy_best.json --eval-set staged=false`, session `2026-11-27_e54`. 8k vs E48 r3 (280 dwarves, second-half 232, avoidable 23.1): population 275 / 298 / 279 (pooled +3.7, z 0.2, replicate SD 12.2), second-half -20.8 (z -2.2) / +14.6 (z 1.2) / +11.3 (z 0.9), `rpp` -0.0031 / +0.0163 (z 1.8) / +0.0112 (z 1.3), avoidable 14.0 / 17.4 / 23.7. 20k (council second-half 190, 1 extinction, avoidable 57.5; E48 r3 225, 2, 60.8): second-half 245 / 198 / 236 (pooled 226), extinctions 3 / 6 / 5 (14 of 96 vs 2 of 32), avoidable 60.4 / 66.2 / 63.6, `rpp` vs E48 r3 +0.0225 / -0.0224 / +0.0160; r1 vs council second-half +54.5 (z 3.5). Gate vs E48 r3: all FAIL (8k `rpp` LCB -0.016 / -0.001 / -0.006; r2 also fails the 20k `rpp`, second-half and extinction guards, r3 the extinction guard). Levers: growth 0.86 / 0.83 / 0.69, reserves 0.53 / 0.57 / 0.74, builders 0.19 / 0.29 / 0.65, ventures 0.67 / 0.46 / 0.51. Training stable (KL <= 0.013, explained variance 0.96); foundation 56-61 min per replicate (about +25% over 2,800-tick episodes). r1's finetune crashed once on a recipe frozen before the guardrail keys existed (trainer now accepts recipes without them) and was rerun by hand; r2 and r3 ran with the live guardrails, none tripped | Seeing 8,000 ticks per episode does not by itself teach the long game: the same recipe gives one cautious player that beats E48 r3 at 20k (r1, second-half +19.6, z 1.2) and one boom player that collapses (r2), so the outcome depends on the run seed more than on the recipe, and every policy trained in the no-block game (E53, E54) dies out more often at 20k than E48 r3. The staged gate with 20k guards refused the dangerous case (r2, nearly passing at 8k) for the right reasons. Not adopted as the default (no promotion for 25% more compute); E48 r3 stays the incumbent. Because run-to-run spread dominates, improvement has to come from many runs judged by the gate (step A), not from one run per idea |
| E55 | 11-28 | First unattended `npm run ai:train` night: 16 cycles, 2 promotions, both gentle continuations with 8k lower bounds just above zero; fresh runs never pass | Session `2026-11-27_train` (commit 65e6fc3), 20:07-04:16: `--hours 8 --patience 4` stopped by patience after 12 cycles at 02:37, relaunched on the same session with `--patience 8` (streak kept at 4), stopped by patience after 16 cycles. No crash, no live-guardrail stop, every cycle recorded in the registry. Fresh (default recipe, reps 101-115 odd): 8 cycles, 0.60-0.98 h each (5.6 h; the first includes the 48-game bank), 8k `rpp` vs champion -0.020 / +0.018 / +0.008 / -0.004 / -0.021 / -0.030 / -0.034 / -0.030; c03 is a boom player (8k population 330 vs 280, LCB +0.0052) refused by the 20k guards (8 of 32 extinctions vs 2, avoidable +22.9, `rpp` -0.021). Continue (champion weights, 480 episodes at lr 1e-4): 8 cycles, 0.19-0.53 h (2.5 h; a new bank each time the champion changes), `rpp` -0.004 / +0.010 / +0.015 / +0.018 / -0.008 / -0.029 / -0.024 / -0.020. Promoted: c06 (from E48 r3; 8k `rpp` +0.0150, LCB +0.0001, population 316 vs 280; 20k `rpp` +0.006, second-half +6.2, extinctions 3 vs 2) and c08 (from c06; 8k +0.0175, LCB +0.0006, population 342, avoidable 14.7 vs 23.1; 20k `rpp` -0.002, second-half -3.7, extinctions 3 vs 3). Chain on the fixed games: 8k `rpp` 0.180 -> 0.195 -> 0.213, 20k `rpp` 0.161 -> 0.167 -> 0.165, 20k second-half 225 -> 231 -> 227. The 6 continuations of c08 all lose to it on the fixed games (-0.008 to -0.029) | The loop runs unattended and its bookkeeping (registry, patience, resume, archive) works. Continuations are the productive cycle (2 of 8 promoted at less than half the cost of a fresh run, which never passed in 8 tries). But both promotions are marginal and selected out of 16 tries on the same 24 games, the 20k chain is flat, and the continuations of c08 regress against it, the signature of a winner's curse on the fixed gate set: checked in E56 |
| E56 | 11-28 | c08's gain over E48 r3 on the fixed gate games (+0.033 at 8k) shrinks to +0.004 / +0.015 on new games and is flat at 20k: the gate set is selected on; trained policies die out far more than the council on new 20k games | c08 vs E48 r3 on games no candidate was judged on. Holdout (non-official `--set`, seeds 300,000+ and 5,001 x i, 48 games each, council replayed): 8k `rpp` +0.0040 (SE 0.0059, z 0.7, wins 24/48), second-half +15.8 (z 2.2), avoidable +7.1 (z 1.4, worse); 20k `rpp` +0.0235 (z 1.2), population +50.5 (z 1.8), second-half +21.2 (z 1.1), extinctions 10 vs 11 of 48, council 4 of 48 with `rpp` 0.154 vs c08 0.148. Official A4 gate (fixed games, then 48 candidate-seeded games per horizon, seed bases 357,869 and 693,375): fixed 8k +0.0325 (z 5.4), fixed 20k guards ok; fresh 8k +0.0151 (SE 0.0081, LCB at z 1 +0.0070, avoidable +6.0); fresh 20k `rpp` -0.0177 (z -1.0), second-half -21.7 (upper bound -4.9: guard FAIL), extinctions +1 of 48. Verdict FAIL: c08 would not have been promoted over E48 r3. With the pooled guards (80 20k games): `rpp` -0.009 (z -0.7), second-half -12.0 (SE 11.7, upper bound -0.4: still FAIL, narrowly), extinctions +2 of 80, avoidable -1.2. Pooled over the 96 new games: 8k `rpp` about +0.010, 20k second-half about 0 | Selecting 16 candidates a night on one fixed 24-game set rewards luck on those games: the fixed-set gain overstates the real one about threefold, c08's avoidable-death cut does not replicate, and the continuations of c08 regressed against it (E55) for that reason. c08 stays the champion (not worse than E48 r3 on new games: 8k slightly better, 20k level, no rollback), but promotions now need confirmation on fresh games (A4). The 20k long game is the open weakness: on new seeds both trained policies die out 2.5 times as often as the council and do not beat it in `rpp` |
| E57 | 11-28 | Scenario tiers: three hard scenarios stand apart for the council, and they are where the champion gains least | Session `2026-11-28_tiers`, `challenge_probe` eval plan, 96 games x 8,000 ticks (8 per scenario, seeds 500,000+), council and c08. Council reward per tick: `compound_crisis` 0.124, `underrealm_late_gauntlet` 0.135, `full_sim` 0.137 (population 95), then a cluster at 0.159-0.166 (`ruins_focus`, `baseline`, `wildlife_raid`, `water_scarce`, `food_scarce`, `warrior_realism_pressure`), then `governance_pressure` 0.168, `underrealm_push` 0.181, `social_tension_pressure` 0.190; no extinction at 8k. c08 gain over the council: `full_sim` +0.008, `compound_crisis` +0.021 (the two smallest), 0.029-0.056 elsewhere (largest `wildlife_raid` +0.056, `food_scarce` +0.052). c08 avoidable deaths per game vs council: `ruins_focus` 43.0 vs 16.1, `baseline` 39.6 vs 12.9, `water_scarce` 32.8 vs 15.5, `underrealm_push` 25.9 vs 13.0; close elsewhere | Tiers by natural breaks of the council's reward: hard = `compound_crisis`, `underrealm_late_gauntlet`, `full_sim`; easy = `governance_pressure`, `underrealm_push`, `social_tension_pressure`; medium = the other six (`ai.evaluation.tiers`, report only). The champion's weak spots are the hard tier and, in the medium tier, a large colony bought with 2-3x the council's avoidable deaths: the hard tier joins the 20k horizon and the scenario focus targets the weakest scenarios (A5) |
| E58 | 11-28 | New challenge set: on re-seeded fixed games the champion's edge halves, and on the mixed 20k games it beats the council in the standard world but loses in the hard scenarios | Session `2026-11-28_tiers`. Rotated screen (fixed games re-seeded from c08: 8k seed base 1,366,950), official gate c01 (2026-11-28 fresh) vs c08: 8k `rpp` -0.0026 (SE 0.0087, z -0.3; -0.0056 on the old fixed games), by tier easy +0.022, medium -0.026, hard +0.020; c08 vs council there about +0.030 against +0.0545 on the old fixed games. c08 vs council on the configured games: 8k by tier easy +0.061, medium +0.076, hard +0.006; mixed 20k (32 games, 17 standard + 15 hard): population 217 vs 160 (z 1.9), second-half +36 (z 1.9), `rpp` +0.002 (z 0.1), extinctions 5 vs 2, avoidable +9.3. Per scenario at 20k: standard `rpp` +0.041 (population 291 vs 178, extinctions 2 vs 2), `compound_crisis` -0.076 (65 vs 107, extinctions 2 of 5 vs 0, avoidable 83 vs 52), `underrealm_late_gauntlet` -0.059 (avoidable 110 vs 65, 1 extinction vs 0), `full_sim` +0.009 | The old fixed games flattered the champion about twofold, and the new screen judges challengers on equal terms (c01 is level with c08 there, better in the easy and hard tiers). The mixed 20k horizon shows what the standard-only one hid: the trained policies lose the long hard games (compound crises, late Underrealm) to the council, with more extinctions and avoidable deaths. That is the target of the `focus` cycles and of the 20k guards from now on |
| E59 | 11-28 | The champion's 20k weak spots differ from its 8k ones; the long-game path runs end to end on real policies | Focus measurement (`train_recipe.js` smoke, strength 1, 48 eval-plan games x 20,000 ticks, seeds 400,001+, c08 and council; scenario bank `014cb8a7dd3d4228`, 857 snapshots over 19 scenarios, trainer `snapshots_by_scenario=1`): c08 gain over the council per scenario at 20k (4 games each) `social_tension_pressure` -0.051, `underrealm_late_gauntlet` -0.051, `warrior_realism_pressure` -0.045, `ruins_focus` -0.038, `baseline` -0.025, `compound_crisis` -0.005, `full_sim` +0.002 ... `water_scarce` +0.067; multipliers 2.0 / 2.0 / 1.87 / 1.73 / 1.45 / 1.03, others 1. Official A6 gate, c01 (2026-11-28 fresh) vs c08 on the champion's re-seeded games: 8k `rpp` -0.0026 (screen fails, not worse: long path opens), fixed mixed 20k `rpp` +0.0195 (SE 0.022, z 0.9; hard tier +0.034, standard +0.007), second-half +15, extinctions 6 vs 8 of 32, LCB -0.023: long path FAIL at its fixed 20k stage, no fresh games played (cost: council, c01 and c08 on 32 20k games, cached for the next challengers) | At 20k the champion trails the council in half of the eval scenarios, not only the hard tier (8k picked `full_sim` and `compound_crisis`): measuring the focus on 20k changes what it trains on. The long path behaves as designed on real games: c01, level at 8k and leaning better at 20k, reaches a 20k verdict and is refused only because its gain is not yet clear |
| E60 | 11-28 | First `ai:train` run under A6: six cycles, no promotion; the long path filters cheaply and its fresh 20k stage refused a narrow fixed-game pass | Session `experiments/runs/2026-11-28_train5h` (5 h budget, patience 4, stopped by patience after 2.13 h at 18:58), all against c08 on its re-seeded fixed games. 8k `rpp` vs c08 per cycle: continue -0.0088 / -0.0339 / +0.0014 (0.72 h for 3), focus +0.0080 / -0.0139 (0.77 h for 2; multipliers `social_tension_pressure` and `underrealm_late_gauntlet` 2.0, `warrior_realism_pressure` 1.87), fresh -0.0159 (0.62 h). Four candidates were worse at 8k beyond 1 SE and stopped there (68-79 s, 192,000 planned ticks each). c02 focus: 8k +0.0080 (SE 0.0067, LCB -0.0052; avoidable 14.5 vs 20.8; easy tier +0.039), fixed mixed 20k +0.047 (SE 0.024, LCB +0.00003; second-half +45, extinctions 3 vs 8 of 32), fresh 20k -0.0144 (SE 0.015; second-half -12, extinctions 13 vs 10 of 48): long path FAIL at the fresh stage (cost 1,391 s, 2.75 M planned ticks). c06 continue: 8k +0.0014, fixed 20k +0.021 (SE 0.022, LCB -0.022; extinctions 4 vs 8 of 32): FAIL at the fixed 20k stage (461 s) | Runs of one recipe differ by more than the gate's standard error (continue spans 0.035 in 8k `rpp`, focus 0.022), so one run per kind cannot rank fresh, continue and focus. c08 is hard to beat with the current settings: 21 challengers since its promotion, none passed. The fixed 20k games flatter challengers against c08 (8 extinctions of 32 for c08 vs 2 for the council there), and a fixed-game pass at the edge of the bound did not survive fresh games: A4/A6 confirmation worked as intended |
| E61 | 11-28 | D4 phases 0-1: every long-game extinction is a famine at the population peak, and heavier safety terms in the reward rank players against the long-run goal | Session `experiments/runs/2026-11-28_d4` (`reward_screen.js --record`, the 32 mixed 20k games, seeds 101+: 17 standard + 15 hard; recordings now carry per-decision growth and reserves lever values and per-game scenario, deaths by cause and peak). Second-half mean population / extinctions of 32: council 188 / 2, `gov:2` 138 / 3, E48 r3 198 / 5, c02 focus 204 / 4, c06 223 / 4, c08 225 / 5. Phase 0: extinct games lose 114-205 dwarves to starvation (surviving games 8-24) for every player, council included; a reserve crisis (food or water below 0.5 per dwarf for 300 ticks after tick 4,000) begins at the population peak in every extinct game and in 76-83% of the surviving ones, which then lose 43-57% of their population; extinction follows 6,800-10,100 ticks after onset. Policies hold the growth lever at u 0.91-0.96 before the crisis and 0.84-0.91 after, and lower the reserves lever during it (c08 0.78 -> 0.60); c08's extinctions: `compound_crisis` 2/5, `underrealm_late_gauntlet` 1/5, standard 2/17, peaking earlier than its survivors (tick 7,524 vs 12,019). Phase 1, 6 players, goal second-half population, gamma 0.999 (pair agreement / Kendall tau / discounted agreement from 0, 4, 8, 12k / 8k agreement): current reward (drawdown 1, extinction 2000) 0.854 / 0.60 / 0.885, 0.894, 0.863, 0.758 / 0.875, and it scores c08 level with the council (z -0.09) despite +37 dwarves; extinction 10,000 0.852 / 0.07; drawdown 2 0.798 / 0.07, drawdown 3 0.765 / -0.07; reserves weight 1 0.850 / 0.47, 3 0.825 / 0.33; lighter drawdown 0.5 0.890 / 0.87 / 0.856, 0.863, 0.894, 0.810 / 0.871; `life_2` 0.879 / 0.87. Gamma 0.9995 changes discounted agreement by at most 0.04 and nothing undiscounted | The long-game killer is the overshoot of the game's food capacity, shared by every player; trained policies reach higher peaks (350-370 vs 260) and so crash from higher. Stronger extinction, drawdown or reserve terms would teach the smaller council's play, which is worse on the long-run goal (they invert the player ranking), so no safety-heavier reward goes to training; the lighter drawdown ranks better undiscounted but no better from the starts a critic sees (mean discounted agreement 0.851 vs 0.850), so the reward stays. A longer gamma is not a lever. The policies see food autonomy and distance to peak but barely react at the crisis; the next measurements are on the boom itself (growth lever ceiling) and on the game's carrying capacity |
| E62 | 11-28 | D4 phase 1b: a lower growth-lever ceiling neither tames the boom nor cuts extinctions; tighter growth leans better in the hard worlds and worse in the standard one | Session `experiments/runs/2026-11-28_d4/ceiling` (c08 on the same 32 mixed 20k games as E61, `--set ai.levers.definitions.growth.high` 0.45 and 0.35 instead of 0.6; default 0.25, so c08's u about 0.8 maps to 0.55 / 0.42 / 0.33 annual growth). Second-half population / extinctions / peak / starvation per game / avoidable / `rpp`: 0.6 224.5 / 5 / 351 / 32.3 / 67.5 / 0.165; 0.45 231.1 / 5 / 360 / 41.8 / 74.3 / 0.173; 0.35 223.6 / 4 / 323 / 22.2 / 49.2 / 0.172; council 187.8 / 2 / 260 / 16.1 / 58.2 / 0.163. Paired vs 0.6: 0.45 second-half +6.5 (SE 18.3), 0.35 -0.9 (SE 18.1), extinctions +0 and -1 of 32, `rpp` +0.008 / +0.007 (SE 0.021). By tier, 0.35 vs 0.6: hard (15 games) second-half +28.1 (SE 22.8, z 1.2), extinctions 1 vs 3, starvation -34.3 (z -1.6); standard (17) -26.5 (SE 26.5), extinctions 3 vs 2. c08's mean growth u per scenario: standard 0.80, `compound_crisis` 0.69, `underrealm_late_gauntlet` 0.77, `full_sim` 0.90 | The ceiling is not the brake: at 0.45 the peak does not move (births are limited by other gates first), and at 0.35 the overall outcome is level because what the hard worlds gain the standard world loses. The right growth depends on the world, which is a state-dependent choice for the policy (already slightly lower in `compound_crisis`), not a global cap. Not adopted; the lever range stays 0.1-0.6 |
| E63 | 11-29 | D6 study: colonies keep breeding into empty stores, and the boom cohort then ages out; stricter birth rules help the council a little and cost the trained champion a lot | Session `experiments/runs/2026-11-28_d6` (council and c08 on the 32 mixed 20k games, 250-tick samples; `challenge_probe` samples now carry `children` and the food/water source ratio, output verified identical; its stock in/out flows include storage transfers and are not a production measure). Diagnosis: births concentrate in the 4,000 ticks before the peak (council 175, c08 227; 39-70 in the 4,000 after) and the population keeps growing 1,250-4,500 ticks after reserves fall below 0.25 per dwarf; children are 2% of the colony at the peak (adult at 150 ticks); in the 4,000 ticks after the peak survivors lose 55 (council) / 89 (c08) dwarves, mostly old age (113-153 deaths) with births held down by the reserve factor, and extinct games add 57-115 starvation deaths. Variants (`--set`, paired vs the current rules; second-half population / extinctions of 32 / starvation per game / `rpp`): council: `resourcePerCapita` 3 195 (+7.5, z 0.5) / 1 vs 2 / 7.8 vs 16.1 / 0.180 vs 0.163 (z 1.0; hard tier -11.3, z -1.9); `resourcePerCapita` 4 164 (-23.4, z -1.4) / 0 / 2.3 (z -1.9) / 0.168 (hard -33.9, z -2.1); `softCap` 450 200 (+13.1) / 2 / 17.5 / 0.165, avoidable +16.3 (z 1.5). c08: `resourcePerCapita` 3 189 (-34.5, z -2.3; standard -49.6, z -3.0) / 5 vs 5; `resourcePerCapita` 4 180 (-43.5, z -2.2) / 4, avoidable -27.5 (z -1.9); `softCap` 450 181 (-42.6, z -2.1; standard -97.6, z -5.6, hard +19.8) / 6, `rpp` -0.038 (z -1.9) | The boom-and-famine cycle is a lag in the birth rule: births follow stocks, so the colony overshoots into empty stores, and the boom cohort later ages out together while low reserves hold births down. Asking more reserve per dwarf before a birth (3 instead of 2) is the only variant that helps the council without shrinking it (fewer starvations and extinctions, `rpp` +0.016, none significant at 32 games); 4 trades population for safety; a lower soft cap stops births right at a trained colony's size and lets it age out (c08 standard -98). Every variant costs c08 30-45 dwarves with no fewer extinctions: the champion is tuned to the current rules, so a game change can only be judged after retraining. No game change adopted |
| E64 | 11-29 | G0: production ledger built; real consumption is 1.2x (food) and 1.6x (drink) the theoretical need, per-dwarf supply falls as the colony grows, break-even comes before the peak, and house storage ping-pongs | `src/simulation/production_ledger.js` (game unchanged: `sim_fingerprint --ignore production` IDENTICAL, ledger on/off contract identical, books balance with no unnamed food inflow, `npm test` PASS). Measurement: 32 mixed 20k games (council, c08, session `experiments/runs/2026-11-29_g0`) and 8 standard council games with 250-tick book snapshots. (1) Sufficiency as built (one-year average, theoretical need) is above 1 at the reserve crisis (council 1.07, c08 1.06) and leads it by >= 1,000 ticks in 0/26 and 1/24 crisis games: the G0 pass criterion fails. (2) Actual eating / theoretical need: food 1.21, drink 1.58 (beer counted by relief): a whole unit is eaten at hunger 0.31 (relief 0.37) or thirst 0.22 (relief 0.40), and relief below zero is lost. Per dwarf per 1,000 ticks: food eaten 5.6, drink 4.6 with beer and 10.7 once beer runs out (brewing 1.22 -> 0.23 from growth to decline). (3) Food supply per dwarf per 1,000 ticks, growth / pre-peak / peak / decline: 9.2 / 7.3 / 6.0 / 6.3 (merchants 1.52 -> 0.02, camps 2.12 -> 0.61, fields 3.35 -> 2.08 with at most 14, terrain and pasture 2.1 -> 3.2); food uses 7.8 / 7.3 / 6.2 / 6.1: supply meets uses before the peak while the stock-driven birth rule still sees about one unit per dwarf in store. Drink at the peak: supply 8.8 vs eaten 8.8. (4) Honest variants (need = actual uses, windows 250-800 ticks) sit at 0.7-0.9 at the crisis but lead it by a median of 250-750 ticks with 4-7 of 8 games alarmed without a crisis within 4,000 ticks; marginal supply per extra dwarf falls below consumption per dwarf 4,000-10,000 ticks before every crisis and in every game. (5) House storage ping-pong: below target, `updateHouseStorage` stores (up to the whole stock) and releases on alternate ticks (`src/simulation/resources.js` 250-264), so stock-based rules and features read a stock that flickers by up to the full house capacity every other tick (+/- 10 units at 220 in store in a traced game), and gross storage flows reach 25-200 units per dwarf per 1,000 ticks | There is no sharp early warning to build a birth rule on: colonies live near break-even for thousands of ticks while external and capped sources stop scaling with population, and the squeeze is gradual. The theoretical-need formula (also behind the `foodAutonomy` and `waterAutonomy` features) understates real consumption by a fifth to a half, and the storage ping-pong adds noise to every stock signal. Before G1 the measurements must rest on real consumption, the storage defect must be understood (and fixed as a measured game change), and the analysis widened to the mixed set and c08 (8 standard council games so far for the books) |
| E65 | 11-29 | G0b: the effective-relief need explains real eating, the house-storage ping-pong holds colonies back by 35-54 dwarves, and food capacity is labor on wild land plus capped fields, with external sources fading to 4-18% at the peak | Session `experiments/runs/2026-11-29_g0b` (council and c08 reference on the 32 mixed 20k games, 250-tick samples with ledger books and house stores; ledger need now population x decay x pace / min(relief, threshold), meals and beer converted by effective relief; game unchanged: fingerprint IDENTICAL, `npm test` PASS). (1) Eating per dwarf-tick / effective-relief need at pace 1: council food 1.11, drink 1.07; c08 1.12, 1.07 (the rest is the need-pace multiplier; with the pace, books match within 3%, E64 games). (2) `structures.house.storage.prestoreBelowTarget` false (new switch, default true = today), paired vs today: council second-half 187 -> 241 (+53.6, z 2.9), `rpp` +0.036 (z 2.0), avoidable +18.3 (z 1.6), extinctions 2 vs 2, starvation -1.8; c08 224 -> 259 (+35.3, z 1.6), `rpp` +0.034 (z 1.3), avoidable +13.0, extinctions 6 vs 5, starvation +11.3 (z 0.5); food moved into houses 73 -> 1 unit per dwarf per 1,000 ticks. (3) Food supply per dwarf per 1,000 ticks, growth -> peak, council standard: fixed (merchants, camps, events) 2.90 -> 0.68, capped (fields, wells) 3.90 -> 2.42, labor (wild land, pasture, hunts) 1.87 -> 2.97, total 8.67 -> 6.08 vs used 7.72 -> 6.28; fixed share at growth / peak: standard 33% / 11%, `compound_crisis` 46% / 18%, `underrealm_late_gauntlet` 40% / 10%, `full_sim` 23% / 17%; c08 leans more on labor (standard peak 4.30 of 6.32, fixed 4%). Peak populations (council / c08): standard 294 / 421, `compound_crisis` 154 / 175, gauntlet 319 / 377, `full_sim` 103 / 133; hard worlds use 8-11 food per dwarf per 1,000 ticks against 6-7 in the standard world (need pace). Drink supply runs about 5% above drinking in every phase | The storage ping-pong is a real defect with a large effect (a flickering stock throttles births and work): its fix belongs to game v2 (V0c) and changes the baseline every later number is compared with. The carrying capacity today is set by wild land worked by labor plus the 14-field cap, with merchants and camps a large share only while the colony is small: the v2 economy (fields by the map, herding, lodges, rare food trade) replaces exactly these parts. Eating without waste (V0b) lowers food use by about a sixth and drink by about a third, so v2 yields are calibrated on the effective-relief need. Calibration anchors for v2: peak per-dwarf supply 6-9 food per 1,000 ticks, peak sizes 100-420 depending on the world |
| E66 | 11-29 | V0 foundations built behind switches (game unchanged by default): random streams per system pair games better but only modestly, fractional portions remove the eating waste, map layers in place | Session `experiments/runs/2026-11-29_g0b` (council and c08 reference, 32 mixed 20k games, with and without `simulation.randomStreams`). Default config: `sim_fingerprint` IDENTICAL, `npm test` PASS (core contracts 27: streams deterministic, resumable from a v8 copy, one outer draw per game, weather unchanged by different lever choices with streams on vs 657 of 1,200 weather ticks moved with one shared stream; fractional portions; map layers). Pairing council vs c08, one shared stream -> a stream per system: per-seed correlation second-half population 0.69 -> 0.79, 4k population 0.51 -> 0.75, `rpp` 0.52 -> 0.63, final population 0.54 -> 0.63; paired SE second-half 19.0 -> 17.4, `rpp` 0.0210 -> 0.0194 (about -8%); levels unchanged within noise (council 187 -> 178, c08 224 -> 211, extinctions 2 and 5 both ways). Fractional portions (4,000 ticks, seed 202): food eaten / nominal need 1.27 -> 1.01, drink 1.36 -> 1.05. Timing with the V0 switches on: no slowdown (0.47-0.54 vs 0.52-0.70 ms per tick, warm-up noise). Finding for V8: realised food production follows the stock targets, so its ratio to need stays near 1 whatever the land could give; the birth rule must read potential capacity | Streams are kept for v2 (cheap, exact resume, isolation of new systems), but they cut the paired SE by about 8%, not the large gain D14 hoped for: colonies that decide differently diverge in state, and that divergence, not the random draws, dominates the 20k spread. The v2 birth rule is redesigned on potential capacity (V8 text updated) |
| E67 | 11-29 | v2 calibration 1: the council grows like today's at 8k, settles at about twice today's long-game size with far steadier games, food mostly from fields and herds | Session `experiments/runs/2026-11-29_calib` (`calib.js`: council on 16 standard games, seeds 101 x i, through `challenge_probe`). Today's game: 8k final 207, second-half 162; 20k second-half 212 (CV 0.54), 0 extinctions, avoidable 49, food from fields 46%, camps 16%, foraging 25%, pasture 10%. v2 profile before calibration: 8k final 82 (0.39x today; biology too slow). Fertility (cooldown 300, base chance 0.005): 8k final 235 (1.14x). Foraging yield 0.5 and planners at 150% (fields) and 40% (herds): 8k final 249, second-half 141; 20k second-half 508 (CV 0.15), 0 extinctions, starvation 23, disease 206, avoidable 306, food fields 50%, farms 31%, foraging 17%, merchants and camps 1%. Counting only 35% of free land changed nothing (494): once tilled, free land counts in full, so total farmable land within reach sets the size, and outposts add land. Farming reach 11 and milder disease (outbreak chance 0.06, spread 0.02): second-half 531, disease 47, avoidable 136. At most 2 outposts once each settlement holds 120: second-half 432 (CV 0.39), 1 extinction of 16, starvation 18, disease 33, avoidable 109, food fields 43%, farms 23%, foraging 30% | The v2 colony meets the 8k size anchor (0.7-1.5x today) and no longer runs the boom-famine cycle: its long game is steadier (CV 0.15 before the outpost cap) and fed by its own land. Its long-game size is set by farmable land within reach and by outposts, so the outpost rules are the size control; disease grows with crowding and needed taming. Calibration 1 goes into the profile; the G1-M acceptance measurement decides, on more games and worlds, whether the single extinction and the higher avoidable deaths are noise or a fault |
| E68 | 11-29 | G1-M acceptance of v2 (calibration 1): standard worlds far better, hard worlds collapse, and poor lever play beats the council: not accepted | Session `experiments/runs/2026-11-29_accept` (`accept.js`, `analyse.js`; scorecard horizons: mixed 20k set, 32 games = 17 standard + 5 each of `compound_crisis`, `underrealm_late_gauntlet`, `full_sim`; 8k eval plan, 24 games; players: council and the new probe lever players `random_levers`, `neglect_levers` = few providers, no winter reserve, bold families, no sanitation, overhunting, clear-cutting). Today vs v2 council at 20k: second-half population 187 vs 321, extinctions 2 vs 7, starvation 16.1 vs 33.5, drawdown 0.353 vs 0.294, `rpp` 0.163 vs 0.169, food from trade 18.0% vs 5.4%, CV 0.62 both; 8k final 169 vs 230 (1.36x). By world, v2 council: standard 432 (0 extinctions, starvation 3; today 224, 2, 20), late gauntlet 396 (1 extinction), `compound_crisis` 68 (4 of 5 extinct, starvation 124; today 98, 0), `full_sim` 122 (2 of 5 extinct). Lever players in v2: `random_levers` 439, `neglect_levers` 506 with starvation 57 and 101 and avoidable deaths 246 and 481, but higher `rpp` (0.224, 0.223) than the council; today the council leads both (`rpp` +0.054 and +0.097, second-half +41 and +82). Criteria: extinctions FAIL, starvation FAIL, drawdown PASS, skill headroom FAIL (inverted: -32% to -57% of the council), world variety PASS (CV 0.62), trade share PASS, 8k size PASS | Not accepted. The v2 economy works in the standard world (twice the colony, no famine) but two faults remain: (1) the council's prudent-family rule and the prosperity floor 0.05 let births stop for years where land capacity is small (the hard scenarios), so colonies age out, the E52 trap in a new form; bold play keeps breeding and survives on foraging; (2) the capacity counts only the land, so the throttle bites below what foraging and trade can feed, and the population-weighted reward then pays bold play despite 3-5x the avoidable deaths. Calibration 2 targets both before any training |
| E69 | 11-29 | G1 calibration 2, part 1: the old job logic starved hard worlds of houses; a v2 work plan removes every extinction on the mixed set | Session `experiments/runs/2026-11-29_accept2` (mixed 20k set, 32 games, v2 council). Calibration 2 retune (prosperity floor 0.12, `forageCap` 0.3 of need for foraging and trade in the capacity, council family prudence only in outbreaks): 5 extinctions, starvation 41.8. Trace of the `compound_crisis` births stop (seeds 118/119): 12 founders, zero houses for the whole game, death by old age near tick 7,100: builders held by endless mine stations, brewers of any caste held by brewmasterMin 4, a stock-ratio emergency blocking every build. Caste fix in the old path (builders build, delvers mine, only builders brew): extinctions 7 -> 3, starvation 70.7. Inventory of the old rules still active under v2 (roles beside castes, endless stations that keep workers without output, fresh-stock signals blind to provisions, builds without need before houses and v2 construction, three well planners, an early return that skipped mine work): replaced under castes by `src/simulation/work_plan.js` (`workPlan.enabled`, v2 profile): one hunger signal (the caste levy), houses for the people to come first, then v2 construction, logging camps and mines in `shiftTicks` 200 shifts that end when inputs are gone, brewing and surplus builds only when food and water are safe and wood/stone above 0.6 of target, guards gather in peacetime. Result: extinctions 0 (today 2), starvation 41.9 (today 16.1), avoidable 227.5 (today 58.2), second-half population 469 (today 187); per dwarf starvation 0.089 vs 0.086. Spare builders and guards foraging when food is short: starvation unchanged (41.9), so the remaining famines are not idle hands. Default game `sim_fingerprint` IDENTICAL, `npm test` PASS (43 core cases, new work-plan contract) | Work plan adopted for v2. The rest of the old logic still active under v2 (house storage hidden from every hunger signal, trade counted as own supply, birth cost blind to provisions, terrain-cooldown bypass, scattered stock-ratio gates, raid defense and warriors outside the castes, yield bonuses only on foraging, ventures never opened by the council) is aligned next, before G1-M |
| E70 | 11-29 | G1 calibration 2, part 2: old logic aligned with v2, births follow real supply, real rivers; G1-M still not accepted (famine in hard worlds, council no better than random levers) | Session `experiments/runs/2026-11-29_accept2` (frozen copy for the final run; mixed 20k set and 8k eval plan, players council, `random_levers`, `neglect_levers`; base rows from E68). Inventory of old logic still active under v2 (subagent audit, verified in code) and a config read trace of five v2 and five old games on the same worlds (285 values read only by the old game; the release cleanup list is in plan G). Alignment (v2 profile): no house stores, no gathering past the land's regrowth, one food spoilage model, outside food out of own supply, provisions count as food in store everywhere, guards at the centre of raid defense and the Warrior League, colony yield bonuses on all food work (`foodWork`, 0.5-1.5), council ventures and neutral restrained biases, castes replace roles, observation 93 features. First full run: extinctions 2, starvation 159.0, second-half population 350 (part 1: 0, 41.9, 466). One-at-a-time ablation (20k council): house stores back 190.2, trade back in own supply 181.0, gathering past regrowth back 67.0 (4 extinctions): the colonies had lived on food from nothing, and births followed land that could be farmed. Trace of standard world 103: food sufficiency 0.84-0.92 from tick 5,000 while population rose 91 -> 260, then 104 starvation deaths in 1,000 ticks. Fixes: births capped by real supply (`demography.prosperity.realized`: ledger sufficiency plus the store term, beside the land potential; world 103 no starvation to 16k); finite deep ore veins (`underrealm.economy.veins`, decided with the user: surface mines stay as they are); water from the nearest ready source with wells only where no river or lake lies within 8 steps (`resources.nearestSource`, `waterWorks.minSourceDistance`; lakes stay drinking sources, decided with the user after lakes-only exclusion killed every colony of thirst); terrain fix: the generator turned rivers into chains of 3x3 ponds (a pond overwrote the river course), 2-12 river tiles a map against 150-360 lake tiles; with `display.terrain.valley.riverOverLake` the course stays river (92-283 river tiles, 18-152 lake tiles on 15 worlds). Final run: 20k council extinctions 2 (today 2), starvation 90.6 (16.1), drawdown 0.314 (0.353), second-half population 395 (187), `rpp` 0.208 (0.163), trade 1.7%; random levers 1 / 165.2 / 415 / 0.194; neglect 5 / 322.1 / 308 / 0.079. Famine by scenario (council): standard 64 (4 of 17 games), `compound_crisis` 236 (5 of 5, 2 extinctions), `full_sim` 109 (4 of 5), gauntlet 17. Criteria: extinctions PASS, starvation FAIL, drawdown PASS, headroom `rpp` vs neglect PASS (62% of council vs 59%), vs random FAIL (7% vs 33%), population headroom FAIL (random -5%, neglect 22% vs 44%), world variety PASS (CV 0.48), trade PASS, 8k size PASS (1.36x). Default game `sim_fingerprint` IDENTICAL, `npm test` PASS (44 core cases) | Not accepted. Neglect is punished harder than today, but the council's rules are no better than lever values drawn at random (which average near the defaults), and famine remains where needs and raids are harsh. Next: what starves the four standard famine games and the hard tier under the v2 economy, and a council whose lever rules beat the defaults |
| E71 | 11-29 | G1 calibration 3: the famines were mostly thirst behind a dishonest drink supply and birth waves from children counted as half eaters; G1-M revised for learnability passes 8 of 9 | Session `experiments/runs/2026-11-29_accept2` (final run from a frozen copy in `e71_final/`; mixed 20k set and 8k eval plan; players council, `random_levers`, `neglect_levers`; base rows from E68). Traces (standard 105, `compound_crisis` 121, `full_sim` 128): the 'starvation' deaths were mostly thirst (hunger flat at 0.27, water stock at 0, thirst 0.4-0.6, food in store) while the ledger's drink sufficiency read 1.05-1.5: it counted beer as water supply although dwarves drink their water and beer on top (window 15,000-17,300: water drunk = need, beer +39%), and kept the brewing water in the supply; water is fetched on demand, so its measured supply follows consumption and is no capacity signal. Births came in waves: the one-year supply swings +/-40% around the autumn harvest (297 births in 1,000 ticks), the store term lifted the realized supply while harvests fell short (pop 177 -> 593 at sufficiency 0.84-0.94), the floor kept births going over capacity, and need counted children at 0.4 so capacity was judged on today's eaters, not tomorrow's adults. `full_sim` 128: two drought years (climate 0.62, 0.53) cut every harvest by the same factor, irrigated or not. Fixes (v2 profile): honest drink supply (`resources.productionLedger.honestDrink`); water judged by months in store for the levy and the safe test, by land capacity for births; brewing only while water capacity >= 1.2 x need, brewery shifts end when water runs low; stores add to the realized term only once harvests meet the need; births read a three-year real supply (`realizedTicks` 2400), plan on the future need (`futureNeed`: every child counted as an adult), and stop below 0.8 of capacity (`floorFadeBelow`), a limit the family lever cannot lift (review fix: at capacity 0.75 the bold lever gave prosperity 0.147); the demography record is refreshed every tick (review fix: it froze while no couple could breed); irrigated fields ride out droughts (`agriculture.irrigation.buffersWeather`: weather and climate hit only the rain-fed share); council v2.1 on slow signals (providers never below default, winter reserves above default, prudence only in outbreaks) and the new observation feature `slowFoodSupply` (94 features). Intermediate mixed checks (council): before the fixes 2 extinctions, starvation 90.6; with honest drink and stores 0 / 47.8 / drawdown 0.200 / `rpp` 0.235. Final run, 20k: council extinctions 2 (today 2), starvation 29.3 (16.1), avoidable 144.9 (58.2), drawdown 0.229 (0.353), second-half population 356 (187), `rpp` 0.199 (0.163), trade 1.6%; random levers 2 / 48.7 / 182.3 / 0.253 / 385 / 0.206; neglect 3 / 184.4 / 363.9 / 0.401 / 332 / 0.134. 8k: council final 193 (today 169, 1.14x), starvation 2.1, `rpp` 0.096. Revised G1-M: extinctions PASS, drawdown PASS, council leads neglect in `rpp` PASS (+0.065, z 3.82), in second-half population FAIL (+23.9, z 1.53), random play does not beat the council in `rpp` PASS (-0.007, z -1.19), variety PASS (CV 0.48), trade PASS, 8k size PASS. Default game `sim_fingerprint` IDENTICAL, `npm test` PASS (44 core cases) | Poor play costs in reward and lives (neglect: 6x the starvation, 2.5x the avoidable deaths, `rpp` -33%), not much in head count: a bold family lever refills what neglect kills. The prudent council grows less than random lever values. Decision on the release with the user |
| E72 | 11-29 | Reward screen on the released v2: the outcome reward ranks players exactly like the long-game population; kept unchanged | `experiments/reward_screen.js`, session `experiments/runs/2026-11-29_reward_v2`: 5 players x 32 games (scorecard 20k mixed set), council (second-half population 357, 3 extinctions), c08 played in v2 (349, 3), `neglect` job weights (341, 6), `neglect_levers` (330, 3), `random_levers` (381, 2). Recorded reward (drawdown 1, extinction 2,000): same-seed pair agreement with the second-half population 0.818, Kendall tau of player means 1.00, mid-game starts 0.777 / 0.796 / 0.828 / 0.799 (0, 4k, 8k, 12k), 8k check 0.877. Variants: heavier reserves 0.740 / tau 0.40 (res 3) and 0.777 (res 1); stronger drawdown 0.724-0.771; life 2 variants 0.821-0.828 (tau 1.00, 8k 0.902); square-root population 0.708 | The reward is sound for v2: no stock overweighting at the current weights (the seed-202 gap of the c08 comparison was one game). Variants within about one point of agreement are noise; no change. Next: v2 snapshot bank, preflight, four fresh replicates against the council (G4), then G6-M |
| E73 | 11-29 | First v2 training: the models learn, then learn to live on the edge (births at the maximum, deaths offset by the boom); the reward valued a birth above an avoidable death; deaths weight 2 -> 10 | Session `experiments/runs/2026-11-29_g4_v2`, v2 bank (48 games, 911 snapshots, 588 MB). Pilot (one replicate, 480 + 16 episodes, 10 min of training): explained variance 0.51 -> 0.88, KL ~0.013, entropy flat; levers moved sensibly (winter 0.74, guards and research 0.62); 8k vs council: population +4.6 (z 0.57), `rpp` -0.002, avoidable 12.5. Full recipe, two replicates (41 and 48 min, explained variance 0.93 / 0.96): r1 8k population +32.9 (z 2.55), second-half +15.7 (z 2.52), `rpp` -0.005, avoidable +7.7 (z 2.97 worse); 20k second-half 398 vs 358 (+39.9, z 2.76), `rpp` +0.007 (z 0.56), avoidable 163 vs 114 (+49, z 3.6 worse), extinctions 4 vs 3; standard worlds +120 dwarves and `rpp` +0.026 (z 2.5), hard worlds 4 extinctions vs 2. r2 (staged, 8k only): population -1.6, second-half -8.8 (z -2.54), avoidable 10.8 vs 13.3, `rpp` -0.004. Both fail the gate. Lever choices on bank states: family 0.83 and 0.84 (births at the maximum in both), providers 0.32 / 0.68, reserves 0.77 / 0.71, winter 0.38 / 0.45, hunting 0.76 / 0.77. Deaths of r1 vs council on the 20k games (per game): starvation and thirst 88.6 vs 50.6, disease 86.5 vs 49.5, raids 68.5 vs 57; standard worlds disease 121 vs 65, hard worlds starvation 146 vs 90; population +11%, avoidable deaths +53%. Cause in the reward: a dwarf alive earns 0.01 per decision, so a birth that lives 3,000 ticks earns about 3, while an avoidable death cost 2 once. Reward screen with the r1/r2 recordings and a new goal `lives` (second-half population minus avoidable deaths, `experiments/reward_screen.js --goal lives`, decided with the user: every life is to be preserved): council 190, random levers 168, r2 146, neglect 145, r1 144, c08 132, neglect levers -64 (by population alone r1 396 and r2 395 lead). Current reward vs `lives`: pair agreement 0.734, tau 0.33, prefers r1/r2 to the council; deaths 5: 0.802 / 0.71, council +0.4 / +0.8 z; deaths 10: 0.882 / 0.62, council +1.7 / +2.1 z, 8k check 0.836; deaths 20: 0.905 / 0.62, 8k 0.728; deaths 10 + lifetime population term: 0.869 / 0.71, council +1.0 / +1.5 | Deaths weight 10 adopted (`ai.reward.deaths`; drawdown and extinction unchanged): an avoidable death costs more than a new life can earn, so the boom no longer offsets deaths; it aligns the reward with the lives goal and judges the edge-living models below the council without hurting the 8k ranking; deaths 20 distorts the short games, the lifetime variant is longer for no gain. The gate keeps its avoidable-deaths guard; the reward-screen goal for later reward changes is `lives`. Bank rebuilt (its key and its snapshots carry the reward config); two fresh replicates with the new reward |
| E74 | 11-30 | Deaths weight 10 does not change the learned play: the first replicate still lives on the edge, with more avoidable deaths than under deaths 2; the death signal arrives too late for the training horizon | Session `experiments/runs/2026-11-29_g4_v2`, rebuilt bank `18d43cb9512b9a32` (reward deaths 10), recipe `v2-base` (gamma 0.999 at 10 ticks a decision, foundation 1,920 episodes of 2,800 ticks, half from snapshots). `lives_r1` (41 min, explained variance 0.87): 8k vs council (24 games) population 231 vs 195 (+35.9, z 2.74), second-half 142 vs 127 (+14.9, z 2.52), `rpp` 0.0746 vs 0.0765 (z -0.34), avoidable 17.5 vs 13.3 (+4.3, z 1.41); 20k (32 games) second-half 389 vs 358 (+30.9, z 1.82), `rpp` 0.086 vs 0.129 (-0.043, z -1.86), avoidable 193 vs 114 (+79, z 3.48 worse; deaths 2 r1: +49), extinctions 5 vs 3; gate FAIL. Lever choices on bank states (deaths 2 r1 in brackets): family 0.88 (0.83), health 0.35 (0.62), providers 0.21 (0.32), guards 0.85 (0.68), hunting 0.81 (0.76), research 0.73 (0.48), ventures 0.20 (0.24). `lives_r2` stopped during training (decided with the user) | The heavier death cost lowers the models' reward (council `rpp` ahead by z 1.86 at 20k) but not their choices: births stay at the maximum while food and health work fall. The births pay within the 2,800-tick episode, the crowding deaths come years later through the bootstrapped critic (a year is 800 ticks, an episode 3.5 years). Next: a longer training horizon, gamma 0.9995 and 8,000-tick episodes (10 years) in both phases, two replicates overnight on a bank built for 8,000-tick episodes |
| E75 | 11-30 | A longer training horizon changes the learned play: births come down, food and health work go up, avoidable deaths fall to the council's level; no `rpp` gain yet, both replicates fail the gate | Session `experiments/runs/2026-11-29_g4_v2`, name `horizon`: recipe `v2-base` with gamma 0.9995 and 8,000-tick episodes in both phases (`--set`, config unchanged), bank `6e9fddde59ea5a54` rebuilt for 8,000-tick episodes (48 games), reward deaths 10. Training 128 and 127 min (explained variance 0.92 / 0.93, KL 0.024 / 0.028, clip 0.34 / 0.40, 4-5 early epoch stops). `horizon_r1`: 8k vs council population 140 vs 195 (-55.1, z -3.89), second-half 98 vs 127 (z -4.15), `rpp` -0.0045 (z -0.79), avoidable 7.2 vs 13.3 (z -2.22, better); 20k population 444 vs 371 (+72.2, z 2.62), second-half 408 vs 358 (+50.4, z 4.62, 29 of 32 wins), `rpp` -0.0065 (z -0.38), avoidable 136 vs 114 (+21.6, z 1.32), extinctions 1 vs 3. `horizon_r2`: 8k population -2.0 (z -0.18), `rpp` +0.0045 (z 0.91), avoidable 8.8 (z -1.99, better); 20k second-half -3.0 (z -0.27), `rpp` -0.0043, avoidable 113 vs 114, extinctions 4 vs 3 (hard tier 4 vs 2). Pooled 20k population +30.6 (z 1.38), replicate SD 59. Lever choices (lives_r1 at the short horizon in brackets): family 0.70 / 0.55 (0.88), providers 0.73 / 0.79 (0.21), health 0.72 / 0.45 (0.35), winter 0.63 / 0.76 (0.25), guards 0.55 / 0.33 (0.85), hunting 0.58 / 0.63 (0.81) | The horizon was the missing link: with ten-year episodes the models see the crowding deaths their births cause and stop living on the edge (avoidable deaths at or below the council at 8k, equal or +19% at 20k against +69% before). They are not yet better colony stewards than the council in reward: r1 grows slowly and ends larger, r2 plays like the council. Training cost tripled (2 h a replicate). Next: decided with the user |
| E76 | 11-30 | Continuing `horizon_r1` at the long horizon: the second replicate is the first v2 model level with or ahead of the council on every 20k measure, not by a clear margin; the slow start stays | Session `experiments/runs/2026-11-29_g4_v2`, name `hcont`: two replicates chained from `horizon_r1` (`--from`, bank `0cc203cae8e3df6b` with half the games played by `horizon_r1`), the `ai.training.loop` continue settings (480 episodes, lr 1e-4 -> 5e-5, entropy 0.002, full difficulty) at gamma 0.9995 and 8,000-tick episodes, fresh episodes (`seedBase` 7100); 34-35 min of training each (explained variance 0.94 / 0.95). Judged against `horizon_r1` with the council on the same games (re-seeded from the comparator: 8k seed base 1456352, 20k 1663638). 8k (24 games): council population 179, `rpp` 0.0705, avoidable 12.6; `horizon_r1` 140 / 0.0577 / 8.6, 1 extinction; `hcont_r1` 145 / 0.0729 / 6.6; `hcont_r2` 134 / 0.0707 / 8.1; pooled population vs council -39.4 (z -5.01), replicate SD 8. 20k (32 games): council second-half 356, `rpp` 0.118, avoidable 138, extinctions 2; `horizon_r1` 357 / 0.103 / 133 / 1 (its +50 of E75 did not repeat on these worlds); `hcont_r1` 386 / 0.105 / 151 / 1 (second-half +29 vs `horizon_r1`, z 2.38); `hcont_r2` 366 / 0.130 / 130 / 1 (vs council `rpp` +0.0118 z 0.71, second-half +9.5 z 0.52, avoidable -8 z -0.73; vs `horizon_r1` `rpp` +0.026 z 1.71). Pooled 20k population vs council +11.7 (z 0.43), replicate SD 4. Both fail the gate against `horizon_r1` (`rpp` lower bounds <= 0). Lever choices on the chained bank (`horizon_r1` 0.76 family): family 0.77 / 0.73, providers 0.82 / 0.80, health 0.71 / 0.67, reserves 0.72 / 0.71, winter 0.62 / 0.58, delvers 0.22 / 0.18 | Continuing refines the long-horizon play without changing it: fewer avoidable deaths than the council at 8k and on par at 20k, `hcont_r2` ahead in 20k `rpp`, population and lives, but within noise. The colonies stay smaller for the first ten years (about -40 dwarves at 8k), which keeps the 8k `rpp` level with the council. Single-evaluation gains do not carry to fresh worlds (`horizon_r1`), so promotion keeps its fresh-game confirmation. Next: decided with the user |
| E77 | 11-30 | The slow start of the long-horizon models is a chosen birth restraint, not a bottleneck: the family lever near its minimum from year four in every scenario | Session `experiments/runs/2026-11-30_slow_start` (`trace.js`, `agg.js`): `hcont_r2` and the council on the 24 games of the E76 8k evaluation (seed base 1456352, final population 134 vs 179 as in the scorecard), every 500 ticks the birth funnel (`state.reproductionStats` deltas), demography, housing, castes, stores, jobs and applied lever values. Housing never blocks a conception (0 blocked for both, no dwarf unsheltered), resources almost never (<= 0.2 a tick), food capacity, water capacity and realized supply are equal or higher under the model (capacity 1.18-1.30 vs 1.11-1.24 from tick 4,000; food plus provisions 268-440 vs 206-449). The model sets the family lever at 0.60 / 0.55 in the first two years, then 0.03-0.15 from tick 3,000 (council 0.5); the mean over ticks 3,000-8,000 is 0.01-0.23 in all 12 scenarios. Prosperity falls to 0.29-0.49 (council 0.55-0.87), the mean birth chance to about half (1.25-1.98 vs 2.47-3.85 per thousand), births per 500 ticks 15 vs 27 at the end; births per game 149 vs 197, avoidable deaths per game 13.1 vs 17.8. Other early choices: providers 0.79-0.83 and winter reserves 0.94-0.97 in years 2-4, builders caste 1.7-3.4 vs 5.0-7.5 until tick 3,000 (houses still ahead of need), then delvers 0.72-0.81 and guards 0.16-0.24 from tick 5,000. On the later bank states the same model holds family at 0.73 (E76) | The model trades early growth for lives and stores: about one avoidable death fewer per ten births forgone. The reward makes size costly (deaths 10, reserves per capita, drawdown below the peak) and the long horizon lets the model plan to grow later, which the 8k test cannot see; the 8k `rpp` stays level with the council while the 20k result is level or ahead. No engine or housing limit to fix. Next: decided with the user |
| E78 | 11-30 | The gate moves to the long game and the first v2 champion is promoted: `hcont_r2`, level with the council in reward and lives over 20,000 ticks, larger in population, by the new baseline path | Decided with the user: the early birth restraint of E77 is a sound strategy, and an 8k primary test penalises long-horizon planning. New gate (`ai.evaluation.gate`, `scripts/scorecard.js`): primary horizon 20k (`rpp` delta >= 0.005, LCB z 1 on the fixed games and z 1 on 48 fresh games, two independent tests at about the error rate of one z 1.96 test), guard horizon 8k with guards extinctions and avoidable deaths only (slower early growth allowed), confirmation and pooled guards as before (A4), long path off; council floor (against a champion, `rpp`, second-half population, extinctions and avoidable deaths not worse than the council beyond 1 SE at 20k on the fixed games); baseline path (no champion yet: the same four not worse than the council beyond 1 SE over the fixed and fresh 20k games together, plus the 8k guards, promote the first champion, recorded as path `baseline`). Recipe default now the long horizon (gamma 0.9995, 8,000-tick episodes in both phases, E75). Contracts: unit tests of the non-inferiority, floor and baseline decisions, an E78-layout scorecard smoke (baseline pass, fixed + fresh pooling, registry and `ai:status` text, floor against a policy), the earlier staging, confirmation and long-path smokes kept on the pre-E78 layout; `npm test` PASS. Confirmation (session `experiments/runs/2026-11-30_baseline`, `confirm.js`, through the scorecard cache) and official promotion (`npm run ai:promote`): 20k fixed (32 games): second-half population +39.0 (z 3.14), final +107.9 (z 5.19, 30 of 32 wins), `rpp` +0.0076 (z 0.50), avoidable +15.3 (z 0.99), extinctions 1 vs 3; 20k fresh (48 games, seed base 315919): `rpp` +0.0116 (z 1.02), second-half +8.0 (z 0.77), final +48.0 (z 2.41), avoidable -18.7 (z -1.44), extinctions 2 vs 2; pooled 20k (80 games): `rpp` +0.0100 (z 1.10), second-half +20.4 (z 2.51), extinctions -0.025, avoidable -5.1 (z -0.50); 8k fixed (24): final -60.7, `rpp` -0.0152 (z -1.13), avoidable 8.4 vs 13.3, extinctions 1 vs 0 (`full_sim` seed 100003, where the council ends at 12 dwarves); 8k fresh (48): final -65.6, avoidable -2.2 (z -3.00), extinctions 0 vs 0; pooled 8k guards (72 games): extinctions +0.014 (bound exactly 0, ok), avoidable -3.1 (z -2.57). Screen fails (fixed 20k `rpp` lower bound -0.0076), baseline path PASS; promoted to `models/policy_best.*` | First v2 champion: a patient colony manager that spares lives early and ends larger in the long game, without being clearly better than the council in reward yet. Later candidates must beat it at 20k (fixed and fresh games) and stay above the council floor; the fixed 20k screen is re-seeded from its content. Next: `ai:train` nights against the champion at the long horizon, and longer endgame horizons (40k) as a confirmation once candidates pass |
| E79 | 11-30 | Map clarity: the winter palette kept every terrain in one grey-blue tint (forest and river 1.4 apart); a clear-winter preset and distinct building colours, guarded by a clarity contract | Read-only review (asked by the user: winter looked flat), then a preview with the game renderer (session `experiments/runs/2026-11-30_map_clarity`, seed 202, a 144-dwarf colony at ticks 5,980 and 6,380). Measure: OKLab Delta E x 100 (below 5 hard to tell apart), ANSI 16 colours on a typical dark-terminal palette. Before: winter (`ice_fantasy` preset) mean distance among the seven terrain colours 13.0 (summer 18.7), mean chroma 3.8 (summer 8.0), forest/river 1.4, fertile/lake 3.3, forest/lake 3.7; water lost its blue (chroma 15 and 12 -> 4.5 and 4.1). All seasons: watchtower glyph and colour equal to a road crossing, road = mountain = mine = ruins = ford grey, workshop = lake (0.0), house dark grey (contrast 3.3, 4.4-5.3 from the forest), herd and latrine 2.8-5.5 from land. After (`display.colors.seasonal.presets.clear_winter`, active in the base colours and the `forge_default` theme; `ice_fantasy` kept): winter snow (176,188,198), lilac soil (146,136,162), rose berries (200,140,152), evergreen (86,140,112) / dense (66,116,94), ice-blue river (84,154,222) and lake (96,176,240): mean 16.1, chroma 7.0, closest land/water pair 7.6 -> above 10 after the lake shift; roads clay (172,106,58), houses peach (246,160,120), workshop rust (200,90,60), watchtower gold with glyph `†` (also on towers built before, rendered from the configured glyph), mine steel (226,232,250), ruins lavender-grey (166,160,196), latrine (206,120,206), herd (222,196,170), all truecolor. New contract `scripts/test_map_clarity.js` (in `npm test`): every season, open land / forest / water at least 10 apart and within a group at least 3, 16 gameplay glyphs at least 6 from every terrain colour, contrast at least 3 on a dark terminal, road vs mountain at least 10, watchtower glyph not a road or river glyph; the old palette fails it on 22 checks, the new one passes. `npm test` PASS. Display only: no simulation, reward or training effect (the watchtower glyph stored in new structures changes) | Every season stays readable and the hold stands out from the land; later palette changes must pass the clarity contract. The preview script and images stay in the git-ignored session |
| E80 | 11-30 | Relief worlds: a new terrain generator (world archetypes, crest ranges, traced rivers, rain shadow, marshes, steppe, rock faces), relief drawing and a CP437 symbol table; the no-AI game grows more, the champion trained on the old maps is no longer ahead of the council | Asked by the user (flat triangular mountains, little variety), designed in the study session `experiments/runs/2026-11-30_map_clarity/relief` and decided with the user: marshes slow and unhealthy, steppe dry farmland, rock faces impassable, valley generator kept for the old game. Study on 100 seeds (`metrics.js`): today's maps overlap 0.145 (mean pairwise IoU of mountain masks), 1.2 summits per 100 mountain tiles, 58% of mountain tiles inside solid blocks, 69% of main ranges near vertical, main range centred (x spread 0.12): one recipe per seed (bowl gradient, horizontal spine, central ridge, two blur passes, height thresholds). Ring diagnosis (`rings.js`): ridged noise drew crests along the noise zero lines, closed loops (0.92 enclosed holes per map; 0.18 without ridged noise; 0.04-0.24 with crests along the range axis). Game generator `src/state/relief.js` (`display.terrain.generator: "relief"`, settings `display.terrain.relief`): 8 archetypes by seed weight (great range, twin ranges with a pass, star-shaped lone massif, highland rim, broken hills, basin, canyon plateau with its river and rock walls, lakeland), a secondary range in 35% of worlds, gradient noise in display space (cells twice as tall), one crest per range with summits and saddles along the axis, mountains and hills as quantile shares per archetype, priority-flood drainage with 3-5 rivers from slope heads that join instead of running in parallel and widen into reed marshes in flat hollows, lakes in the deepest hollows (4%, lakeland 8%), wind rain shadow (steppe in the lee), floodplains, forests, groves, berries at forest edges, marshes capped at 4% (lakeland 7%; uncapped up to 12%), rock faces on the steepest 1.5-3% of table-land worlds; pure on (size, seed, settings). Mechanics: marsh walkable with movement delay 1, a water source (water capacity, map-layer water distance, canals), off limits for fields, buildings and settlements, outbreak chance x (1 + 0.5 x share of dwarves within 4 tiles of a marsh); steppe farmable at fertility 0.45 (plain 0.7) and grazed; rock faces not walkable and not buildable. Drawing (`display.terrain.reliefShading`): mountain tiers and snowy peaks by elevation quantiles, pronounced hills, north-west hillshade on mountains, hills and rock faces (mountain colours now truecolor), legend entries for marsh, steppe, rock face and peak; CP437 table: 24 of 61 map glyphs changed (mountain ▲, high hill ∩, marsh τ, steppe ', rock face ⌠, ford ≡, fields ∙ ÷ √ ¬ -, lodge Γ, granary ◘, latrine ○, outpost ⌂, ruins π, watchtower ¡, alchemy δ, beast b, deep hostile g, nemesis ‼, siege x, caravan £, mithril µ), single-tile buildings drawn with the configured glyph. Contracts: map clarity extended (marsh in the water group, steppe in land, rock faces as their own group, every glyph CP437, no shared glyphs beyond armory/temple/arena and the two lift arrows; colours of marsh, rock and winter steppe searched to pass), new `scripts/test_terrain_variety.js` on 80 worlds: all 8 archetypes, overlap 0.041, 0.23 closed rings per map, 5.6 summits per 100 mountain tiles, food (95% of the floor, as the valley generator), pasture, stone and mountain floors, 2-20% water, at least 80% walkable, determinism, valley generator intact. `npm test` PASS. No-AI benchmark (4 seeds x 8,000 ticks, valley vs relief): population 166 -> 199.5 (+20%; seeds +39%, -42% basin world, +98%, +78%), hunger and thirst within 1%, food in store +53%, gate PASS. Champion `g4_v2/hcont_r2` vs council on the 20k fixed games (relief maps): council second-half population 409 (358 on the old maps), avoidable deaths 180 (114), extinctions 2; champion second-half +13.3 (z 1.08), `rpp` -0.0171 (z -0.86), avoidable +39.2 (z 1.68; standard worlds 130 vs 74), extinctions 3 vs 2; on the old maps (E78) second-half +39, `rpp` +0.0076, avoidable +15, extinctions 1 vs 3 | Worlds are varied and readable, and the no-AI colonies grow more. The long game is deadlier on the hard tier (avoidable deaths +58% for the council) and the champion, trained on the old maps, loses its edge: under the council floor it would now fail on avoidable deaths (bound +16 > 0). Next: continuation training of the champion on the relief worlds (`ai:train` nights) before any promotion; the gate and the council floor judge the new maps |
| E81 | 11-30 | Relief continuation night stopped after two cycles: one candidate trades population for lives, the other lives for population; a review then found an observation mismatch between training and play | `ai:train` session `experiments/runs/2026-12-01_relief_train` from the champion on the relief worlds (new chained bank `7c9a895a4cea9222`, 48 council/champion games without scenarios, 902 snapshots). 20k fixed games (32), champion / council: second-half population 379 / 371, `rpp` 0.0531 / 0.0893, avoidable deaths 235 / 174, extinctions 2 / 3. Cycle 1 continue (rep 128): second-half 339 (-40 vs champion, z -3.82), `rpp` 0.0878 (+0.0348, z 2.06, bound +0.018), avoidable 159 (-76, z -3.40), extinctions 2; council floor fails on second-half population (-32.7, bound -17.7). Cycle 2 focus (rep 129; scenario focus underrealm_push x2, wildlife_raid x1.70, social_tension_pressure x1.40): second-half 417 (+37.6, z 2.81), `rpp` 0.0576 (+0.0045, bound -0.0145), avoidable 210 (-24.9, z -1.18), extinctions 3; standard tier +111 population, hard tier -72; council floor fails on `rpp` and avoidable deaths. Cycle 3 stopped at its start by decision. External review (static, confirmed in code): `ai_server.js` observes stock shortages against the fixed `resources.targets` with fresh food only, while game inference and every evaluator use `getStockpileTarget` (base + per-capita) with provisions in food (seed 202 no-AI game: food shortage 0.39 vs 0 at tick 6,000, wood 0.09 vs 0.42 at tick 4,000); the parity test feeds Python the JS vector and cannot see it. Avoidable deaths count hunt and disease in the reward, disease only in the probe summary, neither in the scorecard. The health lever shrinks the capacity of built latrines (30 -> 10 dwarves each) while the council raises it during outbreaks. Under the levy (water below its months threshold) wells and latrines are never assigned. Snapshot resets keep the saved random-stream seed, so the G6 pairing probe's independent branches share their future draws | Both candidates learned from shortage signals they never see in play, which may explain opposite failure modes. Fixes before any further training: observation parity, one avoidable-death definition, health lever on new latrines only, wells and latrines under the levy, fresh stream seed on snapshot resets |
| E82 | 11-30 | Review fixes before training: observation parity on the full vector, one avoidable-death definition, latrines and wells in crises, snapshot futures, bank key | Observation parity: `ai_server.js` built stock shortages against the fixed `resources.targets` with fresh food only; in-game inference and all evaluators use the population-scaled target with provisions as food. Full-vector check (same 24 states of a seed-202 no-AI game saved as snapshots, through `ai_server.js` and `policyForward`, champion layout): 92 of 100 inputs always equal, only the four shortage inputs differ, up to 0.87 (food at tick 8,000: 0.87 in training, 0 in play, provisions in store). Fix: one shared helper `getObservedStockRatios` (`src/ai/observation.js`) used by both; the same check then gives 0 difference on every input. New contract `full_observation_parity` in `scripts/test_recipe_contracts.js` (six snapshots, one with provisions; fails at tick 500 without the fix). The game itself is unchanged (server-only change). Avoidable deaths: the reward counted starvation, raid, deep raid, ruins, hunt, Warrior League and disease; the probe summary left out hunt, the scorecard (gate guards, council floor) left out hunt and disease. Now the probe and the scorecard use the reward's `AVOIDABLE_CAUSES`; scorecard `EVALUATION_VERSION` 3 replays every cached game; contract `avoidable_definition` Health lever: it set the capacity of every standing latrine (30 dwarves at 0, 10 at 1), so the council's outbreak value 0.85 cut sanitation capacity at once (100 dwarves, 4 latrines: deficit 0 -> 1.5); now it only plans latrines (`perLatrineLow`/`High`) and each built latrine serves `health.sanitation.capacityPerLatrine` 20 (the old default-lever value); core contract. Levy: under the caste levy (food or water below `castes.levy.belowMonths`) no v2 construction was assigned, wells and latrines included, so a water crisis could block its own well (core contract reproduces it: planned well, materials, free builders, no water -> no well job); now builders take the `workPlan.levyWorks` providers (`water`, `sanitation`) under the levy. Snapshot futures: a snapshot reset kept the saved random-stream seed, so every training episode and every G6 probe branch from one snapshot drew the same future whatever its episode seed (contract reproduces it); with an episode seed the stream seed is now drawn from it (same seed same future, another seed another future; contract `snapshot_futures`). The G6 pairing probe's unpaired/independent comparisons were invalid. Bank key: the snapshot-bank cache key now includes a digest of `src/`, `ai_server.js` and the bank builder. Measurement (`experiments/runs/2026-11-30_review_fixes`): no-AI benchmark 8 seeds x 20,000 ticks before/after the fixes (worktree at E81): final population 481.9 -> 490.1 (per seed +3 +92 +5 +1 -38 +1 0 +2; seed 707 extinct in both), hunger 0.238 -> 0.239, thirst 0.170 -> 0.166, deaths per game 744 -> 747. Champion `hcont_r2` vs council after the fixes, 20k fixed games (32): council second-half population 420.5, avoidable deaths 264.0 with hunt and disease (179.6 under the old definition in E80, so hunt and disease are about a third of avoidable deaths), extinctions 2; champion second-half +10.9 (z 0.88), `rpp` -0.0286 (z -1.60), avoidable +26.6 (z 1.45), extinctions 3; 8k eval plan: population -59 (z -5.13), avoidable -0.2. `npm test` PASS. | Every v2 policy so far, the champion included, trained on shortage inputs it never sees in play and on snapshot starts with a fixed future; the gate ignored a third of avoidable deaths. The game fixes leave the no-AI colony unchanged within noise. Next: a fresh training night on the fixed stack (fresh and continuation cycles), judged by the gate with the full avoidable-death count |
| E83 | 11-30 | Method fixes after two reviews, and a short PPO study: held lever noise keeps PPO at its clip limit, the normalization lag matters only in the first batches of a fresh run | Fixes (each with a contract that fails without it, `npm test` PASS): `ai_server.js` computes the metrics once per response (240-step golden transcript byte-identical, about 1-2% of a decision's time); the scorecard sums the outcome score on a fixed grid `ai.evaluation.rewardEveryTicks` 10 for every player (identical scores at today's 10-tick cadence; a 5-tick player was summed twice as often), and the grid enters the cache key and the official digest (a `--set` grid no longer reads official games or counts as official); the reward screen records on the gate horizon (it used the 8k guard horizon's plan stretched to 20k); training episode seeds come from a hash of (seed base, replicate, phase, episode) (the additive seeds shared 920 foundation game seeds between consecutive replicates and put all 50 finetune seeds inside the same replicate's foundation; 3 replicates x 1,970 episodes now all distinct, variants of one replicate stay paired); the snapshot bank plays the gate horizon's games (`ai.training.recipe.snapshotBank.plan` `gate`: the 20k mix standard x3, compound_crisis, underrealm_late_gauntlet, full_sim in rotation, full difficulty, endgame on as at the gate; standard games at `ai.evaluation.standardSize` 120 x 40 like the scorecard, 118 x 38 maps instead of 188 x 58; the old bank had no scenario and 25 of 48 games below difficulty 0.7, and training never played the endgame the gate plays); a bank given with `--bank` must carry this run's key; endgame cycle transitions (the state restarts at tick 0 with fresh death counters) no longer stretch the episode limit (played ticks counted by the server), shift bank snapshot ticks (played ticks) or drop the ended cycle's deaths from the deaths term (`rebaseForEndedCycles`, server and probe; contract forces a transition). New trainer diagnostic `nkl`: mean KL between the updated policy on the batch as normalized by the workers and on the same raw inputs with the updated statistics (the shift PPO's approx_kl cannot see). Study (`experiments/runs/2026-11-30_ppo_study`, gate bank `67a1c4c57fdabba2` 890 snapshots): 96 continuation episodes from the champion, lever-noise hold 280 / 28 / 1 decisions, reps 201 and 202 (paired): approx_kl 0.024 / 0.021 / 0.008, clip fraction 0.32 / 0.29 / 0.10, explained variance 0.91 in all, `nkl` 0.0017 / 0.0019 / 0.0018 (7%, 9%, 22% of approx_kl), training reward over the last 30 episodes 143 / 183 / 39, extinctions 3.7% / 2.3% / 2.3%. Fresh pilot (rep 301, 96 episodes, council gate bank `470815e60dadd144`): `nkl` 0.11-0.16 in the first two batches (3-16x approx_kl), below 0.01 from episode 30 and 0.0003 by episode 90, with hold 280 and 1 alike | Held noise works (E41) but every held draw counts as a fresh one in the PPO ratio: a third of the samples are clipped against a tenth with fresh noise, so updates run at the trust-region edge; hold 28 looks like a better trade but needs full replicated runs judged by the gate before any change. The normalization lag is negligible in continuation and dominates only the first ~3 batches of a fresh run (about 1% of a 1,920-episode foundation): no change now. Next: the training night on the fixed stack (gate bank, hashed seeds, full avoidable deaths); a hold 28 vs 280 replicate pair as the first recipe experiment after it |
| E84 | 11-30 | First training after the review fixes: two `ai:train` cycles from the champion on the gate bank; the focus cycle is promoted, ahead of the champion and within the council floor | Session `experiments/runs/2026-11-30_fixed_train` (`--cycles 2 --hours 3`, commit 65b29bf), chained gate bank `9ef3ace8e9282a29` (895 snapshots, 48 games: standard 24, compound_crisis 8, underrealm_late_gauntlet 8, full_sim 8, difficulty 1, endgame on), focus bank `2408b17491705c7f`. 20k fixed games (32), champion / council: second-half population 375 / 381, `rpp` 0.0513 / 0.0848, avoidable deaths 298 / 269, extinctions 2 / 3. Cycle 1 continue (rep 130, 0.94 h; foundation kl 0.0124, ev 0.907, nkl 0.0001): second-half 407 (+32.1, z 3.21), population +47.7 (z 2.18), `rpp` 0.0702 (+0.0189, bound +0.0034), avoidable 313 (+14.5, z 0.68), extinctions 2; standard tier population +77, hard +14; council floor fails on `rpp` (-0.0146, bound -0.0016) and avoidable deaths (+43.4, bound +20.0). Cycle 2 focus (rep 131, 1.63 h; focus underrealm_push x2, social_tension_pressure x1.16, governance_pressure x1.11; foundation kl 0.0174, ev 0.875, nkl 0.0001; finetune kl 0.043, clip 0.44, one early stop): second-half 393 (+18.6, z 1.12), `rpp` 0.0771 (+0.0257, bound +0.0090), avoidable 283 (-15.5, z -0.62), extinctions 2; vs council `rpp` -0.0078, avoidable +13.5, second-half +12, extinctions 2 vs 3, all within one SE: council floor passes. Confirmation on 48 fresh games: `rpp` +0.0372 (bound +0.0232, z 2.66), avoidable -55.7 (z -2.30), extinctions 1 vs 3, population +46 (z 1.65); hard tier `rpp` +0.065, population +90, extinctions 0 vs 2; standard tier level. 8k guards over 72 fixed and fresh games: extinctions equal, avoidable -1.1 (z -0.67), population -9.2 (z -1.81, slower start, allowed by E77) | Promoted by `ai:train` (`fixed_train/c02_focus`, policy sha 11b14c13; old champion `hcont_r2` archived in `models/history/20261130T212915Z_68c74c21`). The first champion trained on observations that match play and a gate-matched bank gains most where the old one was weakest (the hard tier). Still below the council in mean reward at 20k (within noise); next nights continue from the new champion |
| E85 | 12-01 | Worker counts change training speed only, and the speed stops improving at the performance-core count (M4 Pro 12-core: 8 P + 4 E) | Scratch benchmark on this machine (`train_recipe.js --phases foundation`, fresh, 48 episodes of 8,000 ticks, cached council bank): 6 workers 242 s, 8 226 s, 10 229 s, 12 221 s; weights identical in all four (sha 0fc0b6fbba36 without `trainedAt`); 64 episodes of 2,000 ticks: 24 / 20 / 21 / 22 s at 4 / 8 / 10 / 12 workers, identical weights. Evaluation (`challenge_probe`, council, 48 eval-plan games of 4,000 ticks, worker threads): 42.3 s at 4 workers, 37.1 at 8, 35.0 at 10, 37.6 at 12, 35.2 at 14. Bank keys and scorecard cache keys exclude the recipe (checked: the three E84 banks keep their keys) | `"workers": "auto"` with `recipe.autoWorkers` (A8): usable = P + 0.5 x E, training = usable - 1, evaluation = usable, memory and max caps: M4 Pro 12-core 9 / 10, M4 Pro 14-core 11 / 12, M4 6 / 7 (M4 not measured: the rule keeps most games on its 4 performance cores, where the old fixed 7 put three on efficiency cores) |
| E86 | 12-01 | Two-hour `ai:train` from the E84 champion: the continue candidate clearly beats the champion but both stay well below the council on the champion's fixed games | Session `experiments/runs/2026-12-01_train` (`--hours 2`, commit 7f268e0; plan one continue cycle, 1.6 h estimated, 1.25 h used), M4 Pro auto workers 9 / 10. New continue bank `f911dffe8d78b974` (930 snapshots, 48 games, 0.32 h). Cycle 1 continue (rep 132, foundation 480 episodes 2,124 s, kl 0.0166, ev 0.910; finetune 50 episodes kl 0.052, clip 0.44, one early stop). 20k fixed games (32, seed base 1582636 re-seeded from the new champion), candidate / champion / council: second-half population 442 / 414 / 411, `rpp` 0.0932 / 0.0462 / 0.1221, avoidable deaths 306 / 341 / 238, extinctions 2 / 4 / 2. Vs champion: `rpp` +0.0470 (bound +0.0272, z 2.37), second-half +28.5 (z 2.56), population +90 (z 2.91), avoidable -34.9 (z -1.14); hard tier `rpp` +0.062, standard +0.034. Council floor fails: `rpp` -0.0289 (upper bound -0.0042), avoidable +67.4 per game (lower bound +28.5); 8k not played | Not promoted (council floor). On the E84 games the champion sat within one SE of the council (`rpp` 0.077 vs 0.085); on this new fixed set it is far below (0.046 vs 0.122), so the E84 floor pass was partly the luck of one 32-game set. Both champion and candidate still lose more avoidable lives than the council: the next work is fewer avoidable deaths, not more growth |
| E87 | 12-01 | L1: the champion's extra avoidable deaths are a higher death rate, not a larger colony, driven by thirst ("starvation") and disease in years 13-25 of the standard worlds; set A overstates the gap | Session `experiments/runs/2026-12-01_deaths` (`trace_probe.js` = the probe plus the read-only `death_tracker.js`, `run.js`, `agg.js`; rules fixed in step L before any number). Reproduction: set A gives the E86 registry means exactly (champion avoidable 340.59, `rpp` 0.04618; council 238.31, 0.12209; a 6-game smoke identical to the unmodified probe game by game). Avoidable deaths per game, champion / council (paired gap, z): set A 340.6 / 238.3 (+102.3, z 2.82); set B (seed base 2600001) 284.1 / 257.0 (+27.1, z 0.97; `rpp` 0.068 / 0.082, second-half population 375 / 367, extinctions 2 / 4); pooled 64 games 312.3 / 247.7 (+64.7, SE 23.2, z 2.79). By cause (pooled): starvation 134.8 / 94.8 (+39.9, z 2.40, 62% of the gap, driver), disease 99.0 / 71.7 (+27.3, z 2.03, 42%, driver), raid 70.3 / 70.0 (0.0), hunt 1.7 / 3.0 (-1.3, z -5.5), ruins, deep raids and Warrior League near zero; old age 462 / 495. Exposure 6,095 / 6,225 dwarf-years a game (z -0.98): rate part of the gap +70.6 deaths, exposure part -5.9; rate 5.12 / 3.98 per 100 dwarf-years (paired per game +1.34, z 2.88). Phases (per 100 dwarf-years): years 1-5 2.85 / 1.87, 6-12 3.71 / 4.00 (champion better), 13-25 5.44 / 4.03; standard worlds 4.50 / 2.88 (years 13-25 starvation 2.06 / 1.01, disease 1.94 / 1.09), hard worlds 6.14 / 5.76. Starvation victims by the need over 0.9: thirst 115.7 / 81.5 a game, hunger 18.9 / 12.5 (thirst 86% of the starvation gap). Disease victims: fed 93.4 / 68.1 (hungry about 1), frail 54.6 / 41.2, children 34.8 / 26.6; mean sanitation deficit 0.11 / 0.04, outbreak ticks 15.3% / 13.8%, crowding 0.57 / 0.55. Crisis years (>= 5 avoidable per 100 dwarf-years): 5.7 / 4.9 a game, 84% / 77% of avoidable deaths. Pre-crisis vs ordinary lever values: winter 0.50 / 0.67 (council 0.79 / 0.77), hunting 0.51 / 0.59 (0.30 / 0.31), guards 0.38 / 0.36 (0.51 / 0.50), providers 0.53 / 0.57 (0.61 / 0.58), health 0.59 / 0.53 (0.65 / 0.62), family 0.51 / 0.55 (0.47 / 0.49). Levers by phase, champion / council: years 6-12 family 0.21 / 0.48, providers 0.27 / 0.58, health 0.37 / 0.63, guards 0.16 / 0.51, delvers 0.77 / 0.49; years 13-25 winter 0.46 / 0.77, family 0.67 / 0.47, others within 0.1. The E86 candidate is not on this machine | The gap is care, not size: per dwarf-year the champion loses about 30% more lives, mostly to thirst and disease late in standard worlds, while it is ahead in years 6-12. Disease does not follow hunger (victims fed) but goes with a sanitation deficit three times the council's. Set A, the fixed games the champion was promoted against, shows four times set B's gap, so single 32-game sets mislead (as in E86). By the L1 rule the L2 candidates are reserves, providers, winter and family for starvation and health and family for disease; the largest champion-council lever differences in the late game and before crises are winter (lower) and family (higher). Open before L2: whether thirst deaths happen with water in store (access) or with empty stores (supply) |
| E88 | 12-01 | L2: late births are the lever; earlier latrines close the sanitation deficit but save no lives in total; thirst crises are water sources failing large colonies in dry years | Session `experiments/runs/2026-12-01_deaths` (`run_l2.js`, `agg_l2.js`, tracker extended with latrines, infections by stage, time sick and per-season water; design and criteria fixed in step L before any number). Set C: 32 fresh standard worlds (seed base 2700001, endgame on), five plays per world from tick 0 with the same seed (smoke: identical to the champion up to the window, lever applied only inside it), 160 games, 43 min. Champion vs council on set C: avoidable 236.5 / 195.8 (+40.7, z 1.52), disease +38.7 (z 1.91), starvation +12.3 (z 0.62), raid -5.6, `rpp` 0.116 / 0.151, extinctions 2 / 0. `health` at the council's value in years 6-12 (0.62 vs the champion's 0.28): sanitation deficit 0.001 vs 0.092 (z -9.0, mechanism pass), 13.2 vs 11.7 latrines at year 12; avoidable deaths years 6-25 -4.1 (z -0.28), disease years 13-25 -10.7 (z -0.77), `rpp` +0.002: effect fails. `health` = 1 in years 6-12: deficit closed (reach pass), 21.7 latrines; disease years 13-25 -26.3 (z -1.64, infections per 100 dwarf-years 16.4 vs 20.2) but starvation +21.4 (z 1.31), avoidable years 6-25 -4.7 (z -0.22): effect fails. `family` at the council's value in years 13-20 (0.46 vs 0.70): births -66 (z -4.6, mechanism pass); avoidable deaths years 13-25 -37.8 (z -2.35), rate per 100 dwarf-years -0.93 (z -2.36), starvation -19.3 (z -2.40), disease -20.8 (z -1.33; deaths per infection 0.098 vs 0.106, infections -1.4 per 100 dwarf-years), `rpp` +0.027 (z 2.57), second-half population -17.4 (z -2.09), extinctions 1 vs 2: effect passes. Thirst, per season (champion; council alike): 29 seasons with thirst deaths in 32 games (council 21), population in them 356-472 vs 251 in ordinary seasons; in the two seasons before, water produced against need 0.78 / 0.69 (ordinary 1.18), water gatherers per adult 0.52 / 0.59 (ordinary 0.29), water gathered per gatherer-tick 0.012 / 0.009 (ordinary 0.053, -80%), wells 31 (ordinary 15), climate index 0.48 / 0.46 (ordinary 0.54), stock minimum 0; the ledger's one-year supply/need reads 1.05-1.42 in those seasons (it lags the collapse) | `family` in the late game goes to L3: holding births at the council's level from year 13 saves about 38 lives per world over years 13-25 at a lower death rate, with more reward and a smaller colony. Latrines built earlier do not carry to the late disease excess (the hypothesis of E87 loses strength); at the maximum they trade disease for starvation. Thirst crises follow the fixed reading "gatherers rising, delivery per gatherer-tick far below ordinary": the colony's water sources fail under a large population in dry years, with no direct lever (the family lever reaches it through size; starvation -19 in its branch); the lagging ledger signal is a note for the observation, not changed here |
| E89 | 12-01 | Node.js 26 replaces Node 22: V8's `Math.pow` differs in the last digit, the game outcomes on the E86 games do not | `sim_fingerprint` (4 seeds, ticks 1,000 / 4,000 / 8,000) Node 22.12.0 vs 26.14.0: 4 of 12 checkpoints differ (seed 101 t1000, 303 t1000 and t8000, 404 t8000), populations and RNG probes identical everywhere; a full state dump shows the only differences are 1-2 narrative event values per checkpoint in the last digit (`lifecycle.partnership_formed` bond score, `social.mentorship_breakthrough` ratio), e.g. 1.6240750111274636 vs 1.624075011127464, reached through `moraleBonus = 1 + max x Math.pow(ratio, exponent)` in `updateRelationships`. Math check over 200,000 inputs: `Math.pow` and `**` differ in 9.6% of results (max relative difference 2.2e-16, one ulp); exp, log, sqrt, tanh, sin, cos, atan2, log1p, expm1, cbrt and hypot are identical; the game source has 21 `Math.pow` / `**` uses. E86's 20k fixed games (seed base 1582636, 32 games) replayed on Node 26 without caches for the E86 candidate, the champion and the council: all 96 per-game outcomes identical to Node 22 (`rpp` 0.0932 / 0.0462 / 0.1221, avoidable 306 / 341 / 238, extinctions 2 / 4 / 2). `npm test` and `ai:preflight` (trainer parity, two-run determinism) pass on Node 26 | Switch to Node 26 (asked by the user) and pin it: `package.json` `engines.node` `26.x` and `.nvmrc`; `ai:train`, `train_recipe.js` and `scorecard.js` refuse another major; the Python trainer starts `ai_server.js` with the same Node binary (`childEnv`); the Node major enters the snapshot-bank key, the scorecard cache key, the registry entry (`node`) and the benchmark baseline metadata, so the next runs rebuild banks and council games on Node 26 instead of mixing majors. E86's verdict and the champion stand. A one-ulp difference can still flip a comparison in some longer or other game, so results across majors are never mixed |
| E90 | 12-01 | Where the trained policies lose lives: the late-game growth levers, mostly in the standard game; the council's choices on four lever heads close most of the gap | Diagnosis on E86's 20k fixed set (seed base 1582636, 32 games, Node 26), scratch runner over `challenge_probe` `runEpisode` sampling `state.levers.values` every 500 ticks. Avoidable deaths per game council / champion / E86 candidate: 238 / 341 / 306; disease 87 / 121 / 132, starvation 79 / 143 / 99, raids 61 / 67 / 68, others small; per 100 dwarf-years 5.95 / 8.17 / 6.45. By scenario: standard (17 games) 201 / 344 / 334, compound_crisis 191 / 109 / 90 (models better), underrealm_late_gauntlet 351 / 500 / 404, full_sim 301 / 402 / 326. By phase: up to 10k ticks equal or fewer than the council (49.6 / 42.0 / 41.2), from 10k to 20k 189 / 299 / 264. Standard-game population at 10k / 15k / 17.5k / 20k: council 398 / 519 / 460 / 505, champion 336 / 603 / 451 / 435, candidate 285 / 624 / 558 / 529 (later growth, higher peak, then losses); births 1,140 / 1,160 / 1,216. Applied levers after 10k (council / champion / candidate): family 0.47 / 0.70 / 0.80, expansion 0.63 / 0.33 / 0.21, research 0.52 / 0.45 / 0.25, ventures 0.60 / 0.55 / 0.27, winter 0.78 / 0.43 / 0.69, health 0.66 / 0.68 / 0.75; sick share 1.5% / 2.3% / 2.3% with more latrines (31.5 / 37.7 / 38.0). The council also earns more reward (`rpp` 0.1221 vs 0.0932): the policy does not optimize its own reward well on the late game, the reward is not the cause. Counterfactuals, the candidate with lever heads left to the council (paired vs the candidate, 32 games): family only `rpp` +0.0273 (z 1.3), avoidable -25.3 (starvation -33.9, disease +10.1); family, providers, expansion and health `rpp` 0.1236 (+0.0304, z 2.0, level with the council's 0.1221), avoidable 255.5 (-50.2, z -1.9; disease -12.6, starvation -36.4), second-half population 429 (council 411), births -45; standard games avoidable -85.2 (z -2.4) | Diagnosis only, no game or training change; complements E87-E88 (same set A, now with the E86 candidate, which is on this machine). The candidate's gap is the champion's: late-game growth choices in the standard worlds, the reward is not the cause. Leaving lever heads to the council would hide the gap rather than teach it, so the council values are used here only as a counterfactual; the next step stays L3 (training on the deciding window), with the four-lever result as the size of what L3 can recover |
| E91 | 12-01 | Quick look at L3: one continue cycle with 60% of snapshot starts in the 8,000-14,000 window is no better than the same cycle without it (E86); both fail on the council floor | `ai:train --cycles 1` from the champion, session `experiments/runs/2026-12-01_window`, rep 133, Node 26, the E86 continue settings (480 foundation episodes, lr 1e-4 to 5e-5, entropy 0.002, difficultyStart 1) plus `phases.0.snapshotWindow={"fromTick":8000,"toTick":14000,"share":0.6}` (episode snapshot share 0.7); new Node 26 continue bank (48 games, 930 snapshots), 1 h 57 min in all. Gate on E86's fixed 20k set (seed base 1582636, 32 games, outcomes identical across Node majors by E89): candidate / E86 candidate / champion / council `rpp` 0.0892 / 0.0932 / 0.0462 / 0.1221, second-half population 432.0 / 442.2 / 413.7 / 411.0, avoidable deaths 295.1 / 305.7 / 340.6 / 238.3, extinctions 3 / 2 / 4 / 2. Vs the champion `rpp` +0.0430 (SE 0.0192, lower bound 0.0239), avoidable -45.5 (z -1.52); council floor fails on `rpp` (-0.0329, upper bound -0.0110) and avoidable (+56.8, lower bound 17.0); 8k not played. By tier vs the champion: hard `rpp` +0.0687 (E86 +0.0617), standard +0.0204 (E86 +0.0341) | One unreplicated run, so exploratory only: against E86 it trades 10 fewer avoidable deaths for less reward and population, all within one run's noise, and the standard-world gap to the council (the E90 target) is not closed. Not promoted, champion unchanged. It does not answer L3, which keeps its replicated A/B (reps 140-142, set D) and fixed criteria |
| E92 | 12-02 | L3: training on the 8,000-14,000 window does not lower late `family` or avoidable deaths; the knob stays off | Session `experiments/runs/2026-12-02_l3` (`run_l3.sh`, `eval_l3.js`, `analyze_l3.js`, `samestate_l3.js`; design and criteria fixed in step L before any number), Node 26. Six runs from the champion on the same continue bank (`2049a2409556d7b3`, 930 snapshots, 189 in the window): A = loop continue settings, B = A + `snapshotWindow` `{8000, 14000, 0.6}`, reps 140-142, 35-50 min each (00:07-03:55). Set D 20k (48 games, seed base 2800001, endgame on) council / champion / A140-142 / B140-142: avoidable per game 281.2 / 310.0 / 287.8, 281.6, 307.1 / 304.3, 303.8, 286.9; per 100 dwarf-years 5.28 / 5.11 / 5.00, 5.01, 5.91 / 5.62, 5.19, 5.00; `rpp` 0.0967 / 0.0949 / 0.1031, 0.0988, 0.0799 / 0.0898, 0.0965, 0.0880; second-half population 398.7 / 441.5 / 433.0, 421.9, 413.8 / 427.5, 432.1, 409.8; extinctions 2 / 2 / 2, 1, 4 / 4, 1, 3. B - A (arms averaged per game): mechanism `family` years 13-20 -0.016 (SE 0.020, z -0.80): fail; primary avoidable per 100 dwarf-years -0.040 (SE 0.209, z -0.19), replicate pairs +0.617 / +0.176 / -0.913 (1 of 3 lower): fail; guards `rpp` -0.0025 (SE 0.0102) ok, second-half population +0.2 (SE 10.5) ok, extinctions 8 vs 7 fail; 8k (24 eval-plan games, seed base 2900001) extinctions 0.000 (SE 0.035) ok, avoidable +1.9 (SE 1.8) fail. Reported: standard games rate -0.336 (z -1.36), `family` -0.023 (z -0.94), `rpp` +0.0109; hard games rate +0.256 (z 0.77), `rpp` -0.0158. Vs the council `rpp` A -0.0028, B -0.0053, champion -0.0019 (all within 1 SE on set D, unlike E86's set); avoidable A +11.0, B +17.2, champion +28.9 (z 1.30); second-half population A +24.2, B +24.4, champion +42.8. Deaths per game (council / champion / A / B): starvation 108.0 / 128.3 / 114.1 / 116.8, disease 88.1 / 92.0 / 99.9 / 98.2, raids 71.7 / 80.5 / 69.0 / 73.0. `family` by phase (0-5k / 5k-9.6k / years 13-20 / 16k-20k): council 0.49 / 0.49 / 0.46 / 0.45, champion 0.52 / 0.25 / 0.67 / 0.79, A 0.46 / 0.20 / 0.64 / 0.76, B 0.49 / 0.23 / 0.61 / 0.75. Same-state `family` head on the 189 window snapshots (no play): margin (capacity >= 1, 95) A 0.399, B 0.398 (z -0.21); pressure (94) A 0.588, B 0.611 (B - A +0.023, z +3.47); champion 0.434 / 0.622 | L3 fails on its fixed criteria: mechanism, primary and two guards. `snapshotWindow` stays `null` and out of the loop sets; no candidate goes to the gate. Under land pressure B's head even chooses slightly bolder families, so more late states alone do not teach late prudence: the policy sees those states already (E90's gap is not a coverage gap at this budget). On set D the champion and both arms are level with the council in reward, the gap is lives (avoidable, starvation, disease) and the late `family` level (0.6-0.8 against the council's 0.45); the next lever is what the policy is rewarded for in those years, not where it starts |
| E93 | 12-02 | M1 reward screen against `lives2`: higher deaths weights rank players and late states far more like the goal, but no weight passes the fixed council-champion sign criterion | Session `experiments/runs/2026-12-02_m1` (`--record` of 13 players on the 32 games of the configured 20k gate horizon, seed base 101; the scorecard re-seeds its fixed games from the champion, 1582636 for today's, E86), Node 26, 10 workers, about 2 h; `--screen --goal lives --life-weight 2`, gamma 0.9995; `screen_lives2.txt`, `reward_screen.json`; design and criteria fixed in step M before any number). Tool change, measurement only: kebab-case flags map to their camelCase option (`--life-weight` was refused). `lives2` per player: `gov:2` -95, E91 candidate -99, champion -101, B142 -107, council -116, B141 -129, E86 candidate -142, neglect -156, A141 -157, A140 -163, B140 -172, A142 -179, random -226. `recorded` equals `deaths_10_dd1_ext2000` (R). agree20 / tau20 / discounted agreement from 8k / from 12k / agree8 / council-minus-champion z: R 0.861 / 0.62 / 0.849 / 0.834 / 0.783 / +0.09; deaths 15 0.909 / 0.74 / 0.900 / 0.875 / 0.720 / +0.11; 20 0.938 / 0.87 / 0.929 / 0.879 / 0.685 / +0.12; 25 0.954 / 0.90 / 0.935 / 0.880 / 0.650 / +0.12; 30 0.956 / 0.90 / 0.933 / 0.874 / 0.634 / +0.12; 40 0.951 / 0.85 / 0.927 / 0.863 / 0.614 / +0.13. Criteria 1 (agree20 >= 0.881, tau20 >= 0.62) and 2 (8k and 12k discounted agreement >= 0.839 / 0.824) pass from deaths 15 up. Criterion 3 fails for every weight: on these games `lives2` ranks the champion above the council (-100.9 vs -115.7, council - champion -14.8, SE 48.7, z -0.30) while every reward candidate gives the council the higher paired return (z +0.03 to +0.25). Council - champion by component: first-half population +18.8 (SE 4.1, z 4.59), second-half population -21.6 (SE 17.6), avoidable deaths -3.4 (SE 27.2) | M1 fails on its fixed criteria: no deaths weight passes the sign criterion, so the reward stays at deaths 10, M2 does not start and the next step is decided with the user. The failure is a tie read as a sign: both the goal (z -0.30) and every reward (z <= +0.13 at deaths 10-40) put the decisive pair within noise of each other, the reward's lean toward the council comes from the first-half population (the champion's low early `family`), which no deaths weight moves (its z even grows from +0.09 to +0.13). On everything else a deaths weight of 15-30 ranks players, games and late states much closer to `lives2` (agree20 +0.05 to +0.10, tau20 +0.12 to +0.28); the price is a weaker 8k population agreement, reported only |
| E94 | 12-02 | M1b: on E86's set, where `lives2` separates council and champion, every deaths weight keeps the reward's order and deaths 15 passes; M1 passes with deaths 15 | Session `experiments/runs/2026-12-02_m1b` (`--record --seed-base 1582636`, council / champion / E86 candidate, 32 games of the 20k gate horizon, Node 26, 10 workers, 7-9 min per player; `--screen --goal lives --life-weight 2`; `pairs.txt` from a scratch pair script; criterion fixed in M1b before any number). Tool change, measurement only: `reward_screen.js` exports `CANDIDATES`, `stepRewards` and `latePop`. `recorded` reproduces the probe scores (`rpp` 0.1221 / 0.0462 / 0.0932) and equals deaths 10 (R). `lives2` council -66.0, E86 candidate -171.2, champion -268.4 (extinctions 2 / 2 / 4). Paired `lives2`: council - champion +202.3 (SE 74.3, z 2.72, decisive), council - E86 candidate +105.1 (z 1.31, tie), E86 candidate - champion +97.2 (z 1.51, tie). Paired reward z, deaths 10 / 15 / 20 / 25 / 30 / 40: council - champion +3.27 / +3.22 / +3.17 / +3.12 / +3.09 / +3.03 (same sign as `lives2` for every weight); council - E86 candidate +1.17 / +1.35 / +1.44 / +1.50 / +1.54 / +1.59; E86 candidate - champion +2.37 / +2.10 / +1.91 / +1.78 / +1.69 / +1.56 (all same sign). agree20 R 0.927, deaths 15-40 0.979; tau20 1.00 for all; discounted agreement from 8k R 0.865, deaths 15 0.917, 20 0.927, 25 0.917; from 12k R 0.833, 15-30 0.865; agree8 R 0.714, deaths 15 0.648, 25 0.560 | M1 passes with deaths weight 15, the smallest weight that passes E93's agreement criteria and M1b: the decisive pair keeps the `lives2` sign and agree20 rises from 0.927 to 0.979. As stated in M1b, today's reward already orders this set like `lives2`, so M1b shows that a higher weight keeps a clear order, not that it repairs one; the case for the change rests on E93's agreement (agree20 0.861 to 0.909, tau20 0.62 to 0.74, late-start agreement +0.04 to +0.05). The cost, on both sets, is a weaker 8k population agreement (reported only). Next: M2's design is fixed with the user before any training |
| E95 | 12-02 | M2 quick look (exploratory): one replicate trained under deaths 15 does not lower the avoidable death rate; the pre-fixed rule says stop | Session `experiments/runs/2026-12-02_m2` (`quick_m2.sh`: B150 = L3's continue recipe from the champion with `rewardOverrides` `{"deaths": 15}` in both phases, foundation 3,865 s, finetune 61 s, no guardrail stop; set D, 48 games of 20k from seed base 2800001 and 24 of 8k from 2900001, council, champion and L3's A140-142 already played there; Node 26, 10 workers). Rebuilt bank `ca9bbab84a8d5a49`: every snapshot differs from L3's `2049a2409556d7b3` only by the new `rewardOverrides: null` config key (checked field by field on 16 snapshots across games and ticks), the game state is identical. 20k, per game (council / champion / A140 / A141 / A142 / B150): avoidable deaths 281.2 / 310.0 / 287.8 / 281.6 / 307.1 / 267.2; per 100 dwarf-years 5.28 / 5.11 / 5.00 / 5.01 / 5.91 / 5.10; `lives2` -163.6 / -178.6 / -142.5 / -141.4 / -200.4 / -110.8; second-half population 398.7 / 441.5 / 433.0 / 421.9 / 413.8 / 423.6; `rpp` 0.0967 / 0.0949 / 0.1031 / 0.0988 / 0.0799 / 0.1131; extinctions 2 / 2 / 2 / 1 / 4 / 1. B150 - mean(A), paired: rate -0.21 (SE 0.48, z -0.43; against each A replicate +0.10 / +0.09 / -0.81), avoidable deaths -25.0 (z -1.28), `lives2` +50.6 (z 1.36), second-half population +0.7 (z 0.05), `rpp` +0.019 (z 1.52), `family` 13k-20k -0.060 (z -2.30, lower in every phase). Deaths by cause, A mean / B150: starvation 114.1 / 97.0, raid 69.0 / 66.6, disease 99.9 / 94.7, others under 5. Standard games: rate z -2.13, `lives2` z 1.70; hard games: rate z +0.27. 8k: extinctions -0.03 (z -1.00), avoidable deaths +3.9 (SE 1.9, z +2.08). Same-state `family` head (189 window snapshots): B - A -0.002 (z -0.28), margin +0.023 (z 2.84), pressure -0.028 (z -2.47) | Stop by the rule fixed before the run: the rate is z -0.43 (needed <= -1) and 8k avoidable deaths are worse beyond 1 SE; extinctions pass. B150 has fewer avoidable deaths per game, but its colonies also keep fewer families, so deaths per dwarf-year barely move: the death weight bought prudence on births more than better protection, and B150 sits with A140-141, only A142 was worse. One replicate, on a set the A arm was scored on: not a verdict on deaths 15, but no sign worth seven machine hours. The reward stays at deaths 10; the full M2 is not run unless the user decides otherwise; the next step (what the policy sees and controls about deaths) is chosen with the user |
| E96 | 12-02 | N1: only births reach the shared death floor; the care and defence levers do not; thirst deaths come with wells at their cap and water delivery per gatherer collapsing | Session `experiments/runs/2026-12-02_n1` (`run_n1.js` = the probe's `runEpisode` with forced lever heads added to the council's action and a per-season tracker, `run_all.sh`, `analyze_n1.js`; rules fixed in step N before any number), Node 26, 10 workers, 10-16 min per profile. Smoke: the wrapper with no profile, and with a lever forced only from tick 99,999, reproduces L3's council games exactly (4 games). Set D 20k (48 games, seed base 2800001, endgame on), per game P0 council / P1 `family` u 0 from year 13 / P2 `reserves`, `winter`, `providers`, `health` u 1 / P3 = P1 + P2 / P4 `guards` u 1: avoidable deaths 281.2 / 194.4 / 308.7 / 224.4 / 302.1; per 100 dwarf-years 5.28 / 4.10 / 5.42 / 4.47 / 5.75; `lives2` -163.6 / -52.7 / -198.2 / -94.5 / -208.1; second-half population 398.7 / 336.0 / 419.3 / 354.2 / 396.0; `rpp` 0.0967 / 0.1203 / 0.1007 / 0.1206 / 0.0856; births 1,153 / 956 / 1,227 / 1,027 / 1,157; extinctions 2 / 1 / 2 / 1 / 2. Paired against P0: P1 rate -1.18 (-22.4%, z -4.60), avoidable -86.8 (starvation -40.5, disease -32.0, raid -15.5), `lives2` +110.9 (z 3.53), second-half population -62.7 (z -8.21), `rpp` +0.024 (z 2.08); standard rate z -2.48, hard z -4.10. P2 rate +0.15 (z 0.42), `lives2` -34.6, raids +28.8. P3 rate -0.80 (-15.2%, z -2.53), `lives2` +69.1 (z 2.10). P4 rate +0.47 (z 1.51), raids +10.0, starvation +19.6. Seasonal read (P0): starvation victims 4,278 thirst, 882 hunger, 27 both; thirst seasons (82 of 4,741) against ordinary seasons: water produced / need 1.27 / 1.13 but 0.72 in the two seasons before, `potentialWaterPerTick` / need 1.87 / 1.98, wells 35.3 (70% at `waterWorks.maxWells` 40) / 21.2 (29%), water gatherers per dwarf 0.49 / 0.23, water per gatherer-tick 0.022 / 0.057; thirst victims with wells at the cap 3,047, sources short below the cap 260, potential enough 971; in drought weather 1,437; hard games 3,528, standard 750. Disease deaths 4,228 in 651 seasons with 391 dwarves against 258 on average. P3: thirst victims 2,763, 1,543 at the cap | By the rule fixed in N1, the levers reach the floor (P1: -22% rate, z -4.6, `lives2` +111) and the next step is on the policy side. Only births reach it: more gatherers, stores, providers or sanitation (P2) and more guards (P4) leave the rate where it is or raise it, and P3 is weaker than P1 alone, so the care levers cost labor without saving lives. The council plays `family` near 0.47 and the trained policies 0.67-0.79 after year 13 (E92), the opposite of the one lever that works, although today's reward already prefers P1 (`rpp` +0.024). The water read is noted for later game work: thirst deaths happen where wells sit at their cap of 40 and each water gatherer brings in 60% less while `potentialWaterPerTick` still reports almost twice the need, mostly in the hard scenarios. The policy-side design is chosen with the user |
| E97 | 12-02 | Living map, step 1: water motion; lowland relief shading measured and rejected | Asked by the user (simple visual improvements before delicate game work; relief and water chosen). Lowland hillshade (smoothed elevation, north-west light, altitude tint) on plain, fertile, food, pasture, forest, steppe and marsh, measured with the clarity contract's OKLab Delta E x 100 at the shading extremes: at +12% / -15% lightness the closest pair of different terrain groups falls from 10.0 to 1.2 (spring plain in shadow vs lit forest) and a gameplay glyph to 2.7 (ruins on lit winter fertile); a warm-light / cool-shadow OKLab variant stays below 6 for any visible swing (above about 10). Open land and forest differ mostly by lightness, so lowland stays flat; mountains, hills and rock faces keep the E80 shading. Water motion (`display.map_animations`, Options choice `Map animations`, `src/render/water_motion.js`): river tiles brighten and darken in a wave that runs downstream (steps from the high ends of each connected stretch), lakes ripple (two drifting sine fields with per-tile jitter), amplitude 0.16 in 4 levels per side, colour only, driven by the wall-clock presentation time (`renderFrame` option `animationMs` from the game loop), still without a clock (exports, menu atlas); roads, bridges and fords are never shaded or animated (roads on hills were shaded before). Measures: moving water vs other groups at least 9.0 (amplitude 0.3 would keep 8.5, 0.5 fails at 6.5), gameplay glyphs unchanged at 6.3; on seed 222 (150 x 45) 48-73% of water tiles change colour between two frames 200 ms apart; drawing a 200 x 60 grid 1.96 -> 2.48 ms per frame. Contracts in `scripts/test_map_clarity.js`: moving water apart from the other groups (at least 8) and from gameplay glyphs (at least 6) in every season at both extremes, the animated map changes only river and lake colours, same clock same frame, no clock or option off gives the still map, no `Math.random` (amplitude 0.5 and an animated plain both fail it). `sim_fingerprint` IDENTICAL, `npm test` PASS. Display only: no simulation, save, reward or training effect | The water lives and the map stays readable in every frame. Relief on lowland would need a palette that separates land and forest by hue, a larger change left for later |
| E98 | 12-02 | Living map, step 2: weather on the map as particles; weather tints measured and rejected | Asked by the user after a preview (prototype outside the repository on a seed-202 colony at tick 4,000, 43 dwarves): rain cooler and darker, storm darker with slanted gusts, drought warm with a heat haze, cold frosty with snow. Tints checked with the clarity contract (every weather in every season, drought haze and moving water at their extremes, groups at least 8, gameplay glyphs at least 6): the preview tints fail under every weather, at least 39 checks (drought: plain vs forest 4.9, watchtower on steppe 3.5; storm: road on autumn steppe 4.9; rain: ruins on winter plain 4.0). The palette has almost no headroom (farm vs autumn steppe 6.3 before any tint): the largest passing scale of each preview tint is 0.03-0.27, a shift of 0.3-1.5 (invisible); lightness-only tints fail too (-10%: ruins vs winter plain 4.3; +5%: herd vs winter steppe 4.4). Built (`display.weather_effects`, Options choice `Weather on the map`, on by default, `src/render/weather_effects.js`): particles only, in glyphs no map symbol uses: rain `` ` `` (density 0.05, 14 rows/s, slight wind), storm `/` (0.06, 26 rows/s, slant -0.55), drought `^` rising heat (0.025, -1.6 rows/s, wobble), cold `.` snow (0.045, 2.5 rows/s, wobble); positions hashed from particle index and the wall-clock presentation time; drawn on the terrain layer of `buildGridBase` (nodes, buildings and dwarves on top), never on roads, nothing in the Underrealm view, without a clock or with the option off; no flashes. Contracts in `scripts/test_map_clarity.js`: particle glyphs CP437 and owned by no map symbol; on a real world each weather changes cells only into its particle, never a road (an added road row), same clock same frame, nothing without a clock or with the option off, no `Math.random` (a forest glyph for rain and particles drawn over roads both fail it). Drawing a 200 x 60 grid in a storm 2.21 -> 2.22 ms per frame. `sim_fingerprint` IDENTICAL, `npm test` PASS, interactive run with forced rain | The weather the colony lives through is visible on the map without changing any colour the player reads. A tinted sky would need a palette with more room between terrain groups and building colours |
| E99 | 12-02 | P0: no player builds a solid colony; the weak axis is stability, not food; advance stalls at the first champion gate and no game ends a cycle even in 150 years | Session `experiments/runs/2026-12-02_p0` (`run_all.sh`, `run_fair.sh`; tool `experiments/solidity_probe.js`, rules fixed with the user before any number), Node 26, 10 workers. Validity: fingerprint IDENTICAL and `npm test` PASS with the probe hooks and `openTaskCount`; the tracked council and P1 games reproduce E96 exactly (48 of 48 each: deaths by cause and final population); the drink measure counts beer at its relief (0.25 / 0.40 of water) after a first pass that counted it 1:1, set D rerun with identical deaths. Set D (48 games), council / council + E96 P1 / champion `fixed_train/c02_focus`: games solid on the fixed rules 0% / 0% / 0%, with the yearly food and drink reading 13% / 13% / 4%; stability pass 38% / 46% / 8%, avoidable deaths per 100 dwarf-years 5.31 / 4.12 / 5.14 (standard 3.12 / 2.17 / 3.98, hard 7.49 / 6.07 / 6.31), extinctions 2 / 1 / 2, games with a 20% drop 21 / 19 / 24, year-to-year variation 0.121 / 0.092 / 0.147; food produced over need per year 2.14 / 2.17 / 2.11 but 0.66 / 0.67 / 0.64 in the worst season (harvest timing), food months in store at the season low 11.2 / 11.3 / 10.6; drink per year 1.14 / 1.14 / 1.12, worst season 0.78 / 0.81 / 0.75; hungry samples 0.3%, thirsty 0.9% / 0.6% / 0.8%; workforce pass 56% / 52% / 38%, able adults over labor asked 1.00 / 1.03 / 1.02, dependants per adult 0.53 / 0.50 / 0.46, idle 7-9%; advance: depth 1.33 / 1.38 / 1.21, expeditions 10.5 / 12.5 / 7.7 per game with 0.6 / 0.6 / 0.7 won, rooms 0.6, artifacts 0, cycle ends 0 of 48 each, ruins deaths 7.6 / 8.9 / 5.1; second-half population 398 / 336 / 441. Avoidable deaths per 100 dwarf-years by cause (council): starvation 1.70, disease 1.38, raid 1.13, ruins 0.12. Long run (council, 12 games, stop at the first cycle end or 120,000 ticks; drink still counted 1:1): 0 cycle ends, 0 artifacts, depth 1-2 (level 2 at ticks 8,389-27,892), one ruin room each, 3 extinctions (2800007 at 1,881, 2800005 at 91,061, 2800012 at 59,508), rate 8.21 per 100 dwarf-years. One traced standard game (2800002, 40,000 ticks): 26 expeditions, 20 lost to the Underrealm depth-1 champion gate (Gatebreaker Foreman), sent from the warning zone at readiness 16.6 of 24 every ~280 ticks with 1-2 dwarves lost each. Thirst traces (2800047 `full_sim`, 2800015 standard): every deprivation death was thirst; 348 of 2800015's 412 victims stood in the last quarter of the drinking order, none in the first half, store 4.0 water on average in their last 300 ticks | Where the players stand: colonies have food to spare and roughly the hands they need, but lose too many dwarves to thirst, disease and raids, most in the hard scenarios; the champion grows larger and holds least. The season-level food rule measures harvest timing and is read with the yearly reading. Advance is blocked before it starts: the endgame is unreachable at any horizon tried, and expeditions are a death treadmill at the first champion gate, which P3/P4 must address (advance only when ready). Next: P1 (fair order first, E100) |
| E100 | 12-02 | P1a fair order: the neediest eat and drink first; avoidable deaths -26%, thirst deaths -67%; adopted | Rules fixed under P0 before any number. Council on set D, `consumption.fairOrder` on against the P0 games (same seeds), paired per game. Avoidable deaths per 100 dwarf-years 5.31 -> 3.93 (-1.37, SE 0.48, z -2.85); per game 281.2 -> 208.6 (z -3.51): starvation 108.0 -> 35.5 (z -3.56), disease 88.1 -> 77.9 (z -0.92), raid 71.7 -> 82.6 (+10.9, z 2.25), ruins 7.6 -> 7.0; extinctions 2 -> 1; stability pass 18 -> 24 games, games with a 20% drop 21 -> 11, seasons with avoidable deaths above 5% of the colony 197 -> 147; second-half population 398 -> 415 (z 1.99), births 1,153 -> 1,134. Standard: rate 3.12 -> 1.94 (z -2.81), starvation 37.8 -> 1.5, no extinction (1 before). Hard: rate 7.49 -> 5.93 (z -1.79), starvation 178 -> 70. Thirsty dwarf-samples 0.9% -> 1.2% (hard 1.4% -> 2.1%): the shortage is shared instead of killing the end of the line. Workforce pass 56% -> 65%. With the flag on the default game changes (new fingerprint reference); `npm test` PASS after one contract fix: the hunting contract bounded a herd's take by the share plus `yieldMax`, but a hunt takes `yieldMax` x the colony food bonuses (1.18 in the case that failed, 0.1 animal over), so the bound is now the share plus one hunt at the highest bonus seen | Adopted by the rule (z <= -2, extinctions not up, hard games better) and confirmed by the user: `consumption.fairOrder` true by default. The raid rise (more dwarves alive to be raided) is watched in P1's later parts. The champion and the council floor are rescored on the new game before the next gate; scorecard caches and the benchmark baseline refresh by config hash. Next: P1b honest water capacity, then P1c beer as the drink reserve |
| E101 | 12-02 | Living map, step 3: day and night with lantern light; weather particles thinned | Asked by the user after three previews on real frames (seed 222 at tick 8,000: 315 dwarves, 3 villages, 111 road tiles). A night drawn only in the cell backgrounds (foregrounds untouched, clarity contract unchanged) read as a blue day; dimming only unlit land was closer; the user chose a whole-map night in the style of a lit city map: land far from light dark grey, warm gold halos around the hubs and roads, dwarves dim in the dark, a smooth dusk and dawn. Built (`display.day_night`, Options choice `Day and night`, on by default, `src/render/day_night.js`): the hour is a pure function of `state.tick`: a cycle of 280 ticks, 150 of full day, a 40-tick dusk, 50 of full night and a 40-tick dawn (at 1x about 30 s, 8 s, 10 s and 8 s: a first build of 100 ticks a day with seasonal night shares felt short and hurried to the user, who asked for a longer day than night and a softer transition; the seasonal night length was dropped, since a day now outlasts a season and a share changing mid-day would jump), dusk and dawn smootherstep ramps (flat at both ends, at most 0.047 of the night per tick); light from village centres (radius 11), lit buildings (radius 2.5-8 by type) and every road tile (radius 2.5), adding up as 1 - product of what each source leaves, rows counted double so halos read round; land and resources far from light grey at 0.30 brightness, warm gold near it with scattered window lights (0.10 x light), roads gold, weather particles caught by the light, dwarves at 0.34 away from light, buildings and other gameplay glyphs in their own colours; backgrounds from the day terminal colour to near-black (7,7,10) and amber glow (78,50,16). Drawn in `renderFrame` after the gameplay glyphs and before every panel, only in a live game (a presentation clock), never below ground, in exports or the menu atlas; daylight when a whole day would pass in under 3 s of wall time (25x and 100x), so no speed level flashes. The night is the one place where the land is deliberately less legible than the E79 daytime contract: the daytime palette and its contract are unchanged, and a night contract judges what must stay readable. Contracts in `scripts/test_map_clarity.js` on the full renderer (a seeded world with a village, houses and a road row): nothing without a clock, with the option off, in daylight or at the lock speed, every configured speed level either in daylight or with a whole day of at least 3 s, the day longer than the night, glyphs and building colours unchanged at night, roads gold, buildings and roads at contrast 3 or more on their night background and lit cells at 1.5 or more (cells under the map inset's shadow excepted), warm light near the village and land darker than the day background far from it, darkness never changing more than 0.06 in a tick, the same tick and clock the same frame, no `Math.random`; five mutations fail it (blue roads and sparks, no speed lock, an 8-tick dusk, a night longer than the day, no light sources). Weather thinned at the user's request so the map breathes: rain 0.05 -> 0.02 (colour 172,198,228 -> 150,176,208), storm 0.06 -> 0.03, drought 0.025 -> 0.015, snow 0.045 -> 0.02, colours slightly softer. A 200 x 60 frame at 186 dwarves: 3.6 ms by day, 7.4-7.9 ms at dusk and night (measured while `npm test` ran). `sim_fingerprint` IDENTICAL with and without these changes (the shared tree's own `fairOrder` change aside), `npm test` PASS | Nights give the colony a rhythm and show at a glance where its life is: the lit villages and the roads between them. Next possible steps: lantern flicker from the presentation clock, a night word in the map inset, and later (measured, with retraining) night effects on the simulation |
| E102 | 12-02 | Colour theme Catppuccin Macchiato (default) and a dusk without jumps | The user plays in iTerm2 with the Catppuccin Macchiato theme and saw the map jump at the first frame of each dusk: measured on the user's screenshots, the day background is the terminal's own (35,37,54, Macchiato base), while the night painted every cell from a fixed (24,24,27) on, and basic ANSI colours (dwarves, panel frame) were converted with a generic xterm table instead of the terminal's pastel ANSI colours. Built: a theme `catppuccin_macchiato` in `display.themes` (selected by `display.theme`, Options choice `Color theme`, Forge classic kept) that sets all 190 map, panel and menu colours in truecolor from the Macchiato palette, a theme `background` [36,39,58] and theme `day_night` colours (night background 17,18,28 from crust, glow 74,52,40 from a dark peach, light yellow, roads peach, sparks rosewater); `src/render/day_night.js` lays the theme's `day_night` over `display.day_night`, so dusk starts from the terminal's own background. Palette made by a script (outside the repository): basic ANSI codes to the Macchiato terminal ANSI colours the player already sees, other colours to OKLCh with the hue moved 75% toward the nearest Macchiato accent, lightness kept and chroma capped at 1.3 x the accent's, neutrals onto the Macchiato neutral ramp; 26 clarity checks then failed by small margins (groups 8.1-9.8 of 10, gameplay glyphs 4.0-5.8 of 6) and were repaired by nudging only lightness and chroma of the colours in conflict (7 steps of at most 0.003 OKLab L each), hues untouched. The clarity contract now measures contrast against the active theme's background; it passes for Macchiato and for Forge classic. Night shades keep their hues (`unlit_grey` 0.75 -> 0.3) and the sunset tint is off (`dusk_tint` 0), so dusk and night are darker shades of the same palette. Weather particles in Macchiato tones (rain 125,166,210, storm 150,158,210, drought 210,160,120, snow 202,211,245). Panels (map dashboard, Colony Report, legend, Event Log, save notices) in Macchiato tones too: text subtext1, values text, muted overlay1, dividers surface2, border and headings yellow eed49f, selection bar and keycaps surface1, panel colour 49,52,73 (between base and surface0: the user found the darker mantle panel 'too black' next to the map, since iTerm draws explicit 24-bit colours a little darker than its own background), darkening with the night to `panel_background` 30,32,48 for every in-game panel (`nightPanelColors`), statuses green a6da95 / yellow eed49f / red ed8796 (the old theme draft had a brown 'bad' that read like a muted label); with the colour-blind option the theme brings its own status palette, blue 8aadf4, yellow eed49f, a red 241,120,140 (Macchiato's pastel red is too close to blue under protanopia: 0.138 against the 0.15 OKLab floor; 241,120,140 reaches 0.155 with contrast >= 4.5 on the day and night panel colours; the clarity contract checks every text and status colour on both), checked by the same colour-blind contract for every theme. A loaded colony's display options now follow the player: a stored Options choice, else the default config's value, never the colony's saved display value (the user's colony kept the old Forge theme and the Okabe-Ito palette); gameplay config untouched (save contract). Saved colonies also held a whole copy of the theme palette (the user's colony kept a first draft's 19,19,31 panel), so on load the presentation sections (`display.themes`, `colors`, `colorblind`, `day_night`, `weather_effects`, `map_animations`) now come from the current config (`refreshPresentation`); grid, inset and terrain settings stay the colony's. `sim_fingerprint` IDENTICAL, `npm test` PASS | The game matches the terminal it is played in, and nights fall as shades of the same palette. Terminals with another theme still see the map in Macchiato colours on their own background; reading the terminal's palette at start-up (OSC 4/11) is a possible later step |
| E103 | 12-02 | P1b honest water capacity (first calibration): avoidable deaths -80% but the population falls to a third, and the estimate reads below the water the colony really delivers | Session `experiments/runs/2026-12-02_p1b` (`water_trace.js`, `analyze.js`, `run_ab.sh`; design and rules fixed with the user before any number, see P1b). Flag off: fingerprint IDENTICAL, new contract PASS. Council on set D, `waterWorks.honestCapacity` on (labor share 0.25, radius 40, 1.3 ticks per step, lean season) against the fair-order council (E100), paired per game: starvation 35.5 -> 1.9 (z -2.65), avoidable per 100 dwarf-years 3.93 -> 1.69 (z -3.80), avoidable per game 208.6 -> 41.7 (raid 82.6 -> 14.8, disease 77.9 -> 19.0, ruins 7.0 -> 1.4), extinctions 1 -> 1 (standard 0 -> 1, hard 1 -> 0), hard rate 5.93 -> 1.87 (z -3.84); stability pass 24 -> 37 games, year-to-year variation 0.044, drink per year 1.15 with 98% of years met, thirsty samples 0.0%. But second-half population 415 -> 132 (z -15.1), births 1,134 -> 374, workforce pass 65% -> 4% (able adults 1.28 x the labor asked, 23% idle), expeditions 9.8 -> 3.1, depth 1.29 -> 0.98. Calibration read (water trace with the flag on, ordinary seasons): the estimate reads 0.88 x the need while 1.10 x arrives; wells deliver 0.091 water per gatherer-tick against about 0.02 in the model (lean yield 0.45 and 1.3 ticks per step on every trip), rivers 0.030 at 12 tiles | By the rule fixed before the A/B the flag passes (thirst z -2.65, avoidable rate better, extinctions equal, hard better), but the measurement contradicts the design's own premise: an honest capacity cannot read below what the colony delivers, and with a quarter of the adults idle the binding limit is the estimate, not the labor. Not adopted yet; decision with the user (recalibrate against the measured delivery, or adopt as is) |
| E104 | 12-02 | P1b second A/B (winter labor share 0.45): thirst deaths unchanged, the colony keeps its size; not adopted | Same session and rules as E103, recalibrated as recorded under P1b (trip model kept, labor share 0.45 chosen with the user). Council on set D, flag on against the fair-order council (E100), paired per game: starvation 35.5 -> 36.4 (z 0.06; standard 1.5 -> 27.1, hard 69.5 -> 45.8), avoidable per 100 dwarf-years 3.93 -> 3.16 (z -1.56), avoidable per game 208.6 -> 166.9 (z -2.11: disease 77.9 -> 51.4, z -3.33, raid 82.6 -> 69.0, ruins 7.0 -> 4.4), extinctions 1 -> 1, hard rate 5.93 -> 3.98 (z -2.36), standard rate 1.94 -> 2.34 (z 0.88); second-half population 415 -> 404 (z -0.92), births 1,134 -> 1,039, stability pass 24 -> 28, workforce pass 54%, thirsty samples 1.2% -> 0.8% | Not adopted: the primary rule (thirst deaths z <= -2) fails. With the trip model right, the labor share acts as a colony-size dial: at 0.25 the colony stops at a third and thirst disappears (E103), at 0.45 it keeps its size and its thirst. The seasonal read says the deficit is a storage problem, not a capacity one: the colony needs 61% of its adults on water in winter and only 29% in summer, so summer labor could be stored as drink for the winter, which is P1c (beer as the drink reserve). Choosing a third share would be fitting the dial to the result; the decision on P1b's flag is with the user |
| E105 | 12-02 | P1c beer as the drink reserve: the reserve fills, but thirst deaths and extinctions rise; not adopted | Rules and values fixed with the user before any number (P1c); the code-review correction recorded under P1c (a first A/B stopped after two minutes and discarded). Session `experiments/runs/2026-12-02_p1c`. Council on set D, `workPlan.brewing.reserve.enabled` on against the fair-order council (E100), paired per game: starvation 35.5 -> 43.8 (z +0.68; standard 1.5 -> 21.3, hard 69.5 -> 66.2), avoidable per 100 dwarf-years 3.93 -> 5.01 (z +1.82), avoidable per game 208.6 -> 208.4 (raid -7.8, ruins -2.8 at z -2.30, disease +2.5), extinctions 1 -> 6 (one standard game at tick 19,918, three compound_crisis games at 4,997-8,617, two full_sim at 12,997-13,864), hard rate 5.93 -> 7.37 (z +1.26), standard rate 1.94 -> 2.64 (z +2.13); second-half population 415 -> 416, births 1,134 -> 1,095, stability pass 24 -> 21, solid 0% both. The reserve works as designed: after year 5 beer in store is 1.5 months at spring end, 1.7 at autumn end and 1.3 at winter end, brewing takes 22% / 24% / 30% of the water drawn in spring, summer and autumn and none in winter, drink supply rises in the brewing seasons (autumn 1.09 -> 1.16) and falls in winter (0.97 -> 0.94), where avoidable deaths per season rise 1.22 -> 1.81. Thirst traces of three collapsed games with the flag on (2800015 standard, 2800046 full_sim, 2800031 compound_crisis): 669 deaths, all thirst, beer in store 0.00 in every victim's last 300 ticks, water in store 0.2-2.6: the reserve is spent at the start of a long water deficit (levy for years, drink 0.4-0.6 of need) and the colony, a little larger for its comfort beer, dies after it. The victims stand mostly at the end of the dwarf list (2800015: 243 of 377 in the last quarter) although fair order is on: needs are capped at 1, so the dwarves longest in danger tie at the cap and the stable sort gives the water back to the line order | Not adopted: the primary rule fails (thirst deaths z +0.68, not <= -2) and two guards fail (rate z +1.82, extinctions 1 -> 6). A beer store bridges a season, not the multi-year deficits where the thirst deaths happen; the flag stays off. The tie at the capped need is a flaw of P1a's fair order in exactly those deficits: the triage refinement is designed under P1a before its A/B |
| E106 | 12-02 | P1a triage (the dwarf closest to death drinks first): a small gain, no rule passed; not adopted | Design and rules fixed under P1a before any number (after E105). Session `experiments/runs/2026-12-02_p1a_triage`. Council on set D, `consumption.triage` on against the fair-order council (E100), paired per game: starvation 35.5 -> 33.8 (z -0.33; standard 1.46 -> 1.38, hard 69.5 -> 66.3), avoidable per 100 dwarf-years 3.93 -> 3.80 (z -1.37), avoidable per game 208.6 -> 207.4 (z -0.26; disease +1.1), extinctions 1 -> 1, hard rate 5.93 -> 5.66 (z -1.38), standard practically unchanged (the standard games of the fair-order council lose 1.5 dwarves a game to thirst, so ties at the cap are rare there); second-half population 415 -> 419 (z +1.70, hard 340 -> 349), seasons with avoidable deaths above 5% of the colony 147 -> 138, thirsty samples 1.2% both, stability pass 24 both | Not adopted: the primary rule (thirst deaths z <= -2) fails, the guards pass. The tie at the cap exists but costs few lives under fair order: the thirst deaths left are in the hard games' multi-year water deficits, where any order of drinking still leaves the colony short. The flag stays off; the remaining thirst is a question of growth against the water the land gives (births, expansion), not of who drinks |
| E107 | 12-02 | P1e well regen without the whole-unit floor (A) and x1.4 (B): fewer thirst deaths, no rule passed; a gathering bug found; not adopted | Design and rules fixed under P1e before any number. Session `experiments/runs/2026-12-02_p1e`. Council on set D, each arm against the fair-order council (E100), paired per game. A (`fractional` ["water"]): starvation 35.5 -> 26.4 (z -0.76), rate 3.93 -> 3.93, extinctions 1 -> 2, hard rate z -0.90, standard rate 1.94 -> 2.47 (z +1.77, disease +22), second-half population 415 -> 428, stability pass 24 -> 27. B (also `scale` {"water": 1.4}): starvation 35.5 -> 19.3 (z -1.18; hard 69.5 -> 35.2), rate 3.93 -> 3.68 (z -0.64), avoidable per game -17.8 (z -1.28), extinctions 1 -> 1, hard rate z -1.12, standard rate 1.94 -> 2.28 (z +1.68, disease +19, z +1.99), second-half population 415 -> 430 (z +2.03), thirsty samples 1.2% -> 0.5%, stability pass 24 -> 31. B removes six of the eight big collapses (350 -> 0, 297 -> 0, 168 -> 0, 165 -> 0, 155 -> 0, 105 -> 0) but a famine appears in 2800028 (0 -> 349 starvation deaths with 190 water in store and no food: the starvation count mixes hunger and thirst) and 2800043 keeps its collapse (317 -> 295). Fine trace of 2800043 under B (winter to spring, 445-465 dwarves): the 36 wells hold 840-1,080 of 1,152 units, yet only 9-15 wells are used, up to 16 gatherers head for one well with a few units, and about 245 walk to the river: `createGatherJob` (resources.js) sends each gatherer to the well nearest its home with any water left, with no claim on what others already fetch there, so most trips to a crowded well come back empty while full wells stand unused | Not adopted: the primary rule fails in both arms. The well-choice bug wastes the water the wells hold exactly in the shortages that kill; measuring water tuning on top of it measures the bug. With the user: P1 stops here and the simulation code is reviewed for structural bugs before any further A/B (decision log) |
| E108 | 12-02 | Q1 solid base: the structural bugs of the survival economy fixed in one batch; avoidable deaths -85%, every set-D game stable, no extinction; adopted | Rules fixed under Q before any number; findings and dispositions in Q. Session `experiments/runs/2026-12-02_q1`. Council on set D (48 games, endgame on) against the fair-order council (E100), paired per game. `npm test` passes; new fingerprint reference; the save shape digest re-pinned at 3.1.0 (no key changed in code: the reference game no longer ends with an idle dwarf, so the optional `idleTarget*` keys are absent). First run (`council_q1_rot.json`, with rotting food booked as lost supply): avoidable deaths 209 -> 11 per game but second-half population 415 -> 69 and births 1,134 -> 190. Trace of 2800001: the ledger need matched eating within 3% (163 vs 159 a year), but with rot subtracted a fed colony's food sufficiency sits at 1 by construction (rot grows with the stock), so the slow realized-food term stayed near 0.95 and births stopped; that change was withdrawn. Second run (`council_q1.json`, adopted batch): rate 3.93 -> 0.58 per 100 dwarf-years (z -5.61; standard 1.94 -> 0.41, z -10.0; hard 5.93 -> 0.76, z -4.83), avoidable per game 209 -> 31 (z -8.99), starvation 35.5 -> 0.7 (z -2.79), raid 82.6 -> 3.1 (z -7.54), disease 77.9 -> 20.8 (z -7.05), ruins 7.0 -> 0.9, deep raids 2.8 -> 3.0 (z +0.74), extinctions 1 -> 0, thirsty samples 1.2% -> 0.0%, seasons with avoidable deaths > 5% of the population 147 -> 40, stability pass 24 -> 48 (games with drops 11 -> 0, variation 0.102 -> 0.044). Read-alongs: second-half population 415 -> 320 (z -6.19; peak 503 -> 359: the boom-and-collapse games are gone), births 1,134 -> 840; worst season food 0.65 -> 0.42, food months min 12.7 -> 9.3; workforce axis 65% -> 0%: idle adults 0.07 -> 0.53, able/asked 1.00 -> 2.28, levy share 0.19 -> 0.04; advance: depth 1.29 -> 1.25, expeditions 9.8 -> 2.1 (lost 9.2 -> 1.1), rooms 0.5 -> 1.0, artifacts 0.1 -> 0.1, cycle ends 0 -> 0 | Adopted: every guard holds by a wide margin (rate z -5.6, extinctions down, hard rate z -4.8). The idle half of the workforce is the next question: with gather claims a dwarf no longer walks to a node others already empty, so work that used to be wasted walking now shows as idle; whether that labour can feed growth and the advance is measured next. No set-D game ends a cycle yet; the champion and the council floor are rescored on this game before any gate |
| E109 | 12-02 | Q2 advance path: readiness judged where the party fights, delvers shared by the open depths, rare-mineral mine shifts; Ages end in about half the games, but deep raids become the main avoidable death; held for a crew-placement fix | Design and findings in Q (Q2). Session `experiments/runs/2026-12-02_q2`. `npm test` passes; new fingerprint reference. Council on set D (48 games, endgame on) against E108 (`council_q1.json`), paired per game. 20,000 ticks (`council_q2.json`): depth 1.25 -> 5.17, rooms 1.0 -> 4.2, artifacts 0.1 -> 1.9, expeditions 2.1 -> 21.4 (won 1.0 -> 7.4), cycle ends 0 -> 1; rate 0.58 -> 1.08 per 100 dwarf-years (z +6.49; standard 0.41 -> 0.93, z +5.77; hard 0.76 -> 1.24, z +3.77), avoidable per game 31 -> 59 (z +6.12), deep-raid deaths 3.0 -> 27.4 (z +5.83), ruins deaths 0.9 -> 2.1, starvation 0.7 -> 3.2 (z +1.00), disease 20.8 -> 20.0, extinctions 0 -> 0, second-half population 320 -> 318 (z -0.52), stability pass 48 -> 44. Long run (`council_q2_long.json`, 40,000 ticks, stopped at the first cycle end): an Age ends in 23 of 48 games (standard 16/24, compound_crisis 4/8, full_sim 3/8, underrealm_late_gauntlet 0/8) at tick 32,515 on average (about 41 years); depth 8.56, rooms 5.0, artifacts 7.1 of 10, expeditions 61.6 (won 21.0, lost 40.0); deaths per game: deep raid 247.7, disease 34.6, raid 7.1, hunt 3.9, starvation 3.2, ruins 2.1; rate 2.35, no extinction, second-half population 326. Cause of the deep-raid deaths: every unlocked depth is staffed (the depth weight grows with depth), and each depth with at least `min_crew_for_spawn` (4) dwarves draws its own raids, stronger with depth, against about one guard in five | Held: the advance is unblocked as intended (Ages end for the first time), but the avoidable-rate guard fails (z +6.5 at 20k) and deep raids are 85% of avoidable deaths in the long run. Next, with the user: place crews where the advance needs them (the frontier and the depths whose minerals the armory still lacks) instead of on every open depth, then measure again |
| E110 | 12-03 | Q3 one Age in about 25 years on a safe base: crews at the frontier, capped home spread, advance-first upgrades, richer mines and ruins, hospitals and deep guards; in the standard game an Age ends at a median of 19,475 ticks (about 24 years) and avoidable deaths fall back to the E108 level; adopted | Design and findings in Q (Q3). Session `experiments/runs/2026-12-02_q3`. Point changes measured from the set-D snapshots (`bank/`, ticks 6,000/10,000/14,000; `ab/`, paired per snapshot, stopped at the first Age end): from 6,000 for 8,000 ticks, elders + advance upgrades + 4 home contacts lift rooms 3.08 -> 3.81, and the mine in the advance list (Y) lifts the ready-gate share 21% -> 43%, depth 3.44 -> 5.15, rooms 4.35; mine rare drops x3 alone small (rooms 4.00), x10 no further gain; 4 home contacts: one endemic game 316 -> 68 disease deaths, others unchanged. From 6,000 for 14,000 ticks: Y artifacts at the end 3.67 -> 7.94 with mines x3 and the new ruins yields (P1), 10 artifacts in 25 of 48 games at tick 16,707 (standard 18/24); hospitals on P1: disease deaths 20.4 -> 1.9 per game (z -4.29), avoidable 56.9 -> 38.0 (z -3.85), Ages ended 19 -> 24 of 48; guard share 0.1 on that: deep-raid deaths 31.6 -> 14.5 (z -7.80), avoidable 38.0 -> 25.1 (z -3.24), tenth artifact +28 +/- 506 ticks, depth 7-8 about 270 ticks later. Full games with the adopted defaults, council on set D against Q3 frontier-only (`council_q3.json`), paired per game: 20,000 ticks (`council_q3c.json`): rate 1.00 -> 0.56 per 100 dwarf-years (z -2.41; standard 0.66 -> 0.41, z -3.66; hard 1.35 -> 0.70, z -1.77), avoidable per game 53.9 -> 27.5 (z -2.61), disease 27.5 -> 2.9 (z -2.65), ruins 2.1 -> 0.6 (z -5.62), deep raids 14.6 -> 17.2 (z +1.20; hard 12.1 -> 19.5, z +2.42, at depth 8 instead of 5), extinctions 0 -> 0, Ages ended 1 -> 18 of 48 (standard 13/24), depth 5.9 -> 8.3, rooms 4.2 -> 4.9, artifacts 2.0 -> 6.4; population in the first Age (ticks 10,000-20,000) 319.9 -> 322.3 (z +0.87), second-half population 320 -> 301 only because a new Age starts from a founding colony. 40,000 ticks stopped at the first Age end (`council_q3c_long.json`) against E109 (`council_q2_long.json`): Ages ended 23 -> 41 of 48 (standard 16 -> 23 of 24, compound_crisis 4 -> 8, full_sim 3 -> 8, underrealm_late_gauntlet 0 -> 2 of 8), Age end mean 32,515 -> 21,671 ticks (standard median 31,701 -> 19,475, p25-p75 17,962-22,105), rate 2.35 -> 0.62 (z -10.5), deep-raid deaths 247.7 -> 27.6 per game, disease 34.6 -> 3.5, stability pass 34 -> 44, second-half population 326 -> 330 (z +1.02). The probes now judge drops and year-to-year variation within one Age. `npm test` passes; new fingerprint reference; the save shape is unchanged (save contracts pass). | Adopted as the defaults: the Age lasts about 24 years in the standard game, as asked, with the avoidable rate at the E108 level and no extinction. Hard scenarios end an Age later (underrealm_late_gauntlet rarely within 40,000 ticks). Loaded colonies of this version gain the new keys (hospitals, advance upgrades, no elders on expeditions, home contacts) but keep their saved mine, ruins and crew values. The champion and the council floor are rescored on this game before any gate |
| E111 | 12-03 | W water and work: lifting the well cap grows the colony by about a hundred dwarves with fewer avoidable deaths, but a new Age's founders starved out once; heavier work lowers idle hands only to 41% safely; both held, method changed to plan X | Session `experiments/runs/2026-12-03_w1` (bank of the E110 game at 6,000/8,000/10,000/12,000; `ab/`; `council_w1.json`, `council_w2.json`). Snapshot probe extended with workforce metrics (mean population, idle share, hungry-or-thirsty share, avoidable rate). Diagnosis: from tick 10,000 water binds births in 42 of 48 games (35 at 40 wells); idle 72-91%. Snapshot A/B (paired, 48): maxWells 120 from 8,000 over 6,000 ticks births +111 (z 8.2), mean population +42 (z 8.3), rate z -2.4; help alone no effect; heavier fields (sow 90, harvest 120) idle 0.62 -> 0.55 with starvation in 2 games and artifacts -1.0 (z -2.6); everything heavier idle 0.42, starvation 33 per game, one extinction; water trips 6 ticks idle -0.07, no deaths; build queue 6 no effect; from 6,000 over 8,000 the safe package idle 0.60 -> 0.46, rate z +1.3, artifacts -0.96 (z -2.4), with guards drafted from ordinary work +0.19 (z 0.5); drafting alone +0.50 (z 1.4); labor-limited births no effect; heavier sowing and harvesting with drafting: expeditions -3.2 (z -5.4), artifacts -1.0. Full games 20,000 ticks: W1 vs E110 rate 0.56 -> 0.38 (z -3.72), avoidable 27.5 -> 22.4 (z -2.68), deep raid 17.2 -> 9.2, births +177 (z 7.2), first-Age population 322 -> 423 (z 8.2), Ages ended 18 -> 23 (median 18,669 -> 17,801), depth -0.3, extinctions 0 -> 1 (standard 2800001: Age end at 16,540, 30 founders starved by 17,982); package vs W1 idle 0.54 -> 0.41 (z -13.9), able/asked 2.58 -> 1.89, rate z -0.68, starvation 2.9 -> 0, first-Age population -9 (z -1.2), Ages ended 23 -> 19, extinctions 1 -> 0. Fingerprint of the off-by-default code IDENTICAL to E110 | Held by the fixed rules: W1 adds an extinction (a new-Age founders defect), W2 misses idle <= 30%. Defaults stay E110; the new options stay off. With the user the method moves to plan X: specification, inventory, calibration, decisions to the policy |
| E112 | 12-03 | X2 defects D-a and D-d: an expedition picks its party before it pays; no surface tile blocks walkers (rock faces slow, never blocking) and walking is planned by travel time; a new Age's founders no longer die of thirst; adopted | Session `experiments/runs/2026-12-03_w1` (`ab/da_8k.json`, `council_x2_base.json`, `council_x2_travel.json`, `council_x2_w1travel.json`). Diagnosis of D-b: water carriers stuck in a gorge between rock faces (jobs held over 1,000 ticks); 3.3% of job samples stuck in the first Age of set D (snapshots at 6,000, 400 ticks played). D-a, snapshots from 8,000 over 6,000 ticks (paired, 48): expeditions won +0.71 (z 2.8), artifacts +0.50 (z 2.05), avoidable +0.33 (z 0.4). A first patch that kept blocking rock faces: avoidable -0.40 (z -2.1); replaced by the user's rule. D-d, full 20,000-tick council games, travel-time walking with open rock faces against blocked rock faces (both with D-a): extinctions 0 -> 0, avoidable 25.2 -> 26.0 (z 0.42), first-Age population +3 (z 0.7), Ages ended 17 -> 16 (median 17,680 -> 17,427), artifacts -0.25 (z -0.7), depth -0.35 (z -1.3), second-Age founders never below 25 in either. With the well cap at 120 (W1): against E111's W1 the extinction goes (1 -> 0), starvation 2.9 -> 0, avoidable -1.6 (z -0.6), artifacts -1.2 (z -2.5), Ages ended 23 -> 19; against the adopted game avoidable -5.2 (z -3.8), births +191 (z 7.9), first-Age population +98 (z 8.2), Ages ended 16 -> 19, extinctions 0 -> 0. Fingerprint: with the switches off and rock faces blocked IDENTICAL to E110 (D-a aside); speed unchanged | Adopted by the fixed rules (no extinction added, avoidable deaths within one SE, founders survive). The well cap of 40 (S5) no longer hides a founders' defect: lifting it is the next X2 decision. The slower advance under the well cap of 120 (artifacts z -2.5) is watched in X3 |
| E113 | 12-03 | X2 (S5): the well cap lifted; wells stop where the capacity covers the need; avoidable deaths -20%, about a hundred more dwarves, more Ages ended; adopted | Session `experiments/runs/2026-12-03_w1` (`council_x2_nocap.json` against `council_x2_travel.json`, the E112 game; 48 full 20,000-tick council games, set D). `waterWorks.maxWells` null = no cap. Paired: rate 0.517 -> 0.351 (z -5.66), avoidable 26.0 -> 20.8 (z -3.80), deep raid -5.9 (z -4.95), disease +0.8 (z 1.58), births +191 (z 7.85), first-Age population 326 -> 424 (z 8.16), second-half population +90 (z 7.46), idle 0.537 -> 0.545, artifacts -0.08 (z -0.33), depth -0.13, extinctions 0 -> 0, stability passes 39 -> 36, Ages ended 16 -> 19 (median 17,427 both), second-Age founders never below 25. Wells dug per game: median 66, 90th percentile 100, most 121 (37 of 48 games pass 40); the result matches a cap of 120 to the last digit except one game. The solidity probe records the wells at each season end | Adopted by the fixed rule (no extinction, avoidable deaths lower, founders survive). The colony is now near the top of the S3 band (300-600) and S2 holds in standard; three games fewer pass the stability axis (faster growth), watched in X3 |
| E114 | 12-03 | X2 (S5): the outpost cap and the build queue lifted; parallel structure upgrades rejected (a decision, not a cap); one lodge per route does not bind; about 140 more dwarves, avoidable deaths and Ages ended unchanged; adopted | Session `experiments/runs/2026-12-03_w1`; 48 full 20,000-tick council games each, paired against E113 (`council_x2_nocap.json`). All three lifts together (`council_x2_caps.json`): first-Age population 424 -> 539 (z 5.74), idle 0.545 -> 0.449 (z -12.8), disease -2.1 (z -2.0), avoidable -1.1 (z -0.6), but Ages ended 19 -> 5 (z -3.47) and artifacts -1.33 (z -2.67): rule failed. Settlements per game median 8 (most 12), upgrades at once median 8, build sites at once median 95 (most 232). Lodge probe, 3 per route on top (`council_x2_lodges.json`): population -9 (z -0.65), avoidable -0.2, artifacts +0.6 (z 1.27): not binding. Each lift alone: outposts (`council_x2_outposts.json`) population +188 (z 8.68), rate z -5.29, avoidable -0.6, Ages ended 19 -> 20, artifacts -0.02, stability passes 36 -> 27, settlements median 8 (most 13); build queue (`council_x2_queue.json`) population -16 (z -3.71), disease -2.3 (z -2.2), Ages ended 19 -> 18, sites at once median 63; parallel upgrades (`council_x2_upgrades.json`) avoidable +6.7 (z 1.22), Ages ended 19 -> 15, extinctions 0 -> 1: rule failed. Outposts and queue together (`council_x2_oq.json`): rate 0.351 -> 0.295 (z -1.61), avoidable 20.8 -> 19.5 (z -0.72), births +383 (z 8.74), first-Age population 424 -> 561 (z 7.49; standard 458 -> 624, hard 390 -> 499), idle 0.545 -> 0.525, Ages ended 19 -> 19 (standard 11 -> 15, hard 8 -> 4, z -1.45), artifacts -0.06, extinctions 0 -> 0, second-Age founders never below 25; settlements median 7 (most 13), sites at once median 114 | Adopted by the fixed rules: `outposts.maxOutposts` null and `jobs.buildQueue` null. `workPlan.parallelUpgrades` stays off: how many builders upgrade at once is an investment decision for X4, not a cap. One lodge per route stays (not binding). Watched in X3: standard population above the S3 band (624 > 600) and fewer hard-tier Age ends |
| E115 | 12-03 | X2 D-c: expedition parties are counted from the guards and a guard at ordinary work may join; no party leaves short any more, more artifacts in the hard tier, deaths and Ages ended unchanged; adopted; `CORE_KEYS` rebuilt for the v2 game | Session `experiments/runs/2026-12-03_w1`; 48 full 20,000-tick council games, `guardPool` and `draftWorkers` on (`council_x2_dc.json`) against both off (`council_x2_dcoff.json`; its game summaries are identical to `council_x2_oq.json`, so the new probe counters are read-only). Parties 1,104 -> 881, mean size 5.11 -> 6.07, parties below `partySizeMin` 215 -> 0. All 48: rate 0.295 -> 0.281 (z -0.53), avoidable 19.5 -> 18.4 (z -0.96), first-Age population 561 -> 561, idle 0.525 -> 0.518, Ages ended 19 -> 19 (median 18,632 -> 17,301), artifacts +0.27 (z 0.81), depth +0.02, extinctions 0 -> 0, stability passes 35 -> 28, second-Age founders never below 24. Standard: Ages ended 15 -> 12 (z -1.37), artifacts -0.46 (z -1.0), avoidable -2.3 (z -1.26). Hard: Ages ended 4 -> 7 (z 1.37), artifacts +1.0 (z 2.18). `CORE_KEYS`: 4 traced set-D games; all 28 sizing keys read, 8 old keys unread | Adopted by the fixed rules: `ruins.expedition.guardPool` and `draftWorkers` on (the old game keeps both off). `CORE_KEYS` is the v2 sizing surface for X3, the frozen list keeps the R6 keys still read. Watched in X3: standard Age ends and the stability passes |
| E116 | 12-03 | X3: the specification judged on set D to the first Age end; the gauntlet's unreachable readiness threshold capped at the score the colony's best gear reaches; underrealm_late_gauntlet ends its Age in 7 of 8 games (was 0), 18 of 22 targets met, total gap 2.66 -> 1.62; adopted | Session `experiments/runs/2026-12-03_x3`; 48 council games played to 40,000 ticks and stopped at the first Age end, judged by `experiments/spec_probe.js` (founders from the E115 20,000-tick run). Baseline `spec_base_age.json`: see the X3 notes. Cap (`spec_cap_age.json`) against it, paired: avoidable rate 0.255 -> 0.252 (z -0.44), extinctions 0 -> 0, Ages ended within 40,000 ticks 35 -> 43 (z 3.07; standard 21 -> 22, hard 14 -> 21), artifacts +0.56 (z 2.65; hard +1.08), gauntlet Age ends at 17,741-38,560 in 7 of 8 games. Spec: standard median Age end 19,251, hard 1.13 x; standard population 692 (was 737); standard year-to-year variation 0.105 (was 0.100, now just above 0.1); idle 0.645 standard and 0.549 hard (unchanged). Trace of gauntlet seed 2800040: all 10 artifacts by 16,000 ticks (was 8, stuck from 14,500) | Adopted by the fixed rule: `underrealm.combat.readiness.cap_at_reachable` on (the old game keeps it off). Left for the X3 search (written, postponed by the user): idle, standard population and the variation target |
| E117 | 12-03 | X3 pilot: each of the 12 calibration keys moved one step and played 3,000 ticks from 48 snapshots at tick 8,000; four safe keys move idle or population the right way, two are unsafe, five carry no signal, rare drops cannot be read from snapshots; one step moves idle by 0.03 at most, against a gap of 0.26 | Session `experiments/runs/2026-12-03_x3`, bank `bank/` (E116 game, commit 58a42c8, config `6fd4d62526336b4f`), runs `pilot/*.json`, paired against `pilot/base.json` (base: idle 0.61 standard / 0.50 hard, mean population 364 / 292, avoidable rate 0.17 / 0.26, hungry or thirsty 0). Paired effect, all 48 (z): water gathering ticks 2 -> 3: idle -0.02 (-3.4), population -1.2 (-1.6), rate (-0.0); harvest per field 28 -> 21: idle -0.03 (-4.0), population -1.6 (-1.6), rate (-0.0); hunger decay +25%: idle -0.03 (-4.3), population -4.4 (-2.5), rate (-0.4), depth -0.27 (standard -0.50, z -2.6); birth chance -25%: population -15.0 (-10.5; standard -12.0), idle +0.01 (+2.4, wrong way), rate (+1.0); water yield -0.25: idle -0.02 (-3.5), population -34.9 (-10.6), rate (+1.4; hard +0.12, z 1.6): unsafe; thirst decay +25%: population -55.2 (-11.0), rate +0.07 (+2.8; standard +0.11, z 3.5): unsafe; no signal (|z| < 2 on idle and population): food gathering ticks, sowing, harvesting, preserving and herd-tending ticks. Rare drops per depth: identical to the base in every game; the value is read only when the Underrealm state is created (`src/state/index.js`), so a snapshot keeps its founding value and the key needs whole games. Hungry or thirsty share 0 in every run | The search keeps water gathering ticks, harvest per field, hunger decay and the birth chance; water yield and thirst decay leave it as unsafe; the five keys without a signal leave it; rare drops are measured on whole games. Population is a sizing question (the birth chance alone gives -12 per step in 3,000 ticks). Idle is not: the four keys together move it by about 0.1 at 2.5 steps, far from the 0.26 gap, so the idle target is a rule question for the work plan (X4), not for X3 |
| E118 | 12-03 | X3 idle study: idle is slack, not a sizing gap; colonies make 1.1-2.2x their food with 7-18 months in store and every stock at target, so nothing is short and nobody is sent; one upgrade at a time leaves spare builders with no work; parallel upgrades after the armory and the rare-mineral mining (`workPlan.advanceFirst`) cut idle by 0.15 and keep the advance; candidate, not adopted | Session `experiments/runs/2026-12-03_x3`, E117 bank. Breakdown (`scratchpad` diagnostic, 16 games, 3,000 ticks from tick 8,000, every 50 ticks): idle 0.18-0.74 (one compound_crisis game under the levy 48% of the time is the 0.18); no stock below target in 18 to 56 of 60 samples; food sufficiency 0.88-2.22 (median about 1.4), food in store 3-19 months, water about 3 months, wood and stone ratio 0.89-1.00; idle by caste: providers 0.17-0.78, builders 0.19-0.73, guards 0.22-0.88; delvers below ground are not counted; the largest job is fetching water (about half the busy dwarves in a standard game), then farm tasks. Structures far from their caps while builders stand idle: mines level 1-8 of 20, sawmills 1-2, forge 2-3, armory 4 of 10, tools 11-12 of 30, all with iron in store (350-480). Snapshot runs (48 snapshots, 3,000 ticks, paired against the E117 base): providers quota 0.45 -> 0.35: idle -0.01 (z -1.7); `parallelUpgrades` alone: idle -0.15 (z -16.4), depth -0.38 (z -2.6), population -5.7; with rare minerals mined first: idle -0.16, depth -0.38 (z -2.8), rooms -0.23 (z -2.1), expeditions -0.46 (z -2.3); with the armory's gear and the rare minerals first (`advanceFirst`, `par_af.json`): idle -0.15 (z -16.0; standard 0.61 -> 0.44, hard 0.50 -> 0.37), depth -0.08 (z -0.6), rooms -0.02, artifacts +0.04, expeditions -0.44 (z -2.1), population -5.4 (z -6.7), avoidable rate -0.02 (z -1.0), hungry or thirsty 0. With the switch off the base is identical | The idle gap comes from the work plan: once food, water and stocks are safe, the only work left for spare hands is one upgrade at a time. In E114 parallel upgrades slowed the advance because the upgrade loop took every spare builder before the armory and the rare-mineral mines got theirs, not because materials ran out. `workPlan.advanceFirst` (off) puts that advance work first. It closes about half the idle gap on snapshots; it is judged on whole games (set D to the first Age end, rules: Ages within 40,000 not fewer, avoidable rate not above one SE, artifacts not lower) before adoption. The rest of the gap is provider slack: the food chain needs about a third of the providers once fields stand |
| E119 | 12-03 | X3 idle: parallel upgrades with the advance first and a wood-and-stone guard on whole games; idle -0.08 and more Ages, but the avoidable rate rises beyond one SE and the compound_crisis famine is unchanged; not adopted | Session `experiments/runs/2026-12-03_x3`; set D, 48 games to the first Age end, paired against `spec_cap_age.json`. Guard (`spec_afg_age.json`, `parallelUpgrades` + `advanceFirst`, each further upgrade only while wood and stone stay at `materialRatio`): idle -0.078 (z -11.5; standard 0.586 -> 0.503, hard 0.498 -> 0.425), Ages ended 43 -> 44, artifacts +0.27 (z 0.9), depth +0.08, avoidable rate 0.252 -> 0.326 (+0.074, se 0.062, z 1.19; standard +0.032, hard +0.115), first-Age population -25 (z -2.4), births -283 (z -2.0), extinctions 0, stability passes 32 -> 40, Age-end median standard 18,948 -> 19,251, hard 20,761 -> 23,248; spec 15/20, total gap 1.62 -> 1.07. Without the guard (`spec_af_age.json`): idle -0.079, rate +0.050 (se 0.058), Ages 43 -> 43. The famine game (compound_crisis 2800028: 250 starvation deaths, 382 -> 100 dwarves in year 25) is identical with and without the guard: the guard never binds there. It diverges from the base in year 4 (2-7 upgrades at once against 1), enters the year-11 food levy like the base but does not recover (food in store 0-3 months for 4 years against 16 months in the base by year 15). Other large paired losses: standard 2800015 deep raids 6 -> 51, compound_crisis 2800029 avoidable 16 -> 39, underrealm_late_gauntlet 2800037 23 -> 40 | Not adopted by the E118 rules (avoidable rate beyond one SE); `parallelUpgrades` and `advanceFirst` stay off. Materials are not the cause. Open suspect, not yet measured: upgrade jobs are not released by the food levy (only shift jobs are, Q1), so several builders stay locked in long upgrades when a crisis begins. Idle work moves to plan I (escorts, drills, fuel) |
| E120 | 12-03 | I1 guard escorts: no effect; at the depths where raids kill, the delver crew's own guards already reach the 0.9 mitigation cap, and where they do not, the guard caste left after ruins parties and the surface reserve is too small; held | Session `experiments/runs/2026-12-03_x3/i1`; `underrealm.crew.escort` (off), contract test, fingerprint IDENTICAL with the switch off, `npm test` core PASS (60). Snapshot A/B on the E117 bank (48 snapshots at tick 8,000, paired): 3,000 ticks (the I rule): deep-raid deaths 1.08 -> 1.08, avoidable +0.02, idle 0.00; 8,000 ticks (`base_8k.json`, `esc_8k.json`, reported apart): deep-raid deaths 4.81 -> 5.10 (z 0.76), avoidable 8.27 -> 8.46 (z 0.40), idle 0.00, depth -0.08, artifacts +0.29 (z 0.9). Traces: the frontier crew grows with the colony (standard 2800001: 26 at depth 2, 40 at depth 8, 9 -> 15 guard-role delvers), so 13 guards (0.07 each) reach the 0.9 cap from about depth 5 and no escort is wanted; at shallow floors 1-3 escorts are wanted but the budget (60% of the guard caste, never below 15 on the surface: 8 for defense, 7 for a ruins party) is 0-4 in most games (guard caste 9-34 adults, up to 7 on expeditions). Deep-raid deaths left at the cap: each casualty roll kills at least one delver, and a frontier floor sees about 1.4 raids per 1,000 ticks | Not adopted (no signal). The deaths left are set by the 0.9 mitigation cap and the at-least-one rule, not by missing guards; the guard caste is too small to cover crews and parties at once. The switch stays in the code, off, for I1b with a larger guard quota (I4) |
| E121 | 12-03 | I5 lever screen: three levers cut idle safely on snapshots (reserves high, more delvers, more births), two cut it but raise the hard-tier avoidable rate (fewer providers, small winter reserve); no lever alone moves idle by more than 0.05; nothing adopted yet | Session `experiments/runs/2026-12-03_x3/screen`; E117 bank (48 snapshots at tick 8,000, 3,000 ticks), each lever held at u 0 or 1 with `snapshot_probe.js run --profile`, paired against `pilot/base.json` (council). Idle, z (all 48): reserves high (gather trigger 2) -0.05 (z -6.8; hard -0.07), population +22, avoidable rate -0.02 (z -1.1; standard z -2.3), depth and artifacts unchanged; delvers high (quota 0.25) -0.04 (z -7.0), deep-raid deaths z -3.3, rate z -1.1, depth z +1.6, population -2; family high (shift -0.25) -0.03 (z -3.6), population +71, rate z -1.8 (standard z -2.7); providers low (quota 0.25) -0.02 (z -3.2), hard rate z +1.1: unsafe; winter low (reserve 0.1 year) -0.02 (z -2.2), hard rate z +1.8: unsafe. No signal (|z| < 2 or the wrong way): guards, hunting, logging, research, health, expansion, ventures (low slows the advance: depth z -3.2, artifacts z -3.6), `workPlan.helpProviders` (idle -0.00, rate z -1.7). The quota levers act only on dwarves coming of age, so 3,000 ticks understate them; delvers below ground leave the able count, so part of their idle cut is bookkeeping of real work | Candidates for whole games: reserves high and delvers high (family high raises a population already above the S3 band). They are council levers, so a change is a council rule or an X4 learned choice. The castes are not the bottleneck: every caste is idle about equally (E118) and letting all castes take open provider work changes nothing, because little is open; idle is missing demand |
| E21 | 11-25 | Evaluation speed is not the bottleneck | 24 games x 8,000 ticks: `eval_paired.py` 61 s, in-process JS 60 s; per worker ~270 ticks/s at late-game population (3.7 ms/tick) | Keep `eval_paired.py` as the reference evaluator; noise, not speed, limits decisions |

E19, 24 games x 8,000 ticks (seed base 100000):

| Player | rpp | Pop | vs default (z) | Wins | Avoidable | Extinctions |
|---|---|---|---|---|---|---|
| neglect (`challenge_probe`) | 0.259 | 22.2 | - | - | - | 11 |
| default (no AI) | 0.478 | 57.0 | - | - | 11.4 | 0 |
| old `policy_best.json` | 0.510 | 74.8 | +17.8 (2.63) | 18/24 | 11.6 | 0 |
| fresh, gamma 0.995, run 1 (two replicates) | 0.525-0.534 | 76.6-80.8 | +19.6-23.8 (3.1-3.3) | 16-19/24 | 10.8-11.6 | 0-1 |
| fresh, gamma 0.995, run 2 | 0.525 | 83.6 | +26.6 (3.37) | 18/24 | 12.0 | 0 |
| fresh, gamma 0.998, run 1 | 0.534 | 83.2 | +26.2 (3.96) | 20/24 | 10.2 | 0 |
| fresh, gamma 0.998, run 2 | 0.531 | 79.8 | +22.8 (3.94) | 19/24 | 10.0 | 0 |
| gov:0 rule (`challenge_probe`) | 0.566 | 96.0 | +39.0 | - | - | 0 |

Per scenario (mean pop, 2 games each): the trained policy (gamma 0.998, run 1) beats default most in
`food_scarce` (126 vs 63), `underrealm_push` (117 vs 65) and `social_tension_pressure` (79 vs 25),
but loses in `baseline` (72 vs 98); `gov:0` beats it in `full_sim`, `ruins_focus` and
`warrior_realism_pressure`.

Throughput: inside training the Node env costs 2.2-2.4 ms per 2-tick step (~1.15 ms per simulated
tick, 7 workers) on short 2,800-tick episodes with small colonies. Full 8,000-tick games cost ~3.7 ms
per tick per worker (~270 ticks/s, 8 workers) because cost grows with population; in-process and
Python-IPC evaluation run at the same speed (E21). An earlier claim that half of the env time was
per-decision overhead came from misreading an aggregate rate as per-worker and is withdrawn.

---

## 4. Diagnosis: what limits quality today

Ranked by expected impact.

- **D1. Inert and binary action space (E15, E16, E19).** 29 heads, 4 groups with no measured
  leverage. Most governor intents are on/off thresholds whose default is "on", while a continuous
  Gaussian head starts near the middle of the range. The policy beats the no-AI game by ~45% but not
  the trivial "all governors off" rule (83 vs 96 dwarves): it has not learned the main switches.
  Worse, the decisions that shape a game are fixed config thresholds the policy neither sees nor
  controls: growth (births unlock above 60% stock and 2 units per dwarf), seasonal reserves (gather
  to 128% of target in every season), workforce split (22% builders, 12% managers), housing (build
  below 1.7 beds per dwarf), Underrealm crew size (fixed surface reserve) and defense (24 adults for
  full defense). The AI tunes details while the steering wheel is hard-coded.
- **D2. Weak reference strategy (addressed by S2).** The no-AI posture (every governor on) is worse than random under
  scarcity (default 57 vs gov:0 96). Gains are measured against a strawman, and `npm start` players
  watch a needlessly poor colony.
- **D3. Decision cadence and credit assignment.** One decision every 2 ticks means 4,000 decisions in
  a gate game, while consequences (famines, aging, raids) unfold over hundreds to thousands of ticks.
  The speed cost of frequent decisions is unmeasured (E21 withdrew the earlier estimate).
- **D4. Horizon mismatch.** Foundation episodes last 2,800 ticks; the gate judges 8,000. Founder
  infertility (from ~4,300 ticks) and old age (5,200-7,600) are never seen in training (E10).
  8,000-tick episodes alone do not close it (E54): the run seed decides between a cautious and a boom player.
- **D5. Observation misses the signals that predict outcomes.** No food/water autonomy, time to
  winter, reserve vs birth requirement, birth gating or age structure; many low-value features
  (clan shares, social, warrior details).
- **D6. Simulation fairness and depth.** Founders share one age window (180-700 ticks), so the
  colony hits a synchronized demographic cliff; progress systems were tuned for 600+ dwarves and
  now rarely fire; deep raids kill without a decision that can prevent them.
- **D7. Evaluation noise and train/serve parity.** The paired SE of a population delta is ~7 dwarves
  at 24 games and training replicates differ by SD 9 (S0), so gains below ~15% are hard to confirm;
  speed is not the limit (E21). The game's JS inference fed policies different inputs than training
  until E20; parity must be re-checked whenever observations change.
- **D8. Stale production state.** Production policy, regression baselines and model reports refer to
  the old game.
- **D9. The game corrects itself.** Hard-coded reflexes act exactly when decisions matter most:
  emergency gathering reassigns dwarves below 52% food or water (`population.roles.emergencyMinRatio`),
  water gets an automatic x3 priority below 85% (`ai.priorityBoosts`), breweries pause on emergencies.
  They flatten the gap between good and bad play and leave the AI little to decide in a crisis.
  Measured (E22): the emergency reflex is harmful at 8,000 ticks but is also the only brake on
  population overshoot; it can only go once growth is controlled.
- **D10. Levers with tiny ranges.** Several governor biases are capped at +/-0.1 (trade reserve ratio,
  Underrealm surface reserve, depth allocation and role mix), so even their extremes barely move the
  colony; part of the "no leverage" verdict in E16 may be a range problem, not a design problem.
- **D11. Games are too alike.** Training randomization spans only +/-5-10% of stocks, nodes and
  needs, and evaluation uses fixed parameters. When games resemble each other a fixed rule wins (gov:0);
  the value of adaptive play only appears when conditions differ from game to game.
- **D12. AI decisions are invisible.** Players cannot see what the AI (or the default posture)
  decided or why, so a better policy does not make a more readable game, and wrong decisions are hard
  to spot while debugging.
- **D13. Stratification.** The game has grown by layers: 4,926 config values (structures 841, AI and
  training 784, display 556, schism 337, Underrealm 320, warriors 251), ~120 key names never read by
  name in code, 19 training scenarios (381 values) and 12 game scenarios on top of base, training and
  eval overrides; ~70,000 lines in `src/`, 53 simulation modules, 35 systems per tick. Narrative
  systems all feed the same few quantities through hidden multiplier stacks (gather yield is a product
  of ~16 factors, need decay of ~17), and the same decision is taken in up to five places (defaults,
  governors, engine reflexes, steward, policy, scenario overrides). Most defects found so far are
  symptoms: yields floored to one unit (E18), weight 0 read as 1 (E15), the emergency reflex doing
  two opposite jobs (E22), inert governor heads (E16), duplicated observation code (E20), yields
  restated in three override layers. Consequences: tuning is not identifiable, the AI cannot assign
  credit to choices that other layers overrule, and nobody can see why a colony fails.
- **D14. The long horizon is not measurable yet (E50).** One random stream means a policy and the council
  never face the same raids, births or events, so pairing by seed barely helps at 20,000 ticks (per-seed
  correlation 0.0-0.44) and final population there is a snapshot of an oscillating, often binary outcome
  (extinct or 400 dwarves). 32 games resolve only ~60-80 dwarves; the hard birth block at 60% stock is
  the rule that turns a shortage into an extinction. Training more cannot fix a signal the evaluator
  cannot see.

---

## 5. Step plan

Order: measure (S0-S1), define "good" with a strong hand-written strategy (S2), rationalize the
model (R) so the next changes land on a small, visible core, settle the game (S3), then rebuild the learning stack (S4), lay a clean training foundation (T), then improve learning (S5), scale it with a better observation (S6, which absorbed S7) and ship (S8). The steward comes first
because it improves the `npm start` game at once, needs no training, and gives every later step a
serious opponent: if reinforcement learning cannot beat it, that shows early and cheaply. Simulation
changes (S3) follow it and precede any heavy training, because each one invalidates trained policies.
Within these steps, the structural items that set the ceiling on how much the AI can matter come
first: per-game variety (S3d) and moving reflexes into the steward (S2), then the cheapest strong
levers (rationing and trade in S4a), then visibility (S2, extended to the trained policy in S8).
Each step changes one thing, uses the protocol in section 6, and is accepted only when its pass
criteria hold. If a step fails its criteria twice, revert it and record why. Before and after every
step that changes what players see (S2, S3, S8), watch at least 10 minutes of an `npm start` game and
note whether the colony reads as challenging or merely frustrating.

### S0. Freeze scorecard v1 (measurement only, ~1 h)
- Freeze a session from the current config; run the scorecard for `default`, `gov:0`, `random`,
  `neglect` on 24 games x 8,000 ticks, the standard game (4 seeds x 8,000 and x 20,000 ticks), and
  3 fresh training replicates of the current recipe, each evaluated on the same 24 games.
- Pass: scorecard v1 recorded in section 8 with means and replicate SD. Done 2026-11-25: replicate
  SD 9.1 dwarves, paired SE ~7 per replicate (section 8, "Scorecard v1").

### S1. Native policy evaluation and train/serve parity (D7) - done 2026-11-25
- Added a `policy:<file>` player to `challenge_probe.js` using `src/ai/policy.js` (the game's own
  inference).
- Outcome: no speed gain (E21: 60 s vs 61 s for 24 games), but the parity check found that the game
  fed policies different inputs than training (E20). Fixed with one shared helper; first decisions
  now match to 1e-7 and JS/Python means agree within one SE on all 3 replicates.
- Games still diverge after the first decisions (0 of 24 identical; win/loss sign vs default agrees
  in 12-19 of 24): float32 vs float64 inference plus a chaotic simulation. Use the JS player for
  distribution-level checks of what the game plays, and `eval_paired.py` for paired decisions.
- Standing rule: every observation change re-runs this parity check (first-decision match and mean
  population within one SE). Decisions use 48 games (seeds 100000-100047) at ~2 minutes each.

### S2. Steward reference strategy (D2, D9, D12) - done 2026-11-25
- `src/simulation/steward.js`, config `ai.steward`: the council fills every action group a policy
  does not provide. `restrainedGroups` are held at their minimum in every posture; `cautiousGroups`
  only while food and water per dwarf (`safeReservePerCapita`) or population (`safeMinPopulation`)
  are below threshold, judged every `decisionTicks`. RNG-free; its state lives in `state.steward`.
- Measured choice (E23): all nine groups restrained, no cautious groups. State-aware variants that
  reopen ventures when reserves are secure were worse on every horizon tested.
- Reflexes (E22): removing the emergency reflex lifts 8,000-tick games but lets colonies overshoot
  and collapse at 20,000 ticks, so it stays until growth is controlled.
- Visibility: posture changes that alter what is held back become `council.posture_changed`
  decrees in the Event Log; the Colony Report status page shows a Council row.
- Pass met: eval plan steward 96.4 >= gov:0 96.0 with fewer avoidable deaths (10.0 vs 11.0) and no
  extinctions (24 games, not 48: the result is a tie within noise); standard game 201 >= gov:0 182 at
  8,000 ticks and 128 >= default 69 at 20,000 ticks (8 seeds).
- `npm start` benchmark (4 seeds x 8,000 ticks): population 111 -> 237, Underrealm depth 0.5 -> 1.5,
  completed landmarks +2; no negative stocks. Cached baseline refreshed.
- Side effects: `neglect` now inherits the steward posture (59.5 pop, 1 extinction, -38% vs default;
  S3 asks for <= -50%); trained policies inherit it for the groups they do not send (today only
  `social`), so S0 replicate numbers predate the steward.

### R. Rationalization: a small visible core, narrative attached through explicit channels (D13)
Narrative systems stay (they make every game a story); what changes is how they couple to the
economy and where decisions are taken. One sub-step at a time:
- R1 system ablation (measurement only, ~15 runs x 40 s): disable one system at a time (schism, myths,
  alchemy, warriors, social drama, world events, external camps, contracts, festivals, ruins,
  Underrealm, epic conflicts, landmarks, world legacy, merchant) on the 24-game plan and record the
  effect on final population, avoidable deaths, progress and event count. Output: each system
  labelled economic (moves outcomes, |z| >= 2) or narrative (does not).
- R2 key classification and dead-key report: a script labels every config key core (tuned, in the
  tuning surface), narrative (flavor, fixed), presentation or infrastructure, and lists keys never
  read. Delete dead keys; target <= ~50 core keys.
- R3 modifier ledger: gather yield, need decay, birth chance and death risk are computed through one
  registry where each system enters a named factor; first bit-identical, then the product is
  bounded (e.g. [0.5, 1.5]) and the Colony Report shows the active factors ("food yield x0.62:
  winter x0.45, festival x1.1 ...").
- R4 one decision chain: policy, then steward, then a single engine safety guard. Reflexes that
  duplicate decisions (emergency gathering, water priority boost, brewery pause) become steward rules
  or levers; the emergency reflex moves once growth is controlled (S3-0).
- R5 three-level config: base, then scenario, then training profile; economic values are never
  restated in override layers, enforced by a contract test that flags restated core keys.
- R6 sensitivity screen (Morris elementary effects) on the remaining core keys with the 24-game plan;
  keys without measurable effect are frozen and leave the tuning surface.
- Pass: R3-R5 refactors bit-identical before any behavior change; <= ~50 core keys, each with a
  measured effect; no restated economic values across layers (test green); one documented decision
  chain; the Colony Report explains active modifiers; scorecard unchanged within noise after the
  bounded ledger.

Status 2026-11-25: step R done (R1-R6).
- Dead keys (E24): trace tool `scripts/config_trace.js` + `scripts/audit_config.js`; 21 dead paths
  (84 lines) deleted, games bit-identical.
- R1 (E25): raids, landmarks, Underrealm and ruins are economic; schism, social drama and wildlife are
  narrative drags; endgame, festivals, prestige, villages and world legacy never act within 8k ticks.
- R2: 4,253 values; 298 never read because their situation never occurs; 50 core tuning keys listed in
  `scripts/audit_config.js` (`CORE_KEYS`), everything else frozen.
- R3: `src/simulation/modifier_ledger.js`; gather yield (11 factors), need decay (11) and birth chance
  (5) go through it, bit-identical; bounds `simulation.modifierBounds` (yield 0.35-1.6, need decay
  0.8-1.4) sit just outside the observed range (yield 0.40-1.34, need decay 0.86-1.25 over ~2,900
  samples), so they never bind today but stop runaway stacks; Colony Report Economy page "What
  drives the economy" shows the multiplier and its strongest factors.
- R4: decision chain policy -> council (steward) -> engine defaults, with emergency gathering as the
  single engine guard; priority boosts adjust only default weights (E26); the Council row reports who
  decided how many groups.
- R5 (E27): training and eval overrides keep only profile keys (`events`, `ai`, `merchant`,
  `endgame`); a contract in `test_core_simulation_contracts.js` fails on any non-profile section or
  core key in them.
- R6 (E28): `experiments/sensitivity_screen.js` (100 variants, ~3.2 h); 18 keys move outcomes and form
  the tuning surface (`CORE_KEYS`), 32 are frozen (`FROZEN_KEYS`, still protected from overrides by the
  contract). Water dominates: thirst decay, thirst threshold and water yield move population by
  100-160 dwarves for a +/-25% change, so the economy sits on a knife edge on the water side;
  lifespan and housing labor come next. Inputs for S3: S3-0 growth control must reason about water
  first; S3a founder ages touch the two lifespan keys; S3d variety ranges must stay narrow on the
  water keys or extinction rates jump.

### S3. Simulation fairness and earned progress (D6)
One sub-change at a time, each A/B'd with `--set` before it becomes a default:
- S3-0 growth control (first, E22): births follow sustainable food and water production rather than
  a stock snapshot, so colonies stop overshooting into famine. Pass: with the emergency reflex
  lowered to a last-resort 0.15, the standard game at 20,000 ticks (8 seeds) has no more extinctions
  than today (steward 2/8) and keeps the 8,000-tick gains of E22.
- S3a founders: spread founding ages and fertility windows (config-driven jitter) so the colony
  ages continuously.
- S3b progress pacing: Underrealm depth and landmark stages reachable by good play in the tight
  economy (requirements scaled to the colony, not to 600-dwarf settlements).
- S3c deep-raid counterplay: a defense or guard decision with measurable effect on deep-raid deaths.
- S3d per-game variety (D11): each game draws its own parameters from wide, config-driven ranges
  (winter severity, gather yields, raid frequency and strength, map resources), deterministic per seed
  and applied in the game, training and evaluation alike; part of them is visible in the observation,
  the rest must be inferred. Pass for S3d: the best fixed posture (default, gov:0, steward variants)
  differs between at least a third of the games, and no fixed posture wins more than 60% of paired
  games against the others.
- Pass (scorecard, 48 games): default median drawdown between 4,000 and 8,000 ticks <= 25%
  (today ~37%); default extinctions <= 1/48 at 8,000 ticks and <= 3/48 at 20,000; neglect at least
  50% below default; good play (gov:0 or steward) reaches median Underrealm depth >= 1 by 8,000
  ticks; the leverage probe shows the new defense decision moving deep-raid deaths with |z| >= 2.

Status 2026-11-25: S3 done, pass partly met (E29-E32).
- S3-0 (E29, E30): the 20k collapse was one synchronized generation aging out, not famine. Birth
  budget `population.reproduction.growthCap` (25% a year, floor 20 births a year) with the emergency
  reflex lowered to 0.15: eval avoidable deaths halved, progress +50%, 20k extinctions 10 -> 7 of 32
  seeds. At 40,000 ticks every variant still loses 4-6 of 16 colonies to a water-overuse trap (births
  blocked longer than the fertile window): the long-run growth decision is the S4 lever's job.
- S3a (E30): founder ages and per-dwarf lifespan jitter (`population.aging.lifespanJitter`, 0) below
  z 2; not adopted.
- S3b (E30): depth target already met; landmark stages saturate (15/15 in 46 of 48 games), so they
  no longer separate good from bad play.
- S3c (E31): Underrealm guards cut deep-raid deaths (z -3.6) at a progress cost (z -4.3); no code
  change, lever candidate for S4.
- S3d (E31): per-map world profile on by default; game-dependent best settings appear for growth at
  20,000 ticks, not for governor postures at 8,000.
- Scorecard v3 (E32): steward 166 at 8k, everything-on -11% at 8k but -40% at 20k; 20k extinctions
  4/32 and the neglect gap remain open. Session `experiments/runs/2026-11-25_s3` (git-ignored).

### S4. Strategic levers and action space v2 (D1, fresh training)
Give the AI 6-8 high-level decisions with a real trade-off and hand everything else to the steward.

S4a lever audit (no AI change, ~3 minutes per candidate). First widen capped governor ranges (D10)
so existing levers are judged at a meaningful extreme. For each candidate, move the underlying
config threshold to a low and a high setting with `challenge_probe.js --set` (players `default`,
steward and `neglect`, 48 games, 8,000 ticks; 20,000 ticks for growth and reserves) and record the
paired effect on final population, avoidable deaths and progress:

| Candidate lever | Trade-off | Config it replaces today |
|---|---|---|
| Growth rate | more dwarves now vs one synchronized cohort that ages out together (S3-0) and famine after overshoot | `population.reproduction.growthCap.maxAnnualGrowth` (council default from S3-0), `minStockpileRatio`, `resourcePerCapita` |
| Seasonal reserves | safety in winter vs growth and building | `jobs.gatherTriggerRatio` (same in every season) |
| Workforce budget | essentials vs building vs Underrealm vs defense | `population.roles.builderRatio`, `managerRatio`, Underrealm crew ratios |
| Build priority | houses vs fields/wells vs towers vs brewery | `population.housing.buildTargetRatio`, structure guardrails |
| Risk posture | expeditions, Underrealm push and camp deals vs safety | ruins, Underrealm and external-camp intents (binary today) |
| Defense | guards against deep raids vs labor | `raids.defenseAdults`, Underrealm guard mix |
| Rationing | smaller meals in lean seasons (morale and productivity cost) vs starvation | fixed `consumption.*Threshold` and `*Target` |
| Merchant trade | sell materials to buy food before winter vs keeping building stock | automatic merchant trades with a fixed `merchant.reserveRatio` |
| Event choices | accept or refuse caravans, pay tribute or fight, which decree to issue | threshold-based resolution of world events, camps and schism decrees |
| Scouting | spend labor to learn raid timing and winter severity in advance | none (no forecast exists) |

Growth is the lever whose cost arrives last: a boom at tick 3,000 is paid at 10,000-12,000 ticks
when that cohort dies of old age, far beyond the ~1,000-tick discount horizon and the 8,000-tick
gate. No dedicated birth reward (it would teach births, not judgment): the outcome reward already
pays population over time and charges extinction. It becomes learnable only with the age structure
in the observation (S6) and long-horizon training from mid-game snapshots (S5). Check: with the
lever free, the policy must beat both the council default and maximum growth on 20,000-tick games;
if it settles on maximum growth, the horizon is still too short.

Event choices are rare discrete decisions: expose them as masked heads that act only when an offer is
open. Scouting only becomes useful after S3d makes games differ.

A candidate becomes an AI lever only if one direction moves an outcome with |z| >= 2 and the
best setting differs between scenarios or seasons (otherwise a fixed steward rule is enough).

The S4a audit (E33) showed the strongest levers pay at 8,000 ticks and cost at 20,000 (growth,
risk), so a policy trained on today's ~1,000-tick horizon and promoted by the 8,000-tick gate would
learn "grow fast, risk everything". The training changes once planned for S5 and S6 therefore land
in S4, before the first fresh training (decision 2026-11-26):

S4b action space v2: keep the four job weights (they carry the per-resource observation rows) and
replace the festival and the 28 governor heads with one head per lever that passes S4a, initialized
to the council posture; the council fills every group no head decides.
S4c strategic cadence: one decision every N ticks for training, gate and game (sweep 10, 20, 40 on
a short run, keep the best), with gamma per decision set for a ~10,000-tick horizon.
S4d mid-game snapshot starts (described in S5 below): a bank of states from 2,000-16,000 ticks of
council and current-policy games, refreshed every chained run; part of the episodes start from tick
0 (growth decisions), part from the bank (where their cost is paid), with shorter episodes.
S4e observation: age structure (child, fertile-adult and old-age shares, births in the last year,
growth budget) and food/water autonomy in ticks; S1 parity check after the change.
S4f dual-horizon gate: promote only if the 8,000-tick `rpp` gate passes and the 20,000-tick check
(16 standard games) is not worse than the incumbent.
Then one fresh training with 3 replicates.

Pass: every exposed lever moves an outcome with |z| >= 2 in the leverage probe; trained policy beats
the council by >= 10% final population with z >= 2 on 20,000-tick games and is not worse at 8,000
(48 games, 3 replicates); no more extinctions than the council at 20,000; worse than the council in
at most 3 of 12 scenarios; fewer action heads than today (33).

Status 2026-11-26: S4 closed, pass not met (E33-E35).
- Built and kept: five levers (growth rate, reserves, builders, Underrealm share, ventures) as 9-head
  action space v2 (`src/simulation/levers.js`, `ai.levers`); seven strategic inputs (S4e); snapshot
  starts (`scripts/build_snapshot_bank.js`, `train.py --snapshot-bank/--snapshot-prob`, ai_server
  `autostep`/`save_snapshot`/snapshot reset); dual-horizon gate (`canonical.longHorizon`);
  evaluators use each policy's own action list, so v1 and v2 policies compare under one config.
- Measured: cadence 10 best of 10/20/40 (E34); replicates 1-2 at 1,920 episodes: +14% and -6% at
  8,000 ticks, both below the council at 20,000 (E35). Production `models/` unchanged (v1).
- Suspected cause: policy entropy grows during v2 training under the schedule tuned for 33 heads.
  The S4 fix screen (E36) showed the schedule barely moves the noise (log std stays at its init
  within a run); the likely bottleneck is per-decision independent exploration noise, which S5
  addresses first.
- Not done in S4: cadence 10 is not yet the default of `train_wrapper` phases, the gate or the game
  (`ai.stepTicks` stays 5 for the v1 policy); S1-style JS/Python parity run on a v2 policy.

### T. Training foundation (D7, D13; decision 2026-11-26) - done 2026-11-27
S4-E36 showed the training stack had become the main source of cost and doubt: the E35 recipe lived
only in ad-hoc `--set` flags and had to be rebuilt by hand, the snapshot bank was lost with its run
folder, trainer, gate and game used three different cadences (2, 2 and 5 ticks) while v2 policies were
trained at 10, and the train/serve bugs of E20 and E27 both came from overlapping layers (~15,000
lines across `train.py`, `ai_server.js`, `train_wrapper.js`, `regression.js`, `promote_best.py` and
`train_continuous.js`; 709 config values in `ai.training`). The game side stays frozen during T.
Goal: one recipe, one command, one evaluator, one gate; every run repeatable from its own folder.
- T0 cleanup: stale workbook, per-seed regression folders and old run folders removed.
- T1 one recipe: `ai.training.recipe` holds every run-shape knob (cadence, gamma, workers, seeds, noise
  hold, stable termination, snapshot bank, per-phase episodes, episode ticks, difficulty, epochs,
  batches, learning rate and entropy schedule); `scripts/train_recipe.js` (`npm run ai:train:recipe`)
  freezes the phase configs and the effective recipe into the run folder, builds or reuses the
  snapshot bank (cached by config, bank shape and start policy; a chained run `--from` a policy
  rebuilds it with that policy playing `policyShare` of the games), runs the phases and refuses to
  finish if `models/` changed. The cadence belongs to the policy: the trainer writes `stepTicks` into
  the policy file; the game, `ai_server` autostep, `challenge_probe` and the snapshot builder use it;
  `eval_paired.py` (new `--ticks`) and `promote_best.py` refuse a different cadence instead of
  silently using it. No tick ceiling on what training sees: stable termination is off (it cut settled
  colonies out of training) and the bank covers 2,000-40,000 ticks; episodes stay ~2,800-tick
  segments with time-limit bootstrap (the effective horizon is set by gamma, ~10,000 ticks).
- T2 lean v2 trainer: a PPO trainer for lever heads only, reusing `ai_server`; every fix of the old
  trainer (output-preserving return rescaling, time-limit bootstrap, observation normalization, value
  clipping) ported with a test. Parity: with `stableTermination=true` and the E36 bank it reproduces
  the E36 control within noise; then a new baseline on the default recipe (3 replicates vs council).
- T3 one evaluator and one gate, both in ticks and at each policy's own cadence: 8,000 and 20,000
  ticks vs the council (council results cached per config); one command writes the full scorecard.
- T4 delete the old stack: v1 heads, legacy observation layout, wrapper profiles, continuous
  training, regression profiles, `exp_run.js`; `ai.training` from 709 values to ~50, guarded by a
  contract test.
- T5 close the loop: train and promote a v2 policy with the new stack (even if only level with the
  council) so `npm run ai:play` works again; regenerate baselines.
- Pass: two runs of the same recipe give bit-identical weights; one command per run, evaluation and
  gate; no run-shape value outside the recipe; `npm test` green; `npm run ai:play` runs a v2 policy.

Status 2026-11-26: T0 and T1 done.
- T1 checks: `npm test` green with the new `scripts/test_recipe_contracts.js`; `eval_paired.py --ticks`
  runs a v2 policy at its own 10-tick cadence and rejects `--step-ticks 2`. Determinism of the old
  trainer held at 16 episodes but failed at 64 (E37), so it moved into T2.
- Not measured yet: stable termination off and the 40,000-tick bank change the recipe against E36;
  T2 measures the new default against the parity setting.

Status 2026-11-26: T2 built and checked (E38); the new-default baseline is not run yet.
- `python/trainer_v2.py` + `python/v2/` replace `train.py` for v2 runs: compact transport only (no
  Python observation code), action ids from config, per-episode settings as pure functions of run
  seed and episode number, fixed scenario weights (the adaptive sampler is gone), weight version per
  episode fixed by `policyLagBatches`, everything else read from the run folder. `scripts/train_recipe.js`
  calls it; `python/test_trainer_v2.py` (inside `npm test`) guards numeric parity with the old trainer
  (while it exists), JS/Python inference parity and policy round trips, and a source check forbids the
  trainer from reading run-shape keys outside the recipe.
- `ai_server.js`: episode tick limits count from the episode's own start tick (E38).
- Worker count is a pure speed knob: 4, 5, 6, 7 and 9 workers give identical weights. Time for 160
  foundation episodes: 6 workers 198 s, 7 workers 201 s (the 4- and 5-worker runs overlapped another job
  and are not comparable); the recipe keeps 7.
- Left for later in T2: the new-default baseline (3 replicates x 1,920 episodes, ~1 h each, plus the
  40,000-tick bank build, ~30-40 min once) against the council at 8,000 and 20,000 ticks.

Status 2026-11-26: T3 built and checked (E43).
- `scripts/scorecard.js` is the single evaluator: `experiments/challenge_probe.js` plays every player
  in-process (a policy at its own `stepTicks`, the council at `ai.evaluation.councilStepTicks`) on the
  `ai.evaluation` horizons; results are cached in `.cache/scorecard/` by simulation sources, probe
  source, evaluation version, config, horizon and player content, so the council and an unchanged
  incumbent are played once per game version. `--gate` judges a candidate against the best v2 policy
  (the council while `models/` holds only the v1 policy); `--promote` writes `models/policy_best.*`
  only on a pass. `experiments/replicates.js` scores replicates through it.
- Contracts (`scripts/test_recipe_contracts.js`): settings validation, the three gate rules, refusal of
  policies without a cadence, reproducible scorecards, cache hits, same games for every player.
- `eval_paired.py`, `promote_best.py` and `ai.training.promotion` remain for v1 policies until T4.
- `scripts/train_recipe.js --bank-only` builds (or finds) the cached snapshot bank and stops, to prepare
  a machine ahead of a run. The bank cache key hashes the whole config, so any config edit (even
  `ai.evaluation`) rebuilds a bank whose content is identical; banks stay out of git (250-400 MB of
  binaries, invalidated by T4) and are moved between machines by hand with `--bank <dir>` if needed.

Status 2026-11-26: T4 done (E44).
- Deleted: v1 heads, legacy observation layout, wrapper profiles, continuous training, regression
  profiles and baselines, `promote_best.py`, `exp_run.js`, `eval_paired.py`, `leverage_probe.py`,
  `analyze.py`, the CI workflow (it trained with the old stack and never installed torch) and the v1
  models. `npm run ai:play` refuses to start until T5 promotes a v2 policy; saves that carry a v1
  policy are refused with a message.
- `ai.training` holds `recipe`, `trainer` (17 keys: algorithm hyperparameters and the feature list),
  the two profile overrides and `randomization`: 185 values instead of 772, all read by the v2 stack,
  guarded by `testTrainingConfigSurface` in `scripts/test_recipe_contracts.js`. The ~50 of the plan is
  met without the feature list and the recipe's 20 bank ticks; the scenario catalog is game content
  and moved to the top-level `scenarios` section (the game's scenario templates read it too).
- Stable termination is gone (`ai.termination`, the profile and `recipe.stableTermination`): only
  extinction ends an episode early.
- Tests that needed a policy use a seeded v2 fixture; the old-trainer parity test retired with
  `train.py` (E38 stands as the record).

Where we are (2026-11-27):
- Done: T0-T3 (pushed, e77e8f7 and a797a67) and T4 (E44, a9b5219); E42 run
  and recorded: persistent exploration wins at 8,000 ticks and loses at 20,000, not adopted.
- T5 (1) done: the gate (E45) adds 20k guards on population, extinctions and avoidable deaths to the
  `rpp` guard (all at one SE, the section 6 rule) and refuses every E42 replicate.
- T5 (2) diagnosed (E46): the reward rewards boom-and-bust; candidate fix = drawdown + heavy extinction terms.
- T5 (2) measured (E47, 2026-11-27): with drawdown 1 + extinction 2,000 and `populationToPeak`, the
  persistent-exploration recipe gains +86 dwarves at 8k and +43 at 20k over the council (E42: -28),
  avoidable deaths at or below the council; r2 and r3 pass the gate, r1 fails at 8k after a late KL
  drift (0.06-0.37 from episode 1,320). Extinctions 14/96 vs 12/96: closed only partly.
- T5 (3) diagnosed (E48): the KL drift is a log-probability bug. The PPO ratio rebuilt each action's
  pre-tanh value from the squashed action clamped to +/-0.999 (|pre-tanh| <= 3.8); on real late-foundation
  rollouts r1's final policy saturates the deep lever in 27% of decisions and shows KL 0.286 with
  unchanged weights (r2 0.0045, r3 0.0009). Those samples get a ratio near e^-8, always count as clipped
  and push the gradient toward an action never played. Fix: rollouts store the exact pre-tanh sample and
  the ratio uses it (zero-update ratio exactly 1, `python/test_trainer_v2.py`). E48 (E47 recipe + fix):
  training KL <= 0.025 everywhere; 8k pooled +80 (z 5.4), 20k pooled +13 (z 0.55), avoidable deaths below
  the council in all three, extinctions 13/96 vs 12/96; only r3 passes the gate. Over E47 + E48, 3 of 6
  replicates pass; E47 r3 is the strongest (8k LCB +0.021, 20k population +48, avoidable -5).
- T5 (4) done (2026-11-27): E48 r3 promoted against the council (`npm run ai:promote`; 8k `rpp` LCB
  +0.0079, 20k population +33, extinctions level, avoidable deaths -8.6); `npm run ai:play` loads it
  (cadence 10 ticks). The headless benchmark plays no policy, so its baseline is unaffected (it
  refreshes itself on the config change).
- Persistent lever exploration is the recipe default (2026-11-27): `leverNoiseHold` 280, `leverLogStdInit`
  0, the recipe of E47 and E48 (6 replicates). A default run of replicate 1 gives E48 r1's weights
  bit for bit (session `2026-11-27_default_check`; the bank was rebuilt under the new config key with the
  same 753 snapshots).
- T closed (2026-11-27): every pass criterion holds (identical weights for two runs of one recipe, one
  command per run, evaluation and gate, no run-shape value outside the recipe, `npm test` green,
  `npm run ai:play` runs a v2 policy). Milestone checks with the promoted policy: `validate_scenarios.js`
  PASS 25/25 (canonical `compound_crisis` 8,000 ticks: final population 168;
  `debug/scenario_validation_latest.json`); the headless benchmark baseline, last generated at S2
  (d0953dc), was refreshed for the current game (no-AI, 4 seeds x 8,000 ticks: mean population 167).
- Future candidates face E48 r3 as the incumbent.
- S5 first test (E49, 2026-11-27): chained runs with the full recipe from E48 r3 fail the gate 0 of 3
  (more extinctions and avoidable deaths at 20k); chaining is paused.
- Training analysis (E50, 2026-11-27): the 20k signal is mostly noise (D14), the four job-weight heads
  are inert, fixed levers give ~70% of the 8k gain, the hard birth block drives the long-run extinctions.
  Step (1) done as E51, step (2) as E52 (hard birth block removed) and step (3) as E53 (levers-only:
  8k level, 20k worse, not adopted), 2026-11-27. Long training episodes (E54) do not fix the horizon on their own: 0 of 3 pass, replicates split between a cautious and a boom player. Proposed next steps, cheapest first: (1) measurement: 20k guards on mean second-half population, 8k
  scored first and 20k only when 8k passes, replicates stopped early when the first one is clearly
  behind; (2) game: replace the hard birth block with a graded one, measured with the simulation
  protocol; (3) one fresh cycle with levers-only actions (5 heads) and a foundation checkpoint at 960
  episodes; (4) per-subsystem random streams (common random numbers) only if (1) still leaves the 20k
  effects unresolved.

### A. Autonomous training with guardrails (decision 2026-11-27)
Goal: train and judge models without supervision, as the old `npm run ai:train` loop did, but with
checks that tell a broken run from a run that does not improve, so every hour of training ends in a
recorded verdict. Every promotion failure so far came from a defect in the chain (observation
mismatch E20/E27, log-probability bug E48, misaligned reward E46, birth trap E52, 20k noise E50), not
from a lack of compute.
- Guardrail ladder, cheapest first: (1) preflight before training (parity, zero-update ratio,
  determinism smoke, recipe and bank checks); (2) live health during training (KL, critic explained
  variance, extinction share, exploration collapse, non-finite values, stored vs recomputed
  log-probabilities) with an automatic stop and a written reason; (3) learning curve on the real
  metric (checkpoints scored at 8k against the champion); (4) the staged gate (E51); (5) a registry of
  every candidate with its verdict.
- `npm run ai:train`: cycles alternate fresh runs (new seeds) and gentle continuations of the champion
  (low learning rate, to be measured first: E49 showed the full recipe drifts); a candidate that
  passes the gate is promoted automatically, the previous champion stays restorable (`ai:rollback`);
  a run stops at its time budget (`--hours`) or after N cycles in a row with neither a promotion nor
  learning-curve progress; `npm run ai:status` explains the registry in plain language in the terminal.
- Phases: A1 preflight and live guardrails; A2 registry and `ai:status`; A3 the `ai:train` loop and
  one unattended night as its validation.
- A1 done (2026-11-27): `npm run ai:preflight` (config, champion, trainer tests, two-run determinism,
  ~1 min, `debug/ai_preflight_latest.json`); trainer guardrails from `ai.training.recipe.guardrails`
  (KL above 0.1 for 3 log windows, critic explained variance below 0.2 after 240 episodes,
  extinction share above 0.5 for 3 windows, lever log std below -3, non-finite losses or weights,
  stored vs recomputed log-probability every 50 decisions) end a phase with `guardrail_<phase>.json`;
  `--bank` refuses a bank built for another episode length (the E54 false start). A micro training
  with the guardrails gives the same weights as before them; each rule is tested to trip (E47 r1's
  drift would have stopped at episode 1,600).
- A2 done (2026-11-27): candidate registry `models/registry.jsonl` (`scripts/ai_registry.js`, append-only,
  one JSON line per verdict, latest line per key wins): `scorecard --gate/--promote` and every replicate and
  checkpoint of `experiments/replicates.js` record their gate verdict with the key numbers, the run facts
  (recipe, sets, commit, training time) and the game and evaluation digests; `train_recipe.js` records a
  live-guardrail stop. Only official evaluations enter (the horizons and gate rule of `ai.evaluation`;
  smoke settings and `--config` runs are skipped). `npm run ai:status` prints the champion and its latest
  numbers, the last preflight, every candidate with its verdict and the reasons in words, a marker where
  the game or evaluation changed, and the progress since the promotion (judged, passed, stopped, closest
  miss). The backfill recorded the 15 gated replicates E47-E54 (E48 r3 promoted; 0 of 9 passed since).
  The preflight reads the registry; `train_recipe.js` no longer counts the registry as a change to `models/`.
- A3 done (2026-11-28; built 2026-11-27, validated by the E55 night): `npm run ai:train` (`scripts/ai_train.js`, settings in
  `ai.training.loop`) runs a full preflight, then cycles: quick preflight, a `fresh` run (default recipe,
  new seed) or a `continue` run (the champion's weights and optimizer, foundation 480 episodes at
  learning rate 1e-4 -> 5e-5, entropy 0.002, full difficulty: the gentle continuation E49 asked for, its
  value is measured by the loop itself), the staged gate against the champion, automatic promotion with
  the champion archived in `models/history/` (`npm run ai:rollback` restores it, also after `ai:promote`),
  one registry line. Reps start above 100 and never repeat. It stops at its time budget (`--hours`,
  default 8; no cycle starts that the average cycle of its kind would push past it) or after `patience`
  (4) cycles in a row with neither a promotion nor a new best 8k lower bound against the champion
  (initially E54 r2's -0.0010); a guardrail stop counts as such a cycle, any other failure stops the loop.
  Resumable per `--session`; Macs stay awake (`caffeinate`); `ai:status` shows the loop state. Children
  (preflight, `train_recipe.js` with the Python trainer and its `ai_server` workers) run in their own process
  group, so `kill <pid>` or Ctrl-C stops the loop and the running training at once (fixed 2026-11-28: a
  blocking child used to delay the stop until the training ended; checked by killing a loop mid-preflight,
  no process left). Micro smoke
  (2-game bank, 16 + 8 episodes, 400-tick horizons, temporary champion): fail path, continuation from a
  champion, promotion with archive, promotion of a continuation and rollback all work end to end.
- A4 done (2026-11-28): confirmation on fresh games. E56 showed that the fixed 24-game gate set, used to
  judge every candidate, is selected on: c08 passed it with +0.033 over E48 r3 but held +0.004 (z 0.7)
  on 48 new games. A candidate that passes the gate on the fixed games is now replayed with its comparator
  on `ai.evaluation.gate.confirm.games` (48) fresh games per gate horizon (8k first, 20k only if the gain
  holds), with seeds that are a pure function of the candidate's content (different for every candidate,
  identical on a rerun, kept away from the fixed sets); the same rule applies there with the lower bound at
  `confirm.lcbZ` (1). Only a confirmed pass is promoted. Two independent tests: a candidate with no real
  gain passes both with probability about 0.025 x 0.16 = 0.004, against about 0.025 per try before (16
  tries a night made a lucky promotion likely). The council is not replayed on confirmation games.
  `confirm.poolGuards` (on): the 20k guards are judged once, on the 32 fixed and the 48 fresh 20k games
  together (80 paired games), and the fixed screen is the 8k primary test alone. Four guards at 1 SE trip
  by chance for roughly a third of the candidates that are truly level at 20k; judging them twice (fixed,
  then fresh) would refuse about half of them, one test on 80 games refuses fewer and sees smaller real
  regressions. The primary 8k test stays on fresh games only, the selected-on set never decides the gain. The registry stores the
  confirmation games, seeds and decision; `ai:status` explains a pass that was not confirmed. The gate
  rule, staging and cache folder no longer enter the scorecard cache key, so tuning them keeps cached games.
- A5 built (2026-11-28): a heterogeneous challenge set of easy and hard scenarios. (1) Report: every
  scorecard horizon (fixed, confirmation, pooled guards) carries a per-scenario and per-tier paired
  breakdown; tiers easy / medium / hard come from the council's measured 8k reward (E57,
  `ai.evaluation.tiers`); the registry stores the tier summary and `ai:status` prints one line of tier
  deltas per candidate. (2) Challenge set: the 20k horizon becomes a `mixed` plan, the standard game for
  half the games plus the hard tier (`compound_crisis`, `underrealm_late_gauntlet`, `full_sim`), where the
  long game is decided; with `rotateScreen` the fixed games are re-seeded from the comparator's content,
  so a champion never defends on the games it was selected on (E55-E56) and its challengers share one
  cached screen. (3) Training: `recipe.scenarioFocus` (strength 0 by default) gives more episodes to the
  eval scenarios where the continued policy gains least over the council (multiplier 1 + strength x
  shortfall below the mean advantage / largest shortfall, measured on 48 cached 8k games), frozen into the
  run's phase configs and `run.json`; the bank keeps the catalog weights and its cache key. The loop gets
  a third cycle kind, `focus` (a continuation with strength 1), so it measures focus against plain
  continuation and fresh runs. `challenge_probe.js --plan mixed` plays any list of scenarios and the
  standard game; the eval and standard plans are unchanged (same summaries before and after).
- A5 review fixes (2026-11-28, before any focus cycle ran). An external review found three defects,
  all confirmed in the code, and the check found a fourth. (a) The snapshot bank plays every game without
  a scenario, so half of every training's episodes (snapshot starts) never see a scenario at all, and a
  focused scenario draw was overridden by the snapshot's own config: focus acted on about half of the
  episodes. A focused run now builds its own bank over every positive-weight training scenario (game g
  plays scenario g mod 19, recorded in the manifest; separate cache key) and draws each snapshot start
  among the snapshots of the episode's scenario; fresh and continue runs keep the old bank and draw
  (bit-identical episode settings, checked by the trainer test). The scenario-free snapshot starts of
  fresh and continue runs stay as they are until measured. (b) The focus measured weakness on 8k reward
  while the open problem is surviving 20k: `scenarioFocus.ticks` is 20,000 (48 eval-plan games, reward per
  planned tick scores an extinction zero for the ticks not lived). (c) The patience bar mixed evaluation
  protocols (old fixed games, other rules): it now counts only candidates judged by the same settings,
  game version and fixed gate-horizon seeds. (d) With pooled guards the scorecard played the fixed 20k
  games right after the fixed 8k screen: both short tests now come first, so a candidate whose gain does
  not hold on fresh 8k games never plays its 20k games (32 x 20,000 = 640,000 planned ticks saved per such
  candidate; same verdicts). `experiments/reward_screen.js` looked for a `standard` 20k horizon that A5
  removed and now records on the guard horizon, whatever its plan.
- A6 built (2026-11-28): the gate also rewards the long game, and the loop spends less on fresh runs.
  (1) Long-game path (`ai.evaluation.gate.longPath`): a candidate that fails the 8k path is still promoted
  when it is not worse at 8k on the fixed games (upper bound at guardZ not below zero), its 20k reward per
  tick gain is at least +0.005 with lower bound (z 1.96) above zero on the fixed 20k games (re-seeded from
  the champion), the gain holds on 48 fresh 20k games (z 1), the 8k reward is not worse beyond 1 SE over
  the fixed and fresh 8k games together, and the other 20k guards (second-half population, extinctions,
  avoidable deaths) hold over all 20k games. Each stage plays only what the next needs: a candidate worse
  at 8k plays nothing more, one level at 8k plays its fixed 20k games (32 x 20,000 ticks), only a clear
  fixed 20k gain plays the fresh games. Before it, a colony that survived the long hard games far better
  could never be promoted while level at 8k. (2) One fresh run every five cycles (`continue, focus,
  continue, focus, fresh`): over E55 and the 2026-11-28 runs fresh runs took 7.5 h for 0 promotions in 11,
  continuations 2.9 h for 2 in 10. (3) Every scorecard records its cost (seconds, planned ticks actually
  played, cached games excluded) and the registry keeps it, so each filter's saving can be counted.
  A second review, before any run under A6, reproduced two defects, both fixed with contracts: a candidate
  level at 8k failed the staged 8k screen, which listed 20k as skipped, and the long path then never
  played the 20k games (the very case A6 is for); and a long-path promotion crashed the verdict printout
  (a guard without a bound). `experiments/reward_screen.js` now ranks rewards by the 20k second-half mean
  population by default (`--goal latePop`, the scorecard's guard metric; `--goal final` keeps the old goal).
  A third review closed two promotion holes and three wastes: `ai:promote` promoted on a non-official
  (`--set`/`--config`) evaluation (now only into another `--incumbent`, like `ai:train`); a champion promoted
  from a checkpoint has no trainer state and made the next continuation fail (it now starts with a fresh
  optimizer); the long path played the fresh 8k games after its fresh 20k test had already failed (up to
  768,000 planned ticks, now staged); a cycle kind with no history was given no time estimate (now the
  longest average of the other kinds; a call always starts its first cycle); `reward_screen` reused
  recordings of other games (now refused unless plan, seeds, scenarios, ticks and game count match).
  A fourth review: the official-evaluation digest covered only horizons and gate, so `rotateScreen`,
  `councilStepTicks` and the eval-plan scenario list could be changed with `--set` and still count as
  official; the digest now covers every setting that changes the games or the verdict (staging, early
  stop, cache folder and tiers excluded; registry rows before it show as another evaluation). The long
  path now judges its other 20k guards before playing the fresh 8k games, and `reward_screen` reuses a
  recording only for the same policy content.
- A7 done (2026-12-01): a quiet console and an hour budget sized into cycles. `npm run ai:train -- --hours <h>`
  plans the cycles that fit before it starts (`npm run ai:train:plan` shows the plan without training): each
  cycle's estimate is its training episodes at `ai.training.loop.estimate.secondsPerEpisode` (4.8 s, E84: 4.4
  s continue, 5.1 s focus; replaced by the session's measured pace once a cycle ran) plus `evaluationHours`
  0.4 (E84: 0.3 h on a fail, 0.5 h on a promotion), `focusHours` 0.4 for a focus cycle and `bankHours` 0.5 when
  its snapshot bank is not cached (E84: 0.4-0.5 h; `train_recipe.js` `plannedBank` computes the bank's cache key
  with the run's own code path, checked against the three cached E84 banks); a cycle starts only if its
  estimate ends within the budget, and a budget below one cycle refuses to start (the old rule estimated from
  the session's averages and always started the first cycle). After a promotion the next continue and focus
  cycles each rebuild their bank, so a 3 h budget fits one cycle and 8 h four. The console shows the plan,
  one health line at every stage change and every `report.everyMinutes` (15) minutes (cycle, stage: start
  snapshots k/n, weak-scenario check, training phase and percent from the trainer's live metrics file,
  judging; training health from the latest log window: OK, or WATCH with a plain reason when the update size
  exceeds `report.watch.kl` 0.05, the value fit falls below `valueFit` 0.5 after the guardrails'
  `evAfterEpisodes`, or more than `colonyLoss` 25% of training colonies die; time left in the cycle and the
  budget) and one verdict per cycle, green PROMOTED or orange NOT PROMOTED / STOPPED, with the main 20k
  numbers against the comparator and the gate's reasons from `ai:status`. Child scripts, scorecards and
  trainer summaries go to `<session>/train.log` (`--verbose` streams them too). Report only: training,
  evaluation and promotion are unchanged (contracts `training_loop`, `train_report`).
- A8 done (2026-12-01): hardware auto-sensing (`scripts/hardware.js`). `ai.training.recipe.workers` is
  `"auto"`: every command reads the chip (macOS `sysctl hw.perflevel0/1.physicalcpu`, memory) and uses
  `P + efficiencyShare x E - reserve` workers (training reserve 1 for the PPO update, evaluation reserve 0),
  capped by `(memory - systemMemoryGB) / memoryPerWorkerGB` and `max` 16; `train_recipe.js` freezes the
  resolved training count into the run folder's `recipe.json` (the trainer reads a number), snapshot banks,
  focus checks and scorecards use the evaluation count; a number keeps its old meaning. Measured in E85
  (speed only, identical weights); the `Machine:` line of `ai:train` shows the chip and counts. The training
  guide `TRAINING.md` (routine, commands, annotated output, theory, best practices) joins the Markdown set.
- First run under A6 (E60, 2026-11-28): six cycles in 2.13 h, stopped by patience, no promotion. The staged
  long path cost little where it should (four candidates worse at 8k stopped after one 8k scorecard) and
  played the 20k games for the two level ones; its fresh 20k stage refused c02, which had passed the fixed
  20k bound by +0.00003. Run-to-run spread inside one kind exceeds the gate's standard error, so the kinds
  are compared on the registry over several runs, not on one session.
- Method rules kept with it: check "is it correct?" before "is it better?"; judge on the real
  objective, not the training reward; know the noise before deciding (E50); replicate before
  concluding; change one thing at a time; always compare with trivial strategies (council, fixed
  levers, `neglect`); fix the promotion rule before seeing the numbers.

### G. Game v2: a colony that lives off its land, grounded demography, a wise council (D5, D6, D9, D11, D13, D14; decision 2026-11-29)
Goal: replace the stock-driven birth rules that cause the boom-and-famine cycle (E61, E63) with
rules grounded in what the colony produces, give dwarves a stable workforce, give the council and
the trained policy the signals of their own means and of the environment, then reset training once
on the new game and freeze it so models can grow steadily. Approved direction (2026-11-29): births
follow production (the stock factor and the growth cap go), one reset with fresh training and a game
freeze after it, the growth lever stays as a family policy. Extended the same day into one coherent
release, game v2 (G1): a self-sufficient food economy on the map (farming with fertility and canals,
herding with mountain pastures, hunting lodges on herd routes, preservation), climate years, health,
families and age stages, castes with experience, techniques, outposts and ecology.
- Facts the plan builds on (code survey 2026-11-29). Food enters from terrain tiles (`food`, `pasture`,
  one unit per trip, then a 40-tick tile cooldown), fields (nodes of capacity 32, +5 every 35 ticks
  times season, weather and irrigation; at most 14, built when the stock ratio falls below 0.6, so
  farming investment reacts to stocks as well), hunting (seasonal herds, 2-3 units per hunt, 7% death
  risk), merchants, camp caravans and world events; no natural food nodes at start. A dwarf eats
  about 3.8 food and 5.6 water per 800-tick year, children as much as adults. Roles (`gatherer`,
  `builder`, `manager`, `brewmaster`) are soft: any idle adult takes any job, a role change waits 200
  ticks, there is no skill or experience. Elders work like adults. No state counter measures
  production: `foodAutonomy` and `waterAutonomy` are stock divided by need, and the refinement
  telemetry counts only plain gather trips outside state. Births: base chance x stock-per-capita factor
  (2 units) x crowding (`softCap` 620) x morale x season x myths, a yearly growth budget
  (`growthCap.maxAnnualGrowth` 0.25, lever 0.1-0.6), a home for the couple and a birth cost.
- G0 Production ledger (measurement, no game change). `state.production`: units delivered to the
  stockpile per resource and source (terrain, nodes, fields, hunts, trade and caravans, events;
  conversions such as brewing kept apart), units consumed (meals, birth cost, decay), and per resource
  a one-year exponential average of production and of need (population x steady consumption from the
  need decay and relief values, as `foodAutonomy` computes it) giving sufficiency S = production / need.
  Saved with the session graph (schema migration), shown as Colony Report rows and in `challenge_probe`
  samples. Check: the game is unchanged (`sim_fingerprint` IDENTICAL with the new block ignored, `npm
  test`). Measurement on the E63 games (council, c08): how long before the reserve crisis and the peak S
  falls below 1. Pass: S < 1 leads the reserve crisis by at least 1,000 ticks in most games; if it does
  not, production is not a better birth signal than stocks and G1 is redesigned before any code.
- G0 status (E64): built; its pass criterion failed, so no birth rule was coded on it. G0b done (E65):
  real consumption explained by effective relief, storage ping-pong worth 35-54 dwarves, food capacity per
  world measured (the v2 calibration anchors).
- G1 Game v2: one coherent release (decision 2026-11-29). The components below are designed together,
  built on one branch in the order given, each with its own ledger/telemetry, contracts and a
  diagnosis switch (switches exist to find faults, not to tune results), then judged together against
  the current game with the criteria fixed in G1-M before any number is seen. The current game stays
  reproducible from its commit and through the c08 reference (G4). Map, symbols, legend, Colony Report,
  README and AGENTS change in the same release; old saves are not migrated (saves are pinned to the
  engine build, `src/persistence.js`).
  Calibration anchors measured today (E64, E65): a dwarf eats 3.8 food and 5.6 drink per 800-tick year at
  nominal relief (4.6 and 8.8 with the unit waste), early food comes 25-45% from merchants and camps,
  fields are capped at 14, per-dwarf food supply falls from 9.2 to 6.0 per 1,000 ticks between growth and
  the peak, and the terrain already has `fertile` tiles (low ground near water) and `hill` tiles.
  - V0 Foundations (built 2026-11-29, E66; switches off until the v2 release: `simulation.randomStreams`,
    `consumption.fractionalPortions`, `structures.house.storage.prestoreBelowTarget` false, `simulation.mapLayers`).
    v2 release profile (flipped together at the release): the V0 switches above, `agriculture`, `canals`,
    `herding`, `hunting`, `preservation`, `climate`, `health`, `demography`, `castes`, `knowledge`, `outposts`, `ecology`, `waterWorks`, `trade.rareFood` enabled, `ai.steward.levers` on,
    `structures.brewery.waterCostPerTick` 0.3 and `grainOnly` true, `display.livingMap` enabled with landmark
    and temple radius capped at 1, `landmarks.max_active` 3 and districts off,
    `population.aging.adultAge` 600 and `fertileStart` 1000, `population.reproduction.cooldownTicks` 500 and
    `baseChance` 0.003, `resources.terrainAllowed.food` = [`food`]
    (pastures belong to herds), plus the later components as they are built.
    (a) Per-subsystem random streams: `src/session_random.js` derives one deterministic stream per named
    subsystem (births, deaths, weather, climate, wildlife, raids, events, disease, jobs, ...) from the
    game seed, so a different decision in one system no longer reshuffles every other one; this gives
    paired evaluations common random numbers (D14: today per-seed correlation 0.0-0.44 at 20k) and
    isolates new systems. (b) Eating without waste: a dwarf eats the fraction of a unit that brings the
    need back to its target, so consumption equals need (today 21% food and 58% drink is lost to whole
    units). (c) House storage without the ping-pong (`prestoreBelowTarget` false, E65). (d) Map layers
    as flat typed arrays in state (fertility, irrigation, elevation kept from terrain generation, forest
    density, herd-route weight, pasture capacity), updated on intervals (every season or on change, no
    per-tick full scans). (e) A year counter in the season state. (f) The production ledger extended to
    every new source and use (fields, farms, mountain pastures, lodges, preserved food, spoilage).
  - V1 Agriculture on the map (built 2026-11-29 behind `agriculture.enabled`; changes made while building:
    a dry field yields a rain-fed 45% and irrigation lifts it to 100%, because on some maps no plain lies
    near water; fields cost labor (a `till` task), not wood; first values 28 food per harvest, 36 sowing
    and 48 harvest work ticks; smoke run seed 101 with V0 on: 134 fields, 57% of the food, 237 dwarves at
    8k against 35 without farming). A field is a single-tile structure on `fertile` or `plain` ground; no
    count cap. Irrigation per tile: 1 within `agriculture.irrigation.naturalDistance` (3) tiles of a
    river or lake, falling linearly to 0 at 6, raised by canals (V2). Seasonal cycle: sowing in spring
    (work per field), growth in summer, harvest in autumn (yield = `harvestPerField` x fertility x
    irrigation x climate (V6) x techniques (V10)), nothing in winter. Fertility per field tile in [0.2, 1]
    (`fertile` starts at 1, `plain` at 0.7): each harvest lowers it by `fertility.usePerHarvest` (0.12),
    a fallow season raises it by `fertility.fallowRecovery` (0.2); crop rotation (V10) halves the loss.
    Calibration target: at full fertility one provider feeds 3-4 dwarves, so providers are 25-35% of
    adults; the fertile land of a map supports 150-400 dwarves depending on the seed.
  - V2 Irrigation canals (built 2026-11-29 behind `canals.enabled`; changes made while building: a project
    is found by searching outwards from water or a canal tip, at most 12 tiles, for the tile that would
    irrigate the most dry fertile ground, so a path always exists; canals extend only from water or a
    canal tip and need a minimum gain, so they form lines and branches, not bands; 3 seeds at 8k: 22, 44
    and 54 canal tiles). A canal is a line of tiles dug from a river or lake (work, stone and wood per
    tile); each canal tile raises the irrigation of tiles within 2 by 0.5 (capped at 1), so plains far
    from water become farmland. Condition decays by 0.1 per year and builders repair it; a broken canal
    irrigates nothing. Canals are drawn on the map, so each seed shows where the colony reshaped its land.
  - V3 Herding (built 2026-11-29 behind `herding.enabled`; produce accumulates in a farm store brought in
    by `tend` tasks; 2 seeds at 8k with V0-V2 on: 5-8 farms, 19-24% of the food, herds up and down every
    year, no winter losses). Farms: a structure on `pasture` or `plain` grass with a grazing radius (3); its herd
    yields food continuously in proportion to herd size, the herd grows towards the grazing capacity
    and overgrazing lowers that capacity (recovering when relieved). Mountain pastures on `hill`
    tiles: high capacity in summer only; herders take the herd up in spring and down in autumn
    (transhumance); a herd left up in winter loses animals.
  - V4 Hunting lodges and herd routes (built 2026-11-29 behind `hunting.enabled`; changes made while
    building: hunters leave when a herd approaches and wait at the lodge, herds move every 6 ticks;
    measured: intensity 0.3 with regrowth 1.3 wiped the routes out within a few years, so the defaults
    are sustainable (regrowth 1.5, intensity 0.15; sustainable while (1 - i)^2 x regrowth >= 1) and the
    lever range is where overhunting is learned; lodges gave 2-6% of the food on 2 seeds at 4-12k, death
    risk 0.05 per hunt). Refined the same day (user request): herds stop at up to 4 resting places per
    route (within 2 tiles of water or next to a forest, 12 tiles apart) for 30 ticks, lodges are built by
    those places, and herd speed adapts so a crossing, rests included, takes 80% of a season (it took
    about 720 ticks, longer than a season); lodges then gave 5-6% of the food with stable route stocks.
    At map creation 2-4 migration corridors are computed from the
    terrain (least-cost paths across the map through plains and valleys, seeded); herds travel them in
    spring and autumn. Each route keeps a wild stock: next season's herds = min(capacity, what hunting
    left x `wildlife.regrowth` (1.3)). Lodges are permanent structures next to a route; while a herd passes
    within 4 tiles their hunters take a share set by the hunting-intensity lever. Death risk per hunt =
    0.07 x (1 - 0.7 x experience share) (decided 2026-11-29).
  - V5 Food preservation and the seasons of food (built 2026-11-29 behind `preservation.enabled`, with V13
    behind `trade.rareFood.enabled`; changes made while building: fresh food spoils 0.15% per tick (0.4%
    lost far more than was preserved and pushed dwarves to forage), provisions 0.01%, the field planner
    covers 125% of the need; measured on 2 seeds to 12k with V0-V5 and V13 on: no starvation, provisions
    0.36 years of need, merchants and camps 1-3% of the food instead of 15-40%, foraging still 35-43%:
    a calibration item). Food becomes fresh food (spoils: `spoilage.fresh`
    about 0.4% per tick, half gone within a season) and provisions (smoked meat, grain, cheese: 0.02%
    per tick). Smokehouses and granaries turn fresh food into provisions with labor and a 10% loss, up to
    the granary capacity; dwarves eat fresh food first. The meal resource is folded into provisions.
    Lever: winter reserve target (months of need held as provisions). Harvests in autumn and nothing in
    winter make this the central long-horizon decision.
  - V6 Climate years (built 2026-11-29 behind `climate.enabled`; 12 years on 2 seeds: indices 0.45-1.06 with
    two droughts on one, 0.78-1.21 on the other, no starvation). Each game draws a yearly climate index from a seeded AR(1) process (persistence
    0.6) with rare droughts and harsh winters; it scales harvests, herd growth, pasture and water
    yields. Short weather stays. At each new year the elders' omen (true next-year index plus noise)
    enters the observation and the Colony Report, so foresight is possible but imperfect.
  - V7 Health and disease (built 2026-11-29 behind `health.enabled`; healers are left to V9 castes, the
    investment lever drives latrines; 2 seeds to 12k: 5-6 outbreaks, about 10% of the infected died,
    40-57 disease deaths, large outbreaks in big colonies: a calibration item; `disease` joins the
    avoidable deaths of the reward and the probe). The unused `dwarf.state.health` becomes real: hunger, thirst and cold lower
    it, food and rest restore it. Outbreaks start with a chance per season from crowding (dwarves per bed),
    sanitation deficit and hunger share, spread among housemates and neighbours, stop sick dwarves from
    working and kill the weakest (children, elders, the starving). Healers (a providers' or elders' duty)
    and sanitation works (clean wells, latrines) lower the chance and the spread. Lever: health
    investment. This makes overcrowding and fast booms costly in a natural way.
  - V8 Demography and families (built 2026-11-29 behind `demography.enabled`; v2 profile adds
    `population.aging.adultAge` 600, `fertileStart` 1000, `reproduction.cooldownTicks` 500, `baseChance`
    0.003. Changes made while building: with foraging and trade in the capacity and the old biology the
    colony reached 4,279 dwarves at 20k (capacity tracked population, the field planner kept it at 125%
    of need), so capacity now counts the land (existing fields, `freeLandUse` 0.6 of the free farmable
    land within reach, herds, sustainable hunting) and not foraging or trade, and the farming reach is 14
    tiles per settlement; 2 seeds at 20k: 524 and 679 dwarves, no starvation, births throttled when the
    land filled and resumed when new villages opened land; foraging still 30-57%: a calibration item;
    caste inheritance comes with V9). Age stages: child (0-600 ticks, 40% consumption, no work), apprentice
    (600-1,000, 70%, half output in the caste), adult (fertile to 5,000), elder (from 5,200, 60% output,
    mentor). Births follow production: a couple with a home conceives with base chance x prosperity x
    health x season x myths, where prosperity is a ramp between `sLow` and `sHigh`, never zero (E52), of
    the colony's food capacity: potential supply per dwarf against consumption per dwarf, plus provisions
    in store as months of need. Realised production cannot serve: gathering follows the stock targets,
    so realised supply tracks consumption and its ratio stays near 1 whatever the land could give (V0
    finding, 2026-11-29). Potential supply = measured productivity per provider-tick on each food source
    (from the ledger and the provider labor it took) x provider labor available, capped by what the
    sources can yield this season (field harvest forecast, herd and pasture capacity, route stocks). The stock-per-capita factor, the growth budget and
    the soft cap leave the birth chance. The family policy lever moves `sLow`/`sHigh`. A child tends to
    take its parents' caste (60%) when the council's quota allows.
  - V9 Castes and experience (built 2026-11-29 behind `castes.enabled`; inheritance is deterministic from the
    dwarf id, brewmasters keep their role for now, idle guards train; seed 101 at 10k: 53 providers, 41
    builders, 12 guards, 12 delvers, all Underrealm crews delvers, farming experience 0.51 on average,
    no starvation). Providers (farming, herding, hunting, preserving, wells), builders
    (construction, canals, wood, stone, mines, crafts, brewing), guards (defense, expeditions, ruins,
    Warrior League) and delvers (Underrealm). A caste is set at apprenticeship from the council's or the
    policy's quota and kept for life. Experience lowers task ticks by up to 30% on a ramp that is fast in
    the first two years (named ledger factor `experience`); elders keep their experience and speed the
    apprentices of their caste by 50%. The levy replaces emergency gathering: below a critical food or
    drink sufficiency other castes give a share of their time to essentials at half efficiency.
  - V10 Knowledge and techniques (built 2026-11-29 behind `knowledge.enabled`; healing practice comes from
    recoveries; 2 seeds to 16k: 5-7 of 8 techniques unlocked between 8k and 16k, crop rotation first).
    Practice in each line (farming, herding, hunting, preserving,
    building, healing) and scholars (elders and a share of adults set by the research lever) accumulate
    points; techniques unlock in sequence (crop rotation, irrigation works, smoking, selective breeding,
    better tools, sanitation, herbal healing), each a capped named factor in the modifier ledger.
  - V11 Expansion and outposts (built 2026-11-29 behind `outposts.enabled`; settlement membership and food
    hauling between settlements are left out of v2, the stockpile stays shared; 2 seeds at 20k: 1 and 2
    outposts founded, colonies of 774 and 863 dwarves: colony size is the main calibration item).
    Villages become real outposts: settlers (at least 8) found one in a
    fertile valley at least 15 tiles from the centre with fields, farms or lodges of its own, linked by
    roads; dwarves belong to a settlement, and food moves between settlements by haulers along roads
    (travel time and a small loss). Lever: expansion (hold / found when land runs short). Outposts are
    drawn on the map.
  - V12 Ecology (built 2026-11-29 behind `ecology.enabled`, with the "nothing from nothing" audit requested
    by the user: sawmills made wood from nothing, so in v2 they are logging camps at the forest edge whose
    output fells the trees within 5 tiles (1 wood thins a tile by 0.05; a spent camp is abandoned and a new
    one built where forest remains); breweries need water (0.3 per tick) and cultivated grain only (a credit
    from harvests); mines stay as they are (they take from the mountain, decided with the user); armory and
    workshop crafts, Underrealm nodes, wells and wild tiles already had inputs or natural recharge; 2 seeds
    to 16k: 7-16 camps abandoned, forest density 0.89-0.92 on average, beer brewed from grain). A forest-density layer: logging lowers it, it regrows slowly (`ecology.forestRegrowth`),
    cleared land shows on the map and can become plain; herd routes lose capacity when their habitat is
    cleared. Lever: logging intensity.
  - V13 Merchants and camps. Food and water stay tradable but rare and costly (offered on about one visit
    in six at three times the price); camp caravans carry food only through such deals (decided 2026-11-29).
  - V14 A living map (built 2026-11-29 behind `display.livingMap.enabled`; the v2 profile caps landmark and
    temple stages at radius 1 and 3 active landmarks and turns district rings off; glyphs: fields by stage
    ▢ ⁘ ϒ ¥ ⁚ ▱, canal ═ (the lake keeps ≈), farm ƒ with livestock m, lodge λ, granary Ħ, latrine ʘ, outpost
    hall Ŏ, cleared forest `,`, thinned forest in a darker green; key `o` shows overlays; the zoning rule that
    keeps houses off fertile land is left to calibration). Decided with the user the same day: the legacy echoes
    of past cycles were decoration without gameplay, so their map rendering is removed in every game
    (`src/render/world_legacy.js`, legend entry and symbol; the legacy records stay for the Chronicle, sagas
    and Builders' Guild effects), and landmarks (monuments with build costs and narrative but no gameplay
    effect) are off in the v2 profile; the Temple of Ancestors stays (it has real effects), capped at 3x3;
    the landmark code is removed in the post-release cleanup if v2 is adopted. The map shows the colony's economy and daily life, not
    decoration. Cleared: legacy echoes of past cycles (`src/render/world_legacy.js`, `*` sites remapped
    from earlier cycles) leave the play map for the Chronicle and an optional overlay; interaction radii
    and district rings (landmark districts `:`, story-focus emphasis, nemesis fronts) are drawn only in an
    overlay mode, never by default; landmarks stop growing in area (today radius 0 -> 1 -> 2, up to 25
    tiles each and up to 5 active): stages change the glyph and detail inside a footprint of at most 3x3,
    with at most 3 landmarks active, and the temple follows the same cap. Land use by zones: a compact
    village core (houses, crafts, granaries, landmarks), a farmland belt on fertile plains along rivers,
    lakes and canals (houses and workshops may not take fertile tiles), pastures and hill pastures, lodges
    along herd routes, outposts in far valleys. Shown instead: field states (sown, growing, ripe, fallow),
    canals, farms with grazing animals, herds moving along their routes and up to the hills in summer,
    lodges, outposts and their roads, cleared forest, and dwarves at seasonal work (sowing, harvesting,
    herding, hauling provisions). Glyph review (requested 2026-11-29): every map symbol is re-assigned as
    one system before the release: one glyph family per land use (crops, water works, herding, hunting,
    buildings, settlements, wildlife, people), no two meanings sharing a glyph or a near-identical
    colour, terrain kept quieter than activity, medium/high-contrast colours on dark consoles, and the
    legend and legend pages (`src/render/legend.js`, `legend_panel.js`, `scripts/test_legend_panel.js`)
    rewritten from the same table; what is on the map is what the economy does.
  - Work plan and alignment of the old logic (E69, E70; decided with the user 2026-11-29: the old job rules were
    built for the stock-driven game and are rethought for v2, not patched). Work plan (`src/simulation/work_plan.js`,
    `workPlan.*`): castes decide the line of work, one hunger signal (the caste levy), houses for the people to
    come first, then v2 construction, logging camps and mines in shifts that end when their inputs are gone or
    their output is not needed, brewing on harvest grain and comforts/upgrades only when food and water are safe
    and materials spare, peacetime guards gather. Alignment (v2 profile): no house stores (granaries hold the
    reserve), no gathering past the land's regrowth, one food spoilage model, outside food is not own supply
    (`resources.productionLedger.externalKinds`), provisions count as food in store for every stock-ratio rule,
    birth costs, the reward's reserves term, the observation and the Colony Report; raid defense counts guards
    in full and other adults at `raids.castes.otherShare` against `raids.castes.defenseAdults`; the Warrior
    League (training, tournaments, their deaths) is the guards'; colony yield bonuses (myths, world events,
    festivals, schism, tools, forge, beer, contracts, temple) apply to harvests, herd produce and hunts through
    the named `foodWork` stack (bounded 0.5-1.5); the council opens ventures while food is safe and restraint
    keeps signed biases at their default (`ai.steward.neutralBiases`); births are capped by the real supply
    (`demography.prosperity.realized`); deep ore comes from finite veins (`underrealm.economy.veins`; surface mines
    unchanged); water comes from the nearest ready river, lake or well, wells only where no river or lake lies within
    8 steps; rivers keep their course through ponds (`display.terrain.valley.riverOverLake`); castes replace the old roles (titles
    Hearthkeeper, Oathwright, Shieldwarden, Deepdelver); the observation drops `populationBalance` and
    `festivalEligible` (93 features). Release cleanup (config keys read only by the old game on the same
    worlds, config trace 2026-11-29, deleted with their code when v2 becomes the default, after the trace check
    of AGENTS.md): `population.housing.buildMinResources`; `population.reproduction.growthCap.*`,
    `.resourcePerCapita.*`, `.softCap`, `.crowdingMinFactor`; `population.roles.*` and
    `structures.brewery.brewmaster*`; `jobs.mineQueue.*`, `jobs.defaultGatherTicks`; `structures.field.placement.*`
    and the old field paths; `structures.sawmill.maxCount` and `.placement.*`; `structures.well.placement.*`,
    `.manager.*` and the stock-triggered well path; `structures.mine.preferExtraAlways`,
    `.preferBeforeVillageCount`; `structures.house.storage.*`; `structures.brewery.pauseWhenFoodRatioBelow`;
    `resources.terrainCooldownCriticalRatio`; `wildlife.herd.*`, `wildlife.hunt.*`, `wildlife.spawn.*`; `pasture.*`
    (pasture births still loop under v2; the pasture mask also shapes terrain and rendering, so it goes with the
    terrain review); `ai.governors.building` and `buildBuildingGovernorSignals`; `ai.steward.safeReservePerCapita`
    and the posture judge; `ai.reward.landmarkStage`; `villages.populationThresholds`. Kept on purpose: mines and
    Underrealm ore without depletion (decided with the user); rare content the five traced games never reached
    (alchemy formulas, armory and forge high levels, ruin artifacts, set and combo bonuses) is not dead.
  - Action space v3 and observation v3 (built 2026-11-29 in `scripts/v2_profile.js`: 12 lever heads, family
    `demography.prosperity.shift`, providers/guards/delvers `castes.quotas.*`, reserves, winter
    `preservation.reserveYears`, hunting, logging, research, health `health.sanitation.investment`, expansion,
    ventures; job-weight heads off; 93 features since E70: the 81 of today minus clan shares and 10 low-value social,
    warrior, festival, growth-budget and population-balance features, plus 26 v2 features from `src/ai/observation_v2.js`; every
    feature of c08 stays computable). Action space v3 (replaces G3's action part): family policy (growth), caste quota (providers,
    guards, delvers; builders take the rest), winter reserve target, hunting intensity, logging
    intensity, research share, health investment, infrastructure priority (canals, granaries,
    sanitation), expansion and ventures (group levers). Job-weight heads go (E50).
  - Observation v3 (replaces G3's observation part): honest food and drink sufficiency and trend, supply
    per dwarf by source class, provisions in months of need, season and ticks to winter, climate omen,
    mean field fertility, free fertile land within reach, irrigation coverage, herd-route stocks and
    activity, pasture use, mean health and sick share, outbreak risk, caste shares and age profile,
    apprentice and children shares, mean experience per caste and experience retiring within a year,
    technique progress, outposts, forest density near settlements, plus the kept core (materials,
    raids, Underrealm, events). Every feature and head c08 reads stays computable (G4).
  - Council v2 (built 2026-11-29: `src/simulation/council_levers.js` behind `ai.steward.levers.enabled`). Found
    while building it: a colony of 505 outgrew its water and lost 430 dwarves to thirst in one winter with
    food in store, so the birth capacity is now min(food, water) (water = river and lake tiles in reach at
    their trip cooldown, lean-season yield, plus well recharge), the levy also answers water shortage, and
    water works (`src/simulation/water_works.js`) dig wells from water capacity instead of stock; 2 seeds at
    20k: 523 and 563 dwarves, births throttled at capacity 1.0, no starvation or thirst deaths. Rule-based play of the same levers from the same signals (caste quota from needs,
    reserve target from season and omen, hunting below the regrowth rate, logging at the regrowth rate,
    research 3%, health investment when crowding rises, canals when fertile land runs short, an outpost
    when free fertile land falls below a threshold), so the default game and the reference opponent are
    strong.
  - G1-M Measurement and acceptance (fixed 2026-11-29, before any number). Per component: contracts
    (determinism, RNG isolation per stream, balanced ledger books, finite values, save round trip), an
    8k council sanity run and a timing check. Calibration on the council (8k eval plan, 48 games; mixed
    20k, 32 fixed + 48 fresh games): providers 25-40% of adults; food from merchants and camps below 15%;
    8k population within 0.7-1.5x today's council; carrying capacity varies across seeds (coefficient of
    variation of the 20k second-half population >= 0.2). Acceptance of v2 against today's game (revised
    with the user 2026-11-29 after E70: the gate asks whether the game is a sound environment to learn in, not
    whether the hand-written council plays it well; tuning the council or the world until a baseline wins would
    build artificial guards that hide whether the model's intelligence grows): council 20k extinctions not
    higher and population drawdown lower (the game is not broken); poor play costs (the council leads
    `neglect` in `rpp` and in second-half population with z >= 2, and random lever play does not beat the
    council in `rpp`); world variety, trade share and 8k size as above. Dropped: starvation lower than today
    (absolute counts in colonies twice today's size) and the council's lead over random play in population
    (random values average near the defaults). The measure of intelligence is the trained model against the
    council and the c08 reference on fixed and fresh games over the promotions (G4, G5); paired SE of 20k outcomes lower than today (per-subsystem streams); headless tick time
    at most 1.3x today; `npm test`, scenario validation and save continuity green. Reward screen on v2
    before training (does the outcome reward rank players by second-half population?). Map: no legacy
    echo or radius drawn by default, landmark footprints at most 9 tiles, every glyph unique and in the
    legend, a visual review of 3 seeds at
    8k and 20k ticks on the standard terminal size.
- G3 Observation and action v3 wiring (fresh training only): the v3 features and heads of G1 in the
  shared `observation_layout.js`, `ai_server.js` and `python/v2/env.py`, S1 parity check, trainer tests;
  the council v2 plays the same levers.
- G4 Reset and freeze. c08 is kept as a fixed reference in `models/reference/c08_old_game/` (tracked,
  with `reference.json`: hash, date, scores), never a champion again; `models/policy_best.*` is removed, so the loop
  judges fresh runs against the council (supported: no champion means fresh cycles judged vs the
  council). Registry rows before the reset become another evaluation (new sources digest). Breakthrough
  test, three views: (1) every new champion is scored against the c08 reference on the same games
  (`scorecard.js --against models/reference/c08_old_game/policy.json`); G3 therefore keeps every feature
  and head c08 reads computable (removed from the default list only), so the old model can still play
  the new game; (2) since c08 plays rules it never learned, the fair comparison is also relative and
  absolute: the new champion's lead over the new council against c08's lead over the old council, and
  long-game outcomes (extinctions, second-half population, starvation) of each in its own game;
  (3) learning speed: lead over the council per training hour and per promotion. Before
  training: reward screen on the new game (does the outcome reward still rank players by second-half
  population?), new snapshot bank. Campaign: 4 fresh replicates of the base recipe judged against the
  council; the best that passes the gate becomes the champion; then `ai:train` nights with continue,
  focus and fresh cycles. Freeze: no game, observation or action change until the loop has stopped by
  patience twice in a row; game ideas wait in this section as parked items.
- G5 Skill growth. `ai:status` tracks the champion's lead over the council at each promotion (fixed and
  fresh games, per tier); the target is a lead that grows with every promotion. A plateau triggers
  focus or curriculum changes, not game changes.
- G6 Branch learning (decided with the user 2026-11-29): learn from branches of the same instant. From one
  game state, several rollouts share the game seed and differ only in the decision; each branch is judged against
  the others of its group, so the outcome itself, not the critic's guess, says which choice was better. E40
  dropped paired branches because one `Math.random` stream made every later draw differ (efficiency 1.03) and
  old-game levers barely moved a return; v2 removes both causes: per-system random streams reseeded from
  (seed, system, tick) give the branches the same weather, climate, raids and events (E66), and v2 levers move
  outcomes (lifelong castes, reserves, family; c08 played in v2 thrives or collapses by its lever choices,
  E71 comparison). Steps, each measured with the STRATEGY protocol:
  - G6-M Measurement (no trainer change; needs the v2 snapshot bank). Branch points: bank states, ordinary and
    critical (drought omen, water or food below two months, outbreak, raid, population drawdown); from each, K
    rollouts with the same seed and antithetic lever values (u +/- 0.25 around the council's, one lever group
    at a time, held one to two years, closed with the critic's value). Measured: variance of the return
    difference paired vs unpaired and vs game noise alone, per-lever effect and the horizon at which it shows,
    pairs needed to rank a choice. Criteria fixed before the numbers: paired variance at most half the
    unpaired (efficiency >= 2); winter, providers, family and health effects above 2 SE with at most 16 pairs
    from critical states; branch settings pure functions of the run seed and episode (two runs identical).
  - G6-T Training (only if G6-M passes, after the first plain v2 training run as the baseline): a share of
    episodes become branch groups at critical states; K branches sample lever actions from the current policy
    (held as in `leverNoiseHold`), and the lever heads' advantage is the branch return minus the leave-one-out
    mean of its group (group-relative baseline, as in vine rollouts and group-relative policy optimization);
    the rest of the episode keeps GAE. Run-shape knobs (share, K, hold, horizon, state selection) in
    `ai.training.recipe.branching`; judged by the scorecard gate against the plain baseline (same compute
    budget), with the lead in critical scenarios reported separately.
  - Risks: compute (K x horizon per branch point, so a share of episodes only), slow effects (castes act over
    years: short branches bias towards quick payoffs, the critic closes the branch), over-fitting to bank
    states (fresh confirmation games stay in the gate).
- Order: G0 and G0b (measurement) -> G1 built on one branch in component order V0-V13, then action and
  observation v3, council v2, calibration and G1-M acceptance -> G3 wiring -> G4 reset and freeze -> G5;
  G6-M after the v2 bank, G6-T after the first plain v2 training run.

### L. Fewer avoidable deaths through learning (decided with the user 2026-12-01, E86)
Champion and candidates lose more avoidable lives than the council at equal population (E86: 341 and 306
vs 238 a game at 20k). The engine, the reward and the observation stay as they are; the policy has to learn
where its choices cost lives. Three steps, each changing one thing:
- L1 Measurement (read-only, no tracked code change). The champion (`fixed_train/c02_focus`, policy sha
  11b14c13) and the council replayed on two 20k sets of 32 mixed games (standard x3, compound_crisis,
  underrealm_late_gauntlet, full_sim, endgame on, the scorecard horizon): set A, the E86 fixed games (seed
  base 1582636), and set B, fixed before any number (seed base 2600001, outside the screen and confirmation
  ranges). A session trace replays the probe's game loop and adds per year (800 ticks): exposure in
  dwarf-years, deaths by cause, starvation split by the need over the threshold (hunger, thirst, both),
  disease victims by frailty and hunger, dwarves on the way to starvation, the v3 features at the start of the
  year and the lever values applied during it. The E86 candidate is not on this machine and is not part of L1.
  Fixed rules before the numbers:
  - Reproduction: set A must give the E86 registry means exactly (champion avoidable 340.59, `rpp` 0.04618;
    council 238.31, 0.12209), or the trace is wrong and nothing is read from it.
  - Rates: avoidable deaths per 100 dwarf-years, per cause, per tier and per game phase (years 1-5, 6-12,
    13-25), champion minus council paired by game over A and B (64 games); A and B are also read apart.
  - A cause drives the gap when its paired per-game gap is above 2 SE over the 64 games and at least 20%
    of the total paired gap. If the per-dwarf-year rates are equal and the gap is all exposure, the problem
    is size, not care, and L2 is not run as planned.
  - Crisis year: avoidable deaths of at least 5 per 100 dwarf-years in that year; the year before it is the
    pre-crisis year. Reported: pre-crisis features and lever values vs ordinary years, per player.
  - L2 candidates follow from the driver causes: starvation -> winter, reserves, providers, family; disease ->
    health, family; hunt -> hunting; raid -> guards; deep raid, ruins, Warrior League -> ventures, delvers. With
    no driver cause, L2 tests the lever with the largest champion-council difference in pre-crisis years.
- L2 Branch test (G6-M restricted to one lever; design fixed 2026-12-01 after E87, before any number). L1
  put the champion's sanitation deficit in years 6-12 (0.10 vs 0, health lever 0.3 vs 0.6) but its disease
  excess in years 13-25 (deficit 0.02, equal health lever), so the latrine hypothesis is tested by building
  latrines earlier, and late births separately. Set C: 32 standard worlds, fresh (mixed plan with `standard`
  only, seed base 2700001, endgame on, scorecard map size), 20k ticks. Each world is played five times from
  tick 0 with the same seed (identical until the first forced decision, then per-system streams keep weather,
  climate, raids and events shared): council; champion; champion with `health` at the council's value of the
  branch's own state in years 6-12 (ticks 4,001-9,600); champion with `health` = 1 in years 6-12; champion
  with `family` at the council's value in years 13-20 (ticks 9,601-16,000); the champion decides everything
  else and resumes after the window. Measured per year: latrines built and planned, planning rounds that find
  no site, sanitation deficit, infections (increments of `state.health.stats.infected`) and new infections by
  age stage, disease deaths by age stage and by the time spent sick, births, deaths by cause, exposure.
  Criteria:
  - `health` mechanism: the branch's mean sanitation deficit in years 6-12 below the champion's (paired, > 2
    SE). Reach: `health` = 1 brings it to at most 0.02; if not, the lever cannot reach the deficit and the
    trace reads the bottleneck (planning rounds without a site, plans left open, wood) before anything else.
  - `health` effect: avoidable deaths in years 6-25 lower than the champion's by more than 2 SE (paired over
    32 worlds), with `rpp` and second-half population not lower beyond 1 SE and no more extinctions.
  - `family` mechanism: fewer births in years 13-20. Effect: avoidable deaths in years 13-25 lower by more
    than 2 SE, `rpp` not lower beyond 1 SE, no more extinctions; second-half population reported (lower by
    design). Disease read as infections per dwarf-year and deaths per infection, by age stage.
  - Thirst (council and champion, descriptive): a thirst death needs 60 ticks in a row above 0.9, and small
    portions from a nearly empty store do not break the run, so the trace follows the water upstream, per
    season: water supply against need, water gatherers per adult, water delivered per gatherer-tick, wells
    built and planned, climate index, dwarf-ticks above 0.9 thirst. Seasons with thirst deaths and the two
    seasons before them against seasons without. Reading fixed now: gatherers not rising before the deaths
    with a falling store -> `reserves`; gatherers rising while providers are short -> `providers` (years ahead);
    gatherers rising and delivery per gatherer-tick at least 25% below ordinary seasons -> sources or wells, no
    lever (taken to the user). The thirst lever test is chosen after this reading.
  - A lever that passes its effect criterion on set C (fresh worlds) goes to L3.
- L3 Training on the deciding window (design fixed 2026-12-01 after E88, before any number). E88: holding
  `family` at the council's level in years 13-20 saves about 38 lives a world with more `rpp`; the champion
  plays 0.70 there. Today a snapshot start draws uniformly from the bank (20 ticks, 2,000-40,000), so states
  of that age are 4 of 20 snapshot ticks and about 10% of foundation episodes. Change (one knob, trainer
  side only): phase key `snapshotWindow` `{fromTick, toTick, share}` in `ai.training.recipe`, passed by
  `scripts/train_recipe.js`; a snapshot start then draws, with probability `share`, among the snapshots whose
  state tick (the age of the current cycle, `tick` in the bank manifest) lies in the window, otherwise among all
  of them; absent or share 0 leaves every draw unchanged (runs bit-identical, contract). It does not enter the
  bank key. Arms, from the champion, on the same continue bank (gate plan, policy share 0.5): A = the
  `ai.training.loop` continue settings (480 foundation + 50 finetune episodes); B = A plus
  `phases.0.snapshotWindow` `{fromTick 8000, toTick 14000, share 0.6}` (snapshots at 8,000-14,000, so each
  8,000-tick episode covers years 11-28 of the colony: the late births and the deaths that follow them;
  window states 0.5 x (0.6 + 0.4 x 4/20) = 34% of foundation episodes instead of 10%, tick-0 starts stay 50%,
  equal budget). Three
  paired replicates (reps 140-142 in both arms, same episode seeds). Evaluation with the L1/L2 trace on set
  D: 48 fresh games of the gate's 20k mix (standard x3, compound_crisis, underrealm_late_gauntlet, full_sim,
  endgame on, seed base 2800001) for the six candidates, the champion and the council; 8k check on 24
  eval-plan games (seed base 2900001). Per game the three replicates of an arm are averaged, then B - A is
  paired over the games. Criteria:
  - Mechanism: B's mean `family` lever in years 13-20 below A's (z <= -2).
  - Primary: avoidable deaths per 100 dwarf-years over the 20k game lower in B (z <= -2), and lower in at
    least 2 of the 3 replicate pairs.
  - Guards: 20k `rpp` and second-half population not lower beyond 1 SE, extinctions (summed over the
    replicates) not more; 8k extinctions and avoidable deaths not worse beyond 1 SE.
  - Reported: B and A against the council (does the L1 gap close), deaths by cause, family lever by phase.
  - Reported, added 2026-12-01 before any number (they inform the reading, never the verdict):
    - Standard worlds apart: the primary and guard quantities (avoidable deaths per 100 dwarf-years, `family`
      in years 13-20, `rpp`, second-half population) on set D's 24 standard games and its 24 hard-scenario
      games separately, B - A paired as above. E88 measured the effect on standard worlds only.
    - Same-state `family` decisions: on every snapshot of the L3 continue bank whose state tick lies in
      8,000-14,000 (half champion, half council colonies), the deterministic `family` lever value (as in play)
      of the six candidates and the champion, with no game played. Per snapshot the three replicates of an arm
      are averaged; B - A is paired over snapshots in two groups split on the demography land capacity (the
      minimum of food and water capacity over need, observed as `landCapacity`): margin = capacity >= 1,
      pressure = capacity < 1. Read as learned prudence when B is lower than A under pressure and close to A
      with margin; as a blanket rule when B is lower in both.
  - Pass: `snapshotWindow` joins the loop's continue and focus sets (config, `TRAINING.md`), and the B
    candidate with the best set-D `rpp` goes to the official gate against the champion (`npm run ai:promote`,
    unchanged rules). Fail: the knob stays off and the result is recorded.
  - Result 2026-12-02 (E92): fail on mechanism, primary and two guards; the knob stays off.
  - Implemented 2026-12-01 (no run yet): `snapshotWindow` is `null` in both phases of config.json; the recipe
    validator wants integer ticks with `toTick >= fromTick`, a share in [0, 1], snapshot starts in the phase and
    at least one bank tick inside the window; the trainer reads the window ticks from the bank manifest
    (refuses a manifest without them) and notes `snapshot_window=<from>-<to>@<share> in_window=<n>` on the
    phase line; the extra random draw happens only with an active window, so share 0 or `null` draws exactly as
    before (`python/test_trainer_v2.py` snapshot_window: same specs with share 0, same seeds, scenarios and
    snapshot decisions with the window on, in-window share of snapshot starts 0.20 -> 0.68). The 34% above
    corrects the 30% first written here (arithmetic only, before any number).
  Cost: bank about 0.5 h, six trainings about 4 h, evaluation about 2.5 h on the M4 Pro (one night).

### M. The price of a life in the reward (decided with the user 2026-12-02, E92)

- Why. E92: on set D the reward scores the champion level with the council (`rpp` 0.0949 vs 0.0967) although
  it keeps 43 more dwarves in the second half and loses 29 more lives per game. That is the exchange rate agreed
  in E73: the `lives` goal (second-half population minus 1 x avoidable deaths) and the reward (one avoidable
  death costs 10, about one dwarf held through the second half) both price a death at about one dwarf of
  late population, and by that goal the champion is already ahead on set D (131.5 vs 117.6; E86's set: council
  172.7, champion 73.1). L3 showed the policy sees the late states; it has no reason to choose otherwise.
- M0 Decision (the user, 2026-12-02): one avoidable death is worth two dwarves of second-half population. The
  goal for steps M1-M3 is `lives2` = second-half population (0 after extinction) - 2 x avoidable deaths over
  the 20k game (`experiments/reward_screen.js --goal lives --life-weight 2`). On set D: council -163.6,
  champion -178.6, L3 A -161.4, B -173.5; E86's set: council -65.6, champion -267.5, E86 candidate -169.2.
- M1 Reward screen (offline, no training; design fixed 2026-12-02 before any number). Players recorded on the
  32 fixed games of the 20k gate horizon (Node 26, `--record`): council, champion, E86 candidate, E91
  candidate, L3 A140-142 and B140-142, `gov:2`, `random`, `neglect` (13 players; about 2 h). Tool changes,
  measurement only: player names unique when two policies share a folder name (`c01_continue`), and the
  candidates `deaths_15/25/30_dd1_ext2000` beside the existing 10, 20 and 40 (drawdown 1, extinction 2,000, as
  today). Read per candidate: pair agreement with `lives2` from tick 0 (agree20), Kendall tau of player
  means (tau20), agreement of discounted returns (recipe gamma) from 4k, 8k and 12k, and the 8k agreement.
  Reference R = `deaths_10_dd1_ext2000` (today's reward, which must equal the `recorded` replay). Pick the
  smallest deaths weight w with:
  - agree20 >= R + 0.02 and tau20 >= R;
  - discounted agreement from 8k and 12k each >= R - 0.01 (the late states the critic learns from);
  - the council's paired return above the champion's (z > 0) if and only if `lives2` ranks it above.
  The 8k agreement (population at 8k) is reported only: since E77 a prudent early colony is a choice, and the
  gate's 8k guards are extinctions and avoidable deaths. No w passes: the reward stays, the result is recorded
  and the next step is decided with the user.
- M2 Training A/B (only after M1 passes; design to fix after M1, before any number). Needs a recipe phase key
  `rewardOverrides` (merged into the frozen phase config's `ai.reward`, out of the bank key, contract that
  absent or empty leaves runs bit-identical). Arms from the champion on the same continue bank, reps 150-152:
  A = loop continue settings, B = A + `rewardOverrides` `{deaths: w}`. Evaluation on set E (48 fresh 20k
  mix games, seed base 3000001; 8k check on 24 eval-plan games, seed base 3100001), arms averaged per game,
  B - A paired. Proposed criteria: mechanism avoidable deaths per 100 dwarf-years lower (z <= -2); primary
  `lives2` higher (z >= 2, and higher in at least 2 of 3 replicate pairs); guards: extinctions summed over
  the replicates not more, 8k extinctions and avoidable deaths not worse beyond 1 SE; reported: `rpp` under
  both weights, second-half population, B and A against the council, deaths by cause, `family` by phase.
- M1 result 2026-12-02 (E93): fail on the sign criterion only (a tie under both measures); deaths 15-30 pass
  the agreement criteria. The reward stays at deaths 10 and M2 waits for the user's decision.
- M1b Re-check of the sign criterion (the user's choice after E93, 2026-12-02; fixed before any number). E93's
  pair was a tie under both measures, so its sign could not be read. Re-check on E86's set, where `lives2` separates
  the players clearly (32 games, seed base 1582636, the champion's screen; E89: these games replay identically on
  Node 26; council -65.6, champion -267.5, E86 candidate -169.2). Players: council, champion, E86 candidate
  (`--seed-base 1582636`; tool change, measurement only: the seed base of the recorded horizon). Known before
  recording: on this set today's reward (`rpp` 0.1221 / 0.0462 / 0.0932) already orders the three as `lives2` does,
  so this checks that a higher weight keeps a clear order, not that it finds one. M1 passes with the smallest
  weight among 15, 20, 25, 30, 40 (all passed E93's agreement criteria) for which, on this set:
  - every pair whose paired `lives2` difference has |z| >= 2 has a paired reward difference of the same sign
    (pairs with |z| < 2 are reported only: a tie is not a sign);
  - agree20 >= R's agree20 on this set.
  No pair with |z| >= 2: inconclusive, decided with the user. No weight passes: the reward stays.
- M1b result 2026-12-02 (E94): pass with deaths 15 (decisive pair same sign for every weight, agree20 0.979
  vs 0.927). M1 passes with w = 15.
- M2 design (fixed with the user 2026-12-02, before any number). Recipe phase key `rewardOverrides` (null in
  both phases; merged into the trainer's frozen phase config only; the bank keeps the config reward and key;
  `ai_server.js` scores snapshot starts with the server's reward weights, the snapshot's own when equal, so
  runs without overrides stay bit-identical; contracts in `scripts/test_recipe_contracts.js`). The
  `ai_server.js` change enters the bank key, so the continue bank is rebuilt once and shared by both arms.
  Session `experiments/runs/2026-12-02_m2`, Node 26, from the champion, reps 150-152: A = loop continue
  settings (as L3's A), B = A + `rewardOverrides` `{deaths: 15}` in both phases. Set E: 48 games of the 20k
  mix (seed base 3000001, endgame on) and 24 eval-plan 8k games (seed base 3100001); council, champion and the
  six candidates; arms averaged per game, B - A paired over games. Criteria:
  - mechanism: avoidable deaths per 100 dwarf-years lower, z <= -2;
  - primary: `lives2` (second-half population, 0 after extinction, minus 2 x avoidable deaths) higher, z >= 2,
    and higher in at least 2 of the 3 replicate pairs;
  - guards: 20k extinctions summed over the replicates not more in B; 8k extinctions and avoidable deaths not
    worse beyond 1 SE.
  Reported only: `rpp` under deaths 10 and 15 (15 = `rpp` - 5 x avoidable / 2,000 steps), second-half
  population, B and A against the council, deaths by cause, `family` by phase, standard and hard games apart.
  Power, said before: the primary needs roughly 20-25 fewer avoidable deaths per game to reach z 2 on 48 games;
  the mechanism criterion is the more sensitive. Pass: M3 (deaths 15 in `config.json`, rescore, gate). Fail:
  the reward stays at deaths 10 and the next step (what the policy sees and controls) is decided with the user.
- M2 quick look first (the user, 2026-12-02: test the road before seven machine hours; exploratory, like E91,
  rule fixed before any number). One B replicate (rep 150, deaths 15 in both phases, reused by the full M2)
  against L3's A140-142 (the same continue recipe and game at deaths 10), on set D (48 games of 20k, 24 of 8k;
  council, champion and A already played there), B150 - mean(A) paired over games; the rebuilt bank is
  compared with L3's snapshot by snapshot (bank games do not read the reward, so they should be identical);
  same-state `family` head on its 8,000-14,000 snapshots. Session files `quick_m2.sh`, `quick_m2.js`,
  `samestate_m2.js`, `bank_compare.js`, about 1.5 h. Go to the full M2 if avoidable deaths per 100
  dwarf-years have z <= -1, B150's 20k extinctions are not more than the worst A replicate's and its 8k
  avoidable deaths are not worse beyond 1 SE; otherwise stop and decide with the user. Not a verdict: one
  replicate on a set the A arm was already scored on.
- M2 quick look result 2026-12-02 (E95): stop. B150 - mean(A) rate -0.21 per 100 dwarf-years (z -0.43), 20k
  extinctions 1 (A 2 / 1 / 4), 8k avoidable deaths +3.9 (z +2.08); fewer deaths per game come with fewer families
  (z -2.30), not a lower rate. The bank rebuilt under the new key is game-identical to L3's.
- M3 Adoption (only after M2 passes): `ai.reward.deaths` = w in `config.json`; the scorecard, gate and
  council floor then score the new `rpp` (champion and council rescored through the config-keyed caches);
  the B candidate with the best set-E `lives2` goes to `npm run ai:promote` against the champion;
  `TRAINING.md` and the tuning surface updated.

### N. The floor every player shares (proposed 2026-12-02 after E95, to be confirmed with the user)
L and M tried to teach the policy to lose fewer lives (a training window, E92; a higher death price, E95) and
neither moved the avoidable death rate. On set D every player sits on the same floor: council, champion, L3 A
and B150 lose 5.0-5.9 avoidable dwarves per 100 dwarf-years, about 280 a 20k game (starvation, mostly thirst
by E87, about 110; disease about 90; raids about 70). The question changes from "why does the policy not
learn" to "can any play with today's levers go below this floor"; the answer decides whether the next work is
the policy (what it sees and learns) or the game (the water and disease mechanics). Measurement only, no
training, no tracked code change.
- N1 Reach of today's levers (design proposed, criteria fixed before any number). The council on set D (48
  games of the 20k mix, seed base 2800001, endgame on; its P0 results already exist in L3's `setD_20k.json`)
  plays four forced profiles; a session wrapper over `challenge_probe` `runEpisode` returns the forced lever
  values and leaves every other head to the council (the decision chain policy, then council):
  - P1 size: `family` u = 0 (fewest births) from year 13 (tick 9,600), the E88 lever at its limit;
  - P2 care: `reserves`, `winter`, `providers` and `health` u = 1 for the whole game (more water and food
    gatherers, larger stores, more providers, latrines first);
  - P3 = P1 + P2;
  - P4 defence: `guards` u = 1 for the whole game (raids).
  Read per profile, paired against P0 over the 48 games: avoidable deaths per 100 dwarf-years (total and by
  cause), avoidable deaths per game, `lives2`, second-half population, `rpp`, extinctions; standard and hard
  games apart. Read on P0 and P3 per season (read-only tracker): thirst deaths, water supply against need,
  `potentialWaterPerTick` against need, wells (built, planned, against `waterWorks.maxWells` 40 and
  `structures.well.maxCount` 24), water gatherers and water per gatherer-tick, climate index and drought
  weather. Criteria:
  - The levers reach the floor when some profile among P1-P4 lowers the rate by at least 20% of P0's with
    z <= -2 and keeps `lives2` not lower beyond 1 SE. Then the controls exist and the policy does not use
    them: the next step is on the policy side (observation of a coming crisis, council rules, training), its
    design fixed with the user.
  - The levers do not reach it when no profile does, P3 included. Then the floor belongs to the game: the
    next step is a game change on the cause the seasonal read names (thirst: wells at their cap, sources
    within reach saturated, or labor and travel; disease: infection and death per infection), measured by the
    protocol (fingerprint off-switch, council on set D, then the champion rescored), its design fixed with the
    user.
  - A profile that lowers the rate only through a smaller colony (rate lower, second-half population lower
    beyond 1 SE, `lives2` not higher) is reported as size, not as care.
  Cost: four profiles x 48 games, about 30-40 minutes on the M4 Pro, plus the tracker; one session folder
  `experiments/runs/2026-12-02_n1`.
- N1 result 2026-12-02 (E96): P1 reaches the floor (rate -22.4%, z -4.60, `lives2` +110.9), P2, P3 and P4 do not;
  the next step is on the policy side. Thirst victims: 71% with wells at their cap of 40, water per gatherer-tick
  -62% while `potentialWaterPerTick` reads 1.87 x the need.

### P. A stable colony that advances (goal restated by the user 2026-12-02 after E96; P0 measured in E99, P1a adopted in E100)
The user's goal: not a large population but a strong, balanced colony that feeds, waters and defends itself,
makes the upgrades the ruins and the Underrealm need without suffering losses, and passes to the next cycle
smoothly; stability first (600 dwarves that collapse are worth less than fewer that hold); births decided by
learning from the colony's needs and shortages. Where the project stands against it (set D, council):
- The reward is almost all head count: per planned step the population term is 0.254, deaths -0.141, drawdown
  -0.031, reserves 0.017, progress 0.0013 (0.5% of the population term; `depth` 20 per level, `landmarkStage`
  5, `prestige` 0.2). Growth is what the policy is paid for (E73, E90, E92: the late boom).
- The advance the user wants is not reached nor measured: in 20,000 ticks no council or champion game ends a
  cycle (0 of 48 each), the Underrealm reaches depth 1-2 of 10, landmark stages and prestige stay 0; a cycle
  needs all 10 ruin artifacts plus `endgame.minTicksAfterArtifacts` 1,800. The 20k gate horizon cannot see
  the endgame at all.
- Births are pushed by supply: a prosperity ramp of land capacity over need (`demography.prosperity`), the
  `family` lever only shifts the ramp; no term asks whether the colony needs more hands. The capacity is
  overstated for water (E96: `potentialWaterPerTick` 1.87 x the need in thirst seasons).
- Only births reach the death floor (E96); care and defence levers do not.
Plan, each part measured by the protocol before the next is designed in detail:
- P0 Goal and measures (measurement only). A "solidity" scorecard computed read-only from state, fixed with
  the user before any number: stability (avoidable deaths per 100 dwarf-years, population drops over 20% within
  a year, extinctions, year-to-year population variation), self-sufficiency (real food and water production
  over need per season with its worst season, store years), workforce (working adults over the labor the
  colony asks for, dependency ratio, open tasks without a worker), advance (Underrealm depth and the time to
  each level, ruin expeditions and their losses, artifacts found, cycle ends and the time to them, Warrior
  Company carried over). Played on set D by the council, the council with E96's P1, the champion, and on a long
  horizon (council, e.g. 60,000 ticks on 12 games) to learn whether and when a cycle can end at all.
  Output: where each player stands on the four axes, and the length of game the endgame needs.
- P1 Honest signals and a drink the colony can keep (game change, small to medium; beer added with the user
  2026-12-02 after P0's thirst traces). Four parts, each behind its own config flag (off = the game
  bit-identical), each measured on set D before the next, then together:
  - P1a Fair order (`consumption.fairOrder`, A/B rules fixed under P0 above): the neediest eat and drink first,
    so a short store is shared instead of killing the end of the line. Adopted 2026-12-02 (E100).
    Triage refinement (`consumption.triage`, designed 2026-12-02 after E105, before any number; the user left
    the session to run on its own with the recommended values): needs are capped at 1, so in a long deficit the
    dwarves longest in danger all tie at the cap and fair order hands the water back to the line order (E105's
    traces: 243 of 377 victims in the last quarter of the list). With triage, among dwarves at or above the death
    threshold (0.9) the one with the most ticks in danger eats or drinks first, then the rest by need; nothing
    else changes (off = the game bit-identical). A/B: the council on set D, flag on against the fair-order council
    (E100, same seeds); the rules of P1b and P1c: thirst (starvation) deaths per game paired, adopted at
    z <= -2, avoidable deaths per 100 dwarf-years not worse (z < +1), extinctions not up, hard games not worse
    (z < +1). Read beside it: thirsty samples (a shared shortage spreads thirst), mass-death seasons, the
    victims' place in the list.
    Measured in E106: not adopted (thirst deaths -1.7 per game, z -0.33; the guards pass).
  - P1b Honest water capacity: what wells and sources really deliver (wells at their cap, trip cooldowns,
    drought weather), used by births, the council, the brewing guard and the observation.
    Measured first (session `experiments/runs/2026-12-02_p1b`, `water_trace.js`, council on set D with fair order,
    per 200-tick season): in ordinary seasons the formula reads 1.10 x the need and 1.07 arrives; in the two
    seasons before a thirst season it reads 1.08 while 0.73 arrives (wells 0.62 of their term, rivers 0.76), and
    in thirst seasons 54% of the dwarves carry water, 85% of them from rivers. Wells deliver 0.060 water per
    gatherer-tick, rivers 0.014 (trips of about 27 tiles), so a unit of river water costs about four times the
    labor; the formula counts every river tile within 15 steps at its trip cooldown as if it carried itself.
    Design fixed with the user 2026-12-02 before any A/B number: honest capacity = the water that `laborShare`
    (25%) of the adults able to work can bring in a lean season: sources (well nodes, then river and lake tiles
    within `maxRadius` steps of a village centre) taken cheapest first, each giving at most its recharge (well:
    `nodeRegen`, tile: one trip per cooldown) and costing `(2 x distance x ticksPerStep + gatherTicks) / yield`
    gatherer-ticks per unit, until the labor budget is spent; `ticksPerStep` 1.3 from the ordinary-season
    river trips above. Behind `waterWorks.honestCapacity.enabled`; `demography.potentialWaterPerTick` returns
    it, so births, well planning and the brewing guard all read it (one A/B for the three, as chosen with the
    user); the observation does not use it. A/B: the council on set D, flag on against the fair-order council
    games (E100, same seeds). Primary: starvation (thirst) deaths per game paired, adopted at z <= -2, with
    avoidable deaths per 100 dwarf-years not worse (z < +1), extinctions not up, hard games not worse (z < +1).
    Read beside it: wells built and at the cap, honest capacity over need before thirst seasons, births,
    second-half population (reported only), the solidity axes.
    Recalibration (after E103, with the user, before the second A/B): per season of the year (council, current
    game, `water_trace.js` with able adults and per-source distances; a `CALIBRATE` pass evaluates the model at
    the labor really on water with the game's cache saved and restored, 48 of 48 games identical) the share of
    able adults carrying water is 37% / 29% / 29% / 61% (spring / summer / autumn / winter; 63% in winters that
    met the need with no thirst death), and thirst deaths fall mostly in spring (1,166 of 1,703), after the winter
    deficit, so the lean season is the right one to judge. At the labor really on water the winter model reads
    1.88 / 1.66 / 1.42 / 1.30 / 1.15 x the water delivered for 0.3 / 0.5 / 0.8 / 1.0 / 1.3 ticks per step: the
    trip model at 1.3 already reads just above the delivery, as an honest capacity must; the under-read of E103
    came from the labor share (25% against the 61% the colony puts on water in winter). Second A/B: labor share
    0.45 (the user's choice: winter frees the field labor, with margin below today's 61%), 1.3 ticks per step,
    lean season, same rules and baseline.
  - P1c Beer as the colony's drink reserve. Today beer is a luxury: it is brewed only in the work plan's surplus
    step (food and water "safe"), a brewery shift ends as soon as water runs low in store, and brewing stops at
    1.5 x a reserve of 8 + 0.04 per dwarf (about 42 units, 7 ticks of drink for 500 dwarves), so beer is gone
    exactly when thirst rises (P0 traces: 0.00-0.02 beer in store in the victims' last 300 ticks). Yet beer
    keeps (no spoilage), costs no drink (0.3 water + 0.1 grain give 0.5 beer: 0.125 thirst relieved against 0.12
    for the water, up to +55% with brewery levels), grain is plentiful (harvests at 2.1 x the food need, P0) and
    beer lifts morale and output (up to +25%, water gathering included). Change under test: brewing becomes core
    work while the beer store is below a reserve counted in months of drink (`workPlan.brewing.reserveMonths`,
    proposed 2, beer at its relief) and the honest water capacity (P1b) stays above `minWaterCapacity` x the
    need (the E71 guard kept: brewing must not drain water the colony lacks); the brewery shift no longer ends on
    a low water store while that capacity holds; beer above the reserve is comfort beer and is drunk first,
    beer below it is the reserve and is drunk only when there is no water (replacing `beerMinReserveRatio` of
    the small reserve). Read with it: beer months in store, the water brewed against the water drawn, thirst in
    the seasons brewing runs (E71's failure: brewing that leaves the colony thirsty), mass-death seasons.
    Proposed values are fixed with the user before its A/B.
    Values and rules fixed with the user 2026-12-02 (after E104, before any number). Read of today's code: beer
    is brewed only in the surplus step, which needs food and water in store for 2 months each, while a large
    colony's water target (78 + 0.68 per dwarf) is about 1.7 months (drink months at season ends: median 1.7 for
    250-400 dwarves, 2.0 above), and a brewery shift ends as soon as water falls below 2 months. Change under
    test (`workPlan.brewing.reserve`, off = the game bit-identical, new module `src/simulation/beer_reserve.js`):
    a reserve of `months` 2 of drink (water need x waterRelief / beerRelief in beer units); brewing becomes core
    builder work (after houses, v2 construction and logging camps, a new brewery while the beer is below half
    the reserve) outside the `leanSeasons` (winter), never under the levy, never while water in store is below
    `minWaterStoreRatio` 0.5 of its target, and up to the reserve plus `comfortShare` 0.25 (the old surplus
    brewing is skipped); a brewery shift ends on the same conditions; beer above the reserve is comfort beer
    drunk first, beer within it only when there is no water. A/B: the council on set D, flag on against the
    fair-order council (E100, same seeds). Primary and guards as P1b: thirst (starvation) deaths per game paired,
    adopted at z <= -2, avoidable deaths per 100 dwarf-years not worse (z < +1), extinctions not up, hard games
    not worse (z < +1). Read beside it: beer months in store at the end of autumn and of winter, water brewed
    against water drawn, thirst and deaths in the brewing seasons (E71's failure), the labor in breweries,
    second-half population, the solidity axes.
    Correction from the code review, before any number (a first A/B was stopped after two minutes and
    discarded): a new brewery is raised only while the brewers wanted (builder share) no longer fit the
    breweries standing (4 workers each), so none is built to stand idle; no brewers are hired while brewing is
    paused on low food (`pauseWhenFoodRatioBelow`), which would drop them the same tick; a brewery the map cannot
    place no longer takes a builder off the list.
    Measured in E105: not adopted (thirst deaths +8 per game, extinctions 1 -> 6). The reserve fills to 1.3-1.7
    months, but it bridges a season and the thirst deaths happen in multi-year water deficits after it is spent.
  - P1e Wells that do not stop in a winter drought (designed 2026-12-02 after E106, with the user, before any
    number). Finding (session `experiments/runs/2026-12-02_p1e`, read-only traces of the eight fair-order games
    that hold 1,631 of the 1,703 thirst deaths): the thirst deaths are not chronic but single collapses, 40-90%
    of a colony in one season (499 -> 158, 422 -> 134, 294 -> 36), with births already low before them. A
    fine trace of one (2800047, winter at tick 12,620-12,800, drought): 270 of 330 dwarves fetch water, all 40
    wells empty, every trip to the river (median 35 tiles), the store near zero, 250 deaths in 150 ticks. Cause:
    a well regains 5 units every 35 ticks times the season and weather factors, floored to a whole unit:
    summer 5, winter 5 x 0.25 = 1.25 -> 1, winter drought x 0.72 = 0.90 -> 0, so a winter drought shuts every
    well at once. The ledger's drink sufficiency is no signal for births (healthy standard colonies read below
    0.9 half the time while they draw down their stores), so the births lever proposed after E106 is set aside.
    Change under test (`resources.nodeRegen.fractional`, `resources.nodeRegen.scale`, defaults [] and {} = the
    game bit-identical): A keeps the fraction of a well's regen (`fractional` ["water"]: winter 1.25, winter
    drought 0.90, summer unchanged); B also scales it by 1.4 (`scale` {"water": 1.4}), the factor that gives a
    winter drought what an ordinary winter's formula gives (1 / 0.72; the user asked for a reasoned factor
    instead of 1.5 or 1.9): summer 7, winter 1.75, winter drought 1.26. Births keep reading the unscaled well
    term, so B's water is a margin, not more dwarves. A/B: the council on set D, each arm against the
    fair-order council (E100, same seeds); the rules of P1b and P1c: thirst (starvation) deaths per game
    paired, adopted at z <= -2, avoidable deaths per 100 dwarf-years not worse (z < +1), extinctions not up,
    hard games not worse (z < +1). If both pass, A is taken unless B lowers thirst deaths against A at z <= -2
    (the smaller change wins a tie). Read beside it: mass-death seasons, second-half population, beer brewed.
    Measured in E107: not adopted in either arm; the trace finds the well-choice bug, and a code review comes first.
  - P1d Workforce-gap signal (labor asked against adults able to do it, by caste) and its lead (adults retiring
    and children coming of age in the next years), with beer months in store and the honest water capacity
    offered to the observation (the observation changes, so they enter training only at P5).
  Measure per part: the council on set D against its P0 games (same seeds), primary avoidable deaths per 100
  dwarf-years paired per game (adopted at z <= -2, no more extinctions, hard games not worse at z < +1), read
  with the P0 solidity axes; the champion rescored once the adopted parts are together.
- P2 Births by need, decided by learning (game + action + observation). The `family` head changes meaning:
  from a shift of the supply ramp to a target, e.g. the colony's working population as a share of its honest
  sustainable capacity; births come while the colony is below its target and above a safety floor of
  capacity (an engine guard, never a policy choice). The policy observes the gaps that justify births:
  workforce by caste, dependency ratio, capacity margin, coming retirements, the needs of expeditions and
  Underrealm crews. Observation and action meaning change, so it needs fresh training.
- P3 Reward for solidity (reward change, screened offline first with the M1 method on the P0 goal). The
  population term saturates near the population the colony needs and can sustain (beyond it almost nothing);
  a self-sufficiency margin term; progress weights large enough to matter (depth, artifacts, cycle end) and
  checked against their cost in lives (ruin and Underrealm deaths stay avoidable deaths); deaths and
  extinction kept. Gate and council floor judge the new goal, on a horizon long enough to see P0's endgame.
- P4 Council aligned (baseline). Rules for the same goal: target population from capacity and workforce,
  births for replacement, advance when stores and labor allow; it becomes the new floor every policy must beat.
- P5 Fresh training and gate on the new goal (observation, action and reward changed): one or more nights,
  replicated, with the champion and council rescored on the new measures.
Size, said before any measurement: P0 small (a tracker and runs, about 2-3 h of machine time with the long
horizon); P1 small to medium (water capacity, two signals; council and champion rescored); P2 medium (demography
births, the lever's meaning, observation features, `ai_server.js` and trainer parity, contracts); P3 medium (reward
terms, screen, gate horizon and rules); P4 small; P5 large (fresh training, longer horizons make every run slower).
The champion and the E-series numbers stay valid for the old goal only; a new goal opens a new series of
comparisons. Decided with the user before P0 starts: the four axes and their thresholds, the long horizon, and
whether the population is reported only or kept as a minor term.
- P0 design (fixed with the user 2026-12-02, before any number; measurement only, no training, no game change).
  Tool `experiments/solidity_probe.js`: the scorecard's own episodes (`challenge_probe` `runEpisode`, now exported
  with optional read-only hooks and an optional stop at the first cycle end; without hooks the games are unchanged)
  with a tracker sampled every 20 ticks and closed every 200-tick season. Years count 800 ticks; "settled years"
  start with year 3 (tick 1,601). Players and games:
  - set D (48 games of the 20k mix, seed base 2800001, endgame on): the council, the council with E96's P1
    (`family` u 0 from tick 9,600) and the champion `fixed_train/c02_focus` (`models/policy_best.json`);
  - the long run: the council on 12 games of the same mix (2 per entry, seed base 2800001), each stopped at its
    first cycle end or at 120,000 ticks (150 years).
  Axes and thresholds (a game passes an axis when every condition holds; a condition judged per year holds when
  at least 90% of the settled years meet it, so one bad climate year does not fail a game):
  - Stability: avoidable deaths (the reward's causes, E82) at most 3.0 per 100 dwarf-years; no extinction; no
    drop below 0.8 x the highest population of the previous 800 ticks after tick 1,600; year-to-year variation
    of the yearly mean population at most 10% (mean absolute change over the second half of the horizon).
  - Self-sufficiency: food and drink produced (ledger books, transfers and trade out excluded) at least 1.0 x
    the need in the worst season of the year; food in store (stockpile plus provisions) at least 6 months at
    every season end. Drink is water drawn, less the water used for brewing, plus the beer brewed (dwarves quench
    thirst with beer too: in a 4,000-tick look at seed 4242 water alone covered 42% of the water need while nobody
    was thirsty), against the water need. Read beside it: the shares of dwarf-samples with hunger and with thirst
    at the reward's distress threshold (0.6), and the same food and drink conditions on the whole year (added after
    the smoke run, before any set-D number: food comes in with the autumn harvest, so a season-level food rule
    measures harvest timing; the fixed rule is still reported as written). Water is fetched on demand (E71), so if
    the drink ratio stays below 1 while nobody is thirsty, the drink condition is reported as not judgeable and
    goes to P1.
  - Workforce: able adults (adults allowed to work) over the labor asked (adults holding a job plus open v2 tasks
    nobody holds, from the providers' own demand lists) between 0.9 and 1.2, judged on the season means; at most
    0.8 dependants (children and elders) per adult. Read beside it: idle able adults and the share of ticks under
    the food levy.
  - Advance (measured only; its thresholds are fixed after the long run shows what can be reached): Underrealm
    depth and the tick each level opens, ruin rooms cleared, expeditions started, won and lost, ruins and deep-raid
    deaths, artifacts found and when, cycle ends and their tick.
  - Population: reported only (second-half mean, peak, final), never part of a verdict.
  Read per player: the share of games passing each axis and all four, each axis's numbers (mean and SE over games),
  standard and hard games apart; on the long run, the share of games that end a cycle, the tick of the first end,
  and where progress stops (the last milestone reached and when). Validity before any reading: the tracked
  council games reproduce E96's P0 games exactly (avoidable deaths and final population per game), and a hook-free
  scorecard run of 2 games is unchanged by the probe change. P0 passes or fails nothing: its output is where each
  player stands and how long the endgame needs, the input of P1's design.
- P0 finding and A/B design (fixed with the user 2026-12-02, before any number): fair drinking. Two traced set-D
  council games (read-only, every tick): every deprivation death was thirst (`full_sim` 2800047: 522 of 522;
  standard 2800015, extinct: 412 of 412). Dwarves drink from the one shared store in a fixed order (arrival order),
  each back to the thirst target, so a small shortfall is not shared: in 2800015, 348 of the 412 victims stood in
  the last quarter of the line and none in the first half, while the store held 4.0 water on average in their last
  300 ticks and was empty only 18% of them. A shortfall of a few percent kills the tail of the line instead of
  making everyone a little thirstier. Change under test: `consumption.fairOrder` (off = today's order, the game
  bit-identical): needs decay for everybody first, then dwarves eat in order of hunger and drink in order of
  thirst, the neediest first (stable on ties, no RNG). Measurement: set D (48 games, seed base 2800001, endgame
  on), the council with the flag on against the P0 council games (same seeds), through `solidity_probe` (the
  drink measure now counts beer at its relief, 0.25 / 0.40 of a water unit, so the P0 council games are rerun with
  the corrected probe; their deaths must stay identical). Primary: avoidable deaths per 100 dwarf-years, paired
  per game; the flag is adopted when the paired rate falls with z <= -2, extinctions do not rise, and the hard
  games do not get worse (their paired rate change z < +1). Read beside it: starvation and the other causes,
  the four solidity axes, second-half population, the share of thirsty dwarf-samples. A spread shortage can
  synchronize thirst (everyone climbs together), so a rise in mass-death seasons (more than 5% of the colony dead
  of deprivation in one season) is read as a risk and reported.

### Q. A solid base: structural bugs of the survival economy fixed before any further tuning (user, 2026-12-02, after E107)

- Why: four P1 A/Bs (E103-E107) tuned the water economy on top of defects found only by tracing their failures
  (the drinking order, the regen floor, the well choice). With the user: stop tuning, review the simulation code
  for structural bugs, fix them, then measure on a solid base. Goal stated by the user: colonies that produce and
  survive first; then an endgame that unlocks artifacts and rooms and ends an Age in reasonable time (today no
  set-D game ends a cycle in 20,000 ticks, E99).
- Q0 review (2026-12-02): six read-only reviews of the survival economy (gathering and nodes; needs, deaths and
  births; labour; food production; water works and settlements; modifiers and environment), each finding with
  file, scenario and evidence (most verified by short runs or snapshot states), then checked in the code before
  any fix. The findings and what was done with each are in Q1's evidence row.
- Q1 rules (fixed before any number): a finding is fixed when the code shows a defect against the system's own
  stated intent (a comment, a config meaning, a contract, or a plain contradiction such as a field that rests
  forever, a widow who can never pair again, a ledger that counts rotten food as food); design questions and
  tuning are listed, not changed. Defects are fixed outright, not behind flags (the old behaviour is wrong, and a
  flag would keep a broken path alive), each with a contract where a short state can show it; `npm test` passes;
  the fingerprint changes and a new reference is saved. Saves keep loading (no saved shape change, or a
  migration). The batch is measured once on set D (council, 48 games, the fair-order council of E100 as the
  baseline, same seeds) with `solidity_probe`, then on the long run (cycle end). Guards, not a primary: avoidable
  deaths per 100 dwarf-years not worse (z < +1), extinctions not up, hard games not worse (z < +1). Read beside
  them: deaths by cause, the solidity axes, second-half population, mass-death seasons, and the advance (depth,
  rooms, artifacts, cycle ends). A failing guard is traced to its cause (the games that got worse, then the fix
  behind it) and fixed or recorded; a correct fix is not reverted blindly. The champion and the council floor
  were measured on the old game and are rescored on the new one before any gate.
- Q1 fixed (one batch, no flags):
  - Water and food at the source:
    - Node regen keeps fractions for food, water, wood and stone (`resources.nodeRegen.fractional`). The
      whole-unit floor gave a well nothing in a winter drought (5 x 0.25 x 0.72 = 0.9 -> 0).
    - Gather claims (`resources.gatherClaims`, derived from the jobs, nothing saved): a node takes no more trips
      than it holds, and a tile already targeted is skipped. Before, 9-15 of 36 wells were used, up to 16
      dwarves walked to one well, 840-1,080 units stood untouched, and a river trip retargeted about 13 times.
    - Homes stay put: a standing house with a bed is kept, and a couple shares one house. Before, homes were
      reshuffled every tick and gatherers crossed villages.
  - Needs, deaths and births:
    - A dead partner no longer binds the survivor (partner and bond links cleared).
    - A pregnancy survives the father's death.
    - The slow births average starts from the real supply, not from zero.
  - Measurement the game reads:
    - The ledger's need pace includes the season and the per-need weather multipliers (drought thirst, cold
      hunger), averaged over the same year as the supply.
    - The water capacity behind wells uses the lean season's regen and gather yield, not the nominal ones.
    - Food shortages and every food stock-ratio rule (myths, alchemy, temple) count provisions.
  - Labour:
    - Under the food levy every caste takes provider work, delvers too.
    - The levy ends mine, logging and brewery shifts at once.
    - Provider tasks go to providers first.
    - Surplus brewing respects the full-reserve pause.
    - Scholars study only while a technique is left, never under the levy, and never while away.
  - Production and defence:
    - Fields on steppe can be sown: a Float32 fertility read just below the fallow line rested forever.
    - The field planner counts only producing (not resting) fields.
    - A well or outpost hall finished without its materials keeps its plan.
    - The myth of drought counts drought spells, not seasons touched by one.
    - Raid deaths and loot scale with the share of beasts still alive after the watchtowers.
- Q1 recorded, not changed:
  - Design questions:
    - Permanent partnerships.
    - Festival timing against the harvest.
    - The size of the fresh-food target.
    - Herd growth and herd yield both follow the climate index.
    - Scholars chosen elders first.
  - Withdrawn after measurement: booking rotting food as lost supply. Rot grows with the stock, so it is
    surplus a larger colony would eat. With it the sufficiency of a fed colony sat at 1 by construction,
    births stopped, and the second-half population fell from 415 to 69 (first Q1 run, E108).
  - Low or quantisation:
    - Gather ticks rounded to whole ticks; walking dominates a trip.
    - Stone gathered from mountain tiles only.
    - Water tiles under the map inset counted in the capacity.
    - The tick config cache freezes the config inside a tick, as documented.
    - The grain credit capped by food in store.
- Q2 the advance path (2026-12-02, after E108, with the user: the idle half of the workforce first, then the
  endgame):
  - The idle half is not a defect. Traced in 2800001, dwarves sit idle exactly when every stock is at its target
    (gather-first); that labour is what the advance can use.
  - The Age ends when every ruins artifact is found (plus `endgame.minTicksAfterArtifacts`). The chain to it:
    Underrealm depth -> rare minerals -> equipment tiers -> readiness for the next Depth Champion and ruins room
    -> artifacts.
  - In E108 no set-D game ended an Age. Three breaks were found in the chain, in order:
    - The readiness gate was judged at the next room's depth, while the party fights the contested frontier
      floor's champion first (`resolveChampionTargetDepth`). In 2800001 the depth-1 champion (16 points needed,
      22.5 held) was never fought, because the gate asked 31 points for depth 2. Fixed:
      `resolveContestedFrontierDepth` judges the gate where the party fights.
    - Underrealm crews were sized on every adult, while only delvers go down (castes). Depth 1 took the whole
      caste, so an opened frontier never got a miner (survey 0/160 for 8,000 ticks). Fixed: the open depths
      share the delvers.
    - Each depth's champion asks for about one equipment tier more than the minerals above it can forge
      (depth 2 wants tier 2, which needs mithril; mithril lies at depth 3 and below). The designed bridge is
      surface mines at levels 5-12, whose rare drops yield mithril, adamantio, mana crystal and the rest ahead
      of depth. But mines were worked only while stone was short, and only by delvers, who are now below
      ground: 0 mine ticks at level >= 5 in 2800001. Added `workPlan.rareMinerals`: in the surplus step, spare
      builders work the mines at a rare-drop level while the ruins or artifacts are unfinished.
  - No readiness threshold was changed. A depth-2 override was tried in the trace and withdrawn, because the
    mines make it unnecessary.
- Q3 one Age in about 25 years on a safe base (2026-12-02/03, after E109, with the user: one Age in about
  25 game years, about 20,000 ticks; point changes tested from mid-game snapshots, full games only for the
  validated batch; a hospital suggested by the user):
  - Snapshot A/B (`experiments/snapshot_probe.js`): the set-D games saved at ticks 6,000, 10,000 and 14,000
    (gzip v8 states with their own config and terminal), each variant played from them with `--set` and stopped at
    the first Age end, paired per snapshot. Settings a game copies into its state at creation (the Underrealm
    crew roles) are changed with `state.<path>` sets. A snapshot keeps its config, so a changed default is
    tested as a set, and the bank is rebuilt only when a measured base changes.
  - Crews at the frontier (`underrealm.crew.placement` `frontier`): every delver works the deepest open floor,
    so one guarded floor draws raids instead of every open floor (E109's cause). It ignores the governor's
    `depthWeightGrowth`, which only shapes the `spread` split; the governor's role mix still applies.
  - Home spread through at most `health.outbreak.homeContacts` (4) housemates: a large house no longer makes an
    outbreak endemic (one game fell from 316 to 68 disease deaths; the others were unchanged).
  - No elders on expeditions (`ruins.expedition.excludeElders`).
  - Surplus upgrades in advance order while rare minerals are still needed (`workPlan.upgradeOrder` `advance`):
    armory, mithril forge and mine first, and the mine climbs its highest level towards the rare-drop levels
    (`climbStructures`). From 6,000 ticks the readiness gate is ready 43% of the time instead of 21%.
  - Mine rare drops x3 and the ruins yields reshaped: archive and sanctum hazards 0.4/0.55 -> 0.3/0.35,
    artifact chances 0.05/0.11/0.2/0.28/0.36 -> 0.1/0.22/0.4/0.56/0.72 by room. Rooms were cleared, but the tenth
    artifact came only from many repeat sanctum runs, each a mortal risk.
  - Hospitals (`health.hospital`): built as a task once the colony has 40 dwarves (one per 80), 8 beds each, the
    frail first; a treated dwarf is isolated (no home or colony spread), heals sooner and dies 65% less often.
  - Deep guards: the crew's guard share 0.05 -> 0.1 (a fifth of the crew to a third). Deep-raid deaths fell by
    half; depth comes about 270 ticks later and the tenth artifact no later (paired +28 +/- 506 ticks).
  - Measurement fixes: the snapshot probe recorded the Age end as tick 0 of the new Age, and the solidity probe
    judged the new Age's founding colony as a population drop; drops and year-to-year variation are now
    judged within one Age.

### W. Water to grow and real work (user, 2026-12-03, after E110)

The direction "water + real work" was chosen with the user after the E110 workforce reading: half the able
adults stood idle over 20,000 ticks, 72-91% from tick 10,000 on.

- Findings, from the set-D snapshots of the E110 game at ticks 6,000-12,000 (session `experiments/runs/2026-12-03_w1`):
  - Growth stops on water. From tick 8,000 water is the binding term of the birth capacity in 20-24 of 24 games
    per group: capacity about 1.0, food capacity about 3.0, prosperity 0.13-0.29. By tick 10,000, 35 of 48
    games have reached the global cap of 40 wells, although they have grown to 2.5-3 villages.
  - The work asked is a small share of the hands. In the standard game 2800001 from tick 8,000 over two years:
    idle 71%, water fetching 12.5%, fields 8.8%, everything else 7.7%. One farmer feeds about 20 dwarves, and
    the wood and stone targets (8 and 6) fill at once.
- Rules, fixed before any number. Each step is paired per snapshot from the set-D bank, then the batch is
  validated in full games.
  - W1, water to grow. Adopted when:
    - the mean population over the run rises with z >= 2;
    - the avoidable rate per 100 dwarf-years does not rise (z < +2);
    - the hungry-or-thirsty share does not rise above 1%;
    - no extinction is added.
  - W2, real work: heavier work per unit of food, water and materials, set in config, so the hands the colony
    has are the hands it needs. Adopted when:
    - the idle share over the run falls to 30% or less (the P0 workforce band, able over asked at most 1.2,
      stays the long-term target);
    - the avoidable rate does not rise against W1 (z < +2);
    - the hungry-or-thirsty share stays at 1% or less;
    - no extinction is added;
    - the mean population stays at or above the E110 game (the colony may be smaller than under W1);
    - in full games, the standard Age still ends at a median of 17,000-23,000 ticks.
- Snapshot A/B (bank of the E110 game at ticks 6,000-12,000, paired per snapshot; E111):
  - W1: the well cap at 120 adds 111 births (z 8.2) and 42 mean dwarves (z 8.3) from tick 8,000 over 6,000 ticks,
    with a lower avoidable rate (z -2.4) and no hunger. A per-settlement cap was written and dropped: lifting the
    global cap was enough.
  - Heavier fields (sow 90, harvest 120), with or without help from the other castes, and heavier fields, water and
    herds together, starve the labor-short worlds. In compound_crisis 2800028 91% of the able adults were already
    at work (food gathering 41%, water 37%), and it died out in one variant. They also slow the advance.
  - Three causes behind the slower advance:
    - Rotting harvests leave the colony unsafe more often, so surplus work stops.
    - Expedition parties came only from guards with no job (`getIdleAdults`), and busier guards meant weaker
      parties: ready 58% -> 41% of the time.
    - Longer sowing and harvesting cut expeditions by about 3 even with drafting.
  - The safe package, from tick 6,000 over 8,000 ticks (help from the other castes, water trips 6 ticks, tending
    60 ticks at 0.7, preserving 36, herd tending 24, guards drafted from ordinary work): idle 60% -> 46%,
    avoidable rate z +1.3, no hunger, mean population -2.4%, artifacts 4.48 -> 4.67. Drafting alone: +0.5
    artifacts (z 1.4).
  - Births limited by labor (`demography.prosperity.labor`) changed nothing measurable: the subsistence share
    rarely passes 65%.
- Full set-D games, 20,000 ticks:
  - W1 against E110: rate 0.56 -> 0.38 (z -3.7), first-Age population 322 -> 423 (z 8.2), deep-raid deaths
    17.2 -> 9.2, Ages ended 18 -> 23, one extinction added. Standard 2800001 ended its Age at 16,540, and the
    30 founders of the second Age starved out by tick 17,982. Second-Age colonies stay at 30-100 dwarves in
    every run.
  - The safe package against W1: idle 54% -> 41% (z -13.9), rate z -0.7, no hunger, no extinction, first-Age
    population -9 (z -1.2), Ages ended 23 -> 19.
- Verdict, by the rules fixed above:
  - W1 is held. It fails only "no extinction added", and the extinction comes from the new Age's founders, a
    defect of its own.
  - W2 is held. Idle at 41% misses the 30% rule.
  - The default game stays the E110 game. The new code is off by default and bit-identical:
    `workPlan.helpProviders`, `agriculture.tend`, `demography.prosperity.labor`, `ruins.expedition.draftWorkers`.
  - The method changed with the user after this step (plan X): the well cap and the founders' defect go to the X2
    inventory, the work weights to the X3 calibration, and helping and drafting are decision candidates for X4.

### X. A specification, calibrated sizing and learned decisions (user, 2026-12-03, after W)

The user stopped the micro-fixes. Since E99 about 25 single changes (Q1, Q2, Q3 and W) mixed three different kinds
of problem:
- broken rules of the world: bugs and arbitrary caps;
- sizing: how heavy work is, how rich mines and ruins are, how deadly the risks are;
- decisions: who goes below ground, how many guards, what to upgrade first, who helps the fields.

The decisions are written into the work plan and the council, while the policy steers only 12 coarse levers. This
is the D1 diagnosis again. Every change to the world also invalidated the champion: the last training was E86.

Plan, in order:
- X1. Game specification, agreed with the user: target values per tier (standard, hard) for the Age length,
  survival, population, labor, advance and the gap between tiers, measured by one probe. The rule "no arbitrary
  caps; limits come from costs" also holds.
- X2. Inventory: every rule from P, Q, W, the council and the work plan, classed as a world defect, sizing,
  decision or last-resort guard. Defects are fixed by hand. `scripts/audit_config.js` `CORE_KEYS` is rebuilt for the v2
  game (it still lists old-game keys).
- X3. Calibration: one command measures the specification from the snapshot bank (early, middle, late) for a set
  of sizing values. A budgeted automatic search over 10-15 sizing keys then moves the game towards the
  specification with the council as player, and replaces the one-knob A/B.
- X4. Decisions to the policy: the hand-written decisions found in X2 become lever heads, with the council's
  values as their defaults and the signals they need in the observation. Then the game is frozen and trained from
  fresh with `ai:train`, gated against the council. From then on, world changes come in batches.
- X3 calibration (started 2026-12-03):
  - One command judges the specification: `experiments/spec_probe.js` reads a solidity-probe run of set D played to
    40,000 ticks and stopped at the first Age end (`--ticks 40000 --stop-at-cycle`) and the 20,000-tick run for the
    new-Age founders. It gives every target its gap (0 inside the band, else the relative distance from it) and the
    total gap. Idle is the able-weighted idle share over the whole first Age; population is the median of the
    per-game first-Age means from tick 10,000.
  - Baseline, the E115 game (`experiments/runs/2026-12-03_x3/spec_base_age.json`): 18 of 22 targets met, total gap
    2.66. S1: standard median Age end 19,725, hard 1.30 x standard; standard, compound_crisis and full_sim end an
    Age within 40,000 ticks in 7 of 8 games (21 of 24 standard), underrealm_late_gauntlet in 0 of 8. S2: 0.14
    avoidable deaths per 100 dwarf-years standard, hard 1.22 x; no extinction; founders never die out. S3: standard
    first-Age population 737 (games 284-1,184), hard 580; no 20% drop; variation 0.100 and 0.046. S4: idle 0.650
    standard and 0.551 hard; hungry or thirsty 0.1%.
  - The gauntlet's dead end, found by tracing seed 2800040 to 40,000 ticks: every room is cleared by 11,500 and 8
    artifacts are found by 14,500; then the repeat expeditions are judged at depth 9, where its deep guard asks for
    1.02 x the recommended score, 138. The best the colony can field is 3 tier-10 and 4 tier-9 pieces (the armory's
    stock limits), full kits and armory level 10: 126.6 before the champion and the schism. Expeditions stop for 25,000
    ticks, so no Age can end.
  - Rule set with the user: no readiness threshold asks for more than the colony scores with all the gear it can
    make (every tier up to its armory stock limit, full kits, the top armory level), with its current champion and
    schism (`underrealm.combat.readiness.cap_at_reachable`; the old game keeps it off). Rule for adoption, fixed
    before the numbers: set D to 40,000 ticks stopped at the first Age end, against the baseline; adopted when
    extinctions do not rise, the avoidable rate is not worse beyond one SE and gauntlet games end their Age.
  - Search budget agreed with the user: about 8 hours, 12 sizing keys chosen from the missed targets, confirmed on
    the same 48 games and on 48 fresh ones.
  - The search tool is `experiments/calibrate.js`.
    - It plays half of set D (`--stride 2`: 12 standard games and 4 of each hard scenario) to the first Age end, at
      the current config and with each key moved one step.
    - From those runs it fits a linear model of the judged metrics: idle, population, Age end and avoidable rate
      per tier.
    - It then aims ridge minimum-norm moves (at most 2.5 steps per key, within bounds) at the bands with a margin
      (idle 0.20-0.30, population 375-525, standard Age end 19,000-21,000, hard at most 28,000), for 3 rounds with a
      Broyden update.
    - Keys: food and water gathering ticks, sowing, harvesting, preserving and herd-tending ticks, harvest per field,
      water yield, hunger and thirst decay, the birth chance and rare drops per depth.
  - Result of the cap (E116): adopted. The gauntlet ends its Age in 7 of 8 games; 18 of 22 targets met, total gap
    1.62. Missed: idle (0.645 standard, 0.549 hard), standard population 692, standard variation 0.105.
    - Postponed by the user on 2026-12-03 (no time for an 8-hour run); written and not yet run.
  - Pilot before the search, agreed with the user (about 1 hour instead of 8): a snapshot bank of the E116 game at
    8,000 ticks (set D, 48 games), then each of the 12 keys moved by its one calibration step and played 3,000 ticks
    from every snapshot, paired against the same snapshots unchanged (`experiments/snapshot_probe.js`). Rule, fixed
    before the numbers:
    - a key carries a signal when the idle share or the mean population moves by |z| >= 2;
    - its direction counts as right when the move points into the band (idle down, standard population down);
    - a key that raises the avoidable rate beyond one SE, or brings hunger or thirst above 1%, is flagged unsafe;
    - keys without a signal leave the search;
    - if no key moves idle, the idle gap is a rule question (the work plan), not sizing;
    - rare drops per depth act on the Age and are read on artifacts and depth only.
  - Result of the pilot (E117): four keys carry a safe signal the right way (water gathering ticks, harvest per field,
    hunger decay for idle; the birth chance for population, with idle slightly up). Water yield and thirst decay move
    population but raise the avoidable rate: unsafe. Five keys carry no signal. Rare drops are fixed when a game is
    founded and need whole games. One step moves idle by 0.03 at most against a gap of 0.26, so the idle target is
    a work-plan rule (X4), not sizing.
  - Idle study (E118): in a safe colony nothing is short, so providers, builders and guards wait; the single upgrade slot
    is the only surplus work. Parallel upgrades after the armory's gear and the rare-mineral mining (`workPlan.advanceFirst`)
    cut idle by 0.15 on snapshots with the advance unchanged; to be judged on whole games before adoption.
    - Whole games (`spec_af_age.json`, 48 games to the first Age end, paired against `spec_cap_age.json`): idle -0.08
      (z -11.4), Ages ended 43 -> 43, artifacts +0.23, avoidable rate +0.050 (se 0.058), spec total gap 1.62 -> 1.17. The
      E118 rules pass, but one compound_crisis game (2800028) fell behind from year 14 and starved (250 deaths, 382 -> 100
      dwarves), and both tiers now have a 20% drop. Likely cause: the parallel loop spends wood and stone down to zero.
      Not adopted; a wood-and-stone guard (`materialRatio`) on each further parallel upgrade is added and must be
      measured on snapshots and then on whole games.
    - Result with the guard (E119): not adopted. Idle -0.08, Ages 43 -> 44, but the avoidable rate +0.074 (se 0.062)
      and the famine game is unchanged (the guard never binds there). Open suspect: the food levy does not release
      upgrade jobs.
- X1 specification v1, agreed with the user on 2026-12-03:
  - Measured on set D: 48 games, 24 standard and 24 hard (compound_crisis, underrealm_late_gauntlet and full_sim,
    8 each), endgame on, the council as player. Played to 40,000 ticks and stopped at the first Age end, plus the
    20,000-tick horizon.
  - Every value is judged per tier.

| # | Target | Standard | Hard |
|---|---|---|---|
| S1 | Age length: tick of the first Age end | median 18,000-22,000 (about 22-28 years) | median at most 1.5 x the standard median; an Age ends within 40,000 ticks in at least 6 of 8 games of each scenario |
| S2 | Survival | avoidable deaths at most 1.0 per 100 dwarf-years; no extinction; the founders of a new Age never die out | avoidable rate at most 2 x the standard rate; at most 1 extinction in 24 |
| S3 | Population and stability | first-Age population (tick 10,000 to the Age end) 300-600; no 20% drop within an Age (the Age reset excluded); year-to-year variation at most 0.1 | as standard |
| S4 | Labor | idle share of the able adults 15-35% over the Age; hungry or thirsty at most 1% of the dwarves | as standard |
| S5 | Limits | a cap stands only when a cost or simulation speed explains it; otherwise limits come from costs | as standard |

  The E110 game against the specification (from E110 and E111):
  - S1 holds for standard (median 19,475) and for the hard median (24,335, within 1.5 x).
  - S1 fails for underrealm_late_gauntlet: an Age ends in only 2 of 8 games.
  - S2 passes in standard: 0.41 per 100 dwarf-years at 20,000 ticks. A second-Age colony died out under W1.
  - S3 passes: first-Age population 322.
  - S4 fails: idle 54%.
  - S5 fails: wells capped at 40, wood and stone targets of 8 and 6.
- X2 inventory (2026-12-03): every hand-written rule and cap of the v2 systems, read from the code; each claimed
  defect checked by hand before it is listed.
  - World defects, fixed by hand and measured:
    - D-a: an expedition spends its room cost, kit and mithril before picking its party. The idle and party-size
      checks count every caste, but the party is guards only, so with no idle guard the cost is lost and nobody
      leaves (`ruins.js` `startExpedition`). Fixed and adopted (E112): the party is picked first.
    - D-b: the founders of a new Age can starve out. Under W1, standard 2800001 lost its 30 founders about 1,400
      ticks after the Age end, and second-Age colonies stay at 30-100 dwarves in every run. Cause and fix: D-d (E112).
    - D-c: expedition parties come only from adults with no job (`getIdleAdults`), so a working colony fields weaker
      parties (E111). `ruins.expedition.draftWorkers` is written and off.
      - Checked by hand: with castes on the party is guards only, but the free-dwarf check (`minIdleAdults`) and the
        party size count the free adults of every caste. With 2 free guards and 6 free delvers a room asking for 3
        sends 2. Guards gather materials in peacetime, so they are rarely free.
      - Fix: `ruins.expedition.guardPool` makes both checks count the dwarves the party is picked from (the
        guards), so no party leaves below `partySizeMin`; `draftWorkers` on lets a guard at ordinary work
        (gathering, fields, herds, hunting, preserving, mine, logging and brewery shifts) leave it to join, never a
        build site. The old game keeps both off. The solidity probe records every party's size and the parties
        that leave short.
      - Rule, fixed before the numbers: 48 full 20,000-tick council games with both switches on against the same
        games with both off (E114 defaults). Adopted when extinctions do not rise, avoidable deaths, Ages ended
        and artifacts are not worse beyond one SE, the second Age's founders survive and no party leaves short.
      - Result (E115): adopted; no party leaves short (215 -> 0), mean party 5.1 -> 6.1, deaths and Ages ended
        unchanged overall, hard-tier artifacts +1.0.
    - D-d (found while tracing D-b): rock faces (`scarp`) blocked walkers.
      - It was the only surface terrain that could not be walked. Movement follows a path field only within 18
        tiles of the target; farther out it steps greedily, with a local detour of 14 tiles. Gather targets are the
        nearest ready tile in a straight line from home.
      - D-b is this defect. In standard 2800001 the new Age's river runs in a gorge between rock faces 20 tiles long.
        With the near river tiles cooling down, water carriers picked gorge tiles that look close, could not climb
        out, and held their jobs for over 1,000 ticks. Water reached 0 at tick 900 of the Age and 31 dwarves died of
        thirst.
      - Wells were not planned: the capacity estimate counts the gorge tiles too.
      - Across the first Age of the 48 set-D games (snapshots at 6,000 ticks, 400 ticks played), 3.3% of job samples
        were stuck: the same walking job for over 150 ticks, still away from its target. Most were water (26,000)
        and food (18,000) gatherers; standard 2800018 had 30.7%.
      - A first fix kept the rock faces and patched around them, with a whole-map path field and gather targets by
        walking distance. Set-D snapshots from 8,000 ticks, 6,000 ticks played: avoidable deaths -0.40 per game
        (z -2.1), mean population +1.7.
      - The user set the rule instead: no map tile ever blocks a walker; terrain only changes how fast a dwarf
        crosses it.
      - The user added: walkers should still prefer easy ground whenever it is quicker.
      - Fix, part one: rock faces are walkable with a movement delay of 3 ticks (mountains and marshes 1). The new
        `display.terrain.unbuildable` keeps them free of buildings and spawns. The rock-face delay is an X3 sizing
        key.
      - Fix, part two: walking is planned by travel time.
        - `population.pathing.field.weighted`: path fields are travel times (Dijkstra; a step costs 1 plus the
          delay of the cell it enters), and the step choice counts the full delay of the next cell. Before, the
          fields counted steps and the step choice counted 0.3 of the delay.
        - `population.pathing.field.wideFallback`: a walker outside the target's 18-tile window walks on a
          whole-map field instead of stepping straight at the target.
        - `resources.nearestByTravel`: gather targets are the quickest tile to reach from home.
        - The old game profile keeps all three off.
        - With the three switches off and rock faces blocked, the game is bit-identical to E110 (fingerprint, D-a
          aside). Simulation speed is unchanged (fingerprint 25.6 s against 26.5 s).
      - Saved colonies keep the terrain they were founded on; a new Age founds its map with the rule.
      - Underground walls, chasms and magma (`underrealm.walkable`) still block. They are the cave walls.
      - Rules, fixed before the numbers. D-a and D-d are accepted as defect fixes when all of these hold:
        - D-a on set-D snapshots from 8,000 ticks, played 6,000 ticks: the avoidable rate is not worse beyond one
          SE, and the Age-end rate and the median Age end are not worse;
        - D-d in full 20,000-tick council games (the snapshots keep their old terrain), open rock faces with
          travel-time walking against blocked rock faces with step-count walking, both with D-a: no more
          extinctions, avoidable deaths not worse beyond one SE, and the second Age's founders survive at least as
          often.
  - The well cap, lifted with the user after E112: `waterWorks.maxWells` null means no cap. Wells then stop where the
    capacity covers 1.3 x the need or no site is left within 10 tiles of a village centre. Rule, fixed before the
    numbers: 48 full 20,000-tick council games without the cap against the E112 game. It is adopted when extinctions
    do not rise, avoidable deaths are not worse beyond one SE and the second Age's founders survive. The solidity
    probe now records the wells at each season end, so the most wells any game digs is reported.
    Result (E113): adopted; wells per game median 66, most 121.
  - The other caps, classed with the user's go-ahead after E113:
    - True caps, lifted behind switches:
      - `outposts.maxOutposts` (null = no cap; outposts then stop where no site keeps `minDistance` 15 from every
        settlement);
      - one structure upgrade in the whole colony at a time (`workPlan.parallelUpgrades`: spare builders start
        upgrades while materials last, each structure once);
      - the build queue of 2 sites (`jobs.buildQueue` null; the old game keeps 2).
    - Not caps, kept with their reason:
      - tool upgrades: one colony-wide tool level, which can only rise one level at a time;
      - expeditions before the rooms are cleared: the rooms are fought in order;
      - logging camps (`ecology.camps.max` 6): spent camps are abandoned and replaced, so live camps are never
        capped;
      - one queued site per type (logging camp, mine, brewery): the planner wants one more of a kind, and the guard
        keeps it from planning the same need twice.
    - Decisions, not caps (X4 lever candidates): `outposts.minPopulationPer` 120, the expansion trigger. The 3
      hunting routes are world content: the number of migration routes.
    - Result (E114): outposts and the build queue lifted; parallel upgrades rejected (an extinction, fewer Ages)
      and moved to the X4 decisions with `outposts.minPopulationPer`; one lodge per route not binding.
    - Unclear: one hunting lodge per route (`hunting.plan.lodgesPerRoute`). It caps hunters at 3 per route, but the
      take is bounded by the hunting intensity. Probed at 3 lodges per route to see whether it binds.
    - Rules, fixed before the numbers. 48 full 20,000-tick council games against E113 (`council_x2_nocap.json`). The
      lifted caps are adopted together when:
      - extinctions do not rise;
      - avoidable deaths are not worse beyond one SE;
      - Ages ended and artifacts are not worse beyond one SE;
      - the second Age's founders survive.
      The lodge probe (3 per route, on top of the batch) shows the cap binds when hunting food or population moves
      beyond one SE. If it does not, the rule of one lodge per route stays, with "not binding" as its reason.
      The solidity probe records, per season, the settlements and the most upgrades, build sites and lodges at once.
    - The batch failed its rule (E114), so each cap was then lifted alone against E113 under the same rules. The
      lifts that pass alone are adopted only once the same rules hold for them together.
  - Caps without a cost or speed reason (S5), inventory of E112, settled by E113 and E114: the well cap, the
    outpost cap and the build queue are lifted; one structure upgrade at a time stays as an X4 decision; tool
    levels, ordered rooms, recycled logging camps, one queued site per type and one lodge per route stay with
    their reasons; 120 dwarves per settlement and the hunting routes are a decision and world content.
  - `CORE_KEYS` rebuilt (2026-12-03): the 28 sizing keys below, each read by 4 traced set-D council games (standard,
    compound_crisis, underrealm_late_gauntlet, full_sim; `scripts/config_trace.js`). Four old core keys (growth cap
    rate and floor, water per capita for births, emergency role ratio) and four frozen ones (field node capacity,
    food per capita for births, soft cap, manager ratio) are no longer read and were dropped; five old core keys
    still read but not sizing (gather triggers, need thresholds, the birth food floor, the housing target) joined
    the frozen keys. The v2 sections are classed as core in the audit. Per-room ruins chances are content.
  - Sizing (X3 calibration keys, to replace the old-game `CORE_KEYS`): work per unit (`jobs.gatherTicks`, sow,
    harvest and tend ticks, preserve and herd-tend ticks), yields (`agriculture.harvestPerField`,
    `jobs.gatherYield`, herd yield, mine rare drops, ruins hazard and artifact chances), risks (deep-raid
    strength and casualty rate, outbreak rates, raid defense per guard), the helper pace (`castes.levy.efficiency`),
    and the time scale of births and ageing.
  - Decisions written by hand (X4 lever candidates; each also exists as a council rule):
    - the safe gate for surplus work (`workPlan.safe`);
    - the levy trigger (`castes.levy`);
    - field coverage 1.5 and the herd share 0.4;
    - the upgrade and surplus build order;
    - the crew's size, placement and roles;
    - expedition readiness and dispatch;
    - houses at 1.7 beds per dwarf;
    - the well coverage of 1.3;
    - hospital timing (outside the health lever);
    - helping the providers and drafting;
    - the steward's permanent restraint of trade, contracts, festivals and warrior training.
  - Levers that are partly inert:
    - `ventures` moves only the governor biases of the Underrealm crew (±0.1), not its size or placement.
    - `family` beyond about 0.9 changes nothing (the ramp's floor at 0.8, E71 by design).
    - `guards` barely changes raid defense: about 32 adults of other castes saturate it.
  - Dead or harmless: the council's cautious posture changes no group (`cautiousGroups` is empty), and the forced
    tribute on a critical shortage can never be paid.
  - A claim checked and rejected: the wood and stone targets (8 and 6, plus 0.08 and 0.06 per dwarf) were thought to
    keep the stock below the armory's cost. In the bank the stock is 111 wood and 205 stone at tick 6,000, every game
    has an armory, and forges and alchemy labs follow.

- I. Work for idle hands (user, 2026-12-03, after E118): idle is slack in a safe colony, so the fix is real work with a
  real return, never busywork. Agreed with the user: guard escorts and drills first, winter fuel after.
  - What the code does today (read before the design):
    - Only delvers go below ground. A crew's guards are delvers in the guard role (`underrealm.crew.roles`: miner
      0.12, hauler 0.08, guard 0.1, so a third of the crew); in a deep raid each guard cuts casualties and losses by
      `guard_mitigation_per_guard` 0.07, at most 0.9. A frontier crew of about 22 has about 7 guards (mitigation
      about 0.5). E31: more guard roles cut deep-raid deaths and slowed the advance, because they replaced miners.
    - Deep raids are the first avoidable cause: about 11 of 24 avoidable deaths per game to the first Age end (E116).
    - Guards (quota 0.1) stand idle 60-88% of the time in peace (E118). Surface raids count guards as full
      defenders and other adults as 0.25; `raids.castes.defenseAdults` 8 guard-equivalents give full defense.
    - Warrior League training (every 36 ticks, 2-6 fighters, 2 food, 1 beer, 1 iron a session) raises rating and
      valor, read only inside the League (dispatch, tournaments, duels). The ruins and the Underrealm never read
      them; expedition readiness is gear only. `dwarf.experience[line]` (castes) speeds a line's work up to +30%.
  - I1. Guard escorts (`underrealm.crew.escort`, off until measured):
    - Guards of the guard caste go down with the frontier crew as extra guards, on top of the delver crew (no
      miner is replaced). They count as guards for raid mitigation, wards and every other guard effect.
    - How many: enough to bring the floor's mitigation to a target set by the depth's raid strength, never more
      than a share of the guard caste, and always leaving `raids.castes.defenseAdults` guards on the surface.
    - They come up during a surface raid and under the food levy (the levy calls every caste, as today).
    - No new state fields: escorts use the existing `underrealmDuty` with role `guard`, so saves keep their shape.
    - Variant I1b, measured on its own after I1: with escorts present, the crew's delver guards turn miners (faster
      advance; checked against the Age-length band).
  - I2. Guard drills (`workPlan.drill`, off until measured): in peace and outside the levy, idle guards drill as a
    work job (a visible task at a watchtower or the village centre). Drilling builds guard-line experience
    (`dwarf.experience`), and experience scales that guard's raid mitigation and surface defense up to
    `castes.experience.maxBonus`. Drills cost food only (no iron: iron forges the gear the advance waits for). No
    readiness bonus in this step: the standard Age has about 2,300 ticks of margin before 18,000.
  - I3. Winter fuel (proposed, designed after I1-I2): wood burnt per household in winter, gathered in autumn into a
    reserve of its own (months of winter, a stock-ratio rule like the beer reserve); house and expedition wood
    thresholds count only the wood above that reserve; fuel stays allowed under the food levy after food and water;
    no fuel costs health (the existing cold path), never a direct death; the dose sized to stay within the regrowth
    of the poorest set-D forest (standard minimum 411 density units, about 1,500 wood a year).
  - I4. Guard quota (X4 lever candidate, only after I1 is adopted): castes.quotas.guards 0.1 -> 0.15-0.2 once guards
    have work, taking new adults from the providers (60% idle).
  - Estimate, not a target: parallel upgrades -0.08 (measured, E118), escorts about -0.08, fuel about -0.05; standard
    idle 0.57 -> about 0.36, inside the band only with I4.
  - Measurement, rules fixed before any number (each step alone, then whole games):
    - Snapshot A/B first: the E117 bank (48 snapshots at tick 8,000, 3,000 ticks, paired). A step goes on to whole
      games only if idle or deep-raid deaths move by |z| >= 2 the right way and the avoidable rate does not rise
      beyond one SE.
    - Whole games: set D, 48 games played to 40,000 ticks and stopped at the first Age end, paired against the
      adopted reference, judged by `experiments/spec_probe.js`. Adopted when, in each tier:
      - the avoidable rate does not rise beyond one SE and deep-raid deaths do not rise (I1: fall with z <= -2);
      - surface-raid deaths do not rise beyond one SE;
      - Ages ended within 40,000 ticks are not fewer, and the standard median Age end stays within 18,000-22,000;
      - no extinction in standard, at most 1 in 24 in hard, and no game with a new 20% drop;
      - artifacts are not lower.
    - Idle, population and the total spec gap are reported for every run, never as the reason to adopt.
  - Order: I1 (escorts), then I1b, then I2 (drills), then I3 (fuel); I4 belongs to X4.
  - Result of I1 (E120): no effect. At the deep floors the delver crew already has 13-15 guards (the 0.9 cap); the
    deaths left come from the cap and the at-least-one-death rule. Where escorts would help, the guard caste left
    after ruins parties and the surface reserve is 0-4 dwarves.
  - I5. Lever screen (user, 2026-12-03: "every possibility, on snapshots"): every council lever held low (u 0) and high
    (u 1) over the council's choice, plus `workPlan.helpProviders`, from the E117 bank (48 snapshots at tick 8,000,
    3,000 ticks, paired against the council base). Lever paths cannot be tested with `--set`: the council writes them
    every decision (the E118 providers-quota run tested nothing); `snapshot_probe.js run --profile` now holds them.
    Rules, fixed before the numbers:
    - signal: the idle share falls with z <= -2;
    - unsafe: the avoidable rate rises beyond one SE (all games or a tier), hungry or thirsty above 1%, or deep-raid or
      surface-raid deaths rise with z >= 2;
    - slows the advance: depth or artifacts fall with z <= -2;
    - candidate = signal, safe and the advance kept; a candidate goes to whole games before any adoption.
    - Result (E121): candidates reserves high (-0.05) and delvers high (-0.04); family high (-0.03) raises the
      population above the S3 band; providers low and winter low unsafe in the hard tier; no signal elsewhere.
  - I6. New trades (user, 2026-12-03: "can we invent other trades?", trades before the whole-game lever test).
    - Size of the gap: at ticks 8,000-11,000 the standard able adults are 76% of the population and idle 65% of the
      time; the band's upper edge (0.35) needs about 0.30 of the able time in new work, about 23% of the population
      (about 115 dwarves at 500). Only work that grows with the population can fill that; a small trade is worth it for
      its return alone (safety, advance), not for the idle share.
    - Ward study (read-only, E117 bank, 48 snapshots, ticks 8,000-11,000, council): 1,271 deep raids. Shrines stand on
      every staffed floor below depth 1; ward charges sit at 7.5 of 8 on average (empty 5% of the time) and mana
      crystal at about 1,070, so every raid spends exactly `consume_on_raid_start` 2 charges (strength x 0.84). Crews
      on raided floors are 40-67 dwarves with 13-23 guards (mitigation capped at 0.9); 71% of deep-raid deaths fall
      at depths 7-10, where raid strength is 0.65-1.04. Wards are not short of charges or materials: the spending rule
      is the limit.
    - T1. Rune carvers (`underrealm.shrines.ward.carving`, off until measured): ward charges stop charging by
      themselves and are carved as work (a task at the workshop, stone and mana crystal as today, `workTicks` per
      charge), carried to the staffed floors deepest first. A raid spends charges in proportion to its strength (up
      to a higher `consume_max_per_raid`, with a larger store per floor), so the deep floors take the most. Expected
      return: at depths 7-10 six charges instead of two cut raid strength by about 0.48 instead of 0.16, and deaths
      there in proportion. Labour is small (about 1-3 dwarves): a safety trade, not an idle fix. Under the food
      levy carving stops; charges already carved stay.
    - T2. Caravaneers (designed only after the user picks the cargo): today trade camps send their own caravans and
      trade only food, water, wood and stone (food and water never given), so no dwarf works for trade. Colony
      caravans would be dwarves carrying surplus to a camp and back (risk: the existing raider interception). Open
      choice, because the return decides the risk:
      - rare minerals or gear speed the advance; the standard Age median (19,251) is only about 1,250 ticks above
        the 18,000 floor;
      - iron and mana crystal only: safe for the Age length, small return;
      - livestock and seed grain: more land capacity, but the standard population (692) is already above the band.
      Labour: camps (at most `externalCamps.maxActive`) x party x trip ticks, about 10-15 dwarves.
    - T3. Menders (`maintenance`, off until measured): houses, wells, workshops and roads lose condition each year;
      menders repair them as tasks with wood and stone. A structure left unrepaired loses capacity in steps (house
      beds, well output, workshop pace) only after `graceYears`, never a direct death; repairs pause under the food
      levy and resume after it. The yearly wear is sized so repair takes about 8-10% of the able time at the
      standard population, and the hard-tier check is that no game loses capacity in a crisis year. This is the
      one new trade that grows with the colony, like winter fuel (I3).
    - T3 sizing check (before any code, standard game 2800001 at tick 8,000, population 511): the colony stands on
      252 houses (1,602 beds, `buildTargetRatio` 1.7 and houses never pulled down), 342 fields, 89 wells, 65 canal
      tiles, 29 latrines, 28 farms, 12 watchtowers, 10 granaries, 7 hospitals and a few workshops. Their whole build
      work is about 28,500 dwarf-ticks (house 16, field 40, well 45 ticks ...), while the able adults have about
      312,000 dwarf-ticks a year and leave about 200,000 idle. Upkeep at a plausible 10-20% of the build work a year
      is 3,000-6,000 dwarf-ticks: about -0.01 to -0.02 idle, not -0.08 to -0.10 (the first estimate assumed repair
      work out of scale with the build times). Even rebuilding the whole colony every year would be about -0.09.
      Consequence: what the colony has built is worth about one month of its idle time, so only work that is consumed
      every year in proportion to the dwarves (needs like winter fuel, I3, or new goods) or lower output per worker
      (X3 calibration) can fill a gap of 0.30.
    - Not pursued: lookouts (surface raids are rare: 0.6 deaths a game in standard), healers (hospitals exist, Q3),
      storekeepers (the reserves lever does it, E121).
    - Estimate, not a target: reserves high plus delvers high about -0.09 (E121), winter fuel about -0.05, menders
      about -0.01 to -0.02 (sizing check below the T3 entry), caravaneers about -0.02; rune carvers about 0.
    - Measurement, rules fixed before any number (each trade alone, then whole games):
      - Snapshot A/B (E117 bank, 3,000 ticks, paired against the council base). T1 goes on to whole games if
        deep-raid deaths fall with z <= -2; T2, T3 and I3 if idle falls with z <= -2. For every trade: unsafe if the
        avoidable rate rises beyond one SE (all games or a tier), hungry or thirsty above 1%, or surface-raid or
        deep-raid deaths rise with z >= 2; held if depth or artifacts fall with z <= -2.
      - Whole games: the I rules above (set D, 48 games, first Age end, paired, `experiments/spec_probe.js`).
    - Proposed order: T1 (small, clear return, simple), then T3 with I3 (the large population-scaled work), T2
      after the cargo choice.

### S5. Two-level policy and chained improvement (D3, D4)
- Cadence, snapshot starts and the 20,000-tick gate moved into S4 (S4c, S4d, S4f); what stays here
  is the two-level policy, the snapshot A/B and the chained-run improvement test.
- First (E36): temporally correlated exploration. The trainer draws the lever exploration noise once
  and holds it for K decisions (about a season) instead of redrawing it every 10 ticks, so one
  exploratory choice lasts long enough to change the outcome. Screen K against the per-decision
  control on the E36 recipe, then 3 replicates of the best K against the council at 8,000 and
  20,000 ticks. This is the cheap precursor of the seasonal plan below.
- Try a two-level policy: a seasonal plan chosen at the start of each season (growth, reserves, risk,
  workforce) plus small adjustments at the regular cadence; it shortens credit assignment to a few
  decisions per year. Adopt it only if it beats the flat policy under the same pass criteria.
- Mid-game snapshot starts, so training does not always restart from tick 0: a bank of saved
  states (session graph saves, `src/persistence.js`) taken from games at 2,000-16,000 ticks across
  seeds and scenarios; each training episode starts either from tick 0 or from a bank state, and
  plays a normal-length episode from there. The critic then sees late-game consequences (cohort
  aging, node depletion, deep raids, nemesis sieges) at the cost of a short episode, and the early
  game stops dominating the samples. Rules: the bank mixes steward games with games of the current
  best policy and is refreshed at the start of every chained run, so the policy also learns from the
  states it produces itself; snapshots are deterministic per seed and kept out of `models/`;
  evaluation and the gate still start from tick 0 (8,000 ticks) plus a 20,000-tick check.
  A/B: fresh-start only vs 50% snapshot starts at equal wall-clock, 3 replicates, judged on
  20,000-tick games.
- Pass: training wall-clock per simulated tick down >= 25% at equal episode length; equal or better
  result at equal wall-clock; snapshot starts beat fresh-start-only on 20,000-tick games with z >= 2
  (or are dropped); improvement per run: 3 chained runs where each run is >= the previous minus one SE and
  run 3 beats run 1 by >= 5% population with z >= 2.

### S6. Observation v2, scale and curriculum (D5; S6 and S7 merged on 2026-11-26, one fresh training cycle)
- Observation: age structure and food/water autonomy landed in S4e; add ticks to the next winter,
  reserve per dwarf vs the birth requirement, a births-blocked flag and deep-raid threat vs defense;
  remove features with no permutation importance; keep the vector no larger than today (80).
- Scale: in the same fresh training cycle, dose-response on foundation length (1,920, 3,840 and
  7,680 episodes at cadence 10) and a scenario mix weighted toward scenarios where the policy trails
  the council; 3 replicates at the chosen length.
- Pass: critic explained variance >= 0.95 on 8,000-tick episodes; +5% population vs S5 with z >= 2
  at 20,000 ticks; gain per training minute stays positive up to the chosen budget; the official
  dual-horizon gate promotes (LCB > 0 at 8,000, not worse at 20,000) against the previous best.

### S8. Production hardening (D8)
- Promote through `npm run ai:train:m4pro -- --fresh`, regenerate regression baselines and
  validation reports (`npm run ai:validate`), refresh the benchmark baseline, update README.
- Pass: `npm test` and `npm run ai:validate` green; `npm run ai:play` beats the steward on the
  standard-game benchmark (paired, 4 seeds x 8,000 ticks) with no extinctions.

---

## 6. Measurement protocol

Rules:
- Pair every comparison by seed; report mean delta, SE, z, wins and extinctions.
- Simulation changes: 4 players (`default` = steward, `gov:2` = everything on, `random`, `neglect`), >= 24 games
  (48 after S1), 8,000 ticks; a 20,000-tick check only when a change affects aging or long cycles.
- Training changes: 3 fresh replicates, each evaluated on the same games; adopt when the pooled delta
  on population (final at 8,000 ticks, second-half mean at 20,000, E51) or `rpp` has z >= 2, avoidable
  deaths and extinctions do not worsen beyond one SE, and wall-clock per unit of gain does not grow.
  `experiments/replicates.js` stops after any replicate when every finished one has 8k `rpp` z <=
  `ai.evaluation.earlyStopZ` (-1) against the comparator, and plays 20k only for replicates that pass
  the 8k test (`staged`; `--eval-set staged=false` for full scorecards).
- Long horizon: judge 20,000-tick games on the second-half mean population, never on the final
  snapshot alone (E50: paired SE 0.57-0.79 times smaller).
- Report the AI control share (section 1) for every scorecard; S2-S4 must increase it.
- Treat |z| < 1 as no effect. Keep the machine otherwise idle during training and evaluation.
- A new start policy or config means a new session folder; compare only within a session.

Commands (`S=experiments/runs/<session>`):

```bash
node experiments/challenge_probe.js --plan eval --players default,gov:2,random,neglect --episodes 24 --ticks 8000 --workers 8 --out $S/scorecard.json
```

```bash
node experiments/challenge_probe.js --plan standard --players default --ticks 8000 --workers 4 --out $S/standard.json
```

```bash
node experiments/challenge_probe.js --report $S/scorecard.json $S/standard.json
```

One recipe run (any recipe key can be overridden with `--set`; the folder is self-contained):

```bash
npm run ai:train:recipe -- --out $S/<variant>_r1 --set gamma=0.998
```

Scorecard of one policy against the council (or `--against <policy>`), and the promotion gate:

```bash
npm run ai:scorecard -- --policy experiments/runs/<run>/p.json
```

```bash
npm run ai:promote -- --policy experiments/runs/<run>/p.json
```

Replicated recipe runs against the council (training, scorecard, lever readout, pooled paired summary
in `<session>/<name>_summary.json`; resumable, any machine with `npm run ai:bootstrap` done, since
torch and numpy are pinned so runs reproduce across machines):

```bash
node experiments/replicates.js --session experiments/runs/<date>_<id> --name <variant> --set <recipe key>=<json>
```

Simulation A/B without code changes: add `--set path=value` (JSON values) to `challenge_probe.js`;
the override applies to the final effective config of every game.

Deterministic regression of the no-AI game: `npm run bench:candidate` then `npm run bench:diff`
(JSON reports in `debug/`, cached baseline in `benchmark_cache/`).

---

## 7. Tuning surface (`config.json`)

| Area | Keys | Current |
|---|---|---|
| Gathering | `jobs.gatherYield` | food 1, water 1, wood 1.15, stone 1.15 (training override aligned) |
| Seasons | `seasons.modifiers.winter`, `.autumn` | winter yield 0.45, regen 0.25, births 0.5, needs 1.12 |
| Drink | `consumption.beerRelief`, `structures.brewery.outputPerTick`, `.foodCostPerTick`, `.stopWhenBeerReserveRatioAbove` | 0.25, beer 0.5, 0.1, 1.5 |
| Births | `population.reproduction.resourcePerCapita`, `.minStockpileRatio` | food 2, water 2; hard stop below a stock ratio off (0; was 0.6, E52) |
| Growth cap | `population.reproduction.growthCap` | on; 25% a year, at least 20 births a year, burst 2 (E29) |
| World variety | `variety.ranges` | on; food 0.7-1.3, water 0.8-1.2, winter 0.5-1.5, needs 0.9-1.1, raids 0.25-1.75 (E31) |
| Lifespan jitter | `population.aging.lifespanJitter` | 0 (E30, not adopted) |
| Reward | `ai.reward.*` | population 1 per 100, deaths 10 (E73; was 2), distress 1 at 0.6, reserves 0.3 at 2 per dwarf, depth 20, landmark stage 5, prestige 0.2, drawdown 1 per 100 below the cycle peak, extinction 2,000 (T5, E46; was 20 without drawdown) |
| Recipe | `ai.training.recipe` | `v2-base`: 10 ticks per decision, gamma 0.9995 (E78; was 0.999), 7 workers, lever noise held 280 decisions with lever log std 0 (E47, E48; was 1 and the job-head value), policy lag 1 batch, bank 48 council games at 2,000-40,000 ticks (policy share 0.5 on chained runs); foundation 1,920 episodes x 8,000 ticks (E78; was 2,800), 50% snapshot starts, entropy 0.008 -> 0.002 over 15,000 episodes; finetune 50 x 8,000 ticks (was 3,600) (T1) |
| Evaluation and gate | `ai.evaluation` | council at 10 ticks per decision; eval plan = 12 named scenarios (`ai.evaluation.scenarios`); horizons 8k (eval plan, 24 games, seeds from 100,000) and 20k (`mixed`: the standard game for half the games plus the hard tier `compound_crisis`, `underrealm_late_gauntlet`, `full_sim`; 32 games, seeds from 101; was the standard game alone until A5); `tiers` easy / medium / hard of the eval scenarios from the council's 8k reward per tick (E57, report only); `rotateScreen` on: against a policy the fixed games are re-seeded from its content (A5); gate on 20k `rpp` since E78: delta >= 0.005, LCB z 1 > 0 on the fixed games; 8k guards extinctions and avoidable deaths, none worse beyond 1 SE (was: gate on 8k `rpp` with LCB z 1.96 and 20k guards `rpp`, second-half population, extinctions, avoidable deaths, T3, T5/E45, E51); `staged` true (the gate horizon first), `earlyStopZ` -1 for replicated runs (E51); `gate.confirm`: a pass is replayed on 48 fresh games per horizon (seeds from the candidate's content), the 20k gain must hold there with LCB z 1 and the 8k guards are judged once on the fixed and fresh games together (`poolGuards`, 72 games) (A4, E56); `gate.councilFloor` (E78): against a champion, `rpp`, second-half population, extinctions and avoidable deaths not worse than the council beyond 1 SE at 20k on the fixed games; `gate.baseline` (E78): with no champion, the same four not worse than the council beyond 1 SE over the fixed and fresh 20k games together, plus the 8k guards, promote the first champion; `gate.longPath` off since E78 (A6: a candidate not worse at 8k with a clear 20k gain) |
| Training loop | `ai.training.loop` | cycles `continue`, `focus`, `continue`, `focus`, `fresh` (A6; `focus` = a continuation with `scenarioFocus.strength` 1, A5); 8 h budget per call (`--hours`), cycles sized by `estimate` (4.8 s per training episode until the session measures its own pace, evaluation 0.4 h, focus check 0.4 h, bank build 0.5 h when not cached; A7); workers `auto` from the chip (A8: P + 0.5 x E, training - 1, memory and max 16 caps); console `report` every 15 min with WATCH above update size 0.05, below value fit 0.5 or above 25% colonies lost (A7); patience 4 cycles without a promotion or a better gate lower bound; reps above 100; `continue` sets: foundation 480 episodes, lr 1e-4 -> 5e-5, entropy 0.002, difficulty 1 (A3) |
| Scenario focus | `ai.training.recipe.scenarioFocus` | strength 0 by default (catalog weights); with strength s the continued policy and the council play 48 8k eval-plan games (seeds from 400,001) and each eval scenario's weight is multiplied by 1 + s x its shortfall below the mean advantage over the council / the largest shortfall (A5) |
| Trainer | `ai.training.trainer` | algorithm hyperparameters only (clip, KL, GAE, value loss and clipping, normalization, 2x128, log std init) plus the 80-name feature list (T4) |
| Scenarios | `scenarios` (top level) | 19-entry catalog: training weights and difficulty windows, overrides; the game's scenario presets reuse its overrides as test templates (T4 moved it out of `ai.training`) |
| Steward | `ai.steward` | on; decisions every 20 ticks; all 9 governor groups restrained; safe reserve 3 per dwarf and 30 dwarves for future cautious groups |
| Emergency reflex | `population.roles.emergencyMinRatio` | 0.15, last resort (E29) |
| Modifier bounds | `simulation.modifierBounds` | gather yield 0.35-1.6, need decay 0.8-1.4 |
| Core keys | `scripts/audit_config.js` `CORE_KEYS` / `FROZEN_KEYS` | 28 sizing keys of the v2 game (X2, 2026-12-03): work per unit, yields, risks, pace, biology and lifespans, all read by set-D council games; 32 screened R6 keys frozen (the 8 the v2 game no longer reads dropped). Was 20 old-game keys from R6 (E28, E29) |

---

## 8. Decision log

| Date | Evidence | Decision |
|---|---|---|
| 2026-11-23 | E5, E7-E9 | `m4-pro` = foundation 640 + finetune 50, no endgame phase; entropy/epochs unchanged |
| 2026-11-24 | E13 | `m4` profile pins 7 workers |
| 2026-11-24 | E14-E16 | Recipe tuning paused; redesign leverage, reward and evaluation |
| 2026-11-24 | E17-E18 | Tight economy: fractional yields 1.0, lean winter, costly capped beer, proportional jobs, births need 2 stock per dwarf |
| 2026-11-24 | E19 | Six-term outcome reward, 8,000-tick `rpp` gate, gamma 0.998 |
| 2026-11-24 | - | Cleanup: legacy 71-term reward, round-robin allocation and integer yields removed (games bit-identical); Markdown reports replaced by JSON; workbook, manual and evidence files folded into this document |
| 2026-11-25 | S0 | Scorecard v1 complete: 3 fresh replicates average 74.6 pop (SD 9.1), +31% vs default, all below gov:0; training changes need >= 3 replicates |
| 2026-11-24 | S0 | Plan reordered: steward (now S2) before simulation changes (now S3) |
| 2026-11-25 | D1 | S4 rewritten around a lever audit: expose growth, reserves, workforce, build priority, risk and defense only if they measurably move outcomes |
| 2026-11-25 | D9-D12 | Added: reflexes move into the steward, widened lever ranges, per-game variety (S3d), rationing/trade/event/scouting levers, seasonal two-level policy, council decrees, AI control share metric |
| 2026-11-25 | S1 | Train/serve skew fixed (E20); speed hypothesis withdrawn (E21); `eval_paired.py` stays the reference evaluator |
| 2026-11-25 | S2 | Steward on by default with every venture group restrained (E23); emergency reflex kept (E22); council decrees and Colony Report row added |
| 2026-11-25 | D13 | Rationalization step R inserted before S3: system ablation, key classification, modifier ledger, one decision chain, three-level config, sensitivity screen |
| 2026-11-25 | R1-R5 | Dead keys removed; systems labelled; 50 core keys; modifier ledger with bounds; one decision chain; overrides profile-only (E24-E27) |
| 2026-11-25 | R6 | Tuning surface cut to 18 measured keys, 32 frozen (E28); step R complete |
| 2026-11-25 | S3-0 | Growth becomes an AI lever in S4 (no birth reward); S5 adds mid-game snapshot starts; S6 adds the age structure |
| 2026-11-25 | S3 | Growth cap 25%/year + floor 20, emergency reflex 0.15, wide per-map variety on; jitter and founder spread rejected; scorecard v3 (E29-E32) |
| 2026-11-26 | S4a | Strategic cadence, snapshot starts, age/water observation and a 20,000-tick gate check move into S4, before the first fresh training: the strongest levers pay at 8,000 ticks and cost at 20,000 (E33) |
| 2026-11-26 | S4a | Levers: growth, reserves, builders, Underrealm share, ventures (E33); housing target and meal thresholds kept at v3 values so the game stays a challenge |
| 2026-11-26 | S6+S7 | Observation v2, scale and curriculum merged into one step and one fresh training cycle |
| 2026-11-26 | S4 | Closed without meeting the pass: the v2 stack is kept, trained policies stay at the council level at 20,000 ticks; entropy schedule identified as the first fix (E35) |
| 2026-11-26 | E36 | Entropy schedule left unchanged: within a run it cannot move the exploration noise; S4 fix replaced by temporally correlated exploration |
| 2026-11-26 | T | Training foundation step inserted before S5: one recipe, one command, policy-owned cadence, no tick ceiling (stable termination off, bank to 40,000 ticks) |
| 2026-11-26 | T0-T1 | Cleanup done; `ai.training.recipe` + `scripts/train_recipe.js`; the old trainer is timing-dependent (E37) |
| 2026-11-26 | T2 | Lean deterministic v2 trainer adopted for recipe runs (E38); episode tick limits count from the episode start; adaptive scenario sampler dropped |
| 2026-11-26 | E39 | Bit-identical simulation optimizations (path-field memo, housing/couple indexes, Underrealm scoring); `sim_fingerprint.js` gates performance changes |
| 2026-11-26 | E40 | Paired branches dropped (no common randomness with one RNG stream); lever exploration at trainer scale carries no measurable signal per episode |
| 2026-11-26 | E41 | Persistent wide lever exploration (`leverNoiseHold`, `leverLogStdInit`) is the lever-learning approach to replicate; not yet the recipe default (1 replicate) |
| 2026-11-26 | T | `experiments/replicates.js` runs replicated recipe runs and their council comparison in one resumable command; `ai:bootstrap` pins torch 2.10.0 and numpy 2.4.3 |
| 2026-11-26 | T3 (E43) | `scripts/scorecard.js` (`npm run ai:scorecard`, `ai:promote`) is the single evaluator and gate for v2 policies, settings in `ai.evaluation`, council cached per game version; same gate rules as before (8k `rpp` LCB, 20k guard), now in ticks at each policy's cadence |
| 2026-11-26 | T4 (E44) | Old training stack deleted (v1 heads, legacy layout, wrapper profiles, continuous training, regression harness, CI workflow, `promote_best.py`, `eval_paired.py`, `exp_run.js`); `ai.training` 772 -> 185 values guarded by a contract; scenario catalog top-level; stable termination removed; games, training weights and scorecards bit-identical |
| 2026-11-26 | E42 | Persistent lever exploration (`leverNoiseHold` 280, `leverLogStdInit` 0) not adopted as the recipe default: pooled 8k +79 (z 4.1) but 20k -28 (z -1.1) with extinctions 23% vs 12.5% and avoidable deaths +17; the recipe default stays noise hold 1 |
| 2026-11-26 | T5 (E45) | Gate: 8k `rpp` primary unchanged; 20k guards extended from `rpp` to population, extinctions and avoidable deaths (one SE each, section 6 rule); every E42 replicate is refused |
| 2026-11-27 | T5 (E46, E47) | Reward gains a drawdown term (1 per 100 dwarves below the cycle peak, per decision) and extinction -2,000 (was -20); observation gains `populationToPeak`; with persistent lever exploration 2 of 3 fresh replicates pass the gate at 8k and 20k (pooled 20k +43, z 1.6) |
| 2026-11-27 | T5 (E48) | PPO ratio computed from stored pre-tanh samples (was the inverted, clamped squashed action): removes a spurious KL of up to 0.29 on saturated levers; training weights change, outcomes measured in E48 |
| 2026-11-27 | T5 | First v2 policy promoted: E48 r3 (passes the gate vs the council; chosen over the slightly stronger E47 r3 because the current trainer reproduces it); `npm run ai:play` runs again |
| 2026-11-27 | T5 (E47, E48) | Persistent lever exploration (`leverNoiseHold` 280, `leverLogStdInit` 0) becomes the recipe default: with the drawdown reward 6 of 6 replicates beat the council at 8k, 5 of 6 at 20k on population and avoidable deaths, 3 of 6 pass the gate (reverses the E42 decision, which was taken under the old reward) |
| 2026-11-27 | T | Training foundation closed: one recipe, one evaluator and gate, first v2 policy promoted, scenario validation 25/25 and benchmark baseline refreshed |
| 2026-11-27 | S5 (E49) | Full-recipe chained runs not adopted (0 of 3 pass vs E48 r3); `experiments/replicates.js` gains `--from`, `--against` and per-replicate gate verdicts |
| 2026-11-27 | E50 | Lifespan jitter rejected again on the current game; job-weight heads and the hard birth block identified as the next action-space and game changes to measure; no training until the 20k measurement is fixed |
| 2026-11-27 | E51 | 20k guards on second-half mean population; staged evaluation; replicate early stop at 8k `rpp` z <= -1; bank key without evaluation and recipe; E48 r3 still passes vs the council |
| 2026-11-27 | E52 | Hard birth block removed (`population.reproduction.minStockpileRatio` 0): 20k extinctions 8 -> 3 of 64 games, every player gains at 8k, +14-26 avoidable deaths per 20k game; graded gate rejected; E48 r3 stays the incumbent and is re-scored in the new game by the next gate |
| 2026-11-27 | E53 | Levers-only action space and the 960-episode checkpoint not adopted (8k level, 20k worse); `observedResources` and recipe `checkpoints` kept as options; E48 r3 stays the incumbent |
| 2026-11-27 | E54 | Long training episodes (8,000 ticks) not adopted: 0 of 3 pass, replicates split between a cautious and a boom player, 14 of 96 20k extinctions vs 2 of 32 for E48 r3; E48 r3 stays the incumbent |
| 2026-11-27 | A2 | Candidate registry (`models/registry.jsonl`) and `npm run ai:status` adopted; past replicate verdicts backfilled |
| 2026-11-27 | A3 | `npm run ai:train` loop (alternating fresh and gentle continuation cycles, staged gate, automatic promotion with archive, `ai:rollback`, time budget and patience stop) adopted; validated by a micro smoke, the unattended night is its real test |
| 2026-11-28 | E55 | First unattended `ai:train` night (16 cycles, 8.1 h of training and judging): the loop is adopted as the way to train; c08 (continuation of c06, itself a continuation of E48 r3) is the champion; continuations promoted 2 of 8, fresh runs 0 of 8 |
| 2026-11-28 | E56, A4 | The fixed gate set is selected on (c08's +0.033 over E48 r3 holds at +0.004 on new games): every pass is now confirmed on 48 fresh candidate-specific games per horizon (8k gain at LCB z 1, 20k guards once on the fixed and fresh games together) before promotion; c08 stays the champion (not worse on new games, 20k leaning better) |
| 2026-11-28 | A3 fix | Promotion lines of the registry named the new champion as the comparator (the line was written after `models/policy_best.json` was replaced), so the patience bar after a promotion was the champion's own lower bound (c08: +0.0006) instead of the best challenger's; `ai:train` and `ai:promote` now record the comparator's hash read before promoting, and the c06 and c08 lines were corrected in place (comparator and key; verdicts unchanged) |
| 2026-11-28 | E57, E58, A5 | Heterogeneous challenge set adopted: per-scenario and per-tier breakdowns (tiers from the council's 8k reward), a 20k horizon mixing the standard game with the hard tier, fixed games re-seeded from the champion, and `focus` cycles (training weights shifted toward the champion's weakest scenarios, strength 1) added to the loop; registry rows before it are not comparable (new evaluation digest) |
| 2026-11-28 | A5 fixes | Review fixes before the first focus cycle: focus runs draw snapshot starts per scenario from a scenario bank, focus weakness measured at 20k, patience compares one protocol only, both short tests before any 20k game, reward screen on the guard horizon; finding: snapshot starts of every run so far were scenario-free |
| 2026-11-28 | A6 | Long-game promotion path adopted (clear 20k gain, not worse at 8k, confirmed on fresh games, guards over all games); the loop runs one fresh cycle in five; scorecards record their cost |
| 2026-11-28 | E60 | First A6 run: no promotion in six cycles (c08 unbeaten by 21 challengers); the long path and fresh confirmation behave as designed (cheap 8k stops, a narrow fixed 20k pass refused on fresh games); same-kind runs vary more than the gate's SE, so fresh/continue/focus are ranked only over several sessions |
| 2026-11-28 | E61 | D4 reward knobs not trained: heavier extinction, drawdown and reserve weights rank players against the second-half population goal, and a longer gamma changes nothing measurable; the reward stays (drawdown 1, extinction 2000, gamma 0.999). Extinctions are famines at the population peak for every player; the boom (growth lever pinned high) and the game's carrying capacity are the next D4 measurements |
| 2026-11-28 | E62 | Growth-lever ceiling not lowered: 0.45 and 0.35 leave the long-game outcome level overall (hard worlds lean better, the standard world worse); D4's cheap knobs (reward weights, gamma, growth cap) are exhausted, and the overshoot-and-famine cycle every player shares (council included) points at the game's carrying capacity (D6) |
| 2026-11-29 | E63 | D6: no birth-rule change adopted. The long-game cycle is births following stocks (overshoot, famine, aging-out of the boom cohort); `resourcePerCapita` 3 is the one candidate that helps the council (fewer starvations and extinctions at equal population, not significant at 32 games) but costs the current champion 35 dwarves, so it can only be judged with a policy retrained under it |
| 2026-11-29 | G | Added to the plan: age stages (longer childhood, cheaper children, apprentices) in G1; experience as less fatigue with a cap, apprenticeship and elder mentors in G2; the matching signals in G3. Direction adopted: births follow production (stock factor and growth cap leave the birth chance), one reset with fresh training followed by a game freeze, the growth lever stays as a family policy; castes are evaluated as step G2; plan G0-G5 |
| 2026-11-29 | E64 | G0 built (ledger, Colony Report rows, probe samples, fingerprint `--ignore`); its pass criterion fails (no >= 1,000-tick lead), so G1 is not coded yet: the analysis first moves to real consumption, the house-storage ping-pong and a wider game set; c08 kept as a fixed reference in `models/reference/c08_old_game/` |
| 2026-11-29 | G1a | Direction added: a self-sufficient colony where farming (no count cap, fields on plains by rivers and lakes, fertility and fallow), herding (permanent farms, summer mountain pastures) and hunting (permanent lodges on persistent herd routes, herds that regrow) are the primary food sources and merchants and camps a complement; designed after the G0b capacity measurement. Decided: food and water rare and costly in trade (not removed), fertility and fallow from the start, hunting risk reduced by experience |
| 2026-11-29 | G1 | Game v2 designed as one release (V0-V13: per-subsystem random streams, eating without waste, storage fix, map layers; farming with fertility and canals, herding with mountain pastures, hunting lodges on herd routes, preservation, climate years, health, age stages and families, castes with experience, techniques, outposts, ecology, rare and costly food trade, a living map without legacy echoes, default radii or oversized landmarks), action and observation v3, council v2, acceptance criteria G1-M fixed before any number; design approved by the user the same day, implementation starts after the G0b measurements |
| 2026-11-29 | E65 | G0b done: ledger need uses effective relief; the house-storage pre-store switch is added (default unchanged) and its removal goes into v2 V0c; v2 calibration anchors fixed from the measured food capacity per world |
| 2026-11-29 | E66 | V0 foundations built behind switches (streams, fractional portions, storage fix, map layers, year helper); streams kept for v2 although their pairing gain is modest (paired SE -8%); V8 births read potential capacity, not realised production |
| 2026-11-29 | E68 | v2 calibration 1 not accepted by G1-M: hard worlds collapse (birth stop) and poor lever play beats the council; calibration 2 before the release |
| 2026-11-29 | E69 | v2 work plan replaces the old job logic under castes (one hunger signal, houses first, shifts, surplus-gated builds); mixed-set extinctions 7 -> 0 |
| 2026-11-29 | E70 | Old logic aligned with v2, births capped by real supply, finite deep veins, rivers fixed and lakes kept, wells only far from water; G1-M not accepted (famine in hard worlds, council no better than random levers) |
| 2026-11-29 | E71 | Honest drink supply, births on the slow real supply and the future need with an absolute over-capacity limit, irrigation against droughts, council v2.1; G1-M revised with the user for learnability (the council is a fixed baseline, not a target): 8 of 9 pass |
| 2026-11-29 | G6 | Branch learning added to the plan (decided with the user): branches of the same instant judged within their group, measured first (G6-M after the v2 bank), trained only if the measurement passes and after a plain v2 baseline (G6-T) |
| 2026-11-29 | G1/G4 | Game v2 released (decided with the user after E71): `scripts/release_v2.js` wrote the 67 profile values into `config.json` (66 changed, the rest of the file untouched); the old game stays playable through `scripts/old_game_profile.js` (verified identical to the pre-release config) for the c08 reference, the G1-M base rows and the old-engine contracts (epic conflicts, landmarks, legacy effects, governors, the gate-confirmation smoke test; legend and Colony Report contracts updated to v2); README for v3.0.0; river stretches that widen (any 2x2 block of water) are drawn as open water instead of a lattice of junctions (`display.terrain.wideRiverAsWater`, render only). G4 reset: champion c08 archived (`models/history/..._g4_reset`) and removed from `models/policy_best.*`; c08 stays the fixed reference in `models/reference/c08_old_game/` |
| 2026-11-29 | E72 | Outcome reward kept for v2 (tau 1.00, pair agreement 0.818; heavier reserves would mislead) |
| 2026-11-29 | E73 | Every life counts (decided with the user): avoidable-death weight 2 -> 10, reward-screen goal `lives` for reward changes; first v2 replicates (deaths 2) discarded |
| 2026-11-30 | E74 | Deaths 10 alone does not stop edge living (`lives_r1` avoidable +79 at 20k, family 0.88); the training horizon is lengthened: gamma 0.9995, 8,000-tick episodes, two replicates `horizon` overnight |
| 2026-11-30 | E75 | Long horizon (gamma 0.9995, 8,000-tick episodes) ends edge living (family 0.70 / 0.55, avoidable deaths at the council's level); both replicates fail the `rpp` gate; the recipe default is not changed yet |
| 2026-11-30 | E76 | `horizon_r1` continued (two replicates): `hcont_r2` level with or ahead of the council at 20k within noise, slow start remains; no promotion |
| 2026-11-30 | E77 | Slow start traced: a deliberate early birth restraint (family lever near its minimum from year four), no housing, food or water limit |
| 2026-11-30 | E78 | Early restraint accepted (decided with the user); gate on the 20k game with 8k life guards, council floor and baseline path; long horizon as the recipe default; `g4_v2/hcont_r2` promoted as the first v2 champion (baseline path) |
| 2026-11-30 | E79 | Map clarity: clear-winter preset, distinct building colours, `†` watchtower, clarity contract in `npm test` |
| 2026-11-30 | E80 | Relief worlds adopted (generator, marsh/steppe/rock mechanics, relief drawing, CP437 table, variety contract); valley generator kept for the old game; the champion must be retrained on the new maps |
| 2026-11-30 | E81 | Relief night stopped after cycles 1-2 (both fail the council floor in opposite directions); review criticalities fixed first on `fix/review-criticalities` |
| 2026-11-30 | E82 | Review fixes: training observes the stock shortages of play, one avoidable-death definition (hunt and disease count at the gate), the health lever only plans latrines, wells and latrines are built under the levy, episode seeds decide snapshot futures, the bank key follows the code |
| 2026-11-30 | E83 | Method fixes: score grid in cache key and official digest, hashed episode seeds, gate bank (gate scenarios, full difficulty, endgame on, standard map size, checked `--bank`), cycle-safe episode limits and deaths term, single metrics pass, reward screen on the gate horizon; `nkl` diagnostic; lever-noise hold unchanged pending a replicated hold-28 test |
| 2026-11-30 | E84 | Two cycles after the review fixes: the continue candidate beats the champion but fails the council floor; the focus candidate passes the gate, the fresh-game confirmation (fewer deaths, more reward, mostly in the hard tier) and the 8k guards and is promoted as `fixed_train/c02_focus` |
| 2026-12-01 | A7 | `ai:train` sized by hours (cycle plan from estimates, cached banks known in advance) with a quiet console: health lines and green/orange verdicts, full output in `train.log`; report only, no training or gate change |
| 2026-12-01 | E85/A8 | Hardware auto-sensing: worker counts from the chip (`"workers": "auto"`, `recipe.autoWorkers`), speed only, results bit-identical; `TRAINING.md` added as the fourth Markdown file (asked by the user) |
| 2026-12-01 | E86 | Two-hour `ai:train`: the continue candidate beats the champion (`rpp` +0.047, fewer deaths and extinctions) but fails the council floor on `rpp` and avoidable deaths; champion `fixed_train/c02_focus` stays |
| 2026-12-01 | L | Step L added (decided with the user): fewer avoidable deaths through learning, measured first (L1 rules and set B seed base 2600001 fixed before any number), engine, reward and observation unchanged |
| 2026-12-01 | E87 | L1 done: starvation (thirst) and disease drive the gap, a rate gap in years 13-25 of the standard worlds; before L2, a short read of where thirst deaths happen (water in store or not, distance to water); then the L2 branch test on winter/reserves and health/family with criteria fixed first |
| 2026-12-01 | E88 | L2 done: `family` in years 13-20 passes (fewer avoidable deaths, lower rate, more `rpp`) and goes to L3; `health` passes its mechanism but not its effect and is dropped; thirst crises are a source limit with no direct lever, shown to the user, engine unchanged |
| 2026-12-01 | L3 | L3 designed before any number: trainer-side `snapshotWindow` knob (snapshot starts at state ticks 8,000-14,000 with share 0.6), A/B against the continue settings on three paired replicates, set D (seed base 2800001) and an 8k check, criteria in step L |
| 2026-12-01 | L3 | `snapshotWindow` implemented and off (`null` in both phases, draws unchanged by contract); the L3 run waits for the user's go |
| 2026-12-01 | L3 | Two reported readings added before any number: set D's standard and hard games apart, and same-state `family` decisions on the bank's 8,000-14,000 snapshots split at land capacity 1; the verdict rules are unchanged |
| 2026-12-01 | E89 | Node.js 26 pinned (`engines.node`, `.nvmrc`, entry-point check, Node major in every cache key and registry entry); E86's games replay identically on Node 26, champion unchanged |
| 2026-12-01 | E90 | Death diagnosis of the E86 candidate (complements E87-E88): late-game growth levers in standard worlds; the council's values on family, providers, expansion and health bring it level with the council in reward (counterfactual only); next step L3 unchanged |
| 2026-12-01 | E91 | Exploratory L3-like continue cycle (window 8,000-14,000, share 0.6): not better than E86, council floor fails, not promoted; the L3 A/B still decides |
| 2026-12-02 | E92 | L3 fails (mechanism, primary, 20k extinctions and 8k avoidable guards): `snapshotWindow` stays off, no gate run; the late-family gap is not a coverage gap |
| 2026-12-02 | M | Step M designed before any number: the user prices one avoidable death at two dwarves of second-half population (`lives2`); M1 screens deaths weights 10-40 offline on 13 recorded players with fixed criteria; training (M2) and adoption (M3) only after M1 passes |
| 2026-12-02 | E93 | M1 fails on its fixed sign criterion (council vs champion a tie under both `lives2` and the reward, the reward's lean from first-half population); deaths 15-30 pass the agreement criteria; the reward stays, M2 waits for the user's decision |
| 2026-12-02 | E94 | M1 passes with deaths 15 (M1b: the decisive council-champion pair keeps its `lives2` sign, agree20 0.927 to 0.979 on E86's set); the reward stays at deaths 10 until M2 shows that training under deaths 15 lowers avoidable deaths |
| 2026-12-02 | E95 | M2 quick look stops: training under deaths 15 leaves the avoidable death rate unchanged (z -0.43) and worsens 8k avoidable deaths (z +2.08), lowering families instead; the reward stays at deaths 10 and the full M2 is not run without the user's decision |
| 2026-12-02 | E96 | N1 done: only late births (`family` u 0 from year 13) lower the death rate (-22%, `lives2` +111, `rpp` +0.024); care and defence levers do not; next step on the policy side, chosen with the user; wells at their cap and the overstated water potential are noted for game work |
| 2026-12-02 | P0 | Plan P resumed with the user: P0 designed before any number (solidity probe; thresholds: at most 3.0 avoidable deaths per 100 dwarf-years, no extinction or 20% drop, year-to-year variation at most 10%, worst-season food and water at least 1.0 x need, food stores at least 6 months, able adults 0.9-1.2 x the labor asked, at most 0.8 dependants per adult; advance measured only; population reported only), the long run until the first cycle end or 120,000 ticks on 12 council games |
| 2026-12-02 | P1 | Beer enters P1's design with the user ("a dwarven colony without beer was never heard of"): P1 now has four parts behind their own flags, measured one at a time on set D: fair order (P1a, the P0 thirst finding), honest water capacity (P1b), beer as the colony's drink reserve counted in months, brewed as core work under the E71 water guard and drunk only when water is out below the reserve (P1c, values fixed with the user before its A/B), workforce-gap and beer/water signals for P5's observation (P1d) |
| 2026-12-02 | P0 | P0 measured (E99): no player builds a solid colony on the fixed rules; stability is the weak axis (thirst, disease, raids), food is plentiful, the workforce roughly balanced; advance stalls at the first Underrealm champion gate and no game ends a cycle in 150 years. The season-level food rule is read beside its yearly form (harvest timing) |
| 2026-12-02 | P1a | Fair order adopted with the user (E100): `consumption.fairOrder` on by default, avoidable deaths -26% (z -2.85), thirst deaths -67%, extinctions 2 -> 1 |
| 2026-12-02 | P1c | Beer as the drink reserve not adopted (E105): thirst deaths +8 per game (z +0.68), extinctions 1 -> 6; the flag stays off. The thirst traces show the tie of fair order at the capped need; the triage refinement of P1a is designed before its A/B, with P1c's rules |
| 2026-12-02 | P1a | Triage refinement not adopted (E106): thirst deaths -1.7 per game (z -0.33), guards pass; the flag stays off. After P1a-P1c the remaining thirst deaths sit in the hard games' long water deficits: growth against the water the land gives is the next lever, chosen with the user |
| 2026-12-02 | P1e | Well regen without the floor and x1.4 not adopted (E107); the trace of a remaining collapse finds gatherers crowding a few nearly empty wells while full wells stand unused. The user stops further A/Bs: the simulation code is reviewed for structural bugs first, then the fixes are measured on a solid base |
| 2026-12-02 | Q1 | The structural-bug batch adopted (E108): avoidable deaths -85% and every set-D game stable. Booking rot as lost supply was withdrawn after measurement (it stopped births). Next: the idle workforce, then the endgame (rooms, artifacts, ending an Age) on this base |
| 2026-12-02 | Q2 | The advance path unblocked (E109): two gating defects fixed and rare-mineral mine shifts added; an Age ends in 23 of 48 long games. Held, not adopted yet: deep-raid deaths fail the guard; crew placement is next |
| 2026-12-03 | Q3 | One Age in about 25 years on a safe base adopted (E110): crews at the frontier, home spread capped, no elders on expeditions, advance-first upgrades, mine rare drops x3, reshaped ruins yields, hospitals (the user's idea) and a deep guard share of 0.1. Point changes chosen from snapshot A/B, the batch validated on full set-D games at 20,000 and 40,000 ticks |
| 2026-12-03 | W, X | W held (E111): the well cap and the new-Age founders' defect go to the X2 inventory, the work weights to X3, helping and drafting to X4. Plan X agreed with the user: a game specification first, then the inventory of rules, automatic calibration of the sizing on snapshots, and the hand-written decisions turned into policy levers before a fresh training, instead of one-knob micro-fixes |
| 2026-12-03 | X2 | D-a and D-d adopted (E112). The user set two rules for the map: no surface tile ever blocks a walker, terrain only changes the walking speed, and walkers prefer easy ground whenever it is quicker. Underground walls stay as they are. The patch that walked round blocking rock faces was dropped for these rules |
| 2026-12-03 | X2 | The well cap lifted with the user (E113): `waterWorks.maxWells` null, wells stop at the capacity rule or when no site is left |
| 2026-12-03 | X2 | The outpost cap and the build queue lifted (E114). Parallel upgrades rejected and moved to the X4 decisions; one lodge per route kept as not binding; tool levels, ordered rooms, recycled logging camps and one queued site per type kept with their reasons |
| 2026-12-03 | X2 | D-c fixed (E115): expedition checks count the guards and working guards may be drafted. `CORE_KEYS` rebuilt as the 28 sizing keys of the v2 game; X2 closed |
| 2026-12-03 | X3 | Specification judge and baseline; readiness thresholds never above the reachable score, adopted (E116). The 8-hour calibration search is written (`experiments/calibrate.js`) and postponed |
| 2026-12-03 | X3 | Pilot (E117): the search narrows to four safe keys (water gathering ticks, harvest per field, hunger decay, birth chance); idle is too far for sizing and moves to the work-plan rules; rare drops need whole games |
| 2026-12-03 | X3 | Idle study (E118): idle is slack in a safe colony, not sizing. `workPlan.advanceFirst` (armory gear and rare minerals before parallel upgrades) added off; candidate for a whole-game check |
| 2026-12-03 | X3 | Parallel upgrades not adopted (E119): idle -0.08 but the avoidable rate rises beyond one SE; both switches stay off |
| 2026-12-03 | I | Work for idle hands designed with the user: guard escorts below ground (I1, then I1b), guard drills (I2), winter fuel (I3) and the guard quota (I4, X4); rules fixed before any number |
| 2026-12-03 | I | I1 escorts held (E120): delver guards already reach the mitigation cap where raids kill; the guard caste is too small for escorts beside ruins parties |
| 2026-12-03 | I | Lever screen (E121): reserves high and delvers high are the safe idle candidates for whole games; providers low and winter low unsafe in the hard tier; the castes are not the bottleneck |
| 2026-12-03 | I | New trades proposed (I6): rune carvers (wards are full and every raid spends 2 charges: the spending rule, not charges, is the limit), menders (population-scaled upkeep) and caravaneers (cargo to be chosen by the user); rules fixed before any number |
| 2026-12-03 | I | Menders held before coding: the whole built colony is about 28,500 dwarf-ticks of work against about 200,000 idle a year, so upkeep at the scale of the build times moves idle by only 0.01-0.02; the gap needs yearly consumption per dwarf or lower output per worker |
| 2026-12-02 | E97 | Map water motion (Options `Map animations`, colour only, clarity contract at the extremes); lowland relief shading rejected by the clarity contract |
| 2026-12-02 | E98 | Weather on the map as particles (Options `Weather on the map`, on by default); weather tints rejected by the clarity contract |
| 2026-12-02 | E101 | Day and night with lantern light (Options `Day and night`, on by default; about 30 s of day and 10 s of night at 1x, 8 s dusk and dawn; daylight at 25x and above); weather particles thinned to about half |
| 2026-12-02 | E102 | Catppuccin Macchiato colour theme by default (Options `Color theme`, Forge classic kept); dusk starts from the theme's own background, night in shades of the same palette |
| next | Long-game training | `ai:train` nights against the champion at the long horizon; a 40k endgame horizon as a confirmation once candidates pass the 20k gate; G6-M on the champion's bank |

### Scorecard v1 (S0, session `experiments/runs/2026-11-24_s0`, commit a5e3998, git-ignored)

Eval plan, 24 games x 8,000 ticks (`challenge_probe.js`, paired with default):

| Player | Pop (SD) | vs default (z) | Wins | Ext. | Avoidable | Starvation | Drawdown | rpp | Depth >= 1 | Landmark stages | Idle | Food autonomy |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| default | 57.0 (35) | - | - | 0 | 8.2 | 1.9 | 0.46 | 0.478 | 10/24 | 11.2 | 4% | 31 ticks |
| gov:0 | 96.0 (40) | +39.0 (5.44) | 23/24 | 0 | 11.0 | 1.5 | 0.23 | 0.566 | 15/24 | 13.8 | 10% | 154 |
| random | 66.4 (36) | +9.4 (1.52) | 15/24 | 0 | 7.3 | 0.0 | 0.36 | 0.488 | 11/24 | 10.9 | 6% | 60 |
| neglect | 22.2 (38) | -34.8 (-4.40) | 4/24 | 11 | 28.2 | 23.9 | 0.71 | 0.259 | 6/24 | 5.4 | 4% | 55 |

Standard game, 4 seeds: at 8,000 ticks default 111, gov:0 189 (4/4 wins), neglect 58 (1 extinction);
at 20,000 ticks default 84 (0 extinctions), gov:0 69 (1 extinction, 39 avoidable deaths), neglect
30 (3 extinctions). Turning every governor off wins short games but loses long ones: no fixed
posture is best, which is the room the steward (S2) and the trained policy must fill.
`eval_paired.py --policy default` on the same 24 games matches the probe (pop 57.0, rpp 0.478).

Current recipe (`m4-pro`, gamma 0.998), 3 fresh replicates, each on the same 24 games
(`eval_paired.py --outcomes`, paired with default and with gov:0 from the probe):

| Replicate | Pop | vs default (z) | Wins vs default | vs gov:0 (z) | Wins vs gov:0 | rpp | Avoidable | Starvation |
|---|---|---|---|---|---|---|---|---|
| 1 | 73.8 | +16.8 (2.52) | 16/24 | -22.2 (-3.80) | 5/24 | 0.509 | 9.9 | 0.5 |
| 2 | 84.0 | +27.0 (3.94) | 19/24 | -12.0 (-1.88) | 9/24 | 0.529 | 12.6 | 0.0 |
| 3 | 65.9 | +8.9 (1.27) | 14/24 | -30.1 (-4.84) | 5/24 | 0.496 | 10.3 | 0.0 |
| mean (SD) | 74.6 (9.1) | +17.6 | - | -21.4 | - | 0.512 (0.017) | 10.9 | 0.2 |

No extinctions in any replicate. Training each took ~5.6 minutes; foundation critic explained
variance 0.94-0.96, finetune 0.95-0.99.

Per scenario (mean pop over 2 games; trained = mean of the 3 replicates): the trained policy beats
default clearly in `full_sim` (113 vs 80), `food_scarce` (114 vs 63), `ruins_focus` (99 vs 72) and
`social_tension_pressure` (58 vs 25), roughly ties in `baseline` (90 vs 98), `underrealm_push` and
`governance_pressure`, and loses in `compound_crisis` (23 vs 34). gov:0 beats the trained mean in 11
of 12 scenarios (all but `baseline`).

What S0 teaches:
- Training outcome varies a lot with the seed: the same recipe and budget give 66-84 dwarves. One
  run proves little; the protocol's 3-replicate rule is necessary, and the mean of 3 still carries
  an SE of ~5 dwarves. Reducing this variance (more episodes, better action design) is itself a goal.
- The recipe reliably beats the no-AI game (+31% pooled) but reliably loses to the fixed gov:0 rule
  (-21 dwarves on average): the trained policy has not learned the governor switches (D1).
- The weakest scenario is `compound_crisis`, where the trained policy is worse than default.

