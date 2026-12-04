'use strict';

/**
 * Bell 103 — 300 bps full-duplex FSK (AT&T Bell System standard).
 *
 * Bell 103 is the North American predecessor of ITU-T V.21. Same
 * modulation family (binary FSK at 300 baud, UART-framed bytes), but
 * uses different carrier pairs and an inverted mark/space polarity
 * relative to V.21:
 *
 *   Originate (call) modem:   Mark = 1270 Hz, Space = 1070 Hz
 *   Answer modem:             Mark = 2225 Hz, Space = 2025 Hz
 *
 * For comparison, V.21 puts the answer side above 1600 Hz with
 * Mark < Space:
 *   V.21 Originate:           Mark =  980 Hz, Space = 1180 Hz
 *   V.21 Answer:              Mark = 1650 Hz, Space = 1850 Hz
 *
 * The bandpass-filter correlator demodulator handles either polarity
 * transparently — we just tune filters to the correct frequencies and
 * the `mark > space envelope` comparison works either way.
 *
 * Bell 103 predates V.8 signalling by a quarter-century, so there is
 * no answer-tone / ANSam exchange — the answer modem simply idles
 * mark and listens. See Handshake.js for the forced-Bell103 answer-
 * side sequence.
 *
 * The modulator, demodulator, carrier-detect, and UART framing are
 * shared with V.21 (see FskCommon.js).
 */

const { EventEmitter }                  = require('events');
const { FskModulator, FskDemodulator }  = require('./FskCommon');

// Bell 103 carrier frequencies (Hz) per AT&T Bell System spec.
const B103_CH1_MARK  = 1270;   // originate Mark (binary 1)
const B103_CH1_SPACE = 1070;   // originate Space (binary 0)
const B103_CH2_MARK  = 2225;   // answer Mark (binary 1)
const B103_CH2_SPACE = 2025;   // answer Space (binary 0)

const B103_BAUD = 300;

// The far end's line at idle mark before the link is called up, as V21.js has it:
// mark energy dominating both its space tone and the tone midway between, for
// 200 ms in twenty-millisecond windows. A US caller hearing 2225 Hz does not know
// whether it is a Bell 103 or a Bell 212A answerer, and a real one (a Conexant,
// on a captured call) tries 212A first: two seconds of 1200 Hz DPSK, broadband
// across 900-1500 Hz, before it gives up and sends 103's 1270 Hz mark. Energy in
// band took that for carrier, called the link up, and the banner went out into a
// modem still in its 212A attempt. The midpoint bin (100 Hz, two 50 Hz bins, from
// either tone, so a pure tone leaves nothing in it) is what the 212A signal fills.
const MARK_WIN = 160, MARK_WINDOWS = 10, MARK_RATIO = 3;

class Bell103Modulator extends FskModulator {
  /** @param {1|2} channel — 1 for originate, 2 for answer */
  constructor(channel) {
    const isCh2 = channel === 2;
    super({
      markFreq:  isCh2 ? B103_CH2_MARK  : B103_CH1_MARK,
      spaceFreq: isCh2 ? B103_CH2_SPACE : B103_CH1_SPACE,
      baud:      B103_BAUD,
    });
  }
}

class Bell103Demodulator extends FskDemodulator {
  /** @param {1|2} channel — TX channel; we receive from the OTHER channel */
  constructor(channel) {
    const rxCh = channel === 2 ? 1 : 2;
    const isCh2 = rxCh === 2;
    super({
      markFreq:  isCh2 ? B103_CH2_MARK  : B103_CH1_MARK,
      spaceFreq: isCh2 ? B103_CH2_SPACE : B103_CH1_SPACE,
      baud:      B103_BAUD,
    });
  }
}

class Bell103 extends EventEmitter {
  constructor(role) {
    super();
    const txCh = role === 'answer' ? 2 : 1;
    this.modulator   = new Bell103Modulator(txCh);
    this.demodulator = new Bell103Demodulator(txCh);

    this.demodulator.on('data', buf => this.emit('data', buf));
    this.demodulator.on('bit',  bit => this.emit('bit', bit));
    const rxCh2 = txCh === 1;
    this._rxMark  = rxCh2 ? B103_CH2_MARK  : B103_CH1_MARK;
    this._rxSpace = rxCh2 ? B103_CH2_SPACE : B103_CH1_SPACE;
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
      const m = g(this._rxMark), other = g(this._rxSpace) + g((this._rxMark + this._rxSpace) / 2);
      this._markRun = (m > 0.002 && m > MARK_RATIO * other) ? this._markRun + 1 : 0;
      if (this._markRun >= MARK_WINDOWS) { this._farEndIdle = true; return; }
    }
  }

  /** Write data bytes to be transmitted (UART-framed). */
  write(data)              { this.modulator.write(data); }

  /** Payload bytes still queued for transmission. Transport flow control. */
  get txPending()          { return this.modulator.txPending; }

  /** Write raw bits (no UART framing). */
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

  /**
   * Read-only, for the status line. Bell 103 has NO training sequence — there is
   * nothing to equalise at 300 baud on two tones — so both ends simply bring up
   * their carrier and idle mark until there is something to send. Reporting
   * "training" here, which is what the generic fallback did, names a phase this
   * protocol does not have.
   */
  describe() {
    return { phase: 3, signal: 'mark' };
  }

  get name() { return 'Bell103'; }
  get bps()  { return B103_BAUD; }
}

module.exports = { Bell103, Bell103Modulator, Bell103Demodulator };
