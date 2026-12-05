'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// The menu an inbound SIP caller sees once their modem is connected: plain
// ASCII, no line wider than 40 columns (a C64 or an Atari may be calling), and
// terse, because at 300 bit/s this is thirty characters a second.
//
// Pure: bytes in through feed(), text out through send(), and a chosen
// destination out through dial(). The caller of this owns the line and the dial.

const CRLF = '\r\n';
const PAGE = 10;
const WIDTH = 39;

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '~' : s);
const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '?');

class Menu {
  /**
   * @param {object} o
   * @param {string} o.brand
   * @param {() => Array<{name:string, host:string, port:number}>} o.boards
   * @param {(text:string) => void} o.send
   * @param {(dest:string) => void} o.dial   a host:port or a sip: dial string
   * @param {() => void} o.hangup
   * @param {() => boolean} [o.sipDials]     may a sip: string be typed?
   */
  constructor(o) {
    this.o = o;
    this.page = 0; this.filter = ''; this.line = ''; this.active = false;
  }

  _list() {
    const all = this.o.boards() || [];
    if (!this.filter) return all;
    const f = this.filter.toLowerCase();
    return all.filter((b) => b.name.toLowerCase().includes(f) || b.host.toLowerCase().includes(f));
  }

  /** Show the menu (again): after CONNECT, and whenever a call to a board ends. */
  show(banner) {
    this.active = true; this.line = '';
    if (banner) this.o.send(CRLF + banner + CRLF);
    this._page();
  }

  _page() {
    const list = this._list();
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    if (this.page >= pages) this.page = pages - 1;
    const out = [''];
    out.push(clip(`${ascii(this.o.brand)} - pick a board`, WIDTH) + (this.filter ? ` [/${clip(ascii(this.filter), 12)}]` : ''));
    if (!list.length) out.push(this.filter ? 'No board matches.' : 'No boards listed.');
    list.slice(this.page * PAGE, this.page * PAGE + PAGE).forEach((b, i) => {
      const n = String(this.page * PAGE + i + 1).padStart(3);
      out.push(clip(`${n} ${ascii(b.name)}`, WIDTH));
    });
    out.push(`Page ${this.page + 1}/${pages}. #=dial N/P=page`);
    out.push('/text=find H=help Q=hang up');
    this.o.send(out.join(CRLF) + CRLF + '> ');
  }

  _help() {
    this.o.send([
      '',
      'Type a number to dial that board.',
      'N / P: next / previous page.',
      '/word: list only boards matching it;',
      '  a lone / shows them all again.',
      'Or type an address: host or host:port',
      ...(this.o.sipDials && this.o.sipDials() ? ['  or sip:number@server;user=..;pass=..'] : []),
      'Q: hang up.',
      '', '> ',
    ].join(CRLF));
  }

  /** Bytes from the caller while the menu has the line. */
  feed(buf) {
    if (!this.active) return;
    for (const b of buf) {
      if (b === 13 || b === 10) {
        if (b === 10 && this._lastCR) { this._lastCR = false; continue; }
        this._lastCR = b === 13;
        this.o.send(CRLF);
        const cmd = this.line.trim(); this.line = '';
        this._command(cmd);
        if (!this.active) return;
        continue;
      }
      this._lastCR = false;
      if (b === 8 || b === 127) {
        if (this.line.length) { this.line = this.line.slice(0, -1); this.o.send('\b \b'); }
      } else if (b >= 32 && b < 127 && this.line.length < 200) {
        this.line += String.fromCharCode(b);
        this.o.send(String.fromCharCode(b));
      }
    }
  }

  _command(cmd) {
    if (!cmd) { this.o.send('> '); return; }
    const up = cmd.toUpperCase();
    if (up === 'Q' || up === 'BYE' || up === 'ATH') { this.active = false; this.o.send('Goodbye.' + CRLF); this.o.hangup(); return; }
    if (up === 'N') { this.page++; this._page(); return; }
    if (up === 'P') { this.page = Math.max(0, this.page - 1); this._page(); return; }
    if (up === 'H' || up === '?') { this._help(); return; }
    if (cmd.startsWith('/')) { this.filter = cmd.slice(1).trim(); this.page = 0; this._page(); return; }
    if (/^\d+$/.test(cmd)) {
      const b = this._list()[parseInt(cmd, 10) - 1];
      if (!b) { this.o.send('No such entry.' + CRLF + '> '); return; }
      this._go(/^sips?:/i.test(b.host) ? b.host : `${b.host}:${b.port}`, b.name);
      return;
    }
    const typed = cmd.replace(/^ATD[TP]?\s*/i, '').trim();
    if (/^sips?:/i.test(typed)) {
      if (!(this.o.sipDials && this.o.sipDials())) { this.o.send('SIP dialling is off here.' + CRLF + '> '); return; }
      this._go(typed, typed.replace(/;pass=[^;]*/i, ''));
      return;
    }
    if (/^[A-Za-z0-9._-]+(:\d{1,5})?$/.test(typed) && /[.:]/.test(typed)) {
      this._go(typed.includes(':') ? typed : `${typed}:23`, typed);
      return;
    }
    this.o.send('?' + CRLF + '> ');
  }

  _go(dest, label) {
    this.active = false;
    this.o.send(`Dialling ${clip(ascii(label), WIDTH - 10)}...` + CRLF);
    this.o.dial(dest);
  }
}

module.exports = { Menu };
