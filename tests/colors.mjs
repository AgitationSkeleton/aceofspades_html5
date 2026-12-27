// Block colour test: spawn, hold the block, step the colour with the arrow keys, place a
// block, screenshot each step. Usage: node tests/colors.mjs [url] [outdir]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const url = process.argv[2] || `http://localhost:${AOS_PORT}/?ip=127.0.0.1:32899`;
const out = process.argv[3] || '.';
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
// never lock the real mouse: headless Chrome on Windows can clip the desktop cursor
await page.context().addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
});
await page.goto(url);
let f;
while (!(f = page.frames().find((x) => x.url().includes('play.html')))) await page.waitForTimeout(200);
const state = () => f.evaluate(() => (Module._web_state ? Module._web_state() : -1)).catch(() => -1);
for (let t = Date.now(); Date.now() - t < 45000 && !((await state()) & 32);) await page.waitForTimeout(250);
await page.waitForTimeout(800);
if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume');
for (let i = 0; i < 15 && !((await state()) & 8); i++) {
  if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume');
  await page.keyboard.press('Digit1'); await page.waitForTimeout(400);
}
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/c-0-spawn.png` });
await page.keyboard.press('Digit2');
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/c-1-block.png` });
for (const k of ['ArrowRight', 'ArrowRight', 'ArrowDown']) { await page.keyboard.press(k); await page.waitForTimeout(250); }
await page.waitForTimeout(600);
await page.screenshot({ path: `${out}/c-2-color.png` });
console.log('state', await state());
await browser.close();
