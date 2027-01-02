/*
	Additions to SpadesX for LAN games hosted in the browser (Ace of Spades HTML5 port, GPL-3).

	- Game modes on top of SpadesX's CTF: Team Deathmatch, free-for-all Deathmatch, Creative
	  (no objectives; frag and time limits; Creative: nobody takes damage, endless blocks, flight)
	  and Zombie Infection (survivors against zombies who infect whoever they kill; see below).
	- Weapon rules: each gun, the spade, blocks and grenades can be switched off.
	- Bots: players with no network peer (compat.h makes sends to them a no-op) that steer through
	  the same input flags SpadesX's own physics reads; their shots are resolved here. Their paths
	  (botpath.c) walk, climb, jump, crouch, and dig and build through the server's own block rules.
	- A side channel to this project's game client: chat messages that start with \x01 are not
	  shown. Server -> client: "\x01M mode", "\x01W mask", "\x01C id rrggbb", "\x01F id 0|1",
	  "\x01S a b", "\x01Z ..." and "\x01K rrggbb" (Zombie Infection). Client -> server: "\x01C rrggbb"
	  (free-for-all colour), "\x01F 0|1" (flying).
	  Other clients just see a team game.

	The page calls host_extras() once after main() (web/host-worker.js). SpadesX calls the
	extras_* hooks (marked AOS_EXTRAS in its sources).
*/
#include <emscripten.h>
#include <Server/Block.h>
#include <Server/Packets/Packets.h>
#include <Server/Player.h>
#include <Server/Server.h>
#include <Server/Structs/PlayerStruct.h>
#include <Server/Structs/ServerStruct.h>
#include <Util/Alloc.h>
#include <Util/Checks/PlayerChecks.h>
#include <Util/Enums.h>
#include <Util/Utlist.h>
#include <Util/Log.h>
#include <Util/Nanos.h>
#include <Util/Notice.h>
#include <Util/Physics.h>
#include <Util/Uthash.h>
#include <Util/Weapon.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "botpath.h"
#include "extras.h"

// ---- settings ----------------------------------------------------------------------------------
static struct {
	int mode;        // EX_*
	int bots;        // how many bots
	int skill;       // 0..100, each bot gets this +- 15
	int fraglimit;   // TDM: team kills, DM: one player's kills (0 = none)
	int timelimit;   // minutes (0 = none)
	int off;         // OFF_* bits: what may not be used
	int friendly;    // friendly fire (team games)
	uint64_t round_start;
	uint64_t round_over_at;   // a round ended at this time: the next one starts 8 s later
	int minutes_told;
	int team_score[4];
	int caplimit;    // Capture the flag (the map's or the page's limit)
	int nofall;      // no fall damage
} X = {EX_CTF, 0, 45, 0, 0, 0, 0, 0, 0, 0, {0, 0, 0, 0}, 10, 0};

int extras_fall_damage(void) { return !X.nofall; }
// rules from the page (web/host-worker.js): bit 0 = guns fire while sprinting (vanilla: they cannot),
// bit 1 = no block physics (blocks cut off from the ground stay up instead of falling); Zombie
// Infection: bit 2 = the Last Man Standing bonus, bit 3 = the last man shows on everyone's map;
// bit 4 = the 0.52 rules (docs/AOS-052.md)
static int rules;
int extras_sprint_fire(void) { return rules & 1; }
int extras_block_physics(void) { return !(rules & 2); }
int extras_v052(void) { return (rules & 16) != 0; }
EMSCRIPTEN_KEEPALIVE void host_rules(int r) { rules = r; }
int extras_ledge(void) { return (rules & 64) != 0; }   // (crouch keeps players on ledges: Physics.c)
int extras_sprint_climb(void) { return (rules & 128) != 0; }   // (a block is stepped up while sprinting: Physics.c)
// A new map each round (host-worker.js): a round's end asks for one (host_map_wanted, once), the
// page makes it and says so (host_map_ready); the next round waits for it, 30 s at most
static int map_wanted, map_ready = 1;
EMSCRIPTEN_KEEPALIVE int host_map_wanted(void) { int w = map_wanted; map_wanted = 0; return w; }
EMSCRIPTEN_KEEPALIVE void host_map_ready(void) { map_ready = 1; }
// The room's number of rounds (host-worker.js; 0: no end): the last round's end is told to the page
// once (host_rounds_done), which takes everybody back to the room
static int round_limit, rounds_played, rounds_done;
EMSCRIPTEN_KEEPALIVE void host_round_limit(int n) { round_limit = n < 0 ? 0 : n; rounds_played = rounds_done = 0; }
EMSCRIPTEN_KEEPALIVE int host_rounds_done(void) { int d = rounds_done == 1; if (d) rounds_done = 2; return d; }
static void round_counted(void) { if (++rounds_played >= round_limit && round_limit > 0 && !rounds_done) rounds_done = 1; }
// which 0.52 rules (the page's 0.52 ticks, V052_*), told to the clients as the "G" line's second number
static int v052_rules = V052_LEGACY;
EMSCRIPTEN_KEEPALIVE void host_v052(int mask) { v052_rules = mask & 511; }
int extras_v052_rule(int bit) { return extras_v052() && (v052_rules & bit) != 0; }

// 3 and 4 team games (teams.c): Capture the flag and Team deathmatch only
static int extras_teams(void) { return X.mode == EX_CTF || X.mode == EX_TDM || X.mode == EX_BABEL || X.mode == EX_CREATIVE ? teams_count() : 2; }
// (Creative with one team: everybody on the first, as in free-for-all)
static int one_team(void) { return X.mode == EX_CREATIVE && teams_count() == 1; }
// everybody with their own colour: free-for-all, and Creative's one team
static int own_colors(void) { return X.mode == EX_DM || one_team(); }
static int mctf_mode(void) { return X.mode == EX_CTF ? 1 : X.mode == EX_BABEL ? 2 : 0; }
static uint32_t player_color[32];   // free-for-all colours (0 = none chosen)
static uint8_t  flying[32];

int extras_mode(void) { return X.mode; }
int extras_no_objectives(void) { return X.mode == EX_TDM || X.mode == EX_DM || X.mode == EX_CREATIVE || X.mode == EX_ZOMBIE || ((X.mode == EX_CTF || X.mode == EX_BABEL) && extras_teams() > 2); }
static int zombie_mode(void) { return X.mode == EX_ZOMBIE; }
static int is_zombie(player_t* p) { return X.mode == EX_ZOMBIE && p->team == 1; }   // (team 0: the survivors)

static int weapon_off(int weapon)
{
	switch (weapon) {
		case WEAPON_RIFLE: return X.off & OFF_RIFLE;
		case WEAPON_SMG: return X.off & OFF_SMG;
		case WEAPON_SHOTGUN: return X.off & OFF_SHOTGUN;
	}
	return 0;
}
static int first_allowed_weapon(void)
{
	if (!(X.off & OFF_RIFLE)) return WEAPON_RIFLE;
	if (!(X.off & OFF_SMG)) return WEAPON_SMG;
	if (!(X.off & OFF_SHOTGUN)) return WEAPON_SHOTGUN;
	return -1;
}

// ---- the side channel ----------------------------------------------------------------------------
static void tell(player_t* p, const char* fmt, ...)
{
	if (!p || !p->peer || p->state == STATE_DISCONNECTED || p->state == STATE_STARTING_MAP || p->state == STATE_LOADING_CHUNKS)
		return;
	char msg[200];
	msg[0] = '\x01';
	va_list a;
	va_start(a, fmt);
	vsnprintf(msg + 1, sizeof(msg) - 1, fmt, a);
	va_end(a);
	send_server_notice(p, 0, "%s", msg);
}
#define TELL_ALL(server, ...)                                                                   \
	do {                                                                                        \
		player_t *_p, *_t;                                                                      \
		HASH_ITER(hh, (server)->players, _p, _t) tell(_p, __VA_ARGS__);                          \
	} while (0)
// (for teams.c)
void extras_tell_line(server_t* server, player_t* only, const char* line)
{
	if (only) tell(only, "%s", line);
	else TELL_ALL(server, "%s", line);
}

static const char* mode_name(void)
{
	static const char* n[] = {"ctf", "babel", "tdm", "dm", "creative", "zombie"};
	return n[X.mode];
}

static void send_scores(server_t* server)
{
	if (X.mode == EX_TDM) {
		TELL_ALL(server, "S %d %d %d %d", X.team_score[0], X.team_score[1], X.team_score[2], X.team_score[3]);
	} else if (X.mode == EX_DM) {
		// each player: their own kills and the best of everyone else's
		player_t *p, *t, *q, *u;
		HASH_ITER(hh, server->players, p, t)
		{
			int best = 0;
			HASH_ITER(hh, server->players, q, u)
			if (q != p && is_past_join_screen(q) && (int) q->kills > best) best = q->kills;
			tell(p, "S %u %d", p->kills, best);
		}
	}
}

// the map's weather, from its generator (web/mapgen env): snowfall, and a lava sea that glows (its
// damage is the map's water damage, set in the map's TOML)
static int env_snow, env_lava;
EMSCRIPTEN_KEEPALIVE void host_env(int snow, int lava)
{
	env_snow = snow != 0;
	env_lava = lava != 0;
}

static void zombie_tell(server_t* server, player_t* only);

// before the team and weapon screens (the map is loaded): the mode, so free-for-all skips
// the team screen, and what is switched off, so the gun screen leaves it out
void extras_on_state(server_t* server, player_t* player)
{
	tell(player, "M %s %d", mode_name(), X.fraglimit);
	tell(player, "W %d", X.off);
	if (env_snow || env_lava)
		tell(player, "E %d %d", env_snow, env_lava);
	tell(player, "G %d %d", rules, v052_rules);
	teams_tell_info(server, player);
	if (zombie_mode())
		zombie_tell(server, player);
}

// everything a player needs to know on joining
static uint16_t zombie_deaths[32]; // Zombie Infection: deaths as a zombie this round (not in the high scores)
void extras_on_join(server_t* server, player_t* player)
{
	if (player->id < 32)
		zombie_deaths[player->id] = 0;
	tell(player, "M %s %d", mode_name(), X.fraglimit);
	tell(player, "W %d", X.off);
	if (env_snow || env_lava)
		tell(player, "E %d %d", env_snow, env_lava);
	tell(player, "G %d %d", rules, v052_rules);
	teams_tell_info(server, player);
	if (zombie_mode())
		zombie_tell(server, player);
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	{
		if (!is_past_join_screen(p))
			continue;
		if (own_colors() && player_color[p->id])
			tell(player, "C %d %06x", p->id, player_color[p->id] & 0xFFFFFF);
		if (flying[p->id])
			tell(player, "F %d 1", p->id);
	}
	send_scores(server);
	// a gun that is switched off: the first allowed one instead
	if (weapon_off(player->weapon) && first_allowed_weapon() >= 0)
		player->weapon = first_allowed_weapon();
}

// "\x01..." from our client: never shown to anyone
void extras_client_message(server_t* server, player_t* player, const char* msg)
{
	if (msg[1] == 'C' && msg[2] == ' ') {
		unsigned int c = strtoul(msg + 3, NULL, 16) & 0xFFFFFF;
		player_color[player->id] = c | 0x1000000;
		if (own_colors())
			TELL_ALL(server, "C %d %06x", player->id, c);
	} else if (msg[1] == 'F' && msg[2] == ' ') {
		int on = msg[3] == '1' && X.mode == EX_CREATIVE;
		if (flying[player->id] != on) {
			flying[player->id] = on;
			TELL_ALL(server, "F %d %d", player->id, on);
		}
	}
}

int extras_flying(player_t* player) { return X.mode == EX_CREATIVE && flying[player->id]; }

// ---- rules ---------------------------------------------------------------------------------------
static void bot_hurt_by(player_t* victim, player_t* attacker);
// nonzero: this damage does not happen
int extras_block_damage(server_t* server, player_t* attacker, player_t* victim, int kill_reason)
{
	(void) server;
	(void) attacker;
	(void) victim;
	if (X.mode == EX_CREATIVE)
		return kill_reason != 5 && kill_reason != 6;   // (team and class changes still respawn)
	if (X.round_over_at)
		return kill_reason != 5 && kill_reason != 6;   // between rounds
	bot_hurt_by(victim, attacker);
	return 0;
}

// nonzero: the player may do this
// Zombie Infection with "Zombies can build" (rules bit 32): a zombie also gets the block
static int zombie_build(void) { return zombie_mode() && (rules & 32); }

int extras_allow(player_t* player, int what)
{
	if (is_zombie(player))   // (a zombie's arms are the spade, whatever the weapon rules; blocks if it may build)
		return what == ALLOW_SPADE || (what == ALLOW_BLOCKS && zombie_build());
	switch (what) {
		case ALLOW_GUN_HIT: return !weapon_off(player->weapon);
		case ALLOW_SPADE: return !(X.off & OFF_SPADE);
		case ALLOW_BLOCKS: return !(X.off & OFF_BLOCKS);
		case ALLOW_GRENADE: return !(X.off & OFF_GRENADES);
	}
	return 1;
}

int extras_weapon(int weapon)
{
	if (weapon_off(weapon) && first_allowed_weapon() >= 0)
		return first_allowed_weapon();
	return weapon;
}

// free-for-all: anywhere dry on the map instead of a team's spawn area
int extras_respawn_point(server_t* server, player_t* player)
{
	if (extras_teams() > 2 && player->team != TEAM_SPECTATOR)
		return teams_respawn(server, player);   // (3 and 4 teams: each in its own area)
	if (X.mode != EX_DM || player->team == TEAM_SPECTATOR)
		return 0;
	mapvxl_t* map = &server->s_map.map;
	for (int i = 0; i < 200; i++) {
		int x = 16 + (int) (gen_rand(&server->rand) * (map->size_x - 32));
		int y = 16 + (int) (gen_rand(&server->rand) * (map->size_y - 32));
		int z = mapvxl_find_top_block(map, x, y);
		if (z < 3 || z >= map->size_z - 2)
			continue;   // (water or nothing)
		player->movement.velocity.x = player->movement.velocity.y = player->movement.velocity.z = 0;
		player->movement.position.x = x + 0.5F;
		player->movement.position.y = y + 0.5F;
		player->movement.position.z = z - 2.4F;
		return 1;
	}
	return 0;
}

static void announce(server_t* server, const char* text);
void extras_announce(server_t* server, const char* text) { announce(server, text); }
static void announce(server_t* server, const char* text)
{
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	if (p->peer && is_past_join_screen(p)) send_server_notice(p, 0, "%s", text);
	LOG_INFO("%s", text);
}

// The round is over: everyone hears why, and each person gets their own result for the high
// scores ("R win kills deaths seconds bots"; their page posts it). win_team / win_player: the
// winner (-1 / NULL: a draw).
static uint8_t zombie_first[32];   // Zombie Infection: a zombie from the start of the round
static void end_round(server_t* server, const char* text, int win_team, player_t* win_player)
{
	if (X.round_over_at)
		return;
	announce(server, text);
	uint64_t now = get_nanos();
	X.round_over_at = now;
	map_wanted = 1;
	map_ready  = 0;
	round_counted();
	int secs = (int) ((now - X.round_start) / NANO_IN_SECOND);
	int bots = 0;
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	if (extras_is_bot(p)) bots++;
	HASH_ITER(hh, server->players, p, t)
	{
		if (!p->peer || !is_past_join_screen(p) || p->team >= extras_teams()) continue;
		int win = win_player ? win_player == p : (win_team >= 0 && p->team == win_team);
		if (zombie_mode())   // (the survivors still standing, or the zombies who started the round)
			win = win_team == 0 ? p->team == 0 : win_team == 1 && zombie_first[p->id];
		// (deaths as a zombie do not count against a player in the high scores)
		uint32_t zd = p->id < 32 ? zombie_deaths[p->id] : 0;
		tell(p, "R %d %u %u %d %d", win, p->kills, p->deaths > zd ? p->deaths - zd : 0, secs, bots);
	}
}

static void infect(server_t* server, player_t* p, int dead);
static int  zombie_running(void);
void extras_on_kill(server_t* server, player_t* killer, player_t* victim, int reason)
{
	if (zombie_mode()) {   // (a survivor who dies, however, turns)
		if (reason == 5 || reason == 6 || X.round_over_at)
			return;
		if (killer != victim)
			LOG_INFO("%s killed %s", killer->name, victim->name);
		if (is_zombie(victim) && victim->id < 32 && zombie_deaths[victim->id] < 65535)
			zombie_deaths[victim->id]++;
		if (victim->team == 0 && zombie_running())
			infect(server, victim, 1);
		return;
	}
	if (reason == 5 || reason == 6 || killer == victim || X.round_over_at)
		return;
	LOG_INFO("%s killed %s", killer->name, victim->name);
	char msg[96];
	mctf_drop(server, victim);   // (3 and 4 team Capture the flag: the intel drops)
	if (X.mode == EX_TDM && killer->team != victim->team && killer->team < extras_teams()) {
		X.team_score[killer->team]++;
		send_scores(server);
		if (X.fraglimit && X.team_score[killer->team] >= X.fraglimit) {
			snprintf(msg, sizeof msg, "%s wins the round!", server->protocol.name_team[killer->team]);
			end_round(server, msg, killer->team, NULL);
		}
	} else if (X.mode == EX_DM) {
		send_scores(server);
		if (X.fraglimit && (int) killer->kills >= X.fraglimit) {
			snprintf(msg, sizeof msg, "%s wins the round with %u frags!", killer->name, killer->kills);
			end_round(server, msg, -1, killer);
		}
	}
}

// ---- bots ----------------------------------------------------------------------------------------
static const char* BOT_NAMES[] = {"King", "Queen", "Jack", "Ace", "Joker", "Spider", "Klondike", "FreeCell",
	"Hearts", "Spades", "Clubs", "Diamonds", "Rummy", "Poker", "Bridge", "Euchre", "Canasta", "Cribbage",
	"Baccarat", "Blackjack", "Pinochle", "Gin", "Whist", "OldMaid", "GoFish", "Crazy8s", "War", "Snap",
	"Patience", "Pyramid", "Trump", "Dealer"};
#define BOT_NAME_COUNT (sizeof(BOT_NAMES) / sizeof(BOT_NAMES[0]))

typedef struct {
	uint8_t    used, team, weapon, target, has_target;
	int        skill;
	char       name[PLAYER_NAME_STRLEN + 1];
	float      yaw, pitch;          // where the bot looks
	float      vz;                  // falling speed (blocks a second, down)
	float      hv[2];               // ground speed, in the game's units (blocks per 1/32 s)
	float      input_t;             // time until its keys are sent again
	int        moved_ok, side;
	bp_step_t  path[BP_MAX_STEPS];  // the steps (place reached, and how: botpath.h), from path_i on
	int        path_n, path_i, path_reached;
	int        from_x, from_y, from_g;   // where the path starts
	float      path_t;              // time until the path is planned again
	float      since_plan;
	vector3f_t plan_goal;           // where it was planned to
	float      see_t, think_t, strafe_t, fire_t, react_t, reload_t;
	float      track_t;             // how long it has had the current target in its sights
	uint8_t    exact;               // the goal is a block to stand on: 1 the enemy intel, 2 our tent, 3 our tent for blocks
	uint8_t    approach;            // Babel: the goal is the platform's edge nearest home (the team's stairs go up there)
	int        goal_g;              // the ground block wanted at the goal (an intel, a tent, Babel's platform), -1 any
	uint8_t    obj;                 // the last path to this goal needed objective mode (botpath.h): ask for it at once
	float      obj_x, obj_y;        // (the goal it was for)
	uint8_t    need_blocks;         // out of blocks with the objective not reached: home to restock
	float      restock_t;           // how long it has waited at home for blocks
	uint8_t    pillar;              // a block goes under it at the top of this jump
	uint8_t    crouched;            // the body is crouched (the key stays down while there is no room to stand)
	uint8_t    color_set;           // its block colour told to the clients
	uint8_t    pinned, nodig;       // (tests: a bot that only stands there; a bot that may not dig)
	uint8_t    leap;                // in a path's jump over a gap or a planned big drop (its edge guard is off until it lands)
	float      wet_t;               // how long it has been wading
	float      act_t;               // until its next spade or block action may go
	float      back_t;              // backing off (a run-up for a jump, or out of a snag)
	float      prog_t, prog_d;      // getting nowhere near the next step: for how long, the nearest it got
	int        prog_i, unstick;
	float      act_wait;            // working at one step (digging, building) this long
	uint8_t    was_air;             // in the air last tick
	int16_t    fail_x, fail_y, fail_g;   // the step it last got stuck at, how often in a row
	int        fail_n;
	float      avoid_t;             // a step failed again and again: planned round for this long
	float      detour_t;            // no way to its objective: somewhere near for this long, then again
	float      undermine_t;         // it dug under a target lately: climb instead for a while
	int        chase;               // a zombie: who it hunts (-1 nobody)
	int        strafe, firing, burst;
	vector3f_t goal;
	int        st_dig, st_build, st_jump, st_plan, st_unstick, st_expanded, st_obj;   // (tests)
	float      st_crouch;
} bot_t;
static bot_t bots[32];

static float frand(server_t* server) { return gen_rand(&server->rand); }

int extras_is_bot(player_t* p);
static int enemy(player_t* a, player_t* b);
// a bot that is shot turns to whoever shot it (it would not see someone behind it otherwise)
static void bot_hurt_by(player_t* victim, player_t* attacker)
{
	if (!victim || !attacker || victim == attacker || !extras_is_bot(victim) || !enemy(victim, attacker))
		return;
	bot_t* b = &bots[victim->id];
	if (b->has_target && b->target == attacker->id)
		return;
	b->has_target = 1;
	b->target     = attacker->id;
	b->react_t    = 1.0F - b->skill * 0.006F;
	b->track_t    = 0;
	b->see_t      = 0.6F;   // (keep it a moment even out of sight, to turn round)
}

static int free_id(server_t* server)
{
	if (server->protocol.num_players >= server->protocol.max_players)
		return -1;
	for (uint8_t id = 0; id < server->protocol.max_players; id++) {
		player_t* p;
		HASH_FIND(hh, server->players, &id, sizeof(id), p);
		if (!p)
			return id;
	}
	return -1;
}

static int team_count(server_t* server, int team)
{
	int n = 0;
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	if (p->team == team && p->state != STATE_DISCONNECTED) n++;
	return n;
}

static int pick_weapon(server_t* server)
{
	// any of the guns allowed, each as likely
	int allowed[3], n = 0;
	for (int w = WEAPON_RIFLE; w <= WEAPON_SHOTGUN; w++)
		if (!weapon_off(w)) allowed[n++] = w;
	if (!n)
		return WEAPON_RIFLE;
	int k = (int) (frand(server) * n);
	return allowed[k < n ? k : n - 1];
}

// put the bot (back) into the game: name, team, weapon, then SpadesX spawns it
static void bot_enter(server_t* server, player_t* p, bot_t* b)
{
	memset(p->name, 0, sizeof(p->name));
	strncpy(p->name, b->name, PLAYER_NAME_STRLEN);
	p->team   = b->team;
	p->weapon = b->weapon;
	p->item   = TOOL_GUN;
	p->ups    = 60;
	p->welcome_sent = 1;
	set_default_player_ammo(p);
	server->protocol.num_team_users[p->team]++;
	p->state = STATE_SPAWNING;
}

static void bot_add(server_t* server)
{
	int id = free_id(server);
	if (id < 0)
		return;
	bot_t* b = &bots[id];
	memset(b, 0, sizeof(*b));
	b->used  = 1;
	b->chase = -1;
	bp_cancel(id);
	// a card name not in use
	int start = (int) (frand(server) * BOT_NAME_COUNT);
	for (unsigned k = 0; k < BOT_NAME_COUNT; k++) {
		snprintf(b->name, sizeof b->name, "[B] %s", BOT_NAMES[(start + k) % BOT_NAME_COUNT]);
		int taken = 0;
		player_t *q, *t;
		HASH_ITER(hh, server->players, q, t)
		if (strncmp(q->name, b->name, PLAYER_NAME_STRLEN) == 0) taken = 1;
		if (!taken)
			break;
	}
	b->team = 0;   // the smallest team (free-for-all: everyone on one)
	for (int k = 1; k < extras_teams() && X.mode != EX_DM && !zombie_mode(); k++)
		if (team_count(server, k) < team_count(server, b->team)) b->team = k;
	if (zombie_mode())
		b->team = extras_join_team(NULL, 0);   // (a survivor before the first zombies, a zombie after)
	b->weapon = pick_weapon(server);
	b->skill  = X.skill + (int) ((frand(server) * 2 - 1) * 15);
	if (b->skill < 1) b->skill = 1;
	if (b->skill > 100) b->skill = 100;
	if (own_colors())
		player_color[id] = 0x1000000 | (((int) (frand(server) * 0xFFFFFF)) | 0x303030);

	player_t*  p       = spadesx_calloc(1, sizeof(player_t));
	vector3f_t empty   = {0, 0, 0};
	vector3f_t forward = {1, 0, 0};
	vector3f_t height  = {0, 0, 1};
	vector3f_t strafe  = {0, 1, 0};
	init_player(server, p, 0, 0, empty, forward, strafe, height);
	p->id   = id;
	p->peer = NULL;
	p->hp   = 100;
	server->protocol.num_players++;
	HASH_ADD(hh, server->players, id, sizeof(uint8_t), p);
	HASH_SORT(server->players, player_sort);
	bot_enter(server, p, b);
	if (own_colors())
		TELL_ALL(server, "C %d %06x", id, player_color[id] & 0xFFFFFF);
	LOG_INFO("Bot %s (#%d) joined team %d, skill %d", b->name, id, b->team, b->skill);
}

static void bot_remove(server_t* server, player_t* p)
{
	bots[p->id].used = 0;
	bp_cancel(p->id);
	send_player_left(server, p);
	if (p->team < 2)
		server->protocol.num_team_users[p->team]--;
	server->protocol.num_players--;
	HASH_DEL(server->players, p);
	HASH_SORT(server->players, player_sort);
	free(p);
}

int extras_is_bot(player_t* p) { return p && !p->peer && bots[p->id].used; }

// teams 0..teams-1 and spectator (3 and 4 team games use teams 2 and 3)
int extras_team_ok(int team) { return team == TEAM_SPECTATOR || (team >= 0 && team < extras_teams()); }

static int bot_count(server_t* server)
{
	int n = 0;
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	if (extras_is_bot(p)) n++;
	return n;
}

static void zombie_reset(void);
// after a round: SpadesX resets every player (names and teams too); the bots come straight back
void extras_after_reset(server_t* server)
{
	if (!X.round_over_at)   // (a round won in SpadesX itself: two-team Capture the flag's last capture)
		round_counted();
	memset(X.team_score, 0, sizeof X.team_score);
	X.round_start   = get_nanos();
	if (extras_no_objectives()) {   // (SpadesX put its intel and tents back: out of the way again)
		vector3f_t away = {0.5F, 0.5F, 0.5F};
		for (int k = 0; k < 2; k++) server->protocol.gamemode.intel[k] = server->protocol.gamemode.base[k] = away;
	}
	mctf_reset(server, mctf_mode());
	X.round_over_at = 0;
	X.minutes_told  = 0;
	memset(zombie_deaths, 0, sizeof zombie_deaths);
	memset(flying, 0, sizeof flying);
	if (zombie_mode())
		zombie_reset();
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	{
		if (!extras_is_bot(p))
			continue;
		p->peer = NULL;
		bots[p->id].weapon = pick_weapon(server);   // (a new round: perhaps another gun)
		bot_enter(server, p, &bots[p->id]);
	}
}

static uint32_t test_ghost;   // (tests: players the bots leave alone)
static int      test_debug;   // (tests: each path a bot gets, in the log)
static int enemy(player_t* a, player_t* b)
{
	if (a == b || b->team == TEAM_SPECTATOR || !b->alive || b->state != STATE_READY)
		return 0;
	if (test_ghost & (1u << (b->id & 31)))
		return 0;
	if (X.mode == EX_CREATIVE)
		return 0;
	return X.mode == EX_DM || a->team != b->team;   // (bots never shoot their own team, friendly fire or not)
}

static int bot_damage(int weapon, int part)   // part: 0 torso, 1 head, 2 limbs
{
	static const int T[3][3] = {{49, 100, 33}, {29, 75, 18}, {27, 37, 16}};   // rifle, smg, shotgun
	static const int V052[3] = {40, 100, 25};   // (the 0.52 rules' rifle)
	if (extras_v052_rule(V052_DAMAGE) && weapon == WEAPON_RIFLE) return V052[part];
	return T[weapon < 3 ? weapon : 0][part];
}

static int can_uncrouch(server_t* server, player_t* p);
// (back: backing away, as survivors do from a zombie)
static void set_input_back(server_t* server, player_t* p, int fwd, int back, int left, int right, int jump, int crouch, int sprint)
{
	if (!crouch && bots[p->id].crouched && !can_uncrouch(server, p))
		crouch = 1;   // (no room to stand up: the key stays down, as a player's would)
	if (crouch) sprint = 0;
	if (extras_v052_rule(V052_NO_SPRINT)) sprint = 0;   // (Beta 0.52 had no sprint)
	p->move_forward   = fwd;
	p->move_backwards = back && !fwd;
	p->move_left      = left;
	p->move_right     = right;
	p->jumping        = jump && !p->airborne;
	p->crouching      = crouch;
	p->sneaking       = 0;
	p->sprinting      = sprint;
	uint8_t in = fwd | (p->move_backwards << 1) | (left << 2) | (right << 3) | (p->jumping << 4) | (crouch << 5) | (sprint << 7);
	// (sent again every second too: a client that joined later has not seen the last change, and
	// without the keys it shows a bot gliding along with its legs still)
	bot_t* b = &bots[p->id];
	if (in != p->input || b->input_t <= 0) {
		p->input   = in;
		b->input_t = 1.0F;
		send_input_data(server, p);
	}
}
static void set_input(server_t* server, player_t* p, int fwd, int left, int right, int jump, int crouch, int sprint)
{
	set_input_back(server, p, fwd, 0, left, right, jump, crouch, sprint);
}

static void face(player_t* p, bot_t* b)
{
	vector3f_t o = {cosf(b->yaw) * cosf(b->pitch), sinf(b->yaw) * cosf(b->pitch), sinf(b->pitch)};
	p->movement.forward_orientation = o;
}

static float angle_to(float from, float to)
{
	float d = fmodf(to - from + 3.14159265F, 6.2831853F);
	if (d < 0) d += 6.2831853F;
	return d - 3.14159265F;
}

// a hit the server counted, to everyone ("H attacker victim part"): their game shows the blood and
// plays the hit sound then, not when its own guess says so (web_ext_message)
void extras_hit_notify(server_t* server, player_t* attacker, player_t* victim, int part)
{
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	if (p->peer && is_past_join_screen(p)) tell(p, "H %d %d %d", attacker->id, victim->id, part);
}

static void bot_shoot(server_t* server, player_t* p, bot_t* b, player_t* e, float dist)
{
	if (p->weapon_clip == 0) {
		if (!b->reload_t) {
			b->reload_t = (p->weapon == WEAPON_SHOTGUN ? 3.0F : 2.5F) / extras_boost(p);
			send_weapon_reload(server, p, 1, p->default_clip, p->weapon_reserve);
		}
		return;
	}
	if (b->fire_t > 0)
		return;
	float sk  = b->skill / 100.0F;
	b->fire_t = get_player_weapon_delay_nano(p) / 1e9F;
	// a person does not hold the trigger with perfect rhythm: weaker bots pause between shots,
	// and SMGs fire in bursts of a few rounds
	b->fire_t += (1.0F - sk) * 0.35F * frand(server) / extras_boost(p);
	if (p->weapon == WEAPON_SMG && --b->burst <= 0) {
		b->burst = 3 + (int) (frand(server) * (2 + sk * 4));
		b->fire_t += 0.25F + (1.0F - sk) * 0.5F + frand(server) * 0.2F;
	}
	if (!b->firing) {
		b->firing = 1;
		send_weapon_input(server, p, 1);
	}
	p->weapon_clip--;
	float range = p->weapon == WEAPON_SHOTGUN ? 30.0F : p->weapon == WEAPON_SMG ? 70.0F : 110.0F;
	float speed = sqrtf(e->movement.velocity.x * e->movement.velocity.x + e->movement.velocity.y * e->movement.velocity.y);
	// aim settles in over the first second or two on a target (sooner for skilled bots), so the
	// first shots after it spots someone mostly miss
	float settle = fminf(1.0F, 0.25F + b->track_t * (0.35F + sk * 0.5F));
	float hit    = (sk * sk * 0.5F + sk * 0.5F) * (1.1F - dist / range) * settle - speed * 0.6F + 0.03F;
	if (p->weapon == WEAPON_SHOTGUN && dist < 12) hit += 0.25F * settle;
	if (frand(server) > hit)
		return;
	// a hit needs a clear line from the bot's eye to the target's head or chest now (targets are
	// picked a quarter second apart: one that had just gone behind a wall or a trench edge was
	// still hit through it)
	{
		vector3f_t s0 = p->movement.position, t0 = e->movement.position;
		if (!physics_can_see(server, s0.x, s0.y, s0.z, t0.x, t0.y, t0.z) &&
			!physics_can_see(server, s0.x, s0.y, s0.z, t0.x, t0.y, t0.z + 1.0F))
			return;
	}
	float r    = frand(server);
	int   part = r < (0.02F + sk * 0.2F) * settle ? 1 : r < 0.7F ? 0 : 2;
	extras_hit_notify(server, p, e, part);   // (0 torso, 1 head, 2 limbs: the protocol's hit types)
	if (p->weapon == WEAPON_RIFLE && part == 1)
		send_kill_action_packet(server, p, e, 1, 5, 0);
	else
		send_set_hp(server, p, e, bot_damage(p->weapon, part), 1, part == 1, 5, 0, p->movement.position);
}

#define EYE_STAND 2.25F   // (the eye over the feet: standing, crouched; see bot movement below)
#define EYE_CROUCH 1.35F
// Babel's platform (SpadesX's gamemode_block_checks: x 206..306, y 240..272 at z = 1; the intel at the
// middle). Nobody can build or dig at z = 0..2 there, nor at z = 1 in the ring round it, so a stair
// ends next to it at z = 2 and the platform is stepped onto.
#define BABEL_X0 206
#define BABEL_X1 306
#define BABEL_Y0 240
#define BABEL_Y1 272
static int on_babel_platform(player_t* p, bot_t* b)
{
	vector3f_t pos  = p->movement.position;
	float      feet = pos.z + (b->crouched ? EYE_CROUCH : EYE_STAND);
	return feet < 2.5F && pos.x >= BABEL_X0 - 1 && pos.x < BABEL_X1 + 2 && pos.y >= BABEL_Y0 - 1 && pos.y < BABEL_Y1 + 2;
}
// Babel's tower top, its edge nearest home h (all of a team build and climb one stair): b->goal.
// 0: the map is too small for the tower
static int babel_edge(server_t* server, vector3f_t h, bot_t* b)
{
	if (server->s_map.map.size_x <= BABEL_X1 + 2 || server->s_map.map.size_y <= BABEL_Y1 + 2)
		return 0;
	float ox = h.x < BABEL_X0 ? BABEL_X0 - h.x : h.x > BABEL_X1 ? h.x - BABEL_X1 : 0;
	float oy = h.y < BABEL_Y0 ? BABEL_Y0 - h.y : h.y > BABEL_Y1 ? h.y - BABEL_Y1 : 0;
	float cx = fminf(fmaxf(h.x, BABEL_X0 + 2), BABEL_X1 - 2), cy = fminf(fmaxf(h.y, BABEL_Y0 + 2), BABEL_Y1 - 2);
	if (ox >= oy) { b->goal.x = h.x < BABEL_X0 ? BABEL_X0 : BABEL_X1; b->goal.y = cy; }
	else { b->goal.x = cx; b->goal.y = h.y < BABEL_Y0 ? BABEL_Y0 : BABEL_Y1; }
	b->goal.z = 1;
	b->goal_g = 1;
	return 1;
}
// the intel game's goal (Capture the flag and Babel, two teams): 1 the intel, 2 home with it, 3 home
// for blocks, 4 Babel's platform (its edge nearest home: all of a team build and climb one stair);
// 0 none (somebody has the intel). Sets b->goal and b->goal_g.
static int intel_goal(server_t* server, player_t* p, bot_t* b)
{
	int foe = 1 - p->team;
	b->goal_g = -1;
	if (p->has_intel) {
		b->goal   = server->protocol.gamemode.base[p->team];
		b->goal_g = (int) b->goal.z;
		return 2;
	}
	if (b->need_blocks && extras_allow(p, ALLOW_BLOCKS)) {
		b->goal   = server->protocol.gamemode.base[p->team];
		b->goal_g = (int) b->goal.z;
		return 3;
	}
	if (server->protocol.gamemode.intel_held[foe] || (X.mode == EX_BABEL && server->protocol.gamemode.intel_held[p->team]))
		return 0;
	b->goal   = server->protocol.gamemode.intel[foe];
	b->goal_g = (int) b->goal.z;
	if (X.mode == EX_BABEL && !on_babel_platform(p, b) && babel_edge(server, server->protocol.gamemode.base[p->team], b))
		return 4;
	return 1;
}

static void zombie_goal(server_t* server, player_t* p, bot_t* b);
static void bot_goal(server_t* server, player_t* p, bot_t* b)
{
	b->exact    = 0;
	b->approach = 0;
	b->goal_g   = -1;
	if (zombie_mode()) {
		zombie_goal(server, p, b);
		return;
	}
	mapvxl_t* map = &server->s_map.map;
	int       foe = p->team < 2 ? 1 - p->team : 0;
	if (extras_teams() > 2 && p->team < 4) {
		// 3 and 4 teams: the intel game, or another team's area
		int k = mctf_goal(server, p, &b->goal);
		if (k && mctf_babel()) {   // (Babel: up the tower for the flag, home with it, after its carrier)
			if (k == 1 && !on_babel_platform(p, b) && babel_edge(server, mctf_base(p->team), b)) {
				b->approach = 1;
				return;
			}
			if (k <= 2) {
				b->goal_g = (int) b->goal.z;
				return;
			}
		}
		if (!k) {
			int other = (p->team + 1 + (int) (frand(server) * (extras_teams() - 1))) % extras_teams();
			quad3d_t* s = server->protocol.spawns + other;
			b->goal.x  = s->from.x + frand(server) * (s->to.x - s->from.x);
			b->goal.y  = s->from.y + frand(server) * (s->to.y - s->from.y);
		}
		player_t *q, *t, *pick = NULL;
		int       n = 0;
		if (!mctf_on()) {   // (Team deathmatch: often a player to hunt)
			HASH_ITER(hh, server->players, q, t)
			if (enemy(p, q) && frand(server) * ++n < 1.0F) pick = q;
			if (pick && frand(server) < 0.6F) b->goal = pick->movement.position;
		}
	} else if ((X.mode == EX_CTF || X.mode == EX_BABEL) && p->team < 2 && b->detour_t > 0) {
		b->goal.x = fminf(fmaxf(p->movement.position.x + (frand(server) - 0.5F) * 50, 8), map->size_x - 8);
		b->goal.y = fminf(fmaxf(p->movement.position.y + (frand(server) - 0.5F) * 50, 8), map->size_y - 8);
		b->think_t = b->detour_t;
		return;
	} else if ((X.mode == EX_CTF || X.mode == EX_BABEL) && p->team < 2) {
		int k = intel_goal(server, p, b);
		if (k) {
			if (k == 4) b->approach = 1;
			else b->exact = (uint8_t) k;
			return;   // (exactly there: no wandering about it)
		}
		// a teammate has it: go with the carrier (or, now and then, hunt); Babel: the enemy has the
		// one intel: after the carrier
		player_t *q, *t, *carrier = NULL, *pick = NULL, *thief = NULL;
		int       n = 0;
		HASH_ITER(hh, server->players, q, t)
		{
			if (q != p && q->team == p->team && q->has_intel) carrier = q;
			if (enemy(p, q) && q->has_intel) thief = q;
			if (enemy(p, q) && frand(server) * ++n < 1.0F) pick = q;
		}
		if (thief && frand(server) < 0.8F) pick = thief;
		b->goal = carrier && frand(server) < 0.7F ? carrier->movement.position : pick ? pick->movement.position : server->protocol.gamemode.base[p->team];
	} else {
		// another player to hunt, or somewhere on the far side
		player_t *q, *t, *pick = NULL;
		int       n = 0;
		HASH_ITER(hh, server->players, q, t)
		if (enemy(p, q) && frand(server) * ++n < 1.0F) pick = q;
		if (pick) {
			b->goal = pick->movement.position;
		} else {
			quad3d_t* s = server->protocol.spawns + (p->team < 2 ? foe : 0);
			b->goal.x  = s->from.x + frand(server) * (s->to.x - s->from.x);
			b->goal.y  = s->from.y + frand(server) * (s->to.y - s->from.y);
			if (X.mode == EX_CREATIVE || X.mode == EX_DM) {
				b->goal.x = 32 + frand(server) * (map->size_x - 64);
				b->goal.y = 32 + frand(server) * (map->size_y - 64);
			}
		}
	}
	b->goal.x += (frand(server) - 0.5F) * 8;
	b->goal.y += (frand(server) - 0.5F) * 8;
}

// ---- bot movement: walking on the voxels directly (z grows downwards; the eye is 2.25 above the
// feet, 1.35 crouched). As the clients' physics (SpadesX's Physics.c is the same): the body is 2.7
// tall standing and 1.8 crouched (three and two blocks of room), one block is climbed by walking
// into it (standing, not sprinting, not looking steeply down; in the air too), the 0.36 jump lifts
// the feet about 1.68 blocks, and gravity pulls when nothing is under.
static int solid_at(mapvxl_t* m, int x, int y, int z)
{
	if (x < 0 || y < 0 || x >= m->size_x || y >= m->size_y) return 1;
	if (z < 0) return 0;
	if (z >= m->size_z) return 1;
	return mapvxl_is_solid(m, x, y, z);
}
// the ground a body hgt blocks tall (3 standing, 2 crouched) with its feet at feet_z would stand on
// at (x, y), or -1 if it cannot be there: the first solid block at or below the feet (with climb, up
// to a block above them) with hgt free blocks above it, and nothing in the body's way meanwhile. The
// bottom layer is the water: in it the feet go a block lower (at size_z), where the clients' physics
// puts a wading player (it lets the body into the water layer), and from there a climb may take two
// blocks, back onto land just above the water.
static int ground_at(mapvxl_t* m, float x, float y, float feet_z, int hgt, int climb)
{
	int fx = (int) floorf(x), fy = (int) floorf(y);
	int start = (int) ceilf(feet_z - 0.01F);
	if (climb) start -= feet_z > m->size_z - 0.5F ? 2 : 1;
	if (start < 1) start = 1;   // (z = 1 is the highest ground: Babel's platform, the head above the map)
	for (int z = (int) floorf(feet_z - hgt + 0.02F); z < start; z++)
		if (solid_at(m, fx, fy, z)) return -1;   // (in the body's way)
	for (int z = start; z < m->size_z; z++) {
		if (!solid_at(m, fx, fy, z)) continue;
		for (int k = 1; k <= hgt; k++)
			if (solid_at(m, fx, fy, z - k)) return -1;   // a wall, or no headroom
		return z == m->size_z - 1 ? m->size_z : z;
	}
	return m->size_z;
}
// the body is 0.9 wide, as in the clients' physics (Physics.c: 0.45 each way): its four corners must find
// ground no higher than one step. (A narrower body than theirs walked off ledges and past walls where
// the clients' prediction of it stayed up or climbed: they saw it jitter and fall at every update.)
#define BODY_R 0.45F
static int ground_box(mapvxl_t* m, float x, float y, float feet_z, int hgt, int climb)
{
	int g = 1 << 30;
	for (int k = 0; k < 4; k++) {
		int z = ground_at(m, x + ((k & 1) ? BODY_R : -BODY_R), y + ((k & 2) ? BODY_R : -BODY_R), feet_z, hgt, climb);
		if (z < 0) return -1;
		if (z < g) g = z;   // (the highest corner carries the body)
	}
	return g;
}
// the body's four corners free at height z
static int body_clear(mapvxl_t* m, float x, float y, float z)
{
	for (int k = 0; k < 4; k++)
		if (solid_at(m, (int) floorf(x + ((k & 1) ? BODY_R : -BODY_R)), (int) floorf(y + ((k & 2) ? BODY_R : -BODY_R)), (int) floorf(z)))
			return 0;
	return 1;
}
// room to stand up (as the clients' player_uncrouch: in the air the feet go down, else the head up)
static int can_uncrouch(server_t* server, player_t* p)
{
	mapvxl_t*  m = &server->s_map.map;
	vector3f_t e = p->movement.position;
	if (p->airborne && body_clear(m, e.x, e.y, e.z + EYE_STAND - 0.01F)) return 1;
	return body_clear(m, e.x, e.y, e.z - 1.35F);
}
// Bots move with the same physics the game's clients use to predict every player (acceleration,
// ground and water friction, gravity, the jump), so what a client predicts between position
// updates matches where the bot really goes: no snapping back (jitter), and the legs move with it.
// The feet rest a hair above the ground block, where the clients' own physics leaves a standing
// player. Exactly on it, a client's collision test finds the feet inside the ground, blocks every
// step, and the bot stands still between position updates and hops at each one (jitter).
#define FEET_GAP 0.004F
static void bot_move(server_t* server, player_t* p, bot_t* b, float dt)
{
	mapvxl_t* m = &server->s_map.map;
	// crouching on the ground lowers the eye (the feet stay); in the air it lifts the feet (the eye
	// stays), as in the clients; standing up needs room (set_input keeps the key down without it)
	if (p->crouching && !b->crouched) {
		if (!p->airborne) p->movement.position.z += EYE_STAND - EYE_CROUCH;
		b->crouched = 1;
	} else if (!p->crouching && b->crouched) {
		vector3f_t e = p->movement.position;
		if (p->airborne && body_clear(m, e.x, e.y, e.z + EYE_STAND - 0.01F)) {
			b->crouched = 0;
		} else if (body_clear(m, e.x, e.y, e.z - 1.35F)) {
			p->movement.position.z -= EYE_STAND - EYE_CROUCH;
			b->crouched = 0;
		}
	}
	if (b->crouched) b->st_crouch += dt;
	float eye   = b->crouched ? EYE_CROUCH : EYE_STAND;
	int   hgt   = b->crouched ? 2 : 3;
	int   climb = !b->crouched && !p->sprinting && p->movement.forward_orientation.z < 0.5F;
	float feet  = p->movement.position.z + eye + FEET_GAP;
	if (fabsf(feet - roundf(feet)) < 0.002F) feet = roundf(feet);   // (on the ground: exactly)
	// acceleration, as in the client: v += dir * f each tick; friction v /= (1 + k dt)
	float f = dt;
	if (p->airborne) f *= 0.1F;
	else if (b->crouched) f *= 0.3F;
	else if (p->sprinting) f *= 1.3F;
	f *= extras_boost(p);   // (the Last Man Standing bonus)
	if ((p->move_forward || p->move_backwards) && (p->move_left || p->move_right)) f *= 0.70710678F;
	vector3f_t o  = p->movement.forward_orientation;   // (looking down slows a player too)
	float      sl = sqrtf(o.x * o.x + o.y * o.y);
	float      sx = sl > 0.001F ? o.y / sl : 0, sy = sl > 0.001F ? -o.x / sl : 0;   // to the left
	if (p->move_forward) { b->hv[0] += o.x * f; b->hv[1] += o.y * f; }
	else if (p->move_backwards) { b->hv[0] -= o.x * f; b->hv[1] -= o.y * f; }
	if (p->move_left) { b->hv[0] += sx * f; b->hv[1] += sy * f; }
	else if (p->move_right) { b->hv[0] -= sx * f; b->hv[1] -= sy * f; }
	float fr = p->wade ? dt * 6.0F + 1 : !p->airborne ? dt * 4.0F + 1 : 1;
	b->hv[0] /= fr;
	b->hv[1] /= fr;
	float mx = b->hv[0] * dt * 32.0F, my = b->hv[1] * dt * 32.0F;
	float len = sqrtf(mx * mx + my * my);
	b->moved_ok = 0;
	if (len > 0.0001F) {
		// straight on if it can, else slide off to one side (the side that worked last first)
		static const float TURN[] = {0, 0.7F, -0.7F, 1.4F, -1.4F, 2.0F, -2.0F};
		float base = atan2f(my, mx);
		for (int k = 0; k < 7 && !b->moved_ok; k++) {
			float a  = base + TURN[k] * (b->side ? b->side : 1);
			float nx = p->movement.position.x + cosf(a) * len;
			float ny = p->movement.position.y + sinf(a) * len;
			int   g  = ground_box(m, nx, ny, feet, hgt, climb);
			// (and never off an edge higher than its paths drop, four blocks: a slide round a corner
			// or a strafe in a fight walked bots off floating islands into the sea below)
			if (g >= 0 && g >= feet - (feet > m->size_z - 0.5F ? 2.01F : 1.01F) && (g - feet <= BP_MAX_DROP + 0.5F || b->leap)) {
				p->movement.position.x = nx;
				p->movement.position.y = ny;
				b->moved_ok            = 1;
				if (g < feet) {   // (stepped up: half the speed, as a client's climb)
					feet = g;
					b->hv[0] *= 0.5F;
					b->hv[1] *= 0.5F;
					if (b->vz < 0) b->vz = 0;   // (a climb in the air ends the jump there)
				}
				if (k >= 3) b->side = TURN[k] > 0 ? (b->side ? b->side : 1) : -(b->side ? b->side : 1);
				if (k) {   // (sliding along: the speed goes the way it went)
					float v = sqrtf(b->hv[0] * b->hv[0] + b->hv[1] * b->hv[1]) * (k >= 3 ? 0.5F : 0.85F);
					b->hv[0] = cosf(a) * v;
					b->hv[1] = sinf(a) * v;
				}
			}
		}
		if (!b->moved_ok) b->hv[0] = b->hv[1] = 0;   // (walked into a wall)
	}
	// jump, gravity (blocks a second, down; the client's 0.36 jump and drag)
	if (p->jumping && !p->airborne) {
		b->vz      = -0.36F * 32.0F;
		p->jumping = 0;
	}
	int under = ground_box(m, p->movement.position.x, p->movement.position.y, feet, hgt, 1);
	if (under < 0) {
		// stuck in the ground (a spawn, a block built on it, low leaves): climb out a block at a time;
		// first down onto the floor (a jump in a room just three blocks high wedges the head in the roof)
		for (float down = ceilf(feet - 0.01F); down <= feet + 1.0F && under < 0; down += 1.0F) {
			if (down <= feet) continue;
			under = ground_box(m, p->movement.position.x, p->movement.position.y, down, hgt, 0);
			if (under >= 0) { feet = down; b->vz = 0; }
		}
		for (int k = 1; k <= 6 && under < 0; k++) {
			under = ground_box(m, p->movement.position.x, p->movement.position.y, feet - k, hgt, 1);
			if (under >= 0) feet = feet - k;
		}
		if (under < 0) under = (int) feet;
	}
	if (feet < under || b->vz < 0) {
		// (the head meets a roof: the jump stops there, as a client's does)
		if (b->vz < 0 && !body_clear(m, p->movement.position.x, p->movement.position.y, feet - hgt * 0.9F - 0.05F)) b->vz = 0;
		b->vz = (b->vz + 32.0F * dt) / (1 + dt);
		feet += b->vz * dt;
		if (b->vz > 0 && feet >= under) {
			if (b->vz > 0.24F * 32.0F) {   // (landing from a fall slows a player down, as in the client)
				b->hv[0] *= 0.5F;
				b->hv[1] *= 0.5F;
			}
			feet = under;
			b->vz = 0;
		}
		if (feet < 1) { feet = 1; b->vz = 0; }
	} else {
		feet = under;
		b->vz = 0;
	}
	// building up (a path's pillar, or out of a pit): at the top of the jump a block goes under the
	// feet, and the bot stands on it
	if (b->pillar && b->vz >= 0 && feet <= under - 1.05F && extras_allow(p, ALLOW_BLOCKS) && p->blocks > 0 && under - 1 >= 1) {
		uint32_t   X_ = (uint32_t) p->movement.position.x, Y_ = (uint32_t) p->movement.position.y, Z_ = (uint32_t) (under - 1);
		vector3i_t vb = {X_, Y_, Z_};
		vector3f_t vf = {(float) X_, (float) Y_, (float) Z_};
		uint8_t    item = p->item;
		p->item = TOOL_BLOCK;
		handle_block_action(server, p, 0, vb, vf, p->movement.position, X_, Y_, Z_);
		p->item = item;
		if (solid_at(m, X_, Y_, Z_)) {
			b->st_build++;
			under = Z_;
			if (X.mode == EX_CREATIVE) p->blocks = 50;
		}
		b->pillar = 0;
	}
	if (test_debug >= 2 && b->pillar && !p->airborne && b->vz == 0 && feet >= under)
		LOG_INFO("pillar #%d missed at %.2f,%.2f, ground %d", p->id, p->movement.position.x, p->movement.position.y, under);
	if (!p->airborne && b->vz == 0 && feet >= under) b->pillar = b->leap = 0;   // (landed)
	p->airborne = feet < under - 0.05F;
	p->wade     = feet >= m->size_z - 1 - 0.01F;
	p->movement.position.z = feet - eye - FEET_GAP;
	p->movement.eye_pos    = p->movement.position;
	p->movement.velocity.x = b->hv[0];
	p->movement.velocity.y = b->hv[1];
	p->movement.velocity.z = b->vz / 32.0F;
	p->movement.prev_legit_pos = p->movement.position;
}

// ---- following a path: the tools, and the spade and blocks through the server's own rules ----
static void bot_tool(server_t* server, player_t* p, int tool)
{
	tool = extras_tool(p, tool);   // (a zombie keeps its arms)
	if (p->item == tool) return;
	p->item = (uint8_t) tool;
	send_set_tool(server, p, (uint8_t) tool);
}
static int bot_can_dig(server_t* server, player_t* p, bot_t* b)
{
	return !b->nodig && extras_allow(p, ALLOW_SPADE) && p->can_build && server->global_ab;
}
static int bot_can_build(server_t* server, player_t* p)
{
	return (!is_zombie(p) || zombie_build()) && extras_allow(p, ALLOW_BLOCKS) && p->can_build && server->global_ab && (p->blocks > 0 || X.mode == EX_CREATIVE);
}
// the spade's long dig (three blocks, z-1..z+1), as a client's: the server checks the distance, the
// timing (a second between) and its block rules. 1 if a block went.
static int bot_dig3(server_t* server, player_t* p, bot_t* b, int x, int y, int z)
{
	mapvxl_t* m = &server->s_map.map;
	int before = solid_at(m, x, y, z - 1) + solid_at(m, x, y, z) + solid_at(m, x, y, z + 1);
	bot_tool(server, p, TOOL_SPADE);
	vector3i_t vb = {x, y, z};
	vector3f_t vf = {(float) x, (float) y, (float) z};
	b->firing = 1;
	send_weapon_input(server, p, 2);   // (the clients swing its spade)
	handle_block_action(server, p, BLOCKACTION_DESTROY_THREE, vb, vf, p->movement.position, x, y, z);
	int after = solid_at(m, x, y, z - 1) + solid_at(m, x, y, z) + solid_at(m, x, y, z + 1);
	if (after < before) b->st_dig++;
	return after < before;
}
// a block, as a client puts one: in the bot's colour (told once), next to another block
static int bot_place(server_t* server, player_t* p, bot_t* b, int x, int y, int z)
{
	mapvxl_t* m = &server->s_map.map;
	if (!b->color_set) {
		color_t c;
		c.raw = 0;
		c.r = (BP_BOT_RGB >> 16) & 255; c.g = (BP_BOT_RGB >> 8) & 255; c.b = BP_BOT_RGB & 255;
		p->tool_color = c;
		send_set_color(server, p, c);
		b->color_set = 1;
	}
	bot_tool(server, p, TOOL_BLOCK);
	vector3i_t vb = {x, y, z};
	vector3f_t vf = {(float) x, (float) y, (float) z};
	handle_block_action(server, p, BLOCKACTION_BUILD, vb, vf, p->movement.position, x, y, z);
	int ok = solid_at(m, x, y, z);
	if (ok) b->st_build++;
	if (X.mode == EX_CREATIVE) p->blocks = 50;
	return ok;
}

// ask botpath.c for a way to the goal (chase: a player, reached within arm's length)
static void bot_plan(server_t* server, player_t* p, bot_t* b, player_t* chase)
{
	mapvxl_t*  m   = &server->s_map.map;
	vector3f_t pos = p->movement.position;
	bp_query_t q;
	memset(&q, 0, sizeof q);
	b->since_plan = 0;
	// (a chase looks again soon, and at once if the hunted moves; but a search that found no way
	// waits longer: it would only run to its limit again)
	b->path_t = chase && (b->path_reached || b->path_n == 0) ? 1.2F + frand(server) * 0.6F : 2.5F + frand(server) * 1.5F;
	if (!bp_start(server, pos.x, pos.y, pos.z + (b->crouched ? EYE_CROUCH : EYE_STAND) + FEET_GAP, &q.x, &q.y, &q.g)) {
		b->path_n = b->path_i = 0;   // (in the air over nothing yet: when it lands)
		b->path_t = 0.3F;
		return;
	}
	q.gx = (int) b->goal.x;
	q.gy = (int) b->goal.y;
	q.gg = -1;
	if (chase) {
		vector3f_t c  = chase->movement.position;
		int        ch = extras_is_bot(chase) ? bots[chase->id].crouched : chase->crouching;
		float      cf = c.z + (ch ? EYE_CROUCH : EYE_STAND);
		int        cx, cy, cg;
		if (bp_start(server, c.x, c.y, cf, &cx, &cy, &cg)) {
			q.gx = cx; q.gy = cy; q.gg = cg;
		} else {
			q.gx = (int) c.x; q.gy = (int) c.y;
			q.gg = (int) floorf(cf + 0.5F);
			if (q.gg >= m->size_z) q.gg = m->size_z - 1;
			if (q.gg < 3) q.gg = 3;
		}
		q.near = 1;
	}
	if (!chase && (b->exact || b->approach) && b->goal_g >= 0) {   // (the intel, a tent, Babel's platform: at its height)
		q.gg = b->goal_g < 1 ? 1 : b->goal_g >= m->size_z ? m->size_z - 1 : b->goal_g;
	}
	if (q.gx < 1) q.gx = 1; if (q.gy < 1) q.gy = 1;
	if (q.gx > m->size_x - 2) q.gx = m->size_x - 2; if (q.gy > m->size_y - 2) q.gy = m->size_y - 2;
	// an objective may need building up or digging in: a second search does (botpath.h); once it was
	// needed for this goal, at once
	if (chase || b->exact || b->approach) {
		vector3f_t g    = chase ? chase->movement.position : b->goal;
		float      same = (g.x - b->obj_x) * (g.x - b->obj_x) + (g.y - b->obj_y) * (g.y - b->obj_y);
		q.objective     = b->obj && same < (chase ? 36.0F : 9.0F) ? 2 : 1;
		q.walk_first    = !is_zombie(p);   // (a zombie's spade is its way: it digs in its first search too)
	}
	q.can_dig    = bot_can_dig(server, p, b);
	q.dig_cost   = is_zombie(p) ? 70 : X.mode == EX_CREATIVE ? 90 : 160;   // (a zombie's spade is its way)
	q.can_build  = bot_can_build(server, p);
	q.blocks     = X.mode == EX_CREATIVE ? 50 : p->blocks;
	q.build_cost = 60;
	q.undermine  = chase && q.can_dig && extras_block_physics() && b->undermine_t <= 0;
	q.cap        = 1500 + b->skill * 35;
	q.ag         = -1;
	q.partial_build = b->approach || chase;   // (Babel's stairs, a zombie's: others finish them, or it lives again)
	if (b->avoid_t > 0) { q.ax = b->fail_x; q.ay = b->fail_y; q.ag = b->fail_g; }   // (more thought for skilled bots: about 3000 places on Normal, 5000 on Expert)
	b->plan_goal = chase ? chase->movement.position : b->goal;
	b->st_plan++;
	bp_request(p->id, &q);
}

static bp_path_t path_tmp;
// on along the path from the walked step nearest the bot at its level (among the next 12): after a
// search it went on meanwhile, after a fall it landed further on. -1: none near
static int path_sync(bot_t* b, vector3f_t pos, int cg)
{
	float best = 1e9F;
	int   near = -1;
	for (int i = b->path_i; i < b->path_n && i < b->path_i + 12; i++) {
		bp_step_t* st = &b->path[i];
		if (st->type > BP_CROUCH) break;
		if (abs(st->g - cg) > 1) continue;   // (steps on another level: it dropped off an edge meanwhile)
		float d = (st->x + 0.5F - pos.x) * (st->x + 0.5F - pos.x) + (st->y + 0.5F - pos.y) * (st->y + 0.5F - pos.y);
		if (d < best) { best = d; near = i; }
	}
	if (near >= 0) b->path_i = near + 1 < b->path_n && b->path[near + 1].type <= BP_CROUCH ? near + 1 : near;
	return near;
}
// can a body walk straight from here to (tx, ty)? Ground all the way, a block up at most and a few
// down (no gaps, walls or water): then a chase needs no path
static int line_walkable(mapvxl_t* m, float x, float y, float feet, float tx, float ty)
{
	float dx = tx - x, dy = ty - y, d = sqrtf(dx * dx + dy * dy);
	int   n  = (int) (d * 2.5F) + 1;
	for (int i = 1; i <= n; i++) {
		float px = x + dx * i / n, py = y + dy * i / n;
		int   g  = ground_box(m, px, py, feet, 3, 1);
		if (g < 0 || g >= m->size_z - 1 || g > feet + 3.0F) return 0;
		feet = (float) g;
	}
	return 1;
}
// seconds until a body in the air (feet, falling speed vz in blocks a second) comes down to land
static float air_time(float feet, float vz, float land)
{
	const float h = 0.01F;
	float       t = 0;
	while (t < 1.5F) {
		vz = (vz + 32.0F * h) / (1 + h);
		feet += vz * h;
		t += h;
		if (vz > 0 && feet >= land) break;
	}
	return t;
}
// Walk the path: each step's move at the right moment (a jump at the edge with a run-up, crouched
// under a low roof, the spade at a wall, a block underneath at the top of a jump), straight at a
// chased player once within reach, and out of trouble when it gets no nearer (a jump, a new path,
// the spade, backing off, at last somewhere else).
static void bot_travel(server_t* server, player_t* p, bot_t* b, float dt, float turn, player_t* chase)
{
	mapvxl_t*  m    = &server->s_map.map;
	vector3f_t pos  = p->movement.position;
	float      feet = pos.z + (b->crouched ? EYE_CROUCH : EYE_STAND) + FEET_GAP;
	int        cx = (int) floorf(pos.x), cy = (int) floorf(pos.y), cg = (int) floorf(feet + 0.5F);
	if (cg >= m->size_z) cg = m->size_z - 1;
	b->since_plan += dt;
	b->act_t -= dt;
	b->back_t -= dt;
	b->undermine_t -= dt;
	b->avoid_t -= dt;
	b->detour_t -= dt;
	if (bp_take(p->id, &path_tmp)) {
		memcpy(b->path, path_tmp.step, sizeof(bp_step_t) * (size_t) path_tmp.n);
		b->path_n       = path_tmp.n;
		b->path_reached = path_tmp.reached;
		b->from_x       = path_tmp.sx;
		b->from_y       = path_tmp.sy;
		b->from_g       = path_tmp.sg;
		b->st_expanded += path_tmp.expanded;
		b->path_i       = 0;
		b->obj          = (uint8_t) path_tmp.objective;
		b->obj_x        = b->plan_goal.x;
		b->obj_y        = b->plan_goal.y;
		if (path_tmp.objective) b->st_obj++;
		// out of blocks with the objective still out of reach: home for more (Capture the flag, Babel)
		if (!path_tmp.reached && path_tmp.objective && (b->exact == 1 || b->approach) && (p->blocks <= 4 || (path_tmp.short_blocks && path_tmp.n == 0)) &&
			extras_allow(p, ALLOW_BLOCKS) && X.mode != EX_CREATIVE && !b->need_blocks) {
			b->need_blocks = 1;
			b->restock_t   = 0;
			b->think_t     = 0;
		}
		// (it went on while the path was searched: on towards the step after the walked step
		// nearest it, so it never turns back to one behind it)
		int near = path_sync(b, pos, cg);
		if (near < 0 && abs(path_tmp.sg - cg) > 1 && !p->airborne)
			b->path_t = 0;   // (planned from a place it has left, up or down: a new one at once, not back to it)
		b->prog_i = -1;
		if (test_debug) {
			char t[72];
			int  k = 0;
			for (int i = 0; i < b->path_n && k < 70; i++) t[k++] = "WCJDPBU"[b->path[i].type < 7 ? b->path[i].type : 0];
			t[k] = 0;
			LOG_INFO("path #%d at %d,%d,%d (from %d,%d,%d) to %.0f,%.0f,%.0f: %d steps%s%s, %d places, %d blocks: %s", p->id, cx, cy, cg, path_tmp.sx, path_tmp.sy, path_tmp.sg, b->plan_goal.x, b->plan_goal.y,
					 b->plan_goal.z, b->path_n, b->path_reached ? "" : " (not there)", path_tmp.objective ? " (objective)" : "", path_tmp.expanded, p->blocks, t);
		}
	}
	if (b->was_air && !p->airborne && b->path_i < b->path_n) path_sync(b, pos, cg);   // (landed: on from where it came down)
	b->was_air = p->airborne;
	if (chase) b->goal = chase->movement.position;
	int due = b->path_t <= 0 || (b->path_i >= b->path_n && b->since_plan > 0.6F);
	if (chase && b->since_plan > 0.5F) {   // (the hunted moved on)
		float dx = chase->movement.position.x - b->plan_goal.x, dy = chase->movement.position.y - b->plan_goal.y;
		float dz = chase->movement.position.z - b->plan_goal.z;
		if (dx * dx + dy * dy + dz * dz > (b->path_reached ? 16.0F : 6.0F) && b->since_plan > 1.0F) due = 1;
	}
	b->path_t -= dt;
	if (due && !bp_pending(p->id)) bot_plan(server, p, b, chase);

	// the next step (steps on the flat are passed a little early, so it walks smoothly)
	bp_step_t* s = NULL;
	while (b->path_i < b->path_n) {
		s = &b->path[b->path_i];
		if (s->type == BP_UNDERMINE) break;
		bp_step_t* n2   = b->path_i + 1 < b->path_n ? &b->path[b->path_i + 1] : NULL;
		float      wx   = s->x + 0.5F - pos.x, wy = s->y + 0.5F - pos.y;
		int        easy = s->type == BP_WALK && n2 && n2->type == BP_WALK;   // (not a crouched step: under the low roof it must crouch first)
		// (a block to put down is only passed when it is there: a body standing on a corner can be over its column already)
		int built = (s->type != BP_BRIDGE && s->type != BP_PILLAR) || solid_at(m, s->x, s->y, s->g);
		// (and a walked step it is past already: nearer the step after it than this one is, on the flat;
		// turning back for a corner it cut was a stop, a turn and a jump)
		int past = 0;
		if (easy && abs(cg - s->g) <= 1 && abs(n2->g - s->g) <= 1) {
			float ax_ = n2->x + 0.5F - pos.x, ay_ = n2->y + 0.5F - pos.y;
			float sx_ = (float) (n2->x - s->x), sy_ = (float) (n2->y - s->y);
			past = ax_ * ax_ + ay_ * ay_ < sx_ * sx_ + sy_ * sy_ && wx * wx + wy * wy < 9.0F;
		}
		if ((cx == s->x && cy == s->y && cg == s->g && !p->airborne && built) || (easy && wx * wx + wy * wy < 0.8F && abs(cg - s->g) <= 1) || past) {
			b->path_i++;
			s = NULL;
			continue;
		}
		break;
	}
	if (s && (abs(s->x - cx) > 3 || abs(s->y - cy) > 3 || abs(s->g - cg) > 6) && b->path_t > 0.2F)
		b->path_t = 0.2F;   // (off its path: a fall, a push)

	float tx = b->goal.x, ty = b->goal.y, tz = -100;   // where to go (tz: a block to look at)
	int   fwd = 1, back = 0, jump = 0, crouch = 0, sprint = 0, acting = 0, special = 0, direct = 0;
	int   act = 0, ax = 0, ay = 0, az = 0;   // the action this tick: 1 dig, 2 place, 3 pillar
	// the place the step starts from (the one before it); the bot is about there (its middle may
	// be over the next column while a corner still stands on this one)
	int ox = b->path_i > 0 ? b->path[b->path_i - 1].x : b->from_x, oy = b->path_i > 0 ? b->path[b->path_i - 1].y : b->from_y;
	int og  = b->path_i > 0 ? b->path[b->path_i - 1].g : b->from_g;
	int at_o = s && fabsf(pos.x - ox - 0.5F) < 1.0F && fabsf(pos.y - oy - 0.5F) < 1.0F && abs(cg - og) <= 1;
	int adj  = at_o && abs(s->x - ox) + abs(s->y - oy) == 1;
	if (s) {
		tx = s->x + 0.5F;
		ty = s->y + 0.5F;
		switch (s->type) {
		case BP_DIG: {
			int d[3][3], n = bp_dig_needs(server, ox, oy, og, s->x, s->y, s->g, d);
			special = 1;
			if (adj && n < 0) {
				b->path_t = 0;   // (it cannot be dug after all: another way)
			} else if (adj && n > 0) {
				acting = 1; fwd = 0;
				act = 1; ax = d[0][0]; ay = d[0][1]; az = d[0][2];
			}
			break;
		}
		case BP_UNDERMINE:
			special = 1;
			if (adj) {
				int z = s->g - 2;
				if (solid_at(m, s->x, s->y, z - 1) || solid_at(m, s->x, s->y, z) || solid_at(m, s->x, s->y, z + 1)) {
					acting = 1; fwd = 0;
					act = 1; ax = s->x; ay = s->y; az = z;
				} else {   // (done: what stood on it fell, or it stands on more than that: climb then)
					b->undermine_t = 12.0F;
					b->path_n = b->path_i = 0;
					b->path_t = 0;
				}
			}
			break;
		case BP_PILLAR:
			special = 1;
			if (cx == s->x && cy == s->y && cg == s->g + 1) {
				acting = 1; fwd = 0;
				if (test_debug >= 2 && b->act_t <= 0)
					LOG_INFO("pillar #%d at %.2f,%.2f air %d can %d", p->id, pos.x, pos.y, p->airborne, bot_can_build(server, p));
				if (!p->airborne && b->act_t <= 0 && bot_can_build(server, p)) {
					// (in the middle of the column first: a corner over the next one would meet a lower
					// roof there and cut the jump short, under the height the block needs; it walks
					// there slowly rather than being put there, which the clients would see as a jump)
					float offx = pos.x - s->x - 0.5F, offy = pos.y - s->y - 0.5F;
					if (offx * offx + offy * offy > 0.01F) {
						fwd = 1;
						b->hv[0] *= 0.7F;
						b->hv[1] *= 0.7F;
					} else {
						b->hv[0] = b->hv[1] = 0;
						act = 3;
					}
				}
			}
			break;
		case BP_BRIDGE:
			special = 1;
			if (adj && og == s->g && !solid_at(m, s->x, s->y, s->g)) {
				acting = 1; fwd = 0;
				act = 2; ax = s->x; ay = s->y; az = s->g;
			}
			break;
		case BP_JUMP: {
			// up two: walk into the wall and jump (the climb in the air does the rest). Over a gap:
			// the take-off speed decides where it comes down (a player steers little in the air), so
			// it runs up to a speed that lands it on the far side and not past it (a narrow ledge
			// before another gap), backing off for a run-up when too slow
			int dx = (s->x > ox) - (s->x < ox), dy = (s->y > oy) - (s->y < oy);
			int L  = abs(s->x - ox) + abs(s->y - oy);
			if ((dx == 0) == (dy == 0)) break;
			special = 1;
			tx      = s->x + 0.5F;
			ty      = s->y + 0.5F;
			float edge  = dx > 0 ? ox + 1 - pos.x : dx < 0 ? pos.x - ox : dy > 0 ? oy + 1 - pos.y : pos.y - oy;   // (to the take-off column's far side)
			float speed = (b->hv[0] * dx + b->hv[1] * dy) * 32.0F;   // (along the line)
			int   up    = s->g < og - 1;
			int   more  = 0;   // (more ground at that height after the landing column, or a wall to stop it)
			while (more < 3) {
				int nx = s->x + dx * (more + 1), ny = s->y + dy * (more + 1);
				if (bp_fit(server, nx, ny, s->g)) { more++; continue; }
				if (solid_at(m, nx, ny, s->g - 1) || solid_at(m, nx, ny, s->g - 2)) more = 3;
				break;
			}
			if (!p->airborne && at_o) {
				int ahead = fabsf(angle_to(b->yaw, atan2f((float) dy, (float) dx))) < 0.35F;
				if (up) {
					if (ahead && edge < 0.6F) jump = 1;
				} else {
					float t    = air_time((float) og, -0.36F * 32.0F, (float) s->g);
					float e    = edge < 0.45F ? edge : 0.3F;
					float dmin = e + L - 1 + 0.0F, dmax = e + L + more - 0.1F;
					float want = fminf(9.0F, (dmin + 0.35F * (dmax - dmin)) / t);
					fwd    = speed < want + 0.3F;
					sprint = speed < want - 1.0F && want > 6.0F;
					if (b->back_t > 0 && edge > 1.3F) b->back_t = 0;   // (run-up enough)
					if (test_debug >= 2 && edge < 0.6F)
						LOG_INFO("jump #%d edge %.2f speed %.2f t %.2f d %.2f..%.2f ahead %d back %.2f fwd %d", p->id, edge, speed, t, dmin, dmax, ahead, b->back_t, fwd);
					if (ahead && edge < 0.45F && b->back_t <= 0) {
						if (speed * t >= dmin && speed * t <= dmax + 0.2F) jump = b->leap = 1;
						else if (speed * t < dmin) b->back_t = 0.7F;   // (too slow: a run-up first)
						else fwd = 0;   // (too fast: it slows at the edge, then runs up again)
					}
				}
				if (jump) b->st_jump++;
			} else if (p->airborne && b->leap) {
				// in the air: a little forward or back towards the landing's middle
				float u    = dx ? pos.x * dx : pos.y * dy;
				float aim  = (dx ? (s->x + 0.5F) * dx : (s->y + 0.5F) * dy) + 0.4F * more;
				float trem = air_time(feet, b->vz, (float) s->g);
				float need = (aim - u) / fmaxf(trem, 0.05F);
				fwd  = speed < need - 0.5F;
				back = speed > need + 0.5F;
				sprint = 0;
			} else if (p->airborne) {
				sprint = 0;
			}
			break;
		}
		case BP_CROUCH:
			crouch = 1;
			break;
		}
	}
	if (s && s->type == BP_WALK && s->g > og + BP_MAX_DROP && at_o && !p->airborne)
		b->leap = 1;   // (a big drop the path planned: off the edge it goes)
	if (bp_fit(server, cx, cy, cg) == 1) crouch = 1;   // (under a low roof now)
	// a chased player within reach: straight at them
	if (chase && !acting) {
		vector3f_t c  = chase->movement.position;
		float      dx = c.x - pos.x, dy = c.y - pos.y, dz = c.z - pos.z;
		float d2 = dx * dx + dy * dy;
		if ((d2 < 6.25F || (b->path_i >= b->path_n && b->path_reached) || (d2 < 400.0F && line_walkable(m, pos.x, pos.y, feet, c.x, c.y))) &&
			fabsf(dz) < 1.7F && physics_can_see(server, pos.x, pos.y, pos.z, c.x, c.y, c.z)) {
			tx = c.x; ty = c.y;
			fwd     = d2 > 0.8F;
			direct  = 1;
			special = 0;
			jump = back = crouch = 0;
			b->leap = 0;
		}
	}
	// sprint on the flat only: SpadesX does not climb a block while sprinting
	if (!special && !crouch && X.mode != EX_CREATIVE && b->prog_t < 0.5F && (!s || (s->type == BP_WALK && s->g >= cg))) {
		bp_step_t* n2 = s && b->path_i + 1 < b->path_n ? &b->path[b->path_i + 1] : NULL;
		int ax_ = (int) (pos.x + cosf(b->yaw) * 1.4F), ay_ = (int) (pos.y + sinf(b->yaw) * 1.4F), fz = (int) (feet - 0.5F);
		sprint = (!n2 || (n2->type == BP_WALK && n2->g >= s->g) || (n2->type == BP_JUMP && n2->g >= s->g - 1)) &&
				 !solid_at(m, ax_, ay_, fz) && !solid_at(m, ax_, ay_, fz - 1);
	}
	if (direct) {   // (running at the hunted: sprinting while there is no step just ahead)
		int ax_ = (int) (pos.x + cosf(b->yaw) * 1.4F), ay_ = (int) (pos.y + sinf(b->yaw) * 1.4F), fz = (int) (feet - 0.5F);
		float d2 = (tx - pos.x) * (tx - pos.x) + (ty - pos.y) * (ty - pos.y);
		sprint = X.mode != EX_CREATIVE && d2 > 9.0F && !solid_at(m, ax_, ay_, fz) && !solid_at(m, ax_, ay_, fz - 1);
		b->back_t = 0;
	}
	if (b->back_t > 0) { fwd = 0; back = 1; sprint = 0; jump = 0; }

	// getting nowhere?
	float dn = sqrtf((tx - pos.x) * (tx - pos.x) + (ty - pos.y) * (ty - pos.y)) + (s ? fabsf(feet - s->g) * 0.5F : 0);
	if (b->path_i != b->prog_i) { b->prog_i = b->path_i; b->prog_d = dn; b->prog_t = 0; b->unstick = 0; b->act_wait = 0; }
	else if (dn < b->prog_d - 0.25F) { b->prog_d = dn; b->prog_t = 0; b->unstick = 0; }
	else if (!acting && !direct && b->back_t <= 0) b->prog_t += dt;
	if (acting && (b->act_wait += dt) > 8.0F) {   // (a step that will not go: a block refused, a jump too low for a pillar)
		b->act_wait = 0;
		if (s && s->x == b->fail_x && s->y == b->fail_y && s->g == b->fail_g) {   // (again: round it next time)
			if (++b->fail_n >= 2) b->avoid_t = 20.0F;
		} else if (s) {
			b->fail_x = s->x; b->fail_y = s->y; b->fail_g = s->g;
			b->fail_n = 1;
		}
		b->path_n = b->path_i = 0;
		b->path_t = 0;
		b->back_t = 0.4F;
		b->st_unstick++;
	}
	// (a snag on an edge, a corner: a jump, when it faces where it goes and is held up; still turning
	// round to it is no snag, and a jump there was a needless thud)
	if (b->unstick == 0 && (b->prog_t > 1.5F || (b->prog_t > 0.7F && fabsf(angle_to(b->yaw, atan2f(ty - pos.y, tx - pos.x))) < 0.6F))) {
		b->unstick = 1;
		jump = 1;
	} else if (b->prog_t > 1.5F && b->unstick == 1) {
		// (the same step failed before, at once: a jump it keeps missing, a gap its body will not
		// pass; the next paths go round it, or build or dig past it)
		if (s && s->x == b->fail_x && s->y == b->fail_y && s->g == b->fail_g) {
			if (++b->fail_n >= 2) b->avoid_t = 20.0F;
		} else if (s) {
			b->fail_x = s->x; b->fail_y = s->y; b->fail_g = s->g;
			b->fail_n = 1;
		}
		if (test_debug >= 2) {
			int gr[8];
			static const int DX[8] = {1, -1, 0, 0, 1, 1, -1, -1}, DY[8] = {0, 0, 1, -1, 1, -1, 1, -1};
			for (int k = 0; k < 8; k++) gr[k] = ground_at(m, pos.x + DX[k], pos.y + DY[k], feet, b->crouched ? 2 : 3, 1);
			LOG_INFO("stuck #%d at %.2f,%.2f feet %.2f step %d/%d %c (%d,%d,%d) from (%d,%d,%d) in %d,%d,%d fwd %d back %d jump %d sprint %d crouch %d acting %d direct %d moved %d air %d hv %.3f,%.3f yaw %.2f pitch %.2f ground E%d W%d S%d N%d SE%d NE%d SW%d NW%d",
					 p->id, pos.x, pos.y, feet, b->path_i, b->path_n, s ? "WCJDPBU" [s->type < 7 ? s->type : 0] : '-', s ? s->x : -1, s ? s->y : -1, s ? s->g : -1, ox, oy, og, cx, cy, cg,
					 fwd, back, jump, sprint, crouch, acting, direct, b->moved_ok, p->airborne, b->hv[0], b->hv[1], b->yaw, b->pitch,
					 gr[0], gr[1], gr[2], gr[3], gr[4], gr[5], gr[6], gr[7]);
		}
		b->unstick = 2;
		b->path_t = 0;   // (a new path)
		b->st_unstick++;
	} else if (b->prog_t > 2.4F && b->unstick == 2) {
		b->unstick = 3;
		int fx = (int) floorf(pos.x + cosf(b->yaw)), fy = (int) floorf(pos.y + sinf(b->yaw));
		if (bot_can_dig(server, p, b) && (fx != cx || fy != cy) && bp_dig3_ok(server, fx, fy, cg - 2) &&
			(solid_at(m, fx, fy, cg - 1) || solid_at(m, fx, fy, cg - 2) || solid_at(m, fx, fy, cg - 3))) {
			act = 1; ax = fx; ay = fy; az = cg - 2;   // (what is in the way, with the spade)
			b->act_t = 0;
		} else {
			b->back_t = 0.5F;
		}
	} else if (b->prog_t > 3.4F && b->unstick == 3) {
		b->unstick = 4;
		b->back_t  = 0.4F;
		jump       = 1;
	} else if (b->prog_t > 4.5F && b->unstick == 4) {
		b->unstick = 5;
		if (b->path_n == 0 && !b->path_reached && bot_can_build(server, p)) {
			bot_tool(server, p, TOOL_BLOCK);   // (a pit with no way out: build up out of it)
			jump      = 1;
			b->pillar = 1;
		}
	} else if (b->prog_t > 6.0F) {
		b->prog_t  = 0;
		b->unstick = 0;
		b->think_t = 0;   // (somewhere else)
		b->path_n  = b->path_i = 0;
		b->path_t  = 0;
		b->yaw += 1.5F + frand(server) * 3;
		if (b->exact || b->approach) b->detour_t = 8.0F;   // (its objective: from somewhere else in a while)
	}

	// turn: towards where it goes, or the block it works on
	if (act == 1 || act == 2) { tx = ax + 0.5F; ty = ay + 0.5F; tz = az + 0.5F; }
	float want = atan2f(ty - pos.y, tx - pos.x);
	float dyaw = angle_to(b->yaw, want);
	// (not in the air, off an edge or in a jump: the step it left behind falling off a ledge turned it
	// round in mid-air, and it landed facing back, then wheeled round: a jitter at every drop)
	if (!p->airborne || act == 1 || act == 2) b->yaw += fmaxf(-turn * 2, fminf(turn * 2, dyaw));
	float dp = 0;
	if (tz > -50) {
		float hd = sqrtf((tx - pos.x) * (tx - pos.x) + (ty - pos.y) * (ty - pos.y));
		dp = atan2f(tz - pos.z, hd) - b->pitch;
		b->pitch += fmaxf(-turn * 2, fminf(turn * 2, dp));
	} else {
		b->pitch *= 0.9F;
	}
	face(p, b);
	int aimed = fabsf(angle_to(b->yaw, want)) < 0.3F && fabsf(dp) < 0.4F;
	// (a place near and well off to the side or behind: turn first, then go; walking on while turning
	// circled round it, wider than it was near, and round again)
	if (fwd && !back && !direct && fabsf(angle_to(b->yaw, want)) > 1.0F && (tx - pos.x) * (tx - pos.x) + (ty - pos.y) * (ty - pos.y) < 9.0F && !p->airborne) {
		fwd    = 0;
		sprint = 0;
	}
	if (test_debug >= 2 && (act == 1 || act == 2) && b->act_t <= 0)
		LOG_INFO("act #%d %d at %d,%d,%d aimed %d (yaw %.2f pitch %.2f dp %.2f) from %.2f,%.2f,%.2f", p->id, act, ax, ay, az, aimed, angle_to(b->yaw, want), b->pitch, dp, pos.x, pos.y, pos.z);
	if (act == 1 && aimed && b->act_t <= 0) {
		if (bot_dig3(server, p, b, ax, ay, az)) { b->prog_t = 0; b->unstick = 0; }
		else b->prog_t += 0.5F;   // (refused: too far, or too soon)
		b->act_t = 1.02F;
	} else if (act == 2 && aimed && b->act_t <= 0) {
		if (bot_place(server, p, b, ax, ay, az)) b->prog_t = 0;
		else b->prog_t += 0.5F;
		b->act_t = 0.55F;
	} else if (act == 3) {
		bot_tool(server, p, TOOL_BLOCK);
		jump      = 1;
		b->pillar = 1;
		b->act_t  = 0.6F;
	}
	// (a gun bot puts its spade or block away when it is done with them)
	if (!acting && !is_zombie(p) && p->item != TOOL_GUN && b->act_t < -1.5F && !b->pillar)
		bot_tool(server, p, TOOL_GUN);
	if (acting) sprint = 0;
	if (test_debug >= 2 && jump && !p->airborne)
		LOG_INFO("jumps #%d at %.2f,%.2f,%.2f step %c %d/%d (%d,%d,%d) unstick %d act %d prog %.2f dn %.2f/%.2f hv %.3f,%.3f", p->id, pos.x, pos.y, feet, s ? "WCJDPBU"[s->type < 7 ? s->type : 0] : '-', b->path_i, b->path_n, s ? s->x : -1, s ? s->y : -1, s ? s->g : -1, b->unstick, act, b->prog_t, dn, b->prog_d, b->hv[0], b->hv[1]);
	set_input_back(server, p, fwd, back, 0, 0, jump, crouch, sprint);
	bot_move(server, p, b, dt);
}

// ---- Zombie Infection ------------------------------------------------------------------------------
// Team 0 are the survivors, team 1 the zombies. After each map starts there is a short wait (players
// load and join as survivors), then about a quarter of everyone, at least one, turns: they respawn
// at once in the zombies' area, the far side of the map. A survivor who dies turns too. The
// survivors win if one is left when the round time is up, the zombies as soon as none are. Nobody
// changes team by choice. Zombies have only their arms: the spade, its blow and its digging.
// Our client hears "\x01Z phase survivors zombies lms seconds winner": phase 0 the wait (seconds
// until the first zombies), 1 the round (seconds left), 2 over (winner 0 survivors, 1 zombies);
// lms the last survivor's id (-1: none). "\x01K rrggbb" colours the next notice.
#define Z_WAIT 10       // seconds from the map start to the first zombies
#define Z_WAIT_MAX 30   // (longer only while a person is still loading the map)
static struct {
	int      phase, lms, winner;
	uint64_t pick_at, end_at;
	char     told[40];   // the last Z line, but for its seconds
	uint64_t told_at;
} Z = {0, -1, -1, 0, 0, "", 0};

static int zombie_running(void) { return X.mode == EX_ZOMBIE && Z.phase == 1; }
static int zombie_minutes(void) { return X.timelimit > 0 ? X.timelimit : 5; }

float extras_boost(player_t* p)
{
	return zombie_running() && (rules & 4) && p && p->team == 0 && Z.lms == p->id ? 1.5F : 1.0F;
}

// a survivor or a zombie in the game (bots, and people past the team screen)
static int z_count(server_t* server, int team)
{
	int n = 0;
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	if (p->team == team && p->state != STATE_DISCONNECTED && (extras_is_bot(p) || is_past_join_screen(p))) n++;
	return n;
}

static void zombie_tell(server_t* server, player_t* only)
{
	uint64_t now  = get_nanos();
	int      secs = 0;
	if (Z.phase == 0 && Z.pick_at > now) secs = (int) ((Z.pick_at - now) / NANO_IN_SECOND) + 1;
	if (Z.phase == 1 && Z.end_at > now) secs = (int) ((Z.end_at - now + NANO_IN_SECOND - 1) / NANO_IN_SECOND);
	char key[40];
	snprintf(key, sizeof key, "%d %d %d %d", Z.phase, z_count(server, 0), z_count(server, 1), Z.lms);
	if (only) {
		tell(only, "Z %s %d %d", key, secs, Z.winner);
		return;
	}
	// (to everyone when something changes, and every 5 s for the clock)
	if (!strcmp(key, Z.told) && now - Z.told_at < 5 * (uint64_t) NANO_IN_SECOND)
		return;
	snprintf(Z.told, sizeof Z.told, "%s", key);
	Z.told_at = now;
	TELL_ALL(server, "Z %s %d %d", key, secs, Z.winner);
}

// a notice everyone sees, in a colour of its own (our client; others see it in the usual red)
static void zombie_announce(server_t* server, uint32_t rgb, const char* text)
{
	TELL_ALL(server, "K %06x", rgb & 0xFFFFFF);
	announce(server, text);
}

// a survivor turns: onto the zombies' team, and if alive, respawned at once on the zombies' side
// (dead: they come back there when their wait is over)
static void infect(server_t* server, player_t* p, int dead)
{
	if (p->team == 1)
		return;
	if (p->team < 2 && server->protocol.num_team_users[p->team] > 0)
		server->protocol.num_team_users[p->team]--;
	p->team = 1;
	server->protocol.num_team_users[1]++;
	if (extras_is_bot(p)) {
		bot_t* b = &bots[p->id];
		b->team = 1;
		b->has_target = 0;
		b->think_t = b->path_t = 0;
		b->path_n = b->path_i = 0;
		b->chase  = -1;
		bp_cancel(p->id);
		b->hv[0] = b->hv[1] = b->vz = 0;
		if (b->firing) { b->firing = 0; send_weapon_input(server, p, 0); }
	}
	if (!dead && p->alive && p->state == STATE_READY)
		p->state = STATE_SPAWNING;
	else if (dead)
		LOG_INFO("Turned: %s", p->name);
	char msg[64];
	snprintf(msg, sizeof msg, "%s has joined the infected!", p->name);
	zombie_announce(server, 0x8FE07A, msg);
}

// a new round: everyone a survivor until the first zombies are picked
static void zombie_reset(void)
{
	Z.phase   = 0;
	Z.lms     = -1;
	Z.winner  = -1;
	Z.pick_at = get_nanos() + Z_WAIT * (uint64_t) NANO_IN_SECOND;
	Z.told[0] = 0;
	memset(zombie_first, 0, sizeof zombie_first);
	for (int i = 0; i < 32; i++)
		if (bots[i].used) bots[i].team = 0;
}

// about a quarter of the players (at least one, never all) turn
static void zombie_pick(server_t* server)
{
	player_t *cand[32], *p, *t;
	int       n = 0;
	HASH_ITER(hh, server->players, p, t)
	if (p->team == 0 && n < 32 && p->state != STATE_DISCONNECTED && (extras_is_bot(p) || is_past_join_screen(p))) cand[n++] = p;
	if (n < 2)
		return;   // (nobody to play against yet: wait)
	int k = (n + 2) / 4;
	if (k < 1) k = 1;
	if (k > n - 1) k = n - 1;
	Z.phase  = 1;
	Z.end_at = get_nanos() + (uint64_t) zombie_minutes() * 60 * NANO_IN_SECOND;
	char msg[80];
	snprintf(msg, sizeof msg, "The infection has begun! Survive for %d minute%s.", zombie_minutes(), zombie_minutes() == 1 ? "" : "s");
	zombie_announce(server, 0xFFD040, msg);
	for (int i = 0; i < k; i++) {
		int j = i + (int) (frand(server) * (n - i));
		if (j >= n) j = n - 1;
		player_t* z = cand[j];
		cand[j] = cand[i];
		cand[i] = z;
		zombie_first[z->id] = 1;
		infect(server, z, 0);
	}
	LOG_INFO("Zombies picked: %d of %d", k, n);
}

static void zombie_tick(server_t* server, uint64_t now)
{
	if (X.round_over_at) {
		zombie_tell(server, NULL);
		return;
	}
	player_t *p, *t;
	if (Z.phase == 0) {
		int loading = 0;   // (a person who has not reached the game yet)
		HASH_ITER(hh, server->players, p, t)
		if (p->peer && p->state != STATE_DISCONNECTED && !is_past_join_screen(p)) loading = 1;
		if (now >= Z.pick_at && (!loading || now >= Z.pick_at + (Z_WAIT_MAX - Z_WAIT) * (uint64_t) NANO_IN_SECOND))
			zombie_pick(server);
	} else if (Z.phase == 1) {
		int  s = z_count(server, 0), z = z_count(server, 1);
		char msg[96];
		if (s == 0) {
			Z.phase  = 2;
			Z.winner = 1;
			Z.lms    = -1;
			snprintf(msg, sizeof msg, "%s win! Nobody survived the infection.", server->protocol.name_team[1]);
			TELL_ALL(server, "K %06x", 0x8FE07A);
			end_round(server, msg, 1, NULL);
		} else if (now >= Z.end_at) {
			Z.phase  = 2;
			Z.winner = 0;
			snprintf(msg, sizeof msg, "Time! %s win with %d left standing.", server->protocol.name_team[0], s);
			TELL_ALL(server, "K %06x", 0xFFD040);
			end_round(server, msg, 0, NULL);
		} else {
			if (z == 0 && s >= 2) {   // (every zombie left the game: somebody else turns)
				int pick = (int) (frand(server) * s), i = 0;
				HASH_ITER(hh, server->players, p, t)
				if (p->team == 0 && (extras_is_bot(p) || is_past_join_screen(p)) && i++ == pick) {
					zombie_first[p->id] = 1;
					infect(server, p, !p->alive);
					break;
				}
			}
			int lms = -1;
			if (z_count(server, 0) == 1)
				HASH_ITER(hh, server->players, p, t)
				if (p->team == 0 && (extras_is_bot(p) || is_past_join_screen(p))) lms = p->id;
			if (lms != Z.lms) {
				Z.lms = lms;
				player_t* l = NULL;
				uint8_t   id = (uint8_t) lms;
				if (lms >= 0) HASH_FIND(hh, server->players, &id, sizeof(id), l);
				if (l) {
					snprintf(msg, sizeof msg, "%s is the last man standing!", l->name);
					zombie_announce(server, 0xFFB030, msg);
				}
			}
		}
	}
	zombie_tell(server, NULL);
}

// Teams: a person joining gets the survivors before the first zombies, the zombies after; asking
// to change is refused (but for a spectator coming into the game)
int extras_join_team(player_t* player, int team)
{
	(void) player;
	if (one_team() && team != TEAM_SPECTATOR)
		return 0;
	if (!zombie_mode() || team == TEAM_SPECTATOR)
		return team;
	return Z.phase == 0 ? 0 : 1;
}
int extras_team_change(player_t* player, int team)
{
	if (one_team())
		return team == TEAM_SPECTATOR ? team : 0;
	if (!zombie_mode())
		return team;
	if (player->team == TEAM_SPECTATOR && team != TEAM_SPECTATOR)
		return extras_join_team(player, team);
	LOG_INFO("Team change refused: %s (Zombie Infection)", player->name);
	if (player->peer)
		send_server_notice(player, 0, "%s", "Nobody changes team in Zombie Infection.");
	return -1;
}
int extras_tool(player_t* player, int tool)
{
	if (is_zombie(player))   // (its arms; the block too when zombies may build)
		return tool == TOOL_BLOCK && zombie_build() ? TOOL_BLOCK : TOOL_SPADE;
	// tools 0-3, and the pickaxe in a 0.52 game with it; anything else leaves the player as they were
	if (tool <= TOOL_GRENADE || (tool == EX_TOOL_PICKAXE && extras_v052_rule(V052_PICKAXE)))
		return tool;
	return player->item;
}
int extras_digger(player_t* player)
{
	return player->item == TOOL_SPADE || (player->item == EX_TOOL_PICKAXE && extras_v052_rule(V052_PICKAXE));
}
int extras_melee_hurts(player_t* player)
{
	if (is_zombie(player) || !extras_v052())
		return 1;
	return extras_v052_rule(V052_MELEE);
}
// a zombie that is shot down gets up again sooner: it has the whole map to cross
int extras_respawn_time(player_t* player, int seconds) { return is_zombie(player) && seconds > 2 ? 2 : seconds; }

// a zombie spawns with its arms out (the spade), and nothing to build or throw
void extras_on_spawn(server_t* server, player_t* player)
{
	if (!is_zombie(player))
		return;
	player->item     = TOOL_SPADE;
	player->blocks   = zombie_build() ? 50 : 0;
	player->grenades = 0;
	send_set_tool(server, player, TOOL_SPADE);
}

// where a bot goes: a zombie after the nearest survivor (whom it hunts, b->chase); a survivor
// somewhere near, not far from where it is (the zombies come to it)
static void zombie_goal(server_t* server, player_t* p, bot_t* b)
{
	mapvxl_t* map = &server->s_map.map;
	int       was = b->chase;
	b->chase = -1;
	if (is_zombie(p)) {
		player_t *q, *t, *best = NULL;
		float     bd = 1e12F;
		HASH_ITER(hh, server->players, q, t)
		{
			if (!enemy(p, q))
				continue;
			float dx = q->movement.position.x - p->movement.position.x, dy = q->movement.position.y - p->movement.position.y;
			float dz = q->movement.position.z - p->movement.position.z;
			float d  = dx * dx + dy * dy + dz * dz * 4;   // (one up high is further by foot)
			if (was == q->id) d *= 0.8F;   // (and it keeps after the one it hunts)
			if (d < bd) { bd = d; best = q; }
		}
		b->think_t = 1.5F + frand(server) * 1.5F;   // (survivors move: look again soon)
		if (best) {
			b->goal  = best->movement.position;
			b->chase = best->id;
			return;
		}
	}
	b->goal.x = p->movement.position.x + (frand(server) - 0.5F) * 40;
	b->goal.y = p->movement.position.y + (frand(server) - 0.5F) * 40;
	if (b->goal.x < 16) b->goal.x = 16;
	if (b->goal.y < 16) b->goal.y = 16;
	if (b->goal.x > map->size_x - 16) b->goal.x = map->size_x - 16;
	if (b->goal.y > map->size_y - 16) b->goal.y = map->size_y - 16;
}

// a zombie's blow: the spade's (80, as a player's) with its arms, when a survivor in sight is
// within reach and in front of it
static void zombie_swing(server_t* server, player_t* p, bot_t* b, player_t* e, float dt)
{
	int swing = 0;
	if (e) {
		vector3f_t pos = p->movement.position, t = e->movement.position;
		float      dx = t.x - pos.x, dy = t.y - pos.y, dz = t.z - pos.z;
		float      dist = sqrtf(dx * dx + dy * dy + dz * dz);
		float      dyaw = angle_to(b->yaw, atan2f(dy, dx));
		b->track_t += dt;
		if (dist < 2.8F && fabsf(dyaw) < 0.6F && b->react_t <= 0) {
			swing = 1;
			if (!b->firing) {
				b->firing = 1;
				send_weapon_input(server, p, 1);   // (the clients swing its arms)
			}
			if (b->fire_t <= 0) {
				float sk  = b->skill / 100.0F;
				b->fire_t = 0.5F + (1.0F - sk) * 0.4F + frand(server) * 0.2F;
				if (frand(server) < 0.45F + sk * 0.45F)
					send_set_hp(server, p, e, 80, 1, 2, 5, 0, p->movement.position);
			}
		}
	}
	if (!swing && b->firing && b->act_t < 0.8F) {
		b->firing = 0;
		send_weapon_input(server, p, 0);
	}
}

static void bot_tick(server_t* server, player_t* p, float dt)
{
	bot_t* b = &bots[p->id];
	if (p->state != STATE_READY || !p->alive) {
		b->has_target = 0;
		b->firing     = 0;
		b->crouched   = 0;   // (it comes back standing, and plans afresh)
		b->pillar     = 0;
		b->path_n     = b->path_i = 0;
		b->path_t     = 0;
		b->prog_i     = -1;
		bp_cancel(p->id);
		return;
	}
	if (b->pinned) {   // (tests: it only stands there, and falls if what it stands on goes)
		b->has_target = 0;
		set_input(server, p, 0, 0, 0, 0, 0, 0);
		bot_move(server, p, b, dt);
		return;
	}
	// in the water with no way out (the sea under floating islands): after 10 s, a respawn
	mapvxl_t* wm = &server->s_map.map;
	b->wet_t = p->wade ? b->wet_t + dt : 0;
	if (b->wet_t > 10.0F) {
		int out = 0;
		if (b->path_n > 0) {
			int lx = b->path[b->path_n - 1].x, ly = b->path[b->path_n - 1].y;
			out = mapvxl_find_top_block(wm, lx, ly) < wm->size_z - 1;   // (the path ends on land)
		}
		if (!out) {
			b->wet_t = 0;
			send_kill_action_packet(server, p, p, 4, 5, 0);
			return;
		}
		b->wet_t = 5.0F;   // (it has a way: look again in 5 s)
	}
	b->see_t -= dt;
	b->input_t -= dt;
	b->think_t -= dt;
	b->strafe_t -= dt;
	b->fire_t -= dt;
	b->react_t -= dt;
	if (b->reload_t > 0) {
		b->reload_t -= dt;
		if (b->reload_t <= 0) {
			b->reload_t = 0;
			int take    = p->default_clip - p->weapon_clip;
			if (take > p->weapon_reserve) take = p->weapon_reserve;
			p->weapon_clip += take;
			p->weapon_reserve -= take;
		}
	}
	vector3f_t pos = p->movement.position;

	// ---- who to fight ----
	if (b->see_t <= 0) {
		b->see_t = 0.25F;
		player_t *q, *t, *best = NULL;
		float     bd = 140.0F;
		HASH_ITER(hh, server->players, q, t)
		{
			if (!enemy(p, q))
				continue;
			vector3f_t e = q->movement.position;
			float      d = sqrtf((e.x - pos.x) * (e.x - pos.x) + (e.y - pos.y) * (e.y - pos.y) + (e.z - pos.z) * (e.z - pos.z));
			// a bot sees what is in front of it (about 130 degrees), and notices someone close
			// behind it; the one it is already fighting it keeps track of
			int ahead = fabsf(angle_to(b->yaw, atan2f(e.y - pos.y, e.x - pos.x))) < 1.13F;
			int kept  = b->has_target && b->target == q->id;
			if (!ahead && !kept && d > (is_zombie(p) ? 40.0F : 6.0F))   // (a zombie senses the living)
				continue;
			if (d < bd && physics_can_see(server, pos.x, pos.y, pos.z, e.x, e.y, e.z)) {
				bd   = d;
				best = q;
			}
		}
		if (best && (!b->has_target || b->target != best->id)) {
			// a moment to react to someone new: about 0.9 s on Normal, 0.45 s on Expert
			b->react_t = 1.45F - b->skill * 0.011F + frand(server) * 0.3F;
			b->track_t = 0;
		}
		b->has_target = best != NULL;
		if (best) b->target = best->id;
	}
	player_t* e = NULL;
	if (b->has_target) {
		HASH_FIND(hh, server->players, &b->target, sizeof(b->target), e);
		if (e && !enemy(p, e)) e = NULL;
		if (!e) b->has_target = 0;
	}
	if (weapon_off(p->weapon) && !is_zombie(p))
		e = NULL;   // (no gun allowed: the bot just runs about)
	if (b->exact && b->exact == (p->has_intel ? 2 : 1)) {
		// a few blocks from the intel (or home with it): grab it (capture it) first, fight after
		float gx = floorf(b->goal.x) + (b->exact == 2 ? -0.5F : 0.5F), gy = floorf(b->goal.y) + (b->exact == 2 ? -0.5F : 0.5F);
		if ((gx - pos.x) * (gx - pos.x) + (gy - pos.y) * (gy - pos.y) < 9) e = NULL;
	}

	float turn = (1.4F + b->skill * 0.035F) * dt;   // radians a second: ~170 deg/s on Normal
	if (is_zombie(p)) {
		// a zombie hunts the nearest survivor by the best way there (digging if it must), the one
		// in sight if nearer, and strikes when within reach
		player_t* c = NULL;
		uint8_t   cid = (uint8_t) b->chase;
		if (b->chase >= 0) HASH_FIND(hh, server->players, &cid, sizeof(cid), c);
		if (c && !enemy(p, c)) c = NULL;
		if (!c || b->think_t <= 0) {
			int was = b->chase;
			zombie_goal(server, p, b);
			c   = NULL;
			cid = (uint8_t) b->chase;
			if (b->chase >= 0) HASH_FIND(hh, server->players, &cid, sizeof(cid), c);
			if (b->chase != was) b->path_t = 0;
		}
		if (e && c != e) {
			float de = (e->movement.position.x - pos.x) * (e->movement.position.x - pos.x) + (e->movement.position.y - pos.y) * (e->movement.position.y - pos.y);
			float dc = c ? (c->movement.position.x - pos.x) * (c->movement.position.x - pos.x) + (c->movement.position.y - pos.y) * (c->movement.position.y - pos.y) : 1e12F;
			if (de < dc) { c = e; b->chase = e->id; b->path_t = 0; }
		}
		if (!c && ((b->goal.x - pos.x) * (b->goal.x - pos.x) + (b->goal.y - pos.y) * (b->goal.y - pos.y)) < 9)
			b->think_t = 0;   // (nobody to hunt: somewhere else)
		bot_travel(server, p, b, dt, turn, c);
		zombie_swing(server, p, b, e, dt);
		return;
	}
	if (e) {
		b->track_t += dt;
		bot_tool(server, p, TOOL_GUN);
		// ---- fight: turn to the enemy, aim (worse when unskilled), shoot, strafe ----
		vector3f_t t   = e->movement.position;
		float      dx  = t.x - pos.x, dy = t.y - pos.y, dz = t.z + 0.6F - pos.z;
		float      d2  = sqrtf(dx * dx + dy * dy);
		float      dist = sqrtf(d2 * d2 + dz * dz);
		float      want = atan2f(dy, dx);
		float      wp   = atan2f(dz, d2);
		float      dyaw = angle_to(b->yaw, want);
		b->yaw += fmaxf(-turn, fminf(turn, dyaw));
		b->pitch += fmaxf(-turn, fminf(turn, wp - b->pitch));
		face(p, b);
		if (b->strafe_t <= 0) {
			b->strafe_t = 0.6F + frand(server) * 1.6F;
			b->strafe   = (int) (frand(server) * 3) - 1;
		}
		float range = p->weapon == WEAPON_SHOTGUN ? 25.0F : p->weapon == WEAPON_SMG ? 55.0F : 90.0F;
		int   close = dist < range * 0.5F;
		int   back  = zombie_mode() && dist < 9.0F;   // (a survivor keeps a zombie at arm's length)
		set_input_back(server, p, !close && !back, back, b->strafe < 0, b->strafe > 0, 0,
					   p->weapon == WEAPON_RIFLE && b->skill > 50 && b->strafe == 0 && !back, 0);
		bot_move(server, p, b, dt);
		if (fabsf(dyaw) < 0.08F && b->react_t <= 0 && dist < range && !b->reload_t)
			bot_shoot(server, p, b, e, dist);
		else if (b->firing) {
			b->firing = 0;
			send_weapon_input(server, p, 0);
		}
		return;
	}
	if (b->firing) {
		b->firing = 0;
		send_weapon_input(server, p, 0);
	}

	// ---- travel ----
	// (the intel is picked up, and brought home, only by standing on its very block or in the
	// tent's 2 x 2: the last few blocks go straight there, and the bot waits on it)
	if (b->need_blocks && (p->blocks >= 40 || p->has_intel)) {   // (restocked, or a new life)
		b->need_blocks = 0;
		if (b->exact == 3) b->think_t = 0;
	}
	if ((b->exact || b->approach) && (X.mode == EX_CTF || X.mode == EX_BABEL) && p->team < 2 && extras_teams() <= 2) {   // (it moves: dropped, returned, captured)
		int was = b->approach ? 4 : b->exact;
		if (intel_goal(server, p, b) != was) b->think_t = 0;   // (picked up, lost, restocked, onto the platform: a new goal)
	} else if (b->approach && mctf_babel() && on_babel_platform(p, b)) {
		b->think_t = 0;   // (3 and 4 team Babel: up on the tower: now for the flag itself)
	}
	float ex = b->exact >= 2 ? floorf(b->goal.x) - 0.5F : floorf(b->goal.x) + 0.5F;
	float ey = b->exact >= 2 ? floorf(b->goal.y) - 0.5F : floorf(b->goal.y) + 0.5F;
	float ed = (ex - pos.x) * (ex - pos.x) + (ey - pos.y) * (ey - pos.y);
	float fz = pos.z + (b->crouched ? EYE_CROUCH : EYE_STAND);
	if (b->exact == 3) {   // (waiting at home for blocks: the tent gives them 15 s after the last time)
		if (ed < 9) b->restock_t += dt;
		if (b->restock_t > 20.0F) { b->need_blocks = 0; b->think_t = 0; }
	}
	if (b->exact && ed < 25 && b->think_t > 0 && (b->goal_g < 0 || fabsf(fz - b->goal_g) < 2.0F) &&
		(ed < 1.5F || line_walkable(&server->s_map.map, pos.x, pos.y, fz, ex, ey))) {   // (at its height, and a walk there: not under a tower, not over a gap)
		// (the intel is taken, and a tent gives, within 3 blocks: a block or so from its middle is
		// near enough; it is never put there, which the clients would see as a jump)
		if (ed < 1.0F) {   // there: stand still until the server sees it (it looks once a second)
			set_input(server, p, 0, 0, 0, 0, 0, 0);
			bot_move(server, p, b, dt);
			return;
		}
		float want = atan2f(ey - pos.y, ex - pos.x);
		// (close: straight at it, so it does not circle it; standing, not crouched: the server's
		// pickup test wants a standing player's height; a short coast when very near)
		if (ed < 4) b->yaw = want;
		else b->yaw += fmaxf(-turn * 2, fminf(turn * 2, angle_to(b->yaw, want)));
		b->pitch *= 0.9F;
		face(p, b);
		float v2 = b->hv[0] * b->hv[0] + b->hv[1] * b->hv[1];
		set_input(server, p, !(ed < 1.0F && v2 > 0.01F), 0, 0, 0, 0, 0);
		bot_move(server, p, b, dt);
		return;
	}
	if (b->think_t <= 0 || (!b->exact && !b->approach && ((b->goal.x - pos.x) * (b->goal.x - pos.x) + (b->goal.y - pos.y) * (b->goal.y - pos.y)) < 9)) {
		b->think_t = 4 + frand(server) * 4;
		bot_goal(server, p, b);
		b->path_t = 0;
	}
	bot_travel(server, p, b, dt, turn, NULL);
}

static void keep_bot_count(server_t* server)
{
	int n = bot_count(server);
	// keep one place free for a person to join
	int humans = server->protocol.num_players - n;
	int want   = X.bots;
	if (want > server->protocol.max_players - 1 - humans)
		want = server->protocol.max_players - 1 - humans;
	if (want < 0)
		want = 0;
	if (n < want) {
		bot_add(server);
	} else if (n > want) {
		player_t *p, *t;
		HASH_ITER(hh, server->players, p, t)
		if (extras_is_bot(p)) {
			bot_remove(server, p);
			break;
		}
	}
	// Teams kept even: people join whichever side they like, so a bot crosses from the biggest team
	// that has one to the smallest when they are two or more apart (one each half second, respawning
	// there as a person's team change does). Not in free-for-all or Zombie Infection.
	if (X.mode == EX_DM || zombie_mode() || X.round_over_at)
		return;
	int big = -1, small = -1;
	for (int k = 0; k < extras_teams(); k++) {
		int c = team_count(server, k);
		if (small < 0 || c < team_count(server, small)) small = k;
		int has_bot = 0;
		player_t *q, *u;
		HASH_ITER(hh, server->players, q, u)
		if (extras_is_bot(q) && q->team == k) has_bot = 1;
		if (has_bot && (big < 0 || c > team_count(server, big))) big = k;
	}
	if (big < 0 || small < 0 || big == small || team_count(server, big) - team_count(server, small) < 2)
		return;
	player_t *p, *t, *move = NULL;
	HASH_ITER(hh, server->players, p, t)
	if (extras_is_bot(p) && p->team == big && (!move || (!p->alive && move->alive))) move = p;   // (a dead one first)
	if (!move)
		return;
	if (server->protocol.num_team_users[big] > 0)
		server->protocol.num_team_users[big]--;
	move->team = (uint8_t) small;
	bots[move->id].team = small;
	server->protocol.num_team_users[small]++;
	send_kill_action_packet(server, move, move, 5, 5, 0);
	LOG_INFO("Bot %s moved to team %d to even the teams", move->name, small);
}

// ---- every tick ------------------------------------------------------------------------------------
void extras_tick(server_t* server)
{
	static uint64_t last = 0;
	uint64_t        now  = get_nanos();
	float           dt   = last ? (now - last) / 1e9F : 0;
	last                 = now;
	if (dt > 0.25F) dt = 0.25F;

	static float slow = 0;
	slow -= dt;
	if (slow <= 0) {
		slow = 0.5F;
		keep_bot_count(server);
	}

	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	{
		p->allow_team_killing = X.mode == EX_DM || (X.friendly && !zombie_mode());
		if (X.mode == EX_CREATIVE && p->state == STATE_READY) {
			p->blocks = 50;
			p->hp     = 100;
		}
		if (extras_is_bot(p)) {
			// after a stall in the browser (a busy page, a slow machine) the bots catch up in short
			// steps: they cover the whole time the clients went on predicting them for, so the next
			// position update does not pull them back
			int n = (int) ceilf(dt / 0.017F);
			for (int i = 0; i < (n < 1 ? 1 : n); i++)
				bot_tick(server, p, dt / (n < 1 ? 1 : n));
		}
	}
	// the bots' paths: about 25000 places a second at most over all bots (a search is a few
	// thousand), sliced so no tick takes long
	static float credit = 0;
	credit += dt * 25000.0F;
	if (credit > 2000.0F) credit = 2000.0F;
	if (credit >= 200.0F)
		credit -= (float) bp_run(server, (int) credit);
	if (zombie_mode())
		zombie_tick(server, now);
	if (!X.round_over_at) {   // 3 and 4 team Capture the flag
		int won = mctf_tick(server, X.caplimit);
		if (won >= 0) {
			char msg[64];
			snprintf(msg, sizeof msg, "%s wins the round!", server->protocol.name_team[won]);
			end_round(server, msg, won, NULL);
		}
	}

	// time limit, and the next round after a win
	if (X.round_over_at) {
		if ((now - X.round_over_at > 8 * (uint64_t) NANO_IN_SECOND && map_ready) || now - X.round_over_at > 30 * (uint64_t) NANO_IN_SECOND) {
			map_ready = 1;
			HASH_ITER(hh, server->players, p, t)
			if (p->state != STATE_DISCONNECTED && !extras_is_bot(p)) p->state = STATE_STARTING_MAP;
			server_reset(server);
		}
		return;
	}
	if (X.timelimit && X.mode != EX_CREATIVE && !zombie_mode()) {   // (Zombie Infection keeps its own clock)
		uint64_t left_ns = X.round_start + (uint64_t) X.timelimit * 60 * NANO_IN_SECOND;
		if (now >= left_ns) {
			char msg[96];
			int win_team = -1;
			player_t* win_player = NULL;
			if (extras_teams() > 2) {
				// the highest score of 3 or 4 teams (a tie for the top: a draw)
				int w = -1, best = -1, tie = 0;
				for (int k = 0; k < extras_teams(); k++) {
					int sc = mctf_on() ? mctf_score(k) : X.team_score[k];
					if (sc > best) { best = sc; w = k; tie = 0; }
					else if (sc == best) tie = 1;
				}
				if (tie) { w = -1; snprintf(msg, sizeof msg, "Time! A draw."); }
				else snprintf(msg, sizeof msg, "Time! %s wins with %d.", server->protocol.name_team[w], best);
				win_team = w;
			} else if (X.mode == EX_TDM) {
				int w = X.team_score[0] == X.team_score[1] ? -1 : X.team_score[0] > X.team_score[1] ? 0 : 1;
				if (w < 0) snprintf(msg, sizeof msg, "Time! A draw, %d all.", X.team_score[0]);
				else snprintf(msg, sizeof msg, "Time! %s wins %d to %d.", server->protocol.name_team[w], X.team_score[w], X.team_score[1 - w]);
				win_team = w;
			} else if (X.mode == EX_DM) {
				player_t* best = NULL;
				HASH_ITER(hh, server->players, p, t)
				if (is_past_join_screen(p) && (!best || p->kills > best->kills)) best = p;
				if (best) snprintf(msg, sizeof msg, "Time! %s wins with %u frags.", best->name, best->kills);
				else snprintf(msg, sizeof msg, "Time!");
				win_player = best;
			} else {
				int w = server->protocol.gamemode.score[0] == server->protocol.gamemode.score[1] ? -1
					  : server->protocol.gamemode.score[0] > server->protocol.gamemode.score[1] ? 0 : 1;
				if (w < 0) snprintf(msg, sizeof msg, "Time! A draw.");
				else snprintf(msg, sizeof msg, "Time! %s wins.", server->protocol.name_team[w]);
				win_team = w;
			}
			end_round(server, msg, win_team, win_player);
		} else {
			int left_min = (int) ((left_ns - now) / (60 * (uint64_t) NANO_IN_SECOND)) + 1;
			if (left_min <= 5 && left_min != X.minutes_told && (left_min == 5 || left_min == 1)) {
				X.minutes_told = left_min;
				char msg[48];
				snprintf(msg, sizeof msg, "%d minute%s left", left_min, left_min == 1 ? "" : "s");
				announce(server, msg);
			}
		}
	}
}

// ---- from the page ---------------------------------------------------------------------------------
EMSCRIPTEN_KEEPALIVE void host_extras(int mode, int bots_n, int skill, int fraglimit, int timelimit, int off, int friendly, int fall)
{
	X.friendly  = friendly != 0;
	X.nofall    = !fall;
	server_t* server = get_server();
	X.mode      = mode < 0 || mode > EX_ZOMBIE ? EX_CTF : mode;
	X.bots      = bots_n < 0 ? 0 : bots_n > 31 ? 31 : bots_n;
	X.skill     = skill < 1 ? 1 : skill > 100 ? 100 : skill;
	X.fraglimit = fraglimit < 0 ? 0 : fraglimit > 255 ? 255 : fraglimit;
	X.timelimit = timelimit < 0 ? 0 : timelimit;
	X.off       = off;
	X.round_start = get_nanos();
	X.caplimit  = server->protocol.gamemode.score_limit;
	if (extras_no_objectives()) {
		// no intel or tents: out of the way in a corner of the sky
		vector3f_t away = {0.5F, 0.5F, 0.5F};
		for (int t = 0; t < 2; t++) {
			server->protocol.gamemode.intel[t] = away;
			server->protocol.gamemode.base[t]  = away;
		}
		server->protocol.gamemode.score_limit = X.fraglimit ? X.fraglimit : 255;
	}
	mctf_reset(server, mctf_mode());
	if (zombie_mode())
		zombie_reset();
	LOG_INFO("Mode %s, %d bots (skill %d), frag limit %d, time limit %d min, off %d", mode_name(), X.bots, X.skill,
			 X.fraglimit, X.timelimit, X.off);
}

EMSCRIPTEN_KEEPALIVE int host_bots(void)
{
	return bot_count(get_server());
}

// ---- tests (tests/botpath.mjs): set-ups and readings, through the worker's "test" message ----
// op 1 bots leave player a alone (b 1) or not; 2 bot a to column (b, c), on the first block from
// z = d down (returns that block); 3 bot a pinned (b 1: no thinking, only physics) or not; 4 Zombie
// Infection's round starts now, for a minutes, nobody picked; 5 player a turns; 6 a reading b of
// player a (see below); 7 the path search's totals (a: 0 places, 1 microseconds, 2 searches, 3 the
// most microseconds in a tick, 4 ticks that searched, 5 of them over 5 ms); 8 the a-th bot's id (-1: none); 9 bot a may not dig (b 1); 10 the
// totals and every bot's counts back to 0; 11 the first person's id (-1: none); 12 Zombie
// Infection: nobody is picked until op 4; 13 a 1: each path a bot gets in the log, 2: and its jumps;
// 14 block (a, b, c) is solid
EMSCRIPTEN_KEEPALIVE int host_test(int op, int a, int b, int c, int d)
{
	server_t* server = get_server();
	player_t *p = NULL, *q, *t;
	uint8_t   id = (uint8_t) a;
	HASH_FIND(hh, server->players, &id, sizeof(id), p);
	bot_t* bt = p ? &bots[p->id] : NULL;
	switch (op) {
		case 1:
			if (b) test_ghost |= 1u << (a & 31);
			else test_ghost &= ~(1u << (a & 31));
			return 1;
		case 2: {
			mapvxl_t* m = &server->s_map.map;
			if (!p || !extras_is_bot(p) || p->state != STATE_READY || b < 1 || c < 1 || b >= m->size_x - 1 || c >= m->size_y - 1) return 0;
			int z = d < 0 ? 0 : d;
			while (z < m->size_z - 1 && !mapvxl_is_solid(m, b, c, z)) z++;
			bt->crouched = 0;
			p->crouching = 0;
			p->airborne  = 0;
			p->movement.position.x = b + 0.5F;
			p->movement.position.y = c + 0.5F;
			p->movement.position.z = z - EYE_STAND - FEET_GAP;
			p->movement.eye_pos = p->movement.prev_legit_pos = p->movement.position;
			p->movement.velocity.x = p->movement.velocity.y = p->movement.velocity.z = 0;
			bt->hv[0] = bt->hv[1] = bt->vz = 0;
			bt->path_n = bt->path_i = 0;
			bt->path_t = 0;
			bt->prog_i = -1;
			bp_cancel(p->id);
			return z;
		}
		case 3:
			if (!bt) return 0;
			bt->pinned = b != 0;
			return 1;
		case 4:
			if (!zombie_mode()) return 0;
			Z.phase  = 1;
			Z.end_at = get_nanos() + (uint64_t) (a > 0 ? a : 5) * 60 * NANO_IN_SECOND;
			zombie_tell(server, NULL);
			return 1;
		case 5:
			if (!p || !zombie_mode()) return 0;
			zombie_first[p->id] = 1;
			infect(server, p, 0);
			return 1;
		case 6:
			if (!p) return -1;
			switch (b) {
				case 0: return p->alive && p->state == STATE_READY;
				case 1: return p->team;
				case 2: return (int) (p->movement.position.x * 100);
				case 3: return (int) (p->movement.position.y * 100);
				case 4: return (int) ((p->movement.position.z + (bt->crouched ? EYE_CROUCH : EYE_STAND)) * 100);   // (the feet)
				case 5: return bt->st_dig;
				case 6: return bt->st_build;
				case 7: return bt->st_jump;
				case 8: return (int) (bt->st_crouch * 1000);
				case 9: return bt->st_plan;
				case 10: return bt->st_unstick;
				case 11: return bt->st_expanded;
				case 12: return bt->path_n;
				case 13: return p->item;
				case 14: return p->hp;
				case 15: return bt->chase;
				case 16: return p->has_intel;
				case 17: return p->blocks;
				case 18: return bt->st_obj;
				case 19: return bt->exact | (bt->approach << 3) | (bt->need_blocks << 4);
				case 20: return p->airborne;
				case 21: return bt->crouched;
			}
			return -1;
		case 7: {
			double st[6];
			bp_stats(st);
			return a >= 0 && a < 6 ? (int) st[a] : 0;
		}
		case 8: {
			int k = 0;
			HASH_ITER(hh, server->players, q, t)
			if (extras_is_bot(q) && k++ == a) return q->id;
			return -1;
		}
		case 9:
			if (!bt) return 0;
			bt->nodig = b != 0;
			return 1;
		case 10:
			bp_stats_reset();
			for (int i = 0; i < 32; i++) {
				bots[i].st_dig = bots[i].st_build = bots[i].st_jump = bots[i].st_plan = bots[i].st_unstick = bots[i].st_expanded = bots[i].st_obj = 0;
				bots[i].st_crouch = 0;
			}
			return 1;
		case 11:
			HASH_ITER(hh, server->players, q, t)
			if (q->peer && q->state != STATE_DISCONNECTED) return q->id;
			return -1;
		case 13:
			test_debug = a;
			return 1;
		case 14: {   // the intel of team a (d & 1: 0) or its tent (1) to column (b, c), on its top block (d >> 1: the first block from that z down)
			mapvxl_t* m = &server->s_map.map;
			if (a < 0 || a > 1 || b < 0 || c < 0 || b >= m->size_x || c >= m->size_y) return 0;
			int z = d >> 1;
			if (z) { while (z < m->size_z - 1 && !mapvxl_is_solid(m, b, c, z)) z++; }
			else z = mapvxl_find_top_block(m, b, c);
			vector3f_t v = {(float) b, (float) c, (float) z};
			d &= 1;
			if (d) server->protocol.gamemode.base[a] = v;
			else server->protocol.gamemode.intel[a] = v;
			send_move_object(server, (uint8_t) (d ? a + 2 : a), (uint8_t) a, v);
			return (int) v.z;
		}
		case 15: {   // the intel game: a 0 team b's score, 1 intel_held[b], 2..4 intel[b] x, y, z, 5..7 base[b]
			if (b < 0 || b > 1) return -1;
			switch (a) {
				case 0: return server->protocol.gamemode.score[b];
				case 1: return server->protocol.gamemode.intel_held[b];
				case 2: return (int) server->protocol.gamemode.intel[b].x;
				case 3: return (int) server->protocol.gamemode.intel[b].y;
				case 4: return (int) server->protocol.gamemode.intel[b].z;
				case 5: return (int) server->protocol.gamemode.base[b].x;
				case 6: return (int) server->protocol.gamemode.base[b].y;
				case 7: return (int) server->protocol.gamemode.base[b].z;
			}
			return -1;
		}
		case 16: {   // the map: column (a, b), blocks c..c+30 as bits (1: solid; bit 30: c is out of the map)
			mapvxl_t* m = &server->s_map.map;
			if (a < 0 || b < 0 || a >= m->size_x || b >= m->size_y) return -1;
			int bits = 0;
			for (int k = 0; k < 30; k++)
				if (c + k >= 0 && c + k < m->size_z && mapvxl_is_solid(m, a, b, c + k)) bits |= 1 << k;
			return bits;
		}
		case 18: {   // (tests) the highest block of column (a, b) that a bot did not build (the colour), or 64
			mapvxl_t* m = &server->s_map.map;
			if (a < 0 || b < 0 || a >= m->size_x || b >= m->size_y) return -1;
			for (int z = 0; z < m->size_z; z++)
				if (mapvxl_is_solid(m, a, b, z) && (mapvxl_get_color(m, a, b, z) & 0xFFFFFF) != BP_BOT_RGB) return z;
			return m->size_z;
		}
		case 19: {   // (tests/bots-node.mjs) a grenade of player a's at its feet, b/100 above them, fuse c ms
			if (!p || p->state != STATE_READY || !p->alive) return 0;
			grenade_t* g = spadesx_malloc(sizeof(grenade_t));
			memset(g, 0, sizeof *g);
			g->fuse     = (c > 0 ? c : 100) / 1000.0F;
			g->position = p->movement.position;
			g->position.z += EYE_STAND - b / 100.0F;
			g->sent            = 1;
			g->time_since_sent = get_nanos();
			DL_APPEND(p->grenade, g);
			return 1;
		}
		case 20:   // (tests/rounds.mjs) the round is over now, a draw
			if (X.round_over_at) return 0;
			end_round(server, "Test: the round is over.", -1, NULL);
			return 1;
		case 17:   // (tests/v052.mjs) is block (a, b, c) solid on the server's map
			return mapvxl_is_solid(&server->s_map.map, a, b, c);
		case 12:
			if (!zombie_mode() || Z.phase) return 0;
			Z.pick_at = get_nanos() + 3600 * (uint64_t) NANO_IN_SECOND;   // (no zombies picked until op 4)
			return 1;
	}
	return 0;
}
