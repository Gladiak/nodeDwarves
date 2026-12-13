'use strict';

// The renderer's narrow bridge (DESKTOP.md 3): the game's message port handed to the page, the window's menu
// commands passed in, and two requests out (fullscreen, drawing in software when WebGL fails). The page gets no Node and no Electron API.
const { ipcRenderer } = require('electron');

ipcRenderer.on('game-port', (event, options) => {
  window.postMessage({ nodeDwarves: 'game-port', options }, '*', event.ports);
});

ipcRenderer.on('window-command', (event, command) => {
  window.postMessage({ nodeDwarves: 'window-command', command }, '*');
});

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || event.data.nodeDwarves !== 'to-main') return;
  if (event.data.action === 'fullscreen') ipcRenderer.send('window', 'fullscreen');
  if (event.data.action === 'software-gl') ipcRenderer.send('window', 'software-gl');
});
