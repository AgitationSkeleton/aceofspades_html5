/*
	Bridge between the game and the page it runs in (browser build only).

	The page (web/client.js) owns settings, the pause menu and gamepads.
	It talks to the game through the exported web_* functions below and
	hears back through Module.onGameEvent(type, detail).
*/

#ifdef __EMSCRIPTEN__

#include <math.h>
#include <string.h>
#include <strings.h>
#include <stdio.h>
#include <emscripten.h>
#include <GLFW/glfw3.h>

#include "common.h"
#include "main.h"
#include "window.h"
#include "hud.h"
#include "config.h"
#include "camera.h"
#include "cameracontroller.h"
#include "player.h"
#include "network.h"
#include "sound.h"
#include "map.h"
#include "model.h"
#include "matrix.h"
#include "web_api.h"
#include "tesselator.h"
#include "particle.h"

int web_paused = 0;
int web_map_ready = 0;   /* a level is loaded (set by network.c) */
float web_chat_opened = -1.0F;
int web_weapons_off = 0;
int web_weapon_asked = -1;

EM_JS(void, web_event_js, (const char* type, const char* detail), {
	if (Module.onGameEvent) {
		try {
			Module.onGameEvent(UTF8ToString(type), detail ? UTF8ToString(detail) : "");
		} catch (e) {
			console.error(e);
		}
	}
});

void web_event(const char* type, const char* detail) {
	web_event_js(type, detail);
}

/* ---- weapons the server bans ---- */

// (all three banned: show them all, the server hands out none anyway)
int web_weapon_shown(int weapon) {
	return (web_weapons_off & 7) == 7 || !(web_weapons_off & (1 << weapon));
}

int web_guns_to_pick(void) {
	if((web_weapons_off & 7) == 7)
		return 0;
	return web_weapon_shown(WEAPON_RIFLE) + web_weapon_shown(WEAPON_SMG) + web_weapon_shown(WEAPON_SHOTGUN);
}

// the team and gun this player last played with in this game (-1: none yet). After a round (a new
// map, and the team and gun screens again) they are picked again at once; the player can still
// change either in the game. A new connection forgets them (web_reset_host_state).
static int web_last_team = -1, web_last_gun = -1;

EMSCRIPTEN_KEEPALIVE void web_set_weapons(int mask) {
	web_weapons_off = mask & 7;
}

void web_weapon_disabled(int weapon) {
	if(weapon < 0 || weapon > 2 || (web_weapons_off & (1 << weapon)))
		return;
	web_weapons_off |= 1 << weapon;
	char d[4];
	sprintf(d, "%i", web_weapons_off);
	web_event("weapons", d);
}

static int web_has_word(const char* text, const char* word) {
	size_t n = strlen(word);
	for(const char* t = text; *t; t++)
		if(!strncasecmp(t, word, n))
			return 1;
	return 0;
}

// Server messages: weaponcontrol's "Your selected weapon is disabled." after a pick, or a line
// such as "SMG is disallowed" (the motd)
void web_weapon_chat(const char* message) {
	if(web_has_word(message, "selected weapon is disabled")) {
		web_weapon_disabled(web_weapon_asked);
		return;
	}
	if(!(web_has_word(message, "disallowed") || web_has_word(message, "disabled") || web_has_word(message, "banned")
		 || web_has_word(message, "not allowed")))
		return;
	if(web_has_word(message, "smg") || web_has_word(message, "submachine"))
		web_weapon_disabled(WEAPON_SMG);
	if(web_has_word(message, "shotgun"))
		web_weapon_disabled(WEAPON_SHOTGUN);
	if(web_has_word(message, "rifle"))
		web_weapon_disabled(WEAPON_RIFLE);
}

/* ---- settings ---- */

// The page rewrote /config.ini: read it again.
EMSCRIPTEN_KEEPALIVE void web_apply_config(void) {
	int voxlap = settings.voxlap_models;
	config_reload();
	// (the model meshes are made for one style: switching mid-game drew them as the other, a mess of
	// stretched colours; they are made again)
	if(voxlap != settings.voxlap_models)
		kv6_rebuild_complete();
	sound_volume(settings.volume / 10.0F);
}

// draw every Nth display frame (1 = full rate, 2 = half: for slow or battery-powered devices)
// A tab in the background gets no frames, and the network ran in the frame loop: a player who
// tabbed out stopped answering and the server dropped them. The page calls this from a worker's
// timer while hidden (play.js), so the connection keeps going with no drawing.
int network_update();
extern int network_connected;
EMSCRIPTEN_KEEPALIVE void web_net_service(void) {
	if(network_connected)
		network_update();
}

// The smallest readable text in canvas pixels, from the page (play.js): chat is never drawn smaller.
float web_text_min_px = 0;
// the player's chat order (Settings): 0 newest on top, 1 newest at the bottom (hud.c)
int web_chat_flip = 0;
EMSCRIPTEN_KEEPALIVE void web_set_chat_flip(int on) { web_chat_flip = on != 0; }

int web_chat_fmt = 7;
EMSCRIPTEN_KEEPALIVE void web_set_chat_format(int mask) { web_chat_fmt = mask & 7; }
// a player's chat text (len bytes, not always 0-terminated) into out with the colour codes: a line
// that starts with > is green and one with < pink (the marks stay, as on the imageboards), and the
// text between two == marks is red (the marks go). Codes the player typed are dropped.
void web_chat_format(char* out, size_t cap, const char* text, size_t len) {
	char t[256];
	size_t n = 0;
	for(size_t k = 0; k < len && text[k] && n < sizeof t - 1; k++)
		if((unsigned char)text[k] < 2 || (unsigned char)text[k] > 5)
			t[n++] = text[k];
	t[n] = 0;
	size_t o = 0;
	if(cap == 0)
		return;
	if((web_chat_fmt & 1) && t[0] == '>' && o < cap - 1)
		out[o++] = '\x02';
	else if((web_chat_fmt & 2) && t[0] == '<' && o < cap - 1)
		out[o++] = '\x03';
	for(size_t k = 0; k < n && o < cap - 1; k++) {
		if((web_chat_fmt & 4) && t[k] == '=' && t[k + 1] == '=') {
			char* end = strstr(t + k + 2, "==");
			if(end && end > t + k + 2) {
				size_t m = (size_t)(end - (t + k + 2));
				if(o + m + 2 < cap) {
					out[o++] = '\x04';
					memcpy(out + o, t + k + 2, m);
					o += m;
					out[o++] = '\x05';
					k = (size_t)(end - t) + 1;
					continue;
				}
			}
		}
		out[o++] = t[k];
	}
	out[o] = 0;
}
float web_chat_top = 0;
EMSCRIPTEN_KEEPALIVE void web_text_min(float px, float top) {
	web_text_min_px = px > 0 && px < 200 ? px : 0;
	web_chat_top = top > 0 && top < 0.5F ? top : 0;
}

int web_frame_n = 1;   // (window_swapping keeps it)
// a set frame rate (Settings > Frame rate: 60, 40, 30), 0: the screen's; main.c skips frames to keep to it
float web_fps_cap = 0;
EMSCRIPTEN_KEEPALIVE void web_frame_cap(int fps) {
	web_fps_cap = fps >= 10 && fps <= 240 ? (float)fps : 0;
}
EMSCRIPTEN_KEEPALIVE void web_frame_interval(int n) {
	web_frame_n = n < 1 ? 1 : (n > 4 ? 4 : n);
	emscripten_set_main_loop_timing(EM_TIMING_RAF, web_frame_n);
}

// the page resized the game's area (in device pixels)
EMSCRIPTEN_KEEPALIVE void web_resize(int width, int height) {
	if(width > 0 && height > 0)
		glfwSetWindowSize(hud_window->impl, width, height);
}

/* ---- pause ---- */

static void press(int key, int action) {
	keys(hud_window, key, 0, action, 0);
	if(hud_active->input_keyboard)
		hud_active->input_keyboard(key, action, 0, 0);
}

// lets go of everything held, so a player who opens the menu stops moving and firing
static void release_all(void) {
	for(int k = 0; k < 64; k++) {
		struct config_key_pair* c = config_key(k);
		if(window_pressed_keys[k] && !(c && c->toggle))
			window_pressed_keys[k] = 0;
	}
	if(button_map[0])
		mouse_click(hud_window, WINDOW_MOUSE_LMB, WINDOW_RELEASE, 0);
	if(button_map[1] && settings.hold_down_sights)
		mouse_click(hud_window, WINDOW_MOUSE_RMB, WINDOW_RELEASE, 0);
	button_map[0] = button_map[1] = button_map[2] = 0;
}

EMSCRIPTEN_KEEPALIVE void web_set_paused(int paused) {
	paused = !!paused;
	if(paused == web_paused)
		return;
	web_paused = paused;
	release_all();
	if(paused && chat_input_mode != CHAT_NO_INPUT) {
		window_textinput(0);
		chat_input_mode = CHAT_NO_INPUT;
	}
}

EMSCRIPTEN_KEEPALIVE void web_disconnect(void) {
	network_disconnect();
}

// opens the team or weapon screen, as the , and . keys do
EMSCRIPTEN_KEEPALIVE void web_open_screen(int which) {
	if(hud_active != &hud_ingame || (which == 1 && web_mode == WEB_MODE_ZOMBIE))   // (the infection picks teams)
		return;
	press(which == 1 ? WINDOW_KEY_CHANGETEAM : WINDOW_KEY_CHANGEWEAPON, WINDOW_PRESS);
	press(which == 1 ? WINDOW_KEY_CHANGETEAM : WINDOW_KEY_CHANGEWEAPON, WINDOW_RELEASE);
}

// bit 0 connected, 1 logged in (in game), 2 map loading, 3 alive, 4 spectator,
// 5 team/weapon screen open, 6 holding block, 7 chat input open
EMSCRIPTEN_KEEPALIVE int web_state(void) {
	int s = 0;
	if(network_connected)
		s |= 1;
	if(network_logged_in)
		s |= 2;
	if(network_map_transfer)
		s |= 4;
	if(network_logged_in && players[local_player_id].alive)
		s |= 8;
	if(network_logged_in && players[local_player_id].team == TEAM_SPECTATOR)
		s |= 16;
	if(screen_current != SCREEN_NONE)
		s |= 32;
	if(players[local_player_id].held_item == TOOL_BLOCK)
		s |= 64;
	if(chat_input_mode != CHAT_NO_INPUT)
		s |= 128;
	if(web_map_ready && network_connected)
		s |= 256;
	if(web_guns_to_pick() <= 1)
		s |= 512;   // (one gun allowed, or none: no gun to choose)
	if(web_v052_rule(V052_NO_SPRINT))
		s |= 1024;   // (0.52 with no sprint: the touch RUN button goes)
	return s;
}

/* The level as it stands now (blocks built and dug included), as a .vxl file at
   /tmp/level.vxl for the page to read. 0 when there is no level yet. */
EMSCRIPTEN_KEEPALIVE int web_save_level(void) {
	if(!web_map_ready || !network_connected)
		return 0;
	map_save_file("/tmp/level.vxl");
	return 1;
}

/* ---- gamepad ---- */

/*
	The page reads the pad, applies the player's bindings, dead zone, curve and
	inversion, and sends the result here every frame as an action bitmask plus
	move and look axes in -1..1. Pad buttons act like the keys and mouse
	buttons they stand for, so everything else in the game stays unchanged.
*/
enum {
	PAD_FIRE = 1 << 0,
	PAD_AIM = 1 << 1,
	PAD_JUMP = 1 << 2,
	PAD_CROUCH = 1 << 3,
	PAD_SPRINT = 1 << 4,
	PAD_SNEAK = 1 << 5,
	PAD_RELOAD = 1 << 6,
	PAD_NEXT_TOOL = 1 << 7,
	PAD_PREV_TOOL = 1 << 8,
	PAD_PICK_COLOR = 1 << 9,
	PAD_LAST_TOOL = 1 << 10,
	PAD_SCORE = 1 << 11,
	PAD_MAP = 1 << 12,
	PAD_CHANGE_TEAM = 1 << 13,
	PAD_CHANGE_WEAPON = 1 << 14,
	PAD_DPAD_UP = 1 << 15,
	PAD_DPAD_DOWN = 1 << 16,
	PAD_DPAD_LEFT = 1 << 17,
	PAD_DPAD_RIGHT = 1 << 18,
};

static unsigned int pad_last = 0;
static int pad_dir_last[4] = {0, 0, 0, 0};
static int pad_dpad_key[4] = {0, 0, 0, 0}; // key a held d-pad direction pressed, to release the same one
static float pad_look_x = 0.0F, pad_look_y = 0.0F;

static int pad_dpad_meaning(int dir) {
	// dir: 0 up, 1 down, 2 left, 3 right
	if(screen_current != SCREEN_NONE) {
		static const int select[4] = {WINDOW_KEY_SELECT2, WINDOW_KEY_ESCAPE, WINDOW_KEY_SELECT1, WINDOW_KEY_SELECT3};
		return select[dir];
	}
	if(camera_mode == CAMERAMODE_FPS && players[local_player_id].held_item == TOOL_BLOCK) {
		static const int color[4]
			= {WINDOW_KEY_CURSOR_UP, WINDOW_KEY_CURSOR_DOWN, WINDOW_KEY_CURSOR_LEFT, WINDOW_KEY_CURSOR_RIGHT};
		return color[dir];
	}
	static const int other[4] = {WINDOW_KEY_MAP, WINDOW_KEY_CHANGEWEAPON, WINDOW_KEY_CHANGETEAM, WINDOW_KEY_LASTTOOL};
	return other[dir];
}

EMSCRIPTEN_KEEPALIVE void web_pad(unsigned int actions, float move_x, float move_y, float look_x, float look_y) {
	if(web_paused || hud_active != &hud_ingame || chat_input_mode != CHAT_NO_INPUT) {
		pad_last = actions; // swallow, so nothing fires when the menu closes
		pad_look_x = pad_look_y = 0.0F;
		return;
	}

	unsigned int changed = actions ^ pad_last;

	// movement: only touch the keys when the stick crosses the threshold, so a
	// connected but idle pad does not fight the keyboard
	int dir[4] = {move_y < -0.35F, move_y > 0.35F, move_x < -0.35F, move_x > 0.35F};
	static const int dir_key[4] = {WINDOW_KEY_UP, WINDOW_KEY_DOWN, WINDOW_KEY_LEFT, WINDOW_KEY_RIGHT};
	for(int k = 0; k < 4; k++) {
		if(dir[k] != pad_dir_last[k])
			window_pressed_keys[dir_key[k]] = dir[k];
		pad_dir_last[k] = dir[k];
	}

	static const struct {
		unsigned int bit;
		int key;
	} key_actions[] = {
		{PAD_JUMP, WINDOW_KEY_SPACE},
		{PAD_CROUCH, WINDOW_KEY_CROUCH},
		{PAD_SPRINT, WINDOW_KEY_SPRINT},
		{PAD_SNEAK, WINDOW_KEY_SNEAK},
		{PAD_RELOAD, WINDOW_KEY_RELOAD},
		{PAD_PICK_COLOR, WINDOW_KEY_PICKCOLOR},
		{PAD_LAST_TOOL, WINDOW_KEY_LASTTOOL},
		{PAD_SCORE, WINDOW_KEY_TAB},
		{PAD_MAP, WINDOW_KEY_MAP},
		{PAD_CHANGE_TEAM, WINDOW_KEY_CHANGETEAM},
		{PAD_CHANGE_WEAPON, WINDOW_KEY_CHANGEWEAPON},
	};

	for(size_t k = 0; k < sizeof(key_actions) / sizeof(*key_actions); k++) {
		if(changed & key_actions[k].bit)
			press(key_actions[k].key, (actions & key_actions[k].bit) ? WINDOW_PRESS : WINDOW_RELEASE);
	}

	static const unsigned int dpad_bits[4] = {PAD_DPAD_UP, PAD_DPAD_DOWN, PAD_DPAD_LEFT, PAD_DPAD_RIGHT};
	for(int k = 0; k < 4; k++) {
		if(changed & dpad_bits[k]) {
			if(actions & dpad_bits[k]) {
				pad_dpad_key[k] = pad_dpad_meaning(k);
				press(pad_dpad_key[k], WINDOW_PRESS);
			} else if(pad_dpad_key[k]) {
				press(pad_dpad_key[k], WINDOW_RELEASE);
				pad_dpad_key[k] = 0;
			}
		}
	}

	if(changed & PAD_FIRE)
		mouse_click(hud_window, WINDOW_MOUSE_LMB, (actions & PAD_FIRE) ? WINDOW_PRESS : WINDOW_RELEASE, 0);
	if(changed & PAD_AIM)
		mouse_click(hud_window, WINDOW_MOUSE_RMB, (actions & PAD_AIM) ? WINDOW_PRESS : WINDOW_RELEASE, 0);
	if((changed & PAD_NEXT_TOOL) && (actions & PAD_NEXT_TOOL))
		mouse_scroll(hud_window, 0.0, -1.0);
	if((changed & PAD_PREV_TOOL) && (actions & PAD_PREV_TOOL))
		mouse_scroll(hud_window, 0.0, 1.0);

	pad_last = actions;
	pad_look_x = look_x;
	pad_look_y = look_y;
}

// look speed in radians per second at full stick, set by the page
static float pad_look_speed = 3.0F;
EMSCRIPTEN_KEEPALIVE void web_pad_speed(float radians_per_second) {
	pad_look_speed = radians_per_second;
}

void web_frame(float dt) {
	if(web_paused || hud_active != &hud_ingame || (pad_look_x == 0.0F && pad_look_y == 0.0F))
		return;
	if(dt > 0.1F)
		dt = 0.1F;

	float s = pad_look_speed * dt;
	if(camera_mode == CAMERAMODE_FPS && players[local_player_id].held_item == TOOL_GUN
	   && players[local_player_id].input.buttons.rmb)
		s *= 0.5F;

	camera_rot_x -= pad_look_x * s;
	camera_rot_y += pad_look_y * s;
	camera_overflow_adjust();
}

#endif

#ifdef __EMSCRIPTEN__
/* ---- touch (web/touch.js) ---- */

#include "texture.h"

static int web_can_act(void) {
	return !web_paused && hud_active == &hud_ingame && chat_input_mode == CHAT_NO_INPUT;
}

// swipe look: deltas in radians, applied as the mouse does (half speed while aiming the gun)
EMSCRIPTEN_KEEPALIVE void web_touch_look(float dyaw, float dpitch) {
	if(!web_can_act())
		return;
	float s = 1.0F;
	if(camera_mode == CAMERAMODE_FPS && players[local_player_id].held_item == TOOL_GUN
	   && players[local_player_id].input.buttons.rmb)
		s = 0.5F;
	camera_rot_x -= dyaw * s;
	camera_rot_y += dpitch * s;
	camera_overflow_adjust();
}

// the tool bar: 0 spade, 1 block, 2 gun, 3 grenade (as the 1-4 keys), 4 pickaxe (0.52 games)
EMSCRIPTEN_KEEPALIVE void web_select_tool(int tool) {
	static const int keys[5] = {WINDOW_KEY_TOOL1, WINDOW_KEY_TOOL2, WINDOW_KEY_TOOL3, WINDOW_KEY_TOOL4, WINDOW_KEY_TOOL5};
	if(!web_can_act() || tool < 0 || tool > 4)
		return;
	// (a tool, not a key: in a 0.52 game with the pickaxe the keys go 1 spade, 2 pickaxe, 3 block,
	// 4 gun, 5 grenade, hud.c)
	static const int beta_key[5] = {0, 2, 3, 4, 1};   // spade, block, gun, grenade, pickaxe
	int k = WEB_TOOL_OK(TOOL_PICKAXE) ? beta_key[tool] : tool;
	press(keys[k], WINDOW_PRESS);
	press(keys[k], WINDOW_RELEASE);
}

// the palette: cell x, y of the 8x8 block colours
EMSCRIPTEN_KEEPALIVE void web_set_color(int x, int y) {
	if(!web_can_act() || x < 0 || x > 7 || y < 0 || y > 7)
		return;
	players[local_player_id].block.packed = texture_block_color(x, y);
	network_updateColor();
}

// one-off actions: 1-3 pick on the team / gun screens, 4 closes that screen
EMSCRIPTEN_KEEPALIVE void web_action(int id) {
	static const int keys[5] = {0, WINDOW_KEY_SELECT1, WINDOW_KEY_SELECT2, WINDOW_KEY_SELECT3, WINDOW_KEY_ESCAPE};
	if(!web_can_act() || id < 1 || id > 4)
		return;
	press(keys[id], WINDOW_PRESS);
	press(keys[id], WINDOW_RELEASE);
}

// sends a chat line (no key emulation: "/commands" go as typed)
EMSCRIPTEN_KEEPALIVE void web_chat(const char* text, int team) {
	if(!network_logged_in || !text || !*text)
		return;
	struct PacketChatMessage msg;
	msg.player_id = local_player_id;
	msg.chat_type = team ? CHAT_TEAM : CHAT_ALL;
	// (control characters left out: a line starting with \x01 is our host's side channel, and on
	// any other server it would show as garbage to everyone)
	size_t n = 0;
	for(const char* t = text; *t && n < sizeof(msg.message) - 1; t++)
		if((unsigned char)*t >= 32)
			msg.message[n++] = *t;
	msg.message[n] = 0;
	if(!n)
		return;
	network_send(PACKET_CHATMESSAGE_ID, &msg, sizeof(msg) - sizeof(msg.message) + strlen(msg.message) + 1);
}

/*
	A snapshot for the touch layer, filled once a frame:
	0 held tool, 1 ammo, 2 reserve ammo, 3 blocks, 4 grenades, 5 block colour (0xBBGGRR),
	6 screen (0 none, else team/gun), 7 alive, 8 team, 9 camera mode, 10 chat open, 11 aiming,
	12 logged in, 13 big map open, 14 connected, 15 weapon, 16 x*100, 17 y*100, 18 z*100,
	19 yaw*1000, 20 pitch*1000, 21 map loading, 22 health, 23 flying (Creative), 24 LAN host mode,
	25 teams, 26 team scores, 27 the pickaxe allowed
*/
EMSCRIPTEN_KEEPALIVE void web_status(int* out) {
	struct Player* p = players + local_player_id;
	out[0] = p->held_item;
	out[1] = local_player_ammo;
	out[2] = local_player_ammo_reserved;
	out[3] = local_player_blocks;
	out[4] = local_player_grenades;
	out[5] = p->block.packed & 0xFFFFFF;
	out[6] = screen_current;
	out[7] = network_logged_in && p->alive;
	out[8] = p->team;
	out[9] = camera_mode;
	out[10] = chat_input_mode != CHAT_NO_INPUT;
	out[11] = p->input.buttons.rmb;
	out[12] = network_logged_in;
	out[13] = window_pressed_keys[WINDOW_KEY_MAP];
	out[14] = network_connected;
	out[15] = p->weapon;
	out[16] = (int)(p->pos.x * 100.0F);
	out[17] = (int)(p->pos.y * 100.0F);
	out[18] = (int)(p->pos.z * 100.0F);
	out[19] = (int)(camera_rot_x * 1000.0F);
	out[20] = (int)(camera_rot_y * 1000.0F);
	out[21] = network_map_transfer;
	out[22] = local_player_health;
	out[23] = web_flying(local_player_id);
	out[24] = web_mode;
	out[25] = web_team_count;
	out[26] = web_team_score[0] + web_team_score[1] + web_team_score[2] + web_team_score[3];
	out[27] = web_tool_allowed(TOOL_PICKAXE);   // (Beta 0.52's pickaxe: a 0.52 game with it)
}
#endif

// (tests) Zombie Infection: phase, survivors, zombies, last man, seconds left, winner, am I a zombie,
// the tool I hold, my id
EMSCRIPTEN_KEEPALIVE void web_zombie_status(int* out) {
	out[0] = web_zstate.phase;
	out[1] = web_zstate.survivors;
	out[2] = web_zstate.zombies;
	out[3] = web_zstate.lms;
	out[4] = (int)ceilf(fmaxf(0.0F, web_zstate.end - window_time()));
	out[5] = web_zstate.winner;
	out[6] = web_zombie(local_player_id);
	out[7] = players[local_player_id].held_item;
	out[8] = local_player_id;
	// the nearest other zombie alive, and how far (x100)
	out[9] = -1;
	out[10] = 0;
	float best = 1e9F;
	for(int k = 0; k < PLAYERS_MAX; k++) {
		if(k == local_player_id || !web_zombie(k) || !players[k].alive)
			continue;
		float d = sqrtf(distance3D(players[k].pos.x, players[k].pos.y, players[k].pos.z, camera_x, camera_y, camera_z));
		if(d < best)
			best = d, out[9] = k, out[10] = (int)(d * 100.0F);
	}
}

// (tests) the camera a few blocks from player id, in front of them looking back (-1: first person
// again), as the F4 debug view does
// (tests) web_test_track: keep looking at that player every frame (-1: stop); cameracontroller_fps
int web_track_id = -1, web_track_low = 0;
EMSCRIPTEN_KEEPALIVE void web_test_track(int id, int low) { web_track_id = id; web_track_low = low; }

// (tests) Turn the view to look at a player: low = 0 their head, 1 their chest. -> 1 if they exist
EMSCRIPTEN_KEEPALIVE int web_test_aim(int id, int low) {
	if(id < 0 || id >= PLAYERS_MAX || !players[id].connected)
		return 0;
	// (the model stands on physics.eye: its head is player_height above, as player_collision has it)
	struct Player* t = players + id;
	float dx = t->physics.eye.x - camera_x, dy = t->physics.eye.y + player_height(t) - (low ? 0.9F : 0.25F) - camera_y, dz = t->physics.eye.z - camera_z;
	float len = sqrtf(dx * dx + dy * dy + dz * dz);
	if(len < 0.01F)
		return 0;
	camera_rot_y = acosf(dy / len);
	camera_rot_x = atan2f(dx, dz);
	camera_overflow_adjust();
	return 1;
}

EMSCRIPTEN_KEEPALIVE void web_test_bodyview(int id, float turn) {
	if(id < 0 || id >= PLAYERS_MAX || !players[id].connected) {
		camera_mode = CAMERAMODE_FPS;
		return;
	}
	camera_mode = CAMERAMODE_BODYVIEW;
	cameracontroller_bodyview_mode = 0;
	cameracontroller_bodyview_player = id;
	camera_rot_x = atan2f(-players[id].orientation.x, -players[id].orientation.z) + turn;
	camera_rot_y = 0.56F * PI;
}

// (tests) the newest chat line with this text in it: its colour | 0x1000000, or 0
EMSCRIPTEN_KEEPALIVE int web_chat_find(const char* text) {
	for(int k = 1; k < 10; k++)
		if(text && *text && strstr(chat[0][k], text))
			return (int)(chat_color[0][k] & 0xFFFFFF) | 0x1000000;
	return 0;
}

// (tests) ask the server for a team change straight away, as the team screen would
EMSCRIPTEN_KEEPALIVE void web_request_team(int team) {
	if(!network_logged_in)
		return;
	struct PacketChangeTeam p;
	p.player_id = local_player_id;
	p.team = team;
	network_send(PACKET_CHANGETEAM_ID, &p, sizeof(p));
}

/* ---- LAN games hosted in the browser: modes, weapon rules, colours, Creative flight ----
   (the other end is hostserver/web/extras.c) */

// (player.c)
void player_coordsystem_adjust1(struct Player* p);
void player_coordsystem_adjust2(struct Player* p);
void player_boxclipmove(struct Player* p, float fsynctics);

int web_mode = WEB_MODE_CTF;
int web_ext_host = 0;   // (set by the host's "M": hits are then shown when the server counts them)
int web_screensaver = 0;
int web_color_override = -1;
static int tools_off = 0;                  // 1 spade, 2 blocks, 4 grenades
static int my_color = -1;                  // the player's own colour for free-for-all (0xRRGGBB)
static int pcolor[PLAYERS_MAX];            // others' colours, 0 = none (else 0x1000000 | rgb)
static unsigned char pflying[PLAYERS_MAX];
static int flying_local = 0;
static float last_jump = -1.0F, last_up = -1.0F;
static int fast_fly = 0, up_was = 0;
static int web_rules = 0;                  // the host's "\x01G" bits (extras.c rules)
static int v052_mask = V052_LEGACY;        // the "G" line's second number: which 0.52 rules (V052_*)
static int chat_sounds = 0;                // (tests) chat sounds played
struct web_zombie_state web_zstate = {0, 0, 0, -1, -1, 0.0F};
static unsigned int next_notice_rgb;       // "\x01K": the next notice's colour (0: none) and when
static float next_notice_at = -10.0F;

/* 3 and 4 team games (the host's "N" and "T" lines): teams 0 and 1 are the game's own, 2 and 3 are
   kept here. In 3 and 4 team Capture the flag the host runs the intel itself ("I", "B" lines). */
int web_team_count = 2;
int web_fraglimit = 0;   // (the host's "M mode fraglimit")
int web_team_score[4];
static int team_rgb[4] = {0, 0, 0xFF0000, 0xFFE600};
static char team_names[4][11] = {"", "", "Red", "Yellow"};
static struct {
	float x, y, z;      // on the ground (when not held)
	int held;           // the player carrying it, or -1
	float bx, by, bz;   // the team's base
	int known, base_known;
} web_intel[5];   // (4: 3 and 4 team Babel's neutral flag, no base)

int web_team_rgb(int team) {
	if(team == TEAM_1)
		return (gamestate.team_1.red << 16) | (gamestate.team_1.green << 8) | gamestate.team_1.blue;
	if(team == TEAM_2)
		return (gamestate.team_2.red << 16) | (gamestate.team_2.green << 8) | gamestate.team_2.blue;
	if(team >= 2 && team < web_team_count)
		return team_rgb[team];
	return -1;
}

const char* web_team_name(int team) {
	if(team == TEAM_1)
		return gamestate.team_1.name;
	if(team == TEAM_2)
		return gamestate.team_2.name;
	if(team >= 2 && team < web_team_count)
		return team_names[team];
	return NULL;
}

int web_multi_ctf(void) {
	return web_team_count > 2 && (web_mode == WEB_MODE_CTF || web_mode == WEB_MODE_BABEL);
}
// Creative with one team: everybody together, no team to pick (as in free-for-all)
EMSCRIPTEN_KEEPALIVE int web_one_team(void) {
	return web_mode == WEB_MODE_CREATIVE && web_team_count == 1;
}

// the team whose intel player id carries (3 and 4 team Capture the flag), or -1
int web_intel_held_by(int id) {
	if(!web_multi_ctf())
		return -1;
	for(int t = 0; t < web_team_count; t++)
		if(web_intel[t].known && web_intel[t].held == id)
			return t;
	if(web_intel[4].known && web_intel[4].held == id)
		return 4;
	return -1;
}

// no intel or tents to show: Team deathmatch, free-for-all, Creative (theirs wait in a corner),
// and 3 and 4 team Capture the flag (drawn by web_draw_objectives)
// Babel (one-flag CTF, as piqueserver's): one neutral flag. The team that takes it has its own copy
// moved out of play (the map's corner): never drawn; nor a carried one; the two copies on the
// tower top are one flag. team: 1 or 2. Elsewhere every intel shows.
int web_intel_shown(int team) {
	if(web_mode != WEB_MODE_BABEL)
		return 1;
	if(gamestate.gamemode.ctf.team_1_intel || gamestate.gamemode.ctf.team_2_intel)
		return 0;
	int hid1 = gamestate.gamemode.ctf.team_1_intel_location.dropped.x < 2.0F && gamestate.gamemode.ctf.team_1_intel_location.dropped.y < 2.0F;
	int hid2 = gamestate.gamemode.ctf.team_2_intel_location.dropped.x < 2.0F && gamestate.gamemode.ctf.team_2_intel_location.dropped.y < 2.0F;
	return team == 2 ? !hid2 : (!hid1 && hid2);
}

int web_no_objectives(void) {
	return web_mode == WEB_MODE_TDM || web_mode == WEB_MODE_DM || web_mode == WEB_MODE_CREATIVE || web_mode == WEB_MODE_ZOMBIE
		|| web_multi_ctf();
}

// ---- Zombie Infection (the host's "Z" and "K" lines; extras.c) ----
int web_zombie(int id) {
	return web_mode == WEB_MODE_ZOMBIE && id >= 0 && id < PLAYERS_MAX && players[id].connected && players[id].team == TEAM_2;
}

float web_boost(int id) {
	return web_mode == WEB_MODE_ZOMBIE && (web_rules & 4) && web_zstate.phase == 1 && id == web_zstate.lms
			&& players[id].team == TEAM_1 ? 1.5F : 1.0F;
}

int web_lms_shown(int id) {
	return web_mode == WEB_MODE_ZOMBIE && (web_rules & 8) && web_zstate.phase == 1 && id == web_zstate.lms
		&& id >= 0 && id < PLAYERS_MAX && players[id].connected && players[id].alive;
}

// Ace of Spades Beta 0.52 rules (the host's "G" bit 4; docs/AOS-052.md)
EMSCRIPTEN_KEEPALIVE int web_v052(void) {
	return (web_rules & 16) != 0;
}
// (tests and the touch layer) the 0.52 rules in force: the V052_* bits, 0 in a 0.75 game
EMSCRIPTEN_KEEPALIVE int web_v052_rules(void) {
	return web_v052() ? v052_mask : 0;
}
int web_v052_rule(int bit) {
	return web_v052() && (v052_mask & bit) != 0;
}
// the player's look and sound setting (config.ini look_052): 1 = 0.52, 2 = as the game
int web_ledge(void) { return (web_rules & 64) != 0; }   // (the host's crouch-on-ledges rule)
int web_sprint_climb(void) { return (web_rules & 128) != 0; }   // (the host's climb-while-sprinting rule)

EMSCRIPTEN_KEEPALIVE int web_look052(void) {
	return settings.look_052 == 1 || (settings.look_052 == 2 && web_v052());
}
// Beta 0.52's chat.wav (client.exe 0x427be8: as a chat line arrives), if the player wants it
void web_chat_sound(void) {
	if(!settings.chat_sound)
		return;
	sound_create(SOUND_LOCAL, &sound_chat_052, 0.0F, 0.0F, 0.0F);
	chat_sounds++;
}
// (tests) a block of the game's own map, x, y (up), z: op 0 solid or not; 1 put a grey block there;
// 2 break it as a hit does (what it held up falls, map_update_physics); 3 the ground's height there
EMSCRIPTEN_KEEPALIVE int web_test_block(int x, int y, int z, int op) {
	if(x < 0 || z < 0 || x >= map_size_x || z >= map_size_z || y < 0 || y >= map_size_y)
		return -1;
	switch(op) {
		case 0: return !map_isair(x, y, z);
		case 1: map_set(x, y, z, 0x808080); return 1;
		case 2: map_set(x, y, z, 0xFFFFFFFF); map_update_physics(x, y, z); return 1;
		case 3: return map_height_at(x, z);
	}
	return -1;
}
EMSCRIPTEN_KEEPALIVE int web_test_chat_sounds(void) {
	return chat_sounds;
}

float web_voice_pitch(int id) {
	return web_zombie(id) ? 0.72F : 1.0F;
}

// the colour the host asked for the notice that follows ("K", a moment before), in the chat's own
// format; -1: the usual colour
int web_notice_color(void) {
	if(!next_notice_rgb || window_time() - next_notice_at > 2.0F)
		return -1;
	unsigned int c = next_notice_rgb;
	next_notice_rgb = 0;
	return rgb((c >> 16) & 255, (c >> 8) & 255, c & 255);
}

// the big map's marks for 3 and 4 team Capture the flag: each base, and each intel on the ground
void web_minimap_objectives(float mx, float my, float scalef) {
	if(!web_multi_ctf())
		return;
	for(int t = 0; t < 5; t++) {
		if(t >= web_team_count && t != 4)
			continue;
		int c = t == 4 ? 0x808080 : web_team_rgb(t);
		if(web_intel[t].base_known) {
			glColor3ub(((c >> 16) & 255) * 0.94F, ((c >> 8) & 255) * 0.94F, (c & 255) * 0.94F);
			texture_draw_empty_rotated(mx + web_intel[t].bx * scalef, my - web_intel[t].by * scalef, 12 * scalef, 12 * scalef, 0.0F);
			glColor3f(1.0F, 1.0F, 1.0F);
			texture_draw_rotated(&texture_medical, mx + web_intel[t].bx * scalef, my - web_intel[t].by * scalef, 12 * scalef, 12 * scalef, 0.0F);
		}
		if(web_intel[t].known && web_intel[t].held < 0) {
			glColor3ub((c >> 16) & 255, (c >> 8) & 255, c & 255);
			texture_draw_rotated(&texture_intel, mx + web_intel[t].x * scalef, my - web_intel[t].y * scalef, 12 * scalef, 12 * scalef, 0.0F);
		}
	}
	glColor3f(1.0F, 1.0F, 1.0F);
}

// the intel lying about and the bases of every team (3 and 4 team Capture the flag)
void web_draw_objectives(void) {
	if(!web_multi_ctf())
		return;
	for(int t = 0; t < 5; t++) {
		if(t >= web_team_count && t != 4)
			continue;
		float bx = web_intel[t].bx, by = 63.0F - web_intel[t].bz + 1.0F, bz = web_intel[t].by;
		if(web_intel[t].base_known && map_object_visible(bx, by, bz)) {
			matrix_push(matrix_model);
			matrix_translate(matrix_model, bx, by, bz);
			kv6_calclight(bx, by, bz);
			matrix_upload();
			kv6_render(&model_tent, t);
			matrix_pop(matrix_model);
		}
		if(web_intel[t].known && web_intel[t].held < 0) {
			float x = web_intel[t].x, y = 63.0F - web_intel[t].z + 1.0F, z = web_intel[t].y;
			matrix_push(matrix_model);
			matrix_translate(matrix_model, x, y, z);
			kv6_calclight(x, y, z);
			matrix_upload();
			if(t == 4)   // (the neutral flag: grey)
				web_color_override = 0x808080;
			kv6_render(&model_intel, t == 4 ? TEAM_1 : t);
			web_color_override = -1;
			matrix_pop(matrix_model);
		}
	}
}

// a "\x01..." line to our own host only: on any other server (vanilla piqueserver, SpadesX...) it
// would be chat everyone sees, so nothing goes until this server has said it is ours ("M")
static void ext_send(const char* text) {
	if(!network_connected || !web_ext_host)
		return;
	struct PacketChatMessage msg;
	msg.player_id = local_player_id;
	msg.chat_type = CHAT_ALL;
	strncpy(msg.message, text, sizeof(msg.message) - 1);
	msg.message[sizeof(msg.message) - 1] = 0;
	network_send(PACKET_CHATMESSAGE_ID, &msg, sizeof(msg) - sizeof(msg.message) + strlen(msg.message) + 1);
}

static void send_my_color(void) {
	if((web_mode == WEB_MODE_DM || web_one_team()) && my_color >= 0) {
		char t[16];
		snprintf(t, sizeof t, "\x01" "C %06x", my_color & 0xFFFFFF);
		ext_send(t);
	}
}

// the page: the player's chosen colour (settings), sent when the host plays free-for-all
EMSCRIPTEN_KEEPALIVE void web_set_my_color(int rgb) {
	my_color = rgb < 0 ? -1 : (rgb & 0xFFFFFF);
	send_my_color();
}

EMSCRIPTEN_KEEPALIVE int web_get_mode(void) {
	return web_mode;
}

// ---- weather: "\x01E snow lava" from the host (a random map's theme) ----
static int web_env_snow;
int web_env_lava;
int web_sprint_fire;
int web_block_physics = 1;
EMSCRIPTEN_KEEPALIVE int web_sprint_fire_on(void) { return web_sprint_fire; }
EMSCRIPTEN_KEEPALIVE int web_block_physics_on(void) { return web_block_physics; }
/* A new connection starts as a plain 0.75 game: everything our host's "\x01" lines set goes back to
   its default, so a server that never sends them (vanilla piqueserver) gets vanilla behaviour. Called
   by network_connect. (The page's per-server weapon bans, web_weapons_off, are not the host's: kept.) */
void web_reset_host_state(void) {
	web_ext_host = 0;
	web_last_team = web_last_gun = -1;
	web_mode = WEB_MODE_CTF;
	web_fraglimit = 0;
	web_rules = 0;
	v052_mask = V052_LEGACY;
	web_sprint_fire = 0;
	web_block_physics = 1;
	web_env_snow = web_env_lava = 0;
	web_zstate = (struct web_zombie_state) {0, 0, 0, -1, -1, 0.0F};
	next_notice_rgb = 0;
	tools_off = 0;
	web_team_count = 2;
	team_rgb[2] = 0xFF0000;
	team_rgb[3] = 0xFFE600;
	strcpy(team_names[2], "Red");
	strcpy(team_names[3], "Yellow");
	memset(web_team_score, 0, sizeof web_team_score);
	memset(web_intel, 0, sizeof web_intel);
	memset(pcolor, 0, sizeof pcolor);
	memset(pflying, 0, sizeof pflying);
	flying_local = 0;
	fast_fly = 0;
}
// (tests) what our host's lines have set: bit 0 the server is our host (it sent "M"), 1-8 the "G" rule
// bits, 9-11 tools off, 12 block physics, 13 flying, 14 any player colour (free-for-all)
EMSCRIPTEN_KEEPALIVE int web_test_host_state(void) {
	int any_color = 0;
	for(int k = 0; k < PLAYERS_MAX; k++)
		any_color |= pcolor[k] != 0;
	return web_ext_host | ((web_rules & 255) << 1) | (tools_off << 9) | (web_block_physics << 12) | (flying_local << 13)
		| (any_color << 14);
}
#define SNOW_FLAKES 900
#define SNOW_R 28.0F   // (flakes fill a box this far round the camera, and wrap round it)
static struct { float x, y, z, speed, phase; } flakes[SNOW_FLAKES];
static int flakes_ready;
static struct tesselator snow_tess;
static double snow_last;
static float frand01(void) { return (float)rand() / (float)RAND_MAX; }
// White specks drifting down round the camera: each flake keeps its place in a box that moves
// with the camera (positions wrap), so the snow never runs out and costs the same anywhere.
// Specks inside a block are skipped, so it does not snow inside walls.
void web_snow_render(void) {
	if(!web_env_snow)
		return;
	double now = window_time();
	float dt = flakes_ready ? (float)(now - snow_last) : 0;
	snow_last = now;
	if(dt > 0.1F)
		dt = 0.1F;
	if(!flakes_ready) {
		tesselator_create(&snow_tess, VERTEX_FLOAT, 0);
		for(int k = 0; k < SNOW_FLAKES; k++) {
			flakes[k].x = (frand01() * 2 - 1) * SNOW_R;
			flakes[k].y = (frand01() * 2 - 1) * SNOW_R * 0.6F;
			flakes[k].z = (frand01() * 2 - 1) * SNOW_R;
			flakes[k].speed = 1.6F + frand01() * 1.4F;
			flakes[k].phase = frand01() * 6.2832F;
		}
		flakes_ready = 1;
	}
	tesselator_clear(&snow_tess);
	tesselator_set_color(&snow_tess, 0xFFFFFFFF);
	float wrap = SNOW_R * 2, wy = SNOW_R * 1.2F;
	for(int k = 0; k < SNOW_FLAKES; k++) {
		flakes[k].y -= flakes[k].speed * dt;
		flakes[k].x += sinf((float)now * 0.7F + flakes[k].phase) * 0.4F * dt;
		flakes[k].z += cosf((float)now * 0.5F + flakes[k].phase) * 0.3F * dt;
		// the flake's place relative to the camera, wrapped into the box
		float rx = fmodf(flakes[k].x - camera_x, wrap), ry = fmodf(flakes[k].y - camera_y, wy), rz = fmodf(flakes[k].z - camera_z, wrap);
		if(rx < -SNOW_R) rx += wrap; else if(rx > SNOW_R) rx -= wrap;
		if(ry < -wy * 0.5F) ry += wy; else if(ry > wy * 0.5F) ry -= wy;
		if(rz < -SNOW_R) rz += wrap; else if(rz > SNOW_R) rz -= wrap;
		float x = camera_x + rx, y = camera_y + ry, z = camera_z + rz;
		if(y < 0 || !map_isair((int)x, (int)y, (int)z))
			continue;
		float s = 0.045F;
		tesselator_addf_cube_face(&snow_tess, CUBE_FACE_X_N, x - s, y - s, z - s, s * 2);
		tesselator_addf_cube_face(&snow_tess, CUBE_FACE_X_P, x - s, y - s, z - s, s * 2);
		tesselator_addf_cube_face(&snow_tess, CUBE_FACE_Z_N, x - s, y - s, z - s, s * 2);
		tesselator_addf_cube_face(&snow_tess, CUBE_FACE_Z_P, x - s, y - s, z - s, s * 2);
		tesselator_addf_cube_face(&snow_tess, CUBE_FACE_Y_P, x - s, y - s, z - s, s * 2);
	}
	matrix_upload();
	tesselator_draw(&snow_tess, 1);
}

// (tests) other players alive, and how many of them have a place (not the map's corner at 0, 0)
EMSCRIPTEN_KEEPALIVE int web_others_placed(void) {
	int alive = 0, placed = 0;
	for(int k = 0; k < PLAYERS_MAX; k++) {
		if(k == local_player_id || !players[k].connected || !players[k].alive || players[k].team == TEAM_SPECTATOR)
			continue;
		alive++;
		if(players[k].pos.x != 0.0F || players[k].pos.z != 0.0F)
			placed++;
	}
	return alive * 1000 + placed;
}

// what a saved level keeps besides its blocks: snow (1), lava (2); and the fog colour 0xRRGGBB
EMSCRIPTEN_KEEPALIVE int web_level_env(void) {
	return web_env_snow | (web_env_lava << 1);
}
EMSCRIPTEN_KEEPALIVE int web_fog_rgb(void) {
	int r = (int)(fog_color[0] * 255.0F + 0.5F), g = (int)(fog_color[1] * 255.0F + 0.5F), b = (int)(fog_color[2] * 255.0F + 0.5F);
	return ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
}

void web_ext_message(const char* message, int len) {
	char m[160];
	if(len > (int)sizeof(m) - 1)
		len = sizeof(m) - 1;
	memcpy(m, message, len);
	m[len] = 0;
	const char* s = m + 1; // (after the \x01)
	int a = 0, b = 0, c = 0;
	char word[16] = {0};
	switch(s[0]) {
		case 'H':   // a hit the server counted: attacker victim part (blood and the sound go with it)
			if(sscanf(s + 1, "%d %d %d", &a, &b, &c) == 3 && b >= 0 && b < PLAYERS_MAX && players[b].connected) {
				sound_pitch_next(web_voice_pitch(b));
				sound_create_sticky((c == HITTYPE_HEAD || c == 4) && !web_look052() ? &sound_spade_whack : &sound_hitplayer, players + b, b);
				particle_create(0x0000FF, players[b].physics.eye.x, players[b].physics.eye.y + player_section_height(c < 4 ? c : HITTYPE_TORSO),
								players[b].physics.eye.z, 3.5F, 1.0F, 8, 0.1F, 0.4F);
			}
			break;
		case 'M':
			web_ext_host = 1;
			if(sscanf(s + 1, "%15s %d", word, &a) >= 1) {
				static const char* names[] = {"ctf", "babel", "tdm", "dm", "creative", "zombie"};
				for(int k = 0; k < 6; k++)
					if(!strcmp(word, names[k]))
						web_mode = k;
				web_fraglimit = a;
				web_env_snow = web_env_lava = 0;   // (a new map: its weather, if any, comes next)
				web_sprint_fire = 0;
				web_block_physics = 1;
				web_rules &= 16;   // (the 0.52 rules stay until the "G" line that follows says otherwise)
				web_zstate = (struct web_zombie_state) {0, 0, 0, -1, -1, 0.0F};
				for(int k = 0; k < 5; k++)
					web_intel[k].known = web_intel[k].base_known = 0;
				web_event("mode", word);
				send_my_color();
			}
			break;
		case 'G': {   // "G rules v052": the rule bits, and which 0.52 rules (an older host: no second number)
			int n = sscanf(s + 1, "%d %d", &a, &b);
			if(n >= 1) {
				web_sprint_fire = a & 1;
				web_block_physics = !(a & 2);
				web_rules = a;
				v052_mask = n == 2 ? (b & 511) : V052_LEGACY;
				// the 0.52 ammo arriving after a spawn: 0.52's two grenades and 40 rounds in reserve
				if(web_v052_rule(V052_AMMO) && network_logged_in) {
					if(local_player_grenades > 2)
						local_player_grenades = 2;
					if(players[local_player_id].weapon == WEAPON_RIFLE && local_player_ammo_reserved > 40)
						local_player_ammo_reserved = 40;
				}
			}
			break;
		}
		case 'Z': { // Zombie Infection: "phase survivors zombies lms seconds winner"
			int z[6];
			if(sscanf(s + 1, "%d %d %d %d %d %d", z, z + 1, z + 2, z + 3, z + 4, z + 5) == 6) {
				web_zstate.phase = z[0];
				web_zstate.survivors = z[1];
				web_zstate.zombies = z[2];
				web_zstate.lms = z[3] >= 0 && z[3] < PLAYERS_MAX ? z[3] : -1;
				web_zstate.end = window_time() + z[4];
				web_zstate.winner = z[5];
			}
			break;
		}
		case 'K': // the colour of the next notice
			if(sscanf(s + 1, "%x", &a) == 1) {
				next_notice_rgb = (a & 0xFFFFFF) | 0x1000000;
				next_notice_at = window_time();
			}
			break;
		case 'E':
			if(sscanf(s + 1, "%d %d", &a, &b) == 2) {
				web_env_snow = a != 0;
				web_env_lava = b != 0;
			}
			break;
		case 'W':
			if(sscanf(s + 1, "%d", &a) == 1) {
				web_weapons_off = a & 7;
				tools_off = (a >> 3) & 7;
			}
			break;
		case 'C':
			if(sscanf(s + 1, "%d %x", &a, &b) == 2 && a >= 0 && a < PLAYERS_MAX)
				pcolor[a] = 0x1000000 | (b & 0xFFFFFF);
			break;
		case 'F':
			if(sscanf(s + 1, "%d %d", &a, &b) == 2 && a >= 0 && a < PLAYERS_MAX && a != local_player_id)
				pflying[a] = b != 0;
			break;
		case 'R': // the round is over: "win kills deaths seconds bots" for the high scores (play.js)
			web_event("round", s + 1);
			break;
		case 'S': {
			int c = 0, d = 0;
			if(sscanf(s + 1, "%d %d %d %d", &a, &b, &c, &d) >= 2) {
				gamestate.gamemode.ctf.team_1_score = a;
				gamestate.gamemode.ctf.team_2_score = b;
				web_team_score[0] = a;
				web_team_score[1] = b;
				web_team_score[2] = c;
				web_team_score[3] = d;
			}
			break;
		}
		case 'N': // how many teams (2 to 4; Creative may have 1)
			if(sscanf(s + 1, "%d", &a) == 1)
			{
				int was = web_team_count;
				web_team_count = a < 1 ? 1 : a > 4 ? 4 : a;
				if(web_team_count == 1 && was != 1)
					send_my_color();   // (Creative's one team: our own colour, as in free-for-all)
			}
			break;
		case 'T': { // team 2 or 3: colour and name
			char name[16] = {0};
			if(sscanf(s + 1, "%d %x %10s", &a, &b, name) >= 2 && a >= 2 && a <= 3) {
				team_rgb[a] = b & 0xFFFFFF;
				if(name[0])
					snprintf(team_names[a], sizeof team_names[a], "%s", name);
			}
			break;
		}
		case 'I': { // a team's intel: on the ground at x y z, or held by a player (-1: not held)
			float x, y, z;
			int held;
			if(sscanf(s + 1, "%d %f %f %f %d", &a, &x, &y, &z, &held) == 5 && a >= 0 && a < 5) {
				web_intel[a].x = x;
				web_intel[a].y = y;
				web_intel[a].z = z;
				web_intel[a].held = held >= 0 && held < PLAYERS_MAX ? held : -1;
				web_intel[a].known = 1;
			}
			break;
		}
		case 'B': { // a team's base
			float x, y, z;
			if(sscanf(s + 1, "%d %f %f %f", &a, &x, &y, &z) == 4 && a >= 0 && a < 4) {
				web_intel[a].bx = x;
				web_intel[a].by = y;
				web_intel[a].bz = z;
				web_intel[a].base_known = 1;
			}
			break;
		}
	}
}

int web_tool_allowed(int tool) {
	if(web_zombie(local_player_id))   // (a zombie's arms; and the block, if the host lets zombies build)
		return tool == TOOL_SPADE || (tool == TOOL_BLOCK && (web_rules & 32));
	switch(tool) {
		case TOOL_SPADE: return !(tools_off & 1);
		// (the pickaxe: only in a 0.52 game with its rule, which only our host sends; the host's
		// Spade tick covers both digging tools)
		case TOOL_PICKAXE: return web_v052_rule(V052_PICKAXE) && !(tools_off & 1);
		case TOOL_BLOCK: return !(tools_off & 2);
		case TOOL_GRENADE: return !(tools_off & 4);
		case TOOL_GUN: return (web_weapons_off & 7) != 7;
		default: return 0;
	}
}

int web_player_color(int id) {
	if((web_mode != WEB_MODE_DM && !web_one_team()) || id < 0 || id >= PLAYERS_MAX)
		return -1;
	if(id == local_player_id && my_color >= 0)
		return my_color;
	return pcolor[id] ? (pcolor[id] & 0xFFFFFF) : -1;
}

int web_flying(int id) {
	if(web_mode != WEB_MODE_CREATIVE || id < 0 || id >= PLAYERS_MAX)
		return 0;
	return id == local_player_id ? flying_local : pflying[id];
}

static void set_flying(int on) {
	if(on == flying_local)
		return;
	flying_local = on;
	fast_fly = 0;
	ext_send(on ? "\x01" "F 1" : "\x01" "F 0");
}

// jump went down (cameracontroller.c): a second press within 0.3 s starts or stops flying
void web_jump_pressed(void) {
	if(web_mode != WEB_MODE_CREATIVE || !players[local_player_id].alive)
		return;
	float now = window_time();
	if(last_jump >= 0.0F && now - last_jump < 0.3F) {
		set_flying(!flying_local);
		last_jump = -1.0F;
	} else {
		last_jump = now;
	}
}

/* Flying as in Minecraft's creative mode (Beta 1.8 and later): jump rises, sneak (Shift, the
   sprint key here, or the sneak key) sinks, a double tap of forward flies faster, no gravity,
   and touching the ground ends the flight. Remote players fly the same way from their inputs. */
void web_fly_move(struct Player* p, float fsynctics, int id) {
	int local = id == local_player_id;
	if(local) {
		int up = p->input.keys.up;
		if(up && !up_was) {
			float now = window_time();
			if(last_up >= 0.0F && now - last_up < 0.3F)
				fast_fly = 1;
			last_up = now;
		}
		if(!up)
			fast_fly = 0;
		up_was = up;
	}
	p->physics.jump = 0;
	player_coordsystem_adjust1(p);
	float f = fsynctics * ((local && fast_fly) ? 5.0F : 2.6F);
	if((p->input.keys.up || p->input.keys.down) && (p->input.keys.left || p->input.keys.right))
		f *= 0.70710678F;
	float len = sqrtf(p->orientation.x * p->orientation.x + p->orientation.y * p->orientation.y);
	if(len < 0.0001F)
		len = 1.0F;
	float fx = p->orientation.x / len, fy = p->orientation.y / len;
	float sx = -fy, sy = fx;
	if(p->input.keys.up) {
		p->physics.velocity.x += fx * f;
		p->physics.velocity.y += fy * f;
	} else if(p->input.keys.down) {
		p->physics.velocity.x -= fx * f;
		p->physics.velocity.y -= fy * f;
	}
	if(p->input.keys.left) {
		p->physics.velocity.x -= sx * f;
		p->physics.velocity.y -= sy * f;
	} else if(p->input.keys.right) {
		p->physics.velocity.x += sx * f;
		p->physics.velocity.y += sy * f;
	}
	int sink = p->input.keys.sprint || p->input.keys.sneak;
	if(p->input.keys.jump)
		p->physics.velocity.z -= fsynctics * 2.6F; // (z grows downwards)
	if(sink)
		p->physics.velocity.z += fsynctics * 2.6F;
	float drag = fsynctics * 4.0F + 1.0F;
	p->physics.velocity.x /= drag;
	p->physics.velocity.y /= drag;
	p->physics.velocity.z /= drag;
	float vz = p->physics.velocity.z;
	player_boxclipmove(p, fsynctics);
	player_coordsystem_adjust2(p);
	// landing: sinking onto the ground ends the flight
	if(local && vz > 0.0F && p->physics.velocity.z == 0.0F && !p->input.keys.jump)
		set_flying(0);
}

// screensaver: ride along with one bot after another, turning smoothly with its view
EMSCRIPTEN_KEEPALIVE void web_set_screensaver(int on) {
	web_screensaver = on != 0;
}

/* ---- the screensaver's director (like a game-TV broadcast) ----
   It cuts between shots of the bots: first person, a chase camera behind a player, an orbit
   around one, and a wide view from a high fixed point. A thrown grenade or a shot can take the
   camera: it follows the grenade until it goes off, or flies along the bullet's path. */
enum { SHOT_FIRST, SHOT_CHASE, SHOT_ORBIT, SHOT_WIDE, SHOT_GRENADE, SHOT_BULLET };
static struct {
	int type, target;
	float start, until, angle, last_event;
	float pos[3], look[3];        // camera position and the point looked at (free shots)
	float fix[3];                 // the wide shot's fixed spot
	float g_created, g_pos[3], g_vel[3], g_gone;   // the grenade followed
	float b_from[3], b_dir[3], b_len;              // the bullet followed
	int smooth;                   // ease towards the new spot (else cut)
} dir = {SHOT_FIRST, -1, 0, 0, 0, -100.0F};

static int dir_ok(int k) {
	return k >= 0 && k < PLAYERS_MAX && k != local_player_id && players[k].connected && players[k].alive
		&& players[k].team != TEAM_SPECTATOR;
}
static int dir_pick(void) {
	int pick[PLAYERS_MAX], n = 0;
	for(int k = 0; k < PLAYERS_MAX; k++)
		if(dir_ok(k) && k != dir.target)
			pick[n++] = k;
	if(!n)
		return dir_ok(dir.target) ? dir.target : -1;
	return pick[rand() % n];
}
static float frnd(void) {
	return (float)rand() / (float)RAND_MAX;
}
static int dir_air(float x, float y, float z) {
	if(x < 1 || z < 1 || x >= map_size_x - 1 || z >= map_size_z - 1 || y < 1)
		return 0;
	if(y >= map_size_y - 1)
		return 1;
	return map_isair((int)x, (int)y, (int)z);
}
// from a (in the open) towards b: the last point with air around it, a little short of a wall
static void dir_clear(const float* a, const float* b, float* out) {
	float d[3] = {b[0] - a[0], b[1] - a[1], b[2] - a[2]};
	float len = sqrtf(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
	int steps = (int)(len / 0.25F) + 1;
	out[0] = a[0], out[1] = a[1], out[2] = a[2];
	for(int i = 1; i <= steps; i++) {
		float t = (float)i / steps;
		float p[3] = {a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t};
		if(!dir_air(p[0], p[1], p[2]))
			break;
		float back = fmaxf(0.0F, t - 0.6F / fmaxf(len, 0.01F));
		out[0] = a[0] + d[0] * back, out[1] = a[1] + d[1] * back, out[2] = a[2] + d[2] * back;
	}
}
// The followed player's eye, smoothed over about 70 ms (whatever the frame rate): a remote
// player's place moves in steps (60 Hz physics, small corrections at each server update), and a
// camera that sits on it or aims at it shook with every step. A new target or a jump of over 3
// blocks (a respawn) starts afresh.
void web_screensaver_eye(int k, float* e) {
	static float se[3];
	static int se_k = -1;
	static double se_t;
	float raw[3] = {players[k].physics.eye.x, players[k].physics.eye.y + player_height(&players[k]), players[k].physics.eye.z};
	double now = window_time();
	float dx = raw[0] - se[0], dy = raw[1] - se[1], dz = raw[2] - se[2];
	if(k != se_k || dx * dx + dy * dy + dz * dz > 9.0F) {
		se[0] = raw[0], se[1] = raw[1], se[2] = raw[2];
	} else {
		float dt = (float)(now - se_t), a = 1.0F - expf(-fmaxf(0.0F, fminf(dt, 0.25F)) / 0.07F);
		se[0] += dx * a, se[1] += dy * a, se[2] += dz * a;
	}
	se_k = k;
	se_t = now;
	e[0] = se[0], e[1] = se[1], e[2] = se[2];
}
static void dir_eye(int k, float* e) {
	web_screensaver_eye(k, e);
}
static void dir_new_shot(float now, int type) {
	dir.type = type;
	dir.start = now;
	dir.smooth = 0;
	dir.angle = frnd() * 6.2832F;
	switch(type) {
		case SHOT_FIRST: dir.until = now + 7.0F + frnd() * 4.0F; break;
		case SHOT_CHASE: dir.until = now + 6.0F + frnd() * 5.0F; break;
		case SHOT_ORBIT: dir.until = now + 7.0F + frnd() * 4.0F; break;
		case SHOT_WIDE: {
			dir.until = now + 6.0F + frnd() * 3.0F;
			float e[3];
			dir_eye(dir.target, e);
			float want[3] = {e[0] + sinf(dir.angle) * 16.0F, e[1] + 9.0F, e[2] + cosf(dir.angle) * 16.0F};
			float up[3] = {e[0], e[1] + 9.0F, e[2]};
			float top[3];
			dir_clear(e, up, top);   // (straight up first, then out to the side)
			dir_clear(top, want, dir.fix);
			break;
		}
		default: break;
	}
}
static void dir_aim(const float* pos, const float* at) {
	float d[3] = {at[0] - pos[0], at[1] - pos[1], at[2] - pos[2]};
	float len = sqrtf(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
	if(len < 0.01F)
		return;
	float rx = atan2f(d[0], d[2]), ry = acosf(fmaxf(-1.0F, fminf(1.0F, d[1] / len)));
	static double aim_t;
	double now = window_time();
	// (0.12 a frame at 60 fps, as a time constant: the same glide at any frame rate)
	float a = 1.0F - expf(-fmaxf(0.0F, fminf((float)(now - aim_t), 0.25F)) / 0.13F);
	aim_t = now;
	if(dir.smooth) {
		float dx = fmodf(rx - camera_rot_x + 3 * 3.14159265F, 2 * 3.14159265F) - 3.14159265F;
		camera_rot_x += dx * a;
		camera_rot_y += (ry - camera_rot_y) * a;
		camera_x += (pos[0] - camera_x) * a;
		camera_y += (pos[1] - camera_y) * a;
		camera_z += (pos[2] - camera_z) * a;
	} else {
		camera_rot_x = rx, camera_rot_y = ry;
		camera_x = pos[0], camera_y = pos[1], camera_z = pos[2];
		dir.smooth = 1;
	}
	camera_movement_x = camera_movement_y = camera_movement_z = 0.0F;
}

// a grenade in flight (grenade.c, every frame; gone: it went off)
void web_director_grenade(float created, float x, float y, float z, float vx, float vy, float vz, int gone) {
	if(!web_screensaver)
		return;
	float now = window_time();
	if(dir.type == SHOT_GRENADE && created == dir.g_created) {
		dir.g_pos[0] = x, dir.g_pos[1] = y, dir.g_pos[2] = z;
		dir.g_vel[0] = vx, dir.g_vel[1] = vy, dir.g_vel[2] = vz;
		if(gone && dir.g_gone == 0.0F)
			dir.g_gone = now;
		return;
	}
	// a new grenade: often worth watching, but not every one
	if(gone || dir.type == SHOT_GRENADE || dir.type == SHOT_BULLET || now - dir.last_event < 8.0F
	   || now - created > 0.2F || frnd() > 0.7F)
		return;
	dir.type = SHOT_GRENADE;
	dir.start = now;
	dir.smooth = 0;
	dir.last_event = now;
	dir.g_created = created;
	dir.g_gone = 0.0F;
	dir.g_pos[0] = x, dir.g_pos[1] = y, dir.g_pos[2] = z;
	dir.g_vel[0] = vx, dir.g_vel[1] = vy, dir.g_vel[2] = vz;
	dir.until = now + 6.0F;
}

// someone fired (player.c): now and then the camera rides along the bullet
void web_director_shot(int k, float x, float y, float z, float dx, float dy, float dz, float range) {
	if(!web_screensaver || k == local_player_id)
		return;
	float now = window_time();
	if(dir.type == SHOT_GRENADE || dir.type == SHOT_BULLET || now - dir.last_event < 14.0F || frnd() > 0.15F)
		return;
	float len = sqrtf(dx * dx + dy * dy + dz * dz);
	if(len < 0.01F || range < 8.0F)
		return;
	dir.type = SHOT_BULLET;
	dir.start = now;
	dir.smooth = 0;
	dir.last_event = now;
	dir.target = k;
	dir.b_from[0] = x, dir.b_from[1] = y, dir.b_from[2] = z;
	dir.b_dir[0] = dx / len, dir.b_dir[1] = dy / len, dir.b_dir[2] = dz / len;
	dir.b_len = fminf(range, 80.0F);
	dir.until = now + dir.b_len / 50.0F + 1.4F;
}

static void screensaver_camera(void) {
	float now = window_time();
	int event = dir.type == SHOT_GRENADE || dir.type == SHOT_BULLET;
	if(!event && (!dir_ok(dir.target) || now >= dir.until)) {
		int t = dir_pick();
		if(t < 0) {
			camera_mode = CAMERAMODE_SPECTATOR;
			cameracontroller_bodyview_mode = 0;
			return;
		}
		dir.target = t;
		float r = frnd();
		dir_new_shot(now, r < 0.25F ? SHOT_FIRST : r < 0.55F ? SHOT_CHASE : r < 0.8F ? SHOT_ORBIT : SHOT_WIDE);
	}
	camera_mode = CAMERAMODE_SPECTATOR;
	cameracontroller_bodyview_mode = dir.type == SHOT_FIRST;
	float e[3], pos[3], at[3];
	switch(dir.type) {
		case SHOT_FIRST: {
			// through the bot's eyes, turning smoothly with it
			cameracontroller_bodyview_player = dir.target;
			struct Player* t = &players[dir.target];
			float ox = t->orientation.x, oy = t->orientation.y, oz = t->orientation.z;
			float len = sqrtf(ox * ox + oy * oy + oz * oz);
			if(len < 0.001F)
				return;
			float want_y = acosf(fmaxf(-1.0F, fminf(1.0F, oy / len)));
			float want_x = atan2f(ox, oz);
			float dx = fmodf(want_x - camera_rot_x + 3 * 3.14159265F, 2 * 3.14159265F) - 3.14159265F;
			camera_rot_x += dx * 0.08F;
			camera_rot_y += (want_y - camera_rot_y) * 0.08F;
			return;
		}
		case SHOT_CHASE: {
			// behind and above, looking where the bot looks
			dir_eye(dir.target, e);
			struct Player* t = &players[dir.target];
			float fx = t->orientation.x, fz = t->orientation.z, fl = sqrtf(fx * fx + fz * fz);
			if(fl < 0.01F)
				fx = 1, fz = 0, fl = 1;
			fx /= fl, fz /= fl;
			float want[3] = {e[0] - fx * 4.5F, e[1] + 1.6F, e[2] - fz * 4.5F};
			dir_clear(e, want, pos);
			at[0] = e[0] + fx * 6.0F, at[1] = e[1] - 0.5F, at[2] = e[2] + fz * 6.0F;
			break;
		}
		case SHOT_ORBIT: {
			dir_eye(dir.target, e);
			float a = dir.angle + (now - dir.start) * 0.3F;
			float want[3] = {e[0] + sinf(a) * 8.0F, e[1] + 3.5F, e[2] + cosf(a) * 8.0F};
			dir_clear(e, want, pos);
			at[0] = e[0], at[1] = e[1] - 0.5F, at[2] = e[2];
			break;
		}
		case SHOT_WIDE: {
			dir_eye(dir.target, e);
			pos[0] = dir.fix[0], pos[1] = dir.fix[1], pos[2] = dir.fix[2];
			at[0] = e[0], at[1] = e[1] - 0.5F, at[2] = e[2];
			float dx = e[0] - pos[0], dz = e[2] - pos[2];
			if(dx * dx + dz * dz > 40.0F * 40.0F)
				dir.until = now;   // (out of sight: next shot)
			break;
		}
		case SHOT_GRENADE: {
			// just behind the grenade, looking at it; held a moment after it goes off
			float* g = dir.g_pos;
			float hx = dir.g_vel[0], hz = dir.g_vel[2], hl = sqrtf(hx * hx + hz * hz);
			if(hl > 0.05F) {
				float want[3] = {g[0] - hx / hl * 3.5F, g[1] + 1.5F, g[2] - hz / hl * 3.5F};
				dir_clear(g, want, pos);
			} else {
				pos[0] = camera_x, pos[1] = camera_y, pos[2] = camera_z;
			}
			at[0] = g[0], at[1] = g[1], at[2] = g[2];
			if((dir.g_gone > 0.0F && now - dir.g_gone > 1.5F) || now > dir.until)
				dir.until = 0, dir.type = SHOT_CHASE, dir.target = -1;
			break;
		}
		case SHOT_BULLET: {
			// riding along the shot, a little behind it, until it lands
			float d = fminf((now - dir.start) * 50.0F, dir.b_len);
			float back = fmaxf(0.0F, d - 1.5F);
			pos[0] = dir.b_from[0] + dir.b_dir[0] * back;
			pos[1] = dir.b_from[1] + dir.b_dir[1] * back + 0.3F;
			pos[2] = dir.b_from[2] + dir.b_dir[2] * back;
			at[0] = dir.b_from[0] + dir.b_dir[0] * (d + 4.0F);
			at[1] = dir.b_from[1] + dir.b_dir[1] * (d + 4.0F);
			at[2] = dir.b_from[2] + dir.b_dir[2] * (d + 4.0F);
			dir.smooth = 0;   // (no easing: it is the bullet's own speed)
			if(now > dir.until)
				dir.until = 0, dir.type = SHOT_ORBIT, dir.start = now;
			break;
		}
		default: return;
	}
	dir_aim(pos, at);
}

// the team picked in an online room (-1: none): joined on the first team screen
static int web_auto_team = -1;
EMSCRIPTEN_KEEPALIVE void web_set_auto_team(int team) {
	web_auto_team = team;
}

// once a frame (main.c): tools that are switched off, endless blocks in Creative
void web_rules_frame(void) {
	if(hud_active != &hud_ingame)
		return;
	// free-for-all has no teams to pick: join one straight away; the screensaver watches
	if(screen_current == SCREEN_TEAM_SELECT && !network_logged_in
	   && (web_mode == WEB_MODE_DM || web_mode == WEB_MODE_ZOMBIE || web_one_team() || web_screensaver)) {   // (Zombie Infection: the host picks)
		int key = web_screensaver ? WINDOW_KEY_SELECT3 : WINDOW_KEY_SELECT1;
		hud_active->input_keyboard(key, WINDOW_PRESS, 0, 0);
		hud_active->input_keyboard(key, WINDOW_RELEASE, 0, 0);
	} else if(screen_current == SCREEN_TEAM_SELECT && !network_logged_in
			  && (web_auto_team >= 0 ? web_auto_team : web_last_team) >= 0
			  && (web_auto_team >= 0 ? web_auto_team : web_last_team) < web_team_count) {
		/* the room's team on the first team screen, or the last round's team on the next ones:
		   pressed every half second until the server has us on a team */
		static float last_press = -1.0F;
		if(window_time() - last_press > 0.5F) {
			static const int keys[4] = {WINDOW_KEY_SELECT1, WINDOW_KEY_SELECT2, WINDOW_KEY_SELECT3, WINDOW_KEY_SELECT4};
			int key = keys[web_auto_team >= 0 ? web_auto_team : web_last_team];
			last_press = window_time();
			hud_active->input_keyboard(key, WINDOW_PRESS, 0, 0);
			hud_active->input_keyboard(key, WINDOW_RELEASE, 0, 0);
		}
	}
	// the gun screen on joining: nothing to choose with one gun allowed (or none), and after a round
	// the last round's gun (the in-game Choose gun still opens it)
	if(screen_current == SCREEN_GUN_SELECT && !network_logged_in) {
		int n = web_guns_to_pick(), gun = -1;
		if(n == 0)
			gun = WEAPON_RIFLE;
		else if(n == 1)
			gun = web_weapon_shown(WEAPON_RIFLE) ? WEAPON_RIFLE : web_weapon_shown(WEAPON_SMG) ? WEAPON_SMG : WEAPON_SHOTGUN;
		else if(web_last_gun >= 0 && web_last_gun <= 2 && web_weapon_shown(web_last_gun))
			gun = web_last_gun;
		if(gun >= 0) {
			static const int gkeys[3] = {WINDOW_KEY_SELECT1, WINDOW_KEY_SELECT2, WINDOW_KEY_SELECT3};
			hud_active->input_keyboard(gkeys[gun], WINDOW_PRESS, 0, 0);
			hud_active->input_keyboard(gkeys[gun], WINDOW_RELEASE, 0, 0);
		}
	}
	if(network_logged_in)
		web_auto_team = -1;
	if(network_logged_in && players[local_player_id].team != TEAM_SPECTATOR && players[local_player_id].alive) {
		web_last_team = players[local_player_id].team;
		web_last_gun = players[local_player_id].weapon;
	}
	if(!network_logged_in)
		return;
	if(web_screensaver)
		screensaver_camera();
	struct Player* p = players + local_player_id;
	// zombies hold nothing but their arms (the spade), whatever the last tool packet said
	for(int k = 0; k < PLAYERS_MAX; k++)
		if(k != local_player_id && web_zombie(k))
			players[k].held_item = TOOL_SPADE;
	if(!web_tool_allowed(p->held_item)) {
		static const int order[] = {TOOL_GUN, TOOL_SPADE, TOOL_PICKAXE, TOOL_BLOCK, TOOL_GRENADE};
		for(int k = 0; k < 5; k++) {
			if(web_tool_allowed(order[k])) {
				p->held_item = order[k];
				player_on_held_item_change(p);
				break;
			}
		}
	}
	if(web_mode == WEB_MODE_CREATIVE) {
		local_player_blocks = 50;
		local_player_health = 100;
		if(!p->alive)
			flying_local = 0;
	}
}
