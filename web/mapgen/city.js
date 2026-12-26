// City: a street grid with hollow buildings (a floor every 4 blocks, windows, doors, stairs up to
// a roof with a parapet), some ruined lots with rubble, small parks and parking, and car-sized
// cover in the streets. The team areas are open plazas. The sea is beyond the waterfront.
'use strict';

(() => {
  const M = self.MAPGEN;
  const { W, WATER, C } = M;
  const GZ = 56;               // street level (top z)
  const PITCH = 48, HALF = 5;  // a street every 48 blocks, 10 wide

  M.types.city = {
    build(ctx) {
      ctx.stage('streets');
      const R = ctx.R, g = ctx.grid, P = ctx.pal, r = ctx.rng.fork('city'), m = ctx.m, v = g.vox;
      const mat = {
        asphalt: P.add('asphalt', [62, 62, 66], { jit: 8 }),
        line: P.add('roadline', [214, 186, 70], { jit: 6 }),
        walk: P.add('pavement', [152, 150, 144], { jit: 6 }),
        tiles: P.add('plaza', [178, 166, 146], { jit: 6, pat: 'brick', rgb2: [150, 140, 124] }),
        slab: P.add('slab', [128, 126, 122], { kind: 'struct', jit: 6 }),
        roof: P.add('roof', [76, 76, 80], { kind: 'struct', jit: 6 }),
        rubble: P.add('rubble', [124, 118, 110], { kind: 'struct', jit: 16 }),
        walls: [
          P.add('brick', [150, 72, 54], { kind: 'struct', jit: 10, pat: 'brick', rgb2: [186, 176, 160] }),
          P.add('concrete', [176, 172, 162], { kind: 'struct', jit: 6 }),
          P.add('sandstone', [196, 170, 124], { kind: 'struct', jit: 8 }),
          P.add('bluegrey', [104, 116, 132], { kind: 'struct', jit: 6 }),
          P.add('darkbrick', [96, 56, 48], { kind: 'struct', jit: 10, pat: 'brick', rgb2: [150, 140, 128] }),
        ],
        cars: [[178, 34, 30], [36, 74, 150], [226, 226, 220], [40, 40, 44], [214, 170, 40], [52, 120, 70]].map((c, i) => P.add('car' + i, c, { kind: 'struct', jit: 4 })),
        glass: P.add('carglass', [70, 90, 104], { kind: 'struct', jit: 4 }),
      };
      const lo = C - R, hi = C + R - 1;
      const spawns = ctx.spawns = M.spawnRects(R, ctx.box, 10);
      // ground: paving over earth inside the extent, sea outside
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < W; x++) {
          const c = (y << 9) | x, b = c << 6;
          if (x < lo || x > hi || y < lo || y > hi) { v[b + WATER] = m.liquid; continue; }
          v[b + GZ] = mat.walk;
          v.fill(m.dirt, b + GZ + 1, b + WATER);
          v[b + WATER] = m.deep;
        }
      }
      const street = (x) => (((x - C + HALF) % PITCH) + PITCH) % PITCH < HALF * 2;
      for (let y = lo; y <= hi; y++) {
        for (let x = lo; x <= hi; x++) {
          const sx = street(x), sy = street(y), edge = x < lo + 7 || x > hi - 7 || y < lo + 7 || y > hi - 7;
          if (!sx && !sy && !edge) continue;
          let mm = mat.asphalt;
          // dashed centre lines (not across junctions)
          if (sx && !sy && x - C === Math.round((x - C) / PITCH) * PITCH && ((y >> 2) & 1)) mm = mat.line;
          if (sy && !sx && y - C === Math.round((y - C) / PITCH) * PITCH && ((x >> 2) & 1)) mm = mat.line;
          v[(((y << 9) | x) << 6) + GZ] = mm;
        }
      }
      // plazas round the team areas in use
      const zones = spawns.slice(0, ctx.teams > 2 ? 4 : 2).map((s) => [s[0] - 6, s[1] - 6, s[2] + 6, s[3] + 6]);
      const hits = (x0, y0, x1, y1) => zones.some((z) => x0 <= z[2] && x1 >= z[0] && y0 <= z[3] && y1 >= z[1]);
      for (const z of zones) {
        for (let y = z[1]; y <= z[3]; y++) for (let x = z[0]; x <= z[2]; x++) v[(((y << 9) | x) << 6) + GZ] = mat.tiles;
      }
      for (const s of spawns.slice(0, zones.length)) g.reserve(s[0] - 4, s[1] - 4, s[2] + 4, s[3] + 4);

      ctx.stage('buildings');
      const blocks = [];
      for (let k = -6; k <= 6; k++) {
        for (let j = -6; j <= 6; j++) {
          const x0 = Math.max(C + k * PITCH + HALF, lo + 7), x1 = Math.min(C + (k + 1) * PITCH - HALF - 1, hi - 7);
          const y0 = Math.max(C + j * PITCH + HALF, lo + 7), y1 = Math.min(C + (j + 1) * PITCH - HALF - 1, hi - 7);
          if (x1 - x0 < 10 || y1 - y0 < 10) continue;
          blocks.push([x0, y0, x1, y1]);
        }
      }
      for (const [x0, y0, x1, y1] of blocks) {
        if (hits(x0, y0, x1, y1)) {   // a plaza block: paving, trees round the edge
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) v[(((y << 9) | x) << 6) + GZ] = mat.tiles;
          for (let i = 0; i < 6; i++) {
            const x = x0 + 2 + r.int(x1 - x0 - 3), y = y0 + 2 + r.int(y1 - y0 - 3);
            if (!g.near(x, y, 4)) M.flora.broadleaf(g, m, x, y, GZ, r);
          }
          continue;
        }
        // lots: one, two or four
        const lots = [], w = x1 - x0, h = y1 - y0, split = r();
        if (split < 0.25 || w < 26 || h < 26) lots.push([x0, y0, x1, y1]);
        else if (split < 0.5) { const mx = (x0 + x1) >> 1; lots.push([x0, y0, mx - 1, y1], [mx + 1, y0, x1, y1]); }
        else if (split < 0.65) { const my = (y0 + y1) >> 1; lots.push([x0, y0, x1, my - 1], [x0, my + 1, x1, y1]); }
        else {
          const mx = (x0 + x1) >> 1, my = (y0 + y1) >> 1;
          lots.push([x0, y0, mx - 1, my - 1], [mx + 1, y0, x1, my - 1], [x0, my + 1, mx - 1, y1], [mx + 1, my + 1, x1, y1]);
        }
        for (const lot of lots) {
          const kind = r();
          const dist = Math.max(Math.abs((lot[0] + lot[2]) / 2 - C), Math.abs((lot[1] + lot[3]) / 2 - C)) / Math.max(R, 1);
          if (kind < 0.64) building(lot, false, dist);
          else if (kind < 0.8) building(lot, true, dist);
          else if (kind < 0.9) park(lot);
          else parking(lot);
        }
      }

      function building(lot, ruined, dist) {
        const x0 = lot[0] + 2, y0 = lot[1] + 2, x1 = lot[2] - 2, y1 = lot[3] - 2;
        if (x1 - x0 < 9 || y1 - y0 < 9) { park(lot); return; }
        const floors = M.clamp(2 + Math.round(5 * (1 - dist)) + r.int(3) - (ruined ? 1 : 0), 2, 9);
        const wall = r.pick(mat.walls), roofZ = GZ - floors * 4;
        g.walls(x0, y0, roofZ, x1, y1, GZ - 1, wall);
        for (let k = 1; k <= floors; k++) g.box(x0 + 1, y0 + 1, GZ - 4 * k, x1 - 1, y1 - 1, GZ - 4 * k, k === floors ? mat.roof : mat.slab);
        g.walls(x0, y0, roofZ - 1, x1, y1, roofZ - 1, wall);   // parapet
        // windows: 2 wide, 2 high, every 4 along each wall on every floor
        for (let k = 0; k < floors; k++) {
          const zf = GZ - 4 * k;
          for (let x = x0 + 2; x + 1 <= x1 - 2; x += 4) {
            for (const y of [y0, y1]) { g.box(x, y, zf - 3, x + 1, y, zf - 2, 0); }
          }
          for (let y = y0 + 2; y + 1 <= y1 - 2; y += 4) {
            for (const x of [x0, x1]) { g.box(x, y, zf - 3, x, y + 1, zf - 2, 0); }
          }
        }
        // a door in the middle of each side
        const mx = (x0 + x1) >> 1, my = (y0 + y1) >> 1;
        g.box(mx - 1, y0, GZ - 3, mx, y0, GZ - 1, 0); g.box(mx - 1, y1, GZ - 3, mx, y1, GZ - 1, 0);
        g.box(x0, my - 1, GZ - 3, x0, my, GZ - 1, 0); g.box(x1, my - 1, GZ - 3, x1, my, GZ - 1, 0);
        // stairs: 3 steps and the next floor, against the north wall on even floors and the south
        // wall on odd ones, with a hole in the floor above each flight
        for (let k = 0; k < floors; k++) {
          const zf = GZ - 4 * k, even = !(k & 1), sx = even ? x0 + 2 : x1 - 2, dir = even ? 1 : -1;
          const ya = even ? y0 + 1 : y1 - 2;
          for (let j = 1; j <= 3; j++) {
            g.box(sx + dir * j, ya, zf - j, sx + dir * j, ya + 1, zf - 1, mat.slab);
            g.box(sx + dir * j, ya, zf - 4, sx + dir * j, ya + 1, zf - 4, 0);
          }
          g.box(sx, ya, zf - 4, sx, ya + 1, zf - 4, 0);
        }
        if (!ruined) return;
        // ruins: a jagged top, blast holes, rubble round about
        const nz = ctx.noise('ruin' + x0 + ',' + y0);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const keep = GZ - 2 - Math.floor((nz.fbm(x / 7, y / 7, 2) * 0.5 + 0.5) * floors * 4 * 0.9);
            if (keep > roofZ - 1) g.fill(x, y, roofZ - 1, Math.min(keep, GZ - 1), 0);
          }
        }
        for (let i = 0; i < 2 + r.int(3); i++) {
          const cx = x0 + r.int(x1 - x0 + 1), cy = y0 + r.int(y1 - y0 + 1), cz = GZ - 2 - r.int(floors * 4), rad = 3 + r.int(4);
          for (let z = cz - rad; z <= Math.min(GZ - 1, cz + rad); z++) {
            for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) {
              if ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 <= rad * rad) g.set(x, y, z, 0);
            }
          }
        }
        rubble(lot, 6 + r.int(6));
      }
      function rubble(lot, n) {
        for (let i = 0; i < n; i++) {
          const cx = lot[0] + r.int(lot[2] - lot[0] + 1), cy = lot[1] + r.int(lot[3] - lot[1] + 1), h = 1 + r.int(3);
          for (let y = cy - h; y <= cy + h; y++) {
            for (let x = cx - h; x <= cx + h; x++) {
              const d = h - Math.max(Math.abs(x - cx), Math.abs(y - cy)) + (r() < 0.4 ? 1 : 0);
              const c = (y << 9) | x;
              if (d <= 0 || x < lo || y < lo || x > hi || y > hi || g.res[c]) continue;
              let z = GZ - 1;
              while (z > GZ - 12 && g.get(x, y, z)) z--;   // on the ground or a pile
              for (let k = 0; k < d; k++) g.put(x, y, z - k, mat.rubble);
            }
          }
        }
      }
      function park(lot) {
        for (let y = lot[1] + 1; y <= lot[3] - 1; y++) for (let x = lot[0] + 1; x <= lot[2] - 1; x++) v[(((y << 9) | x) << 6) + GZ] = m.grass;
        for (let i = 0; i < 2 + r.int(4); i++) {
          const x = lot[0] + 3 + r.int(Math.max(1, lot[2] - lot[0] - 5)), y = lot[1] + 3 + r.int(Math.max(1, lot[3] - lot[1] - 5));
          if (!g.near(x, y, 4) && !g.get(x, y, GZ - 1)) (r() < 0.3 ? M.flora.bush : M.flora.broadleaf)(g, m, x, y, GZ, r);
        }
      }
      function car(x, y, along) {   // along: true = facing x
        const body = r.pick(mat.cars), lx = along ? 4 : 2, ly = along ? 2 : 4;
        for (let b = 0; b < ly; b++) for (let a = 0; a < lx; a++) if (g.get(x + a, y + b, GZ - 1)) return;
        g.box(x, y, GZ - 1, x + lx - 1, y + ly - 1, GZ - 1, body);
        if (along) g.box(x + 1, y, GZ - 2, x + 2, y + 1, GZ - 2, mat.glass);
        else g.box(x, y + 1, GZ - 2, x + 1, y + 2, GZ - 2, mat.glass);
      }
      function parking(lot) {
        for (let y = lot[1] + 1; y <= lot[3] - 1; y++) {
          for (let x = lot[0] + 1; x <= lot[2] - 1; x++) v[(((y << 9) | x) << 6) + GZ] = (x - lot[0]) % 4 === 0 && (y - lot[1]) % 9 < 4 ? mat.line : mat.asphalt;
        }
        for (let y = lot[1] + 2; y + 4 <= lot[3] - 1; y += 9) {
          for (let x = lot[0] + 2; x + 2 <= lot[2] - 1; x += 4) if (r() < 0.55) car(x, y, false);
        }
      }
      // cars parked along the kerbs, leaving the middle of the street clear
      ctx.stage('cars');
      for (let i = 0; i < Math.round((R * R) / 600); i++) {
        const k = r.irange(-5, 5) * PITCH + C, t = lo + 8 + r.int(Math.max(1, hi - lo - 16)), side = r() < 0.5 ? -HALF : HALF - 2;
        const vertical = r() < 0.5, x = vertical ? k + side : t, y = vertical ? t : k + side;
        if (x < lo + 2 || y < lo + 2 || x > hi - 5 || y > hi - 5 || street(vertical ? y : x) || g.near(x, y, 2)) continue;
        car(x, y, !vertical);
      }
    },
  };
})();
