# Trade, money and the merchant house

Design analysis written on 2026-12-08, after the user set the Seven Kingdoms aside and asked for a Classic colony
that grows rich by trade, in the spirit of the trading games of the Hanseatic genre (buy cheap in one town, sell
dear in another, with caravans, ships, routes and risk). It covers money, prices, markets beyond the map's edge,
the colony's own caravans and ships, automatic trade routes, work for export, what wealth can buy, and, as a later
and optional layer, households with wages. It is an analysis with proposals, not a decision: a stage the user
adopts becomes an open step in `DEVELOPMENT.md` and is measured there with the usual protocol (rules fixed before
the run, a switch off until measured, a reduced test first, then the complete set). Glyphs, panels and map looks
are shown as previews and chosen with the user before any rendering code is written.

Realism is the rule for every number, as in `FISHING.md`: a mechanic starts from how pre-industrial trade worked,
with the source or the arithmetic given, and only then is scaled to the game; a rule with no real counterpart is
marked as a design choice.

Contents:
1. Summary
2. Evidence from the game
3. Evidence from the real world, and the game's scale
4. Design principles
5. The design, system by system
6. Impacts on the current game
7. Glyphs, panels and the look of the map
8. The game loop
9. Config sketch
10. Code plan
11. Measurement plan
12. Stages and order
13. Open decisions for the user
14. Sources

---

## 1. Summary

- **Today trade is a crutch for the early game.** The visiting merchant and the trade camps barter goods one for
  one (camps within 0.75-1.45 by scarcity) and only to fill a shortage below the stock targets. In three council
  games (section 2.2) the merchant made its last trade before tick 8,000 and every faction contract was settled
  before tick 2,000; afterwards the camps mostly swapped stone for wood. Once the colony is large, trade has
  nothing to do, exactly when the colony has the most to sell.
- **The colony makes far more than it uses.** At tick 14,000 the three colonies (680-820 dwarves) held 1,700-4,000
  iron, 200-3,500 stone and 2,600-5,900 rare minerals, with weapons and armour already at their caps; over 16,000
  ticks about as much food rotted as was eaten (27,800 against 26,900 in one game). Between half and two thirds of
  the able adults are idle (0.53-0.63 in the E186 reference runs, reported only since E197). The goods and the
  hands for an export trade are already there.
- **Trade outside, commune inside.** The proposal keeps the colony's planned economy (one store, the work plan, the
  levy) and adds a merchant house that trades with towns beyond the map's edge for money. This avoids the two
  failures of an internal market (poverty killing dwarves next to a full granary, and a labour market replacing the
  tuned work plan) and follows the lesson of Dwarf Fortress, whose in-fortress economy (wages, rent, coins hauled
  around) was switched off while its caravan trade stayed.
- **Money is a number.** A treasury in coins, books of income and expense by kind, no coin objects to haul. One
  coin is about a silver penny; one food is worth about 20 coins at home in an ordinary year (section 3.2).
- **Profit comes from distance, scarcity and risk.** Five to eight abstract towns beyond the map, each with its own
  goods, stocks and prices that rise steeply in shortage (Gregory King's law) and fall when flooded. Land carriage
  costs many times sea carriage (Diocletian's Edict: sea 1, river about 5, land 28-56). Bandits, storms and the
  seasons take their share. A town is a few numbers a day, never a simulated colony, so it costs almost no machine
  time (the Seven Kingdoms' cost came from simulating every hold).
- **Wealth must buy something that matters, within bounds.** Grain in a drought (trade as insurance), materials,
  mercenaries for a season of raids, commissions for the temple and landmarks, the guild's missions. Whether money
  may buy what ends an Age (rare minerals, artifacts) is a decision for the user (section 13).
- **The colony's mines are its Sweden and its salt pans its Lueneburg.** Iron, stone, beer, cured fish and salt are
  the natural exports; grain, cloth, wine and spices the natural imports. Sea trade waits for the boats of the
  `salt-sea` branch; land caravans do not.
- **Eight stages**, each its own measured change (section 12): (0) a price thermometer, read-only; (1) money, the
  treasury and the towns, with the merchant and camps trading for coin; (2) the colony's caravans, the trading post
  and automatic routes run by the council; (3) export work and what money buys; (4) wealth with consequences;
  (5) the player's routes or a policy lever; (6) households and wages (optional); (7) coins on the World map
  (later). With every switch off the game stays bit-identical.

## 2. Evidence from the game

### 2.1 How trade works today

| System | File | What it does | Price |
|---|---|---|---|
| Visiting merchant | `src/simulation/economy/merchant.js` | arrives every 160-200 ticks, stays 20, up to 10 trades among the four stocked goods; takes the one furthest below its target and gives one above its reserve (never food or water), only while something is below target | `merchant.tradeRate` 1:1, times world-event and camp modifiers; the trade governor's `reserveRatioBias` moves its reserve (0.55-0.9) |
| Rare food | `src/simulation/economy/food_trade.js` | food and water offered on 17% of the chances only, at 3 times the price (V13, so the colony feeds itself) | `trade.rareFood.priceMultiplier` 3 |
| Trade camps | `src/simulation/conflict/external_camps.js` | a camp of a faction trades every 28 ticks; a caravan (up to 5 on the map) carries the colony's side away and brings the other back, and may be intercepted on the way (0.004 a step, more under raider pressure) | `1 + 0.35 x scarcity - 0.2 x surplus - 0.15 x reputation`, clamped to 0.75-1.45; reserve floors 0.75-0.8 |
| Contracts | `src/simulation/economy/contracts.js` | factions ask for wood, stone, iron or beer within 200 ticks; rewards in materials and, at high reputation, rare minerals; production and war buffs | reputation -1..1 |
| Raider tribute | `src/simulation/conflict/external_camps.js` | a raider camp demands tribute every 88 ticks (16 wood, 12 stone, 8 beer); refusing raises its hostility, and with it skirmish losses and raid deaths | goods |
| World map market | `src/modes/kingdoms/market.js`, `trade_route.js` | barter of food, water, wood and stone between holds over routes, caravans, blockades, pacts (the Seven Kingdoms only) | lots within `maxPriceRatio` |

There is no money, no price list, no market the colony goes to, and no goods made for sale: every trade is a swap
of the four stocked goods (food, water, wood, stone) triggered by a shortage.

### 2.2 What the colony makes, keeps and trades (scratch survey)

Three council games of the standard game (seeds 2,800,001-2,800,003, the first three of set D), sampled every 2,000
ticks to tick 16,000 (68-106 s each on this machine). The colony of 2,800,001 ended its Age between ticks 14,000
and 16,000, so its 16,000 row is the new Age; the table uses tick 14,000.

| At tick 14,000 | 2,800,001 | 2,800,002 | 2,800,003 |
|---|---:|---:|---:|
| Dwarves | 697 | 822 | 678 |
| Fresh food / provisions | 481 / 1,798 | 1,467 / 1,834 | 21 / 1,496 |
| Water / beer | 995 / 1 | 982 / 1 | 1,094 / 4 |
| Wood / stone | 400 / 211 | 303 / 3,460 | 252 / 2,627 |
| Iron | 1,714 | 3,998 | 3,597 |
| Rare minerals (seven kinds) | 2,558 | 5,917 | 4,897 |
| Weapons / armour (all tiers) | 96 / 96 | 89 / 89 | 93 / 93 |
| Merchant trades so far (last one before tick) | 10 (2,000) | 140 (8,000) | 57 (4,000) |
| Camp deals so far | 393 | 294 | 396 |
| Camps: wood out / in | 2,316 / 1,846 | 1,073 / 1,934 | 1,575 / 2,350 |
| Camps: stone out / in | 3,057 / 1,386 | 3,020 / 677 | 3,877 / 941 |
| Camps: food in / water in | 177 / 89 | 75 / 114 | 155 / 76 |
| Contracts settled (all before tick 2,000) | 37 | 41 | 42 |

Food books to tick 16,000 (production ledger; 2,800,001 left out, its books reset with the Age):

| | 2,800,002 | 2,800,003 |
|---|---:|---:|
| Grown by fields / farms | 46,477 / 18,037 | 34,210 / 9,567 |
| Eaten | 26,926 | 22,124 |
| Rotted (fresh food spoilage) | 27,842 | 13,561 |
| Turned into provisions | 4,228 | 5,233 |
| Beer brewed / drunk | 3,706 / 3,510 | 10,572 / 9,739 |
| Food bought from the merchant / camps | 428 / 75 | 64 / 168 |

What it shows:

1. **Metal, stone and rare minerals pile up.** Iron grows by 350-800 a year from tick 10,000 (2,800,002: 1,157 at
   10,000, 5,321 at 16,000); the armory's tiers are full, so nothing uses it. The rare minerals are needed only for
   the ten artifacts and the forges, and thousands are left over.
2. **Food is grown at about twice the need and half of it rots.** Food that rots cannot be sold either: export food
   must first be cured (provisions, cured fish), which is work the idle hands could do.
3. **Water and beer are tight.** Drink is near the need (sufficiency about 1.0, FISHING.md 1), beer is drunk as it
   is brewed. Neither is a natural export; water is too heavy to carry anyway (1 water is about a tonne).
4. **Trade dies out as the colony grows.** The merchant and the contracts only answer shortages; the camps keep
   trading, but swap stone for wood with no price that would tell them it is a loss.
5. **There is slack.** Idle 0.53-0.63 of the able adults (E186) and a stone and iron surplus mean that
   work for export takes nothing from the colony's survival, if it comes last in the work plan.

### 2.3 Hooks the design can use

- `src/simulation/guild/explorers_guild.js`, `guild_effects.js` and `src/render/guild/`: parties of idle adults sent
  off the map with a three-phase trip (out, there, back), recall by the levy or short stores, points and seven
  ranks, timed boons, a board of cards, profiles with a route map. The merchant house's caravans, ranks and panel
  follow the same pattern.
- `src/simulation/economy/seafaring.js`: jetties, boats with crews of three, trips beyond the map's edge
  (`offshoreTravelTicks`), loss risk by weather cut by the lighthouse and experience, boat wear; the sea-trade ship
  is a bigger boat on the same rules.
- `src/simulation/conflict/external_camps.js`: factions, reputation, trade camps with caravans that can be
  intercepted (a chance per step raised by raider pressure), raider camps with influence radii and tribute; the
  towns beyond the map can be the factions' home towns, and the interception rule is the model for robbery on the
  colony's own roads.
- `src/simulation/economy/production_ledger.js`: books by source and use; new sources and uses `trade` (imports and
  exports) and a money book beside it.
- `src/simulation/modifier_ledger.js`: named factors (`mercenaries` on raid deaths, `market` on a good's price,
  `toll`), never inline multipliers.
- `src/simulation/economy/v2_tasks.js` and `work_plan.js`: loading, curing for export and crafting as provider tasks
  at the lowest priority; the work plan's order is where export work enters.
- `src/simulation/people/castes.js`, `knowledge.js`: a `trade` line of experience (better prices, fewer losses) and
  techniques (bookkeeping, coinage, navigation).
- `src/simulation/land/climate.js`: the seeded climate index; a drought at home raises grain prices abroad too
  (towns nearby share the weather, distant ones less).
- `src/modes/kingdoms/trade_route.js`, `src/render/kingdoms/market_panel.js`, `panel_kit.js`: route costs, trip bars,
  the market's tabs and chronicle, reusable for a Classic trade panel.
- `src/simulation/council/council_levers.js`, `ai.levers.definitions`, `ai.governors.trade`: a `trade` lever filled
  by the council by rule, like `hunting.intensity`; the policy's heads unchanged at first.
- `src/simulation/random_streams.js`: the trade system draws from its own stream.
- `PROPOSALS.md` 2.2 (raids drawn by wealth): a treasury is visible wealth.

### 2.4 What other games taught

- **Dwarf Fortress** had an in-fortress economy (personal accounts, wages, rent for rooms, food and goods bought
  with coins, the 40d version) and switched it off; the wiki lists it as inactive today. Coins were physical
  objects the dwarves hauled around, and they slowed the game. Trade with visiting caravans stayed and still works.
  Lesson: keep money a number, start from trade with the outside, leave a per-dwarf economy for last.
- **The Hanseatic trading genre** (Patrician III and its kind) shows what makes trade a game: price differences
  between towns, prices that respond to what you sell, trips that take time, convoys and pirates, warehouses in other
  towns (the Kontor), automatic routes with buy and sell limits, and a rank that grows with the house's wealth. The
  design below borrows these mechanics of the genre, never a game's towns, names or look.

## 3. Evidence from the real world, and the game's scale

### 3.1 Facts

- **Prices of staples swing hard with supply.** Gregory King's law (King, published by Davenant in 1699): a harvest
  short by 10, 20, 30, 40 and 50% raises the price of grain by about 30, 80, 160, 280 and 450%. Demand for bread is
  inelastic, so a small shortage makes a large price. In the Great Famine of 1315-1317 English wheat reached several
  times its ordinary price (Jordan).
- **Land carriage is dear, water carriage cheap.** In Diocletian's Price Edict (301) the cost of carrying a load by
  sea, river and land stands at about 1 : 4.9 : 28-56 (Duncan-Jones); A.H.M. Jones read it as a wagon of wheat
  doubling its price over about 300 miles. Medieval carts made 20-30 km a day, pack trains somewhat more, ships
  50-150 km a day. Bulk goods (grain, salt, timber, iron) travelled by water wherever they could.
- **The Hanseatic trade** (Dollinger): Lueneburg salt went through Luebeck to the herring fisheries of Scania, where
  the herring was salted in barrels; the Baltic sent grain, timber, pitch, furs and wax west; Flanders sent cloth
  east; Hamburg exported beer by the shipload; Sweden exported iron (osmund) and copper. A merchant house kept
  agents and warehouses (Kontore) in other towns and sent goods in convoys against pirates.
- **Ships.** A large cog carried on the order of 100 t; smaller coasters and river boats 10-30 t.
- **Money and prices around 1300** (England, the best measured case; Clark): the silver penny weighed about 1.4 g; an
  unskilled labourer earned about 1-1.5 pence a day; wheat cost about 5-6 shillings (60-72 pence) a quarter (about
  218 kg) in an ordinary year.
- **Merchants' margins paid for risk and time**: goods bought at one fair were sold at another months later, cargo
  was lost to storms and robbers, tolls were paid at every bridge and town. (Qualitative; the game's rates are
  design choices calibrated by measurement.)

### 3.2 The game's scale (derived)

| Game quantity | Real equivalent | Reasoning |
|---|---|---|
| 1 tick | about 11 hours | 800 ticks a year (FISHING.md 3.2) |
| 1 food | about 63 kg of grain | FISHING.md 3.2 |
| 1 coin | about a silver penny | design choice anchored on the 1300 prices |
| Price of 1 food at home, ordinary year | about 20 coins | 63 kg is 0.29 of a quarter of wheat; 0.29 x 60-72 pence = 17-21 |
| A dwarf's half-day of unskilled work | about 0.75 coin | 1-1.5 pence a day |
| A dwarf's food for a year | about 78 coins | 3.9 food a year |
| A pack animal | about 2 food (120 kg) | design scale |
| A cart | 8-15 food (0.5-1 t) | design scale |
| A sea trading boat | 150-450 food (10-30 t) | a coaster, not a great cog |
| Land travel | about 12 km a tick | 25 km a day |
| A town 60 km away by land | about 5 ticks each way | a market town |
| A port 500 km away by sea | about 8-10 ticks each way | 100 km a day |

Other goods' home prices (wood, stone, iron, beer, provisions, cured fish, salt, rare minerals) have no direct
anchor in the game's units: stage 0 measures them as the work a unit costs the colony (dwarf-ticks per unit, from
the gathering and crafting times) times 0.75 coin, a labour-cost price that the market then moves.

### 3.3 What trade could earn (derived, rough)

With the survey's surplus, a colony of 700 dwarves could sell each year several hundred iron and stone, part of
its thousands of rare minerals and some hundreds of cured food. What that is worth depends on the labour-cost
prices stage 0 measures; for scale, the same colony's food for a year is worth about 55,000 coins (700 x 78). The
design keeps trade a supplement and an insurance, not the colony's living, unless the user wants more: the size of
the trade is set by the towns' demand and purses (section 5.3), not by the colony's stocks.

## 4. Design principles

1. **Realism first.** Every rate starts from a real value (section 3) scaled to the game; a rule with no real
   counterpart is marked as a design choice.
2. **Trade outside, commune inside.** The colony's store, work plan and levy stay as they are; money lives in a
   treasury and changes hands only across the map's edge (and with visitors). A per-dwarf economy is a later,
   optional stage.
3. **Money is a number.** No coin objects, no hauling; books of income and expense by kind.
4. **Prices come from scarcity.** At home from stock against target and the ledger's flows; abroad from each town's
   stock against its demand, with King's law for staples and gentler curves for other goods.
5. **Markets have limits.** Each town buys within its yearly purse and its demand; flooding a market drops the price.
   No good has an endless buyer, so wealth cannot run away.
6. **Distance and risk make the profit.** Carriage costs by land, river and sea, tolls, robbery and storms; the
   seasons close roads and seas.
7. **Sources and sinks balance.** Money enters by sales and leaves by purchases, wages of carriers, upkeep, tolls,
   tribute, mercenaries and losses; there is no mint at first.
8. **Survival comes first.** Export work comes last in the work plan; food and water are never sold below their
   reserve; imports of food are allowed and welcome.
9. **Every death counts.** Caravan and crew deaths join the avoidable causes (`AVOIDABLE_CAUSES`), held to hunting's
   level or below.
10. **Measured, switched, deterministic.** Each stage behind its own switch, off until measured (the fingerprint
    identical when off), its own random stream, named factors in the modifier ledger, no `Math.random`.
11. **Cheap.** Towns are abstract (a few numbers updated every few ticks), caravans are like guild parties; no
    simulation of another colony.
12. **Previews before visuals.** Caravan and trading-post glyphs, the trade panel and map effects are rendered as
    previews and chosen with the user first.

## 5. The design, system by system

### 5.1 Price thermometer (stage 0, read-only)

A home price for every good, computed from the stock against its target, the production ledger's supply and use
over the last year, and the labour cost of a unit (section 3.2). It is shown in the Colony Report (Economy page),
the lens and a first version of the trade panel, and changes nothing in the simulation. It answers whether prices
make sense (cheap iron, dear drink, food dear before the harvest and cheap after it) before money exists, and it
gives the later stages their home prices. Its state is a write-only measurement block (`sim_fingerprint --ignore`).

### 5.2 Money and the treasury (stage 1)

- `state.treasury`: coins, plus books by kind (sales, purchases, carriers' wages, tolls, losses, tribute,
  mercenaries, commissions) per year, like the production ledger.
- A founding purse (a design choice, about a year of the founders' food, some 2,500 coins).
- The treasury is never negative; a purchase that cannot be paid does not happen. No loans at first.
- No mint at first: the colony's silver and gold do not exist in the game, and coining the fantasy minerals would
  create money from nothing. A mint (coining rare minerals at a fixed rate with a yearly cap) is a later choice.

### 5.3 The towns beyond the map (stage 1)

Five to eight towns per world, drawn from the world's seed (pure, like the world profile):

- name, the side of the map they lie beyond and the way there (road, river, sea), distance in ticks;
- size (purse per year and demand), and what it makes and lacks by its land: a forest town has cheap timber, a
  plains town cheap grain, a port cheap fish and salt, a mountain town cheap stone and iron (and is the colony's
  rival seller);
- for each good a stock, a demand per tick, a production per tick and a price
  `p = base x curve(stock / demand-target)`, King's law for staples (grain, provisions, beer), a gentler curve for
  materials, a thin market for rare minerals (few buyers, the price halves with every few units sold);
- stocks drift back towards their own balance every few ticks; seasons (harvest, winter), the climate index and
  events (a famine, a siege, a fair, a war) move them;
- a buy-sell spread (the town buys at about 85-90% of what it sells for);
- reputation per town (from the factions' reputation where a faction lives there), moving the spread.

Cost: a town is about 10 goods x 4 numbers, updated every 10 ticks; eight towns are negligible next to a tick of
600 dwarves.

### 5.4 The merchant and the camps trade for coin (stage 1)

- The visiting merchant buys what the colony has above its reserve and sells what it lacks, at the nearest town's
  prices minus his margin, paid in coin; the rare-food rule stays (food and water seldom offered, dear).
- Trade camps likewise, at their faction's town's prices, with reputation moving the spread.
- Contracts pay in coin and reputation; rare-mineral rewards stay as they are (or become coin, a decision).
- With money off, today's barter runs unchanged.

This alone ends the stone-for-wood churn (a trade at a loss is no longer taken) and gives the late game a merchant
who buys the iron and stone surplus.

### 5.5 The trading post, caravans and ships (stage 2)

- **The trading post** (a new structure, one per colony at first, by the main road at the village's edge): the
  warehouse of goods awaiting a caravan and the house's office. Built like a granary (cost in wood and stone).
- **Caravans** of carriers (idle able adults, like guild parties, never guards, providers or elders) with pack
  animals or carts: capacity per carrier and per animal, a trip of three phases (out, at market, back) shown on a
  trip bar, the carriers off the map and counted at work. Pack animals come from the farms' herds where there are
  herds (a design choice; otherwise bought).
- **Ships** (with the `salt-sea` boats): a larger trading boat built at a jetty, crew of three to five, the
  seafaring risk model (storms, the lighthouse, experience), longer and cheaper trips to the ports.
- **Risk**: robbery on roads, higher within a raider camp's influence and lower with an escort of guards (who then
  are away); storms at sea; carriers and crews may die (`trade`, avoidable), cargo may be lost.
- **Seasons**: winter closes the passes and the sea to some towns; spring and autumn fairs raise demand.
- **Recall**: like the guild, caravans are not sent while the levy is on or stores are short, and the carriers come
  home on the levy.

### 5.6 Automatic routes (stage 2)

As in the genre: a route is a list of towns, and for each town and good an order (sell while the colony's stock is
above X and the price is at least P; buy while the stock is below Y and the price is at most Q). The council fills
the routes by rule: sell the surplus above the reserve where the net price (after carriage, tolls and risk) is
best, buy what is short where it is cheapest, send a caravan when the expected profit beats its cost. The routes
are visible in the trade panel; a later stage lets the player edit them (decision 1) or a policy lever set their
boldness.

### 5.7 Work for export (stage 3)

- Export goods: cut stone, iron bars and tools (the workshop and the armory beyond their caps), beer (the brewery
  beyond the drink reserve), provisions and cured fish, salt (with `salt-sea`), timber.
- Export work is the lowest tier of the work plan: after the levy, houses, water works, construction, the mines and
  brewing for the reserve, so only idle hands take it.
- A `trade` line of experience for carriers and traders (better prices, fewer losses); techniques (bookkeeping,
  navigation) in `knowledge.js`.

### 5.8 What money buys (stage 3)

- **Imports**: materials and food when short, at the towns' prices; grain bought in a drought is trade as
  insurance, which serves "every life counts".
- **Mercenaries** for a season (coins per season): a factor `mercenaries` on surface-raid deaths, without taking
  guards from the colony.
- **Commissions**: stone and craftsmen bought for the temple and the landmarks (faster stages).
- **The guild**: missions supplied for longer trips.
- **Not by default**: rare minerals and artifacts (decision 2), immigrants (decision 6).

### 5.9 The merchant house's ranks (stage 3)

Like the guild: seven ranks earned by trade (profit and volume over the Age), each unlocking something: a second
caravan, a warehouse in a town (a Kontor: goods wait there for a good price), better spreads, ships, an escort
right, a seat in the council (the house's voice in the trade lever). The rank is shown in the dashboard and the
report, and the Chronicle tells the house's story.

### 5.10 Wealth with consequences (stage 4)

- Raids drawn by wealth (`PROPOSALS.md` 2.2): the treasury and the stores per dwarf raise raid chance and strength
  through a named factor; mercenaries, towers and a smaller treasury answer it.
- Robbers on the busiest road, tolls raised by a town, an embargo during a war, a town's famine asking for grain
  (selling it earns reputation, refusing loses it), fairs.
- Events through `secondary_events.js`, the Event Log, the story ribbon and the Chronicle, translated in
  `locales/*/events.json`.

### 5.11 Households and wages (stage 6, optional, later)

The life-simulation layer: households (the existing families and raised houses) receive wages for their work, buy
comfort, beer, better houses and crafted goods at a home market, and pass their wealth to their heirs (clans and
lineages exist). Its risks are the ones Dwarf Fortress met, plus two of this game's own: poverty against
specification S2 and S4 (nobody may starve next to a full granary: food and water stay communal, a safety net), and
a labour market against the tuned work plan. It needs things worth wanting beyond survival, or wealth only piles
up. It comes only after stages 1-4 are measured, and only if the user wants it.

### 5.12 The World map (stage 7, later)

The Seven Kingdoms' barter could use coins and the towns' prices; its holds keep every trade switch off
(`kingdoms.colonyOverrides`) until measured there with `kingdoms_eval` (8,000 ticks for cost).
`LIFE_SIM.md` 5.8 (2026-12-12) proposes another World map: one whole Classic realm among six abstract neighbours,
which are this analysis's towns beyond the map's edge given a place, roads, a diplomacy and a character; the two
designs would share one model of an abstract town.

## 6. Impacts on the current game

The user asked for this section in particular: what each part changes in the game as it is (v3.5.0), what can go
wrong and how the design answers.

| Area | What changes | Risk | Answer |
|---|---|---|---|
| Food | imports in shortage; cured food sold above the reserve | selling food lowers the winter reserve; buying food lets the fields shrink | food never sold below the reserve floors (as the camps' 0.78 today); the fields' plan ignores imports; food sufficiency measured (section 11) |
| Water and beer | none sold; beer exported only above the drink reserve | thirst on coasts and in droughts | water never traded (a tonne a unit), beer only above the drink reserve (`consumption.beerReserveBase`, `beerReservePerCapita`) |
| Materials (wood, stone, iron) | the surplus sold; shortages bought | the camps' churn and the merchant's 1:1 rate change today's early game | stage 1 measured on its own; early-game trades kept at least as useful as today (a price, not a swap) |
| Rare minerals and the Age | could be sold (thin market) or bought | buying them would shorten the Age and skip the Underrealm and ruins play; selling thousands would make the colony absurdly rich | thin markets; buying off by default (decision 2); the Age end reported with its cause |
| Work and idle | export work, carriers, traders | builders, providers or guards taken from vital work | export work last in the work plan, carriers only from idle able adults, recalled by the levy; idle reported (it should fall) |
| Population and births | imports and wealth raise prosperity | a larger colony costs machine time (alarm at 15,000 dwarf-years) | prosperity reads stores, not coins, at first; dwarf-years watched |
| Avoidable deaths | new cause `trade` (robbery, storms) | more deaths, specification S2 | caps like hunting's (death chance per trip about 0.01 or less), escorts, the lighthouse; the avoidable rate not up beyond one SE |
| Raids | stage 4 ties raids to wealth; mercenaries lower deaths | more raids in rich colonies | measured as its own stage, after stages 1-3 |
| Merchant, camps, contracts | priced trade in coin; contracts paid in coin | today's tuning of these systems (E-rows of the archive) | barter kept when money is off; stage 1 judged against today's early game |
| Work plan and council | a new lowest tier; a `trade` lever filled by rule | the levy and the order of works disturbed | export after everything; the council's rule fixed before measuring |
| AI policy | the game it plays changes; at first it sees no new features | the champion may play worse in the new game | observation unchanged in stages 0-4 (no fresh training), champion and council rescored; a trade lever or new features later need a fresh training (decision 1) |
| Saves | new state: treasury, towns, caravans, routes, ranks | old saves | game version bump, migration (empty treasury, towns drawn from the seed), `SESSION_SHAPE` pinned |
| World map | none at first | holds diverge from Classic | every switch off in `kingdoms.colonyOverrides` |
| Performance | towns every 10 ticks, caravans like guild parties | none expected | timed in the reduced test (ticks per second within 2%) |
| Determinism | trade's own random stream | replay | contracts: replay, off = fingerprint IDENTICAL |
| Interface | trade panel (`t`), dashboard row (treasury), report rows, lens, legend, events | layout at 80x24, translations | panels tested at 80x24, 120x40, 180x56 in English and Italian |
| Fishing and salt | salt and cured fish become exports; sea trade uses the boats | depends on the `salt-sea` switches, still off | land trade first; sea trade after the fishing stages are measured |

Net effect on the game's feel: the late game, today a long wait for the last artifacts with half the adults idle,
gets something to do and to watch (caravans leaving, prices moving, a house rising in rank), without touching the
survival economy that the specification protects.

## 7. Glyphs, panels and the look of the map

Previews first; these are proposals.

- **Caravans** leaving and entering the map's edge along roads, drawn as a short column like the wild herds'
  (carriers and animals), in a colour apart from the merchant's and the camps' caravans.
- **The trading post**: a CP437 glyph of its own (checked by `test_map_clarity.js`: no two map symbols share one).
- **Ships** at sea like the fishing boats, larger, on a lane to the map's edge.
- **The trade panel** (`t`, free today; `m` is the map export): tabs Towns (prices, stocks, distance, reputation),
  Routes (orders, caravans on trip bars), Books (the treasury's income and expense, a sparkline), House (rank,
  Kontore, history). Built from `panel_kit.js` and the guild's visuals, in the start menu's look.
- **Dashboard**: one row, treasury and the year's balance. **Colony Report**: Economy page rows (treasury, trade
  balance, imports of food, exports) with a status and one sentence each. **Lens**: the trading post's details.
  **Legend**: the new glyphs. All strings in `locales/en` and `locales/it`.

## 8. The game loop

### 8.1 The year

- Spring: roads open, the spring fair; grain dear before the harvest.
- Summer: the sailing season; stone and timber in demand for building.
- Autumn: harvest, grain cheap, the autumn fair; salt and cured fish in demand before winter.
- Winter: passes and the sea close for some towns; provisions dear; caravans home.

### 8.2 Every few ticks

The towns' stocks drift and their prices update; the council reviews the routes; a caravan leaves when the expected
profit beats its cost and the colony can spare the hands; caravans on the road advance, meet their risks, trade on
arrival and come home; the books record every coin.

### 8.3 The loop of decisions

What to make for sale with the idle hands, where to sell it, what to buy and when, how much to keep in the treasury
against a bad year, whether to pay mercenaries or an escort, whether to answer a town's famine. The council takes
them by rule; the player watches, and later (decision 1) may take the routes over.

## 9. Config sketch

Every block off until measured; names and values are proposals to be fixed with the user.

```json
{
  "trade": {
    "rareFood": { "enabled": true, "resources": ["food", "water"], "offerChance": 0.17, "priceMultiplier": 3 },
    "prices": { "enabled": false, "wagePerTick": 0.75, "base": { "food": 20 }, "updateEvery": 10, "kingLaw": true },
    "money": { "enabled": false, "startPurse": 2500, "mint": { "enabled": false } },
    "towns": { "count": { "min": 5, "max": 8 }, "updateEvery": 10, "spread": 0.12, "purseYearPerSize": 20000,
      "curve": { "staple": "king", "material": 1.0, "rare": { "halfEvery": 5 } } },
    "merchantCoin": { "enabled": false, "margin": 0.15 },
    "caravans": { "enabled": false, "maxActive": 1, "perCarrier": 1, "perAnimal": 2, "kmPerTick": 12,
      "robbery": { "base": 0.002, "raiderInfluence": 3, "escortFactor": 0.4 }, "deathChance": 0.01 },
    "ships": { "enabled": false, "capacity": 300, "crew": 4 },
    "routes": { "enabled": false, "reserveMargin": 0.25 },
    "export": { "enabled": false, "goods": ["stone", "iron", "provisions", "beer", "salt"] },
    "spending": { "enabled": false, "mercenaries": { "perSeason": 400, "factor": 0.7 }, "rareMinerals": false },
    "house": { "enabled": false, "ranks": 7 },
    "wealthRaids": { "enabled": false },
    "households": { "enabled": false }
  },
  "structures": { "trading_post": { "maxCount": 1, "buildTicks": 80, "buildCost": { "wood": 20, "stone": 20 } } }
}
```

## 10. Code plan

| Area | Files | What |
|---|---|---|
| Prices | new `src/simulation/economy/prices.js` | home prices from stock, target, ledger and labour cost; pure |
| Money | new `src/simulation/economy/treasury.js` | the treasury and its books |
| Towns | new `src/simulation/economy/towns.js` | towns from the world seed, stocks, curves, drift, seasons, events; pure where possible |
| Trade | `merchant.js`, `external_camps.js`, `contracts.js`, `food_trade.js` | priced trade in coin behind `trade.merchantCoin`, barter kept when off |
| Caravans and routes | new `src/simulation/economy/caravans.js`, `trade_routes.js` | trips (the guild's pattern), risk, routes and the council's rule; ships through `seafaring.js` |
| Work | `work_plan.js`, `v2_tasks.js`, `structures.js` | the export tier, loading and crafting tasks, the trading post |
| People | `castes.js`, `knowledge.js`, `src/ai/outcome_reward.js` | the `trade` line, techniques, the `trade` avoidable cause |
| Ledgers | `production_ledger.js`, `modifier_ledger.js` | `trade` sources and uses; factors `mercenaries`, `market`, `toll`, `wealth` |
| Council | `council_levers.js`, `ai.levers.definitions` | a `trade` lever filled by rule |
| Narrative | `secondary_events.js`, `locales/*/events.json` | caravan, fair, famine, robbery, rank events |
| Render | new `src/render/trade/trade_panel.js`, `src/render/map/caravan_view.js`; `map_inset_panel.js`, `telemetry/colony_report.js`, lens, legend, `app.js` (`t`) | as section 7 |
| i18n | `locales/en`, `locales/it` | every new string in both |
| Saves | `src/session/game_version.js` | version bump, migration, `SESSION_SHAPE` |
| World map | `kingdoms.colonyOverrides` | every switch off |
| Tests | new `scripts/test/test_trade_contracts.js`; core, save, lens, legend, i18n, map clarity suites | books balance to the coin, treasury never negative, towns pure on the seed, replay, thin markets, off = fingerprint IDENTICAL, panels at three sizes in both languages |
| Probes | `experiments/solidity_probe.js` (a `trade` block per game), `experiments/trade_survey.js` from the scratch survey of 2.2 | measurement |

## 11. Measurement plan

Rules are proposals here; the real ones are fixed in `DEVELOPMENT.md` before each run.

- **Identity.** Each switch off: `sim_fingerprint` IDENTICAL. Stage 0 on: IDENTICAL with `--ignore` on its
  write-only block.
- **Reduced test first**: set D every 4th game (12 games) to the first Age end, council, paired; then the complete
  set (set D and the fresh set, 48 games each) only for a promising stage; the champion and the council rescored
  after an adopted stage.
- **Stage 0**, judged by reading: prices in the right order (iron and stone cheap in rich colonies, food dear before
  the harvest and in droughts, drink dear on coasts).
- **Stages 1-3**, promising when: S1-S4 kept on each tier; the avoidable rate not up beyond one SE; trade deaths at
  most 1 a game on average; Ages ended not fewer; artifacts not lower; food sufficiency not down (imports may not
  replace fields) and months of food in store not down; idle reported (expected to fall); the treasury bounded (no
  game with its treasury growing faster than its population for the last two years of the Age, the books balanced
  to the coin); trade income per dwarf and the share of food imported reported; ticks per second within 2%.
- **Stage 4**, promising when: raids per game up at most as planned, the avoidable rate not up beyond one SE,
  mercenaries bought in the rich games.
- **Time.** A complete set takes about two hours, a reduced run less; each stage's runs are timed on one game first
  and announced with an estimate.

## 12. Stages and order

| Stage | Content | Value | Cost | Note |
|---|---|---|---|---|
| 0 | price thermometer, read-only | medium (tells whether prices work) | low | no game change |
| 1 | money, treasury, towns; merchant, camps and contracts in coin | high (ends the churn, a late-game buyer) | medium | game change in every colony |
| 2 | trading post, caravans, automatic routes by the council, trade panel | high (the genre's core loop) | high | previews of caravans and panel first |
| 3 | export work, what money buys, the house's ranks | high | medium | idle hands at work |
| 4 | wealth with consequences: raids, robbers, tolls, fairs, famines | medium | medium | `PROPOSALS.md` 2.2 folded in |
| 5 | the player's routes (or a policy trade lever) | high for play | medium-high | decision 1; a policy lever needs a fresh training |
| 6 | households and wages | the life simulation | very high | optional, last |
| 7 | coins on the World map | low now | medium | the Seven Kingdoms are set aside |

Sea trade enters stage 2 once the `salt-sea` boats are measured; before it, stage 2 is land caravans only. The
`salt-sea` branch is best merged first, so salt and cured fish exist as goods.

### 12.1 The build order the user chose (2026-12-13)

The user chose from previews (made outside the game on a played coast colony, seed 2,800,001 at tick 10,155): the
trade panel's **Markets** tab as a ledger table (towns by goods, green where a sale pays, ▲ wanted and ▼ plentiful,
the home prices as a row, the selected town in detail below), **both** map looks (a caravan of carriers and pack
animals with a trading ship at sea, and carts on the trade roads marked in gold with signposts on the map frame's
edge naming each town and its days), and **both** the **Books** tab (treasury tiles with a sparkline, income and
expense by kind, the ledger, plain-language rows) and the **House** tab (the house's seven ranks, the bars to the
next one, its Kontore and its story). The stages are built in their order, each behind a switch of its own; stage 1
was measured alone on the reduced set (three steps, E281), then the user asked (2026-12-13) to finish stages 2 and 3
and judge all three with one complete test, every switch off against every switch on:

1. **Stage 1** (stages 0 and 1 together): the home prices, the treasury, the towns beyond the map's edge, the
   visiting merchant and the trade camps trading for coin at their towns' prices, the trade panel on `t` with the
   Markets and Books tabs, the treasury row on the dashboard and the Colony Report's rows. Behind `trade.money`.
2. **Stage 2**: the trading post, the colony's caravans and ships on the map (both looks), the routes the council
   runs, the Routes tab. Behind `trade.caravans` (`caravans.js`, `trade_roads.js`, `render/map/trade_view.js`).
3. **Stage 3**: export work, what money buys (rare minerals at ruinous prices included, decision 2), the house's
   ranks and the House tab. Behind `trade.export`, `trade.spending` and `trade.house` (`trade_export.js`,
   `trade_spending.js`, `mercenaries.js`, `merchant_house.js`, `render/trade/trade_tabs.js`). Left for later: the
   commissions, the guild's supplies and a trade line of experience for the carriers (open step 21).

The complete test failed (E281): the treasury piled up crowns, the council sold the iron and stone the mines' next
levels needed, and provisions sold below the store the births read cost dwarves. The fix round (E283) keeps what the
next upgrades take before any sale (`trade.money.keep.upgrades`, `upgrade_needs.js`), keeps two years of provisions
and buys provisions below a year and fresh food below six months, spends the treasury on what the next upgrades lack
(`trade.spending.upgrades`, rare ores at four times their price), holds the caravans while a raider camp makes the
roads unsafe (`dispatch.maxRobbery`), lets highwaymen take goods but no lives (`robbery.deathsNeedRaiders`) and keeps
export work out of the raid seasons (`trade.export.raidSeasons`). Its complete test passed every rule but one by a
hair (the avoidable rate up 0.007 per 100 dwarf-years, SE 0.006, carried by one stalled colony). The user adopted it
as the evidence stands on 2026-12-14: the five switches are on since game 4.1.0 (off on the World map's holds).

4. **Stage 4** (E285, the user's choices of 2026-12-14: both parts, behind two switches, judged by one complete test;
   raids more often and stronger, within a cap; a famine answered by the council's rule): `trade.wealthRaids`, the
   treasury and the stores at base prices per dwarf above 300 crowns raising the surface raids' chance and the beasts'
   number (the named factor `wealth`, each up to twice at the cap, `wealth.js`), and brigands settling for two seasons
   on the road the caravans walked most (`trade_risks.js`, their robbery added by `caravans.js`); `trade.townEvents`,
   a town raising its toll, a war's embargo closing it, a famine cutting its makers and calling for grain (the council
   sends a lot of provisions from what it may sell at the base price for the town's goodwill, which narrows its spread,
   and refusing costs a little), fairs in spring and autumn when a town wants more and pays more; the Markets tab's days
   column and the town's detail show the event and goodwill, the Routes tab the brigands. Its complete test (96 games)
   raised the surface raids 1.13 times with 0.4 more raid deaths a game and the avoidable rate unchanged (-0.006,
   SE 0.006), but the Age ended 191 ticks later (SE 116, all of it in the hard scenarios) with 2.6 fewer dwarves over
   the common span (SE 1.8), past two rules fixed before the run; the user adopted it as the evidence stands
   (2026-12-14): both switches on.

## 13. Open decisions for the user

Decided by the user on 2026-12-13: 1, 2, 3 and 8, and on 2026-12-14: 5 (the column "Decided"); the others stay open.

| # | Question | Options | Recommended | Decided |
|---|---|---|---|---|
| 1 | Who runs the trade? | the council by rule, watched by the player; the player from the start (a trade panel with orders); the policy | the council first (measurable, no fresh training), the player's route editor as stage 5 | the council |
| 2 | May money buy what ends an Age (rare minerals, artifacts)? | no; yes at ruinous prices; yes | no: the Age is earned in the Underrealm and the ruins | yes, at ruinous prices (stage 3; under the lode the Age ends with the ore mined, so bought minerals do not end it) |
| 3 | May food be sold? | never; cured food above the reserve; any food above the reserve | cured food above the reserve | cured food (provisions) above the reserve |
| 4 | How do caravans carry? | carriers only; pack animals from the herds; bought animals | carriers and pack animals from the herds where there are herds | open |
| 5 | Does wealth draw raiders? | yes (stage 4); no | yes, measured as its own stage | yes, more often and stronger, within a cap (stage 4, built in E285 with the towns' events; a famine's call answered by the council's rule) |
| 6 | May money buy immigrants? | no; yes (craftsmen joining) | not at first: growth comes from births | open |
| 7 | Households and wages, ever? | later (stage 6); never | decide after stage 3 | open |
| 8 | The coin's name? | crowns, marks, thalers, other | to choose (the Warrior League already has "marks") | crowns (*corone*) |

## 14. Sources

- Charles Davenant, *An Essay upon the Probable Methods of Making a People Gainers in the Balance of Trade* (1699),
  reporting Gregory King's table of harvest shortfalls and grain prices.
- Richard Duncan-Jones, *The Economy of the Roman Empire: Quantitative Studies* (Cambridge, 1974; 2nd ed. 1982):
  transport costs in Diocletian's Price Edict.
- A.H.M. Jones, *The Later Roman Empire, 284-602* (Oxford, 1964): the wagon of wheat and its price over distance.
- Philippe Dollinger, *The German Hansa* (English translation, London, 1970): the Hanseatic trade, its goods,
  Kontore and convoys.
- Gregory Clark, "The long march of history: farm wages, population, and economic growth, England 1209-1869",
  *Economic History Review* 60 (2007): wages and prices around 1300.
- William Chester Jordan, *The Great Famine: Northern Europe in the Early Fourteenth Century* (Princeton, 1996).
- Dwarf Fortress Wiki: [40d: Rent](https://dwarffortresswiki.org/index.php/40d:Rent),
  [40d: Coin](https://dwarffortresswiki.org/index.php/40d:Coin),
  [Currency](https://dwarffortresswiki.org/Currency),
  [v0.31 Talk: Dwarven economy](https://www.dwarffortresswiki.org/index.php/v0.31_Talk:Dwarven_economy).
- The game's own evidence: the scratch survey of section 2.2 (three council games, seeds 2,800,001-2,800,003,
  16,000 ticks); `DEVELOPMENT.md` section 2 and E186, E197, E199 for idle; `FISHING.md` 3.2 for the game's scale.
