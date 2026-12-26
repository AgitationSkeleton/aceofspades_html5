/*
	Additions to SpadesX for LAN games hosted in the browser (Ace of Spades HTML5 port, GPL-3).

	- Game modes on top of SpadesX's CTF: Team Deathmatch, free-for-all Deathmatch, Creative
	  (no objectives; frag and time limits; Creative: nobody takes damage, endless blocks, flight)
	  and Zombie Infection (survivors against zombies who infect whoever they kill; see below).
	- Weapon rules: each gun, the spade, blocks and grenades can be switched off.
	- Bots: players with no network peer (compat.h makes sends to them a no-op) that steer through
	  the same input flags SpadesX's own physics reads; their shots are resolved here.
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
// Infection: bit 2 = the Last Man Standing bonus, bit 3 = the last man shows on everyone's map
static int rules;
int extras_sprint_fire(void) { return rules & 1; }
int extras_block_physics(void) { return !(rules & 2); }
EMSCRIPTEN_KEEPALIVE void host_rules(int r) { rules = r; }

// 3 and 4 team games (teams.c): Capture the flag and Team deathmatch only
static int extras_teams(void) { return X.mode == EX_CTF || X.mode == EX_TDM ? teams_count() : 2; }
static uint32_t player_color[32];   // free-for-all colours (0 = none chosen)
static uint8_t  flying[32];

int extras_mode(void) { return X.mode; }
int extras_no_objectives(void) { return X.mode == EX_TDM || X.mode == EX_DM || X.mode == EX_CREATIVE || X.mode == EX_ZOMBIE || (X.mode == EX_CTF && extras_teams() > 2); }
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
	tell(player, "G %d", rules);
	teams_tell_info(server, player);
	if (zombie_mode())
		zombie_tell(server, player);
}

// everything a player needs to know on joining
void extras_on_join(server_t* server, player_t* player)
{
	tell(player, "M %s %d", mode_name(), X.fraglimit);
	tell(player, "W %d", X.off);
	if (env_snow || env_lava)
		tell(player, "E %d %d", env_snow, env_lava);
	tell(player, "G %d", rules);
	teams_tell_info(server, player);
	if (zombie_mode())
		zombie_tell(server, player);
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	{
		if (!is_past_join_screen(p))
			continue;
		if (X.mode == EX_DM && player_color[p->id])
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
		if (X.mode == EX_DM)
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
int extras_allow(player_t* player, int what)
{
	if (is_zombie(player))
		return what == ALLOW_SPADE;   // (a zombie's arms are the spade, whatever the weapon rules)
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
		tell(p, "R %d %u %u %d %d", win, p->kills, p->deaths, secs, bots);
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
	short      path[128][2];        // waypoints (column x, y), from path_i on
	int        path_n, path_i;
	float      path_t;              // time until the path is planned again
	float      see_t, think_t, stuck_t, strafe_t, fire_t, react_t, reload_t;
	float      track_t;             // how long it has had the current target in its sights
	uint8_t    exact;               // the goal is a block to stand on: 1 the enemy intel, 2 our tent
	uint8_t    pillar;              // trapped: a block goes under it at the top of this jump
	float      wet_t;               // how long it has been wading
	int        strafe, stuck, firing, burst;
	vector3f_t goal, last_pos;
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
	// (the server's bots: mostly rifles, some SMGs and shotguns)
	for (int i = 0; i < 6; i++) {
		float r = frand(server);
		int   w = r < 0.6F ? WEAPON_RIFLE : r < 0.85F ? WEAPON_SMG : WEAPON_SHOTGUN;
		if (!weapon_off(w))
			return w;
	}
	return first_allowed_weapon() >= 0 ? first_allowed_weapon() : WEAPON_RIFLE;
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
	b->used = 1;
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
	if (X.mode == EX_DM)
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
	if (X.mode == EX_DM)
		TELL_ALL(server, "C %d %06x", id, player_color[id] & 0xFFFFFF);
	LOG_INFO("Bot %s (#%d) joined team %d, skill %d", b->name, id, b->team, b->skill);
}

static void bot_remove(server_t* server, player_t* p)
{
	bots[p->id].used = 0;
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
	memset(X.team_score, 0, sizeof X.team_score);
	X.round_start   = get_nanos();
	if (extras_no_objectives()) {   // (SpadesX put its intel and tents back: out of the way again)
		vector3f_t away = {0.5F, 0.5F, 0.5F};
		for (int k = 0; k < 2; k++) server->protocol.gamemode.intel[k] = server->protocol.gamemode.base[k] = away;
	}
	mctf_reset(server, X.mode == EX_CTF);
	X.round_over_at = 0;
	X.minutes_told  = 0;
	memset(flying, 0, sizeof flying);
	if (zombie_mode())
		zombie_reset();
	player_t *p, *t;
	HASH_ITER(hh, server->players, p, t)
	{
		if (!extras_is_bot(p))
			continue;
		p->peer = NULL;
		bot_enter(server, p, &bots[p->id]);
	}
}

static int enemy(player_t* a, player_t* b)
{
	if (a == b || b->team == TEAM_SPECTATOR || !b->alive || b->state != STATE_READY)
		return 0;
	if (X.mode == EX_CREATIVE)
		return 0;
	return X.mode == EX_DM || a->team != b->team;   // (bots never shoot their own team, friendly fire or not)
}

static int bot_damage(int weapon, int part)   // part: 0 torso, 1 head, 2 limbs
{
	static const int T[3][3] = {{49, 100, 33}, {29, 75, 18}, {27, 37, 16}};   // rifle, smg, shotgun
	return T[weapon < 3 ? weapon : 0][part];
}

// (back: backing away, as survivors do from a zombie)
static void set_input_back(server_t* server, player_t* p, int fwd, int back, int left, int right, int jump, int crouch, int sprint)
{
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
	float r    = frand(server);
	int   part = r < (0.02F + sk * 0.2F) * settle ? 1 : r < 0.7F ? 0 : 2;
	if (p->weapon == WEAPON_RIFLE && part == 1)
		send_kill_action_packet(server, p, e, 1, 5, 0);
	else
		send_set_hp(server, p, e, bot_damage(p->weapon, part), 1, part == 1, 5, 0, p->movement.position);
}

// ---- paths: A* over the map's columns. A column's height is its top block; a step may climb one
// block or drop up to four; water costs more. Bounded, so a far goal gets a path towards it.
#define PATH_MAX_OPEN 60000
static uint32_t* came;     // came[i] = previous column + 1, 0 = not reached
static uint16_t* gcost;
static uint8_t*  hfeet;    // the feet height a path reaches in each column
static int       ground_at(mapvxl_t* m, float x, float y, float feet_z);
static uint32_t* heap;
static int       heap_n;
static float*    heap_f;
static uint32_t* touched;  // columns to clear afterwards
static int       touched_n;


static void heap_push(uint32_t v, float f)
{
	int i = heap_n++;
	while (i > 0) {
		int p = (i - 1) / 2;
		if (heap_f[p] <= f) break;
		heap[i] = heap[p]; heap_f[i] = heap_f[p]; i = p;
	}
	heap[i] = v; heap_f[i] = f;
}
static uint32_t heap_pop(void)
{
	uint32_t top = heap[0];
	uint32_t v = heap[--heap_n];
	float    f = heap_f[heap_n];
	int      i = 0;
	for (;;) {
		int c = 2 * i + 1;
		if (c >= heap_n) break;
		if (c + 1 < heap_n && heap_f[c + 1] < heap_f[c]) c++;
		if (heap_f[c] >= f) break;
		heap[i] = heap[c]; heap_f[i] = heap_f[c]; i = c;
	}
	heap[i] = v; heap_f[i] = f;
	return top;
}

// Paths follow the ground a bot can stand on from where it is, column by column, the way bot_move
// moves it (ground_at: a step up of one block, under trees, roofs, bridges and the upper layer of
// floating islands); not each column's top block, which made bots plan over tree tops and roofs.
static void plan_path(server_t* server, bot_t* b, int sx, int sy, int gx, int gy, float feet)
{
	mapvxl_t* m = &server->s_map.map;
	int W = m->size_x, Hh = m->size_y;
	if (!came) {
		came    = spadesx_calloc(W * Hh, sizeof(uint32_t));
		gcost   = spadesx_calloc(W * Hh, sizeof(uint16_t));
		heap    = spadesx_malloc(PATH_MAX_OPEN * 8 * sizeof(uint32_t));
		heap_f  = spadesx_malloc(PATH_MAX_OPEN * 8 * sizeof(float));
		touched = spadesx_malloc(PATH_MAX_OPEN * 8 * sizeof(uint32_t));
		hfeet   = spadesx_calloc(W * Hh, sizeof(uint8_t));
	}
	b->path_n = b->path_i = 0;
	if (sx < 1 || sy < 1 || sx >= W - 1 || sy >= Hh - 1) return;
	if (gx < 1) gx = 1; if (gy < 1) gy = 1; if (gx >= W - 1) gx = W - 2; if (gy >= Hh - 1) gy = Hh - 2;
	heap_n = touched_n = 0;
	uint32_t start = sy * W + sx, goal = gy * W + gx, best = start;
	float    best_h = 1e9F;
	came[start] = start + 1; gcost[start] = 0; touched[touched_n++] = start;
	int f0 = (int) floorf(feet + 0.5F);
	hfeet[start] = (uint8_t) (f0 < 0 ? 0 : f0 > m->size_z ? m->size_z : f0);
	heap_push(start, 0);
	int expanded = 0;
	static const int DX[8] = {1, -1, 0, 0, 1, 1, -1, -1}, DY[8] = {0, 0, 1, -1, 1, -1, 1, -1};
	while (heap_n && expanded < PATH_MAX_OPEN) {
		uint32_t c = heap_pop();
		expanded++;
		int cx = c % W, cy = c / W;
		float h = sqrtf((float) ((cx - gx) * (cx - gx) + (cy - gy) * (cy - gy)));
		if (h < best_h) { best_h = h; best = c; }
		if (c == goal) break;
		int ct = hfeet[c];
		for (int k = 0; k < 8; k++) {
			int nx = cx + DX[k], ny = cy + DY[k];
			if (nx < 1 || ny < 1 || nx >= W - 1 || ny >= Hh - 1) continue;
			int nt = ground_at(m, nx + 0.5F, ny + 0.5F, (float) ct);
			if (nt < 0 || nt - ct > 4) continue;   // (a wall or no headroom; at most four down)
			if (k >= 4) {   // diagonals: both sides passable too
				int a = ground_at(m, cx + DX[k] + 0.5F, cy + 0.5F, (float) ct), bb = ground_at(m, cx + 0.5F, cy + DY[k] + 0.5F, (float) ct);
				if (a < 0 || bb < 0 || a - ct > 4 || bb - ct > 4) continue;
			}
			uint32_t n = ny * W + nx;
			int step = (k >= 4 ? 14 : 10) + (nt >= m->size_z - 1 ? 20 : 0) + (nt < ct ? 4 : 0);
			int g = gcost[c] + step;
			if (g > 65000) continue;
			if (came[n] && gcost[n] <= g) continue;
			if (!came[n]) { if (touched_n >= PATH_MAX_OPEN * 8) continue; touched[touched_n++] = n; }
			came[n] = c + 1; gcost[n] = g; hfeet[n] = (uint8_t) nt;
			if (heap_n < PATH_MAX_OPEN * 8)
				heap_push(n, g + 10.0F * sqrtf((float) ((nx - gx) * (nx - gx) + (ny - gy) * (ny - gy))));
		}
	}
	// walk back from the goal (or the nearest column reached), keeping every other column
	uint32_t rev[1024];
	int      n = 0;
	for (uint32_t c = best; n < 1024; ) {
		rev[n++] = c;
		uint32_t p = came[c] - 1;
		if (p == c) break;
		c = p;
	}
	int k = 0;
	for (int i = n - 2; i >= 0 && k < 128; i -= 2) {
		b->path[k][0] = rev[i] % W;
		b->path[k][1] = rev[i] / W;
		k++;
	}
	if (k < 128 && n > 1 && ((n - 2) % 2)) { b->path[k][0] = rev[0] % W; b->path[k][1] = rev[0] / W; k++; }
	b->path_n = k;
	for (int i = 0; i < touched_n; i++) came[touched[i]] = 0;
}

static void zombie_goal(server_t* server, player_t* p, bot_t* b);
static void bot_goal(server_t* server, player_t* p, bot_t* b)
{
	b->exact = 0;
	if (zombie_mode()) {
		zombie_goal(server, p, b);
		return;
	}
	mapvxl_t* map = &server->s_map.map;
	int       foe = p->team < 2 ? 1 - p->team : 0;
	if (extras_teams() > 2 && p->team < 4) {
		// 3 and 4 teams: the intel game, or another team's area
		if (!mctf_goal(server, p, &b->goal)) {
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
	} else if (X.mode == EX_CTF && p->team < 2) {
		b->goal = p->has_intel ? server->protocol.gamemode.base[p->team] : server->protocol.gamemode.intel[foe];
		b->exact = p->has_intel ? 2 : 1;
		if (!p->has_intel && server->protocol.gamemode.intel_held[foe]) {
			// a teammate has it: go with the carrier (or, now and then, hunt)
			b->exact = 0;
			player_t *q, *t, *carrier = NULL, *pick = NULL;
			int       n = 0;
			HASH_ITER(hh, server->players, q, t)
			{
				if (q != p && q->team == p->team && q->has_intel) carrier = q;
				if (enemy(p, q) && frand(server) * ++n < 1.0F) pick = q;
			}
			b->goal = carrier && frand(server) < 0.7F ? carrier->movement.position : pick ? pick->movement.position : server->protocol.gamemode.base[p->team];
		}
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
// feet, 1.35 crouched). One block up at most, three blocks of headroom, gravity when nothing is under.
#define EYE_STAND 2.25F
#define EYE_CROUCH 1.35F
static int solid_at(mapvxl_t* m, int x, int y, int z)
{
	if (x < 0 || y < 0 || x >= m->size_x || y >= m->size_y) return 1;
	if (z < 0) return 0;
	if (z >= m->size_z) return 1;
	return mapvxl_is_solid(m, x, y, z);
}
// the ground a body with its feet at feet_z would stand on at (x, y), or -1 if it cannot go there:
// the first solid block at or below one block above the feet with three free above it. The bottom
// layer is the water: in it the feet go a block lower (at size_z), where the clients' physics puts
// a wading player (it lets the body into the water layer), and from there a bot may climb two
// blocks, back out onto land just above the water.
static int ground_at(mapvxl_t* m, float x, float y, float feet_z)
{
	int fx = (int) floorf(x), fy = (int) floorf(y);
	int start = (int) floorf(feet_z) - 1;   // (a step up of one block)
	if (feet_z > m->size_z - 0.5F) start--;
	if (start < 3) start = 3;
	for (int z = start; z < m->size_z; z++) {
		if (!solid_at(m, fx, fy, z)) continue;
		if (solid_at(m, fx, fy, z - 1) || solid_at(m, fx, fy, z - 2) || solid_at(m, fx, fy, z - 3))
			return -1;   // a wall, or no headroom
		return z == m->size_z - 1 ? m->size_z : z;
	}
	return m->size_z;
}
// a 0.6-wide body: all four corners must find ground no higher than one step
static int ground_box(mapvxl_t* m, float x, float y, float feet_z)
{
	int g = 1 << 30;
	for (int k = 0; k < 4; k++) {
		int z = ground_at(m, x + ((k & 1) ? 0.3F : -0.3F), y + ((k & 2) ? 0.3F : -0.3F), feet_z);
		if (z < 0) return -1;
		if (z < g) g = z;   // (the highest corner carries the body)
	}
	return g;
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
	(void) server;
	mapvxl_t* m    = &server->s_map.map;
	float     eye  = p->crouching ? EYE_CROUCH : EYE_STAND;
	float     feet = p->movement.position.z + eye + FEET_GAP;
	if (fabsf(feet - roundf(feet)) < 0.002F) feet = roundf(feet);   // (on the ground: exactly)
	// acceleration, as in the client: v += dir * f each tick; friction v /= (1 + k dt)
	float f = dt;
	if (p->airborne) f *= 0.1F;
	else if (p->crouching) f *= 0.3F;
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
			int   g  = ground_box(m, nx, ny, feet);
			// (and never off an edge higher than its paths drop, four blocks: a slide round a corner
			// or a strafe in a fight walked bots off floating islands into the sea below)
			if (g >= 0 && g >= feet - (feet > m->size_z - 0.5F ? 2.01F : 1.01F) && g - feet <= 4.5F) {
				p->movement.position.x = nx;
				p->movement.position.y = ny;
				b->moved_ok            = 1;
				if (g < feet) {   // (stepped up: half the speed, as a client's climb)
					feet = g;
					b->hv[0] *= 0.5F;
					b->hv[1] *= 0.5F;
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
	int under = ground_box(m, p->movement.position.x, p->movement.position.y, feet);
	if (under < 0) {
		// stuck in the ground (a spawn, a block built on it, low leaves): climb out a block at a time
		for (int k = 1; k <= 6 && under < 0; k++) {
			under = ground_box(m, p->movement.position.x, p->movement.position.y, feet - k);
			if (under >= 0) feet = feet - k;
		}
		if (under < 0) under = (int) feet;
	}
	if (feet < under || b->vz < 0) {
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
		if (feet < 3) { feet = 3; b->vz = 0; }
	} else {
		feet = under;
		b->vz = 0;
	}
	// trapped (bot_tick): at the top of the jump a block goes under the feet, and the bot stands on it
	if (b->pillar && b->vz >= 0 && feet <= under - 1.05F && extras_allow(p, ALLOW_BLOCKS) && p->blocks > 0 && under - 1 > 2) {
		uint32_t   X_ = (uint32_t) p->movement.position.x, Y_ = (uint32_t) p->movement.position.y, Z_ = (uint32_t) (under - 1);
		vector3i_t vb = {X_, Y_, Z_};
		vector3f_t vf = {(float) X_, (float) Y_, (float) Z_};
		uint8_t    item = p->item;
		p->item = TOOL_BLOCK;
		handle_block_action(server, p, 0, vb, vf, p->movement.position, X_, Y_, Z_);
		p->item  = item;
		b->pillar = 0;
	}
	p->airborne = feet < under - 0.05F;
	p->wade     = feet >= m->size_z - 1 - 0.01F;
	p->movement.position.z = feet - eye - FEET_GAP;
	p->movement.eye_pos    = p->movement.position;
	p->movement.velocity.x = b->hv[0];
	p->movement.velocity.y = b->hv[1];
	p->movement.velocity.z = b->vz / 32.0F;
	p->movement.prev_legit_pos = p->movement.position;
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
	if (!zombie_mode() || team == TEAM_SPECTATOR)
		return team;
	return Z.phase == 0 ? 0 : 1;
}
int extras_team_change(player_t* player, int team)
{
	if (!zombie_mode())
		return team;
	if (player->team == TEAM_SPECTATOR && team != TEAM_SPECTATOR)
		return extras_join_team(player, team);
	LOG_INFO("Team change refused: %s (Zombie Infection)", player->name);
	if (player->peer)
		send_server_notice(player, 0, "%s", "Nobody changes team in Zombie Infection.");
	return -1;
}
int extras_tool(player_t* player, int tool) { return is_zombie(player) ? TOOL_SPADE : tool; }
// a zombie that is shot down gets up again sooner: it has the whole map to cross
int extras_respawn_time(player_t* player, int seconds) { return is_zombie(player) && seconds > 2 ? 2 : seconds; }

// a zombie spawns with its arms out (the spade), and nothing to build or throw
void extras_on_spawn(server_t* server, player_t* player)
{
	if (!is_zombie(player))
		return;
	player->item     = TOOL_SPADE;
	player->blocks   = 0;
	player->grenades = 0;
	send_set_tool(server, player, TOOL_SPADE);
}

// where a bot goes: a zombie after the nearest survivor; a survivor somewhere near, not far
// from where it is (the zombies come to it)
static void zombie_goal(server_t* server, player_t* p, bot_t* b)
{
	mapvxl_t* map = &server->s_map.map;
	if (is_zombie(p)) {
		player_t *q, *t, *best = NULL;
		float     bd = 1e12F;
		HASH_ITER(hh, server->players, q, t)
		{
			if (!enemy(p, q))
				continue;
			float dx = q->movement.position.x - p->movement.position.x, dy = q->movement.position.y - p->movement.position.y;
			if (dx * dx + dy * dy < bd) { bd = dx * dx + dy * dy; best = q; }
		}
		b->think_t = 1.5F + frand(server) * 1.5F;   // (survivors move: look again soon)
		if (best) {
			b->goal = best->movement.position;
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

// a zombie bot in a fight: straight at the survivor (sprinting while far), and the spade's blow
// (80, as a player's) with its arms when within reach
static void zombie_fight(server_t* server, player_t* p, bot_t* b, player_t* e, float dt, float turn)
{
	vector3f_t pos = p->movement.position, t = e->movement.position;
	float      dx = t.x - pos.x, dy = t.y - pos.y, dz = t.z - pos.z;
	float      d2 = sqrtf(dx * dx + dy * dy), dist = sqrtf(d2 * d2 + dz * dz);
	float      dyaw = angle_to(b->yaw, atan2f(dy, dx));
	b->yaw += fmaxf(-turn * 1.5F, fminf(turn * 1.5F, dyaw));
	b->pitch += fmaxf(-turn, fminf(turn, atan2f(dz, d2) - b->pitch));
	face(p, b);
	b->track_t += dt;
	int reach = dist < 2.8F;
	set_input(server, p, d2 > 1.0F, 0, 0, !b->moved_ok && d2 > 1.0F, 0, dist > 3.5F && fabsf(dyaw) < 0.8F);
	bot_move(server, p, b, dt);
	if (reach && fabsf(dyaw) < 0.6F && b->react_t <= 0) {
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
	} else if (b->firing) {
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
		return;
	}
	// in the water with no way out (the sea under floating islands): after 10 s, a respawn
	mapvxl_t* wm = &server->s_map.map;
	b->wet_t = p->wade ? b->wet_t + dt : 0;
	if (b->wet_t > 10.0F) {
		int out = 0;
		if (b->path_n > 0) {
			int lx = b->path[b->path_n - 1][0], ly = b->path[b->path_n - 1][1];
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
	b->stuck_t -= dt;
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
	if (e && is_zombie(p)) {
		zombie_fight(server, p, b, e, dt, turn);
		return;
	}
	if (e) {
		b->track_t += dt;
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
	if (b->exact && X.mode == EX_CTF && p->team < 2) {   // (it moves: dropped, returned, captured)
		int foe = 1 - p->team;
		b->goal = b->exact == 2 ? server->protocol.gamemode.base[p->team] : server->protocol.gamemode.intel[foe];
		if (b->exact == 1 && server->protocol.gamemode.intel_held[foe]) b->think_t = 0;
	}
	float ex = b->exact == 2 ? floorf(b->goal.x) - 0.5F : floorf(b->goal.x) + 0.5F;
	float ey = b->exact == 2 ? floorf(b->goal.y) - 0.5F : floorf(b->goal.y) + 0.5F;
	float ed = (ex - pos.x) * (ex - pos.x) + (ey - pos.y) * (ey - pos.y);
	if (b->exact && b->exact != (p->has_intel ? 2 : 1)) b->think_t = 0;   // (picked up, or lost: a new goal)
	if (b->exact && ed < 25 && b->think_t > 0) {
		if (ed < 1.5F && ed >= 0.09F) {
			// within a block or so: onto its very block (whose middle is free: the intel stands
			// there) even if the body's width snags on a trunk or a corner beside it
			int g = ground_at(&server->s_map.map, ex, ey, p->movement.position.z + EYE_STAND);
			if (g >= 0 && fabsf(g - (p->movement.position.z + EYE_STAND)) < 1.2F) {
				p->movement.position.x = ex;
				p->movement.position.y = ey;
				b->hv[0] = b->hv[1] = 0;
				ed = 0;
			}
		}
		if (ed < 0.09F) {   // on it: stand still until the server sees it (it looks once a second)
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
	if (b->think_t <= 0 || (!b->exact && ((b->goal.x - pos.x) * (b->goal.x - pos.x) + (b->goal.y - pos.y) * (b->goal.y - pos.y)) < 9)) {
		b->think_t = 4 + frand(server) * 4;
		bot_goal(server, p, b);
	}
	b->path_t -= dt;
	if (b->path_t <= 0 || b->path_i >= b->path_n) {
		b->path_t = 3.0F + frand(server) * 2;
		plan_path(server, b, (int) pos.x, (int) pos.y, (int) b->goal.x, (int) b->goal.y, pos.z + (p->crouching ? EYE_CROUCH : EYE_STAND));
	}
	float tx = b->goal.x, ty = b->goal.y;
	while (b->path_i < b->path_n) {
		float wx = b->path[b->path_i][0] + 0.5F, wy = b->path[b->path_i][1] + 0.5F;
		if ((wx - pos.x) * (wx - pos.x) + (wy - pos.y) * (wy - pos.y) < 1.2F && b->path_i + 1 < b->path_n) { b->path_i++; continue; }
		tx = wx; ty = wy;
		break;
	}
	float want = atan2f(ty - pos.y, tx - pos.x);
	b->yaw += fmaxf(-turn * 2, fminf(turn * 2, angle_to(b->yaw, want)));
	b->pitch *= 0.9F;
	face(p, b);
	int jump = 0;
	if (b->stuck_t <= 0) {
		b->stuck_t = 1.0F;
		float moved = fabsf(pos.x - b->last_pos.x) + fabsf(pos.y - b->last_pos.y);
		b->last_pos = pos;
		b->stuck    = moved < 0.6F ? b->stuck + 1 : 0;
		if (b->stuck >= 2) b->path_t = 0;   // (stuck: a new path, once a check)
		if (b->stuck == 1 || b->stuck == 3) jump = 1;
		if (b->stuck >= 2 && b->path_n == 0) {
			// no way out at all (a pit, a hole it dug): build up out of it, a block a jump
			jump      = 1;
			b->pillar = 1;
			b->stuck  = 2;
		} else if (b->stuck == 2 || b->stuck == 4) {
			// dig through what is in the way (the spade's three blocks)
			uint32_t   X_ = (uint32_t) (pos.x + cosf(b->yaw) * 1.2F), Y_ = (uint32_t) (pos.y + sinf(b->yaw) * 1.2F), Z_ = (uint32_t) (pos.z + 1);
			vector3i_t vb = {X_, Y_, Z_};
			vector3f_t vf = {(float) X_, (float) Y_, (float) Z_};
			if (extras_allow(p, ALLOW_SPADE) && Z_ < 62) {
				uint8_t item = p->item;
				p->item = TOOL_SPADE;
				handle_block_action(server, p, 2, vb, vf, pos, X_, Y_, Z_);
				p->item = item;
			}
		}
		if (b->stuck >= 5) {
			b->stuck   = 0;
			b->think_t = 0;
			b->yaw += 1.5F + frand(server) * 3;
		}
	}
	// sprint on the flat only: SpadesX does not climb a block while sprinting
	mapvxl_t* map  = &server->s_map.map;
	int       ax   = (int) (pos.x + cosf(b->yaw) * 1.4F), ay = (int) (pos.y + sinf(b->yaw) * 1.4F);
	int       feet = (int) (pos.z + 2.0F);
	int       step = ax >= 0 && ay >= 0 && ax < map->size_x && ay < map->size_y && feet < map->size_z - 1
				   && (mapvxl_is_solid(map, ax, ay, feet) || mapvxl_is_solid(map, ax, ay, feet - 1));
	set_input(server, p, 1, 0, 0, jump, 0, X.mode != EX_CREATIVE && !step && b->stuck == 0);
	bot_move(server, p, b, dt);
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
		if (now - X.round_over_at > 8 * (uint64_t) NANO_IN_SECOND) {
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
	mctf_reset(server, X.mode == EX_CTF);
	if (zombie_mode())
		zombie_reset();
	LOG_INFO("Mode %s, %d bots (skill %d), frag limit %d, time limit %d min, off %d", mode_name(), X.bots, X.skill,
			 X.fraglimit, X.timelimit, X.off);
}

EMSCRIPTEN_KEEPALIVE int host_bots(void)
{
	return bot_count(get_server());
}
