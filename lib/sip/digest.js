'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// SIP digest authentication, the client side (RFC 3261 22.4, RFC 2617, RFC 8760):
// MD5, MD5-sess, SHA-256 and SHA-256-sess, with qop=auth or none.

const crypto = require('crypto');

function parseChallenge(header) {
  const m = /^\s*Digest\s+(.*)$/i.exec(header || '');
  if (!m) return null;
  const out = {};
  const re = /([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/g;
  let p;
  while ((p = re.exec(m[1]))) out[p[1].toLowerCase()] = p[2] !== undefined ? p[2].replace(/\\(.)/g, '$1') : p[3];
  return out.nonce !== undefined && out.realm !== undefined ? out : null;
}

const HASHES = { 'MD5': 'md5', 'MD5-SESS': 'md5', 'SHA-256': 'sha256', 'SHA-256-SESS': 'sha256' };

/** Pick the strongest challenge we can answer from a list of header values. */
function pickChallenge(values) {
  const parsed = values.map(parseChallenge).filter(Boolean)
    .filter((c) => HASHES[(c.algorithm || 'MD5').toUpperCase()]);
  return parsed.find((c) => /^SHA-256/i.test(c.algorithm || '')) || parsed[0] || null;
}

/**
 * The Authorization (or Proxy-Authorization) value for one request.
 * @param {object} ch      a parsed challenge
 * @param {object} o       { method, uri, user, pass, nc, cnonce }
 */
function authorize(ch, { method, uri, user, pass, nc = 1, cnonce }) {
  const alg = (ch.algorithm || 'MD5').toUpperCase();
  const h = (s) => crypto.createHash(HASHES[alg]).update(s, 'utf8').digest('hex');
  const qops = (ch.qop || '').split(',').map((q) => q.trim().toLowerCase()).filter(Boolean);
  const qop = qops.includes('auth') ? 'auth' : (qops.length ? null : '');
  if (qop === null) return null;            // auth-int only: not offered
  cnonce = cnonce || crypto.randomBytes(8).toString('hex');
  const ncHex = nc.toString(16).padStart(8, '0');
  let ha1 = h(`${user}:${ch.realm}:${pass}`);
  if (alg.endsWith('-SESS')) ha1 = h(`${ha1}:${ch.nonce}:${cnonce}`);
  const ha2 = h(`${method}:${uri}`);
  const response = qop ? h(`${ha1}:${ch.nonce}:${ncHex}:${cnonce}:${qop}:${ha2}`) : h(`${ha1}:${ch.nonce}:${ha2}`);
  const q = (s) => `"${String(s).replace(/(["\\])/g, '\\$1')}"`;
  let v = `Digest username=${q(user)}, realm=${q(ch.realm)}, nonce=${q(ch.nonce)}, uri=${q(uri)}, response=${q(response)}`;
  if (ch.algorithm) v += `, algorithm=${ch.algorithm}`;
  if (ch.opaque !== undefined) v += `, opaque=${q(ch.opaque)}`;
  if (qop) v += `, qop=${qop}, nc=${ncHex}, cnonce=${q(cnonce)}`;
  return v;
}

module.exports = { parseChallenge, pickChallenge, authorize };
