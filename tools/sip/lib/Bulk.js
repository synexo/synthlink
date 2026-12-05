'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/sip — DEVELOPMENT ONLY. dial.js --bulk: numbered lines of pseudo-random text
// out, and the far end's echo checked line by line, so damage shows when it happened.

// Printable only: the echo loop reads text, '/' is EchoLine's command and '+' the escape.
const CHARS = (() => { let s = ''; for (let c = 0x21; c < 0x7f; c++) if (c !== 0x2f && c !== 0x2b) s += String.fromCharCode(c); return s; })();
const PAY = 56;
const LINE = 1 + 6 + 1 + PAY + 1;

function line(seq) {
  let x = Math.imul(seq, 2654435761) >>> 0 || 1, s = 'B' + String(seq).padStart(6, '0') + ' ';
  for (let i = 0; i < PAY; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; s += CHARS[x % CHARS.length]; }
  return s;
}

class Bulk {
  constructor(now) {
    this.t0 = now; this.sent = 0; this.bytesIn = 0; this.part = '';
    this.good = new Set(); this.damaged = 0; this.firstDamage = null; this.lastAt = now; this.secs = [];
  }

  next() { return line(++this.sent) + '\r'; }

  feed(buf, now) {
    this.bytesIn += buf.length; this.lastAt = now;
    for (const b of buf) {
      if (b === 13 || b === 10) { if (this.part) this._line(this.part, now); this.part = ''; }
      else { this.part += String.fromCharCode(b); if (this.part.length > 4 * LINE) { this._line(this.part, now); this.part = ''; } }
    }
  }

  _line(s, now) {
    const sec = Math.floor((now - this.t0) / 1000), row = this.secs[sec] || (this.secs[sec] = [0, 0]);
    const m = /^B(\d{6}) /.exec(s), seq = m ? +m[1] : 0;
    if (m && seq <= this.sent && s === line(seq)) { if (!this.good.has(seq)) { this.good.add(seq); row[0]++; } return; }
    if (s.length < 8 && s[0] !== 'B') return;            // a stray character or two, not a line
    row[1]++; this.damaged++;
    if (this.firstDamage === null) this.firstDamage = (now - this.t0) / 1000;
  }

  get missing() { return this.sent - this.good.size; }

  rows() {
    const out = [];
    for (let i = 0; i < this.secs.length; i++) out.push(`bulk ${String(i).padStart(3)}s good ${(this.secs[i] || [0, 0])[0]} damaged ${(this.secs[i] || [0, 0])[1]}`);
    return out;
  }

  summary() {
    const pct = this.sent ? (100 * this.good.size / this.sent).toFixed(1) : '0';
    return `bulk: sent ${this.sent} lines, ${this.good.size} back intact (${pct}%), ${this.damaged} damaged, ${this.missing} not back intact; ` +
      `first damage ${this.firstDamage === null ? 'none' : this.firstDamage.toFixed(1) + ' s'}; ${this.bytesIn} bytes in`;
  }
}

module.exports = { Bulk, line, LINE };
