'use strict';

/**
 * BitFrame — the bit-level machinery shared by the V.34 and V.90 parameter
 * sequences (MP, CP). Both are built the same way: a run of ones for frame sync,
 * then 17-bit groups of a start bit 0 plus 16 payload bits, fields written at
 * literal bit positions, a CRC group, and fill.
 *
 * The CRC is §10.1.2.3.2/V.34, which V.90 defers to: x¹⁶ + x¹² + x⁵ + 1, preset all
 * ones, over every bit but frame sync, start and fill bits, remainder as-is, bit 0
 * first as the LSB. The shift direction is Figure 14's (crc16).
 */

const SYNC_BITS = 17;                 // frame sync: seventeen ones
const GROUP = 17;                     // one start bit + 16 payload bits

/** Write an unsigned integer LSB-first into bits[lo..hi]. */
function putUInt(bits, lo, hi, value) {
  const n = hi - lo + 1;
  for (let i = 0; i < n; i++) bits[lo + i] = (Math.floor(value / 2 ** i)) % 2;
}
function getUInt(bits, lo, hi) {
  let v = 0;
  for (let i = hi - lo; i >= 0; i--) v = v * 2 + (bits[lo + i] ? 1 : 0);
  return v;
}

/** Signed Q1.6 (sx.xxxxxx): 8 bits, two's complement, 6 fractional bits. */
function putQ1_6(bits, lo, value) {
  let q = Math.round(value * 64);
  if (q > 127) q = 127; if (q < -128) q = -128;
  putUInt(bits, lo, lo + 7, q & 0xff);
}
function getQ1_6(bits, lo) {
  let v = getUInt(bits, lo, lo + 7);
  if (v > 127) v -= 256;
  return v / 64;
}
/** Unsigned Q3.13 (xxx.xxxxxxxxxxxxx): 16 bits, 13 fractional bits. */
function putQ3_13(bits, lo, value) {
  let q = Math.round(value * 8192);
  if (q > 65535) q = 65535; if (q < 0) q = 0;
  putUInt(bits, lo, lo + 15, q);
}
function getQ3_13(bits, lo) { return getUInt(bits, lo, lo + 15) / 8192; }

/**
 * CRC-16, x¹⁶ + x¹² + x⁵ + 1, preset all ones, as Figure 14/V.34 draws it: stages
 * 15 to 0 in blocks of five, seven and four, the information bit added to stage
 * 0's output as feedback into stage 15 and the adders, so taps 15, 10 and 3. The
 * register shifts down, hence 0x8408, 0x1021 reversed. The other orientation ran
 * here for long: both round-trip against themselves, so only v34-phase2-check's
 * test of the figure itself can catch it.
 */
const CRC_TAPS = 0x8408;             // stages 15, 10 and 3 — Figure 14's adders

function crc16(bits) {
  let reg = 0xffff;
  // Indexed rather than for..of: this runs at every candidate position of every
  // sequence hunt, and the iterator protocol allocates on each call.
  for (let i = 0; i < bits.length; i++) {
    // The bit leaving stage 0, plus the information bit: Figure 14's right-hand
    // adder, whose output is the feedback.
    const fb = (reg & 1) ^ (bits[i] & 1);
    reg >>= 1;                       // every stage takes its left neighbour's
    if (fb) reg ^= CRC_TAPS;         // and 15, 10 and 3 take the feedback with it
  }
  return reg;
}

/**
 * The CRC's bits: everything in [from, to) but start bits. Sync precedes `from`
 * and fill follows, so this is the clause's whole exclusion.
 */
function crcCoverage(bits, startBits, from, to) {
  const skip = skipSet(startBits);
  const out = [];
  for (let i = from; i < to; i++) if (!skip.has(i)) out.push(bits[i]);
  return out;
}

// The start-bit lists are fixed per sequence TYPE and were being turned into a Set
// on every call — once per candidate position of every hunt. Keyed on the array
// identity, so a caller that memoises its list (V90Phase4's cpStartBits does) pays
// for the Set once per process.
const SKIP_CACHE = new WeakMap();
function skipSet(startBits) {
  if (startBits instanceof Set) return startBits;
  let s = SKIP_CACHE.get(startBits);
  if (!s) { s = new Set(startBits); SKIP_CACHE.set(startBits, s); }
  return s;
}

/**
 * crc16 over crcCoverage's bits without copying them, checkable in place at `at`:
 * a hunt tests a position per bit received, and the copy was a connect's largest
 * source of garbage.
 */
function crcOf(bits, startBits, from, to, at = 0) {
  const skip = skipSet(startBits);
  let reg = 0xffff;
  for (let i = from; i < to; i++) {
    if (skip.has(i)) continue;
    const fb = (reg & 1) ^ (bits[at + i] & 1);
    reg >>= 1;
    if (fb) reg ^= CRC_TAPS;
  }
  return reg;
}

/**
 * The next parameter sequence at or after `from`: `sync` ones, the start bit 0
 * after them, then accept(at). Returns { at (−1 for none), scanned }, scanned the
 * first position not yet fully testable, which the caller resumes from: received
 * bits do not change. For a sequence of unknown length (V.90's CP, one to six
 * constellations) accept returns null for "not yet", stopping the scan there;
 * false once rejected every six-constellation CP before its CRC arrived. The
 * start-bit test is what keeps this cheap: a training signal descrambles to ones,
 * so every position in it looks like a frame sync.
 */
function findSequence(bits, from, len, sync, accept) {
  let i = Math.max(0, from);
  for (; i + len <= bits.length; i++) {
    if (bits[i + sync] !== 0) continue;
    let ones = true;
    for (let k = 0; k < sync; k++) if (bits[i + k] !== 1) { ones = false; break; }
    if (!ones) continue;
    const r = accept(i);
    if (r === true) return { at: i, scanned: i };
    if (r === null) return { at: -1, scanned: i };      // not yet testable: resume here
  }
  return { at: -1, scanned: i };
}

/** Pack a bit array into bytes, LSB-first within each byte. */
function bitsToBytes(bits) {
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8 && i + k < bits.length; k++) if (bits[i + k]) b |= 1 << k;
    out.push(b);
  }
  return out;
}
function bytesToBits(bytes, count) {
  const bits = new Array(count).fill(0);
  for (let i = 0; i < count; i++) bits[i] = (bytes[i >> 3] >> (i & 7)) & 1;
  return bits;
}

/** Frame sync + start bits, applied to a freshly allocated sequence. */
function newSequence(length, startBits) {
  const bits = new Array(length).fill(0);
  for (let i = 0; i < SYNC_BITS; i++) bits[i] = 1;
  for (const p of startBits) bits[p] = 0;
  return bits;
}

module.exports = {
  SYNC_BITS, GROUP,
  putUInt, getUInt, putQ1_6, getQ1_6, putQ3_13, getQ3_13,
  crc16, crcCoverage, crcOf, findSequence, bitsToBytes, bytesToBits, newSequence,
};
