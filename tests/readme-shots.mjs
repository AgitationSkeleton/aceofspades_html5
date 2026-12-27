// Screenshots for the README (docs/shots/): the main menu and bots playing on a few map types and
// themes, watched by the screensaver's camera. Not a test: a tool, run by hand.
// Usage: node tests/readme-shots.mjs [outdir]   (relay on AOS_PORT, default 8791)
import { chromium } from 'playwright';
const AOS_PORT = process.env.AOS_PORT || '8791';
const outdir = process.argv[2] || 'docs/shots';
const SHOTS = [
  { file: 'city.png', type: 'city', theme: 'normal', mode: 'tdm' },
  { file: 'snow.png', type: 'island', theme: 'snow', mode: 'ctf' },
  { file: 'hell.png', type: 'canyon', theme: 'hell', mode: 'dm' },
  { file: 'western.png', type: 'western', theme: 'normal', mode: 'tdm' },
  { file: 'tropical.png', type: 'archipelago', theme: 'tropical', mode: 'ctf' },
];
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
await ctx.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; });
const page = await ctx.newPage();
await page.goto(`http://localhost:${AOS_PORT}/`);
await page.waitForTimeout(3000);
await page.screenshot({ path: `${outdir}/menu.png` });
const game = () => page.frames().find((f) => f.url().includes('play.html'));
const status = async () => { const f = game(); return f ? f.evaluate(() => (window.aosStatus ? window.aosStatus() : null)).catch(() => null) : null; };
for (const s of SHOTS) {
  await page.evaluate(async (s) => {
    if (lanSession?.kind === 'host') { stopPlay(); }
    const host = new LAN.Host({
      kind: 'screensaver', private: true, name: 'Screensaver', mode: s.mode, capLimit: 5, fragLimit: 30, timeLimit: 0,
      team1: { name: 'Blue', color: [0, 0, 255] }, team2: { name: 'Green', color: [0, 255, 0] },
      bots: 12, skill: 60, off: 0, friendlyFire: false,
      map: { name: 'Random', random: 12345, size: 'medium', type: s.type, theme: s.theme }, motd: [],
    });
    lanSession = { kind: 'host', host };
    await host.start();
    playFlags = { screensaver: '1', mute: '1' };
    startPlay('lan:32887', [{ slot: 1, device: 'any' }], 'host');
    playFlags = null;
  }, s);
  const t = Date.now();
  while (Date.now() - t < 90000) { const st = await status(); if (st && st[12] && st[8] === 255) break; await page.waitForTimeout(500); }
  await page.waitForTimeout(15000);
  await page.screenshot({ path: `${outdir}/${s.file}` });
  console.log('shot', s.file);
}
await browser.close();
