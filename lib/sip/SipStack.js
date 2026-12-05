'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// SIP over UDP and TCP, both roles, many calls at once. The answering half grew
// out of synthmodem's SipServer (GPL-2.0-or-later, same author; see NOTICE); the
// calling half (INVITE out, digest, CANCEL) is new.
//
// Tolerance is the brief: requests are answered on the address and port they
// came from (a NAT's), any Request-URI is accepted, and in-dialog requests to a
// caller go back the way its INVITE came.

const dgram = require('dgram');
const net = require('net');
const { EventEmitter } = require('events');
const P = require('./SipParser');
const digest = require('./digest');

const T1 = 500, T2 = 4000, TIMER_B = 32000;
const ALLOW = 'INVITE, ACK, BYE, CANCEL, OPTIONS, INFO, UPDATE';
const MAX_MSG = 64 * 1024;

const isIPv4 = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s || '');

/** `<sip:u@h:p;x>` or `sip:u@h:p` → { uri, host, port } */
function uriTarget(v) {
  const m = /<([^>]+)>/.exec(v || '');
  const uri = (m ? m[1] : String(v || '').split(';')[0]).trim();
  const hp = /^sips?:(?:[^@]*@)?([^;:>?]+)(?::(\d+))?/i.exec(uri);
  return hp ? { uri, host: hp[1], port: hp[2] ? +hp[2] : 5060 } : null;
}

class SipStack extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.host  bind address
   * @param {number} o.port
   * @param {(peer:string)=>string} o.publicHost  the address to advertise to a peer
   * @param {string} [o.userAgent]
   * @param {(msg:object, src:object)=>boolean} [o.drop]  true = ignore silently
   * @param {(addr:string)=>boolean} [o.allowed]  may an in-dialog request go here?
   * @param {(dir:string, text:string, peer:object)=>void} [o.trace]  every message, for a tool
   */
  constructor(o) {
    super();
    this.o = { userAgent: 'SynthLink', drop: () => false, allowed: () => true, ...o };
    this._udp = null; this._tcp = null; this._conns = new Map();
    this._server = new Map();   // callId → ServerCall
    this._client = new Map();   // callId → ClientCall
  }

  get port() { return this.o.port; }

  async start() {
    this._udp = dgram.createSocket('udp4');
    this._udp.on('message', (m, r) => this._raw(m, { addr: r.address, port: r.port, transport: 'udp' }));
    this._udp.on('error', (e) => this.emit('error', e));
    await new Promise((res, rej) => { this._udp.once('error', rej); this._udp.bind(this.o.port, this.o.host, res); });
    this.o.port = this._udp.address().port;
    this._tcp = net.createServer((s) => this._adopt(s, s.remoteAddress.replace(/^::ffff:/, ''), s.remotePort));
    this._tcp.on('error', (e) => this.emit('error', e));
    await new Promise((res, rej) => { this._tcp.once('error', rej); this._tcp.listen(this.o.port, this.o.host, res); });
  }

  async stop() {
    for (const c of [...this._server.values(), ...this._client.values()]) c._end('shutdown');
    for (const s of this._conns.values()) s.destroy();
    this._conns.clear();
    await Promise.all([
      new Promise((r) => (this._udp ? this._udp.close(r) : r())),
      new Promise((r) => (this._tcp ? this._tcp.close(r) : r())),
    ]);
  }

  // ─── Transport ───────────────────────────────────────────────────────────

  _adopt(sock, addr, port) {
    const key = `${addr}:${port}`;
    this._conns.set(key, sock);
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > MAX_MSG * 2) { sock.destroy(); return; }
      for (;;) {
        while (buf.length >= 2 && buf[0] === 13 && buf[1] === 10) buf = buf.subarray(2);   // keep-alive CRLFs
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const cl = /\r\n(?:content-length|l)\s*:\s*(\d+)/i.exec(buf.subarray(0, end).toString('latin1'));
        const total = end + 4 + (cl ? +cl[1] : 0);
        if (buf.length < total) return;
        const one = buf.subarray(0, total); buf = buf.subarray(total);
        this._raw(one, { addr, port, transport: 'tcp', sock });
      }
    });
    sock.on('close', () => this._conns.delete(key));
    sock.on('error', () => {});
  }

  _tcpTo(addr, port) {
    const key = `${addr}:${port}`;
    let s = this._conns.get(key);
    if (s && !s.destroyed) return s;
    s = net.connect(port, addr);
    this._adopt(s, addr, port);
    return s;
  }

  _send(msg, to) {
    const buf = msg.toBuffer();
    if (this.o.trace) this.o.trace('send', buf.toString('utf8'), to);
    if (to.transport === 'tcp') { (to.sock && !to.sock.destroyed ? to.sock : this._tcpTo(to.addr, to.port)).write(buf); return; }
    if (this._udp) this._udp.send(buf, to.port, to.addr, () => {});
  }

  _raw(buf, src) {
    if (buf.length <= 4 || buf.length > MAX_MSG) return;
    if (this.o.trace) this.o.trace('recv', buf.toString('utf8'), src);
    const msg = P.parse(buf);
    if (!msg || !msg.getHeader('call-id') || !msg.getHeader('cseq')) return;
    if (msg.isRequest) {
      if (this.o.drop(msg, src)) return;
      this._request(msg, src);
    } else {
      const c = this._client.get(msg.getHeader('call-id')) || this._server.get(msg.getHeader('call-id'));
      if (c) c._response(msg, src);
    }
  }

  // ─── Requests in ─────────────────────────────────────────────────────────

  _request(msg, src) {
    // Received/rport on the top Via, as the response goes back to the source.
    const vias = msg.getHeaders('via');
    if (!vias.length) return;
    let top = vias[0];
    if (!/;\s*received=/i.test(top)) top += `;received=${src.addr}`;
    top = /;\s*rport(?=;|$)/i.test(top) ? top.replace(/;\s*rport(?=;|$)/i, `;rport=${src.port}`) : top;
    vias[0] = top;
    msg.headers.via = vias.length === 1 ? vias[0] : vias;
    msg.rawHeaders = msg.rawHeaders.filter((h) => h.name.toLowerCase() !== 'via' && h.name !== 'v');
    msg.rawHeaders.unshift({ name: 'Via', value: vias.length === 1 ? vias[0] : vias });

    const reply = (code, reason, extra = {}, body = '') =>
      this._send(P.buildResponse(msg, code, reason, { 'User-Agent': this.o.userAgent, ...extra }, body), src);
    const id = msg.getHeader('call-id');
    const sc = this._server.get(id), cc = this._client.get(id);
    switch (msg.method) {
      case 'INVITE':
        // A new INVITE on a Call-ID we refused (a challenge answered) is a new call.
        if (sc && (sc.state === 'rejected' || sc.state === 'ended') && msg.cseqParsed.seq > sc.invite.cseqParsed.seq) {
          sc._end('superseded'); this._server.delete(id);
          return this._newCall(msg, src, reply);
        }
        if (sc) return sc._invite(msg, src);
        if (cc) return cc._reinvite(msg, src, reply);
        if (msg.toParsed.tag) return reply(481, 'Call/Transaction Does Not Exist');
        return this._newCall(msg, src, reply);
      case 'ACK': if (sc) sc._ack(msg); return;
      case 'BYE':
        if (sc || cc) { reply(200, 'OK'); (sc || cc)._end('far end hung up'); return; }
        return reply(481, 'Call/Transaction Does Not Exist');
      case 'CANCEL':
        if (sc) return sc._cancel(msg, src, reply);
        return reply(481, 'Call/Transaction Does Not Exist');
      case 'OPTIONS': return reply(200, 'OK', { Allow: ALLOW, Accept: 'application/sdp' });
      // Accepted and forgotten: an ATA pointed at us as its proxy registers first.
      case 'REGISTER': return reply(200, 'OK', { Contact: msg.getHeader('contact') || '*', Expires: '3600' });
      case 'INFO': case 'UPDATE': case 'NOTIFY':
        return (sc || cc) ? reply(200, 'OK') : reply(481, 'Call/Transaction Does Not Exist');
      default: return reply(405, 'Method Not Allowed', { Allow: ALLOW });
    }
  }

  _newCall(msg, src, reply) {
    const call = new ServerCall(this, msg, src);
    this._server.set(call.callId, call);
    reply(100, 'Trying');
    this.emit('invite', call);
  }

  // ─── Requests out ────────────────────────────────────────────────────────

  /**
   * Place a call.
   * @param {object} o
   * @param {string} o.requestUri       e.g. sip:18002273425@sip.example.com
   * @param {object} o.from             { user, domain }
   * @param {object} o.hop              { addr, port, transport } the first hop, resolved
   * @param {object} [o.auth]           { user, pass }
   * @param {(localAddr:string)=>string} o.sdp  the offer, given our address
   * @param {number} [o.ringMs]         give up on no answer
   */
  invite(o) {
    const call = new ClientCall(this, o);
    this._client.set(call.callId, call);
    call._start();
    return call;
  }

  _via(transport, hop, branch) {
    return `SIP/2.0/${transport.toUpperCase()} ${this.o.publicHost(hop.addr)}:${this.o.port};branch=${branch};rport`;
  }
  _contact(transport, peer) {
    return `<sip:synthlink@${this.o.publicHost(peer)}:${this.o.port}${transport === 'tcp' ? ';transport=tcp' : ''}>`;
  }
  _forget(call) {
    // Only this call: a challenged INVITE's successor shares its Call-ID.
    if (this._server.get(call.callId) === call) this._server.delete(call.callId);
    if (this._client.get(call.callId) === call) this._client.delete(call.callId);
  }
}

// ─── A call we answer ──────────────────────────────────────────────────────

class ServerCall extends EventEmitter {
  constructor(stack, msg, src) {
    super();
    this.stack = stack; this.invite = msg; this.src = src;
    this.callId = msg.getHeader('call-id');
    this.localTag = P.generateTag();
    this.from = msg.fromParsed; this.to = msg.toParsed;
    this.requestUri = msg.requestUri;
    this.userAgent = msg.getHeader('user-agent') || '';
    this.offer = P.parseSdp(msg.body);
    this.state = 'early';
    this.localSeq = Math.floor(Math.random() * 10000);
    this.routes = msg.getHeaders('record-route');
    this.remoteTarget = (uriTarget(msg.getHeader('contact')) || { uri: this.from.uri }).uri;
    this._last = null; this._timer = null;
  }

  _respond(code, reason, extra = {}, body = '') {
    const to = this.invite.getHeader('to');
    const r = P.buildResponse(this.invite, code, reason, {
      To: /;\s*tag=/i.test(to) ? to : `${to};tag=${this.localTag}`,
      'User-Agent': this.stack.o.userAgent, ...extra }, body);
    if (code >= 101 && code < 300) r.setHeader('Contact', this.stack._contact(this.src.transport, this.src.addr));
    if (this.routes.length && code >= 101 && code < 300) r.setHeader('Record-Route', this.routes);
    this._last = r;
    this.stack._send(r, this.src);
    return r;
  }

  ringing() { if (this.state === 'early') this._respond(180, 'Ringing'); }

  /** 200 OK with our SDP; retransmitted until the ACK. */
  answer(sdp) {
    if (this.state !== 'early') return;
    this.state = 'answered';
    this.sdp = sdp;
    const ok = this._respond(200, 'OK', { 'Content-Type': 'application/sdp', Allow: ALLOW }, sdp);
    let wait = T1, spent = 0;
    const again = () => {
      spent += wait;
      if (this.state !== 'answered') return;
      if (spent >= TIMER_B) { this._end('no ACK'); return; }
      if (this.src.transport === 'udp') this.stack._send(ok, this.src);
      wait = Math.min(wait * 2, T2);
      this._timer = setTimeout(again, wait);
    };
    this._timer = setTimeout(again, wait);
  }

  reject(code, reason, extra = {}) {
    if (this.state !== 'early') return;
    this.state = 'rejected';
    this._respond(code, reason, extra);
    // Hold the dialog briefly so the ACK for this final response finds us.
    this._timer = setTimeout(() => this._end(`rejected ${code}`), 5000);
  }

  _invite(msg, src) {
    if (msg.cseqParsed.seq === this.invite.cseqParsed.seq) { if (this._last) this.stack._send(this._last, src); return; }
    if (this.state !== 'confirmed') return;
    // A re-INVITE (an ATA's fax detector, a hold): the same answer, the new address.
    this.reOffer = P.parseSdp(msg.body);
    const prev = this.invite; this.invite = msg;
    this.emit('reinvite', this.reOffer);
    this._respond(200, 'OK', { 'Content-Type': 'application/sdp', Allow: ALLOW }, this.sdp || '');
    this.invite = prev;
  }

  _ack() {
    if (this.state === 'answered') {
      clearTimeout(this._timer); this._timer = null;
      this.state = 'confirmed';
      this.emit('ack');
    } else if (this.state === 'rejected') {
      clearTimeout(this._timer); this._end('rejected');
    }
  }

  _cancel(msg, src, reply) {
    reply(200, 'OK');
    if (this.state !== 'early') return;
    this._respond(487, 'Request Terminated');
    this.state = 'rejected';
    this._end('cancelled');
  }

  _response(msg) {
    if (msg.cseqParsed.method === 'BYE' && this._bye) this._bye.done(msg);
  }

  /** Hang up: BYE if the call is up, a final refusal if it is not. */
  hangup() {
    if (this.state === 'early') { this.reject(480, 'Temporarily Unavailable'); return; }
    if (this.state === 'answered' || this.state === 'confirmed') {
      const req = new P.SipMessage();
      req.isRequest = true; req.method = 'BYE'; req.requestUri = this.remoteTarget;
      const branch = P.generateBranch();
      req.setHeader('Via', this.stack._via(this.src.transport, this.src, branch));
      req.setHeader('Max-Forwards', '70');
      if (this.routes.length) req.setHeader('Route', this.routes);
      req.setHeader('From', `${this.invite.getHeader('to').replace(/;\s*tag=[^;]*/i, '')};tag=${this.localTag}`);
      req.setHeader('To', this.invite.getHeader('from'));
      req.setHeader('Call-ID', this.callId);
      req.setHeader('CSeq', `${++this.localSeq} BYE`);
      req.setHeader('User-Agent', this.stack.o.userAgent);
      this._bye = retransmit(this.stack, req, this.src, () => {});
    }
    this._end('hung up');
  }

  _end(why) {
    if (this.state === 'ended') return;
    const was = this.state;
    this.state = 'ended';
    clearTimeout(this._timer);
    // Kept a little while so retransmissions and the BYE's answer find the call.
    setTimeout(() => this.stack._forget(this), 8000).unref();
    if (was !== 'ended') this.emit('ended', why);
  }
}

/** Send a non-INVITE request, retransmitting on UDP until a final answer or Timer F. */
function retransmit(stack, req, to, onFinal) {
  let wait = T1, spent = 0, done = false, timer = null;
  const send = () => {
    if (done) return;
    stack._send(req, to);
    if (to.transport !== 'udp') return;
    timer = setTimeout(() => { spent += wait; wait = Math.min(wait * 2, T2); if (spent < TIMER_B) send(); else finish(null); }, wait);
  };
  const finish = (msg) => { if (done) return; done = true; clearTimeout(timer); onFinal(msg); };
  send();
  return { done: (msg) => { if (msg.statusCode >= 200) finish(msg); }, req };
}

// ─── A call we place ───────────────────────────────────────────────────────

class ClientCall extends EventEmitter {
  constructor(stack, o) {
    super();
    this.stack = stack; this.o = o;
    this.hop = o.hop;
    this.callId = P.generateCallId(stack.o.publicHost(o.hop.addr));
    this.localTag = P.generateTag();
    this.seq = 1 + Math.floor(Math.random() * 1000);
    this.state = 'calling';
    this.remoteTag = ''; this.routes = []; this.remoteTarget = o.requestUri;
    this._authTried = false; this._timer = null; this._ringTimer = null;
    this._provisional = false; this._cancelled = false;
    this.localAddr = stack.o.publicHost(o.hop.addr);
  }

  _fromHeader() {
    const f = this.o.from;
    return `<sip:${f.user}@${f.domain}>;tag=${this.localTag}`;
  }

  _build(method, { uri = this.o.requestUri, seq = this.seq, branch = P.generateBranch(), to } = {}) {
    const req = new P.SipMessage();
    req.isRequest = true; req.method = method; req.requestUri = uri;
    req.setHeader('Via', this.stack._via(this.hop.transport, this.hop, branch));
    req.setHeader('Max-Forwards', '70');
    if (this.routes.length && method !== 'CANCEL') req.setHeader('Route', this.routes);
    req.setHeader('From', this._fromHeader());
    req.setHeader('To', to || `<${this.o.requestUri}>${this.remoteTag ? ';tag=' + this.remoteTag : ''}`);
    req.setHeader('Call-ID', this.callId);
    req.setHeader('CSeq', `${seq} ${method}`);
    req.setHeader('User-Agent', this.stack.o.userAgent);
    return req;
  }

  _start() {
    this._sendInvite(null);
    this._ringTimer = setTimeout(() => this.cancel('no answer'), this.o.ringMs || 60000);
  }

  _sendInvite(authHeader) {
    const req = this._build('INVITE');
    req.setHeader('Contact', this.stack._contact(this.hop.transport, this.hop.addr));
    req.setHeader('Allow', ALLOW);
    if (authHeader) req.setHeader(authHeader[0], authHeader[1]);
    req.setHeader('Content-Type', 'application/sdp');
    req.body = this.o.sdp(this.localAddr);
    this.inviteReq = req;
    this.inviteBranch = req.topVia.params.branch;
    let wait = T1, spent = 0;
    const send = () => {
      this.stack._send(req, this.hop);
      if (this.hop.transport !== 'udp') { this._timer = setTimeout(() => this._fail(408, 'no response'), TIMER_B); return; }
      this._timer = setTimeout(() => {
        spent += wait; wait *= 2;
        if (this._provisional || this.state !== 'calling') return;
        if (spent >= TIMER_B) this._fail(408, 'no response'); else send();
      }, wait);
    };
    send();
  }

  _ackNon2xx(msg) {
    const ack = this._build('ACK', { seq: this.inviteReq.cseqParsed.seq, branch: this.inviteBranch, to: msg.getHeader('to') });
    ack.setHeader('Via', this.inviteReq.getHeader('via'));
    ack.requestUri = this.inviteReq.requestUri;
    if (this.inviteReq.getHeader('route')) ack.setHeader('Route', this.inviteReq.getHeaders('route'));
    this.stack._send(ack, this.hop);
  }

  _ack2xx() {
    const ack = this._build('ACK', { uri: this.remoteTarget, seq: this.inviteReq.cseqParsed.seq });
    this.stack._send(ack, this._inDialogHop());
  }

  /** In-dialog requests follow the route set or the Contact, when either is reachable; else the first hop. */
  _inDialogHop() {
    const t = uriTarget(this.routes.length ? this.routes[0] : this.remoteTarget);
    if (t && isIPv4(t.host) && this.stack.o.allowed(t.host)) {
      const tcp = /transport=tcp/i.test(t.uri) || this.hop.transport === 'tcp';
      return { addr: t.host, port: t.port, transport: tcp ? 'tcp' : 'udp' };
    }
    return this.hop;
  }

  _response(msg) {
    const m = msg.cseqParsed.method, code = msg.statusCode;
    if (m === 'BYE' || m === 'CANCEL') { if (this._req && this._req.req.cseqParsed.method === m) this._req.done(msg); return; }
    if (m !== 'INVITE') return;
    if (msg.cseqParsed.seq !== this.inviteReq.cseqParsed.seq) return;
    if (code < 200) {
      if (!this._provisional) { this._provisional = true; clearTimeout(this._timer); }
      if (this._cancelled && !this._cancelSent) this._sendCancel();
      if (code > 100) this.emit('progress', code, msg.reasonPhrase, msg.body ? P.parseSdp(msg.body) : null);
      return;
    }
    clearTimeout(this._timer);
    if (code < 300) {
      const tag = msg.toParsed.tag;
      if (this.state === 'up' || this.state === 'ended') {
        if (tag === this.remoteTag || this.state === 'ended') this._ack2xx();
        return;
      }
      this.remoteTag = tag;
      this.routes = msg.getHeaders('record-route').slice().reverse();
      const ct = uriTarget(msg.getHeader('contact'));
      if (ct) this.remoteTarget = ct.uri;
      this._ack2xx();
      clearTimeout(this._ringTimer);
      if (this._cancelled) { this.state = 'up'; this.hangup(); return; }
      this.state = 'up';
      this.emit('answered', P.parseSdp(msg.body));
      return;
    }
    // A final refusal: acknowledge it, then answer a challenge once.
    if (this._lastFinal === msg.getHeader('via') + code) { this._ackNon2xx(msg); return; }
    this._lastFinal = msg.getHeader('via') + code;
    this._ackNon2xx(msg);
    if ((code === 401 || code === 407) && this.o.auth && !this._authTried && !this._cancelled) {
      const ch = digest.pickChallenge(msg.getHeaders(code === 401 ? 'www-authenticate' : 'proxy-authenticate'));
      const v = ch && digest.authorize(ch, { method: 'INVITE', uri: this.o.requestUri, user: this.o.auth.user, pass: this.o.auth.pass });
      if (v) {
        this._authTried = true;
        this._auth = { header: code === 401 ? 'Authorization' : 'Proxy-Authorization', ch };
        this.seq++;
        this._provisional = false;
        this._sendInvite([this._auth.header, v]);
        return;
      }
    }
    // A refused login: challenged again, or forbidden, once credentials were sent.
    const auth = code === 401 || code === 407 || (code === 403 && this._authTried);
    this._fail(code, msg.reasonPhrase, auth ? 'auth' : '');
  }

  _reinvite(msg, src, reply) {
    if (this.state !== 'up') return reply(491, 'Request Pending');
    this.emit('reinvite', P.parseSdp(msg.body));
    reply(200, 'OK', { 'Content-Type': 'application/sdp', Contact: this.stack._contact(this.hop.transport, this.hop.addr) },
          this.inviteReq.body);
  }

  _sendCancel() {
    this._cancelSent = true;
    const c = this._build('CANCEL', { uri: this.inviteReq.requestUri, seq: this.inviteReq.cseqParsed.seq, to: this.inviteReq.getHeader('to') });
    c.setHeader('Via', this.inviteReq.getHeader('via'));
    if (this.inviteReq.getHeader('route')) c.setHeader('Route', this.inviteReq.getHeaders('route'));
    this._req = retransmit(this.stack, c, this.hop, () => {});
  }

  /** Give up before an answer. A 200 that crosses this is acknowledged and hung up. */
  cancel(why = 'cancelled') {
    if (this.state !== 'calling') { if (this.state === 'up') this.hangup(); return; }
    this._cancelled = true;
    if (this._provisional) this._sendCancel();
    clearTimeout(this._ringTimer);
    this._fail(487, why);
  }

  hangup() {
    if (this.state === 'calling') return this.cancel('hung up');
    if (this.state !== 'up') return;
    this.state = 'ending';
    const bye = this._build('BYE', { uri: this.remoteTarget, seq: ++this.seq });
    const hop = this._inDialogHop();
    if (this._auth) {
      const v = digest.authorize(this._auth.ch, { method: 'BYE', uri: this.remoteTarget, user: this.o.auth.user, pass: this.o.auth.pass, nc: 2 });
      if (v) bye.setHeader(this._auth.header, v);
    }
    this._req = retransmit(this.stack, bye, hop, () => {});
    this._end('hung up');
  }

  _fail(code, reason, kind = '') {
    if (this.state === 'ended' || this.state === 'up') return;
    this._end(`failed ${code}`);           // ended first: a listener that hangs up finds nothing to cancel
    this.emit('failed', code, reason, kind);
  }

  _end(why) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    clearTimeout(this._timer); clearTimeout(this._ringTimer);
    setTimeout(() => this.stack._forget(this), 32000).unref();
    this.emit('ended', why);
  }
}

module.exports = { SipStack, ServerCall, ClientCall, uriTarget, retransmit };
