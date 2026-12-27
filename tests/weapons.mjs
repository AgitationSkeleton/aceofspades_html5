// Banned weapons: the test server's motd says "SMG is disallowed"; the game should learn that,
// tell the page (localStorage), and leave the SMG off the weapon select screen. Joins through
// an --alias address of the pin, so the relay's alias path is tested too.
// Usage: node tests/weapons.mjs [address] [out.png]
// (relay: node server/relay.mjs --allow 127.0.0.1:32899 --pin 127.0.0.1:32899 --alias 10.255.255.1:32899)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const address = process.argv[2] || '10.255.255.1:32899';
const out = process.argv[3] || 'weapons.png';
const browser = await chromium.launch({
  headless: true,
  args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
await page.context().addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/play.html?ip=${address}`);
const result = (ok, what) => console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);

let connected = false;
for (let i = 0; i < 45 && !connected; i++) {
  await page.waitForTimeout(1000);
  connected = await page.evaluate(() => typeof Module !== 'undefined' && !!Module._web_state && document.getElementById('status').hidden).catch(() => false);
}
// the "Ready" menu (keyboard players): Play
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(500);
  if (await page.evaluate(() => !document.getElementById('menu').hidden)) { await page.click('#m-resume'); break; }
}
result(connected, `connected through the alias ${address}`);
// pick team 1 and the rifle (the motd comes after the login)
await page.evaluate(() => document.getElementById('canvas')?.focus?.());
const key = async (k) => { await page.keyboard.press(k); await page.waitForTimeout(700); };
const state = () => page.evaluate(() => Module._web_state());
await page.waitForTimeout(1500);
for (let i = 0; i < 6 && !((await state()) & 2); i++) {   // until logged in
  await key('Digit1');
  await page.waitForTimeout(800);
}
console.log('state after joining:', await state());
await page.waitForTimeout(4000);
const stored = await page.evaluate((a) => localStorage.getItem('aos.weaponsOff.' + a), address);
result(stored && JSON.parse(stored).mask === 2, `SMG ban learned from the motd (${stored})`);
// reopen the weapon select screen: the SMG should be gone
await page.evaluate(() => Module._web_open_screen(2));
await page.waitForTimeout(1500);
await page.screenshot({ path: out });
console.log('screenshot', out);
await key('Digit2');   // the SMG: not taken, the screen stays open
result((await page.evaluate(() => Module._web_state())) & 32, 'pressing 2 (SMG) does not pick it');
await key('Digit3');   // the shotgun: taken, the screen closes
result(!((await page.evaluate(() => Module._web_state())) & 32), 'pressing 3 (shotgun) picks it');
result(!errors.length, `no page errors ${errors.join(' | ')}`);
await browser.close();
