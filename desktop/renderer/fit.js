'use strict';

// The window's cell size (DESKTOP.md step 2, auto-fit): the largest whole-pixel cell that fits the game's grid in
// the window with the font's own shape (its advance and line height), a little extra line spacing allowed to fill
// a tall screen, then scaled by the window's zoom keys (never past the fit). Pure; a browser script (a global
// `NodeDwarvesFit`) and a Node module (the desktop contracts).
(function defineFit(root) {
  // { cellW, cellH, fontPx, originX, originY } for a window of `width` x `height` device pixels.
  function fitCells({ width, height, columns, rows, advance = 0.602, lineHeight = 1.164, maxLineSpacing = 1.15,
    scale = 1, minCellWidth = 3 }) {
    const cols = Math.max(1, columns);
    const lines = Math.max(1, rows);
    const ratio = lineHeight / advance;
    const fitW = Math.floor(width / cols);
    const fitH = Math.floor(height / lines);
    // The width that keeps the font's shape inside both limits.
    let cellW = Math.max(1, Math.min(fitW, Math.floor(fitH / ratio)));
    const factor = Math.max(0.05, Math.min(1, Number(scale) || 1));
    cellW = Math.max(Math.min(minCellWidth, cellW), Math.floor(cellW * factor));
    // The height: the font's own, plus spacing up to `maxLineSpacing` when the window has room for it.
    const natural = Math.max(1, Math.round(cellW * ratio));
    let cellH = natural;
    if (natural > fitH) cellH = Math.max(1, fitH);
    else if (factor === 1) cellH = Math.min(Math.floor(natural * maxLineSpacing), fitH);
    const fontPx = Math.min(cellW / advance, cellH / lineHeight);
    return {
      cellW,
      cellH,
      fontPx,
      originX: Math.max(0, Math.floor((width - cellW * cols) / 2)),
      originY: Math.max(0, Math.floor((height - cellH * lines) / 2)),
    };
  }

  // The zoom scale after one step in or out (`direction` +1 or -1), within [min, 1].
  function stepScale(scale, direction, step = 1.25, min = 0.25) {
    const next = direction > 0 ? scale * step : scale / step;
    return Math.max(min, Math.min(1, next));
  }

  const api = { fitCells, stepScale };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NodeDwarvesFit = api;
}(typeof window !== 'undefined' ? window : globalThis));
