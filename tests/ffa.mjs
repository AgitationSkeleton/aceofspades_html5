// Free-for-all: every bot on one team, spawns spread over the map, the one-list scoreboard, no
// intel or tents on the big map; a small island map; Voxlap-style models seen from a spectator.
// Usage: node tests/ffa.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const outdir = process.argv[2] || '.';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } });
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  const p = JSON.parse(localStorage.getItem('aos.profile.1') || '{}');
  localStorage.setItem('aos.profile.1', JSON.stringify({ ...p, name: 'Tester', voxlapModels: true }));
});
const page = await ctx.newPage();
const errors = [], logs = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => logs.push(m.text()));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(800);
await page.click('#skirmish-btn');
await page.evaluate(() => {
  const set = (id, v) => { document.getElementById(id).value = v; };
  set('host-mode', 'dm'); document.getElementById('host-mode').onchange();
  set('host-map', 'random'); document.getElementById('host-map').onchange();
  set('host-size', 'small');
  set('host-bots', '8'); set('host-frags', '0'); set('host-time', '0');
});
ok('the world size row shows for a random map', await page.evaluate(() => !document.getElementById('host-size-row').hidden));
await page.click('#host-start');
const game = () => page.frames().find((f) => f.url().includes('play.html'));
ok('the game loads', await until(async () => (await game().evaluate(() => Module._web_state())) & 256, 60000));
await game().evaluate(() => { if (!document.getElementById('menu').hidden) document.getElementById('m-resume').click(); });
await page.waitForTimeout(500);
await game().evaluate(() => Module._web_action(1));   // (no team screen in free-for-all: this picks the gun)
await page.waitForTimeout(20000);
const joins = logs.filter((l) => /Bot .* joined team/.test(l));
ok(`every bot on one team (${joins.map((l) => l.match(/team (\d+)/)[1]).join(',')})`, joins.length >= 8 && joins.every((l) => /team 0,/.test(l)));
const spots = logs.map((l) => l.match(/spawning at: ([\d.]+) ([\d.]+)/)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2])]);
const spread = (a) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); };
const sx = spread(spots.map((p) => p[0])), sy = spread(spots.map((p) => p[1]));
ok(`spawns spread over the land (${spots.length} spawns, spread ${sx.toFixed(0)} x ${sy.toFixed(0)})`, spots.length >= 8 && sx > 30 && sy > 30);
ok('the island fits the small size', spots.every(([x, y]) => Math.hypot(x - 256, y - 256) < 150));
await game().locator('canvas#canvas').focus();
await page.keyboard.down('Tab');
await page.waitForTimeout(500);
await page.screenshot({ path: `${outdir}/ffa-scores.png` });
await page.keyboard.up('Tab');
await page.keyboard.down('m');
await page.waitForTimeout(500);
await page.screenshot({ path: `${outdir}/ffa-map.png` });
await page.keyboard.up('m');
await page.keyboard.press('m');   // (the map key toggles: close it again)
await page.waitForTimeout(800);
// Voxlap models: spectate (bots in view through their own eyes is not needed; free camera near them)
await game().evaluate(() => Module._web_open_screen(1));
await page.waitForTimeout(500);
await page.keyboard.press('Digit3');
await page.waitForTimeout(4000);
await page.screenshot({ path: `${outdir}/ffa-voxlap.png` });
ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
process.exit(fails ? 1 : 0);
