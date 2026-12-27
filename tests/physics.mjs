// Block physics in the game: a pillar with an overhang, its bottom block broken: the rest falls
// (the browser build has no threads; map.c does the falling-block work on the main thread).
// Usage: node tests/physics.mjs   (relay on AOS_PORT, default 8781)
import { chromium } from 'playwright';
const base = `http://localhost:${process.env.AOS_PORT || '8781'}/`;
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--mute-audio'] });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 800, height: 500 } });
await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const P = await ctx.newPage();
P.on('pageerror', (e) => errors.push(e.message));
await P.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
await P.waitForTimeout(1000);
await P.click('#skirmish-btn');
await P.evaluate(() => {
  const v = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); };
  v('host-mode', 'tdm'); v('host-map', 'random'); v('host-type', 'flat'); v('host-size', 'small'); v('host-bots', '0'); v('host-time', '0');
  const b = document.getElementById('host-blockphys'); b.checked = true; b.dispatchEvent(new Event('change'));
});
await P.click('#host-start');
const game = () => P.frames().find((f) => f.url().includes('play.html'));
await until(async () => game() && (await game().evaluate(() => window.aosStatus?.()[14])), 180000);
const g = game();
await until(() => g.evaluate(() => Module._web_block_physics_on() === 1), 20000);
const B = (x, y, z, op) => g.evaluate(([x, y, z, op]) => Module._web_test_block(x, y, z, op), [x, y, z, op]);
// two places: one cut loose, one left standing
const r = await g.evaluate(() => {
  const pillar = (x, z) => {
    const h = Module._web_test_block(x, 0, z, 3);
    for (let k = 1; k <= 4; k++) Module._web_test_block(x, h + k, z, 1);
    Module._web_test_block(x + 1, h + 4, z, 1);   // (an overhang, as leaves on a trunk)
    return h;
  };
  return { a: pillar(120, 120), b: pillar(140, 120) };
});
ok(`pillars built (ground ${r.a}, ${r.b})`, (await B(120, r.a + 4, 120, 0)) === 1 && (await B(121, r.a + 4, 120, 0)) === 1);
const col = (x, h) => g.evaluate(([x, h]) => [1, 2, 3, 4, 5].map((k) => Module._web_test_block(x, h + k, 120, 0)).join('') + '/' + Module._web_test_block(x + 1, h + 4, 120, 0), [x, h]);
console.log(`  before: a ${await col(120, r.a)}, b ${await col(140, r.b)}`);
await B(120, r.a + 1, 120, 2);   // the bottom block of the first broken
await P.waitForTimeout(2000);
console.log(`  after: a ${await col(120, r.a)}, b ${await col(140, r.b)}`);
ok('the cut pillar and its overhang fell', (await B(120, r.a + 3, 120, 0)) === 0 && (await B(121, r.a + 4, 120, 0)) === 0);
ok('the other pillar still stands', (await B(140, r.b + 4, 120, 0)) === 1 && (await B(141, r.b + 4, 120, 0)) === 1);
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
