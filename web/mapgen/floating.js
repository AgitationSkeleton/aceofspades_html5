// Floating islands: two layers of islands over the liquid at z = 63 (lava in the hell theme), each
// held up by solid stalks down to the bottom (blocks not joined to it would fall in the game),
// joined by bridges and by ramps that rise 1 block for every 2 across. The team islands are in
// the lower layer; a ramp leads down from each to a landing on the bottom for anyone who falls.
'use strict';

(() => {
  const M = self.MAPGEN, T = M.terrain;
  const { W, WATER, C } = M, N = W * W;
  const LOW = 46, HIGH = 30, RISE = LOW - HIGH;

  // the cells of a 4-connected line between two points
  function cells(x0, y0, x1, y1) {
    const out = [];
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1;
    let px = Math.round(x0), py = Math.round(y0);
    out.push([px, py]);
    for (let i = 1; i <= n; i++) {
      const x = Math.round(x0 + (x1 - x0) * i / n), y = Math.round(y0 + (y1 - y0) * i / n);
      if (x !== px && y !== py) out.push([x, py]);
      out.push([x, y]);
      px = x; py = y;
    }
    return out;
  }

  M.types.floating = {
    build(ctx) {
      ctx.stage('floating islands');
      const R = Math.min(ctx.R, 250), r = ctx.rng.fork('floating'), wob = ctx.noise('wobble'), m = ctx.m, P = ctx.pal, g = ctx.grid;
      const plank = P.add('bridge', ctx.lava ? [70, 60, 58] : [146, 108, 66], { kind: 'struct', pat: 'planks', jit: 8 });
      const post = P.add('rail', ctx.lava ? [44, 38, 38] : [96, 70, 44], { kind: 'struct', jit: 6 });
      const rects = ctx.spawns = M.spawnRects(R, ctx.box, 20);
      const teamIsles = ctx.teams > 2 ? 4 : 2;
      const owner = new Uint8Array(N), fval = new Float32Array(N);

      // islands: {x, y, r, z, rect?}; f(x, y) > 0 inside (1 at the middle)
      const isles = [];
      const shape = (o, x, y) => {
        if (o.rect) {
          const [x0, y0, x1, y1] = o.rect, dx = Math.max(x0 - x, 0, x - x1), dy = Math.max(y0 - y, 0, y - y1);
          // at least 10 blocks of ground round the team area (no lava near a spawn), then a wobbly edge
          return 1 - (Math.max(0, Math.hypot(dx, dy) - 10) + (wob.fbm(x / 20, y / 20, 2) + 0.5) * 4) / 8;
        }
        return 1 - (Math.hypot(x - o.x, y - o.y) + wob.fbm(x / 24 + o.r, y / 24, 2) * o.r * 0.25) / o.r;
      };
      const reach = (o) => (o.rect ? 20 : Math.ceil(o.r * 1.3));
      const paint = (o, id, test) => {
        const [x0, y0, x1, y1] = o.rect ? [o.rect[0] - 20, o.rect[1] - 20, o.rect[2] + 20, o.rect[3] + 20]
          : [o.x - reach(o), o.y - reach(o), o.x + reach(o), o.y + reach(o)];
        for (let y = Math.max(2, y0 | 0); y <= Math.min(W - 3, y1); y++) {
          for (let x = Math.max(2, x0 | 0); x <= Math.min(W - 3, x1); x++) {
            const f = shape(o, x, y), c = (y << 9) | x;
            if (f <= 0) continue;
            if (test) { if (owner[c]) return false; continue; }
            if (!owner[c]) { owner[c] = id; fval[c] = f; }
          }
        }
        return true;
      };
      const add = (o) => {
        // keep 6 blocks of air between islands (team islands may touch: small maps with 4 teams)
        const big = Object.assign({}, o, o.rect ? { rect: o.rect.map((v, i) => v + (i < 2 ? -6 : 6)) } : { r: o.r + 6 });
        if (!o.team && !paint(big, 0, true)) return false;
        isles.push(o);
        paint(o, isles.length);
        return true;
      };
      for (let t = 0; t < teamIsles; t++) add({ rect: rects[t], z: LOW, team: true, ...(() => { const [x, y] = M.rectCentre(rects[t]); return { x, y }; })() });
      const centreHigh = R >= 160;
      add({ x: C, y: C, r: 18 + R * 0.08, z: centreHigh ? HIGH : LOW, centre: true });
      // more islands in mirrored pairs
      for (let i = 0; i < 60 && isles.length < 3 + R / 18; i++) {
        const rad = 12 + r() * 12, x = C - 24 - rad - r() * (R - 40), y = C + (r() - 0.5) * 2 * (R - rad - 8), z = r() < 0.5 ? HIGH : LOW;
        if (x < C - R + rad) continue;
        const a = { x, y, r: rad, z }, b = { x: 2 * C - x, y, r: rad, z };
        const big = (o) => Object.assign({}, o, { r: o.r + 6 });
        if (!paint(big(a), 0, true) || !paint(big(b), 0, true) || Math.abs(x - C) < rad + 6) continue;
        add(a); add(b);
      }

      // links: every pair that a straight crossing can join (a ramp needs 2 across per block up)
      const links = [];
      for (let i = 0; i < isles.length; i++) {
        for (let j = i + 1; j < isles.length; j++) {
          const A = isles[i], B = isles[j], path = cells(A.x, A.y, B.x, B.y);
          let k = 0;
          while (k < path.length && owner[(path[k][1] << 9) | path[k][0]] === i + 1) k++;
          const start = k - 1;
          while (k < path.length && !owner[(path[k][1] << 9) | path[k][0]]) k++;
          if (k >= path.length || owner[(path[k][1] << 9) | path[k][0]] !== j + 1) continue;   // another island in the way
          const gap = k - start - 1, rise = Math.abs(A.z - B.z);
          if (gap < 2 || gap > (A.team || B.team ? 200 : 110) || (rise && gap < rise * 2 + 2)) continue;
          links.push({ a: i, b: j, path: path.slice(start, k + 1), gap: gap + (rise ? 10 : 0) });
        }
      }
      // a spanning tree from team 1's island, then a few more links
      const linked = new Uint8Array(isles.length), use = [];
      linked[0] = 1;
      for (;;) {
        let best = null;
        for (const l of links) if (linked[l.a] !== linked[l.b] && (!best || l.gap < best.gap)) best = l;
        if (!best) break;
        linked[best.a] = linked[best.b] = 1;
        use.push(best);
      }
      // a team island no link could reach: straight to the nearest joined island, over whatever is between
      for (let i = 0; i < teamIsles; i++) {
        if (linked[i]) continue;
        let best = -1, bd = Infinity;
        for (let j = 0; j < isles.length; j++) {
          const d = Math.hypot(isles[j].x - isles[i].x, isles[j].y - isles[i].y);
          if (linked[j] && isles[j].z === LOW && d < bd) { bd = d; best = j; }
        }
        if (best < 0) continue;
        const A = isles[i], B = isles[best], path = cells(A.x, A.y, B.x, B.y);
        let a = 0, b = path.length - 1;
        while (a + 1 < path.length && owner[(path[a + 1][1] << 9) | path[a + 1][0]] === i + 1) a++;
        while (b > a && owner[(path[b - 1][1] << 9) | path[b - 1][0]] === best + 1) b--;
        use.push({ a: i, b: best, path: path.slice(a, b + 1), gap: b - a - 1 });
        linked[i] = 1;
      }
      for (const l of links) if (!use.includes(l) && r() < 0.25) use.push(l);

      ctx.stage('island ground');
      const Th = ctx.T;
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < W; x++) {
          const c = (y << 9) | x, b = c << 6;
          g.vox[b + WATER] = m.liquid;
          const id = owner[c];
          if (!id || !linked[id - 1]) continue;
          const o = isles[id - 1], f = fval[c];
          const top = o.team ? o.z : o.z - Math.floor(2.5 * f);
          const deep = Math.min(WATER - 1 - top, 3 + Math.floor(Math.pow(f, 0.6) * (o.z === LOW ? 9 : 15) + wob.grad(x / 6, y / 6) * 2));
          const rim = f < 0.08 && !o.team;
          g.vox[b + top] = rim && Th.beachWide > 4 ? m.sand : m.grass;
          g.vox.fill(m.dirt, b + top + 1, b + top + Math.min(4, deep + 1));
          if (deep >= 4) g.vox.fill(m.rock, b + top + 4, b + top + deep + 1);
        }
      }
      // stalks down to the bottom
      for (let i = 0; i < isles.length; i++) {
        if (!linked[i]) continue;
        const o = isles[i], n = o.team ? 3 : o.r > 18 ? 2 : 1, s = o.team ? 8 : 4 + Math.floor(o.r / 8);
        for (let k = 0; k < n; k++) {
          const ox = Math.round(o.x + (n > 1 ? (k - (n - 1) / 2) * (o.team ? 0 : o.r * 0.6) : 0));
          const oy = Math.round(o.y + (o.team ? (k - 1) * 30 : 0));
          for (let b = 0; b < s; b++) {
            for (let a = 0; a < s; a++) {
              if ((a === 0 || a === s - 1) && (b === 0 || b === s - 1)) continue;   // rounded corners
              const x = ox - (s >> 1) + a, y = oy - (s >> 1) + b, c = (y << 9) | x;
              if (owner[c] !== i + 1) continue;
              g.fill(x, y, g.topOf(x, y) + 4, WATER - 1, m.rock);
            }
          }
        }
      }
      g.updateTop();

      ctx.stage('bridges');
      // a deck 5 wide (posts on its edges every 4 blocks); ramps climb 1 block every 2
      const deck = (path, z0, z1, gap) => {
        const dx = Math.abs(path[path.length - 1][0] - path[0][0]), dy = Math.abs(path[path.length - 1][1] - path[0][1]);
        const rise = Math.abs(z0 - z1);
        for (let k = 1; k <= gap; k++) {
          const [x, y] = path[k];
          let z = z0;
          if (rise) z = z0 > z1 ? z0 - Math.min(rise, k >> 1) : z1 - Math.min(rise, (gap + 1 - k) >> 1);
          for (let w = -2; w <= 2; w++) {
            const u = dx >= dy ? x : x + w, v = dx >= dy ? y + w : y, c = (v << 9) | u;
            if (u < 1 || v < 1 || u >= W - 1 || v >= W - 1 || owner[c]) continue;
            g.set(u, v, z, plank); g.set(u, v, z + 1, plank);
            if (Math.abs(w) === 2 && k % 4 === 2) g.set(u, v, z - 1, post);
            g.res[c] = 1;
          }
        }
      };
      for (const l of use) {
        const A = isles[l.a], B = isles[l.b];
        deck(l.path, A.z, B.z, l.path.length - 2);
      }
      // ramps from the west and east islands down to a landing on the bottom (not into lava)
      if (!ctx.lava) {
        for (let t = 0; t < 2; t++) {
          const rc = rects[t], sx = M.rectCentre(rc)[0], len = (WATER - 1 - LOW) * 2;
          let edge = rc[1];
          while (edge > 3 && owner[((edge - 1) << 9) | sx]) edge--;
          const path = cells(sx, edge, sx, edge - len - 6);
          if (path.some(([, y]) => y < 3)) continue;
          deck(path, LOW, WATER - 1, len + 1);
          for (let k = len + 2; k < path.length; k++) for (let w = -3; w <= 3; w++) g.set(path[k][0] + w, path[k][1], WATER - 1, m.sand);
        }
      }
      // no trees on the team islands (where two of them touch, a tree could close the way)
      for (let c = 0; c < N; c++) if (owner[c] && owner[c] <= teamIsles) g.res[c] = 1;
      g.updateTop();
      ctx.stage('plants');
      T.plants(ctx, { density: 1.6, area: [C - R, C - R, C + R - 1, C + R - 1].map((v) => M.clamp(v, 4, W - 5)) });
    },
  };
})();
