// Small pictures of the game's tools and guns, drawn from its own voxel models (assets/kv6):
// a side view, nearest voxel wins, lit from the top. KV6ICON.draw(canvas, 'semi') fills a canvas;
// KV6ICON.head(canvas, [r, g, b]) draws Deuce's head from the front in a team or player colour.
'use strict';

const KV6ICON = (() => {
  const cache = new Map();   // name -> Promise<{ w, h, px: Uint8ClampedArray }>
  const models = new Map();  // name -> Promise<parsed model>

  function parse(buf) {
    const d = new DataView(buf);
    if (d.getUint32(0, true) !== 0x6c78764b) throw new Error('not kv6');
    const xs = d.getInt32(4, true), ys = d.getInt32(8, true), zs = d.getInt32(12, true);
    const n = d.getInt32(28, true);
    const vox = [];
    let o = 32;
    for (let k = 0; k < n; k++, o += 8) vox.push({ c: d.getUint32(o, true) & 0xffffff, z: d.getUint16(o + 4, true) });
    o += 4 * xs;
    let k = 0;
    for (let x = 0; x < xs; x++) for (let y = 0; y < ys; y++, o += 2) {
      const cnt = d.getUint16(o, true);
      for (let i = 0; i < cnt; i++, k++) { vox[k].x = x; vox[k].y = y; }
    }
    return { xs, ys, zs, vox };
  }

  // side view: the longer of x and y across, z down (kv6 z grows downwards), nearest voxel wins.
  // A model taller than it is long (the spade, the pickaxe: a handle along z) lies down instead, its
  // top (z = 0: the blade, the head) to the right as a gun's muzzle, so it fits the icons' height.
  // view: { across: 'x'|'y', far: look from the other side, tint: colour of team voxels, lie }
  function render(m, view = {}) {
    const side = view.across || (m.ys >= m.xs ? 'y' : 'x'), depth = side === 'y' ? 'x' : 'y';
    const lie = view.lie ?? (!view.across && m.zs > Math.max(m.xs, m.ys));
    const w = lie ? m.zs : side === 'y' ? m.ys : m.xs, h = lie ? (side === 'y' ? m.ys : m.xs) : m.zs;
    const px = new Uint8ClampedArray(w * h * 4), near = new Float32Array(w * h).fill(Infinity);
    const tint = view.tint || [90, 90, 90];
    for (const v of m.vox) {
      const a = lie ? m.zs - 1 - v.z : v[side], z = lie ? v[side] : v.z;
      const u = view.mirror ? w - 1 - a : a, dd = view.far ? -v[depth] : v[depth], i = z * w + u;
      if (dd >= near[i]) continue;
      near[i] = dd;
      const r = (v.c >> 16) & 255, g = (v.c >> 8) & 255, b = v.c & 255;
      const team = (r | g | b) === 0;   // (team-coloured voxels: black in the model)
      px.set(team ? [...tint, 255] : [r, g, b, 255], i * 4);
    }
    // a little top light: a pixel with nothing above it is brighter
    for (let z = 0; z < h; z++) for (let u = 0; u < w; u++) {
      const i = (z * w + u) * 4;
      if (!px[i + 3]) continue;
      const above = z > 0 && px[((z - 1) * w + u) * 4 + 3];
      const k = above ? 0.85 : 1.15;
      px[i] = px[i] * k; px[i + 1] = px[i + 1] * k; px[i + 2] = px[i + 2] * k;
    }
    return { w, h, px };
  }

  function model(name) {
    if (!models.has(name)) {
      models.set(name, fetch(`assets/kv6/${name}.kv6`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(name)))).then(parse));
    }
    return models.get(name);
  }
  function load(name, view) {
    const key = view ? `${name}|${JSON.stringify(view)}` : name;
    if (!cache.has(key)) cache.set(key, model(name).then((m) => render(m, view)));
    return cache.get(key);
  }

  // fit the model into the canvas (whole pixels, centred)
  function draw(canvas, name, view) {
    return load(name, view).then(({ w, h, px }) => {
      const s = Math.max(1, Math.floor(Math.min(canvas.width / w, canvas.height / h)));
      const g = canvas.getContext('2d');
      g.clearRect(0, 0, canvas.width, canvas.height);
      const img = new ImageData(px, w, h);
      const tmp = document.createElement('canvas');
      tmp.width = w; tmp.height = h;
      tmp.getContext('2d').putImageData(img, 0, 0);
      g.imageSmoothingEnabled = false;
      g.drawImage(tmp, Math.floor((canvas.width - w * s) / 2), Math.floor((canvas.height - h * s) / 2), w * s, h * s);
    }).catch(() => {});
  }

  // Deuce's head from the front (seen from the side its eyes are on), helmet in the given colour
  const head = (canvas, rgb) => draw(canvas, 'playerhead', { across: 'x', far: true, tint: rgb });

  return { draw, head };
})();
