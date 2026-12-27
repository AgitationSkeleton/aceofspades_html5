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
int  extras_ledge(void);
int  extras_sprint_climb(void);
void extras_hit_notify(struct server* server, struct player* attacker, struct player* victim, int part);   // ("H": the blood shows when a hit counts)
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
// the 0.52 rules (host_rules bit 4): a game of Ace of Spades Beta 0.52's rules; which of them apply
// is host_v052's mask, the V052_* bits (the clients' web_api.h has the same; docs/AOS-052.md)
enum {
	V052_DAMAGE = 1,       // the rifle: head 100, torso 40, arms and legs 25
	V052_RIFLE_ONLY = 2,   // no SMG or shotgun (the page switches them off in the weapon rules too)
	V052_NO_SPRINT = 4,
	V052_FALL = 8,         // fall damage from 0.48, 256 v^3 - 27
	V052_BLOCKS = 16,      // three hits a block (the clients count the hits)
	V052_PICKAXE = 32,     // the pickaxe, tool 4 (EX_TOOL_PICKAXE), our clients only
	V052_SPREAD = 64,      // (the clients' aim)
	V052_AMMO = 128,       // rifle 10 + 40, two grenades
	V052_MELEE = 256,      // the spade and the pickaxe hurt players as 0.75's spade does (0.52: never)
};
#define V052_LEGACY (V052_DAMAGE | V052_RIFLE_ONLY | V052_NO_SPRINT | V052_FALL | V052_BLOCKS | V052_SPREAD | V052_AMMO)
#define EX_TOOL_PICKAXE 4
int  extras_v052(void);
int  extras_v052_rule(int bit);   // a 0.52 game with this V052_* rule
// a digging tool a player may swing at blocks and (with the rules) at players: the spade, and the
// pickaxe in a 0.52 game with it
int  extras_digger(struct player* player);
// may this player's blow hurt (the spade or the pickaxe)? 0.75: yes; 0.52: with its Melee damage rule
// (Zombie Infection's zombies always)
int  extras_melee_hurts(struct player* player);
#define EXTRAS_GRENADES (extras_v052_rule(V052_AMMO) ? 2 : 3)
#define EXTRAS_RIFLE_RESERVE (extras_v052_rule(V052_AMMO) ? 40 : 50)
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
void mctf_reset(struct server* server, int mode);   // (0 off, 1 Capture the flag, 2 Babel)
int  mctf_babel(void);
struct vector3f mctf_base(int team);
void mctf_drop(struct server* server, struct player* p);
int  mctf_tick(struct server* server, int cap_limit);
int  mctf_goal(struct server* server, struct player* p, struct vector3f* goal);

#endif
