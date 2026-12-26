/*
 * The server's datagrams, for ENet (deps/enet/web.c), in the host's Web Worker.
 *
 * There is no UDP: every player is a "link" the page owns (a WebRTC data channel to another
 * device, or a direct in-page channel for the host's own players). The worker gives each link
 * a made-up IPv4 address 10.77.x.y, port 1, so ENet tells the players apart.
 *
 *   Module.hostSend(linkId, Uint8Array)   set by the worker: a datagram to a player
 *   Module.hostDeliver(linkId, Uint8Array) filled in here: a datagram from a player
 */

addToLibrary({
	$HOSTNET: {
		inbox: [],
		maxQueue: 4096,
		linkHost: function(id) {   // 10.77.(id >> 8).(id & 255), network byte order
			return (10 | (77 << 8) | (((id >> 8) & 255) << 16) | ((id & 255) << 24)) >>> 0;
		},
		hostLink: function(host) {
			if ((host & 255) !== 10 || ((host >>> 8) & 255) !== 77) return -1;
			return (((host >>> 16) & 255) << 8) | ((host >>> 24) & 255);
		},
	},

	relay_open__deps: ['$HOSTNET'],
	relay_open: function() {
		Module.hostDeliver = function(id, bytes) {
			if (HOSTNET.inbox.length >= HOSTNET.maxQueue) HOSTNET.inbox.shift();
			HOSTNET.inbox.push({ host: HOSTNET.linkHost(id), data: bytes });
		};
		return 1;
	},

	relay_send__deps: ['$HOSTNET'],
	relay_send: function(host, port, data, length) {
		var id = HOSTNET.hostLink(host >>> 0);
		if (id < 0 || !Module.hostSend) return;
		Module.hostSend(id, HEAPU8.slice(data, data + length));
	},

	relay_recv__deps: ['$HOSTNET'],
	relay_recv: function(data, maxLength, hostPtr, portPtr) {
		var p = HOSTNET.inbox.shift();
		if (!p) return 0;
		HEAPU32[hostPtr >> 2] = p.host;
		HEAP32[portPtr >> 2] = 1;
		if (p.data.length > maxLength) return -2;
		HEAPU8.set(p.data, data);
		return p.data.length;
	},

	relay_pending__deps: ['$HOSTNET'],
	relay_pending: function() {
		return HOSTNET.inbox.length > 0 ? 1 : 0;
	},

	relay_resolve: function(namePtr) {
		return 0;
	},

	relay_host_name: function(host, out, maxLength) {
		return 0;
	},
});
