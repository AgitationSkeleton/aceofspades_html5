// 3 and 4 team games: a four-team Team deathmatch skirmish (team screen, keys, scores, a round won)
// and four-team Capture the flag (intel taken and captured by bots).
// Usage: node tests/teams.mjs [outdir]   (relay on AOS_PORT, default 8791); ONLY=tdm|ctf
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const outdir = process.argv[2] || '.';
const ONLY = process.env.ONLY || '';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const errors = [];

async function skirmish(mode, extra) {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
  await ctx.addInitScript(() => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  if (process.env.DEBUG) page.on('console', (m) => { if (/intel|captured|wins|teams|Mode/i.test(m.text())) console.log('   ', m.text()); });
  await page.goto(`http://localhost:${AOS_PORT}/`);
  await page.waitForTimeout(800);
  await page.click('#skirmish-btn');
  await page.evaluate(([mode, extra]) => {
    const set = (id, v) => { document.getElementById(id).value = v; };
    set('host-mode', mode);
    document.getElementById('host-mode').onchange();
    set('host-teams', '4');
    document.getElementById('host-teams').onchange();
    set('host-map', 'random');
    for (const [k, v] of Object.entries(extra)) set(k, v);
  }, [mode, extra]);
  ok(`${mode}: the setup shows teams 3 and 4`, await page.evaluate(() => !document.getElementById('host-t3').hidden && !document.getElementById('host-t4').hidden));
  await page.click('#host-start');
  const game = () => page.frames().find((f) => f.url().includes('play.html'));
  const status = () => game().evaluate(() => [...aosStatus()]);
  ok(`${mode}: the level loads`, await until(async () => (await game().evaluate(() => Module._web_state())) & 256, 60000));
  await game().evaluate(() => {
    window.__ev = [];
    const o = Module.onGameEvent;
    Module.onGameEvent = (t, d) => { window.__ev.push([t, d]); o(t, d); };
    if (!document.getElementById('menu').hidden) document.getElementById('m-resume').click();
  });
  ok(`${mode}: the client knows four teams`, await until(async () => (await status())[25] === 4, 15000));
  return { page, game, status, ctx };
}

if (!ONLY || ONLY === 'tdm') {
  const { page, game, status, ctx } = await skirmish('tdm', { 'host-bots': '12', 'host-skill': '90', 'host-frags': '5', 'host-time': '0' });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${outdir}/teams-select.png` });
  // 4 joins the fourth team (then the gun screen); the gun: 1
  await game().locator('canvas#canvas').focus();
  await page.keyboard.press('Digit4');
  await page.waitForTimeout(600);
  await page.keyboard.press('Digit1');
  ok('tdm: key 4 joins the fourth team', await until(async () => (await status())[8] === 3, 15000));
  ok('tdm: team scores count up', await until(async () => (await status())[26] > 0, 120000));
  ok('tdm: a team wins the round', await until(() => game().evaluate(() => window.__ev.some(([t]) => t === 'round')), 240000));
  await page.keyboard.down('Tab');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${outdir}/teams-scores.png` });
  await page.keyboard.up('Tab');
  await ctx.close();
}

if (!ONLY || ONLY === 'ctf') {
  const { page, game, status, ctx } = await skirmish('ctf', { 'host-bots': '4', 'host-skill': '90', 'host-caps': '1', 'host-time': '0' });
  // spectate (5 with four teams) and watch the bots
  await game().locator('canvas#canvas').focus();
  await page.keyboard.press('Digit5');
  ok('ctf: key 5 spectates with four teams', await until(async () => (await status())[8] === 255, 15000));
    ok('ctf: a bot captures an intel (cap limit 1: the round is won)', await until(async () => (await status())[26] > 0, 600000));
  await page.screenshot({ path: `${outdir}/teams-ctf.png` });
  await ctx.close();
}

ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
process.exit(fails ? 1 : 0);
