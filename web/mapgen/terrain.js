// The natural terrain pipeline shared by the natural types and the canyon: an elevation field
// (blocks above the water) from two warped noises and a selector, terrace patches, flat spawn
// pads, then columns of soil and rock by theme, beaches, cave worms and grove-clustered plants.
'use strict';

(() => {
  const M = self.MAPGEN;
  const { W, WATER, C } = M, N = W * W;

  const T = {};
  M.terrain = T;

  // rolling hills, and where the selector says so, ridged high ground; `area` limits the work to
  // the playable part (outside it stays -4, the sea)
  T.heights = (ctx, o = {}) => {
    const nz = ctx.noise('relief'), sel = ctx.noise('select'), E = new Float32Array(N).fill(-4);
    const sc = o.scale || 120, hills = o.hills ?? 12, mount = o.mountains ?? 30, base = o.base ?? 7;
    const lo = Math.max(0, C - (o.area || 256)), hi = Math.min(W - 1, C + (o.area || 256));
    for (let y = lo; y <= hi; y++) {
      for (let x = lo; x <= hi; x++) {
        nz.warp(x, y, o.warp ?? 36, 150);
        const wx = nz.wx, wy = nz.wy;
        const h = nz.fbm(wx / sc, wy / sc, 5) * hills;
        const s = M.smooth(o.selLo ?? 0.05, o.selHi ?? 0.4, sel.fbm(x / (sc * 2.4), y / (sc * 2.4), 3));
        const r = s > 0 ? nz.ridged(wx / (sc * 1.4) + 40.5, wy / (sc * 1.4) - 12.5, 4) * mount * s : 0;
        E[(y << 9) | x] = base + h * (1 - 0.4 * s) + r;
      }
    }
    return E;
  };

  // flat steps with steep risers in some patches
  T.terrace = (ctx, E, step = 4, amount = 0.3) => {
    const nz = ctx.noise('terrace');
    for (let c = 0; c < N; c++) {
      const e = E[c];
      if (e < 5) continue;
      const w = M.smooth(0.5 - amount, 0.6 - amount, nz.fbm((c & 511) / 90, (c >> 9) / 90, 2));
      if (!w) continue;
      const f = e / step, k = Math.floor(f), t = M.smooth(0.75, 1, f - k);
      E[c] = e + ((k + t) * step - e) * w;
    }
  };

  // flat spawn pads: each team box at the median height of its ground, blended into the land
  // around it over `ring` blocks, kept clear of plants and caves. lava: the ring is dry ground.
  T.pads = (ctx, E, rects, { ring = 10, lo = 3, hi = 14 } = {}) => {
    const n = ctx.teams > 2 ? 4 : 2, out = [];
    for (let t = 0; t < n; t++) {
      const r = rects[t], samples = [];
      for (let y = r[1]; y <= r[3]; y += 4) for (let x = r[0]; x <= r[2]; x += 4) samples.push(E[(y << 9) | x]);
      samples.sort((a, b) => a - b);
      const e = Math.round(M.clamp(samples[samples.length >> 1], lo, hi));
      out.push(e);
      for (let y = Math.max(0, r[1] - ring); y <= Math.min(W - 1, r[3] + ring); y++) {
        for (let x = Math.max(0, r[0] - ring); x <= Math.min(W - 1, r[2] + ring); x++) {
          const dx = Math.max(r[0] - x, 0, x - r[2]), dy = Math.max(r[1] - y, 0, y - r[3]), d = Math.hypot(dx, dy), c = (y << 9) | x;
          if (d === 0) { E[c] = e; continue; }
          if (d < ring) { const w = 1 - M.smooth(0, ring, d); E[c] = E[c] * (1 - w) + e * w; }
          if (ctx.lava) E[c] = Math.max(E[c], 2);   // (the whole square round the pad)
        }
      }
      ctx.grid.reserve(r[0] - 4, r[1] - 4, r[2] + 4, r[3] + 4);
    }
    return out;
  };

  // distance (in blocks, up to 255) from each column to the nearest column where h <= 0
  T.wetDistance = (H) => {
    const d = new Uint8Array(N).fill(255);
    for (let c = 0; c < N; c++) if (H[c] <= 0) d[c] = 0;
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const c = (y << 9) | x;
        let v = d[c];
        if (x > 0 && d[c - 1] + 1 < v) v = d[c - 1] + 1;
        if (y > 0 && d[c - W] + 1 < v) v = d[c - W] + 1;
        d[c] = v;
      }
    }
    for (let y = W - 1; y >= 0; y--) {
      for (let x = W - 1; x >= 0; x--) {
        const c = (y << 9) | x;
        let v = d[c];
        if (x < W - 1 && d[c + 1] + 1 < v) v = d[c + 1] + 1;
        if (y < W - 1 && d[c + W] + 1 < v) v = d[c + W] + 1;
        d[c] = v;
      }
    }
    return d;
  };

  // the elevation field into the grid: top material by height, slope and nearness to the water,
  // soil under it, rock below; liquid at z = 63 where the land is under water. Returns H.
  T.build = (ctx, E, { maxE = 50 } = {}) => {
    const { grid, m } = ctx, Th = ctx.T, v = grid.vox, nz = ctx.noise('patches');
    const H = new Int8Array(N);
    for (let c = 0; c < N; c++) H[c] = M.clamp(Math.round(E[c]), -1, maxE);
    const wet = T.wetDistance(H);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const c = (y << 9) | x, b = c << 6, e = H[c];
        if (e <= 0) { v[b + WATER] = m.liquid; grid.top[c] = WATER; continue; }
        let s = 0;
        if (x > 0) s = Math.max(s, Math.abs(H[c - 1] - e));
        if (x < W - 1) s = Math.max(s, Math.abs(H[c + 1] - e));
        if (y > 0) s = Math.max(s, Math.abs(H[c - W] - e));
        if (y < W - 1) s = Math.max(s, Math.abs(H[c + W] - e));
        let top, sub = m.dirt;
        if (e <= Th.beach && wet[c] <= Th.beachWide && s < 3) { top = m.sand; sub = m.sandDeep; }
        else if (s >= 4) { top = m.rock; sub = m.rock; }
        else if (e >= Th.peakAt) top = m.peak;
        else if (s >= 2) top = m.slope;
        else {
          const p = nz.fbm(x / 70, y / 70, 3);
          top = m.ember ? (p > 0.3 ? m.ember : m.grass) : p > 0.15 ? m.grass2 : m.grass;
        }
        const z = WATER - e;
        v[b + z] = top;
        v.fill(sub, b + z + 1, b + Math.min(z + 4, WATER));
        if (z + 4 < WATER) v.fill(m.rock, b + z + 4, b + WATER);
        v[b + WATER] = m.deep;
        grid.top[c] = z;
      }
    }
    return H;
  };

  // worms through the ground, sometimes breaking out on a hillside; never under kept-clear areas
  // and never into the bottom layers
  T.caves = (ctx, count, { zMax = 59 } = {}) => {
    const g = ctx.grid, r = ctx.rng.fork('caves'), v = g.vox;
    for (let i = 0; i < count; i++) {
      let x = 20 + r.int(W - 40), y = 20 + r.int(W - 40);
      const t0 = g.top[(y << 9) | x];
      if (t0 > 52 || g.res[(y << 9) | x]) continue;
      let z = Math.min(zMax - 2, t0 + 4 + r.int(8)), yaw = r() * Math.PI * 2, pitch = 0;
      const steps = 40 + r.int(80), rad0 = 1.4 + r() * 1.4;
      for (let s = 0; s < steps; s++) {
        const rad = rad0 + Math.sin(s * 0.3) * 0.4, ri = Math.ceil(rad);
        for (let b = -ri; b <= ri; b++) {
          for (let a = -ri; a <= ri; a++) {
            const u = Math.round(x) + a, w = Math.round(y) + b;
            if (u < 1 || w < 1 || u >= W - 1 || w >= W - 1 || g.res[(w << 9) | u]) continue;
            const base = ((w << 9) | u) << 6;
            for (let c = -ri; c <= ri; c++) {
              const zz = Math.round(z) + c;
              if (zz < 1 || zz > zMax || a * a + b * b + c * c * 1.6 > rad * rad) continue;
              v[base + zz] = 0;
            }
          }
        }
        x += Math.cos(yaw) * Math.cos(pitch);
        y += Math.sin(yaw) * Math.cos(pitch);
        z += Math.sin(pitch) * 0.8;
        yaw += (r() - 0.5) * 0.6;
        pitch = M.clamp(pitch + (r() - 0.5) * 0.3, -0.6, 0.6);
        if (z > zMax - 2) pitch = -Math.abs(pitch) - 0.1;
        if (z < 12) pitch = Math.abs(pitch) + 0.1;
        if (x < 4 || y < 4 || x > W - 5 || y > W - 5) break;
      }
    }
    g.updateTop();
  };

  // the theme's plants, grove by grove; density 1 is about the first generator's 900 tries over
  // the whole map
  T.plants = (ctx, { density = 1, area = null } = {}) => {
    const { m } = ctx, F = M.flora, g = ctx.grid, grove = ctx.noise('groves');
    const [x0, y0, x1, y1] = area || [4, 4, W - 5, W - 5];
    const share = ((x1 - x0) * (y1 - y0)) / (W * W), tries = Math.round(900 * density * share * 1.6);
    const ground = [m.grass, m.grass2, m.slope, m.dirt];
    switch (ctx.T.flora) {
      case 'tropical':
        F.scatter(ctx, { tries: tries >> 1, onto: [m.sand, m.grass, m.grass2], zMin: 40, zMax: 61, area: [x0, y0, x1, y1],
          plant: (x, y, z, r) => F.palm(g, m, x, y, z, r) });
        F.scatter(ctx, { tries, grove, thr: 0.05, onto: ground, zMax: 56, area: [x0, y0, x1, y1],
          plant: (x, y, z, r) => (r() < 0.35 ? F.bush(g, m, x, y, z, r) : F.jungle(g, m, x, y, z, r)) });
        break;
      case 'charred':
        F.scatter(ctx, { tries: tries >> 2, onto: [m.grass, m.ember, m.slope], area: [x0, y0, x1, y1],
          plant: (x, y, z, r) => F.dead(g, m, x, y, z, r, r() < 0.4) });
        break;
      case 'snow':
        F.scatter(ctx, { tries, grove, thr: 0.0, onto: ground, area: [x0, y0, x1, y1],
          plant: (x, y, z, r) => F.pine(g, m, x, y, z, r, true) });
        break;
      default:
        F.scatter(ctx, { tries, grove, thr: 0.1, onto: ground, area: [x0, y0, x1, y1],
          plant: (x, y, z, r) => (z < WATER - 26 ? F.pine(g, m, x, y, z, r, false) : r() < 0.15 ? F.bush(g, m, x, y, z, r) : F.broadleaf(g, m, x, y, z, r)) });
    }
  };

  // the usual natural map from an elevation field: pads, columns, caves, plants
  T.finish = (ctx, E, { inset = 24, R = ctx.R, caves = 0, density = 1, pads = {} } = {}) => {
    ctx.spawns = M.spawnRects(R, ctx.box, inset);
    T.pads(ctx, E, ctx.spawns, pads);
    ctx.stage('ground');
    const H = T.build(ctx, E);
    if (caves) { ctx.stage('caves'); T.caves(ctx, caves); }
    ctx.stage('plants');
    T.plants(ctx, { density, area: [C - R + 4, C - R + 4, C + R - 5, C + R - 5].map((v) => M.clamp(v, 4, W - 5)) });
    return H;
  };
})();
