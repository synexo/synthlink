'use strict';
// tools/sip — DEVELOPMENT ONLY. The RTP session on a thread of its own, with what
// we send held a little ahead.
//
// answer.js runs the modem on the gateway's clock: each packet that arrives is
// owed a packet back. On one thread a receive that takes its time (a canceller's
// training, an equaliser solve) holds that reply up, the gateway's jitter buffer
// plays a gap into the far modem's training and grows, and a real Conexant then
// rated us at 4800 and never read our MP. A deployed softmodem never sends that
// way: slmodemd and d-modem sit behind PJSIP's media clock and its queue, a sound
// card's modem behind its DMA buffers. So here the socket lives on a worker thread
// that answers every arriving packet from a queue LEAD samples deep, while the
// modem, on the main thread, keeps that queue filled one packet per packet as
// before. A modem that falls behind by less than LEAD costs the line nothing; one
// that falls further behind empties the queue, and every such underrun is counted
// and reported, never hidden.
//
// What the modem hears and sends is unchanged, sample for sample: it still
// transmits one packet's worth per packet received (replay.js needs nothing new).
// The gateway hears it LEAD later, so our echo comes back LEAD later too.
//
// The same surface as Rtp: open(), setRemote(), setCodec(), law, port, stats,
// send(f32), close(), and 'audio' (f32, octets) / 'sent' (octets) / 'error'.

const path = require('path');
const { EventEmitter } = require('events');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { codec } = require('./G711');

// ─── The worker ─────────────────────────────────────────────────────────────

if (!isMainThread && workerData && workerData.rtpThread) {
  // Its log lines go to the main thread, which prints them (and tees them into
  // call.log) in order with everything else.
  process.stdout.write = (s) => { parentPort.postMessage({ t: 'out', s: String(s) }); return true; };
  const { Rtp } = require('./Rtp');
  const o = workerData.opts;
  const rtp = new Rtp(o);
  const lead = workerData.lead;
  let queue = [], queued = 0, started = false;
  const st = { underruns: 0, silence: 0, minQueued: Infinity, maxQueued: 0 };
  const fill = rtp._codec.encode(new Float32Array(1))[0];

  // Take n octets off the queue, as a packet's worth to send.
  const take = (n) => {
    const out = Buffer.alloc(n, fill);
    let got = 0;
    while (got < n && queue.length) {
      const b = queue[0], k = Math.min(b.length, n - got);
      b.copy(out, got, 0, k); got += k;
      if (k === b.length) queue.shift(); else queue[0] = b.subarray(k);
    }
    queued -= got;
    if (got < n) { st.underruns++; st.silence += n - got; }
    return out;
  };

  rtp.on('audio', (f32, octets) => {
    // The reply first, from the queue, whatever the main thread is doing.
    if (!started && queued >= lead) started = true;
    if (started) {
      st.minQueued = Math.min(st.minQueued, queued);
      rtp._sendOctets(take(octets.length));
    }
    parentPort.postMessage({ t: 'audio', octets, stats: rtp.stats, queued });
  });
  rtp.on('error', (e) => parentPort.postMessage({ t: 'error', message: e.message }));

  parentPort.on('message', async (m) => {
    if (m.t === 'open') {
      try { await rtp.open(m.port, m.host); parentPort.postMessage({ t: 'opened', port: rtp.port }); }
      catch (e) { parentPort.postMessage({ t: 'openFailed', message: e.message }); }
    } else if (m.t === 'remote') rtp.setRemote(m.addr, m.port);
    else if (m.t === 'codec') rtp.setCodec(m.name, m.pt);
    else if (m.t === 'send') {
      const b = Buffer.from(m.octets.buffer, m.octets.byteOffset, m.octets.length);
      queue.push(b); queued += b.length;
      st.maxQueued = Math.max(st.maxQueued, queued);
    } else if (m.t === 'close') {
      rtp.close();
      parentPort.postMessage({ t: 'closed', tx: { ...st, minQueued: Number.isFinite(st.minQueued) ? st.minQueued : null, lead } });
    }
  });
}

// ─── The main thread's handle on it ─────────────────────────────────────────

class RtpThread extends EventEmitter {
  /**
   * @param {object} o   Rtp's options, and
   * @param {number} [o.leadMs]  how far ahead what we send is held (60 ms)
   */
  constructor(o = {}) {
    super();
    // The worker answers every arrival from its queue; what goes out is `ptime`'s
    // packets (Rtp's: ms, or 'mirror', the gateway's own size). 20 ms by default:
    // mirrored 30 ms packets through a real SPA2102 left a Conexant reading our
    // 3429-baud signal at 4800 on every call, where 20 ms ones connected at 33 600.
    this._opts = { codec: o.codec || 'PCMU', pt: o.pt || 0, reorder: o.reorder == null ? 3 : o.reorder, ptime: o.ptime || 20 };
    this.lead = Math.round((o.leadMs == null ? 60 : o.leadMs) * 8);
    this.setCodec(this._opts.codec, this._opts.pt, true);
    this.stats = { rxPackets: 0, rxSamples: 0, lost: 0, late: 0, otherPt: 0, ssrcChanges: 0, txPackets: 0, rxBytes: 0 };
    this.queued = 0;
    this.txStats = null;
    this._w = new Worker(__filename, { workerData: { rtpThread: true, opts: this._opts, lead: this.lead } });
    this._w.on('message', (m) => this._onMessage(m));
    this._w.on('error', (e) => this.emit('error', e));
  }

  setCodec(name, pt, local) {
    this._codecName = name; this._codec = codec(name); this._pt = pt;
    if (!local && this._w) this._w.postMessage({ t: 'codec', name, pt });
  }
  get law() { return this._codec.law; }

  open(port, host = '0.0.0.0') {
    return new Promise((res, rej) => {
      this._opening = { res, rej };
      this._w.postMessage({ t: 'open', port, host });
    });
  }
  setRemote(addr, port) { this._remote = { addr, port }; this._w.postMessage({ t: 'remote', addr, port }); }

  /** Queue audio: the worker sends it, a packet's worth per packet received. */
  send(f32) {
    const oct = this._codec.encode(f32);
    this.emit('sent', oct);
    this._w.postMessage({ t: 'send', octets: oct });
  }

  /** Close the socket; resolves with the send queue's figures. */
  close() {
    if (this._closed) return this._closed;
    this._closed = new Promise((res) => {
      this._closing = res;
      try { this._w.postMessage({ t: 'close' }); } catch (_) { res(null); }
      setTimeout(() => res(null), 1000);
    }).then((tx) => { this.txStats = tx; this._w.terminate(); return tx; });
    return this._closed;
  }

  _onMessage(m) {
    if (m.t === 'audio') {
      this.stats = m.stats; this.queued = m.queued;
      const octets = Buffer.from(m.octets.buffer, m.octets.byteOffset, m.octets.length);
      this.emit('audio', this._codec.decode(octets), octets);
    } else if (m.t === 'out') process.stdout.write(m.s);
    else if (m.t === 'opened') { this.port = m.port; const o = this._opening; this._opening = null; if (o) o.res(); }
    else if (m.t === 'openFailed') { const o = this._opening; this._opening = null; if (o) o.rej(new Error(m.message)); }
    else if (m.t === 'error') this.emit('error', new Error(m.message));
    else if (m.t === 'closed') { if (this._closing) this._closing(m.tx); }
  }
}

module.exports = { RtpThread };
