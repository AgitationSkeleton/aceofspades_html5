// Zombie Infection: a Skirmish against 8 bots with a 2-minute round. About a quarter start as
// zombies, survivors who die turn (with a chat line), a team change is refused, a zombie holds only
// its arms, and the round ends with a winner and a new round with new zombies.
// Usage: node tests/zombie.mjs [outdir]   (relay on AOS_PORT, default 8791; SHOTS=1 also saves
// zombie-third.png and zombie-arms.png to outdir)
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
  localStorage.setItem('aos.profile.1', JSON.stringify({ ...p, name: 'Tester' }));
});
const page = await ctx.newPage();
const errors = [], logs = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => logs.push(m.text()));
const host = (re) => logs.filter((l) => l.startsWith('[host]') && re.test(l));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(800);
await page.click('#skirmish-btn');
await page.evaluate(() => {
  const set = (id, v) => { document.getElementById(id).value = v; };
  set('host-t2name', 'Green'); set('host-t2color', '#00ff00');
  set('host-mode', 'zombie'); document.getElementById('host-mode').onchange();
  set('host-map', 'random'); document.getElementById('host-map').onchange();
  set('host-type', 'classic'); set('host-size', 'small');
  set('host-bots', '8'); set('host-skill', '25'); set('host-time', '2');   // (Easy: the survivors miss enough for zombies to reach them)
});
const form = await page.evaluate(() => ({
  lms: !document.getElementById('host-lmsbonus-row').hidden && !document.getElementById('host-lmsreveal-row').hidden,
  ff: document.getElementById('host-ff-row').hidden,
  team2: document.getElementById('host-t2name').value + ' ' + document.getElementById('host-t2color').value,
  label: document.getElementById('host-time-label').textContent,
}));
ok(`the host form: Last Man Standing rows, no friendly fire, round time, ${form.team2}`, form.lms && form.ff && form.team2 === 'Zombies #808080' && form.label === 'Round time (min)');
await page.click('#host-start');
const game = () => page.frames().find((f) => f.url().includes('play.html'));
ok('the game loads', await until(async () => (await game().evaluate(() => Module._web_state())) & 256, 60000));
await game().evaluate(() => { if (!document.getElementById('menu').hidden) document.getElementById('m-resume').click(); });
// [phase, survivors, zombies, lms, seconds, winner, me a zombie, my tool, my id, nearest zombie, its distance x100]
const zs = () => game().evaluate(() => {
  const p = Module._malloc(64);
  Module._web_zombie_status(p);
  const a = Array.from(Module.HEAP32.subarray(p >> 2, (p >> 2) + 11));
  Module._free(p);
  return a;
});
const status = () => game().evaluate(() => window.aosStatus());
// Watched all along: the gun screen at each new map (picked for the player), each round as it
// starts (survivors and zombies as first counted), the result (it shows for a few seconds), the
// last man standing.
const rounds = [];
let heardWinner = -1, lastPhase = -1, heardLms = -1;
const watch = setInterval(async () => {
  const a = await zs().catch(() => null), st = await status().catch(() => null);
  if (!a || !st) return;
  if (st[6] === 2 || (st[6] === 1 && !st[12])) await game().evaluate(() => Module._web_action(1)).catch(() => {});
  if (a[0] === 1 && lastPhase !== 1) rounds.push({ survivors: a[1], zombies: a[2] });
  if (a[0] === 2 && a[5] >= 0) heardWinner = a[5];
  if (a[0] === 1 && a[3] >= 0) heardLms = a[3];
  lastPhase = a[0];
}, 400);
ok('the player gets into the game', await until(async () => (await status())?.[7], 30000));
ok('the game knows the mode', (await status())?.[24] === 5);
ok('the pause menu offers no team change', await game().evaluate(() => document.getElementById('m-team').disabled));

// ---- the first zombies ----
ok('a wait before the first zombies', await until(async () => (await zs())[0] === 0, 20000));
ok('the first zombies are picked', await until(() => host(/Zombies picked/).length >= 1, 60000));
const pick = host(/Zombies picked/)[0]?.match(/picked: (\d+) of (\d+)/);
const k = Number(pick?.[1]), n = Number(pick?.[2]);
ok(`about a quarter start as zombies (${k} of ${n})`, n >= 8 && k === Math.max(1, Math.round(n / 4)));
await page.waitForTimeout(1500);
let z = await zs();
ok(`the client counts them (${z[1]} survivors, ${z[2]} zombies, ${z[4]} s left)`, z[0] === 1 && z[2] === k && z[1] + z[2] === n && z[4] > 90 && z[4] <= 120);
const spawns = logs.map((l) => l.match(/spawning at: ([\d.]+) ([\d.]+)/)).filter(Boolean).map((m) => Number(m[1]));
ok(`zombies respawn on the far side (x ${spawns.slice(-k).map((x) => x.toFixed(0)).join(', ')} after ${spawns.slice(0, n).map((x) => x.toFixed(0)).join(', ')})`,
  spawns.slice(-k).every((x) => x > 256) && spawns.slice(0, Math.min(n, spawns.length - k)).every((x) => x < 256));
ok('the chat says who turned', await game().evaluate(() => Module.ccall('web_chat_find', 'number', ['string'], ['has joined the infected!'])) > 0);

// ---- no team changes ----
const myTeam = (await status())[8];
await game().evaluate((t) => Module._web_request_team(t), 1 - myTeam);
await page.waitForTimeout(2500);
ok(`a team change is refused (team ${myTeam} -> ${(await status())[8]})`, host(/Team change refused/).length >= 1 && (await status())[8] === myTeam);
await game().evaluate(() => Module._web_open_screen(1));
await page.waitForTimeout(300);
ok('the team screen does not open', (await status())[6] === 0);

// ---- conversions; the zombie's arms ----
const turned = await until(() => host(/Turned:/).length >= 1, 240000);
ok(`survivors who die turn (${host(/Turned:/).map((l) => l.replace(/.*Turned: /, '')).join(', ')})`, turned);
const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: `${outdir}/${name}` }); };
// once I am a zombie (picked or turned; this round or the next), alive: my arms in first person,
// then my body from the front (the F4 debug camera). The rounds go on meanwhile.
let arms = false;
await until(async () => {
  z = await zs();
  const s = await status();
  if (!(z[6] && s[7] && z[0] === 1)) return false;
  ok(`a zombie holds only its arms (tool ${z[7]})`, z[7] === 0);
  await game().evaluate(() => Module._web_select_tool(2));   // (the gun: refused)
  await page.waitForTimeout(400);
  ok('a zombie cannot take its gun', (await zs())[7] === 0);
  await shot('zombie-arms.png');
  await game().evaluate((id) => Module._web_test_bodyview(id, 1.1), z[8]);   // (from the front, a little to the side)
  await page.waitForTimeout(1200);
  await shot('zombie-third.png');
  await game().evaluate(() => Module._web_test_bodyview(-1, 0));
  await game().evaluate(() => { document.getElementById('canvas').focus(); });
  await page.keyboard.down('Tab');
  await page.waitForTimeout(400);
  await shot('zombie-scores.png');
  await page.keyboard.up('Tab');
  arms = true;
  return true;
}, 300000);
ok('the player became a zombie (picked or turned)', arms);

// ---- the end of the round, and the next ----
const ended = await until(() => host(/ win[ !]/).length >= 1, 150000);
ok(`the round ends with a winner (${host(/ win[ !]/)[0]?.replace(/.*INFO: /, '')})`, ended);
const heard = await until(() => heardWinner >= 0, 10000);
ok(`the client hears who won (${heardWinner === 1 ? 'zombies' : heardWinner === 0 ? 'survivors' : 'nobody'})`, heard);
const again = await until(() => rounds.length >= 2, 150000);
const picked = host(/Zombies picked/).map((l) => l.match(/picked: (\d+) of (\d+)/)).map((m) => [Number(m[1]), Number(m[2])]);
ok(`a new round starts, everyone a survivor but the new zombies (rounds as they began: ${rounds.map((r) => `${r.survivors}+${r.zombies}`).join(', ')}; picked ${picked.map((p) => p.join(' of ')).join(', ')})`,
  again && rounds[1].zombies === picked[1]?.[0] && rounds[1].survivors + rounds[1].zombies === picked[1]?.[1]);
if (host(/last man standing/).length)
  ok(`the client knows the last man standing (${host(/last man standing/)[0].replace(/.*INFO: /, '')}, id ${heardLms})`, heardLms >= 0);
clearInterval(watch);
ok(`no page errors ${errors.join(' | ')}`, !errors.length);
if (process.env.DEBUG) console.log(host(/killed|infected|win|picked|last man|refused/).join('\n'));
await browser.close();
process.exit(fails ? 1 : 0);
