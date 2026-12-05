/*
 * petsciiterm.js — the PETSCII terminal DIALECT: parser, colour maps, palette.
 *
 * fonts/petscii.js says what a byte means; this says what a C64 board's control
 * bytes DO, after SyncTERM's CTerm, which is what boards are written against.
 * No ANSI at all (a whole real session had no ESC), so it is a flat byte
 * dispatcher. A separate parser rather than a branch in ANSIParser: the mode is
 * fixed per board before the dial, so the two never interleave.
 *
 * SynthLink's own code, GPL-3.0-or-later.
 */

/**
 * The sixteen Commodore colours in CTerm's attribute order (white 1, red 2,
 * cyan 3). Colodore values; twelve were checked against a SyncTERM screenshot.
 */
export const C64_PALETTE = [
  '#000000',   //  0 black
  '#FFFFFF',   //  1 white
  '#813338',   //  2 red
  '#75CEC8',   //  3 cyan
  '#8E3C97',   //  4 purple
  '#56AC4D',   //  5 green
  '#2E2C9B',   //  6 blue
  '#EDF171',   //  7 yellow
  '#8E5029',   //  8 orange
  '#553800',   //  9 brown
  '#C46C71',   // 10 light red
  '#4A4A4A',   // 11 dark grey
  '#7B7B7B',   // 12 grey
  '#A9FF9F',   // 13 light green
  '#706DEB',   // 14 light blue
  '#B2B2B2',   // 15 light grey
];

/**
 * PETSCII colour byte -> CTerm attribute, one map per mode: the same byte lands
 * on a different attribute at 40 and 80 columns (white 1 vs 15). Non-colour
 * bytes are never looked up.
 */
const COLOUR_C40 = {
  5: 1, 28: 2, 30: 5, 31: 6, 129: 8, 144: 0, 149: 9, 150: 10,
  151: 11, 152: 12, 153: 13, 154: 14, 155: 15, 156: 4, 158: 7, 159: 3,
};

const COLOUR_C80 = {
  5: 15, 28: 4, 30: 2, 31: 1, 129: 5, 144: 0, 149: 6, 150: 12,
  151: 3, 152: 8, 153: 10, 154: 9, 155: 7, 156: 13, 158: 14, 159: 11,
};

export const COLOUR_MAPS = { c40: COLOUR_C40, c80: COLOUR_C80 };

/**
 * The C128 80-column palette: CGA in IBM attribute order (blue 1, red 4), which
 * COLOUR_C80 indexes. Levels 0x54/0xA8/0xFF, as measured off SyncTERM.
 */
export const CGA_PALETTE = [
  '#000000',   //  0 black
  '#0000A8',   //  1 blue
  '#00A800',   //  2 green
  '#00A8A8',   //  3 cyan
  '#A80000',   //  4 red
  '#A800A8',   //  5 magenta
  '#A85400',   //  6 brown
  '#A8A8A8',   //  7 light grey
  '#545454',   //  8 dark grey
  '#5454FF',   //  9 light blue
  '#54FF54',   // 10 light green
  '#54FFFF',   // 11 light cyan
  '#FF5454',   // 12 light red
  '#FF54FF',   // 13 light magenta
  '#FFFF54',   // 14 yellow
  '#FFFFFF',   // 15 white
];

/** A Commodore mode starts at attribute 15, as CTerm sets explicitly. */
export const C64_START_ATTR = 15;

/** Start attribute per map; C128 80x25 opens on 7. */
export const START_ATTRS = { c40: C64_START_ATTR, c80: 7 };

/** The charset pages, in the order fonts/index.js lists them for a PETSCII font. */
export const PAGE_UNSHIFTED = 0;
export const PAGE_SHIFTED = 1;

/**
 * Fold the echo ranges (0x60-0x7F, 0xE0-0xFE, 0xFF) onto the byte naming the
 * same glyph. The cell keeps the raw byte (clicks and copy use it); this is
 * applied at draw.
 */
export function canonicalByte(b) {
  if (b >= 0x60 && b <= 0x7F) return b + 0x60;        // -> 0xC0-0xDF
  if (b >= 0xE0 && b <= 0xFE) return b - 0x40;        // -> 0xA0-0xBE
  if (b === 0xFF) return 0xDE;
  return b;
}

/**
 * What a named key SENDS on a PETSCII board, after CTerm's petscii_keys; other
 * characters pass through raw. A string is the bytes; null sends nothing (an ANSI
 * sequence would print its tail into the board's input); undefined defers to the
 * ANSI table (only Break, which is telnet's). Modifiers are ignored, as CTerm
 * does. Backspace is 0x14: 0x7F is printable in PETSCII.
 */
const PETSCII_KEYS = {
  Backspace:  '\x14',    // DEL — the wrapping backspace, not ASCII BS
  Delete:     '\x14',    // CIO_KEY_DC maps to the same byte
  Insert:     '\x94',
  Enter:      '\x0D',    // stated rather than inherited: the ANSI path's '\r'
                         // happens to be the same byte, which is not a reason
  Home:       '\x13',
  End:        '\x93',    // CLR — the C64's shifted HOME
  ArrowUp:    '\x91',
  ArrowDown:  '\x11',
  ArrowLeft:  '\x9D',
  ArrowRight: '\x1D',
  F1: '\x85', F2: '\x89', F3: '\x86', F4: '\x8A',
  F5: '\x87', F6: '\x8B', F7: '\x88', F8: '\x8C',
  // Raw, named so the ANSI path's Shift+Tab (`ESC [ Z`) cannot leak through.
  Tab:        '\t',
  Escape:     '\x1B',
  // No PETSCII meaning and no raw byte: a C64 keyboard has none of these.
  PageUp: null, PageDown: null,
  F9: null, F10: null, F11: null, F12: null,
};

export function petsciiNamedSeq(name) {
  return Object.prototype.hasOwnProperty.call(PETSCII_KEYS, name)
    ? PETSCII_KEYS[name] : undefined;
}

/** The table itself, for the harness. Read-only by convention. */
export const PETSCII_KEY_TABLE = PETSCII_KEYS;

/**
 * A typed character -> the byte a C64 keyboard sends: a-z -> 0x41-0x5A, A-Z ->
 * 0xC1-0xDA, everything else unchanged. Right in both sets without knowing which
 * is selected, as a real keyboard is. CTerm passes keys raw; this follows the
 * hardware, which is what makes a login name match.
 */
export function petsciiEncodeByte(b) {
  if (b >= 0x61 && b <= 0x7A) return b - 0x20;        // a-z -> 0x41-0x5A
  if (b >= 0x41 && b <= 0x5A) return b + 0x80;        // A-Z -> 0xC1-0xDA
  return b;
}

/** petsciiEncodeByte over a whole string, to the bytes that go on the wire. */
export function petsciiEncode(str) {
  return Uint8Array.from(str, (c) => petsciiEncodeByte(c.charCodeAt(0) & 0xFF));
}

/**
 * PETSCII parser. Same surface as ANSIParser — construct with a Terminal,
 * call feed(bytes) — so main.js can hold one of each and route to it.
 *
 * @param {object} terminal  a Terminal
 * @param {object} [opts]    { colours: 'c40' | 'c80' }
 */
export class PETSCIIParser {
  constructor(terminal, opts = {}) {
    this.term = terminal;
    this.mode = COLOUR_MAPS[opts.colours] ? opts.colours : 'c40';
    this.colours = COLOUR_MAPS[this.mode];
    // Reverse is an attribute swap, as in current CTerm, so no reversed glyphs.
    this.reverse = false;
    this.reset();
  }

  /** Enter a colour map at the start of a call, resetting the dialect. */
  setMode(mode) {
    const m = COLOUR_MAPS[mode] ? mode : 'c40';
    if (m === this.mode) return;
    this.mode = m;
    this.colours = COLOUR_MAPS[m];
    this.reset();
  }

  /**
   * Change the colour map under a live board, keeping the shift set and reverse
   * and translating the colour through its control byte (both maps are
   * bijective over the same sixteen). Drawn cells re-read through the new palette.
   */
  changeMode(mode) {
    const m = COLOUR_MAPS[mode] ? mode : 'c40';
    if (m === this.mode) return;
    const from = this.colours, to = COLOUR_MAPS[m];
    const byte = Object.keys(from).find((b) => from[b] === this._fg);
    this.mode = m;
    this.colours = to;
    if (byte !== undefined) this._fg = to[byte];
    this._push();
  }

  /** Put the dialect's own state back. Called on construction and at cleanup. */
  reset() {
    this.reverse = false;
    this._fg = START_ATTRS[this.mode];
    this.term.charPage = PAGE_UNSHIFTED;
    this._push();
  }

  feed(bytes) { for (let i = 0; i < bytes.length; i++) this._consume(bytes[i]); }

  _consume(b) {
    const t = this.term;

    // Every control-range byte without a handler is swallowed, as in CTerm.
    if (b < 0x20 || (b >= 0x80 && b <= 0x9F)) {
      const c = this.colours[b];
      if (c !== undefined) { this._setColour(c); return; }

      switch (b) {
        case 0x07: t.bell(); return;                          // beep

        // 0x0D clears reverse, 0x8D does not (current CTerm and the hardware).
        case 0x0D: this._setReverse(false); this._cr(); return;
        case 0x8D: this._cr(); return;

        case 0x11: this._down(); return;                      // cursor down, scrolls
        case 0x91: if (t.cy > 0) t.cy--; return;              // cursor up, never scrolls
        case 0x1D: this._right(); return;                     // cursor right, wraps
        case 0x9D: this._left(); return;                      // cursor left, wraps
        case 0x13: t.cx = 0; t.cy = 0; return;                // home
        case 0x93: t.eraseDisplay(2); t.cx = 0; t.cy = 0; return;   // clear + home
        case 0x14: this._delete(); return;                    // wrapping backspace
        case 0x94: this._insert(); return;                    // insert, erase under
        case 0x12: this._setReverse(true); return;
        case 0x92: this._setReverse(false); return;
        case 0x0E: t.charPage = PAGE_SHIFTED; return;         // lower-case set
        case 0x8E: t.charPage = PAGE_UNSHIFTED; return;       // upper/graphics set
        default: return;                                      // reserved: dropped
      }
    }

    // Store the canonical byte, so echo ranges draw their originals.
    t.putChar(canonicalByte(b));
  }

  // ── Attributes ────────────────────────────────────────────────────────────

  _setColour(attr) {
    this._fg = attr;
    this._push();
  }

  _setReverse(on) {
    this.reverse = !!on;
    this._push();
  }

  /** Colour state to the Terminal: fg the colour, bg the one screen colour; swapped in reverse. */
  _push() {
    const t = this.term;
    const fg = this._fg;
    if (this.reverse) { t.fgColor = 0; t.bgColor = fg; }
    else { t.fgColor = fg; t.bgColor = 0; }
  }

  // ── Movement ─────────────────────────────────
  // After CTerm: cursor-right wraps and scrolls, cursor-up never scrolls, so
  // not the ANSI cursorRight()/cursorUp().

  _cr() { const t = this.term; t.cx = 0; this._down(); }

  _down() {
    const t = this.term;
    if (t.cy >= t.rows - 1) t.scrollUp(1);
    else t.cy++;
    t._wrapPending = false;
  }

  _right() {
    const t = this.term;
    if (t.cx >= t.cols - 1) { t.cx = 0; this._down(); }
    else t.cx++;
  }

  _left() {
    const t = this.term;
    if (t.cx > 0) { t.cx--; return; }
    if (t.cy > 0) { t.cx = t.cols - 1; t.cy--; }
  }

  /** 0x14 — a wrapping backspace that pulls the rest of the row left. */
  _delete() {
    const t = this.term;
    if (t.cx === 0) {
      if (t.cy === 0) return;
      t.cy--; t.cx = t.cols - 1;
    } else {
      t.cx--;
    }
    for (let c = t.cx; c < t.cols - 1; c++) {
      t.screen.get(c, t.cy).copyFrom(t.screen.get(c + 1, t.cy));
    }
    t.screen.get(t.cols - 1, t.cy).clear(t.fgColor, 0);
    // A row whose tail was pulled left is no longer a continuation.
    t._wrapped[t.cy] = false;
  }

  /** 0x94 — push the row right and blank the cell under the cursor. */
  _insert() {
    const t = this.term;
    for (let c = t.cols - 1; c > t.cx; c--) {
      t.screen.get(c, t.cy).copyFrom(t.screen.get(c - 1, t.cy));
    }
    t.screen.get(t.cx, t.cy).clear(t.fgColor, 0);
    t._wrapped[t.cy] = false;
  }
}
