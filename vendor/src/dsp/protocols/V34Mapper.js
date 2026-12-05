'use strict';

/*!
 * @license
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Copyright (C) 2026 Joseph Quinn
 *
 * The 16-, 32- and 64-state trellis codes (`TRELLIS_CODES`), the exact energies
 * Θ divides by and Table 11 as the encoder runs it are ported from BinModem
 * <https://github.com/CasualArclamp/BinModem>, crates/datapump/src/v34/
 * trellis.rs and data.rs, at commit 623f935e28fe6de3a8a4f41492feb46e1bb86c3a of
 * <https://github.com/synexo/BinModem>. Copyright the BinModem authors;
 * GPL-3.0-or-later. See NOTICE.
 */

/**
 * V.34's encoder and its inverse (§9.3–9.7): parser, shell mapper, differential
 * encoder, mapper with Figure 5's quarter superconstellation, the 16/32/64-state
 * trellis codes, precoder and non-linear encoder the far receiver's MP selects, and
 * a 16-state Viterbi decoder. Configs come from §8.2's and 9-1's rules and are held
 * against Tables 7 and 10 at load. 33600/3429 is frame-switched (SWP 14A5: b or b−1
 * bits a frame, the low frame's top shell bit a forced 0, §9.3.1).
 */

const SYMS_PER_FRAME = 8;         // 4 4D symbols × 2  (fixed across all rates)

// full-constellation slice: nearest odd-integer lattice point (§9.6.3.1 grid)
function sliceOdd(v) { return Math.round((v - 1) / 2) * 2 + 1; }

// rotate a point by rot·90° clockwise: R(a,b) = (b,-a)
function rotCW(p, rot) {
  let i = p.i, q = p.q;
  for (let r = 0; r < (rot & 3); r++) { const ni = q, nq = -i; i = ni; q = nq; }
  return { i, q };
}
// Residue class mod 4 of an odd lattice point → the rotation carrying Figure 5's
// quarter, the (1,1) class, onto it: the four classes are one orbit.
const m4 = v => ((v % 4) + 4) % 4;
function rotOf(p) {
  const a = m4(p.i), b = m4(p.q);
  if (a === 1) return b === 1 ? 0 : 1;
  return b === 3 ? 2 : 3;
}
// inverse: given any lattice point, return {rep, rot} with rotCW(rep, rot) = point
function invRot(p) {
  const rot = rotOf(p);
  return { rep: rotCW(p, (4 - rot) & 3), rot };
}

// ── Figure 5/V.34 (§9.1): the quarter is the sublattice Re ≡ Im ≡ 1 (mod 4), not a
// quadrant; labels by magnitude, ties to the greater imaginary part. Every printed
// label was checked against this, all 416.
function quarterPoints(count) {
  const pts = [];
  // radius that certainly holds `count` points of a lattice with one point per
  // 16 square units, with margin, then trimmed to count by the ordering below
  const R = 4 * Math.ceil(Math.sqrt(count) + 4) + 1;
  for (let a = -R; a <= R; a++) {
    if (m4(a) !== 1) continue;
    for (let b = -R; b <= R; b++) {
      if (m4(b) !== 1) continue;
      pts.push({ i: a, q: b });
    }
  }
  pts.sort((p1, p2) => {
    const e1 = p1.i * p1.i + p1.q * p1.q, e2 = p2.i * p2.i + p2.q * p2.q;
    if (e1 !== e2) return e1 - e2;
    return p2.q - p1.q;                 // greatest imaginary component first
  });
  if (pts.length < count) throw new Error('V.34: quarter-constellation search radius too small');
  const out = pts.slice(0, count);
  // The search box must strictly contain the disc, or the numbering's tail is wrong.
  const last = out[count - 1];
  if (last.i * last.i + last.q * last.q >= R * R) {
    throw new Error('V.34: quarter-constellation search box does not contain the selected points');
  }
  return out;
}

// ── Trellis (§9.6.3). Figure 9's subset labels, rows Im = −3 … +3, periodic under
// (4, 4) and (4, −4). Checked at load: the quarter has low bits 00, and a quarter
// turn adds one to them (a swapped Im = +1 row once passed everything else).
const FIG9 = [
  [0, 7, 4, 3],   // Im=-3
  [5, 2, 1, 6],   // Im=-1
  [4, 3, 0, 7],   // Im=+1
  [1, 6, 5, 2],   // Im=+3
];
function subsetLabel(p) {
  const re = (((((p.i + 3) / 2) % 4) + 4) % 4);
  const im = (((((p.q + 3) / 2) % 4) + 4) % 4);
  return FIG9[im][re];
}
(function checkFig9() {
  for (let re = -7; re <= 7; re += 2) {
    for (let im = -7; im <= 7; im += 2) {
      const l = subsetLabel({ i: re, q: im });
      if (((re & 3) === 1) && ((im & 3) === 1) && (l & 3) !== 0) {
        throw new Error(`V.34 Figure 9: quarter point (${re},${im}) has label ${l}, low bits not 00`);
      }
      const r = subsetLabel({ i: im, q: -re });          // a quarter turn clockwise
      if ((r & 4) !== (l & 4) || (r & 3) !== ((l + 1) & 3)) {
        throw new Error(`V.34 Figure 9: (${re},${im}) label ${l} turns clockwise to ${r}`);
      }
    }
  }
})();
const TABLE13 = [
  [0x0, 0x0, 0x1, 0x1, 0x8, 0x8, 0x9, 0x9],
  [0x3, 0x2, 0x2, 0x3, 0xB, 0xA, 0xA, 0xB],
  [0x5, 0x5, 0x4, 0x4, 0xD, 0xD, 0xC, 0xC],
  [0x6, 0x7, 0x7, 0x6, 0xE, 0xF, 0xF, 0xE],
  [0x8, 0x8, 0x9, 0x9, 0x0, 0x0, 0x1, 0x1],
  [0xB, 0xA, 0xA, 0xB, 0x3, 0x2, 0x2, 0x3],
  [0xD, 0xD, 0xC, 0xC, 0x5, 0x5, 0x4, 0x4],
  [0xE, 0xF, 0xF, 0xE, 0x6, 0x7, 0x7, 0x6],
];
function conv16Next(state, Y1, Y2) {          // 16-state systematic encoder (Figure 10)
  const Y0 = state & 1;
  const ns = state ^ ((Y1 << 1) | (Y2 << 2) | ((Y2 ^ Y0) << 3) | (Y0 << 4));
  return ns >> 1;
}

// ── Table 7/V.34: a superframe is 280 ms of J data frames of P mapping frames.
// P, not 16, is the switching pattern's period (§8.2).
const T7 = {
  2400: { J: 7, P: 12 }, 2743: { J: 8, P: 12 }, 2800: { J: 7, P: 14 },
  3000: { J: 7, P: 15 }, 3200: { J: 7, P: 16 }, 3429: { J: 8, P: 15 },
};

// ── Table 10/V.34, Minimum-shaping rows (so MP bit 32 is 0), transcribed literally.
const T10_MIN = {
  // Transcribed from the printed table (Minimum columns), for every row RATE_LADDER
  // below runs — the rule-derived framing must reproduce each one.
  '2400/14400': { K: 28, M: 12, L: 96 },
  '2400/16800': { K: 28, M: 12, L: 192 },
  '2400/19200': { K: 28, M: 12, L: 384 },
  '2400/21600': { K: 28, M: 12, L: 768 },
  '3200/19200': { K: 28, M: 12, L: 96 },
  '3200/21600': { K: 26, M: 10, L: 160 },
  '3200/24000': { K: 24, M: 8,  L: 256 },
  '3200/26400': { K: 30, M: 14, L: 448 },
  '3200/28800': { K: 28, M: 12, L: 768 },
  '3200/31200': { K: 26, M: 10, L: 1280 },
  '3429/19200': { K: 25, M: 9,  L: 72 },
  '3429/21600': { K: 31, M: 15, L: 120 },
  '3429/24000': { K: 28, M: 12, L: 192 },
  '3429/26400': { K: 26, M: 10, L: 320 },
  '3429/28800': { K: 24, M: 8,  L: 512 },
  '3429/31200': { K: 29, M: 13, L: 832 },
  '3429/33600': { K: 27, M: 11, L: 1408 },
};

/**
 * One rate's parameters from the rules beside Tables 7–10: §8.2's N = R × 0.28 / J,
 * b = ⌈N/P⌉, r = N − (b−1)P and the SWP counter; 9-1's K = b − 12 − 8q; §9.2's
 * M = ⌈2^(K/8)⌉. Primary channel only. 12 bits or fewer: §9.3.2's parse, no shell.
 */
function framingFor(sRate, bitRate) {
  const { J, P } = T7[sRate];
  const N = Math.round(bitRate * 0.28 / J);
  const b = Math.ceil(N / P), r = N - (b - 1) * P;
  let swp = 0, count = 0;
  for (let i = 0; i < P; i++) { count += r; swp <<= 1; if (count >= P) { count -= P; swp |= 1; } }
  if (b <= 12) return { sRate, bitRate, frameBits: b, kShell: 0, mRings: 1, swp: r === P ? 0xffff : swp };
  let q = 0; while (b - 12 - 8 * q >= 32) q++;
  const K = b - 12 - 8 * q;
  const M = Math.ceil(2 ** (K / 8) - 1e-12);
  return { sRate, bitRate, frameBits: b, kShell: K, mRings: M, swp: r === P ? 0xffff : swp };
}

// Table 8's rates per symbol rate, in 2400 steps up to its ceiling.
const RATE_LADDER = { 2400: [], 3200: [], 3429: [] };
const RATE_SPAN = { 2400: [2400, 21600], 3200: [4800, 31200], 3429: [4800, 33600] };
for (const sRate of Object.keys(RATE_SPAN)) {
  for (let r = RATE_SPAN[sRate][0]; r <= RATE_SPAN[sRate][1]; r += 2400) RATE_LADDER[sRate].push(r);
}

function makeConfig({ sRate, bitRate, frameBits, kShell, mRings, swp = 0xffff, expanded = false }) {
  // frameBits is the high frame's b; a low frame carries b−1 (§8.2, §9.3.1).
  const small = frameBits <= 12;
  if (small && kShell !== 0) throw new Error('bad V.34 config: a frame of 12 bits or fewer has no shell mapper');
  const qBits = small ? 0 : ((frameBits - kShell) / 4 - 3) / 2;
  if (!Number.isInteger(qBits) || qBits < 0) throw new Error('bad V.34 config: q not integer');
  const i3Groups = (n) => (!small ? 4 : n === 12 ? 4 : n === 11 ? 3 : n === 9 ? 1 : 0);
  // §8.2: SWP is P bits wide, "the left-most bit corresponds to the first mapping
  // frame", right-most always 1.
  const frame = T7[sRate];
  if (!frame) throw new Error(`V.34: no Table 7 framing parameters for ${sRate} baud`);
  const { J, P } = frame;
  const swpMask = (1 << P) - 1;
  const swpP = swp & swpMask;
  const switching = swpP !== swpMask;
  if (switching && (swpP & 1) !== 1) {
    throw new Error(`V.34: SWP ${swp.toString(16)} right-most bit must be 1 (§8.2)`);
  }
  const isHighFrame = idx => switching
    ? (((swpP >>> (P - 1 - (((idx % P) + P) % P))) & 1) === 1)
    : true;
  // §8.2 consistency: N data bits per data frame, b = smallest integer ≥ N/P,
  // and the number of high frames per period is r = N − (b−1)P.
  const N = Math.round(bitRate * 0.28 / J);
  const r = N - (frameBits - 1) * P;
  let ones = 0; for (let i = 0; i < P; i++) ones += (swpP >>> i) & 1;
  if (ones !== r) {
    throw new Error(`V.34: SWP ${swp.toString(16)} has ${ones} high frames, §8.2 requires r=${r} ` +
                    `(N=${N}, b=${frameBits}, P=${P})`);
  }
  const ringSize = 1 << qBits;
  const quarterPts = ringSize * mRings;              // = L/4

  // Table 10 cross-check; L is derived (four quarters), so a wrong K or M fails it.
  const row = expanded ? null : T10_MIN[`${sRate}/${bitRate}`];
  if (row) {
    const L = 4 * quarterPts;
    if (kShell !== row.K || mRings !== row.M || L !== row.L) {
      throw new Error(`V.34 ${bitRate}/${sRate}: config gives K=${kShell} M=${mRings} L=${L}, ` +
                      `Table 10 minimum row is K=${row.K} M=${row.M} L=${row.L}`);
    }
  }
  // With every frame high, a data frame's N bits are exactly P frames of b.
  if (!switching && frameBits * P !== N) {
    throw new Error(`V.34: b=${frameBits} × P=${P} is not N=${N} for ${bitRate} at ${sRate} sym/s`);
  }

  const quarter = quarterPoints(quarterPts);
  const key = p => p.i * 10000 + p.q;
  const labelMap = new Map();
  for (let k = 0; k < quarter.length; k++) labelMap.set(key(quarter[k]), k);
  const labelOf = rep => { const v = labelMap.get(key(rep)); return v === undefined ? -1 : v; };

  // §9.1: the quarter's four rotations are disjoint and make L points; invRot inverts.
  {
    const full = new Set();
    for (const p of quarter) {
      for (let rot = 0; rot < 4; rot++) {
        const u = rotCW(p, rot);
        if (full.has(key(u))) throw new Error('V.34: quarter constellation is not rotation-disjoint');
        full.add(key(u));
        const back = invRot(u);
        if (back.rot !== rot || back.rep.i !== p.i || back.rep.q !== p.q) {
          throw new Error('V.34: invRot does not invert the §9.1 rotation');
        }
      }
    }
    if (full.size !== 4 * quarterPts) throw new Error('V.34: expanded constellation is not L points');
  }

  // §9.1/§9.2: labels rise with magnitude, so ring order is magnitude order.
  {
    for (let k = 1; k < quarter.length; k++) {
      const a = quarter[k - 1], b = quarter[k];
      const ea = a.i * a.i + a.q * a.q, eb = b.i * b.i + b.q * b.q;
      if (eb < ea || (eb === ea && b.q > a.q)) throw new Error('V.34: quarter constellation is out of §9.1 order');
    }
    for (let ring = 1; ring < mRings; ring++) {
      const inner = quarter[ring * ringSize - 1], outer = quarter[ring * ringSize];
      const ei = inner.i * inner.i + inner.q * inner.q, eo = outer.i * outer.i + outer.q * outer.q;
      if (eo < ei) throw new Error('V.34: rings are not concentric in label order');
    }
  }

  // Shell mapper tables (§9.4) for this M.
  const n = 8 * (mRings - 1) + 1, M = mRings;
  const g2 = new Array(n).fill(0);
  for (let p = 0; p < n; p++) g2[p] = (p <= 2 * (M - 1)) ? (M - Math.abs(p - (M - 1))) : 0;
  const g4 = new Array(n).fill(0);
  for (let p = 0; p < n; p++) { let s = 0; if (p <= 4 * (M - 1)) for (let i = 0; i <= p; i++) s += g2[i] * g2[p - i]; g4[p] = s; }
  const g8 = new Array(n).fill(0);
  for (let p = 0; p < n; p++) { let s = 0; if (p <= 8 * (M - 1)) for (let i = 0; i <= p; i++) s += g4[i] * g4[p - i]; g8[p] = s; }
  const z8 = new Array(n + 1).fill(0);
  for (let p = 1; p <= n; p++) z8[p] = z8[p - 1] + (g8[p - 1] || 0);

  function indexToRings(R0) {
    let A = 0; while (z8[A + 1] !== undefined && z8[A + 1] <= R0) A++;
    let B = 0, R1;
    for (;;) { let s = 0; for (let p = 0; p < B + 1; p++) s += g4[p] * g4[A - p]; if (R0 - z8[A] - s < 0) break; B++; }
    { let s = 0; for (let p = 0; p < B; p++) s += g4[p] * g4[A - p]; R1 = R0 - z8[A] - s; }
    const R2 = R1 % g4[B], R3 = (R1 - R2) / g4[B];
    let C = 0; for (;;) { let s = 0; for (let p = 0; p < C + 1; p++) s += g2[p] * g2[B - p]; if (R2 - s < 0) break; C++; }
    let R4; { let s = 0; for (let p = 0; p < C; p++) s += g2[p] * g2[B - p]; R4 = R2 - s; }
    let D = 0; for (;;) { let s = 0; for (let p = 0; p < D + 1; p++) s += g2[p] * g2[A - B - p]; if (R3 - s < 0) break; D++; }
    let R5; { let s = 0; for (let p = 0; p < D; p++) s += g2[p] * g2[A - B - p]; R5 = R3 - s; }
    const E = R4 % g2[C], F = (R4 - E) / g2[C], G = R5 % g2[D], H = (R5 - G) / g2[D];
    const m = [[0, 0], [0, 0], [0, 0], [0, 0]];
    if (C < M) { m[0][0] = E; m[0][1] = C - E; } else { m[0][1] = M - 1 - E; m[0][0] = C - m[0][1]; }
    if (B - C < M) { m[1][0] = F; m[1][1] = B - C - F; } else { m[1][1] = M - 1 - F; m[1][0] = B - C - m[1][1]; }
    if (D < M) { m[2][0] = G; m[2][1] = D - G; } else { m[2][1] = M - 1 - G; m[2][0] = D - m[2][1]; }
    if (A - B - D < M) { m[3][0] = H; m[3][1] = A - B - D - H; } else { m[3][1] = M - 1 - H; m[3][0] = A - B - D - m[3][1]; }
    return m;
  }
  function ringsToIndex(m) {
    const C = m[0][0] + m[0][1], E = (C < M) ? m[0][0] : M - 1 - m[0][1];
    const BmC = m[1][0] + m[1][1], F = (BmC < M) ? m[1][0] : M - 1 - m[1][1], B = C + BmC;
    const D = m[2][0] + m[2][1], G = (D < M) ? m[2][0] : M - 1 - m[2][1];
    const AmBmD = m[3][0] + m[3][1], H = (AmBmD < M) ? m[3][0] : M - 1 - m[3][1], A = B + D + AmBmD;
    const R4 = F * g2[C] + E, R5 = H * g2[D] + G;
    let s2 = 0; for (let p = 0; p < C; p++) s2 += g2[p] * g2[B - p]; const R2 = R4 + s2;
    let s3 = 0; for (let p = 0; p < D; p++) s3 += g2[p] * g2[A - B - p]; const R3 = R5 + s3;
    const R1 = R3 * g4[B] + R2;
    let s1 = 0; for (let p = 0; p < B; p++) s1 += g4[p] * g4[A - p];
    return R1 + z8[A] + s1;
  }

  /** Each ring's frequency at each place over every value of k shell bits (BinModem's ring_shares). */
  function ringShares(k) {
    const used = 2 ** k;
    let g7 = [1];
    for (let t = 0; t < 7; t++) {
      const nx = new Array(g7.length + M - 1).fill(0);
      for (let i = 0; i < g7.length; i++) for (let x = 0; x < M; x++) nx[i + x] += g7[i];
      g7 = nx;
    }
    const shares = new Array(M).fill(0);
    for (let total = 0; total < g8.length; total++) {
      const before = z8[total];
      if (before >= used) break;
      const fraction = Math.min(1, (used - before) / g8[total]);
      for (let x = 0; x < M; x++) { const t = total - x; if (t >= 0 && t < g7.length) shares[x] += fraction * g7[t]; }
    }
    const sum = shares.reduce((a, b) => a + b, 0);
    return shares.map((v) => v / sum);
  }

  const groupBits = 3 + 2 * qBits;                 // per-4D-symbol bits after the shell field
  return {
    sRate, bitRate, frameBits, kShell, mRings, qBits, ringSize, quarterPts, expanded, small, i3Groups,
    symsPerFrame: SYMS_PER_FRAME, quarter, labelOf,
    pointForLabel: label => quarter[label],
    indexToRings, ringsToIndex, ringShares,
    swp: swpP, switching, groupBits, J, P, N, highFramesPerPeriod: r,
    frameBitsHigh: frameBits, frameBitsLow: frameBits - 1,
    isHighFrame,
    // data-stream bits drawn for the mapping frame at index idx
    bitsForFrame: idx => (isHighFrame(idx) ? frameBits : frameBits - 1),
  };
}

const CONFIGS = {
  // The four top rates, held against framingFor(); RATE_CONFIGS has the ladder.
  '19200/2400': { sRate: 2400, bitRate: 19200, frameBits: 64, kShell: 28, mRings: 12 },
  '28800/3200': { sRate: 3200, bitRate: 28800, frameBits: 72, kShell: 28, mRings: 12 },
  '31200/3200': { sRate: 3200, bitRate: 31200, frameBits: 78, kShell: 26, mRings: 10 },
  '33600/3429': { sRate: 3429, bitRate: 33600, frameBits: 79, kShell: 27, mRings: 11, swp: 0x14a5 },
};

// Every ladder rate, keyed 'bitRate/sRate' like CONFIGS, from the rules.
const RATE_CONFIGS = {};
for (const sRate of Object.keys(RATE_LADDER)) {
  for (const bitRate of RATE_LADDER[sRate]) RATE_CONFIGS[`${bitRate}/${sRate}`] = framingFor(+sRate, bitRate);
}
for (const [k, c] of Object.entries(CONFIGS)) {
  const g = RATE_CONFIGS[k];
  const swpOf = (x) => (x.swp === undefined ? 0xffff : x.swp);
  if (!g || g.frameBits !== c.frameBits || g.kShell !== c.kShell || g.mRings !== c.mRings ||
      (swpOf(c) & ((1 << T7[c.sRate].P) - 1)) !== (swpOf(g) & ((1 << T7[c.sRate].P) - 1))) {
    throw new Error(`V.34: CONFIGS ${k} disagrees with the §8.2/9-1 rules`);
  }
}

/**
 * A configuration's mean energy in lattice units², computed from the shell bits'
 * distribution and §8.2's high/low mix: §10.1.3's NOTE ties it to training power.
 */
const MEAN_E_CACHE = new Map();
// meanEnergyComputed() per RATE_CONFIGS entry, precomputed (90 ms each);
// v34-mean-energy-check holds it to the computation.
const MEAN_E_TABLE = {
  '2400/2400': 2,
  '4800/2400': 3.375,
  '7200/2400': 6.640869140625,
  '9600/2400': 13.478897094726562,
  '12000/2400': 26.887435913085938,
  '14400/2400': 53.664581298828125,
  '16800/2400': 107.13131332397461,
  '19200/2400': 214.04667854309082,
  '21600/2400': 428.3117036819458,
  '4800/3200': 2,
  '7200/3200': 4.265625,
  '9600/3200': 6.640869140625,
  '12000/3200': 11.68988037109375,
  '14400/3200': 19.997817993164062,
  '16800/3200': 32.398406982421875,
  '19200/3200': 53.664581298828125,
  '21600/3200': 90.63729858398438,
  '24000/3200': 162.74551391601562,
  '26400/3200': 258.59198570251465,
  '28800/3200': 428.3117036819458,
  '31200/3200': 725.1307473182678,
  '4800/3429': 2,
  '7200/3429': 3.625,
  '9600/3429': 5.6396484375,
  '12000/3429': 10,
  '14400/3429': 15.4966064453125,
  '16800/3429': 24.276889038085937,
  '19200/3429': 41.323544311523435,
  '21600/3429': 65.68058929443359,
  '24000/3429': 107.13131332397461,
  '26400/3429': 172.21204681396483,
  '28800/3429': 283.7604335784912,
  '31200/3429': 457.53277454376223,
  '33600/3429': 727.6751909255981,
};
function meanEnergy(cfg, samples = 1 << 16) {
  const key = `${cfg.bitRate}/${cfg.sRate}`;
  if (samples === 1 << 16 && !cfg.expanded && key in MEAN_E_TABLE) return MEAN_E_TABLE[key];
  return meanEnergyComputed(cfg, samples);
}
function meanEnergyComputed(cfg, samples = 1 << 16, bend = null) {
  const key = `${cfg.bitRate}/${cfg.sRate}${cfg.expanded ? '/x' : ''}${bend ? '/b' + bend.theta : ''}`;
  if (samples === 1 << 16 && MEAN_E_CACHE.has(key)) return MEAN_E_CACHE.get(key);
  const ringE = [];
  for (let m = 0; m < cfg.mRings; m++) {
    let e = 0;
    for (let j = 0; j < cfg.ringSize; j++) {
      const p = cfg.quarter[m * cfg.ringSize + j], e0 = p.i * p.i + p.q * p.q;
      // §9.7: with the non-linear encoder, each point leaves as Φ(Θ|u|²/E)·u.
      if (bend) { const ph = projection(bend.theta * e0 / bend.plain); e += ph * ph * e0; } else e += e0;
    }
    ringE.push(e / cfg.ringSize);
  }
  const frameE = (span) => {
    let e = 0;
    for (let i = 0; i < samples; i++) {
      const rings = cfg.indexToRings(Math.floor((i + 0.5) * span / samples));
      for (const pair of rings) for (const ring of pair) e += ringE[ring];
    }
    return e / (samples * 8);
  };
  const hi = frameE(2 ** cfg.kShell);
  const r = cfg.switching ? cfg.highFramesPerPeriod : cfg.P;
  const v = r === cfg.P ? hi : (r * hi + (cfg.P - r) * frameE(2 ** (cfg.kShell - 1))) / cfg.P;
  if (samples === 1 << 16) MEAN_E_CACHE.set(key, v);
  return v;
}

// ── Table 12/V.34: one inversion bit per half data frame, period 2J.
const T12 = {
  8: '0111011111111010',
  7: '01110111111110',
};

/**
 * V0(m), §9.6.3: inversions at multiples of 2P; B1 is sent as the last data frame
 * of a superframe (§10.1.3.1), so data begins on the pattern's first bit.
 */
function superframeV0(J, P, m) {
  const pat = T12[J];
  if (!pat) throw new Error(`V.34: no Table 12 pattern for J=${J}`);
  if (m % (2 * P) !== 0) return 0;
  const h = m / (2 * P);
  return pat.charCodeAt((h + 2 * J - 2) % (2 * J)) === 49 ? 1 : 0;
}

// ── What a far end's MP may ask of this transmitter: BinModem's trellis.rs and
// data.rs, held by v34-encoder-vector-check. §9.6.3.2's codes: state bit i is delay
// i+1's output; y is Table 13's [Y4 Y3 Y2 Y1].
const TRELLIS_CODES = {
  16: {
    inputs: 0b0011, output: (s) => (s >> 3) & 1,
    // Figure 10: the output fed back into the first delay and into the adder
    // after it; Y2 into the first two adders, Y1 into the third.
    next(s, y) {
      const d1 = s & 1, d2 = (s >> 1) & 1, d3 = (s >> 2) & 1, d4 = (s >> 3) & 1, y1 = y & 1, y2 = (y >> 1) & 1;
      return d4 | ((d1 ^ y2 ^ d4) << 1) | ((d2 ^ y2) << 2) | ((d3 ^ y1) << 3);
    },
  },
  32: {
    inputs: 0b1011, output: (s) => (s >> 4) & 1,
    // Figure 11: the output fed back into the first delay only; Y2, Y1, Y4 and Y2
    // into the adders in turn.
    next(s, y) {
      const d = (i) => (s >> i) & 1, y1 = y & 1, y2 = (y >> 1) & 1, y4 = (y >> 3) & 1;
      return d(4) | ((d(0) ^ y2) << 1) | ((d(1) ^ y1) << 2) | ((d(2) ^ y4) << 3) | ((d(3) ^ y2) << 4);
    },
  },
  64: {
    inputs: 0b1111, output: (s) => (s >> 5) & 1,
    // Figure 12, as BinModem traced it wire by wire.
    next(s, y) {
      const d = (i) => (s >> i) & 1, y1 = y & 1, y2 = (y >> 1) & 1, y3 = (y >> 2) & 1, y4 = (y >> 3) & 1;
      const s1 = d(0) ^ d(1), s3 = d(1) ^ y1;
      const n1 = y4 ^ s1 ^ (d(2) & s3), n2 = s1 ^ y3 ^ (y2 & d(2)) ^ d(3), n3 = s3 ^ d(2), n4 = d(2), n5 = d(5), n6 = d(4) ^ y2 ^ d(2);
      return n1 | (n2 << 1) | (n3 << 2) | (n4 << 3) | (n5 << 4) | (n6 << 5);
    },
  },
};
// §9.7's Φ(ζ).
function projection(z) { return 1 + z / 6 + (z * z) / 120; }
/** Mean energy of the mapper's points, and after the non-linear encoder (§9.7's Φ divides by it). */
function exactEnergies(cfg, theta) {
  let shares;
  if (cfg.kShell > 0) {
    const high = (cfg.switching ? cfg.highFramesPerPeriod : cfg.P) / cfg.P;
    const h = cfg.ringShares(cfg.kShell), l = cfg.ringShares(cfg.kShell - 1);
    shares = h.map((v, r) => high * v + (1 - high) * l[r]);
  } else shares = [1];
  const per = cfg.ringSize, lim = cfg.quarter.length - 1;
  const ringE = (ring, bend) => {
    let e = 0;
    for (let n = 0; n < per; n++) { const p = cfg.quarter[Math.min(lim, ring * per + n)]; e += bend(p.i * p.i + p.q * p.q); }
    return e / per;
  };
  const plain = shares.reduce((a, s, r) => a + s * ringE(r, (e) => e), 0);
  const bent = shares.reduce((a, s, r) => a + s * ringE(r, (e) => { const ph = projection(theta * e / plain); return ph * ph * e; }), 0);
  return { plain, bent };
}
// §9.6.2 items 2 and 3: the nearest multiple of `step`, halfway to the smaller
// magnitude.
function roundTo(v, step) {
  const a = Math.abs(v), whole = Math.floor(a / step), rest = a - whole * step;
  return Math.sign(v) * (2 * rest > step ? whole + 1 : whole) * step;
}
// The precoder works in 1/128 of a grid unit, where every value §9.6.2 makes is
// whole; its taps are MP's, 14 bits after the point.
const FINE = 128;
// §9.6.3.3's modulo encoder: whether c(2m)/2 and c(2m+1)/2 (grid units) have real
// and imaginary parts summing to numbers of different parity.
function moduloCarry(c0, c1) {
  const par = (c) => ((((c[0] / 2) + (c[1] / 2)) % 2) + 2) % 2;
  return par(c0) !== par(c1) ? 1 : 0;
}

// ── Coder (stateful across frames within a burst), bound to a config ─────────
// Every 2D symbol on ring 0: a frame of 12 bits or fewer has no shell mapper.
const NO_RINGS = [[0, 0], [0, 0], [0, 0], [0, 0]];

class V34Coder {
  /** tx: the far end's MP for this transmitter: code, nonlinear (Θ 0.3125), precoding (2⁻¹⁴). */
  constructor(cfg, tx = {}) {
    this.cfg = cfg;
    this.code = tx.code || 16;
    this.nonlinear = !!tx.nonlinear;
    this.h = (tx.precoding || [[0, 0], [0, 0], [0, 0]]).map(([a, b]) => [a | 0, b | 0]);
    this.plain = !(this.code !== 16 || this.nonlinear || this.h.some(([a, b]) => a || b));
    if (!TRELLIS_CODES[this.code]) throw new Error(`V.34: no ${this.code}-state trellis code`);
    // What a point leaves multiplied by, for data mode's power to stay TRN's: the
    // mean energy as the mapper makes it, over what the non-linear encoder makes of
    // it (§10.1.3's NOTE). 1 without the non-linear encoder.
    if (this.nonlinear) {
      const { plain, bent } = exactEnergies(cfg, 0.3125);
      this._energy = plain;
      this.powerScale = Math.sqrt(plain / bent);
    } else { this._energy = null; this.powerScale = 1; }
    this.reset();
  }
  // §10.1.3.1: all zeroed before B1, whose first frame is i = 0 (§8).
  reset() { this.zPrev = 0; this.conv = 0; this.rxZPrev = 0; this.m = 0; this.state = 0; this.px = [[0, 0], [0, 0], [0, 0]]; }

  /** p(n) and c(n) for the next symbol, in FINE units (§9.6.2). */
  _predict() {
    let qr = 0, qi = 0;
    for (let k = 0; k < 3; k++) {
      const x = this.px[k], h = this.h[k];
      qr += x[0] * h[0] - x[1] * h[1];
      qi += x[0] * h[1] + x[1] * h[0];
    }
    const p = [roundTo(qr, 16384) / 16384, roundTo(qi, 16384) / 16384];
    const step = 2 * (this.cfg.frameBitsHigh < 56 ? 1 : 2) * FINE;   // 2w, 9-29
    return { p, c: [roundTo(p[0], step), roundTo(p[1], step)] };
  }

  /** Table 11, as BinModem's encoder runs it: for any code, precoder and Θ. */
  _encodeFrameFull(bits, high) {
    const cfg = this.cfg, K = cfg.kShell, q = cfg.qBits, RS = cfg.ringSize, code = TRELLIS_CODES[this.code];
    const kReal = cfg.small ? 0 : high ? K : K - 1;
    let R0 = 0;
    for (let i = 0; i < kReal; i++) if (bits[i]) R0 += 2 ** i;
    const rings = cfg.small ? NO_RINGS : cfg.indexToRings(R0);
    const withI3 = cfg.i3Groups(bits.length);
    const pts = [];
    let bp = kReal;
    const lim = cfg.quarter.length - 1;
    for (let j = 0; j < 4; j++) {
      const I1 = bits[bp++], I2 = bits[bp++], I3 = j < withI3 ? bits[bp++] : 0;
      const Qk = [0, 0];
      for (let k = 0; k < 2; k++) { let v = 0; for (let t = 0; t < q; t++) v |= bits[bp++] << t; Qk[k] = v; }
      this.zPrev = (this.zPrev + I2 + 2 * I3) & 3;                    // §9.5
      const Z = this.zPrev;
      const v0 = cfg.pointForLabel(Math.min(lim, Qk[0] + RS * rings[j][0]));
      const v1 = cfg.pointForLabel(Math.min(lim, Qk[1] + RS * rings[j][1]));
      const u0 = rotCW(v0, Z);
      const a = this._predict();
      const y0 = [u0.i * FINE + a.c[0], u0.q * FINE + a.c[1]];
      const x0 = [y0[0] - a.p[0], y0[1] - a.p[1]];
      this.px = [x0, this.px[0], this.px[1]];
      const b = this._predict();
      const carry = moduloCarry([a.c[0] / FINE, a.c[1] / FINE], [b.c[0] / FINE, b.c[1] / FINE]);
      const U0 = code.output(this.state) ^ carry ^ superframeV0(cfg.J, cfg.P, this.m++);
      const u1 = rotCW(v1, (Z + 2 * I1 + U0) & 3);
      const y1 = [u1.i * FINE + b.c[0], u1.q * FINE + b.c[1]];
      const x1 = [y1[0] - b.p[0], y1[1] - b.p[1]];
      this.px = [x1, this.px[0], this.px[1]];
      const g = (y) => ({ i: y[0] / FINE, q: y[1] / FINE });
      const yIn = TABLE13[subsetLabel(g(y0))][subsetLabel(g(y1))] & code.inputs;
      this.state = code.next(this.state, yIn);
      for (const x of [x0, x1]) {
        const pi = x[0] / FINE, pq = x[1] / FINE;
        const phi = this.nonlinear ? projection(0.3125 * (pi * pi + pq * pq) / this._energy) : 1;
        pts.push({ i: pi * phi, q: pq * phi });
      }
    }
    return pts;
  }

  // A low frame (high=false) takes b−1 bits; the forced-0 top shell bit is added here.
  encodeFrame(bits, high = true) {                 // -> symsPerFrame points
    if (!this.plain) return this._encodeFrameFull(bits, high);
    const cfg = this.cfg, K = cfg.kShell, q = cfg.qBits, RS = cfg.ringSize;
    const kReal = cfg.small ? 0 : high ? K : K - 1;  // real shell bits drawn from the stream
    let R0 = 0;
    for (let i = 0; i < kReal; i++) if (bits[i]) R0 += 2 ** i;  // S1 is LSB (eq 9-7); bit 2^(K−1) stays 0 when low
    const rings = cfg.small ? NO_RINGS : cfg.indexToRings(R0);
    const withI3 = cfg.i3Groups(bits.length);
    const pts = [];
    let bp = kReal;
    for (let j = 0; j < 4; j++) {
      const I1 = bits[bp++], I2 = bits[bp++], I3 = j < withI3 ? bits[bp++] : 0;
      const Qk = [0, 0];
      for (let k = 0; k < 2; k++) { let v = 0; for (let t = 0; t < q; t++) v |= bits[bp++] << t; Qk[k] = v; }
      const I = I2 + 2 * I3;
      const Z = (I + this.zPrev) & 3;
      // Eq. (9-32): U0 = Y0 ⊕ C0 ⊕ V0. C0 = 0 with no precoder; V0 is superframe sync.
      const U0 = (this.conv & 1) ^ superframeV0(cfg.J, cfg.P, this.m++);
      const u0 = rotCW(cfg.pointForLabel(Qk[0] + RS * rings[j][0]), Z);
      const u1 = rotCW(cfg.pointForLabel(Qk[1] + RS * rings[j][1]), (Z + 2 * I1 + U0) & 3);
      const y = TABLE13[subsetLabel(u0)][subsetLabel(u1)];
      this.conv = conv16Next(this.conv, y & 1, (y >> 1) & 1);
      this.zPrev = Z;
      pts.push(u0, u1);
    }
    return pts;
  }

  decodeFrame(pts, high = true) {                 // symsPerFrame points -> bitsForFrame bits
    const cfg = this.cfg, K = cfg.kShell, q = cfg.qBits, RS = cfg.ringSize;
    const kReal = cfg.small ? 0 : high ? K : K - 1;
    const nb = high ? cfg.frameBitsHigh : cfg.frameBitsLow;
    const withI3 = cfg.i3Groups(nb);
    const bits = new Array(cfg.small ? nb : kReal + 4 * cfg.groupBits).fill(0);
    const rings = [[0, 0], [0, 0], [0, 0], [0, 0]];
    let bp = kReal;
    for (let j = 0; j < 4; j++) {
      const a = invRot(pts[2 * j]), b = invRot(pts[2 * j + 1]);
      const label0 = cfg.labelOf(a.rep), label1 = cfg.labelOf(b.rep);
      rings[j][0] = label0 >> q; rings[j][1] = label1 >> q;
      const Q0 = label0 & (RS - 1), Q1 = label1 & (RS - 1);
      const Z = a.rot;
      const I = (Z - this.rxZPrev) & 3;
      const value = (b.rot - a.rot) & 3;                        // = 2·I1 + U0
      const I1 = value >> 1;                                    // U0 discarded (redundant)
      const I2 = I & 1, I3 = (I >> 1) & 1;
      this.rxZPrev = Z;
      bits[bp++] = I1; bits[bp++] = I2;
      if (j < withI3) bits[bp++] = I3;
      for (let t = 0; t < q; t++) bits[bp++] = (Q0 >> t) & 1;
      for (let t = 0; t < q; t++) bits[bp++] = (Q1 >> t) & 1;
    }
    const R0 = cfg.small ? 0 : cfg.ringsToIndex(rings);
    for (let i = 0; i < kReal; i++) bits[i] = (Math.floor(R0 / 2 ** i)) & 1;  // low: 2^(K−1) bit is the dropped forced 0
    return bits;
  }
}

/**
 * V34Viterbi: §9.6's 16-state code, decoded DEPTH 4D symbols late. Branches from
 * state s are the label pairs of parity (s & 1) ⊕ V0 (eq. 9-32); a branch's metric is
 * its nearest pair of points. A decision off the constellation falls back to the slice.
 */
const VIT_DEPTH = 40;                               // 4D symbols of traceback
// For a coordinate v and Figure 9's residue index k (0..3, the (p+3)/2 mod 4 of
// subsetLabel), the nearest odd p with that index.
function nearestOfIndex(v, k) {
  const base = 2 * k - 3;                           // index k ⇔ p ≡ 2k − 3 (mod 8)
  return base + 8 * Math.round((v - base) / 8);
}
// The 64 label pairs grouped by (parity, y's two low bits), with y itself.
const VIT_GROUPS = (() => {
  const g = Array.from({ length: 8 }, () => []);
  for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) {
    const y = TABLE13[a][b];
    g[(((a ^ b) & 1) << 2) | (y & 3)].push([a, b]);
  }
  return g;
})();
// conv16Next for every state and (Y1, Y2), as yl = Y1 | Y2 << 1.
const CONV16_NEXT = Int8Array.from({ length: 64 }, (_, n) => conv16Next(n >> 2, n & 1, (n >> 1) & 1));
// VIT_GROUPS flattened: group g's pairs at [VIT_OFF[g], VIT_OFF[g + 1]).
const VIT_OFF = new Int32Array(9), VIT_A = [], VIT_B = [];
for (let g = 0; g < 8; g++) { VIT_OFF[g] = VIT_A.length; for (const [a, b] of VIT_GROUPS[g]) { VIT_A.push(a); VIT_B.push(b); } }
VIT_OFF[8] = VIT_A.length;

/** Allocation-free: survivors in a ring of typed arrays, candidates kept by label. */
class V34Viterbi {
  constructor(J, P) {
    this.J = J; this.P = P;
    this.m = 0;                                     // 4D symbols since B1 (V0's counter)
    this.metric = new Float64Array(16).fill(1e30); this.metric[0] = 0;   // the encoder starts at 0
    this._next = new Float64Array(16);
    this.pending = null;                            // the first 2D symbol of a pair
    this.out = [];                                  // decided points, in order
    this._gm = new Float64Array(8); this._ga = new Int8Array(8); this._gb = new Int8Array(8);
    this._d0 = new Float64Array(8); this._d1 = new Float64Array(8);
    const N = VIT_DEPTH + 1;
    this._ring = Array.from({ length: N }, () => ({
      prev: new Int8Array(16), pa: new Int8Array(16), pb: new Int8Array(16),
      i0: new Float64Array(8), q0: new Float64Array(8), i1: new Float64Array(8), q1: new Float64Array(8),
    }));
    this._head = 0; this._len = 0;                  // oldest entry, and how many are kept
  }
  /** Nearest point of each of the 8 labels to x, into d (distance), pi, pq. */
  static _labelsInto(x, d, pi8, pq8) {
    d.fill(Infinity);
    for (let kq = 0; kq < 4; kq++) {
      const pq = nearestOfIndex(x[1], kq), dq = (x[1] - pq) ** 2;
      for (let ki = 0; ki < 4; ki++) {
        const pi = nearestOfIndex(x[0], ki), dd = (x[0] - pi) ** 2 + dq;
        const l = FIG9[kq][ki];
        if (dd < d[l]) { d[l] = dd; pi8[l] = pi; pq8[l] = pq; }
      }
    }
  }
  /** Nearest point of each of the 8 labels to x: [{d, i, q}] by label. */
  static _labels(x) {
    const d = new Float64Array(8), pi = new Float64Array(8), pq = new Float64Array(8);
    V34Viterbi._labelsInto(x, d, pi, pq);
    return Array.from({ length: 8 }, (_, l) => ({ d: d[l], i: pi[l], q: pq[l] }));
  }
  /** One received 2D symbol [re, im]; decided points appear in `out`. */
  push(x) {
    if (!this.pending) { this.pending = x; return; }
    const N = this._ring.length;
    const slot = this._ring[(this._head + this._len) % N];
    const d0 = this._d0, d1 = this._d1;
    V34Viterbi._labelsInto(this.pending, d0, slot.i0, slot.q0);
    V34Viterbi._labelsInto(x, d1, slot.i1, slot.q1);
    this.pending = null;
    // Each group's best pair.
    const gm = this._gm, ga = this._ga, gb = this._gb;
    for (let g = 0; g < 8; g++) {
      let bd = Infinity, ba = -1, bb = -1;
      for (let j = VIT_OFF[g]; j < VIT_OFF[g + 1]; j++) {
        const a = VIT_A[j], b = VIT_B[j], dd = d0[a] + d1[b];
        if (dd < bd) { bd = dd; ba = a; bb = b; }
      }
      gm[g] = bd; ga[g] = ba; gb[g] = bb;
    }
    const v0 = superframeV0(this.J, this.P, this.m++);
    const next = this._next.fill(Infinity), prev = slot.prev, pa = slot.pa, pb = slot.pb;
    pa.fill(-1);
    for (let st = 0; st < 16; st++) {
      const base = this.metric[st];
      if (base >= 1e29) continue;
      const par = (st & 1) ^ v0;
      for (let yl = 0; yl < 4; yl++) {
        const g = (par << 2) | yl;
        const ns = CONV16_NEXT[(st << 2) | yl];
        const m = base + gm[g];
        if (m < next[ns]) { next[ns] = m; prev[ns] = st; pa[ns] = ga[g]; pb[ns] = gb[g]; }
      }
    }
    let lo = Infinity; for (let st = 0; st < 16; st++) if (next[st] < lo) lo = next[st];
    for (let st = 0; st < 16; st++) next[st] -= lo;  // keep the metrics bounded
    this._next = this.metric; this.metric = next;
    this._len++;
    if (this._len > VIT_DEPTH) {
      // Trace back from the best state to the oldest kept symbol and decide it.
      let st = 0; for (let k = 1; k < 16; k++) if (this.metric[k] < this.metric[st]) st = k;
      for (let h = this._len - 1; h > 0; h--) st = this._ring[(this._head + h) % N].prev[st];
      const old = this._ring[this._head];
      const a = old.pa[st], b = old.pb[st];
      this.out.push({ i: old.i0[a], q: old.q0[a] }, { i: old.i1[b], q: old.q1[b] });
      this._head = (this._head + 1) % N; this._len--;
    }
  }
}

/** The same rate on Table 10's Expanded column: M = round(1.25·2^(K/8)), not less than the minimum. */
function expandedFraming(c) {
  const min = Math.ceil(2 ** (c.kShell / 8));
  return { ...c, mRings: Math.max(min, Math.round(1.25 * 2 ** (c.kShell / 8))), expanded: true };
}

module.exports = { V34Coder, V34Viterbi, expandedFraming, TRELLIS_CODES, exactEnergies, VIT_DEPTH, makeConfig, CONFIGS, RATE_CONFIGS, RATE_LADDER, framingFor, meanEnergy, meanEnergyComputed, MEAN_E_TABLE, SYMS_PER_FRAME, sliceOdd, invRot, quarterPoints, T12, superframeV0,
  // For the check harnesses, which re-derive Y0 from transmitted points.
  _trellis: { TABLE13, subsetLabel, conv16Next } };
