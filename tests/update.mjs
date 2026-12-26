// Update checks: with the offline copy in charge, a newly deployed build waits; the menu offers
// "Update available", files of the old build keep being served until then (no mixing), and the
// button brings the new build in. The test changes dist/ in place (precache.js, one map file)
// and puts it back afterwards. Usage: node tests/update.mjs   (relay serving dist/ on AOS_PORT, default 8791)
import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const AOS_PORT = process.env.AOS_PORT || '8791';
const base = `http://localhost:${AOS_PORT}/`;
const dist = (f) => fileURLToPath(new URL(`../dist/${f}`, import.meta.url));
let fails = 0;
const ok = (name, cond) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }
const precache = readFileSync(dist('precache.js'), 'utf8'), meta = readFileSync(dist('mapgen/meta.js'), 'utf8');
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext()).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  await page.goto(base);
  ok('the offline copy takes charge', await until(() => page.evaluate(() => !!navigator.serviceWorker.controller), 90000));
  const build = await page.evaluate(() => caches.keys().then((k) => k.find((x) => x.startsWith('aos-'))));
  ok(`no update offered at first (${build})`, await page.evaluate(() => document.getElementById('update-btn').hidden));
  // a "deploy": a new build id, and a changed file
  writeFileSync(dist('precache.js'), precache.replace(/AOS_BUILD = '([^']*)'/, "AOS_BUILD = '$1x'"));
  writeFileSync(dist('mapgen/meta.js'), meta + '\n// new build\n');
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
  ok('the menu offers the update', await until(() => page.evaluate(() => !document.getElementById('update-btn').hidden), 90000));
  ok('the old build still serves its own files', !(await page.evaluate(() => fetch('mapgen/meta.js').then((r) => r.text()))).includes('// new build'));
  await page.click('#update-btn');
  ok('the page reloads into the new build', await until(() => page.evaluate(() => caches.keys().then((k) => k.includes(k.find((x) => x.startsWith('aos-') && x.endsWith('x'))) && k.filter((x) => x.startsWith('aos-')).length === 1)), 60000));
  ok('the new build serves the new file', await until(() => page.evaluate(() => fetch('mapgen/meta.js').then((r) => r.text()).then((t) => t.includes('// new build'))), 20000));
  ok('no update offered after it', await page.evaluate(() => document.getElementById('update-btn').hidden));
} finally {
  writeFileSync(dist('precache.js'), precache);
  writeFileSync(dist('mapgen/meta.js'), meta);
}
ok(`no page errors ${errors.join(' | ')}`, errors.length === 0);
await browser.close();
process.exit(fails ? 1 : 0);
