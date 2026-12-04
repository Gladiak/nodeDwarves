'use strict';

// Explorers' Guild gate (`display.guild_gate`): the scene the guild panel shows while the guild is off in a
// game. A sealed dwarven gate carved into the foot of a snowy peak, between two farther ranges, in CP437
// shaded relief: light from the left, so every peak has a dense lit face and a sparse shaded one, and each
// farther range is drawn in sparser glyphs and dimmer colours. The mountains are generated for the panel's
// size from fixed peak shares, the gate is one of two fixed templates (large, compact) and nothing is drawn
// when even the compact one does not fit. The torches flicker, the runes pulse and a few stars twinkle on
// the presentation clock (`animationMs`, wall clock); without a clock the scene is still. Read-only, pure
// on (size, clock, settings): no state, no `Math.random`.

const DEFAULTS = {
  enabled: true,
  animations: true,
  frame_ms: 160,
  rune_period_ms: 4200,
  twinkle_share: 0.12,
};

// Mountain ranges, back to front: peaks as [x share, top-row share, columns per row], glyphs and colours per face.
const RANGES = [
  {
    peaks: [[0.05, 0.27, 1.7], [0.20, 0.13, 1.9], [0.33, 0.24, 1.7], [0.68, 0.22, 1.8], [0.82, 0.10, 2.0], [0.96, 0.26, 1.7]],
    snowRows: 3,
    glyphs: { snowLit: '▒', snowShade: '░', lit: '░', shade: '·' },
    keys: { snow: 'guild_far_snow', snowShade: 'guild_far', rock: 'guild_far', rockShade: 'guild_far_shade' },
  },
  {
    peaks: [[0.11, 0.40, 1.5], [0.27, 0.35, 1.6], [0.74, 0.34, 1.6], [0.90, 0.41, 1.5]],
    snowRows: 2,
    glyphs: { snowLit: '█', snowShade: '▒', lit: '▒', shade: '░' },
    keys: { snow: 'guild_mid_snow', snowShade: 'guild_mid', rock: 'guild_mid', rockShade: 'guild_mid_shade' },
  },
];
// The guild's own mountain: the main peak's slope is fitted so the gate sits inside its foot.
const MAIN_RANGE = {
  shoulders: [[0.39, 0.33, 1.7], [0.615, 0.31, 1.7]],
  snowRows: 5,
  glyphs: { snowLit: '█', snowShade: '▓', lit: '▓', shade: '▒' },
  keys: { snow: 'guild_snow', snowShade: 'guild_snow_shade', rock: 'guild_rock', rockShade: 'guild_rock_shade' },
};

const RUNE_GLYPHS = new Set(['Φ', 'Ω', 'Σ', '♦', '╬']);
const FLAMES = ['☼', '☼', '*', '☼', '°', '☼'];
const TORCH_KEYS = ['menu_torch_a', 'menu_torch_b', 'menu_torch_c', 'menu_torch_b'];

// Mirror one gate row left to right.
function mirror(text) {
  const swap = { '▐': '▌', '▌': '▐' };
  return Array.from(text).reverse().map((char) => swap[char] || char).join('');
}

// Centre a text in a field of `size` cells.
function centre(text, size) {
  const length = Array.from(text).length;
  const left = Math.max(0, Math.floor((size - length) / 2));
  return ' '.repeat(left) + text + ' '.repeat(Math.max(0, size - left - length));
}

// The two gate templates: rows of equal width, drawn bottom-aligned on the main peak.
function gateTemplate(kind) {
  if (kind === 'large') {
    const door = [
      '    ▄▄▄██████▄▄▄    ',
      '  ▄█▀▀▓▓▓▓▓▓▓▓▀▀█▄  ',
      ' █▀▓▓▓▓▓▓║║▓▓▓▓▓▓▀█ ',
      ' █▓■▓▓▓▓▓║║▓▓▓▓▓■▓█ ',
      ' █▓▓▓▓▓▓▓║║▓▓▓▓▓▓▓█ ',
      ' █▓■▓▓▓▓o║║o▓▓▓▓■▓█ ',
      ' █▓▓▓▓▓▓▓║║▓▓▓▓▓▓▓█ ',
      ' █▓■▓▓▓▓▓║║▓▓▓▓▓■▓█ ',
      '▄█▓▓▓▓▓▓▓║║▓▓▓▓▓▓▓█▄',
    ];
    const side = [' ▐██▌       ', ' ▐██▌  ☼    ', ' ▐██▌  ¥    ', ' ▐██▌       ', ' ▐██▌       ',
      ' ▐██▌       ', ' ▐██▌       ', ' ▐██▌       ', '▄▐██▌▄▄▄▄▄▄▄'];
    const runes = 'Φ ═╬═ Ω ═╬═ Σ ═╬═ ♦ ═╬═ Σ ═╬═ Ω ═╬═ Φ';
    return [
      '▄'.repeat(44),
      `█▀╔${'═'.repeat(38)}╗▀█`,
      `█ ║${centre(runes, 38)}║ █`,
      `█▄╚${'═'.repeat(38)}╝▄█`,
      ...door.map((row, index) => side[index] + row + mirror(side[index])),
      `▐${'▀'.repeat(42)}▌`,
      `▄▄${'▀'.repeat(44)}▄▄`,
      `▄▄${'▀'.repeat(48)}▄▄`,
    ];
  }
  const door = [
    '   ▄▄██████▄▄   ',
    ' ▄█▀▓▓▓▓▓▓▓▓▀█▄ ',
    ' █▓■▓▓▓║║▓▓▓■▓█ ',
    ' █▓▓▓▓o║║o▓▓▓▓█ ',
    '▄█▓■▓▓▓║║▓▓▓■▓█▄',
  ];
  const side = ['▐█▌    ', '▐█▌ ☼  ', '▐█▌ ¥  ', '▐█▌    ', '▐█▌▄▄▄▄'];
  return [
    '▄'.repeat(30),
    `█╔${'═'.repeat(26)}╗█`,
    `█║${centre('Φ ╬ Ω ╬ Σ ╬ ♦ ╬ Σ ╬ Ω ╬ Φ', 26)}║█`,
    `█╚${'═'.repeat(26)}╝█`,
    ...door.map((row, index) => side[index] + row + mirror(side[index])),
    `▐${'▀'.repeat(28)}▌`,
    `▄▄${'▀'.repeat(30)}▄▄`,
  ];
}

const LINTEL_GLYPHS = new Set(['═', '╔', '╗', '╚', '╝', '║']);

// Colour key of one gate glyph on template row `row` (rows 1-3 are the rune lintel; spaces are the dark recess).
function gateKey(char, row) {
  if (char === '☼') return TORCH_KEYS[0];
  if (RUNE_GLYPHS.has(char)) return 'guild_rune';
  if (row >= 1 && row <= 3 && LINTEL_GLYPHS.has(char)) return 'guild_rune';
  if (char === '▓' || char === '║') return 'guild_door';
  if (char === '■' || char === 'o' || char === '¥') return 'guild_metal';
  return 'guild_stone';
}

// Deterministic hash of a cell (and frame) in [0, 1).
function cellHash(x, y, frame = 0) {
  let value = (Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(frame + 1, 83492791)) ^ 0x5bf03635;
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

// The settings with defaults and safe bounds.
function getGateSettings(config) {
  const raw = (config && config.display && config.display.guild_gate) || {};
  const number = (value, fallback, min, max) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback);
  return {
    enabled: raw.enabled !== false,
    animations: raw.animations !== false,
    frameMs: number(raw.frame_ms, DEFAULTS.frame_ms, 40, 5000),
    runePeriodMs: number(raw.rune_period_ms, DEFAULTS.rune_period_ms, 500, 60000),
    twinkleShare: number(raw.twinkle_share, DEFAULTS.twinkle_share, 0, 1),
  };
}

// Which gate fits a scene of this size (null when none does).
function gateKind(width, height) {
  if (width >= 64 && height >= 22) return 'large';
  if (width >= 36 && height >= 13) return 'compact';
  return null;
}

// The ridge of a set of peaks at column x: the lowest row any peak reaches there, and the peak that owns it.
function ridgeAt(peaks, x) {
  let best = { row: Infinity, px: 0, top: 0 };
  for (const peak of peaks) {
    const row = peak.top + Math.abs(x - peak.px) / peak.slope;
    if (row < best.row) best = { row, px: peak.px, top: peak.top };
  }
  return best;
}

// Peaks of a range in cells for a scene of this size.
function placePeaks(shares, width, height) {
  const aspect = (width / 112) / (height / 30);
  return shares.map(([fx, fy, slope]) => ({
    px: Math.round(fx * (width - 1)),
    top: Math.round(fy * height),
    slope: Math.max(0.6, slope * aspect),
  }));
}

const sceneCache = new Map();
const SCENE_CACHE_LIMIT = 8;

// The still scene of one size: glyph and colour key per cell, plus the cells that animate.
function buildScene(width, height) {
  const cacheKey = `${width}x${height}`;
  if (sceneCache.has(cacheKey)) return sceneCache.get(cacheKey);
  const kind = gateKind(width, height);
  if (!kind) return null;
  const chars = Array.from({ length: height }, () => new Array(width).fill(' '));
  const keys = Array.from({ length: height }, () => new Array(width).fill(null));
  const put = (x, y, char, key) => {
    if (y < 0 || y >= height || x < 0 || x >= width) return;
    chars[y][x] = char;
    keys[y][x] = key;
  };
  const stars = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const roll = cellHash(x, y);
      if (roll < 0.016) put(x, y, '·', 'guild_star');
      else if (roll < 0.022) put(x, y, '∙', 'guild_star');
      else if (roll < 0.025) put(x, y, '*', 'guild_star');
    }
  }
  const template = gateTemplate(kind);
  const gateWidth = Math.max(...template.map((row) => Array.from(row).length));
  const gateTop = height - template.length;
  const centreX = Math.floor((width - 1) / 2);
  const mainTop = Math.max(1, Math.round(height * 0.07));
  const mainSlope = Math.min(2.6, Math.max(1, (gateWidth / 2 + 3) / Math.max(1, gateTop - mainTop)));
  const ranges = [
    ...RANGES.map((range) => ({ ...range, peaks: placePeaks(range.peaks, width, height) })),
    {
      ...MAIN_RANGE,
      peaks: [{ px: centreX, top: mainTop, slope: mainSlope }, ...placePeaks(MAIN_RANGE.shoulders, width, height)],
    },
  ];
  for (const range of ranges) {
    for (let x = 0; x < width; x += 1) {
      const { row, px, top } = ridgeAt(range.peaks, x);
      if (!Number.isFinite(row) || row >= height) continue;
      const lit = x < px;
      const firstRow = Math.max(0, Math.floor(row));
      const halfCell = row - Math.floor(row) >= 0.5;
      for (let y = firstRow; y < height; y += 1) {
        const snowy = y - top < range.snowRows + (cellHash(x, 3) < 0.4 ? 1 : 0);
        let char = snowy ? (lit ? range.glyphs.snowLit : range.glyphs.snowShade) : (lit ? range.glyphs.lit : range.glyphs.shade);
        if (x === px && y === top) char = '▲';
        else if (y === firstRow && halfCell) char = '▄';
        put(x, y, char, snowy ? (lit ? range.keys.snow : range.keys.snowShade) : (lit ? range.keys.rock : range.keys.rockShade));
      }
    }
  }
  const gateCells = new Set();
  const torches = [];
  const runes = [];
  template.forEach((row, index) => {
    const cells = Array.from(row);
    const x0 = centreX - Math.floor(cells.length / 2) + 1;
    cells.forEach((char, offset) => {
      const x = x0 + offset;
      const y = gateTop + index;
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      put(x, y, char, char === ' ' ? null : gateKey(char, index));
      gateCells.add(y * width + x);
      if (char === '☼') torches.push({ x, y });
      else if (RUNE_GLYPHS.has(char)) runes.push({ x, y });
    });
  });
  // Pines on the lower slopes, thinning upwards, never on the gate or its stairs.
  const forestRows = Math.min(6, Math.max(3, Math.round(height * 0.2)));
  for (let y = height - forestRows; y < height; y += 1) {
    const depth = (y - (height - forestRows)) / forestRows;
    for (let x = 0; x < width; x += 1) {
      if (gateCells.has(y * width + x) || Math.abs(x - centreX) <= gateWidth / 2 + 1) continue;
      const roll = cellHash(x * 7, y * 11);
      if (roll < 0.08 + depth * 0.45) put(x, y, roll < 0.05 + depth * 0.3 ? '♠' : '♣', 'guild_pine');
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) if (keys[y][x] === 'guild_star') stars.push({ x, y, char: chars[y][x] });
  }
  const scene = { kind, chars, keys, torches, runes, stars };
  if (sceneCache.size >= SCENE_CACHE_LIMIT) sceneCache.delete(sceneCache.keys().next().value);
  sceneCache.set(cacheKey, scene);
  return scene;
}

// Rows of the scene for one moment: { text, spans } each exactly `width` cells (null when the gate does not fit
// or the scene is off). Without a finite clock, or with the animations off, the scene is still.
function buildGuildGateLines(width, height, config, animationMs) {
  const settings = getGateSettings(config);
  const cols = Math.floor(Number(width) || 0);
  const rows = Math.floor(Number(height) || 0);
  if (!settings.enabled || cols <= 0 || rows <= 0) return null;
  const scene = buildScene(cols, rows);
  if (!scene) return null;
  const chars = scene.chars.map((row) => row.slice());
  const keys = scene.keys.map((row) => row.slice());
  if (settings.animations && Number.isFinite(animationMs)) {
    const frame = Math.floor(animationMs / settings.frameMs);
    scene.torches.forEach((torch, index) => {
      const phase = frame + index * 3;
      chars[torch.y][torch.x] = FLAMES[Math.floor(cellHash(torch.x, phase) * FLAMES.length)];
      keys[torch.y][torch.x] = TORCH_KEYS[phase % TORCH_KEYS.length];
    });
    const wave = (animationMs / settings.runePeriodMs) * Math.PI * 2;
    scene.runes.forEach((rune, index) => {
      if (Math.sin(wave - index * 0.55) > 0.35) keys[rune.y][rune.x] = 'guild_rune_glow';
    });
    const slow = Math.floor(frame / 4);
    for (const star of scene.stars) {
      if (cellHash(star.x, star.y, slow) < settings.twinkleShare) {
        chars[star.y][star.x] = star.char === '·' ? '∙' : '*';
        keys[star.y][star.x] = 'guild_star_bright';
      }
    }
  }
  return chars.map((row, y) => ({ text: row.join(''), spans: runsOf(keys[y]) }));
}

// Colour spans of one row: runs of the same key.
function runsOf(rowKeys) {
  const spans = [];
  let start = 0;
  for (let x = 1; x <= rowKeys.length; x += 1) {
    if (x < rowKeys.length && rowKeys[x] === rowKeys[start]) continue;
    if (rowKeys[start]) spans.push({ start, end: x, colorKey: rowKeys[start] });
    start = x;
  }
  return spans;
}

module.exports = { buildGuildGateLines, getGateSettings, gateKind };
