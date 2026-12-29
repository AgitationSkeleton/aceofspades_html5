#!/usr/bin/env node
// Ace of Spades HTML5: game page server + WebSocket-to-UDP relay, in one file.
// Browsers cannot send UDP, so the game (ENet compiled to WebAssembly, deps/enet/web.c) sends
// its datagrams over a WebSocket to this relay, which forwards them to real AoS servers.
// Node 18+, no npm packages. Adapted from ShareDoom's Chocolate Doom relay.
//
//   node server/relay.mjs [options]        (--help for options)
//
// One process serves everything: the static site (--static, default ./dist), the relay on
// the same port (WebSocket at /relay), and the server list. Every WebSocket gets its own UDP
// socket, so a game server sees one ordinary client per browser player.
//
// Frames (binary WebSocket messages, both ways):
//   [n: u8][address: n bytes ASCII "host:port"][UDP payload]
//   Browser -> relay: send the payload there. Relay -> browser: a packet from there, addressed
//   as the browser wrote it. n = 0: control message from the relay, JSON text:
//   {"error":"denied"|"rate"|"size"|"resolve", "addr":"host:port"}.
//
// HTTP: GET /servers -> { now, servers: [ { addr, aos, name, map, mode, players, max, country,
//         ping, pinned } ] }   (the Build and Shoot master list, pinged from the relay)
//       GET /rooms   -> { now, rooms: [ { code, name, map, mode, players, max } ] }  (LAN games
//                       hosted from the asker's own address; WebSocket /room, see below)
//       GET /health  -> "ok"
//       GET /maps/... -> the map repository browser's cached view of https://aos.party (maprepo.mjs),
//                       unless --no-map-repo
//       /lobby/... and /scores...: online lobbies and high scores (lobby-node.mjs), unless
//                       --no-lobby; --lobby-url sends pages to another lobby server instead
//       anything else: a file from --static
//
// Destinations: by default the servers on the master list, plus direct join to any public IPv4
// host, which gets only UNVERIFIED_MAX packets a minute from all browsers together until it
// answers, so the relay cannot be used to flood something that is not a game server.
// Every relay player reaches a server from the relay's one IP address, so a server that bans
// that address shuts out everyone on the relay. --only-pins keeps the relay to its own
// server(s): only the pins and --allow can be joined, and the page served from here then shows
// one "Connect to <label>" button and no relay setting (see siteConfig()).

import http from 'node:http';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---- options ---------------------------------------------------------------------------------
const DEFAULTS = {
  port: 8791,
  host: '0.0.0.0',
  static: path.join(HERE, '..', 'dist'),
  master: 'https://services.buildandshoot.com/serverlist.json',   // https: the list decides what can be joined
  poll: 60,
  allow: [],
  list: true,
  open: true,
  allowPrivate: false,
  pin: [],
  alias: [],
  gameConfig: '',
  pinName: [],
  label: '',
  origins: ['http://localhost:*', 'http://127.0.0.1:*', 'https://localhost', 'https://localhost:*'],
  maxConns: 200,
  maxPerIp: 12,          // splitscreen: up to 4 players from one browser
  idle: 120,
  pps: 400,              // the game sends orientation up to 120 times a second, plus input
  bps: 200000,
  trustProxy: false,
  verbose: false,
  lobby: true,
  lobbyUrl: '',
  lobbyMax: 50,
  scoresFile: path.join(HERE, 'scores.json'),
  mapRepo: 'https://aos.party',
};
const MAX_PACKET = 1500;
const MASTER_MAX = 4 << 20;   // bytes of master list read at most

function parseArgs(argv) {
  const o = structuredClone(DEFAULTS);
  const list = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);
  const env = process.env;
  if (env.RELAY_PORT) o.port = Number(env.RELAY_PORT);
  if (env.RELAY_ORIGINS) o.origins.push(...list(env.RELAY_ORIGINS));
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    switch (a) {
      case '--port': o.port = Number(v()); break;
      case '--host': o.host = v(); break;
      case '--static': o.static = path.resolve(v()); break;
      case '--no-static': o.static = ''; break;
      case '--master': o.master = v(); break;
      case '--no-master': o.master = ''; break;
      case '--poll': o.poll = Number(v()); break;
      case '--allow': o.allow.push(...list(v())); break;
      case '--list': o.list = true; o.open = false; break;
      case '--open': o.list = o.open = true; break;
      case '--no-open': o.open = false; break;
      case '--only-pins': o.list = o.open = false; break;
      case '--allow-private': o.allowPrivate = true; break;
      case '--pin': o.pin.push(...list(v())); break;
      case '--pin-name': o.pinName.push(v()); break;
      case '--label': o.label = v(); break;
      case '--alias': o.alias.push(...list(v())); break;
      case '--game-config': o.gameConfig = path.resolve(v()); break;
      case '--no-pin': o.pin = []; o.pinName = []; break;
      case '--origins': o.origins = list(v()); break;
      case '--add-origin': o.origins.push(...list(v())); break;
      case '--max-conns': o.maxConns = Number(v()); break;
      case '--max-per-ip': o.maxPerIp = Number(v()); break;
      case '--idle': o.idle = Number(v()); break;
      case '--pps': o.pps = Number(v()); break;
      case '--bps': o.bps = Number(v()); break;
      case '--trust-proxy': o.trustProxy = true; break;
      case '--no-lobby': o.lobby = false; break;
      case '--lobby-url': o.lobbyUrl = v(); o.lobby = false; break;   // (pages use that server; none here)
      case '--lobby-max': o.lobbyMax = Number(v()); break;
      case '--scores-file': o.scoresFile = v() ? path.resolve(argv[i]) : ''; break;
      case '--map-repo': o.mapRepo = v(); break;   // (https://aos.party, or a loopback mock in tests)
      case '--no-map-repo': o.mapRepo = ''; break;
      case '--verbose': case '-v': o.verbose = true; break;
      case '--help': case '-h': console.log(HELP); process.exit(0); break;
      default: console.error(`unknown option ${a} (--help)`); process.exit(2);
    }
  }
  return o;
}

const HELP = `Ace of Spades HTML5 server: game pages + WebSocket <-> UDP relay
  --port N            HTTP/WebSocket port (default 8791; env RELAY_PORT)
  --host ADDR         listen address (default 0.0.0.0)
  --static DIR        site to serve (default ../dist next to this file); --no-static: relay only
  --master URL        server list JSON (default Build and Shoot's); --no-master: none
  --poll S            seconds between list refreshes (default 60)
  --allow H:P,...     extra destinations (private/LAN ones too)
                      By default the master-list servers and any public server can be joined:
  --no-lobby          no online lobbies or high scores here
  --lobby-url URL     pages use the lobby + score server at URL (e.g. a Cloudflare Worker)
  --lobby-max N       online lobbies at most (default 50)
  --scores-file F     where high scores are kept (default scores.json next to this file)
  --no-map-repo       no map repository browser (/maps/: a small cache of https://aos.party's
                      map list, thumbnails and .vxl files for the menu)
  --map-repo URL      its site: https://aos.party (default), or an http://127.0.0.1:PORT mock
  --only-pins         only the pinned and --allow servers; the page shows one button for the
                      first pin and no relay setting (a server that bans the relay's address
                      shuts out every relay player, so a relay is best kept to its own server)
  --list              the pins, --allow and the master list (no direct join to others)
  --open              also direct join to any public server (the default)
  --no-open           same as --list
  --label TEXT        name on the page's button with --only-pins ("Connect to TEXT"; default:
                      the first --pin-name, else the server's address)
  --allow-private     private/loopback destinations for direct join (LAN tests)
  --pin H:P,...       servers listed first, even when not on the master list
  --pin-name TEXT     servers whose name contains TEXT are listed first
  --no-pin            nothing pinned
  --alias H:P,...     other addresses of the first pin (its public name or IP), joined through
                      the pin; a master-list server matching --pin-name on a loopback/LAN pin's
                      port is one automatically
  --game-config FILE  the pinned piqueserver's config.toml: its [weapons] bans are passed to the
                      game, which then leaves banned guns off the weapon select screen
  --origins O,...     page origins allowed to use the relay besides the relay's own (* = any port)
  --add-origin O,...  more allowed origins; env RELAY_ORIGINS
  --max-conns N       total WebSockets (default 200)
  --max-per-ip N      WebSockets per client IP (default 12)
  --idle S            close after S seconds without a frame (default 120)
  --pps N / --bps N   per-connection packet / byte rate to servers (defaults 400 / 200000)
  --trust-proxy       client IP from CF-Connecting-IP / X-Forwarded-For, from loopback peers only
  --verbose           log every connection`;

const opt = parseArgs(process.argv.slice(2));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const debug = (...a) => { if (opt.verbose) log(...a); };

// ---- addresses -------------------------------------------------------------------------------
function splitAddr(s) {
  const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(String(s || '').trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1].toLowerCase(), port };
}

/** "aos://16777343:32887" -> "127.0.0.1:32887" */
function aosToAddr(id) {
  if (typeof id !== 'string') return null;   // (untrusted JSON: String() of {"toString":1} throws)
  const m = /^aos:\/\/(\d{1,10})(?::(\d{1,5}))?$/.exec(id.trim());
  if (!m) return null;
  const n = Number(m[1]) >>> 0, port = Number(m[2] || 32887);
  if (port < 1 || port > 65535) return null;   // a bad port made pingAll's send() throw: crash
  return `${n & 255}.${(n >>> 8) & 255}.${(n >>> 16) & 255}.${n >>> 24}:${port}`;
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
      || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  return true;
}

const DNS_MAX = 1000;
const dnsCache = new Map();
async function resolve(host) {
  if (net.isIPv4(host)) return host;
  if (host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) throw new Error('bad name');
  const c = dnsCache.get(host);
  if (c && Date.now() - c.at < (c.ip ? 300000 : 30000)) {
    if (!c.ip) throw new Error('unresolved');
    return c.ip;
  }
  // dns.lookup runs in libuv's small thread pool (shared with file reads): names whose servers
  // never answer could tie it up, so share one lookup per name and cap how many are pending
  const p = dnsPending.get(host);
  if (p) return p;
  if (dnsPending.size >= DNS_PENDING_MAX) throw new Error('busy');
  const job = (async () => {
    let ip = null;
    try { ip = (await dns.lookup(host, { family: 4 })).address; } finally {
      dnsPending.delete(host);
      if (dnsCache.size >= DNS_MAX) dnsCache.delete(dnsCache.keys().next().value);
      dnsCache.delete(host);
      dnsCache.set(host, { ip, at: Date.now() });
    }
    return ip;
  })();
  dnsPending.set(host, job);
  return job;
}
const dnsPending = new Map();
const DNS_PENDING_MAX = 8;

const listed = new Set();       // "ip:port" from the master list
const aliases = new Map();      // "ip:port" -> "ip:port" of the pin it is another name for
const fixedAllowed = new Set(); // pins and --allow, resolved
// names the relay may look up: from the settings, so filled once and never emptied (emptied at
// each poll, packets to a pin's public name were refused until the poll ended, which dropped
// players from the game with "Server not allowed")
const fixedNames = new Set();
for (const s of [...opt.allow, ...opt.pin, ...opt.alias]) {
  const a = splitAddr(s);
  if (a && !net.isIPv4(a.host)) fixedNames.add(a.host);
}

function mayResolve(a) {
  return net.isIPv4(a.host) || fixedNames.has(a.host) || opt.open;
}

async function refreshFixed() {
  const next = new Set();
  for (const s of [...opt.allow, ...opt.pin]) {
    const a = splitAddr(s);
    if (!a) continue;
    try { next.add(`${await resolve(a.host)}:${a.port}`); } catch (e) { debug('resolve failed', s); }
  }
  fixedAllowed.clear();
  for (const k of next) fixedAllowed.add(k);
}

const UNVERIFIED_MAX = 32;
// ...and per host over all its ports: otherwise spraying ports gave 32 packets a minute each, a
// flood of one host through the relay (its IP hidden) that never needed an answer
const UNVERIFIED_HOST_MAX = 96;
const verified = new Map();
const unverified = new Map();
function openOk(key) {
  const now = Date.now();
  const v = verified.get(key);
  if (v && now - v < 600000) return true;
  const count = (k) => {
    let u = unverified.get(k);
    if (!u || now - u.at > 60000) {
      if (unverified.size >= 20000) unverified.delete(unverified.keys().next().value);
      unverified.delete(k);
      unverified.set(k, (u = { n: 0, at: now }));
    }
    return ++u.n;
  };
  const host = 'host ' + key.slice(0, key.lastIndexOf(':'));
  if ((unverified.get(host)?.n || 0) >= UNVERIFIED_HOST_MAX && now - unverified.get(host).at <= 60000) return false;
  if (count(key) > UNVERIFIED_MAX) return false;
  count(host);
  return true;
}
function heardFrom(key) {
  if (!unverified.has(key) && !verified.has(key)) return;
  if (verified.size >= 10000 && !verified.has(key)) verified.delete(verified.keys().next().value);
  verified.set(key, Date.now());
  unverified.delete(key);
}

function destinationOk(ip, port) {
  const key = `${ip}:${port}`;
  if (fixedAllowed.has(key)) return true;
  if (listed.has(key)) return opt.list && (opt.allowPrivate || !isPrivate(ip));
  return opt.open && port >= 1024 && (opt.allowPrivate || !isPrivate(ip)) && openOk(key);
}

// ---- server list -----------------------------------------------------------------------------
let servers = [];                // from the master
const pings = new Map();         // "ip:port" -> { ms, at }
const pinKeys = new Map();
const pingSock = dgram.createSocket('udp4');
const pingSent = new Map();
pingSock.on('error', (e) => log('ping socket error', e.message));
pingSock.on('message', (msg, rinfo) => {
  const key = `${rinfo.address}:${rinfo.port}`;
  const t = pingSent.get(key);
  if (!t || msg.toString('latin1', 0, 2) !== 'HI') return;
  pingSent.delete(key);
  pings.set(key, { ms: Date.now() - t, at: Date.now() });
});

function pingAll() {
  // (master-list entries on private addresses are not pinged: the list must not make the
  // relay send to hosts on its own network)
  const targets = new Set([...servers.map((s) => s.addr).filter((a) => opt.allowPrivate || !isPrivate(a.slice(0, a.lastIndexOf(':')))),
    ...pinKeys.keys()]);
  let i = 0;
  for (const key of targets) {
    const c = key.lastIndexOf(':');
    const ip = key.slice(0, c), port = Number(key.slice(c + 1));
    setTimeout(() => {
      pingSent.set(key, Date.now());
      // piqueserver and others answer "HI"; send() throws on a bad address, which here (a timer)
      // would end the process
      try { pingSock.send(Buffer.from('HELLO'), port, ip); } catch (e) { debug('ping failed', key, e.message); }
    }, 15 * i++);
  }
}

async function poll() {
  await refreshFixed();
  // (built aside and swapped in whole, like the tables below: packets keep flowing during a poll)
  const nextPins = new Map();
  for (const s of opt.pin) {
    const a = splitAddr(s);
    if (!a) continue;
    try { nextPins.set(`${await resolve(a.host)}:${a.port}`, s); } catch (e) { /* unresolved */ }
  }
  pinKeys.clear();
  for (const [k, v] of nextPins) pinKeys.set(k, v);
  if (opt.master) {
    try {
      const r = await fetch(opt.master, { signal: AbortSignal.timeout(15000) });
      // untrusted: read at most MASTER_MAX bytes (the real list is ~10 KB)
      const chunks = [];
      let size = 0;
      for await (const c of r.body || []) {
        size += c.length;
        if (size > MASTER_MAX) throw new Error('too big');
        chunks.push(c);
      }
      const list = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!Array.isArray(list)) throw new Error('not a list');
      const next = [];
      const nextListed = new Set();
      for (const s of list.slice(0, 2000)) {
        if (!s || typeof s !== 'object') continue;
        const addr = aosToAddr(s.identifier);
        if (!addr) continue;
        nextListed.add(addr);
        // (only strings and numbers: String() of an object such as {"toString":1} throws)
        const clean = (v, n) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/[^\x20-\x7e]/g, '').slice(0, n);
        next.push({
          addr, aos: clean(s.identifier, 40), name: clean(s.name, 64), map: clean(s.map, 32), mode: clean(s.game_mode, 16),
          players: Number(clean(s.players_current, 8)) || 0, max: Number(clean(s.players_max, 8)) || 0, country: clean(s.country, 4),
          version: clean(s.game_version, 8), masterPing: Number(clean(s.latency, 8)) || null,
        });
      }
      // (swapped in whole: a list that failed half way no longer left `listed` half filled)
      listed.clear();
      for (const k of nextListed) listed.add(k);
      servers = next;
      debug(`master listed ${servers.length} servers`);
    } catch (e) {
      log('server list failed:', e.message);
    }
  }
  // other addresses of this machine's server: sent to the pin (public addresses may not loop back)
  const nextAliases = new Map();
  const first = pinKeys.keys().next().value;
  if (first) {
    for (const s of opt.alias) {
      const a = splitAddr(s);
      if (!a) continue;
      try { nextAliases.set(`${await resolve(a.host)}:${a.port}`, first); } catch (e) {
        // (a failed lookup keeps what the name was last time)
        for (const [from, to] of aliases) if (to === first && !nextAliases.has(from)) nextAliases.set(from, to);
        debug('resolve failed', s);
      }
    }
  }
  for (const key of pinKeys.keys()) {
    const ip = key.slice(0, key.lastIndexOf(':')), port = key.slice(key.lastIndexOf(':') + 1);
    if (!isPrivate(ip)) continue;
    for (const s of servers) {
      if (s.addr.endsWith(`:${port}`) && !pinKeys.has(s.addr) && opt.pinName.some((n) => s.name.includes(n))) nextAliases.set(s.addr, key);
    }
  }
  aliases.clear();
  for (const [k, v] of nextAliases) aliases.set(k, v);
  pingAll();
}

// ---- the pinned piqueserver's weapon bans (--game-config) ----------------------------------
let gameCfg = { at: 0, mtime: 0, weaponsOff: null };
function weaponsOff() {
  if (!opt.gameConfig) return null;
  if (Date.now() - gameCfg.at < 5000) return gameCfg.weaponsOff;
  gameCfg.at = Date.now();
  try {
    const st = fs.statSync(opt.gameConfig);
    if (st.mtimeMs === gameCfg.mtime) return gameCfg.weaponsOff;
    gameCfg.mtime = st.mtimeMs;
    // the [weapons] section of weaponcontrol.py: rifle / smg / shotgun = true | false
    const text = fs.readFileSync(opt.gameConfig, 'utf8');
    const sec = /^\s*\[weapons\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(text);
    let mask = 0;
    if (sec) {
      for (const [bit, name] of [[1, 'rifle'], [2, 'smg'], [4, 'shotgun']]) {
        if (new RegExp(`^\\s*${name}\\s*=\\s*false\\b`, 'mi').test(sec[1])) mask |= bit;
      }
    }
    const scripts = /^\s*scripts\s*=\s*\[([\s\S]*?)\]/m.exec(text);
    gameCfg.weaponsOff = scripts && !/weaponcontrol/.test(scripts[1].replace(/#.*$/gm, '')) ? 0 : mask;
  } catch (e) {
    gameCfg.weaponsOff = null;
  }
  return gameCfg.weaponsOff;
}

function serverList() {
  const out = servers.map((s) => ({ ...s, ping: pings.get(s.addr)?.ms ?? null, pinned: pinKeys.has(s.addr) || opt.pinName.some((n) => s.name.includes(n)) }));
  for (const [key, text] of pinKeys) {
    if (out.some((s) => s.addr === key)) continue;
    // a pin on this machine (127.0.0.1:port) and the same server on the master list under its
    // public address: one entry, joined through the pin (public addresses may not loop back)
    const port = key.slice(key.lastIndexOf(':') + 1);
    const same = out.find((s) => s.pinned && !pinKeys.has(s.addr) && s.addr.endsWith(`:${port}`) && isPrivate(key.slice(0, key.lastIndexOf(':'))));
    if (same) { same.addr = text; same.ping = pings.get(key)?.ms ?? same.ping; continue; }
    out.push({ addr: text, aos: null, name: text, map: '', mode: '', players: null, max: null, country: '', ping: pings.get(key)?.ms ?? null, pinned: true });
  }
  // without --list only the pinned and --allow servers can be joined: list only those
  let list = out;
  if (!opt.list) {
    const pinTexts = new Set(pinKeys.values());
    list = out.filter((s) => pinTexts.has(s.addr) || fixedAllowed.has(s.addr));
  }
  const off = weaponsOff();
  for (const s of list) {
    if (!opt.pin.includes(s.addr)) continue;
    if (off !== null) s.weaponsOff = off;
    const key = [...pinKeys].find(([, text]) => text === s.addr)?.[0];
    const also = [...new Set([...aliases].filter(([, to]) => to === key).map(([from]) => from)
      .concat(s.addr === opt.pin[0] ? opt.alias : []))];
    if (also.length) s.also = also;   // (addresses that reach this same server)
  }
  list.sort((a, b) => (b.pinned - a.pinned) || ((b.players || 0) - (a.players || 0)) || a.name.localeCompare(b.name));
  return { now: Date.now(), open: opt.open, servers: list };
}

// ---- origins ---------------------------------------------------------------------------------
function originOk(origin, req) {
  if (!origin) return false;
  try { if (new URL(origin).host === req.headers.host) return true; } catch (e) { return false; }
  return opt.origins.some((o) => {
    if (o === '*') return true;
    if (o.endsWith(':*')) return origin.startsWith(o.slice(0, -1)) && /^\d+$/.test(origin.slice(o.length - 1));
    return origin === o;
  });
}

// ---- HTTP: list, health, static files --------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.data': 'application/octet-stream',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf',
};

// With --only-pins the page joins just the first pin: config.js gets that added, so the main
// menu offers "Connect to <label>" in place of the server list and join by address, and the
// relay address cannot be changed. The address given is the pin's first --alias (its public
// name) when there is one, so join links work from anywhere.
const locked = () => !opt.list && !opt.open && opt.pin.length > 0;
function siteConfig() {
  const add = { lobby: opt.lobbyUrl || (opt.lobby ? '' : false) };
  if (!mapRepo) add.maps = false;   // (no map repository browser here)
  if (locked()) {
    const addr = opt.alias[0] || opt.pin[0];
    add.only = { name: opt.label || opt.pinName[0] || addr, addr };
    add.fixedRelay = true;
  }
  return `\n// added by the relay\nObject.assign(window.AOS_CONFIG = window.AOS_CONFIG || {}, ${JSON.stringify(add)});\n`;
}

// Precompressed copies (scripts/compress.mjs writes <file>.br and <file>.gz beside the bigger files):
// sent to browsers that take them, once checked to unpack to the file itself, so a copy left over
// from another build (package.mjs copies over the old dist) is never sent. Until the check is done
// (the first request for a new file) the file goes out as it is.
const packed = new Map();   // file -> { key: size:mtime of the file, br/gz: size:mtime of a good copy }
function precompressed(req, file, st) {
  const accept = String(req.headers['accept-encoding'] || '');
  const wants = (enc) => new RegExp(`(^|[\\s,])${enc}(?!;\\s*q=0(\\.0*)?\\s*(,|$))`).test(accept);
  const key = `${st.size}:${st.mtimeMs}`;
  let p = packed.get(file);
  if (!p || p.key !== key) {
    p = { key };
    packed.set(file, p);
    if (packed.size > 2000) packed.delete(packed.keys().next().value);
    checkPacked(file, p);
    return null;
  }
  for (const [enc, ext] of [['br', '.br'], ['gzip', '.gz']]) {
    if (!p[ext] || !wants(enc)) continue;
    let cst;
    try { cst = fs.statSync(file + ext); } catch (e) { continue; }
    if (`${cst.size}:${cst.mtimeMs}` === p[ext]) return { enc, file: file + ext, size: cst.size };
  }
  return null;
}
function checkPacked(file, p) {
  for (const [ext, unpack] of [['.br', zlib.brotliDecompress], ['.gz', zlib.gunzip]]) {
    let cst;
    try { cst = fs.statSync(file + ext); } catch (e) { continue; }
    fs.promises.readFile(file + ext)
      .then((data) => new Promise((resolve, reject) => unpack(data, (err, out) => (err ? reject(err) : resolve(out)))))
      .then(async (out) => {
        const raw = await fs.promises.readFile(file);
        if (packed.get(file) === p && raw.equals(out)) p[ext] = `${cst.size}:${cst.mtimeMs}`;
        else debug('stale compressed copy', file + ext);
      })
      .catch((e) => debug('compressed copy unusable', file + ext, e.message));
  }
}

function serveStatic(req, res, urlPath, headers) {
  if (!opt.static) return false;
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch (e) { return false; }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(opt.static, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!file.startsWith(opt.static + path.sep) && file !== opt.static) return false;
  let st;
  try { st = fs.statSync(file); } catch (e) { return false; }
  // (one leading slash in Location: "//assets" would be a link to the host "assets")
  if (st.isDirectory()) { res.writeHead(301, { Location: urlPath.replace(/^[/\\]+/, '/').replace(/\/?$/, '/') }); res.end(); return true; }
  if (!st.isFile()) return false;   // no devices, pipes or sockets
  const ext = path.extname(file).toLowerCase();
  const big = ext === '.wasm' || ext === '.data';
  const pre = precompressed(req, file, st);
  res.writeHead(200, {
    ...headers, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': pre ? pre.size : st.size,
    'Cache-Control': big ? 'public, max-age=3600' : 'no-cache',
    ...(pre ? { 'Content-Encoding': pre.enc } : {}),
    // (a cache in between keeps the compressed and the plain answer apart)
    Vary: headers.Vary ? `${headers.Vary}, Accept-Encoding` : 'Accept-Encoding',
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  // pipe() does not pass on read errors, and an 'error' with no listener ends the process: a
  // file removed or locked after the stat (package.mjs replacing dist\, a virus scanner) did that
  const from = pre ? pre.file : file;
  fs.createReadStream(from).on('error', (e) => { debug('read failed', from, e.message); res.destroy(); }).pipe(res);
  return true;
}

const httpServer = http.createServer({ headersTimeout: 10000, requestTimeout: 30000, maxHeaderSize: 8192 }, (req, res) => {
  const origin = req.headers.origin;
  const headers = { 'X-Content-Type-Options': 'nosniff' };
  if (origin && originOk(origin, req)) { headers['Access-Control-Allow-Origin'] = origin; headers.Vary = 'Origin'; }
  const urlPath = (req.url || '/').split('?')[0];
  if (req.method === 'OPTIONS') { res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' }); res.end(); return; }
  if (lobby && (urlPath.startsWith('/lobby/') || urlPath === '/scores' || urlPath === '/scores/start')) { lobby.http(req, res, urlPath, headers); return; }
  if (mapRepo && urlPath.startsWith('/maps/')) { mapRepo.http(req, res, urlPath, headers); return; }
  if (req.method === 'GET' && urlPath === '/servers') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(serverList()));
    return;
  }
  if (req.method === 'GET' && urlPath === '/rooms') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ now: Date.now(), rooms: roomList(clientIp(req)) }));
    return;
  }
  if (req.method === 'GET' && urlPath === '/health') {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end('ok');
    return;
  }
  if (req.method === 'GET' && urlPath === '/config.js' && opt.static) {
    let base = '';
    try { base = fs.readFileSync(path.join(opt.static, 'config.js'), 'utf8'); } catch (e) { /* none */ }
    res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(base + siteConfig());
    return;
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, urlPath, headers)) return;
  res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' });
  res.end('not found');
});

// ---- WebSocket (RFC 6455) --------------------------------------------------------------------
const conns = new Set();
const perIp = new Map();
const MAX_FRAME = 2048;
const MAX_QUEUED = 1 << 21;

const isLoopback = (a) => /^(127\.|::1$|::ffff:127\.)/.test(String(a || ''));
function ipKey(ip) {
  ip = String(ip || '?').trim();
  if (ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7))) return ip.slice(7);
  if (!net.isIPv6(ip)) return ip;
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}
function clientIp(req) {
  const peer = req.socket.remoteAddress || '?';
  if (opt.trustProxy && isLoopback(peer)) {
    const h = String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0]).trim();
    if (net.isIP(h)) return ipKey(h);
  }
  return ipKey(peer);
}

httpServer.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  const refuse = (code, text) => socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  const ip = clientIp(req);
  const p = (req.url || '/').split('?')[0];
  const lobbyMatch = lobby ? /^\/lobby\/rooms\/([A-Z0-9]{1,8})\/ws$/.exec(p) : null;
  const lobbyCode = lobbyMatch && lobby.isCode(lobbyMatch[1]) ? lobbyMatch[1] : null;
  if (p !== '/relay' && p !== '/' && p !== '/room' && !lobbyCode) return refuse(404, 'Not Found');
  if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || !req.headers['sec-websocket-key']) return refuse(400, 'Bad Request');
  if (!originOk(req.headers.origin, req)) { debug('origin refused', req.headers.origin); return refuse(403, 'Forbidden'); }
  if (conns.size >= opt.maxConns || (perIp.get(ip) || 0) >= opt.maxPerIp) return refuse(503, 'Busy');
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  const c = lobbyCode ? lobby.conn(socket, ip, lobbyCode) : p === '/room' ? new RoomConn(socket, ip) : new Conn(socket, ip);
  if (head?.length) c.data(head);   // frames that came in with the handshake
});

class Conn {
  constructor(socket, ip, { udp = true, maxFrame = MAX_FRAME } = {}) {
    this.socket = socket;
    this.maxFrame = maxFrame;
    this.ip = ip;
    this.buf = Buffer.alloc(0);
    this.frag = null;
    this.names = new Map();
    this.sentTo = new Set();
    this.tokens = { p: opt.pps * 2, b: opt.bps * 2, at: Date.now() };
    this.lastFrame = Date.now();
    this.closed = false;
    conns.add(this);
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    if (udp) {
      this.udp = dgram.createSocket('udp4');
      this.udp.on('message', (msg, rinfo) => this.fromUdp(msg, rinfo));
      this.udp.on('error', (e) => { debug('udp error', e.message); this.close(1011); });
      this.udp.bind(0);
    }
    // (why and when it ended, for the log: a room's players dropping out is otherwise a mystery)
    this.born = Date.now();
    this.why = '';
    socket.on('data', (d) => this.data(d));
    socket.on('end', () => { this.why ||= 'ended by the page'; this.cleanup(); });
    socket.on('close', () => { this.why ||= 'connection lost'; this.cleanup(); });
    socket.on('error', (e) => { this.why ||= `network error ${e?.code || ''}`.trim(); this.cleanup(); });
    this.timer = setInterval(() => this.tick(), 10000);
    debug(`+ ${ip} (${conns.size})`);
  }

  tick() {
    if (Date.now() - this.lastFrame > opt.idle * 1000) { this.why ||= `nothing for ${opt.idle} s`; this.close(1000); return; }
    this.sendFrame(0x9, Buffer.alloc(0));
  }

  data(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    if (this.buf.length > this.maxFrame * 8) { this.close(1009); return; }
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 0x0f, masked = b[1] & 0x80;
      let len = b[1] & 0x7f, p = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); p = 4; }
      else if (len === 127) { this.close(1009); return; }
      if (!masked || (b[0] & 0x70)) { this.close(1002); return; }
      if (op >= 0x8 && (!fin || len > 125)) { this.close(1002); return; }
      if (len > this.maxFrame) { this.close(1009); return; }
      if (b.length < p + 4 + len) return;
      const mask = b.subarray(p, p + 4);
      const payload = Buffer.from(b.subarray(p + 4, p + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(p + 4 + len);
      this.lastFrame = Date.now();
      if (op === 0x8) { this.close(1000); return; }
      if (op === 0x9) { if (this.rateOk(0)) this.sendFrame(0xA, payload); continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        if ((op === 0x0) !== !!this.frag) { this.close(1002); return; }
        const msg = op === 0x0 ? Buffer.concat([this.frag.msg, payload]) : payload;
        const text = op === 0x0 ? this.frag.text : op === 0x1;
        if (msg.length > this.maxFrame) { this.close(1009); return; }
        if (!fin) { this.frag = { msg, text }; continue; }
        this.frag = null;
        // a throw here (from a socket 'data' event) would end the process, and every game with
        // it: close just this connection
        try { this.message(msg, text); } catch (e) { log(`message from ${this.ip} failed:`, e.message); this.close(1011); return; }
        if (this.closed) return;
        continue;
      }
      this.close(1003);
      return;
    }
  }

  message(msg, text) {
    if (!text) this.fromBrowser(msg).catch((e) => debug('send failed', e.message));
  }

  control(obj) {
    // (a refused join is logged once per connection: why a player "cannot join" shows here)
    if (obj.error === 'denied' && !this.deniedLogged) { this.deniedLogged = true; log(`refused a join to ${String(obj.addr).slice(0, 80)} (not an allowed server)`); }
    this.sendFrame(0x2, Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(obj))]));
  }

  rateOk(bytes) {
    const t = this.tokens, now = Date.now(), dt = (now - t.at) / 1000;
    t.at = now;
    t.p = Math.min(opt.pps * 2, t.p + dt * opt.pps);
    t.b = Math.min(opt.bps * 2, t.b + dt * opt.bps);
    if (t.p < 1 || t.b < bytes) return false;
    t.p -= 1; t.b -= bytes;
    return true;
  }

  async fromBrowser(msg) {
    const n = msg[0];
    if (!n || msg.length < 1 + n) return;
    const text = msg.toString('latin1', 1, 1 + n);
    const payload = msg.subarray(1 + n);
    if (payload.length > MAX_PACKET || !payload.length) { this.control({ error: 'size', addr: text }); return; }
    if (!this.rateOk(payload.length)) { if (!this.rateWarned) this.control({ error: 'rate', addr: text }); this.rateWarned = true; return; }
    this.rateWarned = false;
    const a = splitAddr(text);
    if (!a) { this.control({ error: 'resolve', addr: text }); return; }
    if (!mayResolve(a)) { this.control({ error: 'denied', addr: text }); return; }
    let ip;
    try { ip = await resolve(a.host); } catch (e) { this.control({ error: 'resolve', addr: text }); return; }
    let key = `${ip}:${a.port}`, port = a.port;
    const via = aliases.get(key);
    if (via) { key = via; ip = via.slice(0, via.lastIndexOf(':')); port = Number(via.slice(via.lastIndexOf(':') + 1)); }
    if (!this.sentTo.has(key) && !destinationOk(ip, port)) { this.control({ error: 'denied', addr: text }); return; }
    if (this.sentTo.has(key) && !fixedAllowed.has(key) && !listed.has(key) && !verified.has(key) && !openOk(key)) {
      this.control({ error: 'denied', addr: text }); return;
    }
    if (!this.names.has(key)) this.names.set(key, new Set());
    const names = this.names.get(key);
    if (!names.has(text) && names.size < 8) names.add(text);
    this.sentTo.add(key);
    if (!this.closed) this.udp.send(payload, port, ip);
  }

  fromUdp(msg, rinfo) {
    const key = `${rinfo.address}:${rinfo.port}`;
    if (!this.sentTo.has(key) || msg.length > MAX_PACKET) return;
    heardFrom(key);
    if (this.socket.writableLength > MAX_QUEUED / 2) return;
    for (const text of this.names.get(key) || [key]) {
      const name = Buffer.from(text, 'latin1');
      this.sendFrame(0x2, Buffer.concat([Buffer.from([name.length]), name, msg]));
    }
  }

  sendFrame(op, payload) {
    if (this.closed) return;
    if (this.socket.writableLength > MAX_QUEUED) { this.cleanup(); return; }
    const len = payload.length;
    const head = len < 126 ? Buffer.from([0x80 | op, len]) : Buffer.from([0x80 | op, 126, len >> 8, len & 255]);
    this.socket.write(Buffer.concat([head, payload]));
  }

  close(code) {
    if (this.closed) return;
    this.why ||= `closed by the relay (${code})`;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code, 0);
    this.sendFrame(0x8, p);
    this.closed = true;
    this.socket.end();
    this.cleanup();
  }

  cleanup() {
    if (this.gone) return;
    this.gone = true;
    this.closed = true;
    clearInterval(this.timer);
    try { this.udp?.close(); } catch (e) { /* closed */ }
    this.left?.();
    conns.delete(this);
    const n = (perIp.get(this.ip) || 1) - 1;
    if (n > 0) perIp.set(this.ip, n); else perIp.delete(this.ip);
    this.socket.destroy();
    debug(`- ${this.ip} (${conns.size})`);
  }
}

// ---- LAN rooms: games hosted in a browser (web/lan.js) ---------------------------------------
// A host opens /room and says {t:'host', info}; it gets a code. Joiners open /room and say
// {t:'join', code}. The relay passes WebRTC set-up messages between them ({t:'signal'}), so the
// game itself goes device to device. If that cannot connect (e.g. Wi-Fi client isolation), game
// datagrams go through here instead: binary frames, [peer id: u16][datagram] to and from the
// host, the bare datagram to and from a joiner. GET /rooms lists the rooms hosted from the
// asker's own address (the same network), so nearby games show up without typing a code.
const rooms = new Map();          // code -> { code, host, ip, info, peers: Map id -> RoomConn, next }
const ROOM_MAX = 300, ROOMS_PER_IP = 4, PEERS_MAX = 31;
const joinFails = new Map();      // ip -> { n, at }: wrong room codes in the last minute
const JOIN_FAILS_MAX = 30;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function newCode() {
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let k = 0; k < 4; k++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}
// Room messages are untrusted JSON: take only strings and numbers from them. String() or Number()
// of an object such as {"toString":1} throws, and from a socket event that ended the process.
const prim = (v) => (typeof v === 'string' || typeof v === 'number' ? v : '');
function cleanInfo(i) {
  if (!i || typeof i !== 'object') i = {};
  const str = (v, n) => String(prim(v)).replace(/[^\x20-\x7e]/g, '').slice(0, n);
  const num = (v) => Math.max(0, Math.min(64, Number(prim(v)) | 0));
  return { name: str(i?.name, 48), map: str(i?.map, 32), mode: str(i?.mode, 12), players: num(i?.players), max: num(i?.max) };
}
function roomList(ip) {
  const out = [];
  for (const r of rooms.values()) if (r.ip === ip && r.info) out.push({ code: r.code, ...r.info });
  return out.slice(0, 50);
}

class RoomConn extends Conn {
  constructor(socket, ip) {
    super(socket, ip, { udp: false, maxFrame: 16384 });
    this.room = null;
    this.peerId = 0;
    this.msgs = { n: 0, at: Date.now() };
  }

  send(obj) { this.sendFrame(0x1, Buffer.from(JSON.stringify(obj))); }

  message(msg, text) {
    if (!text) { this.datagram(msg); return; }
    const m = this.msgs, now = Date.now();
    if (now - m.at > 10000) { m.n = 0; m.at = now; }
    if (++m.n > 400) { this.close(1008); return; }   // set-up messages only: a few dozen a join
    let o;
    try { o = JSON.parse(msg.toString('utf8')); } catch (e) { return; }
    if (!o || typeof o !== 'object') return;
    const r = this.room;
    if (o.t === 'host' && !r) {
      let mine = 0;
      for (const x of rooms.values()) if (x.ip === this.ip) mine++;
      if (rooms.size >= ROOM_MAX || mine >= ROOMS_PER_IP) { this.send({ t: 'error', error: 'busy' }); return; }
      const code = newCode();
      if (!code) { this.send({ t: 'error', error: 'busy' }); return; }
      this.room = { code, host: this, ip: this.ip, info: cleanInfo(o.info), peers: new Map(), next: 1 };
      rooms.set(code, this.room);
      this.send({ t: 'hosted', code });
      log(`room ${code} hosted from ${this.ip}`);
    } else if (o.t === 'join' && !r) {
      // wrong codes are limited per address: 24^4 codes, and guessing one joins a stranger's game
      const f = joinFails.get(this.ip), now2 = Date.now();
      if (f && now2 - f.at < 60000 && f.n >= JOIN_FAILS_MAX) { this.send({ t: 'error', error: 'busy' }); return; }
      const room = rooms.get(String(prim(o.code)).slice(0, 8).toUpperCase());
      if (!room) {
        if (!f || now2 - f.at >= 60000) {
          if (joinFails.size >= 10000) joinFails.delete(joinFails.keys().next().value);
          joinFails.set(this.ip, { n: 1, at: now2 });
        } else f.n++;
        this.send({ t: 'error', error: 'noroom' });
        return;
      }
      if (room.peers.size >= PEERS_MAX) { this.send({ t: 'error', error: 'full' }); return; }
      this.room = room;
      this.peerId = room.next++;
      if (room.next > 60000) room.next = 1;
      room.peers.set(this.peerId, this);
      this.send({ t: 'joined', code: room.code, info: room.info, id: this.peerId });
      room.host.send({ t: 'peer', id: this.peerId, local: this.ip === room.ip });
      this.born = Date.now();
      log(`room ${room.code}: player ${this.peerId} joined (${room.peers.size} in it)`);
    } else if (o.t === 'info' && r?.host === this) {
      r.info = cleanInfo(o.info);
    } else if (o.t === 'signal' && r) {
      // (forwarded data counts against the byte rate; data nested too deep for JSON.stringify
      // throws, which message()'s caller turns into closing this connection)
      if (!this.rateOk(msg.length)) return;
      const data = o.data;
      if (r.host === this) r.peers.get(Number(prim(o.to)))?.send({ t: 'signal', data });
      else r.host.send({ t: 'signal', from: this.peerId, data });
    } else if (o.t === 'kick' && r?.host === this) {
      r.peers.get(Number(prim(o.to)))?.close(1000);
    }
  }

  // game datagrams through the room (when the device-to-device link cannot connect)
  datagram(msg) {
    const r = this.room;
    if (!r || !this.rateOk(msg.length)) return;
    if (r.host === this) {
      if (msg.length < 3) return;
      const peer = r.peers.get(msg.readUInt16BE(0));
      if (peer && !peer.closed) peer.sendFrame(0x2, msg.subarray(2));
    } else if (!r.host.closed) {
      const head = Buffer.alloc(2);
      head.writeUInt16BE(this.peerId, 0);
      r.host.sendFrame(0x2, Buffer.concat([head, msg]));
    }
  }

  left() {
    const r = this.room;
    if (!r) return;
    this.room = null;
    const mins = ((Date.now() - this.born) / 60000).toFixed(1);
    if (r.host === this) {
      rooms.delete(r.code);
      for (const p of r.peers.values()) { p.room = null; p.send({ t: 'closed' }); p.why = 'the room closed'; p.close(1000); }
      log(`room ${r.code} closed after ${mins} min (host: ${this.why || 'left'}; ${r.peers.size} player(s) in it)`);
    } else {
      r.peers.delete(this.peerId);
      if (!r.host.closed) r.host.send({ t: 'left', id: this.peerId });
      if (this.why !== 'the room closed') log(`room ${r.code}: player ${this.peerId} left after ${mins} min (${this.why || 'left'})`);
    }
  }
}

// ---- online lobbies and high scores: lobby-node.mjs, loaded only when this relay keeps them ----
let lobby = null;
if (opt.lobby) {
  // (missing or unreadable: the relay and the site still run, without rooms or scores)
  try { lobby = (await import('./lobby-node.mjs')).createLobby({ opt, log, clientIp, originOk, Conn }); }
  catch (e) { log('online rooms and scores are off: lobby-node.mjs did not load:', e.message); }
}

// ---- the map repository browser's cache of aos.party: maprepo.mjs, unless --no-map-repo ----
let mapRepo = null;
if (opt.mapRepo) {
  try { mapRepo = (await import('./maprepo.mjs')).createMapRepo({ base: opt.mapRepo, log, clientIp, originOk }); }
  catch (e) { log('map repository browser is off:', e.message); }
}

// ---- start -----------------------------------------------------------------------------------
httpServer.listen(opt.port, opt.host, () => {
  log(`aos server on http://${opt.host}:${opt.port}/  (relay at /relay; site ${opt.static || 'off'})`);
  log(locked() ? `joins only ${opt.pin.concat(opt.allow).join(', ')} (page: "Connect to ${opt.label || opt.pinName[0] || opt.alias[0] || opt.pin[0]}")`
    : opt.open ? 'joins any public server' : 'joins master-list servers, pins and --allow');
});
pingSock.bind(0, () => {
  poll().catch((e) => log('poll failed', e.message));
  if (opt.poll > 0) setInterval(() => poll().catch((e) => log('poll failed', e.message)), opt.poll * 1000);
  setInterval(pingAll, 20000);
});
const stop = () => { for (const c of conns) c.close(1001); httpServer.close(); pingSock.close(); setTimeout(() => process.exit(0), 200); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
