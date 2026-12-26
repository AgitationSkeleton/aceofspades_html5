// Screenshots of the menu screens. Usage: node tests/menus.mjs [base url] [outdir]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)
const base = process.argv[2] || `http://localhost:${AOS_PORT}/`;
const out = process.argv[3] || '.';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
// never lock the real mouse: headless Chrome on Windows can clip the desktop cursor
await page.context().addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base);
await page.screenshot({ path: `${out}/m-main.png` });
await page.click('[data-go="s-multi"]');
await page.screenshot({ path: `${out}/m-multi.png` });
await page.click('#s-multi [data-go="s-servers"]');
await page.waitForSelector('.srv.nav', { timeout: 15000 });
await page.screenshot({ path: `${out}/m-servers.png` });
await page.evaluate(() => go('s-main'));
await page.click('#s-main [data-go="s-settings"]');
await page.click('.tab >> text=Keyboard');
await page.click('[data-bind=sprint]');
await page.keyboard.press('KeyF');
const sprint = await page.textContent('[data-bind=sprint]');
console.log(sprint === 'F' ? 'PASS rebind sprint to F' : `FAIL rebind: ${sprint}`);
const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('aos.profile.1')).keys.sprint);
console.log(saved === 70 ? 'PASS saved as GLFW 70' : `FAIL saved ${saved}`);
await page.screenshot({ path: `${out}/m-settings.png` });
console.log(errors.length ? errors.join('\n') : 'no page errors');
await browser.close();
