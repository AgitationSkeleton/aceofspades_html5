// The player's own game files and the dot sights (custom.js): a file added in Settings > Files and
// the "Dot only" sights are in the game's file system when it starts, and aiming shows the dot.
// Usage: node tests/customfiles.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const out = process.argv[2] || '.';
let fails = 0;
const ok = (name, cond, more = '') => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${more}`); };
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const page = await ctx.newPage();
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(1500);

// Settings > Files: the tab, the sights choice, a file added (a 4x4 red png as png/target.png)
await page.click('[data-go="s-settings"]');
await page.click('#settings-root .tab[data-tab="files"]');
ok('Settings has a Files tab with the iron sights choice', await page.evaluate(() => [...document.querySelectorAll('#settings-root select')].some((s) => [...s.options].some((o) => o.value === 'dot'))));
const added = await page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = c.height = 4;
  const g = c.getContext('2d'); g.fillStyle = '#ff0000'; g.fillRect(0, 0, 4, 4);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const r = await CUSTOM.add([new File([blob], 'target.png'), new File(['x'], 'evil.exe'), new File(['x'], '..png')]);
  return { r, list: await CUSTOM.list() };
});
ok('a png goes in as png/target.png; other files are skipped', added.r.added === 1 && added.r.skipped === 2 && added.list.some((f) => f.path === 'png/target.png'), JSON.stringify(added.r));
await page.evaluate(() => { const p = AOS.loadProfile(1); p.sights = 'dot'; AOS.saveProfile(1, p); });
ok('the Files tab lists it', await page.evaluate(async () => { document.querySelector('#settings-root .tab[data-tab="general"]').click(); document.querySelector('#settings-root .tab[data-tab="files"]').click(); await new Promise((r) => setTimeout(r, 300)); return document.querySelector('.custom-files').textContent.includes('png/target.png'); }));
await page.click('#s-settings [data-back]');

// a skirmish: the files are in the game's file system
await page.click('#skirmish-btn');
await page.click('#host-start');
for (let t = Date.now(); Date.now() - t < 300000 && !page.frames().find((f) => f.url().includes('play.html')); ) await page.waitForTimeout(1000);
const game = () => page.frames().find((f) => f.url().includes('play.html'));
const st = () => game()?.evaluate(() => window.aosStatus?.()).catch(() => null);
for (let t = Date.now(); Date.now() - t < 180000; await page.waitForTimeout(500)) { const s = await st(); if (s && s[14]) break; }
const fsInfo = await game().evaluate(() => {
  const fs = Module.FS || FS;
  const size = (p) => { try { return fs.stat(p).size; } catch (e) { return -1; } };
  return { target: size('/png/target.png'), semi: size('/png/semi.png'), smg: size('/png/smg.png') };
});
ok('the custom file replaced the game\'s', fsInfo.target > 0 && fsInfo.target < 400, JSON.stringify(fsInfo));
ok('the dot sights replaced the iron sights', fsInfo.semi > 0 && fsInfo.semi < 20000 && fsInfo.smg === fsInfo.semi);
// spawn and aim: a screenshot of the dot
await game().evaluate(() => document.getElementById('m-resume')?.click());
for (let i = 0; i < 20; i++) {
  const s = await st(); if (s?.[7] && s?.[12]) break;
  await game().click('#canvas').catch(() => {});
  await page.keyboard.press('Digit1'); await page.waitForTimeout(400); await page.keyboard.press('Digit1'); await page.waitForTimeout(800);
}
await page.mouse.move(512, 300);
await page.mouse.down({ button: 'right' });
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/custom-dot.png` });
await page.mouse.up({ button: 'right' });
await page.evaluate(() => CUSTOM.clear());
ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
