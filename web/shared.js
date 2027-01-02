// Shared by the menu page (index.html) and the game page (play.html):
// settings per player, key and gamepad tables, addresses, relay URLs, menu navigation.
'use strict';

const AOS = (() => {
  const CFG = window.AOS_CONFIG || {};
  const params = new URLSearchParams(location.search);

  // ---- relay and server list ------------------------------------------------------------
  function relayUrl() {
    // (a deployment with fixedRelay uses only its own relay)
    const p = CFG.fixedRelay ? CFG.relay : params.get('relay') || CFG.relay;
    if (p) return p;
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/relay';
  }
  // the lobby + score server: AOS_CONFIG.lobby (false: none), else the relay's own host
  function lobbyBase() {
    const c = CFG.lobby;
    if (c === false) return null;
    if (typeof c === 'string' && c) return c.replace(/\/+$/, '');
    try {
      const u = new URL(relayUrl().replace(/^ws/, 'http'));
      return (u.origin + u.pathname.replace(/\/relay$/, '')).replace(/\/+$/, '');
    } catch (e) { return null; }
  }
  // the map repository browser's proxy (relay maprepo.mjs): AOS_CONFIG.maps (false: none), else
  // the relay's own host, found like the lobby, so pages served elsewhere (the apps) reach it too
  function mapsBase() {
    const c = CFG.maps;
    if (c === false) return null;
    if (typeof c === 'string' && c) return c.replace(/\/+$/, '');
    try {
      const u = new URL(relayUrl().replace(/^ws/, 'http'));
      return (u.origin + u.pathname.replace(/\/relay$/, '')).replace(/\/+$/, '') + '/maps';
    } catch (e) { return null; }
  }
  // a round trip to the game relay in ms (an HTTP request to its /health), or null: rooms' ping
  // estimate (lobby.js)
  async function relayRtt() {
    try {
      const u = new URL(relayUrl().replace(/^ws/, 'http'));
      u.pathname = u.pathname.replace(/\/relay$/, '').replace(/\/+$/, '') + '/health';
      const best = [];
      for (let i = 0; i < 2; i++) {
        const t = performance.now();
        const r = await fetch(u.toString(), { cache: 'no-store' });
        if (!r.ok) return null;
        best.push(performance.now() - t);
      }
      return Math.round(Math.min(...best));
    } catch (e) { return null; }
  }
  function serversUrl() {
    if (CFG.servers) return CFG.servers;
    const u = new URL(relayUrl().replace(/^ws/, 'http'));
    u.pathname = u.pathname.replace(/\/relay$/, '') + '/servers';
    u.pathname = u.pathname.replace(/\/\/+/g, '/');
    return u.toString();
  }

  // ---- addresses ------------------------------------------------------------------------
  // accepts aos://<int>:port, aos://host:port, host:port, host (port 32887)
  function parseAddress(text) {
    let s = String(text || '').trim();
    if (!s) return null;
    s = s.replace(/^aos:\/\//i, '').replace(/\/+$/, '');
    let host = s, port = 32887;
    const m = /^(.*):(\d{1,5})$/.exec(s);
    if (m) { host = m[1]; port = Number(m[2]); }
    if (!host || port < 1 || port > 65535) return null;
    if (/^\d+$/.test(host)) {
      const n = Number(host) >>> 0;
      host = `${n & 255}.${(n >>> 8) & 255}.${(n >>> 16) & 255}.${n >>> 24}`;
    }
    if (!/^[A-Za-z0-9.-]+$/.test(host) || host.length > 200) return null;
    return { host: host.toLowerCase(), port, text: port === 32887 ? host.toLowerCase() : `${host.toLowerCase()}:${port}` };
  }

  // ---- keys (GLFW codes as Emscripten's GLFW reports them) ------------------------------
  // Emscripten's own DOM keyCode -> GLFW table (src/lib/libglfw.js, Emscripten 7): Enter is ENTER
  // (257), Shift LEFT_SHIFT (340), Ctrl LEFT_CONTROL (341), Alt LEFT_ALT (342), either side. (Older
  // Emscripten gave the right-hand codes 344-347 and KP_ENTER: profiles are moved on, loadProfile.)
  const KEYCODE_TO_GLFW = {
    32: 32, 222: 39, 188: 44, 173: 45, 189: 45, 190: 46, 191: 47, 59: 59, 61: 61, 187: 61,
    219: 91, 220: 92, 221: 93, 192: 96, 27: 256, 13: 257, 9: 258, 8: 259, 45: 260, 46: 261,
    39: 262, 37: 263, 40: 264, 38: 265, 33: 266, 34: 267, 36: 268, 35: 269, 20: 280, 145: 281,
    144: 282, 44: 283, 19: 284, 96: 320, 97: 321, 98: 322, 99: 323, 100: 324, 101: 325, 102: 326,
    103: 327, 104: 328, 105: 329, 110: 330, 111: 331, 106: 332, 109: 333, 107: 334, 16: 340,
    17: 341, 18: 342, 91: 343, 224: 343, 93: 348, 136: 314,
  };
  for (let c = 48; c <= 57; c++) KEYCODE_TO_GLFW[c] = c;
  for (let c = 65; c <= 90; c++) KEYCODE_TO_GLFW[c] = c;
  for (let c = 112; c <= 135; c++) KEYCODE_TO_GLFW[c] = 290 + (c - 112);

  const GLFW_NAMES = {
    32: 'Space', 39: "'", 44: ',', 45: '-', 46: '.', 47: '/', 59: ';', 61: '=', 91: '[', 92: '\\', 93: ']', 96: '`',
    256: 'Esc', 257: 'Enter', 335: 'Enter', 258: 'Tab', 259: 'Backspace', 260: 'Insert', 261: 'Delete',
    262: 'Right', 263: 'Left', 264: 'Down', 265: 'Up', 266: 'Page Up', 267: 'Page Down', 268: 'Home', 269: 'End',
    280: 'Caps Lock', 281: 'Scroll Lock', 282: 'Num Lock', 283: 'Print', 284: 'Pause',
    330: 'Num .', 331: 'Num /', 332: 'Num *', 333: 'Num -', 334: 'Num +', 336: 'Num 1',
    340: 'Shift', 341: 'Ctrl', 342: 'Alt', 343: 'Super', 344: 'Shift', 345: 'Ctrl', 346: 'Alt', 347: 'Super', 348: 'Menu',
  };
  for (let c = 48; c <= 57; c++) GLFW_NAMES[c] = String.fromCharCode(c);
  for (let c = 65; c <= 90; c++) GLFW_NAMES[c] = String.fromCharCode(c);
  for (let i = 0; i < 25; i++) GLFW_NAMES[290 + i] = 'F' + (i + 1);
  for (let i = 0; i < 10; i++) GLFW_NAMES[320 + i] = 'Num ' + i;
  const keyName = (code) => (code ? GLFW_NAMES[code] || `#${code}` : '—');

  // keyboard actions: the names are BetterSpades' config.ini [controls] keys
  const KEY_ACTIONS = [
    ['move_forward', 'Forward', 87, 'Movement'],
    ['move_backward', 'Backward', 83, 'Movement'],
    ['move_left', 'Left', 65, 'Movement'],
    ['move_right', 'Right', 68, 'Movement'],
    ['jump', 'Jump', 32, 'Movement'],
    // (C, not Ctrl: in a browser Ctrl+W closes the tab, and pages cannot stop it outside full screen)
    ['crouch', 'Crouch', 67, 'Movement'],
    ['sprint', 'Sprint', 340, 'Movement'],
    ['sneak', 'Sneak', 86, 'Movement'],
    ['reload', 'Reload', 82, 'Weapons'],
    ['tool_spade', 'Spade', 49, 'Weapons'],
    ['tool_block', 'Block', 50, 'Weapons'],
    ['tool_gun', 'Gun', 51, 'Weapons'],
    ['tool_grenade', 'Grenade', 52, 'Weapons'],
    ['tool_pickaxe', 'Pickaxe (0.52)', 53, 'Weapons'],
    ['last_tool', 'Last tool', 81, 'Weapons'],
    ['change_weapon', 'Choose gun', 46, 'Weapons'],
    ['cube_color_sample', 'Pick color', 69, 'Block'],
    ['cube_color_up', 'Color up', 265, 'Block'],
    ['cube_color_down', 'Color down', 264, 'Block'],
    ['cube_color_left', 'Color left', 263, 'Block'],
    ['cube_color_right', 'Color right', 262, 'Block'],
    ['view_map', 'Map', 77, 'Game'],
    ['view_score', 'Scores', 258, 'Game'],
    ['change_team', 'Choose team', 44, 'Game'],
    ['chat_global', 'Chat', 84, 'Game'],
    ['chat_command', 'Command', 47, 'Game'],
    ['hide_hud', 'Hide HUD', 295, 'Game'],
    ['network_stats', 'Net stats', 301, 'Game'],
  ];
  // fixed keys the game needs but the menu does not offer (Esc opens this page's menu)
  const FIXED_KEYS = { quit_game: 256, volume_up: 334, volume_down: 333, screenshot: 0, fullscreen: 0, save_map: 0 };

  // ---- gamepad (standard mapping) -------------------------------------------------------
  const PAD_BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'Up', 'Down', 'Left', 'Right', 'Home'];
  // bits match web_api.c
  const PAD_ACTIONS = [
    ['fire', 'Fire', 0, 7],
    ['aim', 'Aim', 1, 6],
    ['jump', 'Jump', 2, 0],
    ['crouch', 'Crouch', 3, 1],
    ['sprint', 'Sprint', 4, 10],
    ['sneak', 'Sneak', 5, 11],
    ['reload', 'Reload', 6, 2],
    ['next_tool', 'Next tool', 7, 5],
    ['prev_tool', 'Previous tool', 8, 4],
    ['pick_color', 'Pick color', 9, 3],
    ['last_tool', 'Last tool', 10, -1],
    ['score', 'Scores', 11, 8],
    ['map', 'Map', 12, -1],
    ['change_team', 'Choose team', 13, -1],
    ['change_weapon', 'Choose gun', 14, -1],
  ];
  const PAD_DPAD_BITS = [15, 16, 17, 18]; // up, down, left, right: the game decides what they do

  // ---- settings, one profile per splitscreen slot -------------------------------------
  function defaultProfile(slot) {
    const keys = {};
    for (const [id, , def] of KEY_ACTIONS) keys[id] = def;
    const pad = {};
    for (const [id, , , def] of PAD_ACTIONS) pad[id] = def;
    return {
      name: slot > 1 ? `Deuce${slot}` : 'Deuce',
      color: ['#ff8c00', '#00b4ff', '#ff3cc8', '#ffe600'][(slot - 1) & 3],   // own colour in free-for-all games
      sensitivity: 5, invertY: false, fov: 70, volume: 8,
      holdAim: false, showFps: false, chatShadow: true, voxlapModels: false, playerArms: false,
      // Beta 0.52's chat sound in every game; its look and sound: '0.75', '0.52' or 'game' (in 0.52 games)
      chatSound: true, look052: '0.75',
      // chat formatting: >greentext, <pinktext, ==redtext== (game and lobby chat)
      chatGreen: true, chatPink: true, chatRed: true,
      padLook: 180, padInvertY: false, padDeadzone: 0.18, padSprintToggle: true,
      resolution: 'auto', viewDistance: 128, halfRate: false, frameRate: 'screen', sights: 'classic', chatOrder: 'top',
      touchMode: 'auto', touchScheme: 'modern', touchOpacity: 0.5, touchLookH: 5, touchLookV: 5,
      touchInvertY: false, touchFireStick: true, touchVibrate: false, touchLayout: {}, touchButtons: {},
      keys, pad,
    };
  }
  function loadProfile(slot) {
    const def = defaultProfile(slot);
    try {
      const saved = JSON.parse(localStorage.getItem(`aos.profile.${slot}`) || 'null');
      if (saved && typeof saved === 'object') {
        const p = { ...def, ...saved, keys: { ...def.keys, ...(saved.keys || {}) }, pad: { ...def.pad, ...(saved.pad || {}) } };
        // crouch on Ctrl was the old default: C now (once; a later choice of Ctrl stays)
        if (!saved.crouchC) { if (p.keys.crouch === 345 || p.keys.crouch === 341) p.keys.crouch = 67; p.crouchC = 1; }
        // keys saved with the old codes for Shift, Ctrl, Alt, Super, Enter, Num 1 (which this
        // Emscripten never sends: Shift did not sprint): the codes it does send (once)
        if (!saved.keys7) {
          const MOVE = { 344: 340, 345: 341, 346: 342, 347: 343, 335: 257, 336: 321 };
          for (const k of Object.keys(p.keys)) if (MOVE[p.keys[k]]) p.keys[k] = MOVE[p.keys[k]];
          p.keys7 = 1;
        }
        return p;
      }
    } catch (e) { /* defaults */ }
    return def;
  }
  function saveProfile(slot, p) {
    localStorage.setItem(`aos.profile.${slot}`, JSON.stringify(p));
  }
  const cleanName = (s) => String(s || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 15) || 'Deuce';

  // BetterSpades config.ini for this profile
  function configIni(p, width, height, mute) {
    const v = (b) => (b ? 1 : 0);
    const lines = ['[client]',
      `name = ${cleanName(p.name)}`, `xres = ${width}`, `yres = ${height}`, 'windowed = 1',
      `vol = ${mute ? 0 : Math.max(0, Math.min(10, Math.round(p.volume)))}`,
      `inverty = ${v(p.invertY)}`, `mouse_sensitivity = ${Number(p.sensitivity).toFixed(4)}`,
      'show_news = 0', 'multisamples = 0', 'greedy_meshing = 1', 'vsync = 1',
      `show_fps = ${v(p.showFps)}`, `voxlap_models = ${v(p.voxlapModels)}`, 'force_displaylist = 0',
      'smooth_fog = 0', 'ambient_occlusion = 0', `camera_fov = ${Number(p.fov).toFixed(2)}`,
      `hold_down_sights = ${v(p.holdAim)}`, `chat_shadow = ${v(p.chatShadow)}`, `show_player_arms = ${v(p.playerArms)}`,
      `chat_sound = ${v(p.chatSound !== false)}`, `look_052 = ${p.look052 === '0.52' ? 1 : p.look052 === 'game' ? 2 : 0}`,
      `render_distance = ${Math.max(32, Math.min(128, Number(p.viewDistance) || 128))}`,
      '', '[controls]'];
    for (const [id] of KEY_ACTIONS) lines.push(`${id} = ${p.keys[id] | 0}`);
    for (const [id, code] of Object.entries(FIXED_KEYS)) lines.push(`${id} = ${code}`);
    return lines.join('\n') + '\n';
  }

  // ---- slow devices ------------------------------------------------------------------
  // phones, tablets and machines with few cores or little memory get a lower default resolution
  const touchDevice = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const lowEnd = touchDevice || (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;
  // device pixels per CSS pixel to render at: a profile's resolution setting, the screen and the split
  function renderScale(p, players = 1) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (p.resolution && p.resolution !== 'auto') return dpr * Number(p.resolution);
    let s = dpr;
    if (players >= 3) s = Math.min(s, 1);
    else if (players === 2) s = Math.min(s, 1.25);
    if (lowEnd) s = Math.min(s, 1) * (touchDevice ? 0.75 : 1);
    return s;
  }

  // ---- gamepads -----------------------------------------------------------------------
  function snapshot(gp) {
    if (!gp) return null;
    return { index: gp.index, id: gp.id, buttons: gp.buttons.map((b) => b.value), axes: [...gp.axes] };
  }
  // all connected pads merged (single player: any pad drives player 1)
  function mergedSnapshot(pads) {
    const list = pads.filter(Boolean);
    if (!list.length) return null;
    const out = { index: -1, id: 'any', buttons: [], axes: [0, 0, 0, 0] };
    for (const s of list) {
      s.buttons.forEach((v, i) => { out.buttons[i] = Math.max(out.buttons[i] || 0, v); });
      s.axes.forEach((v, i) => { if (Math.abs(v) > Math.abs(out.axes[i] || 0)) out.axes[i] = v; });
    }
    return out;
  }
  const pressed = (s, i) => !!s && (s.buttons[i] || 0) > 0.5;

  function stick(x, y, dead) {
    const m = Math.hypot(x, y);
    if (m < dead) return [0, 0];
    const k = Math.min(1, (m - dead) / (1 - dead)) / m;
    return [x * k, y * k];
  }

  // ---- menu navigation (keyboard, mouse, gamepad) -------------------------------------
  // items: elements with .nav; left/right adjust ranges, toggles and selects
  // Focus that a screen gives by itself (not the player's tap): on a touch screen never a text
  // box, which would open the on-screen keyboard unasked; the first other item instead.
  const touchScreen = () => matchMedia('(pointer: coarse)').matches;
  const typing = (e) => !!e && (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit|reset|color|file|image)$/.test(e.type)));
  function autoFocus(e, others = []) {
    if (!touchScreen() || !typing(e)) { e?.focus(); return; }
    const next = others.find((o) => o !== e && !typing(o));
    if (next) next.focus(); else if (typing(document.activeElement)) document.activeElement.blur();
  }
  function navItems(root) {
    return [...root.querySelectorAll('.nav')].filter((e) => e.offsetParent !== null && !e.disabled);
  }
  function navMove(root, dir) {
    const items = navItems(root);
    if (!items.length) return;
    let i = items.indexOf(document.activeElement);
    i = i < 0 ? 0 : (i + dir + items.length) % items.length;
    items[i].focus();
    items[i].scrollIntoView({ block: 'nearest' });
  }
  function navAdjust(dir) {
    const e = document.activeElement;
    if (!e) return false;
    if (e.type === 'range') {
      const step = Number(e.step) || 1;
      e.value = Math.min(Number(e.max), Math.max(Number(e.min), Number(e.value) + dir * step));
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (e.type === 'checkbox') {
      e.checked = !e.checked;
      e.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (e.tagName === 'SELECT') {
      let i = e.selectedIndex + dir;   // (past options hidden for this mode)
      while (i >= 0 && i < e.options.length && e.options[i].hidden) i += dir;
      if (i >= 0 && i < e.options.length) e.selectedIndex = i;
      e.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  }
  function navActivate() {
    const e = document.activeElement;
    if (!e) return;
    if (e.type === 'checkbox') { e.checked = !e.checked; e.dispatchEvent(new Event('change', { bubbles: true })); return; }
    if (e.tagName === 'BUTTON' || e.tagName === 'A') e.click();
    else if (e.tagName === 'INPUT' && e.type === 'text') e.select();
  }

  // pad-driven menu: call every frame with the pad's snapshot; repeats held directions
  function padNavigator(handlers) {
    let last = null;   // null: the next snapshot is only the baseline (a held button is not a press)
    let repeatAt = 0, repeatDir = '';
    return (s) => {
      if (!s) { last = null; return; }
      const ax = s.axes[0] || 0, ay = s.axes[1] || 0;
      const now = performance.now();
      const dirs = {
        up: pressed(s, 12) || ay < -0.6, down: pressed(s, 13) || ay > 0.6,
        left: pressed(s, 14) || ax < -0.6, right: pressed(s, 15) || ax > 0.6,
      };
      const btn = { a: pressed(s, 0), b: pressed(s, 1), start: pressed(s, 9), back: pressed(s, 8), x: pressed(s, 2), y: pressed(s, 3) };
      if (!last) { last = { ...dirs, ...btn }; return; }
      for (const d of ['up', 'down', 'left', 'right']) {
        if (dirs[d] && !last[d]) { handlers.dir?.(d); repeatDir = d; repeatAt = now + 400; }
        else if (dirs[d] && repeatDir === d && now > repeatAt) { handlers.dir?.(d); repeatAt = now + 110; }
      }
      for (const b of Object.keys(btn)) if (btn[b] && !last[b]) handlers[b]?.();
      last = { ...dirs, ...btn };
    };
  }

  // the mouse moves the menu focus, so one item is highlighted, not two
  // (only real movement: a menu opening under a still cursor must not move the focus)
  document.addEventListener('mousemove', (e) => {
    if (!e.movementX && !e.movementY) return;
    const n = e.target.closest?.('.nav');
    if (n && !n.disabled && document.activeElement !== n && !(document.activeElement?.type === 'text')) n.focus({ preventScroll: true });
  });

  // chat formatting, the player's settings: the game's mask (web_set_chat_format), and a lobby line's
  // text as nodes (a > line green, a < line pink, the text between two == red, those marks left out)
  const chatFormatMask = (p) => (p.chatGreen !== false ? 1 : 0) | (p.chatPink !== false ? 2 : 0) | (p.chatRed !== false ? 4 : 0);
  function chatNodes(text, mask) {
    const out = document.createDocumentFragment();
    const lineClass = mask & 1 && text.startsWith('>') ? 'greentext' : mask & 2 && text.startsWith('<') ? 'pinktext' : '';
    const box = lineClass ? document.createElement('span') : out;
    if (lineClass) { box.className = lineClass; out.append(box); }
    const parts = mask & 4 ? text.split(/==(.+?)==/) : [text];
    parts.forEach((s, i) => {
      if (!s) return;
      if (i % 2) { const r = document.createElement('span'); r.className = 'redtext'; r.textContent = s; box.append(r); }
      else box.append(document.createTextNode(s));
    });
    return out;
  }

  return {
    chatFormatMask, chatNodes,
    CFG, params, relayUrl, relayRtt, serversUrl, lobbyBase, mapsBase, parseAddress,
    KEYCODE_TO_GLFW, keyName, KEY_ACTIONS, PAD_BUTTONS, PAD_ACTIONS, PAD_DPAD_BITS,
    defaultProfile, loadProfile, saveProfile, cleanName, configIni, lowEnd, touchDevice, renderScale,
    snapshot, mergedSnapshot, pressed, stick,
    navItems, navMove, navAdjust, navActivate, padNavigator, autoFocus, typing,
  };
})();
