# The Lode: a new Age end for the Classic colony

Design analysis, 2026-12-10, revised the same day with the upgrade tests (section 1, E221). The user chose the
direction (the lode, section 11); the open decisions are theirs and nothing here is built yet. Measurements and evidence go to `DEVELOPMENT.md`, as for every change.

## 1. Why the Age end changes

Today an Age ends when the colony has cleared the five rooms of the ruins, found all ten artifacts, and waited
1,800 more ticks (`src/simulation/conflict/endgame.js`, `ruins.js` `allArtifactsFound`,
`endgame.minTicksAfterArtifacts`). The temple does not end the Age: its stages wait for 35% of the artifacts
(`structures.temple_of_ancestors.minArtifactCompletionRatio`).

What the measurements of 2026-12-10 say (`experiments/runs/2026-12-10_slots/`, council, game 3.7.0):

- The Age is a dungeon race with dice at the end. Over the first Age an expedition is already out 27-43% of the
  time, the readiness gate (armory level, depth, gear) blocks 20-30%, the armory is not yet built 10-16%; materials
  block the ruins 1-3% of the time. The eighth to the tenth artifact take 0-3,400 ticks of rolls, then 1,800 ticks
  of waiting (a tenth of the Age).
- The rest of the colony is beside the path: fields, houses, provisions, the guild, upgrades (but the armory's) and
  the temple do not bring the Age end closer. The temple's effects (+18.5% materials, -9% needs, +16% raid defence
  at its fourth stage) arrive at 14,000-19,500 ticks, two to four years before the Age ends.
- The Age end is a noisy measure. Even with 24 paired games a tier its SE is 550-1,000 ticks (upgrade slots on the
  complete set, set D and the fresh set). In the shadow run (16 set D games played without an Age end to 28,000
  ticks, slots on against off) the paired SE of today's Age end was 970-1,360 ticks on 8 games a tier, against 30-270
  for the population milestones (400, 600, 800 dwarves) of the same games.
- More upgrades do not make a better colony today (E221). Three arms let structure upgrades run at once on the
  same games: the upgrade slots on the complete set, then the slots leaving the next tool upgrade's and temple
  stage's materials in store (the reserve) on 16 set D games. Every arm reached the upgrade milestones sooner
  (100 levels summed 500-2,000 ticks earlier) and nothing else sooner: the slots took the materials of the tools
  (level 15 reached in 7 of 48 games instead of 45); with the reserve the tools came back (16 of 16) yet the
  second-half population over the common span still fell (-15, SE 5), the deep floors 8-10 came 1,000-2,000 ticks
  later and the temple stages 500-1,200 later. The binding cost is labour, not materials: builders on long upgrade
  jobs are workers taken from the rest, and a level bonus of a few percent does not pay them back within an Age.

## 2. The idea

A hold is founded to work its mountain. The mountain holds a lode, a finite amount of ore (iron and the rare
minerals), thin near the surface and richer in the deep floors. Every unit the colony mines out of a surface mine or
an Underrealm vein is taken from the lode. When the lode is worked out, the veins run dry, and the clan loads a
caravan for a new mountain: the Age ends and the next one begins with the caravan (the 30 founders of
`endgame.resetPopulation`, as today). It is the life of a real mining town, and the story the Age transition
already tells ("A new caravan departs to found a distant hold").

The rule is one: the Age ends when the colony has extracted a fixed share of its lode (for example 90%). No
mandatory artifacts, no wait, no last roll.

## 3. Every system feeds the lode

| System | How it brings the Age end closer |
|---|---|
| Fields, herds, fishing, wells, houses | more dwarves fed and housed, so more miners and haulers |
| Castes | the delvers' quota is the size of the mining crew |
| Mine levels | more ore per miner; with today's curve (+2% at level 2, +13% at 14, +25% at 20, for about 18,000 stone and 12,000 iron from 1 to 20) upgrades do not pay back their labour within an Age (section 1), so the curve is part of the calibration (decision 6) |
| Tools | more of every gathered resource, ore included |
| The Underrealm | the deep floors hold the richer veins (`underrealm.economy.depth_output_bonus`); going deep speeds the Age |
| Armory, Warrior League, guards | the deep floors held against deep raids, which kill delvers and stop the veins' work |
| Temple | +18.5% to iron, mithril, adamantio and mana crystals at its crown: a bet (the stone, wood and labour now, faster mining later) |
| Ruins and artifacts | optional: the Forge set adds up to +25% output to wood, stone, iron and mithril (`ruins.setBonuses.forge`), the Wardens set fights for the deep |
| Explorers' Guild | its boons cut the deaths that cost the colony workers |
| Health, raids, water crossings | every avoidable death is a worker lost, and a later Age |

The trade-offs that appear: delvers in the mines or builders on the upgrades; a mine left at level 3 working now, or
raised to level 10 to work faster later; a deep floor opened (richer veins, deep raids) or the safe shallow ones.
Whether the upgrades side of that choice is ever worth taking depends on the level curve: the lode gives the
upgrades a purpose, the curve decides whether they serve it.
Ore already counted when it was mined is not taken back when it is spent: spending iron on tools, gear or the temple
costs labour and time, not the Age's progress.

## 4. Why it is measurable

- The extraction is a sum over many dwarves and many ticks, like the population milestones that showed a paired SE
  of 30-270 ticks, against 970-1,360 for today's Age end. Fewer games give sharper verdicts.
- With the same lode on every world, a paired comparison measures only how fast the colony works it.
- The share extracted is a ladder of milestones (25, 50, 75, 100%) for the probe, the snapshot tests, the dashboard
  and the Colony Report.
- The efficiency rule of `DEVELOPMENT.md` section 3 keeps its form: an earlier Age end is better, the vetoes stay
  (extinction, famine, drops, Ages ended, second-half population), so a colony that strips its mountain by starving
  does not pass.

## 5. Mining today (facts from the code)

- Surface mines (`structures.mine`): `outputPerTick` 0.138 stone and 0.069 iron per worker, the level bonus from
  2% to 25% (exponent 2) up to level 20, rare drops from level 5 (mithril) to 12 (ironshade); a mine never runs dry.
  Mines are worked in shifts only while stone is under its target (`workPlan.stationBelowRatio`, `work_plan.js`),
  and by spare builders while the advance still needs rare minerals (`workPlan.rareMinerals`).
- Underrealm floors (`underrealm.economy`): stone, iron and rare-mineral nodes per floor (more per depth), capacities
  that regrow (`node_regen_interval` 30, `node_regen_ratio` 0.02), new veins every 400 ticks, +8% output a depth;
  the crew is placed by `underrealm.crew.placement`.
- Iron is spent on tools, upgrades, the armory's kits and gear, buildings and the temple.
- What bounds the mining rate is not known yet. The surface holds at most 2 mines of 4 miners (`maxCount`,
  `minersPerMine`); the Underrealm crew grows with the population (`underrealm.crew`: up to 28% of it below
  ground, miners 12%), but each floor holds a fixed number of nodes (5 iron nodes and one more a depth) of bounded
  capacity that regrow slowly. If the nodes bound it, the lode is a race to open the deep floors (coherent with the
  story: dig deeper for richer veins); if the crew does, it is a growth race, the narrow measure the daughter colony
  was set aside for (section 11). Stage 1 measures which, and the calibration keeps both levers alive.
- The probe does not record the ore mined today: the first stage measures it (section 9).

## 6. Design details

- **What counts as ore.** Iron at weight 1 and each rare mineral (mithril, adamantio, mana crystal, embersteel,
  ironshade) at a weight of its own; stone does not count (it is the mountain itself, quarried without end).
  Decision 1.
- **The lode's size.** A fixed number of ore units on every world (comparable worlds, decision 2), split between the
  surface and the floors by depth. The first stage counts the lode as one account; the split by layer (the surface
  veins running dry first, pushing the colony down) is a later stage.
- **The level curve.** The mine's level bonus and cost scale (`structures.mine.levelBonus*`, `upgradeCostScale`) are
  calibrated with the lode, so that raising a mine pays back within an Age for a colony that has the labour to spare
  (decision 6). The upgrade slots (`workPlan.upgradeSlots`, E221) are not part of the lode; they are judged again only
  once the curve is set.
- **The threshold.** Calibrated so the council's median first Age stays where it is today (about 18,000-19,000
  ticks), unless the user wants it shorter. Decision 3.
- **Node capacities stay.** Each node's capacity and regrowth remain the local work model; the lode is the mountain's
  total account above them.
- **The ruins** become an optional enterprise with real rewards (the set bonuses). Decision 4.
- **The temple** loses its 35% artifacts gate, which has no meaning without the artifact Age. Decision 5.
- **The council** must want the lode: today the mines stand idle once stone is at its target. A rule of its own
  (`workPlan.lodeMining`): the delvers mine in shifts whatever the stone stock, while food and water are safe.
- **The AI** does not see the lode until an observation feature is added, which changes the observation shape and
  needs a fresh training (`--fresh`). The champion is rescored on the new game first; the training is a later,
  separate step (open step 15 of `DEVELOPMENT.md` already plans the endgame and the reward on a branch of their own).
- **The player** sees the lode in the dashboard (share extracted, a bar), in the Colony Report (rate of extraction,
  the year it would run out at that rate, the share from the deep) and in the legend; the transition says the veins
  ran dry. Every new text in English and Italian.
- **The Seven Kingdoms** holds keep the local Age off (`kingdoms.colonyOverrides`): unchanged.

## 7. Config sketch

```json
"endgame": {
  "trigger": "artifacts",
  "lode": {
    "enabled": false,
    "reserve": 0,
    "endShare": 0.9,
    "weights": { "iron": 1, "mithril": 5, "adamantio": 8, "mana_crystal": 8, "embersteel": 10, "ironshade": 10 }
  }
},
"workPlan": {
  "lodeMining": { "enabled": false }
},
"structures": {
  "temple_of_ancestors": { "minArtifactCompletionRatio": 0.35 }
}
```

`endgame.trigger` `artifacts` is today's rule, byte for byte; `lode` the new one. `reserve` is set by the
calibration (section 9). The weights are a first guess, to be decided (decision 1).

## 8. Code plan

- `src/simulation/conflict/endgame.js`: the trigger as a mode (`shouldTriggerEndgameReset` asks the mode), with
  `artifacts` today's code moved behind it unchanged (fingerprint IDENTICAL).
- A new pure module, `src/simulation/economy/lode.js`: the lode's state (`state.lode`: reserve, extracted, by source
  and by depth), `addOre(state, config, resource, amount, source)` called where mined ore enters the stockpile (the
  surface mine output in `people/dwarf_actions.js`, the Underrealm gathering in `conflict/underrealm.js`), the share
  extracted and the trigger's test; RNG-free.
- `src/telemetry/telemetry.js` (the endgame readiness rows), the map inset, the Colony Report, the legend, the Age
  transition texts, `locales/en` and `locales/it`.
- `src/simulation/economy/work_plan.js`: the council's lode mining rule.
- `src/session/game_version.js`: game 3.8.0, a migration adding `state.lode`, the new `SESSION_SHAPE`.
- `experiments/solidity_probe.js`: the ore mined by source, the share-of-lode milestones, and the lode Age end
  beside today's.
- Contracts: the mode off byte for byte, the lode counted once per unit mined from every source, never above the
  reserve, the Age ending at the share, the texts in both languages, replay and save round trip.

## 9. Measurement plan

Rules fixed before any number (`DEVELOPMENT.md` section 3):

1. **Today's extraction, read-only** (no game change): the probe records the ore mined by source (surface mines,
   each floor) and tick over the first Age, on 16 set D games (about 10 minutes), with the miners at work and the
   nodes left on each floor. It gives the rate of today's colonies, a first reserve, and what bounds the rate (the
   crew, the nodes, the mines).
2. **Calibration** of `reserve` and `endShare` with the lode on, on the same 16 games (about 10 minutes a try, 2-4
   tries): the council's median first Age in today's band, every game ending its Age within 40,000 ticks. Then the
   mine's level curve (decision 6), one arm against the calibrated lode on the same games: a curve is kept only if
   the Age ends no later and the second-half population does not fall (the two rules every upgrade arm of E221
   failed).
3. **Adoption** (the lode replaces the artifacts): on the complete set (set D and the fresh set, 96 games, about
   1.5 hours for two arms) the specification is met per tier (S1-S4: Ages within 40,000, deaths, population, no
   extinction, famine or 20% drop), the hard tier stays slower than the standard, and the Age end's paired SE is
   lower than today's on the same games (the measure must be sharper, or the change has failed its purpose). The
   Age end itself is not compared with today's: the two rules end different Ages.
4. **After adoption**: the preset tiers rechecked (`experiments/preset_probe.js`, hours, to be timed), the champion
   rescored, specification S1 rewritten for the lode, then the upgrade slots (E221) judged again under the new Age.

## 10. Staged order and cost

| Stage | Work | Machine time |
|---|---|---|
| 0 | the Age end trigger as a mode (`refactor/age-end`), fingerprint IDENTICAL, `npm test` | minutes |
| 1 | the probe's ore records, today's extraction measured | about 10 minutes |
| 2 | the lode behind its switch (state, counting, trigger, council rule, texts, contracts, game 3.8.0) | contracts |
| 3 | calibration on 16 games, then the mine's level curve | 40-80 minutes |
| 4 | the complete set, adoption by section 9 | about 1.5 hours |
| 5 | preset tiers, champion rescored, specification | a few hours |
| Later | the lode split by layer, the caravan carrying part of the hold's wealth to the next Age, the lode in the AI's observation with a fresh training | many hours (training) |

## 11. Decisions

Made (the user, 2026-12-10): the Age ends when the lode is worked out, replacing the artifacts; the alternative
of a daughter colony sent when the hold is full was set aside because the land never fills in today's game (food
need over the land's potential at 85% held in 2 of 16 games, at about 26,000 ticks) and 12 months of provisions are
reached at about 6,900 ticks, so it would reduce to "reach N dwarves".

Open (the user):

1. What counts as ore, and the weights of the rare minerals (proposed: iron 1, rare minerals 5-10, stone none).
2. The lode's size: the same on every world (proposed) or from the map's mountains.
3. The Age's length: today's median (proposed) or shorter.
4. The ruins: an optional enterprise with their set bonuses (proposed) or removed from the Classic colony.
5. The temple: its 35% artifacts gate dropped (proposed) or kept.
6. The mine's level curve: recalibrated with the lode so an upgrade can pay back within an Age (proposed: a larger
   bonus at the low levels and a cheaper climb, values from the calibration), or today's curve kept.

## 12. Risks

- **A growth race.** If the crew bounds the mining rate, a larger colony mines faster and the Age rewards growth
  alone. Stage 1 says which bound holds; the floors' nodes and the mines' levels must stay levers of their own.
- **Upgrades that still do not pay.** Three upgrade arms (E221) bought levels with labour and gave nothing back
  within an Age; with today's curve the lode would not change that.
- **Orphaned content.** The ruins, the Warrior League and the guild lose their place on the Age's path; they keep a
  real reward through the mining they help (sets, the deep held, fewer deaths). Their use is reported in every run.
- **The difficulty tiers.** The hard scenarios slow the colony through deep raids and crises; whether they still end
  their Age later than the standard is a rule of section 9.
- **The council and the champion.** Without the lode mining rule the council stops the mines when stone is full;
  the champion does not see the lode until a fresh training.

## 13. What was built and measured (E224)

Built on `refactor/age-end`, every part behind a switch and off (fingerprint IDENTICAL to 3.7.0):

- `endgame.trigger` `lode` and `endgame.lode` (`src/simulation/economy/lode.js`): the weighed ore of the surface
  mines (after every output multiplier) and of the Underrealm's nodes, rare drops and prospection, booked by source
  against the reserve; the Age ends at the end share. `state.lode` exists only with the lode on.
- `workPlan.lodeMining`: with the lode and food and water safe, the mines are worked whatever the stone in store,
  built by the delvers and the spare builders, the spare builders mine, and the mines are raised first.
- B1 (`BALANCE.md`): `structures.mine.minersPerLevel` (places a level) and `maxPerVillage` (mines for every village).
- Contracts: `scripts/test/test_lode_contracts.js`. Not built yet: the lode in the dashboard, the Colony Report and
  the legend, the transition texts, game 3.8.0 and its migration.

Measured (16 set D games, council, `DEVELOPMENT.md` E224):

- **Today's ore**: 77,800 weighed units at the Age end (median), half from the deep floors. Below ground the nodes
  bind the rate (the worked floor's iron nodes under a fifth of their capacity in 82% of the samples), not the crew.
- **The lode alone** (the mining rule, today's mines): a reserve of 103,800 puts the median Age end at 19,000
  (standard 18,000, hard 22,600); more births end it later (+2,000 ticks, SE 590): labour does not count.
- **The lode with B1** (0.5 places a level, one mine a village), same reserve: the Age ends 6,450 ticks sooner (SE
  345) at the same population; fewer births end it 2,400 ticks later than the council, more births no sooner. The
  mines' places fill at the council's size, and beyond it food and water are unsafe more often, which stops the
  mining rule. The paired SE of the Age end is 345-525 ticks, against 970-1,360 for today's.
- **A new risk**: with B1 the surface gives 90-94% of the lode and the colony goes less deep (floor 4-5 against
  7-8 at 20,000 ticks).

Next, before the user's adoption:

1. **The lode split by layer**: the surface share of the reserve capped (the veins near the surface run dry first),
   so the deep floors carry the rest of the Age.
2. **The Age's length** with B1 (decision 3): today's median (a reserve near 280,000) or the shorter Age B1 gives at
   today's reserve.
3. **Capacity past the council's size**: more mines with more villages, places by level, the deep nodes by the floor's
   exploration, so more dwarves keep counting while they are fed and watered.
4. Then the player's view, game 3.8.0 and the complete set (section 9).

### 13.1 The lode split by layer and B1 below ground (E225)

- `endgame.lode.surfaceShare`: the surface veins hold that share of the reserve; once dry, the surface mines bring
  up stone only and the mining rule leaves them, so the rest of the Age is worked below ground.
- `underrealm.economy.veins.miner_pace`: a vein's face refills and the next vein is found faster with every miner on
  its floor (B1 below ground), so the deep rate grows with the crew instead of being fixed by the veins.

Measured on the same 16 games, reserve 103,800, B1 and the mining rule on, real Age ends:

- **Surface share 0.5**: the surface runs dry near 11,000 ticks, the deep floors give 44% of the lode, the colony
  reaches the ninth floor (third without layers) and the Age ends about as today (+900 standard, +1,900 hard, SE
  1,100 / 245), but births no longer count: the deep veins bind.
- **Surface share 0.3**: 6,100 ticks later than today; too long.
- **Share 0.5 with vein pace 0.1** (the candidate): the Age ends as today within one SE (-700 standard, +240 hard),
  the eighth floor, the council's births end it 1,100 ticks (SE 330) sooner than fewer births, more births no sooner
  (on the hard tier they go less deep); avoidable deaths 8 a game against 13 today, deep raid deaths halved.

Decision 3 (the Age's length) is answered by this candidate: today's length at today's reserve. Next: capacity past
the council's size (step 3 above), then the player's view, game 3.8.0 and the complete set.

### 13.2 Turned on, and what is missing (E228)

The layered lode with B1 is the default Age end on `refactor/age-end` (reserve 103,800, surface share 0.5, vein pace
0.1, the mining rule, 0.5 places a mine level, one mine a village); the World map's holds keep their rules. Missing
before a release, most important first:

1. **Saves (game 3.8.0)**: done (E229). `package.json` 3.8.0; the 3.8.0 migration keeps `trigger` `artifacts` and the
   old mine rules (no mining rule, no places by level, no mine a village, no vein pace) in colonies saved before it,
   which gain the release's other keys (latrine levels, no building on water); `SESSION_SHAPE` pinned at 3.8.0 (same
   digest: the reference game's shape did not change).
2. **The player's view**: done (E229). The dashboard's weather row ends with "Lode N%" (the way to the Age's end; the
   view and the depths give way on a narrow row, the lode stays); the Colony Report's progress block opens with the
   lode (worked out, surface veins mined or spent, the ore from below); the lens on a mine shows the lode, the surface
   veins left and, once they are spent, why the mine brings up stone; the Event Log tells when the surface veins run
   dry and, first in the new Age's log, that the lode was worked out; the first transition message speaks of the lode;
   README's Age end; English and Italian. Not done: the legend (the lode has no map symbol).
3. **The complete set** (section 9.3): done (E234): 3.8.0 against 3.7.0 green in every tier on set D and the fresh
   set (an Age as soon or sooner, more dwarves, fewer avoidable deaths, no extinction, famine or drop); its runs are
   the lode game's reference rows. The preset tiers rechecked on it (E235: six relabelled as measured);
   specification S1 needs no change (it counts any Age end).
4. **The champion**: rescored (E236). On set D it ends the Age 3,400 ticks before the council with as many dwarves
   in the second half (it works the surface veins with a larger colony and hardly goes below ground), so it stays; the
   20,000-tick gate, which plays on into the next Age, marks it down. The gate now counts the Age end (E237, on since
   E238: the long game to the first Age end, judged by the efficiency rule); before the next training the reward must
   count it too and the lode must enter the observation (fresh training; `DEVELOPMENT.md` open step 19).
5. **The ruins and the temple** (decisions 4 and 5): decided (E230, the user left them to the session). The ruins stay
   an optional enterprise: their expeditions, readiness gates and artifact set bonuses are unchanged, the Age no longer
   waits for them, and they cost about one death a game as before (0.9 against 1.1). The temple's 35% artifacts gate
   is dropped (`minArtifactCompletionRatio` 0; the World map's holds keep 0.35): the temple raises the mines' and the
   forests' output, so under the lode it is part of the work, and built at once it ends the Age sooner.
6. **The mine's level curve** (decision 6) and the rare-mineral rules of the work plan (`workPlan.rareMinerals`, Q2/Q3,
   written to finish the artifacts): to be judged again under the lode. First finding (E233): the mines raised first
   left the armory and the mithril forge behind, so the floors' champion fights (fought by the ruins' party with
   their gear) were won later and the colony went down about two floors more slowly; the advance order kept under the
   lode (`workPlan.lodeMining.upgrades` `advance`) restored the descent of 3.7.0 and ended the Age sooner on 6 games.
   The complete set (E234) held it: the Age about 1,600 ticks sooner, but 90-100 fewer dwarves in the second half and
   more deep-raid deaths, and the descent only partly back (floor +0.15 to +0.4, artifacts +0.3 to +0.8); `mines`
   stays. A descent that keeps the dwarves is still open.
7. **Capacity past the council's size** (13, step 3): more births still do not end the Age sooner beyond it.
