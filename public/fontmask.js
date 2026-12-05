/*
 * fontmask.js — per-font sharpening strength, EDITED BY HAND.
 *
 * Served raw outside the bundle, so an edit needs only a browser reload. The
 * number is an unsharp-mask strength on the outline atlas's alpha,
 * a' = clamp(a + strength * (a - blur(a))). 0 (or absent) skips the pass, so the
 * atlas is byte-identical to no mask at all. Useful range about 0.2-0.8: start
 * at 0.4, steps of 0.1. Bitmap fonts and an outline font's graphics glyphs are
 * never sharpened. Ids are fonts/index.js's.
 */
export const MASK = {
  // ── Outline fonts: the ones this actually affects ──────────────────────
  astpx8x19: 0,        // "Pixel"  — AST PremiumExec. Already carries inkGamma 2.2.
  flexi160:  0,        // "Modern" — Flexi False 1.60, the desktop face.
  flexi135:  0,        // "Modern" — Flexi True, the mobile face.
  vga9x14px: 0,        // "Squat"  — IBM VGA 9x14 outline, i.e. 40-column mode.

  // ── Bitmap fonts: listed so the table is the full catalogue, but see above.
  vga8x16:   0,
  vga9x14:   0,
  vga9x14hr: 0,
};

/** Strength for a font id; anything not a positive number (typo, NaN) is 0, so a bad edit turns the mask off. */
export function maskFor(fontId) {
  const v = MASK[fontId];
  return (typeof v === 'number' && Number.isFinite(v) && v > 0) ? v : 0;
}
