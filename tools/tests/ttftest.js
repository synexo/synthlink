#!/usr/bin/env node
// Outline (TTF) font path: the assertions fonttest.js cannot make for an
// entry with no glyph bytes. Chiefly (1) every charset entry resolves to a real
// glyph in the shipped file, and (2) cellH/cellW equals (ascent +
// descent)/advance, or every glyph over- or underfills its atlas cell. The SFNT
// tables are parsed here directly from the .ttf in tools/datasource; the .woff2
// is tied to it by its decompressed size.
//
// No DOM, no sockets, instant. `node tools/tests/ttftest.js`

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(a, e, what) {
  const A = JSON.stringify(a), E = JSON.stringify(e);
  if (A === E) { pass++; return; }
  fail++;
  console.log(`  FAIL ${what}\n       expected ${E}\n       actual   ${A}`);
}
function ok(cond, what) { eq(!!cond, true, what); }

// ── A minimal SFNT reader: just the tables this harness needs ───────────────
function sfnt(buf) {
  const numTables = buf.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const o = 12 + i * 16;
    tables[buf.toString('latin1', o, o + 4)] =
      { off: buf.readUInt32BE(o + 8), len: buf.readUInt32BE(o + 12) };
  }
  return tables;
}

function readMetrics(buf) {
  const t = sfnt(buf);
  const head = t.head.off, hhea = t.hhea.off, hmtx = t.hmtx.off;
  return {
    indexToLoc: buf.readInt16BE(head + 50),
    // The LEFT SIDE BEARINGS, interleaved with the advances in hmtx. hmtx
    // carries lsb independently of glyf's xMin, and a rasterizer may position a
    // glyph by the lsb phantom point — so when the two disagree the outline
    // moves by the difference, silently. §10 asserts they agree.
    lsbs: Array.from({ length: buf.readUInt16BE(hhea + 34) },
                     (_, i) => buf.readInt16BE(hmtx + i * 4 + 2)),
    numGlyphs: buf.readUInt16BE(t.maxp.off + 4),
    tables: t,
  };
}

/**
 * Every simple glyph's points { x, y, onCurve }; composites are null (neither
 * font has any). Nothing else in the repo reads glyf, so nothing to agree with
 * by accident.
 */
function readOutlines(buf) {
  const t = sfnt(buf);
  const m = readMetrics(buf);
  const n = m.numGlyphs;
  const longLoca = m.indexToLoc === 1;
  const loca = [];
  for (let i = 0; i <= n; i++) {
    loca.push(longLoca ? buf.readUInt32BE(t.loca.off + i * 4)
                       : buf.readUInt16BE(t.loca.off + i * 2) * 2);
  }

  const out = [];
  for (let g = 0; g < n; g++) {
    if (loca[g] === loca[g + 1]) { out.push([]); continue; }   // no outline
    let p = t.glyf.off + loca[g];
    const nc = buf.readInt16BE(p); p += 10;                    // + xMin..yMax
    if (nc < 0) { out.push(null); continue; }                  // composite
    const ends = [];
    for (let i = 0; i < nc; i++) { ends.push(buf.readUInt16BE(p)); p += 2; }
    const nPts = nc ? ends[nc - 1] + 1 : 0;
    p += 2 + buf.readUInt16BE(p);                             // skip instructions

    const flags = [];
    while (flags.length < nPts) {
      const f = buf.readUInt8(p++);
      flags.push(f);
      if (f & 8) { let r = buf.readUInt8(p++); while (r-- > 0) flags.push(f); }
    }
    const readAxis = (shortBit, sameBit) => {
      const v = []; let acc = 0;
      for (let i = 0; i < nPts; i++) {
        const f = flags[i];
        if (f & shortBit) {
          const d = buf.readUInt8(p++);
          acc += (f & sameBit) ? d : -d;
        } else if (!(f & sameBit)) {
          acc += buf.readInt16BE(p); p += 2;
        }
        v.push(acc);
      }
      return v;
    };
    const xs = readAxis(2, 16);
    const ys = readAxis(4, 32);
    // `ends` rides along on the point list for §9, which needs the CONTOUR
    // boundaries to rasterize. A property on the array rather than a second
    // return shape, so every existing caller is untouched.
    const pts = xs.map((x, i) => ({ x, y: ys[i], onCurve: !!(flags[i] & 1) }));
    pts.ends = ends;
    out.push(pts);
  }
  return out;
}

/** Every Unicode codepoint the font's cmap covers (formats 4 and 12). */
function cmapCoverage(buf) {
  const t = sfnt(buf);
  const base = t.cmap.off;
  const n = buf.readUInt16BE(base + 2);
  const covered = new Set();
  for (let i = 0; i < n; i++) {
    const rec = base + 4 + i * 8;
    const sub = base + buf.readUInt32BE(rec + 4);
    const fmt = buf.readUInt16BE(sub);
    if (fmt === 4) {
      const segX2 = buf.readUInt16BE(sub + 6), seg = segX2 / 2;
      const endO = sub + 14, startO = endO + segX2 + 2;
      for (let s = 0; s < seg; s++) {
        const end = buf.readUInt16BE(endO + s * 2);
        const start = buf.readUInt16BE(startO + s * 2);
        if (start === 0xFFFF) continue;
        for (let c = start; c <= end && c !== 0x10000; c++) covered.add(c);
      }
    } else if (fmt === 12) {
      const groups = buf.readUInt32BE(sub + 12);
      for (let g = 0; g < groups; g++) {
        const o = sub + 16 + g * 12;
        const start = buf.readUInt32BE(o), end = buf.readUInt32BE(o + 4);
        for (let c = start; c <= end; c++) covered.add(c);
      }
    }
  }
  return covered;
}

/** codepoint -> glyph id, from cmapCoverage's two formats (names via `post` are not guaranteed). */
function cmapLookup(buf) {
  const t = sfnt(buf);
  const base = t.cmap.off;
  const n = buf.readUInt16BE(base + 2);
  const map = new Map();
  for (let i = 0; i < n; i++) {
    const rec = base + 4 + i * 8;
    const sub = base + buf.readUInt32BE(rec + 4);
    const fmt = buf.readUInt16BE(sub);
    if (fmt === 4) {
      const segX2 = buf.readUInt16BE(sub + 6), seg = segX2 / 2;
      const endO = sub + 14, startO = endO + segX2 + 2;
      const deltaO = startO + segX2, rangeO = deltaO + segX2;
      for (let s = 0; s < seg; s++) {
        const end = buf.readUInt16BE(endO + s * 2);
        const start = buf.readUInt16BE(startO + s * 2);
        const delta = buf.readInt16BE(deltaO + s * 2);
        const ro = buf.readUInt16BE(rangeO + s * 2);
        if (start === 0xFFFF) continue;
        for (let c = start; c <= end && c !== 0x10000; c++) {
          let g;
          if (ro === 0) g = (c + delta) & 0xFFFF;
          else {
            g = buf.readUInt16BE(rangeO + s * 2 + ro + (c - start) * 2);
            if (g) g = (g + delta) & 0xFFFF;
          }
          if (g) map.set(c, g);
        }
      }
    } else if (fmt === 12) {
      const groups = buf.readUInt32BE(sub + 12);
      for (let g = 0; g < groups; g++) {
        const o = sub + 16 + g * 12;
        const start = buf.readUInt32BE(o), end = buf.readUInt32BE(o + 4);
        const first = buf.readUInt32BE(o + 8);
        for (let c = start; c <= end; c++) map.set(c, first + (c - start));
      }
    }
  }
  return map;
}

/**
 * Rasterize a glyph onto its ROM pixel grid (`rows` x `cols`, not the registry's
 * cellW/cellH; see PIXEL_CELL) by even-odd crossings at pixel centres: exact for
 * a pixel trace however its polygons are merged. Off-curve points are refused.
 */
function pixelGrid(points, advance, ascent, descent, cols, rows) {
  if (!points || !points.ends || !points.length) return null;
  if (!points.every((p) => p.onCurve)) return null;
  const colw = advance / cols, rowh = (ascent + descent) / rows;
  const contours = [];
  let start = 0;
  for (const end of points.ends) { contours.push(points.slice(start, end + 1)); start = end + 1; }

  const grid = Array.from({ length: rows }, () => new Array(cols).fill(false));
  for (let r = 0; r < rows; r++) {
    const y = ascent - (r + 0.5) * rowh;
    for (let c = 0; c < cols; c++) {
      const x = (c + 0.5) * colw;
      let crossings = 0;
      for (const ring of contours) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length];
          if ((a.y > y) === (b.y > y)) continue;
          if (x < a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)) crossings++;
        }
      }
      grid[r][c] = (crossings & 1) === 1;
    }
  }
  return grid;
}

const DATA = (f) => path.join(__dirname, '..', 'datasource', f);
const SHIP = (f) => path.join(__dirname, '..', '..', 'public', f);

// Registry id -> the source .ttf in tools/datasource it was minted from. The
// map is here rather than in the registry because it is a BUILD fact: nothing
// at runtime should be able to reach a source asset, and the shipped woff2 is
// the only file the browser ever sees.
const SOURCE = {
  flexi160:  'Flexi_IBM_VGA_False_A160_437.ttf',
  flexi135:  'Flexi_IBM_VGA_True_437.ttf',
  astpx8x19: 'Px437_AST_PremiumExec.ttf',
  vga9x14px: 'Px437_IBM_VGA_9x14.ttf',
  topaz1200: 'Topaz_a1200_Latin1.ttf',
  petscii40: 'Bescii_PETSCII.ttf',
  petscii80: 'Bescii_PETSCII80.ttf',
  atascii40: 'Atari_ATASCII.ttf',
};

// Registry id -> the ROM cell in pixels, [cols, rows]: an outline entry's
// cellW/cellH are an aspect and a raster resolution (27x64 on flexi135 for a
// 9x16 face). Checked below against the file's cell height.
const PIXEL_CELL = {
  flexi160:  [9, 16],
  flexi135:  [9, 16],
  astpx8x19: [8, 19],
  vga9x14px: [9, 14],
};

(async () => {
  const F = await import('../../public/fonts/index.js');
  const C = await import('../../public/fonts/cp437.js');
  const L = await import('../../public/fonts/latin1.js');
  const CS = await import('../../public/fonts/charsets.js');
  const { FONTS, isTTF } = F;
  const { CP437_TO_UNICODE } = C;
  const { LATIN1_TO_UNICODE } = L;
  const { charsetOf, pagesOf, CP437, LATIN1, ATASCII } = CS;

  console.log('ttftest — outline font path\n');

  const outlines = FONTS.filter(isTTF);

  // ── 1. The CP437 table ───────────────────────────────────────────────────
  eq(CP437_TO_UNICODE.length, 256, 'the CP437 table has 256 entries');
  eq(new Set(CP437_TO_UNICODE).size, 256, '...and is a bijection onto 256 DISTINCT codepoints');

  // ASCII is identity, checked as the property rather than as a second copy.
  for (let i = 0; i < 128; i++) {
    if (CP437_TO_UNICODE[i] !== i) {
      fail++; console.log(`  FAIL CP437 0x${i.toString(16)}: ASCII range must be identity`);
      break;
    }
  }
  pass++;

  // ── 1b. The Latin-1 table, and the charset default ─────────────────────────
  // Latin-1 is the identity, so it is checked against arithmetic.
  eq(LATIN1_TO_UNICODE.length, 256, 'the Latin-1 table has 256 entries');
  eq(new Set(LATIN1_TO_UNICODE).size, 256, '...and is a bijection onto 256 DISTINCT codepoints');
  {
    // 0xAD maps to U+2010: a SOFT HYPHEN draws nothing, and the face points
    // U+2010 at the same glyph. Without it 0xAD goes blank on Amiga boards.
    const off = [];
    for (let i = 0; i < 256; i++) if (LATIN1_TO_UNICODE[i] !== i) off.push(i);
    eq(off, [0xAD], 'Latin-1 is the identity map at every position but 0xAD');
    eq(LATIN1_TO_UNICODE[0xAD], 0x2010,
       '0xAD maps to U+2010 HYPHEN — U+00AD is invisible to every shaper');
  }

  // An entry naming no charset must resolve to CP437, or an existing font has
  // changed encoding; one naming `charsets` resolves to its first page.
  for (const f of FONTS) {
    const named = f.charsets ? `${f.charsets[0].id} (page 0 of ${f.charsets.length})`
                : f.charset ? f.charset.id : '(none)';
    const want = f.charsets ? f.charsets[0] : (f.charset || CP437);
    eq(charsetOf(f) === want, true,
       `${f.id}: resolves to its declared charset ${named}, defaulting to CP437`);
  }
  for (const f of FONTS) {
    if (f.charset || f.charsets) continue;
    eq(charsetOf(f) === CP437, true,
       `${f.id}: declares no charset at all and so IS the CP437 descriptor`);
  }
  eq(FONTS.filter((f) => f.charset && f.charset !== LATIN1 && f.charset !== ATASCII).length, 0,
     'no font names a single charset other than Latin-1 or ATASCII — CP437 fonts declare nothing');
  // Multi-page fonts, by name. A second one arriving without a line here is the
  // point: pages are not free and every one of them is a second atlas strip.
  eq(FONTS.filter((f) => f.charsets).map((f) => `${f.id}:${f.charsets.length}`),
     ['petscii40:2', 'petscii80:2'],
     'exactly the two PETSCII fonts have more than one charset page, two each');
  eq(CP437.chars === C.CP437_CHARS, true, 'the CP437 descriptor IS cp437.js\'s table');
  eq([CP437.isGraphics(0xAF), CP437.isGraphics(0xB0),
      CP437.isGraphics(0xDF), CP437.isGraphics(0xE0)], [false, true, true, false],
     'the CP437 descriptor\'s graphics range is still 0xB0-0xDF');
  eq([CP437.blank(0x00), CP437.blank(0xFF), CP437.blank(0x7F), CP437.blank(0x41)],
     [true, true, false, false],
     'the CP437 descriptor blanks NUL and NBSP, and nothing else');

  // ── 2. Per-font: coverage, the woff2 tie, and the cell-aspect invariant ──
  // Everything in this loop must hold for EVERY outline entry. A font added
  // later gets all of it for free; the only per-font work is one line in
  // SOURCE above.
  const parsed = {};
  for (const f of outlines) {
    const src = SOURCE[f.id];
    ok(!!src, `${f.id}: has a source .ttf recorded in SOURCE`);
    if (!src) continue;

    const buf = fs.readFileSync(DATA(src));
    const m = readMetrics(buf);
    parsed[f.id] = { buf, m };

    // THE CELL-ASPECT INVARIANT (§2 in the header). Exact integer arithmetic,
    // not a tolerance: cellW * (ascent + descent) === cellH * advance is the
    // same statement as cellH/cellW === (ascent + descent)/advance with no
    // rounding to argue about.
    eq(f.cellW * (f.ascent + f.descent), f.cellH * f.advance,
       `${f.id}: cellH/cellW == (ascent+descent)/advance — atlas cell and typeset cell agree`);

    // No codepoint of ANY page falls to .notdef; the blanks are never drawn
    // (DEL is a real absence in Topaz).
    const covered = cmapCoverage(buf);
    for (const cs of pagesOf(f)) {
      const missing = [];
      for (let i = 0; i < 256; i++) {
        if (cs.blank(i)) continue;
        if (!covered.has(cs.chars[i].codePointAt(0))) missing.push(i);
      }
      eq(missing, [],
         `${f.id}: every drawn codepoint of ${cs.id} resolves to a real glyph`);
    }

    // The woff2's totalSfntSize (offset 16) must match the .ttf: a stale build disagrees.
    const w = fs.readFileSync(SHIP(f.file));
    eq(w.readUInt32BE(16), buf.length,
       `${f.id}: woff2 totalSfntSize matches the source ttf — it was built from THIS file`);
  }

  // The family string is the browser's key for a loaded FontFace, so two
  // entries sharing one would collide in document.fonts and one would silently
  // win — which for a pair of aspect variants is a wrong-shaped terminal with
  // nothing in the console. This is the assertion that makes that impossible.
  eq(new Set(outlines.map((f) => f.family)).size, outlines.length,
     'every outline font declares a DISTINCT family — no collision in document.fonts');
  eq(new Set(outlines.map((f) => f.file)).size, outlines.length,
     '...and points at a distinct file');

  // ── 9. The shades 0xB0-0xB2 tile on every nine-wide outline ────────────────
  // 9-dot text mode duplicates column 8 only for 0xC0-0xDF, so a faithful
  // nine-wide face leaves the shades a blank ninth column (tools/shadefix.py
  // re-pitches them). A structural check on the glyph, since background across
  // a boundary is what a dither does:
  //   (a) the longest run of blank columns must not grow when the cell is laid
  //       beside itself (true of every shade; the 8-wide AST's ░ is the control);
  //   (b) on a nine-wide cell, no blank column at all: shade periods 2 and 4
  //       do not divide 9.
  {
    const SHADES = { 0xB0: '░ light', 0xB1: '▒ medium', 0xB2: '▓ dark' };
    const longestRun = (flags, wrap) => {
      const n = flags.length;
      let best = 0, run = 0;
      for (let i = 0; i < (wrap ? 2 * n : n); i++) {
        run = flags[i % n] ? run + 1 : 0;
        if (run > best) best = run;
      }
      return Math.min(best, n);
    };

    // CP437 fonts only, and that is a scope statement rather than an exemption:
    // 0xB0-0xB2 are the shades in CP437 and `°±²` in Latin-1, so on a font that
    // is not on CP437 this section would be measuring the tiling of three
    // punctuation marks. Nothing here is skipped for a CP437 face.
    for (const f of outlines.filter((f) => charsetOf(f) === CP437)) {
      ok(!!PIXEL_CELL[f.id], `${f.id}: has a ROM pixel cell recorded in PIXEL_CELL`);
      const [cols, rows] = PIXEL_CELL[f.id];
      // Only the rows must divide exactly: flexi160's columns are 88.89 units.
      eq((f.ascent + f.descent) % rows, 0,
         `${f.id}: the ROM cell's ${rows} rows divide the file's cell height exactly`);

      const { buf } = parsed[f.id];
      const lookup = cmapLookup(buf);
      const outs = readOutlines(buf);
      const density = {};
      for (const [code, label] of Object.entries(SHADES)) {
        const gid = lookup.get(CP437_TO_UNICODE[code]);
        const grid = pixelGrid(outs[gid], f.advance, f.ascent, f.descent, cols, rows);
        ok(!!grid, `${f.id} ${label}: rasterizes on the ${cols}x${rows} ROM grid`);
        if (!grid) continue;

        const colInk = Array.from({ length: cols },
          (_, c) => grid.reduce((n, row) => n + (row[c] ? 1 : 0), 0));
        const blank = colInk.map((n) => n === 0);

        // (a)
        eq(longestRun(blank, true), longestRun(blank, false),
           `${f.id} ${label}: laying the cell beside itself creates no longer blank run`);
        // (b)
        if (cols === 9) {
          ok(Math.min(...colInk) > 0,
             `${f.id} ${label}: no blank column — on a nine-wide cell that is a gutter,`
             + ` since no shade period divides 9`);
        }

        // A blank ROW is the same defect turned ninety degrees. Cell heights
        // here are even, so it has never bitten, and this is the guard.
        const rowInk = grid.map((row) => row.reduce((n, on) => n + (on ? 1 : 0), 0));
        ok(Math.min(...rowInk) > 0, `${f.id} ${label}: no blank row`);
        ok(Math.max(...rowInk) - Math.min(...rowInk) <= 1,
           `${f.id} ${label}: row ink is even to within one column (no horizontal banding)`);

        density[code] = rowInk.reduce((a, b) => a + b, 0) / (cols * rows);
      }
      // The three must stay a ladder, or they stop being light/medium/dark.
      ok(density[0xB0] < density[0xB1] && density[0xB1] < density[0xB2],
         `${f.id}: ░ < ▒ < ▓ — the shades are still a monotonic ladder`);
      ok(Math.abs(density[0xB1] - 0.5) < 1e-9,
         `${f.id}: ▒ is exactly 50% — the shade used for fills and borders`);
    }
  }

  // ── 10. hmtx lsb agrees with glyf xMin, on every glyph ─────────────────────
  // A rasterizer may place a glyph by its lsb, so a mismatch shifts it silently
  // (the ░ re-pitch did exactly that). Asserted for every glyph.
  {
    for (const f of outlines) {
      const { buf, m } = parsed[f.id];
      const outs = readOutlines(buf);
      const bad = [];
      for (let g = 0; g < outs.length && g < m.lsbs.length; g++) {
        const pts = outs[g];
        if (!pts || !pts.length) continue;              // blank or composite
        const xMin = Math.min(...pts.map((p) => p.x));
        if (m.lsbs[g] !== xMin) bad.push(`gid ${g}: lsb ${m.lsbs[g]} vs xMin ${xMin}`);
      }
      eq(bad.slice(0, 4), [],
         `${f.id}: every glyph's hmtx lsb equals its glyf xMin`
         + ` (${bad.length} disagree) — a mismatch SHIFTS the glyph in the cell`);
    }
  }

  console.log(`\n${fail ? 'FAILED' : 'OK'} — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
