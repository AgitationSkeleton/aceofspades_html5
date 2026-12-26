// node --test test/   (plain Node: policy.js and updates.js do not need Electron)
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { externalOk, permissionOk, gameFile } = require('../policy');
const { updateMode } = require('../updates');

const REPO = 'AgitationSkeleton/aceofspades_html5';

test('links out: only the repository and the site, https only', () => {
  assert.ok(externalOk(`https://github.com/${REPO}/releases/latest`, REPO));
  assert.ok(externalOk('https://aceofspades.viosarcade.xyz/', REPO));
  assert.ok(!externalOk('https://github.com/someone/else', REPO));
  assert.ok(!externalOk(`https://github.com/${REPO}evil/x`, REPO));
  assert.ok(!externalOk('http://aceofspades.viosarcade.xyz/', REPO));
  assert.ok(!externalOk('file:///c:/windows/system32/calc.exe', REPO));
  assert.ok(!externalOk('https://user@github.com/' + REPO, REPO));
  assert.ok(!externalOk('not a url', REPO));
});

test('permissions: only what the game uses', () => {
  assert.ok(permissionOk('fullscreen'));
  assert.ok(permissionOk('pointerLock'));
  assert.ok(!permissionOk('media'));
  assert.ok(!permissionOk('geolocation'));
});

test('game files stay inside the game folder', () => {
  const dir = path.resolve('/game');
  assert.strictEqual(gameFile(path, dir, '/'), path.join(dir, 'index.html'));
  assert.strictEqual(gameFile(path, dir, '/game/aos.wasm'), path.join(dir, 'game', 'aos.wasm'));
  assert.strictEqual(gameFile(path, dir, '/../secret'), null);
  assert.strictEqual(gameFile(path, dir, '/%2e%2e/secret'), null);
  assert.strictEqual(gameFile(path, dir, '/%E0%A4%A'), null);
});

test('update modes', () => {
  const exists = (p) => p.endsWith('Uninstall Ace of Spades.exe');
  assert.strictEqual(updateMode({ platform: 'win32', env: {}, exePath: 'C:\\x\\Ace of Spades.exe', exists, macSigned: () => false }), 'auto');
  assert.strictEqual(updateMode({ platform: 'win32', env: {}, exePath: 'C:\\x\\Ace of Spades.exe', exists: () => false, macSigned: () => false }), 'notify');
  assert.strictEqual(updateMode({ platform: 'linux', env: { APPIMAGE: '/a' }, exePath: '/a', exists, macSigned: () => false }), 'auto');
  assert.strictEqual(updateMode({ platform: 'darwin', env: {}, exePath: '/a', exists, macSigned: () => false }), 'notify');
});
