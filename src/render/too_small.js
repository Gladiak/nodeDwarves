'use strict';

const { t } = require('../i18n');

// The screen a colony shows when its world is larger than the terminal (DESKTOP.md step 3, decision 10.4): a colony
// keeps the world it was founded with, so one founded in the desktop window (190x60) or in a larger terminal is not
// drawn broken in a smaller one; the terminal says how large it needs to be instead. Plain text, no colours, as
// many lines as the screen has, every line as wide as the screen. Pure.

// Wrap `text` to `width` columns at spaces.
function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (!line) line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.map((entry) => (entry.length > width ? entry.slice(0, width) : entry));
}

// The notice frame for a screen of `screen.columns` x `screen.rows` and a world of `world.columns` x `world.rows`.
function buildTooSmallFrame(config, screen, world) {
  const columns = Math.max(1, Math.floor(screen.columns));
  const rows = Math.max(1, Math.floor(screen.rows));
  const width = Math.max(1, Math.min(columns - 4, 72));
  const message = [
    ...wrap(t(config, 'notices.screen_too_small', { world: `${world.columns}x${world.rows}`, screen: `${columns}x${rows}` }), width),
    '',
    ...wrap(t(config, 'notices.screen_too_small_hint'), width),
  ];
  const top = Math.max(0, Math.floor((rows - message.length) / 2));
  const lines = [];
  for (let y = 0; y < rows; y += 1) {
    const text = message[y - top] || '';
    const left = Math.max(0, Math.floor((columns - text.length) / 2));
    lines.push(`${' '.repeat(left)}${text}`.padEnd(columns, ' ').slice(0, columns));
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { buildTooSmallFrame };
