'use strict';

// The window's cell renderer (DESKTOP.md step 2): the game's frames (cells: code points, packed colours, flags)
// drawn with WebGL2 in one full-window pass. The frame's cells go to four data textures (glyph tile, foreground,
// background, flags); a fragment shader finds each pixel's cell and samples its glyph from an atlas. The atlas is
// drawn with the embedded font (`display.font`, sent by the game's process) at the cell's size, one tile per
// glyph the first time it appears, and redrawn when the cell size changes; box drawing, blocks and Braille are drawn
// as geometry (`glyphs.js`). The cell size fits the game's grid to the window (`fit.js`); the zoom keys step it.
// Keys go to the game as its key strings (`keys.js`). The page never reads the game's state or files.
// A colony's frame comes as two layers (DESKTOP.md step 5): the map, drawn through the camera (`camera.js`) inside
// the frame's map area, and the interface over it at its own cell size, transparent where the map shows (darkened
// under a panel's shadow); the wheel zooms the map about the pointer while the panels keep their size.
// The camera (DESKTOP.md step 6): the wheel, `+` and `-` zoom the map, a drag or Option with an arrow pans it, the
// lens cursor and a new story focus are kept in view, a trackpad's pinch zooms, Cmd+0 shows the whole world again; a camera move only redraws on the GPU and never
// asks the game for a frame. The map has a glyph atlas of its own, drawn again at the zoomed cell size once the zoom
// rests, so glyphs stay crisp at every zoom (between rests the GPU scales them).
(function startRenderer() {
  const { keyToInput } = window.NodeDwarvesKeys;
  const { fitCells, stepScale, interfaceGrid, worldCell } = window.NodeDwarvesFit;
  const { drawProceduralGlyph } = window.NodeDwarvesGlyphs;
  const { createCamera, zoomLimits, cameraTransform, zoomCameraAt, panCamera, keepInView, worldCellAt } = window.NodeDwarvesCamera;

  const FAMILY = 'NodeDwarvesMono';
  const FLAG_BOLD = 1;
  const FLAG_ITALIC = 4;
  const FLAG_TRANSPARENT = 32;
  const ATLAS_SIZE = 4096;

  const canvas = document.getElementById('screen');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
  // A GPU that cannot draw (a broken driver, a virtual machine) loses the context or gives none: the main process
  // starts the app again drawing in software.
  const askSoftware = () => window.postMessage({ nodeDwarves: 'to-main', action: 'software-gl' }, '*');
  canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); askSoftware(); });
  if (!gl || gl.isContextLost()) {
    askSoftware();
    throw new Error('WebGL2 is not available');
  }
  const stats = { frames: 0, drawn: 0, drawMs: [], transferMs: [], keyLatencyMs: [], glyphs: 0, atlasResets: 0 };
  // `uiScale`: the interface's size (Cmd/Ctrl with + and -), its cells `display.desktop.interface.cell_px` CSS pixels
  // at 1; `grid`: the interface's grid last asked of the game; `shown`: the world's rectangle last told to the game.
  const view = { port: null, settings: null, metrics: null, fit: null, uiScale: 1, grid: null, shown: null, frame: null,
    pendingKeys: [], smoke: false, fallback: 'monospace', drawQueued: false, camera: createCamera() };

  // ---- WebGL program -------------------------------------------------------------------------------------------
  const VERTEX = `#version 300 es
  void main() {
    vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
  }`;
  const FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  precision highp usampler2D;
  uniform usampler2D uTiles;
  uniform sampler2D uFg;
  uniform sampler2D uBg;
  uniform usampler2D uFlags;
  uniform sampler2D uAtlas;
  uniform vec2 uViewport;
  uniform vec2 uOrigin;
  uniform vec2 uCell;
  uniform vec2 uTile;
  uniform int uMode;
  uniform ivec2 uGrid;
  uniform int uAtlasColumns;
  uniform vec3 uDefaultFg;
  uniform vec3 uDefaultBg;
  // The window's own look (DESKTOP.md step 9): uFx holds each map cell's lantern light (r), cloud darkness (g) and sea
  // mask (b), read smoothly between cells; uSeaBg the sea's backgrounds blurred along the sea; uFxMask which apply
  // (1 the glow, 2 the clouds, 4 the sea); uPaper the grain, the mottle and the vignette over the whole window.
  uniform sampler2D uFx;
  uniform sampler2D uSeaBg;
  uniform int uFxMask;
  uniform vec3 uGlow;
  uniform float uGlowPower;
  uniform float uGlyphShade;
  uniform vec3 uPaper;
  out vec4 outColor;
  float hash21(vec2 q) {
    uvec2 u = uvec2(ivec2(q) + 65536);
    uint h = u.x * 1664525u + u.y * 1013904223u;
    h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
    return float(h) / 4294967295.0;
  }
  float valueNoise(vec2 q) {
    vec2 i = floor(q);
    vec2 f = q - i;
    vec2 s = f * f * (3.0 - 2.0 * f);
    float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
  }
  // A fine still grain, a slow mottle and a soft vignette: the paper the window is drawn on.
  vec3 paper(vec3 color) {
    if (uPaper.x <= 0.0 && uPaper.y <= 0.0 && uPaper.z <= 0.0) return color;
    vec2 q = gl_FragCoord.xy;
    float grain = (hash21(floor(q)) - 0.5) * uPaper.x + (valueNoise(q / 90.0) - 0.5) * uPaper.y;
    vec2 c = q / uViewport - 0.5;
    c.y *= uViewport.y / uViewport.x;
    float vignette = 1.0 - uPaper.z * smoothstep(0.25, 0.75, length(c) * 1.25);
    return (color + grain) * vignette;
  }
  void main() {
    vec2 p = vec2(gl_FragCoord.x, uViewport.y - gl_FragCoord.y) - uOrigin;
    ivec2 cell = ivec2(floor(p / uCell));
    if (p.x < 0.0 || p.y < 0.0 || cell.x >= uGrid.x || cell.y >= uGrid.y) { outColor = vec4(paper(uDefaultBg), 1.0); return; }
    vec2 local = p - vec2(cell) * uCell;
    uint tile = texelFetch(uTiles, cell, 0).r;
    vec4 fg = texelFetch(uFg, cell, 0);
    vec4 bg = texelFetch(uBg, cell, 0);
    uint flags = texelFetch(uFlags, cell, 0).r;
    // Over the map (mode 1) a transparent cell lets the map show, darkened by its foreground (white: not at all).
    if (uMode == 1 && (flags & 32u) != 0u) { outColor = vec4(0.0, 0.0, 0.0, 1.0 - fg.r); return; }
    vec3 fore = fg.a > 0.0 ? fg.rgb : uDefaultFg;
    vec3 back = bg.a > 0.0 ? bg.rgb : uDefaultBg;
    if (uFxMask != 0) {
      vec2 uv = p / uCell / vec2(uGrid);
      vec4 fx = texture(uFx, uv);
      if ((uFxMask & 4) != 0 && texelFetch(uFx, cell, 0).b > 0.5) back = texture(uSeaBg, uv).rgb;
      if ((uFxMask & 1) != 0) back += uGlow * pow(fx.r, uGlowPower);
      if ((uFxMask & 2) != 0) { back *= 1.0 - fx.g; fore *= 1.0 - fx.g * uGlyphShade; }
    }
    if ((flags & 16u) != 0u) { vec3 swap = fore; fore = back; back = swap; }
    if ((flags & 2u) != 0u) fore = mix(back, fore, 0.6);
    ivec2 tileOrigin = ivec2(int(tile) % uAtlasColumns, int(tile) / uAtlasColumns) * ivec2(uTile);
    ivec2 texel = min(ivec2(local * uTile / uCell), ivec2(uTile) - 1);
    float coverage = texelFetch(uAtlas, tileOrigin + texel, 0).r;
    vec3 color = mix(back, fore, coverage);
    if ((flags & 8u) != 0u && local.y >= uCell.y - max(1.0, floor(uCell.y / 16.0))) color = fore;
    outColor = vec4(paper(color), 1.0);
  }`;

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  }
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const uniform = (name) => gl.getUniformLocation(program, name);
  // The cells' four textures, one set per layer (the interface, or the only layer, and the map), and the atlas.
  const CELL_TEXTURES = ['uTiles', 'uFg', 'uBg', 'uFlags'];
  const newTexture = () => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  };
  const layers = { ui: {}, map: {} };
  CELL_TEXTURES.forEach((name, unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    layers.ui[name] = newTexture();
    layers.map[name] = newTexture();
    gl.uniform1i(uniform(name), unit);
  });
  const ATLAS_UNIT = CELL_TEXTURES.length;
  gl.activeTexture(gl.TEXTURE0 + ATLAS_UNIT);
  // One glyph atlas per layer: the interface's at its cell size, the map's at the zoomed cell size.
  const atlases = {
    ui: { texture: newTexture(), map: new Map(), columns: 1, next: 0, capacity: 0, cellW: 0, cellH: 0, fontPx: 0 },
    map: { texture: newTexture(), map: new Map(), columns: 1, next: 0, capacity: 0, cellW: 0, cellH: 0, fontPx: 0 },
  };
  gl.uniform1i(uniform('uAtlas'), ATLAS_UNIT);
  // The map's effect fields, read with linear filtering so they fall smoothly between cells.
  const FX_UNIT = ATLAS_UNIT + 1;
  const SEA_UNIT = ATLAS_UNIT + 2;
  const smoothTexture = (unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const texture = newTexture();
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return texture;
  };
  const fxTextures = { fx: smoothTexture(FX_UNIT), sea: smoothTexture(SEA_UNIT) };
  gl.uniform1i(uniform('uFx'), FX_UNIT);
  gl.uniform1i(uniform('uSeaBg'), SEA_UNIT);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.bindVertexArray(gl.createVertexArray());

  // Bind one texture: a layer's atlas, or one of a layer's cell textures.
  function bind(name, layer = 'ui') {
    if (name === 'uAtlas') {
      gl.activeTexture(gl.TEXTURE0 + ATLAS_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, atlases[layer].texture);
      return;
    }
    gl.activeTexture(gl.TEXTURE0 + CELL_TEXTURES.indexOf(name));
    gl.bindTexture(gl.TEXTURE_2D, layers[layer][name]);
  }

  // ---- Glyph atlas ---------------------------------------------------------------------------------------------
  // Empty a layer's atlas for glyphs of `cellW` x `cellH` pixels drawn at `fontPx`; its layer's cells are uploaded
  // again (their tiles change).
  function resetAtlas(layer, cellW, cellH, fontPx) {
    const atlas = atlases[layer];
    atlas.map.clear();
    atlas.fontPx = fontPx;
    atlas.cellW = cellW;
    atlas.cellH = cellH;
    atlas.columns = Math.floor(ATLAS_SIZE / cellW);
    atlas.capacity = atlas.columns * Math.floor(ATLAS_SIZE / cellH);
    atlas.next = 1;
    atlas.scratch = document.createElement('canvas');
    atlas.scratch.width = cellW;
    atlas.scratch.height = cellH;
    atlas.ctx = atlas.scratch.getContext('2d', { willReadFrequently: true });
    bind('uAtlas', layer);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, ATLAS_SIZE, ATLAS_SIZE, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    // Tile 0 is the blank cell.
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cellW, cellH, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(cellW * cellH));
    atlas.map.set(32, 0);
    stats.atlasResets += 1;
    if (view.frame) {
      if (layer === 'ui') view.frame.dirty = true;
      else view.frame.mapDirty = true;
    }
  }

  // The atlas tile of one glyph (code point and style), drawn the first time it is asked for.
  function glyphTile(layer, code, style) {
    const atlas = atlases[layer];
    const key = code + style * 0x200000;
    const known = atlas.map.get(key);
    if (known !== undefined) return known;
    if (atlas.next >= atlas.capacity) resetAtlas(layer, atlas.cellW, atlas.cellH, atlas.fontPx);
    const { ctx } = atlas;
    const w = atlas.cellW;
    const h = atlas.cellH;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    const procedural = view.settings && view.settings.desktop.procedural_glyphs;
    if (!drawProceduralGlyph(ctx, code, w, h, procedural || {})) {
      const { fontPx } = atlas;
      const { lineHeight, ascent } = view.metrics;
      ctx.font = `${style & 2 ? 'italic ' : ''}${style & 1 ? 'bold ' : ''}${fontPx}px ${FAMILY}, ${view.fallback}`;
      ctx.textBaseline = 'alphabetic';
      const text = String.fromCodePoint(code);
      const width = ctx.measureText(text).width;
      const baseline = Math.round((h - fontPx * lineHeight) / 2 + fontPx * ascent);
      ctx.save();
      // A glyph wider than its cell is narrowed to fit, as a terminal clips it.
      if (width > w * 1.02) {
        ctx.translate(0, 0);
        ctx.scale(w / width, 1);
        ctx.fillText(text, 0, baseline);
      } else {
        ctx.fillText(text, (w - width) / 2, baseline);
      }
      ctx.restore();
    }
    const pixels = ctx.getImageData(0, 0, w, h).data;
    const alpha = new Uint8Array(w * h);
    for (let i = 0; i < alpha.length; i += 1) alpha[i] = pixels[i * 4 + 3];
    const index = atlas.next;
    atlas.next += 1;
    bind('uAtlas', layer);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, (index % atlas.columns) * w, Math.floor(index / atlas.columns) * h, w, h,
      gl.RED, gl.UNSIGNED_BYTE, alpha);
    atlas.map.set(key, index);
    stats.glyphs += 1;
    return index;
  }

  // ---- Layout --------------------------------------------------------------------------------------------------
  function refit() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
    chooseInterface();
    if (!view.metrics || !view.frame) return;
    const cell = view.settings.desktop.cell || {};
    view.fit = fitCells({ width: canvas.width, height: canvas.height, columns: view.frame.width, rows: view.frame.height,
      advance: view.metrics.advance, lineHeight: view.metrics.lineHeight, maxLineSpacing: cell.max_line_spacing,
      minCellWidth: cell.min_px });
    const ui = atlases.ui;
    if (view.fit.cellW !== ui.cellW || view.fit.cellH !== ui.cellH) resetAtlas('ui', view.fit.cellW, view.fit.cellH, view.fit.fontPx);
    settleMapAtlas();
    queueDraw();
  }

  // The interface's grid for this window (DESKTOP.md step 5): as many cells of the interface's size as fill the
  // window (its border within half a cell of the window's edge), asked of the game when it changes; the game lays
  // every screen out at that size, the world stays its own and fills the interface's map area.
  function chooseInterface() {
    if (!view.settings || !view.metrics || !view.port) return;
    const desktop = view.settings.desktop || {};
    const settings = desktop.interface || {};
    const dpr = window.devicePixelRatio || 1;
    const grid = interfaceGrid({ width: canvas.width, height: canvas.height,
      cellPx: Number(settings.cell_px) * view.uiScale * dpr, advance: view.metrics.advance, lineHeight: view.metrics.lineHeight,
      minColumns: settings.min_columns, minRows: settings.min_rows, maxColumns: settings.max_columns, maxRows: settings.max_rows });
    if (view.grid && view.grid.columns === grid.columns && view.grid.rows === grid.rows) return;
    view.grid = grid;
    view.port.postMessage({ type: 'resize', columns: grid.columns, rows: grid.rows });
  }

  // ---- Frames --------------------------------------------------------------------------------------------------
  function uploadFrame(frame, layer = 'ui') {
    const count = frame.width * frame.height;
    const tiles = new Uint32Array(count);
    const { glyphs, flags } = frame;
    for (let i = 0; i < count; i += 1) {
      const style = ((flags[i] & FLAG_BOLD) ? 1 : 0) | ((flags[i] & FLAG_ITALIC) ? 2 : 0);
      tiles[i] = glyphTile(layer, glyphs[i], style);
    }
    bind('uTiles', layer);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, frame.width, frame.height, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, tiles);
    const bytes = (array) => new Uint8Array(array.buffer, array.byteOffset, count * 4);
    bind('uFg', layer);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, frame.width, frame.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes(frame.fg));
    bind('uBg', layer);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, frame.width, frame.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes(frame.bg));
    bind('uFlags', layer);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, frame.width, frame.height, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE,
      new Uint8Array(flags.buffer, flags.byteOffset, count));
  }

  // The map's effect fields (DESKTOP.md step 9) as textures: light, cloud darkness and the sea mask in one, and the
  // sea's backgrounds blurred along the sea (`sea_gradient.passes` passes over sea cells only), land next to the sea
  // taking its nearest sea's colour so the blend stops at the shore. Returns the effects that apply.
  function uploadEffects(map) {
    const effects = map.effects;
    const settings = (view.settings && view.settings.desktop && view.settings.desktop.effects) || {};
    if (!effects) return 0;
    const { width, height } = map;
    const count = width * height;
    const fx = new Uint8Array(count * 4);
    let mask = 0;
    if (effects.light && settings.night_glow && settings.night_glow.enabled && effects.glow && effects.glow.darkness > 0) {
      mask |= 1;
      for (let i = 0; i < count; i += 1) fx[i * 4] = effects.light[i];
    }
    if (effects.shade && settings.soft_clouds && settings.soft_clouds.enabled) {
      mask |= 2;
      for (let i = 0; i < count; i += 1) fx[i * 4 + 1] = effects.shade[i];
    }
    if (effects.sea && settings.sea_gradient && settings.sea_gradient.enabled) {
      mask |= 4;
      const back = view.settings.background || [0, 0, 0];
      const bytes = new Uint8Array(map.bg.buffer, map.bg.byteOffset, count * 4);
      let r = new Float32Array(count); let g = new Float32Array(count); let b = new Float32Array(count);
      for (let i = 0; i < count; i += 1) {
        fx[i * 4 + 2] = effects.sea[i] ? 255 : 0;
        const own = bytes[i * 4 + 3] > 0;
        r[i] = own ? bytes[i * 4] : back[0]; g[i] = own ? bytes[i * 4 + 1] : back[1]; b[i] = own ? bytes[i * 4 + 2] : back[2];
      }
      const passes = Math.max(0, Math.min(8, Math.floor(Number(settings.sea_gradient.passes) || 0)));
      for (let pass = 0; pass < passes; pass += 1) {
        const nr = new Float32Array(r); const ng = new Float32Array(g); const nb = new Float32Array(b);
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const i = y * width + x;
            if (!effects.sea[i]) continue;
            let sr = 0; let sg = 0; let sb = 0; let n = 0;
            for (let dy = -1; dy <= 1; dy += 1) {
              const yy = y + dy;
              if (yy < 0 || yy >= height) continue;
              for (let dx = -2; dx <= 2; dx += 1) {
                const xx = x + dx;
                if (xx < 0 || xx >= width) continue;
                const j = yy * width + xx;
                if (!effects.sea[j]) continue;
                sr += r[j]; sg += g[j]; sb += b[j]; n += 1;
              }
            }
            nr[i] = sr / n; ng[i] = sg / n; nb[i] = sb / n;
          }
        }
        r = nr; g = ng; b = nb;
      }
      const sea = new Uint8Array(count * 4);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = y * width + x;
          let sr = r[i]; let sg = g[i]; let sb = b[i];
          if (!effects.sea[i]) {
            let n = 0; let tr = 0; let tg = 0; let tb = 0;
            for (let dy = -1; dy <= 1; dy += 1) {
              for (let dx = -1; dx <= 1; dx += 1) {
                const xx = x + dx; const yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= width || yy >= height || !effects.sea[yy * width + xx]) continue;
                const j = yy * width + xx;
                tr += r[j]; tg += g[j]; tb += b[j]; n += 1;
              }
            }
            if (n) { sr = tr / n; sg = tg / n; sb = tb / n; }
          }
          sea.set([Math.round(sr), Math.round(sg), Math.round(sb), 255], i * 4);
        }
      }
      gl.activeTexture(gl.TEXTURE0 + SEA_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, fxTextures.sea);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, sea);
    }
    gl.activeTexture(gl.TEXTURE0 + FX_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, fxTextures.fx);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, fx);
    return mask;
  }

  // The glow's colour for the shader: the lanterns' background over the night's, at the night's darkness and the
  // window's strength (a discreet share of the game's own glow).
  function glowUniform(map) {
    const glow = map.effects && map.effects.glow;
    const settings = ((view.settings.desktop || {}).effects || {}).night_glow || {};
    if (!glow) return [0, 0, 0];
    const k = Number(glow.strength) * Number(settings.strength || 0) * Number(glow.darkness) / 255;
    return glow.color.map((value) => value * k);
  }

  function draw() {
    view.drawQueued = false;
    const frame = view.frame;
    if (!frame || !view.fit) return;
    const start = performance.now();
    if (frame.dirty) {
      uploadFrame(frame, 'ui');
      frame.dirty = false;
    }
    if (frame.map && frame.mapDirty) {
      uploadFrame(frame.map, 'map');
      frame.map.fxMask = uploadEffects(frame.map);
      frame.mapDirty = false;
    }
    const effects = (view.settings.desktop || {}).effects || {};
    const grain = effects.paper_grain && effects.paper_grain.enabled ? effects.paper_grain : null;
    gl.uniform3f(uniform('uPaper'), grain ? Number(grain.grain) || 0 : 0, grain ? Number(grain.mottle) || 0 : 0,
      grain ? Number(grain.vignette) || 0 : 0);
    if (frame.map) {
      const glow = glowUniform(frame.map);
      gl.uniform3f(uniform('uGlow'), glow[0], glow[1], glow[2]);
      gl.uniform1f(uniform('uGlowPower'), Number((effects.night_glow || {}).power) || 1.6);
      gl.uniform1f(uniform('uGlyphShade'), Number((effects.soft_clouds || {}).glyph_shade) || 0);
    }
    const { fit } = view;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uniform('uViewport'), canvas.width, canvas.height);
    const fore = view.settings.desktop.foreground || [202, 211, 245];
    const back = view.settings.background || [0, 0, 0];
    gl.uniform3f(uniform('uDefaultFg'), fore[0] / 255, fore[1] / 255, fore[2] / 255);
    gl.uniform3f(uniform('uDefaultBg'), back[0] / 255, back[1] / 255, back[2] / 255);
    const pass = (layer, grid, origin, cell, mode) => {
      CELL_TEXTURES.forEach((name) => bind(name, layer));
      bind('uAtlas', layer);
      gl.uniform2f(uniform('uTile'), atlases[layer].cellW, atlases[layer].cellH);
      gl.uniform1i(uniform('uAtlasColumns'), atlases[layer].columns);
      gl.uniform2f(uniform('uOrigin'), origin.x, origin.y);
      gl.uniform2f(uniform('uCell'), cell.w, cell.h);
      gl.uniform2i(uniform('uGrid'), grid.width, grid.height);
      gl.uniform1i(uniform('uMode'), mode);
      gl.uniform1i(uniform('uFxMask'), layer === 'map' ? frame.map.fxMask || 0 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };
    // The map through the camera, clipped to the frame's map area; then the interface over it.
    if (frame.map) {
      const geometry = mapGeometry(frame);
      const t = cameraTransform(view.camera, geometry, cameraLimits());
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(Math.round(geometry.x), canvas.height - Math.round(geometry.y + geometry.height),
        Math.round(geometry.width), Math.round(geometry.height));
      gl.disable(gl.BLEND);
      pass('map', frame.map, { x: t.originX, y: t.originY }, { w: t.cellW, h: t.cellH }, 0);
      gl.disable(gl.SCISSOR_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    } else gl.disable(gl.BLEND);
    pass('ui', frame, { x: fit.originX, y: fit.originY }, { w: fit.cellW, h: fit.cellH }, frame.map ? 1 : 0);
    if (view.smoke) gl.finish();
    const took = performance.now() - start;
    stats.drawn += 1;
    stats.drawMs.push(took);
    if (stats.drawMs.length > 600) stats.drawMs.shift();
    const now = performance.now();
    while (view.pendingKeys.length) stats.keyLatencyMs.push(now - view.pendingKeys.shift());
  }

  // The frame's map area in device pixels, with the world's size and the unzoomed cell, for the camera.
  // The map area in device pixels (the interface's map area, `map.area` in its cells) and the world's cell at zoom 1:
  // the whole world filling the area, its cells kept near the font's shape (`display.desktop.interface.max_stretch`).
  function mapGeometry(frame) {
    const { fit } = view;
    const { map } = frame;
    const area = map.area || { width: map.width, height: map.height };
    const width = area.width * fit.cellW;
    const height = area.height * fit.cellH;
    const metrics = view.metrics || {};
    const cell = worldCell({ width, height, columns: map.width, rows: map.height, advance: metrics.advance,
      lineHeight: metrics.lineHeight, maxStretch: ((view.settings.desktop || {}).interface || {}).max_stretch });
    return { x: fit.originX + map.x * fit.cellW, y: fit.originY + map.y * fit.cellH, width, height,
      columns: map.width, rows: map.height, cellW: cell.cellW, cellH: cell.cellH };
  }

  function cameraLimits() {
    return zoomLimits(view.settings && view.settings.desktop.zoom);
  }

  // Zoom the map by `factor` about the device pixel (px, py); nothing outside a colony.
  function zoomMap(factor, px, py) {
    const frame = view.frame;
    if (!frame || !frame.map || !view.fit) return;
    zoomCameraAt(view.camera, factor, px, py, mapGeometry(frame), cameraLimits());
    cameraMoved();
  }

  // Pan the map by (dx, dy) device pixels; nothing outside a colony.
  function panMap(dx, dy) {
    const frame = view.frame;
    if (!frame || !frame.map || !view.fit) return;
    panCamera(view.camera, dx, dy, mapGeometry(frame), cameraLimits());
    cameraMoved();
  }

  // A camera move: a redraw on the GPU, and the map's atlas drawn again at the new size once the zoom rests.
  function cameraMoved() {
    queueDraw();
    clearTimeout(view.settleTimer);
    view.settleTimer = setTimeout(settleMapAtlas, 150);
  }

  // The camera at rest: the world's rectangle it shows told to the game (it places the lens panel), and the map's
  // atlas at the zoomed cell size (whole pixels), redrawn only when the size changed.
  function settleMapAtlas(tell = true) {
    const frame = view.frame;
    if (!view.fit || !frame || !frame.map) return;
    const geometry = mapGeometry(frame);
    if (tell) tellView(geometry);
    const cellW = Math.max(1, Math.round(geometry.cellW * view.camera.zoom));
    const cellH = Math.max(1, Math.round(geometry.cellH * view.camera.zoom));
    const atlas = atlases.map;
    if (cellW === atlas.cellW && cellH === atlas.cellH) return;
    const metrics = view.metrics || { advance: 0.602, lineHeight: 1.164 };
    resetAtlas('map', cellW, cellH, Math.min(cellW / metrics.advance, cellH / metrics.lineHeight));
    queueDraw();
  }

  // The world's rectangle the camera shows, sent to the game when it changed (never during a move).
  function tellView(geometry) {
    if (!view.port) return;
    const t = cameraTransform(view.camera, geometry, cameraLimits());
    const round = (value) => Math.round(value * 100) / 100;
    const shown = { x: round((geometry.x - t.originX) / t.cellW), y: round((geometry.y - t.originY) / t.cellH),
      width: round(geometry.width / t.cellW), height: round(geometry.height / t.cellH) };
    const last = view.shown;
    if (last && last.x === shown.x && last.y === shown.y && last.width === shown.width && last.height === shown.height) return;
    view.shown = shown;
    view.port.postMessage({ type: 'pointer', event: { kind: 'view', ...shown } });
  }

  // The interface cell under the device pixel (px, py), or null outside the picture.
  function uiCellAt(px, py) {
    const { fit, frame } = view;
    if (!fit || !frame) return null;
    const x = Math.floor((px - fit.originX) / fit.cellW);
    const y = Math.floor((py - fit.originY) / fit.cellH);
    return x >= 0 && y >= 0 && x < frame.width && y < frame.height ? { x, y } : null;
  }

  // A click (the window's mouse, DESKTOP.md step 7): on a place the frame marks (`hits`, the key bar's keycaps) its
  // key, as if typed; on a colony's map where the interface lets it show, the world cell under the camera, for the
  // game's lens. The game never learns where the pointer is, only the key or the cell.
  function pressAt(px, py) {
    const frame = view.frame;
    if (!frame || !view.fit || !view.port) return;
    const cell = uiCellAt(px, py);
    const hit = cell && (frame.hits || []).find((entry) => cell.x >= entry.x && cell.x < entry.x + entry.width
      && cell.y >= entry.y && cell.y < entry.y + (entry.height || 1));
    if (hit) {
      sendKey(hit.input);
      return;
    }
    if (!frame.map || !cell || !(frame.flags[cell.y * frame.width + cell.x] & FLAG_TRANSPARENT)) return;
    const world = worldCellAt(view.camera, px, py, mapGeometry(frame), cameraLimits());
    if (world) view.port.postMessage({ type: 'pointer', event: { kind: 'cell', x: world.x, y: world.y } });
  }

  // The camera's own keys over a colony's map: `+`/`=` and `-` zoom about the map's middle, Option+arrows pan.
  function cameraKey(input) {
    const frame = view.frame;
    if (!frame || !frame.map || !view.fit) return false;
    const zoom = view.settings.desktop.zoom || {};
    const geometry = mapGeometry(frame);
    const step = Number(zoom.key_step) || 1.25;
    if (input === '+' || input === '=' || input === '-') {
      zoomMap(input === '-' ? 1 / step : step, geometry.x + geometry.width / 2, geometry.y + geometry.height / 2);
      return true;
    }
    const pan = Number(zoom.pan_cells) || 8;
    const moves = { pan_up: [0, 1], pan_down: [0, -1], pan_left: [1, 0], pan_right: [-1, 0] };
    if (typeof input === 'object' && moves[input.window]) {
      const [dx, dy] = moves[input.window];
      panMap(dx * pan * geometry.cellW * view.camera.zoom, dy * pan * geometry.cellH * view.camera.zoom);
      return true;
    }
    return false;
  }

  function queueDraw() {
    if (view.drawQueued) return;
    view.drawQueued = true;
    requestAnimationFrame(draw);
  }

  function onFrame(message) {
    stats.frames += 1;
    stats.transferMs.push(Date.now() - message.sentAt);
    if (stats.transferMs.length > 600) stats.transferMs.shift();
    const sizeChanged = !view.frame || view.frame.width !== message.width || view.frame.height !== message.height;
    // A colony's first frame: the game takes the whole world as shown until the camera tells it otherwise.
    const entering = Boolean(message.map) && !(view.frame && view.frame.map);
    if (entering) view.shown = null;
    // Another map (the World map's overview and a hold's local view, DESKTOP.md step 8): the camera starts over.
    const lastMap = view.frame && view.frame.map;
    const restarted = Boolean(message.map && lastMap && (lastMap.width !== message.map.width || lastMap.height !== message.map.height));
    if (restarted) {
      view.camera = createCamera();
      view.shown = null;
    }
    const cursor = message.map && message.map.cursor;
    const last = view.frame && view.frame.map && view.frame.map.cursor;
    view.frame = { ...message, dirty: true, mapDirty: Boolean(message.map) };
    if (sizeChanged) refit();
    // A new map or a camera started over: the game is told what it shows (the World map's labels follow it).
    else if (message.map) settleMapAtlas(entering || restarted);
    // The lens cursor kept in view as it moves (a camera move, never a message to the game).
    if (cursor && view.fit && (!last || last.x !== cursor.x || last.y !== cursor.y)) {
      keepInView(view.camera, cursor.x, cursor.y, mapGeometry(view.frame), cameraLimits());
    }
    // A new story focus brought into view while the lens is closed (the lens cursor comes first).
    const focus = message.map && message.map.focus;
    if (focus && !cursor && view.fit && focus.id !== view.lastFocus) {
      keepInView(view.camera, focus.x, focus.y, mapGeometry(view.frame), cameraLimits());
    }
    if (message.map) view.lastFocus = focus ? focus.id : view.lastFocus;
    queueDraw();
  }

  // ---- Fonts ---------------------------------------------------------------------------------------------------
  async function loadFonts(fonts) {
    const faces = [];
    if (fonts.regular) faces.push(new FontFace(FAMILY, fonts.regular, { weight: '400' }));
    if (fonts.bold) faces.push(new FontFace(FAMILY, fonts.bold, { weight: '700' }));
    for (const face of faces) {
      await face.load();
      document.fonts.add(face);
    }
    view.fallback = fonts.fallback || 'monospace';
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = `100px ${FAMILY}, ${view.fallback}`;
    const m = probe.measureText('M');
    const ascent = m.fontBoundingBoxAscent / 100;
    const descent = m.fontBoundingBoxDescent / 100;
    view.metrics = { advance: m.width / 100, lineHeight: ascent + descent, ascent };
  }

  // ---- Keys and window commands --------------------------------------------------------------------------------
  function windowCommand(command) {
    if (command === 'fullscreen') {
      window.postMessage({ nodeDwarves: 'to-main', action: 'fullscreen' }, '*');
      return;
    }
    // The interface's size: larger or smaller cells, so fewer or more of them; Cmd+0 back to its size and the whole world.
    if (command === 'zoom_fit') {
      view.uiScale = 1;
      view.camera = createCamera();
    }
    else if (command === 'zoom_in') view.uiScale = stepScale(view.uiScale, 1, 1.25, 0.5, 3);
    else if (command === 'zoom_out') view.uiScale = stepScale(view.uiScale, -1, 1.25, 0.5, 3);
    refit();
    cameraMoved();
  }

  function sendKey(text) {
    if (!view.port) return;
    view.pendingKeys.push(performance.now());
    if (view.pendingKeys.length > 32) view.pendingKeys.shift();
    view.port.postMessage({ type: 'key', text });
  }

  window.addEventListener('keydown', (event) => {
    const input = keyToInput(event);
    if (input === null) return;
    event.preventDefault();
    if (cameraKey(input)) return;
    if (typeof input === 'object') {
      if (!String(input.window).startsWith('pan_')) windowCommand(input.window);
    } else sendKey(input);
  });
  window.addEventListener('resize', refit);
  // The wheel zooms the map about the pointer (the panels keep their size).
  canvas.addEventListener('wheel', (event) => {
    if (!view.frame || (!view.frame.map && !view.frame.wheel)) return;
    event.preventDefault();
    const dpr = window.devicePixelRatio || 1;
    // Over an open panel (or anywhere on a menu) the wheel scrolls it with its own keys, one key per notch
    // (DESKTOP.md step 7).
    const wheel = view.frame.wheel;
    const cell = wheel && !event.ctrlKey && uiCellAt(event.clientX * dpr, event.clientY * dpr);
    if (cell && (!view.frame.map || !(view.frame.flags[cell.y * view.frame.width + cell.x] & FLAG_TRANSPARENT))) {
      view.wheelRest = (view.wheelRest || 0) + event.deltaY;
      while (Math.abs(view.wheelRest) >= 40) {
        sendKey(view.wheelRest > 0 ? wheel.down : wheel.up);
        view.wheelRest -= Math.sign(view.wheelRest) * 40;
      }
      return;
    }
    const step = Number(view.settings.desktop.zoom && view.settings.desktop.zoom.wheel_step) || 1.15;
    // A trackpad's pinch comes as a wheel with Ctrl held, its delta the logarithm of the pinch's scale.
    const factor = event.ctrlKey ? Math.exp(-event.deltaY / 100) : Math.pow(step, -event.deltaY / 100);
    if (view.frame.map) zoomMap(factor, event.clientX * dpr, event.clientY * dpr);
  }, { passive: false });
  // A drag pans the map (past a few pixels, so a click stays a click for the mouse of step 7).
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !view.frame) return;
    // Only a colony's map pans; elsewhere a press is a click.
    view.drag = { x: event.clientX, y: event.clientY, moving: false, pans: Boolean(view.frame.map) };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    const drag = view.drag;
    if (!drag) return;
    const dpr = window.devicePixelRatio || 1;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.pans || (!drag.moving && Math.hypot(dx, dy) < 4)) return;
    drag.moving = true;
    drag.x = event.clientX;
    drag.y = event.clientY;
    panMap(dx * dpr, dy * dpr);
  });
  canvas.addEventListener('pointerup', (event) => {
    const drag = view.drag;
    view.drag = null;
    const dpr = window.devicePixelRatio || 1;
    if (!drag || !drag.moving) pressAt(event.clientX * dpr, event.clientY * dpr);
  });
  canvas.addEventListener('pointercancel', () => { view.drag = null; });

  // ---- The game's port -----------------------------------------------------------------------------------------
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.nodeDwarves === 'window-command') { windowCommand(event.data.command); return; }
    if (event.data.nodeDwarves !== 'game-port') return;
    const [port] = event.ports;
    view.port = port;
    view.smoke = Boolean(event.data.options && event.data.options.smoke);
    port.onmessage = async (portEvent) => {
      const message = portEvent.data;
      if (!message) return;
      if (message.type === 'hello') {
        view.settings = message.settings;
        await loadFonts(message.settings.fonts);
        refit();
      } else if (message.type === 'frame') {
        onFrame(message);
      } else if (message.type === 'exit') {
        stats.exitCode = message.code;
      } else if (message.type === 'error') {
        console.error(message.text);
      }
    };
  });

  // The smoke test's handle (DESKTOP.md 8): statistics, the last frame's cells and a way to type.
  window.nodeDwarves = {
    stats,
    sendKey,
    frame: () => (view.frame ? { width: view.frame.width, height: view.frame.height, glyphs: Array.from(view.frame.glyphs),
      fg: Array.from(view.frame.fg), bg: Array.from(view.frame.bg), flags: Array.from(view.frame.flags), index: view.frame.index } : null),
    fit: () => view.fit,
    camera: () => ({ ...view.camera }),
    zoom: (factor, px, py) => zoomMap(factor, px, py),
    pan: (dx, dy) => panMap(dx, dy),
    press: (px, py) => pressAt(px, py),
    hits: () => (view.frame && view.frame.hits) || [],
    uiCellOrigin: (x, y) => view.fit && [view.fit.originX + (x + 0.5) * view.fit.cellW, view.fit.originY + (y + 0.5) * view.fit.cellH],
    settle: () => settleMapAtlas(),
    atlases: () => ({ ui: [atlases.ui.cellW, atlases.ui.cellH], map: [atlases.map.cellW, atlases.map.cellH] }),
    // Camera moves drawn one after another, each finished on the GPU: their draw times (ms).
    cameraBench(steps = 120) {
      const frame = view.frame;
      if (!frame || !frame.map || !view.fit) return null;
      const geometry = mapGeometry(frame);
      const times = [];
      for (let i = 0; i < steps; i += 1) {
        if (i % 40 < 20) zoomCameraAt(view.camera, i % 80 < 40 ? 1.06 : 1 / 1.06, geometry.x + geometry.width / 2,
          geometry.y + geometry.height / 2, geometry, cameraLimits());
        else panCamera(view.camera, 40, 18, geometry, cameraLimits());
        const start = performance.now();
        draw();
        gl.finish();
        times.push(performance.now() - start);
      }
      return times;
    },
    layered: () => Boolean(view.frame && view.frame.map),
    ready: () => Boolean(view.metrics && view.frame),
  };
}());
