# SynthLink — Provenance

Where the code and the protocol knowledge came from. Runtime needs none of these
external repos — everything required is vendored under `vendor/` and `public/`.

---

## 1. Fused source repositories

### synthmodem — https://github.com/synexo/synthmodem

SIP↔telnet modem gateway. We took its **pure-JS native DSP** (`src/dsp/*`),
vendored under `vendor/src/dsp/`: `ModemDSP`, `HandshakeEngine`, the V.8
sequencer, `Primitives`, and the protocol classes.

- `vendor/` mirrors synthmodem's original tree depth so the DSP's relative
  requires resolve unchanged.
- The V.21 and Bell 103 FSK cores are synthmodem-native. V.23's is not: its
  `CoherentFskDemodulator` in `FskCommon.js` is a spandsp port (§2). The
  incoherent demodulator and the modulator beside it are native.
- V.32/V.32bis/V.34 were **removed from synthmodem's native tree**, so there is
  **no synthmodem reference** for our V.29/V.32/V.32bis/V.34/V.90 — they were
  written fresh (§3).
- The **V.8 sequencer is synthmodem's** (a spandsp port, §2) and already carried
  every modulation-mode bit needed: `modn0` b6 = V.34, b5 = "PCM avail" (V.90),
  `modn1` b0 = the V.32/V.32bis family. Wiring V.32/V.32bis/V.34/V.90 onto real
  V.8 required only the mappings.

- **`tools/sip/` (DEVELOPMENT ONLY) carries a copy of synthmodem's SIP layer**
  for testing against real modems through an ATA: `src/sip/SipServer.js`,
  `SipParser.js`, `SipDialog.js`, `PublicHostResolver.js` and `src/logger.js`,
  copied into `tools/sip/lib/` with requires repointed. The adjustments are marked
  in place: a re-INVITE's 200 no longer doubles the To tag and is reported to the
  call (an ATA's fax-tone detector re-INVITEs on the answer tone); one SDP session
  id per dialog; the logger reads its level per call; SynthLink's name in Contact
  and SDP. `lib/Rtp.js` follows `src/rtp/RtpSession.js` cut down (no playout timer,
  see its header). GPL-2.0-or-later, same author. Nothing shipped loads any of it.
- **`lib/sip/` (shipped) takes three things from that layer.** `SipParser.js` is
  the same file, unchanged but for its header. `SipStack.js`'s answering half
  (Via received/rport, retransmitting the 200 until the ACK, re-INVITE handling)
  grew out of `SipServer.js`, rewritten for many calls at once and for placing
  calls; `Rtp.js` follows `tools/sip/lib/Rtp.js` with a port range and symmetric
  RTP. The calling half, `digest.js` (RFC 2617/7616/8760, checked against their
  worked examples), the modem leg, the menu and the dial strings
  (`public/sipdial.js`) are SynthLink's own. `G711.js` computes G.711's tables
  itself and matches `tools/bridge/v90net.js` codeword for codeword.

### libv90modem — https://github.com/synexo/libv90modem (DEVELOPMENT ONLY)

A test peer, never linked and never shipped: `tools/libv90/build.sh` fetches it
pinned by commit (bac3846) and builds `tools/libv90/lvpeer.c` against its public
API (`v90modem.h`). Netstalgia's nsdiald runs it, so `tools/tests/lv-v90.js` puts
our calling modem against the digital modem a real server uses. GPL-2.0-or-later;
`lvpeer.c` carries that licence for the same reason. Nothing of it is copied into
the tree.

### libv90modem upstream — https://github.com/v9x-labs/libv90modem (design notes only)

`lib/sip/JitterBuffer.js` follows the host advice in its `docs/line-interface.md`
and `docs/limits.md` (a fixed buffer, no concealment, timing kept on loss, a
clock slaved to the far end's, as nsdiald does). No code was taken; the buffer,
its loop and its tests are ours.

### synthdoor — https://github.com/synexo/synthdoor

BBS door-game engine. We reuse its **browser render stack** in `public/`:
`terminal.js` (ANSIParser + Terminal screen buffer), `renderer.js` (canvas CP437
renderer), `font.js` (VGA 8×16 font), `music.js` (ANSI music). ANSIParser and
music are unmodified. `renderer.js` was modified for multi-font support (cell
metrics moved from module constants to per-instance), and `font.js` was split
into `public/fonts/` — `vga-8x16.js` (synthdoor's font data, unmodified) plus
`index.js` (SynthLink's own registry + sheet builder). Telnet handling was lifted
out of `terminal.js` to the server (`lib/telnet.js`).

The **desktop mouse path** in `public/main.js` is ported from synthdoor's
`app.js` — the drag-select, the URL and single-key click ladder, and
`_isLoneAlphaNum`, which is the menu-key predicate and survives here as
`menuKeyAt`. The supporting halves (`getSelectionText`, the renderer's selection
overlay) came across with the render stack at the original port and were unwired
until now. Changed on the way: the click helpers read `getDisplayCells()` rather
than the live screen, a menu key sends the raw cell byte rather than a decoded
character, Enter is limited to blank cells, and right-click opens a paste box
instead of calling `navigator.clipboard.readText()`.

Key enabler: synthdoor's `terminal.js` already contained a full client-side
ANSI/CSI parser with `feed(bytes)`, so the browser renders a raw telnet stream
once demodulated — synthdoor's server-side sbansi stack was not needed.

### 1.1 Terminal fonts — `public/fonts/`

| module | font | origin | licence |
|---|---|---|---|
| `vga-8x16.js` | IBM VGA 8×16 | synthdoor (above) | MIT upstream; **GPL-3.0-or-later** here |
| `vga-9x14.js` | IBM VGA 9×14 (40-column reference) | VileR, Ultimate Oldschool PC Font Pack (int10h.org) | **CC BY-SA 4.0** |
| `Flexi_IBM_VGA_False_A160_437.woff2` | Flexi IBM VGA False 1.60 (**outline**; an **adaptation** — aspect-scaled AND shade-repitched) | VileR, v2.2 (int10h.org) | **CC BY-SA 4.0** |
| `Flexi_IBM_VGA_True_437.woff2` | Flexi IBM VGA True 437 (**outline**; an **adaptation** — shade-repitched) | VileR, v2.2 (int10h.org) | **CC BY-SA 4.0** |
| `Px437_IBM_VGA_9x14.woff2` | IBM VGA 9×14 (**outline**; an **adaptation** — shade-repitched). 40-column mode. | VileR, v2.2 (int10h.org) | **CC BY-SA 4.0** |
| `Px437_AST_PremiumExec.woff2` | AST PremiumExec (**outline** trace of the 8×19 bitmap; unmodified) | VileR, v2.2 (int10h.org) | **CC BY-SA 4.0** |
| `Topaz_a1200_Latin1.woff2` | Amiga Topaz 2+ (**outline**; an **adaptation** — subsetted, and Y-scaled 1.2 to the aspect an Amiga displayed). Board-specific, never in the cycle. | dMG of Trueschool / Divine Stylers (TrueType, 2009); Unicode by breeze of fishbone crew (2010); | the zip's own LICENCE (ISC licence) |
| `Bescii_PETSCII.woff2` | BESCII (**outline**; an **adaptation** — subsetted, uniformly scaled 1.5 then Y-scaled 4/3 to the NTSC pixel a C64 displayed). PETSCII 40, board-specific, never in the cycle. | Damián Vila, BESCII v2.0 (`codeberg.org/Dmian/font-bescii`; formerly `github.com/damianvila/font-bescii`, now archived) | **CC0 1.0** |
| `Bescii_PETSCII80.woff2` | BESCII (**outline**; an **adaptation** of the file above — uniformly scaled 1.25 then Y-scaled 2.25 to the C128's 80-column pixel). PETSCII 80, board-specific, never in the cycle. | as above | **CC0 1.0** |
| `Atari_ATASCII.woff2` | Atari ASCII (**outline**; an **adaptation** — subsetted, four codepoints aliased, cell 0x14 redrawn, 128 inverse glyphs added, scaled X 3 / Y 4 to petscii40's cell). ATASCII 40, board-specific, never in the cycle. | Damián Vila, font-atascii v1.100 (`github.com/damianvila/font-atascii`, archived; vendored as `tools/datasource/atascii.ttf`) | **CC0 1.0** |
| `cp437.js` | — (CP437 → Unicode table) | SynthLink-native, machine-generated | GPL-3.0-or-later |
| `latin1.js` | — (Latin-1 → Unicode table) | SynthLink-native, machine-generated | GPL-3.0-or-later |
| `petscii.js` | — (PETSCII → Unicode, **both** sets) | SynthLink-native, machine-generated | GPL-3.0-or-later |
| `atascii.js` | — (ATASCII draw and copy tables) | SynthLink-native; low half is CTerm's `atascii_ext_table` | GPL-3.0-or-later |
| `charsets.js` | — (charset descriptors) | SynthLink-native | GPL-3.0-or-later |
| `index.js` | — | SynthLink-native | GPL-3.0-or-later |

**The VileR assets are licensed separately from the rest of the repo** and must
keep the attribution notices in their own file headers. This does **not** affect
SynthLink's GPL-3.0-or-later licence: the fonts are data assets, not linked code,
and GPL-3 §5 covers the aggregation. Attribution: VileR, https://int10h.org —
CC BY-SA 4.0. Full text and the ShareAlike grant: `public/fonts/LICENSE`.

**BESCII is CC0 1.0, which is a WAIVER**, and that is why it is treated
differently from everything above it. CC0 asks for no attribution, imposes no
ShareAlike and does not require a modified version to say it is modified, so the
adaptation described in the table carries no obligation forward and the font is
NOT credited in `public/about.html`. It is recorded here for the same reason the
reference captures in §4.1 are: knowing where a shipped asset came from is worth
having whether or not a licence compels it. `tools/besciisubset.py` mints the
shipped file and `tools/mkpetscii.py` generates `petscii.js` from BESCII's own
two releases — v1.2 carries style64.org's Direct PETSCII mapping in its cmap and
v2.0 carries the Unicode equivalences, so the font states both halves itself
rather than either being typed by hand.

**The shipped file's immediate parent is the 1.2 asset, not upstream.** Upstream
`Bescii-Mono.ttf` is not vendored, so when the aspect moved to NTSC (FONTS.md
§11.6) `besciisubset.py` was re-run against its own prior output — `SOURCES` is
the table of inputs it accepts, keyed by upem. That is a change of route and not
of provenance: both files are on an exact source-pixel lattice, so the transform
resamples nothing and the result is the geometry a run from upstream would give.
The upstream release above is still what the asset descends from.

**font-atascii is CC0 1.0 too**, and is treated as BESCII is: recorded here, not
credited in `public/about.html`. Only the archived GitHub copy was used; the
repository says it moved to Codeberg, and that copy is a different version under a
different licence. `tools/atasciisubset.py` mints the shipped file, and with
`--check` compares all 256 cells to SyncTERM's `Atari` font in `allfonts.c`
(identical). SyncTERM's bitmaps are not vendored.

**`cbmcodecs2` was deliberately NOT used.** It is the obvious source for PETSCII
codecs and it is **GPL-2.0-only**, which is the same incompatibility §4 records
for linmodem: GPL-2.0-only does not combine with this repo's GPL-3.0. It was run
by hand as a cross-check and disagreed at three positions, every one of them in
the shipped table's favour. A fine thing to compare against; not a thing to
derive a shipped table from.

**Every outline font is served to the browser**, so their attribution must be
reachable from the running app; it is in `public/about.html` — except BESCII,
per the paragraph above. Bitmap modules
carry theirs in their own file headers. Deleting a *shipped* asset is a
licence-relevant act as well as a technical one — `public/about.html` names the
fonts actually served, so it has to be edited in the same change. **Topaz counts
even though it is `hidden`**: a board in `config/altfonts.txt` is sent the file,
and being unreachable from the Aa cycle is not the same as being unserved.

**Source assets stay in `tools/datasource/` even for fonts no longer shipped.**
`Flexi_IBM_VGA_False_437.ttf` **must not be deleted** — it is the input
`tools/fontaspect.py` needs to regenerate the 1.60 adaptation that replaced it,
and without it the shipped file is unreproducible; `tools/tests/ttftest.js` also
compares the two point for point, so deleting it silently removes a check. The
`.FON` files are what a deleted bitmap would be regenerated from.

Topaz's source asset is `Topaz_a1200_Latin1.ttf`, which is itself the
`tools/topazsubset.py` output rather than the upstream file — the upstream is a
1.8 MB Nerd Font and only its first 256 codepoints can ever be reached. Keep the
upstream if you have it; re-running the subset needs it.

The shipped fonts divide into three kinds, and the distinction is a licensing
one as much as a technical one:

- **Mechanical `.FON` conversion** — `vga-9x14.js`. The FNT resource's glyph
  bitmaps extracted verbatim, no shapes altered. FNT v2.0 stores a glyph
  column-major; the converter re-interleaves to row-major, leaving the bits
  untouched.
- **A verbatim outline font** — `Px437_AST_PremiumExec.woff2`. The shipped
  `.ttf` re-containered to woff2 with fontTools (`tools/mkwoff2.py`), which is
  lossless — outlines, `cmap` and any hinting survive byte-identical, as
  `tools/tests/ttftest.js` asserts by reading the metrics back out of the source.
  It is eight-wide, which is why it alone escaped the shade re-pitch.
- **Adaptations** — `Flexi_IBM_VGA_True_437.woff2`,
  `Px437_IBM_VGA_9x14.woff2`, `Flexi_IBM_VGA_False_A160_437.woff2` and
  `Topaz_a1200_Latin1.woff2`.

  *Subset and Y-scale* (Topaz only): `tools/topazsubset.py` keeps the codepoints
  `fonts/latin1.js` draws and drops 9000-odd Nerd icons the atlas cannot reach,
  multiplies every **Y** coordinate by 1.2, and points U+2010 at the
  soft-hyphen glyph. The Y-scale is the aspect correction — the upstream traces
  an 8×16 grid on square units and so presents at 1.600, while an Amiga's pixel
  is 2.4 times taller than wide. It is the mirror of `fontaspect.py`'s X-scale
  and safer for it: `hmtx` holds advances and side bearings, both X-only, so a
  pure Y-scale cannot desynchronise `lsb` from `glyf`'s `xMin`. Every Y in the
  file is a multiple of 100 and lands on a multiple of 120; two points on
  `acute` are the only rounding. FONTS.md §11 has the derivation.

  *Shade re-pitch*: `tools/shadefix.py` redraws `0xB0` ░, `0xB1` ▒ and `0xB2` ▓;
  every other glyph is the source's, untouched. IBM's 9-dot text mode duplicates
  column 8 into the ninth dot only for `0xC0`–`0xDF`, so a faithful nine-wide
  font draws the shades with a blank ninth column and a run of them shows a
  one-pixel gutter between every pair of cells. VileR's files are correct; the
  hardware behaviour they preserve is what the app cannot use. The replacements
  are period-9 so the cell itself tiles; densities move from the ROM's 25/50/75
  to 22.2/50/77.8. Derivation in FONTS.md.

  *Aspect scale* (the 1.60 only): `tools/fontaspect.py` scales every **X**
  coordinate, the `hmtx` advance and side bearings, and the X-axis stem-width
  control values `cvt[32]`/`cvt[33]` (200 → 178) by 8/9; every **Y** coordinate
  is bit-identical to the source, which is what makes it the same typeface at a
  different width rather than a new one. It ships under its own family name
  because the browser keys a loaded `FontFace` by family string and two files
  sharing one collide. `tools/tests/ttftest.js` parses both `glyf` tables and
  compares them point for point — 18,952 points, every Y equal, every X the
  rounded 8/9 — so the claim is checked rather than asserted.

  Honest limitation: `fpgm`, `prep` and the per-glyph instruction streams are
  copied through unchanged. VileR **re-authored** the hinting for each of his own
  variants, so this file is hinted *approximately* rather than natively. Scaling
  the `cvt` pair carries most of it; whether the stems still snap on a real
  device is a measurement (`tools/probe.html`), not something the generator can
  assert.

  Being derivative works these are Adapted Material under CC BY-SA 4.0 §3(b) and
  are **offered in turn under CC BY-SA 4.0**. The grant is made in
  `public/fonts/LICENSE`; §6 records it. The generators that produce them
  (`shadefix.py`, `fontaspect.py`, `topazsubset.py`) are SynthLink's own code and
  stay GPL — ShareAlike binds the adapted font, not the tool that cut it.
  **CC BY-SA 4.0 also requires
  that a modified version say it is modified**. `public/about.html` states that
  in the three nine-wide fonts "the shade characters have been redrawn so that a
  run of them meets across the cell boundary", and describes the 1.60 as
  "narrowed to eight-ninths of its original width". That wording is a licence
  obligation, not a courtesy.

**Metrics are transcribed from the files, not assumed.** Flexi False 1.60:
`unitsPerEm` 1600, `hmtx` advance 800 (single-valued — monospace), `usWinAscent`
1200 / `usWinDescent` 400, `sCapHeight` 1000, `sxHeight` 700. Flexi True: the
same but advance 675. AST PremiumExec outline: `unitsPerEm` 2000, advance 800,
ascent 1500 / descent 400, cap 1200, x 800 — ascent + descent is 1900, *not* the
em, which is why its cell is 8×19 at exactly 100 units per row and column. All
carry 288 `cmap` entries covering all 256 CP437 positions.
`tools/tests/ttftest.js` reads them back out of the shipped file and fails if the
registry and the file ever drift — a font replaced without its metrics updated
would typeset every glyph at the wrong size and still look like a font.

For the 9×14 bitmap: `dfVersion 0x0200`, `dfPixWidth 9`, `dfPixHeight 14`,
`dfAscent 11`, 28 bytes per glyph, located through the NE resource table rather
than a hardcoded offset. It is a **true 9-dot font**, following the VGA rule that
only `0xC0`–`0xDF` duplicate column 7 into column 8 — which is what makes
box-drawing join across cells. That is authentic and deliberately kept, and
`tools/tests/fonttest.js` asserts it so any future change is intentional.

---

## 2. spandsp — the V.22/V.22bis/V.8/FSK DSP origin

The **V.22 / V.22bis** DSP, the **V.8** sequencer and V.23's **coherent FSK
demodulator** are JavaScript ports of **spandsp** by Steve Underwood:

- Files ported: `v22bis_rx.c`, `v22bis_tx.c`, `v8.c`, `fsk.c`.
- © 2003–2009 Steve Underwood, **LGPL-2.1** upstream.
- Upstream: https://github.com/freeswitch/spandsp
- Full attribution: `NOTICE`, in this repo. It names the four derived files and
  must travel with any redistribution.

`fsk.c` covers **only** `CoherentFskDemodulator` in `FskCommon.js`, which V.23
uses at both baud rates. The incoherent `FskDemodulator` (V.21, Bell 103) and
`FskModulator` in the same file are independently authored; the modulator follows
`fsk_tx`'s fractional-accumulator approach, which is an approach and not a port.

**These files are distributed here under GPL-3.0-or-later**, as LGPL-2.1 §3
permits. That is a licence change on our copy only — upstream stays LGPL-2.1, and
Underwood's copyright and the LGPL-2.1 origin are recorded in every derived file
and in `NOTICE`. See §6.

**spandsp does not implement V.32/V.32bis/V.34** — this is why those had no
reference to port and were written from scratch.

---

## 3. ITU-T / Bell specifications used

| Spec | Used for | Notes |
|---|---|---|
| **ITU-T V.34** (02/98) | V.34 19200–33600: symbol rates (Table 1), carriers (Table 2), scramblers GPC/GPA (§7), framing J/P/N/b/SWP (§8.2, Tables 7–8), mapping params K/M/L (Table 10), shell mapper (§9.4), differential (§9.5), mapper/precoder/trellis (§9.6), subset labels (Fig 9 / Table 13), Figure 10 16-state conv encoder, odd-integer channel grid (§9.6.3.1), and Phase 3's segments — S/S̄ (§10.1.3.7), PP equation (10-1) (§10.1.3.6), TRN (§10.1.3.8), MD (§10.1.3.5), J and J′ (§10.1.3.3–.4, Tables 18–19) — with the procedure from §11.3. Also referenced by V.90 for the whole upstream (V.90 §6), for the CP/MP CRC (§10.1.2.3.2), and by §8.3/V.90 for every one of the analogue modem's Phase 3 signals. | Written **clean-room from the spec**. Tables 7 and 8 were transcribed verbatim and corrected the SWP bit-indexing and superframe accounting. Note the transcription returned Table 8's last two rows column-shifted; §8.2's own formulas (`N = R·0.28/J`, `b = ⌈N/P⌉`, `r = N−(b−1)P`, one-count of SWP = r) exposed it. §10.1.2.3.2 has since been transcribed from two editions and the CRC coverage corrected, and its Figure 14 — long recorded as one that would not transcribe — was read off the page image at `pf21`, which reversed the register: the information bit enters at stage 0 and the feedback reaches stages 15, 10 and 3. Tables 18 and 19 and the §10.1.3 clauses were transcribed from the converted source; §10.1.3.7's "S̄ shall begin with the transmission of point 0 rotated by 180 degrees" turned out to be a RECEIVER requirement — it is the only thing that resolves which of S's two points a timing lock landed on. |
| **ITU-T V.90** (09/98) | V.90 56000/33600: µ-law codebook (Table 1), data frame + parse (§5.4.2), modulus encoder (§5.4.3), constellation sets Cᵢ (§5.4.4), sign bits and spectral shaper with the 2-state trellis and rules A–D (§5.4.6, Figure 2), Table 3 shaping-frame partition, the Table 2 rate ladder, CP (Table 14), MP (Table 16), the Sd training signal (§8.4.4), Phase 3's TRN1d/Jd/J′d/DIL (§§8.4.1–8.4.5, Tables 12–13) and its procedure (§9.3.1, §9.3.2), Ja (§8.3.1), SCR (§8.3.5), the §8.3.2–.6 deferrals to V.34 for MD/PP/S/TRN, U_INFO (Table 10 bits 25:31), V.8 capability via `modn0` b5 plus the two categories §9.1.1 requires, Phase 2's INFO0d/INFO0a/INFO1d/INFO1a (Tables 7–10) with §9.2's procedure, the §8.2 deferrals to V.34 for tones A and B, the INFO modulation and the probing signals, the Phase 4 signals R/R̄, TRN2d, Ed and B1d (§8.6.1–.5) and Table 17, and the V.34-by-reference upstream (§6). | Written **clean-room from the spec**. Tables 2, 12, 13, 14 and 16 were transcribed verbatim rather than summarised. Table 14's 17-one frame sync independently matched the `v90.c` cross-check. For Phase 3's ORDER the prose of §9.3.1 was taken over Figure 5, whose left-to-right labels suggest TRN1d before Sd where the clause says the reverse. §9.2 was transcribed clause by clause and is §11.2/V.34 with the two modems renamed, which is why it runs on that machine rather than a second one; Tables 8 and 9 say in the Recommendation's own words that they are Tables 14 and 15/V.34, and that claim is checked rather than taken. The overlines do not survive the conversion, so R and R̄ read alike in the text layer — §8.6.4's "4 repetitions" against §9.4.1.2's "R̄i for 24T" is what settles which carries the bar. |
| **ITU-T V.8** (05/99) | The CM/JM category octets: Table 2 (information categories), Table 3 (call function), Table 5 (V.90 availability), Table 6 (protocols), Table 7 (PSTN access), and §§6.3/7.4's rules binding the V.90 and PSTN-access categories together. | Port from spandsp for the sequencer; the category octets were transcribed here. **Table 2 and Table 5 disagree on the V.90 availability category's tag.** Table 2 prints `0 1 1 0`; Table 5, the category's own table, prints `1 1 1 0` — which Table 2 assigns to "Defined in Recommendation T.66". Two categories cannot share a tag, and Tables 3, 6 and 7 each corroborate Table 2 for their own category, so Table 2 is taken and Table 5 read as a misprint. Both readings were made positionally from the PDF's text layer, not from a summarising retrieval. |
| **ITU-T V.32bis** (1991) | V.32bis 14400–4800: Table 1 (differential), Table 2 (4800), Figure 1 (conv encoder), Figures 2-1 to 2-4 (the coded rates' constellations), Figure 2-5 (4800 and the start-up states), §4 (scramblers), §5.2.3 (TRN golden vector), Table 5 (rate signal) and its Note 1 with §1 e) (V.32 interworking), §5–8 (start-up/retrain/renegotiation). | **Golden test:** §5.2.3's scrambled-ones sequence bit-verifies the GPC scrambler. **Figure 2-1 was transcribed** from the PDF's text layer cross-checked against the rendered figure, replacing an invented 128-cross grid that shared no point with it. **Figures 2-2 to 2-4 were read off the drawings** by each label's position on the rendered page, a method first checked to reproduce Figure 2-1 128/128, and agree point for point with BinModem's independent reading in `v32/trellis.rs` (`v32bis-viterbi-check`). |
| **ITU-T V.32** | V.32 9600: non-redundant 16-QAM, §5 differential (mod-4), §7 scramblers GPC/GPA. | Scrambler polynomials shared with V.32bis; verified. |
| **ITU-T V.29** | V.29 9600: 16-point constellation, differential-phase + absolute-amplitude encoding, scrambler `1+x⁻¹⁸+x⁻²³`. | spandsp point ordering used for the constellation. |
| **ITU-T V.25** | 2100 Hz answer tone, its initial silence and Te. | V.29's connect script, and the plain ANS every start-up without V.8 opens on (V.32/V.32bis on their own tone: 1.8 s silence, 3.3 s ANS). |
| **ITU-T V.21 / V.23** | V.21 300 bps FSK, Table 2's circuit 109 timing; V.23 1200/75 split-speed FSK. | Converted sources in `tools/datasource/`; V.23's coherent demodulator is the spandsp port (§2). |
| **ITU-T V.42 / V.42bis / V.44** | LAPM, XID, the detection phase (ODP/ADP), V.42bis and V.44 compression. | Ported from BinModem's `crates/ec` (§4) rather than transcribed here; held by BinModem's unit tests and real-call vectors (`ec-check`). V.8's LAPM octet (Table 6/V.8) was transcribed here. |
| **ITU-T V.250** | `+MS` (carrier, automode, tx and rx ranges), `+ES` (error-control modes), `+ER`/`+DR` (connect reports) — the AT strings the page echoes and accepts. | `+MS` automode is how a modem is told to run V.8; `+ES=3,0,2` and `1,0,1` are the two forms used. |
| **ITU-T V.22 / V.22bis** | 1200/2400: guard tone (§2.2), caller-lead training (§6.3.1.2.1), detection. | Via the spandsp port + clean-link fixes. |

Every Recommendation used here is also in `tools/datasource/` converted to HTML by
`pdf2htmlEX` (V.8, V.21, V.22, V.22bis, V.23, V.32, V.32bis, V.34, V.90); PROTOCOLS.md
Appendix A is how to read a table or figure out of them.

PDF source URLs (ITU public login redirect):

```
https://www.itu.int/rec/dologin_pub.asp?lang=e&id=T-REC-V.32bis-199102-I!!PDF-E&type=items
https://www.itu.int/rec/dologin_pub.asp?lang=e&id=T-REC-V.34-199802-I!!PDF-E&type=items
https://www.itu.int/rec/dologin_pub.asp?lang=e&id=T-REC-V.90-199809-I!!PDF-E&type=items
```

---

## 3.1 File-transfer protocol specifications

`public/xfer.js` is original and written from the published descriptions. None of
it is ported.

| Spec | Used for | Notes |
|---|---|---|
| **XMODEM** (Christensen, 1977) and the CRC / 1K extensions | 128- and 1024-byte blocks, SOH/STX framing, sequence and complement, the 8-bit checksum and the CRC-16 alternative, ACK/NAK/EOT/CAN. | The CRC is CRC-16/XMODEM: **MSB-first, polynomial 0x1021, zero preset**. It is NOT `BitFrame.crc16`, which is the reflected 0x8408 form V.34's Figure 14 draws. Both are called "CRC-16-CCITT" in casual use; sharing one would have been a wrong constant that round-trips perfectly. `xfertest` pins ours to the catalogued check value `0x31C3` for `"123456789"` and keeps the other orientation as a negative control. |
| **YMODEM / YMODEM-g** (Forsberg, `ymodem.txt`) | Block 0's `name\0size mtime\0` header, the NUL block 0 that ends a batch, the two-EOT dance, and `G`'s removal of the per-block acknowledgement. | YMODEM-G presumes an error-correcting modem. There is none here, so it is documented as a choice rather than defaulted to on the modem path — PROTOCOLS.md §12. |
| **ZMODEM** (Forsberg, `zmodem.txt`) | Hex/binary/binary32 headers, the ZDLE escape set, ZRQINIT/ZRINIT/ZFILE/ZDATA/ZEOF/ZFIN/ZRPOS, the four subpacket terminators, and the `**\x18B00` announcement that starts a download by itself. | CRC-32 is the reflected 0xEDB88320 form with a 0xFFFFFFFF preset and final inversion — the zlib/PNG function — pinned in `xfertest` to `0xCBF43926`. Compression and ZCOMMAND are deliberately not implemented; ZCOMMAND is a remote shell, which is not something a terminal should offer a board. |

---

## 4. Reference implementations consulted

- **fisher-modem** — https://github.com/randyrossi/fisher-modem — V.29 plus an
  experimental V.32. Cited during V.32 planning; our implementations were written
  from the ITU specs, not ported from it.
- **linmodem** (Fabrice Bellard) — https://github.com/synexo/linmodem
  (`v34.c`, `v90.c`) — clean-room V.34 and V.90 in C, **GPL-2.0**. Consulted
  **only as an algorithm cross-check** while reading the specs, and `v90.c`
  deliberately read in summary rather than in full so that no implementation
  detail could be copied even inadvertently. **No code was ported.** This is
  deliberate, **and the move to GPL-3.0 does not relax it**: linmodem is
  GPL-2.0-**only**, which is incompatible with GPL-3.0 exactly as it was with
  LGPL-3.0. Porting from it would still force a relicense, to GPL-2.0-only.
  Because the algorithms are normative ITU content
  rather than linmodem's IP, and our classes were written from the spec, **V.34
  and V.90 are clean-room from the Recommendations and no GPL code was ported.**

  Points it independently confirmed: V.34's scramblers are the same GPC/GPA
  polynomials as V.32; V.90's CP/MP frame sync is 17 consecutive ones; the
  sign-bit redundancy has the four settings S = 6/5/4/3 (Sr = 0/1/2/3); and the
  sign selection is a Viterbi-style search over the shaping trellis to a
  configurable depth, matching V.90's lₐ.
- **spandsp** — has partial/incomplete V.34-related files; skimmed but not used
  (it ships no working V.34 and no V.90).
- **lrzsz** (`sz`, `rz`) — **GPL-2.0-only**, and used **only as a test peer**.
  `tools/tests/xfertest.js` spawns it as a separate process and talks to it over
  a pipe; nothing is linked, nothing is ported, and no source was read while
  writing `public/xfer.js`. The same incompatibility that keeps linmodem at
  arm's length applies here, and running a program is not linking to it — but
  the distinction is worth stating, because it is the reason this is a
  subprocess rather than a vendored library. It is what makes `xfertest`'s last
  section able to fail on a misread of the protocol rather than on a
  disagreement with ourselves: the peer is not ours. Optional — the section
  SKIPs cleanly when it is not installed.
- **BinModem** — https://github.com/synexo/BinModem (the project owner's fork of
  https://github.com/CasualArclamp/BinModem), a Rust softmodem written from the
  same Recommendations; **GPL-3.0-or-later**, so unlike linmodem a port IS
  compatible. Its V.34, V.90 analogue modem and V.32bis have connected to real
  modems and ISP servers. Two uses, and **never at run time**:
  - **Test peer.** `tools/bridge/` (`bmpeer`, a small Rust shim of ours) runs its
    datapump behind a pipe, and `tools/tests/bm-*.js` call it. Pinned BY COMMIT in
    `tools/bridge/Cargo.toml` — currently `623f935e28fe6de3a8a4f41492feb46e1bb86c3a`;
    moving it is a deliberate change. Development only: the harnesses SKIP when
    the shim is not built, and nothing in the shipped project or a default build
    needs Rust.
  - **Reference to port from.** Any JavaScript ported from it carries a licence
    header naming BinModem and the commit it came from, and a NOTICE entry, as the
    spandsp-derived files do. Ported so far: V.32bis's convolutional encoder
    (`V32bis.js` `convEncode`, from `v32/trellis.rs` `advance`) and its Viterbi
    decoder (`V32bisViterbi`, from that file's `Decoder`, `tentative` included), and the echo
    canceller's structure and constants (`EchoCanceller.js`, from `dsp/src/echo.rs`
    and `v32/startup.rs`), and the measure of unsatisfactory reception that starts
    a V.32/V.32bis retrain with the rates it then offers (`V32.js` and `V32bis.js`
    `_unsatisfactory`, from `v32/startup.rs` `UNSATISFACTORY_GAP` and
    `stop_offering`; its threshold moved from 0.25 to 0.30, PROTOCOLS.md says why).
    And its data-mode loss watch and dense resync (`Resync.js`, run by
    `V32bis.js`; from `crates/dsp/src/qam/resync.rs` and `qam/mod.rs`), adapted: a
    3° coarse phase step with a finer pass, the work budgeted per symbol, and the
    phase read again from the newest symbols before it is taken. Not ported: drift
    following, which the bridge's line does not need. And V.34's receive equaliser solve
    (`V34.js` `_p3Solve`, `_ppRefine`, `leastSquares`, `_rawSbar`,
    `_eqFromSolved`, from `v34/receiver.rs`'s hunt, `solve_known` and
    `reacquire`), adapted to our receiver rather than transplanted: BinModem's
    keeps a half-symbol sample stream, ours a polyphase bank per base. `V32Preface.js`
    is written from §5.4 and is not a port, though BinModem's `v32/startup.rs`
    was the second reading it was checked against. And the whole of `crates/ec`: V.42's
    HDLC, LAPM, XID and detection phase, the stack over them, and V.42bis and
    V.44 (`vendor/src/ec/`, every file but `ErrorControl.js`, which is ours), with
    their unit tests (`tools/tests/ec-check.js`) and two of its test vectors
    (`tools/tests/vectors/dialup-world.*`, a real modem's V.42bis stream off a
    call and the text it carried), ported near line for line, Rust to JavaScript,
    with no deliberate difference. bmpeer's `--v42` runs that crate itself
    as the far end.
    And V.90's digital impairment learning (`V90Dil.js`, from `v90/dil.rs` and
    Table 15 from `v90/mod.rs`): the DIL the analogue modem asks for, its analysis
    and the constellations chosen from it, with two differences stated in the
    file (the segment order, and a floor on the spread). `tools/bridge/v90net.js`
    follows `v90/network.rs`'s codeword path, development only.
    And what a far end's MP may select for our V.34 transmitter
    (`V34Mapper.js`'s `TRELLIS_CODES` for the 16-, 32- and 64-state codes, the
    exact energies Θ divides by and Table 11 as its encoder runs it, from
    `v34/trellis.rs` and `data.rs`), and V.34's transmit pre-emphasis
    (`V34.js` `emphasisDb`/`emphasisFilter`, Figures 1–2 and Tables 3–4 joined as
    `qam.rs` joins them); both files' headers name what they took (the rest of
    `V34Mapper.js`'s encoder is clean-room from the Recommendation). Rules checked
    against BinModem rather than ported:
    `V90Phase4.js`'s CP validity test (`Cp::from_bits`), the V.34 ladder's short-frame
    parse (`frame.rs`, `data.rs`), and every-rate/asymmetric MP fields.
  - **Committed data generated by BinModem** (development aids, GPL-3.0-or-later):
    `tools/bridge/examples/*.rs` run BinModem's own code to produce
    `tools/tests/vectors/bm-v34-encoder.json`, `bm-v34-encoder-features.json` and
    `bm-v90-encoder.json`, which hold our encoders to its point for point without
    Rust.
  - **BinModem has a V.92 in progress** at the pinned commit
    (`crates/datapump/src/v92/`, and the clause-by-clause reading and plan in
    `docs/design/v92/`): BinModem to BinModem only, never yet against a real V.92
    modem. It is the reference to port from if V.92 is ever taken up (HANDOFF.md).
    As of 2026-12-01 the pinned commit is still the fork's HEAD.

  Treated as a second reading of the Recommendations, not an authority: where it
  and we disagree, the clause decides. The first findings it made possible — V.90's
  swapped scrambler polynomials, V.34's Phase 3 gate — were each confirmed against
  the converted Recommendation before being recorded.
- **libv90modem** — https://github.com/synexo/libv90modem — a third reading of
  V.90, consulted when BinModem's handling is in doubt (CLAUDE.md). Nothing ported.
- **d-modem and slmodemd**, through synthmodem — used only as COMPARISON on the
  owner's real line: their calls were tapped through synthmodem's RTP bridge
  (`tools/sip/rtptap2wav.js` turns a tap into a capture) and decoded to read their
  V.32bis TRN length, V.34 INFO0a/INFO1a fields, Phase 4 TRN and MP. Numbers were
  measured off their signals; no code was read or taken. D-Modem is AGPL and lives
  only in synthmodem; nothing of it enters this repo.

---

## 4.1 Reference captures — `tools/datasource/*.wav`

Recordings of real modem calls, kept in-tree and used as comparison material and,
in one case, as a test fixture. Neither is code and neither ships to the browser.

- **`Conexant-HCF-smooth-crescendo.wav`** — 26.9 s of a real V.90 call, both
  directions, one per channel (L answering, R calling — pinned from V.8 §7.3's
  V.21 band assignment rather than assumed). Used to compare our V.90 start-up
  phase by phase; it is what established that our DIL was a 58 dB crescendo where
  a real one is flat. Origin: a Conexant HCF soft-modem capture circulated
  publicly; no licence is stated with it. Comparison material only — nothing is
  derived from it and no harness reads it.

- **`bell103-capture.wav`** — 5.43 s, mono, 8 kHz: a Bell 103 call carrying the
  sentence "This is a test. This is only a test. Do not be alarmed." Contributed
  by the project owner for this purpose. 2100 Hz answer tone to 2.51 s, the
  originate band's mark carrier from 2.50 s, 300 bps FSK data from 3.50 s. It is
  the **only real-signal artefact for any FSK protocol here** and it is a fixture,
  not just reference: `tools/tests/bell103capturetest.js` decodes it and asserts
  the sentence byte for byte, and Bell 103's start-up pacing is measured from it.

- **Real-modem captures from `tools/sip/`** — `tools/sip/captures/<time>_<proto>/`
  (rx.wav, tx.wav, call.log) are written by every test call against the owner's
  Conexant V.92 USB modem through a Linksys SPA2102 and are not committed. One is
  distilled into a committed vector: `tools/tests/vectors/conexant-cp-8.json`, a CP
  read off the Conexant's upstream (capture 2026-11-29_05-37-40_V90), which
  `v90-phase4-check` parses.
- **`tools/tests/vectors/v21-first-char.s16`** — not a real modem: what our own V.21
  answerer heard in a `dsptest2` call that lost the caller's first character. A
  timing fixture for `fsk-timing-check`.
- **`tools/datasource/ymodemg-birdenuf-*.txt`** — `?xferdebug=1` dumps of YMODEM-G
  transfers against a real board, taken by the project owner; `xfertest` replays
  them line by line. Board output, not code.

## 4.2 Reference capture — `tools/datasource/wordbbs-petscii.bin`

4350 bytes: a SyncTERM `Alt-C` capture in ANSI/raw mode of a full session on
**WORD BBS** (`wordbbs.hopto.org:64128`), a 40-column PETSCII board, from connect
to logoff. Taken by the project owner. It is the PETSCII counterpart of
`bell103-capture.wav` in §4.1 and is here for the same reason: it is the only
thing that can fail on a wrong control code, because a loopback cannot — feed the
parser its own output and any self-consistent dialect passes.

`tools/tests/petsciitest.js` reads it as a **fixture**, not as reference: it
asserts that the stream contains no ESC byte at all, and decodes the pre-login
screen through the shipped tables and dialect to the three lines the accompanying
screenshot prints. It is also what established that the two reserved bytes `0x08`
and `0x09` turn up on a real wire and must be dropped rather than drawn.

It is one board's screen output, not code, and nothing ships to the browser.

## 4.3 Reference capture — `tools/datasource/wrongnumber-petscii80.bin`

5457 bytes: the Wrong Number IV BBS (Image BBS 3.0) session cut from a SyncTERM
`Alt-C` capture in C128 80x25 mode, taken by the project owner beside a
screenshot. It opens with the board's plain-ASCII bot blocker, one `ESC[6n`
included. `petsciitest` §15 decodes it to that screenshot's text, positions and
colours; it is what verified `COLOUR_C80` and the CGA levels.

It is one board's screen output, not code, and nothing ships to the browser.

## 4.4 Reference capture — `tools/datasource/nebbs-atascii.bin`

1252 bytes: the ATASCII tail of a SyncTERM `Alt-C` capture taken by the project
owner, NE BBS (`nebbs.servehttp.com:9223`) from its front-end banner to logoff.
The rest of that capture was other boards and is not kept. `atasciitest` §7
decodes four of its screens; no screenshot accompanies it.

It is one board's screen output, not code, and nothing ships to the browser.

---

## 5. In-tree prototypes (reference scaffolds, not shipped protocols)

- `tools/v29-proto.js` — V.29 core **batch** prototype: genuine constellation,
  encoding and scrambler, whole-message modulate/demodulate.
- `tools/v29-stream.js` — V.29 **streaming** prototype with preamble
  acquisition; the basis for `protocols/V29.js`'s fractional-SPS RRC and
  matched-filter machinery.

---

## 6. Licence summary

SynthLink is **GPL-3.0-or-later**, © 2026 Joseph Quinn. `LICENSE` carries the
text; `NOTICE` carries every third-party attribution and is the file that must
travel with a redistribution.

- spandsp-derived code — the four files in §2 — is **LGPL-2.1 upstream**,
  distributed here under GPL-3.0-or-later as LGPL-2.1 §3 permits. Underwood's
  copyright and the LGPL-2.1 origin stay in each file. Retain them.
- synthdoor render stack: **MIT** upstream (same copyright holder), incorporated
  here under GPL-3.0-or-later. §1 names the four files and their modifications.
- V.29/V.32/V.32bis/V.34/V.90 classes: written for this project from ITU specs
  (clean-room). **V.34 and V.90 port no code from linmodem (GPL-2.0-only), which
  is incompatible with GPL-3.0 and stays off-limits.** See §4.
- BinModem-derived parts (GPL-3.0-or-later, the same licence): each file carries
  a header naming BinModem and the commit — `V32.js`, `V32bis.js`, `V34.js`,
  `V34Mapper.js`, `V90Dil.js`, `EchoCanceller.js`, `Resync.js` and every file in
  `vendor/src/ec/` but `ErrorControl.js` — and NOTICE lists what each took. See §4.
- `tools/bridge/` (`bmpeer`, `peer.js`, `call.js`): original to this project,
  GPL-3.0-or-later. `bmpeer` depends on BinModem's `datapump` crate
  (GPL-3.0-or-later) at a pinned commit and is a development tool, never shipped.
  See §4.
- `public/xfer.js` (X/Y/ZMODEM) and `public/gdrive.js`: original to this project,
  GPL-3.0-or-later with the rest. `xfer.js` carries no lrzsz code — lrzsz is
  GPL-2.0-only and is a test subprocess, never a dependency. See §3.1 and §4.
- VileR font assets: **CC BY-SA 4.0**, separately licensed and not covered by the
  GPL. Four are adaptations — the three nine-wide VileR faces and Topaz — which
  must be declared as modified and are offered under CC BY-SA 4.0 in turn.
  Topaz is **ISC**, separate again. Grants and full texts: `public/fonts/LICENSE`.
  See §1.1.
- BESCII (`Bescii_PETSCII.woff2` and `Bescii_PETSCII80.woff2`, the PETSCII 40
  and 80 faces): **CC0 1.0**, a public
  domain waiver. No attribution, no ShareAlike, no modified-version notice — so
  the adaptation carries nothing forward and the font is not credited in
  `public/about.html`. Recorded in §1.1 for the record rather than by obligation.
- font-atascii (`Atari_ATASCII.woff2`, the ATASCII 40 face): **CC0 1.0**, as
  BESCII above. Recorded in §1.1.
- ATASCII dialect (`public/atasciiterm.js`): written for this project against
  CTerm's `cterm_atascii.c`, the ATASCII rows of `cterm.c` and ciolib's
  `utf8_codepages.c` — same terms as the PETSCII dialect below, nothing ported.
- PETSCII dialect (`public/petsciiterm.js`): written for this project against
  SyncTERM's CTerm as the reference implementation — the byte table, the two
  colour maps and the key table were read from its source. No code is ported;
  CTerm is C against a different terminal library, and what was taken is the
  behaviour a BBS is authored against. `cterm.c` and `cterm_petscii.c` are
  **LGPL-2.0-or-later** (© Rob Swindell — the header's own words are "either
  version 2 of the License, or (at your option) any later version"), so unlike
  linmodem's GPL-2.0-**only** a port WOULD have been compatible: "or later"
  reaches LGPL-3.0, which converts to GPL-3.0. None was made and none is needed —
  the C is written against a different terminal library — but the distinction is
  worth recording, because "we could not have ported it" would be false here and
  is true of linmodem. See §4.
