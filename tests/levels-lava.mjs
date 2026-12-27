// A level with lava: Export asks how (vanilla, keep the look, SpadesX); vanilla downloads one .vxl
// with the lava turned to water, SpadesX also a .toml; Save keeps the lava with the level.
// Usage: node tests/levels-lava.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const AOS_PORT = process.env.AOS_PORT || '8791';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 }, acceptDownloads: true });
await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(800);
await page.click('#skirmish-btn');
await page.evaluate(() => {
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change')); e.onchange?.(); };
  set('host-mode', 'tdm'); set('host-map', 'random'); set('host-type', 'canyon'); set('host-theme', 'hell'); set('host-size', 'small'); set('host-bots', '2');
});
await page.click('#host-start');
const game = () => page.frames().find((f) => f.url().includes('play.html'));
ok('the hell canyon loads', await until(async () => (await game().evaluate(() => Module._web_state())) & 256, 90000));
ok('the game knows it has lava', await until(() => game().evaluate(() => (Module._web_level_env() & 2) !== 0), 20000));
const g = game();
await g.evaluate(() => openMenu());
await until(() => g.evaluate(() => !document.getElementById('menu').hidden && !document.getElementById('m-export').disabled), 10000);
await g.click('#m-export');
ok('Export asks how', await until(() => g.evaluate(() => !document.getElementById('menu-export').hidden), 5000));
ok('and says why', /lava/.test(await g.textContent('#export-what')));
let dl = page.waitForEvent('download');
await g.click('#ex-vanilla');
const vanilla = await dl;
ok(`vanilla: one .vxl (${vanilla.suggestedFilename()})`, /\.vxl$/.test(vanilla.suggestedFilename()));
const bytes = readFileSync(await vanilla.path());
const lavaLeft = await page.evaluate((arr) => {
  const b = new Uint8Array(arr); let i = 0, col = 0, n = 0;
  while (i < b.length && col < 262144) { const N = b[i], S = b[i + 1], E = b[i + 2]; let o = i + 4;
    for (let z = S; z <= E; z++, o += 4) if (z === 63 && b[o + 2] > 120 && b[o + 2] > b[o] + 80) n++;
    if (N === 0) { i = o; col++; continue; } const bottom = N - 1 - (E - S + 1), next = i + N * 4, A = b[next + 3];
    for (let k = 0; k < bottom; k++, o += 4) if (A - bottom + k === 63 && b[o + 2] > 120 && b[o + 2] > b[o] + 80) n++; i = next; }
  return LEVELS.valid(b.buffer) ? n : -1;
}, [...bytes]);
ok(`vanilla: a valid .vxl with no lava left (${lavaLeft})`, lavaLeft === 0);
ok('back to the pause menu', await g.evaluate(() => !document.getElementById('menu-main').hidden));
await g.click('#m-export');
const names = [];
page.on('download', (d) => names.push(d.suggestedFilename()));
await g.click('#ex-spadesx');
ok(`SpadesX: a .vxl and a .toml (${names.join(', ')})`, await until(() => names.some((n) => /\.vxl$/.test(n)) && names.some((n) => /\.toml$/.test(n)), 5000));
// Save keeps the lava
await g.click('#m-save');
await g.fill('#save-name', 'Lava test');
await g.click('#save-ok');
ok('the saved level keeps its lava', await until(() => page.evaluate(() => LEVELS.get('Lava test').then((l) => !!l?.meta?.lava)), 10000));
await page.evaluate(() => LEVELS.remove('Lava test'));
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
process.exit(fails ? 1 : 0);
