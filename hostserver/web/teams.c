/*
	3 and 4 team games for the browser host (extras.c calls these).

	Teams 0 and 1 are SpadesX's own. Teams 2 and 3 get their names, colours and spawn areas here;
	our client learns them from "\x01N count" and "\x01T team rrggbb name" lines. Spawn areas: the
	west, east, north and south edges of the map.

	Capture the flag with 3 or 4 teams is run here, not by SpadesX (whose intel stays out of the
	way, as in Team deathmatch): every team has a base and an intel. Touch an enemy intel to take
	it, bring it to your own base to score; it drops where its carrier dies. Our client draws
	them from "\x01B team x y z" (a base) and "\x01I team x y z carrier" (an intel; carrier -1
	when it lies on the ground), and the scores from "\x01S a b c d".
*/
#include <emscripten.h>
#include <Server/Block.h>
#include <Server/Packets/Packets.h>
#include <Server/Player.h>
#include <Server/Server.h>
#include <Server/Structs/PlayerStruct.h>
#include <Server/Structs/ServerStruct.h>
#include <Util/Enums.h>
#include <Util/Log.h>
#include <Util/Nanos.h>
#include <Util/Physics.h>
#include <Util/Uthash.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "extras.h"

static int      count = 2;
static uint32_t team_rgb[4] = {0x0000FF, 0x00FF00, 0xFF0000, 0xFFE600};
static char     team_name[4][11] = {"Blue", "Green", "Red", "Yellow"};
// spawn areas on a 512 x 512 map: {x from, y from, x to, y to}, scaled for other sizes
static const int AREA[4][4] = {{40, 196, 104, 316}, {408, 196, 472, 316}, {196, 40, 316, 104}, {196, 408, 316, 472}};

// where the land is (dry columns): the areas fit inside it, so an island map has them on its edges
static float land[4] = {0, 0, 512, 512};
static void measure_land(server_t* server)
{
	mapvxl_t* map = &server->s_map.map;
	int x0 = map->size_x, y0 = map->size_y, x1 = 0, y1 = 0;
	for (int y = 0; y < map->size_y; y += 4)
		for (int x = 0; x < map->size_x; x += 4) {
			int z = mapvxl_find_top_block(map, x, y);
			if (z < 3 || z >= map->size_z - 2) continue;
			if (x < x0) x0 = x;
			if (y < y0) y0 = y;
			if (x > x1) x1 = x;
			if (y > y1) y1 = y;
		}
	if (x1 - x0 < 64 || y1 - y0 < 64) { x0 = y0 = 0; x1 = map->size_x; y1 = map->size_y; }
	land[0] = x0, land[1] = y0, land[2] = x1, land[3] = y1;
}
// a random map's generator says where each team's ground is (web/mapgen: a trench, a courtyard,
// a plaza); that wins over the scaled AREA boxes
static int   given[4];
static float given_box[4][4];
EMSCRIPTEN_KEEPALIVE void host_area(int team, int x0, int y0, int x1, int y1)
{
	if (team < 0 || team > 3 || x1 - x0 < 4 || y1 - y0 < 4) return;
	given[team]       = 1;
	given_box[team][0] = x0, given_box[team][1] = y0, given_box[team][2] = x1, given_box[team][3] = y1;
}
static void area(server_t* server, int team, float* x0, float* y0, float* x1, float* y1)
{
	(void) server;
	if (given[team]) {
		*x0 = given_box[team][0], *y0 = given_box[team][1], *x1 = given_box[team][2], *y1 = given_box[team][3];
		return;
	}
	float sx = (land[2] - land[0]) / 512.0F, sy = (land[3] - land[1]) / 512.0F;
	*x0 = land[0] + AREA[team][0] * sx;
	*y0 = land[1] + AREA[team][1] * sy;
	*x1 = land[0] + AREA[team][2] * sx;
	*y1 = land[1] + AREA[team][3] * sy;
}

int teams_count(void) { return count; }

// from the page (web/host-worker.js), before host_extras: how many teams, and teams 3 and 4
EMSCRIPTEN_KEEPALIVE void host_teams(int n, int rgb2, int rgb3, const char* name2, const char* name3)
{
	server_t* server = get_server();
	count = n < 2 ? 2 : n > 4 ? 4 : n;
	measure_land(server);
	team_rgb[2] = rgb2 & 0xFFFFFF;
	team_rgb[3] = rgb3 & 0xFFFFFF;
	const char* names[2] = {name2, name3};
	for (int t = 2; t < 4; t++) {
		const char* s = names[t - 2] && names[t - 2][0] ? names[t - 2] : (t == 2 ? "Red" : "Yellow");
		int k = 0;
		for (; s[k] && k < 10; k++)   // (one word: the client reads it with %s)
			team_name[t][k] = (s[k] > 32 && s[k] < 127) ? s[k] : '_';
		team_name[t][k] = 0;
		snprintf(server->protocol.name_team[t], sizeof server->protocol.name_team[t], "%s", team_name[t]);
		server->protocol.color_team[t].r = (team_rgb[t] >> 16) & 255;
		server->protocol.color_team[t].g = (team_rgb[t] >> 8) & 255;
		server->protocol.color_team[t].b = team_rgb[t] & 255;
	}
	for (int t = 0; t < 4; t++) {
		float x0, y0, x1, y1;
		area(server, t, &x0, &y0, &x1, &y1);
		if (count > 2 || t >= 2) {   // (2 teams keep the map's own spawn areas)
			server->protocol.spawns[t].from.x = x0;
			server->protocol.spawns[t].from.y = y0;
			server->protocol.spawns[t].to.x   = x1;
			server->protocol.spawns[t].to.y   = y1;
		}
	}
	LOG_INFO("%d teams", count);
}

// a dry column in the team's area (3 and 4 team games); 0: none found
static int dry_spot(server_t* server, int team, int* ox, int* oy, int* oz)
{
	mapvxl_t* map = &server->s_map.map;
	float x0, y0, x1, y1;
	area(server, team, &x0, &y0, &x1, &y1);
	for (int i = 0; i < 200; i++) {
		int x = (int) (x0 + gen_rand(&server->rand) * (x1 - x0));
		int y = (int) (y0 + gen_rand(&server->rand) * (y1 - y0));
		int z = mapvxl_find_top_block(map, x, y);
		if (z < 3 || z >= map->size_z - 2)
			continue;   // (water or nothing)
		*ox = x;
		*oy = y;
		*oz = z;
		return 1;
	}
	return 0;
}

int teams_respawn(server_t* server, player_t* player)
{
	if (count <= 2 || player->team >= count)
		return 0;
	int x, y, z;
	if (!dry_spot(server, player->team, &x, &y, &z))
		return 0;
	player->movement.velocity.x = player->movement.velocity.y = player->movement.velocity.z = 0;
	player->movement.position.x = x + 0.5F;
	player->movement.position.y = y + 0.5F;
	player->movement.position.z = z - 2.4F;
	return 1;
}

// ---- Capture the flag with 3 or 4 teams ----
static struct {
	vector3f_t home;    // where the intel starts (by the base)
	vector3f_t intel;   // where it is (the carrier's feet while carried)
	vector3f_t base;
	int        carrier;   // player id, or -1
} T[4];
static int scores[4];
static int multi_ctf = 0;

int mctf_on(void) { return multi_ctf; }
int mctf_score(int team) { return team >= 0 && team < 4 ? scores[team] : 0; }

static void tell_intel(server_t* server, player_t* only, int t)
{
	char line[64];
	snprintf(line, sizeof line, "I %d %.1f %.1f %.1f %d", t, T[t].intel.x, T[t].intel.y, T[t].intel.z, T[t].carrier);
	extras_tell_line(server, only, line);
}
static void tell_scores(server_t* server, player_t* only)
{
	char line[48];
	snprintf(line, sizeof line, "S %d %d %d %d", scores[0], scores[1], scores[2], scores[3]);
	extras_tell_line(server, only, line);
}

// what a player needs on joining or at a new map: teams, and bases and intel
void teams_tell_info(server_t* server, player_t* player)
{
	char line[48];
	snprintf(line, sizeof line, "N %d", count);
	extras_tell_line(server, player, line);
	for (int t = 2; t < count; t++) {
		snprintf(line, sizeof line, "T %d %06x %s", t, team_rgb[t], team_name[t]);
		extras_tell_line(server, player, line);
	}
	if (!multi_ctf)
		return;
	for (int t = 0; t < count; t++) {
		snprintf(line, sizeof line, "B %d %.1f %.1f %.1f", t, T[t].base.x, T[t].base.y, T[t].base.z);
		extras_tell_line(server, player, line);
		tell_intel(server, player, t);
	}
	tell_scores(server, player);
}

// a new round: bases in each team's area, intel beside them
void mctf_reset(server_t* server, int on)
{
	multi_ctf = on && count > 2;
	memset(scores, 0, sizeof scores);
	if (!multi_ctf)
		return;
	mapvxl_t* map = &server->s_map.map;
	for (int t = 0; t < count; t++) {
		int x, y, z;
		if (!dry_spot(server, t, &x, &y, &z)) {
			float x0, y0, x1, y1;
			area(server, t, &x0, &y0, &x1, &y1);
			x = (int) ((x0 + x1) / 2);
			y = (int) ((y0 + y1) / 2);
			z = mapvxl_find_top_block(map, x, y);
		}
		T[t].base.x = x + 0.5F;
		T[t].base.y = y + 0.5F;
		T[t].base.z = z;
		// the intel a few blocks towards the middle of the map
		float dx = map->size_x / 2.0F - x, dy = map->size_y / 2.0F - y, len = sqrtf(dx * dx + dy * dy);
		int ix = x + (len > 0 ? (int) (dx / len * 6) : 0), iy = y + (len > 0 ? (int) (dy / len * 6) : 0);
		T[t].home.x  = ix + 0.5F;
		T[t].home.y  = iy + 0.5F;
		T[t].home.z  = mapvxl_find_top_block(map, ix, iy);
		T[t].intel   = T[t].home;
		T[t].carrier = -1;
	}
	for (int t = count; t < 4; t++)
		T[t].carrier = -1;
}

static player_t* by_id(server_t* server, int id)
{
	player_t* p = NULL;
	uint8_t   key = (uint8_t) id;
	HASH_FIND(hh, server->players, &key, sizeof(uint8_t), p);
	return p;
}

static float dist2(vector3f_t a, float x, float y, float z)
{
	return (a.x - x) * (a.x - x) + (a.y - y) * (a.y - y) + (a.z - z) * (a.z - z);
}

// the intel a player carries drops where they are (death, leaving, changing team)
void mctf_drop(server_t* server, player_t* p)
{
	if (!multi_ctf)
		return;
	for (int t = 0; t < count; t++) {
		if (T[t].carrier != p->id)
			continue;
		int x = (int) p->movement.position.x, y = (int) p->movement.position.y;
		mapvxl_t* map = &server->s_map.map;
		if (x < 0 || y < 0 || x >= map->size_x || y >= map->size_y) {
			T[t].intel = T[t].home;
		} else {
			T[t].intel.x = x + 0.5F;
			T[t].intel.y = y + 0.5F;
			T[t].intel.z = mapvxl_find_top_block(map, x, y);
		}
		T[t].carrier = -1;
		char msg[80];
		snprintf(msg, sizeof msg, "%s dropped the %s intel", p->name, team_name[t]);
		extras_announce(server, msg);
		tell_intel(server, NULL, t);
	}
}

// the team's intel this player carries, or -1
static int carried(player_t* p)
{
	for (int t = 0; t < count; t++)
		if (T[t].carrier == p->id)
			return t;
	return -1;
}

// every tick: pick-ups and captures. Returns the winning team (-1: none yet).
int mctf_tick(server_t* server, int cap_limit)
{
	if (!multi_ctf)
		return -1;
	// carriers who are gone
	for (int t = 0; t < count; t++) {
		if (T[t].carrier < 0)
			continue;
		player_t* c = by_id(server, T[t].carrier);
		if (!c || c->state != STATE_READY || !c->alive || c->team == t || c->team >= count) {
			if (c) mctf_drop(server, c);
			else { T[t].carrier = -1; tell_intel(server, NULL, t); }
		}
	}
	player_t *p, *tmp;
	HASH_ITER(hh, server->players, p, tmp)
	{
		if (p->state != STATE_READY || !p->alive || p->team >= count)
			continue;
		float px = p->movement.position.x, py = p->movement.position.y, pz = p->movement.position.z + 2.4F;   // (feet)
		int   e  = carried(p);
		if (e >= 0) {
			T[e].intel.x = px;
			T[e].intel.y = py;
			T[e].intel.z = pz;
			if (dist2(T[p->team].base, px, py, pz) < 9.0F) {
				scores[p->team]++;
				T[e].intel   = T[e].home;
				T[e].carrier = -1;
				char msg[96];
				snprintf(msg, sizeof msg, "%s captured the %s intel for %s", p->name, team_name[e], team_name[p->team]);
				extras_announce(server, msg);
				tell_intel(server, NULL, e);
				tell_scores(server, NULL);
				if (cap_limit > 0 && scores[p->team] >= cap_limit)
					return p->team;
			}
			continue;
		}
		for (int t = 0; t < count; t++) {
			if (t == p->team || T[t].carrier >= 0 || dist2(T[t].intel, px, py, pz) > 6.25F)
				continue;
			T[t].carrier = p->id;
			char msg[80];
			snprintf(msg, sizeof msg, "%s has the %s intel", p->name, team_name[t]);
			extras_announce(server, msg);
			tell_intel(server, NULL, t);
			break;
		}
	}
	return -1;
}

// where a bot heads in 3 and 4 team Capture the flag: home with an intel, else the nearest enemy
// intel no teammate carries. 0: no idea.
int mctf_goal(server_t* server, player_t* p, vector3f_t* goal)
{
	if (!multi_ctf || p->team >= count)
		return 0;
	if (carried(p) >= 0) {
		*goal = T[p->team].base;
		return 1;
	}
	float best = 1e12F;
	int   pick = -1;
	for (int t = 0; t < count; t++) {
		if (t == p->team)
			continue;
		player_t* c = T[t].carrier >= 0 ? by_id(server, T[t].carrier) : NULL;
		if (c && c->team == p->team)
			continue;   // (a teammate has it)
		float d = dist2(T[t].intel, p->movement.position.x, p->movement.position.y, p->movement.position.z);
		if (d < best) { best = d; pick = t; }
	}
	if (pick < 0)
		return 0;
	*goal = T[pick].intel;
	return 1;
}
