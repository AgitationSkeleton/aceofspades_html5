// Headless gameplay test: join, pick team and gun with the keyboard, then drive the player
// with a synthetic gamepad (pushed the way the menu page pushes real pads), open and close
// the pause menu with Start. Screenshots go to the output folder.
// Usage: node tests/play.mjs [url] [outdir]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const url = process.argv[2] || `http://localhost:${AOS_PORT}/?ip=127.0.0.1:32899`;
const outDir = process.argv[3] || '.';
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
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

const frame = async () => {
  for (;;) {
    const f = page.frames().find((x) => x.url().includes('play.html'));
    if (f) return f;
    await page.waitForTimeout(200);
  }
};
const f = await frame();
const state = () => f.evaluate(() => (Module._web_state ? Module._web_state() : -1)).catch(() => -1);
const shot = (n) => page.screenshot({ path: `${outDir}/${n}.png` });
const until = async (test, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (test(await state())) return true; await page.waitForTimeout(250); } return false; };
const pad = (buttons = {}, axes = [0, 0, 0, 0]) => {
  const b = new Array(17).fill(0);
  for (const [i, v] of Object.entries(buttons)) b[i] = v;
  return page.evaluate(([b, a]) => { window.__pad = { index: 0, id: 'test', buttons: b, axes: a }; }, [b, axes]);
};
// override the menu page's pad routing with the synthetic pad (its timestamp beats any real pad
// the headless browser can see, so a controller on the desk does not interfere)
await page.evaluate(() => {
  const real = navigator.getGamepads.bind(navigator);
  navigator.getGamepads = () => (window.__pad ? [{ index: 0, id: 'test', connected: true, timestamp: 1e12 + performance.now(), buttons: window.__pad.buttons.map((v) => ({ value: v, pressed: v > 0.5 })), axes: window.__pad.axes }] : real());
});

const ok = (name, cond) => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
ok('connected and team screen', await until((s) => (s & 1) && (s & 32), 45000));
await page.waitForTimeout(800);
if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume');
await f.click('#canvas').catch(() => {});
for (let i = 0; i < 15 && !((await state()) & 8); i++) {
  if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume');
  await page.keyboard.press('Digit1'); await page.waitForTimeout(400);
}
ok('spawned (keyboard 1, 1)', await until((s) => (s & 8) && !(s & 32), 8000));
await page.waitForTimeout(1000);
await shot('1-spawned');

// pad: look right and walk forward for a second
await pad({}, [0, -1, 0.8, 0]);
await page.waitForTimeout(1200);
await pad();
await page.waitForTimeout(300);
await shot('2-pad-moved');

// pad: RB switches tool (next), then fire a few shots with RT
await pad({ 5: 1 }); await page.waitForTimeout(150); await pad(); await page.waitForTimeout(400);
await pad({ 7: 1 }); await page.waitForTimeout(600); await pad(); await page.waitForTimeout(300);
await shot('3-pad-tool-fire');

// Start opens the pause menu, B closes it
await pad({ 9: 1 }); await page.waitForTimeout(200); await pad(); await page.waitForTimeout(300);
const menuShown = await f.evaluate(() => !document.getElementById('menu').hidden);
ok('Start opens the menu', menuShown);
await shot('4-menu');
await pad({ 13: 1 }); await page.waitForTimeout(150); await pad(); await page.waitForTimeout(150); // d-pad down: focus "Choose team"
await pad({ 13: 1 }); await page.waitForTimeout(150); await pad(); await page.waitForTimeout(150); // "Choose gun"
await pad({ 13: 1 }); await page.waitForTimeout(150); await pad(); await page.waitForTimeout(150); // "Settings"
console.log('focus:', await f.evaluate(() => document.activeElement?.id + ' state=' + Module._web_state() + ' team.disabled=' + document.getElementById('m-team').disabled));
await pad({ 0: 1 }); await page.waitForTimeout(150); await pad(); await page.waitForTimeout(300);  // open settings
const settingsShown = await f.evaluate(() => !document.getElementById('menu-settings').hidden);
ok('pad navigates to Settings', settingsShown);
await shot('5-settings');
await pad({ 1: 1 }); await page.waitForTimeout(150); await pad(); await page.waitForTimeout(200);  // B: back
await pad({ 1: 1 }); await page.waitForTimeout(150); await pad(); await page.waitForTimeout(300);  // B: close
ok('B closes the menu', await f.evaluate(() => document.getElementById('menu').hidden));
ok('still alive and connected', ((await state()) & 9) === 9);

console.log(logs.filter((l) => !/WebGL|GPU stall|emulation/.test(l)).slice(-20).join('\n'));
await browser.close();
