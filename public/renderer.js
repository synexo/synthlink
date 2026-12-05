// SPDX-License-Identifier: GPL-3.0-or-later
//
// Copyright (C) 2026 Joseph Quinn
//
// Originates in synthdoor <https://github.com/synexo/synthdoor>, distributed
// under the MIT License. Modified for multi-font support: cell
// metrics moved from module constants to per-instance.
// Incorporated here by the copyright holder under the GNU General Public
// License version 3 or later.
//
// This program is free software: you can redistribute it and/or modify it under
// the terms of the GNU General Public License as published by the Free Software
// Foundation, either version 3 of the License, or (at your option) any later
// version. Distributed WITHOUT ANY WARRANTY; without even the implied warranty
// of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

/**
 * renderer.js — Canvas terminal renderer.
 *
 * Every frame force-redraws the old and new cursor cells and every selected cell
 * from the cell buffer before drawing the overlays, so nothing accumulates.
 *
 * Legacy path: source-resolution backing store, CSS-stretched; one sheet per
 * (fg, bg) pair (fill bg, fg masked by the glyph sheet, composite). Hybrid path
 * (`scale: 'hybrid'` plus device metrics from main.js): device-pixel backing
 * store, a prescaled atlas tinted per fg only, and per cell a bg fillRect then
 * a 1:1 glyph blit, because a cell is inkW or inkW + 1 wide and the residue
 * must get background but no glyph.
 */

import { buildFontSheet, buildScaledFontSheet, fontById, DEFAULT_FONT_ID,
         FALLBACK_FONT_ID, isTTF, loadOutlineFont, deriveOutlineBitmap,
         buildOutlineFontSheet } from './fonts/index.js';
// STRETCH_X decides per glyph whether a blit may take the extension column.
import { isHybrid, layout as scaleLayout, classifyStretch,
         STRETCH_X } from './fontscale.js';
import { C64_PALETTE, CGA_PALETTE } from './petsciiterm.js';
import { ATARI_PALETTE } from './atasciiterm.js';
import { pageCount } from './fonts/charsets.js';

/** The sixteen colours a font draws in; VGA unless it names a `palette`. */
export function paletteFor(font) {
  if (font && font.palette === 'c64') return C64_PALETTE;
  if (font && font.palette === 'cga') return CGA_PALETTE;
  if (font && font.palette === 'atari') return ATARI_PALETTE;
  return VGA_PALETTE;
}

export const VGA_PALETTE = [
  '#000000','#AA0000','#00AA00','#AA5500',
  '#0000AA','#AA00AA','#00AAAA','#AAAAAA',
  '#555555','#FF5555','#55FF55','#FFFF55',
  '#5555FF','#FF55FF','#55FFFF','#FFFFFF',
];

// Defaults only: a cell's size is the instance's cellW / cellH.
export const CHAR_W = 8;
export const CHAR_H = 16;

export class Renderer {
  constructor(canvas, cols, rows, font = fontById(DEFAULT_FONT_ID)) {
    this.canvas = canvas;
    this.ctx    = canvas.getContext('2d');
    this.cols   = cols;
    this.rows   = rows;
    this.font   = font;
    this.cellW  = font.cellW;
    this.cellH  = font.cellH;
    this.canvas.width  = cols * this.cellW;
    this.canvas.height = rows * this.cellH;

    this._fontSheet    = null;
    this._tintedSheets = new Map();

    // Changes only with the font; setFont() is the only writer.
    this.palette       = paletteFor(font);

    // ── Hybrid path state: `_layout` non-null is what selects that path ────
    this._layout      = null;   // fontscale.layout() result
    this._stretch     = null;   // Uint8Array(256) per-glyph axis flags
    this._scaledSheet = null;   // prescaled white-on-transparent atlas
    this._fgSheets    = new Map();   // fg index -> tinted prescaled atlas
    this._deviceW     = 0;      // last device box handed to setDeviceMetrics
    this._deviceH     = 0;

    // ── Outline (TTF) path state ──────────────────────────────────────────
    this._derived     = null;   // thresholded design-grid bitmap, for stretch glyphs
    this._blankCache  = null;
    this._atlasToken  = 0;      // guards an async build against a newer one
    this._outlineFailed = null; // id of a font whose file would not load
    // One pixel the CURRENT base sheet inked. It is the witness restore()
    // reads to tell a live sheet from one the browser emptied while hidden.
    this._probe       = null;
    /** Called with (font, fallback) when an outline font's file will not load. */
    this.onFontUnavailable = null;
    /** Called with (font) when an async outline atlas becomes available. */
    this.onAtlasReady = null;

    // Packed per-cell "last drawn" cache. -1 = never drawn.
    // pack = byte | (page<<8) | (fg<<12) | (bg<<16)
    this._lastDrawn = new Int32Array(cols * rows).fill(-1);

    // Previous cursor position — must be force-redrawn to erase cursor artifact
    this._prevCursorCol = -1;
    this._prevCursorRow = -1;

    this._built = false;
  }

  async init() {
    // An outline font has no legacy sheet; its atlas waits for device metrics.
    if (!isTTF(this.font)) {
      this._fontSheet = buildFontSheet(this.font);
      this._probe = this._findProbe(this._fontSheet, this.cellW, this.cellH);
    }
    this._built = true;
  }

  // ── Hybrid path ───────────────────────────────────────────────────────────

  /** True when this frame will be drawn through the hybrid path. */
  get hybrid() { return this._layout !== null; }

  /**
   * The device-pixel box, or null on the legacy path. main.js sizes the canvas's
   * CSS to it, since a CSS stretch would undo the snap.
   */
  deviceBox() {
    return this._layout ? { w: this._layout.Dw, h: this._layout.Dh } : null;
  }

  /** Would setDeviceMetrics rebuild? Lets a drag defer an ~18 ms atlas build. */
  deviceMetricsMatch(availW, availH) {
    return !!this._layout
        && Math.max(1, Math.round(availW)) === this._deviceW
        && Math.max(1, Math.round(availH)) === this._deviceH;
  }

  /**
   * Give the renderer device-pixel space and rebuild. A no-op for a legacy font.
   * Returns true if anything changed.
   *
   * @param {number} availW available width  in device pixels
   * @param {number} availH available height in device pixels
   */
  setDeviceMetrics(availW, availH) {
    if (!isHybrid(this.font)) return this._clearHybrid();
    availW = Math.max(1, Math.round(availW));
    availH = Math.max(1, Math.round(availH));
    if (this._layout && availW === this._deviceW && availH === this._deviceH) return false;
    this._deviceW = availW;
    this._deviceH = availH;
    this._rebuildHybrid();
    return true;
  }

  /** Drop hybrid state and restore the legacy backing store. */
  _clearHybrid() {
    if (!this._layout) return false;
    this._layout = null;
    this._stretch = null;
    this._scaledSheet = null;
    this._fgSheets.clear();
    this._deviceW = this._deviceH = 0;
    this.canvas.width  = this.cols * this.cellW;
    this.canvas.height = this.rows * this.cellH;
    this.invalidateAll();
    return true;
  }

  _rebuildHybrid() {
    // Geometry is synchronous (fitTerminal() needs the box this tick); only an
    // outline atlas's content is async.
    const L = scaleLayout(this.font, this.cols, this.rows, this._deviceW, this._deviceH, {
      // An outline font's advance space is in its metrics.
      lastColBlank: isTTF(this.font) ? false : undefined,
      lastRowBlank: isTTF(this.font) ? false : undefined,
    });
    this._layout = L;
    this.canvas.width  = L.Dw;
    this.canvas.height = L.Dh;
    this._fgSheets.clear();
    // Nearest-neighbour for the stretch blits. Set once here: the 2d context
    // keeps it across draws, and every hybrid draw wants it off.
    this.ctx.imageSmoothingEnabled = false;

    if (isTTF(this.font)) { this._rebuildOutlineAtlas(L); return; }

    // Derived from the bitmap, so recomputed with the font.
    this._stretch = classifyStretch(this.font);
    this._installScaled(buildScaledFontSheet(this.font, L));
    this.invalidateAll();
  }

  /**
   * Outline atlas, built once the file arrives; until then cells paint
   * background only. `_atlasToken` drops a build a resize has overtaken. A load
   * failure falls back to a bitmap font, never a system one.
   */
  _rebuildOutlineAtlas(L) {
    this._scaledSheet = null;
    this._derived = null;
    // Sized for the page count: _blitCellHybrid reads its length.
    this._stretch = new Uint8Array(256 * pageCount(this.font));   // nothing stretches until known
    this.invalidateAll();

    const token = ++this._atlasToken;
    const font = this.font;

    loadOutlineFont(font).then((okLoad) => {
      if (token !== this._atlasToken || this.font !== font) return;   // superseded
      if (!okLoad) {
        // A bitmap: the default is an outline font that can fail the same way.
        const fallback = fontById(font.fallbackId || FALLBACK_FONT_ID);
        this._outlineFailed = font.id;
        if (this.onFontUnavailable) this.onFontUnavailable(font, fallback);
        return;
      }
      // Threshold the outline onto its own design grid, and classify stretch
      // from THAT with the same derived classifier the bitmap path uses.
      const derived = deriveOutlineBitmap(font);
      const stretch = classifyStretch(derived);
      if (token !== this._atlasToken || this.font !== font) return;
      this._derived = derived;
      this._stretch = stretch;
      this._blankCache = null;
      this._installScaled(buildOutlineFontSheet(font, L, derived, stretch));
      this.invalidateAll();
      if (this.onAtlasReady) this.onAtlasReady(font);
    });
  }

  /** Tinted atlas for one fg (bg is a fillRect): 16 device-sized sheets, not 256. */
  _fgSheet(fg) {
    let s = this._fgSheets.get(fg);
    if (s) return s;
    // Sized from the atlas, which a multi-page font widens.
    const W = this._scaledSheet.width, H = this._scaledSheet.height;
    const c = new OffscreenCanvas(W, H);
    const cc = c.getContext('2d');
    cc.fillStyle = this.palette[fg];
    cc.fillRect(0, 0, W, H);
    cc.globalCompositeOperation = 'destination-in';
    cc.drawImage(this._scaledSheet, 0, 0);
    this._fgSheets.set(fg, c);
    return c;
  }

  /**
   * One cell, hybrid path. Every blit is 1:1 from an atlas cell one pixel larger
   * than the ink, whose extension repeats the glyph's last column, so a joining
   * glyph keeps reaching the edge of a wide cell. Letterforms are capped at
   * inkW (see below).
   */
  _blitCellHybrid(ctx, col, row, ch, fg, bg) {
    const L = this._layout;
    const x0 = L.xEdges[col], x1 = L.xEdges[col + 1];
    const y0 = L.yEdges[row], y1 = L.yEdges[row + 1];

    // 1. Background — contiguous by construction, so no seams.
    ctx.fillStyle = this.palette[bg];
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);

    // A glyph drawn in its own background colour is invisible; skip the blit.
    // (This is also the blink-off case, which sets fg = bg.)
    if (fg === bg) return;

    // No atlas yet: backgrounds only; cells repaint when it installs.
    if (!this._scaledSheet) return;

    // `ch` is the atlas index (page above the byte). Fall back to the byte when
    // `_stretch` is still one page (atlas pending, or a PETSCII cell left over).
    const code = ch < this._stretch.length ? ch : (ch & 255);
    const flags = this._stretch[code];
    if (!flags && this._isBlank(code)) return;

    // Cap a non-joining glyph at inkW: its extension is blank, and a source rect
    // ending on the atlas cell boundary let a sampler pick up the next glyph's
    // first column (a hairline on +1 px cells). Y needs no cap: the atlas is one
    // row tall, so an overreach clamps to this glyph's own last row.
    const dw = Math.min(x1 - x0, (flags & STRETCH_X) ? L.padW : L.inkW);
    const dh = Math.min(y1 - y0, L.padH);

    // Source size == destination size: no resampling, on either axis, ever.
    ctx.drawImage(this._fgSheet(fg),
                  code * L.padW, 0, dw, dh,
                  x0, y0, dw, dh);
  }

  /** Glyphs with no ink, cached; an outline font is read from its derived bitmap. */
  _isBlank(code) {
    const src = this._derived || (isTTF(this.font) ? null : this.font);
    if (!src) return false;
    if (!this._blankCache) this._blankCache = new Map();
    let b = this._blankCache.get(code);
    if (b === undefined) {
      const { cellH, glyphs } = src;
      const stride = (src.cellW + 7) >> 3;
      const base = code * cellH * stride;
      b = true;
      for (let i = 0; i < cellH * stride && b; i++) if (glyphs[base + i]) b = false;
      this._blankCache.set(code, b);
    }
    return b;
  }

  /**
   * Swap the active font: resize the backing store, rebuild the sheet and drop
   * the caches. Callers re-fit afterwards, since the aspect changed.
   */
  setFont(font) {
    if (!font || font.id === this.font.id) return false;
    this.font  = font;
    this.cellW = font.cellW;
    this.cellH = font.cellH;
    this.canvas.width  = this.cols * this.cellW;
    this.canvas.height = this.rows * this.cellH;
    // An outline font has no legacy sheet. The palette changes before the
    // sheets are dropped, so nothing tinted in the old one survives.
    this.palette = paletteFor(font);
    this._fontSheet = isTTF(font) ? null : buildFontSheet(font);
    this._probe = this._fontSheet
      ? this._findProbe(this._fontSheet, this.cellW, this.cellH) : null;
    this._tintedSheets.clear();
    this._lastDrawn.fill(-1);
    this._prevCursorCol = -1;
    this._prevCursorRow = -1;

    // Hybrid state belongs to the outgoing font; main.js's re-fit rebuilds it.
    this._blankCache = null;
    this._layout = null;
    this._stretch = null;
    this._scaledSheet = null;
    this._derived = null;
    this._fgSheets.clear();
    this._deviceW = this._deviceH = 0;
    // Invalidate any outline atlas build still in flight for the old font, so
    // it cannot install its sheet over the new one when it resolves.
    this._atlasToken++;
    return true;
  }

  /**
   * Draw one complete frame.
   * @param {Array}   cells
   * @param {number}  cursorCol
   * @param {number}  cursorRow
   * @param {boolean} cursorVisible
   * @param {boolean} cursorOn      blink phase
   * @param {boolean} blinkPhase
   * @param {object|null} selection { start:[r,c], end:[r,c] }
   */
  drawFrame(cells, cursorCol, cursorRow, cursorVisible, cursorOn,
            blinkPhase, selection) {
    if (!this._built) return;
    const { ctx, cols, rows } = this;

    // Build force-redraw set: cursor cells + selection cells
    const force = new Uint8Array(cols * rows);

    // Always redraw old and new cursor positions
    if (this._prevCursorRow >= 0) {
      force[this._prevCursorRow * cols + this._prevCursorCol] = 1;
    }
    if (cursorVisible && cursorOn && cursorRow >= 0 && cursorRow < rows) {
      force[cursorRow * cols + cursorCol] = 1;
    }

    // Always redraw selection cells (so overlay doesn't accumulate)
    if (selection) {
      this._markSelection(force, selection, cols, rows);
    }

    // Draw dirty / changed / forced cells
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const idx  = row * cols + col;
        const cell = cells[idx];

        let fg = cell.fg & 15;
        let bg = cell.bg & 15;
        if (cell.bold) fg = (fg | 8) & 15;
        if (cell.blink && !blinkPhase) fg = bg; // blink-off

    // Atlas index: the page is in the repaint key, so a charset switch over the
    // same bytes repaints.
        const page = cell.page || 0;
        const code = (cell.ch & 255) | (page << 8);
        const pack = code | (fg << 12) | (bg << 16);
        if (!force[idx] && !cell.dirty && this._lastDrawn[idx] === pack) continue;

        this._blitCell(ctx, col, row, code, fg, bg);
        this._lastDrawn[idx] = pack;
        cell.dirty = false;
      }
    }

    // Draw cursor (underline, in the cell's foreground) — AFTER the regular
    // cell pass, which has already force-redrawn this cell clean.
    if (cursorVisible && cursorOn && cursorRow >= 0 && cursorRow < rows &&
        cursorCol >= 0 && cursorCol < cols) {
      const cell = cells[cursorRow * cols + cursorCol];
      let fg = cell.fg & 15;
      if (cell.bold) fg = (fg | 8) & 15;
      this._drawUnderlineCursor(ctx, cursorCol, cursorRow, fg);
      this._prevCursorCol = cursorCol;
      this._prevCursorRow = cursorRow;
    } else {
      this._prevCursorCol = -1;
      this._prevCursorRow = -1;
    }

    // Draw selection overlay — cells were already redrawn cleanly above
    if (selection) {
      this._drawSelectionOverlay(ctx, selection, cols, rows);
    }
  }

  invalidateAll() {
    this._lastDrawn.fill(-1);
    this._prevCursorCol = -1;
    this._prevCursorRow = -1;
  }

  /**
   * Back from a hidden page: the browser may have emptied the glyph and tint
   * canvases (they return sized and transparent, so the terminal stays blank
   * while the cursor moves). Rebuild the base sheet from data in hand and drop
   * the lost tints. Returns true if a sheet had been lost.
   */
  restore() {
    const lost = this._sheetLost(this._layout ? this._scaledSheet : this._fontSheet);
    if (lost) this._rebuildSheets();
    else this._dropLostTints();
    this.invalidateAll();
    return lost;
  }

  /**
   * Device-pixel point → [col, row], clamped. Reads the edge tables, since on the
   * hybrid path columns do not share a pitch.
   *
   * @param {number} dx  x in device pixels, from the canvas's top-left
   * @param {number} dy  y in device pixels
   * @returns {[number, number]} [col, row]
   */
  cellAt(dx, dy) {
    const { cols, rows } = this;
    let col, row;
    if (this._layout) {
      const X = this._layout.xEdges, Y = this._layout.yEdges;
      col = 0; while (col < cols - 1 && dx >= X[col + 1]) col++;
      row = 0; while (row < rows - 1 && dy >= Y[row + 1]) row++;
    } else {
      col = Math.floor(dx / this.cellW);
      row = Math.floor(dy / this.cellH);
    }
    return [Math.max(0, Math.min(cols - 1, col)),
            Math.max(0, Math.min(rows - 1, row))];
  }

  /**
   * Invalidate the cells under a selection so the next frame erases its overlay.
   * @param {[number,number]|null} start  [row, col]
   * @param {[number,number]|null} end    [row, col]
   */
  invalidateSelection(start, end) {
    if (!start || !end) return;
    let [r1, c1] = start, [r2, c2] = end;
    if (r1 > r2 || (r1 === r2 && c1 > c2)) { [r1, c1, r2, c2] = [r2, c2, r1, c1]; }
    for (let r = Math.max(0, r1); r <= Math.min(this.rows - 1, r2); r++) {
      const cs = r === r1 ? c1 : 0;
      const ce = r === r2 ? c2 : this.cols - 1;
      for (let c = Math.max(0, cs); c <= Math.min(this.cols - 1, ce); c++) {
        this._lastDrawn[r * this.cols + c] = -1;
      }
    }
  }

  resize(cols, rows) {
    this.cols = cols; this.rows = rows;
    this.canvas.width  = cols * this.cellW;
    this.canvas.height = rows * this.cellH;
    this._lastDrawn = new Int32Array(cols * rows).fill(-1);
    this._tintedSheets.clear();
    this._prevCursorCol = -1;
    this._prevCursorRow = -1;
    // The tables derive from the column count: rebuild before the next frame.
    if (this._layout) this._rebuildHybrid();
  }

  // ── Private ───────────────────────────────────────────────────────────────

  // DOS-style underline cursor: the bottom eighth of the cell, at least one
  // pixel, drawn over the cell rather than inverting it.
  _drawUnderlineCursor(ctx, col, row, fg) {
    let x0, x1, y0, y1;
    if (this._layout) {
      const L = this._layout;
      x0 = L.xEdges[col]; x1 = L.xEdges[col + 1];
      y0 = L.yEdges[row]; y1 = L.yEdges[row + 1];
    } else {
      x0 = col * this.cellW; x1 = x0 + this.cellW;
      y0 = row * this.cellH; y1 = y0 + this.cellH;
    }
    const t = Math.max(1, Math.round((y1 - y0) / 8));
    ctx.fillStyle = this.palette[fg];
    ctx.fillRect(x0, y1 - t, x1 - x0, t);
  }

  _blitCell(ctx, col, row, ch, fg, bg) {
    // The single branch that selects the path. Everything below it is the
    // original code, unchanged, and is what every non-hybrid font still runs.
    if (this._layout) return this._blitCellHybrid(ctx, col, row, ch, fg & 15, bg & 15);
    const sheet = this._sheet(fg & 15, bg & 15);
    const { cellW: cw, cellH: chh } = this;
    ctx.drawImage(sheet, (ch & 255) * cw, 0, cw, chh,
                  col * cw, row * chh, cw, chh);
  }

  _sheet(fg, bg) {
    const key = (fg << 4) | bg;
    let s = this._tintedSheets.get(key);
    if (!s) { s = this._buildSheet(this.palette[fg], this.palette[bg]); this._tintedSheets.set(key, s); }
    return s;
  }

  _buildSheet(fgHex, bgHex) {
    const W = 256 * this.cellW, H = this.cellH;
    const bg = new OffscreenCanvas(W, H);
    const bc = bg.getContext('2d');
    bc.fillStyle = bgHex;
    bc.fillRect(0, 0, W, H);

    const fg = new OffscreenCanvas(W, H);
    const fc = fg.getContext('2d');
    fc.fillStyle = fgHex;
    fc.fillRect(0, 0, W, H);
    fc.globalCompositeOperation = 'destination-in';
    fc.drawImage(this._fontSheet, 0, 0);

    bc.drawImage(fg, 0, 0);
    return bg;
  }

  /** Install a freshly built base atlas, with the probe and tints it implies. */
  _installScaled(sheet) {
    this._scaledSheet = sheet;
    this._fgSheets.clear();
    this._probe = sheet && this._layout
      ? this._findProbe(sheet, this._layout.padW, this._layout.padH) : null;
  }

  /** One pixel the sheet inks (█, X or o), recorded at build for a cheap loss check. */
  _findProbe(sheet, cellW, cellH) {
    let cx;
    try { cx = sheet.getContext('2d'); } catch (_) { return null; }
    for (const ch of [0xDB, 0x58, 0x6F]) {
      let d;
      try { d = cx.getImageData(ch * cellW, 0, cellW, cellH); } catch (_) { return null; }
      for (let p = 0; p * 4 + 3 < d.data.length; p++) {
        // Opaque, not merely inked: an outline glyph's edge pixels are partly
        // transparent, and a probe on one of those cannot distinguish a live
        // sheet from an empty one by alpha.
        if (d.data[p * 4 + 3] === 255) {
          return { x: ch * cellW + (p % cellW), y: (p / cellW) | 0 };
        }
      }
    }
    return null;
  }

  /** Has the sheet been emptied? No probe means no: a false yes rebuilds every return. */
  _sheetLost(sheet) {
    const p = this._probe;
    if (!p || !sheet) return false;
    try {
      return sheet.getContext('2d').getImageData(p.x, p.y, 1, 1).data[3] === 0;
    } catch (_) { return false; }
  }

  /** Rebuild the base sheet for whichever path is active. */
  _rebuildSheets() {
    if (!this._layout) {
      this._tintedSheets.clear();
      this._fontSheet = buildFontSheet(this.font);
      this._probe = this._findProbe(this._fontSheet, this.cellW, this.cellH);
      return;
    }
    if (!isTTF(this.font)) {
      this._installScaled(buildScaledFontSheet(this.font, this._layout));
      return;
    }
    // The thresholded bitmap is plain data and the FontFace stays registered,
    // so the outline atlas rebuilds here synchronously. Only a font whose first
    // build never completed has to go round the async path again.
    if (this._derived) {
      this._installScaled(
        buildOutlineFontSheet(this.font, this._layout, this._derived, this._stretch));
    } else {
      this._rebuildOutlineAtlas(this._layout);
    }
  }

  /** Drop only the tints that were lost; tinting preserves alpha, so the probe holds. */
  _dropLostTints() {
    if (!this._probe) return;
    const cache = this._layout ? this._fgSheets : this._tintedSheets;
    for (const [key, sheet] of cache) if (this._sheetLost(sheet)) cache.delete(key);
  }

  _markSelection(force, { start, end }, cols, rows) {
    let [r1, c1] = start, [r2, c2] = end;
    if (r1 > r2 || (r1 === r2 && c1 > c2)) { [r1,c1,r2,c2] = [r2,c2,r1,c1]; }
    for (let r = Math.max(0,r1); r <= Math.min(rows-1,r2); r++) {
      const cs = r===r1 ? c1 : 0, ce = r===r2 ? c2 : cols-1;
      for (let c = Math.max(0,cs); c <= Math.min(cols-1,ce); c++) {
        force[r * cols + c] = 1;
      }
    }
  }

  _drawSelectionOverlay(ctx, { start, end }, cols, rows) {
    let [r1, c1] = start, [r2, c2] = end;
    if (r1 > r2 || (r1 === r2 && c1 > c2)) { [r1,c1,r2,c2] = [r2,c2,r1,c1]; }
    ctx.save();
    ctx.fillStyle = 'rgba(80,140,255,0.35)';
    // Cell geometry on the hybrid path is the edge table, not a constant pitch,
    // so the overlay is drawn from it directly. Same three rectangles either
    // way — only the coordinate source differs.
    if (this._layout) {
      const L = this._layout, X = L.xEdges, Y = L.yEdges;
      const span = (ra, ca, cb) =>
        ctx.fillRect(X[ca], Y[ra], X[cb + 1] - X[ca], Y[ra + 1] - Y[ra]);
      if (r1 === r2) span(r1, c1, c2);
      else {
        span(r1, c1, cols - 1);
        if (r2 - r1 > 1) ctx.fillRect(X[0], Y[r1 + 1], X[cols] - X[0], Y[r2] - Y[r1 + 1]);
        span(r2, 0, c2);
      }
      ctx.restore();
      return;
    }
    const cw = this.cellW, chh = this.cellH;
    if (r1 === r2) {
      ctx.fillRect(c1*cw, r1*chh, (c2-c1+1)*cw, chh);
    } else {
      ctx.fillRect(c1*cw, r1*chh, (cols-c1)*cw, chh);
      if (r2-r1 > 1) ctx.fillRect(0, (r1+1)*chh, cols*cw, (r2-r1-1)*chh);
      ctx.fillRect(0, r2*chh, (c2+1)*cw, chh);
    }
    ctx.restore();
  }
}
