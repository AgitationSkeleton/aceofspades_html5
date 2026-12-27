// LAN host options: bots, Team Deathmatch with a frag limit, free-for-all Deathmatch, Creative
// (flight, no damage) and weapon rules. One headless browser hosts each game from the menu and
// plays in it. Reads the host server's log (printed to the console as "[host] ...").
// Usage: node tests/hostmodes.mjs   (relay on :8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const base = `http://localhost:${AOS_PORT}/`;
const ok = (name, cond) => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
const browser = await chromium.launch({
  headless: true,
  args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({ viewport: { width: 900, height: 560 } });
await ctx.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
});
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(base);
await page.waitForTimeout(1500);

const game = () => page.frames().find((f) => f.url().includes('play.html'));
const status = async () => { const f = game(); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }
const hostLines = (from) => logs.slice(from).filter((l) => l.startsWith('[host]'));

async function host(opts) {
  await page.evaluate(() => { for (const x of document.querySelectorAll('.screen')) x.hidden = x.id !== 's-host'; });
  await page.evaluate((o) => {
    const $ = (id) => document.getElementById(id);
    $('host-mode').value = o.mode; $('host-mode').dispatchEvent(new Event('change'));
    $('host-map').value = 'random';
    $('host-bots').value = String(o.bots); $('host-skill').value = '70';
    $('host-frags').value = String(o.frags ?? 30); $('host-time').value = '0';
    $('host-wpreset').value = String(o.off ?? 0); $('host-wpreset').dispatchEvent(new Event('change'));
  }, opts);
  const from = logs.length;
  await page.click('#host-start');
  const up = await until(() => page.evaluate(() => !document.getElementById('host-play').hidden), 60000);
  await page.click('#host-play');
  // into the game: past the Ready menu, team 1, then the first gun
  await until(() => status().then((s) => s && s[14]), 60000);
  const f = game();
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(400);
    if (await f.evaluate(() => !document.getElementById('menu').hidden).catch(() => false)) { await f.click('#m-resume').catch(() => {}); break; }
  }
  await f.evaluate(() => document.getElementById('canvas').focus());
  for (let i = 0; i < 8 && !((await status())?.[7]); i++) { await page.keyboard.press('Digit1'); await page.waitForTimeout(700); await page.keyboard.press('Digit1'); await page.waitForTimeout(700); }
  return { up, from };
}
const tap = async () => { await page.keyboard.down('Space'); await page.waitForTimeout(90); await page.keyboard.up('Space'); };
async function stopHost() {
  await page.evaluate(() => document.querySelector('#play iframe') && window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  // back to the menu page and stop the server
  await page.evaluate(() => { for (const x of document.querySelectorAll('.screen')) x.hidden = x.id !== 's-host'; document.getElementById('play').hidden = true; document.getElementById('menu-screens').hidden = false; });
  await page.evaluate(() => { document.querySelector('#play').innerHTML = ''; document.getElementById('host-stop').click(); });
  await page.waitForTimeout(1500);
}

// ---- Team Deathmatch, 6 bots, first team to 3 kills ----
let r;
if (!process.env.ONLY_CREATIVE) {
r = await host({ mode: 'tdm', bots: 6, frags: 3 });
ok('TDM: server up', r.up);
ok('TDM: the game knows the mode', (await status())?.[24] === 2);
const bots = await until(() => hostLines(r.from).filter((l) => l.includes('Bot ')).length >= 6, 20000);
ok(`TDM: six bots joined (${hostLines(r.from).filter((l) => l.includes('Bot ')).map((l) => l.replace(/.*Bot (\S+ \S+).*/, '$1')).join(', ')})`, bots);
if (process.env.FAST) { await page.waitForTimeout(45000); console.log(hostLines(r.from).filter((l) => /BOTDBG/.test(l)).slice(-18).join('\n')); await browser.close(); process.exit(0); }
const kills = await until(() => hostLines(r.from).some((l) => / killed /.test(l)), 150000);
ok(`TDM: bots fight (${hostLines(r.from).filter((l) => / killed /.test(l)).length} kills)`, kills);
const won = await until(() => hostLines(r.from).some((l) => /wins the round/.test(l)), 240000);
ok(`TDM: frag limit ends the round (${hostLines(r.from).find((l) => /wins/.test(l)) || 'no winner yet: ' + hostLines(r.from).filter((l) => / killed /.test(l)).length + ' kills'})`, won);
if (process.env.BOTDBG) console.log(hostLines(r.from).filter((l) => /BOTDBG/.test(l)).join('\n'));
if (process.env.ONLY === 'tdm') { await browser.close(); process.exit(0); }
await stopHost();

// ---- free-for-all: bots shoot whoever they see, team or not ----
r = await host({ mode: 'dm', bots: 6, frags: 50 });
ok('DM: the game knows the mode', (await status())?.[24] === 3);
const ffa = await until(() => hostLines(r.from).filter((l) => / killed /.test(l)).length >= 2, 240000);   // (bots are slower to spot and hit since the difficulty change)
ok(`DM: kills happen (${hostLines(r.from).filter((l) => / killed /.test(l)).length})`, ffa);
await stopHost();

}
// ---- Creative and weapon rules (spade only) ----
r = await host({ mode: 'creative', bots: 0, off: 55 });
let s = await status();
ok('Creative: the game knows the mode', s?.[24] === 4);
ok(`Spade only: the player holds the spade (tool ${s?.[0]})`, s?.[0] === 0);
const y0 = s?.[17];
await game().click('canvas').catch(() => {});   // (the keys go to the game, not the menu page)
await page.waitForTimeout(300);
// (up to three tries: in a headless page the first keys sometimes do not reach the game yet)
for (let i = 0; i < 3; i++) {
  await tap();
  await page.waitForTimeout(120);
  await tap();
  await page.waitForTimeout(400);
  s = await status();
  if (s?.[23] === 1) break;
  await page.waitForTimeout(800);
}
console.log('status after double tap', JSON.stringify(s));
ok('Creative: double-tap jump starts flying', s?.[23] === 1);
await page.keyboard.down('Space');
await page.waitForTimeout(1500);
await page.keyboard.up('Space');
s = await status();
ok(`Creative: holding jump rises (${y0} -> ${s?.[17]})`, s?.[17] > y0 + 200);
ok('Creative: still flying after rising', s?.[23] === 1);
await tap();
await page.waitForTimeout(120);
await tap();
await page.waitForTimeout(3000);
s = await status();
ok(`Creative: a double tap stops flying and the fall hurts nobody (health ${s?.[22]})`, s?.[23] === 0 && s?.[22] === 100);
await stopHost();

ok(`no page errors ${logs.filter((l) => l.startsWith('[pageerror]')).join(' | ')}`, !logs.some((l) => l.startsWith('[pageerror]')));
await browser.close();
