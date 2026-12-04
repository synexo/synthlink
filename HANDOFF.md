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

**m24 on the real modem** (`test-full.ps1`, 2026-12-03): clean 33/33, outbound 15/16,
Netstalgia 3/3; V.22bis retrains 4/4. What failed is fixed or listed below (DEVLOG,
m25): V.32/V.32bis retrains hung up on the lost-carrier watch (109 now held through
a retrain); our V.32/V.32bis call modem cancelled no echo through an ATA (the search
now waits for TRN's echo; a retrain keeps the taps); V.34 at 3429 that the Conexant
read as 16 800 or 21 600 now steps down a symbol rate on its retrain.

**m25 on the real modem** (2026-12-03): m24-check 7/7, internet 24/25, outbound
15/16, degraded 23/27. Fixed in m26 (DEVLOG): V.34 under noise never found the first
S̄ when the caller declared MD; V.90 under noise rejected a PP fit of 0.016; V.22's
V.42 detection gave up before a late caller's ODP. The rest are the line's or the
Conexant's (below). **m26 is not yet on the real modem.**

**m24 (now run).** V.22bis's §6.4 retrain (both ways, against
libv90modem too), V.32bis's §8 rate renegotiation (against libv90modem's responder,
and ours both roles) and `retrain()`, and a lost-carrier hangup after 1.4 s for every
protocol below V.34 but V.29 (PROTOCOLS.md §1, §3, §6). V.23's carrier detector is
§8.4's, −43/−48 in each channel's band; it was −27 for the 75 bit/s channel (§2).
The V.22bis answerer's
start-up S1 is now the clause's 100 ms (it was 80). `tools/sip/plans/m24-check.txt`
runs each against the Conexant: answer.js has `/retrain` and `/reneg BPS`, and
runtests.ps1 a fifth plan field of mid-call steps (`ATO1` has the modem ask).
answer.js also takes `--rx-gain` and `--noise` (seeded; replay.js reads them back),
for `plans/degraded.txt`; `test-full.ps1` runs the whole real-modem batch.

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

**SIP (SIP.md).** Built, off by default (`sipEnabled`), passing on loopback, not
yet on a real modem or provider: inbound callers answered by our modem with a
plain-ASCII board menu, entering server.js's own session handler as a
`VirtualSocket`; and boards reached by a SIP dial string
(`sip:<number>@<server>;user=;pass=;domain=;proxy=;tcp`) from the page, `ATDT` or
the SIP menu, with digest login, our modem calling. `tools/sip/dial.js` places one
call to a real provider from the owner's machine. Real results: inbound on the LAN works (V.90 49 333); outbound to Netstalgia works at
V.34 31 200; outbound V.90 to Netstalgia is tabled (its JM withholds PCM; V.90
works against its library locally, `lv-v90`). A jitter buffer slaved to the far
clock now sits on every SIP leg (`sipJitterBufferMs`, 60 ms): over a simulated
internet line with jitter past Rtp's 3-packet reorder window (`lv-v90` §7, 200 ms)
V.90 carries 32 kB with it with no packet late, where without it Rtp drops about a
fifth of the packets and the call rarely connects; within the window (§6) both pass.
Not yet tried live.
Our V.34 receiver (V.90's upstream too) rides out a lost packet: a run of one
constant tiny value inside a burst is a dropout, held for up to 40 ms, teaching
no loop and giving marks (`DROP_MIN` in V34.js); `bm-wan` v34-in at 1 % loss
toward us carries 32 kB exact where it never connected before. V32.js and
V32bis.js do the same, and their answer modem retrains when R1 goes unanswered
for 6 s; bm-wan v32bis-in/out and v32-in now pass on the 60 ms line. The real modem
across a simulated internet: see Forward, 3. A SIP dial from the page now offers
the speed menu's modulation (SIP.md §4, 6b: `ModemLeg.callOffer`), checked through
server.js (sip-server-check 2c), against answer.js (sip-loop-check `V32bis:menu`)
and against BinModem with and without V.8 (bm-wan `menu-*`).

**Test tools.** `tools/tests/` (94 files; `attest.js`, `dsptest2.js`, the `bm-*`
bridge harnesses, Playwright UI harnesses), `tools/bridge/` (BinModem), `tools/sip/`
(real modems over SIP; `sip-loop-check` without hardware). CLAUDE.md has the traps.

---

## Forward — next steps, by value

Ordered by gain for the work, highest first. Each says roughly how big it is.

**1. Quick, and each closes a real gap**
- **Run `test-full.ps1 -Sets degraded,internet,outbound` for m26** (a run). Expected:
  degraded "V34 noise −50" and "V90 rx −10 noise −50" connect; "V22 sim loss 0.5"
  connects with LAPM. V.90 at 0.5 % loss (degraded 27, internet 08) is still
  expected to fail (below).
- **V.34 walks into data without the far MP** (medium). When `START_RETRAINS` is
  spent, `_startupTimeout` returns false and Phase 4 goes on through MP′ and E at our
  own rates; the Conexant hung up (degraded call 23, −10 dB with −50 dBm0 noise). A
  modem would step a symbol rate down or give up. Needs a reproduction first. In
  m25 the same call's Phase 3 failure was the MD case (fixed in m26); see whether
  the m26 rerun still walks into data.
- **V.32bis renegotiation back up to 14 400, once in two, lost the Conexant** (m24
  call 06; call 05 and libv90modem pass). replay.js does not feed answer.js's
  mid-call commands, so it cannot replay it; teaching it to (from call.log's
  `/reneg` lines) is the first step.
- **V.90 under 0.5 % packet loss across the sim** (degraded 27, internet 08: read,
  not fixable here). Both reach Phase 4, and the Conexant retrains there and hangs up
  about 40 s in, as "V.90 through lost packets" below. In V.90 the analogue modem
  chooses V.34 or V.90 (INFO1a bits 37:39), and the Conexant chose V.90 each time.
  A server-side fallback would need a non-standard INFO0d or a V.8 restart.
- **Outbound "V.8 ladder to a V.32bis answerer" (m25 04, still failing).** Our
  receive is clean after our retrain, even at 7200; the Conexant cannot read our
  transmit in the V.8-started V.32bis call (the same call without V.8 passes).
  About 66 ms into data it sent a rate sequence (14 400) ×8 and E with no preamble,
  which §8 does not describe. A watcher that read those R/E changes was tried and
  dropped (no gain). Next: compare our V.8-path V.32bis transmit with the non-V.8
  path's (level, timing of the first TRN, the echo canceller's state at data).
- **Why the Conexant reads our V.34 at 3429 poorly** (a study). It asks 4800 or a
  marginal rate of us at 3429 and 31 200 at 3200; the fallbacks route around it.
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
- **The 2026-12-03 runs: four fixes to confirm** (high; reruns only). Inbound
  run 2026-12-03_09-24-35 (`plans/m17-check.txt`) and outbound
  run-out-2026-12-03_10-18-35 (`test-outbound.ps1`). Each fix is replayed from the
  run's own audio (PROTOCOLS.md has the detail):
  - Outbound #4, V.32bis after V.8: the Conexant's answerer sends no S or S̄, so
    our caller trained on noise. It now acquires on TRN's A/C segment
    (`V32Startup.trnAxis`). Rerun test-outbound #4.
  - Outbound #10, V.23 (CONNECT 75): characters slipped through the ATA's uneven
    edges and 3 dB tone tilt. The FSK framer reads the bit's centre by a vote and
    balances the tones. Rerun test-outbound #10.
  - Inbound V23C rows (5, 6, 14): the V.23 caller stays silent through our answer
    tone and our probe chain had no V.23. Handshake now listens on past V.8's
    timeout and probes V.23. Rerun those rows.
  - Inbound row 27 (V.34, delay 250, 433 ms round trip): we retrained 30 ms before
    the Conexant's J. The J deadline is now 2800 ms plus two round trips. Rerun.
  - The Conexant showed a leading '?' at 75 bit/s, from our start-up (not fixed).
  - Outbound V.90 through sip2sip (capture 2026-12-03_17-01-32, m18) stuck in
    Phase 4: a zero symbol ahead of the far end's Ri made our analogue modem skip
    R̄ and send CPt for ever. Fixed (V.90 traps in PROTOCOLS.md); rerun that dial.
    Then, against libv90modem's analogue modem: R/R̄ read five of six, TRN2d counted
    from R̄, and a start-up deadline (15 s plus five round trips of INFO1a, then a
    retrain) where a stuck Phase 4 used to sit until dial.js gave up.
    The DIL reader now steps over a spoiled group or a lost packet in place (it
    used to lose its place until the DIL came round again). The analogue modem
    now has libv90modem's data-mode line watch (down on noise, retrain on a
    collapse or a level step, back up after), and a retrain that stalls in its own
    start-up retrains again (m23; PROTOCOLS.md V.90 traps). Not yet seen on a
    real line: a watch renegotiation or retrain in a sip2sip or ATA log is worth
    a capture.
    V.34 against libv90modem's: a lost S̄ in renegotiation is now answered after
    300 ms, and a step down leaves 3 dB to spare (retrain at the lowest rung).
- **libv90modem's analogue V.90 against our digital modem** (medium; `bm-wan`'s
  v90-in, or the scratch lockstep in DEVLOG). Past the Jd fix it reaches Phase 4
  and then designs no downstream constellation from our DIL and TRN2d
  (`V90A_ERR_RATE`, a cleardown CP). The Conexant and BinModem's analogue modems
  connect to ours, so it is our DIL/TRN2d as libv90modem reads them, or its
  reading: compare its DIL analysis on our probe with BinModem's.
- **The real modem across a simulated internet** (medium; next: the owner runs
  `tools/sip/test-limits.ps1` once per ATA setting, then `-Compare`, to settle the
  settings we advise callers: Netstalgia's are Network Jitter Level "very high",
  Jitter Buffer Adjustment disabled). It climbs one impairment at a time per
  protocol (jitter toward the ATA, jitter toward us, loss, burst, delay) to the
  first step that fails twice, then plays six typical lines (assumed figures, in
  the script). Run 2026-12-02_19-52-54 (m11, "high"): everything realistic passed;
  only reordered jitter toward the ATA failed, and calls 01 and 02 never reached
  answer.js (the ATA still restarting). Run 2026-12-02_17-00-10 (m9,
  per-packet jitter both ways) and run 2026-12-02_17-47-40 (m10, the split plan):
  - Jitter toward us passes everything, reordered or not: our buffer holds it.
  - Jitter toward the ATA (`dir=tx`) fails V.90 (in order and reordered) and
    V.34 (reordered); in order, V.34 connected. Two calls each, so not yet firm.
    That direction is the caller's ATA buffer, not ours. Run 2026-12-02_18-40-58
    (m11) repeated it with our side spotless in every call (0 gaps, 0 late, 0
    reprimes). The owner's SPA2102 has Jitter Buffer Adjustment disabled and
    Network Jitter Level "low": a small fixed buffer, which 40 ms of jitter
    toward it overruns. V.90 then never got INFO1a after our INFO1c (the
    Conexant could not read our L1/L2 through it); V.34 connected at 9600 to
    14 400 upstream of us and dropped. Next experiment: Network Jitter Level
    "high" or "very high", or less jitter toward the ATA (`dir=tx`, 10 to 20 ms).
    What we control there is our sending: block-budget-check passes (slowest block
    9 to 18 ms), but a stall delays our packets toward the ATA too.
  - Our own buffer collapsed in two V.34 calls (07, 08): a ~350 ms host stall at a
    step-down retrain (the modem's phase times show it), then the catch-up played
    before the queued packets, so the playout ran ahead of the stream and every
    packet after was late, 15 s of silence to the silence hang-up. Fixed in m11:
    the tick's catch-up runs after pending I/O (setImmediate) in ModemLeg and
    answer.js, and a late packet into an empty buffer reprimes it (JitterBuffer,
    `reprimes` in the log). The stall's cause is not found: watch for it.
- **Long round trips** (high; rerun on the real modem). The limits run "high"
  passed every call with a measured round trip up to 253 ms and failed every one
  from 273 ms (delay +100, "another continent"). The echo canceller searched for
  the ATA's echo only out to 256 ms; replays of 063 (V.34) and 022 (V.90) found
  nothing there (score 0.02, taps dropped). Its reach now follows Phase 2's
  measured round trip (`setReach`), and V.90's digital modem waits a round trip
  before reading the far end's burst. The same replays now place the far run
  (2183 and 2263 samples) and cancel 28 and 24 dB. `bm-wan` v34-hybrid-long
  (150 ms each way) connects at 33 600; without the change, 12 000. V.90 is not
  proven: in the real 022 call V.42 reached SABME and then the Conexant retrained,
  which echo alone does not explain. Next: rerun the delay steps (both protocols),
  and for a V.90 failure take `AT#UD` straight after.
- **V.90 through lost packets** (high; the 2026-12-03 run settles it as the
  line's). Inbound rows 34 to 41 (0.5 % to 1 % loss, bursts): each 30 ms loss in
  Phase 3/4 or in a renegotiation makes the Conexant retrain, and it hangs up about
  55 s in (AT#UD 60=1, 20=FF). At 0.5 % each way about 12 % of attempts get through
  clean. Row 39 connected and lost its renegotiation to three drops (019 again).
  V.34 passed the same loss. Advice: V.90 needs a loss-free path. Open: a V.90 to
  V.34 fallback after repeated loss failures, and 019's recovery. History: The limits run
  failed V.90 at 0.5 % loss and burst 2 in two ways. 017: a far retrain in Phase 4,
  then a packet lost on the far end's INFO1a. Our digital modem waited for it for
  ever, because V.90 had turned off V.34's start-up retrain and put nothing in its
  place. Fixed: a start-up timeout in V.90's Phase 2 to 4 is now V.90's own retrain
  (`_startupRetrain`, at most two a call, counted across fresh instances);
  `v90-retrain-check` blanks INFO1a and needs the retrain to connect, and its
  control without the retrain does not. 019: a renegotiation in V.42 setup lost
  its E (§9.6.1's timeout), our retrain began, and the call never came back, with
  nothing logged for 23 s. Not reproduced: its capture has no WAVs. Next: the
  loss and burst steps again, with WAVs for any V.90 failure.
- **The rough line in bm-wan is our buffer's size** (low). v34-rough (150 ms,
  80 ms per-packet jitter, 2 %, -100 ppm) behind a 60 ms buffer: 38 late packets,
  5 reprimes, no V.42. With `jbMs` 120 it connects at 33 600 both ways and moves
  16 kB exact. Jitter toward us past `sipJitterBufferMs` is a setting, not a modem
  fault: what test-limits' jitter-us ladder measures on the real modem.
- **bm-wan's 512 kB calls move nothing either way** (low; a harness limit, as on
  m9): the harness writes the whole payload at once, and so does bmpeer's
  `--bulk`. 256 kB moves. Feeding by `txPending` stopped our sending entirely,
  which is itself worth a look before trusting backpressure on a SIP board.
- **libv90modem's analogue V.90 at 0.5 % loss** (`bm-wan` v90-in): still fails,
  `V90A_ERR_RATE`, the item above.
- **The speed menu and AT+MS on a SIP dial, and the calling side's automode**
  (built; rerun on the real modem). The menu's choice is the modem's highest and,
  with V.8, everything below it is offered (`callOffer`); V.8 and V.42 follow the
  site's lists, and the shipped V.42 list no longer holds V.32 or V.32bis. Typed
  `AT+MS=<carrier>,<automode>,<min>,<max>` overrides for the calls that follow.
  A board without V.8 answers with plain ANS: V8Sequencer now tells it from ANSam
  by the 15 Hz modulation during Te, sends no CM, and Handshake's AUTOMODE state
  (`AutomodeListen`) starts what it hears after ANS. `v8-skip-check`'s automode
  cases; `bm-wan` menu-v34-nov8 (V.34 chosen, a V.32bis board without V.8). Not yet
  on hardware: an outbound call to a board behind a real modem with V.8 off, and
  ANSam from a real answerer (a misread would cost every V.8 call its CM).
- **V.32bis against a V.32 modem** (built, Table 5/V.32bis Note 1;
  `v32bistest`). Before it, our V.32bis and V.32 met at 9600 on different
  codes and passed nothing. Not yet on hardware: a real V.32-only modem (1988-era,
  likely without trellis) called and answered.
- **An answerer that does not know the caller skips V.8** (built; rerun on the
  real modem). While it waits for CM our answerer listens (`AutomodeListen`,
  role 'answer') for AA (1800 Hz: V.32bis, which takes V.32 by Table 5's Note 1)
  and for a bare V.21, Bell 103 or V.23 mark (980, 1270, 390 Hz with nothing at
  its space, so V.8's CI and CM, which are V.21 data, never count), and starts
  that. Silent callers (V.22, V.22bis) still meet the V.25 probe chain. Our V.32 and
  V.32bis callers without V.8 also never sent AA to ANSam: the answer-tone hold
  reset on each of ANSam's 450 ms phase reversals; it now bridges 20 ms dips.
  `v8-skip-check`'s answerer cases; its control, the listener deaf, fails a V.32bis
  caller. Not yet on hardware: `tools/sip/plans/m17-check.txt` (runtests.ps1) dials
  in with each automode-0 modulation; `tools/sip/test-outbound.ps1` dials out to the
  Conexant answering through the ATA, and to Netstalgia.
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

### SIP

- **An inbound SIP caller is a session like any other.** `lib/sip/inbound.js`
  hands server.js's `wss` 'connection' handler a `VirtualSocket` per board dialled,
  so maxSessions, the address and port policy, per-board caps, idle timers, logs
  and the sysop page all apply from the same code. Anything added to the web
  session path reaches SIP callers too; a `ws.` call the VirtualSocket lacks
  breaks them (it has send, close, pause, resume, readyState, OPEN).
- **A SIP board is not telnet.** No IAC escaping and no negotiation toward it
  (`sipDest` in server.js); a telnet board reached BY a SIP caller still gets both.
- **The SIP password lives in `sipDest` for one call and nowhere else.** `host`
  is rewritten to `sip:<number>@<server>` before anything logs it; the page
  remembers `SipDial.redact()`'s form and offers no share link for a SIP
  destination. `sip-server-check` greps the run's log lines for the password.
- **RTP goes only where the address policy allows, or back to the SIP source /
  the latched sender.** A caller's SDP naming a third party's address gets
  nothing; an ATA on the LAN (a private address) works because it is the source.
- **Our SIP modems are clocked by the far end's packets.** Two of ours facing
  each other with nothing real between them free-run; never "fix" that in the
  modem, a gateway always has a clock.
- **`lv-v90` §6 fails under CPU load, and did before 6b.** Four busy-loops beside
  it fail about 2 runs in 12, at m15 and now alike: libv90modem passes Phase 2,
  then ends in Phase 3 training (`ANS_FAILED`). The harness is real time, so a
  starved event loop lets the jitter buffer run dry. It also fails idle, less often
  (about 1 run in 5 by the end of the session; m15 was compared under load only).
  Rerun before calling a failure there a regression; the cause is open. Its
  signature (seen 3 times in about 16 calls on 2026-12-03): "ours V90", 754 gaps
  (120 640 samples), far clock pinned at −500 ppm. The gaps are the peer gone
  silent after its Phase 3 failure, not our buffer: §7's harder line passes beside it.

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
