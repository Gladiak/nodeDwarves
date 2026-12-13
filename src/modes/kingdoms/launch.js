'use strict';

const { t } = require('../../i18n');
const { renderKingdomsFrame, renderKingdomsLayers } = require('../../render/kingdoms');
const { createScreen } = require('../../render/screen');
const { panelScrollLimit, reportGridColumns } = require('../../render/kingdoms/trade');
const { MARKET_TABS } = require('../../render/kingdoms/market_panel');
const {
  changeSpeedLevel, consumeSimulationAdvance, createTimeControls, getLoopDelayMs,
  getSimulationTicksPerFrame, getTimeControlsSnapshot, queueSingleStep, setManualPause, toggleManualPause,
} = require('../../runtime/time_controls');
const { answerEnvoy, liveEnvoys, setPick } = require('./realm_diplomacy');
const { COUNCIL_TABS, councilItems, movePickAt } = require('../../render/kingdoms/realm_view');
const { advanceWorld } = require('./world');
const { holdPopulation, isHoldActive } = require('./hold');
const { isPooled, kingdomFrame, kingdomPanelKey } = require('./executor');
const { closeHoldPanels, isHoldPanelKey, openHoldPanel } = require('./hold_panels');
const { isSavableWorld, startWorldSave } = require('./persistence');

const INPUT_ESCAPE_MS = 100;
const RATE_WINDOW_MS = 3000;
const EXIT_CONFIRM_MS = 3000;
const NOTICE_MS = 4000;

// Run a world until the player leaves. A World map world with `saveSettings` is saved on S, every
// `autosaveTicks` world ticks (at most once per `minAutosaveMs`, skipped while a write is under way) and on
// leaving. A save pauses the game only to capture the boundary; the file is written in the background, one
// write after another, and leaving waits for every write. A failed save on leaving keeps the world open and
// the next leave exits without saving.
// On a host that takes screens of cells (`writeScreen`, DESKTOP.md step 8) each frame goes as one, never as text;
// with `layers` (the desktop window) as two layers, the map under the window's camera, and `onPointer` brings the
// window's presses on the map: on the overview a press on a hold selects it, a second one visits it.
function playKingdoms(world, config, { input = process.stdin, output = process.stdout, saveSettings = null,
  notice: initialNotice = '', writeScreen = null, layers = false, onPointer = null } = {}) {
  const controls = createTimeControls(config);
  const saving = Boolean(saveSettings?.enabled) && isSavableWorld(world);
  let selected = 0;
  let local = true;
  // The atlas rectangle the window's camera shows over the overview (DESKTOP.md step 8), null until it tells it.
  let overviewCamera = null;
  let marketOpen = false;
  // The legend (l) and its page, and the hold boxes on the World map overview (o), on by default.
  let legendOpen = false;
  let legendPage = 0;
  let boxes = true;
  let reportOpen = false;
  // A realm world (LIFE_SIM.md 5.8): the council hall (c) with its tab, cursor and the neighbour's page open, and
  // the envoy in view with the time it came and whether it paused the game.
  const realm = Boolean(world.realm && world.market?.diplomacy);
  let councilOpen = false;
  let council = { tab: 0, cursor: 0, page: null };
  let envoyState = { key: null, start: 0, paused: false };
  // The market's tab and the open panel's scroll; each hold's population sampled for the report's trend
  // (presentation only, never saved).
  let marketTab = 0;
  let panelScroll = 0;
  // The Classic panels of the hold in view (h, e, i, w, g): app-side UI state, never in a colony or a save.
  let holdUi = {};
  const history = {};
  let lastSample = null;
  let notice = initialNotice ? { text: initialNotice, until: Date.now() + NOTICE_MS } : null;
  let lastSave = { tick: world.tick, ms: Date.now() };
  let leaveUnsaved = false;
  let pending = '';
  let timer;
  let escapeTimer;
  let exitUntil = 0;
  let stopped = false;
  let leaving = false;
  let rateSamples = [];
  let writes = Promise.resolve();
  let writing = 0;

  return new Promise((resolve, reject) => {
    let removePointer = null;
    const cleanup = () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(escapeTimer);
      input.removeListener('data', onData);
      output.removeListener('resize', redraw);
      if (removePointer) removePointer();
      removePointer = null;
    };
    const failed = (error, now) => {
      notice = { text: t(config, 'menu.kingdoms.save_failed', { error: error.message }), until: now + NOTICE_MS };
    };
    // Capture now, write in the background; resolves true once this save is on disk.
    const save = (reason, now) => {
      let started;
      try {
        started = startWorldSave(world, saveSettings, config, reason, writes);
      } catch (error) {
        failed(error, now);
        return Promise.resolve(false);
      }
      lastSave = { tick: world.tick, ms: now };
      writing += 1;
      const done = started.written.then(() => {
        if (reason !== 'exit') {
          notice = { text: t(config, 'menu.kingdoms.saved', { tick: started.tick }), until: Date.now() + NOTICE_MS };
        }
        return true;
      }, (error) => {
        failed(error, Date.now());
        return false;
      }).finally(() => {
        writing -= 1;
        if (!stopped && !leaving) redraw();
      });
      writes = done;
      return done;
    };
    const finish = (result) => {
      cleanup();
      resolve(result);
    };
    // Leave once every write has settled; a failed save on leaving keeps the world open.
    const leave = (result) => {
      if (leaving) return;
      leaving = true;
      clearTimeout(timer);
      const exitSave = saving && saveSettings.saveOnExit && !leaveUnsaved;
      if (exitSave) notice = { text: t(config, 'menu.kingdoms.saving'), until: Infinity };
      redraw();
      const written = exitSave ? save('exit', Date.now()) : writes.then(() => true);
      written.then((ok) => {
        if (stopped) return;
        if (ok || !exitSave) { finish(result); return; }
        leaving = false;
        leaveUnsaved = true;
        notice = { ...notice, text: `${notice.text} ${t(config, 'menu.kingdoms.leave_unsaved')}` };
        exitUntil = 0;
        redraw();
        timer = setTimeout(frame, getLoopDelayMs(controls));
      }, (error) => { cleanup(); reject(error); });
    };
    const draw = (now) => {
      const ended = !world.kingdoms.some(isHoldActive);
      const leaveKey = saving && saveSettings.saveOnExit && !leaveUnsaved ? 'leave_saved' : 'leave';
      const message = exitUntil > now ? t(config, `menu.kingdoms.${leaveKey}`)
        : notice && notice.until > now ? notice.text : '';
      const time = getTimeControlsSnapshot(controls, now);
      sampleHistory();
      const [mapWidth, mapHeight] = mapSize();
      const holdPanel = local && openHoldPanel(holdUi) ? { ui: holdUi, width: mapWidth, height: mapHeight } : null;
      // A hold's local view: the overview's camera starts over in the window when the overview comes back.
      if (local) overviewCamera = null;
      const view = { local, selected, ended, time: { ...time, rate: measuredRate(time) }, marketOpen, reportOpen, message,
        saving, boxes, legend: legendOpen ? { page: legendPage } : null, marketTab, panelScroll, history, holdPanel,
        councilOpen, council, envoy: envoyView(now), camera: local ? null : overviewCamera };
      // A pooled world's hold in view is drawn by its worker; only the frame's text crosses threads.
      if (local && isPooled(world)) view.frame = kingdomFrame(world, selected, view.time, now, holdPanel);
      const width = output.columns || 80;
      const height = Math.max(1, (output.rows || 24) - 1);
      const layered = layers && writeScreen ? renderKingdomsLayers(world, view, config, width, height, now, layerWorldSize()) : null;
      if (layered) {
        writeScreen({ kind: 'layers', ...layered });
        return;
      }
      if (writeScreen) {
        const out = {};
        renderKingdomsFrame(world, view, config, width, height, now, out);
        if (out.lines) {
          writeScreen(Object.assign(createScreen(width, out.lines), { hits: out.hits || [], wheel: null }));
          return;
        }
      }
      output.write('\x1b[H' + renderKingdomsFrame(world, view, config, width, height, now));
    };
    // The realm's player settings; the envoy waiting (the first of the queue), its key and its time left: an
    // envoy pauses the game until the player answers or, after `envoySeconds`, the council does.
    const playerSettings = () => world.realm?.config?.kingdoms?.realm?.player || {};
    const currentEnvoy = () => (realm && playerSettings().enabled && playerSettings().envoys ? liveEnvoys(world)[0] || null : null);
    const envoyView = (now) => {
      for (let guard = 0; guard < 16; guard += 1) {
        const envoy = currentEnvoy();
        if (!envoy) {
          if (envoyState.paused) setManualPause(controls, false);
          envoyState = { key: null, start: 0, paused: false };
          return null;
        }
        const key = `${envoy.kind}:${envoy.offerId ?? envoy.pactOfferId ?? envoy.requestId}`;
        if (envoyState.key !== key) {
          envoyState = { ...envoyState, key, start: now };
          if (!envoyState.paused && !getTimeControlsSnapshot(controls, now)?.paused) {
            setManualPause(controls, true);
            envoyState.paused = true;
          }
        }
        const total = Math.max(1, Number(playerSettings().envoySeconds) || 12) * 1000;
        const remaining = total - (now - envoyState.start);
        if (remaining > 0) return { remaining, total };
        answerEnvoy(world, 'council');
      }
      return null;
    };
    // Visit a hold: the realm's own map, or a neighbour's page in the council hall.
    const visit = (index) => {
      if (realm && index > 0) {
        councilOpen = true; marketOpen = false; reportOpen = false; legendOpen = false; local = false;
        council = { tab: 1, cursor: index - 1, page: index };
        return;
      }
      local = true;
    };
    // The council hall's keys; true when the key was its own.
    const councilKey = (key) => {
      const [mapWidth] = mapSize();
      const items = councilItems(world, config, { council }, Math.max(10, mapWidth - 9));
      const step = (delta) => { council = { ...council, cursor: Math.max(0, Math.min(items.count - 1, council.cursor + delta)) }; };
      const tabTo = (delta) => { council = { tab: (council.tab + delta + COUNCIL_TABS.length) % COUNCIL_TABS.length, cursor: 0, page: null }; };
      const say = (text) => { notice = { text, until: Date.now() + NOTICE_MS }; };
      if (key === '\x1b') {
        if (Number.isInteger(council.page)) council = { ...council, page: null };
        else councilOpen = false;
        return true;
      }
      if (key === '\t' || key === '\x1b[Z') { tabTo(key === '\t' ? 1 : -1); return true; }
      if (Number.isInteger(council.page)) {
        const count = world.kingdoms.length - 1;
        if (key === '\x1b[C' || key === '\x1b[D') {
          const page = ((council.page - 1 + (key === '\x1b[C' ? 1 : -1) + count) % count) + 1;
          council = { ...council, page, cursor: page - 1 };
          return true;
        }
        const target = world.kingdoms[council.page];
        if (key.toLowerCase() === 't' || key.toLowerCase() === 'p') {
          const action = key.toLowerCase() === 't' ? 'proposeTrade' : 'proposePact';
          setPick(world, { action, targetId: target.id });
          say(t(config, `menu.kingdoms.realm.pick_${action}`, { name: target.name }));
          return true;
        }
        return false;
      }
      if (council.tab === 1) {
        const columns = Math.max(1, items.columns);
        if (key === '\x1b[C' || key === '\x1b[D') { step(key === '\x1b[C' ? 1 : -1); return true; }
        if (key === '\x1b[A' || key === '\x1b[B') { step(key === '\x1b[B' ? columns : -columns); return true; }
        if (key === '\r' || key === '\n') { if (items.count) council = { ...council, page: council.cursor + 1 }; return true; }
        return false;
      }
      if (key === '\x1b[C' || key === '\x1b[D') { tabTo(key === '\x1b[C' ? 1 : -1); return true; }
      if (council.tab === 0) {
        if (key === '\x1b[A' || key === '\x1b[B') { step(key === '\x1b[B' ? 1 : -1); return true; }
        if (key === '\r' || key === '\n') {
          const move = movePickAt(world, council.cursor);
          if (!move) return true;
          setPick(world, move.chosen ? null : move.pick);
          say(t(config, move.chosen ? 'menu.kingdoms.realm.pick_cleared' : 'menu.kingdoms.realm.pick_set'));
          return true;
        }
      }
      return false;
    };
    // A hold's local view in the window: the desktop world's map area (display.desktop.world without its frame).
    const layerWorldSize = () => {
      const size = config.display?.desktop?.world || {};
      return { width: Math.max(8, Math.floor(Number(size.width) || 190) - 2), height: Math.max(4, Math.floor(Number(size.height) || 60) - 2) };
    };
    // A press on the overview's map (the atlas's own cells): the hold whose footprint holds the cell, else the
    // nearest site within a few cells; a press on the selected hold visits it.
    const pressMap = (event) => {
      // The window's camera at rest over the overview: the atlas rectangle it shows, where the holds' labels go.
      if (event && event.kind === 'view') {
        const shown = ['x', 'y', 'width', 'height'].map((key) => Number(event[key]));
        const atlas = world.plan.atlas;
        const fits = shown.every(Number.isFinite) && shown[2] > 0 && shown[3] > 0
          && shown[2] <= atlas.width + 1 && shown[3] <= atlas.height + 1;
        overviewCamera = !local && fits ? { x: shown[0], y: shown[1], width: shown[2], height: shown[3] } : null;
        redraw();
        return;
      }
      if (!event || event.kind !== 'cell' || local || marketOpen || reportOpen || legendOpen || councilOpen || leaving
        || envoyState.key) return;
      const x = Math.floor(Number(event.x));
      const y = Math.floor(Number(event.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      let index = world.kingdoms.findIndex((kingdom) => kingdom.bounds && x >= kingdom.bounds.x && y >= kingdom.bounds.y
        && x < kingdom.bounds.x + kingdom.bounds.width && y < kingdom.bounds.y + kingdom.bounds.height);
      if (index < 0) {
        let best = Infinity;
        world.plan.sites.forEach((site, at) => {
          const distance = Math.hypot(site.location.x - x, site.location.y - y);
          if (distance < best && distance <= 12) { best = distance; index = at; }
        });
      }
      if (index < 0) return;
      exitUntil = 0;
      if (index === selected) visit(index);
      else showHold(index);
      redraw();
    };
    // Every hold's population every `history_every_ticks` world ticks, the latest `history_samples` kept.
    const sampleHistory = () => {
      const settings = config.display?.kingdoms_report || {};
      const every = Math.max(1, Math.floor(Number(settings.history_every_ticks || 200)));
      const keep = Math.max(2, Math.floor(Number(settings.history_samples || 24)));
      if (lastSample !== null && world.tick - lastSample < every) return;
      lastSample = world.tick;
      for (const kingdom of world.kingdoms) {
        const samples = history[kingdom.id] || (history[kingdom.id] = []);
        samples.push(holdPopulation(kingdom));
        if (samples.length > keep) samples.shift();
      }
    };
    // The map's size in the frame, for the panels' scroll limit and the report's grid.
    const mapSize = () => [(output.columns || 80) - 2, Math.max(1, (output.rows || 24) - 1) - 2];
    // A key for the hold panels, applied where the hold in view lives; true when it did something there.
    const panelKey = (key) => {
      const [width, height] = mapSize();
      const result = kingdomPanelKey(world, selected, holdUi, key, { width, height });
      holdUi = result.ui;
      if (result.used) redraw();
      return result.used;
    };
    // Another hold in view: an open hold panel follows it.
    const showHold = (index) => {
      selected = index;
      if (openHoldPanel(holdUi)) panelKey('retarget');
    };
    const panelView = () => ({ local, selected, marketOpen, reportOpen, marketTab, panelScroll, history });
    // World ticks per second over the last few seconds of running time; unknown for the first second.
    const measuredRate = (time) => {
      if (time?.paused || rateSamples.length < 2) return undefined;
      const [first, last] = [rateSamples[0], rateSamples.at(-1)];
      return last.ms - first.ms >= 1000 ? ((last.tick - first.tick) * 1000) / (last.ms - first.ms) : undefined;
    };
    const sampleRate = (now, advanced) => {
      if (!advanced) { rateSamples = []; return; }
      rateSamples.push({ ms: now, tick: world.tick });
      while (rateSamples.length > 2 && now - rateSamples[0].ms > RATE_WINDOW_MS) rateSamples.shift();
    };
    const redraw = () => {
      try { draw(Date.now()); }
      catch (error) { cleanup(); reject(error); }
    };
    const frame = () => {
      clearTimeout(timer);
      if (leaving || stopped) return;
      try {
        const now = Date.now();
        envoyView(now);
        const advancing = consumeSimulationAdvance(controls, now);
        if (advancing) {
          advanceWorld(world, getSimulationTicksPerFrame(controls, now));
          if (saving && !writing && world.tick - lastSave.tick >= saveSettings.autosaveTicks
              && now - lastSave.ms >= saveSettings.minAutosaveMs) save('autosave', now);
        }
        sampleRate(Date.now(), advancing && !getTimeControlsSnapshot(controls, now)?.paused);
        draw(now);
        // The next frame is due one loop delay after this one began, so the work of seven holds does not
        // stretch the chosen speed; a frame that overruns starts the next at once, never a backlog.
        timer = setTimeout(frame, Math.max(0, getLoopDelayMs(controls, now) - (Date.now() - now)));
      } catch (error) { cleanup(); reject(error); }
    };
    const handleKey = (key) => {
      if (leaving) return;
      if (key === '\u0003' || key.toLowerCase() === 'q') { leave('quit'); return; }
      // An envoy waits for an answer: A accepts, R refuses, D or Esc leave it to the council; nothing else.
      if (envoyState.key && currentEnvoy()) {
        const answer = { a: 'accept', r: 'refuse', d: 'council', '\x1b': 'council' }[key.length === 1 ? key.toLowerCase() : key];
        if (answer) {
          answerEnvoy(world, answer);
          envoyState = { ...envoyState, key: null };
        }
        return;
      }
      if (realm && key.toLowerCase() === 'c') {
        councilOpen = !councilOpen; marketOpen = false; reportOpen = false; legendOpen = false; closeHoldPanels(holdUi);
        if (councilOpen) { local = false; council = { tab: 0, cursor: 0, page: null }; }
        return;
      }
      if (councilOpen && councilKey(key)) return;
      if (key === '\x1b') {
        if (legendOpen) { legendOpen = false; return; }
        if (marketOpen || reportOpen) { marketOpen = false; reportOpen = false; return; }
        if (local && openHoldPanel(holdUi)) { panelKey(key); return; }
        if (local) local = false;
        else if (exitUntil > Date.now()) leave('back');
        else exitUntil = Date.now() + EXIT_CONFIRM_MS;
        return;
      }

      exitUntil = 0;
      // The market's tabs (←→) and scroll (↑↓); the report's cards (arrows, a row with ↑↓), Enter visits.
      if (marketOpen && (key === '\x1b[C' || key === '\x1b[D')) {
        marketTab = (marketTab + (key === '\x1b[C' ? 1 : -1) + MARKET_TABS.length) % MARKET_TABS.length;
        panelScroll = 0;
        return;
      }
      if (marketOpen && (key === '\x1b[A' || key === '\x1b[B')) {
        const limit = panelScrollLimit(world, panelView(), config, ...mapSize());
        panelScroll = Math.max(0, Math.min(limit, panelScroll + (key === '\x1b[A' ? -1 : 1)));
        return;
      }
      if (reportOpen && /^\x1b\[[ABCD]$/.test(key)) {
        const count = world.kingdoms.length;
        const step = key === '\x1b[C' ? 1 : key === '\x1b[D' ? -1 : reportGridColumns(...mapSize()) * (key === '\x1b[B' ? 1 : -1);
        const next = selected + step;
        if (next >= 0 && next < count) selected = next;
        else if (Math.abs(step) === 1) selected = (next + count) % count;
        return;
      }
      if (reportOpen && (key === '\r' || key === '\n')) { reportOpen = false; visit(selected); return; }
      // The hold's own panels (h, e, i, w, g) open over its map, from the overview too; while one is open it
      // takes the arrows, Enter, Backspace and f, and every other key keeps its world meaning.
      if (isHoldPanelKey(key)) {
        // A realm world's panels are the realm's own: its neighbours have no colony.
        if (realm && selected !== 0) selected = 0;
        local = true;
        legendOpen = false; marketOpen = false; reportOpen = false; councilOpen = false;
        panelKey(key);
        return;
      }
      if (local && openHoldPanel(holdUi) && panelKey(key)) return;
      // The legend (l) pages with ←→ while it is open; the market and the report close it.
      if (legendOpen && (key === '\x1b[C' || key === '\x1b[D')) { legendPage += key === '\x1b[C' ? 1 : -1; return; }
      if (key.toLowerCase() === 'l') {
        legendOpen = !legendOpen; legendPage = 0; marketOpen = false; reportOpen = false; councilOpen = false; closeHoldPanels(holdUi);
      }
      else if (key.toLowerCase() === 'o') boxes = !boxes;
      else if (key.toLowerCase() === 'm' && world.market) {
        marketOpen = !marketOpen; reportOpen = false; legendOpen = false; councilOpen = false; panelScroll = 0; closeHoldPanels(holdUi);
      }
      else if (key.toLowerCase() === 'r') {
        reportOpen = !reportOpen; marketOpen = false; legendOpen = false; councilOpen = false; closeHoldPanels(holdUi);
      }
      else if (key.toLowerCase() === 's' && saving) save('manual', Date.now());
      else if (key === '\r' || key === '\n') visit(selected);
      else if (key === '\t' && realm) {
        // In a realm world Tab walks the neighbours' banners on the World map.
        selected = (selected + 1) % world.kingdoms.length;
        local = false;
      }
      else if (key === '\t') {
        showHold((selected + 1) % world.kingdoms.length);
        local = true;
      }
      else if (key === ' ') toggleManualPause(controls);
      else if (key === '.' && queueSingleStep(controls)) frame();
      else if (key === '[' || key === ']') changeSpeedLevel(controls, key === '[' ? -1 : 1);
      else if ((key === '\x1b[A' || key === '\x1b[B') && realm && local) return;
      else if (key === '\x1b[A' || key === '\x1b[B') {
        const delta = key === '\x1b[A' ? -1 : 1;
        showHold((selected + delta + world.kingdoms.length) % world.kingdoms.length);
      }
    };
    const onData = (chunk) => {
      clearTimeout(escapeTimer);
      pending += chunk;
      while (pending && !stopped) {
        if (/^\x1b(?:\[[0-?]*[ -/]*)?$/.test(pending)) {
          escapeTimer = setTimeout(() => {
            const key = pending;
            pending = '';
            if (key === '\x1b') handleKey(key);
            if (!stopped) redraw();
          }, INPUT_ESCAPE_MS);
          break;
        }
        // Consume an entire ANSI control sequence, including shifted arrows and unknown keys.
        const sequence = pending.match(/^\x1b\[[0-?]*[ -/]*[@-~]/)?.[0];
        const key = sequence || pending[0];
        pending = pending.slice(key.length);
        handleKey(key);
      }
      if (!stopped) redraw();
    };
    try {
      input.setEncoding('utf8');
      if (input.isTTY) input.setRawMode(true);
      input.resume();
      input.on('data', onData);
      output.on('resize', redraw);
      if (onPointer) removePointer = onPointer(pressMap);
      output.write('\x1b[?25l\x1b[2J');
      draw(Date.now());
      timer = setTimeout(frame, getLoopDelayMs(controls));
    } catch (error) { cleanup(); reject(error); }
  });
}

module.exports = { playKingdoms };
