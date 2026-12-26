// What the desktop app tells the game's page (window.aosApp, read by web/menu.js): that it is the
// app and its version, when an update is downloaded (restartToUpdate() installs it now, else it
// installs on quitting), and when a version is out that this copy cannot install itself.
const { contextBridge, ipcRenderer } = require('electron');

let ready = null;
let out = null;
const readyListeners = [];
const outListeners = [];
ipcRenderer.on('update-ready', (_event, version) => {
  ready = String(version);
  for (const f of readyListeners) f(ready);
});
ipcRenderer.on('update-available', (_event, info) => {
  out = { version: String(info.version), url: info.url || null };
  for (const f of outListeners) f(out);
});

contextBridge.exposeInMainWorld('aosApp', {
  version: ipcRenderer.sendSync('app-version'),
  onUpdateReady(f) { if (ready) f(ready); readyListeners.push(f); },
  onUpdateAvailable(f) { if (out) f(out); outListeners.push(f); },
  restartToUpdate: () => ipcRenderer.send('restart-to-update'),
});
