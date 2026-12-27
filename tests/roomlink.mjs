// Room links, as in ShareDoom: while a page is in an online room its address is the room's link
// (?join=CODE), also during the room's game; opening that link joins the room; leaving, or a code
// that does not exist, leaves a clean address.
// Usage: node tests/roomlink.mjs   (relay with its lobby on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const base = `http://localhost:${AOS_PORT}/`;
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }

const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const errors = [];
async function player(name, url = base) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 640 } });
  await ctx.addInitScript((n) => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (!localStorage.getItem('aos.profile.1')) localStorage.setItem('aos.profile.1', JSON.stringify({ name: n }));
  }, name);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(url);
  await page.waitForTimeout(1000);
  return page;
}
const visible = (p, id) => p.evaluate((i) => !document.getElementById(i).hidden, id);
const join = (p) => new URL(p.url()).searchParams.get('join');

const A = await player('Alice');
await A.click('[data-go="s-multi"]');
await A.click('#online-host');
await A.evaluate(() => {
  document.getElementById('host-name').value = 'Link ' + Math.random().toString(36).slice(2, 7);
  document.getElementById('host-mode').value = 'tdm';
  document.getElementById('host-map').value = 'random';
  document.getElementById('host-bots').value = '0';
  document.getElementById('host-access').value = 'public';
});
await A.click('#host-start');
await until(() => visible(A, 's-room'), 10000);
const code = (await A.textContent('#room-code')).trim().split(' ')[0];
ok(`the host's address is the room's link (${A.url()})`, await until(() => join(A) === code, 5000));

const B = await player('Bob', `${base}?join=${code}`);
ok('opening the link joins the room', await until(() => visible(B, 's-room'), 10000));
ok('the joiner\'s address is the room\'s link too', await until(() => join(B) === code, 5000));
ok('the room has both players', await until(() => A.evaluate(() => LOBBY_UI.session()?.room?.members?.length >= 2), 5000));

await B.click('#room-leave');
ok(`leaving the room cleans the address (${B.url()})`, await until(() => join(B) === null, 5000));

const C = await player('Carol', `${base}?join=ZZZZZ`);
await C.waitForTimeout(2500);
ok(`a code with no room leaves a clean address (${C.url()})`, join(C) === null && !(await visible(C, 's-room')));

// the room's game keeps the link in the address
await A.click('#room-go');
ok('the host\'s game starts', await until(() => A.evaluate(() => !document.getElementById('play').hidden), 30000));
ok(`during the game the address is still the room's link (${A.url()})`, join(A) === code);
await A.click('#room-leave').catch(() => {});

ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
