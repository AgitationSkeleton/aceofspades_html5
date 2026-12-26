// Exporting levels with lava or snow (node --test, no browser): the vanilla copy turns only the lava
// sea into water and stays a valid .vxl; the SpadesX map file carries lava, snow and fog and reads
// back the same; a floating-islands map keeps its solid bottom layer (vanilla needs one).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const ROOT = new URL('..', import.meta.url);
globalThis.self = globalThis;
const run = (rel) => vm.runInThisContext(fs.readFileSync(new URL(rel, ROOT), 'utf8'), { filename: rel });
for (const f of ['meta', 'core', 'themes', 'flora', 'terrain', 'natural', 'floating', 'canyon']) run(`web/mapgen/${f}.js`);
run('web/levels.js');
const LEVELS = vm.runInThisContext('LEVELS');
const MG = globalThis.MAPGEN;

// every coloured voxel of a .vxl: [column, z, r, g, b]
function voxels(buf) {
  const b = new Uint8Array(buf), out = [];
  let i = 0, col = 0;
  while (i < b.length && col < 512 * 512) {
    const N = b[i], S = b[i + 1], E = b[i + 2];
    let o = i + 4;
    for (let z = S; z <= E; z++, o += 4) out.push([col, z, b[o + 2], b[o + 1], b[o]]);
    if (N === 0) { i = o; col++; continue; }
    const bottom = N - 1 - (E - S + 1), next = i + N * 4, A = b[next + 3];
    for (let k = 0; k < bottom; k++, o += 4) out.push([col, A - bottom + k, b[o + 2], b[o + 1], b[o]]);
    i = next;
  }
  assert.equal(col, 512 * 512, 'every column read');
  assert.equal(i, b.length, 'the whole file used');
  return out;
}
const lavaLike = ([, z, r, g, b]) => z === 63 && r > 120 && r > b + 80;

test('vanilla export: the lava sea becomes water, nothing else changes', () => {
  const g = MG.generate({ seed: 5, size: 'small', type: 'canyon', theme: 'hell', teams: 2 });
  assert.ok(g.env.lava);
  const vxl = g.vxl.buffer.slice(g.vxl.byteOffset, g.vxl.byteOffset + g.vxl.byteLength);
  const before = voxels(vxl), lava = before.filter(lavaLike).length;
  assert.ok(lava > 1000, `the map has a lava sea (${lava})`);
  const out = LEVELS.lavaToWater(vxl);
  assert.ok(LEVELS.valid(out), 'still a classic .vxl');
  const after = voxels(out);
  assert.equal(after.length, before.length);
  assert.equal(after.filter(lavaLike).length, 0, 'no lava left');
  let changed = 0;
  for (let k = 0; k < before.length; k++) {
    if (before[k].join() !== after[k].join()) { changed++; assert.ok(lavaLike(before[k]), 'only lava changed'); assert.ok(after[k][4] > after[k][2], 'now blue'); }
  }
  assert.equal(changed, lava);
  assert.ok(new Uint8Array(vxl).some((v, k) => v !== new Uint8Array(out)[k]), 'a copy, the original kept');
});

test('SpadesX map file: lava, snow and fog round trip', () => {
  for (const meta of [{ lava: true, fog: [150, 40, 30] }, { snow: true, fog: [220, 226, 232] }, { snow: true, lava: true, fog: [1, 2, 3] }]) {
    const t = LEVELS.mapToml('My "level"', meta);
    assert.match(t, /^\[map\]$/m);
    assert.match(t, /^\[spawnpoints\]$/m);
    assert.equal(/water_damage_enabled = true/.test(t), !!meta.lava);
    assert.deepEqual(LEVELS.readToml(t), LEVELS.cleanMeta(meta));
  }
  // a plain SpadesX map file: lava from its water damage, its fog
  assert.deepEqual(LEVELS.readToml('[map]\nfog_color = [10, 20, 30]\nwater_damage_enabled = true\n'), { snow: false, lava: true, fog: [10, 20, 30] });
  assert.equal(LEVELS.custom(null), false);
  assert.equal(LEVELS.custom({ fog: [1, 2, 3] }), false, 'a fog colour alone is fine for vanilla');
  assert.equal(LEVELS.describe({ lava: true, snow: true }), 'lava and snowfall');
});

test('floating islands: the bottom layer is solid everywhere (vanilla needs it)', () => {
  const g = MG.generate({ seed: 9, size: 'medium', type: 'floating', theme: 'hell', teams: 2 });
  const vxl = g.vxl.buffer.slice(g.vxl.byteOffset, g.vxl.byteOffset + g.vxl.byteLength);
  const bottoms = new Set(voxels(LEVELS.lavaToWater(vxl)).filter((v) => v[1] === 63).map((v) => v[0]));
  // (a column whose z=63 is not coloured is buried under solid ground: still solid)
  const b = new Uint8Array(vxl);
  let i = 0, col = 0, open = 0;
  while (col < 512 * 512) {
    let N = b[i];
    while (N !== 0) { i += N * 4; N = b[i]; }
    const S = b[i + 1], E = b[i + 2];
    if (S > 63 || (E < 63 && !bottoms.has(col) && S > 63)) open++;
    i += 4 * (E - S + 2);
    col++;
  }
  assert.equal(open, 0);
  assert.ok(bottoms.size > 100000, `the sea floor shows in most columns (${bottoms.size})`);
});
