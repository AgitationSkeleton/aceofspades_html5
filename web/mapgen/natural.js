// Natural map types: classic (rolling hills, the first generator's map, byte for byte the same in
// the normal theme), island, inland (a valley ringed by rock walls), archipelago (islands joined
// by sandbars and docks) and flat.
'use strict';

(() => {
  const M = self.MAPGEN, T = M.terrain;
  const { W, WATER, C } = M, N = W * W;

  // ---- classic: the first generator, kept as it was so the same seed makes the same map ----
  const ISLAND = { small: 120, medium: 165, large: 215 };
  function classicHeights(seed, size) {
    const R = ISLAND[size] || 0;
    let s = seed >>> 0;
    const rand = () => {   // mulberry32 (consumed in the same order as before)
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const G = 64;   // value-noise lattice, wrapped
    const lattice = [];
    for (let o = 0; o < 6; o++) { const L = new Float32Array(G * G); for (let i = 0; i < G * G; i++) L[i] = rand(); lattice.push(L); }
    const noise = (o, x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const L = lattice[o], x0 = xi & 63, x1 = (xi + 1) & 63, y0 = (yi & 63) * G, y1 = ((yi + 1) & 63) * G;
      const a = L[y0 + x0], t0 = a + (L[y0 + x1] - a) * sx;
      const c = L[y1 + x0], t1 = c + (L[y1 + x1] - c) * sx;
      return t0 + (t1 - t0) * sy;
    };
    const fbm = (x, y) => noise(0, x, y) * 0.5 + noise(1, x * 2.03, y * 2.03) * 0.25 + noise(2, x * 4.1, y * 4.1) * 0.13
      + noise(3, x * 8.3, y * 8.3) * 0.07 + noise(4, x * 16.7, y * 16.7) * 0.05;
    const hgt = new Int16Array(N);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        let h = Math.pow(fbm(x / 110, y / 110), 1.35) * 62 - 9;
        const r = Math.abs(noise(5, x / 70, y / 70) - 0.5);   // a winding river or two
        if (r < 0.03) h = Math.min(h, -1 + r * 60);
        const side = R ? Math.min(x - (C - R), C + R - x) : Math.min(x, W - 1 - x);   // the spawn sides: dry, fairly level
        if (side < 120 && side > -10) { const k = 1 - Math.max(0, side) / 120; h = h * (1 - 0.5 * k) + 8 * k; }
        if (R) {   // an island: the land sinks into the sea towards a wobbly coast
          const d = Math.hypot(x - C, y - C) + (noise(4, x / 40, y / 40) - 0.5) * 30;
          if (d > R - 24) h = Math.min(h, (R - d) * 0.6);
        }
        hgt[y * W + x] = Math.max(-1, Math.min(46, Math.round(h)));
      }
    }
    return { hgt, rand, noise, R };
  }

  function classicLegacy(ctx) {
    const seed = ctx.seed, { hgt, rand, noise, R } = classicHeights(seed, ctx.size);
    const west = R ? C - R + 30 : 40, east = R ? C + R - 30 : 472, north = R ? C - R + 30 : 40, south = R ? C + R - 30 : 472;
    // materials as the first generator numbered them: 1 ground, 2 trunk, 3 leaves, 4 water
    const P = ctx.pal = new M.Palette();
    P.add('ground', [102, 98, 92]); P.add('trunk', [95, 65, 35], { kind: 'trunk' });
    P.add('leaf', [47, 106, 36], { kind: 'leaf' }); P.add('water', [40, 92, 150], { kind: 'liquid' });
    const g = ctx.grid, vox = g.vox;
    g.liquid = 4;
    for (let c = 0; c < N; c++) {
      const h = hgt[c], b = c << 6;
      if (h <= 0) { vox[b + WATER] = 4; continue; }
      vox.fill(1, b + WATER - h, b + WATER + 1);
    }
    const slope = (x, y) => {
      const h = hgt[y * W + x];
      let m = 0;
      if (x + 1 < W) m = Math.max(m, Math.abs(hgt[y * W + x + 1] - h));
      if (x > 0) m = Math.max(m, Math.abs(hgt[y * W + x - 1] - h));
      if (y + 1 < W) m = Math.max(m, Math.abs(hgt[(y + 1) * W + x] - h));
      if (y > 0) m = Math.max(m, Math.abs(hgt[(y - 1) * W + x] - h));
      return m;
    };
    const at = (x, y, z) => (y * W + x) * 64 + z;
    for (let t = 0; t < 900; t++) {
      const x = 4 + Math.floor(rand() * (W - 8)), y = 4 + Math.floor(rand() * (W - 8)), h = hgt[y * W + x];
      if (h < 3 || h > 34 || slope(x, y) > 1 || noise(3, x / 40, y / 40) < 0.45) continue;   // (in groves)
      const trunk = 4 + Math.floor(rand() * 3), top = WATER - h - trunk;
      for (let z = WATER - h - 1; z >= top; z--) vox[at(x, y, z)] = 2;
      const r = 2 + (rand() < 0.5 ? 1 : 0);
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= 1; c++) {
        if (a * a + b * b + c * c * 1.5 > r * r + 1) continue;
        const z = top + c, i = at(x + a, y + b, z);
        if (z >= 0 && !vox[i]) vox[i] = 3;
      }
    }
    const hash = (x, y, z) => {
      let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ seed;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const c8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
    ctx.color = (x, y, z, kind) => {
      const j = (hash(x, y, z) - 0.5) * 14;
      let r, gg, b;
      if (kind === 4) { r = 40; gg = 92; b = 150; } else if (kind === 2) { r = 95; gg = 65; b = 35; } else if (kind === 3) { r = 47; gg = 106; b = 36; } else {
        const h = hgt[y * W + x], depth = z - (WATER - h);
        if (depth === 0) {
          if (h <= 2) { r = 194; gg = 178; b = 128; } else if (slope(x, y) >= 4) { r = 122; gg = 118; b = 112; } else {
            const t = noise(2, x / 30, y / 30);
            r = 52 + (92 - 52) * t; gg = 110 + (140 - 110) * t; b = 38 + (50 - 38) * t;
          }
        } else if (h <= 2) { r = 176; gg = 156; b = 108; } else if (depth < 4) { r = 110; gg = 82; b = 52; } else { r = 102; gg = 98; b = 92; }
      }
      return (c8(r + j) << 16) | (c8(gg + j) << 8) | c8(b + j);
    };
    ctx.spawns = [[west, 196, west + 64, 316], [east - 64, 196, east, 316], [196, north, 316, north + 64], [196, south - 64, 316, south]];
    ctx.toml = [
      '[map]', 'author = "random"', `description = "Random map ${seed}"`, '',
      'fog_color = [128, 232, 255]', '',
      '[spawnpoints]',
      `team1 = { start = [${west}, 196, 1], end = [${west + 64}, 316, 1] }`,
      `team2 = { start = [${east - 64}, 196, 1], end = [${east}, 316, 1] }`, '',
    ].join('\n');
    ctx.legacy = true;
    ctx.grid.updateTop();
  }

  M.types.classic = {
    build(ctx) {
      if (ctx.theme === 'normal') { ctx.stage('rolling hills'); classicLegacy(ctx); return; }
      // other themes: the same hills, dressed by the theme, with proper spawn pads
      ctx.stage('rolling hills');
      const { hgt, R } = classicHeights(ctx.seed, ctx.size), E = new Float32Array(N);
      for (let c = 0; c < N; c++) E[c] = hgt[c];
      T.finish(ctx, E, { inset: 30, R: R || 256, caves: 0, density: 1 });
    },
  };

  // ---- island: one island in the sea, a wobbly coast, high ground inland ----
  M.types.island = {
    build(ctx) {
      ctx.stage('island');
      const R = Math.min(ctx.R, 244), coast = ctx.noise('coast');
      const E = T.heights(ctx, { area: R + 8, hills: 14, mountains: 36, base: 9 });
      for (let y = C - R - 8; y <= C + R + 8; y++) {
        for (let x = C - R - 8; x <= C + R + 8; x++) {
          if (x < 0 || y < 0 || x >= W || y >= W) continue;
          const c = (y << 9) | x, d = Math.hypot(x - C, y - C) + coast.fbm(x / 60, y / 60, 3) * R * 0.14;
          E[c] = Math.min(E[c], (R - 14 - d) * 0.45);
        }
      }
      T.terrace(ctx, E, 4, 0.25);
      T.finish(ctx, E, { inset: 22, R, caves: Math.round(R / 10), density: 1.1 });
    },
  };

  // ---- inland: a valley ringed by rock walls (sea beyond them on the smaller sizes) ----
  M.types.inland = {
    build(ctx) {
      ctx.stage('valley');
      const R = ctx.R, rim = ctx.noise('rim'), wall = R - 14;
      const E = T.heights(ctx, { area: Math.min(256, R + 12), hills: 11, mountains: 22, base: 7 });
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < W; x++) {
          const c = (y << 9) | x;
          // a rounded square, so the walls run along the edges of the huge map
          const dx = Math.abs(x - C), dy = Math.abs(y - C), d = Math.pow(dx ** 4 + dy ** 4, 0.25) + rim.fbm(x / 50, y / 50, 3) * 10;
          const h = 34 + rim.ridged(x / 40, y / 40, 3) * 14;
          let e = E[c] - 6 * (1 - Math.min(1, d / wall));   // a lower middle: lakes
          if (d > wall - 16) e = Math.max(e, e + (h - e) * M.smooth(wall - 16, wall - 4, d));
          if (R < 256 && d > wall + 6) e = Math.min(e, h - (d - wall - 6) * 3);
          E[c] = d > R + 14 && R < 256 ? -4 : e;
        }
      }
      T.finish(ctx, E, { inset: 36, R, caves: Math.round(R / 8), density: 1.2 });
    },
  };

  // ---- archipelago: islands joined by sandbars and wooden docks ----
  M.types.archipelago = {
    build(ctx) {
      ctx.stage('islands');
      const R = Math.min(ctx.R, 248), r = ctx.rng.fork('islands'), shore = ctx.noise('shore');
      const rects = M.spawnRects(R, ctx.box, 22);
      const [bw, bh] = ctx.box, padR = Math.hypot(bw / 2, bh / 2) + 10;
      const isl = [];
      for (const t of [0, 1]) { const [x, y] = M.rectCentre(rects[t]); isl.push({ x, y, r: padR }); }
      isl.push({ x: C, y: C, r: 22 + R * 0.12 });
      if (ctx.teams > 2) for (const t of [2, 3]) { const [x, y] = M.rectCentre(rects[t]); isl.push({ x, y, r: padR }); }
      // more islands in mirrored pairs (fair for both teams)
      const extra = 1 + Math.round(R / 80);
      for (let i = 0; i < extra * 4 && isl.length < 6 + extra * 2; i++) {
        const x = C - 30 - r() * (R - 60), y = C + (r() - 0.5) * 2 * (R - 40), rad = 14 + r() * R * 0.12;
        if (isl.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + rad + 14)) continue;
        isl.push({ x, y, r: rad }, { x: 2 * C - x, y, r: rad });
      }
      const A = Math.min(256, R + 40), E = T.heights(ctx, { area: A, hills: 10, mountains: 18, base: 8 });
      for (let y = Math.max(0, C - A); y < Math.min(W, C + A); y++) {
        for (let x = Math.max(0, C - A); x < Math.min(W, C + A); x++) {
          const c = (y << 9) | x, wob = shore.fbm(x / 40, y / 40, 3);
          let f = -9;
          for (const o of isl) f = Math.max(f, 1 - (Math.hypot(x - o.x, y - o.y) + wob * o.r * 0.3) / o.r);
          E[c] = Math.min(E[c], f * 34);
        }
      }
      // join them: a minimum spanning tree, then one more link; sandbars or docks
      const links = [], inTree = [0];
      while (inTree.length < isl.length) {
        let best = null;
        for (const a of inTree) for (let b = 0; b < isl.length; b++) {
          if (inTree.includes(b)) continue;
          const d = Math.hypot(isl[a].x - isl[b].x, isl[a].y - isl[b].y) - isl[a].r - isl[b].r;
          if (!best || d < best.d) best = { a, b, d };
        }
        links.push(best);
        inTree.push(best.b);
      }
      const docks = [];
      for (const l of links) {
        const A = isl[l.a], B = isl[l.b];
        if (r() < 0.5) { docks.push([A, B]); continue; }
        const len = Math.hypot(B.x - A.x, B.y - A.y);
        for (let i = 0; i <= len; i++) {   // a sandbar: a low strip of sand
          const t = i / len, cx = A.x + (B.x - A.x) * t + shore.grad(t * 3, 9.5) * 6, cy = A.y + (B.y - A.y) * t;
          for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
            const x = Math.round(cx + a), y = Math.round(cy + b);
            if (x >= 0 && y >= 0 && x < W && y < W && a * a + b * b <= 9) E[(y << 9) | x] = Math.max(E[(y << 9) | x], 1.4);
          }
        }
      }
      T.finish(ctx, E, { inset: 22, R, caves: 0, density: 1 });
      // docks: planks just above the water on posts, three wide
      const plank = ctx.pal.add('dock', [140, 104, 64], { kind: 'struct', pat: 'planks', jit: 8 });
      const post = ctx.pal.add('post', [92, 66, 40], { kind: 'struct', jit: 6 });
      const g = ctx.grid;
      for (const [A, B] of docks) {
        const len = Math.hypot(B.x - A.x, B.y - A.y), ux = (B.x - A.x) / len, uy = (B.y - A.y) / len;
        for (let i = 0; i <= len; i++) {
          const cx = A.x + ux * i, cy = A.y + uy * i;
          for (let w = -1; w <= 1; w++) {
            const x = Math.round(cx - uy * w), y = Math.round(cy + ux * w);
            if (x < 0 || y < 0 || x >= W || y >= W) continue;
            const c = (y << 9) | x;
            if (g.top[c] !== WATER) continue;
            g.set(x, y, WATER - 1, plank);
            if (i % 6 === 0 && w !== 0) g.set(x, y, WATER, post);
          }
          // fill gaps a rounded diagonal leaves
          const x = Math.round(cx), y = Math.round(cy);
          if (x > 0 && y > 0 && x < W - 1 && y < W - 1 && g.top[(y << 9) | x] === WATER) g.set(x + 1, y, WATER - 1, plank);
        }
      }
    },
  };

  // ---- flat: low fields, ponds and groves ----
  M.types.flat = {
    build(ctx) {
      ctx.stage('flatlands');
      const R = ctx.R, nz = ctx.noise('flat'), pond = ctx.noise('ponds'), E = new Float32Array(N).fill(-4);
      for (let y = C - R; y < C + R; y++) {
        for (let x = C - R; x < C + R; x++) {
          const c = (y << 9) | x;
          let e = 5 + nz.fbm(x / 90, y / 90, 3) * 2.2;
          const p = pond.fbm(x / 45, y / 45, 3);
          if (p > 0.32) e -= (p - 0.32) * 60;
          // a rounded square coast (none on the huge map)
          if (R < 256) {
            const d = Math.pow(Math.abs(x - C) ** 4 + Math.abs(y - C) ** 4, 0.25) + nz.fbm(x / 40, y / 40, 2) * 8;
            e = Math.min(e, (R - 8 - d) * 0.5);
          }
          E[c] = e;
        }
      }
      T.finish(ctx, E, { inset: 20, R, caves: 0, density: 1.5, pads: { lo: 3, hi: 8 } });
    },
  };
})();
