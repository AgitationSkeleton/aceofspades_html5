// The map repository browser (Saved levels > Browse maps..., and the host map list's Browse map
// repository...) against a mock of aos.party (tests/fixtures/aosparty-mock.mjs), never the real
// site: listing, pages, search, thumbnails, saving a map into Saved levels, starting a Skirmish
// on one, and picking one for the host setup.
// Spawns its own relay (port 8784, or MAPREPO_PORT) serving dist/ with --map-repo at the mock.
// Usage: node tests/maprepo.mjs [outdir]
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, MAPS } from './fixtures/aosparty-mock.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.MAPREPO_PORT || 8784);
const outdir = process.argv[2] || '';
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; }

const mock = await startMock();
const relay = spawn(process.execPath, [path.join(ROOT, 'server', 'relay.mjs'), '--port', String(PORT), '--host', '127.0.0.1', '--no-master', '--no-lobby',
  '--map-repo', `http://127.0.0.1:${mock.port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let relayOut = '';
relay.stdout.on('data', (d) => { relayOut += d; });
relay.stderr.on('data', (d) => { relayOut += d; });
const health = () => fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok).catch(() => false);
if (!(await until(health, 8000))) { console.log('FAIL relay did not start\n' + relayOut); relay.kill(); mock.close(); process.exit(1); }

const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
  await ctx.addInitScript(() => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForTimeout(1200);
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('aos-levels'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  const game = () => page.frames().find((f) => f.url().includes('play.html'));
  const status = async () => { const f = game(); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
  const cards = () => page.evaluate(() => [...document.querySelectorAll('#repo-grid .repo-card .level-name')].map((e) => e.textContent));
  const card = (title) => page.locator('#repo-grid .repo-card', { has: page.locator('.level-name', { hasText: new RegExp(`^${title}$`) }) });
  const msg = () => page.textContent('#repo-msg');

  // ---- Saved levels > Browse maps...: the first page ----
  await page.click('button[data-go="s-levels"]');
  ok('Saved levels offers Browse maps...', await page.isVisible('#levels-browse'));
  await page.click('#levels-browse');
  await until(async () => (await cards()).length > 0, 8000);
  let list = await cards();
  ok(`the first page lists 32 maps (${list.length}: ${list.slice(0, 3).join(', ')}...)`, list.length === 32 && list[0] === MAPS[0].title);
  ok(`the page counter and total (${await page.textContent('#repo-page')}, "${await msg()}")`, (await page.textContent('#repo-page')) === '1/2' && /41 maps/.test(await msg()));
  ok('aos.party is credited on the screen', await page.evaluate(() => {
    const a = document.querySelector('#s-maprepo .repo-credit a');
    return !!a && a.href === 'https://aos.party/' && a.offsetParent !== null;
  }));
  ok('Previous is off on page 1', await page.isDisabled('#repo-prev'));
  ok('thumbnails load through the relay', await until(() => page.evaluate(() => {
    const img = document.querySelector('#repo-grid .repo-thumb');
    return img && img.complete && img.naturalWidth === 2 && img.src.includes('/maps/thumb/');
  }), 5000));
  // ---- the next page, then search ----
  await page.click('#repo-next');
  await until(async () => (await cards()).length === MAPS.length - 32, 5000);
  ok(`Next shows page 2 (${await page.textContent('#repo-page')}, ${(await cards()).length} maps)`, (await page.textContent('#repo-page')) === '2/2' && await page.isDisabled('#repo-next'));
  await page.fill('#repo-q', 'harbor');
  await page.press('#repo-q', 'Enter');
  await until(async () => (await cards()).length === 1, 5000);
  list = await cards();
  ok(`search finds the map (${list.join(', ')}; "${await msg()}")`, list.length === 1 && list[0] === 'Harbor Arena' && /1 map matches "harbor"/.test(await msg()));
  const info = await card('Harbor Arena').evaluate((c) => c.innerText);
  ok(`the card shows authors, description and tags, without emoji (${info.replace(/\n/g, ' | ')})`,
    /by Mock Author, Second Author/.test(info) && /Bob's & Ann's harbor/.test(info) && /Arena, Glow/.test(info) && !/[\u{1F000}-\u{1FFFF}]/u.test(info));
  await page.fill('#repo-q', 'second author');
  await page.click('#repo-search');
  await until(async () => (await cards()).length === 1, 5000);
  ok('search matches authors too', (await cards())[0] === 'Harbor Arena');
  await page.fill('#repo-q', 'zzzz nothing');
  await page.click('#repo-search');
  await until(async () => /No maps match/.test(await msg()), 5000);
  ok(`no match says so ("${await msg()}")`, (await cards()).length === 0 && /No maps match "zzzz nothing"/.test(await msg()));
  if (outdir) await page.screenshot({ path: path.join(outdir, 'maprepo-empty.png') });

  // ---- Save: into Saved levels, with where it came from ----
  await page.fill('#repo-q', 'harbor');
  await page.click('#repo-search');
  await until(async () => (await cards()).length === 1, 5000);
  if (outdir) await page.screenshot({ path: path.join(outdir, 'maprepo.png') });
  await card('Harbor Arena').locator('button', { hasText: 'Subscribe' }).click();
  await until(async () => /Subscribed to "Harbor Arena"/.test(await msg()), 10000);
  ok(`Subscribe downloads the map into this browser ("${await msg()}")`, /Subscribed to "Harbor Arena": it is in Saved Maps/.test(await msg()));
  const saved = await page.evaluate(async () => (await LEVELS.list()).map((l) => ({ name: l.name, size: l.size, source: l.source, thumb: l.thumb.length })));
  ok(`the saved copy has the map and its source (${JSON.stringify(saved.map((l) => [l.name, l.size, l.source?.site, l.source?.id, l.source?.thumb]))})`,
    saved.length === 1 && saved[0].name === 'Harbor Arena' && saved[0].size > 100000 && saved[0].source?.site === 'aos.party' && saved[0].source.id === 2100
    && saved[0].source.authors.join() === 'Mock Author,Second Author' && saved[0].thumb > 1000 && !!saved[0].source.thumb);
  await until(async () => (await card('Harbor Arena').locator('button', { hasText: 'Unsubscribe' }).count()) === 1, 5000);
  ok('its button now says Unsubscribe', (await card('Harbor Arena').locator('button', { hasText: 'Unsubscribe' }).count()) === 1);
  // the Subscribed view: the kept maps, from this browser
  await page.fill('#repo-q', '');
  await page.click('#repo-subs');
  await until(async () => /subscribed map/.test(await msg()), 5000);
  ok(`Subscribed lists the kept maps ("${await msg()}")`, (await cards()).join() === 'Harbor Arena' && /1 subscribed map/.test(await msg()));
  // Unsubscribe removes the copy (and the card from this view); Subscribe again for what follows
  await card('Harbor Arena').locator('button', { hasText: 'Unsubscribe' }).click();
  await until(async () => (await cards()).length === 0, 5000);
  ok('Unsubscribe removes it', (await page.evaluate(async () => (await LEVELS.list()).length)) === 0 && /Unsubscribed from "Harbor Arena"/.test(await msg()));
  await page.click('#repo-subs');
  await until(async () => !/subscribed map/i.test(await msg()), 5000);
  await page.fill('#repo-q', 'harbor');
  await page.click('#repo-search');
  await until(async () => (await cards()).length === 1, 5000);
  await card('Harbor Arena').locator('button', { hasText: 'Subscribe' }).click();
  await until(async () => /Subscribed to "Harbor Arena"/.test(await msg()), 10000);
  ok('the .vxl came from the site once (subscribing again: the relay cache)', mock.hits['/download/2100/vxl'] === 1);
  // the Saved levels grid lists it with its authors
  await page.click('#s-maprepo [data-back]');
  await page.waitForSelector('#level-grid .level-card', { timeout: 5000 });
  const lv = await page.evaluate(() => document.querySelector('#level-grid .level-card').innerText);
  ok(`Saved levels shows it, credited (${lv.replace(/\n/g, ' | ')})`, /Harbor Arena/.test(lv) && /aos\.party - by Mock Author, Second Author/.test(lv));

  // ---- Play > Skirmish: saved, then a Skirmish on it ----
  await page.click('#levels-browse');
  await page.fill('#repo-q', 'Test Map 7');
  await page.click('#repo-search');
  await until(async () => (await cards()).includes('Test Map 7'), 5000);
  await card('Test Map 7').locator('button', { hasText: 'Play' }).click();
  const choices = await card('Test Map 7').locator('button').allTextContents();
  ok(`Play asks Skirmish or Host (${choices.join(', ')})`, choices.includes('Skirmish') && choices.includes('Host'));
  await card('Test Map 7').locator('button', { hasText: 'Skirmish' }).click();
  await until(() => page.evaluate(() => !document.getElementById('s-host').hidden && document.getElementById('host-map').value === 'saved:Test Map 7'), 10000);
  ok(`the Skirmish setup has the map chosen (${await page.inputValue('#host-map')})`, (await page.inputValue('#host-map')) === 'saved:Test Map 7');
  await page.evaluate(() => { document.getElementById('host-bots').value = '0'; });
  await page.click('#host-start');
  ok('a Skirmish starts on the downloaded map', await until(async () => (await status())?.[14], 60000));
  ok('the map loads in the game', await until(() => game()?.evaluate(() => !!(Module._web_state() & 256)).catch(() => false), 60000));
  await game()?.evaluate(() => window.parent.postMessage({ type: 'aos-leave', slot: 1 }, location.origin));
  await page.waitForTimeout(1500);

  // ---- the host map list: Browse map repository... picks a map for the game ----
  await page.evaluate(() => { for (const x of document.querySelectorAll('.screen')) x.hidden = x.id !== 's-main'; screen = 's-main'; });
  await page.click('#skirmish-btn');
  await page.waitForTimeout(400);
  ok('the host map list offers the repository', await page.evaluate(() => [...document.getElementById('host-map').options].some((o) => o.value === 'maprepo')));
  await page.selectOption('#host-map', 'maprepo');
  await until(async () => !(await page.isHidden('#s-maprepo')) && (await cards()).length > 0, 8000);
  ok(`it opens the browser to choose a map (${await page.textContent('#repo-title')})`, (await page.textContent('#repo-title')) === 'Choose a map');
  await page.fill('#repo-q', 'Test Map 12');
  await page.click('#repo-search');
  await until(async () => (await cards()).includes('Test Map 12'), 5000);
  const btns = await card('Test Map 12').locator('button').allTextContents();
  ok(`choosing offers Use (${btns.join(', ')})`, btns.length === 1 && btns[0] === 'Use');
  await card('Test Map 12').locator('button', { hasText: 'Use' }).click();
  await until(() => page.evaluate(() => !document.getElementById('s-host').hidden && document.getElementById('host-map').value === 'saved:Test Map 12'), 10000);
  ok(`back in the setup with the map chosen (${await page.inputValue('#host-map')})`, (await page.inputValue('#host-map')) === 'saved:Test Map 12');
  ok('the list reached the site no more than needed', Object.entries(mock.hits).filter(([p]) => !p.startsWith('/thumbnail/')).every(([, n]) => n === 1));
  ok(`no page errors ${errors.join(' | ')}`, !errors.length);
} finally {
  await browser.close();
  relay.kill();
  mock.close();
}
console.log(fails ? `FAIL ${fails}` : 'PASS all map repository checks');
process.exit(fails ? 1 : 0);
