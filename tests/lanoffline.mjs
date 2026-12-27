// LAN with no relay and no internet: this test starts its own site server, two browsers load
// the site once (the service worker keeps it), then the server is shut down. From then on
// nothing serves the site or a relay: the pages reload from the app cache, one hosts and the
// other pairs with it by code (pasted here; a camera reads the QR on real devices).
// Usage: node tests/lanoffline.mjs [out-prefix]
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2] || 'lanoffline';
const PORT = 8795;
const base = `http://localhost:${PORT}/`;
const relayJs = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'relay.mjs');
const site = spawn(process.execPath, [relayJs, '--port', String(PORT), '--no-master', '--no-pin'], { windowsHide: true, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const ok = (name, cond) => console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
// Real local addresses in the codes, as when the host reads codes with its camera (Chrome and
// Safari only hide them behind .local names when no camera is in use; separate headless
// contexts cannot resolve those names)
const browser = await chromium.launch({ headless: true, args: [...(process.env.LITE_GL === 'swiftshader' || process.platform !== 'win32' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--ignore-gpu-blocklist']), '--autoplay-policy=no-user-gesture-required',
  '--disable-features=WebRtcHideLocalIpsWithMdns'] });
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 400)); } return false; }

async function offlinePage(name) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 520 } });
  await ctx.addInitScript((n) => {
    Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
    localStorage.setItem('aos.profile.1', JSON.stringify({ ...(JSON.parse(localStorage.getItem('aos.profile.1') || '{}')), name: n }));
  }, name);
  const page = await ctx.newPage();
  page.logs = [];
  page.on('pageerror', (e) => page.logs.push(`[pageerror] ${e.message}`));
  page.on('console', (m) => page.logs.push(`[${m.type()}] ${m.text()}`));
  await page.goto(base);
  // the service worker keeps every file of this build
  const kept = await until(() => page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const keys = await caches.keys();
    const c = keys.find((k) => k.startsWith('aos-') && k !== 'aos-dev');
    return c ? (await (await caches.open(c)).keys()).length >= 30 : false;
  }), 60000);
  ok(`${name}: the app is kept for offline use`, kept);
  return page;
}
const gameFrame = (page) => page.frames().find((f) => f.url().includes('play.html'));
const state = (page) => gameFrame(page)?.evaluate(() => (typeof Module !== 'undefined' && Module._web_state ? Module._web_state() : 0)).catch(() => 0) ?? 0;

const host = await offlinePage('Hoster');
const joiner = await offlinePage('Joiner');
// the site and its relay go away for good
site.kill();
await new Promise((r) => setTimeout(r, 800));
for (const [name, page] of [['host', host], ['joiner', joiner]]) {
  await page.reload();
  ok(`${name}: the menu opens with no server`, await until(() => page.isVisible('#s-main'), 15000));
}

// host: start a game (offline: no room code)
await host.click('[data-go="s-multi"]');
await host.click('#s-multi [data-go="s-lan"]');
await host.click('#lan-host');
await host.click('#host-start');
ok('host: server up with no relay', await until(async () => /Offline/.test(await host.textContent('#host-status')), 30000));
await host.click('#host-pair');

// joiner: its pairing code
await joiner.click('[data-go="s-multi"]');
await joiner.click('#s-multi [data-go="s-lan"]');
await joiner.click('#lan-pair');
ok('joiner: shows a pairing code', await until(() => joiner.evaluate(() => !!pairing?.code), 10000));
const offer = await joiner.evaluate(() => pairing.code);
console.log(`pairing code: ${offer.length} characters`);
await joiner.screenshot({ path: `${out}-joiner-code.png` });

// host reads it and replies
await host.fill('#pair-paste', offer);
ok('host: shows its reply', await until(() => host.evaluate(() => !!pairing?.code && !document.getElementById('pair-show').hidden), 10000));
const reply = await host.evaluate(() => pairing.code);
await host.screenshot({ path: `${out}-host-reply.png` });

// joiner reads the reply: connected straight over the network, into the game
await joiner.fill('#pair-paste', reply);
if (process.env.DEBUG) {
  await joiner.waitForTimeout(6000);
  console.log('joiner:', await joiner.evaluate(() => ({ status: document.getElementById('pair-status').textContent,
    ice: pairing?.join?.pc?.iceConnectionState ?? lanSession?.join?.pc?.iceConnectionState, conn: pairing?.join?.pc?.connectionState ?? lanSession?.join?.pc?.connectionState })));
  console.log('offer:', await joiner.evaluate((c) => LAN.unpackDesc(c).sdp.match(/a=(candidate|setup).*/g), offer));
  console.log('reply:', await joiner.evaluate((c) => LAN.unpackDesc(c).sdp.match(/a=(candidate|setup).*/g), reply));
  console.log('host peers:', await host.evaluate(() => [...lanSession.host.peers.values()].map((p) => p.pc.iceConnectionState + '/' + p.pc.connectionState)));
}
ok('joiner: connected and in the game (from the offline app cache)', await until(async () => (await state(joiner)) & 1, 45000));

// host plays too
await host.click('#s-pair [data-back]');
await host.click('#host-play');
ok('host: own player connected', await until(async () => (await state(host)) & 1, 45000));
ok(`host: the server counts both players`, await until(() => host.evaluate(() => lanSession?.host?.players === 2), 15000));
await joiner.screenshot({ path: `${out}-joiner-game.png` });

const errs = [...host.logs, ...joiner.logs].filter((l) => /pageerror/.test(l));
ok(`no page errors ${errs.join(' | ')}`, !errs.length);
if (errs.length) console.log([...host.logs.slice(-20), '---', ...joiner.logs.slice(-20)].join('\n'));
await browser.close();
site.kill();
