'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// SIP for server.js: inbound callers answered by our modem and handed a menu,
// and boards reached by SIP dial strings. Off unless config/site.json says
// sipEnabled; nothing here binds a port until start().

const site = require('../site');
const netguard = require('../netguard');
const logger = require('../log');
const bbslist = require('../bbslist');
const { SipStack } = require('./SipStack');
const { InboundCall } = require('./inbound');
const { SipBoard } = require('./outbound');
const { localAddressFor } = require('./host');
const accounts = require('./accounts');
const { Registration } = require('./register');

// User agents of the common SIP scanners: answered with silence, which is all a
// scanner should ever learn about this port.
const SCANNERS = /friendly-scanner|sipvicious|sipcli|sip-scan|sundayddr|iwar|sipsak|pplsip|vaxsipuseragent|smap/i;
const INVITES_PER_MINUTE = 10;      // per source; a person redialling never gets near it
const AUTH_LOCK_MS = 60 * 60 * 1000;

let stack = null, onCaller = null, registrations = [];
const inbound = new Set(), outbound = new Set();
const recentInvites = new Map();     // source → [ms, …]
const authFails = new Map();         // host → [ms, …]
let nextDialAt = 0;

const cfg = () => site.config();
function log(level, msg) { (level === 'warn' ? logger.warn : logger.info)('sip', msg); }

function parseHostPort(s, defPort) {
  const m = /^(.*):(\d+)$/.exec(s);
  return m ? { host: m[1], port: +m[2] } : { host: s, port: defPort };
}
function rtpPorts() { const [lo, hi] = cfg().sipRtpPorts.split('-').map(Number); return [lo, hi]; }

/** The address to advertise to a peer: configured, else worked out from this host's interfaces. */
function publicHost(peer) { return cfg().sipPublicHost || localAddressFor(peer); }

function allowed(addr) { return netguard.addressAllowed(addr).ok; }

function withDeadline(p) {
  const ms = cfg().resolveTimeoutMs || 0;
  if (!ms) return p;
  return Promise.race([p, new Promise((_, rej) => { const t = setTimeout(() => rej(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), ms); t.unref(); })]);
}

/** The boards the menu offers: the directory as the web page sees it. */
function boards() {
  try { const d = bbslist.directory(); return [...d.curated, ...d.guide].map((e) => ({ name: e.name, host: e.host, port: e.port === 'sip' ? 'sip' : parseInt(e.port, 10) || 23 })); }
  catch (_) { return []; }
}

function recent(map, key, windowMs) {
  const now = Date.now();
  const list = (map.get(key) || []).filter((t) => now - t < windowMs);
  map.set(key, list);
  if (map.size > 10000) for (const [k, v] of map) if (!v.length || now - v[v.length - 1] > windowMs) map.delete(k);
  return list;
}

function drop(msg, src) {
  return SCANNERS.test(msg.getHeader('user-agent') || '') || SCANNERS.test(msg.getHeader('from') || '');
}

/** Who a call counts against: its source, or behind a registrar we use, its From. */
function callerKey(sc) {
  const src = sc.src.addr;
  if (!registrations.some((r) => r.hop && r.hop.addr === src)) return src;
  const f = /<?sips?:([^>;]+)/i.exec(sc.invite.getHeader('from') || '');
  return `${src}/${f ? f[1].toLowerCase() : '?'}`;
}

function onInvite(sc) {
  const src = callerKey(sc), c = cfg();
  const hits = recent(recentInvites, src, 60000);
  hits.push(Date.now());
  const mine = [...inbound].filter((x) => x.key === src).length;
  if (!c.sipAnswerCalls || hits.length > INVITES_PER_MINUTE || inbound.size >= c.sipMaxCalls || mine >= c.sipMaxCallsPerSource) {
    log('warn', `${src} INVITE refused (${!c.sipAnswerCalls ? 'not answering' : hits.length > INVITES_PER_MINUTE ? 'rate' : mine >= c.sipMaxCallsPerSource ? 'per-source limit' : 'call limit'})`);
    sc.reject(486, 'Busy Here');
    return;
  }
  const call = new InboundCall(svc, sc);
  call.key = src;
  inbound.add(call);
  call.on('ended', () => inbound.delete(call));
  call.setup().catch((e) => call.end(`setup: ${e.message}`));
}

/**
 * A board reached by SIP, as a socket-like object (lib/sip/outbound.js). Its
 * failures arrive as 'error', like a refused telnet connect.
 */
function dial(d, opts) {
  const b = new SipBoard(svc, d, opts);
  const c = cfg();
  const fail = (code, why) => setImmediate(() => b._fail(code, why));
  if (!stack) { fail('ESIPOFF', 'SIP is not running'); return b; }
  if (outbound.size >= c.sipMaxOutboundCalls) { fail('EBUSY', 'outbound SIP call limit'); return b; }
  if (d.pass && recent(authFails, d.host, AUTH_LOCK_MS).length >= c.sipAuthFailuresPerHour) {
    fail('EAUTHLOCK', `too many failed logins to ${d.host} this hour`); return b;
  }
  outbound.add(b);
  // One SIP dial server-wide per interval, as a silent delay: what keeps this
  // server from being a password-guessing relay for someone else's SIP account.
  const gap = c.sipDialMinIntervalSeconds * 1000, now = Date.now();
  const at = Math.max(now, nextDialAt); nextDialAt = at + gap;
  const t = setTimeout(() => { if (!b.destroyed) b.start(); }, at - now);
  if (t.unref) t.unref();
  return b;
}

function authFailed(host) { recent(authFails, host, AUTH_LOCK_MS).push(Date.now()); }

const svc = {
  get stack() { return stack; },
  get rtpPorts() { return rtpPorts(); },
  get bindHost() { return parseHostPort(cfg().sipBind, 5060).host; },
  get ringMs() { return 60000; },
  get jitterMs() { return cfg().sipJitterBufferMs; },
  get sim() { return cfg().sipSimulateInternet ? site.parseSimSpec(cfg().sipSimulateInternet) : null; },
  publicHost, allowed, withDeadline, boards, log, authFailed,
  publicHostSet: () => !!cfg().sipPublicHost,
  brand: () => cfg().brand,
  dialsAllowed: () => !!(stack && cfg().sipUserDials),
  onCaller: (vws, req) => onCaller(vws, req),
  _outboundDone: (b) => outbound.delete(b),
};

/**
 * @param {object} o
 * @param {(vws:object, req:object) => void} o.onCaller  server.js's connection handler
 */
async function start(o) {
  if (stack) return stack;
  onCaller = o.onCaller;
  const { host, port } = parseHostPort(cfg().sipBind, 5060);
  stack = new SipStack({ host, port, publicHost, allowed, drop, userAgent: cfg().brand });
  stack.on('invite', onInvite);
  stack.on('error', (e) => log('warn', `socket: ${e.message}`));
  await stack.start();
  const accts = cfg().sipAccounts || {};
  registrations = (cfg().sipRegister || []).map((n) => new Registration(svc, n, accts[n]));
  for (const r of registrations) r.start();
  return stack;
}

async function stop() {
  for (const c of inbound) c.hangup('shutdown');
  for (const b of outbound) b.destroy();
  await Promise.all(registrations.map((r) => r.stop()));
  registrations = [];
  if (stack) { const s = stack; stack = null; await s.stop(); }
}

module.exports = {
  start, stop, dial,
  dialsAllowed: svc.dialsAllowed,
  resolve: (d) => (stack ? accounts.resolve(d, !!cfg().sipUserDials) : { why: 'SIP is not running' }),
  admit: accounts.admit,
  counts: () => ({ inbound: inbound.size, outbound: outbound.size }),
  registrations: () => registrations.map((r) => ({ name: r.name, aor: r.aor, state: r.state, expires: r.expires })),
  get port() { return stack ? stack.port : 0; },
  _svc: svc,
};
