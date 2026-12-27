// Custom game files: a player's own replacements for the game's png/, kv6/ and wav/ files (iron
// sights, models, sounds), as in the classic game's folder. Kept in this browser (IndexedDB) and
// written over the game's own before it starts (play.js). Also the built-in sights: "dot" draws
// a small centre dot instead of the weapon's iron sights.
//   CUSTOM.list() -> [{ path, size }]   CUSTOM.add(File[] | FileList) -> { added, skipped }
//   CUSTOM.remove(path)   CUSTOM.clear()   CUSTOM.files(profile) -> [{ path, data }] for the game
'use strict';

const CUSTOM = (() => {
  const DB = 'aos-custom', STORE = 'files';
  const DIRS = ['png', 'kv6', 'wav'];
  const EXT = { png: 'png', kv6: 'kv6', wav: 'wav' };
  const MAX_FILE = 8 * 1024 * 1024, MAX_ALL = 64 * 1024 * 1024;
  const SIGHTS = ['png/semi.png', 'png/smg.png', 'png/shotgun.png'];

  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'path' });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
    });
  }

  // where a file goes: its folder in a picked game folder (".../png/semi.png"), else by extension
  function pathFor(file) {
    const rel = String(file.webkitRelativePath || '').replace(/\\/g, '/').toLowerCase();
    const name = String(file.name || '').toLowerCase();
    if (!/^[a-z0-9_-][a-z0-9_.-]{0,63}$/.test(name)) return null;   // (no hidden or dot-only names)
    const ext = name.split('.').pop();
    const parts = rel.split('/');
    const dir = parts.length > 1 ? parts[parts.length - 2] : EXT[ext];
    if (!DIRS.includes(dir) || EXT[ext] !== dir) return null;
    return `${dir}/${name}`;
  }

  async function list() {
    const all = await tx('readonly', (s) => s.getAll()).catch(() => []);
    return (all || []).map((f) => ({ path: f.path, size: f.data.byteLength })).sort((a, b) => a.path.localeCompare(b.path));
  }

  async function add(files) {
    let added = 0, skipped = 0;
    let total = (await list()).reduce((n, f) => n + f.size, 0);
    for (const file of Array.from(files || [])) {
      const path = pathFor(file);
      if (!path || file.size > MAX_FILE || total + file.size > MAX_ALL) { skipped++; continue; }
      const data = new Uint8Array(await file.arrayBuffer());
      await tx('readwrite', (s) => s.put({ path, data }));
      total += file.size;
      added++;
    }
    return { added, skipped };
  }

  const remove = (path) => tx('readwrite', (s) => s.delete(path));
  const clear = () => tx('readwrite', (s) => s.clear());

  // A transparent 800x600 sight with a 2x2 dot in the middle (dark edge, light centre): the
  // game stretches it to the screen's height, so the dot stays small and centred.
  async function dotSight() {
    const c = document.createElement('canvas');
    c.width = 800; c.height = 600;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(0,0,0,0.85)';
    g.fillRect(398, 298, 4, 4);
    g.fillStyle = '#ffffff';
    g.fillRect(399, 299, 2, 2);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }

  // What the game page writes before it starts: the dot sights if chosen (unless the player has
  // their own sight files), then every custom file.
  async function files(profile) {
    const out = [];
    let mine = [];
    try { mine = (await tx('readonly', (s) => s.getAll())) || []; } catch (e) { /* none */ }
    if (profile?.sights === 'dot') {
      const dot = await dotSight();
      for (const path of SIGHTS) if (!mine.some((f) => f.path === path)) out.push({ path, data: dot });
    }
    for (const f of mine) out.push({ path: f.path, data: f.data });
    return out;
  }

  return { list, add, remove, clear, files, pathFor };
})();
