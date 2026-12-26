// The settings editor: used in the main menu and in the game's pause menu.
// buildSettings(root, slot, { onChange(profile), padSource() -> snapshot|null, inGame })
'use strict';

function buildSettings(root, slot, opts = {}) {
  let p = AOS.loadProfile(slot);
  let capture = null;   // { kind: 'key'|'pad', id, button }
  root.innerHTML = '';
  root.classList.add('settings');

  const tabs = el('div', 'tabs');
  const pages = {};
  for (const [id, label] of [['general', 'General'], ['keyboard', 'Keyboard'], ['gamepad', 'Gamepad'], ['touch', 'Touch']]) {
    const b = el('button', 'tab nav', label);
    b.onclick = () => show(id);
    b.dataset.tab = id;
    tabs.append(b);
    pages[id] = el('div', 'page');
  }
  root.append(tabs, ...Object.values(pages));

  function show(id) {
    for (const [k, v] of Object.entries(pages)) v.hidden = k !== id;
    for (const b of tabs.children) b.classList.toggle('on', b.dataset.tab === id);
  }

  function save() {
    AOS.saveProfile(slot, p);
    opts.onChange?.(p);
  }

  // ---- general ----
  const g = pages.general;
  const nameIn = el('input', 'nav');
  nameIn.type = 'text';
  nameIn.maxLength = 15;
  nameIn.value = p.name;
  nameIn.spellcheck = false;
  nameIn.oninput = () => { p.name = AOS.cleanName(nameIn.value); save(); };
  g.append(row('Player name', nameIn, opts.inGame ? 'Applies on next join' : ''));
  const colorIn = document.createElement('input');
  colorIn.type = 'color';
  colorIn.className = 'nav';
  colorIn.value = /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : '#ff8c00';
  colorIn.oninput = () => { p.color = colorIn.value; save(); opts.onColor?.(p.color); };
  g.append(row('Colour', colorIn, 'In free-for-all games'));
  g.append(range('Mouse sensitivity', 'sensitivity', 0.5, 20, 0.25, (v) => v.toFixed(2)));
  g.append(check('Invert mouse', 'invertY'));
  g.append(range('Field of view', 'fov', 50, 110, 1, (v) => `${v}°`));
  g.append(range('Volume', 'volume', 0, 10, 1, (v) => `${v * 10}%`));
  g.append(check('Hold to aim', 'holdAim'));
  g.append(check('Show FPS and ping', 'showFps'));
  g.append(check('Chat background', 'chatShadow'));
  g.append(check('Voxlap-style models', 'voxlapModels'));
  g.append(check('Show arms', 'playerArms'));
  g.append(el('h3', '', 'Performance'));
  g.append(select('Resolution', 'resolution', [['auto', AOS.lowEnd ? 'Auto (low)' : 'Auto'], ['1', '100%'], ['0.75', '75%'], ['0.5', '50%']]));
  g.append(select('View distance', 'viewDistance', [[128, '128 (normal)'], [96, '96'], [64, '64 (fast)']], 'Also brings the fog closer'));
  g.append(check('Half frame rate', 'halfRate', 'Saves battery'));

  // ---- keyboard ----
  const k = pages.keyboard;
  let cat = '';
  for (const [id, label, , category] of AOS.KEY_ACTIONS) {
    if (category !== cat) { k.append(el('h3', '', category)); cat = category; }
    const b = el('button', 'bind nav');
    const paint = () => { b.textContent = capture?.id === id && capture.kind === 'key' ? 'Press a key...' : AOS.keyName(p.keys[id]); };
    b.onclick = () => { capture = { kind: 'key', id, paint }; paint(); };
    b.dataset.bind = id;
    paint();
    k.append(row(label, b));
  }
  const kr = el('button', 'nav', 'Reset keyboard');
  kr.onclick = () => { p.keys = AOS.defaultProfile(slot).keys; save(); rebuild('keyboard'); };
  k.append(kr);

  // ---- gamepad ----
  const pd = pages.gamepad;
  pd.append(range('Look speed', 'padLook', 60, 400, 10, (v) => `${v}°/s`));
  pd.append(check('Invert look', 'padInvertY'));
  pd.append(range('Stick dead zone', 'padDeadzone', 0.05, 0.4, 0.01, (v) => `${Math.round(v * 100)}%`));
  pd.append(check('Sprint toggles', 'padSprintToggle', 'Click the left stick to sprint'));
  pd.append(el('p', 'hint', 'D-pad: block color when building, otherwise map / gun / team / last tool.'));
  for (const [id, label] of AOS.PAD_ACTIONS) {
    const b = el('button', 'bind nav');
    const paint = () => {
      b.textContent = capture?.id === id && capture.kind === 'pad' ? 'Press a button...' : (p.pad[id] >= 0 ? AOS.PAD_BUTTONS[p.pad[id]] || `#${p.pad[id]}` : '—');
    };
    b.onclick = () => { capture = { kind: 'pad', id, paint, armed: false }; paint(); };
    paint();
    pd.append(row(label, b));
  }
  const pr = el('button', 'nav', 'Reset gamepad');
  pr.onclick = () => { const d = AOS.defaultProfile(slot); p.pad = d.pad; p.padLook = d.padLook; p.padInvertY = d.padInvertY; p.padDeadzone = d.padDeadzone; save(); rebuild('gamepad'); };
  pd.append(pr);

  // ---- touch ----
  const tc = pages.touch;
  tc.append(select('Touch controls', 'touchMode', [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], 'Auto: shown on touch'));
  tc.append(select('Layout', 'touchScheme', [['modern', 'Modern'], ['dual', 'Dual stick']]));
  tc.append(range('Opacity', 'touchOpacity', 0.15, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
  tc.append(range('Look speed across', 'touchLookH', 1, 10, 0.5, (v) => v.toFixed(1)));
  tc.append(range('Look speed up/down', 'touchLookV', 1, 10, 0.5, (v) => v.toFixed(1)));
  tc.append(check('Invert look', 'touchInvertY'));
  tc.append(check('Fire stick', 'touchFireStick', 'Drag Fire to aim'));
  tc.append(check('Vibrate', 'touchVibrate', 'Android only'));
  if (opts.onEditTouch) {
    const eb = el('button', 'nav', 'Edit layout');
    eb.onclick = () => opts.onEditTouch();
    tc.append(eb);
  } else {
    tc.append(el('p', 'hint', 'Edit the layout in game: Pause > Settings.'));
  }
  const tr = el('button', 'nav', 'Reset layout');
  tr.onclick = () => { p.touchLayout = {}; p.touchButtons = {}; save(); tr.textContent = 'Layout reset'; };
  tc.append(tr);

  function rebuild(tab) {
    window.removeEventListener('keydown', onKey, true);
    const api = buildSettings(root, slot, opts);
    api.show(tab);
    Object.assign(self, api);
  }

  // key capture: next key press
  function onKey(ev) {
    if (!capture || capture.kind !== 'key') return;
    ev.preventDefault();
    ev.stopPropagation();
    const c = capture;
    capture = null;
    if (ev.keyCode !== 27) {
      const code = AOS.KEYCODE_TO_GLFW[ev.keyCode];
      if (code) {
        for (const [id] of AOS.KEY_ACTIONS) if (p.keys[id] === code && id !== c.id) p.keys[id] = 0;
        p.keys[c.id] = code;
        save();
        for (const b of k.querySelectorAll('.bind')) b.textContent = AOS.keyName(p.keys[b.dataset.bind]);
      }
    }
    c.paint();
  }
  window.addEventListener('keydown', onKey, true);

  // pad capture: wait for all buttons up, then the next button down (Start/Back excluded)
  function padTick(s) {
    if (!capture || capture.kind !== 'pad' || !s) return false;
    const down = s.buttons.findIndex((v, i) => v > 0.5 && i !== 9 && i !== 8 && i < 12);
    if (!capture.armed) { if (down < 0) capture.armed = true; return true; }
    if (down < 0) return true;
    const c = capture;
    capture = null;
    for (const [id] of AOS.PAD_ACTIONS) if (p.pad[id] === down && id !== c.id) p.pad[id] = -1;
    p.pad[c.id] = down;
    save();
    rebuild('gamepad');
    return true;
  }

  const self = {
    show,
    capturing: () => !!capture,
    padTick,
    profile: () => p,
    destroy: () => window.removeEventListener('keydown', onKey, true),
  };
  show('general');
  return self;

  // ---- helpers ----
  function row(label, control, hint) {
    const r = el('label', 'row');
    r.append(el('span', 'label', label), control);
    if (hint) r.append(el('span', 'hint', hint));
    return r;
  }
  function range(label, key, min, max, step, fmt) {
    const i = el('input', 'nav');
    Object.assign(i, { type: 'range', min, max, step, value: p[key] });
    const out = el('span', 'value', fmt(Number(p[key])));
    i.oninput = () => { p[key] = Number(i.value); out.textContent = fmt(p[key]); };
    i.onchange = () => save();
    const wrap = el('span', 'rangewrap');
    wrap.append(i, out);
    return row(label, wrap);
  }
  function select(label, key, options, hint) {
    const s = el('select', 'nav');
    for (const [v, t] of options) {
      const o = el('option', '', t);
      o.value = String(v);
      s.append(o);
    }
    s.value = String(p[key]);
    s.onchange = () => { p[key] = typeof options[0][0] === 'number' ? Number(s.value) : s.value; save(); };
    return row(label, s, hint);
  }
  function check(label, key, hint) {
    const i = el('input', 'nav');
    i.type = 'checkbox';
    i.checked = !!p[key];
    i.onchange = () => { p[key] = i.checked; save(); };
    return row(label, i, hint);
  }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
