/*
	Zombie Infection's look (browser build; the mode itself is in hostserver/web/extras.c).

	Zombies are drawn with the game's own player models, recoloured: the flesh-tone voxels turn
	pale green, and a scatter of blood, the same for a player every time, turns some voxels red.
	Their only weapon, the arms (the spade's reskin), is a small model built from the game's own
	playerarms.kv6: both arms held straight out, sleeves in the team colour, hands of its skin.
	The copies are made the first time each zombie is drawn and rebuilt with the other models.
*/

#ifdef __EMSCRIPTEN__

#include <stdlib.h>
#include <string.h>

#include "common.h"
#include "model.h"
#include "player.h"
#include "web_api.h"

enum { ZM_HEAD, ZM_TORSO, ZM_TORSOC, ZM_ARMS, ZM_LEG, ZM_LEGC, ZM_DEAD, ZM_COUNT };
#define ZM_SLOTS 32   // (ids above share a look: the browser host has 32 players at most)

static struct kv6_t zm[ZM_SLOTS][ZM_COUNT];
static unsigned char zm_made[ZM_SLOTS][ZM_COUNT];
static struct kv6_t arms_out;   // the arms held out, before each zombie's colours
static int arms_made;

static int zm_part(const struct kv6_t* m) {
	if(m == &model_playerhead) return ZM_HEAD;
	if(m == &model_playertorso) return ZM_TORSO;
	if(m == &model_playertorsoc) return ZM_TORSOC;
	if(m == &model_playerarms) return ZM_ARMS;
	if(m == &model_playerleg) return ZM_LEG;
	if(m == &model_playerlegc) return ZM_LEGC;
	if(m == &model_playerdead) return ZM_DEAD;
	return -1;
}

// voxel colours are 0x00RRGGBB as read from the file (kv6_load); the player's skin is a tan (d8a46c)
static int is_flesh(unsigned int c) {
	int r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
	return r > 150 && r > g && g > b && r - b > 60;
}

static unsigned int zrand(unsigned int* s) {
	*s = *s * 1103515245u + 12345u;
	return (*s >> 16) & 0x7FFF;
}

// the same order kv6_voxel_cmp (model.c) sorts by: greedy meshing looks neighbours up by it
static int voxel_order(const void* a, const void* b) {
	const struct kv6_voxel *A = a, *B = b;
	if(A->x != B->x) return A->x - B->x;
	if(A->y != B->y) return A->y - B->y;
	return B->z - A->z;
}

/* Two straight arms, sleeves (team colour) from the shoulders and hands at the end, where the
   game's arms model has its shoulders (x 0-1 and 10-11, the top two layers); the lighting of each
   voxel is taken from the nearest voxel of the original. */
static void make_arms_out(void) {
	const struct kv6_t* a = &model_playerarms;
	unsigned int skin = 0xD8A46C;
	for(int k = 0; k < a->voxel_count; k++)
		if(is_flesh(a->voxels[k].color & 0xFFFFFF))
			skin = a->voxels[k].color & 0xFFFFFF;
	arms_out = *a;
	arms_out.has_display_list = false;
	int top = a->zsiz - 1;   // (loaded z grows upwards)
	int n = 0, cap = 2 * 2 * 2 * a->ysiz;
	arms_out.voxels = malloc(sizeof(struct kv6_voxel) * cap);
	CHECK_ALLOCATION_ERROR(arms_out.voxels)
	for(int side = 0; side < 2; side++)
		for(int dx = 0; dx < 2; dx++)
			for(int y = 0; y < a->ysiz; y++)
				for(int dz = 0; dz < 2; dz++) {
					struct kv6_voxel* v = arms_out.voxels + n++;
					v->x = side ? a->xsiz - 1 - dx : dx;
					v->y = y;
					v->z = top - dz;
					int best = -1, bd = 1 << 30;
					for(int k = 0; k < a->voxel_count; k++) {
						const struct kv6_voxel* o = a->voxels + k;
						int ox = o->x > a->xsiz / 2 ? a->xsiz - 1 - o->x : o->x;
						int d = (ox - dx) * (ox - dx) * 4 + (o->y - y) * (o->y - y) + (o->z - v->z) * (o->z - v->z) * 4;
						if(d < bd) bd = d, best = k;
					}
					unsigned int light = best >= 0 ? a->voxels[best].color & 0xFF000000 : 0;
					v->color = light | (y >= a->ysiz - 3 ? skin : 0);   // (0: the team colour)
				}
	arms_out.voxel_count = n;
	// faces: open where no voxel of the new model is next to it
	for(int k = 0; k < n; k++) {
		struct kv6_voxel* v = arms_out.voxels + k;
		int near[6] = {0};
		for(int j = 0; j < n; j++) {
			struct kv6_voxel* o = arms_out.voxels + j;
			int dx = o->x - v->x, dy = o->y - v->y, dz = o->z - v->z;
			if(dy == 0 && dz == 0 && dx == -1) near[0] = 1;
			if(dy == 0 && dz == 0 && dx == 1) near[1] = 1;
			if(dx == 0 && dz == 0 && dy == -1) near[2] = 1;
			if(dx == 0 && dz == 0 && dy == 1) near[3] = 1;
			if(dx == 0 && dy == 0 && dz == 1) near[4] = 1;
			if(dx == 0 && dy == 0 && dz == -1) near[5] = 1;
		}
		static const int bit[6] = {KV6_VIS_NEG_X, KV6_VIS_POS_X, KV6_VIS_NEG_Z, KV6_VIS_POS_Z, KV6_VIS_POS_Y, KV6_VIS_NEG_Y};
		v->visfaces = 0;
		for(int f = 0; f < 6; f++)
			if(!near[f])
				v->visfaces |= bit[f];
	}
	qsort(arms_out.voxels, n, sizeof(struct kv6_voxel), voxel_order);
	arms_made = 1;
}

/* A zombie's copy of a model: skin pale green (a little uneven), and blood: a few splashes of a
   couple of voxels round random spots, and single drops, from a seed of the player's id */
static void make_zombie(struct kv6_t* dst, const struct kv6_t* src, int id, int part) {
	*dst = *src;
	dst->has_display_list = false;
	dst->voxels = malloc(sizeof(struct kv6_voxel) * (src->voxel_count ? src->voxel_count : 1));
	CHECK_ALLOCATION_ERROR(dst->voxels)
	memcpy(dst->voxels, src->voxels, sizeof(struct kv6_voxel) * src->voxel_count);
	unsigned int seed = 0x9E3779B9u ^ ((unsigned int)id * 2654435761u) ^ ((unsigned int)part * 40503u);
	for(int k = 0; k < dst->voxel_count; k++) {
		struct kv6_voxel* v = dst->voxels + k;
		if(!is_flesh(v->color & 0xFFFFFF))
			continue;
		int r = 150 + zrand(&seed) % 14, g = 190 + zrand(&seed) % 16, b = 132 + zrand(&seed) % 12;
		v->color = (v->color & 0xFF000000) | (r << 16) | (g << 8) | b;
	}
	if(!dst->voxel_count)
		return;
	static const unsigned int BLOOD[3] = {0x8A1010, 0x6E0A0A, 0xA01C14};
	int splashes = 1 + zrand(&seed) % 3 + dst->voxel_count / 150;
	for(int s = 0; s < splashes; s++) {
		const struct kv6_voxel* c = dst->voxels + zrand(&seed) % dst->voxel_count;
		int cx = c->x, cy = c->y, cz = c->z;
		for(int k = 0; k < dst->voxel_count; k++) {
			struct kv6_voxel* v = dst->voxels + k;
			int d = abs(v->x - cx) + abs(v->y - cy) + abs(v->z - cz);
			if(d <= 1 || (d == 2 && zrand(&seed) % 2))
				v->color = (v->color & 0xFF000000) | BLOOD[zrand(&seed) % 3];
		}
	}
	int drops = 2 + dst->voxel_count / 60;
	for(int s = 0; s < drops; s++) {
		struct kv6_voxel* v = dst->voxels + zrand(&seed) % dst->voxel_count;
		v->color = (v->color & 0xFF000000) | BLOOD[zrand(&seed) % 3];
	}
}

struct kv6_t* web_zombie_model(struct kv6_t* base, int id) {
	int part = zm_part(base);
	if(part < 0 || id < 0)
		return base;
	int slot = id % ZM_SLOTS;
	if(!zm_made[slot][part]) {
		const struct kv6_t* src = base;
		if(part == ZM_ARMS) {
			if(!arms_made)
				make_arms_out();
			src = &arms_out;
		}
		make_zombie(&zm[slot][part], src, slot, part);
		zm_made[slot][part] = 1;
	}
	return &zm[slot][part];
}

// with the other models (kv6_rebuild_complete): the meshes are made again on the next draw
void web_zombie_rebuild(void) {
	for(int s = 0; s < ZM_SLOTS; s++)
		for(int p = 0; p < ZM_COUNT; p++)
			if(zm_made[s][p])
				kv6_rebuild(&zm[s][p]);
}

#endif
