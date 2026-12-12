'use strict';

// The window's keys as the game's key strings (DESKTOP.md 9): what a terminal would send for the same key, so the
// game reads the window exactly as it reads a terminal. Keys the window keeps for itself (fullscreen, zoom, fit)
// give `{ window: <action> }` and never reach the game. A browser script (a global `NodeDwarvesKeys`) and a Node
// module (the desktop contracts), with no other dependency.
(function defineKeys(root) {
  const ARROWS = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D' };

  // The key string of one KeyboardEvent-shaped object ({ key, shiftKey, ctrlKey, altKey, metaKey }), or
  // { window: 'fullscreen' | 'zoom_in' | 'zoom_out' | 'zoom_fit' | 'pan_up' | 'pan_down' | 'pan_left' | 'pan_right' },
  // or null when the key means nothing.
  function keyToInput(event) {
    const key = event && event.key;
    if (typeof key !== 'string' || !key) return null;
    const meta = Boolean(event.metaKey);
    const ctrl = Boolean(event.ctrlKey);
    const shift = Boolean(event.shiftKey);
    const alt = Boolean(event.altKey);
    // The window's own keys.
    if (key === 'F11' || ((key === 'f' || key === 'F') && ctrl && meta)) return { window: 'fullscreen' };
    if ((meta || ctrl) && (key === '+' || key === '=')) return { window: 'zoom_in' };
    if ((meta || ctrl) && (key === '-' || key === '_')) return { window: 'zoom_out' };
    if ((meta || ctrl) && key === '0') return { window: 'zoom_fit' };
    if (ctrl && (key === 'c' || key === 'C')) return '\x03';
    // Other shortcuts (Cmd+Q, Cmd+W, Cmd+R) belong to the system and the window's menu.
    if (meta || ctrl) return null;
    // Option (Alt) with an arrow moves the window's camera over the map (DESKTOP.md step 6).
    if (alt && ARROWS[key]) return { window: `pan_${{ A: 'up', B: 'down', C: 'right', D: 'left' }[ARROWS[key]]}` };
    if (ARROWS[key]) return shift ? `\x1b[1;2${ARROWS[key]}` : `\x1b[${ARROWS[key]}`;
    if (key === 'Enter') return '\r';
    if (key === 'Tab') return shift ? '\x1b[Z' : '\t';
    if (key === 'Backspace') return '\x7f';
    if (key === 'Escape') return '\x1b';
    if (key === 'Home') return '\x1b[H';
    if (key === 'End') return '\x1b[F';
    if (key === 'PageUp') return '\x1b[5~';
    if (key === 'PageDown') return '\x1b[6~';
    if (key === 'Delete') return '\x1b[3~';
    // A printable character (one code point; Option on a Mac types the character it composes).
    if ([...key].length === 1) return key;
    return null;
  }

  const api = { keyToInput };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NodeDwarvesKeys = api;
}(typeof window !== 'undefined' ? window : globalThis));
