'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// A fixed-depth playout buffer for one RTP stream, on a clock slaved to the far
// end's: what a modem behind a packet network needs (and what nsdiald does, per
// libv90modem's line-interface notes). Packets are placed by RTP timestamp; audio
// that is missing when its turn comes is played as silence and a packet that comes
// after its turn is dropped, so the stream's timing never moves. The playout rate
// follows the far clock through a slow PI loop on the buffer's depth, so a clock
// offset within ±MAX_PPM never slips; past it, or after a burst deeper than the
// ceiling, whole blocks are dropped (counted as slips). Run dry with packets
// arriving late, it fills to its depth again before playing on (a reprime): the
// PI loop alone took minutes to refill it at 500 ppm. Pure: time comes in.

const SR = 8000;
const MAX_PPM = 500;
// About a 50 s time constant: smooth enough that line jitter does not wobble our
// pace (an estimate within ±20 ppm at 40 ms of jitter), quick enough for 500 ppm.
const KP = 2, KI = 0.05;
const SMOOTH_S = 10;                     // depth low-pass, seconds

class JitterBuffer {
  /**
   * @param {object} o
   * @param {number} o.depthMs   target depth (latency added), ms
   * @param {number} [o.maxMs]   ceiling past which blocks are dropped
   * @param {number} [o.block]   samples per block played
   * @param {number} [o.silence] the codeword played for missing audio
   */
  constructor({ depthMs = 60, maxMs, block = 160, silence = 0xff } = {}) {
    this.depth = Math.round(depthMs * SR / 1000);
    this.max = Math.round((maxMs || depthMs + 240) * SR / 1000);
    this.block = block; this.silence = silence;
    this.pkts = new Map();               // ts → octets
    this.playTs = null; this.endTs = null; this.started = false;
    this.ppm = 0; this._int = 0; this._depthF = null;
    this.stats = { packets: 0, late: 0, dup: 0, gapSamples: 0, gaps: 0, slips: 0, slipSamples: 0, resyncs: 0, reprimes: 0, minDepth: null, maxDepth: 0 };
  }

  /** A packet arrived: its RTP timestamp and payload octets. */
  push(ts, octets) {
    ts >>>= 0;
    if (this.playTs === null) { this.playTs = ts; this.endTs = ts; }
    let rel = ((ts - this.playTs) | 0);
    // A jump of seconds either way is a new stream (an SSRC change, a re-INVITE): follow it.
    if (rel < -SR * 2 || rel > SR * 4) { this._resync(ts); rel = 0; }
    if (rel + octets.length <= 0) {
      this.stats.late++;
      // Late into an empty buffer: the playout has run ahead of the stream (a host
      // stall played its catch-up before the packets queued behind it), and every
      // packet from here would be late too. Wait for the depth again: one silence,
      // then the stream. A real Conexant's V.34 call played on like that, 751 gaps
      // and 491 late packets, until the modem hung up (run 2026-12-02_17-47-40).
      // An outage is not this: nothing arrives late, and the stream resumes in step.
      if (this.started && this.level === 0) { this.started = false; this._depthF = null; this.stats.reprimes++; }
      return;
    }
    if (this.pkts.has(ts)) { this.stats.dup++; return; }
    this.stats.packets++;
    this.pkts.set(ts, octets);
    const end = (ts + octets.length) >>> 0;
    if (((end - this.endTs) | 0) > 0) this.endTs = end;
  }

  _resync(ts) {
    this.stats.resyncs++;
    this.pkts.clear(); this.playTs = ts; this.endTs = ts; this.started = false; this._depthF = null;
  }

  /** Samples buffered ahead of the playout point. */
  get level() { return this.playTs === null ? 0 : Math.max(0, (this.endTs - this.playTs) | 0); }

  /** The playout rate's correction, for the tick: samples due per sample of local time. */
  get rate() { return 1 + this.ppm * 1e-6; }

  /**
   * The next block to play. Before the buffer first reaches its depth, and while
   * nothing has arrived, the block is silence and the stream does not advance.
   * @returns {{octets:Buffer, gap:number}} gap: samples of it that were missing
   */
  pull() {
    const n = this.block;
    const lvl = this.level;
    if (!this.started) {
      if (this.playTs === null || lvl < this.depth) return { octets: Buffer.alloc(n, this.silence), gap: 0, waiting: true };
      this.started = true;
    }
    if (lvl > this.max) {                // a burst past the ceiling: drop back to the target
      const drop = (lvl - this.depth) - ((lvl - this.depth) % n);
      this._advance(drop); this.stats.slips++; this.stats.slipSamples += drop;
    }
    this._control();
    const out = Buffer.alloc(n, this.silence);
    let gap = 0;
    for (let i = 0; i < n;) {
      const at = (this.playTs + i) >>> 0;
      const hit = this._find(at);
      if (!hit) { gap++; i++; continue; }
      const [ts, o] = hit;
      const off = (at - ts) | 0, take = Math.min(o.length - off, n - i);
      o.copy(out, i, off, off + take);
      i += take;
    }
    this._advance(n);
    if (gap) { this.stats.gaps++; this.stats.gapSamples += gap; }
    return { octets: out, gap };
  }

  _find(at) {
    for (const [ts, o] of this.pkts) { const off = (at - ts) | 0; if (off >= 0 && off < o.length) return [ts, o]; }
    return null;
  }

  _advance(n) {
    this.playTs = (this.playTs + n) >>> 0;
    if (((this.endTs - this.playTs) | 0) < 0) this.endTs = this.playTs;
    for (const [ts, o] of this.pkts) if ((((ts + o.length) >>> 0) - this.playTs | 0) <= 0) this.pkts.delete(ts);
  }

  /** The PI loop: run the playout a little fast when the buffer is deep, slow when shallow. */
  _control() {
    const lvl = this.level, dt = this.block / SR;
    const a = dt / SMOOTH_S;
    this._depthF = this._depthF === null ? lvl : this._depthF + a * (lvl - this._depthF);
    const err = this._depthF - this.depth;
    this._int = Math.max(-MAX_PPM / KI, Math.min(MAX_PPM / KI, this._int + err * dt));
    this.ppm = Math.max(-MAX_PPM, Math.min(MAX_PPM, KP * err + KI * this._int));
    if (this.stats.minDepth === null || lvl < this.stats.minDepth) this.stats.minDepth = lvl;
    if (lvl > this.stats.maxDepth) this.stats.maxDepth = lvl;
  }
}

module.exports = { JitterBuffer };
