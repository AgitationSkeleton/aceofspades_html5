// The relay's own online rooms and high scores (when it keeps them: not with --no-lobby or
// --lobby-url). relay.mjs loads this only then; a relay that sends pages to another lobby
// server, such as the Cloudflare Worker in server/worker, never runs it.
// The rooms, list and scores themselves are lobby-core.mjs; this is the Node wrapper: HTTP
// routes, the room WebSocket, and scores kept in a JSON file (--scores-file).

import crypto from 'node:crypto';
import fs from 'node:fs';
import { Room, LobbyList, Scores, isCode, newCode as newLobbyCode } from './lobby-core.mjs';

// opt, log, clientIp, originOk and Conn come from relay.mjs
export function createLobby({ opt, log, clientIp, originOk, Conn }) {
  const lobbyRooms = new Map();     // code -> Room
  const lobbyList = new LobbyList();
  const scoresSecret = crypto.randomBytes(32);   // (tokens last until a restart)
  let scoreRows = null, scoreSaveTimer = 0;
  const scores = new Scores({
    rand: () => crypto.randomInt(1 << 30) / (1 << 30),
    sign: async (text) => crypto.createHmac('sha256', scoresSecret).update(text).digest('hex').slice(0, 32),
    store: {
      load() {
        if (!scoreRows) { try { scoreRows = JSON.parse(fs.readFileSync(opt.scoresFile, 'utf8')); } catch (e) { scoreRows = []; } }
        if (!Array.isArray(scoreRows)) scoreRows = [];
        return scoreRows;
      },
      rows(since) { return this.load().filter((r) => r && r.t >= since); },
      add(row) {
        const rows = this.load();
        rows.push(row);
        while (rows.length > 20000) rows.shift();
        if (!opt.scoresFile || scoreSaveTimer) return;
        scoreSaveTimer = setTimeout(() => {
          scoreSaveTimer = 0;
          const tmp = opt.scoresFile + '.tmp';
          try { fs.writeFileSync(tmp, JSON.stringify(scoreRows)); fs.renameSync(tmp, opt.scoresFile); } catch (e) { log('scores not saved:', e.message); }
        }, 2000);
      },
    },
  });
  // The JSON body (null: not JSON; TOO_BIG: over max bytes, and the rest is not read)
  const TOO_BIG = Symbol('too big');
  function readJson(req, max = 4096) {
    return new Promise((resolve) => {
      let n = 0; const parts = [];
      if (Number(req.headers['content-length']) > max) { req.pause(); resolve(TOO_BIG); return; }
      req.on('data', (d) => { n += d.length; if (n > max) { req.removeAllListeners('data'); req.pause(); resolve(TOO_BIG); } else parts.push(d); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { resolve(null); } });
      req.on('error', () => resolve(null));
    });
  }
  async function lobbyHttp(req, res, urlPath, headers) {
    const send = (status, data) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    // a body over the limit: say so, and drop the connection (its unread rest)
    const readBody = async () => {
      const b = await readJson(req);
      if (b !== TOO_BIG) return b;
      res.setHeader('Connection', 'close');
      res.on('finish', () => req.destroy());
      send(413, { error: 'body' });
      return TOO_BIG;
    };
    const ip = clientIp(req);
    // writes only from pages allowed here (a page on another site cannot make rooms or scores)
    if (req.method === 'POST' && !originOk(req.headers.origin, req)) return send(403, { error: 'origin' });
    try {
      if (req.method === 'GET' && urlPath === '/lobby/list') {
        const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
        return send(200, { now: Date.now(), rooms: lobbyList.list(q) });
      }
      if (req.method === 'POST' && urlPath === '/lobby/rooms') {
        const body = await readBody();
        if (body === TOO_BIG) return;
        if (!body) return send(400, { error: 'body' });
        if (lobbyRooms.size >= opt.lobbyMax || !lobbyList.allowMake(ip)) return send(429, { error: 'busy' });
        const code = newLobbyCode((c) => lobbyRooms.has(c), () => crypto.randomInt(1 << 30) / (1 << 30));
        if (!code) return send(503, { error: 'busy' });
        const hostKey = crypto.randomBytes(12).toString('hex');
        const room = new Room(code, { hostKey, name: body.name, rand: () => crypto.randomInt(1 << 30) / (1 << 30), onChange: (r) => { if (lobbyRooms.get(r.code) === r) lobbyList.update(r.code, r.entry(), true); } });
        room.conns = new Set();
        lobbyRooms.set(code, room);
        lobbyList.open(code, ip);
        log(`lobby ${code} made from ${ip}`);
        return send(200, { code, hostKey });
      }
      if (req.method === 'POST' && urlPath === '/scores/start') { const b = await readBody(); if (b === TOO_BIG) return; const r = await scores.start(ip, b); return send(r.status, r.data); }
      if (req.method === 'POST' && urlPath === '/scores') { const b = await readBody(); if (b === TOO_BIG) return; const r = await scores.submit(ip, b); return send(r.status, r.data); }
      if (req.method === 'GET' && urlPath === '/scores') {
        const u = new URL(req.url, 'http://x').searchParams;
        const r = await scores.table(u.get('period') === 'week' ? 'week' : 'all', u.get('mode') || 'all');
        return send(r.status, r.data);
      }
    } catch (e) { log('lobby request failed:', e.message); return send(500, { error: 'server' }); }
    send(404, { error: 'not found' });
  }
  setInterval(() => {
    for (const [code, room] of lobbyRooms) {
      // (a throw in a timer would end the process, and every game with it)
      try {
        if (!room.sweep()) { lobbyRooms.delete(code); room.dispose(); lobbyList.update(code, null, false); for (const c of room.conns) c.close(1000); log(`lobby ${code} closed`); }
        else lobbyList.update(code, room.entry(), true);
      } catch (e) { log(`lobby ${code} sweep failed:`, e.message); lobbyRooms.delete(code); room.dispose(); lobbyList.update(code, null, false); for (const c of room.conns) c.close(1011); }
    }
  }, 5000).unref();

  class LobbyConn extends Conn {
    constructor(socket, ip, code) {
      super(socket, ip, { udp: false, maxFrame: 8192 });
      this.lobby = lobbyRooms.get(code) || null;
      if (!this.lobby) { this.sendFrame(0x1, Buffer.from(JSON.stringify({ t: 'error', reason: 'noroom' }))); setTimeout(() => this.close(4005), 50); return; }
      this.st = this.lobby.attach({ send: (o) => this.sendFrame(0x1, Buffer.from(JSON.stringify(o))), close: (c) => this.close(c), ip });
      if (!this.st) { this.lobby = null; this.sendFrame(0x1, Buffer.from(JSON.stringify({ t: 'error', reason: 'busy' }))); setTimeout(() => this.close(1013), 50); return; }
      this.lobby.conns.add(this);
      this.helloTimer = setTimeout(() => { if (!this.st.member) this.close(4008); }, 10000);
    }
    message(msg, text) {
      if (!text || !this.lobby || !this.rateOk(msg.length)) return;
      let o;
      try { o = JSON.parse(msg.toString('utf8')); } catch (e) { return; }
      this.lobby.message(this.st, o);
    }
    left() {
      clearTimeout(this.helloTimer);
      if (!this.lobby) return;
      this.lobby.conns.delete(this);
      this.lobby.detach(this.st);
    }
  }

  return {
    isCode,
    http: lobbyHttp,
    conn: (socket, ip, code) => new LobbyConn(socket, ip, code),
  };
}
