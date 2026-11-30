'use strict';
// tools/sip — DEVELOPMENT ONLY. One RTP session for the real-modem test tool,
// after synthmodem's src/rtp/RtpSession.js (GPL-2.0-or-later, same author; see
// NOTICE), cut down to what a modem call needs.
//
// The receive side keeps the far end's clock. Packets go to the modem in sequence
// order the moment they can, with no playout timer: the gateway's packet clock IS
// the line's sample clock, as a digital network's is, and this host's timers (poor
// on Windows) never touch it. A small reorder window holds an early packet until
// the one before it arrives. A packet still missing when the window is full is a
// loss: the modem gets that many samples of silence, so the sample clock does not
// slip, and the loss is counted and logged. A late or duplicate packet is dropped.
// Nothing is ever concealed or time-stretched.
//
// Packets of another payload type (Cisco NSE, telephone-event) are counted and
// dropped. A new SSRC, as after a re-INVITE, restarts the sequence.

const dgram = require('dgram');
const { EventEmitter } = require('events');
const { codec } = require('./G711');
const { makeLogger } = require('./logger');

const log = makeLogger('RTP');

class Rtp extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} [o.codec]    'PCMU' (default) or 'PCMA'
   * @param {number} [o.pt]       payload type (0 / 8)
   * @param {number} [o.reorder]  packets an early arrival may wait for the one before
   * @param {number|string} [o.ptime]  ms per packet we send (20), or 'mirror': the
   *   size of the gateway's own packets, one back for each that arrives. Mirroring
   *   looked the even stream to send, but through a real SPA2102 (30 ms packets) a
   *   Conexant read our 3429-baud signal at 4800 on every mirrored call and at
   *   33 600 on 20 ms ones (m62), so 20 is the default.
   */
  constructor({ codec: name = 'PCMU', pt = 0, reorder = 3, ptime = 20 } = {}) {
    super();
    this.setCodec(name, pt);
    this._reorder = reorder;
    this._mirror = ptime === 'mirror';
    this._spp = this._mirror ? null : ptime * 8;   // samples per packet we send (mirror: the first arrival's)
    this._sock = null; this._remote = null;
    this._seq = (Math.random() * 65536) | 0;
    this._ts = (Math.random() * 0x100000000) >>> 0;
    this._ssrc = (Math.random() * 0x100000000) >>> 0;
    this._rxSsrc = null; this._next = null; this._held = new Map();
    this._txPend = [];
    this.stats = { rxPackets: 0, rxSamples: 0, lost: 0, late: 0, otherPt: 0, ssrcChanges: 0, txPackets: 0, rxBytes: 0 };
  }

  setCodec(name, pt) { this._codecName = name; this._codec = codec(name); this._pt = pt; }
  get law() { return this._codec.law; }

  async open(port, host = '0.0.0.0') {
    this._sock = dgram.createSocket('udp4');
    this._sock.on('message', (m, r) => this._onPacket(m, r));
    this._sock.on('error', (e) => { log.error(`RTP socket: ${e.message}`); this.emit('error', e); });
    await new Promise((res, rej) => { this._sock.once('error', rej); this._sock.bind(port, host, res); });
    this.port = this._sock.address().port;
  }

  setRemote(addr, port) {
    if (this._remote && this._remote.addr === addr && this._remote.port === port) return;
    this._remote = { addr, port };
    log.debug(`RTP remote ${addr}:${port}`);
  }

  close() { if (this._sock) { try { this._sock.close(); } catch (_) {} this._sock = null; } }

  // ─── Receive ──────────────────────────────────────────────────────────────

  _onPacket(msg, rinfo) {
    if (msg.length < 12 || (msg[0] >> 6) !== 2) return;
    const cc = msg[0] & 0x0f, ext = (msg[0] >> 4) & 1, pad = (msg[0] >> 5) & 1;
    const pt = msg[1] & 0x7f, seq = msg.readUInt16BE(2), ssrc = msg.readUInt32BE(8);
    let off = 12 + cc * 4;
    if (ext) { if (off + 4 > msg.length) return; off += 4 + msg.readUInt16BE(off + 2) * 4; }
    let end = msg.length;
    if (pad) end -= msg[msg.length - 1];
    if (off >= end) return;
    if (pt !== this._pt) { this.stats.otherPt++; return; }
    if (this._mirror && !this._spp) this._spp = end - off;
    if (!this._remote) this.setRemote(rinfo.address, rinfo.port);

    if (ssrc !== this._rxSsrc) {
      if (this._rxSsrc !== null) { this.stats.ssrcChanges++; log.info(`RTP SSRC changed (${this._rxSsrc.toString(16)} → ${ssrc.toString(16)}): following the new stream`); }
      this._rxSsrc = ssrc; this._next = seq; this._held.clear();
    }
    const d = ((seq - this._next) << 16) >> 16;            // signed distance from expected
    if (d < 0) { this.stats.late++; return; }              // late or duplicate
    this._held.set(seq, msg.subarray(off, end));
    this._drain();
  }

  _drain() {
    for (;;) {
      const p = this._held.get(this._next);
      if (p) { this._held.delete(this._next); this._deliver(p); this._next = (this._next + 1) & 0xffff; continue; }
      if (this._held.size <= this._reorder) return;
      // The window is full and the expected packet never came: a loss. Fill it
      // with silence the length of the next packet held, so the clock runs on.
      let n = 160;
      for (let k = 1; k <= 64; k++) { const q = this._held.get((this._next + k) & 0xffff); if (q) { n = q.length; break; } }
      this.stats.lost++;
      log.warn(`RTP packet lost (seq ${this._next}): ${n} samples of silence in its place`);
      this._deliver(Buffer.alloc(n, this._codec.encode(new Float32Array(1))[0]));
      this._next = (this._next + 1) & 0xffff;
    }
  }

  _deliver(octets) {
    this.stats.rxPackets++; this.stats.rxSamples += octets.length; this.stats.rxBytes += octets.length;
    this.emit('audio', this._codec.decode(octets), octets);
  }

  // ─── Send ─────────────────────────────────────────────────────────────────

  /** Queue audio; whole packets go out at once. */
  send(f32) {
    if (!this._sock || !this._remote) return;
    const oct = this._codec.encode(f32);
    this.emit('sent', oct);
    this._sendOctets(oct);
  }

  /** Octets already encoded (RtpThread's queue): whole packets go out at once. */
  _sendOctets(oct) {
    if (!this._sock || !this._remote) return;
    this._txPend.push(oct);
    if (!this._spp) return;                     // mirroring, and nothing has arrived yet
    let have = 0; for (const b of this._txPend) have += b.length;
    if (have < this._spp) return;
    let all = Buffer.concat(this._txPend); this._txPend = [];
    while (all.length >= this._spp) { this._packet(all.subarray(0, this._spp)); all = all.subarray(this._spp); }
    if (all.length) this._txPend.push(Buffer.from(all));
  }

  _packet(payload) {
    const pkt = Buffer.allocUnsafe(12 + payload.length);
    pkt[0] = 0x80; pkt[1] = this._pt & 0x7f;
    pkt.writeUInt16BE(this._seq, 2); pkt.writeUInt32BE(this._ts, 4); pkt.writeUInt32BE(this._ssrc, 8);
    payload.copy(pkt, 12);
    this._seq = (this._seq + 1) & 0xffff; this._ts = (this._ts + payload.length) >>> 0;
    this.stats.txPackets++;
    this._sock.send(pkt, this._remote.port, this._remote.addr, (e) => { if (e) log.warn(`RTP send: ${e.message}`); });
  }
}

module.exports = { Rtp };
