// Touch controls for one player (docs/TOUCH-PLAN.md). After ShareDoom's (src/input/touch.js
// there: id's Doom Classic for iOS layout and touch rules) and Zandronum HTML5's (ShareQuake's
// fire stick, per-button show / size, separate look speeds), cut to what AoS needs.
//
// Layout: a 480x320 virtual screen; positions scale per axis, sizes by the smaller ratio.
// Schemes: 'modern' (a move stick under the left thumb, swipe look on the right) and 'dual'
// (fixed move and look sticks). A finger belongs to the control it landed on until it lifts;
// Fire works while other fingers move and look.
//
// Output each frame (frame()): action bits and move axes, mixed with the gamepad's by
// play.js into one web_pad() call. Looking goes straight to web_touch_look(); tools, colours,
// screen picks and chat have their own exports (src/web_api.c).
'use strict';

const TOUCH = (() => {
  const VW = 480, VH = 320;
  // pad action bits (web_api.c)
  const BIT = { fire: 0, aim: 1, jump: 2, crouch: 3, sprint: 4, sneak: 5, reload: 6, pick: 9, score: 11, map: 12 };
  const MOVE_DEAD = 0.18;     // of the stick's radius
  const LOOK_DEAD = 0.1;
  const FIRESTICK_DEAD = 14;  // px a landing thumb may slide before the fire stick turns
  const SWIPE_DEGREES = 300;  // a swipe across the full width at look speed 5
  const STICK_RATE = 200;     // degrees a second at full tilt of the look stick, speed 5
  const MIN_BUTTON = 44;      // CSS px: the smallest a button is drawn, whatever the screen (Apple's 44 pt)
  const MIN_HIT = 48;         // CSS px: the smallest a button's touch circle is (Android's 48 dp)
  // status() indexes (web_status)
  const S = { tool: 0, ammo: 1, reserve: 2, blocks: 3, grenades: 4, color: 5, screen: 6, alive: 7, team: 8, camera: 9,
    chat: 10, aiming: 11, loggedIn: 12, bigMap: 13, connected: 14, weapon: 15, health: 22, teams: 25, pickaxe: 27 };

  // id: [label, kind, shown by default]   kinds: hold (a bit while held), toggle (a latched bit),
  // tap (one action on press), stick
  const CONTROLS = {
    move: ['', 'stick', true],
    look: ['', 'stick', true],
    fire: ['FIRE', 'hold', true],
    aim: ['AIM', 'hold', true],
    jump: ['JUMP', 'hold', true],
    crouch: ['DUCK', 'toggle', true],
    sprint: ['RUN', 'toggle', true],   // (a latch: a held run button would leave no thumb to fire with)
    reload: ['R', 'hold', true],
    pick: ['PICK', 'hold', true],
    palette: ['COLOR', 'tap', true],
    tool0: ['SPADE', 'tap', true],
    tool1: ['BLOCK', 'tap', true],
    tool2: ['GUN', 'tap', true],
    tool3: ['NADE', 'tap', true],
    tool4: ['AXE', 'tap', true],   // (Beta 0.52's pickaxe: only in 0.52 games with it)
    menu: ['II', 'tap', true],
    map: ['MAP', 'hold', true],
    score: ['TAB', 'hold', true],
    chat: ['CHAT', 'tap', true],
  };
  const LAYOUTS = {
    modern: {
      move: [92, 232, 120], fire: [414, 214, 84], aim: [330, 262, 52], jump: [446, 120, 50], crouch: [380, 130, 42],
      sprint: [190, 280, 40], reload: [322, 196, 42], pick: [322, 196, 42], palette: [262, 270, 42],
      tool0: [200, 24, 38], tool1: [242, 24, 38], tool2: [284, 24, 38], tool3: [326, 24, 38], tool4: [368, 24, 38],
      menu: [22, 24, 38], map: [64, 24, 38], score: [106, 24, 38], chat: [148, 24, 38],
    },
    dual: {
      move: [76, 236, 120], look: [404, 236, 120], fire: [430, 122, 70], aim: [354, 150, 46], jump: [302, 262, 44],
      crouch: [302, 210, 40], sprint: [176, 282, 40], reload: [250, 262, 40], pick: [250, 262, 40], palette: [250, 212, 40],
      tool0: [200, 24, 38], tool1: [242, 24, 38], tool2: [284, 24, 38], tool3: [326, 24, 38], tool4: [368, 24, 38],
      menu: [22, 24, 38], map: [64, 24, 38], score: [106, 24, 38], chat: [148, 24, 38],
    },
  };

  // the 8x8 block colours (texture.c texture_block_color), as 0xRRGGBB
  function blockColor(x, y) {
    const base = [[15, 31, 31, 31, 0, 0, 0, 31], [15, 0, 15, 31, 31, 31, 0, 0], [15, 0, 0, 0, 0, 31, 31, 31]];
    const c = [0, 1, 2].map((i) => {
      const b = base[i][y];
      let v = b + x * (b * 2 + 2) * (b > 0 ? 1 : 0);
      if (x >= 4 && !b) v += (x - 3) * 64 - 33;
      return Math.min(v, 255);
    });
    return (c[0] << 16) | (c[1] << 8) | c[2];
  }

  class TouchControls {
    /**
     * @param {HTMLCanvasElement} canvas overlay over the game
     * @param {object} o { profile(), save(p), module, onMenu(), onChat(), status() -> Int32Array }
     */
    constructor(canvas, o) {
      this.c = canvas;
      this.g = canvas.getContext('2d');
      this.o = o;
      this.fingers = new Map();   // pointerId -> { kind, id, x, y, sx, sy, ... }
      this.crouch = false;
      this.sprint = false;
      this.palette = false;
      this.editing = null;        // { sel, done }
      this.visible = false;
      this.lastHealth = 100;
      const mode = this.mode();
      this.visible = mode === 'on' || (mode !== 'off' && AOS.touchDevice);
      for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) canvas.addEventListener(t, (e) => this[t](e));
      // a real mouse anywhere hides the controls in Auto; a touch on the game shows them
      window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && (e.movementX || e.movementY) && this.mode() === 'auto' && !this.editing) this.show(false); }, true);
      window.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' && this.mode() !== 'off') this.show(true); }, true);
      this.show(this.visible);
    }

    mode() { return this.o.mode ? this.o.mode() : (this.o.profile().touchMode || 'auto'); }
    scheme() { return this.o.profile().touchScheme === 'dual' ? 'dual' : 'modern'; }
    // (suppressed: the screensaver, which only watches; nothing brings the controls back)
    show(on) {
      if (on && this.suppressed) on = false;
      on = !!on && this.mode() !== 'off';
      if (this.visible === on && this.c.style.pointerEvents) return;
      this.visible = on;
      this.c.style.pointerEvents = on ? 'auto' : 'none';
      if (!on) { this.fingers.clear(); this.palette = false; this.g.clearRect(0, 0, this.c.width, this.c.height); }
      this.o.onVisible?.(on);
    }
    active() { return this.visible; }

    // ---- geometry ----
    spot(id) {
      const p = this.o.profile();
      const saved = p.touchLayout?.[this.scheme()]?.[id];
      return saved || LAYOUTS[this.scheme()][id];
    }
    shown(id) {
      if (id === 'look') return this.scheme() === 'dual';
      // (0.52 with no sprint: no RUN button; Module._web_state bit 1024)
      if (id === 'sprint' && this.o.module?._web_state && (this.o.module._web_state() & 1024)) { this.sprint = false; return false; }
      const b = this.o.profile().touchButtons?.[id];
      return b ? b.on !== false : CONTROLS[id][2];
    }
    // The safe area in canvas pixels: the layout keeps clear of notches, rounded corners and the
    // home bar (env(safe-area-inset-*), read from a hidden probe; 0 where there are none).
    // s: canvas pixels per CSS pixel.
    area() {
      const s = this.c.width / (this.c.clientWidth || this.c.width || 1);
      const i = this.insets || { t: 0, r: 0, b: 0, l: 0 };
      return { x: i.l * s, y: i.t * s, w: this.c.width - (i.l + i.r) * s, h: this.c.height - (i.t + i.b) * s, s };
    }
    readInsets() {
      if (!this.probe) {
        this.probe = document.createElement('div');
        this.probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;'
          + 'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
        document.body.appendChild(this.probe);
      }
      const cs = getComputedStyle(this.probe);
      // (the home bar's inset is tall in landscape; half of it is enough for thumbs)
      this.insets = { t: parseFloat(cs.paddingTop) || 0, r: parseFloat(cs.paddingRight) || 0,
        b: (parseFloat(cs.paddingBottom) || 0) / 2, l: parseFloat(cs.paddingLeft) || 0 };
    }
    // a spot's centre and radius in canvas pixels; buttons (min) are never drawn below MIN_BUTTON
    px(spot, min = false) {
      const a = this.area();
      const k = Math.min(a.w / VW, a.h / VH);
      const r = spot[2] / 2 * k;
      return { x: a.x + spot[0] * a.w / VW, y: a.y + spot[1] * a.h / VH, r: min ? Math.max(r, MIN_BUTTON / 2 * a.s) : r };
    }
    // the nearest control whose touch circle holds the point
    hit(x, y, ids) {
      const least = MIN_HIT / 2 * this.area().s;
      let best = null, bestD = Infinity;
      for (const id of ids) {
        const stick = id === 'move' || id === 'look';
        const q = this.px(this.spot(id), !stick);
        const d = Math.hypot(x - q.x, y - q.y);
        if (d <= Math.max(q.r * 1.15, least) && d - q.r < bestD) { best = id; bestD = d - q.r; }
      }
      return best;
    }
    // which controls exist right now (context: the held tool, the screen, alive)
    present(st) {
      const out = [];
      const tool = st ? st[S.tool] : 2;
      for (const id of Object.keys(CONTROLS)) {
        if (id === 'move' || id === 'look') continue;
        if (!this.editing && !this.shown(id)) continue;
        if (!this.editing) {
          if (id === 'reload' && tool !== 2) continue;
          if ((id === 'pick' || id === 'palette') && tool !== 1) continue;
          if (id === 'tool4' && !(st && st[S.pickaxe])) continue;
        }
        out.push(id);
      }
      return out;
    }

    // ---- input ----
    pos(e) {
      const r = this.c.getBoundingClientRect();
      return [(e.clientX - r.left) * this.c.width / r.width, (e.clientY - r.top) * this.c.height / r.height];
    }
    pointerdown(e) {
      if (e.pointerType === 'mouse' && !this.editing) return;
      e.preventDefault();
      this.c.setPointerCapture?.(e.pointerId);
      const [x, y] = this.pos(e);
      const st = this.st;
      if (this.fingers.size >= 5) return;
      const f = { x, y, sx: x, sy: y, lx: x, ly: y, t: performance.now() };
      this.fingers.set(e.pointerId, f);

      if (this.editing) { this.editDown(f); return; }
      if (this.palette) { this.paletteTap(x, y); f.kind = 'none'; return; }
      // the team and gun screens: tap a third (the close cross first)
      if (st && st[S.screen]) {
        const W = this.c.width;
        const a = this.area(), ir = this.insets?.r || 0;   // (the close cross: its 44 px box and a margin round it)
        if (st[S.loggedIn] && x > W - (ir + 68) * a.s && y < a.y + 68 * a.s) { this.o.module._web_action(4); f.kind = 'none'; return; }
        const third = Math.min(2, Math.floor(x / (W / 3)));
        const pick = this.picks(st)[third];
        if (pick) this.o.module._web_action(pick);
        f.kind = 'none';
        return;
      }
      const id = this.hit(x, y, this.present(st));
      if (id) {
        f.kind = 'button';
        f.id = id;
        const kind = CONTROLS[id][1];
        if (kind === 'toggle' && id === 'crouch') { this.crouch = !this.crouch; if (this.crouch) this.sprint = false; }
        if (kind === 'toggle' && id === 'sprint') { this.sprint = !this.sprint; if (this.sprint) this.crouch = false; }
        // a gun cannot fire while running (unless the host allows it): firing ends the run
        if (id === 'fire' && this.sprint && !this.o.sprintFire?.()) this.sprint = false;
        if (kind === 'tap') this.tap(id);
        if (id === 'fire' && this.o.profile().touchVibrate) navigator.vibrate?.(12);
        return;
      }
      const W = this.c.width;
      const ids = [...this.fingers.values()];
      if (this.scheme() === 'dual') {
        const look = this.px(this.spot('look'));
        if (x >= W / 2 && Math.hypot(x - look.x, y - look.y) < look.r * 1.6 && !ids.some((g) => g.kind === 'lookstick')) {
          f.kind = 'lookstick'; f.cx = look.x; f.cy = look.y; return;
        }
      }
      if (x < W / 2 && !ids.some((g) => g.kind === 'move')) {
        f.kind = 'move';
        if (this.scheme() === 'dual') { const m = this.px(this.spot('move')); f.cx = m.x; f.cy = m.y; }
        else { f.cx = x; f.cy = y; }
        return;
      }
      if (!ids.some((g) => g.kind === 'swipe')) { f.kind = 'swipe'; return; }
      f.kind = 'none';
    }
    pointermove(e) {
      const f = this.fingers.get(e.pointerId);
      if (!f) return;
      e.preventDefault();
      const [x, y] = this.pos(e);
      if (this.editing) { this.editMove(f, x, y); return; }
      const dx = x - f.lx, dy = y - f.ly;
      f.lx = x; f.ly = y; f.x = x; f.y = y;
      if (f.kind === 'swipe') this.look(dx, dy);
      if (f.kind === 'button' && f.id === 'fire' && this.o.profile().touchFireStick) {
        if (f.sliding || Math.hypot(x - f.sx, y - f.sy) > FIRESTICK_DEAD * (window.devicePixelRatio || 1)) { f.sliding = true; this.look(dx, dy); }
      }
      if (f.kind === 'move' && this.scheme() === 'modern') {
        // the floating stick follows a thumb that goes past its edge
        const R = this.px(this.spot('move')).r;
        const vx = x - f.cx, vy = y - f.cy, m = Math.hypot(vx, vy);
        if (m > R) { f.cx = x - vx / m * R; f.cy = y - vy / m * R; }
      }
    }
    pointerup(e) {
      const f = this.fingers.get(e.pointerId);
      if (!f) return;
      if (this.editing) this.editUp(f);
      if (f.kind === 'move') this.sprint = false;   // (stopping ends the run)
      this.fingers.delete(e.pointerId);
    }
    pointercancel(e) { this.pointerup(e); }

    k() { const a = this.area(); return Math.min(a.w / VW, a.h / VH); }
    look(dx, dy) {
      const p = this.o.profile();
      const per = SWIPE_DEGREES / this.c.width * Math.PI / 180;
      const yaw = dx * per * (p.touchLookH ?? 5) / 5;
      let pitch = dy * per * (p.touchLookV ?? 5) / 5;
      if (p.touchInvertY) pitch = -pitch;
      this.o.module._web_touch_look(yaw, pitch);
    }
    tap(id) {
      const m = this.o.module;
      if (id === 'menu') this.o.onMenu();
      else if (id === 'chat') this.o.onChat();
      else if (id === 'palette') this.palette = true;
      else if (id.startsWith('tool')) m._web_select_tool(Number(id.slice(4)));
    }

    // The team and gun screens' three columns, left to right: the key each sends (0: none) and its
    // label. Team screen: team 1, spectate, team 2 (with three or four teams: teams 1 2 3, as
    // web_action has no key for a fourth); gun screen: rifle, SMG, shotgun, less those the server
    // has turned off (web_weapon_shown).
    picks(st) {
      if (st[S.screen] === 1) return st[S.teams] >= 3 ? [1, 2, 3] : [1, 3, 2];
      const off = (this.o.weaponsOff?.() || 0) & 7;
      return [1, 2, 3].map((k, i) => (off === 7 || !(off & (1 << i)) ? k : 0));
    }
    pickLabels(st) {
      if (st[S.screen] === 1) return st[S.teams] >= 3 ? ['TEAM 1', 'TEAM 2', 'TEAM 3'] : ['JOIN', 'SPECTATE', 'JOIN'];
      return ['RIFLE', 'SMG', 'SHOTGUN'].map((n, i) => (this.picks(st)[i] ? n : ''));
    }

    // ---- palette ----
    paletteRect() {
      const W = this.c.width, H = this.c.height;
      const size = Math.min(W * 0.9, H * 0.86);   // (cells of about 40 CSS px on a phone held sideways)
      return { x: (W - size) / 2, y: (H - size) / 2, size, cell: size / 8 };
    }
    paletteTap(x, y) {
      const r = this.paletteRect();
      const cx = Math.floor((x - r.x) / r.cell), cy = Math.floor((y - r.y) / r.cell);
      if (cx >= 0 && cx < 8 && cy >= 0 && cy < 8) this.o.module._web_set_color(cx, cy);
      this.palette = false;
    }

    // ---- once a frame: returns { actions, mx, my } ----
    frame(st, dt) {
      this.st = st;
      let actions = 0, mx = 0, my = 0;
      if (!this.visible) return { actions, mx, my };
      this.resize();   // (after: reading the canvas's size can make the browser lay the page out)
      // under the pause menu and the chat box (no status): no controls showing through
      if (!st && !this.editing) { this.g.clearRect(0, 0, this.c.width, this.c.height); return { actions, mx, my }; }
      if (st && st[S.health] < this.lastHealth && this.o.profile().touchVibrate) navigator.vibrate?.(40);
      if (st) this.lastHealth = st[S.health];
      if (!this.editing && st && !st[S.chat]) {
        for (const f of this.fingers.values()) {
          if (f.kind === 'button') {
            const kind = CONTROLS[f.id][1];
            if (kind === 'hold' && BIT[f.id] !== undefined) actions |= 1 << BIT[f.id];
          } else if (f.kind === 'move') {
            const R = this.px(this.spot('move')).r;
            let vx = (f.x - f.cx) / R, vy = (f.y - f.cy) / R;
            const m = Math.hypot(vx, vy);
            if (m > 1) { vx /= m; vy /= m; }
            if (m >= MOVE_DEAD) { mx = vx; my = vy; }
          } else if (f.kind === 'lookstick') {
            const R = this.px(this.spot('look')).r;
            let vx = (f.x - f.cx) / R, vy = (f.y - f.cy) / R;
            const m = Math.hypot(vx, vy);
            if (m > 1) { vx /= m; vy /= m; }
            if (m > LOOK_DEAD) {
              const p = this.o.profile();
              const n = Math.min(m, 1);
              const a = (n - LOOK_DEAD) / (1 - LOOK_DEAD);   // 0..1 past the dead band
              const rate = STICK_RATE * Math.PI / 180 * dt * a * a; // squared: fine aim near the centre
              let pitch = (vy / n) * rate * (p.touchLookV ?? 5) / 5;
              if (p.touchInvertY) pitch = -pitch;
              this.o.module._web_touch_look((vx / n) * rate * (p.touchLookH ?? 5) / 5, pitch);
            }
          }
        }
        if (this.crouch) actions |= 1 << BIT.crouch;
        if (this.sprint) actions |= 1 << BIT.sprint;
      }
      this.draw(st);
      return { actions, mx, my };
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(this.c.clientWidth * dpr), h = Math.round(this.c.clientHeight * dpr);
      if (this.c.width !== w || this.c.height !== h || !this.insets) { this.c.width = w; this.c.height = h; this.readInsets(); }
    }

    // ---- drawing ----
    draw(st) {
      const g = this.g, W = this.c.width, H = this.c.height;
      g.clearRect(0, 0, W, H);
      const p = this.o.profile();
      const alpha = this.editing ? 0.85 : (p.touchOpacity ?? 0.5);
      const font = (px) => `${Math.round(px)}px Fixedsys, monospace`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineWidth = Math.max(2, 2 * this.k());

      if (st && st[S.screen] && !this.editing) {
        // The game shows the three choices with keyboard prompts ("Press 1 ..."): over those, a big
        // labelled button at the foot of each third (the whole third takes the tap), and the close
        // cross in a box of its own.
        const a = this.area(), s = a.s;
        const labels = this.pickLabels(st);
        const bh = Math.max(44 * s, 34 * this.k()), pad = 8 * s, by = a.y + a.h - bh - 6 * s;
        g.globalAlpha = 0.22;
        g.strokeStyle = '#ffe500';
        for (let i = 1; i < 3; i++) { g.beginPath(); g.moveTo(W / 3 * i, H * 0.2); g.lineTo(W / 3 * i, by - pad); g.stroke(); }
        g.globalAlpha = 1;
        g.font = font(Math.min(bh * 0.5, 22 * s));
        for (let i = 0; i < 3; i++) {
          if (!labels[i]) continue;
          const x = W / 3 * i + pad, w = W / 3 - pad * 2;
          g.fillStyle = 'rgba(0,0,0,0.72)';
          g.fillRect(x, by, w, bh);
          g.strokeStyle = '#ffe500';
          g.strokeRect(x, by, w, bh);
          this.label(labels[i], x + w / 2, by + bh / 2 + 1, '#ffe500');
        }
        if (st[S.loggedIn]) {
          const b = 44 * s, x = W - (this.insets?.r || 0) * s - b - 8 * s, y = a.y + 8 * s;
          g.fillStyle = 'rgba(0,0,0,0.72)';
          g.fillRect(x, y, b, b);
          g.strokeStyle = '#ffe500';
          g.strokeRect(x, y, b, b);
          g.font = font(26 * s);
          this.label('X', x + b / 2, y + b / 2 + 1, '#ffe500');
        }
        return;
      }

      g.globalAlpha = alpha;
      // sticks
      const move = this.px(this.spot('move'));
      const mf = [...this.fingers.values()].find((f) => f.kind === 'move');
      const mc = mf ? { x: mf.cx, y: mf.cy } : move;
      this.ring(mc.x, mc.y, move.r, '#ffffff');
      if (mf) this.knob(mf.x, mf.y, mc.x, mc.y, move.r);
      if (this.scheme() === 'dual' || this.editing) {
        if (this.scheme() === 'dual') {
          const look = this.px(this.spot('look'));
          const lf = [...this.fingers.values()].find((f) => f.kind === 'lookstick');
          this.ring(look.x, look.y, look.r, '#ffffff');
          if (lf) this.knob(lf.x, lf.y, look.x, look.y, look.r);
        }
      }
      // buttons
      for (const id of this.present(st)) {
        const q = this.px(this.spot(id), true);
        const held = [...this.fingers.values()].some((f) => f.kind === 'button' && f.id === id) || (id === 'crouch' && this.crouch) || (id === 'sprint' && this.sprint)
          || (id === 'aim' && st && st[S.aiming]) || (id === 'map' && st && st[S.bigMap]);
        const isTool = id.startsWith('tool');
        const on = isTool && st && st[S.tool] === Number(id.slice(4));
        g.fillStyle = held || on ? 'rgba(255,229,0,0.55)' : 'rgba(0,0,0,0.45)';
        g.strokeStyle = this.editing && this.editing.sel === id ? '#ff2a2a' : (held || on ? '#ffe500' : '#ffffff');
        if (this.editing && !this.shown(id)) g.globalAlpha = 0.3;
        if (isTool || ['menu', 'map', 'score', 'chat'].includes(id)) {
          g.fillRect(q.x - q.r, q.y - q.r, q.r * 2, q.r * 2);
          g.strokeRect(q.x - q.r, q.y - q.r, q.r * 2, q.r * 2);
        } else {
          g.beginPath(); g.arc(q.x, q.y, q.r, 0, Math.PI * 2); g.fill(); g.stroke();
        }
        if (id === 'palette' && st) {
          const c = st[S.color];
          g.fillStyle = `rgb(${c & 255},${(c >> 8) & 255},${(c >> 16) & 255})`;
          g.fillRect(q.x - q.r * 0.45, q.y - q.r * 0.45, q.r * 0.9, q.r * 0.9);
        }
        // the label a step more solid than its button, with the game's hard black shadow
        const label = id === 'palette' ? '' : CONTROLS[id][0];
        g.font = font(Math.min(q.r * (label.length > 3 ? 0.62 : 0.8), 18 * this.k()));
        if (!(this.editing && !this.shown(id))) g.globalAlpha = Math.min(1, alpha + 0.3);
        if (held || on) { g.fillStyle = '#000'; g.fillText(label, q.x, q.y + 1); } else this.label(label, q.x, q.y + 1, '#fff');
        g.globalAlpha = alpha;
      }
      g.globalAlpha = 1;
      if (this.palette) this.drawPalette();
      if (this.editing) this.drawEditor();
    }
    // text with a hard 1-2 px black shadow, as the game's own HUD text
    label(text, x, y, color) {
      const g = this.g, d = Math.max(1, Math.round(this.area().s));
      g.fillStyle = '#000';
      g.fillText(text, x + d, y + d);
      g.fillStyle = color;
      g.fillText(text, x, y);
    }
    ring(x, y, r, color) {
      const g = this.g;
      g.strokeStyle = color;
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.stroke();
    }
    knob(x, y, cx, cy, r) {
      const g = this.g;
      let vx = x - cx, vy = y - cy;
      const m = Math.hypot(vx, vy);
      if (m > r) { vx = vx / m * r; vy = vy / m * r; }
      g.fillStyle = 'rgba(255,255,255,0.6)';
      g.beginPath(); g.arc(cx + vx, cy + vy, r * 0.38, 0, Math.PI * 2); g.fill();
    }
    drawPalette() {
      const g = this.g, r = this.paletteRect();
      g.fillStyle = 'rgba(0,0,0,0.75)';
      g.fillRect(0, 0, this.c.width, this.c.height);
      g.strokeStyle = '#5c5c5c';
      g.lineWidth = 2;
      g.strokeRect(r.x - 2, r.y - 2, r.size + 4, r.size + 4);
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const c = blockColor(x, y);
          g.fillStyle = '#' + c.toString(16).padStart(6, '0');
          g.fillRect(r.x + x * r.cell + 2, r.y + y * r.cell + 2, r.cell - 4, r.cell - 4);
          const cur = this.st && this.st[S.color];
          const bgr = ((c & 255) << 16) | (c & 0xff00) | ((c >> 16) & 255);
          if (cur === bgr) { g.strokeStyle = '#fff'; g.lineWidth = 3; g.strokeRect(r.x + x * r.cell + 1, r.y + y * r.cell + 1, r.cell - 2, r.cell - 2); }
        }
      }
    }

    // ---- layout editor ----
    edit(done) {
      this.editing = { sel: null, done };
      this.show(true);
    }
    editButtons() {
      // the editor's own bar, in the middle: - + show/hide reset done (each at least 44 CSS px tall)
      const k = this.k(), s = this.area().s, W = this.c.width;
      const names = ['-', '+', 'HIDE', 'RESET', 'DONE'];
      const w = Math.max(62 * k, 56 * s), h = Math.max(30 * k, 44 * s), y = this.c.height / 2 - h / 2;
      return names.map((n, i) => ({ n, x: W / 2 - (names.length * w) / 2 + i * w, y, w: w - 6 * k, h }));
    }
    drawEditor() {
      const g = this.g, k = this.k();
      const bar = this.editButtons(), first = bar[0], last = bar[bar.length - 1];
      // a dark band behind the bar and its line of help, so neither reads over the controls
      g.fillStyle = 'rgba(0,0,0,0.6)';
      g.fillRect(first.x - 10 * k, first.y - 8 * k, last.x + last.w - first.x + 20 * k, first.h + 40 * k);
      g.font = `${Math.round(Math.max(14 * k, 15 * this.area().s))}px Fixedsys, monospace`;
      for (const b of bar) {
        g.fillStyle = 'rgba(0,0,0,0.8)';
        g.fillRect(b.x, b.y, b.w, b.h);
        g.strokeStyle = '#ffe500';
        g.strokeRect(b.x, b.y, b.w, b.h);
        g.fillStyle = '#ffe500';
        const label = b.n === 'HIDE' && this.editing.sel && !this.shown(this.editing.sel) ? 'SHOW' : b.n;
        g.fillText(label, b.x + b.w / 2, b.y + b.h / 2 + 1);
      }
      this.label(this.editing.sel ? `Drag to move: ${this.editing.sel}` : 'Drag to move, tap to select', this.c.width / 2, first.y + first.h + 16 * k, '#fff');
    }
    editDown(f) {
      const b = this.editButtons().find((q) => f.x >= q.x && f.x <= q.x + q.w && f.y >= q.y && f.y <= q.y + q.h);
      f.kind = 'none';
      const p = this.o.profile();
      if (b) {
        const sel = this.editing.sel;
        if (b.n === 'DONE') { const d = this.editing.done; this.editing = null; this.fingers.clear(); d?.(); return; }
        if (b.n === 'RESET') { if (p.touchLayout) delete p.touchLayout[this.scheme()]; p.touchButtons = {}; this.o.save(p); return; }
        if (!sel) return;
        if (b.n === 'HIDE') { p.touchButtons = p.touchButtons || {}; p.touchButtons[sel] = { on: !this.shown(sel) }; this.o.save(p); return; }
        const s = [...this.spot(sel)];
        s[2] = Math.max(20, Math.min(160, s[2] + (b.n === '+' ? 8 : -8)));
        this.setSpot(sel, s);
        return;
      }
      const ids = ['move', ...(this.scheme() === 'dual' ? ['look'] : []), ...this.present(this.st)];
      const id = this.hit(f.x, f.y, ids.reverse());
      this.editing.sel = id;
      if (id) { f.kind = 'drag'; f.id = id; f.start = [...this.spot(id)]; }
    }
    editMove(f, x, y) {
      if (f.kind !== 'drag') return;
      const s = [...f.start];
      const a = this.area();
      s[0] = Math.max(0, Math.min(VW, s[0] + (x - f.sx) * VW / a.w));
      s[1] = Math.max(0, Math.min(VH, s[1] + (y - f.sy) * VH / a.h));
      this.setSpot(f.id, s, false);
    }
    editUp(f) { if (f.kind === 'drag') this.o.save(this.o.profile()); }
    setSpot(id, s, save = true) {
      const p = this.o.profile();
      p.touchLayout = p.touchLayout || {};
      p.touchLayout[this.scheme()] = p.touchLayout[this.scheme()] || {};
      p.touchLayout[this.scheme()][id] = s.map((v) => Math.round(v));
      if (save) this.o.save(p);
    }
  }

  return { TouchControls, blockColor, LAYOUTS, CONTROLS };
})();
