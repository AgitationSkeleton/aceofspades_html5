// Headless splitscreen test: two synthetic gamepads join the lobby with A, the game starts
// on a typed address, and both views connect as separate players.
// Usage: node tests/split.mjs [base url] [address] [out.png]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const base = process.argv[2] || `http://localhost:${AOS_PORT}/`;
const address = process.argv[3] || '127.0.0.1:32899';
const out = process.argv[4] || 'split.png';
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
// never lock the real mouse: headless Chrome on Windows can clip the desktop cursor
await page.context().addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.addInitScript(() => {
  window.__pads = [null, null];
  navigator.getGamepads = () => window.__pads.map((p, i) => p && { index: i, id: 'test' + i, connected: true, timestamp: 1e12 + p.t, buttons: p.b.map((v) => ({ value: v, pressed: v > 0.5 })), axes: p.a });
});
const setPad = (i, buttons = {}, axes = [0, 0, 0, 0]) => page.evaluate(([i, buttons, axes]) => {
  const b = new Array(17).fill(0);
  for (const [k, v] of Object.entries(buttons)) b[k] = v;
  window.__pads[i] = { b, a: axes, t: performance.now() };
}, [i, buttons, axes]);
const tap = async (i, btn) => { await setPad(i, { [btn]: 1 }); await page.waitForTimeout(200); await setPad(i); await page.waitForTimeout(150); };
const ok = (name, cond) => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);

await page.goto(base);
await setPad(0); await setPad(1);
await page.click('[data-go="s-multi"]');
await page.click('#s-multi [data-go="s-split"]');
await page.waitForTimeout(500);
// (ShareDoom's way: players 2, each player's controls picked; the two pads)
ok('two players by default, a row each', await page.evaluate(() => document.getElementById('split-count').value === '2' && document.querySelectorAll('#split-players .split-player').length === 2));
await page.selectOption('#split-dev0', 'pad0');
ok('the same controls twice: a warning and no start', await page.evaluate(() => !document.getElementById('split-problem').hidden && document.getElementById('split-direct').disabled));
await page.selectOption('#split-dev1', 'pad1');
ok('two pads, one each', await page.evaluate(() => document.getElementById('split-problem').hidden && !document.getElementById('split-direct').disabled));
await page.click('#split-direct');
await page.fill('#address', address);
await page.click('#direct-join');
await page.waitForTimeout(1000);
ok('URL shows ?ip=', page.url().includes('?ip='));
const frames = () => page.frames().filter((f) => f.url().includes('play.html'));
ok('two game views', frames().length === 2);

const t = Date.now();
let states = [];
while (Date.now() - t < 25000) {
  states = await Promise.all(frames().map((f) => f.evaluate(() => (Module._web_state ? Module._web_state() : -1)).catch(() => -1)));
  if (states.length === 2 && states.every((s) => s > 0 && (s & 32))) break;
  await page.waitForTimeout(500);
}
console.log(await Promise.all(frames().map((f) => f.evaluate(() => document.getElementById('status-title').textContent + ' / ' + document.getElementById('status-text').textContent + ' hidden=' + document.getElementById('status').hidden))));
ok(`both connected (${states.join(',')})`, states.length === 2 && states.every((s) => s > 0 && (s & 1)));

// each pad picks its team with the d-pad (left = team 1, up = team 2; right would spectate) and a gun
await tap(0, 14); await page.waitForTimeout(300); await tap(0, 14);
await tap(1, 12); await page.waitForTimeout(300); await tap(1, 14);
await page.waitForTimeout(2500);
states = await Promise.all(frames().map((f) => f.evaluate(() => Module._web_state()).catch(() => -1)));
ok(`both spawned with the pad d-pad (${states.join(',')})`, states.every((s) => (s & 8) && !(s & 32)));
// Browsers can hand live pad data only to the focused frame: freeze the menu page's view and let
// only the game frames see the pads. Pad 1 looking around must still turn player 2.
await page.evaluate(() => { const frozen = navigator.getGamepads(); navigator.getGamepads = () => frozen; });
for (const f of frames()) {
  await f.evaluate(() => {
    navigator.getGamepads = () => parent.__pads.map((p, i) => p && { index: i, id: 'test' + i, connected: true, timestamp: 1e12 + p.t, buttons: p.b.map((v) => ({ value: v, pressed: v > 0.5 })), axes: p.a });
  });
}
const yaw = () => frames()[1].evaluate(() => window.aosStatus()?.[19]);
const yaw0 = await yaw();
await setPad(1, {}, [0, 0, 1, 0]);
await page.waitForTimeout(800);
const yaw1 = await yaw();
ok(`pad 1 turns player 2 with the menu page's view frozen (${yaw0} -> ${yaw1})`, yaw0 !== yaw1);
await setPad(1);
// pad 1 looks around, pad 0 stays still
await setPad(1, {}, [0, 0, 1, 0]);
await page.waitForTimeout(800);
await setPad(1);
await page.screenshot({ path: out });
console.log(logs.join('\n'));
await browser.close();
