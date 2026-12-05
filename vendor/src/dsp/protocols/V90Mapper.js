'use strict';

/**
 * V.90 (09/98) downstream PCM encode/decode: the G.711 µ-law codebook (Table 1),
 * constellations Cᵢ (§5.4.4), modulus encoder (§5.4.3), sign-bit parser (§5.4.2,
 * Table 3) and spectral shaper (§5.4.6, Figure 2). Downstream is not modulation:
 * the symbols are the 8 kHz PCM samples, so everything hard is this mapper.
 *
 * A data frame is six symbols carrying D = S + K bits, rate = D·8000/6. The six
 * follows T1 robbed-bit signalling's period; with no RBS here all six Cᵢ are equal.
 *   §5.4.2  d0..d(S−1) → signs; the rest → R0 = b0 + b1·2 + … (b0 the LSB)
 *   §5.4.3  Kᵢ = Rᵢ mod Mᵢ, Rᵢ₊₁ = (Rᵢ − Kᵢ)/Mᵢ, needing ∏Mᵢ ≥ 2^K
 *   §5.4.4  Kᵢ labels Cᵢ descending by magnitude (0 = largest)
 *   §5.4.6  sign bit 1 ⇒ positive
 *
 * Shaper: Sr = 6 − S redundant signs, one per shaping frame of 6/Sr positions
 * (position 0, sent as 0). Per frame one of four inversion rules on a 2-state
 * trellis (A none 0→0, B all 0→1, C even 1→0, D odd 1→1), minimising
 *   y[n] = x[n] − b₁x[n−1] + a₁y[n−1];  v[n] = y[n] − b₂y[n−1] + a₂v[n−1];
 *   w[n] = v²[n] + w[n−1]
 * with a₁, a₂, b₁, b₂ from CP. It costs no data: §5.4.5.2-.4's two differential
 * chains let the receiver recover the bits without knowing the rule. Lookahead
 * (0..3) is the encoder's choice only.
 *
 * The codebook is selected from, never simulated: no quantiser, nothing companded;
 * a real digital path enforces it, here it is self-imposed. No RBS, pad, law
 * detection, impairment learning or loop equaliser: the network segment they
 * repair is not on this transport. D = 42 gives a true 56 000, past the FCC
 * limit that held real links to 53 333; Table 15's power still applies.
 */

// ─── G.711 µ-law codebook (Table 1/V.90) ─────────────────────────────────────
// Ucode u ∈ 0..127 is the magnitude index: segment = u>>4, mantissa = u&15.
// Magnitude is on G.711's 14-bit scale, 0 (u=0) … 8031 (u=127), monotonic in u.
// Minimum spacing is 2 (inside segment 0) and doubles per segment.
const UCODES = 128;
function ucodeMagnitude(u) {
  const seg = (u >> 4) & 7, man = u & 15;
  return (((man << 1) | 33) << seg) - 33;      // = (2·man + 33)·2^seg − 33
}
const MAG = new Int32Array(UCODES);
for (let u = 0; u < UCODES; u++) MAG[u] = ucodeMagnitude(u);
// Table 1/V.90's A-law column on the same scale: G.711 A-law's linear value, on
// the sixteen-bit scale, over four. A digital modem on an A-law network sends
// these levels for the same Ucodes (§3.6); its first two chords are evenly spaced.
const A_MAG = new Int32Array(UCODES);
for (let u = 0; u < UCODES; u++) {
  const chord = u >> 4, step = u & 15;
  A_MAG[u] = (u < 32 ? 16 * u + 8 : ((2 * step + 33) << (chord - 1)) * 8) / 4;
}

// The G.711 µ-law octet for (ucode, sign). G.711 transmits the complement, and
// bit 7 set means POSITIVE in V.90's convention (sign bit 1 ⇒ positive voltage).
// Provided for provenance/verification; the wire here carries linear values.
function ulawOctet(u, positive) {
  return (~(((positive ? 1 : 0) << 7) | (u & 0x7f))) & 0xff;
}

// ─── Transport scaling ───────────────────────────────────────────────────────
// G.711's 14-bit scale → the transport's 16-bit linear PCM: ×4. Peak 8031·4 =
// 32124 (0.980 of full scale, no clipping) and the minimum µ-law step becomes
// 8 LSB — comfortably above the ±1 LSB the Float32→Int16→Float32 transport
// round-trip costs, so codewords recover exactly by nearest-level slicing.
const PCM_SCALE = 4;
const FULL = 32768;
const toFloat = signedMag => (signedMag * PCM_SCALE) / FULL;
const fromFloat = f => Math.round((f * FULL) / PCM_SCALE);

// ─── Constellation sets Cᵢ (§5.4.4) ──────────────────────────────────────────
// A constellation is a 128-bit mask over the Ucodes (exactly the form CP carries).
// Members are labelled DESCENDING by magnitude: label 0 = largest.
function maskFromUcodes(list) {
  const m = new Uint8Array(16);
  for (const u of list) m[u >> 3] |= 1 << (u & 7);
  return m;
}
function ucodesFromMask(mask) {
  const out = [];
  for (let u = 0; u < UCODES; u++) if (mask[u >> 3] & (1 << (u & 7))) out.push(u);
  return out;
}
function buildConstellation(mask, arrived) {
  const members = ucodesFromMask(mask).sort((a, b) => MAG[b] - MAG[a]);  // descending
  const byUcode = new Int32Array(UCODES).fill(-1);
  for (let l = 0; l < members.length; l++) byUcode[members[l]] = l;
  // The labels follow the codewords SENT (5.4.4); a receiver slices against the
  // levels they ARRIVE at, which `arrived` gives, per Ucode, where the route moves
  // them (a pad, the other law, a robbed bit): the analogue modem's DIL measures it.
  const magOf = (u) => (arrived ? arrived[u] : MAG[u]);
  const ascMag = members.map((u, l) => ({ u, l, mag: magOf(u) })).sort((a, b) => a.mag - b.mag);
  // The closest two levels, the quietest against its own negative included.
  let dmin = ascMag.length ? 2 * ascMag[0].mag : 0;
  for (let i = 1; i < ascMag.length; i++) dmin = Math.min(dmin, ascMag[i].mag - ascMag[i - 1].mag);
  return {
    mask, members, M: members.length, labelToUcode: members, ucodeToLabel: byUcode,
    // magnitudes in ascending order with their labels, for nearest-level slicing
    ascMag, dmin,
  };
}

// Nearest legal level in C for a received 14-bit-scale signed value.
// Returns {label, positive}. Binary search on ascending magnitude.
function sliceLevel(C, signedValue) {
  const positive = signedValue >= 0;
  const mag = Math.abs(signedValue);
  const a = C.ascMag;
  let lo = 0, hi = a.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid].mag < mag) lo = mid + 1; else hi = mid;
  }
  let best = lo;
  if (lo > 0 && Math.abs(a[lo - 1].mag - mag) <= Math.abs(a[lo].mag - mag)) best = lo - 1;
  return { label: a[best].l, positive, err: mag - a[best].mag };
}

// ─── Default downstream constellation ─────────────────────────────────────
// 56 000 at (K,S) = (39,3) needs ∏Mᵢ ≥ 2³⁹, so Mᵢ ≥ 91 (90⁶ < 2³⁹ ≤ 91⁶): the 91
// largest Ucodes (37..127), dropping the finely spaced codes near zero. Sized for
// the shaping-maximal pair, so every legal (K,S) fits.
const DEFAULT_UCODE_MIN = 37;
function defaultMask() {
  const list = [];
  for (let u = DEFAULT_UCODE_MIN; u < UCODES; u++) list.push(u);
  return maskFromUcodes(list);
}

// Average constellation power (14-bit scale, mean of magnitude²) — reported so
// the power deviation above can be stated with a real number rather than a claim.
function averagePower(C) {
  let s = 0;
  for (const u of C.members) s += MAG[u] * MAG[u];
  return s / C.members.length;
}

// ─── Modulus encoder / decoder (§5.4.3) ──────────────────────────────────────
// R0 < 2^K ≤ ∏Mᵢ. At K = 39 that is < 5.5e11, well inside the exact-integer
// range of a double (2⁵³), so plain Number arithmetic is exact — but bitwise
// operators are 32-bit and must NOT be used on these values.
function modulusEncode(R0, M) {
  const K = new Array(M.length);
  let R = R0;
  for (let i = 0; i < M.length; i++) {
    const k = R % M[i];
    K[i] = k;
    R = (R - k) / M[i];
  }
  return K;
}
function modulusDecode(K, M) {
  let R = 0;
  for (let i = M.length - 1; i >= 0; i--) R = R * M[i] + K[i];
  return R;
}

// ─── Sign-bit parser (Table 3/V.90) ──────────────────────────────────────────
// Sr shaping frames of 6/Sr positions. Position 0 of each is the redundant bit
// (initialised 0); the remaining positions take s0, s1, … in order. Reproduces
// Table 3 for Sr = 1 (one 6-position frame), 2 (two 3-position) and 3 (three
// 2-position). Sr = 0 (S = 6) means no shaping at all: signs are the data bits.
function shapingLayout(Sr) {
  if (Sr === 0) return { frames: 0, width: 0, dataPerFrame: 0 };
  if (6 % Sr !== 0) throw new Error(`V.90: Sr=${Sr} does not divide the 6-symbol frame`);
  const width = 6 / Sr;
  return { frames: Sr, width, dataPerFrame: width - 1 };
}

// ─── Spectral shaper (§5.4.6, Figure 2) ──────────────────────────────────────
// Rules, as functions over a shaping frame's sign array (true = positive).
const RULE_A = 0, RULE_B = 1, RULE_C = 2, RULE_D = 3;
function applyRule(signs, rule) {
  const out = signs.slice();
  for (let k = 0; k < out.length; k++) {
    if (rule === RULE_B) out[k] = !out[k];
    else if (rule === RULE_C && (k % 2) === 0) out[k] = !out[k];
    else if (rule === RULE_D && (k % 2) === 1) out[k] = !out[k];
  }
  return out;
}
// 2-state trellis: from state 0 rules {A,B}; from state 1 rules {C,D}.
// A→0, B→1, C→0, D→1.
const ALLOWED = [[RULE_A, RULE_B], [RULE_C, RULE_D]];
const NEXT_STATE = { [RULE_A]: 0, [RULE_B]: 1, [RULE_C]: 0, [RULE_D]: 1 };

// Quantise a shaper coefficient the way CP carries it: 8-bit two's complement
// with 6 bits after the binary point, |value| ≤ 1.
function quantCoef(v) {
  let q = Math.round(v * 64);
  if (q > 127) q = 127; if (q < -128) q = -128;
  return q / 64;
}
const DEFAULT_COEFS = { a1: 0, b1: -1, a2: 0, b2: 0 };   // y[n] = x[n] + x[n−1] ⇒ minimising w suppresses DC

/**
 * The shaper's filter state. Kept separately from the trellis search so a
 * candidate branch can be evaluated on a copy and discarded.
 */
// Sentinel for clone(): skip the coefficient quantisation, every field is assigned.
const NO_INIT = Symbol('no-init');

class ShaperFilter {
  constructor(coefs) {
    if (coefs === NO_INIT) return;
    const c = coefs || DEFAULT_COEFS;
    this.a1 = quantCoef(c.a1); this.b1 = quantCoef(c.b1);
    this.a2 = quantCoef(c.a2); this.b2 = quantCoef(c.b2);
    this.reset();
  }
  reset() { this.xPrev = 0; this.yPrev = 0; this.vPrev = 0; }
  // Explicit field copy, not Object.create + Object.assign: this runs once per
  // candidate inside the shaper search, and the generic path builds a fresh hidden
  // class each time. Same four coefficients and three state variables.
  clone() {
    const f = new ShaperFilter(NO_INIT);
    f.a1 = this.a1; f.b1 = this.b1; f.a2 = this.a2; f.b2 = this.b2;
    f.xPrev = this.xPrev; f.yPrev = this.yPrev; f.vPrev = this.vPrev;
    return f;
  }
  // Feed one emitted linear PCM value; return the incremental metric v².
  step(x) {
    const y = x - this.b1 * this.xPrev + this.a1 * this.yPrev;
    const v = y - this.b2 * this.yPrev + this.a2 * this.vPrev;
    this.xPrev = x; this.yPrev = y; this.vPrev = v;
    return v * v;
  }
}

// ─── Rate ladder (Table 2/V.90) ───────────────────────────────────────────
// All 25 rows (K = 15..39) are K ≥ 15, 3 ≤ S ≤ 6, 21 ≤ K + S ≤ 42: 28 000 to
// 56 000 in 1333⅓ steps, 22 rates. CP carries drn = D − 20 (Table 14, bits 20:24)
// and Sr (31:32), which pin (K,S). 56 000 has four pairs, (36,6) to (39,3); the
// largest legal Sr is the default, so the shaper always runs.
const SYMS_PER_FRAME = 6;
const SYMBOL_RATE = 8000;
const D_MIN = 21, D_MAX = 42, K_MIN = 15, S_MIN = 3, S_MAX = 6;

function rateForD(D) { return (D * SYMBOL_RATE) / SYMS_PER_FRAME; }
function isLegalPair(K, S) {
  return Number.isInteger(K) && Number.isInteger(S) &&
         K >= K_MIN && S >= S_MIN && S <= S_MAX &&
         (K + S) >= D_MIN && (K + S) <= D_MAX;
}
/** Every (K,S) Table 2 permits, in ascending rate then ascending Sr. */
function legalPairs() {
  const out = [];
  for (let D = D_MIN; D <= D_MAX; D++) {
    for (let S = S_MAX; S >= S_MIN; S--) {
      const K = D - S;
      if (isLegalPair(K, S)) out.push({ K, S, D, Sr: SYMS_PER_FRAME - S, rate: rateForD(D) });
    }
  }
  return out;
}
/** The rates the ladder offers, ascending. */
function legalRates() {
  const s = new Set(legalPairs().map(p => p.rate));
  return [...s].sort((a, b) => a - b);
}

/**
 * Build a configuration. `rate` is a bit/s value on the ladder; `Sr` optionally
 * pins the shaping redundancy (0..3). Without Sr we take the largest legal one
 * — most shaping, and for 56 000 that is the (39,3) pair.
 */
function makeConfig(rate, Sr) {
  const D = Math.round((rate * SYMS_PER_FRAME) / SYMBOL_RATE);
  // Ladder rates are multiples of 8000/6, so most are not integers (29333⅓ …).
  // Accept anything within a bit/s of a real rung and then work from the
  // canonical value, so a caller may pass a rounded 29333 and still land on D=22.
  if (Math.abs(rateForD(D) - rate) > 1) {
    throw new Error(`V.90: ${rate} is not on the ladder (rungs are multiples of ${SYMBOL_RATE}/${SYMS_PER_FRAME})`);
  }
  let S;
  if (Sr == null) {
    S = null;
    for (let cand = S_MIN; cand <= S_MAX; cand++) if (isLegalPair(D - cand, cand)) { S = cand; break; }
  } else {
    S = SYMS_PER_FRAME - Sr;
  }
  const K = D - S;
  if (S == null || !isLegalPair(K, S)) {
    throw new Error(`V.90: no legal (K,S) for ${rate} bit/s${Sr == null ? '' : ` at Sr=${Sr}`}`);
  }
  return {
    rate: rateForD(D), K, S, D, Sr: SYMS_PER_FRAME - S, bitRate: rateForD(D),
    drn: D - 20,                                  // §Table 14 bits 20:24
    layout: shapingLayout(SYMS_PER_FRAME - S), symsPerFrame: SYMS_PER_FRAME,
  };
}
/** Inverse of the CP encoding: drn (1..22) + Sr (0..3) → configuration. */
function configFromCP(drn, Sr) { return makeConfig(rateForD(drn + 20), Sr); }

// Table 17/V.90's Phase 4 (training) range, which is not Table 2's: K from 6 to
// 24, S from 3 to 6 — training constellations are the sparse ones.
const KT_MIN = 6, KT_MAX = 24;

/**
 * CPt's training configuration: Table 14's "(drn + 8)*8000/6 in CPt", where CP
 * is +20. Both ends once read +20, which loopback cannot catch; BinModem did.
 */
function trainingConfig(drn, Sr) {
  const D = drn + 8, S = SYMS_PER_FRAME - Sr, K = D - S;
  if (!Number.isInteger(K) || K < KT_MIN || K > KT_MAX || S < S_MIN || S > S_MAX) {
    throw new Error(`V.90: CPt drn ${drn} Sr ${Sr} is outside Table 17 (K ${K}, S ${S})`);
  }
  return {
    rate: rateForD(D), K, S, D, Sr, bitRate: rateForD(D),
    drn, layout: shapingLayout(Sr), symsPerFrame: SYMS_PER_FRAME,
  };
}


/**
 * One direction of the downstream channel. encodeFrame(bits) takes cfg.D bits and
 * returns six PCM values, or null while the shaper's lookahead fills;
 * decodeFrame(values) is its exact inverse and never lags.
 */
class V90Coder {
  constructor(cfg, constellations, opts = {}) {
    this.cfg = cfg;
    this.C = constellations;                 // six constellation objects
    this.coefs = opts.coefs || DEFAULT_COEFS;
    this.mag = opts.mag || MAG;              // the transmitter's law (MAG or A_MAG)
    this.lookahead = opts.lookahead == null ? 1 : Math.max(0, Math.min(3, opts.lookahead));
    const prod = this.C.reduce((a, c) => a * c.M, 1);
    if (prod < 2 ** cfg.K) {
      throw new Error(`V.90: constellation too small — ∏Mᵢ = ${prod} < 2^${cfg.K} = ${2 ** cfg.K}`);
    }
    this.reset();
  }

  reset() {
    this.txSign = 0;                         // §5.4.5.1's $5 of the previous frame, TX
    this.rxSign = 0;                         // and RX
    this.txState = 0;                        // trellis state, TX
    this.txFilter = new ShaperFilter(this.coefs);
    this.pending = [];                       // shaping frames awaiting a committed rule
    this.doneFrames = [];                    // data frames with all signs committed
    // §5.4.5.2–.4's two differential codings, each a chain across the whole
    // connection: Table 4's on the odd bits, and t_j(k) = p′_j(k) ⊕ t_(j−1)(k)
    // position by position against the shaping frame before. TX and RX each.
    this.txOdd = false; this.txT = null;
    this.rxOdd = false; this.rxT = null;
  }

  // ── TX ────────────────────────────────────────────────────────────────────
  /** cfg.D bits → six signed PCM values, or null while the pipeline fills. */
  encodeFrame(bits) {
    const { K, S, Sr, layout } = this.cfg;
    // §5.4.2 parse: d0..d(S−1) are the sign bits, dS.. are the modulus bits.
    const signBits = bits.slice(0, S);
    let R0 = 0;
    for (let i = 0; i < K; i++) if (bits[S + i]) R0 += 2 ** i;      // b0 is the LSB
    // §5.4.3 modulus encode → §5.4.4 magnitudes.
    const M = this.C.map(c => c.M);
    const labels = modulusEncode(R0, M);
    const mags = labels.map((l, i) => this.mag[this.C[i].labelToUcode[l]]);

    if (Sr === 0) {
      // §5.4.5.1: "$0 = s0 ⊕ ($5 of the previous data frame); and $i = si ⊕ $i–1".
      // The signs are DIFFERENTIALLY coded with no shaping, not the data bits as
      // they stand: both ends here skipped it, so loopback agreed, and BinModem's
      // decoder read every frame's signs wrong. §5.4.6: 1 is positive.
      let prev = this.txSign;
      const out = mags.map((m, i) => { prev = (signBits[i] ? 1 : 0) ^ prev; return prev ? m : -m; });
      this.txSign = prev;
      return out;
    }

    // Partition the six sign positions into Sr shaping frames (Table 3).
    const { frames, width, dataPerFrame } = layout;
    const dataFrame = { mags, signs: new Array(6).fill(true), remaining: frames };
    for (let j = 0; j < frames; j++) {
      // Table 3: p_j(0) = 0, the redundancy, and s0, s1, … in order after it.
      const p = new Array(width).fill(false);
      for (let k = 1; k < width; k++) p[k] = !!signBits[j * dataPerFrame + (k - 1)];
      // Table 4: each odd bit is added to the odd bit before it, the frame
      // before's last where this frame has none. Even bits pass.
      for (let k = 1; k < width; k += 2) { p[k] = p[k] !== this.txOdd; this.txOdd = p[k]; }
      // The second differential: against the previous shaping frame, by position.
      const initial = p.map((b, k) => b !== (this.txT ? this.txT[k] : false));
      this.txT = initial;
      this.pending.push({ frame: dataFrame, slot: j, width, initial });
    }
    this.doneFrames.push(dataFrame);
    this._commit();
    if (this.doneFrames.length && this.doneFrames[0].remaining === 0) {
      const f = this.doneFrames.shift();
      return f.mags.map((m, i) => (f.signs[i] ? m : -m));
    }
    return null;
  }

  /** Commit shaping frames whose lookahead window is full (Viterbi over 2 states). */
  _commit() {
    while (this.pending.length > this.lookahead) {
      const depth = Math.min(this.pending.length, this.lookahead + 1);
      let bestRule = null, bestCost = Infinity;
      for (const rule of ALLOWED[this.txState]) {
        const cost = this._branchCost(0, depth, rule, this.txState, this.txFilter);
        if (cost < bestCost) { bestCost = cost; bestRule = rule; }
      }
      const sf = this.pending.shift();
      const signs = applyRule(sf.initial, bestRule);
      for (let k = 0; k < sf.width; k++) {
        const pos = sf.slot * sf.width + k;
        sf.frame.signs[pos] = signs[k];
        this.txFilter.step(signs[k] ? sf.frame.mags[pos] : -sf.frame.mags[pos]);
      }
      sf.frame.remaining--;
      this.txState = NEXT_STATE[bestRule];
    }
  }

  /** Metric of taking `rule` at pending[idx], then the best legal continuation. */
  _branchCost(idx, depth, rule, state, filter) {
    const sf = this.pending[idx];
    const f = filter.clone();
    const signs = applyRule(sf.initial, rule);
    let cost = 0;
    for (let k = 0; k < sf.width; k++) {
      const pos = sf.slot * sf.width + k;
      cost += f.step(signs[k] ? sf.frame.mags[pos] : -sf.frame.mags[pos]);
    }
    const ns = NEXT_STATE[rule];
    if (idx + 1 >= depth) return cost;
    let best = Infinity;
    for (const r of ALLOWED[ns]) best = Math.min(best, this._branchCost(idx + 1, depth, r, ns, f));
    return cost + best;
  }

  /** Flush the lookahead pipeline (end of stream / end of burst). */
  flush() {
    const out = [];
    const saved = this.lookahead;
    this.lookahead = 0;
    this._commit();
    while (this.doneFrames.length && this.doneFrames[0].remaining === 0) {
      const f = this.doneFrames.shift();
      out.push(f.mags.map((m, i) => (f.signs[i] ? m : -m)));
    }
    this.lookahead = saved;
    return out;
  }

  // ── RX ────────────────────────────────────────────────────────────────────
  /** Six received signed PCM values → cfg.D bits. */
  decodeFrame(values) {
    const { K, S, Sr, layout } = this.cfg;
    const labels = new Array(6);
    const signs = new Array(6);
    let e = 0;
    for (let i = 0; i < 6; i++) {
      const s = sliceLevel(this.C[i], values[i]);
      labels[i] = s.label;
      signs[i] = s.positive;
      e += s.err * s.err;
    }
    this.frameErr = e;                       // the decisions' squared error, for the line watch
    const bits = new Array(this.cfg.D).fill(0);

    if (Sr === 0) {
      let prev = this.rxSign;                 // §5.4.5.1, undone
      for (let i = 0; i < S; i++) { const d = signs[i] ? 1 : 0; bits[i] = d ^ prev; prev = d; }
      this.rxSign = prev;
    } else {
      const { frames, width, dataPerFrame } = layout;
      for (let j = 0; j < frames; j++) {
        const t = signs.slice(j * width, j * width + width);
        // Undoing the second differential leaves the frame off by two consecutive
        // rules' difference, which the trellis keeps to nothing, all, the even
        // bits or the odd bits. Bit 0 was sent as 0, so it reads what the even
        // bits are off by, and the odd bits come out by the same once Table 4's
        // chain is undone across the frame boundary.
        const p = t.map((b, k) => b !== (this.rxT ? this.rxT[k] : false));
        this.rxT = t;
        const off = p[0];
        for (let k = 1; k < width; k++) {
          let bit;
          if (k % 2 === 1) bit = p[k] !== (k === 1 ? this.rxOdd : p[k - 2]) !== (k === 1 ? off : false);
          else bit = p[k] !== off;
          bits[j * dataPerFrame + (k - 1)] = bit ? 1 : 0;
        }
        this.rxOdd = p[width % 2 === 0 ? width - 1 : width - 2];
      }
    }
    const R0 = modulusDecode(labels, this.C.map(c => c.M));
    for (let i = 0; i < K; i++) bits[S + i] = Math.floor(R0 / 2 ** i) % 2;
    return bits;
  }
}

module.exports = {
  A_MAG,
  UCODES, MAG, ucodeMagnitude, ulawOctet,
  PCM_SCALE, FULL, toFloat, fromFloat,
  maskFromUcodes, ucodesFromMask, buildConstellation, sliceLevel,
  defaultMask, averagePower, DEFAULT_UCODE_MIN,
  modulusEncode, modulusDecode, shapingLayout,
  RULE_A, RULE_B, RULE_C, RULE_D, ALLOWED, NEXT_STATE, applyRule,
  quantCoef, DEFAULT_COEFS, ShaperFilter,
  makeConfig, configFromCP, trainingConfig, KT_MAX, legalPairs, legalRates, isLegalPair, rateForD,
  V90Coder, SYMS_PER_FRAME, SYMBOL_RATE,
};
