# Life-sim sandbox: from terrarium to living society

Design analysis written on 2026-12-12, after the map studio (E252), at the user's request: what other sections the
game could have, and how the Classic colony could become an interesting life-sim sandbox, given that long training
runs are not affordable (the reason the user gave for setting the Seven Kingdoms aside), and whether the Seven
Kingdoms can be saved without them. It keeps the reflection discussed with the user and takes it further: the
theory behind it, what the game already holds, each proposed section in depth, how they fit together, a config
sketch, code and measurement plans, a staged order and the user's open decisions.

It started as an analysis with proposals; on 2026-12-12 the user chose the order of the sections and closed
thirteen of its fifteen decisions (sections 11 and 12); stage 1, the Annals, was built on 2026-12-13 (E277), and stage 2, the Seven Kingdoms reborn, the same day (E280). Each section becomes an open step in `DEVELOPMENT.md` when
its turn comes and is measured there with the usual protocol (rules fixed before the run, a switch off until
measured, a reduced test first, then the complete set). Glyphs, panels and map looks are shown as previews and
chosen with the user before any rendering code is written. Numbers from the game are measured (section 2) or
derived from `config.json`; a rule or target with no measured basis is marked as a design choice.

Contents:
1. Summary
2. Evidence from the game
3. Theory: what makes a life-sim sandbox interesting
4. Design principles
5. The sections, one by one
6. How the sections fit together
7. The game as the player lives it
8. Config sketch
9. Code plan
10. Measurement plan
11. Stages and order
12. Decisions for the user
13. Sources

---

## 1. Summary

- **Today the game is a terrarium.** The colony plays itself (the trained champion, else the council's rules); the
  player watches, inspects and exports. Every key observes (lens, panels, reports, exports); none changes the
  colony. The colony is also safe and rich: no extinction or famine in the reference games, 0.14-0.15 avoidable
  deaths per 100 dwarf-years, half of the able adults idle (`PROPOSALS.md` 1).
- **The material of a life-sim is already there, locked in the Event Log.** Names, clans, a lore of traits, vows and
  mottos, partners, friends, rivals, grudges, mentors, deeds, sagas, the Chronicle, memorials and a legacy across
  Ages, the Warrior League's hall of fame, the Explorers' Guild's rosters. What is missing: a family the player can
  follow (the dwarf record keeps no parents), personal goals, wants beyond survival, and any verb for the player.
- **The superfluous player.** When a trained policy runs the economy better than a person, giving the player the
  economic levers makes them either lose to the machine or do nothing it would not do. The player's role must be
  another one: the author, the patron, the ancestor. Their verbs are *expressive* (they make the colony
  *different*: whom to follow, whom to marry, what to name, what to bless, what world to found) rather than
  *optimizing* (they make it score *better*). Expressive verbs need no training.
- **Three rings keep the measured game safe.** Ring 0 is the measured Classic (changes cost a rescore and sometimes
  a training). Ring 1 is private life: systems that touch the economy only through small named factors and whose
  decisions belong to the council's rules (a rescore, no training). Ring 2 is the player and the presentation:
  choices, sandbox powers, menu sections, read-only views (no rescore, no training). The measurement tools never
  read a player's save, so nothing that lives only in a session can reach them.
- **A survey of council games sets the pace** (section 2.4).
  - Dwarves live to a median of about 6,650 ticks (22 minutes at 1x) and nearly all die of old age.
  - A generation lasts about 2,800 ticks.
  - The founders' lines interweave within a few generations, so a family must be a house name, not blood alone.
  - Morale is flat, and a life leaves 4-5 events.
  - A close family meets about 250 life moments an hour at 1x, so its choices must be made ahead in a plan, with
    cards only for the heir and the head's own union.
- **Eight sections are proposed** (section 5):
  1. **The House** (*La Casata*): follow one family across the generations, steer it with a family plan and a
     few cards at weighty moments, pass to the heir. The heart of the life-sim.
  2. **The Annals** (*Le Cronache*): a start-menu hall of every colony and Age played, with families, heroes,
     memorials and a map of each Age's end. The cheapest.
  3. **Private life** (*Vita privata*): wants beyond survival, aspirations drawn from the lore, moods with visible
     behaviour, and the idle half of the colony turned into leisure that shows on the map.
  4. **The Ancestors' Spirit** (*Lo Spirito degli Antenati*): the player as the colony's ancestor, with gifts paid in
     devotion and, in the sandbox, trials (droughts, raids, plagues) through the systems that already own them.
  5. **The Forge** (*La Forgia*): a world and rules editor in the map studio's style, saved as player scenarios
     and shared as short codes, with storytellers that set the tension.
  6. **The Merchants** (*I Mercanti*): the trade analysis of `TRADE.md`, which gives families something to grow
     rich for.
  7. **The Colony Lab** (*Il Laboratorio*, optional): the measurement tools as a toy, a batch of colonies with one
     rule changed, compared in plain words.
  8. **The Seven Kingdoms reborn** (*Le Sette Terre*): one realm among six neighbours. The player's realm is a
     whole Classic colony; the six others are abstract kingdoms of a few numbers plugged into the market and
     diplomacy already built; the player conducts the realm's diplomacy against rivals with a character.
- **The Seven Kingdoms can be saved without training.** They have had none since E180. Their cost is seven whole
  colonies to measure (a 20,000-tick world about 75 minutes) and 20 Classic settings that differ on their holds.
  With one realm and six abstract neighbours, a world costs about one Classic colony, about 2 minutes for 20,000
  ticks. The neighbours are the towns of `TRADE.md`, so the two designs share one model.
- **The order, decided by the user on 2026-12-12** (sections 11 and 12):
  1. the Annals;
  2. the Seven Kingdoms reborn, which build the abstract town;
  3. the Merchants, who reuse it and bring coin;
  4. the House;
  5. private life;
  6. the Forge;
  7. the Ancestors' Spirit;
  8. the Colony Lab, optional.

  Thirteen of the fifteen open decisions were closed the same day; two wait for their section.

## 2. Evidence from the game

### 2.1 What the player can do today

The README's controls (section *Controls*) are: pause, speed and single step; save; the legend; the dwarf sheets;
the lens and its details; the Warrior League; the Explorers' Guild; the Colony Report; the map overlays; the Event
Log and its filter; the Chronicle export; the map export. Before a game the player picks a preset or the free
colony's seed, and the options (presentation only, `src/session/preferences.js` refuses gameplay paths). Since E252
the map studio draws wallpapers and posters of any world.

None of these changes the colony. Every decision follows the chain policy, then council (`src/simulation/council/`),
then engine defaults (`AGENTS.md`, *Config-first changes*). The player has no verb.

### 2.2 The colony is safe and rich

From `PROPOSALS.md` 1 and `DEVELOPMENT.md` 2 (E186, E199, council play to the first Age end): no extinction,
famine or 20% drop; nobody hungry or thirsty; every Age ends within 40,000 ticks, the median first Age end at
18,800-19,800 ticks; 0.14-0.15 avoidable deaths per 100 dwarf-years; the colony makes 1.1-2.2 times the food it
needs; 0.50-0.65 of the able adults idle, the colony's slack (E197). Stories need adversity; `PROPOSALS.md` sections
2-4 already list ways to give it, and section 5.5 below lets the player choose how much.

### 2.3 The story material already in the game

| Where | What it holds | Used today for |
|---|---|---|
| `src/identity/dwarf_identity.js`, `clans.js` | names, surnames, clans with weighted distribution and effects | names in events and panels |
| `src/identity/dwarf_lore.js` | a deterministic lore per dwarf: trait, archetype, virtue, flaw, taboo, totem, vow, oath, motto, runes, blazon, house name and rank, saga lines | the dwarf sheet's text only |
| dwarf record (`src/state/index.js`, `people/population.js`) | age and life stage, clan, caste and role, needs, `state` (health, morale, stress, fatigue), home, partner, bond target and score, pregnancy, warrior profile | the economy; morale lifts bonding and births |
| `culture/social_drama.js` | per dwarf: friends, rivals, grudges, mentor and mentees, links, support and burden memory | incidents in the Event Log, cohesion metrics |
| `narrative/lifecycle_events.js` | founding, birth (with both parents named as actors), natural death, partnership | the Event Log, the Chronicle |
| `narrative/experience_ledger.js` | each dwarf's deeds, merged and retained by rules; biography views | the dwarf sheet |
| `narrative/story_director.js`, `story_sagas.js` | the focus of the moment with reasons; sagas grouping events into arcs | the story ribbon and the focus overlay |
| `narrative/chronicle.js`, `src/chronicle_export.js` | chapters per cycle, evidence, summaries, Markdown and JSON export | `c`, the `chronicles/` folder |
| `narrative/world_legacy.js`, `legacy_effects.js` | across Ages: cycles, identities, places, memorials, institutions, echoes, nemeses; the Builders' Guild's effects | the next Age's founders, panels |
| `culture/festivals.js`, `myths.js`, `schism.js`, `temple.js` | seasonal festivals with costs and effects, myths and traditions, doctrine schisms, the Temple of Ancestors' stages and doctrine paths, prestige | culture events, small effects |
| `conflict/warriors.js`, `guild/explorers_guild.js` | marks, vows, tournaments, champions, the hall of fame; missions, parties, rosters, ranks | the League and Guild panels |
| `conflict/world_events.js` | travelling bards, rival caravans, limited opportunities | events and timed modifiers |

What is missing for a life-sim:

- **Parents.** A newborn keeps its clan and its home, not its parents (`spawnNewborn` in `people/population.js`).
  The birth event names both parents, but the Event Log is bounded, so a family tree cannot be rebuilt once it
  rolls over. A House needs parent links in the saved dwarf record (a game version and a migration, section 9).
- **Personal goals.** The lore draws vows and archetypes, but nothing in the simulation reads them.
- **Wants beyond survival.** Needs are hunger, thirst and their kin; morale exists and matters little.
- **Possessions.** A dwarf owns nothing; a house has beds and residents.
- **A camera smaller than the colony.** The lens can follow one dwarf (`f`), the Story Director picks a focus, but
  nobody is *the player's*.

### 2.4 Lives, families and generations (scratch survey)

A read-only survey written for this analysis (a scratch script on `experiments/challenge_probe.js` `runEpisode`
hooks, nothing kept in the repository): council play of the standard game, seeds 2,800,001-2,800,002 (set D) and
2,900,001-2,900,002 (the fresh set), game 3.7.0. Three games were played to 16,000 ticks, four to the first Age
end (14,386, 15,456, 15,919 and 18,085 ticks), two more to 12,000 ticks for the lines' interweaving. In every game
12 founders, 180-700 ticks old, start the colony.

**Lives.**

- Dwarves die old. Before the Age end, 97.5-99.2% of the deaths of a game (312-603) were of old age. The age at
  death had a median of 6,610-6,740 ticks, a 10th percentile of 5,520-5,690 and a 90th percentile at the longest
  life (7,599).
- Unions come early: the median age at a first union is 850-940 ticks, a few minutes after coming of age; 72-91% of
  the adults have a partner at any sample.
- A generation lasts about 2,800 ticks. A parent's age at a birth has a median of 2,740-2,810 ticks, with a 10th
  percentile of 1,370-1,440 and a 90th percentile of 4,400-4,470. The earliest lines reach 9-10 generations in
  16,000 ticks.
- A dwarf who reaches 1,000 ticks has on average 2.2-2.3 children (median 2, 90th percentile 4-5, at most 7-8).
  There are 1,129-1,244 births in 16,000 ticks.
- Morale is flat. Among the adults it stayed at 0.74-0.75 at the 10th percentile, 0.77 at the median and 0.78-0.83
  at the top in every sample of every game: today it tells nothing about a dwarf.
- Social ties are thin: under one friend per adult (0.6-0.9), rivals and grudges at 0.1-0.3, about 1% of the adults
  with a mentor, the same four clans all game.
- A life leaves a short trace. A dwarf is named in a median of 4-5 structured events over its life (90th percentile
  11, the busiest 67-77). The commonest are births, unions, delvers' broken oaths, deaths, finished buildings,
  prospectors' finds, mentorships (220-260 a game), tournament injuries and camp trades.

**Lines.**

- The founders' lines interweave fast. By tick 12,000 a living dwarf descends from a median of 8 of the 12
  founders (10th percentile 4), and each founder is an ancestor of 41-92% of the living (two games). After a few
  generations blood alone no longer marks out a family: a House must be a name passed down (section 5.1).
- No founder's line died out before the Age end (0 of 48). Every founder had 2-4 descendants among the dwarves
  the next Age began with.

**A followed House.** For each founder, a House was followed with the rule "the eldest adult child is the heir
(else a grandchild, a sibling, any descendant)". Its close family is the head, the partner, the head's parents,
siblings, children and grandchildren, alive.

- The close family counted a median of 13 living members (90th percentile 19, at most 50).
- There were 6-7 heirs per Age.
- The eldest child is already old when it inherits: the heir's age had a median of 5,347 ticks (10th percentile
  4,153, 90th 6,178), past the start of old age (5,200). So reigns are short: a median of 1,758 ticks, about six
  minutes at 1x (10th percentile 752, 90th 6,187).

Life's moments per hour of play at 1x (18,000 ticks), over the 48 Houses:

| Circle | coming of age | unions | births | mentorships | deaths | heirs |
|---|---:|---:|---:|---:|---:|---:|
| the head alone | 1.0 | 3.4 | 8.6 | 2.4 | 7.2 | 7.2 |
| the head and its children | 11.3 | 15.6 | 67.6 | 17.3 | 8.4 | 7.2 |
| the close family | 66.5 | 62.6 | 67.6 | 42.4 | 17.7 | 7.2 |

A family's life is dense at the game's pace. The close family meets about 250 moments that could be choices every
hour at 1x, one every 15 seconds. The head alone meets about 23 (unions, births, mentorships, an heir), one every
2-3 minutes. A choice card for every moment is therefore impossible, and the House's choices must be made ahead in a
family plan (section 5.1).

### 2.5 The pace of a life

From `config.json` (`population.aging`, `population.reproduction`) and the time controls (1x runs five ticks per
second; a year is 800 ticks):

| Moment | Ticks | At 1x | At 4x |
|---|---:|---:|---:|
| a year | 800 | 2 min 40 s | 40 s |
| coming of age (`adultAge`) | 600 | 2 min | 30 s |
| first children possible (`fertileStart`) | 1,000 | 3 min 20 s | 50 s |
| last children (`fertileEnd`) | 5,000 | 16 min 40 s | 4 min 10 s |
| old age begins (`oldAgeStart`) | 5,200 | 17 min 20 s | 4 min 20 s |
| the longest life (`maxAge`) | 7,600 | 25 min 20 s | 6 min 20 s |
| a median first Age (E199) | about 19,000 | about 63 min | about 16 min |

A life lasts about 22 minutes of play at 1x (the median age at death, section 2.4), a generation about 9, and an
Age holds several generations: the pace of a family saga, fast enough that a House's choices need a plan
(section 5.1). Childhood is short, 8% of the longest
life; lengthening it would make children matter more but would change the workforce and the measured game, so the
user kept it (decision 7, section 12). At the top speeds a large colony runs slower than the nominal rate (about 6 s per 1,000
ticks at 650 dwarves, `DEVELOPMENT.md` 1).

### 2.6 What constrains the design

- **Training is costly.** Since E220 the `ai:train` loop runs cycles of about an hour that resume after an
  interruption, but a fresh cycle only starts in a long budget (`TRAINING.md`), and a rescore of the champion and
  the council takes hours. The user's budget is hours, not days. The Seven Kingdoms were set aside as too costly:
  they have had no training of their own since E180, but a 20,000-tick world costs about 75 minutes (section 5.8).
- **The measured game must stay comparable.** Every simulation change is measured with the protocol; with its
  switch off the game stays bit-identical (`npm run sim:fingerprint`).
- **The measurement tools never read a player's save.** The scorecard, the probes and the snapshot banks create
  their games from `config.json` and the scenarios (`experiments/challenge_probe.js` `runEpisode`). Whatever lives
  only in a player's session (a choice, a gift, a Forge scenario) cannot reach them.
- **The policy's inputs are fixed.** A new observation is grafted onto the champion (the graft rule of 2026-12-12);
  a new action head needs a training. New decisions should therefore go to the council's rules or to the player.

## 3. Theory: what makes a life-sim sandbox interesting

### 3.1 The superfluous player

In most colony games the player is the manager, and the fun is in managing well. Here a trained policy already
manages better than the council's rules (E214: 915 dwarves against 576 in the second half of a 20,000-tick game)
and, very likely, better than a person at the terminal. Handing the player the levers leaves two outcomes: they do
worse than the machine, or they copy it. Neither is play.

So the player needs a different role, with verbs of a different kind:

- **optimizing verbs** make the colony score better (more food, fewer deaths, a sooner Age): they belong to the
  policy and the council;
- **expressive verbs** make the colony *different* and *someone's*: whom to follow, whom a daughter marries, which
  caste a son takes, what a child is called, which village gets the rain, what world to found and how harsh, whose
  story to keep. They have no best answer, so they need no training and cannot be "solved".

This is the central idea of the document: the player becomes the colony's author and ancestor, never its
competitor.

### 3.2 A story generator

Tynan Sylvester describes RimWorld as a story generator: the game's job is not to be won but to produce stories the
player tells afterwards, and players read meaning into sparse events (apophenia), so a few well-chosen facts go a
long way. A generated story needs:

1. **characters with inner states** (traits, wants, moods, relationships);
2. **inner states that turn into visible behaviour** (a quarrel, a feast, a breakdown, a masterwork);
3. **adversity with a rhythm** of tension and release;
4. **someone watching** who cares about the characters.

NodeDwarves has the characters and remembers their deeds. It lacks visible inner states (point 2), its adversity is
mild and flat (point 3, `PROPOSALS.md`), and nobody watches in particular (point 4). Henry Jenkins's distinction
between embedded narratives (written by the designer) and emergent ones (arising from play) places the game firmly
on the emergent side: the Chronicle and the sagas are already an emergent narrative engine without a reader.

### 3.3 Autonomy, competence, relatedness

Self-determination theory, applied to games by Ryan, Rigby and Przybylski, explains a game's lasting pull by three
needs:

- **autonomy**: choices that are one's own and matter;
- **competence**: understanding and mastering what happens;
- **relatedness**: being connected to others (in a single-player game, to characters).

The game is strong on competence (the lens explains *why* something is off, the Colony Report diagnoses the
colony), weak on autonomy (no verbs) and on relatedness (700 dwarves, nobody close). The House works on relatedness
and autonomy at once; private life gives competence something new to read (why a dwarf is unhappy).

### 3.4 The software toy

Will Wright called SimCity and its successors software toys rather than games: no fixed goal, the play is in asking
"what if?" and watching the system answer. The map studio is already a toy (any world, any moment, any size). The
Forge and the Colony Lab extend the toy to the rules: found a harsh steppe with no raids and see what grows; double
the winters and see who survives.

### 3.5 A camera for attachment

At 700 dwarves nobody is anyone. Life-sims keep the cast small enough to love: a household (The Sims), a dynasty
(Crusader Kings), a handful of colonists (RimWorld). City builders with thousands of citizens (Banished, Songs of
Syx) do the opposite and are not life-sims. The game can keep its whole colony simulated and give the player a
smaller frame inside it: a family. The colony is the world; the family is the story.

### 3.6 Tension with a rhythm

Stories need setbacks, and the reference colonies rarely meet one. RimWorld lets the player choose a storyteller
(steady, gentle or erratic threats) and scales threats with the colony's wealth. Jesper Juul argues that failure is
part of why games please: a loss that the player understands invites another try. In a sandbox the player should
choose the tension, from calm to saga (the Forge's storytellers, section 5.5), while the measured game keeps its
specification.

### 3.7 Retelling closes the loop

Dwarf Fortress keeps a world's history browsable after play (legends mode), and its players write it up. A story
generator is only finished when the story can be found again: the Chronicle export does this for one Age, the map
studio for one picture. A hall of every colony, family and Age (the Annals) makes past play a collection, and a
collection invites the next game.

### 3.8 What other games taught

| Game | Lesson | Where it lands here |
|---|---|---|
| The Sims | needs, personality and aspirations drive autonomous characters; the player nudges a household | private life (5.3), the House (5.1) |
| RimWorld | a small cast with traits and mental breaks; a chosen storyteller sets the tension; wealth draws threats | private life, the Forge's storytellers (5.5), `PROPOSALS.md` 2.2 |
| Dwarf Fortress | deep individuals and history; strange moods ending in named artifacts; legends mode | private life's moods and heirlooms, the Annals (5.2) |
| Crusader Kings | the player is a dynasty, not a person; succession to the heir; a game over when no heir is left | the House's line and its end |
| Black & White, WorldBox | the player as a god with indirect powers over autonomous people | the Ancestors' Spirit (5.4) |
| Patrician | wealth from trade between towns, with routes and risk | the Merchants (`TRADE.md`) |
| SimCity, SimEarth | the simulation as a toy for "what if" | the Forge, the Colony Lab (5.7) |

## 4. Design principles

1. **Expression over optimization.** The player's verbs change who the colony is, not how well it scores. The
   economic levers stay with the policy and the council.
2. **Three rings.**

   | Ring | What | Cost of a change |
   |---|---|---|
   | 0, the measured game | the Classic as the scorecard plays it: systems, council, champion | the protocol, a rescore of the champion and the council (hours), sometimes a training |
   | 1, private life | systems that touch the economy only through small named factors in the modifier ledger, with decisions taken by the council's rules | the protocol and a rescore; no training |
   | 2, the player and the presentation | the player's choices and powers, the sandbox mark, menu sections, read-only views | contracts only: no rescore, no training |

3. **The engine's choice, the player's pick.** A player's choice replaces a choice the engine already makes, among
   the options the engine already allows (a caste with a free quota slot, a partner among bonded dwarves, a mission
   on the board). With no player the engine chooses as today, so measured games stay bit-identical.
4. **New decisions go to the council.** A life-sim system's decisions are written as council rules; a policy head
   only if the skill gap later shows it pays (then a short continuation cycle, never a fresh training).
5. **The sandbox mark.** A colony where the player used a sandbox power or a custom rule carries a mark in its save,
   on its archive card and in the Annals, for good. The mark keeps records honest; it is not a punishment.
6. **Cheap per dwarf.** Life systems run seasonally or on events, never for every dwarf every tick; their cost is
   measured (fingerprint or benchmark seconds) before they are turned on.
7. **A small frame in a whole colony.** The family is the camera; the colony stays simulated as today.
8. **Everything is retold.** Every new system writes structured events through the narrative boundaries, so the
   Event Log, the sagas, the Chronicle and the Annals tell it.
9. **The usual rules.** Config first, one switch per system, off until measured; deterministic, own random streams,
   no `Math.random`; every string in every language; previews before visuals.

## 5. The sections, one by one

### 5.1 The House (*La Casata*)

**The idea.** The player adopts one family and lives the colony through it: its births, unions, crafts, losses and
heirs, across the generations of an Age and, through the world legacy, across Ages.

**Choosing the family.** At the founding, a card per founder (name, clan, lore line, age, caste or role, partner)
and the player picks one; the free colony may also draw one. Later, any household can be adopted from the lens
(`Enter` on a dwarf, then "adopt this house"). One family at a time; changing it is allowed and recorded.

**A House is a name.** Parent links are recorded at birth (a new saved field, section 9), but blood alone cannot
mark out a family for long: by tick 12,000 a living dwarf descends from 8 of the 12 founders (section 2.4). So a
House is a name, as real dynasties were. The lore already draws house names (`HOUSE_PREFIX`, `HOUSE_SUFFIX` in
`src/identity/dwarf_lore.js`), and a child takes the house of one parent by a fixed rule (decision 4). The House's
members are the living who bear its name. The house book shows the *close family* first: the head, the partner,
the head's parents, siblings, children and grandchildren, a median of 13 dwarves in the survey.

**The head and the heir.** The head is the House's living elder by the succession rule, or the heir the player
designated. The survey shows that the rule matters. "The eldest adult child" hands the House to a dwarf already old
(a median of 5,347 ticks, past old age at 5,200), so reigns last a median of 1,758 ticks, about six minutes at 1x,
and an Age sees 6-7 heads. "The adult with the most years ahead" (the youngest adult child) should reign about
twice as long. This is an arithmetic estimate from the age at death (median 6,600-6,740 ticks) and a parent's age
at a birth (up to 4,400-4,470 at the 90th percentile), still to be measured. A designated heir takes over at once.
Without one, the adult with the most years ahead takes over (decision 3, the user's choice).

**The house book** (a panel; key to choose, `k` is free):

- the tree: generations as rows, the living in the clan's colour, the dead dimmed with their age and cause, members
  who married into another house shown at the edge;
- a card per member: age and stage, caste and work, partner, children, deeds (the experience ledger), aspiration
  (5.3), the lore's vow and motto;
- the home: the house, its level, residents, heirlooms (5.3);
- the family plan (below);
- the family's saga: its structured events in order, the chapters where the Chronicle named it.

**The camera.** The lens follows the head by default (`f` already follows a dwarf). The Story Director weighs the
House's events up (a presentation weight, never a simulation one), and the map marks the close family with a
discreet colour (preview first).

**The family plan: choices made ahead.** The survey rules out a card for every moment of a family's life: the close
family meets about 250 such moments an hour at 1x, and even the head alone about 23 (section 2.4). Instead the
player writes a standing plan in the house book, and the systems read it when a moment comes. Each plan entry
names an option the engine already allows at that moment. Where the plan says nothing, or its option is not
available at that moment, the engine chooses as today. The game never stops for the plan:

| Moment | What the plan can say | The engine's choice today | Bound |
|---|---|---|---|
| coming of age | the caste a member should take, or one to avoid | quotas with inheritance (`people/castes.js`) | only a caste with a free quota slot |
| a union | welcome or refuse a union; prefer a bonded candidate | the bond rule (`population.relationships`) | only dwarves whose bond passed the threshold; births follow the usual rules |
| a mentor offers | accept or decline for a member | the social-drama threshold | none |
| the guild calls | allow or forbid a member's missions | the guild's own pick | only when the party has room and the dwarf is eligible |
| a new village or outpost | stay together or let members move | the settlement rule | within the new village's beds |
| a child is born | the names to give, drawn from the lore's lists | the lore's name | a saved name, presentation only |
| the head dies | the designated heir | the succession rule | an adult of the House |

**Cards only for rare, weighty moments.** Only a few moments stop the game with a card (two or three options, or
the engine's choice after a few seconds by option, decision 2):
- the head dies with no designated heir alive;
- the head's own union;
- a guild call for the head or the designated heir.

From the survey: heirs come 7.2 times an hour at 1x and the head's unions 3.4 times, so under ten cards an hour,
and fewer once an heir is designated. A slower speed (0.5x) halves them.

A plan or a card can put a member at risk (a guild mission, the deep floors). That risk is the player's own and is
booked like any other death. The colony's numbers barely move: a close family is a few percent of the colony, and
every option stays inside the engine's limits.

**The end of a House.** In the survey no founder's line died out before the Age end (0 of 48), so a House ends
rarely. When it does (its last bearer dies), the player adopts a house related by marriage, or any house; the
colony never ends because a family does, and the Annals record the House's end. At an Age's end every founder in
the survey had 2-4 descendants among the dwarves the next Age began with. The House carries over when one of its
bearers is among them (the world legacy already keeps identities).

**Ring and cost.** The plan and the cards are ring 2: nothing changes without a player, because an empty plan lets
the engine choose as today. Parent links and house names are saved fields: a game version, inert for the
simulation, with the fingerprint compared with those keys ignored. No training.

**Decided** (2026-12-12, section 12):
- the cards always pause the game, with an option to let the engine choose after a few seconds (decision 2);
- the heir is the one the player designated, else the adult with the most years ahead (decision 3);
- a newborn takes the player's House when one parent bears it, else the elder parent's (decision 4);
- when the House ends, the player adopts a house related by marriage, else any house (decision 5).

Still open: whether the House is the default way to play (decision 1), decided when the House is built.

### 5.2 The Annals (*Le Cronache*)

**The idea.** A start-menu section, beside the colony archive, holding every colony and every Age ever played.

**What a colony's page holds.**

- the colony's name, world (archetype and seed), scenario, dates (real and in Ages), the sandbox mark;
- each Age: its length, the population curve (the save preview's history), the Chronicle's chapters, the champions
  and the hall of fame, nemeses, memorials, institutions;
- the families: the House the player followed with its tree, and the colony's great houses (by descendants or
  deeds);
- a map of the colony at each Age's end, drawn with the map studio's pieces (`src/render/map/map_export.js`,
  `map_frame.js`): a small picture kept beside the record, so nothing has to be replayed;
- the biographies of its notable dwarves (the experience ledger's views).

**Views** (previewed and chosen by the user on 2026-12-13):
- the hall is a timeline of every colony, each one a band of its Ages drawn as population curves on a shared scale
  of years, with the chosen Age's map, the narrator's opening and its main facts below;
- Enter opens the colony's book on that Age: the Age-end map and its numbers on the left page, the Chronicle's
  chapters on the right, the arrows turning the Ages;
- the facts are the Chronicle's event texts as the game writes them (translated); the narrator only writes each
  Age's opening from its numbers (length, peak, depth, first champion), no invented facts;
- `N` lists the Age's notable dwarves with their biographies (the experience ledger);
- `E` exports the colony's book (Markdown with the Age maps), next to the existing Chronicle export.

Families wait for the House (no parent links today).

**Storage.** `saves/annals/`, one bounded JSON record per colony, written at each Age's end and on save, from data
the session already holds. Deleting a colony asks whether to keep its page (decision 9, the user's choice). Read-only on the game.

**Ring and cost.** Ring 2: no simulation change, no training. The cheapest section; it also turns the map studio
into a keepsake of each game.

**Built** (stage 1, `DEVELOPMENT.md` E277, 2026-12-13): `startup.annals`, the hall on the start menu (`A`), the book,
the notable dwarves and the export as chosen above, the deletion's question in the colony archive. Each Age keeps the
name of the hold it founded (every Age founds its own) and the names of the dwarves its facts cite by id. The Age
maps of the exported book are drawn from the export snapshot the game already writes for its map pictures: structures,
roads and the temple on the Age's own world, without the fields and the cleared forest, which the export does not
rebuild. Left
for later sections: families (the House) and a dwarf's whole life across Ages.

### 5.3 Private life (*Vita privata*)

**The idea.** Dwarves want more than food and water, and what they feel shows. Today morale is flat (0.74-0.83
for every adult at every sample, median 0.77), an adult has under one friend, and a life leaves a median of 4-5
events (section 2.4). Private life gives each dwarf an inner state that varies and shows.

**Wants beyond survival**, scored once a season per adult from what the game already knows:

| Want | Fed by |
|---|---|
| company | partner, friends, housemates, a mentor; hurt by grudges and living alone |
| comfort | the house's level and crowding, the season, being well |
| faith | the temple's stage, festivals, myths and traditions in force |
| pride | deeds in the experience ledger, the colony's prestige, the caste's standing |

Morale, which exists, becomes their weighted sum instead of a number few things touch.

**Aspirations.** One per adult, drawn at coming of age from the lore (archetype and vow) and the caste: master a
line of work, reach a depth, win a tournament, raise three children, a house of one's own, a guild rank, see the
temple finished. Fulfilment is read from the experience ledger. A fulfilled aspiration lifts pride and writes a line
in the Chronicle; one left at death becomes an *unfinished vow*, an echo the world legacy can hand to a descendant
(a story hook across Ages).

**Leisure.** The idle adults (half of the able adults today) spend their free time where it shows: the tavern by
the brewery, the temple, fishing from the shore, carving at home, games at a festival, a walk with a friend. Leisure
feeds company, comfort and faith, and draws small activities on the map (glyphs chosen from previews). This changes
what the idle share means: from "lost work" (E197 already calls it slack) to the colony's life.

**Moods with visible behaviour**, rare and bounded:

- *inspired* (high pride and company): a masterwork, a named object kept in the house as an heirloom, a little
  prestige;
- *brooding* (low company or comfort): slower work for a season, a quarrel that social drama turns into a grudge;
- *broken* (low on every want for long): a dwarf leaves work for a season or starts a fight; never a death by
  itself.

Effects on work enter the modifier ledger as a named factor (`mood`) on gather yield, capped; quarrels go through
social drama; heirlooms are records, never hauled.

**Possessions, kept tiny.** A house has a comfort level (its upgrades) and a short list of heirlooms; nothing is
bought, carried or stored.

**Ring and cost.** Ring 1: the `mood` factor changes the economy, so the system is measured (reduced test, then the
complete set), and the champion and the council are rescored; no new observation unless the rescore asks for one
(then a graft). A seasonal pass over 700 adults is a few thousand cheap operations a year; leisure reuses the idle
wandering that already moves idle dwarves (`population.idleWander`).

### 5.4 The Ancestors' Spirit (*Lo Spirito degli Antenati*)

**The idea.** The player is the colony's ancestor, worshipped at the Temple of Ancestors, acting through gifts and
trials rather than orders. The colony stays autonomous; the player tilts its fortune.

**Devotion.** A pool filled by the temple's stage, festivals and offerings (a little beer or food set aside by the
council's rule), capped; gifts spend it. In the free sandbox it is unlimited.

**Gifts**, aimed with the lens's cursor:

| Gift | Through | Effect |
|---|---|---|
| rain on a village's fields | agriculture's growth, a named factor `ancestors` | a better harvest this season |
| a healing | health | one sick dwarf recovers |
| a calm season | the raid chance's ledger stack, factor `ancestors` | fewer raids for a season |
| a vein revealed | the resource nodes | an ore node near the cursor |
| a herd called | hunting's routes | a herd returns to a route |
| a blessing | private life's pride | one dwarf's mood lifts |
| a dream to the council | the council's levers | one lever held at a chosen value for a season |

**Trials** (sandbox only): a drought year (the climate's index), a raid now, a plague (an outbreak), a flood
season, a harsh winter. Each goes through the system that already owns it, so deaths, events and the Chronicle
follow the usual paths.

**The mark.** A trial marks the colony as sandbox; gifts within the devotion budget leave it classic (decision 6,
the user's choice). A dream to the council overrides the policy's lever for a season: acceptable because it is the player's
act, not the engine's, but it marks the colony.

**Ring and cost.** Ring 2: every effect is inert while no gift or trial is active (the fingerprint identical). No
training: the champion meets droughts and raids it has seen in training, with its usual inputs.

### 5.5 The Forge (*La Forgia*)

**The idea.** A start-menu section that founds a world of the player's making, in the map studio's style (steps
with a live preview).

**Steps.**

1. **World**: kind of world and seed, with the studio's preview (`src/runtime/scenario_preview.js`).
2. **Founding**: the caravan (founders, stores), the clans.
3. **Temper**: the climate's harshness, raids (strength, seasons, wealth drawing them), crises per Age (when
   `PROPOSALS.md` 3.1 exists), and a **storyteller**: *calm* (few threats), *classic* (the game's defaults),
   *saga* (threats rising with wealth and crises each Age, `PROPOSALS.md` 2.2, 3.1 and 4.3).
4. **Systems**: switches of the systems the player may turn off or on (fishing, patrols, the guild, ruins, the
   Underrealm's depth).
5. **Government**: the champion, the council, or the council with the House (5.1).
6. **Found**, or save as a scenario.

**Stored as player scenarios** in `saves/scenarios/`: an override block checked by `unknownOverridePaths` and
`applyConfigSets` (`src/config.js`) against a whitelist of forgeable keys with their bounds (`startup.forge.keys`),
never arbitrary paths; pinned into the colony's save as presets already are. **Shared as a short code** (the block
compressed, base64url, with a checksum), typed or pasted in the menu.

**Ring and cost.** Ring 2; a Forge colony carries a *custom* mark (not *sandbox* unless it uses sandbox rules).
No training; the champion plays custom worlds with its usual inputs, the council always can.

### 5.6 The Merchants (*I Mercanti*)

The design is `TRADE.md`: a treasury in coins, towns beyond the map's edge, caravans and ships, routes run by the
council, work for export, the merchant house's ranks. For the life-sim it adds:

- **wealth to grow**: `TRADE.md`'s stage 6 (households and wages) gives a House its own purse, so a family can rise
  as merchants (the house's ranks as a family career);
- **a hand on the routes**: in the sandbox the player may run routes by hand (`TRADE.md` decision 1); in the measured
  game the council runs them;
- **adversity that answers play**: wealth drawing raiders (`TRADE.md` stage 4).

### 5.7 The Colony Lab (*Il Laboratorio*, optional)

**The idea.** The game's strongest tool, its measurement, as a toy. From the menu: a scenario (preset or Forge), one
rule to change, how many worlds and how long; the games run headless in a child process (the studio's runner) on the
chosen seeds with and without the change, and the page shows both curves (population, deaths, the Age's end) with a
verdict in plain words. It is the protocol in miniature, for curiosity, never for promotion.

**Cost.** Ring 2; machine time is the player's: four worlds of 8,000 ticks take a few minutes on worker threads.

### 5.8 The Seven Kingdoms: one realm and six neighbours (*Le Sette Terre*)

**Training is not their problem.** The Seven Kingdoms have had no training of their own since E180: the foreign
councils' trainer, reward, observation and policy format were removed (in git at commit 31f62a1), and no learned
foreign policy had ever been promoted. Today every hold runs the Classic champion or the council at home, and the
foreign councils follow written rules (`src/modes/kingdoms/foreign_council.js`). What makes them costly and dull is
something else:

1. **Seven whole colonies to measure.** A seven-hold world grows to thousands of dwarves. An 8,000-tick world takes
   about 2 minutes, a 20,000-tick one about 75, and the full gate (48 fixed and 48 fresh worlds at 20,000 ticks)
   about 43 hours (`DEVELOPMENT.md` tuning surface, `kingdoms.evaluation`). Play itself is fine: a late world of
   1,500-1,700 dwarves runs at 143-146 world ticks a second on 7 workers (`debug/kingdoms_bench_latest.json`, an
   M4 Pro), far above the 5 of 1x.
2. **A colony left behind.** Every Classic change would have to be measured on the World map as well, so the holds
   keep their own settings (`kingdoms.colonyOverrides`). Today 20 settings differ from Classic:
   - the wells' materials are on (E179; off in Classic);
   - the hunt's death chance stays at 0.05 (0.01 in Classic since E196), and the deep raids' ward charges at 2 with
     delvers below ground still caught by surface raids (Classic: 4 charges and shelter below, E199);
   - the caves generator stands in for the geological floors;
   - these are off: forest clearing, field districts and levels, village shapes, the herds' ranges, fishing,
     coastal water, salt, the sea, raids of place, patrols, water crossings, weirs and the cartographic map.

   The holds play an older, poorer game, and the gap grows with every release.
3. **A terrarium times seven.** Trade and diplomacy run by themselves; the player watches seven colonies instead
   of one, and the rivals' rules are predictable.

**Three ways forward.**

| Way | What | Cost | Verdict |
|---|---|---|---|
| A, freeze | keep the mode as it is, no new rules, no new measurements | none | a showcase; no more interesting than today |
| B, full salvage | bring the 20 rules to the holds, measured with 8,000-tick checks (12 worlds, about 25 minutes an arm) and a cheaper gate | a tax on every Classic release; the 20,000-tick gate stays at hours | keeps the spectacle, not the player's role |
| C, one realm and six neighbours | the player's realm is a whole Classic colony; the six others are kingdoms of a few numbers | about one Classic colony | recommended |

**The recommended way: one realm among six neighbours.**

- **The realm is a whole Classic colony**, founded on the atlas site the player picks (the site picker exists),
  with every Classic rule and no override, so it never falls behind. Its map is the atlas's local crop at native
  resolution, as the holds' maps are today.
- **The six neighbours are abstract kingdoms.** Each is a handful of numbers updated every few ticks: population,
  the four traded stores and all food in store, a need per dwarf and a yield per dwarf by good, scaled by the
  season, a climate year drawn from the world seed, and the land of its atlas site (farmland, water, forest and
  rock, which the site picker already rates against a hold's needs). Growth is logistic towards what that land
  carries; empty stores bring hunger and losses. A neighbour has no dwarves, map or buildings, so it costs a few
  dozen arithmetic operations a tick, never a simulated colony. This is the lesson of `TRADE.md` (the Seven
  Kingdoms' cost came from simulating every hold).
- **The market and the diplomacy stay as they are.** The market (`market.js`, `market_core.js`), the diplomacy
  (`diplomacy.js`) and the foreign council (`foreign_council.js`) read a hold only through `src/modes/kingdoms/hold.js`:
  its population, tick, stores, reserve facts (target, season, need), food in store and vital signs, and they
  write stock changes through `setHoldStock`. A hold in a worker already lives as a summary (KingdomSummaryV1)
  with an outbox of stock changes. A neighbour that keeps that summary and applies its outbox to its own numbers
  plugs into the market without changing a line of the M3 and M5 rules. Everything built is kept:
  - the atlas, its routes and caravans;
  - barter with reserves and capacity;
  - trust, pacts, alliances, aid, contested roads and truces;
  - the scenario's blockades and plots;
  - the market's five tabs and the world report.
- **The player gets verbs.** Each round, the foreign council lists eight candidate slots for every hold with a
  mask of valid ones:
  - nothing;
  - two trade proposals;
  - accepting a trade;
  - proposing or accepting a pact;
  - asking for aid or answering a request;
  - contesting a road.

  For the realm the player picks among the valid candidates, and the rules pick when the player does not. This is
  the principle of section 4 ("the engine's choice, the player's pick"). Here the player is not superfluous: the
  rivals are written rules the player can read and outplay, not a trained champion. The realm's household economy
  stays with the champion or the council, as in a Classic game.
- **Rivals with a character, without training.** The commercial strategy games of the genre drive their rivals
  with hand-written rules and weights, not trained policies. Each neighbour gets a character, shown in the
  Diplomacy tab:
  - eager to trade (thin reserves, many offers);
  - cautious (thick reserves, few pacts);
  - proud (slow to forgive, quick to contest);
  - generous (answers aid requests).

  Each character is a set of weights on the foreign council's rules. The temperaments of E178 were judged against
  the survival gate and not adopted (their code is in the git history). In a mode built for the player's diplomacy,
  characters are judged on play: rivals that differ, behaviour the player can read, no world where a rival's rule
  starves the realm by design.
- **With the House and the Merchants.** The realm's ruling family is the House (5.1); a union with a neighbour's
  royal house could seal a pact (a later idea: the member leaves the colony, trust rises). The neighbours *are*
  `TRADE.md`'s towns beyond the map's edge, given a place on a world map, roads, a diplomacy and a character: the
  two designs share one model of an abstract town, built once. Barter first, as today; coin when `TRADE.md` stage 1
  exists.

**What is lost.** Seven real colonies living side by side, and entering another hold's map: a neighbour's view
would be its atlas crop with a drawn town, not a colony. The current mode can stay as it is, frozen (way A), so
existing world saves keep loading and nothing a player has is taken away. Whether it stays once the realm exists is
decision 13, still open.

**Decided** (2026-12-12, section 12): this way (C), built second after the Annals; the player conducts the realm's
diplomacy and the rules choose when the player is silent (decision 14); the realm's household economy is the
champion's or the council's, chosen at the founding with the champion by default (decision 10); barter first,
coin with the Merchants, who come next (decision 15).

**Cost and measurement.** Play costs about one Classic colony: about 1 s per 1,000 ticks at 110 dwarves and 6 s at
650 (`DEVELOPMENT.md` 1), so a 20,000-tick world takes about 2 minutes against 75 today. The neighbours are pure
functions of the world seed and the market's stock changes, so their contracts are books that balance, replay and
bounds. They are calibrated once against the full holds of the same sites: on the 12 reduced worlds of 8,000 ticks,
a neighbour's population and months of food should stay inside the bands of the full holds (rules fixed before the
run, a design target). The realm is judged on cheap checks: survival, vitals, trades and pacts on 12 worlds at 8,000
and 20,000 ticks, one colony each, minutes rather than hours. No training anywhere.

**Built** (2026-12-13, E280, `DEVELOPMENT.md`). The views were chosen from previews: the neighbours as banner cards
around the realm on the world map, the council hall (`c`: the round's valid moves with the rules' pick and the
player's, the neighbours as cards, a neighbour's page with its town, land, people, character, trust, pact and
dealings, the realm's dealings) and the envoy (a neighbour's offer, pact or aid request pausing the game: accept,
refuse, or leave it to the council, which answers by itself after a few seconds). The neighbours follow
`kingdoms.realm.neighbour` and the four characters above, each an order of the foreign council's rules and a reserve
scale (`kingdoms.realm.characters`, renamed *merchant*, *cautious*, *proud*, *generous*). Calibration on the 12
reduced worlds: 69 of 72 neighbours inside the full holds' bands; a realm world of 8,000 ticks in 10-18 s against
about 100 s for seven full holds. The seven-colony mode stays as the menu's second kind of world (decision 13).

## 6. How the sections fit together

```
 The Forge ──── sets the world and its temper ───────────────┐
                                                             ▼
 The colony lives (council or champion, as today) ◄── the Ancestors' Spirit: gifts and trials
        │
        ├── Private life: wants, aspirations, leisure, moods
        │
        └── The House: the family the player follows ◄── the family plan and its cards (the player's picks)
                 │            ▲
                 │            └── The Merchants: a purse to grow (TRADE.md stage 6)
                 ▼
 The Annals: every colony, Age, family and map, kept and browsable
```

The colony stays the world, simulated whole and measured as today. Private life gives its people inner states; the
House gives the player someone to follow; the family plan, the Spirit and the Forge give the player expressive verbs;
the Annals keep what happened. Around the realm, the Seven Kingdoms reborn (5.8) put six neighbours on a world map:
the Merchants' towns with roads, a diplomacy and a character, and the House on the realm's throne.

## 7. The game as the player lives it

A session at 1x (five ticks a second), with the House and private life on. Times come from the survey (section
2.4); the speeds scale them (4x is a quarter):

- **Minute 0.** A preset or a Forge world. The founders' cards: twelve young dwarves, 180-700 ticks old. The player
  picks one, names the House and writes a first plan (the founder's children to be smiths, no guild missions before
  coming of age).
- **Minutes 1-3.** The founders come of age and pair off (the first union at a median of about 900 ticks of age).
  The head's union is a card.
- **Minutes 3-10.** The first children, named from the plan's list. The house book's tree gains its second row.
  Leisure fills the evenings, and the first moods show.
- **About 9 minutes.** A generation (a parent's median age at a birth is about 2,800 ticks). From now on the close
  family counts a dozen or more dwarves, and the plan, not cards, carries most choices.
- **About 20 minutes.** The founder dies of old age (a median age at death of about 6,650 ticks). The designated
  heir takes over, or a card asks. With the eldest-child rule the heir is already old, and heads change every six
  minutes or so; with a younger heir, every quarter of an hour or so.
- **48-60 minutes.** The Age ends (14,400-18,100 ticks in the survey). The Annals draw the colony's map and write
  the House's page. The House carries over through its bearers among the next Age's first dwarves (2-4 of each
  founder's blood in the survey).

At 4x the whole Age takes 12-15 minutes. The cards pause it, so the player never misses one.

## 8. Config sketch

Every block off until measured, every value once in `config.json`. Simulation blocks use the code's camelCase keys,
menu and display blocks snake_case, as today.

```json
"family": {
  "enabled": false,
  "parentLinks": true,
  "houseName": { "rule": "player_house_then_elder_parent" },
  "heirRule": "most_years_ahead",
  "plan": {
    "enabled": false,
    "moments": ["coming_of_age", "union", "mentor", "guild_call", "new_village", "naming", "heir"]
  },
  "cards": {
    "enabled": false,
    "pause": true,
    "autoChooseSeconds": 0,
    "moments": ["heir_undesignated", "head_union", "guild_call_head"],
    "maxOptions": 3
  },
  "storyWeight": 1.5
},
"privateLife": {
  "enabled": false,
  "seasonalPass": true,
  "wants": { "company": 0.3, "comfort": 0.25, "faith": 0.2, "pride": 0.25 },
  "aspirations": { "enabled": false, "kinds": ["master", "depth", "crown", "children", "house", "guild", "temple"] },
  "leisure": { "enabled": false, "places": ["tavern", "temple", "shore", "home", "festival"] },
  "moods": { "inspiredChance": 0.02, "brooding": 0.25, "broken": 0.1, "moodFactorMin": 0.9, "moodFactorMax": 1.05 }
},
"ancestors": {
  "enabled": false,
  "devotion": { "cap": 100, "perTempleStage": 2, "perFestival": 10 },
  "gifts": { "rain": 30, "healing": 15, "calm": 40, "vein": 25, "herd": 20, "blessing": 5, "dream": 50 },
  "trials": { "enabled": false }
},
"startup": {
  "annals": { "enabled": true, "max_colonies": 200, "age_maps": true },
  "forge": { "enabled": true, "keys": { "climate.severity": [0.5, 2], "raids.chanceScale": [0, 2] } },
  "lab": { "enabled": false, "max_worlds": 8, "max_ticks": 20000 }
},
"kingdoms": {
  "realm": {
    "enabled": false,
    "neighbours": 6,
    "updateEveryTicks": 20,
    "neighbour": {
      "needPerDwarf": { "food": 0.01, "water": 0.01, "wood": 0.002, "stone": 0.001 },
      "yieldPerDwarf": { "food": 0.012, "water": 0.012, "wood": 0.003, "stone": 0.002 },
      "growthPerYear": 0.08,
      "capacityFromSite": true,
      "hungerLossPerYear": 0.15
    },
    "characters": {
      "eager": { "reserveScale": 0.7, "offerWeight": 1.5 },
      "cautious": { "reserveScale": 1.4, "pactWeight": 0.6 },
      "proud": { "trustRecovery": 0.5, "contestWeight": 1.5 },
      "generous": { "aidWeight": 1.6 }
    },
    "playerDiplomacy": true
  }
}
```

The names and numbers are placeholders for the design, not tuned values (the neighbours' rates come from the
calibration of section 5.8); the forgeable keys are examples whose real
paths are chosen when the Forge is built.

## 9. Code plan

| Piece | Where | Layer and notes |
|---|---|---|
| parent links, the line, the head, heirs | `src/simulation/people/family.js` | pure helpers over the dwarf records; the birth sets `parentIds` |
| house names | `src/simulation/people/family.js` | the name a newborn takes by the rule; members of a House |
| the family plan and its cards | `src/simulation/people/family_plan.js` | the plan's entries; for a moment, the engine's options and the plan's pick among them (none when the plan is silent); the systems ask it before their own choice, only for the House's members; the moments that raise a card |
| house book, plan page, card | `src/render/panels/house_panel.js`, `house_card.js` | read-only, the start menu's panel style |
| private life | `src/simulation/people/private_life.js` | seasonal wants, aspirations, moods; the `mood` factor through `modifier_ledger.js`; events through the narrative boundaries |
| leisure | `src/simulation/people/leisure.js` | idle adults' destinations, reusing idle wandering |
| the Spirit | `src/simulation/culture/ancestors.js` | devotion, gifts and trials through the owning systems' hooks; inert when nothing is active |
| sandbox and custom marks | `src/session/game_session.js`, `persistence.js` | a session field, shown on cards and in the Annals |
| the Annals | `src/session/annals.js`, `src/runtime/annals_menu.js`, `src/render/annals.js` | the store in `saves/annals/`, the menu section, the views |
| the Forge | `src/runtime/forge.js`, `src/session/player_scenarios.js` | the menu's steps (like `map_studio.js`), the store in `saves/scenarios/`, the share code |
| the Lab | `src/runtime/colony_lab.js` | the studio's child-process runner around `experiments/challenge_probe.js` |
| a neighbour kingdom | `src/modes/kingdoms/neighbour.js` | its numbers and their update from the site's land, the season and the world's climate; the KingdomSummaryV1 it offers `hold.js`; the market's stock changes applied to its numbers; pure, its own random stream from the world seed; shared with `TRADE.md`'s towns |
| the realm | `src/modes/kingdoms/world.js` | one Classic session with every Classic rule (no `colonyOverrides`) and the neighbours; the serial executor is enough |
| the player's diplomacy | `src/modes/kingdoms/foreign_council.js`, `src/render/kingdoms/market_panel.js` | the realm's choice among the round's valid candidates, the rules when the player is silent; actions in the Diplomacy tab |
| world saves | `src/modes/kingdoms/persistence.js` | a new schema: the realm's colony block, the market and the neighbours; schemas 1 and 2 still load for the frozen mode |
| calibration | `experiments/neighbour_calibration.js` | a neighbour against the full holds of the same sites on the reduced worlds |

**Saved state.** Parent links, chosen names, the House, wants, aspirations, heirlooms and devotion are new session
fields: each raises the game version with a migration in `MIGRATIONS` (`src/session/game_version.js`) and a new
`SESSION_SHAPE`. Dwarves saved before the parent links get none; the migration may recover parents from birth events
still in the Event Log.

**Contracts.** A suite per section: off means bit-identical (fingerprint; the House's inert fields compared with
`--ignore`), on means deterministic replay, no `Math.random`, read-only rendering, every string in every language at
three sizes, bounded storage; for the family plan, that a pick is always among the engine's options and that a game with
no player plays exactly the engine's choices.

## 10. Measurement plan

**Ring 2** (the House's choices, the Spirit, the Forge, the Annals, the Lab): contracts only. The fingerprint with
everything off and with the House on but no player stays identical.

**Ring 1** (private life): the protocol of `DEVELOPMENT.md` 3. A reduced test on mid-game snapshots
(`experiments/snapshot_probe.js`) and the solidity probe's subsets, then set D and the fresh set; the specification
S1-S4 and the avoidable rate as for any change; the champion and the council rescored; its machine cost in
fingerprint seconds.

**Life-sim measures**, read-only, new rows for the solidity probe (targets are design choices, to agree with the
user):

| Measure | What it tells | Design target |
|---|---|---|
| cards per hour of play at 1x for a followed House | whether the game stops too often | under 10, fewer with an heir designated (survey: heirs 7.2, head's unions 3.4) |
| plan entries applied per hour | whether the plan carries the choices | most of the close family's moments (survey: about 250 an hour) |
| a head's reign | whether the player lives with a head long enough | above the survey's median of 1,758 ticks with the succession rule chosen |
| events naming a member of the House over its life | whether a life's story is dense enough | above the survey's median of 4-5 |
| distinct life paths in a family (castes, lines of work, deeds) | whether lives differ | at least 3 per generation |
| aspirations fulfilled | whether goals are reachable but not certain | 30-60% |
| idle time spent as visible leisure | whether the slack has become life | most of it |
| moods: inspired, brooding, broken per 100 dwarf-years | whether moods are rare and readable | rare, never a death |
| a neighbour's population and months of food against the full holds of the same site | whether the abstract kingdoms are believable | inside the full holds' bands on the reduced worlds |
| player diplomacy picks per hour in a realm | whether the realm gives the player enough to decide | to agree with the user |
| morale's spread among adults | whether inner states vary | wider than the survey's 0.74-0.83 |

## 11. Stages and order

The order is the user's (2026-12-12):

| Stage | Content | Ring | Value | Cost | Note |
|---|---|---|---|---|---|
| 1 | the Annals | 2 | medium-high (closes the loop, keeps the studio's maps) | low | no game change; built (E277, 2026-12-13) |
| 2 | the Seven Kingdoms reborn: the abstract town (the neighbour model) and its calibration, the realm, the player's diplomacy, characters | 2 (the World map is not the measured game) | high (the World map becomes playable and cheap) | medium-high | the current mode stays frozen; barter as today; built (E280, 2026-12-13) |
| 3 | the Merchants | 1 | high | high | `TRADE.md` stages in their own order, on the abstract town of stage 2; coin enters here |
| 4 | the House, part 1: parent links, house names, the house book, the camera, heirs | 2 | high | medium | a game version for the saved fields; decision 1 settled here |
| 5 | the House, part 2: the family plan and its cards | 2 | high (the first player verbs in Classic) | medium | the plan page and the cards previewed first |
| 6 | private life: wants, aspirations, leisure, moods | 1 | high | medium-high | measured, rescored; moods may cost work, capped |
| 7 | the Forge | 2 | medium-high | medium | storytellers wait for `PROPOSALS.md` 2.2 and 3.1 |
| 8 | the Ancestors' Spirit | 2 | medium-high (sandbox play) | medium | gifts within the budget keep a colony classic |
| 9 | the Colony Lab | 2 | medium (for curious players) | low-medium | optional |

The Annals come first because they cost little, change nothing in the game and give every later section a place to
be remembered. The Seven Kingdoms reborn come next and build the abstract town once; the Merchants reuse it right
after, in the Classic colony, and bring coin to both. The House follows, then private life fills it with inner
lives, then the Forge and the Spirit give the sandbox its tools.

## 12. Decisions for the user

Asked and answered on 2026-12-12 (the user's answers in the last column), except decisions 1 and 13, which wait for
their section.

| # | Question | Options | Decision |
|---|---|---|---|
| 1 | Is the House the player's default way to play? | an option in the menu, on by default; an option, off by default; only in the sandbox | open: decided when the House is built (stage 4); recommended an option, on by default |
| 2 | Do the House's cards pause the game? | always; only at speeds above 1x; never (the engine's choice after a few seconds) | always, with an option to let the engine choose after a few seconds |
| 3 | Who is the heir? | the eldest adult (old heirs, six-minute reigns at 1x); the adult with the most years ahead; the most accomplished; always a card | the player's designation, else the adult with the most years ahead |
| 4 | How does a child take a house name? | the player's House when one parent bears it, else the elder parent's; always the elder parent's; the older house; the plan decides | the player's House when one parent bears it, else the elder parent's |
| 5 | What happens when a House ends (rare: none in the survey)? | adopt a house related by marriage; any house; the story ends | adopt a house related by marriage, else any |
| 6 | Do the Spirit's gifts keep a colony classic? | gifts within the devotion budget keep it classic; any power marks it; no mark at all | gifts within the budget keep it classic; trials and dreams mark it |
| 7 | Lengthen childhood for attachment? | keep 600 ticks; lengthen (a measured game change) | keep 600 ticks |
| 8 | May moods cost work? | yes, capped, measured; narrative only | yes, capped (the `mood` factor), measured |
| 9 | Do the Annals keep deleted colonies? | ask on deletion; always; never | ask on deletion |
| 10 | Who runs the household economy of sandbox, Forge and realm colonies? | the player's choice, the champion by default; always the champion; always the council | the player's choice at the founding, the champion by default |
| 11 | The sections' names in the game | as here; working names chosen with the previews | as here: the Annals (*Le Cronache*), the House (*La Casata*), private life (*Vita privata*), the Ancestors' Spirit (*Lo Spirito degli Antenati*), the Forge (*La Forgia*), the Merchants (*I Mercanti*), the Colony Lab (*Il Laboratorio*), the Seven Kingdoms (*Le Sette Terre*) |
| 12 | The Seven Kingdoms' future | A, freeze; B, full salvage with the 20 settings measured on the holds; C, one realm and six neighbours | C, built second; the current mode frozen until then |
| 13 | Once C exists, does the seven-colony mode stay? | frozen and playable; retired (its saves would need a loader kept) | open: C exists since E280 and the mode is kept frozen and playable ("Seven colonies" in the menu's Kind of world), as recommended, until the user decides |
| 14 | Who conducts the realm's diplomacy? | the player, the rules when silent; the rules, watched; only the player | the player, the rules when the player is silent |
| 15 | Do the neighbours barter or pay in coin? | barter first, coin with `TRADE.md` stage 1; coin from the start | barter first; coin with the Merchants, next in the order |

## 13. Sources

- Tynan Sylvester, *Designing Games: A Guide to Engineering Experiences* (O'Reilly, 2013): the game as a story
  generator, apophenia, elegance.
- Henry Jenkins, "Game Design as Narrative Architecture", in Noah Wardrip-Fruin and Pat Harrigan (eds.), *First
  Person: New Media as Story, Performance, and Game* (MIT Press, 2004): embedded and emergent narratives.
- Richard M. Ryan, C. Scott Rigby and Andrew Przybylski, "The Motivational Pull of Video Games: A
  Self-Determination Theory Approach", *Motivation and Emotion* 30 (2006); Scott Rigby and Richard M. Ryan, *Glued to
  Games: How Video Games Draw Us In and Hold Us Spellbound* (Praeger, 2011).
- Jesper Juul, *The Art of Failure: An Essay on the Pain of Playing Video Games* (MIT Press, 2013).
- Sid Meier, "Interesting Decisions", Game Developers Conference talk (2012).
- Will Wright's description of SimCity (Maxis, 1989) and its successors as software toys.
- The games named in section 3.8, as played: The Sims, RimWorld (its storytellers and wealth-scaled threats), Dwarf
  Fortress (strange moods, legends mode), Crusader Kings (dynasty and succession), Black & White and WorldBox (god
  games), Patrician, Banished and Songs of Syx.
- The game's own evidence: `PROPOSALS.md` 1; `DEVELOPMENT.md` 1-2 (E186, E197, E199, E214, E220); `config.json`
  `population.aging` and `population.reproduction`; the scratch survey of section 2.4; `TRADE.md` for the Merchants.
- The Seven Kingdoms' evidence: `DEVELOPMENT.md` open step 9, the tuning surface's `kingdoms.evaluation` row and the
  decision log (E175-E180); `kingdoms.colonyOverrides` in `config.json`; `debug/kingdoms_bench_latest.json`; the
  memory of 2026-12-06 on their machine cost (an 8,000-tick world about 2 minutes, a 20,000-tick one about 75).
