// Headless test of touch splitscreen (T5) and a phone (T6). Touches are synthesized inside the
// headless page (CDP), never on the desktop; pointer lock is stubbed.
// Usage: node tests/touchsplit.mjs [base url] [address] [outdir]
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const base = process.argv[2] || `http://localhost:${AOS_PORT}/`;
const address = process.argv[3] || '127.0.0.1:32899';
const out = process.argv[4] || '.';
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ok = (name, cond, extra = '') => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`);
const stub = () => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; };

// ---- two touch players on one tablet ----
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 700 }, hasTouch: true });
  await context.addInitScript(stub);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const touches = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id })) });
  const tap = async (x, y) => { await touches('touchStart', [[x, y, 9]]); await page.waitForTimeout(80); await touches('touchEnd', []); await page.waitForTimeout(300); };
  await page.goto(base);
  await page.click('#s-main >> text=Multiplayer');   // (Splitscreen is in the Multiplayer menu)
  await page.click('#s-multi >> text=Splitscreen');
  await page.waitForTimeout(400);
  await page.selectOption('#split-dev0', 'touch');
  await page.selectOption('#split-dev1', 'touch');
  ok('two touch players (a touch screen can be shared)', await page.evaluate(() => document.getElementById('split-problem').hidden && !document.getElementById('facing-row').hidden));
  ok('two on one touch screen face each other by default', await page.evaluate(() => document.getElementById('facing').value === 'opposite'));
  await page.click('#split-direct');
  await page.fill('#address', address);
  await page.click('#direct-join');
  const frames = () => page.frames().filter((f) => f.url().includes('play.html'));
  const sts = () => Promise.all(frames().map((f) => f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null)));
  let s;
  for (let t = Date.now(); Date.now() - t < 45000; await page.waitForTimeout(400)) {
    s = await sts();
    if (s.length === 2 && s.every((x) => x && x[14] && x[6] === 1)) break;
  }
  ok('both views on the team screen', s.length === 2 && s.every((x) => x && x[6] === 1));
  ok('player 2 faces the other way', await page.evaluate(() => document.querySelectorAll('#play iframe')[1].classList.contains('facing')));
  ok('player 2 has the top half (across the device), player 1 the bottom', await page.evaluate(() => {
    const [a, b] = [...document.querySelectorAll('#play iframe')].map((f) => f.getBoundingClientRect());
    return b.top === 0 && a.top >= window.innerHeight / 2 - 1 && !document.querySelectorAll('#play iframe')[0].classList.contains('facing');
  }));
  // top view (player 2) is turned 180 degrees, so its left third on screen is its own right third:
  // team 2 then shotgun. Bottom view (player 1): its left third, team 1 then rifle
  await tap(150, 175); await page.waitForTimeout(300); await tap(150, 175);
  await tap(150, 525); await page.waitForTimeout(300); await tap(150, 525);
  for (let t = Date.now(); Date.now() - t < 8000; await page.waitForTimeout(300)) {
    s = await sts();
    if (s.every((x) => x && x[7])) break;
  }
  ok('both spawned by their own taps', s.every((x) => x && x[7]), `(teams ${s.map((x) => x && x[8])})`);
  ok('players on different teams', s[0] && s[1] && s[0][8] !== s[1][8]);
  await page.waitForTimeout(1500);
  const before = await sts();
  // a swipe in the top view turns only player 2
  // (its right half, where looking is, is the screen's left half: it is turned 180 degrees)
  await touches('touchStart', [[300, 150, 1]]);
  for (let i = 1; i <= 8; i++) { await touches('touchMove', [[300 - i * 15, 150, 1]]); await page.waitForTimeout(30); }
  await touches('touchEnd', []);
  await page.waitForTimeout(400);
  const after = await sts();
  ok('a swipe in the top view turns player 2', after[1][19] !== before[1][19]);
  ok('... and not player 1', after[0][19] === before[0][19]);
  await page.screenshot({ path: `${out}/ts-split.png` });
  await context.close();
}

// ---- a phone: Auto shows touch, no Ready step, low resolution, portrait asks to turn ----
{
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' });
  await context.addInitScript(stub);
  const page = await context.newPage();
  await page.goto(`${base}?ip=${address}`);
  let f;
  while (!(f = page.frames().find((x) => x.url().includes('play.html')))) await page.waitForTimeout(200);
  for (let t = Date.now(); Date.now() - t < 45000; await page.waitForTimeout(400)) {
    const s = await f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null);
    if (s && s[14] && s[6] === 1) break;
  }
  await page.waitForTimeout(1500);
  ok('phone: touch controls on by Auto', await f.evaluate(() => window.aosTouch?.active()));
  ok('phone: no Ready menu', await f.evaluate(() => document.getElementById('menu').hidden));
  const w = await f.evaluate(() => document.getElementById('canvas').width);
  ok('phone: low resolution on Auto', w <= 844 * 0.75 + 1, `(canvas ${w}px for 844 CSS px at DPR 3)`);
  ok('phone: page cannot be zoomed', await page.evaluate(() => /user-scalable=no/.test(document.querySelector('iframe').contentDocument.querySelector('meta[name=viewport]').content)));
  ok('phone: installable (manifest)', await page.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).ok));
  await page.screenshot({ path: `${out}/ts-phone.png` });
  await context.close();
}
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await context.addInitScript(stub);
  const page = await context.newPage();
  await page.goto(`${base}play.html?ip=${address}`);
  await page.waitForTimeout(1500);
  ok('phone upright: asks to turn it', await page.evaluate(() => !document.getElementById('rotate').hidden));
  await context.close();
}
await browser.close();
