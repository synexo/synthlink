'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// REGISTER (RFC 3261 10) for the saved accounts site.json's sipRegister names, so
// callers reach this server by that account's address. Digest on 401/407, refreshed
// before it lapses, retried with backoff, and unregistered at shutdown.

const P = require('./SipParser');
const digest = require('./digest');
const { retransmit } = require('./SipStack');
const { resolveHop } = require('./outbound');

const ASK_SECONDS = 600;          // the Expires we ask for; the registrar's answer rules
const KEEPALIVE_MS = 25000;       // RFC 5626 CRLF on UDP: a NAT drops a quiet mapping in ~30 s
const RETRY_MS = [30e3, 60e3, 120e3, 300e3, 900e3];

class Registration {
  /**
   * @param {object} svc   lib/sip/index.js's service (stack, publicHost, allowed, withDeadline, log)
   * @param {string} name  the account's name in sipAccounts
   * @param {object} a     the account
   */
  constructor(svc, name, a) {
    this.svc = svc; this.name = name; this.a = a;
    this.domain = a.domain || a.server;
    this.aor = `sip:${a.user}@${this.domain}`;
    this.transport = a.tcp ? 'tcp' : 'udp';
    this.callId = null; this.seq = 1 + Math.floor(Math.random() * 1000);
    this.state = 'idle'; this.expires = 0; this.fails = 0; this.contactHost = null;
    this._timer = null; this._keep = null; this._tx = null; this._authed = false; this._stopping = false;
  }

  async start() {
    try {
      const hp = this.a.proxy ? P_hostPort(this.a.proxy) : { host: this.a.server, port: this.a.port || 5060 };
      this.hop = await resolveHop(this.svc, hp, this.transport);
    } catch (e) { return this._retry(`resolve: ${e.message}`); }
    const stack = this.svc.stack;
    if (!stack) return;
    if (!this.callId) { this.callId = P.generateCallId(stack.o.publicHost(this.hop.addr)); this.tag = P.generateTag(); }
    stack._client.set(this.callId, this);
    this._authed = false;
    this._send(null, ASK_SECONDS);
  }

  _send(auth, expires) {
    const stack = this.svc.stack;
    if (!stack) return;
    const req = new P.SipMessage();
    req.isRequest = true; req.method = 'REGISTER'; req.requestUri = `sip:${this.domain}`;
    req.setHeader('Via', stack._via(this.transport, this.hop, P.generateBranch()));
    req.setHeader('Max-Forwards', '70');
    req.setHeader('From', `<${this.aor}>;tag=${this.tag}`);
    req.setHeader('To', `<${this.aor}>`);
    req.setHeader('Call-ID', this.callId);
    req.setHeader('CSeq', `${++this.seq} REGISTER`);
    const host = this.contactHost || `${stack.o.publicHost(this.hop.addr)}:${stack.port}`;
    req.setHeader('Contact', `<sip:${this.a.user}@${host}${this.transport === 'tcp' ? ';transport=tcp' : ''}>`);
    req.setHeader('Expires', String(expires));
    req.setHeader('User-Agent', stack.o.userAgent);
    if (auth) req.setHeader(auth[0], auth[1]);
    this._expiresAsked = expires;
    this._tx = retransmit(stack, req, this.hop, (msg) => { if (!msg) this._retry('no response'); });
  }

  /** A response on this registration's Call-ID (SipStack routes it here). */
  _response(msg) {
    if (msg.cseqParsed.method !== 'REGISTER' || msg.cseqParsed.seq !== this.seq) return;
    const code = msg.statusCode;
    if (code < 200) return;
    if (this._tx) this._tx.done(msg);
    if (this._stopping) return;
    if ((code === 401 || code === 407) && !this._authed && this.a.user) {
      const ch = digest.pickChallenge(msg.getHeaders(code === 401 ? 'www-authenticate' : 'proxy-authenticate'));
      const v = ch && digest.authorize(ch, { method: 'REGISTER', uri: `sip:${this.domain}`, user: this.a.user, pass: this.a.pass || '' });
      if (v) { this._authed = true; this._auth = [code === 401 ? 'Authorization' : 'Proxy-Authorization', v, ch]; return this._send([this._auth[0], v], this._expiresAsked); }
    }
    if (code >= 300) return this._retry(`${code} ${msg.reasonPhrase}`);
    // Behind NAT the registrar sees another address than ours: register that one.
    const via = msg.topVia && msg.topVia.params;
    const seen = via && via.received && via.rport && via.rport !== true ? `${via.received}:${via.rport}` : null;
    if (seen && seen !== this.contactHost && !this.svc.publicHostSet()) {
      this.contactHost = seen; this._authed = false;
      return this._send(null, ASK_SECONDS);
    }
    this.expires = grantedSeconds(msg, this._expiresAsked);
    if (this.state !== 'registered') this.svc.log('info', `registered ${this.name} (${this.aor}) for ${this.expires} s`);
    this.state = 'registered'; this.fails = 0;
    this._schedule(Math.max(30, this.expires * 0.8) * 1000, () => { this._authed = false; this._send(null, ASK_SECONDS); });
    this._keepalive();
  }

  _retry(why) {
    if (this._stopping) return;
    const ms = RETRY_MS[Math.min(this.fails++, RETRY_MS.length - 1)];
    this.svc.log('warn', `register ${this.name} (${this.aor}) failed: ${why}; again in ${ms / 1000} s`);
    this.state = 'failed';
    this._schedule(ms, () => this.start());
  }

  _schedule(ms, fn) { clearTimeout(this._timer); this._timer = setTimeout(fn, ms); if (this._timer.unref) this._timer.unref(); }

  _keepalive() {
    if (this._keep || this.transport !== 'udp') return;
    this._keep = setInterval(() => { const s = this.svc.stack; if (s && s._udp) s._udp.send(Buffer.from('\r\n\r\n'), this.hop.port, this.hop.addr, () => {}); }, KEEPALIVE_MS);
    if (this._keep.unref) this._keep.unref();
  }

  /** Unregister (Expires 0), best effort; resolves once answered or given up. */
  stop() {
    this._stopping = true;
    clearTimeout(this._timer); clearInterval(this._keep); this._keep = null;
    if (this.state !== 'registered' || !this.svc.stack) return this._end();
    return new Promise((res) => {
      const t = setTimeout(res, 2000); if (t.unref) t.unref();
      const auth = this._auth ? [this._auth[0], digest.authorize(this._auth[2], { method: 'REGISTER', uri: `sip:${this.domain}`, user: this.a.user, pass: this.a.pass || '', nc: 2 })] : null;
      this._send(auth, 0);
      const done = this._tx.done; this._tx.done = (m) => { done(m); clearTimeout(t); res(); };
    }).then(() => this._end());
  }

  _end() {
    this._stopping = true; this.state = 'idle';
    clearTimeout(this._timer); clearInterval(this._keep); this._keep = null;
    const s = this.svc.stack;
    if (s && s._client.get(this.callId) === this) s._client.delete(this.callId);
  }
}

/** The registrar's grant: our Contact's expires=, else Expires:, else what we asked. */
function grantedSeconds(msg, asked) {
  for (const c of msg.getHeaders('contact')) { const m = /;\s*expires\s*=\s*(\d+)/i.exec(c); if (m) return +m[1]; }
  const e = parseInt(msg.getHeader('expires'), 10);
  return Number.isFinite(e) ? e : asked;
}

function P_hostPort(s) { const m = /^(.*):(\d+)$/.exec(s); return m ? { host: m[1], port: +m[2] } : { host: s, port: 5060 }; }

module.exports = { Registration, grantedSeconds };
