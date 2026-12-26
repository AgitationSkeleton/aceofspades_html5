// Collects the licence texts of everything built into the site into dist/licenses/ (linked from
// the Credits screen). Full licence files are copied from the source trees; libraries that carry
// their notice only in a source header get that header block in NOTICES.txt.
// Usage (scripts/build.sh runs it): node scripts/licenses.mjs <emsdk folder>
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const emsdk = process.argv[2] || '';
const out = join(root, 'dist', 'licenses');
mkdirSync(out, { recursive: true });
let missing = 0;
const crlf = (t) => t.replace(/\r?\n/g, '\r\n');   // (readable in Notepad too)

const FILES = [
  ['GPL-3.0.txt', 'LICENSE'],
  ['enet.txt', 'deps/enet/LICENSE'],
  ['libvxl.txt', 'build-wasm/cmake/_deps/vxl-src/LICENSE'],
  ['libdeflate.txt', 'build-wasm/cmake/_deps/deflate_proj-src/COPYING'],
  ['cglm.txt', 'build-wasm/cmake/_deps/cglm-src/LICENSE'],
  ['json-c.txt', 'build-wasm/hostcmake/_deps/jsonc-src/COPYING'],
  ['libmapvxl.txt', 'hostserver/spadesx/Extern/libmapvxl/LICENSE'],
  ['tomlc99.txt', 'hostserver/spadesx/Extern/tomlc99/tomlc99/LICENSE'],
  ['jsQR.txt', 'web/vendor/jsQR.LICENSE'],
  ['emscripten.txt', join(emsdk, 'upstream/emscripten/LICENSE')],
  ['musl.txt', join(emsdk, 'upstream/emscripten/system/lib/libc/musl/COPYRIGHT')],
];
for (const [name, from] of FILES) {
  const p = from.startsWith('/') || /^[A-Za-z]:/.test(from) ? from : join(root, from);
  if (!existsSync(p)) { console.warn('licenses: missing', from); missing++; continue; }
  writeFileSync(join(out, name), crlf(readFileSync(p, 'utf8')));
}

// the first comment block of a file (a library's notice)
function header(file) {
  const t = readFileSync(join(root, file), 'utf8');
  const m = t.match(/^\s*\/\*[\s\S]*?\*\//);
  return m ? m[0] : '';
}
// the licence section at the end of a single-file library
function tail(file, marker) {
  const t = readFileSync(join(root, file), 'utf8');
  const i = t.lastIndexOf(marker);
  return i < 0 ? '' : t.slice(i);
}
const BSD3_INIH = `Copyright (c) 2009, Ben Hoyt
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * Neither the name of Ben Hoyt nor the names of its contributors
      may be used to endorse or promote products derived from this software
      without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY BEN HOYT ''AS IS'' AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL BEN HOYT BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

const sections = [
  ['inih (Ben Hoyt), BSD-3-Clause', header('src/ini.c') + '\n\n' + BSD3_INIH],
  ['LodePNG (Lode Vandevenne), zlib', header('src/lodepng/lodepng.c')],
  ['parson (Krzysztof Gabis), MIT', header('src/parson.c')],
  ['log.c (rxi), MIT', header('src/log.c')],
  ['microui (rxi), MIT', header('src/microui.c')],
  ['stb_truetype (Sean Barrett), public domain / MIT', tail('src/stb_truetype.h', 'This software is available under 2 licenses')],
  ['http.h (Mattias Gustavsson), MIT / public domain', tail('src/http.h', 'This software is available under 2 licenses')],
  ['dr_wav (David Reid), public domain (Unlicense) / MIT-0', tail('src/dr_wav.c', 'This software is available as a choice of the following licenses') || tail('src/dr_wav.c', 'This is free and unencumbered software')],
  ['hashtable (goldsborough), MIT', 'From https://github.com/goldsborough/hashtable, released under the MIT licence (as noted by BetterSpades).'],
  ['uthash (Troy D. Hanson), BSD-1-Clause', header('hostserver/spadesx/Source/Util/Uthash.h') || 'Copyright (c) 2003-2022, Troy D. Hanson https://troydhanson.github.io/uthash/'],
  ['zlib (Jean-loup Gailly and Mark Adler), zlib', `Copyright (C) 1995-2024 Jean-loup Gailly and Mark Adler

This software is provided 'as-is', without any express or implied warranty. In no event will the
authors be held liable for any damages arising from the use of this software.

Permission is granted to anyone to use this software for any purpose, including commercial
applications, and to alter it and redistribute it freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not claim that you wrote the
   original software. If you use this software in a product, an acknowledgment in the product
   documentation would be appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be misrepresented as
   being the original software.
3. This notice may not be removed or altered from any source distribution.`],
  ['qrcode-generator (Kazuhiko Arase), MIT', header('web/vendor/qrcode.js') || 'Copyright (c) 2009 Kazuhiko Arase, MIT licence. https://github.com/kazuhikoarase/qrcode-generator'],
  ['Fixedsys Excelsior 3.01 (Darien Valentine)', 'Fixedsys Excelsior 3.01 by Darien Valentine (fixedsysexcelsior.com), released for free use.'],
];
for (const [name, text] of sections) if (!text.trim()) { console.warn('licenses: no notice found for', name); missing++; }
writeFileSync(join(out, 'NOTICES.txt'), crlf(
  'Notices for libraries built into this site whose licence lives in their source files.\n'
  + 'Full licence texts of the others are in this folder.\n\n'
  + sections.map(([name, text]) => `==== ${name} ====\n\n${text.trim()}\n`).join('\n')));
console.log(`licenses: ${FILES.length} files and ${sections.length} notices in dist/licenses${missing ? ` (${missing} missing)` : ''}`);
