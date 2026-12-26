// Western town: desert with striped mesas (some with ramps up), a main street from the west team
// area to the east one, false-front wooden buildings with boardwalks and awnings, a saloon with a
// balcony, a church with a steeple, a water tower, a corral, and cacti.
'use strict';

(() => {
  const M = self.MAPGEN;
  const { W, WATER, C } = M, N = W * W;
  const GE = 6, GZ = WATER - GE;   // town ground: 6 blocks above the water

  M.types.western = {
    build(ctx) {
      ctx.stage('desert');
      const R = ctx.R, g = ctx.grid, P = ctx.pal, r = ctx.rng.fork('western'), v = g.vox, m = ctx.m;
      const mat = {
        sand: P.add('desert', [214, 184, 130], { jit: 10, pat: 'mottle', rgb2: [200, 166, 112], scale: 20 }),
        sandDeep: P.add('desertDeep', [190, 156, 104], { jit: 10 }),
        road: P.add('road', [152, 114, 76], { jit: 10 }),
        mesaTop: P.add('mesaTop', [170, 108, 70], { jit: 10 }),
        cliff: P.add('strata', [180, 96, 60], { jit: 8, pat: 'strata', scale: 2, bands: [[178, 92, 58], [206, 130, 82], [156, 74, 50], [214, 162, 112], [190, 108, 66]] }),
        board: P.add('boardwalk', [140, 102, 64], { kind: 'struct', pat: 'planks', jit: 6 }),
        roof: P.add('shingle', [96, 70, 50], { kind: 'struct', jit: 8 }),
        post: P.add('post', [100, 72, 46], { kind: 'struct', jit: 6 }),
        woods: [[156, 114, 72], [124, 88, 58], [172, 136, 94], [176, 72, 52], [92, 112, 132], [210, 202, 186]]
          .map((c, i) => P.add('wood' + i, c, { kind: 'struct', pat: 'planks', jit: 6 })),
        white: P.add('chapel', [226, 222, 212], { kind: 'struct', pat: 'planks', jit: 4 }),
        tank: P.add('tank', [120, 92, 64], { kind: 'struct', pat: 'planks', jit: 6 }),
        metal: P.add('metal', [90, 92, 96], { kind: 'struct', jit: 6 }),
        cactus: P.add('cactus', [72, 130, 62], { kind: 'trunk', jit: 10 }),
      };
      const town = Math.max(40, Math.min(150, R - 28 - ctx.box[0]));   // the town runs from C - town to C + town, clear of the team areas
      const spawns = ctx.spawns = M.spawnRects(R, ctx.box, 12);
      const used = spawns.slice(0, ctx.teams > 2 ? 4 : 2);

      // elevation: low dunes, the town and the team areas flat, mesas, sea beyond the edge
      const nz = ctx.noise('dunes'), sh = ctx.noise('mesas'), E = new Float32Array(N).fill(-4);
      const flatW = (x, y) => {   // 1 where the ground must be flat (town, street, team areas)
        let d = Math.max(Math.abs(x - C) - town - 6, Math.abs(y - C) - 34);
        if (Math.abs(y - C) < 12) d = Math.min(d, Math.abs(y - C) - 9);
        for (const s of used) d = Math.min(d, Math.max(s[0] - 8 - x, x - s[2] - 8, s[1] - 8 - y, y - s[3] - 8));
        return 1 - M.smooth(0, 12, d);
      };
      for (let y = Math.max(0, C - R); y < Math.min(W, C + R); y++) {
        for (let x = Math.max(0, C - R); x < Math.min(W, C + R); x++) {
          let e = GE + nz.fbm(x / 60, y / 60, 3) * 2.5 + 0.5;
          if (R < 256) {
            const d = Math.pow(Math.abs(x - C) ** 4 + Math.abs(y - C) ** 4, 0.25) + nz.fbm(x / 40, y / 40, 2) * 6;
            e = Math.min(e, (R - 6 - d) * 0.6);
          }
          const f = flatW(x, y);   // (after the coast, so a team area near it stays dry)
          E[(y << 9) | x] = e * (1 - f) + GE * f;
        }
      }
      const mesas = [];
      const free = (x, y, rad) => Math.abs(x - C) > town + rad + 12 || Math.abs(y - C) > 40 + rad
        ? !used.some((s) => x + rad + 14 > s[0] && x - rad - 14 < s[2] && y + rad + 14 > s[1] && y - rad - 14 < s[3]) : false;
      for (let i = 0; i < 80 && mesas.length < 2 + R / 40; i++) {
        const rad = 12 + r() * (R / 8), x = C - R + rad + 10 + r() * (2 * R - 2 * rad - 20), y = C - R + rad + 10 + r() * (2 * R - 2 * rad - 20);
        if (!free(x, y, rad * 1.3) || mesas.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + rad + 16)) continue;
        mesas.push({ x, y, r: rad, h: 10 + r.int(10) });
      }
      for (const o of mesas) {
        const k = Math.ceil(o.r * 1.4);
        for (let y = Math.round(o.y - k); y <= o.y + k; y++) {
          for (let x = Math.round(o.x - k); x <= o.x + k; x++) {
            const f = 1 - (Math.hypot(x - o.x, y - o.y) + sh.fbm(x / 18, y / 18, 3) * o.r * 0.35) / o.r, c = (y << 9) | x;
            if (f > 0) E[c] = Math.max(E[c], GE + o.h * M.smooth(0, 0.12, f));
          }
        }
        if (r() < 0.6) {   // a ramp up from the side facing the street: 1 up for every 2 along
          const dir = o.y < C ? 1 : -1;
          let y = Math.round(o.y);
          while (E[(y << 9) | Math.round(o.x)] >= GE + o.h - 0.5 && Math.abs(y - o.y) < o.r * 1.5) y += dir;
          for (let k2 = 0; k2 <= o.h * 2; k2++) {
            const e = GE + o.h - k2 / 2, yy = y + dir * k2;
            for (let w = -2; w <= 2; w++) { const c = (yy << 9) | (Math.round(o.x) + w); E[c] = Math.max(E[c], Math.floor(e)); }
          }
        }
      }
      // columns
      const H = new Int8Array(N);
      for (let c = 0; c < N; c++) H[c] = M.clamp(Math.round(E[c]), -1, 40);
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < W; x++) {
          const c = (y << 9) | x, b = c << 6, e = H[c];
          if (e <= 0) { v[b + WATER] = m.liquid; continue; }
          let s = 0;
          for (const d of [-1, 1, -W, W]) { const n = c + d; if (n >= 0 && n < N) s = Math.max(s, Math.abs(H[n] - e)); }
          const z = WATER - e, mesa = e > GE + 3;
          v[b + z] = s >= 3 ? mat.cliff : mesa ? mat.mesaTop : mat.sand;
          v.fill(mesa ? mat.cliff : mat.sandDeep, b + z + 1, b + WATER);
          v[b + WATER] = m.deep;
        }
      }
      // the main street, west to east
      for (let y = C - 8; y <= C + 7; y++) for (let x = Math.max(0, C - R + 6); x <= Math.min(W - 1, C + R - 7); x++) if (H[(y << 9) | x] === GE) v[(((y << 9) | x) << 6) + GZ] = mat.road;
      for (const s of used) g.reserve(s[0] - 4, s[1] - 4, s[2] + 4, s[3] + 4);
      g.reserve(C - R, C - 8, C + R, C + 7);
      g.updateTop();

      ctx.stage('town');
      // a wooden building facing the street (side: -1 north of it, 1 south), with a false front
      // and a boardwalk; floors: 1 or 2
      function building(x0, x1, side, depth, floors, wall, opts = {}) {
        const yf = side < 0 ? C - 12 : C + 11, yb = yf + side * (depth - 1);   // front and back walls
        const y0 = Math.min(yf, yb), y1 = Math.max(yf, yb), roofZ = GZ - 4 * floors - (opts.tall || 0);
        g.walls(x0, y0, roofZ, x1, y1, GZ - 1, wall);
        g.box(x0 + 1, y0 + 1, roofZ, x1 - 1, y1 - 1, roofZ, mat.roof);
        if (floors > 1 && !opts.tall) g.box(x0 + 1, y0 + 1, GZ - 4, x1 - 1, y1 - 1, GZ - 4, mat.board);
        // the false front: taller than the roof, a raised middle
        const mx = (x0 + x1) >> 1;
        g.box(x0, yf, roofZ - 3, x1, yf, roofZ - 1, wall);
        g.box(mx - 2, yf, roofZ - 4, mx + 2, yf, roofZ - 4, wall);
        // a door, windows, a back door
        g.box(mx - 1, yf, GZ - 3, mx, yf, GZ - 1, 0);
        g.box(mx - 1, yb, GZ - 3, mx, yb, GZ - 1, 0);
        for (let k = 0; k < floors; k++) {
          const zf = GZ - 4 * k;
          for (let x = x0 + 2; x <= x1 - 3; x += 4) if (Math.abs(x - mx) > 2 || k) g.box(x, yf, zf - 3, x + 1, yf, zf - 2, 0);
          for (let y = y0 + 2; y <= y1 - 3; y += 4) { g.box(x0, y, zf - 3, x0, y + 1, zf - 2, 0); g.box(x1, y, zf - 3, x1, y + 1, zf - 2, 0); }
        }
        if (floors > 1 && !opts.tall) {   // stairs against a side wall, and a hole above them
          for (let j = 1; j <= 3; j++) {
            const y = yb - side * (1 + j);
            g.box(x0 + 1, y, GZ - j, x0 + 2, y, GZ - 1, mat.board);
            g.box(x0 + 1, y, GZ - 4, x0 + 2, y, GZ - 4, 0);
          }
        }
        // boardwalk (1 up from the street), posts and an awning or a balcony
        const ya = yf - side, yo = yf - side * 3;
        g.box(x0 - 1, Math.min(ya, yo), GZ - 1, x1 + 1, Math.max(ya, yo), GZ - 1, mat.board);
        if (opts.noAwning) return;
        for (let x = x0 - 1; x <= x1 + 1; x += 4) g.box(x, yo, GZ - 4, x, yo, GZ - 2, mat.post);
        g.box(x1 + 1, yo, GZ - 4, x1 + 1, yo, GZ - 2, mat.post);
        g.box(x0 - 1, Math.min(ya, yo), GZ - 5, x1 + 1, Math.max(ya, yo), GZ - 5, mat.board);
        if (opts.balcony) {
          g.box(x0 - 1, yo, GZ - 6, x1 + 1, yo, GZ - 6, mat.post);
          g.box(mx - 1, yf, GZ - 8, mx, yf, GZ - 6, 0);   // a door onto it
        }
      }
      function church(cx, side) {
        const yf = side < 0 ? C - 14 : C + 13, depth = 22, yb = yf + side * (depth - 1);
        const x0 = cx - 6, x1 = cx + 6, y0 = Math.min(yf, yb), y1 = Math.max(yf, yb);
        g.walls(x0, y0, GZ - 8, x1, y1, GZ - 1, mat.white);
        for (let i = 0; i <= 6; i++) g.box(x0 + i, y0, GZ - 9 - i, x1 - i, y1, GZ - 9 - i, mat.roof);   // a stepped gable roof
        for (let y = y0 + 3; y <= y1 - 3; y += 4) { g.box(x0, y, GZ - 6, x0, y, GZ - 3, 0); g.box(x1, y, GZ - 6, x1, y, GZ - 3, 0); }
        // the steeple over the door: hollow, open belfry, a pointed cap and a cross
        const sy0 = side < 0 ? yf - 4 : yf + 1, sy1 = sy0 + 3;
        g.walls(cx - 2, sy0, GZ - 22, cx + 1, sy1, GZ - 1, mat.white);
        const far = side < 0 ? sy0 : sy1;   // a door through the steeple into the church
        g.box(cx - 1, Math.min(yf, far), GZ - 3, cx, Math.max(yf, far), GZ - 1, 0);
        g.box(cx - 2, sy0 + 1, GZ - 21, cx + 1, sy1 - 1, GZ - 19, 0);
        g.box(cx - 1, sy0, GZ - 21, cx, sy1, GZ - 19, 0);
        g.box(cx - 2, sy0, GZ - 23, cx + 1, sy1, GZ - 23, mat.roof);
        g.box(cx - 1, sy0 + 1, GZ - 25, cx, sy1 - 1, GZ - 24, mat.roof);
        g.box(cx - 1, sy0 + 1, GZ - 28, cx - 1, sy0 + 1, GZ - 26, mat.metal);
        g.set(cx - 2, sy0 + 1, GZ - 27, mat.metal); g.set(cx, sy0 + 1, GZ - 27, mat.metal);
      }
      function waterTower(cx, cy) {
        for (const [a, b] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) g.box(cx + a, cy + b, GZ - 10, cx + a, cy + b, GZ - 1, mat.post);
        for (let y = cy - 5; y <= cy + 5; y++) {
          for (let x = cx - 5; x <= cx + 5; x++) {
            const d = (x - cx) ** 2 + (y - cy) ** 2;
            if (d <= 20.5) g.box(x, y, GZ - 16, x, y, GZ - 11, mat.tank);
            if (d <= 12) g.set(x, y, GZ - 17, mat.roof);
            if (d <= 4) g.set(x, y, GZ - 18, mat.roof);
          }
        }
      }
      function corral(x0, y0, x1, y1) {
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) v[(((y << 9) | x) << 6) + GZ] = mat.road;
        const gate = (x0 + x1) >> 1;
        for (let x = x0; x <= x1; x++) {
          for (const y of [y0, y1]) {
            if (y === (y0 < C ? y1 : y0) && Math.abs(x - gate) < 2) continue;
            g.set(x, y, GZ - 2, mat.post);
            if ((x - x0) % 3 === 0) g.set(x, y, GZ - 1, mat.post);
          }
        }
        for (let y = y0; y <= y1; y++) for (const x of [x0, x1]) { g.set(x, y, GZ - 2, mat.post); if ((y - y0) % 3 === 0) g.set(x, y, GZ - 1, mat.post); }
        // a water trough
        g.box(x0 + 2, y0 + 2, GZ - 1, x0 + 5, y0 + 3, GZ - 1, mat.woods[1]);
        g.box(x0 + 3, y0 + 2, GZ - 1, x0 + 4, y0 + 3, GZ - 1, m.liquid);
      }

      // lots along both sides; the saloon near the middle on the north side, the church at the
      // west end on the south side
      const specials = { saloon: false, church: false };
      for (const side of [-1, 1]) {
        let x = C - town;
        while (x < C + town - 10) {
          const w = 10 + r.int(7);
          if (x + w > C + town) break;
          if (side < 0 && !specials.saloon && x + w > C - 10 && x < C + 10) {
            building(x, x + 19, side, 18, 2, r.pick(mat.woods), { balcony: true });
            specials.saloon = true;
            x += 20 + 2 + r.int(4);
            continue;
          }
          if (side > 0 && !specials.church && x > C - town + 10) {
            church(x + 7, side);
            specials.church = true;
            x += 16 + 3 + r.int(4);
            continue;
          }
          if (r() < 0.85) building(x, x + w - 1, side, 12 + r.int(8), r() < 0.3 ? 2 : 1, r.pick(mat.woods));
          x += w + 2 + r.int(5);
        }
      }
      waterTower(C + Math.round(town * 0.4), C - 44);
      corral(C - Math.round(town * 0.5) - 10, C + 38, C - Math.round(town * 0.5) + 10, C + 52);

      ctx.stage('cacti');
      g.updateTop();
      M.flora.scatter(ctx, {
        tries: Math.round(R * R / 90), onto: [mat.sand], zMin: GZ - 4, zMax: GZ + 3, gap: 4,
        area: [C - R + 8, C - R + 8, C + R - 9, C + R - 9].map((q) => M.clamp(q, 4, W - 5)),
        plant: (x, y, z, rr) => { if (Math.abs(y - C) > 40 || Math.abs(x - C) > town + 10) M.flora.cactus(g, mat, x, y, z, rr); },
      });
      ctx.fog = [236, 214, 178];
      ctx.routeFill = mat.sandDeep;
    },
  };
})();
