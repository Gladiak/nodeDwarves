'use strict';

// Desktop window contracts (DESKTOP.md): the game behind a host (step 1). The terminal host on fake streams: frames
// drawn from the top-left corner, raw keys only on a TTY with a remover, the size of its own output one row short,
// the alternate screen entered and left once, the keys given back, exit and errors through the host; the game
// object built on it without touching the process's streams.

const assert = require('assert');
const { EventEmitter } = require('events');
const config = require('../../config.json');
const { createTerminalHost } = require('../../src/runtime/terminal_host');
const { createGameApp } = require('../../src/runtime/game_app');

// A fake terminal stream pair: input with raw mode, output capturing what is written.
function fakeStreams({ tty = true, columns = 120, rows = 40 } = {}) {
  const input = new EventEmitter();
  Object.assign(input, {
    isTTY: tty,
    raw: false,
    paused: true,
    setRawMode(mode) { input.raw = mode; return input; },
    resume() { input.paused = false; return input; },
    pause() { input.paused = true; return input; },
  });
  const output = new EventEmitter();
  const written = [];
  Object.assign(output, { isTTY: tty, columns, rows, write(text) { written.push(String(text)); return true; } });
  const errors = { lines: [], write(text) { errors.lines.push(String(text)); return true; } };
  return { input, output, written, errors };
}

// Step 1: the terminal host.
function validateTerminalHost() {
  const streams = fakeStreams();
  const exits = [];
  const host = createTerminalHost({ input: streams.input, output: streams.output, errors: streams.errors, exit: (code) => exits.push(code) });
  assert.equal(host.kind, 'terminal');
  assert.equal(host.interactive(), true);
  assert.deepEqual(host.size(config.display), { columns: 120, rows: 39 }, 'the size keeps one row free');
  assert.deepEqual(host.worldSize(config.display), host.size(config.display), 'a terminal founds a colony at its own size');

  host.writeFrame('abc');
  host.writeFrame({ toAnsi: () => 'xyz' });
  assert.deepEqual(streams.written.splice(0), ['\x1b[Habc', '\x1b[Hxyz'], 'frames are drawn from the top-left corner');

  const keys = [];
  const remove = host.onInput((text) => keys.push(text));
  assert.equal(streams.input.raw, true, 'keys are read raw');
  assert.equal(streams.input.paused, false);
  streams.input.emit('data', Buffer.from('\x1b[A', 'utf8'));
  remove();
  streams.input.emit('data', Buffer.from('q', 'utf8'));
  assert.deepEqual(keys, ['\x1b[A'], 'a removed listener hears nothing');

  let resized = 0;
  const removeResize = host.onResize(() => { resized += 1; });
  streams.output.emit('resize');
  removeResize();
  streams.output.emit('resize');
  assert.equal(resized, 1);

  host.enterScreen();
  host.enterScreen();
  host.leaveScreen();
  host.leaveScreen();
  assert.deepEqual(streams.written.splice(0), ['\x1b[?1049h\x1b[H\x1b[2J', '\x1b[0m\x1b[?25h\x1b[?1049l'],
    'the alternate screen is entered and left once');

  host.release();
  assert.equal(streams.input.raw, false, 'the keys go back to the console');
  assert.equal(streams.input.paused, true);
  host.error('boom\n');
  assert.deepEqual(streams.errors.lines, ['boom\n']);
  host.exit(3);
  assert.deepEqual(exits, [3]);

  // Piped streams: no player at the keys, no raw mode, the last line ended on leaving.
  const piped = fakeStreams({ tty: false });
  const pipedHost = createTerminalHost({ input: piped.input, output: piped.output, errors: piped.errors, exit: () => {} });
  assert.equal(pipedHost.interactive(), false);
  pipedHost.onInput(() => {});
  assert.equal(piped.input.raw, false);
  pipedHost.enterScreen();
  pipedHost.leaveScreen({ newline: true });
  assert.deepEqual(piped.written, ['\n']);
  assert.deepEqual(pipedHost.size(config.display), { columns: config.display.width, rows: config.display.height },
    'piped output takes the configured size');
}

// Step 1: the game object is built on a host without starting or touching the process's streams.
function validateGameObject() {
  const streams = fakeStreams();
  const host = createTerminalHost({ input: streams.input, output: streams.output, errors: streams.errors, exit: () => {} });
  const app = createGameApp(host, { argv: [] });
  assert.equal(typeof app.run, 'function');
  assert.equal(typeof app.stop, 'function');
  assert.deepEqual(streams.written, [], 'building the game draws nothing');
  assert.equal(streams.input.listenerCount('data'), 0, 'building the game reads no key');
}

validateTerminalHost();
validateGameObject();
console.log('desktop contracts ok');
