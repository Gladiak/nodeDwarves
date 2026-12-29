# Training the NodeDwarves AI

How the colony AI learns, how to run training on your own Mac, how to read what the console says, and the
routine that gets the most out of the hours you have. Numbers, measurements and the decision history
live in [DEVELOPMENT.md](DEVELOPMENT.md) (the history in the archived `STRATEGY.md`, commit 350f27d, and `EVIDENCE.md`, commit e7c6c35); the game itself is described in [README.md](README.md).

Contents:

1. [In one minute](#1-in-one-minute)
2. [First setup](#2-first-setup)
3. [The routine](#3-the-routine)
4. [Reading the console](#4-reading-the-console)
5. [Hardware auto-sensing (Apple M4 and M4 Pro)](#5-hardware-auto-sensing-apple-m4-and-m4-pro)
6. [The theory behind it](#6-the-theory-behind-it)
7. [Best practices](#7-best-practices)
8. [Command reference](#8-command-reference)
9. [Troubleshooting](#9-troubleshooting)

## 1. In one minute

```bash
npm run ai:train:plan -- --hours 3     # what fits in 3 hours (nothing is trained)
npm run ai:train -- --hours 3          # train for 3 hours, unattended
npm run ai:status                      # what happened, in plain words
npm run ai:play                        # watch the current champion play
```

The AI is a small neural network (the *policy*) that runs the colony council: every 10 ticks it reads
100 numbers about the colony and sets 13 dials (how much work goes to food, water, wood, building, ... and
strategic levers such as family policy or food reserves). Training plays thousands of games, rewards
the network for large, living, well-fed colonies with few avoidable deaths, and nudges it towards the
choices that worked.

`npm run ai:train` repeats one *cycle* for as long as your hours allow:

```text
  champion ──► train a candidate ──► judge it against the champion ──► promoted? ──► new champion
     ▲              (~45 min)            (fixed + fresh games, ~25 min)      │
     └───────────────────────────────── no: the champion stays ◄────────────┘
```

A candidate replaces the champion only when it is clearly better over long games, does not lose more
dwarves or colonies, and stays at least as good as the hand-written council.

The loop builds on its best candidate (E250). Besides the champion it keeps a *leader*: at first the
champion itself, then the best candidate of the line. Every candidate is still judged against the champion,
and also scored on the fixed games plus 24 fresh games of its own (seeded from its file, so new games every
time and the same games on a rerun): when it ends the Age sooner at 1 SE with no fewer dwarves, no more
extinctions and no more Ages left unended, and by more than the leader did, it becomes the leader. The next
`continue` and `focus` cycles start from the leader's weights and optimizer, so small gains add up instead of
starting again from the champion each time. A promoted candidate is the new champion and leads the line from
there. The leader is kept in the session's `loop.json`; `--leader <policy>` starts a new session's line from
the policy of an earlier run (scored first, from the cache when its games were played). Everything is recorded in
`models/registry.jsonl`; a promotion can always be undone with `npm run ai:rollback`.

## 2. First setup

Once per machine:

```bash
nvm use                     # Node.js 26, the pinned major (.nvmrc, package.json engines)
npm install                 # Node dependencies (puppeteer, for the map export)
npm run ai:bootstrap        # Python venv with the pinned torch and numpy versions
npm run ai:preflight        # is the training chain correct? (~2-5 min)
```

The pinned versions matter: training is bit-for-bit reproducible only with the same torch build and the
same Node.js major. Node 22 and Node 26 compute `Math.pow` differently in the last digit (E89), so a
game played on one can drift from the same game on the other. The training and evaluation commands
refuse to run on another major than the pinned one, the Python trainer starts its game servers with the
same Node binary, and every cache key (snapshot banks, scorecards, benchmark baseline) includes the major:
switching Node rebuilds the caches instead of mixing games.
`ai:preflight` checks the config, the champion file, the registry, the trainer tests (the network gives
the same answers in Python and in the game) and runs two identical micro trainings that must produce
identical weights. Run it again after pulling changes or upgrading macOS/Python.

## 3. The routine

### The everyday loop

| When | Command | What you look at |
|---|---|---|
| Before you leave the Mac | `npm run ai:train:plan -- --hours 8` | How many cycles fit, which ones build snapshots first |
| Then | `npm run ai:train -- --hours 8` | The first health line appears within ~10 minutes |
| While it runs (optional) | glance at the console | `health OK` lines; orange `WATCH` deserves a look |
| When you are back | `npm run ai:status` | The verdict of every cycle and the champion |
| If a champion was promoted | `npm run ai:play` | Watch it play a game or two |
| If you dislike the new champion | `npm run ai:rollback` | The previous champion comes back |
| Once a week | `npm run debug:clean` | Old run folders and debug files go away |

### Choosing the number of hours

A cycle takes roughly (on an M4 Pro; short cycles since E220, estimated from the night of 2026-12-10, where a
training episode took 11 s and a focus episode, mostly in the hard scenarios, 22 s):

| Cycle | Typical time | Extra the first time after a promotion or a config change |
|---|---|---|
| `continue` | about 1 h (240 episodes, the gate on 16 games) | + 25 min to build its start snapshots |
| `focus` | about 1 h (96 episodes, the weak-scenario scan on 16 games) | + 25 min to build its start snapshots |
| `fresh` | about 6 h (1,920 episodes) | none (it starts from the council's snapshots) |

So 1.5 hours give one cycle, a night of 8 hours gives five or six; a `fresh` cycle only starts in a long budget.
Any change to `config.json` (the reward, the game) also rebuilds the start snapshots and replays the council's
and the champion's gate games once, so the first cycle after it takes about 1 h 30 min. The budget is a deadline:
at its end a running cycle is **paused** and the next call resumes it where it stopped (see Resuming), so give
exactly the hours you have; with less than 15 minutes no cycle starts.

The cycles follow the order `continue, focus, continue, focus, fresh` within one session folder
(`experiments/runs/<date>_train`); a new day starts a new session and begins again with `continue`.

### An optimal week

1. **Evening:** `npm run ai:train:plan -- --hours 8`, then `npm run ai:train -- --hours 8`.
2. **Morning:** `npm run ai:status`. Promoted? Play the champion. Not promoted? Read the reasons
   (section 4): if they repeat the same story for several nights, the problem is the recipe or the game,
   not luck, and more training of the same kind will not fix it.
3. **Daytime short slots (2-3 h):** `npm run ai:train -- --hours 3` for one more cycle.
4. **After four nights without progress** the loop stops by itself (`patience`). This is the moment for
   a change (reward, recipe, observation), measured as `DEVELOPMENT.md` describes, not for more of the same.
5. **Weekly:** `npm run debug:clean`; `npm run ai:preflight` (full) after any code or dependency change.

### Resuming

Stopped with Ctrl-C, a reboot or a closed lid? The finished cycles are kept. Resume the same session:

```bash
npm run ai:train -- --session experiments/runs/2026-12-01_train --hours 4
```

An interrupted cycle is **resumed where it stopped** (E220): the start-snapshot games already played, the
training phases already finished, the trainer's last update (saved after every update, a few episodes) and
every evaluation game already played are kept. A resumed training phase ends with exactly the weights it would
have had without the interruption. Finished cycles and verdicts are never redone. A cycle is resumed only with
the settings it started with (`config.json`, the recipe and the champion); after a change it starts over, and
the log says `restarting it` instead of `resuming it`.

### On another machine

`experiments/runs/` is git-ignored. To go on with a session elsewhere, a few of its files are added to git with
`git add -f`:
- the session's `loop.json` (cycles, verdicts, patience and the line's leader, under `leader.file`);
- its `train.log`;
- the leader's policy and trainer state (`c<nn>_<kind>/p.json` and `p.state.pt`).

The champion is already in `models/`. On the other machine, install Node 26 (`.nvmrc`), run `npm install` and
`npm run ai:bootstrap` (the pinned torch and numpy versions), then the same resume command. The first cycle
rebuilds the snapshot banks and the scorecard cache (`.cache/`), about half an hour more. A finished session carries
over whole. An interrupted cycle resumes only where it ran, because its run folder holds the trainer's last update.
After a training, commit `loop.json`, `train.log`, `debug/ai_train_latest.json`, `models/registry.jsonl` and, when
the leader changed, the new leader's two files.

## 4. Reading the console

The console shows only what you need: the plan, one health line per stage and every 15 minutes, and one
verdict per cycle. Everything else (child scripts, scorecards, trainer details) is in
`<session>/train.log`; add `--verbose` to see it in the console too. Colours appear only in a terminal
(`NO_COLOR=1` turns them off).

### The start

```text
Training for 8 h (until about 06:40), champion fixed_train/c02_focus
Plan (estimates; at the end of the time a running cycle is paused and resumed at the next call):
  cycle 1 continue ~1 h 36 min: continues the champion, builds its start snapshots first
  cycle 2 focus ~2 h: continues the champion, more games in its weak scenarios, builds its start snapshots first
  cycle 3 continue ~1 h 6 min: continues the champion
  cycle 4 focus ~1 h 30 min: continues the champion, more games in its weak scenarios
Machine: Apple M4 Pro, 8 performance + 4 efficiency cores, 24 GB: 9 training workers, 10 evaluation workers (auto), Node 26.14.0
Full log: experiments/runs/2026-12-01_train/train.log  |  stop: Ctrl-C  |  resume: npm run ai:train -- --session experiments/runs/2026-12-01_train --hours <h>
```

- **champion**: the policy every candidate must beat (`none yet` means the council is the bar).
- **builds its start snapshots first**: the first cycle of each kind after a promotion replays 16 games with
  the new champion to collect mid-game positions to train from (~25 min, done once, then cached).
- The plan is an estimate. After the first cycle the loop uses the speed it measured on your machine.

### Health lines

```text
[22:44] Cycle 1/4 continue started: continues the champion, about 1 h 36 min
[22:51] cycle 1/4 continue | building start snapshots (14/48 games) | cycle ~1 h 20 min left, budget 7 h 45 min left
[23:16] cycle 1/4 continue | training foundation 4% (20/480 episodes) | health OK (update size 0.021, value fit 0.89, colonies lost 0%) | cycle ~1 h 4 min left, budget 7 h 20 min left
[23:31] cycle 1/4 continue | training foundation 33% (160/480 episodes) | health OK (update size 0.014, value fit 0.91, colonies lost 0%) | cycle ~45 min left, budget 7 h 5 min left
[00:04] cycle 1/4 continue | judging the candidate | cycle ~24 min left, budget 6 h 32 min left
[00:16] cycle 1/4 continue | judging the candidate (20k candidate done) | cycle ~12 min left, budget 6 h 20 min left
```

Stages, in order: `building start snapshots` (only when not cached), `finding the champion's weak scenarios`
(focus cycles), `training foundation` (the long phase), `training finetune` (50 short episodes on the
full game), `judging the candidate` (the scorecard).

The health part reads the trainer's latest log window (every 10 episodes):

| Shown | Meaning | Healthy range |
|---|---|---|
| update size | how far one update moves the policy (approximate KL divergence) | 0.005-0.04; an update stops its epochs early when the mean exceeds 0.03 |
| value fit | how well the critic predicts what an episode will earn (explained variance) | above 0.7 in a continuation, rising from ~0 in a fresh run |
| colonies lost | share of training games that died out in the window | 0-10%; hard scenarios lose some |

When something drifts, the line turns orange and says what:

```text
[01:12] cycle 2/4 focus | training foundation 71% (341/480 episodes) | health WATCH (large policy updates (0.063 > 0.05)) | cycle ~38 min left, budget 5 h 28 min left
```

`WATCH` is a warning, not a stop. One orange line among green ones is normal noise (a hard batch of
scenarios). Several in a row mean the run is unstable: let it finish (the gate will judge it), and if it
repeats over cycles, lower the learning rate of that cycle kind (`ai.training.loop.sets`). The guardrails
stop a run that is truly broken on their own (section 6.7).

### Verdicts

A promotion is green:

```text
[22:29] PROMOTED cycle 2 focus in 1 h 38 min: fixed_train/c02_focus is the new champion
    vs the champion to the first Age end: the Age ends 1240 ticks sooner, +12.4 dwarves over the common span, avoidable deaths -1.5 per game
    better at 20k on the fixed games (the Age ends 1240 ticks sooner, at least 905 sooner at 1 SE, +12.4 dwarves over the common span)
    confirmed on 24 fresh games (the Age ends 980 ticks sooner, at least 702 sooner at 1 SE, +8.1 dwarves over the common span at z 1) and not worse at 8k over all 40 games, fixed and fresh
```

A candidate that does not make it is orange:

```text
[20:51] NOT PROMOTED cycle 1 continue in 56 min: the champion stays
    vs the champion to the first Age end: the Age ends 310 ticks sooner, -21.7 dwarves over the common span, avoidable deaths +0.5 per game
    fewer dwarves over the common span at 20k (-21.7)
    8k not played: the 20k test failed first
    3 of 4 cycles in a row without progress (the loop stops at 4)
```

How to read the numbers (all per game, candidate minus champion, over the 16 fixed games of the long game, each
played to its first Age end; the "20k" label is the horizon's name):

| Number | What it is | Good sign |
|---|---|---|
| ticks sooner | how much earlier the candidate ends the first Age (the lode worked out) | at least 200, and its **lower bound** ("at least") above 0 |
| dwarves over the common span | mean population over the second half of the span both players lived, before either Age ended | not below zero beyond one standard error |
| avoidable deaths | starvation, thirst, raids, disease, hunts, expeditions: deaths good play prevents | negative |
| lower bound | the gain minus one standard error: "even if we were a bit lucky, it is still better" | above 0 |

With `gate.mode` `rpp` (section 6.6) the lines show the reward per tick and the second-half population of 20,000-tick
games instead, and the gain must reach +0.005.

The reasons are the gate's rules in words. The common ones:

| Reason | Meaning | What to do |
|---|---|---|
| `no clear gain at 20k (the Age ends ... ticks sooner or later, needs 200 sooner)` | not quicker enough to the Age end, or slower | normal; the next cycle tries again |
| `gain at 20k not certain yet (... lower bound ...)` | quicker on average, but within the noise | normal; a close miss resets the patience counter |
| `fewer dwarves over the common span` / `more Ages not ended` | quicker by sacrificing the colony, or stuck before the lode is worked out | a real fault; repeated, it points at the reward |
| `below the council floor` | better than the champion but worse than the hand-written council on some metric (Age end, dwarves over the common span, extinctions) | the champion itself is weak there; focus cycles help |
| `nor clearly safer: ...` | the way of lives failed too: too few avoidable deaths saved, a later Age or too few dwarves | normal; the next cycle tries again |
| `not confirmed on fresh games` | it won on the fixed games by luck | normal; protects you from lucky streaks |
| `more extinctions / avoidable deaths at 8k` | it plays the early game more dangerously | a real fault; repeated, it points at the reward |
| `8k not played: the 20k test failed first` | the cheaper test order stopped early | informational |

A training run stopped by a guardrail is orange too:

```text
[03:40] STOPPED cycle 3 continue after 22 min: safety check "kl_drift" ended the training
    approx KL above 0.1 for 3 log windows (last 0.142, episode 230): updates move the policy far from the one that played
```

A stopped run counts as a cycle without progress; the loop goes on with the next cycle. Repeated stops of
the same rule mean a bug or a recipe that is too aggressive: run `npm run ai:preflight` and check
`DEVELOPMENT.md` before training again.

### The end

```text
Done in 7 h 41 min: 4 cycles, 1 promoted (time budget: 7 h 41 min used of 8 h, the next cycle needs about 3 h 5 min). Champion: fixed_train/c03_continue. Details: npm run ai:status
```

Green when at least one candidate was promoted, orange otherwise. The reason in brackets says why the loop
stopped: the time budget, `patience` (several cycles without progress) or `--cycles`. A red `FAILED:` line
means something broke (not a bad candidate): the message and `train.log` say what.

### `npm run ai:status`

```text
Champion: fixed_train/c02_focus (promoted 11-30 22:29, judged against models/policy_best.json)
Preflight: PASS (11-30 20:51, config, incumbent, registry, trainer, quick)
Training loop: running, session experiments/runs/2026-12-01_train, started 12-01 22:40, 1 cycles, 0 promoted
  no-progress streak 1/4; budget 8 h per call; now: cycle 2 (focus) since 12-01 23:58, training foundation 41% (197/480 episodes)
  full log: experiments/runs/2026-12-01_train/train.log
```

Then every judged candidate with its verdict and reasons, and the progress since the last promotion.

## 5. Hardware auto-sensing (Apple M4 and M4 Pro)

Training and evaluation run many games in parallel worker processes. The right number depends on the
chip: Apple silicon mixes fast performance cores (P) with slower efficiency cores (E), and a worker
stuck on an E core slows down every batch that waits for its episode. With `"workers": "auto"`
(`ai.training.recipe.workers`, the default) every command reads the chip at start-up
(`sysctl hw.perflevel0/1.physicalcpu`, memory) and picks the counts itself:

| Chip | Cores (performance + efficiency) | Training workers | Evaluation workers |
|---|---|---|---|
| Apple M4 | 4 + 6 | 6 | 7 |
| Apple M4 Pro, 12-core | 8 + 4 | 9 | 10 |
| Apple M4 Pro, 14-core | 10 + 4 | 11 | 12 |

The rule (`ai.training.recipe.autoWorkers`): usable cores = performance cores + half of the efficiency
cores (`efficiencyShare` 0.5); training uses one less (`trainingReserve` 1, for the PPO update),
evaluation all of them (`evaluationReserve` 0); at most (memory - 4 GB) / 1 GB workers and at most 16.

Measured on an M4 Pro 12-core (archived STRATEGY.md E85): 48 training episodes of 8,000 ticks took 242 s with 6
workers, 226 s with 8, 229 s with 10 and 221 s with 12, with bit-identical weights every time; 48
evaluation games of 4,000 ticks took 42 s with 4 workers, 37 s with 8, 35 s with 10, 38 s with 12. Beyond
the performance cores the speed stops improving (the batch of 8 episodes and the memory bandwidth become
the limit), so the rule stays close to the performance-core count. On a base M4 the old fixed 7 workers
put three games on efficiency cores; the auto count keeps most of them on performance cores.

- **training** workers each run one game (a Node simulation and a one-thread Python policy); the main
  trainer process keeps two threads for the PPO update.
- **evaluation** workers (scorecard, snapshot bank, focus check) run plain Node games, so they can use
  every core but one.
- Memory caps both counts (`memoryPerWorkerGB`), so a 16 GB machine never swaps.
- The count changes only speed, never results: games are seeded per game, training episodes are
  assigned to fixed weight versions and collected in episode order, and every process uses a fixed
  number of math threads. The preflight determinism check and the contracts cover it.

Override with a number: for good in `config.json` (`"workers": 6`), for one recipe run with
`--set workers=6` on `ai:train:recipe`, for one scorecard with `--workers 6`. The `Machine:` line of
`ai:train` and `ai:train:plan`, and `train.log`, say which chip was found and the counts in use:

```text
Machine: Apple M4 Pro, 8 performance + 4 efficiency cores, 24 GB: 9 training workers, 10 evaluation workers (auto), Node 26.14.0
``` Keep the Mac on power and the lid open (the loop asks
macOS to stay awake with `caffeinate`); close heavy apps, since every busy core slows the run.

## 6. The theory behind it

### 6.1 The problem

Each decision step (every 10 game ticks) the policy sees an **observation** of 100 numbers in [0, 1]:
stock shortages of food, water, wood, stone and the other observed resources, population and age
structure, health, housing, the seasons and the climate omen, fields, herds, hunting routes, threats,
progress, and the signals of the game v2 systems. It answers with 12 **actions**: job weights (how the
council splits work) and strategic **levers** (family policy, food reserves, health investment, logging,
expansion, research, castes, ...), each a number the game maps to a low/default/high setting. One
training **episode** plays 8,000 ticks (800 decisions), from the start of a game or from a mid-game
snapshot.

### 6.2 The reward

The policy is paid every step by a compact outcome reward (`src/ai/outcome_reward.js`, weights in
`ai.reward`):

| Term | Weight | Why |
|---|---|---|
| population / 100 | +1 per step | a large colony, sustained over time |
| avoidable deaths | -10 each | every life counts: a death costs more than a new life can ever earn, so growth never offsets deaths |
| distress | -1 x share of dwarves hungry or thirsty | suffering before it kills |
| reserves | +0.3 x food/water stock against 2 per dwarf (capped) | a buffer for bad years |
| progress | +20 per Underrealm depth, +0.2 x prestige | the colony also builds a legacy |
| drawdown | -1 x (cycle population peak - population) / 100 | a bust after a boom costs |
| extinction | -2,000 once | losing the colony outweighs any boom before it |
| lode | +10,000 x share of the way to the Age's end worked out (E239, E243) | under the lode an earlier Age end is the goal: the way to it pays steadily as the ore comes out |
| Age end | +20,000 per Age ended (`ageEnd`, E243) | an Age ended sooner reaches the bonus sooner, so the discounted return the critic learns from favours it, from late starts too |

The reward is a means; the **objective** is judged by the gate on whole games (section 6.6). A reward
change is checked offline first (`experiments/reward_screen.js`): does it rank players the way the
objective does?

### 6.3 The learner: PPO

The network is an actor-critic MLP with two hidden layers of 128 units. The **actor** outputs, per action
head, a Gaussian over a pre-squash value; the **critic** predicts the discounted return of a state.
Training uses Proximal Policy Optimization:

- **Discount** gamma 0.9995 per decision: a reward 2,000 decisions (20,000 ticks) away still counts about
  a third. Long horizons are what make the AI care about the late game.
- **Advantages** by GAE with lambda 0.97, from the critic's predictions.
- **Clipped objective** (clip 0.2): an update may not move the probability of a played action by more
  than 20%; three epochs over each batch of 8 episodes, mini-batches of 1,024 steps.
- **KL early stop** (target 0.03): an epoch stops when the policy has moved far enough.
- **Entropy bonus** (0.008 falling to 0.002) keeps exploring.
- **Normalization**: observations by running statistics, returns rescaled so the critic's targets stay
  near unit size (output-preserving, PopArt style); the `nkl` diagnostic in `train.log` shows how much a
  statistics refresh moves the policy (near 0 after the first batches of a fresh run).
- **Lever noise hold**: exploration noise on the strategic levers is held for 280 decisions, so a lever
  setting lasts long enough for its consequences to show (a family policy matters over years, not ticks).
- Only extinction is a true end of an episode; when an episode reaches its tick limit the critic's value
  stands in for the future (bootstrapping), so the policy does not learn that the world ends at 8,000.

### 6.4 The recipe

`ai.training.recipe` defines a run completely (`scripts/ai/train_recipe.js` freezes it into the run folder):

- **foundation**: 1,920 episodes from scratch (`fresh`) or 480 when continuing the champion, difficulty
  rising from 0.12 to 1 over the first 75%, half of the episodes starting from a **snapshot bank**: 48
  games of the gate horizon (standard world and the hard scenarios, endgame on) played by the council and,
  when continuing, half by the champion, saved every 2,000 ticks up to 40,000. Snapshots teach the late
  game without playing 40,000 ticks per episode. A snapshot start draws uniformly from the bank; the
  phase key `snapshotWindow` (`null` today, under test in the archived `STRATEGY.md` step L) can favour snapshots of
  one colony age. The phase key `rewardOverrides` (`null` today, under test in the archived `STRATEGY.md` step M) changes
  reward weights for that phase only (for example `{"deaths": 15}`); the snapshot bank keeps the config's reward.
- **finetune**: 50 episodes of the full game at full difficulty, lower learning rate.
- **Determinism**: every episode's seed and scenario are pure functions of (seed base, replicate, phase,
  episode), each episode uses a weight version fixed by rule (`policyLagBatches` 1), so two runs of the
  same recipe give identical weights on the same machine and torch build.

### 6.5 The cycle kinds

| Kind | Starts from | Trains on | Use |
|---|---|---|---|
| `continue` | the champion's weights and optimizer | the recipe at full difficulty, lr 1e-4 -> 5e-5, 480 episodes | steady small improvements |
| `focus` | the champion | like `continue`, but the scenarios where the champion gains least over the council get up to 2x the episodes | fixes weak spots (E84's promotion was a focus cycle) |
| `fresh` | random weights | the full recipe | escapes a local optimum; rarely wins, but keeps the search honest |

A continued cycle (`continue`, `focus`) learns on the champion's own observation: its feature list goes into the
cycle's frozen phase configs (E240), so `ai.training.trainer.featureNames` can grow (the lode's three features since
E240) without breaking the champion's continuation. Only a `fresh` cycle learns on the config's list. New features are
grafted onto the champion, the rule since 2026-12-12 (E246, E247; a fresh training only when inputs are removed,
reordered or change meaning, or the actions change): `python/expand_policy.py` widens the actor's and the critic's first layer
with zero weights for the added inputs (so the policy plays exactly as before), takes their normalization statistics
from a donor policy trained with them and gives the optimizer zero moments for them; the continued cycles then learn
what the new inputs are worth.

```bash
.venv/bin/python python/expand_policy.py --policy models/policy_best.json --donor <policy trained on the full list> --out <file.json>
```

Installed as the champion (the old one archived in `models/history/` first, `node -e "require('./scripts/ai/ai_champion').archiveChampion()"`),
the widened policy is the one every `continue` and `focus` cycle starts from.

The same tool grafts a lever added to `ai.levers.definitions` (E317, the `land` lever): its head starts with zero weights, so it
answers the midpoint, which is the council's default for a lever a policy does not know, and the policy plays as before until
training moves it. The trainer refuses a policy whose heads differ from the config's, so a champion older than a lever has
to be grafted before a `continue` or `focus` cycle.

### 6.6 The gate: how a champion is chosen

Training reward is not the goal; the gate judges whole games with `scripts/ai/scorecard.js`:

1. **The long game (20k)**: 16 fixed games of 20,000 ticks (32 before E220) (the standard world x3 and the hard tier:
   compound crisis, Underrealm late gauntlet, full simulation), endgame on. The score is **rpp**, reward
   per planned tick: an extinction at tick 5,000 scores zero for the 15,000 ticks it did not live. The
   candidate must gain at least 0.005 with its lower bound (gain - 1 SE) above zero.
2. **Fresh confirmation**: a pass is replayed on 24 new games (48 before E220) seeded from the candidate itself; the gain
   must hold there too. This removes lucky streaks on the fixed set.
3. **Early-game guards (8k)**: over 40 games (16 fixed and 24 fresh; 72 before E220) of 8,000 ticks the candidate may grow more
   slowly (a prudent start is a choice), but may not have more extinctions or avoidable deaths beyond one
   standard error.
4. **Council floor**: against a champion, the candidate must also be no worse than the council on reward,
   second-half population, extinctions and avoidable deaths (1 SE), so champions never drift below the
   hand-written rules.

**The Age mode** (`ai.evaluation.gate.mode` `age`, the default since E238; `rpp` is the gate described above, E237): under the lode an earlier Age end is the game's goal,
but the 20k games play on past it and the new Age restarts from the founders, so rpp marks a colony down for ending
its Age sooner (E236). In the Age mode the long game's 16 games run to the first Age end (at most
`gate.age.capTicks`, 40,000) and step 1 becomes the efficiency rule of `DEVELOPMENT.md` section 3: the Age must end
at least 200 ticks sooner with the gain minus 1 SE above zero, and the population over the span both players lived,
extinctions and Ages not ended may not be worse beyond 1 SE; the confirmation, the 8k guards and the council floor
(Age end, common-span population, extinctions) follow the same rule. The training reward pays the lode since E239 (section 6.2).

**The way of lives** (`gate.age.lives`, E333): a great colony may fall by famine years after the 8k guards stop looking, and a
player that prevents it by restraining births ends the Age no sooner and keeps fewer dwarves. So step 1 can be passed in a
second way: over the same long games, avoidable deaths per 100 dwarf-years at least 10% fewer with the difference plus 1 SE
below zero, the Age end, extinctions and Ages not ended not worse beyond 1 SE, and at least 80% of the champion's dwarves over
the common span. The way that passes the fixed games must pass the fresh ones too. `gate.seedRound` is raised whenever the
gate's rule changes, so that no rule is judged on worlds it was written after.

All games are **paired**: candidate and champion play the very same seeds and scenarios, so the noise of the
world cancels and the standard error is that of the differences. Results are cached by game code, config
and player content: the champion and the council are scored once per game version.

### 6.7 Safety nets

- **Preflight** before a session (full) and before every cycle (quick).
- **Guardrails** stop a training phase with a written reason (`guardrail_<phase>.json`): update size
  above 0.1 for 3 windows (`kl_drift`), a critic that does not learn after 240 episodes (`critic`), more
  than half of the colonies dying for 3 windows (`extinctions`), collapsed lever exploration
  (`exploration`), non-finite numbers (`non_finite`), log-probabilities that do not read back
  (`ratio_mismatch`).
- **Registry**: every verdict is one JSON line in `models/registry.jsonl` (tracked in git).
- **Archive and rollback**: every promotion archives the old champion in `models/history/`;
  `npm run ai:rollback` restores it.
- **`models/` is written only by a promotion** (`ai:train`, `ai:promote`); recipe runs never touch it.

## 7. Best practices

- **Give the hours you really have.** The plan never starts a cycle that would overrun; a longer budget
  simply fits more cycles.
- **Do not edit code, `config.json` or `models/` while a run is going.** Child processes load code during
  the run; a change mid-run mixes two versions and the results mean nothing.
- **Check correctness before quality:** `npm run ai:preflight` (full) after every code change, pull or
  dependency upgrade.
- **Judge by the gate, not by the training reward or one game you watched.** Training numbers rise
  even when the policy only exploits the reward; the gate plays paired whole games.
- **Read the reasons, not only the colour.** A run of NOT PROMOTED with "lower bound not above zero"
  is the search working; the same "more avoidable deaths at 8k" five times is a signal to act on.
- **Change one thing at a time** and measure it with the `DEVELOPMENT.md` protocol (evidence row and
  decision log in the same change).
- **Never stop a run just because it is slow.** Statistics need their games; an early stop wastes the
  whole cycle.
- **Let the loop's patience work.** Four cycles without a promotion or a closer miss means the current
  recipe has stalled: change something rather than training longer.
- **Keep `debug/` and `experiments/runs/` tidy** (`npm run debug:clean`); snapshot banks in `.cache/`
  are rebuilt on demand and can be deleted when disk space is short.
- **Commit the registry** after a session (`models/registry.jsonl`, and `models/policy_best.*` after a
  promotion) so the history travels with the code.
- **Use `--verbose` or `train.log` when debugging**, the quiet console for everyday runs.

## 8. Command reference

| npm script | What it does |
|---|---|
| `npm run ai:bootstrap` | create the Python venv with the pinned versions |
| `npm run ai:preflight` | check the training chain (`-- --quick` skips the determinism run) |
| `npm run ai:train:plan -- --hours <h>` | show the cycles that fit, train nothing |
| `npm run ai:train -- --hours <h>` | the autonomous loop (or `npm run ai:train -- <h>`) |
| `npm run ai:status` | champion, loop state, every verdict in plain words (`-- --all`, `-- --json`) |
| `npm run ai:play` | play the game with the champion as the council |
| `npm run ai:rollback` | restore the previous champion (`-- --list` shows the archive) |
| `npm run ai:train:recipe -- --out <dir>` | one recipe run by hand, isolated from `models/` |
| `npm run ai:scorecard -- --policy <p.json>` | score a policy against the council (`--against <file>`, `--gate`) |
| `npm run ai:promote -- --policy <p.json>` | gate a policy against the champion and promote it if it passes |
| `npm run debug:clean` | remove transient debug files and old run folders |

`ai:train` options (after `--`):

| Option | Meaning |
|---|---|
| `--hours <h>` or a bare number | time budget of this call (default `ai.training.loop.hours`, 8) |
| `--cycles <n>` | at most n cycles |
| `--cycle <kinds>` | cycle order for this call instead of `ai.training.loop.cycle`, e.g. `fresh` after a reward or feature change (E243) |
| `--patience <n>` | stop after n cycles in a row without a promotion or a new leader (default 4) |
| `--session <dir>` | session folder; reuse it to resume |
| `--leader <policy>` | start the line from this policy instead of the champion (E250) |
| `--verbose` | stream the full log to the console |
| `--dry-run` | plan only (`ai:train:plan`) |
| `--set <path>=<json>` | recipe override for every cycle (smoke tests; measured changes belong in `config.json`) |

Where things are:

| Path | Content |
|---|---|
| `experiments/runs/<date>_train/` | one session: `loop.json`, `train.log`, one folder per cycle |
| `.../c01_continue/` | `recipe.json`, phase configs and logs, live `metrics_<phase>.jsonl`, `p.json`, `scorecard.json` |
| `models/policy_best.*` | the champion (weights, optimizer state, promotion facts) |
| `models/registry.jsonl` | every verdict |
| `models/history/` | archived champions for rollback (git-ignored) |
| `.cache/snapshot_bank/`, `.cache/scorecard/` | cached snapshot banks and scorecards (git-ignored, rebuilt on demand) |
| `debug/ai_train_latest.json`, `debug/ai_preflight_latest.json` | latest loop state and preflight report |

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `... is not enough for one training cycle` | budget below one cycle's estimate | give more hours |
| `another ai:train loop (pid ...) is running` | a loop already runs in that session | wait, or stop it (`kill <pid>`) |
| `FAILED: preflight failed` | code, config or venv broken | `npm run ai:preflight` and read `debug/ai_preflight_latest.json` |
| `FAILED: training failed in ...` | a crash in the trainer or a worker | the cycle's `phase_<name>.log` and `train.log` |
| repeated `STOPPED ... kl_drift` | updates too aggressive | lower `lr` of that kind in `ai.training.loop.sets` |
| no health line for a long time | building snapshots or judging (no per-episode progress there) | look at `train.log`; the next periodic line comes within 15 min |
| the Mac slept and the loop died | lid closed or battery | resume with `--session`; keep it on power |
| `Node.js ... is running but the project pins Node 26.x` | another Node on PATH (e.g. a system Node) | `nvm use` in the repository, then run again |
| much slower than the plan | other apps busy, or E-core-heavy machine | close apps; check the counts in the banner; override with `--set workers=<n>` |
