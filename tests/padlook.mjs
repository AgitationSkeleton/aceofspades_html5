// Gamepad look: the right stick turns (axis 2) and aims up and down (axis 3) in a Skirmish.
// A synthetic standard-mapping pad (navigator.getGamepads stubbed). Usage: node tests/padlook.mjs
import { chromium } from 'playwright';
const base = `http://localhost:${process.env.AOS_PORT || '8781'}/`;
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--mute-audio'] });
const ctx = await browser.newContext({ viewport: { width: 800, height: 500 } });
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  window.__pad = { a: [0, 0, 0, 0], b: new Array(17).fill(0), mapping: 'standard' };
  navigator.getGamepads = () => [{ index: 0, id: 'test pad', connected: true, mapping: window.__pad.mapping, timestamp: performance.now(), buttons: window.__pad.b.map((v) => ({ value: v, pressed: v > 0.5 })), axes: window.__pad.a }];
});
const P = await ctx.newPage();
const errors = [];
P.on('pageerror', (e) => errors.push(e.message));
await P.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
await P.waitForTimeout(1000);
await P.click('#skirmish-btn');
await P.evaluate(() => { const v = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); }; v('host-mode', 'tdm'); v('host-map', 'random'); v('host-type', 'flat'); v('host-size', 'small'); v('host-bots', '0'); v('host-time', '0'); });
await P.click('#host-start');
const game = () => P.frames().find((f) => f.url().includes('play.html'));
const st = () => game()?.evaluate(() => window.aosStatus?.()).catch(() => null);
await until(async () => (await st())?.[14], 180000);
const g = game();
for (let i = 0; i < 10; i++) { await P.waitForTimeout(400); if (await g.evaluate(() => !document.getElementById('menu').hidden).catch(() => false)) { await g.click('#m-resume').catch(() => {}); break; } }
for (let i = 0; i < 12 && !((await st())?.[7]); i++) { await g.click('#canvas').catch(() => {}); await P.keyboard.press('Digit1'); await P.waitForTimeout(600); await P.keyboard.press('Digit1'); await P.waitForTimeout(700); }
ok('spawned', (await st())?.[7]);
const hold = async (axes, ms) => { await P.evaluate((a) => { window.__pad.a = a; }, axes); await P.waitForTimeout(ms); await P.evaluate(() => { window.__pad.a = [0, 0, 0, 0]; }); await P.waitForTimeout(300); };
const s0 = await st();
await hold([0, 0, 0.9, 0], 800);
const s1 = await st();
ok(`right stick sideways turns (yaw ${s0[19]} -> ${s1[19]})`, Math.abs(s1[19] - s0[19]) > 100);
await hold([0, 0, 0, 0.9], 500);
const s2 = await st();
await hold([0, 0, 0, -0.9], 1000);
const s3 = await st();
ok(`right stick down / up aims down and up (pitch ${s1[20]} -> ${s2[20]} -> ${s3[20]})`, Math.abs(s2[20] - s1[20]) > 100 && Math.abs(s3[20] - s2[20]) > 100);
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
