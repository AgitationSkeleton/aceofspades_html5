// Voxlap-style models: join with the option on, pick a team and gun, screenshot the held gun and
// the gun select screen (each voxel should be a small square, not a huge one).
// Usage: node tests/voxlap.mjs [out-prefix]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const out = process.argv[2] || 'voxlap';
const browser = await chromium.launch({
  headless: true,
  args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
await page.context().addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  const p = JSON.parse(localStorage.getItem('aos.profile.1') || '{}');
  localStorage.setItem('aos.profile.1', JSON.stringify({ ...p, voxlapModels: true }));
});
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/play.html?ip=127.0.0.1:32899`);
const state = () => page.evaluate(() => (typeof Module !== 'undefined' && Module._web_state ? Module._web_state() : 0)).catch(() => 0);
for (let i = 0; i < 45 && !((await state()) & 1); i++) await page.waitForTimeout(1000);
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(500);
  if (await page.evaluate(() => !document.getElementById('menu').hidden)) { await page.click('#m-resume'); break; }
}
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}-team.png` });
for (let i = 0; i < 6 && !((await state()) & 2); i++) { await page.keyboard.press('Digit1'); await page.waitForTimeout(1500); }
await page.waitForTimeout(3000);
await page.screenshot({ path: `${out}-held.png` });
await page.evaluate(() => Module._web_open_screen(2));
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}-guns.png` });
console.log('state', await state(), errors.length ? 'errors: ' + errors.join(' | ') : 'no page errors');
await browser.close();
