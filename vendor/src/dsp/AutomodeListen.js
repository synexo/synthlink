'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// Automode by what the far end sends next, in 100 ms Goertzel windows. The caller
// (after plain ANS) hears AC, USB1, 2225, 1650 or 1300 Hz; the answerer (during its
// tone) AA or a bare 980, 1270 or 390 Hz mark, never one with its space: CI and CM.
const SR = 8000;
const WIN = 800;
const HOLD = 2;
const FLOOR = 1e-6;
const FREQS = [600, 1800, 3000, 1300, 1650, 2225, 2250, 390, 450, 980, 1070, 1180, 1270];
const ANSWER_HOLD = 3;

function goertzel(x, f) {
  const w = 2 * Math.PI * f / SR, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) { const s = x[i] + c * s1 - s2; s2 = s1; s1 = s; }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / (x.length * x.length);
}

/** One window's class: 'AC', 'USB1', 'B103' or null. */
function powers(x) {
  let e = 0;
  for (let i = 0; i < x.length; i++) e += x[i] * x[i];
  const mean = e / x.length;
  if (mean < FLOOR) return null;
  const g = {};
  for (const f of FREQS) g[f] = 2 * goertzel(x, f) / mean;
  return g;
}

function classifyCaller(x) {
  const g = powers(x);
  if (!g) return null;
  if (g[1800] > 0.6) return 'AA';
  if (g[980] > 0.5 && g[1180] < 0.1) return 'V21';
  if (g[1270] > 0.5 && g[1070] < 0.1) return 'B103';
  if (g[390] > 0.5 && g[450] < 0.1) return 'V23';
  return null;
}

function classify(x) {
  const g = powers(x);
  if (!g) return null;
  if (g[600] + g[3000] > 0.6 && g[1800] < 0.1) return 'AC';
  if (g[2250] > 0.5 && g[2225] < 0.3 * g[2250]) return 'USB1';
  if (g[2225] > 0.5 && g[2250] < 0.3 * g[2225]) return 'B103';
  if (g[1650] > 0.5) return 'V21';
  if (g[1300] > 0.5) return 'V23';
  return null;
}

const WHO = { AC: ['V32bis', 'V32'], AA: ['V32bis', 'V32'], USB1: ['V22bis', 'V22'], B103: ['Bell103'], V21: ['V21'], V23: ['V23'] };

class AutomodeListen {
  /** @param {string[]} offered  what this modem may start, best first; role 'answer' hears callers */
  constructor(offered, role = 'originate') {
    this.offered = offered;
    this.answer = role === 'answer';
    this.buf = new Float32Array(WIN); this.n = 0;
    this.last = null; this.run = 0; this.heard = 0;
  }

  /** Received samples; returns the protocol to start once one is heard, else null. */
  process(samples) {
    for (let i = 0; i < samples.length; i++) {
      this.buf[this.n++] = samples[i];
      if (this.n < WIN) continue;
      this.n = 0; this.heard += WIN;
      const c = (this.answer ? classifyCaller : classify)(this.buf);
      this.run = c && c === this.last ? this.run + 1 : (c ? 1 : 0);
      this.last = c;
      if (c && this.run >= (this.answer ? ANSWER_HOLD : HOLD)) {
        const p = WHO[c].find((m) => this.offered.includes(m));
        if (p) return p;
      }
    }
    return null;
  }

  get ms() { return this.heard * 1000 / SR; }

  /** Samples until a run under way would decide, or 0 with none under way. */
  get pending() {
    if (!this.run) return 0;
    return (Math.max(1, (this.answer ? ANSWER_HOLD : HOLD) - this.run)) * WIN + (WIN - this.n);
  }
}

module.exports = { AutomodeListen, classify, classifyCaller };
