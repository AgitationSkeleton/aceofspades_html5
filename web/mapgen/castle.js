// Castles: two mirrored castles on hills either side of a river valley, joined by bridges. Each has
// curtain walls with a walk and battlements, hollow corner towers with stairs up to the walls and
// the roof, an open gatehouse facing the river, a dry moat with a land bridge at the gate, and a
// courtyard that is the team's spawn area.
'use strict';

(() => {
  const M = self.MAPGEN;
  const { W, WATER, C } = M, N = W * W;
  const HILL = 16, CZ = WATER - HILL;   // castle ground (top z)
  const BANK = 3;                       // river banks and bridge decks: 3 above the water

  M.types.castle = {
    build(ctx) {
      ctx.stage('valley');
      const R = ctx.R, g = ctx.grid, P = ctx.pal, r = ctx.rng.fork('castle'), v = g.vox, m = ctx.m;
      const mat = {
        stone: P.add('castle', [146, 140, 130], { kind: 'struct', jit: 10, pat: 'brick', rgb2: [120, 114, 106] }),
        dark: P.add('castleDark', [104, 100, 96], { kind: 'struct', jit: 8 }),
        floor: P.add('castleFloor', [118, 98, 72], { kind: 'struct', pat: 'planks', jit: 8 }),
        gravel: P.add('gravel', [150, 142, 124], { jit: 14 }),
        bridge: P.add('bridgeStone', [136, 128, 116], { kind: 'struct', jit: 10, pat: 'brick', rgb2: [110, 104, 96] }),
        wood: P.add('bridgeWood', [134, 98, 62], { kind: 'struct', pat: 'planks', jit: 8 }),
      };
      const spawns = ctx.spawns = M.spawnRects(R, ctx.box, 22);
      const rc = spawns[0], [, cy] = M.rectCentre(rc);
      // Chebyshev distance outside the courtyard (0 inside)
      const out = (x, y) => Math.max(rc[0] - x, x - rc[2], rc[1] - y, y - rc[3], 0);
      const nz = ctx.noise('hills'), rv = ctx.noise('river');
      const rw = (y) => 6 + Math.round((rv.fbm(y / 50, 0.5, 2) * 0.5 + 0.5) * 4);   // river half width
      const bridges = [C];
      if (R >= 165) bridges.push(C - Math.round(R * 0.55), C + Math.round(R * 0.55));

      // elevation (west half): the castle hill, a slope down to the river, rolling ground elsewhere
      const H = new Int8Array(N).fill(-1);
      const hillEdge = rc[2] + 22;
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < C; x++) {
          const c = (y << 9) | x, dc = Math.abs(x - C), w = rw(y);
          const edge = Math.pow(dc ** 4 + Math.abs(y - C) ** 4, 0.25) + nz.fbm(x / 40, y / 40, 2) * 6;
          if (R < 256 && edge > R - 4) continue;
          let e = HILL + nz.fbm(x / 70, y / 70, 4) * 5;
          // down to the banks across the valley
          const t = M.smooth(hillEdge, C - w - 4, x);
          e = e * (1 - t) + BANK * t;
          if (dc < w) e = -1;
          else if (dc < w + 4) e = BANK;
          // the castle hill is flat (courtyard, walls, moat ring), easing out over 12 blocks
          const o = out(x, y), f = 1 - M.smooth(18, 30, o);
          e = e * (1 - f) + HILL * f;
          if (o >= 12 && o <= 17 && !(x > rc[2] && Math.abs(y - cy) <= 3)) e = HILL - 4;   // the dry moat, a land bridge at the gate
          if (R < 256 && edge > R - 14) e = Math.min(e, (R - 4 - edge) * 0.8);
          H[c] = M.clamp(Math.round(e), -1, 40);
        }
      }
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < C; x++) {
          const c = (y << 9) | x, b = c << 6, e = H[c];
          if (e <= 0) { v[b + WATER] = m.liquid; continue; }
          let s = 0;
          for (const d of [-1, 1, -W, W]) { const n = c + d; if (n >= 0 && n < N && (n & 511) < C) s = Math.max(s, Math.abs(H[n] - e)); }
          const z = WATER - e;
          v[b + z] = s >= 3 ? m.rock : e <= BANK && Math.abs(x - C) < rw(y) + 4 ? m.sand : s >= 2 ? m.slope : m.grass;
          v.fill(s >= 3 ? m.rock : m.dirt, b + z + 1, b + Math.min(WATER, z + 4));
          if (z + 4 < WATER) v.fill(m.rock, b + z + 4, b + WATER);
          v[b + WATER] = m.deep;
        }
      }
      // a gravel path from the gate down to the main bridge
      for (let x = rc[2] + 7; x < C; x++) {
        for (let y = cy - 2; y <= cy + 2; y++) {
          const t = g.topOf(x, y), mm = g.get(x, y, t);
          if (mm === m.grass || mm === m.slope || mm === m.sand) g.set(x, y, t, mat.gravel);
        }
      }

      ctx.stage('castle');
      const x0 = rc[0], y0 = rc[1], x1 = rc[2], y1 = rc[3];
      // curtain walls: 3 thick, 4-6 out from the courtyard, 8 high, battlements on the outside
      for (let y = y0 - 6; y <= y1 + 6; y++) {
        for (let x = x0 - 6; x <= x1 + 6; x++) {
          const o = out(x, y);
          if (o < 4 || x >= C) continue;
          g.fill(x, y, CZ - 8, CZ - 1, mat.stone);
          if (o === 6 && ((x + y) & 1)) g.set(x, y, CZ - 9, mat.stone);
        }
      }
      // stairs up the inside of the north and south walls
      for (const [wy, dy] of [[y0 - 3, 0], [y1 + 3, 0]]) {
        for (let k = 1; k <= 8; k++) g.fill(x0 + 4 + k, wy + dy, CZ - k, CZ - 1, mat.stone);
      }
      // corner towers: 9 x 9, hollow, a floor at the wall walk, a roof with battlements; stairs
      // wind round the inside away from the doors (which face the courtyard corner)
      const tower = (tx, ty, sx, sy) => {
        const ax = tx - 4, ay = ty - 4, bx = tx + 4, by = ty + 4, top = CZ - 14;
        g.walls(ax, ay, top, bx, by, CZ - 1, mat.stone);
        g.box(ax + 1, ay + 1, CZ - 8, bx - 1, by - 1, CZ - 8, mat.floor);
        g.box(ax, ay, top, bx, by, top, mat.dark);
        for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) if ((x === ax || x === bx || y === ay || y === by) && !((x + y) & 1)) g.set(x, y, top - 1, mat.stone);
        // the inside ring, from the corner away from the courtyard round to it and back
        const ring = [], ix0 = ax + 1, iy0 = ay + 1, ix1 = bx - 1, iy1 = by - 1;
        for (let x = ix0; x <= ix1; x++) ring.push([x, iy0]);
        for (let y = iy0 + 1; y <= iy1; y++) ring.push([ix1, y]);
        for (let x = ix1 - 1; x >= ix0; x--) ring.push([x, iy1]);
        for (let y = iy1 - 1; y > iy0; y--) ring.push([ix0, y]);
        // rotate so index 0 is the outer corner (and 12 the corner nearest the courtyard)
        const outer = [sx > 0 ? ix0 : ix1, sy > 0 ? iy0 : iy1];
        const k0 = ring.findIndex(([x, y]) => x === outer[0] && y === outer[1]);
        const at = (k) => ring[(k0 + k + 240) % 24];
        for (let k = 0; k < 14; k++) {
          const [x, y] = at(16 + k), zt = CZ - 1 - k;
          g.fill(x, y, zt, k < 8 ? CZ - 1 : CZ - 9, mat.stone);
          if (k >= 4 && k <= 6) g.set(x, y, CZ - 8, 0);
          if (k >= 9 && k <= 12) g.set(x, y, top, 0);
        }
        // doors: ground level and wall walk, on the two sides facing the courtyard
        const dx = sx > 0 ? bx : ax, dyy = sy > 0 ? by : ay;
        const gy = sy > 0 ? by - 2 : ay + 1, gx = sx > 0 ? bx - 2 : ax + 1;
        g.box(dx, gy, CZ - 3, dx, gy + 1, CZ - 1, 0);
        g.box(gx, dyy, CZ - 3, gx + 1, dyy, CZ - 1, 0);
        const wy = sy > 0 ? by - 4 : ay + 3, wx = sx > 0 ? bx - 4 : ax + 3;
        g.box(dx, wy, CZ - 11, dx, wy + 1, CZ - 9, 0);
        g.box(wx, dyy, CZ - 11, wx + 1, dyy, CZ - 9, 0);
        // arrow slits
        for (const [a, b] of [[tx, sy > 0 ? ay : by], [sx > 0 ? ax : bx, ty]]) g.box(a, b, CZ - 13, a, b, CZ - 12, 0);
      };
      tower(x0 - 5, y0 - 5, 1, 1);
      tower(x0 - 5, y1 + 5, 1, -1);
      tower(x1 + 5, y0 - 5, -1, 1);
      tower(x1 + 5, y1 + 5, -1, -1);
      // the gatehouse on the river side: two flanking towers out from the wall and an open
      // passage between them (bots find their way over the tops of columns, so no roof over it)
      const gx0 = x1 + 4, gx1 = x1 + 10;
      for (const [ya, yb] of [[cy - 7, cy - 3], [cy + 2, cy + 6]]) {
        g.walls(gx0, ya, CZ - 12, gx1, yb, CZ - 1, mat.stone);
        g.box(gx0 + 1, ya + 1, CZ - 8, gx1 - 1, yb - 1, CZ - 8, mat.floor);
        g.box(gx0, ya, CZ - 12, gx1, yb, CZ - 12, mat.dark);
        for (let y = ya; y <= yb; y++) for (let x = gx0; x <= gx1; x++) if ((x === gx0 || x === gx1 || y === ya || y === yb) && ((x + y) & 1)) g.set(x, y, CZ - 13, mat.stone);
        const wy = ya < cy ? ya : yb;                                   // in from the wall walk
        g.box(gx0 + 1, wy, CZ - 11, gx0 + 2, wy, CZ - 9, 0);
        g.box(gx1, ya + 2, CZ - 11, gx1, ya + 2, CZ - 10, 0);          // arrow slits
      }
      g.box(x1 + 1, cy - 2, 0, gx1, cy + 1, CZ - 1, 0);                // the passage
      g.box(x1 + 1, cy - 2, CZ, gx1 + 2, cy + 1, CZ, mat.gravel);

      ctx.stage('bridges');
      // stone bridges at bank level across the river (the main one at the middle), piers below
      for (const by of bridges) {
        const wood = by !== C;
        for (let x = C - 20; x < C; x++) {
          for (let y = by - 2; y <= by + 2; y++) {
            const t = g.topOf(x, y);
            if (t < WATER - BANK) continue;   // over the bank already
            g.fill(x, y, WATER - BANK, WATER - BANK, wood ? mat.wood : mat.bridge);
            if (Math.abs(y - by) === 2) g.set(x, y, WATER - BANK - 1, wood ? mat.wood : mat.bridge);
            if (!wood && (C - x) % 6 === 2) g.fill(x, y, WATER - BANK, WATER - 1, mat.bridge);
          }
        }
      }
      // trees outside the castle
      g.updateTop();
      g.reserve(x0 - 20, y0 - 20, Math.min(C - 1, x1 + 20), y1 + 20);
      for (const by of bridges) g.reserve(C - 30, by - 4, C - 1, by + 4);
      g.reserve(x1, cy - 4, C - 1, cy + 4);
      M.flora.scatter(ctx, {
        tries: Math.round(R * R / 140), grove: ctx.noise('groves'), thr: 0.05, onto: [m.grass], zMin: 20, zMax: 59,
        area: [Math.max(4, C - R), Math.max(4, C - R), C - 12, Math.min(W - 5, C + R - 1)],
        plant: (x, y, z, rr) => (rr() < 0.2 ? M.flora.bush : M.flora.broadleaf)(g, m, x, y, z, rr),
      });

      // mirror the west half onto the east
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < C; x++) {
          const s = ((y << 9) | x) << 6;
          v.copyWithin(((y << 9) | (W - 1 - x)) << 6, s, s + 64);
        }
      }
      g.res.fill(0);
      for (const s of spawns.slice(0, 2)) g.reserve(s[0] - 4, s[1] - 4, s[2] + 4, s[3] + 4);
      if (ctx.teams > 2) {   // north and south: open ground across the valley
        for (const s of spawns.slice(2)) M.clearZone(g, s, WATER - BANK - 1, m.grass, m.dirt);
      }
      ctx.routeFill = m.rock;
    },
  };
})();
