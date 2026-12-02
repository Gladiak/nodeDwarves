'use strict';

// Function: clearScreen.
function clearScreen() {
  process.stdout.write('\x1b[2J');
}

// Function: moveCursorHome.
function moveCursorHome() {
  process.stdout.write('\x1b[H');
}

// Function: hideCursor.
function hideCursor() {
  process.stdout.write('\x1b[?25l');
}

// Function: showCursor.
function showCursor() {
  process.stdout.write('\x1b[?25h');
}

// The alternate screen keeps the player's console untouched: the game draws there and leaving it brings
// back what the terminal showed before launch, with colours reset and the cursor visible.
let alternateScreenActive = false;

// Switch an interactive terminal to the alternate screen (no-op when piped or already active).
function enterAlternateScreen(output = process.stdout) {
  if (alternateScreenActive || !output.isTTY) return;
  alternateScreenActive = true;
  output.write('\x1b[?1049h\x1b[H\x1b[2J');
}

// Leave the alternate screen and restore the terminal (safe to call more than once, also on exit).
function leaveAlternateScreen(output = process.stdout) {
  if (!alternateScreenActive) return;
  alternateScreenActive = false;
  output.write('\x1b[0m\x1b[?25h\x1b[?1049l');
}

module.exports = {
  enterAlternateScreen,
  leaveAlternateScreen,
  clearScreen,
  moveCursorHome,
  hideCursor,
  showCursor,
};
