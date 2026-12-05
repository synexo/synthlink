/*
 * fonts/index.js — font registry + glyph-sheet builder.
 *
 * Bitmap fonts are CP437 ROMs: 256 glyphs, row-major, ceil(cellW / 8) bytes a
 * row, MSB leftmost. Outline fonts (kind 'ttf') declare their metrics here and
 * are rasterized into the same 256-cell atlas. Adding a font is a module beside
 * this one plus one FONTS entry; the renderer reads its metrics from the entry.
 *
 * Licence note: the font assets are third-party works under their own licences
 * (vga-9x14.js and every .woff2 in this directory are CC BY-SA 4.0 works by
 * VileR; the bitmap modules say so in their own headers, and the outline fonts'
 * attribution is in public/about.html because they are SERVED). Three of them
 * are ADAPTATIONS and the licence requires that to be stated — see PROVENANCE.md.
 * This registry is SynthLink's own code, GPL-3.0-or-later like the rest.
 */

import { VGA_FONT_8x16 } from './vga-8x16.js';
import { VGA_FONT_9x14 } from './vga-9x14.js';
import { CP437_CHARS } from './cp437.js';
import { charsetOf, pagesOf, LATIN1, PETSCII_UC, PETSCII_LC, ATASCII } from './charsets.js';
import { maskFor } from '../fontmask.js';

/**
 * The font catalogue. The Aa button cycles the visible entries in this order
 * (three slots: Pixel, Modern, Squat); the default must stay slot 0 because the
 * button only cycles forward. Every `hidden` entry has a job, stated on it.
 */
export const FONTS = [
  {
    // The outline path's fallback: a bitmap on the legacy path, so a failed
    // woff2 or a broken hybrid layout still gets a terminal with a true grid.
    id: 'vga8x16',
    name: 'IBM VGA 8×16',
    cellW: 8,
    cellH: 16,
    glyphs: VGA_FONT_8x16,
    hidden: true,
  },
  {
    // 40-column mode: selecting this font IS 40 columns. A 9x14 cell keeps a
    // double-width 40-column screen from doubling in height. Hidden: the
    // legacy-path reference for vga9x14hr, and saved preferences may name it.
    hidden: true,
    id: 'vga9x14',
    name: 'IBM VGA 9×14',
    cellW: 9,
    cellH: 14,
    cols: 40,
    glyphs: VGA_FONT_9x14,
  },
  {
    // Slot 1, "Pixel": a pixel trace of the AST PremiumExec ROM. Rasterized once
    // at the target size, every stem gets the same width, which the bitmap's
    // replication mask cannot give. 4:3 natively (80x25 at 1.347).
    id: 'astpx8x19',
    uiName: 'Pixel',
    name: 'AST PremiumExec (outline)',
    kind: 'ttf',
    cellW: 8,
    cellH: 19,
    file: 'fonts/Px437_AST_PremiumExec.woff2',
    family: 'Px437 AST PremiumExec',
    upem: 2000,
    advance: 800,
    ascent: 1500,
    descent: 400,
    capHeight: 1200,
    xHeight: 800,
    scale: 'hybrid',
    // Stem darkening, a' = (a/255)^(1/g) on partial coverage only: both ends
    // pinned, so no glyph grows and the 0-or-255 graphics glyphs are untouched.
    // 2.2 is the sRGB exponent; 1.0 turns it off.
    inkGamma: 1.0,
  },
  {
    // Slot 2, "Modern" on desktop: Flexi False narrowed 8/9 offline
    // (tools/fontaspect.py) so 80x25 presents at 1.600. The transform is in the
    // file because a canvas stretch would un-snap the hinted stems. Design grid
    // 16x32: cellH/cellW must equal (ascent + descent)/advance.
    id: 'flexi160',
    uiName: 'Modern',
    name: 'Flexi IBM VGA False 1.60',
    // On a narrow screen the "Modern" slot uses this file instead; see cycleFonts().
    mobileAltId: 'flexi135',
    kind: 'ttf',
    cellW: 16,
    cellH: 32,
    file: 'fonts/Flexi_IBM_VGA_False_A160_437.woff2',
    // Must differ from the source's family, or the two FontFaces collide.
    family: 'Flexi IBM VGA False A160 437',
    upem: 1600,
    advance: 800,      // 900 * 8/9 — the transform's whole point
    ascent: 1200,
    descent: 400,
    capHeight: 1000,   // unchanged: the transform touches X only
    xHeight: 700,
    scale: 'hybrid',
  },
  {
    // Flexi True, native: the "Modern" slot's face on a portrait phone, at the
    // AST's 1.350 aspect. Design grid 27x64 = 1600/675 exactly, the smallest
    // square-pixel grid for its non-square design units. ttftest re-reads the
    // metrics from the file.
    id: 'flexi135',
    // Same label: cycleFonts() substitutes it into "Modern", so it is hidden.
    uiName: 'Modern',
    hidden: true,
    name: 'Flexi IBM VGA True',
    kind: 'ttf',
    cellW: 27,
    cellH: 64,
    file: 'fonts/Flexi_IBM_VGA_True_437.woff2',
    family: 'Flexi IBM VGA True 437',
    upem: 1600,
    advance: 675,
    ascent: 1200,
    descent: 400,
    capHeight: 1000,
    xHeight: 700,
    scale: 'hybrid',
  },
  {
    // The 9x14 bitmap on the hybrid path: the bitmap arm against vga9x14px,
    // and the only entry exercising fontscale's 2-byte glyph-row stride.
    hidden: true,
    id: 'vga9x14hr',
    uiName: 'Squat',
    name: 'IBM VGA 9×14 (hybrid)',
    cellW: 9,
    cellH: 14,
    cols: 40,
    glyphs: VGA_FONT_9x14,
    scale: 'hybrid',
  },
  {
    // Slot 3, "Squat": VileR's Px437 trace of the 9x14 ROM, the 40-column face.
    // No aspect correction: 40x25 lands at 360x350. Design grid 9x14.
    id: 'vga9x14px',
    uiName: 'Squat',
    name: 'IBM VGA 9×14 (outline)',
    kind: 'ttf',
    cellW: 9,
    cellH: 14,
    cols: 40,
    file: 'fonts/Px437_IBM_VGA_9x14.woff2',
    family: 'Px437 IBM VGA 9x14',
    upem: 1600,
    advance: 900,
    ascent: 1100,
    descent: 300,
    capHeight: 900,
    xHeight: 600,
    scale: 'hybrid',
  },
  {
    // Board-specific (config/altfonts.txt), not in the cycle: Amiga Topaz 2+
    // with the Latin-1 charset, since Amiga boards are ISO-8859-1 and their art
    // is drawn against Topaz. Y stretched 1.2 offline (tools/topazsubset.py) to
    // the Amiga's 4:3; design grid 15x36, the smallest that keeps one-column
    // stems through the derive.
    hidden: true,
    id: 'topaz1200',
    uiName: 'Topaz',
    name: 'Amiga Topaz 2+ (outline)',
    kind: 'ttf',
    cellW: 15,
    cellH: 36,
    file: 'fonts/Topaz_a1200_Latin1.woff2',
    family: 'AmigaTopazUnicodeRus Nerd Font',
    upem: 1600,
    advance: 800,
    ascent: 1920,
    descent: 0,
    capHeight: 1440,
    xHeight: 960,
    scale: 'hybrid',
    charset: LATIN1,
  },
  {
    // Board-specific: SyncTERM's C64_40X25. The id names the mode, not the face.
    // Two charsets (0x0E / 0x8E switch them mid-screen), so `charsets`. Aspect
    // is the NTSC C64 pixel, 4/3; design grid 24x32 is exact on both axes.
    hidden: true,
    id: 'petscii40',
    uiName: 'PETSCII 40',
    name: 'BESCII (outline)',
    kind: 'ttf',
    cellW: 24,
    cellH: 32,
    cols: 40,
    file: 'fonts/Bescii_PETSCII.woff2',
    family: 'Bescii Mono',            // name ID 1 of the shipped file
    upem: 1536,
    advance: 1536,
    ascent: 1792,
    descent: 256,
    capHeight: 1792,                  // 7 of 8 rows; measured off 'A' and 'X'
    xHeight: 1280,                    // 5 of 8 rows; measured off 'x'
    scale: 'hybrid',
    charsets: [PETSCII_UC, PETSCII_LC],
    // C64 boards send no ANSI: these route the stream to the PETSCII parser
    // and put the Commodore palette on screen.
    emulation: 'petscii',
    palette: 'c64',
    petsciiColours: 'c40',            // the 40-column colour map; see petscii.js
  },
  {
    // Board-specific: SyncTERM's C128_80X25. Same face, the VDC's 2.4:1 pixel,
    // design grid 20x48. CTerm's C128 80-column mode uses the CGA palette.
    hidden: true,
    id: 'petscii80',
    uiName: 'PETSCII 80',
    name: 'BESCII 80 (outline)',
    kind: 'ttf',
    cellW: 20,
    cellH: 48,
    file: 'fonts/Bescii_PETSCII80.woff2',
    family: 'Bescii Mono 80',         // name ID 1 of the shipped file
    upem: 1920,
    advance: 1920,
    ascent: 4032,
    descent: 576,
    capHeight: 4032,                  // 7 of 8 rows
    xHeight: 2880,                    // 5 of 8 rows
    scale: 'hybrid',
    charsets: [PETSCII_UC, PETSCII_LC],
    emulation: 'petscii',
    palette: 'cga',
    petsciiColours: 'c80',
  },
  {
    // Board-specific: SyncTERM's ATARI_40X24 on 25 rows. font-atascii (CC0);
    // 0x80-0xFF are inverse glyphs minted by tools/atasciisubset.py. Same 4/3
    // cell as petscii40, design grid 24x32.
    hidden: true,
    id: 'atascii40',
    uiName: 'ATASCII 40',
    name: 'Atari ASCII (outline)',
    kind: 'ttf',
    cellW: 24,
    cellH: 32,
    cols: 40,
    file: 'fonts/Atari_ATASCII.woff2',
    family: 'Atari ASCII',            // name ID 1 of the shipped file
    upem: 2400,
    advance: 2400,
    ascent: 2800,
    descent: 400,
    capHeight: 2800,                  // 7 of 8 rows
    xHeight: 2000,                    // 5 of 8 rows
    scale: 'hybrid',
    charset: ATASCII,
    emulation: 'atascii',
    palette: 'atari',
  },
];

/** True for an outline (TTF) entry. Absent `kind` => bitmap, as it always was. */
export const isTTF = (font) => !!font && font.kind === 'ttf';

/** Columns this font implies. Only the 40-column font overrides it. */
export const fontCols = (font) => font.cols || 80;

/** Bytes per glyph row; throws for an outline font, which has no glyph array. */
export const fontStride = (font) => {
  if (isTTF(font)) throw new Error(`fontStride(): ${font.id} is an outline font and has no stride`);
  return (font.cellW + 7) >> 3;
};

/** The visible slots on a wide screen; prefer cycleFonts(mobile) in app code. */
export const CYCLE_FONTS = FONTS.filter((f) => !f.hidden);

/**
 * The cycle on this screen: same length and order on every device, with each
 * slot's `mobileAltId` substituted on a narrow one.
 */
export function cycleFonts(mobile) {
  return CYCLE_FONTS.map((f) => (mobile && f.mobileAltId ? fontById(f.mobileAltId) : f));
}

/** What the Aa button calls a font. Falls back to the technical name. */
export const fontLabel = (font) => (font && font.uiName) || (font && font.name) || '';

/** The font a new visitor gets, on every device. An outline font. */
export const DEFAULT_FONT_ID = 'astpx8x19';

/**
 * Where the renderer goes when an outline font will not load: a bitmap, since
 * another woff2 can fail the same way and a system font breaks the grid.
 */
export const FALLBACK_FONT_ID = 'vga8x16';

/** Resolve a font id; unknown ids get the default, not the hidden FONTS[0]. */
export function fontById(id) {
  return FONTS.find((f) => f.id === id)
      || FONTS.find((f) => f.id === DEFAULT_FONT_ID)
      || FONTS[0];
}

export function fontIndexById(id) {
  const i = FONTS.findIndex((f) => f.id === id);
  return i < 0 ? 0 : i;
}

/** Position of `id` in this device's cycle (0 if absent); a mobile face counts as its slot. */
export function cycleIndexById(id, mobile = false) {
  const i = cycleFonts(mobile).findIndex((f) => f.id === id);
  return i < 0 ? 0 : i;
}

/**
 * The font a narrow screen starts on: an entry flagged `mobileDefault`, else
 * the default. No entry carries the flag today; it picks a SLOT, where
 * `mobileAltId` substitutes a file into one.
 */
export function mobileDefaultFont() {
  return FONTS.find((f) => f.mobileDefault) || fontById(DEFAULT_FONT_ID);
}

/** The font a device gets before the user has expressed any preference. */
export const deviceDefaultFont = (mobile) =>
  (mobile ? mobileDefaultFont() : fontById(DEFAULT_FONT_ID));

/** All 256 glyphs of a bitmap font, white on transparent, tinted at draw time. */
export function buildFontSheet(font) {
  const { cellW, cellH, glyphs } = font;
  const stride = fontStride(font);
  const totalW = 256 * cellW;
  const canvas = new OffscreenCanvas(totalW, cellH);
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, totalW, cellH);

  const imgData = ctx.createImageData(totalW, cellH);
  const pixels = imgData.data; // RGBA Uint8ClampedArray

  for (let glyph = 0; glyph < 256; glyph++) {
    const glyphBase = glyph * cellH * stride;   // offset into the glyph array
    const xBase = glyph * cellW;                // pixel x of this glyph's left edge

    for (let row = 0; row < cellH; row++) {
      let bits = 0;
      for (let b = 0; b < stride; b++) bits = (bits << 8) | glyphs[glyphBase + row * stride + b];
      if (!bits) continue;             // blank row — leave it transparent
      const msb = stride * 8 - 1;
      for (let col = 0; col < cellW; col++) {
        // MSB of the first byte = leftmost pixel
        if ((bits >> (msb - col)) & 1) {
          const p = ((row * totalW) + xBase + col) * 4;
          pixels[p + 0] = 255; // R
          pixels[p + 1] = 255; // G
          pixels[p + 2] = 255; // B
          pixels[p + 3] = 255; // A
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * The hybrid path's sheet: every glyph already at device-pixel size through
 * the layout's row and column masks, the same for every glyph, so two copies of
 * a character are byte-identical wherever they land. No smoothing: interpolating
 * an 8-px source invents no detail and costs contrast.
 */
export function buildScaledFontSheet(font, layout) {
  const { cellW, cellH, glyphs } = font;
  // Padded by one column and row repeating the last, to cover a wide cell's
  // residue; see extendMask() in fontscale.js.
  const { padW, padH, srcColPad: srcCol, srcRowPad: srcRow } = layout;
  const stride = fontStride(font);
  const totalW = 256 * padW;
  const canvas = new OffscreenCanvas(totalW, padH);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, totalW, padH);

  const imgData = ctx.createImageData(totalW, padH);
  const pixels = imgData.data;
  const msb = stride * 8 - 1;

  // Unpack each source row once per glyph; the row mask then selects from them.
  const rowBits = new Int32Array(cellH);

  for (let glyph = 0; glyph < 256; glyph++) {
    const glyphBase = glyph * cellH * stride;
    for (let row = 0; row < cellH; row++) {
      let bits = 0;
      for (let b = 0; b < stride; b++) bits = (bits << 8) | glyphs[glyphBase + row * stride + b];
      rowBits[row] = bits;
    }

    const xBase = glyph * padW;
    for (let k = 0; k < padH; k++) {
      const bits = rowBits[srcRow[k]];
      if (!bits) continue;                       // blank row — stays transparent
      const rowOff = (k * totalW + xBase) * 4;
      for (let j = 0; j < padW; j++) {
        if ((bits >> (msb - srcCol[j])) & 1) {
          const p = rowOff + j * 4;
          pixels[p + 0] = 255;
          pixels[p + 1] = 255;
          pixels[p + 2] = 255;
          pixels[p + 3] = 255;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

// ── Outline (TTF) path ──────────────────────────────────────────────────────
// It fills the same 256-cell atlas with fillText, one glyph at an integer
// origin, so everything downstream is indifferent to which path drew it.

/**
 * Load an outline font and confirm the browser typesets with it. A failure must
 * never fall through to a system font, whose metrics would break the grid; the
 * caller falls back to a bitmap.
 */
export async function loadOutlineFont(font) {
  if (!isTTF(font)) return false;
  try {
    if (!self.FontFace || !self.document || !document.fonts) return false;
    if (!outlineFaceResident(font.family)) {
      const face = new FontFace(font.family, `url(${font.file})`);
      await face.load();
      document.fonts.add(face);
    }
    return outlineMetricsAgree(font);
  } catch (_) {
    return false;                                        // caller falls back
  }
}

/**
 * Is a FontFace for this family registered and loaded? Not document.fonts.check(),
 * which answers true for a family with no faces because the fallback is ready.
 */
function outlineFaceResident(family) {
  for (const face of document.fonts) {
    // FontFace.family round-trips with the quoting stripped.
    if (face.family.replace(/^["']|["']$/g, '') === family && face.status === 'loaded') {
      return true;
    }
  }
  return false;
}

/**
 * Measure the advance: a monospace face's is exactly advance/upem of the size,
 * so anything else means another font is in use or the metrics have drifted.
 */
function outlineMetricsAgree(font) {
  const probeSize = 64;                       // big enough that rounding is noise
  const expected = probeSize * font.advance / font.upem;
  const c = new OffscreenCanvas(8, 8);
  const g = c.getContext('2d');
  g.font = `${probeSize}px "${font.family}"`;
  // Two different characters: a proportional fallback would almost certainly
  // disagree between them, and any single glyph could coincide by chance.
  const a = g.measureText(CP437_CHARS[0x41]).width;   // 'A'
  const b = g.measureText(CP437_CHARS[0x69]).width;   // 'i'
  const tol = 0.02 * expected;                // 2% — subpixel rounding only
  return Math.abs(a - expected) < tol && Math.abs(b - expected) < tol;
}

/** Type-setting metrics with fontSize chosen so one advance equals `inkW`. */
export function outlineMetrics(font, inkW) {
  const fontSize = inkW * font.upem / font.advance;
  return {
    fontSize,
    baseline: Math.round(fontSize * font.ascent / font.upem),
    cellPx: fontSize * (font.ascent + font.descent) / font.upem,
  };
}

/**
 * Alpha at or above which a design-grid pixel counts as ink. At the design grid
 * a faithful rasterization gives only 0 or 255, so anything between is error;
 * 50% would let spill close the one-pixel gaps of the double-line box glyphs.
 */
export const DERIVE_THRESHOLD = 192;

/**
 * Rasterize an outline font on its own design grid and threshold it to 1 bit,
 * giving a bitmap-shaped { cellW, cellH, glyphs }. The bitmap classifier then
 * picks the full-cell glyphs, which are drawn from it with hard edges so they
 * tile; ttftest cross-checks against the file's bounding boxes.
 */
export function deriveOutlineBitmap(font) {
  const W = font.cellW, H = font.cellH;
  const stride = (W + 7) >> 3;
  // One 256-cell strip per charset page (two only for PETSCII).
  const pages = pagesOf(font);
  const cells = 256 * pages.length;
  const glyphs = new Uint8Array(cells * H * stride);

  // Rasterize the whole set in one strip at the design grid.
  const totalW = cells * W;
  const c = new OffscreenCanvas(totalW, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.clearRect(0, 0, totalW, H);
  const m = outlineMetrics(font, W);
  g.font = `${m.fontSize}px "${font.family}"`;
  g.textBaseline = 'alphabetic';
  g.fillStyle = '#fff';
  for (let i = 0; i < cells; i++) {
    const cs = pages[i >> 8];
    if (cs.blank(i & 255)) continue;                     // no printable character
    g.fillText(cs.chars[i & 255], i * W, m.baseline);    // one glyph, integer origin
  }

  const d = g.getImageData(0, 0, totalW, H).data;
  for (let i = 0; i < cells; i++) {
    for (let row = 0; row < H; row++) {
      for (let col = 0; col < W; col++) {
        if (d[((row * totalW) + i * W + col) * 4 + 3] >= DERIVE_THRESHOLD) {
          const byte = i * H * stride + row * stride + (col >> 3);
          glyphs[byte] |= 0x80 >> (col & 7);
        }
      }
    }
  }
  // classifyStretch() reads the charset from this object, not the registry entry.
  return {
    id: `${font.id}:derived`, cellW: W, cellH: H, glyphs,
    charset: font.charset, charsets: font.charsets,
  };
}

/**
 * The ink-gamma curve, a' = 255 * (a / 255) ^ (1 / g), as a 256-entry table so
 * ttftest can hold it monotonic, endpoint-pinned and exactly the identity at g = 1.
 */
export function inkGammaLUT(g) {
  const lut = new Uint8Array(256);
  for (let a = 0; a < 256; a++) {
    // g === 1 short-circuits rather than relying on Math.pow(x, 1) — it does
    // return x exactly, but the identity is load-bearing enough to state.
    lut[a] = g === 1 ? a : Math.round(255 * Math.pow(a / 255, 1 / g));
  }
  return lut;
}

/**
 * Unsharp mask over an alpha plane, a' = clamp(a + amount * (a - blur(a))),
 * blur a separable 1-2-1 tent. Taps are clamped to the CELL, so one glyph's ink
 * never smears into its neighbour. amount 0 is the identity, a uniform region is
 * fixed, and a transparent pixel stays transparent. `skip` flags cells to leave
 * untouched (the graphics glyphs). Returns a new plane.
 */
export function unsharpAlpha(a, w, h, cellW, amount, skip) {
  const out = new Uint8Array(a);            // copy: amount 0 returns it as-is
  if (!(amount > 0)) return out;

  const cells = Math.floor(w / cellW);

  for (let c = 0; c < cells; c++) {
    if (skip && skip[c]) continue;
    const x0 = c * cellW, x1 = x0 + cellW - 1;

    for (let y = 0; y < h; y++) {
      // Row-clamped neighbours, computed once per row rather than per pixel.
      const yUp = (y > 0 ? y - 1 : 0) * w;
      const yMid = y * w;
      const yDn = (y < h - 1 ? y + 1 : h - 1) * w;

      for (let x = x0; x <= x1; x++) {
        const xL = x > x0 ? x - 1 : x0;     // CELL edges, not image edges
        const xR = x < x1 ? x + 1 : x1;

        // Separable 1-2-1 both ways == this 3x3 / 16.
        const blur = (
          a[yUp + xL] + 2 * a[yUp + x] + a[yUp + xR] +
          2 * (a[yMid + xL] + 2 * a[yMid + x] + a[yMid + xR]) +
          a[yDn + xL] + 2 * a[yDn + x] + a[yDn + xR]
        ) / 16;

        const v = Math.round(a[yMid + x] + amount * (a[yMid + x] - blur));
        out[yMid + x] = v < 0 ? 0 : (v > 255 ? 255 : v);
      }
    }
  }
  return out;
}

/**
 * The outline font's atlas, in passes: (1) stretch glyphs as hard-edged pixels
 * through the masks so they tile, (2) letterforms by fillText, antialiased,
 * because an outline's grey pixels carry real shape, (3) ink gamma and
 * (4) sharpening on the alpha channel.
 */
export function buildOutlineFontSheet(font, layout, derived, stretch) {
  const { inkW, padW, padH, srcColPad: srcCol, srcRowPad: srcRow } = layout;
  const pages = pagesOf(font);
  const cells = 256 * pages.length;
  const totalW = cells * padW;
  const canvas = new OffscreenCanvas(totalW, padH);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, totalW, padH);

  // ── Pass 1: stretch glyphs, from the thresholded design-grid bitmap ──────
  const stride = (derived.cellW + 7) >> 3;
  const msb = stride * 8 - 1;
  const img = ctx.createImageData(totalW, padH);
  const px = img.data;
  let anyStretch = false;

  for (let i = 0; i < cells; i++) {
    if (!stretch[i]) continue;
    anyStretch = true;
    const base = i * derived.cellH * stride;
    const xBase = i * padW;
    for (let k = 0; k < padH; k++) {
      const r = srcRow[k];
      let bits = 0;
      for (let b = 0; b < stride; b++) bits = (bits << 8) | derived.glyphs[base + r * stride + b];
      if (!bits) continue;
      const rowOff = (k * totalW + xBase) * 4;
      for (let j = 0; j < padW; j++) {
        if ((bits >> (msb - srcCol[j])) & 1) {
          const p = rowOff + j * 4;
          px[p] = px[p + 1] = px[p + 2] = px[p + 3] = 255;
        }
      }
    }
  }
  if (anyStretch) ctx.putImageData(img, 0, 0);

  // ── Pass 2: letterforms, via fillText ────────────────────────────────────
  const m = outlineMetrics(font, inkW);
  ctx.font = `${m.fontSize}px "${font.family}"`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';                       // white on transparent; tinted downstream
  ctx.imageSmoothingEnabled = true;             // outline path only

  for (let i = 0; i < cells; i++) {
    const cs = pages[i >> 8];
    if (stretch[i]) continue;                   // drawn in pass 1
    if (cs.blank(i & 255)) continue;            // no printable character, never .notdef
    // One glyph per call: text runs get kerning and fractional advances. The pad
    // column stays blank at the right of the cell and reads as tracking.
    ctx.fillText(cs.chars[i & 255], i * padW, m.baseline);
  }

  // Passes 3 and 4 share one read-back of the alpha (fillStyle is white, so
  // coverage is all in alpha). Gamma first, so sharpening works on the weights
  // that will be drawn; it pins 0 and 255 so it can run over the whole strip.
  // Sharpening rings, so the cells pass 1 drew are skipped via stretch[].
  const g = font.inkGamma;
  const sharpen = maskFor(font.id);
  if ((g && g !== 1) || sharpen > 0) {
    const sheet = ctx.getImageData(0, 0, totalW, padH);
    const sp = sheet.data;

    if (g && g !== 1) {
      const lut = inkGammaLUT(g);
      for (let p = 3; p < sp.length; p += 4) sp[p] = lut[sp[p]];
    }

    if (sharpen > 0) {
      // De-interleave to a bare alpha plane and back. The copy is one pass over
      // a quarter of the buffer; keeping the kernel off ImageData is what lets
      // it be tested without a canvas at all.
      const plane = new Uint8Array(totalW * padH);
      for (let i = 0, p = 3; i < plane.length; i++, p += 4) plane[i] = sp[p];
      const sharp = unsharpAlpha(plane, totalW, padH, padW, sharpen, stretch);
      for (let i = 0, p = 3; i < sharp.length; i++, p += 4) sp[p] = sharp[i];
    }

    ctx.putImageData(sheet, 0, 0);
  }

  return canvas;
}
