'use strict';

/**
 * V.21, 300 bit/s full-duplex FSK (§2): channel 1 (calling) mark 980 / space
 * 1180 Hz, channel 2 (answering) 1650 / 1850 Hz. Start-stop framing, also V.8's
 * octet format. The FSK machinery is FskCommon.js's; this supplies the
 * frequencies and the class names.
 */

const { EventEmitter }                  = require('events');
const { FskModulator, FskDemodulator }  = require('./FskCommon');

// V.21 carrier frequencies (Hz) per ITU-T V.21.
const V21_CH1_MARK  = 980;
const V21_CH1_SPACE = 1180;
const V21_CH2_MARK  = 1650;
const V21_CH2_SPACE = 1850;

const V21_BAUD = 300;

// The far end's idle mark before the link comes up: mark dominating its space
// tone and 2100 Hz (which the 1850 Hz space filter reads as carrier) for 200 ms,
// ten 20 ms Goertzel windows. A V.21 answerer may send a V.25 answer tone before
// its mark, some even after V.8.
const MARK_WIN = 160, MARK_WINDOWS = 10, MARK_RATIO = 3;

class V21Modulator extends FskModulator {
  /** @param {1|2} channel — 1 for originate, 2 for answer */
  constructor(channel) {
    const isCh2 = channel === 2;
    super({
      markFreq:  isCh2 ? V21_CH2_MARK  : V21_CH1_MARK,
      spaceFreq: isCh2 ? V21_CH2_SPACE : V21_CH1_SPACE,
      baud:      V21_BAUD,
    });
  }
}

class V21Demodulator extends FskDemodulator {
  /** @param {1|2} channel — TX channel; we receive from the OTHER channel */
  constructor(channel) {
    const rxCh = channel === 2 ? 1 : 2;
    const isCh2 = rxCh === 2;
    super({
      markFreq:  isCh2 ? V21_CH2_MARK  : V21_CH1_MARK,
      spaceFreq: isCh2 ? V21_CH2_SPACE : V21_CH1_SPACE,
      baud:      V21_BAUD,
    });
  }
}

class V21 extends EventEmitter {
  constructor(role) {
    super();
    const txCh = role === 'answer' ? 2 : 1;
    this.modulator   = new V21Modulator(txCh);
    this.demodulator = new V21Demodulator(txCh);

    this.demodulator.on('data', buf => this.emit('data', buf));
    this.demodulator.on('bit',  bit => this.emit('bit', bit));
    const rxCh2 = txCh === 1;
    this._rxMark  = rxCh2 ? V21_CH2_MARK  : V21_CH1_MARK;
    this._rxSpace = rxCh2 ? V21_CH2_SPACE : V21_CH1_SPACE;
    this._win = new Float32Array(MARK_WIN); this._winFill = 0;
    this._markRun = 0; this._farEndIdle = false;
  }

  _trackMark(samples) {
    if (this._farEndIdle) return;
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
      const m = g(this._rxMark), other = g(this._rxSpace) + g(2100);
      this._markRun = (m > 0.002 && m > MARK_RATIO * other) ? this._markRun + 1 : 0;
      if (this._markRun >= MARK_WINDOWS) { this._farEndIdle = true; return; }
    }
  }

  /** Write data bytes to be transmitted (UART-framed). */
  write(data)              { this.modulator.write(data); }

  /** Payload bytes still queued for transmission. Transport flow control. */
  get txPending()          { return this.modulator.txPending; }

  /** Write raw bits (no UART framing). For V.8 preamble. */
  writeBits(bits)          { this.modulator.writeBits(bits); }

  /** Generate n samples of transmit audio. */
  generateAudio(n)         { return this.modulator.generate(n); }

  /** Process received audio samples. */
  receiveAudio(samples)    { this.demodulator.process(samples); this._trackMark(samples); }

  /** The far end has held its line at mark for 200 ms; see MARK_WINDOWS. */
  get farEndIdle()         { return this._farEndIdle; }

  /** True if RX carrier is currently detected. */
  get carrierDetected()    { return this.demodulator.carrierDetected; }
  /** Circuit 109 in data mode, for the lost-carrier hangup. */
  get carrierOn()          { return this.demodulator.carrierDetected; }

  /** For the status line: V.21 has no training, both ends just idle mark. */
  describe() {
    return { phase: 3, signal: 'mark' };
  }

  get name() { return 'V21'; }
  get bps()  { return V21_BAUD; }
}

module.exports = { V21, V21Modulator, V21Demodulator };
