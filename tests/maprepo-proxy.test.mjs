// The map repository proxy (server/maprepo.mjs, /maps/ on the relay) against a mock of
// aos.party (tests/fixtures/aosparty-mock.mjs): never the real site. No browser.
//   node --test tests/maprepo-proxy.test.mjs
// Checks: only aos.party (or a loopback mock) as the site; the listing HTML parsed and cleaned;
// only the fixed paths with checked ids; caching and shared fetches; size caps, timeouts, content
// types; rate limits per client and for the site; origins; the relay's /maps/ route and
// --no-map-repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { baseOk, parseList, cleanQuery, createMapRepo } from '../server/maprepo.mjs';
import { startMock, MAPS, VXL_FILE } from './fixtures/aosparty-mock.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a server around one repo instance, so requests go through real req/res objects
async function serve(repo) {
  const s = http.createServer((req, res) => {
    const headers = {};
    if (req.headers.origin === 'http://ok.test') headers['Access-Control-Allow-Origin'] = req.headers.origin;
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath.startsWith('/maps/')) repo.http(req, res, urlPath, headers);
    else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { port: s.address().port, close: () => { s.closeAllConnections?.(); s.close(); } };
}
function get(port, p, headers = {}, method = 'GET') {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', (e) => resolve({ status: 0, body: Buffer.from(e.message), headers: {} }));
    req.end();
  });
}
const json = (r) => JSON.parse(r.body.toString('utf8'));
const originOk = (o) => o === 'http://ok.test';

test('only aos.party, or a loopback mock, can be the site', () => {
  assert.ok(baseOk('https://aos.party'));
  assert.ok(baseOk('https://aos.party/'));
  assert.ok(baseOk('http://127.0.0.1:9999'));
  assert.ok(baseOk('http://localhost:9999/'));
  for (const b of ['http://aos.party', 'https://aos.party.evil.test', 'https://evil.test/?https://aos.party', 'https://aos.party/sub/',
    'https://user@aos.party', 'http://127.0.0.1', 'http://10.0.0.1:80', 'http://169.254.169.254:80', 'file:///etc/passwd', 'nonsense', '']) {
    assert.ok(!baseOk(b), b);
  }
  assert.throws(() => createMapRepo({ base: 'https://example.com' }));
});

test('the listing HTML is parsed into clean data', async () => {
  const mock = await startMock();
  try {
    const html = await (await fetch(`http://127.0.0.1:${mock.port}/1/harbor`)).text();
    const d = parseList(html);
    assert.equal(d.total, 1);
    assert.equal(d.pages, 1);
    assert.deepEqual(d.maps[0], { id: 2100, title: 'Harbor Arena', desc: "Bob's & Ann's harbor", tags: ['Arena \u{1F3DF}\uFE0F', 'Glow \u{1F4A1}'], authors: ['Mock Author', 'Second Author'], thumb: 'C0FFEE01' });
    const all = parseList(await (await fetch(`http://127.0.0.1:${mock.port}/`)).text());
    assert.equal(all.maps.length, 32);
    assert.equal(all.pages, 2);
    assert.equal(all.total, MAPS.length);
  } finally { mock.close(); }
  assert.deepEqual(parseList('<html>nothing</html>'), { page: 1, pages: 0, total: 0, maps: [] });
  const one = parseList('<div class="card mb-3"><a href="/view/9"></a></div>');   // (no page line: still a page)
  assert.deepEqual([one.pages, one.total, one.maps[0].title], [1, 1, 'Map 9']);
  assert.equal(parseList('<div class="card"><a href="/view/5"></a><h5 class="card-title">&#0;x&#1114112;<script>y</script></h5>').maps[0].title, 'x y');
  assert.equal(cleanQuery('  ../../admin?x=1#f%2e  \u00e9t\u00e9 '), '.. .. admin x=1 f 2e t');
  assert.equal(cleanQuery('a'.repeat(100)).length, 40);
});

test('the proxy: lists, search, thumbnails, maps, caching, caps and limits', async (t) => {
  const mock = await startMock();
  const repo = createMapRepo({ base: `http://127.0.0.1:${mock.port}`, originOk, clientIp: (req) => req.headers['x-test-ip'] || 'a',
    limits: { timeout: 1500, perIp: { list: 5, thumb: 50, vxl: 8 }, upstreamPerMin: 30 } });
  const s = await serve(repo);
  t.after(() => { s.close(); mock.close(); });

  let r = await get(s.port, '/maps/list');
  assert.equal(r.status, 200);
  let d = json(r);
  assert.equal(d.maps.length, 32);
  assert.equal(d.pages, 2);
  assert.equal(d.source, 'https://aos.party');
  r = await get(s.port, '/maps/list?page=2');
  assert.equal(json(r).maps.length, MAPS.length - 32);
  r = await get(s.port, '/maps/list?page=1&q=' + encodeURIComponent('mock author'));
  d = json(r);
  assert.equal(d.total, 1);
  assert.equal(d.maps[0].title, 'Harbor Arena');
  assert.equal(d.q, 'mock author');
  assert.equal(mock.hits['/1/mock author'], 1, 'the search went to the site path /1/<query>');
  // cached: the same list again does not reach the site
  await get(s.port, '/maps/list');
  assert.equal(mock.hits['/'], 1, 'a cached list is not fetched again');
  // odd pages and queries cannot reach other paths
  await get(s.port, '/maps/list?page=-5&q=' + encodeURIComponent('../../download/2001/vxl'));
  assert.ok(mock.hits['/1/.. .. download 2001 vxl'] === 1 && !mock.hits['/download/2001/vxl'], JSON.stringify(mock.hits));

  // per-client limit (5 lists a minute here), another client is not affected
  r = await get(s.port, '/maps/list?page=2');
  assert.equal(r.status, 429);
  assert.equal((await get(s.port, '/maps/list?page=2', { 'x-test-ip': 'b' })).status, 200);

  // thumbnails: images only
  r = await get(s.port, '/maps/thumb/c0ffee01');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'image/png');
  assert.equal(mock.hits['/thumbnail/C0FFEE01'], 1);
  await get(s.port, '/maps/thumb/C0FFEE01');
  assert.equal(mock.hits['/thumbnail/C0FFEE01'], 1, 'thumbnail cached');
  assert.equal((await get(s.port, '/maps/thumb/BAD')).status, 502, 'text is not an image');
  assert.equal((await get(s.port, '/maps/thumb/XYZ')).status, 404, 'not hex: no such route');

  // maps: the .vxl, cached; two at once fetch it once
  const vxl = fs.readFileSync(VXL_FILE);
  const [a, b] = await Promise.all([get(s.port, '/maps/vxl/2005'), get(s.port, '/maps/vxl/2005')]);
  assert.equal(a.status, 200);
  assert.ok(a.body.equals(vxl) && b.body.equals(vxl));
  assert.equal(a.headers['content-type'], 'application/octet-stream');
  assert.equal(a.headers['content-disposition'], undefined);
  assert.equal(mock.hits['/download/2005/vxl'], 1, 'one fetch for both');
  assert.equal((await get(s.port, '/maps/vxl/7777')).status, 404);
  await get(s.port, '/maps/vxl/7777');
  assert.equal(mock.hits['/download/7777/vxl'], 1, 'a missing map is remembered for a while');
  assert.equal((await get(s.port, '/maps/vxl/9000', { 'x-test-ip': 'c' })).status, 413, 'over the size cap');
  assert.equal((await get(s.port, '/maps/vxl/9002', { 'x-test-ip': 'c' })).status, 502, 'HTML is not a map');
  const t0 = Date.now();
  assert.equal((await get(s.port, '/maps/vxl/9001', { 'x-test-ip': 'c' })).status, 504, 'a site that never answers times out');
  assert.ok(Date.now() - t0 < 5000);

  // no other paths, methods or ids
  for (const p of ['/maps/', '/maps/vxl/../../etc', '/maps/vxl/12345678', '/maps/vxl/1x', '/maps/raw?u=http://evil.test/', '/maps/thumb/%2e%2e', '/maps/list/extra', '/maps/download/2005/vxl']) {
    assert.equal((await get(s.port, p, { 'x-test-ip': 'd' })).status, 404, p);
  }
  assert.equal((await get(s.port, '/maps/list', { 'x-test-ip': 'd' }, 'POST')).status, 405);
  // origins: another site's page is refused; an allowed one gets CORS
  assert.equal((await get(s.port, '/maps/list', { origin: 'https://evil.test', 'x-test-ip': 'e' })).status, 403);
  r = await get(s.port, '/maps/list', { origin: 'http://ok.test', 'x-test-ip': 'e' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['access-control-allow-origin'], 'http://ok.test');
  assert.ok(repo.stats().bytes > vxl.length);
});

test('the proxy: the site as a whole is fetched at most so often', async (t) => {
  const mock = await startMock();
  const repo = createMapRepo({ base: `http://127.0.0.1:${mock.port}`, clientIp: (req) => req.headers['x-test-ip'], limits: { upstreamPerMin: 3 } });
  const s = await serve(repo);
  t.after(() => { s.close(); mock.close(); });
  const st = [];
  for (let i = 1; i <= 5; i++) st.push((await get(s.port, `/maps/list?page=${i}`, { 'x-test-ip': 'ip' + i })).status);
  assert.deepEqual(st, [200, 200, 200, 503, 503]);
  assert.equal((await get(s.port, '/maps/list?page=1', { 'x-test-ip': 'z' })).status, 200, 'cached pages still answer');
});

test('the relay serves /maps/ (and config says when it does not)', async (t) => {
  const mock = await startMock();
  const PORT = 8789;
  const start = (extra) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'server', 'relay.mjs'), '--port', String(PORT), '--host', '127.0.0.1', '--no-master', '--no-lobby', ...extra],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    p.out = '';
    p.stdout.on('data', (d) => { p.out += d; });
    p.stderr.on('data', (d) => { p.out += d; });
    return p;
  };
  const up = async () => { for (let i = 0; i < 50; i++) { if ((await get(PORT, '/health')).status === 200) return; await sleep(100); } throw new Error('relay did not start'); };
  const stopRelay = (p) => new Promise((r) => { p.once('exit', r); p.kill(); });
  t.after(() => mock.close());

  let relay = start(['--map-repo', `http://127.0.0.1:${mock.port}`]);
  try {
    await up();
    const r = await get(PORT, '/maps/list?q=harbor', { origin: 'https://localhost' });   // (the apps' page origin)
    assert.equal(r.status, 200, relay.out);
    assert.equal(json(r).maps[0].id, 2100);
    assert.equal(r.headers['access-control-allow-origin'], 'https://localhost');
    assert.equal((await get(PORT, '/maps/list', { origin: 'https://evil.test' })).status, 403);
    assert.doesNotMatch((await get(PORT, '/config.js')).body.toString(), /"maps":false/);
  } finally { await stopRelay(relay); }

  relay = start(['--map-repo', 'https://evil.test']);
  try {
    await up();
    assert.match(relay.out, /map repository browser is off/);
    assert.equal((await get(PORT, '/maps/list')).status, 404);
    assert.match((await get(PORT, '/config.js')).body.toString(), /"maps":false/);
  } finally { await stopRelay(relay); }

  relay = start(['--no-map-repo']);
  try {
    await up();
    assert.equal((await get(PORT, '/maps/list')).status, 404);
    assert.match((await get(PORT, '/config.js')).body.toString(), /"maps":false/);
  } finally { await stopRelay(relay); }
});
