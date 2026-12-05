'use strict';

/*!
 * @license
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Copyright (C) 2026 Joseph Quinn
 *
 * The loss watch and the dense resync (freeze every loop when the errors climb
 * well above what they had settled to, then read the symbols after the loss again
 * from the stored samples at every fraction of a symbol and every phase in a quarter
 * turn, and take up at whichever reads back as the constellation) are adapted from
 * BinModem <https://github.com/CasualArclamp/BinModem>, crates/dsp/src/qam/resync.rs
 * and qam/mod.rs, at commit 623f935e28fe6de3a8a4f41492feb46e1bb86c3a of
 * <https://github.com/synexo/BinModem>. Copyright the BinModem authors;
 * GPL-3.0-or-later. See NOTICE.
 */

/**
 * Resync.js — a data receiver's recovery from a step in the far signal (a far clock
 * that slips a sample, a jitter buffer): no tracking loop follows a step, so it searches.
 */

const WINDOW = 64;          // symbols the search judges, all after the loss
const LEAD = 4;             // symbols after the loss before the window starts
const STEPS = 16;           // timing steps a half symbol, either side
const PHASE_STEP = 3;       // degrees, across a quarter turn; the fine search halves the rest
const FINE = 8;             // finer steps between two coarse ones
const RISE = 2.5;           // loss: errors this many times what they settled to
const FLOOR = 0.15;         // ... and this fraction of the constellation's spacing
const SHORT = 16, SLOW = 100;

/** Nearest point of a constellation through a grid of candidate lists, built as used. */
class Nearest {
  constructor(pts, cell) {
    let r = 0;
    for (const a of pts) r = Math.max(r, Math.abs(a.i), Math.abs(a.q));
    this.pts = pts; this.cell = cell; this.r = r + 2 * this.cell;
    this.n = Math.ceil(2 * this.r / this.cell);
    this.grid = new Array(this.n * this.n).fill(null);
    this.built = 0;
  }

  _list(x, y) {
    const cx = -this.r + (x + 0.5) * this.cell, cy = -this.r + (y + 0.5) * this.cell;
    let best = Infinity;
    for (const p of this.pts) best = Math.min(best, (p.i - cx) ** 2 + (p.q - cy) ** 2);
    const reach = (Math.sqrt(best) + this.cell * Math.SQRT2) ** 2, out = [];
    for (const p of this.pts) if ((p.i - cx) ** 2 + (p.q - cy) ** 2 <= reach) out.push(p);
    this.built++;
    return (this.grid[y * this.n + x] = out);
  }

  /** The squared distance to the nearest point to (i, q), which is left in `p`. */
  find(i, q) {
    const x = Math.floor((i + this.r) / this.cell), y = Math.floor((q + this.r) / this.cell);
    const list = x >= 0 && y >= 0 && x < this.n && y < this.n ? this.grid[y * this.n + x] || this._list(x, y) : this.pts;
    let bd = Infinity, bp = null;
    for (const p of list) { const e = (i - p.i) ** 2 + (q - p.q) ** 2; if (e < bd) { bd = e; bp = p; } }
    this.p = bp;
    return bd;
  }
}

const nearestCache = new WeakMap();
function nearestFor(pts, cell) {
  let n = nearestCache.get(pts);
  if (!n) { n = new Nearest(pts, cell); nearestCache.set(pts, n); }
  return n;
}

class Resync {
  /** sps: samples a symbol; L: the equaliser's reach either side (SymbolEqualizer). */
  constructor(sps, L) {
    this.sps = sps; this.L = L;
    this.settled = null; this.short = null; this.seen = 0;
    this.lostAt = null; this.saved = null; this._job = null; this.result = null;
    this.resyncs = 0; this.failures = 0; this._credit = 0;
  }

  get lost() { return this.lostAt !== null; }

  /** One symbol's distance from the nearest point: true where the signal was lost. */
  watch(d, spacing, symIdx) {
    if (this.lostAt !== null) return false;
    this.seen++;
    this.short = this.short === null ? d : this.short + (d - this.short) / SHORT;
    if (this.seen > WINDOW && this.settled !== null && this.short > RISE * this.settled && this.short > FLOOR * spacing) {
      this.lostAt = symIdx;
      return true;
    }
    if (this.settled === null || d < 3 * this.settled) this.settled = this.settled === null ? d : this.settled + (d - this.settled) / SLOW;
    return false;
  }

  get due() { return this.lostAt === null ? Infinity : this.lostAt + LEAD + WINDOW; }

  /** sym(pos): the matched filter at a sample; symbol k sits at base + k·sps; now(): the symbol being decided. */
  begin({ sym, w, base, pts, spacing, now }) {
    this.result = null;
    this._job = this._search(sym, Float64Array.from(w), base, pts, spacing, now);
  }

  get busy() { return !!this._job; }

  /** Run the search for about `budget` units (about a nanosecond each); its result once it ends. */
  step(budget) {
    this._credit = Math.min(this._credit + budget, budget);
    while (this._job && this._credit > 0) {
      const r = this._job.next();
      if (r.done) { this._job = null; this.result = r.value; } else this._credit -= r.value;
    }
    return this.result;
  }

  end(taken) {
    if (taken) { this.resyncs++; this.failures = 0; } else this.failures++;
    this.lostAt = null; this._job = null; this.result = null; this._credit = 0;
    this.short = this.settled;
  }

  reset() {
    this.settled = null; this.short = null; this.seen = 0; this.lostAt = null;
    this.saved = null; this._job = null; this.result = null; this.failures = 0; this._credit = 0;
  }

  /** The window equalised at dt samples, or at j coarse steps through `grid`, which they share. */
  *_outputs(sym, w, base, dt, k0, out, grid = null, j = 0) {
    const L = this.L, half = this.sps / 2, n = 2 * (WINDOW + 2 * L) + 1;
    const xs = this._xs || (this._xs = new Float64Array(2 * n));
    const origin = base + (k0 - L) * this.sps;
    let reads = 0;
    for (let h = 0; h < n; h++) {
      let i, q;
      if (grid) {
        const g = 2 * (h * STEPS + j + STEPS);
        if (Number.isNaN(grid[g])) { const s = sym(origin + (h * STEPS + j) * half / STEPS); grid[g] = s[0]; grid[g + 1] = s[1]; reads++; }
        i = grid[g]; q = grid[g + 1];
      } else { const s = sym(origin + dt + h * half); i = s[0]; q = s[1]; reads++; }
      xs[2 * h] = i; xs[2 * h + 1] = q;
      if (reads >= 16) { yield reads * 900; reads = 0; }
    }
    yield reads * 900 + 1;
    const taps = w.length / 2;
    for (let k = 0; k < WINDOW; k++) {
      let yi = 0, yq = 0;
      for (let t = 0; t < taps; t++) {
        const xi = xs[2 * (2 * k + t)], xq = xs[2 * (2 * k + t) + 1];
        yi += w[2 * t] * xi - w[2 * t + 1] * xq;
        yq += w[2 * t] * xq + w[2 * t + 1] * xi;
      }
      out[2 * k] = yi; out[2 * k + 1] = yq;
    }
    yield WINDOW * taps * 20;
  }

  _fit(ys, cr, ci, near) {
    const g2 = cr * cr + ci * ci;
    let e = 0;
    for (let k = 0; k < WINDOW; k++) {
      const a = ys[2 * k], b = ys[2 * k + 1];
      e += near.find((a * cr + b * ci) / g2, (b * cr - a * ci) / g2);
    }
    return e / WINDOW;
  }

  *_scan(ys, mag, phases, near, best, extra) {
    for (const ph of phases) {
      const cr = mag * Math.cos(ph), ci = mag * Math.sin(ph);
      const err = this._fit(ys, cr, ci, near);
      if (err < best.err) Object.assign(best, { err, cr, ci }, extra && extra());
      yield WINDOW * 85 + near.built * near.pts.length * 60;
      near.built = 0;
    }
  }

  _ls(ys, cr, ci, near) {
    for (let it = 0; it < 2; it++) {
      let nr = 0, ni = 0, den = 0;
      const g2 = cr * cr + ci * ci;
      for (let k = 0; k < WINDOW; k++) {
        const a = ys[2 * k], b = ys[2 * k + 1];
        near.find((a * cr + b * ci) / g2, (b * cr - a * ci) / g2);
        const p = near.p;
        nr += a * p.i + b * p.q; ni += b * p.i - a * p.q; den += p.i * p.i + p.q * p.q;
      }
      cr = nr / den; ci = ni / den;
    }
    return [cr, ci];
  }

  *_search(sym, w, base, pts, spacing, now) {
    const near = nearestFor(pts, spacing);
    const meanP = pts.reduce((a, p) => a + p.i * p.i + p.q * p.q, 0) / pts.length;
    const k0 = this.lostAt + LEAD, half = this.sps / 2, deg = Math.PI / 180;
    const ys = new Float64Array(2 * WINDOW);
    const n = 2 * (WINDOW + 2 * this.L) + 1;
    const grid = new Float64Array(2 * (n * STEPS + 2 * STEPS + 1)).fill(NaN);
    const magOf = (y) => { let pw = 0; for (let k = 0; k < 2 * WINDOW; k++) pw += y[k] * y[k]; return Math.sqrt(pw / WINDOW / meanP); };
    const best = { err: Infinity };
    const coarse = [];
    for (let a = 0; a < 90; a += PHASE_STEP) coarse.push(a * deg);
    const around = (c) => { const out = []; for (let a = -PHASE_STEP; a <= PHASE_STEP; a += PHASE_STEP / 4) out.push(c + a * deg); return out; };
    for (let j = -STEPS; j <= STEPS; j++) {
      const dt = j * half / STEPS;
      yield* this._outputs(sym, w, base, dt, k0, ys, grid, j);
      yield* this._scan(ys, magOf(ys), coarse, near, best, () => ({ dt, ys: Float64Array.from(ys) }));
    }
    const step = half / STEPS / FINE, at = best.dt, ph = Math.atan2(best.ci, best.cr);
    for (let j = -FINE; j <= FINE; j++) {
      if (!j) continue;
      const dt = at + j * step;
      yield* this._outputs(sym, w, base, dt, k0, ys);
      yield* this._scan(ys, magOf(ys), around(ph), near, best, () => ({ dt, ys: Float64Array.from(ys) }));
    }
    let [cr, ci] = this._ls(best.ys, best.cr, best.ci, near);
    const rms = Math.sqrt(this._fit(best.ys, cr, ci, near));
    yield WINDOW * 600;
    // The window is the search's own time old: the phase is read again from the newest symbols.
    const k1 = now() - WINDOW;
    if (k1 <= k0 + WINDOW / 2) return { dt: best.dt, cr, ci, at: k0 + WINDOW / 2, rms };
    yield* this._outputs(sym, w, base, best.dt, k1, ys);
    const late = { err: Infinity }, mag = Math.hypot(cr, ci);
    yield* this._scan(ys, mag, coarse, near, late);
    yield* this._scan(ys, mag, around(Math.atan2(late.ci, late.cr)), near, late);
    [cr, ci] = this._ls(ys, late.cr, late.ci, near);
    yield WINDOW * 300;
    return { dt: best.dt, cr, ci, at: k1 + WINDOW / 2, rms: Math.max(rms, Math.sqrt(this._fit(ys, cr, ci, near))) };
  }
}

module.exports = { Resync };
