'use strict';

// V.22 (1200 bit/s, DPSK) and V.22bis (2400 bit/s, 16-QAM), ITU-T V.22bis (1988).
// Both classes are active and both ends of each are implemented; the demodulator
// is V22Demodulator.js. Line: carriers 1200 Hz (calling, low channel) and 2400 Hz
// (answering, high), 600 baud, square-root raised cosine β = 0.75, guard tone
// 1800 Hz 6 dB under data in the high channel only (§2.2). Scrambler §5.1:
// 1 + x⁻¹⁴ + x⁻¹⁷. V.22 sends the (3,1) point of each quadrant (§2.5.2.2);
// V.22bis's Q3Q4 picks one of four (Figure 2).

const { EventEmitter } = require('events');
const config = require('../../../config');
const ncfg = config.modem.native;
// Browser-safe debug flag: `process` does not exist in the browser bundle, so
// guard it. When absent, diagnostics are simply off.
const V32_DEBUG = (typeof process !== 'undefined' && process.env && process.env.V32_DEBUG) ? true : false;
const { TWO_PI, BiquadFilter } = require('../Primitives');

// Re-exported below, so V22.js stays the module that consumers import.
const {
  QAMDemodulator,
  V22Scrambler,
  SR, BAUD, SPS, CARRIER_LOW, CARRIER_HIGH, GUARD_FREQ,
  PHASE_CHANGE, QUADRANT_POINT,
  RRC, RRC_BETA, RRC_SPAN, rrcImpulse, buildRrcTaps,
  RX_TRAINING,
} = require('./V22Demodulator');

const GUARD_DB     = -6;              // guard tone relative to data (§2.2)

// Outer point (3,3)'s shaped peak. Random data then reads RMS 0.1397: −10.9 dBm0
// on μ-law's scale (full scale +3.17 dBm0), within a dB of the other protocols'
// −10 (LineLevel.js). 0.25, 2 dB quieter, gave hardware receivers edge-symbol
// errors on long calls; this is the hardware-validated level.
const PEAK_TARGET  = 0.32;


// ─── Symbol mapping ────────────────────────────────────────────────────────

/**
 * Map a dibit (2 bits) or quadbit (4 bits) to a constellation point,
 * updating `state.quadrant` per the differential phase encoding rule.
 *
 * @param {object}   state     {quadrant: 0..3} — updated in place
 * @param {number[]} bits      scrambled bits [Q1,Q2] for V.22 or [Q1,Q2,Q3,Q4] for V.22bis
 * @param {number}   bitsPerSymbol  2 (V.22) or 4 (V.22bis)
 * @returns {{i:number, q:number}}  Constellation point in un-normalized units
 *                                  (I,Q ∈ {±1, ±3})
 */
function mapSymbol(state, bits, bitsPerSymbol) {
  const q1 = bits[0], q2 = bits[1];
  // Quadrants 0..3 counterclockwise from (+I,+Q); PHASE_CHANGE[] adds to the
  // carrier reference, so +90° is one quadrant on.
  const phaseIdx  = (q1 << 1) | q2;
  const dQuadrant = Math.round(PHASE_CHANGE[phaseIdx] / (Math.PI / 2)) % 4;
  state.quadrant  = (state.quadrant + dQuadrant) % 4;

  // Pick the magnitude point within the new quadrant.
  let mag;
  if (bitsPerSymbol === 2) {
    // V.22: always the "01" V.22-compatible point (I=3, Q=1) magnitudes.
    mag = QUADRANT_POINT[1];
  } else {
    // V.22bis: Q3,Q4 select the point.
    const q3 = bits[2], q4 = bits[3];
    mag = QUADRANT_POINT[(q3 << 1) | q4];
  }

  // Rotate the quadrant-1 point by quadrant·90°, not just flip signs: (3,1)'s
  // |I| and |Q| swap in odd quadrants.
  let i = mag.i, q = mag.q;
  switch (state.quadrant) {
    case 1: { const ni = -q; const nq =  i; i = ni; q = nq; break; }
    case 2: { i = -i; q = -q; break; }
    case 3: { const ni =  q; const nq = -i; i = ni; q = nq; break; }
  }
  return { i, q };
}

// ─── Modulator ─────────────────────────────────────────────────────────────

/**
 * V.22 / V.22bis transmitter: bits (UART-framed bytes, or scrambled marking when
 * idle) → dibit/quadbit points → SRRC-shaped → carrier, plus the 1800 Hz guard
 * tone on the answer channel. Symbol timing accumulates sub-sample, so the baud
 * rate is exactly 600 over any call length.
 */
class QAMModulator {
  /**
   * @param {object} opts
   * @param {number} opts.carrier         1200 or 2400 (Hz)
   * @param {number} opts.bitsPerSymbol   2 (V.22) or 4 (V.22bis)
   * @param {boolean} opts.guardTone      true = emit 1800 Hz guard tone
   */
  constructor({ carrier, bitsPerSymbol, guardTone }) {
    this._carrier        = carrier;
    this._bps            = bitsPerSymbol;
    this._guardToneOn    = !!guardTone;
    this._scrambler      = new V22Scrambler();
    this._bitQueue       = [];     // UART-framed bits awaiting transmission
    this._diffState      = { quadrant: 0 };

    // Handshake/training mode. setMode() controls these; default is
    // normal data operation (scramble user bytes from _bitQueue).
    this._scramblerBypass = false;
    this._forcedBitFn     = null;

    // The last RRC_SPAN+1 symbols, {i, q, startSample}.
    this._symbols        = [];

    // 14+13+13 samples per 3 symbols: exactly 600 baud at 8 kHz.
    this._sampleCounter  = 0;
    this._nextSymbolAt   = 0;      // sample index of next symbol start

    // Carrier NCO phase (accumulates per-sample).
    this._carrierPhase   = 0;
    this._carrierInc     = TWO_PI * this._carrier / SR;

    // Guard tone NCO (used only on answer channel).
    this._guardPhase     = 0;
    this._guardInc       = TWO_PI * GUARD_FREQ / SR;

    // Outer point (3,3) peaks at ≈ 3√2·h_peak after mixing; scaled to PEAK_TARGET.
    // With the guard tone on, data is 1 dB lower so data+guard stays near target (§2.2).
    const dataLevelAdj   = this._guardToneOn ? Math.pow(10, -1/20) : 1;
    const rawOuterPeak   = 3 * Math.SQRT2 * RRC.gain;
    this._ampData        = (PEAK_TARGET * dataLevelAdj) / rawOuterPeak;
    // Guard tone 6 dB under data power (§2.2): shaped random data's RMS is about
    // 0.45·PEAK_TARGET, so guard_rms = data_rms/2 and its amplitude that ×√2.
    const dataRmsEst     = PEAK_TARGET * dataLevelAdj * 0.45;
    this._ampGuard       = dataRmsEst * Math.pow(10, GUARD_DB / 20) * Math.SQRT2;
  }

  reset() {
    this._scrambler.reset();
    this._bitQueue       = [];
    this._diffState      = { quadrant: 0 };
    this._symbols        = [];
    this._sampleCounter  = 0;
    this._nextSymbolAt   = 0;
    this._carrierPhase   = 0;
    this._guardPhase     = 0;
    this._scramblerBypass = false;
    this._forcedBitFn     = null;
  }

  /**
   * Set handshake TX mode. Modes:
   *   'data'       — normal operation: queued user bytes, scrambled
   *   'unscr-ones' — unscrambled binary 1 (all bits = 1, scrambler bypassed)
   *   'dibit-00'   — unscrambled dibits all = 00 (only meaningful for V.22)
   *   'dibit-11'   — unscrambled dibits all = 11
   *   'alt-00-11'  — alternating dibits 00, 11, 00, 11 (unscrambled)
   *                  (this is the §6.3 "double-dibit 00/11" training signal)
   *   'scr-ones'   — scrambled binary 1 (input = 1 always, scrambler active)
   *
   * Changing mode flushes the pending-bit queue.
   */
  setMode(mode) {
    this._bitQueue = [];
    switch (mode) {
      case 'data':
        this._scramblerBypass = false;
        this._forcedBitFn     = null;
        break;
      case 'unscr-ones':
        this._scramblerBypass = true;
        this._forcedBitFn     = () => 1;
        break;
      case 'dibit-00':
        this._scramblerBypass = true;
        this._forcedBitFn     = () => 0;
        break;
      case 'dibit-11':
        this._scramblerBypass = true;
        this._forcedBitFn     = () => 1;
        break;
      case 'alt-00-11': {
        // Emit 0,0,1,1,0,0,1,1,... so as dibits this is 00,11,00,11,...
        let n = 0;
        this._scramblerBypass = true;
        this._forcedBitFn     = () => ((n++ >> 1) & 1);
        break;
      }
      case 'scr-ones':
        this._scramblerBypass = false;
        this._forcedBitFn     = () => 1;
        break;
      default:
        throw new Error('Unknown mode: ' + mode);
    }
  }

  /** Queue bytes for asynchronous 10-bit UART framing: start + 8LSB + 2×stop. */
  write(bytes) {
    for (const byte of bytes) {
      this._bitQueue.push(0);                              // start bit
      for (let b = 0; b < 8; b++) this._bitQueue.push((byte >> b) & 1);
      this._bitQueue.push(1);                              // stop bit
      this._bitQueue.push(1);                              // 2nd stop bit
    }
  }

  /** True when there are no pending bits (idle marking). */
  get idle() { return this._bitQueue.length === 0; }

  /**
   * Payload bytes still waiting to go out, for the transport's flow control.
   * Eleven bits carry one byte here, not ten — V.22's async framing has two
   * stop bits — and that divisor is why this is reported by the class that
   * frames rather than by the caller.
   */
  get txPending() { return Math.ceil(this._bitQueue.length / 11); }

  /**
   * Change the bits-per-symbol during operation. Used by V.22bis handshake
   * to start at 1200 bps (2 bits/symbol) and later switch to 2400 bps
   * (4 bits/symbol). Flushes pending bits to avoid mixed-framing.
   */
  setBitsPerSymbol(bps) {
    if (bps !== 2 && bps !== 4) throw new Error('bps must be 2 or 4');
    this._bps = bps;
    this._bitQueue = [];
  }

  get bitsPerSymbol() { return this._bps; }

  /** Consume one unscrambled bit from the queue, from _forcedBitFn, or 1 (idle mark). */
  _nextRawBit() {
    if (this._forcedBitFn) return this._forcedBitFn();
    if (this._link) return this._link.nextBit();      // V.42's synchronous stream
    return this._bitQueue.length > 0 ? this._bitQueue.shift() : 1;
  }

  /** Generate the next constellation symbol and append to ring buffer. */
  _generateNextSymbol(startSample) {
    const bits = new Array(this._bps);
    for (let b = 0; b < this._bps; b++) {
      const raw = this._nextRawBit();
      bits[b] = this._scramblerBypass ? raw : this._scrambler.scramble(raw);
    }
    const pt = mapSymbol(this._diffState, bits, this._bps);
    this._symbols.push({ i: pt.i, q: pt.q, startSample });
    // Trim old symbols that can no longer contribute to current output.
    const cutoff = startSample - RRC.span;
    while (this._symbols.length > 0 && this._symbols[0].startSample < cutoff) {
      this._symbols.shift();
    }
  }

  /** Generate numSamples of TX audio; output does not depend on how calls chunk it. */
  generate(numSamples) {
    const out = new Float32Array(numSamples);

    for (let n = 0; n < numSamples; n++) {
      const absSample = this._sampleCounter;

      // SPS is 13.33…: boundaries land on samples 0, 13, 27, 40, …
      while (absSample >= this._nextSymbolAt) {
        this._generateNextSymbol(this._nextSymbolAt);
        // Advance symbol boundary by SPS; integer-floor'ed per-symbol
        // but long-term exact.
        this._nextSymbolAt += SPS;
      }

      // Compute shaped I and Q at this sample by summing contributions
      // from all symbols within ±RRC_SPAN/2 symbol periods.
      let bbI = 0, bbQ = 0;
      for (let k = 0; k < this._symbols.length; k++) {
        const sym = this._symbols[k];
        // The pulse's peak is RRC_SPAN/2 symbols after enqueue, so its whole
        // precursor falls in samples not yet emitted. Centring it on the symbol's
        // own period truncated the precursor and moved the zero crossings timing
        // recovery expects; the cost is ≈ 4 ms of latency.
        const tSym = (absSample - (sym.startSample + (RRC_SPAN / 2) * SPS)) / SPS;
        if (Math.abs(tSym) > RRC_SPAN / 2) continue;
        const h = rrcImpulse(tSym, RRC_BETA);
        bbI += sym.i * h;
        bbQ += sym.q * h;
      }

      // Apply RF mixing: s(t) = I·cos(2πfc t) − Q·sin(2πfc t)
      const cs = Math.cos(this._carrierPhase);
      const sn = Math.sin(this._carrierPhase);
      let sample = this._ampData * (bbI * cs - bbQ * sn);

      // Add guard tone (high-channel only)
      if (this._guardToneOn) {
        sample += this._ampGuard * Math.cos(this._guardPhase);
        this._guardPhase += this._guardInc;
        if (this._guardPhase > TWO_PI) this._guardPhase -= TWO_PI;
      }

      this._carrierPhase += this._carrierInc;
      if (this._carrierPhase > TWO_PI) this._carrierPhase -= TWO_PI;

      out[n] = sample;
      this._sampleCounter++;
    }

    return out;
  }
}

// ─── Protocol wrappers ─────────────────────────────────────────────────────

/**
 * V.22, 1200 bit/s.
 *
 * Calling side, §6.3.1.2.1 a)-d): silent; after 155 ms of the answerer's
 * unscrambled binary 1, a further 456 ms of silence, then scrambled binary 1; on
 * 270 ms of the answerer's scrambled binary 1, ready to receive, and 765 ms later
 * ready to transmit.
 *
 * Answer side, §6.3.1.2.2 a)-c): unscrambled binary 1 until 270 ± 40 ms of
 * scrambled binary 1 or 0 is heard in the low channel, then scrambled binary 1
 * for 765 ± 10 ms, then data. Event-driven; with no far end in 8 s, 'ready'
 * comes with remoteDetected=false and the Handshake layer fails it.
 */

// The status line's names for §6.3.1's steps, both classes' phases (their values
// differ, so one table serves). What this end is doing, as the clause names it.
const V22_SIGNALS = Object.freeze({
  call_silent: 'v22-listen', call_pause: 'v22-pause', initial_timed_silence: 'v22-pause',
  usb1: 'v22-usb1', u11: 'v22-usb1', u0011: 'v22-s1',
  call_sb1: 'v22-sb1', sb1: 'v22-sb1', call_s11: 'v22-sb1', timed_s11: 'v22-sb1',
  s1111: 'v22-sb1-2400',
});

const V22_HS_PHASE = Object.freeze({
  INIT:     'init',
  // The calling modem's (§6.3.1.2.1); the answerer never enters them.
  CALL_SILENT: 'call_silent',  // (a)-(b): silent, listening for unscrambled 1
  CALL_PAUSE:  'call_pause',   // (b): a further 456 ms of silence
  CALL_SB1:    'call_sb1',     // (b)-(d): scrambled 1 until data
  USB1:     'usb1',    // transmit unscrambled 1s, wait for scrambled from remote
  SB1:      'sb1',     // transmit scrambled 1s for 765ms
  DATA:     'data',    // ready for data
});

// §6.3.1.2.2 b)'s detection, by the demodulator's symbol magnitude. The floor is
// circuit 109's −43 dBm0 (the old 0.02, about −20 dBm0, missed a far end behind
// 10 dB of loss): symbolMag reads 0.057 at −10.9 dBm0. Junk is rejected by the
// spectral-shape tests beside it, which are ratios.
const V22_MAG_AT_LINE = 0.057;           // symbolMag of a far end at −10.9 dBm0
// The floor itself sits at −46, not −43: a reading AT −43 is one that a −42 dBm0
// far end, its 20 ms level wandering a dB, fell under for a window often enough
// that the caller's 270 ms of scrambled binary 1 never ran out and the call hung
// in SB1. −46 is inside −43, where the detector must respond, and above −48, as
// V.21's carrier detector (FskCommon.js) and V.22bis's S1 detector are.
const V22_REMOTE_MAG_THRESHOLD = V22_MAG_AT_LINE * Math.pow(10, (-46 + 10.9) / 20);
// §6.3.1.2.2 b) says 270 ± 40 ms; 400 rides out the spectral wobble of a caller
// dropping V.32's AA and falling back to V.22.
const V22_REMOTE_DETECT_MS     = 400;
// V.22 SB1 transmit duration: §6.3.1.2.2 c)'s 765 ± 10 ms, as the Recommendation
// has it. It was 2000 "for safety", against a hardware receiver still converging,
// and that 1.2 s is long enough for a V.42 caller's T400 to run out before this
// end listens for its ODP: error control never came up against any V.42 caller.
const V22_SB1_TX_MS            = 765;
const V22_HANDSHAKE_TIMEOUT_MS = 8000;  // give up if remote never engages
// The calling modem waits as long as the calling modem's timer allows: reached
// without V.8 it starts at dial, ahead of the far end's whole answer sequence (an
// automode answerer's ANSam, then V.25's ANS, is 8.5 s before its first USB1).
const handshakeTimeoutMs = (role) => (role === 'originate'
  ? Math.max(V22_HANDSHAKE_TIMEOUT_MS, config.modem.native.listenWindowMs || 0)
  : V22_HANDSHAKE_TIMEOUT_MS);
// §6.3.1.2.1, the calling modem: (b) 155 ± 10 ms of unscrambled binary 1, then a
// further 456 ± 10 ms of silence; (c) 270 ± 40 ms of scrambled binary 1 makes the
// receiver ready (circuit 109); (d) 765 ± 10 ms after that, the transmitter.
const V22_CALL_PAUSE_MS   = 456;
const V22_CALL_TX_READY_MS = 765;
// Twenty-millisecond windows, as V22bis's detectors use: the answerer's unscrambled
// binary 1 is a line at carrier − baud/4 (2250 Hz), and its scrambled binary 1 is
// carrier present WITHOUT that line.
const V22_WIN_MS          = 20;
const V22_USB1_RATIO      = 4.0;
// §4.4's floor is −43 dBm0, and each detector's floor is what it reads of its
// own signal there: measured at −10 dBm0 and scaled. 0.005 everywhere had been
// tuned at the old hot levels and missed an answerer 25 dB of loss away. USB1's
// line reads 0.0854 at −10 (the guard tone and the shaping take the rest), S1's
// carrier 0.0702.
const at43 = (atMinus10) => atMinus10 * Math.pow(10, -33 / 20);
const V22_USB1_LINE_AT_43 = at43(0.0854);
const V22_S1_CARRIER_AT_43 = at43(0.0702);
// A divide guard for the ratio tests, small enough that it is not a floor itself.
const V22_EPS             = V22_S1_CARRIER_AT_43 / 10;
const V22_USB1_MIN        = V22_USB1_LINE_AT_43;
const V22_USB1_WINDOWS    = 8;      // 160 ms
const V22_SCR_WINDOWS     = 14;     // 280 ms
const V22_RX_HOLD_MAX     = 64;
// Our own guard tone comes back off a 2-wire line in the anti-AA test's 1800 Hz
// bin. That bin is taken on our own sample clock, where our echo holds still and a
// far end's tone turns; the echo is learnt while no far carrier is heard (a caller
// is silent 456 ms after our USB1, §6.3.1.2.1 b) and only the rest is the far end's.
const GHOST_W = 2 * Math.PI * 1800 / SR;
function ghostBlock(p, samples) {
  let re = 0, im = 0, ph = p._ghostPh;
  for (let i = 0; i < samples.length; i++, ph += GHOST_W) { re += samples[i] * Math.cos(ph); im -= samples[i] * Math.sin(ph); }
  p._ghostPh = ph % (2 * Math.PI);
  p._ghostRe = re / samples.length; p._ghostIm = im / samples.length;
  p._ghostEnergy = (p._ghostEnergy || 0) * 0.8 + Math.hypot(p._ghostRe, p._ghostIm) * 0.2;
}
// Learnt only from a block whose carrier bin is near empty: the matched filter lags a
// far carrier's onset, which splashes into the 1800 Hz bin, and our echo leaves 1200 Hz.
const GHOST_QUIET_RATIO = 0.5;
function farGhost(p, magOK) {
  const e = p._echo;
  const quiet = !magOK && p._carrierRaw <= GHOST_QUIET_RATIO * Math.hypot(p._ghostRe, p._ghostIm);
  if (p._guardOn && quiet) { e.re += 0.2 * (p._ghostRe - e.re); e.im += 0.2 * (p._ghostIm - e.im); }
  p._ghostFar = p._ghostFar * 0.8 + Math.hypot(p._ghostRe - e.re, p._ghostIm - e.im) * 0.2;
  return p._ghostFar;
}

class V22 extends EventEmitter {
  constructor(role) {
    super();
    this._role       = role;
    const isAnswer   = role === 'answer';
    const txCarrier  = isAnswer ? CARRIER_HIGH : CARRIER_LOW;
    const rxCarrier  = isAnswer ? CARRIER_LOW  : CARRIER_HIGH;
    this._rxCarrier  = rxCarrier;
    this.modulator   = new QAMModulator({
      carrier:       txCarrier,
      bitsPerSymbol: 2,
      // §2.2: the guard tone is the high channel's, the answerer's only; a caller
      // sending it defeats the answerer's carrier detector. Without it, a hardware
      // caller's idle periods (a long CONNECT prompt) came out garbled.
      guardTone:     isAnswer,
    });
    this._guardOn = false; this._ghostPh = 0; this._ghostRe = 0; this._ghostIm = 0; this._ghostFar = 0; this._carrierRaw = 0; this._echo = { re: 0, im: 0 };
    this.demodulator = new QAMDemodulator({
      carrier:       rxCarrier,
      bitsPerSymbol: 2,
    });
    // Bytes the demodulator delivers before this end's DATA phase are HELD, not
    // dropped: the caller's 765 ms (§6.3.1.2.2 d)) runs from its own detection,
    // which can be ahead of this end's, and its first characters would be lost.
    this._rxHeld = [];
    this.demodulator.on('data', buf => {
      if (this._phase === V22_HS_PHASE.DATA) this.emit('data', buf);
      else if (this._rxHeld.length < V22_RX_HOLD_MAX) this._rxHeld.push(buf);
    });
    this._win = new Float32Array(Math.round(V22_WIN_MS * SR / 1000));
    this._winFill = 0; this._usb1Run = 0; this._scrRun = 0; this._c109At = null;

    this._phase              = V22_HS_PHASE.INIT;
    this._phaseSamples       = 0;       // samples since current phase start
    this._totalSamples       = 0;       // samples since handshake start

    // Detection state
    this._remoteMagAboveSamp = 0;       // consecutive samples mag > threshold
    this._remoteDetected     = false;

    // Listener-notification state (for the 'listening' event when we
    // enter waiting-for-scrambled-response mode)
    this._emittedListening   = false;
  }

  /**
   * V.8 agreed this modulation with the far end. Then no V.32 caller in automode
   * can be on the line, and the 1800 Hz test that tells V.32's AA from a V.22
   * caller has nothing to guard against; it is dropped, as a modem that has
   * negotiated would. It matters on a real line: an answerer hears its own
   * 1800 Hz guard tone's echo there, which the test cannot tell from AA.
   */
  setV8Complete(done) { this._v8Agreed = !!done; }

  _enterPhase(phase) {
    this._phase        = phase;
    this._phaseSamples = 0;
    switch (phase) {
      case V22_HS_PHASE.CALL_SILENT:
        this.modulator.setMode('unscr-ones');      // emitted as silence; see generateAudio
        break;
      case V22_HS_PHASE.CALL_PAUSE:
        this.modulator.setMode('unscr-ones');      // emitted as silence
        // What the receiver made of the line before the answerer's unscrambled
        // binary 1 — an answer tone — is not V.22; it starts again here, and so
        // do the bytes it held (ANSam's phase reversals frame as 'U').
        this.demodulator.reset();
        this._rxHeld = [];
        break;
      case V22_HS_PHASE.CALL_SB1:
        this.modulator.setMode('scr-ones');
        break;
      case V22_HS_PHASE.USB1:
        this.modulator.setMode('unscr-ones');
        // We're now transmitting USB1 and listening for remote's scrambled
        // signal. Signal "listening" to Handshake.js so it can log.
        if (!this._emittedListening) {
          this._emittedListening = true;
          this.emit('listening', { phase: 'usb1' });
        }
        break;
      case V22_HS_PHASE.SB1:
        this.modulator.setMode('scr-ones');
        break;
      case V22_HS_PHASE.DATA:
        this.modulator.setMode('data');
        this.emit('ready', {
          bps:            1200,
          remoteDetected: this._remoteDetected,
        });
        for (const b of this._rxHeld.splice(0)) this.emit('data', b);
        break;
    }
  }

  _advanceHandshake(n) {
    if (this._phase === V22_HS_PHASE.INIT) {
      this._enterPhase(this._role === 'answer' ? V22_HS_PHASE.USB1 : V22_HS_PHASE.CALL_SILENT);
      return;
    }
    if (this._phase === V22_HS_PHASE.DATA) return;

    this._phaseSamples += n;
    this._totalSamples += n;

    // Hard timeout: if remote never engages at all, abandon the handshake.
    const totalMs = this._totalSamples * 1000 / SR;
    if (!this._remoteDetected && totalMs >= handshakeTimeoutMs(this._role)) {
      // Enter DATA phase with remoteDetected=false so Handshake.js
      // reports handshake-failed instead of falsely claiming connected.
      this._enterPhase(V22_HS_PHASE.DATA);
      return;
    }

    // ── The calling modem, §6.3.1.2.1 ─────────────────────────────────────
    if (this._phase === V22_HS_PHASE.CALL_SILENT) return;      // _runCallDetectors advances it
    if (this._phase === V22_HS_PHASE.CALL_PAUSE) {
      if (this._phaseSamples >= Math.round(V22_CALL_PAUSE_MS * SR / 1000)) this._enterPhase(V22_HS_PHASE.CALL_SB1);
      return;
    }
    if (this._phase === V22_HS_PHASE.CALL_SB1) {
      if (this._c109At != null &&
          this._totalSamples - this._c109At >= Math.round(V22_CALL_TX_READY_MS * SR / 1000)) {
        this._enterPhase(V22_HS_PHASE.DATA);
      }
      return;
    }

    if (this._phase === V22_HS_PHASE.USB1) {
      // §6.3.1.2.2(b): switch to SB1 once remote has been detected for
      // V22_REMOTE_DETECT_MS continuously.
      if (this._remoteDetected) {
        this._enterPhase(V22_HS_PHASE.SB1);
      }
      return;
    }

    if (this._phase === V22_HS_PHASE.SB1) {
      // §6.3.1.2.2(c): transmit scrambled binary 1 for 765 ± 10 ms.
      const sb1Samples = Math.round(V22_SB1_TX_MS * SR / 1000);
      if (this._phaseSamples >= sb1Samples) {
        this._enterPhase(V22_HS_PHASE.DATA);
      }
      return;
    }
  }

  _trackRxDetection(samples) {
    // Remote detected when, for 400 ms: the matched-filter symbol level clears
    // V22_REMOTE_MAG_THRESHOLD, and the carrier bin beats the 1800 Hz bin. The
    // second rejects V.32's AA, an 1800 Hz tone an automode caller sends for ~3 s
    // after a plain ANS before falling back to V.22. No absolute carrier-bin
    // floor: real V.22 reads only 0.013-0.018 there, spread over its band.
    const mag = this.demodulator.symbolLevel;
    const detectSamples = Math.round(V22_REMOTE_DETECT_MS * SR / 1000);

    // Running Goertzel at rxCarrier and 1800 Hz
    this._goertzelRxCarrier(samples);
    this._goertzelGhost(samples);
    const carrierEnergy = this._carrierEnergy;
    const ghostEnergy   = this._ghostEnergy;

    // Captures: V.22 reads 3-9, AA 0.2-0.5, AA teardown spikes toward 1-2; the
    // 400 ms window covers those. After V.8 there is no AA to guard against
    // (setV8Complete), and the matched filter alone rejects 1800 Hz by ~36 dB.
    // v22MagOnlyDetect drops it always; SynthLink does not set it.
    const magOK      = mag > V22_REMOTE_MAG_THRESHOLD;
    const spectralOK = this._v8Agreed || ncfg.v22MagOnlyDetect
      ? true
      : (carrierEnergy > 3 * (farGhost(this, magOK) + V22_EPS));

    // Every 500 ms under V32_DEBUG: the spectral shape through AA and V.22.
    if (V32_DEBUG && !this._remoteDetected) {
      this._diagSampleCount = (this._diagSampleCount || 0) + samples.length;
      if (this._diagSampleCount >= 4000) {   // every ~500ms
        this._diagSampleCount = 0;
        const totalMs = (this._totalSamples * 1000 / SR).toFixed(0);
        process.stderr.write(
          `[V22-SCAN ] t_V22local=${totalMs}ms ` +
          `mag=${mag.toFixed(4)} ` +
          `carrierE=${carrierEnergy.toFixed(4)} ` +
          `ghostE=${ghostEnergy.toFixed(4)} ` +
          `ratio=${(carrierEnergy / (ghostEnergy + 0.001)).toFixed(2)} ` +
          `magOK=${magOK} specOK=${spectralOK} ` +
          `above=${this._remoteMagAboveSamp || 0}\n`
        );
      }
    }

    if (magOK && spectralOK) {
      this._remoteMagAboveSamp += samples.length;
      if (!this._remoteDetected && this._remoteMagAboveSamp >= detectSamples) {
        this._remoteDetected = true;
        if (V32_DEBUG) {
          const totalMs = (this._totalSamples * 1000 / SR).toFixed(0);
          process.stderr.write(
            `[V22-DETECT] t_V22local=${totalMs}ms ` +
            `mag=${mag.toFixed(4)} ` +
            `carrierE=${carrierEnergy.toFixed(4)} ` +
            `ghostE=${ghostEnergy.toFixed(4)} ` +
            `ratio=${(carrierEnergy / (ghostEnergy + 0.001)).toFixed(2)}\n`
          );
        }
        this.emit('remote-detected', {
          rms:            mag,
          carrierEnergy:  carrierEnergy,
          ghostEnergy:    ghostEnergy,
        });
      }
    } else {
      // Require continuous above-threshold. Any break resets.
      this._remoteMagAboveSamp = 0;
    }
  }

  /** Single-block Goertzel at rxCarrier (stateless — full block). */
  _goertzelRxCarrier(samples) {
    const f = this._rxCarrier;
    const k = 2 * Math.PI * f / SR;
    const c = 2 * Math.cos(k);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < samples.length; i++) {
      const nw = samples[i] + c * s1 - s2;
      s2 = s1; s1 = nw;
    }
    const mag = Math.sqrt(s1*s1 + s2*s2 - c*s1*s2) / samples.length;
    // Smooth with running average
    this._carrierRaw = mag;
    this._carrierEnergy = (this._carrierEnergy || 0) * 0.8 + mag * 0.2;
  }

  /** Single-block Goertzel at 1800 Hz (ghost tone band). */
  _goertzelGhost(samples) {
    ghostBlock(this, samples);
  }

  write(data)           { this.modulator.write(data); }
  /**
   * V.42 (vendor/src/ec): while a link is set, data-mode bits come from and go to
   * it in place of start-stop characters; null puts the characters back.
   */
  setBitLink(link)      { this.modulator._link = link || null; this.demodulator._link = link || null; }
  get txPending()       { return this.modulator.txPending; }
  generateAudio(n) {
    this._advanceHandshake(n);
    const out = this.modulator.generate(n);
    // §6.3.1.2.1 a)-b): the calling modem is silent until it has heard the
    // answerer and waited. The modulator runs on so its clocks stay continuous.
    if (this._phase === V22_HS_PHASE.CALL_SILENT || this._phase === V22_HS_PHASE.CALL_PAUSE) out.fill(0);
    else this._guardOn = this.modulator._guardToneOn;
    return out;
  }
  receiveAudio(samples) {
    // Feed the demodulator first so symbolMag updates before we check it.
    this.demodulator.process(samples);
    this._trackRxDetection(samples);
    this._runCallDetectors(samples);
  }

  /**
   * §6.3.1.2.1 b) and c): the answerer's unscrambled binary 1 (the line at
   * carrier − baud/4) for 155 ms, and later its scrambled binary 1 (carrier
   * without that line) for 270 ms.
   */
  _runCallDetectors(samples) {
    if (this._phase !== V22_HS_PHASE.CALL_SILENT &&
        !(this._phase === V22_HS_PHASE.CALL_SB1 && this._c109At == null)) return;
    const W = this._win;
    for (let i = 0; i < samples.length; i++) {
      W[this._winFill++] = samples[i];
      if (this._winFill < W.length) continue;
      this._winFill = 0;
      const g = (f) => {
        const c = 2 * Math.cos(2 * Math.PI * f / SR); let s1 = 0, s2 = 0;
        for (let j = 0; j < W.length; j++) { const nw = W[j] + c * s1 - s2; s2 = s1; s1 = nw; }
        return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) / W.length;
      };
      const rxC = this._rxCarrier;
      const line = g(rxC - BAUD / 4);
      const rest = g(rxC) + g(2100) + g(rxC + BAUD / 4);
      const usb1 = line > V22_USB1_MIN && line > V22_USB1_RATIO * (rest + V22_EPS);
      if (this._phase === V22_HS_PHASE.CALL_SILENT) {
        this._usb1Run = usb1 ? this._usb1Run + 1 : 0;
        if (this._usb1Run >= V22_USB1_WINDOWS) {
          if (!this._remoteDetected) {
            this._remoteDetected = true;
            this.emit('remote-detected', { rms: this.demodulator.symbolMag, viaUsb1: true });
          }
          this._enterPhase(V22_HS_PHASE.CALL_PAUSE);
          return;
        }
      } else {
        const present = this.demodulator.symbolLevel > V22_REMOTE_MAG_THRESHOLD;
        this._scrRun = (present && !usb1) ? this._scrRun + 1 : 0;
        if (this._scrRun >= V22_SCR_WINDOWS) { this._c109At = this._totalSamples; return; }
      }
    }
  }
  reset() {
    this.modulator.reset(); this.demodulator.reset();
    this._phase              = V22_HS_PHASE.INIT;
    this._phaseSamples       = 0;
    this._totalSamples       = 0;
    this._remoteMagAboveSamp = 0;
    this._remoteDetected     = false;
    this._emittedListening   = false;
    this._rxHeld             = [];
    this._winFill = 0; this._usb1Run = 0; this._scrRun = 0; this._c109At = null;
  }
  /** Read-only, for the status line: which of §6.3.1's steps this end is in. */
  describe()           { const sig = V22_SIGNALS[this._phase]; return sig ? { phase: 3, signal: sig } : null; }
  get name()           { return 'V22'; }
  get bps()            { return 1200; }
  get phase()          { return this._phase; }
  get ready()          { return this._phase === V22_HS_PHASE.DATA; }
  get remoteDetected() { return this._remoteDetected; }
  /** Circuit 109 in data mode, for the lost-carrier hangup. */
  get carrierOn()      { return this.demodulator.signalPresent; }
  get rxEnergy()       { return this.demodulator.symbolMag; }
}

// ─── V.22bis handshake ─────────────────────────────────────────────────────

/**
 * V.22bis start-up, §6.3.1.1, event-driven.
 *
 * Answerer (§6.3.1.1.2): unscrambled binary 1 until the caller answers. 270 ± 40
 * ms of its scrambled 1 or 0 is a V.22 caller: scrambled 1 at 1200 for 765 ms,
 * then data. Its S1 instead: S1 for 100 ms, scrambled 1 at 1200, then 600 ms
 * after circuit 112 scrambled 1 at 2400, and data 200 ms later.
 *
 * Caller (§6.3.1.1.1): silent; after 155 ms of unscrambled 1, 456 ms more, then
 * S1 for 100 ms and scrambled 1 at 1200. The answerer's scrambled 1 for 270 ms
 * finishes at 1200 (§6.3.1.2.1 c), d)); its S1 puts circuit 112 on, then 2400
 * 600 ms later and data 200 ms after that.
 */

// Answerer: INITIAL_TIMED_SILENCE (75 ms) → U11 → either U0011 (S1, 100 ms) →
// TIMED_S11 → S1111 (200 ms) → DATA at 2400, or TIMED_S11 (765 ms) → DATA at 1200.
// The names are spandsp's v22bis_tx.c stages.
const HS_PHASE = Object.freeze({
  INIT:                    'init',
  INITIAL_TIMED_SILENCE:   'initial_timed_silence',
  // The calling modem's own (§6.3.1.1.1); the answerer never enters them.
  CALL_SILENT:             'call_silent',            // (a), listening for USB1
  CALL_PAUSE:              'call_pause',             // (b), the further 456 ms
  CALL_S11:                'call_s11',               // (b)-(c), scrambled 1 @ 1200
  U11:                     'u11',
  U0011:                   'u0011',                  // S1
  TIMED_S11:               'timed_s11',
  S1111:                   's1111',
  DATA:                    'data',
});

// Phase durations (ms). Spec values from V.22bis §6.3.1.1.2 / §6.3.1.2.2.
const HS_DURATION = {
  INITIAL_TIMED_SILENCE: 75,    // §6.3.1.1.2(a) / spandsp 75 ms
  U0011:                100,    // S1: 100 ± 3 ms
  // TIMED_S11 has TWO durations depending on whether we got here via
  // the 2400-path or the 1200-fallback path:
  TIMED_S11_2400:       656,    // 756 - 100 = 656; total elapsed time
                                // from U0011's start, 600 ms after circuit 112
  TIMED_S11_1200:       765,    // §6.3.1.2.2(c): 765 ± 10 ms
                                // the V.22 fallback
  S1111:                200,    // 200 ± 10 ms
  // §6.3.1.1.1, the calling modem.
  CALL_PAUSE:           456,    // (b): a further 456 ± 10 ms of silence
  CALL_TO_2400:         600,    // (d): 600 ± 10 ms after circuit 112 ON
};

// V.22bis detection uses the same narrowband / spectral-shape approach
// as V.22. See V22 class for detailed rationale.
const V22BIS_REMOTE_MAG_THRESHOLD = V22_REMOTE_MAG_THRESHOLD;   // −43 dBm0, as V.22's
// 400 ms, as V.22's, against V.32 AA's teardown.
const V22BIS_REMOTE_DETECT_MS     = 400;
const V22BIS_HANDSHAKE_TIMEOUT_MS = 8000;

// S1 (alternating 00/11 dibits) puts peaks at carrier ± baud/2 and valleys at
// carrier ± baud/4; USB1 peaks at carrier − baud/4 and scrambled 1 is flat. On a
// real caller over SIP the peaks/valleys ratio read 14-25 in S1, under 2 in SB1,
// under 1 in USB1. Four 20 ms windows in a row, 80 ms, fit inside S1's 100.
const V22BIS_S1_DETECTOR_WINDOW_MS    = 20;       // 160 samples @ 8 kHz
const V22BIS_S1_DETECTOR_RATIO        = 2.0;      // peaks > 2x valleys
// RX_HOLD_MAX: received chunks held between the demodulator's data mode and this
// end's. USB1_*: unscrambled binary 1 is dibit 11 every symbol, so its energy sits
// at carrier − baud/4 (2250 Hz in the high channel), clear of the 2100 Hz answer
// tone; eight 20 ms windows is 160 ms, inside §6.3.1.1.1 b)'s 155 ± 10.
const V22BIS_S1_DETECTOR_MIN_CARRIER  = V22_S1_CARRIER_AT_43 * Math.pow(10, -3 / 20);
// Unscrambled binary 1 is dibit 11 every symbol: the same quarter turn each
// time, so its energy sits at carrier − baud/4 (2250 Hz in the high channel),
// clear of the 2100 Hz answer tone and of the carrier itself. Eight 20 ms windows
// is 160 ms, inside §6.3.1.1.1 b)'s 155 ± 10.
// Received chunks held between the demodulator's data mode and this end's.
const RX_HOLD_MAX                     = 64;
const V22BIS_USB1_RATIO               = 4.0;
const V22BIS_USB1_MIN                 = V22_USB1_LINE_AT_43;
const V22BIS_USB1_RUN_LEN             = 8;
const V22BIS_S1_DETECTOR_RUN_LEN      = 4;
// §6.4 retrain. Unanswered S1 is resent after the 1.2 s two-way delay allowance;
// one not followed by sync in 2 s likewise; the Recommendation resends for ever.
const RT_ANSWER_MS = 1200, RT_SYNC_MS = 2000, RT_MAX_TRIES = 10;
// Loss of equalisation: mean squared error past 0.49 of a boundary for 1 s, not in
// the first 2 s of data. A receiver still deciding right at 8 dB sits near 0.3.
const RT_LOSS_ERR = 0.49, RT_LOSS_MS = 1000, RT_HOLD_MS = 2000;
const ms = (t) => Math.round(t * SR / 1000);

/**
 * V.22bis handshake and data-mode driver, both roles. This class runs the
 * transmit sequence (mostly timed); QAMDemodulator runs the receive training,
 * whose 16-way slicer waits on _negotiatedBitRate === 2400.
 *
 * S1 is found spectrally on the raw audio (_runS1Detector), not from symbols as
 * spandsp does: by the time the demodulator has acquired (~67 ms) only ~24
 * symbols of the 100 ms S1 remain, and its carrier loop phantom-locks on S1's
 * regular 90° steps. On S1, _onS1Detected pushes the demodulator to 2400 and
 * moves this end's transmitter on. _trackRxDetection is the coarse "anyone
 * there?" gate behind the 8 s 'no-remote-carrier' failure.
 *
 * Events: 'data', 'ready' {bps, remoteDetected}, 'remote-detected', 'listening',
 * 's1-detected'.
 */
class V22bis extends EventEmitter {
  constructor(role) {
    super();
    this._role     = role;
    const isAnswer = role === 'answer';
    if (!isAnswer) {
      // The caller's flow differs only in the phases _role selects below.
    }

    // The answerer sends on the high carrier and hears the low one.
    const txCarrier  = isAnswer ? CARRIER_HIGH : CARRIER_LOW;
    const rxCarrier  = isAnswer ? CARRIER_LOW  : CARRIER_HIGH;
    this._rxCarrier  = rxCarrier;

    this.modulator = new QAMModulator({
      carrier:       txCarrier,
      bitsPerSymbol: 2,                  // start at V.22 rate during handshake
      // §2.2: the guard tone is the answerer's only (see V22).
      guardTone:     isAnswer,
    });
    this._guardOn = false; this._ghostPh = 0; this._ghostRe = 0; this._ghostIm = 0; this._ghostFar = 0; this._carrierRaw = 0; this._echo = { re: 0, im: 0 };

    this.demodulator = new QAMDemodulator({
      carrier:       rxCarrier,
      bitsPerSymbol: 2,
      // 2400 arms the demodulator's own S1 detector and 2400 branch; V22 leaves
      // the default 1200.
      bitRate:       2400,
    });

    // 'negotiated-rate-change' is the demodulator's symbol-based S1 detector, a
    // backup to the spectral one; 'training-done' at 1200 is the V.22 fallback's
    // cue; 'data' is passed on only once this end reaches DATA.
    this.demodulator.on('negotiated-rate-change', evt => {
      if (evt.bitRate === 2400 && (this._phase === HS_PHASE.U11 || this._phase === HS_PHASE.CALL_S11 ||
                                   (this._role !== 'answer' && this._phase === HS_PHASE.U0011))) {
        this._onS1Detected('demod');
      }
    });
    // §6.3.1.1.2: a V.22 caller's 270 ms of scrambled ones is answered at once; waiting
    // for this receiver's own sustain stage held our scrambled ones back about 1 s.
    this.demodulator.on('v22-caller', () => {
      if (this._phase === HS_PHASE.U11 && !this._s1Detected) {
        this._negotiatedBps = 1200;
        this._enterPhase(HS_PHASE.TIMED_S11);
      }
    });
    this.demodulator.on('training-done', evt => {
      // V.22 fallback: receiver done at 1200 while still in U11.
      if (evt.bitRate === 1200 && this._phase === HS_PHASE.U11) {
        this._negotiatedBps = 1200;
        this._enterPhase(HS_PHASE.TIMED_S11);
      }
      // §6.3.1.1.1 c): the answerer answered our S1 with scrambled ones rather
      // than its own S1 — a V.22 modem — and §6.3.1.2.1 c) and d) finish it.
      if (evt.bitRate === 1200 && this._phase === HS_PHASE.CALL_S11 && !this._s1Detected) {
        this._negotiatedBps = 1200;
        this._enterPhase(HS_PHASE.TIMED_S11);
      }
      // At 2400 this end's transmit timing finishes the sequence.
    });
    this.demodulator.on('retrain-s1', () => this._onRetrainS1());
    this.demodulator.on('data', buf => {
      // Held until DATA, not dropped: the demodulator's readiness is §6.3.1.1.2
      // e)'s receive condition, and a far end ready a little before this end
      // finishes S1111 would otherwise lose its first characters.
      if (this._phase === HS_PHASE.DATA) this.emit('data', buf);
      else if (this._rxHeld.length < RX_HOLD_MAX) this._rxHeld.push(buf);
    });
    this._rxHeld = [];

    // TX state machine
    this._phase               = HS_PHASE.INIT;
    this._phaseSamples        = 0;        // samples elapsed in current phase
    this._totalSamples        = 0;        // samples since handshake start

    // Carrier presence (coarse "is anyone there?" detector)
    this._remoteMagAboveSamp  = 0;
    this._remoteDetected      = false;
    this._emittedListening    = false;

    // Negotiated data rate. Set by 'negotiated-rate-change' (2400)
    // or by the V.22 fallback timeout in TIMED_S11 entry (1200).
    this._negotiatedBps       = 1200;

    // Spectral S1 detector: non-overlapping 20 ms windows, Goertzels at the four
    // bins, V22BIS_S1_DETECTOR_RUN_LEN passing windows in a row.
    this._s1WinSize    = Math.round(V22BIS_S1_DETECTOR_WINDOW_MS * SR / 1000); // 160
    this._s1Buf        = new Float32Array(this._s1WinSize);
    this._s1BufFill    = 0;        // count of samples written into _s1Buf
    this._s1RunLen     = 0;        // consecutive windows above threshold
    this._s1Detected   = false;    // latched once detector fires
    this._usb1RunLen   = 0;        // the caller's USB1 windows (§6.3.1.1.1 b)
    this._c112At       = null;     // the caller's circuit 112 ON, in samples
    this._rtClear();
    this.retrains = 0;
  }

  _rtClear() {
    this._rt = null;            // { tries, sentAt } while a §6.4 retrain runs
    if (this.demodulator) this.demodulator._rtArmed = false;
    this._rtFailed = false;
    this._dataSamples = 0;
    this._lossSamples = 0;
  }

  /** §6.4 a): start a retrain from data mode at 2400 bit/s. */
  retrain() {
    if (this._phase === HS_PHASE.DATA && this._negotiatedBps === 2400 && !this._rt) this._sendRetrain(false);
  }

  _sendRetrain(lost) {
    const tries = this._rt ? this._rt.tries : 0;
    if (tries >= RT_MAX_TRIES) { this._rtFailed = true; this.lost = 'retrain failed'; return; }
    if (!this._rt) this._rxHeld = [];
    this._rt = { tries: tries + 1, sentAt: this._totalSamples };
    this.demodulator._rtArmed = true;
    this._c112At = null;
    // A receiver that is still good goes on until the far end's S1 (as libv90's).
    if (lost || this.demodulator.trainingStage !== RX_TRAINING.NORMAL_OPERATION) this.demodulator.retrainRx();
    this._enterPhase(HS_PHASE.U0011);
  }

  /** §6.4 b): the far end's S1 has ended; the timed part runs from here. */
  _onRetrainS1() {
    if (this._negotiatedBps !== 2400 || this._rtFailed) return;
    if (this._phase !== HS_PHASE.DATA && !this._rt) return;
    const answered = this._rt && this._totalSamples - this._rt.sentAt <= ms(100 + RT_ANSWER_MS);
    if (!this._rt) { this._rxHeld = []; this._rt = { tries: 0, sentAt: 0 }; this.demodulator._rtArmed = true; }
    if (!answered) { this._rt.sentAt = this._totalSamples; this._enterPhase(HS_PHASE.U0011); }
    this._c112At = this._totalSamples;
  }

  _watchLoss(n) {
    this._dataSamples += n;
    if (this._negotiatedBps !== 2400 || this._dataSamples < ms(RT_HOLD_MS)) return;
    const d = this.demodulator;
    // A carrier drop restarts the receiver from acquisition, which data mode never completes.
    if (d.signalPresent && (d.errLong > RT_LOSS_ERR || d.trainingStage !== RX_TRAINING.NORMAL_OPERATION)) {
      if ((this._lossSamples += n) >= ms(RT_LOSS_MS)) this._sendRetrain(true);
    } else this._lossSamples = 0;
  }

  /** S1 heard ('demod' or 'spectral'): transmitter to U0011, demodulator to 2400. */
  _onS1Detected(source) {
    if (this._s1Detected) return;
    // The calling modem hears the ANSWERER's S1 after sending its own, and it
    // turns circuit 112 on rather than replying (§6.3.1.1.1 c).
    if (this._role !== 'answer' &&
        (this._phase === HS_PHASE.CALL_S11 || this._phase === HS_PHASE.U0011)) {
      this._onAnswererS1(source); return;
    }
    if (this._phase !== HS_PHASE.U11) return;
    this._s1Detected   = true;
    this._negotiatedBps = 2400;

    // A late detection can find the demodulator already in SUSTAINING, which
    // ignores _negotiatedBitRate and would finish at 1200: put it back so the
    // 2400 branch's 450 ms timer can run.
    this.demodulator._negotiatedBitRate = 2400;
    this.demodulator._patternRepeats    = 0;
    if (this.demodulator._training === RX_TRAINING.SCRAMBLED_ONES_AT_1200_SUSTAINING) {
      this.demodulator._training      = RX_TRAINING.SCRAMBLED_ONES_AT_1200;
      this.demodulator._trainingCount = 0;
    }

    // S1 proves a V.22bis far end. Marked here because _trackRxDetection's 400 ms
    // may not have run yet (early in a call the caller's carrier is part-hidden by
    // guard-tone echo), and 'ready' with remoteDetected=false fails the handshake.
    if (!this._remoteDetected) {
      this._remoteDetected = true;
      this.emit('remote-detected', {
        rms:           this.demodulator.symbolMag,
        carrierEnergy: this._carrierEnergy || 0,
        ghostEnergy:   this._ghostEnergy   || 0,
        viaS1:         true,
      });
    }

    this.emit('s1-detected', { source });
    this._enterPhase(HS_PHASE.U0011);
  }

  /**
   * §6.3.1.1.1 c): "if unscrambled repetitive double dibit 00 and 11 at 1200
   * bit/s is detected in the high channel, then at the end of receipt of this
   * signal the modem shall apply an ON condition to circuit 112", and d) times
   * the move to 2400 from there. The detector fires 80 ms into a 100 ms S1, so
   * its end is taken as 20 ms on.
   */
  _onAnswererS1(source) {
    this._s1Detected    = true;
    this._negotiatedBps = 2400;
    this.demodulator._negotiatedBitRate = 2400;
    this.demodulator._patternRepeats    = 0;
    if (this.demodulator._training === RX_TRAINING.SCRAMBLED_ONES_AT_1200_SUSTAINING) {
      this.demodulator._training      = RX_TRAINING.SCRAMBLED_ONES_AT_1200;
      this.demodulator._trainingCount = 0;
    }
    if (!this._remoteDetected) {
      this._remoteDetected = true;
      this.emit('remote-detected', { rms: this.demodulator.symbolMag, viaS1: true });
    }
    this._c112At = this._totalSamples + Math.round(20 * SR / 1000);
    this.emit('s1-detected', { source });
  }

  /** V.8 agreed this modulation: the 1800 Hz anti-AA test is dropped, as in V22. */
  setV8Complete(done) { this._v8Agreed = !!done; }

  _enterPhase(phase) {
    this._phase        = phase;
    this._phaseSamples = 0;
    // Entered from the receive side, the next block is the phase's first, not its second.
    this._phaseFresh   = !this._advancing;
    const held = this._rt ? this.modulator._bitQueue : null;   // a retrain keeps the DTE's data
    switch (phase) {
      case HS_PHASE.CALL_SILENT:
        this.modulator.setBitsPerSymbol(2);
        this.modulator.setMode('unscr-ones');      // emitted as silence; see generateAudio
        break;
      case HS_PHASE.CALL_PAUSE:
        this.modulator.setBitsPerSymbol(2);
        this.modulator.setMode('unscr-ones');      // emitted as silence; see generateAudio
        // What the receiver made of the line before the answerer's unscrambled
        // binary 1 — an answer tone, after V.8 or instead of it — is not V.22bis,
        // and a demodulator that trained on it reads the real signal wrongly. It
        // starts again on the signal §6.3.1.1.1 b) has just confirmed, and the
        // bytes it held from the tone go with it (ANSam's reversals frame as 'U').
        this.demodulator.reset();
        this._rxHeld = [];
        break;
      case HS_PHASE.CALL_S11:
        this.modulator.setBitsPerSymbol(2);
        this.modulator.setMode('scr-ones');
        break;
      case HS_PHASE.INITIAL_TIMED_SILENCE:
        // §6.3.1.1.2 a)'s 75 ms of no signal: generateAudio() outputs zero in
        // this phase; the mode only keeps the modulator's clock running.
        this.modulator.setBitsPerSymbol(2);
        this.modulator.setMode('unscr-ones');
        break;
      case HS_PHASE.U11:
        this.modulator.setBitsPerSymbol(2);
        this.modulator.setMode('unscr-ones');
        if (!this._emittedListening) {
          this._emittedListening = true;
          this.emit('listening', { phase: 'u11' });
        }
        break;
      case HS_PHASE.U0011:
        // S1 — alternating 00/11 dibits at 1200 baud, 100 ms.
        this.modulator.setBitsPerSymbol(2);
        this.modulator.setMode('alt-00-11');
        break;
      case HS_PHASE.TIMED_S11:
        // 656 ms on the 2400 path (756 from U0011's start), 765 on the 1200 path.
        this.modulator.setBitsPerSymbol(2);
        this.modulator.setMode('scr-ones');
        break;
      case HS_PHASE.S1111:
        // 16-QAM, 200 ms; the demodulator went 16-way on its own 450 ms after
        // SCRAMBLED_ONES_AT_1200 in 2400 mode.
        this.modulator.setBitsPerSymbol(4);
        this.modulator.setMode('scr-ones');
        break;
      case HS_PHASE.DATA:
        this.modulator.setBitsPerSymbol(this._negotiatedBps === 2400 ? 4 : 2);
        this.modulator.setMode('data');
        if (held) this.modulator._bitQueue = held;
        if (this._negotiatedBps === 1200) this.demodulator.endSustain();
        if (this._rt) {
          this.retrains++;
          this._rtClear();
          this.emit('retrained', { bps: this._negotiatedBps });
        } else {
          this.emit('ready', {
            bps:            this._negotiatedBps,
            remoteDetected: this._remoteDetected,
          });
        }
        for (const b of this._rxHeld.splice(0)) this.emit('data', b);
        return;
    }
    if (held) this.modulator._bitQueue = held;
  }

  _advanceHandshake(n) {
    if (this._phase === HS_PHASE.INIT) {
      this._enterPhase(this._role === 'answer' ? HS_PHASE.INITIAL_TIMED_SILENCE : HS_PHASE.CALL_SILENT);
      return;
    }
    if (this._phase === HS_PHASE.DATA || this._rtFailed) return;

    if (this._phaseFresh) this._phaseFresh = false; else this._phaseSamples += n;
    this._totalSamples += n;
    if (this._rt) {
      const since = this._totalSamples - (this._c112At == null ? this._rt.sentAt : this._c112At);
      if (since > ms(this._c112At == null ? 100 + RT_ANSWER_MS : RT_SYNC_MS)) { this._sendRetrain(false); return; }
    }

    // No far end at all: fail cleanly rather than connect.
    const totalMs = this._totalSamples * 1000 / SR;
    if (!this._remoteDetected && totalMs >= Math.max(V22BIS_HANDSHAKE_TIMEOUT_MS, handshakeTimeoutMs(this._role))) {
      this._negotiatedBps = 1200;
      this._enterPhase(HS_PHASE.DATA);
      return;
    }

    switch (this._phase) {
      case HS_PHASE.INITIAL_TIMED_SILENCE: {
        const durSamples = Math.round(HS_DURATION.INITIAL_TIMED_SILENCE * SR / 1000);
        if (this._phaseSamples >= durSamples) {
          this._enterPhase(HS_PHASE.U11);
        }
        return;
      }
      // ── The calling modem, §6.3.1.1.1 ───────────────────────────────────
      case HS_PHASE.CALL_SILENT:
        // (a)-(b): silent until 155 ms of the answerer's unscrambled binary 1;
        // _runUsb1Detector advances this phase.
        return;
      case HS_PHASE.CALL_PAUSE: {
        const durSamples = Math.round(HS_DURATION.CALL_PAUSE * SR / 1000);
        if (this._phaseSamples >= durSamples) this._enterPhase(HS_PHASE.U0011);
        return;
      }
      case HS_PHASE.CALL_S11:
        // (c)-(d): scrambled binary 1 at 1200 until the answerer's S1 says 2400,
        // then 2400 600 ms after circuit 112 comes on. The 1200 path leaves
        // through 'training-done'.
        if (this._c112At != null &&
            this._totalSamples - this._c112At >= Math.round(HS_DURATION.CALL_TO_2400 * SR / 1000)) {
          this._enterPhase(HS_PHASE.S1111);
        }
        return;
      case HS_PHASE.U11:
        // Answerer path is event-driven: its _runS1Detector fires
        // _onS1Detected when it sees the CALLER's S1, or 'training-done'
        // at 1200 falls back to TIMED_S11. Nothing to do per-block.
        return;
      case HS_PHASE.U0011: {
        // S1 transmission: 100 ms. The caller follows its own S1 with scrambled
        // binary 1 and waits for the answerer's (§6.3.1.1.1 b); the answerer's
        // follows the caller's and is timed from it.
        const durSamples = Math.round(HS_DURATION.U0011 * SR / 1000);
        if (this._phaseSamples >= durSamples) {
          this._enterPhase(this._role === 'answer' && !this._rt ? HS_PHASE.TIMED_S11 : HS_PHASE.CALL_S11);
        }
        return;
      }
      case HS_PHASE.TIMED_S11: {
        const durMs = (this._negotiatedBps === 2400)
          ? HS_DURATION.TIMED_S11_2400
          : HS_DURATION.TIMED_S11_1200;
        const durSamples = Math.round(durMs * SR / 1000);
        if (this._phaseSamples >= durSamples) {
          if (this._negotiatedBps === 2400) {
            this._enterPhase(HS_PHASE.S1111);
          } else {
            this._enterPhase(HS_PHASE.DATA);
          }
        }
        return;
      }
      case HS_PHASE.S1111: {
        const durSamples = Math.round(HS_DURATION.S1111 * SR / 1000);
        // A retrain also waits for the receiver's 32 ones at 2400 bit/s.
        const rxDone = !this._rt || (this.demodulator.trainingStage === RX_TRAINING.NORMAL_OPERATION &&
                                     !this.demodulator._rtHunt);
        if (this._phaseSamples >= durSamples && rxDone) {
          this._enterPhase(HS_PHASE.DATA);
        }
        return;
      }
    }
  }

  _trackRxDetection(samples) {
    // Coarse "is anyone there?" check via narrowband + spectral-
    // shape tests. Same logic as the V22 class — see there for the
    // V.32 Signal AA rejection rationale.
    const mag = this.demodulator.symbolLevel;
    const detectSamples = Math.round(V22BIS_REMOTE_DETECT_MS * SR / 1000);

    this._goertzelRxCarrier(samples);
    this._goertzelGhost(samples);
    this._goertzelFskMark(samples);
    const carrierEnergy = this._carrierEnergy || 0;
    const ghostEnergy   = this._ghostEnergy   || 0;
    const fskEnergy     = this._fskMarkEnergy || 0;

    // Dropped after V.8 agreed the modulation, as in the V22 class.
    const magOK      = mag > V22BIS_REMOTE_MAG_THRESHOLD;
    const spectralOK = this._v8Agreed || ncfg.v22MagOnlyDetect
      ? true
      : (carrierEnergy > 3 * (farGhost(this, magOK) + V22_EPS));

    // A Bell 103 caller's pure 1270 Hz mark leaks into the 1200 Hz bin enough to
    // pass the 3:1 test. V.22 has about equal energy at 1200 and 1270 (0.3-3.3 in
    // captures); Bell 103 has none at 1200. Requiring 1270 ≤ 4×1200 rejects it.
    // The inverse test (carrier > 1.5×1270) rejected real V.22.
    const notBell103 = fskEnergy <= 4 * carrierEnergy + 0.002;

    if (magOK && spectralOK && notBell103) {
      this._remoteMagAboveSamp += samples.length;
      if (!this._remoteDetected && this._remoteMagAboveSamp >= detectSamples) {
        this._remoteDetected = true;
        this.emit('remote-detected', {
          rms:           mag,
          carrierEnergy: carrierEnergy,
          ghostEnergy:   ghostEnergy,
          fskEnergy:     fskEnergy,
        });
      }
    } else {
      this._remoteMagAboveSamp = 0;
    }
  }

  _goertzelRxCarrier(samples) {
    const f = this._rxCarrier;
    const k = 2 * Math.PI * f / SR;
    const c = 2 * Math.cos(k);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < samples.length; i++) {
      const nw = samples[i] + c * s1 - s2;
      s2 = s1; s1 = nw;
    }
    const mag = Math.sqrt(s1*s1 + s2*s2 - c*s1*s2) / samples.length;
    this._carrierRaw = mag;
    this._carrierEnergy = (this._carrierEnergy || 0) * 0.8 + mag * 0.2;
  }

  _goertzelGhost(samples) {
    ghostBlock(this, samples);
  }

  /** Goertzel at 1270 Hz, Bell 103's mark, for _trackRxDetection's rejection. */
  _goertzelFskMark(samples) {
    const k = 2 * Math.PI * 1270 / SR;
    const c = 2 * Math.cos(k);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < samples.length; i++) {
      const nw = samples[i] + c * s1 - s2;
      s2 = s1; s1 = nw;
    }
    const mag = Math.sqrt(s1*s1 + s2*s2 - c*s1*s2) / samples.length;
    this._fskMarkEnergy = (this._fskMarkEnergy || 0) * 0.8 + mag * 0.2;
  }

  /** Spectral S1 detector; see V22BIS_S1_DETECTOR_*. */
  _runS1Detector(samples) {
    // The answerer listens for the caller's S1 in U11; the caller for the
    // answerer's from the start of its own (§6.3.1.1.1 c). §6.3.1.1.2 b) has the
    // answerer reply "at the end of receipt", but an answerer that replies as soon
    // as it recognises S1 overlaps ours, and the channels are separate, so there
    // is no reason to be deaf through it.
    const callerListening = this._role !== 'answer' &&
      (this._phase === HS_PHASE.U0011 || this._phase === HS_PHASE.CALL_S11);
    if (this._phase !== HS_PHASE.U11 && !callerListening) return;
    if (this._s1Detected) return;

    for (let i = 0; i < samples.length; i++) {
      this._s1Buf[this._s1BufFill++] = samples[i];

      if (this._s1BufFill >= this._s1WinSize) {
        // Window full — evaluate.
        const rxC = this._rxCarrier;
        const m900  = this._goertzelOnS1Buf(rxC - 300);  // 900 Hz for ans
        const m1500 = this._goertzelOnS1Buf(rxC + 300);  // 1500 Hz
        const m1050 = this._goertzelOnS1Buf(rxC - 150);  // 1050 Hz
        const m1350 = this._goertzelOnS1Buf(rxC + 150);  // 1350 Hz
        const mCar  = this._goertzelOnS1Buf(rxC);         // 1200 Hz

        const peaks   = (m900  + m1500) / 2;
        const valleys = (m1050 + m1350) / 2;
        const ratio   = peaks / (valleys + V22_EPS);

        if (ratio > V22BIS_S1_DETECTOR_RATIO &&
            mCar  > V22BIS_S1_DETECTOR_MIN_CARRIER) {
          this._s1RunLen++;
          if (this._s1RunLen >= V22BIS_S1_DETECTOR_RUN_LEN) {
            this._s1BufFill = 0;
            this._onS1Detected('spectral');
            return;
          }
        } else {
          this._s1RunLen = 0;
        }
        this._s1BufFill = 0;
      }
    }
  }

  /**
   * Goertzel evaluated over the full _s1Buf (length = _s1WinSize).
   * The buffer is filled linearly (not circular) so iteration is from
   * index 0 to _s1WinSize - 1.
   */
  _goertzelOnS1Buf(freq) {
    const k = 2 * Math.PI * freq / SR;
    const c = 2 * Math.cos(k);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < this._s1WinSize; i++) {
      const nw = this._s1Buf[i] + c * s1 - s2;
      s2 = s1; s1 = nw;
    }
    return Math.sqrt(s1*s1 + s2*s2 - c*s1*s2) / this._s1WinSize;
  }

  write(data) { this.modulator.write(data); }
  /** V.42: as V22's. */
  setBitLink(link) { this.modulator._link = link || null; this.demodulator._link = link || null; }
  get txPending() { return this.modulator.txPending; }

  generateAudio(n) {
    this._advancing = true;
    this._advanceHandshake(n);
    this._advancing = false;
    // INITIAL_TIMED_SILENCE: emit zero output (no carrier, no guard
    // tone). Spec §6.3.1.1.2(a) "no signal".
    if (this._phase === HS_PHASE.INITIAL_TIMED_SILENCE ||
        this._phase === HS_PHASE.CALL_SILENT || this._phase === HS_PHASE.CALL_PAUSE) {
      // Drain the modulator's internal symbol clock by generating
      // and discarding — keeps phase/baud accumulators consistent
      // with elapsed time so the post-silence carrier comes up at
      // a deterministic phase. Multiply output by zero.
      const out = this.modulator.generate(n);
      out.fill(0);
      return out;
    }
    this._guardOn = this.modulator._guardToneOn;
    return this.modulator.generate(n);
  }

  receiveAudio(samples) {
    // Feed demodulator first so symbolMag updates before detection.
    this.demodulator.process(samples);
    if (this._phase === HS_PHASE.DATA && !this._rt) this._watchLoss(samples.length);
    this._trackRxDetection(samples);
    this._runS1Detector(samples);
    this._runUsb1Detector(samples);
  }

  /**
   * §6.3.1.1.1 b): the calling modem's cue — 155 ms of the answerer's
   * unscrambled binary 1. Same 20 ms windows as the S1 detector.
   */
  _runUsb1Detector(samples) {
    if (this._phase !== HS_PHASE.CALL_SILENT) return;
    for (let i = 0; i < samples.length; i++) {
      this._s1Buf[this._s1BufFill++] = samples[i];
      if (this._s1BufFill < this._s1WinSize) continue;
      this._s1BufFill = 0;
      const rxC = this._rxCarrier;
      const line = this._goertzelOnS1Buf(rxC - BAUD / 4);
      const rest = this._goertzelOnS1Buf(rxC) + this._goertzelOnS1Buf(2100) +
                   this._goertzelOnS1Buf(rxC + BAUD / 4);
      if (line > V22BIS_USB1_MIN && line > V22BIS_USB1_RATIO * (rest + V22_EPS)) {
        if (++this._usb1RunLen >= V22BIS_USB1_RUN_LEN) {
          if (!this._remoteDetected) {
            this._remoteDetected = true;
            this.emit('remote-detected', { rms: this.demodulator.symbolMag, viaUsb1: true });
          }
          this._enterPhase(HS_PHASE.CALL_PAUSE);
          return;
        }
      } else {
        this._usb1RunLen = 0;
      }
    }
  }

  reset() {
    this.modulator.reset();
    this.demodulator.reset();
    this._phase              = HS_PHASE.INIT;
    this._phaseSamples       = 0;
    this._totalSamples       = 0;
    this._remoteMagAboveSamp = 0;
    this._remoteDetected     = false;
    this._emittedListening   = false;
    this._negotiatedBps      = 1200;
    this._carrierEnergy      = 0;
    this._ghostEnergy        = 0;
    // S1 detector
    this._s1Buf.fill(0);
    this._s1BufFill          = 0;
    this._s1RunLen           = 0;
    this._s1Detected         = false;
    this._usb1RunLen         = 0;
    this._c112At             = null;
    this._rxHeld             = [];
    this._rtClear();
  }

  /** Read-only, for the status line: which of §6.3.1's steps this end is in. */
  describe()           { const sig = V22_SIGNALS[this._phase]; return sig ? { phase: 3, signal: sig } : null; }
  get name()           { return 'V22bis'; }
  get bps()            { return this._negotiatedBps; }
  get phase()          { return this._phase; }
  get ready()          { return this._phase === HS_PHASE.DATA; }
  get carrying()       { return this._phase === HS_PHASE.DATA; }
  get remoteDetected() { return this._remoteDetected; }
  /** Circuit 109 in data mode, for the lost-carrier hangup. */
  get carrierOn()      { return this.demodulator.signalPresent; }
  get rxEnergy()       { return this.demodulator.symbolMag; }
}

module.exports = {
  V22, V22bis,
  QAMModulator, QAMDemodulator,
  V22Scrambler,
  HS_PHASE, HS_DURATION,
  // Useful constants and helpers for tests and other modules:
  CARRIER_LOW, CARRIER_HIGH, BAUD, SPS, PEAK_TARGET, GUARD_FREQ,
  PHASE_CHANGE, QUADRANT_POINT,
  rrcImpulse, buildRrcTaps, RRC,
  mapSymbol,
};
