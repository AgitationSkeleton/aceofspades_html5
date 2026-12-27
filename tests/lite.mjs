// A lighter headless browser for the game tests, so a test does not take over the PC.
// No game code changes: everything goes through the page.
//   - frames: requestAnimationFrame held to LITE_FPS (default 10) in every frame of the page, so
//     the game's main loop (Emscripten's EM_TIMING_RAF calls window.requestAnimationFrame each
//     frame), the menu's flyby and play.js's input mixer run at that rate. The game's physics
//     takes fixed 1/60 s steps however long a frame is, so it stays right; only drawing is rarer.
//     Playwright's own waits run in their own world and are not slowed.
//   - pixels: the player's saved Performance settings (aos.profile.<slot>): resolution 0.25 of the
//     page (1024x600 -> 256x150) and view distance 32, so SwiftShader fills and meshes far less.
//     A test that sets its own profile keeps its own keys (these only fill the gaps).
//   - pointer lock stubbed (as every test does).
// LITE=0 turns off the frame cap and low resolution (screenshots, colour and frame-rate checks
// need the real thing); LITE_FPS=0 keeps the resolution change but not the frame cap.
// Run under tests/capped.ps1: the cap matters more than any of this, because Chromium's GPU
// process (SwiftShader) does not inherit the affinity or the idle priority by itself.
// Usage:
//   import { liteArgs, liteContext } from './lite.mjs';
//   const browser = await chromium.launch({ headless: true, args: liteArgs() });
//   const ctx = await liteContext(browser, { viewport: { width: 1024, height: 600 } });
export const LITE = process.env.LITE !== '0';
const FPS = Number(process.env.LITE_FPS || 10);

// WebGL on the real graphics card (LITE_GL=gpu, the default on Windows: ANGLE on D3D11, measured
// about 1/6 of SwiftShader's CPU at 5x the frame rate) or in software (LITE_GL=swiftshader: the same
// on every machine, for pixel checks or a PC without a usable GPU). Check with glRenderer(page).
export const GL = process.env.LITE_GL || (process.platform === 'win32' ? 'gpu' : 'swiftshader');
export function liteArgs(extra = []) {
  const gl = GL === 'gpu' ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])];
  return [...gl, '--mute-audio', '--autoplay-policy=no-user-gesture-required', ...extra];
}
export const glRenderer = (page) => page.evaluate(() => {
  const g = document.createElement('canvas').getContext('webgl');
  if (!g) return 'no webgl';
  const e = g.getExtension('WEBGL_debug_renderer_info');
  return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER);
});

export async function liteContext(browser, options = {}, { fps = FPS, resolution = '0.25', viewDistance = 32, slots = [1, 2, 3, 4] } = {}) {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(([lite, fps, resolution, viewDistance, slots]) => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    if (window.HTMLCanvasElement) HTMLCanvasElement.prototype.requestPointerLock = Element.prototype.requestPointerLock;
    if (!lite) return;
    try {
      for (const s of slots) {
        const k = `aos.profile.${s}`;
        const p = JSON.parse(localStorage.getItem(k) || '{}');
        localStorage.setItem(k, JSON.stringify({ resolution, viewDistance, ...p }));
      }
    } catch (e) { /* no storage (opaque origin): defaults */ }
    if (fps > 0) {
      // every callback asked for before a frame runs in that frame (as with the real one), and
      // frames start at most fps times a second
      const raf = window.requestAnimationFrame.bind(window);
      let queue = [], timer = 0, last = 0;
      window.requestAnimationFrame = (cb) => {
        queue.push(cb);
        if (!timer) {
          const wait = Math.max(0, last + 1000 / fps - performance.now() - 8);
          timer = setTimeout(() => raf((t) => {
            timer = 0; last = performance.now();
            const q = queue; queue = [];
            for (const f of q) { try { f(t); } catch (e) { setTimeout(() => { throw e; }); } }
          }), wait);
        }
        return 1;   // (nothing here cancels a frame)
      };
    }
  }, [LITE, fps, resolution, viewDistance, slots]);
  return ctx;
}
