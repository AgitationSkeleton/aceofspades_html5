// The LAN host's game server: SpadesX (GPL-3, hostserver/) compiled to WebAssembly, run in this
// Web Worker so the host's own game and a background tab do not slow it down.
//
// Page -> worker:
//   { type: 'start', config: {name, mode, rounds, capLimit, team1, team2, teamCount, team3, team4, motd[], bots, skill, fragLimit, timeLimit, off, friendlyFire, fallDamage, sprintFire, blockPhysics, lmsBonus, lmsReveal},
//     map: {name, vxl: ArrayBuffer, toml?} | {random: seed, size, type, theme} }   (web/mapgen/meta.js lists types)
//   mode: ctf | babel | tdm | dm | creative | zombie; off: bits for what may not be used (hostserver/web/extras.h)
//   (zombie: Zombie Infection; timeLimit is its round time, lmsBonus / lmsReveal its Last Man Standing options)
//   { type: 'packet', id, bytes }   a datagram from player link `id`
//   { type: 'stop' }
//   { type: 'test', id, op, args: [a, b, c, d] }   (tests: host_test in hostserver/web/extras.c; the
//   answer comes back as the log line "TEST id value")
// Worker -> page:
//   { type: 'ready' } | { type: 'error', message } | { type: 'stopped' }
//   { type: 'packet', id, bytes }   a datagram to player link `id`
//   { type: 'status', players, bots, running }   (players includes bots)
//   { type: 'log', text }
'use strict';
importScripts('host/host.js');

const MODES = ['ctf', 'babel', 'tdm', 'dm', 'creative', 'zombie'];   // (extras.h EX_*)
let mod = null;
let tickTimer = 0, statusTimer = 0;
const early = [];   // datagrams that arrive before the server is up

const tomlStr = (s) => '"' + String(s).replace(/[\\"]/g, (c) => '\\' + c).replace(/[\x00-\x1f\x7f]/g, '') + '"';
const rgb = (c) => `[${c.map((v) => Math.max(0, Math.min(255, v | 0))).join(', ')}]`;

function configToml(c, mapName) {
  return [
    '[server]',
    `name = ${tomlStr(c.name)}`,
    'port = 32887',
    // (TDM, DM and Creative run on CTF; extras.c takes the objectives away)
    `gamemode = ${c.mode === 'babel' ? 2 : 0}`,
    `capture_limit = ${Math.max(1, Math.min(50, c.capLimit | 0 || 10))}`,
    'master = false',
    `maps = [${tomlStr(mapName)}]`,
    'map_rotation_mode = "toml"',
    `welcome_messages = [${(c.motd || []).map(tomlStr).join(', ')}]`,
    'periodic_messages = []',
    '',
    '[teams]',
    `team1 = { name = ${tomlStr(c.team1?.name || 'Blue')}, color = ${rgb(c.team1?.color || [0, 0, 255])} }`,
    `team2 = { name = ${tomlStr(c.team2?.name || (c.mode === 'zombie' ? 'Zombies' : 'Green'))}, color = ${rgb(c.team2?.color || (c.mode === 'zombie' ? [128, 128, 128] : [0, 255, 0]))} }`,
    '',
    // nobody can log in as staff: random passwords the host never needs
    '[passwords]',
    ...['manager', 'admin', 'moderator', 'guard', 'trusted'].map((r) => `${r} = ${tomlStr(crypto.randomUUID())}`),
    '',
  ].join('\n');
}

// a map loaded from a file has no SpadesX map settings: classic spawn areas (pyspades' defaults:
// blue along the west edge, green along the east)
const defaultMapToml = (name) => [
  '[map]', `author = "?"`, `description = ${tomlStr(name)}`, '',
  '[spawnpoints]',
  'team1 = { start = [0, 128, 1], end = [63, 383, 1] }',
  'team2 = { start = [384, 128, 1], end = [447, 383, 1] }', '',
].join('\n');

async function start(msg) {
  const logs = [];
  const log = (t) => { logs.push(t); if (logs.length > 40) logs.shift(); postMessage({ type: 'log', text: String(t).replace(/\x1b\[[0-9;]*m/g, '') }); };
  try {
    mod = await createHost({
      locateFile: (f) => 'host/' + f,
      print: log,
      printErr: log,
      noInitialRun: true,
    });
  } catch (e) {
    postMessage({ type: 'error', message: 'Server failed to load: ' + e.message });
    return;
  }
  let env = null, spawns = null, makeMap = null;
  if (msg.map.random != null) {   // a fresh random map (mapgen/*.js): only the files its type needs
    postMessage({ type: 'log', text: 'Making a random map...' });
    importScripts('mapgen/meta.js');
    const type = self.MAPMETA.byId[msg.map.type] ? msg.map.type : 'classic';
    importScripts('mapgen/core.js', 'mapgen/themes.js', 'mapgen/flora.js', ...self.MAPMETA.files(type).map((f) => 'mapgen/' + f));
    const opts = { seed: msg.map.random, size: msg.map.size, type, theme: msg.map.theme, teams: msg.config.teamCount, log };
    let g;
    try {
      g = self.MAPGEN.generate(opts);
    } catch (e) {   // a bug in a new map type: the classic map instead
      log('Map: ' + type + ' failed (' + e.message + '), making the classic map');
      importScripts('mapgen/terrain.js', 'mapgen/natural.js');
      g = self.MAPGEN.generate({ ...opts, type: 'classic', theme: 'normal' });
    }
    log(`Map: ${g.name}, ${g.ms} ms`);
    // a new map of the same kind for each round (the host option, on unless switched off)
    if (msg.config.rotate !== false) {
      makeMap = () => {
        const seed = (Math.random() * 2 ** 32) >>> 0;
        try { return self.MAPGEN.generate({ ...opts, seed }); } catch (e) { log('Map: a new map failed (' + e.message + ')'); return null; }
      };
    }
    msg.map = { name: g.name, vxl: g.vxl.buffer, toml: g.toml };
    env = g.env;
    spawns = g.spawns;
    g = null;   // (the voxel grid went with generate(); only the .vxl bytes stay)
  }
  if (!env && msg.map.env) env = msg.map.env;   // (a saved level that keeps its lava or snow)
  const name = String(msg.map.name || 'map').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 19) || 'map';
  mod.FS.writeFile('/config.toml', configToml(msg.config, name));
  mod.FS.writeFile(`/${name}.vxl`, new Uint8Array(msg.map.vxl));
  mod.FS.writeFile(`/${name}.toml`, msg.map.toml || defaultMapToml(name));
  mod.hostSend = (id, bytes) => postMessage({ type: 'packet', id, bytes }, [bytes.buffer]);
  try {
    mod.callMain([]);
  } catch (e) {
    // exit() in the server: a bad map or setting
    postMessage({ type: 'error', message: 'The server stopped: ' + (logs.filter((l) => /error/i.test(l)).pop() || e.message || e) });
    return;
  }
  if (!mod._host_running()) {
    postMessage({ type: 'error', message: 'The server stopped: ' + (logs.filter((l) => /error|warning/i.test(l)).pop() || 'unknown error') });
    return;
  }
  const c = msg.config;
  // 3 and 4 team games: teams 3 and 4 (red and yellow unless chosen)
  const rgbInt = (a, d) => { const v = Array.isArray(a) ? a : d; return ((v[0] & 255) << 16) | ((v[1] & 255) << 8) | (v[2] & 255); };
  const tname = (t, d) => String(t?.name || d).replace(/[^\x21-\x7e]/g, '').slice(0, 10) || d;
  // the random map's spawn areas for all four teams (west, east, north, south)
  if (spawns && mod._host_area) {
    for (let t = 0; t < 4; t++) mod.ccall('host_area', null, ['number', 'number', 'number', 'number', 'number'], [t, ...spawns[t]]);
  }
  mod.ccall('host_teams', null, ['number', 'number', 'number', 'string', 'string'],
    [Math.max(c.mode === 'creative' ? 1 : 2, Math.min(4, c.teamCount | 0 || 2)), rgbInt(c.team3?.color, [255, 0, 0]), rgbInt(c.team4?.color, [255, 230, 0]), tname(c.team3, 'Red'), tname(c.team4, 'Yellow')]);
  // what the clients should show: snow, and lava (a glowing liquid; the map's water damage hurts)
  if (env && mod._host_env) mod.ccall('host_env', null, ['number', 'number'], [env.snow ? 1 : 0, env.lava ? 1 : 0]);
  // rules: bit 0 = guns fire while sprinting (off: vanilla), bit 1 = no block physics; Zombie Infection:
  // bit 2 = the Last Man Standing bonus, bit 3 = the last man shows on everyone's map; bit 4 = the 0.52
  // rules (Ace of Spades Beta 0.52; docs/AOS-052.md), with c.v052 saying which of them (V052_* in
  // hostserver/web/extras.h: 1 rifle damage, 2 rifle only, 4 no sprint, 8 fall damage, 16 three-hit
  // blocks, 32 pickaxe, 64 spread, 128 ammo, 256 melee damage; none given: all but the last)
  const zombie = c.mode === 'zombie', v052 = c.version === '0.52';
  const v052rules = v052 ? (Number.isInteger(c.v052) ? c.v052 & 511 : 255) : 0;
  if (mod._host_v052) mod._host_v052(v052rules);
  if (mod._host_rules) mod._host_rules((c.sprintFire && !(v052rules & 4) ? 1 : 0) | (c.blockPhysics === false || c.mode === 'babel' ? 2 : 0) | (zombie && c.lmsBonus !== false ? 4 : 0) | (zombie && c.lmsReveal !== false ? 8 : 0) | (v052 ? 16 : 0) | (zombie && c.zombieBuild ? 32 : 0) | (c.ledge ? 64 : 0) | (c.sprintClimb ? 128 : 0));
  mod._host_extras(Math.max(0, MODES.indexOf(c.mode)), c.bots | 0, c.skill | 0 || 45, c.fragLimit | 0, c.timeLimit | 0, (c.off | 0) | (v052rules & 2 ? 6 : 0), c.friendlyFire ? 1 : 0, c.fallDamage === false ? 0 : 1);
  // the room's number of rounds (0: no end): after the last one the page takes everybody back to the room
  if (mod._host_round_limit) mod._host_round_limit(Math.max(0, Math.min(99, c.rounds | 0)));
  for (const p of early.splice(0)) mod.hostDeliver(p.id, p.bytes);
  // a round is over: the next one on a new map (the file the server loads is written over; its spawn
  // areas and weather go with it), made during the 8 s between rounds
  const nextMap = () => {
    if (!mod._host_map_wanted || !mod._host_map_wanted()) return;
    const g = makeMap ? makeMap() : null;
    if (g) {
      log(`Map: next round on ${g.name}, ${g.ms} ms`);
      mod.FS.writeFile(`/${name}.vxl`, g.vxl);
      mod.FS.writeFile(`/${name}.toml`, g.toml || defaultMapToml(name));
      if (g.spawns && mod._host_area) for (let t = 0; t < 4; t++) mod.ccall('host_area', null, ['number', 'number', 'number', 'number', 'number'], [t, ...g.spawns[t]]);
      if (mod._host_env) mod.ccall('host_env', null, ['number', 'number'], [g.env?.snow ? 1 : 0, g.env?.lava ? 1 : 0]);
    }
    mod._host_map_ready();
  };
  // about 250 passes a second; the server's own clock decides what each pass does
  const tick = () => {
    try {
      mod._host_tick();
      nextMap();
      if (mod._host_rounds_done && mod._host_rounds_done()) postMessage({ type: 'rounds' });
    } catch (e) { log('tick failed: ' + e.message); }
    tickTimer = setTimeout(tick, 4);
  };
  tick();
  statusTimer = setInterval(() => postMessage({ type: 'status', players: mod._host_players(), bots: mod._host_bots(), running: !!mod._host_running() }), 2000);
  postMessage({ type: 'ready', map: name });
}

onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'packet') {
    const bytes = m.bytes instanceof Uint8Array ? m.bytes : new Uint8Array(m.bytes);
    if (mod?.hostDeliver) mod.hostDeliver(m.id, bytes);
    else if (early.length < 256) early.push({ id: m.id, bytes });
  } else if (m.type === 'test' && mod?._host_test) {   // (tests/botpath.mjs: set-ups and readings, answered in the log)
    const a = (m.args || []).map((v) => v | 0);
    postMessage({ type: 'log', text: `TEST ${m.id | 0} ${mod._host_test(m.op | 0, a[0] | 0, a[1] | 0, a[2] | 0, a[3] | 0)}` });
  } else if (m.type === 'start' && !mod) {
    start(m);
  } else if (m.type === 'stop') {
    clearTimeout(tickTimer);
    clearInterval(statusTimer);
    try { mod?._host_stop(); } catch (e) { /* stopped */ }
    postMessage({ type: 'stopped' });
    close();
  }
};
