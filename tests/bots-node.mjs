// Bots and objectives, in Node (no browser): the LAN host's SpadesX build (build-wasm/host/host.js +
// host.wasm, from scripts/build.sh) loaded as web/host-worker.js loads it, on hand-made maps, with
// no players (the network is stubbed) and a game clock that runs as fast as the machine does.
// Scenarios (each in a fresh server; times are game seconds):
//   grenade   a grenade at a bot's feet: the thrower hurt with friendly fire off and on, a team-mate only with it on
//   babel     Babel: the neutral intel on the platform at z = 1; the bots build stairs up to it,
//             take it and bring it home
//   tower     Capture the flag: the enemy intel on a 5x5 tower 12 high, nothing to walk up: built up
//   fartower  the tower with the bots 200 blocks off: blocks only near it
//   mesa      the intel on a mesa 24 high, the bots 150 off: stairs only where they reach it
//   bunker    Capture the flag: the enemy intel in a closed bunker with walls 3 thick: dug in
//   zombie    Zombie Infection, "Zombies can build", no block physics: a survivor on a 1x1 pillar 10
//             high: the zombies build up to it
//   crevice   Capture the flag: a ravine 5 wide and 12 deep across the map: bridged (or dug)
//   crevicedig  the same 6 deep with blocks off: dropped into, stairs dug up the far side
//   crevicewalk the 12-deep ravine with a strip of ground across it 30 to the side: walked round
//   ledge     off a ledge 2, 3, 4 high: landings, time at the edge, snaps
//   jitter    steady movement on random maps: snaps, step flickers, turnarounds a bot-minute
//   ditch     the bots start at the bottom of a ditch down to the water that runs the length of the map
//   ctfgen    Capture the flag on random maps (classic small): captures, and bots stalled 30 s
//   zombies6  tests/botpath.mjs's six zombie set-ups (box, pillar, tower, crouch, steps, maze)
//   babelgen  Babel on a random map (classic large)
//   walk      Capture the flag: the intel on a tower with a ramp round the far side: walked, no
//             blocks or digging
// Usage: node tests/bots-node.mjs [scenario ...]   (all by default; DEBUG=1 or 2: the bots' paths in
// the log; SKILL=45; LOG=1 prints the server's log)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = Number(process.env.SKILL || 45);
const DEBUG = Number(process.env.DEBUG || 0);

// ---- the game clock: Date.now (SpadesX's get_nanos and time()) is ours; performance.now stays real
// (the path search's own timing) ----
let clock = Date.UTC(2026, 0, 1);
Date.now = () => clock;
globalThis.self = globalThis;
globalThis.importScripts = () => {};
globalThis.location = { href: 'file:///host/' };
vm.runInThisContext(fs.readFileSync(path.join(root, 'build-wasm/host/host.js'), 'utf8') + '\n;globalThis.createHost = createHost;');
const wasmBinary = fs.readFileSync(path.join(root, 'build-wasm/host/host.wasm'));

// ---- maps: web/mapgen/core.js's encoder ----
const sandbox = { Math, Uint8Array, Uint32Array, Int32Array, Float32Array, Array, Object, Number, String, Map, Set };
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'web/mapgen/core.js'), 'utf8'), sandbox);
const MG = sandbox.MAPGEN;
const W = 512, D = 64;
function newMap(ground) {
  const vox = new Uint8Array(W * W * D);
  const idx = (x, y, z) => (((y << 9) | x) << 6) | z;
  const fill = (x0, y0, z0, x1, y1, z1, m) => {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) vox[idx(x, y, z)] = m;
  };
  fill(0, 0, ground, W - 1, W - 1, D - 1, 1);
  const colors = { 1: 0x3f8f3a, 2: 0x8a6a45, 3: 0x8c8c8c, 4: 0xb05030 };
  const encode = () => MG.encode({ vox, liquid: 1 }, (x, y, z, m) => colors[m] || 0x3f8f3a);
  return { vox, fill, encode };
}
const mapToml = (t1, t2) => ['[map]', 'author = "test"', 'description = "test"', '', '[spawnpoints]',
  `team1 = { start = [${t1[0]}, ${t1[1]}, 1], end = [${t1[2]}, ${t1[3]}, 1] }`,
  `team2 = { start = [${t2[0]}, ${t2[1]}, 1], end = [${t2[2]}, ${t2[3]}, 1] }`, ''].join('\n');
const configToml = (mode) => ['[server]', 'name = "test"', 'port = 32887', `gamemode = ${mode === 'babel' ? 2 : 0}`,
  'capture_limit = 10', 'master = false', 'maps = ["test"]', 'map_rotation_mode = "toml"', 'welcome_messages = []',
  'periodic_messages = []', '', '[teams]', 'team1 = { name = "Blue", color = [0, 0, 255] }',
  `team2 = { name = "${mode === 'zombie' ? 'Zombies' : 'Green'}", color = [0, 255, 0] }`, '', '[passwords]',
  ...['manager', 'admin', 'moderator', 'guard', 'trusted'].map((r) => `${r} = "${Math.random().toString(36).slice(2)}x"`), ''].join('\n');
const MODES = ['ctf', 'babel', 'tdm', 'dm', 'creative', 'zombie'];

// a random map, as the host makes one (web/mapgen/*.js, loaded the first time)
let mapgenLoaded = false;
function genMap(seed, type, size) {
  if (!mapgenLoaded) {
    for (const f of ['meta', 'core', 'themes', 'flora', 'terrain', 'natural', 'floating', 'city', 'western', 'trenches', 'castle', 'canyon'])
      vm.runInThisContext(fs.readFileSync(path.join(root, `web/mapgen/${f}.js`), 'utf8'), { filename: f });
    mapgenLoaded = true;
  }
  return self.MAPGEN.generate({ seed, size, type, theme: 'normal', teams: 2 });
}

async function host({ mode, vxl, toml, bots, rules = 0, off = 0, timeLimit = 0, spawns = null, teamCount = 2, friendly = 0 }) {
  const logs = [];
  const instantiateWasm = (info, receive) => { WebAssembly.instantiate(wasmBinary, info).then((r) => receive(r.instance, r.module)); return {}; };
  const mod = await createHost({ instantiateWasm, noInitialRun: true, print: (t) => logs.push(t), printErr: (t) => logs.push(t), locateFile: (f) => f });
  mod.FS.writeFile('/config.toml', configToml(mode));
  mod.FS.writeFile('/test.vxl', vxl);
  mod.FS.writeFile('/test.toml', toml);
  mod.hostSend = () => {};
  mod.callMain([]);
  if (!mod._host_running()) throw new Error('server did not start: ' + logs.slice(-5).join(' | '));
  if (spawns) for (let t = 0; t < 4; t++) mod.ccall('host_area', null, ['number', 'number', 'number', 'number', 'number'], [t, ...spawns[t]]);
  mod.ccall('host_teams', null, ['number', 'number', 'number', 'string', 'string'], [teamCount, 0xff0000, 0xffe600, 'Red', 'Yellow']);
  mod._host_rules(rules);
  mod._host_extras(MODES.indexOf(mode), bots, SKILL, 0, timeLimit, off, friendly, 1);
  const T = (op, a = 0, b = 0, c = 0, d = 0) => mod._host_test(op, a, b, c, d);
  if (DEBUG) T(13, DEBUG);
  // run the server for ms of game time (4 ms a pass, as the worker); until(): stop early
  let simMs = 0;
  const run = (ms, until, perTick) => {
    const end = simMs + ms;
    while (simMs < end) {
      for (let k = 0; k < 25; k++) { clock += 4; simMs += 4; mod._host_tick(); if (perTick) perTick(); }
      if (until && until()) return true;
    }
    return false;
  };
  const bot = (k) => T(8, k);
  const pos = (id) => ({ x: T(6, id, 2) / 100, y: T(6, id, 3) / 100, feet: T(6, id, 4) / 100 });
  const st = (id) => ({ dig: T(6, id, 5), build: T(6, id, 6), jump: T(6, id, 7), plans: T(6, id, 9), unstick: T(6, id, 10), places: T(6, id, 11), obj: T(6, id, 18), blocks: T(6, id, 17) });
  const perf = () => ({ places: T(7, 0), ms: T(7, 1) / 1000, searches: T(7, 2), maxTickMs: T(7, 3) / 1000, slowTicks: T(7, 5) });
  return { mod, T, run, bot, pos, st, perf, logs, sec: () => simMs / 1000 };
}
// (DEBUG) the blocks round a bot: its column and the 8 next to it, z = feet-6 .. feet+3 each
function around(h, id, r = 1) {
  const p = h.pos(id), cx = Math.floor(p.x), cy = Math.floor(p.y), z0 = Math.round(p.feet) - 6;
  const rows = [];
  for (let dy = -r; dy <= r; dy++) {
    const cells = [];
    for (let dx = -r; dx <= r; dx++) {
      const bits = h.T(16, cx + dx, cy + dy, z0);
      let t = '';
      for (let k = 0; k < 10; k++) t += (bits >> k) & 1 ? '#' : '.';
      cells.push(t);
    }
    rows.push(cells.join(' '));
  }
  console.log(`  #${id} at ${fmt(p)}, columns ${cx - r}..${cx + r} x ${cy - r}..${cy + r} (z ${z0}..${z0 + 9} in each, west to east, north to south):\n    ${rows.join('\n    ')}`);
}
const ids = (h, n) => { const r = []; for (let k = 0; k < n; k++) { const id = h.bot(k); if (id >= 0) r.push(id); } return r; };
const fmt = (p) => `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.feet.toFixed(1)}`;
const results = [];
function report(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
}
function dumpLog(h, name) {
  if (DEBUG || process.env.LOG) {
    const f = path.join(process.env.LOGDIR || '.', `bots-node-${name}.log`);
    fs.writeFileSync(f, h.logs.join('\n'));
    console.log(`  (log: ${f})`);
  }
}
// a team's bots ready (alive, on team): ids by team
function teams(h, n) {
  const all = ids(h, n), byTeam = [[], []];
  for (const id of all) if (h.T(6, id, 0) === 1) { const t = h.T(6, id, 1); if (t === 0 || t === 1) byTeam[t].push(id); }
  return byTeam;
}

// ---- Capture the flag on a set-up: team 0's bots go for team 1's intel; team 1's bots stand still
// and nobody fights (the test hook's ghosts) ----
async function ctfSetup(name, build, intelAt, limitSec, expect, intelZ = 0, off = 0, startBack = 60) {
  const G = 50;
  const m = newMap(G);
  build(m, G);
  const h = await host({ mode: 'ctf', vxl: m.encode(), toml: mapToml([20, 236, 40, 276], [470, 236, 490, 276]), bots: 4, off });
  h.run(3000);
  const [blue, green] = teams(h, 4);
  if (blue.length < 1) { report(name, false, 'no blue bots'); return; }
  for (const id of [...blue, ...green]) h.T(1, id, 1);   // (nobody fights)
  for (const id of green) { h.T(3, id, 1); h.T(2, id, 480, 30 + 4 * green.indexOf(id), 0); }   // (green: out of the way)
  const iz = h.T(14, 1, intelAt[0], intelAt[1], intelZ << 1);   // green's intel
  h.T(14, 0, 470, 480, 0);   // blue's out of the way
  h.T(14, 0, 30, 256, 1);    // blue's tent at home (d bit 0)
  // blue starts 60 blocks from the intel
  blue.forEach((id, k) => h.T(2, id, intelAt[0] - startBack, intelAt[1] - 3 + 3 * k, 0));
  h.T(10);
  const t0 = h.sec();
  let took = -1, cap = -1, atTake = null;
  const total = () => blue.map((id) => h.st(id)).reduce((a, s) => ({ dig: a.dig + s.dig, build: a.build + s.build }), { dig: 0, build: 0 });
  // (every block a bot puts down: how far from the intel it was; a climb far off is pointless)
  const built = blue.map((id) => h.st(id).build);
  let farthest = 0;
  h.run(limitSec * 1000, () => {
    blue.forEach((id, k) => {
      const b = h.T(6, id, 6);
      if (b > built[k] && took < 0) { const p = h.pos(id); farthest = Math.max(farthest, Math.hypot(p.x - intelAt[0], p.y - intelAt[1])); }
      built[k] = b;
    });
    if (took < 0 && h.T(15, 1, 1)) { took = h.sec() - t0; atTake = total(); }
    if (cap < 0 && h.T(15, 0, 0) > 0) { cap = h.sec() - t0; return true; }
    return false;
  });
  if (DEBUG && cap < 0) for (const id of blue) around(h, id, 2);
  const sts = blue.map((id) => h.st(id)), ps = blue.map((id) => fmt(h.pos(id)));
  const tot = sts.reduce((a, s) => ({ dig: a.dig + s.dig, build: a.build + s.build, obj: a.obj + s.obj, plans: a.plans + s.plans }), { dig: 0, build: 0, obj: 0, plans: 0 });
  const pf = h.perf();
  const ok = took >= 0 && expect(atTake, farthest);   // (what it took to reach the intel; the way home is reported too)
  report(name, ok, `intel at z ${iz}; taken ${took >= 0 ? took.toFixed(1) + ' s' : 'never'}, captured ${cap >= 0 ? cap.toFixed(1) + ' s' : 'no'}; to the intel ${atTake ? atTake.build + ' blocks, ' + atTake.dig + ' digs' : '-'}, built at most ${farthest.toFixed(0)} from it; ` +
    `(${blue.length} bots: ${tot.build} blocks, ${tot.dig} digs, ${tot.obj}/${tot.plans} objective plans; at ${ps.join(' ')}); ` +
    `search ${pf.places} places, ${pf.ms.toFixed(0)} ms over ${(h.sec() - t0).toFixed(0)} s game time, worst tick ${pf.maxTickMs.toFixed(1)} ms, ${pf.slowTicks} ticks over 5 ms`);
  dumpLog(h, name);
}

const SCEN = {
  // a grenade at a bot's feet, a team-mate and an enemy one block off, friendly fire off and on: the
  // thrower is always hurt, the team-mate only with friendly fire, the enemy always
  async grenade() {
    for (const ff of [0, 1]) {
      const G = 40, m = newMap(G);
      const h = await host({ mode: 'tdm', vxl: m.encode(), toml: mapToml([250, 250, 262, 262], [250, 250, 262, 262]), bots: 6, friendly: ff });
      h.run(4000);
      const ids = [];
      for (let k = 0; k < 6; k++) if (h.bot(k) >= 0) ids.push(h.bot(k));
      for (const id of ids) { h.T(1, id, 1); h.T(3, id, 1); }   // (left alone by the others, held still)
      const a = ids[0], team = (id) => h.T(6, id, 1);
      const mate = ids.find((i) => i !== a && team(i) === team(a)), foe = ids.find((i) => team(i) !== team(a));
      if (mate == null || foe == null) { report('grenade', false, `friendly fire ${ff}: no team-mate or enemy among ${ids.length} bots`); continue; }
      h.T(2, a, 256, 256, 0); h.T(2, mate, 257, 256, 0); h.T(2, foe, 256, 257, 0);
      h.run(500);
      const before = [a, mate, foe].map((i) => h.T(6, i, 14));
      h.T(19, a, 50, 100);
      h.run(1500);
      const after = [a, mate, foe].map((i) => h.T(6, i, 14));
      const hurt = after.map((v, k) => v < before[k] || h.T(6, [a, mate, foe][k], 0) === 0);
      report('grenade', hurt[0] && hurt[1] === !!ff && hurt[2], `friendly fire ${ff ? 'on' : 'off'}: thrower ${before[0]} -> ${after[0]}, team-mate ${before[1]} -> ${after[1]}, enemy ${before[2]} -> ${after[2]}`);
    }
  },
  async tower() {
    await ctfSetup('tower', (m, G) => m.fill(254, 254, G - 12, 258, 258, G - 1, 3), [256, 256], 180, (t) => t.build > 0);
  },
  // the tower of 'tower' with the bots 200 blocks off: blocks only near it (no stairs on the way)
  async fartower() {
    await ctfSetup('fartower', (m, G) => m.fill(254, 254, G - 12, 258, 258, G - 1, 3), [256, 256], 240, (t, far) => t.build > 0 && far < 25, 0, 0, 200);
  },
  // the intel on a mesa 24 high and 21 across with sheer sides, the bots 150 blocks off: stairs
  // only where they reach it (within its height plus a little of the edge), not on the way there
  async mesa() {
    await ctfSetup('mesa', (m, G) => m.fill(246, 246, G - 24, 266, 266, G - 1, 3), [256, 256], 300, (t, far) => t.build > 0 && far < 10 + 24 + 10, 0, 0, 150);
  },
  async bunker() {
    // a 13x13 bunker, walls and roof 3 thick, a 3-high room inside: the intel on its floor
    await ctfSetup('bunker', (m, G) => { m.fill(250, 250, G - 9, 262, 262, G - 1, 3); m.fill(253, 253, G - 3, 259, 259, G - 1, 0); },
      [256, 256], 150, (t) => t.dig > 0, 47);
  },
  async walk() {
    // the tower of 'tower', with a 2-wide ramp of steps (one block each) along its far side
    await ctfSetup('walk', (m, G) => {
      m.fill(254, 254, G - 12, 258, 258, G - 1, 3);
      for (let k = 1; k <= 12; k++) m.fill(259, 271 - k, G - k, 260, 271 - k, G - 1, 2);   // (y 270..259 at x 259..260, up to the tower's height at its corner)
      m.fill(259, 258, G - 12, 260, 258, G - 1, 2);
    }, [256, 256], 150, (t) => t.build === 0 && t.dig === 0);
  },
  // a ravine across the whole map between the bots and the intel: 5 wide (a jump takes 2), 12 deep (a
  // safe drop is 8 at most): bridged, or stairs dug down and up
  async crevice() {
    await ctfSetup('crevice', (m, G) => m.fill(220, 1, G, 224, 510, 61, 0), [256, 256], 150, (t) => t.build + t.dig > 0);
  },
  // the same, 6 deep, blocks switched off: dropped into, and stairs dug up the far side
  async crevicedig() {
    await ctfSetup('crevicedig', (m, G) => m.fill(220, 1, G, 224, 510, G + 5, 0), [256, 256], 150, (t) => t.build === 0 && t.dig > 0, 0, 16);
  },
  // the ravine of 'crevice' with a strip of ground left across it 30 blocks to the side: walked round
  async crevicewalk() {
    await ctfSetup('crevicewalk', (m, G) => { m.fill(220, 1, G, 224, 510, 61, 0); m.fill(220, 285, G, 224, 289, 61, 1); }, [256, 256], 150, (t) => t.build === 0 && t.dig === 0);
  },
  // Capture the flag on random maps (CTFGEN_TYPE, default classic; CTFGEN_SIZE, default small;
  // CTFGEN_SEEDS, default 1..4): 6 bots, nobody fights; captures, and bots stalled (within 3 blocks
  // of one place for 30 s) away from the tents
  async ctfgen() {
    const seeds = (process.env.CTFGEN_SEEDS || '1,2,3,4').split(',').map(Number);
    for (const seed of seeds) {
      const g = genMap(seed, process.env.CTFGEN_TYPE || 'classic', process.env.CTFGEN_SIZE || 'small');
      const h = await host({ mode: 'ctf', vxl: g.vxl, toml: g.toml, spawns: g.spawns, bots: 6 });
      h.run(5000);
      const all = ids(h, 6);
      for (const id of all) h.T(1, id, 1);
      h.T(10);
      const t0 = h.sec(), hist = new Map(), stalls = [];
      const z0 = [h.T(15, 7, 0), h.T(15, 7, 1), h.T(15, 4, 0), h.T(15, 4, 1)];   // (tents and intel heights: they rise when built on)
      let last = 0, high = { up: -1, f: 0 }, tentMin = [...z0];
      h.run(Number(process.env.CTFGEN_SEC || 300) * 1000, () => {
        if (h.sec() - last < 5) return false;
        last = h.sec();
        for (let t = 0; t < 2; t++) tentMin[t] = Math.min(tentMin[t], h.T(15, 7, t));
        for (const id of all) {
          const p = h.pos(id), q = hist.get(id) || [];
          // (how high over the ground it stands on blocks bots built: the highest natural block of its column)
          const nat = Math.min(...[[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]].map(([dx, dy]) => h.T(18, Math.floor(p.x + dx), Math.floor(p.y + dy)))), up = nat - p.feet;
          if (h.T(6, id, 0) === 1 && !h.T(6, id, 20) && up > (high.up ?? -1)) high = { up, f: p.feet, p: fmt(p), id, t: (h.sec() - t0).toFixed(0) };
          q.push(p);
          if (q.length > 7) q.shift();
          hist.set(id, q);
          const team = h.T(6, id, 1), bx = h.T(15, 5, team), by = h.T(15, 6, team);
          const home = Math.abs(p.x - bx) < 6 && Math.abs(p.y - by) < 6;
          if (q.length === 7 && !home && q.every((o) => Math.hypot(p.x - o.x, p.y - o.y) < 3 && Math.abs(p.feet - o.feet) < 2) && h.T(6, id, 0) === 1) {
            const k = `${id}@${Math.round(p.x)},${Math.round(p.y)}`;
            if (!stalls.some((s) => s.k === k)) { stalls.push({ k, t: (h.sec() - t0).toFixed(0), p: fmt(p), id, team, intel: h.T(6, id, 16), goal: h.T(6, id, 19) }); if (DEBUG) around(h, id, 2); }
          }
        }
        return false;
      });
      const all2 = all.map((id) => h.st(id));
      const tot = all2.reduce((a, s) => ({ dig: a.dig + s.dig, build: a.build + s.build }), { dig: 0, build: 0 });
      const pf = h.perf();
      report(`ctfgen ${g.name} seed ${seed}`, stalls.length === 0, `captures ${h.T(15, 0, 0)}:${h.T(15, 0, 1)} in ${(h.sec() - t0).toFixed(0)} s; ${tot.build} blocks, ${tot.dig} digs; ` +
        `tents z ${z0[0]},${z0[1]} (highest ${tentMin[0]},${tentMin[1]}); highest over natural ground ${high.up.toFixed(1)} (#${high.id} at ${high.p}, ${high.t} s); ` +
        `stalls: ${stalls.length ? stalls.map((s) => `#${s.id}/t${s.team}${s.intel ? ' with intel' : ''} goal ${s.goal} at ${s.p} (${s.t} s)`).join(', ') : 'none'}; search ${pf.places} places, ${pf.ms.toFixed(0)} ms, ${pf.slowTicks} ticks over 5 ms`);
      dumpLog(h, `ctfgen-${seed}`);
    }
  },
  // tests/botpath.mjs's six set-ups (block physics on), in Node: box, pillar, tower, crouch, steps,
  // maze; a zombie 20-30 blocks from each pinned survivor; struck within the time allowed
  async zombies6() {
    const G = 50, m = newMap(G), f = m.fill;
    f(97, 97, 44, 103, 103, 49, 4); f(98, 98, 45, 102, 102, 49, 0);
    f(200, 100, 40, 200, 100, 49, 3);
    f(299, 99, 42, 301, 101, 49, 3);
    f(115, 260, 44, 116, 340, 49, 3); f(115, 300, 48, 116, 300, 49, 0);
    f(190, 297, 30, 232, 297, 49, 3); f(190, 303, 30, 232, 303, 49, 3); f(190, 297, 30, 190, 303, 49, 3);
    f(225, 298, 49, 225, 302, 49, 2); f(191, 298, 48, 224, 302, 49, 2); f(191, 298, 46, 215, 302, 47, 2);
    f(221, 298, 48, 221, 302, 57, 0); f(217, 298, 48, 218, 302, 57, 0);
    const ring = (a, b, mm) => { f(a, a, 44, b, a, 49, mm); f(a, b, 44, b, b, 49, mm); f(a, a, 44, a, b, 49, mm); f(b, a, 44, b, b, 49, mm); };
    ring(285, 315, 3); f(315, 299, 44, 315, 301, 49, 0);
    ring(293, 307, 3); f(293, 299, 44, 293, 301, 49, 0);
    const SET = [['box', [100, 100, 45], [100, 78], 45], ['pillar', [200, 100], [200, 78], 45], ['tower', [300, 100], [300, 75], 75],
      ['crouch', [100, 300], [132, 300], 40], ['steps', [200, 300], [230, 300], 45], ['maze', [300, 300], [268, 300], 50]];
    const h = await host({ mode: 'zombie', vxl: m.encode(), toml: mapToml([20, 236, 40, 276], [470, 236, 490, 276]), bots: 12, timeLimit: 10 });
    h.T(12);
    h.run(9000);   // (a bot joins every half second)
    const all = ids(h, 12), surv = all.slice(0, 6), zomb = all.slice(6);
    for (const z of zomb) h.T(5, z);
    h.T(4, 10);
    h.run(3000);
    SET.forEach((st, i) => { h.T(3, surv[i], 1); h.T(2, surv[i], st[1][0], st[1][1], st[1][2] || 0); });
    h.run(500);
    h.T(10);
    SET.forEach((st, i) => h.T(2, zomb[i], st[2][0], st[2][1], 0));
    if (DEBUG) console.log(`  survivors ${surv.map((id) => `#${id} t${h.T(6, id, 1)} a${h.T(6, id, 0)} ${fmt(h.pos(id))}`).join(' ')}\n  zombies ${zomb.map((id) => `#${id} t${h.T(6, id, 1)} a${h.T(6, id, 0)} ${fmt(h.pos(id))}`).join(' ')}`);
    const t0 = h.sec(), got = new Array(6).fill(-1);
    h.run(Math.max(...SET.map((st) => st[3])) * 1000, () => {
      for (let i = 0; i < 6; i++) if (got[i] < 0 && (h.T(6, surv[i], 14) < 100 || h.T(6, surv[i], 1) === 1)) got[i] = h.sec() - t0;
      return got.every((g) => g >= 0);
    });
    const pf = h.perf();
    SET.forEach((st, i) => {
      const z = h.st(zomb[i]);
      report(`zombies6 ${st[0]}`, got[i] >= 0 && got[i] <= st[3], `struck ${got[i] >= 0 ? got[i].toFixed(1) + ' s' : 'never'} (allowed ${st[3]} s); ${z.dig} digs, ${z.build} blocks, ${z.jump} jumps, ${z.obj}/${z.plans} objective plans`);
    });
    console.log(`  (zombies6: search ${pf.places} places, ${pf.ms.toFixed(0)} ms over ${(h.sec() - t0).toFixed(0)} s, worst tick ${pf.maxTickMs.toFixed(1)} ms)`);
    dumpLog(h, 'zombies6');
  },
  // the bots start at the bottom of a ditch 2 wide down to the water (13 deep) that runs the length of
  // the map: out by digging stairs or building up
  async ditch() {
    await ctfSetup('ditch', (m, G) => m.fill(195, 1, G, 197, 510, 62, 0), [256, 256], 150, (t) => t.build + t.dig > 0);
  },
  // Steady movement: CTF on random hills maps (JITTER_SEEDS, default 1,2), 6 bots for 120 s, every
  // bot read every pass (4 ms). Counted per bot-minute: snaps (moved over 0.25 in one pass: the
  // clients see a jump), step flicker (the feet up a block and back down, or down and back up,
  // within 0.6 s, not in a jump), turnarounds (the way it goes reverses within 0.4 s at speed).
  async jitter() {
    const seeds = (process.env.JITTER_SEEDS || '1,2').split(',').map(Number);
    for (const seed of seeds) {
      const g = genMap(seed, process.env.JITTER_TYPE || 'classic', 'small');
      const h = await host({ mode: 'ctf', vxl: g.vxl, toml: g.toml, spawns: g.spawns, bots: 6 });
      h.run(5000);
      const all = ids(h, 6);
      for (const id of all) h.T(1, id, 1);
      const S = new Map(all.map((id) => [id, { hist: [], snaps: 0, flick: 0, turn: 0, n: 0, why: [] }]));
      let pass = 0;
      const sec = Number(process.env.JITTER_SEC || 120);
      h.run(sec * 1000, null, () => {
        pass++;
        for (const id of all) {
          const s = S.get(id);
          if (h.T(6, id, 0) !== 1) { s.hist.length = 0; continue; }
          const p = { x: h.T(6, id, 2) / 100, y: h.T(6, id, 3) / 100, f: h.T(6, id, 4) / 100, air: h.T(6, id, 20), t: pass };
          const q = s.hist[s.hist.length - 1];
          s.n++;
          if (q) {
            const d = Math.hypot(p.x - q.x, p.y - q.y);
            if (d > 0.25 && d < 6) { s.snaps++; if (s.why.length < 6) s.why.push(`snap ${d.toFixed(2)} at ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.f.toFixed(1)} t${(pass * 0.004).toFixed(1)}`); }
          }
          s.hist.push(p);
          if (s.hist.length > 150) s.hist.shift();
          // step flicker: a level change of 0.9+ and back within 150 passes, with no jump in between
          const L = s.hist.length;
          if (L > 2 && !p.air) {
            for (let k = L - 2; k >= 0 && p.t - s.hist[k].t < 150; k--) {
              const o = s.hist[k];
              if (o.air) break;
              if (Math.abs(o.f - p.f) < 0.05) {
                let ext = 0;
                for (let j = k + 1; j < L - 1; j++) if (Math.abs(s.hist[j].f - p.f) > Math.abs(ext)) ext = s.hist[j].f - p.f;
                if (Math.abs(ext) >= 0.9 && !s.hist.slice(k, L).some((e) => e.air)) {
                  s.flick++;
                  if (s.why.length < 12) s.why.push(`flicker ${ext.toFixed(1)} at ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.f.toFixed(1)} t${(pass * 0.004).toFixed(1)}`);
                  s.hist.splice(0, L - 1);
                }
                break;
              }
            }
          }
          // turnaround: velocity over 25 passes now against 25 passes before, both over 1.5 b/s
          if (L >= 51 && pass % 10 === 0) {
            const a = s.hist[L - 51], b = s.hist[L - 26], c = p;
            const v1 = [(b.x - a.x) / 0.1, (b.y - a.y) / 0.1], v2 = [(c.x - b.x) / 0.1, (c.y - b.y) / 0.1];
            const m1 = Math.hypot(...v1), m2 = Math.hypot(...v2);
            if (m1 > 1.5 && m2 > 1.5 && (v1[0] * v2[0] + v1[1] * v2[1]) / (m1 * m2) < -0.5) {
              s.turn++;
              if (s.why.length < 18) s.why.push(`turn at ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.f.toFixed(1)} t${(pass * 0.004).toFixed(1)}`);
            }
          }
        }
      });
      let sn = 0, fl = 0, tu = 0, n = 0;
      for (const s of S.values()) { sn += s.snaps; fl += s.flick; tu += s.turn; n += s.n; }
      const min = n * 0.004 / 60;
      report(`jitter ${g.name} seed ${seed}`, true, `${min.toFixed(1)} bot-minutes: ${(sn / min).toFixed(1)} snaps, ${(fl / min).toFixed(1)} step flickers, ${(tu / min).toFixed(1)} turnarounds a bot-minute; captures ${h.T(15, 0, 0)}:${h.T(15, 0, 1)}`);
      if (DEBUG) for (const [id, s] of S) if (s.why.length) console.log(`  #${id}: ${s.why.join('; ')}`);
      dumpLog(h, `jitter-${seed}`);
    }
  },
  // Off a ledge: a plateau 2, 3 and 4 blocks high (x < 200) with the enemy intel on the low ground; the
  // bots start 15 blocks back. Counted per bot: landings (in the air, then on the ground), the time
  // within a block and a half of the edge, and snaps (over 0.25 in one 4 ms pass)
  async ledge() {
    for (const H of [2, 3, 4]) {
      const G = 50, m = newMap(G);
      m.fill(1, 1, G - H, 199, 510, G - 1, 1);
      const h = await host({ mode: 'ctf', vxl: m.encode(), toml: mapToml([20, 236, 40, 276], [470, 236, 490, 276]), bots: 4 });
      h.run(3000);
      const [blue, green] = teams(h, 4);
      for (const id of [...blue, ...green]) h.T(1, id, 1);
      for (const id of green) { h.T(3, id, 1); h.T(2, id, 480, 30 + 4 * green.indexOf(id), 0); }
      h.T(14, 1, 230, 256, 0);
      h.T(14, 0, 470, 480, 0);
      h.T(14, 0, 30, 256, 1);
      blue.forEach((id, k) => h.T(2, id, 185, 250 + 6 * k, 0));
      h.T(10);
      const t0 = h.sec();
      const S = blue.map(() => ({ air: 0, land: 0, near: 0, snaps: 0, last: null, down: -1 }));
      h.run(25000, () => h.T(15, 1, 1) === 1, () => {
        blue.forEach((id, k) => {
          const s = S[k], air = h.T(6, id, 20), x = h.T(6, id, 2) / 100, y = h.T(6, id, 3) / 100, f = h.T(6, id, 4) / 100;
          if (!s.air && air) s.from = [x, f];
          if (s.air && !air) { s.land++; (s.ev ||= []).push(`${s.from[0].toFixed(1)}>${x.toFixed(1)} ${(f - s.from[1]).toFixed(1)}`); }
          s.air = air;
          if (Math.abs(x - 200) < 1.5) s.near += 0.004;
          if (s.down < 0 && f > G - 0.5) s.down = h.sec() - t0;
          if (s.last && Math.hypot(x - s.last[0], y - s.last[1]) > 0.25) s.snaps++;
          s.last = [x, y];
        });
      });
      const took = h.T(15, 1, 1) === 1 ? (h.sec() - t0).toFixed(1) + ' s' : 'never';
      const ok = S.every((s) => s.down >= 0 && s.land <= 2 && s.near < 1.5 && s.snaps === 0);
      report(`ledge ${H} high`, ok, `intel taken ${took}; ${S.map((s, k) => `#${blue[k]}: down at ${s.down.toFixed(1)} s, ${s.land} landings, ${s.near.toFixed(2)} s at the edge, ${s.snaps} snaps${DEBUG ? ' [' + (s.ev || []).join(', ') + ']' : ''}`).join('; ')}`);
      dumpLog(h, `ledge-${H}`);
    }
  },
  async babel(gen) {
    const G = Number(process.env.BABEL_GROUND || 40);
    let opts;
    if (gen) {   // a random map (BABEL_TYPE, default classic; BABEL_SEED; BABEL_SIZE, default large)
      const g = genMap(Number(process.env.BABEL_SEED || 1234), process.env.BABEL_TYPE || 'classic', process.env.BABEL_SIZE || 'large');
      opts = { vxl: g.vxl, toml: g.toml, spawns: g.spawns };
      console.log(`  (map: ${g.name})`);
    } else {
      opts = { vxl: newMap(G).encode(), toml: mapToml([100, 236, 130, 276], [382, 236, 412, 276]) };
    }
    const h = await host({ mode: 'babel', ...opts, bots: Number(process.env.BABEL_BOTS || 6) });
    h.run(5000);
    const [blue, green] = teams(h, 8);
    for (const id of [...blue, ...green]) h.T(1, id, 1);   // (nobody fights: the building is what is tested)
    h.T(10);
    const t0 = h.sec();
    const lim = Number(process.env.BABEL_SEC || 600);
    let took = -1, who = -1, cap = -1, best = 99, lastPrint = 0;
    h.run(lim * 1000, () => {
      for (const id of [...blue, ...green]) { const f = h.T(6, id, 4) / 100; if (h.T(6, id, 0) === 1 && f < best) best = f; }
      if (took < 0 && (h.T(15, 1, 0) || h.T(15, 1, 1))) { took = h.sec() - t0; who = h.T(15, 1, 1) ? 0 : 1; }
      if (cap < 0 && (h.T(15, 0, 0) > 0 || h.T(15, 0, 1) > 0)) { cap = h.sec() - t0; return true; }
      if (h.sec() - lastPrint >= 30) {
        lastPrint = h.sec();
        const row = [...blue, ...green].map((id) => { const s = h.st(id); return `#${id}:${fmt(h.pos(id))} b${s.blocks} +${s.build}`; });
        console.log(`  ${(h.sec() - t0).toFixed(0)} s, highest feet ${best.toFixed(1)}: ${row.join('  ')}`);
      }
      return false;
    });
    if (DEBUG) for (const id of [...blue, ...green]) around(h, id);
    const all = [...blue, ...green].map((id) => h.st(id));
    const tot = all.reduce((a, s) => ({ dig: a.dig + s.dig, build: a.build + s.build, obj: a.obj + s.obj, plans: a.plans + s.plans }), { dig: 0, build: 0, obj: 0, plans: 0 });
    const pf = h.perf();
    report(gen ? 'babelgen' : 'babel', took >= 0, `${gen ? 'random map' : 'ground z ' + G}, scores ${h.T(15, 0, 0)}:${h.T(15, 0, 1)}, ${blue.length}+${green.length} bots; highest feet ${best.toFixed(1)}; intel taken ${took >= 0 ? took.toFixed(0) + ' s (team ' + who + ')' : 'never'}, ` +
      `captured ${cap >= 0 ? cap.toFixed(0) + ' s' : 'no'}; ${tot.build} blocks, ${tot.dig} digs, ${tot.obj}/${tot.plans} objective plans; ` +
      `search ${pf.places} places, ${pf.ms.toFixed(0)} ms over ${(h.sec() - t0).toFixed(0)} s, worst tick ${pf.maxTickMs.toFixed(1)} ms, ${pf.slowTicks} ticks over 5 ms`);
    dumpLog(h, gen ? 'babelgen' : 'babel');
  },
  async babelgen() { await SCEN.babel(true); },
  // Babel with 4 teams: one neutral flag on the tower, a base per team; a team takes it home
  async babel4() {
    const G = Number(process.env.BABEL_GROUND || 40);
    const h = await host({ mode: 'babel', vxl: newMap(G).encode(), toml: mapToml([100, 236, 130, 276], [382, 236, 412, 276]), bots: 8, teamCount: 4 });
    h.run(5000);
    const all = ids(h, 8);
    for (const id of all) h.T(1, id, 1);   // (nobody fights)
    const t0 = h.sec(), lim = Number(process.env.BABEL_SEC || 600);
    const said = (re) => h.logs.some((l) => re.test(l));
    let took = -1;
    const done = h.run(lim * 1000, () => {
      if (took < 0 && said(/has the flag/)) took = h.sec() - t0;
      return said(/captured the flag for/);
    });
    const teamsOf = [...new Set(all.map((id) => h.T(6, id, 1)))].sort().join(',');
    const line = h.logs.find((l) => /captured the flag for/.test(l)) || '';
    report('babel4', done, `bots on teams ${teamsOf}; flag taken ${took >= 0 ? took.toFixed(0) + ' s' : 'never'}; ${done ? line.replace(/.*INFO: /, '') + ' at ' + (h.sec() - t0).toFixed(0) + ' s' : 'no capture in ' + lim + ' s'}`);
    dumpLog(h, 'babel4');
  },
  async zombie() {
    const G = 50;
    const m = newMap(G);
    m.fill(256, 256, G - 10, 256, 256, G - 1, 3);   // a 1x1 pillar 10 high
    // rules: 2 no block physics (no digging it out from under), 32 zombies can build
    const h = await host({ mode: 'zombie', vxl: m.encode(), toml: mapToml([20, 236, 40, 276], [470, 236, 490, 276]), bots: 4, rules: 2 | 32, timeLimit: 10 });
    h.T(12);   // (nobody picked until we say)
    h.run(3000);
    const all = ids(h, 4);
    const surv = all[0], zomb = all.slice(1);
    for (const z of zomb) h.T(5, z);
    h.T(4, 10);
    h.run(3000);
    h.T(3, surv, 1);
    h.T(2, surv, 256, 256, 0);
    zomb.forEach((z, k) => h.T(2, z, 256 - 30, 250 + 6 * k, 0));
    h.T(10);
    const t0 = h.sec();
    let caught = -1;
    // (caught: struck; with no person connected SpadesX sends no kill, so a survivor is never killed here)
    h.run(120000, () => { if (h.T(6, surv, 14) < 100 || h.T(6, surv, 1) === 1) { caught = h.sec() - t0; return true; } return false; });
    if (DEBUG) console.log(`  survivor ${fmt(h.pos(surv))} hp ${h.T(6, surv, 14)} team ${h.T(6, surv, 1)}; zombies ${zomb.map((z) => `${fmt(h.pos(z))} chase ${h.T(6, z, 15)} item ${h.T(6, z, 13)}`).join(' / ')}`);
    const sts = zomb.map((z) => h.st(z));
    const tot = sts.reduce((a, s) => ({ dig: a.dig + s.dig, build: a.build + s.build, obj: a.obj + s.obj, plans: a.plans + s.plans }), { dig: 0, build: 0, obj: 0, plans: 0 });
    const pf = h.perf();
    report('zombie', caught >= 0 && tot.build > 0, `survivor on a 1x1 pillar 10 high, ${zomb.length} zombies 30 away: struck ${caught >= 0 ? caught.toFixed(1) + ' s' : 'never'}; ` +
      `${tot.build} blocks, ${tot.dig} digs, ${tot.obj}/${tot.plans} objective plans; at ${zomb.map((z) => fmt(h.pos(z))).join(' ')}; ` +
      `search ${pf.places} places, ${pf.ms.toFixed(0)} ms over ${(h.sec() - t0).toFixed(0)} s, worst tick ${pf.maxTickMs.toFixed(1)} ms, ${pf.slowTicks} ticks over 5 ms`);
    dumpLog(h, 'zombie');
  },
};

const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCEN);
for (const n of want) {
  if (!SCEN[n]) { console.log(`unknown scenario ${n}`); process.exitCode = 1; continue; }
  const t = performance.now();
  await SCEN[n]();
  console.log(`  (${n}: ${((performance.now() - t) / 1000).toFixed(1)} s real time)`);
}
if (results.some((r) => !r.pass)) process.exitCode = 1;
