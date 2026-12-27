// Far-away players keep their places: on a huge map every other player alive has a real position
// in this client (not (0, 0), the map's corner, where a server that hides distant players put them:
// bots "floating in the void", teammates missing from the minimap).
// Usage: node tests/positions.mjs   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 800, height: 500 } });
await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById('skirmish-btn').click());
await page.evaluate(() => {
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change')); e.onchange?.(); };
  set('host-mode', 'tdm'); set('host-map', 'random'); set('host-type', 'classic'); set('host-theme', 'normal'); set('host-size', 'huge'); set('host-bots', '12'); set('host-frags', '0'); set('host-time', '0');
});
await page.evaluate(() => document.getElementById('host-start').click());
let g; while (!(g = page.frames().find((f) => f.url().includes('play.html')))) await page.waitForTimeout(300);
for (let i = 0; i < 300; i++) { if ((await g.evaluate(() => Module._web_state()).catch(() => 0)) & 256) break; await page.waitForTimeout(300); }
await g.evaluate(() => { if (!document.getElementById('menu').hidden) document.getElementById('m-resume').click(); });
await page.waitForTimeout(500);
await g.evaluate(() => Module._web_action(1)); await page.waitForTimeout(800); await g.evaluate(() => Module._web_action(1));
await page.waitForTimeout(40000);   // (bots spread out over the map, many over 132 blocks away)
const samples = [];
for (let i = 0; i < 6; i++) { samples.push(await g.evaluate(() => Module._web_others_placed())); await page.waitForTimeout(3000); }
const worst = samples.reduce((w, v) => Math.min(w, (v % 1000) - Math.floor(v / 1000)), 0);
ok(`every other player alive has a place (alive/placed: ${samples.map((v) => `${Math.floor(v / 1000)}/${v % 1000}`).join(' ')})`, samples.every((v) => v > 1000) && worst === 0);
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
process.exit(fails ? 1 : 0);
