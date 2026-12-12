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
(function startRenderer() {
  const { keyToInput } = window.NodeDwarvesKeys;
  const { fitCells, stepScale } = window.NodeDwarvesFit;
  const { drawProceduralGlyph } = window.NodeDwarvesGlyphs;
  const { createCamera, zoomLimits, cameraTransform, zoomCameraAt } = window.NodeDwarvesCamera;

  const FAMILY = 'NodeDwarvesMono';
  const FLAG_BOLD = 1;
  const FLAG_ITALIC = 4;
  const ATLAS_SIZE = 4096;

  const canvas = document.getElementById('screen');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
  const stats = { frames: 0, drawn: 0, drawMs: [], transferMs: [], keyLatencyMs: [], glyphs: 0, atlasResets: 0 };
  const view = { port: null, settings: null, metrics: null, fit: null, scale: 1, frame: null, pendingKeys: [],
    smoke: false, fallback: 'monospace', drawQueued: false, camera: createCamera() };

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
  out vec4 outColor;
  void main() {
    vec2 p = vec2(gl_FragCoord.x, uViewport.y - gl_FragCoord.y) - uOrigin;
    ivec2 cell = ivec2(floor(p / uCell));
    if (p.x < 0.0 || p.y < 0.0 || cell.x >= uGrid.x || cell.y >= uGrid.y) { outColor = vec4(uDefaultBg, 1.0); return; }
    vec2 local = p - vec2(cell) * uCell;
    uint tile = texelFetch(uTiles, cell, 0).r;
    vec4 fg = texelFetch(uFg, cell, 0);
    vec4 bg = texelFetch(uBg, cell, 0);
    uint flags = texelFetch(uFlags, cell, 0).r;
    // Over the map (mode 1) a transparent cell lets the map show, darkened by its foreground (white: not at all).
    if (uMode == 1 && (flags & 32u) != 0u) { outColor = vec4(0.0, 0.0, 0.0, 1.0 - fg.r); return; }
    vec3 fore = fg.a > 0.0 ? fg.rgb : uDefaultFg;
    vec3 back = bg.a > 0.0 ? bg.rgb : uDefaultBg;
    if ((flags & 16u) != 0u) { vec3 swap = fore; fore = back; back = swap; }
    if ((flags & 2u) != 0u) fore = mix(back, fore, 0.6);
    ivec2 tileOrigin = ivec2(int(tile) % uAtlasColumns, int(tile) / uAtlasColumns) * ivec2(uTile);
    ivec2 texel = min(ivec2(local * uTile / uCell), ivec2(uTile) - 1);
    float coverage = texelFetch(uAtlas, tileOrigin + texel, 0).r;
    vec3 color = mix(back, fore, coverage);
    if ((flags & 8u) != 0u && local.y >= uCell.y - max(1.0, floor(uCell.y / 16.0))) color = fore;
    outColor = vec4(color, 1.0);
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
  const atlasTexture = newTexture();
  gl.uniform1i(uniform('uAtlas'), ATLAS_UNIT);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.bindVertexArray(gl.createVertexArray());

  // Bind one texture: the atlas, or one of a layer's cell textures.
  function bind(name, layer = 'ui') {
    if (name === 'uAtlas') {
      gl.activeTexture(gl.TEXTURE0 + ATLAS_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
      return;
    }
    gl.activeTexture(gl.TEXTURE0 + CELL_TEXTURES.indexOf(name));
    gl.bindTexture(gl.TEXTURE_2D, layers[layer][name]);
  }

  // ---- Glyph atlas ---------------------------------------------------------------------------------------------
  const atlas = { map: new Map(), columns: 1, next: 0, capacity: 0, cellW: 0, cellH: 0, scratch: null, ctx: null };

  function resetAtlas(cellW, cellH) {
    atlas.map.clear();
    atlas.cellW = cellW;
    atlas.cellH = cellH;
    atlas.columns = Math.floor(ATLAS_SIZE / cellW);
    atlas.capacity = atlas.columns * Math.floor(ATLAS_SIZE / cellH);
    atlas.next = 1;
    atlas.scratch = document.createElement('canvas');
    atlas.scratch.width = cellW;
    atlas.scratch.height = cellH;
    atlas.ctx = atlas.scratch.getContext('2d', { willReadFrequently: true });
    bind('uAtlas');
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, ATLAS_SIZE, ATLAS_SIZE, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    // Tile 0 is the blank cell.
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cellW, cellH, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(cellW * cellH));
    atlas.map.set(32, 0);
    stats.atlasResets += 1;
  }

  // The atlas tile of one glyph (code point and style), drawn the first time it is asked for.
  function glyphTile(code, style) {
    const key = code + style * 0x200000;
    const known = atlas.map.get(key);
    if (known !== undefined) return known;
    if (atlas.next >= atlas.capacity) resetAtlas(atlas.cellW, atlas.cellH);
    const { ctx } = atlas;
    const w = atlas.cellW;
    const h = atlas.cellH;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    const procedural = view.settings && view.settings.desktop.procedural_glyphs;
    if (!drawProceduralGlyph(ctx, code, w, h, procedural || {})) {
      const { fontPx } = view.fit;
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
    bind('uAtlas');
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
    if (!view.metrics || !view.frame) return;
    const cell = view.settings.desktop.cell || {};
    view.fit = fitCells({ width: canvas.width, height: canvas.height, columns: view.frame.width, rows: view.frame.height,
      advance: view.metrics.advance, lineHeight: view.metrics.lineHeight, maxLineSpacing: cell.max_line_spacing,
      scale: view.scale, minCellWidth: cell.min_px });
    if (view.fit.cellW !== atlas.cellW || view.fit.cellH !== atlas.cellH) resetAtlas(view.fit.cellW, view.fit.cellH);
    queueDraw();
  }

  // ---- Frames --------------------------------------------------------------------------------------------------
  function uploadFrame(frame, layer = 'ui') {
    const count = frame.width * frame.height;
    const tiles = new Uint32Array(count);
    const { glyphs, flags } = frame;
    for (let i = 0; i < count; i += 1) {
      const style = ((flags[i] & FLAG_BOLD) ? 1 : 0) | ((flags[i] & FLAG_ITALIC) ? 2 : 0);
      tiles[i] = glyphTile(glyphs[i], style);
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

  function draw() {
    view.drawQueued = false;
    const frame = view.frame;
    if (!frame || !view.fit) return;
    const start = performance.now();
    if (frame.dirty) {
      uploadFrame(frame, 'ui');
      if (frame.map) uploadFrame(frame.map, 'map');
      frame.dirty = false;
    }
    const { fit } = view;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uniform('uViewport'), canvas.width, canvas.height);
    gl.uniform2f(uniform('uTile'), atlas.cellW, atlas.cellH);
    gl.uniform1i(uniform('uAtlasColumns'), atlas.columns);
    const fore = view.settings.desktop.foreground || [202, 211, 245];
    const back = view.settings.background || [0, 0, 0];
    gl.uniform3f(uniform('uDefaultFg'), fore[0] / 255, fore[1] / 255, fore[2] / 255);
    gl.uniform3f(uniform('uDefaultBg'), back[0] / 255, back[1] / 255, back[2] / 255);
    const pass = (layer, grid, origin, cell, mode) => {
      CELL_TEXTURES.forEach((name) => bind(name, layer));
      gl.uniform2f(uniform('uOrigin'), origin.x, origin.y);
      gl.uniform2f(uniform('uCell'), cell.w, cell.h);
      gl.uniform2i(uniform('uGrid'), grid.width, grid.height);
      gl.uniform1i(uniform('uMode'), mode);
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
  function mapGeometry(frame) {
    const { fit } = view;
    const { map } = frame;
    return { x: fit.originX + map.x * fit.cellW, y: fit.originY + map.y * fit.cellH, width: map.width * fit.cellW,
      height: map.height * fit.cellH, columns: map.width, rows: map.height, cellW: fit.cellW, cellH: fit.cellH };
  }

  function cameraLimits() {
    return zoomLimits(view.settings && view.settings.desktop.zoom);
  }

  // Zoom the map by `factor` about the device pixel (px, py); nothing outside a colony.
  function zoomMap(factor, px, py) {
    const frame = view.frame;
    if (!frame || !frame.map || !view.fit) return;
    zoomCameraAt(view.camera, factor, px, py, mapGeometry(frame), cameraLimits());
    queueDraw();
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
    view.frame = { ...message, dirty: true };
    if (sizeChanged) refit();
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
    if (command === 'zoom_fit') view.scale = 1;
    else if (command === 'zoom_in') view.scale = stepScale(view.scale, 1);
    else if (command === 'zoom_out') view.scale = stepScale(view.scale, -1);
    refit();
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
    if (typeof input === 'object') windowCommand(input.window);
    else sendKey(input);
  });
  window.addEventListener('resize', refit);
  // The wheel zooms the map about the pointer (the panels keep their size).
  canvas.addEventListener('wheel', (event) => {
    if (!view.frame || !view.frame.map) return;
    event.preventDefault();
    const dpr = window.devicePixelRatio || 1;
    const step = Number(view.settings.desktop.zoom && view.settings.desktop.zoom.wheel_step) || 1.15;
    zoomMap(Math.pow(step, -event.deltaY / 100), event.clientX * dpr, event.clientY * dpr);
  }, { passive: false });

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
    layered: () => Boolean(view.frame && view.frame.map),
    ready: () => Boolean(view.metrics && view.frame),
  };
}());
