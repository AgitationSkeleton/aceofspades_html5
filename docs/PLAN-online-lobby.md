# Plan: online lobbies (browser-hosted games, listed and joinable)

Status: plan only, nothing built. Modelled on ShareDoom's and ShareQuake's online rooms (their
`server/src/room.js`, `server/src/lobby.js`, `src/shell/lobby/*.js`, `src/shell/lobby.js`),
adapted to what this repo already has: relay rooms (`server/relay.mjs`), the in-browser SpadesX
host (`web/lan.js`, `web/host-worker.js`), pairing (`web/pair.js`), splitscreen (`web/menu.js`)
and the host options under way (bots, team colours, weapon rules, TDM / DM with frag and time
limits).

## 1. How ShareDoom and ShareQuake do it

### Server side (the user's Cloudflare setup)

- **One Cloudflare Worker** with Durable Objects (`wrangler.jsonc`: `LOBBY`, `ROOM`, SQLite
  classes). The static site lives elsewhere (GitHub Pages, proxied by the same Worker on its custom
  domain in ShareQuake: `site.js`). UDP to real game servers (Chocolate Doom) goes through a
  separate Node relay on a Windows box behind a Cloudflare Tunnel, run by pm2: the same pattern
  as this repo's `server/deploy-windows/`.
- **Lobby DO** (one, `idFromName('global')`): the master list. Rooms push their list entry on
  every change (throttled to 1/s) and every 15 s; an entry silent for 20 s is asked
  `stub.info()`, one silent for 45 s is dropped. It keeps the list in storage across restarts,
  and counts rooms made per address (12 per 10 min). `GET /lobbies?q=` filters on the server:
  every word must appear in the room name, host name, map or mode. Invite-only rooms are never
  listed. Full rooms are still listed.
- **Room DO** (one per 6-char code from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`): made by
  `POST /rooms` (returns `{code}`), joined by WebSocket `/rooms/CODE/ws`. It holds members, slots,
  settings, chat and ready state, and it relays the game's packets. In ShareDoom it relays over
  the WebSocket (`[peer][packet]`, host = peer 0, 255 = broadcast). In ShareQuake it is FTE's
  WebRTC broker (`rtc_host` / `rtc_client`), with a fallback through the WebSocket. The game key
  is made fresh for each game and sent only in `start`, so a room code alone reaches no game.
- **Same code offline**: `server/src/lan.js` + `lan-shim.js` run the same `room.js` inside the
  host's page for LAN or Bluetooth play, with stand-ins for the DO runtime. One protocol, two
  places.

### Protocol (JSON over the room WebSocket)

- Page to room: `hello {name, token, password, players}` (first; `players` = 1..4 local
  splitscreen players), `ping`, `chat`, `ready`, `leave`, `team {local, team}`,
  `profile {name, top, bottom}` (ShareQuake: player colours), and from the host `settings {...}`,
  `access {access, password}`, `kick {member}`, `start`, `ended`.
- Room to page: `welcome {you, peer, room}`, `room {room}` (the whole view, versioned, on every
  change), `chat {from, name, text}`, `joined`, `left`, `start {...}`, `host {member}` (handoff),
  `notice`, `error {reason}`, `kicked`, `bye {reason}`, `pong`.
- Close codes: 4001 password, 4002 full, 4003 kicked, 4004 silent, 4008 no hello in time.
- Hardening: rate limits per connection (20-30 JSON messages/s, chat 5 per 5 s), at most 16
  sockets waiting for `hello`, wrong-password limits per address and per room, a kick bans the
  token and the address, names cleaned by server-side rules, origins allow-listed.
- Lifetime: a dropped member keeps their place for 10 s with the same token. When the host
  leaves, the next member becomes host (ShareDoom hands the running game over; ShareQuake restarts
  it on the new host). An empty room lasts 60 s.

### Lobby screen structure

One screen of themed panels (three columns wide, one or two on phones, scrolling):

| Panel | Contents |
|---|---|
| players | one row per slot: a portrait (ShareDoom: the status-bar face on the slot's colour background; ShareQuake: the player model's head and shoulders drawn by a small software rasterizer, `skinpic.js`, in shirt/pants colours), name, host crown, Host / Ready / Not ready, You, ping; bots fill free slots and are listed too |
| chat | log plus an input line |
| map | the chosen map (ShareDoom draws the automap from the WADs) |
| room | code, Copy link |
| settings | mode, map, bots, rules, privacy (Public / Password / Invite only); host edits, others read |
| buttons | Start / Ready / Join game, Options, Leave, and why Start is waiting |

Start rule: "Everyone ready" or "Host's call" (`readyUp`). **Find game** shows rows of boxes
(name; mode and map; host, bots; count `2/4`, ping, tags In game / Password), with a live search,
a code field with Join, and Refresh. `?join=CODE` opens a room directly.

## 2. What is different here

- The AoS server (SpadesX in the host's Worker) supports drop-in and runs on its own clock. There
  is no lockstep start like Doom's, so "start" just means "the host's server is up, connect".
- Up to 32 players, not 4. Teams are fixed at two (CTF, Babel, TDM), or none (DM).
- Game traffic already goes device to device over WebRTC data channels (`LAN.Host` / `LAN.Join`),
  with datagrams through the relay room as the fallback. The relay already carries the set-up
  messages (`/room`: `host`, `join`, `signal`, `info`, `kick`). The lobby is a layer on top of
  this, not a new transport.
- The current `/rooms` list shows only rooms hosted from the asker's own public address
  ("nearby"). Online lobbies need a public list as well.

## 3. Where it runs: recommendation

**Phase 1-5: in `server/relay.mjs`, with the room logic in a runtime-neutral module.
Phase 6 (optional): the same module in a Cloudflare Worker with Durable Objects.**

Why the relay first:

- The relay already runs behind the user's Cloudflare Tunnel (pm2, `SETUP.bat`). Adding the lobby
  needs no new deployment, account or approval, and works the same on `localhost` for tests.
- The datagram fallback (players whose WebRTC cannot connect, as there is no TURN) has to be on a
  box with free bandwidth. A Durable Object billed per WebSocket message is a poor fit for AoS
  traffic (clients send up to about 120 orientation packets a second).
- It keeps working in the one-server deployment (section 8) and for LAN rooms.

Why keep the Worker option, as ShareDoom and ShareQuake do: the list and rooms would survive relay
restarts and not depend on the game box being up. Write the room core (`server/lobby-core.mjs`)
with no Node or Workers APIs: plain classes taking `send(obj)`, `now()` and `setTimeout`. Then the
relay wraps it in `LobbyConn`, and a Worker could wrap it in `Room` / `Lobby` DOs, the reverse of
ShareDoom's `lan-shim.js`. Under the Worker, JSON and signalling go to the Worker and the datagram
fallback stays on the relay (section 6.4).

## 4. Architecture

```
 host's browser (index.html)                       member's browser
 ┌──────────────────────────────────┐              ┌──────────────────────────┐
 │ web/lobby.js  (lobby screens)    │              │ web/lobby.js             │
 │ LAN.Host: SpadesX Worker (on     │◄── WebRTC ──►│ LAN.Join (play.html x n) │
 │   Start), play.html (own players)│   (game)     │                          │
 └──────────────┬───────────────────┘              └────────────┬─────────────┘
                │  WS /lobby: JSON lobby + signal; binary = datagram fallback
                ▼                                                ▼
        server/relay.mjs ── LobbyConn ── server/lobby-core.mjs (Room, Lobby list)
                 GET /lobbies (public list + "nearby" rooms)
```

New and changed files:

| File | Change |
|---|---|
| `server/lobby-core.mjs` (new) | `class Room` (members, slots, settings, chat, ready, phases, handoff, view, list entry), `class LobbyList` (entries, search, per-address make limits), `newCode()`, `clean*()` validators. No I/O. |
| `server/relay.mjs` | WS path `/lobby` -> `class LobbyConn extends Conn` (like `RoomConn`): feeds JSON to `Room.onMessage`, carries `signal` and the binary datagram fallback exactly as `RoomConn.datagram` does. `GET /lobbies?q=` -> `{now, rooms: [...]}`. Options `--no-lobby`, `--lobby-max <n>`, `--lobby-fallback-kbps <n>`. Keep `/room` and `/rooms` for the quick LAN path and old pages. |
| `server/deploy-windows/package.mjs` | copy `lobby-core.mjs` next to `relay.mjs`. |
| `web/lobby.js` (new) | `Lobby` client (`connect(code|create)`, `send`, events, reconnect with token) plus the screens `findGameScreen()` and `roomScreen()`; keeps `menu.js` from growing. |
| `web/deuce.js` (new) | Deuce head icons (section 7). |
| `web/kv6.js` (new) | the kv6 parser now inside `flyby.js` (`kv6Mesh`), split into `KV6.parse(bytes) -> {xs, ys, zs, pivot, voxels}`, used by both `flyby.js` and `deuce.js`. |
| `web/lan.js` | `Host` and `Join` take a signaller `{send(obj), onmessage, sendBinary}` instead of opening `/room` themselves (`openRoom()` becomes the default signaller). The lobby passes its own socket, so a lobby member is already "in the room" when the game starts. |
| `web/menu.js`, `web/index.html` | main menu **Online games** button; sections `s-online` (Find game), `s-room` (lobby), `s-room-host` (create). `go()` hooks as for `s-lan`. |
| `web/play.js` | `?team=0|1|auto` and `?spectate=1`: when the team screen first shows (`web_status` index 6), call `Module._web_action(team + 1)` (3 = spectate). This is the page's own API, not synthetic OS input. |
| `web/shared.js` | profile field `color` ([r, g, b], default from a hash of the name; Settings > General > Colour, 12 swatches), sent in `hello` for free-for-all icons. |

## 5. Data shapes

### Settings (host)

```js
settings = {
  name: "Player's game",                 // 40 chars
  mode: 'ctf' | 'babel' | 'tdm' | 'dm',
  map: { kind: 'random', seed: 0xA3F19C2B } | { kind: 'bundled', name: 'Border_Hallway' }
     | { kind: 'file', name: 'mymap', size: 1048576, sha1: '...' },   // file: host's only, members need nothing
  capLimit: 10, fragLimit: 30, timeLimit: 15,                         // per mode; others ignored
  bots: { count: 4, skill: 0.5 },                                     // fill free slots up to count
  teams: [{ name: 'Blue', color: [0, 0, 255] }, { name: 'Green', color: [0, 255, 0] }],
  weaponsOff: [],                                                     // 'rifle' | 'smg' | 'shotgun'
  maxPlayers: 16,                                                     // 2..32 people; bots never count
  readyUp: true,                                                      // Everyone ready | Host's call
}
```

These map one-to-one onto the `LAN.Host` options that `host-worker.js configToml()` reads,
extended by the host-options work. The lobby only stores and validates them (`cleanSettings()`
with clamps, as ShareDoom's `cleanGame`).

### Room view (sent as `room {room}`)

```js
{ code: 'KQWZ', name, access: 'public'|'password'|'invite', host: memberId,
  phase: 'lobby' | 'starting' | 'playing', settings, version,
  slots: [ { kind: 'human'|'bot'|'empty', member, local, name, team: 0|1|null, color: [r,g,b], ready } ],
  members: [ { id, name, players, ready, connected, rtt, host, playing } ] }
```

Slots are laid out by `Room.layout()`: people in join order, each member's local players together,
then bots up to `bots.count`, then empties up to `maxPlayers`. In team modes the view orders slots
by team: a person's `team` comes from their choice or, on Auto, balancing; bots go on the smaller
team, as ShareDoom's `slotTeams`. In DM a slot's `color` is the player's profile colour. Bots get
a fixed palette, skipping colours too close to a person's (Armagetron's bot-colour rule).

### List entry (`GET /lobbies`)

```js
{ code, name, hostName, access, phase, mode, map: { kind, name, seed },
  players, bots, maxPlayers, created, local: true|false,          // local: hosted from the asker's address
  icons: [ [kind, team, rgb24], ... ] }                           // compact, one per filled slot, max 32
```

Invite-only rooms are never listed, but `local` rooms of any access show to the same address
(that replaces the current `/rooms`). `q=` filters on name, host name, mode and map.

## 6. Protocol

All messages are JSON text frames with a `t` field (the relay's existing style). Binary frames are
game datagrams for the fallback.

### 6.1 Page to server

| Message | Who | Notes |
|---|---|---|
| `create {name, access, password, settings, hello}` | anyone | first message; makes a room (per-address limit 4 live, 12 per 10 min), then as `hello` |
| `hello {code, name, token, password, players: [{name, color}]}` | joiner | first message; `players` 1..4 (splitscreen) |
| `ping {t}` / `rtt {rtt}` | all | every 2 s; silent 60 s = gone |
| `chat {text}` | all | 100 chars, 5 per 5 s |
| `ready {ready}` | members | |
| `team {local, team}` | all | 0, 1 or `null` (Auto); team modes only |
| `players {players}` | all | splitscreen players added or removed in the room |
| `settings {...}` | host | a new mode or map clears everyone's ready |
| `access {access, password}`, `kick {member}` | host | |
| `start {}` | host | phase -> `starting` |
| `live {}` | host | the host's SpadesX is up -> phase `playing`, `start` broadcast |
| `ended {}` | host | the host stopped the server -> phase `lobby` |
| `joingame {}` / `leavegame {}` | members | drop in / out during `playing` |
| `signal {to?, data}` | all | WebRTC set-up, as `/room` today |
| `leave {}` | all | |

### 6.2 Server to page

`welcome {you, token, room}`, `room {room}`, `chat {from, name, text, color}`, `joined {member,
name}`, `left {member, name}`, `start {key}` (to members whose `playing` is set; `key` is a fresh
8-hex game key that `LAN.Join` puts in its first signal, so the host can refuse stale joins),
`peer {id, member, local}` (to the host: a member is connecting), `signal {from, data}`,
`ended {}`, `host {member}`, `notice {text}`, `error {reason}`, `kicked {}`, `bye {reason}`,
`pong {t}`.

Close codes as ShareDoom: 4001 password, 4002 full, 4003 kicked, 4004 silent, 4007 too many
wrong passwords, 4008 no hello in time.

### 6.3 Lobby to game

1. The host presses **Start** (enabled when `readyUp` is off or every connected member is ready).
   It sends `start`. The server sets `starting` and everyone sees "Starting...".
2. The host's page builds `LAN.Host` from `room.settings` (`random` maps are generated in the
   Worker from the seed, as now), using the lobby socket as the signaller. On the Worker's
   `ready` it sends `live`.
3. The server sets `playing`, marks every connected member `playing`, and sends them
   `start {key}`. Each page calls `startPlay('lan:32887', localPlayers, ...)` with a `LAN.Join`
   on the lobby socket. Each iframe gets `?team=` from its slot, so it joins its lobby team with
   no team screen. The host's own players get `?team=` too.
4. Members who arrive during `playing` see **Join game** (`joingame`). SpadesX takes them in
   because AoS supports drop-in. With bots in fill mode, a bot leaves to make room (a dependency
   on the bots work: `bots.fill`).
5. **Back to the lobby**: the host's pause menu gets "End game for everyone": it stops the Worker
   and sends `ended`. Members' iframes get `aos-ended` (they already post it) and their pages go
   back to `s-room`. A member's own Disconnect returns them to `s-room` too (`leavegame`), not to
   the main menu.
6. **Host leaves**: in `lobby` the next member becomes host (`host {member}`), as ShareDoom does.
   In `playing` the game cannot move (its state is in the host's tab), so the game ends for
   everyone, the next member becomes host and the room returns to `lobby`. The host page's
   existing "players are in, leave?" prompt stays.

### 6.4 Fallback datagrams

Same frames as `RoomConn.datagram`: from a member, `[slot][datagram]`; to the host,
`[id:u16][slot][datagram]`. Per-room budget `--lobby-fallback-kbps` (default 2000). Under the
optional Worker (Phase 6), `start` would also carry `relay: wss://.../room` and `key`, and only
the members whose WebRTC failed would open the relay `/room` with that key.

## 7. Deuce icons, one per slot

`web/deuce.js`:

```js
Deuce.ready            // Promise: playerhead.kv6 loaded (assets/kv6/, as flyby.js fetches it)
Deuce.icon(rgb, { size = 24, kind = 'human' | 'bot' | 'empty' | 'spectator', view = 'face' | 'three-quarter' })
  -> HTMLCanvasElement  // cached by key; until ready, painted when the model arrives
Deuce.strip(icons, { size, max = 16 }) -> HTMLElement   // a row for Find game, "+n" past max
```

- **Model**: `assets/kv6/playerhead.kv6` (copied into `dist/assets/` by the build from
  `build-wasm/cmake/assets/kv6/`). Its pure-black voxels take the team colour, exactly the rule
  in `flyby.js` (`team = (r|g|b) === 0`) and in the game.
- **Drawing**: software, onto a 2D canvas (no extra WebGL context per icon). Voxels are projected
  orthographically, front view (`face`, matching the favicon in `web/icons/`) or three-quarter
  (yaw 35°, pitch 20°). Faces are painted far to near, with face shades 1.0 / 0.82 / 0.7 / 0.55,
  as `flyby.js`, and nearest-neighbour scaling to `size * devicePixelRatio`. About 1-2 ms per new
  colour; cached.
- **Kinds**: human = team (or own) colour; bot = the same with a dark lower-right corner badge
  `B` drawn in Fixedsys; empty = a 25% grey silhouette with a 1 px outline; spectator = grey.
- **Fallback** (model not cached yet, or offline before first load): an 8x8 pixel version of the
  favicon drawn in code (helmet rows in the tint, skin rows `#c49a6c`, eyes black). It is drawn in
  code, never presented as an asset taken from the game.
- **Colour per slot**: team modes use `settings.teams[team].color`. DM uses the player's profile
  colour (bots: their palette colour). If the DM implementation in SpadesX gives players no
  per-player colour in game, the colour stays a lobby identity only; say so in the colour
  setting's tooltip.

## 8. Screens

### Main menu

Add **Online games** under Servers (hidden with `--no-lobby`, i.e. when the config has
`lobby: false`).

### `s-online` (Find game)

```
 Online games                                    [Host game]
 Search [________]   Code [____] [Join]   [Refresh]
 ┌──────────────────────────────────────────────────────────────────┐
 │ Player's game                         ☻☻☻☻☻ ☻☻☻ ○○○○       8/16 │
 │ Team Deathmatch · Random #A3F1         (blue)  (green) (empty)  │
 │ Host Player · 4 bots · 38 ms           NEARBY  IN GAME  PASSWORD│
 └──────────────────────────────────────────────────────────────────┘
```

- In team modes the icon strip is grouped by team (team colour heads, a gap, then the other
  team). DM: one group in each player's colour. Empties: silhouettes up to 16, then `+n`.
- `NEARBY` = `local`. Ping is the page's own WebSocket RTT to the relay, as ShareQuake shows.
- Rows are focusable `.nav` buttons, so gamepad and keyboard navigation work through
  `AOS.navMove`. Poll every 5 s while the screen is showing (`startLanList` pattern), and stop on
  leaving.
- In the one-server deployment, the pinned server is the first row ("Connect to <label>"), with
  its count from `/servers` and neutral grey heads (AoS server pings report counts, not teams).

### `s-room-host` (create)

The current `s-host` form (name, mode, map, limits), plus Privacy (Public / Password / Invite
only), Max players, Bots (count, skill), Team names and colours, Weapons, Start rule. Saved in
localStorage (`aos.lobbyHost`), without the password, like ShareDoom's `loadDraft`. **Create**
sends `create` and opens `s-room`. The SpadesX Worker does not start until Start.

### `s-room` (lobby)

Panels on a CSS grid: three columns at 1280 px and wider, two at 800 px, one on phones (keep
`tests/mobilefit` passing).

| Panel | Contents |
|---|---|
| Players | Team modes: two columns headed by team name in team colour, with a **Switch team** button for each local player. DM: one list. Each slot row: 24 px Deuce icon, name (`Name (2)` for splitscreen guests), crown for host, tag Host / Ready / Not ready / Bot / You, ping, ✕ kick (host, people only). Empty slots: silhouette and "Open". |
| Chat | log (newest at the bottom, names in their slot colour), input; T focuses it; Enter sends. |
| Map | Random: a 128 px top-down preview computed from the seed in a Worker (`MAPGEN.generate(seed)`, colour of the top voxel per column, downsampled), the same on every page because the seed is shared. Bundled: a pre-made PNG in `host/maps/`. File: name only. |
| Room | big code, **Copy link** (`?join=CODE`), QR of the link (`vendor/qrcode.js`) for phones in the room. |
| Settings | the settings above; host edits, others see read-only text. |
| Buttons | Host: **Start** (with why it waits: "2 not ready"), **End game** while playing. Member: **Ready** toggle, **Join game** while playing. All: **Players: 1-4** (splitscreen: opens the existing pad-join slots in place and sends `players`), **Leave**. |

Sounds: the menu's existing click; a short join/leave/chat blip only if one exists in
`assets/wav/` (nothing invented).

## 9. One-server deployment (`--only-pins`)

- Browser-hosted games send no UDP from the relay, so the `--only-pins` concern (one relay IP
  banned by a server) does not apply. Lobbies stay on by default. `--no-lobby` turns them off.
  The relay then adds `lobby: false` to the `config.js` it serves (`siteConfig()`), and the menu
  hides Online games.
- `siteConfig()` adds `lobby: true` and the menu shows **Connect to <label>** first, then
  **Online games**. Find game lists the pinned server as its first row.
- Fallback datagrams cost the box's bandwidth: `--lobby-fallback-kbps` and `--lobby-max`
  (default 50 rooms) bound it. `relay-settings.bat` gets both with comments.

## 10. Phases

1. **Icons.** `web/kv6.js` (taken out of `flyby.js`, which then uses it), `web/deuce.js`. Check
   with a static `tests/deuce.html` grid of all kinds and colours (opened by hand, or one
   headless screenshot later).
2. **Core.** `server/lobby-core.mjs`: `Room` (`onHello`, `onMessage`, `layout`, `view`,
   `listEntry`, `start`, `live`, `ended`, `handOff`, `sweep`), `LobbyList` (`update`, `list(q,
   ip)`, `allowMake`), validators. `tests/lobby-core.test.mjs` with `node:test`, no browser:
   slots and bots fill, team balance, ready rules, settings validation, handoff, kick bans,
   password limits, chat limits, list visibility (invite / local / q).
3. **Relay.** `LobbyConn`, `/lobby`, `GET /lobbies`, options, `package.mjs`.
   `tests/lobby-relay.mjs` drives the relay with Node WebSocket clients (Node 22's global
   `WebSocket`): create, list, join, chat, password, kick, host leaves, fallback frames.
4. **Screens.** `web/lobby.js`, `index.html` sections, `menu.js` hooks, profile colour.
5. **Into the game.** `LAN.Host` / `LAN.Join` signaller refactor (the `/room` path unchanged and
   still tested by `tests/lan.mjs`), `start` / `live` / `ended`, `?team=`, back-to-lobby,
   drop-in, splitscreen members.
6. **One-server mode and deploy.** `siteConfig()`, menu, pinned row, settings bat, README.
7. **Optional: Cloudflare Worker.** `server/worker/` (`wrangler.jsonc`: `LOBBY`, `ROOM` DOs,
   `ALLOWED_ORIGINS`), wrapping `lobby-core.mjs`. The page picks it via `AOS_CONFIG.lobby`.
   Deploy only when the owner says so; no secrets in the repo (`wrangler secret put`).

## 11. Tests

- Unit: `node --test tests/lobby-core.test.mjs` (fast, part of every run).
- Relay integration: `node tests/lobby-relay.mjs` (one relay process, no browser).
- Browser (headless, one at a time, pointer lock stubbed, windows hidden):
  `tests/lobby.mjs` uses one Chromium with two contexts. A creates (random map, TDM, 2 bots), B
  finds it in the list (icons counted by `data-kind`), joins, chats, readies; A starts; both
  reach the game (`web_state`), B on the team it chose (`web_status[8]`); A ends; both are back
  in `s-room`. A variant with `LAN_FALLBACK=1` takes WebRTC away from B.
- `tests/mobilefit.mjs`: add `s-online` and `s-room`.
- `tests/flyby.mjs` (one-server menu): Online games shows, pinned row first; `--no-lobby` hides it.

## 12. Risks

| Risk | Mitigation |
|---|---|
| No TURN: some members cannot connect directly | the datagram fallback through the relay (exists), capped per room |
| Host closes the tab: the game is gone | prompt (exists); room returns to lobby with a new host |
| Relay restart drops every lobby | pages reconnect with their token and re-`create` if the host is back; Phase 7 moves rooms off the box |
| 4-letter codes guessed for password rooms | per-address and per-room wrong-password limits (4007), invite rooms unlisted, game key per start |
| Public names and chat | server-side `cleanName`, length and rate limits, host kick bans token + address; an optional name-rules file, as the references' `NAME_RULES` secret |
| DM colours are not in the AoS protocol | lobby-only identity unless the DM work tints players |
| Depends on host options not finished (bots fill, TDM/DM) | settings fields are optional; the core accepts what `LAN.Host` supports (feature list sent in `create`) |
| `menu.js` growing | screens live in `web/lobby.js` |
| PC load in tests | unit and relay tests have no browser; one headless browser for the end-to-end test |
