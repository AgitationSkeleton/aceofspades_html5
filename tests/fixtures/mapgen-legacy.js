// A random map for LAN games, in the style of the classic generator: rolling grass hills, lakes
// and rivers, sand at the water, rock on steep ground, dirt under the grass, and trees. Encoded
// as a 512 x 512 x 64 .vxl (the game's map format) with SpadesX map settings: blue spawns in the
// west, green in the east, both on dry land.
// Used by host-worker.js (importScripts); MAPGEN.generate(seed, size) -> { vxl: Uint8Array, toml }.
// size: 'small' | 'medium' | 'large' (an island of that size in the sea; the map itself is always
// 512 x 512, the classic format) or 'huge' (land everywhere, the default).
'use strict';

self.MAPGEN = (() => {
  const W = 512, D = 64, WATER = 63;   // z grows downwards; z = 63 is the water layer

  const ISLAND = { small: 120, medium: 165, large: 215 };   // island radius in blocks
  function generate(seed = (Math.random() * 2 ** 32) >>> 0, size = 'huge') {
    const R = ISLAND[size] || 0, C = W / 2;
    // the spawn sides: the map's west and east edges, or the island's
    const west = R ? C - R + 30 : 40, east = R ? C + R - 30 : 472;
    let s = seed >>> 0;
    const rand = () => {   // mulberry32
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const G = 64;   // value-noise lattice, wrapped
    const lattice = Array.from({ length: 6 }, () => Float32Array.from({ length: G * G }, rand));
    const noise = (o, x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const L = lattice[o], at = (a, b) => L[(((b % G) + G) % G) * G + (((a % G) + G) % G)];
      const t0 = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
      const t1 = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
      return t0 + (t1 - t0) * sy;
    };
    const fbm = (x, y) => noise(0, x, y) * 0.5 + noise(1, x * 2.03, y * 2.03) * 0.25 + noise(2, x * 4.1, y * 4.1) * 0.13
      + noise(3, x * 8.3, y * 8.3) * 0.07 + noise(4, x * 16.7, y * 16.7) * 0.05;

    // ---- heights (blocks above the water) ----
    const hgt = new Int16Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        let h = Math.pow(fbm(x / 110, y / 110), 1.35) * 62 - 9;
        // a winding river or two
        const r = Math.abs(noise(5, x / 70, y / 70) - 0.5);
        if (r < 0.03) h = Math.min(h, -1 + r * 60);
        // the spawn sides stay dry and fairly level
        const side = R ? Math.min(x - (C - R), C + R - x) : Math.min(x, W - 1 - x);
        if (side < 120 && side > -10) { const k = 1 - Math.max(0, side) / 120; h = h * (1 - 0.5 * k) + 8 * k; }
        // an island: the land sinks into the sea towards its edge (a wobbly coast)
        if (R) {
          const d = Math.hypot(x - C, y - C) + (noise(4, x / 40, y / 40) - 0.5) * 30;
          if (d > R - 24) h = Math.min(h, (R - d) * 0.6);
        }
        hgt[y * W + x] = Math.max(-1, Math.min(46, Math.round(h)));
      }
    }

    // ---- voxels: 0 air, 1 ground, 2 trunk, 3 leaves, 4 water ----
    const vox = new Uint8Array(W * W * D);
    const at = (x, y, z) => (y * W + x) * D + z;
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      const h = hgt[y * W + x];
      if (h <= 0) { vox[at(x, y, WATER)] = 4; continue; }
      vox.fill(1, at(x, y, WATER - h), at(x, y, WATER) + 1);
    }
    const slope = (x, y) => {
      const h = hgt[y * W + x];
      let m = 0;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const u = x + a, v = y + b;
        if (u >= 0 && v >= 0 && u < W && v < W) m = Math.max(m, Math.abs(hgt[v * W + u] - h));
      }
      return m;
    };
    for (let t = 0; t < 900; t++) {
      const x = 4 + Math.floor(rand() * (W - 8)), y = 4 + Math.floor(rand() * (W - 8)), h = hgt[y * W + x];
      if (h < 3 || h > 34 || slope(x, y) > 1 || noise(3, x / 40, y / 40) < 0.45) continue;   // (in groves)
      const trunk = 4 + Math.floor(rand() * 3), top = WATER - h - trunk;
      for (let z = WATER - h - 1; z >= top; z--) vox[at(x, y, z)] = 2;
      const r = 2 + (rand() < 0.5 ? 1 : 0);
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= 1; c++) {
        if (a * a + b * b + c * c * 1.5 > r * r + 1) continue;
        const u = x + a, v = y + b, z = top + c;
        if (z >= 0 && !vox[at(u, v, z)]) vox[at(u, v, z)] = 3;
      }
    }

    // ---- colours ----
    const hash = (x, y, z) => {
      let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ seed;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
    function color(x, y, z) {
      const kind = vox[at(x, y, z)], j = (hash(x, y, z) - 0.5) * 14;
      let c;
      if (kind === 4) c = [40, 92, 150];
      else if (kind === 2) c = [95, 65, 35];
      else if (kind === 3) c = [47, 106, 36];
      else {
        const h = hgt[y * W + x], depth = z - (WATER - h);
        if (depth === 0) c = h <= 2 ? [194, 178, 128] : slope(x, y) >= 4 ? [122, 118, 112] : mix([52, 110, 38], [92, 140, 50], noise(2, x / 30, y / 30));
        else if (h <= 2) c = [176, 156, 108];
        else if (depth < 4) c = [110, 82, 52];
        else c = [102, 98, 92];
      }
      return c.map((v) => Math.max(0, Math.min(255, Math.round(v + j))));
    }

    // ---- .vxl: one column after another (x fastest), spans of surface colours ----
    const solid = (x, y, z) => (z >= D ? true : z < 0 ? false : x < 0 || y < 0 || x >= W || y >= W ? true : vox[at(x, y, z)] !== 0);
    const surface = (x, y, z) => solid(x, y, z) && (!solid(x, y, z - 1) || !solid(x, y, z + 1) || !solid(x - 1, y, z)
      || !solid(x + 1, y, z) || !solid(x, y - 1, z) || !solid(x, y + 1, z));
    let out = new Uint8Array(8 * 1024 * 1024), n = 0;
    const put = (b) => {
      if (n + 4 > out.length) { const o = new Uint8Array(out.length * 2); o.set(out); out = o; }
      out[n++] = b[0]; out[n++] = b[1]; out[n++] = b[2]; out[n++] = b[3];
    };
    const putColor = (x, y, z) => { const c = color(x, y, z); put([c[2], c[1], c[0], 127]); };   // B G R, shade
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      let z = 0, airStart = 0;
      for (;;) {
        let S = z;
        while (!solid(x, y, S)) S++;
        let E = S;
        while (E + 1 < D && solid(x, y, E + 1) && surface(x, y, E + 1)) E++;
        let k = E + 1;
        while (k < D && solid(x, y, k)) k++;
        if (k >= D) {   // the last span: solid to the bottom
          put([0, S, E, airStart]);
          for (let q = S; q <= E; q++) putColor(x, y, q);
          break;
        }
        let b = k - 1;
        while (b > E && surface(x, y, b)) b--;
        put([1 + (E - S + 1) + (k - 1 - b), S, E, airStart]);
        for (let q = S; q <= E; q++) putColor(x, y, q);
        for (let q = b + 1; q < k; q++) putColor(x, y, q);
        airStart = k;
        z = k;
      }
    }

    const toml = [
      '[map]', 'author = "random"', `description = "Random map ${seed}"`, '',
      'fog_color = [128, 232, 255]', '',
      '[spawnpoints]',
      `team1 = { start = [${west}, 196, 1], end = [${west + 64}, 316, 1] }`,
      `team2 = { start = [${east - 64}, 196, 1], end = [${east}, 316, 1] }`, '',
    ].join('\n');
    return { vxl: out.slice(0, n), toml, seed };
  }

  return { generate };
})();
