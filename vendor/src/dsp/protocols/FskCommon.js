'use strict';

/*!
 * @license
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Copyright (C) 2003-2009 Steve Underwood <steveu@coppice.org>   (original C)
 * Copyright (C) 2026 Joseph Quinn                                 (JavaScript port)
 *
 * Derived from spandsp <https://github.com/freeswitch/spandsp>, src/fsk.c, which is
 * licensed under the GNU Lesser General Public License version 2.1.
 * The port covers CoherentFskDemodulator ONLY. FskDemodulator and FskModulator
 * in this file are independently authored; the modulator follows fsk_tx's
 * fractional-accumulator approach, which is an approach and not a port.
 * Distributed here under the GNU General Public License version 3 or later, as
 * permitted by LGPL-2.1 section 3. The original work remains LGPL-2.1 upstream.
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option) any later
 * version. Distributed WITHOUT ANY WARRANTY; without even the implied warranty
 * of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 */

/**
 * Shared FSK classes. FskDemodulator is incoherent (bandpasses, envelopes, UART
 * framing with majority-of-3 votes at mid-bit and stop bit): V.21 and Bell 103.
 * CoherentFskDemodulator (spandsp fsk.c port) is for V.23, whose 1200-baud
 * symbols are too short and 75-baud tones too close for that. Both emit 'data'
 * (bytes) and 'bit' (V.8's octet decoder reads V.21's). FskModulator serves all.
 */

const { TONE_AMP, rmsAt } = require('../LineLevel');
const { EventEmitter }            = require('events');
const config                      = require('../../../config');
const { BiquadFilter, SinglePoleLPF, TWO_PI } = require('../Primitives');

const SR = config.rtp.sampleRate;   // 8000 Hz
const LVL_A = 0.01;                 // CoherentFskDemodulator's per-tone level, per sample

// ─── Modulator base ────────────────────────────────────────────────────────

/**
 * UART-framed continuous-phase FSK modulator, start + 8 data LSB first + stop,
 * with fractional symbol timing so the baud rate is exact whatever SR/baud is.
 */
class FskModulator {
  constructor({ markFreq, spaceFreq, baud, amplitude = TONE_AMP }) {   // −10 dBm0 (LineLevel.js)
    this._markFreq  = markFreq;
    this._spaceFreq = spaceFreq;
    this._baud      = baud;
    this._amplitude = amplitude;

    this._curFreq = markFreq;
    this._phase   = 0;
    this._bits    = [];

    // Sub-sample-accurate symbol timing. At 8000 Hz / 300 baud the
    // period is 26.666... samples; at 8000 / 1200 it's 6.666...
    // Carry the fraction across symbols so over many symbols the
    // total sample count tracks the ideal baud exactly.
    this._samplesPerSymbol = SR / baud;
    this._symbolPhase      = 0;
    this._samplesLeft      = 0;
  }

  /** Queue bytes to transmit (UART-framed: start + 8 data LSB-first + stop). */
  write(bytes) {
    for (const byte of bytes) {
      this._bits.push(0);
      for (let b = 0; b < 8; b++) this._bits.push((byte >> b) & 1);
      this._bits.push(1);
    }
  }

  /** Queue raw bits (no UART framing). Used by V.8 preamble for V.21. */
  writeBits(bits) {
    for (const b of bits) this._bits.push(b & 1);
  }

  /** Generate numSamples of audio. Returns Float32Array. */
  generate(numSamples) {
    const out = new Float32Array(numSamples);
    let pos = 0;

    while (pos < numSamples) {
      if (this._samplesLeft <= 0) {
        // Start the next symbol. Empty queue → mark (idle = 1).
        const bit = this._bits.length > 0 ? this._bits.shift() : 1;
        this._curFreq = bit === 1 ? this._markFreq : this._spaceFreq;
        this._symbolPhase += this._samplesPerSymbol;
        this._samplesLeft = Math.floor(this._symbolPhase);
        this._symbolPhase -= this._samplesLeft;
      }

      const chunk    = Math.min(this._samplesLeft, numSamples - pos);
      const phaseInc = TWO_PI * this._curFreq / SR;
      for (let i = 0; i < chunk; i++) {
        out[pos + i] = this._amplitude * Math.cos(this._phase);
        this._phase  = (this._phase + phaseInc) % TWO_PI;
      }
      this._samplesLeft -= chunk;
      pos               += chunk;
    }
    return out;
  }

  get idle() { return this._bits.length === 0; }

  /**
   * Payload bytes still waiting to go out, for the transport's flow control.
   * Reported in bytes rather than bits because the framing is this class's
   * knowledge and not its caller's: ten bits carry one byte here.
   */
  get txPending() { return Math.ceil(this._bits.length / 10); }
}

// ─── Demodulator base ──────────────────────────────────────────────────────

/**
 * FSK demodulator with UART framing: mark/space bandpasses (Q 15 by default),
 * envelopes, a slow envelope for carrier-detect hysteresis, then start-bit
 * detection and majority-of-3 votes at each mid-bit.
 */
class FskDemodulator extends EventEmitter {
  constructor({ markFreq, spaceFreq, baud, q = 15 }) {
    super();
    this._markFreq  = markFreq;
    this._spaceFreq = spaceFreq;
    this._baud      = baud;

    // Bandpass filters and envelope detectors.
    this._bpMark  = BiquadFilter.makeBandPass(markFreq,  q, SR);
    this._bpSpace = BiquadFilter.makeBandPass(spaceFreq, q, SR);
    const fastAlpha = 1 - Math.exp(-TWO_PI * (baud * 0.8) / SR);
    this._envMark   = new SinglePoleLPF(fastAlpha);
    this._envSpace  = new SinglePoleLPF(fastAlpha);

    // Slow envelope for CD (averaged over ~2 symbols).
    const slowAlpha = 1 - Math.exp(-TWO_PI * (baud / 2) / SR);
    this._slowEnvMark  = new SinglePoleLPF(slowAlpha);
    this._slowEnvSpace = new SinglePoleLPF(slowAlpha);

    this._samplesPerSym = SR / baud;

    // CD thresholds: V.21's circuit 109 is ON above −43 dBm0 and OFF below −48,
    // so the threshold may sit anywhere between. The slow envelope reads 2/π of a
    // tone's amplitude (full scale +3.17 dBm0), and less of FSK, which switches
    // tones: ON at −43 itself lost data at −41. So ON at −46 (0.0022) and OFF at
    // −48 (0.00176). They were 0.008 and 0.003 (−35 and −43): BinModem's CM, JM
    // and data after 20 dB of loss read as no carrier, where a line takes 10–30.
    this._cdOnHyst       = 0.0022;
    this._cdOffHyst      = 0.00176;
    this._cd             = false;
    this._cdHoldSamples  = 0;
    this._cdHoldMax      = Math.round(SR * 0.010);   // 10 ms hang

    // CD warmup: suppress bit decisions for ~3.6 symbols after CD
    // turns on, while bandpass filters reach steady state.
    this._cdWarmupMax = Math.round(SR * 0.012);      // 12 ms at 300 baud
    this._cdWarmup    = 0;

    // Start-bit detection.
    this._lastBit      = 1;
    this._stableCount  = 0;
    this._stableNeeded = 4;

    // Sub-sample-accurate bit-sampling timer.
    this._bitTimer = 0;
    this._bitPhase = 0;

    // UART frame state.
    this._state    = 'IDLE';
    this._dataBits = new Array(8).fill(0);
    this._bitCount = 0;

    // Majority-of-3 voting state. We collect three (mark>space)
    // decisions as the bit timer ticks through (mid-bit-1, mid-bit,
    // mid-bit+1) and use majority for the final bit value.
    this._voteCount = 0;          // 0..3 — how many votes we've collected this bit
    this._voteOnes  = 0;          // count of 1-votes among collected
  }

  /** Next vote point at the mid-bit; three votes at one sample before, at and
   *  after it, which on a clean signal all agree. */
  _scheduleNextBit(initialOffset) {
    if (initialOffset != null) {
      // Bit 0's centre is SPS/2 + SPS from the falling edge, less what confirming
      // the start bit has used.
      this._bitPhase += this._samplesPerSym / 2 + this._samplesPerSym - initialOffset;
    } else {
      this._bitPhase += this._samplesPerSym;
    }
    this._bitTimer = Math.floor(this._bitPhase);
    this._bitPhase -= this._bitTimer;
    this._voteCount = 0;
    this._voteOnes  = 0;
  }

  process(samples) {
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];

      const mEnv = this._envMark.process(Math.abs(this._bpMark.process(x)));
      const sEnv = this._envSpace.process(Math.abs(this._bpSpace.process(x)));

      // Slow envelope for CD.
      const smEnv  = this._slowEnvMark.process(mEnv);
      const ssEnv  = this._slowEnvSpace.process(sEnv);
      // Mark and space together: FSK switches between them, and the larger of the
      // two dips at every transition, which near the threshold dropped carrier
      // mid-byte at −43 dBm0. The sum holds a tone's 2/π however it is switched.
      const topEnv = smEnv + ssEnv;

      // CD hysteresis.
      if (!this._cd && topEnv > this._cdOnHyst) {
        this._cd = true;
        this._cdHoldSamples = this._cdHoldMax;
        this._cdWarmup      = this._cdWarmupMax;
        // Reset frame state on every fresh CD edge to avoid resuming
        // mid-byte with stale bits.
        this._state       = 'IDLE';
        this._stableCount = 0;
        this._bitCount    = 0;
      } else if (this._cd && topEnv < this._cdOffHyst) {
        if (this._cdHoldSamples > 0) {
          this._cdHoldSamples--;
        } else {
          this._cd       = false;
          this._cdWarmup = 0;
          this._state    = 'IDLE';
          this._stableCount = 0;
          this._bitCount    = 0;
        }
      } else if (this._cd) {
        if (topEnv >= this._cdOffHyst) this._cdHoldSamples = this._cdHoldMax;
      }

      if (!this._cd)         continue;
      if (this._cdWarmup > 0) { this._cdWarmup--; continue; }

      const bit = mEnv > sEnv ? 1 : 0;
      const edge = bit !== this._lastBit;
      this._lastBit = bit;

      if (this._state === 'IDLE') {
        if (bit === 0) {
          this._stableCount++;
          if (this._stableCount >= this._stableNeeded) {
            this._state    = 'DATA';
            this._bitCount = 0;
            this._bitPhase = 0;
            this._scheduleNextBit(this._stableNeeded);
            this._stableCount = 0;
          }
        } else {
          this._stableCount = 0;
        }
        continue;
      }

      // A transition inside the character is a bit boundary, and the next vote is
      // half a bit after it: pull the timer half the error toward that (a DPLL, as
      // spandsp's fsk.c has). The start edge after a long mark idle is detected
      // later than edges between bits, the filters being charged differently, and
      // timed from it alone the stop bit's vote ran into the next start bit one
      // character in four. Far from a boundary (noise mid-bit) it is ignored.
      if (edge && this._voteCount === 0) {
        const err = this._bitTimer - this._samplesPerSym / 2;
        if (Math.abs(err) < this._samplesPerSym * 0.35) this._bitTimer -= Math.round(err / 2);
      }

      // DATA or STOP — count down to the canonical mid-bit, then take
      // three votes (one sample before center, at center, one after)
      // and finalize with the majority.
      this._bitTimer--;

      // Collect votes at timer values 1, 0, -1 — three samples spaced
      // one apart, centered on the canonical mid-bit. samplesPerSym
      // is at least ~6 (for 1200 baud) and ~26 (for 300 baud) so a
      // ±1 sample window is well inside the bit cell.
      if (this._bitTimer <= 1 && this._bitTimer >= -1 && this._voteCount < 3) {
        this._voteOnes += bit;
        this._voteCount++;
      }

      if (this._bitTimer <= -1) {
        const decided = this._voteOnes >= 2 ? 1 : 0;

        if (this._state === 'DATA') {
          this._dataBits[this._bitCount] = decided;
          // Emit raw bit for V.8 and other bit-level consumers.
          this.emit('bit', decided);
          if (++this._bitCount === 8) this._state = 'STOP';
          this._scheduleNextBit();
        } else {
          // Stop bit. If decided === 1, frame is good → emit byte.
          // Otherwise drop silently — likely a framing error from a
          // brief carrier glitch or an out-of-sync demod.
          if (decided === 1) {
            let byte = 0;
            for (let b = 0; b < 8; b++) byte |= this._dataBits[b] << b;
            this.emit('data', Buffer.from([byte]));
          }
          this._state       = 'IDLE';
          this._stableCount = 0;
          this._bitCount    = 0;
        }
      }
    }
  }

  get carrierDetected() { return this._cd; }

  reset() {
    this._bpMark.reset();
    this._bpSpace.reset();
    this._envMark.reset();
    this._envSpace.reset();
    this._slowEnvMark.reset();
    this._slowEnvSpace.reset();
    this._cd            = false;
    this._cdHoldSamples = 0;
    this._cdWarmup      = 0;
    this._stableCount   = 0;
    this._bitTimer      = 0;
    this._bitPhase      = 0;
    this._state         = 'IDLE';
    this._bitCount      = 0;
    this._voteCount     = 0;
    this._voteOnes      = 0;
  }
}

// ─── Coherent FSK demodulator (spandsp-port) ───────────────────────────────

// ─── Coherent FSK demodulator (spandsp fsk.c port) ─────────────────────────
// Per sample: quadrature correlators at mark and space over a one-symbol sliding
// window, |dot|² each the matched-filter energy; each tone against its own level
// decides the bit. A power meter on the channel's band is carrier detect (ON −44,
// OFF −48 dBm0, V.23 §8.4), and the framer is silent without it. Framing as
// spandsp's FSK_FRAME_MODE_FRAMED, read at bit centres, with the fractional
// symbol period carried across bits. V.23 forward is 6.67 samples a symbol and
// its backward tones 60 Hz apart: too much for bandpasses, not for correlation
// over exactly one symbol.

const CD_ON_DBM0 = -44, CD_OFF_DBM0 = -48;
// RBJ band-pass, 0 dB at f0: { coefficients, state }.
function bandpass(f0, bw) {
  const w = TWO_PI * f0 / SR, q = f0 / bw, al = Math.sin(w) / (2 * q), a0 = 1 + al;
  return { b0: al / a0, b2: -al / a0, a1: -2 * Math.cos(w) / a0, a2: (1 - al) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}
function biquad(f, x) {
  const y = f.b0 * x + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
  return y;
}
function bpGain2(fs, f) {
  const w = TWO_PI * f / SR;
  let g = 1;
  for (const c of fs) {
    const nr = c.b0 + c.b2 * Math.cos(2 * w), ni = -c.b2 * Math.sin(2 * w);
    const dr = 1 + c.a1 * Math.cos(w) + c.a2 * Math.cos(2 * w), di = -c.a1 * Math.sin(w) - c.a2 * Math.sin(2 * w);
    g *= (nr * nr + ni * ni) / (dr * dr + di * di);
  }
  return g;
}

class CoherentFskDemodulator extends EventEmitter {
  constructor({ markFreq, spaceFreq, baud }) {
    super();
    this._markFreq  = markFreq;
    this._spaceFreq = spaceFreq;
    this._baud      = baud;

    // Quadrature DDS references at each tone. Phase is in radians.
    this._phaseMark      = 0;
    this._phaseSpace     = 0;
    this._phaseIncMark   = TWO_PI * markFreq  / SR;
    this._phaseIncSpace = TWO_PI * spaceFreq / SR;

    // One symbol rounded down, as spandsp's integer correlation_span (6 at 1200
    // baud): less bleed from neighbours. Framer timing stays exact regardless.
    this._winLen = Math.max(2, Math.floor(SR / baud));
    this._winRe  = [new Float64Array(this._winLen), new Float64Array(this._winLen)];
    this._winIm  = [new Float64Array(this._winLen), new Float64Array(this._winLen)];
    this._dotRe  = [0, 0];
    this._dotIm  = [0, 0];
    this._winPtr = 0;

    // baudPhase counts baud-time in units of 1/SR: `baud` a sample, SR a bit, the
    // remainder carried so a bit is exactly SR/baud samples on average.
    this._baudInc       = baud;
    this._voteThresh    = Math.floor(SR * 0.8);
    this._spsThresh     = SR;
    // Each bit is read at its centre, by a vote over its last fifth. spandsp's read
    // at 70% with a 30-70% stability check lost frames on a real Conexant through an
    // ATA, whose 0-to-1 edges arrive later than its 1-to-0 edges.
    this._startBitSeed  = Math.floor(SR * 0.5);
    this._lvl           = [0, 0];      // each tone's own level, so a tilt cannot bias the decision

    // ── Carrier-presence detector ─────────────────────────────────
    // V.23 §8.4: ON above −43 dBm0, OFF below −48, for both channels. Measured in
    // the channel's own band, so this end's echo of the other channel is ~25 dB down;
    // thresholds scaled by the filter's gain at the weaker tone.
    const f0 = Math.sqrt(markFreq * spaceFreq), bw = Math.max(200, 2 * Math.abs(markFreq - spaceFreq));
    this._bp = [bandpass(f0, bw), bandpass(f0, bw)];
    const g2 = Math.min(bpGain2(this._bp, markFreq), bpGain2(this._bp, spaceFreq));
    this._carrierOnPower  = g2 * rmsAt(CD_ON_DBM0) ** 2;
    this._carrierOffPower = g2 * rmsAt(CD_OFF_DBM0) ** 2;
    this._powerAlpha = 1 - Math.exp(-1 / Math.max(64, this._winLen * 4));
    this._powerEst   = 0;
    this._lastSample = 0;

    // Carrier state. signal_present mirrors spandsp's int — 0 means
    // off; on first transition above carrier_on it goes to 1. Stays
    // > 0 while carrier is up; -- on each below-off-threshold sample;
    // when it reaches 0 carrier is declared down.
    this._signalPresent = 0;

    // ── UART framing state machine ────────────────────────────────
    this._baudPhase    = 0;
    this._framePos     = -2;     // -2 idle, -1 start-bit confirm, 0..7 data, 8 stop
    this._frameInProg  = 0;
    this._vote      = 0;
    // Pre-roll counter: spandsp delays asserting signal_present until
    // the correlation window is partially filled.
    this._preRoll      = 0;
  }

  /** Reset all per-call state. */
  reset() {
    this._phaseMark    = 0;
    this._phaseSpace   = 0;
    for (let j = 0; j < 2; j++) {
      this._winRe[j].fill(0);
      this._winIm[j].fill(0);
      this._dotRe[j] = 0;
      this._dotIm[j] = 0;
    }
    this._winPtr        = 0;
    this._powerEst      = 0;
    for (const f of this._bp) { f.x1 = f.x2 = f.y1 = f.y2 = 0; }
    this._signalPresent = 0;
    this._baudPhase     = 0;
    this._framePos      = -2;
    this._frameInProg   = 0;
    this._vote       = 0;
    this._preRoll       = 0;
  }

  /** True if carrier is currently detected. */
  get carrierDetected() { return this._signalPresent > 0; }

  process(samples) {
    const winLen = this._winLen;
    let winPtr = this._winPtr;

    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];

      // Sliding-window quadrature correlation, mark (j=0) and space (j=1).
      for (let j = 0; j < 2; j++) {
        this._dotRe[j] -= this._winRe[j][winPtr];
        this._dotIm[j] -= this._winIm[j][winPtr];
        const phase = j === 0 ? this._phaseMark : this._phaseSpace;
        const cs = Math.cos(phase);
        const sn = Math.sin(phase);
        const re = cs * x;
        const im = sn * x;
        this._winRe[j][winPtr] = re;
        this._winIm[j][winPtr] = im;
        this._dotRe[j] += re;
        this._dotIm[j] += im;
      }

      // Advance phase accumulators.
      this._phaseMark  += this._phaseIncMark;
      this._phaseSpace += this._phaseIncSpace;
      if (this._phaseMark  >= TWO_PI) this._phaseMark  -= TWO_PI;
      if (this._phaseSpace >= TWO_PI) this._phaseSpace -= TWO_PI;

      // ── Power meter on the channel's band ─────────────────────
      const y = biquad(this._bp[1], biquad(this._bp[0], x));
      this._powerEst += this._powerAlpha * (y * y - this._powerEst);

      // ── Carrier-on / carrier-off hysteresis ──────────────────
      if (this._signalPresent > 0) {
        if (this._powerEst < this._carrierOffPower) {
          if (--this._signalPresent <= 0) {
            // Carrier dropped — flush UART state.
            this._baudPhase   = 0;
            this._framePos    = -2;
            this._frameInProg = 0;
            this._vote     = 0;
            if (++winPtr >= winLen) winPtr = 0;
            continue;
          }
        } else {
          // Refresh the hold counter if power is still healthy.
          this._signalPresent = 1;
        }
      } else {
        if (this._powerEst < this._carrierOnPower) {
          this._preRoll = 0;
          if (++winPtr >= winLen) winPtr = 0;
          continue;
        }
        // Window about half full before decisions are trusted (spandsp's
        // correlation_span/2 − 30).
        if (this._preRoll < (winLen >> 1)) {
          this._preRoll++;
          if (++winPtr >= winLen) winPtr = 0;
          continue;
        }
        // Activate.
        this._signalPresent = 1;
        this._lvl[0] = this._lvl[1] = 0;
        this._baudPhase     = 0;
        this._framePos      = -2;
        this._frameInProg   = 0;
        this._vote       = 0;
      }

      // ── Bit decision: matched-filter energy comparison ────────
      const sumMark  = this._dotRe[0] * this._dotRe[0] + this._dotIm[0] * this._dotIm[0];
      const sumSpace = this._dotRe[1] * this._dotRe[1] + this._dotIm[1] * this._dotIm[1];
      const L = this._lvl;
      if (!L[0]) L[0] = L[1] = Math.max(sumMark, sumSpace, 1e-12);
      const baudstate = sumMark * L[1] > sumSpace * L[0] ? 1 : 0;
      L[1 - baudstate] += LVL_A * ((baudstate ? sumMark : sumSpace) - L[1 - baudstate]);

      // ── UART framing (spandsp FSK_FRAME_MODE_FRAMED) ─────────
      this._processFrameBit(baudstate);

      if (++winPtr >= winLen) winPtr = 0;
    }
    this._winPtr = winPtr;
  }

  /** Per-sample UART framer, spandsp's FSK_FRAME_MODE_FRAMED at bit centres. */
  _processFrameBit(baudstate) {
    if (this._framePos === -2) {
      // Idle: any 0 is a candidate start bit, verified to its centre.
      if (baudstate === 0) {
        this._baudPhase   = this._startBitSeed;
        this._framePos    = -1;
        this._frameInProg = 0;
        this._vote     = 0;
      }
      return;
    }

    if (this._framePos === -1) {
      // Start-bit verification. Demand continuous 0 from the edge
      // through past mid-bit.
      if (baudstate !== 0) {
        // Spurious 0 — restart hunt.
        this._framePos = -2;
        return;
      }
      this._baudPhase += this._baudInc;
      if (this._baudPhase >= this._spsThresh) {
        // Stable start bit confirmed, at its centre. Begin data-bit phase.
        this._framePos  = 0;
        this._vote      = 0;
        this._baudPhase -= this._spsThresh;     // preserve fractional carry
      }
      return;
    }

    // Data or stop bit, by the vote; a tie goes to the sample at the centre.
    this._baudPhase += this._baudInc;
    if (this._baudPhase < this._voteThresh) return;
    this._vote += baudstate ? 1 : -1;
    if (this._baudPhase < this._spsThresh) return;
    const bit = this._vote > 0 ? 1 : this._vote < 0 ? 0 : baudstate;
    if (this._framePos > 7) {
      if (bit === 1) this.emit('data', Buffer.from([this._frameInProg & 0xff]));
      this._framePos = -2;
      this._frameInProg = 0;
    } else {
      this._frameInProg |= bit << this._framePos;   // LSB first
      this.emit('bit', bit);
      this._framePos++;
    }
    this._baudPhase -= this._spsThresh;     // preserve fractional carry
    this._vote = 0;
  }
}

module.exports = { FskModulator, FskDemodulator, CoherentFskDemodulator, SR };
