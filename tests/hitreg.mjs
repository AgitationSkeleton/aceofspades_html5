// Hit registration in a skirmish: the player keeps a lone bot in the crosshair (web_test_track,
// re-aimed every frame), fires when it is within 50 blocks, and the bot's health on the server says
// whether the shot counted; the host's counters (host_peek 20-26) say what it did with each hit
// report. Fails if the server refused any hit report, or fewer than a third of the shots hit.
// Usage: node tests/hitreg.mjs [chromium|firefox] [outdir]   (relay on 8781 with this build)
import { chromium, firefox } from 'playwright';
const which = process.argv[2] || 'chromium';
const BASE = `http://localhost:${process.env.AOS_PORT || 8781}/`;
const browser = await (which === 'firefox' ? firefox : chromium).launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  window.__hostlog = [];
  const W = window.Worker;
  window.Worker = function (...a) { const w = new W(...a); w.addEventListener('message', (e) => { if (e.data && e.data.type === 'log') window.__hostlog.push(e.data.text); }); return w; };
  window.Worker.prototype = W.prototype;
});
const page = await ctx.newPage(); page.setDefaultTimeout(120000);
const wlog = [];
page.on('worker', (wk) => wk.on('console', (m) => wlog.push(m.text().slice(0, 160))));
await page.goto(BASE);
await page.waitForTimeout(2000);
await page.click('#skirmish-btn');
await page.evaluate(() => { const v = (id, x) => { const e = document.getElementById(id); if (e) { e.value = x; e.dispatchEvent(new Event('change')); } }; v('host-type', 'flat'); v('host-size', 'small'); v('host-mode', 'dm'); document.getElementById('host-bots').add(new Option('1', '1')); v('host-bots', '1'); v('host-skill', '25'); v('host-skill', '30'); });
await page.click('#host-start');
for (let t = Date.now(); Date.now() - t < 300000 && !page.frames().find((f) => f.url().includes('play.html')); ) await page.waitForTimeout(1000);
console.log('game frame', !!page.frames().find((f) => f.url().includes('play.html')));
const game = () => page.frames().find((f) => f.url().includes('play.html'));
const st = () => game()?.evaluate(() => window.aosStatus?.()).catch(() => null);
for (let t = Date.now(); Date.now() - t < 180000; await page.waitForTimeout(500)) { const s = await st(); if (s && s[14]) break; }
await game().evaluate(() => document.getElementById('m-resume')?.click());
await page.waitForTimeout(500);
for (let i = 0; i < 20; i++) {
  const s = await st(); if (s?.[7] && s?.[12]) break;
  await game().click('#canvas').catch(() => {});
  await page.keyboard.press('Digit1'); await page.waitForTimeout(400); await page.keyboard.press('Digit1'); await page.waitForTimeout(800);
}
console.log('after spawn: client alive', (await st())?.[7], 'logged in', (await st())?.[12]);
await game().evaluate(() => document.getElementById('m-resume')?.click());
await page.waitForTimeout(1000);
console.log('paused?', await game().evaluate(() => !document.getElementById('menu').hidden));
const hw = page.workers().filter((x) => /host-worker/.test(x.url())); console.log('host workers:', hw.length); const w = hw[hw.length - 1];
const peekAll = () => w.evaluate(() => { const r = {}; for (let id = 0; id < 32; id++) { if (mod._host_peek(id, 9) === -9999) continue; r[id] = [0, 1, 2, 3, 4, 5].map((f) => mod._host_peek(id, f)); } return r; });
const me = await game().evaluate(() => { const p = Module._malloc(64); Module._web_zombie_status(p); const v = Module.HEAP32[(p >> 2) + 8]; Module._free(p); return v; });
let log = [];
let shots = 0, hits = 0, near = 0;
const t0 = Date.now();
while (Date.now() - t0 < 150000 && shots < 15) {
  const s0 = await st();
  if (!s0?.[7]) { await page.waitForTimeout(1000); continue; }
  if (s0[1] === 0) { await page.keyboard.press('KeyR'); await page.waitForTimeout(3000); continue; }
  const all = await peekAll();
  const m = all[me];
  const foe = Object.entries(all).find(([id, v]) => +id !== me && v[1]);
  if (!foe) { await page.waitForTimeout(500); continue; }
  const id = +foe[0], f = foe[1];
  const d = Math.hypot((f[3] - m[3]) / 10, (f[4] - m[4]) / 10);
  if (d > 50) { await page.waitForTimeout(500); continue; }
  near++;
  const vis = await game().evaluate((id) => Module._web_test_track(id, 1), id);
  await page.waitForTimeout(150);
  if (shots === 3 || shots === 6) await page.screenshot({ path: `${process.argv[3] || '.'}/hitreg-aim${shots}.png` });
  await page.mouse.move(512, 300); await page.mouse.down(); await page.waitForTimeout(60);
  await page.mouse.up();
  shots++;
  await page.waitForTimeout(700);
  const after = (await peekAll())[id];
  const hit = !after || after[2] < f[2] || !after[1];
  if (hit) hits++;
  log.push(`shot ${shots}: d ${d.toFixed(1)} foe hp ${f[2]} -> ${after?.[2]} ${hit ? 'HIT' : 'miss'}`);
}
console.log(`${which}: ${hits}/${shots} shots hit`);
console.log('server hit packets [received, accepted, sprint/clip, not allowed, not firing, no pellets, aim check]:', JSON.stringify(await w.evaluate(() => [20, 21, 22, 23, 24, 25, 26].map((f) => mod._host_peek(0, f)))));
const counters = await w.evaluate(() => [20, 21].map((f) => mod._host_peek(0, f)));
const pass = shots >= 5 && counters[0] === counters[1] && hits * 3 >= shots;
console.log(pass ? 'PASS hits register' : 'FAIL hits register', `(${hits}/${shots} shots, ${counters[1]}/${counters[0]} hit reports accepted)`);
process.exitCode = pass ? 0 : 1;
console.log(which, 'me', me, '\n' + log.join('\n'));
console.log('server players (team,alive,hp,x,y,z):', JSON.stringify(await peekAll()));
console.log('client status:', JSON.stringify(await st()));
console.log('host log:\n' + (await page.evaluate(() => window.__hostlog)).filter((l) => /join|team|spectat|invalid|kill|spawn|disconn|connect/i.test(l)).slice(0, 40).join('\n'));
await browser.close();
