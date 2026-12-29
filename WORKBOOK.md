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
| C1 | What do council and policy see and do in the year before a famine? | idea, **first** | minutes to read, about 10 to replay | the user's yes |
| C2 | Why do births go on over empty stores? | idea | with C1 | C1 |
| C3 | Too few fields sown, or sown fields left to rot? | idea | with C1 | C1 |
| C4 | Who eats the seed, and could the colony know in time? | idea | with C1 | C1 |
| C5 | Can a famine be told a year ahead by one number? | idea | reading | C1 |
| C6 | Is the champion safer with births left to the council's rule? | idea | about 4.5 hours | the user's yes |
| C7 | Do hands beyond `landReach` forage while the corn stands? | idea | reduced test, under an hour | C3 |
| C8 | Are the start menu's difficulty tiers still right? | idea | to be timed | the rules of C1-C4 settled |
| C9 | Do longer lives make losses heal at a village's pace? | idea | reduced test | the user's decision |
| C10 | Does the flood cost the council's colonies more than the bound? | idea | to be sized | C1 |
| C11 | Small faults to mend | ready | none | nobody |

The champion is P (E340); every new candidate is judged against it. The user set the on-screen chronicle aside (2026-12-28). No long training starts before C1 is read (E339).

## 4. The cards

### C1. What do the council and the policy see, and what do they do, in the year before a famine?

- **State**: idea; the first to develop.
- **Why**: policy P, the champion since 2026-12-29 by the user's choice (E340), is weakest here. In E339 two of its colonies fell from 511 dwarves to 49 (world 2800026) and from 421 to 55
  (world 2800044). Neither fall was a flood or a schism: the stores had been empty for a year or more.
- **Known**: the council asks families to wait (`levers.family` 0) when the stores hold under half a year, a poor
  harvest is foretold or the land is taken (`src/simulation/council/council_levers.js`), but a policy that sets the
  family lever overrides it. The council's land lever is fixed at 0.5, custom, whatever the stores say.
- **Reading**: for each fall, the eight seasons before it, one row a season: months of food (sheaves and seed apart),
  mouths, births, fields planned, sown, reaped and rotted, seed in store against seed needed, hands by work, mean
  health; and beside them each lever as the policy set it and as the council would have set it.
- **Rule**: a lever counts as a cause when, in most of the falls, the policy's value and the council's differ in the
  year before **and** the season it acted on is one of those that emptied the stores. Otherwise the fault is in the
  rules or in the hands, and C2-C4 say where.
- **Worlds**: 2800026 and 2800044 as played; then the falls of the gate's 40 worlds, chosen by one written definition
  (a population down to a third within two years), not by eye.
- **Cost**: the 12 games are saved with their seasons; the lever values need a replay with `recordSignals`.
- **Then**: one remedy at a time, the cheapest first, on the worlds that fell **and** on as many that did not.

### C2. Why do births go on over empty stores?

- **State**: idea.
- **Why**: 15 to 35 births a season for more than a year with nothing in store (E339).
- **Known**: by design an empty store forbids no child (`src/simulation/people/births.js`): a couple's fertility falls
  with its own hunger, from 1 at 0.41 to 0 at 0.59, and custom can hold back at most 0.6 of the births
  (`demography.births.prudence.max`), only if the family lever asks.
- **Reading**: in those seasons, the hunger of the couples who conceived and the prudence in force. Three answers are
  possible: the couples were still eating (the stores are empty but the day's food arrives), the hunger threshold is
  passed too late, or the brake was never asked for.
- **Rule**: written once C1 shows which of the three it is.
- **Then**: hunger and fertility have sources (`git show 2021dc7:STRUGGLE.md` 4.4 and 4.16); a new threshold needs one
  too. A rule that simply forbids births on empty stores was replaced once already and is not to come back unmeasured.

### C3. Too few fields sown, or sown fields left to rot?

- **State**: idea.
- **Why**: the two falls differ. In the first 60 to 70 fields were sown for 330-440 dwarves (f2on sowed 121-206
  for 470-650 in the same world); in the second 176-276 fields were sown and half, then nearly all, rotted unreaped.
- **Known**: `agriculture.sowToReap` lets a village that left corn standing sow no more than it can cut, so a bad
  harvest can lower the next sowing. Whether that is prudence or a spiral has not been read.
- **Reading**: fields by reason: not planned (the land lever), planned and not tilled, tilled and unsown for want of seed,
  held back by `sowToReap`, sown and unreaped. One table a season, adding up to the land in hand.
- **Rule**: the reason that explains more than half of the missing harvest in the year before the fall is the one to
  work on; none above half means there is no single cause and nothing is changed on this ground.

### C4. Who eats the seed, and could the colony know in time?

- **State**: idea.
- **Why**: in the last year before the first fall no seed was left (E339); sowing without seed removes every ruin of
  E316, so the seed is where a famine becomes final.
- **Known**: a colony with less than a day of food eats its seed and buys it back from the visiting merchant if the
  treasury allows (`src/simulation/land/seed_corn.js`). The seed's yield agrees with its sources (E316) and stays.
- **Reading**: the tick the seed is eaten, what else could be eaten then (herds, game, fish), the crowns in the treasury
  and when the next merchant comes.
- **Then**: possible answers with a historical footing: slaughter the herd before the seed, spend the treasury on grain
  early. Each needs its source first.

### C5. Can a famine be told a year ahead by one number?

- **State**: idea.
- **Why**: on world 2963043 the council's own rule still asked for growth at 5,036 dwarves and for full restraint only
  two years before the fall (E332). A signal a year earlier would serve the council, the policy and the spectator.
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
  family lever, and births on empty stores are P's own fault in both falls.
- **Reading**: first a reduced test on E338's 12 worlds; then the gate with 96 fresh worlds.
- **Rule**: the gate's, unchanged (E333), with a new `ai.evaluation.gate.seedRound`.
- **Cost**: 192 gate games took 68 minutes on 10 processes; 96 fresh worlds make about four times the long games.
- **Then**: a pass replaces the champion (the user's standing yes) and archives the old one.

### C7. Do hands beyond `landReach` forage while the corn stands?

- **State**: idea.
- **Why**: seen in E316 on two worlds: 14 to 36 trips an autumn by hands farther than `workPlan.landReach` (40 cells)
  from any field, at the start of the harvest.
- **Reading**: corn left standing against foraging trips in the harvest season; then the switch at 40 and at 0, paired.
- **Rule**: less corn lost with no later Age end beyond one SE.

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

### C11. Small faults to mend

- **State**: ready; no measurement, no game change.
- `experiments/challenge_probe.js` takes an unknown player's name silently (the council's is `default`), and `runPool`
  never resolves on an empty list of tasks.
- "Colony council" stays in English on the Italian screens (`src/simulation/economy/trade_risks.js`,
  `src/simulation/economy/trade_spending.js`).
- The flood's message says "0 houses" when no house was reached (`locales/*/events.json`, `flood`).

## 5. Closed checks

| Card | Closed | Answer | Row |
|---|---|---|---|
| | | none yet | |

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
| **from 2973001** | **free** |

**Saved sessions**, git-ignored, on the user's machine only (`experiments/runs/`). The cleaning of 2026-12-29 kept the
rules, the scripts, the verdicts and every trained policy, and removed the frozen copies of the game and the raw games
of closed sessions; their numbers are in `DEVELOPMENT.md`.

| Session | Holds |
|---|---|
| `2026-12-28_train` | policy P, the champion (E339-E340), its 12 look games season by season (`look/`), the gate's scorecard |
| `2026-12-27_train` | H (`H/p.json`) and the trainings L1-L4 (E331-E332) |
| `2026-12-27_deaths` | the study of the great colonies' falls and its scripts (E329) |
| `2026-12-25_reward` | f1on and f2on, the champion before P (E326-E327) |

**Tools.**

| For | Command |
|---|---|
| Whole games to the first Age end, season by season | `experiments/solidity_probe.js`, then `experiments/spec_probe.js` |
| One player's decisions and signals | `experiments/challenge_probe.js` (`recordSignals`) |
| A point change from mid-game states | `experiments/snapshot_probe.js build`, `run`, `compare` |
| A first quick exam of a change behind a switch (E341) | `npm run check:change -- <check.json>` |
| Is the game untouched? | `npm run sim:fingerprint`, `npm test` |
| The official exam | `npm run ai:scorecard` |
