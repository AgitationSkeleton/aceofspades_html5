// Headless join test: opens the menu page with ?ip=, waits, reports the game state and
// saves a screenshot. Usage: node tests/join.mjs [url] [seconds] [out.png]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const url = process.argv[2] || `http://localhost:${AOS_PORT}/?ip=127.0.0.1:32899`;
const seconds = Number(process.argv[3] || 20);
const out = process.argv[4] || 'join.png';

const browser = await chromium.launch({
  headless: true,
  args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
// never lock the real mouse: headless Chrome on Windows can clip the desktop cursor
await page.context().addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url);
const t0 = Date.now();
let last = '';
while (Date.now() - t0 < seconds * 1000) {
  await page.waitForTimeout(1000);
  const frame = page.frames().find((f) => f.url().includes('play.html'));
  if (!frame) continue;
  const st = await frame.evaluate(() => ({
    running: typeof Module !== 'undefined' && !!Module._web_state,
    state: typeof Module !== 'undefined' && Module._web_state ? Module._web_state() : -1,
    status: document.getElementById('status').hidden ? '' : document.getElementById('status-title').textContent + ' ' + document.getElementById('status-text').textContent,
  })).catch((e) => ({ error: e.message }));
  const s = JSON.stringify(st);
  if (s !== last) { console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', s); last = s; }
}
await page.screenshot({ path: out });
console.log(logs.filter((l) => !/WebGL|GPU stall/.test(l)).slice(-40).join('\n'));
await browser.close();
