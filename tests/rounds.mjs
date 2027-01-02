// Rounds, the gun and team screens, Reset character, grenades and chat colours, in one Skirmish
// (team deathmatch, friendly fire off, the rifle only, 2 rounds, no bots):
//   - the gun screen is skipped on joining (one gun allowed)
//   - the thrower's own grenade hurts them with friendly fire off
//   - the pause menu's Reset character (after its confirmation) kills the player
//   - >greentext and ==redtext== get their colour codes in the game's chat; the lobby's chat nodes
//   - after a round (a new map) the team and gun screens are skipped: the last round's team and gun
//   - after the second round everybody is back on the host screen ("That was the last round.")
// Usage: node tests/rounds.mjs [base URL]   (default http://localhost:8781/, a relay serving dist)
import { chromium } from 'playwright';
const base = process.argv[2] || 'http://localhost:8781/';
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' (' + extra + ')' : ''}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 300)); } return false; }

const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  if (!localStorage.getItem('aos.profile.1')) localStorage.setItem('aos.profile.1', JSON.stringify({ name: 'Alice' }));
});
const P = await ctx.newPage();
P.setDefaultTimeout(120000);
P.on('pageerror', (e) => errors.push(e.message));
await P.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
await P.waitForTimeout(1000);
const game = () => P.frames().find((f) => f.url().includes('play.html'));
const status = async () => { const f = game(); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
const hostTest = (op, ...args) => P.evaluate(([o, a]) => lanSession.host.worker.postMessage({ type: 'test', op: o, args: a }), [op, args]);

// ---- the lobby's chat colours (menu page) ----
const html = await P.evaluate(() => { const d = document.createElement('div'); d.append(AOS.chatNodes('>be me ==now==', 7)); return d.innerHTML; });
ok('lobby chat: a > line is green, the text between == red', html === '<span class="greentext">&gt;be me <span class="redtext">now</span></span>', html);
const plain = await P.evaluate(() => { const d = document.createElement('div'); d.append(AOS.chatNodes('>be me ==now==', 0)); return d.innerHTML; });
ok('lobby chat: formatting off leaves the line as typed', plain === '&gt;be me ==now==', plain);
ok('lobby chat: <pinktext', await P.evaluate(() => { const d = document.createElement('div'); d.append(AOS.chatNodes('<3 you', 7)); return d.innerHTML === '<span class="pinktext">&lt;3 you</span>'; }));

// ---- the Skirmish ----
await P.click('#skirmish-btn');
await P.evaluate(() => {
  const v = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); };
  v('host-version', '0.75');
  v('host-mode', 'tdm'); v('host-map', 'random'); v('host-type', 'flat'); v('host-size', 'small');
  v('host-bots', '0'); v('host-time', '0'); v('host-frags', '0'); v('host-rounds', '2');
  const ff = document.getElementById('host-ff'); ff.checked = false; ff.dispatchEvent(new Event('change'));
  // (ticked: allowed) the rifle only; spade, blocks and grenades on
  for (const b of document.querySelectorAll('#s-host [data-off]')) { b.checked = !['2', '4'].includes(b.dataset.off); b.dispatchEvent(new Event('change')); }
});
ok('the host form has Rounds', await P.evaluate(() => !document.getElementById('host-rounds-row').hidden));
await P.click('#host-start');
ok('connected', await until(async () => (await status())?.[14], 300000));
// the team screen (team deathmatch: picked by the player the first time), then no gun screen
ok('the team screen', await until(async () => (await status())?.[6] === 1, 60000));
// (the team picked as a room's team choice is: the team screen's key 1, nothing for the gun screen)
await game().evaluate(() => Module._web_set_auto_team(0));
const joined = await until(async () => (await status())?.[12], 20000);
const s1 = await status();
ok('one gun allowed: in the game with no gun screen', joined && s1?.[15] === 0, `logged in ${s1?.[12]}, weapon ${s1?.[15]}, screen ${s1?.[6]}`);
const team1 = s1?.[8];

// ---- the thrower's own grenade, friendly fire off ----
await until(async () => (await status())?.[7], 20000);
let hurt = false, how = '';
for (const dir of [1, -1]) {
  if (hurt) break;
  if (!(await until(async () => (await status())?.[7] && (await status())?.[22] === 100, 20000))) { how += 'never alive at full health; '; continue; }
  const g = game();
  how += `menu ${await g.evaluate(() => { const m = menuOpen; if (menuOpen) closeMenu(false); return m; })}, `;   // (a headless page starts paused)
  await P.waitForTimeout(300);
  await g.evaluate(() => Module._web_select_tool(3));
  await P.waitForTimeout(600);
  await g.evaluate((d) => Module._web_touch_look(0, d * 3), dir);
  await P.waitForTimeout(300);
  const pitch = (await status())?.[20];
  const n0 = (await status())?.[4];
  // (cooked for most of its 3 s fuse: it goes off a block or two away, whichever way it went)
  const box = await g.locator('#canvas').boundingBox();
  await P.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await P.mouse.down();
  await P.waitForTimeout(2600);
  await P.mouse.up();
  await P.waitForTimeout(200);
  how += `tool ${(await status())?.[0]}, grenades ${n0} -> ${(await status())?.[4]}, `;
  const t0 = Date.now();
  let low = 100;
  while (Date.now() - t0 < 5000) {
    const s = await status();
    if (s) { if (!s[7]) low = 0; else low = Math.min(low, s[22]); }
    if (low < 100) break;
    await P.waitForTimeout(150);
  }
  how += `pitch ${pitch}: lowest health ${low}; `;
  hurt = low < 100;
}
ok('friendly fire off: your own grenade hurts you', hurt && !!joined, how);

// ---- chat colours in the game ----
const g1 = game();
await until(async () => (await status())?.[7], 20000);
await g1.evaluate(() => Module.ccall('web_chat', null, ['string', 'number'], ['>be me ==red== end', 0]));
const found = await until(() => g1.evaluate(() => Module.ccall('web_chat_find', 'number', ['string'], ['\x02>be me \x04red\x05 end']) > 0), 8000);
ok('game chat: >greentext and ==redtext== get their colour codes', found);

// ---- Reset character ----
await until(async () => (await status())?.[7], 20000);
await g1.evaluate(() => openMenu());
await P.waitForTimeout(500);
ok('Reset character is in the pause menu and on', await g1.evaluate(() => !document.getElementById('m-kill').disabled));
await g1.click('#m-kill');
ok('it asks first', await g1.evaluate(() => !document.getElementById('menu-kill').hidden && document.getElementById('menu-main').hidden));
await g1.click('#kill-ok');
ok('Reset character kills the player', await until(async () => !(await status())?.[7], 5000));

// ---- round 2: the team and gun screens skipped ----
await hostTest(20);
ok('the round ends: a new map', await until(async () => !(await status())?.[12], 30000));
const back = await until(async () => (await status())?.[12], 60000);
const s2 = await status();
ok('after a round: back in on the same team and gun, no screens', back && s2?.[8] === team1 && s2?.[15] === 0, `logged in ${s2?.[12]}, team ${s2?.[8]} (was ${team1}), weapon ${s2?.[15]}, screen ${s2?.[6]}`);

// ---- the last round: back to the host screen ----
await P.waitForTimeout(2000);
await hostTest(20);
const over = await until(() => P.evaluate(() => document.getElementById('play').hidden && screen === 's-host' && /last round/.test(document.getElementById('host-status').textContent)), 30000);
const where = await P.evaluate(() => `play hidden ${document.getElementById('play').hidden}, screen ${screen}, status "${document.getElementById('host-status').textContent}", host ${lanSession?.kind || 'none'} rounds done ${!!lanSession?.host?.roundsDone}`);
ok('after the last round: the game is over, back on the host screen', over, where);
ok('no page errors', !errors.length, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
