'use strict';
// SynthLink server. Per browser connection it runs the answer-side software modem;
// the browser runs the originate side, and the two train over PCM on the
// WebSocket. Once the carrier is up the byte stream is proxied to a telnet BBS.
// Telnet ends here, so IAC never crosses the modem link and TTYPE/NAWS are
// answered with the terminal's fixed 80×25 ANSI.
//
//   browser (originate DSP) ⇄ [PCM audio over WS] ⇄ server (answer DSP + telnet) ⇄ telnet BBS
//
// Wire: client → server a JSON {type:'dial', host, port, link}, then Int16LE PCM
// at 8 kHz; server → client JSON {type:'status'|'connected'|'carrier'|'closed'}
// and PCM. With {link:'direct'} there is no DSP and binary frames carry payload
// bytes; telnet, queueing and teardown are the same.

const http = require('http');
const net  = require('net');
const dns  = require('dns');
const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const bbslist = require('./lib/bbslist');
const bbsstats = require('./lib/bbsstats');
const altfonts = require('./lib/altfonts');
const logger = require('./lib/log');
const site = require('./lib/site');
const sysop = require('./lib/sysop');
const { Pacer } = require('./lib/throttle');
// In public/ because the browser is served the same file — the two ends must
// de-jitter identically, and this repo has paid for rules that lived in both
// halves separately more than once.
const { RxJitter } = require('./public/rxjitter');
const netguard = require('./lib/netguard');
const { TelnetFilter, escapeIAC } = require('./lib/telnet');
const sipdial = require('./public/sipdial');
const sip = require('./lib/sip');
const { callOffer } = require('./lib/sip/ModemLeg');

// Apply the shared V.21 pin BEFORE loading the DSP.
const config = require('./vendor/synthlink-config');
const { ModemDSP } = require('./vendor/src/dsp/ModemDSP');
// Frame tags on a SIP board's byte link when the page asked for the call's audio.
const FRAME_PAYLOAD = Buffer.from([0]), FRAME_FAR = Buffer.from([1]), FRAME_OURS = Buffer.from([2]);

// ─── Configuration must be valid, or this does not start ─────────────────────
// Missing, unparseable, an unknown key or a wrong shape stops the server before
// it binds or logs. Falling back to defaults once threw away an operator's whole
// config, security settings included, for one stray comma; a typo'd key was
// ignored and `trustProxy: "no"` was truthy. No cosmetic exemption: that is the
// cover a security setting slips through under.
for (const [what, why] of [['site', site.fatal()], ['logging', logger.fatal()]]) {
  if (!why) continue;
  process.stderr.write(`[config] ${why}\n`);
  process.stderr.write(`[config] refusing to start: fix config/${what}.json and try again. ` +
                       'Running on defaults would mean running a configuration nobody wrote.\n');
  process.exit(1);
}

// config/site.json is the source of truth for the port; PORT still overrides it
// when set, so a one-off run needs no edit. → lib/site.js.
const PORT      = site.port();
const PUBLIC    = path.join(__dirname, 'public');

// Optional allow-list. Empty = allow anything (it's your box; be careful when
// exposing this publicly — an open telnet proxy can be abused).
const ALLOW_HOSTS = (process.env.ALLOW_HOSTS || '').split(',').map(s => s.trim()).filter(Boolean);

// ─── Static file server ─────────────────────────────────────────────────────
// ── BBS directory payload cache ─────────────────────────────────────────────
// Serialised + gzipped once and reused. Rebuilt when the curated file is edited
// (its mtime is checked by bbslist.directory()) or when the daily update lands.
let _bbsCache = null;
function bbsPayload() {
  const dir = bbslist.directory();
  // The stamp now also covers the blacklist file and the dial counters, so an
  // edit to config/blacklist.txt goes live on the next request and the (##)
  // counts in the dropdown don't go stale. Connects are human-paced, so the
  // rebuild+gzip this costs happens at most a few times a minute.
  const stamp = `${dir.curated.length}:${dir.guide.length}:${dir.guideFile}:` +
                `${bbslist.blacklistStamp()}:${bbsstats.stamp()}:` +
                dir.curated.map((e) => `${e.name}|${e.host}:${e.port}`).join(',');
  if (_bbsCache && _bbsCache.stamp === stamp) return _bbsCache;
  // Dial counts ride along with the directory: one fetch, one cache, one ETag.
  // Filtered to what this payload actually offers — a count for a board nobody
  // can see in the dropdown cannot be displayed, and serving it would publish
  // every address this server has ever reached, manual dials included.
  const offered = new Set([...dir.curated, ...dir.guide]
    .map((e) => `${String(e.host).toLowerCase()}:${parseInt(e.port, 10) || 23}`));
  dir.stats = { total: bbsstats.total(), counts: bbsstats.counts((k) => offered.has(k)) };
  const body = Buffer.from(JSON.stringify(dir));
  _bbsCache = {
    stamp, body,
    gzip: zlib.gzipSync(body, { level: 9 }),
    etag: '"' + require('crypto').createHash('sha1').update(body).digest('hex').slice(0, 16) + '"',
  };
  return _bbsCache;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff2': 'font/woff2',
};
// Served with byte ranges for the splash video: Safari will not start a video
// without them (a 200 to `bytes=0-1` means no ranges, and on iOS it never plays).
// No Cache-Control: an immutable cached 206 was reused as the whole file and the
// splash stuck on its still frame past the deploy. Media caching is the CDN's job.
const MEDIA_EXT = new Set(['.mp4', '.webm']);
// Access logging wrapper. res.end is patched once per request so the combined
// line can carry the real byte count and final status, whichever branch below
// answered — including the 304s and the 404 from the readFile callback. The
// alternative, a log call in every branch, drifts the moment a branch is added.
function withAccessLog(handler) {
  return (req, res) => {
    let bytes = 0;
    const end = res.end.bind(res);
    const write = res.write.bind(res);
    res.write = (chunk, ...rest) => { if (chunk) bytes += Buffer.byteLength(chunk); return write(chunk, ...rest); };
    res.end = (chunk, ...rest) => {
      if (chunk && typeof chunk !== 'function') bytes += Buffer.byteLength(chunk);
      logger.httpRequest(req, res, bytes);
      return end(chunk, ...rest);
    };
    handler(req, res);
  };
}

const httpServer = http.createServer(withAccessLog((req, res) => {
  // decodeURIComponent throws URIError on a malformed escape, and a throw here
  // is synchronous inside the request handler: it reaches uncaughtException and
  // takes the whole server down, every call in progress with it. `GET /%` was a
  // one-line denial of service for anyone who found the port.
  let rel;
  try { rel = decodeURIComponent((req.url || '/').split('?')[0]); }
  catch (_) { res.writeHead(400); return res.end('bad request'); }
  // A NUL truncates the path for some syscalls but not for the checks below it.
  if (rel.indexOf('\0') >= 0) { res.writeHead(400); return res.end('bad request'); }
  if (rel === '/') rel = '/index.html';
  // /status.json: caller count and whether a dial now would be simulated, for
  // the page's default. Uncached and impersonal; the ETag'd directory (rebuilt
  // only on change, never fetching per request, ~17 KB gzipped) must not carry a
  // volatile field.
  if (rel === '/status.json') {
    const body = Buffer.from(JSON.stringify({
      sessions: _sessions, simulate: simulateNow(1),
    }), 'utf8');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
                         'Cache-Control': 'no-store' });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  if (rel === '/bbs.json') {
    const { body, gzip, etag } = bbsPayload();
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      return res.end();
    }
    const wantGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const head = { 'Content-Type': 'application/json; charset=utf-8',
                   ETag: etag, 'Cache-Control': 'no-cache' };
    if (wantGzip) head['Content-Encoding'] = 'gzip';
    res.writeHead(200, head);
    return res.end(req.method === 'HEAD' ? undefined : (wantGzip ? gzip : body));
  }
  // The sysop status page and the JSON it polls. Both are gated by
  // lib/sysop.js; both are 404 when the operator has not configured it, so the
  // paths are indistinguishable from a build without the feature. It sits ahead
  // of the static handler because the page is deliberately NOT under public/ —
  // everything there is served to anyone who asks.
  if (rel === '/sysop' || rel === '/sysop.json') {
    const cfg = site.config();
    if (!sysop.enabled(cfg)) { res.writeHead(404); return res.end('not found'); }
    return sysop.guard(req, res, cfg, () => {
      // no-store, not no-cache: a shared or proxied cache must not keep a page
      // that names every current caller's address. noindex is belt and braces —
      // an authenticated page cannot be crawled anyway.
      const head = { 'Cache-Control': 'no-store, private', 'X-Robots-Tag': 'noindex, nofollow' };
      if (rel === '/sysop.json') {
        const body = Buffer.from(JSON.stringify(sysop.snapshot({
          sessions: _live.values(),
          recent: _recent,
          perBoard: _perBoard,
          describe: describeDest,
          counters: logger.snapshot(),
          stats: { total: bbsstats.total() },
          cfg,
          flag: netguard.flagState(),
          portRules: site.portRules().length,
          startedAt: _startedAt,
        })), 'utf8');
        res.writeHead(200, { ...head, 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      let html;
      // A missing or unreadable page file must not take the server down with it:
      // this handler is synchronous, so a throw here reaches uncaughtException
      // and every call in progress goes with it. → tools/tests/httptest.js.
      try { html = site.apply(sysop.page(cfg)); }
      catch (e) {
        logger.error('sysop', `cannot read ${sysop.PAGE_FILE}: ${e.message}`);
        res.writeHead(500, { ...head, 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('the sysop page is missing from this installation\n');
      }
      const body = Buffer.from(html, 'utf8');
      res.writeHead(200, { ...head, 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? undefined : body);
    });
  }
  // Board font overrides, served whole so the page has them before it dials and
  // the font (hence the column count) settles before the window size is sent.
  if (rel === '/altfonts.json') {
    const body = Buffer.from(JSON.stringify(altfonts.current()), 'utf8');
    const etag = '"' + require('crypto').createHash('sha1')
      .update(body).digest('hex').slice(0, 16) + '"';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
                         ETag: etag, 'Cache-Control': 'no-cache' });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  const file = path.normalize(path.join(PUBLIC, rel));
  // The separator is load-bearing. A bare startsWith(PUBLIC) also accepts every
  // SIBLING directory whose name merely begins with "public" — public.bak,
  // public-old, public.orig, which are exactly what an operator leaves behind
  // before an upgrade — because "…/public.bak/x".startsWith("…/public") is true.
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403); return res.end('forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(file);
    // {{BRAND}} / {{TAGLINE}} / {{TITLE}} / {{FAVICON}} filled in here, server-side,
    // so no panel or tab title ever paints the wrong name (lib/site.js).
    let body = data;
    if (ext === '.html') body = Buffer.from(site.apply(data.toString('utf8')), 'utf8');
    const type = MIME[ext] || 'application/octet-stream';
    if (MEDIA_EXT.has(ext)) {
      // Range is answered from the buffer already in hand rather than by a
      // second read: these files are small and read whole either way, so a
      // stream would add a code path for no memory saved.
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (m && (m[1] || m[2])) {
        const len = body.length;
        // A suffix range ("bytes=-500") is the last N bytes, not a start.
        let start = m[1] ? parseInt(m[1], 10) : len - parseInt(m[2], 10);
        let end = m[1] ? (m[2] ? parseInt(m[2], 10) : len - 1) : len - 1;
        if (!(start >= 0) || !(end >= start) || start >= len) {
          res.writeHead(416, { 'Content-Range': `bytes */${len}`,
                               'Accept-Ranges': 'bytes' });
          return res.end();
        }
        if (end >= len) end = len - 1;
        res.writeHead(206, {
          'Content-Type': type, 'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${len}`,
          'Content-Length': end - start + 1,
        });
        return res.end(req.method === 'HEAD' ? undefined : body.slice(start, end + 1));
      }
      res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes',
                           'Content-Length': body.length });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    res.writeHead(200, { 'Content-Type': type });
    res.end(body);
  });
}));

// ─── Audio conversion helpers ───────────────────────────────────────────────
function floatToInt16(f32) {
  const out = Buffer.allocUnsafe(f32.length * 2);
  for (let i = 0; i < f32.length; i++) {
    let s = Math.max(-1, Math.min(1, f32[i]));
    out.writeInt16LE((s * 32767) | 0, i * 2);
  }
  return out;
}
function int16ToFloat(buf) {
  const n = buf.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

// ─── WebSocket / per-call session ──────────────────────────────────────────
// ws defaults maxPayload to 100 MiB and int16ToFloat() allocates twice the bytes;
// 64 KB is 4 s of audio in one frame. It does not bound frame rate:
// maxSessions bounds the CPU a client can spend on demodulation.
const WS_MAX_PAYLOAD = 64 * 1024;

// Received audio held before the answer demodulator, in 20 ms frames, independent
// of the browser's RX_JITTER_BLOCKS since the two directions differ (rxjitter.js).
// 0 is the unbuffered path. One timer per live call. Not a site.json key until a
// real path has measured it: configload is strict and a key must default right
// everywhere.
const RX_JITTER_BLOCKS = 0;

const wss = new WebSocketServer({ server: httpServer, maxPayload: WS_MAX_PAYLOAD });

let _sessionSeq = 0;
let _sessions = 0;                      // live WebSocket sessions, for maxSessions

// ─── Live session registry ─────────────────────────────────────────────────
// For the sysop page only. The limit counts `_sessions`, not this map: a control
// must not depend on a display structure. Records only reference or copy what
// the session already keeps, and are deleted in uncount(), which runs once per
// socket.
const _live = new Map();
const _startedAt = Date.now();

// The last few sessions that DIALLED, newest first, for the sysop page's
// "Last 10 sessions". Memory only: a restart empties it, as it does _live.
// A session that never dialled is a page view, not a call, and is not kept.
const RECENT_MAX = 10;
const _recent = [];
function noteEnded(live, reason, endedAt) {
  if (!live.host) return;
  _recent.unshift({
    id: live.id, ip: live.ip, host: live.host, port: live.port,
    proto: live.proto, bps: live.bps, direct: live.direct, simulated: live.simulated,
    openedAt: live.openedAt, linkAt: live.linkAt, endedAt,
    reason: String(reason || ''), failCode: live.failCode || '',
    bytes: live.count ? { ...live.count } : null,
  });
  if (_recent.length > RECENT_MAX) _recent.length = RECENT_MAX;
}

// ─── Per-board concurrency ─────────────────────────────────────────────────
// Connections per resolved address:port, protecting the boards. A real visitor
// can meet it (a door-game tournament), so it is generous and answers with a
// reorder tone. Resolved, not by name: one board with two names would count
// twice and wildcard DNS would multiply it. Concurrency only: a modem dial paces
// itself and bypass has its own interval.
const _perBoard = new Map();            // 'ip:port' -> count

function boardKey(ip, port) { return `${ip}:${port}`; }

function boardAcquire(key) {
  const cap = site.config().maxPerBoardConcurrent || 0;
  const n = _perBoard.get(key) || 0;
  if (cap && n >= cap) return false;
  _perBoard.set(key, n + 1);
  return true;
}

function boardRelease(key) {
  if (!key) return;
  const n = (_perBoard.get(key) || 0) - 1;
  if (n > 0) _perBoard.set(key, n);
  else _perBoard.delete(key);          // deleted, not left at zero: the map is
}                                      // keyed on client-influenced values

// Name + tier for a destination, so a failed connect can be reviewed as
// "which board was that?" rather than a bare address. Directory lookups are
// cheap (the list is already in memory) and only happen on failure.
function describeDest(host, port) {
  const hp = `${String(host).toLowerCase()}:${parseInt(port, 10) || 23}`;
  try {
    const dir = bbslist.directory();
    for (const e of dir.curated) {
      if (`${e.host.toLowerCase()}:${e.port}` === hp) return { name: e.name, tier: 'curated' };
    }
    for (const e of dir.guide) {
      if (`${e.host.toLowerCase()}:${e.port}` === hp) return { name: e.name, tier: 'guide' };
    }
  } catch (_) {}
  return { name: '', tier: 'manual' };
}

// ─── Name resolution, with a deadline ──────────────────────────────────────
// dns.lookup() has no timeout and a missing name can take 15 s or more: the
// caller's dial tone ends at 6 s, and getaddrinfo holds one of libuv's four
// threadpool threads, shared with file writes. The callback runs exactly once.
function lookupWithDeadline(host, cb) {
  const ms = site.config().resolveTimeoutMs || 0;
  let done = false;
  const finish = (err, addr, family) => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    cb(err, addr, family);
  };
  const timer = ms > 0 ? setTimeout(() => {
    const e = new Error('name lookup timed out');
    e.code = 'ETIMEDOUT';
    finish(e);
  }, ms) : null;
  if (timer && timer.unref) timer.unref();
  // The lookup cannot be cancelled; this bounds the caller's wait, not the pool.
  // IPv4 first (all: true): Node passes the resolver's order through, often AAAA
  // first, and a board's v4 is the address that answers. This is the one place
  // either half resolves a name, so the address shown and the address dialled
  // agree.
  dns.lookup(host, { all: true }, (err, addrs) => {
    if (err) return finish(err);
    const list = Array.isArray(addrs) ? addrs : [];
    if (!list.length) {
      const e = new Error('no address');
      e.code = 'ENOTFOUND';
      return finish(e);
    }
    const pick = list.find((a) => a.family === 4) || list[0];
    finish(null, pick.address, pick.family);
  });
}

// ─── Telnet-bypass abuse gates ─────────────────────────────────────────────
// Bypass connects the moment a dial arrives, without a modem's pacing, so it
// gets two limits: only boards the directory offers, and one bypass dial
// server-wide per directMinIntervalSeconds. Global, not per client: an abuser has
// more addresses than a visitor has patience, and the modem path stays
// unlimited. It delays silently, giving nothing to calibrate against, and the
// reservation is taken at dial, so hanging up buys nothing back.
let _directNextAt = 0;                  // earliest permitted bypass dial, ms

function directDialDelay() {
  const gap = Math.max(0, (site.config().directMinIntervalSeconds || 0) * 1000);
  if (!gap) return 0;
  const now = Date.now();
  const at = Math.max(now, _directNextAt);
  _directNextAt = at + gap;
  return at - now;
}

// ── High-traffic mode: a simulated modem call ──────────────────────────────
// Above the configured number of live sessions a modem call is simulated: no DSP
// or audio here, the browser plays handshake and carrier, and payload is paced
// at the protocol's rate. It is a modem caller, so the bypass gates do not apply;
// what makes it pay like one is server-side: announced steps, each with a
// minimum time, and the board dialled only after the last.
const SIM_STEPS = ['offhook', 'dial', 'ring', 'handshake', 'carrier'];

// The protocols a dial may name; anything else falls back to V.21. A new protocol
// must be added here.
const PROTOS_OK = ['V21', 'V22', 'V23', 'V22bis', 'V29', 'V32', 'V32bis', 'V34', 'V90', 'Bell103'];

// Minimum seconds from the previous step, just under what the client plays
// (tools/connect-timing.js), so an honest client never trips one. The handshake
// floor is V.29's one flat second: the call must not be free, not exact.
const SIM_FLOOR_MS = { dial: 800, ring: 1200, handshake: 1200, carrier: 1000 };

// Payload bit rate per protocol, downstream and upstream. What the pacer is set
// to, so a simulated call carries what its carrier would have carried. V.23 and
// V.90 are asymmetric and are the reason this is a pair rather than a number.
const SIM_BPS = {
  V21: [300, 300], Bell103: [300, 300], V22: [1200, 1200], V23: [1200, 75],
  V22bis: [2400, 2400], V29: [9600, 9600], V32: [9600, 9600], V32bis: [14400, 14400],
  V34: [33600, 33600], V90: [56000, 33600],
};

function simBps(proto, v34Rate) {
  const pair = SIM_BPS[proto] || SIM_BPS.V21;
  if (proto === 'V34') {
    const r = [28800, 31200, 33600].includes(v34Rate) ? v34Rate : 33600;
    return [r, r];
  }
  return pair;
}

/**
 * Does a modem call dialled now get simulated? Read once at off-hook. The caller
 * already holds a session then, so 1 means every call. `pending` counts an asker
 * without one (/status.json), so the page's default matches their dial.
 */
function simulateNow(pending = 0) {
  const at = site.config().simulateModemAtSessions || 0;
  return at > 0 && (_sessions + pending) >= at;
}

/** Is this destination one the directory offers? Bypass requires it. */
function isListed(host, port) { return describeDest(host, port).tier !== 'manual'; }

wss.on('connection', (ws, req) => {
  // Behind Cloudflare (or any proxy) the socket address is the edge, not the
  // visitor — logger.clientIp() resolves the real one, gated on trustProxy.
  const peer = logger.clientIp(req);
  const id = ++_sessionSeq;

  // Server-wide session ceiling. Every dialled session owns a software modem and
  // a 5 ms transmit timer, so this is what bounds the cost of a flood. Refused
  // with a message rather than a silent drop: the only people who will ever see
  // it are real visitors during a genuine crowd, and an abuser learns nothing
  // from it they could not learn by counting their own failures.
  const maxSessions = site.config().maxSessions || 0;
  if (maxSessions && _sessions >= maxSessions) {
    logger.warn('session', `id=${id} ${peer} refused: ${_sessions} sessions already open`);
    try {
      ws.send(JSON.stringify({ type: 'status', level: 'error', text: 'server is busy — try again shortly' }));
      ws.close(1013, 'busy');           // 1013 = Try Again Later
    } catch (_) {}
    return;
  }
  _sessions++;
  let dsp = null;
  // Receive de-jitter for this call's answer-side modem, or null in telnet
  // bypass and before the dial — a frame with no buffer takes the direct path,
  // which is what every frame did before rxjitter.js existed.
  let rxBuf = null;
  let sock = null;
  let connected = false;
  let dialed = false;
  let direct = false;      // true = modem bypassed, payload rides raw WS frames
  // An inbound SIP caller (lib/sip/inbound.js) arrives here as a VirtualSocket whose
  // binary frames are its modem's payload. A SIP board is a dial string; either
  // way the client side of the call is bytes, carried with no pacer.
  const sipCaller = ws.sipCaller === true;
  let sipDest = null;
  let sipAccount = '';            // a saved account's name, for a board curated.txt lists
  let sipOffer = null;            // what our calling modem offers: the page's speed menu
  let dataLink = false;
  // A SIP board's call audio for the page (the dial's `audio`): 'connect' until the
  // board's CONNECT, 'call' throughout. Asked for, every binary frame down carries
  // a tag byte: 0 payload, 1 the far end's G.711, 2 our modem's.
  let tagFrames = false, sipAudio = null;
  const pending = [];      // payload bytes waiting for carrier
  let pendingBytes = 0;
  // Bypass rate pacing, one per direction, built only in direct mode. → the
  // note above makePacers().
  let downPace = null;     // BBS → client
  let upPace = null;       // client → BBS

  // Where this call went and how it went, for the END line.
  let dest = { host: null, port: null };
  let howConnected = null;
  let connectTimer = null;
  let failLogged = false;
  const openedAt = Date.now();
  let linkAt = 0;
  let heldBoard = null;      // per-board concurrency slot, released at teardown

  // Byte totals. Four integer adds on paths that already handle every buffer —
  // no allocation, no I/O, one line at teardown. Off via `trackBytes: false`.
  const track = logger.config().trackBytes !== false;
  // (named `count`, not `bytes` — toClient's parameter is already `bytes`)
  const count = { telnetIn: 0, telnetOut: 0, audioIn: 0, audioOut: 0 };

  // Per-chunk transfer logging. This is what used to fill the console; it is
  // now behind `debug` in config/logging.json and off by default.
  const log = (...a) => logger.debug(peer, id, a.join(' '));

  logger.sessionOpen(peer, id, req.headers && req.headers['user-agent']);

  // The sysop page's view of this session. `count` is the live object, not a
  // copy, so the byte totals it shows are the ones the END line will report.
  const live = {
    id, ip: peer, openedAt,
    ua: (req.headers && req.headers['user-agent']) || '',
    host: null, port: 0, proto: '', bps: 0, direct: false, simulated: false,
    connected: false, linkAt: 0, failCode: '', count: track ? count : null,
  };
  _live.set(id, live);

  // ── Idle disconnect ────────────────────────────────────────────────────
  // An abandoned tab holds this socket and someone's BBS connection open. Idle is
  // payload in either direction, not audio (the carrier never stops), armed at
  // link-up so the handshake never counts.
  const IDLE_MS = Math.max(0, (site.config().idleDisconnectMinutes || 0) * 60000);
  let idleTimer = null;
  function idlePoke() {
    if (!IDLE_MS || !connected) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      logger.info('idle', `id=${id} ${dest.host}:${dest.port} idle ${IDLE_MS / 60000}m — disconnecting`);
      sendJSON({ type: 'status', level: 'info',
                 text: `idle for ${IDLE_MS / 60000} minutes — disconnecting` });
      hangUp('idle');
    }, IDLE_MS);
    if (idleTimer.unref) idleTimer.unref();
  }

  // ── Abandoned calls ──────────────────────────────────────────────────────
  // Two states the idle timer cannot see: a socket that never dials, and a dial
  // whose carrier never comes (holding a ModemDSP and its 5 ms timer). The page
  // opens a new socket per Connect and a socket dials once, so closing either
  // only ever reclaims a modem.
  const NO_DIAL_MS  = Math.max(0, (site.config().noDialTimeoutSeconds || 0) * 1000);
  const CARRIER_MS  = Math.max(0, (site.config().carrierTimeoutSeconds || 0) * 1000);
  let noDialTimer = null, carrierTimer = null;

  function armTimer(ms, what, reason) {
    if (!ms) return null;
    const t = setTimeout(() => {
      if (torndown || connected) return;
      logger.info('session', `id=${id} ${what} after ${ms / 1000}s — closing`);
      teardown(reason);
    }, ms);
    if (t.unref) t.unref();
    return t;
  }
  noDialTimer = armTimer(NO_DIAL_MS, 'no dial', 'no-dial-timeout');

  // Telnet terminates here, one filter per connection (its state is per-session).
  // Payload goes toClient(); negotiation replies go straight back down the TCP
  // socket and never touch the modem.
  const filter = new TelnetFilter();

  // High-traffic mode, per session. `simulated` is decided once, at off-hook;
  // `simGateAt` is the earliest moment the NEXT step may count, which is how a
  // step that arrives early is held rather than refused — a fast or jittery
  // client is not a hostile one, and holding keeps the time cost either way.
  let simulated = false, simStepAt = 0, simGateAt = 0, simSeen = -1, simGo = null;

  function sendJSON(o) { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); }

  // ── The one answer to "the call did not go through" ──────────────────────
  // Refused, timed out, unresolvable, unlisted, over the per-board cap: one
  // message, answered with reorder and BUSY. Sending e.message told a port scanner
  // ECONNREFUSED from ETIMEDOUT; the real code goes to the logs. Timing still
  // tells refusal from a black hole; a uniform delay is not worth its cost.
  function noConnect(reason) {
    sendJSON({ type: 'busy', reason });
    teardown(reason);
  }

  let torndown = false;
  function teardown(reason) {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (noDialTimer) { clearTimeout(noDialTimer); noDialTimer = null; }
    if (carrierTimer) { clearTimeout(carrierTimer); carrierTimer = null; }
    if (heldBoard) { boardRelease(heldBoard); heldBoard = null; }
    if (dsp) { try { dsp.stop(); } catch (_) {} dsp = null; }
    // Drops whatever is still held, which is right: the demodulator those
    // frames were addressed to has just gone, and the timer must not outlive
    // the session.
    if (rxBuf) { try { rxBuf.stop(); } catch (_) {} rxBuf = null; }
    if (downPace) { downPace.stop(); downPace = null; }
    if (upPace) { upPace.stop(); upPace = null; }
    if (sock) { try { sock.destroy(); } catch (_) {} sock = null; }
    pending.length = 0; pendingBytes = 0;
    if (ws.readyState === ws.OPEN) { sendJSON({ type: 'closed', reason }); }
    // One END line per session, whichever path got here first (remote close,
    // telnet error, silence hangup, browser gone).
    if (!torndown) {
      torndown = true;
      noteEnded(live, reason, Date.now());
      logger.sessionEnd(peer, id, dest.host, dest.port,
                        Date.now() - (linkAt || openedAt),
                        track ? count : null, reason);
    }
  }

  // The board side ended the call: hang up as ATH does, V.42's release (8.7.2)
  // first while the modem still runs. A lost line (ws, carrier) just tears down.
  let releasing = false;
  function hangUp(reason) {
    if (releasing || torndown) return;
    if (!dsp || ws.readyState !== ws.OPEN) { teardown(reason); return; }
    releasing = true;
    dsp.hangup(() => { if (!torndown) teardown(reason); });
  }

  // ── The transport, as a swappable sink ────────────────────────────────────
  // BBS→client through toClient(), client→BBS through toBBS(); the client side is
  // the modem or, in direct mode, raw binary frames, invisibly to the handlers.
  const PENDING_CAP = 256 * 1024;   // sanity bound on the pre-link queue

  // ── Bypass rate pacing ───────────────────────────────────────────────────
  // Bypass has no carrier, so both directions are capped at
  // directMaxBitsPerSecond (uploads and floods arrive like pastes). Nothing is
  // dropped: a deep queue pauses its source, the board's socket or the WebSocket,
  // which is real backpressure rather than this server's memory as a buffer.
  // ── Modem flow control ───────────────────────────────────────────────────
  // A carrier paces itself but has no backpressure: a board outruns Bell 103 by
  // 100 000×, and the DSP's transmit queue once grew until V8 refused the array
  // and took the process down. So the board's socket pauses when the modem falls
  // far enough behind, measured from the queue rather than predicted, and blocks
  // on its writes as on a real line.
  const MODEM_QUEUE_SECONDS = 10;
  let modemHigh = 0, modemLow = 0, modemFull = false;

  // Ten seconds of carrier, in payload bytes. Async framing is ten bits to the
  // byte, so the threshold is just the bps number: 300 B at Bell 103, 56 kB at
  // V.90. The floor covers a protocol that reports no rate; it is never reached
  // by anything in PROTOS.
  function setModemWindow(bps) {
    modemHigh = Math.max(256, Math.round((bps / 10) * MODEM_QUEUE_SECONDS));
    modemLow  = Math.max(1, Math.floor(modemHigh / 2));
  }

  // Called after every write (the fill) and on every audio block (the drain),
  // which is the only pair of moments the depth can change. Resuming at half
  // the high-water is the pacer's own hysteresis: five seconds of carrier
  // between a pause and a resume, so neither end of the speed range churns.
  function modemFlow() {
    const q = dsp ? dsp.txPending : (sipCaller ? ws.txPending : null);
    if (q === null || !modemHigh) return;
    if (!modemFull && q >= modemHigh) {
      modemFull = true;
      if (sock && !sock.destroyed) sock.pause();
    } else if (modemFull && q <= modemLow) {
      modemFull = false;
      if (sock && !sock.destroyed) sock.resume();
    }
  }

  function makePacers(downBps, upBps) {
    const bps = downBps === undefined ? (site.config().directMaxBitsPerSecond || 0) : downBps;
    const up = upBps === undefined ? bps : upBps;
    downPace = new Pacer({
      bps,
      write: (b) => { if (ws.readyState === ws.OPEN) ws.send(b); },
      // Pause the BOARD while the client is behind. sock is looked up at call
      // time, not captured: the pacer outlives any one socket assignment.
      onFull: (on) => { if (sock && !sock.destroyed) { if (on) sock.pause(); else sock.resume(); } },
    });
    upPace = new Pacer({
      bps: up,
      // toBBS, not toBBSPayload: what is pushed into this pacer has already
      // been escaped at ingress, so the rate cap counts real wire bytes.
      write: (b) => toBBS(b),
      onFull: (on) => { try { if (on) ws.pause(); else ws.resume(); } catch (_) {} },
    });
  }

  // The swap point. In direct mode there is no DSP at all: binary frames on this
  // socket carry payload bytes rather than PCM audio, in both directions.
  function transportWrite(buf) {
    if (dataLink) { if (ws.readyState === ws.OPEN) ws.send(tagFrames ? Buffer.concat([FRAME_PAYLOAD, buf]) : buf); modemFlow(); return; }
    if (direct || simulated) { if (downPace) downPace.push(buf); else if (ws.readyState === ws.OPEN) ws.send(buf); return; }
    if (dsp) { dsp.write(buf); modemFlow(); }
  }

  function toClient(bytes) {
    const buf = Buffer.from(bytes);   // Uint8Array → Buffer (copy; payload-sized)
    if (track) count.telnetIn += buf.length;
    idlePoke();                       // the board said something: not idle
    if (connected) { log(`telnet→${direct || simulated ? 'ws' : 'modem'} ${buf.length}B`); transportWrite(buf); return; }
    // Almost nothing should land here: the BBS is not dialled until the link is
    // up (see openSocket), so it cannot speak before then. Kept as a safety net
    // for anything arriving in the same tick as connect, bounded so it can never
    // grow without limit.
    pending.push(buf); pendingBytes += buf.length;
    while (pendingBytes > PENDING_CAP && pending.length > 1) {
      pendingBytes -= pending.shift().length;
    }
    log(`telnet→buffer ${buf.length}B (pre-carrier, ${pending.length} chunks / ${pendingBytes}B queued)`);
  }

  function toBBS(buf) {
    // Guard against a write racing teardown; the filter's callbacks fire
    // synchronously from process(), so this can be reached mid-destroy.
    if (sock && !sock.destroyed) { if (track) count.telnetOut += buf.length; sock.write(buf); }
  }

  // The user's bytes, as opposed to the filter's. Everything the CALLER sent —
  // keystrokes, a paste, an X/Y/ZMODEM block — is payload and must have its
  // 0xFFs doubled, or the board reads them as IAC. Escaping happens here, at
  // the one place both transports meet, rather than inside toBBS(): toBBS also
  // carries filter.onSend's negotiation replies, and those ARE commands.
  function toBBSPayload(buf) { toBBS(sipDest ? Buffer.from(buf) : escapeIAC(buf)); }

  filter.onData = (bytes) => toClient(bytes);
  filter.onSend = (bytes) => toBBS(Buffer.from(bytes));   // never via the modem

  // The moment the client can be spoken to, from the socket's connect callback
  // in both modes (the modem dials only at carrier).
  function linkUp(what) {
    if (connected) return;
    connected = true;
    linkAt = Date.now();
    howConnected = what;
    live.connected = true; live.linkAt = linkAt;
    // The call is up, so the two abandoned-call deadlines have done their job.
    // From here the idle timer is what watches this session.
    if (carrierTimer) { clearTimeout(carrierTimer); carrierTimer = null; }
    if (noDialTimer) { clearTimeout(noDialTimer); noDialTimer = null; }
    idlePoke();          // arm the idle timer only now — see IDLE_MS above
    // Counted on a link that came up, so a dead board does not look popular
    // (failures go to telnetFailLog). Per-board only for directory boards:
    // otherwise bbsStats.json, rewritten every few seconds and served in
    // /bbs.json, recorded every address anyone dialled. `total` counts every
    // connect.
    bbsstats.record(dest.host, dest.port, { perBoard: isListed(dest.host, dest.port) });
    logger.connect(peer, id, dest.host, dest.port, what);
    log(`link up: ${what}`);
    if (!sipDest) filter.negotiate();     // a SIP board is a modem, not telnet
    let flushed = 0;
    while (pending.length) { const b = pending.shift(); flushed += b.length; transportWrite(b); }
    pendingBytes = 0;
    if (flushed) log(`flushed ${flushed}B of buffered BBS data to the client`);
  }

  /**
   * A simulated call's announced step, in order and no faster than SIM_FLOOR_MS.
   * Early is held, not refused (simGateAt only moves forward); the board is
   * dialled at the gate. Out of order, unknown or not simulated: ignored.
   */
  function simStep(name) {
    if (!simulated || torndown) return;
    const want = SIM_STEPS[simSeen + 1];
    if (name !== want) return;                       // out of order, or one too many
    simSeen++;
    const now = Date.now();
    const floor = SIM_FLOOR_MS[name] || 0;
    simGateAt = Math.max(now, simStepAt + floor);
    simStepAt = simGateAt;
    log(`sim step ${name}${simGateAt > now ? ` (held ${simGateAt - now}ms)` : ''}`);
    if (name !== 'carrier') return;
    // The last step, and the only one with an effect: the board is dialled HERE
    // and not at the dial message. Boards that want a keypress within seconds of
    // connecting are the reason — a socket opened while the caller is still
    // watching a handshake has already used that window up.
    const go = () => { if (!torndown && simGo) { const f = simGo; simGo = null; f(); } };
    const wait = simGateAt - now;
    if (wait <= 0) go();
    else { const t = setTimeout(go, wait); if (t.unref) t.unref(); }
  }

  function dial(host, port, protocol, v34Rate, link, cols, rows, v8, v42, minBps, audio, comp) {
    if (dialed) return;
    dialed = true;
    if (noDialTimer) { clearTimeout(noDialTimer); noDialTimer = null; }
    direct = link === 'direct';
    port = parseInt(port, 10) || 23;

    // A SIP dial string. From here on `host` is just the board's address
    // (sip:number@server), which is all the logs, the counts and the sysop page
    // ever see; the account stays in sipDest for the call and nowhere else.
    if (sipdial.isSipDial(host)) {
      const r = sip.resolve(sipdial.parse(host));
      if (r.why) {
        logger.warn('dial', `id=${id} ${peer} SIP dial refused (${r.why})`);
        return noConnect('sip-refused');
      }
      sipDest = r.d; sipAccount = r.account;
      host = `sip:${sipDest.target}@${sipDest.host}`;
      if (audio === 'connect' || audio === 'call') { sipAudio = audio; tagFrames = true; }
      port = sipDest.port;
      // The menu's modulation as a ceiling (AT+MS), V.8 and V.42 as the dial or the
      // site's lists say; or (Telnet, max speed) everything this modem has.
      if (PROTOS_OK.includes(protocol)) {
        const d = site.webCallDefaults(protocol);
        sipOffer = callOffer(protocol, { v8: typeof v8 === 'boolean' ? v8 : d.v8, v42: typeof v42 === 'boolean' ? v42 : d.v42,
                                         comp: typeof comp === 'boolean' ? comp : d.comp,
                                         minBps: +minBps || 0, maxBps: protocol === 'V34' ? +v34Rate || null : null });
      }
      dest = { host, port };
      live.host = host; live.port = port;
    }

    // Validated before it reaches dest, DNS, connect and the logs, where a
    // newline would forge records.
    if (!sipDest && !netguard.isValidHost(host)) {
      logger.warn('dial', `id=${id} ${peer} rejected a malformed host (${String(host).length} chars)`);
      return noConnect('bad-host');
    }
    host = String(host).trim();
    dest = { host, port };
    live.host = host; live.port = port; live.direct = direct;
    // Arm the carrier deadline as soon as we have dialled. Direct mode clears it
    // in linkUp() like everything else; it exists for a handshake that never
    // finishes, which is the state that holds a modem open indefinitely.
    carrierTimer = armTimer(CARRIER_MS, 'no carrier', 'carrier-timeout');
    // The browser's window size rides the dial message, and this is the only
    // moment it can: NAWS goes out during telnet negotiation, and once a
    // carrier is up nothing but modulated audio crosses this socket. 40 columns
    // means the 9×14 font is active (public/fonts/index.js). setWindow()
    // validates; a missing or nonsense value leaves the 80×25 default.
    if (cols !== undefined && filter.setWindow(cols, rows)) {
      log(`window ${filter.cols}x${filter.rows}`);
    }
    if (ALLOW_HOSTS.length && !ALLOW_HOSTS.includes(host)) {
      logger.warn('dial', `id=${id} ${peer} host not allowed: ${host}`);
      return noConnect('host-not-allowed');
    }

    const listed = isListed(host, port);

    // The operator's lever, off by default. Turning it on removes manual
    // host:port entry, ATDT to an arbitrary address, and share links to boards
    // the directory has not caught up with — real features, which is why this is
    // a switch to pull under abuse rather than the shipped behaviour.
    if (site.config().requireListedForAllDials && !listed) {
      logger.warn('dial', `id=${id} ${peer} unlisted board refused (requireListedForAllDials): ${host}:${port}`);
      return noConnect('not-listed');
    }

    // Port policy. Only for a destination the directory does not offer: a listed
    // board is exempt, because some answer on 80 or 443 to get through a
    // restrictive firewall and refusing those would break real boards to close a
    // hole a listed destination does not open. → lib/netguard.js.
    const portCheck = netguard.portAllowed(port, listed, site.portRules());
    if (!portCheck.ok) {
      logger.warn('dial', `id=${id} ${peer} port refused: ${host}:${port} (${portCheck.why})`);
      return noConnect('port-not-allowed');
    }
    // ── A byte link: an inbound SIP caller, or a board reached by SIP ─────────
    // No modem here and no pacer: a SIP caller's own modem paces the call, and
    // modemFlow() holds the board to it; a SIP board's modem paces itself.
    if (sipCaller || sipDest) {
      if (!sipCaller && link !== 'data') return noConnect('sip-needs-data-link');
      dataLink = true; direct = false;
      if (sipCaller) {
        setModemWindow(ws.bps || 2400);
        ws.on('txblock', modemFlow);
        live.proto = 'SIP'; live.bps = ws.bps || 0;
      }
      logger.dial(peer, id, host, port, `${sipCaller ? 'sip-caller' : 'web'}${sipDest ? ` to SIP, ${sipOffer ? sipOffer.protocols.join('/') + (sipOffer.protocols[0] === 'V34' ? '@' + sipOffer.v34Rate : '') + (sipOffer.v8 ? '' : ' noV8') + (sipOffer.v42 ? '' : ' noV42') + (sipOffer.v42 && !sipOffer.comp ? ' noComp' : '') : 'any'}` : ''}`);
      openSocket(host, port, () => {
        const info = sipDest && sock && sock.info;
        if (info) { live.proto = info.protocol; live.bps = info.bps; }
        linkUp(info ? `sip ${info.protocol} @ ${info.bps} bps` : 'sip-caller');
        sendJSON({ type: 'connected', protocol: info ? info.protocol : 'DATA', bps: info ? info.bps : 0, data: true });
      });
      return;
    }

    // ── Direct mode: no modem at all ────────────────────────────────────────
    // The DSP is skipped entirely; payload rides binary WS frames both ways.
    // Everything else — the telnet filter, the pending queue, teardown — is
    // identical, because the transport is the only thing that changed.
    if (direct) {
      // Gate 1: a board the directory offers, or nothing. → the note above.
      // Answered with the standard no-connect response rather than its own
      // message: a distinct refusal here told a caller which addresses are in
      // the directory and which are merely unreachable, which is the same oracle
      // the failure paths used to hand over.
      if (site.config().directRequireListed && !listed) {
        logger.warn('dial', `id=${id} ${peer} telnet bypass to an unlisted board: ${host}:${port}`);
        return noConnect('direct-not-listed');
      }
      // Gate 2: pace it. Silent by design — no message, just a later answer.
      const wait = directDialDelay();
      // Gate 3: pace the CALL, not just the dial. Also silent. → makePacers().
      makePacers();
      logger.dial(peer, id, host, port,
                  `direct ${filter.cols}x${filter.rows}${wait ? ` +${Math.round(wait / 1000)}s` : ''}`);
      log(`dial ${host}:${port} direct (modem bypassed)${wait ? `, held ${wait}ms` : ''}`);
      sendJSON({ type: 'status', level: 'info', text: 'connecting (modem bypassed)…' });
      const go = () => {
        if (torndown || ws.readyState !== ws.OPEN) return;   // gave up while held
        openSocket(host, port, () => {
          linkUp('direct');
          sendJSON({ type: 'connected', protocol: 'DIRECT', bps: 0, direct: true });
        });
      };
      if (!wait) go();
      else { const t = setTimeout(go, wait); if (t.unref) t.unref(); }
      return;
    }

    // ── High-traffic mode: the modem is simulated ────────────────────────────
    // Bypass's transport with a modem call's gates; no DSP. The pacer stands in
    // for the carrier, so 300 bps carries 300 bps.
    if (simulated) {
      const [downBps, upBps] = simBps(PROTOS_OK.includes(protocol) ? protocol : 'V21', v34Rate);
      const proto = PROTOS_OK.includes(protocol) ? protocol : 'V21';
      live.proto = proto; live.bps = downBps; live.simulated = true;
      makePacers(downBps, upBps);
      logger.dial(peer, id, host, port, `${proto} simulated ${filter.cols}x${filter.rows}`);
      log(`dial ${host}:${port} via ${proto} (simulated: no modem, paced ${downBps}/${upBps} bps)`);
      sendJSON({ type: 'status', level: 'info', text: `answering modem (${proto})… negotiating carrier` });
      // NOT dialled here. simStep('carrier') is what opens the socket, once the
      // client has played the handshake and the floors have been paid.
      simGo = () => {
        openSocket(host, port, () => {
          linkUp(`simulated carrier ${proto} @ ${downBps} bps`);
          sendJSON({ type: 'connected', protocol: proto, bps: downBps, simulated: true });
        });
      };
      // The step may already have arrived — the client announces carrier as soon
      // as its local handshake completes, which can beat this message.
      if (simSeen >= SIM_STEPS.length - 1) simStep('carrier');
      return;
    }

    // Per-call protocol selection. Both ends must agree; the client sends the
    // same choice and sets it on its originate modem. (Shared-config mutation
    // is fine for this local single-user tool; it's applied immediately before
    // the DSP is constructed.)
    const proto = PROTOS_OK.includes(protocol) ? protocol : 'V21';
    live.proto = proto;          // what was asked for; replaced by what agreed
    config.modem.native.protocolPreference = [proto];
    config.modem.native.v8ModulationModes  = [proto];
    // V.34's ceiling (AT+MS's <max>, 2400 to 33 600); the max when unspecified.
    if (proto === 'V34') config.modem.native.v34Rate = Number.isInteger(v34Rate) && v34Rate % 2400 === 0 && v34Rate >= 2400 && v34Rate <= 33600 ? v34Rate : 33600;
    // V.90 is asymmetric and single-rate: 56000 downstream (PCM codewords) and
    // 33600 upstream (genuine V.34, set by the protocol class itself).
    if (proto === 'V90') config.modem.native.v90Rate = 56000;
    // V.8 and V.42 for this call: what the dial says, both ends having to agree,
    // else the site's lists (config/site.json webSkipV8Protocols/webSkipV42Protocols).
    const site_ = site.webCallDefaults(proto);
    const useV8  = typeof v8  === 'boolean' ? v8  : site_.v8;
    const useV42 = typeof v42 === 'boolean' ? v42 : site_.v42;
    const useComp = typeof comp === 'boolean' ? comp : site_.comp;
    config.modem.native.enableV8 = useV8;
    config.modem.native.errorControl = { ...config.modem.native.errorControl, enabled: useV42, compression: useComp ? 'both' : 'none' };
    const how = `${proto}${proto === 'V34' ? '@' + config.modem.native.v34Rate : ''}` +
                `${proto === 'V90' ? '@56000/33600' : ''}` +
                `${useV8 ? '' : ' noV8'}${useV42 ? '' : ' noV42'}${useV42 && !useComp ? ' noComp' : ''}`;
    // The window size is worth having in the log now that it varies: 40 columns
    // means the visitor is on the 9×14 font, which is a different reflow path.
    logger.dial(peer, id, host, port, `${how} ${filter.cols}x${filter.rows}`);
    log(`dial ${host}:${port} via ${proto}${proto === 'V34' ? ' @ ' + config.modem.native.v34Rate : ''}` +
        `${proto === 'V90' ? ' @ 56000 down / 33600 up' : ''}` +
        `, V.8 ${useV8 ? 'on' : 'off'}, V.42 ${useV42 ? 'on' : 'off'}`);
    sendJSON({ type: 'status', level: 'info', text: `answering modem (${proto})… negotiating carrier` });

    // Answer-side modem.
    dsp = new ModemDSP('answer');
    // Built at dial so it is at steady depth before Phase 2's reversals, where
    // §11.2.1.2.4 measures the round trip once and its bounds are sized off it.
    rxBuf = RX_JITTER_BLOCKS > 0
      ? new RxJitter({ depthBlocks: RX_JITTER_BLOCKS,
                       deliver: (f32) => { if (dsp) dsp.receiveAudio(f32); } })
      : null;
    dsp.on('audioOut', (f32) => {
      if (ws.readyState !== ws.OPEN) return;
      const pcm = floatToInt16(f32);
      if (track) count.audioOut += pcm.length;
      ws.send(pcm);
      // The drain side: a block of audio is bytes leaving the queue, and the
      // only moment a paused board can become resumable.
      modemFlow();
    });
    dsp.on('connected', (info) => {
      sendJSON({ type: 'connected', protocol: info.protocol, bps: info.bps });
      live.proto = info.protocol; live.bps = info.bps;
      setModemWindow(info.bps);
      // The TCP connect is deferred to HERE, not done at dial — see the comment
      // on openSocket(). linkUp() runs on the socket's connect callback because
      // it negotiates, and negotiation replies need a socket to be written to.
      openSocket(host, port, () => linkUp(`carrier ${info.protocol} @ ${info.bps} bps`));
    });
    // Bytes demodulated FROM the client (the user's keystrokes) → telnet BBS.
    dsp.on('data', (buf) => {
      log(`modem→telnet ${buf.length}B`);
      idlePoke();                     // the user typed: not idle
      toBBSPayload(buf);
    });
    dsp.on('silenceHangup', () => { log('silence hangup'); teardown('silence'); });
    dsp.on('carrierLost', (e) => { log(`lost carrier (${e.why})`); teardown('no-carrier'); });
    dsp.start();

  }

  // One FAIL line per call, to the access log and telnetFailLog; guarded, as a
  // refused connect can fire both timeout and error.
  function noteFail(host, port, code) {
    if (failLogged) return;
    failLogged = true;
    live.failCode = String(code || '');
    logger.telnetFail(peer, id, host, port, code, describeDest(host, port));
  }

  // Connect to the BBS when the link is ready (carrier, or dial for direct), not
  // at dial: a board talking through the handshake runs its menu timeout while
  // `pending` swallows its banner. Failures then surface after the handshake, as
  // a reorder tone (noConnect). Resolved once, here, and connected to the IP:
  // net.createConnection's own lookup could disagree with what was checked, and
  // the directory's names include lapsed domains anyone can register. onConnect
  // is the socket's connect callback, as linkUp's negotiation writes to it.
  function openSocket(host, port, onConnect) {
    if (sipDest) return openSip(host, port, onConnect);
    // One lookup, and everything downstream uses its answer.
    lookupWithDeadline(host, (err, addr, family) => {
      if (torndown || ws.readyState !== ws.OPEN) return;
      if (err) {
        noteFail(host, port, err.code || 'EAI_FAIL');
        return noConnect('dns');
      }

      // The address policy. A constant in lib/netguard.js with no config key:
      // loopback, RFC1918, link-local (169.254.169.254 is the cloud metadata
      // service, which hands out credentials), CGNAT, multicast and the rest.
      // Being in the directory is NOT an exemption — a board's DNS belongs to
      // its sysop, and this is the check that makes that safe.
      const verdict = netguard.addressAllowed(addr);
      if (!verdict.ok) {
        logger.warn('dial', `id=${id} ${peer} refused ${host}:${port} → ${addr} (${verdict.why})`);
        noteFail(host, port, 'EBLOCKED');
        return noConnect('address-not-allowed');
      }
      if (verdict.viaFlag) {
        // Warned on EVERY dial it permits, not once at boot. The whole risk of
        // this flag is that somebody stops noticing it is set.
        logger.warn('dial', `id=${id} --allow-private-ips permitted ${host}:${port} → ${addr} (${verdict.why})`);
      }

      // Per-board concurrency, on the RESOLVED address. Taken here rather than
      // at dial on purpose: a slot reserved at dial would be held through the
      // whole handshake, and — more to the point — a check at dial would have
      // meant refusing the call before the board was ever contacted, which is
      // the design this function exists to preserve.
      const key = boardKey(addr, port);
      if (!boardAcquire(key)) {
        logger.warn('dial', `id=${id} ${peer} ${host}:${port} → ${addr} at the per-board limit ` +
                            `(${site.config().maxPerBoardConcurrent})`);
        return noConnect('board-busy');
      }
      heldBoard = key;

      connectTo(addr, host, port, family, onConnect);
    });
  }

  // A board reached by SIP: lib/sip resolves it through the same address policy,
  // and hands back something shaped like the telnet socket, minus telnet.
  function openSip(host, port, onConnect) {
    const key = sipdial.boardKey(sipDest);
    // A saved account's limits, per caller and per board; minutes run from the answer.
    const ticket = sipAccount ? sip.admit(sipAccount, peer, key) : null;
    if (ticket && ticket.why) {
      logger.warn('dial', `id=${id} ${peer} ${host} on account ${sipAccount} refused: ${ticket.why}`);
      sendJSON({ type: 'status', level: 'error', text: ticket.why });
      return noConnect('sip-limit');
    }
    if (ticket) log(`account ${sipAccount}${ticket.toll ? ' (toll)' : ''}, ${Number.isFinite(ticket.capMs) ? Math.floor(ticket.capMs / 60000) + ' min allowed' : 'no time limit'}`);
    if (!boardAcquire(key)) {
      if (ticket) ticket.end();
      logger.warn('dial', `id=${id} ${peer} ${host} at the per-board limit`);
      return noConnect('board-busy');
    }
    heldBoard = key;
    sock = sip.dial(sipDest, {
      onStatus: (text) => sendJSON({ type: 'status', level: 'info', text }),
      ...(sipOffer || {}),
    });
    if (ticket) {
      let capTimer = null;
      sock.on('leg', () => {
        ticket.answered();
        if (!Number.isFinite(ticket.capMs)) return;
        capTimer = setTimeout(() => {
          logger.info('sip', `id=${id} ${host} reached its time limit on account ${sipAccount}`);
          sendJSON({ type: 'status', level: 'error', text: 'call time limit reached' });
          hangUp('sip-time-limit');
        }, ticket.capMs);
        if (capTimer.unref) capTimer.unref();
      });
      sock.on('close', () => { if (capTimer) clearTimeout(capTimer); ticket.end(); });
    }
    if (sipAudio) {
      sock.on('leg', (leg) => {
        sendJSON({ type: 'sipAudio', law: sock.rtp.codecName });
        const fwd = (tag) => (oct) => { if (sipAudio && ws.readyState === ws.OPEN) ws.send(Buffer.concat([tag, oct])); };
        leg.on('rx', fwd(FRAME_FAR));
        sock.rtp.on('sent', fwd(FRAME_OURS));
      });
    }
    sock.on('connect', () => {
      if (sipAudio === 'connect') sipAudio = null;      // a modem's speaker goes off at carrier
      sendJSON({ type: 'status', level: 'info', text: `connected to ${host}` });
      if (onConnect) onConnect();
    });
    sock.on('data', (buf) => toClient(buf));
    sock.on('drain', () => { try { ws.resume(); } catch (_) {} });
    sock.on('close', () => { log('sip board closed'); hangUp('remote-closed'); });
    sock.on('error', (e) => {
      if (!connected) { noteFail(host, port, e.code || e.message); return noConnect('sip-failed'); }
      logger.warn('sip', `id=${id} ${host} ${e.code || e.message} (mid-session)`);
      hangUp('sip-error');
    });
  }

  function connectTo(addr, host, port, family, onConnect) {
    sock = net.createConnection({ host: addr, port, family });
    sock.setNoDelay(true);
    // A black-holed host never errors — the OS sits on the SYN for minutes.
    // Without this, the board never reaches telnetFailLog and the user stares
    // at a dead CONNECT. Configurable in config/site.json; 0 disables.
    const tmo = site.config().connectTimeoutMs;
    if (tmo > 0) {
      connectTimer = setTimeout(() => {
        connectTimer = null;
        if (connected || !sock) return;
        noteFail(host, port, 'ETIMEDOUT');
        noConnect('telnet-timeout');
      }, tmo);
      if (connectTimer.unref) connectTimer.unref();
    }
    sock.on('connect', () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      log('telnet connected');
      sendJSON({ type: 'status', level: 'info', text: `connected to ${host}:${port}` });
      if (onConnect) onConnect();
    });
    // Bytes FROM the BBS → strip/answer telnet, then on to the client.
    sock.on('data', (buf) => filter.process(buf));
    sock.on('close', () => { log('telnet closed'); hangUp('remote-closed'); });
    sock.on('error', (e) => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (!connected) noteFail(host, port, e.code || e.message);
      else logger.warn('telnet', `id=${id} ${host}:${port} ${e.code || e.message} (mid-session)`);
      log('telnet error', e.message);
      // Failing before the link is up is the interesting case: the user has sat
      // through a handshake and has a CONNECT on screen. It is answered with the
      // reorder tone rather than with the error text — the exact code told a
      // caller refused from filtered from unreachable, which is precisely what a
      // port scan needs. The operator still gets the real code, above.
      if (!connected) return noConnect('telnet-error');
      sendJSON({ type: 'status', level: 'error', text: `telnet error: ${e.message}` });
      hangUp('telnet-error');
    });
  }

  ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      let msg; try { msg = JSON.parse(data.toString()); } catch (_) { return; }
      // The host's IP, for the browser to dial in DTMF. Cosmetic (openSocket
      // resolves for real) but validated first, as it reaches the threadpool, and
      // its answer goes through the dial's address policy so internal DNS cannot
      // be mapped from outside.
      if (msg.type === 'resolve') {
        if (!netguard.isValidHost(msg.host)) {
          return sendJSON({ type: 'resolveError', host: '', error: 'invalid host' });
        }
        const want = String(msg.host).trim();
        lookupWithDeadline(want, (err, addr) => {
          if (err) return sendJSON({ type: 'resolveError', host: want, error: err.code || 'lookup failed' });
          if (!netguard.addressAllowed(addr).ok) {
            logger.warn('resolve', `id=${id} ${peer} refused ${want} → ${addr}`);
            return sendJSON({ type: 'resolveError', host: want, error: 'lookup failed' });
          }
          sendJSON({ type: 'resolved', host: want, ip: addr });
        });
        return;
      }
      // High-traffic mode. The browser says it has gone off hook; the answer
      // tells it whether this call will be simulated, which it needs BEFORE it
      // plays anything. Read once — see simulateNow().
      if (msg.type === 'offhook') {
        if (!dialed && simSeen < 0) {
          simulated = simulateNow();
          simSeen = 0;
          simStepAt = simGateAt = Date.now();
          if (simulated) log('high-traffic mode: this call will be simulated');
        }
        return sendJSON({ type: 'mode', simulate: simulated });
      }
      // A step of the client's own dial sequence. Only a simulated call has
      // any, and only the last one does anything: the board is dialled there.
      if (msg.type === 'step') return simStep(msg.step);
      if (msg.type === 'dial') dial(msg.host, msg.port, msg.protocol, msg.v34Rate, msg.link,
                                    msg.cols, msg.rows, msg.v8, msg.v42, msg.minBps, msg.audio, msg.comp);
      return;
    }
    // PCM for the modem, or payload for the BBS in direct mode. Escaped here,
    // before the pacer, since escaping decides how many bytes reach the wire.
    if (dataLink) {
      idlePoke();
      toBBSPayload(Buffer.from(data));
      // A browser uploading to a SIP board outruns its modem: hold the socket.
      if (sock && sock.isSip && sock.writableNeedDrain && !sipCaller) { try { ws.pause(); } catch (_) {} }
      return;
    }
    if (direct || simulated) {
      idlePoke();
      const b = escapeIAC(Buffer.from(data));
      if (upPace) upPace.push(b); else toBBS(b);
      return;
    }
    const buf = Buffer.from(data);
    if (track) count.audioIn += buf.length;
    // audioIn counts bytes as they ARRIVE, which is what it has always meant
    // and is the honest measure of what the socket carried — the buffer only
    // changes when those samples reach the demodulator, not whether they did.
    const f32 = int16ToFloat(buf);
    if (rxBuf) rxBuf.push(f32);
    else if (dsp) dsp.receiveAudio(f32);
  });

  // The session count must come back down exactly once, whichever event fires
  // first — a socket that errors and then closes would otherwise leak a slot per
  // failure, and a leaked slot is permanent until restart.
  let counted = true;
  const uncount = () => { if (counted) { counted = false; _sessions--; _live.delete(id); } };
  ws.on('close', () => {
    uncount();
    log('ws closed'); logger.sessionClose(peer, id, 'ws-closed'); teardown('ws-closed');
  });
  ws.on('error', () => { uncount(); teardown('ws-error'); });
});

httpServer.listen(PORT, () => {
  logger.hookExit();
  // Today's counters, if this process is a restart inside the same day. A
  // restart used to zero the sysop page's "today" block and shorten that
  // evening's summary to the hours since the last start. Anything else — no
  // file, a bad one, yesterday's — leaves the counters fresh, which is what
  // happened before it existed.
  const restored = logger.restoreCounters();
  logger.startDailySummary();
  logger.prune();
  const c = logger.config();
  console.log(`${site.config().brand} server on http://localhost:${PORT}`);
  console.log(`Logging to ${logger.logDir()} (retain ${c.retentionDays || '∞'} days` +
              `${c.debug ? ', DEBUG ON' : ''})`);
  logger.info('server', `listening on ${PORT}; ${bbsstats.total()} total dials recorded`);
  if (restored) logger.info('server', `resumed today's counters (${restored})`);
  if (ALLOW_HOSTS.length) logger.info('server', `allowed hosts: ${ALLOW_HOSTS.join(', ')}`);
  // What this server will and will not dial, said out loud at every boot. An
  // operator should be able to see the policy without reading the code, and the
  // flag line below is the one that must never be quietly true.
  const sc = site.config();
  const rules = site.portRules();
  logger.info('server', rules.length
    ? `port policy: ${rules.length} blocked range(s) from config/site.json, ` +
      'listed boards exempt'
    : 'port policy: NOTHING BLOCKED — config/site.json blockedPorts is empty');
  logger.info('server',
    `dial limits: max ${sc.maxSessions || '∞'} sessions, ` +
    `${sc.maxPerBoardConcurrent || '∞'} per board, connect timeout ${sc.connectTimeoutMs}ms` +
    `${sc.requireListedForAllDials ? ', LISTED BOARDS ONLY' : ''}`);
  const flag = netguard.flagState();
  if (flag.enabled) {
    logger.warn('server', `--allow-private-ips IS SET ${flag.spec} — this server will dial ` +
                          'non-public addresses. Do not run a public instance this way.');
  } else {
    logger.info('server', 'private, loopback and link-local destinations are refused');
  }
  // Serve whatever is cached immediately, then arm the ~daily update. The check
  // is scheduled off a persisted timestamp, so restarts don't re-fetch, and it
  // only downloads when a new monthly list is actually published.
  // Set BBSLIST_UPDATE=0 to disable all outbound update traffic.
  if (sc.sipEnabled) {
    sip.start({ onCaller: (vws, vreq) => wss.emit('connection', vws, vreq) })
      .then(() => logger.info('server', `SIP on ${sc.sipBind} (port ${sip.port}); answering ${sc.sipAnswerCalls ? `up to ${sc.sipMaxCalls}, ${sc.sipMaxCallsPerSource} per source` : 'no calls'}; ` +
                                         `user SIP dials ${sc.sipUserDials ? 'ON' : 'off'}; jitter buffer ${sc.sipJitterBufferMs} ms` +
                                         (sc.sipSimulateInternet ? `; SIMULATED INTERNET ${sc.sipSimulateInternet}` : '')))
      .catch((e) => logger.error('server', `SIP did not start: ${e.message}`));
  }
  if (process.env.BBSLIST_UPDATE !== '0') {
    bbslist.start({
      log: (m) => logger.info('bbslist', m),
      onChange: () => { _bbsCache = null; },
    });
  } else {
    bbslist.loadGuide();
    logger.info('bbslist', 'updates disabled (BBSLIST_UPDATE=0); serving cache only');
  }
});
