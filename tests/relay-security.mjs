// Security checks for server/relay.mjs with raw sockets and http (no browser, no npm packages).
// Spawns the relay on port 8797 (a fake master list on 8798) and checks that hostile input
// neither crashes it nor gets past its rules:
//   - room messages whose fields are objects like {"toString":1}, and signal data nested too
//     deep for JSON.stringify (both used to end the process)
//   - a master list with bad ports, null entries and object fields (used to end the process)
//   - path traversal in the static server, and "//dir" redirects
//   - direct join spraying one host's ports (now capped per host)
// Usage: node tests/relay-security.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8797, MASTER_PORT = 8798;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// ---- a hostile master list ----
const master = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify([
    null, 5, 'x',
    { identifier: 'aos://16777343:99999', name: 'bad port' },
    { identifier: 'aos://16777343:0', name: 'port 0' },
    { identifier: { toString: 1 }, name: 'object id' },
    { identifier: 'aos://16843009:32887', name: { toString: 1 }, players_current: { valueOf: 1 }, map: [1, 2] },
  ]));
});
await new Promise((r) => master.listen(MASTER_PORT, '127.0.0.1', r));

// ---- the relay ----
const relay = spawn(process.execPath, [path.join(ROOT, 'server', 'relay.mjs'), '--port', String(PORT), '--host', '127.0.0.1',
  '--open', '--allow-private', '--master', `http://127.0.0.1:${MASTER_PORT}/list.json`, '--poll', '1'],
{ windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
relay.stdout.on('data', (d) => { out += d; });
relay.stderr.on('data', (d) => { out += d; });
let exited = null;
relay.on('exit', (code) => { exited = code; });

function get(p) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method: 'GET', headers: { Origin: `http://127.0.0.1:${PORT}` } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.end();
  });
}
const alive = async () => exited === null && (await get('/health')).body === 'ok';

for (let i = 0; i < 50 && (await get('/health')).status !== 200; i++) await sleep(100);
check(await alive(), 'relay started');

// ---- minimal WebSocket client ----
function ws(p) {
  return new Promise((resolve, reject) => {
    const s = net.connect(PORT, '127.0.0.1');
    const key = crypto.randomBytes(16).toString('base64');
    let buf = Buffer.alloc(0), open = false;
    const c = { msgs: [], closed: false, s,
      send(data, op = typeof data === 'string' ? 1 : 2) {
        const payload = Buffer.from(data);
        const len = payload.length;
        const head = len < 126 ? Buffer.from([0x80 | op, 0x80 | len]) : Buffer.from([0x80 | op, 0x80 | 126, len >> 8, len & 255]);
        const mask = crypto.randomBytes(4);
        const body = Buffer.from(payload);
        for (let i = 0; i < len; i++) body[i] ^= mask[i & 3];
        s.write(Buffer.concat([head, mask, body]));
      } };
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!open) {
        const e = buf.indexOf('\r\n\r\n');
        if (e < 0) return;
        if (!/^HTTP\/1\.1 101/.test(buf.toString('latin1', 0, e))) { reject(new Error(buf.toString('latin1', 0, e))); return; }
        open = true; buf = buf.subarray(e + 4); resolve(c);
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f, p = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); p = 4; }
        if (buf.length < p + len) return;
        const op = buf[0] & 0x0f, payload = buf.subarray(p, p + len);
        buf = buf.subarray(p + len);
        if (op === 1) c.msgs.push(JSON.parse(payload.toString()));
        else if (op === 2) c.msgs.push(payload);
        else if (op === 8) c.closed = true;
      }
    });
    s.on('close', () => { c.closed = true; });
    s.on('error', () => { c.closed = true; });
    s.write(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nOrigin: http://127.0.0.1:${PORT}\r\nUpgrade: websocket\r\n`
      + `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  });
}

// ---- rooms: object fields ----
{
  const h = await ws('/room');
  h.send(JSON.stringify({ t: 'host', info: { name: { toString: 1 }, players: { valueOf: 1 } } }));
  await sleep(300);
  check(await alive(), 'room host with {"toString":1} info: relay still up');
  check(h.msgs.some((m) => m.t === 'hosted'), 'room still hosted (bad fields dropped)');
  const code = h.msgs.find((m) => m.t === 'hosted')?.code;
  const j0 = await ws('/room');
  j0.send(JSON.stringify({ t: 'join', code: { toString: 1 } }));
  await sleep(200);
  check(await alive(), 'join with object code: relay still up');
  const j = await ws('/room');
  j.send(JSON.stringify({ t: 'join', code }));
  await sleep(200);
  check(j.msgs.some((m) => m.t === 'joined'), 'joiner joined');
  h.send(JSON.stringify({ t: 'signal', to: { toString: 1 }, data: 1 }));
  h.send(JSON.stringify({ t: 'kick', to: { valueOf: 1 } }));
  await sleep(200);
  check(await alive(), 'signal/kick with object "to": relay still up');
  // signal data nested deeper than JSON.stringify can go (16 KB message limit)
  const deep = '{"t":"signal","data":' + '['.repeat(8000) + ']'.repeat(8000) + '}';
  j.send(deep);
  await sleep(300);
  check(await alive(), 'deeply nested signal data: relay still up');
  check(j.closed && !h.closed, 'only the sender was closed');
  for (const c of [h, j, j0]) c.s.destroy();
}

// ---- rooms: guessing codes ----
{
  const g = await ws('/room');
  let busy = false;
  for (let i = 0; i < 40 && !busy; i++) {
    const g2 = i === 0 ? g : await ws('/room');
    g2.send(JSON.stringify({ t: 'join', code: 'QQQ' + 'ABCDEFGHJKLMNPQRSTUVWXYZ'[i % 24] }));
    await sleep(30);
    busy = g2.msgs.some((m) => m.error === 'busy');
    g2.s.destroy();
  }
  check(busy, 'wrong room codes limited per address');
}

// ---- master list ----
await sleep(2500);   // a few polls of the hostile list
check(await alive(), 'hostile master list (bad ports, nulls, object fields): relay still up');
const list = JSON.parse((await get('/servers')).body);
check(list.servers.every((s) => !/:(0|99999)$/.test(s.addr)), 'bad-port entries dropped');

// ---- static files ----
for (const p of ['/..%2fserver%2frelay.mjs', '/%2e%2e/server/relay.mjs', '/..%5cserver%5crelay.mjs', '/%2e%2e%5c%2e%2e%5cWindows%5cwin.ini',
  '/C:%5cWindows%5cwin.ini', '/%5c%5c127.0.0.1%5cc$%5cWindows%5cwin.ini', '/index.html%00.png', '/../server/relay.mjs']) {
  const r = await get(p);
  check(r.status === 404 || r.status === 400, `static ${p} -> ${r.status}`);
}
{
  const r = await get('//game');
  check(r.status !== 301 || r.headers.location === '/game/', `//game redirect stays on this host (${r.status} ${r.headers.location || ''})`);
}

// ---- direct join: spraying one host's ports ----
{
  const sinks = [];
  let got = 0;
  for (let i = 0; i < 5; i++) {
    const u = dgram.createSocket('udp4');
    u.on('message', () => { got++; });
    await new Promise((r) => u.bind(0, '127.0.0.1', r));
    sinks.push(u);
  }
  const c = await ws('/relay');
  for (const u of sinks) {
    const addr = Buffer.from(`127.0.0.1:${u.address().port}`, 'latin1');
    for (let i = 0; i < 40; i++) c.send(Buffer.concat([Buffer.from([addr.length]), addr, Buffer.from('x')]));
  }
  await sleep(800);
  check(got === 96, `unanswered host gets 96 packets a minute over all its ports (got ${got}; 5 ports x 32 before)`);
  c.s.destroy();
  for (const u of sinks) u.close();
}

check(await alive(), 'relay still up at the end');
relay.kill();
master.close();
if (failed) { console.log(`\n${failed} failed. Relay log:\n${out}`); process.exit(1); }
console.log('\nall passed');
