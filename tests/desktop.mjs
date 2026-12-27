// The desktop app (client/, Electron) from the repository, in a window never shown: its page is
// https://localhost/ from build/app-site, it says it is the app, a skirmish runs, and requests to
// other sites (the lobby, GitHub) still go out to the network.
// Needs: bash scripts/build.sh; AOS_APP=desktop AOS_APP_OUT=build/app-site node mobile/web.mjs;
// npm install in client/.
// Usage: node tests/desktop.mjs [outdir]
//        AOS_DESKTOP_EXE="client/dist/win-unpacked/Ace of Spades.exe" node tests/desktop.mjs [outdir]
//        (a packaged app instead: npm run dist:dir in client/)
import { _electron as electron } from 'playwright';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = process.argv[2] || '.';
const ok = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) process.exitCode = 1; };
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aos-desktop-'));
const packaged = process.env.AOS_DESKTOP_EXE ? path.resolve(process.env.AOS_DESKTOP_EXE) : null;
const exe = packaged || path.join(ROOT, 'client', 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const app = await electron.launch({
  executablePath: exe,
  args: [...(packaged ? [] : [path.join(ROOT, 'client')]), '--test-window', `--user-data=${userData}`, ...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])],
});
try {
  await app.context().addInitScript(() => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.reload();
  await page.waitForLoadState('load');
  await page.waitForTimeout(1500);
  ok(`the page is https://localhost/ (${page.url()})`, page.url() === 'https://localhost/');
  const info = await page.evaluate(() => ({ app: window.AOS_CONFIG?.app, version: window.aosApp?.version, getApp: document.getElementById('get-app').hidden, sw: !!navigator.serviceWorker?.controller }));
  ok(`it says it is the desktop app (version ${info.version})`, info.app === 'desktop' && /^\d+\.\d+/.test(info.version || ''));
  ok('no "Get the app" button in the app', info.getApp === true);
  ok('no service worker in the app', !info.sw);
  const net = await page.evaluate(async () => {
    const a = await fetch('https://api.github.com/', { cache: 'no-store' }).then((r) => r.status, (e) => String(e));
    const b = await fetch((window.AOS_CONFIG.lobby || '') + '/scores', { cache: 'no-store' }).then((r) => r.status, (e) => String(e));
    return { a, b };
  });
  ok(`other sites still reachable (GitHub ${net.a}, lobby ${net.b})`, net.a === 200 && net.b === 200);
  await page.click('#skirmish-btn');
  await page.evaluate(() => { document.getElementById('host-mode').value = 'tdm'; document.getElementById('host-bots').value = '2'; });
  await page.click('#host-start');
  const game = () => page.frames().find((f) => f.url().includes('play.html'));
  let playing = false;
  for (let t = Date.now(); Date.now() - t < 60000 && !playing; await page.waitForTimeout(500)) {
    playing = !!(await game()?.evaluate(() => window.aosStatus?.()?.[14]).catch(() => null));
  }
  ok('a skirmish runs in the app', playing);
  await page.screenshot({ path: path.join(outdir, 'desktop.png') });
  ok(`no page errors ${errors.join(' | ')}`, !errors.length);
} finally {
  // (close can wait on a game still running in the window: end the process after a while)
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);
  // (and its helper processes: on Windows they outlive the main one)
  const pid = app.process().pid;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else try { app.process().kill(); } catch (e) { /* gone */ }
  // (the app's processes let go of their files a moment after it ends)
  for (let i = 0; i < 20; i++) {
    try { fs.rmSync(userData, { recursive: true, force: true }); break; } catch (e) { await new Promise((r) => setTimeout(r, 500)); }
  }
}
