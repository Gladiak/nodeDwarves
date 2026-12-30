# NodeDwarves Workbook

Where new checks are developed: a question about the game or its AI, how it will be read, what would settle it and what
it costs in machine time, all written **before** the machine runs. The rules of measurement are in
[DEVELOPMENT.md](DEVELOPMENT.md) section 3 and are not repeated here.

## 1. How a check lives

1. **Idea**: a card in section 4, with a question that a number can answer.
2. **Ready**: the card has its reading, its rule, its worlds and its measured cost. Nothing runs before this.
3. **Running**: the rule is frozen. A copy goes to `experiments/runs/<date>_<name>/RULES.txt`, beside the frozen code.
4. **Closed**: the result becomes an evidence row and a decision-log row in `DEVELOPMENT.md`, in the same change set as
   the code, whatever the answer. The card leaves this file; one line stays in section 5.

A card is short. What grows past a page is a design document of its own.

```markdown
### C<n>. <the question, in one sentence>

- **State**: idea | ready | running
- **Why**: what was seen, with its evidence row.
- **Known**: what the code or an earlier run already answers.
- **Reading**: what is counted, on which games, from which files.
- **Rule**: the result that says yes, the one that says no, the one that says "not proved".
- **Worlds**: seeds, and whether anything was ever tuned on them.
- **Cost**: one game timed, times the games, on the workers used.
- **Then**: what is done after a yes, and after a no.
```

## 2. Before anything runs

- **Can saved games answer it?** Reading costs minutes, playing costs hours. Section 6 lists what is on disk.
- **Is the question about something rare?** Work out the number of games first. Great famines fall in about one world of
  ten: 24 worlds see a real effect of the prudent champion's size 6 times in 10, 96 worlds 97 times in 100 (E333).
- **How noisy is it?** Paired Age ends of two players spread by about 3,600 ticks (SD): 24 worlds give an SE near 700,
  72 worlds near 400. An effect smaller than that is not worth a run.
- **How were the worlds chosen?** By number, never by cost or by result: cheap worlds are the ones where the colony dies
  (E334).
- **Is the switch off the old game?** `sim_fingerprint` IDENTICAL, before the first measured game (the quick check does it).
- **Has it passed the quick check?** `npm run check:change` comes before whole games and before any training; its check
  file is part of the card.
- **Has the counter been tried by hand** on one dwarf, one field, one house? A signed number read as a yes or no spoiled
  a complete set (E335).
- **One run, one reading.** What is noticed afterwards is a hint and needs new worlds.
- **Realism**: a number comes from a source, or the card says it is a design choice. No hardship is made harsher to
  reach a target (`DEVELOPMENT.md` section 1).

## 3. The board

| Card | Question | State | Machine time | Waits for |
|---|---|---|---|---|
| C5 | Can a famine be told a year ahead by one number? | idea, **first** | reading, but more falls are needed | new worlds |
| C6 | Is the champion safer with births left to the council's rule? | idea | about 4.5 hours | the user's yes |
| C8 | Are the start menu's difficulty tiers still right? | idea | to be timed | nobody: the famine rules are settled (E347) |
| C9 | Do longer lives make losses heal at a village's pace? | idea | reduced test | the user's decision |
| C10 | Does the flood cost the council's colonies more than the bound? | idea | to be sized | nobody |
| C12 | Is new land asked for too late because the stores hide the need? | idea, less likely (E346) | quick check | nobody |
| C14 | Does the council break too little land in ordinary years? | idea | reading, then quick check | the user's yes |

The champion is P (E340); every new candidate is judged against it. The user set the on-screen chronicle aside (2026-12-28).
C1-C3 are read (E342). The prevention package against the famines is on (E347, 2026-12-30): games
saved before it, set D's too, are of the game without it.

## 4. The cards

### C5. Can a famine be told a year ahead by one number?

- **State**: idea.
- **Why**: on world 2963043 the council's own rule still asked for growth at 5,036 dwarves and for full restraint only
  two years before the fall (E332). A signal a year earlier would serve the council, the policy and the spectator.
- **Known**: set D gives 6 falls under each leader, three worlds in common (E342): too few to choose on one half and try
  on the other. The first number to try: months in store after the harvest, with the year's harvest. Under 18 months and
  under 0.8 it came before 8 of P's 19 emptied stores and 20 of the council's 31, and was a false alarm 3 times in 4.
- **Reading**: candidates over the saved seasons: fields sown for each mouth, bread to the next harvest with the sheaves
  counted, seed in store against seed needed, people's growth against the harvest's.
- **Rule**: chosen on half of the falls and tried on the other half: it warns at least a year before four falls in five,
  and is silent in at least nine of ten years that end well.
- **Then**: a yes gives the council a better rule and the Colony Report a true alarm; as a new observation feature it
  is grafted onto the champion (`python/expand_policy.py`).

### C6. Is the champion safer with births left to the council's rule?

- **State**: idea; the user has not asked for it.
- **Why**: H, f2on with births left to the council's rule, had half the avoidable deaths on the old game, not proved on
  24 fresh worlds (E333). The game (E338) and the champion (E340) have changed since: the player to try is P without its
  family lever, and P asked for more births than the council before 5 of its 6 falls
  (E342).
- **Known**: the council itself loses as many colonies as P, 6 of 48, but 0.12 dwarves starved per 100 dwarf-years against
  1.03 (E342). A fall in one world is largely chance, so 12 worlds cannot judge this by falls.
- **Reading**: first a reduced test on E338's 12 worlds; then the gate with 96 fresh worlds.
- **Rule**: the gate's, unchanged (E333), with a new `ai.evaluation.gate.seedRound`.
- **Cost**: 192 gate games took 68 minutes on 10 processes; 96 fresh worlds make about four times the long games.
- **Then**: a pass replaces the champion (the user's standing yes) and archives the old one.

### C8. Are the start menu's difficulty tiers still right?

- **State**: idea; after the famine rules settle, or it is done twice.
- **Why**: 16 of 23 presets fell outside their tier on two games each (E305), too few to relabel.
- **Reading**: `experiments/preset_probe.js run`, then `report`, whose fixed rules decide.

### C9. Do longer lives make losses heal at a village's pace?

- **State**: idea; the user's decision comes first.
- **Why**: a dwarf's life runs 7.6 times faster than the seasons, so a famine that takes half the colony is made good
  in 3 or 4 harvests where a village needed about a generation (`git show 2021dc7:REALISM.md` 3.3).
- **Known**: a factor of 2 on ages, pregnancies and pauses means a later Age, a smaller colony and a champion trained on
  another game. A longer pregnancy alone was refused (E334).
- **Rule**: the cost bound of the realism stages (`DEVELOPMENT.md` section 3).

### C10. Does the flood cost the council's colonies more than the bound?

- **State**: idea.
- **Why**: alone, the great flood kept 0.938 of the people against a bound of 0.95, inside the noise (SE 0.088); the
  council's 12 worlds gave 0.902 (SE 0.174) (E338). With the schism's balance the two hold the rule together.
- **Rule**: to be sized before it is written: at that noise 24 worlds cannot tell 0.94 from 1.
- **Then**: a no lowers the design choices (bridges, hay), never the crop's loss, which has its sources (E337).

### C12. Is new land asked for too late because the stores hide the need?

- **State**: idea.
- **Why**: world 2800026 kept one village and 76 fields for four years while its people doubled and most hands stood idle
  (E342).
- **Known**: `src/simulation/economy/outposts.js` founds a village when capacity falls under a bound, and capacity counts the
  stores as well as the land. Three other worlds of 48 grew a year or more so and none fell.
- **Seen in E346**: villages founded sooner did not help colonies with a thin autumn (+7% empty seasons, inside the noise).
- **Reading**: the year the land's own food falls under the need against the year the next village is founded, on every
  world, fallen or not.
- **Rule**: to be written; one world is not a reason to change the rule.

### C14. Does the council break too little land in ordinary years?

- **State**: idea, born from what E344 showed and did not look for.
- **Why**: with more land broken while the barn was thin, the council's Age ended 1,356 ticks sooner (SE 306) on 48 new
  worlds, while the famines stayed.
- **Known**: the council plans fields for 1.5 times what is eaten, the reserve for 2.0 times. The champion sets its own land lever.
- **Seen in E346-E347**: more fields alone gave 4% fewer empty seasons; in the whole package the council's Age ended 3,105 ticks
  sooner (SE 619). Land without seed stays unsown.
- **Reading**: from the saved games: how often the reserve called for land, and whether the gain is in those worlds; why
  world 2973027 lost 64% of its people with it and 3% without.
- **Rule**: to be written, on new worlds; the falls are its veto.

## 5. Closed checks

| Card | Closed | Answer | Row |
|---|---|---|---|
| C1 | 2026-12-29 | P asks for more births before 5 of 6 falls, but the council falls as often: a suspect, not proven | E342 |
| C2 | 2026-12-29 | On two falls: the couples still eat the harvest and the seed as they come | E342 |
| C3 | 2026-12-29 | Mostly neither: a poor harvest on thin stores; corn left standing comes after, in 4 falls of 6 | E342 |
| C13 | 2026-12-29 | No: a third fewer empty seasons on the worlds it was read on, no fewer on 48 new ones; the Age ends sooner | E343, E344 |
| C11 | 2026-12-30 | Mended: unknown players and empty lists of games in `challenge_probe.js`, the council's name in Italian, floods that reach no house or no field; the games play as before | none |
| C4 | 2026-12-30 | The first hungry winter eats it, and the year after is empty 3 times in 4; keeping it shut kills more colonies | E342, E346 |
| C7 | 2026-12-30 | Not alone; as part of the prevention package, yes | E345, E347 |
| C15 | 2026-12-30 | What keeps the barns from emptying: a year more in store, weak hands weighed and all hands to the corn, together; confirmed and on | E346, E347 |

## 6. What is at hand

**Worlds.** New worlds are taken by number from a block nobody has used, and the block is written here with the run.

| Seeds | Used for |
|---|---|
| 2800001-048 (set D), 2900001-048 (fresh set) | the reference sets: every change was judged on them |
| 2901001-2923048, 2937001-2937048 | the studies of E299-E328 |
| 2943025-048 | E330: honest land and births |
| 2953001-012, 2953025-048 | E331, E335 |
| 2963001-012, 2963025-048 | E332, E335 |
| the gate's own, by `gate.seedRound` | 0: up to E332; 1: E333 and E339 |
| 2973001-048, 2990001-002 (two short trials) | C13: whole games of the reserve's land half |
| 2983001-032 | E347: whole games of the prevention package |
| **from 2983033**, but 2990001-002 | **free** |

**Saved sessions**, git-ignored, on the user's machine only (`experiments/runs/`). The cleaning of 2026-12-29 kept the
rules, the scripts, the verdicts and every trained policy, and removed the frozen copies of the game and the raw games
of closed sessions; their numbers are in `DEVELOPMENT.md`.

| Session | Holds |
|---|---|
| `2026-12-30_prevent_whole` | 32 new worlds season by season under both leaders, the prevention package off and on, the rule, the reader and the frozen code (E347) |
| `2026-12-30_famine_bench` | the banks of autumns, the arms, the rules and the scripts (E346) |
| `2026-12-29_reserve_whole` | 48 new worlds under the council season by season, reserve off and on (`off.json`, `land.json`), the rule, the reader and the frozen code (E344) |
| `2026-12-29_famine` | set D season by season under P and the council (`setD_P.json`, `setD_council.json`), the rules and the scripts (E342) |
| `2026-12-28_train` | policy P, the champion (E339-E340), its 12 look games season by season (`look/`), the gate's scorecard |
| `2026-12-27_train` | H (`H/p.json`) and the trainings L1-L4 (E331-E332) |
| `2026-12-27_deaths` | the study of the great colonies' falls and its scripts (E329) |
| `2026-12-25_reward` | f1on and f2on, the champion before P (E326-E327) |

**Tools.**

| For | Command |
|---|---|
| Whole games to the first Age end, season by season | `experiments/solidity_probe.js`, then `experiments/spec_probe.js` |
| What a colony saw and did before it fell (E342) | `experiments/famine_probe.js --out <file>`, then `--report <file>` |
| One player's decisions and signals | `experiments/challenge_probe.js` (`recordSignals`) |
| A point change from mid-game states | `experiments/snapshot_probe.js build`, `run`, `compare` |
| A first quick exam of a change behind a switch (E341) | `npm run check:change -- <check.json>` |
| Is the game untouched? | `npm run sim:fingerprint`, `npm test` |
| The official exam | `npm run ai:scorecard` |
