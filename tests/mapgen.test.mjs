// Random map makers (web/mapgen/*.js): every type, size and theme makes a sound map.
// node --test tests/mapgen.test.mjs   (MAPGEN_QUICK=1: one seed, fewer themes; MAPGEN_SEEDS=1,2,3: other seeds)
// Each map is checked from its .vxl bytes (decoded here, not with the maker's own code): a
// complete walk of the file, every block joined to the bottom, flat dry open team areas, walking
// routes for bots, the SpadesX settings, the same map for the same seed, and the time it took.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import crypto from 'node:crypto';

const ROOT = new URL('..', import.meta.url);
const W = 512, D = 64, N = W * W;
const BUDGET = 1500;   // ms a map may take on this PC; the test fails at twice that
const QUICK = !!process.env.MAPGEN_QUICK;

globalThis.self = globalThis;
const run = (rel) => vm.runInThisContext(fs.readFileSync(new URL(rel, ROOT), 'utf8'), { filename: rel });
run('tests/fixtures/mapgen-legacy.js');   // the first generator, for the classic map
const LEGACY = self.MAPGEN;
delete self.MAPGEN;
for (const f of ['meta', 'core', 'themes', 'flora', 'terrain', 'natural', 'floating', 'city', 'western', 'trenches', 'castle', 'canyon']) run(`web/mapgen/${f}.js`);
const MG = self.MAPGEN, META = self.MAPMETA;
const DX = [1, -1, 0, 0], DY = [0, 0, 1, -1];
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

// ---- the .vxl, read back: solid voxels and each column's top ----
function decode(buf) {
  const solid = new Uint8Array(N * D), top = new Uint8Array(N);
  let p = 0;
  for (let c = 0; c < N; c++) {
    let first = true, prevS = -1;
    for (;;) {
      if (p + 4 > buf.length) assert.fail(`column ${c}: the file ends inside it`);
      const n = buf[p], s = buf[p + 1], e = buf[p + 2], a = buf[p + 3];
      if (!(s <= e && e < D && s >= a && s > prevS)) assert.fail(`column ${c}: a bad span header`);
      if (first) { top[c] = s; first = false; if (a) assert.fail(`column ${c}: air before the first span`); }
      prevS = s;
      if (n === 0) {
        solid.fill(1, c * D + s, c * D + D);
        p += 4 * (e - s + 2);
        break;
      }
      const next = buf[p + n * 4 + 3];   // where the next span's air starts: this solid run ends there
      if (!(next > e && n - 1 >= e - s + 1)) assert.fail(`column ${c}: a bad span length`);
      solid.fill(1, c * D + s, c * D + next);
      p += n * 4;
    }
    if (!solid[c * D + 63]) assert.fail(`column ${c}: z = 63 must be solid`);
  }
  assert.equal(p, buf.length, 'the walk uses the whole file');
  return { solid, top };
}

// every solid voxel joined (face to face) to z >= 62, flooding runs of solid in each column
function loose(solid) {
  const start = new Int32Array(N + 1), runs = [];
  for (let c = 0; c < N; c++) {
    let z = 0;
    while (z < D) {
      while (z < D && !solid[c * D + z]) z++;
      if (z >= D) break;
      const a = z;
      while (z < D && solid[c * D + z]) z++;
      runs.push(a, z - 1);
    }
    start[c + 1] = runs.length >> 1;
  }
  const n = runs.length >> 1, seen = new Uint8Array(n), col = new Int32Array(n), q = [];
  for (let c = 0; c < N; c++) for (let i = start[c]; i < start[c + 1]; i++) { col[i] = c; if (runs[2 * i + 1] >= 62) { seen[i] = 1; q.push(i); } }
  while (q.length) {
    const i = q.pop(), c = col[i], x = c & 511, y = c >> 9;
    for (let d = 0; d < 4; d++) {
      const u = x + DX[d], v = y + DY[d];
      if (u < 0 || v < 0 || u >= W || v >= W) continue;
      const nc = (v << 9) | u;
      for (let j = start[nc]; j < start[nc + 1]; j++) {
        if (!seen[j] && runs[2 * j] <= runs[2 * i + 1] && runs[2 * j + 1] >= runs[2 * i]) { seen[j] = 1; q.push(j); }
      }
    }
  }
  let bad = 0;
  for (let i = 0; i < n; i++) if (!seen[i]) bad += runs[2 * i + 1] - runs[2 * i] + 1;
  return bad;
}

// can a bot walk from (sx, sy) to a goal rect over the tops of columns (climb 1, drop 4; water is
// fine, lava is not)?
function walk(top, wetAt, sx, sy, goal) {
  const seen = new Uint8Array(N), q = new Int32Array(N);
  let qn = 0;
  q[qn++] = (sy << 9) | sx;
  seen[q[0]] = 1;
  for (let i = 0; i < qn; i++) {
    const c = q[i], x = c & 511, y = c >> 9;
    if (x >= goal[0] && x <= goal[2] && y >= goal[1] && y <= goal[3]) return true;
    for (let d = 0; d < 4; d++) {
      const u = x + DX[d], v = y + DY[d];
      if (u < 0 || v < 0 || u >= W || v >= W) continue;
      const nc = (v << 9) | u, dz = top[nc] - top[c];
      if (seen[nc] || dz < -1 || dz > 4 || wetAt(nc) === 'lava') continue;
      seen[nc] = 1;
      q[qn++] = nc;
    }
  }
  return false;
}

function parseToml(s) {
  const out = {};
  let sec = '';
  for (const line of s.split('\n')) {
    const h = line.match(/^\[(\w+)\]$/);
    if (h) { sec = h[1]; continue; }
    const kv = line.match(/^(\w+) = (.+)$/);
    if (kv) out[`${sec}.${kv[1]}`] = kv[2];
  }
  return out;
}

const timings = [];
function check(g, opts) {
  const { type, theme, size, teams } = opts, label = `${type}/${theme}/${size}/${opts.seed}/${teams}t`;
  const legacy = type === 'classic' && theme === 'normal';
  timings.push({ type, theme, size, ms: g.ms });
  assert.ok(g.ms <= BUDGET * 2, `${label}: took ${g.ms} ms`);
  assert.ok(g.vxl.length <= 8 * 1024 * 1024, `${label}: ${g.vxl.length} bytes`);
  const { solid, top } = decode(g.vxl);
  assert.equal(loose(solid), 0, `${label}: blocks not joined to the bottom`);

  // what each column's top is made of (the maker's materials)
  const kindAt = (c) => g.pal.kind(g.grid.vox[(c << 6) | top[c]]);
  const wetAt = (c) => (kindAt(c) === 'liquid' ? (g.env.lava ? 'lava' : 'water') : '');
  assert.equal(g.spawns.length, 4);
  const [s1, s2] = g.spawns;
  assert.ok((s1[0] + s1[2]) / 2 < 256 && (s2[0] + s2[2]) / 2 > 256, `${label}: team 1 west, team 2 east`);
  for (let t = 0; t < teams; t++) {
    const r = g.spawns[t];
    assert.ok(r[0] >= 0 && r[1] >= 0 && r[2] < W && r[3] < W && r[2] - r[0] >= 40 && r[3] - r[1] >= 40, `${label}: area ${t + 1} ${r}`);
    if (legacy) continue;   // the first generator's map, kept as it was (no spawn pads)
    let cells = 0, flat = 0;
    for (let y = r[1]; y <= r[3]; y++) {
      for (let x = r[0]; x <= r[2]; x++) {
        const c = (y << 9) | x, z = top[c];
        cells++;
        assert.ok(z >= 4 && z <= 61 && !wetAt(c), `${label}: area ${t + 1} wet or too high at ${x},${y} (z ${z})`);
        assert.equal(kindAt(c), 'ground', `${label}: area ${t + 1} top at ${x},${y} is ${g.pal.list[g.grid.vox[(c << 6) | z]]?.name}`);
        let s = 0;
        if (x < r[2]) s = Math.max(s, Math.abs(top[c + 1] - z));
        if (y < r[3]) s = Math.max(s, Math.abs(top[c + W] - z));
        if (s <= 1) flat++;
      }
    }
    assert.ok(flat >= cells * 0.9, `${label}: area ${t + 1} only ${Math.round(100 * flat / cells)}% level`);
    if (g.env.lava) {   // no lava within 8 blocks
      for (let y = r[1] - 8; y <= r[3] + 8; y++) for (let x = r[0] - 8; x <= r[2] + 8; x++) {
        if (x >= 0 && y >= 0 && x < W && y < W) assert.notEqual(wetAt((y << 9) | x), 'lava', `${label}: lava near area ${t + 1} at ${x},${y}`);
      }
    }
  }
  // routes: team 1 to team 2 and to the middle (and teams 3 and 4 to the middle)
  // (the classic map too: where the first generator left no way through, one is made)
  const mid = [252, 252, 260, 260], from = (r) => [(r[0] + r[2]) >> 1, (r[1] + r[3]) >> 1];
  const route = (ok, what) => assert.ok(ok, `${label}: ${what}`);
  route(walk(top, wetAt, ...from(s1), s2), 'no walk from team 1 to team 2');
  route(walk(top, wetAt, ...from(s1), mid), 'no walk from team 1 to the middle');
  for (let t = 2; t < teams; t++) route(walk(top, wetAt, ...from(g.spawns[t]), mid), `no walk from team ${t + 1} to the middle`);

  // settings
  const tm = parseToml(g.toml);
  assert.match(tm['map.fog_color'], /^\[\d+, \d+, \d+\]$/);
  for (const v of JSON.parse(tm['map.fog_color'])) assert.ok(v >= 0 && v <= 255);
  const box = (r) => `{ start = [${r[0]}, ${r[1]}, 1], end = [${r[2]}, ${r[3]}, 1] }`;
  assert.equal(tm['spawnpoints.team1'], box(s1));
  assert.equal(tm['spawnpoints.team2'], box(s2));
  if (theme === 'hell') {
    assert.equal(tm['map.water_damage_enabled'], 'true');
    assert.equal(tm['map.water_damage_per_second'], '10');
    assert.ok(g.env.lava);
  } else assert.ok(!('map.water_damage_enabled' in tm) && !g.env.lava, `${label}: water damage only with lava`);
  assert.equal(g.env.snow, theme === 'snow');
}

test('classic is the first generator, byte for byte (unless a route was mended)', () => {
  for (const size of ['small', 'medium', 'large', 'huge']) {
    for (const seed of QUICK ? [77] : [77, 0xdeadbeef]) {
      const a = LEGACY.generate(seed, size), b = MG.generate(seed, size), c = MG.generate({ seed, size, type: 'classic', theme: 'normal' });
      if (!b.mended) assert.equal(sha(b.vxl), sha(a.vxl), `${size} ${seed}`);   // (mended: a way through added)
      assert.equal(b.toml, a.toml);
      if (!c.mended) assert.equal(sha(c.vxl), sha(a.vxl));
      assert.equal(b.seed, seed);
    }
  }
});

test('meta: types, themes, resolve', () => {
  assert.ok(META.types.length >= 11);
  for (const t of META.types) {
    assert.ok(MG.types[t.id], `${t.id} has a maker`);
    for (const f of t.files) assert.ok(fs.existsSync(new URL(`web/mapgen/${f}`, ROOT)), f);
    for (const s of META.sizes) assert.ok(t.hints[s]);
  }
  for (let seed = 0; seed < 50; seed++) {
    const r = META.resolve(seed, 'any', 'random');
    assert.ok(META.byId[r.type] && META.themeIds.includes(r.theme));
    if (!META.byId[r.type].themed) assert.equal(r.theme, 'normal');
    assert.deepEqual(META.resolve(seed, 'any', 'random'), r);
  }
  assert.deepEqual(META.resolve(1, 'nonsense', 'lava'), { type: 'classic', theme: 'normal' });
  assert.deepEqual(META.resolve(1, 'city', 'snow'), { type: 'city', theme: 'normal' });
  // the host menu lists every type (and Surprise me) and every theme (and Random)
  const html = fs.readFileSync(new URL('web/index.html', ROOT), 'utf8');
  const opts = (id) => [...html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`))[0].matchAll(/value="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(opts('host-type'), ['any', ...META.types.map((t) => t.id)].sort());
  assert.deepEqual(opts('host-theme'), [...META.themeIds, 'random'].sort());
  // a type the worker does not know falls back to classic
  assert.equal(MG.generate({ seed: 5, size: 'small', type: 'nope' }).name, 'Hills');
});

// every type and size, each theme for the themed ones, two seeds (QUICK: fewer)
const SEEDS = process.env.MAPGEN_SEEDS ? process.env.MAPGEN_SEEDS.split(',').map(Number) : QUICK ? [1234] : [1234, 987654321];
for (const t of META.types) {
  test(`maps: ${t.id}`, () => {
    const themes = t.themed ? META.themeIds : ['normal'];
    let i = 0;
    for (const [si, size] of META.sizes.entries()) {
      for (const theme of themes) {
        for (const seed of SEEDS) {
          if (QUICK && theme !== themes[si % themes.length]) continue;
          const teams = (i++ % 3) === 1 ? 4 : 2;
          const opts = { seed, size, type: t.id, theme, teams };
          const g = MG.generate({ ...opts, keepGrid: true });
          assert.equal(g.name, t.name);
          check(g, opts);
        }
      }
    }
  });
}

test('the same seed makes the same map', () => {
  for (const t of META.types) {
    const o = { seed: 4242, size: 'medium', type: t.id, theme: t.themed ? 'snow' : 'normal', teams: 3 };
    const a = MG.generate(o), b = MG.generate(o);
    assert.equal(sha(a.vxl), sha(b.vxl), t.id);
    assert.equal(a.toml, b.toml);
    assert.deepEqual(a.spawns, b.spawns);
  }
});

test('timing table', () => {
  const rows = {};
  for (const r of timings) {
    const k = r.type;
    rows[k] = rows[k] || {};
    rows[k][r.size] = Math.max(rows[k][r.size] || 0, r.ms);
  }
  const lines = ['type          small medium  large   huge  (ms, slowest of each)'];
  for (const [k, v] of Object.entries(rows)) lines.push(k.padEnd(12) + META.sizes.map((s) => String(v[s] ?? '-').padStart(7)).join(''));
  console.log(lines.join('\n'));
  assert.ok(timings.every((r) => r.ms <= BUDGET * 2));
});
