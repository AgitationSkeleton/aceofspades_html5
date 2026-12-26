// Canyon: high plateaus west and east, a terraced canyon between them down to the water (lava in
// the hell theme), natural rock arches across it at plateau height, switchback ramps down each
// wall (1 block down for every 2 along), and caves through the rock. Striped rock walls.
'use strict';

(() => {
  const M = self.MAPGEN, T = M.terrain;
  const { W, WATER, C } = M, N = W * W;
  const PL = 28;   // plateau height above the water

  const BANDS = {
    normal: [[178, 96, 62], [204, 132, 86], [150, 78, 52], [212, 162, 112], [188, 112, 72]],
    tropical: [[160, 128, 90], [186, 158, 112], [130, 108, 78], [174, 140, 96], [146, 116, 82]],
    hell: [[54, 46, 48], [74, 42, 36], [40, 36, 38], [98, 48, 32], [62, 54, 56]],
    snow: [[118, 122, 134], [142, 146, 156], [100, 104, 116], [162, 166, 176], [128, 130, 140]],
  };

  M.types.canyon = {
    build(ctx) {
      ctx.stage('plateaus');
      const R = Math.min(ctx.R, 250), m = ctx.m, g = ctx.grid, v = g.vox, r = ctx.rng.fork('canyon');
      const strata = ctx.pal.add('canyonRock', BANDS[ctx.theme][0], { jit: 8, pat: 'strata', scale: 2, bands: BANDS[ctx.theme] });
      if (ctx.theme === 'normal') ctx.fog = [214, 200, 176];
      const rects = M.spawnRects(R, ctx.box, 20);
      // with 3 or 4 teams the canyon stops short of the north and south areas
      const yLo = ctx.teams > 2 ? rects[2][3] + 24 : -999, yHi = ctx.teams > 2 ? rects[3][1] - 24 : 999;
      const E = T.heights(ctx, { area: R + 8, hills: 3, mountains: 7, base: PL, scale: 70, selLo: 0.2, selHi: 0.5 });
      const cn = ctx.noise('canyon');
      const prof = new Float32Array(W * 3);   // per row: half width, floor half width, river half width
      for (let y = 0; y < W; y++) {
        const taper = Math.min(M.smooth(yLo - 20, yLo + 10, y), 1 - M.smooth(yHi - 10, yHi + 20, y));
        prof[y * 3] = (R * 0.2 + 12 + cn.fbm(y / 60, 0.3, 2) * 8) * taper;
        prof[y * 3 + 2] = (5 + cn.fbm(y / 40, 7.7, 2) * 2) * taper;
        prof[y * 3 + 1] = prof[y * 3 + 2] + 7 * taper;
      }
      const hw = (y) => prof[y * 3], fw = (y) => prof[y * 3 + 1], rw = (y) => prof[y * 3 + 2];
      for (let y = Math.max(0, C - R - 8); y <= Math.min(W - 1, C + R + 8); y++) {
        for (let x = Math.max(0, C - R - 8); x <= Math.min(W - 1, C + R + 8); x++) {
          const c = (y << 9) | x, d = Math.abs(x - C) + cn.grad(x / 9, y / 9) * 1.5, h = hw(y), f = fw(y);
          if (d < h) {
            // four terraces with steep risers
            const t = M.clamp((d - f) / Math.max(1, h - f), 0, 1), k = t * 4, step = Math.floor(k);
            const wall = 2 + (PL - 2) * (step + M.smooth(0.65, 1, k - step)) / 4;
            E[c] = Math.min(E[c], d < rw(y) ? -1 : wall);
          }
          const edge = Math.pow(Math.abs(x - C) ** 4 + Math.abs(y - C) ** 4, 0.25) + cn.fbm(x / 40, y / 40, 2) * 6;
          if (R < 256) E[c] = Math.min(E[c], (R - 4 - edge) * 1.6);
        }
      }
      // arches: one across the middle, another on the bigger maps; flat ground at each end
      const arches = [C];
      if (R >= 165) { const ya = C + (r() < 0.5 ? -1 : 1) * Math.round(R * 0.5); if (ya > yLo + 12 && ya < yHi - 12) arches.push(ya); }
      for (const ya of arches) {
        for (let y = ya - 4; y <= ya + 4; y++) {
          for (let x = C - Math.round(hw(ya)) - 14; x <= C + Math.round(hw(ya)) + 14; x++) {
            const c = (y << 9) | x;
            if (Math.abs(x - C) >= hw(y) - 1) E[c] = PL;
          }
        }
      }
      // switchbacks down the west wall (and the same turned round on the east wall)
      const paths = [];
      for (const s of [1, -1]) {
        const ys0 = Math.round(C - s * R * 0.35);
        if (ys0 < yLo + 10 || ys0 > yHi - 10 || hw(ys0) < 20) continue;
        let x = Math.round(C - s * (hw(ys0) + 3)), y = ys0, e = PL, dir = s, leg = 0;
        const legs = 4, drop = Math.ceil((PL - 2) / legs), shift = Math.max(4, Math.floor((hw(ys0) - fw(ys0)) / legs));
        const cellsOut = [];
        while (e > 2 && leg < legs + 2) {
          for (let k = 0; k < drop * 2 && e > 2; k++) { cellsOut.push([x, y, e, 0]); y += dir; if (k & 1) e--; }
          for (let k = 0; k < shift + 3; k++) { cellsOut.push([x, y, e, 1]); x += s; }
          dir = -dir; leg++;
        }
        for (let k = 0; k < 6; k++) { cellsOut.push([x, y, e, 1]); x += s; }
        paths.push(cellsOut);
      }
      for (const p of paths) {
        for (const [x, y, e, across] of p) {
          for (let w = -1; w <= 1; w++) {
            const u = across ? x : x + w, vv = across ? y + w : y;
            if (u >= 0 && vv >= 0 && u < W && vv < W) E[(vv << 9) | u] = e;
          }
        }
      }
      ctx.spawns = rects;
      T.pads(ctx, E, rects, { lo: PL - 4, hi: PL + 3 });

      ctx.stage('rock');
      const H = new Int8Array(N), nz = ctx.noise('patches');
      for (let c = 0; c < N; c++) H[c] = M.clamp(Math.round(E[c]), -1, 50);
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < W; x++) {
          const c = (y << 9) | x, b = c << 6, e = H[c];
          if (e <= 0) { v[b + WATER] = m.liquid; continue; }
          let s = 0;
          if (x > 0) s = Math.max(s, Math.abs(H[c - 1] - e));
          if (x < W - 1) s = Math.max(s, Math.abs(H[c + 1] - e));
          if (y > 0) s = Math.max(s, Math.abs(H[c - W] - e));
          if (y < W - 1) s = Math.max(s, Math.abs(H[c + W] - e));
          const z = WATER - e;
          const top = s >= 3 ? strata : e <= 3 && Math.abs(x - C) < fw(y) + 2 ? m.sand : s >= 2 ? m.slope
            : m.ember && nz.fbm(x / 60, y / 60, 2) > 0.3 ? m.ember : m.grass;
          v[b + z] = top;
          v.fill(s >= 3 ? strata : m.dirt, b + z + 1, b + Math.min(WATER, z + 3));
          if (z + 3 < WATER) v.fill(strata, b + z + 3, b + WATER);
          v[b + WATER] = m.deep;
          g.top[c] = z;
        }
      }
      for (const p of paths) for (const [x, y] of p) g.reserve(x - 1, y - 1, x + 1, y + 1);
      for (const ya of arches) g.reserve(C - Math.round(hw(ya)) - 14, ya - 4, C + Math.round(hw(ya)) + 14, ya + 4);
      ctx.stage('caves');
      T.caves(ctx, Math.round(R / 5), { zMax: 58 });

      ctx.stage('arches');
      // a rock bridge at plateau height, 7 wide, thickening towards the ends
      const zDeck = WATER - PL;
      for (const ya of arches) {
        const h = hw(ya) + 2;
        for (let y = ya - 3; y <= ya + 3; y++) {
          for (let x = Math.round(C - h); x <= Math.round(C + h); x++) {
            const d = Math.abs(x - C) / h, edge = Math.abs(y - ya) === 3;
            const under = Math.min(WATER - 1, zDeck + 3 + Math.round(d * d * d * 24) + (edge ? -1 : 0));
            for (let z = zDeck; z <= under; z++) if (!g.get(x, y, z)) g.set(x, y, z, strata);
            g.set(x, y, zDeck, edge ? strata : m.slope);
            g.fill(x, y, 0, zDeck - 1, 0);
          }
        }
      }
      g.updateTop();
      ctx.stage('plants');
      T.plants(ctx, { density: 0.8, area: [C - R + 4, C - R + 4, C + R - 5, C + R - 5].map((q) => M.clamp(q, 4, W - 5)) });
    },
  };
})();
