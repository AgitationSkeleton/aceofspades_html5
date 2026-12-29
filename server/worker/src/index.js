// The lobby + score server as a Cloudflare Worker: the routes of server/lobby-core.mjs.
//   Lobby (one Durable Object, "global"): the master list, room making limits, high scores (SQLite).
//   LobbyRoom (a Durable Object per room code): the room's members and their WebSockets.
// Game traffic never comes here: the host's browser runs the game, and players reach it device to
// device (or through the relay's /room when that cannot connect).

import { Room, LobbyList, Scores, isCode, newCode, ipKey } from '../../lobby-core.mjs';
import { nameOk } from './names.js';

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
// (IPv6 by its /64: one host usually has a whole /64 to pick addresses from)
const clientIp = (req) => ipKey(req.headers.get('CF-Connecting-IP') || '?');
const MAX_BODY = 4096;
const MAX_ROOMS = 500;
// A request body, at most max bytes (null: longer, or unreadable). Read here, in the stateless
// Worker, so a huge POST never reaches the one global Lobby object's memory.
async function readBody(req, max = MAX_BODY) {
  const len = req.headers.get('Content-Length');
  if (len !== null && !(Number(len) <= max)) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const parts = [];
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) { reader.cancel().catch(() => {}); return null; }
      parts.push(value);
    }
  } catch (e) { return null; }
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(all); } catch (e) { return null; }
}

function originOk(origin, env) {
  if (!origin) return false;
  return String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).some((o) => {
    if (o.endsWith(':*')) return origin.startsWith(o.slice(0, -1)) && /^\d+$/.test(origin.slice(o.length - 1));
    return origin === o;
  });
}
function cors(req, env) {
  const o = req.headers.get('Origin');
  return o && originOk(o, env) ? { 'Access-Control-Allow-Origin': o, Vary: 'Origin' } : {};
}
const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

// ---- Discord: rooms opening and starting, and high scores, posted to a webhook ----
// The webhook URL is a Worker secret (wrangler secret put DISCORD_WEBHOOK), never in the repo; no
// secret, no posts. Names come from players: markdown, links and mentions are taken out, and the
// post allows no mentions at all. At most 20 posts a minute, so a flood of rooms cannot spam.
const MODE_NAMES = { ctf: 'Capture the flag', tdm: 'Team deathmatch', dm: 'Free-for-all', babel: 'Babel', creative: 'Creative' };
const plain = (v, max = 32) => String(v ?? '').replace(/https?:\/\/|www\.|discord\.gg/gi, '').replace(/[\\`*_~|>#@<:[\]()\n\r]/g, '').trim().slice(0, max) || '?';
class Discord {
  constructor(env) { this.env = env; this.sent = []; }
  post(text) {
    const url = this.env.DISCORD_WEBHOOK;
    if (!url) return;
    const now = Date.now();
    this.sent = this.sent.filter((t) => now - t < 60000);
    if (this.sent.length >= 20) return;
    this.sent.push(now);
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } }) })
      .catch(() => {});
  }
  site() { return String(this.env.SITE_URL || '').replace(/\/+$/, ''); }
  room(e, started) {
    const mode = MODE_NAMES[e.mode] || plain(e.mode);
    const teams = e.teamCount > 2 && (e.mode === 'ctf' || e.mode === 'tdm') ? `, ${e.teamCount} teams` : '';
    const who = `${e.players | 0} ${e.players === 1 ? 'player' : 'players'}${e.bots ? ` + ${e.bots | 0} bots` : ''}, max ${e.maxPlayers | 0}`;
    const lock = e.access === 'password' ? ' (password)' : '';
    const join = this.site() ? ` Join: <${this.site()}/?join=${e.code}>` : '';
    this.post(started
      ? `**Room ${e.code}** "${plain(e.name, 40)}" started: ${mode}${teams} on ${plain(e.map)}, ${who}.${lock}${join}`
      : `**Room ${e.code}** "${plain(e.name, 40)}" opened by ${plain(e.hostName)}: ${mode}${teams} on ${plain(e.map)}, ${who}.${lock}${join}`);
  }
  score(r) {
    const m = Math.floor(r.secs / 60), sec = r.secs % 60;
    this.post(`High score: **${plain(r.name)}** ${r.kills} kills, ${r.deaths} deaths in ${MODE_NAMES[r.mode] || plain(r.mode)}`
      + ` (${r.win ? 'won, ' : ''}${m}m ${String(sec).padStart(2, '0')}s${r.bots ? `, ${r.bots} bots` : ''})`);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    const h = cors(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...h, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' } });
    if (p === '/health') return new Response('ok', { headers: h });
    // writes only from the allowed pages. (No Origin at all is let through: a browser always sends one
    // on these requests, so only another site's page is kept out, and the desktop app's requests go
    // through Electron's own network stack, client/main.js protocol.handle, which leaves it out.)
    const origin = req.headers.get('Origin');
    if (req.method === 'POST' && origin !== null && !originOk(origin, env)) return json({ error: 'origin' }, 403, h);
    const ws = /^\/lobby\/rooms\/([A-Z0-9]{1,8})\/ws$/.exec(p);
    if (ws) {
      if (String(req.headers.get('Upgrade')).toLowerCase() !== 'websocket') return json({ error: 'websocket' }, 426, h);
      if (!originOk(req.headers.get('Origin'), env)) return json({ error: 'origin' }, 403, h);
      // only well-formed codes reach a room object (each name is a Durable Object of its own)
      if (!isCode(ws[1])) return json({ error: 'not found' }, 404, h);
      return env.ROOM.get(env.ROOM.idFromName(ws[1])).fetch(req);
    }
    if ((p === '/lobby/list' || p === '/scores') && req.method === 'GET') {
      const r = await env.LOBBY.get(env.LOBBY.idFromName('global')).fetch(new Request(url.toString(), { method: 'GET', headers: { 'CF-Connecting-IP': req.headers.get('CF-Connecting-IP') || '' } }));
      return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...h } });
    }
    if ((p === '/lobby/rooms' || p === '/scores' || p === '/scores/start') && req.method === 'POST') {
      const body = await readBody(req);
      if (body === null) return json({ error: 'body' }, 413, h);
      const r = await env.LOBBY.get(env.LOBBY.idFromName('global')).fetch(new Request(url.toString(), { method: 'POST', body, headers: { 'CF-Connecting-IP': req.headers.get('CF-Connecting-IP') || '' } }));
      return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...h } });
    }
    return json({ error: 'not found' }, 404, h);
  },
};

// ---- the master list and scores ----
export class Lobby {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS scores (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, mode TEXT,
      kills INTEGER, deaths INTEGER, win INTEGER, secs INTEGER, bots INTEGER, t INTEGER)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS scores_t ON scores (t)');
    // used score tokens, kept here so a restart of this object does not let one be used again
    this.sql.exec('CREATE TABLE IF NOT EXISTS used (nonce TEXT PRIMARY KEY, t INTEGER)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS used_t ON used (t)');
    // addresses that sent a name the rules refuse (names.js), until when (lobby-core.mjs, IGNORE_MS)
    this.sql.exec('CREATE TABLE IF NOT EXISTS ignored (ip TEXT PRIMARY KEY, until INTEGER)');
    // what Discord was told of each room, kept here (not only in memory): a restart of this object
    // forgot it and posted the same room's start again and again
    this.sql.exec('CREATE TABLE IF NOT EXISTS posted (code TEXT PRIMARY KEY, opened INTEGER, started INTEGER, phase TEXT, t INTEGER)');
    this.list = new LobbyList();
    this.key = null;
    this.discord = new Discord(env);
    this.posted = new Map();   // room code -> {opened, startedAt}: what Discord was told
    const sql = this.sql, discord = this.discord;
    this.scores = new Scores({
      rand,
      sign: (text) => this.sign(text),
      nameOk: (name) => nameOk(env, name),
      store: {
        ignored(ip, now) {
          sql.exec('DELETE FROM ignored WHERE until < ?', now);
          return sql.exec('SELECT 1 FROM ignored WHERE ip = ?', String(ip)).toArray().length > 0;
        },
        ignore(ip, until) {
          sql.exec('INSERT OR REPLACE INTO ignored (ip, until) VALUES (?, ?)', String(ip), until);
          discord.post('Name refused (high score): its address is ignored for 20 days');
        },
        add(r, nonce) {
          sql.exec('INSERT INTO scores (name, mode, kills, deaths, win, secs, bots, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', r.name, r.mode, r.kills, r.deaths, r.win, r.secs, r.bots, r.t);
          sql.exec('DELETE FROM scores WHERE id <= (SELECT MAX(id) FROM scores) - 50000');
          discord.score(r);
          if (nonce) {
            sql.exec('INSERT OR IGNORE INTO used (nonce, t) VALUES (?, ?)', String(nonce), r.t);
            sql.exec('DELETE FROM used WHERE t < ?', r.t - 86400000);
          }
        },
        used(nonce) { return sql.exec('SELECT 1 FROM used WHERE nonce = ?', String(nonce)).toArray().length > 0; },
        rows(since) { return sql.exec('SELECT name, mode, kills, deaths, win, secs, bots, t FROM scores WHERE t >= ?', since).toArray(); },
      },
    });
  }
  // the signing key for score tokens: made once, kept in this object's storage
  async sign(text) {
    if (!this.key) {
      let raw = await this.state.storage.get('scoreKey');
      if (!raw) { raw = [...crypto.getRandomValues(new Uint8Array(32))]; await this.state.storage.put('scoreKey', raw); }
      this.key = await crypto.subtle.importKey('raw', new Uint8Array(raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    }
    const sig = await crypto.subtle.sign('HMAC', this.key, new TextEncoder().encode(text));
    return [...new Uint8Array(sig)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // a listed room (public or password; never invite only) is posted once when it opens, and when a
  // game starts in it (at most once in 10 minutes)
  tellDiscord(code) {
    const e = this.list.rooms.get(code)?.entry;
    if (!e) { if (!this.list.rooms.has(code)) this.posted.delete(code); return; }
    let was = this.posted.get(code);
    if (!was) {
      const row = this.sql.exec('SELECT opened, started, phase FROM posted WHERE code = ?', code).toArray()[0];
      was = row ? { opened: !!row.opened, startedAt: Number(row.started) || 0, phase: String(row.phase || '') } : { opened: false, startedAt: 0, phase: '' };
    }
    const before = JSON.stringify(was);
    const starting = e.phase === 'playing' && was.phase !== 'playing' && Date.now() - was.startedAt > 600000;
    // (the opening is told once the host has had 20 s to set the room up, or with the first start)
    if (!was.opened && (starting || Date.now() - (e.created || 0) >= 20000)) { was.opened = true; if (!starting) this.discord.room(e, false); }
    if (starting) { was.startedAt = Date.now(); this.discord.room(e, true); }
    was.phase = e.phase;
    this.posted.set(code, was);
    if (JSON.stringify(was) !== before) {
      const now = Date.now();
      this.sql.exec('INSERT OR REPLACE INTO posted (code, opened, started, phase, t) VALUES (?, ?, ?, ?, ?)', code, was.opened ? 1 : 0, was.startedAt, was.phase, now);
      this.sql.exec('DELETE FROM posted WHERE t < ?', now - 7 * 24 * 3600 * 1000);   // (a week is plenty)
    }
    if (this.posted.size > 2000) for (const c of this.posted.keys()) { if (!this.list.rooms.has(c)) this.posted.delete(c); }
  }
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const ip = clientIp(req);
    const body = async () => { try { const t = await readBody(req); return t === null ? null : JSON.parse(t || '{}'); } catch (e) { return null; } };
    if (p === '/lobby/list' && req.method === 'GET') return json({ now: Date.now(), rooms: this.list.list(url.searchParams.get('q') || '') });
    if (p === '/lobby/rooms' && req.method === 'POST') {
      const b = await body();
      if (!b) return json({ error: 'body' }, 400);
      if (this.list.count() >= MAX_ROOMS || !this.list.allowMake(ip)) return json({ error: 'busy' }, 429);
      const code = newCode((c) => this.list.rooms.has(c), rand);
      if (!code) return json({ error: 'busy' }, 503);
      const hostKey = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
      this.list.open(code, ip);   // (before the await: the code is taken, and counts for ip)
      const r = await this.env.ROOM.get(this.env.ROOM.idFromName(code)).fetch('https://room/init', { method: 'POST', body: JSON.stringify({ code, hostKey, name: typeof b.name === 'string' ? b.name.slice(0, 200) : '' }) });
      if (!r.ok) { this.list.update(code, null, false); return json({ error: 'busy' }, 503); }
      return json({ code, hostKey });
    }
    if (p === '/lobby/update' && req.method === 'POST') {   // (from a LobbyRoom)
      const b = await body();
      if (b && isCode(b.code)) {
        this.list.update(b.code, b.entry || null, !!b.alive);
        this.tellDiscord(b.code);
      }
      return json({ ok: true });
    }
    if (p === '/scores/start' && req.method === 'POST') { const r = await this.scores.start(ip, await body()); return json(r.data, r.status); }
    if (p === '/scores' && req.method === 'POST') { const r = await this.scores.submit(ip, await body()); return json(r.data, r.status); }
    if (p === '/scores' && req.method === 'GET') {
      const r = await this.scores.table(url.searchParams.get('period') === 'week' ? 'week' : 'all', url.searchParams.get('mode') || 'all');
      return json(r.data, r.status);
    }
    return json({ error: 'not found' }, 404);
  }
}

// ---- one room ----
export class LobbyRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.room = null;
    this.timer = 0;
    this.pushAt = 0;
    this.pushTimer = 0;
  }
  lobby() { return this.env.LOBBY.get(this.env.LOBBY.idFromName('global')); }
  push() {
    // the list hears about changes at most once a second
    if (this.pushTimer) return;
    const wait = Math.max(0, 1000 - (Date.now() - this.pushAt));
    this.pushTimer = setTimeout(() => {
      this.pushTimer = 0;
      this.pushAt = Date.now();
      const entry = this.room ? this.room.entry() : null;
      this.state.waitUntil(this.lobby().fetch('https://lobby/lobby/update', { method: 'POST', body: JSON.stringify({ code: this.code, entry, alive: !!this.room }) }).catch(() => {}));
    }, wait);
  }
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/init' && req.method === 'POST') {
      const b = await req.json();
      if (this.room) return json({ error: 'taken' }, 409);
      if (this.timer) clearInterval(this.timer);
      this.code = b.code;
      this.room = new Room(b.code, { hostKey: b.hostKey, name: b.name, rand, onChange: () => this.push() });
      this.timer = setInterval(() => this.sweep(), 5000);
      return json({ ok: true });
    }
    // a WebSocket for this room
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const send = (o) => { try { server.send(JSON.stringify(o)); } catch (e) { /* closed */ } };
    // (closing it is leaving: the room is told now, not when, or if, the other side answers)
    let gone = () => {};
    const close = (code, why) => { try { server.close(code, why || ''); } catch (e) { /* closed */ } gone(); };
    if (!this.room) { send({ t: 'error', reason: 'noroom' }); close(4005, 'no room'); return new Response(null, { status: 101, webSocket: client }); }
    const room = this.room;
    let done = false;
    const st = room.attach({ send, close, ip: clientIp(req) });
    if (!st) { send({ t: 'error', reason: 'busy' }); close(1013, 'busy'); return new Response(null, { status: 101, webSocket: client }); }
    gone = () => { if (done) return; done = true; clearTimeout(hello); room.detach(st); };
    const hello = setTimeout(() => { if (!st.member) close(4008, 'no hello'); }, 10000);
    let bytes = 0, at = Date.now();
    server.addEventListener('message', (ev) => {
      if (done || typeof ev.data !== 'string' || ev.data.length > 8192) return;
      const now = Date.now();
      if (now - at > 1000) { bytes = 0; at = now; }
      if ((bytes += ev.data.length) > 32768) { close(1008, 'too much'); return; }
      let o;
      try { o = JSON.parse(ev.data); } catch (e) { return; }
      // (st belongs to the room it was attached to: not to a newer room under the same code)
      try { if (this.room === room) room.message(st, o); } catch (e) { close(1011, 'error'); }
    });
    server.addEventListener('close', () => gone());
    server.addEventListener('error', () => gone());
    return new Response(null, { status: 101, webSocket: client });
  }
  sweep() {
    if (!this.room) return;
    if (!this.room.sweep()) {
      clearInterval(this.timer);
      this.timer = 0;
      this.room.dispose();
      this.room = null;
      this.push();
      return;
    }
    if (Date.now() - this.pushAt > 15000) this.push();
  }
}
