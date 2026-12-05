/*
 * fonts/charsets.js - what a byte MEANS, per font.
 *
 * Nothing decodes: the atlas cell for byte i is drawn from the font's table, so
 * a charset belongs to the FONT (as in SyncTERM, where a font implies a
 * codepage). An entry naming none is CP437. Each descriptor has `chars` (256
 * strings for fillText), `isGraphics` (line graphics, which must meet their
 * neighbours and take the hard-edged path) and `blank` (positions drawn empty,
 * never as .notdef).
 *
 * SynthLink's own code, GPL-3.0-or-later.
 */

import { CP437_CHARS } from './cp437.js';
import { LATIN1_CHARS } from './latin1.js';
import {
  PETSCII_UC_CHARS, PETSCII_LC_CHARS,
  PETSCII_UC_GRAPHICS, PETSCII_LC_GRAPHICS,
  inRanges, petsciiBlank,
} from './petscii.js';
import {
  ATASCII_DRAW_CHARS, ATASCII_TEXT_CHARS, atasciiIsGraphics, atasciiBlank,
} from './atascii.js';

/** CP437's line-graphics block: shades, blocks and box drawing, one run. */
export const GRAPHICS_FIRST = 0xB0;
export const GRAPHICS_LAST = 0xDF;

/** CP437, the default for any font that names no charset. */
export const CP437 = {
  id: 'cp437',
  chars: CP437_CHARS,
  isGraphics: (c) => c >= GRAPHICS_FIRST && c <= GRAPHICS_LAST,
  // NUL and NBSP; the table stays a faithful transcription, blanking is policy.
  blank: (i) => i === 0x00 || i === 0xFF,
};

/**
 * ISO-8859-1, the Amiga's set. No graphics: 0xB0-0xDF are accented letters that
 * must stay in their cells; classifyStretch()'s fully-inked clause still catches
 * an edge-to-edge glyph.
 */
export const LATIN1 = {
  id: 'latin1',
  chars: LATIN1_CHARS,
  isGraphics: () => false,
  blank: (i) => i < 0x20 || (i >= 0x7F && i <= 0xA0),
};

/**
 * PETSCII is two descriptors: 0x0E and 0x8E switch the shifted and unshifted
 * sets in band, and their graphics runs differ, so a PETSCII font names a
 * `charsets` array and the atlas holds a page for each.
 */
export const PETSCII_UC = {
  id: 'petscii-uc',
  chars: PETSCII_UC_CHARS,
  isGraphics: (c) => inRanges(PETSCII_UC_GRAPHICS, c),
  blank: petsciiBlank,
};

export const PETSCII_LC = {
  id: 'petscii-lc',
  chars: PETSCII_LC_CHARS,
  isGraphics: (c) => inRanges(PETSCII_LC_GRAPHICS, c),
  blank: petsciiBlank,
};

/**
 * ATASCII: 0x80-0xFF are inverse glyphs (private-use `chars`), so `text` gives
 * the letters a selection copies.
 */
export const ATASCII = {
  id: 'atascii',
  chars: ATASCII_DRAW_CHARS,
  text: ATASCII_TEXT_CHARS,
  isGraphics: atasciiIsGraphics,
  blank: atasciiBlank,
};

/** The table a charset COPIES through: `text` where it has one, else `chars`. */
export const textOf = (cs) => cs.text || cs.chars;

/** The charset a font draws with; a multi-page font's first page (PETSCII's unshifted set). */
export const charsetOf = (font) =>
  (font && font.charsets && font.charsets[0]) || (font && font.charset) || CP437;

/** Every charset page of a font, in atlas order; `[charsetOf(font)]` for all but PETSCII. */
export const pagesOf = (font) =>
  (font && font.charsets) || [charsetOf(font)];

/** How many atlas pages a font has. */
export const pageCount = (font) => pagesOf(font).length;
