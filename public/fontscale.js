/*
 * fontscale.js — hybrid ratio glyph scaling. Pure arithmetic; no DOM, no canvas.
 *
 * Letting CSS stretch the backing store varies the resampling phase per cell,
 * so stems alternate 1 and 2 device pixels. The hybrid path (`scale: 'hybrid'`)
 * prescales every glyph once and blits 1:1, locking the phase to the glyph.
 * Every number derives from the arguments: no font, resolution or device
 * constants.
 *
 * SynthLink's own code, GPL-3.0-or-later.
 */

import { CP437, charsetOf, pagesOf } from './fonts/charsets.js';

// Fonts carry their aspect in the asset, so layout() applies none; pixelAspect()
// is for an uncorrected square-pixel bitmap, of which none ships.
export const PIXEL_ASPECT = 1.0;

/** True if this font takes the hybrid path. Absent flag => legacy, unchanged. */
export const isHybrid = (font) => !!font && font.scale === 'hybrid';

// ── Glyph introspection: measured from the bitmap, never by codepoint ──────

/** One glyph row as a bit field, MSB leftmost; not shared, to keep this DOM-free. */
function glyphRowBits(font, code, row) {
  const stride = (font.cellW + 7) >> 3;
  const base = code * font.cellH * stride + row * stride;
  let bits = 0;
  for (let b = 0; b < stride; b++) bits = (bits << 8) | font.glyphs[base + b];
  return bits;
}

/** Is source column `col` clear across every row of glyph `code`? */
export function glyphColumnBlank(font, code, col) {
  const msb = ((font.cellW + 7) >> 3) * 8 - 1;
  for (let r = 0; r < font.cellH; r++) {
    if ((glyphRowBits(font, code, r) >> (msb - col)) & 1) return false;
  }
  return true;
}

/** Is source row `row` clear across every column of glyph `code`? */
export function glyphRowBlank(font, code, row) {
  return glyphRowBits(font, code, row) === 0;
}

/**
 * Is column `col` clear in EVERY glyph? Font-wide because the mask is. False for
 * the last column of a CP437 font, whose box glyphs reach it to join.
 */
export function fontColumnBlank(font, col) {
  for (let c = 0; c < 256; c++) if (!glyphColumnBlank(font, c, col)) return false;
  return true;
}

/** Font-wide equivalent on the vertical axis — blank leading / descender rows. */
export function fontRowBlank(font, row) {
  for (let c = 0; c < 256; c++) if (!glyphRowBlank(font, c, row)) return false;
  return true;
}

// Edge-contact flags: bit 0 an X edge, bit 1 a Y edge.
export const STRETCH_X = 1;
export const STRETCH_Y = 2;

// CP437's line-graphics block; it lives with the encodings in fonts/charsets.js.
export { GRAPHICS_FIRST, GRAPHICS_LAST } from './fonts/charsets.js';
export const isGraphicsCode = (c) => CP437.isGraphics(c);

/**
 * Which glyphs must meet their neighbours, and on which axis. The SET is the
 * charset's graphics range or any glyph with a fully inked row or column (not a
 * bounding box: `J` spans the cell); the AXES are which edges its ink touches.
 * Edge contact alone flags most letters, which ink column 0. A flagged glyph
 * takes the hard-edged path. Returns 256 entries a page.
 */
export function classifyStretch(font) {
  // Classified page by page: PETSCII's two sets disagree on 0x61-0x7A.
  const pages = pagesOf(font);
  const out = new Uint8Array(256 * pages.length);
  const W = font.cellW, H = font.cellH;
  for (let c = 0; c < out.length; c++) {
    const isGraphics = pages[c >> 8].isGraphics;
    // An inkless glyph leaves the bbox crossed and is never stretched.
    let minCol = W, maxCol = -1, minRow = H, maxRow = -1;
    // `colAll` ANDs every row: a bit left set is a column inked in every row.
    const msb = ((W + 7) >> 3) * 8 - 1;
    let solidRow = false;
    let colAll = -1;                                    // all ones
    for (let r = 0; r < H; r++) {
      const bits = glyphRowBits(font, c, r);
      colAll &= bits;
      if (!bits) continue;
      if (r < minRow) minRow = r;
      maxRow = r;
      let inRow = 0;
      for (let col = 0; col < W; col++) {
        if ((bits >> (msb - col)) & 1) {
          if (col < minCol) minCol = col;
          if (col > maxCol) maxCol = col;
          inRow++;
        }
      }
      if (inRow === W) solidRow = true;
    }
    if (maxCol < 0) { out[c] = 0; continue; }          // no ink
    let solidCol = false;
    for (let col = 0; col < W; col++) if ((colAll >> (msb - col)) & 1) solidCol = true;

    // Part 1: is this a glyph that has to meet its neighbours at all?
    // Part 1: must it meet its neighbours? (`c & 255`: predicates take a byte.)
    if (!isGraphics(c & 255) && !solidRow && !solidCol) { out[c] = 0; continue; }

    // Part 2: which edges does it reach?
    let flags = 0;
    if (minCol === 0 || maxCol === W - 1) flags |= STRETCH_X;
    if (minRow === 0 || maxRow === H - 1) flags |= STRETCH_Y;
    out[c] = flags;
  }
  return out;
}

// ── Duplication masks ───────────────────────────────────────────────────────

/**
 * Fixed nearest-neighbour mask for one axis, src[j] = floor(j * srcN / dstN),
 * the same for all 256 glyphs. On a downscale it forces in the last source index
 * when that is font-wide advance space, or adjacent glyphs would touch.
 */
export function buildMask(srcN, dstN, lastBlank) {
  const mask = new Int32Array(dstN);
  for (let j = 0; j < dstN; j++) mask[j] = Math.floor((j * srcN) / dstN);
  if (dstN < srcN && lastBlank && mask[dstN - 1] !== srcN - 1) {
    mask[dstN - 1] = srcN - 1;
  }
  return mask;
}

/**
 * The mask plus one entry repeating the last. A cell rect is inkW or inkW + 1
 * wide, so the atlas cell is one larger and its extra column copies the glyph's
 * last: a box glyph keeps reaching the edge, a letter gets blank tracking, and
 * the blit stays 1:1. Scaling to the rect instead shifted an interior column.
 */
export function extendMask(mask) {
  const out = new Int32Array(mask.length + 1);
  out.set(mask);
  out[mask.length] = mask[mask.length - 1];
  return out;
}

// ── Cell rectangles ─────────────────────────────────────────────────────────

/**
 * Edge table for one axis, edges[i] = round(i * D / n): contiguous, so cells
 * tile, ending exactly at D, with the residue spread across the row.
 */
export function cellEdges(n, D) {
  const e = new Int32Array(n + 1);
  for (let i = 0; i <= n; i++) e[i] = Math.round((i * D) / n);
  return e;
}

// ── Aspect and layout ───────────────────────────────────────────────────────

/**
 * Device height of one source pixel over its width,
 * (C * W) / (R * H) / targetAspect. 1.35 is right only for a 9-wide cell; an
 * 8-wide one wants 1.2.
 */
export function pixelAspect(cellW, cellH, cols, rows, targetAspect) {
  return ((cols * cellW) / (rows * cellH)) / targetAspect;
}

/**
 * A complete hybrid layout for one font at one device size. Width drives; the
 * available height clamps the pitch and letterboxes rather than overflowing.
 *
 * @param {object}  font     registry entry (cellW, cellH, glyphs)
 * @param {number}  cols
 * @param {number}  rows
 * @param {number}  availW   available width  in DEVICE pixels
 * @param {number}  availH   available height in DEVICE pixels
 * @param {object} [opts]    { pixelAspect, lastColBlank, lastRowBlank }
 * @returns {object} layout
 */
export function layout(font, cols, rows, availW, availH, opts = {}) {
  const W = font.cellW, H = font.cellH;
  // Square unless overridden (the harness proves the arithmetic generalizes).
  const pa = opts.pixelAspect != null ? opts.pixelAspect : PIXEL_ASPECT;

  // Floor once: a fractional budget (dpr 2.625) can round Dw a pixel outside
  // the box, and the browser resampling it away undoes the snap.
  availW = Math.max(1, Math.floor(availW));
  availH = Math.max(1, Math.floor(availH));

  const cellRatio = (H / W) * pa;

  // Width-driven, clamped by the height the layout actually has.
  const pitchX = Math.min(availW / cols, (availH / rows) / cellRatio);
  const pitchY = pitchX * cellRatio;

  // Floor is the snap.
  const inkW = Math.max(1, Math.floor(pitchX));
  const inkH = Math.max(1, Math.floor(pitchY));

  // From the fractional pitch, so the residue stays 0-or-1 px a cell.
  const Dw = Math.round(cols * pitchX);
  const Dh = Math.round(rows * pitchY);

  const lastColBlank = opts.lastColBlank != null
    ? opts.lastColBlank : fontColumnBlank(font, W - 1);
  const lastRowBlank = opts.lastRowBlank != null
    ? opts.lastRowBlank : fontRowBlank(font, H - 1);

  const srcCol = buildMask(W, inkW, lastColBlank);
  const srcRow = buildMask(H, inkH, lastRowBlank);

  return {
    cols, rows,
    cellW: W, cellH: H,
    pixelAspect: pa,
    pitchX, pitchY,
    inkW, inkH,
    // Atlas cell, one larger each way to supply a wide cell's extra pixel.
    padW: inkW + 1,
    padH: inkH + 1,
    Dw, Dh,
    srcCol,
    srcRow,
    srcColPad: extendMask(srcCol),
    srcRowPad: extendMask(srcRow),
    xEdges: cellEdges(cols, Dw),
    yEdges: cellEdges(rows, Dh),
  };
}
