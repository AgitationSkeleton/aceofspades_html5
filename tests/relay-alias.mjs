// The relay with a pin and a public name for it (--alias), as a locked deployment runs it, while
// it polls a slow master list: a game's packets to the public name must never be refused. (Each
// poll used to empty the names it may look up until the master list came back, which kicked
// players with "Server not allowed" within a minute of joining.)
// Usage: node tests/relay-alias.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8799, MASTER_PORT = 8800;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// a master list that takes its time
const master = http.createServer((req, res) => {
  setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); }, 700);
});
await new Promise((r) => master.listen(MASTER_PORT, '127.0.0.1', r));

// "the game server": echoes every datagram
const game = dgram.createSocket('udp4');
game.on('message', (m, r) => game.send(m, r.port, r.address));
await new Promise((r) => game.bind(0, '127.0.0.1', r));
const UDP = game.address().port;

const relay = spawn(process.execPath, [path.join(ROOT, 'server', 'relay.mjs'), '--port', String(PORT), '--host', '127.0.0.1',
  '--pin', `127.0.0.1:${UDP}`, '--alias', `localhost:${UDP}`, '--only-pins',
  '--master', `http://127.0.0.1:${MASTER_PORT}/list.json`, '--poll', '1'],
{ windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
relay.stdout.on('data', (d) => { out += d; });
relay.stderr.on('data', (d) => { out += d; });

function get(p) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.end();
  });
}
for (let i = 0; i < 50 && (await get('/health')).status !== 200; i++) await sleep(100);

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

const c = await ws('/relay');
const name = Buffer.from(`localhost:${UDP}`);
const t0 = Date.now();
let sent = 0;
while (Date.now() - t0 < 4500) {                       // several polls, each waiting on the master
  c.send(Buffer.concat([Buffer.from([name.length]), name, Buffer.from('ping' + sent++)]));
  await sleep(15);
}
await sleep(300);
const denied = c.msgs.filter((m) => Buffer.isBuffer(m) && m[0] === 0 && m.toString().includes('denied'));
const echoes = c.msgs.filter((m) => Buffer.isBuffer(m) && m[0] === name.length);
check(denied.length === 0, `no packet to the public name refused during polls (${denied.length} refused of ${sent})`);
check(echoes.length > sent * 0.9, `the game server answered (${echoes.length}/${sent})`);
check(!/refused a join/.test(out), 'the relay logged no refusal');
c.s.destroy();
relay.kill();
master.close();
game.close();
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
