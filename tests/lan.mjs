// LAN game: one headless browser hosts (SpadesX in a Web Worker) and plays; a second browser
// finds the game in "Games on your network" and joins it over WebRTC (or the room fallback).
// Usage: node tests/lan.mjs [out-prefix]   (relay on :8791 with /room)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const out = process.argv[2] || 'lan';
const base = `http://localhost:${AOS_PORT}/`;
const ok = (name, cond) => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
const browser = await chromium.launch({
  headless: true,
  args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'],
});
async function newPage(name) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 560 } });
  await ctx.addInitScript((n) => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
    localStorage.setItem('aos.profile.1', JSON.stringify({ ...(JSON.parse(localStorage.getItem('aos.profile.1') || '{}')), name: n }));
  }, name);
  const page = await ctx.newPage();
  page.logs = [];
  page.on('console', (m) => page.logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => page.logs.push(`[pageerror] ${e.message}`));
  return page;
}
const gameFrame = (page) => page.frames().find((f) => f.url().includes('play.html'));
const state = (page) => gameFrame(page)?.evaluate(() => (typeof Module !== 'undefined' && Module._web_state ? Module._web_state() : 0)).catch(() => 0) ?? 0;
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }
async function enterGame(page) {
  // past the Ready menu, then team 1 and the rifle
  const f = gameFrame(page);
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(400);
    if (await f.evaluate(() => !document.getElementById('menu').hidden).catch(() => false)) { await f.click('#m-resume').catch(() => {}); break; }
  }
  await f.evaluate(() => document.getElementById('canvas').focus());
  for (let i = 0; i < 8 && !((await state(page)) & 8); i++) { await page.keyboard.press('Digit1'); await page.waitForTimeout(700); }
}

// ---- host ----
const host = await newPage('Hoster');
await host.goto(base);
await host.click('[data-go="s-multi"]');
await host.click('#s-multi [data-go="s-lan"]');
await host.click('#lan-host');
await host.fill('#host-name', 'Test LAN');
await host.click('#host-start');
const code = await until(async () => /Code: [A-Z]{4}/.test(await host.textContent('#host-status')), 30000)
  ? (await host.textContent('#host-status')).match(/Code: ([A-Z]{4})/)[1] : null;
ok(`host: server up and room code ${code}`, !!code);
await host.click('#host-play');
ok('host: own player connected to the browser server', await until(async () => (await state(host)) & 1, 45000));
await enterGame(host);
ok('host: spawned', await until(async () => (await state(host)) & 8, 10000));
await host.screenshot({ path: `${out}-host.png` });

// ---- joiner ----
// LAN_FALLBACK=1: the joiner has no WebRTC, as on a network that blocks device-to-device traffic
const joiner = await newPage('Joiner');
if (process.env.LAN_FALLBACK) await joiner.context().addInitScript(() => { window.RTCPeerConnection = undefined; });
await joiner.goto(base);
await joiner.click('[data-go="s-multi"]');
await joiner.click('#s-multi [data-go="s-lan"]');
ok('joiner: the game is listed under Games on your network',
  await until(async () => (await joiner.locator('#lan-list button', { hasText: 'Test LAN' }).count()) > 0, 10000));
await joiner.locator('#lan-list button', { hasText: 'Test LAN' }).first().click();
ok('joiner: connected to the hosted game', await until(async () => (await state(joiner)) & 1, 45000));
await enterGame(joiner);
ok('joiner: spawned', await until(async () => (await state(joiner)) & 8, 10000));
const direct = await joiner.evaluate(() => (typeof lanSession !== 'undefined' && lanSession?.join?.direct) || false);
console.log('joiner path:', direct ? 'WebRTC data channel (device to device)' : 'room fallback through the relay');
await joiner.waitForTimeout(2500);
const players = await host.evaluate(() => lanSession?.host?.players - (lanSession?.host?.bots || 0));   // (people, not bots)
ok(`host: the server counts both players (${players})`, players === 2);
await joiner.screenshot({ path: `${out}-joiner.png` });
await host.screenshot({ path: `${out}-host2.png` });

// ---- a third player from a shared link: ?lan=CODE joins straight away ----
const linked = await newPage('Linked');
await linked.goto(`${base}?lan=${code}`);
ok('link: ?lan=CODE joins the game', await until(async () => (await state(linked)) & 1, 45000));
await linked.waitForTimeout(2500);
ok(`host: three players (${await host.evaluate(() => lanSession?.host?.players - (lanSession?.host?.bots || 0))})`, await until(async () => (await host.evaluate(() => lanSession?.host?.players - (lanSession?.host?.bots || 0))) === 3, 8000));
const errs = [...host.logs, ...joiner.logs, ...linked.logs].filter((l) => /pageerror/.test(l));
ok(`no page errors ${errs.join(' | ')}`, !errs.length);
if (!direct || errs.length) console.log([...host.logs.slice(-25), '----', ...joiner.logs.slice(-25)].join('\n'));
await browser.close();
