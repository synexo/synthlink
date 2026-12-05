'use strict';

// SPDX-License-Identifier: GPL-3.0-or-later
//
// SIP dial strings, one file for the page and the server so both agree on what
// one is and what is secret in it:
//   sip:<number-or-user>@<host>[:port][;user=<u>][;pass=<p>][;domain=<d>][;proxy=<host[:port]>][;tcp]
//   sip:<number-or-user>[@<host>[:port]];account=<name>
//
// user/pass: the caller's own account at domain (default host); proxy: where the
// INVITE goes (default host). account: one the server keeps, which supplies all
// of those (and the host, if none is given). Anything remembered or shown is redact()'s output.

(function (root) {

const MAX_LEN = 512;
const KEYS = ['user', 'pass', 'domain', 'proxy', 'account'];
const ACCOUNT = /^[A-Za-z0-9_-]{1,32}$/;
const FLAGS = ['tcp'];

const LABEL = /^[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?$/;
function validHost(h) {
  if (typeof h !== 'string' || !h || h.length > 253) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return h.split('.').every((o) => +o <= 255);
  const name = h.endsWith('.') ? h.slice(0, -1) : h;
  return !!name && name.split('.').every((l) => l.length <= 63 && LABEL.test(l));
}

function hostPort(s, defPort) {
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(s || '');
  if (!m || !validHost(m[1])) return null;
  const port = m[2] === undefined ? defPort : parseInt(m[2], 10);
  if (!(port >= 1 && port <= 65535)) return null;
  return { host: m[1].toLowerCase(), port };
}

function dec(v) { try { return decodeURIComponent(v); } catch (_) { return null; } }
function enc(v) { return String(v).replace(/[%;@:\s?&=<>"#\\]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')); }

function isSipDial(s) { return typeof s === 'string' && /^\s*sips?:/i.test(s); }

/** A dial string → its parts, or null if it is not one this server can dial. */
function parse(s) {
  if (!isSipDial(s)) return null;
  s = s.trim();
  if (s.length > MAX_LEN || /[\x00-\x1f\x7f]/.test(s)) return null;
  if (/^sips:/i.test(s)) return null;                 // TLS is not offered (yet)
  const body = s.slice(4);
  const parts = body.split(';');
  const at = parts[0].lastIndexOf('@');
  if (at === 0) return null;
  const target = dec(at < 0 ? parts[0] : parts[0].slice(0, at));
  if (!target || target.length > 64 || !/^[A-Za-z0-9._~+*#!$'()-]+$/.test(target)) return null;
  const hp = at < 0 ? { host: '', port: 0 } : hostPort(parts[0].slice(at + 1), 5060);
  if (!hp) return null;
  const out = { target, host: hp.host, port: hp.port, user: '', pass: '', domain: '', proxy: null, transport: 'udp', account: '' };
  const seen = new Set();
  for (const p of parts.slice(1)) {
    if (p === '') return null;
    const eq = p.indexOf('=');
    const k = (eq < 0 ? p : p.slice(0, eq)).toLowerCase();
    if (seen.has(k)) return null;
    seen.add(k);
    if (eq < 0) { if (!FLAGS.includes(k)) return null; out.transport = 'tcp'; continue; }
    if (!KEYS.includes(k)) return null;
    const v = dec(p.slice(eq + 1));
    if (v === null || v.length > 128 || /[\x00-\x1f\x7f]/.test(v)) return null;
    if (k === 'proxy') { const ph = hostPort(v, 5060); if (!ph) return null; out.proxy = ph; }
    else if (k === 'domain') { if (!validHost(v)) return null; out.domain = v.toLowerCase(); }
    else if (k === 'account') { if (!ACCOUNT.test(v)) return null; out.account = v; }
    else out[k] = v;
  }
  if (out.pass && !out.user) return null;              // a password for nobody
  // A kept account brings its own login and route; with none, a host is needed.
  if (out.account ? seen.size > 1 : !out.host) return null;
  return out;
}

/** Parts → a dial string. `redact` drops the password. */
function format(d, { redact = false } = {}) {
  let s = `sip:${enc(d.target)}${d.host ? '@' + d.host : ''}${d.host && d.port && d.port !== 5060 ? ':' + d.port : ''}`;
  if (d.account) return s + `;account=${d.account}`;
  if (d.user) s += `;user=${enc(d.user)}`;
  if (d.pass && !redact) s += `;pass=${enc(d.pass)}`;
  if (d.domain) s += `;domain=${d.domain}`;
  if (d.proxy) s += `;proxy=${d.proxy.host}${d.proxy.port !== 5060 ? ':' + d.proxy.port : ''}`;
  if (d.transport === 'tcp') s += ';tcp';
  return s;
}

/** A dial string with any password removed; anything that does not parse becomes ''. */
function redact(s) { const d = parse(s); return d ? format(d, { redact: true }) : ''; }

/** The board's identity, for counts and per-board limits: no account, no route. */
function boardKey(d) { return `sip:${d.target.toLowerCase()}@${d.host}:${d.port}`; }

const api = { isSipDial, parse, format, redact, boardKey, hostPort, validHost, MAX_LEN };
if (typeof window !== 'undefined') window.SipDial = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
