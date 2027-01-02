/*
	Bridge between the game and the page it runs in (browser build only).
*/

#ifndef WEB_API_H
#define WEB_API_H

#ifdef __EMSCRIPTEN__

// tells the page something happened: "connecting", "connected", "disconnected",
// "menu", "maploaded", "spawned"; detail is a short string or ""
void web_event(const char* type, const char* detail);

// nonzero while the page's pause menu is open: game input is ignored
extern int web_paused;
extern int web_frame_n;   // draw every Nth display frame (web_frame_interval)
extern int web_map_ready;

// window_time() when the game's chat line opened, or -1
extern float web_chat_opened;

// called once per frame from the main loop
void web_frame(float dt);

// weapons the server does not allow (bit 1 << WEAPON_*): the gun select screen leaves them out.
// Set by the page (web_set_weapons) and learned from the server's chat messages.
extern int web_weapons_off;
extern int web_weapon_asked;   // the weapon last asked for, or -1
int web_weapon_shown(int weapon);
void web_weapon_disabled(int weapon);
void web_weapon_chat(const char* message);
// chat formatting, the player's settings (bits: 1 >greentext, 2 <pinktext, 4 ==redtext==): a player's
// line gets colour codes (\x02 green, \x03 pink to the end; \x04 red to \x05), which
// web_chat_render draws
extern int web_chat_fmt;
void web_chat_format(char* out, size_t cap, const char* text, size_t len);
#define WEB_WEAPON_SHOWN(w) web_weapon_shown(w)
// how many guns there are to choose from (0: none allowed, the server hands out what it has)
int web_guns_to_pick(void);
#define WEB_GUNS_TO_PICK() web_guns_to_pick()

/* ---- LAN games hosted in the browser (hostserver/web/extras.c) ----
   The host sends settings as chat lines starting with \x01, which are not shown. */
enum { WEB_MODE_CTF = 0, WEB_MODE_BABEL, WEB_MODE_TDM, WEB_MODE_DM, WEB_MODE_CREATIVE, WEB_MODE_ZOMBIE };
extern int web_mode;
extern int web_color_override;   // set while drawing a player with their own colour, else -1
struct Player;
// a "\x01..." chat line: handled, never shown
void web_ext_message(const char* message, int len);
// a new connection: everything those lines set back to a plain 0.75 game's defaults
void web_reset_host_state(void);
// may the local player use this tool (TOOL_*)?
int web_tool_allowed(int tool);
#define WEB_TOOL_OK(t) web_tool_allowed(t)
// colour for drawing player id (free-for-all), -1 for team colours
int web_player_color(int id);
// Creative flight: nonzero while player id flies (the local player: double-tap jump)
int web_flying(int id);
void web_fly_move(struct Player* p, float fsynctics, int id);
void web_jump_pressed(void);
void web_rules_frame(void);
extern int web_screensaver;
extern float web_chat_top;      // with touch controls: the top of the screen their button row takes (0..1), else 0
extern int web_chat_flip;        // chat and kill feed: newest at the bottom (the player's setting)
extern float web_text_min_px;   // smallest readable text, in canvas pixels (the page's)
#define web_screensaver_on() web_screensaver   // watching bots (screensaver mode): spectate, camera follows them
// (0.52 rules: three hits a block, docs/AOS-052.md)
#define WEB_SPADE_DAMAGE(d) (web_mode == WEB_MODE_CREATIVE ? 100 : web_v052_rule(V052_BLOCKS) ? 34 : (d))
// (our host: 10 a second, so its picture of each player (intel touches, hits, what the others
// see) is never a second behind; a vanilla server keeps the usual one a second)
#define WEB_POS_INTERVAL (web_flying(local_player_id) ? 0.05F : web_ext_host ? 0.1F : 1.0F)
// 3 and 4 team games: how many teams, each one's colour (0xRRGGBB, -1: none) and name (NULL: none)
extern int web_team_count;
extern int web_fraglimit;
extern int web_team_score[4];
int web_team_rgb(int team);
const char* web_team_name(int team);
int web_multi_ctf(void);
int web_no_objectives(void);
int web_intel_shown(int team);   // (Babel: one neutral flag)
#define WEB_BABEL (web_mode == WEB_MODE_BABEL)
extern int web_ext_host;   // the server is our in-browser host (it sent "M"): it confirms hits ("H")
#define WEB_SERVER_HITS web_ext_host
void web_minimap_objectives(float mx, float my, float scalef);
int web_intel_held_by(int id);
void web_draw_objectives(void);
// the map's weather (host "\x01E snow lava"): snowfall around the camera; a glowing lava sea
extern int web_env_lava;
// the host's "fire while sprinting" rule ("\x01G 1"); other servers: vanilla, guns do not fire on the run
extern int web_sprint_fire;
// the host's "block physics" rule ("\x01G": bit 1 set = off); other servers: on
extern int web_block_physics;
// the host's 0.52 rules ("\x01G": bit 4 set): a game of Ace of Spades Beta 0.52's rules; which of
// them apply is the line's second number, the V052_* bits (an older host sends none: the first set,
// V052_LEGACY). Other servers: 0.75. docs/AOS-052.md
enum {
	V052_DAMAGE = 1,       // the rifle: head 100, torso 40, arms and legs 25
	V052_RIFLE_ONLY = 2,   // no SMG or shotgun (the host's weapon rules say so too)
	V052_NO_SPRINT = 4,
	V052_FALL = 8,         // fall damage from 0.48, 256 v^3 - 27
	V052_BLOCKS = 16,      // three hits a block
	V052_PICKAXE = 32,     // the pickaxe tool (TOOL_PICKAXE, our host only), and the spade digs as 0.52's
	V052_SPREAD = 64,      // none aiming, 0.01 even from the hip
	V052_AMMO = 128,       // rifle 10 + 40, two grenades
	V052_MELEE = 256,      // the spade and the pickaxe hurt players as 0.75's spade does (0.52: never)
};
#define V052_LEGACY (V052_DAMAGE | V052_RIFLE_ONLY | V052_NO_SPRINT | V052_FALL | V052_BLOCKS | V052_SPREAD | V052_AMMO)
int web_v052(void);
int web_v052_rule(int bit);   // a 0.52 game with this V052_* rule
// Beta 0.52's look and sound (Settings > General): its HUD digits, map marks and sounds. The
// player's choice: 0 = 0.75, 1 = 0.52, 2 = as the game (0.52 in 0.52 games)
int web_look052(void);
int web_ledge(void);
extern float web_fps_cap;
int web_one_team(void);
int web_sprint_climb(void);
#define WEB_SND(s) (web_look052() ? &s##_052 : &s)   // a sound, or Beta 0.52's own in its look
// the chat sound (Settings > General, on by default): Beta 0.52's chat.wav as a chat line arrives
void web_chat_sound(void);
// the screensaver's smoothed eye of the player it follows (cameracontroller.c, web_api.c)
void web_screensaver_eye(int k, float* e);
void web_snow_render(void);
// the screensaver's camera: grenades and shots it may follow
void web_director_grenade(float created, float x, float y, float z, float vx, float vy, float vz, int gone);
void web_director_shot(int k, float x, float y, float z, float dx, float dy, float dz, float range);
/* Zombie Infection (the host's "\x01Z phase survivors zombies lms seconds winner"): team 1 are the
   zombies. phase 0: waiting for the first zombies, 1: the round, 2: over (winner 0 or 1); end: the
   window_time() the phase ends; lms: the last survivor (-1: none). */
struct web_zombie_state {
	int phase, survivors, zombies, lms, winner;
	float end;
};
extern struct web_zombie_state web_zstate;
int web_zombie(int id);           // player id is a zombie
float web_boost(int id);          // the Last Man Standing bonus: 1.5 for that player, else 1
int web_lms_shown(int id);        // player id is the last man and shows on everyone's map
float web_voice_pitch(int id);    // zombies' pain and death sounds play lower
int web_notice_color(void);       // the host's colour for the next notice ("\x01K"), -1: the usual
// (web_zombie.c) a player model for zombie id: skin pale green, blood here and there; the arms
// model is two arms held out (the zombie's only weapon, the spade's reskin)
struct kv6_t;
struct kv6_t* web_zombie_model(struct kv6_t* base, int id);
void web_zombie_rebuild(void);

#else

#define WEB_WEAPON_SHOWN(w) 1
#define WEB_GUNS_TO_PICK() 3
#define WEB_TOOL_OK(t) ((t) != 4)   // (4: the pickaxe, a browser-host extension)
#define WEB_SPADE_DAMAGE(d) (d)
#define WEB_POS_INTERVAL 1.0F
#define WEB_BABEL 0
#define WEB_SERVER_HITS 0
#define web_intel_shown(t) 1
#define web_team_count 2
#define web_screensaver_on() 0
#define web_player_color(id) (-1)
#define web_team_rgb(t) (-1)
#define web_team_name(t) ((const char*)0)
#define web_multi_ctf() 0
#define web_no_objectives() 0
#define web_minimap_objectives(x, y, s)
#define web_intel_held_by(id) (-1)
#define web_draw_objectives()
#define web_env_lava 0
#define web_sprint_fire 0
#define web_block_physics 1
#define web_v052() 0
#define web_v052_rule(b) 0
#define web_look052() 0
#define WEB_SND(s) (&s)
#define web_chat_sound()
#define web_snow_render()
#define web_zombie(id) 0
#define web_boost(id) 1.0F
#define web_lms_shown(id) 0
#define web_voice_pitch(id) 1.0F

#endif

#endif
