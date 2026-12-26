<p align="center"><img src="docs/logo.png" alt="Ace of Spades" width="480"></p>

<h3 align="center">Ace of Spades HTML5</h3>

<p align="center">
Classic Ace of Spades (0.75) in the browser and as an app: online rooms, LAN and splitscreen, bots, random maps, touch and gamepad controls, and it plays on the community's piqueserver and SpadesX servers.
</p>

<p align="center">
<b><a href="https://aceofspades.viosarcade.xyz">Play in your browser</a></b> &middot;
<b><a href="https://github.com/AgitationSkeleton/aceofspades_html5/releases/latest">Download the apps</a></b>
</p>

<p align="center">
<img src="docs/shots/city.png" width="49%" alt="A team deathmatch in a city">
<img src="docs/shots/snow.png" width="49%" alt="Capture the flag on a snowy island">
<img src="docs/shots/western.png" width="49%" alt="A western town">
<img src="docs/shots/tropical.png" width="49%" alt="A tropical archipelago">
</p>

A fork of [BetterSpades](https://github.com/xtreme8000/BetterSpades), by way of [WebSpades](https://github.com/rs-v/WebSpades), compiled to WebAssembly.

## Features

- **The classic game**: the 0.75 protocol, models, sounds and feel, with a few quality-of-life additions: a pause menu with key binds, sensitivity, invert and field of view, and joining a server straight from a link (`?ip=host:port`).
- **Skirmish**: an offline game against bots, in capture the flag, team deathmatch, deathmatch, Creative or Zombie Infection, with a choice of weapons, teams (up to four) and rules.
- **Random maps**: hills, islands, valleys, archipelagos, floating islands, flatlands, cities, western towns, WW1 trenches, castles and canyons, in normal, tropical, hell (glowing lava) or snow (falling snow) themes and four sizes.
- **Multiplayer**: online rooms joined by code, by link (the address bar shows the room's link) or from a list; LAN games hosted in the browser, joined with a QR or text code (no internet needed); public servers through the relay.
- **Splitscreen** for up to four players on one screen, with gamepads.
- **Touch controls** for phones and tablets, an installable offline web app, and apps for Windows, macOS, Linux and Android.
- **Saved levels**: save the map you are playing, export it as `.vxl` (vanilla-compatible, or with a SpadesX `.toml` for lava and snow), import your own.
- **Community maps**: browse the [aos.party](https://aos.party) map repository from Saved levels or the host menu, and play any map in a skirmish or a room.
- **High scores** and a screensaver that watches bots play.

## Downloads

Every [release](https://github.com/AgitationSkeleton/aceofspades_html5/releases/latest) has the same game as the website at that version:

| Platform | File | Notes |
| --- | --- | --- |
| Windows | `AceOfSpades-x.y.z-win-x64.exe` | Installs and keeps itself up to date (the `.zip` runs without installing). Windows may warn that it does not know the publisher: More info, Run anyway. |
| macOS | `AceOfSpades-x.y.z-mac-universal.dmg` | The first time, right-click the app and choose Open. |
| Linux | `AceOfSpades-x.y.z-linux-x86_64.AppImage` | Make it executable and run it (or install the `.deb`). |
| Android | `AceOfSpades-x.y.z-android.apk` | Open it on the phone to install it. The app says when a new version is out. |
| iPhone / iPad | | Open the website in Safari: Share, Add to Home Screen. |

## Running your own

The game is a static site plus one small Node.js server. Browsers cannot send UDP, so `server/relay.mjs` carries each player's game traffic between a WebSocket and the game server's UDP port. It also serves the site, lists servers, and can keep online rooms and high scores.

### Build

Needs [Emscripten](https://emscripten.org) (`emcc` on the PATH), CMake, Ninja and Node.js 18 or later.

```sh
bash scripts/build.sh          # -> dist/
node server/relay.mjs          # the site and the relay on http://localhost:8791/
```

`node server/relay.mjs --help` lists the options. The most useful:

- `--pin host:port` puts your server first in the list; with `--only-pins` the page shows a single "Connect" button for it, and the relay joins nothing else.
- `--alias host:port` gives your server's public name, so players inside your network reach it too.
- `--lobby-url URL` uses a separate lobby and score server (below) instead of the relay's own.

The relay needs no npm packages. Put it behind a reverse proxy or a tunnel for HTTPS: phones and installable web apps need a secure page.

A piqueserver behind one relay sees every browser player coming from the relay's address, so raise its `max_connections_per_ip`.

### On a Windows game server

`server/deploy-windows/` has one-click scripts: `SETUP.bat` installs Node.js, pm2 and cloudflared, creates a Cloudflare Tunnel and starts everything; `UPDATE.bat` restarts after an update and rolls back if the relay does not answer. Its `README.txt` has the details. Copy a build there with `node server/deploy-windows/package.mjs <folder>`.

### Lobby and scores on Cloudflare

`server/worker/` runs the same rooms and high scores as a Cloudflare Worker with Durable Objects. Set `ALLOWED_ORIGINS` and `SITE_URL` in `wrangler.jsonc` to your site, optionally the secret `DISCORD_WEBHOOK` for posts about new rooms and scores, then `npx wrangler deploy`.

### Apps

- **Desktop** (`client/`, Electron): after building, `AOS_APP=desktop AOS_APP_OUT=build/app-site node mobile/web.mjs`, then `npm install` and `npm run dist` in `client/`.
- **Android** (`mobile/`, Capacitor): `npm install` and `npm run sync` in `mobile/`, then build `mobile/android` with Gradle. `mobile/README.md` covers signing.

The apps carry the game's files and use the relay and lobby of the site named by `AOS_APP_SITE`. That site must allow the page origin `https://localhost`, which the relay does by default. `.github/workflows/app.yml` builds and releases them all when a `v*` tag is pushed.

### Tests

`tests/` has headless browser tests (Playwright) and plain Node tests: `node tests/<name>.mjs`. Most expect a relay running on `AOS_PORT`.

## Credits

- **Ace of Spades** (classic, 0.75) was created by Ben Aksoy; Jagex took the game over in 2012. The 0.75 models, sounds and logo come from the original game, as packaged by BetterSpades. Ace of Spades and its assets belong to their owners. This is an unofficial, non-commercial fan port, not affiliated with or endorsed by them.
- **Menu music** by The Naive Machine, from Jagex's Ace of Spades (2012).
- **BetterSpades** by ByteBit (xtreme8000) and contributors.
- **WebSpades**, the WebAssembly port of BetterSpades, by rs-v and Animoe.
- **SpadesX** (the in-browser server for skirmish and LAN games) by Haxk20, Rakete, CircumScriptor, xtreme8000, rndtrash, lancilloty and jessehorne; physics from pyspades by Mathias Kaerlev.
- **Fixedsys Excelsior** by Darien Valentine.
- Libraries and their licences are listed on the game's Credits screen and in `dist/licenses` after a build.

## License

[GPL-3.0](LICENSE), like BetterSpades and SpadesX.
