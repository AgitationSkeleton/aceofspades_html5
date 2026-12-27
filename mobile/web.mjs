// The game's files for the Android app (mobile/www/, which Capacitor puts in the app): the built
// site (../dist, scripts/build.sh) without what the app does not use (the service worker: the app
// has its files already; the source download), and a config.js for the app. Inside the app the
// page is https://localhost/, so the relay and the lobby must be named in full: they come from the
// site the app belongs to (AOS_APP_SITE), whose own config.js says which lobby and servers it uses.
// That site's relay and lobby must allow the origin https://localhost (mobile/README.md).
//
// The desktop app (client/) uses the same files: AOS_APP=desktop AOS_APP_OUT=<folder>.
// AOS_APP_VERSION is the app's version (the page compares it with the latest GitHub release).
//
//   node web.mjs        (npm run web; npm run sync also copies them into android/)
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '..', 'dist');
const APP = process.env.AOS_APP === 'desktop' ? 'desktop' : 'android';
const www = process.env.AOS_APP_OUT ? join(process.cwd(), process.env.AOS_APP_OUT) : join(here, 'www');
const VERSION = /^\d+(\.\d+)*$/.test(process.env.AOS_APP_VERSION || '') ? process.env.AOS_APP_VERSION : '';
const SITE = (process.env.AOS_APP_SITE || 'https://aceofspades.viosarcade.xyz').replace(/\/+$/, '');
if (!existsSync(join(dist, 'index.html')) || !existsSync(join(dist, 'game', 'aos.wasm'))) {
  console.error('dist/ is missing: run bash scripts/build.sh first');
  process.exit(1);
}
const SKIP = new Set(['sw.js', 'precache.js', 'source.tar.gz', 'version.json']);
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
// (nor the relay's precompressed .br / .gz copies, scripts/compress.mjs: the app reads the files from
// itself, and Android's packer takes foo.gz for a second foo and refuses the build)
const precompressed = (src) => /\.(br|gz)$/.test(src) && existsSync(src.replace(/\.(br|gz)$/, ''));
cpSync(dist, www, { recursive: true, filter: (src) => !SKIP.has(basename(src)) && !precompressed(src) });

// config.js: the site's own (its lobby, its servers), then the relay by its full address
let site = '';
try {
  const r = await fetch(SITE + '/config.js', { signal: AbortSignal.timeout(15000) });
  if (r.ok) site = await r.text();
} catch (e) { /* offline: the defaults below */ }
if (!/AOS_CONFIG/.test(site)) {
  console.warn(`could not read ${SITE}/config.js: the app gets only the relay's address`);
  site = readFileSync(join(dist, 'config.js'), 'utf8');
}
const wss = SITE.replace(/^http/, 'ws') + '/relay';
writeFileSync(join(www, 'config.js'), site.trimEnd() + `

// added for the ${APP} app (mobile/web.mjs): the page is https://localhost/ here
Object.assign(window.AOS_CONFIG = window.AOS_CONFIG || {}, { relay: ${JSON.stringify(wss)}, fixedRelay: true, app: ${JSON.stringify(APP)}, appVersion: ${JSON.stringify(VERSION)}, site: ${JSON.stringify(SITE + '/')} });
`);
console.log(`${www}: dist (without ${[...SKIP].join(', ')}); config.js for ${SITE}`);
