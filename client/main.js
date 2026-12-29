// Ace of Spades for desktop (Electron): the website's game from files that come with the app, in a
// window of its own, with no browser around it.
//
// - The game's files (mobile/web.mjs with AOS_APP=desktop: the built site and a config.js naming
//   the site's relay and lobby) are served as https://localhost/, the same page address as the
//   Android app's, which the relay and the lobby already accept. Every other request goes out
//   to the network as usual.
// - Updates from the repository's GitHub Releases (electron-updater; updates.js): checked on start
//   and every 4 hours, downloaded in the background; the main menu then offers "restart" (never
//   mid-game), else it installs on quitting.
// - No menu bar and so no browser shortcuts (Ctrl+W, Ctrl+R...): every key goes to the game. F11
//   toggles full screen. Links open in the system browser (policy.js).
//
// Switches:
//   --site=DIR          serve another folder (default: the packaged game, or build/app-site when
//                       run with `npm start`)
//   --test-window       for tests: never shown, muted, no update check
//   --no-update         no update check
//   --user-data=DIR     keep settings and saves in DIR (tests)

const { app, BrowserWindow, protocol, net, shell, Menu, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const { updateMode, macDeveloperSigned, setupUpdates } = require('./updates');
const { externalOk, permissionOk, gameFile } = require('./policy');

const REPO = (() => { try { return require('./package.json').aosRepo || null; } catch { return null; } })()
  || 'AgitationSkeleton/aceofspades_html5';
const openOutside = (url) => { if (externalOk(url, REPO)) shell.openExternal(url); };

const arg = (name) => {
  const a = process.argv.find((x) => x === name || x.startsWith(name + '='));
  return a === undefined ? null : a.slice(name.length + 1);
};
const TEST = arg('--test-window') !== null;
// Linux: through X11 (XWayland) unless told otherwise. On Wayland, full screen kept Alt+Tab from
// working and the captured mouse stopped short of looking all the way up or down; X11 has neither
// problem. --ozone-platform=wayland (or AOS_WAYLAND=1) keeps Wayland.
if (process.platform === 'linux' && arg('--ozone-platform') === null && !process.env.AOS_WAYLAND) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}
if (arg('--user-data')) app.setPath('userData', path.resolve(arg('--user-data')));

const GAME = path.resolve(arg('--site')
  || (app.isPackaged ? path.join(process.resourcesPath, 'game') : path.join(__dirname, '..', 'build', 'app-site')));
const PAGE = 'https://localhost/';

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.ttf': 'font/ttf', '.txt': 'text/plain',
};

function serveGame() {
  protocol.handle('https', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'localhost') return net.fetch(request, { bypassCustomProtocolHandlers: true });
    const file = gameFile(path, GAME, url.pathname);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response('not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    return new Response(res.body, { status: 200, headers: { 'content-type': type, 'cache-control': 'no-cache' } });
  });
}

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: '#000000',
    title: 'Ace of Spades',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: !TEST,
    },
  });
  Menu.setApplicationMenu(null);
  const wc = win.webContents;
  if (TEST) wc.setAudioMuted(true);
  else win.once('ready-to-show', () => win.show());
  wc.loadURL(PAGE);

  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith(PAGE)) return;
    e.preventDefault();
    openOutside(url);
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.session.setPermissionRequestHandler((_wc, permission, callback) => callback(permissionOk(permission)));
  wc.session.setPermissionCheckHandler((_wc, permission) => permissionOk(permission));

  wc.setIgnoreMenuShortcuts(true);
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !input.isAutoRepeat) {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });
  win.on('closed', () => { win = null; });
}

let updater = null;
const toPage = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

function checkForUpdates() {
  if (!app.isPackaged || TEST || arg('--no-update') !== null) return;
  try {
    const { autoUpdater } = require('electron-updater');
    updater = setupUpdates({
      autoUpdater,
      mode: updateMode({
        platform: process.platform, env: process.env, exePath: process.execPath,
        exists: fs.existsSync, macSigned: () => macDeveloperSigned(execFileSync, process.execPath),
      }),
      send: toPage,
      releasesPage: (v) => `https://github.com/${REPO}/releases/tag/v${v}`,
    });
  } catch {
    // no updates, then
  }
}

ipcMain.on('app-version', (event) => { event.returnValue = app.getVersion(); });
// the page asks only from its main menu, never mid-game
ipcMain.on('restart-to-update', (event) => { if (event.sender === win?.webContents) updater?.restart(); });

// One window: a second start brings the first back.
if (!app.requestSingleInstanceLock() && !TEST) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    serveGame();
    createWindow();
    checkForUpdates();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => app.quit());
}
