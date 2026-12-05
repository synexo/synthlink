'use strict';
/*
 * The operator's read-only status page: /sysop and /sysop.json (which it polls).
 * Nothing here writes; it gathers numbers kept elsewhere. Disabled, both routes
 * are 404, as if the build lacked them.
 *
 * HTTP Basic: no cookies, sessions, form or CSRF. It sends the credential on
 * every poll, and scrypt's ~100 ms on a timer is audible on live modem links, so
 * a header that verified is remembered for MEMO_MS (successes only, so wrong
 * guesses add nothing). One verification in flight server-wide; a different
 * credential arriving meanwhile is refused unhashed, which bounds the CPU an
 * unauthenticated request can spend and, unlike a lockout, cannot keep the
 * operator out. The same credential joins the one in flight: refusing it made two
 * polling tabs re-prompt at every memo expiry. Memos are keyed on header and
 * configured hash, so a new password voids them.
 *
 * SynthLink's own code, GPL-3.0-or-later.
 */

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

const PAGE_FILE = path.join(__dirname, 'sysop.html');

// How long a verified Authorization header is trusted without re-hashing, when
// config/site.json says nothing. Absent means the default, which is the property
// every sysop* setting has to keep — see the header block in lib/site.js.
const MEMO_MS = 168 * 60 * 60 * 1000;

/** The memo lifetime in force. 0 (or a missing hash) re-hashes every request. */
function memoMs(cfg) {
  const h = cfg && cfg.sysopSessionHours;
  return (typeof h === 'number' && h >= 0) ? h * 3600000 : MEMO_MS;
}

// Wrong answers wait this long before they are given. Not a lockout and not a
// real defence on its own — the in-flight slot below is that — but it takes
// online guessing from thousands of attempts a second to a handful.
const FAIL_DELAY_MS = 250;

const _memo = new Map();          // memo key -> expiry ms
const _waiting = new Map();       // memo key -> requests joined to one scrypt
let _verifying = false;           // one scrypt at a time, server-wide

// ── Password hashing ───────────────────────────────────────────────────────
// scrypt$<N>$<r>$<p>$<salt b64>$<hash b64>: the parameters travel with the hash,
// so raising the cost leaves old lines verifying. Not a fast hash: this page
// names every caller's address.

const SCRYPT = { N: 16384, r: 8, p: 1, len: 32 };

/** Make a storable hash string for `password`. → tools/sysoppass.js */
function hashPassword(password, params = SCRYPT) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(password), salt, params.len,
                               { N: params.N, r: params.r, p: params.p,
                                 maxmem: 256 * 1024 * 1024 });
  return ['scrypt', params.N, params.r, params.p,
          salt.toString('base64'), dk.toString('base64')].join('$');
}

/** Parse a stored hash, or null if it is not one. */
function parseHash(stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const N = parseInt(parts[1], 10), r = parseInt(parts[2], 10), p = parseInt(parts[3], 10);
  if (!(N > 1) || !(r > 0) || !(p > 0)) return null;
  let salt, dk;
  try { salt = Buffer.from(parts[4], 'base64'); dk = Buffer.from(parts[5], 'base64'); }
  catch (_) { return null; }
  if (!salt.length || !dk.length) return null;
  return { N, r, p, salt, dk };
}

/**
 * Verify a password against a stored hash. Async because scrypt on the event
 * loop is exactly what this module is trying not to do.
 * @param {(ok:boolean)=>void} done
 */
function verifyPassword(password, stored, done) {
  const h = parseHash(stored);
  if (!h) return done(false);
  crypto.scrypt(String(password), h.salt, h.dk.length,
                { N: h.N, r: h.r, p: h.p, maxmem: 256 * 1024 * 1024 },
                (err, dk) => {
    if (err) return done(false);
    // Lengths are equal by construction (dk.length was asked for), but
    // timingSafeEqual throws on a mismatch rather than returning false.
    done(dk.length === h.dk.length && crypto.timingSafeEqual(dk, h.dk));
  });
}

// ── The gate ────────────────────────────────────────────────────────────────

function enabled(cfg) {
  return !!(cfg.sysopEnabled && cfg.sysopUser && cfg.sysopPasswordHash);
}

function unauthorized(res, brand) {
  // The realm is the brand rather than the path: it is what the browser's
  // prompt shows, and "sysop" alone tells a visitor more than it tells the
  // operator, who already knows what they typed.
  res.writeHead(401, {
    'WWW-Authenticate': `Basic realm="${String(brand).replace(/[^\x20-\x7e]|"/g, '')}", charset="UTF-8"`,
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end('unauthorized\n');
}

/** Gate a request: next() only if it authenticated, else answered here. */
function guard(req, res, cfg, next) {
  const header = (req.headers && req.headers.authorization) || '';
  // The hash is part of the key, so a password change strands every existing
  // memo rather than honouring it to its expiry.
  const key = header + '\n' + String(cfg.sysopPasswordHash || '');

  const memoUntil = _memo.get(key);
  if (memoUntil !== undefined) {
    if (memoUntil > Date.now()) return next();
    _memo.delete(key);
  }

  const m = /^Basic +([A-Za-z0-9+/=]+) *$/.exec(header);
  if (!m) return unauthorized(res, cfg.brand);

  let decoded;
  try { decoded = Buffer.from(m[1], 'base64').toString('utf8'); }
  catch (_) { return unauthorized(res, cfg.brand); }
  const cut = decoded.indexOf(':');
  if (cut < 0) return unauthorized(res, cfg.brand);
  const user = decoded.slice(0, cut);
  const pass = decoded.slice(cut + 1);

  // The username is compared in constant time too. It is not a secret, but a
  // fast reject on it would be a free oracle for which half was wrong.
  const want = Buffer.from(String(cfg.sysopUser), 'utf8');
  const got = Buffer.from(user, 'utf8');
  const userOk = want.length === got.length && crypto.timingSafeEqual(want, got);

  // One scrypt in flight server-wide (see the header), not per IP and not a
  // lockout. The same credential joins the verification in flight.
  const joined = _waiting.get(key);
  if (joined) { joined.push({ res, userOk, next }); return; }

  if (_verifying) return setTimeout(() => unauthorized(res, cfg.brand), FAIL_DELAY_MS);

  _verifying = true;
  _waiting.set(key, [{ res, userOk, next }]);
  verifyPassword(pass, cfg.sysopPasswordHash, (passOk) => {
    _verifying = false;
    const waiters = _waiting.get(key) || [];
    _waiting.delete(key);
    // Every waiter presented the same header, so `userOk` is the same answer for
    // all of them; it is carried per request only because it is computed there.
    if (userOk && passOk) _memo.set(key, Date.now() + memoMs(cfg));
    for (const w of waiters) {
      if (userOk && passOk) w.next();
      else setTimeout(() => unauthorized(w.res, cfg.brand), FAIL_DELAY_MS);
    }
  });
}

/** Forget every memoised credential — for a config reload, and for tests. */
function forget() { _memo.clear(); _verifying = false; }

// ── The snapshot ────────────────────────────────────────────────────────────

/**
 * The JSON the page polls. Everything is passed in (sessions, perBoard,
 * describe, counters, stats, cfg, flag, portRules, startedAt): the registry and
 * per-board map are server.js's, and a second module reaching in makes two
 * truths.
 */
function snapshot(src) {
  const now = Date.now();
  const calls = [];
  for (const s of src.sessions) {
    // The name is a best-effort LABEL and the address is the fact, which is why
    // they are two fields rather than one string. A manual dial or an ATDT has
    // no name at all, and the guide lists several names on one address — so the
    // page shows what describeDest() resolves, deterministically (curated
    // first), and the address beside it is always exactly what was dialled.
    const d = s.host ? src.describe(s.host, s.port) : { name: '', tier: '' };
    calls.push({
      id: s.id,
      ip: s.ip,
      name: d.name || '',
      tier: d.tier || '',
      host: s.host || '',
      port: s.port || 0,
      // Before carrier this is what was ASKED for; after, what was agreed.
      proto: s.proto || '',
      bps: s.bps || 0,
      direct: !!s.direct,
      simulated: !!s.simulated,
      state: s.connected ? 'carrier' : (s.host ? 'dialing' : 'open'),
      openedSec: Math.round((now - s.openedAt) / 1000),
      // Session length as an operator means it: time on the board, which starts
      // at carrier and not when the tab opened.
      linkSec: s.linkAt ? Math.round((now - s.linkAt) / 1000) : 0,
      bytes: s.count ? { telnetIn: s.count.telnetIn, telnetOut: s.count.telnetOut,
                         audioIn: s.count.audioIn, audioOut: s.count.audioOut }
                     : null,
      ua: s.ua || '',
    });
  }
  calls.sort((a, b) => a.id - b.id);

  // Ended sessions, newest first, as server.js recorded them at teardown.
  const recent = [];
  for (const r of (src.recent || [])) {
    const d = src.describe(r.host, r.port);
    const end = r.endedAt || now;
    recent.push({
      id: r.id, ip: r.ip, name: d.name || '', tier: d.tier || '',
      host: r.host, port: r.port, proto: r.proto || '', bps: r.bps || 0,
      direct: !!r.direct,
      simulated: !!r.simulated,
      started: new Date(r.openedAt).toISOString(),
      ended: new Date(end).toISOString(),
      totalSec: Math.round((end - r.openedAt) / 1000),
      // Time on the board, as linkSec is for a live call; 0 = never had carrier.
      linkSec: r.linkAt ? Math.round((end - r.linkAt) / 1000) : 0,
      carrier: !!r.linkAt,
      reason: r.reason || '',
      failCode: r.failCode || '',
      bytes: r.bytes ? { telnetIn: r.bytes.telnetIn, telnetOut: r.bytes.telnetOut } : null,
    });
  }

  const boards = [];
  for (const [key, n] of src.perBoard) boards.push({ key, n });
  boards.sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));

  const c = src.counters;
  return {
    now: new Date(now).toISOString(),
    uptimeSec: Math.round((now - src.startedAt) / 1000),
    brand: src.cfg.brand,
    calls,
    recent,
    boards,
    today: {
      // `day` is the server's local date, and these reset with the daily
      // summary at midnight — not a rolling 24 hours.
      day: c.day,
      sessions: c.sessions,
      dials: c.dials,
      // Deliberately alongside `dials`: dials minus connects is the failure
      // rate, which is the number worth looking at.
      connects: c.connects,
      failures: c.failures,
      failuresByCode: c.failuresByCode,
      uniqueIps: c.uniqueIps,
      httpRequests: c.httpRequests,
      sessionSeconds: c.sessionSeconds,
      telnetIn: c.telnetIn,
      telnetOut: c.telnetOut,
    },
    // `total` counts every successful connect this server has ever made, so the
    // half beside it must be today's CONNECTS and not today's dials — two
    // different measurements either side of a slash would be a lie by layout.
    allTime: { connects: src.stats.total },
    limits: {
      maxSessions: src.cfg.maxSessions,
      maxPerBoardConcurrent: src.cfg.maxPerBoardConcurrent,
      idleDisconnectMinutes: src.cfg.idleDisconnectMinutes,
      directRequireListed: src.cfg.directRequireListed,
      directMinIntervalSeconds: src.cfg.directMinIntervalSeconds,
      simulateModemAtSessions: src.cfg.simulateModemAtSessions,
      requireListedForAllDials: src.cfg.requireListedForAllDials,
      blockedRanges: src.portRules,
      allowPrivateIps: !!(src.flag && src.flag.enabled),
      allowPrivateSpec: (src.flag && src.flag.spec) || '',
    },
    process: {
      node: process.version,
      pid: process.pid,
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
    },
  };
}

// ── The page ────────────────────────────────────────────────────────────────
// It lives in lib/ rather than public/ for one reason: everything under public/
// is served to anyone who asks, so a status page there would be world-readable
// markup even with the data behind the gate. Read on every request — it is one
// small file behind an authenticated route, and an operator editing it should
// not have to restart the server to see the change.

function page(cfg) {
  return fs.readFileSync(PAGE_FILE, 'utf8')
    .replace(/\{\{REFRESH\}\}/g, String(cfg.sysopRefreshSeconds));
}

module.exports = { enabled, guard, snapshot, page, hashPassword, verifyPassword,
                   parseHash, forget, PAGE_FILE,
                   _internals: { MEMO_MS, FAIL_DELAY_MS, SCRYPT, memoMs } };
