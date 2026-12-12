'use strict';

const { getTerminalSize } = require('../runtime');
const { enterAlternateScreen, leaveAlternateScreen } = require('../terminal');

// The game's host (DESKTOP.md step 1): where frames go, where keys come from and how large the screen is. The game
// (`src/runtime/game_app.js`) touches only its host, so the same game runs in a terminal (this host) or in the
// desktop window (`desktop/host.js`, which gives it virtual streams of the same shape).
//
// A host offers:
//   input, output            the streams the start menu and the Seven Kingdoms loop read and write
//   interactive()            whether a player is at the keys (the start menu needs one)
//   size(display)            the screen in cells { columns, rows }, one row kept free so a frame never scrolls
//   worldSize(display)       the size a new colony is founded at (the terminal: its own size)
//   write(text)              raw output
//   writeFrame(frame)        one game frame, drawn from the top-left corner
//   onInput(fn), onResize(fn) listeners, each returning its remover
//   enterScreen(), leaveScreen(), clear(), hideCursor(), showCursor()
//   release()                the keys given back to the console (raw mode off, input paused)
//   error(text), exit(code), setExitCode(code)

// The terminal host on the process's own streams (or the streams given, for tests).
function createTerminalHost({ input = process.stdin, output = process.stdout, errors = process.stderr,
  exit = (code) => process.exit(code) } = {}) {
  return {
    kind: 'terminal',
    input,
    output,
    interactive: () => Boolean(input.isTTY && output.isTTY),
    size: (display) => getTerminalSize(display, output),
    worldSize: (display) => getTerminalSize(display, output),
    write: (text) => output.write(text),
    writeFrame: (frame) => output.write(`\x1b[H${typeof frame === 'string' ? frame : frame.toAnsi()}`),
    onInput(fn) {
      if (!input.isTTY) return () => {};
      input.setRawMode(true);
      input.resume();
      const listener = (chunk) => fn(chunk.toString('utf8'));
      input.on('data', listener);
      return () => input.removeListener('data', listener);
    },
    onResize(fn) {
      if (!output.isTTY) return () => {};
      const listener = () => fn();
      output.on('resize', listener);
      return () => output.removeListener('resize', listener);
    },
    // The alternate screen keeps the player's console untouched (only on an interactive terminal).
    enterScreen() {
      if (input.isTTY) enterAlternateScreen(output);
    },
    // Leave the alternate screen (safe to call more than once, also on exit); piped output ends its last line.
    leaveScreen({ newline = false } = {}) {
      if (output.isTTY) leaveAlternateScreen(output);
      else if (newline) output.write('\n');
    },
    clear: () => output.write('\x1b[2J'),
    hideCursor: () => output.write('\x1b[?25l'),
    showCursor: () => output.write('\x1b[?25h'),
    release() {
      if (input.isTTY) input.setRawMode(false);
      input.pause();
    },
    error: (text) => errors.write(text),
    exit,
    setExitCode: (code) => { process.exitCode = code; },
  };
}

module.exports = { createTerminalHost };
