// Skirmish (an offline game against bots from the main menu) and the screensaver (bots watched by
// a spectator camera; any key ends it).
// Usage: node tests/skirmish.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const outdir = process.argv[2] || '.';
const ok = (name, cond) => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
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
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }

// ---- skirmish ----
await page.click('#skirmish-btn');
ok('Skirmish opens its setup', await page.evaluate(() => document.getElementById('host-title').textContent === 'Skirmish' && document.getElementById('host-name-row').hidden));
await page.evaluate(() => { document.getElementById('host-mode').value = 'tdm'; document.getElementById('host-bots').value = '4'; });
await page.click('#host-start');
const playing = await until(async () => (await status())?.[14], 60000);
ok('Skirmish starts the game at once', playing);
ok('no room code for a skirmish', await page.evaluate(() => !lanSession?.host?.code && !lanSession?.host?.ws));
// leave: the game page asks the menu to end it
await game()?.evaluate(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin));
await page.waitForTimeout(1500);
ok('leaving ends the skirmish', await page.evaluate(() => !lanSession && !document.getElementById('s-host').hidden));

// ---- screensaver ----
await page.evaluate(() => { for (const x of document.querySelectorAll('.screen')) x.hidden = x.id !== 's-main'; });
await page.click('#screensaver-btn');
const watching = await until(async () => { const s = await status(); return s && s[12] && s[8] === 255; }, 90000);
const s = await status();
ok(`screensaver: the game watches as a spectator (team ${s?.[8]}, camera ${s?.[9]})`, watching);
await page.waitForTimeout(4000);
await page.screenshot({ path: `${outdir}/screensaver.png` });
await page.keyboard.press('KeyQ');
await page.waitForTimeout(1000);
ok('screensaver: another key only shows how to leave', await page.evaluate(() => !!document.querySelector('#play iframe')) && await game()?.evaluate(() => !document.querySelector('.saver-exit').hidden));
await page.keyboard.press('Escape');
await page.waitForTimeout(1500);
ok('screensaver: Esc ends it and the menu comes back', await page.evaluate(() => !document.getElementById('s-main').hidden && !lanSession && !document.querySelector('#play iframe')));
ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
