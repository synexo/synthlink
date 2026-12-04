#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/sip/answer.js — DEVELOPMENT ONLY: SynthLink's modem answering a real modem
// over SIP, for testing against hardware through an ATA. Not part of SynthLink:
// server.js and the bundle never load anything under tools/sip, and nothing here is
// a step towards SIP in the product. The SIP stack is synthmodem's (lib/, copied).
//
//   node tools/sip/answer.js --proto V34
//
// Point the ATA where it already sends synthmodem's calls (this binds 0.0.0.0:5060
// UDP+TCP, as synthmodem does; stop synthmodem first). Each call answers with the
// one protocol named, offered alone in V.8 so the modem must train it, and is then
// a line to type on: what the modem sends comes back, with a few commands
// (/stats, /flood, /retrain, /reneg, /bye). --telnet host:port puts a BBS there instead.
//
// The modem is ModemDSP exactly as server.js runs it, with one difference of
// transport: its sample clock is the gateway's (--clock network, the default). Each
// RTP packet received is that many samples of line time, so the modem hears and
// speaks at the far end's rate, as one on a digital network does, and this host's
// timers set nothing. --clock host runs ModemDSP's own wall-clock timer instead.
//
// Every call leaves a directory under tools/sip/captures/: rx.wav and tx.wav (the
// G.711 octets as carried, playable and exact) and call.log (everything printed).
//
// Options:
//   --proto P       V21 Bell103 V22 V22bis V23 V32 V32bis V34 V90, or auto (default V22bis)
//   --v34-rate R    28800 | 31200 | 33600 (V34 only; default 33600)
//   --v90-rate R    V.90 downstream ceiling in bps (default 56000)
//   --ec on|off     V.42 (default on)       --compression both|v44|v42bis|none
//   --v8 on|off     V.8 (default on). off answers as a modem of the protocol's own
//                   era: V.25's plain ANS, then the protocol, for a modem forced to
//                   it with automode 0 (AT+MS=V22B,0). V34 and V90 keep V.8 (it is
//                   their Phase 1); Bell103 never has it; with auto it does nothing
//   --telnet H:P    bridge the modem to a telnet BBS after connect
//   --host A        bind address (0.0.0.0)  --port N   SIP port (5060)
//   --public-host A address put in Contact and SDP ('' = per-call subnet match)
//   --rtp-port N    first RTP port tried (10000)
//   --reorder N     RTP packets an early arrival may wait for (3)
//   --v32-trellis   V.32 only: offer §2.4.1.2's trellis coding at 9600 (B8), off
//                   by default as in the modem; for a far end that will not take
//                   9600 uncoded
//   --tx-gain dB    scale what the modem sends before G.711, as extra line loss
//                   (diagnostic; default 0). Not for V.90: its downstream is
//                   exact codewords, which any gain but 0 destroys.
//   --rx-gain dB    scale what the modem receives, as line loss toward us
//   --noise dBm0    white noise on what the modem receives, and on what it sends
//                   but for V.90/auto (whose downstream is codewords); seeded, and
//                   recorded in call.log so replay.js hears the same line
//   --tx-lead ms    what we send is held this far ahead, on its own thread, so a
//                   slow receive never makes a reply late (default 0: from the
//                   modem's thread, no lead). m63: every ms of round trip it added
//                   counted against 3429 baud through the SPA2102, which a Conexant
//                   read at 33 600 at a 113 ms round trip and at 4800 from 173 ms
//   --ptime ms      the packets we send: 20 (default), 30, or mirror (the gateway's
//                   own size). m62: through the SPA2102 at 3429 baud, --tx-lead 0's
//                   20 ms packets connected 7 of 8, mirrored 30 ms ones 0 of 6
//   --v34-p4-trn s  V.34 Phase 4 TRN length in seconds (diagnostic; default 2)
//   --v34-hc3429 1  INFO1a names the high carrier at 3429 (diagnostic; default low)
//   --v34-emph off  no pre-emphasis on our transmitter, whatever INFO1 asks (diagnostic)
//   --stall ms@secs hold the main thread that long, once, at that line time
//                   (diagnostic: what --tx-lead absorbs)
//   --jitter ms     the product's playout buffer (lib/sip/JitterBuffer.js) in front
//                   of the modem, as a SIP call in server.js runs it: one steady tick
//                   slaved to the gateway's clock drives both directions. rx.wav is
//                   then what the modem heard (fill included). 0 (default): each
//                   packet played and answered as it arrives, as before
//   --sim delay=60,jitter=40,loss=0.5[,burst=N][,reorder=1][,dir=rx|tx]
//                   a simulated internet between the gateway and the modem
//                   (lib/sip/netsim.js, as server.js's sipSimulateInternet): each
//                   packet late by delay + a jitter of up to jitter ms that wanders
//                   packet to packet, in order; loss % dropped. reorder=1: each
//                   packet its own jitter, so reordered; dir=rx|tx: one way only
//                   (rx: toward answer.js); burst=N: losses N packets at a time
//   --clock network|host                    --no-capture   --capture-dir D
//   --dsp-log L     ModemDSP log level (info)   --verbose (SIP and DSP at debug)
//   --once          exit after the first call

const fs = require('fs');
const path = require('path');
const net = require('net');

// ─── Options ────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def; };
const flag = (name) => argv.includes(name);
if (flag('--help') || flag('-h')) {
  const src = fs.readFileSync(__filename, 'utf8').split('\n');
  console.log(src.slice(src.findIndex(l => l.startsWith('// tools/sip/answer.js')), src.findIndex(l => l.startsWith('const fs'))).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

const PROTOS = ['V21', 'Bell103', 'V22', 'V22bis', 'V23', 'V32', 'V32bis', 'V34', 'V90'];
// Best first; what V.8 offers when --proto auto. A V.8 call settles among these;
// a caller without V.8 gets the legacy probe chain (Handshake.js).
const AUTO = ['V90', 'V34', 'V32bis', 'V32', 'V22bis', 'V22', 'V23', 'V21'];
const proto = opt('--proto', 'V22bis');
if (proto !== 'auto' && !PROTOS.includes(proto)) { console.error(`--proto: one of ${PROTOS.join(' ')} or auto`); process.exit(2); }
const clock = opt('--clock', 'network');
const v8Opt = opt('--v8', 'on');
if (!['on', 'off'].includes(v8Opt)) { console.error('--v8: on or off'); process.exit(2); }
if (v8Opt === 'off' && ['V34', 'V90', 'auto'].includes(proto)) console.error(`warning: --v8 off does nothing for ${proto}: it answers with V.8`);
const txGainDb = +opt('--tx-gain', 0);
// What we send is held this far ahead, on a thread of its own (lib/RtpThread.js), so a
// slow receive never makes a reply late. 0 sends from the modem's own thread, as
// before: a stress test of the modem's worst block, not how any softmodem is deployed.
const txLeadMs = +opt('--tx-lead', 0);
const txPtime = opt('--ptime', '20') === 'mirror' ? 'mirror' : +opt('--ptime', '20');
if (txPtime !== 'mirror' && !(txPtime >= 10 && txPtime <= 60)) { console.error('--ptime: 10 to 60 ms, or mirror'); process.exit(2); }
if (!(txLeadMs >= 0)) { console.error('--tx-lead: milliseconds, 0 or more'); process.exit(2); }
const jitterMs = +opt('--jitter', 0);
if (!(jitterMs >= 0 && jitterMs <= 500)) { console.error('--jitter: 0 to 500 ms'); process.exit(2); }
const simSpec = opt('--sim', '');
const sim = simSpec ? require('../../lib/site').parseSimSpec(simSpec.replace(/,/g, ' ')) : null;
if (simSpec && !sim) { console.error('--sim: like delay=60,jitter=40,loss=0.5'); process.exit(2); }
if ((jitterMs || sim) && txLeadMs) { console.error('--jitter and --sim run on the modem thread: not with --tx-lead'); process.exit(2); }
// --stall ms@secs: hold the main thread that long, once, at that line time — a slow
// receive on demand, for sip-loop-check to show what the lead absorbs and what it
// reports. Diagnostic only.
const stallAt = (() => { const m = /^(\d+)@([\d.]+)$/.exec(opt('--stall', '')); return m ? { ms: +m[1], at: +m[2], done: false } : null; })();
if (!Number.isFinite(txGainDb)) { console.error('--tx-gain: a number of dB'); process.exit(2); }
const txGain = Math.pow(10, txGainDb / 20);
const rxGainDb = +opt('--rx-gain', 0), noiseDbm0 = opt('--noise', null);
const { impairment } = require('./impair');
const rxImpair = impairment(rxGainDb, noiseDbm0, 1);
const txNoise = proto === 'V90' || proto === 'auto' ? null : impairment(0, noiseDbm0, 2);
if (txGainDb && (proto === 'V90' || proto === 'auto')) console.error(`warning: --tx-gain ${txGainDb} breaks V.90's downstream codewords`);
if (!['network', 'host'].includes(clock)) { console.error('--clock: network or host'); process.exit(2); }

// The SIP stack's settings (lib/ reads ./config).
const sipConfig = require('./config');
sipConfig.sip.host = opt('--host', sipConfig.sip.host);
sipConfig.sip.port = +opt('--port', sipConfig.sip.port);
sipConfig.sip.publicHost = opt('--public-host', sipConfig.sip.publicHost);
sipConfig.rtp.portMin = +opt('--rtp-port', sipConfig.rtp.portMin);
sipConfig.rtp.portMax = sipConfig.rtp.portMin + 100;
if (flag('--verbose')) sipConfig.logging.level = 'debug';

// The modem's settings: SynthLink's own, then this call's protocol, as server.js
// sets them per dial.
const config = require('../../vendor/synthlink-config');
const nat = config.modem.native;
const menu = proto === 'auto' ? AUTO : [proto];
nat.protocolPreference = menu.slice();
nat.v8ModulationModes = menu.slice();
nat.v34Rate = +opt('--v34-rate', 33600);
// --v34-p4-trn s: Phase 4's TRN length (a diagnostic; the modem's own default is 2 s).
if (opt('--v34-p4-trn', null) !== null) nat.v34Phase4TrnS = +opt('--v34-p4-trn', 2);
// --v34-hc3429 1 / --v34-emph off: the two INFO1 choices m58 changed, undone for a test.
nat.v34HighCarrier3429 = opt('--v34-hc3429', '0') === '1';
nat.v34PreEmphasis = opt('--v34-emph', 'on') !== 'off';
nat.v90Rate = +opt('--v90-rate', 56000);
nat.enableV8 = v8Opt !== 'off';
nat.errorControl = { ...(nat.errorControl || {}), enabled: opt('--ec', 'on') !== 'off',
                     compression: opt('--compression', (nat.errorControl || {}).compression || 'both') };
config.logging.level = flag('--verbose') ? 'debug' : opt('--dsp-log', 'info');

const { ModemDSP } = require('../../vendor/src/dsp/ModemDSP');
const { SipServer } = require('./lib/SipServer');
const { Rtp } = require('./lib/Rtp');
const { RtpThread } = require('./lib/RtpThread');
const { makeLogger } = require('./lib/logger');
const { TelnetFilter, escapeIAC } = require('../../lib/telnet');

const log = makeLogger('SIPTest');
const captureOn = !flag('--no-capture');
const captureRoot = path.resolve(opt('--capture-dir', path.join(__dirname, 'captures')));
const telnetTarget = opt('--telnet', null);

// ─── Capture: G.711 WAV (format 7 µ-law / 6 A-law), written as it goes ──────

class G711Wav {
  constructor(file, law) {
    this.fd = fs.openSync(file, 'w'); this.n = 0; this.law = law;
    fs.writeSync(this.fd, this._header(0));
  }
  _header(n) {
    const h = Buffer.alloc(46);
    h.write('RIFF', 0); h.writeUInt32LE(38 + n, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(18, 16);
    h.writeUInt16LE(this.law === 'a' ? 6 : 7, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(8000, 24); h.writeUInt32LE(8000, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.writeUInt16LE(0, 36);
    h.write('data', 38); h.writeUInt32LE(n, 42);
    return h;
  }
  write(buf) { if (this.fd !== null) { fs.writeSync(this.fd, buf); this.n += buf.length; } }
  close() { if (this.fd === null) return; fs.writeSync(this.fd, this._header(this.n), 0, 46, 0); fs.closeSync(this.fd); this.fd = null; }
}

// Everything printed during a call also goes to its call.log.
let teeFd = null;
const rawWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  if (teeFd !== null) { try { fs.writeSync(teeFd, typeof chunk === 'string' ? chunk.replace(/\x1b\[[0-9;]*m/g, '') : chunk); } catch (_) {} }
  return rawWrite(chunk, ...rest);
};

// ─── RTP ports ──────────────────────────────────────────────────────────────

async function openRtp(codecInfo) {
  for (let p = sipConfig.rtp.portMin; p <= sipConfig.rtp.portMax; p += 2) {
    const o = { codec: codecInfo.name, pt: codecInfo.payloadType, reorder: +opt('--reorder', 3), ptime: txPtime };
    const rtp = txLeadMs > 0 ? new RtpThread({ ...o, leadMs: txLeadMs }) : new Rtp(o);
    try { await rtp.open(p, sipConfig.sip.host); return rtp; } catch (_) { rtp.close(); }
  }
  throw new Error('no free RTP port');
}

// ─── One call ───────────────────────────────────────────────────────────────

const CRLF = '\r\n';
// A rate as a modem states it: V.90's 8000·D/6 is 49 333.33…, reported 49333.
const bpsText = (b) => (typeof b === 'number' ? String(Math.floor(b)) : String(b));
const banner = (info) => [
  '', 'SynthLink real-modem test', '-------------------------',
  `Connected: ${info.protocol} ${bpsText(info.bps)} bps` +
    (info.errorControl && info.errorControl !== 'NONE' ? `, ${info.errorControl}${info.compression ? ' / ' + info.compression : ''}` : ', no error control'),
  'What you type comes back. Commands, each on a line of its own:',
  '  /stats       this call\'s figures',
  '  /flood [kB]  numbered test lines downstream (default 16 kB)',
  '  /retrain     this end asks for a retrain',
  '  /reneg bps   this end asks for a rate renegotiation (V.32bis, V.34, V.90)',
  '  /bye         hang up', '', '',
].join(CRLF);

class Call {
  constructor(sip, dlg) {
    this.sip = sip; this.dlg = dlg; this.id = dlg.callId.slice(0, 12);
    this.t0 = Date.now(); this.ended = false;
    this.dsp = null; this.rtp = null; this.info = null;
    this.out = [];                       // bytes waiting for the modem's transmitter
    this.bytesIn = 0; this.bytesOut = 0; this.line = '';
    this.events = [];
  }

  note(s) { this.events.push(`${((Date.now() - this.t0) / 1000).toFixed(2)}s ${s}`); log.info(`[${this.id}] ${s}`); }

  async setup() {
    const codecInfo = this.dlg.negotiatedCodec;
    if (!codecInfo) throw new Error('caller offered neither PCMU nor PCMA');
    this.rtp = await openRtp(codecInfo);
    if (sim) this.simulate(this.rtp);
    if (jitterMs) {
      // Raw packets into the buffer by RTP timestamp; the tick in start() plays them.
      const { JitterBuffer } = require('../../lib/sip/JitterBuffer');
      this.jb = new JitterBuffer({ depthMs: jitterMs, silence: this.rtp._codec.encode(new Float32Array(1))[0] });
      const on = this.rtp._onPacket.bind(this.rtp);
      this.rtp._onPacket = (m, r) => {
        if (m.length >= 12 && (m[1] & 0x7f) === codecInfo.payloadType && this.dsp) {
          const cc = m[0] & 0x0f; this.jb.push(m.readUInt32BE(4), Buffer.from(m.subarray(12 + cc * 4)));
        }
        on(m, r);                                    // its own stats, and the remote's latch
      };
    }
    this.rtp.setRemote(this.dlg.remoteRtpAddr, this.dlg.remoteRtpPort);
    if (captureOn) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
      this.dir = path.join(captureRoot, `${stamp}_${proto}`);
      fs.mkdirSync(this.dir, { recursive: true });
      teeFd = fs.openSync(path.join(this.dir, 'call.log'), 'w');
      this.rxWav = new G711Wav(path.join(this.dir, 'rx.wav'), this.rtp.law);
      this.txWav = new G711Wav(path.join(this.dir, 'tx.wav'), this.rtp.law);
      this.rtp.on('sent', (o) => this.txWav.write(o));
    }
    this.note(`INVITE from ${this.dlg.remoteUri} (${this.dlg.remoteAddr}); RTP ${this.dlg.remoteRtpAddr}:${this.dlg.remoteRtpPort} ` +
              `${codecInfo.name}; answering on ${this.rtp.port} with ${menu.join('/')}` + (this.dir ? `; capture ${this.dir}` : ''));
    // How long each received packet takes to answer, and the gaps between them as
    // they arrive: a host that falls behind sends late, and the gateway's jitter
    // buffer then plays something else in their place.
    this.timing = { n: 0, workSum: 0, workMax: 0, slow: 0, gapMax: 0, last: null };
    this.rtp.on('audio', (f32, octets) => {
      const t0 = process.hrtime.bigint();
      const tm = this.timing;
      if (tm.last !== null) tm.gapMax = Math.max(tm.gapMax, Number(t0 - tm.last) / 1e6);
      tm.last = t0;
      if (this.jb) return;                           // the tick in start() feeds the modem
      if (this.rxWav) this.rxWav.write(octets);
      if (!this.dsp) return;
      if (stallAt && !stallAt.done && this.rtp.stats.rxSamples / 8000 >= stallAt.at) {
        stallAt.done = true;
        const until = Date.now() + stallAt.ms; while (Date.now() < until) { /* held */ }
      }
      // The reply first, then what arrived: on the gateway's clock a packet's worth of
      // transmit is owed the moment one arrives, and a receive that takes its time
      // (the canceller's training, Phase 3's equaliser solve: 20 to 50 ms in one
      // block) then runs in the gap before the next packet instead of in front of
      // this one's reply. Received first, every V.34 call sent a 35 ms gap into
      // the gateway at the end of its TRN, and one host made it 109 ms, which cost
      // the Conexant its view of our training. replay.js reads the order from
      // call.log ("tx first").
      if (clock === 'network') this.dsp.clockTx(f32.length);
      this.dsp.receiveAudio(rxImpair ? rxImpair(Float32Array.from(f32)) : f32);
      this.traceV34();
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      tm.n++; tm.workSum += ms; if (ms > tm.workMax) tm.workMax = ms;
      if (ms > f32.length / 8 / 2) tm.slow++;              // over half the packet's own time
      // A stall this long empties a gateway's jitter buffer, which then plays a gap
      // into the far modem's start-up and grows its delay for the rest of the call.
      if (ms > 20) {
        const d = this.dsp && this.dsp._handshake && this.dsp._handshake.describe ? this.dsp._handshake.describe() : null;
        this.note(`host stall ${ms.toFixed(0)} ms (line ${(this.rtp.stats.rxSamples / 8000).toFixed(2)} s${d ? `, ${d.protocol || ''} ${d.signal || ''}` : ''})`);
      }
    });
    this.sip.answerCall(this.dlg, this.rtp.port);
  }

  /**
   * The V.34 exchange as it happens, into call.log: what the far end asked of us
   * (INFO1c's carrier, pre-emphasis and power reduction, J's constellation), the
   * round trip, and every distinct MP it sent with its acknowledge bit, then its E.
   * Read-only: the fields are looked at after each packet, nothing is called.
   */
  traceV34() {
    const p = this.dsp && this.dsp._handshake && this.dsp._handshake._protocol;
    if (!p || p.constructor.name !== 'V34') return;
    const t = this._tr || (this._tr = { mp: new Set() });
    const note = (k, v, text) => { if (t[k] !== v) { t[k] = v; this.note(`v34: ${text}`); } };
    const i1 = p._p2 && p._p2.peerInfo1, rate = p.negotiatedSymbolRate;
    if (i1 && rate) {
      const r = p.role === 'answer' ? rate : '';
      note('info1', JSON.stringify(i1), `far INFO1: ${rate} baud; for our transmitter carrier ${p.role === 'answer' ? i1[`highCarrier${r}`] : i1.highCarrier ? 'high' : 'low'}, ` +
        `pre-emphasis ${p.role === 'answer' ? i1[`preEmphasis${r}`] : i1.preEmphasis}, power reduction ${i1.minPowerReduction}; round trip ${((p.rtdSamples || 0) / 8).toFixed(1)} ms`);
    }
    if (p._txEmph) note('emph', `${p._txEmph.index}/${p._txEmph.armed}`, `our pre-emphasis index ${p._txEmph.index}${p._txEmph.armed ? ', on' : ', armed at the next Phase 3'}`);
    if (p._peerJ) note('j', p._peerJ, `far J asks ${p._peerJ}-point TRN and MP of us`);
    const m = p.peerMPPrime || p.peerMP;
    if (m) {
      const k = `${m.type}/${m.callToAnswer}/${m.answerToCall}/${m.ack}/${m.trellis}/${m.theta}/${m.expandedShaping}`;
      if (!t.mp.has(k)) {
        t.mp.add(k);
        this.note(`v34: far MP type ${m.type}: call→answer ${m.callToAnswer}, answer→call ${m.answerToCall}, ack ${m.ack ? 1 : 0}, ` +
                  `trellis ${m.trellis}, Θ ${m.theta}, expanded ${m.expandedShaping ? 1 : 0}, asymmetric ${m.asymmetric ? 1 : 0}`);
      }
    }
    if (m && m.rates) note('mask', m.rates.join(','), `far MP enables ${m.rates.length ? m.rates[0] + '–' + m.rates[m.rates.length - 1] : 'no rates'} (${m.rates.length})`);
    if (p._mpOurs) note('ours', JSON.stringify(p._mpOurs), `our MP: call→answer ${p._mpOurs.callToAnswer}, answer→call ${p._mpOurs.answerToCall}, asymmetric ${p._mpOurs.asymmetric ? 1 : 0}, enables ${p._mpOurs.rates[0]}–${p._mpOurs.rates[p._mpOurs.rates.length - 1]}`);
    if (p.txBps) note('rates', `${p.txBps}/${p.rxBps}`, `data: we transmit ${p.txBps}, receive ${p.rxBps}`);
    if (p.symbolRateFallbacks) note('fall', p.symbolRateFallbacks.join(','), `start-up failed at ${p.symbolRateFallbacks.join(', ')} baud: retraining a symbol rate lower`);
    note('e', !!p._peerE, p._peerE ? 'far E received' : 'far E cleared');
    const st = p._p3 && p._p3.stage;
    if (st) note('stage', st, `our stage ${st}${st === 'p4-mp' && p._p3.run ? ` (Phase 4 TRN ${p._p3.run.length} symbols)` : ''}`);
  }

  reinvite() {
    const c = this.dlg.negotiatedCodec;
    this.note(`re-INVITE: RTP ${this.dlg.remoteRtpAddr}:${this.dlg.remoteRtpPort} ${c ? c.name : '?'}`);
    if (c && c.name !== this.rtp._codecName) this.note(`  codec change to ${c.name} ignored: the call stays ${this.rtp._codecName}`);
    this.rtp.setRemote(this.dlg.remoteRtpAddr, this.dlg.remoteRtpPort);
  }

  /** --sim: packets through a simulated internet (lib/sip/netsim.js), as server.js does. */
  simulate(rtp) {
    const p = this.simPaths = require('../../lib/sip/netsim').paths(sim);
    if (p.rx) {
      const on = rtp._onPacket.bind(rtp);
      rtp._onPacket = (m, r) => { const c = Buffer.from(m); p.rx.send(() => { if (!this.ended) on(c, r); }); };
    }
    if (p.tx) {
      const sock = rtp._sock, send = sock.send.bind(sock);
      sock.send = (...a) => p.tx.send(() => { if (!this.ended) try { send(...a); } catch (_) {} });
    }
  }

  start() {
    if (this.dsp || this.ended) return;
    nat.v90Law = this.rtp.law;           // the digital modem's codewords follow the call's law
    const dsp = this.dsp = new ModemDSP('answer');
    dsp.on('audioOut', (f32) => {
      if (txGain !== 1) { const g = new Float32Array(f32.length); for (let i = 0; i < g.length; i++) g[i] = f32[i] * txGain; f32 = g; }
      if (txNoise) f32 = txNoise(Float32Array.from(f32));
      this.rtp.send(f32); this.pump();
    });
    if (flag('--v32-trellis')) {
      const hs = dsp._handshake, sel = hs._selectProtocol.bind(hs);
      hs._selectProtocol = (...a) => { const r = sel(...a); const p = hs._protocol; if (p && p.setTrellis) { p.setTrellis(true); this.note('V.32 trellis offered'); } return r; };
    }
    dsp.on('phase', (d) => this.note(`phase ${d.protocol || ''} ${d.phase != null ? d.phase : ''} ${d.signal || ''}`.replace(/\s+/g, ' ')));
    dsp.on('connected', (info) => this.connected(info));
    dsp.on('data', (buf) => this.fromModem(buf));
    dsp.on('silenceHangup', () => { this.note('silence: hanging up'); this.hangup('silence'); });
    dsp.on('carrierLost', (e) => { this.note(`lost carrier (${e.why}): hanging up`); this.hangup('no-carrier'); });
    dsp._handshake.on('handshake-failed', (e) => { this.note(`handshake failed: ${e && (e.reason || e.message) || ''}`); this.hangup('handshake-failed'); });
    dsp.start(clock === 'network' || this.jb ? { txClock: 'external' } : undefined);
    if (this.jb) {
      // As lib/sip/ModemLeg's buffered mode: each block due, our reply then what was heard.
      const jb = this.jb; let last = process.hrtime.bigint(), credit = 0;
      this._tick = setInterval(() => {
        const now = process.hrtime.bigint();
        credit = Math.min(8000, credit + Number(now - last) / 125000 * jb.rate); last = now;
        setImmediate(() => {                // after the packets a stall left queued
          while (credit >= jb.block && this.dsp) {
            credit -= jb.block;
            const { octets } = jb.pull();
            if (this.rxWav) this.rxWav.write(octets);
            this.dsp.clockTx(jb.block);
            const f = this.rtp._codec.decode(octets);
            this.dsp.receiveAudio(rxImpair ? rxImpair(f) : f);
            this.traceV34();
          }
        });
      }, 5);
      this.note(`jitter buffer ${jitterMs} ms; first rx after 0 tx samples; rx packets of ${jb.block} samples`);
    }
    if (sim) this.note(`simulated internet: ${require('../../lib/sip/netsim').describe(sim)}`);
    this.note(`ACK: modem started (${clock} clock${clock === 'network' ? ', tx first' : ''}${txGainDb ? `, tx gain ${txGainDb} dB` : ''}${rxGainDb ? `, rx gain ${rxGainDb} dB` : ''}${noiseDbm0 != null ? `, noise ${noiseDbm0} dBm0` : ''}` +
              `${this.rtp.lead ? `, tx lead ${txLeadMs} ms` : ''}, tx packets ${txPtime === 'mirror' ? 'mirrored' : txPtime + ' ms'})`);
    if (typeof nat.v34Phase4TrnS === 'number') this.note(`V.34 Phase 4 TRN ${nat.v34Phase4TrnS} s`);
    if (proto === 'V34' || proto === 'auto') this.note(`V.34 rate ceiling ${nat.v34Rate}`);
    if (nat.v34HighCarrier3429) this.note('V.34 high carrier at 3429');
    if (nat.v34PreEmphasis === false) this.note('V.34 pre-emphasis off');
    if (nat.enableV8 === false) this.note('V.8 off');
    if (nat.errorControl.enabled === false) this.note('V.42 off');
  }

  connected(info) {
    this.info = info;
    this.note(`CONNECT ${info.protocol} ${bpsText(info.bps)} bps, ${info.errorControl || 'NONE'}${info.compression ? ' / ' + info.compression : ''}`);
    const p = info.instance;
    if (p && typeof p.on === 'function') {
      p.on('retrain', (e) => this.note(`retrain (${e && e.why || ''})`));
      p.on('retrained', (e) => this.note(`${e && e.renegotiated ? 'renegotiated' : 'retrained'} at ${bpsText(e && e.bps)} bps`));
      p.on('renegotiate', (e) => this.note(`rate renegotiation (${e && e.why || ''})`));
    }
    if (telnetTarget) this.openTelnet();
    else this.send(Buffer.from(banner(info), 'latin1'));
  }

  // ─── Bytes ──────────────────────────────────────────────────────────────

  send(buf) { this.out.push(buf); this.pump(); }

  /** Feed the transmitter a little at a time, so a flood never floods. */
  pump() {
    const dsp = this.dsp;
    if (!dsp || !dsp.connected) return;
    while (this.out.length && (dsp.txPending || 0) < 256) {
      const b = this.out.shift();
      const take = b.subarray(0, 256);
      if (b.length > 256) this.out.unshift(b.subarray(256));
      dsp.write(Buffer.from(take)); this.bytesOut += take.length;
    }
    if (this.sock && this.sock.isPaused() && this.out.length === 0) this.sock.resume();
  }

  fromModem(buf) {
    this.bytesIn += buf.length;
    if (this.sock) { this.sock.write(Buffer.from(escapeIAC(buf))); return; }
    for (const b of buf) {
      if (b === 13 || b === 10) {
        if (b === 13) this.send(Buffer.from(CRLF));
        // From the line's last '/': whatever came before it (a stray character
        // from the far end's start-up, say) is not part of the command.
        const at = this.line.lastIndexOf('/');
        const cmd = at >= 0 ? this.line.slice(at).trim() : ''; this.line = '';
        if (cmd.startsWith('/')) this.command(cmd);
      } else if (b === 8 || b === 127) {
        if (this.line.length) { this.line = this.line.slice(0, -1); this.send(Buffer.from('\b \b')); }
      } else {
        this.line += String.fromCharCode(b);
        this.send(Buffer.from([b]));
      }
    }
  }

  command(cmd) {
    const [verb, arg] = cmd.toLowerCase().split(/\s+/);
    if (verb === '/bye') { this.send(Buffer.from('Goodbye.' + CRLF)); setTimeout(() => this.hangup('user'), 1500); return; }
    if (verb === '/stats') { this.send(Buffer.from(this.stats().join(CRLF) + CRLF)); return; }
    if (verb === '/flood') {
      const kb = Math.max(1, Math.min(1024, +arg || 16));
      const lines = []; let n = 0, size = 0;
      while (size < kb * 1024) { const l = `${String(++n).padStart(6, '0')} The quick brown fox jumps over the lazy dog 0123456789${CRLF}`; lines.push(l); size += l.length; }
      this.note(`/flood ${kb} kB (${n} lines)`);
      this.send(Buffer.from(lines.join('') + `-- end of flood: ${n} lines --${CRLF}`, 'latin1'));
      return;
    }
    if (verb === '/retrain' || verb === '/reneg') {
      const hs = this.dsp && this.dsp._handshake, p = (hs && hs._protocol) || (this.info && this.info.instance), fn = verb === '/retrain' ? 'retrain' : 'renegotiate';
      const ok = !!(p && typeof p[fn] === 'function' && p[fn](+arg) !== false);
      this.note(`${verb}${arg ? ' ' + arg : ''}: ${ok ? 'asked' : 'refused'}`);
      this.send(Buffer.from(`${verb} ${ok ? 'asked' : 'refused'}${CRLF}`));
      return;
    }
    this.send(Buffer.from(`? ${cmd}${CRLF}`));
  }

  stats() {
    const s = this.rtp.stats, secs = ((Date.now() - this.t0) / 1000).toFixed(1);
    return [
      `call ${secs}s; ${this.info ? `${this.info.protocol} ${bpsText(this.info.bps)} bps, ${this.info.errorControl || 'NONE'}${this.info.compression ? ' / ' + this.info.compression : ''}` : 'not connected'}`,
      `bytes: ${this.bytesIn} from the modem, ${this.bytesOut} to it`,
      `rtp: ${s.rxPackets} in, ${s.txPackets} out, ${s.lost} lost, ${s.late} late, ${s.otherPt} other-PT, ${s.ssrcChanges} SSRC changes`,
      ...(this.rtp.lead ? [`tx queue: ${(this.rtp.queued / 8).toFixed(0)} ms held now, of a ${txLeadMs} ms lead`] : []),
      ...(this.timing && this.timing.n ? [`host: ${(this.timing.workSum / this.timing.n).toFixed(2)} ms a packet on average, ${this.timing.workMax.toFixed(1)} ms at most, ` +
          `${this.timing.slow} over half a packet; largest gap between arrivals ${this.timing.gapMax.toFixed(1)} ms; ` +
          `heap ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MB, call ${callNo} of this process`] : []),
    ];
  }

  openTelnet() {
    const [host, port] = telnetTarget.split(':');
    const filter = new TelnetFilter();
    filter.onData = (bytes) => { this.send(Buffer.from(bytes)); if ((this.dsp.txPending || 0) > 2048) this.sock.pause(); };
    filter.onSend = (bytes) => this.sock && this.sock.write(Buffer.from(bytes));
    this.sock = net.connect(+port || 23, host, () => { this.note(`telnet ${telnetTarget} open`); filter.negotiate(); });
    this.sock.on('data', (b) => filter.process(b));
    this.sock.on('close', () => { this.note(`telnet ${telnetTarget} closed`); this.sock = null; this.hangup('telnet closed'); });
    this.sock.on('error', (e) => this.note(`telnet: ${e.message}`));
  }

  // ─── End ────────────────────────────────────────────────────────────────

  hangup(why) {
    if (this.ended) return;
    if (this.dlg.canBye()) this.sip.sendBye(this.dlg);
    this.end(why);
  }

  end(why) {
    if (this.ended) return;
    this.ended = true;
    this.note(`call ended: ${why}`);
    for (const l of this.stats()) log.info(`[${this.id}] ${l}`);
    if (this._tick) { clearInterval(this._tick); this._tick = null; }
    if (this.jb) { const st = this.jb.stats; this.note(`jitter buffer: ${st.gaps} gaps (${st.gapSamples} samples), ${st.late} late, ${st.slips} slips, ${st.reprimes} reprimes, depth ${(st.minDepth || 0) / 8}..${st.maxDepth / 8} ms, far clock ${this.jb.ppm.toFixed(0)} ppm`); }
    if (sim) { const p = this.simPaths || {}; this.note(`simulated internet dropped ${(p.rx ? p.rx.lost : 0) + (p.tx ? p.tx.lost : 0)} packets`); }
    if (this.dsp) { try { this.dsp.stop(); } catch (_) {} this.dsp = null; }
    if (this.sock) { try { this.sock.destroy(); } catch (_) {} this.sock = null; }
    const finish = (tx) => {
      // The send queue's account, into call.log: a run dry is a gap the gateway played.
      if (tx) {
        this.note(`tx queue: ${tx.underruns} times dry, ${(tx.silence / 8).toFixed(0)} ms of silence sent in their place; ` +
                  `held ${tx.minQueued == null ? '—' : (tx.minQueued / 8).toFixed(0)} to ${(tx.maxQueued / 8).toFixed(0)} ms against a ${(tx.lead / 8).toFixed(0)} ms lead`);
      }
      if (this.rxWav) { this.rxWav.close(); this.txWav.close(); }
      if (teeFd !== null) { fs.closeSync(teeFd); teeFd = null; }
      if (this.onEnd) this.onEnd();
    };
    const closing = this.rtp ? this.rtp.close() : null;
    if (closing && typeof closing.then === 'function') closing.then(finish, () => finish(null));
    else finish(null);
  }
}

// ─── SIP ────────────────────────────────────────────────────────────────────

let callNo = 0;
async function main() {
  const sip = new SipServer();
  let call = null;
  sip.on('invite', async (dlg) => {
    if (call && !call.ended) return;   // SipServer has already sent 486
    callNo++;
    call = new Call(sip, dlg);
    call.onEnd = () => { if (flag('--once')) setTimeout(() => process.exit(0), 200); };
    try { await call.setup(); } catch (e) { log.error(`setup: ${e.message}`); call.end('setup failed'); }
  });
  sip.on('ack', (dlg) => { if (call && call.dlg === dlg) call.start(); });
  sip.on('reinvite', (dlg) => { if (call && call.dlg === dlg) call.reinvite(); });
  sip.on('bye', (dlg) => { if (call && call.dlg === dlg) call.end('far end hung up'); });
  sip.on('cancel', (dlg) => { if (call && call.dlg === dlg) call.end('cancelled'); });
  await sip.start();
  log.info(`answering with ${menu.join('/')}` + (proto === 'V34' ? ` @ ${nat.v34Rate}` : '') +
           `; ${clock} clock; V.8 ${nat.enableV8 ? 'on' : 'off'}; V.42 ${nat.errorControl.enabled ? 'on' : 'off'}; ` +
           (captureOn ? `captures in ${captureRoot}` : 'no capture') + (telnetTarget ? `; telnet ${telnetTarget}` : ''));
  const stop = async () => { if (call && !call.ended) call.hangup('stopped'); await sip.stop(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  return sip;
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { main };
