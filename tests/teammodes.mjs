// Babel with 4 teams (the neutral flag, "I 4") and Creative with one team (no team screen).
// Usage: node tests/teammodes.mjs   (relay on AOS_PORT, default 8781)
import { chromium } from 'playwright';
const base = `http://localhost:${process.env.AOS_PORT || '8781'}/`;
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--mute-audio'] });
const errors = [];
const game = (p) => p.frames().find((f) => f.url().includes('play.html'));
const status = async (p) => { const f = game(p); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
async function skirmish(name, mode, teams) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 500 } });
  await ctx.addInitScript((n) => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; localStorage.setItem('aos.profile.1', JSON.stringify({ name: n })); }, name);
  const P = await ctx.newPage();
  P.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await P.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await P.waitForTimeout(1000);
  await P.click('#skirmish-btn');
  const form = await P.evaluate(([mode, teams]) => {
    const v = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); };
    v('host-mode', mode); v('host-teams', String(teams)); v('host-map', 'random'); v('host-type', 'flat'); v('host-size', 'small');
    v('host-bots', '0'); v('host-time', '0');
    const t1 = document.getElementById('host-t1name'); t1.value = 'Xx';
    document.getElementById('host-teams-reset').click();
    return { row: !document.getElementById('host-teamcount-row').hidden, value: document.getElementById('host-teams').value, one: !document.getElementById('host-teams-one').hidden,
      names: !document.getElementById('host-teams-row').hidden, reset: t1.value === 'Blue' };
  }, [mode, teams]);
  await P.click('#host-start');
  await until(async () => (await status(P))?.[14], 180000);
  return { P, form };
}
{
  const { P, form } = await skirmish('Bab', 'babel', 4);
  ok(`Babel offers the team count (4 kept, One team hidden): ${JSON.stringify(form)}`, form.row && form.value === '4' && !form.one && form.names && form.reset);
  const g = game(P);
  ok('Babel 4: the game hears 4 teams', await until(async () => (await status(P))?.[25] === 4, 60000));
  // the team screen: team 3 (Red) by key 3
  for (let i = 0; i < 10; i++) { await P.waitForTimeout(400); if (await g.evaluate(() => !document.getElementById('menu').hidden).catch(() => false)) { await g.click('#m-resume').catch(() => {}); break; } }
  for (let i = 0; i < 12 && !((await status(P))?.[7]); i++) { await g.click('#canvas').catch(() => {}); await P.keyboard.press('Digit3'); await P.waitForTimeout(600); await P.keyboard.press('Digit1'); await P.waitForTimeout(700); }
  ok('Babel 4: spawned', (await status(P))?.[7]);
  const w = P.workers().filter((x) => /host-worker/.test(x.url())).pop();
  const flagLine = await w.evaluate(() => mod._host_test(11)).catch(() => -1);
  ok(`Babel 4: a player on the server (${flagLine})`, flagLine >= 0);
  await P.keyboard.down('Tab'); await P.waitForTimeout(800);
  await P.screenshot({ path: `${process.argv[2] || '.'}/babel4.png` }).catch(() => {});
  await P.keyboard.up('Tab');
  await P.context().close();
}
{
  const { P, form } = await skirmish('Cre', 'creative', 1);
  ok(`Creative offers One team: ${JSON.stringify(form)}`, form.row && form.value === '1' && form.one && !form.names);
  ok('Creative one team: the game hears 1 team', await until(async () => (await status(P))?.[25] === 1, 60000));
  const g = game(P);
  for (let i = 0; i < 10; i++) { await P.waitForTimeout(400); if (await g.evaluate(() => !document.getElementById('menu').hidden).catch(() => false)) { await g.click('#m-resume').catch(() => {}); break; } }
  for (let i = 0; i < 12 && !((await status(P))?.[7]); i++) { await g.click('#canvas').catch(() => {}); await P.keyboard.press('Digit1'); await P.waitForTimeout(700); }
  const s = await status(P);
  ok(`Creative one team: spawned without picking a team`, s?.[7]);
  await P.context().close();
}
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
