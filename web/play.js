// One player's game: the WebAssembly client, its overlays and pause menu, and its gamepad.
// play.html?ip=host:port[&slot=1..4][&kb=0|1][&pad=any|none|<index>][&mute=1][&embedded=1]
'use strict';

const P = AOS.params;
const addr = AOS.parseAddress(P.get('ip'));
const slot = Math.max(1, Math.min(4, Number(P.get('slot')) || 1));
const embedded = P.get('embedded') === '1' && window.parent !== window;
const useKeyboard = P.get('kb') !== '0';
const padMode = P.get('pad') || 'any';
const muted = P.get('mute') === '1';
const players = Math.max(1, Math.min(4, Number(P.get('players')) || 1));
const touchSeat = P.get('touch') === '1';   // a splitscreen touch player: controls always on
const padOnly = embedded && !useKeyboard && !touchSeat;
// a LAN game (web/lan.js): the menu page owns the connection and hands this player its link
const lanCode = embedded ? String(P.get('lan') || '') : '';
// screensaver (menu.js): spectate the bots, no menus, any key, click, tap or button ends it
const saver = embedded && P.get('screensaver') === '1';
let lanLink = null;
if (lanCode) { try { lanLink = window.parent.AOS_LAN_LINK?.(slot) || null; } catch (e) { /* no menu page */ } }

const canvas = document.getElementById('canvas');
// a gamepad-only player must never take the mouse from the keyboard player's view
if (!useKeyboard) canvas.requestPointerLock = () => {};
else {
  // Raw mouse movement for the lock (as ShareQuake and Zandronum HTML5 do): with the OS's
  // pointer acceleration in the way, Chrome on Windows now and then reports one huge
  // movementX/Y and the camera whips around. Every lock request goes through here, including
  // Emscripten GLFW's own (its click handler and glfwSetInputMode). Firefox has no
  // unadjustedMovement: it gets a plain lock.
  const plainLock = canvas.requestPointerLock.bind(canvas);
  canvas.requestPointerLock = (...args) => {
    let p;
    try { p = plainLock({ unadjustedMovement: true }); } catch (e) { return plainLock(); }
    return p?.catch?.((e) => (e?.name === 'NotSupportedError' ? plainLock() : undefined));
  };
}
const $ = (id) => document.getElementById(id);
let profile = AOS.loadProfile(slot);
let running = false;     // the runtime has started main()
let connected = false;
let ended = false;       // disconnected: only the end screen from here on
let menuOpen = false;
let gameMode = '';       // the host's mode (extras.c "M"), '' on other servers
let settingsUi = null;

// ---- status overlay ----
function status(title, text, buttons = []) {
  $('status').hidden = !title;
  $('status-title').textContent = title || '';
  $('status-text').textContent = text || '';
  const box = $('status-buttons');
  box.innerHTML = '';
  for (const [label, fn] of buttons) {
    const b = el('button', 'nav', label);
    b.onclick = fn;
    box.append(b);
  }
  box.querySelector('button')?.focus();
}

function leave() {
  try { if (running) Module._web_disconnect(); } catch (e) { /* not started */ }
  if (embedded) window.parent.postMessage({ type: 'aos-leave', slot }, location.origin);
  else location.href = 'index.html';
}
const reconnect = () => location.reload();

function ended_(reason) {
  if (ended) return;
  ended = true;
  connected = false;
  closeMenu(false);
  document.exitPointerLock?.();
  status('Disconnected', reason || 'The connection was closed.', [['Reconnect', reconnect], ['Main menu', leave]]);
  if (embedded) window.parent.postMessage({ type: 'aos-ended', slot, reason }, location.origin);
}

if (!addr) {
  status('No server', 'Invalid server address.', [['Main menu', leave]]);
  throw new Error('no address');
}
if (lanCode && !lanLink) {
  status('LAN game over', 'This LAN game has ended.', [['Main menu', leave]]);
  throw new Error('no LAN link');
}
if (lanCode && !/^[A-Z]{4}$/.test(lanCode)) $('m-copy').hidden = true;   // (no code to share)
const serverLabel = lanCode ? (/^[A-Z]{4}$/.test(lanCode) ? `LAN game ${lanCode}` : 'LAN game') : addr.text;
document.title = `${serverLabel} - Ace of Spades`;
$('menu-server').textContent = serverLabel;
status('Loading...', 'Downloading the game');

// ---- canvas size: the page area in device pixels (at most 2x) ----
function pixelSize() {
  const s = AOS.renderScale(profile, players) * autoRes.factor();
  return [Math.max(64, Math.round(window.innerWidth * s)), Math.max(64, Math.round(window.innerHeight * s))];
}

// ---- Resolution on Auto follows the frame rate: a game that keeps running under 40 frames a
// second draws at a lower resolution, a fifth less a step, down to half. A step that does not
// help (the processor is what is slow, not the graphics) is taken back and no more are tried; at
// 57 or more for a while it steps back up. Remembered for the next game on this device. ----
// Frame rate (Settings): the screen's own, half of it, or 60 / 40 / 30 a second (the game skips
// frames to keep to it: web_frame_cap). An old "Half frame rate" tick is Half.
const frameRateMode = () => (['screen', 'half', '60', '40', '30'].includes(profile.frameRate) ? profile.frameRate : profile.halfRate ? 'half' : 'screen');
function applyFrameRate() {
  if (!Module._web_frame_interval) return;
  const f = frameRateMode();
  Module._web_frame_interval(f === 'half' ? 2 : 1);
  Module._web_frame_cap?.(/^\d+$/.test(f) ? Number(f) : 0);
}
const autoRes = (() => {
  const KEY = 'aos.autoRes', STEP = 0.8, MIN = 0.5, LOW = 40, HIGH = 57, SPAN = 4;
  let f = 1;
  try { f = Math.min(1, Math.max(MIN, Number(localStorage.getItem(KEY)) || 1)); } catch (e) { /* none kept */ }
  let n = 0, sum = 0, skip = 0, before = 0, last = 0, highs = 0, noDown = false, noUp = false;
  // (not under automation, where headless software drawing is always slow and tests expect the
  // size they set, unless a test asks for it: AOS_AUTORES_TEST)
  const on = () => (!profile.resolution || profile.resolution === 'auto') && (!navigator.webdriver || !!window.AOS_AUTORES_TEST);
  function set(v) {
    f = v;
    try { localStorage.setItem(KEY, String(v)); } catch (e) { /* private mode */ }
    n = sum = 0;
    skip = 30;   // (a resize remakes the font textures: a slow frame or two)
    if (running) Module._web_resize(...pixelSize());
  }
  // dt: seconds since the last animation frame; active: in the game, nothing over it
  function sample(dt, active) {
    if (!on() || !active || dt > 0.25) { n = sum = 0; return; }
    if (skip > 0) { skip--; return; }
    n++; sum += dt;
    if (sum < SPAN) return;
    const fps = n / sum;
    n = sum = 0;
    const was = last;
    last = 0;
    if (was < 0 && fps < before * 1.1) { noDown = true; set(Math.min(1, f / STEP)); return; }
    if (was > 0 && fps < LOW) { noUp = true; set(Math.max(MIN, f * STEP)); return; }
    if (fps < LOW && !noDown && f * STEP >= MIN - 1e-6) { before = fps; last = -1; set(f * STEP); return; }
    if (fps >= HIGH && f < 1 && !noUp) { if (++highs >= 3) { highs = 0; last = 1; set(Math.min(1, f / STEP)); } } else highs = 0;
  }
  return { factor: () => (on() ? f : 1), sample };
})();
let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (running) Module._web_resize(...pixelSize()); }, 100);
});

// ---- settings into the game ----
function writeConfig() {
  const [w, h] = pixelSize();
  (Module.FS || FS).writeFile('/config.ini', AOS.configIni(profile, w, h, muted));
}
function applySettings(p) {
  profile = p;
  if (!running) return;
  writeConfig();
  Module._web_apply_config();
  Module._web_pad_speed(profile.padLook * Math.PI / 180);
  applyFrameRate();
  Module._web_resize(...pixelSize());
  Module._web_set_chat_flip?.(profile.chatOrder === 'bottom' ? 1 : 0);
  Module._web_set_chat_format?.(AOS.chatFormatMask(profile));
  if (touch && !saver) touch.show(touch.mode() === 'on' || (touch.mode() === 'auto' && touch.active()));
}

// ---- the connection while the tab is in the background: no frames come, so a worker's timer (not
// held back like the page's own) runs the network ten times a second (web_net_service) ----
try {
  const tick = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 100);'], { type: 'text/javascript' })));
  tick.onmessage = () => { if (document.hidden && running && !ended && Module._web_net_service) Module._web_net_service(); };
} catch (e) { /* no workers: as before */ }

// ---- chat readable on any screen: never drawn smaller than 12 CSS px with touch controls (a phone
// draws the game at a low resolution) or 9 CSS px otherwise, and with touch controls drawn under
// their top row, away from the sticks (hud.c, web_text_min) ----
let textMinSent = -1;
setInterval(() => {
  if (!running || !Module._web_text_min) return;
  const c = document.getElementById('canvas');
  if (!c || !c.clientHeight) return;
  const touchOn = !!(touch && !saver && (touch.mode() === 'on' || (touch.mode() === 'auto' && touch.active())));
  const px = Math.round((touchOn ? 12 : 9) * c.height / c.clientHeight * 10) / 10;
  // (and with touch controls, chat under their top row of buttons: touch.js puts it in the top 15%)
  const top = touchOn ? 0.15 : 0;
  if (px + top !== textMinSent) { textMinSent = px + top; Module._web_text_min(px, top); }
}, 1000);

// ---- weapons the server bans (left off the weapon select screen) ----
// The relay knows them for its own server (from the piqueserver config); for others the game
// learns them from the server's messages, remembered here for a day.
const weaponsKey = 'aos.weaponsOff.' + addr.text.toLowerCase();
let weaponsOff = 0, weaponsFromRelay = false;
try {
  const w = JSON.parse(localStorage.getItem(weaponsKey) || 'null');
  if (w && Date.now() - w.at < 86400000) weaponsOff = w.mask & 7;
} catch (e) { /* none */ }
const pushWeapons = () => { if (running) Module._web_set_weapons(weaponsOff); };
// the player's own colour, for free-for-all games on a LAN host (the game sends it when needed)
const pushColor = () => { if (running && /^#[0-9a-f]{6}$/i.test(profile.color || '')) Module._web_set_my_color(parseInt(profile.color.slice(1), 16)); };
if (!lanCode) fetch(AOS.serversUrl()).then((r) => r.json()).then((j) => {
  // (both sides as parseAddress writes them: "host" for the default port 32887, else "host:port";
  // the list's "play.example.org:32887" never matched the page's "play.example.org", so a server's
  // weapon bans were not applied)
  const same = (t) => { const a = AOS.parseAddress(String(t || '')); return !!a && a.text === addr.text; };
  const s = (j.servers || []).find((x) => [x.addr, ...(x.also || [])].some(same));
  if (s && typeof s.weaponsOff === 'number') { weaponsOff = s.weaponsOff & 7; weaponsFromRelay = true; pushWeapons(); }
}).catch(() => { /* no list */ });

// ---- the player's own game files (custom.js): written over the game's before main() ----
let customFiles = [];
function writeCustomFiles() {
  const fs = Module.FS || FS;
  for (const f of customFiles) {
    try {
      const [d, name] = f.path.split('/'), dir = '/' + d;
      if (!fs.analyzePath(dir).exists) fs.mkdir(dir);
      fs.writeFile('/' + f.path, f.data);
      // (Beta 0.52's look and sound and its chat sound use their own copies, resources/<dir>/052:
      // the player's own file replaces that copy too, so it wins in either look)
      if (fs.analyzePath(`${dir}/052/${name}`).exists) fs.writeFile(`${dir}/052/${name}`, f.data);
    } catch (e) { console.warn('custom file failed', f.path, e); }
  }
  if (customFiles.length) console.log(`custom files: ${customFiles.map((f) => f.path).join(', ')}`);
  customFiles = [];
}

// ---- the game module ----
var Module = {
  canvas,
  arguments: ['-aos://' + addr.text],
  relayUrl: AOS.relayUrl(),
  lanLink,
  locateFile: (f) => 'game/' + f,
  // The GL emulation builds a shader key from every texture unit it emulates (up to 28) on each
  // draw call; the game uses one (src/CMakeLists.txt lets this through)
  GL_MAX_TEXTURE_IMAGE_UNITS: 2,
  print: (t) => console.log(t),
  printErr: (t) => console.warn(t),
  setStatus: (t) => { if (!running && t) status('Loading...', t.replace(/\(.*\)/, '').trim() || 'Downloading the game'); },
  // (before main(): the player's own game files and sights over the game's, custom.js)
  preRun: [() => writeConfig(), () => {
    if (typeof CUSTOM === 'undefined') return;
    Module.addRunDependency('custom-files');
    CUSTOM.files(profile).then((files) => { customFiles = files; }, () => {}).finally(() => Module.removeRunDependency('custom-files'));
  }],
  onRuntimeInitialized() {
    running = true;
    writeCustomFiles();
    Module._web_set_chat_flip?.(profile.chatOrder === 'bottom' ? 1 : 0);
    Module._web_set_chat_format?.(AOS.chatFormatMask(profile));
    statusPtr = Module._malloc(32 * 4);
    startTouch();
    pushWeapons();
    pushColor();
    // an online room's team choice (lobby.js): joined on the first team screen
    if (/^[0-3]$/.test(P.get('team') || '')) Module._web_set_auto_team(Number(P.get('team')));
    if (saver) {
      Module._web_set_screensaver(1);
      // Esc (or Back / Start on a pad) ends it; anything else shows how, with a button to tap
      const hintEl = el('button', 'nav saver-exit', 'Esc: exit screensaver');
      hintEl.hidden = true;
      hintEl.onclick = () => leave();
      document.body.append(hintEl);
      let hintTimer = 0;
      // a touch screen has no Esc key: there the touch controls stay away and the button stays
      const tapOnly = !!touch?.active() || AOS.touchDevice;
      if (touch) { touch.suppressed = true; touch.show(false); }
      const showHint = () => { hintEl.hidden = false; clearTimeout(hintTimer); if (!tapOnly) hintTimer = setTimeout(() => { hintEl.hidden = true; }, 3500); };
      if (tapOnly) { hintEl.textContent = 'Exit screensaver'; showHint(); }
      window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); leave(); } else showHint(); }, true);
      for (const ev of ['mousedown', 'touchstart', 'wheel']) window.addEventListener(ev, (e) => { if (e.target !== hintEl) showHint(); }, true);
      setInterval(() => {
        for (const g of navigator.getGamepads?.() || []) {
          if (!g) continue;
          if (g.buttons[8]?.pressed || g.buttons[9]?.pressed) leave();
          else if (g.buttons.some((b) => b.pressed)) showHint();
        }
      }, 150);
    }
    Module._web_pad_speed(profile.padLook * Math.PI / 180);
    setTimeout(applyFrameRate, 0); // (after main() sets up the loop)
  },
  onGameEvent(type, detail) {
    if (type === 'connecting') status('Connecting...', serverLabel, [['Cancel', leave]]);
    else if (type === 'connected') { connected = true; status(null); hint(); }
    else if (type === 'disconnected') ended_(detail);
    else if (type === 'weapons') {
      weaponsOff = Number(detail) & 7;
      if (!weaponsFromRelay) localStorage.setItem(weaponsKey, JSON.stringify({ mask: weaponsOff, at: Date.now() }));
    } else if (type === 'menu') { if (menuOpen) closeMenu(false); else openMenu(); }
    else if (type === 'mode') { gameMode = detail; scoreRoundStart(detail); }
    else if (type === 'round') scoreRoundEnd(detail);
  },
  onRelayEvent(type, info) {
    if (type === 'error') {
      // (mid-game a refusal is a relay hiccup, not a ban: the game times out by itself if the
      // server is really gone)
      if (info.error === 'denied') { if (!connected) ended_('Server not allowed.'); else console.warn('relay refused a packet mid-game'); }
      else if (info.error === 'resolve') ended_(`Could not find ${addr.host}.`);
      else if (info.error === 'norelay' || info.error === 'socket' || info.error === 'connect') {
        if (!connected) ended_('Could not reach the relay server.');
      }
    } else if (type === 'close') {
      ended_(connected ? 'Lost the connection to the relay server.' : 'Could not reach the relay server.');
    }
  },
};
window.addEventListener('error', (e) => { if (!running) status('Error', String(e.message || e)); });

function hint() {
  $('menu-hint').textContent = touch?.active() ? 'II: menu'
    : useKeyboard ? 'Click to play. Esc: menu' : 'Start: menu';
}

// ---- pause menu ----
function openMenu(title = 'Paused') {
  if (menuOpen || ended || !running) return;
  $('menu-title').textContent = title;
  $('m-resume').textContent = title === 'Paused' ? 'Resume' : 'Play';
  menuOpen = true;
  Module._web_set_paused(1);
  document.exitPointerLock?.();
  $('menu').hidden = false;
  try { $('menu-update').hidden = !window.parent.AOS_UPDATE_READY; } catch (e) { /* no menu page */ }
  showMain();
}
function closeMenu(lock) {
  if (!menuOpen) return;
  menuOpen = false;
  settingsUi?.destroy();
  settingsUi = null;
  $('menu').hidden = true;
  if (running) Module._web_set_paused(0);
  if (lock && useKeyboard && !ended) canvas.requestPointerLock?.();
  canvas.focus();
}
function showMain() {
  $('menu-main').hidden = false;
  $('menu-settings').hidden = true;
  $('menu-save').hidden = true;
  $('menu-export').hidden = true;
  $('menu-kill').hidden = true;
  settingsUi?.destroy();
  settingsUi = null;
  menuButtons();
  $('m-resume').focus();
}
// what the pause menu offers depends on the game's state, which can change while it shows
function menuButtons() {
  const st = running ? Module._web_state() : 0;
  $('m-team').disabled = !(st & 2) || gameMode === 'zombie' || gameMode === 'dm' || !!Module._web_one_team?.();   // (Zombie Infection: the host picks teams; free-for-all has none)
  $('m-gun').disabled = !(st & 2) || !!(st & 16) || !!(st & 512);   // (512: one gun allowed)
  $('m-kill').disabled = !(st & 8) || !!(st & 16) || gameMode === 'creative';   // (alive on a team; nobody dies in Creative)
  $('m-save').disabled = $('m-export').disabled = !(st & 256);
}
setInterval(() => { if (menuOpen && !$('menu-main').hidden) menuButtons(); }, 500);
function showSettings() {
  $('menu-main').hidden = true;
  $('menu-settings').hidden = false;
  settingsUi = buildSettings($('settings-root'), slot, { inGame: true, onChange: applySettings, onEditTouch: editTouch, onColor: (c) => { profile.color = c; pushColor(); } });
  $('settings-root').querySelector('.nav')?.focus();
}

// ---- save and export the level as it is now ----
function readLevel() {
  if (!running || !Module._web_save_level()) return null;
  try {
    const bytes = Module.FS.readFile('/tmp/level.vxl');
    Module.FS.unlink('/tmp/level.vxl');
    return bytes.slice().buffer;
  } catch (e) { return null; }
}
function levelName() {
  const d = new Date();
  const mon = d.toLocaleString('en', { month: 'short' });
  return `Level ${mon} ${d.getDate()} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;
}
let saveVxl = null, replaceName = null;
function showSave() {
  saveVxl = readLevel();
  if (!saveVxl) { toast('No level loaded yet'); return; }
  replaceName = null;
  $('menu-main').hidden = true;
  $('menu-save').hidden = false;
  $('save-name').value = levelName();
  $('save-msg').textContent = '';
  $('save-ok').textContent = 'Save';
  $('save-ok').disabled = false;
  setTimeout(() => { AOS.autoFocus($('save-name'), [$('save-ok')]); if (document.activeElement === $('save-name')) $('save-name').select(); }, 0);
}
async function doSave() {
  const name = LEVELS.cleanName($('save-name').value);
  if (!name) { $('save-msg').textContent = 'Type a name.'; AOS.autoFocus($('save-name'), [$('save-ok')]); return; }
  try {
    if (replaceName !== name.toLowerCase() && await LEVELS.has(name)) {
      replaceName = name.toLowerCase();
      $('save-msg').textContent = `"${name}" already exists. Replace it?`;
      $('save-ok').textContent = 'Replace';
      $('save-ok').focus();
      return;
    }
    $('save-ok').disabled = true;
    await LEVELS.put(name, saveVxl, levelMeta());
    saveVxl = null;
    toast(`Saved "${name}"`, 3000);
    showMain();
  } catch (e) {
    $('save-ok').disabled = false;
    $('save-msg').textContent = 'Could not save: ' + (e.message || e);
  }
}
$('save-name').oninput = () => { replaceName = null; $('save-ok').textContent = 'Save'; $('save-msg').textContent = ''; };
$('save-name').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); doSave(); } });
$('save-ok').onclick = doSave;
$('save-cancel').onclick = showMain;
$('m-save').onclick = showSave;
// what the level has besides its blocks (a random map's theme): snow, lava, the fog colour
function levelMeta() {
  try {
    const e = Module._web_level_env(), f = Module._web_fog_rgb();
    return LEVELS.cleanMeta({ snow: !!(e & 1), lava: !!(e & 2), fog: [(f >> 16) & 255, (f >> 8) & 255, f & 255] });
  } catch (e) { return null; }
}
let exportVxl = null, exportMeta = null;
$('m-export').onclick = () => {
  const vxl = readLevel();
  if (!vxl) { toast('No level loaded yet'); return; }
  const meta = levelMeta();
  if (!LEVELS.custom(meta)) { LEVELS.download(levelName(), vxl, meta); return; }
  // lava or snow: vanilla Ace of Spades cannot have them, so ask how
  exportVxl = vxl;
  exportMeta = meta;
  $('export-what').textContent = `This level has ${LEVELS.describe(meta)}, which vanilla Ace of Spades does not have.`;
  $('menu-main').hidden = true;
  $('menu-export').hidden = false;
  setTimeout(() => $('ex-vanilla').focus(), 0);
};
for (const [id, how] of [['ex-vanilla', 'vanilla'], ['ex-look', 'look'], ['ex-spadesx', 'spadesx']]) {
  $(id).onclick = () => { if (exportVxl) LEVELS.download(levelName(), exportVxl, exportMeta, how); exportVxl = null; showMain(); };
}
$('ex-cancel').onclick = () => { exportVxl = null; showMain(); };

$('m-resume').onclick = () => closeMenu(true);
$('m-team').onclick = () => { closeMenu(true); Module._web_open_screen(1); };
$('m-gun').onclick = () => { closeMenu(true); Module._web_open_screen(2); };
$('m-settings').onclick = showSettings;
// Reset character: the server's /kill (SpadesX and piqueserver both have it), for games where a new
// team or gun, the usual way to respawn, is not on offer
$('m-kill').onclick = () => {
  $('menu-main').hidden = true;
  $('menu-kill').hidden = false;
  setTimeout(() => $('kill-cancel').focus(), 0);
};
$('kill-ok').onclick = () => {
  if (running && (Module._web_state() & 8)) Module.ccall('web_chat', null, ['string', 'number'], ['/kill', 0]);
  closeMenu(true);
};
$('kill-cancel').onclick = showMain;
$('m-back').onclick = showMain;
$('m-leave').onclick = leave;
$('m-chat').onclick = () => { closeMenu(false); openChat(); };
$('m-full').onclick = () => toggleFullscreen();
$('m-copy').onclick = async () => {
  const url = new URL('index.html', location.href);
  url.search = /^[A-Z]{4}$/.test(lanCode) ? '?lan=' + lanCode : '?ip=' + encodeURIComponent(addr.text);
  try { await navigator.clipboard.writeText(url.toString()); $('m-copy').textContent = 'Link copied'; } catch (e) { $('m-copy').textContent = url.toString(); }
  setTimeout(() => { $('m-copy').textContent = 'Copy join link'; }, 2500);
};

// Esc in full screen (Keyboard Lock takes it, keyboardLock: a tap no longer drops out of full screen,
// holding it still does): it lets go of the mouse here, which opens the menu as before
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && document.pointerLockElement && !gameChat && !chatOpen) document.exitPointerLock();
}, true);
// keyboard in menus (the game ignores input while paused)
window.addEventListener('keydown', (ev) => {
  if (!menuOpen && $('status').hidden) return;
  if (settingsUi?.capturing()) return;
  const root = menuOpen ? $('menu') : $('status');
  const typing = document.activeElement?.type === 'text';
  if (ev.key === 'Escape') {
    ev.preventDefault();
    if (menuOpen && (!$('menu-settings').hidden || !$('menu-save').hidden || !$('menu-export').hidden || !$('menu-kill').hidden)) showMain();
    else if (menuOpen) closeMenu(false);
  } else if (ev.key === 'ArrowDown' || (ev.key === 'Tab' && !ev.shiftKey)) { ev.preventDefault(); AOS.navMove(root, 1); }
  else if (ev.key === 'ArrowUp' || (ev.key === 'Tab' && ev.shiftKey)) { ev.preventDefault(); AOS.navMove(root, -1); }
  else if (!typing && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { if (AOS.navAdjust(ev.key === 'ArrowLeft' ? -1 : 1)) ev.preventDefault(); }
}, true);

// losing the pointer lock (Esc, alt-tab) opens the menu for the keyboard player
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement) return;
  if (gameChat) return;   // released for the game's chat line (below)
  if (useKeyboard && connected && !menuOpen && !ended && !chatOpen && !touch?.editing) openMenu();
});
canvas.addEventListener('mousedown', () => canvas.focus());
// Firefox refuses a lock that does not come straight from a click or key (and one asked too soon
// after the last was let go), silently: then the mouse is just free. So while playing, a click on
// the game takes the lock back itself, and a refused lock puts up the "Click to play" prompt.
const wantLock = () => useKeyboard && running && connected && !menuOpen && !ended && !chatOpen && !gameChat && !touch?.active?.() && !saver;
canvas.addEventListener('mousedown', () => { if (wantLock() && !document.pointerLockElement) canvas.requestPointerLock?.(); });
document.addEventListener('pointerlockerror', () => { if (wantLock()) clickPrompt(); });

// The game's own chat line (T, Y, /): with the pointer locked, the browser takes Esc to release
// the lock and the game never sees it. So the page lets go of the pointer while the line is
// open, Esc reaches the game and cancels the line, and the lock comes back without a click
// (allowed because the page released it, not the player).
let gameChat = false;
function chatLock(typing) {
  if (typing === gameChat) return;
  gameChat = typing;
  if (typing) { if (document.pointerLockElement) document.exitPointerLock(); }
  else if (!menuOpen && !ended && connected && document.hasFocus()) {
    canvas.requestPointerLock?.();
    // (a browser that would not give it back without a click: ask for one)
    setTimeout(() => { if (wantLock() && !document.pointerLockElement) clickPrompt(); }, 600);
  }
}

// ---- gamepad ----
let padSnap = null;           // pushed by the menu page (splitscreen) or read here
window.aosPad = (s) => { padSnap = s; };
let sprintLatched = false, lastSprintBtn = false, lastStart = false;

const menuNav = AOS.padNavigator({
  dir: (d) => {
    const root = menuOpen ? $('menu') : $('status');
    if (d === 'up') AOS.navMove(root, -1);
    else if (d === 'down') AOS.navMove(root, 1);
    else AOS.navAdjust(d === 'left' ? -1 : 1);
  },
  a: () => AOS.navActivate(),
  b: () => { if (menuOpen && (!$('menu-settings').hidden || !$('menu-save').hidden || !$('menu-export').hidden || !$('menu-kill').hidden)) showMain(); else if (menuOpen) closeMenu(false); },
});

function padToGame(s) {
  const p = profile;
  let actions = 0;
  for (const [id, , bit] of AOS.PAD_ACTIONS) {
    const b = p.pad[id];
    if (b >= 0 && AOS.pressed(s, b)) actions |= 1 << bit;
  }
  const [mx, my] = AOS.stick(s.axes[0] || 0, s.axes[1] || 0, p.padDeadzone);
  let [lx, ly] = AOS.stick(s.axes[2] || 0, s.axes[3] || 0, p.padDeadzone);
  // response curve: fine aim near the center, full speed at the edge
  const m = Math.hypot(lx, ly);
  lx *= m; ly *= m;
  if (p.padInvertY) ly = -ly;
  // sprint toggle: a click latches sprint until the stick returns to the center
  const sprintBit = 1 << 4;
  if (p.padSprintToggle) {
    const down = !!(actions & sprintBit);
    if (down && !lastSprintBtn) sprintLatched = !sprintLatched;
    lastSprintBtn = down;
    if (Math.hypot(mx, my) < 0.2) sprintLatched = false;
    actions = sprintLatched ? actions | sprintBit : actions & ~sprintBit;
  }
  AOS.PAD_DPAD_BITS.forEach((bit, i) => { if (AOS.pressed(s, 12 + i)) actions |= 1 << bit; });
  return { actions, mx, my, lx, ly };
}

// The input mixer: the pad's and the touch controls' buttons and sticks are combined into one
// web_pad() call a frame, so neither releases what the other holds.
let lastFrameAt = performance.now();
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now(), dt = Math.min(0.1, (now - lastFrameAt) / 1000);
  lastFrameAt = now;
  trackSpeed(dt);
  // (not with a set frame rate: 30 or 40 a second is chosen, not the game struggling)
  autoRes.sample(dt, running && connected && !menuOpen && !ended && !chatOpen && !document.hidden && frameRateMode() === 'screen');
  if (!embedded && padMode !== 'none') {
    const pads = [...(navigator.getGamepads?.() || [])].map(AOS.snapshot);
    padSnap = padMode === 'any' ? AOS.mergedSnapshot(pads) : pads[Number(padMode)] || null;
  }
  const s = padSnap;
  if (s) {
    const start = AOS.pressed(s, 9);
    if (start && !lastStart && running && connected && !ended && !chatOpen) {
      if (menuOpen) closeMenu(false); else openMenu();
    }
    lastStart = start;
  }
  if (!running) return;
  const st = readStatus();
  if (st && useKeyboard) chatLock(!!st[10]);
  const t = touch && connected && !menuOpen && !chatOpen && !ended ? touch.frame(st, dt) : null;
  if (touch && (menuOpen || chatOpen || ended)) touch.frame(null, dt);   // (keeps the editor and the drawing current)
  if (s && settingsUi?.padTick(s)) return;
  if (menuOpen || !$('status').hidden) { if (s) menuNav(s); Module._web_pad(0, 0, 0, 0, 0); return; }
  menuNav(null);
  if (!connected) return;
  const g = s ? padToGame(s) : { actions: 0, mx: 0, my: 0, lx: 0, ly: 0 };
  const big = (a, b) => (Math.abs(a) >= Math.abs(b) ? a : b);
  Module._web_pad(((g.actions | (t ? t.actions : 0)) >>> 0), big(g.mx, t ? t.mx : 0), big(g.my, t ? t.my : 0), g.lx, g.ly);
}

// ---- game status (web_status) ----
let statusPtr = 0;
function readStatus() {
  if (!statusPtr) return null;
  Module._web_status(statusPtr);
  return Module.HEAP32.subarray(statusPtr >> 2, (statusPtr >> 2) + 32);
}
window.aosStatus = () => (running ? Array.from(readStatus() || []) : null);   // (tests)

// ---- touch ----
let touch = null;
function startTouch() {
  // (not saved: a gamepad-only view never shows touch controls, a touch seat always does)
  const override = padOnly ? 'off' : touchSeat ? 'on' : null;
  touch = new TOUCH.TouchControls($('touch'), {
    profile: () => profile,
    mode: () => override || profile.touchMode || 'auto',
    save: (q) => { profile = q; AOS.saveProfile(slot, q); },
    module: Module,
    onMenu: () => openMenu(),
    onChat: () => openChat(),
    onVisible: () => hint(),
    weaponsOff: () => weaponsOff,
    sprintFire: () => !!Module._web_sprint_fire_on?.(),
  });
  window.aosTouch = touch;   // (tests)
}
function editTouch() {
  closeMenu(false);
  Module._web_set_paused(1);
  touch.edit(() => { Module._web_set_paused(0); openMenu(); showSettings(); settingsUi?.show('touch'); });
}

// ---- chat box (touch players; the keyboard has the game's own T / Y) ----
let chatOpen = false;
function openChat() {
  if (!running || !connected || chatOpen) return;
  chatOpen = true;
  Module._web_set_paused(1);
  $('chatbox').hidden = false;
  $('chat-text').value = '';
  $('chat-text').focus();
}
function closeChat(send) {
  if (!chatOpen) return;
  const text = $('chat-text').value.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 200);
  if (send && text) Module.ccall('web_chat', null, ['string', 'number'], [text, $('chat-team').checked ? 1 : 0]);
  chatOpen = false;
  $('chatbox').hidden = true;
  $('chat-text').blur();
  Module._web_set_paused(0);
}
$('chat-send').onclick = () => closeChat(true);
$('chat-cancel').onclick = () => closeChat(false);
$('chat-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); closeChat(true); }
  else if (e.key === 'Escape') { e.preventDefault(); closeChat(false); }
  e.stopPropagation();
});

// ---- phones: full screen, orientation, lost graphics, slow devices ----
// In full screen, keys such as Ctrl+W (close tab), Ctrl+T, Ctrl+N and Ctrl+Q go to the game instead
// of the browser (the Keyboard Lock API: Chromium, full screen only). Esc still leaves full screen.
function keyboardLock() {
  const k = navigator.keyboard;
  if (!k?.lock) return;
  if (document.fullscreenElement) k.lock(['KeyW', 'KeyT', 'KeyN', 'KeyQ', 'KeyR', 'KeyS', 'KeyD', 'KeyA', 'Tab', 'Escape']).catch(() => {});
  else k.unlock();
}
if (!embedded) document.addEventListener('fullscreenchange', keyboardLock);
function toggleFullscreen() {
  const doc = embedded ? window.parent.document : document;
  if (doc.fullscreenElement) { doc.exitFullscreen?.(); return; }
  const el = doc.documentElement;
  (el.requestFullscreen?.({ navigationUI: 'hide' }) || Promise.reject()).then(() => screen.orientation?.lock?.('landscape').catch(() => {})).catch(() => {});
}
function checkOrientation() {
  const portrait = window.innerHeight > window.innerWidth * 1.1;
  $('rotate').hidden = !(AOS.touchDevice && !embedded && portrait);
}
window.addEventListener('resize', checkOrientation);
checkOrientation();
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  if (!ended) { ended = true; status('Graphics reset', 'The 3D view was lost.', [['Reload', reconnect], ['Main menu', leave]]); }
});
// a hint when the game stays slow for a while on automatic settings
let slowFor = 0, fpsAvg = 60;
function trackSpeed(dt) {
  if (!connected || menuOpen || ended || !dt) return;
  fpsAvg = fpsAvg * 0.95 + (1 / dt) * 0.05;
  slowFor = fpsAvg < 28 ? slowFor + dt : 0;
  if (slowFor > 10 && profile.resolution === 'auto' && !profile.slowHintShown) {
    profile.slowHintShown = true;
    AOS.saveProfile(slot, profile);
    toast('Running slowly? Lower Resolution or View distance in Settings.');
  }
}
// ---- high scores: each finished round of a game hosted in a browser (the host says "R ...") ----
// A start token when the round begins (the server checks the time claimed against it), the result
// when it ends. Not for Creative, the screensaver, or players without a name of their own.
let scoreRound = null;
async function scoreRoundStart(mode) {
  scoreRound = null;
  const base = AOS.lobbyBase();
  if (!base || saver || mode === 'creative' || !lanCode) return;
  const round = { mode, token: null };
  scoreRound = round;
  try {
    const r = await fetch(base + '/scores/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (r.ok) round.token = (await r.json()).token;
  } catch (e) { /* no score server */ }
}
async function scoreRoundEnd(detail) {
  const round = scoreRound;
  scoreRound = null;
  const name = profile.name;
  if (!round?.token || !name || /^deuce$/i.test(name)) return;
  const [win, kills, deaths, secs, bots] = String(detail).trim().split(/\s+/).map(Number);
  try {
    const r = await fetch(AOS.lobbyBase() + '/scores', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: round.token, name, mode: round.mode, kills, deaths, win: win === 1, secs, bots }) });
    if (r.ok) toast(win === 1 ? 'Round won: saved to High scores' : 'Round over: saved to High scores', 4000);
  } catch (e) { /* no score server */ }
}

let toastTimer = 0;
function toast(text, ms = 8000) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
requestAnimationFrame(frame);

function clickPrompt() {
  if (document.querySelector('.click-prompt')) return;   // (one at a time)
  const b = document.createElement('div');
  b.className = 'click-prompt';
  b.textContent = 'Click to play';
  document.body.append(b);
  const gone = () => { b.remove(); document.removeEventListener('pointerlockchange', onLock); };
  const onLock = () => { if (document.pointerLockElement) gone(); };
  document.addEventListener('pointerlockchange', onLock);
  canvas.addEventListener('mousedown', () => { if (useKeyboard && !ended) canvas.requestPointerLock?.(); gone(); }, { once: true });
}
// once the map is in, a keyboard player is asked to click in (that click captures the mouse)
let readyShown = false;
setInterval(() => {
  if (readyShown || saver || !running || !connected || ended || !useKeyboard || touch?.active()) return;
  const st = Module._web_state();
  if ((st & 1) && !(st & 4)) {
    readyShown = true;
    if (document.pointerLockElement || menuOpen) return;
    // an online room's game starts at once: no pausing menu (it held up the team picked in the
    // room), just a prompt; any click in the game captures the mouse
    if (P.get('room') === '1') clickPrompt();
    else openMenu('Ready');
  }
}, 300);

// ---- load the game ----
// (no WebGL, the game cannot draw: say so and how to turn it on, rather than loading for ever.
// LibreWolf, and Firefox with privacy settings, switch it off)
const webglOk = (() => {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl') || c.getContext('experimental-webgl')); } catch (e) { return false; }
})();
const script = document.createElement('script');
script.src = 'game/aos.js';
script.onerror = () => status('Error', 'Could not load the game files.', [['Retry', reconnect]]);
if (webglOk) document.body.append(script);
else status('WebGL is switched off', 'The game needs WebGL to draw. LibreWolf: Settings, LibreWolf, tick Enable WebGL. Firefox and others: in about:config set webgl.disabled to false. Then reload the page.', [['Reload', reconnect], ['Main menu', leave]]);
