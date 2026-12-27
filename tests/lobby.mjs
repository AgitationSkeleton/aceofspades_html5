// Online rooms end to end: A makes a room, B finds it (Deuce icons per slot), joins, chats, picks a
// team and gets ready; A starts; both reach the game, B on its team; A ending the game sends B
// back to the room. Usage: node tests/lobby.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const base = `http://localhost:${AOS_PORT}/`;
const outdir = process.argv[2] || '.';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }

const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const errors = [];
async function player(name) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 640 } });
  await ctx.addInitScript((n) => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
    if (!localStorage.getItem('aos.profile.1')) localStorage.setItem('aos.profile.1', JSON.stringify({ name: n }));
  }, name);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(base);
  await page.waitForTimeout(1000);
  return page;
}
const game = (p) => p.frames().find((f) => f.url().includes('play.html'));
const status = async (p) => { const f = game(p); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
const visible = (p, id) => p.evaluate((i) => !document.getElementById(i).hidden, id);

const ROOM = 'Lobby ' + Math.random().toString(36).slice(2, 7);
const A = await player('Alice');
const B = await player('Bob');

// ---- A makes a room ----
await A.click('[data-go="s-multi"]');
ok('Multiplayer offers Host a game, Join by code, Find game', await A.evaluate(() => ['online-host'].every((id) => document.getElementById(id)) && !!document.querySelector('#s-multi [data-go="s-joincode"]') && !!document.querySelector('#s-multi [data-go="s-find"]')));
await A.click('#online-host');
ok('the host form shows the online rows', await A.evaluate(() => document.getElementById('host-title').textContent === 'Host a game' && !document.getElementById('host-access-row').hidden));
await A.evaluate((room) => {
  document.getElementById('host-name').value = room;
  document.getElementById('host-mode').value = 'tdm';
  document.getElementById('host-map').value = 'random';
  document.getElementById('host-bots').value = '2';
  document.getElementById('host-access').value = 'public';
}, ROOM);
await A.click('#host-start');
ok('Create room opens the room', await until(() => visible(A, 's-room'), 10000));
await until(() => A.evaluate((r) => document.getElementById('room-title').textContent === r, ROOM), 5000);
const code = (await A.textContent('#room-code')).trim();
ok(`the room has a code (${code})`, /^[2-9A-Z]{5}$/.test(code));
ok('A is host, its Start waits for nobody', await A.evaluate(() => document.getElementById('room-go').textContent === 'Start'));

// ---- B finds it ----
await B.click('[data-go="s-multi"]');
await B.click('#s-multi [data-go="s-find"]');
ok('Find game lists the room', await until(() => B.evaluate((r) => [...document.querySelectorAll('.room-row .rr-name')].some((e) => e.textContent === r), ROOM), 10000));
const icons = await B.evaluate((r) => [...[...document.querySelectorAll('.room-row')].find((x) => x.textContent.includes(r)).querySelector('.rr-icons').querySelectorAll('canvas.head')].map((c) => c.dataset.kind), ROOM);
ok(`the row has a Deuce icon per slot (${icons.join(',')})`, icons.filter((k) => k === 'human').length === 1 && icons.filter((k) => k === 'bot').length === 2);
await B.screenshot({ path: `${outdir}/lobby-find.png` });
await B.locator('.room-row', { hasText: ROOM }).click();
ok('B joins the room', await until(() => visible(B, 's-room'), 10000));
ok('A sees two people', await until(() => A.evaluate(() => [...document.querySelectorAll('#room-slots .slot-row:not(.empty) .slot-name')].filter((e) => !/Bot/.test(e.textContent)).length === 2), 5000));
ok('A must wait for B to be ready', await until(() => A.evaluate(() => document.getElementById('room-go').disabled), 5000));

// chat
await B.fill('#room-say', 'hello from bob');
await B.press('#room-say', 'Enter');
ok('chat reaches the host', await until(() => A.evaluate(() => document.getElementById('room-log').textContent.includes('hello from bob')), 5000));

// team and ready
await B.click('#room-team');
await until(() => B.evaluate(() => /Blue/.test(document.getElementById('room-team').textContent)), 5000);
await B.click('#room-team');
ok('B picks the second team', await until(() => B.evaluate(() => /Green/.test(document.getElementById('room-team').textContent)), 5000));
await B.click('#room-go');
ok('B ready: A can start', await until(() => A.evaluate(() => !document.getElementById('room-go').disabled), 5000));
await A.screenshot({ path: `${outdir}/lobby-room.png` });

// ---- start ----
await A.click('#room-go');
ok('A is in its game', await until(async () => (await status(A))?.[14], 60000));
ok('B is in the game', await until(async () => (await status(B))?.[14], 60000));
// the team is taken from the room; the gun is still the player's to pick
await until(() => game(B).evaluate(() => (Module._web_state() & 32) !== 0), 20000);
await B.waitForTimeout(1500);
// a room's game opens no pausing Ready menu (it held up the team picked in the room): a prompt only
ok('no Ready menu when the room\'s game starts', await game(B).evaluate(() => document.getElementById('menu').hidden) && await game(A).evaluate(() => document.getElementById('menu').hidden));
ok('a "Click to play" prompt instead', await game(B).evaluate(() => !!document.querySelector('.click-prompt')));
await game(B).evaluate(() => Module._web_action(1));
const bTeam = await until(async () => (await status(B))?.[8] === 1, 30000);
ok(`B joins on the team it picked (team ${(await status(B))?.[8]})`, bTeam);

// ---- A ends the game: B is back in the room ----
await game(A).evaluate(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin));
ok('A is back in the room', await until(() => visible(A, 's-room'), 10000));
ok('B is sent back to the room', await until(async () => (await visible(B, 's-room')) && !game(B), 15000));
ok('the room is in the lobby again', await A.evaluate(() => document.getElementById('room-go').textContent === 'Start'));

// ---- B leaves; join by code with a wrong code ----
await B.click('#room-leave');
ok('A sees B leave', await until(() => A.evaluate(() => document.getElementById('room-log').textContent.includes('left')), 5000));
await B.click('#s-multi [data-go="s-joincode"]');
await B.fill('#jc-code', 'ZZZZZ');
await B.click('#jc-join');
ok('a wrong code says so', await until(() => B.evaluate(() => /not found|reach/.test(document.getElementById('jc-error').textContent)), 8000));
await B.fill('#jc-code', code);
await B.click('#jc-join');
ok('join by code works', await until(() => visible(B, 's-room'), 8000));

// high scores answer
const sc = await A.evaluate(async () => (await fetch(AOS.lobbyBase() + '/scores?period=all')).status);
ok(`the score table answers (${sc})`, sc === 200);

ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
process.exit(fails ? 1 : 0);
