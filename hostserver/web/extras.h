/*
	Hooks from SpadesX into the browser host's additions (extras.c): modes, weapon rules, bots.
	Included into every SpadesX file through compat.h; the calls in SpadesX are marked AOS_EXTRAS.
*/
#ifndef HOSTSERVER_EXTRAS_H
#define HOSTSERVER_EXTRAS_H

struct server;
struct player;
struct vector3f;

enum { EX_CTF = 0, EX_BABEL, EX_TDM, EX_DM, EX_CREATIVE, EX_ZOMBIE };

// what host_extras(off) can switch off
enum { OFF_RIFLE = 1, OFF_SMG = 2, OFF_SHOTGUN = 4, OFF_SPADE = 8, OFF_BLOCKS = 16, OFF_GRENADES = 32 };
enum { ALLOW_GUN_HIT, ALLOW_SPADE, ALLOW_BLOCKS, ALLOW_GRENADE };

int  extras_mode(void);
int  extras_no_objectives(void);   // TDM, DM, Creative: no intel or tents
void extras_tick(struct server* server);
void extras_after_reset(struct server* server);
void extras_on_state(struct server* server, struct player* player);
void extras_on_join(struct server* server, struct player* player);
void extras_on_kill(struct server* server, struct player* killer, struct player* victim, int reason);
void extras_client_message(struct server* server, struct player* player, const char* message);
int  extras_block_damage(struct server* server, struct player* attacker, struct player* victim, int kill_reason);
int  extras_allow(struct player* player, int what);
int  extras_weapon(int weapon);
int  extras_respawn_point(struct server* server, struct player* player);
int  extras_flying(struct player* player);
int  extras_is_bot(struct player* player);
// a team a player may be on: 0..teams-1 or spectator (255)
int  extras_team_ok(int team);
// fall damage on (the page's setting)
int  extras_fall_damage(void);
int  extras_sprint_fire(void);   // the "fire while sprinting" rule (host_rules)
int  extras_block_physics(void); // 0: the "block physics" rule is off (nothing falls)
// Zombie Infection: the team a player may move to (-1: refused), the team a joining player gets,
// the tool a player may hold, after a player spawns, and the Last Man Standing speed-up (1 or 1.5)
int   extras_team_change(struct player* player, int team);
int   extras_join_team(struct player* player, int team);
int   extras_tool(struct player* player, int tool);
void  extras_on_spawn(struct server* server, struct player* player);
float extras_boost(struct player* player);
int   extras_respawn_time(struct player* player, int seconds);

// extras.c, for teams.c: a "\x01" line to one player (NULL: everyone), a notice to everyone
void extras_tell_line(struct server* server, struct player* only, const char* line);
void extras_announce(struct server* server, const char* text);

// teams.c: 3 and 4 team games
int  teams_count(void);
int  teams_respawn(struct server* server, struct player* player);
void teams_tell_info(struct server* server, struct player* player);
int  mctf_on(void);
int  mctf_score(int team);
void mctf_reset(struct server* server, int on);
void mctf_drop(struct server* server, struct player* p);
int  mctf_tick(struct server* server, int cap_limit);
int  mctf_goal(struct server* server, struct player* p, struct vector3f* goal);

#endif
