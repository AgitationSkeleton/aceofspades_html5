// Precompressed copies of the site's bigger files: <file>.br (Brotli) and <file>.gz (gzip) beside
// each, which server/relay.mjs sends to browsers that take them. aos.data (the game's sounds, fonts
// and models) goes out as about 5 MB instead of 7.9; the .wasm and .js files shrink by 60-80%.
// Cloudflare compresses only some types itself, and never application/octet-stream.
// Usage: node scripts/compress.mjs <dir>   (scripts/build.sh runs it on dist/)
import { readdirSync, readFileSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, extname } from 'node:path';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/compress.mjs <dir>'); process.exit(2); }
const KINDS = new Set(['.data', '.wasm', '.js', '.mjs', '.html', '.css', '.json', '.vxl', '.ttf', '.kv6', '.toml', '.txt', '.svg', '.webmanifest']);
const MIN = 4096;   // smaller files gain nothing worth a second request path
let before = 0, after = 0, n = 0;
(function walk(d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const f = join(d, e.name);
    if (e.isDirectory()) { walk(f); continue; }
    const ext = extname(e.name).toLowerCase();
    if (ext === '.br' || ext === '.gz') continue;
    if (!KINDS.has(ext) || statSync(f).size < MIN) continue;
    const raw = readFileSync(f);
    const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
    const gz = gzipSync(raw, { level: 9 });
    // (kept only where it saves at least a tenth)
    for (const [suffix, data] of [['.br', br], ['.gz', gz]]) {
      if (data.length < raw.length * 0.9) writeFileSync(f + suffix, data);
      else try { unlinkSync(f + suffix); } catch (err) { /* none */ }
    }
    before += raw.length; after += Math.min(raw.length, br.length); n++;
  }
})(dir);
console.log(`compressed ${n} files: ${(before / 1048576).toFixed(1)} MB -> ${(after / 1048576).toFixed(1)} MB (Brotli)`);
