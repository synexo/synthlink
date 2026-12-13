'use strict';

/*!
 * @license
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Copyright (C) 2003-2009 Steve Underwood <steveu@coppice.org>   (original C)
 * Copyright (C) 2026 Joseph Quinn                                 (JavaScript port)
 *
 * Derived from spandsp <https://github.com/freeswitch/spandsp>, src/v22bis_rx.c, which is
 * licensed under the GNU Lesser General Public License version 2.1.
 * Distributed here under the GNU General Public License version 3 or later, as
 * permitted by LGPL-2.1 section 3. The original work remains LGPL-2.1 upstream.
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option) any later
 * version. Distributed WITHOUT ANY WARRANTY; without even the implied warranty
 * of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 */

// ═══════════════════════════════════════════════════════════════════════════
// V.22 / V.22bis demodulator: a port of spandsp's v22bis_rx.c, its structure,
// constants and training state machine kept. Bandpass-RRC front end (27 taps,
// 12 phase sets; V22RxRRC.js), one-shot AGC, Costas-style carrier tracking,
// complex T/2 LMS equaliser, Gardner sync at 45°, and the RX training stages;
// bytes flow only in NORMAL_OPERATION. Float throughout, with input scaled by
// 32768 where spandsp's int16 power meter needs it. Added: a UART framer (spandsp
// stops at bits). One deviation: a carrier-down edge keeps the filter and power
// meter (_softCarrierDownReset).
// ═══════════════════════════════════════════════════════════════════════════

const { EventEmitter } = require('events');

const {
  SR, BAUD, SPS, CARRIER_LOW, CARRIER_HIGH, GUARD_FREQ,
  PHASE_CHANGE, QUADRANT_POINT,
  RRC_BETA, RRC_SPAN, rrcImpulse, buildRrcTaps, RRC,
  V22Scrambler,
} = require('./V22Common');

const {
  RX_PULSESHAPER_COEFF_SETS,
  RX_PULSESHAPER_FILTER_STEPS,
  RX_PULSESHAPER_1200_RE,
  RX_PULSESHAPER_1200_IM,
  RX_PULSESHAPER_2400_RE,
  RX_PULSESHAPER_2400_IM,
} = require('./V22RxRRC');

// ─── Constants ─────────────────────────────────────────────────────────────

// spandsp is int16; scaling input by 32768 keeps its power-meter math as written.
const RX_AMP_SCALE = 32768;

// Equalizer
const EQUALIZER_LEN     = 17;
const ERR_LONG_BAUDS    = 512;   // about 0.85 s
const S1_CLAMP_BAUDS    = 24;    // 40 ms of S1: random data does this once in 2^48 bauds
const EQUALIZER_PRE_LEN = 8;
const EQUALIZER_DELTA   = 0.25;          // spandsp v22bis_rx.c #97
const LMS_LEAK_RATE     = 0.9999;        // spandsp complex_vector_float.c #199

// Power meter
const POWER_METER_SHIFT = 5;             // spandsp v22bis_rx.c v22bis_rx_restart power_meter_init(s, 5)

// spandsp's cutoffs (−45.5 ± 2.5 dBm0, i.e. 6063 and 1917 on its meter) came on at
// −38 on this front end, not −43. So they are set from this receiver's own reading
// of V.22, 0.0595 at −10 dBm0: ON at −43, OFF at −48 (§4.4/V.22bis).
const MAG_AT_MINUS10    = 0.0595;
const powerAt = (dbm0) => (MAG_AT_MINUS10 * Math.pow(10, (dbm0 + 10) / 20) * RX_AMP_SCALE) ** 2;
const CARRIER_ON_POWER  = powerAt(-43);
const CARRIER_OFF_POWER = powerAt(-48);
// §3.2/V.22bis: "Circuit 109 shall turn OFF 40 to 65 ms after the level of the
// received signal ... falls below the relevant threshold". It dropped on the first
// sample under it, and the 4 ms meter follows scrambled data's envelope, which at
// −42 dBm0 dips 6 dB often enough to restart the receiver mid-frame.
const CARRIER_OFF_HOLD = Math.round(0.040 * SR);

// dbm0 / power-meter helpers (matching spandsp's telephony.h)
const DBM0_MAX_POWER          = 3.14;
const POWER_METER_FULL_SCALE  = 32767 * 32767;

function dbToPowerRatio(db) {
  return Math.pow(10, db / 10);
}
function powerMeterLevelDbm0(level) {
  let l = level - DBM0_MAX_POWER;
  if (l > 0) l = 0;
  return Math.floor(dbToPowerRatio(l) * POWER_METER_FULL_SCALE);
}

// AGC formula in spandsp (float build, line 918):
//   agc_scaling = 0.18f * 3.60f / root_power
//   where root_power = sqrt(power) = sqrt(int16² IIR) ≈ s_int16_rms
const AGC_SCALING_NUMERATOR = 0.18 * 3.60;

// Initial AGC scaling before signal arrives (spandsp v22bis_rx_restart
// line 1029: `s->rx.agc_scaling = 0.0005f * 0.025f`)
const AGC_INITIAL_SCALING = 0.0005 * 0.025;

// spandsp's carrier loop works in int32 phase (2^32 a cycle); its track_p/track_i
// (v22bis_rx_restart: i = 8000 calling / 40000 answering, p = 8e6) convert by this.
const PHASE_UNITS_TO_RADIANS = (2 * Math.PI) / 4294967296;  // 2π / 2^32
const CARRIER_TRACK_P                 = 8000000.0 * PHASE_UNITS_TO_RADIANS; // ≈ 0.01170
const CARRIER_TRACK_I_CALLER          =    8000.0 * PHASE_UNITS_TO_RADIANS; // ≈ 1.170e-5
const CARRIER_TRACK_I_ANSWERER        =   40000.0 * PHASE_UNITS_TO_RADIANS; // ≈ 5.852e-5
// spandsp also slows track_i to 8000 once NORMAL_OPERATION is reached (line 728).
const CARRIER_TRACK_I_NORMAL          =    8000.0 * PHASE_UNITS_TO_RADIANS;

// eq_put_step falls by COEFF_SETS a sample; the reload is half a baud in
// coeff-set units: (8000/600/2)·12 = 80.
const RX_EQ_STEP_PER_HALF_BAUD = (40 * RX_PULSESHAPER_COEFF_SETS) / (3 * 2); // = 80

// Gardner timing recovery
const GARDNER_THRESHOLD = 16;            // |integrate| ≥ 16 → kick the timing
// Gardner step: 256 at restart, 32 at training_count 30, 4 from 40 (spandsp).
const GARDNER_STEP_INITIAL  = 256;
const GARDNER_STEP_COARSE   =  32;
const GARDNER_STEP_NORMAL   =   4;

// 45° rotation factor for symbol_sync's Gardner detector. Pre-baked from
// spandsp's `static const complexf_t x = {0.894427f, 0.44721f}` (line 396).
const ROT_45_RE = 0.894427;
const ROT_45_IM = 0.44721;

// Phase-step lookup (spandsp v22bis_rx.c line 137).
//   phase_steps[(nearest>>2) - last(nearest>>2)] = raw_bits
const PHASE_STEPS_RX = [1, 0, 2, 3];

// 16-way decision space-map for V.22bis 16-QAM (spandsp v22bis_rx.c line 127).
const SPACE_MAP_V22BIS = [
  [11, 9, 9, 6, 6, 7],
  [10, 8, 8, 4, 4, 5],
  [10, 8, 8, 4, 4, 5],
  [13,12,12, 0, 0, 2],
  [13,12,12, 0, 0, 2],
  [15,14,14, 1, 1, 3],
];

// V.22bis constellation. Spandsp's table (v22bis_tx.c line 384). Indices
// 0-15: high 2 bits = quadrant, low 2 bits = position-within-quadrant.
const V22BIS_CONSTELLATION = [
  { re:  1, im:  1 }, { re:  3, im:  1 }, { re:  1, im:  3 }, { re:  3, im:  3 },
  { re: -1, im:  1 }, { re: -1, im:  3 }, { re: -3, im:  1 }, { re: -3, im:  3 },
  { re: -1, im: -1 }, { re: -3, im: -1 }, { re: -1, im: -3 }, { re: -3, im: -3 },
  { re:  1, im: -1 }, { re:  1, im: -3 }, { re:  3, im: -1 }, { re:  3, im: -3 },
];

// RX training stage codes (spandsp private/v22bis.h)
const RX_TRAINING = {
  NORMAL_OPERATION:                     0,
  SYMBOL_ACQUISITION:                   1,
  LOG_PHASE:                            2,  // unused in spandsp main path
  UNSCRAMBLED_ONES:                     3,
  UNSCRAMBLED_ONES_SUSTAINING:          4,
  SCRAMBLED_ONES_AT_1200:               5,
  SCRAMBLED_ONES_AT_1200_SUSTAINING:    6,
  WAIT_FOR_SCRAMBLED_ONES_AT_2400:      7,
  PARKED:                               8,
};

// Convert milliseconds → V.22 symbols (600 baud). Mirrors spandsp's
// `ms_to_symbols(t)` macro (= t * 600 / 1000).
function msToSymbols(ms) { return Math.floor((ms * BAUD) / 1000); }

// ─── PowerMeter ────────────────────────────────────────────────────────────

class PowerMeter {
  constructor(shift = POWER_METER_SHIFT) {
    this.shift = shift;
    this.reading = 0;
  }
  reset() { this.reading = 0; }
  /** Update with one int16-equivalent sample. Returns running power. */
  update(amp) {
    this.reading += ((amp * amp) - this.reading) >> this.shift;
    return this.reading;
  }
}

// ─── QAMDemodulator ────────────────────────────────────────────────────────
// Per sample: carrier, RRC filter, power meter. Per half baud: AGC'd baseband
// into the equaliser; every other one, the symbol pipeline (Gardner, equaliser,
// slicer, training).

class QAMDemodulator extends EventEmitter {
  constructor({
    carrier,
    bitsPerSymbol = 2,
    bitRate = 1200,           // 1200 (V.22) or 2400 (V.22bis); affects S1 detection.
                              // 2400 listens for S1 and may promote to 2400;
                              // 1200 (plain V.22) stays committed to 1200.
    enableCarrierGate = true,
    debugSink = null,
  }) {
    super();

    if (carrier !== CARRIER_LOW && carrier !== CARRIER_HIGH) {
      throw new Error(`Invalid V.22 carrier: ${carrier} (expected ${CARRIER_LOW} or ${CARRIER_HIGH})`);
    }
    if (bitRate !== 1200 && bitRate !== 2400) {
      throw new Error(`Invalid V.22 bitRate: ${bitRate} (expected 1200 or 2400)`);
    }

    this._carrier = carrier;
    this._bps     = bitsPerSymbol;
    // Calling-party RX listens on the high carrier (2400); answerer on
    // low (1200). Spandsp uses `s->calling_party` to switch RRC tables
    // and carrier_track_i; we map from carrier frequency.
    this._callingParty = (carrier === CARRIER_HIGH);

    this._enableCarrierGate = enableCarrierGate;
    this._debugSink = debugSink;

    // Emit a bit through the descrambler + UART framer.
    this._descrambler = new V22Scrambler();

    // Signal-present hysteresis (carrier_on_power / carrier_off_power)
    this._signalPresent = false;
    this._lowRun        = 0;        // samples under CARRIER_OFF_POWER, toward §3.2's 40 ms
    this._gatedBytes    = 0;

    // Pick the RRC tables for this carrier
    if (this._callingParty) {
      this._rxRrcRe = RX_PULSESHAPER_2400_RE;
      this._rxRrcIm = RX_PULSESHAPER_2400_IM;
    } else {
      this._rxRrcRe = RX_PULSESHAPER_1200_RE;
      this._rxRrcIm = RX_PULSESHAPER_1200_IM;
    }

    // RRC filter circular buffer (raw input × RX_AMP_SCALE)
    this._rrcBuf      = new Float32Array(RX_PULSESHAPER_FILTER_STEPS);
    this._rrcStep     = 0;

    // Power meter
    this._powerMeter  = new PowerMeter();

    // Equalizer
    this._eqCoeffRe   = new Float32Array(EQUALIZER_LEN);
    this._eqCoeffIm   = new Float32Array(EQUALIZER_LEN);
    this._eqBufRe     = new Float32Array(EQUALIZER_LEN);
    this._eqBufIm     = new Float32Array(EQUALIZER_LEN);
    this._eqStep      = 0;
    this._eqPutStep   = 20 - 1;
    this._eqDelta     = EQUALIZER_DELTA / EQUALIZER_LEN;

    // Carrier NCO (DDS replacement). Phase in radians.
    this._carrierPhase     = 0;
    // Initial rate puts the local oscillator at the expected carrier.
    // Spandsp uses HIGH for caller, LOW for answerer.
    this._carrierBaseRate  = (2 * Math.PI * carrier) / SR;
    this._carrierPhaseRate = this._carrierBaseRate;

    // Carrier-tracking PI gains
    this._carrierTrackP    = CARRIER_TRACK_P;
    this._carrierTrackI    = this._callingParty ? CARRIER_TRACK_I_CALLER : CARRIER_TRACK_I_ANSWERER;

    // AGC
    this._agcScaling       = AGC_INITIAL_SCALING;

    // Gardner state
    this._gardnerIntegrate = 0;
    this._gardnerStep      = GARDNER_STEP_INITIAL;
    this._totalBaudTimingCorrection = 0;

    // Per-baud-pair phase tracker
    this._baudPhase        = 0;

    // Training state machine
    this._training         = RX_TRAINING.SYMBOL_ACQUISITION;
    this._trainingCount    = 0;
    this._patternRepeats   = 0;
    this._lastRawBits      = 0;
    this._constellationState = 0;
    this._sixteenWayDecisions = false;
    this._negotiatedBitRate   = 1200;
    this._bitRate          = bitRate;
    this._rtHunt = false;
    this._rtArmed = false;
    this._s1Repeats = 0;
    this._prevZ = { re: 0, im: 0 };
    this._errLong = 0;

    // UART framer state
    this._uartState  = 'IDLE';
    this._uartBits   = [];
    this._uartCount  = 0;
    this._sustainHeld = [];

    // Diagnostic counters
    this._totalSamples = 0;
    this._symbolsSeen  = 0;

    // symbolMag: post-RRC, pre-AGC magnitude in input units, for V22.js's own
    // carrier detection (V22_MAG_AT_LINE is on this scale).
    this._symbolMagSmoothed = 0;
    this._symbolMagLevel    = 0;

    // Initial equalizer coefficients
    this._equalizerCoefficientReset();
  }

  // Diagnostic accessors
  get signalPresent() { return this._signalPresent; }
  get gatedBytes()    { return this._gatedBytes; }
  get trainingStage() { return this._training; }
  get totalSamples()  { return this._totalSamples; }
  /** Smoothed post-RRC carrier magnitude in input units (0.057 for a far end at
   *  −10.9 dBm0), independent of this demodulator's gate and training. */
  get symbolMag()     { return this._symbolMagSmoothed; }
  /**
   * The same reading averaged over 20 ms, for the receive-level detectors: the 4 ms
   * meter follows scrambled data's envelope, and near §4.4's −43 dBm0 floor a
   * signal a few dB above it dipped under often enough to reset a 270 ms run.
   */
  get symbolLevel()   { return this._symbolMagLevel; }

  /**
   * S1 (spandsp lines 555-577): 50+ bauds of 00/11 alternation, at its end, is a
   * §6.4 retrain; the receiver restarts as from the start-up's S1.
   */
  _s1Retrain(rawBits) {
    if ((this._lastRawBits ^ rawBits) === 0x3) { this._s1Repeats++; return false; }
    const hit = this._s1Repeats >= 50 && (this._lastRawBits === 0x3 || this._lastRawBits === 0x0);
    this._s1Repeats = 0;
    if (!hit) return false;
    this._patternRepeats = 0;
    // §6.4 b): 16-way decisions 450 ms after S1 ends, either role (the caller's stage counts 100 more).
    this._trainingCount = this._callingParty ? msToSymbols(100) : 0;
    this._training = RX_TRAINING.SCRAMBLED_ONES_AT_1200;
    this._negotiatedBitRate = 2400;          // a carrier drop's restart may have set 1200
    this._sixteenWayDecisions = false;
    this._rtHunt = false;
    this._errLong = 0;
    this._equalizerCoefficientReset();
    this._carrierPhaseRate = this._carrierBaseRate;
    this._carrierTrackI = this._callingParty ? CARRIER_TRACK_I_CALLER : CARRIER_TRACK_I_ANSWERER;
    if (this._debugSink) this._debugSink({ type: 'retrain', t: this._totalSamples / SR });
    this.emit('retrain-s1');
    return true;
  }

  /** §6.3.1.2.2 c): the answerer's circuit 109 is on, so a sustain stage still running ends. */
  endSustain() {
    if (this._training !== RX_TRAINING.SCRAMBLED_ONES_AT_1200_SUSTAINING) return;
    this._training = RX_TRAINING.NORMAL_OPERATION;
    for (const b of this._sustainHeld.splice(0)) this.emit('data', b);
  }

  /** Mean squared slicer error in data mode; 1 is the squared distance to a decision boundary. */
  get errLong()       { return this._errLong; }

  /** §6.4: restart the equaliser and decode nothing until the far end's S1. */
  retrainRx() {
    this._training = RX_TRAINING.NORMAL_OPERATION;
    this._carrierTrackI = CARRIER_TRACK_I_NORMAL;
    this._carrierPhaseRate = this._carrierBaseRate;   // noise may have pulled the loop off frequency
    this._rtHunt = true;
    this._sixteenWayDecisions = false;
    this._patternRepeats = 0;
    this._equalizerCoefficientReset();
  }

  /** Hard reset. Equivalent of spandsp's v22bis_rx_restart. */
  reset() {
    this._descrambler.reset();
    this._signalPresent = false;
    this._gatedBytes    = 0;
    this._rrcBuf.fill(0);
    this._rrcStep       = 0;
    this._powerMeter.reset();
    this._eqStep        = 0;
    this._eqPutStep     = 20 - 1;
    this._carrierPhase  = 0;
    this._carrierPhaseRate = this._carrierBaseRate;
    this._carrierTrackI = this._callingParty ? CARRIER_TRACK_I_CALLER : CARRIER_TRACK_I_ANSWERER;
    this._agcScaling    = AGC_INITIAL_SCALING;
    this._gardnerIntegrate = 0;
    this._gardnerStep   = GARDNER_STEP_INITIAL;
    this._totalBaudTimingCorrection = 0;
    this._baudPhase     = 0;
    this._training      = RX_TRAINING.SYMBOL_ACQUISITION;
    this._trainingCount = 0;
    this._patternRepeats = 0;
    this._lastRawBits   = 0;
    this._constellationState = 0;
    this._sixteenWayDecisions = false;
    this._negotiatedBitRate = 1200;
    this._rtHunt = false;
    this._rtArmed = false;
    this._s1Repeats = 0;
    this._prevZ = { re: 0, im: 0 };
    this._errLong = 0;
    this._uartState     = 'IDLE';
    this._uartBits      = [];
    this._uartCount     = 0;
    this._sustainHeld   = [];
    this._symbolMagSmoothed = 0;
    this._symbolMagLevel    = 0;
    this._equalizerCoefficientReset();
  }

  /** Reset only the equalizer coefficients (used on retrain).
   *  Mirror of spandsp's v22bis_equalizer_coefficient_reset. */
  _equalizerCoefficientReset() {
    for (let i = 0; i < EQUALIZER_LEN; i++) {
      this._eqCoeffRe[i] = 0;
      this._eqCoeffIm[i] = 0;
    }
    // Initial coefficient (3.0, 0.0) at PRE_LEN. Spandsp v22bis_rx.c line 198.
    this._eqCoeffRe[EQUALIZER_PRE_LEN] = 3.0;
    this._eqDelta = EQUALIZER_DELTA / EQUALIZER_LEN;
  }

  // ─── Equaliser: circular dot product and LMS, coeff += δ·conj(buf)·err ────

  _equalizerGet() {
    let zRe = 0, zIm = 0;
    let p = this._eqStep;
    for (let k = 0; k < EQUALIZER_LEN; k++) {
      const bRe = this._eqBufRe[p], bIm = this._eqBufIm[p];
      const cRe = this._eqCoeffRe[k], cIm = this._eqCoeffIm[k];
      // (bRe + j*bIm) * (cRe + j*cIm) = (bRe*cRe - bIm*cIm) + j*(bRe*cIm + bIm*cRe)
      zRe += bRe * cRe - bIm * cIm;
      zIm += bRe * cIm + bIm * cRe;
      if (++p >= EQUALIZER_LEN) p = 0;
    }
    return { re: zRe, im: zIm };
  }

  _tuneEqualizer(zRe, zIm, tRe, tIm) {
    const eRe = (tRe - zRe) * this._eqDelta;
    const eIm = (tIm - zIm) * this._eqDelta;
    let p = this._eqStep;
    // spandsp's cvec_lmsf leak, 0.9999 a step: a small but biased error from a
    // part-converged slicer otherwise grows the coefficients without bound.
    for (let k = 0; k < EQUALIZER_LEN; k++) {
      const bRe = this._eqBufRe[p], bIm = this._eqBufIm[p];
      // coeff = leak*coeff + conj(buf) * err
      //       = leak*coeff + (bRe - j*bIm) * (eRe + j*eIm)
      //       = leak*coeff + (bRe*eRe + bIm*eIm) + j*(bRe*eIm - bIm*eRe)
      this._eqCoeffRe[k] = this._eqCoeffRe[k] * LMS_LEAK_RATE + (bRe * eRe + bIm * eIm);
      this._eqCoeffIm[k] = this._eqCoeffIm[k] * LMS_LEAK_RATE + (bRe * eIm - bIm * eRe);
      if (++p >= EQUALIZER_LEN) p = 0;
    }
  }

  // ─── Carrier tracking PI loop (spandsp track_carrier) ─────────────────────

  _trackCarrier(zRe, zIm, tRe, tIm) {
    const error = zIm * tRe - zRe * tIm;
    this._carrierPhaseRate += this._carrierTrackI * error;
    this._carrierPhase     += this._carrierTrackP * error;
  }

  // ─── Gardner symbol sync (spandsp symbol_sync), rotated 45° for 4-way ─────

  _symbolSync() {
    // Get indices of the 3 most recent buffer entries.
    //   aa[0] = eqStep - 1 (newest)
    //   aa[1] = eqStep - 2 (mid)
    //   aa[2] = eqStep - 3 (oldest)
    let aa = [0, 0, 0];
    let j = this._eqStep;
    for (let i = 0; i < 3; i++) {
      if (--j < 0) j = EQUALIZER_LEN - 1;
      aa[i] = j;
    }
    const newRe = this._eqBufRe[aa[0]], newIm = this._eqBufIm[aa[0]];
    const midRe = this._eqBufRe[aa[1]], midIm = this._eqBufIm[aa[1]];
    const oldRe = this._eqBufRe[aa[2]], oldIm = this._eqBufIm[aa[2]];

    // (oldest − newest)·mid, as spandsp. The opposite sign drove the timing
    // away from the symbol centre and the equaliser never converged.
    let p, q;
    if (this._sixteenWayDecisions) {
      p = (oldRe - newRe) * midRe;
      q = (oldIm - newIm) * midIm;
    } else {
      // Rotate to 45° (via complex multiply by ROT_45). spandsp does this
      // for 4-way decisions (lines 423-437) to maximise Gardner sensitivity.
      const aRe = oldRe * ROT_45_RE - oldIm * ROT_45_IM;  // a = oldest rotated
      const aIm = oldRe * ROT_45_IM + oldIm * ROT_45_RE;
      const bRe = midRe * ROT_45_RE - midIm * ROT_45_IM;  // b = mid rotated
      const bIm = midRe * ROT_45_IM + midIm * ROT_45_RE;
      const cRe = newRe * ROT_45_RE - newIm * ROT_45_IM;  // c = newest rotated
      const cIm = newRe * ROT_45_IM + newIm * ROT_45_RE;
      p = (aRe - cRe) * bRe;     // (oldest - newest) * mid
      q = (aIm - cIm) * bIm;
    }
    this._gardnerIntegrate += (p + q > 0) ? this._gardnerStep : -this._gardnerStep;
    if (Math.abs(this._gardnerIntegrate) >= GARDNER_THRESHOLD) {
      const kick = (this._gardnerIntegrate / GARDNER_THRESHOLD) | 0;
      this._eqPutStep += kick;
      this._totalBaudTimingCorrection += kick;
      this._gardnerIntegrate = 0;
      if (this._debugSink) {
        this._debugSink({
          type: 'gardner_kick',
          t: this._totalSamples / SR,
          kick,
        });
      }
    }
  }

  // ─── Slicer + descrambler: decode_baud emits bits (NORMAL_OPERATION only);
  // decode_baudx only returns them, for training bookkeeping ────────────────

  _decodeBaud(nearest) {
    const rawBits = PHASE_STEPS_RX[((nearest >> 2) - (this._constellationState >> 2)) & 3];
    this._constellationState = nearest;
    // The first two bits are the quadrant (always emitted).
    this._putBit(this._descrambler.descramble((rawBits >> 1) & 1));
    this._putBit(this._descrambler.descramble(rawBits & 1));
    if (this._sixteenWayDecisions) {
      this._putBit(this._descrambler.descramble((nearest >> 1) & 1));
      this._putBit(this._descrambler.descramble(nearest & 1));
    }
    return rawBits;
  }

  _decodeBaudx(nearest) {
    const rawBits = PHASE_STEPS_RX[((nearest >> 2) - (this._constellationState >> 2)) & 3];
    this._constellationState = nearest;
    let outBits = this._descrambler.descramble((rawBits >> 1) & 1);
    outBits = (outBits << 1) | this._descrambler.descramble(rawBits & 1);
    if (this._sixteenWayDecisions) {
      outBits = (outBits << 1) | this._descrambler.descramble((nearest >> 1) & 1);
      outBits = (outBits << 1) | this._descrambler.descramble(nearest & 1);
    }
    return { rawBits, outBits };
  }

  // ─── Per half baud (spandsp process_half_baud) ─────────────────────────────

  _processHalfBaud(sampleRe, sampleIm) {
    // Insert into circular equalizer buffer.
    this._eqBufRe[this._eqStep] = sampleRe;
    this._eqBufIm[this._eqStep] = sampleIm;
    if (++this._eqStep >= EQUALIZER_LEN) this._eqStep = 0;

    // On alternate (mid-baud) insertions, do nothing further.
    this._baudPhase ^= 1;
    if (this._baudPhase) return;

    // We have a whole-baud T point. Run Gardner, then equalizer get, then
    // slicer + state machine.
    this._symbolSync();

    const z = this._equalizerGet();

    // Capture pre-state-machine values so we can emit transition events
    // after the state machine has run. This lets the V22bis sequencer
    // observe RX-driven state changes (S1 detection → 2400 negotiation,
    // RX entering NORMAL_OPERATION) without polling.
    const prevTraining        = this._training;
    const prevNegotiated      = this._negotiatedBitRate;
    const prevSixteenWay      = this._sixteenWayDecisions;

    // Slicer
    let nearest;
    if (this._sixteenWayDecisions) {
      let re = (z.re + 3.0) | 0;
      let im = (z.im + 3.0) | 0;
      if (re > 5) re = 5; else if (re < 0) re = 0;
      if (im > 5) im = 5; else if (im < 0) im = 0;
      nearest = SPACE_MAP_V22BIS[re][im];
    } else {
      // Rotate to 45° for trivial slicing (spandsp lines 525-540).
      const zzRe = z.re * ROT_45_RE - z.im * ROT_45_IM;
      const zzIm = z.re * ROT_45_IM + z.im * ROT_45_RE;
      nearest = 0x01;
      if (zzRe < 0) nearest |= 0x04;
      if (zzIm < 0) { nearest ^= 0x04; nearest |= 0x08; }
    }

    let target = V22BIS_CONSTELLATION[nearest];
    let rawBits = 0;
    let bitstream = 0;

    this._symbolsSeen++;

    // ─── Training state machine ───────────────────────────────────────
    switch (this._training) {

      case RX_TRAINING.NORMAL_OPERATION: {
        target = V22BIS_CONSTELLATION[nearest];
        if (!this._rtHunt) {
          this._trackCarrier(z.re, z.im, target.re, target.im);
          this._tuneEqualizer(z.re, z.im, target.re, target.im);
          const er = z.re - target.re, ei = z.im - target.im;
          this._errLong += (er * er + ei * ei - this._errLong) / ERR_LONG_BAUDS;
        }
        if (this._rtHunt) {
          // No carrier loop while hunting: read the phase step, which a static rotation does not move.
          const d = Math.atan2(z.im * this._prevZ.re - z.re * this._prevZ.im, z.re * this._prevZ.re + z.im * this._prevZ.im);
          rawBits = PHASE_STEPS_RX[Math.round(d / (Math.PI / 2)) & 3];
        } else {
          rawBits = PHASE_STEPS_RX[((nearest >> 2) - (this._constellationState >> 2)) & 3];
        }
        this._prevZ = z;
        if (this._s1Retrain(rawBits)) break;
        // Clamped once S1 is likely (or while hunting for it), so it is not read as data.
        if (this._rtHunt || this._s1Repeats >= S1_CLAMP_BAUDS) this._constellationState = nearest;
        else this._decodeBaud(nearest);
        break;
      }

      case RX_TRAINING.SYMBOL_ACQUISITION: {
        // Allow time for the Gardner algorithm to settle the symbol timing.
        // spandsp lines 581-606.
        target = { re: z.re, im: z.im };  // spandsp: target = &z (no error)
        if (++this._trainingCount >= 40) {
          this._gardnerStep = GARDNER_STEP_NORMAL;
          this._patternRepeats = 0;
          this._training = this._callingParty
            ? RX_TRAINING.UNSCRAMBLED_ONES
            : RX_TRAINING.SCRAMBLED_ONES_AT_1200;
          // spandsp resets to 1200 here; not if V22bis's spectral S1 detector has
          // already set 2400, as it can before this 67 ms acquisition ends.
          if (this._negotiatedBitRate !== 2400) {
            this._negotiatedBitRate = 1200;
          }
        } else if (this._trainingCount === 30) {
          this._gardnerStep = GARDNER_STEP_COARSE;
        }
        break;
      }

      case RX_TRAINING.UNSCRAMBLED_ONES: {
        // Calling modem only. We expect the answerer's USB1 (unscrambled
        // ones at 1200 bit/s) to be received here. spandsp lines 607-654.
        target = V22BIS_CONSTELLATION[nearest];
        this._trackCarrier(z.re, z.im, target.re, target.im);
        rawBits = PHASE_STEPS_RX[((nearest >> 2) - (this._constellationState >> 2)) & 3];
        this._constellationState = nearest;
        if (rawBits !== this._lastRawBits) this._patternRepeats = 0;
        else this._patternRepeats++;
        if (++this._trainingCount === msToSymbols(155 + 456)) {
          // After 155+456 ms, see if the last 456 ms was clean unscrambled
          // 11 or 00 pattern.
          if (rawBits === this._lastRawBits
              && (rawBits === 0x3 || rawBits === 0x0)
              && this._patternRepeats >= msToSymbols(456)) {
            // Looks like answerer is sending clean unscrambled ones/zeros.
            // (We would set TX to U0011 here if implementing 2400 bit/s
            // request; we don't, so just continue as 1200 bit/s.)
          }
          this._patternRepeats = 0;
          this._trainingCount = 0;
          this._training = RX_TRAINING.UNSCRAMBLED_ONES_SUSTAINING;
        }
        break;
      }

      case RX_TRAINING.UNSCRAMBLED_ONES_SUSTAINING: {
        // Calling modem only. Wait for end of unscrambled ones; transition
        // when the pattern changes. spandsp lines 655-672.
        target = V22BIS_CONSTELLATION[nearest];
        this._trackCarrier(z.re, z.im, target.re, target.im);
        rawBits = PHASE_STEPS_RX[((nearest >> 2) - (this._constellationState >> 2)) & 3];
        this._constellationState = nearest;
        if (rawBits !== this._lastRawBits) {
          this._trainingCount = 0;
          this._training = RX_TRAINING.SCRAMBLED_ONES_AT_1200;
          this._patternRepeats = 0;
        }
        break;
      }

      case RX_TRAINING.SCRAMBLED_ONES_AT_1200: {
        // Both modems pass through here. Wait for the scrambled-1s
        // training pattern and either detect S1 (request 2400) or time
        // out into NORMAL_OPERATION (calling) / SUSTAINING (answering).
        // spandsp lines 673-777.
        target = V22BIS_CONSTELLATION[nearest];
        this._trackCarrier(z.re, z.im, target.re, target.im);
        this._tuneEqualizer(z.re, z.im, target.re, target.im);
        const decoded = this._decodeBaudx(nearest);
        rawBits   = decoded.rawBits;
        bitstream = decoded.outBits;
        this._trainingCount++;
        if (this._negotiatedBitRate === 1200) {
          // Search for S1 — alternating 00/11 dibits ⇒ raw_bits XOR last
          // = 0x3 each transition.
          if ((this._lastRawBits ^ rawBits) === 0x3) {
            this._patternRepeats++;
          } else {
            if (this._patternRepeats >= 15
                && (this._lastRawBits === 0x3 || this._lastRawBits === 0x0)) {
              // S1 detected. 2400 bit/s requested by the other side.
              if (this._bitRate === 2400) {
                if (!this._callingParty) {
                  // We would set TX to U0011 here if we drive TX from RX
                  // events. We don't from here; the protocol layer above
                  // handles negotiation. Just record the negotiation.
                }
                this._negotiatedBitRate = 2400;
              }
            }
            this._patternRepeats = 0;
          }
          if (this._trainingCount >= msToSymbols(270)) {
            // Timed out — committed to 1200 bit/s.
            if (this._callingParty) {
              this._training = RX_TRAINING.NORMAL_OPERATION;
              this._carrierTrackI = CARRIER_TRACK_I_NORMAL;
            } else {
              this._training = RX_TRAINING.SCRAMBLED_ONES_AT_1200_SUSTAINING;
              this._trainingCount = 0;
            }
          }
        } else if (this._rtArmed && this._s1Retrain(rawBits)) {
          break;
        } else {
          // Negotiated 2400 bit/s — wait for the 16-way decision phase.
          if (this._callingParty) {
            if (this._trainingCount >= msToSymbols(100 + 450)) {
              this._sixteenWayDecisions = true;
              this._training = RX_TRAINING.WAIT_FOR_SCRAMBLED_ONES_AT_2400;
              this._patternRepeats = 0;
              this._carrierTrackI = CARRIER_TRACK_I_NORMAL;
            }
          } else {
            if (this._trainingCount >= msToSymbols(450)) {
              this._sixteenWayDecisions = true;
              this._training = RX_TRAINING.WAIT_FOR_SCRAMBLED_ONES_AT_2400;
              this._patternRepeats = 0;
            }
          }
        }
        break;
      }

      case RX_TRAINING.SCRAMBLED_ONES_AT_1200_SUSTAINING: {
        // Answerer-only sustain stage. spandsp lines 778-790.
        target = V22BIS_CONSTELLATION[nearest];
        this._trackCarrier(z.re, z.im, target.re, target.im);
        this._tuneEqualizer(z.re, z.im, target.re, target.im);
        // Decoded through the UART, not round it: the descrambler is in step by
        // now, and a far end that starts its data before this stage ends — 270 +
        // 765 ms from the start of its scrambled ones, spandsp's count — would
        // otherwise lose it. The bytes are held and released on the move to
        // NORMAL_OPERATION; against a far end that waits, this stage carries
        // scrambled ones only and holds nothing.
        this._decodeBaud(nearest);
        if (++this._trainingCount > msToSymbols(270 + 765)) {
          this._training = RX_TRAINING.NORMAL_OPERATION;
          for (const b of this._sustainHeld.splice(0)) this.emit('data', b);
        }
        break;
      }

      case RX_TRAINING.WAIT_FOR_SCRAMBLED_ONES_AT_2400: {
        // 16-way decisions; wait for 32 sustained 1s ⇒ NORMAL_OPERATION.
        // spandsp lines 791-810.
        target = V22BIS_CONSTELLATION[nearest];
        this._trackCarrier(z.re, z.im, target.re, target.im);
        this._tuneEqualizer(z.re, z.im, target.re, target.im);
        const dx = this._decodeBaudx(nearest);
        bitstream = dx.outBits;
        rawBits = dx.rawBits;
        if (this._rtArmed && this._s1Retrain(rawBits)) break;
        if (bitstream === 0xF) {
          if (++this._patternRepeats >= 9) {
            this._training = RX_TRAINING.NORMAL_OPERATION;
          }
        } else {
          this._patternRepeats = 0;
        }
        break;
      }

      case RX_TRAINING.PARKED:
      default:
        // Failed to train. Wait for carrier drop.
        break;
    }

    this._lastRawBits = rawBits;

    // Events for V22bis (V22 does not listen): negotiated-rate-change (S1, so
    // the transmitter starts U0011), sixteen-way-on, training-done
    // (NORMAL_OPERATION: bytes about to flow).
    if (this._negotiatedBitRate !== prevNegotiated) {
      this.emit('negotiated-rate-change', {
        bitRate: this._negotiatedBitRate,
      });
    }
    if (this._sixteenWayDecisions !== prevSixteenWay) {
      this.emit('sixteen-way-change', {
        sixteenWay: this._sixteenWayDecisions,
      });
    }
    // 270 ms of scrambled ones and no S1: a V.22 caller, which the answerer answers now.
    if (this._training !== prevTraining && this._training === RX_TRAINING.SCRAMBLED_ONES_AT_1200_SUSTAINING) {
      this.emit('v22-caller', {});
    }
    if (this._training !== prevTraining
        && this._training === RX_TRAINING.NORMAL_OPERATION) {
      this.emit('training-done', {
        bitRate: this._negotiatedBitRate,
      });
    }

    if (this._debugSink) {
      this._debugSink({
        type: 'symbol',
        t: this._totalSamples / SR,
        I: z.re, Q: z.im,
        nearest,
        training: this._training,
      });
    }
  }

  // ─────────────────────────────────────────────────────────────────────
  // Outer per-sample loop. spandsp v22bis_rx (lines 827-980).
  // ─────────────────────────────────────────────────────────────────────

  process(samples) {
    if (!samples || samples.length === 0) return;

    // RRC center index (carrier-aligned, no phase shift) for power-meter
    // tap calculation. spandsp uses `[6]` (the middle of the 12 sets).
    const centerCoeffSet = 6;
    const rrcReCenter = this._rxRrcRe[centerCoeffSet];

    for (let i = 0; i < samples.length; i++) {
      this._totalSamples++;

      // Push input sample (scaled to int16-equivalent so power-meter math
      // matches spandsp's dbm0 thresholds).
      const ampScaled = samples[i] * RX_AMP_SCALE;
      this._rrcBuf[this._rrcStep] = ampScaled;
      if (++this._rrcStep >= RX_PULSESHAPER_FILTER_STEPS) this._rrcStep = 0;

      // Compute I-channel filter for power tracking, using middle coeff
      // set (no phase shift).
      let ii = 0;
      {
        let p = this._rrcStep;
        for (let k = 0; k < RX_PULSESHAPER_FILTER_STEPS; k++) {
          ii += this._rrcBuf[p] * rrcReCenter[k];
          if (++p >= RX_PULSESHAPER_FILTER_STEPS) p = 0;
        }
      }

      const power = this._powerMeter.update(ii);

      // symbolMag stays live through the gate's early-call flapping, for V22.js's
      // detection.
      this._symbolMagSmoothed = Math.sqrt(power) / RX_AMP_SCALE;
      this._symbolMagLevel += (this._symbolMagSmoothed - this._symbolMagLevel) / 160;

      // Carrier-presence hysteresis with edge events.
      if (this._signalPresent) {
        if (power >= CARRIER_OFF_POWER) this._lowRun = 0;
        else if (++this._lowRun >= CARRIER_OFF_HOLD) {
          // Carrier dropped — restart. (spandsp calls v22bis_restart, then
          // continues; we do the same.)
          this._lowRun = 0;
          this._softCarrierDownReset();
          continue;
        }
      } else {
        if (power < CARRIER_ON_POWER) continue;
        this._signalPresent = true;
        this._lowRun = 0;
        this.emit('carrierUp');
        if (this._debugSink) {
          this._debugSink({ type: 'carrier_edge', t: this._totalSamples / SR, edge: 'up' });
        }
      }

      if (this._training === RX_TRAINING.PARKED) continue;

      // Drive symbol-strobe pacing from eq_put_step. Decrement by
      // COEFF_SETS each sample; when it crosses 0 we run a half-baud's
      // worth of work.
      this._eqPutStep -= RX_PULSESHAPER_COEFF_SETS;
      if (this._eqPutStep <= 0) {
        // SYMBOL_ACQUISITION owns the AGC; once we leave that stage the
        // gain is locked.
        if (this._training === RX_TRAINING.SYMBOL_ACQUISITION) {
          let rootPower = Math.sqrt(power);
          if (rootPower < 1) rootPower = 1;
          this._agcScaling = AGC_SCALING_NUMERATOR / rootPower;
        }

        // Compute filter outputs at the current fractional phase position.
        let step = -this._eqPutStep;
        if (step > RX_PULSESHAPER_COEFF_SETS - 1) step = RX_PULSESHAPER_COEFF_SETS - 1;
        const reCoeff = this._rxRrcRe[step];
        const imCoeff = this._rxRrcIm[step];
        let fii = 0, fqq = 0;
        let p = this._rrcStep;
        for (let k = 0; k < RX_PULSESHAPER_FILTER_STEPS; k++) {
          const x = this._rrcBuf[p];
          fii += x * reCoeff[k];
          fqq += x * imCoeff[k];
          if (++p >= RX_PULSESHAPER_FILTER_STEPS) p = 0;
        }
        // Apply AGC.
        const sampleRe = fii * this._agcScaling;
        const sampleIm = fqq * this._agcScaling;

        // Mix down by spandsp's formula exactly, signs included.
        const cs = Math.cos(this._carrierPhase);
        const sn = Math.sin(this._carrierPhase);
        const zzRe =  sampleRe * cs - sampleIm * sn;
        const zzIm = -sampleRe * sn - sampleIm * cs;

        // Reload eq_put_step.
        this._eqPutStep += RX_EQ_STEP_PER_HALF_BAUD;

        this._processHalfBaud(zzRe, zzIm);
      }

      // Advance carrier NCO for next sample.
      this._carrierPhase += this._carrierPhaseRate;
      if (this._carrierPhase >= 2 * Math.PI) {
        this._carrierPhase -= 2 * Math.PI;
      } else if (this._carrierPhase < 0) {
        this._carrierPhase += 2 * Math.PI;
      }
    }
  }

  // Carrier-drop edge: the one deviation from spandsp, which zeros the RRC
  // buffer and power meter. Early in a call this end's own 1800 Hz guard tone
  // leaks in at up to ~400× the caller's signal; leak pulses flap the gate, and
  // re-acquiring from zero each time made a self-sustaining ~85 Hz flap. Only
  // the training, equaliser, descrambler and UART state reset; at a real end of
  // call the buffer drains in ~27 samples anyway.
  _softCarrierDownReset() {
    if (this._signalPresent) {
      this.emit('carrierDown');
      if (this._debugSink) {
        this._debugSink({ type: 'carrier_edge', t: this._totalSamples / SR, edge: 'down' });
      }
    }
    this._signalPresent = false;
    this._descrambler.reset();
    // Intentionally do NOT zero rrc filter buffer or power meter — see
    // comment above. The remaining state resets match spandsp.
    this._eqStep = 0;
    this._eqPutStep = 20 - 1;
    this._carrierPhase = 0;
    this._carrierPhaseRate = this._carrierBaseRate;
    this._carrierTrackI = this._callingParty ? CARRIER_TRACK_I_CALLER : CARRIER_TRACK_I_ANSWERER;
    this._agcScaling = AGC_INITIAL_SCALING;
    this._gardnerIntegrate = 0;
    this._gardnerStep = GARDNER_STEP_INITIAL;
    this._totalBaudTimingCorrection = 0;
    this._baudPhase = 0;
    this._training = RX_TRAINING.SYMBOL_ACQUISITION;
    this._trainingCount = 0;
    this._patternRepeats = 0;
    this._lastRawBits = 0;
    this._constellationState = 0;
    this._sixteenWayDecisions = false;
    this._negotiatedBitRate = 1200;
    this._rtHunt = false;
    this._uartState = 'IDLE';
    this._uartBits = [];
    this._uartCount = 0;
    // Don't reset _symbolMagSmoothed either — it tracks the input signal
    // independent of the demod's training state; resetting it would
    // create the same flap on the symbolMag side that we just removed
    // from the power-meter side.
    this._equalizerCoefficientReset();
  }

  // ─── UART framer: start, 8 data LSB first, stop; only in NORMAL_OPERATION ─

  _putBit(bit) {
    if (this._link) {
      // V.42 takes the bits themselves, under the same gate as the bytes.
      if ((!this._enableCarrierGate || this._signalPresent) && this._training === RX_TRAINING.NORMAL_OPERATION) this._link.feedBit(bit);
      return;
    }
    if (this._uartState === 'IDLE') {
      if (bit === 0) {
        this._uartState = 'DATA';
        this._uartBits  = [];
        this._uartCount = 0;
      }
    } else if (this._uartState === 'DATA') {
      this._uartBits.push(bit);
      if (++this._uartCount === 8) this._uartState = 'STOP';
    } else if (this._uartState === 'STOP') {
      // Emitted whatever the stop bit: one bad bit should not lose the byte.
      let byte = 0;
      for (let k = 0; k < 8; k++) byte |= this._uartBits[k] << k;

      const blockedByCarrier = this._enableCarrierGate && !this._signalPresent;
      const blockedByTraining = this._training !== RX_TRAINING.NORMAL_OPERATION;
      if (!blockedByCarrier && this._training === RX_TRAINING.SCRAMBLED_ONES_AT_1200_SUSTAINING) {
        if (this._sustainHeld.length < 256) this._sustainHeld.push(Buffer.from([byte]));
      } else if (blockedByCarrier || blockedByTraining) {
        this._gatedBytes++;
      } else {
        this.emit('data', Buffer.from([byte]));
      }
      this._uartState = 'IDLE';
    }
  }
}

module.exports = {
  QAMDemodulator,
  V22Scrambler,
  // Spec / shared constants — re-exported for backward-compat with V22.js
  // and tools that imported them from V22Demodulator.js previously.
  SR, BAUD, SPS, CARRIER_LOW, CARRIER_HIGH, GUARD_FREQ,
  PHASE_CHANGE, QUADRANT_POINT,
  RRC, RRC_BETA, RRC_SPAN, rrcImpulse, buildRrcTaps,
  // RX-specific exports for diagnostics
  RX_TRAINING,
};
