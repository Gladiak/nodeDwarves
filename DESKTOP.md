# NodeDwarves Desktop: a native window for the game (solution B)

Status: plan, 2026-12-12. The user chose to go straight to solution B of the desktop evaluation: an Electron
application that draws the game itself, cell by cell, on the GPU, instead of a terminal inside a window (solution A)
or a terminal-only fix (solution C). This document is the plan: what B is, what the game looks like today, the target
architecture, the steps in order with what "done" means for each, the flow every step follows, the risks, the
measurements and the decisions still open. Steps adopted from it become open steps in `DEVELOPMENT.md` (step 20) and
their results evidence rows there.

## 1. What solution B is, and why

A fullscreen terminal already uses the whole screen; what a terminal cannot do is draw the map and the panels at
different sizes, move a camera over the map, use the mouse well, guarantee the font, or show light and weather as
smooth pixels. Solution B gives the game its own window that receives the frame as cells (a character, a
foreground, a background, a few flags) in two layers, the map and the interface, and draws them with WebGL:

- the map layer is the world, drawn at any zoom and panned with a camera, filling the screen;
- the interface layer (dashboard, key bar, ribbon, panels, menus) keeps its own readable size on top;
- the font travels with the app (DejaVu Sans Mono, `display.font`), and box lines, blocks and the stippled rock's
  Braille dots are drawn as geometry, seamless and exact at any zoom;
- the mouse points at cells (the lens on hover, clicks on panels, wheel zoom, drag to pan);
- the terminal game stays first-class: the same code renders both, and every terminal frame stays byte for byte
  what it is today until a change is chosen and measured.

The simulation is untouched by every step: B is presentation and input only.

## 2. Where the game stands today (measured 2026-12-12)

- **The world is as large as the terminal at founding.** `display.autoSize` is on with no cap (`maxWidth` and
  `maxHeight` 0): `buildRuntime` (`src/runtime.js`) makes the grid the terminal minus the frame, and the world is
  founded on that grid. A resize keeps the world (`display.resize.reflow_world` false). A smaller font therefore
  founds a larger world, not a larger map.
- **The measured game is 190x60** (`display.width`, `display.height`, the headless fallback): a grid of 188x58 cells,
  of which the dashboard's 40x8 corner is carved out of the playable area (`mapInset.reserveSimulationSpace`; the
  playable area scales the world's resources in `src/state/index.js`). Any other size is a different game.
- **A frame is a string.** `renderFrame` (`src/render/index.js`) fills a grid of cells, each a short ANSI string
  (`applyColor`: code, glyph, reset), draws the map overlays (cartography, night, weather, lens tints), then builds
  each panel as an object (lines of text with colour spans) and pastes it into the grid, and finally joins the rows
  with the frame's borders and the key bar. At 190x60 a frame is 343 KB of text and takes 19 ms; at 300x90, 779 KB
  and 31 ms (seed 17, tick 400, this machine).
- **Input and output.** `app.js` writes frames to `process.stdout`, reads raw keys from `process.stdin` and sizes the
  game from the terminal; it keeps the session in module globals. The start menu (`src/runtime/start_menu.js`) and
  the Seven Kingdoms loop (`src/modes/kingdoms/launch.js`) already take `input` and `output` streams. The keys the
  game understands are plain characters plus `\r`, `\t`, `\x7f`, the arrows `\x1b[A-D`, Shift+arrows `\x1b[1;2A-D`,
  Shift+Tab `\x1b[Z` and Home `\x1b[H`, `\x1b[1~`, `\x1b[7~`.
- **The ANSI parser exists.** The map export (`scripts/tools/export_map.js`, `parseAnsiLines`) already turns the
  game's ANSI frames into cells with colours and backgrounds, and pins glyphs a fallback font draws.
- **The in-game map export** starts `export_map.js` as a child process, which drives a headless Chromium through
  puppeteer.

## 3. Target architecture

```mermaid
flowchart LR
  subgraph Main["Electron main process"]
    W["BrowserWindow (fullscreen)"]
    B["IPC broker, files, app menu"]
  end
  subgraph Host["Utility process: game host (Node)"]
    G["the game: sessions, simulation, Seven Kingdoms pool"]
    R["renderers -> Screen (map layer + UI layer)"]
    D["desktop host: frames out, input in, size"]
  end
  subgraph View["Renderer process (Chromium)"]
    GL["WebGL2 cell renderer: map layer with camera, UI layer"]
    AT["glyph atlas + procedural glyphs"]
    IN["input: keys -> key strings, mouse -> cells"]
  end
  G --> R --> D -- "frame: typed arrays (transferred)" --> GL
  AT --> GL
  IN -- "keys, mouse, viewport size" --> D --> G
  W --- View
  B --- Host
```

- **Main process**: creates the window (fullscreen, no chrome), the app menu (fullscreen, zoom, quit), starts the
  game host and connects it to the window with a `MessagePort`. It holds no game logic.
- **Game host** (Electron `utilityProcess`, a Node process): runs the game exactly as the terminal does, through a
  desktop host instead of stdin/stdout. The simulation, saves, the Seven Kingdoms worker pool and the map export
  live here; a slow simulation tick never blocks drawing.
- **Renderer process**: draws frames and reads input. It never imports game code, so a page script can never
  change the game.
- **A frame** crosses as typed arrays (transferred, not copied): per layer `width`, `height` and, per cell, a code
  point (`Uint32Array`), a foreground and a background (`Uint32Array` RGBA) and flags (`Uint8Array`: bold, reverse,
  dim, transparent background). A full 188x58 map layer is about 140 KB, less than half of today's ANSI frame, with
  no text to parse.
- **Camera moves are GPU-only**: zooming and panning redraw the last frame with a new transform, at 60 frames a
  second, without asking the game for a frame.

## 4. The screen model

One model serves both outputs, so the terminal and the window can never drift apart:

- `src/render/screen.js` (new): a `Screen` of `width` x `height` cells with `put(x, y, glyph, fg, bg, flags)`,
  `blit`, row access, and `toAnsi()`, the terminal serializer that writes exactly today's bytes (the same codes in the
  same order, a reset after each coloured run as `applyColor` does).
- Colours stay ANSI codes in `config.json` (the themes, the palettes, the tests measure them); the screen decodes
  them once per code into RGBA for the window (`foregroundRgb` in `src/render/colors.js` already does it for the
  tests) and keeps the original code for `toAnsi()`.
- **Layers**: the map layer has the world's size and world coordinates; the UI layer has the window's UI grid
  (window pixels divided by the UI cell size) and screen coordinates, with a transparent background where nothing is
  drawn. In the terminal the UI grid equals the map grid and the two layers are composed into one screen: the
  output is today's frame.

## 5. Steps

Each step is one change set, measured and recorded as section 6 describes. Efforts are rough working days for one
developer with the codebase in hand; they are estimates, not promises.

### Step 0. Decisions and a spike (1-2 days)

- Settle the open decisions of section 10 that the next steps need (Node policy, world size, the dashboard carve).
- Spike, thrown away afterwards: an Electron window that starts the game in a child process with fake streams,
  parses its ANSI frames with `parseAnsiLines` and draws them with Canvas 2D; keys mapped to the game's key strings.
  It proves the loop end to end and measures the frame cost on a 4K screen.
- Done when: the spike plays a colony fullscreen; its numbers (frame time, input latency) are written in the step's
  evidence row.

### Step 1. The game host interface (2-3 days)

- Move the game's input and output behind a host: `size()`, `write(frame)`, `onInput(fn)`, `onResize(fn)`,
  `enterScreen()`, `leaveScreen()`. `src/runtime/terminal_host.js` is today's behaviour (raw stdin, alternate
  screen, `process.stdout`, resize events); `app.js` takes a host instead of touching `process.stdin` and
  `process.stdout`, and passes the host's streams to the start menu and the Seven Kingdoms loop, which already take
  them.
- The session globals of `app.js` move into one game object, so a host can start, stop and restart it.
- Done when: `npm start` behaves exactly as before; `npm test` passes; the simulation fingerprint is IDENTICAL; the
  render fingerprint (new, section 8) is IDENTICAL.

### Step 2. The desktop shell, compatibility path (4-6 days)

- `desktop/` (its own `package.json`, so `npm install` of the game never downloads Electron): `main.js` (window,
  fullscreen, app menu, the game host as a `utilityProcess`), `host.js` (the desktop host: frames out, input in),
  `preload.js` (a narrow bridge: frames in, input out), `renderer/` (the WebGL2 cell renderer, the glyph atlas,
  input mapping).
- Frames still leave the game as ANSI text; the desktop host parses them into a one-layer `Screen` (the parser moves
  from `export_map.js` to `src/render/ansi_cells.js`, shared by both). Every screen works at once: the menu, the
  colony, the Seven Kingdoms, the map studio.
- The renderer: a glyph atlas drawn with the embedded font at the cell size (rebuilt when the size changes),
  instanced quads for backgrounds and glyphs, box drawing, block elements and Braille as geometry. The cell size is
  chosen so the game's grid fills the screen (auto-fit), with the window's zoom keys stepping it.
- Input: `KeyboardEvent` to the game's key strings (section 9); fullscreen and zoom handled by the window.
- `npm run desktop` (and `npm --prefix desktop install` once).
- Done when: a whole game is played in the window from the menu to an Age end, with the same frames as the terminal
  (cell for cell, checked on captured frames); the terminal untouched (fingerprints IDENTICAL).

### Step 3. A fixed world size in the window (1-2 days)

- In the window the world is founded at `display.desktop.world` (190x60, the measured game), whatever the screen; the
  window only changes how large it is drawn. The dashboard carve stays (decision 10.3), so a world founded in the
  window is the same world a 190x60 terminal founds.
- The start menu's world previews use the same size in the window.
- A colony founded in the window and resumed in a terminal smaller than its world needs a terminal camera (decision
  10.4); until then the terminal says the window is too small instead of drawing a broken map.
- Done when: the same seed founds the same world in the window and in a 190x60 terminal (state equal); saves move
  between the two.

### Step 4. Cells at the source (6-10 days, the largest refactor)

- `renderFrame` draws into a `Screen` instead of strings: the map's cell writers (`applyColor` and its callers in
  `src/render/index.js`, `src/render/map/*`) put glyph, colour key and flags; the panels' `apply*Panel` functions blit
  their line and span objects; the frame and key bar write cells. The terminal output is `screen.toAnsi()`.
- Done in slices (the map grid, the overlays, each panel, the frame and key bar), each slice checked by the render
  fingerprint: the terminal's bytes never change.
- The desktop host stops parsing text: frames leave as typed arrays.
- Done when: the render fingerprint is IDENTICAL across every slice; the window draws native frames; the frame time
  is measured against today's 19 ms at 190x60.

### Step 5. Two layers: the map and the interface (4-6 days)

- `renderFrame` becomes `renderMapLayer` (terrain, buildings, figures, cartography, night, weather, the lens's tints
  and cursor, the story focus) and `renderUiLayer` (dashboard, ribbon, tip, lens panel, every panel, transition, the
  frame and key bar). The panels already lay themselves out for any size (their tests run 80x24 to 180x56): in the
  window they get the UI grid's size, not the map's.
- What links the layers goes through the camera: the lens panel keeps away from the cursor, and the ribbon and the
  story focus's off-screen cues point at map cells, both in UI coordinates computed from the camera.
- The terminal composes the two layers into one screen: IDENTICAL bytes.
- Done when: in the window the map can be zoomed while the panels keep their size; the render fingerprint is
  IDENTICAL.

### Step 6. The camera (2-3 days)

- Zoom (wheel, `+`/`-`, pinch) between `display.desktop.zoom.min` and `max`, pan (drag, or the arrows when no panel or
  lens holds them), follow the lens cursor and the story focus, a home key back to the whole world. GPU-only (section
  3): a camera move draws no game frame.
- The glyph atlas is rebuilt at zoom steps (crisp glyphs at every size); between steps the GPU scales.
- Done when: 60 frames a second while zooming and panning on a 4K screen; the camera never changes the game (state
  and fingerprints IDENTICAL).

### Step 7. The mouse (3-5 days)

- Pointer to cell through the camera (map) or the UI grid (panels). Hover opens a light lens readout; a click moves the
  lens cursor or selects a panel item (report tabs, guild cards, event log entries, menu items); the wheel scrolls a
  panel under it and zooms the map elsewhere.
- Every mouse action ends in an existing action of the game (the same functions the keys call); the game state never
  learns where the pointer is.
- Done when: every panel and menu reachable with the mouse alone; the keyboard unchanged.

### Step 8. The other screens natively (optional, 3-6 days)

- The start menu, the map studio and the Seven Kingdoms views draw into `Screen` too, so the compatibility parser
  can go. Not needed for play (step 2 already shows them); worth it when they want their own layers (the world map
  zoomed, the menu over a moving atlas).
- Done (E274): the menus, the map studio and the site picker reach the window as screens of cells, the World map as
  two layers (a hold's local view at the desktop world's map area, the overview as the whole atlas at its own cells)
  under the window's camera, a hold of the overview pressed to select it and pressed again to visit it; the window
  reads no text back. The menu over a moving atlas is left for step 9's choices.

### Step 9. The window's own look (optional, open-ended)

- What only pixels can do, each behind its own `display.desktop` switch and previewed before any code (the rule of
  previews first): night light as a smooth light map instead of per-cell darkening, clouds with soft alpha, the sea's
  depth as a gradient, a subtle grain on the paper of the frame. Presentation only, never in the state or a save,
  never `Math.random`.
- Done (E275, the user's choice of 2026-12-13 among four previews: all four, the night light more discreet): the
  map layer hands the window the fields it draws itself (`display.desktop.effects`): the lanterns' light per cell,
  the backgrounds left unlit and the glow added in the shader at `night_glow.strength` of the game's own glow and
  `power`, read smoothly between cells; the clouds' darkness per cell over glyphs (`soft_clouds.glyph_shade`) and
  backgrounds instead of being baked into the cells; the sea's mask, its backgrounds blurred along the sea
  (`sea_gradient.passes`) and read smoothly up to the shore; a still grain, a slow mottle and a vignette over the whole
  window (`paper_grain`). Each behind its `enabled`; the terminal is unchanged.

### Step 10. Packaging and distribution (2-4 days, plus signing)

- `electron-builder` for macOS (`.dmg`), Windows (`.exe`) and Linux (`.AppImage`); the app's saves and preferences in
  the user's application data folder (`persistence.directory` set by the desktop host), never inside the app.
- The in-game map export: Electron's own offscreen window renders the same HTML page the export builds today, so the
  app needs no puppeteer Chromium (decision 10.5).
- macOS outside the App Store needs a Developer ID and notarization (Apple Developer Program), Windows a code signing
  certificate to avoid SmartScreen warnings; without them the app runs after the user allows it (decision 10.6).
- Done (E276): `npm run desktop:dist` (`desktop/build.js`) stages the files the app runs from (the game's code, config,
  languages, font, icon, promoted policy and export script, the window's files) and builds them with electron-builder:
  `.dmg` for macOS arm64 and x64, an NSIS `.exe` for Windows x64 and an `.AppImage` for Linux x64, unsigned, without an
  asar archive. The installed game reads its files from the app and writes its saves, preferences, World map saves
  and Chronicles to the user's data folder and its map pictures to Pictures/NodeDwarves (`src/session/data_root.js`,
  the user's choice of 2026-12-13); from the project it writes there
  as before. The map export runs as the app itself in export mode (`--nodedwarves-export`) with puppeteer's calls on
  Electron's own Chromium (`desktop/offscreen_browser.js`, offscreen pages, the pictures pixel for pixel puppeteer's),
  so no other browser ships. Where the GPU cannot draw WebGL2 (a Linux machine or a virtual machine without a working
  driver), the app starts again drawing in software (SwiftShader) and remembers it. Tested on this Mac (arm64, and x64
  under Rosetta) and on Linux without a GPU (x64 emulated, arm64 natively); the Windows installer is built, not run.
  The release workflow (`.github/workflows/release.yml`) builds the packages on macOS, Windows and Linux runners, runs
  each system's app through the smoke test and a map export, and attaches them to the tag's release.

## 6. The flow of every step

```mermaid
flowchart TD
  A["Plan the step: rules and checks written in DEVELOPMENT.md (open step 20)"] --> B
  B["Visual choices? previews outside the game, the user picks"] --> C
  C["Implement on a branch, in slices"] --> D
  D["Checks: npm test, sim fingerprint IDENTICAL, render fingerprint IDENTICAL, desktop contracts"] --> E{"all pass?"}
  E -- no --> C
  E -- yes --> F["Play it: the window and the terminal, a colony from the menu to an Age end"]
  F --> G["Measure: frame time, input latency, memory, 4K at 60 fps for the camera"]
  G --> H["Record: evidence row and decision log in DEVELOPMENT.md; AGENTS.md and README aligned"]
  H --> I["Commit; the next step"]
```

- One step at a time, in the order of section 5; steps 8 and 9 only when wanted.
- Each step starts from a clean `npm test` and ends with the checks of section 8.
- Any look the user will see (cell size, zoom range, the camera's feel, step 9's effects) is previewed first.

## 7. Risks and how the plan meets them

| Risk | Answer |
| --- | --- |
| The terminal and the window drift apart | One `Screen` model and one set of renderers; the render fingerprint pins the terminal's bytes through steps 1-5 |
| The refactor of step 4 breaks a panel | Slices of one panel at a time, each checked byte for byte; the compatibility path of step 2 keeps the window working meanwhile |
| Electron's Node is not the pinned Node 26 | Play only: the game plays on any major (E89); measurements and training stay on the CLI with Node 26 (decision 10.1) |
| The world depends on the screen | Step 3 fixes it in the window; the terminal keeps its behaviour until decision 10.4 |
| A slow tick stutters the picture | The game runs in its own process; the camera is GPU-only |
| The app is large | Electron is about 100 MB to download; it lives in `desktop/` and never enters the game's `npm install` |
| A page script reaches the game | Context isolation, a narrow preload bridge, no Node in the renderer, no remote content |
| Puppeteer inside the app | The export uses Electron's offscreen rendering in the app; the CLI keeps puppeteer |
| Saves inside the app bundle | The desktop host points `persistence.directory` at the user's data folder |

## 8. Tests and measurements

- **Simulation fingerprint** (`scripts/bench/sim_fingerprint.js`): IDENTICAL after every step; no step may change a
  colony.
- **Render fingerprint** (new, `scripts/bench/render_fingerprint.js`): the SHA-256 of `renderFrame` output for fixed
  seeds, terminal sizes (80x24, 120x40, 190x60, 300x90), ticks, panels open (each one, the lens, the legend, the
  transition), day and night, cartographic and classic, both glyph sets and both languages; `--save` before a step,
  `--compare` after: IDENTICAL through steps 1-5.
- **Desktop contracts** (new, `scripts/test/test_desktop_contracts.js`, in `npm test`, pure Node, no Electron): the
  `Screen` and its `toAnsi()` equal to today's strings; ANSI to cells and back; the key map (every key string the game
  reads produced by its `KeyboardEvent`); the camera's maths (cell to pixel and back, zoom limits, follow); the
  auto-fit (the cell size that fills each common screen); the glyph atlas's packing; the frame message's layout.
- **Window smoke test** (`npm --prefix desktop run smoke`, outside `npm test` since it needs Electron): the app starts
  offscreen, founds a seeded colony, plays a few hundred ticks, opens every panel, and its captured frames match the
  terminal's cells.
- **Performance budget**, measured and recorded per step: a game frame within today's 19 ms at 190x60, the window's
  draw under 4 ms, camera moves at 60 frames a second on a 4K screen, a key to a visible change under 50 ms.

## 9. Input map (window to game)

| Window | Key string |
| --- | --- |
| Printable keys | the character itself |
| Enter, Tab, Backspace, Escape | `\r`, `\t`, `\x7f`, `\x1b` |
| Arrows | `\x1b[A` up, `\x1b[B` down, `\x1b[C` right, `\x1b[D` left |
| Shift+arrows | `\x1b[1;2A` to `\x1b[1;2D` |
| Shift+Tab, Home | `\x1b[Z`, `\x1b[H` |
| Ctrl+C | `\x03` (quit with a save, as in the terminal) |
| F11 or Ctrl+Cmd+F, Cmd+plus, Cmd+minus, Cmd+0 | the window: fullscreen, the interface larger, smaller, back to its size with the whole world (never sent to the game) |
| `+` (or `=`) and `-` over a colony's map | the camera: zoom about the map's middle (step 6; elsewhere the plain key) |
| Option/Alt+arrows | the camera: pan (step 6; never sent to the game, whose arrows step through the Underrealm) |
| Wheel, trackpad pinch, drag, click, hover | the camera or a panel action (step 6 and 7), never raw positions |
| A click on a place the frame marks | its keys: a keycap's key, a report tab's or guild card's or Event Log entry's or menu row's keys to reach it, Enter once reached, a setting's arrow (step 7) |
| The camera at rest | the world's rectangle it shows (`{ kind: 'view' }`), which places the lens panel (step 5) |

## 10. Decisions still open (the user's)

1. **Node**: play on Electron's own Node (recommended: simple, the game plays on any major; colonies differ from a
   Node 26 run only in the last digit of some numbers) or ship a Node 26 binary beside the app (identical to the
   CLI, about 100 MB more).
2. **World size in the window**: only the measured 190x60 (recommended), or larger sizes as a menu choice, each one
   measured as a different game before it is offered. Measured since: 240x75 and 288x90 (E263), and a larger world
   made to play as the measured one (E267: rivers in proportion to the area and the walkers' pace growing with the
   world; at 288x90 the first Age ends sooner with more dwarves, for the council and the champion). The window keeps
   190x60 until the user chooses.
3. **The dashboard carve**: keep it (recommended: the world stays the measured one; the carved corner is plain land
   without buildings when the camera shows it) or drop it in the window (a game change, measured).
4. **A camera in the terminal too**: so a colony founded in the window plays in a smaller terminal, and a larger
   font in the terminal becomes a zoom (solution C); not needed for the window itself.
5. **The map export in the app**: Electron's offscreen rendering (recommended), puppeteer bundled, or the export
   only from the CLI.
6. **Distribution**: for this machine and friends (unsigned builds, the user allows them once), or public (signing
   and notarization, yearly fees).
7. **How far the window's own look goes** (step 9): text cells only, or soft light, clouds and gradients, or later
   sprites and tiles. Taken 2026-12-13 (E275, replacing E256's "text cells only"): the four previewed effects, the
   night light kept discreet; sprites and tiles not wanted.

## 11. What does not change

- The simulation, the AI, training and every measurement: the window is presentation and input only.
- Saves: one format, by game version; a colony moves between the terminal and the window.
- `config.json` stays the single source: the window's settings in a `display.desktop` section, sketched below,
  added with step 2 and filled as the steps land.

```json
"desktop": {
  "world": { "width": 190, "height": 60 },
  "ui_cell": { "min_px": 14, "max_px": 28, "target_rows": 60 },
  "zoom": { "min": 0.5, "max": 4, "step": 1.25, "follow_lens": true },
  "mouse": { "hover_lens": true, "wheel_zoom": true, "drag_pan": true },
  "procedural_glyphs": { "box": true, "blocks": true, "braille": true }
}
```
