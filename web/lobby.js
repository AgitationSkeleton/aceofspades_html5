// Online games: Find game, Join by code, and the room (lobby) where players gather before the host
// starts. The room lives on the lobby server (server/lobby-core.mjs: the relay, or the Worker at
// AOS_CONFIG.lobby); the game itself runs in the host's browser (LAN.Host) and members join it
// with the code the room hands them (LAN.Join), exactly as a LAN game.
'use strict';

const LOBBY_UI = (() => {
  // a random map's choices as the room shows them (the seed, and Surprise me, are picked as it starts)
  function randomLabel(m) {
    if (m.type === 'any') return 'Surprise me' + (m.theme === 'random' ? ', any theme' : m.theme && m.theme !== 'normal' ? ` (${m.theme})` : '');
    return m.theme === 'random' && MAPMETA.byId[m.type]?.themed ? MAPMETA.label(m.type, 'normal') + ', any theme' : MAPMETA.label(m.type, m.theme);
  }
  const MODE_NAMES = { ctf: 'Capture the flag', tdm: 'Team deathmatch', dm: 'Free-for-all deathmatch', babel: 'Babel', creative: 'Creative', zombie: 'Zombie Infection' };
  const FINAL = { 4001: 'Wrong password.', 4002: 'That room is full.', 4003: 'You were kicked from the room.', 4005: 'Room not found.', 4007: 'Too many tries. Wait a minute.', 4008: 'The room did not answer.' };

  const base = () => AOS.lobbyBase();
  const api = async (path, body) => {
    const r = await fetch(base() + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'busy' ? 'The lobby server is busy. Try again soon.' : j.error || `error ${r.status}`);
    return j;
  };

  // ---- the room connection ----
  // session: { code, ws, you, token, room, hostKey, password, tries, closing, starting }
  let session = null;
  const inRoom = () => !!session?.room;
  const me = () => session?.room?.members.find((m) => m.id === session.you);
  const amHost = () => session?.room && session.room.host === session.you;
  const send = (o) => { try { if (session?.ws?.readyState === 1) session.ws.send(JSON.stringify(o)); } catch (e) { /* closed */ } };

  // The address bar shows the room's link (?join=CODE) while this page is in a room, so the address
  // itself can be shared (as in ShareDoom); gone again when it leaves. Not in the apps (no address bar).
  function showAddress(code) {
    if (!/^https?:$/.test(location.protocol) || AOS.CFG.app || window.aosApp) return;
    const u = new URL(location.href);
    if (code) u.searchParams.set('join', code); else u.searchParams.delete('join');
    if (u.href !== location.href) history.replaceState(history.state, '', u);
  }
  // the room's invite link: the site's own address (in the apps, the site they belong to)
  function inviteLink(code) {
    const u = new URL('index.html', AOS.CFG.site ? AOS.CFG.site.replace(/\/*$/, '/') : location.href);
    u.search = '?join=' + code;
    u.hash = '';
    return u.toString();
  }

  function connect(code, opts = {}) {
    if (session) leave(true);
    // (the room's token kept for this tab: a page reload takes back the same place instead of
    // joining again as a copy of yourself)
    let token = '';
    try { token = sessionStorage.getItem('aos.roomToken.' + code) || ''; } catch (e) { /* no storage */ }
    session = { code, hostKey: opts.hostKey || '', password: opts.password || '', tries: 0, token, room: null };
    open();
  }
  function open() {
    const s = session;
    let ws;
    try { ws = new WebSocket(base().replace(/^http/, 'ws') + `/lobby/rooms/${s.code}/ws`); } catch (e) { fail('No lobby server.'); return; }
    s.ws = ws;
    ws.onopen = () => {
      const p = AOS.loadProfile(1);
      ws.send(JSON.stringify({ t: 'hello', name: p.name, color: hexRgb(p.color || '#ff8c00'), token: s.token || undefined, password: s.password || undefined, hostKey: s.hostKey || undefined }));
    };
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } if (session === s) onMessage(m); };
    ws.onclose = (ev) => {
      if (session !== s || s.closing) return;
      if (FINAL[ev.code] || !s.room) { fail(FINAL[ev.code] || 'Could not reach the room.'); return; }
      // dropped: back in with the same token (the room keeps our place for a few seconds)
      if (++s.tries > 8) { fail('Lost the room.'); return; }
      status('Reconnecting...');
      setTimeout(() => { if (session === s) open(); }, 1000 + 500 * s.tries);
    };
  }
  function fail(text) {
    const was = session;
    session = null;
    showAddress(null);
    if (was) try { was.closing = true; was.ws?.close(); } catch (e) { /* closed */ }
    stopOnlineHost();
    if (!$('play').hidden && lanSession?.kind === 'join') stopPlay();
    if (screen === 's-room' || screen === 's-host') go('s-multi', false);
    if (screen === 's-joincode' || screen === 's-multi' || screen === 's-find') {
      if (screen !== 's-joincode') go('s-joincode');
      $('jc-error').textContent = text;
    }
  }
  function leave(quiet) {
    const s = session;
    if (!s) return;
    s.closing = true;
    try { sessionStorage.removeItem('aos.roomToken.' + s.code); } catch (e) { /* no storage */ }
    send({ t: 'leave' });
    try { s.ws?.close(); } catch (e) { /* closed */ }
    session = null;
    showAddress(null);
    stopOnlineHost();
    if (!quiet && screen === 's-room') go('s-multi', false);
  }
  function stopOnlineHost() {
    if (lanSession?.kind === 'host' && lanSession.host.opts.kind === 'online') { lanSession.host.stop(); lanSession = null; }
  }

  // the room is back in the lobby (the host ended the game): a member still in that game leaves it.
  // Checked on every room update and on getting back in, not only on "ended", which a member whose
  // connection was dropping at that moment never heard (they stayed in the match)
  function leaveEndedGame(s) {
    if (!s?.room || s.room.phase !== 'lobby' || amHost()) return;
    if ($('play').hidden || lanSession?.kind !== 'join' || !s.playingGame || lanSession.code !== s.playingGame) return;
    s.playingGame = '';
    lanSession.join.stop();
    lanSession = null;
    stopPlay();
    status('The host ended the game.');
  }
  function onMessage(m) {
    const s = session;
    switch (m.t) {
      case 'welcome':
        s.you = m.you; s.token = m.token; s.room = m.room; s.tries = 0; s.hostKey = '';
        setTimeout(sendNet, 500);
        try { sessionStorage.setItem('aos.roomToken.' + s.code, m.token); } catch (e) { /* no storage */ }
        $('room-log').innerHTML = '';
        status('');
        showAddress(m.room?.code || s.code);
        if (screen !== 's-room' && $('play').hidden) go('s-room');
        leaveEndedGame(s);
        paint();
        break;
      case 'room':
        s.room = m.room;
        if (amHost() && m.room.phase === 'starting' && !s.starting) hostStart();
        leaveEndedGame(s);
        paint();
        break;
      case 'chat': chatLine(m); break;
      case 'start': s.game = m.game; memberStart(m.game); break;
      case 'ended':
        if (!$('play').hidden && lanSession?.kind === 'join') { lanSession.join.stop(); lanSession = null; stopPlay(); }
        s.playingGame = '';
        status('The host ended the game.');
        break;
      case 'notice': status(m.text); break;
      case 'error':
        if (m.reason === 'not ready') status('Waiting for everyone to be ready.');
        else if (m.reason === 'password') { /* the close says so */ }
        break;
      case 'kicked': break;
      default: break;
    }
  }

  // ---- into the game ----
  // host: the room said "starting": run the game here, then hand members its code
  async function hostStart() {
    const s = session;
    s.starting = true;
    status('Starting...');
    let host;
    try { host = await runHost('online', s.room.settings); } catch (e) { status('Could not start: ' + e.message); send({ t: 'ended' }); s.starting = false; return; }
    if (session !== s) { host.stop(); return; }
    // the game's code comes from the relay a moment after the server is up
    for (let i = 0; i < 50 && host.ready && !host.code && !host.roomError; i++) await new Promise((r) => setTimeout(r, 200));
    s.starting = false;
    if (!host.ready || !host.code) {
      status('Could not start: ' + (host.error || host.roomError || 'no relay for the game'));
      host.stop(); lanSession = null;
      send({ t: 'ended' });
      return;
    }
    send({ t: 'live', game: host.code });
    status('');
    // the room's last round is over (its number of rounds): a few seconds for the result, then the
    // game ends for everyone as End game does, and the host's own view goes back to the room too
    host.onrounds = () => setTimeout(() => {
      if (session !== s || lanSession?.host !== host) return;
      lanSession = null;   // (first: stopPlay would say the game goes on for the others)
      send({ t: 'ended' });
      if (!$('play').hidden) stopPlay();
      else { go('s-room', false); paint(); }
      host.stop();
      status('That was the last round.');
    }, 6000);
    // (the host's team from the room too, and the room's game: no pausing Ready menu)
    playFlags = { room: '1', ...(teamFlag() || {}) };
    lanPlayHost();
    playFlags = null;
  }
  async function memberStart(game) {
    if (!$('play').hidden) return;
    status('Joining the game...');
    const j = new LAN.Join(game);
    try { await j.start([1]); } catch (e) { j.stop(); status(e.message); return; }
    if (!session) { j.stop(); return; }
    if (lanSession?.kind === 'join') lanSession.join.stop();
    lanSession = { kind: 'join', join: j, code: game };
    session.playingGame = game;
    status('');
    playFlags = { room: '1', ...(teamFlag() || {}) };
    startPlay('lan:32887', [{ slot: 1, device: 'any' }], game);
    playFlags = null;
  }
  // the team picked in the room goes into the game (play.js presses it on the team screen)
  function teamFlag() {
    const r = session?.room;
    if (!r || !r.settings.teamCount || r.settings.mode === 'zombie') return null;
    const slot = r.slots.find((x) => x.member === session.you);
    return slot && slot.team != null ? { team: String(slot.team) } : null;
  }
  // a game page closed (menu.js stopPlay): back to the room. Returns true when handled.
  function onPlayEnded() {
    if (!session) return false;
    if (lanSession?.kind === 'host' && lanSession.host.opts.kind === 'online') {
      // The host leaving the game view no longer ends it for everyone (a dropped view, a tab in the
      // background, Esc > Disconnect all did): the game goes on; Rejoin game, or End game stops it.
      // Only a server that has stopped by itself ends the game here.
      if (lanSession.host.ready) status('The game goes on for the others: Rejoin game, or End game to stop it.');
      else { lanSession.host.stop(); lanSession = null; send({ t: 'ended' }); }
    } else if (lanSession?.kind === 'join') { lanSession.join.stop(); lanSession = null; }
    go('s-room', false);
    paint();
    return true;
  }

  // ---- the room screen ----
  function status(t) { $('room-status').textContent = t || ''; }
  function chatLine(c) {
    const log = $('room-log');
    const line = el('div', c.from ? 'chat-line' : 'chat-line notice');
    if (c.from) {
      const slot = session?.room?.slots.find((x) => x.member === c.from);
      const n = el('span', 'chat-name', c.name + ': ');
      if (slot) n.style.color = `rgb(${slot.color.join(',')})`;
      line.append(n);
    }
    // (a player's line: >greentext and the like, player 1's settings; the room's notices as they are)
    if (c.from) line.append(AOS.chatNodes(String(c.text), AOS.chatFormatMask(AOS.loadProfile(1))));
    else line.append(document.createTextNode(c.text));
    log.append(line);
    while (log.children.length > 60) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  function headIcon(rgb, kind) {
    const c = document.createElement('canvas');
    c.width = c.height = 20;
    c.className = 'head' + (kind === 'empty' ? ' empty' : '');
    c.dataset.kind = kind;
    KV6ICON.head(c, kind === 'empty' ? [70, 70, 70] : rgb);
    return c;
  }
  function slotRow(x, r) {
    const row = el('div', 'slot-row' + (x.kind === 'empty' ? ' empty' : ''));
    row.append(headIcon(x.color, x.kind));
    row.append(el('span', 'slot-name', x.kind === 'bot' ? '[B] Bot' : x.kind === 'empty' ? 'Open' : x.name));
    if (x.kind === 'human') {
      const tags = [];
      if (x.member === r.host) tags.push('Host');
      else tags.push(x.ready ? 'Ready' : 'Not ready');
      if (x.member === session.you) tags.push('You');
      if (!x.connected) tags.push('...');
      row.append(el('span', 'slot-tag' + (x.ready ? ' ok' : ''), tags.join(' ')));
      if (amHost() && x.member !== session.you) {
        const k = el('button', 'nav small danger', 'Kick');
        k.onclick = () => send({ t: 'kick', member: x.member });
        row.append(k);
      }
    }
    return row;
  }
  function paint() {
    const r = session?.room;
    if (!r) return;
    const st = r.settings;
    $('room-title').textContent = st.name;
    $('room-code').textContent = r.access === 'invite' ? `${r.code} (invite only)` : r.code;
    // players, by team
    const box = $('room-slots');
    box.innerHTML = '';
    const humans = r.slots.filter((x) => x.kind === 'human').length;
    const open = Math.max(0, Math.min(8, st.maxPlayers - humans));
    if (st.teamCount) {
      const cols = el('div', 'team-cols');
      // (Zombie Infection: everyone starts a survivor and the game picks who turns: one column)
      const zombie = st.mode === 'zombie';
      const shown = zombie ? 1 : st.teamCount;
      for (let t = 0; t < shown; t++) {
        const col = el('div', 'team-col');
        const h = el('div', 'team-name', st.teams[t].name);
        h.style.color = `rgb(${st.teams[t].color.join(',')})`;
        col.append(h);
        for (const x of r.slots.filter((y) => zombie || y.team === t)) col.append(slotRow(zombie ? { ...x, team: 0, color: st.teams[0].color } : x, r));
        cols.append(col);
      }
      // every column padded with open places to the same length, so the teams look even (one at a
      // time to the shortest left one column a place longer whenever they did not divide evenly)
      const lists = [...cols.children];
      const longest = Math.max(...lists.map((c) => c.children.length - 1));   // (- the team name)
      const rows = Math.max(longest, Math.ceil((humans + open) / shown));
      for (const c of lists) while (c.children.length - 1 < rows) c.append(slotRow({ kind: 'empty', color: [70, 70, 70] }, r));
      box.append(cols);
    } else {
      for (const x of r.slots) box.append(slotRow(x, r));
      for (let i = 0; i < open; i++) box.append(slotRow({ kind: 'empty', color: [70, 70, 70] }, r));
    }
    // settings
    const lines = [
      `${MODE_NAMES[st.mode] || st.mode} · ${verText(st.version)}`,
      st.version === '0.52' ? `0.52 rules: ${v052Text(st.v052 ?? 255)}` : '',
      `Map: ${st.map.kind === 'random' ? `Random ${randomLabel(st.map)}, ${st.map.size || 'huge'}` : st.map.name}`,
      st.mode === 'ctf' || st.mode === 'babel' ? `Captures to win: ${st.capLimit}` : st.mode === 'creative' || st.mode === 'zombie' ? '' : `Frag limit: ${st.fragLimit || 'none'}`,
      st.mode === 'creative' ? '' : st.mode === 'zombie' ? `Round time: ${st.timeLimit || 5} min` : `Time limit: ${st.timeLimit ? st.timeLimit + ' min' : 'none'}`,
      st.mode !== 'creative' && st.rounds ? `Rounds: ${st.rounds}` : '',
      st.mode === 'zombie' ? `Last Man Standing: ${[st.lmsBonus !== false && 'bonus', st.lmsReveal !== false && 'revealed'].filter(Boolean).join(', ') || 'no bonus'}` : '',
      st.mode === 'zombie' ? `Zombies can build: ${st.zombieBuild ? 'yes' : 'no'}` : '',
      st.map.kind === 'random' ? `New map each round: ${st.rotate !== false ? 'yes' : 'no'}` : '',
      st.ledge ? 'Crouch keeps you on ledges' : '',
      st.sprintClimb ? 'Climb while sprinting' : '',
      `Bots: ${st.bots || 'none'}`,
      `Weapons: ${weaponsText(st.off)}`,
      st.teamCount && st.mode !== 'creative' && st.mode !== 'zombie' ? `Friendly fire: ${st.friendlyFire ? 'on' : 'off'}` : '',
      st.mode !== 'creative' ? `Fall damage: ${st.fallDamage === false ? 'off' : 'on'}` : '',
      st.mode !== 'creative' && st.sprintFire ? 'Fire while sprinting: on' : '',
      st.blockPhysics === false && st.mode !== 'babel' ? 'Block physics: off' : '',   // (Babel: always off)
      `Privacy: ${r.access === 'password' ? 'password' : r.access === 'invite' ? 'invite only' : 'public'}${amHost() && r.password ? ` (${r.password})` : ''}`,
    ].filter(Boolean);
    const sb = $('room-settings');
    sb.innerHTML = '';
    for (const l of lines) sb.append(el('div', '', l));
    // buttons
    const host = amHost(), mine = me();
    $('room-edit').hidden = !host || r.phase !== 'lobby';
    $('room-team').hidden = !(st.teamCount > 1) || st.mode === 'zombie';   // (Zombie Infection: the game picks who turns)
    const myTeam = mine?.team;
    $('room-team').textContent = `Team: ${myTeam == null ? 'Auto' : st.teams[myTeam].name}`;
    const go_ = $('room-go');
    go_.disabled = false;
    $('room-end').hidden = !(host && r.phase === 'playing');
    if (r.phase === 'playing') go_.textContent = host ? 'Rejoin game' : 'Join game';
    else if (r.phase === 'starting') { go_.textContent = 'Starting...'; go_.disabled = true; }
    else if (host) {
      go_.textContent = 'Start';
      go_.disabled = st.readyUp && r.waiting > 0;
      if (!$('room-status').textContent || /^Waiting/.test($('room-status').textContent)) status(go_.disabled ? `Waiting for ${r.waiting} to be ready.` : '');
    } else go_.textContent = mine?.ready ? 'Not ready' : 'Ready';
  }
  // the game version a room plays (0.52: the 2011 beta's rules)
  const verText = (v) => (v === '0.52' ? 'v0.52' : 'v0.75');
  // which 0.52 rules a room plays (V052_* in hostserver/web/extras.h)
  function v052Text(m) {
    const names = [[1, 'rifle damage'], [2, 'rifle only'], [4, 'no sprint'], [8, 'fall damage'], [16, '3-hit blocks'], [32, 'pickaxe'], [64, 'spread'], [128, 'ammo'], [256, 'melee damage']];
    const on = names.filter(([b]) => m & b).map(([, n]) => n);
    return on.length ? on.join(', ') : 'none';
  }
  function weaponsText(off) {
    if (!off) return 'all';
    const names = [[1, 'rifle'], [2, 'SMG'], [4, 'shotgun'], [8, 'spade'], [16, 'blocks'], [32, 'grenades']];
    const on = names.filter(([b]) => !(off & b)).map(([, n]) => n);
    return on.length ? on.join(', ') : 'none';
  }

  $('room-go').onclick = () => {
    const r = session?.room;
    if (!r) return;
    if (r.phase === 'playing') {
      if (amHost()) {
        if (lanSession?.kind === 'host' && lanSession.host.ready) { playFlags = { room: '1' }; lanPlayHost(); playFlags = null; }
      }
      else if (session.game) memberStart(session.game);
      return;
    }
    if (amHost()) send({ t: 'start' });
    else send({ t: 'ready', ready: !me()?.ready });
  };
  // the host ends the game for everyone (leaving the game view no longer does)
  $('room-end').onclick = () => {
    if (!amHost()) return;
    if (lanSession?.kind === 'host' && lanSession.host.opts.kind === 'online') { lanSession.host.stop(); lanSession = null; }
    send({ t: 'ended' });
    status('');
  };
  $('room-team').onclick = () => {
    const r = session?.room;
    if (!r?.settings.teamCount) return;
    const t = me()?.team;
    send({ t: 'team', team: t == null ? 0 : t + 1 >= r.settings.teamCount ? null : t + 1 });
  };
  $('room-leave').onclick = () => leave();
  $('room-edit').onclick = () => { showForm(session.room); };
  $('room-copy').onclick = async () => {
    const link = inviteLink(session.room.code);
    try { await navigator.clipboard.writeText(link); $('room-copy').textContent = 'Copied'; } catch (e) { status(link); }
    setTimeout(() => { $('room-copy').textContent = 'Copy link'; }, 2000);
  };
  $('room-say').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const t = $('room-say').value.trim();
    if (t) send({ t: 'chat', text: t });
    $('room-say').value = '';
  });

  // ---- making a room / its settings: the host form (menu.js s-host, kind online) ----
  function showForm(room) {
    if (room) {
      const st = room.settings;
      $('host-name').value = st.name;
      $('host-mode').value = st.mode;
      $('host-version').value = st.version === '0.52' ? '0.52' : '0.75';
      if (st.version === '0.52') for (const b of $('s-host').querySelectorAll('[data-v052]')) b.checked = !!((st.v052 ?? 255) & Number(b.dataset.v052));
      $('host-caps').value = st.capLimit; $('host-frags').value = st.fragLimit; $('host-time').value = st.timeLimit; $('host-rounds').value = st.rounds | 0;
      $('host-bots').value = String(st.bots); $('host-skill').value = String(st.skill);
      $('host-ff').checked = st.friendlyFire;
      $('host-fall').checked = st.fallDamage !== false;
      $('host-sprintfire').checked = !!st.sprintFire;
      $('host-blockphys').checked = st.blockPhysics !== false;
      $('host-lmsbonus').checked = st.lmsBonus !== false;
      $('host-lmsreveal').checked = st.lmsReveal !== false;
      $('host-zbuild').checked = !!st.zombieBuild;
      $('host-rotate').checked = st.rotate !== false;
      $('host-ledge').checked = !!st.ledge;
      $('host-sprintclimb').checked = !!st.sprintClimb;
      $('host-teams').value = String(Math.max(2, st.teamCount || 2));
      const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
      st.teams.forEach((t, i) => { $(`host-t${i + 1}name`).value = t.name; $(`host-t${i + 1}color`).value = hex(t.color); });
      $('host-max').value = String(st.maxPlayers); $('host-readyup').value = st.readyUp ? '1' : '0';
      $('host-access').value = room.access; $('host-pass').value = room.password || '';
      if (st.map.kind === 'random') {
        $('host-size').value = st.map.size || 'huge';
        $('host-type').value = st.map.type === 'any' || MAPMETA.byId[st.map.type] ? st.map.type : 'classic';
        $('host-theme').value = st.map.theme === 'random' || MAPMETA.themeIds.includes(st.map.theme) ? st.map.theme : 'normal';
      }
      pendingMap = st.map.kind === 'random' ? 'random' : st.map.kind === 'saved' ? 'saved:' + st.map.name : st.map.name;
    }
    openHost('online');
  }
  async function fromForm() {
    const st = formSettings();
    const access = $('host-access').value, password = $('host-pass').value.trim();
    if (access === 'password' && !password) { $('host-status').textContent = 'Type a password.'; return; }
    saveHost();
    if (inRoom()) {
      send({ t: 'settings', settings: st });
      send({ t: 'access', access, password });
      go('s-room', false);
      return;
    }
    if (!base()) { $('host-status').textContent = 'No lobby server here.'; return; }
    $('host-status').textContent = 'Making the room...';
    try {
      const { code, hostKey } = await api('/lobby/rooms', { name: st.name });
      connect(code, { hostKey });
      // once in: the settings and privacy
      const s = session;
      const wait = setInterval(() => {
        if (session !== s) { clearInterval(wait); return; }
        if (s.room) { clearInterval(wait); send({ t: 'settings', settings: st }); send({ t: 'access', access, password }); }
      }, 100);
      $('host-status').textContent = '';
    } catch (e) { $('host-status').textContent = e.message; }
  }
  $('online-host').onclick = () => showForm(null);

  // ---- Join by code ----
  function joinCode(code, password) {
    code = String(code || '').toUpperCase().replace(/[^23456789ABCDEFGHJKMNPQRSTUVWXYZ]/g, '');
    if (code.length !== 5) { $('jc-error').textContent = 'Room codes have five characters.'; return; }
    if (!base()) { $('jc-error').textContent = 'No lobby server here.'; return; }
    $('jc-error').textContent = 'Joining...';
    connect(code, { password });
  }
  $('jc-join').onclick = () => joinCode($('jc-code').value, $('jc-pass').value);
  for (const id of ['jc-code', 'jc-pass']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('jc-join').click(); });

  // ---- Find game ----
  let findTimer = 0;
  // this page's round trip to the game relay (measured now and then): rooms' ping estimate
  let myRtt = null, myRttAt = 0;
  async function refreshFind() {
    const box = $('find-list');
    if (Date.now() - myRttAt > 30000) { myRttAt = Date.now(); AOS.relayRtt().then((v) => { if (v != null) myRtt = v; }); }
    let rooms;
    try { rooms = (await api('/lobby/list?q=' + encodeURIComponent($('find-q').value))).rooms; } catch (e) { box.innerHTML = ''; box.append(el('p', 'hint', 'Could not reach the lobby server.')); return; }
    if (screen !== 's-find') return;
    const focused = document.activeElement?.dataset?.code;
    box.innerHTML = '';
    // the version filter (rooms from before versions were kept are 0.75)
    const want = $('find-ver').value, all = rooms.length;
    rooms = rooms.filter((r) => want === 'all' || (r.version === '0.52' ? '0.52' : '0.75') === want);
    if (!rooms.length) { box.append(el('p', 'hint', all ? `No ${want} games right now.` : 'No games right now. Host one!')); return; }
    for (const r of rooms) {
      const b = el('button', 'room-row nav');
      b.dataset.code = r.code;
      const top = el('div', 'rr-top');
      const ver = el('span', 'rr-ver' + (r.version === '0.52' ? ' old' : ''), verText(r.version));
      top.append(el('span', 'rr-name', r.name), ver, el('span', 'rr-count', `${r.players}/${r.maxPlayers}`));
      const icons = el('div', 'rr-icons');
      let lastTeam = null;
      for (const [kind, team, c] of r.icons.slice(0, 24)) {
        if (lastTeam !== null && team !== lastTeam) icons.append(el('span', 'rr-gap', ''));
        lastTeam = team;
        icons.append(headIcon([(c >> 16) & 255, (c >> 8) & 255, c & 255], kind === 'b' ? 'bot' : 'human'));
      }
      const tags = [MODE_NAMES[r.mode] || r.mode, r.map, `host ${r.hostName}`];
      if (r.bots) tags.push(`${r.bots} bots`);
      // ping: the route through the relay (yours to it plus the host's); a direct link is often faster
      if (r.hostRtt != null && myRtt != null) tags.push(`~${r.hostRtt + myRtt} ms`);
      if (r.phase === 'playing') tags.push('IN GAME');
      if (r.access === 'password') tags.push('PASSWORD');
      b.append(top, icons, el('div', 'rr-info', tags.join(' · ')));
      b.onclick = () => {
        if (r.access === 'password') { go('s-joincode'); $('jc-code').value = r.code; $('jc-pass').value = ''; $('jc-error').textContent = 'This room has a password.'; setTimeout(() => AOS.autoFocus($('jc-pass'), [$('jc-join')]), 0); }
        else joinCode(r.code, '');
      };
      box.append(b);
      if (r.code === focused) b.focus();
    }
  }
  $('find-refresh').onclick = refreshFind;
  $('find-ver').value = ['all', '0.75', '0.52'].includes(localStorage.getItem('aos.findVersion')) ? localStorage.getItem('aos.findVersion') : 'all';
  $('find-ver').onchange = () => { localStorage.setItem('aos.findVersion', $('find-ver').value); refreshFind(); };
  let findQ = 0;
  $('find-q').oninput = () => { clearTimeout(findQ); findQ = setTimeout(refreshFind, 300); };
  // ---- High scores ----
  async function paintScores() {
    const box = $('scores-list');
    box.innerHTML = '';
    let rows;
    try { rows = (await api(`/scores?period=${$('scores-period').value}&mode=${$('scores-mode').value}`)).rows; } catch (e) { box.append(el('p', 'hint', 'Could not reach the score server.')); return; }
    if (screen !== 's-scores') return;
    if (!rows.length) { box.append(el('p', 'hint', 'No rounds yet.')); return; }
    const head = el('div', 'srv score head');
    for (const t of ['#', 'Name', 'Wins', 'Losses', 'Kills', 'Deaths', 'K/D']) head.append(el('span', '', t));
    box.append(head);
    rows.forEach((r, i) => {
      const row = el('div', 'srv score');
      for (const t of [i + 1, r.name, r.wins, r.losses, r.kills, r.deaths, r.kd.toFixed(2)]) row.append(el('span', '', String(t)));
      box.append(row);
    });
  }
  $('scores-period').onchange = $('scores-mode').onchange = paintScores;

  function screenChanged(id) {
    if (id === 's-scores') paintScores();
    clearInterval(findTimer);
    if (id === 's-find') { refreshFind(); findTimer = setInterval(refreshFind, 5000); }
    if (id === 's-joincode') { if (!session) $('jc-error').textContent = ''; }
    if (id === 's-room') { if (!session) { setTimeout(() => go('s-multi', false), 0); return; } paint(); setTimeout(() => $('room-go').focus(), 0); }
  }

  // no lobby server: the online buttons go
  if (!base()) for (const b of document.querySelectorAll('[data-lobby]')) b.remove();
  // keep the connection alive (the room drops members silent for a minute)
  setInterval(() => { if (session?.room) send({ t: 'ping' }); }, 20000);
  // the host tells the room its round trip to the game relay, for Find game's ping estimate
  async function sendNet() { if (session?.room && amHost()) { const rtt = await AOS.relayRtt(); if (rtt != null) send({ t: 'net', rtt }); } }
  setInterval(sendNet, 30000);
  // ?join=CODE opens the room
  const joinParam = AOS.params.get('join');
  // (gone from the address until the room lets us in: the welcome puts it back, and a refused join
  // leaves a clean address)
  if (joinParam) showAddress(null);
  // (after this file has run: go() reaches LOBBY_UI, which does not exist until then)
  if (joinParam && base()) setTimeout(() => { go('s-joincode'); $('jc-code').value = joinParam.toUpperCase(); joinCode(joinParam, ''); }, 0);

  return { inRoom, fromForm, onPlayEnded, screenChanged, leave, session: () => session, roomCode: () => (session?.room ? session.room.code || session.code : null) };
})();
