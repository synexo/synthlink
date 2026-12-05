'use strict';

/**
 * V.90 (09/98) Phase 3 signals the digital modem sends (TRN1d, Jd, J′d, DIL) and
 * the DIL descriptor the analogue modem sends, at Table 12's and 13's bit layouts.
 *
 * Order per §9.3.1's prose, not Figure 5's labels: after Ja, up to 500 ms, then
 * Sd 384T and S̄d 48T (§9.3.1.3); TRN1d ≥ 2040T, Jd within 4000 ms of its start
 * (.4); Jd until S, then J′d; a zero-length DIL goes to Phase 4 (.5); else DIL
 * until an S → S̄, finishing the segment (.6). Sd comes before TRN1d.
 *
 * TRN1d (§8.4.5): U_INFO's codeword, signs from scrambled ones (§5.3, V.34's GPC,
 * from zero), 0 negative, a multiple of 6 symbols. Jd (§8.4.2): 72 bits, scrambled,
 * differentially encoded from TRN1d's last symbol, as U_INFO's sign; J′d (§8.4.3)
 * twelve zeros the same way, from Jd's last. DIL (§8.4.1): N ≤ 255 segments of
 * (Hc + 1)·6 symbols; the sign pattern gives signs, the training pattern picks REFc
 * (0) or the segment's symbol (1), both LSB first and restarting each segment; the
 * whole repeats until the analogue modem ends it on a segment boundary.
 *
 * U_INFO is negotiated: > 66 (Table 10, bits 25:31) and ≤ 111 so that Sd's W,
 * Ucode 16 + U_INFO (§8.4.4), exists. DIL is sent faithfully; this end's own
 * receiver measures nothing from it.
 */

const BF = require('./BitFrame');

const SYNC_BITS = BF.SYNC_BITS;         // 17
const GROUP = BF.GROUP;                 // 17: one start bit + 16 payload bits
const UCODES = 128;
const SYMS_PER_FRAME = 6;

// U_INFO's legal range: §8.4.4 needs 16 + U_INFO to be a Ucode, Table 10 needs
// U_INFO > 66.
const U_INFO_MIN = 67, U_INFO_MAX = UCODES - 1 - 16;   // 67 .. 111
const uInfoValid = (u) => Number.isInteger(u) && u >= U_INFO_MIN && u <= U_INFO_MAX;
/** §8.4.4: W is the PCM codeword whose Ucode is 16 + U_INFO. */
const sdWUcode = (uInfo) => 16 + uInfo;

// §9.3.1.4 — TRN1d is a MINIMUM of 2040T, and §8.4.5 requires a whole number of
// six-symbol frames. 2040 is already 340 frames, so the minimum is legal as it
// stands.
const TRN1D_MIN_SYMBOLS = 2040;

// ── Table 13/V.90 — Jd ─────────────────────────────────────────────────────
const JD_BITS = 72;
const JD_START_BITS = [17, 34, 51];
// Bits 18:33 then 35:46: "Bit 18: 28 000; bit 19: 29 333; bit 20: 30 666; …;
// bit 33: 48 000" and "bit 35: 49 333; bit 36: 50 666; …; bit 40: 56 000".
// One ladder, 4000/3 bit/s apart, split across two groups by the start bit at
// 34 — so the rate for mask index n is 28000 + n·4000/3, n = 0..21, and bits
// 41:46 are reserved rather than rates.
const JD_RATE_BASE = 28000, JD_RATE_STEP = 4000 / 3, JD_RATE_COUNT = 22;
const jdRate = (n) => Math.round(JD_RATE_BASE + n * JD_RATE_STEP);
/** Mask bit position for ladder index n: 18..33 then 35..40. */
const jdRateBit = (n) => (n < 16 ? 18 + n : 35 + (n - 16));

/**
 * Jd (Table 13). rates: the transmitter's downstream rates, matched to the ladder
 * within half a step (it is 4000/3 apart); cpConst / rrConst: 0 = 4-point, 1 = 16
 * (bits 47, 48); lookahead 1..3.
 */
function buildJd({ rates = [], cpConst = 0, rrConst = 0, lookahead = 1 } = {}) {
  const bits = BF.newSequence(JD_BITS, JD_START_BITS);
  for (const r of rates) {
    for (let n = 0; n < JD_RATE_COUNT; n++) {
      if (Math.abs(jdRate(n) - r) <= JD_RATE_STEP / 2) bits[jdRateBit(n)] = 1;
    }
  }
  bits[47] = cpConst ? 1 : 0;
  bits[48] = rrConst ? 1 : 0;
  BF.putUInt(bits, 49, 50, Math.max(1, Math.min(3, lookahead)));
  // CRC over 52:67. Coverage is everything from the first information bit to
  // the CRC that is not a start bit — §10.1.2.3.2/V.34 as BitFrame states it.
  BF.putUInt(bits, 52, 67, BF.crcOf(bits, JD_START_BITS, SYNC_BITS, 52));
  // 68:71 fill zeroes, already zero from newSequence.
  return bits;
}

function parseJd(bits) {
  const sync = bits.slice(0, SYNC_BITS).every((b) => b === 1);
  const rates = [];
  for (let n = 0; n < JD_RATE_COUNT; n++) if (bits[jdRateBit(n)]) rates.push(jdRate(n));
  const crc = BF.getUInt(bits, 52, 67);
  const crcOk = crc === BF.crcOf(bits, JD_START_BITS, SYNC_BITS, 52);
  return {
    sync, crcOk, rates,
    cpConst: bits[47], rrConst: bits[48],
    lookahead: BF.getUInt(bits, 49, 50),
  };
}

// ── Table 12/V.90 — the DIL descriptor ───────────────────────────────────────
// SP and TP are 1..128 bits each, in 16-bit instalments with a start bit each,
// zero-padded (§8.4.1): α = ⌈L_SP/16⌉·17 and β = α + ⌈L_TP/16⌉·17.
const dilAlpha = (lsp) => Math.ceil(lsp / 16) * GROUP;
const dilBeta = (lsp, ltp) => dilAlpha(lsp) + Math.ceil(ltp / 16) * GROUP;

/**
 * Every bit position that is a start bit, for a descriptor with these
 * parameters. Derived from the table's own rule — a start bit every 17 bits
 * from bit 17 — rather than listed, because the positions move with α, β and N.
 */
function dilStartBits(len) {
  const out = [];
  for (let p = SYNC_BITS; p + GROUP <= len + GROUP - 1; p += GROUP) out.push(p);
  return out;
}

/** Total descriptor length in bits, including the trailing fill. */
function dilLength(lsp, ltp, n) {
  const beta = dilBeta(lsp, ltp);
  // Through "204+β+⌈N/2⌉×17 Fill bit: 0" the sequence is that many bits plus one.
  const through = 205 + beta + Math.ceil(n / 2) * GROUP;
  // "205+β+⌈N/2⌉×17 Fill bit: 0 may be necessary to ensure that the descriptor
  // has an even number of bits."
  return through % 2 === 0 ? through : through + 1;
}

/**
 * The DIL descriptor (Table 12). n 0..255 (0 = no DIL); sp, tp 1..128 bits; h
 * eight Hc 0..127; ref eight REFc Ucodes; ucodes one training Ucode per segment.
 */
function buildDIL({ n = 0, sp = [1], tp = [1], h = [], ref = [], ucodes = [] } = {}) {
  const lsp = sp.length, ltp = tp.length;
  if (n < 0 || n > 255) throw new Error(`DIL N out of range: ${n}`);
  if (lsp < 1 || lsp > 128) throw new Error(`DIL L_SP out of range: ${lsp}`);
  if (ltp < 1 || ltp > 128) throw new Error(`DIL L_TP out of range: ${ltp}`);
  if (h.length !== 8 || ref.length !== 8) throw new Error('DIL needs eight H and eight REF');
  if (ucodes.length !== n) throw new Error(`DIL needs ${n} training Ucodes, got ${ucodes.length}`);

  const alpha = dilAlpha(lsp), beta = dilBeta(lsp, ltp);
  const len = dilLength(lsp, ltp, n);
  const starts = dilStartBits(len);
  const bits = BF.newSequence(len, starts);

  BF.putUInt(bits, 18, 25, n);
  // 26:33 reserved 0
  BF.putUInt(bits, 35, 41, lsp - 1);
  // 42 reserved 0
  BF.putUInt(bits, 43, 49, ltp - 1);
  // 50 reserved 0

  // SP from 52, TP from 52+α, both in 16-bit instalments that skip the start
  // bit at the head of each group. Padded with zeroes to the next multiple of
  // 16, which is what α and β already account for.
  const putPattern = (base, pat) => {
    for (let i = 0; i < pat.length; i++) {
      const group = Math.floor(i / 16), off = i % 16;
      bits[base + group * GROUP + off] = pat[i] ? 1 : 0;
    }
  };
  putPattern(52, sp);
  putPattern(52 + alpha, tp);

  // Eight H then eight REF, two per group: 7 bits then one reserved bit.
  const putPairs = (base, vals) => {
    for (let i = 0; i < vals.length; i++) {
      const group = Math.floor(i / 2), slot = i % 2;
      const lo = base + group * GROUP + slot * 8;
      BF.putUInt(bits, lo, lo + 6, vals[i]);
    }
  };
  putPairs(52 + beta, h);
  putPairs(120 + beta, ref);
  // The N training Ucodes follow in the same two-per-group shape from 188+β.
  putPairs(188 + beta, ucodes);

  const crcLo = 188 + beta + Math.ceil(n / 2) * GROUP;
  BF.putUInt(bits, crcLo, crcLo + 15,
    BF.crcOf(bits, starts, SYNC_BITS, crcLo));
  return bits;
}

function parseDIL(bits) {
  const sync = bits.slice(0, SYNC_BITS).every((b) => b === 1);
  const n = BF.getUInt(bits, 18, 25);
  const lsp = BF.getUInt(bits, 35, 41) + 1;
  const ltp = BF.getUInt(bits, 43, 49) + 1;
  const alpha = dilAlpha(lsp), beta = dilBeta(lsp, ltp);
  const getPattern = (base, count) => {
    const out = [];
    for (let i = 0; i < count; i++) {
      const group = Math.floor(i / 16), off = i % 16;
      out.push(bits[base + group * GROUP + off] ? 1 : 0);
    }
    return out;
  };
  const getPairs = (base, count) => {
    const out = [];
    for (let i = 0; i < count; i++) {
      const group = Math.floor(i / 2), slot = i % 2;
      const lo = base + group * GROUP + slot * 8;
      out.push(BF.getUInt(bits, lo, lo + 6));
    }
    return out;
  };
  const crcLo = 188 + beta + Math.ceil(n / 2) * GROUP;
  const starts = dilStartBits(dilLength(lsp, ltp, n));
  const crcOk = BF.getUInt(bits, crcLo, crcLo + 15) ===
    BF.crcOf(bits, starts, SYNC_BITS, crcLo);
  return {
    sync, crcOk, n, sp: getPattern(52, lsp), tp: getPattern(52 + alpha, ltp),
    h: getPairs(52 + beta, 8), ref: getPairs(120 + beta, 8),
    ucodes: getPairs(188 + beta, n),
  };
}

/**
 * The DIL as segments, each expanded to every symbol's Ucode and sign; one pass
 * is one repetition (§8.4.1 repeats the whole). Chords are Ucodes in sixteens, as
 * CP's masks.
 */
const uchordOf = (ucode) => Math.floor(ucode / 16) + 1;

function dilSegments(desc) {
  const out = [];
  for (let s = 0; s < desc.n; s++) {
    const train = desc.ucodes[s];
    const c = uchordOf(train);
    const length = (desc.h[c - 1] + 1) * SYMS_PER_FRAME;
    const syms = new Array(length);
    for (let i = 0; i < length; i++) {
      // "The LSB of each pattern applies to the first symbol of a DIL-segment",
      // and each pattern repeats independently inside a longer segment.
      const sign = desc.sp[i % desc.sp.length] ? 1 : -1;
      const useTraining = desc.tp[i % desc.tp.length];
      syms[i] = { ucode: useTraining ? train : desc.ref[c - 1], sign };
    }
    out.push({ chord: c, ucode: train, length, syms });
  }
  return out;
}

/** Total symbols in one repetition of a descriptor's DIL. */
const dilSymbolCount = (desc) =>
  desc.ucodes.reduce((t, u) => t + (desc.h[uchordOf(u) - 1] + 1) * SYMS_PER_FRAME, 0);

module.exports = {
  U_INFO_MIN, U_INFO_MAX, uInfoValid, sdWUcode,
  TRN1D_MIN_SYMBOLS, JD_BITS, JD_START_BITS, jdRate, jdRateBit, JD_RATE_COUNT,
  buildJd, parseJd,
  dilAlpha, dilBeta, dilLength, dilStartBits, buildDIL, parseDIL,
  dilSegments, dilSymbolCount, uchordOf,
};
