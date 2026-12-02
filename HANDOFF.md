# SynthLink — Handoff

Pick-up point for the next session: what is true now, what to do next, and what
not to break. Assumes no memory of how we got here.

- **How to work on it (AI):** CLAUDE.md ← read this first
- **What / architecture / run:** README.md
- **Modem scope, real-modem results, protocol traps:** PROTOCOLS.md
- **Fonts, terminal, dialects and their traps:** FONTS.md
- **Sources and licences:** PROVENANCE.md, NOTICE
- **History:** DEVLOG.md, then DEVLOG_HISTORICAL.md (condensed: "How we got
  here", what the retired documents held that is nowhere else, then every older
  session as a digest)

Documents age HANDOFF → DEVLOG → DEVLOG_HISTORICAL. This file says what is true
now; when something here becomes history, it moves.

---

## Current status

**Every protocol in the menu works against a real modem.** Run
2026-12-01_16-09-27 (`tools/sip/test-all.ps1`, a Conexant V.92 USB modem through a
Linksys SPA2102 into `tools/sip/answer.js`): V.21, Bell 103, V.22, V.22bis, V.23,
V.32 (9600), V.32bis (14 400), V.34 (31 200, tx 33 600) and V.90 (49 333 down), with
V.8 and without wherever a protocol can start either way, V.42 with V.44 on V.22 and
up; every call connected, echoed, flooded exact and hung up. The owner has also
tested every protocol by hand in the browser. PROTOCOLS.md §0.1 has the table, the
setup and what the real modem needed.

**Against BinModem** (`tools/bridge/`, development only), every protocol it has
runs both roles, with V.42, on 2-wire lines, through noise, dispersion and a far
clock ±100 ppm off, with retrains and renegotiations where the Recommendation has
them. PROTOCOLS.md §10. BinModem is pinned at 623f935 (still the fork's HEAD).

**The modem.** V.21, Bell 103, V.22, V.22bis, V.23, V.29 (not in the menu), V.32,
V.32bis, V.34, V.90. V.32/V.32bis/V.34 have adaptive equalisers, timing and carrier
tracking, Viterbi decoding and an echo canceller on every call; V.34 runs every rate
2400–33 600 at three symbol rates, asymmetric, codes its transmitter as the far end
selects (32/64-state, Θ, shaping, precoder), and falls back a symbol rate when a
start-up fails; V.90's analogue modem learns the digital route (robbed bit, pad,
A-law). V.42 (LAPM) with V.44 or V.42bis runs on V.22 and up, ported from BinModem.
Every transmitter is at −10 dBm0 (`LineLevel.js`). 2-wire mode
(`config.modem.native.twoWire`, off by default) adds each end's echo and the line's
loss.

**Browser calls.** config/site.json's `webSkipV8Protocols` (shipped: Bell103, V21,
V22, V22bis, V23) and `webSkipV42Protocols` (shipped: those and V32, V32bis) decide
per protocol; the page names its choice in every dial and the server runs what the
dial says. The page echoes them as `AT+MS=<carrier>,<automode>,…` and `AT+ES=3,0,2`
/ `1,0,1`; typed, only those exact forms are accepted (an override is not built).
V.34 and V.90 always run V.8 (it is their Phase 1). The menu offers everything but
V.29, and V.34 as one entry at 33 600.

**Three ways to carry a call.** Modem (audio over the WebSocket, `modemFlow()`
backpressure); telnet bypass (`link:'direct'`, gated to listed boards and one dial
server-wide per interval, rate-capped at 128 kbps, all silent); and high-traffic
mode (`simulateModemAtSessions`: above the threshold the browser runs both modems
and payload is paced at the protocol's rate, with per-step floors and the board
dialled at `carrier`). Confirmed on the operator's deployment at threshold 1.

**The terminal.** ANSI/CP437 with outline and bitmap fonts, PETSCII 40 and 80,
ATASCII 40 and Amiga Topaz; a board's own font goes on at carrier from
config/altfonts.txt (which ships with no live entry), and the Aa button is a picker
for the call. `resetEmulation()` resets every dialect between calls. Desktop mouse:
select/copy, URL and menu-key clicks, right-click paste box. FONTS.md.

**Around it.** File transfer (XMODEM, -1K, YMODEM, YMODEM-G, ZMODEM, both
directions, confirmed against a real board; YMODEM-G offered with its caveat);
optional favourites sync through the user's own Google Drive (the server stores
nothing; confirmed on one device); `<synthlink-terminal>` embedding; a read-only
`/sysop` page (off by default); access/fail/summary logs; a "What's new" panel and a
pre-roll splash; strict config validation (any fault stops the server); DNS that
prefers IPv4 (`lookupWithDeadline()`).

**Test tools.** `tools/tests/` (94 files; `attest.js`, `dsptest2.js`, the `bm-*`
bridge harnesses, Playwright UI harnesses), `tools/bridge/` (BinModem), `tools/sip/`
(real modems over SIP; `sip-loop-check` without hardware). CLAUDE.md has the traps.

---

## Forward — next steps, by value

Ordered by gain for the work, highest first. Each says roughly how big it is.

**1. Quick, and each closes a real gap**
- **Licence header on `V34Mapper.js`** (code edit, minutes). It carries a BinModem
  port (`TRELLIS_CODES`, the energies, Table 11, from `trellis.rs`/`data.rs`) but
  its header says clean-room and names no BinModem commit (CLAUDE.md rule 7). Add
  the header as `V34.js` has it, and extend `V34.js`'s to name the pre-emphasis
  (`qam.rs`). NOTICE and PROVENANCE.md already list both. Check whether
  `V90Phase4.js`'s CP validity rule ("as BinModem's `Cp::from_bits`") is a port; if
  so, the same.
- **An `npm test` runner** (small). Discovers and runs `tools/tests/*.js`, reports
  totals, reports skips (no Playwright, no Rust, no lrzsz) as skips, not passes.
  Without it "every suite green" cannot be checked in one step, and it is the
  footing for item 2.
- **V.44 transparent mode tested per 512 characters, not per write** (small; ours
  and BinModem's encoder share it). `encode()` counts a whole write as arrived
  before encoding any of it, so a large incompressible write never goes transparent
  and expands about 12% (V.90 browser↔server: 48 kB random in one write, 46 kbit/s
  payload; in 1 kB writes, 49), and a write arriving while transparent goes out
  whole however compressible. Count characters as consumed and re-test every
  TEST_WINDOW. A board that sends large socket chunks pays it on every call.
- **Count a Phase 3 failure toward V.34's symbol-rate fallback** (small). It steps
  down only once Phase 4 was reached; one m61 call failed in Phase 3 at 3429,
  retried 3429 and later lost carrier.
- **The answer tone without V.8** (small, then a real-modem rerun). It is the forced
  path's: 1.8 s silence, 3.3 s ANS, and Te of 1 s (V.21, V.23) or 150 ms (V.22,
  V.22bis) where V.25 has 75 ± 20 ms. The shipped browser settings start V.21, V.22,
  V.22bis and V.23 without V.8, so this is on most default calls (PROTOCOLS.md §9's
  table). Rerun `test-all.ps1` after.
- **A typed V.8 / V.42 override** (small, main.js only: the server already runs
  what the dial says). Let `AT+MS=<mod>,<0|1>` and `AT+ES=3,0,2` / `1,0,1` (V.250
  6.5.1) set the choice for the session in prefs. V.34 and V.90 stay automode 1
  (`V8_REQUIRED`).

**2. The test suite and the comments** (the next planned target; medium, no
behaviour change). `tools/tests/` is 94 files and runtime code was about half
comment (CLEANUP.md's measurements are in DEVLOG_HISTORICAL.md's archive section). Targets:
runtime files at most 10% comment, harnesses at most 20% (CLAUDE.md rule 9). Fold
each scaffold family (`v34-*-check`, `v90-*-check`, ...) into one file **without
deleting an assertion**; add a shared `tools/tests/_assert.js` for new and touched
harnesses rather than migrating all at once; cut comment counterfactuals and
history to DEVLOG, restatements of the code, and reasoning a document already
holds; keep the one-line why and every ITU citation in `vendor/`. Run the whole
suite before and after each phase. Stale comments to fix on the way: `V34.js`'s
header block still lists "no precoder", "no non-linear warping" and "no Viterbi
decoder" as justified by a drift-free transport (all three now exist), and
`V22.js`'s header describes a pre-spandsp V.22bis class as "TESTING / NOT KNOWN
WORKING" and not advertised — check what that class still is before rewording.
Three comments cite PROTOIMPROVE.md, which is gone (its method is PROTOCOLS.md
Appendix A): `V34.js` (Figure 16 note), `V32Startup.js` (the transcription rule),
`tools/tests/v32-startup-check.js` (header). Rule 6 says comments cite no repo
document at all; about a dozen still cite HANDOFF.md or PROTOCOLS.md.

**3. Real-modem robustness** (medium each; the real modem already connects)
- **An answerer that does not know the caller skips V.8** (medium). After V.8 times
  out with no CM, Handshake's V.25 probe chain tries V.22bis, V.21 and Bell 103
  only, so a V.32, V.32bis or V.23 caller with automode 0 (`AT+MS=V32,0`) fails
  (run 2026-11-29_22-02-05). A real automode answerer listens for every caller's
  signal at once: V.32's AA (1800 Hz), V.22bis's USB1, V.21's and Bell 103's marks,
  V.23's 390 Hz back channel. Matters for a future SIP/dial-in path, where the
  answer side cannot know; `--v8 off` covers only the case where both ends know.
- **Review every protocol against BinModem for robustness and completeness** (the
  owner's request; medium to large). V.34 showed that each feature BinModem had and
  we lacked (full MP rate mask, asymmetric rates, symbol-rate fallback) surfaced
  only against hardware. Walk each protocol's procedure, recovery timers, rate
  ladders and fallbacks against BinModem's datapump and V.42 stack. Where to look in
  BinModem: `crates/dsp/src/qam/*` with `shaping.rs`, `equalizer.rs`,
  `qam/train.rs`, `echo.rs`; `crates/datapump/src/v32/` (`startup.rs`,
  `trellis.rs`), `v34/` (`receiver.rs`, `control/tests.rs` for its test line),
  `v90/` (`analogue.rs`, `dil.rs`, `ucode.rs`, `mod.rs`'s `POWER_LIMITS`); and its
  `docs/design/slow-modes/` and `v32-rebuild/`, which put measured numbers on every
  loop.
- **V.34 at 3429 is delay-sensitive** (investigation). Received at 33 600 with a
  113 ms round trip, at 4800 from about 133 ms; d-modem at 186 ms is received at
  21 600, and nothing on our transmit side of Phases 2–4 depends on the round trip.
  The fallback to 3200 covers it. Next measurement: the fallback off and `AT#UD`
  after each attempt, for the Conexant's own view of a failed 3429 training.
  Related, from the d-modem comparison: our 3429 rolloff (0.14; BinModem 0.1), our
  INFO1a choices for the far transmitter (d-modem asks pre-emphasis 6, max data
  rate 9, power reduction 1, offers 2743/2800/3000), BinModem's adaptive Phase 4
  TRN rule (answering, it ends TRN about 512T after the far end's — the length that
  failed here), and MP Type 1 (choosing precoder coefficients for the far
  transmitter, which needs a channel estimate: large).
- **V.32's trellis 9600 is judged too harshly** (medium). The first-rate choice and
  the retrain measure judge it on its own 32 points, √2 closer than the uncoded
  grid, so it gives up 9600 first although its code reads more (at 37 dB it read
  text exactly where the non-redundant mode garbled). Measure distance from the
  Viterbi path's guess instead; that reads high on V.32bis at 45 dB, so it needs
  its own calibration.
- **answer.js's threaded sender (`--tx-lead`)** costs N ms of round trip, which is
  what failed 3429. If host stalls come back, a lower-delay protection is wanted.
- **V.34's carrier detect has an absolute floor** (small, only on very noisy lines):
  RX_LO is a mean |x| of 0.006, and noise 40 dB down reads 0.007, so carrier never
  drops. A relative or adaptive floor if a line needs it.

**4. V.90 open items** (medium; V.90 already connects to the real modem)
- **Two SynthLinks with echo on the digital end do not connect** (the canceller
  finds no far echo); `block-budget-check` runs V.90 echo-free for that reason.
- **One early real call lost its upstream 0.3 s into data**; not understood.
- **Not done in §9.6**: CPs's silence form, and stepping down on its own.
- **An offset clock**: blocked on BinModem, whose analogue receiver falls back at
  DIL at ±100 ppm. Half-physical anyway: a real analogue modem loop-times to the
  network clock.
- **Telephony impairments**: a jitter buffer's slips and dropouts, and a codec
  waveform at our end (no SIP-delivered call has one). Discuss before building.

**5. Smaller protocol items** (low gain)
- **V.32/V.32bis §8, change of rate without a retrain**, either end. Set aside: no
  far end to hold it against (BinModem has none).
- **V.42 Break (8.13), multi-frame SREJ (8.4.5.2), T402/T403**: BinModem has none
  either. **Vendor CONNECT strings** (`CONNECT 28800/ARQ/V34/LAPM/V42BIS`): tabled by
  the owner (which styles, how selected, the default are the owner's to decide).
- **V.22 answering without V.8 on a 2-wire line** still hears its own guard tone in
  the anti-AA test, as a real automode answerer would need to filter.
- **Read Figures 2-1/2-2 of V.32bis for the training states' level.** BinModem's
  notes put A B C D at (−6,−2), (2,−6), (6,2), (−2,6), mean energy 40 against the data
  constellation's 41 at 14 400 and 42 at 12 000; `V32bis.js`'s `SU_GAIN` scales them
  to 41. To check, not yet a defect.
- **V.32's NT/MT on a line with delay** (127/64 T on the zero-delay loopback,
  146/109 T against BinModem): `bm-v32` with delay should see both grow by the round
  trip. The turnaround is scheduled on one sample clock, which the real-time pump
  lets drift ±48 T from the other.
- **Mismatched SynthLink ends** (a V.8 caller meeting plain ANS takes the `non-v8`
  fallback; a no-V.8 caller meeting ANSam waits it out) are tested only against
  BinModem (`bm-nov8`); only an old cached page against a new server would do it.

**6. Confirmations only the owner can make** (no code until something fails)
- **ATASCII against a live board**: typing (EOL, the backtick's inverse toggle —
  SyncTERM only shows that flag; bit 7 on typed keys is ours); the 80-column XEP80
  mode is not started.
- **PETSCII 40 on a real screen**: harnesses assert the face, not whether 0.8333
  reads right beside art cut at 0.75. Worth an eye on `wordbbs.hopto.org:64128`.
  **PETSCII start attributes**: SyncTERM's manual gives C64 40x25 0x6E and C128 40x25
  0xBD; `petscii40` starts on 15. Untouched pending the owner's research.
- **A multi-file YMODEM batch** against a real board (single files are confirmed;
  `?xferdebug=1` if anything misbehaves).
- **Drive sync between TWO devices**, and a delete propagating.
- **High-traffic mode under a real crowd**: the threshold path (N > 1) and a real
  spike are unmeasured, and nothing reports the CPU it saves (the sysop page counts
  bytes, not load).
- **The blank-terminal repaint is a mitigation, not a diagnosis.** It assumes a
  backing store discarded while the page was hidden. If the symptom survives on a
  real device, a lost atlas would present identically and need a rebuild, not an
  invalidate.
- Deferred UI: long-press / mouse-hold for the font picker on every board.

**7. Later, and only by decision**
- **D-Modem, through synthmodem only** (AGPL; nothing of it enters this repo).
  SynthLink ↔ synthmodem's D-Modem backend and BinModem ↔ D-Modem over SIP, per
  protocol, V.34 first. Lower value now that a real modem connects to everything.
  BinModem's own `run-dmodem.bat` already places calls to D-Modem at V.90, V.34,
  V.92, V.32bis and V.22bis.
- **V.92 — lowest.** What it adds to V.90: PCM upstream (up to 48 000 against V.34's
  33 600), Quick Connect (a second call skips most of training, about 3 s of 16 in
  BinModem), Modem on Hold (no use on a WebSocket) and V.44 (already done). On the
  browser path the gain is small: the upstream is keystrokes and uploads, and a few
  seconds off a second call. Its real value is completeness: the owner's Conexant
  is a V.92 modem. The cost is large: our digital modem would need a receiver for
  upstream codewords and our analogue modem a precoder and upstream encoder, plus
  the QC signals and V.92's Phase 1–4 changes. **BinModem has a V.92 in progress**
  at the pinned commit (`crates/datapump/src/v92/`, about 25k lines; the
  clause-by-clause reading and a 62-package plan in `docs/design/v92/`), BinModem to
  BinModem only, never against a real V.92 modem. It is the reference to port from
  if this is taken up, and its reading is a second reading (the clause decides);
  start where it started, with a spike that shows PCM upstream carries data. It
  needs V.8 capability bits and the fallback to V.90/V.34 upstream represented.

**Decided, not doing.** V.29 onto V.8 (`v29hd` exists as a mode bit, so the cost
is low, but V.29 is half-duplex with its own connect script; parked, not in the
menu). V.8bis (nothing here needs it). BinModem at run time
(its datapump builds for wasm32, and it is still a test peer and a reference only:
shipped code stays JavaScript). Fixing mobile backgrounding ending a modem call
(see the watch-out).

---

## Watch-outs when picking up

The ones about the modem are in their PROTOCOLS.md section; the ones about the
terminal, dialects and fonts in FONTS.md §12; the harness ones in CLAUDE.md. These
are the rest: the server, privacy, the page and embedding. The test for keeping one
here: would a session that did not know this break something?

### Server, bypass, simulated calls and the sysop page

- **`/status.json` answers "would a call dialled NOW be simulated", asker
  included.** The page reads it before pressing Connect, so the visitor holds no
  session yet; asking `_sessions >= at` instead answered "no" on an idle server
  configured to simulate every call, and the menu never took the hint. That
  shipped and was caught in deployment, not here — `uitest` stubs the route.
- **A simulated call is not a bypass call.** `simulated` and `direct` both put
  payload on binary frames, and that is all they share: bypass keeps its listed-
  board rule and its server-wide interval, a simulated call keeps the modem
  path's freedoms and pays the step floors instead.
- **The board is dialled on the `carrier` step.** Not at the dial message. Move
  it back and every board with a keypress timer loses the caller during their
  handshake.
- **Nothing in a simulated call is paced by the client.** The browser's local
  carrier makes it LOOK paced; the server's pacer is what makes it so. A client
  that skips its own handshake still waits out the floors.
- **The bypass rate cap must never drop a byte.** A dropped byte in a BBS session
  is a corrupted screen, and it would read as a telnet bug rather than as this. A
  pacer that cannot keep up pauses its SOURCE; anything that trims a queue
  instead is wrong however deep the queue got.
- **The rate cap is as silent as the dial interval.** No message, no status line,
  no close reason, nothing in the UI. `directtest` §4c asserts the absence.
  Telling a caller they are being paced hands them the calibration.
- **The bypass rate limit delays and never speaks, and it is GLOBAL.** Anything
  that reports it to the user — a toast, a status line, a different close reason
  — hands an abuser the calibration the silence is there to deny. Making it
  per-client would look more correct and be weaker: rotating addresses is the
  cheap half of the attack.
- **`trustedProxies` is attribution, not access control.** It decides which
  peers may speak for someone else through `CF-Connecting-IP`/`X-Forwarded-For`;
  it refuses nobody. Entries are addresses or CIDR blocks (v4/v6). A list where
  nothing parses trusts nobody, deliberately — a typo must not reopen spoofing.
- **`config/site.json`'s `blockedPorts` is the whole port policy.** There is no
  list in code to fall back on, so emptying it blocks nothing — and `directtest`
  reads the real file, so emptying it fails that suite.
- **`connectTimeoutMs` moved from `config/logging.json` to `config/site.json`.**
  A value left in the old file names the new one and stops the server.
- **Per-board dial counts are only kept for boards the directory offers.** The
  grand total counts every connect; a per-board key is minted only for a listed
  destination, and `counts()` is filtered again when served.
- **Refusing a concurrent request is not free: a 401 answering a credential
  that was about to verify makes the browser re-prompt.** That was the sysop
  panel asking for the password several times a day — two tabs (or a phone
  beside a desktop) polling a 5 s page collide inside one scrypt on every memo
  expiry. Same credential joins the verification; only a different one is still
  refused. Do not "simplify" that back to one slot for all callers.
- **`dayCounters.json` is a MIRROR, not a store.** It is adopted only if the
  stamp inside it is today's, and nothing else reads it; a missing, unreadable
  or stale file leaves the counters fresh, which is what happened before it
  existed. It lives in the LOG directory, not `cache/`, because `dir` is how a
  harness isolates itself — `sysoptest`, `httptest` and `directtest` boot the
  real `server.js` against the real config and would otherwise overwrite the
  operator's live counters. `prune()` only deletes stamped `KIND-DATE.log`.
- **The sysop routes are 404 when disabled, and that is the assertion.** Not 401:
  a 401 tells a scanner the route exists and is worth a wordlist, and the only
  visitors `/sysop` will ever have on an instance that has not enabled it are
  scanners. `sysoptest` pins it in both directions.
- **The sysop page is in `lib/`, not `public/`.** Everything under `public/` is
  served to anyone who asks, so a status page there would be world-readable
  markup however well the data route were gated. Moving it "where the other HTML
  lives" un-gates it.
- **The four `sysop*` keys default to off and absent means off**, which is the
  only reason an existing deployment upgrades onto this version without editing
  its config file first — `configload.js` is strict, and a required new key would
  stop every server that has not been touched. Any further setting here has to
  keep that property.
- **`sysopPasswordHash` is validated by `lib/sysop.js`'s own parser at boot**, so
  a password pasted in where the hash goes stops the server with a message rather
  than producing one that starts and then refuses the operator's own password.
- **Basic is worth what the transport is worth.** The credential goes up on every
  poll. Behind TLS or Cloudflare that is fine; on a plain-http origin it is in the
  clear on the LAN, and that is a deployment fact rather than something the code
  can fix.

### Privacy and Drive sync

- **Every GIS token request opens a popup, even `prompt: 'none'`.** Call
  `authorize()` only from a click or key handler, or from a path that already
  has a live token. On page load it is blocked and the visitor sees a browser bar.
- **`public/privacy.html` changes BEFORE the code does, not after.** The page
  says this server holds no user data, which is true of the design and is what
  the operator's whole position rests on. Anything that starts storing something
  server-side makes that page wrong the moment it ships, so the page is part of
  that change rather than a follow-up. Same for narrowing the logging: the page
  says IP addresses are recorded because they are.
- **`about.html` is a FRAGMENT and `privacy.html` is a PAGE.** about.html has no
  `<head>` and is injected into the ⓘ panel, so it cannot be linked to from
  anywhere outside this app — which is why the policy is not in it. Do not
  "tidy" the two into one shape.
- **The Drive sync stores nothing on this server, and that is the whole design.**
  No account record, no user table, no database, no cookie. Anything that adds
  one changes the operator's obligations from "keep a privacy page accurate" to
  "hold and secure other people's data", and GOOGLE-SYNC-SETUP.txt §12 is written
  on the strength of it being true. If it ever stops being true, that file has to
  change first.
- **The scope is `drive.appdata` and only that.** It is classified NON-SENSITIVE,
  which is the single fact keeping the operator out of Google's app verification.
  Adding `email` or `profile` for a nicer "signed in as" line would cost that,
  and the page has no use for either.
- **The GIS script is loaded on a gesture, never at page load** — the first
  press for a new visitor, the first click or key for one who opted in. A visitor
  who never opts in is never contacted by Google on this site's behalf. Moving
  the `<script>` into `index.html` would quietly undo that, and it is also what
  keeps the one flag stored locally a strictly-necessary preference.
- **`prefs.get()` must never await anything.** localStorage is the source of
  truth and Drive is a mirror; the whole uitest suite is expected to pass with
  `gdrive.js` stubbed to throw. A read that waited on the network would make a
  signed-out visitor's page depend on Google being reachable.
- **A missing `syncedKeys` must degrade to ADDITIVE-ONLY.** That array is the
  merge's base and the only thing that can tell "deleted here" from "never seen
  here". Without it the sole safe reading is additive, so the safe behaviour is
  the failure mode rather than a branch someone has to remember — a cleared
  localStorage or a private window lands there. Never invert that default.
- **A 412 from Drive is a conflict to RE-MERGE, not to force.** Another device
  wrote between our read and our write. `mergePrefs` is pure so the same merge
  can be re-run against the newer remote; forcing would silently eat that
  device's edit.

### The page

- **The splash gate reads `aria-modal` off the markup**, not one promise per panel,
  so any box (what's-new included) holds the rain and a new panel needs no wiring
  as long as it carries `aria-modal`.
- **The security notice is a zero-height strip after `#wrap`.** Its text is
  lifted over the terminal's gap, so it costs desktop nothing; mobile reserves
  its height in `fitTerminal()`. Given no side gap, it covers the corner.
- **A string reaching `modemWrite()` is TEXT and is encoded; a Uint8Array is
  BYTES and is not.** Two callers depend on the second — a menu-key click sends
  the cell's own byte, Alt+numpad names a byte by its number.
- **The heart is a STATE INDICATOR that opens a panel, not a toggle.** Wiring it
  back to `toggleFavorite` would take the guide search away from anyone on a
  call, which is the one place it could not be reached before. And the panel's
  Random must stay withdrawn while a call is up: it dials, and the destination is
  locked for the duration.
- **`renderer.cellAt()` is the ONLY pixel→cell mapping, and it lives there for a
  reason.** A hybrid font's columns do not share a pitch, so dividing by `cellW`
  lands on the wrong one wherever the edge table widened a cell; the table is
  rebuilt on every resize and font change, and a second copy of that arithmetic
  would go stale at the next Aa press. It is the inverse of what the selection
  overlay already draws from.
- **Anything a click acts on comes from `getDisplayCells()`, and anything that
  sends calls `snapToLive()` first.** Scrolled back, the live screen holds
  different text at the same row number, so a click reading it acts on something
  the user cannot see.
- **A menu key sends the RAW cell byte.** Decoding it to a character and
  re-encoding truncates anything above 0x7F — CP437's 0xB0 is U+2591, which
  leaves as 0x91.
- **A selection is dropped on any re-flow.** `fitTerminal()` does it: a re-flow
  rebuilds the screen from its own lines, so held coordinates stop meaning what
  they meant. Any other answer is subtly wrong.
- **`MS_COMMANDS` must name only options the menu offers.** A resolved `AT+MS=`
  sets the `<select>`, so a row with no `<option>` leaves the control blank and
  the next dial reads whatever it fell back to. That is why dropping V.29 and the
  V.34 sub-rates from the menu dropped their rows too, and why `AT+MS=V29,…` is
  now `ERROR`. The protocol code is untouched either way.
- **A `<select>` in a narrow grid is as wide as its longest option**, and
  `min-width:0` on the control does not help: the grid item is the LABEL, and a
  grid item's automatic minimum is its min-content width. Chromium happened to
  shrink it anyway; Safari does not. The two embed selects span the full row and
  the label carries `min-width:0`.
- **A long press promotes only while the browser says a pointer is still
  captured**, and the capture is held by `kbdEl`, not the key. Do not move it
  back to the button: touch captures there implicitly and `render()` destroys
  that button in the same handler, which is how a press nobody held got
  promoted. Absence of a cancel event is not evidence of a finger still down —
  a Set of pressed ids cleared from those events was tried and made it worse,
  because one missed release poisoned every tap after it.
- **A greeting registers with the splash gate where it DECIDES, not where its
  fetch lands.** The Connect prompt registers as `shared` is parsed, because
  `maybeAutoConnect()` runs only once `/bbs.json` is back and a visitor with no
  `?connect=` has nothing to do with that fetch — gating there holds the rain
  over an already-up page whenever the directory is slow. With a shared link and
  a fetch that never settles the prompt never opens and the splash stays:
  accepted, the page cannot dial in that state either. `SplashScreen.hold()`'s
  120 s cap is the only backstop, since `hold()` cancels the blind timers.
- **A new on-screen key KIND must be added to `kbdmodtest`'s skip list.** Every
  key is asserted to send bytes; `cycle`, `mod`, `alt` and now `goto` are the
  exceptions, and a fifth kind fails there rather than at the keyboard.
- **Backgrounding a mobile browser ends a modem call, and this is NOT being
  fixed.** A stall watchdog that named the cause was built, fired on desktop at
  times unrelated to a backgrounded page, never fired on a real Android
  backgrounding, and has been reverted — a watchdog cannot tell a frozen page
  from a busy one, and no threshold changes that. Not a bug to re-open, and not
  an oversight: README.md states the behaviour for users, DEVLOG.md has the
  attempt. The `repaintAll` handlers on `visibilitychange`/`pageshow` are a
  DIFFERENT fix (a blank terminal after backgrounding) and stay.
- **`isSentinel()` is the one predicate for an option that is not a
  destination.** Adding a `@`-value without it puts that string into `#host` by
  way of renderBBS()'s "adopt what's displayed" branch.
- **The bus must never be left unattended with a sound in it.** `_pump()` zeroes
  the span ahead before reading it out; without that, a ring with nothing writing
  to it replays its own contents every `BUS_LEN`. Any clip must also be shorter
  than `BUS_LEN` or it wraps and overwrites its own head in `_mix`.
- **Whichever destination control is on screen is the one that gets dialled.**
  `connect()` reconciles to it first — `commitHostPort()` in manual mode,
  `commitBBSSelection()` in directory mode. The second is not optional: re-picking
  the option a `<select>` already sits on fires no `change`, so a dropdown left
  showing a board that is not the destination will keep showing it. Assert on the
  DIAL MESSAGE, never on the controls, and note that Playwright's
  `selectOption()` fires `change` where a browser would not.
- **Gesture ownership is ONE predicate, and splitting it has been tried.**
  `gesturesFree()` — both switches off — is the whole rule. Handing the pinch
  back on the zoom setting alone (`touch-action:pinch-zoom` while scrollback is
  on) was implemented, passed in the harness, and did nothing on a device; it
  was reverted rather than left in. Anyone attacking this again should start
  from a real device, not from the predicate.
- **`fitBar()` measures at the width the column WILL GET, never at its
  max-content.** A wrapping flex container's max-content width is not the width
  its row needs on one line: `#dest`'s children are sized in percentages, which
  contribute nothing to intrinsic width, so clearing the override measured the
  column ~140 px short, the row wrapped *inside the measurement*, and that
  wrapped line became the pin. The header then kept a second row on a window
  with hundreds of spare pixels beside the scope. Any small width change could
  cross the threshold — a manual host:port field in place of the dropdown,
  Connect widening to Hang up. The measurement width is now the bar's content
  box less the gap and the scope's reserved min-width.
- **An Alt shortcut CLICKS the real button.** Not the handler behind it: each of
  those buttons owns state only its own click handler maintains (toast,
  persisted pref, cycle position), and a disabled button must stay inert from
  the keyboard too.
- **Don't reach for `isFormField()` to gate a keyboard shortcut.** It counts a
  BUTTON as a form control, which is what has focus right after you press one —
  a shortcut gated on it is dead from the first toolbar click onward.
- **The splash's reveal must stay script-free.** Poster + CSS animation +
  `autoplay`, with the still inlined in the document. Anything that makes the
  video's appearance depend on an event, a class or a fetch puts it back behind
  the delay it exists to hide — and a missed one-shot event leaves the splash
  stuck on its still frame with a good video playing invisibly beneath it.
- **`transitionend` BUBBLES, and the splash has two opacity transitions.** A
  removal listener on the container that does not check `e.target` is woken by
  the video's own fade and removes the splash on the spot: measured at 338 ms,
  with the 3s fade never running. The child fade is now an animation, so the
  hazard is dormant rather than gone.
- **The splash video is served with NO Cache-Control, and putting one back
  needs more care than it looks.** It went out `max-age=604800, immutable` for
  one revision and any browser that had been to the site before then showed the
  still frame and never played: a 206 cached under an immutable entry with no
  validator can be reused as though it were the whole file, and two bytes of MP4
  never play. Incognito was fine throughout, which is what made it look like a
  code change rather than a cache. Nothing could revalidate or bust it either,
  so the bad entry outlived the deploy that caused it and a rename was the only
  way out. Media caching belongs to the CDN in front of this. The byte-range
  answer is unrelated and NOT optional: Safari probes `bytes=0-1` and treats a
  200 as ranges-unsupported, which on iOS is a video that never plays and
  nothing logged.
- **"SynthLink" inside a link to the project's repository is not a hard-coded
  brand.** `sitetest` exempts it structurally — upstream attribution must
  survive a rebrand, while the tab title and panel copy must not. The name
  anywhere else in a served `.html` still fails, which is the point.

### Embedding

- **An embed must never be handed telnet bypass.** Bypass is one dial
  server-wide per interval and the delay is silent, so an embed dialling through
  it would queue behind every other embed anywhere with nothing said. The
  wizard's speed menu clones the header's and drops `direct`; `embedtest`
  asserts the omission against the real menu in `index.html`.
- **The embed snippets are MARKUP, not links.** `embedAttr` escapes them, so the
  query separator is `&amp;`. A raw `&` is invalid in an attribute and some
  parsers swallow what follows, which loses the speed and the connect mode
  silently — and correct-as-text, wrong-as-markup is exactly what a unit test
  cannot see.
- **A harness that serves the host page from the app's own origin is not testing
  an embed.** Same-origin hid the module/CORS failure completely: the snippet was
  correct, the file was 200, and the script simply never executed anywhere but
  the harness. `embedhosttest` serves `embedder.test` and `bbsdial.test` for that
  reason, and anything added there should keep the two apart.
- **The element copies its attribute VALUES into the query verbatim**, which is
  what "no second parameter vocabulary" buys and also its one trap: the wizard's
  mode names (`prompt`, `none`) are NOT query values, and `connect="prompt"`
  would reach `parseShareParams` as an unrecognised — therefore falsy — value and
  silently never prompt. `embedConnectValue` is the one mapping; it shipped wrong
  for a day and `embedtest` now pins it.
- **`<synthlink-terminal>` has no method and no event, deliberately.** Both mean
  `postMessage` and a message contract to version, and no embedder has asked. The
  attribute surface is the whole product; `embedtest` asserts the absence.
- **Anyone may embed, and that is a decision rather than an omission.** Nothing
  sends `X-Frame-Options` or a CSP `frame-ancestors`, which is why embedding
  needed no server change at all. If an operator ever wants to restrict it to
  named partners, `frame-ancestors` is the single lever — and adding it silently
  breaks every existing embed, so it belongs in `config/site.json` beside the
  other operator choices, never hard-coded.
- **Embedded dials merge into the public `bbsstats` totals**, per-board counts
  and the idle status's "dials total from all users" alike. They are dials, so
  that is defensible — but it changes what those numbers mean once an embed sees
  real traffic, and nothing separates them after the fact.
