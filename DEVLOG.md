# SynthLink — Development Log

Session-by-session narrative: what was asked, what was found, why things are the
way they are. **Current** state lives in HANDOFF.md (status and next steps),
PROTOCOLS.md (modem scope and traps), FONTS.md (rendering) and CLAUDE.md (how to
work). Most recent first.

Documents age HANDOFF.md → DEVLOG.md → DEVLOG_HISTORICAL.md. This file holds the
last few sessions only; when it grows past a handful, move the oldest to the TOP of
DEVLOG_HISTORICAL.md's sessions (it is newest-first too). Explore that file only
when what you need is not found elsewhere. It opens with "How we got here", a
short account of the whole project, then what the documents retired on
2026-12-01 held that is nowhere else, then every older session condensed to a
digest. When sessions move there, condense them the same way.

---

## Session — every protocol on the real modem, and a documentation cleanup

**The real-modem milestone.** `tools/sip/test-all.ps1` on the owner's PC, run
2026-12-01_16-09-27: the Conexant V.92 USB modem through the Linksys SPA2102 into
`tools/sip/answer.js`, every protocol answer.js answers with, with V.8 and without,
plus the automode-0 probe calls. Every call passed: connect, echo, `/flood` exact,
hang-up.

| Plan line | Passed | Came up at |
|---|---|---|
| V21 V.8 / no V.8 / probe | 2/2, 2/2, 1/1 | V21 300, no EC |
| Bell103 no V.8 | 2/2 | Bell103 300, no EC |
| V22 V.8 / no V.8 | 2/2, 2/2 | V22 1200, LAPM / V.44 |
| V22 probe | 1/1 | V22bis 1200, no EC |
| V22bis V.8 / no V.8 / probe | 2/2, 2/2, 1/1 | V22bis 2400, LAPM / V.44 |
| V23 V.8 / no V.8 | 2/2, 2/2 | V23 1200, no EC |
| V32 V.8 / no V.8 | 2/2, 2/2 | V32 9600, LAPM / V.44 |
| V32bis V.8 / no V.8 | 2/2, 2/2 | V32bis 14400, LAPM / V.44 |
| V34 V.8 | 2/2 | V34 31200 (tx 33600 / rx 31200), LAPM / V.44 |
| V90 V.8 | 2/2 | V90 49333, LAPM / V.44 |

The owner also tested every protocol by hand in the browser. V.23, V.32 and
V.32bis without V.8 now pass because both ends know (`--v8 off`); a caller that
sends no CM to an answerer that does not know is still open (HANDOFF).

**The documentation cleanup.** HANDOFF.md had grown to 172 KB: 1 380 lines of
round-by-round status, a stale forward list and 195 watch-outs. It is rewritten as
what is true now, a forward list ordered by value for work, and the watch-outs
that are not about the modem or the terminal. The others moved verbatim:
protocol traps to the matching PROTOCOLS.md section, terminal and font traps to
FONTS.md §12, harness traps to CLAUDE.md; 24 that only repeated CLAUDE.md,
PROVENANCE.md or the spec-reading method were dropped. PROTOIMPROVE.md's open
items and V92NOTES.md's assessment are in HANDOFF's forward list, its
spec-reading method is PROTOCOLS.md Appendix A; 2WIRE.md (built) and CLEANUP.md
(its document phases done here, its code phases now a HANDOFF item) are retired.
DEVLOG_HISTORICAL.md was condensed the same day: a "How we got here" account of
the project in two tracks, an archive section holding only what the retired
documents had that is nowhere else, and every older session as a digest of what
was asked, found, decided and rejected, with its numbers and code names and any
later reversal (each checked against its original for identifiers and numbers).
The verbatim text is in the repository's history.

PROTOCOLS.md had fallen behind the code: §7 still said "no precoder" and "MP Type 1
is not built", §8 listed DIL learning, robbed bit, pad and A-law as out of scope
while its next subsection described them working, and §§5–8, 10 and 11 said "not
yet on hardware". Brought up to date, with a real-modem section (§0.1). PROVENANCE.md
and NOTICE gained what had been ported from BinModem without a record:
V34Mapper.js's far-end-selected encoder features (32/64-state codes, Θ, energies,
Table 11, from `trellis.rs`/`data.rs`) and V34.js's pre-emphasis (`qam.rs`).
V34Mapper.js still carries no BinModem licence header; that is a code edit, left
in HANDOFF. BinModem's fork HEAD is still the pinned 623f935, and it has a V.92
in progress (`crates/datapump/src/v92/`, `docs/design/v92/`).

Before → after: CLAUDE.md 65 → 35 KB; HANDOFF.md 172 → 37 KB;
DEVLOG.md 262 → 9 KB; PROTOCOLS.md 135 → 182 KB (it took the protocol traps and
the spec-reading appendix); DEVLOG_HISTORICAL.md 190 → 155 KB (now holding 105 condensed sessions, from 443 KB of narrative); root
.md files 12 → 8. `tools/tests/` is 94 files
(CLEANUP.md counted 42): the likely next target.

---

## Session — V.8 off against BinModem, and on the real-modem plan

Asked for: README updated, the no-V.8 calls tested against BinModem, and the
all-protocols real-modem plan run with and without V.8.

BinModem's V.8 has the Recommendation's own way out ("NoNegotiation": calling,
it hears plain ANS and goes on, 8.1.1; answering, its ANSam runs out, 8.2.2), so
`bm-nov8` keeps it on and puts our no-V.8 modem against it, which is a modern
automode modem meeting an old one. bmpeer needed nothing new; `wholeModem()`
takes `{ v8, v42 }`.

First run: BinModem calling us was fine everywhere. Us calling it was not.
V.22bis gave up at 8.0 s, the class's own no-carrier timer counted from its start,
which without V.8 is the dial: BinModem's 5 s ANSam and then its V.25 ANS put
USB1 at 8.5 s. The calling role now waits `listenWindowMs` (12 s), the calling
modem's timer synthlink-config already set for this. Then a line of `U` before
the text, reproduced with our own V.8 answerer in BinModem's place, so ours: the
caller holds bytes decoded before its data phase, and at CALL_PAUSE it reset the
demodulator that had been decoding ANSam's reversals but kept what it had decoded.

V.32: BinModem calling with V.8 never heard our answer tone. It was 1.0 s and
started at once, inside BinModem's first second off-hook; it is V.25's 1.8 s of
silence and 3.3 s of ANS now. Then BinModem calling with no V.8 at all, which had
passed, failed: it sends AA after 1 s of tone, as §5.4.1 has it, and our AnswerPreface
counted its 192 T of AA on samples from before AC began, so AC ran 144 T and
BinModem, which wants 64 T of AC standing before it looks for a reversal, never
found ours. Counted from our first AC symbol now. bm-v32's "left AA within 1 s"
assertion measured from BinModem entering AA, which the longer tone made 2.4 s by
the Recommendation; it now measures from our AC (0.09 s), as its comment intended.
The status line said `TRN` during V.32's own answer tone; it says `ANS`.

With V.42 off and BinModem calling with it, its ODP reaches our terminal as DC1s,
the last cut short at T400: what a real modem with error control off shows.

answer.js `--v8 off` (call.log "V.8 off"; replay.js reads it, and `--ec off`,
which it never had: a no-V.8 capture replays identical to CONNECT and diverges at
1.0 s without the line). sip-loop-check runs V21, V23 and V32bis without V.8 over
SIP; `V32bis:nov8` is in its default set. all-protocols.txt and test-all.ps1 run
every protocol with V.8, without, and (once each) the old automode-0 probe calls.

---

## Session — V.8 and V.42 per protocol for browser calls

Asked for: config/site.json lists of the protocols a browser call runs without V.8
and without V.42, sent to the page visibly enough that a user could later override
them with AT commands, the AT strings made accurate (V.90's said automode 0), and
V.8 kept for every protocol, which SIP will need.

Found on the way. `enableV8` had sat in vendor/config.js, documented, read by
nothing; the only no-V.8 start-up was `forceProtocol`'s, used by nothing either.
Probed with both ends forced: V.21, V.22 and V.22bis connected; V.32 and V.32bis
connected at 18 s because the handshake played ANS and then the class its own
answer tone; V.23's caller came up at 2.3 s and the answerer at 6.8 s, the
caller's keystrokes lost, because V.23's forward space is 2100 Hz and the caller
read ANS as carrier. V.21 had met the same thing and gated on its far end's mark
(`farEndIdle`); V.23's caller does the same now. The V.32 pair goes straight to the
class in both roles (12 s, against 14.6 s with V.8). Without V.8 the others are
slower than with it, ANS running its full 3.3 s where V.8 cuts ANSam at CM.

`errorControl.enabled` was read at data mode, seconds after the per-call config
write, from a singleton the server rewrites for every dial: a second caller could
have changed the first's V.42. Handshake copies it at `start()` now.

The token regex in lib/site.js was `[A-Z_]+`, so `{{WEBSKIPV8}}` was served as
written; main.js read the braces as "no list" and ran V.8 everywhere. uitest's new
dial check found it. The two "no unsubstituted token" checks used the same regex,
which is why they passed; all three take digits now.

AT strings: V.250's +MS is carrier, automode, tx min/max, then rx min/max, and
automode is how a modem is told to negotiate (V.8). V.90 is now
`V90,1,33600,33600,56000,56000` and V.23 `V23C,<a>,75,75,1200,1200`. V.42 is
shown as V.250's +ES: 3,0,2 with, 1,0,1 without.

---

## Session — m64, and a test of every protocol

m64 (run 2026-11-29_21-49-22): 12 of 12 connected with text exact. With the new
default sender (no lead, 20 ms packets) 6 of 8 came up at 3429 at 33 600 / 31 200 on
the first attempt. The other two fell back and connected at 31 200: one was the
batch's first call, the other had a 133 ms round trip. A 10 ms lead (173 ms round
trip) went 0 of 3 at 3429, all caught by the fallback. V.90 connected.

The owner closed real-modem testing for now. `tools/sip/test-all.ps1` runs
`plans/all-protocols.txt`: every protocol answer.js answers with, twice, the
Conexant forced to that modulation by AT+MS after AT&F, flood sized to the line
rate. It writes summary.txt (protocol, calls passed, the rate each came up at) into
the run's folder and zip. runtests.ps1's banner, /stats and echo waits now scale
with the protocol (×4 at 300 bit/s, ×3 at 1200, ×2 at 2400): the banner alone is
ten seconds at 300. The testing and review still wanted is listed in HANDOFF.

---
