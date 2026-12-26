# NodeDwarves 🛠️

NodeDwarves is an autonomous dwarf-colony simulator drawn in characters, in your terminal or in a window of its own.
Found a hold, watch it react to shortages, raids and crises, and tune it like a tiny living lab. 🍺⛏️
Chaos, strategy, and tiny bearded logistics experts included. 🧔🧱

**v4.2.0 — Fairs and Famines** gives wealth a price. 🎪 A rich hold draws more and stronger raids and brigands to its
busiest trade road, and the towns beyond the map's edge raise tolls, go to war, starve and hold fairs; the council
sends grain to a town in famine and the town remembers it. Births no longer stall when the harvest falls just short.
v4.1.0 brought the Merchants and money: the council trades with five towns for crowns, sends caravans and ships, and
spends the treasury on the colony's upgrades (`t` for the trade panel). 💰🐫⛵ v4.0.0 brought the Annals (`A` in the start menu), the desktop app for macOS, Windows and Linux,
and cart tracks and footpaths. Earlier releases and their notes are on the
[releases page](https://github.com/Gladiak/nodeDwarves/releases).

## Screenshots 📸

![The start menu over the world map](assets/NodeDwarves_1.png)
![Founding a new hold: scenarios by difficulty, the world of the chosen seed and the founding caravan](assets/NodeDwarves_2.png)
![A colony in its seventh year on a river valley: the cartographic map, the colony dashboard and the key bar](assets/NodeDwarves_3.png)
![The Colony Report Overview: status tiles, what pulls the colony down, what holds it up and next year](assets/NodeDwarves_4.png)
![The map studio: the world step, a batch of four coasts on seeds 34-37, with the preview of the first](assets/NodeDwarves_5.png)
![A desktop wallpaper made in the map studio: a coast colony after 15 years, in its cartographic frame](assets/NodeDwarves_6.png)

## Install 📦

**The app.** Download the package for your system from the
[latest release](https://github.com/Gladiak/nodeDwarves/releases/latest): a `.dmg` for macOS (`arm64` for Apple
silicon, `x64` for Intel), an installer `.exe` for Windows x64, or an `.AppImage` for Linux x64. On macOS,
open the DMG and drag `NodeDwarves.app` to Applications. The app is signed ad hoc and macOS may ask you to approve
the first launch in **System Settings → Privacy & Security**. The Windows installer is unsigned and may show a
SmartScreen warning. On Linux, make the AppImage executable (`chmod +x`). The AppImage uses FUSE 2
(`libfuse2`, or `libfuse2t64` on Ubuntu 24.04) and can
also start with `--appimage-extract-and-run`. Where the GPU cannot draw the window, the app starts again by itself
drawing in software. 🐧

The app keeps its saves, preferences and Chronicles in your data folder (macOS
`~/Library/Application Support/NodeDwarves`, Windows `%APPDATA%\NodeDwarves`, Linux `~/.config/NodeDwarves`) and its
exported maps in your Pictures folder, under `NodeDwarves`.

**From the source.** Needs Node.js 26 (pinned in `package.json` and `.nvmrc`: `nvm use` picks it; other majors play,
but measurements and training refuse them, since their games differ in the last digit 🔢).

```bash
npm install
npm run font:install           # 🔤 once: the map's font, DejaVu Sans Mono, for your user (no admin rights)
npm start                      # ▶️ the game in this terminal

npm --prefix desktop install   # 🖥️ once: Electron, only in desktop/
npm run desktop                # the game in its window (game options too: npm run desktop -- --new --seed 101)
npm run desktop:dist           # 📦 the installable packages, in desktop/dist/out (-- --mac, --win or --linux)
```

The map draws trees `⍋`, houses `⌂`, shaded mountains `◭▲` and rounded river bends `╭╮╰╯` from DejaVu Sans Mono,
shipped in `assets/fonts/`. A program cannot pick a terminal's font: `npm run font:install` copies it into your fonts
folder and tells you where to choose it in your terminal. On a terminal without those characters, **Options** →
Map glyphs → Classic uses the DOS characters every terminal shows. The window needs none of this.

Skip the menu with `npm start -- --new`, `--seed 101`, `--scenario green_valley`, `--resume`,
`--load saves/COLONY_ID.json` or `--config /path/to/config.json`; `--ai FILE` picks a policy for a new colony.

## What happens in a hold ✨

- 🧠 **Fully autonomous**: no micromanagement. The Colony Council steers with simple fixed rules, or a trained AI
  policy (`npm run ai:play`) pulls thirteen strategic levers: how much land to break, family policy, caste quotas, reserves, hunting, research,
  sanitation, expansion and ventures.
- 🌾 **A land that feeds the colony**: fields on fertile plains with fertility, fallow and irrigation canals, tended
  in summer and reaped by all hands before the crop shatters in the autumn rain, farms whose herds climb to summer
  pastures while the valley meadows are mown for the winter's hay (a herd short of hay is slaughtered), wild herds on their ranges, hunters on the herd routes, granaries, fishing
  huts and, on the coast, a fishing hamlet whose boats sail beyond the horizon. Every stock grows back slowly and
  empties if worked too hard.
- 🍞 **Hunger is real**: sheaves must be threshed before they are bread, a part of every harvest is next year's seed,
  hungry dwarves work slowly and have fewer children, and now and then the rains rot two harvests in a row or a plague
  empties the byres. The Event Log tells when a famine begins and ends, and the map shows the weak dwarves, the
  sheaves waiting for the flail and the fields nobody could sow. A colony that stores for the bad years lives through
  them.
- 👶 **People**: lifelong castes (providers, builders, guards, delvers), experience and mentors, births that follow
  the harvests, outbreaks in crowded holds, dysentery from wells dug beside the latrines (until the colony traces it
  and moves them), a diet that needs milk, meat and fish and greens (spring scurvy unless roots and cabbages were
  gathered in autumn), research that unlocks techniques, friendships, rivalries and schisms.
- 🌦️ **A living world**: climate years with droughts and harsh winters (the elders read the omen a year ahead),
  rivers forded, lakes swum and frozen water walked, bridges over the busiest crossings, salt water on the coasts and
  wells that turn brackish.
- 🔔 **Threats of place**: raiding beasts hunt the dwarves where they work, the alarm bell sends everyone indoors and
  guards patrol the far fields in pairs; raider leaders can become named nemeses that lay siege to the hold.
- ⛏️ **The lode and the Age**: an Age ends when the colony has worked out its mountain's ore, half in the surface
  veins and the rest deep in the Underrealm, carved floor by floor in its own rock, with water, crystals, magma and
  deep raids. A panel sums up each Age, and the next hold inherits its legacy: heroes, memorials and institutions.
- 💰 **Trade and money**: a treasury in crowns, five towns beyond the map's edge whose prices follow what they lack,
  caravans on the trade roads and ships at sea (robbers and storms included), work for export, mercenaries in the
  raid seasons and a merchant house rising through seven ranks; the council keeps what the colony needs and what the
  next upgrades take. Wealth has a price: a rich hold draws more beasts and brigands to its busiest road, and the towns
  raise tolls, go to war, starve (the council may send grain for their goodwill) and hold fairs. 🎪 The council
  trades by itself; the trade panel (`t`) tells in plain words what it sells and buys today and why, how the
  treasury goes, each town's dealings with the colony and the year's books.
- 🧭 **Ventures**: the Explorers' Guild sends parties of idle dwarves on missions off the map, the Warrior League
  holds tournaments, merchants and outside camps trade, and the ruins of a lost civilization hold artifacts.
- 🏔️ **Every world its own**: twelve kinds, from a sea coast with islands to a plateau cut by canyons, with
  massifs, passes, valley woods, alpine meadows and snow lines that follow the seasons. The same seed always gives
  the same world.
- 🗺️ **A map drawn like a map**: quiet land, the sea in depth bands, rivers with their springs and falls, stippled
  cliffs, ruins, cart tracks and footpaths trodden out a step at a time, fields that change with the seasons, day and night with flickering lantern
  light, clouds drifting with the wind. **Options** switches back to the classic look.
- 📜 **Stories that really happened**: a Story Director follows the events that matter, the Event Log names who did
  what where, each dwarf keeps a biography, and every Age writes its Chronicle (`c` exports it as Markdown and JSON).
- 📊 **Readable at a glance**: the dashboard in the corner shows the season, the dwarves and the vital counters; the
  Colony Report (`h`) explains what pulls the colony down, what holds it up and what next year looks like, with marks
  that read without colour (▲ ▼ !) and a colour-blind palette.
- 🏰 **The Seven Kingdoms**: your realm, a whole colony, among six neighbouring kingdoms with a character each, on
  one World map: trade food, water, wood and stone by caravan, sign pacts, ask for aid and quarrel over roads, or
  let the council answer the envoys for you (or the original seven colonies side by side).

## The start menu 🏔️

Torch-lit gold letters over the world map: **Continue** (`c`, your latest game), **One colony** (`u`),
**The Seven Kingdoms** (`k`), **The Annals** (`a`), the **Map studio** (`m`), **Options** (`o`) and **Quit** (`q`);
Esc goes back.

- 🎲 **New colony** (`n`): the free colony or one of 23 presets grouped by difficulty (◆◇◇◇◇ to ◆◆◆◆◆), from the
  Sheltered Basin's quiet valley to The Last Hold's six survivors. Each tier is measured against the free colony on
  the same worlds, so a ◆◆◆◆◆ preset really can starve a hold. The card shows the exact world the seed founds;
  `r` rolls another.
- 💾 **Colony archive** (`l`): every save with a mini-map, its population trend, stores and season; `d` twice
  deletes one (and keeps its page in the Annals; `x` deletes the page too). Colonies autosave every 600 ticks, on
  `s` and on exit, with the previous file kept as a backup. A colony saved by an older version is upgraded when you
  load it.
- 📜 **The Annals** (`a`): every colony you played on one timeline of years, each Age as its population curve.
  ←/→ pick an Age, Enter opens the colony's book: the hold's map at the Age's end, its numbers, a narrator's opening
  and the Chronicle's facts year by year; `n` shows its notable dwarves and their deeds, `e` writes the book as
  Markdown with each Age's map as a picture (in `chronicles/books/`). Pages are written with every save and at the
  end of every Age, and stay when a save is deleted.
- ⚙️ **Options** (←/→): 🇬🇧 English or 🇮🇹 Italiano, speed, colours and theme, a colour-blind palette, weather, day and
  night, ruins, tracks and footpaths, the map's look and glyphs, autosave and the tips for new players. They never
  change the simulation.

A new colony's world is as large as your terminal; on one larger than 190×60 its rivers and its walkers' pace grow
with it, so a large valley plays like the measured one. A colony founded in the window is a 266×80 world, drawn as
finely as the start menu's map; its saves play in a terminal of at least 266×81 (a smaller one says so).

## Controls 🎮

The bottom edge of the map always shows the keys that work right now, with a `PAUSED` badge while time stands still.
Your first game opens with seven tips; press the key a tip suggests, or `Tab` to skip it.

- ⏯️ `Space` pause, `[` / `]` speed (`0.5x` to `100x`), `.` one tick
- 💾 `s` save, `Esc` close a panel (twice with none open: save and back to the menu)
- 📡 `h` Colony Report (←/→ pages, ↑/↓ scroll), `e` Event Log (`f` filter), `i` dwarves, `w` Warrior League,
  `g` Explorers' Guild, `t` trade (today, the towns with Enter for a town's prices, the books, the merchant house), `l` legend, `o` map overlays
- 🔎 `x` the lens: a cursor over the map naming the tile, what stands on it, the dwarves there and **why** something
  is off (a full house, a dry well, an untended field). Arrows move it, `Tab` jumps to the next dwarf or building,
  `f` follows a dwarf, `1`-`6` tint the map (fertility, water, forest, pasture, danger, a dwarf's way to work), `d`
  opens the details of everything on the tile
- ↕️ `↑` / `↓` the Underrealm floor in view
- 📖 `c` export the Chronicle, `m` export the map (PNG + SVG)

🖥️ **In the window** every key works as in the terminal, and more: the wheel, a trackpad pinch or `+`/`-` zoom the
map and a drag or Option with an arrow pans it (Cmd/Ctrl+`0` shows the whole world); Cmd/Ctrl with `+` and `-` size
the menus and panels; F11 toggles fullscreen. 🖱️ The mouse plays it all: click a menu entry or a key in the bar, a
report tab, a guild card or an Event Log entry (once more to open it), the map to put the lens there (again for its
details); the wheel scrolls a panel. At night the lanterns glow softly, clouds drift and the sea fades from the shore
to the deep (each in `display.desktop.effects`).

## The Seven Kingdoms 🏰

Press `k` in the start menu. **New world** founds seven holds on a 512×192 landscape: place each one on the map (the
side panel judges its farmland, water, forest and rock) or press `A` to place them all. Pick the kind of world, the
seed, the scenario (**Balanced**, **Regional crisis**, **Border dispute**, **Famine**) and the government (the
trained AI or the council).

👑 **The realm reborn** (the default kind): the first hold is your realm, a whole classic colony, and the six others
are neighbouring kingdoms, each with a character: the **merchant** trades all the time, the **cautious** keeps thick
reserves, the **proud** contests a tense road, the **generous** answers a cry for help. The world map shows them as
banner cards with their people, stores and trust. `C` opens the council hall: pick the realm's next move (a trade,
a pact, a request for aid, a contested road) or leave it to the council, browse the neighbours' cards and open a
neighbour's page with its town, land and dealings. When a neighbour sends an envoy the game pauses: `A` accepts,
`R` refuses, `D` lets the council decide. A realm world plays as fast as a single colony.

🏰 **Seven colonies**: the original mode, kept as it was. Each hold plays like a classic colony, with its own panels
(`h`, `e`, `i`, `g`, `w`); Tab moves to the next hold and Esc shows the whole world with its routes and caravans. `M` opens the market (caravans, routes, goods, diplomacy
and the chronicle of who did what to whom) and `R` the world report, a card per hold. The holds trade on their own,
come to trust each other and sign pacts, ask for aid in a famine and contest a tense road until a truce. The holds
run on worker threads, tick for tick like a single thread, and a World map saves itself every 600 world ticks.

## Maps & posters 🖼️

🎨 The **Map studio** (`m` in the start menu) makes wallpapers and posters in four steps: the **format** (phone,
desktop, 4K, A3-A1 posters or any size), the **world** (any kind or one kind, its seed, up to 16 worlds in a batch),
the **moment** (years played, season, day or night) and **create**. The preview shows the exact world the picture
will draw. Pictures come in a cartographic frame (title, compass, legend and scale) with the map's font embedded, so
they look the same on every computer. From the command line:

```bash
npm run map:screen            # 🖥️ 1920 x 1080 px
npm run map:4k                # 🖥️ 3840 x 2160 px
npm run map:poster:a3         # 🖨️ A3 landscape at 300 dpi
npm run map:export -- --resolution=1290x2796 --seed=7 --ticks=12000   # 📱 any size, a chosen world
npm run map:export -- --help  # every option: paper, dpi, rows, season, archetype, frame, language
```

## The AI 🤖

The trained policy is PPO, deterministic (two runs of the same recipe give identical weights), with a compact
reward tied to the colony's outcome: many living dwarves, few avoidable deaths, full larders and an Age ended sooner.
A challenger becomes the champion only when it ends the first Age sooner with no fewer dwarves, on fixed and then
fresh games, and never below the council.

```bash
npm run ai:bootstrap                 # once: the Python environment
npm run ai:preflight                 # ✅ is the training chain correct? (~1 min)
npm run ai:train -- --hours 3        # 🌙 unattended: train, judge, promote, repeat
npm run ai:status                    # 📒 the champion and every judged candidate, in plain words
npm run ai:rollback                  # ⏪ restore the previous champion
npm run ai:play                      # ▶️ a colony run by the champion
```

📘 The full guide, with the routine, annotated console output and the theory, is [TRAINING.md](TRAINING.md).

## Checks ⚖️

```bash
npm test                             # every contract suite, several at once
npm run bench:candidate -- --set path=value && npm run bench:diff   # an A/B against the cached baseline
npm run sim:fingerprint -- --save before.json   # then --compare before.json: bit-identical refactors
```

The `Release packages` workflow builds and tests the delivered files on both Mac architectures, Windows and Linux.
Run it manually on the selected branch to validate the packages before tagging. A matching `v*` tag push publishes
after all four platform jobs pass. Each release includes `SHA256SUMS.txt` for the four downloads. To retry a release,
run the workflow manually for the existing tag and select **Publish**. Enable **Replace packages** if the release
is already public, and **Use current packaging** to apply packaging fixes to an older tag. The Mac builds use ad-hoc
signing and need no Apple account or signing secrets.

## Documentation 📚

- [DEVELOPMENT.md](DEVELOPMENT.md): the game's specification, where it stands, the measurement protocol, open steps
  and the evidence behind every change.
- [TRAINING.md](TRAINING.md): how to train the AI.
- [REALISM.md](REALISM.md): a more lifelike colony 🌾: fouled wells, the race to the harvest, diet, daylight, floods,
  fires and wolves, staged proposals.
- [AGENTS.md](AGENTS.md): contributor and agent rules, and the full project structure.
- `config.json`: every tunable value, the single source of truth.

## Project layout 🧱

- `app.js`: the terminal entry point; the game itself is `src/runtime/game_app.js`, behind a host.
- `desktop/`: the desktop window (Electron, its own `package.json`): the main process, the game in a utility
  process, the WebGL2 cell renderer and the package builder. 🖥️
- `src/simulation/`: the colony engine by theme (`economy/`, `land/`, `people/`, `culture/`, `conflict/`, `council/`,
  `guild/`, `narrative/`); `src/state/` the world's creation and terrain; `src/session/` saves, versions and the Annals' pages.
- `src/render/`, `src/runtime/`, `src/telemetry/`: the map, panels, menus, the Annals and the Colony Report;
  `locales/` the translations.
- `src/modes/kingdoms/`, `src/render/kingdoms/`: the Seven Kingdoms (the realm reborn's neighbours, diplomacy and views included).
- `src/ai/`, `ai_server.js`, `python/`: policy inference, reward and the PPO trainer.
- `scripts/` (tests, validators, training, benchmarks, tools) and `experiments/` (measurement tools).
- `models/`: the promoted policy and the candidate registry; `assets/`: screenshots, the icon and the map's font.
- Git-ignored: `saves/`, `maps/`, `chronicles/`, `debug/`, `.cache/`, `desktop/dist/`.

## Contributing 🤝

PRs are welcome for simulation design, AI quality and the interface. Start with `AGENTS.md` for the standards and
`DEVELOPMENT.md` for the current plan and how to measure a change.

## License 📄

MIT. The map's font in `assets/fonts/` is DejaVu Sans Mono 2.37, unmodified, under its own free licence
(`assets/fonts/LICENSE`: Bitstream Vera and public domain).
