// Plants for the map makers: broadleaf, pine (snow-capped in the snow theme), palm, jungle,
// dead and charred trees, cacti, bushes; and a scatter that plants them in groves.
// Every plant is one face-connected piece standing on the ground (blocks the game would
// otherwise drop), and only fills air.
'use strict';

(() => {
  const M = self.MAPGEN;

  // a face-connected line of voxels (diagonal steps would leave blocks touching only at edges)
  function line(g, x0, y0, z0, x1, y1, z1, id) {
    let x = x0, y = y0, z = z0;
    const tx = Math.abs(x1 - x0), ty = Math.abs(y1 - y0), tz = Math.abs(z1 - z0);
    g.put(x, y, z, id);
    while (x !== x1 || y !== y1 || z !== z1) {
      // step along the axis that is furthest behind
      const fx = tx ? Math.abs(x - x0) / tx : 2, fy = ty ? Math.abs(y - y0) / ty : 2, fz = tz ? Math.abs(z - z0) / tz : 2;
      if (fx <= fy && fx <= fz && x !== x1) x += Math.sign(x1 - x0);
      else if (fy <= fz && y !== y1) y += Math.sign(y1 - y0);
      else if (z !== z1) z += Math.sign(z1 - z0);
      else if (x !== x1) x += Math.sign(x1 - x0);
      else y += Math.sign(y1 - y0);
      g.put(x, y, z, id);
    }
  }

  // z: the ground's top voxel; plants grow upwards (smaller z)
  function trunk(g, x, y, z, h, id) { for (let k = 1; k <= h; k++) g.put(x, y, z - k, id); return z - h; }

  function blob(g, x, y, zc, r, id, squash = 1.5, below = 1) {
    for (let c = -r; c <= below; c++) {
      for (let b = -r; b <= r; b++) {
        for (let a = -r; a <= r; a++) if (a * a + b * b + c * c * squash <= r * r + 1) g.put(x + a, y + b, zc + c, id);
      }
    }
  }

  const F = {
    line,
    broadleaf(g, m, x, y, z, r) {
      const t = trunk(g, x, y, z, 4 + r.int(3), m.trunk);
      blob(g, x, y, t, 2 + (r() < 0.5 ? 1 : 0), m.leaf);
    },
    pine(g, m, x, y, z, r, snowy) {
      const h = 7 + r.int(4), t = trunk(g, x, y, z, h, m.trunk);
      // tiers, widest at the bottom; snow on every leaf with open sky above it
      const tiers = [];
      for (let k = 0; k < h - 1; k++) {
        const zz = t + k, rad = Math.min(3, (k + 1) >> 1) - (k > 2 && k % 2 ? 1 : 0);
        if (rad <= 0) { g.put(x, y, zz, m.leaf); tiers.push([zz, 0]); continue; }
        for (let b = -rad; b <= rad; b++) for (let a = -rad; a <= rad; a++) if (a * a + b * b <= rad * rad + 1) g.put(x + a, y + b, zz, m.leaf);
        tiers.push([zz, rad]);
      }
      g.put(x, y, t - 1, m.leaf);
      if (!snowy) return;
      for (let b = -3; b <= 3; b++) {
        for (let a = -3; a <= 3; a++) {
          for (let zz = t - 1; zz < z; zz++) {
            if (g.get(x + a, y + b, zz) !== m.leaf) continue;
            if (!g.get(x + a, y + b, zz - 1)) g.set(x + a, y + b, zz, m.snowLeaf);
            break;
          }
        }
      }
    },
    palm(g, m, x, y, z, r) {
      const h = 6 + r.int(4), dx = r.pick([-1, 1, 0]), dy = dx ? 0 : r.pick([-1, 1]);
      let cx = x, cy = y, cz = z;
      // a trunk that leans one way as it rises
      for (let k = 1; k <= h; k++) {
        cz = z - k;
        if (k > 2 && k % 3 === 0) { g.put(cx, cy, cz, m.trunk); cx += dx; cy += dy; }
        g.put(cx, cy, cz, m.trunk);
      }
      const top = cz - 1;
      g.put(cx, cy, top, m.leaf);
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
      for (const [a, b] of dirs) {
        if (r() < 0.2) continue;
        const len = 3 + r.int(3);
        // out and drooping
        line(g, cx, cy, top, cx + a * 2, cy + b * 2, top, m.leaf);
        line(g, cx + a * 2, cy + b * 2, top, cx + a * len, cy + b * len, top + Math.min(3, len - 2), m.leaf);
      }
    },
    jungle(g, m, x, y, z, r) {
      const t = trunk(g, x, y, z, 7 + r.int(4), m.trunk);
      const rad = 3 + r.int(2);
      for (let b = -rad; b <= rad; b++) {
        for (let a = -rad; a <= rad; a++) {
          const d = a * a + b * b;
          if (d <= rad * rad) g.put(x + a, y + b, t, m.leaf);
          if (d <= (rad - 1) * (rad - 1)) g.put(x + a, y + b, t - 1, m.leaf);
          if (d <= rad * rad && d > (rad - 1) * (rad - 1) && r() < 0.5) g.put(x + a, y + b, t + 1, m.leaf);
        }
      }
    },
    // bare branches; splintered: a broken top, shorter
    dead(g, m, x, y, z, r, splintered) {
      const h = splintered ? 3 + r.int(4) : 5 + r.int(4), t = trunk(g, x, y, z, h, m.trunk);
      if (splintered && r() < 0.6) g.put(x + r.pick([-1, 1]), y, t, m.trunk);
      const n = splintered ? r.int(2) : 1 + r.int(3);
      for (let i = 0; i < n; i++) {
        const zz = t + 1 + r.int(Math.max(1, h - 3)), a = r.pick([-1, 0, 1]), b = a ? r.pick([-1, 0, 1]) : r.pick([-1, 1]);
        const len = 2 + r.int(2);
        line(g, x, y, zz, x + a * len, y + b * len, zz - len + 1, m.trunk);
      }
    },
    cactus(g, m, x, y, z, r) {
      const h = 3 + r.int(3), t = trunk(g, x, y, z, h, m.cactus);
      for (const s of [-1, 1]) {
        if (r() < 0.45 || h < 4) continue;
        const zz = z - 2 - r.int(Math.max(1, h - 3)), up = 1 + r.int(2);
        g.put(x + s, y, zz, m.cactus);
        for (let k = 1; k <= up && zz - k > t; k++) g.put(x + s, y, zz - k, m.cactus);
      }
    },
    bush(g, m, x, y, z, r) { blob(g, x, y, z - 1, 1 + r.int(2), m.leaf, 2, 0); },

    // plant(x, y, z) for random spots: on dry ground (allowed top materials), not too steep, out
    // of kept-clear areas, in groves where grove noise is above thr (thr -1: anywhere)
    scatter(ctx, { tries, onto, plant, grove = null, thr = -1, zMin = 13, zMax = 60, slope = 1, gap = 4, area = null }) {
      const g = ctx.grid, r = ctx.rng.fork('scatter:' + tries + ':' + thr), v = g.vox;
      const [x0, y0, x1, y1] = area || [4, 4, M.W - 5, M.W - 5];
      let planted = 0;
      for (let i = 0; i < tries; i++) {
        const x = x0 + r.int(x1 - x0 + 1), y = y0 + r.int(y1 - y0 + 1), c = (y << 9) | x, z = g.top[c];
        if (z < zMin || z > zMax || !onto.includes(v[(c << 6) | z])) continue;
        if (grove && grove.fbm(x / 70, y / 70, 3) < thr) continue;
        if (g.slope(x, y) > slope || g.near(x, y, gap)) continue;
        if (v[(c << 6) | (z - 1)] || v[(c << 6) | (z - 3)]) continue;   // under another plant
        plant(x, y, z, r);
        planted++;
      }
      return planted;
    },
  };
  M.flora = F;
})();
