// Online lobbies and high scores, with no Node or Workers APIs: the relay (server/relay.mjs) and
// the Cloudflare Worker (server/worker/) both wrap this. A lobby is a room where players gather,
// chat, pick teams and get ready; the host's browser then runs the game (the SpadesX Worker in
// web/lan.js) and the room hands its members the game's code. Game traffic never passes here.
//
// Routes (both wrappers):
//   POST /lobby/rooms                 {name}                      -> {code, hostKey}
//   WS   /lobby/rooms/CODE/ws         first message hello, then the messages below
//   GET  /lobby/list?q=               -> {now, rooms: [entry]}    public and password rooms
//   POST /scores/start                {mode}                      -> {token}
//   POST /scores                      {token, name, mode, kills, deaths, win, secs, bots}
//   GET  /scores?period=week|all&mode=all|ctf|tdm|dm               -> {rows}
//
// Page -> room (JSON, field t):
//   hello {name, color, token?, password?, hostKey?}   first; hostKey makes you the host
//   chat {text}  ready {ready}  team {team: null|0..3}  ping {}  leave {}
//   host only: settings {settings}  access {access, password}  kick {member}
//              start {}  live {game}  ended {}
// Room -> page:
//   welcome {you, token, room}  room {room}  chat {from, name, text}  start {game}  ended {}
//   notice {text}  error {reason}  kicked {}  pong {}
// Close codes: 4001 password, 4002 full, 4003 kicked, 4004 silent, 4005 no room, 4007 too many
// password tries, 4008 no hello, 1013 busy (too many connections waiting for their hello).

export const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LEN = 5;
export const MAX_MEMBERS = 32;
const CHAT_KEEP = 40;
const GRACE_MS = 15000;          // a dropped member keeps their place this long (same token)
const EMPTY_MS = 60000;          // an empty room lasts this long
const HELLO_MS = 10000;
const FLUSH_MS = 150;            // room updates go out at most this often (whatever members send)
const PENDING_MAX = 32;          // connections that have not said hello yet, per room
const PENDING_PER_IP = 4;
const WRONG_IPS = 256;           // addresses with wrong passwords remembered per room (then: no more tries)
const BANS_MAX = 512;
const TOKEN_MS = 86400000;       // a score start token lasts a day
const USED_MAX = 200000;         // used score tokens remembered (for TOKEN_MS)
const TABLE_MS = 10000;
const MODES = ['ctf', 'tdm', 'dm', 'babel', 'creative', 'zombie'];
const TEAM_COLORS = [[0, 0, 255], [0, 255, 0], [255, 0, 0], [255, 230, 0]];
const TEAM_NAMES = ['Blue', 'Green', 'Red', 'Yellow'];

// ---- validators ----
const prim = (v) => (v !== null && typeof v === 'object' ? '' : v);
export const cleanText = (v, max) => String(prim(v) ?? '').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
export const cleanName = (v) => cleanText(v, 15).replace(/^(\[B\]\s*)+/i, '') || 'Deuce';   // "[B] " marks bots only
const intIn = (v, lo, hi, d) => { const n = Math.round(Number(prim(v))); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const rgb = (v, d) => (Array.isArray(v) && v.length === 3 ? v.map((x) => intIn(x, 0, 255, 0)) : d);
export const cleanCode = (v) => String(prim(v) ?? '').toUpperCase().replace(new RegExp(`[^${CODE_CHARS}]`, 'g'), '').slice(0, CODE_LEN);
export const isCode = (v) => typeof v === 'string' && v.length === CODE_LEN && cleanCode(v) === v;
// the address limits count by: IPv4 as is, IPv6 by its /64 (one host usually has a whole /64)
export function ipKey(ip) {
  ip = String(ip || '?').trim().toLowerCase();
  if (ip.startsWith('::ffff:') && /^\d+\.\d+\.\d+\.\d+$/.test(ip.slice(7))) return ip.slice(7);
  if (!ip.includes(':') || !/^[0-9a-f:.]+$/.test(ip) || ip.split('::').length > 2) return ip;
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}
export function newCode(taken, rand = Math.random) {
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let j = 0; j < CODE_LEN; j++) c += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length)];
    if (!taken(c)) return c;
  }
  return null;
}
const randHex = (n, rand) => { let s = ''; for (let i = 0; i < n; i++) s += Math.floor(rand() * 16).toString(16); return s; };

// random map types and themes (web/mapgen/meta.js has the same ids; the test checks they match)
export const MAP_TYPES = ['classic', 'island', 'inland', 'archipelago', 'floating', 'flat', 'city', 'western', 'trenches', 'castle', 'canyon'];
export const MAP_THEMED = ['classic', 'island', 'inland', 'archipelago', 'floating', 'flat', 'canyon'];
export const MAP_THEMES = ['normal', 'tropical', 'hell', 'snow'];

export const V052_DEFAULT = 255;
export function cleanSettings(s = {}, old = {}) {
  s = s && typeof s === 'object' ? s : {};
  const mode = MODES.includes(s.mode) ? s.mode : old.mode || 'ctf';
  // no teams in free-for-all; 3 and 4 teams in Capture the flag, Team deathmatch, Babel and
  // Creative; Creative may also have one team (everybody together)
  const teamCount = mode === 'dm' ? 0 : mode === 'ctf' || mode === 'tdm' || mode === 'babel' ? intIn(s.teamCount, 2, 4, old.teamCount || 2)
    : mode === 'creative' ? intIn(s.teamCount, 1, 4, old.teamCount || 2) : 2;
  const teams = [];
  for (let i = 0; i < 4; i++) {
    const t = Array.isArray(s.teams) && s.teams[i] && typeof s.teams[i] === 'object' ? s.teams[i] : {};
    // (Zombie Infection: the second team is the Zombies, gray)
    const z = mode === 'zombie' && i === 1;
    teams.push({ name: cleanText(t.name, 10) || (z ? 'Zombies' : TEAM_NAMES[i]), color: rgb(t.color, z ? [128, 128, 128] : TEAM_COLORS[i]) });
  }
  let map = { kind: 'random', seed: 0 };
  if (s.map && typeof s.map === 'object') {
    if (s.map.kind === 'random') {
      // ('any': Surprise me; theme 'random': picked as the game starts, with the seed: 0 until then)
      const type = MAP_TYPES.includes(s.map.type) || s.map.type === 'any' ? s.map.type : 'classic';
      const themed = type === 'any' || MAP_THEMED.includes(type);
      map = {
        kind: 'random', seed: intIn(s.map.seed, 0, 0xffffffff, 0), size: ['small', 'medium', 'large', 'huge'].includes(s.map.size) ? s.map.size : 'huge',
        type, theme: themed && (MAP_THEMES.includes(s.map.theme) || s.map.theme === 'random') ? s.map.theme : 'normal',
      };
    }
    else if (s.map.kind === 'bundled' || s.map.kind === 'saved') map = { kind: s.map.kind, name: cleanText(s.map.name, 40) || 'Map' };
  }
  // the game version: 0.75, or 0.52 (the 2011 beta's rules, docs/AOS-052.md; its only gun is the rifle)
  const version = s.version === '0.52' || (s.version === undefined && old.version === '0.52') ? '0.52' : '0.75';
  // which of 0.52's rules (V052_* in hostserver/web/extras.h: 1 rifle damage, 2 rifle only, 4 no sprint,
  // 8 fall damage, 16 three-hit blocks, 32 pickaxe, 64 spread, 128 ammo, 256 melee damage); 0 in 0.75.
  // An update without it (an older page) keeps the room's; a new 0.52 room: all but melee damage
  const v052 = version !== '0.52' ? 0 : intIn(s.v052, 0, 511, Number.isInteger(old.v052) && old.v052 ? old.v052 : V052_DEFAULT);
  return {
    name: cleanText(s.name, 40) || old.name || 'Online game',
    mode, version, v052, teamCount, teams, map,
    capLimit: intIn(s.capLimit, 1, 50, 10),
    fragLimit: intIn(s.fragLimit, 0, 255, 30),
    timeLimit: intIn(s.timeLimit, 0, 120, 15),
    rounds: intIn(s.rounds, 0, 99, 0),   // (0: no end; after the last round everybody is back in the room)
    bots: intIn(s.bots, 0, 24, 0),
    skill: intIn(s.skill, 0, 100, 45),
    off: intIn(s.off, 0, 63, 0) | (v052 & 2 ? 6 : 0),   // (0.52's rifle only: no SMG or shotgun)
    friendlyFire: !!s.friendlyFire,
    fallDamage: s.fallDamage !== false,
    sprintFire: !!s.sprintFire && !(v052 & 4),   // (0.52 had no sprint)
    blockPhysics: s.blockPhysics !== false,
    lmsBonus: s.lmsBonus !== false,
    lmsReveal: s.lmsReveal !== false,
    zombieBuild: !!s.zombieBuild,
    rotate: s.rotate !== false,
    ledge: !!s.ledge,
    sprintClimb: !!s.sprintClimb,
    maxPlayers: intIn(s.maxPlayers, 2, MAX_MEMBERS, 16),
    readyUp: s.readyUp !== false,
  };
}

// ---- a room ----
// conn: { send(obj), close(code, reason), ip }. clock: { now(), rand() }.
export class Room {
  constructor(code, { now = () => Date.now(), rand = Math.random, hostKey = '', name = '', onChange = () => {}, later = (fn, ms) => setTimeout(fn, ms) } = {}) {
    this.code = code;
    this.now = now;
    this.later = later;          // (fn, ms): run fn once, later (the update coalescing)
    this.flushAt = -Infinity;
    this.flushTimer = null;
    this.dead = false;
    this.pending = 0;            // connections without a hello
    this.pendingIp = new Map();  // address -> connections without a hello
    this.rand = rand;
    this.hostKey = hostKey;
    this.onChange = onChange;
    this.members = new Map();    // id -> member
    this.nextId = 1;
    this.host = 0;
    this.access = 'public';
    this.password = '';
    this.phase = 'lobby';
    this.game = '';
    this.settings = cleanSettings({ name });
    this.chat = [];
    this.version = 0;
    this.created = now();
    this.emptySince = now();
    this.bans = new Set();       // tokens and addresses kicked
    this.wrong = new Map();      // address -> wrong passwords
  }

  // a new connection: returns its state for message()/detach(), or null (too many connections
  // waiting for their hello: the wrapper closes it)
  attach(conn) {
    const ip = conn.ip || '';
    if (this.dead || this.pending >= PENDING_MAX || (this.pendingIp.get(ip) || 0) >= PENDING_PER_IP) return null;
    const st = { conn, member: null, at: this.now(), msgs: 0, msgsAt: this.now(), chats: [], ip, waiting: true };
    st.timer = this.now() + HELLO_MS;
    this.pending++;
    this.pendingIp.set(ip, (this.pendingIp.get(ip) || 0) + 1);
    return st;
  }
  unpend(st) {
    if (!st.waiting) return;
    st.waiting = false;
    this.pending--;
    const n = (this.pendingIp.get(st.ip) || 1) - 1;
    if (n > 0) this.pendingIp.set(st.ip, n); else this.pendingIp.delete(st.ip);
  }
  // the room is gone (the wrapper drops it): no more updates or list entries from it
  dispose() {
    this.dead = true;
    this.flushTimer = null;
  }

  message(st, o) {
    const now = this.now();
    if (now - st.msgsAt > 1000) { st.msgs = 0; st.msgsAt = now; }
    if (++st.msgs > 30) { st.conn.close(1008, 'too fast'); return; }
    if (!o || typeof o !== 'object' || typeof o.t !== 'string') return;
    const m = st.member;
    if (!m) { if (o.t === 'hello') this.hello(st, o); return; }
    if (m.st !== st || this.members.get(m.id) !== m) return;   // (replaced, kicked or gone)
    m.seen = now;
    const isHost = m.id === this.host;
    switch (o.t) {
      case 'ping': st.conn.send({ t: 'pong' }); break;
      case 'chat': {
        const text = cleanText(o.text, 100);
        if (!text) break;
        st.chats = st.chats.filter((t) => now - t < 5000);
        if (st.chats.length >= 5) { st.conn.send({ t: 'notice', text: 'Slow down.' }); break; }
        st.chats.push(now);
        this.say({ from: m.id, name: m.name, text });
        break;
      }
      case 'ready': m.ready = !!o.ready; this.changed(); break;
      // the host's round trip to the game relay (ms), for Find game's ping estimate
      case 'net': if (isHost && Number.isFinite(o.rtt)) this.hostRtt = Math.max(0, Math.min(5000, Math.round(o.rtt))); break;
      case 'team': {
        const n = this.settings.teamCount;
        m.team = o.team === null || n === 0 ? null : intIn(o.team, 0, n - 1, null);
        this.changed();
        break;
      }
      case 'leave': this.remove(m, 'left'); st.conn.close(1000, 'left'); break;
      case 'settings': {
        if (!isHost) break;
        const old = this.settings;
        this.settings = cleanSettings(o.settings, old);
        if (old.mode !== this.settings.mode || JSON.stringify(old.map) !== JSON.stringify(this.settings.map)) for (const x of this.members.values()) if (x.id !== this.host) x.ready = false;
        for (const x of this.members.values()) if (x.team != null && x.team >= this.settings.teamCount) x.team = null;
        this.changed();
        break;
      }
      case 'access': {
        if (!isHost) break;
        this.access = ['public', 'password', 'invite'].includes(o.access) ? o.access : 'public';
        this.password = this.access === 'password' ? cleanText(o.password, 16) : '';
        if (this.access === 'password' && !this.password) this.access = 'public';
        this.changed();
        break;
      }
      case 'kick': {
        if (!isHost) break;
        const x = this.members.get(intIn(o.member, 0, 1e9, 0));
        if (!x || x.id === m.id) break;
        while (this.bans.size >= BANS_MAX) this.bans.delete(this.bans.values().next().value);
        this.bans.add(x.token);
        if (x.ip) this.bans.add('ip:' + x.ip);
        x.st?.conn.send({ t: 'kicked' });
        x.st?.conn.close(4003, 'kicked');
        this.remove(x, 'kicked');
        break;
      }
      case 'start':
        if (!isHost || this.phase !== 'lobby') break;
        if (this.settings.readyUp && this.waiting().length) { st.conn.send({ t: 'error', reason: 'not ready' }); break; }
        this.phase = 'starting';
        this.changed();
        break;
      case 'live': {
        if (!isHost || this.phase === 'lobby') break;
        const game = String(prim(o.game) ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8);
        if (!game) break;
        this.phase = 'playing';
        this.game = game;
        for (const x of this.members.values()) if (x.id !== this.host && x.connected) x.st.conn.send({ t: 'start', game });
        this.changed();
        break;
      }
      case 'ended':
        if (!isHost || this.phase === 'lobby') break;
        this.endGame();
        break;
      default: break;
    }
  }

  hello(st, o) {
    const ip = st.conn.ip || '';
    const token = typeof o.token === 'string' && /^[0-9a-f]{16}$/.test(o.token) ? o.token : '';
    if (this.bans.has('ip:' + ip) || (token && this.bans.has(token))) { st.conn.send({ t: 'kicked' }); st.conn.close(4003, 'kicked'); return; }
    // the same token back within the grace time: the same member
    let m = token ? [...this.members.values()].find((x) => x.token === token) : null;
    const isHost = !this.members.size && this.hostKey && o.hostKey === this.hostKey && !this.host;
    if (!m && !isHost) {
      // 8 wrong passwords per address; after WRONG_IPS addresses have guessed wrong, no one
      // new can try (so many addresses cannot share out a brute force, nor grow this map)
      const tries = this.wrong.get(ip) || 0;
      if (tries >= 8 || (this.access === 'password' && !this.wrong.has(ip) && this.wrong.size >= WRONG_IPS)) { st.conn.send({ t: 'error', reason: 'busy' }); st.conn.close(4007, 'too many tries'); return; }
      if (this.access === 'password' && String(prim(o.password) ?? '') !== this.password) {
        this.wrong.set(ip, tries + 1);
        st.conn.send({ t: 'error', reason: 'password' });
        st.conn.close(4001, 'password');
        return;
      }
      if (!this.host) { st.conn.send({ t: 'error', reason: 'noroom' }); st.conn.close(4005, 'no room'); return; }
      if (this.humans() >= this.settings.maxPlayers) { st.conn.send({ t: 'error', reason: 'full' }); st.conn.close(4002, 'full'); return; }
    }
    this.unpend(st);
    if (m) {
      if (m.st && m.st !== st) m.st.conn.close(1000, 'replaced');
      if (!this.host) { this.host = m.id; m.ready = true; }   // (everyone was away when the host left)
    } else {
      m = { id: this.nextId++, token: randHex(16, this.rand), ready: false, team: null, joined: this.now() };
      this.members.set(m.id, m);
      if (isHost) { this.host = m.id; m.ready = true; this.hostKey = ''; }
    }
    m.name = this.uniqueName(cleanName(o.name), m.id);
    m.color = rgb(o.color, [128, 128, 128]);
    m.ip = ip;
    m.st = st;
    m.connected = true;
    m.dropped = 0;
    m.seen = this.now();
    st.member = m;
    this.emptySince = 0;
    st.conn.send({ t: 'welcome', you: m.id, token: m.token, room: this.view(m) });
    for (const c of this.chat) st.conn.send({ t: 'chat', ...c });
    if (this.phase === 'playing' && m.id !== this.host) st.conn.send({ t: 'start', game: this.game });
    this.changed();
  }

  uniqueName(name, id) {
    const taken = (n) => [...this.members.values()].some((x) => x.id !== id && x.name && x.name.toLowerCase() === n.toLowerCase());
    if (!taken(name)) return name;
    for (let i = 2; ; i++) { const n = `${name.slice(0, 12)}(${i})`; if (!taken(n)) return n; }
  }

  // a connection closed
  detach(st) {
    this.unpend(st);
    const m = st.member;
    if (!m || m.st !== st) return;
    m.st = null;
    m.connected = false;
    m.dropped = this.now();
    this.changed();
  }

  remove(m, why) {
    if (!this.members.has(m.id)) return;
    this.members.delete(m.id);
    if (m.id === this.host) this.handOff();
    if (!this.members.size) this.emptySince = this.now();
    if (why !== 'kicked') this.say({ from: 0, name: '', text: `${m.name} left` });
    else this.say({ from: 0, name: '', text: `${m.name} was kicked` });
    this.changed();
  }

  // the host left: the game (in their browser) is gone; the longest-staying member hosts
  handOff() {
    if (this.phase !== 'lobby') this.endGame(true);
    const next = [...this.members.values()].filter((x) => x.connected).sort((a, b) => a.joined - b.joined)[0];
    this.host = next ? next.id : 0;
    if (next) { next.ready = true; this.say({ from: 0, name: '', text: `${next.name} is the host now` }); }
  }

  endGame(quiet) {
    this.phase = 'lobby';
    this.game = '';
    for (const x of this.members.values()) { if (x.id !== this.host) x.ready = false; x.st?.conn.send({ t: 'ended' }); }
    if (!quiet) this.changed();
  }

  say(c) {
    this.chat.push(c);
    if (this.chat.length > CHAT_KEEP) this.chat.shift();
    for (const x of this.members.values()) x.st?.conn.send({ t: 'chat', ...c });
  }

  humans() { return this.members.size; }
  waiting() { return [...this.members.values()].filter((x) => x.connected && x.id !== this.host && !x.ready); }

  // every few seconds: drop members gone past the grace time, close silent connections
  sweep() {
    const now = this.now();
    for (const m of [...this.members.values()]) {
      if (!m.connected && now - m.dropped > GRACE_MS) this.remove(m, 'left');
      else if (m.connected && now - m.seen > 60000) { m.st.conn.close(4004, 'silent'); }
    }
    return this.members.size > 0 || now - this.emptySince < EMPTY_MS;   // false: the room can go
  }

  // the team each person plays on: their choice, else the smaller team; bots fill after
  layout() {
    const s = this.settings, n = s.teamCount;
    const people = [...this.members.values()].sort((a, b) => a.joined - b.joined);
    const count = new Array(n).fill(0);
    for (const p of people) if (n && p.team != null) count[p.team]++;
    const slots = [];
    for (const p of people) {
      let team = null;
      if (n) {
        team = p.team;
        if (team == null) { team = count.indexOf(Math.min(...count)); count[team]++; }
      }
      slots.push({ kind: 'human', member: p.id, name: p.name, team, color: n ? s.teams[team].color : p.color, ready: p.id === this.host || p.ready, connected: p.connected, picked: p.team != null });
    }
    // (no bots here: they are the game's, which puts them in whichever teams are short of people. Listed
    // in the room they filled its columns and pushed people about; the room says how many there are)
    return slots;
  }

  view(forMember) {
    return {
      code: this.code, name: this.settings.name, access: this.access, host: this.host, phase: this.phase,
      settings: this.settings, version: this.version,
      password: forMember && forMember.id === this.host ? this.password : undefined,
      slots: this.layout(),
      members: [...this.members.values()].map((x) => ({ id: x.id, name: x.name, ready: x.id === this.host || x.ready, connected: x.connected, team: x.team })),
      waiting: this.waiting().length,
    };
  }

  // Members hear of changes at most every FLUSH_MS: each update is a view per member, so a
  // member toggling ready 30 times a second must not make 30 x 32 views a second.
  changed() {
    this.version++;
    if (this.dead || this.flushTimer) return;
    const wait = this.flushAt + FLUSH_MS - this.now();
    if (wait <= 0) { this.flush(); return; }
    const timer = this.flushTimer = {};
    this.later(() => { if (this.flushTimer === timer) { this.flushTimer = null; this.flush(); } }, wait);
  }
  flush() {
    if (this.dead) return;
    this.flushAt = this.now();
    for (const x of this.members.values()) x.st?.conn.send({ t: 'room', room: this.view(x) });
    this.onChange(this);
  }

  // the master list's entry (null: not listed)
  entry() {
    if (this.access === 'invite' || !this.host) return null;
    const s = this.settings;
    const hostName = this.members.get(this.host)?.name || '';
    return {
      code: this.code, name: s.name, hostName, access: this.access, phase: this.phase, mode: s.mode, version: s.version, v052: s.v052 || 0,
      map: s.map.kind === 'random' ? 'Random' : s.map.name, teamCount: s.teamCount,
      players: this.humans(), bots: s.bots, maxPlayers: s.maxPlayers, created: this.created,
      hostRtt: Number.isFinite(this.hostRtt) ? this.hostRtt : null,
      icons: this.layout().slice(0, 32).map((x) => [x.kind === 'bot' ? 'b' : 'h', x.team ?? -1, (x.color[0] << 16) | (x.color[1] << 8) | x.color[2]]),
    };
  }
}

// ---- the master list ----
// Every live room has a place here, listed or not (invite only, no host yet), so the room cap and
// the rooms-per-address cap count them all; a room that stops reporting goes after 45 s.
export const ROOMS_PER_IP = 4;
export class LobbyList {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.rooms = new Map();      // code -> { entry (null: not listed), at, ip }
    this.makes = new Map();      // ip -> [times]
  }
  prune() {
    const now = this.now();
    for (const [code, r] of this.rooms) if (now - r.at > 45000) this.rooms.delete(code);
  }
  count() { this.prune(); return this.rooms.size; }
  // a new room, made from ip (not listed until it reports an entry)
  open(code, ip) { this.rooms.set(code, { entry: null, at: this.now(), ip }); }
  // room makes per address: ROOMS_PER_IP open at once, 12 per 10 minutes
  allowMake(ip) {
    const now = this.now();
    this.prune();
    let open = 0;
    for (const r of this.rooms.values()) if (r.ip === ip) open++;
    if (open >= ROOMS_PER_IP) return false;
    const list = (this.makes.get(ip) || []).filter((t) => now - t < 600000);
    if (list.length >= 12) { this.makes.set(ip, list); return false; }
    list.push(now);
    this.makes.set(ip, list);
    if (this.makes.size > 20000) this.makes.delete(this.makes.keys().next().value);
    return true;
  }
  // a room's report: entry null and alive = not listed but still there; alive false = gone
  update(code, entry, alive = !!entry) {
    if (!alive) { this.rooms.delete(code); return; }
    const old = this.rooms.get(code);
    this.rooms.set(code, { entry: entry && typeof entry === 'object' && !entry.hidden ? entry : null, at: this.now(), ip: old ? old.ip : '' });
  }
  list(q) {
    const now = this.now();
    const words = cleanText(q, 60).toLowerCase().split(' ').filter(Boolean);
    const out = [];
    for (const [code, r] of this.rooms) {
      if (now - r.at > 45000) { this.rooms.delete(code); continue; }
      const e = r.entry;
      if (!e) continue;
      const hay = `${e.name} ${e.hostName} ${e.mode} ${e.map} ${e.version || '0.75'}`.toLowerCase();
      if (words.every((w) => hay.includes(w))) out.push(e);
    }
    return out.sort((a, b) => b.players - a.players || a.created - b.created).slice(0, 200);
  }
}

// ---- high scores ----
// Each finished round goes in as one player's result. A start token (signed, used once, a day at
// most) is fetched when the round begins; a round may not claim more time than has passed since,
// nor more than one kill (or death) a second. store: { add(row, nonce), rows(since), used?(nonce) }
// (async or not); used() is for a store that keeps used tokens across restarts.
// NAMES: nameOk(name) says whether a name may be kept (the Worker's names.js and its NAME_RULES;
// without one every name passes). A refused name's address is ignored for IGNORE_MS, first
// offence: store.ignore(ip, until) / store.ignored(ip, now) keep that where the store can, and
// this object remembers it as well.
export const IGNORE_MS = 20 * 24 * 3600 * 1000;
export class Scores {
  constructor({ now = () => Date.now(), rand = Math.random, sign, store, nameOk = () => true }) {
    this.nameOk = nameOk;
    this.ignoredHere = new Map();  // ip -> until
    this.now = now;
    this.rand = rand;
    this.sign = sign;            // async (text) -> hex signature
    this.store = store;
    this.used = new Map();       // token -> time
    this.limits = new Map();     // ip:kind -> [times]
    this.tables = new Map();     // period:mode -> { at, data } (a table is made at most every TABLE_MS)
  }
  limited(kind, ip, max) {
    const k = kind + ':' + ip, now = this.now();
    const l = (this.limits.get(k) || []).filter((t) => now - t < 600000);
    // (a refused request is not counted: the list stays at max, however hard someone knocks)
    if (l.length >= max) { this.limits.set(k, l); return true; }
    l.push(now);
    this.limits.set(k, l);
    if (this.limits.size > 50000) this.limits.delete(this.limits.keys().next().value);
    return false;
  }
  async isIgnored(ip) {
    const now = this.now(), until = this.ignoredHere.get(ip);
    if (until !== undefined && until > now) return true;
    if (until !== undefined) this.ignoredHere.delete(ip);
    return !!(this.store.ignored && await this.store.ignored(ip, now));
  }
  async ignore(ip) {
    const until = this.now() + IGNORE_MS;
    this.ignoredHere.set(ip, until);
    if (this.ignoredHere.size > 50000) this.ignoredHere.delete(this.ignoredHere.keys().next().value);
    if (this.store.ignore) await this.store.ignore(ip, until);
  }
  async start(ip, body) {
    if (await this.isIgnored(ip)) return { status: 403, data: { error: 'not recorded' } };
    if (this.limited('start', ip, 120)) return { status: 429, data: { error: 'slow down' } };
    const t = this.now(), nonce = randHex(18, this.rand);
    return { status: 200, data: { token: `${t}.${nonce}.${await this.sign(`s.${t}.${nonce}`)}` } };
  }
  async submit(ip, b) {
    if (await this.isIgnored(ip)) return { status: 403, data: { error: 'not recorded' } };
    if (!b || typeof b !== 'object') return { status: 400, data: { error: 'body' } };
    if (this.limited('submit', ip, 40)) return { status: 429, data: { error: 'slow down' } };
    const [t, nonce, sig] = String(prim(b.token) ?? '').split('.');
    const now = this.now();
    if (!t || !nonce || !sig || sig !== await this.sign(`s.${t}.${nonce}`)) return { status: 400, data: { error: 'token' } };
    if (!(now - Number(t) <= TOKEN_MS) || this.used.has(nonce)) return { status: 400, data: { error: 'token' } };
    if (this.store.used && await this.store.used(nonce)) return { status: 400, data: { error: 'token' } };
    const name = cleanText(b.name, 15);
    if (!name || /^\[B\]/i.test(name) || /^deuce$/i.test(name)) return { status: 400, data: { error: 'name' } };
    if (!this.nameOk(name)) { await this.ignore(ip); return { status: 400, data: { error: 'name' } }; }
    const mode = MODES.includes(b.mode) ? b.mode : null;
    if (!mode || mode === 'creative') return { status: 400, data: { error: 'mode' } };
    const secs = intIn(b.secs, 0, 86400, -1);
    const kills = intIn(b.kills, 0, 100000, -1), deaths = intIn(b.deaths, 0, 100000, -1);
    if (secs < 30 || kills < 0 || deaths < 0) return { status: 400, data: { error: 'numbers' } };
    if (secs > (now - Number(t)) / 1000 + 10 || kills > secs || deaths > secs) return { status: 400, data: { error: 'numbers' } };
    if (this.used.has(nonce)) return { status: 400, data: { error: 'token' } };   // (the same token twice at once)
    for (const [k, at] of this.used) { if (now - at > TOKEN_MS) this.used.delete(k); else break; }
    if (this.used.size >= USED_MAX) return { status: 503, data: { error: 'busy' } };   // (forgetting one would let it be used again)
    this.used.set(nonce, now);
    await this.store.add({ name, mode, kills, deaths, win: b.win ? 1 : 0, secs, bots: intIn(b.bots, 0, 32, 0), t: now }, nonce);
    this.tables.clear();
    return { status: 200, data: { ok: true } };
  }
  // anyone may ask, as often as they like: the table (every stored row read and added up) is
  // made again at most every TABLE_MS per period and mode
  async table(period, mode) {
    period = period === 'week' ? 'week' : 'all';
    mode = MODES.includes(mode) ? mode : 'all';
    const key = period + ':' + mode, now = this.now(), had = this.tables.get(key);
    if (had && now - had.at < TABLE_MS && now >= had.at) return { status: 200, data: had.data };
    const data = await this.makeTable(period, mode);
    this.tables.set(key, { at: now, data });
    return { status: 200, data };
  }
  async makeTable(period, mode) {
    const since = period === 'week' ? this.now() - 7 * 86400000 : 0;
    const rows = (await this.store.rows(since)) || [];
    const by = new Map();
    for (const r of rows) {
      if (r.t < since || (mode && mode !== 'all' && r.mode !== mode)) continue;
      const k = r.name.toLowerCase();
      const a = by.get(k) || { name: r.name, wins: 0, losses: 0, kills: 0, deaths: 0, games: 0 };
      a.name = r.name; a.games++; a.kills += r.kills; a.deaths += r.deaths;
      if (r.win) a.wins++; else a.losses++;
      by.set(k, a);
    }
    const out = [...by.values()].map((a) => ({ ...a, kd: Math.round((a.kills / Math.max(1, a.deaths)) * 100) / 100 }));
    out.sort((a, b) => b.wins - a.wins || b.kills - a.kills || a.deaths - b.deaths);
    return { rows: out.slice(0, 100) };
  }
}
