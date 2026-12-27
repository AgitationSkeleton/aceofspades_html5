// Frame-rate probe: join, spawn, then count game frames for a few seconds.
// Headless Chrome renders on the CPU (SwiftShader), so compare runs with each other,
// not with a real GPU. Usage: node tests/fps.mjs [url] [seconds]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const url = process.argv[2] || `http://localhost:${AOS_PORT}/?ip=127.0.0.1:32899`;
const seconds = Number(process.argv[3] || 6);
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
// never lock the real mouse: headless Chrome on Windows can clip the desktop cursor
await page.context().addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
// FPS_PROFILE='{"resolution":"0.5"}' merges settings into player 1's profile first
if (process.env.FPS_PROFILE) {
  await page.context().addInitScript((extra) => {
    const p = JSON.parse(localStorage.getItem('aos.profile.1') || '{}');
    localStorage.setItem('aos.profile.1', JSON.stringify({ ...p, ...JSON.parse(extra) }));
  }, process.env.FPS_PROFILE);
}
await page.goto(url);
let f;
while (!(f = page.frames().find((x) => x.url().includes('play.html')))) await page.waitForTimeout(200);
const state = () => f.evaluate(() => (Module._web_state ? Module._web_state() : -1)).catch(() => -1);
for (let t = Date.now(); Date.now() - t < 45000 && !((await state()) & 32);) await page.waitForTimeout(250);
await page.waitForTimeout(800);
if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume');
await f.click('#canvas').catch(() => {});
for (let i = 0; i < 15 && !((await state()) & 8); i++) {
  if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume');
  await page.keyboard.press('Digit1'); await page.waitForTimeout(400);
}
await page.waitForTimeout(2000);
const fps = await f.evaluate((s) => new Promise((res) => {
  let n = 0; const t0 = performance.now();
  const step = () => { n++; if (performance.now() - t0 < s * 1000) requestAnimationFrame(step); else res(n / ((performance.now() - t0) / 1000)); };
  requestAnimationFrame(step);
}), seconds);
console.log(`fps ${fps.toFixed(1)} (state ${await state()})`);
await browser.close();
