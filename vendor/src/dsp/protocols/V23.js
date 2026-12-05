'use strict';

/**
 * V.23 — 1200/75 bps split-speed FSK, per ITU-T Recommendation V.23.
 *
 * V.23 has TWO channels at different baud rates. Per spandsp's
 * preset_fsk_specs (which we follow):
 *
 *   Forward channel (1200 bps): mark = 1300 Hz, space = 2100 Hz
 *   Backward channel (75 bps):  mark =  390 Hz, space =  450 Hz
 *
 * The answering modem is the host, as in Minitel or Prestel: it sends forward and
 * hears backward; the originating modem the reverse. Two independent FSK
 * transceivers, FskModulator out and CoherentFskDemodulator in (see FskCommon.js
 * for why coherent).
 */

const { EventEmitter }                                = require('events');
const config                                          = require('../../../config');
const { FskModulator, CoherentFskDemodulator }        = require('./FskCommon');

const V23CFG = config.modem.native.carriers.V23;

// V.23 baud rates (per ITU-T V.23 Mode 2 — the asymmetric mode;
// Mode 1 / 600 baud is not implemented here, matching spandsp).
const V23_FORWARD_BAUD  = 1200;
const V23_BACKWARD_BAUD = 75;

// The forward channel's space is 2100 Hz, which is V.25's answer tone, so a caller
// reached without V.8 hears ANS as carrier and would start sending into it. The
// link waits for the far end's idle mark instead: mark dominating space for
// 200 ms, as V.21's caller does. Twenty-millisecond Goertzel windows, ten of them.
const MARK_WIN = 160, MARK_WINDOWS = 10, MARK_RATIO = 3;

class V23 extends EventEmitter {
  constructor(role) {
    super();
    const isAnswer = role === 'answer';

    // Answer side acts as the host: TX forward (1200), RX backward (75).
    // Originate side acts as the terminal: TX backward (75), RX forward (1200).
    if (isAnswer) {
      this.modulator = new FskModulator({
        markFreq:  V23CFG.forwardMark,
        spaceFreq: V23CFG.forwardSpace,
        baud:      V23_FORWARD_BAUD,
      });
      this.demodulator = new CoherentFskDemodulator({
        markFreq:  V23CFG.backwardMark,
        spaceFreq: V23CFG.backwardSpace,
        baud:      V23_BACKWARD_BAUD,
      });
    } else {
      this.modulator = new FskModulator({
        markFreq:  V23CFG.backwardMark,
        spaceFreq: V23CFG.backwardSpace,
        baud:      V23_BACKWARD_BAUD,
      });
      this.demodulator = new CoherentFskDemodulator({
        markFreq:  V23CFG.forwardMark,
        spaceFreq: V23CFG.forwardSpace,
        baud:      V23_FORWARD_BAUD,
      });
    }

    this.demodulator.on('data', buf => this.emit('data', buf));
    this.demodulator.on('bit',  bit => this.emit('bit',  bit));

    // Only the caller: the backward channel's tones are 60 Hz apart, too close
    // for a 20 ms window to tell, and no answer tone ever reaches the answerer.
    this._isAnswer = isAnswer;
    this._win = new Float32Array(MARK_WIN); this._winFill = 0;
    this._markRun = 0; this._farEndIdle = false;
  }

  _trackMark(samples) {
    if (this._isAnswer || this._farEndIdle) return;
    const W = this._win;
    for (let i = 0; i < samples.length; i++) {
      W[this._winFill++] = samples[i];
      if (this._winFill < W.length) continue;
      this._winFill = 0;
      const g = (f) => {
        const c = 2 * Math.cos(2 * Math.PI * f / 8000); let s1 = 0, s2 = 0;
        for (let j = 0; j < W.length; j++) { const nw = W[j] + c * s1 - s2; s2 = s1; s1 = nw; }
        return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) / W.length;
      };
      const m = g(V23CFG.forwardMark), other = g(V23CFG.forwardSpace);
      this._markRun = (m > 0.002 && m > MARK_RATIO * other) ? this._markRun + 1 : 0;
      if (this._markRun >= MARK_WINDOWS) { this._farEndIdle = true; return; }
    }
  }

  /** The caller's far end has held mark for 200 ms; undefined at the answerer, which has no such gate. */
  get farEndIdle()         { return this._isAnswer ? undefined : this._farEndIdle; }

  /** Write data bytes to be transmitted (UART-framed: start + 8 data
   *  LSB-first + stop). */
  write(data)              { this.modulator.write(data); }

  /** Payload bytes still queued for transmission. Transport flow control. */
  get txPending()          { return this.modulator.txPending; }

  /** Write raw bits (no UART framing). */
  writeBits(bits)          { this.modulator.writeBits(bits); }

  /** Generate n samples of transmit audio. */
  generateAudio(n)         { return this.modulator.generate(n); }

  /** Process received audio samples. */
  receiveAudio(samples)    { this.demodulator.process(samples); this._trackMark(samples); }

  /** True if RX carrier is currently detected. */
  get carrierDetected()    { return this.demodulator.carrierDetected; }
  /** Circuit 109 in data mode, for the lost-carrier hangup. */
  get carrierOn()          { return this.demodulator.carrierDetected; }

  get name() { return 'V23'; }

  /** Nominal forward-channel rate; data-mode throughput from the
   *  host's perspective. */
  get bps()  { return V23_FORWARD_BAUD; }
}

module.exports = { V23 };
