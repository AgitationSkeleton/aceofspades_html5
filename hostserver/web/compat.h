/*
	Force-included into every SpadesX file in the browser build (hostserver/CMakeLists.txt).

	SpadesX is written against its IPv6 ENet fork (Extern/spadesx_enet), whose calls take an
	address type. The browser build uses the stock ENet 1.3.18 in deps/enet, with the same
	socket layer as the game (deps/enet/web.c), so map the fork's calls onto it. enet.h comes
	first so its own declarations are not touched by these macros.
*/
#ifndef HOSTSERVER_COMPAT_H
#define HOSTSERVER_COMPAT_H

#include <enet/enet.h>

#define ENET_ADDRESS_TYPE_IPV4 4
#define ENET_ADDRESS_TYPE_IPV6 6

// enet_host_create(type, address, peers, channels, in, out)
#define enet_host_create(type, ...) enet_host_create(__VA_ARGS__)
// enet_address_build_any(address, type)
#define enet_address_build_any(address, type) ((address)->host = ENET_HOST_ANY)
// enet_address_set_host(address, type, name)
#define enet_address_set_host(address, type, name) enet_address_set_host(address, name)

// Bots (extras.c) are players with no peer: sending to them, or disconnecting them, does nothing.
// (A failed send returns nonzero, and SpadesX then frees the packet itself.)
static inline int aos_peer_send(ENetPeer* peer, enet_uint8 channel, ENetPacket* packet)
{
	return peer ? enet_peer_send(peer, channel, packet) : -1;
}
static inline void aos_peer_disconnect(ENetPeer* peer, enet_uint32 data)
{
	if (peer) enet_peer_disconnect(peer, data);
}
static inline void aos_peer_disconnect_now(ENetPeer* peer, enet_uint32 data)
{
	if (peer) enet_peer_disconnect_now(peer, data);
}
#define enet_peer_send aos_peer_send
#define enet_peer_disconnect aos_peer_disconnect
#define enet_peer_disconnect_now aos_peer_disconnect_now

#include "extras.h"

#endif
