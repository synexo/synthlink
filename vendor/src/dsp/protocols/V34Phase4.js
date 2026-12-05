'use strict';

/**
 * V.34 §10.1.3.9's Modulation Parameter sequence, Type 0 (Table 20), and the
 * modulation that carries MP, E and V.90's CP. Type 0: both directions' rate
 * maxima, shaping, trellis, Θ, auxiliary channel and the rate mask. Type 1 adds
 * precoder coefficients (Table 21): parsed, never sent. MP′ is MP with the ack bit.
 *
 * Table 20, Type 0: 0:16 sync (17 ones), 17 start, 18 type, 20:23 call→answer
 * max N·2400, 24:27 answer→call max, 28 aux channel (both must set it), 29:30
 * trellis 16/32/64, 31 Θ (0 or 0.3125) for the remote transmitter, 32 shaping
 * (minimum / expanded, Table 10), 33 ack, 34 start, 35:48 rate mask 2400..33 600,
 * 50 asymmetric rates, 51 start, 52:67 reserved, 68 start, 69:84 CRC, 85:87 fill.
 * CRC is BitFrame's (§10.1.2.3.2).
 */

const {
  SYNC_BITS, putUInt, getUInt, crc16, crcCoverage, crcOf, findSequence,
  bitsToBytes, bytesToBits, newSequence,
} = require('./BitFrame');

const MP_BITS = 88;                       // 0:84 defined + 85:87 fill
const MP_BYTES = MP_BITS / 8;             // 11
const MP_START_BITS = [17, 34, 51, 68];
const MP_CRC_START = 68;                  // CRC occupies 69:84

// Table 20 bits 35:48 — fourteen rates, N·2400 for N = 1..14. Bit 49 is reserved.
const RATES = Array.from({ length: 14 }, (_, i) => (i + 1) * 2400);
const MASK_LO = 35;

const TRELLIS_STATES = [16, 32, 64];      // bits 29:30; 3 is reserved for ITU
const THETA = [0, 0.3125];                // bit 31

function rateToN(bitRate) {
  const n = bitRate / 2400;
  if (!Number.isInteger(n) || n < 1 || n > 14) {
    throw new Error(`V.34 MP: ${bitRate} bit/s is not N·2400 for a 4-bit N in 1..14`);
  }
  return n;
}

/** The MP CRC, over the sequence at `at`, without copying it out of the buffer. */
function mpCrcBits(bits, at = 0) {
  return crcOf(bits, MP_START_BITS, SYNC_BITS, MP_CRC_START, at);
}

/**
 * Build an MP Type 0 sequence. `callToAnswer` / `answerToCall` are bit rates;
 * `rates` is the capability mask's rate list; `ack` true makes this MP′.
 */
function buildMP(o) {
  const bits = newSequence(MP_BITS, MP_START_BITS);
  bits[18] = 0;                                          // Type 0
  putUInt(bits, 20, 23, rateToN(o.callToAnswer));
  putUInt(bits, 24, 27, rateToN(o.answerToCall));
  bits[28] = o.aux ? 1 : 0;
  const t = TRELLIS_STATES.indexOf(o.trellis == null ? 16 : o.trellis);
  if (t < 0) throw new Error(`V.34 MP: trellis must be one of ${TRELLIS_STATES.join('/')} states`);
  putUInt(bits, 29, 30, t);
  bits[31] = o.theta ? 1 : 0;                            // 0 ⇒ Θ = 0
  bits[32] = o.expandedShaping ? 1 : 0;                  // 0 ⇒ minimum shaping
  bits[33] = o.ack ? 1 : 0;                              // 1 ⇒ this is MP′
  for (let i = 0; i < RATES.length; i++) {
    bits[MASK_LO + i] = (o.rates || []).includes(RATES[i]) ? 1 : 0;
  }
  bits[50] = o.asymmetric ? 1 : 0;
  putUInt(bits, MP_CRC_START + 1, MP_CRC_START + 16, mpCrcBits(bits));
  return bits;
}

// ── Table 21/V.34, Type 1: Type 0's bits 0:50, then the precoder coefficients
// h(1)..h(3), real and imaginary each a 16-bit two's complement integer read in
// 2⁻¹⁴ (§9.6.2), a reserved field, and the CRC at 171:186; a start bit every 17,
// and one fill bit. A real Conexant sends it (checked by its own CRC).
const MP1_BITS = 188;
const MP1_START_BITS = [17, 34, 51, 68, 85, 102, 119, 136, 153, 170];
const MP1_CRC_START = 170;
const MP1_COEFS = [[52, 67], [69, 84], [86, 101], [103, 118], [120, 135], [137, 152]];
function mp1CrcBits(bits, at = 0) {
  return crcOf(bits, MP1_START_BITS, SYNC_BITS, MP1_CRC_START, at);
}
const s16 = (v) => (v & 0x8000 ? v - 0x10000 : v);

function parseMP(bits) {
  if (bits[18] === 1 && bits.length >= MP1_BITS) {
    const t0 = parseMP(bits.slice(0, MP_BITS).map((b, i) => (i === 18 ? 0 : b)));
    const c = MP1_COEFS.map(([a, z]) => s16(getUInt(bits, a, z)));
    return {
      ...t0, type: 1, asymmetric: !!bits[50],
      crcOk: mp1CrcBits(bits) === getUInt(bits, MP1_CRC_START + 1, MP1_CRC_START + 16),
      precoding: [[c[0], c[1]], [c[2], c[3]], [c[4], c[5]]],
    };
  }
  const rates = [];
  for (let i = 0; i < RATES.length; i++) if (bits[MASK_LO + i]) rates.push(RATES[i]);
  return {
    sync: bits.slice(0, SYNC_BITS).every(b => b === 1),
    crcOk: mpCrcBits(bits) === getUInt(bits, MP_CRC_START + 1, MP_CRC_START + 16),
    type: bits[18],
    callToAnswer: getUInt(bits, 20, 23) * 2400,
    answerToCall: getUInt(bits, 24, 27) * 2400,
    aux: !!bits[28],
    trellis: TRELLIS_STATES[getUInt(bits, 29, 30)] || null,
    theta: THETA[bits[31]],
    expandedShaping: !!bits[32],
    ack: !!bits[33],
    rates,
    asymmetric: !!bits[50],
    precoding: [[0, 0], [0, 0], [0, 0]],
  };
}


// ── §10.1.3.2 and §10.1.3.9 — the modulation, chosen by the peer's J ─────────
// 4-point: J's chain (10.1.3.3), I1n then I2n each 2D, Zn = (2·I2n + I1n + Zn−1)
// mod 4, point 0 rotated CW by Zn·90°. 16-point: I1n, I2n, Q1n, Q2n, 2·Q2n + Q1n
// picks Figure 5's point 0-3, rotated by Zn·90° the same way. The encoder starts
// from TRN's last symbol. E (20 ones, §10.1.3.2) uses the same two forms, and V.90
// points its CP (§8.5.2) and E (§8.5.3) here.
const P3 = require('./V34Phase3');
const { quarterPoints } = require('./V34Mapper');

/** §10.1.3.2 — "E is a 20-bit sequence of binary ones". */
const E_BITS = 20;
function eBits() { return new Array(E_BITS).fill(1); }

/**
 * §10.1.3.9's point set for the 16-point form: points 0 to 3 of Figure 5's
 * quarter, in §9.1's numbering, each of which the differential rotation then takes
 * to four — 4 × 4 = the sixteen points the clause names.
 */
const MP16_POINTS = quarterPoints(4);

/** Bits per 2D symbol interval, by form. §10.1.3.9: two, or four. */
const MP_BITS_PER_SYMBOL = { 4: 2, 16: 4 };

/**
 * One parameter sequence, modulated; points 4 or 16, z0 from TRN's last symbol.
 * Bits in the clause's order; a length that is not whole symbols is a caller
 * error, since MP's fill exists to make it even.
 */
function modulateParams(bits, points = 4, z0 = 0) {
  const per = MP_BITS_PER_SYMBOL[points];
  if (!per) throw new Error(`V.34 §10.1.3.9: no ${points}-point form`);
  if (bits.length % per) {
    throw new Error(`V.34 §10.1.3.9: ${bits.length} bits is not a whole number of ${points}-point symbols`);
  }
  const out = [];
  let z = z0 & 3;
  for (let n = 0; n < bits.length; n += per) {
    const i1 = bits[n] & 1, i2 = bits[n + 1] & 1;
    z = (z + ((i2 << 1) | i1)) & 3;                // In = 2·I2n + I1n, mod-4 sum
    const base = points === 4
      ? MP16_POINTS[0]                             // §10.1.3.3 rotates point 0
      : MP16_POINTS[((bits[n + 3] & 1) << 1) | (bits[n + 2] & 1)];  // 2·Q2n + Q1n
    out.push(P3.rotCW(base, z));
  }
  return out;
}

/**
 * Its inverse. Needs z0, TRN's last rotation, for the first symbol's In; without
 * it those two bits come back as zeros.
 */
function demodulateParams(symbols, points = 4, z0 = null) {
  const per = MP_BITS_PER_SYMBOL[points];
  if (!per) throw new Error(`V.34 §10.1.3.9: no ${points}-point form`);
  const bits = [];
  let prev = z0 === null ? null : (z0 & 3);
  for (const s of symbols) {
    // Which quarter point this is, and by how much it was rotated. For the 4-point
    // form the answer is always point 0, which is what makes that form's symbols a
    // pure rotation sequence.
    let sel = -1, rot = -1;
    for (let k = 0; k < (points === 4 ? 1 : 4); k++) {
      for (let r = 0; r < 4; r++) {
        const p = P3.rotCW(MP16_POINTS[k], r);
        if (p.i === s.i && p.q === s.q) { sel = k; rot = r; }
      }
    }
    if (sel < 0) throw new Error(`V.34 §10.1.3.9: (${s.i},${s.q}) is not a point of the ${points}-point set`);
    if (prev === null) { prev = rot; bits.push(0, 0); }   // no predecessor: In is undefined
    else {
      const In = (rot - prev + 4) & 3;
      prev = rot;
      bits.push(In & 1, (In >> 1) & 1);                   // I1 first in time
    }
    if (points === 16) bits.push(sel & 1, (sel >> 1) & 1);
  }
  return bits;
}

const buildMPBytes = o => bitsToBytes(buildMP(o));
const parseMPBytes = bytes => parseMP(bytesToBits(bytes, MP_BITS));

module.exports = {
  MP_BITS, MP_BYTES, MP_START_BITS, MP_CRC_START, RATES, MASK_LO, MP1_BITS, MP1_CRC_START, mp1CrcBits,
  TRELLIS_STATES, THETA,
  buildMP, parseMP, buildMPBytes, parseMPBytes, rateToN, mpCrcBits, findSequence,
  E_BITS, eBits, MP16_POINTS, MP_BITS_PER_SYMBOL, modulateParams, demodulateParams,
  putUInt, getUInt, bitsToBytes, bytesToBits,
};
