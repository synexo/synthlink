'use strict';

// SPDX-License-Identifier: GPL-3.0-or-later
//
// Receive-side de-jitter buffer for the PCM link.
//
// Transmit is wall-clock paced; receive went straight from the socket into the
// demodulator. V.34/V.90 Phase 2 bounds absorb a constant round trip (measured
// once, as rtd) but not a varying one, so this turns variance into constant
// delay. The transport is TCP, so frames are only ever delayed: nothing is
// dropped and nothing invented. On underrun it stalls, un-primes and refills to
// depth, so one late burst does not leave the rest of the call unprotected.
// One file for browser and server, so both ends behave identically.
//
// SynthLink's own code, GPL-3.0-or-later.

(function (root) {

// 20 ms of 8 kHz mono a frame; the arithmetic is in samples.
const SR = 8000;
const BLOCK = 160;

// Release clock, as ModemDSP._txTick: well under the 20 ms frames it smooths.
const TICK_MS = 5;

// Frames per tick, so a stalled event loop's catch-up is not one burst.
const CATCHUP_FRAMES = 3;

// Slack above depth before draining: independent clocks creep the queue, and
// creeping up is unbounded latency nobody would notice.
const MAX_EXCESS_FRAMES = 3;

class RxJitter {
  /**
   * @param {object}   o
   * @param {number}   o.depthBlocks  frames to hold (20 ms each); 0 = pass through
   * @param {function} o.deliver      called with one frame, in order
   * @param {object}   [o.clock]      { now, setTimer, clearTimer }, the test seam
   */
  constructor({ depthBlocks, deliver, clock = null }) {
    this._deliver = deliver;
    this._depth = Math.max(0, Math.floor(depthBlocks || 0)) * BLOCK;   // samples
    this._clock = clock || {
      now: () => Date.now(),
      setTimer: (fn, ms) => setInterval(fn, ms),
      clearTimer: (t) => clearInterval(t),
    };
    this._q = [];
    this._queued = 0;            // samples held
    this._timer = null;
    this._primed = false;
    this._t0 = 0;
    this._released = 0;          // samples released since _t0
    this._stopped = false;
    // `stalls` is the one to watch: a deep enough buffer reaches data mode with none.
    this.stalls = 0;
    this.frames = 0;
  }

  /** True when this buffer is doing nothing at all. */
  get passthrough() { return this._depth === 0; }

  /** Samples currently held. */
  queued() { return this._queued; }

  /** A frame off the wire. Never drops it, never waits on anything. */
  push(f32) {
    if (this._stopped || !f32 || !f32.length) return;
    if (this.passthrough) { this._out(f32); return; }
    this._q.push(f32);
    this._queued += f32.length;
    // Priming spends the depth; every later frame inherits that offset.
    if (!this._primed && this._queued >= this._depth) this._prime();
  }

  /** Stop and drop the tail: an ended call has no demodulator to hand it to. */
  stop() {
    this._stopped = true;
    if (this._timer) { this._clock.clearTimer(this._timer); this._timer = null; }
    this._q.length = 0;
    this._queued = 0;
    this._primed = false;
  }

  _prime() {
    this._primed = true;
    this._t0 = this._clock.now();
    this._released = 0;
    if (!this._timer) this._timer = this._clock.setTimer(() => this._tick(), TICK_MS);
    this._tick();                // frame 0 is due at once; the depth is already paid
  }

  _tick() {
    if (this._stopped || !this._primed) return;
    // Frame k is due at t0 + k*20 ms; priming already took the delay.
    const elapsed = this._clock.now() - this._t0;
    const due = Math.floor(elapsed * SR / 1000) + BLOCK;
    let want = due - this._released;
    // Creep upward is drained rather than carried. See MAX_EXCESS_FRAMES.
    const excess = this._queued - (this._depth + MAX_EXCESS_FRAMES * BLOCK);
    if (excess > 0 && excess > want) want = excess;

    // Release only whole due frames, or the buffer runs a frame shallow.
    let frames = 0;
    while (this._q.length && frames < CATCHUP_FRAMES && want >= this._q[0].length) {
      const f = this._q.shift();
      this._queued -= f.length;
      this._released += f.length;
      want -= f.length;
      frames++;
      this._out(f);
    }

    // Underrun: nothing to release or invent; un-prime and refill to depth.
    if (want >= BLOCK && this._q.length === 0) {
      this.stalls++;
      this._primed = false;
      if (this._timer) { this._clock.clearTimer(this._timer); this._timer = null; }
    }
  }

  _out(f32) {
    this.frames++;
    this._deliver(f32);
  }
}

// A global for the browser (index.html loads it before the module).
if (typeof window !== 'undefined') window.RxJitter = RxJitter;
// And required by server.js off the same file on disk.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RxJitter, SR, BLOCK, TICK_MS, CATCHUP_FRAMES, MAX_EXCESS_FRAMES };
}

})(typeof globalThis !== 'undefined' ? globalThis : this);
