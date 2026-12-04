'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// A simulated internet for RTP: what site.json's sipSimulateInternet (and
// tools/sip/answer.js --sim) put between a SIP caller and our modem, for testing a
// LAN ATA as if it were far away. Nothing here runs unless that is set.
//
// One Path per direction. Each packet is lost with probability `loss` %, else
// delivered `delay` ms later plus a jitter of 0..`jitter` ms. By default the
// jitter WANDERS (each packet's moves a step from the last one's) and packets
// keep their order, a late one holding back those behind it: what a congested
// route does. `reorder=1` gives every packet its own jitter instead, so with 20 ms
// packets and 40 ms of jitter about a third arrive out of order. Real routes do
// that rarely, and it was the first model here: through a Linksys SPA2102 its
// reordered stream broke V.34 and V.90 at the ATA while our own receive side,
// behind our jitter buffer, saw nothing wrong (run 2026-12-02_17-00-10).
// `dir=rx` or `dir=tx` simulates one direction only (rx: toward us). `burst=N`
// loses packets N at a time (a Wi-Fi retry storm, a satellite handover): the loss
// rate is still `loss` %, in fewer, longer holes.

// Each packet's jitter moves at most this fraction of the range from the last.
const WANDER = 0.25;

class Path {
  /** @param {{delayMs, jitterMs, lossPct, reorder}} spec */
  constructor(spec) {
    this.spec = spec;
    this.lost = 0;
    this._j = Math.random() * spec.jitterMs;
    this._last = 0;          // the latest arrival scheduled (ms, performance.now())
    this._q = [];            // [{at, fn}] in arrival order (in-order mode)
    this._timer = null;
    this._burstLeft = 0;     // packets still to lose in the current hole
  }

  /** Deliver `fn` as the network would: later, or never. */
  send(fn) {
    const s = this.spec;
    const burst = s.burst || 1;
    if (this._burstLeft > 0) { this._burstLeft--; this.lost++; return; }
    if (Math.random() * 100 < s.lossPct / burst) { this._burstLeft = burst - 1; this.lost++; return; }
    if (s.reorder) { setTimeout(fn, s.delayMs + Math.random() * s.jitterMs); return; }
    const step = (Math.random() * 2 - 1) * WANDER * s.jitterMs;
    this._j = Math.min(s.jitterMs, Math.max(0, this._j + step));
    const at = Math.max(this._last, performance.now() + s.delayMs + this._j);
    this._last = at;
    this._q.push({ at, fn });
    if (!this._timer) this._arm();
  }

  _arm() {
    const head = this._q[0];
    this._timer = setTimeout(() => {
      this._timer = null;
      const now = performance.now();
      while (this._q.length && this._q[0].at <= now + 0.5) this._q.shift().fn();
      if (this._q.length) this._arm();
    }, Math.max(0, head.at - performance.now()));
  }

  close() { if (this._timer) clearTimeout(this._timer); this._timer = null; this._q = []; }
}

/** Both directions from one parsed spec (lib/site.js parseSimSpec); a null path is a clean one. */
function paths(spec) {
  if (!spec || !(spec.delayMs || spec.jitterMs || spec.lossPct)) return { rx: null, tx: null };
  const dir = spec.dir || 'both';
  return {
    rx: dir === 'tx' ? null : new Path(spec),
    tx: dir === 'rx' ? null : new Path(spec),
  };
}

/** The spec as a log line. */
function describe(spec) {
  return `delay ${spec.delayMs} ms, jitter ${spec.jitterMs} ms ${spec.reorder ? 'per packet (reordering)' : 'wandering, in order'}, ` +
    `loss ${spec.lossPct} %${(spec.burst || 1) > 1 ? ` in holes of ${spec.burst} packets` : ''}, ${({ both: 'both directions', rx: 'toward us only', tx: 'toward the caller only' })[spec.dir || 'both']}`;
}

module.exports = { Path, paths, describe };
