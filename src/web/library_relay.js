/*
 * UDP over a WebSocket relay, for ENet (deps/enet/web.c).
 *
 * Frame, both ways (binary WebSocket message):
 *   [n: u8][n bytes: ASCII "host:port"][UDP payload]
 * n = 0 is a control message from the relay: JSON text, e.g.
 *   {"error":"denied"|"rate"|"size"|"resolve","addr":"host:port"}
 *
 * The page sets Module.relayUrl before the game starts. It can watch
 * Module.onRelayEvent(type, detail) for 'open', 'close' and 'error'.
 *
 * LAN games (a server hosted in a browser): the page sets Module.lanLink instead, an object
 * with send(Uint8Array) and an onpacket(Uint8Array) slot that this library fills in. Every
 * datagram then goes to that link, whatever its address, and replies come back stamped with
 * the address ENet last sent to (ENet drops datagrams from any other address).
 */

addToLibrary({
	$RELAY: {
		ws: null,
		open: false,
		outbox: [],
		inbox: [],
		names: [],          // index -> host name
		nameIds: {},        // host name -> placeholder host (u32, network order)
		maxQueue: 512,

		event: function(type, detail) {
			if (Module.onRelayEvent) {
				try { Module.onRelayEvent(type, detail); } catch (e) { console.error(e); }
			}
		},

		hostString: function(host) {
			if ((host & 255) === 240 && ((host >>> 8) & 255) === 0) {
				var idx = (((host >>> 16) & 255) << 8) | ((host >>> 24) & 255);
				if (RELAY.names[idx] !== undefined) return RELAY.names[idx];
			}
			return (host & 255) + '.' + ((host >>> 8) & 255) + '.' + ((host >>> 16) & 255) + '.' + ((host >>> 24) & 255);
		},

		parseHost: function(text) {
			if (Object.prototype.hasOwnProperty.call(RELAY.nameIds, text)) return RELAY.nameIds[text];
			var m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
			if (!m) return 0;
			return (m[1] | (m[2] << 8) | (m[3] << 16) | (m[4] << 24)) >>> 0;
		},

		lanTo: null,        // { host, port } last sent to over Module.lanLink

		connectLan: function() {
			var link = Module.lanLink;
			link.onpacket = function(bytes) {
				if (!RELAY.lanTo) return;
				if (RELAY.inbox.length >= RELAY.maxQueue) RELAY.inbox.shift();
				RELAY.inbox.push({ host: RELAY.lanTo.host, port: RELAY.lanTo.port, data: bytes });
			};
			RELAY.ws = link;   // (marks the socket as open)
			RELAY.open = true;
			RELAY.event('open', { lan: true });
			return true;
		},

		connect: function() {
			if (Module.lanLink) return RELAY.connectLan();
			var url = Module.relayUrl;
			if (!url) {
				RELAY.event('error', { error: 'norelay' });
				return false;
			}
			var ws;
			try {
				ws = new WebSocket(url);
			} catch (e) {
				RELAY.event('error', { error: 'connect', message: String(e) });
				return false;
			}
			ws.binaryType = 'arraybuffer';
			ws.onopen = function() {
				RELAY.open = true;
				var out = RELAY.outbox;
				RELAY.outbox = [];
				for (var i = 0; i < out.length; i++) ws.send(out[i]);
				RELAY.event('open', {});
			};
			ws.onmessage = function(ev) {
				if (!(ev.data instanceof ArrayBuffer)) return;
				var bytes = new Uint8Array(ev.data);
				if (bytes.length < 1) return;
				var n = bytes[0];
				if (n === 0) {
					var info = {};
					try { info = JSON.parse(new TextDecoder().decode(bytes.subarray(1))); } catch (e) { }
					RELAY.event('error', info);
					return;
				}
				if (bytes.length < 1 + n) return;
				var addr = new TextDecoder().decode(bytes.subarray(1, 1 + n));
				var colon = addr.lastIndexOf(':');
				if (colon < 0) return;
				var host = RELAY.parseHost(addr.substring(0, colon));
				var port = parseInt(addr.substring(colon + 1), 10) | 0;
				if (RELAY.inbox.length >= RELAY.maxQueue) RELAY.inbox.shift();
				RELAY.inbox.push({ host: host, port: port, data: bytes.subarray(1 + n) });
			};
			ws.onclose = function(ev) {
				RELAY.open = false;
				RELAY.ws = null;
				RELAY.event('close', { code: ev.code, reason: ev.reason });
			};
			ws.onerror = function() {
				RELAY.event('error', { error: 'socket' });
			};
			RELAY.ws = ws;
			return true;
		},
	},

	relay_open__deps: ['$RELAY'],
	relay_open: function() {
		if (RELAY.ws) return 1;
		return RELAY.connect() ? 1 : 0;
	},

	relay_send__deps: ['$RELAY'],
	relay_send: function(host, port, data, length) {
		if (Module.lanLink) {
			if (!RELAY.ws) RELAY.connect();
			RELAY.lanTo = { host: host >>> 0, port: port };
			Module.lanLink.send(HEAPU8.slice(data, data + length));
			return;
		}
		var addr = new TextEncoder().encode(RELAY.hostString(host >>> 0) + ':' + port);
		if (addr.length > 255) return;
		var frame = new Uint8Array(1 + addr.length + length);
		frame[0] = addr.length;
		frame.set(addr, 1);
		frame.set(HEAPU8.subarray(data, data + length), 1 + addr.length);
		if (!RELAY.ws) RELAY.connect();
		if (RELAY.open && RELAY.ws) {
			RELAY.ws.send(frame);
		} else if (RELAY.outbox.length < RELAY.maxQueue) {
			RELAY.outbox.push(frame);
		}
	},

	relay_recv__deps: ['$RELAY'],
	relay_recv: function(data, maxLength, hostPtr, portPtr) {
		var p = RELAY.inbox.shift();
		if (!p) return 0;
		HEAPU32[hostPtr >> 2] = p.host;
		HEAP32[portPtr >> 2] = p.port;
		if (p.data.length > maxLength) return -2;
		HEAPU8.set(p.data, data);
		return p.data.length;
	},

	relay_pending__deps: ['$RELAY'],
	relay_pending: function() {
		return RELAY.inbox.length > 0 ? 1 : 0;
	},

	relay_resolve__deps: ['$RELAY'],
	relay_resolve: function(namePtr) {
		var name = UTF8ToString(namePtr).trim().toLowerCase();
		if (!name || name.length > 200) return 0;
		if (Object.prototype.hasOwnProperty.call(RELAY.nameIds, name)) return RELAY.nameIds[name];
		var idx = RELAY.names.length;
		if (idx > 0xFFFF) return 0;
		RELAY.names.push(name);
		var host = (240 | (0 << 8) | (((idx >> 8) & 255) << 16) | ((idx & 255) << 24)) >>> 0;
		RELAY.nameIds[name] = host;
		return host;
	},

	relay_host_name__deps: ['$RELAY'],
	relay_host_name: function(host, out, maxLength) {
		host >>>= 0;
		if ((host & 255) !== 240 || ((host >>> 8) & 255) !== 0) return 0;
		var idx = (((host >>> 16) & 255) << 8) | ((host >>> 24) & 255);
		var name = RELAY.names[idx];
		if (name === undefined) return 0;
		stringToUTF8(name, out, maxLength);
		return 1;
	},
});
