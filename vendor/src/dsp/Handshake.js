'use strict';

/**
 * Handshake engine: call connect to data mode. With V.8 enabled, V8Sequencer
 * runs Phase 1 (ANSam, CI/CM/JM/CJ, post-CJ silence; V.8 §8) and the agreed
 * protocol's training follows. Without it: a forced protocol, after V.25's
 * silence and plain ANS where the protocol does not send its own; or, when
 * V.8 fails with no CM heard, V.25 automode's probes in turn.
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
// Reachable by name; what V.8 advertises is protocolPreference / v8ModulationModes.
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
// V.8 is one meta-state here (V8Sequencer has its own); ANS_SEND is the forced
// path's answer tone.

const HS_STATE = {
  IDLE:          'IDLE',
  ANS_SEND:      'ANS_SEND',     // Forced-protocol path: emitting plain ANS
  V8_NEGOTIATE:  'V8_NEGOTIATE', // Delegating audio TX/RX to V8Sequencer
  TRAINING:      'TRAINING',     // Protocol-specific training
  AUTOMODE:      'AUTOMODE',     // Calling, after plain ANS: listening for the answerer's modulation
  DATA:          'DATA',
  FAILED:        'FAILED',
};

// ─── FSK probe discriminator ───────────────────────────────────────────────
// The FSK demodulators' bandpasses (Q=15, ~80 Hz) let V.21's and Bell 103's
// caller marks (980 / 1270 Hz) trip each other's carrier detect, so whichever
// probe ran first won. Two narrow Goertzels, in-band against cross-band mark;
// isInBand() needs 1.5× with a small floor.
class FskDiscriminator {
  constructor(inBandHz, crossBandHz) {
    this._inHz    = inBandHz;
    this._crossHz = crossBandHz;
    this._inE    = 0;
    this._crossE = 0;
    // ~100 ms time constant over 20-25 ms blocks: inside the 500 ms CD window.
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
    // Forced path: generateAudio() switches to this protocol the sample the queue
    // runs dry.
    this._pendingForcedProtocol = null;

    // Created in start() when V.8 is on; emits 'result' / 'failed' / 'non-v8'.
    this._v8seq = null;

    // For originate: restrict what we advertise in CM (useful for testing).
    if (cfg.advertiseProtocol && this._role === 'originate') {
      this._advertise = [cfg.advertiseProtocol];
    }
  }

  // ─── Start / stop ────────────────────────────────────────────────────────

  /**
   * @param {object} [opts]
   * @param {boolean} [opts.skipV8=false] straight to V.25 automode's probes, for
   *     a caller that has already heard an answer tone; implies skipAnsam.
   * @param {boolean} [opts.skipAnsam=false] only meaningful with skipV8.
   * With neither: forced protocol, else V.8, else V.25 fallback.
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

    if (opts.skipV8) {
      log.info('Skipping V.8 / ANSam — entering V.25 legacy automode probe directly');
      this._probeQueue = this._legacyProbes();
      this._advanceProbe();
      return;
    }

    // V.29 has no V.8 and no answer tone: both roles send the training preamble
    // and acquire each other. An ANS would trip the peer's energy-onset
    // acquisition.
    const wantV29 =
      (this._forced === 'V29') ||
      ((cfg.v8ModulationModes && cfg.v8ModulationModes[0] === 'V29')) ||
      ((cfg.protocolPreference && cfg.protocolPreference[0] === 'V29'));
    if (wantV29) {
      log.info('V.29 selected — bypassing V.8 / ANS, starting symmetric preamble');
      this._selectProtocol('V29');
      return;
    }

    // V.8 has no modulation bit for Bell 103 (Table 2/V.8), so a V.8 attempt can
    // only fail and fall back: ~2.8 s lost and the two ends reaching data seconds
    // apart. Both roles go straight to it, the answerer idling its 2225 Hz mark.
    // Not the forced path either: its V.25 silence and ANS outlast a caller that
    // is in data at 0.70 s.
    const wantBell103 =
      (this._forced === 'Bell103') ||
      ((cfg.v8ModulationModes && cfg.v8ModulationModes[0] === 'Bell103')) ||
      ((cfg.protocolPreference && cfg.protocolPreference[0] === 'Bell103'));
    if (wantBell103) {
      // Paced on tools/datasource/bell103-capture.wav: 2.51 s of 2100 Hz, then
      // 1.00 s of mark idle (trainingDurationMs.Bell103) before data. Both roles
      // count the same constants, so they reach data together; Bell 103 has no
      // negotiation to gate on. Circuit 109's time then holds the link.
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

    // V.32 and V.32bis without V.8 send their own V.25 answer tone and train
    // themselves: both roles go straight to them. With V.8 they, V.34 and V.90
    // (whose Phase 1 is V.8: modn0 b5) go through the exchange below, and
    // setV8Complete() drops their own tone.

    if (this._forced && OWN_ANSWER_TONE.has(this._forced)) {
      log.info(`Protocol forced to ${this._forced} — bypassing V.8; its own answer tone`);
      this._selectProtocol(this._forced);
      return;
    }

    if (this._forced) {
      log.info(`Protocol forced to ${this._forced} — bypassing V.8`);
      // A far modem waits for an answer tone before any training, V.21's too.
      if (this._role === 'answer') {
        // V.25 §3.1's ≥ 1800 ms initial silence: a modem still in its off-hook
        // transient misses the tone.
        const initialDelay = Math.max(cfg.answerToneDelayMs || 0, 1800);

        // Te after ANS: ~150 ms for V.22/V.22bis, as spandsp-era captures showed
        // works (Figure 4/V.22); TE_MS for V.21.
        const teMs = (this._forced === 'V22' || this._forced === 'V22bis')
          ? 150
          : TE_MS;

        // Plain ANS, not ANSam: a V.8 caller that hears the 15 Hz AM sends CM
        // and waits for a JM the forced path never sends.
        log.info(`Initial silence (${initialDelay} ms) + plain ANS (${cfg.answerToneDurationMs} ms) + Te silence (${teMs} ms) before ${this._forced} training`);
        this._enqueueSilence(initialDelay);
        this._enqueue(generateTone(ANS_FREQ, cfg.answerToneDurationMs, SR, 0.15));
        this._enqueueSilence(teMs);
        this._state = HS_STATE.ANS_SEND;
        // Switched at the sample the queue empties, not by setTimeout, whose
        // jitter lengthens Te past V.22's 75 ± 20 ms.
        this._pendingForcedProtocol = this._forced;
      } else {
        this._selectProtocol(this._forced);
      }
      return;
    }

    // The answerer's off-hook silence before ANSam, queued so it is sample-
    // accurate like V8Sequencer's timing.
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
        preference:  this._prefs.length ? this._prefs : undefined,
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
      // timeout-no-cm: the caller does not do V.8 and took ANSam as an answer
      // tone; probe V.25 automode's protocols. Past CM (no-cj, no-jm, no-deal):
      // a V.8 caller that did not match; straight to the last preference.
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
   * What this modem is doing on the wire, for the UI: { phase, signal,
   * protocol } or null. A poll that only reads, so it cannot disturb
   * load-sensitive timing.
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
    // A protocol with describe() owns the answer, "nothing" included: a gap
    // between bursts is not training, and saying so made the status flap.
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

    // V8Sequencer makes V.8's audio; any queued off-hook silence goes first.
    if (this._state === HS_STATE.V8_NEGOTIATE && this._v8seq) {
      // Whether the queue is empty, not whether the block was audible: queued
      // silence is all zeros, and testing for a non-zero sample dropped it.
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

    // Forced path: drain silence + ANS + Te, then switch to the protocol at the
    // sample the queue empties.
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
        // A training burst _selectProtocol queued plays first, in the order it
        // was made; live audio ahead of it jumped the modulator's phase (180° in
        // Bell 103: a space bit, a stray 0xFF).
        if (this._protocol && this._protocol.generateAudio) {
          const rest = this._drainQueueOrGenerate(n - pos);
          out.set(rest, pos);
        }
      }
      return out;
    }

    // A queued training burst first; if it runs dry before the training timer,
    // live protocol audio (mark idle) keeps the far end's carrier detect up.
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

  /** Fill out[0..n) from the queue; returns how many samples came from it,
   *  which V8_NEGOTIATE needs: queued silence and no queue look the same. */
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
      // The discriminator's cross-band tally while an FSK probe runs.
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

  /**
   * Next probe in _probeQueue, the previous instance torn down first (its
   * demodulator would read the new probe's transmit as carrier); none left
   * emits handshake-failed 'all-probes-failed'.
   */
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

    // Whether a real V.8 exchange ran, so V.90 does not send its own ANSam
    // after the one already heard.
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

    // Only in data mode: a demodulator framing a carrier's onset reads a start
    // bit and eight marks, 0xFF, which would reach the terminal.
    this._protocol.on('data', (buf) => this._protocolData(buf));
    this._watchRetrain(this._protocol);
    this._watchFallback(this._protocol);

    this._state = HS_STATE.TRAINING;

    // These run their own start-up and fire 'ready' when done; no fixed timer.
    if (name === 'V22bis' || name === 'V22' || name === 'V29' || name === 'V32' || name === 'V32bis' || name === 'V34' || name === 'V90') {
      log.debug(`${name} start-up — waiting for sequencer ready`);
      // 'listening' and 'remote-detected', logged to show whether the far end
      // responds.
      if (this._protocol.on) {
        this._protocol.on('listening', () => {
          log.info(`${name} sequencer running — listening for remote carrier`);
        });
        this._protocol.on('remote-detected', info => {
          log.info(`${name} remote carrier detected (rx RMS=${info.rms.toFixed(3)})`);
        });
      }
      this._protocol.once('ready', info => {
        // No far end heard in the listen window: fail, not connect on noise.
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

    // Answerer's legacy chain only: discriminate the caller marks (see
    // FskDiscriminator).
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

    // After the burst, a stable carrier before 'connected': residue after a
    // failed V.8 tripped a fresh V.21 demodulator's CD for a moment. No stable
    // CD within the listen window is 'handshake-failed'.
    const trainEndMs     = trainMs + 100;
    // listenWindowMs is per probe (V.21 3000 ms, Bell 103 5000). cdStableMs is
    // circuit 109's OFF-to-ON, 300-700 ms (V.21 Table 2), counted in received
    // samples so transport bursts cannot move it.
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

  /** A probe or forced protocol failed: next probe, or handshake-failed. */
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

  /** Start V.42's release (8.7.2) if a link is up; true if one was started. */
  release() { return !!(this._ec && this._ec.release()); }
  get released() { return !this._ec || this._ec.released; }
  get farReleased() { return !!(this._ec && this._ec.farReleased); }

  write(data) {
    if (this._ec) this._ec.write(data);
    else if (this._protocol) this._protocol.write(data);
  }

  /**
   * Payload bytes the live protocol still has to send, which the transport
   * pauses its socket on. Zero before a protocol exists.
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
