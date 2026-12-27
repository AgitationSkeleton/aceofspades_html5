// Small fixes to Emscripten's legacy GL emulation in the built aos.js (scripts/build.sh runs this on
// dist/game/aos.js). Each is an exact text replacement of Emscripten 7.0.3's output; one that no
// longer matches (another Emscripten) is reported and left out, never guessed at.
// Usage: node scripts/patch-glemu.mjs <aos.js>
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/patch-glemu.mjs <aos.js>'); process.exit(2); }
const PATCHES = [
  {
    // The normal matrix (the inverse transpose of the modelview) was worked out, in two new arrays,
    // whenever the modelview changed before a draw: `lightEnabled` is the array of lights, always
    // true. Only a shader with lighting has u_normalMatrix (the location is null otherwise and the
    // upload did nothing), and the game draws everything unlit.
    name: 'normal matrix only for lit shaders',
    from: 'if(GLEmulation.lightEnabled){var tmpMVinv=',
    to: 'if(this.normalMatrixLocation){var tmpMVinv=',
  },
  {
    // Every draw call ended with useProgram(null) and the next began with useProgram(its shader):
    // two calls into WebGL a draw for nothing (the game uses no programs of its own). The next
    // draw's prepare() still switches when its shader differs (fixedFunctionProgram is kept).
    name: 'shader kept bound between draws',
    from: 'if(!GL.currProgram){GLctx.useProgram(null);GLImmediate.fixedFunctionProgram=0}if(!GLctx.currentArrayBufferBinding){GLctx.bindBuffer(GLctx.ARRAY_BUFFER,null);GLImmediate.lastArrayBuffer=null}GLImmediate.matricesModified=true}',
    to: 'if(!GLctx.currentArrayBufferBinding){GLctx.bindBuffer(GLctx.ARRAY_BUFFER,null);GLImmediate.lastArrayBuffer=null}GLImmediate.matricesModified=true}',
  },
];
let src = readFileSync(file, 'utf8');
let applied = 0;
for (const p of PATCHES) {
  const n = src.split(p.from).length - 1;
  if (n === 1) { src = src.replace(p.from, p.to); applied++; continue; }
  if (n === 0 && src.includes(p.to)) { applied++; continue; }   // (patched already)
  console.warn(`patch-glemu: "${p.name}" not applied (${n} matches): check it against this Emscripten`);
}
writeFileSync(file, src);
console.log(`patch-glemu: ${applied}/${PATCHES.length} applied to ${file}`);
