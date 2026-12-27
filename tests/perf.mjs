// Frame cost probe: a Skirmish on the bundled map (Border Hallway, team deathmatch, bots), then the
// main thread's time per frame for a few seconds while the view turns. The frame rate of a capped
// headless browser means little; compare the main thread's milliseconds of two builds instead.
// Run it capped: powershell -NoProfile -File tests/capped.ps1 -Cores 4 node tests/perf.mjs [base] [seconds]
//   base: the site (default http://localhost:${AOS_PORT || 8791}/); PERF_BOTS (8), PERF_PROFILE='{"resolution":"0.5"}'
//   merges settings into player 1's profile. Prints one JSON line.
import { chromium } from 'playwright';

const base = process.argv[2] || `http://localhost:${process.env.AOS_PORT || '8791'}/`;
const seconds = Number(process.argv[3] || 8);
const bots = String(process.env.PERF_BOTS || '8');
// the GPU on Windows (as the other tests now), SwiftShader elsewhere or with PERF_GL=swiftshader
const soft = process.env.PERF_GL === 'swiftshader' || process.platform !== 'win32';
const browser = await chromium.launch({ headless: true, args: [...(soft ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--mute-audio'] });
const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
// (also run in the game's frame once found: the init script does not always reach that iframe)
const setup = () => {
  if (window.__perf) return;
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
  // every animation-frame callback timed (the game's main loop, play.js, touch): main-thread ms a frame
  {
    const raf = window.requestAnimationFrame.bind(window);
    const st = (window.__perf = { on: false, ms: [], frames: 0, cur: 0, last: 0 });
    st.draws = 0; st.verts = 0;
    for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!C) continue;
      for (const fn of ['drawArrays', 'drawElements']) {
        const orig = C.prototype[fn];
        C.prototype[fn] = function (...a) { if (st.on) { st.draws++; st.verts += fn === 'drawArrays' ? a[2] : a[1]; } return orig.apply(this, a); };
      }
    }
    window.requestAnimationFrame = (cb) => raf((t) => {
      if (!st.on) return cb(t);
      if (t !== st.last) { if (st.last) { st.ms.push(st.cur); st.frames++; } st.last = t; st.cur = 0; }
      const a = performance.now();
      try { return cb(t); } finally { st.cur += performance.now() - a; }
    });
  }
};
await ctx.addInitScript(setup);
if (process.env.PERF_PROFILE) {
  await ctx.addInitScript((extra) => {
    const p = JSON.parse(localStorage.getItem('aos.profile.1') || '{}');
    localStorage.setItem('aos.profile.1', JSON.stringify({ ...p, ...JSON.parse(extra) }));
  }, process.env.PERF_PROFILE);
}
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
let meshes = null;   // the game's own count: "map meshes: N chunks in X ms of build time" (chunk.c)
page.on('console', (m) => { const r = /map meshes: (\d+) chunks in (\d+) ms/.exec(m.text()); if (r) meshes = { chunks: +r[1], ms: +r[2] }; });
const t0 = Date.now();
await page.goto(base);
await page.waitForTimeout(1500);
const game = () => page.frames().find((f) => f.url().includes('play.html'));
const status = async () => { const f = game(); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; }

await page.click('#skirmish-btn');
await page.evaluate((b) => {
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); };
  set('host-mode', 'tdm'); set('host-map', 'Border_Hallway'); set('host-bots', b);
}, bots);
const tStart = Date.now();
await page.click('#host-start');
const playing = await until(async () => (await status())?.[14], 90000);
const loadMs = Date.now() - tStart;
if (!playing) { console.log(JSON.stringify({ error: 'not playing', errors })); await browser.close(); process.exit(1); }
const f = game();
await f.evaluate(setup);
// the map's meshes all built (the game logs it), then measure while the view turns
const meshWait = Date.now();
await until(async () => meshes, 60000);
const meshDoneMs = Date.now() - meshWait;
// in the game: past the Ready menu and the team screen (as tests/fps.mjs)
const state = () => f.evaluate(() => (Module._web_state ? Module._web_state() : -1)).catch(() => -1);
for (let i = 0; i < 15 && !((await state()) & 8); i++) {
  if (await f.evaluate(() => !document.getElementById('menu').hidden)) await f.click('#m-resume').catch(() => {});
  await f.click('#canvas').catch(() => {});
  await page.keyboard.press('Digit1'); await page.waitForTimeout(400);
}
const spawned = !!((await state()) & 8);
await page.waitForTimeout(1500);
const cdp = await ctx.newCDPSession(page);
await cdp.send('Performance.enable');
const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
const m0 = await metric();
if (process.env.PERF_CPUPROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
await f.evaluate(() => { window.__perf.on = true; });
const turn = setInterval(() => f.evaluate(() => Module._web_touch_look?.(0.02, 0)).catch(() => {}), 50);
await page.waitForTimeout(seconds * 1000);
clearInterval(turn);
const r = await f.evaluate(() => { window.__perf.on = false; return window.__perf; });
if (process.env.PERF_SHOT) await page.screenshot({ path: process.env.PERF_SHOT });
const m1 = await metric();
let top = undefined;
if (process.env.PERF_CPUPROFILE) {
  // self time by function, the heaviest first (PERF_CPUPROFILE=file also saves the .cpuprofile)
  const { profile } = await cdp.send('Profiler.stop');
  if (process.env.PERF_CPUPROFILE !== '1') (await import('node:fs')).writeFileSync(process.env.PERF_CPUPROFILE, JSON.stringify(profile));
  const self = new Map(), dts = profile.timeDeltas, byId = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) || 0) + (dts[i] || 0)); });
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `${(100 * v / total).toFixed(1)}% ${k}`);
}
const ms = r.ms.slice().sort((a, b) => a - b);
const pct = (p) => ms[Math.min(ms.length - 1, Math.floor(ms.length * p))] || 0;
const sum = ms.reduce((a, b) => a + b, 0);
const out = {
  base, bots: Number(bots), seconds, frames: r.frames, fps: +(r.frames / seconds).toFixed(1),
  drawsPerFrame: +(r.draws / Math.max(1, r.frames)).toFixed(1),
  vertsPerFrame: Math.round(r.verts / Math.max(1, r.frames)),
  rafMsMean: +(sum / Math.max(1, ms.length)).toFixed(2), rafMsP50: +pct(0.5).toFixed(2), rafMsP95: +pct(0.95).toFixed(2), rafMsMax: +pct(1).toFixed(2),
  taskMsPerFrame: +(((m1.TaskDuration - m0.TaskDuration) * 1000) / Math.max(1, r.frames)).toFixed(2),
  scriptMsPerFrame: +(((m1.ScriptDuration - m0.ScriptDuration) * 1000) / Math.max(1, r.frames)).toFixed(2),
  heapMB: +(m1.JSHeapUsedSize / 1048576).toFixed(1), meshes, meshDoneMs, spawned, loadMs, totalMs: Date.now() - t0, errors,
};
if (top) out.top = top;
console.log(top ? JSON.stringify(out, null, 1) : JSON.stringify(out));
await browser.close();
