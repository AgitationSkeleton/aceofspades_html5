# LAN games (hosted in a browser)

Phones, tablets and computers on the same Wi-Fi play together without a game server PC and
without the internet: one browser hosts the game, the others join it. Menu: **LAN game**.

Two ways to join, and neither is needed for the other:

- **Pair with host** (no relay, no internet). The joining device shows a pairing code (a QR
  code and text); the host taps **Add a player** and reads it with its camera (or pastes it);
  the host's reply goes back the same way. Two scans per device, then the game runs straight
  over the Wi-Fi.
- **Games on your network / a game code** (when online). The relay introduces the devices: one
  tap, no scanning.

The app keeps every file once visited (sw.js, precache.js from scripts/build.sh), so an
installed app (or a browser that has opened the site once) starts with no internet at all.

## How it fits together

```
 host's browser (index.html)                                   joining browser
 ┌──────────────────────────────────────┐                      ┌──────────────────────┐
 │ Worker: SpadesX server (host.wasm)   │                      │ play.html (game)     │
 │   ▲ in-page link    ▲ data channels  │◄── WebRTC, LAN ─────►│   Module.lanLink     │
 │ play.html (host's own players)       │                      │ web/lan.js (Join)    │
 │ web/lan.js (Host) ── room ──┐        │                      └─────────┬────────────┘
 └─────────────────────────────┼────────┘                                │
                               ▼                                         ▼
                   relay /room: set-up messages, and game datagrams only if WebRTC fails
```

- **Server.** `hostserver/` builds SpadesX (C, GPL-3) to WebAssembly with the same stock ENet
  and browser socket layer as the game (`deps/enet/web.c`); `hostserver/web/library_hostnet.js`
  replaces the relay WebSocket with player links (made-up addresses 10.77.x.y). The main loop
  became `server_tick()`, called about 250 times a second by `web/host-worker.js`; the master
  server, console and signal threads are not built. `hostserver/web/compat.h` maps SpadesX's
  IPv6-ENet-fork calls onto stock ENet. SpadesX's inline helpers need `-fgnu89-inline`.
- **Host page.** The menu page owns the Worker, so the server keeps running while the host's
  game views come and go (and splitscreen players all join it). Each game view asks
  `window.AOS_LAN_LINK(slot)` for a link and sets it as `Module.lanLink`;
  `src/web/library_relay.js` then sends every datagram to the link and stamps replies with the
  address ENet sent to.
- **Joining.** `/room` on the relay (server/relay.mjs): the host gets a four-letter code; a
  joiner sends the code and opens one WebRTC data channel per local player (`p1`..`p4`,
  unordered, no retransmits: UDP-like; ENet does reliability). The relay passes only the
  set-up messages. When the channels cannot connect (client isolation on guest Wi-Fi, no
  WebRTC), datagrams go through the room: `[slot][datagram]` from a joiner, the relay adds the
  joiner's id for the host, `[id:u16][slot][datagram]`.
- **Pairing codes.** `LAN.packDesc` / `unpackDesc` pack a data-channel offer or answer into
  about 90-130 bytes (ICE user and password, the DTLS fingerprint, setup role, and the host
  candidates: IPv4, IPv6 or mDNS uuid) and rebuild a minimal SDP from them; codes are
  base64url, drawn as QR codes by vendor/qrcode.js and read by BarcodeDetector or
  vendor/jsQR.js (web/pair.js). The joiner offers (its channels `p1`..`p4`), the host answers.
  Browsers hide local addresses behind random `.local` names unless the camera is in use; the
  host's camera is on while it builds its reply, so the reply carries its real address and the
  joiner can reach it even where `.local` names do not resolve; the host learns the joiner's
  address from its first packets.
- **Finding games.** `GET /rooms` lists rooms hosted from the asker's own public address, which
  is the same network for home Wi-Fi; the LAN screen polls it. `?lan=CODE` links join directly.

## Limits

- Pairing by hand has no fallback: if the two devices cannot reach each other directly (guest
  Wi-Fi with client isolation), only the relay path works. Pasting codes on both sides (no
  camera) relies on `.local` name resolution, which some networks block.
- SpadesX supports **CTF** and **Babel** (its TC and Arena are unfinished upstream); there are no
  piqueserver scripts. Staff passwords are random, so no one can log in as admin.
- Maps: Border Hallway (ships with SpadesX), or any `.vxl` the host picks, which gets classic
  spawn areas (blue x 0-63, green x 384-447, y 128-383).
- The game runs in the host's tab: closing it ends the game (the page asks first when players
  are in). The Worker is not slowed by a background tab, but phones may suspend a background
  browser.

## Bluetooth

Browsers cannot carry a game over Bluetooth (Web Bluetooth can only connect out to GATT
devices; a page cannot advertise or accept a connection). Bluetooth tethering (PAN) gives the
devices an IP network instead, and the LAN mode (pairing included, with no mobile data) runs
over it unchanged; the LAN screen explains how. Expect two to four players at Bluetooth speeds.

## Tests

`tests/lanoffline.mjs`: the test starts its own site server, two browsers open the site, then
the server is shut down; both reopen the app from its cache, one hosts and the other pairs by
code, and both play. `tests/lan.mjs`: the relay path (list, code, `?lan=` link;
`LAN_FALLBACK=1` takes WebRTC away from the joiner to test datagrams through the room).
