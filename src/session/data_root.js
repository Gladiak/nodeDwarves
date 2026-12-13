'use strict';

const path = require('path');

// Where the game writes its files (saves, preferences, World map saves, Chronicle exports, map pictures): the
// project's folder unless a host sets a folder of its own. The packaged desktop app sets the user's application data
// folder, and a pictures folder for the map pictures (DESKTOP.md step 10: the user's Pictures, in a NodeDwarves
// folder), since the app's own folder is read-only once installed. Reading the game's files (the config, the
// policy, the fonts) never goes through here.

let dataRoot = null;
let picturesRoot = null;

// Sets the data folder (and optionally the pictures folder) for the whole process; null goes back to the project's.
function setDataRoot(directory, { pictures = null } = {}) {
  dataRoot = directory ? path.resolve(String(directory)) : null;
  picturesRoot = directory && pictures ? path.resolve(String(pictures)) : null;
}

// The data folder, or `fallback` (the project's folder) while none is set.
function getDataRoot(fallback) {
  return dataRoot || fallback;
}

// The folder map pictures are written under: the pictures folder, else the data folder, else `fallback`.
function getPicturesRoot(fallback) {
  return picturesRoot || dataRoot || fallback;
}

// A map export's output folder under the pictures root: inside a pictures folder of its own the project's `maps/`
// prefix is left out (`maps` itself, `maps/studio` studio); without one the folder is unchanged.
function picturesOutDir(outDir) {
  if (!picturesRoot) return outDir;
  const relative = path.relative('maps', String(outDir || 'maps'));
  return relative.startsWith('..') || path.isAbsolute(relative) ? outDir : (relative || '.');
}

module.exports = { getDataRoot, getPicturesRoot, picturesOutDir, setDataRoot };
