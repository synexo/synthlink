'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// A server-side modem on one RTP leg, answering or calling, clocked by the far
// end's packets as a modem on a digital network is (as tools/sip/answer.js runs
// it on the bench). Until the first packet arrives this host's timer clocks it,
// so a calling modem's first packets can open the far end's NAT.

const { EventEmitter } = require('events');
const config = require('../../vendor/synthlink-config');
const { ModemDSP } = require('../../vendor/src/dsp/ModemDSP');
const { JitterBuffer } = require('./JitterBuffer');
const { codec } = require('./G711');

// Best first. A V.8 call settles among these; a caller without V.8 meets the
// answerer's legacy probe chain, and a calling modem hearing plain ANS falls
// back to the LAST entry, so V.22bis (which also takes V.22) closes the list.
const ANSWER = ['V90', 'V34', 'V32bis', 'V32', 'V22bis', 'V22', 'V23', 'V21'];
const CALL   = ['V90', 'V34', 'V32bis', 'V32', 'V23', 'V22', 'V21', 'V22bis'];
// A caller's own choice (the page's speed menu, AT+MS=<carrier>,<automode>,<min>,
// <max>), as a modem given it: with automode (V.8) it offers that modulation and
// every one below it that reaches <min>, and V.8 settles on the best both have;
// without, that modulation alone. V.34 and V.90 run V.8 either way, Bell 103 never.
const LADDER = ['V90', 'V34', 'V32bis', 'V32', 'V22bis', 'V22', 'V23', 'V21'];
const TOP = { V90: 56000, V34: 33600, V32bis: 14400, V32: 9600, V22bis: 2400, V22: 1200, V23: 1200, V21: 300, Bell103: 300 };
const NEEDS_V8 = ['V90', 'V34'];
/** V.34's ceiling for a <max> in bps: a multiple of 2400, 2400 to 33 600. */
function v34Ceiling(bps) {
  return Math.min(33600, Math.max(2400, Math.floor((+bps || 33600) / 2400) * 2400));
}
function callOffer(proto, { v8 = true, v42 = true, comp = true, minBps = 0, maxBps = null } = {}) {
  if (!TOP[proto]) return null;
  const useV8 = proto !== 'Bell103' && (v8 !== false || NEEDS_V8.includes(proto));
  const protocols = useV8 && LADDER.includes(proto)
    ? LADDER.slice(LADDER.indexOf(proto)).filter((p) => p === proto || TOP[p] >= (+minBps || 0))
    : [proto];
  return { protocols, v8: useV8, v42: v42 !== false, comp: comp !== false, v34Rate: v34Ceiling(proto === 'V34' ? maxBps : null) };
}

const RELEASE_BACKSTOP_MS = 3000;   // past ModemDSP's own 2 s of audio

class ModemLeg extends EventEmitter {
  /**
   * @param {'answer'|'originate'} role
   * @param {import('./Rtp').Rtp} rtp
   * @param {object} [o]
   * @param {'network'|'host'} [o.clock]  'host' stands in for a gateway in tests
   * @param {string[]} [o.protocols]  what V.8 may offer, best first
   * @param {number} [o.v34Rate]  V.34's ceiling in bps (v34Ceiling)
   * @param {boolean} [o.v8=true]  V.8 (a no-V.8 offer is one modulation, callOffer)
   * @param {boolean} [o.v42=true]  V.42 error control
   * @param {boolean} [o.comp=true]  V.42bis/V.44 compression under it
   * @param {number} [o.jitterMs]  > 0: a fixed playout buffer of this depth, and one
   *   steady tick, slaved to the far clock, for both directions; 0: each packet is
   *   played and answered as it arrives
   */
  constructor(role, rtp, { clock = 'network', protocols = null, v34Rate = 33600, v8 = true, v42 = true, comp = true, jitterMs = 0 } = {}) {
    super();
    this.role = role; this.rtp = rtp; this.clock = clock; this.protocols = protocols;
    this.v34Rate = v34Ceiling(v34Rate);
    this.v8 = v8 !== false; this.v42 = v42 !== false; this.comp = comp !== false;
    this.jb = clock === 'network' && jitterMs > 0 ? new JitterBuffer({ depthMs: jitterMs, silence: codec(rtp.codecName || 'PCMU').silence }) : null;
    this.dsp = null; this.info = null; this.ended = false; this._self = null;
  }

  /** Construct and start in one tick: the modem config is a shared singleton. */
  start() {
    const nat = config.modem.native;
    const list = this.protocols || (this.role === 'answer' ? ANSWER : CALL);
    nat.protocolPreference = list.slice();
    nat.v8ModulationModes = list.slice();
    nat.v34Rate = this.v34Rate;
    nat.v90Rate = 56000;
    nat.v90Law = this.rtp.law;
    nat.enableV8 = this.v8;
    nat.errorControl = { ...nat.errorControl, enabled: this.v42, compression: this.comp ? 'both' : 'none' };
    const dsp = this.dsp = new ModemDSP(this.role);
    dsp.on('audioOut', (f32) => { this.rtp.send(f32); this.emit('txblock'); });
    dsp.on('phase', (d) => this.emit('phase', d));
    dsp.on('connected', (info) => { this.info = info; this.emit('connected', info); });
    dsp.on('data', (buf) => this.emit('data', buf));
    dsp.on('silenceHangup', () => this.end('silence'));
    dsp.on('carrierLost', (e) => this.end(`no carrier (${e.why})`));
    dsp._handshake.on('handshake-failed', (e) => this.end(`handshake failed${e && e.reason ? ': ' + e.reason : ''}`));
    // The reply first, then what arrived: a packet's worth of transmit is owed
    // the moment one arrives, and a slow receive then runs in the gap after it.
    if (this.jb) return this._startBuffered(dsp);
    this.rtp.on('audio', (f32, octets) => {
      if (!this.dsp) return;
      this.emit('rx', octets);
      if (this.clock === 'network') {
        if (this._self) { clearInterval(this._self); this._self = null; }
        this.dsp.clockTx(f32.length);
      }
      this.dsp.receiveAudio(f32);
    });
    if (this.clock === 'host') { dsp.start(); return; }
    dsp.start({ txClock: 'external' });
    this._self = setInterval(() => { if (this.dsp) this.dsp.clockTx(160); }, 20);
  }

  /** Buffered: packets into the buffer; every block due, our transmit then what it held. */
  _startBuffered(dsp) {
    const jb = this.jb, c = codec(this.rtp.codecName || 'PCMU');
    this.rtp.on('packet', (ts, octets) => jb.push(ts, Buffer.from(octets)));
    dsp.start({ txClock: 'external' });
    let last = process.hrtime.bigint(), credit = 0;
    this._self = setInterval(() => {
      const now = process.hrtime.bigint();
      credit += Number(now - last) / 125000 * jb.rate;       // ns → samples
      last = now;
      if (credit > 8000) credit = 8000;                       // a host stall: catch up a second at most
      // After this turn's I/O: behind a stall, the packets that arrived during it
      // are queued on the socket, and a timer runs before them. Played first, the
      // catch-up was all gaps and those packets all late.
      setImmediate(() => {
        while (credit >= jb.block && this.dsp) {
          credit -= jb.block;
          const { octets } = jb.pull();
          this.emit('rx', octets);
          this.dsp.clockTx(jb.block);
          this.dsp.receiveAudio(c.decode(octets));
        }
      });
    }, 5);
  }

  /** The buffer's account of the call, for a log line; '' unbuffered. */
  jitterText() {
    if (!this.jb) return '';
    const s = this.jb.stats;
    return `buffer ${(this.jb.depth / 8).toFixed(0)} ms: ${s.gaps} gaps (${s.gapSamples} samples), ${s.late} late, ${s.dup} duplicate, ` +
           `${s.slips} slips, ${s.resyncs} resyncs, ${s.reprimes} reprimes, depth ${((s.minDepth || 0) / 8).toFixed(0)}..${(s.maxDepth / 8).toFixed(0)} ms, far clock ${this.jb.ppm.toFixed(0)} ppm`;
  }

  get connected() { return !!(this.dsp && this.dsp.connected); }
  get txPending() { return this.dsp ? (this.dsp.txPending || 0) : 0; }
  write(buf) { if (this.dsp && this.dsp.connected) this.dsp.write(Buffer.from(buf)); }

  /** ATH: V.42's release first, while the leg still runs; then `done` (which ends it). */
  hangup(done) {
    if (this.ended || !this.dsp) { done(); return; }
    // A network-clocked modem stops counting when the far end stops sending.
    let once = false;
    const fin = () => { if (!once) { once = true; clearTimeout(t); done(); } };
    const t = setTimeout(fin, RELEASE_BACKSTOP_MS);
    this.dsp.hangup(fin);
  }

  end(why) {
    if (this.ended) return;
    this.ended = true;
    if (this._self) { clearInterval(this._self); this._self = null; }
    if (this.dsp) { try { this.dsp.stop(); } catch (_) {} this.dsp = null; }
    this.emit('end', why);
  }
}

module.exports = { ModemLeg, ANSWER, CALL, callOffer, v34Ceiling };
