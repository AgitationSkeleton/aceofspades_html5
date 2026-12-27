// one quick Skirmish start, printing the console, page errors and frames (for a test that hangs)
import { chromium } from 'playwright';
const base = process.env.BASE || `http://localhost:${process.env.AOS_PORT || '8781'}/`;
const out = process.argv[2] || '.';
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const P = await ctx.newPage();
P.on('console', (m) => console.log(`console ${m.type()}: ${m.text().slice(0, 300)}`));
P.on('pageerror', (e) => console.log(`pageerror: ${e.message}`));
P.on('requestfailed', (r) => console.log(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
await P.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
await P.waitForTimeout(2000);
await P.click('#skirmish-btn');
await P.waitForTimeout(500);
await P.click('#host-start');
for (let i = 0; i < 12; i++) {
  await P.waitForTimeout(10000);
  const f = P.frames().find((x) => x.url().includes('play.html'));
  const st = f ? await f.evaluate(() => (window.aosStatus ? window.aosStatus() : 'no aosStatus')).catch((e) => 'err ' + e.message) : 'no frame';
  console.log(`t=${(i + 1) * 10}s frames=${P.frames().map((x) => x.url().replace(base, '')).join(' | ')} status=${JSON.stringify(st)}`);
  if (Array.isArray(st) && st[14]) break;
}
await P.screenshot({ path: `${out}/diag.png` });
await browser.close();
