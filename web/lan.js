// LAN games: a game server hosted in this browser (web/host-worker.js, SpadesX), and joining one.
//
// Host: the server runs in a Web Worker. The host's own players (splitscreen too) talk to it
// through in-page links. Other devices join through a room on the relay (/room, server/relay.mjs):
// the relay only passes the WebRTC set-up messages, then the game goes device to device over
// data channels (one per player, unordered and unreliable, like UDP; ENet does the rest). On
// networks that block device-to-device traffic, datagrams go through the room instead.
//
// Without the relay (no internet, or none wanted), devices pair by hand: the joiner shows a
// pairing code (its WebRTC offer, packed into about 100 bytes, as a QR code and as text), the
// host reads it with the camera or by pasting and shows its reply the same way. The game then
// goes straight over the Wi-Fi. Nothing but the two devices is involved.
//
// Every player link is { send(Uint8Array), onpacket(Uint8Array) }: the game page sets it as
// Module.lanLink (src/web/library_relay.js).
'use strict';

const LAN = (() => {
  const ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
  const DC_OPTS = { ordered: false, maxRetransmits: 0 };

  // ---- pairing codes: a data-channel offer/answer packed small enough for a QR code ----------
  // [1][type 0 offer | 1 answer, setup << 1][ufrag][pwd][sha-256 fingerprint: 32]
  //   [count] { [kind: 1 IPv4 | 2 IPv6 | 3 mDNS uuid | 4 name][address][port: u16] }
  const SETUPS = ['actpass', 'active', 'passive'];
  const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64 = (t) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

  function packDesc(desc) {
    const sdp = desc.sdp, out = [1];
    const line = (k) => (new RegExp(`^a=${k}:(.*)$`, 'm').exec(sdp) || [])[1]?.trim() || '';
    const str = (t) => { const b = new TextEncoder().encode(t); out.push(b.length, ...b); };
    out.push((desc.type === 'answer' ? 1 : 0) | (Math.max(0, SETUPS.indexOf(line('setup'))) << 1));
    str(line('ice-ufrag'));
    str(line('ice-pwd'));
    const fp = line('fingerprint').split(' ')[1] || '';
    out.push(...fp.split(':').map((h) => parseInt(h, 16)));
    const cands = [];
    for (const m of sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (host|srflx|prflx)/gmi)) {
      const [, addr, port] = m;
      let rec;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(addr)) rec = [1, ...addr.split('.').map(Number)];
      else if (/^[0-9a-f-]{36}\.local$/i.test(addr)) rec = [3, ...addr.slice(0, 36).replace(/-/g, '').match(/../g).map((h) => parseInt(h, 16))];
      else if (addr.includes(':')) {
        const [h, t = ''] = addr.split('::');
        const hs = h ? h.split(':') : [], ts = t ? t.split(':') : [];
        const g = [...hs, ...Array(8 - hs.length - ts.length).fill('0'), ...ts];
        rec = [2, ...g.flatMap((x) => { const v = parseInt(x, 16) || 0; return [v >> 8, v & 255]; })];
      } else { const b = new TextEncoder().encode(addr).slice(0, 60); rec = [4, b.length, ...b]; }
      rec.push(Number(port) >> 8, Number(port) & 255);
      if (cands.length < 8) cands.push(rec);
    }
    out.push(cands.length, ...cands.flat());
    return b64(Uint8Array.from(out));
  }

  function unpackDesc(code) {
    const b = unb64(String(code).replace(/\s+/g, ''));
    let i = 0;
    const byte = () => { if (i >= b.length) throw new Error('short'); return b[i++]; };
    const str = () => { const n = byte(); const t = new TextDecoder().decode(b.slice(i, i + n)); i += n; return t; };
    if (byte() !== 1) throw new Error('version');
    const f = byte();
    const type = f & 1 ? 'answer' : 'offer', setup = SETUPS[(f >> 1) & 3] || 'actpass';
    const ufrag = str(), pwd = str();
    const fp = Array.from(b.slice(i, i + 32), (v) => v.toString(16).padStart(2, '0').toUpperCase()).join(':');
    i += 32;
    const lines = [];
    const n = byte();
    for (let k = 0; k < n; k++) {
      const kind = byte();
      let addr;
      if (kind === 1) addr = [byte(), byte(), byte(), byte()].join('.');
      else if (kind === 2) { const g = []; for (let q = 0; q < 8; q++) g.push(((byte() << 8) | byte()).toString(16)); addr = g.join(':'); }
      else if (kind === 3) { const h = Array.from({ length: 16 }, () => byte().toString(16).padStart(2, '0')).join(''); addr = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`; }
      else if (kind === 4) { const m = byte(); addr = new TextDecoder().decode(b.slice(i, i + m)); i += m; }
      else throw new Error('candidate');
      const port = (byte() << 8) | byte();
      lines.push(`a=candidate:${k + 1} 1 udp ${2113937151 - k} ${addr} ${port} typ host`);
    }
    if (!ufrag || !pwd || fp.length !== 95) throw new Error('incomplete');
    const sdp = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', ...lines,
      `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, 'a=ice-options:trickle', `a=fingerprint:sha-256 ${fp}`,
      `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', ''].join('\r\n');
    return { type, sdp };
  }

  // the local description once its candidates are in (pairing codes carry them all at once)
  function gathered(pc, ms = 2500) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') { resolve(pc.localDescription); return; }
      const done = () => { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', check); resolve(pc.localDescription); };
      const check = () => { if (pc.iceGatheringState === 'complete') done(); };
      const t = setTimeout(done, ms);
      pc.addEventListener('icegatheringstatechange', check);
    });
  }

  function roomUrl() {
    const u = new URL(AOS.relayUrl().replace(/^ws/, 'http'));
    u.pathname = u.pathname.replace(/\/relay$/, '').replace(/\/+$/, '') + '/room';
    return u.toString().replace(/^http/, 'ws');
  }
  function roomsUrl() {
    const u = new URL(roomUrl().replace(/^ws/, 'http'));
    u.pathname = u.pathname.replace(/\/room$/, '/rooms');
    return u.toString();
  }

  // ---- hosting ------------------------------------------------------------------------------
  class Host {
    constructor(opts) {
      this.opts = opts;          // { name, mode, capLimit, map: {name, vxl, toml?}, motd }
      this.links = new Map();    // link id -> { onpacket, close? }
      this.nextLink = 1;
      this.peers = new Map();    // room peer id -> { pc, links: Map slot -> link id }
      this.code = null;
      this.players = 0;
      this.ready = false;
      this.onchange = null;      // (host) => void: code, players, errors
      this.error = '';
    }

    changed() { try { this.onchange?.(this); } catch (e) { console.error(e); } }

    start() {
      return new Promise((resolve, reject) => {
        this.worker = new Worker('host-worker.js');
        this.worker.onmessage = (ev) => {
          const m = ev.data;
          if (m.type === 'packet') this.links.get(m.id)?.onpacket?.(m.bytes);
          else if (m.type === 'ready') { this.ready = true; this.mapName = m.map; if (!this.opts.private) this.openRoom(); resolve(this); this.changed(); }
          else if (m.type === 'error') { this.error = m.message; reject(new Error(m.message)); this.changed(); }
          else if (m.type === 'status') { this.players = m.players; this.bots = m.bots || 0; if (m.running === false) this.ready = false; this.sendInfo(); this.changed(); }
          else if (m.type === 'rounds') { this.roundsDone = true; try { this.onrounds?.(this); } catch (e) { console.error(e); } }   // (the room's last round is over)
          else if (m.type === 'log') console.log('[host]', m.text);
        };
        this.worker.onerror = (e) => { this.error = 'The server failed: ' + (e.message || 'error'); reject(new Error(this.error)); this.changed(); };
        const map = this.opts.map;
        this.worker.postMessage({ type: 'start', config: this.opts, map }, map.vxl ? [map.vxl] : []);
      });
    }

    // a player link straight into the server (this browser's own players)
    localLink() {
      const id = this.nextLink++;
      const link = {
        send: (bytes) => this.worker?.postMessage({ type: 'packet', id, bytes }, [bytes.buffer]),
        onpacket: null,
      };
      this.links.set(id, link);
      return link;
    }

    info() {
      return { name: this.opts.name, map: this.mapName || this.opts.map.name, mode: this.opts.mode || 'ctf', players: this.players, max: 32 };
    }
    sendInfo() { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ t: 'info', info: this.info() })); }

    // the room on the relay: a code, and joiners' WebRTC set-up
    openRoom() {
      let ws;
      try { ws = new WebSocket(roomUrl()); } catch (e) { this.roomError = 'No relay for LAN rooms'; this.changed(); return; }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      ws.onopen = () => ws.send(JSON.stringify({ t: 'host', info: this.info() }));
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) { this.fromRoom(new Uint8Array(ev.data)); return; }
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.t === 'hosted') { this.code = m.code; this.roomError = ''; this.changed(); }
        else if (m.t === 'peer') this.addPeer(m.id);
        else if (m.t === 'signal') this.signal(m.from, m.data);
        else if (m.t === 'left') this.dropPeer(m.id);
        else if (m.t === 'error') { this.roomError = m.error === 'busy' ? 'Relay busy' : m.error; this.changed(); }
      };
      ws.onclose = () => {
        if (this.stopped) return;
        const had = !!this.code;
        this.code = null;
        this.roomError = had ? 'Relay lost: pair new players by code' : '';
        this.changed();
        setTimeout(() => {
          if (this.stopped) return;
          for (const id of [...this.peers.keys()]) if (id < 65536) this.dropPeer(id);
          this.openRoom();
        }, had ? 3000 : 15000);
      };
    }

    addPeer(id) {
      const pc = new RTCPeerConnection({ iceServers: ICE });
      const peer = { pc, links: new Map() };
      this.peers.set(id, peer);
      pc.onicecandidate = (e) => { if (e.candidate) this.sendSignal(id, { candidate: e.candidate.toJSON() }); };
      pc.ondatachannel = (e) => this.addChannel(id, e.channel);
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') console.warn('[host] peer', id, 'could not connect directly; using the relay'); };
    }

    // pairing by hand (no relay): a joiner's code in, the reply code out
    async pairManual(code) {
      const offer = unpackDesc(code);
      if (offer.type !== 'offer') throw new Error('That is a reply code, not a joining code');
      const id = 70000 + this.nextLink;   // (above room ids: never sent through the relay)
      const pc = new RTCPeerConnection({ iceServers: [] });
      this.peers.set(id, { pc, links: new Map() });
      pc.ondatachannel = (e) => this.addChannel(id, e.channel);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.dropPeer(id);
        this.changed();
      };
      await pc.setRemoteDescription(offer);
      await pc.setLocalDescription(await pc.createAnswer());
      return packDesc(await gathered(pc));
    }

    // one data channel per player on the joining device ('p1'..'p4')
    peerLink(id, slot) {
      const peer = this.peers.get(id);
      if (!peer) return null;
      let lid = peer.links.get(slot);
      if (!lid) {
        lid = this.nextLink++;
        peer.links.set(slot, lid);
        const link = {
          channel: null,
          // to the player: its data channel when open, else through the room
          onpacket: (bytes) => {
            if (link.channel?.readyState === 'open') { try { link.channel.send(bytes); return; } catch (e) { /* fall back */ } }
            if (this.ws?.readyState === 1 && id < 65536) {
              const f = new Uint8Array(3 + bytes.length);
              f[0] = id >> 8; f[1] = id & 255; f[2] = slot;
              f.set(bytes, 3);
              this.ws.send(f);
            }
          },
        };
        this.links.set(lid, link);
      }
      return lid;
    }

    addChannel(id, ch) {
      const slot = Number(/^p(\d)$/.exec(ch.label)?.[1]);
      if (!(slot >= 1 && slot <= 4)) { ch.close(); return; }
      const lid = this.peerLink(id, slot);
      const link = this.links.get(lid);
      if (!link) return;
      link.channel = ch;
      ch.binaryType = 'arraybuffer';
      ch.onmessage = (e) => this.worker.postMessage({ type: 'packet', id: lid, bytes: new Uint8Array(e.data) });
    }

    // room fallback, from a joiner: [peer id: u16][slot: u8][datagram]
    fromRoom(f) {
      if (f.length < 4) return;
      const id = (f[0] << 8) | f[1], slot = f[2];
      if (!(slot >= 1 && slot <= 4) || !this.peers.has(id)) return;
      const lid = this.peerLink(id, slot);
      this.worker.postMessage({ type: 'packet', id: lid, bytes: f.slice(3) });
    }

    async signal(id, data) {
      const peer = this.peers.get(id);
      if (!peer || !data) return;
      try {
        if (data.sdp) {
          await peer.pc.setRemoteDescription(data.sdp);
          if (data.sdp.type === 'offer') {
            await peer.pc.setLocalDescription(await peer.pc.createAnswer());
            this.sendSignal(id, { sdp: peer.pc.localDescription.toJSON() });
          }
        } else if (data.candidate) {
          await peer.pc.addIceCandidate(data.candidate);
        }
      } catch (e) { console.warn('[host] signal', e); }
    }
    sendSignal(to, data) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ t: 'signal', to, data })); }

    dropPeer(id) {
      const peer = this.peers.get(id);
      if (!peer) return;
      this.peers.delete(id);
      try { peer.pc.close(); } catch (e) { /* closed */ }
      // the server notices the silent players and times them out
      for (const lid of peer.links.values()) this.links.delete(lid);
    }

    stop() {
      this.stopped = true;
      try { this.ws?.close(); } catch (e) { /* closed */ }
      for (const id of [...this.peers.keys()]) this.dropPeer(id);
      this.worker?.postMessage({ type: 'stop' });
      setTimeout(() => this.worker?.terminate(), 500);
      this.links.clear();
    }
  }

  // ---- joining ------------------------------------------------------------------------------
  class Join {
    constructor(code) {
      this.code = String(code || '').toUpperCase();
      this.links = new Map();    // slot -> link
      this.info = null;
      this.onchange = null;
      this.error = '';
      this.direct = false;
    }

    changed() { try { this.onchange?.(this); } catch (e) { console.error(e); } }

    // resolves with the room's info once the host has the joiner, rejects if there is no room
    start(slots) {
      return new Promise((resolve, reject) => {
        let ws;
        try { ws = new WebSocket(roomUrl()); } catch (e) { reject(new Error('No relay for LAN rooms')); return; }
        ws.binaryType = 'arraybuffer';
        this.ws = ws;
        ws.onopen = () => ws.send(JSON.stringify({ t: 'join', code: this.code }));
        ws.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const f = new Uint8Array(ev.data);
            if (f.length > 1) this.links.get(f[0])?.onpacket?.(f.slice(1));   // room fallback: [slot][datagram]
            return;
          }
          let m;
          try { m = JSON.parse(ev.data); } catch (e) { return; }
          if (m.t === 'joined') { this.info = m.info; this.connect(slots); resolve(m.info); this.changed(); }
          else if (m.t === 'signal') this.signal(m.data);
          else if (m.t === 'error') {
            this.error = m.error === 'noroom' ? `Game ${this.code} not found` : m.error === 'full' ? 'That game is full' : m.error;
            reject(new Error(this.error)); this.changed();
          } else if (m.t === 'closed') { this.error = 'The host ended the game'; this.changed(); }
        };
        ws.onclose = () => { if (!this.info) reject(new Error('Could not reach the relay')); };
      });
    }

    // pairing by hand: this device's code to show the host; then acceptReply() with its reply
    async pairManual(slots) {
      this.manual = true;
      this.connect(slots, []);
      if (!this.pc) throw new Error('This browser has no WebRTC');
      await this.offered;
      return packDesc(await gathered(this.pc));
    }
    async acceptReply(code) {
      const answer = unpackDesc(code);
      if (answer.type !== 'answer') throw new Error('That is a joining code: show it to the host instead');
      await this.pc.setRemoteDescription(answer);
    }
    // resolves when every player's channel is open (pairing by hand has no fallback)
    opened(ms = 15000) {
      const chans = [...this.links.values()].map((l) => l.channel).filter(Boolean);
      return Promise.race([
        Promise.all(chans.map((c) => (c.readyState === 'open' ? 1 : new Promise((r) => c.addEventListener('open', r, { once: true }))))),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Could not connect. Are both devices on the same Wi-Fi?')), ms)),
      ]);
    }

    connect(slots, ice = ICE) {
      for (const slot of slots) this.link(slot);
      let pc;
      try { pc = new RTCPeerConnection({ iceServers: ice }); } catch (e) {
        console.warn('[join] no WebRTC here: the game goes through the relay', e);
        return;
      }
      this.pc = pc;
      pc.onicecandidate = (e) => { if (e.candidate) this.sendSignal({ candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { this.direct = pc.connectionState === 'connected'; this.changed(); };
      for (const slot of slots) {
        const ch = pc.createDataChannel('p' + slot, DC_OPTS);
        ch.binaryType = 'arraybuffer';
        const link = this.link(slot);
        link.channel = ch;
        ch.onmessage = (e) => link.onpacket?.(new Uint8Array(e.data));
      }
      this.offered = pc.createOffer().then((o) => pc.setLocalDescription(o)).then(() => { if (!this.manual) this.sendSignal({ sdp: pc.localDescription.toJSON() }); })
        .catch((e) => console.warn('[join] offer', e));
    }

    async signal(data) {
      if (!data || !this.pc) return;
      try {
        if (data.sdp) await this.pc.setRemoteDescription(data.sdp);
        else if (data.candidate) await this.pc.addIceCandidate(data.candidate);
      } catch (e) { console.warn('[join] signal', e); }
    }
    sendSignal(data) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ t: 'signal', data })); }

    // the link for this device's player `slot`: the data channel when open, else the room
    link(slot) {
      let link = this.links.get(slot);
      if (!link) {
        link = {
          channel: null,
          onpacket: null,
          send: (bytes) => {
            if (link.channel?.readyState === 'open') { try { link.channel.send(bytes); return; } catch (e) { /* fall back */ } }
            if (this.ws?.readyState === 1) {
              const f = new Uint8Array(1 + bytes.length);
              f[0] = slot;
              f.set(bytes, 1);
              this.ws.send(f);
            }
          },
        };
        this.links.set(slot, link);
      }
      return link;
    }

    stop() {
      try { this.pc?.close(); } catch (e) { /* closed */ }
      try { this.ws?.close(); } catch (e) { /* closed */ }
      this.links.clear();
    }
  }

  // games hosted on this network (same public address as this device, as the relay sees it)
  async function nearby() {
    const r = await fetch(roomsUrl(), { cache: 'no-store' });
    return (await r.json()).rooms || [];
  }

  async function bundledMap(name = 'Border_Hallway') {
    const [vxl, toml] = await Promise.all([
      fetch(`host/maps/${name}.vxl`).then((r) => { if (!r.ok) throw new Error('map ' + r.status); return r.arrayBuffer(); }),
      fetch(`host/maps/${name}.toml`).then((r) => (r.ok ? r.text() : null)),
    ]);
    return { name, vxl, toml };
  }

  return { Host, Join, nearby, bundledMap, roomUrl, roomsUrl, packDesc, unpackDesc };
})();
