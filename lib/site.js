'use strict';
/*
 * Site identity and whole-server settings, from config/site.json only (PORT in
 * the environment still wins, for service units). The front end has no
 * hard-coded name: public/*.html carries {{BRAND}} / {{TAGLINE}} / {{TITLE}} /
 * {{FAVICON}} and the static handler fills them, so rebranding is an edit and a
 * restart. Every key is validated by lib/configload.js and a bad one stops the
 * server; blockedPorts is the whole port policy (lib/netguard.js holds none).
 */

const fs   = require('fs');
const path = require('path');
const netguard = require('./netguard');
const configload = require('./configload');

const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'config', 'site.json');

const DEFAULTS = {
  brand: 'SynthLink',
  tagline: 'A BBS terminal that dials over a real software modem.',
  titleSuffix: 'modem-carried web BBS terminal',
  favicon: '/favicon.svg',
  port: 8088,
  // Drop a call after this many minutes with no payload in either direction.
  // A modem link is a continuous signal, so an abandoned tab holds a socket to
  // the board open indefinitely — boards have their own idle timers precisely
  // because that is rude. 0 disables.
  idleDisconnectMinutes: 30,
  // Terminal scrollback ring, in lines. Served to the browser through the
  // {{SCROLLBACK}} token rather than being a constant in main.js, because how
  // much history is worth keeping is an operator's judgement about the machines
  // their visitors are on, not the app's.
  scrollbackLines: 5000,
  // Telnet bypass (link:'direct') has no handshake to pace it: a dial is a TCP
  // connection to an arbitrary host the instant the socket opens. These two are
  // what keep that from being an open proxy.
  directRequireListed: true,
  directMinIntervalSeconds: 10,
  // Bypass has no carrier, so this caps both directions, unannounced: twice
  // V.90's 56000 keeps bypass the fastest way in without an ANSI movie costing a
  // hundred calls' worth. 0 disables. → lib/throttle.js.
  directMaxBitsPerSecond: 128000,

  // ── Dialling limits ───────────────────────────────────────────────────────
  // Note what is NOT here: the rule that a destination must be publicly
  // routable. That one is a constant in lib/netguard.js with no config key at
  // all, because a setting gets turned on once and outlives the reason for it.
  // The only way past it is the --allow-private-ips command-line flag.

  // Give up on an outgoing BBS connect after this long. Moved here from
  // config/logging.json, where it never belonged: how long to wait for a board
  // is call behaviour, not a logging preference. A failure now costs the caller
  // five seconds and a reorder tone rather than fifteen seconds of silence.
  connectTimeoutMs: 5000,

  // dns.lookup() has no timeout: a missing name can take 15 s (a caller hearing
  // silence) and holds a libuv threadpool thread meanwhile. 0 disables.
  resolveTimeoutMs: 5000,

  // Ports never dialled on a host the directory does not offer: the WHOLE port
  // policy (netguard keeps no list). Empty by default so there is no second copy
  // to drift out of sight; the shipped site.json carries the list. Ports or
  // "lo-hi"; a malformed entry stops startup.
  blockedPorts: [],

  // Every dial must name a board the directory offers, not just telnet bypass.
  // OFF by default: turning it on removes manual host:port entry, ATDT to an
  // arbitrary address, and share or embed links to unlisted boards, which are
  // real features. It is the lever to pull when the server is being abused.
  requireListedForAllDials: false,

  // At most this many WebSocket sessions at once, server-wide. Each dialled
  // session owns a software modem and a 5 ms transmit timer, so this is the
  // ceiling on what a flood can cost. 0 disables.
  maxSessions: 50,

  // High-traffic mode: at this many live sessions, a modem call is SIMULATED —
  // the server runs no DSP, the browser plays the handshake locally, and payload
  // rides the socket paced at the protocol's own bit rate. The per-call CPU of
  // an answer-side modem is what this removes. 0 disables, 1 simulates every
  // call, N takes effect at N sessions or more.
  simulateModemAtSessions: 0,

  // At most this many simultaneous connections to any ONE board (keyed on the
  // RESOLVED address and port, so two names for the same machine cannot double
  // the allowance). This is the limit that protects the boards rather than this
  // server: dial RATE is already paced by the modem handshake, and by
  // directMinIntervalSeconds for telnet bypass. Exceeding it answers with the
  // same reorder tone every other failed connect gets. 0 disables.
  maxPerBoardConcurrent: 10,

  // A socket that connects and never dials, and a dial that never reaches
  // carrier, are both abandoned calls holding resources the idle timer cannot
  // see (it is armed at link-up, so a handshake is never mistaken for silence).
  // Neither costs a visitor anything: the client opens a fresh WebSocket for
  // every Connect, so these can only ever close a call nobody is on.
  // 0 disables either.
  noDialTimeoutSeconds: 60,
  carrierTimeoutSeconds: 120,     // slowest real handshake is ~9 s at 300 bps

  // The splash's fade once the app is up, served as {{SPLASHFADE}}; the page
  // reads it back off the computed style. 0 removes it at once.
  splashFadeSeconds: 5,

  webSkipV8Protocols:  ['Bell103', 'V21', 'V22', 'V22bis', 'V23'],
  webSkipV42Protocols: ['Bell103', 'V21'],
  webSkipCompressionProtocols: ['Bell103', 'V21', 'V22', 'V22bis', 'V23', 'V32', 'V32bis'],

  // ── Sysop status page (lib/sysop.js) ────────────────────────────────────
  // Off unless all are set; off, /sysop and /sysop.json are 404, as if absent.
  // Optional Google sync: empty means no sign-in control and nothing fetched from
  // Google. The data lives in the user's Drive; this server keeps none. Absent
  // keys mean off, as configload is strict and a required key would stop every
  // unedited deployment.
  googleClientId: '',
  sysopEnabled: false,
  sysopUser: '',
  // scrypt$N$r$p$salt$hash, from `node tools/sysoppass.js`. Never the password
  // itself: this file is on disk, in backups, and quite possibly in a private
  // repository, and a plaintext password there is a password the operator has
  // also used somewhere else.
  sysopPasswordHash: '',
  // How often the page re-polls /sysop.json. Each poll is one authenticated
  // request answered from counters already in memory; the credential check is
  // memoised so it does not re-run the password hash. → lib/sysop.js.
  sysopRefreshSeconds: 5,
  // How long a verified credential skips scrypt: a CPU memo, not a session (the
  // credential comes on every poll anyway), bound to the configured hash so a
  // new password voids every memo. → lib/sysop.js.
  sysopSessionHours: 168,

  // ── SIP (lib/sip/) ────────────────────────────────────────────────────────
  // OFF by default and absent means off, like the sysop keys. sipEnabled binds
  // the SIP port; inbound callers get our modem and the board menu, and
  // sipUserDials lets callers (web and SIP) dial their own sip: dial strings.
  sipEnabled: false,
  sipBind: '0.0.0.0:5060',
  sipPublicHost: '',
  sipRtpPorts: '10000-10199',
  sipAnswerCalls: true,
  sipMaxCalls: 5,
  sipMaxCallsPerSource: 1,
  sipUserDials: false,
  sipMaxOutboundCalls: 5,
  sipDialMinIntervalSeconds: 10,
  sipAuthFailuresPerHour: 5,
  // A fixed playout buffer on every SIP modem's receive, its clock slaved to the
  // far end's: what a call over the internet needs. 0 plays each packet as it
  // arrives (a LAN's best). → lib/sip/JitterBuffer.js.
  sipJitterBufferMs: 60,
  // Development: an internet between every SIP call and our modem, both ways,
  // for testing a LAN ATA as if it were far away. '' (off), or e.g.
  // 'delay=60 jitter=40 loss=0.5'.
  sipSimulateInternet: '',
  // Saved accounts, by name, for boards curated.txt lists with ;account=<name>.
  // Each: server, port, user, pass, domain, proxy, tcp, toll, and limits.
  sipAccounts: {},
  // Saved accounts this server REGISTERs with, so callers reach it by their address.
  sipRegister: [],
};

// One rule per setting, and a key with no rule is an error, so a type cannot slip
// through a missing branch (blockedPorts as a string, "no" as a boolean once
// did). → lib/configload.js, which treats any failure as fatal.
// The modulations a web call can name (server.js's PROTOS_OK), and the two whose
// start-up begins with V.8 and so cannot be run without it.
// One saved SIP account → a reason it is wrong, or null. A toll account must be capped.
const SIP_ACCOUNT_KEYS = {
  server: 'host', port: 'port', user: 'string', pass: 'string', domain: 'host', proxy: 'hostport', tcp: 'bool', toll: 'bool',
  maxConcurrent: 'count', perSourceConcurrent: 'count', perSourceCallsPerHour: 'count', maxCallMinutes: 'count',
  callsPerDay: 'count', minutesPerDay: 'count', perSourceCallsPerDay: 'count', perSourceMinutesPerDay: 'count',
  perBoardCallsPerDay: 'count', perBoardMinutesPerDay: 'count',
};
const TOLL_REQUIRED = ['maxCallMinutes', 'minutesPerDay', 'perSourceMinutesPerDay', 'perBoardMinutesPerDay'];
function checkSipAccount(name, a) {
  const sipdial = require('../public/sipdial');
  const at = `sipAccounts.${name}`;
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) return `${at}: a name is 1-32 letters, digits, - or _`;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return `${at} must be an object`;
  for (const [k, v] of Object.entries(a)) {
    const t = SIP_ACCOUNT_KEYS[k];
    if (!t) return `${at}.${k} is not a setting (${Object.keys(SIP_ACCOUNT_KEYS).join(', ')})`;
    const bad = t === 'host' ? !(typeof v === 'string' && (v === '' && k !== 'server' || sipdial.validHost(v)))
      : t === 'hostport' ? !(typeof v === 'string' && (v === '' || sipdial.hostPort(v, 5060)))
      : t === 'port' ? !(Number.isInteger(v) && v >= 1 && v <= 65535)
      : t === 'count' ? !(Number.isInteger(v) && v >= 0 && v <= 100000)
      : t === 'bool' ? typeof v !== 'boolean' : typeof v !== 'string' || /[\x00-\x1f\x7f]/.test(v) || v.length > 128;
    if (bad) return `${at}.${k} is not a valid ${t === 'count' ? 'whole number (0 = no limit)' : t}: ${JSON.stringify(v)}`;
  }
  if (!a.server) return `${at}.server is needed`;
  if (a.pass && !a.user) return `${at}.pass is set without a user`;
  if (a.toll) for (const k of TOLL_REQUIRED) if (!a[k]) return `${at} is a toll account, so ${k} must be set above 0`;
  return null;
}

const WEB_PROTOCOLS = ['Bell103', 'V21', 'V22', 'V22bis', 'V23', 'V29', 'V32', 'V32bis', 'V34', 'V90'];
const V8_REQUIRED = ['V34', 'V90'];
const canonProto = (v) => WEB_PROTOCOLS.find((p) => typeof v === 'string' && p.toLowerCase() === v.toLowerCase());

function protoListCheck(key, refuse) {
  return (v) => {
    const bad = v.filter((x) => !canonProto(x));
    if (bad.length) {
      return `${key} has ${bad.map((b) => JSON.stringify(b)).join(', ')}, which ` +
             `${bad.length > 1 ? 'are not protocols' : 'is not a protocol'} this server ` +
             `has; the names are ${WEB_PROTOCOLS.join(', ')}`;
    }
    const no = refuse ? v.map(canonProto).filter((x) => refuse.includes(x)) : [];
    return no.length
      ? `${key} cannot list ${no.join(', ')}: V.8 is the first phase of their start-up, ` +
        'and there is no way to begin one without it'
      : null;
  };
}

/** "delay=60 jitter=40 loss=0.5" → { delayMs, jitterMs, lossPct }, or null if malformed. */
function parseSimSpec(v) {
  const out = { delayMs: 0, jitterMs: 0, lossPct: 0, reorder: 0, burst: 1, dir: 'both' };
  const keys = { delay: ['delayMs', 0, 2000], jitter: ['jitterMs', 0, 2000], loss: ['lossPct', 0, 50], reorder: ['reorder', 0, 1], burst: ['burst', 1, 50] };
  for (const part of String(v).trim().split(/\s+/)) {
    const d = /^dir=(both|rx|tx)$/.exec(part);
    if (d) { out.dir = d[1]; continue; }
    const m = /^(delay|jitter|loss|reorder|burst)=(\d+(?:\.\d+)?)$/.exec(part);
    if (!m) return null;
    const [k, lo, hi] = keys[m[1]], n = +m[2];
    if (n < lo || n > hi) return null;
    if ((k === 'burst' || k === 'reorder') && !Number.isInteger(n)) return null;
    out[k] = n;
  }
  return out;
}

const RULES = {
  brand:                    { type: 'string' },
  tagline:                  { type: 'string' },
  titleSuffix:              { type: 'string' },
  favicon:                  { type: 'string' },
  port:                     { type: 'int',    min: 1, max: 65535 },
  idleDisconnectMinutes:    { type: 'number', min: 0, max: 1440 },
  scrollbackLines:          { type: 'int',    min: 0, max: 100000 },
  directRequireListed:      { type: 'bool' },
  directMinIntervalSeconds: { type: 'number', min: 0, max: 3600 },
  directMaxBitsPerSecond:   { type: 'int',    min: 0, max: 100000000 },
  connectTimeoutMs:         { type: 'int',    min: 0, max: 120000 },
  resolveTimeoutMs:         { type: 'int',    min: 0, max: 60000 },
  requireListedForAllDials: { type: 'bool' },
  maxSessions:              { type: 'int',    min: 0, max: 10000 },
  simulateModemAtSessions:  { type: 'int',    min: 0, max: 10000 },
  maxPerBoardConcurrent:    { type: 'int',    min: 0, max: 1000 },
  noDialTimeoutSeconds:     { type: 'number', min: 0, max: 3600 },
  carrierTimeoutSeconds:    { type: 'number', min: 0, max: 3600 },
  splashFadeSeconds:        { type: 'number', min: 0, max: 30 },
  webSkipV8Protocols:       { type: 'array', check: protoListCheck('webSkipV8Protocols', V8_REQUIRED) },
  webSkipV42Protocols:      { type: 'array', check: protoListCheck('webSkipV42Protocols') },
  webSkipCompressionProtocols: { type: 'array', check: protoListCheck('webSkipCompressionProtocols') },
  // A public value, not a secret — it is substituted into a served page. The
  // flow used here has no client secret at all; anything pasted in that looks
  // like one is a mistake worth catching at boot.
  googleClientId: {
    type: 'string',
    check: (v) => (v === '' || /^[0-9][0-9-]*[A-Za-z0-9_-]*\.apps\.googleusercontent\.com$/.test(v))
      ? null
      : 'googleClientId must be the OAuth client ID from the Google Cloud console — ' +
        'it ends in .apps.googleusercontent.com. It is not a client secret, and this ' +
        'server never needs one.',
  },
  sysopEnabled:             { type: 'bool' },
  sysopUser:                { type: 'string' },
  sysopRefreshSeconds:      { type: 'int',    min: 1, max: 3600 },
  sysopSessionHours:        { type: 'number', min: 0, max: 8760 },
  // Checked by the module that verifies it, so there is one definition of what a
  // hash is. A password pasted in here by hand instead of a hash is the mistake
  // worth catching at boot rather than at the login prompt.
  sysopPasswordHash: {
    type: 'string',
    check: (v) => (v === '' || require('./sysop').parseHash(v)) ? null
      : 'sysopPasswordHash is not a hash this server can read. It must be the ' +
        'scrypt$… line printed by `node tools/sysoppass.js` — not the password itself.',
  },
  sipEnabled:               { type: 'bool' },
  sipBind: {
    type: 'string',
    check: (v) => {
      const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(v);
      return m && +m[2] >= 1 && +m[2] <= 65535 ? null : `sipBind must be an IPv4 address and port, e.g. "0.0.0.0:5060", not ${JSON.stringify(v)}`;
    },
  },
  sipPublicHost: {
    type: 'string',
    check: (v) => (v === '' || netguard.isValidHost(v)) ? null
      : 'sipPublicHost must be empty (worked out per caller) or the address or name callers reach this server at',
  },
  sipRtpPorts: {
    type: 'string',
    check: (v) => {
      const m = /^(\d{4,5})-(\d{4,5})$/.exec(v);
      return m && +m[1] >= 1024 && +m[2] <= 65535 && +m[2] - +m[1] >= 1 ? null
        : `sipRtpPorts must be a range "lo-hi" within 1024-65535, e.g. "10000-10199", not ${JSON.stringify(v)}`;
    },
  },
  sipAnswerCalls:           { type: 'bool' },
  sipMaxCalls:              { type: 'int',    min: 1, max: 1000 },
  sipMaxCallsPerSource:     { type: 'int',    min: 1, max: 1000 },
  sipUserDials:             { type: 'bool' },
  sipMaxOutboundCalls:      { type: 'int',    min: 1, max: 1000 },
  sipDialMinIntervalSeconds: { type: 'number', min: 0, max: 3600 },
  sipAuthFailuresPerHour:   { type: 'int',    min: 1, max: 1000 },
  sipJitterBufferMs:        { type: 'int',    min: 0, max: 500 },
  sipAccounts: {
    type: 'object',
    check: (v) => { for (const [n, a] of Object.entries(v)) { const why = checkSipAccount(n, a); if (why) return why; } return null; },
  },
  sipRegister: {
    type: 'array',
    check: (v) => { const bad = v.filter((n) => typeof n !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(n)); return bad.length ? `sipRegister lists account names, not ${bad.map((b) => JSON.stringify(b)).join(', ')}` : null; },
  },
  sipSimulateInternet: {
    type: 'string',
    check: (v) => (v === '' || parseSimSpec(v)) ? null
      : 'sipSimulateInternet must be empty or like "delay=60 jitter=40 loss=0.5" ' +
        '(milliseconds, milliseconds, percent; any may be left out; reorder=1 gives each packet its own jitter, burst=N loses packets N at a time, dir=rx or dir=tx one direction only)',
  },
  // The whole port policy. Its entries are checked by the module that enforces
  // them, so there is one definition of what a rule is.
  blockedPorts: {
    type: 'array',
    check: (v) => {
      const { bad } = netguard.parsePortRules(v);
      return bad.length
        ? `blockedPorts has ${bad.length} entry/entries that are not a port or a "lo-hi" ` +
          `range: ${bad.map((b) => JSON.stringify(b)).join(', ')}`
        : null;
    },
  },
};

let _cfg = null;
// There is no _warning any more. Every way this file can be wrong now stops the
// server, so there is no category of "wrong but carry on" left to report.
let _fatal = null;        // surfaced by the server at boot, which then refuses to start
let _portRules = null;    // blockedPorts, parsed

function load() {
  if (_cfg) return _cfg;
  const { cfg, fatal } = configload.loadConfigFile(CONFIG_FILE, 'config/site.json',
                                                   DEFAULTS, RULES);
  _fatal = fatal;
  // Case is free in the file ("v22bis"); everything downstream sees the one spelling.
  if (!fatal) {
    for (const k of ['webSkipV8Protocols', 'webSkipV42Protocols', 'webSkipCompressionProtocols']) {
      cfg[k] = [...new Set(cfg[k].map(canonProto))];
    }
  }
  if (!_fatal) {
    const bad = cfg.sipRegister.find((n) => !cfg.sipAccounts[n] || !cfg.sipAccounts[n].user);
    if (bad) _fatal = `config/site.json: sipRegister names ${JSON.stringify(bad)}, which is not an account in sipAccounts with a user`;
  }
  _cfg = cfg;
  // Parsed once, here, so nothing re-derives it per dial. On a fatal the rules
  // are empty rather than partial: half a denial rule is not a denial rule, and
  // the server is about to stop anyway.
  _portRules = fatal ? [] : netguard.parsePortRules(cfg.blockedPorts).ranges;
  return _cfg;
}

/**
 * The PORT environment variable still overrides the file when it is set.
 * 0 is allowed here (and only here): it is the conventional "give me any free
 * port", which a test harness may want and which the file has no business
 * specifying.
 */
function port() {
  const env = parseInt(process.env.PORT || '', 10);
  return (Number.isFinite(env) && env >= 0 && env < 65536) ? env : load().port;
}

function config() { return load(); }
/** A reason the server must not start, or null. → server.js's boot check. */
function fatal() { load(); return _fatal; }
/** blockedPorts as ranges, for netguard.portAllowed(). */
function portRules() { load(); return _portRules; }

/**
 * The token table. `title` is derived rather than configured directly so the
 * tab always leads with the brand, whatever the suffix says.
 */
function tokens() {
  const c = load();
  const suffix = (c.titleSuffix || '').trim();
  return {
    BRAND: c.brand,
    TAGLINE: c.tagline,
    TITLE: suffix ? `${c.brand} — ${suffix}` : c.brand,
    FAVICON: c.favicon,
    // Read back off a <meta> by main.js, the same way BRAND is: available
    // synchronously at parse time, so the ring is sized before the first byte
    // is echoed into it and can never be resized under a session.
    SCROLLBACK: String(c.scrollbackLines),
    // Written straight into a CSS transition, so it must be a plain number:
    // the RULES entry above is what guarantees that, since anything this file
    // cannot validate stops the server before it serves a page.
    SPLASHFADE: String(c.splashFadeSeconds),
    // Empty when unconfigured, which is what main.js tests to decide whether to
    // offer the control at all.
    GOOGLECLIENTID: c.googleClientId || '',
    WEBSKIPV8: (c.webSkipV8Protocols || []).join(','),
    WEBSKIPV42: (c.webSkipV42Protocols || []).join(','),
    WEBSKIPCOMP: (c.webSkipCompressionProtocols || []).join(','),
    // '1' only when a web caller may dial a sip: string, so the helper is offered.
    SIPDIALS: c.sipEnabled && c.sipUserDials ? '1' : '',
  };
}

// HTML-escape everything substituted into markup. The values are operator-set,
// not user-set, so this is not a security boundary — it is so that a brand with
// an ampersand in it renders as itself rather than as a broken entity.
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c]);

/**
 * Substitute {{TOKEN}} in an HTML string. An unknown token is left exactly as
 * written — a stray `{{FOO}}` is then visible on the page, which is a far
 * easier bug to spot than a silently blanked one.
 */
function apply(text) {
  const t = tokens();
  return String(text).replace(/\{\{([A-Z][A-Z0-9_]*)\}\}/g, (m, name) =>
    (Object.prototype.hasOwnProperty.call(t, name) ? escapeHTML(t[name]) : m));
}

/**
 * Whether a web call runs V.8, V.42 and compression, as this site configures them for that
 * protocol. A call's dial may carry its own choice; this is what it gets without.
 */
function webCallDefaults(proto) {
  const c = load();
  return {
    v8:  !(c.webSkipV8Protocols || []).includes(proto),
    v42: !(c.webSkipV42Protocols || []).includes(proto),
    comp: !(c.webSkipCompressionProtocols || []).includes(proto),
  };
}

module.exports = { config, port, tokens, apply, fatal, portRules, webCallDefaults, parseSimSpec,
                   CONFIG_FILE, DEFAULTS, WEB_PROTOCOLS, RULES,
                   _reset() { _cfg = null; _fatal = null; _portRules = null; } };
