'use strict';
/**
 * Telnet (RFC 854) option negotiation, terminated at the server so IAC never
 * crosses the modem link. Dependency-free (Uint8Array, no Node built-ins or
 * DOM). One filter per connection:
 *   filter.onData = (bytes) => ...;   // payload, IAC sequences removed
 *   filter.onSend = (bytes) => ...;   // negotiation replies → write to the peer
 *   filter.process(chunk);            // both callbacks fire synchronously
 *   filter.negotiate();               // request SGA, on carrier up
 */

// ─── Protocol constants ─────────────────────────────────────────────────────
const IAC  = 0xFF;  // Interpret As Command
const SE   = 0xF0;  // End of subnegotiation
const SB   = 0xFA;  // Begin subnegotiation
const WILL = 0xFB;
const WONT = 0xFC;
const DO   = 0xFD;
const DONT = 0xFE;

const OPT_SGA   = 0x03;  // Suppress Go Ahead (RFC 858)
const OPT_TTYPE = 0x18;  // Terminal Type     (RFC 1091) — 24
const OPT_NAWS  = 0x1F;  // Window Size       (RFC 1073) — 31

const TTYPE_IS   = 0x00;
const TTYPE_SEND = 0x01;

// 25 rows of CP437 at 80 or 40 columns (40 with the 9×14 font); the width comes
// with the dial message via setWindow(). These are the fallback.
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 25;

// Conventional TTYPE cycle. Many BBSes probe repeatedly, walking the client's
// list, and expect it to terminate by repeating the final entry.
const DEFAULT_TERM_TYPES = ['ANSI', 'ANSI-BBS', 'UNKNOWN'];

class TelnetFilter {
  /**
   * @param {object} [opts]
   * @param {number} [opts.cols=80]
   * @param {number} [opts.rows=25]
   * @param {string[]} [opts.termTypes] terminal-type cycle, last entry repeats
   */
  constructor(opts = {}) {
    this._state = 'DATA';
    this._cmd = 0;
    this._sbBuf = [];

    this.onData = null;
    this.onSend = null;

    this.cols = opts.cols || DEFAULT_COLS;
    this.rows = opts.rows || DEFAULT_ROWS;
    this.termTypes = (opts.termTypes && opts.termTypes.length)
      ? opts.termTypes.slice()
      : DEFAULT_TERM_TYPES.slice();
    this._ttypeIndex = 0;

    // Per-option agreement state. Flags make the proactive negotiate() and the
    // peer's replies loop-safe: we only answer on a genuine state change.
    this._sgaLocal   = false;  // we have agreed to WILL SGA (we suppress our GA)
    this._sgaRemote  = false;  // we have agreed to DO SGA   (peer suppresses its GA)
    this._ttypeLocal = false;  // we have agreed to WILL TTYPE
    this._nawsLocal  = false;  // we have agreed to WILL NAWS
    this._nawsSent   = false;  // the one-and-only size subnegotiation has gone out
  }

  /**
   * The window this filter speaks for, before the BBS socket opens: NAWS goes out
   * in negotiation and only audio crosses the socket after carrier, so a resize
   * mid-call cannot be sent. Clamped to what NAWS and a terminal can be (a zero
   * width makes some boards hang up).
   * @param {number} cols
   * @param {number} rows
   * @returns {boolean} false if rejected or NAWS has already gone
   */
  setWindow(cols, rows) {
    if (this._nawsSent) return false;      // too late; the BBS has been told
    const c = Math.round(Number(cols)), r = Math.round(Number(rows));
    if (!Number.isFinite(c) || !Number.isFinite(r)) return false;
    if (c < 1 || c > 65535 || r < 1 || r > 65535) return false;
    this.cols = c; this.rows = r;
    return true;
  }

  /**
   * Request Suppress Go Ahead both ways. On carrier up, not TCP connect: some
   * boards run a "press a key" window or an ANSI probe, and anything said before
   * carrier is text the user cannot yet answer.
   */
  negotiate() {
    this._sgaLocal = true;
    this._sgaRemote = true;
    this._send([IAC, WILL, OPT_SGA, IAC, DO, OPT_SGA]);
  }

  /**
   * Feed received bytes; chunk boundaries are arbitrary, mid-subnegotiation too.
   * @param {Uint8Array|Buffer|number[]} bytes
   */
  process(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      switch (this._state) {
        case 'DATA':
          if (b === IAC) this._state = 'IAC';
          else out.push(b);
          break;

        case 'IAC':
          if (b === IAC) { out.push(IAC); this._state = 'DATA'; }   // escaped literal 0xFF
          else if (b >= WILL && b <= DONT) { this._cmd = b; this._state = 'CMD'; }
          else if (b === SB) { this._sbBuf = []; this._state = 'SB'; }
          else this._state = 'DATA';                                 // 2-byte command, ignored
          break;

        case 'CMD':
          this._handleCmd(this._cmd, b);
          this._state = 'DATA';
          break;

        case 'SB':
          if (b === IAC) this._state = 'SB_IAC';
          else this._sbBuf.push(b);
          break;

        case 'SB_IAC':
          if (b === SE) { this._handleSB(this._sbBuf); this._sbBuf = []; this._state = 'DATA'; }
          else if (b === IAC) { this._sbBuf.push(IAC); this._state = 'SB'; }  // escaped 0xFF in payload
          else this._state = 'DATA';                                          // malformed; resync
          break;
      }
    }
    if (out.length > 0 && this.onData) this.onData(new Uint8Array(out));
  }

  // ─── Option negotiation (WILL/WONT/DO/DONT) ───────────────────────────────
  _handleCmd(verb, opt) {
    switch (opt) {
      case OPT_SGA:
        // Agree to Suppress Go Ahead so the link runs full-duplex.
        if      (verb === DO)   { if (!this._sgaLocal)  { this._sgaLocal  = true;  this._send([IAC, WILL, OPT_SGA]); } }
        else if (verb === WILL) { if (!this._sgaRemote) { this._sgaRemote = true;  this._send([IAC, DO,   OPT_SGA]); } }
        else if (verb === DONT) { if (this._sgaLocal)   { this._sgaLocal  = false; this._send([IAC, WONT, OPT_SGA]); } }
        else if (verb === WONT) { if (this._sgaRemote)  { this._sgaRemote = false; this._send([IAC, DONT, OPT_SGA]); } }
        return;

      case OPT_TTYPE:
        // Accept DO TTYPE; the actual type arrives later via subnegotiation.
        // Plenty of BBSes probe TTYPE to decide whether to send ANSI, and fall
        // back to plain ASCII (or misdetect the client) when it is refused.
        if      (verb === DO)   { if (!this._ttypeLocal) { this._ttypeLocal = true;  this._send([IAC, WILL, OPT_TTYPE]); } }
        else if (verb === DONT) { if (this._ttypeLocal)  { this._ttypeLocal = false; this._send([IAC, WONT, OPT_TTYPE]); } }
        // WILL/WONT TTYPE from the peer is meaningless (we never ask the BBS for
        // its terminal type), so refuse to keep the exchange terminated.
        else if (verb === WILL) { this._send([IAC, DONT, OPT_TTYPE]); }
        return;

      case OPT_NAWS:
        if (verb === DO) {
          if (!this._nawsLocal) {
            this._nawsLocal = true;
            this._send([IAC, WILL, OPT_NAWS]);
            this._sendNAWS();
          }
        } else if (verb === DONT) {
          if (this._nawsLocal) { this._nawsLocal = false; this._nawsSent = false; this._send([IAC, WONT, OPT_NAWS]); }
        } else if (verb === WILL) {
          this._send([IAC, DONT, OPT_NAWS]);
        }
        return;

      default:
        // Every other option: refuse.
        if      (verb === DO)   this._send([IAC, WONT, opt]);
        else if (verb === WILL) this._send([IAC, DONT, opt]);
        return;
    }
  }

  // ─── Subnegotiation (IAC SB … IAC SE) ─────────────────────────────────────
  _handleSB(buf) {
    if (!buf.length) return;
    const opt = buf[0];
    if (opt === OPT_TTYPE && buf[1] === TTYPE_SEND && this._ttypeLocal) {
      this._sendTermType();
    }
    // Anything else: silently ignored. We never agreed to it, so a well-behaved
    // peer will not send it, and a badly-behaved one gets no reply rather than
    // an error it has no handler for.
  }

  _sendTermType() {
    const name = this.termTypes[this._ttypeIndex];
    // Walk the list on each probe and stick on the last entry, which is how a
    // client signals "that's all I have".
    if (this._ttypeIndex < this.termTypes.length - 1) this._ttypeIndex++;
    const reply = [IAC, SB, OPT_TTYPE, TTYPE_IS];
    for (let i = 0; i < name.length; i++) pushEscaped(reply, name.charCodeAt(i) & 0xFF);
    reply.push(IAC, SE);
    this._send(reply);
  }

  _sendNAWS() {
    // Sent once and never updated: the size is fixed for the duration of a call
    // by construction (see setWindow), so there are no resize events to report.
    if (this._nawsSent) return;
    this._nawsSent = true;
    const reply = [IAC, SB, OPT_NAWS];
    // 16-bit big-endian width then height. Neither 80/40 nor 25 hits the
    // escaping rule, but the size is caller-supplied now, so escape regardless.
    for (const v of [this.cols, this.rows]) {
      pushEscaped(reply, (v >> 8) & 0xFF);
      pushEscaped(reply, v & 0xFF);
    }
    reply.push(IAC, SE);
    this._send(reply);
  }

  _send(arr) {
    if (this.onSend) this.onSend(Uint8Array.from(arr));
  }
}

// A literal 0xFF inside a subnegotiation payload must be doubled.
function pushEscaped(arr, b) {
  arr.push(b);
  if (b === IAC) arr.push(IAC);
}

/**
 * Double every literal 0xFF in a payload stream bound for the peer, or an
 * X/Y/ZMODEM block reads as telnet commands. Payload only: negotiation replies
 * are already escaped and their IACs are commands, which is why this is a free
 * function (server.js's toBBSPayload). Returns the input itself when there is
 * nothing to escape, the common case.
 * @param {Uint8Array|Buffer} bytes
 * @returns {Uint8Array|Buffer} same type as the input
 */
function escapeIAC(bytes) {
  let n = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === IAC) n++;
  if (n === 0) return bytes;
  // Buffer in, Buffer out: server.js writes the result straight to a socket,
  // and a Uint8Array there would be a needless conversion on the one path that
  // is by definition carrying bulk data.
  const out = (typeof Buffer !== 'undefined' && Buffer.isBuffer(bytes))
    ? Buffer.allocUnsafe(bytes.length + n)
    : new Uint8Array(bytes.length + n);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) {
    out[j++] = bytes[i];
    if (bytes[i] === IAC) out[j++] = IAC;
  }
  return out;
}

module.exports = {
  TelnetFilter,
  escapeIAC,
  IAC, SE, SB, WILL, WONT, DO, DONT,
  OPT_SGA, OPT_TTYPE, OPT_NAWS, TTYPE_IS, TTYPE_SEND,
};
