// Chat on a phone: big enough to read (hud.c draws it at least web_text_min px tall, which the page
// sets to 12 CSS px with touch controls). Joins the test server on an emulated phone, spawns by
// tapping, and checks the size asked for and the chat's screenshot.
// Usage: node tests/chatsize.mjs <base url> <server address> [outdir]
import { chromium } from 'playwright';
const [base = 'http://localhost:8791/', address = '127.0.0.1:32899', out = '.'] = process.argv.slice(2);
let fails = 0;
const ok = (name, cond, more = '') => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${more}`); };
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const context = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' });
await context.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
const tap = async (x, y) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await page.waitForTimeout(80);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
};
await page.goto(`${base}?ip=${address}`);
let f;
while (!(f = page.frames().find((x) => x.url().includes('play.html')))) await page.waitForTimeout(200);
const st = () => f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null);
for (let t = Date.now(); Date.now() - t < 45000; await page.waitForTimeout(400)) { const s = await st(); if (s && s[14] && s[6] === 1) break; }
await tap(150, 200); await tap(150, 200);
for (let t = Date.now(); Date.now() - t < 8000; await page.waitForTimeout(300)) { const s = await st(); if (s && s[7]) break; }
await page.waitForTimeout(1500);
const size = await f.evaluate(() => { const c = document.getElementById('canvas'); return { h: c.height, ch: c.clientHeight }; });
// the size the game was asked for: 12 CSS px in canvas pixels
const want = 12 * size.h / size.ch;
// (play.js keeps what it sent as textMinSent: the size in canvas px plus the top row's share, 0.15)
const sent = await f.evaluate(() => textMinSent);
ok('the game is asked for 12 CSS px chat, under the touch buttons', Math.abs(sent - (Math.round(want * 10) / 10 + 0.15)) < 0.01, `(asked ${sent}; canvas ${size.h} px for ${size.ch} CSS px = ${want.toFixed(1)} canvas px)`);
await page.screenshot({ path: `${out}/chat-phone.png` });
await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
