// High scores end to end: a Team deathmatch skirmish to a low frag limit; when the round ends the
// host tells the player its result and the page posts it; the High scores screen then lists it.
// Usage: node tests/scores.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const outdir = process.argv[2] || '.';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }
const NAME = 'Tester' + Math.floor(Math.random() * 900 + 100);
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
await ctx.addInitScript((n) => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  if (!localStorage.getItem('aos.profile.1')) localStorage.setItem('aos.profile.1', JSON.stringify({ name: n }));
}, NAME);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const posts = [];
page.on('request', (r) => { if (r.method() === 'POST' && /\/scores(\/start)?$/.test(r.url())) posts.push(r.url().replace(/.*\/scores/, '/scores')); });
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(1000);
const game = () => page.frames().find((f) => f.url().includes('play.html'));

await page.click('#skirmish-btn');
await page.evaluate(() => {
  document.getElementById('host-mode').value = 'tdm';
  document.getElementById('host-mode').onchange();
  document.getElementById('host-map').value = 'random';
  document.getElementById('host-bots').value = '8';
  document.getElementById('host-skill').value = '90';
  document.getElementById('host-frags').value = '4';
  document.getElementById('host-time').value = '0';
});
await page.click('#host-start');
ok('skirmish running', await until(() => game().evaluate(() => !!(Module._web_state() & 256)), 60000));
// join a team and a gun (the player must be in the game to have a result)
await game().evaluate(() => { if (!document.getElementById('menu').hidden) document.getElementById('m-resume').click(); });
await page.waitForTimeout(500);
await game().evaluate(() => Module._web_action(1));
await page.waitForTimeout(800);
await game().evaluate(() => Module._web_action(1));
ok('in the game', await until(() => game().evaluate(() => !!(Module._web_state() & 2)), 20000));
ok('a start token was asked for', await until(async () => posts.includes('/scores/start'), 10000));
ok('the round ends and the result is posted', await until(async () => posts.includes('/scores'), 240000));
await game()?.evaluate(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin));
await page.waitForTimeout(1500);
await page.evaluate(() => go('s-main'));
await page.click('[data-go="s-scores"]');
await page.selectOption('#scores-period', 'week');
ok(`High scores lists ${NAME}`, await until(() => page.evaluate((n) => document.getElementById('scores-list').textContent.includes(n), NAME), 8000));
await page.screenshot({ path: `${outdir}/scores.png` });
ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
process.exit(fails ? 1 : 0);
