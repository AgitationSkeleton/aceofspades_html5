/*
	The SpadesX server in a browser Web Worker (web/host-worker.js).

	The worker writes /config.toml and the maps into the in-memory file system, runs main()
	(which sets the server up and returns), then calls host_tick() every few milliseconds.
	Packets come and go through hostserver/web/library_hostnet.js.

	Part of the Ace of Spades HTML5 port (GPL-3, like SpadesX).
*/
#include <emscripten.h>
#include <Server/Server.h>
#include <Server/Master.h>
#include <Util/Uthash.h>

static int host_ticks;   // (tests: host_peek field 30)
EMSCRIPTEN_KEEPALIVE void host_tick(void)
{
    host_ticks++;
    server_t* server = get_server();
    if (server->running)
        server_tick();
}

EMSCRIPTEN_KEEPALIVE int host_running(void)
{
    return get_server()->running;
}

EMSCRIPTEN_KEEPALIVE int host_players(void)
{
    return get_server()->protocol.num_players;
}

// For tests: one field of a player as the server sees it (0 team, 1 alive, 2 hp, 3-5 position x10,
// 6 state, 7 allow_killing, 8 the server's global_ak, 9 connected), or -9999 for no such player.
EMSCRIPTEN_KEEPALIVE int host_peek(int id, int field)
{
    server_t* server = get_server();
    if (field == 30)
        return host_ticks;
    player_t* p = NULL;
    uint8_t   key = (uint8_t) id;
    HASH_FIND(hh, server->players, &key, sizeof(key), p);
    if (!p)
        return -9999;
    switch (field) {
        case 0: return p->team;
        case 1: return p->alive;
        case 2: return p->hp;
        case 3: return (int) (p->movement.position.x * 10);
        case 4: return (int) (p->movement.position.y * 10);
        case 5: return (int) (p->movement.position.z * 10);
        case 6: return p->state;
        case 7: return p->allow_killing;
        case 8: return server->global_ak;
        case 9: return p->state != STATE_DISCONNECTED;
        case 20: case 21: case 22: case 23: case 24: case 25: case 26: { extern int hit_debug[8]; return hit_debug[field - 20]; }
    }
    return -9999;
}

EMSCRIPTEN_KEEPALIVE void host_stop(void)
{
    server_t* server = get_server();
    if (!server->running)
        return;
    server->running = 0;
    server_shutdown();
}

// No master server list in the browser (Master.c is not built)
void* master_keep_alive(void* server)
{
    (void) server;
    return NULL;
}

int master_connect(server_t* server, uint16_t port)
{
    (void) port;
    server->master.enable_master_connection = 0;
    return 0;
}

void master_update(server_t* server)
{
    (void) server;
}

// (Console.c is not built: no terminal console in the browser)
void handle_sigint(void) { }
