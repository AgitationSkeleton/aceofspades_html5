// The game's chat line (keyboard): T opens it without typing a "t", Esc closes it without
// opening the pause menu, and Enter sends what was typed (checked in the test server's log).
// Usage: node tests/chat.mjs [address] [server.log]
// (relay on 8791: node server/relay.mjs --allow 127.0.0.1:32899 --pin 127.0.0.1:32899)
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const address = process.argv[2] || '127.0.0.1:32899';
// (default: the test piqueserver in tools/ next to the work folder)
const serverLog = process.argv[3] || fileURLToPath(new URL('../../../tools/pique-test/server.log', import.meta.url));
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
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(500);
  if (await page.evaluate(() => !document.getElementById('menu').hidden)) { await page.click('#m-resume'); break; }
}
result(connected, 'connected');
await page.evaluate(() => document.getElementById('canvas')?.focus?.());
const state = () => page.evaluate(() => Module._web_state());
for (let i = 0; i < 6 && !((await state()) & 2); i++) { await page.keyboard.press('Digit1'); await page.waitForTimeout(1200); }
await page.keyboard.press('Digit3');   // a gun, so the weapon screen is closed
await page.waitForTimeout(2500);
const typing = () => page.evaluate(() => window.aosStatus()[10]);
const menuOpen = () => page.evaluate(() => !document.getElementById('menu').hidden);

// T, then Esc: the line closes and the pause menu stays shut
await page.keyboard.press('KeyT');
await page.waitForTimeout(400);
result(await typing(), 'T opens the chat line');
await page.keyboard.type('abc');
await page.keyboard.press('Escape');
await page.waitForTimeout(600);
result(!(await typing()), 'Esc closes the chat line');
result(!(await menuOpen()), 'Esc does not open the pause menu while chatting');

// T, type, Enter: the server gets the text without a leading "t"
const word = 'zq' + Math.floor(Math.random() * 1e6);
const before = readFileSync(serverLog, 'utf8').length;
await page.keyboard.press('KeyT');
await page.waitForTimeout(400);
await page.keyboard.type(word);
await page.keyboard.press('Enter');
await page.waitForTimeout(2000);
const logged = readFileSync(serverLog, 'utf8').slice(before);
const line = logged.split(/\r?\n/).find((l) => l.includes(word)) || '';
console.log('server log:', line.trim());
result(line && !line.includes('t' + word), `sent "${word}" without the T`);

// Esc with no chat line still opens the menu
await page.keyboard.press('Escape');
await page.waitForTimeout(600);
await page.evaluate(() => document.dispatchEvent(new Event('pointerlockchange')));   // (the lock is stubbed)
await page.waitForTimeout(400);
result(await menuOpen(), 'losing the pointer outside chat still opens the pause menu');
result(!errors.length, `no page errors ${errors.join(' | ')}`);
await browser.close();
