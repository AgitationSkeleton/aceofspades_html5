// Do the menus fit a phone held sideways without scrolling? Opens every menu screen (and the
// in-game pause menu) at common landscape phone sizes and reports any that overflow.
// Screens that list many items (servers, settings) may scroll inside their list; the rest
// must fit. Every button, field and list on a screen must also be at least 44 CSS px tall (a
// finger's size on a touch screen), and so must the in-game touch buttons. Usage: node tests/mobilefit.mjs [out-dir]   (relay on :8791, test server 32899)
import { chromium } from 'playwright';
import { MAPS, PNG } from './fixtures/aosparty-mock.mjs';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const outDir = process.argv[2] || '.';
const SIZES = [[667, 375, 'iphone-se'], [740, 360, 'android-small'], [844, 390, 'iphone-13'], [915, 412, 'pixel-7']];
const MAY_SCROLL = new Set();   // (long lists scroll inside their own box, not the screen)
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
let bad = 0;
// controls on the current screen shorter than a finger (44 CSS px); inline text links are exempt
const small = (page, scope) => page.evaluate((scope) => [...document.querySelectorAll(`${scope} button, ${scope} input, ${scope} select`)]
  .filter((e) => e.offsetParent && e.type !== 'hidden')
  .map((e) => [e, (e.type === 'checkbox' && e.closest('label')) || e])
  .filter(([, t]) => t.getBoundingClientRect().height < 43.5)
  .map(([e, t]) => `${e.id || e.textContent.trim().slice(0, 16) || e.type} ${Math.round(t.getBoundingClientRect().height)}px`), scope);
for (const [w, h, name] of SIZES) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36' });
  await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
  // the map repository browser: a full page of made-up maps, never the real site
  await ctx.route('**/maps/list*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ page: 1, pages: 2, total: MAPS.length, maps: MAPS.slice(0, 32).map((m) => ({ ...m, desc: m.desc.replace(/<[^>]*>|&#?\w+;/g, '') })) }) }));
  await ctx.route('**/maps/thumb/*', (r) => r.fulfill({ contentType: 'image/png', body: PNG }));
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${AOS_PORT}/`);
  await page.waitForTimeout(800);
  const screens = ['s-main', 's-multi', 's-bt', 's-levels', 's-maprepo', 's-find', 's-joincode', 's-scores', 's-credits', 's-servers', 's-direct', 's-split', 's-lan', 's-host', 's-settings', 'pair-join', 'pair-host'];
  for (const id of screens) {
    await page.evaluate((id) => {
      if (id === 'pair-join') startPairing('join');
      else if (id === 'pair-host') { startPairing('host'); }
      else go(id);
    }, id);
    await page.waitForTimeout(id.startsWith('pair') ? 1500 : 500);
    const m = await page.evaluate(() => {
      const doc = document.getElementById('menu-screens');
      return { page: doc.scrollHeight - doc.clientHeight, wide: doc.scrollWidth - doc.clientWidth };
    });
    const over = m.page > 1 || m.wide > 1;
    const allowed = MAY_SCROLL.has(id);
    if (over && !allowed) bad++;
    console.log(`${over ? (allowed ? 'SCROLLS' : 'OVER  ') : 'fits  '} ${name} ${w}x${h} ${id}${over ? ` (+${m.page}px down, +${m.wide}px across)` : ''}`);
    const tiny = await small(page, id.startsWith('pair') ? '#s-pair' : '#' + id);
    if (tiny.length) { bad++; console.log(`SMALL  ${name} ${id}: ${tiny.join(', ')}`); }
    await page.screenshot({ path: `${outDir}/fit-${name}-${id}.png`, timeout: 60000 }).catch(() => console.log('  (no screenshot)'));
  }
  // in game: the pause menu and its settings
  await page.goto(`http://localhost:${AOS_PORT}/play.html?ip=127.0.0.1:32899`);
  for (let i = 0; i < 40; i++) { await page.waitForTimeout(500); if (await page.evaluate(() => typeof running !== 'undefined' && running && connected).catch(() => false)) break; }
  for (const [id, fn] of [['pause', () => openMenu()], ['pause-settings', () => { openMenu(); showSettings(); }]]) {
    await page.evaluate(fn).catch(() => {});
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => { const b = document.querySelector('#menu .box'); return { box: b.scrollHeight - b.clientHeight }; });
    const over = m.box > 1, allowed = id === 'pause-settings';
    if (over && !allowed) bad++;
    console.log(`${over ? (allowed ? 'SCROLLS' : 'OVER  ') : 'fits  '} ${name} ${w}x${h} ${id}${over ? ` (+${m.box}px)` : ''}`);
    const tiny = await small(page, '#menu');
    if (tiny.length) { bad++; console.log(`SMALL  ${name} ${id}: ${tiny.join(', ')}`); }
    await page.screenshot({ path: `${outDir}/fit-${name}-${id}.png`, timeout: 60000 }).catch(() => console.log('  (no screenshot)'));
  }
  // the touch buttons, as drawn: none under 44 CSS px across
  const thin = await page.evaluate(() => {
    const t = window.aosTouch;
    if (!t) return ['no touch controls'];
    const d = t.c.width / t.c.clientWidth;
    return Object.keys(TOUCH.CONTROLS).filter((id) => id !== 'move' && id !== 'look')
      .map((id) => [id, (t.px(t.spot(id), true).r * 2) / d]).filter(([, px]) => px < 43.5).map(([id, px]) => `${id} ${Math.round(px)}px`);
  }).catch((e) => [String(e)]);
  if (thin.length) { bad++; console.log(`SMALL  ${name} touch buttons: ${thin.join(', ')}`); }
  else console.log(`fits   ${name} touch buttons all 44px or more`);
  await ctx.close();
}
console.log(bad ? `FAIL ${bad} screens need scrolling or have controls under 44px` : 'PASS every menu fits, every control 44px or more');
await browser.close();
