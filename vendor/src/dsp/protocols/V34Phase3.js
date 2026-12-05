'use strict';

/**
 * V.34 (02/98) §10.1.3's Phase 3 signals: S, S̄, MD, PP, TRN, and J / J′ that end
 * a modem's Phase 3. V.90 §9.3.2 uses V.34's, so its analogue modem's Phase 3 is
 * this too; the digital modem's (Sd, TRN1d, Jd, J′d, DIL) is V90Phase3.js.
 *
 * Order per §11.3's prose (Figure 19 is not followed where it differs):
 *   answer modem (§11.3.1.2): after INFO1a 70 ± 5 ms silence, S 128T, S̄ 16T,
 *     [MD, S 128T, S̄ 16T], PP, TRN ≥ 512T, then J until it hears S → S̄, then
 *     silence; after the far J, up to 500 ms, then S into Phase 4.
 *   call modem (§11.3.1.1): silent until S → S̄; trains on PP (and TRN); after
 *     J, up to 500 ms, then S 128T, S̄ 16T, [MD, S, S̄], PP, TRN ≥ 512T, then J
 *     until it hears S, into Phase 4.
 * The call modem is gated on a signal, not a timer: V.8 hands the two ends their
 * protocol at different instants, a skew a detector absorbs.
 *
 * Every segment is unit-scale (S, TRN, J from point 0's rotations, energy 2; PP on
 * the unit circle); the caller scales by meanEnergy(), because §10.1.3's NOTE
 * keeps Phases 3-4 at data power and a receiver trained at the wrong gain is wrong.
 * MD is length 0: §10.1.3.5 makes it optional and this modem defines none; the
 * branch that would send it exists and is exercised.
 */

// Point 0 of the Figure 5 quarter superconstellation. §9.1 orders the quarter by
// magnitude, so point 0 is the smallest, and the quarter is the Re ≡ Im ≡ 1
// (mod 4) sublattice — which makes (1,1) point 0. Imported rather than restated
// would couple this module to a rate-specific config; asserted against the
// generator instead, in v34-phase3-check.
const POINT0 = { i: 1, q: 1 };

/** Rotate a point by rot·90° CLOCKWISE. R(a,b) = (b,−a), as V34Mapper's rotCW. */
function rotCW(p, rot) {
  let i = p.i, q = p.q;
  for (let r = 0; r < (rot & 3); r++) { const ni = q, nq = -i; i = ni; q = nq; }
  return { i, q };
}

// The four rotations of point 0, indexed by clockwise quarter-turns. Counter-
// clockwise by 90° is clockwise by 270°, which is how §10.1.3.7's wording maps on.
const P0_CW = [0, 1, 2, 3].map((r) => rotCW(POINT0, r));
const CW = { R0: 0, R90: 1, R180: 2, R270: 3 };

// ── §10.1.3.7 — S and S̄ ───────────────────────────────────────────────────
// S alternates point 0 and point 0 rotated CCW 90°, ending on the latter; S̄
// alternates 180° and CCW 270°, starting on 180°. In CW terms {0, 270} from 0 and
// {180, 90} from 180, which makes both end rules automatic at any even length and
// the S → S̄ change a clean 180° reversal.
const S_ROTS = [CW.R0, CW.R270];
const SBAR_ROTS = [CW.R180, CW.R90];

const S_SYMBOLS = 128;        // §11.3.1.1.3 / §11.3.1.2.1 — S is 128T
const SBAR_SYMBOLS = 16;      // and S̄ is 16T

function buildS(count = S_SYMBOLS) {
  if (count % 2 !== 0) throw new Error(`V.34 S must be an even number of symbols: ${count}`);
  const out = new Array(count);
  for (let n = 0; n < count; n++) out[n] = P0_CW[S_ROTS[n % 2]];
  return out;
}

function buildSbar(count = SBAR_SYMBOLS) {
  if (count % 2 !== 0) throw new Error(`V.34 S̄ must be an even number of symbols: ${count}`);
  const out = new Array(count);
  for (let n = 0; n < count; n++) out[n] = P0_CW[SBAR_ROTS[n % 2]];
  return out;
}

// ── §10.1.3.6 — PP ──────────────────────────────────────────────────────────
// "Signal PP consists of six periods of a 48-symbol sequence and is used by the
// remote modem for training its equalizer. PP(i), i = 0, 1, ..., 287 is defined as
// follows: Set i = 4k + I where k = 0, 1, 2, ..., 71; and I = 0, 1, 2, 3 for each k
// then: PP(i) = e^{jπ(kI+4)/6} if k modulo 3 = 1, = e^{jπkI/6} otherwise. PP(0) is
// transmitted first."
const PP_PERIOD = 48, PP_PERIODS = 6, PP_SYMBOLS = PP_PERIOD * PP_PERIODS;   // 288

function ppPhase(i) {
  const k = Math.floor(i / 4), I = i % 4;
  return (k % 3 === 1) ? Math.PI * (k * I + 4) / 6 : Math.PI * (k * I) / 6;
}

function buildPP() {
  const out = new Array(PP_SYMBOLS);
  for (let i = 0; i < PP_SYMBOLS; i++) {
    const ph = ppPhase(i);
    out[i] = { i: Math.cos(ph), q: Math.sin(ph) };
  }
  return out;
}

// ── §10.1.3.8 — TRN (4-point) ─────────────────────────────────────────────
// Scrambled ones, scrambler from zero; I1n then I2n each 2D, point 0 rotated CW
// by (2·I2n + I1n)·90°. The 16-point form is what J asks for with bit 5 set; J
// here always asks for 4-point, so it is not built.
const TRN_MIN_SYMBOLS = 512;   // §11.3.1.1.6 / §11.3.1.2.3 — "at least 512T"

/**
 * One TRN symbol from a bit source. `nextBit()` must return the SCRAMBLED bit —
 * the caller owns the scrambler, because it is the same clause 7 register the data
 * path uses and §10.1.3.8 requires it initialized to zero here specifically.
 */
function trnSymbol(nextBit) {
  const i1 = nextBit() & 1;                 // first in time
  const i2 = nextBit() & 1;
  return P0_CW[(2 * i2 + i1) & 3];
}

// ── §10.1.3.3 / §10.1.3.4, Tables 18 and 19 — J and J′ ───────────────────────
// Left-most bit first in time, as the tables print. The two J patterns differ only
// in bit 5, the constellation request for Phase 4.
const J_PATTERN_4POINT = '0000100110010001';
const J_PATTERN_16POINT = '0000110110010001';
const JPRIME_PATTERN = '1111100110010001';
const J_BITS = 16;

const toBits = (s) => Array.from(s, (c) => (c === '1' ? 1 : 0));
const jPattern = (constellation) => {
  if (constellation === 4) return toBits(J_PATTERN_4POINT);
  if (constellation === 16) return toBits(J_PATTERN_16POINT);
  throw new Error(`V.34 J: constellation must be 4 or 16, got ${constellation}`);
};
const jPrimePattern = () => toBits(JPRIME_PATTERN);

/**
 * §10.1.3.3's differential encoder: Zn = (In + Zn−1) mod 4, point 0 rotated CW by
 * Zn·90°, initialised from TRN's last symbol (so z0 is that rotation, not 0). J′
 * continues it from where J left it.
 */
class JEncoder {
  constructor(z0 = 0) { this.z = z0 & 3; }
  /** Two scrambled bits, I1 first in time, → the transmitted point. */
  symbol(i1, i2) {
    const In = (2 * (i2 & 1) + (i1 & 1)) & 3;
    this.z = (this.z + In) & 3;
    return P0_CW[this.z];
  }
}

/**
 * The inverse of JEncoder. Differential DECODING needs no initial state — In is
 * (Zn − Zn−1) mod 4 whatever Z0 was — which is what lets a receiver read J, J′ and
 * Ja without having seen the TRN symbol the transmitter initialised from.
 */
class JDecoder {
  constructor() { this.prev = null; }
  /** A transmitted rotation → [I1, I2], or null for the first symbol. */
  bits(rot) {
    const z = rot & 3;
    if (this.prev === null) { this.prev = z; return null; }
    const In = (z - this.prev + 4) & 3;
    this.prev = z;
    return [In & 1, (In >> 1) & 1];             // I1 first in time
  }
}

/**
 * §8.3.5/V.90 SCR: binary ones by 10.1.3.9/V.34 (J's modulation), with scrambler
 * and differential encoder continuing, not restarted, so the caller hands in its
 * live ones. Sent at the analogue modem's discretion to keep line energy up while
 * it receives DIL (§9.3.2.9, §8.3.1 NOTE); nothing reads it.
 */
function scrSymbol(scramble, jenc) {
  const i1 = scramble(1);                       // first in time
  const i2 = scramble(1);
  return jenc.symbol(i1, i2);
}

/** The clockwise rotation index of a point that is one of point 0's four. */
function rotationOf(p) {
  for (let r = 0; r < 4; r++) if (P0_CW[r].i === p.i && P0_CW[r].q === p.q) return r;
  throw new Error(`V.34: point (${p.i},${p.q}) is not a rotation of point 0`);
}

// ── Power (§10.1.3 NOTE) ────────────────────────────────────────────────────
/** Mean symbol energy of a segment, which is what the caller normalises against. */
function meanEnergy(symbols) {
  if (!symbols.length) return 0;
  let e = 0;
  for (const s of symbols) e += s.i * s.i + s.q * s.q;
  return e / symbols.length;
}

// ── Structure the Recommendation fixes, asserted at load ────────────────────
// Same rule as V.32bis's constellation and V.34's makeConfig: a mis-transcription
// should fail at require() rather than produce a link that works only against
// itself. Every check below is a property the clause states, not a property of
// this implementation.
(function assertStructure() {
  // §9.1: the four rotations of point 0 are distinct — a quarter that is not
  // rotation-disjoint would make S and S̄ the same signal.
  const seen = new Set(P0_CW.map((p) => `${p.i},${p.q}`));
  if (seen.size !== 4) throw new Error('V.34 Phase 3: point 0 rotations are not distinct');

  // §10.1.3.7's two end/begin rules.
  const s = buildS(), sb = buildSbar();
  if (rotationOf(s[s.length - 1]) !== CW.R270) {
    throw new Error('V.34 Phase 3: S does not end on point 0 rotated CCW 90°');
  }
  if (rotationOf(sb[0]) !== CW.R180) {
    throw new Error('V.34 Phase 3: S̄ does not begin on point 0 rotated 180°');
  }
  // The S-to-S̄ transition is a 180° reversal at every phase of the alternation —
  // this is the property the call modem's detector is built on, so it is asserted
  // rather than assumed.
  for (let k = 0; k < 2; k++) {
    if ((rotationOf(sb[k]) - rotationOf(s[k]) + 4) % 4 !== 2) {
      throw new Error('V.34 Phase 3: S̄ is not S reversed');
    }
  }

  // §10.1.3.6: "six periods of a 48-symbol sequence" — periodicity is a structural
  // consequence of equation 10-1 and a strong check on its transcription.
  const pp = buildPP();
  if (pp.length !== 288) throw new Error('V.34 Phase 3: PP is not 288 symbols');
  for (let i = 0; i < PP_SYMBOLS - PP_PERIOD; i++) {
    const a = pp[i], b = pp[i + PP_PERIOD];
    if (Math.hypot(a.i - b.i, a.q - b.q) > 1e-9) {
      throw new Error(`V.34 Phase 3: PP is not periodic in ${PP_PERIOD} at i=${i}`);
    }
  }
  // Every PP symbol is on the unit circle: e^{jθ} for every branch of (10-1).
  for (const p of pp) {
    if (Math.abs(Math.hypot(p.i, p.q) - 1) > 1e-12) {
      throw new Error('V.34 Phase 3: a PP symbol is not on the unit circle');
    }
  }

  // Tables 18 and 19 are 16 bits each, and the two J patterns differ in exactly the
  // one bit that names the constellation size.
  for (const [name, pat] of [['J 4-point', J_PATTERN_4POINT], ['J 16-point', J_PATTERN_16POINT], ['J′', JPRIME_PATTERN]]) {
    if (pat.length !== J_BITS || /[^01]/.test(pat)) {
      throw new Error(`V.34 Phase 3: ${name} pattern is not 16 binary digits`);
    }
  }
  let diff = 0;
  for (let k = 0; k < J_BITS; k++) if (J_PATTERN_4POINT[k] !== J_PATTERN_16POINT[k]) diff++;
  if (diff !== 1) throw new Error('V.34 Phase 3: the two J patterns differ in other than one bit');
})();

module.exports = {
  POINT0, P0_CW, CW, rotCW, rotationOf,
  S_SYMBOLS, SBAR_SYMBOLS, S_ROTS, SBAR_ROTS, buildS, buildSbar,
  PP_PERIOD, PP_PERIODS, PP_SYMBOLS, ppPhase, buildPP,
  TRN_MIN_SYMBOLS, trnSymbol,
  J_BITS, J_PATTERN_4POINT, J_PATTERN_16POINT, JPRIME_PATTERN,
  jPattern, jPrimePattern, JEncoder, JDecoder, scrSymbol,
  meanEnergy,
};
