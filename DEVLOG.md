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

## Session — a second modem: the CX93010 (m50)

The V.92 Conexant died testing m49. Its replacement, a USB CX93010 (Conexant, ACF)
at factory defaults on the same SPA2102, ran the clean plan on m48's code
(2026-12-10_15-45-35) and did markedly worse than the old modem's last clean run
(2026-12-05_15-48-27). Every failure was read by replay before any change. The old
modem's run then became the regression net: each of its 33 captures was replayed
through the pristine m48 tree and through this one. Where what we send diverges
from tx.wav, the reason was traced.

**V.44's encoder overran the agreed history.** Rows 13, 14 and 17 (V.22bis
automode), 22–29 (V.32/V.32bis) and 31 (V.34) all ended their flood in a DISC from
the modem. The CX93010 offers V.44 with N2 = 512, N7 = 32 and N8 = 1024 (the old
modem: 2048/142/8192). Our encoder, ported from BinModem, checked for a full
history only between strings. A match found, or a string extended, from just under
N8 carried C4 past it, e.g. 1022 → 1052. §7.11.4 requires the encoder to end
string matching and extension at C4 = N8T and reinitialise, and §6.2.1 says the
history never holds more than N8. A decoder that keeps exactly N8 then copies from
the wrong place. `_find` and string extension now stop at the room left before N8.
ec-check sweeps five parameter sets (including 512/32/1024 and an N8 that does not
divide evenly), three texts and three chunk sizes against a decoder that records
its deepest history. Its control, an encoder told twice the decoder's N8, must
overrun. The original encoder fails the sweep (2048/255/6144 reached 6376).
BinModem's encoder likely has the same fault.

**V.22 without V.8 heard its own guard tone.** Rows 8–12 (V.22 forced, and the
automode probe at V.22) failed in the anti-AA test. That test requires the
1200 Hz bin to beat the 1800 Hz bin by 3:1, so that a V.32 caller's AA is not
taken for V.22. On this line the ATA's return loss is about 15 dB (the old modem's
about 28), and our guard tone's echo held the ratio near 1.2 (the old modem's run
was 4.9). This was HANDOFF's long-standing watch item.
- Rejected: a magnitude floor with a settle time, which failed at 200 ms of echo
  delay.
- Rejected: a floor of the quietest lit blocks. An 1800.3 Hz far tone beats
  against our echo and slips under it.
- What stayed: the 1800 Hz bin is taken as a complex value on our own sample
  clock, so our echo is a fixed phasor there and a far tone rotates. The phasor is
  learnt (0.2 a block) while our guard tone is on and no far carrier is heard; the
  caller is silent 456 ms after our USB1, §6.3.1.2.1. Only the remainder counts.
- What "no far carrier" means took three tries.
  - First, "the matched filter below threshold". The full suite then failed
    v8-skip-check's automode V.22 case. Under eight-way load it failed 2 of 64
    (3 of 96 in all) against 0 of 64 (0 of 72) for m48. HANDOFF had a single
    earlier sighting of that case failing.
  - Recorded in memory (printing per block hid it): the filter lags the caller's
    onset by a block. That first block read 0.09 in the 1800 Hz bin and taught a
    phantom echo of 0.018, which then held the 3:1 test at the margin for the
    rest of the call.
  - Rejected: learning only after 100 ms of quiet (4 of 64, worse: the onset
    follows real quiet). Rejected: committing a block only once the next 160 ms
    stayed quiet. It fixed the onset, but lost echo delays of 400 and 500 ms,
    whose quiet window before the caller is about 611 ms less the delay.
  - Kept: a block is learnt only if its own 1200 Hz bin is under half its 1800 Hz
    bin as well. Our echo leaves 1200 Hz nearly empty, and a far carrier fills it
    from its first block.

v22-level-check holds echo at 40/200/500 ms and −10 dB for both classes, an
1800 Hz far tone that must still hold V.22 off, and two controls: the old
magnitude-only path must connect on the tone, and an echo-blind one never
connects. Replayed, rows 10 and 11 now connect at V.22 1200. Rows 08 and 12 find
the caller in the V.22bis probe and settle at 1200. V.22bis already came up,
since it detects by S1, so its tone assertion is scoped to V.22.

**V.90 against a modem without PCM.** Rows 32/33's CM carried V.34 but not PCM.
Our JM said V.34, and `_selectProtocol` then looked only for V90 in the
preference and chose nothing; the modem hung up. V.90 is advertised with V.34's
bit (V.8 §6.3), so on the answer side V90 in the preference now expands to V90
then V34. Our JM had already said V.34, and a JM naming what we then do not run is
a bug whatever the policy. The first version expanded it for both roles too, and
lv-v90 §5 caught it: the owner decided in the "SIP in the product" session that a V.90-only caller handed a JM
of V.34 clears down (no-deal), and that stands. Narrowing it exposed a latent bug.
V8Sequencer read `protocolPreference` from the shared config when the JM arrived,
not at start. In v90-retrain-check the answerer, built second, had rewritten it to
['V90'], so the V.34 caller found no deal. Handshake now passes its own per-call
copy, as CLAUDE.md asks of anything read after construction; the browser's
high-traffic mode runs both modems in one page. v90-retrain-check holds a V.90
answerer against a V.34 caller, with the old selection as the control that never
connects. Whether the CX93010 can do V.90 at
all is the owner's to check (`AT+MS?`). The plan's V.90 rows send only `AT&F`.

**V.34 at 3429: a Phase 3 failure now steps the symbol rate down.** In row 30
our answerer heard no J at 3429 twice (its §11.3.2.1.1 bound, about 6 s each).
That spent START_RETRAINS, and the third try went on at 3429. The CX93010's MP
asked answer→call 12 000, and the call sat in B1 at 12 000 / 28 800 until the
modem hung up 60 s later. Row 31 failed in Phase 4 instead, which already stepped
down, and connected at 31 200 at 3200. A J timeout now counts toward the
fallback, as HANDOFF had proposed since m61. v34-retrain-check loses one
direction's Phase 3 at 3429 for each role: both come up at 3200, text exact. Its
control does not count the failure, and the call stays at 3429 and never comes
up. Why the third try stalled in B1 rather than retraining is still open.

**The old modem's run, replayed.** Rows 01–21 (V.21, Bell 103, V.22, V.22bis,
V.23) are identical through both trees, transmit included: the anti-AA change
moved nothing there. Rows 22–33 connect identically and diverge in transmit 18–28
s in, at the flood. In each, the original encoder had overrun N8T = 6144 at that
point (6109 → 6154 in row 22; the old modem's 8192 hid it). The divergence is the
fix. Decoded data after it cannot be compared, since the recording does not answer
a different transmit.

**The BinModem and libv90modem peers.** Both builds were refused early in the
session by the sandbox's automatic permission check, and the bm-* and lv-v90
harnesses skipped. With the owner's go-ahead both built at their pinned commits
(libv90modem's tarball got a 403, and build.sh's clone fallback landed on the
pinned commit). Everything then ran: the seven bm-*, bm-wan and lv-v90. lv-v90 §5
is what caught the V.90 selection applying to the caller.

**The m50-check run (2026-12-10_18-11-19, CX93010).** V.22 and V.22bis 7 of 8,
with V.22 at LAPM / V.44 after V.8 or without. Every flood passed: V.32 and
V.32bis 131 lines, V.34 and V.90 261. `AT+MS=V90` still ran V.34 (its CM had
no PCM). Two things left:
- **V.22 row 1:** clean banner lines, then word salad from V.44. Replayed
  byte-faithful, the XIDs had crossed. The modem's own XID command came at
  1.54 s, and we answered it and started V.44. The link came up and the banner
  went out. Then its late answer to our command came at 2.80 s, agreeing the same
  parameters. `_receiveXid` built a new compressor on every XID, so our encoder
  restarted from an empty dictionary against a decoder still holding the banner.
  An XID response that agrees what already runs now keeps it. An XID command
  mid-link still renegotiates as before. ec-check holds it, with a control that
  rebuilds and garbles.
- **"no NO CARRIER" after `/bye`** on every V.32, V.32bis, V.34 and V.90 call.
  The flood was exact, so this is not data. Nothing of ours sends V.42's release
  (DISC, 8.7) on hangup; the far modem must notice the carrier stop. The old
  modem did; the CX93010 did not, within runtests' 20 s, above V.22bis.
  **Fixed at the owner's word:** `ModemDSP.hangup(done)` sends DISC (8.7.2). It
  waits for the UA, or 2 s of our own audio, while the caller keeps the line
  running. The SIP hangup paths call it. ModemLeg and answer.js add a 3 s
  wall-clock backstop, since a network clock stops if the far end does. A far
  DISC is reported as `carrierLost` (`far end released`), but only once our UA
  has fully left the encoder; stopping on the DISC itself would have cut the UA
  off. The first test run caught V.34: `_watchCarrier` returned early for pumps
  without `carrierOn` (V.34, V.90), so the release was never looked at. It is
  checked ahead of that guard now, and carrier detection is unchanged. At first
  I left the web path out, because both ends there are ours. The owner rejected
  that: a modem does not know what it is talking to, so its ATH releases on every
  path (CLAUDE.md rule 8). The second test run caught `done` firing inside
  `_emitBlock`: a caller that stopped the modem in it pulled the modem from under
  ModemLeg's clock loop. It now runs from a microtask. `v8-skip-check` holds it on
  V.22bis and V.34, with a control that drops without DISC and must end on
  `no carrier`. `sip-loop-check` holds answer.js's `/bye` releasing before its
  BYE, over real SIP/RTP.

**m51-check on the CX93010 (2026-12-10_20-15-11).**
- **Hangup:** every V.32, V.32bis, V.34 and V.90 call now ends with NO CARRIER
  after `/bye`. Before, none of them did. Calls are 15–30 s shorter.
- **The late-XID fix:** V.22 row 1 ran LAPM/V.44 with the flood exact.
- **V.22 rows 2–4 failed (NO CARRIER).** Our transmit was identical to row 1's
  until 8.58 s, and it replays identically against m50's V.22 calls too. The
  modem failed its own handshake (HANDOFF has the detail).
- **V.22 (m53): with V.8 offered 2 of 4, without V.8 4 of 4.** That made it
  4 of 9 against 6 of 6. With V.8 offered, ANSam times out and our V.22bis
  answerer runs: USB1 to our SB1 took 2.13 s, where the V.22 class takes 1.23 s.
  It waited for the demodulator's `training-done`, which comes after a 270 ms
  S1 window and then spandsp's 270 + 765 ms sustain. The clause, and the file's
  own header, answer the caller's 270 ms at once. Moving SB1 to the end of the
  S1 window exposed the next fault. The sustain stage drops V.42's bits, so a
  BinModem caller entering data early (its known deviation) lost its ODP and
  gave up. The answerer's DATA now ends the stage, its circuit 109 per
  §6.3.1.2.2 c). `bm-nov8` holds both. A BinModem V.22 caller against our
  V.22bis answerer gets SB1 940 ms after USB1, and the call connects with LAPM.
  The control holds the reply as before: 1980 ms. The old modem's V.22 and
  V.22bis captures replay identically, except row 12, the same path, which
  diverges at our earlier SB1. The CX93010 has no V.90 (the V.34-only -22Z,
  `+GMM: V34`). The seller agreed.
- **m54-check (2026-12-10_21-28-46): every call passed.** V.22 with V.8 offered
  6/6 (was 4 of 9), without V.8 2/2, V.22bis 4/4. Two of the V.22bis calls ended
  NONE, the open MNP item in HANDOFF.
- **test-full.ps1 on m54 (2026-12-10_21-44-01 to 23-57-06), against m48 on the old
  modem:** clean 30/33 (33/33), degraded 21/27 (24/27), internet 22/25 (25/25), m24
  14/15 (15/15), outbound 15/20 (19/20), bulk 6/16 (6/16), Netstalgia 3/3 (3/3,
  V.90 at 56000). On this modem, m48's code scored 8/33 clean. Read, not fixed:
  - **The V.34 Phase 3 fallback's second step.** It fired in 20 calls and 15
    connected (every V.34 pass "fell back from 3429"). Five did not: internet
    11–13, degraded 27, m24 13. In each, 3200 also drew no J. At 2400, Phase 4
    heard no MP from the modem yet went to MP′ and data about 3.2 s apart, and the
    modem never connected.
    **Replayed (byte-faithful): the answer modem's Phase 3 recovery is not the
    clause's.** In each failure the CX93010 sent no S after our J: it had missed
    our J. In row 04 (auto, same line) its S came 0.25 s into our J. §11.3.2.1.1
    then has the call modem transmit nothing and listen for Tone A or INFOMARKS_a
    (on which it sends INFO1c). §11.3.2.2.1 has the answer modem, on no S-to-S̄
    600 ms + RTD into J, send 70 ms of silence and then INFOMARKS_a, and
    §11.3.2.2.2 the same when the caller's J is late. Ours keeps the deadlines but
    goes silent, then retrains after 2.8 s + 2 RTD (m50: a symbol rate lower). Both
    ends waited 3.2 s in silence. Our `_startupTimeout`'s retrain is in PROTOCOLS
    as "the action on expiry is the clause's"; for these two answer-side bounds it
    is not. The INFOMARKSa step already exists in Phase 2 (§11.2.2.2.4). After the
    retrains run out, the start-up "goes on" (documented) and enters data without
    the modem's MP, which never connects. Every clean V.34 pass on the CX93010 also
    began with a missed J at 3429.
    **Fixed (m55), as asked.** `_p3Recover` (called from the `j-answer` cap and
    from the phase4 J gate, answer role only, not under V.90, at most
    START_RETRAINS a call, counted apart from retrains so a later tone B is still
    answered) schedules `_beginMarks`. That keeps Phase 2's `_p2` (rtd, INFO0s),
    re-arms its receiver (settled false, peerInfo1 cleared, INFO decoders
    emptied), lowers `_symCeil` (the m50 step-down, factored into
    `_lowerSymCeil`), resets Phase 3/4 reception and the canceller as a retrain
    does (`_resetP3`, factored out of `_beginRetrain`), and runs Phase 2 from a
    70 ms silence straight into the existing INFOMARKSa step. That step's `next`
    is INFO1a; its tone B interrupt is the retrain. Neither our call modem nor
    BinModem's (training.rs: "no J from the answer modem", a failure) answers
    INFOMARKSa from Phase 3 (§11.3.2.1.1); both retrain at their J bound. So the
    INFO1c branch is exercised only by a real modem. v34-retrain-check's two
    "cannot hear Phase 3" cases now assert that the answer modem sent INFOMARKSa
    and answered the caller's tone B from it. Its control turns off both ways a
    Phase 3 failure is counted (`_p3Failed` and `_p3Recover`); with only the
    first off, the answer modem's INFOMARKSa still stepped down. A first version
    named the helper `_stepDown`, which shadowed data mode's method of that name
    and broke the lopsided and Phase 4 cases; that was caught by the same harness.
    Replays: internet row 12 sends INFOMARKSa at 10.14 s (our J began at 9.26 s;
    TRN ran from 7.17 s). Across the 61 V.34/V.90/auto captures of test-full, the
    recovery fires only in calls whose call.log says "start-up failed at 3429" (or
    3200), each diverging at the J cap. The other answer-side replays match up to
    the V.42 DISC at hangup, which replay does not reproduce. Some outbound replays
    (our call modem) diverge at 8.6 s or 22.3 s, at the same points with m54's
    V34.js.
    **m55-check (2026-12-11_11-04-34): 9 of 12.** The CX93010 never answered
    INFOMARKSa with INFO1c. In row 01 it sent tone B 10.8 s in; we retrained, and the
    call came up at 3200. In rows 05 (3200) and 11 (3429) it sent nothing at all:
    rx.wav after INFOMARKSa is our own INFOMARKSa echoed, the same spectrum 15.6 dB
    down. Both hung until NO CARRIER at 95 s, where the old silence-then-retrain
    usually rescued such calls. Row 03 looped in Phase 2's INFO0a× before Phase 3,
    unrelated. Rows 04 and 06–09, and 12, began at 3200 (the modem's INFO1c) and
    connected first time.
    **Fixed (m56): INFOMARKSa from Phase 3 is bounded.** Past S_GATE_TIMEOUT + 2 RTD
    (the call modem's §11.3.2.1.1 window), the answer modem retrains (§11.5.2.1
    allows it in Phase 3) through `_startupTimeout('INFO1c')`, the INFOMARKSa
    step's own retrain path. The bound wraps that step's interrupt only when
    `_beginMarks` enters it; Phase 2's §11.2.2.2.4 use is unchanged. Replays of
    m55 rows 01, 05 and 11 retrain 3.1–3.3 s into INFOMARKSa. v34-retrain-check
    has a section: a caller deaf to our Phase 3 that then sends nothing gets our
    retrain 2.88 s in. Its control, no bound, is still in INFOMARKSa 10 s on.
    `npm test --full` on m55 failed bm-wan's v34-hybrid-long (BinModem "no S from
    the answer modem in phase 4", 2 late packets and a reprime). It ran while I
    replayed captures alongside it; alone it passed 4/4.
    **m56-check (2026-12-11_13-17-44): 12 of 14.** Rows 12 and 13 (auto, 3429)
    went INFOMARKSa, our retrain about 3 s later, then connected at 3200: the
    bound did its job. The modem never sent INFO1c. Rows 07 and 08 (delay 60)
    failed as internet 11–13 did on m54. The modem missed our J at 3200 twice.
    At 2400 it heard our J, but we heard no MP from it, and with START_RETRAINS
    spent (the bound's retrains count there) Phase 4 went on to MP′ and B1 at
    21 600. The modem never connected. The other ten connected, five of them
    first time at 3200.
    **Which Phase 3s the modem misses (replays of all 57 V.34/V.90/auto captures of
    test-full, m55 and m56; 97 Phase 3 attempts).** Missed means it never sent S
    after our J. On a plain line: 3429 missed 10 of 26, 3200 none of 28. With
    `--sim delay`/`--jitter`: 3200 missed 7 of 29, 2400 6 of 12. Nothing on our
    side separates heard from missed: the same INFO1c requests (pre-emphasis 1–2,
    power reduction 3 dB), the same round trips, and INFO1c to J the same within
    about 10 ms. When it hears J its S follows at a fixed delay plus the round
    trip. rx.wav carries our own signal back through the ATA's hybrid at about
    −15.8 dB, so it shows what the ATA played to the modem. Its lag against tx.wav
    is constant through every Phase 3 (all 97), so the ATA never slipped. In a
    missed attempt the modem is silent throughout. The 1800 Hz peak in our tone A
    is §10.1.2.1's guard tone, at nominal as specified. At 3429 a modem that did
    hear J then often rated our transmitter at 12 000 in its MP (31 200 at 3200).
    So our 3429 signal, and our 3200 one under delay, are marginal for its
    receiver. m57-check varies one thing at a time: `--v34-emph off`, and a new
    diagnostic, `--v34-p3-trn s` (Phase 3 TRN length, read back by replay.js like
    the Phase 4 one). Our 2 s TRN is the old Conexant's. With INFO1a, S, S̄ and
    PP it fills most of the call modem's §11.3.2.1.1 2.8 s budget. The user ruled
    out hanging up when the retrains run out: robustness first.
    **m57-check (2026-12-11_14-43-42): 21 of 24; neither variant helps.** At 3429
    on a plain line: by default, 4 of 4 heard our J and then failed in Phase 4.
    `--v34-emph off`: 2 the same, 2 missed J. `--v34-p3-trn 1`: 1 connected at 3429
    (33 600 / 28 800, flood exact), 2 missed J, 1 NO CARRIER in Phase 2.
    `--v34-p3-trn 0.5`: 3 failed in Phase 4. Every Phase 4 failure is the same
    MP from the modem: answer→call 12 000, Θ 0, ack 0. It never acknowledged our MP,
    so it never decoded it. The one success had MP 33 600, Θ 0.3125. With delay
    60 the default was 3/3, emph off 2/3 and p3-trn 1 2/3 (each loss: J missed at
    3200, then at 2400, no MP). Tested and refuted: our J running into the modem's
    Phase 3 (§11.3.1.2.4 keeps J until S-to-S̄, and our jitter buffer lengthens
    that). Measured at the modem, the tail was 165–195 ms in every 3429 call,
    including the success, and 275–295 ms in the 3200 delay calls that worked. So
    3429 is a coin toss in the modem's training on our signal (1 good of 12 here),
    with our side the same each time. Row 12 and m55's row 03 hung in Phase 2's
    INFO0a× until NO CARRIER at 95 s: a recovery that never ends, ours to read.
    **The Phase 2 hang was V.8 (m58).** In both, rx after our "Phase 2" is the
    modem's CM (980/1180 Hz) to the end: it never got our JM. Our V.21 receiver
    decoded CM up to 3.94 s, nothing for 200 ms (m55: 240 ms) as the echo of our
    JM's onset came back, then CM again. "CM absent 200 ms in JM_ON" fired at the
    hole's end, took it as CJ, and cut JM after about 0.3 s, short of the two §8
    asks. Across 123 captures the longest CM hole under our JM before CJ was 80 ms
    in all but these two. The rule never fired in a call that connected. Fix:
    `_cjPossible`, absence counted only from a CM octet received once two JMs
    (and the 75 ms before them) were out. A first version gated the check's time
    instead; with a short JM (V.34 alone) two JMs take 330 ms and it still fired.
    v8-check's new section caught that. It holds a 240 ms hole just after JM
    starts, with the old rule as its control. The lost-CJ case still proceeds
    200 ms after CM stops. The Phase 2 loop itself is §11.2.2.2.1's: left.
    **More 3429 diagnostics (m58):** `--v34-rolloff3429 b` (both ways; BinModem
    uses 0.1) and `--v34-p4-16-db x` (our 16-point Phase 4 TRN and MP, which this
    modem's J asks for; d-modem's is 1.1 dB above its S). Both are read back by
    replay.js and default to today's values. m58-check also runs auto, V.32bis
    and V.22bis for the V.8 change.
    **m58 results (run 2026-12-11_16-24-05): 21 of 21 connected, 17 of 21 passed.**
    No Phase 2 hang; auto 3/3, V.32bis 2/2, V.22bis 2/2. 3429 still 0 of 17
    (11 Phase 4 with the far MP at answer→call 12000, 6 Phase 3 S-to-S̄ misses);
    every call fell back to 3200 and connected at 28 800–31 200. Roll-off 0.1
    changed nothing. The +1.1 dB 16-point Phase 4 level changed nothing at 3429
    and broke 3200. All 7 calls with it saw the modem retrain within 6 s of data
    (none of the 10 without it did), and in rows 08, 13 and 14 that retrain
    failed (no MP ack in 5 s, then Phase 3) and the modem hung up at 35.8 s. A
    TRN hotter than the data that follows misleads the far gain: refuted.
    The round trip is 153 ms in every call, as in every run since m49. 3429 worked
    with this modem only at 113 ms, and gave 4800 from about 133 ms, so 3429's
    failure here is the known delay sensitivity, not something new. d-modem got
    21 600 at 186 ms; why our 3429 signal is the more delay-sensitive is still open.
    Both diagnostics removed (m59). The 153 ms is almost all the ATA: our echo
    comes back through its hybrid a constant 134.6 ms after we send it (104.5 ms
    in m50's calls), which is its playout buffer plus a packet each way.
    m60 also removes the older 3429 diagnostics (`--v34-p3-trn`, `--v34-p4-trn`,
    `--v34-emph off`, `--v34-hc3429`), none of which changed the result. The ATA runs jitter level
    high with adjustment off (the owner's settings from earlier testing).
    **m59 results (run 2026-12-11_17-03-31): 9 of 9 passed**, all at 3200 (31 200
    both ways but one at 28 800 receive), 3429 0 of 9 again (7 far MP 12 000, 2
    S-to-S̄). `--ptime 10` moved nothing: round trip 153.1–153.3 ms and echo lag
    133.9 ms with either packet size. The ATA's buffer is a fixed time at its
    "high" jitter level, not a count of packets. The m63 finding that 30 ms
    packets added ~60 ms must date from before adjustment was turned off. Next
    (m65): the same calls with the ATA's jitter level lowered. Bundles skip
    m60–m64 so their plans do not collide with the older experiments'.
    **m65 at the ATA's jitter levels (runs LOW and MEDIUM, 2026-12-11), all 16
    calls connected.** 3429 held in 5 of 6 at medium (round trip 133 ms, echo lag
    113.9 ms) against 0 of 26 at high (153 / 133.9). At low it held in only 2 of 6
    (echo 103.9 ms; round trip 113 ms in rows 1–4, 133 ms in 5–6). It held in
    rows 1 and 3 (113 ms) but failed rows 2 (113 ms, far MP 12 000), 4 (Phase 3)
    and 5–6 (133 ms, MP 12 000). So the round trip alone does not decide it:
    medium at 133 ms works and low at 133 ms does not. One guess is a buffer so
    small that our send times, which follow arrival gaps of up to 36 ms, starve
    it into holes in the modem's training, but the captures cannot show the
    ATA's playout. Where 3429 held, the modem received us at 33 600 and we
    received it at 28 800 (its MP offered 33 600): our 3429 receiver is now the
    limit. V.32bis 2/2 at low; at medium one call came up with no error control,
    retrained twice to 7200 and failed the echo check. Earlier "low" failed
    simulated in-order jitter toward the ATA, which is why the rig ran "high".
    **Reading m58–m65 again (38 V.34 calls replayed).** Every 3429 failure in
    Phase 4 is the same: the far MP gives answer→call 12 000 with Θ 0 and never
    acknowledges ours, while a success gives Θ 0.3125 and acks. Our side's timing is
    identical in both to the millisecond, and our echo lag holds within two
    samples through all of Phase 4 at every level, so the ATA does not slip.
    Low against medium (2/6 against 5/6) is not significant (Fisher p ≈ 0.24);
    high against both together (0/26 against 7/12) is. Our Phase 2 reversal
    timestamps run one block late: our round trip reads the echo loop plus 8.7,
    18.7 or 28.7 ms, and our tone A answer goes out about 20 ms past the nominal 40 ms,
    so the modem's estimate is inflated too. libv90modem trains its canceller from
    its own TRN plus its round trip plus 20 ms, because the far end's previous
    signal runs on for a round trip. If the CX93010 does the same in Phase 3 with
    a bounded allowance, our J running a round trip into its PP and TRN would spoil
    its canceller, and hence its reading of our full-duplex Phase 4: untested.
    libsynthmodem (the C port) is our JS before m55, so it would behave the same.
    **m66: the Phase 2 fix and two J diagnostics.** The reversal's instant now
    comes from the absolute sample counters (`_ecTx`/`_ecRx`), not the block-local
    ones, which could sit up to a block apart. Their lead is added in: the least
    transmit-over-receive seen at a block's end. It is 0 in answer.js and loopback,
    and 60 ms behind the product's jitter buffer. Without it, sip-server-check §2h
    (V.90 through a simulated internet) stalled in Phase 2: the reversal read 55 ms
    early. Timing from block arrival instead counted answer.js's late packets
    (blocks of 80 and 240) as round trip. On the m65 replays our round trip
    reads the echo loop plus about 2 ms (high 134.9–136.6, medium 114.9–116.6,
    low 106.6), and our tone A answer lands exactly 40 ms after the reversal. A
    new v34-retrain-check section holds the round trip to within 32 samples on a
    120 ms line for both block orders and sizes, and with the receive 60 ms behind;
    the old formula read up to 160 ms.
    `--v34-j-cap ms` ends our Phase 3 J after that long, and `--v34-j-stop s` ends
    it on the far S rather than S̄. Both test the canceller theory: J runs 200 ms at
    low and medium but 219–240 ms at high. `tools/sip/plans/m66-check.txt` runs
    them at high. The new timing exposed two existing faults, both fixed:
    - **A renegotiation whose S̄ was lost** failed at 7 of 12 delay alignments, in
      m65's code too. Without S̄ the receiver never learnt the far end's
      reflection, so MP decoded only when the default happened to be right. The
      receiver now also decodes the other reflection and takes whichever finds a
      CRC-good MP (`_altBits`, `_findMP`): 12 of 12 complete in place.
    - **A responder took its new receive rate at the bare bound.** Our own step
      down leaves a 3 dB margin (`RX_DOWN_MARGIN`); a responder to the far end's
      renegotiation used `_dataCap()` with none, and stepped down again when the
      line worsened 3 dB. The old timing made both ends start at once, which
      hid it. A responder whose receiver is already past its rate's bound now
      steps down as its own step down would; one that is fine keeps its rate.
      v34-retrain-check has a case where only the answer modem may step down,
      which fails without this.
    **m66 results (run 2026-12-11_23-53-21, the ATA at high): 18 of 18 passed**,
    every one at 3200 after 3429 failed (31 200, two at 28 800 receive). Round trip
    134.9–136.6 ms as replays predicted. 3429 failed in all 18: 13 on the far MP at
    12 000 / Θ 0, 5 with no MP (Phase 3). On replay our J ran 94 reps (219 ms) with
    no option, 86 (200 ms) stopping on S, 69 (161 ms) and 52 (121 ms) under the
    caps, and the modem's MP was the same each time. So the J tail does not spoil
    its canceller, and our Phase 2 timing was not the cause. High is now 0 of 44.
    A libv90modem real-modem test was planned next and dropped before building:
    its answering Phase 2 sets `allow3429 = 0` and its data pump runs 2400, 3000
    and 3200 only, so against the CX93010 it would show 3200, which works already.
    BinModem runs 3429 (bm-v34 §3) and is the reference to put there instead.
    The owner tabled the 3429 work after m66.
    **The m67 battery (runs 2026-12-12_12-18-22 to 14-18-52, CX93010, ATA at
    high).** Clean 30/33, degraded 24/27, internet 22/25, m24 15/15, outbound
    17/20, bulk 8/16, Netstalgia 3/3; against m54 on the same modem 30, 21, 22,
    14, 15, 6 and 3, and against m48 on the old modem 33, 24, 25, 15, 19, 6 and 3
    (119 of 139 against 125). Read without changing code:
    - Internet 04, 06, 15: 3200 lost Phase 3 twice, 2400 drew no far MP, and with
      the retrains spent we went into data; the modem hung up at about 94 s. m54
      lost rows 11–13 so. Row 05 (auto, delay 60 with jitter 20) passed where
      04 (no jitter) failed, so chance at these round trips. Replayed exact; the
      m65 code reads their round trip 17 ms longer (2026 against 1893 samples).
    - m24's `/reneg 24000` took both ways to 24 000; the modem then renegotiated
      up and our responder, its receiver within bounds, took 28 800: correct.
    - Degraded 12: V.42 detection heard no ODP (the CX93010's V.22bis habit,
      also clean 16 in m54); two flood lines lost to 0.5% loss without it.
    - Outbound 14: outbound V.23 garbled the modem's forward channel on our side
      (the modem read ours); the centre-vote fix was tested on the old modem.
    - The old modem's final clean run (2026-12-05_15-48-27) through m67: 32 of
      33 replays reach the day's CONNECT, V.90 49 333 and V.34 31 200 included,
      though most transmits diverge. Row 12 (V.22, no V.8) reaches SB1 at 6.24 s
      against 7.26 s, from answering a V.22 caller's ones at once (§6.3.1.1.2),
      so its V.42 detection ends before the recorded ODP: NONE in replay, a stale
      far end, not a live failure (this battery's V.22 calls ran LAPM).
    Judged a net improvement; protocols left as good enough for now.
    Agreed next path (HANDOFF Forward 0): a second hardware modem on the ATA's
    other port, calls between the two relayed and recorded through the PC, to
    tell our signal's faults from the rig's and the CX93010's own habits.
  - **NONE where the CX93010 answers or calls:** outbound 10–12 (our V.42
    detection gave up 1 s after starting, with garbage bytes after), clean 16
    (V.22bis, a flood line damaged with no error control).
  - **Degraded 18 and 24** (0.5% loss): connected, then the modem hung up in the
    flood.
  - **V.23 18/21 and degraded 14/15:** no NO CARRIER after `/bye`. V.23 has no
    V.42 to release, so this is the modem's carrier detect.
  - **Bulk:** the no-V.42 rows fail as before (the RTP stall item). V.42 rows 10
    and 14 stopped short (73 and 68 kB of 82).
- **The full suite on m51:** 96 of 97 passed. lv-v90 §6 had 754 gaps while I ran
  replays alongside it; alone it passed 22/0 with 4 gaps.

**Read, not fixed.**
- **V.23 rows 18–21.** The modem's PC got about 228 non-ASCII bytes, the same
  pattern each time, in place of the 417-byte banner right after CONNECT; later
  text came through. Our tx.wav decodes exactly with our own receiver, and it is
  not a 600 baud, inverted or Bell 202 reading. Rows 19–21 lacked NO CARRIER after
  our BYE. Both look like the modem's side; owner experiments are in HANDOFF.
- **V.22bis rows 15/16.** Our receiver never saw the caller's 2400 ones; the
  traces are in HANDOFF.
- **Our XID response carries our own V.44 proposal** (2048/255/6144), not the
  agreed values. §7.4 has each side take the lesser of the two, so it is legal;
  left.

README.md needs no change.

## Session — the 2026-12-05 battery read; T401, R3's patience, dial.js's probe (m49)

The battery after m48 (clean 33/33, internet 25/25, m24 15/15, degraded 24/27,
outbound 19/20, bulk 6/16, Netstalgia 3/3) was read by replay before any change;
every replay was byte-faithful against tx.wav. Three changes followed, agreed with
the owner first.

**LAPM restarted T401 on a poll.** m24's notes of "no reply" (rows 05/06/11/12:
V.32bis `/reneg`, V.34 `/retrain` and `/reneg 24000`) were our reply's I frame lost
in the retrain and resent 38–60 s later, when the Conexant next sent data. After a
retrain the Conexant polls RR P every 1.0–1.2 s; `_acknowledge` restarted T401 on
each, though N(R) acknowledged nothing new, and our T401 (1035–1615 ms, from the
measured round trip) never ran out. In call 05 the first `/reneg` recovered only
because T401 was then 1077, under the poll interval; that expiry raised it to 1615
and the second stalled. Now the timer restarts only when V(A) moved; ec-check holds
a peer polling every 0.9 T401 (fails on the old code) and a partial acknowledgement.
BinModem's lapm.rs, the source of the port, likely has the same. This corrects m27's
reading that those rows were runtests.ps1 alone.

**Degraded 21: R3 forever.** Over the lossy simulated internet our V.32bis answerer
reached R3 at 12.2 s; the Conexant sent R2 until 30.4 s, never hearing it, then went
silent, and we sent R3 until it hung up at 55 s. Nothing watched that stage:
RETRAIN_PATIENCE covers retrains only, R1_PATIENCE the answerer's R1. V32.js and
V32bis.js now begin a retrain after 12 s of the last rate signal unanswered (R3
without E for the answerer, R2 without R3 for the caller). R3 can follow R2 by
8.7 s on v32-echo-check's 400 ms one-way line, so 8 s, the first try, failed it; E
follows R3 in about 1. It does not step the rate down. The capture's replay
retrains at 24.0 s, before the Conexant gave up at 30.4. v32bistest's "caller that
needs S" controls refuse that retrain: it sends S, and rescued them.
v32-retrain-check makes one end deaf to that signal, both roles and both protocols,
with a control refusing the retrain that never comes up in 40 s.

**The bulk rows' RTP stall.** In every `--ec off` call, and never one where our V.42
ran (even when it fell back to NONE), RTP arrivals stopped for seconds; `--bulk-after
8` did not avoid it, and after V.8 it began about 0.5 s after the echo of the
Conexant's garbage did. From the captures it is not possible to tell the PC from the
network or the ATA, so dial.js now logs `host stall N ms` (a 10 ms hrtime probe) and
`rtp gap N ms` at 100 ms or more, with the call time, and counts host stalls on the
stats line. Checked against a local answer.js: none on a clean call, both lines at a
400 ms block made by a preload.

Read, not changed: outbound 04 ended at 7200 (AT#UD 34/35) and the Conexant still
decoded our idle as garbage while our receive was exact; the mirror +1 rows retrain
about 1 s into data in both runs. Degraded 27: a retrain spent the `/bye` wait.
Degraded 09: the third time, no NO CARRIER and an empty AT#UD. The far clock of 390
ppm at `--jitter 100` is the PI's reading in a short call (−126 to +310 across the
bulk calls), not a clock. README.md needs no change. `plans/m49-check.txt` reruns
the m24 rows and the degraded internet V.32/V.32bis rows.

## Session — the harnesses' comments trimmed (m48)

CLAUDE.md rule 9's 20% for `tools/tests/`: 24.5% → 19.9% over 98 files (5873 →
4511 comment lines), every file identical to the old tree under esbuild
minify-whitespace. The long tail: v90-dil-level-check 53% → 31%, boxsheet 49% →
28%, ttftest 38% → 19%, uitest 767 → 463 comment lines. v34-phase3-check stays at
41%: its header is §10.1.3's clauses quoted literally, which is the transcription
it exists to hold. The ITU citations stayed everywhere.

Stale claims corrected on the way: petsciitest's header said the face was not in
the registry yet; sitetest's said an absent site.json gets defaults (absent is
fatal); v34-phase4-signal-check's carried backlog history. Repo-doc cites removed
from v32-startup-check (PROTOIMPROVE.md, a retired document), uitest, xfertest,
telnettest, sysoptest, embedhosttest, urltest, sinktest and
tools/petscii-derive.js. Kept as printed: run-tests.js's "copy each *.example into
place (CLAUDE.md)" and v90-map-check's "see PROTOCOLS.md" — messages to the person
running them, not comments.

Lesson: four of the specs were written from block listings without rereading the
file; two of those cut into the middle of a block (a `//` paragraph landing inside
a JSDoc, a sentence losing its second half). Code-identical, so samecode could not
see it; only reading the result back did. Read a header after replacing it.

## Session — public/'s comments trimmed (m47)

Same method as m45 and m46 (esbuild minify-whitespace of every changed file
against the old tree, so the code is identical). public/ 42% → 26%: fonts/index.js
61% → 25%, main.js 41% → 27%, renderer.js 46% → 26%, terminal.js 36% → 23%,
fontscale.js 62% → 39% (mostly @param lines), and the small files to 15-40%. The
font registry's per-entry essays (aspect derivations, design grids, why each hidden
entry exists) are now two to five lines each; the derivations themselves are
FONTS.md's. No repo-doc cites remain in public/ (four DEVLOG/HANDOFF pointers and
the FONTS.md/PETSCII.md section references went).

Stale claims corrected: main.js said narrow screens start on a taller font (the
default is the same on both); its header-width note said the measurement runs with
the width override cleared and, further down, that doing so is wrong (fitBar lays
the column out at its available width, which is what the note now says);
fontscale.js said the device box derives from the snapped ink extent (it is
`round(cols * pitchX)`, the fractional pitch); renderer.js's header narrated the
old overlay bugs; terminal.js's TelnetFilter block still announced the move to
lib/telnet.js. The orphaned docs above DERIVE_THRESHOLD, STRETCH_X and the
altfonts header were moved to the functions they describe (deriveOutlineBitmap,
classifyStretch, updateFontUI). terminal.js's ANSIParser comments, including its
two BUG FIX notes, are untouched: the licence header calls that class unmodified.

The checker caught two of my own slips, both a JSDoc whose closing `*/` my
replacement range swallowed (rxjitter.js, fonts/petscii.js); either would have
commented out the code after it. A range must end on the block's own last line.

## Session — lib/ and server.js comments trimmed (m46)

Same method as m45. server.js 42% → 31%, lib/ overall about 38% → 24%; no repo-doc
cites left in either. Corrected on the way: lib/site.js's header still described
the best-effort loader (a malformed file degrading to defaults) that configload.js
replaced; every key is validated and a bad one stops the server. The long
rationales (the strict loader, the uniform BUSY, global bypass pacing, scrypt's
memo and single slot, the port policy living only in site.json) are kept as one or
two sentences each. Checked: code identical, and sitetest, sysoptest, logtest,
telnettest, netguardtest, throttletest, httptest, dnstest, idletest and directtest
pass.

## Session — vendor/'s comments trimmed (m45)

Asked: retire HANDOFF Forward 1 (done in m44) and carry on with the comment trim
(rule 9).

- **Method.** Comments only, each file checked code-identical by esbuild
  `--minify-whitespace --legal-comments=none` against a copy of the tree from before;
  licence headers kept whole. Doc blocks that had drifted away from their method
  (V34, V90, V32, Handshake) moved back to it.
- **vendor/ went from 39.9% to 25.4% comment** (11 184 of 28 016 lines to 5 728 of
  22 560); the rebuilt bundle is 1.01 MB, from 1.13. The big files: V22 50→28%,
  Handshake 43→26%, V32 40→34%, V8 43→32%, V22Demodulator 39→24%, FskCommon 46→26%,
  V8Sequencer 36→29%, V90Mapper 40→29%, V34Phase3 57→40%, V34 44→21%, V90 41→19%.
  The ITU citations stay, so the protocol files will not reach 10%.
- **Stale claims corrected, for the record of what they had said.** V22.js's banner
  called V22bis "TESTING / NOT KNOWN WORKING" and unadvertised; it is the default and
  connects to real modems, and both its ends exist (its constructor still said
  originate fell back to the answer flow). Handshake's registry repeated that.
  Primitives said V.32bis and V.34 had been removed and kept
  CostasLoop/GardnerTiming/LMSEqualizer for a future V.22bis fix. V34Phase4 and
  V90Phase4 said MP, CP and E crossed as DLE-framed bytes, "wired to nothing yet";
  V34 and V90 send them modulated. V34Phase3/V34Phase2/V90Phase3 said nothing is
  measured from PP/TRN; V34 trains its equaliser on them (L1/L2 and DIL still are
  not analysed here). V22Demodulator quoted V22.js's old 0.02 detection threshold;
  ModemDSP and Handshake's `skipV8` described synthmodem's `auto` backend and
  slmodemd-pjsip; synthlink-config.js said the link was pinned to V.21 because
  V.22/V.22bis/V.23 had no clean loopback.
- **Dropped as history:** V22's PEAK_TARGET steps (0.15, 0.25, 0.32) and the guard
  tone's "optional" episode; V.23's pre-port bugs (rounded symbol period, 0.4
  amplitude); V.21/Bell 103's extraction into FskCommon; spandsp source paths under
  /home/claude.
- **Result:** `npm test` 93 of 93, 10.8 min; browser-path check OK.
- **Scratch-tool lesson:** a `*_gen(…) {` generator method line starts with `*` and
  was once taken for a comment line and deleted; the code check caught it.

## Session — the test suite's lanes (m44)

Asked: HANDOFF Forward 1, the suite shrink, while the owner's full real-modem run goes.

- **Where the time went** (12.2 min run, 2 pool slots on 4 CPUs): the SOLO lane was
  about 732 s of the wait (uitest 148, sip-server-check 144, sip-loop-check 105,
  v8-skip-check 104, phasetest 50, v34-phase2-recovery 48, lost-carrier-check 41,
  directtest 32); the pool's 257 s of work finished long before it.
- **A BROWSER lane.** boxjointest, embedhosttest, sinktest, uitest and urltest
  (181 s) were SOLO only because they read config/site.json, which the scratch-config
  writers swap. Those four writers (idletest, logtest, sitetest, sysoptest) now run
  first, then SOLO and BROWSER start together, BROWSER on one of the pool's slots.
  `TEST_JOBS=1` is still all serial.
- **v8-skip-check** queued its two deaf controls, which always run their full 30–40 s,
  last in a pool of four; they now start first.
- **Looked at, left alone:** sip-server-check is nine real trainings of 9–15 s each
  (timed step by step), and its 30 s time-limit call is the cap from m38; faster
  protocols on its web dials would save seconds and change what a section dials.
  uitest is 75 page boots; its fixed waits total about 40 s.
- **Result:** `npm test` 93 of 93, nothing skipped (bmpeer built this time), 10.8 min:
  the previous 12.2 min skipped the seven `bm-*` (about 280 s of pool work).

## Session — the 2026-12-04/05 real-modem batteries read; SABME timeout (m42)

Asked: read the batteries (m36-check, clean, degraded, internet, m24, outbound,
bulk, Netstalgia), name what matters without chasing edge cases, then a Netstalgia
capture run at V.22bis and V.32bis, then fix what was found.

- Passed whole: m36-check 9/9, clean 33/33, internet 25/25, m24 15/15.
- Netstalgia 0/3 was the dial string: test-full's header placeholder
  (`sip:NUMBER@…;user=NAME`) was run as written, and the proxy answered 407 twice.
- Degraded 12 (V.22bis, 60 ms jitter, 0.5 % loss): our answerer sat in `v42-sabme`
  from 8 s until the Conexant hung up at 124 s, carrier up throughout (replay showed
  `carrying` true, so not a suspended timer). Stack.js gave the answerer no timer in
  protocol before a SABME; only the caller counts N400. Now (N400 + 1) × T401 while
  carrying, then Transparent (`gaveUp`): the replay connects NONE at 33.4 s.
  ec-check: the fallback, a SABME inside the wait, a suspended wait; without the
  fix the first fails. The Conexant never gave up either (AT#UD: one renegotiation,
  no EC); what it was sending was not traced.
- Degraded 24 (V.34, same line): connected and flooded; the Conexant renegotiated
  as `/bye` went out, ours missed MP, retrained a symbol rate down and was still in
  Phase 3/4 when the script hung up. The line's.
- Outbound 19/20: 04 (V.8 ladder to V.32bis) again, 14 400 NONE.
- Bulk 3/16, two causes. (1) Every no-V.42 row had an RTP stall of 0.5–1 s about
  0.4 s after test-outbound's first echo write, which held the ~2 kB received since
  CONNECT; the rx captures are exact zero fill (jitter-buffer gaps) and the packets
  came late in a burst. m36's "rig's, cause unknown" stall, now timed: it follows the
  backlog write. dial.js `--bulk-after` (default 2 s); test-outbound passes 8, after
  its echo loop starts. Not yet rerun. (2) After V.8 at 14 400 V.42 never comes up
  (XID unanswered: 05, 09, 10, 13, 14 NONE); m36's step-down works (AT#UD final
  12 000/9600/7200, noise field 0x0C–0x12 against 0x23 without V.8), but the damage
  before it shows without V.42. Call 06 spent 92 s in SABME across two retrains, then
  CONNECT 9600 NONE; dial.js's RESULT names the CONNECT rate, not the final one.
- Netstalgia capture run (test-outbound `-NsSend '5:n,55:ESC' -NsHold 60`, new
  `dial.js --send-at`, and a "V.22bis menu with V.8" case): all five connected with
  LAPM and drew the board; three logged off on Esc. Two "failed" because the board
  hung up after Esc before the hold ran out: a hang-up after the last key is now
  judged by what was received. The V.22bis call without V.8 lost 26 packets on the
  internet (gaps of 0.5 and 1 s), retrained, and was hung up. Far clock at +500 ppm
  (the buffer's limit) on three calls.
- Browser defaults changed by the owner: `webSkipV42Protocols` Bell103, V21;
  `webSkipCompressionProtocols` adds V32, V32bis (lib/site.js and
  site.json.example). HANDOFF had said V32/V32bis were on the V.42 list; the code
  and example never had them. sitetest and attest pin the shipped lists and follow
  them (V.22bis now `+ES=3,0,2`; V.21 holds the without-V.42 case).
- Docs (m43): outbound V.90 to Netstalgia came off SIP.md's list (the owner's web
  dial connected V.90 at 56 000 on 2026-12-05, having been tabled while nsdiald's
  JM offered no PCM); the simulated dial before a SIP board's audio is heard live
  and confirmed. HANDOFF's SIP paragraph no longer says "not tried live" of either,
  or of the jitter buffer.

---

## Session — SIP 4a and 5, then shrinking the test suite (m38)

Asked: SIP.md's 4a (a simulated dial before a SIP board's audio) and 5 (REGISTER),
then HANDOFF's tier 1, while the owner runs m37's real-modem battery.

- 4a: a SIP dial now starts dial tone like a modem call; the number's digits are
  dialled as DTMF, or with none the host's address (the server's `resolve`, used
  only for its digits; a refusal still dials, as the server's own SIP dial decides).
  No synthetic ringback: the SIP call carries its own. The dial message goes out
  after the tones, so uitest waits for it instead of 600 ms, and adds the no-digit
  case (resolve, then dial).
- 5: lib/sip/register.js, `sipRegister` naming saved accounts (one place for the
  login). The registrar's grant rules the refresh (80 %); behind NAT the Via's
  received/rport is registered again unless sipPublicHost is set; a UDP CRLF every
  25 s holds the mapping; Expires 0 at stop. All callers through a registrar come
  from its proxy, so the per-source limit keys on their From there. SipBoard's
  first-hop resolution moved to `resolveHop` for both. Not tried on a real account.
- Test suite: run-tests.js runs the SOLO set (real time, browser, listener, scratch
  config) serially beside a pool of min(4, CPUs − 2): 28 → 17.7 min, 92 of 93 on the
  first run; 14.0 min, 91 of 91, after the slowest solo harnesses, none losing an assertion: v8-skip-check's
  batches became one four-wide pool (173 → 104 s); v34-phase2-recovery runs three
  calls at once, each ~15 % of a CPU (144 → 48 s); lost-carrier-check's real-time
  FSK calls each in a process, all at once (131 → 38 s; in one process they share
  state and fail); sip-server-check's capped account has 30 s, not 60 (setup change:
  the cap counts from the INVITE, so 15 s cut it before V.32bis trained; 172 →
  144 s). v34-shell-check and v34-trellis-check tested their own copies, written
  before V34Mapper; v34-map-check's round trip and v34-encoder-vector-check hold the
  shipped code. v32bistest's falls at 40 s. Folding check families was dropped: one
  file is one process, and they take seconds.
- The first parallel run's one failure, v8-skip-check's automode against V.22
  without V.8 (neither end up in 30 s), never came back in 72 runs alone or loaded.

---

## Session — outbound 04 worked around: fall back, never collapse (m36)

Asked: outbound 04 must be resolved or worked around this turn, with V.42 as a
stream and a no-compression list queued beside it.

- The bulk matrix (2026-12-04_21-03-22) settled what the Conexant does: after V.8 it
  cannot read our 14 400, with or without V.42, mirror or not, unforced (AT&F) too;
  without V.8 82 kB crossed clean; 9600 (call 05, 840/840 lines) and 12 000 hold. It
  either asks §8 R4 [4800, 7200, 9600] (calls 2, 09, 10) or retrains every ~10 s
  (08, 15, 16), deaf again after each retrain at 14 400. Its cause stays unknown;
  the owner's call: fall back to 12 000 or 9600 rather than chase 14 400.
  Every no-V.42 bulk run had one 0.8–1.3 s RTP stall 2.3–2.55 s in (late packets,
  a reprime), never in V.42 calls or on localhost: the rig's, cause unknown.
- V32bis.js: R4 heard as responder caps our rates to what it names (a later R4
  higher lifts the cap from the configured set); a retrain within STEP_WINDOW = 20 s
  of reaching data (first or after a retrain), or a stalled one, drops the top rate
  (4800 kept). Not for 'asked', 'unsatisfactory' (it filters itself) or
  'renegotiation' (a broken §8 says nothing of the line; with it the lost-R5 case
  landed at 7200, not the 9600 asked). "Let the far end lead" dropped: in call 2 the
  Conexant never led a retrain in 30 s.
- The test that showed the real hole: a far end deaf to 14 400 deterministically
  (noise only while we send 14 400) never retrained again after the first. The
  answerer missed the caller's S in the noise but heard its R2; R1 ends only on S,
  so it sent R1 for good while the caller sent R2, and every repeated sequence reset
  the other's stall clock (`_retrainProgress` on any hit). Fixed in V32bis.js and
  V32.js: R1 also ends on R2 (it follows the S), and only a new stage (R1/R2/R3
  first heard) is progress. Now: 12 000 in 2 s, 24/27 lines. Controls: no step down
  19 retrains and nothing through; R1 on S alone 10 stuck retrains. The earlier
  random-noise version (0.014, 0.02) sat at the margin and 14 400 sometimes held:
  replaced.
- V.42 as a stream: Stack queues the terminal's writes raw and compresses at
  transmit time, about a frame ahead of LAPM, 512 characters at a time, flushing only
  when nothing waits; Lapm cuts each I frame to N401 from one queue. Compressing in
  send() flushed the first frame byte by byte (161 octets against 68): moved to
  nextBit. Agreed N401/k were never applied to LAPM; now the smaller of both
  directions (we offer 128/15, so only a far end asking less changes anything).
  ec-check's three reject tests built five frames from five 1-byte writes; their
  setup now uses N401 = 1 (assertions unchanged).
- `webSkipCompressionProtocols` (lib/site.js, served as WEBSKIPCOMP, the dial's
  `comp`, ModemLeg/outbound's `comp`, server's `noComp` log, main.js's AT+DS=0 /
  AT+DS44=0). sitetest and directtest expect the new `comp` field.
- HANDOFF's forward list cut from ~55 items to ~25 at the owner's request. Removed:
  the 2026-12-03 runs' four fixes to confirm (V.32bis acquiring on TRN's A/C,
  V.23's centre vote, the V.23 probe, V.34's J deadline at 433 ms; every battery
  since, m24 to m32, ran those rows); V.22 `/bye` held 8.7 s (degraded 09, the
  line's); an early V.90 call that lost its upstream 0.3 s in (nothing to act on);
  mismatched SynthLink ends (only an old cached page); our §8 responder answering a
  continuing R4 (speculative, not outbound 04's cause); V.32bis against a real
  V.32-only modem (none will be to hand; v32bistest holds Table 5's Note 1). An
  offset clock for V.90 went to "decided, not doing". Merged: the three V.34-at-3429
  items, the two libv90 analogue V.90 items, the four bm-wan OPEN items, and the
  rerun-only items (long round trips, V.90 through loss, the simulated-internet
  ATA settings, automode, outbound 04) into one "the next full battery confirms".
  Their run-by-run history (limits runs 2026-12-02 m9–m11, the 017/019 V.90 loss
  captures, replays 063/022 for the canceller's reach) is in the sessions below
  and DEVLOG_HISTORICAL.md.
- Then, the suite being too long: bm-wan's OPEN scenarios deleted (v90-in,
  v90-hybrid, v90-rough: libv90modem's analogue V.90 makes no constellation from our
  DIL/TRN2d, `V90A_ERR_RATE`; v34-rough: 80 ms jitter past our 60 ms buffer, which
  passes at 120; v34-long, v90-long: 512 kB written at once moved nothing, 256 kB
  did). They ran only by name. The rerun-only list dropped too (read from whichever
  battery runs next), and the test-suite cleanup moved to the top of Forward.
- The owner confirmed ATASCII and PETSCII 40 against real boards: both removed from
  the owner's list, with their notes (ATASCII's 80-column XEP80 mode not started;
  SyncTERM's PETSCII start attributes, C64 0x6E and C128 0xBD against our 15). D-Modem
  as a test peer moved to "decided, not doing".
  Drive sync across two devices and the blank-terminal repaint also confirmed by the
  owner; telephony impairments (jitter-buffer slips, a codec waveform at our end)
  dropped: no SIP path seen has either.
- Reviewed every protocol against BinModem at 623f935 (no code changed). Ours is
  at parity or ahead: V.22bis has §6.4 retrain (BinModem none), V.23 (BinModem
  none); V.32/V.32bis's unsatisfactory drop matches its `stop_offering` (every
  rate whose room the error does not fit), with R1/stall patience and resync;
  V.34 renegotiates down on a marginal line, up after, and steps a symbol rate
  down on its own, where BinModem renegotiates only when asked; both read MP Type 1
  and send Type 0; V.90's line watch and renegotiation match; V.42/V.42bis/V.44 are
  its port. Its automode is V.8 plus V.8bis (decided against). Differences: it ends
  a call whose start-up goes a minute without data (ours keeps retrying while
  carrier stands: Forward 7); its V.90 analogue modem chooses a spectral-shaping
  request from its equaliser's residue (for transformer and filter roll-off, which
  a SIP path has not: not worth it); its V.34 Phase 3/4 receiver resyncs (folded
  into the resync item).

---

## Session — outbound 04 after m32: "is it our SIP or audio?" (m34–m35)

Asked: the owner's line is a 3 ft cable to the ATA, so is the Conexant receiving us
badly because of our SIP or audio? Checked against all 36 V.32bis captures of 12-04.

- Our transmit, offline: tx.wav of the failed V.8 call fed to our answer receiver
  (its echo canceller off, jumped to our S once it sends R1) trains and reads data
  at 0.06 of spacing, as call 13's does. R2 and E (rate words hooked in replay) are
  bit-identical with and without V.8.
- The path: the ATA's echo of our TRN (cross-correlation where the Conexant is
  silent) is 175-185 ms round trip after V.8 and 165-185 without. RTP clean, 1 ppm.
  The slip is 0.664 of an 8 kHz sample; a packet path moves whole samples.
- Start-up: our CC follows its CA by 26-27 ms in every call (64T). Its next reversal
  follows our CC by 330-342 ms after V.8, 193-214 without (path + 64T): a fixed
  extra ~135 ms of its own. Our NT and S grow with it (S 456 ms against 320), and
  V.32 §5.4.2's wait of MT on S leaves it the same 256T of S either way. Rejected as
  the cause. Our CC ends 220-330 ms before its TRN: the overlap theory is out too.
- The split that holds: slip on every V.8 call, on no call without V.8 (incl. the
  13-45-45 run's 05-07, automode off, 14 400 LAPM). Every V.8 call at 14 400 (6) had
  no XID answered; in call 2 the Conexant stayed in data through our R5 and five
  retrain AAs. AT#UD's noise field read 0x14 (-20 dBm) in call 1 against 0x23.
- Built `tools/sip/slipmirror.js` + `dial.js --v32-mirror ±1`: our transmit runs
  through a 16-sample windowed-sinc delay from V.32bis's start, stepped by each dt
  our resync takes. Gain flat to 0.02 dB; replay fires at 9.96 s (+0.664). A test,
  not a fix, until a real run says which sign.
- Asked for a minute of bulk data, V.8 against not, V.42 on and off (V.42 hides
  damage), with the mirror as a column: `dial.js --bulk s` and test-outbound's
  `-Parts bulk`. Lines are `B` + six digits + 56 printable characters (no '/', which
  is EchoLine's command, no '+'), regenerated from the number to check, paced at 95%
  of the line rate so the echo never queues at the Conexant (no flow control without
  V.42). On localhost against answer.js: no V.42 420/420 at once; V.42 76/420 at
  100 bytes/s. answer.js received all 27 300 bytes and echoed 5739: EchoLine wrote
  each echoed byte as its own dsp.write, our LAPM made each a frame, and k = 15 a
  round trip did the rest. EchoLine now batches up to 256 bytes a write: 420/420.
  Our LAPM's frame-per-write joined the V.44 transparent-mode item in HANDOFF: one
  cause, data taken per write rather than as a stream.

---

## Session — outbound 04 found: the Conexant's clock slip, and a resync (m29–m32)

Asked: fix outbound 04 (V.8 ladder to a V.32bis answerer) and 13 (our V.32bis without
V.8 to ANSam), on the premise that the modem is good and the bug is ours. m29–m31 added
test-outbound cases (the V.32 ladder; 04 capped at 12 000 and 9600; `-Repeat`) and
dial.js `--v32-trn N` with `test-trn.ps1`, an A/B of our start-up TRN from 8192 down to
1280.

**Found.** About 165 symbols after the Conexant's E, in every outbound V.8 call at every
rate, its signal steps by 0.664 samples, with the phase of a pure delay: one sample of a
12 kHz clock (5 a symbol). Our timing loop, second order and tuned for drift, rang for
about a second (±250 ppm). At 14 400 that went unsatisfactory and retrained, which the
Conexant then mishandled (04); at 12 000 and 9600 V.42 retransmits carried it. The TRN
runs (14 calls) show the same step at every TRN length, so TRN was not the cause:
8192, 6144 and 4096 passed at 12 000; 3072 and shorter failed V.42. The NT of 860–884 T
against ~570 without V.8 is real but harmless (V.32 passes with it).

**Rejected.** Equaliser gear boosts (MAX 16–64) wandered at 12 000. Freezing nothing and
resyncing (the first prototype) re-diverged: the loops learnt the garbage. The ATA was
ruled out by the owner's config (all processing off) and by the step's own shape.

**Built.** `Resync.js`, BinModem's `qam/resync.rs` adapted, run by V32bis.js in data.
The prototype took 110–140 ms in one call. The job shares the coarse timings'
matched-filter reads, builds its nearest-point grid lazily, uses 3° coarse phase steps
with a finer pass, and is budgeted per symbol with a carried credit, its units
calibrated to about a nanosecond. The worst receive block during a search is 9.0 ms;
start-up's is 11.6. Buffer trimming holds back to the loss while a search is pending:
a fixed KEEP let the slower job's window be trimmed (dt 0.651 for 0.664). The first
version took the loss window's phase, which was about 30° stale by the time it was
applied, and needed a second resync. Reading the phase again from the newest 64
symbols made it one. While lost, the unsatisfactory measure still runs, or repeated
failed searches would have held off a retrain for good. Acceptance is 0.1 of a spacing:
0.2 took a 0.53 fit at 9600, and real fits read 0.03–0.06 of a spacing. `v32bistest`:
a 0.625-sample step and a −1.4-sample slip lose 3–4 lines and no retrain; the control
without the resync loses 16; a clean line takes no resync.

**A replay trap.** The first test filter switched on with 16 samples of latency, itself
a step (−0.67 mod a symbol), and the resync duly fixed it. After a better decode the
replay's transmit parts from tx.wav, and the recording then carries the echo of the old
transmit. The errors that follow are the replay's: a preload feeding the canceller
tx.wav held the 9600 call at 0.07 to the end.

**m32 on the real modem.** 13 of 14: 04 1/2 at 14 400, the V.32 ladder 4/4, capped
12 000 and 9600 4/4, 13 4/4. The slip was caught every time. The loss (04 call 2) is a
§8 renegotiation the Conexant asked for about 7 s into data, as it also did in call 1,
and then never heard our R5. Our responder is §8.2's to the letter, checked against
the Recommendation's text (`tools/datasource/`). With the resync off from 15 s the
replay ends the same way, so the resync is not the cause. The renegotiation itself
says the Conexant's reception of our 14 400 degrades in the V.8 path: the NT item.

**The suite, reviewed.** Default run 24.8 min, `--full` about 60 plus bm-wan's 35.
- bm-wan could only time out under `--full`: the runner killed everything at 600 s. Its
  own limit is now 3000 s (`LIMIT_S`).
- boxjointest passed in 0.0 s without running: it looked only for playwright-core,
  printed "skipping" and exited 0. That is neither the runner's SKIP nor a pass. Now
  it finds Playwright as uitest does (39 checks run), or says "needs Playwright".
  sinktest likewise.
- v32bistest's two "caller that needs S" controls ran 5000 blocks (100 s of audio)
  each. Calls are through by about 810 blocks, so the cap is 2000: 73 s to 64.
- sip-loop-check's plain V22bis call asserted nothing V22bis:wan does not: off the
  default list.
- Kept, with reasons: v34-phase2-recovery's 12 cold runs (statistical by design),
  lost-carrier-check (a cut, a timed hangup and a control per protocol, FSK in real
  time), v8-skip-check (cold child per call).
- Not done: a parallel pool for the lockstep harnesses (about 450 s of the default
  run, 4 cores here). Whole-modem harnesses still meet Handshake's wall-clock timers,
  so under contention they can turn red for no reason, which the runner's
  one-at-a-time rule exists to prevent.

---

## Session — the m27 real-modem batch, read (m28)

m27-check 19/19 and outbound 5/5. **The V.90 → V.34 fallback, live:** the Conexant
asked for V.34 in INFO1a after a start-up retrain on three calls (V.90 row 2, auto
rows 4 and 6, all across the simulated internet with loss); each went on as V.34
(28 800, 31 200, and 12 000 by the Conexant's own MP, renegotiated up later) and
passed. **V.32bis §8:** all three `/reneg 9600; /reneg 14400` calls passed (m24-check
05's failure). **Outbound 04's case passed** for the first time, and showed a
reporting fault: the call renegotiated to 12 000 at 24.4 s, during V.42 detection
(our receiver had dropped 14 400 from its rates at 15.7 s; the Conexant's AT#UD: 26/27
14 400 initial, 34/35 12 000 final), and our CONNECT named the 14 400 start-up ended
on. Handshake now follows 'retrained' until V.42 settles; `v32-echo-check` renegotiates
during detection and asserts both ends report 12 000, which the old report fails.
**"no reply" was the script:** runtests.ps1 waited for "asked" after `/stats` (it never
says that) and gave `/retrain` and `/reneg 24000` 10 s, where a V.90 or V.34 retrain
holds the reply about 15 s (it arrives after the retrain, ahead of the next echo, as
V.42 should carry it). It now waits for /stats' host line and 45 s for the others.

---

## Session — the m26 real-modem batch, read (m27)

Asked: read m26's four runs, fix what should work and does not (not resilience to
lines that cannot be corrected), keep every finding, then the quick forward items.
m26: m24-check 14/15, internet 23/25, degraded 25/27, outbound 15/16.

**V.90 lost on a retrain was the Conexant asking for V.34 (degraded 27, internet
08).** After a Phase 4 retrain its INFO1a read, as Table 10, mode 5 (as Table 16:
high carrier 1, pre-emphasis 2, max rate 12, both symbol rates 5, a V.34 INFO1a).
§9.2.1.1.8 says the digital modem then proceeds as a V.34 call modem; ours recorded
`phase2ModeMismatch` and sat in its gap waiting for Ja until the Conexant hung up.
The forward list had this as "the Conexant chose V.90 each time" and "would need a
non-standard INFO0d": wrong, it chose V.34 and only we did not follow. Now
`V34.fallBackToCallModem` (role becomes originate, V.90's profile, Phase 4 hook and
no-retrain flags cleared, INFO1a re-read as Table 16, the default call-modem settle,
script `phase3` gated on J) and Handshake `_watchFallback` swap the instance in, in
the same sample frame. Both replays: `V90 → V34`, then our Phase 3 TRN and J 2.8 s
after INFO1a (the captures end there, the real call never had it).
`v90-retrain-check`'s stand-in is a V.34 answerer reading INFO0d (a V.34 INFO1a's
37:39 is its symbol rate index), V.34 at 33 600 with LAPM and text both ways; the
control keeps V.90 and does not connect. The data-mode path (V.42 relinked) has no
harness yet.

**V.32bis §8 left our R4 on the line (m24-check 05).** replay.js now answers a
capture's typing as answer.js did (`tools/sip/lib/EchoLine.js`, shared; `/stats`
replies from call.log, which now logs them, or from the run's modem.txt), so the
`/reneg 9600` call replays exactly for 60 s. Our receiver finished the renegotiation
(far R5, E, 24T) inside one 30 ms block and cleared `_rn`; our R4, which may end only
at a sequence boundary with `_rn && _rnPeer`, then never ended, and with `_rn` gone
the 3 s patience never fired. Transmit stayed at 128 points while receive went to 32.
`_rnDone` now ends §8 once both directions are in data. `v32bistest` in 40 ms blocks:
the old ending fails at all eight timings tried, the new passes all eight.

**V.32bis across the internet lost two flood lines (internet 21).** V.42 detection
gave up (T400 750 ms) before the Conexant's ODP at 933 ms, so the call ran without
error control. V32/V32bis expose `roundTripMs` (NT or MT), Handshake hands it to
ErrorControl, `overARoundTrip` adds it to T400 (1035 ms on that call).
`v32-echo-check` holds it across a 400 ms one-way line, the control without the
round trip ending with no LAPM. Found later the same session: `overARoundTrip` also
cut the last XID's wait from 1000 ms to the round trip, and outbound 13's replay
showed the Conexant answering XID 380 ms after a 163 ms round trip, so SABME would
have gone first, an order no real call had run. The wait never drops below the
second now; outbound 04 and 13 replay identical past it.

**Outbound 04 (V.8 ladder to a V.32bis answerer), read, not fixed.** replay.js now
takes dial.js's offer from call.log ("offered V34/..."), and the call replays
identical for its whole 49 s. Our caller's NT is 884 symbols against 576–578 on the
same Conexant's good calls; the Conexant's second reversal comes ~310 T late, which
points at its MT and its far-echo canceller. It answers our ODP with ADP and then
neither XID; at 21.7 s it renegotiates to 9600 (`AT#UD` 31=1, 40=0, 52=53=0), never
hears our R5 and sends R4 until it hangs up, while we retrain every 5 s unanswered.

**Read, kept, not fixed.** Degraded 09: V.22 `/bye` held 8.7 s by the Conexant's V.42
timer recovery after a lost frame. V.32bis data shows host stalls of 21–38 ms on the
owner's PC; none cost a call.

**Quick items.** answer.js's `/stats` lacked its host line with `--jitter` (the
buffered tick never timed itself): one `timed()` for both paths, and
`sip-loop-check` asserts the line. `V34Mapper.js` carries its BinModem licence
header and `V34.js`'s names the pre-emphasis (PROVENANCE.md §6); V90Phase4's CP rule
is checked against BinModem, not ported. `npm test` (`tools/run-tests.js`) runs every
harness in its own process, one at a time, rebuilds the bundle for the ones that
read it, and counts a skip as a skip.

**SIP §4 items 4 and 6, while m27 waits for the real modem.** A web caller on a
SIP board now hears the call: the dial names `audio` ('connect' on Auto, 'call' on
Listen), server.js tags every binary frame (0 payload, 1 the far end's G.711 from
the leg's `rx`, 2 ours from Rtp's `sent`) and sends `sipAudio` with the law, and
stops the audio at the board's CONNECT unless asked for the whole call. main.js
turns tags 1/2 into the scope and speaker bus. `sip-server-check` 2c2 checks the
banner on tag 0, both directions for over 3 s, each tag a substring of what the
board sent or heard (and tag 2 not of what it sent), and nothing after CONNECT;
`bustest` checks the page's G.711 table against lib/sip/G711.js for every octet;
`uitest` that a tag-1 `GGG` is not the board's upload poll and a tag-0 one is. The
directory panel offers "SIP dial string…" where the site takes web sip: dials
(`{{SIPDIALS}}`): number, server, port, account, password, domain, proxy and TCP
become the whole string in the manual field, checked by `SipDial.parse` (Use stays
off until it parses), shown without the password, never dialled by the helper.

**Saved SIP accounts and listed SIP boards (the owner's decisions).** site.json
`sipAccounts` holds accounts by name, secrets included, `toll` marked on the
account. curated.txt takes `Name, sip:<number>[@<server>];account=<name>` or a plain
dial string; a line with `;pass=` is dropped, since the list is served to everyone.
An account is used only when the dial is exactly a listed line (format()'s
spelling), so a typed `;account=` reaches nothing else; listed boards need no
`sipUserDials`, and an inbound caller picks them from the menu. Limits per account
(lib/sip/accounts.js): calls at once, one call's minutes, and per caller address and
per board, answered calls and minutes over a rolling 24 h, kept on disk with a live
call written at its whole allowance (a crash refunds nothing); a toll account must
set the call length and both minute caps (config refused otherwise). Minutes run
from the SIP answer, which is when a provider starts charging. SipBoard's 'close'
is now emitted on the next tick, as a net.Socket's is: emitted at once, the
reentrant teardown logged a limit hang-up as `remote-closed`. `sip-server-check`
2i: unlisted account refused without contacting the board; listed board with user
dials off; the ledger on disk and read back after a reset; per-caller and per-board
call caps with the reason shown; an inbound caller through the menu; a one-minute
account hung up at its limit (END `sip-time-limit`).
Then, for the owner's two cases (a free sip2sip.info line, two calls at once, no
time limits; a paid one, spend capped): `perSourceConcurrent` and
`perSourceCallsPerHour` (every attempt, answered or not: spam rings a board without
it answering) and the account-wide `callsPerDay`/`minutesPerDay` (the spend cap; a
toll account must set it). An unanswered attempt now stays in the record. The
sip2sip account resolves to exactly what the owner's ATDT string dials (checked).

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
