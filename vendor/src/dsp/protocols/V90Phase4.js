'use strict';

/**
 * V.90 (09/98) CP and MP, at Table 14's and Table 16's literal bit positions. CP
 * (analogue → digital) configures the downstream: rate, Sr, lookahead, shaper
 * coefficients, codec, the constellations and each interval's choice. MP (digital
 * → analogue) gives the upstream rate and the analogue transmitter's coding.
 *
 * Both: 17 ones of frame sync, then 17-bit groups (start bit 0 + 16), a CRC group
 * and fill. CP: 19 CPt/CP, 20:24 drn, 30 silence request, 31:32 Sr, 33 ack, 35
 * law, 36:48 upstream mask, 49:50 lₐ, 52:67 TRN1d RMS ratio, 69:101 a₁ a₂ b₁ b₂
 * (Q1.6), 103:127 six constellation indices, 128 codec output differs, then one
 * eight-group Uchord mask per constellation. MP type 0: 18 type, 24:27 drn
 * (×2400), 29:30 trellis, 31 Θ, 32 shaping, 33 ack, 36:49 mask, 69:84 CRC.
 *
 * CRC (§10.1.2.3.2/V.34): x¹⁶ + x¹² + x⁵ + 1, preset all ones, over everything but
 * sync, start and fill bits, bit 0 first as the LSB; Figure 14's register shifts
 * down with the input at stage 0, taps 15, 10 and 3 (BitFrame.js's crc16).
 */

const CP_SYNC_BITS = 17;
const GROUP = 17;                     // one start bit + 16 payload bits
const CHORDS = 8, CHORD_BITS = 16;    // 8 × 16 = the 128 Ucodes
const CP_CONST_BITS = CHORDS * GROUP; // 136 bits per constellation
const CP_FIXED_END = 136;             // first constellation starts here
const UCODES = 128;

// Upstream capability mask: 13 rates, 4800..33600 in 2400 steps (CP bits 36:48).
const UPSTREAM_RATES = [4800, 7200, 9600, 12000, 14400, 16800, 19200,
                        21600, 24000, 26400, 28800, 31200, 33600];

// ─── bit helpers ────────────────────────────────────────────────────────────
// Shared with V.34's MP; see BitFrame.js for the CRC convention and its one
// remaining unverified degree of freedom.
const BF = require('./BitFrame');
const {
  putUInt, getUInt, putQ1_6, getQ1_6, putQ3_13, getQ3_13,
  crc16, crcCoverage, crcOf, findSequence, bitsToBytes, bytesToBits, newSequence,
} = BF;

// ─── CP ─────────────────────────────────────────────────────────────────────
function cpLength(nConstellations) {
  return CP_FIXED_END + nConstellations * CP_CONST_BITS + GROUP + 3;
}
// Keyed on the constellation count, which is the only thing it depends on: the list
// is rebuilt at every candidate position of every CP hunt otherwise, and BitFrame
// caches the Set it turns into by array identity.
const CP_STARTS = new Map();
function cpStartBits(nConstellations) {
  const hit = CP_STARTS.get(nConstellations);
  if (hit) return hit;
  const out = cpStartBitsOf(nConstellations);
  CP_STARTS.set(nConstellations, out);
  return out;
}
function cpStartBitsOf(nConstellations) {
  const s = [17, 34, 51, 68, 85, 102, 119, 136];
  for (let c = 0; c < nConstellations; c++) {
    for (let ch = 0; ch < CHORDS; ch++) s.push(CP_FIXED_END + c * CP_CONST_BITS + ch * GROUP);
  }
  s.push(CP_FIXED_END + nConstellations * CP_CONST_BITS);   // CRC group's start bit
  return [...new Set(s)];
}

/**
 * How many constellations the CP at `at` carries: the highest index in 103:127
 * plus one, doubled when bit 128 is set; indices are 0..5, so 1-6 or 2-12, and a
 * larger one is not a CP (as BinModem's Cp::from_bits). A Conexant sends four and
 * four, 1 244 bits. Null until the fixed fields have arrived; 0 for no CP.
 */
const CP_MAX_INDEX = 5;
const CP_MAX = 2 * (CP_MAX_INDEX + 1);
function cpCount(bits, at = 0) {
  if (at + CP_FIXED_END > bits.length) return null;
  let hi = 0;
  for (let i = 0; i < 6; i++) {
    const lo = i < 4 ? 103 + i * 4 : 120 + (i - 4) * 4;
    const v = getUInt(bits, at + lo, at + lo + 3);
    if (v > CP_MAX_INDEX) return 0;
    hi = Math.max(hi, v);
  }
  return (hi + 1) * (bits[at + 128] ? 2 : 1);
}

/** The CP CRC, computed over the sequence at `at` without copying it out. */
function cpCrc(bits, n, at = 0) {
  return crcOf(bits, cpStartBits(n), CP_SYNC_BITS, CP_FIXED_END + n * CP_CONST_BITS, at);
}

/**
 * Build a CP sequence. `constellations` is an array of 1..6 masks (Uint8Array(16),
 * bit u = Ucode u); `intervalIndex` is six integers selecting one per interval.
 */
function buildCP(o) {
  const cons = o.constellations;
  if (!cons.length || cons.length > 6) throw new Error('V.90 CP: 1..6 constellations');
  const n = cons.length;
  const bits = newSequence(cpLength(n), cpStartBits(n));

  bits[19] = o.cpt ? 0 : 1;                                  // 1 = CP, 0 = CPt
  putUInt(bits, 20, 24, o.drn);                              // rate = (drn+20)·8000/6
  bits[30] = o.silent ? 1 : 0;
  putUInt(bits, 31, 32, o.Sr);
  bits[33] = o.ack ? 1 : 0;
  bits[35] = o.aLaw ? 1 : 0;                                 // 0 = µ-law
  for (let i = 0; i < UPSTREAM_RATES.length; i++) {
    bits[36 + i] = (o.upstreamRates || []).includes(UPSTREAM_RATES[i]) ? 1 : 0;
  }
  putUInt(bits, 49, 50, o.ld);
  putQ3_13(bits, 52, o.trnRatio == null ? 1 : o.trnRatio);
  putQ1_6(bits, 69, o.coefs.a1);
  putQ1_6(bits, 77, o.coefs.a2);
  putQ1_6(bits, 86, o.coefs.b1);
  putQ1_6(bits, 94, o.coefs.b2);
  // six 4-bit interval→constellation indices, with the start bit at 119 between
  // intervals 3 and 4 (hence the 103/120 split rather than a flat run).
  const idx = o.intervalIndex;
  for (let i = 0; i < 4; i++) putUInt(bits, 103 + i * 4, 106 + i * 4, idx[i]);
  for (let i = 0; i < 2; i++) putUInt(bits, 120 + i * 4, 123 + i * 4, idx[4 + i]);
  bits[128] = o.constellationsDiffer ? 1 : 0;

  for (let c = 0; c < n; c++) {
    const mask = cons[c];
    for (let ch = 0; ch < CHORDS; ch++) {
      const base = CP_FIXED_END + c * CP_CONST_BITS + ch * GROUP + 1;
      for (let k = 0; k < CHORD_BITS; k++) {
        const u = ch * CHORD_BITS + k;
        bits[base + k] = (mask[u >> 3] >> (u & 7)) & 1;
      }
    }
  }

  const crcStart = CP_FIXED_END + n * CP_CONST_BITS;
  putUInt(bits, crcStart + 1, crcStart + 16, cpCrc(bits, n));
  return bits;
}

function parseCP(bits, nConstellations) {
  const n = nConstellations;
  const crcStart = CP_FIXED_END + n * CP_CONST_BITS;
  const want = cpCrc(bits, n);
  const got = getUInt(bits, crcStart + 1, crcStart + 16);
  const upstreamRates = [];
  for (let i = 0; i < UPSTREAM_RATES.length; i++) if (bits[36 + i]) upstreamRates.push(UPSTREAM_RATES[i]);
  const intervalIndex = [];
  for (let i = 0; i < 4; i++) intervalIndex.push(getUInt(bits, 103 + i * 4, 106 + i * 4));
  for (let i = 0; i < 2; i++) intervalIndex.push(getUInt(bits, 120 + i * 4, 123 + i * 4));
  const constellations = [];
  for (let c = 0; c < n; c++) {
    const mask = new Uint8Array(16);
    for (let ch = 0; ch < CHORDS; ch++) {
      const base = CP_FIXED_END + c * CP_CONST_BITS + ch * GROUP + 1;
      for (let k = 0; k < CHORD_BITS; k++) {
        if (bits[base + k]) { const u = ch * CHORD_BITS + k; mask[u >> 3] |= 1 << (u & 7); }
      }
    }
    constellations.push(mask);
  }
  return {
    crcOk: want === got, sync: bits.slice(0, 17).every(b => b === 1),
    isCP: bits[19] === 1, drn: getUInt(bits, 20, 24), silent: !!bits[30],
    Sr: getUInt(bits, 31, 32), ack: !!bits[33], aLaw: !!bits[35],
    upstreamRates, ld: getUInt(bits, 49, 50), trnRatio: getQ3_13(bits, 52),
    coefs: { a1: getQ1_6(bits, 69), a2: getQ1_6(bits, 77), b1: getQ1_6(bits, 86), b2: getQ1_6(bits, 94) },
    // The transmitter's first, then (bit 128) the codec output's as many again.
    intervalIndex, constellationsDiffer: !!bits[128],
    constellations: bits[128] && n % 2 === 0 ? constellations.slice(0, n / 2) : constellations,
    codecConstellations: bits[128] && n % 2 === 0 ? constellations.slice(n / 2) : [],
  };
}

// ─── MP (Type 0) ────────────────────────────────────────────────────────────
const MP_START_BITS = [17, 34, 51, 68];
const MP_CRC_START = 68;
const MP_LAST_BIT = 85;                             // last defined bit before fill
/**
 * Table 16's fill "to the next multiple of 6 SYMBOLS": MP goes in TRN2d's
 * constellation (§8.6.3), so six symbols are one data frame of D bits, and the
 * fill depends on D. D = 6 gives the table's 90 bits, one bit a symbol.
 */
function mpLength(D = 6) {
  return Math.ceil((MP_LAST_BIT + 1) / D) * D;
}
function buildMP(o) {
  const bits = newSequence(mpLength(o.D), MP_START_BITS);
  bits[18] = 0;                                     // Type 0 — no precoder coefficients
  putUInt(bits, 24, 27, o.drn);                     // upstream rate = drn·2400
  putUInt(bits, 29, 30, o.trellis == null ? 0 : o.trellis);   // 0 = 16 state
  bits[31] = o.nonlinear ? 1 : 0;
  bits[32] = o.expandedShaping ? 1 : 0;
  bits[33] = o.ack ? 1 : 0;
  for (let i = 0; i < UPSTREAM_RATES.length; i++) {
    bits[36 + i] = (o.upstreamRates || []).includes(UPSTREAM_RATES[i]) ? 1 : 0;
  }
  putUInt(bits, MP_CRC_START + 1, MP_CRC_START + 16, mpCrc(bits));
  return bits;
}
function mpCrc(bits, at = 0) {
  return crcOf(bits, MP_START_BITS, CP_SYNC_BITS, MP_CRC_START, at);
}
function parseMP(bits) {
  const want = mpCrc(bits);
  const got = getUInt(bits, MP_CRC_START + 1, MP_CRC_START + 16);
  const upstreamRates = [];
  for (let i = 0; i < UPSTREAM_RATES.length; i++) if (bits[36 + i]) upstreamRates.push(UPSTREAM_RATES[i]);
  return {
    crcOk: want === got, sync: bits.slice(0, 17).every(b => b === 1),
    type: bits[18], drn: getUInt(bits, 24, 27), trellis: getUInt(bits, 29, 30),
    nonlinear: !!bits[31], expandedShaping: !!bits[32], ack: !!bits[33], upstreamRates,
  };
}


// ── §8.5 and §8.6 — the Phase 4 signals around the sequences ───────────────
// The analogue modem's B1, E and CP modulation are V.34's (§10.1.3.1, .2, .9), so
// they live in V34Phase4.js and are re-exported here under V.90's names.

// §8.6.4 — "Signal R is transmitted by repeating the 6 symbol sequence containing
// PCM codewords with the sign pattern + + + – – – where the left-most sign is
// transmitted first. R̄ consists of 4 repetitions of the 6-symbol sequence
// containing the same PCM codewords with the sign pattern – – – + + + where the
// left-most sign is transmitted first."
//
// A sign of 1 is positive here, as everywhere else in §8.4 and §8.6.
const R_SIGNS = [1, 1, 1, 0, 0, 0];
const RBAR_SIGNS = [0, 0, 0, 1, 1, 1];
// R̄'s length is fixed by the clause and is not a minimum: four repetitions, which
// is 24 symbols — and §9.4.1.2's "send signal R̄i for 24T" is the same number said
// twice, which is what pins which of the two signals carries the bar. R itself has
// no stated length; §9.4.1.1 gives it a minimum of 192T.
const RBAR_REPS = 4;
const R_PERIOD = 6;                   // one data frame: six data frame intervals
const RBAR_SYMBOLS = RBAR_REPS * R_PERIOD;
const R_MIN_SYMBOLS = 192;            // §9.4.1.1

/**
 * §8.6.4's R or R̄ as signed PCM codewords, from one codeword per interval: Rd the
 * highest-power of CP's data constellations, Rt of CPt's, Ri U_INFO in every
 * interval. Neither is differentially encoded, so a receiver must find the R → R̄
 * change (§9.4.2.1) at either polarity.
 */
function buildR(ucodes, repetitions, bar = false) {
  if (ucodes.length !== R_PERIOD) throw new Error(`V.90 §8.6.4: R needs ${R_PERIOD} codewords`);
  const signs = bar ? RBAR_SIGNS : R_SIGNS;
  const out = [];
  for (let r = 0; r < repetitions; r++) {
    for (let k = 0; k < R_PERIOD; k++) out.push({ ucode: ucodes[k], sign: signs[k] });
  }
  return out;
}
/** R̄, whose four repetitions are the clause's own number. */
function buildRbar(ucodes) { return buildR(ucodes, RBAR_REPS, true); }
/** The single-codeword variants: Ri and R̄i, "for all data frame intervals". */
function iCodewords(uInfo) { return new Array(R_PERIOD).fill(uInfo); }

// §8.6.5 TRN2d: scrambled ones through §5.4's encoder, a multiple of 6 symbols,
// at least 2040T (§9.4.1.2); §8.6.1 B1d: 48 frames of scrambled ones; §8.6.2 Ed:
// 2 frames of scrambled zeros. Each is a bit and a length; the symbols are the
// encoder in force (CPt's for TRN2d and Ed, CP's for B1d).
const TRN2D_MIN_SYMBOLS = 2040;
const ED_FRAMES = 2, B1D_FRAMES = 48;
const SYMS_PER_FRAME = 6;
const ED_SYMBOLS = ED_FRAMES * SYMS_PER_FRAME;
const B1D_SYMBOLS = B1D_FRAMES * SYMS_PER_FRAME;
/** The bit fed to the scrambler for each: ones for TRN2d and B1d, zeroes for Ed. */
const TRN2D_BIT = 1, B1D_BIT = 1, ED_BIT = 0;

// Table 17/V.90 — "Phase 4 signalling rate for different K and S". K runs 6 to 24
// and S 3 to 6 for every K, and every printed rate is (K + S) · 8000/6 bit/s: the
// table's two rate columns are that formula at S = 3 and at S = 6. Carried as the
// formula rather than as 19 transcribed rows: a value the Recommendation states as
// a formula is carried as the formula, with the printed endpoints asserted against
// it in v90-phase4-check.
const P4_K_MIN = 6, P4_K_MAX = 24;
const P4_S_MIN = 3, P4_S_MAX = 6;
function phase4Rate(K, S) {
  if (K < P4_K_MIN || K > P4_K_MAX) throw new Error(`V.90 Table 17: K ${K} is outside 6..24`);
  if (S < P4_S_MIN || S > P4_S_MAX) throw new Error(`V.90 Table 17: S ${S} is outside 3..6`);
  return (K + S) * 8000 / 6;
}

module.exports = {
  CP_SYNC_BITS, GROUP, CHORDS, CHORD_BITS, CP_CONST_BITS, CP_FIXED_END, UPSTREAM_RATES,
  cpLength, cpCount, CP_MAX, cpStartBits, cpCrc, mpCrc, findSequence,
  buildCP, parseCP, mpLength, MP_START_BITS, MP_CRC_START,
  buildMP, parseMP,
  R_SIGNS, RBAR_SIGNS, RBAR_REPS, R_PERIOD, RBAR_SYMBOLS, R_MIN_SYMBOLS,
  buildR, buildRbar, iCodewords,
  TRN2D_MIN_SYMBOLS, ED_FRAMES, B1D_FRAMES, ED_SYMBOLS, B1D_SYMBOLS,
  TRN2D_BIT, B1D_BIT, ED_BIT,
  P4_K_MIN, P4_K_MAX, P4_S_MIN, P4_S_MAX, phase4Rate,
  crc16, crcCoverage, bitsToBytes, bytesToBits, putUInt, getUInt, putQ1_6, getQ1_6, putQ3_13, getQ3_13,
};
