// The map repository browser's server side: a small caching proxy for https://aos.party, the
// community Ace of Spades map repository. The site sends no CORS headers, so a page cannot read
// it directly; the relay fetches the few things the menu needs and caches them.
//
//   GET /maps/list?page=N&q=TEXT -> { page, pages, total, maps: [ { id, title, desc, tags,
//                                     authors, thumb } ] }   (one listing or search page, parsed)
//   GET /maps/thumb/HEX          -> the map's thumbnail image
//   GET /maps/vxl/ID             -> the map's .vxl
//
// It is not an open proxy: the upstream URL is built here from the site's own fixed URL shapes
// (/, /N, /N/query, /thumbnail/HEX, /download/ID/vxl) with checked ids, and the site is
// https://aos.party (or a loopback mock in tests). Sizes are capped, fetches time out, answers are
// cached (lists 10 minutes, files longer), identical fetches in flight are shared, and both each
// client and the relay as a whole are rate limited, so players browsing never crawl the site.
// No npm packages, no Node APIs beyond fetch and Buffer: relay.mjs passes in what it needs.

export const SITE = 'https://aos.party';
const UA = 'AceOfSpadesHTML5-MapBrowser/1.0 (map list cache in a game relay)';

// the site, or a mock on this machine (tests): nothing else can be proxied
export function baseOk(base) {
  let u;
  try { u = new URL(base); } catch (e) { return false; }
  if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:' && u.host === 'aos.party') return true;
  return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && !!u.port;
}

// ---- the site's listing HTML -> plain data -----------------------------------------------------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function text(s, max) {
  return String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      }
      return ENT[e.toLowerCase()] ?? m;
    })
    .replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
export function parseList(html) {
  html = String(html || '');
  const head = /page\s+(\d+)\s+of\s+(\d+),\s*(\d+)\s+results?\b/i.exec(html);   // ("1 result")
  const out = { page: head ? +head[1] : 1, pages: head ? +head[2] : 0, total: head ? +head[3] : 0, maps: [] };
  const seen = new Set();
  for (const card of html.split(/<div class="card[\s"]/).slice(1, 101)) {
    const id = /href="\/view\/(\d{1,9})"/.exec(card);
    if (!id || seen.has(id[1])) continue;
    seen.add(id[1]);
    const thumb = /src="\/thumbnail\/([0-9A-Fa-f]{1,16})"/.exec(card);
    const title = /class="card-title"[^>]*>([\s\S]*?)<\/h5>/.exec(card);
    const desc = /class="card-text"[^>]*>([\s\S]*?)<\/p>/.exec(card);
    const tags = [...card.matchAll(/<span class="badge[^"]*"[^>]*>([\s\S]*?)<\/span>/g)].map((m) => text(m[1], 40)).filter(Boolean).slice(0, 8);
    const authors = [...card.matchAll(/<a href="\/author\/\d+"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => text(m[1], 40)).filter(Boolean).slice(0, 6);
    out.maps.push({ id: +id[1], title: text(title?.[1], 80) || `Map ${id[1]}`, desc: text(desc?.[1], 300), tags, authors, thumb: thumb ? thumb[1].toUpperCase() : '' });
  }
  if (out.maps.length && !out.pages) { out.pages = out.page; out.total = Math.max(out.total, out.maps.length); }
  return out;
}
// what a player typed into the search box, as the site's path segment
export function cleanQuery(q) {
  return String(q || '').replace(/[^\x20-\x7e]/g, '').replace(/[/\\?#%]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

// ---- the proxy -------------------------------------------------------------------------------
export const LIMITS = {
  listMax: 512 << 10,        // bytes of listing HTML (a page is ~30 KB)
  thumbMax: 1 << 20,         // a thumbnail (~16 KB)
  vxlMax: 10 << 20,          // a .vxl (most are 1-4 MB)
  cacheBytes: 64 << 20,      // everything kept, together
  cacheItems: 800,
  listTtl: 10 * 60e3, fileTtl: 12 * 3600e3, thumbTtl: 7 * 24 * 3600e3, missTtl: 10 * 60e3,
  timeout: 20000,
  perIp: { list: 40, thumb: 300, vxl: 12 },   // requests a minute from one client
  upstreamPerMin: 60,        // fetches from the site a minute, all clients together
  upstreamConcurrent: 4,
};

export function createMapRepo({ base = SITE, log = () => {}, clientIp, originOk, fetchImpl = globalThis.fetch, now = Date.now, limits = {} } = {}) {
  if (!baseOk(base)) throw new Error(`map repository must be ${SITE} (or a loopback test mock): ${base}`);
  base = base.replace(/\/+$/, '');
  const L = { ...LIMITS, ...limits, perIp: { ...LIMITS.perIp, ...(limits.perIp || {}) } };

  // a byte-budgeted LRU: Map order is use order
  const cache = new Map();
  let cacheSize = 0;
  const cacheGet = (k) => {
    const e = cache.get(k);
    if (!e) return null;
    if (now() > e.until) { cache.delete(k); cacheSize -= e.body.length; return null; }
    cache.delete(k); cache.set(k, e);
    return e;
  };
  const cachePut = (k, e) => {
    const old = cache.get(k);
    if (old) { cache.delete(k); cacheSize -= old.body.length; }
    if (e.body.length > L.cacheBytes / 4) return;
    cache.set(k, e); cacheSize += e.body.length;
    for (const [key, v] of cache) {
      if (cacheSize <= L.cacheBytes && cache.size <= L.cacheItems) break;
      cache.delete(key); cacheSize -= v.body.length;
    }
  };

  // rate windows: per client and kind, and the site as a whole
  const hits = new Map();
  let upstreamTimes = [], active = 0;
  const recent = (arr, t) => arr.filter((x) => t - x < 60e3);
  function limited(ip, kind) {
    const k = kind + ':' + ip, t = now();
    const arr = recent(hits.get(k) || [], t);
    if (arr.length >= L.perIp[kind]) { hits.set(k, arr); return true; }
    arr.push(t); hits.set(k, arr);
    if (hits.size > 5000) for (const [key, v] of hits) if (!recent(v, t).length) hits.delete(key);
    return false;
  }

  const inflight = new Map();
  class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  async function upstream(p, max, typeOk) {
    const t = now();
    upstreamTimes = recent(upstreamTimes, t);
    if (upstreamTimes.length >= L.upstreamPerMin || active >= L.upstreamConcurrent) throw new Fail(503, 'busy');
    upstreamTimes.push(t);
    active++;
    try {
      const r = await fetchImpl(base + p, { redirect: 'manual', signal: AbortSignal.timeout(L.timeout), headers: { 'User-Agent': UA, Accept: '*/*' } });
      if (r.status !== 200) { try { await r.body?.cancel(); } catch (e) { /* gone */ } throw new Fail(r.status === 404 ? 404 : 502, `site answered ${r.status}`); }
      const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!typeOk(type)) { try { await r.body?.cancel(); } catch (e) { /* gone */ } throw new Fail(502, `unexpected ${type || 'no type'}`); }
      if (Number(r.headers.get('content-length')) > max) { try { await r.body?.cancel(); } catch (e) { /* gone */ } throw new Fail(413, 'too large'); }
      const chunks = [];
      let size = 0;
      for await (const c of r.body || []) {
        size += c.length;
        if (size > max) throw new Fail(413, 'too large');
        chunks.push(c);
      }
      return { type, body: Buffer.concat(chunks) };
    } catch (e) {
      if (e instanceof Fail) throw e;
      throw new Fail(504, e.name === 'TimeoutError' || e.name === 'AbortError' ? 'timed out' : 'fetch failed');
    } finally { active--; }
  }
  // cached, shared while in flight; failures that will not change soon (404) are cached briefly
  async function get(key, ttl, make) {
    const hit = cacheGet(key);
    if (hit) { if (hit.fail) throw new Fail(hit.fail, 'not found'); return hit; }
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      try {
        const e = await make();
        cachePut(key, { ...e, until: now() + ttl });
        return e;
      } catch (err) {
        if (err.status === 404) cachePut(key, { fail: 404, body: Buffer.alloc(0), until: now() + L.missTtl });
        throw err;
      } finally { inflight.delete(key); }
    })();
    inflight.set(key, p);
    return p;
  }

  const isHtml = (t) => t === 'text/html';
  const isImage = (t) => /^image\/(avif|png|jpeg|webp|gif)$/.test(t);
  const isBinary = (t) => t === 'application/octet-stream' || t === 'application/x-binary' || t === '';

  function send(res, headers, status, type, body, cacheControl) {
    res.writeHead(status, { ...headers, 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': cacheControl });
    res.end(body);
  }
  const fail = (res, headers, status, msg) => send(res, headers, status, 'application/json', Buffer.from(JSON.stringify({ error: msg })), 'no-store');

  // handles every /maps/... request
  async function http(req, res, urlPath, headers) {
    // (no Origin: same-origin fetches and <img>; another site's page is refused outright)
    if (req.headers.origin && originOk && !originOk(req.headers.origin, req)) return fail(res, headers, 403, 'origin');
    if (req.method !== 'GET') return fail(res, headers, 405, 'GET only');
    const ip = clientIp ? clientIp(req) : '?';
    let m;
    try {
      if (urlPath === '/maps/list') {
        if (limited(ip, 'list')) return fail(res, headers, 429, 'slow down');
        const qs = new URLSearchParams((req.url || '').split('?')[1] || '');
        const page = Math.max(1, Math.min(999, parseInt(qs.get('page'), 10) || 1));
        const q = cleanQuery(qs.get('q'));
        const p = q ? `/${page}/${encodeURIComponent(q)}` : page === 1 ? '/' : `/${page}`;
        const e = await get('list:' + p, L.listTtl, async () => {
          const r = await upstream(p, L.listMax, isHtml);
          const data = parseList(r.body.toString('utf8'));
          return { type: 'application/json', body: Buffer.from(JSON.stringify({ ...data, q, source: SITE })) };
        });
        return send(res, headers, 200, e.type, e.body, 'public, max-age=300');
      }
      if ((m = /^\/maps\/thumb\/([0-9A-Fa-f]{1,16})$/.exec(urlPath))) {
        if (limited(ip, 'thumb')) return fail(res, headers, 429, 'slow down');
        const hex = m[1].toUpperCase();
        const e = await get('thumb:' + hex, L.thumbTtl, () => upstream(`/thumbnail/${hex}`, L.thumbMax, isImage));
        return send(res, headers, 200, e.type, e.body, 'public, max-age=86400');
      }
      if ((m = /^\/maps\/vxl\/(\d{1,7})$/.exec(urlPath))) {
        if (limited(ip, 'vxl')) return fail(res, headers, 429, 'slow down');
        const id = String(+m[1]);
        const e = await get('vxl:' + id, L.fileTtl, async () => ({ ...(await upstream(`/download/${id}/vxl`, L.vxlMax, isBinary)), type: 'application/octet-stream' }));
        return send(res, headers, 200, 'application/octet-stream', e.body, 'public, max-age=3600');
      }
      return fail(res, headers, 404, 'not found');
    } catch (e) {
      const status = e.status || 502;
      if (status !== 404) log('map repository:', urlPath, e.message);
      return fail(res, headers, status, status === 404 ? 'not found' : status === 413 ? 'too large' : status === 503 ? 'busy, try again soon' : 'map repository unavailable');
    }
  }
  return { http, stats: () => ({ items: cache.size, bytes: cacheSize, active }) };
}
