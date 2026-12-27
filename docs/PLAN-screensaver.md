# Plan: screensaver (bots on a random map, spectated)

Status: plan only, nothing built. A random `mapgen.js` map, a random mode (CTF, Babel, TDM, DM),
the in-browser SpadesX host with bots, and the WASM client joined as a spectator with an auto
camera that cycles between bots. Modelled on the screensavers of ShareDoom
(`src/shell/saver.js`, `engine/src/doom/sd_saver.c`), ShareQuake (`src/shell/saver.js`) and
Armagetron HTML5 (`web/page/shell-ui.js`, `docs/html5/SHELL.md`, `src/engine/eCamera.cpp`).

## 1. How the three references do it

| | ShareDoom | ShareQuake | Armagetron HTML5 |
|---|---|---|---|
| Start | Main menu > Screensaver | Main menu > Screensaver | Main menu item, or after 1 / 3 / 10 idle minutes at the main menu (setting, default manual) |
| Map and mode pick | weighted table of sources (`SAVER_WEIGHTS`); random map; single player or a 4-bot deathmatch (`SAVER_SKIRMISH` 30%); never the same roll twice in a row (`rollSaver(rand, {last})`) | weighted set (LibreQuake DM 40, DM 35, TF 25), shuffled into a map rotation (`mapcycle.txt`) | fixed duel arena; the title backdrop also rolls random arenas every 75 s |
| Bots | engine's rule bots; player 1 is a bot too (`-sdsaver`) | server bots by quota (`qw_bot_quota` 5, TF 8), skill 0.5 or 0.75 | 2 bots at full strength (`SP_NUM_AIS 2`, IQ 100) |
| Watching | the view follows one bot, moves on when it dies or every 45 s; the view is not game state | player joins as spectator (`setinfo spectator 1`) and FTE's `cl_autotrack` follows the best player; re-armed 2 s after each level start | player 1 spectates (`SPECTATOR_MODE_1`); auto camera cuts every 6-11 s between six shot types (high chase, side track, isometric, low from ahead, trackside, steep), clamped inside the arena |
| End of a round | engine reports it (`saverStatus()` polled every 250 ms): exit, frag/time limit, bot death, or time cap (300 s SP / 240 s DM); next roll starts | server changes map by itself every 4 min | limits set so high it never ends; if it does, another starts |
| Caption | map title and mode for 5 s (`#saverinfo`) | map and "Deathmatch - bots" for 5 s | none (HUD off) |
| Input | no input reaches the game; Esc, pad Start or a tap pauses (pause menu: back to title) | the same | Esc / Start opens its menu (END SCREENSAVER); camera keys still work; keys that could make the spectator join (Enter, T, B, console) are blocked |
| Sound | game sound on | game sound on | game sound on |
| Saved / sent | nothing (no scores, no ghosts, never online) | nothing | settings restored on exit |
| Low-end | nothing special | nothing special | nothing special; the backdrop is a setting (Live / off) |

Common shape: a `Saver` class owning a roll (`rollSaver`), a `play(roll)` that starts a local
game with bots, a poll for "round over", a short caption, input fenced off except one key that
opens a menu, and `stop()` cleaning up.

## 2. The AoS version

### 2.1 Pieces it reuses

- `web/mapgen.js`: `MAPGEN.generate(seed) -> {vxl, toml, seed}`, already run inside
  `host-worker.js` for `map: {random: seed}`.
- `LAN.Host` (`web/lan.js`): starts the SpadesX Worker and hands out `localLink()`s. The
  screensaver uses it with no room: a new option `room: false` skips `openRoom()`, so nothing goes
  to the relay and it runs offline.
- `startPlay(addr, players, 'host')` in `menu.js`: one `play.html` iframe on the host link.
- The host options being added: assume `config.bots = {count, skill}`, `config.mode` in
  `ctf | babel | tdm | dm`, `config.fragLimit`, `config.timeLimit`, `config.capLimit`, and
  `config.teams` colours.
- BetterSpades' spectator mode: team select key 3 (`hud.c`, `WINDOW_KEY_SELECT3 ->
  TEAM_SPECTATOR`), `cameracontroller_spectator()` with `cameracontroller_bodyview_mode` to view
  from a player's eye, and `player_can_spectate()`.

### 2.2 New and changed files

| File | Change |
|---|---|
| `web/saver.js` (new) | `SAVER_WEIGHTS`, `rollSaver(rand, {last, lowEnd})`, `class Saver` (`play`, `next`, `poll`, `caption`, `stop`), the screensaver menu. |
| `web/menu.js`, `web/index.html` | main menu **Screensaver**; idle timer; `?saver` URL param; `#saver-caption` and `#saver-menu` overlays. |
| `web/lan.js` | `Host` option `room: false`; `Host.events` passes on Worker `event` messages. |
| `web/host-worker.js` | pass `bots`, mode and limits into `configToml()` (from the host-options work); post `{type: 'event', kind: 'round-end'}` when SpadesX reports a map end / capture or frag limit (needs a hook in hostserver's glue, e.g. `hostEvent(kind)` called from the map-change path). |
| `web/play.js` | `?saver=1`: join as spectator automatically (`Module._web_action(3)` when the team screen shows), no HUD prompts, no pause on lost pointer lock, no pointer lock request at all; turn on the director (`Module._web_saver(1)`); forward allowed keys only (2.6). |
| `src/web_api.c`, `src/cameracontroller.c` | the auto camera (2.5): `web_saver(int on)`, `web_saver_target()` (for tests and the caption). |
| `web/flyby.js` | `Flyby.pause()` / `resume()` hooks so it stops drawing while the screensaver runs (it already sleeps when `#menu-screens` is hidden; make it explicit). |
| `web/settings.js` | Settings > General: **Screensaver**: Manual only / after 2 / 5 / 10 idle minutes; **Screensaver sound**: Off / On. |

### 2.3 How it starts

- **Menu item**: Main menu > **Screensaver** (as in all three references).
- **Idle**: optional, at the main menu only (`screen === 's-main'`, no LAN host or game running),
  after the chosen minutes with no `keydown`, `pointerdown`, `wheel`, `touchstart` or pad input
  (`readPads()` already polls pads in `menu.js tick()`). Default **Manual only** on every device,
  the same as Armagetron (an unattended 250 Hz server plus a renderer is heavy for laptops and
  phones).
- **URL**: `?saver` (random) or `?saver=<seed>` (that map, for tests and screenshots), and
  `&saverMode=tdm`, `&saverCap=30` (seconds per round), for tests.

### 2.4 A roll

```js
export const SAVER_WEIGHTS = { ctf: 35, tdm: 30, dm: 20, babel: 15 };
export const SAVER_CAP_S = { ctf: 360, babel: 360, tdm: 300, dm: 240 };   // round time cap
export const SAVER_CAPTION_MS = 5000;

rollSaver(rand = Math.random, { last = null, lowEnd = false }) -> {
  seed,                         // (rand() * 2**32) >>> 0
  mode,                         // weighted, never the same mode twice in a row
  bots: { count, skill },       // team modes 8 (lowEnd 4), DM 6 (lowEnd 4); skill 0.4..0.8
  teams,                        // a random pair from the team colour presets (host options), or classic blue/green
  limits: { capLimit: 3, fragLimit: 25, timeLimit: cap / 60 },
  cap,                          // SAVER_CAP_S[mode]
}
```

`rand` is injected (mulberry32 from a seed for `?saver=<seed>`), so tests can reproduce a roll,
as ShareDoom's `rollSaver(rand)` allows.

Babel needs its tower platform and spawn settings in the map toml. `MAPGEN.generate(seed,
{mode})` gets a `babel` variant (a flat platform in the middle at the top layer, intel there,
spawns as now). Until it exists, the Babel weight is 0.

### 2.5 Running a round

1. `Saver.play(roll)`: `new LAN.Host({name: 'Screensaver', mode, map: {name: 'Random', random:
   roll.seed}, bots: roll.bots, teams: roll.teams, ...roll.limits, room: false})`, then
   `await host.start()`. Map generation takes place in the Worker, so the page stays responsive.
2. `startPlay('lan:32887', [{slot: 1, device: 'any'}], 'host')` with extra query
   `saver=1&mute=<0|1>`: the iframe joins as **spectator**, named "Spectator".
3. The caption shows for 5 s: `Random map #A3F1` / `Team Deathmatch - 8 bots` in the menu's
   Fixedsys style (`#saver-caption`, as `#saverinfo` in the references).
4. **Round over** when the Worker posts `event: round-end`, or `roll.cap` seconds pass, or no
   bot is alive and active for 20 s (a stuck server). Then `Saver.next()`: a fade to black (CSS
   opacity, 400 ms), `stopPlay()`, `host.stop()`, new roll, `play()`. Each round gets a new
   Worker and a fresh client page. That is slower than a map change in place but needs no server
   map rotation and frees every round's memory. If start-up proves too slow (map generation plus
   client map load, about 1-2 s here), a later step can change the map in place with SpadesX's
   map rotation.

### 2.6 The auto camera (C, `cameracontroller.c`)

`web_saver(1)` turns on a director used only while `camera_mode == CAMERAMODE_SPECTATOR`:

- **Target choice** (`saver_pick_target()`): among `player_can_spectate()` and alive players,
  score = carrying the intel (+5), an enemy within 30 blocks (+2 each, up to 3), fired in the last
  2 s (+2), near the enemy intel in CTF (+1), followed recently (-3, so it moves around). It
  switches every 8-14 s, or 2 s after the target dies (hold on the death first, as ShareDoom does
  on frags).
- **Shots** (a smaller set than Armagetron's six, cut on each switch and once mid-hold):
  1. *eye*: the existing `bodyview_mode` view from the bot's eye;
  2. *chase*: 4 blocks behind, 1.5 above, looking at the bot; pulled in towards it when
     `aabb_intersection_terrain` hits (the same terrain test the spectator camera already does);
  3. *overview*: a slow orbit 25 blocks out and 15 up, around the midpoint of the target and its
     nearest enemy. Used when nobody is alive, too.
  Camera motion is smoothed (critical damping, about 0.3 s) so cuts are the only jumps.
- The director only moves the local camera. It is never game state and sends nothing (the
  spectator's orientation packets stay as the game sends them).
- `web_saver_target()` returns the followed player id (or -1), so the caption can say
  "Following Bot 3" and tests can see it change.

The JS side never feeds the game synthetic input for this. Everything goes through exported
functions.

### 2.7 Input and exit

- **Started by idle**: any key, click, touch or pad button ends the screensaver and returns to
  the main menu (classic screensaver behaviour; the event is swallowed so it does not also click
  a menu item).
- **Started from the menu**: Esc, pad Start, or a tap opens `#saver-menu`: **Resume**,
  **Next map**, **Play this map** (stops the screensaver and opens Host a game with the same
  seed and mode filled in), **End screensaver**. Other keys are kept from the game. In
  particular Enter, T, Y, `,` and `.` (team / gun screens), `/` and the number keys are blocked,
  as Armagetron blocks the keys that could make the spectator join. Mouse buttons are blocked, so
  BetterSpades' own LMB/RMB spectator cycling does not fight the director.
- `stop()` clears timers, removes listeners and the caption, stops the host Worker, restores the
  `history.replaceState` URL, and shows the menu (flyby resumes).

### 2.8 Sound

- The setting **Screensaver sound**: Off by default when started by idle (unattended rooms),
  and follows the player's volume when started from the menu unless set to Off. Passed as
  `mute=1` to `play.html` (already supported for splitscreen).
- The menu music (`updateMusic()`) stops while the screensaver runs and comes back after it.

### 2.9 Low-end and background

- `AOS.lowEnd` (touch, 4 cores or fewer, 4 GB or less): bots 4, view distance 64, half frame rate
  and resolution from `AOS.renderScale` (as the game already does), caption only, no mid-hold
  cut.
- `document.hidden`: stop the round (`host.stop()`, `stopPlay()`) and start a fresh roll when the
  tab is visible again. The Worker's 250 Hz tick keeps running in a background tab, which would
  waste battery for nothing on screen.
- `prefers-reduced-motion`: overview shot only, slower orbit, cuts no more than every 14 s.
- A failure to start (Worker error, no WebGL, map load timeout of 20 s) shows a one-line status
  and returns to the menu. There is no retry loop.

### 2.10 Relation to `flyby.js`

- `flyby.js` stays the menu background: plain WebGL, no WASM, no Worker, cheap enough to run
  under the menus on every device. It already shows soldiers (kv6 models) skirmishing on a small
  generated island.
- The screensaver is the real game: full 512x512 map, SpadesX bots, real weapons and sounds,
  full screen with no menus. It replaces the flyby while running (flyby paused, `#menu-screens`
  hidden by `startPlay`).
- A shared look: the flyby island and `mapgen.js` already use the same style and the same RNG
  (mulberry32). An idle start can begin with a 1 s cross-fade from the flyby to the game.
- Not planned: running the screensaver as the live menu background, as Armagetron's title
  backdrop does. A SpadesX Worker plus the WASM client under the menus is too heavy for this
  project's low-end targets. The flyby already fills that role.

## 3. Phases

1. **Roll and shell.** `web/saver.js` with `rollSaver`, menu item, `?saver`, caption, saver menu,
   exit paths. Join as spectator via `?saver=1` in `play.js` (`_web_action(3)`). Uses the current
   host (CTF / Babel, no bots). This proves the start, spectate, next and exit cycle with an
   empty map.
2. **Bots and modes.** Wire `bots`, TDM / DM and limits once the host-options work lands; Worker
   `round-end` event; Babel map variant in `mapgen.js`.
3. **Director.** `web_saver`, target scoring, three shots, smoothing, `web_saver_target`.
4. **Idle and settings.** Idle timer, sound setting, low-end and background handling,
   reduced motion, flyby cross-fade.
5. **Polish.** "Following Bot n" caption, Play this map, docs in PROJECT.md.

## 4. Tests

- Unit (`node --test tests/saver.test.mjs`, no browser): `rollSaver` with a seeded `rand`: the
  weights hold over 10 000 rolls (within 2%), no mode repeats, lowEnd bot counts, Babel weight 0
  without the map variant, caps per mode.
- Browser (`tests/saver.mjs`, one headless Chromium, pointer lock stubbed, windows hidden, run
  alone because of PC load): `?saver=12345&saverMode=tdm&saverCap=25`:
  - the host Worker is running and reports bots > 0 (Worker `status`);
  - the client is a spectator (`web_status[8]` is the spectator team) and never leaves it;
  - `web_saver_target()` changes at least twice within 40 s;
  - pressing T or Enter does not open chat or the team screen; Esc opens `#saver-menu`;
    **Next map** starts a new seed (caption text changes); **End screensaver** returns to
    `s-main` with no Worker left (`performance` check that no `host-worker.js` remains);
  - after `saverCap` the next round starts by itself;
  - an idle start (`?saverIdle=0.05` minutes, a test-only hook) and any key ends it.
- `tests/flyby.mjs`: the flyby stops drawing while the screensaver runs and resumes after.

## 5. Risks

| Risk | Mitigation |
|---|---|
| Bots, TDM and DM not in SpadesX yet | Phase 1 works without them; roll falls back to modes and options the host reports it supports |
| SpadesX spectator handling (team -1) untested in the browser host | test in Phase 1; if it fails, join a team and keep the local player dead and hidden (worse; avoid) |
| Round start time (Worker load, 512x512 map generation, client map load) | fade covers it; measure; switch to an in-place map change if over 3 s |
| Heavy on laptops and phones | idle start off by default, lowEnd settings, stop in background tabs |
| Bots stuck on generated terrain (no nav data) | stuck detector ends the round after 20 s with no live, moving bot; the bots work owns pathing |
| Director picks boring shots | scoring weights in one table (`SAVER_CAMERA` in C, exported for tuning), tuned by watching saved seeds |
| Input leaking into the game (spectator joins a team) | key and mouse fence in `play.js`, and the spectator join is re-asserted if `web_status[8]` changes |
| Memory growth over hours | a fresh Worker and iframe each round; a test runs 10 rounds and checks `performance.memory` where available |
