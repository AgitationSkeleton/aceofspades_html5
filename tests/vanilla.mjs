// Vanilla 0.75 server compatibility (as ShareDoom stays compatible with Chocolate Doom): the browser
// host's extensions ("\x01" side-channel lines, 0.52 rules, 3-4 teams, physics rules...) must never
// leak into a game on an ordinary server, which sends none of those lines.
//
// One menu page, as a player would use it:
//   1. a browser Skirmish with every extension on (TDM, 3 teams, 0.52 with all its rules, block physics
//      off, ledges, climb and fire while sprinting), checked to be in force;
//   2. leave, join the vanilla piqueserver in the same page: everything back to plain 0.75; team, spawn,
//      walk, shoot, place blocks in two places and dig one of them, change gun (the server respawns us),
//      chat (also a line that starts with \x01, and the free-for-all colour, which must not be sent);
//   3. leave, join again (a second client, its map fresh from the server): the kept block is there and
//      the dug one is not;
//   and the piqueserver's log: no \x01 anywhere in what it logged during the run, our chat lines there,
//   no kick.
// Usage: node tests/vanilla.mjs [menu url] [piqueserver address] [piqueserver log]
//   defaults: http://localhost:$AOS_PORT/ (8791), 127.0.0.1:32899, ../../../tools/pique-test/logs/log.txt
//   The relay needs --allow (or --pin) for the piqueserver's address.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AOS_PORT = process.env.AOS_PORT || '8791';
const base = process.argv[2] || `http://localhost:${AOS_PORT}/`;
const server = process.argv[3] || '127.0.0.1:32899';
const here = path.dirname(fileURLToPath(import.meta.url));
const logFile = process.argv[4] || path.resolve(here, '../../../tools/pique-test/logs/log.txt');
const nonce = Math.random().toString(36).slice(2, 8);

let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
const logStart = fs.existsSync(logFile) ? fs.statSync(logFile).size : -1;

const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 800, height: 500 } });
// never lock the real mouse: headless Chrome on Windows can clip the desktop cursor
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
const page = await ctx.newPage();
page.setDefaultTimeout(120000);
const errors = [];
const logs = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => logs.push(m.text()));
const wait = (ms) => page.waitForTimeout(ms);
const game = () => page.frames().find((f) => f.url().includes('play.html'));
const G = (fn, arg) => { const f = game(); return f ? f.evaluate(fn, arg).catch(() => null) : Promise.resolve(null); };
const status = () => G(() => (window.aosStatus ? window.aosStatus() : null));
const state = async () => (await G(() => (Module._web_state ? Module._web_state() : -1))) ?? -1;
const hostState = () => G(() => Module._web_test_host_state());
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(400); } return false; }
// a synthetic pad, routed by the menu page as a real one (play.mjs): fire (RT) and the move stick
const pad = (fire, mx = 0, my = 0) => page.evaluate(([f, x, y]) => {
  const b = new Array(17).fill(0);
  b[7] = f;
  window.__pad = { buttons: b, axes: [x, y, 0, 0] };
}, [fire, mx, my]);
const padHook = () => page.evaluate(() => {
  const real = navigator.getGamepads.bind(navigator);
  navigator.getGamepads = () => (window.__pad ? [{ index: 0, id: 'test', connected: true, timestamp: 1e12 + performance.now(), buttons: window.__pad.buttons.map((v) => ({ value: v, pressed: v > 0.5 })), axes: window.__pad.axes }] : real());
});
const disconnected = () => G(() => !document.getElementById('status').hidden && /Disconnected/.test(document.getElementById('status-title').textContent));

async function resumeAndSpawn() {
  for (let i = 0; i < 10; i++) {
    await wait(400);
    if (await G(() => !document.getElementById('menu').hidden)) { await game().click('#m-resume').catch(() => {}); break; }
  }
  for (let i = 0; i < 15 && !((await state()) & 8); i++) {
    if (await G(() => !document.getElementById('menu').hidden)) await game().click('#m-resume').catch(() => {});
    await game()?.click('#canvas').catch(() => {});
    await page.keyboard.press('Digit1'); await wait(500);
    await page.keyboard.press('Digit1'); await wait(600);
  }
  return until(async () => ((await state()) & 8) && !((await state()) & 32), 15000);
}
async function leaveGame() {
  await G(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin));
  await until(() => page.evaluate(() => !document.querySelector('#play iframe')), 10000);
  await wait(1500);
}
async function joinVanilla() {
  await page.evaluate((a) => join(a), server);
  const joined = await until(async () => ((await state()) & 1) && ((await state()) & 32), 90000);
  return joined;
}

// ---------------- 1. a browser Skirmish with the extensions on ----------------
await page.goto(base);
await wait(1500);
await padHook();
await page.click('#skirmish-btn');
await page.evaluate(() => {
  const v = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); };
  const c = (id, on) => { const e = document.getElementById(id); e.checked = on; e.dispatchEvent(new Event('change')); };
  v('host-mode', 'tdm');
  v('host-version', '0.52');
  for (const b of document.querySelectorAll('#s-host [data-v052]')) { b.checked = true; b.dispatchEvent(new Event('change')); }
  v('host-map', 'random'); v('host-type', 'flat'); v('host-size', 'small');
  v('host-teams', '3');
  c('host-sprintfire', true); c('host-sprintclimb', true); c('host-ledge', true); c('host-blockphys', false);
  document.getElementById('host-bots').add(new Option('1', '1')); v('host-bots', '1'); v('host-skill', '25'); v('host-time', '0');
});
await page.click('#host-start');
ok('skirmish: the game connects to the browser host', await until(async () => (await status())?.[14], 240000));
const hostReady = await until(async () => ((await hostState()) ?? 0) & 1 && (await status())?.[25] === 3, 30000);
const sk = await status(), skh = await hostState();
const skRules = await G(() => Module._web_v052_rules());
console.log(`skirmish: mode ${sk?.[24]} teams ${sk?.[25]} pickaxe ${sk?.[27]} v052 ${skRules} host state 0x${(skh ?? 0).toString(16)}`);
ok('skirmish: the host\'s lines are in force (our host, TDM, 3 teams, 0.52 with the pickaxe, block physics off, ledges, climb sprinting)',
  hostReady && sk?.[24] === 2 && sk?.[25] === 3 && sk?.[27] === 1 && skRules > 0 && !(skh & (1 << 12)) && ((skh >> 1) & (2 | 16 | 64 | 128)) === (2 | 16 | 64 | 128));   // (fire while sprinting: not with 0.52's no-sprint rule)
await leaveGame();
ok('skirmish: leaving ends it', await page.evaluate(() => !lanSession));

// ---------------- 2. the vanilla piqueserver, same page ----------------
ok(`vanilla: joins ${server} and gets the team screen`, await joinVanilla());
await until(async () => (await status()) && (await hostState()) !== null, 15000);
const v0 = await status(), vh = await hostState();
const vRules = await G(() => Module._web_v052_rules());
const vSprintFire = await G(() => Module._web_sprint_fire_on()), vPhys = await G(() => Module._web_block_physics_on());
console.log(`vanilla: mode ${v0?.[24]} teams ${v0?.[25]} pickaxe ${v0?.[27]} v052 ${vRules} host state 0x${(vh ?? 0).toString(16)}`);
ok('vanilla: nothing of the skirmish left (not our host, CTF handling, 2 teams, no 0.52 rules, no pickaxe, block physics on, no rule bits, no tools off, not flying, no player colours)',
  v0?.[24] === 0 && v0?.[25] === 2 && v0?.[27] === 0 && vRules === 0 && vSprintFire === 0 && vPhys === 1 && vh === (1 << 12));
ok('vanilla: picks a team and gun and spawns', await resumeAndSpawn());
const s1 = await status();
ok(`vanilla: on team ${s1?.[8]} with ${s1?.[22]} health`, (s1?.[8] === 0 || s1?.[8] === 1) && s1?.[22] > 0);

// walk forward a second
await pad(0, 0, -1); await wait(1200); await pad(0); await wait(500);
const s2 = await status();
const moved = Math.hypot((s2?.[16] - s1?.[16]) / 100, (s2?.[18] - s1?.[18]) / 100);
ok(`vanilla: walks (${moved.toFixed(2)} blocks)`, moved > 0.8);

// shoot: the gun, fire for a moment
await G(() => Module._web_select_tool(2)); await wait(700);
const ammo0 = (await status())?.[1];
await pad(1); await wait(800); await pad(0); await wait(400);
const ammo1 = (await status())?.[1];
ok(`vanilla: shoots (ammo ${ammo0} -> ${ammo1})`, ammo1 < ammo0);

// the pickaxe (key 5 / tool bar 4) is not a tool on a vanilla server
await G(() => Module._web_select_tool(4)); await page.keyboard.press('Digit5'); await wait(400);
ok('vanilla: no pickaxe (key 5 does nothing)', (await status())?.[0] !== 4);

// blocks: look down ahead, place one; turn, place another; dig the first
const heights = () => G(() => {
  const s = window.aosStatus(), x0 = Math.floor(s[16] / 100), z0 = Math.floor(s[18] / 100);
  const h = {};
  for (let x = x0 - 5; x <= x0 + 5; x++) for (let z = z0 - 5; z <= z0 + 5; z++) h[`${x},${z}`] = Module._web_test_block(x, 0, z, 3);
  return h;
});
// hold fire until one block is used (frames come slowly on a capped test: a fixed press placed none or two)
let lastShown = [];   // (the block as our client showed it at once, before the server's answer)
async function placeOne() {
  const b0 = (await status())?.[3], h = await heights();
  await pad(1);
  const t = Date.now();
  while (Date.now() - t < 4000 && (await status())?.[3] >= b0) await wait(30);
  await pad(0);
  lastShown = changed(h, await heights());
  await wait(3000);   // (past the 2 s a refused block waits before it is taken back)
}
const changed = (a, b) => Object.keys(b).filter((k) => a[k] !== undefined && a[k] !== b[k]).map((k) => ({ k, from: a[k], to: b[k] }));
// (a direction where the ground is out of reach, down a slope, places nothing: then a quarter turn)
let yaw = 0;
const turn = async (a) => { await G((x) => Module._web_touch_look(x, 0), a); yaw += a; await wait(700); };
async function placeSomewhere(tries) {
  for (let i = 0; i < tries; i++) {
    const before = await heights();
    await placeOne();
    const c = changed(before, await heights());
    if (c.length) return { c, yaw };
    // (the server may refuse a block, as it would any client's: ours shows it at once and takes it
    // back, with the block count, when no confirmation comes)
    const st = await status();
    console.log(`  no block kept facing ${(yaw * 180 / Math.PI).toFixed(0)} degrees (blocks left ${st?.[3]}; shown at first ${JSON.stringify(lastShown)}; at ${st?.[16] / 100}, ${st?.[17] / 100}, ${st?.[18] / 100}): turning`);
    if (i < tries - 1) await turn(Math.PI / 2);
  }
  return { c: [], yaw };
}
await G(() => Module._web_touch_look(0, 1.0)); await wait(300);   // (down, about 57 degrees: blocks close, in the spade's reach of 4)
await G(() => Module._web_select_tool(1)); await wait(900);
const rA = await placeSomewhere(4);
const placedA = rA.c;
ok(`vanilla: a block placed and kept by the server ${JSON.stringify(placedA)}`, placedA.length === 1);
await turn(Math.PI / 2);
const rB = await placeSomewhere(3);   // (the other three directions, never on top of the first)
const placedB = rB.c;
ok(`vanilla: a second block placed and kept ${JSON.stringify(placedB)}`, placedB.length === 1);
console.log('blocks left', (await status())?.[3]);
// back to the first and dig it with the spade
await turn(rA.yaw - yaw);
await G(() => Module._web_select_tool(0)); await wait(900);
// short blows until that column is lower (two blows break a block)
for (let i = 0; i < 8 && placedA.length === 1; i++) {
  await pad(1); await wait(120); await pad(0); await wait(350);
  if ((await heights())[placedA[0].k] < placedA[0].to) break;
}
await wait(1500);
const h3 = await heights();
const dugA = placedA.length === 1 && h3[placedA[0].k] < placedA[0].to;
ok(`vanilla: the first block dug (column ${placedA[0]?.k}: ${h3[placedA[0]?.k]})`, dugA);

// change gun: the server kills and respawns us with it (the SMG is banned in the motd: the shotgun)
await G(() => Module._web_open_screen(2)); await wait(500);
await page.keyboard.press('Digit3'); await wait(500);
const gunOk = await until(async () => { const s = await status(); return s?.[15] === 2 && s?.[7]; }, 30000);
ok(`vanilla: changes gun to the shotgun and is back alive (weapon ${(await status())?.[15]})`, gunOk);

// chat: a plain line, one that starts with \x01 (sent without it), and the free-for-all colour (not sent)
await G((t) => Module.ccall('web_chat', null, ['string', 'number'], [t, 0]), `vanilla test ${nonce}`);
await G((t) => Module.ccall('web_chat', null, ['string', 'number'], [t, 0]), `\x01C ff0000 ${nonce}`);
await G(() => Module._web_set_my_color(0xff0000));
await wait(2500);
ok('vanilla: still connected and alive', ((await state()) & 9) === 9 && !(await disconnected()));
const sh = await hostState();
ok('vanilla: still no host state', sh === (1 << 12));
await leaveGame();

// ---------------- 3. a second client: the blocks as the server keeps them ----------------
ok('second client: joins', await joinVanilla());
ok('second client: the map arrives', await until(async () => ((await state()) & 256) !== 0
  && (await G((k) => { const [x, z] = k.split(',').map(Number); return Module._web_test_block(x, 0, z, 3); }, placedB[0]?.k || '0,0')) > 0, 90000));
await wait(1500);
const check = await G(([a, b]) => {
  const h = (k) => { const [x, z] = k.split(',').map(Number); return Module._web_test_block(x, 0, z, 3); };
  return { a: a ? h(a) : null, b: b ? h(b) : null };
}, [placedA[0]?.k, placedB[0]?.k]);
ok(`second client: the dug block is gone (${placedA[0]?.k}: ${check?.a}, as dug ${h3[placedA[0]?.k]})`, placedA.length === 1 && check?.a === h3[placedA[0].k]);
ok(`second client: the kept block is there (${placedB[0]?.k}: ${check?.b}, placed ${placedB[0]?.to})`, placedB.length === 1 && check?.b === placedB[0].to);
await leaveGame();

// ---------------- the piqueserver's log ----------------
await new Promise((r) => setTimeout(r, 1500));
if (logStart >= 0) {
  // (piqueserver starts a new log.txt at midnight, the old one renamed log.txt.YYYY_MM_DD)
  let buf = fs.readFileSync(logFile);
  if (buf.length < logStart) {
    const dir = path.dirname(logFile), base = path.basename(logFile);
    const old = fs.readdirSync(dir).filter((n) => n.startsWith(base + '.')).map((n) => path.join(dir, n))
      .sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0];
    buf = Buffer.concat([old ? fs.readFileSync(old).subarray(logStart) : Buffer.alloc(0), buf]);
  } else buf = buf.subarray(logStart);
  const text = buf.toString('latin1');
  ok('server log: no \\x01 in anything logged during the run', !buf.includes(1));
  ok('server log: our chat line arrived', text.includes(`vanilla test ${nonce}`));
  ok('server log: the \\x01 line arrived as plain text', text.includes(`C ff0000 ${nonce}`));
  ok('server log: no free-for-all colour line from us ("C ff0000" without the test\'s tag)', !/[^\w]C ff0000(?! [a-z0-9]{6})/.test(text));
  ok('server log: no kick or ban', !/kick|banned/i.test(text));
  console.log('--- server log during the run ---\n' + text.split('\n').filter((l) => !/stdout#info/.test(l)).join('\n'));
} else ok(`server log ${logFile} readable`, false);

ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
