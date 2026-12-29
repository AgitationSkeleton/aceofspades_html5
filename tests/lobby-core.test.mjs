// node --test tests/lobby-core.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { Room, LobbyList, Scores, cleanSettings, newCode, cleanCode, isCode, ipKey, ROOMS_PER_IP, MAP_TYPES, MAP_THEMED, MAP_THEMES } from '../server/lobby-core.mjs';

let clock = 1e12;
const now = () => clock;
function conn(ip = '1.1.1.1') {
  const c = { ip, sent: [], closed: null, send(o) { this.sent.push(o); }, close(code) { this.closed = code; } };
  c.last = (t) => [...c.sent].reverse().find((o) => o.t === t);
  return c;
}
function join(room, name, extra = {}, ip) {
  const c = conn(ip);
  const st = room.attach(c);
  // (as the wrappers do: a closed connection is detached)
  c.close = (code) => { if (c.closed == null) { c.closed = code; room.detach(st); } };
  room.message(st, { t: 'hello', name, ...extra });
  return { c, st, id: c.last('welcome')?.you };
}
const make = () => new Room('ABCDE', { now, hostKey: 'k'.repeat(24), name: 'Test' });

test('the host key makes the first member host; others need a host to exist', () => {
  const r = make();
  const early = join(r, 'Early');
  assert.equal(early.c.closed, 4005);
  const h = join(r, 'Host', { hostKey: 'k'.repeat(24) });
  assert.equal(r.host, h.id);
  const m = join(r, 'Member', { hostKey: 'k'.repeat(24) });   // (the key is used up)
  assert.notEqual(r.host, m.id);
  assert.equal(r.members.size, 2);
});

test('names are cleaned and made unique; [B] is for bots only', () => {
  const r = make();
  join(r, 'Deuce', { hostKey: 'k'.repeat(24) });
  const a = join(r, '[B] deuce\u0007');
  assert.equal(r.members.get(a.id).name, 'deuce(2)');
});

test('teams: chosen, then balanced; bots belong to the game, not the room', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  r.message(h.st, { t: 'settings', settings: { mode: 'tdm', teamCount: 2, bots: 3 } });
  const a = join(r, 'A');
  r.message(a.st, { t: 'team', team: 0 });
  const slots = r.layout();
  const teams = slots.map((s) => s.team);
  assert.deepEqual(teams.slice(0, 2).sort(), [0, 1]);
  assert.ok(Math.abs(teams.filter((t) => t === 0).length - teams.filter((t) => t === 1).length) <= 1);
  assert.equal(slots.filter((s) => s.kind === 'bot').length, 0);
  assert.equal(slots.length, 2);
  // four teams: people spread over them
  r.message(h.st, { t: 'settings', settings: { mode: 'ctf', teamCount: 4, bots: 2 } });
  join(r, 'B'); join(r, 'C');
  r.message(a.st, { t: 'team', team: null });
  assert.equal(new Set(r.layout().map((s) => s.team)).size, 4);
  // DM: no teams
  r.message(h.st, { t: 'settings', settings: { mode: 'dm', teamCount: 4 } });
  assert.equal(r.settings.teamCount, 0);
  assert.ok(r.layout().every((s) => s.team === null));
});

test('ready rule, start, live hands members the game code, ended returns to the lobby', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  const a = join(r, 'A');
  r.message(h.st, { t: 'start' });
  assert.equal(r.phase, 'lobby');
  assert.equal(h.c.last('error').reason, 'not ready');
  r.message(a.st, { t: 'ready', ready: true });
  r.message(a.st, { t: 'start' });      // not the host
  assert.equal(r.phase, 'lobby');
  r.message(h.st, { t: 'start' });
  assert.equal(r.phase, 'starting');
  r.message(h.st, { t: 'live', game: 'QWER' });
  assert.equal(r.phase, 'playing');
  assert.equal(a.c.last('start').game, 'QWER');
  const late = join(r, 'Late');
  assert.equal(late.c.last('start').game, 'QWER');   // drop-in
  r.message(h.st, { t: 'ended' });
  assert.equal(r.phase, 'lobby');
  assert.ok(a.c.last('ended'));
  assert.equal(r.members.get(a.id).ready, false);
});

test('passwords, kicks and bans', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  r.message(h.st, { t: 'access', access: 'password', password: 'pw' });
  assert.equal(join(r, 'X', { password: 'no' }, '2.2.2.2').c.closed, 4001);
  const a = join(r, 'A', { password: 'pw' }, '3.3.3.3');
  assert.ok(a.id);
  r.message(h.st, { t: 'kick', member: a.id });
  assert.equal(a.c.closed, 4003);
  assert.equal(join(r, 'A2', { password: 'pw' }, '3.3.3.3').c.closed, 4003);
  for (let i = 0; i < 8; i++) join(r, 'G', { password: 'x' + i }, '4.4.4.4');
  assert.equal(join(r, 'G', { password: 'pw' }, '4.4.4.4').c.closed, 4007);
  // invite-only rooms are not listed
  assert.ok(r.entry());
  r.message(h.st, { t: 'access', access: 'invite' });
  assert.equal(r.entry(), null);
});

test('a dropped member comes back with the token; the host leaving hands off', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  clock += 10;
  const a = join(r, 'A');
  const token = a.c.last('welcome').token;
  r.detach(a.st);
  clock += 5000;
  const back = join(r, 'A', { token });
  assert.equal(back.id, a.id);
  r.message(h.st, { t: 'leave' });
  assert.equal(r.host, a.id);
  r.message(back.st, { t: 'leave' });
  assert.equal(r.members.size, 0);
  clock += 61000;
  assert.equal(r.sweep(), false);
});

test('chat is limited and kept for newcomers', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  for (let i = 0; i < 7; i++) r.message(h.st, { t: 'chat', text: 'hi ' + i });
  assert.equal(r.chat.filter((c) => c.from === h.id).length, 5);
  const a = join(r, 'A');
  assert.equal(a.c.sent.filter((o) => o.t === 'chat' && o.from === h.id).length, 5);
});

test('bad messages do nothing', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  for (const o of [null, 1, 'x', [], { t: 1 }, { t: 'settings', settings: { toString: 1, mode: { a: 1 }, teams: 'x', map: { kind: 'random', seed: { a: 1 } } } }, { t: 'kick', member: { a: 1 } }, { t: 'team', team: { a: 1 } }, { t: 'live', game: { a: 1 } }]) r.message(h.st, o);
  assert.equal(r.settings.mode, 'ctf');
  assert.equal(r.settings.map.seed, 0);
});

test('settings are clamped', () => {
  const s = cleanSettings({ mode: 'tdm', teamCount: 9, bots: 99, maxPlayers: 1, timeLimit: -5, teams: [{ name: 'X'.repeat(30), color: [999, -1, 'a'] }] });
  assert.equal(s.teamCount, 4);
  assert.equal(s.bots, 24);
  assert.equal(s.maxPlayers, 2);
  assert.equal(s.timeLimit, 0);
  assert.equal(s.teams[0].name.length, 10);
  assert.deepEqual(s.teams[0].color, [255, 0, 0]);
});

test('version: 0.75 by default, 0.52 kept (rifle only), anything else 0.75; rooms list it', () => {
  assert.equal(cleanSettings({}).version, '0.75');
  assert.equal(cleanSettings({ version: '0.75' }).version, '0.75');
  for (const v of ['0.76', '1.0', 52, null, { toString: () => '0.52' }, ['0.52'], '0.52 ']) assert.equal(cleanSettings({ version: v }).version, '0.75');
  const old = cleanSettings({ version: '0.52', off: 0 });
  assert.equal(old.version, '0.52');
  assert.equal(old.off, 6);   // (0.52's only gun is the rifle: SMG and shotgun off)
  assert.equal(cleanSettings({ version: '0.52', off: 33 }).off, 39);
  assert.equal(cleanSettings({ version: '0.75', off: 0 }).off, 0);
  assert.equal(cleanSettings({ version: '0.52', sprintFire: true }).sprintFire, false);   // (no sprint in 0.52)
  assert.equal(cleanSettings({ version: '0.75', sprintFire: true }).sprintFire, true);
  // an update without a version (an older page) keeps the room's; a new one replaces it
  assert.equal(cleanSettings({ name: 'x' }, old).version, '0.52');
  assert.equal(cleanSettings({ version: '0.75' }, old).version, '0.75');
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  assert.equal(r.entry().version, '0.75');
  r.message(h.st, { t: 'settings', settings: { ...r.settings, version: '0.52' } });
  assert.equal(r.settings.version, '0.52');
  assert.equal(r.entry().version, '0.52');
  const l = new LobbyList({ now });
  l.update('AAAAA', r.entry());
  l.update('BBBBB', { name: 'Other', hostName: 'B', mode: 'ctf', map: 'M', players: 0, created: 3 });
  assert.equal(l.list('0.52').length, 1);
  assert.equal(l.list('0.52')[0].version, '0.52');
  assert.equal(l.list('0.75')[0].name, 'Other');   // (no version: a 0.75 room)
});

test('0.52 rules (v052): all but melee damage by default, checked, kept by older pages, 0 in 0.75; the ticks decide rifle only and sprint', () => {
  assert.equal(cleanSettings({ version: '0.52' }).v052, 255);
  assert.equal(cleanSettings({ version: '0.75', v052: 511 }).v052, 0);
  assert.equal(cleanSettings({ version: '0.52', v052: 511 }).v052, 511);
  assert.equal(cleanSettings({ version: '0.52', v052: 99999 }).v052, 511);
  assert.equal(cleanSettings({ version: '0.52', v052: -4 }).v052, 0);
  assert.equal(cleanSettings({ version: '0.52', v052: 'x' }).v052, 255);
  assert.equal(cleanSettings({ version: '0.52', v052: 0 }).v052, 0);
  // rifle only (2) off: the SMG and shotgun stay; no sprint (4) off: fire while sprinting may stay
  assert.equal(cleanSettings({ version: '0.52', v052: 255 - 2, off: 0 }).off, 0);
  assert.equal(cleanSettings({ version: '0.52', v052: 255 - 4, sprintFire: true }).sprintFire, true);
  assert.equal(cleanSettings({ version: '0.52', v052: 255, sprintFire: true }).sprintFire, false);
  // an update without v052 (an older page) keeps the room's
  const old = cleanSettings({ version: '0.52', v052: 256 + 1 });
  assert.equal(cleanSettings({ version: '0.52' }, old).v052, 257);
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  r.message(h.st, { t: 'settings', settings: { ...r.settings, version: '0.52', v052: 300 } });
  assert.equal(r.settings.v052, 300);
  assert.equal(r.entry().v052, 300);
});

test('Zombie Infection settings: two teams, the Zombies in gray by default, Last Man Standing options', () => {
  const s = cleanSettings({ mode: 'zombie', teamCount: 4, timeLimit: 3, lmsReveal: false });
  assert.equal(s.mode, 'zombie');
  assert.equal(s.teamCount, 2);
  assert.equal(s.timeLimit, 3);
  assert.deepEqual(s.teams[1], { name: 'Zombies', color: [128, 128, 128] });
  assert.deepEqual(s.teams[0], { name: 'Blue', color: [0, 0, 255] });
  assert.equal(s.lmsBonus, true);
  assert.equal(s.lmsReveal, false);
  const named = cleanSettings({ mode: 'zombie', teams: [{ name: 'Humans' }, { name: 'Ghouls', color: [0, 90, 0] }] });
  assert.deepEqual(named.teams.slice(0, 2).map((t) => t.name), ['Humans', 'Ghouls']);
  assert.deepEqual(named.teams[1].color, [0, 90, 0]);
  assert.equal(cleanSettings({ mode: 'ctf' }).teams[1].name, 'Green');
});

test('random map settings: type and theme whitelisted, the same ids as web/mapgen/meta.js', () => {
  const r = (map) => cleanSettings({ map: { kind: 'random', seed: 7, size: 'large', ...map } }).map;
  assert.deepEqual(r({ type: 'city', theme: 'snow' }), { kind: 'random', seed: 7, size: 'large', type: 'city', theme: 'normal' });
  assert.deepEqual(r({ type: 'canyon', theme: 'hell' }), { kind: 'random', seed: 7, size: 'large', type: 'canyon', theme: 'hell' });
  // (Surprise me and a random theme stay as chosen: picked as the game starts, with the seed)
  assert.deepEqual(r({ type: 'any', theme: 'random' }), { kind: 'random', seed: 7, size: 'large', type: 'any', theme: 'random' });
  assert.deepEqual(r({ type: 'city', theme: 'random' }), { kind: 'random', seed: 7, size: 'large', type: 'city', theme: 'normal' });
  assert.deepEqual(r({ type: { a: 1 }, theme: ['hell'] }), { kind: 'random', seed: 7, size: 'large', type: 'classic', theme: 'normal' });
  assert.deepEqual(r({}), { kind: 'random', seed: 7, size: 'large', type: 'classic', theme: 'normal' });
  const ctx = { self: null };
  ctx.self = ctx;
  vm.runInNewContext(fs.readFileSync(new URL('../web/mapgen/meta.js', import.meta.url), 'utf8'), ctx);
  const meta = ctx.MAPMETA;
  assert.deepEqual(MAP_TYPES, [...meta.types.map((t) => t.id)]);
  assert.deepEqual(MAP_THEMED, [...meta.types.filter((t) => t.themed).map((t) => t.id)]);
  assert.deepEqual(MAP_THEMES, [...meta.themeIds]);
});

test('list: search, invite rooms hidden, stale entries dropped; make limits', () => {
  const l = new LobbyList({ now });
  l.update('AAAAA', { name: 'Alpha fun', hostName: 'Ann', mode: 'tdm', map: 'Random', players: 2, created: 1 });
  l.update('BBBBB', { name: 'Beta', hostName: 'Bob', mode: 'ctf', map: 'Hallway', players: 1, created: 2 });
  assert.equal(l.list('').length, 2);
  assert.equal(l.list('ann tdm').length, 1);
  assert.equal(l.list('hallway')[0].name, 'Beta');
  clock += 46000;
  assert.equal(l.list('').length, 0);
  for (let i = 0; i < 12; i++) assert.ok(l.allowMake('9.9.9.9'));
  assert.equal(l.allowMake('9.9.9.9'), false);
  assert.equal(cleanCode('ab-c1d0e9'), 'ABCDE');
  assert.match(newCode(() => false), /^[2-9A-Z]{5}$/);
});

test('scores: a name the rules refuse is not kept, and its address is ignored for 20 days', async () => {
  const rows = [], ignoredAt = [];
  const sc = new Scores({ now, sign: async (t) => 'sig' + t.length + t.slice(-4), nameOk: (n) => !/zorp/i.test(n),
    store: { rows: () => rows, add: (r) => { rows.push(r); }, ignore: (ip, until) => { ignoredAt.push([ip, until]); } } });
  const t1 = (await sc.start('5.5.5.1', {})).data.token, t2 = (await sc.start('5.5.5.2', {})).data.token;
  clock += 120000;
  const base = { name: 'Ann', mode: 'tdm', kills: 10, deaths: 3, win: true, secs: 100 };
  assert.equal((await sc.submit('5.5.5.1', { ...base, token: t1, name: 'ZORPy' })).status, 400);
  assert.equal(ignoredAt.length, 1);
  assert.equal(ignoredAt[0][1] - now(), 20 * 24 * 3600 * 1000);
  assert.equal((await sc.start('5.5.5.1', {})).status, 403);                     // ignored: no new token
  assert.equal((await sc.submit('5.5.5.1', { ...base, token: t1 })).status, 403); // nor a result, whatever the name
  assert.equal((await sc.submit('5.5.5.2', { ...base, token: t2 })).status, 200); // another address is fine
  clock += 20 * 24 * 3600 * 1000 + 1000;
  assert.equal((await sc.start('5.5.5.1', {})).status, 200);                     // 20 days later, it is over
});

test('scores: tokens, checks, table', async () => {
  let rows = [];
  const sc = new Scores({ now, sign: async (t) => 'sig' + t.length + t.slice(-4), store: { rows: (since) => rows.filter((r) => r.t >= since), add: (r) => { rows.push(r); } } });
  const { data } = await sc.start('1.1.1.1', {});
  const base = { token: data.token, name: 'Ann', mode: 'tdm', kills: 10, deaths: 3, win: true, secs: 100 };
  assert.equal((await sc.submit('1.1.1.1', base)).status, 400);   // no time has passed
  clock += 120000;
  assert.equal((await sc.submit('1.1.1.1', { ...base, kills: 1000 })).status, 400);   // over one a second
  assert.equal((await sc.submit('1.1.1.1', { ...base, token: data.token.replace(/.$/, 'x') })).status, 400);
  assert.equal((await sc.submit('1.1.1.1', { ...base, name: '[B] King' })).status, 400);
  assert.equal((await sc.submit('1.1.1.1', { ...base, mode: 'creative' })).status, 400);
  assert.equal((await sc.submit('1.1.1.1', { ...base, mode: 'nonsense' })).status, 400);
  assert.equal((await sc.submit('1.1.1.1', base)).status, 200);
  assert.equal((await sc.submit('1.1.1.1', base)).status, 400);   // used once
  const t2 = (await sc.start('1.1.1.1', {})).data.token;
  clock += 60000;
  await sc.submit('1.1.1.1', { ...base, token: t2, win: false, kills: 2, deaths: 5, secs: 50 });
  const tab = (await sc.table('all', 'all')).data.rows;
  assert.deepEqual(tab[0], { name: 'Ann', wins: 1, losses: 1, kills: 12, deaths: 8, games: 2, kd: 1.5 });
  assert.equal((await sc.table('all', 'dm')).data.rows.length, 0);
  clock += 8 * 86400000;
  assert.equal((await sc.table('week', 'all')).data.rows.length, 0);
});
// ---- security limits ----
test('connections waiting for their hello are capped per address and per room', () => {
  const r = make();
  join(r, 'H', { hostKey: 'k'.repeat(24) });
  const sts = [];
  for (let i = 0; i < 4; i++) sts.push(r.attach(conn('5.5.5.5')));
  assert.ok(sts.every(Boolean));
  assert.equal(r.attach(conn('5.5.5.5')), null);
  r.detach(sts[0]);
  assert.ok(r.attach(conn('5.5.5.5')));
  for (let i = 0; i < 40; i++) r.attach(conn('6.6.6.' + i));
  assert.equal(r.pending, 32);
  // a hello takes a connection off the waiting count
  const before = r.pending;
  r.message(sts[1], { t: 'hello', name: 'W' });
  assert.equal(r.pending, before - 1);
  r.detach(sts[1]);
  assert.equal(r.pending, before - 1);   // (counted once)
});

test('room updates are coalesced: a member spamming ready does not send a view per message', () => {
  const later = [];
  const r = new Room('ABCDE', { now, hostKey: 'k'.repeat(24), later: (fn, ms) => later.push({ fn, ms }) });
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  const a = join(r, 'A');
  const n0 = h.c.sent.filter((o) => o.t === 'room').length;
  for (let i = 0; i < 29; i++) r.message(a.st, { t: 'ready', ready: i % 2 === 0 });
  assert.ok(h.c.sent.filter((o) => o.t === 'room').length - n0 <= 1);
  assert.ok(later.length <= 1);
  clock += 1000;
  for (const l of later.splice(0)) l.fn();
  const last = h.c.last('room');
  assert.equal(last.room.members.find((m) => m.id === a.id).ready, true);   // (the latest state goes out)
  // a disposed room sends nothing more
  r.dispose();
  const n1 = h.c.sent.length;
  r.message(a.st, { t: 'ready', ready: false });
  for (const l of later.splice(0)) l.fn();
  assert.equal(h.c.sent.filter((o) => o.t === 'room').length, h.c.sent.slice(0, n1).filter((o) => o.t === 'room').length);
});

test('password guessing from many addresses is bounded; kicks are capped', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  r.message(h.st, { t: 'access', access: 'password', password: 'pw' });
  for (let i = 0; i < 256; i++) assert.equal(join(r, 'G', { password: 'x' }, `10.0.${i >> 8}.${i & 255}`).c.closed, 4001);
  assert.equal(join(r, 'G', { password: 'pw' }, '11.0.0.1').c.closed, 4007);
  assert.equal(r.wrong.size, 256);
  // a member coming back with their token is not asked again
  r.message(h.st, { t: 'access', access: 'public' });
  const a = join(r, 'A', {}, '12.0.0.1');
  r.message(h.st, { t: 'access', access: 'password', password: 'pw' });
  r.detach(a.st);
  assert.equal(join(r, 'A', { token: a.c.last('welcome').token }, '12.0.0.1').id, a.id);
  for (let i = 0; i < 600; i++) r.bans.add('t' + i);
  r.message(h.st, { t: 'kick', member: a.id });
  assert.ok(r.bans.size <= 513);
  assert.ok(r.bans.has('ip:12.0.0.1'));
});

test('a kicked or replaced connection can do nothing more; a room left hostless gets one back', () => {
  const r = make();
  const h = join(r, 'H', { hostKey: 'k'.repeat(24) });
  clock += 10;
  const a = join(r, 'A');
  const token = a.c.last('welcome').token;
  const b2 = join(r, 'A', { token });   // the same member on a new connection
  assert.equal(b2.id, a.id);
  r.message(a.st, { t: 'ready', ready: true });   // (the old connection)
  assert.equal(r.members.get(a.id).ready, false);
  // everyone drops, the host goes for good: the first one back hosts
  r.detach(b2.st); r.detach(h.st);
  clock += 16000;
  r.sweep();
  assert.equal(r.members.size, 0);
  const r2 = make();
  const h2 = join(r2, 'H', { hostKey: 'k'.repeat(24) });
  clock += 10;
  const m2 = join(r2, 'M');
  r2.detach(m2.st);
  r2.message(h2.st, { t: 'leave' });
  assert.equal(r2.host, 0);
  const back = join(r2, 'M', { token: m2.c.last('welcome').token });
  assert.equal(r2.host, back.id);
  assert.equal(cleanSettings({}).name, 'Online game');
  assert.equal(join(r2, '[B][B] King').c.last('welcome').room.members.at(-1).name, 'King');
});

test('codes and addresses', () => {
  assert.ok(isCode('ABCDE'));
  for (const c of ['ABCD', 'ABCDEF', 'abcde', 'ABCD0', '', null, ['ABCDE']]) assert.equal(isCode(c), false);
  assert.equal(ipKey('2001:db8:1:2:3:4:5:6'), ipKey('2001:db8:1:2:ffff::1'));
  assert.equal(ipKey('2001:db8:1:2::9'), '2001:db8:1:2::/64');
  assert.notEqual(ipKey('2001:db8:1:3::9'), ipKey('2001:db8:1:2::9'));
  assert.equal(ipKey('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(ipKey('1.2.3.4'), '1.2.3.4');
});

test('list: every live room counts (listed or not), per address and in all', () => {
  const l = new LobbyList({ now });
  for (let i = 0; i < ROOMS_PER_IP; i++) { assert.ok(l.allowMake('7.7.7.7')); l.open('CCCC' + (i + 2), '7.7.7.7'); }
  assert.equal(l.allowMake('7.7.7.7'), false);           // (rooms open at once)
  assert.equal(l.count(), ROOMS_PER_IP);
  l.update('CCCC2', null, true);                         // invite only: still there, not listed
  l.update('CCCC3', { name: 'x', hostName: '', mode: 'dm', map: 'Random', players: 1, created: 1, hidden: true }, true);
  assert.equal(l.list('').length, 0);
  assert.equal(l.count(), ROOMS_PER_IP);
  l.update('CCCC4', null, false);                        // gone
  assert.equal(l.count(), ROOMS_PER_IP - 1);
  assert.ok(l.allowMake('7.7.7.7'));
  clock += 46000;                                        // rooms that stop reporting go
  assert.equal(l.count(), 0);
});

test('scores: refused requests are not stored, deaths are bounded, tokens stay used, tables are cached', async () => {
  let rows = [], usedStore = new Set(), reads = 0;
  const store = { rows: (since) => { reads++; return rows.filter((r) => r.t >= since); }, add: (r, nonce) => { rows.push(r); usedStore.add(nonce); }, used: (n) => usedStore.has(n) };
  const mk = () => new Scores({ now, sign: async (t) => 'sig' + t.length + t.slice(-4), store });
  let sc = mk();
  for (let i = 0; i < 1000; i++) await sc.start('8.8.8.8', {});
  assert.ok(sc.limits.get('start:8.8.8.8').length <= 120);
  sc = mk();
  const tok = (await sc.start('8.8.8.9', {})).data.token;
  clock += 200000;
  const base = { token: tok, name: 'Bea', mode: 'dm', kills: 5, deaths: 3, win: false, secs: 100 };
  assert.equal((await sc.submit('8.8.8.9', { ...base, deaths: 101 })).status, 400);
  assert.equal((await sc.submit('8.8.8.9', base)).status, 200);
  sc = mk();   // (a restart: the store remembers the token)
  assert.equal((await sc.submit('8.8.8.9', base)).status, 400);
  reads = 0;
  for (let i = 0; i < 50; i++) await sc.table('all', i % 2 ? 'all' : 'nonsense' + i);
  assert.equal(reads, 1);   // (unknown modes are 'all'; one read for them all)
  const t2 = (await sc.start('8.8.8.9', {})).data.token;
  clock += 200000;
  assert.equal((await sc.submit('8.8.8.9', { ...base, token: t2 })).status, 200);
  assert.equal((await sc.table('all', 'all')).data.rows[0].games, 2);   // (a new score clears the cache)
});
