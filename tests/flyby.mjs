// The menu page: the fly-through background draws (and moves), stops during a game, and a
// one-server deployment (relay --only-pins) shows "Connect to <label>" with no server list,
// no join by address and no relay setting.
// Usage: node tests/flyby.mjs [outdir]
// (relays: 8791 as usual; 8796 with --only-pins --label "Test Arcade" --pin 127.0.0.1:32899)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';   // (the dev relay's port)

const outdir = process.argv[2] || '.';
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const result = (ok, what) => console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
const errors = [];

// ---- the open site ----
let page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(3500);
result(await page.evaluate(() => document.getElementById('flyby')?.classList.contains('on')), 'fly-through is drawing');
const a = await page.screenshot({ path: `${outdir}/flyby-1.png` });
await page.waitForTimeout(1500);
const b = await page.screenshot({ path: `${outdir}/flyby-2.png` });
result(!a.equals(b), 'the view moves');
result(await page.evaluate(() => document.querySelector('.tag').textContent === 'CLASSIC 0.75'), 'title line reads CLASSIC 0.75');
await page.waitForTimeout(12000);
const fight = await page.evaluate(() => window.aosFlyby());
result(fight.bots >= 6 && fight.shots > 0, `soldiers skirmish in the background (${JSON.stringify(fight)})`);
result(await page.evaluate(() => window.aosMusic().src.endsWith('music/menu.mp3')), 'menu music is set up');
await page.goto(`http://localhost:${AOS_PORT}/?flyby=close`);
await page.waitForTimeout(4000);
await page.evaluate(() => { document.getElementById('menu-screens').style.visibility = 'hidden'; });
await page.screenshot({ path: `${outdir}/flyby-close.png` });
await page.evaluate(() => { document.getElementById('menu-screens').style.visibility = ''; });
result(await page.evaluate(() => !!document.querySelector('[data-go="s-servers"]') && !document.getElementById('relay-setting') && document.getElementById('connect').hidden),
  'open site: server list and join by address are there, no relay setting');
await page.close();

// ---- one-server deployment ----
page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(e.message));
await page.addInitScript(() => localStorage.setItem('aos.relay', 'ws://example.invalid/relay'));   // ignored there
await page.goto('http://localhost:8796/');
await page.waitForTimeout(1500);
const ui = await page.evaluate(() => ({
  connect: !document.getElementById('connect').hidden && document.getElementById('connect').textContent,
  split: document.getElementById('split-connect').textContent,
  servers: !!document.querySelector('[data-go="s-servers"]'),
  direct: !!document.querySelector('[data-go="s-direct"]') || !!document.getElementById('split-direct'),
  relaySetting: !!document.getElementById('relay-setting'),
  relay: AOS.relayUrl(),
}));
console.log(JSON.stringify(ui));
result(ui.connect === 'Join Test Arcade' && ui.split === 'Join Test Arcade', 'one server: "Join Test Arcade" in the Multiplayer and splitscreen menus');
result(!ui.servers && !ui.direct && !ui.relaySetting, 'one server: no server list, join by address or relay setting');
result(ui.relay === 'ws://localhost:8796/relay', 'one server: a saved relay address is ignored');
await page.screenshot({ path: `${outdir}/flyby-locked.png` });
await page.click('[data-go="s-multi"]');   // (the button is in Multiplayer)
await page.click('#connect');
await page.waitForTimeout(1500);
const playing = await page.evaluate(() => ({ src: document.querySelector('#play iframe')?.src || '', flyby: document.getElementById('flyby').hidden }));
result(/ip=10\.255\.255\.1%3A32899/.test(playing.src), `Connect joins the pin's public address (${playing.src.replace(/^.*\?/, '')})`);
result(playing.flyby, 'the fly-through stops during a game');
let joined = false;
const frame = page.frames().find((f) => f.url().includes('play.html'));
for (let i = 0; i < 40 && !joined && frame; i++) {
  await page.waitForTimeout(1000);
  joined = await frame.evaluate(() => typeof Module !== 'undefined' && !!Module._web_state && document.getElementById('status').hidden).catch(() => false);
}
result(joined, 'and the game connects through the one-server relay');
result(!errors.length, `no page errors ${errors.join(' | ')}`);
await browser.close();
