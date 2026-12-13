'use strict';

/*!
 * @license
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Copyright (C) 2026 Joseph Quinn
 *
 * The receive equaliser's least-squares solve on PP (`_p3Solve`, `_ppRefine`,
 * `leastSquares`), the raw S-to-S̄ detector (`_rawSbar`) and the reuse of the
 * solved equaliser in a later burst (`_eqFromSolved`) are ported from BinModem
 * <https://github.com/CasualArclamp/BinModem>, crates/datapump/src/v34/
 * receiver.rs (the hunt, `solve_known`, `reacquire`), and the transmit
 * pre-emphasis (`emphasisDb`, `emphasisFilter`) from qam.rs, at commit
 * 623f935e28fe6de3a8a4f41492feb46e1bb86c3a of <https://github.com/synexo/BinModem>.
 * Copyright the BinModem authors; GPL-3.0-or-later. See NOTICE.
 */

/**
 * V.34 (1998), full duplex. §11's start-up (Phase 2 probing and ranging, Phase 3,
 * Phase 4's MP exchange), §8's superframes, §9's encoder (V34Mapper.js) with the
 * precoder, non-linear encoder and trellis code the far receiver's MP selects, a
 * Viterbi decoder, the receive equaliser trained on PP and TRN, and §11.5's retrains.
 * Not measured: L1/L2 analysis (INFO1c projects each rate from what its config
 * achieves, _info1cBits).
 *
 * Interface as the other protocol classes: constructor(role); generateAudio(n);
 * receiveAudio(f32); write(buf); emits 'data' and 'ready' ({bps, remoteDetected}).
 */

const { TONE_AMP, LINE_RMS, rmsAt } = require('../LineLevel');
const { EventEmitter } = require('events');

// §9.3–9.7's encoder and decoder; a mapping frame is frameBits → 8 points.
const { V34Coder, V34Viterbi, makeConfig, CONFIGS, RATE_CONFIGS, meanEnergy, sliceOdd, invRot, expandedFraming, exactEnergies } = require('./V34Mapper');
// Phase 4's MP (Table 20): the far end's rate, trellis, Θ and shaping are read from it.
const V34Phase4 = require('./V34Phase4');
// Phase 3's segments (§10.1.3), which V.90's analogue modem sends through this class too.
const P3 = require('./V34Phase3');
const { EchoCanceller, FIND_SAMPLES: EC_FIND, SETTLE_SAMPLES: EC_SETTLE } = require('../EchoCanceller');
// Phase 2's signals (§10.1.2); §11.2's procedure is below.
const P2 = require('./V34Phase2');
const config = require('../../../config');

// ── Table 1/2 front end. Keyed by the printed (rounded) rate, generated from a/c and
// d/e: the printed 3429 put the symbol rate 125 ppm out against §5.2's 100. `high`:
// which Table 2 carrier is sent, for INFO1c. Roll-off/span are ours (§5.4.1 sets a
// template, no pulse): the widest excess band inside (0, 4000) Hz.
const RF = {
  // span 24: at 10, 2400's training error against BinModem was ten times the others'.
  2400: { a: 1,  c: 1, d: 3, e: 4, high: true,  rolloff: 0.25, span: 24 },
  3200: { a: 4,  c: 3, d: 3, e: 5, high: true,  rolloff: 0.20, span: 24 },
  3429: { a: 10, c: 7, d: 4, e: 7, high: true,  rolloff: 0.14, span: 32 },
};
// Table 2 gives 3429 the same d/e for both carriers, so `high` is nominal there.
const gcd = (x, y) => (y ? gcd(y, x % y) : x);
// The per-call rate from the config singleton: a name, a bps, or the highest.
const RATE_ALIASES = { 19200: '19200/2400', 28800: '28800/3200', 31200: '31200/3200', 33600: '33600/3429' };
const DEFAULT_RATE = '33600/3429';
function resolveRateName() {
  const sel = config.modem && config.modem.native && config.modem.native.v34Rate;
  if (typeof sel === 'string' && RATE_CONFIGS[sel]) return sel;
  if (typeof sel === 'number' && RATE_ALIASES[sel]) return RATE_ALIASES[sel];
  if (typeof sel === 'string' && RATE_ALIASES[+sel]) return RATE_ALIASES[+sel];
  // Any other ceiling a caller gives (AT+MS's <max>): that rate at 3200 baud.
  const n = Math.floor(+sel / 2400) * 2400;
  if (n >= 4800 && n < 33600) return `${n}/3200`;
  if (n === 2400) return '2400/2400';
  return DEFAULT_RATE;
}

// ── Rate-dependent module state, rebuilt by configure() when a construction
// selects a different rate (both ends share the config singleton).
const SR = 8000;
const SYMS_PER_FRAME = 8;
const UART_ARM_MARKS = 8;
const RX_A = 0.02, RX_HI = 0.015, RX_LO = 0.006, RX_HANG = 48;
// In Phase 3 and 4 a burst also ends this far under its own peak (≈16.5 dB, peak held
// 0.5 s): after the AGC, a far end 22.5 dB over our uncancelled echo never fell under RX_LO.
const RX_LO_REL = 0.15;
const RX_PEAK_DECAY = Math.exp(-1 / (0.5 * 8000));
// A dropout (a lost packet played as one constant value: 0 in µ-law, ±8/32768 in
// A-law) inside a burst holds the burst and trains nothing, up to DROP_MAX; longer is
// a real silence (V.34's shortest is 70 ms). Without it, 0.5 % loss broke Phase 3.
const DROP_LEVEL = 0.002, DROP_MIN = 12, DROP_MAX = 320;
// The AGC: target our own transmit RMS, floor −48 dBm0, 10 ms, at most 40 dB.
const AGC_TARGET = LINE_RMS;
const AGC_FLOOR = 0.00196;
const AGC_A = 1 / 80;
const AGC_MAX = 100;
// The gain follows only a level within 6 dB of its peak, the peak decaying over 0.5 s.
const AGC_HOLD = 0.25;
const AGC_PEAK_DECAY = Math.exp(-1 / (0.5 * 8000));
const ANS_TONE_FREQ = 2100, ANS_TONE_AMP = TONE_AMP, ANS_TONE_SAMPLES = Math.round(1.0 * SR);

// ── Phase 3 (§10.1.3 segments, §11.3 order). §11.3.1.2.1: the answer modem's 70 ms
// of silence before S; the call modem is gated on detecting S and S̄ (§11.3.1.1.1).
const ANS_PHASE3_SILENCE = Math.round(0.070 * SR);

// ── §11.2's Phase 2 durations, from the clauses, not Figure 16. §11.1.1.2: 75 ms.
const P2_SILENCE = Math.round(0.075 * SR);
// §11.2.1.1.3 / §11.2.1.2.5: 40 ms from the peer's reversal to ours; tone 10 ms after.
const P2_TURNAROUND = Math.round(0.040 * SR);
const P2_AFTER_REVERSAL = Math.round(0.010 * SR);
// §11.2.1.2.3 / §11.2.1.2.6: tone A for at least 50 ms.
const P2_TONE_MIN = Math.round(0.050 * SR);
// §10.1.2.4: L1 160 ms; L2 at most 550 ms with no floor, so a short legal value.
const P2_L1 = Math.round(P2.L1_MS / 1000 * SR);
const P2_L2 = Math.round(0.100 * SR);
const P2_L2_MAX = Math.round(P2.L2_MAX_MS / 1000 * SR);
// §11.2.1.1.5 / §11.2.1.2.8: L2 received for at most 500 ms. Shorter here: our tone
// ends the peer's L2, and §11.2.2.2.3 gives it 600 ms from L2's start to hear it; at
// 500 ours arrived late about one run in twenty.
const P2_RX_L2 = Math.round(0.200 * SR);
const P2_RX_PROBE = P2_L1 + P2_RX_L2;
// One 600 bit/s INFO bit (13.33 samples), integrated over exactly a bit: a null at 1800 Hz.
const P2_BIT = SR / P2.INFO_BIT_RATE;
// Phase 2's "nominal": a tone at this level has the data burst's RMS.
const P2_NOMINAL = TONE_AMP;                  // −10 dBm0 (LineLevel.js)
// Detector thresholds on the mixed-down correlator, as a fraction of P2_NOMINAL.
const P2_TONE_ON = 0.35, P2_TONE_OFF = 0.15;
// The INFO receiver's carrier gate (_p2Info), under P2_TONE_OFF: a far end that
// shapes its 180° transitions over the whole bit (a Conexant) reads a flipped bit
// near 0.13 of nominal, against 0.015 for silence.
const P2_INFO_OFF = 0.04;
const P2_INFO_GAP = 3;
// §11.2.2's recovery bounds and actions (`recover`, `interrupt`) per step, in
// samples. §11.2.2.1.5 and the tone halves of §11.2.2.1.6 / §11.2.2.2.4 retrain (_startupTimeout).
const P2_MS = (ms) => Math.round(ms / 1000 * SR);
// §11.2.2.1.3 / §11.2.2.2.2 — 2000 ms for the second reversal, both modems.
const P2_BOUND_REV2 = P2_MS(2000);
// §11.2.2.1.4 — 900 ms plus a round trip delay for the third Tone A reversal.
const P2_BOUND_REV3 = P2_MS(900);
// §11.2.2.1.6 — 700 ms plus a round trip from the end of INFO1c.
const P2_BOUND_INFO1A = P2_MS(700);
// §11.2.2.2.4 — 2000 ms plus TWO round trip delays for INFO1c.
const P2_BOUND_INFO1C = P2_MS(2000);
// §11.2.2.1.2 and §11.2.2.2.1 set no bound; nothing above this class ends a call, so
// a backstop that is not the Recommendation's.
const P2_BACKSTOP = P2_MS(10000);
// §11.2.2.1.5 / §11.2.2.2.3: 650 / 600 ms plus a round trip from L2's start, longer
// than §10.1.2.4's 550 ms cap on sending it: `emitMax` vs `bound`.
const P2_BOUND_L2_CALL = P2_MS(650);
const P2_BOUND_L2_ANS = P2_MS(600);
// One INFO0 on the line: the peer's tone must have stood that long before it reads as
// INFO0 lost (§11.2.2.1.1, §11.2.2.2.1 state no time; shorter fires on a clean call).
const P2_INFO0_LEN = Math.round((P2.INFO0.length + 1) * SR / P2.INFO_BIT_RATE);
// Ones before INFOMARKS (§10.1.2.3.6) is believed: 80 ms, longer than any run in INFO.
const P2_MARKS_RUN = 48;
// A cap on recoveries in one Phase 2, not the Recommendation's: past it a step
// advances, so generateAudio always returns.
const P2_MAX_RECOVERIES = 8;
// Steps without a sample emitted: a zero-length recovery cycle would spin forever.
const P2_SPIN_CAP = 64;
// INFO's sampling phases. No bit timing recovery; frame sync and CRC pick the phase
// that decoded. Sixteen: a Conexant's whole-bit transitions decode from only a sixth
// of a bit's alignments, and four phases all missed a captured INFO1c.
const P2_INFO_PHASES = 16;
// The probe's bin: 1050 Hz is in Table 17 and is not tone A, B or the guard.
const P2_PROBE_BIN = 1050;
// Windows of probe before its end may be believed (L1 alone is 96).
const P2_PROBE_CONFIRM = 20;
// One period of the probe, which is the window that nulls every Phase 2 tone.
const P2_PROBE_WIN = SR / P2.PROBE_SPACING_HZ;
// One of the probe's 21 tones: about 1/12 of nominal for L2, four times that for L1.
const P2_PROBE_ON = 0.03, P2_PROBE_OFF = 0.015;
// Points of opposed phase before a reversal is believed (§11.2 holds the tone six).
const P2_REV_CONFIRM = 3;
// Quiet presence windows before a tone is gone: a reversal nulls one window.
const P2_TONE_DROP = 3;
// A carrier is modulated, not a tone just reversed, after this many flips in
// P2_MOD_WINDOW points: keeps a repeated INFO0c (§11.2.2.1.1) out of the reversal
// count before toneOn falls. A reversal is one flip; INFO's fill and sync make three.
const P2_MOD_WINDOW = 16, P2_MOD_FLIPS = 3;

// §11.3.1.1.6: TRN at least 512T. A Conexant would not train on 512T; it and
// slmodemd send about 2 s, inside §11.3.2.1.1's 2800 ms. Plain V.34 only.
const TRN_SYMBOLS = P3.TRN_MIN_SYMBOLS;
const TRN_S = 2.0;

// §10.1.3.5: MD is optional; none declared (its branch is in v34-phase3-check).
const MD_SYMBOLS = 0;

// §10.1.3.3: J repeats until the far end's signal (§11.3.1.2.4, §11.4.1.1.1);
// §11.4.2.1.1: 600 ms plus a round trip, then a retrain (_startupTimeout).
const J_DEADLINE_S = 0.600;
// §11.4.2.1.2 / §11.4.2.2.2: E within 2500 ms plus two (call) or three round trips.
const P4_DEADLINE_S = 2.500;

// §11.3.2.1.1: J within 2800 ms plus two round trips, or retrain (a Conexant's came
// 2.82 s after S-to-S̄). Past START_RETRAINS, or before Phase 2, go on regardless.
const S_GATE_TIMEOUT = Math.round(2.8 * SR);
// Start-up retrains in a row before an expiry is let through (BinModem's two).
const START_RETRAINS = 2;
// §11.5: 70 ms of silence, then the tone; the far tone answered after 50 ms. A
// one-pole resonator RT_BW wide against total power: data leaves ~2 % there, tone B
// all, tone A under half (§10.1.2.1's guard).
const RETRAIN_SILENCE = Math.round(0.070 * SR);
const RT_HELD = Math.round(0.050 * SR);
const RT_BW = 30, RT_SHARE = 0.3, RT_FLOOR = rmsAt(-43) ** 2;
const RT_A = Math.exp(-2 * Math.PI * RT_BW / SR);

/** True once `hz` has stood more than RT_HELD (V.90's §9.5 watch is the same). */
function retrainWatch(hz) {
  const w = { w: 2 * Math.PI * hz / SR, n: 0, zr: 0, zi: 0, ms: 0, held: 0 };
  const fn = (x) => {
    const ph = w.w * (w.n++ % SR);
    w.zr = RT_A * w.zr + (1 - RT_A) * x * Math.cos(ph);
    w.zi = RT_A * w.zi - (1 - RT_A) * x * Math.sin(ph);
    w.ms = RT_A * w.ms + (1 - RT_A) * x * x;
    const tone = w.ms > RT_FLOOR && 2 * (w.zr * w.zr + w.zi * w.zi) > RT_SHARE * w.ms;
    w.held = tone ? w.held + 1 : 0;
    return w.held > RT_HELD;
  };
  fn.state = w;
  return fn;
}
// Circuit 104 clamped to marks while the far end sends no data: slicer error per
// dimension over RX_CLAMP_N symbols, silence ≈ 1, any rate's data well under.
const RX_CLAMP_N = 16, RX_CLAMP_ON = 0.5, RX_CLAMP_OFF = 0.3;
// A retrain when the rate cannot be held: error above RX_UNSAT for a second. A
// swamped slicer reads 1/3 per dimension; a rate at its bound, about 0.12.
const RX_UNSAT_N = 512, RX_UNSAT = 0.29;
// Worse than the rate's bound (0.125) for a second: renegotiate down (§11.6).
const RX_FALLBACK = 0.16;
// Step down to 3 dB under the bound (libv90modem's margin).
const RX_DOWN_MARGIN = 0.5;
// Fall forward: room for a higher rung for RX_FORWARD_S, RX_CHANGE_GAP_S after the
// last change, only if this receiver stepped it down; a refused step doubles the wait.
const RX_FORWARD_S = 5, RX_CHANGE_GAP_S = 10, RX_FORWARD_EVERY = 64, RX_FORWARD_MARGIN = 0.7;
// §11.6: the far end's S found in data mode (x[k] ≈ x[k−2], far from x[k−1]);
// §11.6.2: not back in data by RN_TIMEOUT is a retrain.
const RN_S_N = 16, RN_S_HELD = 24, RN_S_REP = 0.05, RN_S_TURN = 1.0;
// Found late, so the receiver rewinds to before S began.
const RN_REWIND = RN_S_N + RN_S_HELD + 16;
const RN_TIMEOUT = Math.round(6 * SR);
// The responder whose S̄ was lost answers all the same RN_S_ANSWER after S (libv90modem's).
const RN_S_ANSWER = Math.round(0.3 * SR);

// S/S̄ alternation symbols before one is called: inside S̄'s 16T; TRN hits it 2^-11.
const P3_RUN_CONFIRM = 12;
// The tolerant S̄ test: SBAR_TOL_MIN of SBAR_TOL_WIN in S̄'s rotations after an S run.
const SBAR_TOL_WIN = 14, SBAR_TOL_MIN = 11;
// Symbols before a declared MD's end to hunt the S after it (MD comes in 35 ms steps).
const MD_REHUNT_EARLY = 48;
// The equaliser solved outright on PP (_p3Solve, BinModem's receiver.rs): skip
// PP_SKIPPED, fit PP_SOLVED at each alignment within PP_SEARCH; good fits are 1–4·10⁻⁴,
// a misplaced PP 0.04; the wide search allows PP_NOISY (a 20 dB line fits at 0.011).
const PP_SKIPPED = 48, PP_SOLVED = 200, PP_SEARCH = 4, PP_ENOUGH = 0.01, PP_TIE = 2, PP_NOISY = 0.03;
// The solve is spread over blocks (counted in work, so replays match): at once it
// was 28 ms in one block.
const P3_SOLVE_STEP = 1, P3_CATCHUP = 192;
// BinModem's wide search: alignments within PP_WIDE scored by raw correlation with PP.
const PP_WIDE = 40, PP_WIDE_TRIES = 3;
// The raw S̄ detector (_rawSbar, BinModem's hunt): a symbol against the one two before.
const RAW_S_RUN = 32, RAW_SBAR_RUN = 4, RAW_SBAR_OF = 6;
const PP_REF = P3.buildPP();

// ── Pre-emphasis (§5.4, Tables 3 and 4), as BinModem's qam.rs: 0–5 a slope of
// 2·index dB to the symbol rate; 6–10 flat to 0.4, rising β then 2β by 0.8 and 1.2.
function emphasisDb(index, normalized) {
  const f = Math.max(0, normalized);
  if (index >= 1 && index <= 5) return 2 * index * f;
  if (index >= 6 && index <= 10) {
    const beta = 0.5 * (index - 5), gamma = 2 * beta;
    if (f <= 0.4) return 0;
    if (f <= 0.8) return beta * (f - 0.4) / 0.4;
    return beta + gamma * (Math.min(f, 1.2) - 0.8) / 0.4;
  }
  return 0;
}
// The FIR for it, power-preserving; null for index 0. 31 taps at 8 kHz = 250 Hz.
const EMPHASIS_TAPS = 31;
function emphasisFilter(index, baud, carrier) {
  if (!(index >= 1 && index <= 10)) return null;
  const n = EMPHASIS_TAPS, mid = (n - 1) / 2, grid = 1024;
  const taps = new Float64Array(n);
  for (let k = 0; k < grid; k++) {
    const f = (k + 0.5) / grid * SR / 2;
    const g = Math.pow(10, emphasisDb(index, f / baud) / 20);
    for (let i = 0; i < n; i++) taps[i] += g * Math.cos(2 * Math.PI * f * (i - mid) / SR);
  }
  for (let i = 0; i < n; i++) taps[i] *= (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))) / grid;
  const response = (f) => {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const w = 2 * Math.PI * f * i / SR; re += taps[i] * Math.cos(w); im -= taps[i] * Math.sin(w); }
    return Math.hypot(re, im);
  };
  let power = 0;
  for (let k = 0; k < 64; k++) power += response(carrier - baud / 2 + baud * (k + 0.5) / 64) ** 2;
  const scale = 1 / Math.sqrt(power / 64);
  for (let i = 0; i < n; i++) taps[i] *= scale;
  return taps;
}

/** Complex ridge least squares: min Σ|row·w − t|² + λ|w|²; rows and w interleaved re, im. */
function leastSquares(rows, targets, n) {
  // A = RᴴR + λI, b = Rᴴt, as 2n×2n real blocks would double the work, so complex.
  const G = gramNew(n);
  for (const x of rows) gramAdd(G, x, 1);
  return gramSolve(G, rows, targets);
}
/** RᴴR, row by row; `sign` −1 takes a row back out (a window sliding by one). */
function gramNew(n) { return { n, Ar: new Float64Array(n * n), Ai: new Float64Array(n * n), tr: 0 }; }
function gramAdd(G, x, sign) {
  const { n, Ar, Ai } = G;
  for (let i = 0; i < n; i++) {
    const xr = x[2 * i] * sign, xi = x[2 * i + 1] * sign;
    for (let j = 0; j < n; j++) {
      const yr = x[2 * j], yi = x[2 * j + 1];
      Ar[i * n + j] += xr * yr + xi * yi; Ai[i * n + j] += xr * yi - xi * yr; // conj(x_i)·x_j
    }
    G.tr += xr * x[2 * i] + xi * x[2 * i + 1];
  }
}
/** The regularised solve of G (left as it was) against Rᴴt. */
function gramSolve(G, rows, targets) {
  const n = G.n, Ar = Float64Array.from(G.Ar), Ai = Float64Array.from(G.Ai);
  const br = new Float64Array(n), bi = new Float64Array(n);
  for (let r = 0; r < rows.length; r++) {
    const x = rows[r], t = targets[r];
    for (let i = 0; i < n; i++) {
      const xr = x[2 * i], xi = x[2 * i + 1];
      br[i] += xr * t[0] + xi * t[1]; bi[i] += xr * t[1] - xi * t[0];       // conj(x_i)·t
    }
  }
  const lambda = 1e-4 * G.tr / n;
  for (let i = 0; i < n; i++) Ar[i * n + i] += lambda;
  for (let c = 0; c < n; c++) {
    let piv = c, best = 0;
    for (let r = c; r < n; r++) { const m = Ar[r * n + c] ** 2 + Ai[r * n + c] ** 2; if (m > best) { best = m; piv = r; } }
    if (best < 1e-24) return null;
    if (piv !== c) {
      for (let j = 0; j < n; j++) {
        let t = Ar[c * n + j]; Ar[c * n + j] = Ar[piv * n + j]; Ar[piv * n + j] = t;
        t = Ai[c * n + j]; Ai[c * n + j] = Ai[piv * n + j]; Ai[piv * n + j] = t;
      }
      let t = br[c]; br[c] = br[piv]; br[piv] = t; t = bi[c]; bi[c] = bi[piv]; bi[piv] = t;
    }
    const pr = Ar[c * n + c], pi = Ai[c * n + c], pm = pr * pr + pi * pi;
    for (let r = c + 1; r < n; r++) {
      const ar = Ar[r * n + c], ai = Ai[r * n + c];
      const fr = (ar * pr + ai * pi) / pm, fi = (ai * pr - ar * pi) / pm;   // a / pivot
      if (fr === 0 && fi === 0) continue;
      for (let j = c; j < n; j++) {
        const cr = Ar[c * n + j], ci = Ai[c * n + j];
        Ar[r * n + j] -= fr * cr - fi * ci; Ai[r * n + j] -= fr * ci + fi * cr;
      }
      br[r] -= fr * br[c] - fi * bi[c]; bi[r] -= fr * bi[c] + fi * br[c];
    }
  }
  const w = new Float64Array(2 * n);
  for (let r = n - 1; r >= 0; r--) {
    let sr = br[r], si = bi[r];
    for (let j = r + 1; j < n; j++) {
      const ar = Ar[r * n + j], ai = Ai[r * n + j], wr = w[2 * j], wi = w[2 * j + 1];
      sr -= ar * wr - ai * wi; si -= ar * wi + ai * wr;
    }
    const pr = Ar[r * n + r], pi = Ai[r * n + r], pm = pr * pr + pi * pi;
    w[2 * r] = (sr * pr + si * pi) / pm; w[2 * r + 1] = (si * pr - sr * pi) / pm;
  }
  return w;
}
// A ring: the longest read is one DIL descriptor.
const P3_BIT_CAP = 4096;

// ── Phase 4 (§11.4). MP's differential encoder starts from TRN's last symbol
// (§10.1.3.9). 512T is kept for §11.6 and V.90; plain V.34 sends TRN_S: a Conexant
// rated our 512T at 4 800 and never read our MP.
const P4_TRN_SYMBOLS = P3.TRN_MIN_SYMBOLS;
// V.90's CP exchange still counts against this; plain V.34 uses P4_DEADLINE_S.
const P4_MP_MAX_REPS = 48;
// Two at least: after TRN the descrambler eats the first 23 bits of what follows.
const P4_SEQ_MIN_REPS = 2;

// Two repetitions of a Table 18 pattern, first bit most significant (_huntJE).
const jWin = (pat) => parseInt(pat + pat, 2) >>> 0;
const J_WIN_4 = jWin(P3.J_PATTERN_4POINT);
const J_WIN_16 = jWin(P3.J_PATTERN_16POINT);

// Once E has gone: B1 on the next symbol (§11.4.1.1.4, §11.4.1.2.4).
const ENTER_DATA = Object.freeze({ enterData: true });
// The data-mode gain tracker's step: a level and slow phase, not noise.
const RX_GAIN_MU = 0.01;
// ±EQ_L symbols at T/2: a band edge 2 ms late is seven symbols at 3429.
const EQ_L = 6;
const EQ_N = 4 * EQ_L + 1;
const EQ_MU_TRAIN = 0.05;     // normalised-LMS step on Phase 3/4's four points
const EQ_MU_DATA = 0.005;     // and decision-directed in data mode
const EQ_GATE = 0.1;          // train only where |error|² < this × |point|²
// The rate a receiver takes from its training (_rxCap): ε = err²/|point|² from
// EQ_SETTLE into the fine stage (the coarse step's own noise understates a clean
// link); σ² = ε·meanE ≤ 0.25 per rate, what V34Viterbi holds error-free.
const EQ_COARSE = 1000, EQ_SETTLE = 300, EQ_MU_FINE = 0.005;
const EQ_MIN_MEASURED = 200;
// Tracking a far clock (_trkPhase, _trkTiming): ±100 ppm turns the carrier 45° in
// 0.6 s. Carrier: a second-order rotator, the only loop that turns phase. Timing:
// Mueller–Müller into a second-order loop (Gardner was biased on this pulse); the
// base moves in TRK_QUANTUM steps. A slow far clock still costs ε, unexplained.
const TRK_PHASE = 0.02;        // of the phase error, per symbol
const TRK_FREQ = 2e-4;         // of the phase error, into the turn per symbol
const TRK_TIMING = 0.02;       // samples per unit of normalised M&M error
const TRK_TFREQ = 4e-5;        // of the same, into the drift per symbol
const TRK_SETTLE = 500;        // trained symbols before the timing loop runs
const TRK_QUANTUM = 1 / 256;   // samples: the base moves in these
const TRK_GATE = 0.5;          // radians: Phase 3/4's carrier loop takes points this near
// The echo canceller adapts on our Phase 3 PP and TRN while the far end is silent
// (§11.3); the receiver idles through them and EC_GUARD after.
const EC_GUARD = 160;
const RATE_SIGMA2_MAX = 0.25;

let CURRENT_RATE = null;
let CFG, FE, BAUD, FC, SPS, ROLLOFF, SPAN, RRC_G = 1;
const TX_LOPSIDED = 0.75;       // _beginRetrain: our transmit under this share of our receive
// SPS and the carrier are both exact rationals once the symbol rate is (§5.2/§5.3),
// and that is what makes the tables below exact rather than interpolated:
//   SPS  = SR/S      = 10c/3a      — 7/3 at 3429, 5/2 at 3200, 10/3 at 2400
//   FC/SR = 3da/10ec               — 12/49,       6/25,        9/40
// So the carrier repeats exactly every CAR_S samples, and the symbol timing phase
// repeats exactly every SPS_Q symbols (RX) / SPS_P samples (TX).
let SPS_P = 1, SPS_Q = 1, CAR_R = 0, CAR_S = 1;
let CAR_COS = null, CAR_SIN = null;
// TX polyphase bank: one tap vector per sample phase, since st = n/SPS advances by
// the integer SPS_Q whenever n advances by SPS_P. TX_KLO[ph] is the first symbol
// index the vector covers for n = ph.
let TX_W = null, TX_KLO = null;
let MEAN_E, TX_GAIN, RATE_BPS;
// §10.1.3's NOTE requires the average signal power in Phase 3 to be the power the
// data mode goes on to use. Every Phase 3 segment is drawn from a unit-scale point
// set — S, TRN and J from the four rotations of point 0 (energy 2), PP from the
// unit circle (energy 1) — so each is scaled to MEAN_E here rather than emitted at
// lattice scale, which would put Phase 3 tens of dB under the data burst and train
// the far end at a gain it will not see again.
let P3_GAIN_S, P3_GAIN_PP, P4_GAIN_16;

// A polyphase bank's taps for a symbol instant `frac` samples past a whole sample,
// at the current rate, with start indices relative to that sample (_symBank adds
// it). Cached by rate and fraction; read only once built.
const BANK_TAPS = new Map();
function bankTaps(frac) {
  const key = `${CURRENT_RATE}:${Math.round(frac * 2 ** 30)}`;
  let t = BANK_TAPS.get(key);
  if (t) return t;
  if (BANK_TAPS.size > 4096) BANK_TAPS.clear();
  const cap = Math.ceil(SPAN * SPS) + 4;
  t = { LEN: new Int32Array(SPS_Q), N0: new Int32Array(SPS_Q), W: [] };
  for (let ph = 0; ph < SPS_Q; ph++) {
    const pos = frac + ph * SPS;
    const n0 = Math.ceil(pos - SPAN / 2 * SPS), n1 = Math.floor(pos + SPAN / 2 * SPS);
    const len = n1 - n0 + 1, w = new Float64Array(Math.max(cap, len));
    for (let j = 0; j < len; j++) w[j] = rrc((n0 + j - pos) / SPS);
    t.LEN[ph] = len; t.N0[ph] = n0; t.W.push(w);
  }
  BANK_TAPS.set(key, t);
  return t;
}

function rrcAt(t) {
  const b = ROLLOFF;
  if (Math.abs(t) < 1e-8) return 1 - b + 4 * b / Math.PI;
  if (Math.abs(Math.abs(4 * b * t) - 1) < 1e-6) {
    return (b / Math.SQRT2) *
      ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * b)) +
       (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * b)));
  }
  const pt = Math.PI * t;
  return (Math.sin(pt * (1 - b)) + 4 * b * t * Math.cos(pt * (1 + b))) /
         (pt * (1 - (4 * b * t) * (4 * b * t)));
}
// The RRC tap at an exact delay: built into banks only, never per sample.
const rrc = t => rrcAt(t) * RRC_G;

// The carrier from a CAR_S-entry table, indexed (CAR_R·n) mod CAR_S: exact, where
// the direct form drifts as n grows.
function buildCarrierTable() {
  CAR_COS = new Float64Array(CAR_S);
  CAR_SIN = new Float64Array(CAR_S);
  for (let j = 0; j < CAR_S; j++) {
    CAR_COS[j] = Math.cos(2 * Math.PI * j / CAR_S);
    CAR_SIN[j] = Math.sin(2 * Math.PI * j / CAR_S);
  }
}
const carIdx = n => { const j = (CAR_R * n) % CAR_S; return j < 0 ? j + CAR_S : j; };

// TX bank: phase ph covers n = ph + m·SPS_P, an integer symbol shift apart.
function buildTxBank() {
  TX_W = []; TX_KLO = [];
  for (let ph = 0; ph < SPS_P; ph++) {
    const st = ph / SPS;
    const klo = Math.ceil(st - SPAN / 2), khi = Math.floor(st + SPAN / 2);
    const w = new Float64Array(khi - klo + 1);
    for (let i = 0; i < w.length; i++) w[i] = rrc(st - (klo + i));
    TX_W.push(w); TX_KLO.push(klo);
  }
}

// Each rate's front end, built once; an instance re-installs its own at every entry
// (the wrapping after the class), which makes the module bindings per call.
const FE_CACHE = new Map();
function snapshotFE() {
  return { CFG, FE, BAUD, FC, SPS, ROLLOFF, SPAN, RRC_G, SPS_P, SPS_Q, CAR_R, CAR_S, CAR_COS, CAR_SIN,
           TX_W, TX_KLO, MEAN_E, TX_GAIN, RATE_BPS, P3_GAIN_S, P3_GAIN_PP, P4_GAIN_16, CURRENT_RATE };
}
function installFE(f) {
  if (f.CURRENT_RATE === CURRENT_RATE) return;
  ({ CFG, FE, BAUD, FC, SPS, ROLLOFF, SPAN, RRC_G, SPS_P, SPS_Q, CAR_R, CAR_S, CAR_COS, CAR_SIN,
     TX_W, TX_KLO, MEAN_E, TX_GAIN, RATE_BPS, P3_GAIN_S, P3_GAIN_PP, P4_GAIN_16, CURRENT_RATE } = f);
}
/** The front end for `rateName`, installed. */
function frontEnd(rateName) {
  if (!FE_CACHE.has(rateName)) { configure(rateName); FE_CACHE.set(rateName, snapshotFE()); }
  const f = FE_CACHE.get(rateName);
  installFE(f);
  return f;
}

function configure(rateName) {
  if (rateName === CURRENT_RATE) return;
  if (FE_CACHE.has(rateName)) { installFE(FE_CACHE.get(rateName)); return; }
  CFG = makeConfig(RATE_CONFIGS[rateName]);
  FE = RF[CFG.sRate];
  // §5.2 / §5.3 exactly, not the rounded values Tables 1 and 2 print.
  BAUD = 2400 * FE.a / FE.c;
  FC = BAUD * FE.d / FE.e;
  SPS = SR / BAUD; ROLLOFF = FE.rolloff; SPAN = FE.span;
  { const n = 10 * FE.c, d = 3 * FE.a, g = gcd(n, d); SPS_P = n / g; SPS_Q = d / g; }
  { const n = 3 * FE.d * FE.a, d = 10 * FE.e * FE.c, g = gcd(n, d); CAR_R = n / g; CAR_S = d / g; }
  if (SPS_P / SPS_Q !== SPS) throw new Error(`V.34: SPS ${SPS} is not ${SPS_P}/${SPS_Q}`);
  buildCarrierTable();
  { let s = 0; for (let k = -SPAN * 4; k <= SPAN * 4; k++) s += rrcAt(k / 4) ** 2; RRC_G = 1 / Math.sqrt(s / 4); }
  buildTxBank();
  MEAN_E = meanEnergy(CFG);                                 // computed, not measured (V34Mapper)
  TX_GAIN = LINE_RMS / Math.sqrt(MEAN_E) * Math.SQRT2 * 0.999;   // data-burst RMS: −10 dBm0
  RATE_BPS = CFG.bitRate;                                   // advertised (nominal) rate
  P3_GAIN_S  = Math.sqrt(MEAN_E / P3.meanEnergy(P3.buildS()));
  // §10.1.3's NOTE: Phase 3/4 power is kept in B1 and data, so both point sets are
  // scaled to the data constellation's mean energy.
  P4_GAIN_16 = Math.sqrt(MEAN_E / P3.meanEnergy(V34Phase4.MP16_POINTS));
  P3_GAIN_PP = Math.sqrt(MEAN_E / P3.meanEnergy(P3.buildPP()));
  CURRENT_RATE = rateName;
}
configure(DEFAULT_RATE);   // module-load default; re-resolved per construction below

/**
 * One data rate's configuration, per direction and instance, so a receiver runs the
 * rate it measured and two calls in a process can differ. Points are scaled to the
 * training power (`_txScale`, §10.1.3's NOTE); a receiver normalises with `p3GainS`.
 */
const DATA_CFG = new Map();
function dataCfg(bitRate, expanded = false) {
  const key = `${bitRate}/${CFG.sRate}`;
  const ck = expanded ? `${key}/x` : key;
  if (DATA_CFG.has(ck)) return DATA_CFG.get(ck);
  if (!RATE_CONFIGS[key]) throw new Error(`V.34: no ${key} configuration`);
  // Table 10's Expanded column, when the far end's MP bit 32 asks it of us.
  const cfg = makeConfig(expanded ? expandedFraming(RATE_CONFIGS[key]) : RATE_CONFIGS[key]);
  const meanE = expanded ? exactEnergies(cfg, 0).plain : meanEnergy(cfg);
  const d = {
    bitRate, cfg, meanE, expanded,
    p3GainS: Math.sqrt(meanE / P3.meanEnergy(P3.buildS())),
  };
  DATA_CFG.set(ck, d);
  return d;
}

/** The ladder rates at the configured symbol rate, ascending. */
function ladder() {
  return Object.values(RATE_CONFIGS).filter((c) => c.sRate === CFG.sRate).map((c) => c.bitRate).sort((a, b) => a - b);
}

class V34 extends EventEmitter {
  constructor(role) {
    super();
    this._fe = frontEnd(resolveRateName());   // this call's rate, from the shared config singleton
    this._ec = new EchoCanceller();
    // On, as a real modem's: on no echo it learns nothing.
    this._ecOn = true;
    this._ecTx = 0; this._ecRx = 0;           // absolute sample clocks, one per direction
    this._ecSpan = { start: null, trnStart: null, searchFrom: null, trnEnd: null, end: null };
    this._ecState = 'before';                 // before → training → held
    this.role = role === 'originate' ? 'originate' : 'answer';
    this._ready = false;
    if (this.role === 'originate') { this._txTap = 17; this._rxTap = 4; }
    else                           { this._txTap = 4;  this._rxTap = 17; }
    this._rate = RATE_BPS;
    // This call's levels, taken together now: a later construction at another rate
    // re-sets the module globals under a running call.
    this._g = { s: P3_GAIN_S, pp: P3_GAIN_PP, p16: P4_GAIN_16, tx: TX_GAIN, meanE: MEAN_E };
    this._configuredRate = RATE_BPS;   // the ceiling: what this end was set up for
    // The configured symbol rate is a ceiling for INFO0/INFO1 (_useSymbolRate).
    this._symCeil = CFG.sRate;
    this._txD = dataCfg(RATE_BPS);     // per direction; set to the agreed rate at data entry
    this._rxD = this._txD;
    this._mpCap = null;                // what our MP advertised, latched when first sent
    this._eqMeasured = null;           // the last burst's training measure (_eqReset)

    // TX
    this.txByteQ = [];
    this.scr = new Array(23).fill(0);
    // Phase 3's own clause 7 register — see _buildPhase3 for why it is not `scr`.
    this.scr3 = new Array(23).fill(0);
    this.txCoder = new V34Coder(this._txD.cfg);
    this.txState = 'idle';
    this.txMode = 'qam';
    this._connectQ = this._buildConnectScript(this.role);
    this._idleSamples = 0;
    // §11.2's state outlives a burst. The part played is the role's, or V.90's (setPhase2Profile).
    this._p2Profile = this._defaultPhase2Profile();
    this._p2 = this._newP2();
    this._mdSymbols = MD_SYMBOLS;        // until INFO1 says otherwise (§10.1.3.5)
    this.rtdSamples = 0;
    this.negotiatedSymbolRate = null;
    this.rateMismatch = null;
    this.phase2Incomplete = false;
    this._resetTxBurst();

    // RX
    this.rxLevel = 0;
    this.rxOn = false;
    this.rxLow = 0;
    this._dropVal = NaN; this._dropRun = 0;   // the constant run being counted (DROP_MIN)
    this.dropouts = 0;                        // bridged, this call
    this.peerRate = 0;
    this.peerMP = null;         // parsed Table 20/V.34 MP from the far end
    this.peerMPPrime = null;    // and its MP′, which is the far end acknowledging OURS
    this._mpScan = 0;           // absolute cursor into p3.bits — see _huntMP
    this._symScratch = [0, 0];  // the matched filter's output, for callers that do
                                // not retain it — see _symInto
    this._p4 = null;            // §9.4.2's CP exchange, when V.90 supplies one
    this.mpMismatch = null;     // set if the peer selected coding we do not run
    this.rxCoder = new V34Coder(this._rxD.cfg);
    // Phase 3/4 reception state survives _resetRx(): the far end's Phases 3 and 4 are
    // one procedure across their silences, and data is entered from it at B1.
    this._sGateTimedOut = false;
    this._peerJ = 0;             // the size the far end's J asked for: 4 or 16
    this._peerE = false;
    this.p3 = this._newP3();
    this._resetRx();
  }

  /**
   * Which of S's two points the timing lock took. The two hypotheses differ by a
   * reflection, which leaves S and S̄ recognisable but negates every differential
   * decode (J never syncs). §10.1.3.7: S̄ begins with point 0 rotated 180°, so its
   * first symbol's label settles it; the decoder restarts then.
   */
  _resolveP3Parity(p) {
    if (p.parityKnown) return;
    p.reflect = (p.runFirstRot === 1);
    p.parityKnown = true;
    p.dec.prev = null;
    p.anchor = null;
    p.des3.fill(0);
    // Bits that have left the front: every absolute cursor subtracts `trimmed`.
    p.trimmed += p.bits.length;
    p.bits.length = 0;
  }

  /** Phase 3 reception state. Survives _resetRx until Phase 3 genuinely ends. */
  _newP3() {
    return {
      runKind: null, runLen: 0, lastRot: -1, runFirstRot: -1, inS: false,
      sCount: 0, sbarCount: 0,
      reflect: false, parityKnown: false,
      dec: new P3.JDecoder(), des3: new Array(23).fill(0), bits: [],
      // Bits dropped off the front, by the cap or a consumer.
      trimmed: 0,
    };
  }

  /** The echo canceller and the receiver's idling through our training: on, as a real modem's. Off for negative controls. */
  setEchoCanceller(on) { this._ecOn = !!on; }

  /** V.8 ran, so no answer tone of ours: a second one trips the peer's acquisition after CJ. */
  setV8Complete(done) {
    if (!done) return;
    this._connectQ = this._connectQ.filter(step => step.kind !== 'tone');
  }

  /**
   * §11.2's two parts are named by the tone each sends, not by the role: V.90 (§9.2)
   * gives its analogue modem, the caller, the answer modem's part. `peerInfo0/1` are
   * what this modem receives (V.90's differ: a wrong spec passes its CRC with wrong values).
   */
  _defaultPhase2Profile(part) {
    const toneA = (part || (this.role === 'answer' ? 'toneA' : 'toneB')) === 'toneA';
    return {
      part: toneA ? 'toneA' : 'toneB',
      info0: () => this._info0Bits(),
      info1: () => (toneA ? this._info1aBits() : this._info1cBits()),
      peerInfo0: P2.INFO0,
      peerInfo1: toneA ? P2.INFO1C : P2.INFO1A,
      settle: null,
    };
  }

  /** §9.2/V.90's Phase 2 on §11.2's machine. Before the first generateAudio(). */
  setPhase2Profile(profile) {
    // The part first: the defaults depend on it.
    this._p2Profile = { ...this._defaultPhase2Profile(profile.part), ...profile };
    this._v90Up = true;                // V.90's upstream: one rate, its own MP's
    this._p2 = this._newP2();
    this._noRetrain = true;            // V.90's retrain is §9's, not §11.5
  }

  /** Our INFO0 for V90.js: Table 7/V.90's first fourteen fields are Table 14/V.34's. */
  phase2Info0Bits() { return this._info0Bits(); }

  /** Whether §11.2 (or §9.2/V.90 on this machine) has finished. */
  get phase2Complete() { return !!(this._p2 && this._p2.settled); }

  /** Begun and not settled. Not !phase2Complete: one never started has not completed either. */
  get phase2Active() { return !!(this._p2Started && this._p2 && !this._p2.settled); }

  /** Data crossing the line: false from a retrain's start to the far end's B1 (V.42 suspends its timers). */
  get carrying() { return this._ready && !this._retraining; }

  /** A retrain from data mode (§11.5.1.1, §11.5.2.1); false outside it or with V.90's Phase 2. */
  retrain() {
    if (!this._ready || this._retraining || this._noRetrain) return false;
    this._beginRetrain('asked');
    return true;
  }

  /** A renegotiation (§11.6.1.1) to receive at most `maxBps` and what our receiver holds. */
  renegotiate(maxBps) {
    if (!this._ready || this._retraining || this._noRetrain) return false;
    // A rate asked for is both ways; our own step down is only what we receive.
    this._beginReneg(true, maxBps);
    this._mpTxCap = maxBps || null;
    this._renegTx();
    return true;
  }

  /** The fastest rate the data-mode error leaves room for, within `margin` of the bound. */
  _dataCap(margin = 1) {
    const cur = this._rxD;
    const eps = 2 * (this._rxErrSlow || 0) / (cur.meanE || 1);
    const rates = ladder().filter((r) => r <= this._configuredRate);
    let best = rates[0];
    for (const r of rates) if (eps * dataCfg(r).meanE <= RATE_SIGMA2_MAX * margin) best = r;
    return best;
  }

  /**
   * §11.6: S, S̄, TRN, MP, MP′, E in the 4-point form, no Phase 2 or PP: the initiator
   * at once (§11.6.1.1.1), the responder on its S-to-S̄ (§11.6.1.2.2).
   */
  _beginReneg(initiating, maxBps) {
    this.renegotiations = (this.renegotiations || 0) + 1;
    this._reneg = { initiating, txStarted: false, rxStarted: false, at: this._ecRx };
    this._retraining = true;
    this.emit('retrain', { why: initiating ? 'renegotiate' : 'far end renegotiates' });
    // V.90's upstream rate is its digital modem's MP's (V90._rateUp), not this end's. A
    // responder already past its rate's bound steps down as its own step down would.
    const down = !this._renegInData && !initiating && !maxBps && this._rxD && this._dataCap() < this._rxD.bitRate;
    if (!this._renegInData) this._mpCap = Math.min(this._dataCap(down ? RX_DOWN_MARGIN : 1), maxBps || this._configuredRate);
    this._mpTxCap = null;
    this._mpBitsTx = null; this._mppBitsTx = null;
    this.peerMP = null; this.peerMPPrime = null; this._peerE = false; this._mpScan = 0;
    this._rate = this._configuredRate;
    return !!down;
  }

  /** Our S, S̄, TRN, MP inside the data burst: carrier and symbol clock carry on. */
  _renegTx() {
    this._reneg.txStarted = true;
    if (this.txFrame && this.txFrame.length === 10) {
      let by = 0;
      for (let k = 0; k < 8; k++) by |= this.txFrame[1 + k] << k;
      this.txByteQ.unshift(by);
    }
    this.txFrame = null; this.txWarmup = 0;
    this._p3 = {
      enc: null, stage: 'p4-trn', bits: null, bitPos: 0, reps: 0, count: 0, done: false,
      run: [...P3.buildS(), ...P3.buildSbar()], jStart: null, mpReps: 0, reneg: true,
    };
    this._p3HeadRemaining = 0;
    this._p3Active = true;
  }

  /** The far end's S in data mode, taken as Phase 4's burst on the equaliser we have. */
  _renegRx() {
    this._reneg.rxStarted = true;
    this._ppTaps = Float64Array.from(this._eq.w);
    this.p3 = this._newP3();
    this.p3.ppSolved = true;           // no PP in §11.6
    // The samples from before S become a new burst's.
    const k0 = Math.max(this.rxBase, Math.floor(this._symPos(this.base, this.symIdx - RN_REWIND)) - Math.ceil(SPAN * SPS / 2));
    const off = k0 - this.rxBase, n = this.rxLen - off;
    const raw = this.rx.slice(off, off + n);
    this.rxOn = false; this.rxLow = 0;
    this._resetRx();
    while (this.rxCap < n + 1) this._growRx();
    for (let L = 0; L < n; L++) {
      const ci = carIdx(L), x = raw[L];
      this.rx[L] = x; this.rxI[L] = x * CAR_COS[ci] * 2; this.rxQ[L] = -x * CAR_SIN[ci] * 2;
    }
    this.rxLen = n;
    this.rxOn = true;
  }

  /**
   * §11.5: 70 ms of silence, our tone, then Phase 2 from §11.2.1.1.3 / §11.2.1.2.3
   * with the INFO0s kept. Everything after is learnt again; bytes written wait.
   */
  _beginRetrain(why) {
    this.retrains = (this.retrains || 0) + 1;
    // A start-up that reached Phase 4, or got no J for its Phase 3, and failed steps the
    // next down a symbol rate (a Conexant read 33 600's as 4800, then ran 31 200 at 3200);
    // so does a data mode with our transmit far under our receive. Not V.90's upstream.
    const lopsided = this._ready && this.txBps && this.txBps < TX_LOPSIDED * this.rxBps;
    if ((!this._ready || lopsided) && (this._p4Reached || this._p3Failed) && !this._v90Up) this._lowerSymCeil();
    this._p4Reached = false; this._p3Failed = false;
    this._txEmph = null;              // the next Phase 2's INFO1 sets it again
    this._peerTx = null;              // a start-up's MP sets this transmitter afresh
    this._retraining = true;
    this._reneg = null;
    this.emit('retrain', { why });
    // A byte part-sent is sent again; one already on the wire is the far end's to lose.
    if (this.txFrame && this.txFrame.length === 10) {
      let by = 0;
      for (let k = 0; k < 8; k++) by |= this.txFrame[1 + k] << k;
      this.txByteQ.unshift(by);
    }
    this.txState = 'idle';
    this._resetTxBurst();
    this._idleSamples = 0;
    this._connectQ = this._buildConnectScript(this.role).filter((st) => st.kind !== 'tone');
    this._p2Retrain = true;
    const was = this._p2;
    this._p2 = this._newP2();
    this._p2.peerInfo0 = was && was.peerInfo0;
    this._p2Started = false;
    this._rtw = null;
    this._resetP3();
  }

  /** Phases 3 and 4 are received afresh: a new S, a new PP solve, a new MP. */
  _resetP3() {
    this.p3 = this._newP3();
    this._peerJ = 0; this._peerE = false; this._sGateTimedOut = false;
    this.peerMP = null; this.peerMPPrime = null; this._mpScan = 0;
    this._mpCap = null; this._mpBitsTx = null; this._mppBitsTx = null;
    this._ppTaps = null; this._ppFit = null; this._trkS = null;
    this.rxOn = false; this.rxLow = 0;
    this._resetRx();
    this._eqMeasured = null;
    // The canceller relearns on the new Phase 3, tagged as the first was.
    this._ec.reset();
    this._ecTagged = false;
    this._ecSpan = { start: null, trnStart: null, searchFrom: null, trnEnd: null, end: null };
    this._ecState = 'before';
  }

  /**
   * A start-up bound expired: §11.3.2 / §11.4.2 retrain, on the next block. Only after
   * Phase 2 and at most START_RETRAINS in a row; else (and under V.90) go on.
   */
  _startupTimeout(what) {
    if (this._pendingRetrain) return true;
    (this.startupTimeouts = this.startupTimeouts || []).push(what);
    if (this._noRetrain && this._onStartupTimeout) return this._onStartupTimeout(what);
    if (this._noRetrain || !(this._p2 && this._p2.peerInfo0) || (this._startupRetrains || 0) >= START_RETRAINS) return false;
    if (!this._pendingRetrain) { this._startupRetrains = (this._startupRetrains || 0) + 1; this._pendingRetrain = `no ${what}`; }
    return true;
  }

  _lowerSymCeil() {
    const lower = Object.values(CONFIGS).map((c) => c.sRate).filter((r) => r < CFG.sRate).sort((a, b) => b - a)[0];
    if (lower) { this._symCeil = Math.min(this._symCeil, lower); (this.symbolRateFallbacks = this.symbolRateFallbacks || []).push(CFG.sRate); }
  }

  /** §11.3.2.2.1 / §11.3.2.2.2: the answer modem's Phase 3 bounds go back to INFO1c, at most START_RETRAINS a call. */
  _p3Recover(what) {
    if (this._pendingMarks) return true;
    const done = this.p3Recoveries ? this.p3Recoveries.length : 0;
    if (this.role !== 'answer' || this._ready || this._noRetrain || this._phase2Only || this._v90Lead ||
        !(this._p2 && this._p2.peerInfo1) || done >= START_RETRAINS) return false;
    (this.startupTimeouts = this.startupTimeouts || []).push(what);
    this._pendingMarks = what;
    return true;
  }

  /** 70 ms of silence, INFOMARKSa until INFO1c (or tone B), INFO1a a symbol rate lower, Phase 3 again. */
  _beginMarks(why) {
    (this.p3Recoveries = this.p3Recoveries || []).push(why);
    this._lowerSymCeil();
    this._p4Reached = false; this._p3Failed = false;
    this._txEmph = null; this._peerTx = null;
    this.txState = 'idle';
    this._resetTxBurst();
    this._idleSamples = 0;
    this._connectQ = this._buildConnectScript(this.role).filter((st) => st.kind !== 'tone');
    this._p2Marks = true;
    // Phase 2's measurements stand; its receiver listens again, for INFO1c or tone B.
    Object.assign(this._p2, { settled: false, peerInfo1: null, info1Repeats: 0, peerMarks: false,
      haveRef: false, pend: null, toneOn: false, lowRuns: 0, chosenRate: null });
    for (const q of this._p2.info) { q.bits.length = 0; q.haveRef = false; q.low = 0; q.ones = 0; }
    this._p2Started = false;
    this._resetP3();
  }

  /** The far end's retrain tone, held RT_HELD (§11.5.1.2, §11.5.2.2), sample by sample. */
  _retrainWatch(x) {
    if (!this._rtw) this._rtw = retrainWatch(this.role === 'answer' ? P2.TONE_B_HZ : P2.TONE_A_HZ);
    return this._rtw(x);
  }

  /** The signal now being sent, by the clauses' names; read-only, for the UI. */
  describe() {
    if (this._p3Active) {
      const st = this._p3 && this._p3.stage;
      // The fixed Phase 3 head shares the queue with the tail: its depth tells them
      // apart. Reported as TRN.
      if (this.txSyms.length >= this._p3HeadRemaining && this._p3HeadRemaining > 0) {
        return { phase: 3, signal: 'TRN' };
      }
      if (!st) return { phase: 3, signal: 'TRN' };
      return { phase: st.startsWith('p4-') ? 4 : 3, signal: st };
    }
    if (this.txMode === 'phase2') {
      const step = this._p2 && this._p2.steps && this._p2.steps[this._p2.step];
      return { phase: 2, signal: step ? step.name : null };
    }
    if (this.txMode === 'tone') return { phase: 1, signal: 'ANS' };
    // Not data: only the handshake knows the call is up.
    return null;
  }

  /** V.8's post-CJ silence, in ms, when the line is ours from CJ (§11.2.1.1.1, §11.2.1.2.1). */
  setLeadSilence(ms) { this._leadSilence = Math.round(ms * SR / 1000); }

  /** Whether a Phase 2 runs (off: start at Phase 3). Rebuilds the connect script. */
  setPhase2Enabled(on) {
    this._phase2Enabled = !!on;
    if (!on) this._noRetrain = true;
    const hadTone = this._connectQ.some((s) => s.kind === 'tone');
    this._connectQ = this._buildConnectScript(this.role);
    if (!hadTone) this._connectQ = this._connectQ.filter((s) => s.kind !== 'tone');
  }

  /** Scramblers by name: V.90 assigns them by modem type (§5.3, §6.5), not role. */
  setScramblers(tx, rx) {
    const TAP = { GPC: 17, GPA: 4 };   // x⁻¹⁸ and x⁻⁵, each with x⁻²³
    if (!(tx in TAP) || !(rx in TAP)) throw new Error(`setScramblers: ${tx}/${rx}`);
    this._txTap = TAP[tx];
    this._rxTap = TAP[rx];
  }

  /** Transmit Phase 2 and then nothing (V.90's digital modem). */
  setPhase2Only(on) {
    this._phase2Only = !!on;
    const hadTone = this._connectQ.some((s) => s.kind === 'tone');
    this._connectQ = this._buildConnectScript(this.role);
    if (!hadTone) this._connectQ = this._connectQ.filter((s) => s.kind !== 'tone');
  }

  /** §9.3.2.1/V.90: the analogue modem takes the answer modem's Phase 3 lead. */
  setPhase3Lead(lead) {
    this._v90Lead = !!lead;
    const hadTone = this._connectQ.some((s) => s.kind === 'tone');
    this._connectQ = this._buildConnectScript(this.role);
    if (!hadTone) this._connectQ = this._connectQ.filter((s) => s.kind !== 'tone');
  }

  get carrierDetected() { return this.rxOn || this.acq; }
  get bps() { return this._rate; }

  /** V.42's synchronous bit stream in place of start-stop characters; null puts them back. */
  setBitLink(link) { this._link = link || null; }

  write(bytes) { for (const by of bytes) this.txByteQ.push(by & 0xff); }

  /** Payload bytes still queued for transmission. Transport flow control. */
  get txPending() { return this.txByteQ.length; }

  _scramble(bit) { const r = this.scr; const out = bit ^ r[this._txTap] ^ r[22]; r.unshift(out); r.pop(); return out; }

  /** Clause 7's scrambler again, on Phase 3's own register. */
  _scramble3(bit) { const r = this.scr3; const out = bit ^ r[this._txTap] ^ r[22]; r.unshift(out); r.pop(); return out; }

  // ─── TX ────────────────────────────────────────────────────────────────────
  _resetTxBurst() {
    this.txSyms = [];
    this.txSymBase = 0;
    this.txMode = 'qam';
    this.txN = 0;
    this.txFrame = null;
    this.txFramePos = 0;
    this.txWarmup = 0;
    this.txEndSample = -1;
    this.txContinuous = false;
    this._p3Active = false;   // Phase 3's tail is driving the continuous path
    this.txFrameIdx = 0;      // mapping-frame counter for §8.2 switching, i = 0 at B1
  }

  /**
   * §11.3/§11.4: the answer modem leads Phase 3 (§11.3.1.2.1), repeats J until the call
   * modem's S-to-S̄, then sends Phase 4 on its J (§11.4.1.2.1). The call modem is
   * silent until J (`gate: 'j'`, §11.3.1.1.3) and runs on into Phase 4 (§11.4.1.1).
   * Every gate is the receiver's.
   */
  _buildConnectScript(role) {
    const p2 = this._phase2Enabled === false ? [] : [{ kind: 'phase2', gap: 0 }];
    // V.90's digital modem stops after §9.2: its Phase 3 is V90.js's; its receiver goes on.
    if (this._phase2Only) {
      return role === 'answer' ? [{ kind: 'tone', gap: 0 }, ...p2] : [...p2];
    }
    // V.90's analogue modem: the answer modem's Phase 3 lead, then §9.4.2's Phase 4.
    if (this._v90Lead) {
      return [...p2, { kind: 'phase3', gap: ANS_PHASE3_SILENCE }];
    }
    if (role === 'answer') {
      return [
        { kind: 'tone',   gap: 0 },
        ...p2,
        { kind: 'phase3', gap: ANS_PHASE3_SILENCE },
        { kind: 'phase4', gap: 0, gate: 'j' },
      ];
    }
    return [
      ...p2,
      { kind: 'phase3', gap: 0, gate: 'j' },
    ];
  }

  /**
   * Phase 3 in §11.3's order: S, S̄, [MD, S, S̄], PP, TRN, J × n, J′ (§11.4.1.1.1).
   * `scr3` is its own register, zeroed before TRN (§10.1.3.8).
   */
  _buildPhase3() {
    if (this._txEmph) this._txEmph.armed = true;
    // Tagged for the canceller on the first plain-V.34 Phase 3: 1 for S, S̄, MD; 2 for PP, TRN.
    const ecTag = !this._ecTagged && !this._v90Lead && !this._p3Tail;
    this._ecTagged = true;
    let tag = ecTag ? 1 : 0;
    const push = (syms, g) => { for (const p of syms) this.txSyms.push(tag ? { i: p.i * g, q: p.q * g, cond: tag } : { i: p.i * g, q: p.q * g }); };
    // The fixed head's length, for describe().
    const headStart = this.txSyms.length;

    // §11.3.1.2.1 / §11.3.1.1.3 — S for 128T then S̄ for 16T.
    push(P3.buildS(), this._g.s);
    push(P3.buildSbar(), this._g.s);

    // §11.3.1.1.4 / §11.3.1.2.1: MD then S and S̄ again (MD_SYMBOLS is 0).
    if (this._mdSymbols > 0) {
      push(this._buildMD(this._mdSymbols), this._g.s);
      push(P3.buildS(), this._g.s);
      push(P3.buildSbar(), this._g.s);
    }

    // §11.3.1.1.5 / §11.3.1.2.2: PP, eq. (10-1). Only the answer modem's canceller
    // trains on it: the call modem's PP starts under the far end's J.
    if (ecTag && this.role === 'answer') tag = 2;
    push(P3.buildPP(), this._g.pp);
    if (ecTag) tag = 3;

    // §11.3.1.1.6 / §11.3.1.2.3 — TRN, four constellation points, ≥ 512T.
    this.scr3.fill(0);                                   // §10.1.3.8
    let lastTrn = null;
    const trnLen = (this._v90Lead || this._p3Tail) ? TRN_SYMBOLS : Math.max(TRN_SYMBOLS, Math.round(TRN_S * BAUD));
    this._ecTrnSymbols = trnLen;
    for (let n = 0; n < trnLen; n++) {
      lastTrn = P3.trnSymbol(() => this._scramble3(1));
      this.txSyms.push(tag ? { i: lastTrn.i * this._g.s, q: lastTrn.q * this._g.s, cond: tag } : { i: lastTrn.i * this._g.s, q: lastTrn.q * this._g.s });
    }

    // The tail's length is a signal (§11.3.1.2.4's J, §9.3.2.4's Ja): _p3Next().
    // §10.1.3.3: the differential encoder starts from TRN's last symbol.
    this._p3 = {
      enc: new P3.JEncoder(P3.rotationOf(lastTrn)),
      stage: this._p3Tail ? this._p3Tail.first : (this.role === 'answer' ? 'j-answer' : 'j'),
      bits: null, bitPos: 0, reps: 0, count: 0, done: false,
      jStart: null, mpReps: 0,
    };
    this._p3HeadRemaining = this.txSyms.length - headStart;
  }

  /**
   * One symbol of Phase 3's signal-gated tail, or null when it is done. V.90's analogue
   * modem replaces the J stages (setPhase3Tail) on the same encoder and scrambler
   * (§8.3.1, §8.3.5).
   */
  _p3Next() {
    const p3 = this._p3;
    if (!p3 || p3.done) return null;
    const t = this._p3Tail;

    for (;;) {
      // Two bits per 2D symbol, I1 first (§10.1.3.3).
      if (p3.bits && p3.bitPos < p3.bits.length) {
        const i1 = this._scramble3(p3.bits[p3.bitPos]);           // first in time
        const i2 = this._scramble3(p3.bits[p3.bitPos + 1]);
        if (p3.size16) {
          // §10.1.3.9's 16-point form: 2·Q2n + Q1n picks the point, In rotates it.
          const q1 = this._scramble3(p3.bits[p3.bitPos + 2]);
          const q2 = this._scramble3(p3.bits[p3.bitPos + 3]);
          p3.bitPos += 4;
          p3.z = (p3.z + ((i2 << 1) | i1)) & 3;
          const p = P3.rotCW(V34Phase4.MP16_POINTS[(q2 << 1) | q1], p3.z);
          return { i: p.i * this._g.p16, q: p.q * this._g.p16 };
        }
        p3.bitPos += 2;
        const p = p3.enc.symbol(i1, i2);
        return { i: p.i * this._g.s, q: p.q * this._g.s };
      }
      // A stage emitting a fixed run of symbols (S, S̄, one SCR symbol) counts down.
      if (p3.run && p3.count < p3.run.length) {
        const p = p3.run[p3.count++];
        return { i: p.i * this._g.s, q: p.q * this._g.s };
      }
      // Cleared before advancing: a stage that re-arms the same bits must restart.
      p3.bits = null; p3.bitPos = 0; p3.run = null; p3.count = 0;
      const next = this._p3Advance(p3, t);
      if (next === ENTER_DATA) { p3.done = true; return ENTER_DATA; }
      if (!next) { p3.done = true; return null; }
    }
  }

  /** The tail's transitions; false when over. Each gate is a clause's signal, with its deadline behind it. */
  _p3Advance(p3, t) {
    switch (p3.stage) {
      // ── Plain V.34, answer modem: §11.3.1.2.4, J until the S-to-S̄ transition, then silence.
      case 'j-answer': {
        // Diagnostics (answer.js): J ended on the far S, or after a fixed time.
        const nat = config.modem && config.modem.native;
        const heard = this.p3.sbarCount >= 1 || (!!(nat && nat.v34JStopOnS) && this.p3.sCount >= 1);
        const capped = !!(nat && nat.v34JCapMs > 0) && p3.reps * (P3.J_BITS / 2) >= nat.v34JCapMs * BAUD / 1000;
        if (p3.reps >= P4_SEQ_MIN_REPS && (heard || capped || p3.reps >= this._jCap())) {
          if (!heard && !capped) this._p3Recover('S-to-S̄');               // §11.3.2.2.1
          return false;
        }
        p3.reps++; p3.bits = P3.jPattern(4); return true;
      }

      // ── Plain V.34, call modem: §11.3.1.1.7, J until the answer modem's Phase 4 S
      // and S̄ (its second S-to-S̄), then J′ and TRN (§11.4.1.1.1).
      case 'j':
        if (p3.reps >= P4_SEQ_MIN_REPS &&
            (this.p3.sbarCount > this._ppSbar() || p3.reps >= this._jCap())) {
          // §11.4.2.1.1: no S-to-S̄ within 600 ms plus a round trip is a retrain.
          if (this.p3.sbarCount <= this._ppSbar() && this._startupTimeout('Phase 4 S')) { p3.reps++; p3.bits = P3.jPattern(4); return true; }
          p3.stage = 'jprime'; return true;
        }
        p3.reps++; p3.bits = P3.jPattern(4); return true;
      case 'jprime':
        p3.bits = P3.jPrimePattern(); p3.stage = 'p4-trn'; return true;

      // ── Phase 4 (§11.4) on §10.1.3.9's modulation. The encoder restarts from TRN's
      // last symbol; the size is the far end's J's request (§10.1.3.8); the scrambler
      // is zeroed before TRN.
      case 'p4-trn': {
        if (!p3.reneg) this._p4Reached = true;
        // §11.6: "all sent using a 4-point constellation during rate renegotiation".
        p3.size16 = this._peerJ === 16 && !p3.reneg;
        this.scr3.fill(0);
        // A whole number of 2D symbol pairs, as §10.1.3.8 builds TRN.
        const trnLen = (p3.reneg || this._v90Lead || this._p3Tail) ? P4_TRN_SYMBOLS : Math.max(P4_TRN_SYMBOLS, 2 * Math.round(TRN_S * BAUD / 2));
        const syms = new Array(trnLen);
        if (p3.size16) {
          // 16-point TRN is not differentially encoded; MP's encoder starts from the final In.
          const k = this._g.p16 / this._g.s;      // _p3Next scales a run by this._g.s
          let lastI = 0;
          for (let n = 0; n < trnLen; n++) {
            const i1 = this._scramble3(1), i2 = this._scramble3(1);
            const q1 = this._scramble3(1), q2 = this._scramble3(1);
            lastI = (i2 << 1) | i1;
            const pt = P3.rotCW(V34Phase4.MP16_POINTS[(q2 << 1) | q1], lastI);
            syms[n] = { i: pt.i * k, q: pt.q * k };
          }
          p3.z = lastI;
        } else {
          let last = null;
          for (let n = 0; n < trnLen; n++) syms[n] = last = P3.trnSymbol(() => this._scramble3(1));
          p3.enc = new P3.JEncoder(P3.rotationOf(last));
        }
        p3.run = syms;
        p3.stage = 'p4-mp';
        p3.mpReps = 0;
        return true;
      }
      // §11.4.1.1.2–.3 / §11.4.1.2.2–.3: MP until the far MP, MP′ until its MP′ or E,
      // then one E, B1 and data (§11.4.1.1.4).
      case 'p4-mp':
        if (p3.mpReps >= P4_SEQ_MIN_REPS && (this.peerMP || p3.mpReps >= this._p4Cap(this._mpBits(false).length))) {
          // §11.4.2.1.2 / §11.4.2.2.2: no MP, so no E, within the bound is a retrain.
          if (!this.peerMP && this._startupTimeout('MP')) { p3.mpReps++; p3.bits = this._mpBits(false).slice(); return true; }
          p3.stage = 'p4-mpprime'; p3.mpReps = 0; return true;
        }
        p3.mpReps++; p3.bits = this._mpBits(false).slice(); return true;
      case 'p4-mpprime':
        if (p3.mpReps >= P4_SEQ_MIN_REPS &&
            (this.peerMPPrime || this._peerE || p3.mpReps >= this._p4Cap(this._mpBits(true).length))) {
          if (!(this.peerMPPrime || this._peerE) && this._startupTimeout('E')) { p3.mpReps++; p3.bits = this._mpBits(true).slice(); return true; }
          p3.stage = 'p4-e'; return true;
        }
        p3.mpReps++; p3.bits = this._mpBits(true).slice(); return true;
      case 'p4-e':
        p3.bits = V34Phase4.eBits(); p3.stage = 'b1'; return true;
      case 'b1':
        return ENTER_DATA;

      // ── V.90 analogue modem, §9.4.2: CP on §10.1.3.9's chain (§8.5.2). CPt until the
      // R-to-R̄i transition, a polarity change (§8.6.4's NOTE).
      case 'p4-cpt':
        if (this._p4.rbarSeen()) { p3.stage = 'p4-cp'; p3.mpReps = 0; return true; }
        p3.bits = this._p4.cptBits(); return true;
      // §9.4.2.3–.4: CP after the far MP, CP′ until MP′ or Ed, then E (§8.5.3).
      case 'p4-cp':
        if (p3.mpReps >= P4_SEQ_MIN_REPS &&
            (this._p4.mpSeen() || p3.mpReps >= P4_MP_MAX_REPS)) {
          p3.stage = 'p4-cpprime'; p3.mpReps = 0; return true;
        }
        p3.mpReps++; p3.bits = this._p4.cpBits(false); return true;
      case 'p4-cpprime':
        if (p3.mpReps >= P4_SEQ_MIN_REPS &&
            (this._p4.mpDone() || p3.mpReps >= P4_MP_MAX_REPS)) { p3.stage = 'p4-e'; return true; }
        p3.mpReps++; p3.bits = this._p4.cpBits(true); return true;

      // ── V.90 analogue modem (§9.3.2): Ja (§8.3.1) until the Sd-to-S̄d transition (§9.3.2.4).
      case 'ja':
        if (t.sbarD()) { p3.stage = 'ja-silence'; return true; }
        p3.bits = t.jaBits; return true;

      // §9.3.2.4: silence. The burst ends; the owner restarts at 's-hold' once Jd is in.
      case 'ja-silence':
        return false;

      // §9.3.2.7: S until J′d.
      case 's-hold':
        if (t.jprimeD()) { p3.stage = 'sbar-after-jprime'; return true; }
        p3.run = P3.buildS(P3.S_SYMBOLS); return true;

      // §9.3.2.8: S̄ for 16T, then DIL (or Phase 4).
      case 'sbar-after-jprime':
        p3.run = P3.buildSbar();
        p3.stage = t.dilRequested ? 'scr' : 'end';
        return true;

      // §9.3.2.9: SCR during DIL, as §8.3.1's NOTE recommends (line energy).
      case 'scr':
        if (t.dilDone()) { p3.stage = 's-terminate'; return true; }
        p3.run = [P3.scrSymbol((b) => this._scramble3(b), p3.enc)];
        return true;

      // §9.3.2.10: S 128T and S̄ 16T: enough DIL received.
      case 's-terminate':
        p3.run = P3.buildS(); p3.stage = 'sbar-terminate'; return true;
      // §9.4.2.1: Phase 4 follows directly, CP's encoder carrying on (as §8.3.5 for SCR).
      case 'sbar-terminate':
        p3.run = P3.buildSbar(); p3.stage = this._p4 ? 'p4-cpt' : 'end'; return true;

      default:
        return false;
    }
  }

  /** The round trip Phase 2 measured, in seconds; 0 before it has. */
  _rtdS() { return (this.rtdSamples || 0) / SR; }

  /** J repetitions that fit in §11.4.2.1.1's deadline: 600 ms plus a round trip. */
  _jCap() { return Math.ceil((J_DEADLINE_S + this._rtdS()) * BAUD / (P3.J_BITS / 2)); }

  /** Repetitions of a `bits`-long Phase 4 sequence inside §11.4.2's deadline for E. */
  _p4Cap(bits) {
    const perSym = this._p3 && this._p3.size16 ? 4 : 2;
    return Math.ceil((P4_DEADLINE_S + 3 * this._rtdS()) * BAUD / (bits / perSym));
  }

  /** V.90's analogue Phase 3 tail (§8.3.1, §9.3.2.7–.10); `first` is a restarted burst's stage. */
  setPhase3Tail(tail) {
    this._p3Tail = tail;
    if (!tail || !tail.resumeAt) return;
    // §9.3.2.4's silence divides the connect script: Ja's burst, then §9.3.2.7's.
    this._p3Resume = tail.resumeAt;
    const at = this._connectQ.findIndex((s) => s.kind === 'phase3');
    if (at < 0) return;
    this._connectQ.splice(at + 1, 0, { kind: 'phase3-resume', gap: 0, gate: 'jd' });
  }

  /** V.90's analogue Phase 4 (§9.4.2) on the same machine (§8.5.2); silences our MP hunt. */
  setPhase4(spec) { this._p4 = spec; }

  /** V.90's digital modem (§9.6.1.2.1): watch data mode for S and read CP; §9's retrain, not §11.5's. */
  setRenegInData(on) { this._renegInData = !!on; }

  /** V.90's analogue renegotiation (§9.6.2): S, S̄ in the burst, then CP, CP′, E, B1. */
  sendRenegV90() {
    if (this.txFrame && this.txFrame.length === 10) {
      let by = 0;
      for (let k = 0; k < 8; k++) by |= this.txFrame[1 + k] << k;
      this.txByteQ.unshift(by);
    }
    this.txFrame = null; this.txWarmup = 0;
    // No TRN before CP here: its encoder starts from the last S̄ symbol.
    const sbar = P3.buildSbar();
    this._p3 = {
      enc: new P3.JEncoder(P3.rotationOf(sbar[sbar.length - 1])), stage: 'p4-cp', bits: null, bitPos: 0,
      reps: 0, count: 0, done: false, run: [...P3.buildS(), ...sbar], jStart: null, mpReps: 0, reneg: true,
    };
    this._p3HeadRemaining = 0;
    this._p3Active = true;
  }

  /** §10.1.3.5's MD: content ours (scrambled ones, mapped as TRN), only its length on the wire. */
  _buildMD(count) {
    const out = new Array(count);
    for (let n = 0; n < count; n++) out[n] = P3.trnSymbol(() => this._scramble3(1));
    return out;
  }


  // ─── Phase 2 (§11.2) ───────────────────────────────────────────────────────
  /**
   * §11.2.1's procedure as steps, each ending on a duration, a signal or both; read
   * from the clauses, not Figure 16. L2 ends on the peer's tone rather than "the local
   * echo of L2", which a 4-wire link has none of. Each waiting step carries §11.2.2's
   * bound and action (`recover`, `interrupt`); recovery-only steps sit at the end,
   * reached by `goto`.
   */
  _buildPhase2() {
    const p2 = this._p2;
    // Our reversals, timed, for §11.2.1.1.4 / §11.2.1.2.4's round trip.
    const rev = () => { p2.txPhase += Math.PI; p2.txRevAt.push(p2.tn); };
    // A tone, not a carrier: INFO is a flipping carrier, and advancing on presence
    // once left §11.2.1.2.3 mid-INFO0 into an unbounded wait at the peer.
    const toneSeen = () => p2.toneOn && !p2.modulated;
    const lostInfo0 = (past) => !p2.peerInfo0 && toneSeen() && past >= P2_INFO0_LEN;
    const staleInfo0 = () => p2.info0Repeats > 0 && p2.peerInfo0 && !p2.peerInfo0.ackInfo0;
    // Both clauses' exit, tested at a sequence boundary: INFO0 with bit 28, or INFO0 and the tone.
    const info0Done = () => !!p2.peerInfo0 && (!!p2.peerInfo0.ackInfo0 || toneSeen());
    const prof = this._p2Profile;
    if (prof.part === 'toneA') {
      return [
        { name: 'silence', emit: 'silence', dur: P2_SILENCE },
        { id: 'INFO0a', name: 'INFO0a', emit: 'info', bits: () => prof.info0() },
        // §11.2.1.2.3: tone B detected and tone A sent at least 50 ms.
        { id: 'A', name: 'A', emit: 'tone', min: P2_TONE_MIN, until: () => p2.peerInfo0 && toneSeen(),
          interrupt: (past) => (lostInfo0(past) || staleInfo0()) ? { goto: 'INFO0a×' } : null },
        // §11.2.1.2.4: RTDEa is reversal sent to reversal received, less 40 ms.
        // §11.2.2.2.2 returns to §11.2.1.2.3 and a fresh reversal (`resetRev`).
        { id: 'Ā', name: 'Ā', emit: 'tone', onEnter: rev, countRev: true, until: () => p2.peerRev >= 1,
          bound: () => P2_BOUND_REV2,                                  // §11.2.2.2.2
          recover: () => ({ goto: 'A', resetRev: true }),
          interrupt: (past) => (lostInfo0(past) || staleInfo0())
            ? { goto: 'INFO0a×', resetRev: true } : null,              // §11.2.2.2.1
          onExit: () => { p2.rtd = Math.max(0, (p2.revAt[0] - p2.txRevAt[0]) - P2_TURNAROUND); } },
        // §11.2.1.2.5: 40 ms after the peer's reversal, then 10 ms.
        { name: 'A(40)', emit: 'tone', durFrom: () => p2.revAt[p2.revAt.length - 1] },
        { name: 'Ā(10)', emit: 'tone', onEnter: rev, dur: P2_AFTER_REVERSAL },
        { name: 'L1', emit: 'probe', level: P2.LEVEL.L1, dur: P2_L1 },
        // §11.2.2.2.3: L2 stops at 550 ms, the wait goes on to 600 ms plus a round trip.
        { name: 'L2', emit: 'probe', level: P2.LEVEL.L2, dur: P2_L2, until: () => toneSeen(),
          emitMax: P2_L2_MAX, bound: () => P2_BOUND_L2_ANS + p2.rtd,
          recover: () => ({ goto: 'A', resetRev: true }) },
        // §11.2.1.2.6 — tone A for 50 ms, a reversal, 10 ms more, then silence.
        { name: 'A(50)', emit: 'tone', dur: P2_TONE_MIN },
        { name: 'Ā(10)', emit: 'tone', onEnter: rev, dur: P2_AFTER_REVERSAL },
        // Unbounded in the clauses; §11.2.2.2.2's 2000 ms.
        { name: 'wait B̄', emit: 'silence', countRev: true, until: () => p2.peerRev >= 2,
          bound: () => P2_BOUND_REV2 },
        // §11.2.1.2.7/.8 — receive L1 and L2, then tone A until INFO1c arrives.
        { name: 'rx L1/L2', emit: 'silence', dur: P2_L1, until: () => p2.probeEnded, max: P2_RX_PROBE },
        { name: 'A', emit: 'tone', until: () => p2.peerInfo1,
          bound: () => P2_BOUND_INFO1C + 2 * p2.rtd,                    // §11.2.2.2.4
          // §11.2.2.2.4: INFOMARKSa, which pairs with the call modem's §11.2.2.1.6.
          recover: () => ({ goto: 'INFOMARKSa' }) },
        { id: 'INFO1a', name: 'INFO1a', emit: 'info', bits: () => prof.info1() },
        // ── recovery-only steps ──
        // §11.2.2.2.1: INFO0a back to back, each with bit 28 as it stands.
        { id: 'INFO0a×', name: 'INFO0a×', recovery: true, next: 'A',
        // Entering consumes the request, or the two ends lap 83 ms recoveries.
        onEnter: () => { p2.info0Repeats = 0; },
          emit: 'info', bits: () => prof.info0(), repeatUntil: info0Done },
        // §11.2.2.2.4: INFOMARKSa until INFO1c (→ INFO1a) or tone B (§11.5.2.2's retrain).
        { id: 'INFOMARKSa', name: 'INFOMARKSa', recovery: true, next: 'INFO1a',
          emit: 'info', bits: () => P2.infomarks(P2_MARKS_RUN),
          repeatUntil: () => !!p2.peerInfo1 || toneSeen(),
          // Tone B instead of INFO1c is the call modem retraining (§11.5.2.2).
          interrupt: () => (!p2.peerInfo1 && toneSeen() && this._startupTimeout('INFO1c') ? { stay: true } : null) },
      ];
    }
    return [
      { name: 'silence', emit: 'silence', dur: P2_SILENCE },
      { id: 'INFO0c', name: 'INFO0c', emit: 'info', bits: () => prof.info0() },
      // §11.2.1.1.2/.3: tone B until tone A's reversal (§11.2.2.1.2: no bound); also
      // ends on §11.2.2.1.1, tone A without INFO0a.
      { id: 'B', name: 'B', emit: 'tone', countRev: true, until: () => p2.peerInfo0 && p2.peerRev >= 1,
        interrupt: (past) => (lostInfo0(past) || staleInfo0()) ? { goto: 'INFO0c×' } : null },
      { name: 'B(40)', emit: 'tone', durFrom: () => p2.revAt[p2.revAt.length - 1] },
      { name: 'B̄(10)', emit: 'tone', onEnter: rev, dur: P2_AFTER_REVERSAL },
      // §11.2.1.1.4: RTDEc, our reversal to the peer's second, less 40 ms.
      // §11.2.2.1.3: the detour below, then step B.
      { name: 'wait Ā2', emit: 'silence', countRev: true, until: () => p2.peerRev >= 2,
        bound: () => P2_BOUND_REV2,                                    // §11.2.2.1.3
        recover: () => ({ goto: 'rx A', resetRev: true }),
        onExit: () => { p2.rtd = Math.max(0, (p2.revAt[1] - p2.txRevAt[0]) - P2_TURNAROUND); } },
      { name: 'rx L1/L2', emit: 'silence', dur: P2_L1, until: () => p2.probeEnded, max: P2_RX_PROBE },
      // §11.2.2.1.4: a flat 40 ms (`fullTurnaround`): there is no reversal to time from.
      { name: 'B', emit: 'tone', countRev: true, until: () => p2.peerRev >= 3,
        bound: () => P2_BOUND_REV3 + p2.rtd,                           // §11.2.2.1.4
        recover: () => ({ goto: 'B(40) after L1/L2', fullTurnaround: true }) },
      { id: 'B(40) after L1/L2', name: 'B(40)', emit: 'tone',
        durFrom: () => p2.revAt[p2.revAt.length - 1] },
      { name: 'B̄(10)', emit: 'tone', onEnter: rev, dur: P2_AFTER_REVERSAL },
      { name: 'L1', emit: 'probe', level: P2.LEVEL.L1, dur: P2_L1 },
      // §11.2.2.1.5: no tone A within 650 ms plus a round trip is a retrain (§11.5.1.1).
      { name: 'L2', emit: 'probe', level: P2.LEVEL.L2, dur: P2_L2, until: () => toneSeen(),
        emitMax: P2_L2_MAX, bound: () => P2_BOUND_L2_CALL + p2.rtd,
        recover: () => (this._startupTimeout('tone A after L2') ? { stay: true } : null) },
      { id: 'INFO1c', name: 'INFO1c', emit: 'info', bits: () => prof.info1() },
      // §11.2.2.1.6: on INFOMARKSa, send INFO1c (pairs with §11.2.2.2.4); tone A advances.
      { name: 'wait INFO1a', emit: 'silence', until: () => p2.peerInfo1,
        bound: () => P2_BOUND_INFO1A + p2.rtd,                         // §11.2.2.1.6
        recover: () => (p2.peerMarks ? { goto: 'INFO1c' }
          : this._startupTimeout('INFO1a') ? { stay: true } : null) },
      // ── recovery-only steps ──
      // §11.2.2.1.1: INFO0c repeatedly.
      { id: 'INFO0c×', name: 'INFO0c×', recovery: true, next: 'B',
        // Entering consumes the request, or the two ends lap 83 ms recoveries.
        onEnter: () => { p2.info0Repeats = 0; },
        emit: 'info', bits: () => prof.info0(), repeatUntil: info0Done },
      // §11.2.2.1.3's first half: silence, listening for tone A.
      { id: 'rx A', name: 'rx A', recovery: true, next: 'B',
        emit: 'silence', until: () => toneSeen() },
    ];
  }

  /** The step list; ids are unique (names are not: "B" twice), or a goto cycles. */
  _phase2Steps() {
    const steps = this._buildPhase2();
    const seen = new Set();
    for (const s of steps) {
      if (!s.id) continue;
      if (seen.has(s.id)) throw new Error(`V34 Phase 2: duplicate step id "${s.id}"`);
      seen.add(s.id);
    }
    for (const s of steps) {
      if (s.next && !steps.some((t) => t.id === s.next)) {
        throw new Error(`V34 Phase 2: step "${s.name}" continues at missing "${s.next}"`);
      }
    }
    return steps;
  }

  /** Table 14's INFO0, true to this build: rates V34Mapper has, carriers RF has; bit 28 0 (§11.2.1.1.1). */
  _info0Bits() {
    const have = new Set(Object.values(CONFIGS).map((c) => c.sRate).filter((r) => r <= this._symCeil));
    return P2.buildInfo(P2.INFO0, {
      rate2743: have.has(2743) ? 1 : 0,
      rate2800: have.has(2800) ? 1 : 0,
      rate3429: have.has(3429) ? 1 : 0,
      // RF's carriers: 3200's is the high one (1920 Hz).
      lowCarrier3000: 0, highCarrier3000: 0,     // no 3000 front-end in RF
      lowCarrier3200: (have.has(3200) && !RF[3200].high) ? 1 : 0,
      highCarrier3200: (have.has(3200) && RF[3200].high) ? 1 : 0,
      allow3429: have.has(3429) ? 1 : 0,
      canReducePower: 0,                 // no transmit level control on this link
      maxRateDifference: 0,              // symmetric: both directions run one rate
      cme: 0,
      support1664: 1,                    // V34Mapper's largest config is 1664 points
      txClockSource: 0,                  // internal
      // Bit 28 once the peer's INFO0 is in (§11.2.2.1.6 / §11.2.2.2.4 NOTEs): it ends
      // a §11.2.2.1.1 repetition.
      ackInfo0: this._p2 && this._p2.peerInfo0 ? 1 : 0,
    });
  }

  /** Table 15's INFO1c: each rate projected from what its config achieves (not measured); 0 is "cannot be used". */
  _info1cBits() {
    const values = {
      minPowerReduction: 0, additionalPowerReduction: 0,
      mdLength: 0,                       // §10.1.3.5: no manufacturer-defined signal
      frequencyOffset: 0,                // measured: this link has none
    };
    // A rate above the configured one is withheld with 0.
    const byRate = new Map();
    for (const c of Object.values(RATE_CONFIGS)) {
      if (c.sRate > this._symCeil || c.bitRate > this._configuredRate) continue;
      const steps = Math.min(14, Math.round(c.bitRate / 2400));
      byRate.set(c.sRate, Math.max(byRate.get(c.sRate) || 0, steps));
    }
    for (const r of P2.INFO1C_RATES) {
      // §5.3 offers two carriers per symbol rate; RF picks one and this says which.
      values[`highCarrier${r}`] = (RF[r] && RF[r].high) ? 1 : 0;
      values[`preEmphasis${r}`] = 0;     // Tables 3 and 4 index 0: no pre-emphasis
      values[`maxDataRate${r}`] = byRate.get(r) || 0;
    }
    this._p2.myMdLength = values.mdLength;
    return P2.buildInfo(P2.INFO1C, values);
  }

  /** Table 16's INFO1a (§11.2.1.2.9): from the peer's projections and what we run; one symbol rate both ways. */
  _info1aBits() {
    const peer = this._p2.peerInfo1 || {};
    const mine = new Map();
    for (const c of Object.values(CONFIGS)) if (c.sRate <= this._symCeil) mine.set(c.sRate, true);
    let chosen = CFG.sRate;
    for (let k = P2.SYMBOL_RATES.length - 1; k >= 0; k--) {
      const r = P2.SYMBOL_RATES[k];
      if (mine.has(r) && (peer[`maxDataRate${r}`] || 0) > 0) { chosen = r; break; }
    }
    this._p2.chosenRate = chosen;
    this._p2.myMdLength = 0;             // §10.1.3.5, as INFO1c
    const idx = P2.SYMBOL_RATES.indexOf(chosen);
    const best = Object.values(RATE_CONFIGS).filter((c) => c.sRate === chosen && c.bitRate <= this._configuredRate)
      .reduce((a, c) => Math.max(a, Math.round(c.bitRate / 2400)), 0);
    return P2.buildInfo(P2.INFO1A, {
      minPowerReduction: 0, additionalPowerReduction: 0,
      mdLength: 0,
      // The call modem's carrier, which our front end demodulates: high at 3200. At
      // 3429 Table 2 has one, named low: a Conexant given "high" seldom read our MP.
      highCarrier: chosen !== 3429 && RF[chosen] && RF[chosen].high ? 1 : 0,
      preEmphasis: 0,
      maxDataRate: Math.min(14, best),
      answerToCallSymbolRate: idx,
      callToAnswerSymbolRate: idx,
      frequencyOffset: 0,
    });
  }

  /** Fresh Phase 2 state, transmit and receive. */
  _newP2() {
    const peerTone = this._p2Profile.part === 'toneA' ? P2.TONE_B_HZ : P2.TONE_A_HZ;
    return {
      // transmit
      step: 0, steps: null, inStep: 0, txPhase: 0, guardPhase: 0, probeIdx: 0,
      infoPhases: null, infoPos: 0, dpskPhase: 0, entered: false,
      // receive: the peer's tone, its reversals, its INFO, and the probe
      peerTone,
      toneOn: false, refI: 0, refQ: 0, haveRef: false,
      pend: null, pendN: 0, pendAt: 0, lowRuns: 0,
      prev: null, modRing: new Array(P2_MOD_WINDOW).fill(0), modAt: 0, modSum: 0,
      modulated: false,
      peerRev: 0, revAt: [], txRevAt: [],
      txAbs0: null, rxAbs0: 0, rxLead: null,
      // The peer's INFO0/INFO1, repeat counts (§11.2.2.1.1, §11.2.2.2.1), INFOMARKS (§11.2.2.1.6).
      peerInfo0: null, peerInfo1: null, info0Repeats: 0, info1Repeats: 0,
      peerMarks: false, recoveries: 0, forceTurnaround: false,
      pacc: [0, 0], tacc: [0, 0], paccN: 0,
      info: Array.from({ length: P2_INFO_PHASES }, (_, k) => ({
        acc: [0, 0], n: Math.round(k * P2_BIT / P2_INFO_PHASES),
        refI: 0, refQ: 0, haveRef: false, bits: [], low: 0,
      })), wantRev: false,
      probeOn: false, probeEnded: false, probeSeen: 0,
      rtd: 0, chosenRate: null, n: 0, tn: 0, timedOut: [],
    };
  }

  /** One block of Phase 2; true while it owns the audio. The carrier phase continues across steps (§10.1.2.1). */
  _p2Generate(out, count) {
    const p2 = this._p2;
    p2.txAbs0 = this._ecTx - p2.tn;
    const idxOf = (id) => p2.steps.findIndex((s) => s.id === id);
    // Normal advance steps over recovery-only steps.
    const onward = (i) => { let k = i + 1; while (p2.steps[k] && p2.steps[k].recovery) k++; return k; };
    let spin = 0;
    for (let c = 0; c < count; c++) {
      const step = p2.steps[p2.step];
      if (!step) return false;
      if (!p2.entered) {
        p2.entered = true;
        p2.inStep = 0;
        // Reversals are counted only while a step asks (INFO rides the same 180° steps).
        p2.wantRev = !!step.countRev;
        // The turnaround is timed from the reversal's arrival on the line, not its
        // confirmation (§11.2.1.1.3 / §11.2.1.2.5).
        if (step.bound) step._bound = step.bound();
        if (step.durFrom) {
          // §11.2.2.1.4: no reversal to time from.
          const at = p2.forceTurnaround ? undefined : step.durFrom();
          p2.forceTurnaround = false;
          step.dur = at === undefined ? P2_TURNAROUND
            : Math.min(P2_TURNAROUND, Math.max(0, P2_TURNAROUND - (p2.tn - at)));
        }
        if (step.onEnter) step.onEnter();
        if (step.emit === 'info') {
          const bits = typeof step.bits === 'function' ? step.bits() : step.bits;
          // §10.1.2.3.1's arbitrary phase: the current one.
          p2.infoPhases = P2.dpskPhases(bits, 0);
          p2.infoPos = 0;
          p2.infoHalf = 0;
        }
        if (step.emit === 'probe') p2.probeIdx = 0;
      }

      // In the clauses' order: minimum, signal, duration, recovery bound.
      const past = p2.inStep;
      let done = false, jump = null;
      // §11.2.2.1.1 / §11.2.2.2.1, triggered by what arrived, first.
      if (step.interrupt && (jump = step.interrupt(past))) done = true;
      else if (step.until) {
        const minOk = !step.min || past >= step.min;
        const durOk = !step.dur || past >= step.dur;
        if (minOk && durOk && step.until()) done = true;
        else if (step.max && past >= step.max) done = true;
        else if (past >= (step._bound || P2_BACKSTOP)) {
          done = true;
          p2.timedOut.push(step.name);
          jump = step.recover ? step.recover() : null;
        }
      } else if (step.dur && past >= step.dur) done = true;
      else if (step.emit === 'info' && p2.infoPos >= p2.infoPhases.length * P2_BIT) {
        // At a sequence boundary: each new sequence is built (bit 28 current) and
        // continues the DPSK phase.
        if (step.repeatUntil && !step.repeatUntil()) {
          const last = p2.infoPhases[p2.infoPhases.length - 1];
          p2.infoPhases = P2.dpskPhases(step.bits(), last);
          p2.infoPos = 0;
        } else done = true;
      }

      // `stay`: a retrain is scheduled for the next block.
      if (jump && jump.stay) { done = false; jump = null; step._bound = Infinity; }
      if (done) {
        let to;
        if (jump && p2.recoveries < P2_MAX_RECOVERIES) {
          p2.recoveries++;
          // No onExit: its round trip would be from a reversal that never came.
          if (jump.resetRev) {
            // A fresh reversal waits for a fresh answer.
            p2.peerRev = 0; p2.revAt.length = 0; p2.txRevAt.length = 0;
            p2.haveRef = false; p2.pend = null;
          }
          if (jump.fullTurnaround) p2.forceTurnaround = true;
          to = idxOf(jump.goto);
        } else {
          if (!jump && step.onExit) step.onExit();
          to = step.next ? idxOf(step.next) : onward(p2.step);
        }
        // A typo'd target throws rather than landing somewhere wrong.
        if (to < 0) throw new Error(`V34 Phase 2: no step "${jump ? jump.goto : step.next}"`);
        p2.step = to; p2.entered = false;
        if (!p2.steps[p2.step]) return false;
        // Recoveries jump backwards: guard against a zero-length cycle.
        if (++spin > P2_SPIN_CAP) return false;
        c--;                                  // re-enter on this sample
        continue;
      }

      out[c] = this._p2Sample(step);
      p2.inStep++;
      p2.tn++;
      spin = 0;
    }
    return true;
  }

  /** One sample of whatever the current step emits. */
  _p2Sample(step) {
    const p2 = this._p2;
    // `emitMax`: L2 stops at 550 ms while the step listens on.
    if (step.emitMax && p2.inStep >= step.emitMax) return 0;
    // §10.1.2's carriers by part: tone A with the 1800 Hz guard, tone B bare (§8.2.3.1/V.90 agrees).
    const which = this._p2Profile.part === 'toneA' ? 'answer' : 'originate';
    const me = P2.toneOf(which);
    const info = P2.infoCarrierOf(which);
    if (step.emit === 'silence') return 0;
    if (step.emit === 'probe') return P2.probeSample(SR, p2.probeIdx++, step.level * P2_NOMINAL);
    if (step.emit === 'info') {
      const k = Math.floor(p2.infoPos / P2_BIT);
      const half = p2.infoPhases[Math.min(k, p2.infoPhases.length - 1)];
      // The rotation is folded into the one carrier's phase: at the output it left a
      // π step where a sequence met a tone, read as a reversal.
      if (half !== p2.infoHalf) { p2.txPhase += Math.PI; p2.infoHalf = half; }
      p2.infoPos++;
      p2.txPhase += 2 * Math.PI * info.hz / SR;
      let v = Math.cos(p2.txPhase) * info.level * P2_NOMINAL;
      if (info.guardHz) {
        p2.guardPhase += 2 * Math.PI * info.guardHz / SR;
        v += Math.cos(p2.guardPhase) * info.guardLevel * P2_NOMINAL;
      }
      return v;
    }
    // The tone (and the answer modem's guard); onEnter's π makes a reversal.
    p2.txPhase += 2 * Math.PI * me.hz / SR;
    let v = Math.cos(p2.txPhase) * me.level * P2_NOMINAL;
    if (me.guardHz) {
      p2.guardPhase += 2 * Math.PI * me.guardHz / SR;
      v += Math.cos(p2.guardPhase) * me.guardLevel * P2_NOMINAL;
    }
    return v;
  }

  /**
   * Phase 2 reception. Tone and INFO share one correlator at the peer's carrier
   * (§10.1.2.1, §10.1.2.3.1); the probe has its own bin at 1050 Hz, which §10.1.2.4's
   * omitted tones leave clean. A one-bit window nulls 600 Hz: the guard.
   */
  _p2Receive(f32) {
    const p2 = this._p2;
    if (!p2) return;
    // How far transmit runs ahead of receive (a jitter buffer's depth): a late block
    // only raises it, and under a block is the same tick.
    p2.rxAbs0 = this._ecRx - p2.n;
    const lead = this._ecTx - this._ecRx - f32.length;
    p2.rxLead = p2.rxLead == null ? lead : Math.min(p2.rxLead, lead);
    for (let i = 0; i < f32.length; i++) {
      const n = p2.n++;
      const x = f32[i];
      const wt = 2 * Math.PI * p2.peerTone * n / SR;
      const wp = 2 * Math.PI * P2_PROBE_BIN * n / SR;
      p2.pacc[0] += x * Math.cos(wp);
      p2.pacc[1] -= x * Math.sin(wp);
      p2.tacc[0] += x * Math.cos(wt);
      p2.tacc[1] -= x * Math.sin(wt);
      p2.paccN++;
      // Presence integrates over one 150 Hz probe period: every Phase 2 frequency is a
      // multiple of 150 Hz from the others, so each bin sees only its own.
      if (p2.paccN >= P2_PROBE_WIN) {
        const pI = 2 * p2.pacc[0] / p2.paccN, pQ = 2 * p2.pacc[1] / p2.paccN;
        const tI = 2 * p2.tacc[0] / p2.paccN, tQ = 2 * p2.tacc[1] / p2.paccN;
        p2.pacc[0] = 0; p2.pacc[1] = 0; p2.tacc[0] = 0; p2.tacc[1] = 0;
        p2.paccN -= P2_PROBE_WIN;
        this._p2Presence(Math.hypot(tI, tQ), Math.hypot(pI, pQ));
      }
      // One accumulator per sampling phase, staggered a quarter bit apart.
      const mI = x * Math.cos(wt), mQ = x * Math.sin(wt);
      for (let k = 0; k < P2_INFO_PHASES; k++) {
        const ph = p2.info[k];
        ph.acc[0] += mI;
        ph.acc[1] -= mQ;
        if (++ph.n < P2_BIT) continue;
        const I = 2 * ph.acc[0] / ph.n, Q = 2 * ph.acc[1] / ph.n;
        ph.acc[0] = 0; ph.acc[1] = 0; ph.n -= P2_BIT;
        // Phase 0 alone drives the tone and its reversals.
        if (k === 0) this._p2Point(I, Q, n);
        this._p2Info(ph, I, Q);
      }
    }
  }

  /**
   * One integrated point from the peer's carrier. Reversals gate on the 150 Hz
   * presence (`toneOn`): L1's tones 150 Hz from tone A read as reversals in a one-bit
   * window. INFO gates on this window's magnitude: 150 Hz averages INFO's flips away.
   */
  _p2Point(I, Q, n) {
    const p2 = this._p2;
    if (Math.hypot(I, Q) < P2_TONE_OFF * P2_NOMINAL) { p2.prev = null; return; }


    // Flip density over the last P2_MOD_WINDOW points, as a ring and a running sum.
    if (p2.prev) {
      const flip = (I * p2.prev[0] + Q * p2.prev[1]) < 0 ? 1 : 0;
      p2.modSum += flip - p2.modRing[p2.modAt];
      p2.modRing[p2.modAt] = flip;
      p2.modAt = (p2.modAt + 1) % P2_MOD_WINDOW;
    }
    p2.prev = [I, Q];
    p2.modulated = p2.modSum >= P2_MOD_FLIPS;
    const modulated = p2.modulated;

    // Reversals on the tone, called once the opposed phase persists: a tone's edge
    // wanders for a few points. `haveRef` clears with `toneOn`, so a gap breaks it.
    if (p2.toneOn && !modulated && Math.hypot(I, Q) >= P2_TONE_ON * P2_NOMINAL) {
      if (!p2.haveRef) { p2.refI = I; p2.refQ = Q; p2.haveRef = true; p2.pend = null; }
      else if (I * p2.refI + Q * p2.refQ < 0) {
        if (!p2.pend || I * p2.pend[0] + Q * p2.pend[1] <= 0) {
          p2.pend = [I, Q]; p2.pendN = 1; p2.pendAt = n;      // a candidate
        } else if (++p2.pendN === P2_REV_CONFIRM) {
          // Conditioned to detect (§11.2.1.1.2, §11.2.1.2.3) and the peer's INFO0 in (§11.2.1.2.2).
          if (p2.wantRev && p2.peerInfo0) {
            p2.peerRev++;
            // On the transmit clock, where the procedure's durations are counted: the
            // sample counts, not the block's, whose two ends were up to a block apart.
            p2.revAt.push(p2.txAbs0 == null ? p2.tn - (p2.n - p2.pendAt)
              : p2.rxAbs0 + p2.pendAt + Math.max(0, p2.rxLead) - p2.txAbs0);
          }
          p2.refI = p2.pend[0]; p2.refQ = p2.pend[1];
          p2.pend = null;
        }
      } else {
        p2.pend = null;                     // still in phase: not a reversal
      }
    }

  }

  /** One phase's INFO point: decode and hunt a sequence (a tone decodes as zeros: no sync, no CRC). */
  _p2Info(ph, I, Q) {
    // No carrier, no bits; a dipped bit still decodes by sign, and the CRC rejects.
    if (Math.hypot(I, Q) < P2_INFO_OFF * P2_NOMINAL) {
      if (++ph.low >= P2_INFO_GAP) { ph.bits.length = 0; ph.haveRef = false; return; }
    } else ph.low = 0;
    if (!ph.haveRef) { ph.refI = I; ph.refQ = Q; ph.haveRef = true; return; }
    const half = (I * ph.refI + Q * ph.refQ) < 0 ? 1 : 0;
    ph.refI = I; ph.refQ = Q;
    // §10.1.2.3.6's INFOMARKS, a run of ones, counted only at the tone's level (the
    // probe's leakage reads as ones under it).
    ph.ones = half && Math.hypot(I, Q) >= P2_TONE_OFF * P2_NOMINAL ? (ph.ones || 0) + 1 : 0;
    if (ph.ones >= P2_MARKS_RUN) this._p2.peerMarks = true;
    ph.bits.push(half);
    if (ph.bits.length > P2.INFO1C.length + 8) ph.bits.shift();
    this._p2HuntInfo(ph);
  }

  /** A valid INFO sequence at the tail of the decoded bit stream, if there is one. */
  _p2HuntInfo(ph) {
    const p2 = this._p2;
    // Only the peer's two sequences: V.90's and V.34's INFO1a share length, sync and
    // CRC, so the wrong spec passes with wrong fields.
    for (const spec of [this._p2Profile.peerInfo0, this._p2Profile.peerInfo1]) {
      // Judged once its CRC is in: a real modem drops carrier in the trailing fill.
      const fill = spec.length - (spec.crc[1] + 1);
      const need = spec.length - fill;
      if (ph.bits.length < need) continue;
      const bits = ph.bits.slice(ph.bits.length - need);
      for (let k = 0; k < fill; k++) bits.push(1);
      const got = P2.parseInfo(spec, bits);
      if (!got) continue;
      // A repeat is the peer asking (§11.2.2.1.1, §11.2.2.2.1); the latest is kept for bit 28.
      if (spec === this._p2Profile.peerInfo0) { if (p2.peerInfo0) p2.info0Repeats++; p2.peerInfo0 = got; }
      else if (p2.peerInfo1) p2.info1Repeats++;
      else p2.peerInfo1 = got;
      for (const q of p2.info) q.bits.length = 0;   // one sequence, one detection
      // §11.2.1.1.2 / §11.2.1.2.2: acquire the tone afresh; INFO left the reference at
      // either phase, and half the time the tone would count as a reversal.
      p2.haveRef = false;
      p2.pend = null;
      return;
    }
  }

  /** L1/L2 at 1050 Hz; `probeEnded` only after a real stretch of probe. */
  _p2Presence(toneMag, probeMag) {
    const p2 = this._p2;
    const was = p2.toneOn;
    const high = p2.toneOn ? toneMag > P2_TONE_OFF * P2_NOMINAL : toneMag > P2_TONE_ON * P2_NOMINAL;
    // Gone only after several quiet windows: a reversal darkens one.
    if (high) { p2.lowRuns = 0; p2.toneOn = true; }
    else if (++p2.lowRuns >= P2_TONE_DROP) p2.toneOn = false;
    // A gap ends the reference (§10.1.2.1: a reversal is within one tone).
    if (was && !p2.toneOn) p2.haveRef = false;
    const on = p2.probeOn ? probeMag > P2_PROBE_OFF * P2_NOMINAL : probeMag > P2_PROBE_ON * P2_NOMINAL;
    if (on) { p2.probeOn = true; p2.probeSeen++; return; }
    // §11.2.1.1.5 / §11.2.1.2.8: the probe's end only after 133 ms of it.
    if (p2.probeOn && p2.probeSeen >= P2_PROBE_CONFIRM) p2.probeEnded = true;
    p2.probeOn = false;
  }

  /** What Phase 2 settled, for Phase 3: MD lengths and the symbol rate (Table 16). */
  _p2Settle() {
    const p2 = this._p2;
    if (!p2 || p2.settled) return;
    p2.settled = true;
    this.rtdSamples = p2.rtd;
    this._ec.setReach(p2.rtd);
    // §11.2.2 bounds that expired: empty is the error-free procedure.
    this.phase2TimedOut = p2.timedOut.slice();
    this.phase2Recoveries = p2.recoveries;
    const info1 = p2.peerInfo1;
    if (!info1) { this.phase2Incomplete = true; return; }
    // V.34's INFO1 names the symbol rate, before BAUD is read; V.90's profile reads its own.
    if (!this._p2Profile.settle) this._settleSymbolRate(p2, info1);
    // §10.1.3.5, bits 18:24: each modem declares the MD it sends, in 35 ms steps, in its own INFO1.
    this._mdSymbols = Math.round((p2.myMdLength || 0) * 0.035 * BAUD);
    this.peerMdSymbols = Math.round((info1.mdLength || 0) * 0.035 * BAUD);
    // §9.2's INFO1a is Table 10/V.90: the profile reads what it selects.
    if (this._p2Profile.settle) { this._p2Profile.settle(p2, info1); return; }
    this._noteSymbolRate(p2, info1);
  }

  /** Table 16 bits 34:39: the answer modem's choice, which the call modem reads out of INFO1a. */
  _symbolRateIndex(p2, info1) {
    return this.role === 'answer' ? P2.SYMBOL_RATES.indexOf(p2.chosenRate) : info1.answerToCallSymbolRate;
  }

  _settleSymbolRate(p2, info1) {
    const idx = this._symbolRateIndex(p2, info1);
    this._useSymbolRate(P2.SYMBOL_RATES[idx]);
    // §5.4, bits 12:14: the pre-emphasis and power reduction the far receiver asked of us.
    const rate = P2.SYMBOL_RATES[idx];
    this._setTxShaping(this.role === 'answer' ? info1[`preEmphasis${rate}`] : info1.preEmphasis,
                       info1.minPowerReduction || 0);
  }

  _noteSymbolRate(p2, info1) {
    const rate = P2.SYMBOL_RATES[this._symbolRateIndex(p2, info1)];
    this.negotiatedSymbolRate = rate === undefined ? null : rate;
    if (rate !== undefined && rate !== CFG.sRate) {
      this.rateMismatch = `INFO1 selected ${rate} baud; this build has no front end for it`;
    }
  }

  /**
   * §9.2.1.1.8/V.90: INFO1a bits 37:39 at 0–5 ask for V.34, and the digital modem
   * carries on from Phase 3 as a V.34 call modem, INFO1a read as Table 16.
   */
  fallBackToCallModem(v34Info1) {
    const p2 = this._p2;
    this.role = 'originate';
    this._v90Up = false; this._noRetrain = false; this._onStartupTimeout = null; this._rtw = null;
    this._phase2Only = false; this._p4 = null; this._renegInData = false;
    this._p2Profile = { ...this._defaultPhase2Profile('toneB'), peerInfo0: this._p2Profile.peerInfo0 };
    p2.peerInfo1 = v34Info1;
    this._settleSymbolRate(p2, v34Info1);
    this._mdSymbols = Math.round((p2.myMdLength || 0) * 0.035 * BAUD);
    this.peerMdSymbols = Math.round((v34Info1.mdLength || 0) * 0.035 * BAUD);
    this._noteSymbolRate(p2, v34Info1);
    this._connectQ = this._buildConnectScript(this.role);
    this._connectQ = this._connectQ.filter((st) => st.kind !== 'phase2');
  }

  /** The far receiver's pre-emphasis index and power reduction (dB), at the current symbol rate. */
  _setTxShaping(pre, red) {
    const taps = emphasisFilter(pre | 0, BAUD, FC);
    this._txEmph = (taps || red) ? {
      taps: taps || Float64Array.of(1), hist: new Float64Array(taps ? taps.length : 1),
      gain: Math.pow(10, -red / 20), index: pre | 0, reductionDb: red, armed: false,
    } : null;
  }

  /** Run at symbol rate `S` (Table 16 bits 34:39), between Phase 2 and Phase 3. */
  _useSymbolRate(S) {
    if (S === undefined || S === CFG.sRate || !RF[S]) return;
    const at = Object.values(RATE_CONFIGS).filter((c) => c.sRate === S).map((c) => c.bitRate).sort((a, b) => a - b);
    if (!at.length) return;
    const rate = at.filter((r) => r <= this._configuredRate).pop() || at[0];
    this._fe = frontEnd(`${rate}/${S}`);
    this._g = { s: P3_GAIN_S, pp: P3_GAIN_PP, p16: P4_GAIN_16, tx: TX_GAIN, meanE: MEAN_E };
    this._configuredRate = rate;
    this._rate = rate;
    this._txD = dataCfg(rate);
    this._rxD = this._txD;
    this.txCoder = new V34Coder(this._txD.cfg);
    this.rxCoder = new V34Coder(this._rxD.cfg);
    this.rxOn = false; this.rxLow = 0;
    this._resetRx();
  }

  _startBurst(kind) {
    this._resetTxBurst();
    this.scr.fill(0);
    this.txCoder.reset();

    if (kind === 'tone') {
      this.txMode = 'tone';
      this.txEndSample = ANS_TONE_SAMPLES;
      this.txState = 'active';
      this._idleSamples = 0;
      return;
    }
    // §11.2 has its own generator: tones, DPSK and a probe, no QAM shaper.
    if (kind === 'phase2') {
      this._p2Started = true;
      this._p2.steps = this._phase2Steps();
      if (this._leadSilence && this._p2.steps[0].emit === 'silence') {
        this._p2.steps[0] = { ...this._p2.steps[0], dur: this._p2.steps[0].dur + this._leadSilence };
        this._leadSilence = 0;
      }
      if (this._p2Retrain) {
        // §11.5.1.2 / §11.5.2.2: 70 ms of silence, then the tone; INFO0s stand.
        this._p2Retrain = false;
        const at = this._p2.steps.findIndex((st) => st.id === (this._p2Profile.part === 'toneA' ? 'A' : 'B'));
        this._p2.steps = [{ name: 'silence', emit: 'silence', dur: RETRAIN_SILENCE }, ...this._p2.steps.slice(at)];
      }
      if (this._p2Marks) {
        this._p2Marks = false;
        // The clause sets no bound; a CX93010 that missed our J sent neither INFO1c nor tone B
        // for 85 s. Past the call modem's own §11.3.2.1.1 window, retrain (§11.5.2.1).
        const steps = this._p2.steps, k = steps.findIndex((st) => st.id === 'INFOMARKSa');
        const marks = steps[k], lim = S_GATE_TIMEOUT + 2 * this._p2.rtd;
        steps[k] = { ...marks, interrupt: (past) => marks.interrupt(past) ||
          (past >= lim && this._startupTimeout('INFO1c') ? { stay: true } : null) };
        this._p2.steps = [{ name: 'silence', emit: 'silence', dur: RETRAIN_SILENCE, next: 'INFOMARKSa' }, ...steps];
      }
      this._p2.step = 0; this._p2.entered = false;
      this.txMode = 'phase2';
      this.txState = 'active';
      this._idleSamples = 0;
      return;
    }
    // Phase 3: the fixed head built at once, the gated tail fed by _p3Next().
    if (kind === 'phase3') {
      this._buildPhase3();
      this.txContinuous = true;
      this._p3Active = true;
      this.txState = 'active';
      this._idleSamples = 0;
      return;
    }
    // §9.3.2.4's second transmission resumes the tail, encoder and scrambler kept (§8.3.5).
    if (kind === 'phase3-resume') {
      this._p3.stage = this._p3Resume;
      this._p3.done = false; this._p3.bits = null; this._p3.bitPos = 0;
      this._p3.run = null; this._p3.count = 0;
      this.txContinuous = true;
      this._p3Active = true;
      this.txState = 'active';
      this._idleSamples = 0;
      return;
    }
    // §11.4.1.2.1: the answer modem's Phase 4 is its own transmission, S, S̄, TRN on.
    if (kind === 'phase4') {
      this._p3 = {
        enc: null, stage: 'p4-trn', bits: null, bitPos: 0, reps: 0, count: 0, done: false,
        run: [...P3.buildS(), ...P3.buildSbar()],
        jStart: null, mpReps: 0,
      };
      this._p3HeadRemaining = 0;
      this.txContinuous = true;
      this._p3Active = true;
      this.txState = 'active';
      this._idleSamples = 0;
      return;
    }
    throw new Error(`V.34: no burst of kind ${kind}`);
  }

  /** Data mode, in the same transmission (§11.4.1.1.4): B1 after everything is zeroed (§10.1.3.1), i = 0 (§8). */
  _enterDataTx() {
    this._p3Active = false;
    this.scr.fill(0);
    this._useRate('tx');
    this.txCoder.reset();
    this.txFrameIdx = 0;
    const cfg = this._txD.cfg;
    let b1 = 0;
    for (let i = 0; i < cfg.P; i++) b1 += cfg.bitsForFrame(i);
    this.txWarmup = b1;
    this.txFrame = null;
  }

  /** A step waits for its gap and its `gate`: 'j' is §11.3.1.1.3 / §11.4.1.2.1 (the far end's first J). */
  _maybeStartBurst() {
    if (!this._connectQ.length) return;
    const step = this._connectQ[0];
    if (this._idleSamples < step.gap) return;
    if (step.gate === 'j' && !this._peerJ) {
      if (this._idleSamples < S_GATE_TIMEOUT + 2 * (this.rtdSamples || 0)) return;
      if (this._p3Recover('J')) return;                                  // §11.3.2.2.2
      if (this._startupTimeout('J')) { this._p3Failed = true; return; }   // §11.3.2.1.1
      this._sGateTimedOut = true;
    }
    // §9.3.2.7 — the analogue modem begins S only "after receiving Jd".
    if (step.gate === 'jd' && !(this._p3Tail && this._p3Tail.jdReceived())) {
      if (this._idleSamples < S_GATE_TIMEOUT) return;
      this._sGateTimedOut = true;
    }
    this._startBurst(this._connectQ.shift().kind);
  }

  _txBit() {
    if (this.txWarmup > 0) { this.txWarmup--; return this._scramble(1); }
    if (this.txFrame) {
      const b = this.txFrame[this.txFramePos++];
      if (this.txFramePos >= this.txFrame.length) this.txFrame = null;
      return this._scramble(b);
    }
    if (this._link) return this._scramble(this._link.nextBit());
    const by = this.txByteQ.length ? this.txByteQ.shift() : null;
    if (by !== null) {
      this.txFrame = [0, by & 1, (by >> 1) & 1, (by >> 2) & 1, (by >> 3) & 1,
                      (by >> 4) & 1, (by >> 5) & 1, (by >> 6) & 1, (by >> 7) & 1, 1];
      this.txFramePos = 1;
      return this._scramble(0);
    }
    return this._scramble(1);         // idle mark
  }

  // One mapping frame: b or b−1 bits by the SWP frame counter (§8.2) → 8 points.
  _encodeFrameSymbols() {
    const idx = this.txFrameIdx++;
    const cfg = this._txD.cfg;
    const high = cfg.isHighFrame(idx);
    const nb = high ? cfg.frameBitsHigh : cfg.frameBitsLow;
    const bits = new Array(nb);
    for (let i = 0; i < nb; i++) bits[i] = this._txBit();
    const pts = this.txCoder.encodeFrame(bits, high);
    // Data power held at training power: a lower rate's lattice is smaller, and Φ lifts outer points.
    const k = Math.sqrt(this._g.meanE / this._txD.meanE) * (this.txCoder.powerScale || 1);
    if (k !== 1) for (const p of pts) { p.i *= k; p.q *= k; }
    return pts;
  }

  _ensureSymbols(k) {
    if (!this.txContinuous) return;
    if (this._p3Active) {
      while (this.txSymBase + this.txSyms.length <= k) {
        const p = this._p3Next();
        if (p === ENTER_DATA) { this._enterDataTx(); break; }
        if (!p) {
          // The tail is over: the burst ends once the shaper has run out.
          this._p3Active = false;
          this.txContinuous = false;
          this.txEndSample =
            Math.ceil((this.txSymBase + this.txSyms.length + SPAN / 2) * SPS);
          return;
        }
        this.txSyms.push(p);
      }
      if (this._p3Active) return;
    }
    while (this.txSymBase + this.txSyms.length <= k) {
      const pts = this._encodeFrameSymbols();
      for (const p of pts) this.txSyms.push(p);
    }
  }

  /** Every transmitted sample, on the clock the receiver shares, into the echo canceller. */
  generateAudio(count) {
    if (this._pendingRetrain) { const why = this._pendingRetrain; this._pendingRetrain = null; this._beginRetrain(why); }
    if (this._pendingMarks) { const why = this._pendingMarks; this._pendingMarks = null; this._beginMarks(why); }
    const n0 = this._ecTx;
    const out = this._generateAudio(count);
    // §5.4: the far end's pre-emphasis, armed when a burst is built, never inside
    // one (switched mid-signal, BinModem lost our Phase 3).
    const em = this._txEmph;
    if (em && em.armed) {
      const { taps, hist, gain } = em, n = taps.length;
      for (let k = 0; k < count; k++) {
        hist.copyWithin(1, 0, n - 1); hist[0] = out[k];
        let y = 0; for (let i = 0; i < n; i++) y += taps[i] * hist[i];
        out[k] = y * gain;
      }
    }
    if (this._ecOn) for (let k = 0; k < count; k++) this._ec.sent(n0 + k, out[k]);
    this._ecTx = n0 + count;
    return out;
  }

  /** Where transmit sample n falls in the tagged Phase 3, by its nearest symbol. */
  _ecTag(n, st) {
    const e = this._ecSpan;
    if (e.end != null) return;
    const sym = this.txSyms[Math.round(st) - this.txSymBase];
    const tag = (sym && sym.cond) || 0;
    // 1: nothing to hear. 2: the canceller trains. 3: it trains and searches.
    if (tag && e.start == null) e.start = n;
    if (tag >= 2 && e.trnStart == null) e.trnStart = n;
    // The search waits until every lag reads TRN: PP's 48-symbol period correlates a
    // period either side through a 105 ms echo. A 512T TRN keeps what it can.
    if (tag === 3 && e.searchFrom == null) {
      const room = Math.floor((this._ecTrnSymbols || 0) * SPS) - EC_FIND - EC_SETTLE;
      e.searchFrom = n + Math.max(0, Math.min(this._ec.maxLag, room));
    }
    if (!tag && e.start != null) { e.end = n; if (e.trnEnd == null) e.trnEnd = n; }
    else if (tag < 2 && e.trnStart != null && e.trnEnd == null) e.trnEnd = n;
  }

  _generateAudio(count) {
    const out = new Float32Array(count);
    if (this.txState !== 'active') {
      this._maybeStartBurst();
      if (this.txState !== 'active') { this._idleSamples += count; return out; }
    }
    if (this.txMode === 'tone') {
      for (let c = 0; c < count; c++) {
        const n = this.txN++;
        if (this.txEndSample >= 0 && n >= this.txEndSample) { this.txState = 'idle'; this._resetTxBurst(); break; }
        out[c] = Math.sin(2 * Math.PI * ANS_TONE_FREQ * n / SR) * ANS_TONE_AMP;
      }
      return out;
    }
    if (this.txMode === 'phase2') {
      if (!this._p2Generate(out, count)) {
        // §11.2 is over: settle, and end the burst for Phase 3's gap.
        this._p2Settle();
        this.txState = 'idle';
        this._resetTxBurst();
      }
      return out;
    }
    for (let c = 0; c < count; c++) {
      const n = this.txN++;
      if (!this.txContinuous && this.txEndSample >= 0 && n >= this.txEndSample) {
        this.txState = 'idle'; this._resetTxBurst(); break;
      }
      const ph = n % SPS_P, m = (n - ph) / SPS_P;
      const w = TX_W[ph], kb = TX_KLO[ph] + m * SPS_Q;   // exact: SPS_Q is an integer
      this._ensureSymbols(kb + w.length - 1);
      let ai = 0, aq = 0;
      for (let i = Math.max(0, -kb, this.txSymBase - kb); i < w.length; i++) {
        const s = this.txSyms[kb + i - this.txSymBase];
        if (!s) break;
        const p = w[i]; ai += s.i * p; aq += s.q * p;
      }
      const ci = carIdx(n);
      out[c] = (ai * CAR_COS[ci] - aq * CAR_SIN[ci]) * this._g.tx;
      if (this._ecSpan.end == null) this._ecTag(this._ecTx + c, n / SPS);
    }
    if (this.txContinuous) {
      const oldest = Math.floor(this.txN / SPS - SPAN) - 1;
      const drop = oldest - this.txSymBase;
      if (drop > 512) { this.txSyms.splice(0, drop); this.txSymBase += drop; }
    }
    return out;
  }

  // ─── RX ────────────────────────────────────────────────────────────────────
  _resetRx() {
    // `rx`'s baseband per sample, in growable typed blocks (`rxLen` is the length):
    // symbol windows overlap by SPAN, and splicing Arrays copied the tail.
    this.rxCap = this.rxCap || 8192;
    this.rx = new Float64Array(this.rxCap);
    this.rxI = new Float64Array(this.rxCap);
    this.rxQ = new Float64Array(this.rxCap);
    this.rxLen = 0;
    // Invalidated (NaN base), so _symBank refills the reused arrays.
    for (const bk of this._banks || []) bk.base = NaN;
    this._eqReset();
    this._onsetPos = 0; this._onsetE = 0; this._onsetHit = -1;   // see _scanOnset
    this._drops = [];                // [from, to] in rx's absolute samples: dropouts (DROP_MIN)
    this.rxBase = 0;
    this.acq = false;
    this.base = 0;
    this.symIdx = 0;
    this.des = new Array(23).fill(0);
    this.gr = 1; this.gi = 0; this.g2 = 1;
    this.outbits = [];
    this._rxHold = [];               // decoded frames not yet released (_rxRelease)
    this.rxPts = [];                 // sliced points accumulating toward one mapping frame
    this.rxFrameIdx = 0;             // mapping-frame counter, i = 0 at B1's first mapping frame (§8)
    this.rxCoder.reset();
    this.uState = 'hunt'; this.uArmed = false; this.uMarks = 0; this.uBit = 0; this.uByte = 0;
    this._rxData = false;
    // Phases 3 and 4 read in one domain across silences; data is entered at B1, not by acquiring afresh.
    this.rxPhase = 'phase3';
    this._sHuntPos = 0;                // absolute scan position, forward-only
    this._sRef = null;                 // {a, b}: the two S symbols as received
    // Timing (and S's parity) is per burst; the S/S̄ counts are not (§9.3.2.4 divides
    // one Phase 3). The differential decoder restarts.
    if (this.p3) {
      this.p3.dec.prev = null; this.p3.anchor = null; this.p3.runKind = null; this.p3.runLen = 0;
      this.p3.lastRot = -1; this.p3.parityKnown = false;
    }
  }

  // Energy onset, forward-only and sticky (the EWMA carried in `_onsetE`).
  _scanOnset() {
    if (this._onsetHit >= 0) return this._onsetHit;
    for (let n = this._onsetPos; n < this.rxLen; n++) {
      const b = this._bb(n); const m = Math.hypot(b[0], b[1]);
      this._onsetE = 0.85 * this._onsetE + 0.15 * m;
      if (this._onsetE > 0.04) {
        this._onsetPos = n + 1; this._onsetHit = Math.max(0, n - 4); return this._onsetHit;
      }
    }
    this._onsetPos = this.rxLen;
    return -1;
  }

  _growRx() {
    const cap = this.rxCap * 2;
    for (const f of ['rx', 'rxI', 'rxQ']) { const n = new Float64Array(cap); n.set(this[f]); this[f] = n; }
    this.rxCap = cap;
  }

  // rxBase carries the absolute index.
  _dropRx(k) {
    const L = this.rxLen;
    for (const f of ['rx', 'rxI', 'rxQ']) this[f].copyWithin(0, k, L);
    this.rxLen = L - k; this.rxBase += k;
    this._onsetPos = Math.max(0, this._onsetPos - k);
    if (this._onsetHit >= 0) this._onsetHit = Math.max(0, this._onsetHit - k);
  }

  // For the onset scans, before a symbol clock exists.
  _bb(n) { const ci = carIdx(n); const s = this.rx[n - this.rxBase]; return [s * CAR_COS[ci] * 2, -s * CAR_SIN[ci] * 2]; }
  /**
   * The matched filter as an exact polyphase bank: SPS = SPS_P/SPS_Q, so taps depend
   * only on idx mod SPS_Q (three phases at 3429's 24000/7).
   */
  _symBank(base) {
    // Two banks, LRU: the equaliser reads at T and T/2.
    const banks = this._banks || (this._banks = []);
    this._bankUse = (this._bankUse || 0) + 1;
    for (const b of banks) if (b.base === base && b.rate === CURRENT_RATE) { b.use = this._bankUse; return b; }
    // Taps depend on base's fraction only: shared per rate and fraction (bankTaps),
    // arrays reused. Rebuilding them per candidate cost a second of CPU per half second.
    let bk = banks.find((b) => b.rate !== CURRENT_RATE);
    if (!bk && banks.length < 2) { bk = { base: NaN, rate: CURRENT_RATE, use: 0, LEN: null, N0: new Int32Array(SPS_Q), W: null }; banks.push(bk); }
    else if (!bk) bk = banks[0].use <= banks[1].use ? banks[0] : banks[1];
    if (bk.N0.length !== SPS_Q) bk.N0 = new Int32Array(SPS_Q);
    const whole = Math.floor(base);
    const taps = bankTaps(base - whole);
    bk.W = taps.W; bk.LEN = taps.LEN;
    for (let ph = 0; ph < SPS_Q; ph++) bk.N0[ph] = taps.N0[ph] + whole;
    bk.rate = CURRENT_RATE;
    bk.base = base;
    bk.use = this._bankUse;
    return bk;
  }

  /**
   * The receive equaliser: T/2-spaced, 4·EQ_L + 1 taps. Starts as the identity,
   * trains NLMS on Phase 3/4 symbols on S's points (PP gated out by its error), then
   * decision-directed in data at a tenth of the step. BinModem's TRN reached our
   * matched filter at 6.4 % scatter (33 600's half-step is 0.037); 17 taps: 0.0022.
   */
  _eqReset() {
    // The training measure outlives the burst: the call modem's MP follows a silence.
    const o = this._eq;
    if (o && o.epsN >= EQ_MIN_MEASURED) this._eqMeasured = { sum: o.epsSum, n: o.epsN };
    this._eq = {
      w: new Float64Array(2 * EQ_N), x: new Float64Array(2 * EQ_N),
      c0: new Map(), c1: new Map(), base: NaN, y: [0, 0], trained: 0, epsSum: 0, epsN: 0,
    };
    this._eq.w[2 * 2 * EQ_L] = 1;               // identity: the centre tap
  }

  _eqTap(base, idx, half) {
    const eq = this._eq, c = half ? eq.c1 : eq.c0;
    let v = c.get(idx);
    if (!v) {
      v = this._symInto(half ? base + SPS / 2 : base, idx, [0, 0]);
      c.set(idx, v);
    }
    return v;
  }

  /** Equalised symbol idx, written to eq.y (the input vector stays in eq.x for the update). */
  _eqApply(base, idx) {
    const eq = this._eq;
    if (eq.base !== base) { eq.c0.clear(); eq.c1.clear(); eq.base = base; }
    const x = eq.x, w = eq.w;
    let j = 0;
    for (let m = -EQ_L; m <= EQ_L; m++) {
      const a = this._eqTap(base, idx + m, false); x[j++] = a[0]; x[j++] = a[1];
      if (m < EQ_L) { const b = this._eqTap(base, idx + m, true); x[j++] = b[0]; x[j++] = b[1]; }
    }
    let yi = 0, yq = 0;
    for (let k = 0; k < 2 * EQ_N; k += 2) {
      yi += w[k] * x[k] - w[k + 1] * x[k + 1];
      yq += w[k] * x[k + 1] + w[k + 1] * x[k];
    }
    // Entries this far behind are never read again.
    const old = idx - EQ_L - 2;
    eq.c0.delete(old); eq.c1.delete(old);
    eq.y[0] = yi; eq.y[1] = yq;
    return eq.y;
  }

  /** Whether symbol idx reads a dropout, through its filter or the equaliser's span. */
  _inDrop(base, idx) {
    const d = this._drops;
    if (!d.length) return false;
    while (d.length && d[0][1] < this.rxBase) d.shift();   // gone from rx: never read again
    const pos = this._symPos(base, idx), w = (SPAN / 2 + EQ_L + 1) * SPS;
    for (let k = 0; k < d.length; k++) if (d[k][1] >= pos - w && d[k][0] <= pos + w) return true;
    return false;
  }

  /** The tracking state for this call: the carrier and clock offsets outlive a burst. */
  _trk() {
    return this._trkS || (this._trkS = { th: 0, dth: 0, c: 1, s: 0, acc: 0, drift: 0, pow: 0 });
  }

  /** eq.y turned back by the carrier tracker's angle, into `out`. */
  _trkDerotate(y, out) {
    const t = this._trk();
    out[0] = y[0] * t.c + y[1] * t.s;
    out[1] = y[1] * t.c - y[0] * t.s;
    return out;
  }

  /** A target in the derotated domain, turned forward into the equaliser's. */
  _trkRotate(ti, tq) { const t = this._trk(); return [ti * t.c - tq * t.s, tq * t.c + ti * t.s]; }

  /** One phase error (radians, in the derotated domain): second-order update. */
  _trkPhase(pe) {
    const t = this._trk();
    t.dth += TRK_FREQ * pe;
    t.th += TRK_PHASE * pe + t.dth;
    if (t.th > Math.PI) t.th -= 2 * Math.PI; else if (t.th < -Math.PI) t.th += 2 * Math.PI;
    t.c = Math.cos(t.th); t.s = Math.sin(t.th);
  }

  /**
   * One symbol of Mueller–Müller timing on the derotated output z and decision d,
   * over the decision's power (needs no excess bandwidth). A null decision breaks the
   * pair. Moves the base by whole TRK_QUANTUM steps.
   */
  _trkTiming(base, z, d) {
    const t = this._trk(), pz = t.pz, pd = t.pd;
    if (!d) { t.pz = null; return base; }
    t.pz = [z[0], z[1]]; t.pd = [d[0], d[1]];
    if (!pz || this._eq.trained < TRK_SETTLE) return base;
    const p = d[0] * d[0] + d[1] * d[1];
    t.pow += (t.pow ? 0.01 : 1) * (p - t.pow);
    const e = ((pd[0] * z[0] + pd[1] * z[1]) - (d[0] * pz[0] + d[1] * pz[1])) / t.pow;
    t.drift += TRK_TFREQ * e;
    t.acc += TRK_TIMING * e + t.drift;
    if (Math.abs(t.acc) < TRK_QUANTUM) return base;
    const q = Math.trunc(t.acc / TRK_QUANTUM) * TRK_QUANTUM;
    t.acc -= q;
    return base + q;
  }

  /** BinModem's second pass: fit again with the turn measured across the window, and tell the carrier loop. */
  _ppRefine(r, ppAt, best, t, row = (idx) => this._eqRow(r.base, idx)) {
    const k0 = PP_SKIPPED, k1 = PP_SKIPPED + PP_SOLVED, end = ppAt + k1 + best.d;
    const rows = [], base = [];
    for (let k = k0; k < k1; k++) {
      const idx = ppAt + best.d + k;
      rows.push(row(idx));
      const p = PP_REF[k], g = this._g.pp, th = t.dth * (idx - end);
      const c = Math.cos(th), sn = Math.sin(th);
      base.push([(p.i * c - p.q * sn) * g, (p.i * sn + p.q * c) * g]);
    }
    const out = (w, x) => { let yr = 0, yi = 0; for (let i = 0; i < EQ_N; i++) { yr += w[2 * i] * x[2 * i] - w[2 * i + 1] * x[2 * i + 1]; yi += w[2 * i] * x[2 * i + 1] + w[2 * i + 1] * x[2 * i]; } return [yr, yi]; };
    const half = rows.length >> 1;
    const lean = (a, b) => { let lr = 0, li = 0; for (let k = a; k < b; k++) { const [yr, yi] = out(best.w, rows[k]); lr += yr * base[k][0] + yi * base[k][1]; li += yi * base[k][0] - yr * base[k][1]; } return [lr, li]; };
    const e = lean(0, half), l = lean(half, rows.length);
    const turn = Math.atan2(l[1] * e[0] - l[0] * e[1], l[0] * e[0] + l[1] * e[1]) / half;
    const tg = base.map((v, k) => { const th = turn * (k - rows.length); const c = Math.cos(th), sn = Math.sin(th); return [v[0] * c - v[1] * sn, v[0] * sn + v[1] * c]; });
    const w = leastSquares(rows, tg, EQ_N);
    if (!w) return;
    let er = 0, pw = 0;
    for (let k = 0; k < rows.length; k++) { const [yr, yi] = out(w, rows[k]); er += (yr - tg[k][0]) ** 2 + (yi - tg[k][1]) ** 2; pw += tg[k][0] ** 2 + tg[k][1] ** 2; }
    if (er / pw < best.mse) { best.w = w; best.mse = er / pw; t.dth += turn; }
  }

  /**
   * The raw S̄ detector: Re(x·conj(x two back)) is +1 through S and S̄, opposite only
   * across the change. After RAW_S_RUN of S, a dip below −0.3, confirmed by RAW_SBAR_RUN
   * back above +0.5.
   */
  _rawSbar(r, idx) {
    const p = this.p3;
    // PP's S̄ (and, with MD declared, the one before MD), only behind a confirmed S run
    // or past MD's end.
    const md = this.peerMdSymbols > 0;
    if (!p || p.ppAt != null || p.sbarCount > this._ppSbar() - 1 || (!md && p.sbarCount !== 0) || (md && !p.inS && !p.mdRehunt)) return;
    const x = this._symInto(r.base, idx, [0, 0]);
    const h = p.rawHist || (p.rawHist = []);
    h.push(x);
    if (h.length > 3) h.shift();
    if (h.length < 3) return;
    const y = h[0];
    const c = (x[0] * y[0] + x[1] * y[1]) / (Math.hypot(x[0], x[1]) * Math.hypot(y[0], y[1]) || 1);
    if (p.rawDip != null) {
      // Still in the dip: follow it to its deepest point.
      if (p.rawSeen === 0 && c < p.rawDipC) { p.rawDipC = c; p.rawDip = idx; return; }
      // Not all of S̄: a smeared line puts negatives inside its 16 symbols.
      p.rawSeen++;
      if (c > 0.5) p.rawUp++;
      if (p.rawUp >= RAW_SBAR_RUN && p.sbarCount === this._ppSbar() - 1) { p.ppAt = p.rawDip + P3.SBAR_SYMBOLS; return; }
      if (p.rawUp >= RAW_SBAR_RUN) {
        // MD's S̄: counted, and the hunt starts again for the S̄ behind MD.
        Object.assign(p, { sbarCount: 1, inS: false, sEnd: null, lastSbarEnd: p.rawDip + P3.SBAR_SYMBOLS, rawDip: null, rawS: 0, rawHist: [] });
        return;
      }
      if (p.rawSeen >= RAW_SBAR_OF) { p.rawDip = null; p.rawS = 0; }
      return;
    }
    if (c > 0.5) { p.rawS = (p.rawS || 0) + 1; p.rawMid = 0; return; }
    if (c < -0.3 && (p.rawS || 0) >= RAW_S_RUN) { p.rawDip = idx; p.rawDipC = c; p.rawSeen = 0; p.rawUp = 0; return; }
      // The change's shallow edge must not cost the S count; only a run is not S.
    if (++p.rawMid > 3) p.rawS = 0;
  }

  /**
   * A new burst's equaliser from PP's solved taps, S's points read again through it,
   * then trained coarse first (fine at once measured worse on a clean line).
   */
  _eqFromSolved(r) {
    const eq = this._eq;
    eq.w.set(this._ppTaps);
    eq.c0.clear(); eq.c1.clear(); eq.base = NaN;
    const acc = [[0, 0], [0, 0]], cnt = [0, 0];
    for (let k = EQ_L + 1; k < 16; k++) {
      const x = this._eqRow(r.base, k);
      let yr = 0, yi = 0;
      for (let i = 0; i < EQ_N; i++) { yr += eq.w[2 * i] * x[2 * i] - eq.w[2 * i + 1] * x[2 * i + 1]; yi += eq.w[2 * i] * x[2 * i + 1] + eq.w[2 * i + 1] * x[2 * i]; }
      acc[k & 1][0] += yr; acc[k & 1][1] += yi; cnt[k & 1]++;
    }
    r.a = [acc[0][0] / cnt[0], acc[0][1] / cnt[0]];
    r.b = [acc[1][0] / cnt[1], acc[1][1] / cnt[1]];
    const t = this._trk();
    t.pow = 0; t.pz = null;               // a new output domain: see _p3Solve
  }

  /** The equaliser's input row for symbol idx at base, as _eqApply lays it out. */
  _eqRow(base, idx) {
    const row = new Float64Array(2 * EQ_N);
    let j = 0;
    for (let m = -EQ_L; m <= EQ_L; m++) {
      const a = this._symInto(base, idx + m, [0, 0]); row[j++] = a[0]; row[j++] = a[1];
      if (m < EQ_L) { const b = this._symInto(base + SPS / 2, idx + m, [0, 0]); row[j++] = b[0]; row[j++] = b[1]; }
    }
    return row;
  }

  /** The wide search's candidates: alignments within PP_WIDE by raw correlation with PP, the best few ± 1. */
  _ppWideCandidates(r, ppAt) {
    const scored = [];
    for (let d = -PP_WIDE; d <= PP_WIDE; d++) {
      let sr = 0, si = 0;
      for (let k = PP_SKIPPED; k < PP_SKIPPED + PP_SOLVED; k++) {
        const x = this._symInto(r.base, ppAt + d + k, [0, 0]), p = PP_REF[k];
        sr += x[0] * p.i + x[1] * p.q; si += x[1] * p.i - x[0] * p.q;
      }
      scored.push([sr * sr + si * si, d]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    const out = new Set();
    for (const [, d] of scored.slice(0, PP_WIDE_TRIES)) for (const e of [d - 1, d, d + 1]) out.add(e);
    return [...out];
  }

  /** PP's solve at once (the steps below, run to their end). */
  _p3Solve(r, ppAt, deltas, bound) {
    const g = this._p3SolveSteps(r, ppAt, deltas, bound);
    for (;;) { const st = g.next(); if (st.done) return st.value; }
  }

  /**
   * The equaliser solved from PP at each alignment within PP_SEARCH (BinModem's
   * search), targets turned by the learnt turn; then S's references read through it.
   * Worse than PP_ENOUGH changes nothing (not a PP, or V.90's Phase 3).
   */
  *_p3SolveSteps(r, ppAt, deltas, bound = PP_ENOUGH) {
    const t = this._trk();
    const k0 = PP_SKIPPED, k1 = PP_SKIPPED + PP_SOLVED, end = ppAt + k1;
    const fits = [];
    // Rows are built once and RᴴR slides from shift to shift: nine full solves were
    // 54 ms in one block, a gap in what we send.
    const tg = [];
    for (let k = k0; k < k1; k++) {
      const p = PP_REF[k], g = this._g.pp, th = t.dth * (k - k1);
      const c = Math.cos(th), sn = Math.sin(th);
      tg.push([(p.i * c - p.q * sn) * g, (p.i * sn + p.q * c) * g]);
    }
    const rowAt = new Map();
    const row = (idx) => { let x = rowAt.get(idx); if (!x) { x = this._eqRow(r.base, idx); rowAt.set(idx, x); } return x; };
    let G = null, gd = null;
    for (const d of deltas) {
      const rows = [];
      for (let k = k0; k < k1; k++) rows.push(row(ppAt + d + k));
      if (G && d === gd + 1) { gramAdd(G, row(ppAt + gd + k0), -1); gramAdd(G, row(ppAt + d + k1 - 1), 1); }
      else { G = gramNew(EQ_N); for (const x of rows) gramAdd(G, x, 1); }
      gd = d;
      const w = gramSolve(G, rows, tg);
      if (!w) continue;
      let e = 0, pw = 0;
      for (let k = 0; k < rows.length; k++) {
        let yr = 0, yi = 0;
        const x = rows[k];
        for (let i = 0; i < EQ_N; i++) { yr += w[2 * i] * x[2 * i] - w[2 * i + 1] * x[2 * i + 1]; yi += w[2 * i] * x[2 * i + 1] + w[2 * i + 1] * x[2 * i]; }
        e += (yr - tg[k][0]) ** 2 + (yi - tg[k][1]) ** 2; pw += tg[k][0] ** 2 + tg[k][1] ** 2;
      }
      const mse = e / pw;
      // Where the taps' energy sits, in symbols from the centre.
      let num = 0, den = 0;
      for (let i = 0; i < EQ_N; i++) { const q = w[2 * i] ** 2 + w[2 * i + 1] ** 2; num += q * (i - 2 * EQ_L) / 2; den += q; }
      const delay = num / (den || 1);
      fits.push({ mse, w, d, delay, off: Math.abs(delay) });
      if (fits.length % P3_SOLVE_STEP === 0) yield;
    }
    yield;
    // Among fits within PP_TIE of the best, the most centred taps.
    let best = null;
    const least = Math.min(...fits.map(f => f.mse));
    for (const f of fits) if (f.mse <= PP_TIE * least && (!best || f.off < best.off)) best = f;
    if (best) { this._ppRefine(r, ppAt, best, t, row); yield; }
    this._ppFit = best && { mse: best.mse, d: best.d, delay: best.delay };
    if (!best || best.mse > bound) return false;
    const eq = this._eq;
    eq.w.set(best.w);
    this._ppTaps = Float64Array.from(best.w);
    eq.c0.clear(); eq.c1.clear(); eq.base = NaN;
    // The rotator restarts from the fit's end, turning as it had learnt.
    t.th = t.dth * (r.idx - (end + best.d)); t.c = Math.cos(t.th); t.s = Math.sin(t.th);
    // A new output domain: reset the timing detector's power average.
    t.pow = 0; t.pz = null;
    // S's two points through the solved equaliser, named by parity; the S̄ direction
    // is resolved again below against them.
    const sbarAt = ppAt - P3.SBAR_SYMBOLS + best.d;
    const acc = [[0, 0], [0, 0]], cnt = [0, 0];
    for (let k = Math.max(EQ_L + 2, sbarAt - 48); k < sbarAt - 4; k++) {
      const x = this._eqRow(r.base, k);
      let yr = 0, yi = 0;
      for (let i = 0; i < EQ_N; i++) { yr += eq.w[2 * i] * x[2 * i] - eq.w[2 * i + 1] * x[2 * i + 1]; yi += eq.w[2 * i] * x[2 * i + 1] + eq.w[2 * i + 1] * x[2 * i]; }
      const th = -t.dth * (k - (end + best.d)), c = Math.cos(th), sn = Math.sin(th);
      const p = k & 1;
      acc[p][0] += yr * c - yi * sn; acc[p][1] += yr * sn + yi * c; cnt[p]++;
    }
    if (cnt[0] && cnt[1]) {
      r.a = [acc[0][0] / cnt[0], acc[0][1] / cnt[0]];
      r.b = [acc[1][0] / cnt[1], acc[1][1] / cnt[1]];
      delete r.eqB;
    }
    // The S̄ direction, resolved against the new references either side of where the fit put S̄.
    const p3 = this.p3;
    if (p3) {
      const rotAt = (k) => {
        const x = this._eqRow(r.base, k);
        let yr = 0, yi = 0;
        for (let i = 0; i < EQ_N; i++) { yr += eq.w[2 * i] * x[2 * i] - eq.w[2 * i + 1] * x[2 * i + 1]; yi += eq.w[2 * i] * x[2 * i + 1] + eq.w[2 * i + 1] * x[2 * i]; }
        const th = -t.dth * (k - (end + best.d)), c = Math.cos(th), sn = Math.sin(th);
        const z = [yr * c - yi * sn, yr * sn + yi * c];
        let rot = 0, bd = -Infinity;
        for (let q = 0; q < 4; q++) { const ref = this._eqTarget(r, q), dt = z[0] * ref[0] + z[1] * ref[1]; if (dt > bd) { bd = dt; rot = q; } }
        return rot;
      };
      let first = null;
      for (let k = sbarAt - 8; k <= sbarAt + 8 && first === null; k++) {
        const isS = q => q === 0 || q === 3;
        if (!isS(rotAt(k)) && isS(rotAt(k - 1)) && isS(rotAt(k - 2)) && !isS(rotAt(k + 1))) first = rotAt(k);
      }
      if (first !== null) {
        p3.sCount = Math.max(p3.sCount, 1);
        if (p3.sbarCount === 0) { p3.sbarCount = 1; p3.inS = false; }
        p3.runFirstRot = first;
        p3.parityKnown = false;
        this._resolveP3Parity(p3);
      }
    }
    // Trained: the fine step, and the rate's error after EQ_SETTLE more symbols.
    eq.trained = EQ_COARSE;
    eq.epsSum = 0; eq.epsN = 0;
    return true;
  }

  /** Rotation `rot` of S's reference: r.a by quarter turns in S's own direction. */
  _eqTarget(r, rot) {
    if (!r.eqB) {
      const a = r.a, b = r.b;
      const p = [-a[1], a[0]], m = [a[1], -a[0]];               // a·j and a·(−j)
      const dp = (b[0] - p[0]) ** 2 + (b[1] - p[1]) ** 2, dm = (b[0] - m[0]) ** 2 + (b[1] - m[1]) ** 2;
      r.eqB = dp < dm ? p : m;
    }
    const a = r.a, b = r.eqB;
    switch (rot) {
      case 0: return a;
      case 3: return b;
      case 2: return [-a[0], -a[1]];
      default: return [-b[0], -b[1]];
    }
  }

  /** One normalised-LMS step toward `ti, tq`, for the symbol _eqApply last produced. */
  _eqUpdate(ti, tq, mu) {
    const eq = this._eq, x = eq.x, w = eq.w;
    const ei = ti - eq.y[0], eq_ = tq - eq.y[1];
    let p = 1e-12;
    for (let k = 0; k < 2 * EQ_N; k++) p += x[k] * x[k];
    const g = mu / p;
    for (let k = 0; k < 2 * EQ_N; k += 2) {
      // w += mu · e · conj(x) / |x|²
      w[k]     += g * (ei * x[k] + eq_ * x[k + 1]);
      w[k + 1] += g * (eq_ * x[k] - ei * x[k + 1]);
    }
  }

  // pos for symbol idx in integer SPS_P steps, not idx·SPS.
  _symPos(base, idx) {
    const ph = ((idx % SPS_Q) + SPS_Q) % SPS_Q;
    return base + ph * SPS + ((idx - ph) / SPS_Q) * SPS_P;
  }

  _symAt(base, idx) { return this._symInto(base, idx, [0, 0]); }

  /** _symAt into a caller's pair: the timing searches keep nothing. */
  _symInto(base, idx, out) {
    const ph = ((idx % SPS_Q) + SPS_Q) % SPS_Q, m = (idx - ph) / SPS_Q;
    const bk = this._symBank(base);
    const w = bk.W[ph], n0 = bk.N0[ph] + m * SPS_P;
    const B = this.rxBase, I = this.rxI, Q = this.rxQ;
    const lo = Math.max(0, B - n0);
    const hi = Math.min(bk.LEN[ph] - 1, B + this.rxLen - 1 - n0);
    let ai = 0, aq = 0;
    for (let j = lo; j <= hi; j++) { const p = w[j], k = n0 + j - B; ai += I[k] * p; aq += Q[k] * p; }
    out[0] = ai; out[1] = aq;
    return out;
  }

  /** |y| for one symbol, allocating nothing (the timing searches' inner loop). */
  _symMag(base, idx) {
    const s = this._symInto(base, idx, this._symScratch);
    return Math.sqrt(s[0] * s[0] + s[1] * s[1]);
  }

  /**
   * The AGC: detectors are set at our own level, and a far end 20 dB down was under
   * Phase 2's. Follows RMS above AGC_FLOOR, never attenuates, frozen once Phase 2 settles.
   */
  _agc(f32) {
    if (this._agcGain == null) { this._agcGain = 1; this._agcMs = 0; }
    const adapt = this._p2 && !this._p2.settled;
    if (!adapt && this._agcGain === 1) return f32;
    const out = new Float32Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const x = f32[i];
      if (adapt) {
        const ms = this._agcMs + AGC_A * (x * x - this._agcMs);
        this._agcMs = ms;
        // Only within AGC_HOLD of the recent peak: a fading signal drove the gain to 50.
        this._agcPeak = Math.max(ms, (this._agcPeak || 0) * AGC_PEAK_DECAY);
        if (ms > AGC_FLOOR * AGC_FLOOR && ms > this._agcPeak * AGC_HOLD) {
          this._agcGain = Math.min(AGC_MAX, Math.max(1, AGC_TARGET / Math.sqrt(ms)));
        }
      }
      out[i] = x * this._agcGain;          // held from Phase 2's end onward
    }
    return out;
  }

  /** Per sample, the length of the constant tiny-value run it ends (DROP_MIN); carried across blocks. */
  _dropRuns(f32) {
    const runs = new Int32Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const x = f32[i];
      if (x === this._dropVal && Math.abs(x) < DROP_LEVEL) this._dropRun++;
      else { this._dropVal = x; this._dropRun = 1; }
      runs[i] = this._dropRun;
    }
    return runs;
  }

  receiveAudio(f32) {
    const runs = this._dropRuns(f32);
    f32 = this._agc(f32);
    // §11.2's detectors, until Phase 2 settles.
    if (this._p2 && !this._p2.settled) this._p2Receive(f32);
    // §11.6.2: a renegotiation that does not come back is a retrain.
    if (this._reneg && !this._renegInData && this._ecRx - this._reneg.at > RN_TIMEOUT) this._beginRetrain('renegotiation failed');
    else if (this._reneg && !this._renegInData && !this._reneg.initiating && this._reneg.rxStarted && !this._reneg.txStarted &&
             this._ecRx - this._reneg.at > RN_S_ANSWER) this._renegTx();
    for (let i = 0; i < f32.length; i++) {
      const en = this._ecRx++;
      let s = f32[i];
      // Read per sample: a retrain begun in this block replaces the span.
      const e = this._ecSpan;
      if (this._ecOn) {
        if (this._ecState === 'before' && e.trnStart != null && en >= e.trnStart) { this._ec.beginTraining(() => e.searchFrom); this._ecState = 'training'; }
        if (this._ecState === 'training' && e.trnEnd != null && en >= e.trnEnd) { this._ec.endTraining(); this._ecState = 'held'; }
        s = this._ec.process(en, s);
        // Our own Phase 3 and its echo tail: nothing to hear.
        if (e.start != null && en >= e.start && (e.end == null || en < e.end + EC_GUARD)) s = 0;
      }
      // From Phase 3 on: §11.3.2 / §11.4.2 retrain, and the far end may begin one there.
      if ((this._ready || (this._p2 && this._p2.settled)) && !this._retraining && !this._noRetrain && this._retrainWatch(s)) {
        this._ownStepDown = false;
        this._beginRetrain('far end');
        if (this._p2 && !this._p2.settled) this._p2Receive(f32.subarray(i + 1));
        // The rest of the block goes to Phase 2's detectors.
      }
      // A dropout holds the burst; past DROP_MAX it is a silence.
      const run = runs[i];
      const drop = this.rxOn && run >= DROP_MIN;
      if (drop && run > DROP_MAX) { this.rxLevel = 0; this.rxLow = RX_HANG + 1; }
      else if (drop) {
        const at = this.rxBase + this.rxLen, d = this._drops, last = d[d.length - 1];
        if (run === DROP_MIN || !last) { d.push([at - (run - 1), at]); this.dropouts++; }
        else last[1] = at;
      } else this.rxLevel += RX_A * (Math.abs(s) - this.rxLevel);
      const p3 = this.rxPhase === 'phase3';
      if (p3 && this.rxOn) this.rxPeak = Math.max(this.rxLevel, (this.rxPeak || 0) * RX_PEAK_DECAY);
      const lo = p3 && this.rxOn ? Math.max(RX_LO, RX_LO_REL * this.rxPeak) : RX_LO;
      if (drop) { /* held */ }
      else if (this.rxLevel > RX_HI && !(p3 && this.rxOn && this.rxLevel < lo)) { this.rxOn = true; this.rxLow = 0; }
      else if (this.rxLevel < lo && this.rxOn) { this.rxLow++; }
      if (this.rxOn) {
        if (this.rxLen === this.rxCap) this._growRx();
        const ci = carIdx(this.rxBase + this.rxLen), L = this.rxLen++;
        this.rx[L] = s;
        this.rxI[L] = s * CAR_COS[ci] * 2;
        this.rxQ[L] = -s * CAR_SIN[ci] * 2;
      }
      if (this.rxOn && this.rxLow > RX_HANG) {
        this._process();
        if (this._rxData) { this._rxRelease(true); this._uartConsume(); }
        // A silence ends Phase 3 only after every S-to-S̄ its procedure has: V.90's
        // analogue modem falls silent mid-Phase 3 (§9.3.2.4).
        this.rxOn = false; this.rxPeak = 0;
        this._resetRx();
      }
    }
    if (this.rxOn) this._process();
  }

  /**
   * The S-to-S̄ transition (§11.3.1.1.1). S and S̄ share a differential signature, so
   * the reference is absolute (`_sRef`, from S's head): the transition is where both
   * parities correlate negatively. Forward-only (`_sHuntPos`), or quadratic.
   */
  _huntSbar() {
    const CONFIRM = 16;                 // symbols of S structure required before trusting it
    const need = Math.ceil((CONFIRM + 4) * SPS + SPAN * SPS);
    if (this.rxLen < need) return;

    // A rejected candidate is stepped past at once.
    while (!this._sRef) {
      // Onset, then the timing search: S is constant-modulus, so maximise magnitude.
      const onset = this._scanOnset();
      if (onset < 0) return;
      // Judged once its window is in, and stepped past if it fails.
      if (onset + (CONFIRM + 4) * SPS + SPAN * SPS >= this.rxLen) return;
      const reject = () => { this._onsetHit = Math.ceil(onset + 4 * SPS); };
      // Coarse to fine: 1/8 symbol across ±2, then 1/64 around the best (50 positions).
      const score = (bo) => { let sc = 0; for (let k = 0; k < 12; k++) sc += this._symMag(bo, k); return sc; };
      let best = onset, bestScore = -1;
      const lo = Math.max(0, onset - 2 * SPS);
      for (let m = 0; lo + m * SPS / 8 <= onset + 2 * SPS; m++) {
        const bo = lo + m * SPS / 8, sc = score(bo);
        if (sc > bestScore) { bestScore = sc; best = bo; }
      }
      const centre = best;
      for (let m = -8; m <= 8; m++) {
        const bo = centre + m * SPS / 64;
        if (m === 0 || bo < lo || bo > onset + 2 * SPS) continue;
        const sc = score(bo);
        if (sc > bestScore) { bestScore = sc; best = bo; }
      }
      // Confirm S by what a linear line leaves of it: a two-symbol period, two
      // states, and a mean beside their half-difference (a 180° alternation has none).
      const sIQ = [];
      for (let j = 0; j < CONFIRM; j++) sIQ.push(this._symAt(best, j));
      let pw = 0;
      for (const v of sIQ) pw += v[0] * v[0] + v[1] * v[1];
      pw /= CONFIRM;
      if (pw < 1e-12) { reject(); continue; }
      let rep = 0;
      for (let j = 2; j < CONFIRM; j++) rep += (sIQ[j][0] - sIQ[j - 2][0]) ** 2 + (sIQ[j][1] - sIQ[j - 2][1]) ** 2;
      if (rep / (CONFIRM - 2) > 0.05 * pw) { reject(); continue; }
      {
        const ev = [0, 0], od = [0, 0];
        for (let j = 0; j < CONFIRM; j++) { const t = (j & 1) ? od : ev; t[0] += sIQ[j][0]; t[1] += sIQ[j][1]; }
        const h = CONFIRM / 2;
        const mean = Math.hypot(ev[0] + od[0], ev[1] + od[1]) / (2 * h), diff = Math.hypot(ev[0] - od[0], ev[1] - od[1]) / (2 * h);
        if (diff * diff < 0.1 * pw || mean < 0.25 * diff || mean > 4 * diff) { reject(); continue; }
      }
      const mAvg = Math.sqrt(pw);
      // Each parity's mean is the channel's view of S's two points.
      const acc = [[0, 0], [0, 0]], cnt = [0, 0];
      for (let j = 0; j < CONFIRM; j++) {
        const p = j & 1; acc[p][0] += sIQ[j][0]; acc[p][1] += sIQ[j][1]; cnt[p]++;
      }
      // A new reference absorbs the phase; the learnt turn carries on.
      { const t = this._trk(); t.th = 0; t.c = 1; t.s = 0; t.acc = 0; }
      this._sRef = {
        base: best, idx: CONFIRM,
        a: [acc[0][0] / cnt[0], acc[0][1] / cnt[0]],
        b: [acc[1][0] / cnt[1], acc[1][1] / cnt[1]],
      };
      this._sMag = mAvg;
      // A later burst keeps PP's solved equaliser: the line is the same (BinModem's reacquire).
      if (this._ppTaps) this._eqFromSolved(this._sRef);
    }

    // Classify every symbol against the four rotations of point 0 (S gives two, their
    // negations the others), tracking timing and carrier from here (_trkTiming, _trkPhase).
    const r = this._sRef;
    const end = this.rxBase + this.rxLen - 1;
    let taken = 0;
    for (;;) {
      // PP's solve, a step a block: nothing after it is read until it is done.
      if (this._p3Job) {
        const j = this._p3Job;
        if (j.p3 !== this.p3) this._p3Job = null;
        else { const st = j.gen.next(); if (!st.done) return; this._p3Job = null; j.done(st.value); }
      }
      if (++taken > P3_CATCHUP) return;
      // The equaliser reads EQ_L ahead: wait for those symbols.
      const pos = this._symPos(r.base, r.idx + EQ_L);
      if (pos + SPAN / 2 * SPS >= end) return;
      const s = this._trkDerotate(this._eqApply(r.base, r.idx), this._trkY || (this._trkY = [0, 0]));
      r.idx++;

      // ref[0] and ref[3] are S's two points; S̄'s are their negations (§10.1.3.7).
      let bestRot = 0, bestDot = -Infinity, bestRef = r.a;
      for (let rot = 0; rot < 4; rot++) {
        const ref = (rot === 0) ? r.a : (rot === 3) ? r.b
                  : (rot === 2) ? [-r.a[0], -r.a[1]] : [-r.b[0], -r.b[1]];
        const dot = s[0] * ref[0] + s[1] * ref[1];
        if (dot > bestDot) { bestDot = dot; bestRot = rot; bestRef = ref; }
      }
      // Train on clear points only, toward the ideal point (on a filtered path r.b is
      // not r.a turned 90°, and aiming at both floored at 0.012).
      {
        const t = this._eqTarget(r, bestRot);
        const ei = t[0] - s[0], eq = t[1] - s[1];
        const r2 = t[0] * t[0] + t[1] * t[1];
        const e2 = ei * ei + eq * eq;
        const lost = this._inDrop(r.base, r.idx - 1);
        if (e2 < EQ_GATE * r2 && !lost) {
          const eqs = this._eq;
          const tf = this._trkRotate(t[0], t[1]);
          this._eqUpdate(tf[0], tf[1], eqs.trained < EQ_COARSE ? EQ_MU_TRAIN : EQ_MU_FINE);
          if (++eqs.trained > EQ_COARSE + EQ_SETTLE) { eqs.epsSum += e2 / r2; eqs.epsN++; }
        }
        // The carrier loop's own looser gate (TRK_GATE): angle and rough radius.
        const pa = Math.atan2(t[0] * s[1] - t[1] * s[0], t[0] * s[0] + t[1] * s[1]);
        const rr = (s[0] * s[0] + s[1] * s[1]) / r2;
        const near = !lost && Math.abs(pa) < TRK_GATE && rr > 0.4 && rr < 2.5;
        if (near) this._trkPhase(pa);
        r.nb = this._trkTiming(r.base, s, near ? t : null);
      }
      r.base = r.nb;
      this._p3Symbol(bestRot, r.idx - 1);
      if (this.rxPhase !== 'phase3') return;    // E was read: data mode has the rest
      // §10.1.3.5: after MD the far end may resume on any timing phase, so near MD's
      // end S is hunted afresh; the counts carry on.
      const p3 = this.p3;
      if (p3 && this.peerMdSymbols > 0 && p3.sbarCount === 1 && !p3.mdRehunt && p3.lastSbarEnd != null &&
          r.idx >= p3.lastSbarEnd + this.peerMdSymbols - MD_REHUNT_EARLY) {
        p3.mdRehunt = true;
        const at = Math.floor(this._symPos(r.base, r.idx)) - this.rxBase;
        this._sRef = null;
        // And the equaliser, trained at the old timing phase.
        this._eqReset();
        this._onsetHit = Math.max(0, at);
        p3.dec.prev = null; p3.anchor = null; p3.runKind = null; p3.runLen = 0;
        p3.lastRot = -1; p3.parityKnown = false;
        p3.rawHist = []; p3.rawS = 0; p3.rawDip = null;
        return;
      }
      this._rawSbar(r, r.idx - 1);
      const pp = this.p3 && this.p3.ppAt;
      if (pp != null && !this.p3.ppSolved && r.idx >= pp + PP_SKIPPED + PP_SOLVED + PP_SEARCH + 2) {
        this.p3.ppSolved = true;
        const d = [];
        for (let k = -PP_SEARCH; k <= PP_SEARCH; k++) d.push(k);
        const p3 = this.p3;
        this._p3Job = { p3, gen: this._p3SolveSteps(r, pp, d), done: (solved) => { if (!solved) p3.ppWide = true; } };
      }
      if (pp != null && this.p3.ppWide && r.idx >= pp + PP_SKIPPED + PP_SOLVED + PP_WIDE + 2) {
        this.p3.ppWide = false;
        const d = this._ppWideCandidates(r, pp);
        if (this._ppFit && !d.includes(this._ppFit.d)) d.push(this._ppFit.d);
        this._p3Job = { p3: this.p3, gen: this._p3SolveSteps(r, pp, d, PP_NOISY), done: () => {} };
      }
    }
  }

  /** Which S-to-S̄ PP follows: the second with MD declared (§10.1.3.5), else the first. */
  _ppSbar() { return this.peerMdSymbols > 0 ? 2 : 1; }

  /** The S-to-S̄ transition, found; `ppAt` is where PP would begin after this S̄. */
  _p3SbarFound(p, ppAt) {
    p.sbarCount++;
    p.inS = false;
    p.sEnd = null;
    p.lastSbarEnd = ppAt;
    // PP's start for the solve; overrules the raw detector.
    if (p.sbarCount === this._ppSbar() && !p.ppSolved) p.ppAt = ppAt;
    this._resolveP3Parity(p);
    // §11.6.1.2.2: the responder's own S, S̄, TRN and MP follow the transition.
    if (this._reneg && !this._reneg.txStarted) this._renegTx();
  }

  /**
   * One classified Phase 3 symbol: the S/S̄ alternation (0/3, 2/1) and the
   * differential bits of J, J′ and Ja. A minimum run length separates S from training.
   */
  _p3Symbol(rot, symIdx) {
    const p = this.p3;
    const isS = (rot === 0 || rot === 3), isSbar = (rot === 1 || rot === 2);
    const kind = isS ? 's' : isSbar ? 'sbar' : null;

    // Where a confirmed S run ends: the window the tolerant S̄ test below reads.
    if (p.runKind === 's' && p.runLen >= P3_RUN_CONFIRM && kind !== 's') { p.sEnd = symIdx; p.sbarSeen = 0; }
    if (p.sEnd != null && p.inS) {
      const k = symIdx - p.sEnd;
      if (k < SBAR_TOL_WIN) { if (isSbar) p.sbarSeen++; }
      else if (k === SBAR_TOL_WIN) {
        // The tolerant S̄: a Conexant's came through with two symbols misread.
        if (p.sbarSeen >= SBAR_TOL_MIN) this._p3SbarFound(p, p.sEnd + P3.SBAR_SYMBOLS);
        p.sEnd = null;
      }
    }

    // The rotation must change: two identical rotations are not S.
    if (kind && kind === p.runKind && rot !== p.lastRot) p.runLen++;
    else { p.runKind = kind; p.runLen = 1; p.runFirstRot = rot; }
    p.lastRot = rot;

    if (p.runLen === P3_RUN_CONFIRM) {
      if (p.runKind === 's') {
        p.sCount++;
        p.inS = true;
      } else if (p.runKind === 'sbar' && p.inS) {
        // §11.3.1.1.1 / §9.3.1.4: a confirmed S̄ run after a confirmed S run.
        this._p3SbarFound(p, symIdx - (P3_RUN_CONFIRM - 1) + P3.SBAR_SYMBOLS);
      }
    }

    // Ja (§8.3.1) and J (§10.1.3.3) on one decode; self-synchronising, no state needed.
    const ib = p.dec.bits(p.reflect ? (3 - rot) & 3 : rot);
    if (ib) {
      for (const bit of ib) {
        const reg = p.des3;
        const ob = bit ^ reg[this._rxTap] ^ reg[22];
        reg.unshift(bit); reg.pop();
        // Every symbol after the first yields two bits: one anchor maps bits to symbols.
        if (!p.anchor) p.anchor = { abs: p.trimmed + p.bits.length, sym: symIdx };
        p.bits.push(ob);
        if (p.parityKnown) this._huntJ(ob);
      }
      // Bounded: nothing needs more than one descriptor.
      if (p.bits.length > P3_BIT_CAP) {
        const drop = p.bits.length - P3_BIT_CAP;
        p.bits.splice(0, drop); p.trimmed += drop;
      }
      if (this._reneg && !p.parityKnown) this._altBits(p, rot, symIdx);
      this._huntMP();
      this._huntE();
    }
  }

  /** §11.6 with S̄ lost leaves the reflection unknown: the other one's bits, decoded alongside. */
  _altBits(p, rot, symIdx) {
    const a = p.alt || (p.alt = { dec: new P3.JDecoder(), des3: new Array(23).fill(0), bits: [], trimmed: p.trimmed, anchor: null, scan: p.trimmed });
    const ib = a.dec.bits(p.reflect ? rot : (3 - rot) & 3);
    if (!ib) return;
    for (const bit of ib) {
      const ob = bit ^ a.des3[this._rxTap] ^ a.des3[22];
      a.des3.unshift(bit); a.des3.pop();
      if (!a.anchor) a.anchor = { abs: a.trimmed + a.bits.length, sym: symIdx };
      a.bits.push(ob);
    }
    if (a.bits.length > P3_BIT_CAP) { const drop = a.bits.length - P3_BIT_CAP; a.bits.splice(0, drop); a.trimmed += drop; }
  }

  /** J (§10.1.3.3): two repetitions of a Table 18 pattern. */
  _huntJ(bit) {
    const p = this.p3;
    p.jWin = ((p.jWin << 1) | bit) >>> 0;
    p.jHave = Math.min(32, (p.jHave || 0) + 1);
    if (!this._peerJ && p.jHave === 32) {
      if (p.jWin === J_WIN_4) this._peerJ = 4;
      else if (p.jWin === J_WIN_16) this._peerJ = 16;
    }
  }

  /**
   * E (§10.1.3.2): 20 ones after the acknowledging MP′ (§11.4.1.1.3) or CP′ (§9.4.2.4),
   * which the hunts cut from the ring. B1 begins on the symbol after.
   */
  _huntE() {
    const p = this.p3;
    if (this.rxPhase !== 'phase3' || !p.anchor || !this._eArmed()) return;
    if (p.eScan == null || p.eScan < p.trimmed) { p.eScan = p.trimmed; p.eRun = 0; }
    const end = p.trimmed + p.bits.length;
    for (; p.eScan < end; p.eScan++) {
      p.eRun = p.bits[p.eScan - p.trimmed] ? p.eRun + 1 : 0;
      if (p.eRun === V34Phase4.E_BITS) {
        this._peerE = true;
        const sym = p.anchor.sym + Math.floor((p.eScan - p.anchor.abs) / 2);
        this._enterDataRx(sym + 1);
        return;
      }
    }
  }

  /** Whether the far end's acknowledgement has arrived, so that E may follow. */
  _eArmed() {
    if (this._p4) return !!(this._p4.ackSeen && this._p4.ackSeen());
    return !!this.peerMPPrime;
  }

  /** Data from symbol `b1`: S's timing and gain carry on (§10.1.3's NOTE), dividing onto the lattice. */
  _enterDataRx(b1) {
    const r = this._sRef;
    if (!r) return;
    const tx = P3.rotCW(P3.POINT0, this.p3.reflect ? 3 : 0);
    this._useRate('rx');
    const t2 = (tx.i * tx.i + tx.q * tx.q) * this._rxD.p3GainS;   // the received rate's lattice
    // g = received / transmitted, complex.
    this.gr = (r.a[0] * tx.i + r.a[1] * tx.q) / t2;
    this.gi = (r.a[1] * tx.i - r.a[0] * tx.q) / t2;
    this.g2 = this.gr * this.gr + this.gi * this.gi || 1e-9;
    this.base = r.base;
    this.symIdx = b1;
    this.rxPts = [];
    this.rxFrameIdx = 0;
    this.rxCoder.reset();
    // The trellis starts at state 0 and V0's count at B1, as the encoder does.
    this._vit = new V34Viterbi(this._rxD.cfg.J, this._rxD.cfg.P);
    this._vitHard = [];
    this._vitLost = [];      // per point: whether it read a dropout (_inDrop)
    this._frameLost = false;
    this.des.fill(0);
    this.outbits = [];
    this._rxHold = [];
    this.uState = 'hunt'; this.uArmed = false; this.uMarks = 0;
    this._rxData = true;
    this._rxErrFast = 0; this._clamp104 = false; this._rxErrSlow = 0; this._unsat = 0; this._marginal = 0;
    this.acq = true;
    this.rxPhase = 'data';
    this._sw = null;
    this._startupRetrains = 0;
    this._rateSetAt = this._ecRx; this._better = 0;
    // A step up that came back: the far receiver is the limit.
    if (this._forwardFrom != null) {
      this._forwardBackoff = this._rxD.bitRate <= this._forwardFrom ? (this._forwardBackoff || 1) * 2 : 1;
      this._forwardFrom = null;
    }
    // A start-up retrain comes back to nothing: `ready` follows.
    if (this._retraining) { this._retraining = false; this._reneg = null; if (this._ready) this.emit('retrained', { bps: this._rate }); }
    if (!this._ready) { this._ready = true; this.emit('ready', { bps: this._rate, remoteDetected: true }); }
  }

  /** §11.4's MP in the same stream (§10.1.3.9's 4-point form); the CRC rejects TRN. Not V.90's analogue. */
  /** An MP (Type 0 or 1) CRC-checked in `b` from `from`; `seen(scanned)` keeps the cursor. */
  _findMP(b, from, seen) {
    const hit = V34Phase4.findSequence(b, from, V34Phase4.MP_BITS, 17, (at) => {
      if (b[at + 18] === 1) {
        if (at + V34Phase4.MP1_BITS > b.length) return null;
        return V34Phase4.mp1CrcBits(b, at) === V34Phase4.getUInt(b, at + V34Phase4.MP1_CRC_START + 1, at + V34Phase4.MP1_CRC_START + 16);
      }
      return V34Phase4.mpCrcBits(b, at) === V34Phase4.getUInt(b, at + V34Phase4.MP_CRC_START + 1, at + V34Phase4.MP_CRC_START + 16);
    });
    seen(hit.scanned);
    return hit;
  }

  _huntMP() {
    // Kept running past the first MP, for MP′.
    if (this._p4 || this.peerMPPrime) return;
    const p = this.p3;
    if (p && p.alt && !p.parityKnown && this._findMP(p.alt.bits, p.alt.scan - p.alt.trimmed, (s) => { p.alt.scan = s + p.alt.trimmed; }).at >= 0) {
      // The other reflection reads an MP: it is the far end's.
      Object.assign(p, { reflect: !p.reflect, dec: p.alt.dec, des3: p.alt.des3, bits: p.alt.bits, trimmed: p.alt.trimmed, anchor: p.alt.anchor, parityKnown: true, alt: null });
      this._mpScan = p.trimmed;
    }
    const b = p && p.bits;
    if (!b) return;
    let N = V34Phase4.MP_BITS;
    // CRC'd in place from a cursor that never revisits: TRN opens a sync at every bit.
    // Type 0 or 1 by bit 18 (a Conexant sends Type 1, Table 21).
    let len = N;
    const hit = V34Phase4.findSequence(b, this._mpScan - p.trimmed, N, 17, (at) => {
      if (b[at + 18] === 1) {
        if (at + V34Phase4.MP1_BITS > b.length) return null;
        len = V34Phase4.MP1_BITS;
        return V34Phase4.mp1CrcBits(b, at) ===
          V34Phase4.getUInt(b, at + V34Phase4.MP1_CRC_START + 1, at + V34Phase4.MP1_CRC_START + 16);
      }
      len = N;
      return V34Phase4.mpCrcBits(b, at) ===
        V34Phase4.getUInt(b, at + V34Phase4.MP_CRC_START + 1, at + V34Phase4.MP_CRC_START + 16);
    });
    this._mpScan = hit.scanned + p.trimmed;
    if (hit.at < 0) return;
    const mp = V34Phase4.parseMP(b.slice(hit.at, hit.at + len));
    N = len;
    if (mp.type !== 0 && mp.type !== 1) return;
    this._acceptMP(mp);
    if (mp.ack) this.peerMPPrime = mp;
    const drop = hit.at + N;
    b.splice(0, drop); p.trimmed += drop;
    this._mpScan = p.trimmed;
  }

  _process() {
    // Phases 3 and 4 until E; data at B1 on the same timing.
    if (this.rxPhase === 'phase3') { this._huntSbar(); return; }

    // Data mode is entered from Phase 4 at B1 and nowhere else.
    if (!this.acq) return;

    while (true) {
      const pos = this._symPos(this.base, this.symIdx + EQ_L);
      const end = this.rxBase + this.rxLen - 1;
      if (pos + SPAN / 2 * SPS >= end) break;
      const s = this._trkDerotate(this._eqApply(this.base, this.symIdx), this._trkY || (this._trkY = [0, 0]));
      const xI = (s[0] * this.gr + s[1] * this.gi) / this.g2;
      const xQ = (s[1] * this.gr - s[0] * this.gi) / this.g2;
      // The nearest odd lattice point.
      const pt = { i: sliceOdd(xI), q: sliceOdd(xQ) };
      // The gain is followed decision-directed; a dropout symbol teaches nothing.
      const lost = this._inDrop(this.base, this.symIdx);
      if (lost) this.base = this._trkTiming(this.base, null, null);
      else {
        // The level only: the carrier tracker owns the phase.
        const pp = pt.i * pt.i + pt.q * pt.q;
        const k = 1 + RX_GAIN_MU * ((xI * pt.i + xQ * pt.q) / pp - 1);
        this.gr *= k; this.gi *= k;
        this.g2 = this.gr * this.gr + this.gi * this.gi || 1e-9;
        // The equaliser decision-directed, and the carrier tracker on the decision.
        const tf = this._trkRotate(this.gr * pt.i - this.gi * pt.q, this.gr * pt.q + this.gi * pt.i);
        this._eqUpdate(tf[0], tf[1], EQ_MU_DATA);
        this._trkPhase((xQ * pt.i - xI * pt.q) / pp);
        this.base = this._trkTiming(this.base, [xI, xQ], [pt.i, pt.q]);
        const e2 = ((xI - pt.i) ** 2 + (xQ - pt.q) ** 2) / 2;
        this._rxErrFast += (e2 - this._rxErrFast) / RX_CLAMP_N;
        if (this._rxErrFast > RX_CLAMP_ON) this._clamp104 = true;
        else if (this._rxErrFast < RX_CLAMP_OFF) this._clamp104 = false;
        this._rxErrSlow += (e2 - this._rxErrSlow) / RX_UNSAT_N;
        this._unsat = this._rxErrSlow > RX_UNSAT ? this._unsat + 1 : 0;
        this._marginal = this._rxErrSlow > RX_FALLBACK ? (this._marginal || 0) + 1 : 0;
        // Marginal for half a second first: step down; swamped at once: retrain.
        if (this._marginal > BAUD && !this._retraining && !this._noRetrain && this._unsat < this._marginal - BAUD / 2) {
          this._marginal = 0;
          if (this._stepDown()) return;
        }
        if ((this.symIdx & (RX_FORWARD_EVERY - 1)) === 0 && this._ownStepDown && this._rxD.bitRate < this._configuredRate &&
            !this._retraining && !this._noRetrain && this._unsat === 0 && this._marginal === 0) {
          const to = this._dataCap(RX_FORWARD_MARGIN);
          this._better = to > this._rxD.bitRate ? (this._better || 0) + RX_FORWARD_EVERY : 0;
          const gap = RX_CHANGE_GAP_S * SR * (this._forwardBackoff || 1);
          if (this._better > RX_FORWARD_S * BAUD && this._ecRx - (this._rateSetAt || 0) > gap) {
            this._better = 0;
            this._forwardFrom = this._rxD.bitRate;
            this._beginReneg(true, to); this._renegTx();
          }
        }
        if (this._unsat > BAUD && !this._retraining && !this._noRetrain) { this._ownStepDown = true; this._beginRetrain('unsatisfactory'); return; }
      }
      {
        if ((!this._noRetrain || this._renegInData) && !(this._reneg && this._reneg.rxStarted) && this._sInData(xI, xQ)) {
          if (!this._reneg) this._ownStepDown = this._beginReneg(false);
          this._clamp104 = true;
          this._renegRx();
          return;
        }
      }
      this.symIdx++;
      // The frame decoder takes Viterbi's points (VIT_DEPTH late); the loops keep the slicer's.
      this._vit.push([xI, xQ]);
      this._vitHard.push(pt); this._vitLost.push(lost);
      while (this._vit.out.length) this._rxPoint(this._vit.out.shift(), this._vitHard.shift(), this._vitLost.shift());

      const drop = Math.floor(this.base + (this.symIdx - SPAN - RN_REWIND) * SPS) - this.rxBase;
      if (drop > 512) this._dropRx(drop);
    }
  }

  /** A rate the line holds with margin, a rung down at least; none left is a retrain. True if retraining. */
  _stepDown() {
    const cur = this._rxD.bitRate;
    let to = this._dataCap(RX_DOWN_MARGIN);
    if (to >= cur) to = ladder().filter((r) => r < cur && r <= this._configuredRate).pop();
    this._ownStepDown = true;
    if (to == null) { this._beginRetrain('unsatisfactory'); return true; }
    this._beginReneg(true, to); this._renegTx();
    return false;
  }

  /** Whether the last RN_S_HELD data-mode points have been S's alternation. */
  _sInData(xI, xQ) {
    const w = this._sw || (this._sw = { h: [[0, 0], [0, 0]], rep: 1, turn: 0, pow: 1, held: 0 });
    const [a1, a2] = w.h;
    const pw = xI * xI + xQ * xQ;
    w.rep += (((xI - a2[0]) ** 2 + (xQ - a2[1]) ** 2) - w.rep) / RN_S_N;
    w.turn += (((xI - a1[0]) ** 2 + (xQ - a1[1]) ** 2) - w.turn) / RN_S_N;
    w.pow += (pw - w.pow) / RN_S_N;
    w.h = [[xI, xQ], a1];
    const s = w.rep < RN_S_REP * w.pow && w.turn > RN_S_TURN * w.pow;
    w.held = s ? w.held + 1 : 0;
    return w.held >= RN_S_HELD;
  }

  /** One decided data-mode point into the frame decoder (`hard` if it fell off the constellation). */
  _rxPoint(decided, hard, lost) {
    if (lost) this._frameLost = true;
    let pt = decided;
    if (this._rxD.cfg.labelOf(invRot(pt).rep) < 0) pt = hard;
      // Still off it: replaced by label 0 in its rotation, not dropped — frames count
      // from B1 (§9.4), and a dropped point misaligned every frame after.
    if (this._rxD.cfg.labelOf(invRot(pt).rep) < 0) { pt = P3.rotCW(this._rxD.cfg.quarter[0], invRot(pt).rot); this.strayPoints = (this.strayPoints || 0) + 1; }
    this.rxPts.push(pt);
    if (this.rxPts.length === SYMS_PER_FRAME) {
      // The frame's parity from the SWP counter, aligned to the far TX's. B1 (§10.1.3.1)
      // settles the descrambler and is not handed to the UART.
      const rcfg = this._rxD.cfg;
      const inB1 = this.rxFrameIdx < rcfg.P;
      const high = rcfg.isHighFrame(this.rxFrameIdx++);
      const fbits = this.rxCoder.decodeFrame(this.rxPts, high);
      this.rxPts = [];
      const held = [];
      for (let b = 0; b < fbits.length; b++) {
        const bit = fbits[b];
        const r = this.des; const ob = bit ^ r[this._rxTap] ^ r[22]; r.unshift(bit); r.pop();
        // A dropout frame carries marks, as with no carrier.
        if (!inB1) held.push(this._clamp104 || this._frameLost ? 1 : ob);
      }
      this._frameLost = false;
      // Held RN_REWIND symbols: a renegotiation S found late is dropped (_renegRx).
      if (held.length) this._rxHold.push({ sym: this.symIdx, bits: held });
      this._rxRelease(false);
      // After B1's marks, the UART is armed for the next bit.
      if (inB1 && this.rxFrameIdx === rcfg.P) { this.uState = 'hunt'; this.uArmed = true; this.uMarks = UART_ARM_MARKS; }
      this._uartConsume();
    }
  }

  /** Held data-mode bits to the UART: those RN_REWIND symbols old, or all. */
  _rxRelease(all) {
    const h = this._rxHold;
    while (h.length && (all || h[0].sym <= this.symIdx - RN_REWIND)) for (const b of h.shift().bits) this.outbits.push(b);
  }

  _uartConsume() {
    if (this._link) { while (this.outbits.length) { const b = this.outbits.shift(); if (this._rxData) this._link.feedBit(b); } return; }
    while (this.outbits.length) {
      const bit = this.outbits.shift();
      if (this.uState === 'hunt') {
        if (bit === 1) { if (!this.uArmed && this.uMarks < 255 && ++this.uMarks >= UART_ARM_MARKS) this.uArmed = true; }
        else if (this.uArmed) { this.uState = 'data'; this.uBit = 0; this.uByte = 0; }
      } else if (this.uState === 'data') {
        this.uByte |= (bit << this.uBit); this.uBit++;
        if (this.uBit === 8) this.uState = 'stop';
      } else {
        if (bit === 1) { this._rxByte(this.uByte & 0xff); this.uState = 'hunt'; }
        else { this.uState = 'hunt'; this.uArmed = false; this.uMarks = 0; }
      }
    }
  }

  _rxByte(b) {
    if (this._rxData) this.emit('data', Buffer.from([b]));
  }

  /** The fastest rate our receiver can take from its training (RATE_SIGMA2_MAX), at most the configured; that rate with too little measured. */
  _rxCap() {
    const eq = this._eq;
    const rates = ladder().filter((r) => r <= this._configuredRate);
    const m = eq && eq.epsN >= EQ_MIN_MEASURED ? { sum: eq.epsSum, n: eq.epsN } : this._eqMeasured;
    if (!m) return this._configuredRate;
    const eps = m.sum / m.n;
    this.measuredEps = eps;
    let best = rates[0];
    for (const r of rates) if (eps * dataCfg(r).meanE <= RATE_SIGMA2_MAX) best = r;
    return best;
  }

  /** Every ladder rate at this call's symbol rate, up to the configured one. */
  rateLadder() { return ladder().filter((r) => r <= this._configuredRate); }

  /**
   * Table 20's MP, latched at first send: what our receiver measured for its
   * direction, the configured ceiling for the other, bit 50 allowing them to differ.
   * V.90's upstream keeps both at the digital modem's one rate (V90._rateUp).
   */
  _mpBits(ack) {
    if (this._mpCap == null) this._mpCap = this._rxCap();
    const key = ack ? '_mppBitsTx' : '_mpBitsTx';
    if (!this[key]) {
      const asym = !this._v90Up;
      const rx = this._mpCap, tx = asym ? Math.min(this._configuredRate, this._mpTxCap || Infinity) : rx;
      const call = this.role === 'originate';
      this._mpOurs = {
        callToAnswer: call ? tx : rx, answerToCall: call ? rx : tx, asymmetric: asym,
        rates: ladder().filter((r) => r <= this._configuredRate),
      };
      this[key] = V34Phase4.buildMP({
        ...this._mpOurs, aux: false, trellis: 16, theta: false, expandedShaping: false, ack,
      });
    }
    return this[key];
  }

  /**
   * §11.4.1.1.3 / §11.4.1.2.3, as BinModem's negotiate(): each direction the fastest
   * both masks enable within both maxima, or symmetric if either MP forbids
   * asymmetry. { tx, rx }, or null without both MPs.
   */
  _negotiated() {
    const ours = this._mpOurs, far = this.peerMP;
    if (!ours || !far || !far.rates) return null;
    const both = ours.rates.filter((r) => far.rates.includes(r));
    const fastest = (lim) => both.filter((r) => r <= lim).pop() || 0;
    let c2a, a2c;
    if (ours.asymmetric && far.asymmetric) {
      c2a = fastest(Math.min(ours.callToAnswer, far.callToAnswer));
      a2c = fastest(Math.min(ours.answerToCall, far.answerToCall));
    } else {
      c2a = a2c = fastest(Math.min(ours.callToAnswer, ours.answerToCall, far.callToAnswer, far.answerToCall));
    }
    // None within the limits: the slowest both enable, else ours.
    const floor = both[0] || ours.rates[0];
    c2a = c2a || floor; a2c = a2c || floor;
    return this.role === 'originate' ? { tx: c2a, rx: a2c } : { tx: a2c, rx: c2a };
  }

  /** Each direction at its negotiated rate, at data entry, once per direction. */
  _useRate(which) {
    const n = this._v90Up ? null : this._negotiated();
    let txRate, rxRate;
    if (n) { txRate = n.tx; rxRate = n.rx; }
    else {
      const lim = Math.min(this._mpCap == null ? this._configuredRate : this._mpCap, this._rate || this._configuredRate);
      txRate = rxRate = ladder().filter((r) => r <= lim).pop() || this._configuredRate;
    }
    const tx = this._peerTx;
    const fancy = tx && (tx.code !== 16 || tx.nonlinear || tx.expanded || tx.precoding.some(([a, b]) => a || b));
    const rd = dataCfg(rxRate);
    if (which !== 'tx' && rxRate !== this._rxD.bitRate) { this._rxD = rd; this.rxCoder = new V34Coder(rd.cfg); }
    // Our transmitter, as the far MP selected it, at our data entry only (rebuilding later empties the precoder).
    if (which !== 'rx') {
      const txd = dataCfg(txRate, !!(fancy && tx.expanded));
      if (fancy || txd !== this._txD) { this._txD = txd; this.txCoder = new V34Coder(txd.cfg, fancy ? tx : {}); }
      if (which === 'tx' && rxRate !== this._rxD.bitRate) { this._rxD = rd; this.rxCoder = new V34Coder(rd.cfg); }
    }
    this.txBps = txRate; this.rxBps = rxRate;
    // The headline is the slower way: what V.42's timers and a pacer must allow for.
    this._rate = Math.min(txRate, rxRate);
  }

  _acceptMP(mp) {
    if (!mp.sync || !mp.crcOk || (mp.type !== 0 && mp.type !== 1)) return;
    // The far end's slower limit, for V.90's single-rate path.
    const rate = Math.min(mp.callToAnswer, mp.answerToCall);
    // Bits 29:32 and a Type 1's coefficients are the far receiver's choices for our
    // transmitter (§9.6.2), from B1. Only a Type 1 sets the coefficients.
    const kept = (this._peerTx && this._peerTx.precoding) || [[0, 0], [0, 0], [0, 0]];
    this._peerTx = {
      code: mp.trellis || 16, nonlinear: mp.theta > 0, expanded: !!mp.expandedShaping,
      precoding: mp.type === 1 ? mp.precoding : kept,
    };
    this.peerMP = mp;
    this.peerRate = rate;
    this._rate = Math.min(this._rate, rate) || this._rate;
  }
}

// Every public entry, and the internals V.90 reaches into, install this call's
// front end first; emit re-installs it after listeners that may have built another.
for (const name of Object.getOwnPropertyNames(V34.prototype)) {
  if (name === 'constructor' || (name.startsWith('_') && name !== '_rxCap')) continue;
  const d = Object.getOwnPropertyDescriptor(V34.prototype, name);
  if (typeof d.value !== 'function') continue;
  const f = d.value;
  V34.prototype[name] = function (...args) { installFE(this._fe); return f.apply(this, args); };
}
V34.prototype.emit = function (...args) {
  const r = EventEmitter.prototype.emit.apply(this, args);
  installFE(this._fe);
  return r;
};

module.exports = { V34, retrainWatch };
