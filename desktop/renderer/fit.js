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

  // The zoom scale after one step in or out (`direction` +1 or -1), within [min, max].
  function stepScale(scale, direction, step = 1.25, min = 0.25, max = 1) {
    const next = direction > 0 ? scale * step : scale / step;
    return Math.max(min, Math.min(max, next));
  }

  // The interface's grid (DESKTOP.md step 5): as many whole-pixel cells of the interface's size (`cellPx` device
  // pixels wide, the font's shape) as fill a window of `width` x `height` device pixels, so its border lies within
  // half a cell of the window's edge; the cell grows when the window would hold more than the most cells and shrinks
  // when it would hold fewer than the least ({ columns, rows }, `cellW` and `cellH` the cell it was made for).
  function interfaceGrid({ width, height, cellPx = 16, advance = 0.602, lineHeight = 1.164,
    minColumns = 80, minRows = 24, maxColumns = 400, maxRows = 130 }) {
    const ratio = lineHeight / advance;
    // The cell's height rounded up, so the auto-fit's whole-pixel cell for this grid is this cell, not one pixel narrower.
    const heightOf = (cell) => Math.max(1, Math.ceil(cell * ratio));
    let cellW = Math.max(1, Math.round(Number(cellPx) || 1));
    const most = Math.max(width / maxColumns, height / (maxRows * ratio));
    if (cellW < most) cellW = Math.ceil(most);
    while (cellW > 1 && (Math.floor(width / cellW) < minColumns || Math.floor(height / heightOf(cellW)) < minRows)) cellW -= 1;
    const cellH = heightOf(cellW);
    return {
      columns: Math.max(1, Math.min(maxColumns, Math.floor(width / cellW))),
      rows: Math.max(1, Math.min(maxRows, Math.floor(height / cellH))),
      cellW,
      cellH,
    };
  }

  // The world's cell at zoom 1 in a map area of `width` x `height` pixels: the world fills the area, its cells as wide
  // and tall as that takes while their shape stays within `maxStretch` of the font's; past it the cells keep that
  // shape and the world overflows the area on one side, which the camera pans ({ cellW, cellH }).
  function worldCell({ width, height, columns, rows, advance = 0.602, lineHeight = 1.164, maxStretch = 1.15 }) {
    const ratio = lineHeight / advance;
    const limit = Math.max(1, Number(maxStretch) || 1);
    let cellW = width / Math.max(1, columns);
    let cellH = height / Math.max(1, rows);
    const shape = cellH / cellW / ratio;
    if (shape > limit) cellW = cellH / (ratio * limit);
    else if (shape < 1 / limit) cellH = (cellW * ratio) / limit;
    return { cellW, cellH };
  }

  const api = { fitCells, stepScale, interfaceGrid, worldCell };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NodeDwarvesFit = api;
}(typeof window !== 'undefined' ? window : globalThis));
