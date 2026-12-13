'use strict';

/**
 * Top-level DSP coordinator between the audio transport and the protocols: drives
 * the handshake, emits 'data' and 'audioOut', takes write(buf), detects hangup.
 * TX is a wall-clock catch-up loop, generating each tick exactly what real time
 * says is due: a plain 20 ms setInterval (on Windows, 15.6 ms resolution) ran at
 * 65-75% of real time and broke V.21's bit timing.
 */

const { EventEmitter }    = require('events');
const config              = require('../../config');
const { makeLogger }      = require('../logger');
const { rms }             = require('./Primitives');
const { HandshakeEngine } = require('./Handshake');
const { TwoWireLine }     = require('./TwoWire');

const log  = makeLogger('ModemDSP');
const cfg  = config.modem;          // shared keys (role, captureAudio, …)
const ncfg = config.modem.native;   // native-only keys (silenceThreshold, …)
const rcfg = config.rtp;

const SR          = rcfg.sampleRate;          // 8000
const BLOCK       = rcfg.packetIntervalMs * SR / 1000; // 160 samples at 20ms/8kHz
// How long a hangup waits for the UA to its DISC, in our own audio time.
const RELEASE_MS  = 2000;
const SAMPLES_PER_MS = SR / 1000;

class ModemDSP extends EventEmitter {

  constructor(role) {
    super();
    this._role        = role || cfg.role;
    this._handshake   = new HandshakeEngine(this._role);
    // The line, if any, is here at the modem's edge and not in it: 2-wire mode's
    // echo and loss (TwoWire.js). The modem (Handshake down) is the same on any
    // transport and to any far end; only what reaches it changes.
    this._line = ncfg.twoWire && ncfg.twoWire.enabled ? new TwoWireLine(ncfg.twoWire) : null;
    this._connected   = false;
    this._silentPkts  = 0;
    this._cdOff       = 0;
    this._lost        = false;
    this._txTimer     = null;
    this._started     = false;
    this._rxBuf       = [];   // overflow buffer for received audio

    // Wall-clock TX pacing.
    this._txStartMs       = 0;
    this._txSamplesEmitted = 0;

    // Wire up events
    this._handshake.on('connected', info => {
      this._connected = true;
      log.info(`Modem connected: ${info.protocol} @ ${info.bps} bps`);
      this.emit('connected', info);
    });

    this._handshake.on('data', buf => {
      if (config.logging.logModemData) {
        log.trace(`Modem data RX: ${buf.toString('hex')}`);
      }
      this.emit('data', buf);
    });
  }

  // ─── Start / stop ────────────────────────────────────────────────────────────

  /**
   * @param {object} [opts] passed to HandshakeEngine.start (skipV8, skipAnsam).
   */
  start(opts) {
    if (this._started) return;
    this._started = true;
    log.debug(`ModemDSP starting (${this._role})${opts && opts.skipV8 ? ' [skipV8]' : ''}`);
    this._handshake.start(opts);

    // Wall-clock-paced TX. Tick more frequently than packetIntervalMs
    // (here: every 5ms) and generate only as much audio as wall-clock
    // has advanced, in BLOCK-sized chunks. This keeps long-term
    // throughput locked to real-time even if timer firing is jittery.
    this._txStartMs = Date.now();
    this._txSamplesEmitted = 0;
    // opts.txClock 'external': no timer; the transport calls clockTx() with
    // the samples its clock has advanced. A modem on a digital network is
    // clocked by the network, and its sample clock is then the far end's: a
    // SIP gateway's RTP stream is one (tools/sip). The default is this host's.
    this._txCredit = 0;
    if (opts && opts.txClock === 'external') return;
    this._txTimer = setInterval(() => this._txTick(), 5);
  }

  /**
   * External TX clock: the transport's clock has advanced by n samples, so
   * that much audio is due. Emitted in whole blocks, the remainder carried.
   * @param {number} n
   */
  clockTx(n) {
    if (!this._started) return;
    this._txCredit += n;
    while (this._txCredit >= BLOCK) { this._txCredit -= BLOCK; this._emitBlock(); }
    this._reportPhase();
  }

  _emitBlock() {
    const audio = this._handshake.generateAudio(BLOCK);
    this.emit('audioOut', audio);
    if (this._line) { const heard = this._line.sent(audio); if (heard.length) this._handshake.receiveAudio(heard); }
    this._txSamplesEmitted += BLOCK;
    const r = this._releasing;
    // After this block's caller has finished with us: `done` usually stops the modem.
    if (r && ((r.left -= BLOCK) <= 0 || this._handshake.released)) { this._releasing = null; Promise.resolve().then(r.done); }
  }

  /**
   * Hang up as a modem's ATH does: a V.42 link is released first (8.7.2), the far
   * end's UA awaited for up to RELEASE_MS of our own audio; then `done`. The caller
   * still stops the modem; the audio has to keep flowing until `done`. True if a
   * release was started.
   */
  hangup(done) {
    if (this._releasing) return true;
    if (!this._started || this._lost || !this._handshake.release()) { done(); return false; }
    this._releasing = { done, left: Math.round(RELEASE_MS * SR / 1000) };
    return true;
  }

  stop() {
    this._started = false;
    if (this._txTimer) { clearInterval(this._txTimer); this._txTimer = null; }
    this._handshake.stop();
  }

  // ─── TX path ─────────────────────────────────────────────────────────────────

  _txTick() {
    // Compute how many samples should have been emitted by now based on
    // wall-clock time since start. If we're behind, emit one or more
    // BLOCK-sized packets to catch up. If we're ahead, do nothing.
    const elapsedMs     = Date.now() - this._txStartMs;
    const targetSamples = Math.floor(elapsedMs * SAMPLES_PER_MS);
    const deficit       = targetSamples - this._txSamplesEmitted;
    if (deficit <= 0) return;

    // Emit in whole BLOCK units (160 samples = 20 ms). Rate-cap to
    // 3 blocks per tick to avoid flooding if the event loop was severely
    // backed up — that way we eventually catch up but don't burst.
    let blocks = Math.min(3, Math.floor(deficit / BLOCK));
    if (blocks === 0 && this._txSamplesEmitted === 0) blocks = 1;  // first tick always emits
    for (let i = 0; i < blocks; i++) this._emitBlock();
    this._reportPhase();
  }

  /**
   * A `phase` event when the signal on the wire changes, polled per block after
   * generateAudio so it cannot lengthen V.34 Phase 2's load-sensitive path; 20 ms
   * resolution.
   */
  _reportPhase() {
    let d = null;
    try { d = this._handshake.describe(); } catch (_) { return; }
    // Nothing to name is not a state: a gap between bursts holds the last signal
    // rather than clearing it, so the status line never blanks mid-handshake.
    if (!d) return;
    const key = `${d.protocol}|${d.phase}|${d.signal}`;
    if (key === this._phaseKey) return;
    this._phaseKey = key;
    this.emit('phase', d);
  }

  /**
   * Write data bytes to be transmitted.
   * Only valid after 'connected' event.
   */
  write(data) {
    if (!this._connected) {
      log.warn('write() called before modem connected — buffering not implemented');
      return;
    }
    if (config.logging.logModemData) {
      log.trace(`Modem data TX: ${data.toString('hex')}`);
    }
    this._handshake.write(data);
  }

  /**
   * Payload bytes written but not yet on the wire. Read by the transport after
   * every write to decide whether to pause the source feeding it.
   */
  get txPending() { return this._handshake.txPending; }

  // ─── RX path ─────────────────────────────────────────────────────────────────

  /**
   * Feed received audio samples from RTP.
   * @param {Float32Array} samples
   */
  receiveAudio(samples) {
    if (!this._started) return;

    // Silence detection
    const level = rms(samples);
    if (level < ncfg.silenceThreshold) {
      this._silentPkts++;
      if (this._silentPkts >= ncfg.silenceHangupPackets) {
        log.warn(`${this._silentPkts} silent packets — emitting silence-hangup`);
        this.emit('silenceHangup');
        this._silentPkts = 0;
      }
    } else {
      this._silentPkts = 0;
    }

    if (this._line) { const heard = this._line.received(samples); if (heard.length) this._handshake.receiveAudio(heard); }
    else this._handshake.receiveAudio(samples);
    this._watchCarrier(samples.length);
  }

  /** Lost carrier: the protocol's circuit 109 off for carrierLossMs in data mode, or a call it gave up. */
  _watchCarrier(n) {
    const p = this._connected && !this._lost ? this._handshake._protocol : null;
    if (!p) return;
    // V.42's release is the link's, so it ends a call over a pump with no circuit 109 too.
    const cd = p.carrierOn !== undefined;
    if (cd) this._cdOff = p.carrierOn ? 0 : this._cdOff + n;
    const why = (this._handshake.farReleased ? 'far end released' : null) ||
      (cd ? p.lost || (this._cdOff >= ncfg.carrierLossMs * SR / 1000 ? 'no carrier' : null) : null);
    if (!why) return;
    this._lost = true;
    log.warn(`lost carrier (${why}) — emitting carrierLost`);
    this.emit('carrierLost', { why });
  }

  // ─── Status ───────────────────────────────────────────────────────────────────

  get connected()    { return this._connected; }
  get handshakeState() { return this._handshake.state; }
  get protocol()     { return this._handshake.protocol; }
}

module.exports = { ModemDSP };
