'use strict';

const DEFAULT_THEME_ALERTS = {
  tracked_resources: ['food', 'water', 'beer'],
  stockpile_warning_ratio: 0.5,
  stockpile_critical_ratio: 0.25,
  morale_warning: 0.45,
  morale_critical: 0.3,
  shortage_warning_score: 1.5,
  shortage_critical_score: 2.5,
};

const DEFAULT_THEME_FOCUS = {
  enabled: false,
  compact_inset_on_critical: false,
  emphasize_inset_frame: true,
};

// Check whether a value is a plain object.
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Deep-merge plain objects while replacing arrays/scalars.
function deepMergeObjects(base, override) {
  const left = isPlainObject(base) ? base : {};
  const right = isPlainObject(override) ? override : {};
  const merged = { ...left };
  for (const [key, value] of Object.entries(right)) {
    if (isPlainObject(value) && isPlainObject(merged[key])) {
      merged[key] = deepMergeObjects(merged[key], value);
      continue;
    }
    if (isPlainObject(value)) {
      merged[key] = deepMergeObjects({}, value);
      continue;
    }
    merged[key] = value;
  }
  return merged;
}

// Clamp a numeric value to [0, 1], falling back when invalid.
function clampUnit(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return clampUnit(fallback, 0);
  }
  return Math.max(0, Math.min(1, numeric));
}

// Resolve the active display theme (if configured and valid).
function resolveActiveTheme(config) {
  const display = (config && config.display) || {};
  const themeId = String(display.theme || '').trim();
  const themes = isPlainObject(display.themes) ? display.themes : {};
  if (!themeId || !isPlainObject(themes[themeId])) {
    return { id: null, definition: null };
  }
  return {
    id: themeId,
    definition: themes[themeId],
  };
}

// Build the merged display-color config from base colors + theme overrides.
function getResolvedDisplayColors(config) {
  const display = (config && config.display) || {};
  const baseColors = isPlainObject(display.colors) ? display.colors : {};
  const activeTheme = resolveActiveTheme(config);
  const themeColors = activeTheme.definition && isPlainObject(activeTheme.definition.colors)
    ? activeTheme.definition.colors
    : null;
  const merged = themeColors ? deepMergeObjects(baseColors, themeColors) : deepMergeObjects(baseColors, {});
  const themePalette = activeTheme.definition && isPlainObject(activeTheme.definition.colorblind)
    ? activeTheme.definition.colorblind
    : null;
  return applyColorblindPalette(merged, display.colorblind, themePalette);
}

// With the colour-blind palette on (display.colorblind.enabled), its status colours replace the theme's:
// blue, yellow and a red or vermilion that stay apart with every kind of colour blindness (Okabe-Ito
// by default; a theme may give its own status colours under `colorblind`, checked by the same contract).
function applyColorblindPalette(colors, settings, themePalette) {
  if (!isPlainObject(settings) || settings.enabled !== true) return colors;
  const palette = themePalette || (isPlainObject(settings.map) ? settings.map : null);
  return palette ? deepMergeObjects(colors, { map: palette }) : colors;
}

// Normalize alert thresholds from the active theme.
function resolveThemeAlerts(themeDefinition) {
  const alerts = themeDefinition && isPlainObject(themeDefinition.alerts)
    ? themeDefinition.alerts
    : {};
  const tracked = Array.isArray(alerts.tracked_resources)
    ? alerts.tracked_resources.map((value) => String(value || '').trim()).filter(Boolean)
    : DEFAULT_THEME_ALERTS.tracked_resources;
  return {
    tracked_resources: tracked.length > 0 ? tracked : DEFAULT_THEME_ALERTS.tracked_resources.slice(),
    stockpile_warning_ratio: clampUnit(
      alerts.stockpile_warning_ratio,
      DEFAULT_THEME_ALERTS.stockpile_warning_ratio,
    ),
    stockpile_critical_ratio: clampUnit(
      alerts.stockpile_critical_ratio,
      DEFAULT_THEME_ALERTS.stockpile_critical_ratio,
    ),
    morale_warning: clampUnit(alerts.morale_warning, DEFAULT_THEME_ALERTS.morale_warning),
    morale_critical: clampUnit(alerts.morale_critical, DEFAULT_THEME_ALERTS.morale_critical),
    shortage_warning_score: Math.max(
      0,
      Number.isFinite(Number(alerts.shortage_warning_score))
        ? Number(alerts.shortage_warning_score)
        : DEFAULT_THEME_ALERTS.shortage_warning_score,
    ),
    shortage_critical_score: Math.max(
      0,
      Number.isFinite(Number(alerts.shortage_critical_score))
        ? Number(alerts.shortage_critical_score)
        : DEFAULT_THEME_ALERTS.shortage_critical_score,
    ),
  };
}

// Normalize focus-mode settings from the active theme.
function resolveThemeFocus(themeDefinition) {
  const focus = themeDefinition && isPlainObject(themeDefinition.focus)
    ? themeDefinition.focus
    : {};
  return {
    enabled: focus.enabled === true ? true : DEFAULT_THEME_FOCUS.enabled,
    compact_inset_on_critical: focus.compact_inset_on_critical === true
      ? true
      : DEFAULT_THEME_FOCUS.compact_inset_on_critical,
    emphasize_inset_frame: focus.emphasize_inset_frame === false
      ? false
      : DEFAULT_THEME_FOCUS.emphasize_inset_frame,
  };
}

// Resolve color configuration from the display settings.
function getColorConfig(config) {
  const activeTheme = resolveActiveTheme(config);
  const colors = getResolvedDisplayColors(config);
  const enabled = colors.enabled !== false;
  const reset = colors.reset || '\x1b[0m';
  const map = colors.map || {};
  const theme = activeTheme.definition || null;
  const alerts = resolveThemeAlerts(theme);
  const focus = resolveThemeFocus(theme);
  return {
    enabled,
    reset,
    map,
    themeId: activeTheme.id,
    alerts,
    focus,
  };
}

// Apply an ANSI color code for a given key if enabled.
function applyColor(value, key, colors) {
  if (!colors || colors.enabled === false) {
    return String(value);
  }
  const code = colors.map && colors.map[key];
  if (!code) {
    return String(value);
  }
  return `${code}${value}${colors.reset}`;
}

// Convenience wrapper for coloring legend entries.
function colorizeLegend(value, key, colors) {
  return applyColor(value, key, colors);
}

// Approximate RGB of the 16 basic ANSI colors so dimming treats every map color alike.
const BASIC_RGB = {
  30: [0, 0, 0], 31: [205, 49, 49], 32: [13, 188, 121], 33: [229, 229, 16], 34: [36, 114, 200], 35: [188, 63, 188],
  36: [17, 168, 205], 37: [229, 229, 229], 90: [102, 102, 102], 91: [241, 76, 76], 92: [35, 209, 139],
  93: [245, 245, 67], 94: [59, 142, 234], 95: [214, 112, 214], 96: [41, 184, 219], 97: [229, 229, 229],
};

// RGB of a foreground colour code: truecolor, xterm-256 and, with `basic`, the 16 basic ANSI colours
// (approximated by BASIC_RGB); null for anything else.
function foregroundRgb(code, basic = false) {
  const text = String(code || '');
  const truecolor = text.match(/38;2;(\d+);(\d+);(\d+)/);
  if (truecolor) return truecolor.slice(1).map(Number);
  const indexed = text.match(/38;5;(\d+)/);
  if (indexed) {
    const n = Number(indexed[1]);
    if (n >= 232) { const v = 8 + 10 * (n - 232); return [v, v, v]; }
    if (n >= 16) { const levels = [0, 95, 135, 175, 215, 255]; const m = n - 16; return [levels[Math.floor(m / 36)], levels[Math.floor(m / 6) % 6], levels[m % 6]]; }
    return basic ? BASIC_RGB[n < 8 ? 30 + n : 82 + n].slice() : null;
  }
  if (!basic) return null;
  const codes = [...text.matchAll(/\[(\d+)m/g)].map((m) => Number(m[1])).filter((n) => BASIC_RGB[n]);
  return codes.length ? BASIC_RGB[codes[codes.length - 1]].slice() : null;
}

// Scale the foreground of every SGR sequence in a colored cell; backgrounds stay untouched, or with `ground` (an RGB
// triple, the map's own background) a truecolour background fades towards it by the same factor.
function dimCell(cell, factor, ground = null) {
  if (factor >= 1 || typeof cell !== 'string' || !cell.includes('\x1b[')) return cell;
  const scale = (value) => Math.max(0, Math.min(255, Math.round(Number(value) * factor)));
  const fade = (rgb) => (Array.isArray(ground) ? rgb.map((value, k) => Math.max(0, Math.min(255,
    Math.round(Number(ground[k]) + (Number(value) - Number(ground[k])) * factor)))) : rgb);
  return cell.replace(/\x1b\[([0-9;]*)m/g, (_, sequence) => {
    const codes = sequence.split(';').map(Number);
    const out = [];
    for (let index = 0; index < codes.length; index += 1) {
      const code = codes[index];
      if ((code === 38 || code === 48) && codes[index + 1] === 2) {
        const rgb = codes.slice(index + 2, index + 5);
        out.push(code, 2, ...(code === 38 ? rgb.map(scale) : fade(rgb)));
        index += 4;
      } else if ((code === 38 || code === 48) && codes[index + 1] === 5) {
        out.push(...codes.slice(index, index + 3));
        index += 2;
      } else if (BASIC_RGB[code]) out.push(38, 2, ...BASIC_RGB[code].map(scale));
      else out.push(code);
    }
    return `\x1b[${out.join(';')}m`;
  });
}

// Whether a coloured cell sets a background: 48;2;r;g;b, 48;5;n or a basic 40-47 / 100-107 code, read
// parameter by parameter, so a foreground such as 38;2;80;138;43 never counts as the background 43.
function hasBackgroundColor(cell) {
  const text = String(cell || '');
  if (!text.includes('\x1b[')) return false;
  for (const match of text.matchAll(/\x1b\[([0-9;]*)m/g)) {
    const codes = match[1] === '' ? [0] : match[1].split(';').map(Number);
    for (let index = 0; index < codes.length; index += 1) {
      const code = codes[index];
      if (code === 48) return true;
      if (code === 38) { index += codes[index + 1] === 2 ? 4 : codes[index + 1] === 5 ? 2 : 0; continue; }
      if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) return true;
    }
  }
  return false;
}

module.exports = {
  getColorConfig,
  hasBackgroundColor,
  getResolvedDisplayColors,
  applyColor,
  colorizeLegend,
  dimCell,
  foregroundRgb,
};
