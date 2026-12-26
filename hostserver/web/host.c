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

EMSCRIPTEN_KEEPALIVE void host_tick(void)
{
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
