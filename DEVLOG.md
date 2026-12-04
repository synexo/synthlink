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

## Session — the m25 real-modem batch, read (m26)

Asked: read m25's batch (m24-check 7/7, internet 24/25, outbound 15/16, degraded
23/27) and fix what failed.

**V.34 under noise never found the first S̄ (degraded 23).** The Conexant declared MD,
so Phase 3 has two S̄: one before MD, one before PP. The raw dip detector (m19) was
allowed only on the S̄ that PP follows; the first was left to the rotation-run
detector, which at 20 dB never runs 12 rotations clean. Phase 3 sat at j-answer and
retrained. With MD declared the raw detector now looks for the first S̄ too, behind
a confirmed S run; on a hit it counts the S̄ and starts again after MD. MD's second S
is hunted afresh (the m19 rehunt), and the raw detector may look there without a
confirmed S run, because MD's arbitrary symbols lie behind it. Replay: S̄, S̄, PP fitted
at 0.006, Phase 4. No harness: neither BinModem nor libv90modem sends MD.

**V.90 under noise rejected its PP (degraded 26).** The narrow search and the wide one
both needed a fit of 0.01; a 20 dB line fits at 0.011 to 0.016 wherever PP is put.
The wide search, which also refits the narrow one's best place, now takes up to
`PP_NOISY` (0.03). Replay: Sd, TRN1d, Jd where it stopped at INFO1a. A bm-v90 case at
30 dB was tried and dropped: Ja is read with or without the change and no text
crosses below 40 dB (BinModem's PCM downstream), so its control could not fail.

**V.22's V.42 detection gave up on a late caller (degraded 9).** The Conexant's CM
named no LAPM, so our answerer waited one T400 (750 ms) for ODP. A V.22 caller's data
mode begins 765 ms after it hears our SB1, a round trip and its detection after ours.
On a LAN its ODP came 480 ms in; through the sim's 60 ms, 20 ms of jitter and the
buffer, about 700 ms, and a lost packet in it was enough. We went plain and so did
the Conexant. A V.22 or V.22bis answerer now adds 750 ms to T400 (`farEndLater`;
`roundTripMs` and the XID wait are untouched). `v22-level-check`: two V.22 ends 250 ms
apart, the answerer reading no LAPM in CM, connect with LAPM; its control (one T400)
goes without error control. BinModem could not show it: its V.22 caller starts data
early (bm-v22's note), so our T400 was never the limit.

**Read, not changed.** V.90 at 0.5 % loss (degraded 27, internet 08): the Conexant
retrains in Phase 4 and hangs up, as HANDOFF's lost-packets item says; it also
chooses V.90 over V.34 itself (INFO1a's mode). Outbound 04 (V.8 to a V.32bis
answerer): the Conexant cannot read our transmit in that call, though our receive
is clean after our retrain, even at 7200. About 66 ms into data the Conexant sent
R(14 400) ×8 and E with no preamble. A watcher for R and E outside §8's
renegotiation (phase-turn decoding, the framer handed over) was built and removed:
it changed nothing. In HANDOFF.

---

## Session — the m24 real-modem batch, read (m25)

Asked: read the first full real-modem batch (`test-full.ps1`: clean 33/33, degraded,
internet, m24-check, outbound 15/16, Netstalgia 3/3) and fix what failed.

**V.32bis retrains hung up (m24 calls 07–09).** The m24 lost-carrier watch read
V.32bis's `rxOn`, which drops in a retrain's silences; the Conexant's ran 2.3–2.5 s
from our cease to its TRN, over the 1.4 s. V.32 §5.5.2's note keeps 109 ON through a
retrain, so `carrierOn` now holds while one runs, for at most 15 s from its start (a
dead line still ends). `lost-carrier-check`'s control is the old getter with a 1.6 s
silence in the retrain: our own two ends never leave a gap that long.

**Our V.32bis call modem cancelled no echo (outbound "V.8 ladder to V.32bis").** The
canceller's far search started with the first TRN sample we SENT. The ATA echoes us
185 ms later, so its whole window heard our NT of S (S repeats every two symbols), the
far run went to a wrong lag, training removed −0.6 dB and the taps were dropped. Data
then ran at about 23 dB SNR, the echo's level: 0.30–0.40 of a spacing against 0.05
inbound, garbage at 14 400, a retrain, and (since m24) a hangup. The answer modem
escaped because its S is shorter than the echo's delay. Without V.8 the same call
modem sat at 0.30 and squeaked through on LAPM, which is why calls 13–14 passed. The
search now waits the canceller's reach for TRN's echo, as V34.js's already did, and
the reach comes from NT/MT. Found with replay plus read-only wrappers on
EchoCanceller (`trainedDb`, `farScore`) and the slicer residual; replay of the 13
capture went from 0.30 to 0.05 and 29.7 dB. The call with V.8 cannot be replayed
past 3.4 s (V.8's wall-clock timer moves our transmit, so the echo in rx.wav is of
bytes the replay never sent), so `v32-echo-check` holds it: whole modems with an
ATA-shaped echo at 185 ms and 300 ms (past the old 256 ms reach), both classes.
Its control (the old search start) drops the call modem's taps and, at 14 400,
reads nothing. A new file, not a section: twowire-check is the browser's 2-wire
model in real time; this is lockstep with a round-trip echo.

**A retrain threw the canceller away.** `_beginRetrain` reset the taps, but
`_condTagged` was never cleared, so the retrain's conditioning was never tagged and
the canceller stayed empty for the rest of the call (the older 12-14-17 run's call
retrained three times into garbage). Re-tagging was tried: a retrain's TRN (1280T)
and the far end's R1 still arriving for a round trip made the measure read 0.3 dB and
drop good taps. The taps are now simply held: the line is the same.

**V.34 at 3429 read by the Conexant as 16 800 / 21 600 (internet calls 10, 13, 15).**
With a jitter buffer the far MP asked us for 16 800 or 21 600 at 3429 (4800 in the
calls that passed: those fail the start-up and fall to 3200, 31 200 both ways). The
marginal ones connected, the Conexant renegotiated, we missed its MP (512T), retrained,
it asked 4800 and hung up. A retrain from data now steps the symbol rate down too
when our transmit was under 3/4 of our receive. Cost: a line truly worse toward the
far end loses 3429 after a retrain. `v34-retrain-check` holds it with a symmetric
control. Not fixed: why the Conexant reads our 3429 badly at all.

**Not fixed, on HANDOFF's list.** V.34 at −10 dB with −50 dBm0 noise (degraded 23):
Phase 3 failed three times, `START_RETRAINS` ran out, `_startupTimeout` returned false
and the answer modem went through MP′ and E into data at its OWN rates with no far MP
(33 600 both ways); the Conexant hung up. V.90 across the sim with loss (echo FAIL),
auto + loss (NO CARRIER), V.22 across loss falling to NONE.

**The plan, not the modem.** degraded.txt's internet rung gave V.21, Bell 103 and
V.23 0.5 % packet loss and asked for an exact flood: no modem without V.42 can, so
that rung is delay and jitter only for them. m24 call 06's "no reply" to the second
`/reneg` was not the script: both renegotiations completed on our side, and after
the one back up to 14 400 the Conexant heard nothing from us and dropped carrier.
Call 05 did the same two and passed; lv-v90 §9 now does 9600 then 14 400 against
libv90modem and passes. Open: replay does not feed answer.js's mid-call commands, so
it cannot reproduce 06.

**Tooling.** replay.js reads a capture whose answer.js was stopped mid-call (the
WAV's data size was never written) and takes `--v8 off`; dial.js's call.log
records `V.8 off`/`V.42 off` so replay reads them back. lv-v90's `legacyCall` takes
timed asks.

---

## Session — retrains below V.34, renegotiation in V.32bis, and lost carrier (m24)

Asked: after the libv90modem review of V.32bis and below, do its three worthwhile
items: V.22bis §6.4's retrain, a modem's S10 for the legacy protocols, and V.32bis
§8's rate renegotiation.

**V.22bis retrain.** Taken from libv90modem's `modem/v22bis.c` and the clause. In
the order they surfaced:
- S1 was only detected in NORMAL, so two ends retraining together stalled. Stages 5
  and 7 now watch too, with their own repeat count.
- A phase entered from the receive side lost its first 20 ms block. This was a
  start-up fault as well: the answerer's S1 went out for 80 ms, not 100, and the
  caller's pause was 20 ms short (`_phaseFresh`). bm-v22 still passes 34/34.
- Noise dragged the carrier loop's frequency, so a retrain started from wherever it
  had wandered. It now starts from the base rate.
- While hunting with no carrier loop, quadrant decisions failed (the points sat 82°
  apart). Those decisions now use the phase step.
- With V.42 the caller's 16-way decisions came at 550 ms and missed S1111. Both
  roles now take them at 450 ms.
- After a dropout the soft reset left the demodulator at 1200, and the loss watch
  retrained for ever. `_s1Retrain` sets 2400, and the watch counts a receiver out of
  NORMAL as lost.

lvpeer gained `-r` and an EOF status, and lv-v90 §8 runs both directions against
libv90modem, with a deaf-to-S1 control.

**S10.** A protocol opts in with `carrierOn`. V.32/V.32bis's is `rxOn`, because
`acq` latches. V.29 is left out (half duplex). `lost-carrier-check` is a new
harness: no existing one runs teardown across protocols. Its first form failed the
1.2 s-dropout control for V.22bis, V.32 and V.32bis. The dropout costs those a
retrain, and the text was written before the retrain finished; it is now written
later. The V.22bis give-up case's far end was not deaf at first; it is now. V.23's
answerer would not connect at 20 dB of loss (HANDOFF), so that case runs at 10.

**V.32bis renegotiation.** From the Recommendation's §8 (in tools/datasource) and
libv90modem's call-mode responder (`v32_call.c`); libv90modem never initiates.
- **Built as an answer-side initiator first.** Nothing else initiates, so the
  initiator was proved against libv90modem's responder first, then our responder
  against our initiator. Against libv90modem it passed first time (lv-v90 §9).
- **Preamble detection** reuses the retrain cue. A renegotiation's preamble holds the
  cue at least 32T and drops at its reversal before 128T; a retrain holds it past
  128T. The receiver keeps its data-mode loops and slices the four states.
- **Two bugs, both caught by the in-process down-and-back-up test.**
  - R5 was built from `_rates`, which the earlier renegotiation had lowered, so
    nobody could ever go back up. The rate set is now `_rnRates`, the responder's
    own, as libv90modem's R5 is.
  - A stale `_rnPeer` from the previous renegotiation opened the initiator's E gate
    before R5 arrived, so it named 4800.
- **One bug was in my own test:** '→' was written as UTF-8 and read back as latin1.
- **`retrain()` added.** `/retrain` in answer.js needed a public way in.

For the real modem: answer.js `/retrain`, `/reneg BPS`; runtests.ps1's fifth plan
field (mid-call steps, `ATO1` from command mode); `plans/m24-check.txt`.

**V.23 below −27 dBm0.** `lost-carrier-check` found that V.23's answerer would not
connect at 20 dB of loss. A level sweep showed the cause.
- The carrier detector was spandsp's: a first difference of the whole signal
  against a −30 cutoff.
  - That reads the 75 bit/s channel 10 dB low, so the answerer came ON only above
    −27 dBm0, and the caller only above −37.
  - Being broadband, it came on for its own echo of the other channel down to −35.
- V.23 §8.4 asks −43 ON and −48 OFF for both channels. The meter now sits behind
  two cascaded band-passes on the channel.
- **Result:** ON at −44 and −46, OFF at −48, and its own echo off below −22.
  `fsk-timing-check` holds it, and the Conexant capture there still decodes exact.

**The real-modem batch.** The owner asked for a full regression across protocols
on the real modem, clean and under poor conditions. What already existed:
- test-all covered clean calls.
- test-internet covered the simulated internet for some protocols.
- Nothing degraded the line itself.

What was added:
- answer.js gained `--rx-gain` and `--noise`. The noise is seeded, so replay.js puts
  back what the modem heard.
- `plans/degraded.txt` runs every protocol at 20 dB more loss, in noise, and
  across the internet.
- test-all.ps1 keys its rows by line condition and mid-call steps.
- `test-full.ps1` runs every set and lists the zips.

---

## Session — V.34 through lost packets, and the real modem across a simulated internet

**The speed menu as a ceiling, AT+MS, and the caller's automode (6b again).**
The owner's design replaced m15's (and a strict one-modulation version begun and
interrupted): a menu choice is a modem of that class, offering everything below
it with V.8, as `AT+MS=<carrier>,1,<min>,<max>`. V.8 and V.42 follow the site's
lists, now for SIP dials too, and the shipped V.42 list drops V.32 and V.32bis at
the owner's request. The page parses the four fields: automode 0 without V.8 (an
ERROR for V.34 and V.90; 1 is one for Bell 103), <min> drops the lower rungs,
<max> caps V.34 (V34.js now takes any 2400-step ceiling as that rate at 3200
baud). The canonical strings are now `AT+MS=V32,1,300,9600` and the like, since
the menu's choice may settle as low as V.21; automode-0 rows carry the carrier's
own lowest rate. attest's five assertions of the old rule (a typed AT+MS must equal
the site's string) and its and sitetest's assertions of the shipped V.42 list were
changed with the requirement, not to fit. The gap the owner called out: a board
with no V.8 sends plain ANS, and our calling V.8 took any 2100 Hz tone for ANSam,
sent CM, timed out on JM and started the list's last entry. Now V8Sequencer
measures the tone's 15 Hz envelope through Te (ANSam 0.2 deep; under 0.1 is plain
ANS), emits `non-v8` and sends no CM. Handshake then listens
(`AutomodeListen`): AC is V.32bis (the class also speaks V.32), USB1 (a 2250 Hz
line) is V.22bis (which takes V.22), Bell 103's 2225 Hz is 2.5 bins away in a
100 ms window, and the V.21 and V.23 marks (1650, 1300 Hz) arrive about 1.1 s after
ANS. Measured on our own answerers first, not assumed: V.21 and V.23 are silent
for that second, and a probe that stopped at 6 s took them for silent answerers.
Nothing in 8 s starts the lowest offered. Handshake also now copies
protocolPreference at start(): the plain-ANS path read the live singleton.

**V.32bis could not talk to V.32.** Automode's first V.32 case connected at 9600
and carried garbage, and so did a V.32bis caller started directly: no automode
involved. Our V.32 runs 9600 non-redundant unless trellis is agreed (B8), our
V.32bis ran its own trellis 9600 whatever the far end's rate signal said. V.32bis
§1 e) asks for V.32 compatibility at 9600 and 4800, and Table 5's Note 1 says how:
B4 or B8 at zero in a rate signal means the call proceeds by V.32. V32bis.js now
does: V.32-form R2, R3 and E, and V.32's 16-point map (V32.js's, required lazily
since V32.js requires V32bis.js) unless the far end offered trellis.
`v32bistest` now holds both roles with the V.32 end's trellis off and on; its
control, V.32bis deaf to the two bits, passes no text.

**The answerer's automode.** With V.8 on, our answerer met a caller without it with
ANSam, a CM wait and then V.22bis, V.21, Bell 103 in turn. Against our own callers:
V.32, V.32bis and V.23 never connected, and a V.21 caller was "connected" by the
V.22bis probe at 1200 and carried garbage. During the CM wait it now listens for
the caller's own signal (AA, or a bare 980, 1270 or 390 Hz mark: a mark counts only
with silence at its space, because CI and CM are V.21 data) and starts that
protocol, with no second answer tone. The V.32 cases needed one more fix on the
calling side: V32Preface's 1 s answer-tone hold reset at every ANSam phase reversal
(a 2.5 ms detector dips through each), so our V.32 callers without V.8 never sent
AA to a V.8 answerer. It now bridges 20 ms gaps, as V.25's energy detectors do.

**lv-v90 §6's intermittent failure is load, not 6b.** Under four busy-loops it fails
about 2 runs in 12, at m15 and now alike (the libv90modem peer ends in Phase 3
training after Phase 2). Idle it passed 12 of 12 once, but later idle runs failed
about 1 in 5, so the cause is open; m15 was compared under load only.

**V.90 waiting for ever on a lost INFO1a.** In run "high", 017 (0.5 % loss)
showed a far retrain in Phase 4, a fresh instance, a packet lost while we waited
for INFO1a, and then nothing until the far end hung up 20 s later. V.34's Phase 2
answers that timeout (§11.2.2.1.6) with a start-up retrain. V.90 sets
`_noRetrain` on its V.34 instance, because V.90's retrain is §9.5's, so the
timeout had nowhere to go. The V.34 instance now hands it to V.90
(`_onStartupTimeout`), which retrains on a fresh instance the way Handshake already
does for a far-end retrain: at most START_RETRAINS (2) a call, the count carried by
`resumeFrom`. `v90-retrain-check` blanks the analogue modem's INFO1a (760 ms): the
digital modem retrains once and both connect at 56 000. With the hook removed,
both hang up on silence.

**Long round trips: the echo canceller's reach.** The limits run "high" split
cleanly on the measured round trip: every call up to 253 ms passed, every one from
273 ms failed, V.34 and V.90 alike. The canceller's far-echo search stopped at
MAX_LAG, 2048 samples (256 ms). Through an ATA the hybrid's echo comes back a whole
internet round trip later. Replaying 063 (V.34, 293 ms) showed the search reading
0.017, noise, and training removing −0.7 dB, so the taps were dropped and the echo
stayed. bm-wan reproduced it: v34-hybrid at 120 ms each way connected with our
receive at 12 000, against 33 600 at 40 ms. Phase 2 already measures the round
trip, so `EchoCanceller.setReach(rtd)` widens the search to it plus 32 ms (never
below 256 ms, never past 1 s); V.34's search start follows the reach. V.90's
digital modem had the same reach, and also judged the far end's burst from 300 ms
into its training. With a longer echo, the echo's own arrival would read as that
burst, so the wait is now the round trip plus 50 ms when that is longer. Replays:
063 finds the far run at 2183 samples and cancels 28.5 dB; 022 (V.90, 300 ms)
finds it at 2263 and cancels 23.9 dB, the same as the passing 021 at 50 ms
(1783, 23.4 dB). v34-hybrid at 120 and 200 ms each way now connects at 33 600; the
new v34-hybrid-long (150 ms) asserts it, and with `setReach` disabled it reads
12 000. Not settled: V.90 at long delay. In the real 022 call, V.42 reached SABME
before the Conexant retrained, and the replay drifts from the recorded transmit at
23 s (021's does too, so that is replay timing, not the change). libv90modem's
analogue side cannot stand in for the Conexant here (v90-in and v90-hybrid already
fail with V90A_ERR_RATE).

**The real-modem driver.** `tools/sip/test-internet.ps1` runs a plan of answer.js
calls with `--jitter` (the product's buffer) and `--sim` (the same simulated
internet as `sipSimulateInternet`), per protocol; summary.txt per call. m9.

**The caller's modulation on a SIP dial (SIP.md 6b).** The page sent only the host
for a `sip:` dial, and our calling modem offered everything with V.8, so the speed
menu did nothing. Now the dial carries the menu's protocol and V.34 rate, and
`ModemLeg.callOffer` turns it into what a modem given `AT+MS=<carrier>,1` offers:
that modulation first and the lower ones after it for V.8 to settle on, and the
chosen one started on plain ANS (the Handshake starts the preference list's last
entry there; `fallback` appends it). V.34 and V.90 need V.8, so their plain-ANS
start stays V.22bis; V.23 and Bell 103 have no lower step. "Telnet, max speed"
offers everything, as before. V.8 and V.42 stay on: the far end's answer tone
decides, and the `webSkip*` lists are for browser calls only. Checks:
sip-server-check 2c (through server.js: V.32bis against a board with everything;
without the field it is V.90, so the check can fail), sip-loop-check `V32bis:menu`,
bm-wan `menu-v32bis`, `menu-v34-28800` (28 800 both ways), and BinModem with no
V.8 started in V.32bis and V.22bis. A V.22 choice connects as "V22bis 1200": V.8
has one bit for both, and our V.22bis modem runs V.22's 1200.

**V.32 and V.32bis across the WAN line** (bm-wan v32bis-in, 60 ms, 40 ms
per-packet jitter, 0.5 % loss: ours never connected). Three things, found by
splitting the line (jitter alone passed; loss toward us, or toward BinModem, each
broke it):
- Loss toward us: each 20 ms hole ended our receiver's burst or counted as an
  unsatisfactory line, and the call retrained a rate down per hole. V32.js and
  V32bis.js now take V34.js's dropout (`DROP_MIN`: held up to 40 ms, the symbols
  it touches teach no loop and are not judged; carrier and clock turn on at their
  learnt rates).
- Loss toward BinModem in our TRN: it awaited R1 for good while we sent R1 to the
  silence hang-up. The answer modem now retrains after 6 s of unanswered R1
  (`R1_PATIENCE`; BinModem's S normally comes within 4 s).
- That retrain then looped: `RETRAIN_PATIENCE` (5 s) ran from the retrain's start,
  and a whole retrain on the 60 ms line takes 8. It now runs from the far end's
  last S or rate signal, so only a stalled retrain is begun again.
v32bis-in passes on seeds 1, 2, 3, 5, 7 at 14 400; v32bis-out and v32-in (new;
our end held to V.32, since BinModem's v32 pump has no V.32bis) pass too. All
V.32 suites, bm-whole, bm-nov8, sip-* and bundle-smoke green.

**Finding the limits.** With Network Jitter Level "high" on the SPA2102 (run
2026-12-02_19-52-54) only reordered jitter toward the ATA failed; "low" had failed
in-order jitter too, a small fixed buffer. The owner asked for a run that finds the
limits and sets them against typical internet lines, to advise callers on ATA
settings and ours: `tools/sip/test-limits.ps1` (ladders per impairment, one retry
before a step counts as failed, six assumed line profiles, `-Ata` label,
`-Compare`). netsim gained `burst=N` for Wi-Fi and satellite holes; runtests.ps1
gained `-RunDir` and `-NoZip` so a driver can run one call per folder.

**V.34 through a lost packet (owner's option 1: the receiver finds dropouts
itself).** The earlier reading (DEVLOG below: a gap in BinModem's L1/L2 broke
Phase 3) was wrong in its cause. A 20 ms fill inside the far end's Phase 3 or 4
made our level detector end the burst (6 ms hang after the level fell), and the
rest of the burst was hunted as a new one with no S. Now a run of DROP_MIN (12)
equal samples under DROP_LEVEL inside a burst is a dropout: the level is held, so
the burst goes on, for up to DROP_MAX (40 ms; V.34's shortest real silence is 70
ms); a longer run ends the burst there. Symbols that read a dropout teach no loop
(equaliser, carrier, timing, gain) and do not count against the line. Two more
were needed once calls connected: a stray point (off the constellation, at a
dropout's edge) restarted the mapping frame, misaligning every later frame for
good while the slicer looked fine (data stalled at 14 kB of 32); it is now
replaced by label 0 in its rotation and the count kept. And a frame that read a
dropout gives marks, as with no carrier: without that, the first 40 ms of a real
silence before BinModem's retrain decoded as characters (bm-v90's raw-text
retrain check). A hold on Phase 2's tone and probe detectors was tried and
removed: BinModem's real silences are exact zeros, and holding through them
broke 19 originate calls in bm-v34. bm-wan: v34-in 0.5 % loss toward us connects
on every seed tried (it failed 2 of 3); 1 % toward us with 40 ms jitter moves 32 kB
exact. `v34-gaps` is the deterministic case. All suites green (bm-v34 100, bm-v90
26, bm-whole 70, bm-nov8 114, lv-v90 14, sip-* , uitest 401).

**The real modem's run (2026-12-02_17-00-10, on m9).** Delay alone (30, 60 ms)
passed V.90, V.34, V.32bis; per-packet jitter of 20 or 40 ms failed V.90 and V.34
(no connect, or a far-end renegotiation and retrain right after CONNECT), V.22bis
once, and V.32bis passed at 12 000. Every call's buffer: 0 gaps, 0 late, so our
receive was clean. The ATA sends 30 ms packets (2 in for 3 out throughout, no
loss). So the damage was toward the ATA, and per-packet jitter at 20 ms packets
reorders a third of them, which real routes rarely do. lib/sip/netsim.js is now
the one model for server.js and answer.js: in-order wandering jitter by default,
`reorder=1` for the old, `dir=rx|tx`. plans/internet-split.txt asks the modem.

**The split run (2026-12-02_17-47-40, on m10).** Toward us, any jitter passes;
toward the ATA it fails V.90 and V.34 (see HANDOFF). Two V.34 calls failed on our
side instead: the buffer's playout ran ahead of the stream after a ~350 ms stall
(rx.wav silent from 17 s to the end while RTP kept arriving, 491 late), and the
PI loop at its 500 ppm rail would have needed minutes to fall back. Two fixes:
the catch-up waits for pending I/O, and a late packet into an empty buffer
reprimes it (an outage does not: nothing arrives late, and it still resumes in
step). sip-server-check's stall case fails without the reprime. Also: bm-wan's
full plan on m10 (per-packet jitter): v34-in/out, v34-hybrid, v34-gaps, v90-out,
v22bis pass; v90-in/hybrid/long are V90A_ERR_RATE; v32bis-in (ours never
connected) and the rough lines (150 ms, 2 %, fell to V.22bis) are open; v34-long
is the harness's 512 kB write, the same on m9.

**The split run again (2026-12-02_18-40-58, m11).** Our buffer clean in all 14
calls; toward-the-ATA jitter still fails V.90 (no INFO1a after our INFO1c) and
drags V.34's upstream-of-us rate to 9600..14 400. The owner's SPA2102 config: Jitter
Buffer Adjustment disabled, Network Jitter Level low. So the ATA's fixed buffer is
smaller than the jitter we put toward it; that is the ATA's limit, not ours.

---

## Session — SIP in the product: inbound callers and SIP dial strings

Asked for: inbound SIP unauthenticated and as tolerant as possible (1 call per
source, 5 in all, configurable), outbound to a SIP board with the user's own
account in a dial string (`user=`, `pass=`, `proxy=`; never stored), the paid
trunk last, modular and mostly new files, tested internally before the real modem.

Decided with the owner: the inbound caller enters server.js's existing session
handler as a VirtualSocket rather than refactoring server.js into destination
classes (SIP.md's old §3.2), so all web-call policy applies unchanged; `sip*` keys
in site.json; a web caller to a SIP board gets bytes first, audio later; no
user-part shortcut to a directory entry.

Built `lib/sip/` (stack, digest, RTP, G.711, modem leg, menu, inbound, outbound),
`public/sipdial.js`, the server.js and main.js hooks, `tools/sip/dial.js`, and
`sip-server-check` (64 assertions; inbound to telnet, web to SIP board with a
401, inbound to SIP board, limits, scanners, wrong password and lockout,
refusals, logs). Every existing suite touched is green; uitest gained a SIP
section (400).

Found on the way: two of our network-clocked modems facing each other free-run
(V.90 in 0.7 s) — test peers are host-clocked, as a gateway is. A challenged
INVITE's successor shares its Call-ID, so the old call's cleanup deleted the new
one 8 s later and its BYE got 481. `failed` was emitted before the call ended, so
a listener hanging up sent a stray CANCEL after a 403. A bad password is a 403
from Asterisk-style servers, not only a second 401.

**On the owner's hardware, same day.** Inbound on the LAN worked first time:
SPA2102 + Conexant, V.90 49 333 / LAPM / V.44, the menu, BirdEnuf over telnet,
NO CARRIER back to the menu. Netstalgia from `dial.js`: 407 answered, its proxy's
200 (Record-Route through 127.0.0.1 and its public address — the in-dialog hop
falls back to the first hop, as designed), our RTP latched through the owner's
NAT, V.8 to V.90, our analogue modem through Phase 2 to INFO1a, TRN and Ja — and
nsdiald sent BYE there. Against our own digital modem Ja is followed by s-hold
0.8 s later, so nsdiald most likely refused something in or just before our Ja
(DIL descriptor); the first meeting of our analogue V.90 with a third-party
digital modem. `dial.js` now keeps a capture (call.log with first-rx offset and
packet size) and `replay.js --role originate` replays it — identical to tx.wav
past CONNECT on a loopback call — and `--proto` narrows the offer. The web page's
first Netstalgia dial went out without a password (407, BUSY): a redial from the
remembered destination, which drops it; the page now says so. Writing the test for that found a real fault: after a reload the manual field was rebuilt as `host:port`, so a remembered SIP destination redialled as `…;user=acct:sip`; fixed (fieldHP). sip2sip: anonymous
dials got 404 from sip2sip.info, and through proxy.sipthor.net with the account
nothing answered in 60 s (the test number may be offline).

**Then the captures.** V.34 to Netstalgia connected: 31 200 / LAPM / V.44, its
welcome screen and its 1 102-board directory (each board on a 227 number),
"NO CARRIER" when the owner pressed Esc. sip2sip's test number is 404 User not
found. V.90: the replay showed nsdiald silent after INFO1d and its BYE 120 ms
after our Ja began, with a 376 ms round trip — so before our Ja could have
reached it. Netstalgia runs libv90modem (the owner's); its digital modem fails
at once if the upstream symbol rate is not 3000 or 3200, and our analogue modem
always named 3429 in INFO1a regardless of INFO0d bit 40 (Table 7), which nsdiald
had sent clear. PROTOCOLS.md already said the rate was negotiated; the code had
it as a constant. Now: 3429 only with bit 40, else 3200 (3000 if INFO1d gives
3200 nothing), the upstream run at it with INFO1d's pre-emphasis and power
reduction (V34's own shaping code, now `_setTxShaping`, which the V.90 path had
skipped), and our digital modem receiving at whatever INFO1a names. BinModem's
digital modem does not set bit 40 either: against it our upstream is now 31 200,
not 33 600. The owner asked that outbound keep offering V.90 rather than default
to V.34 — I had briefly made that change and reverted it. Suites: v90test (new
section), the v90/v34 checks, bm-v90 26, bm-v34 100, bm-whole 70 (BinModem built
here with cargo), bundle smoke, dsptest2 V90/V34, sip-server-check.

**And libv90modem as a test peer.** Today's live calls came up V.34: nsdiald's JM
had no PCM. The owner was rightly suspicious of blaming the far end, so it was
checked rather than argued: our CM decoded from both calls' tx.wav is identical
(V.90 offered), and libv90modem's own answerer, offering V.90 and fed today's
recorded CM, replies with PCM in its JM. Its JM is built from the application's
configuration (`local->pcm`), so the V.34 was nsdiald's choice that call. (My
brief V.34-only default never reached the owner: it lived between bundles m2 and
m3, and the call.log says "offered everything".) `tools/libv90/` now builds
libv90modem pinned (tarball, falling back to a clone where a proxy refuses it)
and `lvpeer`; `lv-v90` puts ModemLeg against it: V.90 56 000/31 200 with LAPM,
text both ways, also at a 376 ms round trip; V.34; and the old 3429 request as a
negative control, which fails as nsdiald did. `sipboard.js` puts it behind SIP:
`dial.js --proto V90` connects V.90 there, and against a board without V.90 says
"V.8 failed: no-deal" and hangs up — where Handshake on its own would fall back to
V.90 regardless (HANDOFF item). The peer's first version started V.42 at the
call's start, so T400 ran out in the handshake: fixed in the peer.

**Tabled, and one decision.** The owner's later calls: forced V.90 got a JM of
{v34, lapm}, auto got {v34, v32bis, v22bis, v21, lapm} — nsdiald is not offering
PCM to this account now; V.90 with Netstalgia is tabled. dial.js's "V.8 agreed"
line was missing for V.34: Handshake takes V.8's earlier 'agreed' event for a
protocol that starts in the post-CJ silence and removes the sequencer's
listeners before 'result'; dial.js listens for both. The owner decided no-deal
follows typical modem behaviour, leaning robust: Handshake now clears down on it
instead of falling back to the last protocol offered (lv-v90 §5, 2.2 s). Asked
for later, before the trunk: the page's chosen modulation (and AT+MS) to decide
what a SIP dial-out offers, including no V.8 for remotes without it.

**The jitter buffer.** Reviewed the upstream libv90modem first, as the owner
asked: its line-interface notes say the host's best is a fixed buffer, no
concealment, no adaptive playout, and that nsdiald slaves its tick to the far
clock (PI, ~20 s, ±500 ppm) and never slips; its bearer notes measure that slips
are what V.34 and V.90 cannot take while a lost packet with its timing kept costs
only its bits. Ours kept timing on loss but clocked our transmit by arrivals, so
any delay paused and then burst our stream into the far ATA's buffer. Built
`JitterBuffer` (packets by timestamp, fill for missing, late dropped, a PI loop
on depth moving only how often blocks are pulled, never the samples) and a
buffered `ModemLeg` mode where one tick drives both directions; `sipJitterBufferMs`
(default 60, 0 = the old arrival clock), `dial.js --jitter`, and the leg's
account in the end-of-call log. Gains: the first (≈20 s) wobbled our pace ±110
ppm under 40 ms of jitter; KP 2 / KI 0.05 / 10 s smoothing reads 99±18 and still
follows ±400 ppm, with no slips anywhere. A "half a block" bias correction I
tried made it worse and was reverted — the level before a pull does not
saw-tooth. `lv-v90` §6 (40 ms + 40 ms jitter, 0.5 % loss, clocks 100 ppm apart,
the peer behind its own buffer as nsdiald is): V.90 56 000/31 200 with text
exact buffered; unbuffered never connects. `sip-server-check` §1b holds the
buffer on a harness clock (75 in all).

**Internet simulations with BinModem and libv90modem (`bm-wan`).** Built an
"ATA" (own clock, G.711, a playout buffer, optional hybrid) between a far modem
and our SIP `ModemLeg`, packets delayed, jittered and lost each way, bulk data
both ways (bmpeer gained `--bulk`/`--echo-rx`, xorshift32 so V.44 cannot shorten
it; lvpeer `-b`, `-o`). First run: most of it failed, and the first finding was
the harness: bmpeer's V.90 starts at Phase 2 with no V.8 (bm-v90 drives our V90
class with `setV8Complete`), so V.90 cannot meet `ModemLeg`; V.90 now uses
libv90modem. Findings: (1) our digital V.90's Jd: §9.3.1.5's S was counted as
"two S runs since Phase 3 began", and libv90modem's analogue Phase 3 holds an
S-like run before Jd, so we sent one 9 ms Jd and moved on (its V90A_ERR_JD, read
through a mirror of its private struct in lvpeer); fixed to an S begun after our
Jd, still running, 32 symbols. (2) Past that, libv90modem's analogue designs no
downstream rate from our DIL/TRN2d (V90A_ERR_RATE) — open, HANDOFF. (3) V.34 over
a 280 ms lossy path: V.42 slow to establish and a retrain that fails in Phase 3
— open, HANDOFF. V.22bis passed (8 kB exact both ways). Outbound V.90 to
libv90modem passed with the upstream at 4800 on that line (low; to look at). Also
built `sipSimulateInternet` for the owner's real-modem test, and found my own
packet guard in Rtp had made lv-v90's unbuffered control pass for the wrong
reason (packets dropped for lack of a socket); keyed on close() now.

**Which impairment.** v34-in split: jitter only connects and moves 64 kB exact
both ways (~20 kbit/s; clean: 23); 0.5 % loss toward BinModem connects and moves
it all; the same loss toward us never connects — gaps in BinModem's L1/L2 at
5.36/5.44 s, our Phase 3 then waits after its J until a retrain, BinModem fails
in Phase 4 ("no S"). So the jitter buffer does its job and our V.34 receiver is
what cannot take a fill. `bm-wan` gained `lossTo` and gap timestamps.

This container has no raw UDP or TCP to the internet even with network access
"Full" (telnet to telehack.com:23 refused, no STUN reply), so nothing here was
tried against Netstalgia or sip2sip; `tools/sip/dial.js` is for that.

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

## Session — the 2026-12-03 real-modem runs (m19)

Inbound run 2026-12-03_09-24-35 (m17-check) and outbound run-out-2026-12-03_10-18-35
(test-outbound). Every failure was replayed from its own WAVs before anything changed.

Outbound V.32bis after V.8 retrained every call. Our caller hunts the S-to-S̄
reversal; the Conexant's answerer goes from AC straight to TRN. TRN's first 256T are
states A and C only, a line through the origin, so `trnAxis` takes that line as the
reference when no S comes. Its first form accepted AC fading into silence (bm-v32's
2-wire callers fell to 4800); every point must now sit at least 0.4 of the mean from
zero.

Outbound V.23 garbled the Conexant's forward channel. Its mark-to-space and
space-to-mark edges arrived about 0.2 bit apart through the ATA and the space tone
was 3 dB down, so spandsp's 30-70 % stability check threw bits. A vote ending at the
bit's centre, and each tone weighed against its own level, decode the recorded call
exactly; the old framer, kept in fsk-timing-check, does not. A first try mixed the
"no bit yet" marker into the vote count.

Inbound V.23 callers (automode 0) never connected: V.25's V.23 caller waits for the
answer tone to end, our V.8 gave up while its listener was part-way through, and
the probe chain had no V.23. Handshake now listens out what the listener still
needs and probes V.23 among the offered protocols. The 6 s late case first failed
because our own test caller gives up at 12 s; it offers V.34 and V.23 so V.23 is
probed first.

Inbound V.34 at 250 ms of extra delay retrained 30 ms before the Conexant's J:
2800 ms is §11.3.2.1.1's, and the J came 2.82 s after its S-to-S̄. Two round trips
are added.

An outbound V.90 dial through sip2sip (m18) reached Phase 4 and stopped: the far
digital modem sent one zero symbol between DIL and Ri, our analogue modem read that
group as TRN2d, and from then on only MP was hunted, so R̄ never registered and CPt
ran for 29 s until dial.js hung up. The replay found it in one pass; after the fix
it sees R̄, sends CP and reads MP from the same recording.

Compared with libv90modem's analogue modem (v90a.c), which designs its DIL so Ri's
start is known, skips Ri's first unit, reads R by five of six signs, needs two R
units before R̄ and counts TRN2d 24T from R̄, with a 3 s Ri and a 15 s Phase 4
deadline that end the call. Taken: five of six, two R groups, the count, and the
deadline as a retrain (our digital side's answer to its own timeouts). The count
had no observable effect (the MP hunt resyncs), so its test has no control. The
deadline broke v90-retrain-check's INFO1a control: with the digital retrain held
off, the analogue deadline now rescues the call, so that control holds off both.

The DIL reader: I first said one bad group ended our DIL. Not so: _dilRead is tried
on every group, even after Phase 4 has begun, and the DIL repeats until our S, so
the old reader, which kept its place on a miss, picked the DIL up again when it came
round, slower, and with the groups in between handed to the R reader (222 in the
test), which the five-of-six rule makes riskier. It now steps over a spoiled group
or a lost packet's silence in place and stops reading DIL after two spoiled groups
in a row. A test that assumed the damage was fatal had its control connect; it now
asserts the difference that exists (first pass against a later one, and no DIL
group at the R reader). Also: the digital modem reuses its segment objects on every
repetition, so a test that damages one must copy it first.

That fix turned lv-v90 §6's negative control green-to-red: unbuffered on its line
(40 ms of jitter) had failed only because a gap during Ri hid R̄. Measured after the
fix, unbuffered carries 128 kB exact there (Rtp's 3-packet reorder window covers
40 ms, V.42 repairs the rest), so no payload size could make a fair control. Nor
could "never connects" on a rougher line: at 120 ms of jitter toward us the
unbuffered call carried 32 kB exact 1 run in 3, at 200 ms 1 in 4. §7 (200 ms toward
us) therefore asserts what the buffer does: buffered at 220 ms, 32 kB exact and no
packet late; unbuffered, Rtp drops 18-19 % of packets every run (bar: 5 %). §6
keeps only its buffered checks. A first
reading blamed the buffer for one 128 kB failure (754 gaps, far clock at −500 ppm);
it did not recur in six runs and is the open §6 intermittent in HANDOFF. Also
learned: lvpeer's echo drops what its V.42 cannot take, so echoes stop near 512 bytes.

V.90 under loss (rows 34-41) is the line, not us: each 30 ms gap in Phase 3/4 or a
renegotiation sends the Conexant into a retrain, and after about 55 s it hangs up.
V.34 passes the same loss.

### The V.90 analogue modem's line watch (m23)

libv90modem's analogue modem watches its own receiver in data mode (`v90a.c`
`line_watch`), and ours now does the same. `V90Coder.decodeFrame` keeps each frame's
squared slicer error, `frameErr`. `_lineWatch` averages it over 32 frames and
compares it with the noise the constellation was designed for. That design noise is
each interval's closest two levels (`dmin`, the quietest level against its own
negative included), divided by `DIL.SPACING`, squared, and summed over the six
intervals. libv90modem uses twice TRN2d's measured noise instead. Over SIP and the
browser the samples are exact, so a measured noise would be the transport's ±1 LSB,
and a design on it would trip at the first small disturbance. The spacing the
constellation was actually chosen with is the same idea with a sensible floor.

The thresholds are libv90modem's:
- **Twice the design noise for 1333 frames (1 s)** means the line degraded.
  - If only the noise rose, the watch renegotiates down. The new rate is designed on
    a copy of the DIL route whose spread is raised to the measured noise, so
    `DIL.choose` picks wider sets. The rate is held below the current one.
  - It retrains instead if the received power moved 3 dB from its level 64 frames
    into data, or if this comes within 5 s of a line-driven renegotiation.
- **16 times the design noise for 333 frames** is a collapse, and it retrains.
- **Under a quarter for 6667 frames, after a step down,** it renegotiates back up on
  the DIL's own reading, to the best rate the call had.
- **At most three watch retrains without a minute of data between them;** each
  minute of data forgets one. The count is carried across `resumeFrom`.

libv90modem clears down once its retrains run out. Ours goes on renegotiating down
instead, because the modem has no cleardown path to take.

Building the test turned up two stalls in a retrain's own start-up, and both are
fixed.
- **S̄d hidden by noise.** Ja ends on §9.3.2.4's Sd-to-S̄d transition, which
  `sdMatches` reads strictly. In noise it was never read, so Ja ran on over the
  digital modem's TRN1d and Jd. The digital modem never heard S, and both ends sat
  in Jd for ever, even after the noise had gone. Now the end of Sd (the first
  non-Sd group) counts as the transition, and so does a Jd that passes its CRC.
- **No deadline on a retrain's start-up.** A retrain's instance has `_retraining`
  set until it is ready, and that switched off both the analogue modem's
  `P34_DEADLINE` and the far-end tone watch. A retrain whose DIL was swamped sat
  with SCR against DIL for ever. `_resumed`, set in `resumeFrom`, now lets both
  run, on the same START_RETRAINS count per call. A second retrain from a stalled
  retrain is a fresh instance, and the far end follows it on the tone.

`v90-reneg-check` has three new cases, run with V.42 off so every corrupted line
shows:
- **Noise σ 0.0005 from 12 to 30 s.** The rate goes down to 49333 at 13.7 s, with
  no bad lines at that rate, and back up to 56000 at 35.7 s. Control, no watch:
  56000 held, and 147 lines spoiled.
- **The level 3 dB down for good from 12 s.** The modem retrains ("line
  collapsed") at 12.2 s and is whole after. Control: 56 bad lines at the end and no
  whole ones.
- **Noise σ 0.003 from 12 to 30 s.** The watch retrains, the retrain stalls in the
  noise, its deadline retrains again at 28.9 s, and the call is whole at 56000 by
  the end. Control, with the deadline held off on every retrain's instance: still
  not carrying.

I first wrote the watch as a new harness, then moved it into `v90-reneg-check`
under rule 9. One assertion I wrote was wrong: I expected a second `ready` from the
harness after a retrain, but ModemDSP's `connected` fires once a call. It now checks
that a fresh instance is carrying, as `v90-retrain-check` does.

The watch also broke an existing case, "the analogue modem never hears Rd". That
case blinds the analogue modem's Rd detection to test the digital modem's §9.6.1
timeout. The analogue modem now slices Rd, R̄d and TRN2d as data, sees its error
collapse, and retrains within 250 ms, before the timeout can fire. The test's
premise, an analogue modem that notices nothing, no longer held; the modem was
right. The case now switches off the deaf analogue modem's watch as well, and its
assertion is unchanged. A new variant leaves the watch on and asserts that the
analogue modem retrains first ("line collapsed") and the call carries again.

### V.34 against libv90modem's (m23)

Our V.34 already had what V.90 lacked: a data-mode watch (step down at a σ² of
0.16 per dimension for a second, retrain when swamped at 0.29) and the same
§11.3/§11.4 start-up deadlines. Ours also steps back up, which libv90modem's V.34
never does, and it listens for the far end's tone from Phase 3, not Phase 4.
libv90modem's was better in two places, and both are now done.

- **A lost S̄ in renegotiation.** libv90modem's responder sends its S 300 ms after
  the far end's S even when it missed S̄ (`v34dx.c` DX_RN_S). Ours replied only from
  `_p3SbarFound`. Lockstep, with the initiator sending S where S̄ belongs, the
  initiator hit its "no MP" bound at 12.5 s, the responder hit "renegotiation
  failed" at 15.8 s, and neither carried text again by 22 s. Now `RN_S_ANSWER` sends
  `_renegTx` 300 ms after S, and both roles complete in place at 24000 with text
  exact. The fallback is plain V.34 only (`!_renegInData`), so V.90's digital modem,
  which reads S̄ through its own logic, is unchanged.
- **The step-down margin.** libv90modem steps down to the SNR it reads, less 3 dB
  (`rate_down`), and retrains when no lower rate is left. Ours stepped to the rung
  that just fitted (`_dataCap()`, margin 1), with the trigger at 0.16 only about
  1 dB above that rung's bound of 0.125. Noise at 46 dB stepped the call to 28800.
  - 2 dB worse, it sat at 0.140–0.156, over its bound, and one line of 450 was
    corrupted.
  - 3 dB worse, it stepped again, to 24000.

  `_stepDown` now asks for `RX_DOWN_MARGIN` 0.5 (3 dB), always goes at least one
  rung, and retrains at the lowest. On the same line it steps once, to 26400, and
  ends at 0.106 after the 3 dB worsening, with no further step.

Both are in `v34-retrain-check`, each with a control: the responder held to wait
for S̄, the old step-down, and the old rule at the lowest rung, where it did
nothing. One bug was mine: the first timing of the two-step case read every
renegotiation as 0 s, because the listener had captured the first block's time.

Left as they are: libv90modem ends a call after 4 start-up retrains in a row, after
60 s without data, and on 0.5 s of lost carrier. Ours proceeds past its 2 start-up
retrains by design, and leaves a dead line to the silence hangup and the far end.
It also adds the far end's MD to its deadlines, which only matters against a modem
that sends MD.

The V.34 regression passed except lv-v90 §6, which failed three times running
("754 gaps", never connected, far clock pinned at −500 ppm). With either change
switched off it passed, and with both on it passed as well, once nothing else was
running. All three failures ran while other tests shared the CPU: lv-v90 paces a
real libv90modem process at 20 ms a block, and a starved run is the §6 signature.
Unloaded, the full lv-v90 passes 16/16. Run lv-v90 on its own.

---
