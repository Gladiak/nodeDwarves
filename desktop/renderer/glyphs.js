'use strict';

// Glyphs drawn as geometry (DESKTOP.md step 2): box drawing (dashed lines included), block elements and Braille drawn into a glyph tile
// exactly to the cell's edges, so lines meet across cells and blocks tile without gaps at any cell size, as good
// terminals draw them; every other character comes from the font. `drawProceduralGlyph(ctx, code, w, h, settings)`
// draws on a 2D context (only `fillRect`, `beginPath`, `moveTo`, `lineTo`, `arcTo`, `arc`, `fill`, `stroke` and
// the `globalAlpha`, `lineWidth`, `lineCap` properties) and returns whether it drew. A browser script (a global
// `NodeDwarvesGlyphs`) and a Node module (the desktop contracts).
(function defineGlyphs(root) {
  // Box drawing by arms: [up, right, down, left], 1 light, 2 heavy.
  const ARMS = {
    0x2500: [0, 1, 0, 1], 0x2501: [0, 2, 0, 2], 0x2502: [1, 0, 1, 0], 0x2503: [2, 0, 2, 0],
    0x250c: [0, 1, 1, 0], 0x250d: [0, 2, 1, 0], 0x250e: [0, 1, 2, 0], 0x250f: [0, 2, 2, 0],
    0x2510: [0, 0, 1, 1], 0x2511: [0, 0, 1, 2], 0x2512: [0, 0, 2, 1], 0x2513: [0, 0, 2, 2],
    0x2514: [1, 1, 0, 0], 0x2515: [1, 2, 0, 0], 0x2516: [2, 1, 0, 0], 0x2517: [2, 2, 0, 0],
    0x2518: [1, 0, 0, 1], 0x2519: [1, 0, 0, 2], 0x251a: [2, 0, 0, 1], 0x251b: [2, 0, 0, 2],
    0x251c: [1, 1, 1, 0], 0x2523: [2, 2, 2, 0], 0x2524: [1, 0, 1, 1], 0x252b: [2, 0, 2, 2],
    0x252c: [0, 1, 1, 1], 0x2533: [0, 2, 2, 2], 0x2534: [1, 1, 0, 1], 0x253b: [2, 2, 0, 2],
    0x253c: [1, 1, 1, 1], 0x254b: [2, 2, 2, 2],
    0x2574: [0, 0, 0, 1], 0x2575: [1, 0, 0, 0], 0x2576: [0, 1, 0, 0], 0x2577: [0, 0, 1, 0],
    0x2578: [0, 0, 0, 2], 0x2579: [2, 0, 0, 0], 0x257a: [0, 2, 0, 0], 0x257b: [0, 0, 2, 0],
    0x257c: [0, 2, 0, 1], 0x257d: [1, 0, 2, 0], 0x257e: [0, 1, 0, 2], 0x257f: [2, 0, 1, 0],
  };

  // Double and mixed lines as segments: [kind, offset, from, to] where kind 'h' is a horizontal line at
  // cy + offset * gap from x = from to x = to, 'v' a vertical one; positions in units of the cell ('c' the centre,
  // 'c-' and 'c+' the double lines' inner edges, 0 and 1 the edges).
  const DOUBLE = {
    0x2550: [['h', -1, 0, 1], ['h', 1, 0, 1]],
    0x2551: [['v', -1, 0, 1], ['v', 1, 0, 1]],
    0x2552: [['h', -1, 'c', 1], ['h', 1, 'c', 1], ['v', 0, 'c-', 1]],
    0x2553: [['h', 0, 'c-', 1], ['v', -1, 'c', 1], ['v', 1, 'c', 1]],
    0x2554: [['h', -1, 'c-', 1], ['v', -1, 'c-', 1], ['h', 1, 'c+', 1], ['v', 1, 'c+', 1]],
    0x2555: [['h', -1, 0, 'c'], ['h', 1, 0, 'c'], ['v', 0, 'c-', 1]],
    0x2556: [['h', 0, 0, 'c+'], ['v', -1, 'c', 1], ['v', 1, 'c', 1]],
    0x2557: [['h', -1, 0, 'c+'], ['v', 1, 'c-', 1], ['h', 1, 0, 'c-'], ['v', -1, 'c+', 1]],
    0x2558: [['h', -1, 'c', 1], ['h', 1, 'c', 1], ['v', 0, 0, 'c+']],
    0x2559: [['h', 0, 'c-', 1], ['v', -1, 0, 'c'], ['v', 1, 0, 'c']],
    0x255a: [['v', -1, 0, 'c+'], ['h', 1, 'c-', 1], ['v', 1, 0, 'c-'], ['h', -1, 'c+', 1]],
    0x255b: [['h', -1, 0, 'c'], ['h', 1, 0, 'c'], ['v', 0, 0, 'c+']],
    0x255c: [['h', 0, 0, 'c+'], ['v', -1, 0, 'c'], ['v', 1, 0, 'c']],
    0x255d: [['v', 1, 0, 'c+'], ['h', 1, 0, 'c+'], ['v', -1, 0, 'c-'], ['h', -1, 0, 'c-']],
    0x255e: [['v', 0, 0, 1], ['h', -1, 'c', 1], ['h', 1, 'c', 1]],
    0x255f: [['v', -1, 0, 1], ['v', 1, 0, 1], ['h', 0, 'c+', 1]],
    0x2560: [['v', -1, 0, 1], ['v', 1, 0, 'c-'], ['v', 1, 'c+', 1], ['h', -1, 'c+', 1], ['h', 1, 'c+', 1]],
    0x2561: [['v', 0, 0, 1], ['h', -1, 0, 'c'], ['h', 1, 0, 'c']],
    0x2562: [['v', -1, 0, 1], ['v', 1, 0, 1], ['h', 0, 0, 'c-']],
    0x2563: [['v', 1, 0, 1], ['v', -1, 0, 'c-'], ['v', -1, 'c+', 1], ['h', -1, 0, 'c-'], ['h', 1, 0, 'c-']],
    0x2564: [['h', -1, 0, 1], ['h', 1, 0, 1], ['v', 0, 'c+', 1]],
    0x2565: [['h', 0, 0, 1], ['v', -1, 'c', 1], ['v', 1, 'c', 1]],
    0x2566: [['h', -1, 0, 1], ['h', 1, 0, 'c-'], ['h', 1, 'c+', 1], ['v', -1, 'c+', 1], ['v', 1, 'c+', 1]],
    0x2567: [['h', -1, 0, 1], ['h', 1, 0, 1], ['v', 0, 0, 'c-']],
    0x2568: [['h', 0, 0, 1], ['v', -1, 0, 'c'], ['v', 1, 0, 'c']],
    0x2569: [['h', 1, 0, 1], ['h', -1, 0, 'c-'], ['h', -1, 'c+', 1], ['v', -1, 0, 'c-'], ['v', 1, 0, 'c-']],
    0x256a: [['h', -1, 0, 1], ['h', 1, 0, 1], ['v', 0, 0, 1]],
    0x256b: [['v', -1, 0, 1], ['v', 1, 0, 1], ['h', 0, 0, 1]],
    0x256c: [['h', -1, 0, 'c-'], ['h', -1, 'c+', 1], ['h', 1, 0, 'c-'], ['h', 1, 'c+', 1],
      ['v', -1, 0, 'c-'], ['v', -1, 'c+', 1], ['v', 1, 0, 'c-'], ['v', 1, 'c+', 1]],
  };

  // Dashed lines: [direction, dashes, weight] (the double, triple and quadruple dashes, light and heavy).
  const DASHES = {
    0x2504: ['h', 3, 1], 0x2505: ['h', 3, 2], 0x2506: ['v', 3, 1], 0x2507: ['v', 3, 2],
    0x2508: ['h', 4, 1], 0x2509: ['h', 4, 2], 0x250a: ['v', 4, 1], 0x250b: ['v', 4, 2],
    0x254c: ['h', 2, 1], 0x254d: ['h', 2, 2], 0x254e: ['v', 2, 1], 0x254f: ['v', 2, 2],
  };

  // Rounded corners: the two arms they join.
  const ARCS = { 0x256d: ['right', 'down'], 0x256e: ['left', 'down'], 0x256f: ['left', 'up'], 0x2570: ['right', 'up'] };

  // Quadrant blocks: [upper-left, upper-right, lower-left, lower-right].
  const QUADRANTS = {
    0x2596: [0, 0, 1, 0], 0x2597: [0, 0, 0, 1], 0x2598: [1, 0, 0, 0], 0x2599: [1, 0, 1, 1], 0x259a: [1, 0, 0, 1],
    0x259b: [1, 1, 1, 0], 0x259c: [1, 1, 0, 1], 0x259d: [0, 1, 0, 0], 0x259e: [0, 1, 1, 0], 0x259f: [0, 1, 1, 1],
  };

  // Which family a code point belongs to (box, blocks, braille), or null.
  function proceduralKind(code) {
    if (ARMS[code] || DOUBLE[code] || ARCS[code] || DASHES[code]) return 'box';
    if (code >= 0x2580 && code <= 0x259f) return 'blocks';
    if (code >= 0x2800 && code <= 0x28ff) return 'braille';
    return null;
  }

  // The line thickness and the double lines' gap of a cell.
  function lineMetrics(w, h) {
    const light = Math.max(1, Math.round(Math.min(w, h / 2) / 8));
    return { light, heavy: Math.max(light + 1, light * 2), gap: Math.max(light + 1, Math.round(Math.min(w, h / 2) * 0.18)) };
  }

  function drawArms(ctx, arms, w, h) {
    const { light, heavy } = lineMetrics(w, h);
    const cx = Math.floor(w / 2);
    const cy = Math.floor(h / 2);
    const thickness = (weight) => (weight === 2 ? heavy : light);
    const widest = Math.max(...arms.map((weight) => (weight ? thickness(weight) : 0)));
    const reach = Math.ceil(widest / 2);
    const [up, right, down, left] = arms;
    if (up) { const t = thickness(up); ctx.fillRect(cx - Math.floor(t / 2), 0, t, cy + reach); }
    if (down) { const t = thickness(down); ctx.fillRect(cx - Math.floor(t / 2), cy - reach, t, h - (cy - reach)); }
    if (left) { const t = thickness(left); ctx.fillRect(0, cy - Math.floor(t / 2), cx + reach, t); }
    if (right) { const t = thickness(right); ctx.fillRect(cx - reach, cy - Math.floor(t / 2), w - (cx - reach), t); }
  }

  // Dashes spread evenly along the cell, each about 60% of its share and centred in it, always a pixel apart (fewer
  // dashes in a cell too small for them), so the rhythm runs on across cells.
  function drawDashes(ctx, [direction, count, weight], w, h) {
    const { light, heavy } = lineMetrics(w, h);
    const t = weight === 2 ? heavy : light;
    const length = direction === 'h' ? w : h;
    const n = Math.max(1, Math.min(count, Math.floor(length / 2)));
    for (let i = 0; i < n; i += 1) {
      const start = Math.floor((i * length) / n);
      const end = Math.floor(((i + 1) * length) / n);
      const dash = Math.min(end - start - 1, Math.max(1, Math.round((end - start) * 0.6)));
      if (dash < 1) continue;
      const from = start + Math.floor((end - start - dash) / 2);
      if (direction === 'h') ctx.fillRect(from, Math.floor(h / 2) - Math.floor(t / 2), dash, t);
      else ctx.fillRect(Math.floor(w / 2) - Math.floor(t / 2), from, t, dash);
    }
  }

  function drawDouble(ctx, segments, w, h) {
    const { light, gap } = lineMetrics(w, h);
    const cx = Math.floor(w / 2);
    const cy = Math.floor(h / 2);
    const half = Math.floor(light / 2);
    // A position along x (centre cx) or y (centre cy).
    const at = (value, centre, size) => {
      if (value === 0) return 0;
      if (value === 1) return size;
      if (value === 'c') return centre - half;
      if (value === 'c-') return centre - gap - half;
      return centre + gap - half;
    };
    const endAt = (value, centre, size) => (value === 1 ? size : at(value, centre, size) + light);
    for (const [kind, offset, from, to] of segments) {
      if (kind === 'h') {
        const y = cy + offset * gap - half;
        const x0 = at(from, cx, w);
        ctx.fillRect(x0, y, endAt(to, cx, w) - x0, light);
      } else {
        const x = cx + offset * gap - half;
        const y0 = at(from, cy, h);
        ctx.fillRect(x, y0, light, endAt(to, cy, h) - y0);
      }
    }
  }

  function drawArc(ctx, [horizontal, vertical], w, h) {
    const { light } = lineMetrics(w, h);
    const cx = Math.floor(w / 2) + (light % 2 ? 0.5 : 0);
    const cy = Math.floor(h / 2) + (light % 2 ? 0.5 : 0);
    const radius = Math.min(w, h) / 2;
    const endX = horizontal === 'right' ? w : 0;
    const endY = vertical === 'down' ? h : 0;
    ctx.lineWidth = light;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(endX, cy);
    ctx.arcTo(cx, cy, cx, endY, radius);
    ctx.lineTo(cx, endY);
    ctx.stroke();
  }

  function drawBlock(ctx, code, w, h) {
    const eighthH = (n) => Math.round((h * n) / 8);
    const eighthW = (n) => Math.round((w * n) / 8);
    if (code === 0x2580) { ctx.fillRect(0, 0, w, eighthH(4)); return true; }
    if (code >= 0x2581 && code <= 0x2588) { const n = code - 0x2580; ctx.fillRect(0, h - eighthH(n), w, eighthH(n)); return true; }
    if (code >= 0x2589 && code <= 0x258f) { const n = 0x2590 - code; ctx.fillRect(0, 0, eighthW(n), h); return true; }
    if (code === 0x2590) { ctx.fillRect(eighthW(4), 0, w - eighthW(4), h); return true; }
    if (code >= 0x2591 && code <= 0x2593) {
      // Shades as an even share of the colour: a quarter, a half, three quarters.
      const previous = ctx.globalAlpha;
      ctx.globalAlpha = (code - 0x2590) / 4;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = previous;
      return true;
    }
    if (code === 0x2594) { ctx.fillRect(0, 0, w, eighthH(1)); return true; }
    if (code === 0x2595) { ctx.fillRect(w - eighthW(1), 0, eighthW(1), h); return true; }
    const quadrant = QUADRANTS[code];
    if (!quadrant) return false;
    const midX = eighthW(4);
    const midY = eighthH(4);
    if (quadrant[0]) ctx.fillRect(0, 0, midX, midY);
    if (quadrant[1]) ctx.fillRect(midX, 0, w - midX, midY);
    if (quadrant[2]) ctx.fillRect(0, midY, midX, h - midY);
    if (quadrant[3]) ctx.fillRect(midX, midY, w - midX, h - midY);
    return true;
  }

  // Braille: eight dots in two columns of four, one bit each (dots 1-3 and 7 on the left, 4-6 and 8 on the right).
  const BRAILLE_DOTS = [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [0, 3], [1, 3]];
  function drawBraille(ctx, code, w, h) {
    const bits = code - 0x2800;
    const radius = Math.max(0.6, Math.min(w / 4, h / 8) * 0.62);
    for (let bit = 0; bit < 8; bit += 1) {
      if (!(bits & (1 << bit))) continue;
      const [column, row] = BRAILLE_DOTS[bit];
      ctx.beginPath();
      ctx.arc(w * (column === 0 ? 0.3 : 0.7), h * (0.14 + row * 0.24), radius, 0, Math.PI * 2);
      ctx.fill();
    }
    return true;
  }

  // Draw `code` as geometry in a w x h tile at the context's origin (fill and stroke style already set).
  function drawProceduralGlyph(ctx, code, w, h, settings = {}) {
    const kind = proceduralKind(code);
    if (!kind || settings[kind] === false) return false;
    if (kind === 'braille') return drawBraille(ctx, code, w, h);
    if (kind === 'blocks') return drawBlock(ctx, code, w, h);
    if (ARMS[code]) { drawArms(ctx, ARMS[code], w, h); return true; }
    if (DOUBLE[code]) { drawDouble(ctx, DOUBLE[code], w, h); return true; }
    if (DASHES[code]) { drawDashes(ctx, DASHES[code], w, h); return true; }
    drawArc(ctx, ARCS[code], w, h);
    return true;
  }

  const api = { drawProceduralGlyph, proceduralKind, lineMetrics };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NodeDwarvesGlyphs = api;
}(typeof window !== 'undefined' ? window : globalThis));
