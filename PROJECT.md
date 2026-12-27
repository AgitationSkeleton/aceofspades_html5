# Ace of Spades HTML5 (private)

A browser client for Ace of Spades 0.75 (classic): BetterSpades compiled to WebAssembly,
starting from WebSpades (rs-v/WebSpades), with real ENet networking through a WebSocket
relay, so it plays on ordinary servers (piqueserver etc.). GPL-3.0, like both upstreams.

## Quick start

```sh
bash scripts/build.sh          # -> dist/  (needs emsdk, see Build)
node server/relay.mjs          # serves dist/ and the relay on http://localhost:8791/
```

Open `http://localhost:8791/`, or join a server straight away:
`http://localhost:8791/?ip=host:port` (also `?ip=aos://<int>:port`).

## What it adds to BetterSpades

- **Network:** ENet 1.3.18 compiled in (`deps/enet`), with a platform layer
  (`deps/enet/web.c` + `src/web/library_relay.js`) that sends each datagram over one WebSocket
  to the relay. Connecting no longer blocks (no ASYNCIFY). Host names work: the relay looks
  them up.
- **Look:** the page menus use the game's Fixedsys and Terminal fonts and logo (copied to
  `dist/assets/` by the build), yellow titles with hard shadows, square translucent panels.
- **Menus** (`web/`): server list (Build and Shoot master, pinged from the relay, your server
  pinned), join by address, `?ip=` links ("Copy join link" in game), settings per player.
- **Pause menu** (Esc, or Start on a pad): resume, choose team / gun, settings, copy link,
  disconnect. Losing the mouse lock (Esc, alt-tab) opens it.
- **Settings:** name, mouse sensitivity, invert, FOV 50-110, volume, hold to aim, FPS display,
  chat background, Voxlap models, arms, chat sound (Beta 0.52's chat.wav, on by default), look and
  sound (0.75 / 0.52 / Match the game: 0.52's HUD digits, map marks and sounds, docs/AOS-052.md); every keyboard bind; gamepad binds, look speed,
  invert, dead zone, sprint toggle. Stored per player in localStorage, written into the
  game's config.ini (`AOS.configIni`) and re-read live (`web_apply_config`).
- **Gamepad** (standard mapping): left stick move, right stick look (curved), RT fire, LT aim,
  A jump, B crouch, X reload, Y pick color, LB/RB tool, L3 sprint (toggle), R3 sneak,
  Back scores, Start menu. D-pad by context: block colors while holding a block; 1/2/3 (left /
  up / right) and close (down) on the team and gun screens; otherwise map / gun / team / last
  tool.
- **Splitscreen** (up to 4): lobby where pads join with A and the keyboard with Enter; each
  player is its own game page in an iframe with its own connection, settings and pad.
  Layouts: 2 = top/bottom or side by side, 3 = one wide + two, 4 = quadrants. Sound from
  player 1 only by default.
- **Map loading:** each chunk used to copy the whole map's 2 MB geometry bitmap before meshing
  (about 2 GB copied per map). The browser build reads the live map instead (`map_copy_blocks`
  in map.c), and builds meshes nearest-first a few per frame within a time budget (6 ms while
  playing, 30 ms on the team screen; `chunk_web_build_pending` in chunk.c). Map start to team
  screen went from 6.5-9 s to 1-2 s on the test server; the rest is the ~1 MB download.
- **Slower devices:** Settings > General > Performance: resolution (Auto, 100/75/50%), view
  distance (128/96/64; shortens the fog too), half frame rate. Auto renders at most at 2x device
  pixels, 1.25x for two players, 1x for three or four, and on phones, tablets and machines with
  4 cores or 4 GB or less, 1x (0.75x on touch devices) (`AOS.renderScale`). On Auto the resolution
  also follows the frame rate: under 40 fps it drops a fifth a step, down to half; a step that does
  not help is taken back (the processor is the limit), and it climbs back at 57+ (`autoRes` in
  play.js, kept in localStorage `aos.autoRes`; off under automation unless `AOS_AUTORES_TEST`;
  `tests/autores.mjs`).
- **Frame cost:** Emscripten's GL emulation runs every draw call (~100-200 a frame) through
  JavaScript. It emulates 2 texture units, not up to 28 (`GL_MAX_TEXTURE_IMAGE_UNITS` in play.js:
  it walked every unit for a shader key per draw); matrix.c loads a matrix only when it changed;
  `scripts/patch-glemu.mjs` (build.sh) fixes two per-draw wastes in the emitted aos.js (a normal
  matrix inverted on every modelview change for no shader, the program unbound after each draw)
  and reports any patch that stops matching a new Emscripten. The greedy mesher reads colours and
  solidity from per-chunk tables (chunk.c), so map meshes build about 3x faster.
  `tests/perf.mjs` measures main-thread ms a frame, draw calls and mesh time (compare two builds;
  `PERF_CPUPROFILE=1` lists hot functions, `build-wasm/game/aos.js.symbols` names wasm functions).
- **Downloads:** build.sh writes Brotli and gzip copies of the bigger files (`scripts/compress.mjs`);
  the relay sends them to browsers that accept them, once checked against the file (aos.data 7.9 ->
  5.1 MB, aos.wasm 473 -> 172 KB).
- **Touch** (`web/touch.js`, [docs/TOUCH-PLAN.md](docs/TOUCH-PLAN.md)): Modern (move stick under
  the left thumb, swipe to look) or Dual stick; Fire (optionally a fire stick), Aim, Jump, Duck
  (toggle), Reload / Pick by tool, a tool bar, an 8x8 colour palette, Map, Scores, Chat (the
  phone's keyboard), menu; team and gun screens by tapping a column. Settings > Touch: Auto / On /
  Off, scheme, opacity, look speeds, invert, fire stick, vibration, and a drag layout editor
  (pause menu > Settings > Touch > Edit layout). Splitscreen: touch players join by tapping a
  slot; "Player 2 faces the other way" turns view 2 for two players across a flat tablet. Phones:
  turn prompt, full screen, no zoom, PWA manifest and service worker.
- **Fixes:** models (guns, blocks, players) drawn unlit: Emscripten's GL emulation dropped their
  vertex colors under GL_COLOR_MATERIAL lighting, so everything but the team tint came out gray
  (the meshes already carry per-face shading); chunk meshes in interleaved vertex buffers instead of client arrays re-sent
  every frame (about 3x the frame rate in software rendering); BetterSpades' GLFW build fired
  in-game key actions on key release (raw GLFW action passed as WINDOW_PRESS); Enter, Shift and
  Ctrl as Emscripten's GLFW reports them (KP_ENTER, RIGHT_SHIFT, RIGHT_CONTROL).

## Layout

| Path | What |
| --- | --- |
| `src/` | BetterSpades (via WebSpades) + `web_api.c` (page bridge: events, pause, pad, settings, resize) |
| `deps/enet/` | ENet sources, `web.c` replaces `unix.c` |
| `src/web/library_relay.js` | the WebSocket side of ENet's socket |
| `web/` | pages: `index.html`+`menu.js` (menus, splitscreen), `play.html`+`play.js` (one player), `shared.js`, `settings.js`, `config.js`, `flyby.js` (menu background) |
| `server/relay.mjs` | static site + relay + `/servers` + LAN rooms (`/room`, `/rooms`) + online rooms and scores (`lobby-core.mjs`) + the map repository cache (`/maps/`, `maprepo.mjs`), no npm packages |
| `server/lobby-core.mjs`, `server/worker/` | online rooms, master list, high scores; the Cloudflare Worker wrapper |
| `hostserver/` | the LAN host: SpadesX (GPL-3, vendored at upstream 58d04ac, browser changes under `__EMSCRIPTEN__`) built for a Web Worker; `web/` holds its glue |
| `web/lan.js`, `web/host-worker.js`, `web/pair.js` | hosting and joining LAN games, pairing codes (see [docs/LAN.md](docs/LAN.md)) |
| `web/sw.js` + `dist/precache.js` | the offline app: every file of a build kept, a cache per build |
| `web/vendor/` | qrcode-generator (MIT), jsQR (Apache-2.0), unmodified |
| `tests/` | Playwright checks (headless, pointer lock stubbed): `join`, `play`, `split`, `menus`, `fps`, `colors`, `touch`, `touchsplit`, `weapons`, `voxlap`, `lan` (`LAN_FALLBACK=1` for the relay path), `lanoffline` (no server at all), `mobilefit` (menus fit landscape phones), `chat` (T/Esc on the chat line), `flyby` (menu background, one-server menu; needs a relay on 8796 with `--only-pins`), `levels` (save / export / import, Saved levels grid), `lobby` (two browsers: room, find, chat, teams, start, back to room; run it against a relay with `--lobby-url` for the Worker), `scores` (a round posted and listed), `teams` (4-team TDM and CTF; `ONLY=tdm|ctf`), `skirmish`, `hostmodes`, `zombie` (Zombie Infection; `SHOTS=1` saves views of a zombie), `botpath` (zombies reach hard-to-reach survivors: digging, crouching, jumping; path search cost), `v052` (the 0.52 version: rule, ammo, damage, Find game's version and filter), `vanilla` (an ordinary 0.75 server: a Skirmish with every extension on, then the piqueserver in the same page with nothing of it left; team, walk, shoot, blocks kept and dug as a second client sees them, gun change, chat; no `\x01` in the piqueserver's log); `lobby-core.test.mjs` (`node --test`, no browser); `relay-security.mjs` (no browser: hostile room/master-list input, path traversal, port spraying; spawns its own relay on 8797); `maprepo` (the map repository browser against a mock of aos.party, `tests/fixtures/aosparty-mock.mjs`; spawns its own relay on 8784) and `maprepo-proxy.test.mjs` (`node --test`: the proxy's allowlist, caps, cache and limits; relay on 8789) |
| `scripts/build.sh` | configure + build + assemble `dist/` |

## Build

Emscripten 7.0.3 at `../../tools/emsdk` next to the work folder (outside the repo; `EMSDK=` to use
another). `scripts/build.sh` sets PATH for Git Bash and uses Visual Studio's CMake and Ninja.
The 0.75 assets (`bsresources.zip`, downloaded by CMake, gitignored) are merged over
`resources/` into `build-wasm/cmake/assets` at configure time and preloaded.

## Relay

`node server/relay.mjs --help`. The frame format is ShareDoom's (`[n][host:port][payload]`).
Destinations: by default master-listed servers and any public host by direct join (which gets 32
packets a minute until it answers), plus `--pin`, `--allow`, and `--alias` addresses and the pin's
own master-list entry, which are sent to the pin. `--list` drops direct join. `--only-pins` keeps
the relay to `--pin`/`--allow`: all relay players share the relay's IP, so a server that bans it
shuts out every relay player. With `--only-pins` the relay adds `only: {name, addr}` and
`fixedRelay` to the `config.js` it serves: the menu shows "Connect to `--label`" (joining the first
`--alias`, else the pin) in place of the server list and join by address, and has no relay
setting. The Windows deploy sets this with `ACCESS=only` in `relay-settings.local.bat`.
`--game-config config.toml` passes the pin's `[weapons]` bans (weaponcontrol.py) to the game in
`/servers` (`weaponsOff`); the game also learns bans from server messages ("SMG is disallowed",
"Your selected weapon is disabled.") and leaves banned guns off the weapon select screen. Private/LAN addresses need `--allow` or
`--allow-private`. Page origins: the relay's own host, localhost, `--add-origin`.
For a page hosted elsewhere set `relay` in `web/config.js`; `?relay=` overrides it for one visit.

**Every player through one relay reaches the game server from the relay's IP.** piqueserver's
`max_connections_per_ip` (3 in the Vio's Arcade config) then caps how many browser players
can join through one relay in total, and a ban by IP bans everyone on that relay.

## Deploy (Windows, Cloudflare Tunnel + pm2)

`server/deploy-windows/` is the source of truth, modelled on Armagetron HTML5's
`bridge/deploy-windows` (one `SETUP.bat`; cloudflared always run by full path). Copy to the
game server with `node server/deploy-windows/package.mjs <folder>` (`app/relay.mjs` + `lobby-*.mjs`, `dist/`, the
scripts); the game server's copy is its relay folder (`webrelay`, next to piqueserver's config).
There, `SETUP.bat` finds or installs Node 18+, pm2 and cloudflared, creates the tunnel
`aosrelay` -> `https://aosrelay.viosarcade.xyz/`, runs pm2 `aosrelay` (port 8792; 8790/8791/8010
are the other relays there) and `aostunnel`, and adds a Startup-folder entry. Arguments are in
`relay-settings.bat`: `--trust-proxy --allow 127.0.0.1:32887 --pin 127.0.0.1:32887 --game-config ..\config.toml --alias play.viosarcade.xyz:32887`.
After a new package, `UPDATE.bat` restarts pm2 `aosrelay`, checks `/health`, and rolls back to
`backup\last-good` if it does not answer.
`run-relay.bat` / `start-relay.bat` / `stop-relay.bat` for manual use; `README.txt` for the server.

## Testing locally

`../../tools` (next to the work folder): `pique-venv` (piqueserver built from git for Python 3.13,
with a Cython 3.0.12 workaround) and `pique-test` (port 32899, classicgen map, no master,
`max_connections_per_ip = 0`).

```sh
tools/pique-venv/Scripts/piqueserver -d tools/pique-test
node server/relay.mjs --allow 127.0.0.1:32899 --pin 127.0.0.1:32899 --alias 10.255.255.1:32899 --list
cd tests && npm ci && node play.mjs && node split.mjs && node menus.mjs
```

## Reference sources (outside this repo)

`../../sources/` (next to the work folder): `webspades` (rs-v/WebSpades @ 96ca27c, the imported
base), `betterspades` (xtreme8000/BetterSpades @ a695aaa), `enet` (lsalzman/enet v1.3.18),
`Find Classic Ace Client.mhtml` (the tail of the ChatGPT chat only).

## Menus

Main menu: Skirmish (offline, against bots), Multiplayer, Saved levels, High scores,
Screensaver, Settings. Multiplayer: Host a game / Join by code / Find game (online rooms), LAN,
Bluetooth, Servers and Join by address (not in a one-server deployment), Splitscreen.

## Online rooms and high scores

`server/lobby-core.mjs` holds the rooms (members, teams, ready, chat, kicks, passwords), the
master list and the high scores, with no Node or Workers APIs. Two wrappers serve the same routes
(`/lobby/rooms`, `/lobby/rooms/CODE/ws`, `/lobby/list`, `/scores/start`, `/scores`):

- `server/relay.mjs` + `server/lobby-node.mjs` (default; the relay loads lobby-node.mjs only when it keeps
  rooms itself; `--no-lobby` off, `--lobby-url URL` sends pages elsewhere and never loads it);
- `server/worker/` (Cloudflare Worker: a `Lobby` Durable Object for the list and SQLite scores,
  a `LobbyRoom` per room code), deployed as aceserver.viosarcade.xyz. `npm run dev` runs it on
  8801 (`.dev.vars` allows localhost); `npx wrangler deploy` deploys it.

The page finds the lobby server from `AOS_CONFIG.lobby` (`AOS.lobbyBase()`), which the relay adds
to `config.js`. A room is only the gathering: on Start the host's page runs the game
(`LAN.Host`, kind `online`) and the room hands members its relay room code (`LAN.Join`); each
player joins on the team picked in the room (`?team=`, `web_set_auto_team`). The host leaving the
game ends it for everyone and returns all to the room. Room screens: `web/lobby.js`; slot icons
are Deuce's head from `playerhead.kv6` in the team or player colour (`KV6ICON.head`).

High scores: when a round ends (frag limit, time limit, 3/4-team captures) the host tells each
person `\x01R win kills deaths seconds bots`; their page posts it with a start token fetched when
the round began (`play.js` scoreRound*). Scores are client-reported, so they can be faked; the
server checks tokens, time and rates (see the security notes at the top of lobby-core.mjs).

Discord (Worker only): listed rooms (public or password, never invite only) are posted when they
open (after 20 s, so the host's settings show) and when a game starts, with a `?join=CODE` link;
accepted high scores are posted too. The webhook is the Worker secret `DISCORD_WEBHOOK`
(`npx wrangler secret put DISCORD_WEBHOOK`), never in the repo; `SITE_URL` makes the links.
Player names lose markdown, links and @; posts allow no mentions; at most 20 a minute.

## Updates

`sw.js` serves each page from its own build's cache first, so a deploy never mixes two builds
in a running game. A new build installs in the background and waits; the menu checks for one
30 s after loading, every 15 minutes and on returning to the tab, then shows "Update available:
reload" (`#update-btn`). In a game the pause menu only says it installs on leaving; nothing
reloads by itself. `dist/version.json` ({build}) is written by the build and never cached.
tests/update.mjs fakes a deploy in dist/ and puts it back.

## Host options and screensaver

Host / Skirmish: mode, version (0.75, or 0.52: Ace of Spades Beta 0.52's rules on the 0.75 protocol,
see [docs/AOS-052.md](docs/AOS-052.md); `G` bit 16, `web_v052` / `extras_v052`; each 0.52 rule ticked
in the "0.52 rules" row, sent as the `G` line's second number (`web_v052_rule` / `extras_v052_rule`,
rooms carry `v052`): rifle damage, rifle only, no sprint, fall damage, 3-hit blocks, the pickaxe (tool 4,
key 5, our host and client only), spread, ammo, and Melee damage (off by default); online rooms carry
`version`, Find game shows it and filters by it, Servers shows the master list's `game_version`),
map (Random with a type, a theme and a world size, see Random maps; bundled; saved; imported), limits, 2-4 teams, team names and colours, friendly fire,
fall damage (`extras_fall_damage`), bots and skill, weapon rules. Free-for-all puts everyone on one
team with their own colour: one scoreboard list, kill feed and chat in player colours, no others on
the map, no objectives anywhere.

Zombie Infection (`zombie`; Host, Skirmish and online rooms): Survivors (team 1) against Zombies
(team 2, gray by default). Ten seconds after each map starts (longer while a person is still loading),
about a quarter of the players and bots (at least one) turn and respawn in the zombies' area, the far
side; a survivor who dies turns too ("<name> has joined the infected!"). The survivors win if one is
left when the round time is up, the zombies when none are; then the usual round result, and the next
map starts with everyone a survivor. Nobody changes team by choice (the host refuses it; the team
screen and pause menu item are off). Zombies hold only their arms: the spade's blow, dig and long dig,
drawn as two arms held out (a model built from `playerarms.kv6`); their models are the player's,
recoloured in `src/web_zombie.c` (pale green skin, blood), and their pain and death sounds play lower.
A shot zombie is back in 2 s. Options: round time, Last Man Standing bonus (the last survivor moves,
fires and reloads 1.5x: client physics and weapon timing, and SpadesX's physics, position check, fire
delay and reload timers through `extras_boost`), Reveal Last Man Standing (on everyone's map). Our
client hears `\x01Z phase survivors zombies lms seconds winner` and `\x01K rrggbb` (the next notice's
colour); `G` bits 4 and 8 are the two options. High scores: the survivors left win when time runs
out; the zombies picked at the start win when nobody survives.

Bot paths (`hostserver/web/botpath.c`, followed in extras.c `bot_travel`): A* over places a body can
stand (column and ground block, in a hash table, so under and over bridges), with the moves 0.75's
physics gives (SpadesX `Physics.c`, the same as the clients'): walk; a step of one block (the auto-climb:
standing, not sprinting); drops (up to 4 freely, up to 8 planned at a higher cost, under the clients'
fall damage); crouched through 2-high openings (the body is 2.7 tall
standing, 1.8 crouched); a jump up 2 (the jump lifts the feet about 1.68 and the auto-climb works in the
air; crouching in the air lifts the feet 0.9 but a crouched player cannot climb, so 3 is out of reach);
jumps over 1-2 open columns, with a run-up to a speed that lands on the far side and not past it.
Diggers (the spade allowed: zombies always, others at a higher cost) dig 3-high tunnels straight on and
in stairs up or down, with the spade's long dig through `handle_block_action` (its distance, 1 s timing,
bottom layer and Babel checks); with block physics on, a zombie digs out from under a survivor up high.
Builders (blocks allowed; zombies with "Zombies can build") put blocks underneath (pillar) or ahead (bridge). Costs: a walked
block 10, crouched 30, +4 up, +2 a block down (+8 past four), +20 water, jumps 10 more, a spade action 70 (zombie), 90
(Creative), 160 (others), a block 60. Searches are capped (1500 + 35 x skill places) and sliced: at most
about 25000 places a second over all bots. A bot that gets no nearer jumps, plans again, digs or backs
off, and at last picks another goal. `tests/botpath.mjs` checks six set-ups (box, pillar, tower, crouch,
steps and gaps, maze) on a test map through `host_test` (test hooks; the worker's `test` message).

Objectives out of reach on foot (the enemy intel on a tower, in a bunker, over a ravine; Babel's platform;
a survivor up high when zombies can build): the bot's first search walks only (non-zombies; up to 12000
places), and when it finds no way and ends near the goal, under it, or no nearer than where it starts, a
second search runs in objective mode (`bp_query_t.objective`): blocks 24, spade 30, a heuristic that counts
a climb as stairs to build, stopping after 1200 places with no progress; while the goal stays it is asked
for at once. Stairs beat tall pillars (a second pillar block in a row costs more, a third much more), bots
never dig bot-coloured blocks (`BP_BOT_RGB`: each other's stairs), and places go up to z = 1 (the head
above the map). A path that would run out of blocks halfway stops before that building (it would be
stranded on it), except Babel's stairs and a zombie's; an attacker out of blocks goes home to restock (the
tent, 15 s between). A step failed twice is planned round for 20 s; a bot with no way picks somewhere near
for 8 s, then tries again. Babel: bots go for the neutral intel, first to the platform's edge nearest home
(all of a team build and climb one stair there; z = 0..2 on the platform and z = 1 round it are
protected), and hunt or escort the carrier. Path search takes at most about 3 ms a tick. Stairs are built only where they
reach the goal: never above its height, a pillar only within its height (plus 8) of it horizontally, and
an objective-mode path that does not reach the goal does no building on the way (Babel's stairs and a
zombie's excepted); a search that gave up far off used to end in stairs that grew into the sky.
Bot movement uses the clients' 0.9-wide body (Physics.c: 0.45 each way), so what the clients predict
for a bot at an edge or a wall matches the server (a 0.6 body fell off ledges and slid past walls where
their prediction stayed up: jitter and landing sounds at every update); bots never turn in the air (a
drop's step left behind turned them round mid-fall), pass path steps they are already beyond, pick up a
path again where they land, turn on the spot to a place near and well off to one side (walking on
while turning circled round it), and are never moved by teleport (the clients would see a jump).
`tests/bots-node.mjs` runs bot scenarios in Node on the WASM host, no browser (Babel on a flat and a random
map, tower, bunker, ravines, a ditch, the zombie set-ups, CTF on random maps; `node tests/bots-node.mjs
[scenario ...]`, DEBUG=1|2 for the paths); `tests/capped.ps1` runs it on two cores at idle priority.

Screensaver: a director in `web_api.c` (screensaver_camera) cuts between first person, chase, orbit
and wide shots of the bots, and now and then follows a thrown grenade or rides along a shot
(`web_director_grenade` from grenade.c, `web_director_shot` from player.c). Esc (or Back / Start)
ends it; other input shows a hint button.

Voxlap-style models: in the browser, a cube per voxel lit by its normal (`kv6_web_cubes`), not point
sprites, whose size depends on the GPU.

## Random maps

`web/mapgen/`, run in the server worker (host-worker.js loads `meta.js`, `core.js`, `themes.js`,
`flora.js` and the files the type lists in meta.js). `MAPGEN.generate({seed, size, type, theme,
teams})` returns the .vxl, the SpadesX map TOML, the name, four spawn rects (west, east, north,
south: the worker passes them to `host_area`) and `env` {snow, lava} (to `host_env`). The old
`generate(seed, size)` still works; `web/mapgen.js` is a shim that loads everything.

- Types: Natural: `classic` (Rolling hills, the default: the first generator's map, byte for byte
  in the normal theme; its code is also in `tests/fixtures/mapgen-legacy.js`), `island`, `inland`
  (a valley in rock walls), `archipelago` (sandbars and docks), `floating` (two layers on stalks,
  bridges and 1-in-2 ramps), `flat`. Built: `city`, `western`, `trenches` (mirrored WW1 lines; the
  support trench is the spawn), `castle` (two castles, a river, bridges), `canyon` (arches,
  switchbacks, caves). "Surprise me" and a random theme are picked from the seed in menu.js, so a
  room shows the real type; lobby-core.mjs whitelists type and theme.
- Themes (natural types and canyon): normal, tropical (white beaches, turquoise water, palms,
  flowers), hell (lava at z = 63 and in the lows, water damage 10 a second, no lava within 8 of a
  spawn, ash and charred trees, red fog), snow (snow, snowy pines, ice, pale fog).
- Sizes: Small to Huge shrink the playable part (sea beyond); spawn areas 48 x 96 to 64 x 120.
- Every map: spawn areas flat, dry and open (nothing overhead); a walk over column tops (climb 1,
  drop 4) between the teams and to the middle, mended if a maker left none (`ensureRoutes`);
  loose blocks removed (`anchor`; blocks not joined to the bottom would fall); z = 63 solid.
- Files: core.js (rng, noise, grid, materials, encoder, spawn areas, routes, TOML), themes.js,
  flora.js, terrain.js (the shared natural pipeline), natural.js, floating.js, city.js,
  western.js, trenches.js, castle.js, canyon.js, meta.js (types, labels, groups, size hints).
- Tests: `node --test tests/mapgen.test.mjs` (every type, size, theme and 2 seeds, about 2 minutes;
  `MAPGEN_QUICK=1` for fewer) checks the .vxl, anchoring, spawn areas, routes, TOML,
  determinism and the time (budget 1.5 s a map; the slowest take about 0.6 s in Node).

## Saved levels

Pause menu > Save level (name, replace prompt) keeps the map as it is now (`web_save_level` writes
it with libvxl) in IndexedDB (`web/levels.js`, store `aos-levels`); Export level downloads the
.vxl. Main menu > Saved levels: a grid with top-down thumbnails, Play (Skirmish or Host), Export,
Delete. The host and Skirmish map list has the saved levels and Import level... (a .vxl file,
checked, then saved under a free name).

## Map repository (aos.party)

Saved levels > Browse maps..., and Browse map repository... in the host and Skirmish map list, open
a browser of [aos.party](https://aos.party/), the community map repository (credited on the screen
and in Credits): its pages of 32 maps with thumbnails, title, authors, description and tags, and its
search (titles and authors). Save downloads the .vxl into Saved levels (checked like an import,
with `source: { site, id, title, authors }`, shown on the level's card; a map saved before is reused);
Play > Skirmish / Host saves it too, then opens that setup with it chosen; from the map list, Use
saves it and returns to the setup with it chosen. Games always load maps from Saved levels, so
online rooms need no new map kind.

The site sends no CORS headers, so the relay proxies it (`server/maprepo.mjs`): `/maps/list?page=&q=`
(the listing HTML parsed to JSON), `/maps/thumb/HEX`, `/maps/vxl/ID`. Upstream URLs are built only
from those fixed shapes with checked ids, on https://aos.party (`--map-repo` takes only that or an
`http://127.0.0.1:PORT` mock; `--no-map-repo` turns it off and config.js then says `maps: false`, which
hides the buttons). Caps: listing 512 KB, thumbnail 1 MB, .vxl 10 MB; 20 s timeouts; a 64 MB LRU
cache (lists 10 minutes, files 12 hours, thumbnails 7 days, misses 10 minutes); identical fetches in
flight shared; per client 40 lists, 300 thumbnails and 12 maps a minute; at most 60 site fetches a
minute and 4 at once for the whole relay. Pages find it beside the relay (`AOS.mapsBase()`, like the
lobby), so the apps (page on https://localhost) reach it cross-origin under the relay's origin rules;
another site's page is refused. The service worker never keeps `/maps/` answers. aos.party's
robots.txt allows all user agents (`Content-Signal: search=yes, ai-train=no`); it publishes no terms
of use.

## 3 and 4 teams

Capture the flag and Team deathmatch take 2-4 teams (team 3 red, team 4 yellow by default).
SpadesX's team arrays are sized 4 and team checks go through `extras_team_ok`.
`hostserver/web/teams.c` gives teams 2 and 3 names, colours and spawn areas (west, east, north,
south edges) and runs 3/4-team Capture the flag itself (a base and an intel per team), telling our
client through `\x01N`, `T`, `B`, `I` and `S` lines. The client keeps teams 2-3 in `web_api.c`
(`web_team_rgb`, `web_team_name`), and the team screen (keys 1-N, spectate N+1), scoreboard, chat
and models use them. Only our client can join these games (they are browser-hosted).

The `\x01` side channel is trusted only from the server (chat type system), so another player's
chat cannot fake it. Our client sends its own `\x01` lines (free-for-all colour, flying) only to a server that
has said it is our host (`M`, `web_ext_host`), and each connection starts from plain 0.75 defaults
(`web_reset_host_state`), so an ordinary server (vanilla piqueserver) never sees or gets any of it.

## LAN games

Host and join from the menu's **LAN game** screen; see [docs/LAN.md](docs/LAN.md). The host's
browser runs SpadesX in a Worker; others join over WebRTC, set up by pairing codes (QR, no
relay or internet) or through the relay's rooms when online. Installable from Safari (Share,
Add to Home Screen) and Chromium (Install app button); plays offline once visited.

## Next

- Touch controls: see [docs/TOUCH-PLAN.md](docs/TOUCH-PLAN.md).

- Deploy: run `SETUP.bat` on the server (see Deploy above).
- Rendering: the GL emulation's fog is planar; AoS fog is distance-based. Voxlap-style shading
  check against the native client.
- Map cache in IndexedDB; touch controls; PWA.
