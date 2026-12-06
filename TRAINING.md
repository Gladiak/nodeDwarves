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
10. [The Seven Kingdoms foreign council](#10-the-seven-kingdoms-foreign-council)

## 1. In one minute

```bash
npm run ai:train:plan -- --hours 3     # what fits in 3 hours (nothing is trained)
npm run ai:train -- --hours 3          # train for 3 hours, unattended
npm run ai:status                      # what happened, in plain words
npm run ai:play                        # watch the current champion play
```

The AI is a small neural network (the *policy*) that runs the colony council: every 10 ticks it reads
100 numbers about the colony and sets 12 dials (how much work goes to food, water, wood, building, ... and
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
dwarves or colonies, and stays at least as good as the hand-written council. Everything is recorded in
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

A cycle takes roughly (measured on an M4 Pro, see section 5):

| Cycle | Typical time | Extra the first time after a promotion |
|---|---|---|
| `continue` | 1 h - 1 h 10 min | + 30 min to build its start snapshots |
| `focus` | 1 h 30 min | + 30 min to build its start snapshots |
| `fresh` | about 3 h | none (it starts from the council's snapshots) |

So 2 hours give one cycle, 3 hours give one or two (one right after a promotion), a night of 8 hours
gives four. The loop never starts a cycle that its estimate says would end after your budget, so a
budget of "until I come back" is safe: give the hours you have.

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

An interrupted cycle restarts from its beginning; finished cycles and verdicts are never redone.

## 4. Reading the console

The console shows only what you need: the plan, one health line per stage and every 15 minutes, and one
verdict per cycle. Everything else (child scripts, scorecards, trainer details) is in
`<session>/train.log`; add `--verbose` to see it in the console too. Colours appear only in a terminal
(`NO_COLOR=1` turns them off).

### The start

```text
Training for 8 h (until about 06:40), champion fixed_train/c02_focus
Plan (estimates; a cycle starts only if it fits the time left):
  cycle 1 continue ~1 h 36 min: continues the champion, builds its start snapshots first
  cycle 2 focus ~2 h: continues the champion, more games in its weak scenarios, builds its start snapshots first
  cycle 3 continue ~1 h 6 min: continues the champion
  cycle 4 focus ~1 h 30 min: continues the champion, more games in its weak scenarios
Machine: Apple M4 Pro, 8 performance + 4 efficiency cores, 24 GB: 9 training workers, 10 evaluation workers (auto), Node 26.14.0
Full log: experiments/runs/2026-12-01_train/train.log  |  stop: Ctrl-C  |  resume: npm run ai:train -- --session experiments/runs/2026-12-01_train --hours <h>
```

- **champion**: the policy every candidate must beat (`none yet` means the council is the bar).
- **builds its start snapshots first**: the first cycle of each kind after a promotion replays 48 games with
  the new champion to collect mid-game positions to train from (~30 min, done once, then cached).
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
    vs the champion at 20k: reward per tick +0.0257, second-half population +18.6, avoidable deaths -15.5 per game
    better at 20k on the fixed games (reward per tick +0.0257, lower bound +0.0090)
    confirmed on 48 fresh games (reward per tick +0.0372, lower bound +0.0232 at z 1) and not worse at 8k over all 72 games, fixed and fresh
```

A candidate that does not make it is orange:

```text
[20:51] NOT PROMOTED cycle 1 continue in 56 min: the champion stays
    vs the champion at 20k: reward per tick +0.0189, second-half population +32.1, avoidable deaths +14.5 per game
    8k not played: the 20k test failed first
    below the council floor at 20k on the fixed games (rpp, avoidableRate worse than the council)
    3 of 4 cycles in a row without progress (the loop stops at 4)
```

How to read the numbers (all per game, candidate minus champion, over 32 fixed games of 20,000 ticks):

| Number | What it is | Good sign |
|---|---|---|
| reward per tick | the training objective averaged over the whole game; an early extinction scores 0 for the ticks it did not live | positive, and its **lower bound** above 0 |
| second-half population | mean population over ticks 10,000-20,000: did the colony last | positive |
| avoidable deaths | starvation, thirst, raids, disease, hunts, expeditions: deaths good play prevents | negative |
| lower bound | the gain minus one standard error: "even if we were a bit lucky, it is still better" | above 0 |

The reasons are the gate's rules in words. The common ones:

| Reason | Meaning | What to do |
|---|---|---|
| `no clear gain at 20k (..., needs +0.005)` | not better enough on the long game | normal; the next cycle tries again |
| `lower bound ... not above zero` | better on average, but within the noise | normal; a close miss resets the patience counter |
| `below the council floor` | better than the champion but worse than the hand-written council on some metric (reward, second-half population, extinctions, or avoidable deaths per 100 dwarf-years) | the champion itself is weak there; focus cycles help |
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
| progress | +20 per Underrealm depth, +5 per landmark stage, +0.2 x prestige | the colony also builds a legacy |
| drawdown | -1 x (cycle population peak - population) / 100 | a bust after a boom costs |
| extinction | -2,000 once | losing the colony outweighs any boom before it |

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

`ai.training.recipe` defines a run completely (`scripts/train_recipe.js` freezes it into the run folder):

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

### 6.6 The gate: how a champion is chosen

Training reward is not the goal; the gate judges whole games with `scripts/scorecard.js`:

1. **The long game (20k)**: 32 fixed games of 20,000 ticks (the standard world x3 and the hard tier:
   compound crisis, Underrealm late gauntlet, full simulation), endgame on. The score is **rpp**, reward
   per planned tick: an extinction at tick 5,000 scores zero for the 15,000 ticks it did not live. The
   candidate must gain at least 0.005 with its lower bound (gain - 1 SE) above zero.
2. **Fresh confirmation**: a pass is replayed on 48 new games seeded from the candidate itself; the gain
   must hold there too. This removes lucky streaks on the fixed set.
3. **Early-game guards (8k)**: over 72 games (fixed and fresh) of 8,000 ticks the candidate may grow more
   slowly (a prudent start is a choice), but may not have more extinctions or avoidable deaths beyond one
   standard error.
4. **Council floor**: against a champion, the candidate must also be no worse than the council on reward,
   second-half population, extinctions and avoidable deaths (1 SE), so champions never drift below the
   hand-written rules.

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
| `--patience <n>` | stop after n cycles in a row without progress (default 4) |
| `--session <dir>` | session folder; reuse it to resume |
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

## 10. The Seven Kingdoms foreign council

The World map of the Seven Kingdoms (README, experimental) gives every hold a second, separate council: the
**foreign council**, which decides how the hold deals with its neighbours. It is a different network with its
own format, files and commands; it never loads or writes the colony policy above, and the colony itself keeps
its own (domestic) council while the foreign one learns.

### What it decides

Every 100 world ticks each hold looks at 64 numbers (16 about itself: population, months of food and water,
output against need, the four stores against their targets, lots on the road, winter, hungry or thirsty share,
open aid requests, open routes; then up to six neighbours ordered by travel time, 8 numbers each: present,
reachable, travel time, trust, pact, road risk, what they lack and what they can spare) and picks one of **eight slots**:

| Slot | Choice |
|---|---|
| 0 | do nothing (always allowed) |
| 1, 2 | propose a barter (the best and the second-best partner) |
| 3 | accept a barter offered to the hold |
| 4 | propose a pact to the most trusted eligible neighbour |
| 5 | accept a pact offered to the hold |
| 6 | answer a request for aid, or ask for aid when short of food or water |
| 7 | contest a tense road |

The game fills each slot with one concrete, legal choice (partner, goods, lots) and marks the rest invalid, so
the network only chooses among moves the rules allow; reserves are always checked again when the move is
settled. The rules council (`kingdoms.foreign.policy` `"rules"`, the default) picks by a fixed priority; a
trained policy picks the slot with the highest score among the valid ones.

### Commands

```bash
npm run kingdoms:train -- --run experiments/runs/<date>_foreign_s1 --seed 1   # one training run (~2-3 h)
npm run kingdoms:train -- --run experiments/runs/<date>_foreign_s1 --resume    # continue after a stop
npm run kingdoms:eval -- --policy <run>/policy_latest.json                    # reduced look against the rules
npm run kingdoms:eval -- --policy <run>/policy_latest.json --split gate --promote   # full gate, promote on a pass
npm run kingdoms:eval -- --matrix rules,<a>.json,<b>.json                     # cross-play matrix
npm run kingdoms:eval -- --candidate-config <config>.json                     # the rules under a changed market, reduced look
npm run kingdoms:eval -- --domestic policy                                    # the Classic champion running every hold
npm run kingdoms:rollback                                                     # undo the last promotion
```

`kingdoms:train` freezes `kingdoms.foreign.training` and the whole config into the run folder (`recipe.json`,
`config.json`), then runs `python/kingdoms_trainer.py` with the same Node. Options: `--iterations`,
`--episodes`, `--ticks`, `--seed`, `--workers` (server processes; `auto` = cores - 1), `--set path=value` for
smoke tests. Each iteration writes a line to `train.jsonl` (every episode's settings and metrics), the
checkpoint (`checkpoint.pt`) and the policy (`policy_<n>.json`, `policy_latest.json`). Two runs of the same
recipe give the same weights whatever the number of workers, and `--resume` gives the uninterrupted result.

The game uses a trained policy only after it passed the gate and was promoted (`models/kingdoms/foreign_best.json`)
and only when `kingdoms.foreign.policy` is `"promoted"`; a saved world keeps the hash of its policy and reloads
it from `models/kingdoms/history/`.

### Reading the console

```text
[kingdoms:train] it 7/20 return -0.0412 gate 0.871 trades 21.3 pacts 3.1 aid 12.4 contests 0.4 kl 0.0021
  clip 0.004 entropy 0.183 ev 0.412 slots [9811, 1203, 55, 170, 61, 40, 417, 9] 512s
```

| Field | Meaning |
|---|---|
| `return` | mean reward a hold collected over an episode (reward v3 below) |
| `gate` | gate metric v3 of the iteration's worlds: share of hold-samples alive with 3 months of food and 2 of water |
| `trades`, `pacts`, `aid`, `contests` | per world: barters delivered, pacts signed, aid caravans delivered, road contests |
| `kl`, `clip` | how far one update moved the policy; above ~0.02 and ~0.2 the steps are too large |
| `entropy` | spread of the choices among the valid slots; it falls as the policy settles |
| `ev` | explained variance of the critic: how well it predicts returns (towards 1 is good) |
| `slots` | how often each slot was chosen in the iteration |
| last number | seconds for the iteration |

Most rounds offer only slot 0 and one or two others, so `slots` is dominated by slot 0 and the entropy is
small from the start; that is the game, not a fault.

`kingdoms:eval` prints one line per split: the candidate's gate metric against the incumbent's, the paired
difference in points with its 95% interval, the change in avoidable deaths per 100 dwarf-years, and the worlds
with a new extinction or famine, then `PASS` or `FAIL (reasons)`; the reduced look gives no verdict. The
report's `conditions` say what was measured: the gate rule, the evaluation settings, the config's hash (and the
candidate config's) and the code's (`engine` for `src/`, `evaluator` for the script). Those are fixed when the
run starts: a job that finds the config or the code changed stops the run, so edit freely only in another copy.
Each world's result is cached when it ends, so a stopped run started again with the same files skips the worlds
already played.

### The reward (v3) and the gate (v3)

Per hold and per round: 0.35 x change in **stability** (months of food and water in store, up to 6) + 0.25 x
change in **autonomy** (food output against need, up to 1.5) + 0.15 x change in **development** (dwarves / 400)
+ 0.15 x **useful trade** (lots received of a good the hold lacked) + 0.10 x change in the **world's**
stability, minus costs for each avoidable death (0.05), lots lost on the road (0.1 per 24), a pact the hold
broke (0.2) and its extinction (1, once). Reward v3 (E174) adds the diplomacy v2 left unpaid: + 0.15 x **aid
given** (lots delivered to a hold short of that good, up to 24), + 0.1 for each **pact kept** to its end, and
- 0.1 for each **aid request refused** (left to lapse after a round in which the hold could answer). Giving
lowers the donor's own stores, so under v2 only the receiver gained and the learned councils stopped signing
pacts. Weights in `kingdoms.foreign.reward`; set `aid`, `pact` and `refused` to 0 for v2. Water output is left out of
autonomy because the game books beer apart from water (healthy holds make less water than the thirst need and
drink beer as well), so it would read every hold as short; water counts through months in store.

The gate never looks at the reward. **Gate metric v3**: every 100 ticks each founded hold scores 1 when it is
alive with at least 3 months of food and 2 of water in store, else 0 (v2 asked for 3 months of water, above what
a large colony keeps at its stockpile target with nobody thirsty, E176-E177); the
world's score is the mean over holds and samples. A candidate is promoted only if, on 48 fixed and 48 fresh
worlds at 20,000 ticks (each world played twice with the sites mirrored, so no hold keeps its place), its gain
has the lower end of the bootstrap 95% interval above 0 (no minimum gain since E179), no world has an extinction or a
famine the rules' world did not have, and avoidable deaths rise by at most 0.05 per 100 dwarf-years (upper
end). First run the reduced look (12 worlds at 8,000 ticks); go to the full gate only when it is promising. The full gate is long: a seven-hold world at 20,000 ticks takes about 75 minutes on one core, so the 384 games
need about 43 hours on 11 processes (E177), and a split's results are cached only when the whole split ends.

### Algorithms

`kingdoms.foreign.training.algorithm`:

- `ippo`: one network shared by every learning hold, each hold's critic sees only its own observation.
- `mappo` (default since E174): the same actor; the critic, used only during training, also sees every hold's 16 own values and the
  hold's index. The exported policy is the actor alone, so the game cannot tell the two apart.

`kingdoms.foreign.training.league` (on by default since E174): from `startIteration` (10), each episode draws its opponents
(the rules, noop, or one of the run's own earlier policies, `policy_<k>.json`) and which half of the holds
learn, from the run seed; the other holds play the opponent. Everything stays a pure function of the run seed,
the iteration and the episode, so league runs are as reproducible as plain ones.

Holds curriculum: two holds until `holdsSwitchIteration` (5), then seven; scenarios rotate over balanced,
regional crisis, border dispute and famine.

