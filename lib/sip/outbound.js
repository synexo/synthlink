'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// A board reached by SIP, shaped like the net.Socket server.js opens to a telnet
// board: 'connect' at the far modem's CONNECT, 'data', 'close', 'error', write(),
// destroy(). Our modem calls; the dial string supplies the account, if any.

const { EventEmitter } = require('events');
const dns = require('dns');
const { Rtp } = require('./Rtp');
const { ModemLeg } = require('./ModemLeg');
const sdp = require('./sdp');

const HIGH = 4096, LOW = 1024;
const isIPv4 = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
const enc = (s) => String(s).replace(/[^A-Za-z0-9._~+*#!$'()-]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));

/** The first hop: an address literal, else SRV, else the name's A record — through the address policy. */
async function resolveHop(svc, { host, port }, transport) {
  let target = { name: host, port };
  if (!isIPv4(host)) {
    const srv = await svc.withDeadline(dns.promises.resolveSrv(`_sip._${transport}.${host}`)).catch(() => null);
    if (srv && srv.length) {
      srv.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
      target = { name: srv[0].name, port: srv[0].port };
    }
  }
  let addr = target.name;
  if (!isIPv4(addr)) {
    const list = await svc.withDeadline(dns.promises.lookup(addr, { all: true, family: 4 })).catch((e) => { throw Object.assign(new Error(`lookup ${addr}: ${e.code || e.message}`), { code: e.code || 'EAI_FAIL' }); });
    if (!list.length) throw Object.assign(new Error(`no address for ${addr}`), { code: 'ENOTFOUND' });
    addr = list[0].address;
  }
  if (!svc.allowed(addr)) throw Object.assign(new Error(`${addr} refused by the address policy`), { code: 'EBLOCKED' });
  return { addr, port: target.port, transport };
}

class SipBoard extends EventEmitter {
  /**
   * @param {object} svc  the service
   * @param {object} d    a parsed dial string (public/sipdial.js)
   * @param {object} [o]  { onStatus(text), protocols, v34Rate, v8, v42, comp } (ModemLeg's, callOffer)
   */
  constructor(svc, d, o = {}) {
    super();
    this.svc = svc; this.d = d; this.onStatus = o.onStatus || (() => {});
    this.protocols = o.protocols || null; this.v34Rate = o.v34Rate; this.v8 = o.v8; this.v42 = o.v42; this.comp = o.comp;
    this.isSip = true; this.destroyed = false; this.writableNeedDrain = false;
    this.call = null; this.rtp = null; this.leg = null; this.info = null;
    this._connected = false;
  }

  setNoDelay() {} pause() {} resume() {} isPaused() { return false; }

  async start() {
    const d = this.d;
    try {
      const hop = await this._resolve(d.proxy || { host: d.host, port: d.port });
      if (this.destroyed) return;
      this.rtp = new Rtp({ codec: 'PCMU', allowed: (a) => a === hop.addr || this.svc.allowed(a), sim: this.svc.sim || null });
      await this.rtp.open(this.svc.rtpPorts[0], this.svc.rtpPorts[1], this.svc.bindHost);
      if (this.destroyed) { this.rtp.close(); return; }
      const requestUri = `sip:${enc(d.target)}@${d.host}${d.port !== 5060 ? ':' + d.port : ''}`;
      const from = d.user ? { user: enc(d.user), domain: d.domain || d.host } : { user: 'anonymous', domain: 'anonymous.invalid' };
      this.onStatus(`calling ${d.target}@${d.host}…`);
      const call = this.call = this.svc.stack.invite({
        requestUri, from, hop, ringMs: this.svc.ringMs,
        auth: d.user && d.pass ? { user: d.user, pass: d.pass } : null,
        sdp: (addr) => sdp.offer(this.svc.publicHost(hop.addr) || addr, this.rtp.port),
      });
      call.on('progress', (code) => this.onStatus(code === 183 ? 'ringing (early media)' : 'ringing'));
      call.on('answered', (ans) => this._answered(ans));
      call.on('failed', (code, reason, kind) => {
        if (kind === 'auth' && d.pass) this.svc.authFailed(d.host);
        this._fail(`SIP${code}`, `${code} ${reason || ''}`.trim());
      });
      call.on('ended', (why) => { if (this._connected || this.leg) this._close(why); });
    } catch (e) {
      this._fail(e.code || 'ESIP', e.message);
    }
  }

  _resolve(hp) { return resolveHop(this.svc, hp, this.d.transport); }

  _answered(ans) {
    const p = sdp.pick(ans);
    if (!p) { this.call.hangup(); return this._fail('SIP488', 'no G.711 in the answer'); }
    if (p.codec !== this.rtp.codecName) this.rtp.setCodec(p.codec);
    this.rtp.setRemote(p.addr, p.port);
    this.onStatus('answered: modem training');
    const leg = this.leg = new ModemLeg('originate', this.rtp, { protocols: this.protocols, v34Rate: this.v34Rate, v8: this.v8, v42: this.v42, comp: this.comp, jitterMs: this.svc.jitterMs || 0 });
    this.emit('leg', leg);
    leg.on('phase', (ph) => { if (ph && ph.signal) this.onStatus(`${ph.protocol || ''} ${ph.signal}`.trim()); });
    leg.on('connected', (info) => {
      this.info = info; this._connected = true;
      this.emit('connect');
    });
    leg.on('data', (buf) => this.emit('data', buf));
    leg.on('txblock', () => { if (this.writableNeedDrain && leg.txPending <= LOW) { this.writableNeedDrain = false; this.emit('drain'); } });
    leg.on('end', (why) => { if (this._connected) this._close(why); else this._fail('ENOCARRIER', why); });
    leg.start();
  }

  write(buf) {
    if (!this.leg || this.destroyed) return false;
    this.leg.write(buf);
    if (this.leg.txPending > HIGH) this.writableNeedDrain = true;
    return !this.writableNeedDrain;
  }

  get txPending() { return this.leg ? this.leg.txPending : 0; }

  _fail(code, msg) {
    if (this.destroyed) return;
    const e = Object.assign(new Error(msg), { code });
    this.emit('error', e);
    this._close(msg);
  }

  _close(why) {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.leg) this.leg.end(why);
    if (this.call) this.call.hangup();
    if (this.rtp) this.rtp.close();
    this.svc._outboundDone(this);
    setImmediate(() => this.emit('close'));          // as net.Socket's: after whoever closed it
  }

  destroy() {
    if (this.destroyed || this._releasing) return;
    if (!this.leg || !this._connected) { this._close('destroyed'); return; }
    this._releasing = true;
    this.leg.hangup(() => this._close('destroyed'));
  }
}

module.exports = { SipBoard, resolveHop };
