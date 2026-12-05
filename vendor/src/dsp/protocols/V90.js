'use strict';

/**
 * V.90 (09/98): 56 000 bit/s downstream PCM, upstream V.34 (V34.js, one direction).
 * answer = the digital modem, originate = the analogue modem. The downstream selects
 * G.711 codewords (Table 1) and sends their linear values: the symbols are the
 * samples, so there is no carrier, filter or timing recovery. Phase 1 is V.8 (modn0
 * b5); Phase 2 is §9.2 on V34.js's §11.2 machine (V90Phase2.js); Phase 3 Sd, TRN1d,
 * Jd and the DIL this analogue modem asks for (§8.4); Phase 4 CPt/CP upstream on
 * §10.1.3.9/V.34's modulation and MP on the codewords' signs (§9.4). One
 * constellation for all six frame intervals: no robbed-bit or pad detection.
 *
 * Interface as the other protocol classes: constructor(role); generateAudio(n);
 * receiveAudio(f32); write(buf); emits 'data' and 'ready' ({bps, remoteDetected}).
 */

const { TONE_AMP, LINE_RMS, rmsAt } = require('../LineLevel');
const { EventEmitter } = require('events');
const config = require('../../../config');
const { V34, retrainWatch } = require('./V34');
const P2V34 = require('./V34Phase2');
const {
  makeConfig, configFromCP, trainingConfig, KT_MAX, legalRates, buildConstellation, defaultMask,
  maskFromUcodes, ucodesFromMask, V90Coder, MAG, A_MAG, UCODES, toFloat, fromFloat,
  quantCoef, DEFAULT_COEFS, DEFAULT_UCODE_MIN, averagePower,
} = require('./V90Mapper');
const P4 = require('./V90Phase4');
const P3 = require('./V90Phase3');
const DIL = require('./V90Dil');
// Table 12's fields, for the DIL descriptor in Ja; the downstream signals' mod-2
// differential coding is _p3Downstream's XOR (§8.4.2).
const BF = require('./BitFrame');
// §8.2's Phase 2: Tables 7, 8, 9 and 10, and the V.34 signals every one of them is
// defined by reference to.
const V90P2 = require('./V90Phase2');
const P2 = require('./V34Phase2');

const SR = 8000;
const SYMS_PER_FRAME = 6;

// Upstream is V.34 at its top rate. V.90 §6.1 makes 4800–28800 mandatory and
// 31200/33600 optional; we have 33600, so we take it.
const UPSTREAM_RATE = 33600;

// ── U_INFO (Table 10 bits 25:31): the analogue modem's choice, > 66; §8.4.4's W is
// 16 + U_INFO, so at most 111. The digital modem reads it from INFO1a
// (§9.2.2.1.9). 111 is the only value that keeps TRN1d and Jd in the DIL's band.
const U_INFO = 111;

// ── Sd: 64 × {+W, +0, +W, −W, −0, −W}, then 8 inverted (§8.4.4). Data never holds a
// zero sample (Ucode 37 up), so a zero-bearing group finds Sd's end exactly.
const SD_W_UCODE = P3.sdWUcode(U_INFO);
const SD_NORMAL_REPS = 64, SD_INVERTED_REPS = 8;   // §8.4.4: 384T then 48T
const SD_ZERO_TOL = 60;                    // |v| below this is the Sd "0" symbol

// ── Phase 3, digital modem (§8.4, §9.3.1): TRN1d ≥ 2040T, a multiple of six (§8.4.5).
const TRN1D_SYMBOLS = P3.TRN1D_MIN_SYMBOLS;
// Jd repeats until the analogue modem's S (§9.3.1.5, _analogueSSeen). §8.4.3: J′d is 12 zeroes.
const JPRIME_BITS = 12;
// §9.3.2.7's S, read as the reply to Jd: a run this long (10 ms at 3200 baud) and
// still going, since the analogue modem holds it until it hears J′d.
const S_REPLY_SYMBOLS = 32;

// ── The DIL this analogue modem requests (§8.4.1, Table 12), within its bounds:
// N = 32 segments of 768 symbols (3.07 s, inside Figure 5's 5 s); 32 training
// Ucodes, four per chord; L_SP 127 and L_TP 125, coprime with six (per-interval
// impairments) and with each other (11 and 7 made the probe a tone). The
// frame-interval walk is not measured yet.
const DIL_SEGMENTS = 32;
const DIL_H = new Array(8).fill(127);
// REFc for every segment: one high anchor (a per-chord one swept 58 dB across the
// DIL). 120: 3.6 dB of headroom, non-zero (Sd's discriminator), ≡ 8 mod 16 so it
// never equals a training Ucode.
const DIL_REF_UCODE = 120;
const DIL_REF = new Array(8).fill(DIL_REF_UCODE);
// The segments' order (ours; §8.4.1 fixes none): chords bit-reversed, so the DIL is
// not heard as a monotone sweep.
const DIL_CHORD_ORDER = [0, 4, 2, 6, 1, 5, 3, 7];

// SP and TP: m-sequences from two primitive degree-7 polynomials (Galois LFSR); TP
// truncated to 125.
function mSequence(poly, length, seed = 1) {
  const out = [];
  let r = seed;
  for (let i = 0; i < length; i++) {
    const b = r & 1;
    out.push(b);
    r >>= 1;
    if (b) r ^= poly;
  }
  return out;
}
const DIL_SP = mSequence(0x41, 127);       // x⁷+x+1
const DIL_TP = mSequence(0x44, 125);       // x⁷+x³+1, truncated

// ── Audible startup ─────────────────────────────────────────────────────────
const ANS_TONE_FREQ = 2100, ANS_TONE_AMP = TONE_AMP, ANS_TONE_SAMPLES = Math.round(1.0 * SR);
const CONNECT_GAP = Math.round(0.08 * SR);

// ── Phase 4 (§9.4): CP on §10.1.3.9/V.34's modulation (§9.4.2), MP on the codeword
// sign (§9.4.1). §9.4.1.1's Ri, §9.4.1.2's R̄i and TRN2d, §8.6.1/.2's Ed and B1d.
const RI_MIN_SYMBOLS = P4.R_MIN_SYMBOLS;      // 192T
const TRN2D_SYMBOLS = P4.TRN2D_MIN_SYMBOLS;   // 2040T
// A received sample in Table 1's sixteen-bit scale as a fraction of it (V90Dil's level).
const PCM_TO_LEVEL = 4 / 32768;
const RD_SYMBOLS = 384;                       // §9.6.1.1.1, "Rd for 384T"
// §9.6.1 / §9.6.2: E (or Ed) "within 5000 ms plus 2 round-trip delays"; a round
// trip is taken as 200 ms, a long one for a terrestrial call.
const RENEG_E_SAMPLES = Math.round((5.0 + 2 * 0.2) * SR);
// Two at least, as §11.4's MP (the descrambler eats one); the cap makes a lost CP a connect.
const P4_SEQ_MIN_REPS = 2, P4_MP_MAX_REPS = 24;
// The cap in time: a Conexant's CP came 5 s after its CPt. Over §9.6's 5000 ms plus round trips.
const P4_MP_MAX_S = 8;
// The digital modem's canceller trains until the far power rises EC_FAR_RISE over
// the echo, or EC_TRAIN_MAX; not judged before EC_FAR_SETTLE or a round trip.
const EC_FAR_RISE = 16, EC_TRAIN_MAX = 4 * 8000, EC_FAR_SETTLE = 2400;
// The far-echo search starts once the furthest echo it looks for can have come
// back: from the first sample sent, a window of 800 heard nothing but silence.
const EC_SEARCH_AFTER = 2048;
const P34_DEADLINE = 15 * SR;        // samples from INFO1a to data mode, the analogue modem
const DIL_MISSES = 2;               // spoiled DIL groups in a row that end it
const DIL_GAP_MAX = 54;             // silent DIL groups stepped over: two lost packets
const R_MATCH = 5;                  // symbols of six that make a group R or R̄
const START_RETRAINS = 2;          // V.34's own cap on retrains from a start-up
// The analogue modem's line watch (libv90modem's line_watch), in data frames: the
// slicer's error against the noise the constellation was designed for. DEVLOG 2026-12-03.
const W_DEG = 1333, W_COL = 333, W_UP = 6667, W_GRACE = 6667, W_FORGET = 80000;
const W_SMOOTH = 32;                // frames the error is averaged over
const W_SETTLE = 64;                // frames after data begins before the level is taken
const W_RETRAINS = 3;               // retrains without a minute of data between them

const WARMUP_BITS = 48, UART_ARM_MARKS = 8;
const RX_HI = 0.02, RX_LO = 0.004, RX_HANG = 400;

// Any rung of the Table 2 ladder may be selected per call; 56 000 is the default.
function resolveRate() {
  const sel = config.modem && config.modem.native && config.modem.native.v90Rate;
  const n = typeof sel === 'string' ? +sel : sel;
  if (!Number.isFinite(n)) return 56000;
  try { makeConfig(n); return n; } catch (_) { return 56000; }
}
function resolveSr() {
  const sel = config.modem && config.modem.native && config.modem.native.v90Sr;
  return Number.isFinite(sel) ? Math.max(0, Math.min(3, sel | 0)) : undefined;
}

class V90 extends EventEmitter {
  constructor(role) {
    super();
    this.role = role === 'originate' ? 'originate' : 'answer';
    this.isDigital = this.role === 'answer';          // digital modem = downstream TX
    this.cfg = makeConfig(resolveRate(), resolveSr());
    this._ready = false;
    this._rate = this.cfg.bitRate;                    // headline = downstream
    this._rateUp = UPSTREAM_RATE;

    // ── Upstream: V.34 in one direction; the config singleton set in this tick.
    const nat = config.modem.native;
    this._savedV34Rate = nat.v34Rate;
    nat.v34Rate = UPSTREAM_RATE;
    this.up = new V34(this.role);
    nat.v34Rate = this._savedV34Rate;
    // The upstream is GPA (§6.5) at both ends, the digital modem's own GPC (§5.3):
    // by role the caller would get GPC, which a loopback cannot see.
    if (this.isDigital) this.up.setScramblers('GPC', 'GPA');
    else                this.up.setScramblers('GPA', 'GPC');
    // §9.2 is §11.2 with the modems renamed: V.90's parts and sequences on that machine.
    this.up.setPhase2Profile(this._phase2Profile());
    // The digital modem: a start-up signal that never came (an INFO1a lost with a
    // packet) is §9.5's retrain; left to V.34, which does not retrain V.90, it waited for ever.
    if (this.isDigital) this.up._onStartupTimeout = (what) => this._startupRetrain(what);
    if (this.isDigital) {
    // The digital modem's Phase 3 is PCM (below): V.34 sends Phase 2 and stops; its receiver goes on.
      this.up.setPhase2Only(true);
      // The ANSam is this class's, emitted in the `tone` stage. Without this the
      // V.34 instance would put a second one in front of its own Phase 2.
      this.up.setV8Complete(true);
    }
    // §9.3.2.1: the analogue modem leads Phase 3 (V.34 gives that to the answer modem).
    if (!this.isDigital) {
      this.up.setPhase3Lead(true);
      // The tail itself is installed at the END of the constructor: it sets _dil,
      // and the downstream-state block below still assigns _dil = null.
    }
    // Three S-to-S̄ transitions in the analogue Phase 3, one silence; the receiver
    // reads them as one procedure until E.

    // ── The analogue modem picks the downstream constellation (§5.4.4, CP); here a
    // configuration, transmitted.
    this.lookahead = clampLd(nat.v90Lookahead);
    this.coefs = {
      a1: quantCoef(pick(nat.v90A1, DEFAULT_COEFS.a1)),
      b1: quantCoef(pick(nat.v90B1, DEFAULT_COEFS.b1)),
      a2: quantCoef(pick(nat.v90A2, DEFAULT_COEFS.a2)),
      b2: quantCoef(pick(nat.v90B2, DEFAULT_COEFS.b2)),
    };
    // CP holds up to six constellations indexed per frame interval (Table 14 bits
    // 103:127); no RBS here, so one, indexed by all six.
    const uMin = Number.isFinite(nat.v90UcodeMin) ? nat.v90UcodeMin : DEFAULT_UCODE_MIN;
    this.constellationSet = [maskFromUcodes(rangeUcodes(uMin))];
    this.intervalIndex = [0, 0, 0, 0, 0, 0];
    this.coder = null;                                 // built once parameters are agreed
    this.C = null;

    // V.8 ran (set by Handshake): no answer tone of ours.
    this._v8Done = false;

    if (!this.isDigital) this._configureDownstream();

    // ── Downstream TX state (digital modem only) ────────────────────────────
    this.txByteQ = [];
    this.txCtrlQ = [];
    this.txTrnN = 0; this.txJdRep = 0; this.txJdBits = null;
    this.txDilSyms = []; this._lastP3Sign = 0;
    this.txSyms = [];                                  // signed 14-bit-scale PCM values
    this.txStage = 'tone';
    this.txN = 0;
    this.txGapN = 0;
    this.txSdRep = 0;
    this.scr = new Array(23).fill(0);
    this.txWarmup = WARMUP_BITS;
    this.txFrame = null; this.txFramePos = 0;
    this._cpApplied = false;
    this._jaSent = false; this._jaSeen = false; this._dil = null;
    // ── Downstream Phase 3 by signals (§9.3.2.4–.10): Sd-to-S̄d, Jd, J′d, the DIL's end.
    this._sbarDSeen = false;     // §9.3.2.4
    this._jdReceived = false;    // §9.3.2.6
    this._jprimeDSeen = false;   // §9.3.2.8
    this._dilSymsSeen = 0;       // §9.3.2.9 — how much of its own probe has arrived
    this._p3Stage = 'sd';        // sd → trn1d → jd → jprimed → dil → data
    this._p3PrevSign = null;
    this._p3Des = new Array(23).fill(0);
    this._p3Bits = [];
    this._dilExpect = null;      // the symbol sequence this modem asked to be sent
    this._dilPos = 0;
    this.scr3 = new Array(23).fill(0);   // Phase 3's own scrambler — see _scramble3
    this._mpSeen = false;
    // §9.2.2.1.9: U_INFO and W in force; the digital modem's come from INFO1a.
    this._uInfo = U_INFO;
    this._sdW = SD_W_UCODE;
    // The digital modem's law is its network's (§3.6), named in INFO0d bit 39.
    this._aLaw = this.isDigital && nat.v90Law === 'a';
    this._txMag = this._aLaw ? A_MAG : MAG;
    this._peerUpstreamRates = [];

    // GPC (§5.3) for the digital modem, GPA (§6.5) for the analogue; 17 is x⁻¹⁸, 4 is x⁻⁵.
    this._txTap = this.isDigital ? 17 : 4;
    this._rxTap = this.isDigital ? 4 : 17;

    // ── Downstream RX state (analogue modem only) ───────────────────────────
    this.rx = [];
    this.rxBase = 0;
    this.rxLevel = 0;
    this.rxOn = false;
    this.sdLocked = false;
    this.sdPhase = 0;                                  // absolute sample index of interval 0
    this.sawInverted = false;
    this.dataStart = -1;
    this.des = new Array(23).fill(0);
    this.outbits = [];
    this.uState = 'hunt'; this.uArmed = false; this.uMarks = 0; this.uBit = 0; this.uByte = 0;
    // The digital modem reads data from the first byte; the analogue after Ed and B1d (§9.4.1).
    this._rxData = this.isDigital;
    this._upReady = false;
    this.peerRate = 0;

    // ── Phase 4 (§9.4) ─────────────────────────────────────────────────────
    this._p4Stage = null;        // digital: transmit stage; analogue: receive stage
    this._p4N = 0;               // symbols emitted in the current transmit stage
    this._p4Reps = 0;
    this._cptSeen = false;       // §9.4.1.1's gate off Ri
    this._cpPrimeSeen = false;   // §9.4.1.4's gate onto Ed
    this._p4Bits = [];           // the training-constellation bit stream
    this._p4Scan = 0;            // forward cursor into it — see _huntMP
    this._cpScan = 0;            // absolute cursor into the upstream Phase 3 ring
    this._rPolarity = null;      // §8.6.4's NOTE: R and R̄ differ by polarity alone
    this._rbarSeen = false;      // the R-to-R̄i transition §9.4.2.1 waits for
    this._mpPrimeSeen = false;

    // ── Wire the upstream ───────────────────────────────────────────────────
    if (this.isDigital) {
      // Digital modem: the upstream carries data and CP, never V.34's MP, so V.90's
      // Phase 4 receive-only; CP′ arms the E detector (§9.4.2.4).
      this.up.setPhase4({ inbound: true, ackSeen: () => this._cpPrimeSeen });
      this.up.on('data', buf => { this.emit('data', buf); });
      this.up.on('ready', () => { this._upReady = true; this._maybeReady(); });
      // §9.6.1.2: the analogue modem's S in data mode is a rate renegotiation, and
      // its E at the end of one is the upstream's data mode again.
      this.up.setRenegInData(true);
      this.up.on('retrain', (e) => {
        if (!e || e.why !== 'far end renegotiates') return;
        this._beginReneg(false);
      });
      this.up.on('retrained', () => { this._upReady = true; this._renegDone(); });
    } else {
      // Analogue modem: Ja (§8.3.1) and CP (§9.4.2) go to the upstream's stage machine.
      // Last: they set _dil, which the block above clears.
      this._installPhase3Tail();
      this._installPhase4();
      this._configureTraining(P4.parseCP(this._buildCPBits(true), this.constellationSet.length));
    }
  }

  /**
   * §9.2's parts, the mirror of V.34's: the digital modem plays the call modem's
   * (tone B, INFO0d), the analogue modem the answer modem's (tone A, INFO0a). Tables
   * 8/9 are Tables 14/15 of V.34, so only INFO0d and Table 10's INFO1a are built here.
   */
  _phase2Profile() {
    if (this.isDigital) {
      return {
        part: 'toneB',
        info0: () => this._info0dBits(),
        peerInfo0: V90P2.INFO0A,
        peerInfo1: V90P2.INFO1A_V90,
        settle: (p2, info1) => this._settlePhase2Digital(info1),
      };
    }
    return {
      part: 'toneA',
      info1: () => this._info1aBits(),
      peerInfo0: V90P2.INFO0D,
      peerInfo1: V90P2.INFO1D,
      settle: () => this._settlePhase2Analogue(),
    };
  }

  /** Table 7's INFO0d: V.34's capability half from the upstream instance, then the digital modem's fields. */
  _info0dBits() {
    const v34 = P2.parseInfo(P2.INFO0, this.up.phase2Info0Bits()) || {};
    return P2.buildInfo(V90P2.INFO0D, {
      rate2743: v34.rate2743 | 0, rate2800: v34.rate2800 | 0, rate3429: v34.rate3429 | 0,
      lowCarrier3000: v34.lowCarrier3000 | 0, highCarrier3000: v34.highCarrier3000 | 0,
      lowCarrier3200: v34.lowCarrier3200 | 0, highCarrier3200: v34.highCarrier3200 | 0,
      allow3429: v34.allow3429 | 0,
      canReducePower: 0,                 // no transmit level control on this link
      maxRateDifference: 0,
      cme: 0,
      support1664: v34.support1664 | 0,
      reserved26: 0,
      ackInfo0: v34.ackInfo0 | 0,        // §9.2.1.2.1's bit 28, kept in step with V.34's
      // Bits 29:32 and 33:37: no level control, so the top of the range (the nominal).
      nominalPower: 0,
      maxPower: 0,
      // Bit 38: measured at the codec; our output is codewords.
      powerAtCodec: 1,
      // Bit 39 — "0 = µ-law, 1 = A-law". `_aLaw` is what the mapper is built on.
      aLaw: this._aLaw ? 1 : 0,
      // Bit 40 — "ability to operate V.90 with an upstream symbol rate of 3429",
      // which is exactly the rate the upstream V.34 runs.
      upstream3429: 1,
      reserved41: 0,
    });
  }

  /** Table 10's INFO1a: U_INFO, the upstream symbol rate and MD length, transmitted rather than agreed. */
  _info1aBits() {
    return P2.buildInfo(V90P2.INFO1A_V90, {
      reserved12: 0,
      // §10.1.3.5/V.34, as INFO1c: no manufacturer-defined signal, so no MD.
      mdLength: 0,
      uinfo: this._uInfo,
      reserved32: 0,
      // Bits 34:36 — the upstream V.34's symbol rate, as an index into V.34's own
      // labelling (3 = 3000, 4 = 3200, 5 = 3429).
      upstreamSymbolRate: P2.SYMBOL_RATES.indexOf(this._upRate = this._upstreamSymbolRate()),
      // Bits 37:39 — the integer 6: "V.90 operation is desired". This is the field
      // §9.2.1.1.8 branches the whole Recommendation on.
      mode: V90P2.MODE_V90,
      frequencyOffset: 0,                // measured: this link has none
    });
  }

  /**
   * §9.2.1.1.8: bits 37:39 = 6 is Phase 3; 0–5 hands the call to the V.34 instance as a
   * call modem ('fallback'). A Conexant asks for it on a retrain the line cannot carry.
   */
  _settlePhase2Digital(info1) {
    this.phase2Mode = info1.mode;
    if (info1.mode !== V90P2.MODE_V90) {
      const v34 = P2.parseInfo(P2.INFO1A, P2.buildInfo(V90P2.INFO1A_V90, info1));
      this.up.fallBackToCallModem(v34);
      this.up.txByteQ = this.txByteQ;
      this.fellBackTo = 'V34';
      this.emit('fallback', { to: 'V34', instance: this.up });
      return;
    }
    // Table 10: UINFO > 66 (Sd's discriminator); out of range is refused.
    if (info1.uinfo >= V90P2.UINFO_MIN && info1.uinfo <= V90P2.UINFO_MAX) {
      this._uInfo = info1.uinfo;
      this._sdW = P3.sdWUcode(info1.uinfo);
    } else {
      this.phase2ModeMismatch = `INFO1a asked for UINFO ${info1.uinfo}, outside Table 10's range`;
    }
    this.peerUpstreamSr = info1.upstreamSymbolRate;
    // Table 10 bits 34:36: the upstream arrives at the rate the analogue modem named.
    const S = P2.SYMBOL_RATES[info1.upstreamSymbolRate];
    if (S === 3000 || S === 3200 || S === 3429) { this.up._useSymbolRate(S); this.up.negotiatedSymbolRate = S; }
  }

  /** The signal on the wire now (§8/§9 names); the analogue modem's is the V.34 instance's. */
  describe() {
    if (!this.isDigital) return this.up ? this.up.describe() : null;
    const st = this.txStage;
    if (st === 'phase2') return this.up ? this.up.describe() : { phase: 2, signal: null };
    const PHASE = { tone: 1, sd: 3, trn1d: 3, jd: 3, jprimed: 3, dil: 3, p4: 4, data: 5 };
    if (!(st in PHASE)) return null;
    return { phase: PHASE[st], signal: st };
  }

  /** Table 10 bits 34:36: 3429 where INFO0d bit 40 allows (Table 7), else 3200, or 3000 per INFO1d. */
  _upstreamSymbolRate() {
    const p2 = this.up._p2 || {};
    const i0 = p2.peerInfo0, i1 = p2.peerInfo1;
    if (i0 && i0.upstream3429) return 3429;
    if (i1 && !(i1.maxDataRate3200 > 0) && i1.maxDataRate3000 > 0) return 3000;
    return 3200;
  }

  /** The analogue modem chose all of it, so there is nothing to read back. */
  _settlePhase2Analogue() {
    // The upstream runs at the symbol rate INFO1a named.
    if (this._upRate) { this.up._useSymbolRate(this._upRate); this.up.negotiatedSymbolRate = this._upRate; }
    // INFO1d is Table 15/V.34's INFO1c: what the digital modem's receiver asks of
    // this upstream transmitter at the rate it runs.
    const i1 = this.up._p2 && this.up._p2.peerInfo1;
    if (i1 && this._upRate) this.up._setTxShaping(i1[`preEmphasis${this._upRate}`], i1.minPowerReduction || 0);
    this.phase2Mode = V90P2.MODE_V90;
    // INFO0d names the digital modem's law (bit 39) and its Table 15 power limit
    // (bits 33:37); the DIL asked for and what is chosen from it depend on both.
    const i0 = this.up._p2 && this.up._p2.peerInfo0;
    if (i0) { this._law = i0.aLaw ? 'a' : 'mu'; this._maxPower = i0.maxPower | 0; }
    this._installPhase3Tail();
  }

  // ─── Phase 3: the DIL descriptor (analogue → digital) ─────────────────────
  /** The descriptor this modem asks for. See the DIL_* constants for the why. */
  _buildDILDescriptor() {
    // The analogue modem's DIL is the one it learns the route from (V90Dil.design):
    // every codeword up to a third of full scale, six frames each.
    if (!this.isDigital) return DIL.design(this._law || 'mu', this._uInfo);
    // Four Ucodes per chord, evenly spaced, never the REF.
    const ucodes = [];
    for (let k = 0; k < DIL_SEGMENTS / 8; k++) {
      for (const c of DIL_CHORD_ORDER) {
        const u = c * 16 + 2 + k * 4;
        ucodes.push(u === DIL_REF[c] ? u + 1 : u);
      }
    }
    return {
      n: DIL_SEGMENTS, sp: DIL_SP, tp: DIL_TP,
      h: DIL_H, ref: DIL_REF, ucodes,
    };
  }
  /** §8.3.1's Ja: the DIL descriptor on 10.1.3.3/V.34's J modulation, through the upstream's stage machine. */
  _installPhase3Tail() {
    this._dil = this._buildDILDescriptor();
    const jaBits = P3.buildDIL(this._dil);
    const dilSyms = P3.dilSymbolCount(this._dil);
    this.up.setPhase3Tail({
      first: 'ja',
      resumeAt: 's-hold',
      jaBits,
      dilRequested: this._dil.n > 0,
      // Every gate is a detection on the downstream PCM side. See the fields they
      // read, declared together in the constructor.
      sbarD: () => this._sbarDSeen,           // §9.3.2.4
      jdReceived: () => this._jdReceived,     // §9.3.2.6 / §9.3.2.7
      jprimeD: () => this._jprimeDSeen,       // §9.3.2.8
      // §9.3.2.9/.10's "enough of the DIL": one full pass of what it asked for.
      dilDone: () => (this.isDigital ? this._dilSymsSeen >= dilSyms : !!this._dilChosen),
    });
  }

  /** The digital modem's side of §8.3.1: read Ja out of the upstream Phase 3 bits. */
  _huntJa() {
    if (this._jaSeen) return;
    const b = this.up.p3 && this.up.p3.bits;
    if (!b || b.length < 64) return;
    for (let i = 0; i + 64 <= b.length; i++) {
      let sync = true;
      for (let k = 0; k < 17 && sync; k++) if (b[i + k] !== 1) sync = false;
      if (!sync) continue;
      const desc = this._tryParseJa(b, i);
      if (!desc) continue;
      this._dil = desc;
      this._jaSeen = true;
      b.splice(0, i + 1);
      if (this.up.p3) this.up.p3.trimmed += i + 1;
      return;
    }
  }

  /** One descriptor at `at`, or null: N, L_SP, L_TP first (they set Table 12's length); the CRC rejects training. */
  _tryParseJa(bits, at) {
    if (at + 64 > bits.length) return null;
    const head = bits.slice(at, at + 64);
    const n = BF.getUInt(head, 18, 25);
    const lsp = BF.getUInt(head, 35, 41) + 1;
    const ltp = BF.getUInt(head, 43, 49) + 1;
    if (n > 255 || lsp > 128 || ltp > 128) return null;
    const len = P3.dilLength(lsp, ltp, n);
    if (at + len > bits.length) return null;
    const desc = P3.parseDIL(bits.slice(at, at + len));
    if (!desc.sync || !desc.crcOk || desc.n !== n) return null;
    return desc;
  }

  get carrierDetected() {
    return this.isDigital ? this.up.carrierDetected : (this.rxOn || this.sdLocked);
  }
  get bps() { return this._rate; }
  get bpsUpstream() { return this._rateUp; }

  /** V.42's bit stream in place of characters, per direction (downstream PCM, upstream V.34); null puts them back. */
  setBitLink(link) {
    this._link = null;
    if (!link) { this.up.setBitLink(null); return; }
    if (this.isDigital) {
      this._link = { nextBit: link.nextBit, feedBit: () => {} };
      this.up.setBitLink({ nextBit: () => 1, feedBit: link.feedBit });
    } else {
      this._link = { nextBit: () => 1, feedBit: link.feedBit };
      this.up.setBitLink({ nextBit: link.nextBit, feedBit: () => {} });
    }
  }

  /** Bytes to send: digital modem → downstream PCM; analogue → V.34. */
  write(bytes) {
    if (this.isDigital) { for (const b of bytes) this.txByteQ.push(b & 0xff); }
    else this.up.write(bytes);
  }

  /** Payload still queued, by write()'s split (the analogue modem's is the upstream's). */
  get txPending() { return this.isDigital ? this.txByteQ.length : this.up.txPending; }

  // ─── Downstream configuration (exactly what CP carries) ───────────────────
  _configureDownstream() {
    const set = this.constellationSet;
    this.C = this.intervalIndex.map((i, k) => buildConstellation(set[i] || set[0], this._arrived(k)));
    this.coder = new V90Coder(this.cfg, this.C, { coefs: this.coefs, lookahead: this.lookahead, mag: this._txMag });
    // §8.6.4's Rd: "the highest power PCM codeword from the data mode
    // constellation of each data frame interval as passed in CP", as it arrives.
    this._rdMagsNow = this.C.map((c) => c.ascMag[c.ascMag.length - 1].mag);
  }

  /**
   * §9.4.2.1's CPt as its own encoder: TRN2d, MP and Ed go through §5.4's encoder on
   * the training set (§8.6.2, .3, .5), built by both ends from the same CPt.
   */
  _configureTraining(cp) {
    this._cpt = cp;
    const C = cp.intervalIndex.map((i, k) => buildConstellation(cp.constellations[i] || cp.constellations[0], this._arrived(k)));
    this.cfgT = trainingConfig(cp.drn, cp.Sr);       // CPt's drn is +8, not CP's +20
    this.coderT = new V90Coder(this.cfgT, C, { coefs: cp.coefs, lookahead: cp.ld, mag: this._txMag });
    this._desT = new Array(23).fill(0);
    this._p4Bits = [];
  }

  /** Whether data is crossing the line: until a retrain begins (§9.5). */
  get carrying() { return this._ready && !this._retraining && !this._reneg; }

  /** A retrain (§9.5.1.1, §9.5.2.1): the handshake builds a fresh instance (resumeFrom), as BinModem does. */
  retrain() {
    if (!this._ready || this._retraining) return false;
    this._retraining = true;
    this.emit('retrain', { why: 'asked' });
    return true;
  }

  /** A retrain from the start-up, at most START_RETRAINS a call. */
  _startupRetrain(what) {
    // A retrain's own start-up (resumeFrom) that stalls retrains again, on the same count.
    if (this._retraining && !this._resumed) return true;
    if (!(this.up._p2 && this.up._p2.peerInfo0) || (this._startupRetrains || 0) >= START_RETRAINS) return false;
    this._startupRetrains = (this._startupRetrains || 0) + 1;
    this._retraining = true; this._resumed = false;
    this.emit('retrain', { why: `no ${what}` });
    return true;
  }

  /** Continue `prev`'s call: §9.5's silence, our tone, Phase 2 from §9.2.1.1.3 / §9.2.2.1.3; bytes go with it. */
  resumeFrom(prev) {
    const was = prev.up && prev.up._p2;
    this.up._p2Retrain = true;
    this.up._p2.peerInfo0 = was && was.peerInfo0;
    this._retraining = true; this._resumed = true;
    this._startupRetrains = prev._startupRetrains || 0;
    this._watchRetrains = prev._watchRetrains || 0;
    this._bestRate = prev._bestRate;
    if (this.isDigital) this.txByteQ = prev.txByteQ;
    else this.up.txByteQ = prev.up.txByteQ;
  }

  /** Handshake tells us whether a genuine V.8 Phase 1 already ran. */
  setV8Complete(done) {
    this._v8Done = !!done;
    // Straight into §9.2, not into the silence that waits for Ja: Phase 2 is what
    // follows Phase 1 now, and `gap` is where it hands over.
    if (done && this.txStage === 'tone') this.txStage = 'phase2';
  }

  // ─── Phase 4: CP (Table 14, V90Phase4.js) configures the downstream; no data frame before it.
  _trainingCfg() {
    const S = this.cfg.S, K = Math.min(KT_MAX, this.cfg.K);
    return trainingConfig(K + S - 8, 6 - S);
  }

  _buildCPBits(cpt = false, ack = false) {
    return P4.buildCP({
      cpt,
      // CPt's rate is Table 17's (drn + 8); data mode's shaping with K capped at 24.
      drn: cpt ? (this._trainChoice ? this._trainChoice.drn : this._trainingCfg().drn) : (this._renegCfg || this.cfg).drn,
      Sr: (this._renegCfg || this.cfg).Sr,
      // Bits 49:50: lₐ 0 for CPt (§9.4.2.1 allows a different one): a lookahead would
      // hold Ed's two frames inside the encoder.
      ld: cpt ? 0 : this.lookahead,
      ack: ack || this._mpSeen,
      silent: false,
      aLaw: !this.isDigital && this._law === 'a',      // §Table 14 bit 35: the law INFO0d named
      upstreamRates: this.up.rateLadder(),
      coefs: this.coefs,
      trnRatio: 1,                                     // no codec-output attenuation here
      constellations: cpt && this._trainChoice ? this._trainChoice.constellations : (this._renegSets || this.constellationSet),
      intervalIndex: cpt && this._trainChoice ? this._trainChoice.intervalIndex : this.intervalIndex,
      constellationsDiffer: false,
    });
  }
  /** §9.4.2's Phase 4 for the upstream: CPt until R-to-R̄i, CP, CP′, then E (§8.5.2's modulation). */
  _installPhase4() {
    this.up.setPhase4({
      rbarSeen: () => this._rbarSeen,          // §9.4.2.2
      mpSeen: () => this._mpSeen,              // §9.4.2.3
      mpDone: () => this._mpPrimeSeen || this._p4Stage === 'ed',   // §9.4.2.4
      cptBits: () => this._buildCPBits(true),
      cpBits: (ack) => this._buildCPBits(false, ack),
    });
  }
  _applyCP(nCons, bits) {
    const cp = P4.parseCP(bits, nCons);
    if (!cp.sync || !cp.crcOk || !cp.isCP) {
      this.emit('cpError', { sync: cp.sync, crcOk: cp.crcOk, isCP: cp.isCP });
      return false;
    }
    this._cpData = cp;
    this.cfg = configFromCP(cp.drn, cp.Sr);            // drn + Sr pin (K,S) exactly
    this._rate = this.cfg.bitRate;
    this.lookahead = cp.ld;
    this.coefs = cp.coefs;
    this.constellationSet = cp.constellations;
    this.intervalIndex = cp.intervalIndex;
    this._peerUpstreamRates = cp.upstreamRates;
    this._cpALaw = cp.aLaw;
    this._configureDownstream();
    this._cpApplied = true;
    return true;
  }

  // ─── Phase 4: MP (Table 16 Type 0) downstream.
  _buildMPBits(ack, D) {
    // The upstream rate is what our V.34 receiver measured, latched at the first MP
    // (§9.4.1.3); through BinModem's µ-law network, 26 400.
    if (this.isDigital && !this._upCapLatched) {
      this._upCapLatched = true;
      this._rateUp = this.up._rxCap();
      this.up._mpCap = this._rateUp;
    }
    return P4.buildMP({
      D,
      drn: Math.round(this._rateUp / 2400),            // 33600 ⇒ drn 14
      ack: ack && this._cpApplied,
      trellis: 0,                                      // 16-state, matching our V.34
      nonlinear: false,
      expandedShaping: false,
      upstreamRates: this.up.rateLadder(),
    });
  }
  _applyMP(bits) {
    const mp = P4.parseMP(bits);
    if (!mp.sync || !mp.crcOk) { this.emit('mpError', { sync: mp.sync, crcOk: mp.crcOk }); return false; }
    this._rateUp = mp.drn * 2400;
    // The analogue modem's upstream transmitter runs the rate the digital modem
    // asked for (V34._useRate reads it at data entry).
    if (!this.isDigital) this.up._mpCap = this._rateUp;
    this.peerRate = this._rate;
    this._mpSeen = true;
    return true;
  }

  /** §9.4.2's CP from the upstream bits; its length from the fixed fields (P4.cpCount), then the CRC closes it. */
  _huntCP() {
    // Only from Phase 4 (cheap), and on until CP′: E follows it (§9.4.2.4).
    if (this._cpPrimeSeen || (this.txStage !== 'p4' && this.txStage !== 'data')) return;
    const b = this.up.p3 && this.up.p3.bits;
    if (!b) return;
    // The upstream starts a new Phase 3/4 receiver at a renegotiation's S, its
    // count from zero.
    if (this._cpP3 !== this.up.p3) { this._cpP3 = this.up.p3; this._cpScan = this.up.p3.trimmed; }
    // The length read in place from the fixed fields, the CRC in place, nothing
    // copied until one closes. A Conexant's CP carries eight constellations.
    let nHit = 0;
    const p3 = this.up.p3;
    const hit = P4.findSequence(b, this._cpScan - p3.trimmed, P4.cpLength(1), P4.CP_SYNC_BITS, (at) => {
      const n = P4.cpCount(b, at);
      if (n === null) return null;                     // fixed fields still arriving
      if (!n) return false;
      // Not all arrived yet: undecided, not rejected (see BitFrame.findSequence).
      if (at + P4.cpLength(n) > b.length) return null;
      const crcStart = P4.CP_FIXED_END + n * P4.CP_CONST_BITS;
      if (P4.cpCrc(b, n, at) !== BF.getUInt(b, at + crcStart + 1, at + crcStart + 16)) return false;
      nHit = n;
      return true;
    });
    this._cpScan = hit.scanned + p3.trimmed;
    if (hit.at < 0) return;

    const n = nHit, len = P4.cpLength(n);
    const bits = b.slice(hit.at, hit.at + len);
    const cp = P4.parseCP(bits, n);
    // §9.4.1.1 gates Ri on CPt; CP proper is what configures the downstream.
    if (!cp.isCP) {
      if (!this._cptSeen) { this._cptSeen = true; this._configureTraining(cp); }
    } else {
      // §9.4.1.4 waits for a CP′ — the analogue modem acknowledging THIS modem's MP
      // — before it may send Ed, so the hunt does not stop at the first CP.
      if (cp.ack) this._cpPrimeSeen = true;
      if (!this._cpApplied) this._applyCP(n, bits);
    }
    b.splice(0, hit.at + len); p3.trimmed += hit.at + len;
    this._cpScan = p3.trimmed;
  }

  _maybeReady() {
    if (this._ready) return;
    if (this.isDigital) {
      // The digital modem is ready once the upstream carries data AND CP has told
      // it what to transmit — it genuinely cannot send a frame before that.
      if (!this._cpApplied || !this._upReady) return;
    } else {
      if (this.dataStart < 0) return;
    }
    this._ready = true;
    this._retraining = false;
    this.emit('ready', { bps: this._rate, remoteDetected: true });
  }

  // ═══ TX ═══════════════════════════════════════════════════════════════════
  /**
   * Everything sent goes into the upstream instance's canceller on its sample clock
   * (Phase 2 by the instance, PCM from Sd here); it trains on TRN1d and Jd while the
   * analogue modem is silent (§9.3.2.4). A gateway's hybrid returns our PCM.
   */
  generateAudio(count) {
    if (!this.isDigital) return this.up.generateAudio(count);   // analogue: V.34 upstream
    const up = this.up, before = up._ecTx;
    const out = this._generateDigital(count);
    if (up._ecTx === before) {
      if (up._ecOn) for (let k = 0; k < count; k++) up._ec.sent(before + k, out[k]);
      up._ecTx = before + count;
    }
    const e = up._ecSpan;
    if (e.trnStart == null && (this.txStage === 'trn1d' || this.txStage === 'jd')) { e.trnStart = before; e.searchFrom = before + Math.max(EC_SEARCH_AFTER, up._ec.maxLag); this._ecFar = null; }
    else if (e.trnStart != null && e.trnEnd == null && (this.txStage !== 'trn1d' && this.txStage !== 'jd')) e.trnEnd = up._ecTx;
    return out;
  }

  /** The far end's next burst, during the canceller's training: where training ends. */
  _ecWatchFar(f32) {
    const up = this.up, e = up._ecSpan;
    if (e.trnStart == null || e.trnEnd != null || up._ecRx < e.trnStart + Math.max(EC_FAR_SETTLE, up.rtdSamples + 400)) return;
    let p = 0;
    for (let i = 0; i < f32.length; i++) p += f32[i] * f32[i];
    p /= f32.length || 1;
    const f = this._ecFar || (this._ecFar = { floor: p });
    // The floor is the echo of our own Jd: it follows down at once and up slowly.
    f.floor = p < f.floor ? p : f.floor + 0.02 * (p - f.floor);
    if (p > EC_FAR_RISE * f.floor || up._ecRx - e.trnStart > EC_TRAIN_MAX) e.trnEnd = up._ecRx;
  }

  _generateDigital(count) {
    // §9.2.1: our Phase 2 is analogue signalling, from the V.34 instance; then Sd is ours.
    if (this.txStage === 'phase2') {
      if (!this.up.phase2Complete) return this.up.generateAudio(count);
      this.txStage = 'gap'; this.txGapN = 0;
    }

    const out = new Float32Array(count);
    for (let c = 0; c < count; c++) {
      switch (this.txStage) {
        case 'tone': {
          if (this._v8Done) { this.txStage = 'phase2'; return this._generateDigital(count); }
          const n = this.txN++;
          if (n >= ANS_TONE_SAMPLES) { this.txStage = 'phase2'; return this._generateDigital(count); }
          out[c] = Math.sin(2 * Math.PI * ANS_TONE_FREQ * n / SR) * ANS_TONE_AMP;
          break;
        }
        case 'gap':
          // Silence until CP has arrived: the digital modem does not know what
          // constellation to use until the analogue modem tells it.
          this.txGapN++;
          // §9.3.1.3: Sd follows Ja; data waits for CP, checked where data starts.
          if (this.txGapN >= CONNECT_GAP && this._jaSeen) {
            // Sd only; MP and the coder are set up where data begins (CP may come after Ja).
            this.txStage = 'sd'; this.txSdRep = 0; this.txSyms = [];
            this.scr.fill(0); this.txWarmup = WARMUP_BITS;
          }
          break;
        case 'sd': {
          if (!this.txSyms.length) {
            if (this.txSdRep >= SD_NORMAL_REPS + SD_INVERTED_REPS) {
              // §9.3.1.4: TRN1d follows Sd/S̄d.
              this.txStage = 'trn1d'; this.txTrnN = 0;
              this.scr3.fill(0);                       // §8.4.5
              c--; continue;
            }
            const inv = this.txSdRep >= SD_NORMAL_REPS;
            this.txSyms = sdRepetition(inv, this._sdW, this._txMag);
            this.txSdRep++;
          }
          out[c] = toFloat(this.txSyms.shift());
          break;
        }
        // §8.4.5 — the U_INFO codeword, signs from binary ones through the
        // scrambler. Sign 1 is positive, sign 0 negative.
        case 'trn1d': {
          if (this.txTrnN >= TRN1D_SYMBOLS) {
            // §9.3.1.4: Jd follows. §8.4.2's differential encoder "shall be
            // initialized with the final symbol of the transmitted TRN1d".
            this.txStage = 'jd'; this.txJdRep = 0; this.txJdBits = null;
            this._sAtJd = this.up && this.up.p3 ? this.up.p3.sCount : 0;
            c--; continue;
          }
          const sign = this._scramble3(1);
          this._lastP3Sign = sign;
          this.txTrnN++;
          out[c] = toFloat(signedCodeword(this._uInfo, sign, this._txMag));
          break;
        }
        // §8.4.2 / §8.4.3: Table 13's 72 bits, twelve zeroes, on the U_INFO codeword's sign.
        case 'jd':
        case 'jprimed': {
          if (!this.txJdBits || !this.txJdBits.length) {
            if (this.txStage === 'jd') {
              // §9.3.1.5: Jd until S (§9.3.2.7's), completing the current sequence.
              if (this._analogueSSeen()) {
                this.txStage = 'jprimed';
                this.txJdBits = new Array(JPRIME_BITS).fill(0);
              } else {
                this.txJdRep++;
                // Every rung up to the configured rate: the analogue modem chooses
                // after its DIL (§9.3.2.10). One rung left BinModem nothing to fall to.
                this.txJdBits = P3.buildJd({
                  rates: this._jdRates(),
                  cpConst: 0, rrConst: 0,
                  lookahead: this.lookahead || 1,
                }).slice();
              }
            } else {
              // J′d done. DIL if one was requested, else straight on — §9.3.1.5
              // sends the modem to Phase 4 when the requested DIL is zero-length.
              this._loadDilSegment();
              if (this.txDilSyms.length) { this.txStage = 'dil'; c--; continue; }
              this._enterPhase4();
              c--; continue;
            }
          }
          const bit = this._scramble3(this.txJdBits.shift());
          const sign = this._lastP3Sign ^ bit;        // differential encoding
          this._lastP3Sign = sign;
          out[c] = toFloat(signedCodeword(this._uInfo, sign, this._txMag));
          break;
        }
        // §8.4.1 / §9.3.1.6: the requested DIL until the next S-to-S̄, completing the
        // current segment.
        case 'dil': {
          if (!this.txDilSyms.length) {
            // Phase 4 also needs CP, tested at a segment boundary: silence would be a
            // sample count off the six-symbol frame phase; another segment is the filler.
            if (this._dilTerminated()) { this._enterPhase4(); c--; continue; }
            this._loadDilSegment();
            if (!this.txDilSyms.length) { this._enterPhase4(); c--; continue; }
          }
          const sym = this.txDilSyms.shift();
          out[c] = toFloat(signedCodeword(sym.ucode, sym.sign > 0 ? 1 : 0, this._txMag));
          break;
        }
        // §9.4.1: Ri, R̄i, TRN2d, MP, MP′, Ed, all signed PCM codewords.
        case 'p4': {
          const s = this._p4Symbol();
          if (s === null) {
            // After Ed, B1d needs CP; without it another Ed (silence walks the frame phase).
            if (!this._enterData()) this._p4Reps = 0;
            c--; continue;
          }
          out[c] = toFloat(s);
          break;
        }
        case 'data': {
          // §9.6.1: Rd begins on the boundary of a data frame, which is where the
          // last frame's symbols run out.
          if (!this.txSyms.length && this._reneg && !this._reneg.txStarted &&
              (this._reneg.initiating || this._farSbarSeen())) {
            this._renegTx();
            c--; continue;
          }
          while (!this.txSyms.length) {
            const bits = new Array(this.cfg.D);
            for (let i = 0; i < this.cfg.D; i++) bits[i] = this._txBit();
            const syms = this.coder.encodeFrame(bits);
            if (syms) this.txSyms = syms.slice();
          }
          out[c] = toFloat(this.txSyms.shift());
          break;
        }
      }
    }
    return out;
  }

  /** Data mode, or false until CP has built the coder (_applyCP). */
  _enterData() {
    if (!this._cpApplied || !this.coder) return false;
    this.coder.reset();
    this.scr.fill(0);
    // §8.6.1 — "B1d consists of 48 data frames of scrambled ones", which is what
    // the data path's warm-up run of marks already is; only its length moves.
    this.txWarmup = P4.B1D_FRAMES * this.cfg.D;
    this.txStage = 'data';
    if (this._reneg) { this._reneg.txDone = true; this._renegDone(); }
    return true;
  }

  // ─── §9.6 rate renegotiation, the digital modem ──────────────────────────
  /** `initiating` (§9.6.1.1), or on the analogue modem's S (§9.6.1.2.1); S̄ and CP follow. */
  _beginReneg(initiating) {
    if (!this.isDigital || !this._ready || this._retraining || this._reneg) return false;
    this.renegotiations = (this.renegotiations || 0) + 1;
    this._reneg = { initiating, txStarted: false, txDone: false, at: this._rxSamples || 0 };
    this._cpApplied = false; this._cpPrimeSeen = false;
    // What the upstream's Phase 4 stream already holds is the start-up's CP′,
    // repeated: read again, it ran this renegotiation on the old parameters.
    const p3 = this.up.p3;
    if (p3) { p3.trimmed += p3.bits.length; p3.bits.length = 0; }
    this._cpScan = p3 ? p3.trimmed : 0;
    this._upReady = false;
    this.up._mpCap = this._rateUp;               // the upstream rate stays MP's
    this.emit('renegotiate', { why: initiating ? 'asked' : 'far end' });
    return true;
  }

  /** A renegotiation (§9.6.1.1 / §9.6.2.1): the digital modem's MP caps the upstream; CP picks the downstream. */
  renegotiate(maxUpBps) {
    if (!this.isDigital) return this._renegotiateAnalogue(maxUpBps);
    if (!this._beginReneg(true)) return false;
    if (maxUpBps) {
      const r = this.up.rateLadder().filter((x) => x <= maxUpBps).pop();
      if (r) { this._rateUp = r; this.up._mpCap = r; }
    }
    return true;
  }

  /** The analogue modem's S-to-S̄ transition, in the upstream's renegotiation burst. */
  _farSbarSeen() {
    const u = this.up;
    return !!(u._reneg && u._reneg.rxStarted && u.p3 && u.p3.sbarCount > 0);
  }

  /** Rd, R̄d, TRN2d, MP, MP′, Ed, B1d at CP's rate, trained as BinModem's digital modem does. */
  _renegTx() {
    this._reneg.txStarted = true;
    const cpt = this._cpt, cp = this._cpData;
    const built = cpt.constellations.map(m => buildConstellation(m));
    const C = cpt.intervalIndex.map(i => built[i] || built[0]);
    this.cfgT = trainingConfig(cpt.drn, cp.Sr);
    this.coderT = new V90Coder(this.cfgT, C, { coefs: cp.coefs, lookahead: cp.ld, mag: this._txMag });
    this._rdCodes = this.C.map((c) => c.members[0]);
    this.txStage = 'p4'; this._p4Stage = 'rd';
    this._p4N = 0; this._p4Reps = 0; this.txP4Bits = null;
    this.txP4Syms = null; this._p4TrainStarted = false; this._p4Flushed = false;
  }

  /** The analogue half (§9.6.2): initiating asks for at most `maxBps`, sending S, S̄, CP; else waits for Rd-to-R̄d. */
  _renegotiateAnalogue(maxBps, noise) {
    if (!this._ready || this._retraining || this._reneg) return false;
    const offered = this._peerDownstreamRates && this._peerDownstreamRates.length ? this._peerDownstreamRates : legalRates();
    const rates = legalRates().filter((r) => r <= (maxBps || this._rate) + 1 && offered.some((o) => Math.abs(o - r) < 1));
    let cfg = null;
    if (this._route) {
      // What the DIL measured carries the new rate on its own constellations; `noise`
      // (a level's spread, the line watch's) replaces any quieter spread it read.
      let route = this._route;
      if (noise) route = new DIL.Route(route.levels, route.spread.map((x) => Math.max(x, noise)), route.readings);
      const ch = DIL.choose(route, this._law || 'mu', this._maxPower || 0,
        (drn) => rates.some((r) => Math.abs(r - (drn + 20) * 8000 / 6) < 1));
      if (ch) { cfg = configFromCP(ch.data.drn, 0); this._renegSets = ch.data.constellations.map((l) => maskFromUcodes(l)); }
    }
    for (let i = rates.length - 1; i >= 0 && !cfg; i--) {
      try { cfg = makeConfig(rates[i], this.cfg.Sr); } catch (e) { try { cfg = makeConfig(rates[i]); } catch (e2) { cfg = null; } }
    }
    if (!cfg) return false;
    this._renegCfg = cfg;
    this._startRenegAnalogue(true);
    this._reneg.txStarted = true; this._reneg.sbarAt = this._rxSamples || 0;
    this.up.sendRenegV90();
    return true;
  }

  _startRenegAnalogue(initiating) {
    this.renegotiations = (this.renegotiations || 0) + 1;
    this._reneg = { initiating, txStarted: false, at: this._rxSamples || 0 };
    this._mpSeen = false; this._mpPrimeSeen = false;
    this.emit('renegotiate', { why: initiating ? 'asked' : 'far end' });
  }

  /** The digital modem's Rd in data: Phase 4 again, on CPt's mapping with data mode's shaping. */
  _beginRenegRx(pol) {
    if (!this._reneg) this._startRenegAnalogue(false);
    const cfg = this._renegCfg || this.cfg;
    const cpt = this._cpt;
    const C = cpt.intervalIndex.map((i, k) => buildConstellation(cpt.constellations[i] || cpt.constellations[0], this._arrived(k)));
    this.cfgT = trainingConfig(cpt.drn, cfg.Sr);
    this.coderT = new V90Coder(this.cfgT, C, { coefs: this.coefs, lookahead: this.lookahead });
    this._desT = new Array(23).fill(0);
    this._p4Bits = []; this._p4Scan = 0;
    this._rMags = this._rdMagsNow;
    this._p4Stage = 'r'; this._rPolarity = pol; this._rbarSeen = false; this._rUnits = 1;
    this._rxRn = true;
  }

  /** Ed has passed: B1d and data, at the rate this end's CP asked for. */
  _renegEnterData(startAbs) {
    this._rxRn = false; this._rMags = null;
    if (this._renegCfg) {
      this.cfg = this._renegCfg; this._renegCfg = null; this._rate = this.cfg.bitRate;
      if (this._renegSets) { this.constellationSet = this._renegSets; this._renegSets = null; }
      this._configureDownstream();
    }
    this.dataStart = startAbs;
    this._framesDone = 0;
    this._desSettle = 24;
    this.des.fill(0);
    this.coder.reset();
    this.uState = 'hunt'; this.uArmed = false; this.uMarks = 0;
    this._reneg = null;
    if (this._watch) this._watchData(this._watch.forLine ? 0 : W_GRACE);
    this.emit('renegotiated', { bps: this._rate, bpsUpstream: this._rateUp });
  }

  /** Data (again) on the downstream: the watch starts over on its constellations. */
  _watchData(sinceAuto) {
    const w = this._watch || (this._watch = { autoDown: false, clock: 0 });
    // The noise the design allows: the closest levels DIL.SPACING noises apart, by interval.
    w.d = this.C.reduce((t, c) => t + (c.dmin / DIL.SPACING) ** 2, 0);
    w.e = 0; w.p = 0; w.pRef = 0; w.n = 0; w.deg = 0; w.col = 0; w.good = 0;
    w.sinceAuto = sinceAuto; w.forLine = false;
    if (!(this._bestRate >= this._rate)) this._bestRate = this._rate;
  }

  /** Once a data frame (libv90modem's line_watch). True when a retrain has begun. */
  _lineWatch(v) {
    if (this.isDigital || !this._ready || this._retraining || this._reneg || this.lineWatch === false) return false;
    if (!this._watch || this._watch.d == null) this._watchData(W_GRACE);
    const w = this._watch;
    if (++w.clock >= W_FORGET) { w.clock = 0; if (this._watchRetrains > 0) this._watchRetrains--; }
    if (w.sinceAuto < W_GRACE) w.sinceAuto++;
    let p = 0;
    for (let k = 0; k < SYMS_PER_FRAME; k++) p += v[k] * v[k];
    const n = Math.min(++w.n, W_SMOOTH);
    w.e += (this.coder.frameErr - w.e) / n; w.p += (p - w.p) / n;
    if (w.n === W_SETTLE) w.pRef = w.p;
    if (w.n < W_SMOOTH || !w.d) return false;
    w.deg = w.e > 2 * w.d ? w.deg + 1 : 0;
    w.good = 4 * w.e < w.d ? w.good + 1 : 0;
    w.col = w.e > 16 * w.d ? w.col + 1 : 0;
    if (w.deg >= W_DEG || w.col >= W_COL) {
      const moved = w.pRef > 0 && (w.p > 2 * w.pRef || 2 * w.p < w.pRef);
      const why = w.col >= W_COL ? 'collapsed' : moved ? 'level moved' : w.sinceAuto < W_GRACE ? 'still degraded' : null;
      w.deg = 0; w.autoDown = true;
      if (why && (this._watchRetrains || 0) < W_RETRAINS) {
        this._watchRetrains = (this._watchRetrains || 0) + 1;
        this._retraining = true;
        this.emit('retrain', { why: `line ${why}` });
        return true;
      }
      // Only the noise rose: a rate below this one, designed on the noise now read.
      const lower = legalRates().filter((r) => r < this._rate - 1).pop();
      const noise = Math.sqrt(w.e / SYMS_PER_FRAME) * PCM_TO_LEVEL;
      if (lower && this._renegotiateAnalogue(lower, noise)) w.forLine = true;
    } else if (w.good >= W_UP && w.autoDown && w.sinceAuto >= W_GRACE && this._rate < this._bestRate) {
      // What brought the rate down has gone: up again, on the DIL's own reading.
      w.good = 0;
      if (this._renegotiateAnalogue(this._bestRate)) { w.autoDown = false; w.forLine = true; }
    }
    return false;
  }

  /** Both directions back in data: the renegotiation is over. */
  _renegDone() {
    const r = this._reneg;
    if (!r || !r.txDone || !this._upReady || !this._cpApplied) return;
    this._reneg = null;
    this.emit('renegotiated', { bps: this._rate, bpsUpstream: this._rateUp });
  }

  /** The next MP, MP′ or Ed, or false after §9.4.1.5's Ed; each is whole data frames. */
  _p4NextSequence() {
    const D = this.cfgT.D;
    // In a renegotiation MP′ waits for CP itself (§9.6.1.2.3): the cap is start-up's
    // way out of a lost sequence, and here §9.6.1's 5 s to E is (a retrain).
    const capped = !this._reneg && this._p4Reps >= P4_MP_MAX_REPS &&
                   (this._p4StageSyms || 0) >= P4_MP_MAX_S * 8000;
    if (this._p4Stage === 'mp' && this._p4Reps >= P4_SEQ_MIN_REPS &&
        (this._cpApplied || capped)) {
      this._p4Stage = 'mpprime'; this._p4Reps = 0; this._p4StageSyms = 0;
    }
    if (this._p4Stage === 'mpprime' && this._p4Reps >= P4_SEQ_MIN_REPS &&
        (this._cpPrimeSeen || capped)) {
      this._p4Stage = 'ed'; this._p4Reps = 0; this._p4StageSyms = 0;
    }
    if (this._p4Stage === 'ed') {
      if (this._p4Reps >= 1) return false;                 // §9.4.1.5 — one Ed, then B1d
      this._p4Reps++;
      this.txP4Bits = new Array(P4.ED_FRAMES * D).fill(P4.ED_BIT);   // §8.6.2
      return true;
    }
    this._p4Reps++;
    this.txP4Bits = this._buildMPBits(this._p4Stage === 'mpprime', D).slice();
    this._p4StageSyms = (this._p4StageSyms || 0) + Math.ceil(this.txP4Bits.length / D) * 6;
    return true;
  }

  /** One Phase 4 symbol through §5.4's encoder, refilling frames from `next`; counted in T as §9.4 is. */
  _p4Frame(next) {
    if (!this.txP4Syms || !this.txP4Syms.length) {
      // §8.6.5's initialisation applies to TRN2d only, and TRN2d is the first thing
      // through this encoder, so it is done on the way in.
      if (!this._p4TrainStarted) {
        this._p4TrainStarted = true;
        this.scr3.fill(0);
        this.coderT.reset();
      }
      // Fed until the lookahead yields: a zero sample would walk the frame grid.
      while (!this.txP4Syms || !this.txP4Syms.length) {
        const syms = this.coderT.encodeFrame(next());
        if (syms) this.txP4Syms = syms.slice();
      }
    }
    this._p4N++;
    return this.txP4Syms.shift();
  }

  /** §9.4.1.1 — Phase 4 begins where DIL (or J′d, when none was requested) ends. */
  _enterPhase4() {
    this.txStage = 'p4';
    // Phase 3's backlog is not Phase 4's: dropping it keeps the CP hunt off Ja and
    // SCR, which cannot contain a CP.
    if (this.up.p3) { this.up.p3.trimmed += this.up.p3.bits.length; this.up.p3.bits.length = 0; }
    this._p4Stage = 'ri';
    this._p4N = 0; this._p4Reps = 0; this.txP4Bits = null;
    this.txP4Syms = null; this._p4TrainStarted = false; this._p4Flushed = false;
  }

  /**
   * One downstream Phase 4 symbol, or null after Ed. §8.6.4's NOTE excepts R and R̄
   * from differential coding, so MP, MP′ and Ed ride the Jd chain.
   */
  _p4Symbol() {
    const u = this._uInfo;
    // Each stage tests its end before emitting, so a symbol carries its own stage.
    for (;;) switch (this._p4Stage) {
      // §9.4.1.1: Ri for at least 192T until CPt, ending on a frame boundary.
      case 'ri': {
        if (this._p4N >= RI_MIN_SYMBOLS && this._cptSeen && this._p4N % P4.R_PERIOD === 0) {
          this._p4Stage = 'rbari'; this._p4N = 0; continue;
        }
        return signedCodeword(u, P4.R_SIGNS[this._p4N++ % P4.R_PERIOD], this._txMag);
      }
      // §9.6.1.1.1 / §9.6.1.2.2: Rd 384T and R̄d 24T on each interval's highest-power
      // codeword (§8.6.4); TRN2d follows (optional, sent).
      case 'rd': {
        if (this._p4N >= RD_SYMBOLS) { this._p4Stage = 'rbard'; this._p4N = 0; continue; }
        const k = this._p4N++ % P4.R_PERIOD;
        return signedCodeword(this._rdCodes[k], P4.R_SIGNS[k], this._txMag);
      }
      case 'rbard': {
        if (this._p4N >= P4.RBAR_SYMBOLS) {
          if (this._reneg) this._reneg.rbardAt = this._rxSamples || 0;
          this._p4Stage = 'trn2d'; this._p4N = 0; continue;
        }
        const k = this._p4N++ % P4.R_PERIOD;
        return signedCodeword(this._rdCodes[k], P4.RBAR_SIGNS[k], this._txMag);
      }
      // §9.4.1.2 — "send signal R̄i for 24T", which is §8.6.4's four repetitions.
      case 'rbari': {
        if (this._p4N >= P4.RBAR_SYMBOLS) { this._p4Stage = 'trn2d'; this._p4N = 0; continue; }
        return signedCodeword(u, P4.RBAR_SIGNS[this._p4N++ % P4.R_PERIOD], this._txMag);
      }
      // §9.4.1.2 / §8.6.5: TRN2d ≥ 2040T, scrambled ones through §5.4's encoder on CPt's
      // set, everything zeroed first.
      case 'trn2d': {
        if (this._p4N >= TRN2D_SYMBOLS) {
          this._p4Stage = 'mp'; this._p4N = 0; this._p4Reps = 0; this._p4StageSyms = 0; this.txP4Bits = null;
          continue;
        }
        return this._p4Frame(() => {
          const n = this.cfgT.D, bits = new Array(n);
          for (let i = 0; i < n; i++) bits[i] = this._scramble3(P4.TRN2D_BIT);
          return bits;
        });
      }
      // §9.4.1.3–.5: MP until CP, MP′ until CP′, one Ed; caps make a lost sequence a connect.
      case 'mp':
      case 'mpprime':
      case 'ed': {
        // Both cursors: the bits run six symbols ahead, and Ed's last frame matters.
        const spent = (!this.txP4Syms || !this.txP4Syms.length) &&
                      (!this.txP4Bits || !this.txP4Bits.length);
        if (spent && !this._p4NextSequence()) {
          // Ed's last lₐ frames are still in the encoder: they go before B1d (§8.6.1).
          if (!this._p4Flushed) {
            this._p4Flushed = true;
            const rest = this.coderT.flush();
            if (rest.length) { this.txP4Syms = [].concat(...rest); continue; }
          }
          return null;
        }
        return this._p4Frame(() => {
          const n = this.cfgT.D, bits = new Array(n);
          for (let i = 0; i < n; i++) {
            // Refilled here: the lookahead pulls more than a frame.
            if (!this.txP4Bits.length && !this._p4NextSequence()) this.txP4Bits = new Array(n).fill(1);
            bits[i] = this._scramble3(this.txP4Bits.shift());
          }
          return bits;
        });
      }
      default: return null;
    }
  }

  /** Phase 3's scrambler: GPC (§5.3) on its own register, zeroed before TRN1d (§8.4.5). */
  _scramble3(bit) {
    const r = this.scr3;
    const o = bit ^ r[this._txTap] ^ r[22];
    r.unshift(o); r.pop();
    return o;
  }

  _scramble(bit) {
    const r = this.scr;
    const o = bit ^ r[this._txTap] ^ r[22];
    r.unshift(o); r.pop();
    return o;
  }

  _txBit() {
    if (this.txWarmup > 0) { this.txWarmup--; return this._scramble(1); }
    if (this.txFrame) {
      const b = this.txFrame[this.txFramePos++];
      if (this.txFramePos >= this.txFrame.length) this.txFrame = null;
      return this._scramble(b);
    }
    if (this._link) return this._scramble(this._link.nextBit());
    let by = null;
    if (this.txCtrlQ.length) by = this.txCtrlQ.shift();
    else if (this.txByteQ.length) by = this.txByteQ.shift();
    if (by !== null) {
      this.txFrame = [0, by & 1, (by >> 1) & 1, (by >> 2) & 1, (by >> 3) & 1,
                      (by >> 4) & 1, (by >> 5) & 1, (by >> 6) & 1, (by >> 7) & 1, 1];
      this.txFramePos = 1;
      return this._scramble(0);
    }
    return this._scramble(1);                          // idle mark — no start bit, no phantom bytes
  }

  // ═══ RX ═══════════════════════════════════════════════════════════════════
  receiveAudio(f32) {
    // §9.5.1.2 / §9.5.2.2: the far tone held 50 ms, watched from Phase 3 on (a Conexant
    // held its tone 40 s while we sent Jd).
    const p3on = this.up._p2Started && this.up._p2 && this.up._p2.settled;
    // A retrain's own start-up (resumeFrom) listens too: the far end may retrain it again.
    if ((this._ready || p3on) && (!this._retraining || this._resumed)) {
      if (!this._rtw) this._rtw = retrainWatch(this.isDigital ? P2V34.TONE_A_HZ : P2V34.TONE_B_HZ);
      for (let i = 0; i < f32.length; i++) {
        if (this._rtw(f32[i])) { this._retraining = true; this._resumed = false; this.emit('retrain', { why: 'far end' }); return; }
      }
    }
    if (this.isDigital) {
      this._rxSamples = (this._rxSamples || 0) + f32.length;
      // §9.6.1: no E "within 5000 ms plus 2 round-trip delays after transmitting
      // the R-to-R̄d transition" is a retrain (§9.5.1.1).
      const r = this._reneg;
      if (r && r.rbardAt != null && this._rxSamples - r.rbardAt > RENEG_E_SAMPLES) {
        this._reneg = null; this.retrain();
        return;
      }
      this._ecWatchFar(f32);
      this.up.receiveAudio(f32);
      this._huntJa();          // §9.3.1.3 — Ja arrives as Phase 3 signal, not as data
      this._huntCP();          // §9.4.2   — and CP as a Phase 4 one
      return;
    }

    // §9.2.2: Phase 2's signals go to the V.34 instance until our INFO1a is sent.
    if (this.up.phase2Active) { this.up.receiveAudio(f32); return; }

    // §9.6.2: no Ed "within 5000 ms plus 2 round-trip delays after sending the
    // S-to-S̄ transition" is a retrain (§9.5.2.1).
    this._rxSamples = (this._rxSamples || 0) + f32.length;
    // Not in data mode 15 s plus five round trips after INFO1a (libv90modem's bound):
    // a start-up retrain (§9.5.2.1), where it once sent CPt until the far end hung up.
    if (this._p34At == null) this._p34At = this._rxSamples;
    if (!this._ready && (!this._retraining || this._resumed) && this._rxSamples - this._p34At > P34_DEADLINE + 5 * (this.up.rtdSamples || 0)) {
      this._p34At = this._rxSamples;
      if (this._startupRetrain('data mode')) return;
    }
    const rn = this._reneg;
    if (rn && rn.sbarAt != null && this._rxSamples - rn.sbarAt > RENEG_E_SAMPLES) {
      this._reneg = null; this._rxRn = false; this._renegCfg = null; this._renegSets = null;
      this.retrain();
      return;
    }

    for (let i = 0; i < f32.length; i++) {
      const s = f32[i];
      this.rxLevel += 0.02 * (Math.abs(s) - this.rxLevel);
      if (this.rxLevel > RX_HI) this.rxOn = true;
      if (this.rxOn) this.rx.push(s);
    }
    if (this.rxOn) this._process();
  }

  _process() {
    if (!this.sdLocked) { this._huntSd(); if (!this.sdLocked) { this._trimHunt(); return; } }
    this._consumeFrames();
    this._trim(4 * SYMS_PER_FRAME);
  }

  /**
   * Lock Sd: its first symbol is frame interval 0, so its phase is frame alignment.
   * MATCH_REPS clean repetitions; forward-only (`huntPos`), or quadratic.
   */
  _huntSd() {
    const MATCH_REPS = 3;
    const W = MAG[this._sdW];
    const need = MATCH_REPS * SYMS_PER_FRAME;
    const endAbs = this.rxBase + this.rx.length - need;
    if (this.huntPos < this.rxBase) this.huntPos = this.rxBase;
    const v = new Array(SYMS_PER_FRAME);
    for (; this.huntPos <= endAbs; this.huntPos++) {
      const p = this.huntPos - this.rxBase;
      let good = true;
      for (let r = 0; r < MATCH_REPS && good; r++) {
        const base = p + r * SYMS_PER_FRAME;
        for (let k = 0; k < SYMS_PER_FRAME; k++) v[k] = fromFloat(this.rx[base + k]);
        // Normal polarity only: a three-symbol shift inverts the pattern, so either
        // polarity would leave the phase ambiguous mod 3.
        if (!sdMatches(v, W, false)) good = false;
      }
      if (good) {
        this.sdLocked = true;
        this.sdPhase = this.huntPos;                   // absolute index of an interval-0 symbol
        return;
      }
    }
  }

  /** Bound the buffer while still hunting: nothing before huntPos can ever match. */
  _trimHunt() {
    const drop = this.huntPos - this.rxBase;
    if (drop > 4096) { this.rx.splice(0, drop); this.rxBase += drop; }
  }

  /** Aligned six-symbol groups: Sd's carry zeros at intervals 1 and 4, data never. */
  _consumeFrames() {
    for (;;) {
      const startAbs = this.dataStart >= 0
        ? this.dataStart + this._framesDone * SYMS_PER_FRAME
        : this.sdPhase + this._sdGroups * SYMS_PER_FRAME;
      const off = startAbs - this.rxBase;
      if (off < 0) { this._resync(); return; }
      if (off + SYMS_PER_FRAME > this.rx.length) return;
      const v = new Array(SYMS_PER_FRAME);
      for (let k = 0; k < SYMS_PER_FRAME; k++) v[k] = fromFloat(this.rx[off + k]);

      if (this.dataStart < 0) {
        // The zero discriminator only in Sd: the DIL's low Uchords would read as zeros.
        if (this._p3Stage === 'sd') {
          if (isSdGroup(v)) {
            // §9.3.2.4's gate: the polarity flip inside the run (§8.4.4).
            if (!this._sbarDSeen && sdMatches(v, MAG[this._sdW], true)) this._sbarDSeen = true;
            this._sdGroups++; continue;
          }
          // The first non-Sd group is TRN1d's (U_INFO, never near zero).
          this._p3Stage = 'trn1d';
          if (this._sdGroups > 0) this._sbarDSeen = true;
        }
        // §9.3.2.5–.8: TRN1d (not differential, §8.4.5) then Jd and J′d (§8.4.2, §8.4.3):
        // decoding all differentially leaves TRN1d noise, and Jd's sync finds Jd.
        if (this._p3Stage !== 'dil' && this._p3Stage !== 'p4') {
          this._p3Downstream(v); this._sdGroups++; continue;
        }

        // §9.3.2.9: our own DIL; the first group off it is the far end moving on (§9.3.1.6).
        if (this._dilRead(v)) { this._dilSymsSeen += SYMS_PER_FRAME; this._sdGroups++; continue; }

        // §9.4.1: Phase 4 where DIL stops, read frame by frame.
        if (this._p3Stage !== 'p4') { this._p3Stage = 'p4'; this._p4Stage = 'r'; }
        if (!this._p4Downstream(v)) { this._sdGroups++; continue; }

        this.dataStart = startAbs;
        this._framesDone = 0;
        // §8.6.1's B1d is the UART's idle marks; drop the descrambler's 23 settling bits.
        this._desSettle = 24;
        this.des.fill(0);
        this.coder.reset();
        this.uState = 'hunt'; this.uArmed = false; this.uMarks = 0;
        this._maybeReady();
        continue;
      }

      // §9.6.2: Rd in data mode is a renegotiation (§9.6.2.2.1, §9.6.2.1.4); B1d resumes data.
      if (this._ready) {
        if (!this._rxRn) {
          const pol = this._rdMagsNow && rPolarityOf(v, this._rdMagsNow);
          if (pol != null) this._beginRenegRx(pol);
        }
        if (this._rxRn) {
          if (!this._p4Downstream(v)) { this._framesDone++; continue; }
          this._renegEnterData(startAbs);
          continue;
        }
      }
      const bits = this.coder.decodeFrame(v);
      this._framesDone++;
      if (this._lineWatch(v)) return;
      for (const bit of bits) {
        const r = this.des;
        const ob = bit ^ r[this._rxTap] ^ r[22];
        r.unshift(bit); r.pop();
        if (this._desSettle > 0) this._desSettle--;
        else this.outbits.push(ob);
      }
      this._uartConsume();
    }
  }

  /** A Phase 3 group as signs of the U_INFO codeword (§8.4.5, §8.4.2, §8.4.3); Jd and J′d differential. */
  _p3Downstream(v) {
    for (let k = 0; k < SYMS_PER_FRAME; k++) {
      const sign = v[k] > 0 ? 1 : 0;
      // Two-point, so mod-2 differential: the XOR §8.4.2 describes.
      if (this._p3PrevSign === null) { this._p3PrevSign = sign; continue; }
      const bit = sign ^ this._p3PrevSign;
      this._p3PrevSign = sign;
      const reg = this._p3Des;
      const ob = bit ^ reg[this._rxTap] ^ reg[22];
      reg.unshift(bit); reg.pop();
      this._p3Bits.push(ob);
    }
    if (this._p3Bits.length > 4096) this._p3Bits.splice(0, this._p3Bits.length - 4096);

    if (!this._jdReceived) this._huntJd();
    else if (!this._jprimeDSeen) this._huntJprimeD();
  }

  /**
   * A Phase 4 group; true at the first data frame (after Ed). R̄ inverts R (§8.6.4's
   * NOTE), so the pattern's polarity is tracked and the transition is its change.
   */
  _p4Downstream(v) {
    if (this._p4Stage === 'r') {
      const pol = rPolarityOf(v, this._rMags || this._riMags || MAG[this._uInfo]);
      if (this._rbarSeen) {
        // §9.4.1.2: R̄ is 24T, so TRN2d starts four groups after the first R̄ one.
        if (++this._rbarGroups <= P4.RBAR_SYMBOLS / SYMS_PER_FRAME) return false;
      } else if (pol !== null) {
        // Two R groups before a flip counts (libv90modem's rule); a lone one may be a misread.
        if (this._rPolarity === null || pol === this._rPolarity || this._rUnits < 2) {
          this._rUnits = pol === this._rPolarity ? (this._rUnits || 0) + 1 : 1; this._rPolarity = pol;
        } else {
          this._rPolarity = pol; this._rbarSeen = true; this._rbarGroups = 1;
          // §9.6.2.2.2: on the Rd-to-R̄d transition, S, S̄ and CP.
          const r = this._reneg;
          if (r && !r.txStarted) { r.txStarted = true; r.sbarAt = this._rxSamples || 0; this.up.sendRenegV90(); }
        }
        return false;
      }
      // Before R̄ a group that is not R is the seam from DIL, not TRN2d: a real call
      // put one zero symbol ahead of Ri, and taking it as TRN2d hid R̄ for good.
      if (!this._rbarSeen) return false;
      this._p4Stage = 'mp'; this._p4StageSyms = 0;
      this._p4Bits.length = 0;
      this._p4Scan = 0;
      this.coderT.reset();
      this._desT.fill(0);
    }

    // §8.6.2/.3/.5: decoded on CPt's training parameters; the CRC finds MP in TRN2d.
    const bits = this.coderT.decodeFrame(v);
    if (!bits) return false;
    for (const bit of bits) {
      const r = this._desT;
      const ob = bit ^ r[this._rxTap] ^ r[22];
      r.unshift(bit); r.pop();
      this._p4Bits.push(ob);
    }
    if (this._p4Bits.length > 8192) {
      const drop = this._p4Bits.length - 8192;
      this._p4Bits.splice(0, drop);
      this._p4Scan = Math.max(0, this._p4Scan - drop);
    }

    if (!this._mpPrimeSeen) { this._huntMP(); return false; }

    // From MP′ on, read sequence by sequence: MP's reserved zeroes look like Ed.
    const b = this._p4Bits;
    const D = this.cfgT.D;
    const N = P4.mpLength(D), E = P4.ED_FRAMES * D;
    const isEd = () => b.length >= E && b.slice(0, E).every((x) => x === 0);
    for (;;) {                                   // further MP′ repetitions
      if (b.length < N) break;
      const mp = P4.parseMP(b.slice(0, N));
      if (!mp.sync || !mp.crcOk) break;
      b.splice(0, N);
    }
    // §9.4.1.5 — a single Ed, and B1d begins on the very next data frame.
    if (this._p4Stage !== 'ed') {
      if (isEd()) { this._p4Stage = 'ed'; b.splice(0, E); }
      return false;
    }
    while (isEd()) b.splice(0, E);
    return b.length > 0;
  }

  /** §9.4.1.3's MP, out of the training-constellation bit stream. */
  _huntMP() {
    const b = this._p4Bits;
    const N = P4.mpLength(this.cfgT.D);
    // CRC in place: TRN2d opens a sync at every bit.
    const hit = P4.findSequence(b, this._p4Scan, N, P4.CP_SYNC_BITS,
      (at) => P4.mpCrc(b, at) === BF.getUInt(b, at + P4.MP_CRC_START + 1, at + P4.MP_CRC_START + 16));
    this._p4Scan = hit.scanned;
    if (hit.at < 0) return;
    const bits = b.slice(hit.at, hit.at + N);
    const mp = P4.parseMP(bits);
    this._applyMP(bits);
    if (mp.ack) this._mpPrimeSeen = true;
    b.splice(0, hit.at + N);
    this._p4Scan = 0;
  }

  /** §9.3.2.6's Jd: 17-one sync, closed by its CRC. */
  _huntJd() {
    const b = this._p3Bits;
    for (let i = 0; i + P3.JD_BITS <= b.length; i++) {
      let sync = true;
      for (let k = 0; k < 17 && sync; k++) if (b[i + k] !== 1) sync = false;
      if (!sync) continue;
      const jd = P3.parseJd(b.slice(i, i + P3.JD_BITS));
      if (!jd.sync || !jd.crcOk) continue;
      this._jdReceived = true;
      // Jd follows S̄d (§8.4.4): a S̄d noise hid is past, or Ja would hold for ever.
      this._sbarDSeen = true;
      this._peerDownstreamRates = jd.rates;
      this._p3Stage = 'jd';
      b.splice(0, i + P3.JD_BITS);
      return;
    }
  }

  /** §9.3.2.8's J′d: twelve zeroes on a Jd sequence boundary (§8.4.3). */
  _huntJprimeD() {
    const b = this._p3Bits;
    for (;;) {
      if (b.length >= JPRIME_BITS && b.slice(0, JPRIME_BITS).every((x) => x === 0)) {
        this._jprimeDSeen = true;
        this._p3Stage = 'dil';
        this._dilExpect = this._dilSymbols();
        this._dilSent = [];
        for (const seg of P3.dilSegments(this._dil)) for (const x of seg.syms) this._dilSent.push(x);
        this._dilAn = new DIL.Analysis(); this._dilFed = new Uint8Array(this._dilSent.length); this._dilFedN = 0;
        this._dilCand = null; this._dilChosen = false; this._dilMiss = 0; this._dilGap = 0; this._dilOver = false;
        // Unknown: the DIL position is recovered from our own descriptor.
        this._dilPos = null;
        b.length = 0;
        return;
      }
      if (b.length < P3.JD_BITS) return;
      b.splice(0, P3.JD_BITS);                       // another whole Jd repetition
    }
  }

  /** The DIL this modem requested, flattened to one pass of signed codewords. */
  _dilSymbols() {
    if (!this._dil || !this._dil.n) return [];
    const out = [];
    for (const seg of P3.dilSegments(this._dil)) {
      for (const s of seg.syms) out.push(signedCodeword(s.ucode, s.sign > 0 ? 1 : 0));
    }
    return out;
  }

  /**
   * §9.3.2.9: one DIL group, placed by its signs and a probe-wide gain (a pad, the
   * other law or a robbed bit moves levels); each symbol fed to the analysis, then
   * _applyDil. A group that fits nowhere is the DIL's end.
   */
  _dilRead(v) {
    const exp = this._dilSent;
    if (!exp || !exp.length) return false;
    const L = exp.length;
    // A place's fit: null on a wrong sign or a level far over, else the log gain.
    const law = this._law || 'mu';
    const sentMag = (u) => DIL.linear(law, u) / 4;
    const fit = (p, ceiling) => {
      let lr = 0, n = 0;
      for (let k = 0; k < SYMS_PER_FRAME; k++) {
        const e = exp[(p + k) % L], x = v[k], em = sentMag(e.ucode);
        if (Math.abs(x) > ceiling * Math.max(em, 48) + 32) return null;
        if (em < 48) continue;                         // too quiet for its sign or a ratio
        if ((x > 0 ? 1 : -1) !== e.sign) return null;
        lr += Math.log(Math.max(1, Math.abs(x)) / em); n++;
      }
      return { g: n ? lr / n : 0, n };
    };
    if (this._dilPos === null) {
      if (!this._dilCand) { this._dilCand = new Map(); for (let p = 0; p < L; p += SYMS_PER_FRAME) this._dilCand.set(p, { gs: [], groups: 0 }); }
      const next = new Map();
      for (const [p, c] of this._dilCand) {
        const f = fit(p, 2.6);
        if (!f) continue;
        const gs = f.n ? [...c.gs, f.g] : c.gs;
        const m = gs.length ? gs.reduce((t, x) => t + x, 0) / gs.length : 0;
        if (gs.some((x) => Math.abs(x - m) > 0.25)) continue;
        next.set((p + SYMS_PER_FRAME) % L, { gs, groups: c.groups + 1 });
      }
      this._dilCand = next.size ? next : null;
      if (!next.size) return false;
      // Two segments in, the place whose gain held steadiest.
      const groups = next.values().next().value.groups;
      if (next.size > 1 && groups < 2 * (DIL.H + 1)) return true;
      let best = null, bestScore = Infinity;
      for (const [q, c] of next) {
        if (c.gs.length < 4 && next.size > 1) continue;
        const m = c.gs.reduce((t, x) => t + x, 0) / (c.gs.length || 1);
        const score = c.gs.reduce((t, x) => t + (x - m) ** 2, 0) / (c.gs.length || 1);
        if (score < bestScore) { bestScore = score; best = q; }
      }
      if (best === null) return true;                 // nothing readable yet: listen on
      const c = next.get(best);
      this._dilGain = c.gs.length ? c.gs.reduce((t, x) => t + x, 0) / c.gs.length : 0;
      this._dilPos = best;
      this._dilCand = null;
      return true;
    }
    if (this._dilOver) return false;
    const p = this._dilPos;
    // The DIL ends where a group stops fitting: its signs, its gain, or, in a quiet
    // segment with no sign worth reading, a level far above what was asked for.
    const f = fit(p, 2 * Math.exp(this._dilGain));
    if (!f || (f.n && Math.abs(f.g - this._dilGain) > 0.3)) {
      // A lost packet or hit symbol spoils a group: step over it; two in a row end the DIL.
      let silent = true;
      for (let k = 0; k < SYMS_PER_FRAME && silent; k++) if (Math.abs(v[k]) > 2) silent = false;
      if (silent ? ++this._dilGap <= DIL_GAP_MAX : ++this._dilMiss < DIL_MISSES) {
        this._dilPos = (p + SYMS_PER_FRAME) % L;
        return true;
      }
      this._dilOver = true;
      return false;
    }
    this._dilMiss = 0; this._dilGap = 0;
    for (let k = 0; k < SYMS_PER_FRAME; k++) {
      const e = exp[(p + k) % L];
      this._dilAn.feed(e.ucode, e.sign > 0, k, v[k] * PCM_TO_LEVEL);
      if (!this._dilFed[(p + k) % L]) { this._dilFed[(p + k) % L] = 1; this._dilFedN++; }
    }
    this._dilPos = (p + SYMS_PER_FRAME) % L;
    if (!this._dilChosen && this._dilFedN >= L) this._applyDil();
    return true;
  }

  /** V90Dil's data and training constellations for the route; the receiver slices on the DIL's levels. */
  _applyDil() {
    this._dilChosen = true;
    const route = this._dilAn.route();
    const offered = this._peerDownstreamRates && this._peerDownstreamRates.length ? this._peerDownstreamRates : legalRates();
    const top = this._configuredDown || (this._configuredDown = this.cfg.bitRate);
    const enabled = (drn) => {
      const r = (drn + 20) * 8000 / 6;
      return r <= top + 1 && offered.some((o) => Math.abs(o - r) < 1);
    };
    const ch = DIL.choose(route, this._law || 'mu', this._maxPower || 0, enabled);
    if (!ch) return;                                  // nothing better known: as configured
    this._route = route;
    this.cfg = configFromCP(ch.data.drn, 0);
    this._rate = this.cfg.bitRate;
    this.constellationSet = ch.data.constellations.map((l) => maskFromUcodes(l));
    this.intervalIndex = ch.data.intervalIndex.slice();
    this._trainChoice = {
      drn: ch.training.drn,
      constellations: ch.training.constellations.map((l) => maskFromUcodes(l)),
      intervalIndex: ch.training.intervalIndex.slice(),
    };
    this._riMags = Array.from({ length: SYMS_PER_FRAME }, (_, k) => route.levels[k][this._uInfo] / PCM_TO_LEVEL);
    this._configureDownstream();
    this._configureTraining(P4.parseCP(this._buildCPBits(true), this._trainChoice.constellations.length));
  }

  /** The levels interval k's codewords arrive at, in received-sample units, once the DIL has said. */
  _arrived(k) {
    const r = this._route;
    return r && !this.isDigital ? Float64Array.from(r.levels[k], (x) => x / PCM_TO_LEVEL) : null;
  }

  /** Whether this group continues our DIL (§8.4.1 wraps); not is Phase 4 (§9.3.1.6). */
  _dilMatches(v) {
    const exp = this._dilExpect;
    if (!exp || !exp.length) return false;
    const at = (p) => {
      for (let k = 0; k < SYMS_PER_FRAME; k++) {
        if (Math.abs(v[k] - exp[(p + k) % exp.length]) > 32) return false;
      }
      return true;
    };
    if (this._dilPos === null) {
      // One search, on the first group after J′d. DIL runs on the six-symbol frame
      // grid (§8.4.1's Lc = (Hc+1)×6), so only multiples of six can be the phase.
      for (let p = 0; p < exp.length; p += SYMS_PER_FRAME) {
        if (at(p)) { this._dilPos = (p + SYMS_PER_FRAME) % exp.length; return true; }
      }
      return false;
    }
    if (!at(this._dilPos)) return false;
    this._dilPos = (this._dilPos + SYMS_PER_FRAME) % exp.length;
    return true;
  }

  _resync() {
    this.sdLocked = false; this.dataStart = -1; this._sdGroups = 0; this._framesDone = 0;
    this._p3Stage = 'sd';
    this._sbarDSeen = false; this._jdReceived = false; this._jprimeDSeen = false;
    this._p4Stage = null; this._rPolarity = null; this._rbarSeen = false; this._rUnits = 0;
    this._mpPrimeSeen = false; this._desSettle = 0; this._cpPrimeSeen = false;
    if (this._p4Bits) this._p4Bits.length = 0;
    this._p4Scan = 0;
    this._dilSymsSeen = 0; this._dilPos = 0; this._p3Bits.length = 0;
    this._p3PrevSign = null;
    this._p3Des.fill(0);
  }

  /** The next DIL segment: §9.3.1.6 ends at a segment, so one at a time; §8.4.1 wraps. */
  _loadDilSegment() {
    this.txDilSyms = [];
    if (!this._dil || !this._dil.n) return;
    if (!this._dilSegs) { this._dilSegs = P3.dilSegments(this._dil); this._dilSeg = 0; }
    const seg = this._dilSegs[this._dilSeg];
    this._dilSeg = (this._dilSeg + 1) % this._dilSegs.length;
    this.txDilSyms.push(...seg.syms);
  }

  /** §9.3.1.5's Jd rate list: every ladder rate up to this end's configured one. */
  _jdRates() {
    return legalRates().filter((r) => r <= this._rate + 1);
  }

  /** §9.3.1.4/.5's S: §9.3.2.7's, the analogue Phase 3's second. */
  _analogueSSeen() {
    // Only an S begun after our Jd (a short S-like run in a far TRN once ended our Jd).
    const p3 = this.up && this.up.p3;
    return !!p3 && p3.sCount > (this._sAtJd || 0) && p3.runKind === 's' && p3.runLen >= S_REPLY_SYMBOLS;
  }

  /** §9.3.1.6's S-to-S̄: the third (§9.3.2.10); the NOTE warns of counting. */
  _dilTerminated() {
    const p3 = this.up && this.up.p3;
    return !!p3 && p3.sbarCount >= 3;
  }

  _trim(keep) {
    const anchor = this.dataStart >= 0
      ? this.dataStart + this._framesDone * SYMS_PER_FRAME
      : this.sdPhase + this._sdGroups * SYMS_PER_FRAME;
    const drop = Math.min(anchor - this.rxBase - keep, this.rx.length);
    if (drop > 1024) { this.rx.splice(0, drop); this.rxBase += drop; }
  }

  _uartConsume() {
    if (this._link) { while (this.outbits.length) this._link.feedBit(this.outbits.shift()); return; }
    while (this.outbits.length) {
      const bit = this.outbits.shift();
      if (this.uState === 'hunt') {
        if (bit === 1) { if (!this.uArmed && this.uMarks < 255 && ++this.uMarks >= UART_ARM_MARKS) this.uArmed = true; }
        else if (this.uArmed) { this.uState = 'data'; this.uBit = 0; this.uByte = 0; }
      } else if (this.uState === 'data') {
        this.uByte |= (bit << this.uBit); this.uBit++;
        if (this.uBit === 8) this.uState = 'stop';
      } else {
        if (bit === 1) { this._downstreamByte(this.uByte & 0xff); this.uState = 'hunt'; }
        else { this.uState = 'hunt'; this.uArmed = false; this.uMarks = 0; }
      }
    }
  }

  /** A downstream byte: data mode, as Phase 4 ends at Ed (§9.4.1). */
  _downstreamByte(b) { this.emit('data', Buffer.from([b])); }
}

// ─── helpers ────────────────────────────────────────────────────────────────
function pick(v, d) { return Number.isFinite(v) ? v : d; }
function clampLd(v) { const n = Number.isFinite(v) ? v : 1; return Math.max(0, Math.min(3, n | 0)); }
function rangeUcodes(min) {
  const l = [];
  for (let u = Math.max(0, Math.min(UCODES - 1, min)); u < UCODES; u++) l.push(u);
  return l;
}
/** A signed PCM codeword as its linear value: sign 1 positive (§8.4.5). */
function signedCodeword(ucode, sign, mag = MAG) {
  return sign ? mag[ucode] : -mag[ucode];
}

/** One Sd repetition: {+W,+0,+W,−W,−0,−W}, or its sign inverse. */
function sdRepetition(inverted, wUcode, mag = MAG) {
  const W = mag[wUcode === undefined ? SD_W_UCODE : wUcode];
  const p = [W, 0, W, -W, 0, -W];
  return inverted ? p.map(v => -v) : p;
}
function sdMatches(v, W, inverted) {
  const sgn = inverted ? -1 : 1;
  // W as it arrived (a pad or a law gateway moves it): matched against its first symbol.
  const w = sgn * v[0];
  if (!(w > W * 0.2 && w < W * 1.26)) return false;
  const near = (a, b) => Math.abs(a - b) <= Math.max(w * 0.15, 32);
  return Math.abs(v[1]) <= SD_ZERO_TOL && near(v[2], sgn * w) &&
         near(v[3], -sgn * w) && Math.abs(v[4]) <= SD_ZERO_TOL && near(v[5], -sgn * w);
}
/** §8.6.4's R as a polarity (+++−−− is 1, R̄ 0), or null. */
function rPolarityOf(v, mags) {
  const magOf = (k) => (typeof mags === 'number' ? mags : mags[k]);
  const near = (a, b, mag) => Math.abs(a - b) <= Math.max(mag * 0.15, 32);
  // Five of six, as libv90modem reads R: one symbol hit on the line does not hide R̄.
  let ok = 0, inv = 0;
  for (let k = 0; k < SYMS_PER_FRAME; k++) {
    const mag = magOf(k);
    const want = P4.R_SIGNS[k] ? mag : -mag;
    if (near(v[k], want, mag)) ok++;
    if (near(v[k], -want, mag)) inv++;
  }
  return ok >= R_MATCH ? 1 : inv >= R_MATCH ? 0 : null;
}

/** Sd repetitions carry the zero symbol at intervals 1 and 4; data frames cannot. */
function isSdGroup(v) { return Math.abs(v[1]) <= SD_ZERO_TOL && Math.abs(v[4]) <= SD_ZERO_TOL; }

V90.prototype._sdGroups = 0;
V90.prototype._framesDone = 0;
V90.prototype.huntPos = 0;

module.exports = { V90 };
