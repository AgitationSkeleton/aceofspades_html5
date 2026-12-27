// Sprinting: the host's "Fire while sprinting" rule (off by default; the client hears it), the touch
// RUN toggle (FIRE ends the run unless the rule is on; letting go of the move stick ends it), and
// the screensaver on a touch screen (no touch controls, an exit button instead).
// Usage: node tests/sprint.mjs   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const errors = [];
async function skirmish(sprintFire) {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, hasTouch: true, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    localStorage.setItem('aos.profile.1', JSON.stringify({ name: 'Runner', touchMode: 'on' }));
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${AOS_PORT}/`);
  await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById('skirmish-btn').click());
  ok('the rule is off unless chosen', sprintFire || !(await page.evaluate(() => document.getElementById('host-sprintfire').checked)));
  await page.evaluate((on) => {
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change')); e.onchange?.(); };
    set('host-mode', 'tdm'); set('host-map', 'random'); set('host-type', 'flat'); set('host-size', 'small'); set('host-bots', '0');
    document.getElementById('host-sprintfire').checked = on;
    document.getElementById('host-blockphys').checked = !on;   // (the second game also turns block physics off)
  }, sprintFire);
  await page.evaluate(() => document.getElementById('host-start').click());
  const game = () => page.frames().find((f) => f.url().includes('play.html'));
  await until(async () => (await game().evaluate(() => Module._web_state())) & 256, 90000);
  const g = game();
  ok(`block physics ${sprintFire ? 'off' : 'on'} reaches the game`, await until(async () => (await g.evaluate(() => Module._web_block_physics_on())) === (sprintFire ? 0 : 1), 15000));
  ok(`rule ${sprintFire ? 'on' : 'off'}: the game hears it`, await until(async () => (await g.evaluate(() => Module._web_sprint_fire_on())) === (sprintFire ? 1 : 0), 15000));
  // the touch RUN toggle (driven through the controls' own handlers, as a finger would)
  const cdp = await ctx.newCDPSession(page);
  const press = async (id) => {
    const [x, y] = await g.evaluate((id) => { const t = window.aosTouch, d = t.c.width / t.c.clientWidth, q = t.px(t.spot(id)); return [q.x / d, q.y / d]; }, id);
    const off = await page.evaluate(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.left, r.top]; });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + off[0], y: y + off[1], id: 3 }] });
    await page.waitForTimeout(80);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(150);
    return g.evaluate(() => window.aosTouch.sprint);
  };
  // spawn: a team, then a gun (the touch columns would take the taps until then)
  await g.evaluate(() => { if (!document.getElementById('menu').hidden) document.getElementById('m-resume').click(); });
  await page.waitForTimeout(500);
  await g.evaluate(() => Module._web_action(1)); await page.waitForTimeout(800);
  await g.evaluate(() => Module._web_action(1));
  await until(async () => (await g.evaluate(() => window.aosStatus?.()?.[6])) === 0, 15000);
  await page.waitForTimeout(1500);
  ok('RUN is a button on touch', await g.evaluate(() => window.aosTouch.present(window.aosStatus?.() || null).includes('sprint')));
  ok('RUN turns running on', await press('sprint') === true);
  const afterFire = await press('fire');
  ok(sprintFire ? 'with the rule, FIRE keeps the run' : 'FIRE ends the run (so the gun fires)', afterFire === sprintFire);
  if (afterFire) ok('RUN again turns it off', await press('sprint') === false);
  await ctx.close();
}
await skirmish(false);
await skirmish(true);

// the screensaver on a touch screen
const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById('screensaver-btn').click());
const saver = () => page.frames().find((f) => f.url().includes('screensaver=1'));
await until(async () => (await saver().evaluate(() => Module._web_state())) & 256, 90000);
await page.waitForTimeout(3000);
const s = saver();
ok('screensaver: no touch controls', await s.evaluate(() => !window.aosTouch || !window.aosTouch.active()));
ok('screensaver: an exit button shows', await s.evaluate(() => { const b = document.querySelector('.saver-exit'); return !!b && !b.hidden; }));
await page.touchscreen.tap(480, 300);
await page.waitForTimeout(500);
ok('screensaver: a tap does not bring the controls back', await s.evaluate(() => !window.aosTouch || !window.aosTouch.active()));
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
process.exit(fails ? 1 : 0);
