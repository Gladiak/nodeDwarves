'use strict';

// The window's camera over the map layer (DESKTOP.md steps 5-6): a zoom (1 shows the whole world in the frame's map
// area, as the terminal does) and the world point at the middle of that area, kept so the area is always covered by
// the world. Zooming keeps the world point under the pointer where it is. The interface layer never moves. Pure; a
// browser script (a global `NodeDwarvesCamera`) and a Node module (the desktop contracts).
(function defineCamera(root) {
  // A camera showing the whole world.
  function createCamera() {
    return { zoom: 1, cx: null, cy: null };
  }

  // The zoom limits from `display.desktop.zoom` ({ min, max }), min at least 1.
  function zoomLimits(settings = {}) {
    const min = Math.max(1, Number(settings.min) || 1);
    const max = Math.max(min, Number(settings.max) || min);
    return { min, max };
  }

  // Keep the camera inside its limits and the world over the whole area. `geometry`: the map area in device pixels
  // ({ x, y, width, height }), the world's `columns` and `rows`, the unzoomed cell (`cellW`, `cellH`).
  function clampCamera(camera, geometry, limits) {
    camera.zoom = Math.min(limits.max, Math.max(limits.min, Number(camera.zoom) || 1));
    const cellW = geometry.cellW * camera.zoom;
    const cellH = geometry.cellH * camera.zoom;
    const halfW = geometry.width / (2 * cellW);
    const halfH = geometry.height / (2 * cellH);
    const clamp = (value, half, size) => {
      const centre = Number.isFinite(value) ? value : size / 2;
      return half * 2 >= size ? size / 2 : Math.min(size - half, Math.max(half, centre));
    };
    camera.cx = clamp(camera.cx, halfW, geometry.columns);
    camera.cy = clamp(camera.cy, halfH, geometry.rows);
    return camera;
  }

  // Where the world's first cell is drawn and how large a cell is ({ originX, originY, cellW, cellH }).
  function cameraTransform(camera, geometry, limits) {
    clampCamera(camera, geometry, limits);
    const cellW = geometry.cellW * camera.zoom;
    const cellH = geometry.cellH * camera.zoom;
    return {
      cellW,
      cellH,
      originX: geometry.x + geometry.width / 2 - camera.cx * cellW,
      originY: geometry.y + geometry.height / 2 - camera.cy * cellH,
    };
  }

  // Zoom by `factor` about the device pixel (px, py), the world point under it staying under it.
  function zoomCameraAt(camera, factor, px, py, geometry, limits) {
    const before = cameraTransform(camera, geometry, limits);
    const worldX = (px - before.originX) / before.cellW;
    const worldY = (py - before.originY) / before.cellH;
    camera.zoom = Math.min(limits.max, Math.max(limits.min, camera.zoom * factor));
    const cellW = geometry.cellW * camera.zoom;
    const cellH = geometry.cellH * camera.zoom;
    camera.cx = (geometry.x + geometry.width / 2 - (px - worldX * cellW)) / cellW;
    camera.cy = (geometry.y + geometry.height / 2 - (py - worldY * cellH)) / cellH;
    return clampCamera(camera, geometry, limits);
  }

  // Move the view by (dx, dy) device pixels (the world follows the pointer).
  function panCamera(camera, dx, dy, geometry, limits) {
    clampCamera(camera, geometry, limits);
    camera.cx -= dx / (geometry.cellW * camera.zoom);
    camera.cy -= dy / (geometry.cellH * camera.zoom);
    return clampCamera(camera, geometry, limits);
  }

  // Bring the world cell (x, y) into view with `margin` cells to spare, moving the camera as little as it can
  // (the lens cursor followed as it moves); nothing when it is already in view.
  function keepInView(camera, x, y, geometry, limits, margin = 3) {
    const t = cameraTransform(camera, geometry, limits);
    const span = (cell, origin, start, size) => {
      const near = start + margin * cell;
      const far = start + size - (margin + 1) * cell;
      const at = origin;
      if (at < near) return near - at;
      if (at > far) return far - at;
      return 0;
    };
    const dx = span(t.cellW, t.originX + x * t.cellW, geometry.x, geometry.width);
    const dy = span(t.cellH, t.originY + y * t.cellH, geometry.y, geometry.height);
    if (dx || dy) panCamera(camera, dx, dy, geometry, limits);
    return camera;
  }

  // The world cell under the device pixel (px, py), or null outside the map area.
  function worldCellAt(camera, px, py, geometry, limits) {
    if (px < geometry.x || py < geometry.y || px >= geometry.x + geometry.width || py >= geometry.y + geometry.height) return null;
    const t = cameraTransform(camera, geometry, limits);
    return { x: Math.floor((px - t.originX) / t.cellW), y: Math.floor((py - t.originY) / t.cellH) };
  }

  const api = { createCamera, zoomLimits, clampCamera, cameraTransform, zoomCameraAt, panCamera, keepInView, worldCellAt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NodeDwarvesCamera = api;
}(typeof window !== 'undefined' ? window : globalThis));
