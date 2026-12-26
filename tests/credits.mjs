// The Credits screen: the button after Settings, the names it must carry, working licence links,
// keyboard scrolling, Esc back. Usage: node tests/credits.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const outdir = process.argv[2] || '.';
const base = `http://localhost:${AOS_PORT}/`;
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1100, height: 720 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base);
await page.waitForTimeout(800);
ok('Credits sits right after Settings', await page.evaluate(() => document.querySelector('#s-main [data-go="s-credits"]')?.previousElementSibling?.dataset.go === 's-settings'));
await page.click('#s-main [data-go="s-credits"]');
await page.waitForTimeout(300);
ok('the Credits screen shows, alone', await page.evaluate(() => !document.getElementById('s-credits').hidden && [...document.querySelectorAll('.screen')].filter((s) => !s.hidden).length === 1));
ok('Back has the focus', await page.evaluate(() => document.activeElement?.hasAttribute('data-back')));
const text = await page.textContent('#s-credits');
for (const w of ['Ben Aksoy', 'The Naive Machine', 'BetterSpades', 'ByteBit', 'WebSpades', 'rs-v', 'SpadesX', 'Haxk20', 'Mathias Kaerlev', 'ENet', 'Emscripten', 'GPL-3.0', 'GNU GPL 3.0']) ok(`names ${w}`, text.includes(w));
const links = await page.$$eval('#s-credits a', (as) => as.map((a) => ({ href: a.getAttribute('href'), target: a.target, rel: a.rel, download: a.hasAttribute('download') })));
ok('every link opens a new tab safely (downloads aside)', links.length > 3 && links.every((l) => l.download || (l.target === '_blank' && /noopener/.test(l.rel))));
ok('the source code is offered', links.some((l) => l.href === 'source.tar.gz'));
for (const l of links.filter((l) => !/^https?:/.test(l.href))) ok(`${l.href} is there`, (await page.request.get(base + l.href)).status() === 200);
const before = await page.evaluate(() => document.getElementById('credits-body').scrollTop);
const n = await page.$$eval('#s-credits .credit', (c) => c.length);
for (let i = 0; i < n; i++) await page.keyboard.press('ArrowDown');   // (Back, then each entry: ends on the last)
await page.waitForTimeout(300);
ok('ArrowDown moves through the entries', await page.evaluate(() => document.activeElement?.classList.contains('credit')));
ok('and scrolls the list', (await page.evaluate(() => document.getElementById('credits-body').scrollTop)) > before);
await page.screenshot({ path: `${outdir}/m-credits.png` });
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
ok('Esc goes back to the main menu', await page.evaluate(() => !document.getElementById('s-main').hidden));
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
process.exit(fails ? 1 : 0);
