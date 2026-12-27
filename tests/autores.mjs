// Resolution on Auto following the frame rate (play.js autoRes), with the frame cost faked:
//   pixels: each frame spins for a time that grows with the canvas's pixels, so a lower resolution
//           helps: the game should step down and stay down
//   cpu:    each frame spins a fixed time, so a lower resolution does not help: one step down,
//           then back up to full size, and no more steps
// Usage: node tests/autores.mjs [base]   (a Skirmish; relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';

const base = process.argv[2] || `http://localhost:${process.env.AOS_PORT || '8791'}/`;
const ok = (name, cond) => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
const soft = process.env.PERF_GL === 'swiftshader' || process.platform !== 'win32';
const browser = await chromium.launch({ headless: true, args: [...(soft ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--mute-audio'] });

async function run(kind) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 600 } });
  // (also run in the game's frame once found: the init script does not always reach that iframe)
  const setup = (k) => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (!/play\.html$/.test(location.pathname)) { localStorage.removeItem('aos.autoRes'); return; }
    if (window.__widths) return;
    window.AOS_AUTORES_TEST = 1;
    window.__widths = [];   // every change of the canvas's width, from the start
    setInterval(() => { const c = document.getElementById('canvas'); const w = c && c.width; if (w && w !== window.__widths[window.__widths.length - 1]) window.__widths.push(w); }, 200);
    const raf = window.requestAnimationFrame.bind(window);
    let last = 0;
    window.requestAnimationFrame = (cb) => raf((t) => {
      if (t !== last) {   // once a frame: ~30 ms at 1000x600, or 30 ms whatever the size
        last = t;
        const c = document.getElementById('canvas');
        const ms = k === 'cpu' ? 30 : (c ? c.width * c.height / 20000 : 0);
        const end = performance.now() + ms;
        while (performance.now() < end) { /* spin */ }
      }
      return cb(t);
    });
  };
  await ctx.addInitScript(setup, kind);
  const page = await ctx.newPage();
  await page.goto(base);
  await page.waitForTimeout(1500);
  await page.click('#skirmish-btn');
  await page.evaluate(() => { const e = document.getElementById('host-map'); e.value = 'Border_Hallway'; e.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.click('#host-start');
  const game = () => page.frames().find((x) => x.url().includes('play.html'));
  let f;
  for (let t = Date.now(); Date.now() - t < 90000; await page.waitForTimeout(500)) {
    f = game();
    if (f && await f.evaluate(() => !!(window.aosStatus && window.aosStatus()?.[14])).catch(() => false)) break;
  }
  await f.evaluate(setup, kind);
  const state = () => f.evaluate(() => (Module._web_state ? Module._web_state() : -1)).catch(() => -1);
  for (let i = 0; i < 15 && !((await state()) & 8); i++) {
    if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume').catch(() => {});
    await f.click('#canvas').catch(() => {});
    await page.keyboard.press('Digit1'); await page.waitForTimeout(400);
  }
  await page.waitForTimeout(25000);
  const all = (await game()?.evaluate(() => window.__widths).catch(() => null)) || [0];
  if (all.length < 2) console.log('frames:', page.frames().map((x) => x.url()).join(' | '), await game()?.evaluate(() => [typeof window.__widths, !!window.AOS_AUTORES_TEST, document.getElementById('canvas')?.width]).catch((e) => e.message));
  const widths = all.slice(all.indexOf(Math.max(...all)));   // (from the game's first size: the canvas starts at 300)
  await ctx.close();
  return widths;
}

const px = await run('pixels');
console.log('pixels:', px.join(' '));
ok('pixel-bound: steps down and stays lower', px[px.length - 1] < px[0] && Math.min(...px) >= px[0] * 0.5);
const cpu = await run('cpu');
console.log('cpu:', cpu.join(' '));
ok('processor-bound: one step down, then back to full size', cpu.length === 3 && cpu[1] < cpu[0] && cpu[2] === cpu[0]);
await browser.close();
