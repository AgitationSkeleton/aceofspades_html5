/*
	Bot paths (Ace of Spades HTML5 port, GPL-3): see botpath.h.

	The search is A* over places (x, y, g) kept in a hash table, so a path can pass under a bridge
	and over it. Moves and what they need (z grows downwards; a body on block g fills g-1..g-3):

	- walk to any of the 8 columns: room at g-1, g-2 there (and g-3, or it goes crouched), landing
	  on the first block below within BP_BIG_DROP (more than BP_MAX_DROP costs more); diagonals
	  need both sides open as well;
	- a step up of one block (the clients climb it walking, standing and not sprinting): the next
	  column's block g-1 with room for a standing body above, and room overhead here (g-4);
	- jump up two blocks (0.75 physics: the jump lifts the feet about 1.68 blocks, and the auto-climb
	  works in the air while the feet are within a block of the top; crouching in the air lifts the
	  feet 0.9 too, but a crouched player cannot climb, so three blocks is out of reach either way);
	- jump over one or two open columns onto a block at most a block higher (or two lower);
	- diggers: the spade's three-block dig straight on, a stair up or a stair down (4 directions);
	- builders: a block underneath at the top of a jump (one up), or a block ahead to walk onto.

	Costs are tenths of a block walked: walking 10 (14 diagonal), crouched three times that (a
	crouched player moves at 0.3 of the speed), +4 a step up, +2 a block dropped (+8 past four), +20 in water, a
	jump 10 more, a spade action or a block what the caller says. A second pillar block in a row costs
	a block and a half more, a third and later four blocks: tall pillars give way to stairs (a block
	ahead, then one on it), which others can walk up and down too.

	Objective mode (bp_query_t.objective): for a goal that may be out of reach on foot (the intel on a
	tower or in a bunker, Babel's platform, a survivor up high). Blocks cost 24 and spade actions 30,
	and the heuristic counts a climb as stairs to build (two blocks a level, a column each), so the
	search walks on to where stairs reach the goal and builds them there, rather than trying a pillar
	at every place; it stops when it has got no nearer in 1200 places. The places a body can stand
	go up to the map's top (z = 1, Babel's platform: the head is above the map there).
*/
#include <emscripten.h>
#include <Server/Gamemodes/Gamemodes.h>
#include <Server/Structs/ServerStruct.h>
#include <Util/Alloc.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "botpath.h"

static server_t* SV;
static mapvxl_t* MP;
// the last column looked at (most look-ups run down one column): one load a voxel, not three
static int                   last_x = -1, last_y = -1;
static const mapvxl_block_t* last_col;

static inline int sol(int x, int y, int z)
{
	if (x != last_x || y != last_y) {
		if ((unsigned) x >= MP->size_x || (unsigned) y >= MP->size_y) return 1;
		last_col = MP->blocks[x][y];
		last_x   = x;
		last_y   = y;
	}
	if (z < 0) return 0;
	if (z >= MP->size_z) return 1;
	return last_col[z].data & 1;
}
// all of z0..z1 free (z0 <= z1)
static inline int open_run(int x, int y, int z0, int z1)
{
	for (int z = z0; z <= z1; z++)
		if (sol(x, y, z)) return 0;
	return 1;
}
static inline int fit(int x, int y, int g)
{
	if (g < 1 || !sol(x, y, g) || sol(x, y, g - 1) || sol(x, y, g - 2)) return 0;
	return sol(x, y, g - 3) ? 1 : 2;
}
static void use_map(server_t* server)
{
	last_x = last_y = -1;   // (the map may have been loaded afresh since)
	SV = server;
	MP = &server->s_map.map;
}

int bp_fit(server_t* server, int x, int y, int g)
{
	use_map(server);
	return fit(x, y, g);
}

int bp_dig3_ok(server_t* server, int x, int y, int z)
{
	use_map(server);
	if (x < 1 || y < 1 || x >= MP->size_x - 1 || y >= MP->size_y - 1) return 0;   // (the map's edge)
	for (int k = z - 1; k <= z + 1; k++) {
		if (!gamemode_block_checks(SV, x, y, k)) return 0;   // (Babel's platform)
		if (sol(x, y, k) && (k >= MP->size_z - 2 || k < 0)) return 0;   // (the bottom: the server never digs it)
		if (sol(x, y, k) && (last_col[k].raw & 0xFFFFFF) == BP_BOT_RGB) return 0;   // (a bot's stairs: others climb them)
	}
	return 1;
}

int bp_dig_needs(server_t* server, int x, int y, int g, int nx, int ny, int ng, int out[3][3])
{
	use_map(server);
	int n = 0;
#define NEED(cx, cy, cz)                                                                                \
	do {                                                                                                \
		if (sol(cx, cy, (cz) - 1) || sol(cx, cy, cz) || sol(cx, cy, (cz) + 1)) {                       \
			if (!bp_dig3_ok(server, cx, cy, cz)) return -1;                                            \
			out[n][0] = cx; out[n][1] = cy; out[n][2] = cz; n++;                                        \
		}                                                                                               \
	} while (0)
	if (ng == g) {   // straight on: the next column's g-1..g-3
		NEED(nx, ny, g - 2);
	} else if (ng == g - 1) {   // a stair up: the next column's g-2..g-4, and our g-4 (and g-3) overhead
		NEED(nx, ny, g - 3);
		if (sol(x, y, g - 3) || sol(x, y, g - 4)) NEED(x, y, g - 4);
	} else if (ng == g + 1) {   // a stair down: the next column's g..g-2, and g-3 to walk in standing
		NEED(nx, ny, g - 1);
		if (sol(nx, ny, g - 3)) NEED(nx, ny, g - 3);
	}
#undef NEED
	return n;
}

int bp_start(server_t* server, float x, float y, float feet_z, int* sx, int* sy, int* sg)
{
	use_map(server);
	int cx = (int) floorf(x), cy = (int) floorf(y);
	int g0 = (int) floorf(feet_z + 0.5F);
	if (g0 >= MP->size_z) g0 = MP->size_z - 1;   // (wading: the feet are in the water layer)
	static const int DX[9] = {0, 1, -1, 0, 0, 1, 1, -1, -1}, DY[9] = {0, 0, 0, 1, -1, 1, -1, 1, -1};
	// standing at the feet's height, maybe on a corner over the next column (the body is 0.9 wide, as
	// in the clients' physics): that place first, the nearest such column, not the ground below the middle
	int   bk = -1;
	float bd = 9;
	for (int k = 0; k < 9; k++) {
		int px = cx + DX[k], py = cy + DY[k];
		if (px < 1 || py < 1 || px >= MP->size_x - 1 || py >= MP->size_y - 1) continue;
		float ddx = fabsf(px + 0.5F - x), ddy = fabsf(py + 0.5F - y);
		if (ddx > 0.96F || ddy > 0.96F) continue;   // (no corner over it)
		if (g0 < MP->size_z && fit(px, py, g0) && ddx * ddx + ddy * ddy < bd) { bd = ddx * ddx + ddy * ddy; bk = k; }
	}
	if (bk >= 0) {
		*sx = cx + DX[bk]; *sy = cy + DY[bk]; *sg = g0;
		return 1;
	}
	for (int k = 0; k < 9; k++) {
		int px = cx + DX[k], py = cy + DY[k];
		if (px < 1 || py < 1 || px >= MP->size_x - 1 || py >= MP->size_y - 1) continue;
		if (k && fabsf(px + 0.5F - x) > 1.0F && fabsf(py + 0.5F - y) > 1.0F) continue;
		for (int g = g0 - 1; g <= g0 + 8 && g < MP->size_z; g++) {   // (falling: what it lands on)
			if (fit(px, py, g)) {
				*sx = px; *sy = py; *sg = g;
				return 1;
			}
			if (g >= g0 && sol(px, py, g)) break;
		}
	}
	return 0;
}

// ---- the search's memory: places in a hash table (generation stamps: nothing to clear), a heap ----
#define T_BITS 16
#define T_SIZE (1 << T_BITS)
#define T_MAX 48000    // places at most in one search
#define HEAP_MAX 131072
typedef struct {
	uint32_t key;    // ((x * size_y + y) << 6 | g) + 1
	uint32_t cost;
	int32_t  parent;
	uint16_t stamp;
	uint8_t  mv, used, closed;
} node_t;
static node_t*   T;
static int       t_count;
static uint16_t  stamp;
static float*    heap_f;
static int32_t*  heap_i;
static uint32_t* heap_c;
static int       heap_n;

static void heap_push(int32_t i, float f, uint32_t c)
{
	if (heap_n >= HEAP_MAX) return;
	int k = heap_n++;
	while (k > 0) {
		int p = (k - 1) / 2;
		if (heap_f[p] <= f) break;
		heap_f[k] = heap_f[p]; heap_i[k] = heap_i[p]; heap_c[k] = heap_c[p];
		k = p;
	}
	heap_f[k] = f; heap_i[k] = i; heap_c[k] = c;
}
static int32_t heap_pop(uint32_t* c_out)
{
	int32_t  top = heap_i[0];
	uint32_t tc  = heap_c[0];
	heap_n--;
	float    f = heap_f[heap_n];
	int32_t  i = heap_i[heap_n];
	uint32_t c = heap_c[heap_n];
	int      k = 0;
	for (;;) {
		int ch = 2 * k + 1;
		if (ch >= heap_n) break;
		if (ch + 1 < heap_n && heap_f[ch + 1] < heap_f[ch]) ch++;
		if (heap_f[ch] >= f) break;
		heap_f[k] = heap_f[ch]; heap_i[k] = heap_i[ch]; heap_c[k] = heap_c[ch];
		k = ch;
	}
	heap_f[k] = f; heap_i[k] = i; heap_c[k] = c;
	*c_out = tc;
	return top;
}

static inline uint32_t key_of(int x, int y, int g) { return (((uint32_t) x * MP->size_y + (uint32_t) y) << 6 | (uint32_t) g) + 1; }
// the table slot of a place (-1: the table is full)
static int32_t find_slot(uint32_t key, int* fresh)
{
	uint32_t h = (key * 2654435761u) >> (32 - T_BITS);
	for (;;) {
		node_t* n = &T[h];
		if (n->stamp != stamp) {
			if (t_count >= T_MAX) return -1;
			n->stamp  = stamp;
			n->key    = key;
			n->closed = 0;
			t_count++;
			*fresh = 1;
			return (int32_t) h;
		}
		if (n->key == key) {
			*fresh = 0;
			return (int32_t) h;
		}
		h = (h + 1) & (T_SIZE - 1);
	}
}

// ---- one search at a time, sliced over ticks ----
static struct {
	int        active, id, expanded, best, goal, undermine_goal;
	int        obj, walk, dc, bc, best_at, phase_start;   // objective mode, walking only, the costs in use, when best was found
	float      best_h;
	bp_query_t q;
} S;
#define OBJ_BUILD 24
#define OBJ_DIG 30
#define OBJ_STALL 1200   // (objective mode: no nearer in this many places, and it stops)
static bp_query_t pend[32];
static uint8_t    queued[32];
static int        rr;   // round robin: the next bot looked at
static bp_path_t  result[32];
static uint8_t    ready[32];
static double     st_expanded, st_us, st_searches, st_max_us, st_calls, st_slow;

#ifndef BP_HW
#define BP_HW 1.3F   // (the heuristic's weight: over 1 finds a good path sooner, not always the best)
#endif
// the heuristic, weighted (what the heap's f adds to the cost so far)
static float heur(int x, int y, int g)
{
	int dx = abs(x - S.q.gx) - S.q.near, dy = abs(y - S.q.gy) - S.q.near;
	if (dx < 0) dx = 0;
	if (dy < 0) dy = 0;
	int mx = dx > dy ? dx : dy, mn = dx > dy ? dy : dx;
	int h = 10 * mx + 4 * mn;
	if (S.q.gg < 0) return BP_HW * (float) h;
	int dz = g - S.q.gg;   // (above the goal: < 0; below it, a climb: > 0)
	if (!S.obj || dz <= 1) return BP_HW * (float) (h + 6 * abs(dz));   // (a target up or down: climbing and digging cost)
	// objective mode, the goal up high: each level a stair step built (two blocks; it covers a column
	// as well), or dug, or walked up where the ground climbs. The columns the stairs cover are taken
	// off the walk, and the climb is weighted a little under the walk: walking on is cheaper in f until
	// the stairs need all the columns left, then the stairs go up
	int up  = dz - 1;
	int lvl = S.q.can_build ? 2 * (10 + S.bc) : S.q.can_dig ? 14 + S.dc : 14;
	int cov = up < mx ? up : mx;
	return BP_HW * (float) (h - 10 * cov) + 0.95F * (float) (lvl * up);
}
// may a pillar block go under a body standing on (x, y, g)? Never above the goal's height, and in
// objective mode only where stairs from here could still reach it (no nearer than its height, give or
// take): a climb started far off was stairs into the sky, the goal still a walk away
static inline int climb_ok(int x, int y, int g)
{
	if (S.q.gg < 0) return !S.obj;
	if (g - 1 < S.q.gg) return 0;
	if (!S.obj) return 1;
	int dx = abs(x - S.q.gx) - S.q.near, dy = abs(y - S.q.gy) - S.q.near;
	int mx = dx > dy ? dx : dy;
	return mx <= g - S.q.gg + 8;
}
// can a block go at (x, y, z)? (above the water, the map's rules: Babel's platform)
static inline int build_ok(int x, int y, int z)
{
	return z >= 1 && z < MP->size_z - 2 && gamemode_block_checks(SV, x, y, z);
}

static void push(int32_t from, int x, int y, int g, int mv, int cost, int used)
{
	if (x < 1 || y < 1 || x >= MP->size_x - 1 || y >= MP->size_y - 1 || g < 1 || g >= MP->size_z) return;
	if (g == S.q.ag && x == S.q.ax && y == S.q.ay) return;   // (a step it failed at: another way)
	int      fresh;
	int32_t  i = find_slot(key_of(x, y, g), &fresh);
	if (i < 0) return;
	uint32_t c = T[from].cost + (uint32_t) cost;
	if (!fresh && (T[i].closed || T[i].cost <= c)) return;
	T[i].cost   = c;
	T[i].parent = from;
	T[i].mv     = (uint8_t) mv;
	T[i].used   = (uint8_t) used;
	heap_push(i, (float) c + heur(x, y, g), c);
}

static int is_goal(int x, int y, int g)
{
	int dx = abs(x - S.q.gx), dy = abs(y - S.q.gy);
	if ((dx > dy ? dx : dy) <= S.q.near && (S.q.gg < 0 || abs(g - S.q.gg) <= 1))
		return 1;
	// a target up high, on something the spade can take away from under it (block physics)
	if (S.q.undermine && S.q.gg >= 0 && dx + dy == 1 && S.q.gg < g - 2 && fit(x, y, g) == 2 &&
		(sol(S.q.gx, S.q.gy, g - 1) || sol(S.q.gx, S.q.gy, g - 2) || sol(S.q.gx, S.q.gy, g - 3)) &&
		bp_dig3_ok(SV, S.q.gx, S.q.gy, g - 2))
		return 2;
	return 0;
}

static void expand(int32_t e)
{
	uint32_t   key = T[e].key - 1;
	int        g = (int) (key & 63), y = (int) ((key >> 6) % MP->size_y), x = (int) ((key >> 6) / MP->size_y);
	int        used = T[e].used, Z = MP->size_z;
	int        f = fit(x, y, g);
	const bp_query_t* q = &S.q;
	static const int DX[8] = {1, -1, 0, 0, 1, 1, -1, -1}, DY[8] = {0, 0, 1, -1, 1, -1, 1, -1};
	if (!f) {
		// a place this path digs out or builds up is not there in the map yet: as it will be
		if (T[e].mv != BP_DIG && T[e].mv != BP_PILLAR && T[e].mv != BP_BRIDGE) return;   // (else: dug away or built over since)
		f = 2;
	}
	int standing = f == 2, water = g >= Z - 1;
	for (int k = 0; k < 8; k++) {
		int dx = DX[k], dy = DY[k], diag = k >= 4;
		int nx = x + dx, ny = y + dy;
		// walk on, or off an edge
		if (!sol(nx, ny, g - 1) && !sol(nx, ny, g - 2)) {
			int crouch = !standing || sol(nx, ny, g - 3);
			int sides  = 1;
			if (diag)
				sides = !sol(nx, y, g - 1) && !sol(nx, y, g - 2) && !sol(x, ny, g - 1) && !sol(x, ny, g - 2) &&
						(crouch || (!sol(nx, y, g - 3) && !sol(x, ny, g - 3)));
			if (sides) {
				int ng = -1;
				for (int z = g; z <= g + BP_BIG_DROP && z < Z; z++)
					if (sol(nx, ny, z)) { ng = z; break; }
				int nf = ng >= 0 ? fit(nx, ny, ng) : 0;
				if (nf) {
					crouch |= nf == 1;
					int d    = ng - g;
					int cost = (diag ? 14 : 10) * (crouch ? 3 : 1) + 2 * d + (d > BP_MAX_DROP ? 6 * (d - BP_MAX_DROP) : 0) + (ng >= Z - 1 ? 20 : 0);
					push(e, nx, ny, ng, crouch ? BP_CROUCH : BP_WALK, cost, used);
				}
			}
		}
		// a step up of one block (standing, as the clients climb)
		if (standing && sol(nx, ny, g - 1) && open_run(nx, ny, g - 4, g - 2) && !sol(x, y, g - 4) &&
			(!diag || (open_run(nx, y, g - 4, g - 2) && open_run(x, ny, g - 4, g - 2))))
			push(e, nx, ny, g - 1, BP_WALK, (diag ? 14 : 10) + 4 + (water ? 20 : 0), used);
		if (diag)
			continue;
		// jump up two blocks onto a wall's top (not out of water: the feet are a block lower there)
		if (standing && !water && sol(nx, ny, g - 1) && sol(nx, ny, g - 2) && open_run(nx, ny, g - 5, g - 3) && !sol(x, y, g - 4))
			push(e, nx, ny, g - 2, BP_JUMP, 24, used);
		// jump over one or two open columns
		if (standing && !water && !sol(x, y, g - 4)) {
			for (int L = 2; L <= 3; L++) {
				int cx = x + (L - 1) * dx, cy = y + (L - 1) * dy;
				if (!open_run(cx, cy, g - 4, g)) break;   // (ground or a wall in between)
				int lx = x + L * dx, ly = y + L * dy, top = L == 2 ? g - 1 : g, ng;
				for (ng = top; ng <= g + 2; ng++)
					if (sol(lx, ly, ng)) break;
				if (ng > g + 2 || !open_run(lx, ly, g - 4, top - 1) || fit(lx, ly, ng) != 2) continue;
				push(e, lx, ly, ng, BP_JUMP, 10 * L + 10 + 2 * (ng > g ? ng - g : 0), used);
			}
		}
		// the spade: straight on, a stair up, a stair down
		if (q->can_dig && !S.walk) {
			int d[3][3], n;
			if (sol(nx, ny, g) && (n = bp_dig_needs(SV, x, y, g, nx, ny, g, d)) > 0)
				push(e, nx, ny, g, BP_DIG, 10 + S.dc * n + (g >= Z - 1 ? 20 : 0), used);
			if (g - 1 >= 4 && sol(nx, ny, g - 1) && (n = bp_dig_needs(SV, x, y, g, nx, ny, g - 1, d)) > 0)
				push(e, nx, ny, g - 1, BP_DIG, 14 + S.dc * n, used);
			if (g + 1 < Z && sol(nx, ny, g + 1) && (n = bp_dig_needs(SV, x, y, g, nx, ny, g + 1, d)) > 0)
				push(e, nx, ny, g + 1, BP_DIG, 12 + S.dc * n + (g + 1 >= Z - 1 ? 20 : 0), used);
		}
		// a block ahead to walk onto (the server takes blocks above the water only)
		if (q->can_build && !S.walk && used < q->blocks && build_ok(nx, ny, g) && !sol(nx, ny, g) && open_run(nx, ny, g - 3, g - 1))
			push(e, nx, ny, g, BP_BRIDGE, 10 + S.bc, used + 1);
	}
	// a block underneath: one up, in place (a second in a row costs more, a third and on much more:
	// stairs rather than a tall pillar)
	if (q->can_build && !S.walk && used < q->blocks && standing && !water && build_ok(x, y, g - 1) && !sol(x, y, g - 4) && climb_ok(x, y, g)) {
		int prev  = T[e].mv == BP_PILLAR;
		int prev2 = prev && T[e].parent >= 0 && T[T[e].parent].mv == BP_PILLAR;
		push(e, x, y, g - 1, BP_PILLAR, 10 + S.bc + (prev2 ? 4 * S.bc : prev ? S.bc + S.bc / 2 : 0), used + 1);
	}
}

static void finish(void)
{
	bp_path_t* r   = &result[S.id];
	int32_t    end = S.goal >= 0 ? S.goal : S.best;
	static int32_t chain[4096];
	int        n = 0;
	for (int32_t i = end; i >= 0 && n < 4096; i = T[i].parent) chain[n++] = i;
	// chain[n-1] is the start
	int k = 0;
	for (int j = n - 2; j >= 0 && k < BP_MAX_STEPS - 1; j--) {
		uint32_t key = T[chain[j]].key - 1;
		r->step[k].g    = (uint8_t) (key & 63);
		r->step[k].y    = (int16_t) ((key >> 6) % MP->size_y);
		r->step[k].x    = (int16_t) ((key >> 6) / MP->size_y);
		r->step[k].type = T[chain[j]].mv;
		k++;
	}
	if (S.goal >= 0 && S.undermine_goal && k < BP_MAX_STEPS) {
		uint32_t key = T[end].key - 1;
		r->step[k].x    = (int16_t) S.q.gx;
		r->step[k].y    = (int16_t) S.q.gy;
		r->step[k].g    = (uint8_t) (key & 63);
		r->step[k].type = BP_UNDERMINE;
		k++;
	}
	r->short_blocks = S.obj && S.goal < 0 && S.q.can_build && T[S.best].used + 2 >= S.q.blocks;
	// (objective mode, the goal not reached: no building on the way to as near as it got. A bridge or
	// stairs it could not finish would strand it, and stairs to a place the search merely gave up
	// at went up into the sky; the next search, from nearer, builds what reaches the goal)
	if (S.obj && S.goal < 0 && !S.q.partial_build) {
		for (int j = 0; j < k; j++)
			if (r->step[j].type == BP_BRIDGE || r->step[j].type == BP_PILLAR) { k = j; break; }
	}
	r->n        = k;
	r->sx       = S.q.x;
	r->sy       = S.q.y;
	r->sg       = S.q.g;
	r->reached  = S.goal >= 0;
	r->expanded = S.expanded;
	r->objective = S.obj;
	ready[S.id] = 1;
	S.active    = 0;
	st_searches++;
}

// a search from the query's start (again, in objective mode, when obj)
static void start_search(int obj)
{
	S.obj  = obj;
	S.walk = !obj && S.q.walk_first && S.q.objective == 1;
	S.dc   = obj && S.q.dig_cost > OBJ_DIG ? OBJ_DIG : S.q.dig_cost;
	S.bc   = obj && S.q.build_cost > OBJ_BUILD ? OBJ_BUILD : S.q.build_cost;
	S.goal = -1;
	S.undermine_goal = 0;
	S.phase_start = S.best_at = S.expanded;
	if (++stamp == 0) {   // (the stamps went round: forget them all)
		for (int i = 0; i < T_SIZE; i++) T[i].stamp = 0;
		stamp = 1;
	}
	t_count = heap_n = 0;
	int     fresh;
	int32_t i   = find_slot(key_of(S.q.x, S.q.y, S.q.g), &fresh);
	T[i].cost   = 0;
	T[i].parent = -1;
	T[i].mv     = BP_WALK;
	T[i].used   = 0;
	S.best      = i;
	S.best_h    = heur(S.q.x, S.q.y, S.q.g);
	heap_push(i, S.best_h, 0);
}

static int begin(int id)
{
	S.q        = pend[id];
	S.id       = id;
	queued[id] = 0;
	S.expanded = 0;
	S.goal     = -1;
	S.undermine_goal = 0;
	if (++stamp == 0) {   // (the stamps went round: forget them all)
		for (int i = 0; i < T_SIZE; i++) T[i].stamp = 0;
		stamp = 1;
	}
	t_count = heap_n = 0;
	if (!fit(S.q.x, S.q.y, S.q.g)) {
		result[id].n = result[id].reached = result[id].expanded = result[id].objective = result[id].short_blocks = 0;
		result[id].sx = S.q.x;
		result[id].sy = S.q.y;
		result[id].sg = S.q.g;
		ready[id] = 1;
		return 0;
	}
	start_search(S.q.objective >= 2);
	S.active = 1;
	return 1;
}

// expand up to budget places of the current search; returns how many
static int work(int budget)
{
	int done = 0;
	while (done < budget) {
		int cap = S.q.cap;
		if (S.walk && cap < 12000) cap = 12000;   // (walking only: cheaper places, and a walk round is worth a longer look)
		if (S.obj && cap < 4000) cap = 4000;
		if (!heap_n || S.expanded - S.phase_start >= cap || t_count >= T_MAX - 64 || (S.obj && S.expanded - S.best_at > OBJ_STALL)) {
			// no way found: an objective that may need blocks or the spade gets a second search in
			// objective mode, when this one ran out of places to go, ended near the goal, or ended
			// well under it (a walk will not climb there)
			if (S.q.objective == 1 && !S.obj && (S.q.can_build || S.q.can_dig)) {
				uint32_t bk = T[S.best].key - 1;
				int      bg = (int) (bk & 63), by = (int) ((bk >> 6) % MP->size_y), bx = (int) ((bk >> 6) / MP->size_y);
				int      bd = abs(bx - S.q.gx) > abs(by - S.q.gy) ? abs(bx - S.q.gx) : abs(by - S.q.gy);
				int moved = abs(bx - S.q.x) > abs(by - S.q.y) ? abs(bx - S.q.x) : abs(by - S.q.y);   // (no nearer than here: a ravine, a wall)
				if (!heap_n || bd <= S.q.near + 12 || (S.q.gg >= 0 && bg - S.q.gg > 3) || moved <= 3) {
					start_search(1);
					continue;
				}
			}
			finish();
			return done;
		}
		uint32_t c;
		int32_t  i = heap_pop(&c);
		if (T[i].closed || c != T[i].cost) continue;   // (a stale heap entry)
		T[i].closed = 1;
		S.expanded++;
		done++;
		uint32_t key = T[i].key - 1;
		int      g = (int) (key & 63), y = (int) ((key >> 6) % MP->size_y), x = (int) ((key >> 6) / MP->size_y);
		int      goal = is_goal(x, y, g);
		if (goal) {
			S.goal = i;
			S.undermine_goal = goal == 2;
			finish();
			return done;
		}
		float h = heur(x, y, g);
		if (h < S.best_h || (h == S.best_h && T[i].cost < T[S.best].cost)) {
			if (h < S.best_h - 0.5F) S.best_at = S.expanded;
			S.best_h = h;
			S.best   = i;
		}
		expand(i);
	}
	return done;
}

void bp_request(int id, const bp_query_t* q)
{
	if (id < 0 || id >= 32) return;
	pend[id]   = *q;
	queued[id] = 1;
	ready[id]  = 0;
	if (S.active && S.id == id) S.active = 0;   // (asked again: start over)
}
int bp_pending(int id) { return queued[id] || (S.active && S.id == id); }
void bp_cancel(int id)
{
	queued[id] = ready[id] = 0;
	if (S.active && S.id == id) S.active = 0;
}
int bp_take(int id, bp_path_t* out)
{
	if (!ready[id]) return 0;
	ready[id] = 0;
	out->n        = result[id].n;
	out->sx       = result[id].sx;
	out->sy       = result[id].sy;
	out->sg       = result[id].sg;
	out->reached  = result[id].reached;
	out->expanded = result[id].expanded;
	out->objective = result[id].objective;
	out->short_blocks = result[id].short_blocks;
	memcpy(out->step, result[id].step, sizeof(bp_step_t) * (size_t) result[id].n);
	return 1;
}

int bp_run(server_t* server, int budget)
{
	use_map(server);
	if (!T) {
		T      = spadesx_calloc(T_SIZE, sizeof(node_t));
		heap_f = spadesx_malloc(HEAP_MAX * sizeof(float));
		heap_i = spadesx_malloc(HEAP_MAX * sizeof(int32_t));
		heap_c = spadesx_malloc(HEAP_MAX * sizeof(uint32_t));
		stamp  = 0;
	}
	double t0 = emscripten_get_now();
	int    total = 0;
	while (budget > 0) {
		if (!S.active) {
			int id = -1;
			for (int k = 0; k < 32; k++) {
				int j = (rr + k) % 32;
				if (queued[j]) { id = j; break; }
			}
			if (id < 0) break;
			rr = (id + 1) % 32;
			if (!begin(id)) continue;
		}
		int n = work(budget < 256 ? budget : 256);
		budget -= n > 0 ? n : 1;
		total += n;
		if (emscripten_get_now() - t0 > 3.0) break;   // (and at most about 3 ms a tick: the rest next tick)
	}
	if (total) {
		double us = (emscripten_get_now() - t0) * 1000.0;
		st_expanded += total;
		st_us += us;
		st_calls++;
		if (us > 5000) st_slow++;
		if (us > st_max_us) st_max_us = us;
	}
	return total;
}

void bp_stats(double out[6])
{
	out[0] = st_expanded;
	out[1] = st_us;
	out[2] = st_searches;
	out[3] = st_max_us;
	out[4] = st_calls;
	out[5] = st_slow;
}
void bp_stats_reset(void) { st_expanded = st_us = st_searches = st_max_us = st_calls = st_slow = 0; }
