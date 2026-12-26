Ace of Spades HTML5 relay (browser players for this piqueserver)
=================================================================

This folder runs the web version of Ace of Spades 0.75 for this server. One
Node.js process (relay.mjs) serves the game pages from dist\, carries each
browser player's game traffic to the UDP server (WebSocket <-> UDP at /relay),
and lists servers at /servers. A Cloudflare Tunnel (cloudflared) gives it its
public https name, so no port has to be opened on the router. Nothing else in
the piqueserver folder is changed.

Players use:
  https://aosrelay.viosarcade.xyz/                              menu ("Connect to Vio's Arcade")
  https://aosrelay.viosarcade.xyz/?ip=play.viosarcade.xyz:32887  straight into this server

Files
-----
  SETUP.bat           One click, run it first. Finds or installs Node.js 18+, pm2
                      and cloudflared (always run by its full path, never from
                      PATH), signs in to Cloudflare the first time, creates the
                      tunnel "aosrelay" and the name aosrelay.viosarcade.xyz,
                      starts the relay and the tunnel under pm2 (aosrelay,
                      aostunnel), saves them, and adds "aos-html5-relay.bat" to
                      the Startup folder so they come back after a reboot.
                      Safe to run again.
  relay-settings.bat  Defaults for any server: host name, tunnel, port (8792),
                      the game server address, which servers can be joined
                      (ACCESS), extra page origins, and from those the relay's
                      arguments. Edit, then run SETUP.bat again.
  relay-settings.local.bat
                      This deployment's own values, read after the defaults:
                      the host name, ALIASES, NAME=Vio's Arcade, ACCESS=only,
                      LOBBY=https://aceserver.viosarcade.xyz.
  UPDATE.bat          After new files were copied in: restarts the relay, checks
                      it answers, and rolls back to the last good copy if not
                      (see "Updating the site later").
  start-relay.bat     Starts the relay and the tunnel under pm2 again.
  stop-relay.bat      Stops both (piqueserver keeps running).
  run-relay.bat       Runs the relay in a window with a verbose log, for testing.
                      Run stop-relay.bat first (same port).
  app\relay.mjs       The relay (Node 18+, no npm packages), with lobby-*.mjs.
  dist\               The built game site.
  bin\                Only there if SETUP.bat had to download cloudflared.
  backup\             Made by UPDATE.bat: last-good, older, failed-relay.mjs.

First run
---------
Double-click SETUP.bat. If this machine has not signed in to Cloudflare yet, a
browser opens: choose viosarcade.xyz. Then open
https://aosrelay.viosarcade.xyz/servers to check: it lists the servers.
Logs: pm2 logs aosrelay  /  pm2 logs aostunnel

Updating the site later
-----------------------
In the project: bash scripts/build.sh, then
  node server/deploy-windows/package.mjs "\\gameserver\share\webrelay"
That replaces app\relay.mjs, dist\ and these scripts. A new dist\ alone is served
at once (players reload the page); after a new app\relay.mjs, run UPDATE.bat here.
It checks relay.mjs for syntax errors, restarts pm2 "aosrelay", and waits up
to 15 seconds for http://127.0.0.1:8792/health to answer "ok":
  - ok: relay.mjs and dist\ are copied to backup\last-good (the copy before
    that moves to backup\older), and it prints UPDATE OK.
  - not ok: it puts backup\last-good back, restarts again, prints ROLLED BACK
    (or ROLLBACK FAILED), and keeps the failed relay.mjs as
    backup\failed-relay.mjs. Look in pm2 logs aosrelay for the reason.
The first run has no backup yet, so it cannot roll back; run it once on a
working relay to make one. Changed settings (relay-settings*.bat) need
SETUP.bat instead, which passes the new arguments to pm2.

Player limit
------------
Every browser player reaches the server from the relay's address, so
max_connections_per_ip = 3 in config.toml limits browser players to 3 in total;
raise it (or set 0) if you want more. For the same reason a ban by IP on a
browser player bans every browser player.

Which servers can be joined
---------------------------
For the same reason another server's host can ban the relay's address and
shut out every browser player, so ACCESS=only (relay-settings.local.bat)
keeps the relay to this machine's server (GAME). The page then shows one
"Connect to Vio's Arcade" button in place of the server list and join by
address, and has no relay setting. The server's public name (ALIASES) and its
master-list entry are sent to it through loopback, so links such as
?ip=play.viosarcade.xyz:32887 work without the router looping back.
ACCESS=list also offers the master list; ACCESS=open (the default without the
local file) also allows direct join to any public server.

Online rooms and high scores
----------------------------
Multiplayer > Host a game / Find game / Join by code, and High scores, use a
lobby server. LOBBY (relay-settings.bat) picks it: empty = this relay keeps the
rooms and scores (app\scores.json); a URL = another server, such
as the Cloudflare Worker in server\worker of the repository
(aceserver.viosarcade.xyz for this deployment); off = none, and the site hides
those buttons. Games themselves run in the host's browser, as LAN games do.

LAN games
---------
The site's "LAN game" screen lets a player host a game in their own browser
(no server PC); others on the same Wi-Fi join it. The relay only introduces
them (and carries the game when their network blocks device-to-device
traffic). Nothing to set up here.

Banned weapons
--------------
The relay reads ..\config.toml's [weapons] section (weaponcontrol.py) and the
game leaves banned guns off the weapon select screen. Edits apply on the next
join; no relay restart is needed.

More addresses for the same site: put them in EXTRA_HOSTNAMES (relay-settings.local.bat)
and run route-dns.bat, or run route-dns.bat with an address. It finds cloudflared by its
full path and adds the DNS record that points the address at this tunnel.
