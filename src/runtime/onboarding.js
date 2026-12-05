'use strict';

// First-game tour: a short sequence of tips that introduce the keys one at a time. A tip moves on when the
// player presses the key it suggests, after `seconds_per_tip` of being on screen (time with a panel open
// does not count), or with Tab. Keys in a tip's text are written [key] and drawn as keycaps. The tour lives
// in the app, never in the saved colony, and draws no RNG.

const TIPS = [
  { title: 'Welcome to your hold', text: 'Your dwarves gather, farm and build on their own. The panel at the top right shows food, water and health at a glance.', keys: [] },
  { title: 'Colony Report', text: 'Press [h] for the Colony Report: how the colony is doing, and why.', keys: ['h', 'H'] },
  { title: 'Time', text: '[Space] pauses and resumes the game; [[] and []] change its speed.', keys: [' ', '[', ']', '{', '}'] },
  { title: 'Event Log', text: 'Press [e] for the Event Log: births, raids and legends as they happen.', keys: ['e', 'E'] },
  { title: 'Lens and dwarves', text: 'Press [x] for the lens: move it over any tile to see what is there and why. [i] opens the dwarf sheets.', keys: ['x', 'X', 'i', 'I'] },
  { title: 'Legend', text: 'Press [l] for the legend: every map symbol and every key.', keys: ['l', 'L'] },
  { title: 'Saving', text: 'The colony saves itself as you play; [s] saves now and [Esc] returns to the menu. Good luck!', keys: ['s', 'S'] },
];
const SKIP_KEY = '\t';

// Tour settings (startup.tips).
function getTourSettings(config) {
  const raw = (config && config.startup && config.startup.tips) || {};
  const seconds = Number(raw.seconds_per_tip);
  return { enabled: raw.enabled === true, secondsPerTip: Number.isFinite(seconds) && seconds > 0 ? seconds : 12 };
}

// A fresh tour at its first tip.
function createTour(settings) {
  return { index: 0, shownMs: 0, lastMs: null, done: false, secondsPerTip: settings.secondsPerTip };
}

// Move to the next tip; the tour is done after the last one.
function advanceTour(tour) {
  tour.index += 1;
  tour.shownMs = 0;
  if (tour.index >= TIPS.length) tour.done = true;
}

// Note a key press: the suggested key moves the tour on; Tab skips the tip and is consumed (true).
function noteTourKey(tour, char) {
  if (!tour || tour.done) return false;
  if (char === SKIP_KEY) {
    advanceTour(tour);
    return true;
  }
  if (TIPS[tour.index].keys.includes(char)) advanceTour(tour);
  return false;
}

// Count the time the current tip is visible and move on when its time is up.
function tickTour(tour, nowMs, visible) {
  if (!tour || tour.done) return;
  if (visible && tour.lastMs !== null) tour.shownMs += Math.max(0, nowMs - tour.lastMs);
  tour.lastMs = nowMs;
  if (tour.shownMs >= tour.secondsPerTip * 1000) advanceTour(tour);
}

// The tip on screen now, or null when the tour is over.
function currentTip(tour) {
  if (!tour || tour.done) return null;
  const tip = TIPS[tour.index];
  return { title: tip.title, text: tip.text, index: tour.index, count: TIPS.length };
}

module.exports = { TIPS, getTourSettings, createTour, advanceTour, noteTourKey, tickTour, currentTip };
