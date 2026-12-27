// Headless touch test (docs/TOUCH-PLAN.md T1-T4): spawn by tapping the team and gun columns,
// move with the stick while swiping to look and holding Fire (three fingers at once), pick
// tools and a colour by tap, send a chat line, the dual-stick scheme, a saved layout.
// Touches are synthesized inside the headless page (CDP), never on the desktop.
// Usage: node tests/touch.mjs [url] [outdir]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const url = process.argv[2] || `http://localhost:${AOS_PORT}/?ip=127.0.0.1:32899`;
const out = process.argv[3] || '.';
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const context = await browser.newContext({ viewport: { width: 960, height: 540 }, hasTouch: true, deviceScaleFactor: 1 });
// never lock the real mouse; controls on for this test
await context.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (!localStorage.getItem('aos.profile.1')) localStorage.setItem('aos.profile.1', JSON.stringify({ name: 'Toucher', touchMode: 'on' }));
});
const page = await context.newPage();
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const cdp = await context.newCDPSession(page);
await page.goto(url);
let f;
while (!(f = page.frames().find((x) => x.url().includes('play.html')))) await page.waitForTimeout(200);
f.on?.('pageerror', () => {});
const st = () => f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null);
const ok = (name, cond, extra = '') => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`);
const until = async (test, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const s = await st(); if (s && test(s)) return s; await page.waitForTimeout(200); } return null; };
// CSS position of a control
const at = (id) => f.evaluate((id) => { const t = window.aosTouch, d = t.c.width / t.c.clientWidth, q = t.px(t.spot(id)); return [q.x / d, q.y / d]; }, id);
const touches = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id })) });
const tap = async (x, y) => { await touches('touchStart', [[x, y, 9]]); await page.waitForTimeout(80); await touches('touchEnd', []); await page.waitForTimeout(250); };

ok('team screen', !!(await until((s) => s[14] && s[6] === 1, 45000)));
ok('touch controls shown', await f.evaluate(() => window.aosTouch?.active()));
await page.waitForTimeout(500);
await tap(160, 300);   // left third: team 1
ok('gun screen by tap', !!(await until((s) => s[6] === 2, 4000)));
await tap(160, 300);   // left third: rifle
let s = await until((s) => s[7] && s[6] === 0, 6000);
ok('spawned by taps', !!s);
await page.waitForTimeout(1500);
s = await st();
const p0 = [s[16], s[18]], yaw0 = s[19];

// three fingers: move stick forward, swipe right, hold Fire
const fire = await at('fire');
await touches('touchStart', [[150, 420, 1]]);
await page.waitForTimeout(50);
await touches('touchMove', [[150, 360, 1]]);
await touches('touchStart', [[150, 360, 1], [640, 250, 2]]);
await page.waitForTimeout(50);
for (let i = 1; i <= 10; i++) {
  await touches('touchMove', [[150, 360, 1], [640 + i * 12, 250, 2]]);
  await page.waitForTimeout(30);
}
await touches('touchStart', [[150, 360, 1], [760, 250, 2], [fire[0], fire[1], 3]]);
await page.waitForTimeout(700);
s = await st();
ok('swipe turned the view', s[19] !== yaw0, `(yaw ${yaw0} -> ${s[19]})`);
await page.screenshot({ path: `${out}/t-1-three-fingers.png` });
await touches('touchEnd', []);
await page.waitForTimeout(600);
s = await st();
const moved = Math.hypot(s[16] - p0[0], s[18] - p0[1]);
ok("stick moved the player", moved > 50, `(${(moved / 100).toFixed(2)} blocks: ${p0} -> ${s[16]},${s[18]})`);

// tools and colour
const block = await at('tool1');
await tap(...block);
ok('tool bar: block', !!(await until((s) => s[0] === 1, 2000)));
const pal = await at('palette');
await tap(...pal);
const cell = await f.evaluate(() => { const r = window.aosTouch.paletteRect(), d = window.aosTouch.c.width / window.aosTouch.c.clientWidth; return [(r.x + r.cell * 2.5) / d, (r.y + r.cell * 0.5) / d]; });
await page.screenshot({ path: `${out}/t-2-palette.png` });
await tap(...cell);
const want = await f.evaluate(() => { const c = TOUCH.blockColor(2, 0); return ((c & 255) << 16) | (c & 0xff00) | ((c >> 16) & 255); });
ok('palette: colour set', !!(await until((s) => s[5] === want, 2000)));
await tap(...(await at('tool2')));
ok('tool bar: gun', !!(await until((s) => s[0] === 2, 2000)));

// chat
await tap(...(await at('chat')));
ok('chat box opens', await f.evaluate(() => !document.getElementById('chatbox').hidden));
await page.keyboard.type('hello from touch');
await f.click('#chat-send');
await page.waitForTimeout(500);
ok('chat box closes', await f.evaluate(() => document.getElementById('chatbox').hidden));

// dual stick: the look stick turns the view
await f.evaluate(() => { const p = JSON.parse(localStorage.getItem('aos.profile.1')); p.touchScheme = 'dual'; localStorage.setItem('aos.profile.1', JSON.stringify(p)); });
await f.evaluate(() => { window.aosTouch.o.profile().touchScheme = 'dual'; });
const look = await at('look');
s = await st();
const yaw1 = s[19];
await touches('touchStart', [[look[0], look[1], 4]]);
await touches('touchMove', [[look[0] + 60, look[1], 4]]);
await page.waitForTimeout(600);
await touches('touchEnd', []);
s = await st();
ok('dual: look stick turns', s[19] !== yaw1, `(yaw ${yaw1} -> ${s[19]})`);
await page.screenshot({ path: `${out}/t-3-dual.png` });

// layout: a moved control is saved and comes back after a reload
await f.evaluate(() => window.aosTouch.setSpot('fire', [300, 160, 90]));
await page.reload();
while (!(f = page.frames().find((x) => x.url().includes('play.html')))) await page.waitForTimeout(200);
await until((s) => s[14], 30000);
const spot = await f.evaluate(() => window.aosTouch.spot('fire'));
ok('layout saved', JSON.stringify(spot) === '[300,160,90]', JSON.stringify(spot));

console.log(logs.join('\n'));
await browser.close();
