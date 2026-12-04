'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// One RTP session for a modem leg. After tools/sip/lib/Rtp.js (itself after
// synthmodem's src/rtp/RtpSession.js, GPL-2.0-or-later, same author; see NOTICE),
// with what a public service needs: a port range, and symmetric RTP.
//
// The far end's packets ARE the line's sample clock, so they go to the modem in
// sequence order with no playout timer; an early packet waits in a small reorder
// window, a packet still missing when it fills is a loss, played as silence so
// the clock does not slip. Sends go to where the far end's packets come FROM
// (latched on the first one): a caller behind NAT names a private address in its
// SDP that nothing outside can reach.

const dgram = require('dgram');
const { EventEmitter } = require('events');
const { codec, PAYLOAD_TYPES } = require('./G711');
const netsim = require('./netsim');

class Rtp extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.codec      'PCMU' | 'PCMA'
   * @param {number} [o.reorder]  packets an early arrival may wait for the one before
   * @param {number} [o.ptime]    ms per packet we send
   * @param {(addr:string)=>boolean} [o.allowed]  may we send to this address?
   */
  /**
   * @param {object} [o.sim]      parsed sipSimulateInternet: an internet between us
   *   and the far end (netsim.js)
   */
  constructor({ codec: name = 'PCMU', reorder = 3, ptime = 20, allowed = () => true, sim = null } = {}) {
    super();
    this.codecName = name;
    this._codec = codec(name);
    this._pt = PAYLOAD_TYPES[name];
    this._reorder = reorder;
    this._spp = ptime * 8;
    this._allowed = allowed;
    this._sim = netsim.paths(sim);
    this._sock = null; this._remote = null; this._latched = false;
    this._seq = (Math.random() * 65536) | 0;
    this._ts = (Math.random() * 0x100000000) >>> 0;
    this._ssrc = (Math.random() * 0x100000000) >>> 0;
    this._rxSsrc = null; this._next = null; this._held = new Map();
    this._txPend = []; this._txHave = 0;
    this.stats = { rxPackets: 0, rxSamples: 0, lost: 0, late: 0, otherPt: 0, ssrcChanges: 0, txPackets: 0, refused: 0 };
  }

  get law() { return this._codec.law; }

  /** The codec the far end answered with, before any audio has flowed. */
  setCodec(name) { this.codecName = name; this._codec = codec(name); this._pt = PAYLOAD_TYPES[name]; }

  /** Bind the first free even port in [lo, hi]. */
  async open(lo, hi, host = '0.0.0.0') {
    const ports = [];
    for (let p = lo + (lo & 1); p <= hi; p += 2) ports.push(p);
    const r = Math.floor(Math.random() * ports.length);
    for (const port of ports.slice(r).concat(ports.slice(0, r))) {
      const sock = dgram.createSocket('udp4');
      try {
        await new Promise((res, rej) => { sock.once('error', rej); sock.bind(port, host, res); });
      } catch (_) { try { sock.close(); } catch (__) {} continue; }
      this._sock = sock;
      sock.on('error', (e) => this.emit('error', e));
      sock.on('message', (m, r) => this._onPacket(m, r));
      this.port = sock.address().port;
      return this.port;
    }
    throw new Error(`no free RTP port in ${lo}-${hi}`);
  }

  /** Where the SDP says to send. Ignored if the address policy refuses it; a latch overrides it. */
  setRemote(addr, port, { relatch = false } = {}) {
    if (relatch) this._latched = false;
    if (this._latched || !addr || !(port > 0)) return false;
    if (!this._allowed(addr)) { this.stats.refused++; return false; }
    this._remote = { addr, port };
    return true;
  }

  get remote() { return this._remote; }

  close() {
    this._closed = true;
    for (const p of [this._sim.rx, this._sim.tx]) if (p) p.close();
    if (this._sock) { try { this._sock.close(); } catch (_) {} this._sock = null; }
    this.removeAllListeners('audio');
  }

  /** Packets the simulated internet lost, both ways. */
  get simLost() { return (this._sim.rx ? this._sim.rx.lost : 0) + (this._sim.tx ? this._sim.tx.lost : 0); }

  _onPacket(msg, rinfo) {
    if (this._sim.rx) { const m = Buffer.from(msg); return this._sim.rx.send(() => this._onPacketNow(m, rinfo)); }
    this._onPacketNow(msg, rinfo);
  }

  _onPacketNow(msg, rinfo) {
    if (this._closed) return;               // still in flight through the simulator
    if (msg.length < 12 || (msg[0] >> 6) !== 2) return;
    const cc = msg[0] & 0x0f, ext = (msg[0] >> 4) & 1, pad = (msg[0] >> 5) & 1;
    const pt = msg[1] & 0x7f, seq = msg.readUInt16BE(2), ssrc = msg.readUInt32BE(8);
    let off = 12 + cc * 4;
    if (ext) { if (off + 4 > msg.length) return; off += 4 + msg.readUInt16BE(off + 2) * 4; }
    let end = msg.length;
    if (pad) end -= msg[msg.length - 1];
    if (off >= end) return;
    if (pt !== this._pt) { this.stats.otherPt++; return; }
    if (this.listenerCount('packet')) this.emit('packet', msg.readUInt32BE(4), msg.subarray(off, end), rinfo);
    if (!this._latched && this._allowed(rinfo.address)) {
      this._latched = true;
      this._remote = { addr: rinfo.address, port: rinfo.port };
      this.emit('latched', this._remote);
    }
    if (ssrc !== this._rxSsrc) {
      if (this._rxSsrc !== null) this.stats.ssrcChanges++;
      this._rxSsrc = ssrc; this._next = seq; this._held.clear();
    }
    const d = ((seq - this._next) << 16) >> 16;
    if (d < 0) { this.stats.late++; return; }
    if (d > 64) { this._next = seq; this._held.clear(); }   // a jump, not a loss: follow it
    this._held.set(seq, msg.subarray(off, end));
    this._drain();
  }

  _drain() {
    for (;;) {
      const p = this._held.get(this._next);
      if (p) { this._held.delete(this._next); this._deliver(p); this._next = (this._next + 1) & 0xffff; continue; }
      if (this._held.size <= this._reorder) return;
      let n = 160;
      for (let k = 1; k <= 64; k++) { const q = this._held.get((this._next + k) & 0xffff); if (q) { n = q.length; break; } }
      this.stats.lost++;
      this._deliver(Buffer.alloc(n, this._codec.silence));
      this._next = (this._next + 1) & 0xffff;
    }
  }

  _deliver(octets) {
    this.stats.rxPackets++; this.stats.rxSamples += octets.length;
    this.emit('audio', this._codec.decode(octets), octets);
  }

  /** Audio out; whole packets go as soon as they are whole. */
  send(f32) {
    if (!this._sock || !this._remote) return;
    const oct = this._codec.encode(f32);
    if (this.listenerCount('sent')) this.emit('sent', oct);
    this._txPend.push(oct); this._txHave += oct.length;
    if (this._txHave < this._spp) return;
    let all = Buffer.concat(this._txPend); this._txPend = [];
    while (all.length >= this._spp) { this._packet(all.subarray(0, this._spp)); all = all.subarray(this._spp); }
    if (all.length) this._txPend.push(Buffer.from(all));
    this._txHave = all.length;
  }

  _packet(payload) {
    const pkt = Buffer.allocUnsafe(12 + payload.length);
    pkt[0] = 0x80; pkt[1] = this._pt;
    pkt.writeUInt16BE(this._seq, 2); pkt.writeUInt32BE(this._ts, 4); pkt.writeUInt32BE(this._ssrc, 8);
    payload.copy(pkt, 12);
    this._seq = (this._seq + 1) & 0xffff; this._ts = (this._ts + payload.length) >>> 0;
    this.stats.txPackets++;
    const to = this._remote;
    const go = () => { if (this._sock) this._sock.send(pkt, to.port, to.addr, () => {}); };
    if (this._sim.tx) this._sim.tx.send(go); else go();
  }
}

module.exports = { Rtp };
