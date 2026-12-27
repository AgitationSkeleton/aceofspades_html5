/*
	Bot paths for the browser host (botpath.c): an A* over the places a body can stand, (column x, y,
	ground block g), with the moves a player has in 0.75: walking, steps of one block (the clients'
	auto-climb), drops, crouching through two-high openings, jumps over gaps and up two blocks, and,
	for bots allowed to, digging with the spade and building with blocks. z grows downwards: a body
	standing on block g has its feet at z = g and fills blocks g-1, g-2 and g-3 (g-1 and g-2 crouched).
*/
#ifndef HOSTSERVER_BOTPATH_H
#define HOSTSERVER_BOTPATH_H
#include <stdint.h>

struct server;

#define BP_MAX_STEPS 256
#define BP_MAX_DROP 4   // (a drop the bots take without thinking)
#define BP_BIG_DROP 8   // (a drop a path may plan, at a cost: the clients' fall damage starts near 9)
#define BP_BOT_RGB 0x7A6A58   // the bots' block colour: what they built (stairs, bridges) they never dig away

// how a step is made (the step's x, y, g: the place it reaches)
enum {
	BP_WALK = 0,   // walk (a step up of one block climbs by itself), or drop
	BP_CROUCH,     // walk crouched: under a two-high opening
	BP_JUMP,       // jump: over a gap of one or two columns, or up two blocks
	BP_DIG,        // dig the next column with the spade (level, a stair up or a stair down), then walk in
	BP_PILLAR,     // jump and put a block underneath: one block up in the same column
	BP_BRIDGE,     // put a block in the next column at the feet's level, then walk onto it
	BP_UNDERMINE,  // dig the target's column at body height (the step's x, y): what is on it falls
};

typedef struct {
	int16_t x, y;
	uint8_t g, type;
} bp_step_t;

typedef struct {
	int x, y, g;      // the start: column and ground block (bp_start finds one)
	int gx, gy, gg;   // the goal column and its ground block (gg < 0: any height)
	int near;         // reached within this many columns (and a block of height if gg >= 0)
	int can_dig;      // spade digging allowed (and the map's rules: bottom, edges, Babel's platform)
	int can_build;    // blocks allowed, and how many the bot has
	int blocks;
	int undermine;    // (diggers, block physics on) the goal may be a target up high: dig what it stands on
	int dig_cost;     // the cost of one spade action (a walked block costs 10)
	int build_cost;   // the cost of one block put down
	int cap;          // at most this many places expanded
	// an objective (the intel, a tent, Babel's platform, a hunted survivor) that may need building or
	// digging: 1 = when the search finds no way and ends near the goal (or ran out of places to go),
	// it searches again in objective mode; 2 = objective mode at once. Objective mode: cheap blocks
	// and spade, stairs preferred to tall pillars, a heuristic that counts the climb as stairs built,
	// and it stops when it gets no nearer for a while
	int objective;
	int walk_first;   // (with objective 1) the first search walks only: blocks and the spade in the second
	int ax, ay, ag;   // a place to keep out of (ag < 0: none): a step the bot failed at again and again
	int partial_build; // objective mode, goal out of reach with the blocks in hand: build as far as they go
	                   // (Babel's stairs, which teammates finish); else the path stops before that building
} bp_query_t;

typedef struct {
	bp_step_t step[BP_MAX_STEPS];
	int       n;
	int       reached;    // the path ends at the goal (otherwise as near as the search got)
	int       sx, sy, sg; // where it starts
	int       expanded;
	int       objective;  // found in objective mode (bp_query_t.objective)
	int       short_blocks; // (objective mode, not reached) the search ran out of blocks on the way
} bp_path_t;

// the place a bot at (x, y) with its feet at feet_z stands on (or falls onto); 0: none found
int  bp_start(struct server* server, float x, float y, float feet_z, int* sx, int* sy, int* sg);
// ask for a path for bot id (replacing one it asked for before); the search runs in bp_run, a few
// thousand places per server tick over all bots, so a dozen bots stay cheap
void bp_request(int id, const bp_query_t* q);
int  bp_pending(int id);
void bp_cancel(int id);
int  bp_take(int id, bp_path_t* out);   // 1: a path was ready (copied to out)
int  bp_run(struct server* server, int budget);   // (returns the places expanded)
// what a place offers: 0 nothing to stand on, 1 crouched only, 2 standing
int  bp_fit(struct server* server, int x, int y, int g);
// the spade's three-block digs (column and middle block) still needed to go from (x, y, g) to the
// next column's (nx, ny, ng), at most 3 in out[][3]; -1 if one of them cannot be dug
int  bp_dig_needs(struct server* server, int x, int y, int g, int nx, int ny, int ng, int out[3][3]);
// can the spade's three-block dig with middle block z clear (x, y, z-1..z+1)? (bottom, Babel)
int  bp_dig3_ok(struct server* server, int x, int y, int z);
// statistics (tests): places expanded, microseconds searching, searches done, the most microseconds
// in one tick, ticks that searched, ticks that took over 5 ms
void bp_stats(double out[6]);
void bp_stats_reset(void);

#endif
