# Touch controls (plan)

Touch play for phones and tablets, modelled on ShareDoom's and Zandronum HTML5's touch
controls.

**Status (2026-12-24): T1-T6 built.** `web/touch.js` (the controls, both schemes, palette, team /
gun screen taps, layout editor), `src/web_api.c` (`web_touch_look`, `web_select_tool`,
`web_set_color`, `web_action`, `web_chat`, `web_status`), the input mixer and chat box in
`web/play.js`, the Touch settings tab, touch seats and Facing in the splitscreen lobby, and the
phone parts (rotate prompt, full screen, no zoom, lost-graphics screen, slow-device hint,
manifest + service worker). Tested headless by `tests/touch.mjs` and `tests/touchsplit.mjs`.
Not done from this plan: map drag-panning (BetterSpades' big map has no pan), a "show while dead"
switch, and testing on real phones. The rest of this file is the plan as written.

Sources read:
- ShareDoom `sharedoom-priv/src/input/touch.js` (the `TouchControls` class: id's Doom Classic
  for iOS layout, its four schemes, touch ownership, seats for splitscreen) and
  `src/input/orientation.js`.
- Zandronum HTML5 `zandronum-html5-priv/docs/research/mobile.md` (the plan this one follows),
  `src/input/touch.js`, `touchsettings.js`, `src/shell/touchsetup.js`, `touchui.js`, and
  `engine/src/web/webtouch.cpp`. ShareQuake's additions are there too: the fire stick, buttons
  each shown or hidden and sized, separate look speeds, lookspring.
- This repo: `src/web_api.c` (pad input), `web/play.js`, BetterSpades' own `USE_TOUCH` code in
  `hud.c` (`hud_ingame_touch`, `hud_ingame_onscreencontrol`). That code is SDL-only and has a
  fixed layout, so we keep it for reference only and do not use it.

## 1. What AoS needs from touch

AoS sends the server **digital** movement (WASD flags), orientation, two mouse buttons, the tool,
the block colour and a few one-off actions. So, unlike Doom, analog movement is not needed: a
stick is read as eight directions, and its outer ring sprints (ShareDoom's TURBO ring).

| Control | Does | Notes |
|---|---|---|
| Move stick | W/A/S/D, sprint on the outer ring | floating (Modern) or fixed (Dual stick) |
| Look | swipe on the right half: turns the view by the finger's motion | as the mouse does; separate across / up-down speeds, invert |
| Fire | held = left mouse | fires under a held finger. **Fire stick** option: dragging it also looks (ShareQuake) |
| Aim | right mouse: toggles sights (or held, with Hold to aim) | for the spade: dig 3; for the block: line build (see Block) |
| Jump | Space | |
| Crouch | Ctrl as a **toggle** | holding is awkward with thumbs |
| Reload | R | hidden unless holding the gun |
| Tool bar | four icons (spade, block, gun, grenade), tap to pick | replaces 1-4 and the wheel; at the bottom middle, as the HUD shows them |
| Colour | tap the HUD's 8x8 palette to pick a colour directly; eyedropper button = E | shown while holding a block |
| Block line | hold Aim on a block, drag to the end, release | AoS's right-drag line build |
| Grenade | hold Fire to cook, release to throw | already how Fire works |
| Map | M (toggle); drag pans when the big map is open | |
| Scores | Tab (held) | |
| Chat | opens an HTML text box (the phone's keyboard), Send = Enter, a Team switch | see 1.4 |
| Menu | the pause menu | always shown |
| Team / gun screens | tap one of the three columns | BetterSpades already lays them out in thirds |

Defaults on: move, look, Fire, Aim, Jump, Crouch, tool bar, Reload (gun only), palette and
eyedropper (block only), Map, Menu. Off: Scores, Chat (in the menu instead), Sneak.

### 1.1 Schemes

Two, not ShareDoom's four: the single thumbpad and the rotor do not fit a mouse-look game.

- **Modern (default):** the move stick appears where the left thumb lands and follows it past its
  edge. A swipe on the right half looks. Fire sits bottom right (optionally a fire stick), with
  Aim and Jump beside it.
- **Dual stick:** fixed move stick bottom left, fixed look stick bottom right (a *rate*, with
  ShareDoom's dead band and ramp). Fire and Aim sit above the right stick. For players coming from
  console-style mobile shooters.

The geometry is ShareDoom's: a 480x320 virtual screen. Positions scale per axis and sizes by the
smaller ratio, so a layout works on any aspect ratio.

### 1.2 Touch ownership (from ShareDoom)

- A finger belongs to the control it landed on until it lifts (`holdButton` / `touchFrom`).
- Fire works while another finger holds the move stick or looks.
- A finger landing on empty space on the right half becomes the look finger. On the left half it
  becomes the move stick (Modern).
- Up to five fingers are tracked. Extra fingers are ignored. `touchcancel` releases everything.

### 1.3 Feeding the game

Same reasoning as Zandronum's plan (§1.2 there): use dedicated exports, not a fake gamepad or
fake mouse. Most of the plumbing already exists in `web_api.c` for the gamepad:

| Export | Use | Status |
|---|---|---|
| `web_pad(actions, mx, my, lx, ly)` | held buttons, move stick, look **rate** (dual stick) | exists |
| `web_touch_look(dyaw, dpitch)` | look **deltas** in radians (swipe look, fire stick): straight onto `camera_rot_x/y`, like the mouse | new, ~10 lines |
| `web_select_tool(i)` | the tool bar (same code path as keys 1-4, sound included) | new |
| `web_set_color(x, y)` | palette cell -> `players[local].block` + `network_updateColor()` | new |
| `web_chat(text, team)` | sends a chat message (no key emulation, so `/commands` work as typed) | new |
| `web_status(int* out)` | per frame: held tool, ammo, blocks, grenades, colour, screen open, alive, spectator, camera mode, chat open, aiming | new; `web_state()` covers part |

**Input mixer.** Pad and touch must not both call `web_pad` every frame, or each would release
the other's buttons. `play.js` gets one mixer: it ORs the action bits and takes the larger of each
axis, then makes one `web_pad` call a frame. Swipe deltas go through `web_touch_look` separately.

### 1.4 Text entry

Chat opens an `<input>` over the game, focused, so the phone's keyboard comes up. Send closes it
and calls `web_chat`. While the box is open the game is paused for input, as with the pause menu
(`web_set_paused`). The name field in Settings uses the same input. Team chat is a switch on the
box, not a second button.

### 1.5 Detection and visibility

ShareDoom's rule, with a Settings choice of **Auto** (default) / On / Off:
- In Auto, the first touch on the game shows the controls and a mouse move hides them.
- Touch devices (`pointer: coarse`) start with them shown.
- The pause menu and all page menus already work by tap (they are HTML), and their buttons are
  big enough for thumbs on phones (the `max-width: 560px` layout).

## 2. Settings (Touch tab)

Taken from `zandronum-html5-priv/src/input/touchsettings.js`:
- Controls: Auto / On / Off; scheme; opacity; show controls while dead.
- Look: speed across and up/down (separate), invert X / Y.
- Fire stick: off / extra / replace Fire, with a dead band so a landing thumb fires without
  turning.
- Buttons: each shown or hidden and sized 0.5x to 2x (`touchButtons`), with Reset.
- **Layout editor:** drag any control to move it, pinch it to resize, saved per player as
  `touchLayout { scheme, spots }` (ShareDoom's `edit()`).
- Vibration on firing and on being hit (`navigator.vibrate`, Android only), off by default.

Stored in the player's profile with the other settings (`AOS.loadProfile`).

## 3. Splitscreen on one tablet

Our splitscreen is already one iframe per player. The browser sends each touch to the iframe it
lands in, so **seats come for free**: every touch player gets a full set of controls inside their
own view and drives only their own game.
- Lobby: a third device kind, **Touch**. "Tap here to join" in each quadrant; the slot gets
  `kb=0&touch=1`. Touch frames keep `pointer-events` (pad-only frames turn them off).
- **Facing** (ShareDoom): for two players across a phone or tablet lying flat, player 2's iframe
  is turned 180 degrees with CSS `rotate(180deg)`. Touch coordinates turn with it, so the
  controls need no extra code.
- Portrait with two players: one view at each end, both landscape-shaped (2.4 in mobile.md).

## 4. Phones and tablets

- **Performance:** the low-end defaults exist already (`AOS.lowEnd`, resolution Auto (low) =
  0.75x on touch devices, view distance, half frame rate). Next would be a first-run hint
  ("Running slowly? Lower the resolution") when the frame rate stays under 30 for ten seconds.
- **Orientation:** ask for landscape (`screen.orientation.lock` after going full screen). If the
  phone is held upright in single player, show a "Turn your phone" overlay (ShareDoom's
  `orientation.js`).
- **Full screen:** a button in the pause menu and the main menu. iPhone Safari has no Fullscreen
  API: use "Add to Home Screen" (needs the PWA manifest and a service worker, as in ShareDoom).
- **Page behaviour:** `touch-action: none` on the game, no double-tap zoom, no long-press callout
  or text selection, `overscroll-behavior: none`, no pull-to-refresh.
- **Audio:** resume the OpenAL `AudioContext` on the first touch (iOS needs a user gesture).
- **No pointer lock** on touch: the "Ready / click to play" step is skipped when the player is
  touch-only.
- **Lost WebGL context** (phones drop it in the background): show "Tap to reload" instead of a
  frozen frame.
- **Networking:** mobile networks are lossy. The relay's WebSocket is TCP, so a loss stalls the
  stream; WebRTC data channels would avoid that, and are a later option on the relay.

## 5. Milestones

| | Work | Test (headless, Playwright with `hasTouch`, CDP touch events; pointer lock stubbed) |
|---|---|---|
| T1 | Modern scheme: move stick, swipe look, Fire, Aim, Jump, Crouch, Menu; `web_touch_look`; input mixer | move, turn, fire with three fingers at once; Fire under a held move finger |
| T2 | Tool bar, palette, eyedropper, Reload, Map, Scores; `web_select_tool`, `web_set_color`, `web_status` | each tool by tap; colour by palette tap matches `block.packed` |
| T3 | Chat box, team/gun screens by tap, block line drag | a chat line reaches the test server's log; spawn by taps only |
| T4 | Touch settings tab, Auto/On/Off detection, Dual stick, fire stick, layout editor | layout survives a reload; mouse hides, touch shows |
| T5 | Splitscreen touch seats, Facing | two touch seats in one page move two players independently |
| T6 | Phone polish: orientation, full screen, audio unlock, context loss, PWA | phone-sized viewport with DPR 3: frame time, no zoom on double-tap |

T1 to T3 make the game playable by touch. T4 to T6 bring it to ShareDoom's level.
