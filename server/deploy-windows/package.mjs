// Copies what the relay needs on the game server into one folder: app/relay.mjs, the built
// site (dist/ -> <folder>/dist) and these scripts (.bat/.txt written with CRLF).
// Usage: node server/deploy-windows/package.mjs <folder>
// Build first (bash scripts/build.sh). Updates <folder>/dist in place; leaves bin/ and anything
// else in <folder> alone.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = process.argv[2];
if (!out) { console.error('usage: node server/deploy-windows/package.mjs <folder>'); process.exit(2); }
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html')) || !existsSync(join(dist, 'game', 'aos.wasm'))) {
  console.error('dist/ is missing or incomplete: run bash scripts/build.sh first'); process.exit(1);
}

mkdirSync(out, { recursive: true });
// The relay lives in <folder>/app (a virus scanner on the game server once locked the name
// <folder>/relay.mjs for good). lobby-*.mjs and maprepo.mjs sit beside it: relay.mjs loads them (its own rooms, the map browser).
mkdirSync(join(out, 'app'), { recursive: true });
for (const f of ['relay.mjs', 'lobby-node.mjs', 'lobby-core.mjs', 'maprepo.mjs']) copyFileSync(join(root, 'server', f), join(out, 'app', f));
console.log('copied app/relay.mjs, app/lobby-node.mjs, app/lobby-core.mjs, app/maprepo.mjs');
for (const n of ['SETUP.bat', 'UPDATE.bat', 'relay-settings.bat', 'relay-settings.local.bat', 'run-relay.bat', 'start-relay.bat', 'stop-relay.bat', 'route-dns.bat', 'README.txt']) {
  if (!existsSync(join(here, n))) continue;   // (relay-settings.local.bat: a deployment's own)
  const text = readFileSync(join(here, n), 'utf8').replace(/\r?\n/g, '\r\n');
  try { writeFileSync(join(out, n), text); console.log('copied', n); }
  catch (e) { console.warn(`could not write ${n} (${e.code}): copy it by hand`); }
}
// Copy over the old files, then drop the ones the new build no longer has. (Deleting dist/ first
// fails on a network share while the running relay has a file open, and leaves the site half gone.)
const target = join(out, 'dist');
cpSync(dist, target, { recursive: true, force: true });
const keep = new Set();
(function walk(dir, rel) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    keep.add(join(rel, e.name));
    if (e.isDirectory()) walk(join(dir, e.name), join(rel, e.name));
  }
})(dist, '');
(function prune(dir, rel) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const r = join(rel, e.name);
    if (!keep.has(r)) {
      try { rmSync(join(dir, e.name), { recursive: true, force: true }); console.log('removed', r); }
      catch (err) { console.warn('could not remove', r, '-', err.code); }
    } else if (e.isDirectory()) prune(join(dir, e.name), r);
  }
})(target, '');
console.log('copied dist/');
