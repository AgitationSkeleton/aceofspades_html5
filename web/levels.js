// Saved levels: .vxl maps kept in the browser (IndexedDB), shared by the menu page and the game
// pages (same origin). Each entry: { name, vxl: ArrayBuffer, thumb: data URL, size, saved: ms,
// meta, source }; source: where it was downloaded from ({ site, id, title, authors }), or none.
'use strict';

const LEVELS = (() => {
  const DB = 'aos-levels', STORE = 'levels';
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'key' });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error || new Error('storage unavailable'));
      });
      dbp.catch(() => { dbp = null; });
    }
    return dbp;
  }
  function tx(mode, fn) {
    return db().then((d) => new Promise((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(out?.result);
      t.onerror = t.onabort = () => reject(t.error || new Error('storage error'));
    }));
  }
  // names are compared without case, so "Base" and "base" are one level
  const key = (name) => cleanName(name).toLowerCase();
  // ---- what a level has besides its blocks (random map themes): snow, lava, the fog colour ----
  function cleanMeta(m) {
    if (!m || typeof m !== 'object') return null;
    const out = { snow: !!m.snow, lava: !!m.lava };
    if (Array.isArray(m.fog) && m.fog.length === 3) out.fog = m.fog.map((v) => Math.max(0, Math.min(255, v | 0)));
    return out.snow || out.lava || out.fog ? out : null;
  }
  // things vanilla Ace of Spades cannot show or do (the fog colour is a server setting there too)
  const custom = (m) => !!(m && (m.snow || m.lava));
  const describe = (m) => [m?.lava && 'lava', m?.snow && 'snowfall'].filter(Boolean).join(' and ');
  // a SpadesX map file (map.toml) with the level's settings; the snow and lava flags ride in a
  // comment line that SpadesX skips and this game reads back (readToml)
  function mapToml(name, m) {
    const fog = m?.fog || [128, 232, 255];
    return [
      `# aos-html5:${m?.snow ? ' snow' : ''}${m?.lava ? ' lava' : ''}`,
      '[map]', 'author = "?"', `description = "${String(name).replace(/["\\]/g, '')}"`, '',
      `fog_color = [${fog.join(', ')}]`,
      ...(m?.lava ? ['water_damage_enabled = true', 'water_damage_per_second = 10'] : []), '',
      '[spawnpoints]',
      'team1 = { start = [0, 128, 1], end = [63, 383, 1] }',
      'team2 = { start = [448, 128, 1], end = [511, 383, 1] }', '',
    ].join('\n');
  }
  function readToml(text) {
    const t = String(text || ''), m = {};
    const flags = t.match(/^#\s*aos-html5:(.*)$/m);
    if (flags) { m.snow = /\bsnow\b/.test(flags[1]); m.lava = /\blava\b/.test(flags[1]); }
    if (/^\s*water_damage_enabled\s*=\s*true/m.test(t)) m.lava = true;
    const fog = t.match(/^\s*fog_color\s*=\s*\[\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\]/m);
    if (fog) m.fog = [+fog[1], +fog[2], +fog[3]];
    return cleanMeta(m);
  }
  // a copy of the .vxl with the lava sea (the bottom layer's glowing orange) turned to water
  function lavaToWater(vxl) {
    const b = new Uint8Array(vxl.slice(0));
    let i = 0, col = 0;
    const fix = (o, z) => {   // colours are B G R A
      if (z !== 63) return;
      const B = b[o], G = b[o + 1], R = b[o + 2];
      if (R > 120 && R > B + 80) {   // (lava is warm: orange to yellow at its edges; the bottom layer
        // a player sees is always the sea, so nothing else there is touched)
        const j = ((o * 2654435761) >>> 28) - 8;
        b[o] = 150 + j; b[o + 1] = 92 + j; b[o + 2] = 40 + (j >> 1);
      }
    };
    while (i < b.length && col < 512 * 512) {
      const N = b[i], S = b[i + 1], E = b[i + 2];
      let o = i + 4;
      for (let z = S; z <= E; z++, o += 4) fix(o, z);
      if (N === 0) { i = o; col++; continue; }
      const bottom = N - 1 - (E - S + 1), next = i + N * 4, A = b[next + 3];
      for (let k = 0; k < bottom; k++, o += 4) fix(o, A - bottom + k);
      i = next;
    }
    return b.buffer;
  }

  function cleanSource(s) {
    if (!s || typeof s !== 'object' || !(Number(s.id) > 0)) return null;
    const str = (v, n) => String(v || '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, n);
    const thumb = /^[0-9A-F]{1,16}$/.test(s.thumb || '') ? s.thumb : '';
    return { site: str(s.site, 40), id: Number(s.id) | 0, title: str(s.title, 80), authors: (Array.isArray(s.authors) ? s.authors : []).slice(0, 6).map((a) => str(a, 40)), thumb };
  }
  function cleanName(name) {
    return String(name || '').replace(/[^\x20-\x7e]/g, '').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  }

  // A top-down picture: the top block's colour of every column, darker lower down.
  // 512x512x64 classic maps; anything that does not parse gives a grey square.
  function thumbnail(vxl, size = 128) {
    const d = new Uint8Array(vxl);
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d');
    const img = g.createImageData(512, 512);
    const px = img.data;
    try {
      let p = 0;
      for (let y = 0; y < 512; y++) {
        for (let x = 0; x < 512; x++) {
          if (p + 8 > d.length) throw new Error('short');
          const top = d[p + 1];
          const shade = 0.55 + 0.45 * (1 - Math.min(63, top) / 63);
          const o = (y * 512 + x) * 4;
          px[o] = d[p + 6] * shade; px[o + 1] = d[p + 5] * shade; px[o + 2] = d[p + 4] * shade; px[o + 3] = 255;
          for (;;) {
            const n = d[p];
            if (n === 0) { p += 4 * (d[p + 2] - d[p + 1] + 2); break; }
            p += 4 * n;
          }
        }
      }
      const full = document.createElement('canvas');
      full.width = full.height = 512;
      full.getContext('2d').putImageData(img, 0, 0);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(full, 0, 0, size, size);
    } catch (e) {
      g.fillStyle = '#444';
      g.fillRect(0, 0, size, size);
    }
    return cv.toDataURL('image/png');
  }

  // does it look like a 512x512 classic map? (every column's spans must line up)
  function valid(vxl) {
    const d = new Uint8Array(vxl);
    let p = 0;
    for (let c = 0; c < 512 * 512; c++) {
      for (;;) {
        if (p + 4 > d.length) return false;
        const n = d[p];
        if (d[p + 1] > 63 || (n === 0 && d[p + 2] < d[p + 1] - 1)) return false;
        if (n === 0) { p += 4 * (d[p + 2] - d[p + 1] + 2); break; }
        p += 4 * n;
      }
    }
    return p <= d.length;
  }

  return {
    cleanName,
    thumbnail,
    valid,
    // newest first, without the map data
    async list() {
      const all = (await tx('readonly', (s) => s.getAll())) || [];
      return all.map(({ vxl, ...rest }) => rest).sort((a, b) => b.saved - a.saved);
    },
    async get(name) { return (await tx('readonly', (s) => s.get(key(name)))) || null; },
    async has(name) { return !!(await tx('readonly', (s) => s.getKey(key(name)))); },
    // meta (optional): what the level has besides blocks: { snow, lava, fog: [r, g, b] };
    // source (optional): the map repository it came from ({ site, id, title, authors })
    async put(name, vxl, meta = null, source = null) {
      name = cleanName(name);
      if (!name) throw new Error('No name');
      const entry = { key: key(name), name, vxl, size: vxl.byteLength, saved: Date.now(), thumb: thumbnail(vxl), meta: cleanMeta(meta), source: cleanSource(source) };
      await tx('readwrite', (s) => s.put(entry));
      return entry;
    },
    async remove(name) { await tx('readwrite', (s) => s.delete(key(name))); },
    // a name not taken yet: "Name", "Name (2)", ...
    async freeName(name) {
      const base = cleanName(name) || 'Level';
      if (!(await this.has(base))) return base;
      for (let i = 2; ; i++) {
        const n = `${base.slice(0, 34)} (${i})`;
        if (!(await this.has(n))) return n;
      }
    },
    // how: 'vanilla' (lava turned to plain water: vanilla Ace of Spades cannot hurt with it),
    // 'look' (the blocks as they are), 'spadesx' (the .vxl and a .toml map file with the extras)
    download(name, vxl, meta = null, how = 'look') {
      const base = cleanName(name) || 'level';
      const save = (data, file, type) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([data], { type }));
        a.download = file;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      };
      save(how === 'vanilla' && meta?.lava ? lavaToWater(vxl) : vxl, base + '.vxl', 'application/octet-stream');
      if (how === 'spadesx') setTimeout(() => save(mapToml(base, meta), base + '.toml', 'text/plain'), 300);
    },
    custom,
    describe,
    mapToml,
    readToml,
    lavaToWater,
    cleanMeta,
  };
})();
