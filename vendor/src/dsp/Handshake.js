'use strict';

/**
 * Handshake Engine — ITU-T V.8 spec-conformant modem negotiation
 *
 * Manages the full modem handshake sequence from call-connect to data mode.
 *
 * Answer mode sequence (V.8 §8.2):
 *   1. ≥0.2 s silence after connection
 *   2. Transmit ANSam (2100 Hz + 15 Hz AM + 180° phase reversals at 450ms)
 *   3. Listen for CI or CM on V.21(L) (channel 1, originate direction)
 *   4. On ≥2 identical CM: start sending JM on V.21(H)
 *   5. Continue JM until CJ detected (three zero octets on V.21(L))
 *   6. After CJ: 75 ± 5 ms silence
 *   7. Switch to the selected modulation's answer-side training
 *
 * Originate mode sequence (V.8 §8.1):
 *   1. ≥1 s silence after off-hook
 *   2. Optionally send CI on V.21(L) (can be continuous or cadenced)
 *   3. Listen for ANS / ANSam / sigA
 *   4. On ANSam detected: stop CI, Te = 0.5-1 s silence, then send CM on V.21(L)
 *   5. Listen for JM on V.21(H)
 *   6. On ≥2 identical JM: finish current CM octet, send CJ
 *   7. After CJ: 75 ± 5 ms silence
 *   8. Switch to the selected modulation's originate-side training
 *
 * V.8 signalling format (per V.8 §5, §7):
 *   CI  = V.21(L) FSK: sync byte 0x00 + call-function byte 0xC1 (Data)
 *   CM  = V.21(L) FSK: sync byte 0xE0 + call-fn 0xC1 + modulation-modes octets
 *   JM  = V.21(H) FSK: same format as CM but on the answer-direction channel
 *   CJ  = V.21(L) FSK: three 0x00 octets (no preamble, no sync)
 *
 * Each byte is UART-framed (start bit + 8 LSB-first data bits + stop bit)
 * by the V.21 modulator — which happens to match the V.8 spec's octet
 * framing. The 10-bit "sync pattern" of CI/CM/JM is sent as a pseudo-byte
 * whose UART frame equals the sync pattern (0x00 for CI, 0xE0 for CM/JM).
 */

const { EventEmitter }    = require('events');
const config              = require('../../config');
const { makeLogger }      = require('../logger');
const { generateTone }    = require('./Primitives');
const V8                  = require('./V8');
const { V8Sequencer }     = require('./V8Sequencer');
const { V21 }             = require('./protocols/V21');
const { Bell103 }         = require('./protocols/Bell103');
const { V22, V22bis }     = require('./protocols/V22');
const { V23 }             = require('./protocols/V23');
const { V29 }             = require('./protocols/V29');
const { ClockPair }     = require('./ClockPair');
const { AutomodeListen } = require('./AutomodeListen');
const { ErrorControl }  = require('../ec/ErrorControl');
// The pumps V.42 runs over (they take a bit link); V.21, V.23 and V.29 stay start-stop.
const V42_PUMPS = new Set(['V22', 'V22bis', 'V32', 'V32bis', 'V34', 'V90']);
const V22_FAMILY = new Set(['V22', 'V22bis']), V22_FAR_LATE_MS = 750;
// Start-ups whose Phase 1 IS V.8 (V.34 §11.1, V.90 §9.1): enableV8 false cannot remove it.
const V8_REQUIRED = new Set(['V34', 'V90']);
// Without V.8 these send their own V.25 answer tone and listen for one (§5.4/V.32),
// so the handshake's own ANS would be a second tone ahead of theirs.
const OWN_ANSWER_TONE = new Set(['V32', 'V32bis']);
// V.8's post-CJ silence, which a protocol taking the line at CJ transmits itself.
const POST_CJ_MS = 75;
const { V32 }             = require('./protocols/V32');
const { V32bis }          = require('./protocols/V32bis');
const { V34 }             = require('./protocols/V34');
const { V90 }             = require('./protocols/V90');

const log = makeLogger('Handshake');
const SR  = config.rtp.sampleRate;
const cfg = config.modem.native;

// ─── Protocol registry ─────────────────────────────────────────────────────
//
// All protocol classes that can be instantiated by name. Whether a given
// protocol is *advertised* during V.8 negotiation is controlled separately
// by config.modem.native.protocolPreference and v8ModulationModes; the
// registry just makes the class reachable when it is selected.
//
// Post-cleanup-phase-2 status:
//   V21, V22, Bell103  — active, default-advertised
//   V22bis             — TESTING (pure-JS implementation in V22.js, not
//                        known-working; preserved as the basis for a
//                        future native-V.22bis fix)
//   V23                — TESTING. spandsp-port (April 2026); coherent
//                        quadrature-correlator demod + sub-sample-
//                        accurate baud TX. Self-loopback round-trip
//                        validated on both 1200-bps forward and 75-bps
//                        backward channels with arbitrary byte
//                        patterns. Real-V.23-peer validation pending.
//
const PROTOCOLS = {
  V21:     (role) => new V21(role),
  Bell103: (role) => new Bell103(role),
  V22:     (role) => new V22(role),
  V22bis:  (role) => new V22bis(role),
  V23:     (role) => new V23(role),
  V29:     (role) => new V29(role),
  V32:     (role) => new V32(role),
  V32bis:  (role) => new V32bis(role),
  V34:     (role) => new V34(role),
  V90:     (role) => new V90(role),
};
// Start-ups that begin in V.8's post-CJ silence (setLeadSilence): V.34's Phase 2.
PROTOCOLS.V34.leadSilence = true;
// V.90 retrains on a fresh instance (_watchRetrain).
PROTOCOLS.V90.freshForRetrain = true;

// ─── Detection constants ───────────────────────────────────────────────────

const ANS_FREQ = 2100;                  // ANS / ANSam (used by forced-protocol path)
// Bell 103's answer tone, measured off tools/datasource/bell103-capture.wav
// (2.51 s). Not cfg.answerToneDurationMs — that is 3300 ms and serves the V.8 /
// forced paths; this one exists to make a Bell 103 call sound like the capture.
const B103_ANS_MS = 2400;

// V.8 timing (§8) — only TE_MS is still used by the forced-protocol path
// for V.21. The V.8 negotiation path uses sample-counted timers inside
// V8Sequencer instead; see src/dsp/V8Sequencer.js for those.
const TE_MS = 1000;
// The calling modem's automode listen after plain ANS: the rest of ANS (3.3 s)
// and the answerer's first signal after it.
const AUTOMODE_MS = 8000;

// ─── State machine ─────────────────────────────────────────────────────────
//
// Post-V8Sequencer simplification: the V.8 phase now lives inside
// V8Sequencer (faithful spandsp v8.c port), with its own internal state
// machine. Handshake.js exposes a single V8_NEGOTIATE meta-state for
// the entire V.8 negotiation, plus the legacy ANS_SEND state used by
// the forced-protocol shortcut path (which bypasses V.8 entirely).

const HS_STATE = {
  IDLE:          'IDLE',
  ANS_SEND:      'ANS_SEND',     // Forced-protocol path: emitting plain ANS
  V8_NEGOTIATE:  'V8_NEGOTIATE', // Delegating audio TX/RX to V8Sequencer
  TRAINING:      'TRAINING',     // Protocol-specific training
  AUTOMODE:      'AUTOMODE',     // Calling, after plain ANS: listening for the answerer's modulation
  DATA:          'DATA',
  FAILED:        'FAILED',
};

// ─── FSK probe discriminator ──────────────────────────────────────────────
//
// V.21 and Bell103 use distinct FSK frequencies (V.21 caller mark 980 Hz,
// Bell103 caller mark 1270 Hz) but the bandpass filters in the FSK demod
// classes (Q=15, ~80 Hz BW) are wide enough for each protocol's caller
// mark to bleed into the OTHER protocol's mark/space passband and trip
// `carrierDetected`. Capture analysis (Bell103 mark fed to V.21 demod
// at answer-side, and V.21 mark fed to Bell103 demod) confirms both
// directions of the cross-talk.
//
// Without correction, whichever FSK probe runs first in the legacy
// automode chain wins, regardless of which protocol the caller is
// actually using.
//
// The discriminator runs two narrow Goertzels — one at the in-band
// caller-mark frequency, one at the cross-protocol caller-mark
// frequency — with smoothed energy. `isInBand()` returns true only
// when in-band energy meaningfully dominates cross-band energy. We
// require a 1.5× ratio with a small noise floor to avoid flapping at
// low signal levels.
class FskDiscriminator {
  constructor(inBandHz, crossBandHz) {
    this._inHz    = inBandHz;
    this._crossHz = crossBandHz;
    this._inE    = 0;
    this._crossE = 0;
    // EMA smoothing factor: 0.2 mixes ~5 blocks (each typically 160-200
    // samples = 20-25 ms). That gives a ~100 ms time-constant — fast
    // enough to react during the 500 ms CD-stable window, slow enough
    // to ride out brief noise blips.
    this._alpha = 0.2;
  }

  process(samples) {
    const n = samples.length;
    const kIn    = 2 * Math.PI * this._inHz    / SR;
    const kCross = 2 * Math.PI * this._crossHz / SR;
    const cIn    = 2 * Math.cos(kIn);
    const cCross = 2 * Math.cos(kCross);
    let s1i = 0, s2i = 0, s1c = 0, s2c = 0;
    for (let i = 0; i < n; i++) {
      const x = samples[i];
      let nw = x + cIn * s1i - s2i;
      s2i = s1i; s1i = nw;
      nw = x + cCross * s1c - s2c;
      s2c = s1c; s1c = nw;
    }
    const magIn    = Math.sqrt(s1i*s1i + s2i*s2i - cIn   *s1i*s2i) / n;
    const magCross = Math.sqrt(s1c*s1c + s2c*s2c - cCross*s1c*s2c) / n;
    this._inE    = this._inE    * (1 - this._alpha) + magIn    * this._alpha;
    this._crossE = this._crossE * (1 - this._alpha) + magCross * this._alpha;
  }

  /** True if in-band energy dominates cross-band energy. */
  isInBand() {
    return this._inE > 1.5 * this._crossE + 0.001;
  }

  /** Diagnostic. */
  get inE()    { return this._inE; }
  get crossE() { return this._crossE; }
}

// ═══════════════════════════════════════════════════════════════════════════
// HandshakeEngine
// ═══════════════════════════════════════════════════════════════════════════

class HandshakeEngine extends EventEmitter {

  constructor(role) {
    super();
    this._role          = role;
    // This end's two sample clocks, paired as a modem's are (ClockPair.js), on
    // every call. The modem knows nothing of the line, the transport or the far
    // end: whatever is in the way (2-wire mode's TwoWire.js) is applied outside
    // it, at ModemDSP's edge.
    this._clocks = new ClockPair();
    this._state         = HS_STATE.IDLE;
    this._protocol      = null;
    this._protocolName  = null;
    this._audioQueue    = [];
    this._timer         = null;
    this._forced        = cfg.forceProtocol;
    // Sample-accurate transition flag. When set (non-null) and state
    // is ANS_SEND, generateAudio() drains the queue then immediately
    // calls _selectProtocol(this._pendingForcedProtocol) with ZERO
    // silence gap. See generateAudio() for rationale.
    this._pendingForcedProtocol = null;

    // V.8 sequencer (created lazily in start() if V.8 is enabled).
    // Owns all of: ANSam generation, V.21 modulator/demodulator,
    // CM/JM/CJ exchange, post-CJ silence, and the V.8 state machine.
    // We listen for 'result' / 'failed' / 'non-v8' events.
    this._v8seq = null;

    // For originate: restrict what we advertise in CM (useful for testing).
    if (cfg.advertiseProtocol && this._role === 'originate') {
      this._advertise = [cfg.advertiseProtocol];
    }
  }

  // ─── Start / stop ────────────────────────────────────────────────────────

  /**
   * Start the handshake.
   *
   * @param {object} [opts]
   * @param {boolean} [opts.skipV8=false] — Skip V.8 entirely; jump straight
   *     to the V.25 legacy automode probe chain. Implies skipAnsam=true
   *     because by definition the caller has already heard ANSam from
   *     elsewhere (the `auto` backend uses this after slmodemd-pjsip
   *     played 12 s of ANSam and timed out waiting for CM).
   * @param {boolean} [opts.skipAnsam=false] — Skip the ANSam phase even
   *     in V.8 mode. Currently only meaningful in conjunction with
   *     skipV8.
   *
   * Default behaviour (no opts) is unchanged: forced-protocol path,
   * else V.8 negotiation, else V.25 fallback.
   */
  start(opts) {
    opts = opts || {};
    this._state = HS_STATE.IDLE;
    // Per-call settings are read once, here: the config is a shared singleton
    // that the next call may rewrite before this one reaches data mode.
    this._ecfg = { ...(cfg.errorControl || {}) };
    this._prefs = (cfg.protocolPreference || []).slice();
    const single = (cfg.v8ModulationModes || cfg.protocolPreference || [])[0];
    if (!this._forced && cfg.enableV8 === false && single) {
      if (V8_REQUIRED.has(single)) log.info(`V.8 off for this call, but ${single} starts with V.8 — keeping it`);
      else this._forced = single;
    }
    log.info(`Handshake starting (${this._role})${opts.skipV8 ? ' [skipV8]' : ''}${opts.skipAnsam ? ' [skipAnsam]' : ''}`);

    // Fall-through entry point used by the `auto` backend after
    // slmodemd-pjsip's V.8 attempt times out. The caller has already
    // heard ~12 s of ANSam from PJSIP and is sitting in V.25
    // "answer-tone-heard, awaiting training" state. We jump directly
    // into the legacy automode probe chain — no ANSam, no V.8 wait.
    if (opts.skipV8) {
      log.info('Skipping V.8 / ANSam — entering V.25 legacy automode probe directly');
      this._probeQueue = this._legacyProbes();
      this._advanceProbe();
      return;
    }

    // V.29 is a symmetric, self-acquiring modem run as two independent
    // per-direction carriers (the WebSocket's two directions == V.29's 4-wire
    // full-duplex mode). It has no V.8 negotiation and no V.25 answer tone:
    // both roles simply start transmitting the training preamble and acquire
    // the peer independently. Route it straight to _selectProtocol for BOTH
    // roles, bypassing the V.8 path (and the answer-side ANS tone, which would
    // otherwise trip the peer's energy-onset acquisition with a false carrier).
    const wantV29 =
      (this._forced === 'V29') ||
      ((cfg.v8ModulationModes && cfg.v8ModulationModes[0] === 'V29')) ||
      ((cfg.protocolPreference && cfg.protocolPreference[0] === 'V29'));
    if (wantV29) {
      log.info('V.29 selected — bypassing V.8 / ANS, starting symmetric preamble');
      this._selectProtocol('V29');
      return;
    }

    // Bell 103 (1962) predates V.8 by thirty-two years and V.25's answer tone by
    // nearly twenty, and — the part that matters here — V.8 has NO MODULATION BIT
    // FOR IT. Table 2/V.8 lists ITU modulations; Bell 103 is a Bell System
    // standard and is not among them, so a Bell 103 call could only ever reach
    // the V.8 exchange, find an empty JM intersection, and fall back. That cost
    // every call ~2.8 s and five warnings, and left the two ends reaching data
    // mode seconds apart, because the answer side then sat waiting for a CJ the
    // caller had already given up on sending.
    //
    // So it takes V.29's shape rather than the forced-protocol path below: BOTH
    // roles go straight to the protocol and the answer modem simply idles its
    // 2225 Hz mark, which is what a Bell 103 answer modem does and what a caller
    // listens for. It must NOT take the forced path — that prepends V.25 initial
    // silence and a plain 2100 Hz ANS, and the caller is in data mode long before
    // they finish: measured 0.70 s against the answerer's 6.83 s.
    const wantBell103 =
      (this._forced === 'Bell103') ||
      ((cfg.v8ModulationModes && cfg.v8ModulationModes[0] === 'Bell103')) ||
      ((cfg.protocolPreference && cfg.protocolPreference[0] === 'Bell103'));
    if (wantBell103) {
      // Pacing taken from tools/datasource/bell103-capture.wav, measured rather
      // than guessed: 2.51 s of 2100 Hz answer tone, the originate carrier up as
      // it ends, then exactly 1.00 s of mark idle before the first data bit. A
      // Bell 103 call is not instant and should not sound it — connecting in
      // 0.70 s, which is what a bare bypass did, is a modem noise nobody had.
      //
      // Both roles count the SAME constants, which is why they reach data mode
      // together. That is a count and not a signal, deliberately: Bell 103 has no
      // negotiation to gate on. The carrier-detect gate then holds the link until
      // the far carrier has been up for circuit 109's time. The mark idle itself
      // is trainingDurationMs.Bell103.
      if (this._role === 'answer') {
        log.info(`Bell 103 — bypassing V.8; plain ANS (${B103_ANS_MS} ms) then mark idle`);
        this._enqueue(generateTone(ANS_FREQ, B103_ANS_MS, SR, 0.15));
      } else {
        // §"the calling modem is silent until the answer tone ends" — in the
        // capture the originate band carries nothing at all until 2.50 s.
        log.info(`Bell 103 — bypassing V.8; silent for the answer tone (${B103_ANS_MS} ms)`);
        this._enqueueSilence(B103_ANS_MS);
      }
      this._state = HS_STATE.ANS_SEND;
      this._pendingForcedProtocol = 'Bell103';
      return;
    }

    // V.32 (full-duplex 9600 16-QAM) is likewise self-training and role-aware:
    // both ends bring up their own carrier and the answerer emits its own V.25
    // answer tone from inside the protocol class. Route straight to the protocol
    // for BOTH roles, bypassing V.8 and the answer-side ANS injection (which
    // would collide with the protocol's own tone / training).
    // V.32bis (full-duplex 14400 trellis-coded 128-QAM) — same self-training,
    // role-aware, own-answer-tone structure as V.32; bypass V.8 / ANS for both.
    // V.34 (full-duplex 28800, 3200-baud shell-mapped trellis-coded QAM) — same
    // self-training, role-aware, own-answer-tone structure; bypass V.8 / ANS.
    // NOTE: V.32, V.32bis, V.34 and V.90 deliberately have NO bypass here — they
    // negotiate through the real V.8 exchange below, and suppress their own
    // answer tone via setV8Complete() when they do. V.29 still bypasses: it is
    // half-duplex ping-pong with its own audible connect script.
    // V.90 deliberately has NO bypass here. Its Phase 1 *is* V.8 — the
    // Recommendation signals V.90 capability through modn0 bit b5 of the V.8
    // CM/JM exchange — so it goes down the normal V.8 path below alongside
    // V.21/V.22bis rather than self-training like V.29/V.32/V.34.

    if (this._forced && OWN_ANSWER_TONE.has(this._forced)) {
      log.info(`Protocol forced to ${this._forced} — bypassing V.8; its own answer tone`);
      this._selectProtocol(this._forced);
      return;
    }

    if (this._forced) {
      log.info(`Protocol forced to ${this._forced} — bypassing V.8`);
      // Real modems on the far side expect to hear an answer tone
      // (ANS / ANSam per V.25) before any modulation handshake begins.
      // Skipping it causes the originate modem to stay silent, waiting
      // for the answer it never hears. Prepend ANSam for ALL answer-side
      // forced protocols (including V.21) just like the normal V.8 path
      // does, so that the far-end modem detects a real answer tone
      // before we start our training signals.
      //
      // (Previously we skipped ANSam for V.21 on the assumption that V.21
      // doesn't require it. Empirically, real modems DO require ANSam
      // before engaging V.21 originate mode — they need to know the
      // answer side picked up.)
      if (this._role === 'answer') {
        // V.25 §3.1 initial silence (≥ 1800 ms) so the caller's modem
        // has time to come fully off-hook and ready itself to listen.
        // Without this, the modem may still be in its off-hook transient
        // when our ANSam starts, and miss the tone entirely.
        const initialDelay = Math.max(cfg.answerToneDelayMs || 0, 1800);

        // Te silence after ANS. Per V.22 Figure 4/V.22, after the answer
        // modem stops transmitting ANS, it should begin transmitting
        // USB1 in the high channel after a short silence. Empirical
        // comparison against spandsp-era captures showed that spandsp
        // produced ~150 ms of post-ANS silence. For V.22/V.22bis that
        // is what works; for V.21 forced path we use the longer TE_MS
        // (1000 ms) which has been verified.
        const teMs = (this._forced === 'V22' || this._forced === 'V22bis')
          ? 150
          : TE_MS;

        // For FORCED protocol mode we bypass V.8 entirely. Critical:
        // we must send PLAIN V.25 ANS (2100 Hz, no 15 Hz AM modulation)
        // — NOT ANSam. The 15 Hz envelope in ANSam is how a V.8-capable
        // modem identifies a V.8-capable peer; seeing it, the caller
        // will send CM and wait for JM. If we then never respond with
        // JM (because we're forced to V.21/V.22/V.22bis and skip V.8),
        // the caller times out and gives up before we start training.
        log.info(`Initial silence (${initialDelay} ms) + plain ANS (${cfg.answerToneDurationMs} ms) + Te silence (${teMs} ms) before ${this._forced} training`);
        this._enqueueSilence(initialDelay);
        this._enqueue(generateTone(ANS_FREQ, cfg.answerToneDurationMs, SR, 0.15));
        this._enqueueSilence(teMs);
        this._state = HS_STATE.ANS_SEND;
        // CRITICAL TIMING: transition into the forced protocol the
        // instant the queued audio is consumed — not via a setTimeout.
        // Node.js setTimeout has jitter that would insert extra silence
        // between Te and the start of V.22 training. V.22 spec allows
        // only 75 ± 20 ms for Te; exceeding this causes strict hardware
        // modems to abandon the call.
        this._pendingForcedProtocol = this._forced;
      } else {
        this._selectProtocol(this._forced);
      }
      return;
    }

    // V.8 negotiation path. The answer side prepends a configurable
    // silence (default 1 s) so the caller's modem can fully come off-hook
    // before ANSam begins. We do this with a queued-audio silence rather
    // than a wall-clock setTimeout so the timing is sample-accurate
    // (matches the rest of the V8Sequencer's sample-counted timing).
    if (this._role === 'answer' && cfg.answerToneDelayMs > 0) {
      this._enqueueSilence(cfg.answerToneDelayMs);
      // _startV8 below sets state to V8_NEGOTIATE; generateAudio will
      // drain the queued silence first before delegating to the sequencer.
    }
    this._startV8();
  }

  /** Construct the V8Sequencer, wire its events, and start it. */
  _startV8() {
    const advertised = this._advertise || cfg.v8ModulationModes || cfg.protocolPreference;
    log.debug(`V.8 enabled — starting sequencer (advertising ${advertised.join(',')})`);
    this._state = HS_STATE.V8_NEGOTIATE;
    this._v8Lapm = false;

    const legacy = (this._prefs || []).filter((p) => !V8_REQUIRED.has(p));
    this._callerListen = this._role === 'answer' && legacy.length ? new AutomodeListen(legacy, 'answer') : null;
    this._v8seq = new V8Sequencer({
      role:  this._role,
      parms: {
        modulations: advertised,
        callFn:      6,    // V_SERIES — modem data
        // V.8 Table 6: say LAPM where this call can run V.42 over its pump.
        lapm: this._ecfg.enabled !== false &&
              advertised.some((m) => V42_PUMPS.has(m)),
      },
    });

    const v8done = (result) => {
      // V.8 succeeded. result.protocol is the chosen modulation name.
      log.info(`V.8 negotiation complete — selected ${result.protocol}`);
      this._v8seq = null;
      this._cameFromV8 = true;
      this._v8Lapm = !!result.lapm;
      this._selectProtocol(result.protocol);
    };
    // A protocol whose start-up begins in V.8's post-CJ silence takes the line at
    // CJ: §11.2.1/V.34 has the receiver listen for the far INFO0 "during the
    // 75 ± 5 ms silent period ending Phase 1", and a caller's INFO0c can begin
    // inside it. It transmits that silence itself, ahead of its own.
    this._v8seq.on('agreed', (result) => {
      if (!result || !this._v8seq) return;
      const make = PROTOCOLS[result.protocol];
      if (!make || !make.leadSilence) return;
      this._leadSilenceMs = POST_CJ_MS;
      v8done(result);
    });
    this._v8seq.on('result', (result) => { if (this._v8seq) v8done(result); });

    this._v8seq.on('failed', reason => {
      // V.8 failed. There are two distinct cases:
      //
      //   timeout-no-cm:  We never heard CM from the caller. Most common
      //                   reason: caller has V.8 disabled (vintage modem,
      //                   or modern modem configured for legacy protocol
      //                   via AT command). Caller heard our ANSam, decided
      //                   it's an answer tone, and is now silently waiting
      //                   for the answerer-side modulation training. We
      //                   need to probe down through V.22bis → V.21 →
      //                   Bell103 to find the protocol it speaks.
      //
      //   timeout-no-cj / timeout-no-jm / no-deal:  V.8 negotiation got
      //                   past CMs but the protocol selection broke down.
      //                   In practice this means the caller is V.8
      //                   capable but mismatched somehow. Fall back to
      //                   the lowest-preference protocol (Bell103)
      //                   directly — no full probe chain.
      //
      this._v8seq = null;
      if (reason === 'timeout-no-cm' || reason === 'timeout-no-ansam') {
        // A caller's tone already under way when V.8 gives up (a V.23 caller
        // starts its 390 Hz only once our answer tone ends) is heard out first.
        if (this._callerListen && this._callerListen.pending) {
          this._callerGraceEnd = this._callerListen.heard + this._callerListen.pending;
          log.info(`V.8 timed out (${reason}) with a caller's tone under way — listening on`);
          return;
        }
        this._callerListen = null;
        log.info(`V.8 timed out (${reason}) — entering V.25 legacy automode probe`);
        this._probeQueue = this._legacyProbes();
        this._advanceProbe();
      } else if (reason === 'no-deal') {
        // Nothing in common: a real modem clears down (NO CARRIER) rather than
        // start a modulation the far end has just declined.
        log.warn('V.8: no modulation in common — clearing down');
        this.emit('handshake-failed', { protocol: null, reason: 'no-deal' });
      } else {
        const fallback = this._prefs[this._prefs.length - 1];
        if (V8_REQUIRED.has(fallback)) return this._needsV8(fallback, reason);
        log.warn(`V.8 handshake failed (${reason}) — falling back to ${fallback}`);
        this._selectProtocol(fallback);
      }
    });

    this._v8seq.on('non-v8', () => {
      // Originate-side: heard plain ANS, peer isn't V.8-capable. Bail
      // out to legacy V.25 fallback. (We're not testing originate; this
      // is a stub.)
      this._v8seq = null;
      const offered = this._prefs.filter((p) => !V8_REQUIRED.has(p));
      if (!offered.length) return this._needsV8(this._prefs[this._prefs.length - 1], 'plain ANS');
      if (offered.length === 1) {
        log.info(`V.8: peer not V.8-capable — starting ${offered[0]}`);
        return this._selectProtocol(offered[0]);
      }
      // Automode: the answerer's signal after ANS names its modulation; nothing
      // by AUTOMODE_MS starts the lowest offered.
      log.info(`V.8: peer not V.8-capable — listening for its modulation among ${offered.join(',')}`);
      this._automode = new AutomodeListen(offered);
      this._state = HS_STATE.AUTOMODE;
    });

    this._v8seq.start();
  }

  /** V.34 and V.90 start only through V.8: without it, a modem held to one clears down. */
  _needsV8(protocol, why) {
    log.warn(`V.8 failed (${why}): ${protocol} cannot start without it — clearing down`);
    this.emit('handshake-failed', { protocol: null, reason: 'needs-v8' });
  }

  /**
   * What this modem is doing on the wire right now, for the UI. Read-only: it
   * reads state the handshake and the protocols already keep and sets none, so
   * it cannot disturb a procedure whose timing is load-sensitive — which is the
   * whole reason this is a poll rather than a callback wired into the step lists.
   *
   * Returns { phase, signal, protocol } or null when there is nothing to name.
   */
  describe() {
    const proto = this._protocolName || null;
    // Data mode is the handshake's own answer and outranks the protocol's, which
    // cannot tell a live QAM burst in Phase 3's tail from one carrying payload.
    if (this._state === HS_STATE.DATA) {
      // V.42 between the pump and CONNECT: its own stages, named as V.42 does.
      const v42 = this._ec && !this._ec.settled ? this._ec.stage() : null;
      // A retrain is the protocol's again until data crosses the line once more.
      if (!v42 && this._protocol && this._protocol.carrying === false && typeof this._protocol.describe === 'function') {
        const d = this._protocol.describe();
        return d && d.signal !== 'data' ? { ...d, protocol: proto } : null;
      }
      return { phase: 5, signal: v42 || 'data', protocol: proto };
    }
    if (this._state === HS_STATE.V8_NEGOTIATE && this._v8seq) {
      const d = this._v8seq.describe();
      return d ? { ...d, protocol: proto } : null;
    }
    if (this._state === HS_STATE.ANS_SEND) return { phase: 1, signal: 'ANS', protocol: proto };
    if (this._state === HS_STATE.AUTOMODE) return { phase: 1, signal: 'automode', protocol: proto };
    // A protocol that HAS a describe() owns the answer, including when the answer
    // is "nothing right now" — a gap between bursts is not a return to generic
    // training, and reporting one made the status flap data → training → data at
    // every burst boundary.
    if (this._protocol && typeof this._protocol.describe === 'function') {
      const d = this._protocol.describe();
      // A protocol's own `data` is not data mode until the handshake says so: V.42
      // and the carrier-detect gate still sit between, and their stages follow it.
      if (d && d.signal === 'data') return null;
      return d ? { ...d, protocol: proto } : null;
    }
    if (this._state === HS_STATE.TRAINING) return { phase: 3, signal: 'train', protocol: proto };
    if (this._state === HS_STATE.DATA) return { phase: 5, signal: 'data', protocol: proto };
    return null;
  }

  stop() {
    this._ec = null;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._cdPollTimer) { clearInterval(this._cdPollTimer); this._cdPollTimer = null; }
    this._cdGate = null; this._cdRun = 0;
    this._pendingForcedProtocol = null;
    this._state = HS_STATE.IDLE;
    if (this._protocol) {
      this._protocol.removeAllListeners();
      this._protocol = null;
    }
    if (this._v8seq) {
      this._v8seq.stop();
      this._v8seq.removeAllListeners();
      this._v8seq = null;
    }
  }

  // ─── Audio generation ────────────────────────────────────────────────────

  generateAudio(n) {
    const out = this._generate(n);
    // Received samples held until this transmit instant came go in now.
    const heard = this._clocks.sent(out);
    if (heard.length) this._receive(heard);
    return out;
  }

  _generate(n) {
    // Data mode: full delegation to protocol.
    if (this._state === HS_STATE.DATA && this._protocol) {
      const out = this._protocol.generateAudio(n);
      if (this._ec) this._ec.tick(n * 1000 / SR);      // V.42's timers run on the modem's own time
      return out;
    }

    // V.8 negotiation: delegate audio production to the sequencer. It
    // handles ANSam, post-ANSam silence, V.21 modulation, and 75 ms
    // post-CJ silence internally, sample-accurately. Some pre-V.8
    // silence may still be queued (the answerToneDelayMs ramp) — drain
    // that first if present.
    if (this._state === HS_STATE.V8_NEGOTIATE && this._v8seq) {
      // Whether the queue is EMPTY is the question, not whether what came
      // out of it was audible. The previous test scanned the drained block
      // for a non-zero sample and discarded it when it found none — which
      // _enqueueSilence's block never contains, so the off-hook gap could
      // not be emitted in this state at any duration. ANSam began at t = 0
      // however large answerToneDelayMs was set.
      if (this._audioQueue.length > 0) {
        const out = new Float32Array(n);
        const pos = this._drainQueueInto(out, n);
        // Queue ran dry mid-block: hand the rest to the sequencer so ANSam
        // starts on the sample the silence ends, not on the next block
        // boundary. Same shape as the ANS_SEND branch below.
        if (pos < n) out.set(this._v8seq.generateAudio(n - pos), pos);
        return out;
      }
      return this._v8seq.generateAudio(n);
    }

    // ANS_SEND state in FORCED protocol mode: drain queued samples
    // (initial silence + ANS + Te silence). When the queue empties,
    // immediately call _selectProtocol() and fill the remainder of
    // this audio block from the protocol's generator. This gives a
    // sample-accurate transition from Te silence → V.22 training
    // (no setTimeout, no event-loop jitter, no extra silence gap).
    if (this._state === HS_STATE.ANS_SEND && this._pendingForcedProtocol) {
      const out = new Float32Array(n);
      let pos = 0;
      while (pos < n && this._audioQueue.length > 0) {
        const item  = this._audioQueue[0];
        const avail = item.samples.length - item.pos;
        const take  = Math.min(avail, n - pos);
        out.set(item.samples.subarray(item.pos, item.pos + take), pos);
        item.pos += take;
        pos += take;
        if (item.pos >= item.samples.length) this._audioQueue.shift();
      }
      // Queue drained in the middle of this block: transition right now,
      // then fill remainder from the protocol's training audio.
      if (pos < n) {
        const forced = this._pendingForcedProtocol;
        this._pendingForcedProtocol = null;
        this._selectProtocol(forced);
        // _selectProtocol may have generated and queued a training burst from the
        // protocol's own modulator. The rest of this block comes from that queue
        // first, so samples play in the order they were made: generating live audio
        // here played it AHEAD of a burst generated before it, so the modulator's
        // phase jumped at both ends of the burst — 180° for Bell 103, which a far
        // FSK receiver reads as a space bit, a stray 0xFF on the line.
        if (this._protocol && this._protocol.generateAudio) {
          const rest = this._drainQueueOrGenerate(n - pos);
          out.set(rest, pos);
        }
      }
      return out;
    }

    // TRAINING state with a pre-queued training burst (V.21, etc.): drain
    // the queue first. If the queue runs dry before the training timer
    // fires — which happens when the scheduled timeout is slightly longer
    // than the queued audio, creating a silence gap — fall through to
    // generating live protocol audio (continued mark idle) so the far-
    // end modem's carrier detect stays locked. Without this, the 100 ms
    // of silence between queue drain and state transition drops CD and
    // the first few bits of data are lost while CD reacquires.
    if (this._state === HS_STATE.TRAINING && this._protocol &&
        this._protocol.generateAudio) {
      return this._drainQueueOrGenerate(n);
    }

    return this._drainQueue(n);
  }

  _drainQueueOrGenerate(n) {
    // Prefer queued audio; if queue doesn't cover the full block, fill
    // the remainder with live protocol audio (continued mark idle or
    // whatever the protocol is currently emitting).
    const out = new Float32Array(n);
    let pos = 0;
    while (pos < n && this._audioQueue.length > 0) {
      const item = this._audioQueue[0];
      const avail = item.samples.length - item.pos;
      const take  = Math.min(avail, n - pos);
      out.set(item.samples.subarray(item.pos, item.pos + take), pos);
      item.pos += take;
      pos += take;
      if (item.pos >= item.samples.length) this._audioQueue.shift();
    }
    if (pos < n) {
      const remaining = n - pos;
      const live = this._protocol.generateAudio(remaining);
      out.set(live.subarray(0, remaining), pos);
    }
    return out;
  }

  _drainQueue(n) {
    const out = new Float32Array(n);
    this._drainQueueInto(out, n);
    return out;
  }

  /** Fill `out[0..n)` from the queue; returns how many samples came from it.
   *  Split out of _drainQueue so a caller can tell "the queue supplied this
   *  whole block" from "the queue ran dry at sample k" — a distinction the
   *  V8_NEGOTIATE branch needs and cannot get by inspecting the samples,
   *  because queued silence and no queue at all produce identical zeros. */
  _drainQueueInto(out, n) {
    let pos = 0;
    while (pos < n && this._audioQueue.length > 0) {
      const item = this._audioQueue[0];
      const avail = item.samples.length - item.pos;
      const take  = Math.min(avail, n - pos);
      out.set(item.samples.subarray(item.pos, item.pos + take), pos);
      item.pos += take;
      pos += take;
      if (item.pos >= item.samples.length) this._audioQueue.shift();
    }
    return pos;
  }

  _enqueue(samples) {
    this._audioQueue.push({ samples, pos: 0 });
  }

  _enqueueSilence(durationMs) {
    const n = Math.round(SR * durationMs / 1000);
    this._enqueue(new Float32Array(n));
  }

  // ─── Receive audio ───────────────────────────────────────────────────────

  receiveAudio(samples) {
    const heard = this._clocks.received(samples);
    if (heard.length) this._receive(heard);
  }

  _receive(samples) {
    // Data mode: direct delegation.
    if (this._state === HS_STATE.DATA && this._protocol) {
      this._protocol.receiveAudio(samples);
      return;
    }
    // Training mode: also delegate so protocol's receiver can lock on
    // incoming carrier before we formally enter DATA state.
    if (this._state === HS_STATE.TRAINING && this._protocol) {
      this._protocol.receiveAudio(samples);
      // Circuit 109's response is timed from the far carrier's arrival at the
      // receive terminals (V.21 §8.2), so count it in received samples from
      // then, whatever our own training is doing; contention on the event loop
      // cannot stretch or shrink it.
      this._cdRun = this._hasCD() === true ? (this._cdRun || 0) + samples.length : 0;
      if (this._cdGate) this._cdGate();
      // FSK probe discriminator: while V.21 or Bell103 is running as a
      // probe, also tally goertzel energy at the OTHER protocol's mark
      // frequency. Used by the CD-stable polling logic to reject false
      // positives — a Bell103 1270 Hz mark leaks into V.21's 1180 Hz
      // space filter (and vice versa, V.21's 980 Hz mark leaks into
      // Bell103's 1070 Hz space filter). Without this rejection,
      // whichever probe runs first wins regardless of the actual
      // caller protocol.
      if (this._fskDiscriminator) this._fskDiscriminator.process(samples);
      return;
    }

    if (this._state === HS_STATE.AUTOMODE && this._automode) {
      const a = this._automode;
      const pick = a.process(samples) || (a.ms >= AUTOMODE_MS ? a.offered[a.offered.length - 1] : null);
      if (pick) { this._automode = null; log.info(`Automode: ${pick} (after ${Math.round(a.ms)} ms)`); this._selectProtocol(pick); }
      return;
    }
    // V.8 negotiation: delegate to the sequencer's RX path. The answerer also
    // listens for a caller without V.8, which sends no CM.
    const grace = this._callerGraceEnd != null;
    if (this._state === HS_STATE.V8_NEGOTIATE && (this._v8seq || grace)) {
      if (this._v8seq) this._v8seq.receiveAudio(samples);
      const L = this._callerListen;
      const pick = L && (this._v8seq || this._callerGraceEnd != null) && L.process(samples);
      if (pick) {
        log.info(`Caller without V.8: ${pick} (after ${Math.round(L.ms)} ms)`);
        this._v8seq = null; this._callerListen = null; this._callerGraceEnd = null;
        this._cameFromV8 = true;        // the answer tone has been sent: no second one
        this._selectProtocol(pick);
      } else if (grace && L.heard >= this._callerGraceEnd) {
        this._callerListen = null; this._callerGraceEnd = null;
        log.info('V.8 timed out — entering V.25 legacy automode probe');
        this._probeQueue = this._legacyProbes();
        this._advanceProbe();
      }
    }
  }

  // ─── Protocol selection and training ────────────────────────────────────

  /**
   * Advance to the next probe in `_probeQueue`. Called when a probe times
   * out without producing a stable carrier. Each probe instantiates a
   * fresh protocol instance, transmits the answer-side training signal,
   * and listens for the configured window. If all probes fail, emits
   * `handshake-failed` with reason `all-probes-failed`.
   *
   * Per V.25 legacy automode (and the implementation tip from the other
   * AI consult): every probe transition fully tears down the previous
   * protocol instance before starting the next. Otherwise the previous
   * demodulator could keep firing carrier-detect events from the new
   * probe's TX signal leaking into its passband, producing false
   * positives that lock us onto the wrong protocol.
   */
  /**
   * V.25 automode's probes, the answerer's training each in turn: V.22bis first
   * (highest rate, and its V.22 fallback), V.21, Bell 103, then V.23, whose caller
   * may stay silent until it hears our forward channel. Only what this modem
   * offers, unless it offers none of them.
   */
  _legacyProbes() {
    const all = [
      { protocol: 'V22bis',  listenMs: 5000 },
      { protocol: 'V21',     listenMs: 3000 },
      { protocol: 'Bell103', listenMs: 5000 },
      { protocol: 'V23',     listenMs: 3000 },
    ];
    const mine = all.filter((p) => (this._prefs || []).includes(p.protocol));
    return mine.length ? mine : all;
  }

  _advanceProbe() {
    // Tear down any previous probe's protocol instance completely.
    if (this._protocol) {
      this._protocol.removeAllListeners();
      this._protocol = null;
      this._protocolName = null;
    }
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._cdPollTimer) { clearInterval(this._cdPollTimer); this._cdPollTimer = null; }
    this._cdGate = null; this._cdRun = 0;
    this._fskDiscriminator = null;

    if (!this._probeQueue || this._probeQueue.length === 0) {
      log.warn('Legacy automode probe chain exhausted — no protocol matched');
      this._state = HS_STATE.FAILED;
      this.emit('handshake-failed', { protocol: null, reason: 'all-probes-failed' });
      return;
    }

    const probe = this._probeQueue.shift();
    log.info(`Legacy probe: trying ${probe.protocol} (${probe.listenMs}ms listen window)`);
    this._selectProtocol(probe.protocol, probe.listenMs);
  }

  _selectProtocol(name, listenWindowMs) {
    log.info(`Selecting protocol: ${name}`);
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }

    this._protocolName = name;
    this._protocol = PROTOCOLS[name]
      ? PROTOCOLS[name](this._role)
      : PROTOCOLS['V21'](this._role);

    // V.90's answer side emits its own ANSam-shaped tone when it is reached
    // without V.8 (a forced/legacy path). If a real V.8 exchange just ran, the
    // ANSam has already been heard and a second tone would collide with the
    // peer's startup, so tell the protocol which it was.
    if (typeof this._protocol.setV8Complete === 'function') {
      this._protocol.setV8Complete(!!this._cameFromV8);
    }
    if (this._leadSilenceMs && typeof this._protocol.setLeadSilence === 'function') {
      this._protocol.setLeadSilence(this._leadSilenceMs);
    }
    this._leadSilenceMs = 0;

    // The clocks are re-based on the protocol's own sample counts.
    this._clocks.rebase();
    this._cdGate = null; this._cdRun = 0;   // a new protocol's carrier detect starts from nothing
    this._ec = null;                          // and its error control, if any, from nothing

    // Only once the handshake says we are in data mode. A demodulator framing a
    // byte out of a carrier coming up is not carrying payload — it saw the onset
    // as a start bit and eight marks after it, which is 0xFF — and forwarding it
    // puts a junk character on the terminal before the session starts. This was
    // latent while every FSK connect took 700 ms and there was barely a window;
    // Bell 103's answer tone and its second of mark idle opened one, and two
    // 0xFFs came through it.
    this._protocol.on('data', (buf) => this._protocolData(buf));
    this._watchRetrain(this._protocol);
    this._watchFallback(this._protocol);

    this._state = HS_STATE.TRAINING;

    // V.22bis and V.22 drive their own handshake sequence — completion
    // is event-driven via the 'ready' event, not a fixed timer. During
    // the handshake phase, their generateAudio() emits spec-defined
    // training signals on its own. We just keep pulling audio until
    // the protocol fires 'ready'.
    // V.29, like V.22/V.22bis, is event-driven: it transmits its training
    // preamble continuously and fires 'ready' the instant it acquires the
    // peer's carrier (i.e. "connected" == "acquired"), rather than using the
    // fixed-training-burst + wall-clock CD gate below.
    if (name === 'V22bis' || name === 'V22' || name === 'V29' || name === 'V32' || name === 'V32bis' || name === 'V34' || name === 'V90') {
      log.debug(`${name} start-up — waiting for sequencer ready`);
      // V.22 and V.22bis now have a LISTEN phase between their TX training
      // sequence and declaring themselves "connected". They fire a
      // 'listening' event when they enter that phase and a 'remote-detected'
      // event if they see sustained RX energy from the other modem. Log
      // both so we can diagnose whether the far end is actually responding.
      if (this._protocol.on) {
        this._protocol.on('listening', () => {
          // Informational — the protocol module is accepting audio and
          // its TX generator is producing training signals. The module
          // keeps transmitting training until either the remote peer
          // responds (TRAINING_SUCCEEDED) or the listen window expires.
          log.info(`${name} sequencer running — listening for remote carrier`);
        });
        this._protocol.on('remote-detected', info => {
          log.info(`${name} remote carrier detected (rx RMS=${info.rms.toFixed(3)})`);
        });
      }
      this._protocol.once('ready', info => {
        // If the protocol supports remote detection and no remote carrier
        // was seen during the listen window, the handshake has FAILED.
        // Declaring "connected" and entering data mode in that case just
        // produces garbage — the real modem isn't on the other end of the
        // wire (or hasn't engaged), so any bytes we transmit go nowhere
        // and any bytes we "receive" are decoded noise.
        if (info.remoteDetected === false) {
          log.warn(`${name} handshake FAILED — no remote carrier detected during listen window`);
          this._handleProtocolFailure(name, 'no-remote-carrier');
          return;
        }

        this._state = HS_STATE.DATA;
        const tag = info.remoteDetected === true ? ' (remote detected)' : '';
        log.info(`Handshake complete — ${name} @ ${info.bps} bps${tag}`);
        // A successful connection clears the probe chain — we're done
        // probing.
        this._probeQueue = null;
        this._dataUp({
          protocol: name,
          bps:      info.bps,
          instance: this._protocol,
        });
      });
      return;
    }

    // Other protocols: fixed training duration from config.
    const trainMs = cfg.trainingDurationMs[name] || 600;
    log.debug(`Training for ${trainMs}ms`);

    const trainSamples = Math.round(SR * trainMs / 1000);
    if (trainSamples > 0) {
      const trainAudio = this._protocol.generateAudio
        ? this._protocol.generateAudio(trainSamples)
        : new Float32Array(trainSamples);
      this._enqueue(trainAudio);
    }

    // FSK probe discriminator: when V.21 or Bell103 is running as a
    // PROBE (i.e. we entered via the legacy automode chain after V.8
    // failed), install a running Goertzel discriminator that watches
    // the OTHER FSK protocol's primary frequency. The CD-stable
    // polling below will reject CD as false-positive if the
    // cross-protocol energy exceeds the in-band energy. Necessary
    // because biquad bandpass filters at the demod class's chosen Q
    // (=15) have ~80 Hz bandwidth, wide enough for each protocol's
    // caller-mark to leak into the other protocol's demodulator's CD
    // logic — without this, whichever probe runs first wins
    // regardless of the actual caller protocol.
    //
    // Only install when this is a probe in a legacy chain on the
    // answer side. The frequencies tracked are CALLER mark
    // frequencies (originate-side TX), which is what the answer-side
    // demodulator listens for. Originate-side or post-V.8 V.21 paths
    // don't need this — they're in known-good states.
    this._fskDiscriminator = null;
    const isAnswerSideProbe = (this._role === 'answer') &&
                              (this._probeQueue !== null && this._probeQueue !== undefined);
    if (isAnswerSideProbe) {
      if (name === 'V21') {
        // V.21 caller mark = 980 Hz. Cross-check: Bell103 caller mark
        // = 1270 Hz.
        this._fskDiscriminator = new FskDiscriminator(980, 1270);
      } else if (name === 'Bell103') {
        // Bell103 caller mark = 1270 Hz. Cross-check: V.21 caller
        // mark = 980 Hz.
        this._fskDiscriminator = new FskDiscriminator(1270, 980);
      } else if (name === 'V23') {
        this._fskDiscriminator = new FskDiscriminator(390, 980);   // the backward channel's mark
      }
    }

    // After the training burst, verify the remote end is actually there
    // and sending a stable carrier before declaring "connected".
    //
    // Previously we just waited trainMs+100ms and emitted 'connected'
    // unconditionally. That produced false positives in V.8-fallback:
    // after 15 s of failed V.8 negotiation there's often residual
    // noise / partial carrier on the line, our new V.21 demod might
    // briefly trip CD on it, and we'd declare success and enter DATA
    // mode to decode garbage.
    //
    // A stable-CD check is a simple but effective filter: a real V.21
    // peer in mark-idle (or sending data) holds CD continuously. Noise
    // or residual junk doesn't sustain it. If we require CD to stay
    // true for cdStableMs, we rule out brief noise trips without
    // rejecting real mark-idle (which emits no bytes but has CD
    // locked).
    //
    // If we don't see stable CD within listenWindowMs, emit
    // 'handshake-failed' so the upper layer can hang up / retry
    // rather than enter DATA mode on a phantom connection.
    const trainEndMs     = trainMs + 100;
    // Listen window: parameterized so the legacy automode probe chain
    // can specify per-protocol windows (e.g. 3000 ms for V.21 because
    // FSK lock is near-instant; 5000 ms for Bell103 to give vintage
    // hardware extra settling margin).
    // cdStableMs is circuit 109's OFF-to-ON time: 300–700 ms on the switched
    // network (V.21 Table 2), counted in received samples so the transport's
    // bursts cannot move it. SynthLink runs it as a real modem would, on any
    // transport.
    const finalListenWindowMs = listenWindowMs != null ? listenWindowMs
                              : (cfg.listenWindowMs != null ? cfg.listenWindowMs : 5000);
    const cdStableMs     = (cfg.cdStableMs != null ? cfg.cdStableMs : 500);
    const pollIntervalMs = 50;

    this._timer = setTimeout(() => {
      const pollStart = Date.now();

      const hasCD = () => this._hasCD();

      // Protocols that run their own start-up to data (V.32, V.32bis, V.34,
      // V.90 and others with no carrierDetected) connect at train-end; their own
      // procedure is the gate. cfg.skipCdVerification forces that path for
      // every protocol; SynthLink does not set it.
      if (hasCD() === null || cfg.skipCdVerification) {
        const connect = () => {
          this._state = HS_STATE.DATA;
          log.info(`Handshake complete — ${name} @ ${this._protocol.bps || '?'} bps (CD verification skipped)`);
          this._probeQueue = null;
          this._dataUp({
            protocol: name,
            bps:      this._protocol.bps || 0,
            instance: this._protocol,
          });
        };
        // A protocol that can tell the far end's idle line from something that
        // merely has energy in band (V.21: mark, not an answer tone) says so, and
        // the link is not called up before it. On expiry the old permissive path
        // connects anyway, so a far end this cannot read is no worse off.
        if (this._protocol && this._protocol.farEndIdle === false) {
          this._cdPollTimer = setInterval(() => {
            if (this._protocol.farEndIdle || Date.now() - pollStart >= finalListenWindowMs) {
              clearInterval(this._cdPollTimer);
              this._cdPollTimer = null;
              connect();
            }
          }, pollIntervalMs);
          return;
        }
        connect();
        return;
      }

      log.debug(`${name} TX training complete — waiting for stable remote carrier (≥${cdStableMs}ms CD within ${finalListenWindowMs}ms window)`);

      const cdStableSamples = Math.round(cdStableMs * SR / 1000);
      const up = () => {
        this._cdGate = null;
        if (this._cdPollTimer) { clearInterval(this._cdPollTimer); this._cdPollTimer = null; }
        this._state = HS_STATE.DATA;
        log.info(`Handshake complete — ${name} @ ${this._protocol.bps || '?'} bps (CD held ${Math.round((this._cdRun || 0) * 1000 / SR)} ms)`);
        this._probeQueue = null;
        this._dataUp({
          protocol: name,
          bps:      this._protocol.bps || 0,
          instance: this._protocol,
        });
      };
      // Our training is over; the link comes up once the far carrier has held for
      // cdStableMs of received audio, which may already be true.
      this._cdGate = () => { if ((this._cdRun || 0) >= cdStableSamples) up(); };
      this._cdGate();
      if (this._state === HS_STATE.DATA) return;

      // The deadline is a timer, as a modem's is.
      this._cdPollTimer = setInterval(() => {
        if (Date.now() - pollStart >= finalListenWindowMs) {
          clearInterval(this._cdPollTimer);
          this._cdPollTimer = null;
          this._cdGate = null;
          log.warn(`${name} handshake FAILED — no stable remote carrier within ${finalListenWindowMs}ms (CD last held ${Math.round((this._cdRun || 0) * 1000 / SR)}ms, need ${cdStableMs}ms)`);
          this._handleProtocolFailure(name, 'no-stable-carrier');
        }
      }, pollIntervalMs);
    }, trainEndMs);
  }

  /**
   * A single probe (or forced protocol) failed to lock. If we are in the
   * middle of a legacy automode probe chain, advance to the next probe;
   * otherwise emit `handshake-failed` upward.
   */
  /** Circuit 109 as this end sees it: true, false, or null for a protocol with none. */
  _hasCD() {
    if (this._protocol && typeof this._protocol.carrierDetected !== 'undefined') {
      if (!this._protocol.carrierDetected) return false;
      // Energy in band is not the far end's idle line: see farEndIdle in _selectProtocol.
      if (this._protocol.farEndIdle === false) return false;
      // FSK discriminator — if installed, also require that the in-band
      // energy dominates the cross-protocol energy.
      if (this._fskDiscriminator && !this._fskDiscriminator.isInBand()) return false;
      return true;
    }
    return null;
  }

  _handleProtocolFailure(protocolName, reason) {
    if (this._probeQueue && this._probeQueue.length > 0) {
      log.info(`${protocolName} probe failed (${reason}) — advancing to next probe`);
      this._advanceProbe();
      return;
    }
    if (this._probeQueue && this._probeQueue.length === 0) {
      // We were in a probe chain and just exhausted it.
      log.warn(`${protocolName} probe failed (${reason}) — chain exhausted`);
      this._state = HS_STATE.FAILED;
      this.emit('handshake-failed', { protocol: protocolName, reason: 'all-probes-failed' });
      return;
    }
    // Not in a probe chain — single forced/V.8-handed-off protocol failure.
    this._state = HS_STATE.IDLE;
    this.emit('handshake-failed', { protocol: protocolName, reason });
  }

  /** A protocol's received bytes, once the handshake is in data mode. */
  _protocolData(buf) {
    if (this._state !== HS_STATE.DATA) return;
    // Characters a protocol held from before its own data phase, once V.42
    // owns the stream: its bits, as they were framed, in order ahead of the rest.
    if (this._ec) { this._ec.heard(buf); return; }
    this.emit('data', buf);
  }

  /**
   * A protocol whose factory carries `freshForRetrain` (V.90) retrains on a new
   * instance: its start-up holds too much of the call to wind back in place. The
   * new one continues the call (resumeFrom), takes both clocks from here, and V.42
   * carries on over it.
   */
  _watchRetrain(p) {
    const make = PROTOCOLS[this._protocolName];
    if (!make || !make.freshForRetrain) return;
    p.on('retrain', (e) => {
      // In data mode, or in a start-up the far end has begun to retrain (§9.5,
      // from Phase 3 on): the fresh instance's own 'ready' then completes it.
      const training = this._state === HS_STATE.TRAINING;
      if (this._protocol !== p || !(this._state === HS_STATE.DATA || training)) return;
      log.info(`${this._protocolName} retrain (${e && e.why}) — on a fresh instance`);
      const fresh = make(this._role);
      if (typeof fresh.setV8Complete === 'function') fresh.setV8Complete(true);
      fresh.resumeFrom(p);
      p.removeAllListeners();
      this._protocol = fresh;
      this._clocks.rebase();
      fresh.on('data', (buf) => this._protocolData(buf));
      fresh.on('ready', (info) => log.info(`${this._protocolName} retrained @ ${info.bps} bps`));
      if (training) {
        fresh.once('ready', (info) => {
          if (this._protocol !== fresh || this._state !== HS_STATE.TRAINING) return;
          this._state = HS_STATE.DATA;
          this._probeQueue = null;
          log.info(`Handshake complete — ${this._protocolName} @ ${info.bps} bps (after a start-up retrain)`);
          this._dataUp({ protocol: this._protocolName, bps: info.bps, instance: fresh });
        });
      }
      this._watchRetrain(fresh);
      this._watchFallback(fresh);
      if (this._ec) this._ec.relink(fresh);
    });
  }

  /**
   * §9.2.1.1.8/V.90: the analogue modem asked for V.34 in INFO1a, and the digital
   * modem's V.34 instance carries the call on from Phase 3 in the same sample frame.
   */
  _watchFallback(p) {
    p.on('fallback', ({ to, instance }) => {
      if (this._protocol !== p) return;
      const training = this._state === HS_STATE.TRAINING;
      log.info(`${this._protocolName} → ${to}: the far end asked for it in INFO1a`);
      p.removeAllListeners();
      instance.removeAllListeners();
      this._protocol = instance;
      this._protocolName = to;
      instance.on('data', (buf) => this._protocolData(buf));
      instance.on('ready', (info) => {
        if (this._protocol !== instance) return;
        if (this._state !== HS_STATE.TRAINING) { log.info(`${to} retrained @ ${info.bps} bps`); return; }
        this._state = HS_STATE.DATA;
        this._probeQueue = null;
        log.info(`Handshake complete — ${to} @ ${info.bps} bps (fallen back from V90)`);
        this._dataUp({ protocol: to, bps: info.bps, instance });
      });
      if (!training && this._ec) this._ec.relink(instance);
    });
  }

  // ─── Data mode passthrough ──────────────────────────────────────────────

  /**
   * The data pump is up. Where it can carry a synchronous bit stream (setBitLink)
   * and error control is on, V.42 runs over it first, as a real modem's does, and
   * the link is reported up once that has settled, with what was negotiated.
   */
  _dataUp(info) {
    const ecfg = this._ecfg || cfg.errorControl || {};
    const p = this._protocol;
    if (ecfg.enabled === false || !p || typeof p.setBitLink !== 'function') {
      this.emit('connected', { ...info, errorControl: 'NONE', compression: null });
      return;
    }
    // §6.3.1/V.22: the calling modem's data mode begins 765 ms after it hears our
    // SB1, a round trip and its own detection after ours. Its ODP reached us 0.5 s
    // into T400 on a LAN and lost it over 60 ms of jitter and a dropped packet.
    const farLateMs = this._role === 'answer' && V22_FAMILY.has(info.protocol) ? V22_FAR_LATE_MS : 0;
    const ec = new ErrorControl({ role: this._role, protocol: p, bps: info.bps, compression: ecfg.compression || 'both',
      declaredLapm: !!this._v8Lapm, farLateMs, roundTripMs: p.roundTripMs || 0 });
    this._ec = ec;
    // A retrain or renegotiation while V.42 settles moves the rate CONNECT reports.
    let now = info;
    const moved = (e) => { if (e && e.bps) now = { ...now, bps: e.bps }; };
    p.on('retrained', moved);
    ec.on('data', (buf) => this.emit('data', buf));
    ec.on('settled', (r) => {
      p.removeListener('retrained', moved);
      log.info(`Error control: ${r.errorControl}${r.compression ? ` / ${r.compression}` : ''}`);
      this.emit('connected', { ...now, errorControl: r.errorControl, compression: r.compression });
    });
  }

  write(data) {
    if (this._ec) this._ec.write(data);
    else if (this._protocol) this._protocol.write(data);
  }

  /**
   * Payload bytes the live protocol still has to send. The transport is fed by
   * a socket that can outrun any carrier here by five orders of magnitude, so
   * this is what it pauses that socket on; without it the queue is the only
   * record of the difference and it grows until the array cannot.
   * Zero before a protocol exists, which is also when nothing is being written.
   */
  get txPending() {
    if (this._ec) return this._ec.txPending;
    const p = this._protocol;
    return p && typeof p.txPending === 'number' ? p.txPending : 0;
  }

  get state()    { return this._state; }
  get protocol() { return this._protocolName; }
  get isData()   { return this._state === HS_STATE.DATA; }
}

module.exports = { HandshakeEngine, PROTOCOLS, FskDiscriminator };
