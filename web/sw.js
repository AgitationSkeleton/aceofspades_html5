// Service worker: the installed app (or any visit) keeps every file of this version, so the
// game opens and LAN games work with no internet.
//
// precache.js (written by scripts/build.sh) sets AOS_BUILD, a hash of every file, and AOS_FILES.
// A new build means a new cache: it is filled at install and the old one dropped at activate.
// A page is served from its own build's cache first, so a deploy in the middle of a game never
// hands it files of the next build (a splitscreen frame, the host, the map maker). The next build
// waits until the menu's "Update available" is chosen (or no tab of the old one is open); only
// the very first install takes over at once. Files not kept yet come from the network.
try { importScripts('precache.js'); } catch (e) { self.AOS_BUILD = 'dev'; self.AOS_FILES = []; }
const CACHE = 'aos-' + self.AOS_BUILD;
const LIVE = /\/(servers|rooms|relay|room|health|version\.json)$|\/maps\//;   // live answers (and the map repository): never kept

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    // A first install goes through the HTTP cache (what the page already downloaded is not fetched
    // twice); an update asks the server again for each file (a CDN in front, Cloudflare here, has
    // browsers keep .js for hours: the new build was filled with the old one's files)
    .then((c) => Promise.all(self.AOS_FILES.map((f) => c.add(self.registration.active ? new Request(f, { cache: 'no-cache' }) : f).catch(() => {}))))
    .then(() => { if (!self.registration.active) return self.skipWaiting(); }));
});
// the menu's "Update available": this build takes over, and the page reloads
self.addEventListener('message', (e) => { if (e.data && e.data.type === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('aos-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function fromCache(req) {
  // pages are kept without their query (?ip=, ?lan=)
  return caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: req.mode === 'navigate' }))
    .then((r) => r || Response.error());
}
const kept = (req) => caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: req.mode === 'navigate' }));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || LIVE.test(url.pathname)) return;
  const fetchKeep = () => fetch(req).then((r) => {
    if (r.ok && r.type === 'basic' && !url.search) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return r;
  });
  if (self.AOS_FILES.length) {
    // this build's own copy first; anything else from the network (and kept), the copy offline
    e.respondWith(kept(req).then((r) => r || fetchKeep().catch(() => fromCache(req))));
    return;
  }
  const net = fetchKeep();
  if (req.mode === 'navigate') {
    // (a dev page with no file list: the network if it answers in 3 s, else the kept copy)
    e.respondWith(new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => { done = true; resolve(fromCache(req)); }, 3000);
      net.then((r) => { if (!done) { clearTimeout(t); done = true; resolve(r); } })
        .catch(() => { if (!done) { clearTimeout(t); done = true; resolve(fromCache(req)); } });
    }));
  } else {
    e.respondWith(net.catch(() => fromCache(req)));
  }
});
