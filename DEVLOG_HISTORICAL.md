# SynthLink — Development Log (historical)

Older sessions, condensed. Documents age HANDOFF.md → DEVLOG.md → this file; the
last few sessions are in DEVLOG.md. **Current** state lives in HANDOFF.md,
PROTOCOLS.md, FONTS.md and CLAUDE.md — read this only for *why* something is the
way it is, when the live documents do not say.

Condensed on 2026-12-01 from 695 KB of narrative. Each session keeps what was
asked, what was found, what was decided and what was rejected and why, the
numbers that settled it, the code names involved, and any later session that
overturned it. The step-by-step working was dropped; the verbatim text is in the
repository's history. Read "How we got here" first for the shape of it.

---

## How we got here

The project in two tracks, oldest first, a paragraph per stage. Each names the
session headings below that hold the detail (the sessions themselves are newest
first). DEVLOG.md carries on from the end of both.

### The modem

**1. A modem in a browser.** SynthLink fused synthmodem's pure-JavaScript DSP
(V.21, Bell 103, V.23, spandsp's V.22/V.22bis and V.8) with synthdoor's terminal,
and put audio on a WebSocket. V.29 came first among the fast protocols and taught
the first lesson: a continuous full-duplex carrier with no framing turns an idle
line into a flood of telnet IAC bytes, so V.29 became half-duplex ping-pong, with
an audible connect script. *Sessions: V.29 ping-pong reimplementation; V.29
audible connect handshake.*

**2. The fast protocols, "genuine minimal".** V.32, V.32bis, V.34 (to 33 600) and
V.90 were written clean-room from the Recommendations — linmodem is GPL-2.0-only
and was never ported — on the argument that a lossless, echo-free, drift-free
WebSocket needs no equaliser, canceller, tracking or Viterbi. Real V.8 replaced
the per-protocol bypasses. The decisive method change: asked for a table, the
spec retrieval invents one; asked for a literal transcription or a refusal, it
transcribes. *Sessions: V.32 · 9600 through V.90 (56k), real V.8 …*

**3. A round trip cannot see a mistake both ends share.** Reading the
Recommendations properly found one shared mistake after another, each invisible
because our two ends agreed: an invented rate frame (replaced by V.34's real MP),
CRC coverage and then the CRC register itself (Figure 14), V.34's Figure 5 and
V.32bis's Figure 2-1 as wrong point sets, V.32's data path against Tables 1 and 3,
and V.34's 3429 symbol rate 125 ppm out of tolerance. The response was
transcription harnesses that hold the printed table with the wrong form as a
negative control. The start-ups became the Recommendations' procedures (V.34
Phases 2–4, V.90 Phases 2–4, V.32's §5.4), and Phase 2's intermittent failure was
found only by running each call in a cold process, then fixed by implementing
§11.2.2's recovery actions. *Sessions: protocol authenticity backlog → V.90 grows a
Phase 3 → Phase 3 becomes a conversation → the start-ups become procedures →
V.34's symbol rate was out of tolerance → §11.2.2's recovery actions → Phase 4
onto real signalling → the DIL's character.*

**4. Running it for real people.** A board flooding a 300 bps call crashed a
production server: the modem path had no backpressure, so depth is now measured
(`txPending`, `modemFlow()`) rather than a rate predicted. Bell 103 left V.8 (V.8
has no bit for it) and was paced from a real capture. *Sessions: the modem path
had no backpressure; the DIL's character … Bell 103 leaving V.8.*

**5. A far end that is not ours.** BinModem, an independent Rust softmodem proven
on real hardware, became a development-only peer over a pipe; shipped code stays
JavaScript. It found seven more shared mistakes at once (V.90's scramblers, V.34's
Phase 3 gate and tails, an invented data preamble, Figure 9's labels), then forced
the missing halves: V.32's half-duplex opening, the calling procedures of V.22 and
V.22bis, and receivers that equalise, pick their own rate per call and per
direction, run each symbol rate, decode the trellis and track a far clock.
*Sessions: BinModem as the real far end → V.34 tracks a far clock.*

**6. A real line's conditions, and rule 8.** The bridge gained BinModem's test
line (loss, noise, echo, dispersion, ppm), then the receivers an echo canceller,
a least-squares equaliser solve for V.34, retrains, renegotiation and a first
rate chosen from the line, and every transmitter one level (−10 dBm0). Building
2-wire mode into the product produced the project's central rule: the modem
behaves identically whatever the transport or the far end (the canceller runs on
every call, the clocks are paired, the "clean-link" relaxations went). V.42 with
V.42bis/V.44 was ported from BinModem, V.90 learned the digital route, and a first
full browser test forced a CPU pass. *Sessions: a line model … → 2-wire mode in
the product.*

**7. A real modem.** `tools/sip/` put a Conexant V.92 modem, through an ATA, on
the other end. Round by round it found what neither BinModem nor ourselves
exercised: V.8's real V.90 tag, a DPSK-shaping INFO sender, a Bell 212A probe,
V.32's training length, MP Type 1 and the far end's encoder selections (ported),
our own echo on V.90's upstream, and our own host stalls growing the ATA's jitter
buffer (so no block may take longer than a block). A comparison with d-modem
brought 2 s of Phase 4 TRN, every rate in the MP, asymmetric rates and a
symbol-rate fallback; the last V.34 failures were the test tool's own round trip.
*Sessions: a SIP test tool → the first real-modem calls → … → m63.*

**8. Every protocol, both ways of starting.** V.8 and V.42 became per-protocol
choices for browser calls, the no-V.8 start-ups were made real, and on 2026-12-01
every protocol passed against the real modem with and without V.8. *DEVLOG.md.*

### The terminal and the site

**1. A usable terminal.** An on-screen keyboard, the scope, scrollback,
selectable fonts, mobile zoom, a two-tier BBS directory (curated plus the Telnet
BBS Guide), favourites and stored settings, shareable links named by protocol,
and a keyboard that can send every control character. *Sessions: UI improvements
+ on-screen keyboard → Keyboard: control characters ….*

**2. The server side.** Telnet moved to the server, which fixed the
long-standing "some BBSes misbehave" (TTYPE was being refused), and the board is
dialled only once the link is up; modem bypass followed. Then 40 columns (carried
by the font), logs, a blacklist and dial counters, the header layout, branding
substituted server-side, and a typed AT command line. *Sessions: Telnet
server-side … → typed AT commands.*

**3. Fonts done properly.** Hybrid glyph scaling and outline fonts, chosen by
testing on a phone (a pixel-traced outline beat both bitmap paths), then joins
that work, shades that tile, full width on fractional DPRs, ink gamma, and a
re-flow that records line wraps instead of guessing them. FONTS.md replaced two
design documents. *Sessions: hybrid glyph scaling → … → the re-flow's other half;
Chrome glyph rendering.*

**4. Hardening and reach.** Bypass gated and rate-capped (silently, globally), an
append-only guide, `connect=auto`, the conclusion that mobile backgrounding
cannot be engineered around, one local audio bus, Amiga boards and charsets as a
property of a font, a strict dial policy and strict configuration, embedding, the
mouse, the splash, and the move to GPL-3.0. *Sessions: telnet-bypass gates → … →
the heart opens the panel.*

**5. Dialects, transfers and visitors.** PETSCII 40 and 80, ATASCII 40 and board
fonts as defaults, X/Y/ZMODEM proven against real boards, optional Drive sync that
keeps nothing on the server, receive de-jitter, a sysop page, a what's-new panel,
high-traffic mode (the browser runs both modems), and a full emulation reset
between calls. *Sessions: the sysop re-auth … → a full emulation reset between
calls.*

---

## Archive — what the retired documents held that is nowhere else

On 2026-12-01 HANDOFF.md was rewritten and PROTOIMPROVE.md, V92NOTES.md, 2WIRE.md and
CLEANUP.md were retired; their live content went to HANDOFF.md, PROTOCOLS.md,
FONTS.md and CLAUDE.md. This section keeps only what those documents held that is
in no live document and no session entry below. The verbatim originals are in
the repository's history and in the owner's archive of that day.

### From the old HANDOFF.md status (facts with no session entry)

- **V.32bis Figure 2-1 was the wrong point set.** The shipped 14 400
  constellation was an odd-integer grid `{±1,…,±11}²` minus 16 corners; the
  Recommendation's points lie on the checkerboard lattice Re + Im odd,
  |Re|, |Im| ≤ 9 — zero points in common, working only because both ends agreed.
  New slicer; `TX_GAIN` rescaled for the halved mean energy (82 → 41); `REF`
  moved from (7,7), not a point of the constellation, to (7,4).
- **The sysop page's live session registry.** `_live` in server.js is a Map of id
  → the record the session already kept (dest, openedAt, linkAt, proto, the byte
  counters, by reference), created on connection and deleted in `uncount()`, the
  one path that runs exactly once per socket. `_sessions` stays the counter the
  dialling limit reads: a limit must not depend on a map kept for a display.
- **Connect times after the BinModem shared-mistake fixes:** V.34 4.48 s (from
  4.14 s; Phase 4 S/S̄ and a 512T TRN went on the wire), V.90 8.20 s. Both grew
  again with the real-modem TRN lengths.

### From PROTOIMPROVE.md (the interop queue)

- **Why the "missing receiver parts" were three different things.** Sorted by
  what removes the need for them: (A) echo canceller, Viterbi, adaptive
  equaliser — genuine no-ops on a flat, lossless, drift-free line (the optimal
  equaliser is a delta, a canceller with no echo converges to zero, Viterbi
  equals the slicer without noise), so built there they would interoperate and
  be **unproven**: do not build A against a clean link. (B) timing, carrier and
  gain tracking — needed because the peer is a separate device, not because the
  line is bad: §2's ±0.01% is ±100 ppm, a full symbol slips in ~10 000 symbols
  (~4 s at 2400 baud), and differential coding absorbs a static phase offset, not
  an accumulating one. (C) the start-up segments the far state machine waits for
  (§5.4's AA/CC, AC/CA, NT/MT). The bridge is not clean in A's sense (BinModem's
  pulse shaping and network model give an equaliser a real target).
- **What a channel model makes measurable:** the canceller (the hardest component
  in modem design, shared by V.32, V.32bis, V.34); the equaliser, judged by
  residual ISI in dB and convergence time, not pass/fail; Viterbi, whose coding
  gain (~3–4 dB at equal BER) only shows with noise — and trellis coding EXPANDS
  the constellation, so without a decoder TCM is worse than no TCM.
- **The first line-model survey against BinModem:** 10 dB loss — everything that
  connects clean connects; noise at 50 dB — V.34's two ends at different rates
  (the four-MP-maxima bug); noise at 40 dB (~−37 dBm0, worse than a real line) —
  V.34's absolute `RX_LO` carrier detect never drops (still open, HANDOFF.md);
  2-wire echo 10 dB down — split-band passes, V.32/V.32bis/V.34 fail without a
  canceller, and V.21 answering garbles BinModem's receive (its own echo, 15 dB
  hotter than us then).
- **Decided:** Viterbi is not a prerequisite for V.32 (§1 e)/V.32: every 9600
  modem must interwork on the 16-state non-redundant alternative); V.29 not moved
  onto V.8; no V.8bis; BinModem never at run time.

### From 2WIRE.md (the 2-wire plan, now built)

- **The bands** (split-band protocols survive their own echo on their filters):
  V.21 980/1180 vs 1650/1850 Hz; Bell 103 1070/1270 vs 2025/2225 Hz; V.22/V.22bis
  1200 vs 2400 Hz carriers; V.23 1300/2100 Hz forward vs 390/450 Hz back channel —
  echo of the forward signal into the low-rate back-channel receiver is a real
  split-speed problem with little processing gain.
- **V.29 under 2-wire** (not done; V.29 is out of the menu): `TURNAROUND_GUARD`
  (~45 ms) should derive from the echo delay; an explicit TX-active receive
  inhibit rather than level thresholds (per-burst acquisition keys on energy
  onset, and our own echo is one); check the keepalive preamble's echo.
- **V.90 is the most echo-sensitive protocol:** downstream codewords are read one
  sample at a time with no processing gain, so echo from the analogue modem's own
  V.34 upstream lands on them. Echo is asymmetric in real V.90 (the digital modem
  faces no hybrid), so the canceller belongs to the analogue modem. Under echo the
  closely spaced levels become unusable and the rate falls — why real 56k links
  rarely reached 56 000; choosing levels by measurement is what `V90Dil.js` now
  does for the route.
- **The framing to keep:** 4-wire operation is a legitimate line type, not a
  cheat — V.29 is specified for 4-wire leased circuits, and V.33 is V.32bis-class
  modulation without echo cancellation on separated directions.

### From V92NOTES.md

Its assessment is in HANDOFF.md item 7, and BinModem's `docs/design/v92/` now
reads the Recommendation clause by clause. Its open questions, still the right
ones: the PCM upstream frame structure (not a mirror of the downstream); the
upstream rate grid and what caps it at 48 000; Quick Connect's phase structure;
V.8/V.8bis capability bits for V.92; whether Modem on Hold matters to the
transport at all; how V.92 falls back to V.90/V.34 upstream. Source: ITU-T V.92
(11/2000), `https://www.itu.int/rec/dologin_pub.asp?lang=e&id=T-REC-V.92-200011-I!!PDF-E&type=items`.

### From CLEANUP.md (the bloat measurements, as baseline)

Measured when CLEANUP.md was written, a session before 2026-12-01: runtime (server,
lib, public, src) 18 files, 10 955 lines, 521 805 bytes, **48.8% comment**;
`tools/tests/` 42 files, 10 623 lines, 534 694 bytes, 31.5% comment; `tools/`
non-test 10 files, 1 373 lines; docs (DEVLOG excluded) 12 files, 225 275 bytes.
Code comments were 2.21× the documentation by volume. Worst runtime files:
`fontmask.js` 88%, `embed.js` 73%, `fontscale.js` 68%, `site.js` 66%,
`altfonts.js` 59%, `bbsstats.js` 55%, `main.js` 54% (136 KB of comment),
`renderer.js` 53%, `configload.js` 51%, `server.js` 50%, `netguard.js` 49%.
By 2026-12-01 `tools/tests/` had 94 files. Its diagnosis: Claude calibrates on the
tree, not the rules (sessions that read "one or two lines" then wrote files at
51–66% comment), so cleanup is the prevention; rules decay unless something
fails; war stories outlive their mistakes. Its rules for a cleanup session: run
the full suite before and after every phase, green both times; never delete a
test or weaken an assertion to reduce a count; measure at start and end and put
both in one DEVLOG paragraph; when unsure whether something is load-bearing, keep
it and say so.

---

## Sessions, most recent first

## Session — m63: it is the round trip, and the default sender goes back to run 1's

m63 (2026-11-29_21-35-44), 11/12. 3429 first attempts by sender: modem's thread + 20 ms packets (`--tx-lead 0`, 113 ms round trip) 2/2 at 33 600; 30 ms packets (173 ms) 0/3; own thread with 60 ms lead (173–193 ms) 0/4; mirrored 30 ms (193 ms) 0/2. 30 ms packets alone add ~60 ms (the ATA's jitter buffer counts packets). **The round trip decides 3429 against this Conexant; 3200 does not care.** d-modem at 186 ms got 21 600, so ours is the more delay-sensitive signal — still open. Default is now `--tx-lead 0`, 20 ms packets; block-budget-check is what makes a lead unnecessary. Plan m64-check.txt.

---

## Session — m62: 3429 comes back with 20 ms packets

m62 (2026-11-29_21-21-58), 15/15. `--tx-lead 0` with 20 ms packets: 3429 up 7/8, 33 600 to the Conexant, 31 200 back. Any lead (RtpThread mirroring 30 ms packets): every first 3429 attempt read at 4800, fallback to 3200. Concluded the sender, not the modem, caused the failures since m56/m57; added `--ptime` (20 default). **Its "not the round trip" was overturned by m63.**

---

## Session — m61: every call up at 3200, and the round trip

m61 (2026-11-29_20-57-04), 15/16: every V.34 call 31 200 after falling back 3429→3200. The failure never reached Phase 4 at 3429, so did not fall back; it later lost carrier at 7200 (→ HANDOFF: count Phase 3 failures). INFO1a's carrier bit and our pre-emphasis made no difference. Ruled out offline: the Conexant's INFO1c projections (same for d-modem; frequencyOffset −512 = unmeasured); a narrow band (costs BinModem receiving us what it costs BinModem receiving BinModem, bmbm); Phase 3 alignment. Difference from run 1: round trip 906 samples (113 ms) then, 1546 (193 ms) now, from answer.js's sender.

---

## Session — 3429 and not 3200, and a start-up that steps down

m60 (2026-11-29_20-14-36): 3200 (`--v34-rate 31200`) 2/2; 3429 0/12 at any Phase 4 TRN length. At 3429 the Conexant's MP would receive us at 4800: it hears our transmitter badly at 3429 only. 3429 had been intermittent since run 1 (6/6) and run 2 (1/4) six minutes apart. Our 3429 spectrum matches d-modem's except 3.4–8.5 dB hotter above 3500 Hz (rolloff 0.14; BinModem 0.1), same in run 1. **Added the symbol-rate fallback** (`_symCeil`, `symbolRateFallbacks`; v34-retrain-check with a no-step-down negative control) and diagnostics `v34HighCarrier3429` (`--v34-hc3429`) and `v34PreEmphasis: false` (`--v34-emph off`), read back by replay.js.

---

## Session — Phase 4 against d-modem: 2 s of TRN, every rate in the MP, asymmetric rates

m58 1/11 (d-modem 4/5). An offline demodulator read d-modem's Phase 4 bit-exact from a synthmodem tap: ~2 s of 16-point TRN before MP (ours 512T = 0.15 s), then MP Type 1, asymmetric, every rate 2400–33 600 enabled (ours Type 0, symmetric, nothing under 19 200), TRN 1.1 dB above S.
- **Phase 4 TRN = `TRN_S` 2 s** (renegotiation, V.90's analogue lead and the Phase 3 tail keep 512T); `v34Phase4TrnS` / `--v34-p4-trn`; answer.js `traceV34()` logs far INFO1, our pre-emphasis, far MPs/E, our stages. Connect 1.85 s later (bm-v34 `LATER`/`AGAIN`). With 2 s TRN the receive error at 55 dB sat on `RX_UNSAT` (0.29), blocking a step-down already started; now whichever state came first decides.
- **Every rate in the MP:** ladder is all 34 Table 8 rates at 2400/3200/3429; frames ≤12 bits take §9.3.2's parse (as BinModem's frame.rs/data.rs). Encoder vector covers all 34; mean energies match BinModem to 0.02% (0.35% at 9600/3429, a ring-share weighting). bm-v34 [11].
- **Asymmetric rates** (bit 50), as BinModem's negotiate(): our receive field is what the receiver measured, the other the configured ceiling. bm-v34 [12]; four assertions moved from BinModem's `receive:` to `transmit:`.
- **Rejected:** BinModem's Phase 4 TRN rule (MP after 512T of the far TRN — the length that failed); ending TRN on the far MP (the Conexant sent early MPs rating us 4800). Plan m60-check.txt.

---

## Session — V.34 against d-modem, field by field: INFO1a's carrier and the far end's pre-emphasis

m57: d-modem 4/4, SynthLink V.34 2/16 at every level (0 to −9 dB) and sender, V.90 2/2. Every failure: the Conexant never read our MP, though it is on the wire with good CRCs. Comparing INFO fields with d-modem's:
- **INFO1a highCarrier at 3429 → 0.** Table 2 has one carrier there (1959 Hz); given 1, the Conexant's AT#UD reported an unknown carrier (FFFF, negotiation 0x0F; with 0: 0x7A7, 0x0C).
- **The far end's pre-emphasis, now applied** (mandatory on the transmitter asked, §5.4): ported from BinModem's qam.rs, `emphasisDb` + `emphasisFilter`, 31-tap FIR at 8 kHz, in-band power kept (3.84 dB tilt vs 3.85 for index 2), with INFO1c's power reduction. Answer modem uses INFO1c's block for its symbol rate, call modem INFO1a's. Armed at the next Phase 3 burst: switching on at INFO1 or at Phase 4 lost calls on bm-v34's tilted lines.
- **Left:** INFO0a capabilities (no 2743/2800/3000 front ends; no on-request power reduction); our INFO1a choices for the Conexant (d-modem asks pre-emphasis 6, max rate 9).

---

## Session — d-modem as the reference, and the variables left on trial

m56: V.34 0/4, V.90 3/3. The Conexant's AT#UD for failed calls matched good ones (−14 dBm, MSE 0x21, 28 800): it heard us but never decoded our MP. Against a d-modem tap and two slmodemd V.34 taps (tools/sip/rtptap2wav.js): round trip not it (d-modem 186 ms, slmodemd 1 351 samples, both longer); level ~6 dB lower than ours (−15.5 vs −10 dBm0); cadence — d-modem sends steady 20 ms packets, answer.js answered the ATA's 30 ms with 20 ms ones in an uneven rhythm. RtpThread then mirrored the gateway's packet size (`ptime: 'mirror'`) — **reversed by m62/m63** (steady 20 ms on the modem's thread). runtests.ps1 can run synthmodem (`synthmodem | | hold s | n`); `plans/extensive.txt` interleaves d-modem with SynthLink at four levels.

---

## Session — bounded work per block, and a sender that does not wait on the modem

First unattended run (runtests.ps1): V.34 6/6 on a quiet host, 1/5 on a busy one; V.90 3/3. Each failure followed a 45–63 ms host stall during our Phase 3, after which our echo's delay (= the ATA's playout) jumped 60–80 ms: the ATA had played filler into our training. d-modem never stalls the gateway (PJSIP's media clock).
- **Harness:** `tools/sip/lib/RtpThread.js` puts the socket and a `--tx-lead` (60 ms) send queue on a worker; output unchanged sample for sample; underruns counted; `--stall ms@secs` for tests (sip-loop-check: 45 ms absorbed, 150 ms reported). (Default later back to `--tx-lead 0`, m63.)
- **Modem:** new `block-budget-check.js` — no block longer than a block. Found V.32 109 ms, V.32bis 174 ms, V.34 27–33, V.90 34; now 8–15. Fixes: V.32/V.32bis S hunt to V.34's coarse-to-fine (257 → 50 positions, HUNT_TRIES 2 a block); their matched filter mixes down once on arrival (rxI/rxQ, values identical); V.34's PP solve a generator (`_p3SolveSteps`, P3_CATCHUP 192), counted in work so replays are host-independent; EchoCanceller `_inRing`, and its hot loops as ordinary methods (`_corrAt`, `_predict`) because V8 left generator loops unoptimised. Rejected: a warm-up at load (106 ms, no faster).
- **Open:** V.90 between SynthLinks with echo on the digital end (canceller finds no far echo); block-budget-check runs V.90 echo-free.

---

## Session — the seventh round: retrains recover; the stalls our own training made

m54: 5/8; both retrains recovered (m54's canceller fix). Our own computation stalled what we sent: canceller search (19 ms), its replays (32 ms) and the PP solve (54 ms) at fixed times; one 109 ms stall inside Phase 3 cost a call (the Conexant rated us 4 800 and never acked MP).
- **EchoCanceller** search and replays became jobs sliced per received sample (BUDGET 12 000 multiply-adds, ~6 ms a block; `busy`, `kept`, `trainedDb`); a quarter of that budget ran into the far training and cost bm-v34 a rung. **`_p3Solve`** builds rows once and slides RᴴR (gramNew/gramAdd/gramSolve): 54 → 27–36 ms. **answer.js replies first**, then takes the packet in ("tx first"; replay.js follows the order a call.log names).
- **cpCount** rejects an interval index past 5 (Table 14), as BinModem's `Cp::from_bits`.
- **tools/sip/runtests.ps1** created: PowerShell 5.1, per plan line a fresh answer.js --once, drives the COM-port modem (ATZ, ATX0, AT line, ATDT), /stats, echo, /flood checked, /bye, AT#UD, results.csv, zip.

---

## Session — the sixth round: V.34 at 31 200 with every encoder feature, and three bugs behind the failures

m53: **V.34 connected at 31 200, LAPM / V.44, our transmitter running the Conexant's Type 1 selections** (32 states, Θ, expanded shaping, precoder) — the BinModem port confirmed on a real receiver. V.90 at 49 333.
- **V.90 CP of eight constellations:** intervals 0..3 plus bit 128's codec constellations; `cpCount` reads the length from the fixed fields, `parseCP` splits them (`codecConstellations`). Vector `conexant-cp-8.json` (v90-phase4-check).
- **V.34 canceller search tied on PP's echo** (echo at 838 samples; PP repeats every 120, so 838 and 957 scored alike; one call in five chose wrong and cleared the taps): search now opens MAX_LAG (2048) into TRN, as V.90's `EC_SEARCH_AFTER`.
- **No canceller after a retrain:** `_ecTagged` latch not reset by `_beginRetrain`, and `_ecSpan` held across a block; both fixed, v34-retrain-check asserts retraining ends train again.
- **Open, never pinned:** some calls' Phase 3/4 training ended ~10× worse (0.0036–0.006 vs 0.00044) and data never held; rate, shaping, precoding, Θ, rotation and echo ruled out. Later rounds traced V.34 failures to host stalls and round trip.
- Replay is faithful only up to data entry (the canceller subtracts what replay sends, which differs after CONNECT).

---

## Session — V.34's transmitter as the far end selects it: MP Type 1, 32/64-state trellis, Θ, expanded shaping, precoding

The Conexant's Type 1 MP selects, for our transmitter, 32 states, Θ = 0.3125, expanded shaping and precoder taps from its equaliser (they change per call). In V.34 the receiver chooses and the transmitter complies. Ported from BinModem v34 (data.rs, trellis.rs, shell.rs) at 623f935: `TRELLIS_CODES` (Figures 10–12), §9.6.2's precoder in exact integers, §9.6.3.3's modulo carry, §9.7's Φ, `V34Coder(cfg, {code, nonlinear, precoding})` in Table 11's order, `expandedFraming`, `exactEnergies` (a sampled mean was off by 1e−5; the vectors caught it). `v34_encoder_features.rs` → `bm-v34-encoder-features.json`, 42 cases; v34-encoder-vector-check 76/76. V34Phase4 hunts Type 0 or 1 by bit 18 (Type 1 188 bits, CRC 171:186). `_acceptMP` records selections as this transmitter's (`_peerTx`; it had read them as a mismatch, `mpMismatch`); `_useRate('tx')` builds the coder at our data entry only (a rebuild would empty the precoder mid-data); power held via `powerScale`. BinModem's own MP always selects plain coding, so only a real modem exercises this.

---

## Session — the fifth round: V.90 trains, our own echo on its upstream, and V.34's MP Type 1

m51: ATA delay steady at 104.5 ms (round four's cause gone). **V.90 trained for the first time** (49 333 down, 21 600 up) but V.42 saw damaged frames: our own PCM echo, 22.5 dB under the upstream, uncancelled, because the upstream V.34 instance's canceller never saw the PCM V.90 generates itself. **Fix:** V90.generateAudio feeds every PCM sample to that canceller on the instance's own transmit clock; it trains on TRN1d and Jd (analogue modem silent, §9.3.2.4), holds when far power rises 12 dB over the echo (or at 4 s), far search from 2048 samples in. Replayed: 22 dB, Phase 4 error 0.011 → 0.0005, data decoded. One call's upstream left our lattice ~400 symbols after ADP for reasons not found (slip, precoder, dispersion, carrier step and canceller ruled out). **m52 live: V.90 at 49 333, LAPM / V.44, echo and flood clean.** V.34's "no MP" was the Conexant's MP Type 1 (188 bits), which our hunt did not take — ported next session.

---

## Session — the fourth round: V.32 and V.32bis confirmed; the gateway's clock is not ours to stall

m50: **V.32bis at 14 400, 12 000 and 7200, V.32 at 9600, all LAPM / V.44, clean.** Failures were all second calls into a long-running answer.js. Found by cross-correlating rx.wav with tx.wav (our echo's delay = the ATA's jitter buffer): ours grew from 104.5 ms to 215–265 ms after host stalls (slmodemd steady ~103 ms), and in V.34 by +100 ms where the canceller replayed 2 s eight times in one block (44–53 ms). **A buffer that grows has run dry: on the gateway's clock a host stall is a hole in the far modem's training.** The jump also moved our echo out of the canceller's far run, which then made things worse than none. Fixes: canceller replays only the latest 0.5 s (KEEP_MAX 4096); answer.js logs every packet over 20 ms (`host stall N ms`) and per-call timing, heap and call index. V.90: MP/MP′ capped at 24 repetitions (0.1 s) ran past the Conexant's CP; cap now also P4_MP_MAX_S = 8 s.

---

## Session — slmodemd's V.32bis, tapped: training length, a new burst's timing, and our own echo

slmodemd calls tapped through the same ATA (RTP_TAP_DIR patch, `tools/sip/rtptap2wav.js`); six of ours on m49.
- **Level was a wrong lead:** `--tx-gain dB` (diagnostic extra loss, in call.log) — V.32bis connected at −8, −4 and 0 dB.
- **V.32/V.32bis TRN was the minimum (1280T); slmodemd ~8000, the Conexant 4506.** Against 1280 the Conexant sometimes offered only 4800/7200 and never acked our R3. **Start-up TRN → §5.2.3's maximum 8192** (retrain keeps 1280: RETRAIN_PATIENCE/GATE_TIMEOUT); our start-up to ourselves 3.6 → 11 s. The canceller's 8192-sample transmit ring overflowed (0 dB, cleared): now 32768, keeping the latest 2 s. V.32 trellis 9600 stays off by default; `--v32-trellis` to try.
- **V.34:** after MD the re-hunted S is a new timing phase but the equaliser kept the old one (`_eqReset()` at the re-hunt, MD_REHUNT_EARLY); Phase 3 TRN 512T → 2000 ms (Conexant ~2.0 s, slmodemd ~2.4 s; ceiling §11.3.2.1.1's 2800 ms for J); answer the far retrain tone from Phase 3 on.
- **V.90:** our echo filled the analogue modem's §9.3.2.4 silence, so the absolute squelch (RX_LO) never saw a new burst; Phases 3–4 also end a burst at RX_LO_REL (0.15, ~16.5 dB under the burst's peak, held 0.5 s). The far retrain tone is watched from the end of Phase 2; a start-up retrain moves to a fresh instance.
- Timelines moved in v32-retrain-check, bm-v32 (LONG), bm-whole, bm-v34 (LATER), v34-retrain-check, dsptest2 budgets.

---

## Session — the second round of real-modem calls

Bell 103 connects with banner and `/stats`; V.90 negotiates as V.90; V.34 reads INFO1c first time; both stalled later. Five receive-side causes, none of which BinModem or our own far end ever produces:
- **INFO fill bits:** INFO sequences end on four fill bits the CRC does not cover, and the Conexant drops carrier on them; a frame whose CRC had passed was never parsed (V.90's INFO1a lost, Phase 3 ran on our default UINFO instead of its 78). The hunt judges a frame once its CRC is in.
- **INFOMARKS** keeps the tone's gate (it has no CRC); the lower INFO gate let probe leakage read as INFOMARKS (v34-retrain-check caught it).
- **A tolerant S̄:** the Conexant's S̄ arrived with a stray symbol; 11 of the 14 symbols straight after a confirmed S run now count (only there).
- **MD on receive (§10.1.3.5):** the Conexant declares MD 20 (700 ms), so its Phase 3 is S, S̄, MD, S, S̄, PP; PP is now looked for after the second S̄, and near MD's end the receiver drops its timing and re-hunts S (its transmitter resumes on another phase).
- **A duplicated INVITE** (same CSeq) is a retransmission, not a re-INVITE.
Measured: the Conexant's clock −22.4 ppm from the ATA's; its V.90 TRN ~2.3 s.

---

## Session — the first real-modem calls (Conexant through a Linksys SPA2102)

Every protocol against a USB Conexant V.92 modem through tools/sip: V.21, Bell 103, V.22, V.22bis (2400, LAPM / V.44) and V.23 clean; V.32, V.32bis, V.34, V.90 not. New `tools/sip/replay.js`: on the network clock transmit is a function of what was received, so replaying rx.wav through a fresh ModemDSP reproduces the call octet for octet (checked against tx.wav), and anything can be instrumented.
- **Bell 103:** a US caller hearing 2225 Hz first tries Bell 212A for 2 s; our energy-only carrier detect took it for carrier. Bell103.js got V21.js's far-end-idle rule, rejecting a tone midway between mark and space.
- **V.34 INFO1c missed:** this modem shapes its DPSK over the whole bit (flipped bits read ~0.13 of nominal). The INFO stream has its own gate just above silence, lets go after three bits of it, and runs 16 sampling phases. Not level (a level-relative rewrite was tried and reverted).
- **V.90 ran as V.34:** the real CM carries the V.90 availability tag as 1 1 1 0 (as BinModem does); V8.js used Table 2's 0 1 1 0, the parser closed a CM after four octets, and PSTN access went out as 0x0B not 0x0D. All three fixed; v8-check holds the real CM as a vector (its 0x0B assertion had been wrong).
- **V.32/V.32bis:** the modem heard our training poorly (rates offered 4800 / 7200, then never saw R3); not diagnosed then (→ 8192T TRN, slmodemd session).
- ATA: 30 ms packets; our own echo back at 104 ms, about −28 dB.

---

## Session — a SIP test tool for real modems (tools/sip)

To say every protocol is tested on a real modem before backporting, without SIP entering SynthLink: `tools/sip/` copies synthmodem's SIP layer (SipServer, SipParser, SipDialog, PublicHostResolver, logger) around our ModemDSP; dev only. Changed on the way: the re-INVITE 200's doubled To tag (the ATA's fax detector re-INVITEs on our 2100 Hz tone); `G711.js` takes the nearest codeword (synthmodem's encoder truncated, which moves V.90's codewords); `Rtp.js` has no playout timer — packets go to the modem as they arrive, a loss is silence of equal length, so the sample clock never slips, and ModemDSP's opt-in external clock sends one block per block received, as a modem on a digital network is clocked. `sip-loop-check` plays the ATA (PCMU/PCMA/telephone-event, a foreign payload type, a re-INVITE during the answer tone): nine protocols connect, echo and `/flood 1`; `auto` settles on V.90 56000 LAPM / V.44. V.29 not offered (a fax modulation).

---

## Session — 2-wire mode in the product (task 12)

A long session; each item below came out of the one before.
- **2-wire in ModemDSP.** `TwoWire.js` synthesises each end's echo from its own transmit. The pump's bursts let receive run ahead of transmit, so one canceller trained to 8 dB where 39 was right: receive sample n is now held until its transmit exists. Then the owner's rule moved it: a real modem cannot tell 2-wire from 4-wire, so **the canceller runs on every call** (`setEchoCanceller` for controls), the clock pairing became `ClockPair.js` on every call, and TwoWire is the line alone, applied at ModemDSP's edge. That exposed a wrong frame (receive 0 started late by the far audio in flight; near echo at lag 14 not 8), fixed by re-basing both directions to one origin. **This is CLAUDE.md rule 8.** V.22's carrier floor was −20 dBm0 (10 dB of loss stopped it): now −43.
- **Clean-link relaxations removed** (rule 8). Off, they exposed three defects: Bell 103 lost the far end's first bytes (circuit 109 now counts received samples from the far carrier, 500 ms); V.21 calling BinModem timed out under its 3.3 s answer tone (listen window now a calling modem's 12 s); V.22 on 2-wire read its own guard-tone echo as AA (anti-AA test dropped only after V.8). `CONTEND=1 bundle-smoke`.
- **V.42 / V.42bis / V.44:** BinModem's crates/ec ported whole with its unit tests (`ec-check`, 229, incl. a real V.42bis stream, two real XIDs, an Agere's ODP); `ErrorControl.js` runs it in the modem. Found: bmpeer's pump starved mid-frame at 14 400 (fed a block ahead now); a far end without V.42 lost its tail at the switch to start-stop (one deframer from detection on); V.22's answerer SB1 held 2 s "for safety" vs §6.3.1.2.2 c)'s 765 ms (fixed; BinModem connects 765 ms early, so bm-v22 gives it `--v42-late`). V.42 on V.90 routes each direction to its own pump. V.21/V.23/V.29 stay start-stop by decision.
- **V.21 lost a first keystroke one call in four** (an old bug): the FSK receiver timed all votes from a late-detected start edge; a DPLL on transitions inside the character fixed it. Only a real failing call's audio reproduces it → `fsk-timing-check` vector.
- **Status line:** V.42's stages named; Handshake no longer passes a protocol's early `data`; AT+ER / AT+DR. uitest compared FontFace.family with CSS quotes on this Chromium (harness fix).
- **Split-band under deep echo:** two BinModems fail at 25 dB under −12 dB echo, but ours failed with NO echo — level: V.22 floors were −37/−38 dBm0 vs §4.4's −43. Floors now each detector's own reading at −43, gate −43/−48, level detectors averaged over their window. To −41 dBm0 clean.
- **V.34 rate on a dispersive line:** the "BinModem gets 33 600" control ran both BinModems 13 dB hot; at equal SNR it takes 24 000 on 12/2. Our faults: equaliser ±4 too short for 2 ms (±6 now), the S hunt fell behind an early onset, the call modem lost its training measure before MP. Both roles now take BinModem's own rates (bm-v34 [8]). `tiltDb: 0` still applies the 150–3800 band; with no filter both take 33 600 and BinModem reads us at 53 dB.
- **V.34 retrain (§11.5):** bmpeer `--retrain-at` / `--renegotiate-at`. Fixes: circuit 104 clamped to marks over the far silence; tone-A watch threshold 0.3 (tone A is 1 dB under its 1800 Hz guard); retrain threshold 0.4 → 0.29 (a swamped slicer saturates at 1/3; a line at the rate bound reads 0.235).
- **§11.6 renegotiation:** S found inside data rewinds into a buffer held 56 symbols longer; our S continues the data burst (a fresh burst jumped carrier phase and symbol clock under BinModem's receiver); received data held 56 symbols (16 ms) before the UART and dropped on S. ~400 ms either way; steps down in place, full retrain only when swamped.
- **V.8's LAPM octet (0x2A)** in CM/JM, `declaredLapm()`; found a parser bug: BinModem stops CM after the sync to send CJ and we waited for a fourth byte (200 ms); a sync whose next octet cannot be a call function is dropped. V.34 now takes the line at CJ. V.22 at 25 dB: the caller now completes the CM octet before CJ (§8.2), and the answerer proceeds after 200 ms without CM (§8); "two identical" is any two received.
- **V.34 falling forward:** renegotiate up after 5 s of room, at least 10 s after the last change, never over a far end's own step down. **Start-up bounds** (§11.3.2 J, §11.4.2 S/MP/E, Phase 2's §11.2.2.1.5, .1.6, .2.4) now retrain as their clauses say, with a `stay` step result and one `ready`. V.32's §8 skipped: BinModem has none.
- **V.90 retrain:** Handshake swaps in a fresh instance and re-links V.42. Found both ends missing §5.4.5's two differential sign codings at Sr ≥ 1 (component comparison, `examples/v90_encoder_frames.rs`, committed vector) and Ed left in the look-ahead (flushed before B1d).
- **V.22 at 28–30 dB:** our caller came up with no error control because §7.4's "two identical JMs" compared bytes that stopped before BinModem's LAPM octet (fixed, `v8-check`; `bm-v22` [3]).
- **−42 dBm0:** BinModem's V.8 signals are 9 dB under its data, so SynthLink is the far end there. V.22bis S1 and V.22 SB1 floors −43 → −46, carrier gate holds §3.2's 40 ms OFF delay (`v22-level-check`).
- **V.90 renegotiation (§9.6),** in place (frames must stay in step): `setRenegInData`, `sendRenegV90`; fixes: the CP hunt re-read the start-up's CP′ (buffer dropped), V.34's `_beginReneg` overrode V.90's rate cap; MP′ waits for CP up to §9.6.1's 5 s (`v90-reneg-check`, `bm-v90` [4]).
- **V.90 route learning:** bmpeer `--rbs`, `--pad`, `--alaw`; ours lost the call on any of them over `tools/bridge/v90net.js`. Ported BinModem's `dil.rs` as `V90Dil.js` (lock = steadiest gain over two segments; chords in turn, three apart, so the DIL never climbs — v90-dil-level-check). bmpeer `--role answer` = BinModem's digital modem: ours connected at 56 000. Our digital modem sends A-law levels on an A-law network (46 666 vs 36 000 requantised).
- **First full browser test: V.34/V.90 pegged the CPU.** S̄'s hunt rebuilt polyphase taps per position (cached by fraction, `bankTaps`; coarse-to-fine, 50 positions); mean energy 90 ms per configuration per rung (`MEAN_E_TABLE`, v34-mean-energy-check); Viterbi allocated per symbol (typed arrays, 3.2×, decisions identical 79 840/79 840). Worst 500 ms bin 1023 → 88 ms (V.34), 956 → 62 ms (V.90).

---

## Session — one transmit level

Levels had drifted (V.32/V.32bis −7.6 dBm0, over the usual −9 ceiling; V.8 and FSK −13.3; ANSam −14.8; V.34 −13.8); PROTOCOLS.md had called V.32's −10.7 by leaving out µ-law's +3.17 dB. Requirement: the WebSocket should carry what a real line does. **`LineLevel.js` holds −10 dBm0**; every transmitter takes its gain from it (empirical gains rescaled by measurement); V.34's Phase 2 nominal and AGC target follow. V.22/V.22bis stays at −10.9 (synthmodem's, hardware-validated).
- bm-v90's "our MP asks for < 33 600 upstream" was a premise of the old −13.8 level, not a floor (at −10 BinModem trains to 33 600 and we read it exactly); it now asserts MP asks what our receiver measured; ≥ 26 400 stands.
- Knock-ons: `bmLevelDb` −11 → −13 everywhere (three bm-v32 SNRs restated, results identical); our CA at 96 T missed under the louder no-V.8 answer tone → 160 T (`AA_HEARD` 192); V.34's canceller trained only 23–27 dB with our echo as loud as the far end → replay the whole training segment 8× at its end (33–36 dB); V.32bis call-modem equaliser under-converged on 12 dB tilt → steps geared to measured error (training ×3, data ×4).
- Rejected: judging V.32's trellis 9600 on the uncoded grid (came up then retrained, since the retrain measure reads the dense points); reverted, left in HANDOFF.

---

## Session — whole calls, and a real line's levels

bmpeer `--v8` puts BinModem's V.8 before its V.32/V.34 pumps; `bm-whole` drives a whole ModemDSP against it (what web client and server run): V.32, V.32bis, V.34 connected first time, both roles, through ±100 ppm and tilt. Then levels: bmpeer emits BinModem at ~+3 dBm0, 13 dB above any modem; `bmOutDb` scales it alone. At −10 dBm0 and 20 dB of loss only V.22bis got through — every failure a fixed threshold set at our own level: ANSam (Goertzel > 0.03, ~−24 dBm0 → half the block RMS, above −47); V.21 carrier detect for CM/JM (−35 on the larger envelope → −46/−48 on their sum; decodes to −45); V.32/V.32bis squelch −29 → −43/−48 and S onset → half the received level; V.34 Phase 2 detectors fixed fractions → a front-end AGC through Phase 2 (bugs: frozen it returned raw input; it followed a signal into a gap — now adapts only within 6 dB of a recent peak). All connect at 20 dB each way (22 toward us), except V.34 toward BinModem (~17 dB is BinModem's own limit, bmbm). V.8 gives out ~26 dB toward us (BinModem's ANSam is 9 dB under its data).

---

## Session — the first rate from the line

R2/R3 take account of the line (§5.4): the receiver measures each equalised symbol's distance from its state through the far conditioning signal (on the answer side within a few % of the later data residual). Needed: read at each far rate sequence and freeze when this end first builds R2/R3 (`_selectedRate()`/`_rate()` filter alike, or E names a rate R3 did not); a margin (error under 0.85 of the rate's threshold — 0.537 vs 12 000's 0.593 came up and retrained); a trend (a still-falling error restricts nothing — on a 12 dB tilt 14 400 read as 9600). V.32bis at 42 dB now starts at 12 000, at 38 dB 7200, no retrain; V.32 stays 9600. Cost: 2-wire at 45 dB answering starts at 12 000 where 14 400 decoded. bm-v32's BinModem-retrains case became a noise burst on BinModem's side only (`worse.only`). 209/209.

---

## Session — retrain, both ways

§5.5 (V.32bis §7) both ways, both classes. `RetrainWatch` hears the far retrain signal (AC for the call modem, AA for the answer modem, >128 T) and re-enters the preface at §5.4's third paragraph; a retrain's AC runs 256 T (BinModem missed CA at 128); the UART stops once the cue has stood 16 T (it had leaked as a flood of byte 119). Our own retrain uses BinModem's unsatisfactory-reception measure (mean distance from the nearest point over a second; from the Viterbi path's guess a decodable 45 dB line read unsatisfactory); threshold 0.30 not BinModem's 0.25 (we read 0.26 on a line we decode; unreadable noise 0.37–0.44); it offers only rates the error allows. Under 15 dB noise: a retrain not back in data in 5 s is begun again; R1's sequences stopping ends its transmission (the carrier drop was hidden). bmpeer/`call()` gained `worse` and `--send-delay`. `v32-retrain-check` (no Rust), `bm-v32` 198/198.

---

## Session — V.32's other modes, and a false E

V.32 gained 4800 and §2.4.1.2's trellis 9600, which is V.32bis's 9600 throughout (Table 2/V.32 = Table 1/V.32bis, same encoder, Figure 3/V.32 = Figure 2-3/V.32bis), reusing those pieces and the Viterbi decoder; used only when both set Table 6's B8 (`setTrellis`, bmpeer `--v32-trellis`; BinModem's `agreed_coding`). At 35 dB the non-redundant mode garbles, trellis reads exactly. **False E:** at 36 dB a noise group passed E's sync cells and took our end into data alone; E is believed only after the exchange it ends (call modem heard R3, answer modem R2) and only naming R3's rate (V.32bis too).

---

## Session — V.32bis at every rate

Figures 2-2 (odd 8×8), 2-3 (32-cross), 2-4 (odd 4×4) read off the drawings by label position — the method first reproduced Figure 2-1 128/128 — and agree with BinModem's `trellis.rs` point for point (`v32bis-viterbi-check`); each scaled to Figure 2-1's mean energy. 4800 = Table 2 on Figure 2-5's four states. `V32bisViterbi` per rate; `setMaxRate()`; bmpeer `--max-rate`, bmbm `MAX_RATE`. BinModem calling at 7200 frames a junk 0xFF at its E-to-data change — its own receiver (does it against itself too). Older fault found: answering, 3–8 dB of loss failed (0 and 10 passed) because our CA came at exactly 64 T of AA and BinModem counts 64 T of our tones standing before believing a reversal → AA held 96 T (`AA_HEARD`, still within §5.4.2). bm-v32 161/161.

---

## Session — V.34 to 12 dB and 2 ms

At 12/2 neither S̄ detector fired: a shallow first change reset S's count (now survives up to three in-between values); at 10/1.5 S̄ confirmed by 4 of the next 6; the PP dip sat a dozen symbols off, so BinModem's wide search came across (raw correlation ±40, solve the best three). Every bridge line passes both roles: 28 800 flat, then 26 400 … 19 200 at 12/2. bm-v34 66/66.

---

## Session — V.34 solves its equaliser

bmbm: two BinModems take 33 600 on every line, so the line was fair. BinModem SOLVES its equaliser by least squares on PP (known from its first symbol) rather than adapting from identity; ported as `_p3Solve`. Then a chain of fixes: V.32's period test for S on a tilt; a raw S̄ detector from BinModem's hunt (+1 through both, a DIP across the change); A/B naming after the solve by re-resolving S̄'s direction against the new references (four parity schemes each broke a case); Phase 4 starts from the solved taps but trains as usual (the fine step cost two rungs); PP fit bound 0.04 → 0.01, rotation detector's position overrules the raw one; BinModem's second pass refits after measuring the carrier turn (−100 ppm: 1.5·10⁻³ → 1.1·10⁻⁴); among near-equal fits the most centred taps win; the timing loop's power average restarts after the output-domain change (it read 1600× low). bm-v34 62/62 ([8] 4/0.5 and 8/1). Solve 32 ms once a call. ±8 span tried and reverted (adaptation noise cost floors). 12/2 open then.

---

## Session — a dispersive line, and an equaliser for V.32

Bridge `lineFilter`: tilt across 300–3400 Hz and parabolic group delay to `edgeDelayMs`, frequency-sampled; `bridge-line-check` measures it back. Band 300–3400 hid V.34's S at 3429 baud (245 and 3673 Hz) → default 150–3800. At 4/0.5, 8/1, 12/2 our V.32/V.32bis garbled and V.34 never connected. **`SymbolEqualizer.js`** for V.32/V.32bis (complex, T/2, ±8): an S test a tilt cannot fool (two-symbol period, two states, mean beside half-difference; constant modulus fails); ideal targets (A by quarter turns, V.34's `_eqTarget`); training gate 0.5 (0.15 never started on 12 dB). Exact through 12/2 both roles. Found: a corrupted R3 group naming three rates read as E → `RateFramer` reads past an E naming several (`v32-startup-check`). bm-v32 109/109. V.34 on a dispersive line left open: its equaliser would not converge with either tracking loop running; holding the loops broke ±100 ppm (all reverted; solved next session).

---

## Session — V.32bis decodes its trellis

`V32bisViterbi` ported from BinModem's `v32/trellis.rs` `Decoder` (8 states, depth 24, all states equally likely at start); trellis table built from `convEncode` itself; Table 1's differential decode on decided Y1 Y2. `v32bis-viterbi-check`: at σ 0.30/0.35/0.40, 0.000/0.025/0.71% symbol errors vs the slicer's 5.5/13/23%; another 8-state code (T2/T3 feedback swapped) errs 37% — the negative control. Against BinModem, noise at 45 dB exact both ways, 4- and 2-wire (old file 97 of 101). Loops steer by the best path's guess (`tentative`).

---

## Session — an echo canceller

`EchoCanceller.js` from BinModem's `echo.rs` and V.32 start-up rules: NLMS on the passband, near run 64 taps, far run 64 placed by a search, adapts only while told, undone if training removed under 1 dB, step ¼. Classes tag their first training segment as queued (S/S̄ = 1, train = 2, train+search = 3). Found: the search must leave V.34's window time to converge, and replays the search buffer six times (25 ms reflection 29 → 40 dB); raw scoring placed a far run at PP's period on an echo-free line — it scores the near run's residual over TRN only; V.34's call-modem training under the far J left 9.6 dB (TRN only: 30); BinModem transmits 11 dB hotter so its own echo buried us (`bmLevelDb`); our V.32 opening read white noise as AA (0.55 vs a bar of 0.3; TONE_STAND 0.8, a tone reads 1.57); BinModem's own limits (misses our reversal under its echo or at 20 dB loss; its V.34 has no canceller). On the real-time pump V.34 went flaky because unpaired clocks let it take the far TRN (same scrambled sequence) for echo, so it was then OFF unless `setTwoWire(true)` — **reversed in the 2-wire session: ClockPair pairs the clocks and the canceller runs on every call.** `echo-check` 10/10, bm-v32 97/97, bm-v34 58/58 ([7] 0 and 25 ms).

---

## Session — a line model, and what it found first

The bridge got BinModem's test-line conditions (`Line`): loss each way, seeded xorshift noise at a voice-band level (`lineDirection` in peer.js); `bridge-line-check` 16/16 (loss 0.01 dB, noise 0.1 dB, resampler −75 dB at 3400 Hz). First bug: at 50 dB noise V.34 connected at 28 800 and both ends got garbage — `_acceptMP` read only the peer's field for the direction WE receive; with bit 50 clear one rate runs both ways, the lowest of FOUR maxima (bm-v34 [6]). Not fixed: at 40 dB noise V.34's carrier detect never drops (absolute RX_LO). With 2-wire echo V.32/V.32bis/V.34 fail as expected; V.21 answering garbles BinModem's receive (its own hot echo).

---

## Session — V.34 tracks a far clock

At ±100 ppm V.34 never reached data: 0.2 Hz of carrier offset turns Phase 3's points out of their regions in 0.6 s. A rotator plus Gardner (as V.32) connected but cost 0 ppm four rungs (Gardner learnt a drift that was not there). **Decided:** one phase loop — the rotator turns the equaliser's TARGETS back (else the faster coarse equaliser takes the rotation and the two counter-rotate), the data-mode gain follows level only, and the rotator's Phase 3 update is outside the equaliser's error gate; **Mueller–Müller timing** on the derotated output against the decision (Gardner is biased on V.34's narrow pulse; holding the equaliser's tap centroid ran away); the base steps in 1/256 sample (1/32 was 0.04 rad at the band edge, all of 33 600's ε budget). Every case 33 600 exact both ways at 0 and ±100 ppm (±200: one at 26 400); `bm-v34` [5] 48/48. Unexplained: a slow far clock costs ε (2·10⁻⁴ vs 5·10⁻⁵). V.90 at ±100 ppm stops in BinModem's analogue receiver (falls back to Phase 2 at DIL).

---

## Session — V.32 and V.32bis track a far clock

Bridge resamples each direction (`call({ ppm })`, windowed sinc, H 16). At ±100 ppm V.32/V.32bis garbled (V.22bis, spandsp, was clean). Added Gardner timing (no decisions, so start-up and data), a decision-directed phase loop on S's states in start-up, complex-gain LMS in data; each phase loop got a frequency integrator (first-order left a 0.024 rad standing lag); Gardner's proportional step 0.04 → 0.005 with an integrator carrying the drift (its pattern jitter cost 4 dB at 0 ppm). Two alignment bugs a resampler exposed: the call modem's reversal test could reset its own "tone held" precondition (latched, V32Preface.js); one corrupt rate group at a burst's end replaced twelve good ones (`RateFramer` now needs a group to repeat the one before, §5.3.1; E exempt; `v32-startup-check` lone-group case). Resampler lookahead primed for two minutes of drift. `bm-v32` 72/72.

---

## Session — Bell 103's stray byte was our own phase

BinModem calling, us answering Bell 103: one 0xFF before the text every run. Ours: `Handshake.generateAudio`'s ANS_SEND branch queued the protocol's training burst on selection mid-block, then filled the block with fresh audio from the same modulator, which played BEFORE the burst though made after — a 180° step at 2225 Hz each end, read as a start bit. The rest of the block now comes from the queue (`_drainQueueOrGenerate`): audio plays in the order generated. `bm-fsk` 22/22.

---

## Session — V.34 Viterbi

Asked our own encoder where the redundant bit lives: no 4D subset mask carries Y0, but the label pair does, (s0 ⊕ s1) & 1 = Y0 ⊕ V0 (equation 9-32's U0). `V34Viterbi`: group metrics once per 4D symbol, 40-symbol traceback; the equaliser and gain loops keep the hard slice (they need it at once). Zero errors to σ = 0.42 (hard slicer 3.3%): ~3.2 dB; rate bound σ² ≤ 0.25. V.90's upstream: 26 400 clean, 28 800 forced errs. `v34-viterbi-check`.

---

## Session — 2400's receive loss was its filter span

Measured live one variable at a time against BinModem at 2400 answering: base ε 9.5·10⁻⁴ (16 800); EQ_L 4 → 8 worse; RRC span 10 → 24 gave 1.2·10⁻⁴ and 19 200. The span was a relic (3200/3429 run 24/32). `bm-v34` §4 asserts each symbol rate reaches its ceiling both roles. (An offline fit attempt failed first: the capture's S reference was off.)

---

## Session — the symbol rate per call

V34.js's front end (~20 module bindings: SPS, carriers, RRC banks, rolloff, span, gains) is built once per rate, cached, and **installed by each instance at every public entry and after every emit** (JS runs one method at a time, so this is per call) — chosen over rewriting every reference. `_p2Settle` swaps to INFO1's choice before Phase 3; the configured rate is a ceiling in INFO0/INFO1c/INFO1a. Fixed: our INFO1a named the low 3200 carrier while we demodulated the high one; at 2400 the S hunt retried a rejected onset for ever (steps past now). `bm-v34` 36/36, all symbol rates both roles. phasetest flaked 1 in 3 on old code too (MP′ is 26–39 ms and a real-time poll can carry three blocks): it now also reads a lockstep pair at ten-sample steps; assertion unchanged.

---

## Session — the receiver picks the rate; V.90 two-way

Forcing V.90's upstream lower showed it was a rate question (26 400/24 000 clean, 28 800 erred), but V34Mapper had one rate at 3429. **Ladder:** `framingFor` derives b, K, M, q, SWP from the rules beside Tables 7–10, held against Table 10's printed rows; `meanEnergy` computed, not measured (the measured 725 was 0.4% low); constant-b check uses §8.2's bP = N (3429 is 24000/7 rounded). Rate per instance and per direction; MP built from the receiver's measured cap and latched; agreed rate = highest rung in both MPs. **Rule:** training ends at a fine step (0.005) and ε is measured there (the coarse step's adaptation noise would cost two rungs); σ² = ε·meanE ≤ 2/16 predicts what forcing showed. Own bug caught by a descending sweep in one process: `dataCfg` cached a scale tied to module state (a 24 000 call transmitted 2 dB hot) — caches hold only rate-intrinsic values, and instances capture line gains at construction. `bm-v90` 13/13 (upstream 24 000), `bm-v34` 32/32. bmpeer reports BinModem's V.34 `diag`; `examples/v34_bm_selfloop.rs` separates "disagrees with us" from "with itself".

---

## Session — V.34 equaliser; V.90 into data mode

The "30 dB SNR" was a misreading: BinModem's data sat nowhere near the lattice (0.667 = uniform over a cell), but on Phase 4's TRN least squares went 0.091 → 0.0022 at 17 taps — BinModem's pulse shaping is not our RRC. **V34.js got a 17-tap T/2 NLMS equaliser** (identity start, trains on cleanly classified Phase 3/4 symbols, decision-directed in data): BinModem → SynthLink 33 600 exact both roles; frozen, garbage. **V.90, four faults:** our Jd enabled one rung (§9.3.1.5: every rung up to ours); the CP hunt rejected CPt before it fully arrived (`findSequence` predicate may say "not yet"); CPt's rate is (drn + 8)·8000/6, not CP's +20 (both our ends agreed; `trainingConfig` K 6–24); Sr = 0 signs are differential (§5.4.5.1; both our ends agreed). `bm-v90` 11/11, BinModem receives our downstream exactly. Upstream not yet decoding: equaliser now trains toward IDEAL points (it had chased S's ISI-moved second point), floor is µ-law noise (0.013 rms) — needed a per-direction rate (next session).

---

## Session — V.32 and V.32bis, both roles

Against BinModem both stopped in §5.4: its answer modem waited in AC for an AA we never sent — the opening had been left out as "echo-canceller only", but the far state machine waits for it. **`V32Preface.js`** (both classes, both roles): tone watches at 600/1800/3000/2100 Hz (20-sample moving average whose nulls every 400 Hz remove the other lines), reversals timed from zero crossings, turnarounds 64 T on the burst grid, NT/MT measured, S hunt scans forward. Then four loopback-invisible faults: ready and data wait 128 T after the FAR end's E (§5.4.1), UART held until then; **V.32bis's convolutional encoder was invented** ("a genuine 8-state FSM", which any FSM is; our slicer read it perfectly, BinModem's Viterbi saw a flood) — now Figure 1's, ported from `trellis.rs`; V.32bis transmitted 6 dB under V.32; the reply detector is armed from when our turn is GENERATED plus an 8 T guard (a window on either sample clock deadlocked dsptest2 — the pump lets the clocks wander ±48 T). bmpeer V.32 `diag`. `bm-v32` 48/48; old classes fail 42/48. Harness race: `call({ sendDelay })` for bm-fsk's V.21 case.

---

## Session — Bell 103 and V.21, both roles

bmpeer `bell103` and `v21` on BinModem's own modems. "Never connects" was the harness: Handshake ends FSK training on a setTimeout that lockstep outran → `call({ realtime: true })`. Real fault: BinModem's V.21 answerer replays V.25 after V.8, and our caller read 2100 Hz through its space filter as carrier, came up 3 s early and typed into the tone. `V21.farEndIdle` (mark over space and 2100 Hz for 200 ms, BinModem's MARK_HELD) gates both Handshake paths. `wholeModem()` had loaded `vendor/config`, not what ships (`vendor/synthlink-config`). `bm-fsk` 22/22; every low-speed protocol but V.23 has met BinModem.

---

## Session — V.22, both roles

The `V22` class (1200) as caller ran the answerer's flow; §6.3.1.2.1's calling modem written. As answerer it dropped received bytes until its own DATA phase (SB1 stretched to 2000 ms) — held now; the spandsp demodulator's last 1200 stage decoded nothing (decodes through the UART now). **BinModem's first deviation:** at 1200 it connects after 270 ms of scrambled ones, skipping §6.3.1.2.1 d)/§6.3.1.2.2 c)'s 765 ms; read in its source first ("second reading, not an authority"); `bm-v22` delays BinModem's text (`--send-delay`). 22/22.

---

## Session — V.22bis as the caller, against a real-hardware-proven answerer

The calling half of V.22bis had never existed (synthmodem only answers; originate fell through to the answer flow with a "caller-lead" stand-in). Our V.8 as caller agreed with BinModem first time. Fixed: §6.3.1.1.1's procedure written (silent, 155 ms of the answerer's unscrambled ones detected at 2250 Hz, 456 ms, S1, scrambled ones at 1200, 2400 600 ms after circuit 112); the demodulator had "trained" on the 3.3 s answer tone and declared 1200 early — restarts at the pause; BinModem answers S1 on recognition, so our caller listens from the start of its own S1. As answerer we dropped BinModem's first four characters (held until DATA). `bm-v22` 2400 both ways; old V22.js fails 5/12. Connect 3.6 → 3.80 s.

---

## Session — V.34 to a real-hardware-proven peer, and what was in the way

**Seven shared mistakes, all invisible to loopback:** (1) V.90's scramblers swapped (§5.3: digital modem GPC; §6.5: analogue GPA; `V34.setScramblers()` names polynomials now); (2) V.34's call modem began Phase 3 on S̄, not "after receiving J" (§11.3.1.1.3); (3) Phase 3/4 tails ran on counts (J ×4, MP to 48, MP′ twice) — J ends on the far Phase 4 S→S̄; (4) the answer modem had no Phase 4 S/S̄ and sent J′ (the call modem's); (5) data began with an invented preamble and `DLE 'D'` after an 80 ms gap — a real V.34 goes E → B1 → data in one transmission; (6) no superframe sync (Table 12, eq. 9-32); (7) Figure 9's Im = +1 row had two labels swapped, found by diffing our encoder against BinModem's (`V34Mapper` asserts the structure at load). Built a 16-point Phase 4 TRN/MP/E keyed to the far J (BinModem's J asks for it). BinModem connects 33 600 both ways and receives us exactly; our receiver could not yet decode it (pulse shape, no equaliser). Two wrong assertions corrected out loud (rule 1): v34-phase4-signal-check held the answer modem to the call modem's sequence and MP′ to a count. V.90: upstream E detector arms on CP′; `_huntCP` runs past our Phase 4.

---

## Session — BinModem as the real far end

**The project's first far end that is not ours.** BinModem (CasualArclamp/BinModem, forked at synexo/BinModem), GPL-3.0 Rust, built from the same Recommendations, V.34/V.90 analogue/V.32bis proven on real hardware — it replaced 2WIRE.md's plan of an invented phone line. A scratch bridge (20 ms lockstep over a pipe) found three defects in an afternoon (call modem's Phase 3 gate; Phase 4 tail counts; V.90's swapped scramblers). Made permanent, development only: `tools/bridge/` (`bmpeer` pinned by commit, `peer.js`, `call.js`), `bm-v34.js`/`bm-v90.js` asserting floors, each first run against a SILENT stub (BinModem never leaves INFO0), SKIP without Rust. V.32 not asserted until §5.4's opening exists. **Decided:** shipped code stays pure JavaScript (the backport path), so BinModem is never a run-time dependency, WASM included; Viterbi is not a prerequisite for V.32 (§1 e): every 9600 modem must interwork non-redundantly). PROTOIMPROVE.md rewritten around the real-modem goal.

---

## Session — a full emulation reset between calls

Hang-up reset only PETSCII and ATASCII: the Terminal's SGR state, scroll region, autowrap, insert mode, cursor state, the ANSI parser (a call dropped inside `ESC[M` fed the next call's bytes into a music string) and queued music all survived; `petscii.reset()` wrote fg 15 into the Terminal for the next ANSI board. **`resetEmulation()`**: every dialect, then the Terminal (`resetAttributes()`, which `reset()` now calls), then the active font's start state — at dial, hang-up and carrier (an ANSI user font dialling a PETSCII board had left fg 7). The live picker is deliberately untouched.

---

## Session — the splash gate, mobile scroll, and IPv4

- **Splash gate** was one promise per panel with six scattered settle calls, and what's-new was left out (not the owner's decision). Now one rule read off the markup: every box carries `aria-modal="true"`, `anyDialogOpen()` is a selector, a MutationObserver watches for the last one closing; ANY dialog holds the rain (owner's call). Whether a box is *coming* is async, so a greeting that decides to open registers its promise in `greetings`; `maybeAutoConnect()` reports via a `finally`.
- **Mobile scrollback** proportional: 7.5 px a line with the remainder carried (was 15 px and the remainder thrown away); scrolling cancels the hold-to-zoom timer. The remainder's sign was wrong (`dy = _touchY − clientY`, so consuming travel subtracts) — only a multi-step touchmove test could see it.
- **IPv4 preferred:** Node passes the resolver's order through (`verbatim` since v17), so dual-stack boards resolved to an often-dead AAAA. `lookupWithDeadline()` takes `{ all: true }` and the first A, else any; it is the one resolver for both the dial and the address shown, so they agree. `dnstest` asserts the PICK against a stub, incl. the empty answer.

---

## Session — the font picker and the board's own state

Picking between PETSCII 40 and 80 mid-call reset the dialect (colour, reverse, shift set) via `setMode()`, while 40 → ANSI → 40 reset nothing. **`changeMode()`** is the mid-call door (picker only, once `altFontApplied`; `applyFont(font, { live })`, `pickAltFont()`); `setMode()` keeps the reset for carrier and hang-up. Colour is translated through the CONTROL BYTE (byte 28 is red on both machines: index 2 under `COLOUR_C40`, 4 under `COLOUR_C80`), round-trip exact. Cells on screen are left as raw bytes and re-read under the new machine (remapping would make the round trip lossy). Two re-flow behaviours measured and kept with the owner's agreement (40 → 80 leaves rows blank rather than back-filling; first round trip consumes a trailing blank) — `Terminal.reflow()` step 4's rule. uitest now asserts text AFTER a pick, mutation-tested against `live: false`.

---

## Session — high-traffic mode

The audio is the payload, so the only CPU saving is not running a server modem. A mid-call cutover was designed and rejected (two-phase drain, refuse during transfers, same saving). **Owner's call:** a simulated caller is a MODEM caller (sits through tone, digits, ring, handshake), so not under bypass's gates; announced steps with floors, the board dialled on the last, also protects boards with a keypress timer. Floors from `connect-timing` (handshakes 1.5 s V.29 to 8.3 s V.90): 1 s flat plus 0.8/1.2/1.2 for dial audio. Client runs a real modem pair in the tab. Bugs: named keys must go as TEXT through the encoder; `/status.json` answered "are we simulating" not "would your dial be" (caught only in deployment; uitest stubs it).

---

## Session — ATASCII 40, a security notice, an underline cursor

SyncTERM's Atari font is indexed by the raw byte, 0x80-0xFF the inverse half; its ESC mode draws a screen code (ESC+'A' draws '!') — owner kept CTerm's behaviour. font-atascii (archived copy) pixel-identical for 127 cells; the 0x14 disc and the inverse half are minted. 25 rows and petscii40's cell, by choice. NE BBS's ATASCII tail is the fixture. Bug: named keys as text (`\x9B` left as `?`). "BBS connections are unencrypted." notice ("passwords" dropped from the wording); underline cursor for every font; an unasked narrow-gap fallback removed.

---

## Session — PETSCII 80, and board fonts as defaults

80x25 at 4:3 wants a 2.4 cell = the C128 VDC's 640x200 on 4:3, which keeps BESCII's two-pixel stems; re-minted (X 1.25, Y 2.25), 20x48 the smallest grid with no misreads. `COLOUR_C80` had no source: a Wrong Number IV capture decoded to its screenshot 1998/2000 cells (rest cursor and smoothing) confirmed it and the CGA levels; palette in IBM order. `petsciiColours` was declared and unread; `applyFont()` passes it. **Board fonts became defaults:** a lock became a picker, the switch moved from dial to carrier (width still rides the dial), a CP437 id defaults a dual-mode board to ANSI; no screen clear on switch, by choice. Long-press for every board deferred.

---

## Session — YMODEM-G on a real board, sync without popups, small UI

`?xferdebug=1` settled each live failure: the board's sender numbers its first data block 2; its receiver answers block 0 with `G` alone; it never ACKs the batch-ending empty block 0 (our sender hung at 100%, swallowing "UPLOAD COMPLETE"). Each capture a fixture, each fix mutation-checked; a mid-file restart guess was wrong but kept (legal, cheap). Not Synchronet (which numbers from 1). `Xfer.TailDrain` frames the drained tail (`looksLikeText()` passes an `.ANS` file), taking `owed()` bytes first. **Drive popups:** GIS's token client always uses a popup, so silent sign-in at load was always blocked; token in THIS TAB's sessionStorage until expiry (a reload inside the hour asks Google nothing), silent requests wait for the first click or key, an expired token renews inside the favourite change that needs it; `privacy.html` says so; `gdrivetest` 34. A refresh token was rejected (needs a server secret and per-visitor tokens). uitest `boot()` gained `clientId`/`session`. UI: "Sync w/ Google" as text (the G mark's rules); ♥⋮; upload polling toast; `0x0C` clears and homes (FF-CLEAR-FIX.md, no longer in the tree); sysop "Last 10 sessions" ring filled at `teardown()`; `public/terms.html`.

---

## Session — file transfer, and optional Drive sync

- **`public/xfer.js`:** X/XMODEM-1K/Y/YMODEM-G/ZMODEM as pure state machines (classic script with a `module.exports` tail so `xfertest` requires the served file). One class for X/Y (YMODEM = XMODEM-1K + block 0 + terminator; G = YMODEM minus ACKs), so the CRC is transcribed once; ZMODEM streaming, windowed. Wired at `feedTerminal()` (diverts while an engine runs) and `modemWrite()`'s Uint8Array branch (the string branch would re-encode blocks for PETSCII); flow control `xferReady()` = `dsp.txPending` vs ten seconds of carrier (`setModemWindow()`'s arithmetic), `ws.bufferedAmount` in bypass. Harness/lrzsz found: a lock-step sender re-sending its outstanding block on every `pump()`; XMODEM receiver offering checksum before CRC (`crcMode` from `batch`). Sniffer observes only (`**\x18B00` opens ZMODEM; C/NAK/G pre-selects). Buttons read `favBtn.hidden`, not `carrier`.
- **`escapeIAC()`:** outbound `0xFF` was never escaped, so binary blocks reached boards as telnet commands; applied at new `toBBSPayload()`, never `filter.onSend`; escaped at ingress in bypass so the cap counts wire bytes; directtest's mock BBS learned `IAC IAC`.
- **`public/gdrive.js`:** GIS *token* model (the code model needs a backend secret), one JSON in `appDataFolder`, scope `drive.appdata` (NON-SENSITIVE: no app verification), script fetched on first press. `mergePrefs()` pure, three-way against `syncedKeys`; a missing base degrades to additive-only. Rejected: always-additive (deletes never propagate) and remote-authoritative after a union (loses offline adds). `GOOGLE-SYNC-SETUP.txt` for the operator.
- **YMODEM-G live:** the receiver re-offered `G` every 3 s until a full block 0 parsed; a board's preamble outlasts that, so a second `G` hit a running sender (→ resent block 0, CANs, operator abort). The offer stops on a block's FIRST byte; G ACKs EOT; a repeated block 0 is tolerated; an ended transfer's tail is drained, not drawn. `?xferdebug=1` added.
- **`public/privacy.html`** standalone (about.html is a fragment with no `<head>`, unusable as the consent-screen URL); it also covers the server logs' IP addresses.

---

## Session — receive de-jitter

`public/rxjitter.js` `RxJitter` (classic script, also `require`d by server.js): holds `depthBlocks` × 160-sample frames, releases on a 5 ms clock against `t0 + k·20 ms`; never drops or synthesises (TCP: a late frame is coming) — on underrun it stalls and refills to depth; excess above depth + 3 drained; catch-up capped at 3 frames a tick; releases only whole due frames. `RX_JITTER_BLOCKS` = 3 (60 ms) in main.js and server.js independently; 0 = passthrough. Must be at steady depth before §11.2.1.2.4's round-trip measurement. `deliverRx()` lifted out of `sock.onmessage`; the scope is fed there so it matches the demodulator. `rxjittertest` 47 assertions, mutation-tested six ways.

---

## Session — a second greeting, for the visitors the first no longer greets

`public/whatsnew.html` fragment in the welcome panel's shell (`#whatsnewmodal`), one Continue, no opt-out. The edition is `whatsnew-version: <n>` in the content file (stored as `whatsnewSeen`): bump to show once; deliberately not config. Shown only to visitors the welcome panel no longer greets (`welcomeOpened` set where that panel DECIDES); a shared `?connect=` outranks both. `(what's new?)` link in about.html via delegated `data-whatsnew`, closing about first. Harnesses seed `whatsnewSeen`; a return visit is tested as a second context (boot's init script rewrites prefs on navigation). Known: a visitor who never opted out of welcome records no `whatsnewSeen`, so sees the current edition once on opting out.

---

## Session — the sysop re-auth was the in-flight refusal, not the memo length

The operator re-authenticated several times a day. Not the memo (`MEMO_MS`, an scrypt cache; expiry re-hashes silently): while one verification was in flight, a second request was refused WITHOUT hashing, even with the same correct credential, and a 401 to a request carrying credentials makes a browser re-prompt (5 s poll + two tabs collide every expiry). Same-credential requests now join the verification in flight (`_waiting`); only a DIFFERENT one is refused. `sysopSessionHours` (default 168; absent = default, as every `sysop*` key must be for upgrades); the memo key includes `sysopPasswordHash`, so a password change strands every entry. **Today's counters survive a restart** as a mirror, not a store: one JSON (debounced 10 s, temp-then-rename), adopted at listen only if stamped today; `writeSummary()` empties it; unique IPs stored as addresses (a restored count would double-count). Lives in the LOG dir, not `cache/` (harnesses boot the real server.js and isolate via `dir`; `cache/` would have overwritten live counters). An assertion that could not fail (read after `close()` flushed) was rewritten to read before. sysoptest 61, logtest 121.

---

## Session — PETSCII 40 moves to the NTSC pixel, and the reference grid was wrong

The shipped 1.2 assumed the C64's 320x200 FILLS a 4:3 display (Topaz's 2.4 route); the NTSC pixel is 0.75 wide → cell 4/3, and SyncTERM measures this face at 1.330. **There is no correct value, only which machine** (PAL ~0.9365 a third answer); Topaz left untouched. At 4/3 the grid is exact on both axes: 24x32 (1.2 would have needed `cellW` a multiple of 8 and 5, 40x48, past the `cellW <= 32` limit). The "bad font" was a bad reference: `petscii-derive`'s REF was 80x96 (a 1.2 cell), so every candidate misread ~6.4% — a flat column with no winner is the tell; at 96x128 24x32 is 0.000%. Re-minted exactly from the 1.2 asset (every coordinate a whole multiple of the source pixel across all 151 glyphs; `besciisubset.py`'s `SOURCES` table asserts it), so `lsb` and `xMin` move together. Five petsciitest assertions moved to the new literal values, not loosened.

---

## Session — the modem path had no backpressure, and a board took the server down

Production crash on a Bell 103 call: `RangeError: Invalid array length` in `Bell103Modulator.write`. `FskModulator._bits` holds one element per BIT, unbounded; `transportWrite` fed the board's bytes straight to `dsp.write()` (the pacer exists only in direct mode); V8 refuses past 112,813,858 elements (~11.28 MB of payload), and the synchronous throw in the socket handler reached `uncaughtException`, killing every call. throttle.js's premise "the modem path is paced by physics" holds for what leaves the DSP, not what enters it. **Rejected:** a rate cap (128 kbps is 426× Bell 103; even a carrier-rate pacer leaks with ten-bit framing). **Decided: depth MEASURED, not predicted** — `txPending` on every protocol (payload bytes; Handshake delegates, ModemDSP surfaces); server.js pauses the board's socket at ten seconds of carrier, resumes at five (`modemFlow()`); each class divides by its own framing (10 FSK, **11** V.22/V.22bis, 1 byte-queue); V.90 mirrors `write()`'s role split (the analogue modem queues in its V.34 instance). Peak queue 262 800 → 1 610 B; 300 bps exactly. `txflowtest.js` (51, not a round trip, mutation-tested six ways). Not fixed: anything throwing below `transportWrite` still reaches `uncaughtException`.

---

## Session — the DIL's character, a stereo bus, the handshake in the status line, and Bell 103 leaving V.8

- **DIL:** the level fix (REFc anchored, not tracking the chord; Ucode order no longer level-ascending) took 58.1 dB of sweep to 4.2 dB. The owner listened: still wrong. Spectral flatness 0.037 vs the reference's 0.369 — a DIL segment is periodic at lcm(L_SP, L_TP) = 77 (a 104 Hz whistle). Now 127- and 125-bit m-sequences from two different primitive degree-7 polynomials → 0.549. Equal periods (127/127) stay periodic (0.28); 63 breaks the six-symbol frame walk (gcd 3). Compare each side's DIL/data ratio (1.13 both), not raw flatness. U_INFO stays 111 (the only legal value keeping TRN1d and Sd inside the DIL band; the earlier advice to lower it was backwards).
- **Stereo bus:** two directions panned apart, constant GAIN (gL + gR = 1) so the sum equals the old mono ring to the sample. Harness doubles: bustest's stubs kept only the left channel (looked like the pump dropping 14 dB); `_makeSink` was never exercised (now a ramp/negative-ramp at 48 kHz).
- **Status line:** a POLL after `generateAudio` returns, not a hook in the step lists, because Phase 2 timing is load-sensitive (v34-phase2-recovery 8/8). Fixed: V.34 reported its Phase 3 head as `j` (queue depth tells it apart); V.32/V.32bis reported `R2` through TRN; `data` decided from `txMode` flapped on V.90 — data mode is the handshake's call. The harness caught 2 of 4 mutations its header claimed; strengthened to match its claim.
- **Bell 103 leaves V.8:** Table 2/V.8 has no Bell 103 bit, so every call ran a negotiation designed to fail (~2.8 s, ends desynced — the long-red dsptest2 case). V.29's bypass shape (both roles straight in: 0.70/0.70 s), not the forced path (0.70 vs 6.83 s). The owner said too fast and supplied a capture: 2.51 s answer tone, carrier as it ends, 1.00 s of mark before data — ours 3.52 vs 3.50 s (`trainingDurationMs.Bell103` had been 0, falsy, falling to 600 ms). That window exposed `Handshake` forwarding `data` during training (two 0xFF before the session): gated on DATA. The capture is now `bell103capturetest`: with mark/space swapped the loopback still passes, only the capture fails.

---

## Session — Phase 4 onto real signalling, a CPU cliff at the end of the handshake, and a real modem to compare against

- **V.90 Phase 4 carriage:** the first build sent MP/MP′/Ed as a sign on U_INFO (inferred from §8.6.4's NOTE); §8.6.3/§8.6.5 say MP uses TRN2d's constellation, which goes through §5.4's encoder on CPt's set — both ends now build a training encoder from CPt. **Read the clause, not the note about the clause.** (The converted Recommendation WAS in `tools/datasource/`; a truncated listing had said otherwise.) `mpLength` fills to one data frame of that constellation's D; the exchange gates on the peer's sequences (§9.4.1.4/§9.4.2.4). Fixes: a lone MP′ is eaten by the descrambler after non-differential TRN (send ≥2); Ed's last frames sat in the shaper's look-ahead (test bits AND symbols; CPt passes lₐ = 0); the analogue Phase 4 groups were swallowed by the Phase 3 branch; Ed was "found" in MP's sixteen reserved zeroes (read whole sequences from a boundary).
- **CPU cliff:** `_huntMP` rescanned with an allocating CRC at every 17-ones sync, and TRN2d descrambles to ones: 2.8 M parses, 2.4 s of CPU in one 500 ms bin. `BitFrame` `crcOf()` checks in place, `findSequence()` hunts with a forward cursor and rejects on the start bit after the sync: connect CPU 3.00 → 0.66 s. Cursor invariant: subtract `p3.trimmed` (only ever rises). `_symBank` reuses arrays; `probePeak` lazy and table-driven (module load 56 → 34 ms, bit-identical).
- **A real V.90 call** (`Conexant-HCF-smooth-crescendo.wav`, one direction per channel) confirmed the Phase 2 role mirror (answering modem sends tone B) and matched our ANSam (15.00 Hz AM, 450 ms reversals) and L1 (180 ms). **Our DIL swept 58 dB over 3 s; theirs is flat** — legal under §8.4.1 but wrong-sounding (fixed next session). Left as findings: they send silence through DIL where we send SCR (§9.3.2.9 allows either; our stated reason was transport-specific); their Phase-4-to-data step is §8.5.1's 3 dB, ours ~0; a 12 dB swell at their Phase 4 end unidentified.

---

## Session — §11.2.2's recovery actions, V.90's Phase 2, and a CRC that was upside down

- **Building the harness was the diagnosis.** A V.34 connect failed ~1 in 10 under `bundle-smoke`; a looped real-time harness went 20/20 because by the second call in one process V8 has optimised the receiver. A cold child per call reproduced it (4 in 24) — and is what a visitor gets (`v34-phase2-recovery`). Cause: a lost INFO0a left the call modem in §11.2.1.1.3's unbounded Tone B wait. Fix is the clause: §11.2.2.1.1/§11.2.2.2.1 repeat INFO0 until bit 28 stops it. Wiring that exposed: INFO's own 180° modulation counted as reversals (gate on flip DENSITY; `P2_REV_CONFIRM` cannot rise past §11.2's 10 ms); L2 allowance at the clause's 500 ms MAXIMUM fires the peer's 600 ms bound (take 200 ms); a sticky repeat counter lapping every 83 ms (consume the request); a `goto` by `name` where two steps share "B" (ids; throw on unresolved).
- **V.90's Phase 2 is not a second procedure:** §9.2 is §11.2 with the modems renamed, §8.2 defines signals by reference to V.34 — so `setPhase2Profile` on the existing machine, `V90Phase2.js` holding only Tables 7 and 10 (Tables 8/9 verified to be Tables 14/15/V.34). The DIGITAL modem plays V.34's CALL-modem part. A step advancing on a few ms of tone between INFO repetitions sent a reversal into a recovering peer: "Tone B detected" ≠ "carrier present" (`toneSeen()`).
- **Figure 14/V.34 transcribes after all** (`pf21`: stages, blocks of five, seven, four; info bit at stage 0; feedback into 15, 10, 3 = `0x8408`): the CRC register had been MSB-first for three cycles on the strength of "would not transcribe". Both ends shared it, so nothing could fail. The check simulates the figure cell by cell with the wrong orientation as a negative control.
- **CP/MP onto real Phase 4 signalling:** stage A only (blocks, round-trip verified, wired to nothing); mutation-tested (Ed earned its own assertion: the one not of scrambled ones).
- Three comments citing repo documents rewritten (rule 6). `git diff`/`git status` were run once, against rule 0; nothing altered.

---

## Session — V.34's symbol rate was out of tolerance, and that is what made the receiver exact

Reported: intermittent V.34 failures and distortion in a browser. Measured: V.34 originate 33–35 ms CPU per 500 ms, blocks of 21 ms vs a 20 ms budget (RTF 0.093 vs V.32bis 0.020). `_sym` called `_bb(n)` and `rrc(t)` per tap — ~1 M transcendentals/s; caching the carrier per sample (`rxI`/`rxQ`, bit-identical) halved it. V.34 requires no particular pulse (only §5.4.1's spectrum templates, ±1 dB). **§5.2 read literally: S = (a/c)·2400 ± 0.01% with printed values rounded; 3429 is 10/7 → 24000/7 = 3428.5714, so the shipped 3429 was +125 ppm, out of tolerance;** carrier (d/e)·S = 96000/49 = 1959.1837. Fourth round-trip-invisible constant (after Figure 2-1, Figure 5, V.32's Tables 1 and 3). Exact rates made SPS exactly 7/3 and carrier 12/49: a 49-entry carrier table indexed `(12n) mod 49` (no phase drift) and a 3-phase polyphase matched-filter bank (7-phase on TX); the interpolated table was deleted. Also INFO0/INFO1c declared the LOW 3200 carrier while `RF` sent the high (both derive from `RF` now). Growable `Float64Array`s; forward-only onset EWMA; `V90Mapper.ShaperFilter.clone` explicit. Result: 33–35 → 8–9 ms per 500 ms, RTF 0.032 (V.90 answer 0.049 → 0.023). **Rejected:** coarse-to-fine for the 256-offset timing search (~21 ms once): may pick a different peak on a real line; that area wants tracking (later added). Still open then: bundle-smoke failed ~1 in 10 on old code too — load → a Phase 2 bound expires → no recovery actions → desync (next: item 0, recovery actions).

---

## Session — the start-ups become procedures

- **V.32/V.32bis start-ups per §5.4:** every step gated on a detected signal (S-run detector, differential rate-signal demodulator, §5.3.1's two-identical rule). **A B C D are not the corners:** Figure 1/V.32 circles Q3Q4 = 01 → (−3,−1), (1,−3), (3,1), (−1,3), mean energy 10 = the whole constellation's (corners would be 2.5 dB hot); rotational closure does not decide it (three of four candidate sets are closed). V.32 (1988) is a page SCAN: figures have no text layer — read the page's `<img>` data URI, cross-check against Table 3.
- **V.32's data path disagreed with Tables 1 and 3** (a plain mod-4 add where Table 1's quadrant change is +90°, 0°, +180°, +270° for 00, 01, 10, 11 — 12/16 rows wrong; `BASE` with Q3/Q4 transposed — 8/16), round-tripping for years. Third such case. Forward and inverse maps are now one stated pair; `v32-map-check` is deliberately not a round trip.
- **V.34 Phase 2 detectors, five bugs invisible to synchronous tests:** the INFO demodulator's one-bit windows free-ran from the receiver's sample zero, failing 1 in 3 real-time runs → four interleaved sampling phases (sync + CRC pick); DPSK rotation belongs in the carrier phase (an output-time π step read as a reversal); the phase reference must not carry from INFO into the next tone (§11.2.1.1.2); the 150 Hz presence window is nulled by the reversal it qualifies (several quiet windows required); a step-list deadlock broken by §11.2.1.1.5's 500 ms receive bound. `_p2Sample` summed 21 cosines per sample → a 160-sample exact table (three 150 Hz periods), bit-identical. Phase 2 runs on one sample clock (`_p2Point`). Blanket 3 s bound → §11.2.2's per-step bounds (2000 ms, 900 ms + RTD, 700 ms + RTD; none for the first reversal), fired ones listed in `phase2TimedOut`.
- The connect-baseline table's "real hardware" column ("recollection, not transcription") was removed; the replacement is the Recommendation's own derived minimum.

---

## Session — Phase 3 becomes a conversation

- **V.34 Phase 3 for real** (item 1; serves V.34 and V.90's analogue modem — V.32/V.32bis have no PP or MD). `ORIG_LEAD` (0.60 s of originate silence, no spec basis) was covering a real skew: V.8 hands the originate side its protocol when its queue drains, the answer side only after demodulating CJ. §11.3.1.1.1's detector now absorbs it (fires at 0.140 s), §11.3.2.1.1 the fallback deadline. V.34 3.0 → 2.5 s: the 250 ms AA train had stood in for six signals. **Averted false lock:** `_process`'s preamble predicate (two |dφ| > 2.0 then three < 0.6) matches random TRN ~1 in 1000 positions (~40% per TRN); `rxPhase` guards it — found by reasoning about TRN's distribution, not a test.
- **Ja needed a Phase 3 receiver** (lock timing on S, classify against point 0's rotations, count S/S̄ runs, differential decode): the descriptor carries N, SP, TP, the eight Hc, REFc and 32 training Ucodes. **The reflection:** S does not say which of its two points is which; the two hypotheses differ by `label = 3 − true`, a REFLECTION that negates every In (a rotation would be harmless). §10.1.3.7's "S̄ shall begin with point 0 rotated by 180 degrees" resolves it (`_resolveP3Parity`); descriptor then 0/512 bits wrong.
- **Silence is a sample count:** waiting for CP with zeros walks the downstream off Sd's six-symbol frame phase; the `dil` stage sends another segment until termination and `_enterData()` both hold at a boundary (§8.4.1 repeats until terminated). Three S-to-S̄ transitions in §9.3.2 (`setPhase3SbarTarget(3)`, `_dilTerminated`; the NOTE under §9.3.1.6). Bugs: `_p3Next`'s cursor not cleared before a stage advance (an infinite loop in `generateAudio` that looks like the WS hang); `_installPhase3Tail()` must run at the END of V90's constructor. V.90 6.6 → 6.4 s (answer side 3.70 → 7.32 s: it waits for signals now).

---

## Session — V.90 grows a Phase 3, and the off-hook gap was never playing

- **Off-hook gap:** `V8_NEGOTIATE` drained queued silence, found no non-zero sample (exact zeros) and discarded it, so `answerToneDelayMs` never played. Ask whether the QUEUE is empty, and hand a part-drained block's remainder on (as `ANS_SEND` did).
- **V.8 categories for a V.90 dial (§9.1.1):** both tags declared and unused. Table 2/V.8 read positionally gives availability `0 1 1 0`, not the `0 0 1 1` this repo and synthmodem carried; Table 5 prints `1 1 1 0` (T.66's) and was taken as the misprint. **Overturned by the first real-modem calls: the real CM and BinModem both use `1 1 1 0`.** Rules: §6.3 needs the V.34 bit with any V.90 bit; §7.4 puts the V.90 category in JM only if CM had it — CONDITIONED, not intersected (the ends declare opposite halves).
- **V.90 Phase 3 (§9.3.1, prose over Figure 5):** Ja; Sd 384T, S̄d 48T; TRN1d ≥ 2040T; Jd repeated, J′d, DIL. `V90Phase3.js` holds Tables 12 and 13; Table 12's fields shift with α = ⌈L_SP/16⌉×17 and β (`v90-phase3-check` at three lengths incl. 128/128/255); the N training Ucodes are IN the descriptor (188+β on). DIL N = 32, Hc 127 (768 symbols, 3.07 s); L_SP 11 and L_TP 7 coprime with six (later replaced by m-sequences). U_INFO 111 → Sd's W = 127 derived, not hardcoded. Sd's gate moved CP → Ja (phase order), which crashed on `coder.reset()` before CP built the coder (moved to `_enterData()`). `SD_ZERO_TOL` covers Ucodes 0–22, exactly DIL's range, so the Sd discriminator is consulted only to find where Sd ends.
- **`tools/connect-timing.js`** (sample-counted, RMS per direction in 100 ms bins) independently reproduced the answer side's 1.0 s hole and `ORIG_LEAD`. V.90 connect 3.2 → 6.6 s; dsptest2 `BUDGET` V90: 20.

---

## Session — the heart opens the panel, and bypass is rate-capped

- **The heart** replaced the "BBS" label during a call, so the directory and guide search were unreachable mid-call; it now opens the panel (favouriting one press away; fill still hints it). Random is withdrawn mid-call (it dials; the destination is locked), keyed on `favBtn.hidden`. uitest §10's "click stores a favourite" asserted the replaced behaviour and was rewritten to the same intent (the DIALLED board is kept); §12b new.
- **Bypass had no speed at all.** `lib/throttle.js`: token bucket + queue, `directMaxBitsPerSecond` default 128000 (twice V.90's 56 000), one pacer per direction. Never drops (a drop presents as telnet corruption); pauses the SOURCE past the high-water mark (`sock.pause()` / `ws.pause()`), resumes at half; banks only 0.125 s of burst. Both directions capped. Silent, like the dial interval (a report calibrates an abuser). `throttletest` on its own clock; `directtest` §4c the wiring (its mod-256 payload hit the telnet filter's IAC: mod 251).

---

## Session — the repo is GPL-3.0, and a fourth spandsp port

LGPL-3.0 was never available: spandsp's headers lock to LGPL-2.1 with no "or later", and LGPL-2.1 cannot upgrade to LGPLv3 (GPLv3 §7 only adds permissions to your own material); LGPL-2.1 §3 does allow conversion to GPL v2 or later → **GPL-3.0-or-later**. `LICENSE`, PROVENANCE and the files had disagreed; now one. **`FskCommon.js`'s `CoherentFskDemodulator` is a port of spandsp's `fsk.c`** (V.23 uses it both rates) and had been credited as native; header scoped to it. GPL-3.0 does NOT make linmodem (GPL-2.0-only) usable. New `NOTICE` (replacing a pointer to synthmodem's `COPYING`) and `public/fonts/LICENSE` (CC BY-SA 4.0 and ISC in full, plus the ShareAlike grant for four adapted fonts). SPDX headers on the four spandsp ports, four synthdoor files and `fonts/vga-9x14.js` (stays CC BY-SA); `V22.js` not (measurement only). Bundle rebuilt (headers reach the browser).

---

## Session — V.34's Figure 5 constellation, and a config step that was never written down

**The quarter superconstellation was the wrong point SET** (second time, after Figure 2-1/V.32bis): taken as the first quadrant of the odd grid; Figure 5's axes are ticked every 4 on both (−43 … +45), so the quarter is the Re ≡ Im ≡ 1 (mod 4) sublattice across all four quadrants — zero points shared. 90° rotation cycles the four residue classes, so `invRot` is a lookup with no boundary cases. Mean energy barely moved (same lattice density), so nothing else noticed: invisible while both ends agree. `v34-map-check` had ASSERTED the bug (`firstQuad`): deleted, replaced by the mod-4 check, all 23 rows / 416 labels in order and starting column, and load-time assertions in `makeConfig` (rotations disjoint totalling L, `invRot`, §9.2 ring order; the generator refuses a search box that does not strictly contain its points). **Method correction:** in pdf2htmlEX output, negative `margin-left` spans move the pen BACKWARDS, so accumulate the pen (widths, negative margins, advances, × `.m0`'s 0.375 scale, + the div's `x`) for reading order; a half-pitch column error put 15 of 23 rows at the wrong offset with every label right. **Config:** `config/` ships only `*.example`; `logtest` with nothing to restore left `config/logging.json` pointing at its `/tmp` dir for every later suite → CLAUDE.md's copy-the-examples step 1 (setup is not editing). Whole suite green in this environment for the first time.

---

## Session — a shorter speed menu, a rearranged README, and the embed dialogue on a phone

V.29 and V.34's 28800/31200 left the `<select>`; 33600 became `value="V34"`; no code removed (the sub-rates are backlog material). `MS_COMMANDS` must track the menu BOTH ways: a resolved `AT+MS=` assigns the `<select>`, so a row without an option blanks it (`AT+MS=V29` now ERROR). `DEFAULT_SPEED` `'V34'` (embeds say `speed=v34`); `<proto>-<rate>` still parsed and built. urltest/sharelinktest/embedtest updated to the new intent. README reordered: Description → Run → Using it → Configuration → Protocols → Provenance → docs; mouse path and typed AT line documented. **Embed dialogue on a phone:** not overflowing — the selects were truncating at 141 px; `Speed` and `On load` span the row, on-load options shortened (values unchanged: `embedConnectValue`'s contract); `min-width:0` moved to the LABEL (the grid item; Chromium shrinks anyway, Safari does not). Explanatory paragraphs moved to README.

---

## Session — the keyboard's phantom long press, and the splash waits for either box

Cap/symbol, Ctrl, Shft latched on a single tap (phone, embedded). **Attempt one failed:** a Set of pressed pointer ids cleared from release events — built from the very events not arriving; one missed release poisoned every later tap. **Fix:** pointer capture on the keyboard ROOT `kbdEl` (touch captured implicitly to the button, which `render()` destroyed in the same handler), `hasPointerCapture()` as LIVE state at `LOCK_MS`, and a capture-phase `pointerdown` on the root ends the previous hold first; other ids' releases ignored. Confirmed by hand; `kbdmodtest` 240. **Splash** also waits on the Connect prompt (`dialSettled`), settled right after `shared` is parsed, not in `maybeAutoConnect` (which waits on `/bbs.json`). **The splash stopped playing for returning visitors:** `max-age=604800, immutable` with no validator, and Safari's `bytes=0-1` probe stored a two-byte 206 as the whole file, unrevalidatable — header removed (CDN's job); byte ranges stay (Safari won't play without).

---

## Session — a pre-roll splash, and keeping the script out of it

`public/splash/` covers the seconds before the app exists (behind Cloudflare the HTML lands before bundle, fonts and `/bbs.json`): video on the lowest layer from first paint, fade once the terminal has drawn, fonts settled and the welcome panel closed. `z-index: 0` with a transparent body (−1 paints behind an opaque body; canvas colour from `html`; top-level blocks `z-index: 1`). Bugs: `transitionend` BUBBLES — the fade ran 338 ms not 3 s, woken by the video's own fade (check `e.target`); the reveal depended on a once-only `playing` listener a busy main thread could miss → **script-free reveal:** CSS animation over the `poster` (frame 1, inlined data URI) with `autoplay`; verified with scripting disabled. Only the fade-out is JS (`hold()` called synchronously on arrival cancels the blind fallbacks). `.mp4`/`.webm` MIME and byte ranges (Safari); the immutable cache header was later removed (above). `splashFadeSeconds` in config/site.json, read back from computed style. `sitetest`'s product-name rule is structural: "SynthLink" inside a link to the project's repository is attribution and survives a rebrand; anywhere else it fails.

---

## Session — what may be dialled, and configuration that refuses to be wrong

A review pass (instructed through a temporary document, since deleted). **Two policies in different places:** `lib/netguard.js`'s ADDRESS policy (destination must resolve public) is a constant with no config key — a setting gets turned on once and outlives its reason; only `--allow-private-ips` widens it. The PORT policy is entirely config/site.json's `blockedPorts` (ranges like `"1-22"`), with no list in code — a hidden default made the file look unset. The name is resolved once and the socket opens to that address. **Strict config:** both files refuse anything missing, unparseable, unknown or mistyped, and server.js exits before listening. The old lenient loader discarded a whole file on a stray comma and ran on defaults, kept `"no"` as truthy, ignored typo'd keys — each leaving the operator believing their file was in force. No cosmetic exemption. Cost: renames need a `MOVED` entry. **Failure sounds:** dial tone from Connect (was silent through lookup and socket open), then reorder / `BUSY` / silence, identical for every cause on purpose; `resolveTimeoutMs` < the browser's deadline < `DIALTONE_S` < `BUS_LEN`. **Bus:** with nothing writing, the ring replayed its last lap every `BUS_LEN` — `_pump()` now calls `_reserve(end)` before reading (`bustest`). **Dial what is on screen:** `connect()` reconciles to the visible control first (`commitHostPort()`, `commitBBSSelection()`); re-picking a `<select>`'s current option fires no `change`; assert on the dial message (Playwright's `selectOption()` fires `change` where browsers do not).

---

## Session — embedding, which turned out to be a wrapper

`<synthlink-terminal>` (`public/embed.js`) + an embed view in the share panel; no server change (no framing header; `parseShareParams` already took `connect=auto`). `buildEmbedURL` beside `buildShareURL` rather than changing the function `sharelinktest`'s 79 assertions cover (share: prompt or nothing; embed: auto, prompt or none). The wizard's speed menu is cloned from the header's minus `direct` (bypass is one dial server-wide, silently delayed). Harness lessons: extract a function by growing the slice until the parser accepts it; strip comments before asserting absences; `embedhosttest` asserts destination AND speed (a mis-escaped `&` drops everything after the host). **Decisions:** no `frame-ancestors` allowlist (lever belongs in config if ever); embedded dials count in public `bbsstats`; attributes are the whole API (no methods, events, `postMessage`). **Defaults revised:** `height="600"` let the keyboard scroll the frame (`@media (max-height: 600px)` deliberately scrolls short viewports, and a frame is the viewport) → `90%` × `90vh` centred: width % always resolves; height % does not (an `auto` parent collapses it to 150 px), `vh` does. Default `connect="1"` (a prompt; no socket nobody asked for; the press starts audio). **Module tag:** a `type="module"` script is always fetched in CORS mode, so it failed on every real page while a same-origin harness passed — `embed.js` is a CLASSIC script (`document.currentScript`, no `import`/`export`/`import.meta`, asserted); `embedhosttest` serves two origins (`embedder.test`, `bbsdial.test`). Bug: attribute values are copied verbatim, so `connect="prompt"` was falsy — names mapped in `embedConnectValue`; `none` is the attribute's absence.

---

## Session — the mouse, and a keystroke nobody could type

Most of the machinery was already ported and orphaned (`getSelectionText()`, `getURLAt()`, the renderer's selection overlay; synthdoor's `app.js` listeners never came across). Added `renderer.cellAt()`, the inverse of the overlay's edge-table branch (the only pixel → cell mapping). synthdoor's `_isLoneAlphaNum` (→ `menuKeyAt`) catches `[L]ogin`, `(A)bort`, `1. New game`, `Q.uit`; ASCII-only, so Topaz classifies identically. Changed: clicks read `getDisplayCells()` and senders `snapToLive()` first; a menu key sends the RAW cell byte (`charCodeAt & 0xff` truncated above 0x7F); copy decodes through the active font's charset (`getSelectionText()` takes `charsetOf(activeFont).chars`; omitted, CP437 byte for byte); Enter only on BLANK cells (a near miss must not choose for the user). **Paste box:** `navigator.clipboard.readText()` is effectively Chromium-only and Ctrl+V is 0x16 to BBS editors, so right-click opens a panel with a real `<textarea>`; offline it feeds `atInput()`; nothing stripped; shows the send's cost on a carrier. **Bug it exposed:** the window keydown handler (`if (nav || carrier || cmd)`) let a live carrier claim every keystroke on the page (the manual host:port field too) → `isTextEntry()`, NOT `isFormField()` (which counts a BUTTON, focused after any toolbar press). Harness fixes: a phone with scrollback off has zoom on, which legitimately claims a press; the paste test passed with no carrier → `boot()`'s `answerConnected`; clear the screen (`ESC[2J ESC[H`) before clicking at a row.

---

## Session — Amiga boards, and what a byte means

**Blank terminal after Android backgrounding:** the visible canvas AND the glyph atlas (also a canvas) came back present, sized and transparent; invalidating the cell cache redrew from an empty atlas (the cursor, a `fillRect`, still moved). `restore()` records one opaque pixel per sheet at build and reads it back to tell a live sheet from an emptied one (`renderer.restore()`), rebuilding the base sheet from data in hand — never the network — and dropping only the tinted sheets actually lost; `atlastest` keeps the old behaviour as negative control (HANDOFF had predicted "a lost atlas would present identically"). **Amiga boards:** a raw capture of aBSiNTHE showed eleven high bytes coherent as Latin-1 shading (1 929 macrons, 214 middle dots, 48 not signs), not CP437; the first guess (7-bit art) came from a standalone `.ans` and was wrong. `terminal.js` stores bytes raw and decodes only at the atlas's `fillText`, so an encoding is a table: a charset descriptor, `font.charset || CP437`. A throwaway characterization snapshot (72 values incl. atlas pixel hashes at three sizes) held the CP437 path to zero movement throughout, then was deleted (a golden of internals becomes a change detector people regenerate). Findings: the face identified by diffing SyncTERM's `allfonts.c` bitmaps (184/190 = `Topaz Plus (Amiga)`, the modified 2+, matching the art's SAUCE; `( ) < >` decide it); aspect 2.4 (the file's square pixels gave 1.600; SyncTERM screenshot pitch ~2.44; both hardware routes 2.4), corrected by Y-scale (safe: `hmtx` is X-only); U+00AD SOFT HYPHEN draws nothing in any shaper, so `latin1.js` maps 0xAD to U+2010. `cellW` ≤ 32 (`glyphRowBits` 32-bit shifts), so Topaz ships 15x36 (0.12% vs SyncTERM), not the exact 40x96.

---

## Session — the local audio bus

The scope read an AnalyserNode, which advances only while its AudioContext runs; `connect=auto` dials with no gesture, so the scope stayed flat; call-progress tones were OscillatorNodes (heard, never seen). Now everything is PCM at `SR` in one ring with three readers (scope, spectrum, speaker); tones are rendered; the read position runs off the wall clock (`bustest` covers it in Node). **Sink:** scheduled buffer sources were the Chrome crackle (boundary slips, re-anchoring); an AudioWorklet fixed desktop and silenced every phone (secure-context only; `ctx.audioWorklet` undefined on plain http, no throw); a ScriptProcessor is one continuous stream on any origin, reports depth every buffer. Rules: nothing written at or below the post frontier (a late writer drops frames for listening only — the demodulator is on the other side); nothing handed to a non-running context.

---

## Session — telnet-bypass gates, an append-only guide, connect=auto

- **Bypass gates** (the modem paces itself; bypass opens a socket instantly): listed boards only (`describeDest()`'s `tier`), and one dial per 10 s — first per client, **then global** (addresses are cheap to vary; a second visitor may wait; the modem path is never limited). A silent DELAY, reserved on arrival (hanging up early still waits).
- **Guide cache is a record:** editions merged, departures kept, `added` written once (the guide has no first-listed date). Identity = name + host:port (`entryKey`; `csvToEntries` keeps same-address listings apart; a renamed board appears beside its old entry). Sort (alphanumeric, most dialed, newly added; persists; second key always alphabetical; only the guide tier moves — Favorites and Featured are in a chosen order; labels `[Sorting by …]` / `[Sort by …]` under `↗ Open telnetbbsguide.com`) as three acting `<select>` options (no header room, `fitBar()`); `isSentinel()` so `@sort-new` never reaches `#host`.
- **`connect=auto` mutes that call** (no gesture → suspended context, the handshake would play later over the session); the stored preference is untouched. Internal flag `connectAuto` renamed `dialOnLoad` (it read like a URL key); urltest asserts `?connectAuto`, `?connectAuto=1`, `?connect=automatic` do nothing.
- **Mobile backgrounding ends a modem call — built a message, reverted, not pursued.** `ModemDSP._txTick()` is a 5 ms interval against `Date.now()`, throttled in the background; iOS suspends the AudioContext (WebKit 237878; `navigator.audioSession` no help, 261554). Telnet bypass SURVIVES (no DSP; in README). A stall watchdog (>2.5 s gap) fired on desktop for unrelated reasons and never on real Android: **a watchdog cannot tell a frozen page from a busy one.** Rejected: a server-side session hold with reattach (identity, security, caps, logging), and moving the DSP to an AudioWorklet (useless on iOS). The `repaintAll` listeners are a different fix and stay.
- Alt+C / Alt+X gated on `dialing` (one toggling button). Keyboard `⇧#` → `↑@#`, a `goto` key kind (registered in `kbdmodtest`'s skip list). `trustedProxies` takes CIDR (Cloudflare publishes ranges), per family, compiled per `loadConfig()`; a list where nothing parses trusts NOBODY; still attribution only.

---

## Session — Chrome glyph rendering: two bugs, one shared shape

Both invisible to every harness: headless Chromium rasterizes canvas in software (clamps `drawImage` to its source rect, rasterizes these faces to clean 0/255), so a purpose-built probe reported CLEAN against its own magnified strip (deleted). Solved by measuring the user's screenshots and asking WHICH glyphs. **Hairline** at the right edge of wide cells only: a wide cell blits `padW`, ending exactly on the atlas cell boundary; capping non-`STRETCH_X` glyphs at `inkW` removes it. **Closed gaps** in `E G M N W w` and the double-line box set — every one built around a one-design-pixel gap, across both rendering paths, so the cause had to be shared: more ink from this rasterizer, amplified by `deriveOutlineBitmap()`'s 50% threshold. A faithful rasterization has no intermediate values at all (29 377 pixels at 0, 9 535 at 255), so `DERIVE_THRESHOLD` = 192. Two shipped-and-reverted wrong theories (a transparent atlas gutter; `textRendering: 'geometricPrecision'`). Rejected: rendering from the derived bitmap (reintroduces uneven stems). The two fixes are independent.

---

## Session — protocol authenticity backlog (PROTOIMPROVE items 1, 2, 6)

Retrieval rule found: prose clauses and gridded tables transcribe literally; figures returned `CANNOT READ TABLE` (Figure 14 — later shown transcribable — Figure 2-1/V.32bis, Figure 5/V.34), so items 3 and 4 were left rather than inferred. **CRC coverage:** §10.1.2.3.2 excludes frame sync, start and fill bits; `crc16()` swept start bits in (all zero, so nothing failed) → `crcCoverage()`. `v90-phase4-check`'s "every single-bit corruption caught" over start bits was the wrong assertion (the spec says a start-bit flip must NOT change the CRC) — replaced by an exhaustive information-bit sweep plus the opposite assertion. **V.34's MP is load-bearing:** Table 20 Type 0 at literal bit positions replaced the invented `DLE 'R' hi lo`; data gated on MP → MP′ (bit 33) exchange; `MP_MAX_REPEATS` degrades a lost frame to data entry, never a hang; a peer asking for a trellis, Θ or shaping we did not run is recorded. **Table 10:** the configs' (K, M, L) match its Minimum shaping columns, so MP's shaping bit is genuinely 0; `makeConfig` throws on drift. `BitFrame.js` holds the shared helpers (V90Phase4 re-exports). At the time Bell 103's dsptest2 and 6/70 `attest` (`ATDT RANDOM`) were red on pristine HEAD — **later found to be a broken harness and a deleted feature respectively (CLAUDE.md rules 2 and 3).**

---

## Session — six UI/server fixes

1. **Hang-up during the dial did not stop it:** ~3 s of dial audio is scheduled in ONE call, so stopping means silencing nodes (`tones._live`, `stopAll()`; `monitor.playing` for carrier buffers); and a `callGen` counter, bumped on every Connect and teardown and captured by everything `connect()` schedules, guards the dial promise, socket handlers and `startModem` — which also fixed an unreported bug (an old socket's async `onclose` running `cleanup()` over a new call; the socket is held in a local `sock`).
2. **Zoom could never fire on desktop** (only `touchstart` opened it): a press path that is a LIST (`terminalPressActions`, later home to select/copy and URL clicks); touch keeps its own arbitration.
3. **The header grew a row on an unlisted board:** `fitBar()` measured `#controls` at its max-content, which a short host:port field drops below the real space; measures at `controlsAvail()` (bar width less gap and the scope's `min-width`), with the cap UNROUNDED (a floored cap re-wraps).
4. **`ATDT RANDOM`**: the parser returns `{k:'dial', random:true}` and stays pure; `drawRandomBBS()` shared with the dropdown's Random, via `applyDialDest()`; echo kept (it names the drawn address). (A later refactor deleted it unasked — CLAUDE.md rule 2.)
5. **Desktop scroll rail** drawn off the ring (a canvas has no overflowing element), updated from scroll, `feedTerminal`, `termEcho`; `term.scrollbackOffset` counts back from live.
6. **`idleDisconnectMinutes` and `scrollbackLines`** in config/site.json: idle measured on PAYLOAD either way (the carrier never idles), armed at link-up, fractions allowed (`idletest.js` runs in seconds); scrollback via a `{{SCROLLBACK}}` meta tag read before the startup echo. Both have a meaningful 0: never `||`.

---

## Session — the re-flow's other half: where the page starts

The join was right but the page's ORIGIN was wrong. (1) The screen took the stream's tail (`split = out.length - rows`), so a page shorter than the screen borrowed history and sat against the bottom → each line carries a `live` flag through the join. (2) That exposed the reverse: an 80-column page doubles at 40 and spills its top into the ring, and the wide pass rebuilt from its middle → `_reflowPushed` records how many rows a reflow spilled, and the next reads exactly those back as screen rows; voided by `_doScrollUp`, `_doScrollDown`, `eraseDisplay(2)`, `reset()` (an echoed keystroke does not void it). The narrow pass has nowhere but the ring for the overflow; the terminal must remember it was a spill. `reflowtest` cases added.

---

## Session — the 40 ⇄ 80 re-flow was really broken

Switching back to 80 columns stranded the right half of lines at column 0 — the same defect blamed for several sessions on the cursor blink. `reflow()` inferred continuation ("a row that filled its width") from rows it had already TRIMMED, so a wrap landing in a run of spaces looked like a line end — the common case for column-aligned BBS art. **Fix: record it.** `Terminal._wrapped[]` set in `putChar` when the eager wrap fires; moved by `_doScrollUp`, `_doScrollDown`, `insertLines`, `deleteLines`; cleared by `eraseLine(0|2)`/`eraseDisplay(0|2)`; scrollback rows carry a `wrapped` property. **A wrapped row is never trimmed** (its blanks are interior alignment). Re-wrap sets flags on rows it creates (idempotent); rebuilt scrollback rows padded to full width. **The flake was the harness:** blink-intersection samples driven from Node serialised ~455 000-entry arrays per shot across CDP, stretching 350 ms gaps to 600–700 ms so all three samples could land in on-windows — now sampled inside one `page.evaluate` on the page's clock, returning `{lit, hash, px}`. Also: `document.fonts.ready` can resolve before an async `FontFace` joins the set — poll for the family.

---

## Session — mobile full width, and the weight the outline lost

**1. Mobile 80-column width 1–2 CSS px short:** the number that shortened the width was the HEIGHT. `fitTerminal()` floored an aspect-derived `h` and handed it to `layout()`, which derives height itself (FONTS.md §2.1's `pitchX = min(availW / C, (availH / R) / cellRatio)`), so the floored height won (1170 → 1168 device px at 390@3). Pass the true available height; and `canvas.style.width = Math.floor(w)` replaced by exact `cssPx()` (a fractional CSS width resolves to whole physical pixels, confirmed on a device). uitest §11 asserts full width to ONE DEVICE pixel at three viewports incl. fractional dprs, all fonts (pre-fix: 17 failures); `scaletest` extracts `cssPx` and `hybridFit` from main.js by name. **2. "The outline font reads thinner":** size is an illusion (`outlineMetrics()` maps the advance exactly onto `inkW`). Weight: the BITMAP was too bold (`buildMask(8, 14)` duplicated six of eight columns: stems 2 device px in six positions; +4.4% ink at `inkW` 14), and sRGB compositing under-renders partial coverage (42% of ink pixels partial). **Ink gamma** on the atlas ALPHA (monotonic, endpoints pinned, cannot dilate; pass 1's 0/255 glyphs untouched). 1.45 (mass parity) and 1.8 read as nothing; **2.2, the sRGB exponent, confirmed on a device** and is the last value with a derivation (`ttftest` bounds it). At `inkW` 24 (exact 3×) the curve is inert and the replication excess 0.3% — both vanish together, so the mechanism is right. Scoped to `astpx8x19` (Flexi's grey is real shape; the 9x14 is a wider cell). Kept: `imageSmoothingEnabled = true` in `buildOutlineFontSheet()` is a documented no-op; aliased text is possible via the threshold but unwanted (FONTS.md §5.3, §9).

---

## Session — the shades, a TTF 9x14, and two docs folded into one

**Shade gutters:** only nine-wide fonts, only `0xB0`-`0xB2`: IBM 9-dot text mode duplicates column 8 into the ninth dot only for `0xC0`-`0xDF`, so the shades have a blank ninth column — authentic, also in `vga-9x14.js`'s ROM (▒ column counts `7,…,7,0`). `boxsheet.js` had exempted shades "by eye only" — and the eye looked at the eight-wide AST. **Filling column 9 is not the fix:** ROM periods 2 and 4 do not divide 9 (doubled column, vertical banding); period 3 cannot make 50%; so period 9 (the cell is the tile; FONTS.md §7) with a 2-column phase drift per row (1 reads as 45° stripes); ▒ keeps the ROM checkerboard extended. `tools/shadefix.py`. **Then ░ alone still guttered:** `hmtx`'s lsb is independent of `glyf`'s `xMin` and a rasterizer may position by the lsb phantom point; ░ was the one shade with a non-zero lsb, and `recalcBounds()` moved xMin only → `ttftest` asserts `lsb == xMin` on every glyph of every outline font. New checks: `ttftest` §9 on the ROM pixel grid (side-by-side creates no longer blank run; no blank column on a nine-wide cell); `boxjointest` `shade` cases (░ gated by `romCols`); `vga9x14hr` (untouched ROM) is the POSITIVE control that must still gutter. **40-column slot** → `vga9x14px` (Px437 trace, square 9x14 grid, 40x25 = 360x350). Deleted `prc8x19`, `ast8x19`, orphaned `igs-vga-8x19.js` (a hidden entry stays only with a stated job); scaletest's 8x19 arithmetic uses a synthesised cell; stale font ids fall back to `DEFAULT_FONT_ID`. The probe's device questions had already passed; what an outline buys is "rasterized once at the target size", not hinting (the winning faces have none). **Slot order Pixel, Modern, Squat; the default briefly stayed on Modern and a scaletest assertion was WEAKENED to pass** — wrong twice (first press skipped Pixel; the weak assertion passed the broken arrangement); caught on an incognito load. (Later found the "slot 0" rule itself was fictional: the cycle is modular — CLAUDE.md rule 1's example.) `mobileDefault` unset; uitest checks `document.fonts` for the registered family rather than a tooltip. **TTF.md and HYBRIDRATIOFONTSCALE.md replaced by FONTS.md** (present tense), ~100 code references renumbered.

---

## Session — box-drawing characters did not join, and why nothing caught it

Corners not meeting their lines, small gaps between blocks, on outline fonts. **Cause:** `classifyStretch()`'s predicate "ink spans the whole cell on this axis" is true of `─ │ ┼ █` and false of every corner and tee (`┌` spans neither axis), so corners were drawn as `fillText` letterforms — a different rasterization of the same stroke. Not scaling (reproduces at an exact-multiple width, now the control size) and not TTF-only (the 9x14 bitmap notched too). **Why tests passed:** they checked `0xC4` and `0xDB` alone — exactly the characters the predicate got right; a property that depends on a NEIGHBOUR cannot be tested one glyph at a time. **Fix 1, the predicate:** CP437 `0xB0`-`0xDF`, or a fully inked ROW or column (not a bounding box: `J` inks column 7 on its bar and 0 on its tail), then per-axis flags from edge contact (edge contact alone flagged 199 of 256 incl. `A g x`). **Fix 2, edge extension:** the atlas cell is one column and row larger, repeating the glyph's last; every blit is 1:1 (scaling `inkW` → `inkW+1` duplicated an interior column and misplaced `┼`'s bar). `STRETCH_X`/`STRETCH_Y` now mean "joins on this axis". **Harness:** `tools/boxsheet.js` (3x3 grids sharing every edge, runs, fills, shades; `tools/out/boxsheet.ans`), `tools/boxjointest.js` measuring gaps and soft pixels for all fonts at three sizes; a double-line corner's designed hole counts only if a cell edge falls inside the run. Reverting the predicate fails 16–18 cases per font per size.

---

## Session — three outline fonts, and the font lineup that came out of testing them

- **The AST outline beat both bitmap paths on a phone**, though FONTS.md §5.4 excluded it (a pixel trace: zero off-curve points, no hinting). It shipped as the third arm of a controlled comparison (same glyph data on legacy, hybrid and outline paths). The hybrid path's replication mask (`2,2,2,1,2,2,1,1` at `inkW` 13) makes stems 1 or 2 px by position; an outline is rasterized once at the target size and antialiasing spends grey on sub-pixel position. **Amended rule:** an outline earns its place if it carries information the bitmap does not, OR reaches the screen by a better path.
- **The cell-aspect invariant:** for `kind: 'ttf'`, `cellW`/`cellH` state the ASPECT and the derive resolution; `layout()` uses `cellH/cellW`, `outlineMetrics()` `(ascent + descent)/advance` — unequal, every glyph is mispositioned silently. Flexi False 1.60 → 16x32 (keeps a one-column stem ~1.8 raster px); Flexi True → 27x64 (675·64 = 27·1600 exactly); AST → 8x19. `ttftest` asserts exact integers; `scalerendertest` measures the baseline POSITION (a spill check could not fail: the atlas clips).
- **Offline aspect transform** `tools/fontaspect.py`: X × 8/9, `hmtx`, and `cvt[32]`/`cvt[33]` 200 → 178 (VileR's False/True differ there by the advance ratio); Y bit-identical; a new family name is mandatory (`document.fonts` keys by family). Not the draw-time transform §6 forbids. Hinting copied, so approximate. `ttftest` compares 18 952 points; the native False `.ttf` stays in `tools/datasource`. **woff2 trap:** `totalSfntSize` must equal the source length; the glyf/loca transform can over-report padding (236 bytes), so `emit_woff2()` falls back untransformed.
- **Three named slots** (Modern, Pixel, 40 Column; Modern = a different file per device via `mobileAltId`, `cycleFonts(mobile)`): the cycle is the same length and order everywhere; `fontIndex` is a slot index; crossing the breakpoint re-picks the device default if no preference, else re-resolves the slot (not persisted). `updateFontUI()` reads `activeFont` (what is really on screen after a failed load); lit state vs the DEVICE default; `fontById()` falls back to the default, not `FONTS[0]`.
- **`FALLBACK_FONT_ID`** → a hidden LEGACY bitmap (`vga8x16`): falling back from a failed woff2 to another woff2 can fail identically. `hidden` is load-bearing (`fonttest` asserts the fallback exists, is a bitmap, is not the default). Cost: first paint waits on the woff2.
- **The 600 ms blink rule was wrong:** the cursor is lit 500 of every 1000 ms, so two samples 600 ms apart can both be lit; three samples spanning 700 ms cannot — **the span must exceed the ON time, not the period** (the "known 40 → 80 flake"). `settledInk()` reads until two agree (atlas rebuilds are async).
- Harnesses re-pointed: `scaletest` on the hidden AST bitmap; `scalerendertest`'s bitmap-hybrid block on the 9x14 at 40 columns; `vga9x14`/`vga9x14hr` the A/B pair; uitest reads column counts from the toast.

---

## Session — hybrid glyph scaling + outline (TTF) fonts

Implements the two former design docs (since folded into FONTS.md): fonts IGS VGA 8×19, AST PremiumExec 8×19 (hybrid), Flexi IBM VGA False.
- **`document.fonts.check()` returns true for a family that does not exist** (the fallback is ready), skipping the fetch. Symptom: Flexi's advance measures 11.55 px at fontSize 16 instead of 9 and every glyph classifies as full-cell. `loadOutlineFont()` gates on MEASUREMENT (`measureText` of two characters = `fontSize * advance/upem` within 2%).
- **`scale: 'hybrid'`** is the whole opt-in, checked once (`_blitCell`); the original four fonts proven byte-identical by full-frame pixel hashes. Hybrid fills the background and blits an fg-only atlas (16 tinted sheets, not 256 colour pairs; the 0/1 px residue is tracking).
- **Aspect is the font's:** `PIXEL_ASPECT = 1.0`; §3.4's correction is for UNcorrected square-pixel bitmaps (IGS's 16→19 resample is its correction; Flexi False is square) and on a hinted outline §6.2 forbids a draw-time transform — "the aspect knob on the TTF path is the file". For this face 80×25 aspect = `80 · advance / (25 · 1600)` (900 → 1.800, 800 → 1.600, 675 → 1.350); `cvt` 32/33 track the ratio. VileR re-fitted each variant rather than scaling, so a mechanical one should go through `tools/probe.html`.
- **Resize debounce:** an atlas rebuild is ~18 ms (~110 ms with re-tint); `hybridFit()` defers 120 ms with CSS stretching meanwhile, and MUST snap the box back after (else the browser resamples forever, silently).
- **Outline stretch glyphs** come from `deriveOutlineBitmap()` (rasterize on the design grid, threshold — then 50%, later 192) fed to the same `classifyStretch()`; build order: `putImageData` stretch glyphs FIRST, then `fillText` (putImageData overwrites).
- **Antialiasing is measured in RGB, never alpha** (an opaque background makes every pixel 255).
- Harness: `scaletest` extracts `hybridFit` by name and tests the blank-column guard on a synthetic font; uitest must serve `.woff2` as `font/woff2`; `fontStride()` THROWS for an outline entry; `tools/probe.html` over HTTP with a `fillRect` control.

---

## Session — typed AT commands (offline command line)

Command mode is `!carrier && !dialing`, hung off ONE branch at the top of `modemWrite()`, where the physical keyboard (`onKey`), the on-screen keyboard (`keySeq`) and `term.onSend` already converge — a second hook in the keyboard code would let the paths drift (`namedSeq`/`ctrlChar` stay the source of what a key sends). `dialing` swallows keys as before. `onKey` `preventDefault()`s only what `atInput(seq)` took (else arrows and PageUp die on an idle page). `atInput` drops any ESC sequence (cancelling on ESC left `OP` from F1); CRLF is one ending (`atSawCR`). Off-canvas keys reach command mode only outside form fields (`isFormField()`). **`MS_COMMANDS` is the only speed table:** `AT+MS=` fields match as a PREFIX of a row; several hits take the LAST (the fastest), so the object's order matters; a menu entry with no row answers ERROR (`attest.js` asserts every `<option>` but `direct` has one; bypass has no modulation, it gets `ATZ`). Typed `ATDT` calls `connect({ echoDial: false })`; destination persisted, display mode not. Every command answers a result code except a bare CR. `attest.js` is the grammar (cross-checks `AT_NOOP_TOKENS` against `MODEM_INIT`), `atuitest.js` the wiring (dismiss the welcome panel first, or the first lines vanish; no pixel-hashed echo — the page exposes no Terminal handle and must not gain one).

---

## Session — site config + branding, welcome panel, page-pause detection, UI fixes

- **Branding substituted SERVER-side** (`lib/site.js`: `{{BRAND}}` `{{TAGLINE}}` `{{TITLE}}` `{{FAVICON}}` into every served `.html`), not client-side (the old name would paint first); unknown tokens left visible; main.js reads `<meta name="app-brand">`. `tools/sitetest.js` asserts no hard-coded product name in markup (comments stripped).
- **Refused fonts:** browsers restrict named installed families and LOG every refusal; a canvas `ctx.font` is a request too (stack now once in `--ui-mono`). `"Courier New"` is not a safe fallback (Android aliases it to Cutive Mono): banned in sitetest. Final stack `ui-monospace, Menlo, Consolas, monospace` — a generic family is resolved by the system, never refused.
- **favicon.svg is XML:** a `--` inside a comment rejects the whole file; sitetest parses it.
- **Terminal loaded small:** `fitTerminal()` measured before the header settled (the status line re-wraps once `/bbs.json` lands) → a `ResizeObserver` on `#bar` with `{box:'border-box'}`, reacting to HEIGHT only (`fitBar()` writes widths); `document.fonts.ready` runs the whole fit. The test with teeth forces the bar taller.
- **Welcome panel** shows every visit until "Don't show this again" (`welcomeDismissed`; the old `welcomed` key ignored so everyone gets an opt-out; `prefs.firstVisit` gone); `?connect=` still takes precedence. Harnesses template the HTML they serve.
- **Page-pause detection** (`pageLife`, `pausedDropMessage`, `tools/lifecycletest.js`) — later reverted; see the bypass-gates session.

---

## Session — header layout, terminal gestures, scope collapse, keyboard escape

- **The scope must not cost the terminal height.** (1) The scope's height must not feed the bar's: `#scope` is `position:absolute; inset:0` inside `#scope-wrap` (`height:100%` does NOT work — the stretch-resolved height falls back to `auto` and the canvas sizes from its aspect again). (2) `#bar` has no `min-height` (the 104 px floor only held the header open). (3) `#scope-wrap` reserves `clamp(200px, 20vw, 320px)` as both `flex-basis` and `min-width` — that reservation is what makes the control column wrap as it long has. Removing it collapsed the scope, which prompted a 1320 px stacking breakpoint that stacked desktop headers — both reverted. **The stacking breakpoint is 640 px, the phone layout.** Check layouts against pristine HEAD, not against an assertion.
- **`fitBar()`:** flexbox cannot shrink a column to its widest line AFTER wrapping, so `fitBar()` measures and pins `#controls`; it cannot oscillate because it clears its own override first, takes a width the layout already produced, and nothing observes `#controls`. Call sites: resize, `document.fonts.ready`, `setStatus`, `setCallUI`, `updateFavUI`, `renderBBS`/`relabelBBS` (coalesced per frame). `#status` measured as `max(rect.width, scrollWidth)`. `sizeScope()` driven by a ResizeObserver on the canvas.
- **Gestures:** `touch-action` must be in effect at `touchstart` → a `body.gestures-free` class flipped in `updateZoomUI()`, plus removing two `preventDefault()`s; `gesturesFree()` = scrollback off and zoom off.
- **Collapsed scope** (mobile long-press): CSS inside the 640 px query, flag per browser, so `drawScope()` tests `scopeCanvas.offsetParent === null`, not `scopeCollapsed`. Strip colour from `setLed()`; `--green-dim: #24b347` is `--green` at a disabled select's 0.7 flattened (a literal, to keep the glow).
- **⇧# escapes to view 0 when anything is LOCKED** (an armed modifier still cycles): pure `nextView(view, nViews, st)` for `kbdmodtest`.
- **The guide link is a `@guide` sentinel option** (like `@random`), restoring the previous selection; excluded from `renderBBS()`'s adopt-what's-displayed fallback. Tests stub `window.open` (a programmatic `change` is no gesture).
- Harness traps: long presses need hand-dispatched `TouchEvent`s with a real `Touch` and a timeout; `getComputedStyle` mid-transition returns the current value.

---

## Session — access logging, BBS blacklist, dial counters

- **Logger writes with an fd** (`openSync`/`writeSync`), not a WriteStream (buffered: `tail -f` lags, a crash loses the tail, tests read nothing) — affordable because per-chunk logging is behind `debug`.
- **Rotation is lazy** (local-day stamp; reopen on the first write of a new day; no timer); retention prunes then, by the STAMP in the filename (not mtime), only the three known kinds. The end-of-day summary cannot be lazy: an `unref`'d `setTimeout` re-armed from its callback (midnight's distance changes across DST).
- **Client IP:** `CF-Connecting-IP` → leftmost `X-Forwarded-For` → socket, ONLY when the immediate peer is trusted (else anyone writes the log). `trustedProxies: []` then meant "trust any peer" — correct only behind the proxy (later: a list where nothing parses trusts nobody).
- **`config/blacklist.txt`** applied inside `directory()` before de-duplication, so it survives every monthly guide refresh and retires curated boards; its mtime is in `_bbsCache`'s stamp. `host:99999` is dropped (not a bare-host block); bare `host` blocks all ports. Directory only: typed addresses and links still dial.
- **Dial counts recorded on CARRIER** (`linkUp()`, not `dial()`), so a dead board does not look popular; `cache/bbsStats.json` rides inside `/bbs.json`; `total` stored, not summed. Cost: every connect re-gzips ~65 KB (move to its own endpoint if busy).
- **`connectTimeoutMs`** (15 s) added: a black-holed host never errors, so it never reached `telnetFailLog`; `noteFail()` guarded against firing twice.
- UI: `(0)` counts render as nothing; `relabelBBS()` rebuilds from `dataset.count` (re-parsing appended counts); the ready line restores after `READY_RESTORE_MS` (5 s) so failure reasons stay readable; `refreshDialStats()` after hang-up. `tools/logtest.js` writes a scratch `config/logging.json` and restores it (a crash leaves it); rotation proved with planted past-stamped files.

---

## Session — 40-column mode + IBM VGA 9×14, and three UI fixes

- **40 columns rides on the font:** selecting the IBM VGA 9×14 font IS 40-column mode (`cols: 40` on its `FONTS` entry; `COLS` derived from the active font). Height at width W is `W × (rows·cellH)/(cols·cellW)`: 8×16 at 40×25 doubles the terminal; 9×14 at 40×25 (360×350) is 1.556× — fits keyboard, terminal, scope and controls on a phone with ~1.6× text. Square pixels are the repo's convention. Never a default; cycle-only.
- **Font modules grew a stride:** a row is `ceil(cellW / 8)` bytes, big-endian, MSB leftmost (9×14 = 7168 bytes); `fontStride(font)`; stride 1 reduces to the old format. FNT v2.0 stores glyphs column-major; the converter re-interleaves.
- **9-dot rule:** only `0xC0`–`0xDF` duplicate column 7 into 8 (box drawing joins); shades `0xB0`–`0xB2` have a blank ninth column — kept verbatim then (later re-pitched in the outline face; the bitmap `vga9x14hr` stays as the positive control). Even cell height keeps the checkerboard's phase. Measure a font at the column count it will be used at (ink 9/6 renders 1.78× larger).
- **NAWS:** `TelnetFilter.setWindow(cols, rows)` from the DIAL message only (once a carrier is up only audio crosses the socket); refuses after NAWS is sent; rejects 0, negatives, >65535. A mid-call column change resizes this end only.
- **`Terminal.reflow(cols, rows)`** re-wraps screen + scrollback as one stream (a space on a non-default background is ink; capture never stops — the 📜 toggle gates navigation). Unwrapping by the "a full row continues" heuristic — **later found broken and replaced by recorded `_wrapped[]` flags.**
- UI: scrollback and zoom mutually exclusive (`zoomSuppressed()`; `zoomLevel` never mutated; scrollback on calls `zoomOff()`); `#pagegrab`, a 10 px `touch-action:pan-y` strip so a `touch-action:none` canvas page can still scroll, shown only when the page scrolls; welcome panel (`public/welcome.html`, `.paneltext`) — first visit then; later "until dismissed"; font toast `Font: <name> — <n> columns`.
- Tests: `fonttest` (independent unpacking — a wrong stride renders plausible garbage), `reflowtest`, `uitest` reading the rendered canvas (no test-only handle). Its "sample twice ~600 ms apart" rule was later shown wrong (span must exceed the 500 ms ON time). `telnettest` NAWS 40×25.

---

## Session — Keyboard: control characters, missing keys, sticky modifiers

The on-screen keyboard could send no control character; the physical path returned `null` for F1–F12, Insert, PageUp, PageDown.
- **One sequence table, two callers:** `namedSeq(name, ctrl, shift)` and `ctrlChar(ch)` are the only place bytes are decided; `keyToSeq` and `keySeq` both call them; layout defs carry `n:` names for non-printing keys, `s:` only for printables. xterm modifier encoding `1 + Shift(1) + Alt(2) + Ctrl(4)`; exceptions: Shift-Tab `ESC [ Z`; F1–F4 SS3 unmodified, CSI modified; Home/End VT220 `ESC [ 1 ~` / `ESC [ 4 ~`.
- **Alt owns scrollback** (user-visible change): bare PageUp/PageDown and Shift+arrows had shadowed bytes boards are owed; now `Alt+PgUp/PgDn`, `Alt+↑/↓`, `Alt+Home/End`.
- **Key widths in grid units; a row must sum to exactly 10** (`calc((100% - 45px) * u / 10 + 5px * (u - 1))`; flex-grow cannot align rows of different key counts); fractional units (4-character labels need ~1.25); at most one unsized key per row; `kbdmodtest` asserts it. Font `clamp(.70rem, 2.45vw, .95rem)`.
- **Sticky-modifier traps:** the long-press timer cannot live on the button (`render()` destroys it; every tap locked) — on `window`, with `pointercancel` (later moved to pointer capture on the keyboard root); locking a modifier locks the view (`modHold` → `viewLocked`); tapping a locked modifier clears all locks (`modReleaseLocks`), an armed one survives; ⇧# and closing clear everything.
- **Not bugs:** Shft on a printable does nothing (shift selects the character; expect re-reports); `Ctrl-a` = `Ctrl-A` = 0x01; `Ctrl-/` sends `/`, `Ctrl-?` 0x7F.
- **Alt+numpad CP437 entry** (view 4): always three digits (the third commits), Alt sticky, non-digit cancels then acts, 256–999 discarded, 0–31 send control bytes; the Alt key shows `___` → `21_`; `altAccept()` pure.
- **BRK sends IAC BRK in-band** (`0xFF 0xF3`) relying on outbound IAC not being escaped — **later `escapeIAC()` was added at `toBBSPayload()` only, leaving `toBBS()`'s control path, which is how BRK survives.**
- `kbdmodtest` extracts by name, asserts literal bytes, the full 0x00–0x1F range, all 95 printables, transitions and row geometry. Deferred (from `KEYBOARDAUDIT.txt`, deleted): Backspace stays 0x7F by decision (`Ctrl-H` is 0x08; a per-BBS toggle is the real fix); a CP437 picker view not needed (view 3 row 5 has reserved slots); key repeat on ⌫ and arrows not built.

---

## Session — Share panel + shareable-link query strings

- The `speed` label dropped (every option names its speed; `aria-label` keeps the accessible name). Default speed V.34 33600 (was V.22bis 2400; telnet has no carrier — a poor first impression); `index.html`'s `selected` and `DEFAULT_SPEED` must agree (`sharelinktest`).
- **Speeds are named by PROTOCOL, not bit rate** (9600 is V.29 and V.32; 300 V.21 and Bell 103): `v21`, `bell103` … `v90`, `telnet`; bare `v34` = top rate (`speedFromToken` takes the last match, slowest-first); `v34-28800` with a dash (`@` percent-encodes to `%40`; still accepted in, as is `v.32bis`).
- **Bug found:** `renderBBS()`'s "adopt what's displayed" fallback overwrote `#host`/`#port` with the first option when they matched none — a shared link to any off-directory board would silently dial a different one (the guide changes monthly). Now `else if (!manualMode)`, and `loadBBS()` flips to manual mode for an off-directory destination so the field SHOWS it.
- **A shared link is a transient override:** never written to localStorage; precedence URL > stored > menu default. Load-bearing: `connect()` never calls `saveDest()` (only choosing persists).
- **Host validation:** a bare hostname `/^[A-Za-z0-9._-]+$/`, ≤253 chars; anything else dropped WHOLE with its `port` and `connect` (a half-applied destination dials somewhere nobody chose); a bad port falls back to 23.
- **Share panel** (about panel's shell): this BBS & speed (`connect=1`) and the bare URL, rebuilt on open, in readonly `<input>`s (clipboard → `execCommand` → select+copy), port written even when 23; the BBS row hides with no destination. CSS-drawn icon (`box-sizing: border-box` must stay).
- Tests: `sharelinktest.js` (93, round-trips, collisions), `urltest.js` (35, real browser, `WebSocket` replaced by a recorder — startup ORDERING is the behaviour). Extractor must walk a destructured parameter list before brace-matching; `?port=+23` decodes `+` as a space (`%2B23` is the signed case).

---

## Session — Mobile BBS dropdown labels

On mobile the native picker shows the raw label, and `Name · host:port` pushed names off the edge: mobile labels are the NAME only (no CSS route — `<option>` text is not styleable). **Coupling:** `currentDest()` parsed the label on `' · '` to recover the name (feeding the favourites heart) — without the separator it would have stored nameless favourites, silently, mobile only. `bbsOption()` now writes `dataset.name`/`dataset.hp`; the visible label is not a data store. `bbsLabelText(name, hp)` is the whole policy; `relabelBBS()` rewrites in place (skips Random and placeholders; never touches `value`, the canonical `host:port`) on the 640 px crossing. The pencil toggle's manual field shows the full address from the hidden inputs. `tools/bbslabeltest.js` extracts the three functions by name (22 assertions, incl. the regression).

---

## Session — V.90 (56k), real V.8 for the fast protocols, V.34 §8.2 correction

- **The retrieval discovery:** `WebFetch` on an ITU PDF answers through a summariser that RECONSTRUCTS tables (Table 2/V.90 came back partly invented). Demanding a literal transcription **or `CANNOT READ TABLE`** returned Table 2 (25 rows), Tables 14 and 16, and V.34's Tables 7 and 8. *A summariser asked for data will invent data* — give it a refusal option and cross-check (now PROTOCOLS.md Appendix A).
- **Why V.90 fits:** the analogue protocols synthesise a waveform over what is already a PCM pipe; V.90's downstream selects µ-law codewords, so carrier, RRC, matched filter and timing simply do not exist downstream — **the symbols are the samples**. The hard core (codec, modulus encoder, constellations, shaper) is pure integer arithmetic, unit-tested before wiring. Roles forced: answer (server) = digital modem, originate (browser) = analogue modem with V.34 upstream composed unmodified.
- **The "µ-law quantiser" framing was wrong** (V90NOTES.md, three files, a commit message): nothing is companded; V.90's transmitter is DEFINED as selecting G.711 codewords. What differs: nothing enforces the codebook here, we ship decoded linear values, and we inherit no receive impairments.
- **Bugs:** Sd's pattern `{+W,+0,+W,−W,−0,−W}` is antisymmetric under a three-symbol shift, so accepting either polarity pinned phase only mod 3 (symptom: an all-ones descrambled stream, frame one half Sd half data) — normal polarity only, mod 6; `v90test` sweeps all twelve offsets. The hunt rescanned the buffer per chunk (quadratic; looked like the WS hang) → a forward cursor.
- **Real V.8 for V.32/V.32bis/V.34/V.90:** V.90 is signalled by `modn0` b5 (PCM avail), already built and decoded; the others had `want<X>` bypasses. One line each in `V8.selectProtocol` and `V8Sequencer._buildModes`, bypasses deleted, `setV8Complete()` per class (suppress the class's own 2100 Hz tone after V.8, or it trips the peer's acquisition). V.32/V.32bis 2.7 → 3.8 s; V.34 6.0 → 4.0 s. One V.8 bit covers the V.32/V.32bis family (as V.22/V.22bis). **V.29 left on its bypass by decision** (half-duplex, own connect script, per-burst re-acquisition; `v29hd` exists).
- **V.34 §8.2 SWP indexing was wrong twice:** the period is Table 7's P (15 at 3429), not 16, and MSB-first ("the left-most bit corresponds to the first mapping frame"). Both ends agreed, so data was exact. `makeConfig` computes N, b, r and throws unless SWP's one-count = r and its last bit is 1. That guard exposed Table 8's last two rows transcribed column-shifted (33600 under 3200 sym/s; only 3429 fits: N 1176, P 15, b 79, r 6). Verify transcriptions against the spec's arithmetic.
- **V.90 CP/MP to Tables 14 and 16** at printed bit positions (`V90Phase4.js`; `v90-phase4-check` asserts POSITIONS). V.90's CP genuinely configures the downstream; V.34's then-`DLE 'R'` rate frame was decorative (later replaced by MP). CP is queued at CONSTRUCTION, not on the upstream's `ready` (which never fires on the analogue side).
- **Rate ladder:** Table 2 reproduces from `K ≥ 15`, `3 ≤ S ≤ 6`, `21 ≤ K+S ≤ 42`; 22 rungs 28 000 … 56 000. 56 000 has four (K,S) pairs; default (39,3), maximum shaping (91 levels; (36,6) needs 64).
- V90NOTES.md deleted (contents to PROTOCOLS.md §8, PROVENANCE.md).

---

## Session — Telnet server-side, deferred BBS connect, modem-bypass mode

Absorbed the planning document TELNETREFACTOR.md (removed).
- **Why telnet moved to the server** (`lib/telnet.js`): the browser's `TelnetFilter` refused every option but Suppress-Go-Ahead, so no TTYPE or NAWS — **the cause of the long-standing "some BBSes misbehave"**, fixed by answering TTYPE (confirmed on real boards). Also negotiation no longer costs carrier time, and server-side termination makes bypass possible. The terminal is a fixed CP437 ANSI grid, so TTYPE/NAWS are constants.
- **`lib/telnet.js` notes:** TTYPE is a CYCLE (`ANSI` → `ANSI-BBS` → `UNKNOWN`, then repeat the last); a literal `0xFF` in a subnegotiation payload must be doubled (`pushEscaped()`); the state machine survives any chunk boundary (`telnettest` re-splits one stream 500 times against a whole-stream reference); `onData`/`onSend` fire synchronously, so `toBBS()` guards `sock && !sock.destroyed`; dependency-free CJS; no dormant browser copy (two copies drift).
- **The BBS is dialled when the link comes up, not at dial — load-bearing.** Dialling at dial runs the board's "press a key" timers through a 2–3 s (much longer at 300 bps) handshake and can drop the node. Cost: connection failures surface after the handshake (`{type:'proxyError'}` → `TELNET PROXY CONNECT FAILED`, then `NO CARRIER`); DNS failures are immediate. A pre-flight probe is not acceptable (boards count it as a node session). `linkUp()` runs from the socket's connect callback, never earlier (negotiation needs a socket). The server's carrier fires before the client's, so tests assert elapsed time (`directtest`). `pending` is a 256 KB safety net.
- **Modem bypass** (`link:'direct'`): no server DSP; binary frames carry payload — frames are not self-describing, the mode disambiguates. Seams: `transportWrite()` (server), `modemWrite()`/`feedTerminal()` (client); `linkUp()` shared. Decisions: no dial audio; speaker control stays enabled (ANSI music); no `+MS` entry — echoes `[Telnet - Modem Bypassed]`.
- **Throughput graph** (scope, direct only): plots the UNSMOOTHED rate (`flowBps` smoothed for the number); auto-range attacks instantly, decays slowly; the scale label is necessary; LED-bar segments via `specColor()`.
- **Testing inside `wss.on('connection')`:** `tools/directtest.js` stubs `ws` via `Module._load` with a never-listening EventEmitter, requires the real `server.js`, emits `connection` with a fake socket; the BBS is a real TCP server; `process.exit(0)` at the end.

---

## Session — Favorites, stored settings, about panel

PRC19 hidden (`hidden: true`, out of `CYCLE_FONTS`), not removed (later deleted outright). **Stored settings:** one JSON blob `synthlink.prefs.v1` in localStorage via `prefs`; `prefs.get()` returning `undefined` means "never touched" (lets an untouched setting take the mobile default); unavailable or corrupt storage falls back silently; bump the version suffix for incompatible schemas. **Favorites store whole records** `{name, host, port}` (the guide tier rots monthly); a hand-typed destination is favoritable (empty name). **The dropdown is rebuilt, not patched** (`renderBBS()` from `bbsDir` + `prefs.favorites`), holding the destination by value and adopting the displayed option when nothing matches (later restricted to `!manualMode` — it would redirect shared links). Random is the `@random` sentinel, snapping to the drawn entry. The heart shares the BBS label slot (`showFavButton()`). `public/about.html` is a fragment injected into `#aboutbody`, sized for 390×844. `ONE_SHOT_VIEWS = [1, 2]`.

---

## Session — Terminal fonts, mobile zoom, two-tier BBS directory

- **Adding a terminal font** (then): a module exporting `CELL_W`, `CELL_H` and `256 * CELL_H` bytes (one per row, MSB leftmost, CP437 order; later `ceil(cellW / 8)` bytes a row), plus a `FONTS` entry `{ id, name, cellW, cellH, glyphs }` (`mobileDefault` optional). `Renderer` takes cell metrics per instance (not `CHAR_W`/`CHAR_H`); `Renderer.setFont()` drops BOTH caches (same-height font switches hide a missed invalidation — pixel-hash). **Converting a `.FON`:** an NE executable with an FNT resource — read `dfPixWidth`/`dfPixHeight` at 0x56/0x58 and the char table at 0x76 (v2.0, 4 bytes/entry), find the resource via the NE table; glyphs are column-major. VileR fonts are CC BY-SA 4.0 (attribution in the file header and PROVENANCE.md). **Measure, don't eyeball:** a taller cell is not bigger letters (DOS-V TWN19 is 8x19 but cap/x-height 10/7 — pure leading; rejected); odd cell heights break the 2-phase shade checkerboards; PRC19 draws `0xB2` as a diagonal.
- **Mobile one-finger zoom:** a display-only CSS transform (no repaint). Tunables `ZOOM_LEVELS`, `PAN_SWEEP_X/Y` (a SWEEP: travel to pan middle → edge; lower = more sensitive), `PAN_SLOP`, `PAN_SMOOTH_MS`, `HOLD_MS`/`HOLD_SLOP`. Gain derived from real viewport geometry (the `1/Z` assumption fails on the letterboxed axis); mapping relative from the middle (absolute put the finger over the text it uncovered); `touch-action: none` in CSS (too late once a touch began). The scrollback toggle decides gesture ownership.
- **BBS directory, two tiers** (`lib/bbslist.js`): `config/curated.txt` (`Name, host:port`, `#` comments, default 23, file order, live on mtime) and the Telnet BBS Guide monthly list (cached in `cache/`, alphabetical, curated removed). Daily conditional GET; download only if the monthly filename changed; `unzipEntry()` reads the central directory (local headers can carry zeroed sizes); atomic swap of `cache/guide.json`; `/bbs.json` gzipped once with an ETag (66 → 17 KB). CSV: header has leading spaces (match trimmed names); a third of rows lack a port; NOT de-duplicated by host:port (distinct listings share addresses). **The auto-pull is blocked** by a JS anti-bot interstitial (`wsidchk`); the body goes to `cache/last-page.html`. Manual: `npm run update-bbslist -- --file …zip` or drop the zip in `cache/`. The updater sends an honest User-Agent on purpose; ask the operator for a stable URL rather than spoofing.

---

## Session — UI improvements + on-screen keyboard

- **Oscilloscope** sized from the viewport only (`width:clamp(200px,20vw,320px); aspect-ratio:3/1`); tying it to the controls' height ratcheted taller on every resize (a feedback loop; the later header session solved it with absolute positioning). Status bar does not wrap, top-justified; stacks only at `max-width:640px`. **"Mobile mode" = `matchMedia('(max-width:640px)')` everywhere** (no UA sniffing); `body.kbd-open` switches to document scroll.
- **Reverted:** an "app shell" (`#shell` at `100dvh`, internal scroll, `overscroll-behavior:contain`, `viewport-fit=cover`, a fullscreen button) to stop the address bar popping — it shrank the terminal in mobile landscape. Revisit only with per-orientation testing.
- **Scrollback** existed in synthdoor's `terminal.js`; added input wiring (wheel, swipe, Page keys), a position indicator, and the 📜 toggle (default on desktop, off mobile) with a toast doubling as the touch tooltip.
- **On-screen keyboard:** the data-driven `buildKeyboard()` IIFE renders `views` into `#keyboard`; key defs `{ t, s, c, w }`, `{blank:true}` reserved slots, `cycle`; helpers `chr`, `chars`, `fn`, `nav`; four views (lower + digits; UPPER + F1–F10; symbols + F11/F12; numpad + navigation as `kind:'pads'`). Keys send on `pointerdown` through `modemWrite()`, the physical keyboard's path (later: named keys through `namedSeq`). The view-4 PgUp/arrows go to the BBS; local scrollback never calls `modemWrite`. `syncKeyboardWidth()` caps it to the terminal width.

---

## Session — V.34 · 31200 + 33600 (raising the ceiling to 33600)

- **31200/3200** a near drop-in (b=78, K=26, M=10, q=5, 1280 points, all-high SWP).
- **33600/3429:** an eye test first — carrier 1959, β 0.14, span 32, 0 symbol errors (1800 folds through DC: 440 errors). **Frame switching (§8.2):** `makeConfig` `swp`/`switching`/`isHighFrame`/`bitsForFrame`; a low frame draws K−1 shell bits and forces the top one to 0 (§9.3.1); TX/RX frame counters reset at burst start. **The real bug:** acquisition timing on a SPS/16 grid mis-sliced 99.9% at 3429's sharp eye (a ~0.07-sample error); SPS/64 → 0.0%.
- `configure(rateName)` per construction from `config.modem.native.v34Rate` (the shared-singleton contract); amplitude per constellation; menu offered 28800/31200/33600 (later one V.34 entry); rate rides the dial message.
- Honesty note then: SWP bit-indexing (LSB-first, 16-frame period) and J=8/P=15 accounting were "a self-consistent construction" — **found wrong in the V.90 session (P = 15, MSB-first)**; 3429 itself was later found +125 ppm out of tolerance (exact 24000/7). `v34-eye.js` carries the 3429 row.

---

## Session — V.34 · 28800 bps (full-duplex shell-mapped trellis-coded QAM)

`V34.js` + `V34Mapper.js` on the V.32/V.32bis core, from the fetched ITU-T V.34 (02/98): scramblers GPC/GPA = V.32's; Tables 1, 2, 7–8, 10; §9.4 shell mapper; §9.5; §9.6; Figure 9/Table 13; Figure 10. **Clean-room** — no linmodem (GPL-2.0) code; (then LGPL-3.0; a GPL switch was declined as unnecessary — later GPL-3.0 for other reasons). Each block verified standalone first (`v34-trellis-check`, `v34-shell-check` M=1..14, `v34-map-check` 20 000 frames). Then: no precoder, no Viterbi (U0 discarded) — "genuine minimal", all later added. Stages A (19200 uncoded) → A′+B (full chain, 19200/2400) → C (28800/3200). **The 2.5-SPS scare:** garbage at 3200 was ISI from a too-short matched filter (span 16), not timing — `v34-eye.js` (perfect-timing loopback) showed the eye open; per-rate `FRONTEND` (fc 1920, roll-off 0.20, span 24). Bundle needed the Linux esbuild binary. Next then: 33600 (3429 + frame switching).

---

## Session — V.32bis · 14400 bps (full-duplex trellis-coded 128-QAM)

From the fetched V.32bis (1991): Table 1, Figure 2-1, §4 scramblers, §5.2.3, Table 5. **Golden test:** scrambling ones with GPC from zero yields `11 11 11 11 11 11 11 11 11 00 00 01 11 11 11`, states `CCCCCCCCCAAACCC`, verifying taps (17,22)/(4,22). Scoped out then: Viterbi, a self-consistent (not Figure 2-1) map, an invented 8-state encoder, single rate, no canceller segments — **every one later found wrong or added** (Figure 2-1 transcribed, Figure 1's encoder from BinModem, Viterbi, all rates, §5.4's opening). V.21's dsptest2 timeouts noted as pre-existing (300 bps banner ≈ 6 s).

---

## Session — V.32 · 9600 bps (full-duplex uncoded 16-QAM)

First true full-duplex continuous-carrier protocol: no reference to port (spandsp has no V.32; synthmodem's was removed), but the 4-wire transport removed the echo canceller and uncoded 9600 skipped Viterbi; V.29's fractional-SPS RRC/matched filter reused (2400 baud). Idle-`0xFF` flood avoided by synchronous scrambled MARK + async UART. Handshake run symmetrically per direction then (later replaced by §5.4's real opening). `qam9600-proto.js` (64-QAM, not ITU) kept as scaffold, not shipped.

---

## Session — V.29 audible connect handshake + UI polish

- **V.29 connect script** ("Express 96"): `_buildConnectScript(role)` — answer: 2100 Hz `tone` → `longtrain` → `lock`; originate: `longtrain` after `ORIG_LEAD` (~0.6 s) → `lock`, each after `CONNECT_GAP` (~80 ms > squelch hang-up) of silence, so the receiver resets and syncs only on `lock`.
- **Telnet SGA** (then in the browser; **superseded** by server-side `lib/telnet.js`): agree to and offer SGA (`_sgaLocal`/`_sgaRemote` prevent loops); ECHO refused.
- UI then: scope centred; live `<N> bps` (`flowBps`, measured throughput); Listen auto-fade over 10 s unless the user chose (`listenUserSet`, `cancelAutoFade()`); Web Audio graph with the analyser before the gain — **all replaced by the local PCM bus.**

---

## Session — V.29 ping-pong reimplementation

V.29 became a **half-duplex ping-pong burst modem**: the continuous full-duplex version had no framing, so an idle carrier descrambled into a flood of `0xFF` (telnet IAC) — "connects but garbage". Carrier only during a burst, per-burst re-acquisition, silence when idle, async start/stop framing. `MAX_BURST_BYTES=256`, `TURNAROUND_GUARD≈45 ms` (without it back-to-back bursts merge), `KEEPALIVE_GAP≈1.2 s`. Acquisition (from `v29-stream.js`): energy onset → fractional phase lock → alt→const frame sync → gain/phase seed → differential decode → descramble; preamble 32 SEG_A + 16 SEG_B. `wantV29` bypass, both roles straight to the protocol.

**Older notes kept with this entry:** Node-only refs in the browser path bit twice (`logger.js`'s `process.stdout` → the `vendor/src/logger.js` shim; `V22.js`'s `process.env.V32_DEBUG` → a `typeof process` guard) — why CLAUDE.md's browser-path check exists. `renderer.drawFrame` early-returns until `await renderer.init()` builds the glyph sheet (forget it: a black canvas). The sandbox hangs with a long-lived `ws` server in the process tree — hence `dsptest2.js` (two ModemDSPs in one process) and `directtest.js`; a real WS check runs outside the sandbox (`tools/jitter-repro.js`). A real browser smoke test was long recommended — done by the owner, every protocol, 2026-12-01.
