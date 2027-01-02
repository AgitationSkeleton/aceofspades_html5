// The menu page: server list, direct join, splitscreen lobby, settings, and the play area,
// which holds one game page (play.html) per player and hands each its gamepad.
'use strict';

const $ = (id) => document.getElementById(id);
let screen = 's-main';
const history_ = [];
let settingsUi = null;
let splitMode = false;   // choosing a server for the splitscreen lobby
let servers = [];

// ---- screens ----
function go(id, push = true) {
  // (the history is the way back, not a log: a screen already on it cuts it back to there, and the
  // main menu empties it. Games and rooms sending you back to Multiplayer stacked it up before,
  // so Back took several presses or went to screens long gone)
  const i = history_.lastIndexOf(id);
  if (id === 's-main') history_.length = 0;
  else if (i >= 0) history_.length = i;
  else if (push && screen !== id) history_.push(screen);
  screen = id;
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  if (id === 's-settings') openSettings(); else { settingsUi?.destroy(); settingsUi = null; }
  if (id === 's-servers') { $('servers-title').textContent = splitMode ? 'Splitscreen: choose a server' : 'Servers'; loadServers(); }
  if (id === 's-main') { splitMode = false; $('name').value = AOS.loadProfile(1).name; }
  if (id === 's-split') paintSlots();
  if (id === 's-lan') { $('lan-title').textContent = splitMode ? 'Splitscreen: LAN game' : 'LAN game'; startLanList(); } else stopLanList();
  if (id === 's-host') { paintHost(); fillSavedMaps(); }
  if (id === 's-levels') paintLevels();
  if (id === 's-maprepo') loadRepo();
  if (id !== 's-pair') stopPairing();
  if (typeof LOBBY_UI !== 'undefined') LOBBY_UI.screenChanged(id);
  setTimeout(() => { const items = AOS.navItems($(id)); AOS.autoFocus(items[0], items); }, 0);
}
function back() { go(history_.pop() || 's-main', false); }
for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => go(b.dataset.go);
for (const b of document.querySelectorAll('[data-back]')) b.onclick = back;

$('name').value = AOS.loadProfile(1).name;
$('name').oninput = () => { const p = AOS.loadProfile(1); p.name = AOS.cleanName($('name').value); AOS.saveProfile(1, p); };

// ---- settings ----
function openSettings() {
  settingsUi?.destroy();
  settingsUi = buildSettings($('settings-root'), Number($('settings-slot').value), {});
}
$('settings-slot').onchange = openSettings;
// (the relay address is the deployment's: config.js or ?relay=, never a player setting)
localStorage.removeItem('aos.relay');

// ---- menu music: loops while the menu shows; browsers allow sound only after a tap or key ----
const music = new Audio('music/menu.mp3');
music.loop = true;
music.preload = 'none';
const musicVol = () => Math.max(0, Math.min(100, Number(localStorage.getItem('aos.musicVolume') ?? 50))) / 100;
$('music-vol').value = String(Math.round(musicVol() * 100));
function updateMusic() {
  music.volume = musicVol();
  const want = musicVol() > 0 && !$('menu-screens').hidden && !document.hidden;
  if (want && music.paused) music.play().catch(() => {});   // (blocked until the first tap or key)
  else if (!want && !music.paused) music.pause();
}
$('music-vol').oninput = () => { localStorage.setItem('aos.musicVolume', $('music-vol').value); updateMusic(); };
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, updateMusic, true);
document.addEventListener('visibilitychange', updateMusic);
new MutationObserver(updateMusic).observe($('menu-screens'), { attributes: true, attributeFilter: ['hidden'] });
window.aosMusic = () => ({ paused: music.paused, volume: music.volume, src: music.src });   // (tests)

// ---- server list ----
async function loadServers() {
  const box = $('server-list');
  box.innerHTML = '<p class="hint">Loading...</p>';
  try {
    const r = await fetch(AOS.serversUrl(), { cache: 'no-store' });
    servers = (await r.json()).servers || [];
    paintServers();
  } catch (e) {
    box.innerHTML = '';
    box.append(el('p', 'hint', 'Could not load the server list.'));
  }
}
// the Mode column: the mode, then the game version
function modeCell(mode, v) {
  const c = el('span', 'mode', mode ? mode + ' ' : '');
  c.append(el('span', 'ver' + (v.startsWith('0.5') ? ' old' : ''), v));
  return c;
}
function paintServers() {
  const box = $('server-list');
  const q = $('filter').value.trim().toLowerCase();
  box.innerHTML = '';
  // (the master list's game_version; an entry without one is a 0.75 server)
  const ver = (s) => String(s.version || '0.75');
  const list = servers.filter((s) => !q || `${s.name} ${s.map} ${s.mode} ${s.country} ${ver(s)}`.toLowerCase().includes(q));
  if (!list.length) { box.append(el('p', 'hint', servers.length ? 'No match.' : 'No servers listed.')); return; }
  const head = el('div', 'srv head');
  for (const t of ['Players', 'Name', 'Map', 'Mode', 'Ping']) head.append(el('span', '', t));
  box.append(head);
  for (const s of list) {
    const b = el('button', 'srv nav' + (s.pinned ? ' pinned' : ''));
    b.append(
      el('span', 'players', s.players == null ? '?' : `${s.players}/${s.max}`),
      el('span', 'name', s.name),
      el('span', 'map', s.map || ''),
      modeCell(s.mode || '', ver(s)),
      el('span', 'ping', s.ping == null ? '—' : String(s.ping)),
    );
    b.title = s.aos || s.addr;
    b.onclick = () => join(s.addr);
    box.append(b);
  }
}
$('filter').oninput = paintServers;
$('refresh').onclick = loadServers;

// ---- direct join ----
$('direct-join').onclick = () => {
  const a = AOS.parseAddress($('address').value);
  if (!a) { $('direct-error').textContent = 'Invalid address.'; return; }
  $('direct-error').textContent = '';
  localStorage.setItem('aos.lastAddress', $('address').value.trim());
  join(a.text);
};
$('address').value = localStorage.getItem('aos.lastAddress') || '';
$('address').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('direct-join').click(); });
$('split-servers').onclick = () => { if (splitProblem()) return; splitMode = true; go('s-servers'); };
$('split-direct').onclick = () => { if (splitProblem()) return; splitMode = true; go('s-direct'); };
$('split-lan').onclick = () => { if (splitProblem()) return; splitMode = true; go('s-lan'); };

// ---- a deployment for one server (config.js: only, from the relay's --only-pins) ----
// "Connect to <name>" stands in for the server list and join by address, and the relay
// address is not a setting.
const only = AOS.CFG.only && AOS.parseAddress(AOS.CFG.only.addr) ? AOS.CFG.only : null;
if (only) {
  for (const b of document.querySelectorAll('[data-free]')) b.remove();
  for (const id of ['connect', 'split-connect']) { $(id).textContent = 'Join ' + only.name; $(id).hidden = false; }
  $('connect').onclick = () => { splitMode = false; join(AOS.parseAddress(only.addr).text); };
  $('split-connect').onclick = () => { if (splitProblem()) return; splitMode = true; join(AOS.parseAddress(only.addr).text); };
}

// ---- splitscreen (as in ShareDoom): how many play, each player's controls and name, then the game ----
// aos.split = { count: 2..4, devices: ['kb' | 'touch' | 'pad0'..'pad3', ...] }
const touchOnly = () => matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
const touchScreen = () => matchMedia('(any-pointer: coarse)').matches || navigator.maxTouchPoints > 0;
function splitState() {
  let st = {};
  try { st = JSON.parse(localStorage.getItem('aos.split') || '{}'); } catch (e) { /* none */ }
  const count = [2, 3, 4].includes(st.count) ? st.count : 2;
  const first = touchOnly() ? 'touch' : 'kb';
  const usual = [first, 'pad0', 'pad1', 'pad2'];
  const devices = [0, 1, 2, 3].map((i) => (Array.isArray(st.devices) && /^(kb|touch|pad[0-3])$/.test(st.devices[i]) ? st.devices[i] : usual[i]));
  return { count, devices };
}
const saveSplit = (st) => localStorage.setItem('aos.split', JSON.stringify(st));
const padConnected = (k) => { try { return !!navigator.getGamepads?.()[k]; } catch (e) { return false; } };
// the players as startPlay takes them: { slot, device: 'kb' | 'touch' | 'pad', index }
const splitPlayers = () => {
  const st = splitState();
  return st.devices.slice(0, st.count).map((d, i) => (d.startsWith('pad') ? { slot: i + 1, device: 'pad', index: Number(d.slice(3)) } : { slot: i + 1, device: d, index: i + 1 }));
};
// why the players as set cannot start, or ''
function splitProblem() {
  const st = splitState(), used = st.devices.slice(0, st.count);
  if (used.some((d, i) => d !== 'touch' && used.indexOf(d) !== i)) return 'Two players have the same controls: give each their own (a touch screen can be shared).';
  return '';
}
const DEVICE_NAME = (d) => (d === 'kb' ? 'Keyboard and mouse' : d === 'touch' ? 'Touch screen' : `Gamepad ${Number(d.slice(3)) + 1}${padConnected(Number(d.slice(3))) ? '' : ' (not connected)'}`);
function paintSlots() {
  const st = splitState();
  $('split-count').value = String(st.count);
  const box = $('split-players');
  const focusId = document.activeElement?.id;
  box.innerHTML = '';
  for (let i = 0; i < st.count; i++) {
    const row = el('div', 'row split-player');
    row.append(el('span', 'label', `Player ${i + 1}`));
    const dev = el('select', 'nav');
    dev.id = `split-dev${i}`;
    dev.setAttribute('aria-label', `Player ${i + 1} controls`);
    const opts = ['kb', 'pad0', 'pad1', 'pad2', 'pad3'];
    if (i === 0 || touchScreen() || st.devices[i] === 'touch') opts.push('touch');
    for (const d of opts) dev.add(new Option(DEVICE_NAME(d), d));
    dev.value = st.devices[i];
    dev.onchange = () => { const s2 = splitState(); s2.devices[i] = dev.value; saveSplit(s2); paintSlots(); };
    const name = el('input', 'nav');
    name.id = `split-name${i}`;
    name.type = 'text';
    name.maxLength = 15;
    name.setAttribute('aria-label', `Player ${i + 1} name`);
    name.value = AOS.loadProfile(i + 1).name;
    name.onchange = () => { const p = AOS.loadProfile(i + 1); p.name = name.value.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 15) || p.name; AOS.saveProfile(i + 1, p); name.value = p.name; };
    row.append(dev, name);
    box.append(row);
  }
  if (focusId && $(focusId)) $(focusId).focus();
  const problem = splitProblem();
  $('split-problem').textContent = problem;
  $('split-problem').hidden = !problem;
  const used = st.devices.slice(0, st.count);
  $('split2-row').hidden = st.count !== 2;
  $('facing-row').hidden = !(st.count === 2 && used.includes('touch'));
  for (const id of ['split-skirmish', 'split-servers', 'split-direct', 'split-connect', 'split-lan']) if ($(id)) $(id).disabled = !!problem;
}
$('split-count').onchange = () => { const st = splitState(); st.count = Number($('split-count').value); saveSplit(st); paintSlots(); };
// A on a gamepad nobody has: it becomes the controls of the first player on a gamepad that is not
// connected, or on the keyboard past player 1 (so plugging in and pressing A just works)
function claimPad(k) {
  const st = splitState(), dev = `pad${k}`;
  if (st.devices.slice(0, st.count).includes(dev)) return false;
  let i = st.devices.slice(0, st.count).findIndex((d) => d.startsWith('pad') && !padConnected(Number(d.slice(3))));
  if (i < 0) i = st.devices.slice(0, st.count).findIndex((d, n) => n > 0 && d === 'kb');
  if (i < 0) return false;
  st.devices[i] = dev;
  saveSplit(st);
  paintSlots();
  return true;
}
window.addEventListener('gamepadconnected', () => { if (screen === 's-split') paintSlots(); });
window.addEventListener('gamepaddisconnected', () => { if (screen === 's-split') paintSlots(); });
$('split-skirmish').onclick = () => { if (splitProblem()) return; splitMode = true; openHost('skirmish'); };
$('split2').value = localStorage.getItem('aos.split2') || 'tb';
$('split2').onchange = () => localStorage.setItem('aos.split2', $('split2').value);
$('facing').value = localStorage.getItem('aos.facing') || 'opposite';
$('facing').onchange = () => localStorage.setItem('aos.facing', $('facing').value);
$('splitsound').value = localStorage.getItem('aos.splitsound') || 'one';
$('splitsound').onchange = () => localStorage.setItem('aos.splitsound', $('splitsound').value);

// ---- playing ----
let frames = [];   // { slot, device, index, iframe }

function join(addrText) {
  if (splitMode) startPlay(addrText, splitPlayers());
  else startPlay(addrText, [{ slot: 1, device: 'any' }]);
}
const localPlayers = () => (splitMode ? splitPlayers() : [{ slot: 1, device: 'any' }]);

// ---- LAN games (web/lan.js) ----
// lanSession: null | { kind: 'host', host: LAN.Host } | { kind: 'join', join: LAN.Join, code }
let lanSession = null;
let lanTimer = 0;
// each game page asks for its player link here (play.js, Module.lanLink)
window.AOS_LAN_LINK = (slot) => {
  if (lanSession?.kind === 'host') return lanSession.host.localLink();
  if (lanSession?.kind === 'join') return lanSession.join.link(slot);
  return null;
};
async function refreshLanList() {
  const box = $('lan-list');
  let rooms;
  try { rooms = await LAN.nearby(); } catch (e) { box.innerHTML = ''; box.append(el('p', 'hint', 'Offline: use Pair with host.')); return; }
  if (screen !== 's-lan') return;
  const focused = document.activeElement?.dataset?.code;
  box.innerHTML = '';
  if (!rooms.length) { box.append(el('p', 'hint', 'No games found.')); return; }
  for (const r of rooms) {
    const b = el('button', 'srv nav');
    b.dataset.code = r.code;
    b.append(el('span', 'players', `${r.players}/${r.max}`), el('span', 'name', r.name), el('span', 'map', r.map), el('span', 'mode', r.mode), el('span', 'ping', r.code));
    b.onclick = () => lanJoin(r.code);
    box.append(b);
    if (r.code === focused) b.focus();
  }
}
function startLanList() { stopLanList(); refreshLanList(); lanTimer = setInterval(refreshLanList, 3000); }
function stopLanList() { clearInterval(lanTimer); lanTimer = 0; }

async function lanJoin(code) {
  code = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) { $('lan-error').textContent = 'Enter a four-letter code.'; return; }
  if (lanSession?.kind === 'host' && lanSession.host.code === code) { lanPlayHost(); return; }
  $('lan-error').textContent = 'Joining...';
  const players = localPlayers();
  const j = new LAN.Join(code);
  try {
    await j.start(players.map((p) => p.slot));
  } catch (e) {
    j.stop();
    $('lan-error').textContent = e.message;
    return;
  }
  $('lan-error').textContent = '';
  if (lanSession?.kind === 'join') lanSession.join.stop();
  if (lanSession?.kind !== 'host') lanSession = { kind: 'join', join: j, code };
  startPlay('lan:32887', players, code);
}
$('lan-join').onclick = () => lanJoin($('lan-code').value);
$('lan-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') lanJoin($('lan-code').value); });

// The host screen serves two kinds of game: a LAN game others can join, and a Skirmish, an offline
// game against bots (no room on the relay, it starts at once and ends when you leave).
let hostKind = 'lan';
function openHost(kind) {
  if (lanSession?.kind === 'host' && lanSession.host.opts.kind !== kind) { lanSession.host.stop(); lanSession = null; }
  hostKind = kind;
  // (rows that depend on the mode and the map: a room's settings may have just been put in)
  hostModeRows();
  randomRows();
  go('s-host');
}
$('lan-host').onclick = () => openHost('lan');
$('bt-host').onclick = () => openHost('lan');
$('skirmish-btn').onclick = () => openHost('skirmish');

function paintHost() {
  const online = hostKind === 'online';
  const h = lanSession?.kind === 'host' && !online ? lanSession.host : null;
  const sk = hostKind === 'skirmish';
  const editing = online && typeof LOBBY_UI !== 'undefined' && LOBBY_UI.inRoom();
  $('host-title').textContent = sk ? 'Skirmish' : online ? (editing ? 'Room settings' : 'Host a game') : 'Host a LAN game';
  $('host-start').textContent = sk ? 'Start' : online ? (editing ? 'Save' : 'Create room') : 'Start hosting';
  $('host-name-row').hidden = sk;
  $('host-access-row').hidden = $('host-max-row').hidden = !online;
  $('host-pass').hidden = $('host-access').value !== 'password';
  $('host-hint').textContent = sk ? 'An offline game against bots.' : online ? 'Players gather in the room; the game runs in your browser when you start it.'
    : 'Keep this tab open while hosting. Up to 32 players.';
  const running = !!h?.ready;
  for (const e of $('s-host').querySelectorAll('.host-options .nav')) e.disabled = !!h;
  hostModeRows();
  $('host-start').hidden = !!h;
  $('host-play').hidden = $('host-stop').hidden = $('host-pair').hidden = !running;
  if (!$('host-name').value) $('host-name').value = `${AOS.loadProfile(1).name}'s game`;
  const st = $('host-status');
  if (!h) st.textContent = '';
  else if (h.error) st.textContent = h.error;
  else if (!running) st.textContent = 'Starting...';
  else {
    st.innerHTML = '';
    st.append(
      el('div', 'big-code', h.code ? `Code: ${h.code}` : 'Offline'),
      el('div', '', `${h.players - (h.bots || 0)} player${h.players - (h.bots || 0) === 1 ? '' : 's'}${h.bots ? `, ${h.bots} bot${h.bots === 1 ? '' : 's'}` : ''}`),
    );
    if (h.roomError) st.append(el('div', 'warn', h.roomError));
  }
}
// ---- host options: which rows each mode uses; weapon rules as a preset or ticked one by one ----
function hostModeRows() {
  const m = $('host-mode').value;
  $('host-caps-row').hidden = !(m === 'ctf' || m === 'babel');
  $('host-frags-row').hidden = !(m === 'tdm' || m === 'dm');
  $('host-time-row').hidden = m === 'creative';
  $('host-rounds-row').hidden = m === 'creative';   // (Creative has no rounds)
  $('host-teams-row').hidden = m === 'dm';
  $('host-ff-row').hidden = m === 'dm' || m === 'creative' || m === 'zombie';   // (zombies infect, survivors stand together)
  $('host-lmsbonus-row').hidden = $('host-lmsreveal-row').hidden = $('host-zbuild-row').hidden = m !== 'zombie';
  $('host-time-label').textContent = m === 'zombie' ? 'Round time (min)' : 'Time limit (min)';
  $('host-fall-row').hidden = m === 'creative';   // (nobody gets hurt in Creative)
  $('host-blockphys-row').hidden = m === 'babel';   // (Babel: always off, or its tower top would fall)
  // 0.52: its rules, each ticked or not (docs/AOS-052.md): no sprint hides Fire while sprinting,
  // rifle only the SMG and shotgun
  const v052 = $('host-version').value === '0.52', rules = v052 ? hostV052() : 0;
  $('host-v052-row').hidden = !v052;
  $('host-sprintfire-row').hidden = m === 'creative' || !!(rules & 4);
  for (const b of offBoxes()) if (Number(b.dataset.off) & 6) b.closest('label').hidden = !!(rules & 2);
  // 3 and 4 teams: Capture the flag, Team deathmatch, Babel and Creative; Creative also one team
  $('host-teamcount-row').hidden = !(m === 'ctf' || m === 'tdm' || m === 'babel' || m === 'creative');
  $('host-teams-one').hidden = m !== 'creative';
  if (m !== 'creative' && $('host-teams').value === '1') $('host-teams').value = '2';
  const n = $('host-teamcount-row').hidden ? 2 : Number($('host-teams').value);
  // (Creative's one team: no team to name; everybody has their own colour, as in free-for-all)
  $('host-teams-row').hidden = m === 'dm' || n < 2;
  $('host-t3').hidden = n < 3;
  $('host-t4').hidden = n < 4;
}
const offBoxes = () => [...$('s-host').querySelectorAll('[data-off]')];
// the 0.52 rules ticked (V052_* in hostserver/web/extras.h); a new 0.52 game: all but Melee damage
const V052_DEFAULT = 255;
const v052Boxes = () => [...$('s-host').querySelectorAll('[data-v052]')];
function hostV052() { return v052Boxes().reduce((m, b) => m | (b.checked ? Number(b.dataset.v052) : 0), 0); }
function showV052(mask) { for (const b of v052Boxes()) b.checked = !!(mask & Number(b.dataset.v052)); }
for (const b of v052Boxes()) b.addEventListener('change', () => hostModeRows());
function hostOff() { return offBoxes().reduce((m, b) => m | (b.checked ? 0 : Number(b.dataset.off)), 0); }
function showOff(off) {
  for (const b of offBoxes()) b.checked = !(off & Number(b.dataset.off));
  const opt = [...$('host-wpreset').options].find((o) => o.value === String(off));
  $('host-wpreset').value = opt ? opt.value : 'custom';
}
$('host-wpreset').onchange = () => { if ($('host-wpreset').value !== 'custom') showOff(Number($('host-wpreset').value)); };
for (const b of offBoxes()) b.onchange = () => showOff(hostOff());
// Zombie Infection's second team is the Zombies, in gray, unless renamed or recoloured
function zombieTeamDefaults() {
  const z = $('host-mode').value === 'zombie', n = $('host-t2name'), c = $('host-t2color');
  if (z && n.value === 'Green' && c.value === '#00ff00') { n.value = 'Zombies'; c.value = '#808080'; }
  else if (!z && n.value === 'Zombies' && c.value === '#808080') { n.value = 'Green'; c.value = '#00ff00'; }
}
$('host-mode').onchange = () => { zombieTeamDefaults(); hostModeRows(); };
// the usual team names and colours back (Zombie Infection's second team: the Zombies, gray)
$('host-teams-reset').onclick = () => {
  const usual = [['Blue', '#0000ff'], ['Green', '#00ff00'], ['Red', '#ff0000'], ['Yellow', '#ffe600']];
  usual.forEach(([name, color], k) => {
    for (const [id, v] of [[`host-t${k + 1}name`, name], [`host-t${k + 1}color`, color]]) { $(id).value = v; $(id).dispatchEvent(new Event('change', { bubbles: true })); }
  });
  zombieTeamDefaults();
};
$('host-version').onchange = hostModeRows;
$('host-teams').onchange = hostModeRows;
$('host-access').onchange = () => { $('host-pass').hidden = $('host-access').value !== 'password'; };
for (const c of $('s-host').querySelectorAll('canvas[data-kv6]')) KV6ICON.draw(c, c.dataset.kv6);
// the last game's options
const HOST_KEYS = ['host-type', 'host-theme', 'host-size', 'host-teams', 'host-t3name', 'host-t3color', 'host-t4name', 'host-t4color', 'host-access', 'host-max', 'host-readyup', 'host-mode', 'host-version', 'host-map', 'host-caps', 'host-frags', 'host-time', 'host-rounds', 'host-t1name', 'host-t1color', 'host-t2name', 'host-t2color', 'host-bots', 'host-skill'];
try {
  const saved = JSON.parse(localStorage.getItem('aos.host') || '{}');
  for (const id of HOST_KEYS) {
    if (saved[id] == null || id === 'host-map') continue;
    const def = $(id).value;
    $(id).value = saved[id];
    if ($(id).tagName === 'SELECT' && $(id).selectedIndex < 0) $(id).value = def;   // (a choice this version no longer has)
  }
  if (saved.off != null) showOff(saved.off);
  $('host-ff').checked = !!saved.ff;
  $('host-fall').checked = saved.fall !== false;
  $('host-sprintfire').checked = !!saved.sprintFire;
  $('host-blockphys').checked = saved.blockPhysics !== false;
  $('host-lmsbonus').checked = saved.lmsBonus !== false;
  $('host-lmsreveal').checked = saved.lmsReveal !== false;
  $('host-zbuild').checked = !!saved.zombieBuild;
  $('host-rotate').checked = saved.rotate !== false;
  $('host-ledge').checked = !!saved.ledge;
  $('host-sprintclimb').checked = !!saved.sprintClimb;
  showV052(Number.isInteger(saved.v052) ? saved.v052 : V052_DEFAULT);
} catch (e) { /* none */ }
hostModeRows();
randomRows();
function saveHost() {
  const o = { off: hostOff(), ff: $('host-ff').checked, fall: $('host-fall').checked, sprintFire: $('host-sprintfire').checked, blockPhysics: $('host-blockphys').checked,
    lmsBonus: $('host-lmsbonus').checked, lmsReveal: $('host-lmsreveal').checked, zombieBuild: $('host-zbuild').checked, rotate: $('host-rotate').checked, ledge: $('host-ledge').checked, sprintClimb: $('host-sprintclimb').checked, v052: hostV052() };
  for (const id of HOST_KEYS) o[id] = $(id).value;
  localStorage.setItem('aos.host', JSON.stringify(o));
}
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);

// ---- the map list: Random, bundled maps, saved levels, and Import (adds the file to saved levels) ----
let lastMap = 'random', pendingMap = null;
async function fillSavedMaps(select) {
  const group = $('host-saved');
  let list = [];
  try { list = await LEVELS.list(); } catch (e) { /* no storage */ }
  const want = select || pendingMap || $('host-map').value;
  pendingMap = null;
  group.innerHTML = '';
  // (maps subscribed to from the map repository under "Saved Maps", the player's own under "Saved levels")
  const subs = $('host-subs');
  subs.innerHTML = '';
  for (const l of list) (l.source?.site === REPO_SITE ? subs : group).append(new Option(l.name, 'saved:' + l.name));
  group.hidden = !group.children.length;
  subs.hidden = !subs.children.length;
  $('host-map').value = [...$('host-map').options].some((o) => o.value === want) ? want : 'random';
  lastMap = $('host-map').value;
  randomRows();
}
// the random map's rows: type, theme (for themed types) and size with a hint
function randomRows() {
  const random = $('host-map').value === 'random', type = $('host-type').value, t = MAPMETA.byId[type];
  $('host-type-row').hidden = $('host-size-row').hidden = $('host-rotate-row').hidden = !random;
  $('host-theme-row').hidden = !random || (type !== 'any' && !t?.themed);
  $('host-size-hint').textContent = t ? t.hints[$('host-size').value] || '' : '';
}
$('host-type').onchange = randomRows;
$('host-size').onchange = randomRows;
// a .vxl file into saved levels (name from the file, made unique); returns the saved name. A
// .toml map file picked with it (SpadesX, or this game's export) brings its lava, snow and fog.
async function importLevel(files, msg) {
  const list = [...(files || [])], file = list.find((f) => /\.vxl$/i.test(f.name)) || list.find((f) => !/\.toml$/i.test(f.name));
  if (!file) { msg(list.length ? 'Pick the .vxl file (and its .toml, if it has one).' : ''); return null; }
  if (file.size > 32 * 1024 * 1024) { msg('That file is too large.'); return null; }
  const vxl = await file.arrayBuffer();
  if (!LEVELS.valid(vxl)) { msg(`${file.name} is not a classic .vxl map.`); return null; }
  const tomlFile = list.find((f) => /\.toml$/i.test(f.name) && f.size < 65536);
  const meta = tomlFile ? LEVELS.readToml(await tomlFile.text()) : null;
  const name = await addLevel(file.name.replace(/\.vxl$/i, ''), vxl, meta);
  msg(`Imported "${name}"${LEVELS.custom(meta) ? ` (with ${LEVELS.describe(meta)})` : ''}.`);
  return name;
}
// a checked .vxl into saved levels under a free name (imports and the map repository)
async function addLevel(base, vxl, meta = null, source = null) {
  const name = await LEVELS.freeName(base);
  await LEVELS.put(name, vxl, meta, source);
  return name;
}
$('host-map').onchange = () => {
  if ($('host-map').value === 'import') { $('host-map').value = lastMap; $('host-file').value = ''; $('host-file').click(); }
  else if ($('host-map').value === 'maprepo') { $('host-map').value = lastMap; openRepo(true); }
  else lastMap = $('host-map').value;
  randomRows();
};
$('host-file').onchange = async () => {
  try {
    const name = await importLevel($('host-file').files, (t) => { $('host-status').textContent = t; });
    if (name) await fillSavedMaps('saved:' + name);
  } catch (e) { $('host-status').textContent = 'Could not import: ' + e.message; }
};
// The form's choices as settings: what LAN.Host takes, and what an online room carries
// (server/lobby-core.mjs cleanSettings has the same fields).
const cleanTeam = (v, d) => String(v || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 10) || d;
function formSettings() {
  const v = $('host-map').value;
  // (a random map stays random until the game starts: the seed, Surprise me and a random theme are
  // picked then, loadMap; seed 0: not picked yet)
  const map = v === 'random' ? { kind: 'random', seed: 0, size: $('host-size').value, type: $('host-type').value, theme: $('host-theme').value }
    : v.startsWith('saved:') ? { kind: 'saved', name: v.slice(6) } : { kind: 'bundled', name: v };
  const version = $('host-version').value === '0.52' ? '0.52' : '0.75';
  const v052 = version === '0.52' ? hostV052() : 0;
  return {
    name: $('host-name').value.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 40) || 'LAN game',
    mode: $('host-mode').value,
    version,
    v052,   // (which 0.52 rules; 0 in a 0.75 game)
    teamCount: Number($('host-teams').value) || 2,
    teams: [
      { name: cleanTeam($('host-t1name').value, 'Blue'), color: hexRgb($('host-t1color').value) },
      { name: cleanTeam($('host-t2name').value, $('host-mode').value === 'zombie' ? 'Zombies' : 'Green'), color: hexRgb($('host-t2color').value) },
      { name: cleanTeam($('host-t3name').value, 'Red'), color: hexRgb($('host-t3color').value) },
      { name: cleanTeam($('host-t4name').value, 'Yellow'), color: hexRgb($('host-t4color').value) },
    ],
    map,
    capLimit: Number($('host-caps').value) || 10,
    fragLimit: Math.max(0, Math.min(255, Number($('host-frags').value) | 0)),
    timeLimit: Math.max(0, Math.min(120, Number($('host-time').value) | 0)),
    rounds: Math.max(0, Math.min(99, Number($('host-rounds').value) | 0)),
    bots: Number($('host-bots').value) | 0,
    skill: Number($('host-skill').value) | 0,
    off: hostOff() | (v052 & 2 ? 6 : 0),   // (0.52's rifle only: no SMG or shotgun)
    friendlyFire: $('host-ff').checked,
    fallDamage: $('host-fall').checked,
    sprintFire: $('host-sprintfire').checked,
    blockPhysics: $('host-blockphys').checked,
    lmsBonus: $('host-lmsbonus').checked,
    lmsReveal: $('host-lmsreveal').checked,
    zombieBuild: $('host-zbuild').checked,
    rotate: $('host-rotate').checked,
    ledge: $('host-ledge').checked,
    sprintClimb: $('host-sprintclimb').checked,
    maxPlayers: Number($('host-max').value) || 16,
    readyUp: $('host-readyup').value === '1',
  };
}
// the map a game runs: generated from a seed, bundled with the page, or a saved level (host's only)
async function loadMap(m) {
  if (m.kind === 'random') {
    const seed = (m.seed >>> 0) || ((Math.random() * 2 ** 32) >>> 0) || 1;   // (picked now, as the game starts)
    return { name: 'Random', random: seed, size: m.size || 'huge', ...MAPMETA.resolve(seed, m.type, m.theme) };
  }
  if (m.kind === 'saved') {
    const l = await LEVELS.get(m.name);
    if (!l) throw new Error('that saved level is gone');
    // (its lava, snow and fog, if it has them: a map file for the server, and the weather)
    return { name: l.name, vxl: l.vxl.slice(0), toml: l.meta ? LEVELS.mapToml(l.name, l.meta) : null, env: l.meta ? { snow: !!l.meta.snow, lava: !!l.meta.lava } : null };
  }
  return LAN.bundledMap(m.name);
}
// a game in this browser (Worker); kind: lan | skirmish | online
async function runHost(kind, st) {
  const map = await loadMap(st.map);
  const host = new LAN.Host({
    kind,
    private: kind === 'skirmish',
    name: kind === 'skirmish' ? 'Skirmish' : st.name,
    mode: st.mode, version: st.version === '0.52' ? '0.52' : '0.75', v052: Number.isInteger(st.v052) ? st.v052 : V052_DEFAULT,
    capLimit: st.capLimit, fragLimit: st.fragLimit, timeLimit: st.timeLimit, rounds: st.mode === 'creative' ? 0 : st.rounds | 0,
    team1: st.teams[0], team2: st.teams[1], team3: st.teams[2], team4: st.teams[3],
    teamCount: st.mode === 'dm' || st.mode === 'zombie' ? 2 : st.teamCount,
    bots: st.bots, skill: st.skill, off: st.off, friendlyFire: st.friendlyFire, fallDamage: st.fallDamage !== false, sprintFire: !!st.sprintFire, blockPhysics: st.blockPhysics !== false,
    lmsBonus: st.lmsBonus !== false, lmsReveal: st.lmsReveal !== false, zombieBuild: !!st.zombieBuild, rotate: st.rotate !== false, ledge: !!st.ledge, sprintClimb: !!st.sprintClimb,
    map,
    motd: [`Welcome to ${st.name}`],
  });
  if (lanSession?.kind === 'host') lanSession.host.stop();
  lanSession = { kind: 'host', host };
  host.onchange = () => { if (screen === 's-host') paintHost(); };
  // the last round (the host's number of rounds) is over: a few seconds for the result, then the
  // game stops and this browser is back on the host screen (an online room: lobby.js has its own)
  host.onrounds = () => setTimeout(() => {
    if (lanSession?.host !== host) return;
    lanSession = null;
    if (!$('play').hidden) stopPlay();
    host.stop();
    go('s-host', false);
    paintHost();
    $('host-status').textContent = 'That was the last round.';
  }, 6000);
  if (screen === 's-host') paintHost();
  try { await host.start(); } catch (e) { /* host.error says why */ }
  return host;
}
$('host-start').onclick = async () => {
  if (hostKind === 'online') { LOBBY_UI.fromForm(); return; }
  const st = formSettings();
  saveHost();
  let host;
  try { host = await runHost(hostKind, st); } catch (e) { $('host-status').textContent = 'Could not load the map: ' + e.message; return; }
  paintHost();
  if (host.ready && hostKind === 'skirmish') lanPlayHost();
  else if (host.ready) setTimeout(() => $('host-play').focus(), 0);
};

// ---- Saved levels: a grid of thumbnails; play (Skirmish or LAN host), export, delete ----
async function paintLevels() {
  const grid = $('level-grid');
  let list;
  try { list = await LEVELS.list(); } catch (e) { grid.innerHTML = ''; $('levels-msg').textContent = 'This browser has no storage for levels.'; return; }
  grid.innerHTML = '';
  if (!list.length) grid.append(el('p', 'hint', AOS.mapsBase() ? 'No saved levels yet. Save one from the pause menu during a game, import a .vxl file, or browse the community maps.'
    : 'No saved levels yet. Save one from the pause menu during a game, or import a .vxl file.'));
  for (const l of list) grid.append(levelCard(l));
}
function levelCard(l) {
  const card = el('div', 'level-card');
  const img = document.createElement('img');
  img.src = l.thumb; img.alt = ''; img.className = 'level-thumb';
  const when = new Date(l.saved);
  const info = el('div', 'level-info');
  info.append(el('div', 'level-name', l.name), el('div', 'level-date', `${when.toLocaleDateString()} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`));
  // (downloaded from the map repository: its authors, as credited there)
  if (l.source?.site) info.append(el('div', 'level-date', `${l.source.site}${l.source.authors?.length ? ' - by ' + l.source.authors.join(', ') : ''}`));
  const btns = el('div', 'level-buttons');
  const button = (label, fn, cls = 'nav small') => { const b = el('button', cls, label); b.onclick = fn; return b; };
  const normal = () => {
    btns.innerHTML = '';
    btns.append(
      button('Play', () => {
        btns.innerHTML = '';
        btns.append(button('Skirmish', () => playLevel(l.name, 'skirmish')), button('Host', () => playLevel(l.name, 'lan')), button('Cancel', () => { normal(); btns.firstChild.focus(); }));
        btns.firstChild.focus();
      }),
      button('Export', async () => {
        const e = await LEVELS.get(l.name);
        if (!e) return;
        if (!LEVELS.custom(e.meta)) { LEVELS.download(e.name, e.vxl, e.meta); return; }
        // lava or snow: vanilla Ace of Spades cannot have them, so ask how
        const go = (how) => { LEVELS.download(e.name, e.vxl, e.meta, how); normal(); btns.firstChild.focus(); };
        btns.innerHTML = '';
        btns.append(el('span', 'level-ask', `Has ${LEVELS.describe(e.meta)}:`),
          button('Vanilla', () => go('vanilla')), button('Keep look', () => go('look')), button('SpadesX', () => go('spadesx')),
          button('Cancel', () => { normal(); btns.firstChild.focus(); }));
        btns.children[1].title = 'For vanilla Ace of Spades: lava becomes plain water, no snow';
        btns.children[2].title = 'The blocks as they are: the lava stays orange (harmless in vanilla)';
        btns.children[3].title = 'A .vxl and a .toml map file with the lava damage, fog and snow';
        btns.children[1].focus();
      }),
      button('Delete', () => {
        btns.innerHTML = '';
        btns.append(el('span', 'level-ask', 'Delete?'), button('Delete', async () => { await LEVELS.remove(l.name); $('levels-msg').textContent = `Deleted "${l.name}".`; paintLevels(); }, 'nav small danger'), button('Cancel', () => { normal(); btns.firstChild.focus(); }));
        btns.querySelector('.danger').focus();
      }, 'nav small danger'),
    );
  };
  normal();
  card.append(img, info, btns);
  return card;
}
function playLevel(name, kind) {
  pendingMap = 'saved:' + name;
  openHost(kind);
}
$('levels-import').onclick = () => { $('levels-file').value = ''; $('levels-file').click(); };
$('levels-browse').onclick = () => openRepo(false);

// ---- the map repository: community maps from aos.party, through the relay's cache (server/
// maprepo.mjs; the site sends no CORS headers). Browse and search a page at a time; a map can be
// saved into Saved levels, played at once (it is saved too: games load maps from there), or, from
// the host map list, picked for the game being set up.
const REPO_SITE = 'aos.party';
const repo = { page: 1, pages: 0, total: 0, q: '', pick: false, seq: 0, busy: false, subs: false };
// (emoji and symbols the menu font has no glyphs for)
const plain = (s) => String(s || '').replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim();
function openRepo(pick) {
  if (!AOS.mapsBase()) return;
  repo.pick = !!pick;
  go('s-maprepo');
}
function repoMsg(t) { $('repo-msg').textContent = t; }
function paintRepoPager() {
  $('repo-prev').disabled = repo.busy || repo.page <= 1;
  $('repo-next').disabled = repo.busy || repo.page >= repo.pages;
  $('repo-page').textContent = repo.pages ? `${repo.page}/${repo.pages}` : '';
}
async function loadRepo() {
  const grid = $('repo-grid'), seq = ++repo.seq, base = AOS.mapsBase();
  $('repo-title').textContent = repo.pick ? 'Choose a map' : 'Map repository';
  $('repo-q').value = repo.q;
  $('repo-subs').classList.toggle('on', !!repo.subs);
  $('repo-subs').setAttribute('aria-pressed', repo.subs ? 'true' : 'false');
  // Subscribed: the maps kept in this browser (offline too), searched here
  if (repo.subs) {
    let list = [];
    try { list = (await LEVELS.list()).filter((l) => l.source?.site === REPO_SITE); } catch (e) { /* no storage */ }
    if (seq !== repo.seq) return;
    const q = repo.q.toLowerCase();
    const maps = list.map((l) => ({ id: l.source.id, title: l.source.title || l.name, authors: l.source.authors || [], thumb: l.source.thumb || '' }))
      .filter((m) => !q || m.title.toLowerCase().includes(q) || m.authors.some((a) => a.toLowerCase().includes(q)));
    repo.pages = 1; repo.page = 1;
    grid.innerHTML = '';
    for (const m of maps) grid.append(repoCard(m));
    repoMsg(maps.length ? `${maps.length} subscribed map${maps.length === 1 ? '' : 's'}, kept in this browser${repo.pick ? ': pick one for the game.' : '.'}`
      : q ? `No subscribed maps match "${repo.q}".` : 'No subscribed maps yet: Subscribe to maps to keep them here.');
    paintRepoPager();
    return;
  }
  repoMsg('Loading...');
  let data = null;
  try {
    const r = await fetch(`${base}/list?page=${repo.page}${repo.q ? '&q=' + encodeURIComponent(repo.q) : ''}`);
    data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'error ' + r.status);
  } catch (e) {
    if (seq !== repo.seq) return;
    grid.innerHTML = '';
    repoMsg(`Could not load the map list (${e.message}).`);
    paintRepoPager();
    return;
  }
  if (seq !== repo.seq) return;
  const maps = Array.isArray(data.maps) ? data.maps.slice(0, 100) : [];
  repo.pages = Math.max(0, data.pages | 0);
  repo.total = Math.max(0, data.total | 0);
  grid.innerHTML = '';
  for (const m of maps) grid.append(repoCard(m));
  repoMsg(maps.length ? `${repo.total} map${repo.total === 1 ? '' : 's'}${repo.q ? ` match${repo.total === 1 ? 'es' : ''} "${repo.q}"` : ''}${repo.pick ? ': pick one for the game.' : '.'}`
    : repo.q ? `No maps match "${repo.q}".` : 'No maps listed.');
  paintRepoPager();
  grid.scrollTop = 0;
}
function repoSearch() {
  repo.q = $('repo-q').value.replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  repo.page = 1;
  loadRepo();
}
$('repo-search').onclick = repoSearch;
$('repo-subs').onclick = () => { repo.subs = !repo.subs; repo.page = 1; loadRepo(); };
$('repo-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); repoSearch(); } });
$('repo-prev').onclick = () => { if (repo.page > 1) { repo.page--; loadRepo(); } };
$('repo-next').onclick = () => { if (repo.page < repo.pages) { repo.page++; loadRepo(); } };
// the saved copy of a repository map, if there is one
async function repoSaved(id) {
  try { return (await LEVELS.list()).find((l) => l.source?.site === REPO_SITE && l.source.id === id) || null; } catch (e) { return null; }
}
// downloads the map into Saved levels (once: a map saved before is reused); returns its name
async function repoFetch(m) {
  const had = await repoSaved(m.id);
  if (had) return { name: had.name, had: true };
  const title = LEVELS.cleanName(plain(m.title)) || `Map ${m.id}`;
  repoMsg(`Downloading "${title}"...`);
  const r = await fetch(`${AOS.mapsBase()}/vxl/${m.id}`);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'error ' + r.status);
  const vxl = await r.arrayBuffer();
  if (!LEVELS.valid(vxl)) throw new Error('it is not a classic 512x512 .vxl map');
  const authors = (Array.isArray(m.authors) ? m.authors : []).map(plain).filter(Boolean);
  return { name: await addLevel(title, vxl, null, { site: REPO_SITE, id: m.id, title, authors, thumb: m.thumb }), had: false };
}
// Thumbnails a few at a time, a failed one tried again after a moment (the relay fetches at most a
// few from the site at once and refuses the rest: a page of 32 asked all at once lost most of them)
const thumbs = { queue: [], busy: 0 };
function thumbQueue(img, url) { thumbs.queue.push({ img, url, tries: 0 }); thumbNext(); }
function thumbNext() {
  while (thumbs.busy < 3 && thumbs.queue.length) {
    const t = thumbs.queue.shift();
    if (!t.img.isConnected && t.tries) continue;   // (a page left behind)
    thumbs.busy++;
    const done = (ok) => {
      thumbs.busy--;
      if (!ok && ++t.tries < 4 && t.img.isConnected) setTimeout(() => { thumbs.queue.push(t); thumbNext(); }, 800 * t.tries);
      thumbNext();
    };
    t.img.onload = () => done(true);
    t.img.onerror = () => { t.img.removeAttribute('src'); done(false); };
    t.img.src = t.url;
  }
}
function repoCard(m) {
  const card = el('div', 'level-card repo-card');
  const id = Number(m.id) | 0, title = plain(m.title) || `Map ${id}`;
  const img = document.createElement('img');
  img.className = 'level-thumb repo-thumb'; img.alt = '';   // (no lazy loading: thumbQueue paces them)
  if (/^[0-9A-F]{1,16}$/.test(m.thumb)) thumbQueue(img, `${AOS.mapsBase()}/thumb/${m.thumb}`);
  const info = el('div', 'level-info');
  const name = el('div', 'level-name', title);
  const authors = (Array.isArray(m.authors) ? m.authors : []).map(plain).filter(Boolean);
  info.append(name, el('div', 'level-date', authors.length ? 'by ' + authors.join(', ') : '\u00a0'));
  const desc = plain(m.desc), tags = (Array.isArray(m.tags) ? m.tags : []).map(plain).filter(Boolean);
  if (desc) info.append(el('div', 'repo-desc', desc));
  if (tags.length) info.append(el('div', 'repo-tags', tags.join(', ')));
  card.title = [title, desc, tags.join(', ')].filter(Boolean).join('\n');
  const btns = el('div', 'level-buttons');
  const button = (label, fn, cls = 'nav small') => { const b = el('button', cls, label); b.onclick = fn; return b; };
  // a download, then what to do with the saved level; one at a time
  const fetchThen = (then) => async () => {
    if (repo.busy) return;
    repo.busy = true;
    for (const b of document.querySelectorAll('#repo-grid button')) b.disabled = true;
    paintRepoPager();
    try { const got = await repoFetch({ ...m, id }); await then(got); }
    catch (e) { repoMsg(`Could not get "${title}": ${e.message}.`); }
    finally {
      repo.busy = false;
      for (const b of document.querySelectorAll('#repo-grid button')) b.disabled = false;
      paintRepoPager();
    }
  };
  const normal = () => {
    btns.innerHTML = '';
    if (repo.pick) {
      btns.append(button('Use', fetchThen(({ name }) => { pendingMap = 'saved:' + name; back(); })));
      return;
    }
    // Subscribe keeps the map in this browser (Saved Maps in the host menus, offline too);
    // Unsubscribe removes that copy
    const sub = button('Subscribe', fetchThen(({ name }) => { repoMsg(`Subscribed to "${name}": it is in Saved Maps.`); normal(); }));
    repoSaved(id).then((had) => {
      if (!had || !sub.isConnected) return;
      sub.textContent = 'Unsubscribe';
      sub.onclick = async () => {
        await LEVELS.remove(had.name);
        repoMsg(`Unsubscribed from "${had.name}".`);
        if (repo.subs) { card.remove(); return; }
        normal();
      };
    });
    btns.append(
      sub,
      button('Play', () => {
        btns.innerHTML = '';
        btns.append(button('Skirmish', fetchThen(({ name }) => playLevel(name, 'skirmish'))), button('Host', fetchThen(({ name }) => playLevel(name, 'lan'))),
          button('Cancel', () => { normal(); btns.firstChild.focus(); }));
        btns.firstChild.focus();
      }),
    );
  };
  normal();
  card.append(img, info, btns);
  return card;
}
// no repository through this relay (--no-map-repo): no way in
if (!AOS.mapsBase()) { $('levels-browse').hidden = true; $('host-maprepo').remove(); }
$('levels-file').onchange = async () => {
  const msg = (t) => { $('levels-msg').textContent = t; };
  try { await importLevel($('levels-file').files, msg); } catch (e) { msg('Could not import: ' + e.message); }
  paintLevels();
};

// ---- screensaver: bots on a random map and mode, watched by the camera; any input ends it ----
let saverTimer = 0;
async function startScreensaver() {
  clearTimeout(saverTimer);
  if (lanSession?.kind === 'host') { lanSession.host.stop(); lanSession = null; }
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const type = pick(MAPMETA.types.filter((t) => t.fast));   // a map type quick to make, any theme
  const host = new LAN.Host({
    kind: 'screensaver', private: true, name: 'Screensaver',
    mode: pick(['ctf', 'tdm', 'dm']), capLimit: 5, fragLimit: 30, timeLimit: 0,
    team1: { name: 'Blue', color: [0, 0, 255] }, team2: { name: 'Green', color: [0, 255, 0] },
    bots: AOS.lowEnd ? 6 : 10, skill: pick([30, 45, 60, 75]), off: 0, friendlyFire: false,
    map: { name: 'Random', random: (Math.random() * 2 ** 32) >>> 0, size: pick(['medium', 'large', 'huge']), type: type.id, theme: type.themed ? pick(MAPMETA.themeIds) : 'normal' }, motd: [],
  });
  lanSession = { kind: 'host', host };
  try { await host.start(); } catch (e) { lanSession = null; return; }
  playFlags = { screensaver: '1', mute: '1' };
  startPlay('lan:32887', [{ slot: 1, device: 'any' }], 'host');
  playFlags = null;
  // a new map and mode now and then
  saverTimer = setTimeout(() => { if (lanSession?.host === host) { stopPlay(); startScreensaver(); } }, 4 * 60 * 1000);
}
$('screensaver-btn').onclick = startScreensaver;
function lanPlayHost() {
  if (lanSession?.kind !== 'host' || !lanSession.host.ready) return;
  startPlay('lan:32887', localPlayers(), 'host');
}
$('host-play').onclick = lanPlayHost;
$('host-pair').onclick = () => startPairing('host');
$('lan-pair').onclick = () => startPairing('join');

// ---- pairing by hand: no relay, just the two devices (LAN.Host / LAN.Join pairManual) ----
let pairing = null;   // { mode: 'host' | 'join', join?, stopCam? }
function pairStatus(t) { $('pair-status').textContent = t; }
async function startPairing(mode) {
  stopPairing();
  pairing = { mode };
  go('s-pair');
  $('pair-title').textContent = mode === 'host' ? 'Add a player' : 'Pair with host';
  $('pair-again').hidden = true;
  $('pair-paste').value = '';
  pairStatus('');
  if (mode === 'host') {
    $('pair-show').hidden = true;
    $('pair-read').hidden = false;
    $('pair-read-label').textContent = 'Scan the code on the joining device.';
    // straight to the camera: while it is on, the browser also puts this device's real local
    // address in the reply (not only a .local name), which connects on more networks
    $('pair-camera').click();
  } else {
    $('pair-show').hidden = false;
    $('pair-read').hidden = false;
    $('pair-show-label').textContent = '1. Show this to the host.';
    $('pair-read-label').textContent = '2. Scan the host\'s reply.';
    const j = new LAN.Join('');
    pairing.join = j;
    try {
      showCode(await j.pairManual(localPlayers().map((p) => p.slot)));
    } catch (e) { pairStatus(e.message); }
  }
}
function showCode(code) {
  pairing.code = code;
  PAIR.drawQR($('pair-qr'), code);
}
function stopPairing() {
  if (!pairing) return;
  pairing.stopCam?.();
  $('pair-video').classList.remove('on');
  // an unfinished join is dropped; a finished one belongs to lanSession now
  if (pairing.join && lanSession?.join !== pairing.join) pairing.join.stop();
  pairing = null;
}
async function gotPairCode(text) {
  const p = pairing;
  if (!p || p.busy) return;
  text = String(text || '').trim();
  if (text.length < 60) return;
  p.busy = true;
  try {
    if (p.mode === 'host') {
      if (lanSession?.kind !== 'host') throw new Error('Not hosting');
      const reply = await lanSession.host.pairManual(text);
      p.stopCam?.(); p.stopCam = null;
      $('pair-video').classList.remove('on');
      $('pair-read').hidden = true;
      $('pair-show').hidden = false;
      $('pair-show-label').textContent = 'Now scan this on the joining device.';
      showCode(reply);
      $('pair-again').hidden = false;
      pairStatus('The player joins once their device reads this.');
    } else {
      await p.join.acceptReply(text);
      p.stopCam?.(); p.stopCam = null;
      $('pair-video').classList.remove('on');
      pairStatus('Connecting...');
      await p.join.opened();
      if (lanSession?.kind === 'join') lanSession.join.stop();
      lanSession = { kind: 'join', join: p.join, code: 'LAN' };
      startPlay('lan:32887', localPlayers(), 'paired');
    }
  } catch (e) {
    pairStatus(/version|short|incomplete|candidate|atob|decode|character/i.test(e.message) ? 'That is not a pairing code.' : e.message);
  } finally {
    p.busy = false;
  }
}
$('pair-paste').addEventListener('input', () => gotPairCode($('pair-paste').value));
$('pair-camera').onclick = async () => {
  if (!pairing || pairing.stopCam) return;
  try {
    $('pair-video').classList.add('on');
    pairing.stopCam = await PAIR.scan($('pair-video'), gotPairCode);
  } catch (e) {
    $('pair-video').classList.remove('on');
    pairStatus(e.name === 'NotAllowedError' ? 'Camera blocked: paste the code instead.' : e.message);
  }
};
$('pair-copy').onclick = async () => {
  if (!pairing?.code) return;
  try { await navigator.clipboard.writeText(pairing.code); $('pair-copy').textContent = 'Copied'; }
  catch (e) { $('pair-paste').value = pairing.code; $('pair-paste').select(); }
  setTimeout(() => { $('pair-copy').textContent = 'Copy code'; }, 2000);
};
$('pair-again').onclick = () => startPairing('host');
$('host-stop').onclick = () => {
  if (lanSession?.kind === 'host') lanSession.host.stop();
  lanSession = null;
  paintHost();
};
// leaving the page ends a hosted game: say so
window.addEventListener('beforeunload', (e) => {
  if (lanSession?.kind === 'host' && lanSession.host.players > 0) { e.preventDefault(); e.returnValue = ''; }
});

let playFlags = null;   // extra settings for the game page (the screensaver's)
// an online room's game: the address keeps the room's link (?join=CODE: lobby.js showAddress)
function keepRoomCode(url) {
  const code = typeof LOBBY_UI !== 'undefined' && LOBBY_UI.roomCode?.();
  if (code && !AOS.CFG.app && !window.aosApp) { url.search = ''; url.searchParams.set('join', code); }
}
// Head to head on one touch screen (as in ShareDoom): with two players and a touch one among them,
// the screen splits top and bottom and player 2's view is the top half, turned to face player 1
// across the device (its touch controls turn with it). "The same way" in Splitscreen turns it off.
let facingSplit = false;
function startPlay(addrText, players, lan) {
  facingSplit = players.length === 2 && players.some((p) => p.device === 'touch') && (localStorage.getItem('aos.facing') || 'opposite') === 'opposite';
  const url = new URL(location.href);
  url.search = lan ? (lan === 'host' || lan === 'paired' ? '' : '?lan=' + encodeURIComponent(lan)) : '?ip=' + encodeURIComponent(addrText);
  keepRoomCode(url);
  history.replaceState(null, '', url);
  $('menu-screens').hidden = true;
  $('play').hidden = false;
  $('play').innerHTML = '';
  frames = [];
  const muteOthers = players.length > 1 && (localStorage.getItem('aos.splitsound') || 'one') === 'one';
  players.forEach((pl, n) => {
    const q = new URLSearchParams({ ip: addrText, slot: pl.slot, embedded: 1, players: players.length });
    if (lan) q.set('lan', lan === 'host' ? (lanSession?.host?.code || 'host') : lan);
    for (const [k, v] of Object.entries(playFlags || {})) q.set(k, v);
    q.set('kb', pl.device === 'pad' || pl.device === 'touch' ? '0' : '1');
    if (pl.device === 'touch') q.set('touch', '1');
    if (muteOthers && n > 0) q.set('mute', '1');
    const relay = AOS.CFG.fixedRelay ? null : AOS.params.get('relay');
    if (relay) q.set('relay', relay);
    const f = document.createElement('iframe');
    f.src = 'play.html?' + q;
    f.allow = 'fullscreen; gamepad; autoplay; clipboard-write';
    f.title = `Player ${pl.slot}`;
    if (pl.device === 'pad') f.classList.add('padonly');
    if (n === 1 && facingSplit) f.classList.add('facing');
    $('play').append(f);
    frames.push({ ...pl, iframe: f });
  });
  layout();
  const kb = frames.find((f) => f.device !== 'pad');
  if (kb) kb.iframe.addEventListener('load', () => kb.iframe.contentWindow.focus(), { once: true });
}

function layout() {
  const n = frames.length;
  const W = window.innerWidth, H = window.innerHeight;
  const rects = [];
  if (n === 1) rects.push([0, 0, W, H]);
  else if (n === 2) {
    if (facingSplit) rects.push([0, H / 2, W, H / 2], [0, 0, W, H / 2]);
    else if ((localStorage.getItem('aos.split2') || 'tb') === 'lr') rects.push([0, 0, W / 2, H], [W / 2, 0, W / 2, H]);
    else rects.push([0, 0, W, H / 2], [0, H / 2, W, H / 2]);
  } else if (n === 3) rects.push([0, 0, W, H / 2], [0, H / 2, W / 2, H / 2], [W / 2, H / 2, W / 2, H / 2]);
  else rects.push([0, 0, W / 2, H / 2], [W / 2, 0, W / 2, H / 2], [0, H / 2, W / 2, H / 2], [W / 2, H / 2, W / 2, H / 2]);
  frames.forEach((f, i) => {
    const [x, y, w, h] = rects[i];
    Object.assign(f.iframe.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  });
}
window.addEventListener('resize', layout);

function stopPlay() {
  $('play').innerHTML = '';
  $('play').hidden = true;
  frames = [];
  const url = new URL(location.href);
  url.search = '';
  keepRoomCode(url);
  history.replaceState(null, '', url);
  $('menu-screens').hidden = false;
  if (typeof LOBBY_UI !== 'undefined' && LOBBY_UI.onPlayEnded()) return;
  // a hosted game keeps running (Stop hosting ends it); a skirmish or the screensaver is over
  if (lanSession?.kind === 'host' && lanSession.host.opts.private) {
    clearTimeout(saverTimer);
    const kind = lanSession.host.opts.kind;
    lanSession.host.stop();
    lanSession = null;
    go(kind === 'skirmish' ? 's-host' : 's-main', false);
    return;
  }
  if (lanSession?.kind === 'host') { go('s-host', false); return; }
  if (lanSession?.kind === 'join') { lanSession.join.stop(); lanSession = null; go('s-lan', false); return; }
  go(splitMode ? 's-split' : 's-main', false);
}

window.addEventListener('message', (ev) => {
  if (ev.origin !== location.origin || !ev.data) return;
  if (ev.data.type === 'aos-leave') {
    const i = frames.findIndex((f) => f.slot === ev.data.slot);
    if (i >= 0) { frames[i].iframe.remove(); frames.splice(i, 1); }
    if (!frames.length) { stopPlay(); return; }
    layout();
    // (the one that left may have had the keyboard: give it to the keyboard player left, or the
    // first view, so the game left behind takes input; it softlocked mid-setup otherwise)
    const kb = frames.find((f) => f.device !== 'pad') || frames[0];
    try { kb.iframe.focus(); kb.iframe.contentWindow.focus(); } catch (e) { /* loading */ }
  }
});

// ---- gamepads: menus, lobby, and each player's own pad while playing ----
let lastButtons = [];
const menuHandlers = {
  dir: (d) => {
    const root = $(screen);
    if (d === 'up') AOS.navMove(root, -1);
    else if (d === 'down') AOS.navMove(root, 1);
    else AOS.navAdjust(d === 'left' ? -1 : 1);
  },
  a: () => AOS.navActivate(),
  b: () => { if (screen !== 's-main') back(); },
};
const menuNav = AOS.padNavigator(menuHandlers);

// Browsers hand live gamepad data only to the frame that has focus (Firefox; Chromium for
// some setups); once a player's game frame is focused, this page may see frozen or no pads.
// So read every frame's view and keep, for each pad, the one updated most recently.
function readPads() {
  const views = [navigator, ...frames.map((f) => { try { return f.iframe.contentWindow.navigator; } catch (e) { return null; } })];
  const best = [];
  for (const nav of views) {
    let list;
    try { list = nav?.getGamepads?.() || []; } catch (e) { continue; }
    for (const gp of list) {
      if (!gp || gp.connected === false) continue;
      const cur = best[gp.index];
      if (!cur || (gp.timestamp || 0) > (cur.timestamp || 0)) best[gp.index] = gp;
    }
  }
  return best.map(AOS.snapshot);
}

function tick() {
  requestAnimationFrame(tick);
  const pads = readPads();
  if (frames.length) {
    for (const f of frames) {
      const s = f.device === 'pad' ? pads[f.index] || null : f.device === 'any' ? AOS.mergedSnapshot(pads) : null;
      try { f.iframe.contentWindow.aosPad?.(s); } catch (e) { /* loading */ }
    }
    return;
  }
  if (screen === 's-split') {
    // (A on a gamepad nobody has yet makes it a player's; otherwise pads move about the menu as anywhere)
    let claimed = false;
    pads.forEach((s, i) => {
      if (!s) return;
      const was = lastButtons[i] || [];
      if (AOS.pressed(s, 0) && !(was[0] > 0.5) && claimPad(i)) claimed = true;
      lastButtons[i] = s.buttons;
    });
    if (claimed) return;
  }
  if (settingsUi?.padTick(AOS.mergedSnapshot(pads))) return;
  menuNav(AOS.mergedSnapshot(pads));
}
requestAnimationFrame(tick);

// keyboard in menus
window.addEventListener('keydown', (ev) => {
  if (frames.length || settingsUi?.capturing()) return;
  const typing = document.activeElement?.tagName === 'INPUT' && /text|search/.test(document.activeElement.type);
  if (ev.key === 'Escape' && screen !== 's-main') { ev.preventDefault(); back(); }
  else if (ev.key === 'ArrowDown') { ev.preventDefault(); AOS.navMove($(screen), 1); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); AOS.navMove($(screen), -1); }
  else if (!typing && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { if (AOS.navAdjust(ev.key === 'ArrowLeft' ? -1 : 1)) ev.preventDefault(); }
});
// ---- full screen, installable page ----
$('fullscreen').onclick = () => {
  if (document.fullscreenElement) { document.exitFullscreen?.(); return; }
  (document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }) || Promise.reject())
    .then(() => window.screen.orientation?.lock?.('landscape').catch(() => {})).catch(() => {});
};
// ---- the apps: desktop (client/, Electron: window.aosApp) and Android (mobile/, config app) ----
// Releases are on GitHub (AOS_CONFIG.repo for another copy's). The website offers them ("Get the
// app"); the desktop app updates itself and says when to restart; the Android app asks GitHub for
// the latest release and offers its .apk (Android installs it over this one: same signing key).
const APP_REPO = /^[\w.-]+\/[\w.-]+$/.test(AOS.CFG.repo || '') ? AOS.CFG.repo : 'AgitationSkeleton/aceofspades_html5';
const RELEASES = `https://github.com/${APP_REPO}/releases/latest`;
const IN_APP = !!(window.aosApp || AOS.CFG.app);
const newerVersion = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; }
  return false;
};
function offerUpdate(text, act) {
  const b = $('update-btn');
  b.textContent = text;
  b.hidden = false;
  b.onclick = () => { if (!frames.length) act(); };
}
if (!IN_APP) {
  $('get-app').hidden = false;
  $('get-app').onclick = () => window.open(RELEASES, '_blank', 'noopener');
} else if (window.aosApp) {
  window.aosApp.onUpdateReady((v) => offerUpdate(`Version ${v} ready: restart`, () => window.aosApp.restartToUpdate()));
  window.aosApp.onUpdateAvailable((u) => offerUpdate(`Version ${u.version} is out: download`, () => window.open(u.url || RELEASES, '_blank')));
} else if (AOS.CFG.app === 'android' && /^\d+(\.\d+)*$/.test(AOS.CFG.appVersion || '')) {
  const DOWNLOADS = `https://github.com/${APP_REPO}/releases/download/`;
  setTimeout(() => {
    fetch(`https://api.github.com/repos/${APP_REPO}/releases/latest`, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } })
      .then((r) => (r.ok ? r.json() : null)).then((rel) => {
        const v = String(rel?.tag_name || '').replace(/^v/, '');
        if (!/^\d+(\.\d+)*$/.test(v) || rel.draft || rel.prerelease || !newerVersion(v, AOS.CFG.appVersion)) return;
        const apk = (rel.assets || []).map((a) => String(a.browser_download_url || ''))
          .find((u) => /\.apk$/i.test(u) && u.startsWith(DOWNLOADS) && !/%2e|%2f|\/\.\.?\//i.test(u));
        offerUpdate(`Version ${v} is out: download`, () => window.open(apk || RELEASES, '_blank'));
      }).catch(() => {});
  }, 5000);
}
// the offline copy (sw.js): set up once the page has loaded and settled, so its downloads do not
// compete with the game's own on a first visit (not in the apps: they carry their files)
if (!IN_APP && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  // (a first visit waits a few seconds so the offline copy does not compete with the game's own
  // downloads; a return visit asks for a newer build at once: it is applied on load, watchUpdates)
  const registerSw = () => setTimeout(() => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(watchUpdates).catch(() => {}), navigator.serviceWorker.controller ? 0 : 4000);
  if (document.readyState === 'complete') registerSw(); else window.addEventListener('load', registerSw, { once: true });
}
// Updates: the browser is asked for a newer build now and then (and on coming back to the tab); a
// newer one downloads in the background and waits. The menu then offers "Update available"; a
// game in progress is never reloaded: its pause menu only says the update installs on leaving.
window.AOS_UPDATE_READY = false;
function watchUpdates(reg) {
  let asked = false, reloading = false, skipped = false;
  // A newer build found just after the page loads, while nothing has started (no game, not hosting,
  // not in a room), goes in at once: a reload takes the update. Later, or busy: the button.
  const loadedAt = performance.now();
  const idle = () => !frames.length && !lanSession && !(typeof LOBBY_UI !== 'undefined' && LOBBY_UI.session());
  const ready = () => {
    if (!reg.waiting) return;
    // a page loaded past the offline copy (Ctrl+Shift+R) is not controlled by it, but its game frame
    // would be: the newer build goes in now, with nothing to reload here
    // (never a reload: `asked` stays false. A first visit's own install passes through waiting too:
    // that one activates by itself, and reloading for it killed a game started in the first seconds)
    if (!navigator.serviceWorker.controller) { if (reg.active && !skipped) { skipped = true; reg.waiting.postMessage({ type: 'skipWaiting' }); } return; }
    if (!asked && idle() && performance.now() - loadedAt < (window.AOS_AUTO_UPDATE_MS ?? 120000)) {   // (tests: AOS_AUTO_UPDATE_MS)
      asked = true;
      $('update-btn').hidden = false;
      $('update-btn').textContent = 'Updating...';
      reg.waiting.postMessage({ type: 'skipWaiting' });
      return;
    }
    window.AOS_UPDATE_READY = true;
    $('update-btn').hidden = false;
  };
  const check = () => { if (navigator.onLine !== false) reg.update().then(ready, () => {}); };
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w?.addEventListener('statechange', () => { if (w.state === 'installed') ready(); });
  });
  ready();
  check();   // (now: a reload finds a newer build straight away)
  setTimeout(check, 30000);
  setInterval(check, 15 * 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.addEventListener('online', check);
  // (only after the button: the very first install also changes the controller, mid-game perhaps)
  // (and only while nothing runs: an update found idle can take over a moment after a game has begun;
  // that game is never reloaded, the button waits for after it)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!asked || reloading) return;
    if (!idle()) { asked = false; window.AOS_UPDATE_READY = true; $('update-btn').textContent = 'Update available: reload'; $('update-btn').hidden = false; return; }
    reloading = true;
    location.reload();
  });
  $('update-btn').onclick = () => {
    if (frames.length) return;   // (not while a game runs: the button is not shown then anyway)
    asked = true;
    $('update-btn').textContent = 'Updating...';
    if (reg.waiting) reg.waiting.postMessage({ type: 'skipWaiting' }); else location.reload();
  };
}
// landscape only: locked where the browser allows it (installed app, full screen), else a prompt
function checkOrientation() {
  const portrait = window.innerHeight > window.innerWidth * 1.1;
  $('rotate').hidden = !(AOS.touchDevice && portrait);
}
window.addEventListener('resize', checkOrientation);
checkOrientation();
const lockLandscape = () => window.screen.orientation?.lock?.('landscape').catch(() => {});
lockLandscape();
// In full screen, keys such as Ctrl+W (close tab), Ctrl+T, Ctrl+N and Ctrl+Q go to the game instead
// of the browser (the Keyboard Lock API: Chromium, full screen only). Esc still leaves full screen.
function keyboardLock() {
  const k = navigator.keyboard;
  if (!k?.lock) return;
  if (document.fullscreenElement) k.lock(['KeyW', 'KeyT', 'KeyN', 'KeyQ', 'KeyR', 'KeyS', 'KeyD', 'KeyA', 'Tab', 'Escape']).catch(() => {});
  else k.unlock();
}
document.addEventListener('fullscreenchange', () => { if (document.fullscreenElement) lockLandscape(); keyboardLock(); });

// installing as an app: Chromium's prompt, or Safari's Share > Add to Home Screen on iOS
const installed = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true;
const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('install').hidden = false;
});
window.addEventListener('appinstalled', () => { installPrompt = null; $('install').hidden = true; });
$('install').onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => {});
  installPrompt = null;
  $('install').hidden = true;
};
if (!installed && iOS) { $('install-hint').textContent = 'To install: Share, then Add to Home Screen.'; $('install-hint').hidden = false; }
if (installed) $('fullscreen').hidden = !document.fullscreenEnabled;

// ---- start: ?ip= joins straight away ----
const direct = AOS.parseAddress(AOS.params.get('ip'));
const lanLinkCode = String(AOS.params.get('lan') || '').toUpperCase();
if (direct) startPlay(direct.text, [{ slot: 1, device: 'any' }]);
else if (/^[A-Z]{4}$/.test(lanLinkCode)) { go('s-lan', false); $('lan-code').value = lanLinkCode; lanJoin(lanLinkCode); }
else go('s-main', false);
