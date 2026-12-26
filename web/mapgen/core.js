// Shared tools for the random map makers (web/mapgen/*.js): random numbers, noise, a voxel grid of
// materials, the .vxl encoder, spawn areas, routes for bots, and the map's SpadesX settings.
// The map is 512 x 512 x 64; z grows downwards and z = 63 is the water layer, solid in every column.
// Loaded with importScripts by host-worker.js (and in a vm by tests/mapgen.test.mjs).
'use strict';

self.MAPGEN = self.MAPGEN || {};
(() => {
  const M = self.MAPGEN;
  const W = 512, D = 64, WATER = 63, C = 256, N = W * W;
  Object.assign(M, { W, D, WATER, C });
  M.types = M.types || {};   // id -> { build(ctx) }, added by the type files

  // ---- random numbers: mulberry32, with named forks so each stage has its own stream ----
  const mix32 = (h) => {
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  };
  const strHash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
  function rng(seed) {
    let s = seed >>> 0;
    const r = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    r.seed = seed >>> 0;
    r.int = (n) => Math.floor(r() * n);
    r.range = (a, b) => a + r() * (b - a);
    r.irange = (a, b) => a + Math.floor(r() * (b - a + 1));
    r.pick = (a) => a[Math.floor(r() * a.length)];
    r.chance = (p) => r() < p;
    // the same stream for the same seed and name, however much this one has been used
    r.fork = (name) => rng(mix32(r.seed ^ strHash(String(name))));
    return r;
  }
  M.rng = rng;
  M.mix32 = mix32;
  M.strHash = strHash;

  // ---- noise: gradient (Perlin-like) and value noise on a shuffled 256 table, octaves, warp ----
  const GX = new Float32Array([1, -1, 0, 0, 0.7071, -0.7071, 0.7071, -0.7071]);
  const GY = new Float32Array([0, 0, 1, -1, 0.7071, 0.7071, -0.7071, -0.7071]);
  function Noise(seed) {
    const r = rng(seed), p = new Uint8Array(512), val = new Float32Array(256);
    for (let i = 0; i < 256; i++) { p[i] = i; val[i] = r(); }
    for (let i = 255; i > 0; i--) { const j = r.int(i + 1), t = p[i]; p[i] = p[j]; p[j] = t; }
    for (let i = 0; i < 256; i++) p[i + 256] = p[i];
    // about -1..1
    function grad(x, y) {
      let xi = Math.floor(x), yi = Math.floor(y);
      const xf = x - xi, yf = y - yi;
      xi &= 255; yi &= 255;
      const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10), v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
      const a = p[xi] + yi, b = p[xi + 1] + yi;
      const g00 = p[a] & 7, g01 = p[a + 1] & 7, g10 = p[b] & 7, g11 = p[b + 1] & 7;
      const n00 = GX[g00] * xf + GY[g00] * yf, n10 = GX[g10] * (xf - 1) + GY[g10] * yf;
      const n01 = GX[g01] * xf + GY[g01] * (yf - 1), n11 = GX[g11] * (xf - 1) + GY[g11] * (yf - 1);
      const x0 = n00 + u * (n10 - n00), x1 = n01 + u * (n11 - n01);
      return (x0 + v * (x1 - x0)) * 1.42;
    }
    // 0..1
    function value(x, y) {
      let xi = Math.floor(x), yi = Math.floor(y);
      const xf = x - xi, yf = y - yi;
      xi &= 255; yi &= 255;
      const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
      const a = p[xi] + yi, b = p[xi + 1] + yi;
      const x0 = val[p[a]] + u * (val[p[b]] - val[p[a]]), x1 = val[p[a + 1]] + u * (val[p[b + 1]] - val[p[a + 1]]);
      return x0 + v * (x1 - x0);
    }
    // octaves of gradient noise, about -1..1 (each octave shifted so they do not line up at 0, 0)
    function fbm(x, y, oct = 4, lac = 2, gain = 0.5) {
      let s = 0, a = 1, t = 0;
      for (let o = 0; o < oct; o++) {
        s += grad(x + o * 31.7, y - o * 17.3) * a;
        t += a; a *= gain; x *= lac; y *= lac;
      }
      return s / t;
    }
    // sharp crests, 0..1
    function ridged(x, y, oct = 4) {
      let s = 0, a = 1, t = 0;
      for (let o = 0; o < oct; o++) {
        const n = 1 - Math.abs(grad(x + o * 13.1, y + o * 7.9));
        s += n * n * a;
        t += a; a *= 0.5; x *= 2.03; y *= 2.03;
      }
      return s / t;
    }
    // domain warp: moves (x, y) by noise; the result is in .wx, .wy (no allocation per call)
    const n = { grad, value, fbm, ridged, wx: 0, wy: 0 };
    n.warp = (x, y, amount, scale, oct = 3) => {
      n.wx = x + fbm(x / scale + 5.2, y / scale + 1.3, oct) * amount;
      n.wy = y + fbm(x / scale - 3.7, y / scale + 9.1, oct) * amount;
    };
    return n;
  }
  M.Noise = Noise;
  M.smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  M.clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ---- materials: colour, jitter, a pattern, and a kind for the checks ----
  // kinds: ground (spawns may stand on it), liquid, leaf, trunk, struct (buildings and the like)
  const PATS = { plain: 0, mottle: 1, speck: 2, strata: 3, brick: 4, planks: 5, glow: 6 };
  class Palette {
    constructor() { this.list = [null]; this.ids = {}; }
    add(name, rgb, o = {}) {
      if (this.ids[name]) return this.ids[name];
      const id = this.list.length;
      if (id > 255) throw new Error('too many materials');
      const kind = o.kind || 'ground';
      this.list.push({
        name, rgb, kind, jit: o.jit ?? 10, pat: PATS[o.pat || 'plain'], rgb2: o.rgb2 || rgb, p: o.p ?? 0.05,
        scale: o.scale || 8, bands: o.bands || null, shade: o.shade ?? (kind === 'ground'),
      });
      this.ids[name] = id;
      return id;
    }
    kind(id) { return id ? this.list[id].kind : 'air'; }
  }
  M.Palette = Palette;

  // ---- the voxel grid: material ids by column (z fastest), a top height map, a reserved mask ----
  class Grid {
    constructor() {
      this.vox = new Uint8Array(N * D);
      this.top = new Uint8Array(N).fill(WATER);   // z of each column's first solid voxel
      this.res = new Uint8Array(N);               // 1: kept clear (spawn areas, streets, ...)
      this.liquid = 1;                            // what z = 63 is made of where nothing else is
    }
    get(x, y, z) { return x < 0 || y < 0 || x >= W || y >= W || z < 0 || z >= D ? 0 : this.vox[(((y << 9) | x) << 6) | z]; }
    set(x, y, z, m) { if (x >= 0 && y >= 0 && x < W && y < W && z >= 0 && z < D) this.vox[(((y << 9) | x) << 6) | z] = m; }
    // set only where there is air (trees, rubble)
    put(x, y, z, m) {
      if (x < 0 || y < 0 || x >= W || y >= W || z < 0 || z >= D) return;
      const i = (((y << 9) | x) << 6) | z;
      if (!this.vox[i]) this.vox[i] = m;
    }
    fill(x, y, z0, z1, m) {   // one column, z0..z1 inclusive
      if (x < 0 || y < 0 || x >= W || y >= W) return;
      if (z0 > z1) { const t = z0; z0 = z1; z1 = t; }
      z0 = Math.max(0, z0); z1 = Math.min(D - 1, z1);
      if (z0 > z1) return;
      const b = ((y << 9) | x) << 6;
      this.vox.fill(m, b + z0, b + z1 + 1);
    }
    box(x0, y0, z0, x1, y1, z1, m) {   // inclusive corners, any order
      if (x0 > x1) { const t = x0; x0 = x1; x1 = t; }
      if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W - 1, x1); y1 = Math.min(W - 1, y1);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.fill(x, y, z0, z1, m);
    }
    // the four walls of a box (no floor or roof)
    walls(x0, y0, z0, x1, y1, z1, m) {
      this.box(x0, y0, z0, x1, y0, z1, m); this.box(x0, y1, z0, x1, y1, z1, m);
      this.box(x0, y0, z0, x0, y1, z1, m); this.box(x1, y0, z0, x1, y1, z1, m);
    }
    topOf(x, y) {
      const b = ((y << 9) | x) << 6, v = this.vox;
      let z = 0;
      while (z < WATER && !v[b + z]) z++;
      return z;
    }
    updateTop(x0 = 0, y0 = 0, x1 = W - 1, y1 = W - 1) {
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W - 1, x1); y1 = Math.min(W - 1, y1);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.top[(y << 9) | x] = this.topOf(x, y);
    }
    reserve(x0, y0, x1, y1, v = 1) {
      x0 = Math.max(0, x0 | 0); y0 = Math.max(0, y0 | 0); x1 = Math.min(W - 1, x1 | 0); y1 = Math.min(W - 1, y1 | 0);
      for (let y = y0; y <= y1; y++) this.res.fill(v, (y << 9) | x0, ((y << 9) | x1) + 1);
    }
    // is any column within r of (x, y) reserved?
    near(x, y, r) {
      for (let v = Math.max(0, y - r); v <= Math.min(W - 1, y + r); v++) {
        for (let u = Math.max(0, x - r); u <= Math.min(W - 1, x + r); u++) if (this.res[(v << 9) | u]) return true;
      }
      return false;
    }
    // the steepest step from a column to its four neighbours (from the top map)
    slope(x, y) {
      const t = this.top, h = t[(y << 9) | x];
      let m = 0;
      if (x > 0) m = Math.max(m, Math.abs(t[(y << 9) | (x - 1)] - h));
      if (x < W - 1) m = Math.max(m, Math.abs(t[(y << 9) | (x + 1)] - h));
      if (y > 0) m = Math.max(m, Math.abs(t[((y - 1) << 9) | x] - h));
      if (y < W - 1) m = Math.max(m, Math.abs(t[((y + 1) << 9) | x] - h));
      return m;
    }
  }
  M.Grid = Grid;

  // ---- colours: a function (x, y, z, id) -> 0xRRGGBB for the encoder ----
  const vhash = (x, y, z, seed) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ seed;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  M.vhash = vhash;
  M.colorFn = (grid, pal, seed) => {
    const L = pal.list, top = grid.top, nz = Noise(seed ^ 0x5eed);
    const c8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
    return (x, y, z, id) => {
      const m = L[id];
      if (!m) return 0x808080;
      const h = vhash(x, y, z, seed), j = (h - 0.5) * m.jit;
      let r = m.rgb[0], g = m.rgb[1], b = m.rgb[2], t = 0;
      switch (m.pat) {
        case 1: t = nz.value((x + z * 0.7) / m.scale, (y - z * 0.5) / m.scale); break;   // mottle
        case 2: t = h * 7.31 % 1 < m.p ? 1 : 0; break;                                     // speck
        case 3: {                                                                          // strata
          const bands = m.bands, k = Math.floor((z + nz.grad(x / 60, y / 60) * 2.5) / m.scale);
          const c = bands[((k % bands.length) + bands.length) % bands.length];
          r = c[0]; g = c[1]; b = c[2];
          break;
        }
        case 4: t = z % 3 === 2 || ((x + y + (((z / 3) | 0) & 1) * 2) & 3) === 0 ? 1 : 0; break;   // brick
        case 5: { const k = vhash((x + y) >> 2, z, 7, seed); r *= 0.86 + k * 0.28; g *= 0.86 + k * 0.28; b *= 0.86 + k * 0.28; break; }   // planks
        case 6: t = nz.value(x / m.scale + z, y / m.scale) ** 2; break;                   // glow
        default: break;
      }
      if (t) { r += (m.rgb2[0] - r) * t; g += (m.rgb2[1] - g) * t; b += (m.rgb2[2] - b) * t; }
      if (m.shade) {   // exposed cliffs darken a little with depth
        const d = z - top[(y << 9) | x];
        if (d > 0) { const f = 1 - Math.min(d, 12) * 0.022; r *= f; g *= f; b *= f; }
      }
      return (c8(r + j) << 16) | (c8(g + j) << 8) | c8(b + j);
    };
  };

  // ---- .vxl encoder: columns in order (x fastest), spans of surface colours ----
  // Out-of-map neighbours count as solid and z < 0 as air (as the first generator did, so the
  // classic map stays byte for byte the same). Writes 32-bit words (little-endian, as every
  // browser is): a span header is N | S << 8 | E << 16 | A << 24, a colour B | G << 8 | R << 16 | 127 << 24.
  M.encode = (grid, color) => {
    const vox = grid.vox;
    for (let c = 0; c < N; c++) if (!vox[(c << 6) | WATER]) vox[(c << 6) | WATER] = grid.liquid || 1;
    let out = new Uint32Array(3 << 19), n = 0;   // 6 MB; most maps need 2-5
    const room = (k) => {
      if (n + k <= out.length) return;
      const o = new Uint32Array(out.length * 2);
      o.set(out);
      out = o;
    };
    let b = 0, bw = 0, be = 0, bn = 0, bs = 0;
    // a solid voxel that touches air
    const surface = (z) => (z === 0 || !vox[b + z - 1]) || (z < WATER && !vox[b + z + 1])
      || (bw >= 0 && !vox[bw + z]) || (be >= 0 && !vox[be + z]) || (bn >= 0 && !vox[bn + z]) || (bs >= 0 && !vox[bs + z]);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        b = ((y << 9) | x) << 6;
        bw = x > 0 ? b - D : -1; be = x < W - 1 ? b + D : -1;
        bn = y > 0 ? b - W * D : -1; bs = y < W - 1 ? b + W * D : -1;
        let z = 0, air = 0;
        for (;;) {
          let S = z;
          while (!vox[b + S]) S++;
          let E = S;
          while (E + 1 < D && vox[b + E + 1] && surface(E + 1)) E++;
          let k = E + 1;
          while (k < D && vox[b + k]) k++;
          if (k >= D) {   // the last span: solid to the bottom
            room(1 + E - S + 1);
            out[n++] = (S << 8) | (E << 16) | (air << 24);
            for (let q = S; q <= E; q++) out[n++] = 0x7f000000 | color(x, y, q, vox[b + q]);
            break;
          }
          let bot = k - 1;
          while (bot > E && surface(bot)) bot--;
          const len = 1 + (E - S + 1) + (k - 1 - bot);
          room(len);
          out[n++] = len | (S << 8) | (E << 16) | (air << 24);
          for (let q = S; q <= E; q++) out[n++] = 0x7f000000 | color(x, y, q, vox[b + q]);
          for (let q = bot + 1; q < k; q++) out[n++] = 0x7f000000 | color(x, y, q, vox[b + q]);
          air = k;
          z = k;
        }
      }
    }
    return new Uint8Array(out.buffer, 0, n * 4).slice();
  };

  // ---- anchoring: blocks not joined to z >= 62 would fall in the game; remove them ----
  // Works on solid runs per column (much faster than voxel by voxel). Returns voxels removed.
  M.anchor = (grid) => {
    const vox = grid.vox, start = new Int32Array(N + 1);
    let cnt = 0;
    for (let c = 0; c < N; c++) {
      const b = c << 6;
      let prev = 0;
      for (let z = 0; z < D; z++) { const s = vox[b + z] ? 1 : 0; if (s && !prev) cnt++; prev = s; }
      start[c + 1] = cnt;
    }
    const z0 = new Uint8Array(cnt), z1 = new Uint8Array(cnt), seen = new Uint8Array(cnt), col = new Int32Array(cnt);
    const queue = new Int32Array(cnt);
    let qn = 0, s = 0;
    for (let c = 0; c < N; c++) {
      const b = c << 6;
      let z = 0;
      while (z < D) {
        while (z < D && !vox[b + z]) z++;
        if (z >= D) break;
        const a = z;
        while (z < D && vox[b + z]) z++;
        z0[s] = a; z1[s] = z - 1; col[s] = c;
        if (z - 1 >= 62) { seen[s] = 1; queue[qn++] = s; }
        s++;
      }
    }
    for (let q = 0; q < qn; q++) {
      const t = queue[q], c = col[t], x = c & 511, y = c >> 9, lo = z0[t], hi = z1[t];
      for (let d = 0; d < 4; d++) {
        const nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0), ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
        if (nx < 0 || ny < 0 || nx >= W || ny >= W) continue;
        const nc = (ny << 9) | nx;
        for (let u = start[nc]; u < start[nc + 1]; u++) {
          if (!seen[u] && z0[u] <= hi && z1[u] >= lo) { seen[u] = 1; queue[qn++] = u; }
        }
      }
    }
    let removed = 0;
    for (let u = 0; u < cnt; u++) {
      if (seen[u]) continue;
      const b = col[u] << 6;
      vox.fill(0, b + z0[u], b + z1[u] + 1);
      removed += z1[u] - z0[u] + 1;
    }
    return removed;
  };

  // ---- spawn areas ----
  M.SIZES = { small: 120, medium: 165, large: 215, huge: 256 };      // half the playable extent
  M.BOX = { small: [48, 96], medium: [56, 104], large: [60, 112], huge: [64, 120] };
  // west, east, north, south boxes [x0, y0, x1, y1] (inclusive), `inset` in from the extent's edge
  M.spawnRects = (R, box, inset) => {
    const [bw, bh] = box, h = bh >> 1;
    const w0 = C - R + inset, e1 = C + R - 1 - inset, n0 = C - R + inset, s1 = C + R - 1 - inset;
    return [
      [w0, C - h, w0 + bw - 1, C + h - 1],
      [e1 - bw + 1, C - h, e1, C + h - 1],
      [C - h, n0, C + h - 1, n0 + bw - 1],
      [C - h, s1 - bw + 1, C + h - 1, s1],
    ];
  };
  M.rectCentre = (r) => [(r[0] + r[2]) >> 1, (r[1] + r[3]) >> 1];
  // flat dry ground at top z inside a rect, nothing overhead, kept clear of later building
  M.clearZone = (grid, rect, z, top, sub, keep = 4) => {
    for (let y = rect[1]; y <= rect[3]; y++) {
      for (let x = rect[0]; x <= rect[2]; x++) {
        const b = ((y << 9) | x) << 6, v = grid.vox;
        v.fill(0, b, b + z);
        v[b + z] = top;
        for (let q = z + 1; q < WATER; q++) if (!v[b + q] || q <= z + 3) v[b + q] = sub;
        if (!v[b + WATER]) v[b + WATER] = sub;
        grid.top[(y << 9) | x] = z;
      }
    }
    grid.reserve(rect[0] - keep, rect[1] - keep, rect[2] + keep, rect[3] + keep);
  };

  // ---- routes for bots: they walk on each column's top block, climb at most 1 and drop at most 4 ----
  // A* over the top map. hard: only legal steps (lava never); otherwise every step is allowed but
  // illegal ones cost a lot, so the path shows where the ground needs mending.
  class Heap {
    constructor(n) { this.k = new Float32Array(n); this.v = new Int32Array(n); this.n = 0; }
    push(key, val) {
      if (this.n === this.k.length) {   // grow (stale entries are skipped when popped)
        const k2 = new Float32Array(this.n * 2), v2 = new Int32Array(this.n * 2);
        k2.set(this.k); v2.set(this.v); this.k = k2; this.v = v2;
      }
      let i = this.n++;
      const k = this.k, v = this.v;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (k[p] <= key) break;
        k[i] = k[p]; v[i] = v[p]; i = p;
      }
      k[i] = key; v[i] = val;
    }
    pop() {
      const k = this.k, v = this.v, top = v[0], key = k[--this.n], val = v[this.n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= this.n) break;
        if (c + 1 < this.n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = key; v[i] = val;
      return top;
    }
  }
  // goal: [x0, y0, x1, y1] rect; returns column indices from start to goal, or null
  M.route = (grid, pal, sx, sy, goal, { hard = false, lava = false } = {}) => {
    const top = grid.top, vox = grid.vox, L = pal.list;
    const g = new Float32Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), done = new Uint8Array(N);
    const heap = new Heap(1 << 16);
    const [gx0, gy0, gx1, gy1] = goal;
    const hcost = (x, y) => Math.max(0, gx0 - x, x - gx1) + Math.max(0, gy0 - y, y - gy1);
    const liquidAt = (c) => { const m = L[vox[(c << 6) | top[c]]]; return m && m.kind === 'liquid'; };
    const s0 = (sy << 9) | sx;
    g[s0] = 0;
    heap.push(hcost(sx, sy), s0);
    let found = -1;
    while (heap.n) {
      const c = heap.pop();
      if (done[c]) continue;
      done[c] = 1;
      const x = c & 511, y = c >> 9;
      if (x >= gx0 && x <= gx1 && y >= gy0 && y <= gy1) { found = c; break; }
      const zc = top[c];
      for (let d = 0; d < 4; d++) {
        const nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0), ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
        if (nx < 0 || ny < 0 || nx >= W || ny >= W) continue;
        const nc = (ny << 9) | nx;
        if (done[nc]) continue;
        const zn = top[nc], dz = zn - zc;   // > 0: a drop; < 0: a climb
        let cost = 1;
        const wet = liquidAt(nc);
        if (hard) {
          if (dz < -1 || dz > 4 || (wet && lava)) continue;
          if (wet) cost += 3;
        } else {
          if (dz < -1) cost += 30 * (-dz - 1);
          if (dz > 4) cost += 30 * (dz - 4);
          if (wet) cost += lava ? 80 : 3;
        }
        const ng = g[c] + cost;
        if (ng < g[nc]) { g[nc] = ng; from[nc] = c; heap.push(ng + hcost(nx, ny), nc); }
      }
    }
    if (found < 0) return null;
    const path = [];
    for (let c = found; c >= 0; c = from[c]) path.push(c);
    return path.reverse();
  };
  // mend the ground along a path so every step is legal: cut notches up walls, fill below drops and
  // over lava (fill: material for filled voxels, or the column's own top material)
  M.mendPath = (grid, pal, path, { lava = false, fill = 0 } = {}) => {
    const top = grid.top, vox = grid.vox, L = pal.list;
    let changed = 0, prev = top[path[0]];
    for (let i = 1; i < path.length; i++) {
      const c = path[i], b = c << 6;
      let z = top[c];
      const m = L[vox[b + z]];
      let t = z;
      if (m && m.kind === 'liquid' && lava) t = Math.min(t, WATER - 1);
      t = Math.max(prev - 1, Math.min(prev + 4, t));
      if (t < z) {   // raise: fill on top of the column
        vox.fill(m && m.kind === 'ground' ? vox[b + z] : fill || vox[b + z], b + t, b + z);
        changed++;
      } else if (t > z) {   // lower: cut down
        vox.fill(0, b + z, b + t);
        for (let q = t; q < WATER && !vox[b + q]; q++) vox[b + q] = fill || 1;   // down to solid ground: no loose blocks
        changed++;
      }
      top[c] = t;
      prev = t;
    }
    return changed;
  };
  // make sure bots can walk between the team areas and to the centre; returns mended steps
  M.ensureRoutes = (ctx) => {
    const { grid, pal, spawns, teams } = ctx;
    const lava = !!ctx.lava, fill = ctx.routeFill || 0;
    const centre = [C - 4, C - 4, C + 4, C + 4];
    const legs = [[0, spawns[1]], [0, centre], [1, centre]];
    if (teams > 2) legs.push([2, centre]);
    if (teams > 3) legs.push([3, centre]);
    let mended = 0;
    for (const [a, goal] of legs) {
      const [sx, sy] = M.rectCentre(spawns[a]);
      if (M.route(grid, pal, sx, sy, goal, { hard: true, lava })) continue;
      const p = M.route(grid, pal, sx, sy, goal, { lava });
      if (p) mended += M.mendPath(grid, pal, p, { lava, fill });
    }
    return mended;
  };

  // ---- the map's SpadesX settings ----
  M.toml = ({ seed, name, fog, spawns, lava }) => {
    const box = (r) => `{ start = [${r[0]}, ${r[1]}, 1], end = [${r[2]}, ${r[3]}, 1] }`;
    return [
      '[map]', 'author = "random"', `description = "Random ${name} map ${seed}"`, '',
      `fog_color = [${fog.map((v) => Math.max(0, Math.min(255, v | 0))).join(', ')}]`,
      ...(lava ? ['water_damage_enabled = true', 'water_damage_per_second = 10'] : []), '',
      '[spawnpoints]',
      `team1 = ${box(spawns[0])}`,
      `team2 = ${box(spawns[1])}`, '',
    ].join('\n');
  };

  // ---- checks on a finished grid (logged; the tests check much more) ----
  M.validate = (ctx) => {
    const { grid, pal, spawns, teams } = ctx, problems = [];
    for (let t = 0; t < Math.max(2, teams); t++) {
      const r = spawns[t];
      let wet = 0, odd = 0, cells = 0;
      for (let y = r[1]; y <= r[3]; y++) {
        for (let x = r[0]; x <= r[2]; x++) {
          const c = (y << 9) | x, z = grid.top[c], k = pal.kind(grid.vox[(c << 6) | z]);
          cells++;
          if (z > 61 || k === 'liquid') wet++;
          else if (k !== 'ground') odd++;
        }
      }
      if (wet) problems.push(`team ${t + 1} area: ${wet} of ${cells} wet`);
      if (odd) problems.push(`team ${t + 1} area: ${odd} of ${cells} not on ground`);
    }
    return problems;
  };

  // ---- the entry point ----
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  M.THEMES = ['normal', 'tropical', 'hell', 'snow'];
  // generate({seed, size, type, theme, teams, log}) or the old generate(seed, size) ->
  // { vxl, toml, seed, name, spawns: [[x0, y0, x1, y1] x 4], env: {snow, lava}, ms }
  M.generate = (opts, size) => {
    if (!opts || typeof opts !== 'object') opts = { seed: opts, size };
    const t0 = now();
    const seed = opts.seed == null ? (Math.random() * 2 ** 32) >>> 0 : opts.seed;
    const sz = M.SIZES[opts.size] ? opts.size : 'huge';
    const type = M.types[opts.type] ? opts.type : 'classic';
    const meta = self.MAPMETA && self.MAPMETA.byId[type];
    const themed = meta ? meta.themed : true;
    const theme = themed && M.THEMES.includes(opts.theme) ? opts.theme : 'normal';
    const teams = Math.max(2, Math.min(4, opts.teams | 0 || 2));
    const log = typeof opts.log === 'function' ? opts.log : () => {};
    const ctx = {
      seed, size: sz, type, theme, teams, log,
      R: M.SIZES[sz], box: M.BOX[sz],
      rng: rng(seed >>> 0), pal: new Palette(), grid: null,
      spawns: null, fog: [128, 232, 255], lava: false, snow: false, name: meta ? meta.name : 'Random',
      color: null, routeFill: 0,
    };
    ctx.noise = (name) => Noise(ctx.rng.fork('noise:' + name)() * 4294967296 >>> 0);
    ctx.stage = (t) => log(`Map: ${t}`);
    ctx.grid = new Grid();
    if (M.themeSetup) M.themeSetup(ctx);
    M.types[type].build(ctx);
    let toml = ctx.toml, mended = 0;
    if (ctx.legacy) {
      // the first generator's map, kept as it was, except where bots could not get from one
      // team to the other (a river they cannot climb out of): that gets a way through
      ctx.stage('routes');
      mended = M.ensureRoutes(ctx);
      if (mended) { M.anchor(ctx.grid); ctx.grid.updateTop(); log(`Map: ${mended} route steps mended`); }
    } else {
      ctx.stage('routes');
      ctx.grid.updateTop();
      mended = M.ensureRoutes(ctx);
      ctx.stage('anchoring');
      const loose = M.anchor(ctx.grid);
      ctx.grid.updateTop();
      if (mended || loose) log(`Map: ${mended} route steps mended, ${loose} loose blocks removed`);
      for (const p of M.validate(ctx)) log('Map check: ' + p);
      toml = M.toml({ seed, name: ctx.name, fog: ctx.fog, spawns: ctx.spawns, lava: ctx.lava });
    }
    ctx.stage('encoding');
    const vxl = M.encode(ctx.grid, ctx.color || M.colorFn(ctx.grid, ctx.pal, seed | 0));
    const out = {
      vxl, toml, seed, name: ctx.name, mended, spawns: ctx.spawns.map((r) => r.slice()),
      env: { snow: !!ctx.snow, lava: !!ctx.lava }, ms: Math.round(now() - t0),
    };
    if (opts.keepGrid) { out.grid = ctx.grid; out.pal = ctx.pal; }
    return out;
  };
})();
