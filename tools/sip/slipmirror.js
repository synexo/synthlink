'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/sip/slipmirror.js — DEVELOPMENT ONLY: when our V.32bis resync takes up a
// step in the far end's timing, step our own transmit by the same fraction of a
// sample, to A/B whether the far modem's receiver took that step too.
//
// dial.js --v32-mirror +1 delays our transmit with the far end's step, -1 against
// it. The transmit runs through a windowed-sinc delay of H samples from the start,
// so the switch is a fractional step and nothing more.

const { V32bis } = require('../../vendor/src/dsp/protocols/V32bis');

const H = 16;

function taps(d) {
  const h = new Float64Array(2 * H + 1);
  let sum = 0;
  for (let k = 0; k <= 2 * H; k++) {
    const x = k - d, s = Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    h[k] = s * (0.5 + 0.5 * Math.cos(Math.PI * (k - d) / (H + 1)));
    sum += h[k];
  }
  for (let k = 0; k <= 2 * H; k++) h[k] /= sum;
  return h;
}

function install(sign) {
  if (V32bis.prototype._mirrorInstalled) return;
  V32bis.prototype._mirrorInstalled = true;
  const gen = V32bis.prototype.generateAudio, emit = V32bis.prototype.emit;
  V32bis.prototype.emit = function (ev, d) {
    if (ev === 'resync' && d && d.phase === 'taken') {
      this._mirror = Math.max(-H / 2, Math.min(H / 2, (this._mirror || 0) + sign * d.dt));
      this._mirrorH = taps(H + this._mirror);
      emit.call(this, 'mirror', { step: sign * d.dt, total: this._mirror });
    }
    return emit.apply(this, arguments);
  };
  V32bis.prototype.generateAudio = function (n) {
    const x = gen.call(this, n);
    if (!this._mirrorX) { this._mirrorX = new Float64Array(2 * H + 1); this._mirrorH = this._mirrorH || taps(H); }
    const buf = this._mirrorX, h = this._mirrorH, out = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      buf.copyWithin(1, 0, 2 * H);
      buf[0] = x[i];
      let y = 0;
      for (let k = 0; k <= 2 * H; k++) y += h[k] * buf[k];
      out[i] = y;
    }
    return out;
  };
}

module.exports = { install, taps, H };
