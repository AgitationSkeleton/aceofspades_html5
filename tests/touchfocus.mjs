// On a touch screen, no menu focuses a text box by itself (it would pop up the keyboard unasked);
// on a desktop the first item still gets the focus. Usage: node tests/touchfocus.mjs   (relay on AOS_PORT, default 8791)
import { chromium, devices } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const base = `http://localhost:${AOS_PORT}/`;
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
const browser = await chromium.launch({ headless: true });
const typingFocused = (page) => page.evaluate(() => { const e = document.activeElement; return e && (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit|color|file)$/.test(e.type))) ? e.id || e.tagName : ''; });
const errors = [];

const phone = await browser.newContext({ ...devices['Pixel 7 landscape'] });
const page = await phone.newPage();
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base);
await page.waitForTimeout(800);
ok('phone: the touch screen is seen as one', await page.evaluate(() => matchMedia('(pointer: coarse)').matches));
const go = (id) => page.evaluate((id) => go(id), id);
for (const id of ['s-main', 's-joincode', 's-find', 's-direct', 's-servers', 's-lan', 's-multi']) {
  const has = await page.evaluate((id) => !!document.getElementById(id), id);
  if (!has) continue;
  await go(id);
  await page.waitForTimeout(150);
  const f = await typingFocused(page);
  ok(`phone: ${id} opens with no text box focused${f ? ` (${f})` : ''}`, !f);
}
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);

const desk = await (await browser.newContext()).newPage();
await desk.goto(base);
await desk.waitForTimeout(800);
await desk.evaluate(() => go('s-main'));
await desk.waitForTimeout(150);
ok('desktop: the main menu still focuses its first item (the name)', (await typingFocused(desk)) === 'name');
await browser.close();
process.exit(fails ? 1 : 0);
