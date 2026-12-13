'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// One inbound SIP call: our modem answers, the caller picks a board from the
// menu, and each dial enters server.js's own session handler through a
// VirtualSocket — so every limit, policy, log line and counter a web call has,
// this call has too, from the same code.

const { EventEmitter } = require('events');
const { Rtp } = require('./Rtp');
const { ModemLeg } = require('./ModemLeg');
const { Menu } = require('./menu');
const sdp = require('./sdp');

const NO_RTP_MS = 5000;

/** What server.js's connection handler sees in place of a WebSocket. */
class VirtualSocket extends EventEmitter {
  constructor(call) {
    super();
    this.call = call;
    this.sipCaller = true;
    this.OPEN = 1; this.CLOSED = 3; this.readyState = 1;
    this.bps = call.leg.info ? call.leg.info.bps : 0;
  }
  get txPending() { return this.call.leg.txPending; }
  send(data) {
    if (this.readyState !== 1) return;
    if (typeof data === 'string') { let m; try { m = JSON.parse(data); } catch (_) { return; } this.call._fromSession(this, m); return; }
    this.call.leg.write(data);
  }
  close() { this._closed('closed'); }
  pause() {} resume() {}
  _closed(why) {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    setImmediate(() => this.emit('close', 1000, why));
  }
}

class InboundCall extends EventEmitter {
  /**
   * @param {object} svc   the service (lib/sip/index.js)
   * @param {import('./SipStack').ServerCall} sc
   */
  constructor(svc, sc) {
    super();
    this.svc = svc; this.sc = sc;
    this.src = sc.src.addr;
    this.id = `sip-${sc.callId.slice(0, 10)}`;
    this.rtp = null; this.leg = null; this.vws = null; this.ended = false;
  }

  async setup() {
    const want = sdp.pick(this.sc.offer);
    if (!want) { this.sc.reject(488, 'Not Acceptable Here'); return this.end('no G.711 offered'); }
    this.rtp = new Rtp({ codec: want.codec, allowed: (a) => a === this.src || this.svc.allowed(a), sim: this.svc.sim });
    try { await this.rtp.open(this.svc.rtpPorts[0], this.svc.rtpPorts[1], this.svc.bindHost); }
    catch (e) { this.sc.reject(503, 'Service Unavailable'); return this.end(e.message); }
    if (this.ended) return this.rtp.close();
    this.rtp.setRemote(want.addr, want.port);
    this.sc.on('reinvite', (o) => { const p = sdp.pick(o); if (p) this.rtp.setRemote(p.addr, p.port); });
    this.sc.on('ack', () => this._start());
    this.sc.on('ended', (why) => this.end(why));
    this.sc.ringing();
    this.sc.answer(sdp.answer(this.svc.publicHost(this.src), this.rtp.port, want.codec));
  }

  _start() {
    if (this.ended || this.leg) return;
    this.leg = new ModemLeg('answer', this.rtp, { jitterMs: this.svc.jitterMs });
    this.leg.on('connected', (info) => this._connected(info));
    this.leg.on('data', (buf) => this._fromCaller(buf));
    this.leg.on('txblock', () => { if (this.vws) this.vws.emit('txblock'); });
    this.leg.on('end', (why) => this.hangup(why));
    this.leg.start();
    if (this.svc.sim) this.svc.log('warn', `${this.id} SIMULATED INTERNET on this call: ${require('./netsim').describe(this.svc.sim)}`);
    this.svc.log('info', `${this.id} ${this.src} answered (${this.rtp.codecName}${this.sc.userAgent ? ', ' + this.sc.userAgent.slice(0, 40) : ''})`);
    // A scanner answers nothing; a real caller's ATA sends audio at once.
    this._noRtp = setTimeout(() => { if (!this.rtp.stats.rxPackets) this.hangup('no audio'); }, NO_RTP_MS);
  }

  _connected(info) {
    const ec = info.errorControl && info.errorControl !== 'NONE' ? `/${info.errorControl}${info.compression ? '/' + info.compression : ''}` : '';
    this.connectText = `CONNECT ${Math.floor(info.bps)}${ec}`;
    this.svc.log('info', `${this.id} ${this.src} ${info.protocol} ${Math.floor(info.bps)} bps${ec}`);
    this.menu = new Menu({
      brand: this.svc.brand(),
      boards: () => this.svc.boards(),
      send: (t) => this.leg.write(Buffer.from(t, 'latin1')),
      dial: (dest) => this._dial(dest),
      hangup: () => setTimeout(() => this.hangup('caller quit'), 1500),
      sipDials: () => this.svc.dialsAllowed(),
    });
    this.menu.show(this.connectText);
  }

  _fromCaller(buf) {
    if (this.vws && this.vws.readyState === 1) { this.vws.emit('message', Buffer.from(buf), true); return; }
    if (this.menu) this.menu.feed(buf);
  }

  /** A board chosen: hand the call to server.js's session handler. */
  _dial(dest) {
    const vws = this.vws = new VirtualSocket(this);
    this.svc.onCaller(vws, {
      socket: { remoteAddress: this.src },
      headers: { 'user-agent': `SIP ${this.sc.userAgent || ''}`.trim() },
    });
    if (vws.readyState !== 1) { this._back(vws); return; }     // refused outright: the session ceiling
    const m = /^(.*?)(?::(\d+))?$/.exec(dest);
    const sip = /^sips?:/i.test(dest);
    vws.emit('message', Buffer.from(JSON.stringify({
      type: 'dial', host: sip ? dest : m[1], port: sip ? 0 : +(m[2] || 23), cols: 80, rows: 24, link: 'data',
    })), false);
  }

  /** What the session says back: the call's progress and its end. */
  _fromSession(vws, m) {
    if (vws !== this.vws || !this.menu) return;
    const say = (t) => this.leg.write(Buffer.from(t + '\r\n', 'latin1'));
    if (m.type === 'busy') { say('BUSY'); this._back(vws); }
    else if (m.type === 'closed') { say('\r\nNO CARRIER'); this._back(vws); }
    else if (m.type === 'status' && m.level === 'error') say(String(m.text).replace(/[^\x20-\x7e]/g, ''));
  }

  _back(vws) {
    vws._closed('done');
    if (this.vws === vws) this.vws = null;
    if (!this.ended && this.menu) setTimeout(() => { if (!this.ended && !this.vws) this.menu.show(); }, 500);
  }

  hangup(why) {
    if (this.ended || this._releasing) return;
    this._releasing = true;
    const bye = () => { if (this.ended) return; this.sc.hangup(); this.end(why); };
    if (this.leg) this.leg.hangup(bye); else bye();
  }

  end(why) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this._noRtp);
    if (this.vws) { this.vws._closed(why); this.vws = null; }
    if (this.leg) this.leg.end(why);
    if (this.rtp) this.rtp.close();
    if (this.sc.state !== 'ended') this.sc.hangup();
    this.svc.log('info', `${this.id} ${this.src} ended: ${why}${this.leg && this.leg.jitterText() ? '; ' + this.leg.jitterText() : ''}` +
      (this.svc.sim ? `; simulated internet lost ${this.rtp.simLost}` : ''));
    this.emit('ended', why);
  }
}

module.exports = { InboundCall, VirtualSocket };
