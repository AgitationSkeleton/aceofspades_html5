// Saved levels: Save level / Export level from the pause menu, the Saved levels grid (play,
// export, delete), and importing a .vxl into the host map list.
// Usage: node tests/levels.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const AOS_PORT = process.env.AOS_PORT || '8791';

const outdir = process.argv[2] || '.';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 }, acceptDownloads: true });
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(1500);
const game = () => page.frames().find((f) => f.url().includes('play.html'));
const status = async () => { const f = game(); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }
const mainMenu = () => page.evaluate(() => { for (const x of document.querySelectorAll('.screen')) x.hidden = x.id !== 's-main'; screen = 's-main'; });
async function leaveGame() {
  await game()?.evaluate(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin));
  await page.waitForTimeout(1500);
}

// ---- a skirmish on a random map, then save it from the pause menu ----
await page.evaluate(() => indexedDB.deleteDatabase('aos-levels'));
await page.click('#skirmish-btn');
await page.evaluate(() => { document.getElementById('host-map').value = 'random'; document.getElementById('host-bots').value = '0'; });
await page.click('#host-start');
ok('skirmish running', await until(async () => (await status())?.[14], 60000));
const g = game();
ok('the level loads', await until(() => g.evaluate(() => !!(Module._web_state() & 256)).catch(() => false), 60000));
await g.evaluate(() => openMenu());
await page.waitForTimeout(700);
ok('Save and Export are offered in the pause menu', await g.evaluate(() => !document.getElementById('m-save').disabled && !document.getElementById('m-export').disabled));
await g.click('#m-save');
const defName = await g.inputValue('#save-name');
ok(`the name box shows a default name ("${defName}")`, /^Level /.test(defName));
await g.fill('#save-name', 'Test Base');
await g.click('#save-ok');
await until(() => g.evaluate(() => !document.getElementById('menu-main').hidden), 5000);
const list1 = await g.evaluate(async () => (await LEVELS.list()).map((l) => [l.name, l.size, l.thumb.length]));
ok(`saved to browser storage (${JSON.stringify(list1.map((l) => l.slice(0, 2)))})`, list1.length === 1 && list1[0][0] === 'Test Base' && list1[0][1] > 10000 && list1[0][2] > 1000);
// the same name again asks before replacing
await g.click('#m-save');
await g.fill('#save-name', 'TEST BASE');
await g.click('#save-ok');
await page.waitForTimeout(400);
const ask = await g.evaluate(() => [document.getElementById('save-msg').textContent, document.getElementById('save-ok').textContent]);
ok(`an existing name asks to replace ("${ask[0]}")`, /already exists/.test(ask[0]) && ask[1] === 'Replace');
await g.click('#save-ok');
await until(() => g.evaluate(() => !document.getElementById('menu-main').hidden), 5000);
ok('replacing keeps one level', (await g.evaluate(async () => (await LEVELS.list()).length)) === 1);
await g.click('#m-save');
await g.fill('#save-name', 'Test Base');
await g.click('#save-ok');
await page.waitForTimeout(400);
await g.click('#save-ok');
await until(() => g.evaluate(() => !document.getElementById('menu-main').hidden), 5000);
// export: a .vxl download that parses as a classic map
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), g.click('#m-export')]);
const vxlPath = path.join(outdir, 'exported.vxl');
await dl.saveAs(vxlPath);
const vxl = fs.readFileSync(vxlPath);
ok(`Export level downloads a .vxl (${dl.suggestedFilename()}, ${vxl.length} bytes)`, /\.vxl$/.test(dl.suggestedFilename()) && vxl.length > 10000);
ok('the exported file is a valid map', await page.evaluate((b) => LEVELS.valid(new Uint8Array(b).buffer), [...vxl]));
await leaveGame();

// ---- the Saved levels grid ----
await mainMenu();
await page.click('button[data-go="s-levels"]');
await page.waitForSelector('.level-card', { timeout: 5000 });
ok('Saved levels lists the level with a thumbnail', await page.evaluate(() => {
  const c = document.querySelectorAll('.level-card');
  return c.length === 1 && c[0].querySelector('.level-name').textContent === 'Test Base' && c[0].querySelector('img').naturalWidth === 128;
}));
await page.screenshot({ path: `${outdir}/levels.png` });
// import the exported file: added under a free name
await page.setInputFiles('#levels-file', vxlPath);
await until(() => page.evaluate(() => document.querySelectorAll('.level-card').length === 2), 5000);
const names = await page.evaluate(() => [...document.querySelectorAll('.level-name')].map((e) => e.textContent));
ok(`import adds the file under a free name (${names.join(', ')})`, names.includes('Test Base') && names.includes('exported'));
// delete asks first
const card = (n) => page.locator('.level-card', { has: page.locator('.level-name', { hasText: new RegExp(`^${n}$`) }) });
await card('exported').locator('button', { hasText: 'Delete' }).click();
ok('Delete asks to confirm', await card('exported').locator('.level-ask').isVisible());
await card('exported').locator('button.danger', { hasText: 'Delete' }).click();
await until(() => page.evaluate(() => document.querySelectorAll('.level-card').length === 1), 5000);
ok('confirmed delete removes it', (await page.evaluate(() => document.querySelectorAll('.level-card').length)) === 1);
// play: asks Skirmish or Host, then opens that setup with the level chosen
await card('Test Base').locator('button', { hasText: 'Play' }).click();
const choices = await card('Test Base').locator('button').allTextContents();
ok(`Play asks Skirmish or Host (${choices.join(', ')})`, choices.includes('Skirmish') && choices.includes('Host'));
await card('Test Base').locator('button', { hasText: 'Skirmish' }).click();
await until(() => page.evaluate(() => document.getElementById('host-map').value === 'saved:Test Base'), 5000);
ok('the Skirmish setup has the saved level chosen', await page.evaluate(() => !document.getElementById('s-host').hidden && document.getElementById('host-map').value === 'saved:Test Base'));
await page.click('#host-start');
ok('a skirmish starts on the saved level', await until(async () => (await status())?.[14], 60000));
await leaveGame();

// ---- the host map list: Import level... adds a file to saved levels and picks it ----
await mainMenu();
await page.click('#skirmish-btn');
await page.waitForTimeout(500);
await page.setInputFiles('#host-file', vxlPath);
await until(() => page.evaluate(() => document.getElementById('host-map').value.startsWith('saved:exported')), 5000);
ok(`importing from the map list picks the new level (${await page.inputValue('#host-map')})`, (await page.inputValue('#host-map')) === 'saved:exported');
ok('the map list shows saved levels', await page.evaluate(() => document.querySelectorAll('#host-saved option').length === 2));
// a file that is not a map is refused
const bad = path.join(outdir, 'bad.vxl');
fs.writeFileSync(bad, Buffer.from('not a map at all'));
await page.setInputFiles('#host-file', bad);
await page.waitForTimeout(800);
ok(`a broken file is refused (${await page.textContent('#host-status')})`, /not a classic/.test(await page.textContent('#host-status')));
fs.rmSync(bad);
fs.rmSync(vxlPath);

ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
process.exit(fails ? 1 : 0);
