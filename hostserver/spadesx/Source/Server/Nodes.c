#include <Server/Structs/ServerStruct.h>
#include <Util/Checks/PositionChecks.h>
#include <Util/Log.h>
#include <Util/Alloc.h>

vector3i_t* get_neighbours(vector3i_t pos)
{
    static vector3i_t neighArray[6];

    static const vector3i_t offsets[6] = {{0, 0, -1}, {0, -1, 0}, {0, 1, 0}, {-1, 0, 0}, {1, 0, 0}, {0, 0, 1}};

    for (int i = 0; i < 6; i++) {
        neighArray[i].x = pos.x + offsets[i].x;
        neighArray[i].y = pos.y + offsets[i].y;
        neighArray[i].z = pos.z + offsets[i].z;
    }

    return neighArray;
}

#define NODE_RESERVE_SIZE 250000
vector3i_t* nodes = NULL;
int         nodePos;
int         nodesSize;
map_node_t* visitedMap;

static inline void saveNode(int x, int y, int z)
{
    nodes[nodePos].x = x;
    nodes[nodePos].y = y;
    nodes[nodePos].z = z;
    nodePos++;
}

static inline const vector3i_t* returnCurrentNode(void)
{
    return &nodes[--nodePos];
}

static inline void addNode(server_t* server, int x, int y, int z)
{
    if ((x >= 0 && x < server->s_map.map.size_x) && (y >= 0 && y < server->s_map.map.size_y) &&
        (z >= 0 && z < server->s_map.map.size_z))
    {
        if (mapvxl_is_solid(&server->s_map.map, x, y, z)) {
            saveNode(x, y, z);
        }
    }
}

#ifdef __EMSCRIPTEN__ // AOS_EXTRAS: the "block physics" rule
int extras_block_physics(void);
// AOS_EXTRAS: the browser host's own search for what a removed block held up. The stock one
// allocated 3 MB and a hash node for every block it visited, on every call, and a grenade makes ~160
// calls: on floating islands and in cities (pieces of thousands of blocks) the host stalled for
// seconds and players dropped. Here: one visited bit per map block, kept between calls (only the
// bits set are cleared after), the work stack kept too. And a cut-off piece past COLLAPSE_MAX
// blocks stays up (src/map.c has the same cap, so the clients agree on what falls).
#define COLLAPSE_MAX 10000
static uint8_t*    seen      = NULL;   // a bit per block (x, y, z), size_x * size_y * size_z bits
static int         seenSize  = 0;
static int*        touched   = NULL;   // the ids whose bits are set, to clear them after
static int         touchedN  = 0;
static int         touchedMax = 0;
static vector3i_t* stack     = NULL;
static int         stackMax  = 0;
static int check_node_fast(server_t* server, vector3i_t position)
{
    mapvxl_t* m = &server->s_map.map;
    int sx = m->size_x, sy = m->size_y, sz = m->size_z;
    int bits = sx * sy * sz;
    if (!seen || seenSize != bits) {
        free(seen);
        seen     = (uint8_t*) calloc((size_t) bits / 8 + 1, 1);
        seenSize = bits;
        if (!seen) { seenSize = 0; return 1; }   // (no memory: nothing falls)
    }
    if (!touched) { touchedMax = COLLAPSE_MAX + 64; touched = (int*) malloc(sizeof(int) * touchedMax); }
    if (!stack) { stackMax = 6 * (COLLAPSE_MAX + 64); stack = (vector3i_t*) malloc(sizeof(vector3i_t) * stackMax); }
    if (!touched || !stack) return 1;
    int sp = 0, grounded = 0;
    touchedN = 0;
    stack[sp++] = position;
    while (sp > 0) {
        vector3i_t p = stack[--sp];
        if (p.x < 0 || p.y < 0 || p.z < 0 || p.x >= sx || p.y >= sy || p.z >= sz) continue;
        if (!mapvxl_is_solid(m, p.x, p.y, p.z)) continue;
        if (p.z >= sz - 2) { grounded = 1; break; }
        int id = (p.x * sy + p.y) * sz + p.z;
        if (seen[id >> 3] & (1 << (id & 7))) continue;
        if (touchedN >= COLLAPSE_MAX) { grounded = 1; break; }   // (too big to fall)
        seen[id >> 3] |= (uint8_t) (1 << (id & 7));
        touched[touchedN++] = id;
        if (sp + 6 > stackMax) { grounded = 1; break; }   // (cannot happen: 6 a block, COLLAPSE_MAX blocks)
        // (pushed last, searched first: down towards the ground)
        stack[sp++] = (vector3i_t) {p.x, p.y, p.z - 1};
        stack[sp++] = (vector3i_t) {p.x, p.y - 1, p.z};
        stack[sp++] = (vector3i_t) {p.x, p.y + 1, p.z};
        stack[sp++] = (vector3i_t) {p.x - 1, p.y, p.z};
        stack[sp++] = (vector3i_t) {p.x + 1, p.y, p.z};
        stack[sp++] = (vector3i_t) {p.x, p.y, p.z + 1};
    }
    for (int i = 0; i < touchedN; i++) {
        int id = touched[i];
        seen[id >> 3] &= (uint8_t) ~(1 << (id & 7));
        if (!grounded) mapvxl_set_air(m, id / (sy * sz), (id / sz) % sy, id % sz);
    }
    return grounded;
}
#endif
uint8_t check_node(server_t* server, vector3i_t position)
{
#ifdef __EMSCRIPTEN__ // AOS_EXTRAS: off, a block cut off from the ground stays where it is
    if (!extras_block_physics())
        return 1;
#endif
    if (valid_pos_v3i(server, position) && mapvxl_is_solid(&server->s_map.map, position.x, position.y, position.z) == 0)
    {
        return 1;
    }
#ifdef __EMSCRIPTEN__ // AOS_EXTRAS: the fast search (above)
    return (uint8_t) check_node_fast(server, position);
#endif
    if (nodes == NULL) {
        nodes = (vector3i_t*) spadesx_malloc(sizeof(vector3i_t) * NODE_RESERVE_SIZE);
        nodesSize = NODE_RESERVE_SIZE;
    }
    nodePos    = 0;
    visitedMap = NULL;

    saveNode(position.x, position.y, position.z);

    while (nodePos > 0) {
        vector3i_t* old_nodes;
        if (nodePos >= nodesSize - 6) {
            nodesSize += NODE_RESERVE_SIZE;
            old_nodes = (vector3i_t*) realloc((void*) nodes, sizeof(vector3i_t) * nodesSize);
            if (!old_nodes) {
                free(nodes);
                return 0;
            }
            nodes = old_nodes;
        }
        const vector3i_t* currentNode = returnCurrentNode();
        position.z                    = currentNode->z;
        if (position.z >= server->s_map.map.size_z - 2) {
            if (visitedMap != NULL) {
                map_node_t* delNode;
                map_node_t* tmpNode;
                HASH_ITER(hh, visitedMap, delNode, tmpNode)
                {
                    HASH_DEL(visitedMap, delNode);
                    free(delNode);
                }
            }
            free(nodes);
            nodes = NULL;
            return 1;
        }
        position.x = currentNode->x;
        position.y = currentNode->y;

        // already visited?
        map_node_t* node;
        int         id = position.x * server->s_map.map.size_y * server->s_map.map.size_z +
                 position.y * server->s_map.map.size_z + position.z;
        HASH_FIND_INT(visitedMap, &id, node);
        if (node == NULL) {
            node          = (map_node_t*) spadesx_malloc(sizeof *node);
            node->pos     = position;
            node->visited = 1;
            node->id      = id;
            HASH_ADD_INT(visitedMap, id, node);
            addNode(server, position.x, position.y, position.z - 1);
            addNode(server, position.x, position.y - 1, position.z);
            addNode(server, position.x, position.y + 1, position.z);
            addNode(server, position.x - 1, position.y, position.z);
            addNode(server, position.x + 1, position.y, position.z);
            addNode(server, position.x, position.y, position.z + 1);
        }
    }

    map_node_t* Node;
    map_node_t* tmpNode;
    HASH_ITER(hh, visitedMap, Node, tmpNode)
    {
        vector3i_t block = {Node->pos.x, Node->pos.y, Node->pos.z};
        if (valid_pos_v3i(server, block)) {
            mapvxl_set_air(&server->s_map.map, Node->pos.x, Node->pos.y, Node->pos.z);
        }
        HASH_DEL(visitedMap, Node);
        free(Node);
    }
    free(nodes);
    nodes = NULL;
    return 0;
}
