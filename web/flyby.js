// The menu background: a slow orbit round a small voxel island, made fresh on every visit in the
// style of the classic map generator (grass, sand at the water, rock on steep ground, trees,
// the sea all round) and drawn with the game's sky-coloured distance fog.
// Two small teams of soldiers (the game's own player models) skirmish on it, silently.
// Plain WebGL 1, no game code. It draws only while the menu is showing, at a lower resolution
// and frame rate on slow devices, and moves slower still for prefers-reduced-motion.
'use strict';

(() => {
  const canvas = document.getElementById('flyby');
  const menu = document.getElementById('menu-screens');
  if (!canvas || !menu) return;
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, depth: true, powerPreference: 'low-power' });
  if (!gl) { canvas.remove(); return; }   // (the plain page background stays)

  const low = typeof AOS !== 'undefined' && AOS.lowEnd;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const N = low ? 96 : 128;   // map width and length, in blocks
  const H = 40;               // height
  const WATER = 3;            // the sea's top
  const FOG = [128 / 255, 232 / 255, 255 / 255];   // the game's default fog and sky

  // ---- the island ----
  let seed = (Math.random() * 2 ** 32) >>> 0;
  const rand = () => {   // mulberry32
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const G = 17;   // value noise lattice, wrapped
  const lattice = Array.from({ length: 4 }, () => Float32Array.from({ length: G * G }, rand));
  function noise(o, x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const L = lattice[o], at = (a, b) => L[((b % G + G) % G) * G + ((a % G + G) % G)];
    const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
    const bot = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
    return top + (bot - top) * sy;
  }
  const fbm = (x, y) => noise(0, x, y) * 0.55 + noise(1, x * 2.1, y * 2.1) * 0.27 + noise(2, x * 4.3, y * 4.3) * 0.12 + noise(3, x * 8.7, y * 8.7) * 0.06;

  const height = new Int32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = x / N - 0.5, dy = y / N - 0.5;
      const edge = Math.min(1, Math.max(0, (0.48 - Math.hypot(dx, dy)) / 0.2));   // sea at the edges
      const e = edge * edge * (3 - 2 * edge);
      const h = Math.pow(fbm(x / 26, y / 26), 1.6) * 1.9;
      height[y * N + x] = Math.max(0, Math.min(H - 12, Math.floor(e * (h * 22 + 2))));
    }
  }

  const vox = new Uint32Array(N * N * H);   // 0 = air, else 0xRRGGBB | 1 << 24
  const idx = (x, y, z) => (z * N + y) * N + x;
  const jitter = (c, j) => {
    const k = (rand() * 2 - 1) * j;
    const ch = (s) => Math.max(0, Math.min(255, Math.round(((c >> s) & 255) + k)));
    return (ch(16) << 16) | (ch(8) << 8) | ch(0) | (1 << 24);
  };
  const mixc = (a, b, t) => {
    const ch = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  };
  const slope = (x, y) => {
    const h = height[y * N + x];
    let m = 0;
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const u = x + a, v = y + b;
      if (u >= 0 && v >= 0 && u < N && v < N) m = Math.max(m, Math.abs(height[v * N + u] - h));
    }
    return m;
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const h = height[y * N + x];
      if (h <= 0) continue;
      const s = slope(x, y);
      const grass = mixc(0x346e26, 0x5a8c32, noise(1, x / 9, y / 9));
      for (let z = 0; z < h; z++) {
        const depth = h - 1 - z;
        let c;
        if (depth === 0) c = h <= WATER + 1 ? 0xc2b280 : s >= 3 ? 0x7a7670 : grass;
        else if (h <= WATER + 1) c = 0xb09c6c;
        else if (depth < 3 && s < 3) c = 0x6e5234;
        else c = 0x66625c;
        vox[idx(x, y, z)] = jitter(c, depth === 0 ? 10 : 7);
      }
    }
  }
  // trees on flat grass
  for (let t = 0, tries = (N * N) / 70; t < tries; t++) {
    const x = 3 + Math.floor(rand() * (N - 6)), y = 3 + Math.floor(rand() * (N - 6));
    const h = height[y * N + x];
    if (h <= WATER + 2 || slope(x, y) > 1 || h + 8 >= H) continue;
    const trunk = 3 + Math.floor(rand() * 3);
    for (let z = h; z < h + trunk; z++) vox[idx(x, y, z)] = jitter(0x5f4123, 6);
    const cz = h + trunk, r = 2 + (rand() < 0.4 ? 1 : 0);
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -1; c <= r; c++) {
      if (a * a + b * b + c * c * 1.6 > r * r + 1) continue;
      const u = x + a, v = y + b, w = cz + c;
      if (u < 0 || v < 0 || u >= N || v >= N || w >= H || vox[idx(u, v, w)]) continue;
      vox[idx(u, v, w)] = jitter(0x2f6a24, 14);
    }
  }

  // the highest block of each column, trees included (the camera keeps above it)
  const top = new Int32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let z = H - 1;
    while (z >= 0 && !vox[idx(x, y, z)]) z--;
    top[y * N + x] = z + 1;
  }

  // ---- the mesh: one quad per face that touches air (world: x east, y up, z south) ----
  const solid = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < N && y < N && z < H && vox[idx(x, y, z)] !== 0;
  // [neighbour dx, dy(z), dz(y)], shade, then the face's four corners
  const FACES = [
    [[0, 0, 1], 1.0, [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]]],    // top (voxel z+1)
    [[1, 0, 0], 0.82, [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]],
    [[-1, 0, 0], 0.82, [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
    [[0, 1, 0], 0.7, [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
    [[0, -1, 0], 0.7, [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]],
  ];
  let faces = 0;
  for (let z = 0; z < H; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!vox[idx(x, y, z)]) continue;
    for (const f of FACES) if (!solid(x + f[0][0], y + f[0][1], z + f[0][2])) faces++;
  }
  const S = 1000;   // the sea, out to beyond the fog
  const verts = faces * 6 + 6;
  const pos = new Float32Array(verts * 3), col = new Uint8Array(verts * 4);
  let v = 0;
  const put = (px, py, pz, r, g, b) => { pos.set([px, py, pz], v * 3); col.set([r, g, b, 255], v * 4); v++; };
  for (let z = 0; z < H; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const c = vox[idx(x, y, z)];
    if (!c) continue;
    for (const f of FACES) {
      if (solid(x + f[0][0], y + f[0][1], z + f[0][2])) continue;
      const k = f[1], r = ((c >> 16) & 255) * k, g = ((c >> 8) & 255) * k, b = (c & 255) * k;
      const q = f[2].map(([a, up, bb]) => [x + a, z + up, y + bb]);
      for (const i of [0, 1, 2, 0, 2, 3]) put(q[i][0], q[i][1], q[i][2], r, g, b);
    }
  }
  for (const [a, b] of [[-S, -S], [S, -S], [S, S], [-S, -S], [S, S], [-S, S]]) put(N / 2 + a, WATER - 0.05, N / 2 + b, 43, 90, 158);

  // ---- drawing ----
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, `
    attribute vec3 p; attribute vec4 c; uniform mat4 m; uniform mat4 mdl; uniform vec3 team; uniform vec3 eye; uniform vec2 fog;
    varying vec3 vc; varying float vf;
    void main() {
      vec4 w = mdl * vec4(p, 1.0);
      gl_Position = m * w;
      vc = c.a < 0.5 ? team * c.r : c.rgb;   // (alpha 0: a model's team-coloured voxel, shade in red)
      vf = clamp((distance(w.xz, eye.xz) - fog.x) / (fog.y - fog.x), 0.0, 1.0);
    }`));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `
    precision mediump float; uniform vec3 sky; varying vec3 vc; varying float vf;
    void main() { gl_FragColor = vec4(mix(vc, sky, vf), 1.0); }`));
  gl.bindAttribLocation(prog, 0, 'p');
  gl.bindAttribLocation(prog, 1, 'c');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.remove(); return; }
  gl.useProgram(prog);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  // a mesh: positions (Float32Array, xyz) and colours (Uint8Array, rgba)
  function mesh(p, c, usage = gl.STATIC_DRAW) {
    const m = { pb: gl.createBuffer(), cb: gl.createBuffer(), n: p.length / 3 };
    gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.bufferData(gl.ARRAY_BUFFER, p, usage);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.cb); gl.bufferData(gl.ARRAY_BUFFER, c, usage);
    return m;
  }
  function drawMesh(m, mode = gl.TRIANGLES, count = m.n) {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.cb); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.drawArrays(mode, 0, count);
  }
  const terrain = mesh(pos, col);
  const uM = gl.getUniformLocation(prog, 'm'), uEye = gl.getUniformLocation(prog, 'eye');
  const uMdl = gl.getUniformLocation(prog, 'mdl'), uTeam = gl.getUniformLocation(prog, 'team');
  gl.uniform2f(gl.getUniformLocation(prog, 'fog'), N * 0.55, N * 1.15);
  gl.uniform3fv(gl.getUniformLocation(prog, 'sky'), FOG);
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(FOG[0], FOG[1], FOG[2], 1);

  // ---- 4x4 matrices, column-major; translate/rotate multiply on the right, as in the game ----
  const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  }
  function lookAt(e, t) {
    let zx = e[0] - t[0], zy = e[1] - t[1], zz = e[2] - t[2];
    let l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
    let xx = zz, xy = 0, xz = -zx;   // up (0,1,0) x z
    l = Math.hypot(xx, xz) || 1; xx /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return [xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
      -(xx * e[0] + xy * e[1] + xz * e[2]), -(yx * e[0] + yy * e[1] + yz * e[2]), -(zx * e[0] + zy * e[1] + zz * e[2]), 1];
  }
  function mul(a, b) {
    const o = new Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  }
  const translate = (m, x, y, z) => mul(m, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  function rotate(m, deg, ax, ay, az) {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), t = 1 - c;
    return mul(m, [t * ax * ax + c, t * ax * ay + s * az, t * ax * az - s * ay, 0,
      t * ax * ay - s * az, t * ay * ay + c, t * ay * az + s * ax, 0,
      t * ax * az + s * ay, t * ay * az - s * ax, t * az * az + c, 0, 0, 0, 0, 1]);
  }
  // the game's matrix_pointAt: turn to face (dx, dy, dz)
  function pointAt(m, dx, dy, dz) {
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    m = rotate(m, (-Math.atan2(dz, dx) * 180) / Math.PI, 0, 1, 0);
    return dy ? rotate(m, (Math.asin(dy) * 180) / Math.PI, 0, 0, 1) : m;
  }

  // ---- the game's player models (kv6), as in the game: black voxels take the team colour ----
  function kv6Mesh(bytes, scale) {
    const d = new DataView(bytes);
    if (d.getUint32(0, true) !== 0x6c78764b) return null;   // "Kvxl"
    const xs = d.getInt32(4, true), ys = d.getInt32(8, true), zs = d.getInt32(12, true);
    const xp = d.getFloat32(16, true), yp = d.getFloat32(20, true), zp = zs - d.getFloat32(24, true);
    const n = d.getInt32(28, true);
    const vx = [];
    let o = 32;
    for (let k = 0; k < n; k++, o += 8) vx.push({ c: d.getUint32(o, true) & 0xffffff, z: zs - 1 - d.getUint16(o + 4, true) });
    o += 4 * xs;
    let k = 0;
    for (let x = 0; x < xs; x++) for (let y = 0; y < ys; y++, o += 2) {
      const cnt = d.getUint16(o, true);
      for (let i = 0; i < cnt; i++, k++) { vx[k].x = x; vx[k].y = y; }
    }
    const has = new Set(vx.map((q) => `${q.x},${q.y},${q.z}`));
    const p = [], c = [];
    // faces: neighbour in (x, y, z) model space, shade, corners as [x, z(up), y]
    const F = [[[0, 0, 1], 1.0, [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]]], [[0, 0, -1], 0.55, [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]],
      [[1, 0, 0], 0.82, [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]], [[-1, 0, 0], 0.82, [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
      [[0, 1, 0], 0.7, [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]], [[0, -1, 0], 0.7, [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]]];
    for (const q of vx) {
      const b = q.c & 255, g = (q.c >> 8) & 255, r = (q.c >> 16) & 255, team = (r | g | b) === 0;
      for (const [nb, sh_, cs] of F) {
        if (has.has(`${q.x + nb[0]},${q.y + nb[1]},${q.z + nb[2]}`)) continue;
        for (const i of [0, 1, 2, 0, 2, 3]) {
          const [a, up, bb] = cs[i];
          p.push((q.x + a - xp) * scale, (q.z + up - zp) * scale, (q.y + bb - yp) * scale);
          if (team) c.push(sh_ * 255, 0, 0, 0); else c.push(r * sh_, g * sh_, b * sh_, 255);
        }
      }
    }
    return { ...mesh(new Float32Array(p), new Uint8Array(c)), xs, ys, zs, zp };
  }
  const models = {};
  Promise.all(['playerhead', 'playertorso', 'playerarms', 'playerleg', 'playerdead', 'semi'].map((name) =>
    fetch(`assets/kv6/${name}.kv6`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
      .then((b) => { models[name] = kv6Mesh(b, name === 'semi' ? 0.05 : 0.1); })))
    .then(() => { if (Object.values(models).every(Boolean)) startSkirmish(); })
    .catch(() => {});   // (no models: just the island)

  // ---- the skirmish: two small teams, no sound ----
  const TEAM = [[0, 0, 1], [0, 1, 0]];   // blue, green
  const bots = [];
  const tracers = [];   // { a: [x,y,z], b: [x,y,z], t }
  let shotCount = 0;
  const groundAt = (x, z) => height[Math.max(0, Math.min(N - 1, Math.floor(z))) * N + Math.max(0, Math.min(N - 1, Math.floor(x)))];
  // a column a soldier can stand in: dry, and three blocks of air above the ground (no trunk or
  // leaves at head height)
  const clearCol = (u, w) => {
    if (u < 1 || w < 1 || u >= N - 1 || w >= N - 1) return false;
    const h = height[w * N + u];
    if (h <= WATER) return false;
    for (let k = 0; k < 3; k++) if (h + k < H && vox[idx(u, w, h + k)]) return false;
    return true;
  };
  // the body is about 0.7 wide: the corners of that box must be at most a step (one block) above
  // the centre's ground, so it does not stick into a wall, and have headroom too
  const walkable = (x, z) => {
    if (!clearCol(Math.floor(x), Math.floor(z))) return false;
    const h = height[Math.floor(z) * N + Math.floor(x)];
    for (const [a, b] of [[-0.35, -0.35], [0.35, -0.35], [-0.35, 0.35], [0.35, 0.35]]) {
      const u = Math.floor(x + a), w = Math.floor(z + b);
      if (!clearCol(u, w) || height[w * N + u] > h + 1) return false;
    }
    return true;
  };
  function spawnPoint(team) {
    for (let i = 0; i < 400; i++) {
      const x = team ? N * (0.62 + rand() * 0.25) : N * (0.13 + rand() * 0.25), z = N * (0.2 + rand() * 0.6);
      if (walkable(x, z)) return [Math.floor(x) + 0.5, Math.floor(z) + 0.5];
    }
    return null;
  }
  function spawn(b) {
    const s = spawnPoint(b.team);
    if (!s) { b.alive = false; b.dead = 1e9; return; }
    [b.x, b.z] = s;
    b.y = groundAt(b.x, b.z);
    b.hp = 100; b.alive = true; b.dead = 0;
    b.dir = b.head = b.team ? Math.PI : 0;
    b.turn = 0; b.turnT = 0; b.strafeT = 0;
    b.pitch = 0; b.target = null; b.nextShot = 1 + rand() * 2; b.phase = 0; b.speed = 0;
    b.goal = null;
  }
  // a block between two eye points?
  function clear(a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], len = Math.hypot(dx, dy, dz), n = Math.ceil(len * 2);
    for (let i = 1; i < n; i++) {
      const t = i / n, x = Math.floor(a[0] + dx * t), y = Math.floor(a[1] + dy * t), z = Math.floor(a[2] + dz * t);
      if (x >= 0 && z >= 0 && x < N && z < N && y >= 0 && y < H && vox[idx(x, z, y)]) return false;
    }
    return true;
  }
  const eyeOf = (b) => [b.x, b.y + 2.4, b.z];
  function startSkirmish() {
    const per = low ? 3 : 5;
    for (let t = 0; t < 2; t++) for (let i = 0; i < per; i++) {
      const b = { team: t, skill: 0.25 + rand() * 0.35 };
      spawn(b);
      bots.push(b);
    }
  }
  // turn an angle towards another by at most max (radians)
  const turnToward = (from, to, max) => {
    let d = to - from;
    d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
    return from + Math.max(-max, Math.min(max, d));
  };
  // one step that way: walkable, and at most a step up
  const canStep = (b, a, step) => {
    const nx = b.x + Math.cos(a) * step, nz = b.z + Math.sin(a) * step;
    return walkable(nx, nz) && groundAt(nx, nz) - b.y <= 1.2;
  };
  const TURNS = [0, 0.6, -0.6, 1.2, -1.2, 2.0, -2.0, Math.PI];
  // Soldiers turn at a person's pace (no snapping round from one frame to the next), keep a way
  // round an obstacle for a moment rather than trying straight on again every frame, and keep to
  // one side while strafing for a second or two: all of these made them shake on the spot.
  function think(b, dt) {
    if (!b.alive) {
      b.dead -= dt;
      if (b.dead <= 0) spawn(b);
      return;
    }
    // the nearest enemy in sight within range
    b.look = (b.look || 0) - dt;
    if (b.look <= 0) {
      b.look = 0.3;
      let best = null, bd = 48;
      for (const e of bots) {
        if (e.team === b.team || !e.alive) continue;
        const d = Math.hypot(e.x - b.x, e.z - b.z);
        if (d < bd && clear(eyeOf(b), eyeOf(e))) { bd = d; best = e; }
      }
      b.target = best;
    }
    let want;
    const e = b.target && b.target.alive ? b.target : null;
    if (e) {
      // face and shoot; drift sideways now and then
      const dx = e.x - b.x, dz = e.z - b.z, d = Math.hypot(dx, dz);
      const face = Math.atan2(dz, dx);
      b.dir = turnToward(b.dir, face, 6 * dt);
      b.pitch += (Math.atan2(e.y - b.y, d) - b.pitch) * Math.min(1, dt * 8);
      b.strafeT -= dt;
      if (b.strafeT <= 0) { b.strafeT = 1 + rand() * 1.5; b.strafeSide = rand() < 0.5 ? 1 : -1; }
      want = d > 26 ? face : face + b.strafeSide * Math.PI / 2;
      b.speed = d > 26 ? 2.2 : 0.8;
      b.nextShot -= dt;
      if (b.nextShot <= 0) {
        b.nextShot = 0.6 + rand() * 0.9;
        const hit = rand() < b.skill * (1.2 - d / 60);
        const muzzle = [b.x + Math.cos(b.dir) * 1.1, b.y + 2.0, b.z + Math.sin(b.dir) * 1.1];
        const aim = [e.x, e.y + 1.4, e.z];
        if (!hit) for (let i = 0; i < 3; i++) aim[i] += (rand() - 0.5) * 3;
        tracers.push({ a: muzzle, b: aim, t: 0.12 });
        shotCount++;
        if (hit) {
          e.hp -= rand() < 0.2 ? 100 : 35 + rand() * 15;
          if (e.hp <= 0) { e.alive = false; e.dead = 3 + rand() * 2; e.ddir = e.dir; }
        }
      }
    } else {
      // head for the enemy's side
      if (!b.goal || Math.hypot(b.goal[0] - b.x, b.goal[1] - b.z) < 3) {
        const foe = bots.filter((o) => o.team !== b.team && o.alive);
        const f = foe.length ? foe[Math.floor(rand() * foe.length)] : null;
        b.goal = f ? [f.x + (rand() - 0.5) * 16, f.z + (rand() - 0.5) * 16] : [N / 2 + (rand() - 0.5) * N * 0.5, N / 2 + (rand() - 0.5) * N * 0.5];
      }
      want = Math.atan2(b.goal[1] - b.z, b.goal[0] - b.x);
      b.speed = 2.2;
      b.pitch *= 0.9;
    }
    // walk: one block up at most, round trees and the sea
    let moved = false;
    const step = b.speed * dt;
    b.turnT -= dt;
    for (const turn of b.turnT > 0 && b.turn ? [b.turn, ...TURNS] : TURNS) {
      const a = want + turn * (b.side || 1);
      if (!canStep(b, a, step)) continue;
      if (turn !== b.turn) { b.turn = turn; b.turnT = turn ? 0.5 : 0; }
      // the way it walks turns smoothly towards that (straight there if the smooth way is blocked)
      const h = turnToward(b.head, a, 5 * dt);
      b.head = canStep(b, h, step) ? h : a;
      b.x += Math.cos(b.head) * step; b.z += Math.sin(b.head) * step;
      moved = true;
      break;
    }
    if (!e) b.dir = turnToward(b.dir, b.head, 8 * dt);
    if (!moved) { b.side = -(b.side || 1); b.goal = null; b.turnT = 0; }
    const g = groundAt(b.x, b.z);
    b.y += (g - b.y) * Math.min(1, dt * (g > b.y ? 14 : 8));   // (up and down smoothly, as the game eases a climb)
    b.phase += moved ? dt * b.speed * 3 : 0;
    b.moving = moved;
  }

  // draw one soldier the way the game does (player.c): head, torso, legs, arms and gun hang off a
  // point 2.1 blocks above the feet, turned to face where the bot looks
  function drawBot(b) {
    gl.uniform3fv(uTeam, TEAM[b.team]);
    if (!b.alive) {
      let m = translate(IDENT, b.x, b.y + 0.25, b.z);
      m = rotate(pointAt(m, Math.cos(b.ddir), 0, Math.sin(b.ddir)), 90, 0, 1, 0);
      gl.uniformMatrix4fv(uMdl, false, m);
      drawMesh(models.playerdead);
      return;
    }
    const fx = Math.cos(b.dir), fz = Math.sin(b.dir), fy = Math.tan(b.pitch);
    const base = translate(IDENT, b.x, b.y + 2.1, b.z);
    const body = rotate(pointAt(base, fx, 0, fz), 90, 0, 1, 0);
    const look = rotate(pointAt(base, fx, fy, fz), 90, 0, 1, 0);
    gl.uniformMatrix4fv(uMdl, false, look);
    drawMesh(models.playerhead);
    gl.uniformMatrix4fv(uMdl, false, body);
    drawMesh(models.playertorso);
    const T = models.playertorso, L = models.playerleg, swing = b.moving ? Math.sin(b.phase) * 40 : 0;
    for (const s of [1, -1]) {
      let m = translate(body, s * (T.xs * 0.05 - L.xs * 0.05), -T.zs * 0.1, 0);
      m = rotate(m, s * swing, 1, 0, 0);
      gl.uniformMatrix4fv(uMdl, false, m);
      drawMesh(L);
    }
    let arms = rotate(pointAt(translate(base, 0, -0.2, 0), fx, fy, fz), 90, 0, 1, 0);
    if (!b.target && b.moving) arms = rotate(arms, 45, 1, 0, 0);   // (running: gun held up)
    gl.uniformMatrix4fv(uMdl, false, arms);
    drawMesh(models.playerarms);
    gl.uniformMatrix4fv(uMdl, false, translate(arms, -0.34, 0, 1.0));
    drawMesh(models.semi);
  }
  let lines = null;
  function drawTracers(dt) {
    for (const t of tracers) t.t -= dt;
    while (tracers.length && tracers[0].t <= 0) tracers.shift();
    if (!tracers.length) return;
    const p = new Float32Array(tracers.length * 6), c = new Uint8Array(tracers.length * 8);
    tracers.forEach((t, i) => { p.set([...t.a, ...t.b], i * 6); c.set([255, 230, 120, 255, 255, 200, 80, 255], i * 8); });
    if (!lines) lines = mesh(p, c, gl.DYNAMIC_DRAW);
    else {
      gl.bindBuffer(gl.ARRAY_BUFFER, lines.pb); gl.bufferData(gl.ARRAY_BUFFER, p, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, lines.cb); gl.bufferData(gl.ARRAY_BUFFER, c, gl.DYNAMIC_DRAW);
    }
    gl.uniformMatrix4fv(uMdl, false, IDENT);
    drawMesh(lines, gl.LINES, tracers.length * 2);
  }

  // the camera: a slow orbit round the island, looking in at it, drifting gently in height and
  // distance, always well above the highest block
  let peak = WATER;
  for (let i = 0; i < N * N; i++) peak = Math.max(peak, top[i]);
  const LOOP = still ? 900 : 360;   // seconds per lap (prefers-reduced-motion: slower still)
  const closeUp = new URLSearchParams(location.search).get('flyby') === 'close';   // (tests: look at a soldier)
  function camera(time) {
    const b = closeUp && bots.find((q) => q.alive);
    if (b) return { eye: [b.x + 3, b.y + 3.2, b.z + 3], look: [b.x, b.y + 1.4, b.z] };
    const t = (time / LOOP) * Math.PI * 2;
    const r = N * (0.44 + 0.05 * Math.sin(t * 2.3));
    const x = N / 2 + r * Math.cos(t), y = N / 2 + r * Math.sin(t);
    const eye = [x, peak + 7 + 3 * Math.sin(t * 3.1 + 1), y];
    const lx = N / 2 + N * 0.1 * Math.cos(t * 1.7), ly = N / 2 + N * 0.1 * Math.sin(t * 1.3);
    return { eye, look: [lx, WATER + 4, ly] };
  }

  const scale = low ? 0.5 : Math.min(window.devicePixelRatio || 1, 1.5) * 0.75;
  function resize() {
    const w = Math.max(1, Math.round(innerWidth * scale)), h = Math.max(1, Math.round(innerHeight * scale));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }
  let last = 0, clock = rand() * LOOP, shown = false, running = false;
  const minGap = low ? 1000 / 30 - 2 : 0;
  function draw(now) {
    running = false;
    if (menu.hidden || document.hidden) { canvas.hidden = true; return; }
    canvas.hidden = false;
    running = true;
    requestAnimationFrame(draw);
    if (now - last < minGap) return;
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    clock += dt;
    for (const b of bots) think(b, dt);
    resize();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const { eye, look } = camera(clock);
    gl.uniformMatrix4fv(uM, false, mul(perspective(1.15, canvas.width / canvas.height, 0.3, 400), lookAt(eye, look)));
    gl.uniform3fv(uEye, eye);
    gl.uniformMatrix4fv(uMdl, false, IDENT);
    drawMesh(terrain);
    for (const b of bots) drawBot(b);
    drawTracers(dt);
    if (!shown) { shown = true; canvas.classList.add('on'); }
  }
  const wake = () => { if (!running) { last = 0; requestAnimationFrame(draw); } };
  // the menu comes back after a game: draw again
  new MutationObserver(wake).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', wake);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); canvas.remove(); });
  window.aosFlyby = () => ({ bots: bots.length, alive: bots.filter((b) => b.alive).length, shots: shotCount });   // (tests)
  wake();
})();
