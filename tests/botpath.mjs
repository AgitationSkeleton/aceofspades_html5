// Bot paths: zombies reach survivors who are hard to reach. A test map (flat ground, built here
// with web/mapgen/core.js's encoder) is saved as a level and hosted as a Zombie Infection skirmish;
// through the worker's test hook (host_test in hostserver/web/extras.c) six bots stand still as
// survivors in six set-ups and six zombies start 20-30 blocks from them:
//   box     a survivor walled into a closed box: the zombie must dig in
//   pillar  a survivor on a 1x1 pillar 10 high: dug out from under (block physics)
//   tower   a survivor on a 3x3 tower 8 high: dug out from under, or stairs dug up
//   crouch  a wall 6 high and 80 long with a 2-high opening: through it crouched, no digging
//   steps   a corridor with two steps, a 1-wide and a 2-wide gap over a deep pit, and a 2-high
//           ledge: walked, jumped and climbed, no digging
//   maze    two walled rings whose openings are far round: dug through, much shorter
// Each set-up passes when its survivor is caught (turns zombie) within its time. Also the path
// search's cost (places expanded and milliseconds a second) for these 12 bots.
// Usage: node tests/botpath.mjs [outdir]   (relay on AOS_PORT, default 8791; SKILL=45 the bots'
// skill; SHOTS=1 saves views of the zombies at work to outdir, SHOTS=tower four of one set-up;
// PHYSICS=0 with block physics off; DEBUG=1 or 2 writes the paths (and jumps) to botpath-host.log)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const AOS_PORT = process.env.AOS_PORT || '8791';
const SKILL = Number(process.env.SKILL || 45);
const PHYSICS = process.env.PHYSICS !== '0';
const outdir = process.argv[2] || '.';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }

// ---- the map: ground on z = 50 (z grows downwards), the set-ups on it ----
const sandbox = { Math, Uint8Array, Uint32Array, Int32Array, Float32Array, Array, Object, Number, String, Map, Set };
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'web/mapgen/core.js'), 'utf8'), sandbox);
const MG = sandbox.MAPGEN;
const W = 512, D = 64, G = 50;
const vox = new Uint8Array(W * W * D);
const idx = (x, y, z) => (((y << 9) | x) << 6) | z;
const fill = (x0, y0, z0, x1, y1, z1, m) => {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) vox[idx(x, y, z)] = m;
};
fill(0, 0, G, W - 1, W - 1, D - 1, 1);   // ground
// box: a hollow 7x7x6 cube round (100, 100)
fill(97, 97, 44, 103, 103, 49, 4); fill(98, 98, 45, 102, 102, 49, 0);
// pillar: 1x1, its top at z = 40
fill(200, 100, 40, 200, 100, 49, 3);
// tower: 3x3, its top at z = 42
fill(299, 99, 42, 301, 101, 49, 3);
// crouch: a wall x 115..116, y 260..340, 6 high, with a 2-high opening at y = 300
fill(115, 260, 44, 116, 340, 49, 3); fill(115, 300, 48, 116, 300, 49, 0);
// steps: a corridor (walls y = 297 and 303, closed at x = 190), from the east: ground 50, a step to
// 49 (x 225), to 48 (x 224..222), a 1-wide gap (x 221), 48 (x 220..219), a 2-wide gap (x 218..217),
// 48 (x 216), a 2-high ledge to 46 (x 215..191)
fill(190, 297, 30, 232, 297, 49, 3); fill(190, 303, 30, 232, 303, 49, 3); fill(190, 297, 30, 190, 303, 49, 3);
fill(225, 298, 49, 225, 302, 49, 2); fill(191, 298, 48, 224, 302, 49, 2); fill(191, 298, 46, 215, 302, 47, 2);
fill(221, 298, 48, 221, 302, 57, 0); fill(217, 298, 48, 218, 302, 57, 0);
// maze: an outer ring (x, y 285..315) open on the east, an inner ring (293..307) open on the west
const ring = (a, b, m) => { fill(a, a, 44, b, a, 49, m); fill(a, b, 44, b, b, 49, m); fill(a, a, 44, a, b, 49, m); fill(b, a, 44, b, b, 49, m); };
ring(285, 315, 3); fill(315, 299, 44, 315, 301, 49, 0);
ring(293, 307, 3); fill(293, 299, 44, 293, 301, 49, 0);
const colors = { 1: 0x3f8f3a, 2: 0x8a6a45, 3: 0x8c8c8c, 4: 0xb05030 };
const vxl = MG.encode({ vox, liquid: 1 }, (x, y, z, m) => {
  const c = colors[m] || 0x3f8f3a, j = ((x * 7 + y * 13 + z * 5) % 9) - 4;
  const ch = (s) => Math.max(0, Math.min(255, ((c >> s) & 255) + j * 3));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
});

// the set-ups: [name, survivor column (and the height to look down from), zombie column, seconds allowed]
const SETUPS = [
  ['box', [100, 100, 45], [100, 78], 45],
  ['pillar', [200, 100], [200, 78], 45],
  ['tower', [300, 100], [300, 75], 75],
  ['crouch', [100, 300], [132, 300], 40],
  ['steps', [200, 300], [230, 300], 45],
  ['maze', [300, 300], [268, 300], 50],
];

// ---- the game ----
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 960, height: 600 } });
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  const p = JSON.parse(localStorage.getItem('aos.profile.1') || '{}');
  localStorage.setItem('aos.profile.1', JSON.stringify({ ...p, name: 'Tester' }));
});
const page = await ctx.newPage();
const errors = [], logs = [], turned = new Map();   // (turned: bot name -> when the server said so)
page.on('pageerror', (e) => errors.push(e.message));
const answers = new Map();   // (test hook answers: id -> resolve)
page.on('console', (m) => {
  const t = m.text();
  const a = t.match(/^\[host\] TEST (\d+) (-?\d+)/);
  if (a) { answers.get(Number(a[1]))?.(Number(a[2])); answers.delete(Number(a[1])); return; }
  logs.push(t);
  const tu = t.match(/Turned: (.*)$/);
  if (tu && !turned.has(tu[1])) turned.set(tu[1], Date.now());
});
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(800);
const b64 = Buffer.from(vxl).toString('base64');
await page.evaluate(async (b) => { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); await LEVELS.put('BotPaths', u.buffer); }, b64);
console.log('(the test map is saved as a level)');
await page.click('#skirmish-btn');
await until(() => page.evaluate(() => [...document.getElementById('host-map').options].some((o) => o.value === 'saved:BotPaths')), 5000);
await page.evaluate(([skill, physics]) => {
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.onchange?.(); };
  set('host-mode', 'zombie');
  set('host-map', 'saved:BotPaths');
  set('host-bots', '12'); set('host-skill', String(skill)); set('host-time', '10');
  document.getElementById('host-blockphys').checked = physics;
}, [SKILL, PHYSICS]);
await page.click('#host-start');
// the test hook: a message to the server's worker, answered in its log ("[host] TEST id value")
let tid = 0;
async function T(op, a = 0, b = 0, c = 0, d = 0) {
  const id = ++tid;
  const answer = new Promise((resolve) => { answers.set(id, resolve); setTimeout(() => resolve(null), 5000); });
  await page.evaluate(([id, op, args]) => lanSession.host.worker.postMessage({ type: 'test', id, op, args }), [id, op, [a, b, c, d]]);
  return answer;
}
ok('the server runs', await until(() => page.evaluate(() => !!lanSession?.host?.ready), 90000));
const held = await T(12);
ok(`no zombies picked yet (held for the test: ${held})`, held === 1);
if (process.env.DEBUG) await T(13, Number(process.env.DEBUG));
const game = () => page.frames().find((f) => f.url().includes('play.html'));
ok('the game loads', await until(async () => (await game().evaluate(() => Module._web_state())) & 256, 60000));
await game().evaluate(() => { if (!document.getElementById('menu').hidden) document.getElementById('m-resume').click(); });
const status = () => game().evaluate(() => window.aosStatus());
const picker = setInterval(async () => {
  const st = await status().catch(() => null);
  if (st && (st[6] === 2 || (st[6] === 1 && !st[12]))) await game().evaluate(() => Module._web_action(1)).catch(() => {});
}, 500);
ok('the player gets into the game', await until(async () => (await status())?.[7], 60000));
let me = -1;
await until(async () => (me = await T(11)) >= 0, 10000);
await T(1, me, 1);   // (the bots leave the person alone)
const ids = [];
ok('12 bots in the game', await until(async () => {
  ids.length = 0;
  for (let k = 0; k < 12; k++) { const id = await T(8, k); if (id >= 0 && (await T(6, id, 0)) === 1) ids.push(id); }
  return ids.length === 12;
}, 30000));
const surv = ids.slice(0, 6), zomb = ids.slice(6);
for (const z of zomb) await T(5, z);   // (turned first: a round with no zombies turns somebody itself)
if (process.env.SHOTS) await T(5, me);   // (the views follow zombies: a player can only watch their own team)
ok('the round starts', (await T(4, 10)) === 1);
ok('six zombies, back in the game', await until(async () => {
  for (const z of zomb) if ((await T(6, z, 0)) !== 1 || (await T(6, z, 1)) !== 1) return false;
  return true;
}, 15000));
// survivors pinned in their set-ups first, then the zombies
for (let i = 0; i < 6; i++) {
  await T(3, surv[i], 1);
  const [x, y, z = 0] = SETUPS[i][1];
  await T(2, surv[i], x, y, z);
}
await page.waitForTimeout(500);
await T(10);
for (let i = 0; i < 6; i++) { const [x, y] = SETUPS[i][2]; await T(2, zomb[i], x, y, 0); }
const t0 = Date.now();
const names = {};   // (bot id -> name, from the server's log)
for (const l of logs) { const m = l.match(/Bot (.*) \(#(\d+)\) joined/); if (m) names[Number(m[2])] = m[1]; }
const caught = new Array(6).fill(0), atCatch = [];
const zstats = async (z) => ({ dig: await T(6, z, 5), build: await T(6, z, 6), jump: await T(6, z, 7), crouch: (await T(6, z, 8)) / 1000, plans: await T(6, z, 9), unstick: await T(6, z, 10), places: await T(6, z, 11) });
// (SHOTS=1: one view of each set-up's zombie early on; SHOTS=<set-up name>: four views of that one)
const only = SETUPS.findIndex((s) => s[0] === process.env.SHOTS);
const shots = !process.env.SHOTS ? [] : only >= 0 ? [2, 4.5, 7, 10].map((t, k) => [t, only, `botpath-${SETUPS[only][0]}-${k + 1}.png`])
  : SETUPS.map((s, i) => [2 + i * 1.5, i, `botpath-${s[0]}.png`]);
const limit = Math.max(...SETUPS.map((s) => s[3])) * 1000;
const feet = [];
while (Date.now() - t0 < limit && caught.some((c) => !c)) {
  for (let i = 0; i < 6; i++) {
    if (caught[i]) continue;
    const at = turned.get(names[surv[i]]);   // (the time the server's line came, not this loop's)
    if (at || (await T(6, surv[i], 1)) === 1) { caught[i] = ((at || Date.now()) - t0) / 1000; atCatch[i] = await zstats(zomb[i]); }
  }
  const sec = (Date.now() - t0) / 1000;
  for (const s of shots) if (!s.done && sec >= s[0]) {
    s.done = true;
    await game().evaluate((id) => Module._web_test_bodyview(id, 0.9), zomb[s[1]]);
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(outdir, s[2]) });
    await game().evaluate(() => Module._web_test_bodyview(-1, 0));
  }
  if (process.env.DEBUG && Math.floor(sec) % 5 === 0) {
    const row = [];
    for (let i = 0; i < 6; i++) row.push(`${SETUPS[i][0]}:${((await T(6, zomb[i], 2)) / 100).toFixed(0)},${((await T(6, zomb[i], 3)) / 100).toFixed(0)},${((await T(6, zomb[i], 4)) / 100).toFixed(1)}`);
    feet.push(`${sec.toFixed(0)}s ${row.join(' ')}`);
  }
  await page.waitForTimeout(600);
}
const elapsed = (Date.now() - t0) / 1000;
const st = [];   // (each zombie's counts when its survivor was caught, or at the end)
for (let i = 0; i < 6; i++) st.push(atCatch[i] || await zstats(zomb[i]));
const perf = { places: await T(7, 0), us: await T(7, 1), searches: await T(7, 2), maxTick: await T(7, 3), calls: await T(7, 4), slow: await T(7, 5) };
clearInterval(picker);
if (feet.length) console.log(feet.join('\n'));
if (process.env.DEBUG) fs.writeFileSync(path.join(outdir, 'botpath-host.log'), logs.filter((l) => l.startsWith('[host]') && !l.includes(' TEST ')).join('\n'));
console.log(`survivors ${surv.join(' ')}, zombies ${zomb.join(' ')}`);
for (let i = 0; i < 6; i++) {
  const [name, , , secs] = SETUPS[i], s = st[i], c = caught[i];
  const info = `${c ? `caught in ${c.toFixed(1)} s` : `not caught in ${elapsed.toFixed(0)} s`}; digs ${s.dig}, jumps ${s.jump}, crouched ${s.crouch.toFixed(1)} s, ${s.plans} paths (${s.places} places), ${s.unstick} unsticks`;
  let extra = true;
  if (name === 'box' || name === 'maze') extra = s.dig >= 1;
  if (name === 'crouch') extra = s.crouch > 0.3 && s.dig === 0;
  if (name === 'steps') extra = s.jump >= 2 && s.dig === 0;
  ok(`${name}: ${info}`, c && c <= secs && extra);
}
const perSec = perf.places / elapsed, msPerSec = perf.us / 1000 / elapsed;
console.log(`path search: ${perf.searches} searches, ${perf.places} places in ${(perf.us / 1000).toFixed(0)} ms over ${elapsed.toFixed(0)} s: ${perSec.toFixed(0)} places/s, ${msPerSec.toFixed(2)} ms/s for 12 bots (${(msPerSec / 12).toFixed(3)} ms/s a bot), ${(perf.us / Math.max(1, perf.places)).toFixed(2)} us a place; ${perf.calls} ticks searched, ${perf.slow} over 5 ms (the longest ${(perf.maxTick / 1000).toFixed(1)} ms, wall time, so a busy machine shows too)`);
// (not while it takes pictures: the software renderer then starves the server's worker, and the wall time shows that)
if (!process.env.SHOTS) ok(`the search stays cheap (${msPerSec.toFixed(1)} ms a second for 12 bots, under 40)`, msPerSec < 40);
ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
process.exit(fails ? 1 : 0);
