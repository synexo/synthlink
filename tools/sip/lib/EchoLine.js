'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/sip — DEVELOPMENT ONLY. The line answer.js gives a connected modem: the
// banner, every character echoed, and the commands. Its own module so replay.js
// can answer a capture's typing as the call did and keep its transmit exact.
// A subclass supplies dsp, info, note(s), stats() and hangup(why).

const CRLF = '\r\n';
// A rate as a modem states it: V.90's 8000·D/6 is 49 333.33…, reported 49333.
const bpsText = (b) => (typeof b === 'number' ? String(Math.floor(b)) : String(b));
const banner = (info) => [
  '', 'SynthLink real-modem test', '-------------------------',
  `Connected: ${info.protocol} ${bpsText(info.bps)} bps` +
    (info.errorControl && info.errorControl !== 'NONE' ? `, ${info.errorControl}${info.compression ? ' / ' + info.compression : ''}` : ', no error control'),
  'What you type comes back. Commands, each on a line of its own:',
  '  /stats       this call\'s figures',
  '  /flood [kB]  numbered test lines downstream (default 16 kB)',
  '  /retrain     this end asks for a retrain',
  '  /reneg bps   this end asks for a rate renegotiation (V.32bis, V.34, V.90)',
  '  /bye         hang up', '', '',
].join(CRLF);

class EchoLine {
  constructor() {
    this.out = [];                       // bytes waiting for the modem's transmitter
    this.bytesIn = 0; this.bytesOut = 0; this.line = '';
  }

  greet(info) { this.send(Buffer.from(banner(info), 'latin1')); }

  send(buf) { this.out.push(buf); this.pump(); }

  /** Feed the transmitter a little at a time, so a flood never floods. */
  pump() {
    const dsp = this.dsp;
    if (!dsp || !dsp.connected) return;
    // Up to 256 bytes a write across queued pieces: V.42 frames each write on its own.
    while (this.out.length && (dsp.txPending || 0) < 256) {
      const parts = []; let n = 0;
      while (this.out.length && n < 256) {
        const b = this.out.shift(), take = b.subarray(0, 256 - n);
        if (take.length < b.length) this.out.unshift(b.subarray(take.length));
        parts.push(take); n += take.length;
      }
      dsp.write(Buffer.concat(parts)); this.bytesOut += n;
    }
    if (this.sock && this.sock.isPaused() && this.out.length === 0) this.sock.resume();
  }

  echo(buf) {
    this.bytesIn += buf.length;
    for (const b of buf) {
      if (b === 13 || b === 10) {
        if (b === 13) this.send(Buffer.from(CRLF));
        // From the line's last '/': whatever came before it (a stray character
        // from the far end's start-up, say) is not part of the command.
        const at = this.line.lastIndexOf('/');
        const cmd = at >= 0 ? this.line.slice(at).trim() : ''; this.line = '';
        if (cmd.startsWith('/')) this.command(cmd);
      } else if (b === 8 || b === 127) {
        if (this.line.length) { this.line = this.line.slice(0, -1); this.send(Buffer.from('\b \b')); }
      } else {
        this.line += String.fromCharCode(b);
        this.send(Buffer.from([b]));
      }
    }
  }

  command(cmd) {
    const [verb, arg] = cmd.toLowerCase().split(/\s+/);
    if (verb === '/bye') { this.send(Buffer.from('Goodbye.' + CRLF)); setTimeout(() => this.hangup('user'), 1500); return; }
    if (verb === '/stats') {
      const reply = this.stats();
      this.note(`/stats reply ${JSON.stringify(reply)}`);      // so replay.js can send it again
      this.send(Buffer.from(reply.join(CRLF) + CRLF));
      return;
    }
    if (verb === '/flood') {
      const kb = Math.max(1, Math.min(1024, +arg || 16));
      const lines = []; let n = 0, size = 0;
      while (size < kb * 1024) { const l = `${String(++n).padStart(6, '0')} The quick brown fox jumps over the lazy dog 0123456789${CRLF}`; lines.push(l); size += l.length; }
      this.note(`/flood ${kb} kB (${n} lines)`);
      this.send(Buffer.from(lines.join('') + `-- end of flood: ${n} lines --${CRLF}`, 'latin1'));
      return;
    }
    if (verb === '/retrain' || verb === '/reneg') {
      const hs = this.dsp && this.dsp._handshake, p = (hs && hs._protocol) || (this.info && this.info.instance), fn = verb === '/retrain' ? 'retrain' : 'renegotiate';
      const ok = !!(p && typeof p[fn] === 'function' && p[fn](+arg) !== false);
      this.note(`${verb}${arg ? ' ' + arg : ''}: ${ok ? 'asked' : 'refused'}`);
      this.send(Buffer.from(`${verb} ${ok ? 'asked' : 'refused'}${CRLF}`));
      return;
    }
    this.send(Buffer.from(`? ${cmd}${CRLF}`));
  }
}

module.exports = { EchoLine, CRLF, bpsText };
