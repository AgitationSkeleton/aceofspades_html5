// The 0.52 version choice (docs/AOS-052.md): a 0.52 Skirmish gives the client the rule, the rifle
// only, 10 + 40 rounds and 2 grenades, and the bots' rifle hits take 0.52's damage (40 / 25, never
// 0.75's 49 / 33); an online 0.52 room shows its version in Find game and the version filter
// keeps or hides it. The 0.52 rules' ticks (host form, the game's rule bits); Beta 0.52's pickaxe:
// its own tool on our host, digging a block, hurting a bot only with Melee damage ticked; the Look and
// sound setting switching to the 0.52 files (and the player's own files still winning); the chat
// sound setting. Usage: node tests/v052.mjs   (relay with a lobby on AOS_PORT, default 8791;
// ONLY=room: the room part only; ONLY=tools: the pickaxe and settings part only)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const base = `http://localhost:${AOS_PORT}/`;
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }

const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
async function player(name) {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
  await ctx.addInitScript((n) => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
    if (!localStorage.getItem('aos.profile.1')) localStorage.setItem('aos.profile.1', JSON.stringify({ name: n }));
  }, name);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(1000);
  return page;
}
const game = (p) => p.frames().find((f) => f.url().includes('play.html'));
const status = async (p) => { const f = game(p); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
const visible = (p, id) => p.evaluate((i) => !document.getElementById(i).hidden, id);

// ---- a 0.52 Skirmish (ONLY=room or tools skips it) ----
if (!process.env.ONLY) {
const A = await player('Alice');
await A.click('#skirmish-btn');
ok('the setup has a Version choice, 0.75 by default', await A.evaluate(() => !document.getElementById('host-version-row').hidden && document.getElementById('host-version').value === '0.75'));
await A.evaluate(() => { const v = document.getElementById('host-version'); v.value = '0.52'; v.dispatchEvent(new Event('change')); });
ok('0.52: SMG, shotgun and Fire while sprinting are not offered', await A.evaluate(() => {
  const lab = (bit) => document.querySelector(`#s-host [data-off="${bit}"]`).closest('label');
  return lab(2).hidden && lab(4).hidden && !lab(1).hidden && document.getElementById('host-sprintfire-row').hidden;
}));
// the 0.52 rules' ticks: shown for 0.52 only, all but Melee damage ticked, each one doing its part
ok('0.52: its rules are ticked, all but Melee damage (mask 255)', await A.evaluate(() => !document.getElementById('host-v052-row').hidden && formSettings().v052 === 255));
ok('unticking Rifle only offers the SMG and shotgun again, and the game keeps them', await A.evaluate(() => {
  const t = (bit, on) => { const b = document.querySelector(`#s-host [data-v052="${bit}"]`); b.checked = on; b.dispatchEvent(new Event('change')); };
  const lab = (bit) => document.querySelector(`#s-host [data-off="${bit}"]`).closest('label');
  t(2, false); t(4, false);
  const r = !lab(2).hidden && !lab(4).hidden && !document.getElementById('host-sprintfire-row').hidden && (formSettings().off & 6) === 0 && formSettings().v052 === 249;
  t(2, true); t(4, true);
  return r && lab(2).hidden && (formSettings().off & 6) === 6;
}));
ok('0.75: no 0.52 rules row, and the form says none', await A.evaluate(() => {
  const v = document.getElementById('host-version'); v.value = '0.75'; v.dispatchEvent(new Event('change'));
  const r = document.getElementById('host-v052-row').hidden && formSettings().v052 === 0;
  v.value = '0.52'; v.dispatchEvent(new Event('change'));
  return r;
}));
await A.evaluate(() => {
  // (free-for-all: every bot is after us, so a hit comes sooner)
  document.getElementById('host-mode').value = 'dm';
  document.getElementById('host-map').value = 'random';
  document.getElementById('host-size').value = 'small';
  document.getElementById('host-bots').value = '8';
  document.getElementById('host-skill').value = '90';
  document.getElementById('host-time').value = '0';
});
await A.click('#host-start');
ok('the Skirmish starts', await until(async () => (await status(A))?.[14], 150000));
if (!game(A)) { console.log('no game page'); await browser.close(); process.exit(1); }
const g = game(A);
ok('the game hears the 0.52 rule', await until(async () => (await g.evaluate(() => Module._web_v052())) === 1, 20000));
ok('and which 0.52 rules (255: all but Melee damage)', await until(async () => (await g.evaluate(() => Module._web_v052_rules())) === 255, 20000));
ok('the version choice is saved', await A.evaluate(() => JSON.parse(localStorage.getItem('aos.host') || '{}')['host-version'] === '0.52'));
// past the Ready menu, onto team 1 with the first (only) gun, as tests/hostmodes.mjs does
for (let i = 0; i < 10; i++) {
  await A.waitForTimeout(400);
  if (await g.evaluate(() => !document.getElementById('menu').hidden).catch(() => false)) { await g.click('#m-resume').catch(() => {}); break; }
}
await g.evaluate(() => document.getElementById('canvas').focus());
for (let i = 0; i < 10 && !((await status(A))?.[7]); i++) { await A.keyboard.press('Digit1'); await A.waitForTimeout(700); await A.keyboard.press('Digit1'); await A.waitForTimeout(700); }
const s = await status(A);
ok(`spawned with the rifle, 10 + 40 rounds and 2 grenades (weapon ${s?.[15]}, ${s?.[1]} + ${s?.[2]}, grenades ${s?.[4]})`, s && s[7] && s[15] === 0 && s[1] === 10 && s[2] === 40 && s[4] === 2);
// the bots' rifle hits: watch our health for a while (only damage from full health counts as one hit)
const drops = [];
let last = s?.[22] ?? 100;
const t0 = Date.now();
while (Date.now() - t0 < 180000 && !drops.some((d) => d === 40 || d === 25 || d === 49 || d === 33)) {
  await new Promise((r) => setTimeout(r, 150));
  const st = await status(A);
  if (!st) continue;
  const hp = st[22];
  if (st[7] && hp < last && hp > 0) drops.push(last - hp);
  last = st[7] ? hp : 100;
  if (st[6]) { await A.keyboard.press('Digit1'); await A.waitForTimeout(500); await A.keyboard.press('Digit1'); }
}
console.log(`  health lost per hit: ${drops.join(', ') || 'none seen'}`);
// (a grenade's damage could be anything: only 0.75's rifle numbers fail, and a 0.52 one must show)
ok(`bots' rifle hits take 0.52's damage (40 torso, 25 limbs) and never 0.75's 49 / 33`, drops.some((d) => d === 40 || d === 25) && !drops.some((d) => d === 49 || d === 33));
await g.evaluate(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin));
await until(() => A.evaluate(() => !lanSession), 5000);
await A.context().close();
}

// ---- Beta 0.52's pickaxe, Melee damage, the look and the chat sound (ONLY=room skips it) ----
if (process.env.ONLY !== 'room') {
// a tiny silent .wav standing in for a player's own chat.wav (a test file, not a game asset)
const WAV = (() => { const n = 64, b = new Uint8Array(44 + n), d = new DataView(b.buffer); const w = (o, s) => [...s].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
  w(0, 'RIFF'); d.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, 22050, true); d.setUint32(28, 22050, true); d.setUint16(32, 1, true); d.setUint16(34, 8, true); w(36, 'data'); d.setUint32(40, n, true); b.fill(128, 44); return [...b]; })();
// a 0.52 Skirmish on a small flat map with one weak bot; v052: the rules mask to tick
async function skirmish052(name, v052, own) {
  const P = await player(name);
  P.setDefaultTimeout(120000);
  if (own) await P.evaluate(async (bytes) => { await CUSTOM.add([new File([new Uint8Array(bytes)], 'chat.wav')]); }, WAV);
  await P.click('#skirmish-btn');
  await P.evaluate((mask) => {
    const v = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); };
    v('host-version', '0.52');
    for (const b of document.querySelectorAll('#s-host [data-v052]')) { b.checked = !!(mask & Number(b.dataset.v052)); b.dispatchEvent(new Event('change')); }
    v('host-mode', 'dm'); v('host-map', 'random'); v('host-type', 'flat'); v('host-size', 'small');
    document.getElementById('host-bots').add(new Option('1', '1')); v('host-bots', '1'); v('host-skill', '25'); v('host-time', '0');
  }, v052);
  await P.click('#host-start');
  // (a test capped to two cores, tests/capped.ps1, loads the game slowly)
  await until(async () => (await status(P))?.[14], 300000);
  const g = game(P);
  if (!g) throw new Error('the game never connected');
  for (let i = 0; i < 10; i++) {
    await P.waitForTimeout(400);
    if (await g.evaluate(() => !document.getElementById('menu').hidden).catch(() => false)) { await g.click('#m-resume').catch(() => {}); break; }
  }
  for (let i = 0; i < 12 && !((await status(P))?.[7]); i++) { await g.click('#canvas').catch(() => {}); await P.keyboard.press('Digit1'); await P.waitForTimeout(600); await P.keyboard.press('Digit1'); await P.waitForTimeout(700); }
  await g.evaluate(() => document.getElementById('m-resume')?.click()).catch(() => {});
  const w = P.workers().filter((x) => /host-worker/.test(x.url())).pop();
  const test = (op, a = 0, b = 0, c = 0, d = 0) => w.evaluate(([op, a, b, c, d]) => mod._host_test(op, a, b, c, d), [op, a, b, c, d]);
  return { P, g, test };
}
const leaveGame = async (P, g) => { await g.evaluate(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin)).catch(() => {}); await until(() => P.evaluate(() => !lanSession), 5000); await P.context().close(); };
// the bot pinned two blocks east of me, me left alone by it; the pickaxe swung at it for a while:
// the bot's health on the server after
async function swingAtBot(P, g, test) {
  const me = await test(11), bot = await test(8, 0);
  await test(1, me, 1); await test(3, bot, 1);
  const x = Math.floor((await test(6, me, 2)) / 100), y = Math.floor((await test(6, me, 3)) / 100);
  await test(2, bot, x + 2, y, 0);
  await g.evaluate(() => Module._web_select_tool(4));
  await P.waitForTimeout(800);
  await g.evaluate((id) => Module._web_test_track(id, 0), bot);
  await P.waitForTimeout(300);
  for (let i = 0; i < 6; i++) { await P.mouse.move(512, 300); await P.mouse.down(); await P.waitForTimeout(450); await P.mouse.up(); await P.waitForTimeout(100); }
  await g.evaluate(() => Module._web_test_track(-1, 0));
  return { hp: await test(6, bot, 14), alive: await test(6, bot, 0), item: await test(6, me, 13), me, bot };
}
{
  const { P, g, test } = await skirmish052('Pia', 255, true);
  ok('pickaxe game: spawned', (await status(P))?.[7]);
  ok('the pickaxe is offered (status 27) and its touch button shows', (await status(P))?.[27] === 1);
  // the 0.52 files in the game's file system, unchanged; the player's own chat.wav over 0.52's
  const fs = await g.evaluate(() => ['/wav/052/semishoot.wav', '/png/052/knumb.png', '/png/052/icon.png', '/kv6/052/pickaxe.kv6'].map((f) => { try { return Module.FS.readFile(f).length; } catch (e) { return -1; } }));
  ok(`Beta 0.52's files are in the game, as large as the originals (${fs})`, fs.join() === '112844,12785,177,2164');
  ok("the player's own chat.wav replaces 0.52's copy too (theirs wins in either look)", await g.evaluate((n) => Module.FS.readFile('/wav/052/chat.wav').length === n && Module.FS.readFile('/wav/chat.wav').length === n, WAV.length));
  // Look and sound: 0.75 by default; 0.52; as the game (this one is 0.52)
  const look = (v) => g.evaluate((v) => { const p = AOS.loadProfile(1); p.look052 = v; AOS.saveProfile(1, p); applySettings(p); return Module._web_look052(); }, v);
  ok('Look and sound: 0.75 by default', await g.evaluate(() => AOS.loadProfile(1).look052 === '0.75' && Module._web_look052() === 0));
  ok('Look and sound 0.52: the 0.52 files', (await look('0.52')) === 1);
  ok('Look and sound Match the game, in a 0.52 game: the 0.52 files', (await look('game')) === 1);
  await P.screenshot({ path: `${process.argv[2] || '.'}/v052-look052.png` }).catch(() => {});
  ok('back to 0.75: the 0.75 files', (await look('0.75')) === 0);
  // the chat sound: on by default, as a chat line arrives; off: none
  const chat = async (text) => { const n = await g.evaluate(() => Module._web_test_chat_sounds()); await g.evaluate((t) => Module.ccall('web_chat', null, ['string', 'number'], [t, 0]), text); await P.waitForTimeout(1500); return (await g.evaluate(() => Module._web_test_chat_sounds())) - n; };
  ok('Chat sound: on by default', await g.evaluate(() => AOS.loadProfile(1).chatSound === true));
  ok('Chat sound on: a chat line plays it', (await chat('hello')) >= 1);
  await g.evaluate(() => { const p = AOS.loadProfile(1); p.chatSound = false; AOS.saveProfile(1, p); applySettings(p); });
  ok('Chat sound off: none', (await chat('quiet')) === 0);
  // the pickaxe at a bot, Melee damage off: no harm
  const r = await swingAtBot(P, g, test);
  ok(`the host takes the pickaxe as tool 4 (${r.item}) and the client holds it (${(await status(P))?.[0]})`, r.item === 4 && (await status(P))?.[0] === 4);
  ok(`Melee damage off: the pickaxe never hurts the bot (hp ${r.hp})`, r.alive === 1 && r.hp === 100);
  // the pickaxe digs: straight down, the block under my feet goes (three hits)
  const me = r.me;
  const fx = Math.floor((await test(6, me, 2)) / 100), fy = Math.floor((await test(6, me, 3)) / 100), feet = (await test(6, me, 4)) / 100;
  let bz = Math.round(feet);
  if (!(await test(17, fx, fy, bz))) bz++;
  const solid0 = await test(17, fx, fy, bz);
  await g.evaluate(() => Module._web_touch_look(0, 10));
  await P.mouse.move(512, 300); await P.mouse.down(); await P.waitForTimeout(2500); await P.mouse.up();
  const solid1 = await test(17, fx, fy, bz);
  ok(`the pickaxe digs the block under the feet (${fx},${fy},${bz}: ${solid0} -> ${solid1})`, solid0 === 1 && solid1 === 0);
  await leaveGame(P, g);
}
{
  const { P, g, test } = await skirmish052('Mel', 511, false);
  ok('Melee damage game: the rules say so (511)', await g.evaluate(() => Module._web_v052_rules()) === 511);
  const r = await swingAtBot(P, g, test);
  ok(`Melee damage on: the pickaxe hurts the bot as 0.75's spade (hp ${r.hp}, alive ${r.alive})`, r.item === 4 && (r.alive === 0 || r.hp <= 20));
  await leaveGame(P, g);
}
{
  const { P, g } = await skirmish052('Nop', 255 - 32, false);
  ok('Pickaxe unticked: no pickaxe (status 27 is 0)', (await status(P))?.[27] === 0);
  await g.evaluate(() => Module._web_select_tool(4));
  await P.waitForTimeout(500);
  ok('and key 5 does not give it', (await status(P))?.[0] !== 4);
  await leaveGame(P, g);
}
}

// ---- an online 0.52 room in Find game (a fresh page hosts it) ----
if (process.env.ONLY !== 'tools') {
const ROOM = 'Old ' + Math.random().toString(36).slice(2, 7);
const H = await player('Hana');
await H.click('[data-go="s-multi"]');
await H.click('#online-host');
await H.evaluate((room) => {
  document.getElementById('host-name').value = room;
  const v = document.getElementById('host-version'); v.value = '0.52'; v.dispatchEvent(new Event('change'));
  document.getElementById('host-map').value = 'random';
  document.getElementById('host-bots').value = '0';
  document.getElementById('host-access').value = 'public';
}, ROOM);
await H.click('#host-start');
ok('the 0.52 room opens', await until(() => visible(H, 's-room'), 30000));
ok('the room shows its version', await until(() => H.evaluate(() => document.getElementById('room-settings').textContent.includes('v0.52')), 10000));
ok('and its 0.52 rules', await H.evaluate(() => /0\.52 rules: rifle damage, rifle only, no sprint, fall damage, 3-hit blocks, pickaxe, spread, ammo$/m.test(document.getElementById('room-settings').innerText)));
const B = await player('Bob');
await B.click('[data-go="s-multi"]');
await B.click('#s-multi [data-go="s-find"]');
const row = () => B.evaluate((r) => { const x = [...document.querySelectorAll('.room-row')].find((e) => e.querySelector('.rr-name')?.textContent === r); return x ? x.querySelector('.rr-ver')?.textContent || '' : null; }, ROOM);
ok('Find game lists the room with its version (v0.52)', await until(async () => (await row()) === 'v0.52', 60000));
const filter = async (v, want) => { await B.selectOption('#find-ver', v); return until(async () => (await row()) === want, 15000); };
ok('the filter at 0.75 hides it', await filter('0.75', null));
ok('the filter at 0.52 shows it', await filter('0.52', 'v0.52'));
ok('All shows it', await filter('all', 'v0.52'));
await H.click('#room-leave').catch(() => {});
}
ok(`no page errors ${errors.join(' | ')}`, !errors.length);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
