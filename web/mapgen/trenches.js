// Trenches: two mirrored trench systems of the 1914-18 kind. Each side has a sunken support trench
// that is the team's spawn area, zig-zag communication trenches forward to a crenellated fire
// trench (duckboards, a fire step, a sandbag parapet with gaps to climb out, dugouts in the rear
// wall), and between the two lines a cratered no man's land with flooded craters, low rows of
// barbed wire with gaps, splintered dead trees and a ruined farmhouse in the middle.
'use strict';

(() => {
  const M = self.MAPGEN;
  const { W, WATER, C } = M, N = W * W;
  const GZ = 55;          // ground (top z)
  const FLOOR = 58;       // trench floors: 3 below the ground

  M.types.trenches = {
    build(ctx) {
      ctx.stage('trench lines');
      const R = ctx.R, g = ctx.grid, P = ctx.pal, r = ctx.rng.fork('trenches'), v = g.vox, m = ctx.m;
      const mat = {
        mud: P.add('mud', [98, 80, 58], { jit: 10, pat: 'mottle', rgb2: [84, 68, 50], scale: 10 }),
        churned: P.add('churned', [80, 66, 50], { jit: 14, pat: 'mottle', rgb2: [104, 88, 66], scale: 4 }),
        turf: P.add('turf', [86, 100, 54], { jit: 10, pat: 'mottle', rgb2: [100, 96, 60], scale: 18 }),
        earth: P.add('earth', [92, 72, 52], { jit: 10 }),
        clay: P.add('clay', [112, 104, 96], { jit: 10 }),
        duck: P.add('duckboard', [126, 98, 66], { kind: 'struct', pat: 'planks', jit: 8 }),
        revet: P.add('revetment', [110, 86, 58], { kind: 'struct', pat: 'planks', jit: 8 }),
        bag: P.add('sandbag', [170, 150, 108], { kind: 'struct', jit: 12, pat: 'brick', rgb2: [140, 122, 88] }),
        wire: P.add('wire', [104, 66, 44], { kind: 'struct', jit: 18 }),
        stone: P.add('fieldstone', [150, 144, 132], { kind: 'struct', jit: 18, pat: 'brick', rgb2: [120, 114, 104] }),
        pool: P.add('pool', [74, 86, 72], { kind: 'liquid', jit: 8 }),
        dead: P.add('deadwood', [70, 60, 50], { kind: 'trunk', jit: 10 }),
      };
      const spawns = ctx.spawns = M.spawnRects(R, ctx.box, 16);
      const box = spawns[0], lo = Math.max(0, C - R), hi = Math.min(W - 1, C + R - 1);
      const gapF = { small: 22, medium: 28, large: 32, huge: 36 }[ctx.size];
      const xf = box[2] + gapF;                         // the fire trench (west side)
      const nml0 = xf + 9;                              // no man's land starts
      // with 3 or 4 teams the north and south areas sit across the middle: shorter fire trenches
      const yA = ctx.teams > 2 ? spawns[2][3] + 10 : lo + 14, yB = ctx.teams > 2 ? spawns[3][1] - 10 : hi - 14;

      // ground (the west half; mirrored at the end)
      const nz = ctx.noise('mud'), cr = ctx.noise('craters');
      const E = new Float32Array(N);   // depth below GZ (+) or height above (-), west half
      const craters = [];
      for (let i = 0; i < 400 && craters.length < R * 0.5; i++) {
        const cx = nml0 + 3 + r() * (C - nml0 - 6), cy = yA + r() * (yB - yA), rad = 3 + r() * 5;
        if (cx > C - 3 - rad && Math.abs(cy - C) < 12 + rad) continue;   // the farmhouse
        craters.push({ x: cx, y: cy, r: rad, d: Math.min(4, rad * 0.7), wet: r() < 0.3 });
      }
      for (const k of craters) {
        for (let y = Math.floor(k.y - k.r - 1); y <= k.y + k.r + 1; y++) {
          for (let x = Math.floor(k.x - k.r - 1); x <= Math.min(C - 1, k.x + k.r + 1); x++) {
            const d = Math.hypot(x - k.x, y - k.y) / k.r, c = (y << 9) | x;
            if (d < 1) E[c] = Math.max(E[c], k.d * (1 - d * d));
            else if (d < 1.3 && E[c] <= 0) E[c] = Math.min(E[c], -0.6);   // a thrown-up rim
          }
        }
      }
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < C; x++) {
          const c = (y << 9) | x, b = c << 6;
          const edge = Math.pow(Math.abs(x - C) ** 4 + Math.abs(y - C) ** 4, 0.25) + nz.fbm(x / 40, y / 40, 2) * 6;
          if (R < 256 && edge > R - 4) { v[b + WATER] = m.liquid; continue; }
          const inNml = x >= nml0;
          let z = GZ + Math.round(E[c] + (inNml ? nz.fbm(x / 14, y / 14, 2) * 0.8 : 0));
          if (R < 256 && edge > R - 12) z = Math.max(z, GZ + Math.round((edge - (R - 12)) * 0.8));
          z = Math.min(z, WATER - 1);
          v[b + z] = inNml ? mat.churned : x > box[2] ? mat.mud : mat.turf;
          v.fill(mat.earth, b + z + 1, b + Math.min(WATER, z + 5));
          if (z + 5 < WATER) v.fill(mat.clay, b + z + 5, b + WATER);
          v[b + WATER] = m.deep;
        }
      }
      // flooded craters: muddy water over the deepest part
      for (const k of craters) {
        if (!k.wet || k.d < 2.5) continue;
        for (let y = Math.floor(k.y - k.r); y <= k.y + k.r; y++) {
          for (let x = Math.floor(k.x - k.r); x <= Math.min(C - 1, k.x + k.r); x++) {
            const t = g.topOf(x, y);
            if (t >= GZ + 2) for (let z = GZ + 2; z < t; z++) g.set(x, y, z, mat.pool);
          }
        }
      }

      // dig a column down to a floor (not at sea; the team area keeps its plain floor)
      const cut = (x, y, floor, fm) => {
        if (x < 0 || x >= C || g.topOf(x, y) > GZ + 6) return;
        if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) fm = mat.mud;
        g.fill(x, y, 0, floor - 1, 0);
        g.set(x, y, floor, fm);
      };

      // the support trench: the team area, sunken 3 with plank walls
      for (let y = box[1] - 1; y <= box[3] + 1; y++) {
        for (let x = box[0] - 1; x <= box[2] + 1; x++) {
          if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) g.fill(x, y, GZ, FLOOR, mat.revet);
          else cut(x, y, FLOOR, mat.mud);
        }
      }
      // a dugout or two in its back wall
      for (const dy of [-0.25, 0.25]) {
        const y = Math.round((box[1] + box[3]) / 2 + dy * (box[3] - box[1])), x = box[0] - 1;
        g.box(x - 5, y - 2, FLOOR - 2, x, y + 2, FLOOR, 0);
        g.box(x - 5, y - 2, FLOOR + 1, x, y + 2, FLOOR + 1, mat.duck);
        for (const [a, b] of [[-5, -2], [-5, 2], [-1, -2], [-1, 2]]) g.box(x + a, y + b, FLOOR - 2, x + a, y + b, FLOOR, mat.revet);
        g.box(x - 5, y - 2, GZ, x, y + 2, GZ, mat.revet);   // the roof beams
      }

      // the fire trench: 3 wide, bays of 10 that step forward and back (traverses), duckboards;
      // east of each bay a fire step and a ledge, then the sandbag parapet with gaps
      const bayX = (y) => xf + (Math.floor((y - yA) / 10) & 1) * 4;
      for (let y = yA; y <= yB; y++) {
        const xc = bayX(y), boundary = (y - yA) % 10 === 0 && y > yA;
        for (let x = xc - 1; x <= xc + 1; x++) cut(x, y, FLOOR, mat.duck);
        if (boundary) for (let yy = y - 1; yy <= y + 1; yy++) for (let x = xf - 1; x <= xf + 5; x++) cut(x, yy, FLOOR, mat.duck);
        if (boundary || (y - yA) % 10 === 9 || (y - yA) % 10 === 1) continue;
        cut(xc + 2, y, FLOOR - 1, mat.earth);
        cut(xc + 3, y, FLOOR - 2, mat.earth);
        if ((y - yA) % 10 !== 5 && (y - yA) % 10 !== 4) g.set(xc + 4, y, GZ - 1, mat.bag);   // gaps mid-bay to climb out
        if (r() < 0.2) g.set(xc + 4, y, GZ - 2, mat.bag);
      }
      // dugouts in the rear wall of some bays
      for (let y = yA + 5; y <= yB - 5; y += 20) {
        if (r() < 0.35) continue;
        const xc = bayX(y), x = xc - 2;
        g.box(x - 5, y - 2, FLOOR - 2, x, y + 1, FLOOR, 0);
        g.box(x - 5, y - 2, FLOOR + 1, x - 1, y + 1, FLOOR + 1, mat.duck);
        g.box(x - 5, y - 2, GZ, x, y + 1, GZ, mat.revet);
        for (const [a, b] of [[-5, -2], [-5, 1]]) g.box(x + a, y + b, FLOOR - 2, x + a, y + b, FLOOR, mat.revet);
        g.box(x, y - 2, FLOOR - 2, x, y - 2, FLOOR, mat.revet); g.box(x, y + 1, FLOOR - 2, x, y + 1, FLOOR, mat.revet);
      }
      // communication trenches: zig-zag from the support trench to the fire trench
      const comms = ctx.size === 'small' ? 2 : 3;
      for (let i = 0; i < comms; i++) {
        let y = Math.round(box[1] + (box[3] - box[1]) * (i + 0.5) / comms), x = box[2] - 1, dir = r() < 0.5 ? 1 : -1;
        while (x < xf - 1) {
          const seg = 5 + r.int(4);
          for (let s = 0; s < seg && x < xf - 1; s++) {
            for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) cut(x + a, y + b, FLOOR, mat.duck);
            x++;
            if (s % 2) y += dir;
          }
          dir = -dir;
        }
      }

      ctx.stage('no man\'s land');
      // barbed wire: two low rows with gaps
      for (const wx of [nml0 + 3, nml0 + 9]) {
        if (wx >= C - 10) continue;
        let gap = 6 + r.int(10);
        for (let y = yA - 6; y <= yB + 6; y++) {
          if (--gap < 0) { if (gap < -3) gap = 8 + r.int(10); continue; }
          const x = wx + ((y >> 1) & 1), t = g.topOf(x, y);
          if (t <= GZ + 1) g.set(x, y, t - 1, mat.wire);
        }
      }
      // splintered trees
      for (let i = 0; i < R / 10; i++) {
        const x = nml0 + r.int(Math.max(1, C - nml0 - 4)), y = yA + r.int(yB - yA), t = g.topOf(x, y);
        if (t <= GZ + 1 && !(x > C - 14 && Math.abs(y - C) < 12)) M.flora.dead(g, { trunk: mat.dead }, x, y, t, r, true);
      }
      // the farmhouse ruin across the middle (the west half; mirrored with the rest)
      const fx0 = C - 9, fy0 = C - 7, fy1 = C + 6, rn = ctx.noise('farm');
      for (let y = fy0 - 2; y <= fy1 + 2; y++) for (let x = fx0 - 2; x < C; x++) { g.fill(x, y, 0, GZ - 1, 0); g.fill(x, y, GZ, GZ + 2, mat.mud); }
      for (let y = fy0; y <= fy1; y++) {
        for (let x = fx0; x < C; x++) {
          const wall = x === fx0 || y === fy0 || y === fy1 || (x === C - 4 && y > C);
          if (!wall) { g.set(x, y, GZ, mat.duck); continue; }
          const h = 1 + Math.floor((rn.fbm(x / 5, y / 5, 2) * 0.5 + 0.5) * 7);
          g.fill(x, y, GZ - h, GZ - 1, mat.stone);
        }
      }
      g.box(fx0, C - 1, GZ - 3, fx0, C, GZ - 1, 0);                  // doors
      g.box(C - 5, fy0, GZ - 3, C - 4, fy0, GZ - 1, 0);
      g.box(C - 5, fy1, GZ - 3, C - 4, fy1, GZ - 1, 0);
      g.box(C - 4, C + 2, GZ - 3, C - 4, C + 3, GZ - 1, 0);
      g.box(fx0 + 1, fy0 + 1, GZ - 9, fx0 + 2, fy0 + 2, GZ - 1, mat.stone);   // a chimney
      for (let i = 0; i < 10; i++) {   // rubble
        const x = fx0 - 2 + r.int(C - fx0 + 1), y = fy0 - 2 + r.int(fy1 - fy0 + 5);
        if (x < C) g.put(x, y, g.topOf(x, y) - 1, mat.stone);
      }

      // mirror the west half onto the east
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < C; x++) {
          const s = ((y << 9) | x) << 6, d = ((y << 9) | (W - 1 - x)) << 6;
          v.copyWithin(d, s, s + 64);
        }
      }
      for (const s of spawns.slice(0, 2)) g.reserve(s[0] - 4, s[1] - 4, s[2] + 4, s[3] + 4);
      if (ctx.teams > 2) {   // the north and south areas: flat open ground
        for (const s of spawns.slice(2)) M.clearZone(g, s, GZ, mat.mud, mat.earth);
      }
      ctx.fog = [168, 170, 160];
      ctx.routeFill = mat.earth;
    },
  };
})();
