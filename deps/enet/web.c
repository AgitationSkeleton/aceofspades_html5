/*
	ENet platform layer for the browser (replaces unix.c / win32.c).

	Browsers cannot send UDP. Every datagram ENet sends goes to JavaScript
	(src/web/library_relay.js), which wraps it as
	    [n: u8][n bytes: "host:port"][payload]
	and sends it over one WebSocket to a relay that forwards it as real UDP.
	Replies come back the same way and are queued until ENet polls for them.

	There is exactly one socket per page. Waiting never blocks: the game calls
	enet_host_service() with a timeout of 0 every frame.

	Host names (not dotted IPs) are given a placeholder address 240.0.x.y by
	the JS side, which keeps the name and puts it in the frame instead, so
	the relay resolves names, not the browser.

	ENet is MIT licensed; this file is part of the Ace of Spades HTML5 port.
*/

#define ENET_BUILDING_LIB 1
#include <stdio.h>
#include <string.h>
#include <emscripten.h>
#include "enet/enet.h"

extern int relay_open(void);
extern void relay_send(enet_uint32 host, int port, const void* data, int length);
extern int relay_recv(void* data, int max_length, enet_uint32* host, int* port);
extern int relay_pending(void);
extern enet_uint32 relay_resolve(const char* name);
extern int relay_host_name(enet_uint32 host, char* out, int max_length);

static enet_uint32 timeBase = 0;

int enet_initialize(void) {
	return 0;
}

void enet_deinitialize(void) { }

enet_uint32 enet_host_random_seed(void) {
	return (enet_uint32)(emscripten_get_now() * 1000.0);
}

enet_uint32 enet_time_get(void) {
	return (enet_uint32)emscripten_get_now() - timeBase;
}

void enet_time_set(enet_uint32 newTimeBase) {
	timeBase = (enet_uint32)emscripten_get_now() - newTimeBase;
}

static int parse_ipv4(const char* name, enet_uint32* out) {
	unsigned int a, b, c, d;
	char tail;
	if(sscanf(name, "%u.%u.%u.%u%c", &a, &b, &c, &d, &tail) != 4)
		return 0;
	if(a > 255 || b > 255 || c > 255 || d > 255)
		return 0;
	/* network byte order, as sin_addr.s_addr would hold it */
	*out = a | (b << 8) | (c << 16) | (d << 24);
	return 1;
}

int enet_address_set_host_ip(ENetAddress* address, const char* name) {
	return parse_ipv4(name, &address->host) ? 0 : -1;
}

int enet_address_set_host(ENetAddress* address, const char* name) {
	if(parse_ipv4(name, &address->host))
		return 0;
	enet_uint32 h = relay_resolve(name);
	if(!h)
		return -1;
	address->host = h;
	return 0;
}

int enet_address_get_host_ip(const ENetAddress* address, char* name, size_t nameLength) {
	enet_uint32 h = address->host;
	int n = snprintf(name, nameLength, "%u.%u.%u.%u", h & 255, (h >> 8) & 255, (h >> 16) & 255, (h >> 24) & 255);
	return (n < 0 || (size_t)n >= nameLength) ? -1 : 0;
}

int enet_address_get_host(const ENetAddress* address, char* name, size_t nameLength) {
	if(relay_host_name(address->host, name, (int)nameLength))
		return 0;
	return enet_address_get_host_ip(address, name, nameLength);
}

ENetSocket enet_socket_create(ENetSocketType type) {
	if(type != ENET_SOCKET_TYPE_DATAGRAM)
		return ENET_SOCKET_NULL;
	return relay_open() ? 1 : ENET_SOCKET_NULL;
}

int enet_socket_bind(ENetSocket socket, const ENetAddress* address) {
	return 0;
}

int enet_socket_get_address(ENetSocket socket, ENetAddress* address) {
	address->host = 0;
	address->port = 0;
	return 0;
}

int enet_socket_listen(ENetSocket socket, int backlog) {
	return -1;
}

int enet_socket_set_option(ENetSocket socket, ENetSocketOption option, int value) {
	return 0;
}

int enet_socket_get_option(ENetSocket socket, ENetSocketOption option, int* value) {
	*value = 0;
	return 0;
}

int enet_socket_connect(ENetSocket socket, const ENetAddress* address) {
	return -1;
}

ENetSocket enet_socket_accept(ENetSocket socket, ENetAddress* address) {
	return ENET_SOCKET_NULL;
}

int enet_socket_shutdown(ENetSocket socket, ENetSocketShutdown how) {
	return 0;
}

void enet_socket_destroy(ENetSocket socket) { }

int enet_socket_send(ENetSocket socket, const ENetAddress* address, const ENetBuffer* buffers, size_t bufferCount) {
	static enet_uint8 packet[ENET_PROTOCOL_MAXIMUM_MTU];
	size_t length = 0;

	if(address == NULL)
		return -1;

	for(size_t k = 0; k < bufferCount; k++) {
		if(length + buffers[k].dataLength > sizeof(packet))
			return -1;
		memcpy(packet + length, buffers[k].data, buffers[k].dataLength);
		length += buffers[k].dataLength;
	}

	relay_send(address->host, address->port, packet, (int)length);
	return (int)length;
}

int enet_socket_receive(ENetSocket socket, ENetAddress* address, ENetBuffer* buffers, size_t bufferCount) {
	enet_uint32 host = 0;
	int port = 0;

	/* ENet always receives into one buffer of ENET_PROTOCOL_MAXIMUM_MTU */
	if(bufferCount != 1)
		return -1;

	int length = relay_recv(buffers[0].data, (int)buffers[0].dataLength, &host, &port);
	if(length == -2)
		return -2; /* truncated */
	if(length <= 0)
		return 0;

	if(address != NULL) {
		address->host = host;
		address->port = (enet_uint16)port;
	}
	return length;
}

int enet_socketset_select(ENetSocket maxSocket, ENetSocketSet* readSet, ENetSocketSet* writeSet, enet_uint32 timeout) {
	return relay_pending() ? 1 : 0;
}

int enet_socket_wait(ENetSocket socket, enet_uint32* condition, enet_uint32 timeout) {
	/* Never blocks. Report a datagram if one is queued, else nothing. */
	if((*condition & ENET_SOCKET_WAIT_RECEIVE) && relay_pending()) {
		*condition = ENET_SOCKET_WAIT_RECEIVE;
		return 0;
	}
	*condition = ENET_SOCKET_WAIT_NONE;
	return 0;
}
