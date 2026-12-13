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
Conexant's (below).

**m26 on the real modem** (2026-12-03/04): m24-check 14/15, internet 23/25, degraded
25/27, outbound 15/16. Fixed in m27 (DEVLOG): both V.90 losses (degraded 27, internet
08) were the Conexant asking for V.34 in INFO1a on a retrain, which our digital modem
ignored; it now carries on as a V.34 call modem (§9.2.1.1.8). V.32bis §8 renegotiation
could leave our R4 on the line for good (m24-check 05). V.32bis across the internet
lost two flood lines to a V.42 detection that gave up before the caller's ODP
(internet 21): T400 now waits out the measured round trip. Read, not fixed: outbound
04 (worked around in m36) and degraded 09 (the line's).

**m27 on the real modem** (2026-12-04): m27-check 19/19, outbound 5/5. The V.90 →
V.34 fallback ran three times (V.90 rows 2, auto rows 4 and 6) and carried each call;
the three `/reneg 9600; /reneg 14400` calls passed. Outbound 04's case (the V.8
ladder to a V.32bis answerer) passed: it renegotiated to 12 000 during V.42
detection, and our CONNECT named the start-up's 14 400 (fixed in m28: CONNECT names
the rate when V.42 settles). The script's "no reply" to `/stats`, `/retrain` and
`/reneg 24000` was partly runtests.ps1 (it waited for "asked" from /stats) and partly
our LAPM: a reply cut by the retrain was resent 38–60 s late (fixed in m49).

**Outbound 04, found and fixed (m32).** A real Conexant answering after V.8 slips its
transmit clock one 12 kHz sample (0.664 of ours) about 165 symbols into data, on every
call at every rate and TRN length; our receiver had no way back from a step (m30–m31's
capped and TRN runs, 14 calls). V.32bis now runs BinModem's loss watch and dense resync
in data (`Resync.js`, PROTOCOLS.md §6). Every capture replays back to 0.08 within about
0.1 s; `v32bistest` holds it with a negative control. On the real modem (m32's run) it
caught the slip every time; 13 of 14 outbound V.32-family calls passed, the one loss a
§8 renegotiation the Conexant asked for and then missed our R5 in (fixed in m36).

**m36.** V.32/V.32bis fall back rather than collapse
when the far end cannot read a rate (outbound 04: after V.8 the Conexant cannot read
our 14 400; read test-full's `bulk` set for calls settling at 12 000 or 9600). V.42 takes the
terminal's writes as one stream: LAPM cuts I frames to N401 as they go out, the
compressor runs at transmit time and flushes only when nothing more waits, and the
XID's agreed N401 and k now apply (they never did; we offer the defaults). A new
site list, `webSkipCompressionProtocols`, runs a browser call's V.42 without
V.42bis or V.44; the page shows it as `AT+DS=0` / `AT+DS44=0`.

**The 2026-12-04/05 real-modem batteries:** m36-check 9/9, clean 33/33,
internet 25/25, m24 15/15, degraded 25/27, outbound 19/20; Netstalgia V.22bis and
V.32bis, V.8 and not, 5/5 by the board's screens (the script's verdict was fixed
after). What failed, read in DEVLOG (m42): degraded 12, our V.22bis answerer
waiting for a SABME for good (fixed: it falls back after N400 + 1 T401s); degraded
24, a V.34 renegotiation on a lossy line still retraining at `/bye` (the line's);
outbound 04 again. The `bulk` set passed 3/16: its no-V.42 rows were the rig's RTP
stall (now avoided, PROTOCOLS.md §0.1), and after V.8 the Conexant still cannot
read our 14 400: m36's fall-back works (AT#UD: final 12 000, 9600 or 7200), but
V.42 never comes up at 14 400 and the damage before the step down shows. A rerun of
`bulk` is next, to see what is left once the rig's stall is gone.

**The 2026-12-05 battery and m49.** Clean 33/33, internet 25/25, m24 15/15 (with
"no reply" rows), degraded 24/27, outbound 19/20, bulk 6/16, Netstalgia 3/3. Read
by replay and fixed (DEVLOG, m49): m24's "no reply" to `/retrain` and `/reneg` was
our LAPM restarting T401 on every poll that acknowledged nothing, so a frame lost in
the retrain waited for the far end's next data; degraded 21 was our V.32bis answerer
sending R3 for 43 s to a Conexant that never heard it (now a retrain after 12 s of R3
without E, or R2 without R3). dial.js now logs host stalls and RTP arrival gaps of
100 ms or more with their time, to tell the bulk rows' RTP stall (every `--ec off`
call, never one where our V.42 ran) from the network. Read, not fixed: outbound 04
(the Conexant at 7200 still decodes our idle as garbage; our receive was exact),
degraded 27 (a retrain spent the `/bye` wait) and degraded 09 (the third time: no NO
CARRIER and an empty AT#UD). `tools/sip/plans/m49-check.txt` reruns the cases.

**A second modem: the CX93010 (2026-12-10, m50).** The V.92 Conexant died. Its
replacement, a USB CX93010 at factory defaults on the same SPA2102, ran the clean
plan on m48's code. Three of our faults showed up, and all are fixed (DEVLOG, m50):
- V.44's encoder overran the agreed history. The CX93010 offers N8 = 1024, so
  every V.44 flood ended in DISC: V.22bis automode, V.32, V.32bis and V.34.
- Our V.22 answerer without V.8 failed the anti-AA test against its own guard
  tone's echo, because the line's return loss is about 15 dB against 28 before.
- A V.90 dial against a modem without PCM chose nothing after V.8.

A fourth followed from row 30: a V.34 Phase 3 that draws no J at 3429 now steps
the symbol rate down, as a Phase 4 failure already did. Read, not fixed: V.23's
first bytes garbled on the modem's side (rows 18–21), V.22bis without V.8 never
seeing the caller's 2400 ones (15/16), and row 30's third try stalling in B1. All
are in the forward list. The old modem's final captures (run
2026-12-05_15-48-27) replay through the new code as the regression net for a
modem that can no longer be tested.

The m50-check run on the CX93010 (2026-12-10_18-11-19) confirmed the fixes. Every
flood passed, V.22 and V.22bis came up with LAPM / V.44, and the V.90 rows ran
V.34. It found one more fault, fixed: a late XID answer rebuilt our V.44
compressor mid-stream (V.22 row 1). It also left the release item below, and
every V.32/V.32bis/V.34/V.90 call still lacked NO CARRIER after `/bye`.

**The m67 battery on the CX93010 (2026-12-12, the ATA at high), against m54's on
the same modem:** clean 30/33 (30/33), degraded 24/27 (21/27), internet 22/25
(22/25), m24 15/15 (14/15), outbound 17/20 (15/20), bulk 8/16 (6/16), Netstalgia
3/3 (V.90 56 000). Every V.34 call fell back from 3429 and connected at 3200. No
loss traced to the code: the old modem's 33 clean calls replay to the same CONNECT
in 32 (row 12, V.22 without V.8, now answers the caller's ones a second sooner and
the recorded ODP comes too late for it; live V.22 calls came up with LAPM). The
owner judged the protocols good enough for now. What failed is all on the forward
list: V.23's missing NO CARRIER (clean ×3, degraded ×2) and an outbound V.23
garble (outbound 14); internet 04/06/15, V.34 walking into data without the far
MP at 240–330 ms; outbound 11/12, the CX93010 answering in automode without V.42;
degraded 12, V.22bis without V.42 on a lossy line; the bulk rows without V.42.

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
V22, V22bis, V23), `webSkipV42Protocols` (shipped: Bell103, V21; V.42 never runs on
V.23) and `webSkipCompressionProtocols` (shipped: the first five and V32, V32bis)
decide per protocol, so V.22 to V.32bis run LAPM without compression; the page names its choice in every dial and the server runs what the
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

**SIP.** Built, off by default (`sipEnabled`), passing on loopback and live:
inbound callers answered by our modem with a
plain-ASCII board menu, entering server.js's own session handler as a
`VirtualSocket`; and boards reached by a SIP dial string
(`sip:<number>@<server>;user=;pass=;domain=;proxy=;tcp`) from the page, `ATDT` or
the SIP menu, with digest login, our modem calling. `tools/sip/dial.js` places one
call to a real provider from the owner's machine. Real results: inbound on the LAN
works (V.90 49 333); outbound to Netstalgia works from the page at V.90 (56 000,
2026-12-05) and V.34 (31 200), and from dial.js at V.32bis and V.22bis with V.8 and
without. A jitter buffer slaved to the far
clock now sits on every SIP leg (`sipJitterBufferMs`, 60 ms): over a simulated
internet line with jitter past Rtp's 3-packet reorder window (`lv-v90` §7, 200 ms)
V.90 carries 32 kB with it with no packet late, where without it Rtp drops about a
fifth of the packets and the call rarely connects; within the window (§6) both pass.
Live on every Netstalgia call since.
Our V.34 receiver (V.90's upstream too) rides out a lost packet: a run of one
constant tiny value inside a burst is a dropout, held for up to 40 ms, teaching
no loop and giving marks (`DROP_MIN` in V34.js); `bm-wan` v34-in at 1 % loss
toward us carries 32 kB exact where it never connected before. V32.js and
V32bis.js do the same, and their answer modem retrains when R1 goes unanswered
for 6 s (and either role when the first start-up's R3, or R2, goes unanswered for 12); bm-wan v32bis-in/out and v32-in now pass on the 60 ms line. The real modem
across a simulated internet: see Forward, 3. A SIP dial from the page now offers
the speed menu's modulation (`ModemLeg.callOffer`), checked through
server.js (sip-server-check 2c), against answer.js (sip-loop-check `V32bis:menu`)
and against BinModem with and without V.8 (bm-wan `menu-*`). A web caller on a SIP board hears the call
until the board's CONNECT (the whole call on Listen): tagged binary frames.
Heard live and working as intended, with the simulated dial before it. The
directory panel builds a dial string from fields where the site takes web sip:
dials; that is not tried live yet. Saved accounts (`sipAccounts`, toll marked
on the account) serve curated.txt's `sip:…;account=<name>` boards only, with
per-caller and per-board limits over 24 h; not yet tried with a real
provider, and the sysop page does not show the record yet.

**Test tools.** `npm test` is the release run (CLAUDE.md's release process; `--full`
adds the four long real-time harnesses); it runs the SOLO set one at a time, the
Playwright harnesses one at a time, and a pool for the rest (`TEST_JOBS=1` for all serial; `npm test -- v34 bm-` for some; `--list`),
counting a skip as a skip. `tools/tests/` (98 files;
`attest.js`, `dsptest2.js`, the `bm-*`
bridge harnesses, Playwright UI harnesses), `tools/bridge/` (BinModem), `tools/sip/`
(real modems over SIP; `sip-loop-check` without hardware). CLAUDE.md has the traps.

---

## Forward — next steps, by value

Ordered by gain for the work, highest first. Each says roughly how big it is.

**0. The likely necessary path for further real-modem progress: a second modem**
(owner's hardware first, then medium tooling). The CX93010 alone cannot say
whether our signal or the rig is at fault, and the open items are mostly that
question: 3429 failing at the ATA's high jitter (0 of 44), V.23's missing NO
CARRIER and outbound garble, no V.42 in automode, and V.34 walking into data at
long round trips. Plan, agreed with the owner:
- **Hardware:** a second V.34 (33 600) modem on the SPA2102's other RJ11 port,
  ideally another chipset (USRobotics, Lucent/Agere, Rockwell; not a driver-run
  "winmodem"), external serial or USB with a plain AT set. Two analogue modems top
  out at V.34; V.90 stays with Netstalgia, BinModem and libv90modem.
- **A relay** (`tools/sip/relay.js`, to write): both lines point at the PC; it
  answers line 1's INVITE, calls line 2, passes the G.711 untouched, and records
  each leg as answer.js does (rx/tx WAV, call.log), with `--sim` between them.
  Through the PC because the ATA might connect its ports internally.
- **A runner** (PowerShell, two COM ports, a plan format like runtests.ps1's): AT
  set-up per modem, dial on one, answer on the other, echo and flood both ways,
  each modem's own report (rate, error control, `AT#UD`) into a results file.
- **Analysis:** the two modems' start-ups lined up against ours (levels,
  pre-emphasis, timing, J, MP), and their signals through our receiver by replay.
What it settles: if two modems hold 33 600 through the ATA at high, the fault is
our 3429 signal and their capture is the reference to match; if they fall back,
it is the ATA path. Whether the CX93010's V.23 and automode habits are its own.
What a real modem does when Phase 3 or MP fails at 240–330 ms (`--sim`), to copy
in place of walking into data. A lead, not a guaranteed fix. Build once the modem
is known, so the runner fits its AT set.

**1. Quick, and each closes a real gap**
- **The CX93010 has no V.90: it is the V.34 part.** The datasheet's Table 1-1:
  CX93010-21Z (UCM92) has V.92/V.90, -22Z (UCM34) V.34 and below, -23Z V.32bis.
  Its `AT+MS=?` matches the -22Z exactly: carriers to V34, every rate range
  300–33600. A V.92 part lists V90,V92 and receive rates to 56000. On it every V90
  row of the plans runs V.34. Our V.90 interop is BinModem and libv90modem
  (`bm-v90`, `lv-v90`, `bm-wan`) until a V.90 modem is on the rig again.
  The firmware confirms it: `+GMM: V34`, `+GMR: CX93001-EIS_V0.2013-V34`. One
  `+MS?` without `AT&F` read V92; `tools/sip/plans/m53-check.txt` dials on the
  stored profile to see whether its CM ever carries PCM.
- **Rerun on the CX93010** (a run): `tools/sip/plans/m50-check.txt`, then the
  clean plan and the rest of the batteries. The old modem's captures are the regression net, so replay that run
  through any change to the pumps or to V.42 as well.
- **The CX93010's settings.** After `AT&F` it reports `+MS: V34,1,300,33600,300,56000`.
  Its CM has no PCM because the part has no V.90 (above). A V.90 dial runs V.34
  (carried since m50). `AT+MS=V90` answers ERROR: m50-check's two rows that send
  it ran at the defaults. `S36=7`: when V.42 detection fails it tries MNP, which we do not run, then
  plain. That is how rows 15/16 ended NONE.
- **V.23 against the CX93010** (owner experiments first). In rows 18–21 the
  modem's PC got about 228 non-ASCII bytes in place of the 417-byte banner just
  after CONNECT, in a deterministic pattern. Later text came through. Our tx.wav
  decodes exactly with our own receiver, and it is not a 600 baud, inverted or Bell
  202 reading. Rows 19–21 also lacked NO CARRIER after `/bye`. Try `AT&V`, and a
  V.23 call whose banner waits a second or two after CONNECT.
- **V.34 at 3429 against the CX93010** (row 30, NO CARRIER; rerun). Our answerer
  heard no J at 3429 twice. That spent START_RETRAINS, and the third try went on
  at 3429: its MP asked answer→call 12 000, it reached B1 at 12 000 / 28 800 and
  stalled there until the modem hung up 60 s later. A Phase 3 that draws no J now
  steps down a symbol rate, as row 31's Phase 4 failure did (31 200 at 3200).
  Still open: why the third try sat in B1 for 60 s instead of retraining or
  clearing down ("V.34 walks into data without the far MP" is the nearest item).
- **V.34's answer-side Phase 3 recovery against the CX93010** (m56; a run). In
  every V.34 call of test-full on m54, the modem missed our J at 3429, and in
  internet rows 11–13 at 3200 too. Our answer modem now sends INFOMARKSa at
  §11.3.2.2.1/.2.2's bounds instead of going silent and retraining (PROTOCOLS,
  V.34 Phase 3). m55-check showed the CX93010 answering INFOMARKSa with nothing:
  tone B after 10.8 s once, silence to NO CARRIER twice. So m56 bounds INFOMARKSa
  and retrains past 2.8 s + 2 RTD. Run `tools/sip/plans/m56-check.txt`. Each V.34
  row should either connect first time or show INFOMARKSa, then a retrain ("no
  INFO1c") about 3 s later, then a connect. INFOMARKSa followed directly by INFO1a
  would mean the modem sent INFO1c. m56: 12 of 14. The modem never sent INFO1c.
  Replays of 97 Phase 3s show it missing our J with our signal identical and
  intact (DEVLOG). Next is `tools/sip/plans/m57-check.txt`, which varies
  pre-emphasis and the Phase 3 TRN length (both removed in m59). When the retrains run
  out, the call goes on rather than hanging up (the owner's call: robustness).
  The owner's order: a call first, the fastest call second, and 3429 kept, never
  dropped from the offer; the fallback to 3200 is how both hold today.
  m57: neither knob helped, and every 3429 Phase 4 failure is the modem's MP at
  12 000. m58: neither the 3429 roll-off nor
  the 16-point level helped (both removed). 3429 needs the round trip near 113 ms
  and the plain line is now 153 ms: the ATA's own loop (DEVLOG). 10 ms packets
  did not shorten it (m59). The ATA's jitter level decides 3429 (m65): high 0/26,
  medium 5/6, low 2/6. Where it holds we receive the modem at 28 800 against its
  33 600 offer. m66 (the ATA back at high): Phase 2's round trip no longer reads up
  to 29 ms long, and two diagnostics shorten our Phase 3 J (`--v34-j-cap`,
  `--v34-j-stop s`) to test whether J running into the modem's training spoils its
  canceller. m66 at high: 18 of 18 connected at 3200, 3429 0 of 18 with J at
  121–219 ms, so J is not it. Tabled by the owner (protocols good enough for now).
  When it resumes: Forward 0 (a second modem) first. Without one, libv90modem
  cannot answer it (its V.34 never offers 3429), so the probe is BinModem behind
  answer.js (`--modem bmpeer`, a Windows bmpeer build, its level 13 dB down): if it
  holds 3429 through the ATA at high, our signal is at fault; if not, the ATA is.
  Then the C port. Still open, the matching call-modem side: on no J, our caller
  retrains rather than listening for INFOMARKSa (§11.3.2.1.1). That matters for
  outbound calls and for SynthLink to SynthLink, and is not yet asked for.
- **V.22bis without V.8 against the CX93010** (rows 15/16; investigation). Both
  connected and flooded exact, but as `NONE`, after our own retrain. Read by
  replay:
  - Our receiver never left WAIT_FOR_SCRAMBLED_ONES_AT_2400 (9 symbols of 1111),
    so V.42 detection heard no bit in its 1.5 s and settled on NONE.
  - The loss watch then retrained, about 3 s into data. After that the modem
    sent MNP LR frames (SYN DLE STX), not ODP.
  - The CX93010 is at 2400 about 0.45 s after our S1, where the old modem stayed
    at 1200 for about 1 s.
  - Its 2400 constellation is clean for 0.35 s (mean squared error 0.006) but
    descrambles to random bits rather than ones. It then smears at about 7.13 s
    and never recovers.
  - Cancelling both echoes offline (ours at 31 ms, and a second at 145 ms,
    correlation 0.75) changes nothing, so it is not the echo.
  - With V.8 (rows 13/14) the same pair reaches LAPM.

  Next: read §6.3.1.1.1/§6.3.1.2.2 for what the answerer owes a caller that
  shortens SB1 at 1200, and dump the far end's 2400 symbols raw (before our
  descrambler) to see what it sends there.
- **V.34 walks into data without the far MP** (medium). When `START_RETRAINS` is
  spent, `_startupTimeout` returns false and Phase 4 goes on through MP′ and E at our
  own rates; the Conexant hung up (degraded call 23, −10 dB with −50 dBm0 noise). A
  modem would step a symbol rate down or give up. Needs a reproduction first. In
  m25 the same call's Phase 3 failure was the MD case (fixed in m26); see whether
  the m26 rerun still walks into data.
- **The V.90 → V.34 fallback from data mode is untested.** Both real cases asked
  during a start-up retrain; Handshake relinks V.42 when it happens in data, and no
  harness covers that path (`v90-retrain-check` covers the start-up one).
- **Host stalls of 21–38 ms in V.32bis data** on the owner's PC (answer.js notes them
  since m26): the V.32bis receiver's per-block work. None cost a call yet.
- **The answer tone without V.8** (small, then a real-modem rerun). It is the forced
  path's: 1.8 s silence, 3.3 s ANS, and Te of 1 s (V.21, V.23) or 150 ms (V.22,
  V.22bis) where V.25 has 75 ± 20 ms. The shipped browser settings start V.21, V.22,
  V.22bis and V.23 without V.8, so this is on most default calls (PROTOCOLS.md §9's
  table). Rerun `test-all.ps1` after.
- **A typed V.8 / V.42 override** (small, main.js only: the server already runs
  what the dial says). Let `AT+MS=<mod>,<0|1>` and `AT+ES=3,0,2` / `1,0,1` (V.250
  6.5.1) set the choice for the session in prefs. V.34 and V.90 stay automode 1
  (`V8_REQUIRED`).

- **V.42 after V.8 at 14 400 against the Conexant** (decision first). It never
  establishes (XID unanswered) and the call steps down unprotected; one bulk call
  spent 92 s in SABME across two retrains before CONNECT 9600 NONE. Options: start
  V.32bis after V.8 at 12 000, or hold V.42 until a first step-down. One modem's
  fault, so possibly not worth it; read the `bulk` rerun first.
- **Read the bulk rows' RTP stall with dial.js's new probe** (small, a rerun). If
  call.log shows `host stall` lines at the gap, it is the PC; `rtp gap` alone is the
  network or the ATA. The mirror +1 rows retrain about 1 s into data in both runs:
  try −1, or retire them.
- **Degraded 09** (watch, third time): the Conexant gives no NO CARRIER and an empty
  AT#UD; read whether the call was up at all.
- **dial.js's RESULT names the CONNECT rate**, not the rate a later retrain left
  (small, tooling): the bulk calls that fell to 7200 reported 14 400.
- **The jitter buffer's far clock at its ±500 ppm limit** against Netstalgia on
  three of five calls (watch): no slip followed, but a real clock that far off is
  unusual; see whether it recurs or costs a call.

**2. Robustness** (medium each; the real modem already connects)
- **The data-mode resync for the other QAM protocols** (medium each). V.32bis's
  (Resync.js, BinModem's) caught the Conexant's clock slip; V.32 shares its receiver
  shape and is the easiest next, then V.34 (BinModem resyncs its own Phase 3/4
  receiver, `resync_dense`) and V.22bis. Worth it where a real far end slips;
  none but the Conexant after V.8 has been seen to.
- **V.34 at 3429** (investigation; the fallback to 3200 covers it in practice). The
  Conexant asks 4800 or a marginal rate of us at 3429 (31 200 at 3200), and 3429 is
  delay-sensitive: received at 33 600 with a 113 ms round trip, 4800 from about
  133 ms, though nothing on our transmit side of Phases 2–4 depends on the round
  trip. Next: the fallback off and `AT#UD` after each attempt. Leads: our rolloff
  (0.14; BinModem 0.1), our INFO1a choices for the far transmitter, BinModem's
  adaptive Phase 4 TRN length, MP Type 1 precoding (large). answer.js's
  `--tx-lead N` adds N ms of round trip, which is what fails 3429.
- **V.32's trellis 9600 is judged too harshly** (medium). The first-rate choice and
  the retrain measure judge it on its own 32 points, √2 closer than the uncoded
  grid, so it gives up 9600 first although its code reads more. Measure from the
  Viterbi path's guess instead, with its own calibration (that reads high on V.32bis
  at 45 dB).
- **V.34's carrier detect has an absolute floor** (small, very noisy lines only):
  RX_LO is a mean |x| of 0.006 and noise 40 dB down reads 0.007, so carrier never
  drops. A relative floor if a line needs it.
- **libv90modem's analogue V.90 against our digital modem** (medium; reproduce with
  a bm-wan `PLAN` entry `{ proto: 'v90', dir: 'in' }`). It reaches Phase 4 and designs no downstream
  constellation from our DIL and TRN2d (`V90A_ERR_RATE`, a cleardown CP). The
  Conexant and BinModem connect, so compare its DIL analysis on our probe with
  BinModem's.

**3. V.90 open items** (medium; V.90 already connects to the real modem)
- **Two SynthLinks with echo on the digital end do not connect** (the canceller
  finds no far echo); `block-budget-check` runs V.90 echo-free for that reason.
- **Not done in §9.6**: CPs's silence form, and stepping down on its own.

**4. Small checks** (low gain)
- **sip-server-check's burst=4 line is unseeded** (small, harness only).
  `lib/sip/netsim.js` draws with `Math.random`, and the check wants 30–90 of 300
  lost at 20 % in bursts of 4: about 15 bursts, so a draw near 28 (one m50
  `--full` run) is roughly a 2σ low. A seeded generator for the harness, or a
  wider bound, would remove it.
- **Trim comments, the rest** (CLAUDE.md rule 9: runtime at most 10% comment,
  harnesses 20%). m45 did vendor/: 39.9% → 25.4%, code identical (esbuild
  minify-whitespace against the old tree), stale headers corrected, no repo-doc cites
  left. The protocol files settle near 20-30% because the ITU citations stay
  (V32Startup's transcribed rate tables keep it at 44%); 10% there would mean
  dropping them. m46 did lib/ and server.js: about 40% → 24%. m47 did public/:
  42% → 26% (main.js 41% → 27%, fonts/index.js 61% → 25%), no repo-doc cites left.
  m48 did the harnesses: 24.5% → 19.9% (5873 → 4511 comment lines), code
  identical, no repo-doc cites left in them. Left: a second main.js pass is what
  stands between public/ (25.4%) and 20%, and runtime's 10% everywhere;
  terminal.js's ANSIParser comments stay whole (its licence header says that class
  is unmodified). v34-phase3-check stays at 41% because its header transcribes
  §10.1.3's clauses. Keep run-tests.js's, v90-map-check's and probe.html's
  user-visible strings as they are.
  One for the owner: `V22Common.js`'s licensing note says the file is written from
  the spec and not copied, while its V22Scrambler comment calls the class a
  "direct port of spandsp's scramble()/descramble()"; left as written.
- **Read Figures 2-1/2-2 of V.32bis for the training states' level.** BinModem's
  notes put A B C D at (−6,−2), (2,−6), (6,2), (−2,6), mean energy 40 against the data
  constellation's 41 at 14 400 and 42 at 12 000; `SU_GAIN` scales them to 41.
- **V.32's NT/MT on a line with delay** (127/64 T on the zero-delay loopback,
  146/109 T against BinModem): `bm-v32` with delay should see both grow by the round
  trip.
- **Watch: v8-skip-check's "automode, answerer V22 without V.8"** came up on
  neither end in 30 s once, in the first parallel `npm test` (72 runs since, alone
  and loaded: up in 9–15 s). If it comes back, keep the log.
- **Parked, no far end has them**: V.32/V.32bis §8 rate change without a retrain;
  V.42 Break (8.13), multi-frame SREJ (8.4.5.2), T402/T403. **Vendor CONNECT
  strings** (`CONNECT 28800/ARQ/V34/LAPM/V42BIS`) are tabled by the owner.

**5. Confirmations only the owner can make** (no code until something fails)
- **A multi-file YMODEM batch** against a real board (single files are confirmed;
  `?xferdebug=1` if anything misbehaves).
- **High-traffic mode under a real crowd**: the threshold path (N > 1) and a real
  spike are unmeasured, and nothing reports the CPU it saves.
- Deferred UI: long-press / mouse-hold for the font picker on every board.

**6. Later, and only by decision**
- **A call that cannot retrain clears down** (small). A V.32/V.32bis retrain that
  stalls now steps down and tries again, and keeps trying while the far end still
  sends carrier; BinModem ends the call (NO CARRIER) once a start-up has gone a
  minute without reaching data, as a real modem gives up. A cap of about a minute
  of retraining without data, per call, then a clean hang-up.
- **V.92 — lowest.** What it adds to V.90: PCM upstream (up to 48 000 against V.34's
  33 600), Quick Connect, Modem on Hold (no use on a WebSocket) and V.44 (done). On
  the browser path the gain is small; its value is completeness (the owner's
  Conexant is a V.92 modem). The cost is large: an upstream codeword receiver in our
  digital modem, a precoder and upstream encoder in our analogue one, QC signals and
  V.92's Phase 1–4 changes. **BinModem has a V.92 in progress** at the pinned commit
  (`crates/datapump/src/v92/`, about 25k lines; `docs/design/v92/`), BinModem to
  BinModem only: the reference to port from, a second reading. Start with a spike
  that shows PCM upstream carries data.

**Decided, not doing.** V.29 onto V.8 (`v29hd` exists as a mode bit, so the cost
is low, but V.29 is half-duplex with its own connect script; parked, not in the
menu). V.8bis (nothing here needs it). D-Modem as a test peer (AGPL, via synthmodem only;
little value now that a real modem connects to everything). An offset clock for V.90
(BinModem's analogue receiver falls back at ±100 ppm, and a real analogue modem
loop-times to the network clock). BinModem at run time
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
