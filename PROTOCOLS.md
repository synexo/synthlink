# SynthLink — Protocol Implementations

Exact scope of every modulation SynthLink implements: what is genuine ITU/Bell,
what is simplified, the handshake, and how each stands against BinModem and a
**real modem**. Each section ends with the traps found the hard way in that
protocol. Appendix A is the method for reading a Recommendation's tables and
figures.

Source files: `vendor/src/dsp/protocols/*.js`. Registry + handshake wiring:
`vendor/src/dsp/Handshake.js`. Top-level pump: `vendor/src/dsp/ModemDSP.js`.

---

## 0. Transport, and what the modem assumes of it

SynthLink's modems run over three kinds of path, and nothing in them knows which
(CLAUDE.md rule 8):

- **The browser path.** Int16 PCM at 8 kHz over a WebSocket, each direction
  independent: a 4-wire equivalent with no noise, no echo and one clock. A
  **simulated call** (high-traffic mode, HANDOFF.md) runs both ends in the browser
  and payload crosses the socket as bytes; the same classes, handshake and rates,
  on a path cleaner still, with the server's pacer at the figure in §10.
- **2-wire mode** (below): the same path with each end's own echo and the line's
  loss added at ModemDSP's edge.
- **A real telephone call.** `tools/sip/answer.js` (development only) answers a
  SIP call from an ATA with ModemDSP as server.js runs it, clocked by the gateway
  (`start({ txClock: 'external' })` + `clockTx`). The far modem has its own
  crystal, the ATA its own jitter buffer and gains, and the round trip is 100 to
  200 ms. Every protocol in the menu has connected that way (§0.1).

The modems were first written "genuine minimal" for the browser path: real
modulation, coding, scrambling and handshakes, but no equaliser, timing
tracking, echo canceller or Viterbi decoder, which a flat, lossless, drift-free,
echo-free channel does not need. That is no longer their shape. V.32, V.32bis and
V.34 have adaptive equalisers, timing and carrier tracking, Viterbi decoding and an
echo canceller on every call; V.90's analogue modem learns the digital route; every
receive gate is at the Recommendations' levels (§1). Where a section below still
says "genuine minimal" it names what remains simplified for that protocol.

V.90 is the one protocol for which the transport is not merely like a clean line:
the path **is** a PCM-sample channel, which is the medium V.90's downstream was
designed for, so it maps onto it directly, with no carrier, pulse shaping, matched
filter or timing recovery downstream.

**The echo canceller** (`vendor/src/dsp/EchoCanceller.js`, ported from BinModem's
`dsp/src/echo.rs`) is NLMS on the passband samples, driven by the modem's own
transmit. It has a near run of 64 taps at lag 0 and a far run of 64 placed by a
search out to 256 ms, or to the round trip V.34's Phase 2 measured (plus 32 ms) when
that is longer, up to 1 s: an ATA's hybrid behind the internet reflects our signal a
whole round trip back. The search scores what the near run LEAVES, because a near
echo of a periodic signal (V.34's PP) correlates again a period later.
- It adapts only in this end's training segment, which the far end must be silent
  through: V.32's first TRN (§5.4.2 note 3), V.34's Phase 3 PP and TRN, the call
  modem's TRN only. The search runs over TRN's ECHO alone: it waits the canceller's
  reach after TRN starts going out, so that every lag it tries reads TRN, not the S
  before it (periodic, so it correlates at the wrong lag). V.32 and V.32bis reach the
  round trip §5.4 measured (NT or MT). Without that wait, a real Conexant answering
  our call modem through an ATA echoed us at 185 ms, behind NT of S, and the call
  modem cancelled nothing (`v32-echo-check`).
- A training that removed under 1 dB is undone, so taps that learnt only noise are
  not added back.
- The receiver idles through this end's own conditioning signal and 160 samples
  after it.
- It runs on EVERY call, as a real modem's does, since a modem cannot tell a
  2-wire line from a 4-wire one. On the 4-wire WebSocket it trains on no echo,
  removes nothing and is undone (the 1 dB rule): measured, 0.00 dB, cleared, every
  call. Only the line differs between the modes, never the modem.
  (`setEchoCanceller(false)` turns it off, for a negative control only.)
- **Its two clocks are paired, as a modem's are** (`vendor/src/dsp/ClockPair.js`,
  in Handshake on every call). It assumes receive sample n arrived as transmit
  sample n left. The bridge's lockstep line gives that; ModemDSP's real-time pump
  does not (transmit is wall-clock paced, receive comes as packets arrive), so
  ClockPair holds receive sample n until transmit sample n exists, about 16 ms at
  most. When a protocol takes the line it re-bases both directions to ONE origin,
  the instant of its first transmit sample; receive is often behind transmit then
  (the far end's audio in flight), and counting each direction from its own next
  sample skewed every echo by that lag. Without the
  hold the pump's bursts let receive run ahead of transmit, and the canceller
  trained to 8 dB where 39 was right; unpaired altogether it took the far end's
  TRN, the same scrambled sequence as ours, for an echo.
- **2-wire mode** (`config.modem.native.twoWire`, off by default;
  `vendor/src/dsp/TwoWire.js`) is the line and nothing else: each end hears its
  own echo, as a real local loop returns it (near −12 dB at 1 ms, far −24 dB at
  20 ms), and the far end 10 dB down (TwoWire's `nearLossDb`, `nearDelayMs`,
  `farLossDb`, `farDelayMs`, `lineLossDb`). ModemDSP applies it at the modem's edge,
  outside Handshake, in real time (its own hold, as a line has one clock), so the
  echo is physical and lands at its delays only if the modem's frame is right.
  The modems do not know it is there. Over the real-time pump, with dsptest2's jitter (`twowire-check`): V.32,
  V.32bis and V.34 each train both cancellers to 38–43 dB, with the far run on the
  20 ms reflection, and carry text exactly both ways. With the canceller held off
  the same line defeats V.32bis. V.21, V.22 and V.22bis survive on their filters.
  V.22 needed its carrier-detect floor moved to −43 dBm0 first (it was −20, so 10 dB
  of loss alone lost it).
- Against BinModem through the bridge's 2-wire line (echo 10 dB down, delays 0 to
  25 ms, levels matched): V.32 and V.32bis both roles (`bm-v32`), V.34 both roles
  with our echo only, since BinModem's V.34 has no canceller (`bm-v34` [7]). At the
  end of training the whole segment is replayed through the update 8 times
  before what it removes is measured. V.34's PP and TRN alone left 23–27 dB, too
  little for 33 600 once our echo arrived as loud as the far end; with the
  replays it removes 31–36 dB. `echo-check` holds the canceller alone: 40–60 dB on a clean
  echo, the far run placed for 25 and 100 ms, noise-only training undone, and held
  taps unmoved under double talk.

**Config** (`vendor/synthlink-config.js`, applied to BOTH server and browser
bundle). There are no clean-link relaxations: the modem runs as it would on a real
line, whatever the transport (CLAUDE.md rule 8).

| Setting | Effect | Why |
|---|---|---|
| `listenWindowMs=12000` | How long a calling modem waits after training for the far carrier | A whole V.25 answer tone (up to 4 s) can come first, even after V.8 (BinModem's V.21 sends one); a real modem's S7 allows 30 s or more |
| `protocolPreference` / `v8ModulationModes` | Per-call protocol select | Default `['V21']`; set just before DSP construction. |
| `trainingDurationMs.Bell103=1000` | Bell 103's mark idle before data | Measured off the capture (§2) |

**Circuit 109 after training** (Handshake, for the protocols with `carrierDetected`:
V.21, Bell 103, V.22, V.22bis, V.23). The link comes up once the far carrier has
held for `cdStableMs`, 500 ms, inside V.21 Table 2's 300–700 ms OFF-to-ON time on
the switched network. It is counted in RECEIVED SAMPLES from the carrier's arrival,
not in wall-clock time from our own training's end, so a busy browser main thread
cannot stretch or shrink it (`CONTEND=1 bundle-smoke`). The settings that once
skipped it (`skipCdVerification`), shortened it (`cdStableMs=120`) and dropped
V.22's anti-AA test (`v22MagOnlyDetect`) still exist for other consumers and are
not set.

### Traps

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **The echo canceller pairs transmit sample n with receive sample n.** The bridge's
  lockstep line gives that. ModemDSP's real-time pump does not: its clocks drift
  ±48 T, and there the canceller can take the far end's TRN (the SAME scrambled
  sequence as ours, from the zero state) for an echo, keep it, and subtract it all
  call. (Since paired, on every call, by ClockPair.js; the canceller now runs on
  every call too.) Fix the pairing before any
  shipping 2-wire mode.
- **Match levels before blaming a 2-wire receiver.** BinModem drives near full
  scale, about 11 dB above us. Use `bmLevelDb: -13` (CLAUDE.md; it read −11 when this was written), or its own echo buries our
  signal in its receiver and it retrains, which our receivers see as an error burst
  (no §7 retrain here, when this was written; V.32/V.32bis retrain now, §5).
- **A lost packet is not a silence, but looks like one.** Over SIP a lost packet
  arrives as 20 ms of one constant value (exact µ-law silence), and V.34's burst
  detector took it for the far end falling silent. V34.js now treats such a run
  inside a burst as a dropout (`DROP_MIN`) for up to 40 ms; V32.js and V32bis.js
  likewise (there each hole ended the burst or read as an unsatisfactory line, and
  the call retrained a rate down per hole). Do not hold any
  detector through it unconditionally: BinModem's (and a digital far end's) real
  silences are exact zeros too, and Phase 2's tone detectors held through them
  broke start-up. The modem knows nothing of the transport (CLAUDE.md rule 8):
  this is read from the audio alone.

---

## 0.1 Real-modem verification

The owner's setup: a Conexant V.92 USB modem → Linksys SPA2102 ATA (G.711 µ-law,
echo cancelling off, fax re-INVITE on, FXS gains −3/−3 dB) → SIP →
`tools/sip/answer.js`, SynthLink answering. `tools/sip/runtests.ps1` drives the
modem over its COM port (the protocol forced by `AT+MS` after `AT&F`, then dial,
echo, `/flood`, `/bye`, and `AT#UD` after); `test-all.ps1` runs
`plans/all-protocols.txt` and writes a pass table. Every call leaves rx/tx G.711
WAVs and call.log under `tools/sip/captures/`, and `replay.js` replays a capture
through the modem exactly. `sip-loop-check` proves the tool without hardware.

**Run 2026-12-01_16-09-27: every call passed** (connect, echo, flood exact, hang-up).

| Protocol | With V.8 | Without V.8 | Automode-0 probe | Came up at |
|---|---|---|---|---|
| V.21 | 2/2 | 2/2 | 1/1 | 300 |
| Bell 103 | — (no V.8 bit) | 2/2 | — | 300 |
| V.22 | 2/2 | 2/2 | 1/1 (as V.22bis 1200) | 1200, LAPM / V.44 |
| V.22bis | 2/2 | 2/2 | 1/1 | 2400, LAPM / V.44 |
| V.23 | 2/2 | 2/2 | — | 1200/75 |
| V.32 | 2/2 | 2/2 | — | 9600, LAPM / V.44 |
| V.32bis | 2/2 | 2/2 | — | 14 400, LAPM / V.44 |
| V.34 | 2/2 | — (V.8 is its Phase 1) | — | 31 200 (tx 33 600 / rx 31 200), LAPM / V.44 |
| V.90 | 2/2 | — | — | 49 333 down, LAPM / V.44 |

"Without V.8" is both ends told (`answer.js --v8 off`). An answerer that does not
know, meeting a V.32, V.32bis or V.23 caller that sends no CM, has no path yet: the
V.25 probe chain tries V.22bis, V.21 and Bell 103 only (HANDOFF.md).

**What the real modem needed that BinModem had not shown**, each in its section:
V.8's V.90 availability tag and CM parsing (§9); V.34 Phase 2's INFO receiver
against a far end that shapes its DPSK; Bell 103's carrier detect taking a 212A
attempt for carrier (§2); V.32/V.32bis start-up TRN at 8192T (§5); V.34's Phase 3
and 4 TRN at 2 s, MP Type 1, the far end's encoder selections, its pre-emphasis,
every rate in the MP with asymmetric rates, and a symbol-rate fallback (§7); V.90's
upstream echo cancelled, a Phase 3 squelch relative to the burst, and MP/MP′'s cap
at 8 s (§8); and bounded work per block, because a host stall grows the ATA's
jitter buffer and puts gaps into the far modem's training (`block-budget-check`,
CLAUDE.md).

**Known limit: V.34 at 3429 is delay-sensitive against this modem.** It receives us
at 33 600 with a 113 ms round trip and at 4800 from about 133 ms; the fallback to
3200 (31 200) catches it. d-modem at 186 ms is received at 21 600, so ours is the
more sensitive signal, for a reason not found. Hence answer.js's default sender:
the modem's own thread, 20 ms packets, no lead (`--tx-lead 0`); `--tx-lead N` puts
the socket on a worker thread and costs N ms of round trip.

**A rig trap: a backlog written to the Conexant stalls the PC's RTP.** In every
no-V.42 call of test-outbound's `bulk` set (m36's matrix and 2026-12-05's), RTP from
the ATA stopped for 0.5–1 s about 0.4 s after the script's first echo write, which
carried the 2 kB that had arrived since CONNECT; the captures show the jitter
buffer's zero fill and the late packets arriving in one burst. V.42 calls and
localhost never did it. The bulk lines now start 8 s after CONNECT
(`dial.js --bulk-after`), once the echo loop runs; a stall that remains is the rig.

**Netstalgia over the internet (2026-12-05, `-NsSend '5:n,55:ESC'`, 60 s held).**
V.32bis 14 400 and V.22bis 2400, with V.8 and without, all with LAPM, all drew the
board menu; three logged off on Esc (V.32bis with V.8 sent it inside a retrain the
60 s ended before). The V.22bis call without V.8 lost 26 packets in
two gaps (0.5 and 1 s) on the internet path, retrained after the first and was hung
up after the second. The jitter buffer read Netstalgia's clock at its +500 ppm
limit on three of five calls without a slip.

---

## 1. Common DSP machinery

- **Async start/stop (UART) framing** on every protocol without V.42 (§13):
  start(0) + 8 data bits LSB-first + stop(1), line idles mark. Idle therefore
  emits **no bytes**, which is what stops an idle scrambled carrier flooding the
  peer with `0xFF`. V.22, V.22bis, V.32, V.32bis, V.34 and V.90 run V.42 over a
  synchronous bit stream instead, and go back to start-stop characters when the
  far end does no error control.
- **Fractional-SPS RRC + matched filter** (V.29/V.32/V.32bis): 2400 baud at 8 kHz
  is 3.333 samples/symbol, handled by continuous root-raised-cosine synthesis
  (rolloff 0.25, span 10) and a fractional matched filter sampling at the true
  non-integer symbol instants.
- **Preamble acquisition** (V.29): energy onset → fractional symbol-timing lock →
  alternating→constant frame-sync boundary → complex channel-gain seed → decode.
  Preamble is `SEG_A` alternating symbols (timing/AGC) plus `SEG_B` constant
  symbols (gain/phase reference and frame-sync marker). V.32/V.32bis no longer use
  one: they acquire on §5.2's signal S and run on that lock into data (§5).
- **Transmit level is a real modem's: −10 dBm0**, the customary setting, inside the
  usual −9 ceiling, on G.711 μ-law's scale (full-scale sine +3.17 dBm0).
  `vendor/src/dsp/LineLevel.js` holds it once and every transmitter takes its gain
  from it: V.8's CI/CM/JM/CJ and ANSam, the FSK protocols, V.29, V.32, V.32bis,
  V.34 and V.90's upstream. So what a user hears on the WebSocket is what a real
  line carries. They ranged from −7.6 (V.32/V.32bis, over the ceiling) to −14.8
  (ANSam). The exception is V.22/V.22bis at −10.9, synthmodem's, level-matched to
  a real-modem capture and hardware-validated, and left as it is. V.90's
  downstream is PCM codewords, whose level is the Recommendation's.
- **Receive levels are a real line's.** A line loses 10 to 30 dB, so a far end can
  arrive near −40 dBm0. Every level gate in the receive path is either relative to what is
  being received or at the Recommendations' carrier-detect floor:
  - V.8's ANSam: Goertzel at 2100 Hz over half the block's RMS, above −47 dBm0
    (V.25's detector responds above −43 and not below −48).
  - V.21's carrier detect, for V.8's CM/JM and V.21/Bell 103 data: ON −46,
    OFF −48 dBm0 (V.21: ON above −43, OFF below −48), on the SUM of the mark and
    space envelopes, which holds through FSK's tone switching where their
    larger dipped at every transition.
  - V.32/V.32bis's squelch: ON −43, OFF −48 dBm0; S's onset half the level received.
  - V.34: a front-end AGC through Phase 2, brought to our own level (every Phase
    2 detector is a fraction of it), adapting only within 6 dB of its recent
    peak so it never chases a signal into a gap, and held from Phase 2's end.
  Each was a fixed level set at our own and failed after 20 dB of loss; `bm-whole`
  holds them against BinModem at a modem's level. Our reach is now past
  BinModem's own: it does not connect to itself where ours fails toward it.

- **Lost carrier ends the call (a modem's S10).** A protocol that exposes
  `carrierOn` (V.21, Bell 103, V.22, V.22bis, V.23, V.32, V.32bis) has ModemDSP emit
  `carrierLost` when it has been off for `carrierLossMs` (1.4 s) in data mode, or
  at once when the protocol sets `lost` (V.22bis's failed retrain); the server,
  `ModemLeg` and answer.js hang up on it. V.29 is left out: its bursts drop carrier
  in normal operation. V.34 and V.90 have their own. `lost-carrier-check` holds it,
  with a 1.2 s dropout that must end nothing. V.32 and V.32bis hold 109 ON through
  a retrain (V.32 §5.5.2's note), whose silences ran 2.5 s with a real Conexant, for
  up to 15 s from its start.

### Traps (shared by the receivers)

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **A ppm offset is a stress test for everything, not only the tracking loops.**
  The V.32 sweep (`call({ ppm })`) also surfaced a reversal detector whose
  "tone held" gate the reversal itself could reset (V32Preface.js now latches
  it), and a rate framer that let one corrupt group at a burst's end replace the
  agreed rates (`RateFramer` now needs two identical groups, locked as well as
  hunting). Neither is a drift effect. Both depend on sub-sample alignment, which
  a resampler moves. When something fails only at one ppm, look for alignment
  luck first.
- **A signal test must survive a linear line.** S is two tones; any tilt weights
  them unequally, so "constant modulus" rejects it. Test what a line keeps: its
  period, and the shape of its spectrum (a mean beside a half-difference).
- **Equaliser targets are IDEAL points**, A turned by quarter turns, never the
  other S state as received: on a dispersive line it is not A turned, and an
  equaliser aimed at it learns the line instead of undoing it. V.34 learnt this
  first (`_eqTarget`).
- **Ask whether the LINE is fair before tuning a receiver.** `tools/bridge/bmbm.js`
  puts BinModem against itself through the same line model. On the dispersive
  line it crossed at 33 600 while ours did not connect, which pointed at its
  least-squares solve rather than at more loop tuning.
- **After any change to the equaliser's output domain, restart whatever averages
  it.** The PP solve moves the output to the transmitted level; the timing loop's
  power average then read 1600 times low and kicked the instant about.
- **Tracking loops and an equaliser in training can fight.** On V.34 with
  distortion, either loop alone stopped the equaliser converging. Do not fix it by
  holding the loops: the far clock turns while they wait (that broke ±100 ppm).
- **A tone detector needs a TONE bar, not a level bar.** White noise through
  V32Preface's 400 Hz moving average reads 0.55 of the line's mean |x|. Anything at
  0.3 passes noise for a tone. TONE_STAND is 0.8.
- **The bridge line model is BinModem's test line.** `lossDb`, `noiseDb`, `echo`,
  `ppm`; `bridge-line-check` verifies it. Noise is absolute, as on a telephone
  line, so a lossy line is also a noisier one.
- **The bridge resampler's lookahead is primed for the call's drift.** One output
  per input means a ratio above 1 reads ahead of the newest sample. It is primed
  with H + two minutes of drift, so a +ppm call starts about 12 ms later than a
  0 ppm one. MT/NT grow by about 29 T accordingly.
- **Audio plays in the order it was generated, or a modulator's phase steps.**
  A protocol's training burst is generated into `Handshake`'s queue at selection.
  Anything that pulls LIVE audio from that protocol before the queue is drained
  (the ANS_SEND mid-block fill used to) plays samples made after the burst ahead
  of it. For Bell 103 answer that was a 180° mark reversal at each end of the
  burst, and BinModem framed it as a 0xFF. Fill from `_drainQueueOrGenerate`.
- **A round-trip test cannot see a wrong CONSTANT either, and that is now four
  instances.** V.34's 3429 symbol rate and 1959 carrier round-tripped perfectly for
  as long as they existed because both ends read the same `RF` entry — exactly as
  V.32bis Figure 2-1, V.34 Figure 5 and V.32's Tables 1 and 3 did. **Any value the
  Recommendation states as a formula must be carried as the formula.** §5.2 and
  §5.3 give a/c and d/e and say the tables print rounded values; the printed
  integer is a table KEY here and never the quantity.
- **A round-trip test cannot see a wrong constellation or a wrong coding table.**
  Three times now: V.32bis Figure 2-1, V.34 Figure 5, and V.32's data path against
  Tables 1 and 3. Each round-tripped perfectly for years because the receiver
  inverted whatever the transmitter did. Only the printed table can fail it, which
  is what `v32-map-check`, `v34-map-check` and `v32-startup-check` are for — and
  why `v32-map-check` says in its own header that it is deliberately NOT a
  round-trip test. Anything transcribed from here on gets the same treatment.
- **A parameter sequence sent ONCE is the one the descrambler eats.** TRN and TRN2d
  are not differentially encoded, so a receiver's self-synchronising descrambler
  spends its first 23 bits recovering after them; the first MP, MP′ or CP after one
  is corrupt however exact the transmitter was. That is why §10.1.3.3 makes J "a
  whole number of repetitions" and why the floor here is two. It cost a debugging
  round: a lone MP′ never parsed and looked like a mis-transcribed table.
- **A sequence hunt must CRC in place and carry a forward cursor.** TRN2d descrambles
  to constant ones, so every position in it opens a valid-looking 17-one frame sync;
  a hunt that slices and parses each candidate runs a full CRC per bit of a
  2040-symbol signal, per frame. That was 2.4 s of CPU in one 500 ms bin. `BitFrame`'s
  `findSequence` + `crcOf` are the shared answer — the cheap reject is the start bit 0
  that every one of these tables puts immediately after the sync.
- **A cursor into a bit ring must subtract `p3.trimmed`.** The ring is spliced from
  the front by its cap and by every consumer that takes a sequence out of it, so an
  absolute cursor goes stale. `trimmed` only ever goes UP — a full clear adds the
  discarded length rather than resetting to zero. Getting this wrong made V.34 miss
  its peer's MP and cost 25 extra blocks to connect, which is how it was caught.

---

## 2. FSK — V.21, Bell 103, V.23

| | V.21 | Bell 103 | V.23 |
|---|---|---|---|
| Rate | 300 bps | 300 bps | 1200/75 split |
| Modulation | FSK, split-band duplex | FSK | FSK, asymmetric split-speed |
| Source | `V21.js`, `FskCommon.js` | `Bell103.js` | `V23.js` |

Genuine FSK, synthmodem-native (not spandsp ports). Fastest and most robust to
acquire on this link. V.21 is the config default and the fallback when a
requested protocol is not in the server whitelist. **V.21 is slow**: a ~185-byte
banner alone is ~6 s, so full banner+echo tests sit near the harness time budget.

### The receiver re-times on every transition inside a character

`FskDemodulator` takes its votes at mid-bit, and each mark/space transition inside
a character pulls its timer half the error toward a boundary there (a DPLL, as
spandsp's fsk.c has; a transition more than 0.35 of a bit from where a boundary
should be is ignored). Timed from the start edge alone, the first character after
a long mark idle came out late, its edge detected against filters the mark had
charged, and with one stop bit and the next start bit straight after, the stop
vote ran into it and the frame was dropped: V.21 lost a caller's first keystroke
one call in four (`dsptest2`'s "hi" echoed as "i"). `fsk-timing-check` holds the
real call's audio that did it (`tools/tests/vectors/v21-first-char.s16`), which
the old receiver read as "i\r".

### Bell 103 does not run V.8, and its start-up is paced from a capture

Bell 103 (1962) is a Bell System standard, so **Table 2/V.8 has no modulation bit
for it**. A Bell 103 call could therefore only ever reach the V.8 exchange, find
an empty JM intersection and fall back — five warnings and ~2.8 s per call, with
the two ends reaching data mode seconds apart because the answer side then sat
waiting for a CJ the caller had already stopped sending. It takes V.29's shape
now: both roles go straight to the protocol, and the answer modem idles its
2225 Hz mark.

It must NOT take the forced-protocol path, which prepends V.25 initial silence and
a plain ANS: the caller reaches data mode long before that finishes. Measured,
0.70 s against the answerer's 6.83 s.

**The pacing is measured off `tools/datasource/bell103-capture.wav`**, not chosen:
2.51 s of 2100 Hz answer tone, the originate carrier up as it ends, then exactly
1.00 s of mark idle before the first data bit — 3.50 s in total, and ours is
3.52 s. Both roles count the same constants, which is why they arrive together.
That is a count and not a signal, deliberately: Bell 103 has no negotiation to
gate on. Circuit 109 (§0) then holds the link until the far carrier has been up
for 500 ms, which it has long been by the end of the count. The mark idle is `trainingDurationMs.Bell103`, set in
`vendor/synthlink-config.js` — the upstream table gives it 0 with the comment
"FSK — no training needed", and 0 is falsy at the read site, so the value was
never what the comment said.

Neither V.21 nor Bell 103 has a training sequence at all — 300 baud on two tones
has nothing to equalise — so both report their start-up as an idling carrier
rather than as training.

### V.21 waits for the far end's MARK, not for energy

A V.21 answerer may send a V.25 answer tone before its mark — BinModem's does even
after V.8 — and the high channel's space filter (1850 Hz) passes 2100 Hz, so carrier
detect read the tone as carrier and the caller called the link up three seconds
early and sent into it. `V21.farEndIdle` is the condition now: mark energy above both
the space tone and 2100 Hz for 200 ms (BinModem uses the same 200 ms for the same
reason). Handshake.js's circuit 109 counts only while it holds, so the 500 ms run
(§0) starts at the far end's mark, and a call whose far end never idles fails at
the listen window rather than coming up on its tone.

### V.23's caller waits for the far end's mark too

V.23's forward-channel space is 2100 Hz, which is V.25's answer tone itself, so a
caller reached without V.8 heard ANS as carrier and called the link up about
4.5 s before the answerer, typing into nothing. `V23.farEndIdle` is V.21's rule on
the forward channel: 1300 Hz mark above 2100 Hz for 200 ms. Only the caller has it:
the backward channel's tones are 60 Hz apart, too close for a 20 ms window, and no
answer tone ever reaches the answerer. With V.8 nothing changes, the answerer's
first forward-channel signal being its mark.

### The framer reads the bit's centre, and balances the two tones

spandsp's framer reads each bit at 70 % of its length and accepts it only if the
decision has held since 30 %. Through the owner's ATA the Conexant's V.23 forward
channel arrives with its two edges about 0.2 bit apart and the space tone 3 dB
below the mark, so the stability window failed and characters slipped (outbound
V.23, run 2026-12-03_10-18-35). Each data bit is now a vote over the fifth of a bit
that ends at its centre (the start bit seeds the phase at a half), and the mark/space decision weighs
each tone against its own running level (`_lvl`, LVL_A) rather than the raw sums.
The start bit keeps its 50 % seed. `fsk-timing-check` replays the call
(`vectors/v23-conexant-forward.ulaw`) and needs both banners exact; the old
framer, rebuilt in the harness, garbles it.

### The answerer hears a V.23 caller after its answer tone

V.25's automode has a V.23 caller wait silent until the answer tone stops, so our
answerer, offering V.8, heard nothing until V.8 gave up, then probed V.22bis, V.21
and Bell 103, never V.23 (inbound V23C rows, run 2026-12-03_09-24-35). Now when
V.8 times out with `AutomodeListen` part-way through a tone, Handshake listens on
for what it still needs (`pending`), and the probe chain holds V.23 and is
filtered to the offered protocols (`_legacyProbes`). `v8-skip-check`'s late cases
mute the caller for 4.7 s and 6 s.

**Against BinModem** (`bm-fsk.js`, whole calls, real time): Bell 103 and V.21 in BOTH
roles, text exact both ways; V.21's V.8 agrees as caller and answerer. V.23 has no
BinModem counterpart.

**The capture is the only real-signal artefact for either FSK protocol here**, and
it earns its place: our demodulator decodes its 55 bytes exactly, and
`bell103capturetest` fails on an inverted mark/space polarity, a 30 Hz frequency
error or a wrong baud — none of which a loopback can see, because both ends read
the same constant. With mark and space swapped the loopback still connects and
still passes data. → PROVENANCE.md for where the file came from.

### V.23's carrier detector is §8.4's, in each channel's own band

ON above −43 dBm0, OFF below −48, for the 1200 and the 75 bit/s channel alike.
`CoherentFskDemodulator` measures power behind two cascaded band-passes on the
channel (centre the tones' geometric mean, width twice their spacing, 200 Hz at
least), with thresholds scaled by the filter's gain at the weaker tone: ON −44,
OFF −48. It was spandsp's: a first difference of the whole signal at a −30 cutoff.
The difference reads 390/450 Hz 10 dB low, so the answerer heard the caller only
above −27 dBm0 (−37 the other way), and broadband, it came on for its own echo of
the other channel down to −35. Now each end hears the other to −44/−46, and its own
echo stays off below −22. `fsk-timing-check` holds the levels; the real Conexant
capture there still decodes exact.

### Traps

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **Bell 103's two ends are paced by the SAME constants, and that is why they
  arrive together.** It is a count rather than a signal, deliberately: Bell 103
  has no negotiation to gate on; circuit 109 (500 ms of far carrier, counted in
  received samples) holds the link after it. Change one side's constant and
  the caller types into a link the answerer has not finished bringing up.
- **A Bell 103 bypass must take V.29's shape, not the forced-protocol path.** The
  forced path prepends V.25 initial silence and a plain ANS on the answer side
  only: measured 0.70 s for the caller against 6.83 s for the answerer.
- **`bell103capturetest` is the only thing here that can fail on a wrong FSK
  constant.** With mark and space swapped the loopback connects cleanly and
  passes data byte-perfect. Do not "simplify" it to a round trip.

---

## 3. V.22 / V.22bis — 1200 / 2400 bps DPSK / 16-QAM

Source: `V22.js` (both classes), `V22Common.js`, `V22Demodulator.js`,
`V22RxRRC.js`. **JavaScript ports of spandsp** — see PROVENANCE.md.

### Non-standard / clean-link adaptations (hard-won; don't regress)

The spandsp DSP was only ever exercised as the **answer** side against real
hardware. Making the **originate** side work JS↔JS required:

1. **Guard tone made answerer-only.** Per V.22bis §2.2 the 1800 Hz guard tone
   belongs to the answerer only; it was hard-coded on for both roles, which
   defeated the peer's carrier detector. Fix: `guardTone: isAnswer` in both
   constructors.
2. **The anti-AA test only where AA can be.** The answer-side detector requires
   carrier-bin energy > 3× the 1800 Hz bin, to tell a V.32 caller's AA from a V.22
   caller. After V.8 has agreed V.22 or V.22bis no V.32 caller is on the line, so
   `setV8Complete` drops it, as a negotiated modem would; without V.8 it stands.
   (`v22MagOnlyDetect` dropped it always; it is no longer set.) On a 2-wire line
   the answerer hears its own guard tone's echo in that bin, so the 1800 Hz bin
   is taken as a complex phasor on our own sample clock: our echo holds still
   there and a far tone turns. The echo phasor is learnt only from blocks with no
   far carrier (the caller is silent 456 ms after our USB1, §6.3.1.2.1), and only
   the remainder counts against the carrier. "No far carrier" is the matched filter
   below threshold AND the block's 1200 Hz bin under half its 1800 Hz bin: the
   matched filter lags a carrier's onset by a block, and that first block splashes
   into the 1800 Hz bin. Learnt there, the splash stays as a phantom echo, and a
   loaded v8-skip-check failed about 1 call in 30. A CX93010 through the SPA2102 (return
   loss about 15 dB) failed every V.22 answer without V.8 until this (m50);
   `v22-level-check` holds echo at 40, 200 and 500 ms and −10 dB, an 1800 Hz
   tone that must still hold V.22 off, and an echo-blind control that never
   connects.
3. **V.22bis's calling modem is §6.3.1.1.1's**, which spandsp never had — its
   originate side fell through to the answer flow, and a "caller-lead" stand-in
   sent S1 on the first sign of carrier. Against a real answerer that S1 landed
   inside its answer tone, the answerer settled at 1200, and the caller's
   receiver, having trained on that answer tone, decoded nothing. Now: silent;
   155 ms of the answerer's unscrambled binary 1 (a line at carrier − baud/4,
   2250 Hz, clear of the 2100 Hz answer tone); a further 456 ms of silence, with
   the demodulator restarted, because what it made of the line before that was
   not V.22bis; S1 for 100 ms; scrambled ones at 1200 until the answerer's S1
   (circuit 112 ON) or 270 ms of its scrambled ones (V.22, §6.3.1.2.1 c, d); 2400
   600 ms after circuit 112; data 200 ms later. The caller listens for the
   answerer's S1 from the start of its own: §6.3.1.1.2 b) has the answerer reply
   "at the end of receipt", BinModem replies as soon as it recognises S1, and the
   two are in different channels.
4. **Received bytes are held, not dropped, until this end's DATA phase** (V.22bis
   and V.22). The demodulator's readiness is the clause's receive condition; a far
   end ready to send a little before this end's transmitter finishes lost its first
   characters — a BBS banner's. Under V.42 (§13) those characters are bits the
   stack hears, handed to it as they were framed.
   V.22's answerer sends SB1 for §6.3.1.2.2 c)'s 765 ms. It sent 2000 "for
   safety" until V.42: that 1.2 s let a V.42 caller's T400 run out before this
   end listened for its ODP, so error control never came up with any V.42 caller.
4a. **The receive floor is §4.4's −43 dBm0, on our scale.** Each detector's floor is
   what it reads of its own signal at −43 (USB1's line 0.0854 at −10, S1's carrier
   0.0702, both measured and scaled), and the demodulator's carrier gate is set
   from its own reading (0.0595 at −10): ON at −43, OFF at −48. spandsp's constants
   put that gate at −38 on our front end, and the 0.005 floors were tones at −37.
   The magnitude detectors read a 20 ms average (`symbolLevel`), since the 4 ms
   meter follows scrambled data's envelope. Both rates connect with LAPM to −41
   dBm0 with no echo and at 25 dB of loss under 2-wire mode's echo
   (`twowire-check`).
   The floors of the two detectors that must hold a run of windows (V.22bis's S1,
   80 ms of it, and V.22's caller's 270 ms of scrambled binary 1) are at −46, not
   −43: a −42 signal read a dB either side of its level and missed S1 or hung in
   SB1. −46 is inside −43, where they must respond, and above −48, as V.21's
   carrier detector is. And the gate goes OFF only after 40 ms under −48, §3.2/
   V.22bis's "40 to 65 ms after the level ... falls below the relevant
   threshold"; it had dropped on the first sample, which at −42 restarted the
   receiver on scrambled data's dips. Both rates now hold to −42 dBm0 in both
   roles with LAPM, and connect at none under −48 (`v22-level-check`).
5. **V.22's calling modem is §6.3.1.2.1's** — the same silence, 155 ms of
   unscrambled binary 1 and 456 ms pause as V.22bis, then scrambled binary 1 (no
   S1); 270 ms of the answerer's scrambled ones (carrier without the unscrambled
   line) is circuit 109, and data 765 ms later. It had been running the answerer's
   flow.
5a. **V.22bis's answerer answers a V.22 caller at once** (§6.3.1.1.2, with V.22
   §6.3.1.2.2 b, c). The caller's 270 ms of scrambled ones without S1 starts our
   scrambled ones at 1200 (the demodulator's `v22-caller`), and our DATA 765 ms
   later turns our receiver on (`endSustain`). Before m54 the reply waited for the
   demodulator's own 270 + 765 ms sustain, about 1.3 s late. A CX93010 V.22 caller
   (`AT+MS=V22,0`) gave up on it in 5 of 9 calls, and V.42's bits were dropped
   through that stage. `bm-nov8` times a BinModem V.22 caller against it; its
   control holds the reply as before.
6. **The demodulator's last 1200 training stage decodes through the UART** and
   holds what it gets until NORMAL_OPERATION. spandsp counts that stage as 270 +
   765 ms from the start of the far end's scrambled ones and decoded nothing in
   it; a far end that starts its data inside it lost the data.
7. **V.22bis's §6.4 retrain, both ways** (from libv90modem's `modem/v22bis.c`; BinModem
   has none). In data at 2400 the demodulator watches for 50 bauds of S1's 00/11
   alternation (also in its last training stages, so two ends retraining together
   meet), clamps the decoder after 24, and on S1's end restarts the 1200 training
   with the equaliser and the carrier loop's frequency reset. Both roles take the
   16-way decisions 450 ms after S1 ends, S1111 at 600 ms, data at 800 ms. The
   asking end resends S1 if no S1 answers within 1.2 s, or no 2400 sync within 2 s,
   and gives the call up after ten (`lost: 'retrain failed'`, below). It asks on
   `retrain()`, or on its own when the long-run error passes 0.49 (a boundary's
   distance squared) for 1 s, not in data's first 2 s, or when its receiver has
   been knocked out of NORMAL with the carrier still present. Text crosses after,
   queued bytes waiting. Held by `v22-level-check` (forced both roles, noise bursts,
   steady noise that must not retrain, and the loss watch off as the control) and
   `lv-v90` §8 (libv90modem asking and answering).
   A phase entered from the receive side used to lose its first 20 ms block, so
   the answerer's start-up S1 went out for 80 ms, not 100, and the caller's pause
   was 20 ms short; both are now the clause's (`bm-v22` unchanged).

### For real-modem interop

Both connect to a real Conexant over SIP with and without V.8, LAPM / V.44 (§0.1);
before that they interworked with real hardware on the answer side in synthmodem. **Against BinModem** (`bm-v22.js`,
whole calls from V.8): V.22bis and V.22, BOTH roles — V.8 agrees, both ends reach
2400 (V.22bis) or 1200 (V.22), and text crosses exactly in both directions.
**BinModem deviates once here:** at 1200 it connects as soon as it has heard 270
ms of scrambled ones, without the 765 ms §6.3.1.2.1 d) and §6.3.1.2.2 c) put
before data, so its first byte can precede a conformant receiver's readiness;
`bm-v22` holds BinModem's V.22 text a second for that reason.

---

## 4. V.29 — 9600 bps, half-duplex ping-pong

Source: `V29.js`. Prototypes: `tools/v29-proto.js`, `tools/v29-stream.js`.

**Not offered in the speed menu.** The class, its `server.js` `PROTOS` entry and
its tests are all live; only the `<option>` and its `MS_COMMANDS` row went, so
`AT+MS=V29` now answers `ERROR`. Nothing below is affected.

### Genuine

- Real **16-point constellation** (spandsp point ordering): two amplitude rings.
- Real **encoding**: differential **phase** (Q2 Q3 Q4 → phase change per the §4
  table) plus absolute **amplitude** (Q1). 2400 baud × 4 bits = 9600 bps.
- Real **scrambler** `1 + x⁻¹⁸ + x⁻²³` (self-synchronising).
- **1700 Hz carrier**, 2400 baud, fractional-SPS RRC + matched filter.
- Async start/stop UART framing.

### Non-standard / deliberate design choices

- **Half-duplex ping-pong** (Hayes "Express 96" style), not full-duplex. V.29 is
  a half-duplex modem; full-duplex 9600 on 2-wire needed the echo cancellation
  that arrived with V.32. Carrier is present only during a data burst, the
  receiver **re-acquires per burst**, and idle is silence. We *could* run
  full-duplex on this 4-wire transport, but a continuous V.29 carrier with no
  framing floods the peer with descrambled idle `0xFF`; ping-pong is the honest
  consumer representation.
- **Burst/turnaround params:** `MAX_BURST_BYTES=256`, `TURNAROUND_GUARD≈45 ms`
  of silence after each burst (lets the peer squelch-reset and re-acquire —
  without it back-to-back bursts merge and only the first decodes),
  `KEEPALIVE_GAP≈1.2 s` preamble-only keepalive so neither the peer RX nor the
  silence-hangup timer sees a dead line.
- **Audible connect handshake** (`_buildConnectScript`): answerer emits a ~1 s
  2100 Hz V.25 answer tone → both emit a ~250 ms training burst → the short
  `lock` preamble the receiver actually acquires on. The tone and longtrain are
  **non-syncing** pre-roll: neither presents an alternating→constant boundary, so
  the peer's squelch discards each on the following silence and only `lock`
  syncs. This is why the tone lives in `V29.js` rather than the Handshake ANS
  path — a bare 2100 Hz run straight into training would trip the peer's
  energy-onset acquisition.
- **Receiver is genuine minimal:** differential-coherent per-burst acquisition,
  no adaptive equalizer, no continuous timing tracking.

### Handshake wiring

`Handshake.start()` has a `wantV29` bypass routing both roles straight to
`_selectProtocol('V29')` — V.29 is not V.8-negotiable and the Handshake layer
must not emit its own ANS tone. `ready` means "acquired the peer's carrier".

### For real-modem interop

Add an adaptive equalizer and continuous timing tracking (the V.22bis spandsp T/2
equalizer is the reference). Untested against real V.29 hardware.

---

## 5. V.32 — 9600 and 4800 bps, true full-duplex QAM

Source: `V32.js`, `V32Preface.js` (shared with V.32bis). Tests:
`tools/tests/v32test.js`; against BinModem, `tools/tests/bm-v32.js` (both roles,
every mode, with and without V.8; development only, SKIPs without Rust).

### Genuine (verified against ITU-T V.32)

- **1800 Hz** carrier, **2400 baud**, **non-redundant (uncoded) 16-QAM** on the
  `{±1,±3}²` grid, 4 bits/symbol.
- **Differential encoding — Table 1/V.32, exactly.** Its title names this mode:
  "for 4800 bit/s and for nonredundant coding at 9600 bit/s", so the data and the
  rate signals carry the same coding. The phase quadrant change is **+90°, 0°,
  +180°, +270°** for dibits 00, 01, 10, 11 — *not* a modulo-4 addition of the
  dibit, which transposes the first two. Q3Q4 select the point within the quadrant
  by **Table 3/V.32**'s non-redundant column; Table 3's labels are rotationally
  consistent, so one quadrant-I base row plus a rotation is the whole map.
  Rotationally invariant. `dataPoint`/`dataBits` are the forward and inverse as one
  stated pair. Held against both tables by `tools/tests/v32-map-check.js`.
- **Scramblers (§7), role-asymmetric, self-synchronising:** call-mode
  `GPC = 1+x⁻¹⁸+x⁻²³`, answer-mode `GPA = 1+x⁻⁵+x⁻²³`. Each end scrambles TX with
  its OWN polynomial and descrambles RX with the PEER's. **Bit-exact-verified
  against the V.32bis §5.2.3 golden vector.**
- **The Recommendation's own start-up, §§5.2–5.4.** The receiver conditioning
  signal's three segments — S for 256T, S̄ for 16T, TRN for ≥1280T — on the A B C D
  states of Figure 1/V.32, then §5.3's genuine 16-bit rate signals R1/R2/R3 with
  Table 6's bit positions, ended by Table 7's sequence E. Signals in
  `V32Startup.js`; §5.4's procedure — who transmits what and which SIGNAL each end
  waits for — is the connect script and the start-up receiver in `V32.js`.
  `tools/tests/v32-startup-check.js` holds the transcription, including §5.2.3's
  two printed scrambler golden vectors.
- **A B C D are (−3,−1), (1,−3), (3,1), (−1,3)** — Figure 1's circled subset, at
  Q3Q4 = 01. **Not the outer corners.** Their mean energy is 10, which is the mean
  energy of the whole 16-point constellation, so the conditioning signal already
  sits at the data burst's power.
- **§5.4's half-duplex opening, both roles (`V32Preface.js`).** Before either
  conditioning signal, the answer modem alternates A and C (AC — lines at 600 and
  3000 Hz, nothing at 1800) and the call modem repeats A (AA — a bare 1800 Hz).
  - Call modem: silent until 1 s of answer tone or the 600/3000 tones (note 1),
    or straight to AA after V.8, whose ANSam was the answer tone. The 1 s hold
    bridges dips under 20 ms: ANSam's phase reversals, every 450 ms, broke it,
    and a caller without V.8 never answered a V.8 modem. AA → first
    reversal in 600/3000 → CC 64 ± 2 T later → second reversal → NT, cease. On R1:
    S for NT, then the conditioning signal.
  - Answer modem: 75 ms after the answer tone, AC for an even count ≥ 128 T with
    1800 Hz heard 64 T → CA → reversal at 1800 → MT, and after an A, AC 64 ± 2 T
    later → amplitude drop → silent 16 T → conditioning signal and R1.
  - Each listens where its own signal is not, so its own 2-wire echo cannot be
    taken for the far end. Tone measurement is a 20-sample moving average at
    baseband (nulls every 400 Hz, so each of the three frequencies removes the
    other two exactly); a reversal is timed to the sample from the zero crossing
    of the phasor's projection, less the filter's constant delay.
  - The turnaround is scheduled on one sample clock for both directions (received
    sample n arrived when transmitted sample n left); if the transmitter has
    already generated past it, it goes out at the first free symbol and `late`
    records it. A reply is looked for from the moment our own turn was
    *generated*, plus an 8 T echo guard on the receive clock — **not** in a
    RESPONSE-wide window. ModemDSP's real-time pump sends in catch-up bursts, so
    the two clocks wander ±48 T, and a RESPONSE-wide window on either one missed
    the reply often enough to deadlock dsptest2.
  - The start-up receiver is gated until the opening hands over: the call modem
    hunts S once 1800 Hz stands beside 600/3000 (S is the first signal with all
    three), the answer modem once the call modem's CC drops. The S hunt now scans
    forward past a failed candidate — a buffer opening inside S failed its
    truncated first symbol for ever.
  - It was omitted as "echo-canceller only". BinModem showed why it is not: a
    real answer modem does not leave AC until it hears AA, and a call modem that
    is silent until R1 never gets one. The echo canceller is in now (§0); it trains
    on the first TRN, which this procedure is what makes quiet.
  - **The tone detections need a tone, not a level.** The answer modem's AA and the
    call modem's answer tone stand at 0.8 of the line's mean |x| (TONE_STAND). At
    STAND's 0.3, white noise (0.55) passed for AA: the answer modem counted 64 T
    before the call modem had sent anything, and its CA came too early for
    BinModem to see the reversal. A 2100 Hz tone on the 1800 watch reads 0.47,
    which the old bar also passed.
- **Circuit 109, ready, and the first data come 128 T after the FAR end's E**
  (§5.4.1: "On detecting an incoming 16-bit E sequence ... After a delay of 128
  symbol intervals ... ON condition to circuit 109 ... be ready to transmit
  data"). The call modem sends its own E first, so counting from that one put its
  first characters into the answer modem's own 128 — BinModem dropped them. Until
  then the UART is held off the received bits: the far end is sending only
  scrambled ones, and a decode error at the E-to-data change otherwise surfaces
  through the descrambler as a false start bit.
- **`ORIG_LEAD` is gone**, and so is the "silent until R1" call modem that
  replaced it: the opening above is what the call modem does first. The V.25
  answer tone is suppressed on the V.8 path and kept only for the forced/legacy
  path.
- **Against BinModem: both roles connect at 9600 and carry text exactly each
  way**, with and without V.8 in front (`bm-v32.js`). SynthLink answering
  connects in 2.4 s; SynthLink calling in 5.6 s, of which 3.3 s is BinModem's full
  V.25 answer tone.

**Full-duplex without an echo canceller** is the architectural win: real V.32 on
2-wire PSTN needs adaptive echo cancellation, and the 4-wire-equivalent transport
removes it. The idle-`0xFF` flood that forced V.29 to ping-pong is avoided the
honest V.32 way — V.32 is a **synchronous scrambled** modem (idle = scrambled
MARK) with async UART framing on top, so descrambled idle-mark yields no start
bit and therefore no phantom bytes while the carrier stays continuously up.

**Receiver acquires on S, then tracks:** timing and one complex channel-gain
estimate are taken from **signal S** — §5.2.2's "well-defined event" — and carried
through E into data mode without the carrier dropping, which is what removed the
invented 72-symbol preamble the data burst used to open with. From there they are
followed, not assumed: Gardner timing (no decisions, so start-up and data alike),
a decision-directed phase loop against S's four states in start-up, and a
complex-gain LMS against the sliced point in data. All are second-order. A far
clock off by §2's 0.01% turns the carrier 4.7·10⁻⁴ rad a symbol, and a first-order
loop answers that with a standing lag of a fifth of a V.32bis grid step. Gardner's
proportional step is small (0.005) because its pattern jitter on 128 points cost
4 dB at 0.04; the integrator carries the drift. `bm-v32` holds ±100 ppm both roles,
through the bridge's resampler. Which of S's two states the even samples landed
on is resolved from Table 1's +90° A-to-B step: the two answers differ by a
REFLECTION, not a rotation, so getting it wrong negates every differential decode
— the same hazard §10.1.3.7 answers for V.34.
Memory is bounded — the RX buffer is trimmed with `rxBase` advanced, and TX uses
a monotonic sample counter `txN` with a separate `txSymBase`, so trimming never
jumps the carrier phase.

### Deliberately out of scope (documented, not hidden)

- **Trellis coding at 9600 (§2.4.1.2), when both ends offer it.** Off unless
  `setTrellis(true)`, and then claimed as Table 6's B8 and used only if the far
  end's rate signal sets B8 too (BinModem's `agreed_coding` reads the same rule);
  otherwise 9600 is non-redundant, the mode 1 e) makes mandatory. Its pieces are
  V.32bis's 9600: Table 2/V.32 is Table 1/V.32bis, Figure 2's encoder is Figure
  1/V.32bis's, and Figure 3's 32 points are Figure 2-3/V.32bis, at Figure 1's
  energy. Decoded by `V32bisViterbi`. Against BinModem at 35 dB of noise the
  non-redundant mode garbles its text and the trellis reads it exactly.
- **4800 (§2.4.2)**: Table 1's quadrant change on Figure 1's four states, the
  start-up's own. Advertised beside 9600 (B5); `setMaxRate(4800)` forces it.
- **E is credible or ignored.** It must arrive after the rate exchange it ends
  (the call modem has heard R3, the answer modem R2) and name the rate R3
  settled on. At 36 dB of noise BinModem never left its own S̄, and a noise group
  that passed E's sync cells took this end into data alone. V.32bis has the same
  gate.
- **§5.5's retrain, both ways.** In data each end listens for the far end's
  retrain signal (`RetrainWatch`: the call modem for AC, 600 and 3000 Hz with
  nothing at 1800, the answer modem for AA, a bare 1800) held for more than 128 T,
  and answers it: AA straight away, or AC for 256 T (§5.5.2 asks at least 128;
  BinModem's call modem missed a reversal at 128), then §5.4 from its third
  paragraph. The UART stops taking bits once the cue has stood for 16 T, before
  any of it is decoded: without that BinModem's AA arrived as thousands of bytes.
  Circuits 107 and 109 stay ON, so the class stays ready, emits `retrain` and
  `retrained`, and queued bytes wait. This end starts one itself on
  unsatisfactory reception, BinModem's measure: the mean distance of each symbol
  from the nearest point above 0.30 of the closest spacing for a second (BinModem
  uses 0.25, tuned on its own receiver; ours reads 0.26 at 14 400 on a 2-wire
  line at 45 dB that it decodes exactly). Its rate signals then offer only the
  rates that error leaves room for, 4800 always. A retrain not back in data
  within 5 s is begun again: its own S can be lost in the noise that caused it.
  The call modem also ends R1's transmission when R1's sequences stop, where
  noise hides the carrier drop. Held by `v32-retrain-check` (SynthLink against
  SynthLink) and `bm-v32` (BinModem's retrain, and a noise burst both roles).
- **The first rate from the line** (§5.4.1: R2 "should also take account of the
  likely receiver performance"; §5.4.2 says it of R3). Through the far end's
  conditioning signal, past its first 512 symbols, this end measures each
  equalised symbol's distance from its state: four states far apart, so the
  line's own noise, in data units. Taken as each of the far end's rate signals
  arrives and frozen when this end first builds R2 or R3. A rate is offered if
  that error is under 0.85 of its retrain threshold; 4800 always is. While the
  error is still falling (by over 15% across 256 symbols) the equaliser is still
  learning and nothing is restricted: on a 12 dB tilt it read 9600's error just
  before R1, at a line that carries 14 400. Against BinModem the error in data
  comes within a few percent of it. V.32bis at 42 dB now comes up at 12 000 and at
  38 dB at 7200, both roles, where it came up at 14 400 and retrained.
- **An adaptive equalizer** (`SymbolEqualizer.js`): complex, T/2, ±8 symbols
  (±3.3 ms at 2400 baud), starting as the identity. It trains in start-up toward
  IDEAL states (S's received A turned by quarter turns; B as received is not A
  turned on a dispersive line) within a gate of 0.5. The gate is wide because the
  four states are a quarter turn apart, and at 0.15 a 12 dB tilt put TRN's first
  symbols outside it, so the equaliser never started. In data it runs
  decision-directed at a tenth of the step. S is confirmed by what a linear line
  leaves of it: a two-symbol period, two distinct states, and a mean beside their
  half-difference (AC has no mean). The constant-modulus test it replaced failed
  on any tilt, which weights S's 600 and 3000 Hz lines unequally. `bm-v32` holds
  the bridge's dispersive line (`disperse`, `lineFilter`) at 8 dB/1 ms and
  12 dB/2 ms, both roles, where our receive was garbage without it.
- **An echo canceller** (§0), on every call. NT or MT sets how far its search
  reaches and how long it waits for TRN's echo. A retrain keeps the start-up's
  taps: the line is the same, and a retrain's TRN can be shorter than the echo's
  round trip. Tested against BinModem, and over SIP against a real Conexant (§0.1).
- **TRN at §5.2.3's maximum, 8192T, for the start-up; 1280T in a retrain.** At the
  minimum, a real Conexant offered only 4800 in its R2, and slmodemd, which it
  trains with at 14 400 through the same ATA, sends about 8000 (DEVLOG).

---

## 6. V.32bis — 14400 to 4800 bps, true full-duplex trellis-coded QAM

Source: `V32bis.js`. Tests: `tools/tests/v32bistest.js`; against BinModem,
`tools/tests/bm-v32.js` (every rate, both roles). Built directly on the
V.32 core — same carrier, baud, scramblers, acquisition, framing and connect
script. Only the per-symbol bit→point path and the rate signal differ.

### Genuine (verified against ITU-T V.32bis, 1991)

- **Five rates** (§2.3, §2.4): 14400, 12000, 9600 and 7200 at 6, 5, 4 and 3 data
  bits a symbol, trellis-coded, grouped Q1..Qn; 4800 at 2, uncoded.
- **Table 1/V.32bis differential** (exact, the trellis-coding variant, distinct
  from the 4800 Table 2): `TAB1[din][yPrev]=yNew` =
  `[[0,1,2,3],[1,0,3,2],[2,3,1,0],[3,2,0,1]]`. The decoder inverts it.
- **Convolutional encoder → Y0 — Figure 1/V.32bis's**, ported from BinModem's
  `trellis.rs` (read off the drawing, and read back by its Viterbi decoder): Y0 is
  T3's current contents; T1 ← T3, T2 ← T1⊕Y1⊕Y2⊕(T3·w), T3 ← w⊕(Y1·T3), with
  w = T2⊕Y2. The encoder it replaced was an invented 8-state FSM. Any deterministic
  FSM puts a valid-looking point set on the line, and this repo's receiver slices
  without Viterbi, so loopback read it perfectly; BinModem's Viterbi decoder
  followed the wrong trellis path on every symbol and turned 14 400 bit/s of idle
  marks into a flood of bytes.
- **Line level −10 dBm0** (§1, `LineLevel.js`), V.32's. It was −20 dBFS, and
  BinModem's V.32 tone detectors did not hear the AC/CA reversal at it. Then
  −14 dBFS, which this file called −10.7 dBm0 by leaving out μ-law's +3.17 dB
  offset; it was −7.6, over the usual −9 ceiling.
- **128-point constellation — Figure 2-1, point for point.** Transcribed from
  the Recommendation and indexed by the figure's own bit order Y0Y1Y2Q3Q4Q5Q6.
  The points lie on the checkerboard lattice **Re+Im odd**, |Re|,|Im| ≤ 9, mean
  energy exactly 41 — not an odd-integer grid. Asserted at module load: 128
  distinct points on the lattice, and the rotational structure the differential
  coding requires (90° preserves Q3..Q6, flips Y0, advances Y1Y2 by one
  quadrant; 180° preserves Y0 and Q3..Q6), all 128/128.
- **The lower rates' constellations — Figures 2-2, 2-3 and 2-4, point for point.**
  Read off the Recommendation's drawn figures by the position of each label on the
  page (the method reproduces Figure 2-1 128/128 first), indexed the same way:
  2-2 is the odd 8×8 square (64 points, mean energy 42), 2-3 the 32-point cross on
  the checkerboard (10, Figure 3/V.32's), 2-4 the odd 4×4 square (16 points, 10).
  `v32bis-viterbi-check` holds each against BinModem's `trellis.rs` table of it
  (POINTS_64, POINTS_32, POINTS_16), all agree. Each is scaled to Figure 2-1's
  mean energy, 41, so a change of rate is not a change of line level (BinModem
  does the same). The module-load checks run on every figure: distinct points, on
  the figure's lattice, and the 90° rotation structure, per rate.
- **4800 — Table 2/V.32bis on Figure 2-5's four states**, no trellis: the dibit
  turns the quadrant (00 +90°, 01 0°, 10 180°, 11 270°), the same coding the rate
  signals use.
- **Scramblers GPC/GPA** (§4): identical to V.32, golden-verified.
- **The Recommendation's own start-up, §§5.2–5.3 and §6** — the same clauses as
  V.32, word for word, so the signals come from `V32Startup.js`: S 256T, S̄ 16T,
  TRN ≥1280T on Figure 2-5's A B C D states (which are Figure 1/V.32's four
  points), then R1/R2/R3 with **Table 5/V.32bis**'s genuine bit positions —
  `B5=4800, B6=9600, B9=7200, B10=12000, B12=14400` plus the sync cells — ended by
  Table 6/V.32bis's sequence E. On the wire as §5.3's 16-bit sequences, scrambled
  and differentially encoded, not as a `DLE 'R' hi lo` control frame. §6's
  procedure is in `V32bis.js`. R3 and E name the highest rate both ends
  advertise; the receiver codes at the rate the far end's E names.
  `setMaxRate(bps)` lowers this end's ceiling, before start-up.
- **A V.32 far end (§1 e), Table 5's Note 1).** A rate signal with B4 or B8 at zero is
  a V.32 modem's, and the call then runs by V.32: 4800 or 9600, R2, R3 and E in
  Table 6/7/V.32's form (B4 clear, B8 only for the trellis both ends offered), and
  9600 non-redundant — Figure 1/V.32's 16 points by `V32.js`'s own map — unless the
  far end's B8 offered trellis, which is this file's 9600. The receiver codes 9600
  as the far end's E's B8 says. Without this a V.32bis caller met a V.32 answerer
  at 9600 with each end on a different code, and no byte came through.
  `v32bistest`: both roles, the V.32 end's trellis off and on.
- **Figure 2-5's states are scaled to Figure 2-1's energy.** The two are separate
  signal-space diagrams at different scales — mean energy 10 and 41 — and one modem
  has one line power, so the conditioning signal and the rate signals are scaled by
  `sqrt(41/10)`. V.32 needs no such factor: there both come from Figure 1.
- **§6's opening and the 109 timing are V.32's** — `V32Preface.js`, and ready /
  first data 128 T after the far end's E. See §5.
- **Against BinModem: both roles connect at every rate and carry text each way**
  (`bm-v32.js`), clean and on a 2-wire line with noise at 45 dB. Our receive is
  exact at every rate on every line tried (±100 ppm, 12 dB tilt with 2 ms of
  delay). BinModem as the CALL modem frames a byte or more of its own at its
  E-to-data change at the lower rates: it does the same against itself
  (`MAX_RATE=7200 PROTO=v32bis SECS=16 node tools/bridge/bmbm.js`).

### Deliberately out of scope (documented, not hidden)

- **Viterbi, 8 states** (`V32bisViterbi`, ported from BinModem's `v32/trellis.rs`
  `Decoder`), depth 24 symbols. Its trellis table is built from `convEncode`
  itself, so the two cannot drift apart. Table 1's differential decode runs on its
  decided Y1 Y2. The tracking loops steer by the best path's guess at the newest
  symbol (BinModem's `tentative`), because they cannot wait 24 symbols.
  `v32bis-viterbi-check`: at σ 0.35 per dimension, 0.025% of symbols in error
  against the slicer's 13%. Points from another 8-state code err on 37%. Against
  BinModem, noise at 45 dB is exact both ways, 4-wire and 2-wire, where the
  slicer lost every byte. At 42 dB BinModem retrains on its own view of our
  signal.
- **The adaptive equalizer, and timing, phase and gain track** (as V.32). In
  data the equaliser follows the Viterbi path's guess at the newest symbol. Its
  step is geared to the error it measures: up to ×3 in training and ×4 in data,
  back to the fine step as it settles. On a 12 dB tilt the call modem's one TRN
  had left it at 0.45 of a spacing going into data.
- **A step in the far signal is searched for, not tracked** (`Resync.js`, BinModem's
  `qam/resync.rs` adapted). In data, the nearest-point distance (the unsatisfactory
  measure's) is watched: past 2.5× what it settled to and 0.15 of a spacing, the
  loops freeze (carrier and clock turn on at their learnt rates). 4 symbols on, 64
  symbols are read back from the kept samples at 33 timings across ±½ symbol and
  every 3° of a quarter turn, then 16 finer timings, then least squares. The phase
  is read again from the newest 64 symbols, and the quarter nearest where the
  carrier was heading is taken. A fit within 0.1 of a spacing (or twice the settled
  error, at most 0.2) is taken: the instant moves by the step, and the pre-loss
  taps and learnt rates come back. Otherwise the watch starts over. The search is a
  job of about 100 µs a symbol (about 5 ms a block) and takes about 0.1 s.
  Throughout, the unsatisfactory measure runs as without it, so a line that is
  bad, not stepped, still retrains on time. `v32bistest` steps the far signal
  0.625 and −1.4 samples mid-data: 3–4 lines lost, no retrain. Its control
  without the resync loses 16, and a clean line must take none.
- **E names one rate.** A group of E's shape naming several is a corrupted rate
  sequence and is read past (`RateFramer`). On a dispersive line, before the
  equaliser had settled, one took the call modem into data while BinModem waited
  for our E.
- **§7's retrain is V.32's §5.5, and the first rate comes from the line,** as in
  §5; `retrain()` asks for one.
- **§8's rate renegotiation, both roles.** `renegotiate(bps)` sends the preamble
  (call AA 56T + CC 8T, answer AC 56T + CA 8T), then R4 (that rate and every
  enabled one below) with the scrambler from zero and the differential encoder from
  the preamble's last symbol, until 64T have gone and R5 is heard, then E naming the
  highest common rate and 24T of ones at it (convolutional encoder from zero). In
  data the far preamble is the retrain cue (`RetrainWatch`) held at least 32T and
  ending before 128T, at the reversal; 104 is clamped, the receiver slices the four
  states with its data-mode loops running, reads R4 (then sends its own preamble
  and R5: its own rates, whatever R4 says) or R5, and on the far E changes rate and
  opens 24T later, emitting `retrained` with `renegotiated: true`. A renegotiation
  not done in 3 s (libv90modem's T_RN) retrains. Not done: Note 2's no common rate,
  which cannot happen while both keep 4800. `lv-v90` §9 holds it against
  libv90modem's call-mode responder (the only one there is: BinModem treats it as a
  retrain); `v32bistest` holds ours against ours, down and back up. §8 is over only
  when BOTH directions are back in data (`_rnDone`): the far end's R5, E and 24T of
  ones can all arrive in one received block while our R4 waits for a sequence
  boundary, and ending it at the receiver left R4 on the line for good (a real
  Conexant, m26; `v32bistest` in 40 ms blocks, with that ending as its control).
- **An echo canceller, for a 2-wire line** (as V.32). Tested against BinModem, and
  over SIP against a real Conexant (§0.1).
- **TRN at §5.2.3's maximum, 8192T, for the start-up; 1280T in a retrain** (as V.32:
  at the minimum a real Conexant offered only 4800 and 7200).

### Traps

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **Gardner's proportional step must be small on a dense constellation.** At 0.04
  its pattern jitter cost V.32bis 4 dB at 0 ppm. The second-order integrator
  carries the drift (TRK_TFREQ), so the proportional step only has to hold the
  instant (0.005).
- **A Conexant after V.8 sends no S or S̄.** Its answerer's conditioning goes from
  AC to TRN directly, so the S-to-S̄ reversal the acquisition hunts for never
  comes, and the caller trained on noise and retrained (V.32bis outbound, run
  2026-12-03_10-18-35). TRN's first 256T are scrambled ones, only states A and C:
  two points on one axis. `V32Startup.trnAxis` finds that axis in the window
  where S was expected (a line through the origin, both signs present, no point
  near zero), and `_huntStartup` takes it as the reference (V32.js and V32bis.js).
  The 180° it leaves open costs nothing: everything after TRN is differential.
  The near-zero test is what keeps AC's tail into silence out (without it bm-v32's
  2-wire callers came up at 4800). V32Preface also ends its wait when the far tone
  has been gone 8 symbols, not only on a stand. `v32bistest`'s "without S" cases,
  each with a negative control.
- **A real Conexant answering after V.8 slips its transmit clock about 165 symbols
  into data**: 0.664 samples (one sample of a 12 kHz clock, 5 a symbol), with the
  phase of a pure delay. Every outbound V.8 call to it, at every rate and TRN length
  (m30's TRN runs: 14 calls). With no resync our timing loop rang for a second: the
  14 400 call went unsatisfactory and retrained, and 12 000 and 9600 lived on V.42
  retransmits. Replay recovers it to 0.08 in about 0.1 s. A replay whose transmit
  then parts from tx.wav carries the echo of the old transmit: errors after that
  point are the replay's (feeding the canceller tx.wav holds 0.07 to the end).
  Never without V.8 (13, or its automode off). After it, at 14 400, the Conexant
  reads none of our signal (no XID answered, R5 and retrain AA unheard) while our
  tx.wav decodes clean, with V.42 or without, unforced too; 12 000 and 9600 hold.
  Worked around, not explained: the fallback below.
- **A retrain that does not hold steps down; it never repeats the same offer.** A
  retrain within 20 s of data, or a stalled one, offers one rate fewer (4800 kept);
  after the far end's §8 R4, no more than it named. `v32bistest`'s "deaf to 14 400"
  and "our R5 lost", each with a control.
- **The answerer ends R1 on the caller's R2 as well as its S, and only a new stage
  resets the stall clock** (V32.js and V32bis.js). An answerer that missed S sent R1
  for good against a caller sending R2, each repeat resetting the other's 5 s
  patience: a retrain that never ended and never gave up.
- **The first start-up's last rate signal has a patience too** (V32.js and
  V32bis.js). A retrain's stall clock and the answerer's 6 s on R1 left nothing
  watching once our answerer sent R3, or our caller R2: across a lossy simulated
  internet a Conexant sent R2 for 18 s without hearing our R3, then went silent,
  and we sent R3 until it hung up at 55 s (degraded 21, 2026-12-05). Now 12 s of
  R3 without E, or of R2 without R3, starts a retrain (`no E after R3`, `no R3 after
  R2`); R3 can follow R2 by 8.7 s on an 800 ms round trip (8 s failed
  v32-echo-check's 400 ms line). The retrain sends S, so v32bistest's S-less
  controls refuse it. `v32-retrain-check` holds both roles with a control that
  refuses the retrain and never comes up.

---

## 7. V.34 — 2400–33600 bps, shell-mapped trellis-coded QAM

Source: `V34.js` + `V34Mapper.js` + `V34Phase4.js` (Table 20 MP; bit-framing
shared with V.90 via `BitFrame.js`). Tests: `tools/tests/v34test.js` and
`tools/tests/v34-{trellis,shell,map,phase4}-check.js`. Built on the V.32/V.32bis core;
**clean-room from ITU-T V.34 (02/98)** — no linmodem (GPL-2.0) code ported.
Config-driven (`makeConfig`/`CONFIGS`) with **four data-mode rates, all verified
end-to-end**: 19200/2400, 28800/3200, 31200/3200 and 33600/3429. Selected per
call via `config.modem.native.v34Rate`, defaulting to the max.

**The menu offers one V.34 entry**, `value="V34"`, which takes that default —
33600. The other three rates are reached by setting `v34Rate` directly, which is
what `dsptest2` and `v34test` do, so all four stay covered.

### Genuine (from the Recommendation)

- **Symbol rate + carrier (Tables 1–2), as the rationals the clauses give.**
  §5.2 is `S = (a/c) × 2400 ± 0.01%` and §5.3 is `(d/e) × S`; both tables PRINT
  their values rounded, and `RF` carries a/c and d/e instead, keeping the printed
  integer only as the key CONFIGS, Table 7, Table 10 and INFO1c's rate ladder are
  keyed on. So 2400 baud / 1800 Hz (19200), 3200 / 1920 Hz (28800, 31200), and
  **24000/7 = 3428.5714 baud / 96000/49 = 1959.1837 Hz** (33600) — the last was
  3429 / 1959 and 125 ppm outside §5.2's own 100 ppm. 8 kHz clock ⇒ exactly 10/3
  SPS at 2400, 5/2 at 3200, 7/3 at 3429. The 3429 occupied band is razor-thin —
  lower edge ≈ 4 Hz — but sound on a lossless link; carrier 1800 folds the lower
  sideband through DC and fails.
- **Which of the two carriers is declared (§5.3).** Table 2 offers a low and a
  high carrier per symbol rate. `RF` names one, and INFO0's `lowCarrier*` /
  `highCarrier*` bits and INFO1c's `highCarrier*` are derived from it rather than
  stated — 3200 transmitted the high carrier and advertised the low, which costs
  nothing where both ends read the same table and is 91 Hz of disagreement with a
  modem that believes it.
- **Shell mapper (§9.4):** real constellation shaping — K scrambled bits → 8 ring
  indices over M equal rings via the g2/g4/g8/z8 recursion. Encoder and inverse
  round-trip bit-exact.
- **4D differential encoder (§9.5):** I(m)=I2+2·I3, Z(m)=(I(m)+Z(m−1)) mod 4.
- **16-state 4D trellis on the wire (§9.6.3, Figure 10 / Wei):** genuine
  systematic convolutional encoder; subset labels from Figure 9 + Table 13; U0
  rotates the second 2D point of each 4D symbol. **Figure 9's Im = +1 row had its
  middle two labels swapped** until BinModem's encoder disagreed with ours on the
  third 4D symbol of a frame. The receiver discards U0, so no loopback could see
  it. `V34Mapper.js` now asserts at load the two properties the figure has to
  satisfy — every point of Figure 5's quarter has low label bits 00, and a quarter
  turn clockwise adds one to the low two bits and keeps the high one — and the old
  row fails both.
- **Superframe synchronisation (§9.6.3, Table 12, eq. 9-32):** U0 = Y0 ⊕ C0 ⊕ V0,
  V0 the bit-inversion pattern at the first 4D interval of each half data frame,
  counted from B1 as "the last data frame in a superframe" (§10.1.3.1).
  `v34-superframe-check` holds the pattern at its printed digits and reads the
  inversions back off transmitted points with an independent Figure 10 encoder.
- **The data-mode encoder is bit-identical to BinModem's** — §9's parser, shell
  mapper, differential encoder, mapper, trellis and superframe inversions, from B1,
  both scramblers, all four rates. `v34-encoder-vector-check` holds it against a
  committed vector written by BinModem's encoder, and needs no Rust.
- **Mapper (§9.6.1) and the Figure 5 constellation (§9.1):** the quarter
  superconstellation is the Recommendation's own point set and numbering, all 416
  labels transcribed. It is **not** a quadrant — the quarter is the Re ≡ Im ≡ 1
  (mod 4) sublattice of the odd-integer grid, spanning all four quadrants, and the
  four residue classes form one orbit under 90° rotation, which is what makes it a
  system of orbit representatives and lets the class alone name the rotation.
  Labels rise with magnitude, ties to the greater imaginary component, so the M
  equal rings are consecutive blocks of 2^q labels. Q(n)=Qbits+2^q·ring; the two
  points of a 4D symbol rotated by Z(m)·90° and [Z(m)+2·I1+U0]·90° clockwise.
- **Scramblers (§7):** GPC/GPA, identical generators to V.32/V.32bis.
- **MP sequence (§10.1.3.9, Table 20, Type 0):** the Phase 4 Modulation Parameter
  sequence at its literal bit positions — frame sync, start bits, both directional
  rate maxima (N·2400), auxiliary-channel select, trellis select, Θ, shaping
  select, acknowledge, the bits 35:48 capability mask, and the §10.1.2.3.2 CRC.
  MP′ is MP with the acknowledge bit set, and the exchange is load-bearing: data
  mode waits on the far end's MP, answers it with MP′, and reads the peer's rate
  and coding selections from it. `tools/tests/v34-phase4-check.js` asserts the
  positions, not just the round trip.
- **Mapping parameters (Table 10):** the K/M/L triples are the Recommendation's
  Minimum-shaping rows, checked in `makeConfig` — which is also what makes MP's
  shaping bit genuinely 0 rather than a guess.
- Async UART framing; `peerRate` verified equal both sides at every rate.

### Genuine-minimal, documented (lossless-transport-justified)

- **The transmitter codes as the far end's MP selects (§9.6, Tables 20/21).** Bits
  29:32 of the far end's MP, and a Type 1's precoder coefficients, are its
  receiver's choices for THIS transmitter: 16-, 32- or 64-state trellis (Figures
  10–12), non-linear encoding (Θ, §9.7), expanded shaping and the precoder
  (§9.6.2). A real Conexant selects 32 states, Θ = 0.3125, expanded shaping and
  precoding, and this end runs all four (`V34Mapper.js`'s `TRELLIS_CODES` and
  energies, ported from BinModem's `trellis.rs`/`data.rs`;
  `v34-encoder-vector-check`'s features vector holds them to six decimals). The
  coder is built at data entry only; rebuilding later would empty the precoder's
  delay line mid-data.
- **Our own receiver selects nothing for the far transmitter.** Our MP is Type 0
  with 16 states, no Θ, no shaping: what a receiver without a precoder sends. So on
  what we receive the precoder is identity, C0(m)=0 and **U0(m)=Y0(m)**. Choosing
  precoder coefficients for the far end is open (HANDOFF.md).
- **A Viterbi decoder** (`V34Viterbi`, §9.6's 16-state code). It is built from
  the transmitter's own definitions, nothing restated: Figure 9's labels, Table
  13's 4D subsets, and Figure 10's encoder. The redundant bit lives in the label
  pair, (s0 ⊕ s1) & 1 = Y0 ⊕ V0, which is equation (9-32)'s U0 with the
  superframe inversion. I measured that on every 4D symbol our encoder makes
  before relying on it.
  - From state s the allowed pairs have parity (s & 1) ⊕ V0, and branch metrics
    depend on the state only through it: 64 pair evaluations and 64
    add-compare-selects per 4D symbol.
  - Traceback is 40 4D symbols (80 2D symbols late). The decision-directed loops
    still use the immediate hard slice, and a decision off the constellation's
    edge falls back to it.
  - Against our encoder with Gaussian noise (`v34-viterbi-check`): no errors in
    12 000 symbols at σ = 0.42, where the hard slicer errs on 3.3%, about 3.2 dB.
    A decoder with V0 one 4D symbol out errs on 2.5%.
  - Cost: 0.4 ms of receive per 20 ms block in data mode.
  - The rate rule's bound rose to σ² ≤ 0.25 with it. V.90's µ-law upstream now
    runs 26 400 (was 24 000); forced to 28 800 it still errs, which is what the
    bound predicts.
- **A receive equaliser** (`_eqReset`): T/2-spaced, complex, 25 taps over ±6
  symbols on the matched filter's output, starting as the identity. Six because
  2 ms of edge delay is seven symbols at 3429 baud. At ±4 the 12/2 line trained
  at ε 9.8·10⁻³, 10 dB under BinModem's own receiver on the same line at the same
  SNR; at ±6 it trains at 1.7·10⁻³ and takes the same rate as BinModem does.
  - It trains normalised-LMS on every Phase 3/4 symbol that sits clearly on one of
    S's four points, gated by the size of its error so that PP is skipped. It runs
    decision-directed in data mode at a tenth of the step.
  - Its training targets are the IDEAL points: S's first point turned by quarter
    turns, not S's second point as measured. On a filtered path S itself is read
    with ISI, and aiming at both points floors the error at 0.012 where least
    squares reaches 0.0003.
  - Measured first. BinModem's Phase 4 TRN reached our slicer with 6.4% rms
    scatter, because its pulse shaping is not our RRC. The 33 600 lattice's
    half-step in those units is 0.037. Least squares on that TRN gave 1 tap 0.091,
    9 taps at T/2 0.0031, 17 taps 0.0022. The earlier reading of "30 dB SNR" came
    from fitting on data, where decisions from garbage have nothing to converge to.
- **Timing and carrier tracking** (`TRK_*`, `_trkTiming`, `_trkPhase`). The far
  end's clock is its own. At ±100 ppm the carrier turns 0.2 Hz, out of Phase 3's
  decision regions in 0.6 s, and the instant walks a sample a second.
  - Carrier: a second-order rotator after the equaliser. The equaliser's targets
    are turned back by the same angle, so the equaliser never learns the rotation.
    It is the only loop that turns phase: data mode's gain now follows the level
    alone, because a complex gain update was a third phase loop and the split
    wandered. In Phase 3 it has its own gate (0.5 rad), looser than the
    equaliser's, or a turning carrier leaves the gate and nothing brings it back.
  - Timing: Mueller–Müller on the derotated output and its decision (Phase 3's
    ideal point, data's slice), second-order. Gardner was biased on V.34's narrow
    pulse and learnt a drift at 0 ppm. The equaliser's tap centroid is too slow in
    data mode to steer by. The burst's base moves in 1/256-sample steps, because
    the polyphase banks are exact per base and 1/32 was the whole of 33 600's error
    budget.
  - `bm-v34` [5]: ±100 ppm, each symbol rate, both roles, each at its ceiling with
    text exact both ways. A SLOW far clock still costs ε (2·10⁻⁴ against 5·10⁻⁵) and
    is not explained; the resampler is symmetric to −75 dB at 3400 Hz.
- **The equaliser is SOLVED on PP, not only adapted** (`_p3Solve`, ported from
  BinModem's `receiver.rs`). PP is known from its first symbol, so at the far
  end's first S-to-S̄ the receiver takes 200 of PP's symbols, after 48 while the
  line's memory fills, and least-squares fits the 17 taps outright at each
  alignment within ±4 symbols of where S̄ put PP.
  - Among fits within twice the least error it keeps the most centred one.
    Fits at several shifts are nearly equal, and the least error alone took one
    with its taps at an end.
  - A second pass measures the constellation's turn from the residual phase early
    and late, refits with it, and hands the turn to the carrier loop. At −100 ppm
    the loop's half-learnt turn had left 1.5·10⁻³ where 10⁻⁴ is usual.
  - Kept only if its error is under 0.01. A misplaced PP fitted at 0.04, and
    taken, it cost a rung.
  - S's references are then read again through it, and the S̄ direction the J
    decoder uses is resolved again against them, by scanning for the first S̄-like
    symbol. The equaliser's delay can sit at half a symbol, so no parity rule names
    A and B reliably; re-resolving makes any naming consistent.
  - The timing detector's power average restarts, because the output domain
    changed (the transmitted level, about 40 times the received one).
  - The next burst (Phase 4) starts from the solved taps, since the line has not
    changed, and trains from there as usual, coarse step first. Begun from the
    identity it fought the loops; begun at the fine step it measured a worse ε.
- **S is confirmed by what a linear line leaves of it**, as in V.32: a two-symbol
  period, two states, and a mean beside their half-difference. The
  constant-modulus test failed on any tilt. **S̄ is also found raw**
  (`_rawSbar`): a symbol against the one two before it is +1 through S and
  through S̄, and the opposite only across the change. On a badly dispersive line
  the rotation detector never sees twelve clean S̄ alternations; this places PP
  there, and the rotation detector's position overrules it where it has one. The
  change's edge is smeared: a shallow value before the dip must not reset the
  count of S behind it, and S̄ is confirmed by 4 of the next 6 back above +0.5.
  With MD declared it finds MD's S̄ too, which at 20 dB the rotation detector never
  confirmed (a Conexant, m25). That S̄ is counted and the hunt starts again behind
  MD. It never reads MD itself: it needs a confirmed S run, or MD's rehunt.
- **A wide search where the narrow one fails** (BinModem's): every alignment
  within ±40 symbols scored by correlating the raw samples with PP, and the best
  three solved. Under heavy smear the dip can put PP a dozen symbols out. It
  accepts a fit up to 0.03 (`PP_NOISY`), where the narrow search stops at 0.01:
  a 20 dB line fits PP at 0.011–0.016 wherever it is put.
- **The S hunt keeps going after a rejected candidate.** A rejected onset is
  stepped 4 symbols on and the next one is tried at once. It used to be tried on
  the next block, which brings 68 new symbols. So an onset that fired early, on
  the line's tail before S, fell further behind every block and never reached S.
  BinModem gave up waiting for our S (12/2, call modem).
- **The training measure outlives its burst.** The call modem measures ε on the
  answer modem's Phase 3, and its MP goes out after the silence that ends it,
  which resets the equaliser. The measure used to be lost with the reset, so the
  call modem always offered its configured rate and only the far end's receiver
  limited it. It is now kept (`_eqMeasured`), and each end caps the rate from
  what it measured.
- `bm-v34` [8]: 4/0.5, 8/1, 10/1.5 and 12/2 (dB, ms), both roles, text exact, with
  BinModem at a modem's −10 dBm0 (`bmOutDb: −13`). Each case must reach at least
  what BinModem reaches against itself on the same line at the same SNR: 28 800,
  26 400, 26 400 and 24 000. We take exactly those. `bmbm.js` runs both
  BinModems at their own +3 dBm0, 13 dB hotter than any modem. At that level they
  cross every one of these lines at 33 600. Run fair (`noiseDb` 13 dB lower),
  they take the rates above. Section [8] used to run at BinModem's +3, and that
  hid both faults above.
- **An echo canceller** (§0), on every call. It trains on Phase 3's
  PP and TRN: the answer modem's are sent before it has heard the call modem's S,
  and the call modem's after the answer modem must have fallen silent on our S̄.
  For the call modem that is TRN only, because the answer modem stops its J a round
  trip after our S̄, so the start of our PP is under it; training through it left
  9.6 dB. The search skips PP, which repeats every 48 symbols. `bm-v34` [7] runs
  both roles at 28 800 through our own echo at 0 and 25 ms.
- **No probing ANALYSIS**, though the probing signals and the INFO exchange that
  carries their results are real (Phase 2, below): L1 and L2 are transmitted to
  Table 17 and nothing is measured from them. **No non-linear warping** (§9.7),
  **no auxiliary channel**, though **§11.5's retrain and §11.6's renegotiation
  are implemented** (below), and with them a rate per training, not per call —
  and **Phase 1 is a real V.8 exchange** (§9), and
  **Phases 2, 3 and 4 are §11's own procedures, signal-gated at both ends**
  (below).

### Phase 2 — probing and ranging (§10.1.2, ordered by §11.2)

`V34Phase2.js` holds the signals; §11.2.1's procedure is a step list in `V34.js`.

- **Tones A and B** (§10.1.2.1/.2): 2400 Hz from the answer modem with an 1800 Hz
  guard tone, 1200 Hz from the call modem, with genuine 180° phase reversals — and
  §11.2.1.1.3's turnaround is honoured, so a reversal appears on the line 40 ± 1 ms
  after the peer's arrives on it.
- **INFO sequences** (§10.1.2.3): binary DPSK at 600 bit/s on those same carriers,
  a 1 rotating the transmit point 180° and a 0 rotating it 0°, each sequence
  preceded by a point at an arbitrary carrier phase. **Tables 14, 15 and 16** —
  INFO0, INFO1c, INFO1a — at their literal bit positions, with §10.1.2.3.2's CRC
  over the information bits only.
- **L1 and L2** (§10.1.2.4): the 21 probing tones of **Table 17** at their printed
  initial phases, 150 Hz apart from 150 to 3750 Hz with 900, 1200, 1800 and 2400
  omitted — the four the data mode and Phase 2 itself use. L1 for 160 ms at +6 dB,
  L2 at nominal.
- **L2 is RECEIVED for 200 ms**, a legal short value of §11.2.1.1.5 /
  §11.2.1.2.8's "not to exceed 500 ms", which has no floor. At the full 500 the
  tone that ends the peer's L2 arrives after §11.2.2.2.3's 600 ms bound has fired —
  about one run in twenty, seen as the peer restarting §11.2.1.2.3.
- **The round trip delay is genuinely measured**, from the recorded reversal
  timestamps (§11.2.1.1.4, §11.2.1.2.4). It is the one measurement in Phase 2 this
  transport can actually make. The reversal's instant is read on the absolute
  sample counters: the per-block ones sit up to a block apart, which read the
  round trip up to 29 ms long and sent tone A's answer late by as much. To those
  counters is added the lead the transmit count holds over the receive count (the
  least seen at a block's end; a jitter buffer's depth). A packet arriving late
  only raises the lead, so it never counts as round trip.
- **§11.2.2's recovery bounds are the Recommendation's own**, per step — 2000 ms
  for a second reversal, 900 ms + RTD for a third, 700 ms + RTD for INFO1a, and
  §11.2.2.1.2's *no bound at all* while waiting for the first.
- **What INFO1 settles is load-bearing:** MD's length (Tables 15/16 bits 18:24,
  each modem declaring its own per §11.3.1.1.4) and the symbol rate for both
  directions (Table 16 bits 34:39). `MD_SYMBOLS` as a constant is retired.
- **The probing RESULTS are not measured.** This transport has no amplitude
  distortion, group delay or noise, so an analysis of L1 and L2 would report a flat
  channel; INFO1c's projected data rates are filled from what each configuration
  actually achieves, and a rate with no config reports 0, which Table 15 defines as
  "the symbol rate cannot be used". Same division `V90Phase3` makes for DIL: a
  later interop receiver adds a measurement behind a transmitter that is already
  the Recommendation's.
- **V.90 does not run this, but it runs §9.2 on the same machine.** §9.2/V.90 is
  its own procedure between the analogue and the digital modem, and it is this
  procedure with the two modems renamed — clause for clause, every duration and
  every §11.2.2 bound. `V90.js` supplies a Phase 2 profile instead: the part (the
  digital modem takes the call modem's, the analogue modem the answer modem's) and
  the four INFO sequences.

### Phase 3 — the real segments (§10.1.3, ordered by §11.3)

`V34Phase3.js`. S (128T) and S̄ (16T) as §10.1.3.7's alternations of point 0 and
its rotations; MD (§10.1.3.5, length 0 — the clause makes it optional and its
length an INFO1 field, so a modem without one declares none); PP as equation
(10-1)'s 288 symbols; TRN (§10.1.3.8) as scrambled ones on the 4-point set for 2000 ms
(§11.3's floor is 512T; a real Conexant would not train on that, and sends 2 s
itself; §11.3.2.1.1's 2800 ms for J is the ceiling), Phase 4's TRN 2 s as well (512T in a
renegotiation and on V.90's analogue lead); then J (Table 18's 4-point pattern) and one J′ (Table 19),
both differentially encoded per §10.1.3.3 from TRN's final symbol. Each segment is
scaled to the data burst's mean symbol energy, which §10.1.3's NOTE requires.

**The procedure is §11.3's and §11.4's, and every step waits on a SIGNAL.** The two
modems' procedures are different sequences:

| | Phase 3 | Phase 4 |
|---|---|---|
| **Answer** | 70 ± 5 ms silence, S, S̄, [MD, S, S̄], PP, TRN, J until the call modem's S-to-S̄ (§11.3.1.2.1–.4), then silence | on the call modem's J: S 128T, S̄ 16T, TRN ≥ 512T, MP until its MP, MP′ until its MP′ or E, E (§11.4.1.2) |
| **Call** | silent; S, S̄, PP and TRN received, then **on the answer modem's J** (§11.3.1.1.3) S, S̄, [MD, S, S̄], PP, TRN, J until the answer modem's Phase 4 S followed by S̄ (§11.3.1.1.7) | continuing: one J′, TRN ≥ 512T, MP until its MP, MP′ until its MP′ or E, E (§11.4.1.1) |

Each end's data mode then follows its E in the same transmission, B1 first. J is
read off the receiver as two consecutive repetitions of one of Table 18's two
patterns, and which one it is sets the size this end sends TRN, MP, MP′ and E in:
4 or 16 points (§10.1.3.8, §10.1.3.9). This modem's own J asks for 4; BinModem's
asks for 16, "as both real modems asked of theirs", and gets it. E is the first
twenty ones after the far end's acknowledgement (MP′, or V.90's CP′), and B1
starts on the symbol after it.

The receiver locks timing on S, classifies each symbol against the four rotations
of point 0, counts S / S̄ runs and differential-decodes the bit stream J, J′, MP, E
and V.90's Ja ride on, across any silence between them; it re-acquires on the next
S after one. It measures nothing — PP trains an equaliser and TRN refines one — so
an interop receiver adds a measurement behind a transmitter that is already the
Recommendation's.

**Divergences, stated:** every recovery deadline is the clause's — §11.3.2.1.1's
2800 ms for J (plus two round trips: a Conexant at a 433 ms round trip sent its J
2.82 s after its S-to-S̄, and 2.8 s alone retrained it), §11.4.2.1.1's 600 ms + RTD for the answer modem's Phase 4 S,
§11.4.2's 2500 ms + RTD for E — and the action on expiry is the clause's. For
those, that is a retrain (§11.5, below; `_startupTimeout`). The answer modem's two
Phase 3 bounds are not retrains: §11.3.2.2.1 (no S-to-S̄ within 600 ms + RTD of the
start of its J) and §11.3.2.2.2 (no J from the call modem within 2600 ms + two
RTD of the end of its J; ours keeps the 2800 ms gate) send 70 ms of silence,
then INFOMARKSa until INFO1c, then INFO1a and Phase 3 again, with Phase 2's
measurements kept (`_p3Recover`, `_beginMarks`, at most START_RETRAINS a call).
The fresh INFO1a picks a symbol rate lower, as the fallback below does. Tone B
heard instead is the call modem retraining, and is answered as one. The clause
sets no bound on INFOMARKSa. A CX93010 that had missed our J sent neither INFO1c
nor tone B (85 s twice, tone B after 10.8 s once; m55). So past 2800 ms + two RTD
(the call modem's own §11.3.2.1.1 window) our answer modem retrains (§11.5.2.1),
about when it used to. Neither our
call modem nor BinModem's sends INFO1c on INFOMARKSa (§11.3.2.1.1): both retrain
at their J bound instead, so only a real modem takes the INFO1c branch. The
retrain is scheduled for the next block,
only once Phase 2 has run (its INFO0s are what a retrain keeps), and at most twice
in a row; past that the modem proceeds as it used to, a call that may still train
where hanging does not. The far end's retrain tone is watched for from Phase 3 on,
not only in data mode, so ours answers one begun in start-up. None of these bounds
fires in any call of the suites; `v34-retrain-check` swamps the line early in
Phase 3 and in Phase 4 to make §11.3.2.1.1 and §11.4.2.1.1 fire, and both calls
come up. BinModem's own start-up bounds end its call rather than retrain, so the
bridge cannot hold this against it.

### Phase 4 — the MP exchange (§11.4), and data mode from B1

MP, MP′ and E ride §10.1.3.9's 4- or 16-point form, differentially encoded from the
final symbol of the TRN before them. The receiver is the Phase 3 decoder unchanged
— frame sync plus CRC finds MP in the same bit stream J and Ja arrive in. Each end
reads the other's MP *and* its MP′, so the exchange establishes agreement rather
than decorating it, and a disagreement on trellis, Θ or shaping is recorded rather
than silently decoded wrongly.

**A sequence is sent at least twice, and that is not padding.** TRN is not
differentially encoded, so the receiver's self-synchronising descrambler spends its
first 23 bits recovering after it; a sequence sent once is the sequence that gets
eaten. It is the same reason §10.1.3.3 makes J "a whole number of repetitions".

**Data mode is entered at B1, from the training, in the same transmission.**
§10.1.3.1: B1 is "one data frame of scrambled ones", sent with the scrambler,
trellis encoder, differential encoder and precoder at zero, and its first mapping
frame is time index i = 0 (§8), which the switching pattern and the superframe
inversions count from. The receiver keeps S's timing and gain — §10.1.3's NOTE has
the power of Phases 3 and 4 "maintained in segment B1 and the subsequent data
mode" — so it reads data with no acquisition of its own, and keeps B1 away from the
UART, which is armed as B1 ends because B1 is an idle line. **Gone:** the invented
data preamble (alternating and constant REF points), the 80 ms gap before it, and
the `DLE 'D'` data-mode mark. A real V.34 sends none of them.

### Retrain (§11.5)

From data mode, in either role, begun by this end or answered:
- **Beginning one** (`retrain()`, or on its own, below): circuit 106 off, 70 ms
  of silence, then this modem's tone and Phase 2 from §11.2.1.1.3 (call modem,
  tone B) or §11.2.1.2.3 (answer modem, tone A). The INFO0s stand from the call's
  start. Phases 3 and 4 run again in full, a new PP solve and a new MP, so the
  rate is chosen again from the new training.
- **Answering one**: the far end's tone, held more than 50 ms, read by a one-pole
  resonator at that tone against the total power (`_retrainWatch`). Data leaves
  about 2% of its power in the 30 Hz slot. Tone B is all of its own, and tone A
  under half, because §10.1.2.1 sends it 1 dB under its 1800 Hz guard. The
  threshold is 0.3. Then the same entry as beginning one: §11.5.1.2 and §11.5.2.2
  name the same steps.
- **On its own**: when the receiver can no longer hold the rate. That is the
  slicer's error per dimension over 512 symbols above 0.29 for a second of
  symbols. A slicer's error saturates: noise that has swamped the lattice lands
  uniformly in a cell and reads 1/3, while a line at the rate bound (σ² 0.25)
  reads about 0.235.
- **Circuit 104 clamped**: while the same error over 16 symbols is above 0.5
  (silence reads near 1), the receiver passes marks. The far end's 70 ms of
  silence before its tone used to reach the terminal as a few random characters.
- `carrying` is false from the retrain's start to the far end's B1, and V.42
  suspends its timers meanwhile (ErrorControl.js). The status line shows the
  retrain's own steps (Handshake defers to the protocol while it is not carrying).
- Not done: V.90's retrain, which is §9's (an instance on another Recommendation's
  Phase 2 never retrains).
- `bm-v34` [9]: BinModem retrains and we answer; we retrain and BinModem follows;
  our direction degrades to 48 dB and we retrain on our own and come back lower.
  Each in both roles, with text exact both ways after. `v34-retrain-check` holds
  the watcher alone and the same calls SynthLink against SynthLink, and `bm-whole`
  holds V.42 through one. The slicer-error figures above are per dimension: a line
  at the rate's own bound (σ² 0.25 over both) reads about 0.125.

### Rate renegotiation (§11.6)

S for 128T, S̄ for 16T, TRN, MP, MP′, E and B1 from data mode: Phase 4 again,
without Phase 2, PP or a silence, in the 4-point form whatever J asked.
- **Beginning one** (`renegotiate(maxBps)`, or on its own, below): Phase 4's tail
  is taken up INSIDE the data burst. The carrier and the symbol clock carry on,
  because the far end's data receiver is what has to find S. A burst begun
  afresh moved both, and BinModem decoded our S as data.
- **Answering one**: the far end's S found inside data mode, as a two-symbol
  alternation over 24 symbols (`_sInData`), which scrambled data cannot hold. By
  then most of S's 128 symbols are gone, so the receiver rewinds 56 symbols in the
  buffer it keeps and takes them as a new burst's, from the equaliser it has. Our
  own S follows the far end's S-to-S̄ (§11.6.1.2.2), or comes 300 ms after S if no
  S̄ was read (`RN_S_ANSWER`, libv90modem's). A lost S̄ once left the initiator to
  time out into a retrain. Without S̄ the far end's reflection is unknown, so MP is
  decoded both ways and the one with a good CRC is taken.
- **Received data is held 56 symbols** (about 16 ms at 3429 baud) before the
  UART. That is how late S is found, and what was decoded of it is dropped.
- **The rate**: each end's MP offers what its data-mode error allows, capped by
  `maxBps` for the one that begins. A responder whose own error is already past
  its rate's bound takes the step down's margin, below, as if it had begun.
- **On its own**: a line worsened past the rate's bound (the slow error above
  0.16 per dimension, against the 0.125 a rate is chosen at) for a second is
  renegotiated down (`_stepDown`), to a rung with 3 dB to spare (`RX_DOWN_MARGIN`,
  libv90modem's), at least one rung; at the lowest rung, a retrain. Stepping to the
  rung that just fitted left a line that wandered 2 dB over its bound, or stepping
  again at 3 dB. Past 0.29 it is a full retrain instead.
- **Falling forward**: below the configured rate, and only where this end's own
  receiver stepped it down, a data-mode error that has left room for a higher
  rung for 5 s (its error at most 0.7 of that rung's bound) is renegotiated up,
  no sooner than 10 s after the last change. A step up the far end's MP held back
  doubles the wait before the next. Under noise that stays, the rate stays.
- §11.6.2: a renegotiation not back in data by 6 s is a retrain.
- `bm-v34` [10]: BinModem renegotiates and we follow; we renegotiate and it
  follows; our line worsens to 55 dB and we step down in place; it worsens for
  five seconds and we step down, then back up to 33 600. Each in both roles, in about 400 ms, with text exact both ways after. `v34-retrain-check`
  runs either end beginning, SynthLink against SynthLink, a lost S̄, a line that
  worsens 3 dB after a step down, and the lowest rung, each with a control.

### Rates, the ladder, and 33600 frame switching (§8.2 / §9.3.1)

**The ladder.** Every rate is derived from the rules printed beside Tables 7–10,
not read from the tables, by `V34Mapper.framingFor`:
- N = R·0.28/J, b = ⌈N/P⌉, r = N − (b−1)P;
- SWP is the counter (add r at each of P frames, mark the frame at P, first frame
  most significant);
- K = b − 12 − 8q, with q the least that brings K under 32;
- M = ⌈2^(K/8)⌉.

The ladder is every rate V.34 has at the three symbol rates run here: 2400 →
2400–21 600; 3200 → 4800–31 200; 3429 → 4800–33 600, 34 rates in all. A frame of 12
bits or fewer (2400/2400, 4800/3200, 4800/3429) has no shell mapper: K = 0, q = 0,
one ring, and §9.3.2's parse, where 12, 11 and 9 bits carry I3 in the first 4, 3
and 1 of the 4D symbols and 8 in none (BinModem's frame.rs and data.rs agree).
Where a row was TRANSCRIBED from the printed Table 10 (`T10_MIN`, 14 400 up at 2400
baud and 19 200 up otherwise), the rule is held against it, so a wrong rule fails
at load. Below those, the check is BinModem: our encoder is point-for-point
identical to its at all 34 rates, both scramblers (`v34-encoder-vector-check`, 68
cases), and every rate connects against it, both roles.

| Rate | S (baud) | b | K | M | q | L | SWP | switching |
|---|---|---|---|---|---|---|---|---|
| 19200 | 2400 | 64 | 28 | 12 | 3 | 384 | FFFF | no |
| 28800 | 3200 | 72 | 28 | 12 | 4 | 768 | FFFF | no |
| 31200 | 3200 | 78 | 26 | 10 | 5 | 1280 | FFFF | no |
| 24000 | 3429 | 56 | 28 | 12 | 2 | 192 | FFFF | no |
| 26400 | 3429 | 62 | 26 | 10 | 3 | 320 | 2D6B | yes |
| 28800 | 3429 | 68 | 24 | 8 | 4 | 512 | 0421 | yes |
| 31200 | 3429 | 73 | 29 | 13 | 4 | 832 | 3DEF | yes |
| 33600 | 3429 | 79 | 27 | 11 | 5 | 1408 | 14A5 | **yes** |

(A selection; the full ladder is in `V34Mapper`.) The constant-b check is §8.2's
own, bP = N, because b·3429/8 is not the bit rate: 3429 is 24000/7 rounded.

**Mean energy is computed, not measured** (`meanEnergy`). The K shell bits are
uniform over [0, 2^K) in a high frame and [0, 2^(K−1)) in a low one, so a
stratified pass gives every ring's frequency; within a ring the labels are
uniform; and r of P frames are high. It agrees with BinModem's analytic figure to
1·10⁻⁴ at every rate. Under §10.1.3's NOTE this is what ties training power to the
data lattice, so a RECEIVER needs it for the rate it receives.

**The rate is per call and per direction.**
- The symbol-rate front end stays module-level: filters, carrier, Phase 3/4 gains.
- Each instance carries its data-rate configuration (`dataCfg`): coders, framing,
  labels, the transmit scale that keeps data at training power, and the receive
  normalisation. It also captures its line gains at construction, because a later
  construction re-sets the module globals under a running call.
- **The receiver chooses.** Its equaliser trains EQ_COARSE symbols at a coarse
  step, then at a fine one, and ε = err²/|point|² is measured in the fine stage.
  At the coarse step a clean link's error is the equaliser's own adaptation noise
  (BinModem's V.34: 3·10⁻⁴ coarse, 5·10⁻⁵ fine), while a noise floor does not
  move.
- In lattice units the noise is σ² = ε·meanE(rate). The MP offers the fastest
  rate with σ per dimension at most a quarter of the half-step (z ≥ 4, σ² ≤ 2/16),
  latched at the first MP.
- Our MP's capability mask is every ladder rate up to the configured one. Its
  field for the direction we receive is what the receiver measured; the one we
  transmit is the configured ceiling (a rate asked for with `renegotiate(bps)`
  caps both). Bit 50 is set, as BinModem's and d-modem's are.
- **Each direction is negotiated on its own** (`_negotiated`, after BinModem's
  `negotiate()`): the fastest rate both masks enable within both MPs' maxima for
  that direction, or, if either MP clears bit 50, the fastest within all four
  maxima for both. A noisy receive path then costs only the direction it carries.
  With no rate both enable inside the limits, the slowest both enable. `bps` is
  the slower of the two (`txBps`, `rxBps` give each). V.90's upstream instance
  keeps a single rate, the digital modem's MP's. A call modem whose MP goes out
  before enough fine training offers the configured rate, as before.
- **A start-up that fails steps down a symbol rate.** One that trained through to
  Phase 4 and did not come up, whichever end began the retrain, or whose Phase 3
  drew no J (§11.3.2.1.1's bound), leaves that symbol
  rate out of INFO0 and INFO1 next time; the answer modem's §11.3.2.2 bounds leave
  it out of the INFO1a that follows INFOMARKSa (`_symCeil`, `symbolRateFallbacks`). V.90's
  upstream instance does not: its rate is the digital modem's.
- **The symbol rate is per call too, from INFO1.** Each front end (SPS, carrier
  table, RRC banks, rolloff, span, line gains) is built once per rate and kept.
  An instance installs its own at every public entry, and again after every
  emit, since a listener can build another call. JavaScript runs one method at a
  time, so the module bindings act per call. `_p2Settle` swaps to INFO1's choice
  before Phase 3, at the fastest ladder rate there within the ceiling, and resets
  the receive buffer, whose baseband was mixed with the old carrier.
- **The configured key is a ceiling in both halves.** INFO0's 3429 bit, INFO1c's
  per-rate maxima (Table 15's 0 = "cannot be used") and our INFO1a choice offer
  nothing above it.
- **Two bugs this exposed, both invisible at 3429.**
  - Our INFO1a said `highCarrier: 0`, the low carrier at 3200 (1829 Hz), while
    our front end demodulates the high one (1920 Hz). At 3429 Table 2's two
    carriers are the same.
  - The S hunt retried a rejected onset for ever, so a buffer opening on the far
    end's start-up transient never acquired. It now steps past the candidate, as
    V.32's does.
- **Against BinModem, all three symbol rates in both roles carry text exactly**
  (`bm-v34` §4). A 3200 call stays exact while a 3429 instance is built and
  stepped mid-call.
- **2400's matched filter spans 24 symbols, as 3200's does.** At 10, the
  truncated filter left 2400's receiver at ε ≈ 1·10⁻³ against BinModem, ten times
  the other rates. Its rate rule correctly read that as two rungs of noise: the
  answer role ran 16 800. A longer equaliser made it worse (1.6·10⁻³), which is
  what pointed at the filter rather than the channel. At 24 it measures 1.2·10⁻⁴
  and runs 19 200 in both roles.

**31200/3200** is fully spec-correct: the same 3200 front-end as 28800, constant
`b`, just a larger 1280-point constellation.

**33600/3429 frame switching** is genuine §8.2: the switching pattern selects,
per mapping frame, whether it carries `b`=79 or `b−1`=78 data bits. A low frame
draws K−1 real shell bits and **inserts a forced 0 as the high-order
shell-mapper bit** (§9.3.1), so the shell mapper always sees K bits and the I/Q
parser is identical either way. Both ends drive the pattern from a **frame
counter that is 0 at B1's first mapping frame** (§8), and on the drift-free clock
the high/low parity stays in lockstep. The differential/trellis
state advances per 4D symbol regardless of parity. The **timing search on S
runs at SPS/64**, not SPS/16: the sharp 3429 eye tips the slicer at a ~0.07-sample
timing error, which the coarser grid could not resolve (≈99 % symbol errors → 0).
That is a finer one-time search, not timing tracking, and leaves 2400/3200
unaffected.

**SWP indexing is spec-correct** (it was not, before Tables 7/8 were transcribed).
§8.2: *"SWP is represented by 12- to 16-bit binary numbers where 0 and 1 represent
low and high frames... The left-most bit corresponds to the first mapping frame in
a data frame. The right-most bit is always 1."* So the pattern is **P bits wide
and indexed MSB-first**, where P comes from Table 7 — not 16 bits LSB-first, which
is what this code did. For 3429, P = 15 and SWP = 0x14A5 is `001010010100101`.
Table 7 framing: a superframe is 280 ms holding J data frames of P mapping frames
— 2400 → J 7/P 12, 2743 → 8/12, 2800 → 7/14, 3000 → 7/15, 3200 → 7/16, 3429 →
8/15.

**The configs self-validate against §8.2.** `makeConfig` computes `N = R·0.28/J`
and `r = N − (b−1)P` and **throws** unless the SWP's one-count equals r and its
right-most bit is 1: 33600/3429 → N 1176, P 15, b 79, r 6, long-run average b =
78.4. **Against BinModem** every 3429 rung from 19 200 to 33 600 connects with
text exact both ways, in both roles (`bm-v34` §3).

### Against a real modem (§0.1)

- **Phase 3's and Phase 4's TRN are 2 s** (`TRN_S`), the Conexant's own and
  d-modem's; §11.3's 512T floor was not trained on. A renegotiation and V.90's
  analogue lead keep the short one.
- **Every rate in the MP, and asymmetric rates.** The capability mask is every
  ladder rate up to the configured one (it had nothing under 19 200, so a far end
  that rated us at 4800 had nothing to choose), and bit 50 is set: each direction
  is negotiated on its own (`_mpBits`, `_negotiated`). The headline rate is the
  slower direction. V.90's upstream instance runs the digital modem's one rate.
- **Pre-emphasis.** This transmitter applies the filter the far end asks for in
  INFO1c/INFO1a (§5.4, Tables 3 and 4; `emphasisFilter`, after BinModem's
  `qam.rs`); ours asks for none (index 0). INFO1a names the LOW carrier at 3429,
  which the Conexant accepts where it reported the high one as unknown. Sending
  flat, and naming the high carrier, changed nothing at 3429 (diagnostics, removed).
- **The symbol-rate fallback.** A start-up that reached Phase 4 at a symbol rate
  and still did not come up retrains a symbol rate lower (`_beginRetrain`,
  `symbolRateFallbacks`), as a modem does: INFO0 and INFO1 stop offering it. It is
  what turns a failed 3429 into 31 200 at 3200. A Phase 3 that drew no J counts
  too (m50): a CX93010 sent none at 3429 twice, START_RETRAINS was spent, and the
  third try at 3429 stalled in Phase 4 until it hung up. The answer modem's own
  Phase 3 bounds step down as well, in the INFO1a that follows INFOMARKSa (m55): a
  CX93010 calling missed our J at 3429 and at 3200, and never sent S. A retrain from DATA steps down too when our transmit ran under
  3/4 of our receive: a Conexant through an ATA with a jitter buffer read us at
  3429 as 16 800 or 21 600, renegotiated to 4800 and hung up (three of eight such
  calls). The cost is a lower symbol rate after a retrain on a line genuinely worse
  toward the far end. `v34-retrain-check` holds all three: Phase 4 or Phase 3 lost
in either direction, with a control that does not count the Phase 3 failure and
stays at 3429; and the data case, with a symmetric control.
- **Delay sensitivity at 3429**: §0.1.
- **Still different from d-modem**: it sends MP Type 1 (precoder coefficients for
  the far transmitter), asks pre-emphasis 6, max data rate 9 and power reduction
  1 in INFO1a and offers 2743/2800/3000, adapts its Phase 4 TRN, and its 16-point
  TRN is 1.1 dB above its S (ours and BinModem's are level, as §10.1.3's NOTE asks).
  Our 3429 rolloff is 0.14, BinModem's 0.1.

### Notes

- The 2.5-SPS receiver needed only a **wider matched-filter span (24)** at the low
  roll-off required to fit 3200 baud in-band — not a timing-recovery rewrite. The
  earlier garbage was residual ISI from a too-short span tipping the slicer, not
  acquisition. 3429 extends the same approach (span 32, β 0.14).
- **The constellation self-validates**, like V.32bis's. `makeConfig` throws unless
  the four rotations of the quarter are disjoint and total L, `invRot` inverts
  them, the labels are in §9.1 order and the rings are concentric in label order;
  the generator also refuses a search box that does not contain the points it
  selected. `v34-map-check` holds the transcribed figure — every label of all 23
  rows — so a regeneration is checked against the Recommendation and not only
  against itself.
- **MP Type 1** (Table 21) is parsed when received: a real Conexant sends it, and a
  hunt for Type 0 alone never found its MP. Its coefficients set our precoder
  ("only a Type 1 sets them"). We send Type 0 (above).
- **Phase 3's segments are transmitted faithfully and measured not at all**, the
  same division V.90's DIL makes. `v34-phase3-check` holds the clauses.
- **The receiver is an exact polyphase bank, and the conformance above is what
  makes it possible.** With S the Recommendation's rational, SPS is exactly
  SPS_P/SPS_Q (7/3 at 3429, 5/2 at 3200, 10/3 at 2400) and FC/SR is exactly
  CAR_R/CAR_S (12/49, 6/25, 9/40). So the carrier is a CAR_S-entry table indexed by
  `(CAR_R·n) mod CAR_S` — no rounding, and no argument growth over a long call —
  and the matched filter is SPS_Q tap vectors built once per acquisition
  (`_symBank`/`_symAt`), because advancing the symbol index by SPS_Q advances the
  position by the *integer* SPS_P. Nothing is interpolated: the taps are the
  doubles `rrc()` returns. With the rounded 3429 the timing phase repeated only
  every 3429 symbols and no exact bank existed. TX carries the mirror of it, a
  SPS_P-phase bank. Cost: 33–35 → 8–9 ms of CPU per 500 ms of audio, originate.
- **§11.2.2's recovery ACTIONS are implemented.** Steps carry `recover` (a bound
  expiring) and `interrupt` (a signal arriving), with recovery-only steps reached
  by a `goto` and skipped by the error-free procedure. §11.2.2.1.1, .1.3, .1.4,
  .1.6 and §11.2.2.2.1, .2.2, .2.3, .2.4 all have theirs, INFOMARKS included, and
  bit 28 is read off the receiver — it is what ends a repetition. Two still only
  advance, and say so where they are written: §11.2.2.1.5 and the Tone-detected
  halves of .1.6 and .2.4, whose remedy is a §11.5 retrain, and now get one:
  the call modem's L2 bound, its INFO1a bound where no INFOMARKSa was heard, and
  tone B arriving during the answer modem's INFOMARKSa. A step holds (`stay`)
  until the scheduled retrain takes the line at the next block. A burst over the
  INFO1 exchange sets off both modems' (`v34-retrain-check`), and the call comes
  up.
- **Against BinModem** (`tools/tests/bm-v34.js`, a peer that has connected to
  real modems): in both roles, Phase 2, Phase 3 and Phase 4 complete and BinModem
  reports `Connected { transmit: 33600, receive: 33600 }`; SynthLink enters data
  mode at BinModem's B1; and **text crosses exactly in both directions at 33 600**.
  With the equaliser frozen at the identity, BinModem → SynthLink is garbage in
  both roles. Against a real modem: the subsection below and §0.1.

### Traps

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **V.34's agreed rate is the lowest of FOUR MP maxima.** Both of the peer's
  fields, not only the direction you receive: bit 50 is clear, so one rate runs
  both ways. (Written before asymmetric rates: our MP now sets bit 50 and each
  direction is negotiated on its own, `_negotiated()`; the four maxima still bound
  the pair.) It only shows when the peer offers less than you do, which a clean
  bridge never made it do. Line noise (`call({ noiseDb })`) does.
- **One phase loop, not three.** V.34's receiver has a carrier rotator, an
  equaliser and a data-mode gain. If more than one of them can turn the phase,
  the split between them is free and wanders: the equaliser takes the rotation
  in coarse training (it is the faster), or the gain does in data. The rotator
  turns the equaliser's targets back, and the gain follows the level only. Keep
  it that way.
- **V.34's timing is Mueller–Müller, not Gardner.** Gardner learnt a drift at
  0 ppm on V.34's narrow pulse. The equaliser's tap centroid is no use in data
  mode, where its step is too slow for the centroid to move. M&M on the derotated
  output against the decision works, from TRK_SETTLE trained symbols.
- **The V.34 tables are keyed on the PRINTED rate, and that is deliberate.**
  `CONFIGS`, Table 7, Table 10, `RF` and INFO1c's rate ladder all say 3429; only
  the signal generation uses 24000/7. Replacing the key with the exact value breaks
  every lookup, and the Recommendation labels its own tables the same way.
- **`_symAt(base, idx)` is the only matched-filter entry point, and it takes an
  index rather than a position on purpose.** The exact bank works because
  advancing idx by SPS_Q advances the position by the INTEGER SPS_P; a caller that
  computes `base + idx*SPS` itself and passes a float both loses that exactness and
  accumulates rounding over thousands of symbols. `_symPos` exists for the bounds
  checks that still need a position.
- **The acquisition timing search is ~21 ms in one block and was left that way.**
  Coarse-to-fine would be ~5x cheaper and is a no-go: a real link's score surface
  is noisier and less unimodal than loopback's, so it is likeliest to pick a
  different peak exactly where that matters. `_huntSbar` also assumes outright that
  the clock does not drift, which is false against hardware — that area wants
  continuous timing tracking, not a cheaper one-shot search.
- **A quarter constellation is a set of rotation representatives, and "first
  quadrant" is the wrong guess.** V.34's Figure 5 quarter is a mod-4 sublattice
  spanning all four quadrants; the quadrant assumption round-tripped perfectly for
  years because both ends agreed, and the harness *asserted* it. Neither a
  round-trip nor a bijection check can see this — only the printed figure can.
- **The INFO demodulator has no bit-timing recovery and needs FOUR sampling
  phases instead.** Its integration windows are one bit long and free-running from
  the receiver's own sample zero, while the transmitter's bits begin wherever
  §11.2's silence ends. Land half a bit out and every window straddles two bits,
  the differential decode is noise, and INFO0 never presents a frame sync with a
  passing CRC — a connect that fails outright rather than degrading. It failed
  about one run in three that way, and only under a real-time pump, because a
  synchronous loop happens to line the two up. Four interleaved phases plus the
  frame sync and the CRC pick the one that decoded. Do not "simplify" this back to
  one phase.
- **"Tone B is detected" is not "the peer's carrier is present."** During an INFO
  sequence the carrier is up and flipping, and between two repetitions of one it is
  briefly steady; a step that advances on presence alone leaves §11.2.1.2.3 on a
  few milliseconds of that, sends its reversal into a peer that is mid-recovery and
  not conditioned to count one, and the peer then sits in an UNBOUNDED wait until
  the other end's 2000 ms bound breaks it. `toneSeen()` is the predicate: present
  AND not modulated.
- **INFO's own 180° modulation will be counted as tone reversals unless something
  stops it.** `toneOn` collapses within a couple of 150 Hz windows once modulation
  starts, but "a couple" is 20 ms and a reversal confirms in 5. Raising
  `P2_REV_CONFIRM` does not work — §11.2 holds a tone only 10 ms after a real
  reversal, which is six points. The gate is flip DENSITY: one flip in sixteen
  points is a reversal, three is a carrier carrying INFO. Only reachable at all
  because §11.2.2's recovery sends INFO where the peer expects a tone.
- **A recovery must CONSUME the request that triggered it.** `info0Repeats` only
  rises; without clearing it on entry the step exits at its sequence boundary, the
  interrupt sees the same count and sends it straight back, and the two ends spend
  §11.2.1.2.3 doing 83 ms laps until the recovery cap stops them.
- **Steps are addressed by `id`, and two of them legitimately share a `name`.** The
  call modem transmits Tone B at §11.2.1.1.3 and again at §11.2.1.1.6 and both are
  "B", which is what `phase2TimedOut` should say. A `goto` that resolves by name
  lands on whichever came first — that is a cycle, and it cost a round. The build
  asserts ids are unique and an unresolved target throws rather than advancing.
- **A clause's MAXIMUM is not a value to take.** §11.2.1.1.5 and §11.2.1.2.8 bound
  the RECEPTION of L2 at 500 ms with no floor; at the full 500 the tone that ends
  the peer's L2 leaves at 660 ms and arrives after §11.2.2.2.3's 600 ms recovery
  bound has fired. 200 ms is taken instead. Where a short start-up is wanted, take
  it from a knob the Recommendation provides — but check what the peer's bounds do
  with the value.
- **Phase 2's DPSK rotation belongs in the carrier phase, not at the output.**
  Adding it at output time leaves a step of π wherever an INFO sequence ends and a
  tone begins, which the peer's reversal detector reads — correctly — as a phase
  reversal of that tone.
- **An INFO sequence must not leave its phase reference behind for the tone that
  follows it.** §11.2.1.1.2's "after receiving INFO0a, condition its receiver to
  detect Tone A" is the clause, and it is load-bearing: carried over, the tone
  disagrees with that reference half the time and is counted as a reversal that has
  not been sent. Before this was fixed the count came out right by accident, one
  spurious reversal standing in for the real first one.
- **A coherent presence window is blinded by the reversal it exists to qualify.**
  Phase 2's 150 Hz window nulls every other Phase 2 frequency exactly, which is why
  it is used — but a 180° reversal inside one averages it to nearly zero, so a tone
  is declared gone only after several consecutive quiet windows. That is required,
  not slack.
- **Phase 2 runs on ONE sample clock, and it has to.** Durations are counted in
  transmitted samples; a detection happens in the received stream. Anchoring a
  transmit duration to a receive-side index works only while the two advance in
  lockstep, which a synchronous test loop does and a real-time pump does not — it
  left a 40 ms step waiting ten seconds. `_p2Point` converts an arrival into the
  transmit clock before recording it.
- **A step list can deadlock two modems each waiting for the other's tone.**
  §11.2.1.1.5's "may then receive signal L2 for a period of time not to exceed
  500 ms" is not a safety net; it is what breaks that wait, because the peer's L2
  ends when it detects THIS modem's tone and this modem does not send it until it
  has finished receiving.
- **§11.2.2's recovery bounds are per step and are the Recommendation's own.** One
  blanket 3 s constant was too tight: under a loaded real-time pump the two ends'
  sample clocks separate, a step expired before its peer's signal arrived, and the
  procedure desynchronised into a cascade. One measured run came out 8 s long,
  which is three expiries. `phase2TimedOut` lists any that fired — empty is the
  error-free procedure, and a non-empty list is a thing to see rather than to infer
  from a slow connect. §11.2.2's ACTIONS (repeated INFO0, INFOMARKS, retrain) are
  implemented since (§7's Notes); this bullet predates them.
- **Phase 3 must never reach the data burst's acquisition.** `_process`'s preamble
  predicate is "two consecutive |dφ| > 2.0 then three < 0.6", and TRN is hundreds
  of symbols of RANDOM 90° rotations, so that pattern turns up by chance roughly
  once per thousand positions — a ~40% false lock per TRN. `rxPhase` is the guard,
  and it clears only on the silence that ends Phase 3. Any new training signal on
  a shared receiver needs the same treatment.
- **The S timing lock has two parities and they differ by a REFLECTION, not a
  rotation.** The reference is taken from S by parity and nothing says which of
  S's two points is which. A rotation would be harmless — differential decoding is
  rotation-invariant — but `label = 3 − true` negates every `In`, so Ja decodes to
  noise and no frame sync is ever found. S and S̄ stay perfectly recognisable under
  it, which is why the presence detector never noticed and only the Ja demodulator
  did. §10.1.3.7's "S̄ shall begin with the transmission of point 0 rotated by 180
  degrees" is the disambiguator: that symbol labels as 2 under an even lock and 1
  under an odd one. `_resolveP3Parity` is one comparison, and the decoder restarts
  there because everything before it was read off the wrong map.

---

## 8. V.90 — 56 000 downstream PCM + 33 600 upstream V.34

Source: `V90.js`, `V90Mapper.js` (downstream coder), `V90Phase4.js` (CP/MP
sequences). Component checks: `tools/tests/v90-{ulaw,modulus,shaper,map,phase4}-check.js`.
Protocol-unit test: `tools/tests/v90test.js`. Clean-room from **ITU-T V.90
(09/98)**.

V.90 does not modulate downstream at all: the digital modem places PCM
**codewords** directly onto a digital path and the analogue modem reads back
which codeword was sent by measuring the level. **Our transport is a PCM-sample
channel**, which is precisely that medium — so the entire DSP front-end that made
V.34 hard does not exist here. **The symbols are the samples.**

### Roles — asymmetric, and the mapping is forced

| | role here | direction | rate | carries |
|---|---|---|---|---|
| **digital modem** | `answer` (server) | downstream | 56 000 | PCM codewords |
| **analogue modem** | `originate` (browser) | upstream | 33 600 | genuine V.34 |

That is the only V.90-true mapping, and it happens to put the fast direction
where a BBS needs it. The upstream is **this repository's V.34 at its top rate,
composed unmodified and driven in one direction only** — V.90 §6 references
V.34's clauses directly, so this is not an approximation of the upstream, it *is*
the upstream. §6.1 makes 4800–28800 mandatory and 31200/33600 optional.

Note the analogue modem's V.34 instance never fires its own `ready` event: that
event means "my receiver acquired the peer", and this side only transmits V.34 —
its receiver is the downstream PCM decoder.

### The µ-law codebook is honoured, not simulated

V.90's downstream transmitter is **defined** as selecting G.711 µ-law codewords,
and that is what this code does: it emits the linear values those codewords decode
to, drawn from the Table 1 codebook. There is no quantiser in the path and nothing
is companded. What differs from a real link is narrower:

- On the PSTN the 64 kbit/s digital path **enforces** the codebook. Here nothing
  does — the restriction is self-imposed.
- A real digital modem hands 8-bit octets to the network; we ship the decoded
  16-bit linear values. Bijective, but our "network" is wider.
- Consequently we inherit none of the impairments — robbed-bit signalling,
  digital pads, the loop's own D/A — that make a real V.90 **receiver** hard.
  **That is the real simplification, and it is on the receive side.**

Transport fidelity was measured, not assumed: G.711's 14-bit scale is shifted ×4
into 16-bit linear PCM (peak 32124, 0.980 of full scale, no clipping), the minimum
µ-law step becomes 8 LSB against a Float32→Int16→Float32 round-trip error of 0,
and every legal codeword slices back exactly.

### Frame structure and the rate ladder (Table 2)

A **data frame** is six symbols (i = 0..5) carrying D = S + K bits:

```
    rate = (S + K) · 8000 / 6         D ∈ [21, 42]  ⇒  28 000 … 56 000
```

in 1333⅓ bit/s steps — 22 rates. The six-symbol frame is not arbitrary: on a T1
the robbed-bit-signalling pattern repeats every six frames, which is why V.90 lets
each interval carry its own constellation. We have no RBS, so all six are equal.

Table 2 was transcribed in full (K = 15..39) and every printed row is reproduced
by three constraints: `K ≥ 15`, `3 ≤ S ≤ 6`, `21 ≤ K + S ≤ 42`.

**56 000 has four legal (K,S) pairs** — (36,6), (37,5), (38,4), (39,3) — differing
only in how many sign bits go to spectral shaping. We default to the largest legal
Sr, **(39,3)**, so the shaper is always exercised. Any rung is selectable via
`config.modem.native.v90Rate`, with `v90Sr` optionally pinning the pair.

### Genuine, verified against the Recommendation

- **µ-law codebook (Table 1).** Magnitude `(2·(u&15) + 33)·2^(u>>4) − 33`,
  0 … 8031, checked against an independent G.711 expansion for all 128.
- **Parse (§5.4.2).** `d0..d(S−1)` → sign bits; `dS..d(D−1)` → modulus bits with
  `R0 = b0 + b1·2¹ + … + b(K−1)·2^(K−1)`, b0 the LSB.
- **Modulus encoder (§5.4.3).** `Kᵢ = Rᵢ mod Mᵢ`, `Rᵢ₊₁ = (Rᵢ − Kᵢ)/Mᵢ`, subject
  to `∏Mᵢ ≥ 2^K`. This is what makes V.90's fractional bits-per-symbol work — the
  structural cousin of the V.34 shell mapper, pure mixed-radix integer arithmetic.
  Verified over 250 000 round trips including the full K=39 range. At K=39,
  `R0 < 2³⁹ < 2⁵³`, so Number arithmetic is exact — but **bitwise operators are
  32-bit and must never be used on these values**.
- **Mapper (§5.4.4).** `Kᵢ` labels a member of `Cᵢ`, labelled **descending** by
  magnitude: label 0 is the largest PCM code.
- **Signs (§5.4.6).** Sign bit 1 = positive voltage, 0 = negative.
- **Spectral shaper, CP/MP layouts, and the Sd training signal** — below.

### The spectral shaper

Of the six sign bits, S carry data and **Sr = 6 − S are redundant** and spent on
shaping. Table 3 partitions the six sign positions into Sr shaping frames of 6/Sr
positions; position 0 of every frame is the redundant one, initialised to 0. The
shaper picks, per shaping frame, one of four sign-inversion rules constrained to a
**2-state trellis**:

| rule | action | transition |
|---|---|---|
| A | leave the signs alone | 0 → 0 |
| B | invert every sign in the frame | 0 → 1 |
| C | invert the even-numbered signs | 1 → 0 |
| D | invert the odd-numbered signs | 1 → 1 |

The choice minimises a spectral metric over the emitted linear PCM:

```
    y[n] = x[n] − b₁·x[n−1] + a₁·y[n−1]
    v[n] = y[n] − b₂·y[n−1] + a₂·v[n−1]
    w[n] = v²[n] + w[n−1]
```

with a₁, a₂, b₁, b₂ chosen by the analogue modem and carried in CP as signed
Q1.6, and lookahead depth lₐ ∈ 0..3.

**Before the rules, two differential codings (§5.4.5.2–.4).** Table 4's odd-bit
chain: each odd-numbered bit is added to the odd bit before it, the previous
shaping frame's last where this one has none. Then t_j(k) = p′_j(k) ⊕ t_(j−1)(k),
position by position against the shaping frame before. Both chains run for the
whole connection. **These were missing at both of our ends**, so a loopback
agreed, and with shaping on BinModem's decoder read our signs wrong from the second
frame on. It surfaced on a V.90 retrain, where BinModem's CPt asked for Sr 1, and
our MP was never found. `v90-encoder-vector-check` now holds V90Coder against
BinModem's encoder codeword for codeword at Sr 0 to 3 and lₐ 0 to 3, and decodes
BinModem's frames back to their source. The pre-fix coder fails 24 of 48.

**The shaper costs no data.** Undoing the second differential leaves a frame off
by two consecutive rules' difference, which the trellis keeps to nothing, all, the
even bits or the odd bits. Position 0 was sent as 0 and reads what the even bits
are off by, and the odd bits come out by the same once Table 4's chain is undone
across the frame boundary. The receiver never needs the rule (after BinModem's
`SignDecoder`). lₐ is an **encoder-side choice only**: it changes which legal
rule sequence is chosen, never how it is decoded. But it delays each frame by lₐ,
so a Phase 4 signal's last lₐ frames are still in the encoder when its bits run
out. The digital modem flushes them after Ed, before B1d starts the coding afresh,
as BinModem's does. Without the flush, an analogue modem whose CPt asks for lₐ 1
(BinModem's does) never sees Ed. Our own analogue modem asks for lₐ 0 in CPt for
that reason. Measured effect with the default b₁ = −1: **−23.2 dB** in
0–200 Hz against an unshaped control on identical data, with +4.3 dB pushed into
3–3.8 kHz. It genuinely shapes.

### Constellations and what CP decides

`Cᵢ` is a set of Ucodes given as a 128-bit mask — exactly the form CP carries. CP
sends a set of up to six constellations plus a 4-bit index per interval; with no
RBS we send one and index it six times.

The default is the **91 largest Ucodes (37..127)**, and that size is forced:
56 000 at (39,3) needs `∏Mᵢ ≥ 2³⁹`, and 90⁶ < 2³⁹ ≤ 91⁶. Dropping the finely-spaced
near-zero codes is what a real analogue modem does. **91 is specific to (39,3)** —
the same 56 000 at (36,6), with no shaping, needs only 64 levels per interval. So
the real trade is shaping against constellation size, not "56k needs 91 levels".

### Acquisition — the Sd signal does all of it

`Sd` is 64 repetitions of `{+W, +0, +W, −W, −0, −W}` followed by 8 of the
sign-inverted pattern, where W is Ucode 127. **Its first symbol is defined to be
data frame interval 0**, so locking the pattern's phase *is* frame alignment. On
the drift-free clock that is the entire receiver acquisition problem.

Two details make it robust:

1. **Polarity must be matched, not ignored.** The pattern is antisymmetric under a
   three-symbol shift, so accepting either polarity pins the phase only mod 3 and
   can lock three symbols early, splitting every frame across the Sd/data
   boundary. Matching the normal polarity only pins it mod 6. This was a real bug;
   `v90test` now sweeps all twelve starting offsets.
2. **Where training ends is exact, not heuristic.** An Sd repetition carries the
   zero symbol at intervals 1 and 4, and a data frame never can — the working
   constellation starts at Ucode 37. So "the first aligned group without zeros" is
   a collision-free discriminator for the start of data.

The hunt is a single forward pass over an only-advancing cursor: rescanning the
whole buffer per chunk is quadratic and, with a one-second answer tone in front of
Sd, slow enough to look like a hang.

### Startup — Phases 1, 3 and 4

Real V.90 has four phases: (1) V.8 CM/JM, (2) INFO0/INFO1 + line probing +
ranging, (3) equalizer training + digital impairment learning, (4) CP/MP exchange
+ TRN2d/B1d. All four are implemented. §9.2 is §11.2/V.34 with the two modems
renamed — clause for clause, every duration and every recovery bound — and §8.2
defines every signal by reference to §10.1.2/V.34, so it runs on V.34's step
machine and `V90Phase2.js` holds only what is V.90's: Table 7 (INFO0d) and Table 10
(INFO1a when V.90 is selected). Tables 8 and 9 ARE Table 14/V.34 and Table 15/V.34,
which the Recommendation states and `v90-phase2-check` verifies. The digital modem
plays the part §11.2 gives the CALL modem and the analogue modem the answer
modem's, which is the reverse of the V.34 roles — a real V.90 call confirms the
swap on the wire (`tools/datasource/Conexant-HCF-smooth-crescendo.wav`: the
answering modem sends tone B at 1200 Hz, the calling modem tone A at 2400 with the
1800 guard). Every phase's signals are now the Recommendation's, Phase 4 included.

**INFO1a may ask for V.34 (§9.2.1.1.8).** Bits 37:39 of 0–5 mean "proceed per
11.3.1.1/V.34 as a call modem". The digital modem's V.34 instance already played
the call modem's Phase 2 (INFO0d's first half is INFO0c's, INFO1d is INFO1c), so
`fallBackToCallModem` reads INFO1a as Table 16 (same frame) and carries on from
Phase 3 as a plain V.34 caller; V90 emits `fallback` and Handshake swaps the
instance in, same sample frame, V.42 relinked if it was already up. A Conexant does
this on a retrain when PCM will not hold (m26 degraded 27, internet 08: a V.34
INFO1a whose 37:39 is its call-to-answer symbol rate index, 5). `v90-retrain-check`
holds it with a V.34 answerer behind INFO0d, and a control that stays on V.90.

**A caller without PCM gets V.34 from our V.90 answerer.** V.90 is advertised
with V.34's bit set (§6.3), so our JM to a caller whose CM carries V.34 but not PCM
names V.34. `_selectProtocol` then looked only for V90 in the preference and chose
nothing. The CX93010 (the V.34-only CX93010-22Z) sends no PCM, and both V.90 rows
of its first run died after JM (m50). On the answer side the preference now expands V90 to V90
then V34. The caller side is unchanged: a V.90-only caller handed a JM of V.34
clears down on no-deal (the owner's choice; `lv-v90` §5). `v90-retrain-check`
holds a V.90 answerer against a V.34 caller, with the old selection as the control
that never connects. The sequencer also takes Handshake's per-call preference now,
not the shared config at JM time, which the next call may have rewritten.

**Phase 1 is a real V.8 exchange.** V.90 signals capability through bit **b5 of
the V.8 modn0 octet** ("PCM avail"), and §9.1.1/V.90 requires two more things
alongside it: "at least one bit shall be set in the V.90 availability category"
and "a modem that indicates V.90 capability shall indicate its PSTN access type
using a bit in the PSTN access category". Both are now sent. The originate side
declares analogue availability on an analogue access and the answer side digital
availability on a digital one — not a guess, but §9.1.1's own tie-break ("the
call modem shall become the analogue modem and the answer modem shall become the
digital modem"), which is the role split this class already made. V.8 §6.3 also
requires the V.34 availability bit whenever a V.90 availability bit is set, which
is honest here because V.90's upstream *is* V.34. When V.8 has run the class
suppresses its own answer tone (`setV8Complete`), because a second tone would land
during the peer's post-CJ training and trip its energy-onset acquisition.

**Phase 3 is transmitted in full, and measured not at all.** The digital modem
plays Sd, TRN1d, Jd, J′d and DIL in §9.3.1's order — which is Sd FIRST and TRN1d
after it, the reverse of what Figure 5's left-to-right labels suggest. Signals and
their sources:

- **TRN1d (§8.4.5)** — the U_INFO codeword with signs from binary ones through
  the GPC scrambler, zeroed first; 2040T, which is §9.3.1.4's minimum and already
  a whole number of six-symbol frames.
- **Jd (Table 13)** — 72 bits: 17-one sync, start bits at 17/34/51, a rate
  capability mask at 18:33 and 35:46 (one 4000/3 ladder from 28 000 at bit 18 to
  56 000 at bit 40, split by the start bit at 34; 41:46 reserved),
  constellation selects at 47/48, lookahead at 49:50, CRC at 52:67, fill 68:71.
  Scrambled, differentially encoded, carried as the *sign* of the U_INFO
  codeword, the encoder initialized from TRN1d's final symbol.
- **J′d (§8.4.3)** — twelve zeroes, same encoding, initialized from Jd's final
  symbol.
- **DIL (§8.4.1, descriptor Table 12)** — N segments, Lc = (Hc+1)×6 symbols,
  eight REFc reference codewords, a sign pattern and a training pattern of 1–128
  bits each restarted per segment, and the N training Ucodes. This modem requests
  N = 32 with every Hc = 127: 3.07 s in one pass, inside Figure 5's ≤5 s. The
  32 Ucodes sweep four per Uchord, because a probe that visits one chord is not a
  probe, and are INTERLEAVED across chords rather than ascending, so the level
  does not climb through the DIL. Every segment shares one chord-independent
  REFc, Ucode 120: 3.6 dB of headroom, and never a training Ucode (≡ 8 mod 16
  against 2, 6, 10, 14). L_SP and L_TP are maximal-length sequences of 127 and
  125 bits from two different primitive degree-7 polynomials — coprime with the
  six-symbol data frame, so the probe walks all six intervals (the impairments
  DIL exists to find are per-interval), and coprime with EACH OTHER, so the pair
  never repeats inside a 768-symbol segment. Equal periods are the trap: 127 and
  127 from different polynomials repeat together regardless of content. Measured
  on the wire: level spread 58.1 → 4.2 dB and spectral flatness 0.037 → 0.549,
  where a real modem's Phase 3 (the Conexant capture) is 0.369 — and calibrated
  against each side's own data mode, DIL/data is 1.13 in both. U_INFO stays 111:
  §8.4.4 fixes the Sd-to-TRN1d step, so U_INFO moves the pair together and cannot
  close it, and 111 is the only value that leaves both inside the DIL's band.
  `v90-dil-level-check` asserts the character structurally.

**The analogue modem's Phase 3 is on the wire too, and §8.3 is why it was cheap.**
§8.3.2–.6 define MD, PP, S, SCR and TRN as "as defined in 10.1.3.x/V.34", so the
V.34 class's own Phase 3 segments serve directly — with the roles swapped, because
§9.3.2.1 gives the ANALOGUE modem the leading part that V.34 §11.3.1.2.1 gives the
answer modem (`setPhase3Lead`). Ja (§8.3.1) is the DIL descriptor's bits through
10.1.3.3/V.34's modulation, repeated; SCR (§8.3.5) is binary ones through the same
chain with neither scrambler nor differential encoder reinitialised, sent while
DIL is received to hold line energy up (the NOTE under §8.3.1). The placement is
§9.3.2.7 to §9.3.2.10: S until J′d, S̄ for 16T, SCR through DIL, then S for 128T
and S̄ for 16T to terminate it.

**Both ends now stop on signals rather than on shared constants.** §9.3.1.5
repeats Jd until it detects the analogue modem's §9.3.2.7 S; §9.3.1.6 ends DIL on
§9.3.2.10's S-to-S̄ transition, which is the THIRD the analogue modem sends and is
what the NOTE under §9.3.1.6 warns about counting. Going the other way, the
analogue modem detects the Sd-to-S̄d polarity flip inside Sd, hunts Jd's 17-one
frame sync, detects J′d's twelve zeroes, and locates the end of DIL by predicting
the probe it wrote the descriptor for. Nothing in Phase 3 is counted any more.

**U_INFO is Table 10/V.90 bits 25:31**, bounded greater than 66 there and at most
111 by §8.4.4 needing 16 + U_INFO to be a Ucode. The analogue modem chooses it —
Table 10 is its sequence — and sends it in INFO1a; the digital modem reads it and
derives §8.4.4's W from it, refusing a value outside the clause's range. 111 is
the choice, and 16 + 111 = 127 is the value Sd's W was hardcoded to before, so Sd
is unchanged while both ends now carry the number rather than share it.

`v90-phase3-check` asserts Tables 12 and 13 the way `v90-phase4-check` asserts 14
and 16 — literal positions before any round-trip. Table 12 gets extra scrutiny
because its layout is variable: every field after SP and TP moves with
α = ⌈L_SP/16⌉×17 and β = α + ⌈L_TP/16⌉×17, so it is checked at three pattern
lengths including the clause's maximum.

**Phase 4 is functionally load-bearing, not decorative.** CP genuinely determines
the downstream: the digital modem cannot encode a data frame until it arrives.

§9.4.1, the digital modem: **Ri** (≥192T, ending on a data frame boundary) until a
CPt is read → **R̄i** for exactly 24T → **TRN2d** (≥2040T) → **MP** until CP arrives
→ **MP′** until CP′ → a single **Ed** (§9.4.1.5) → **B1d**, 48 data frames of
scrambled ones, which is what arms the far end's UART → data. §9.4.2, the analogue
modem, on the upstream V.34's own Phase 4 stages: **CPt** until the R-to-R̄i
transition → optional SCR (not taken) → **CP** until the digital modem's MP → **CP′**
until MP′ or Ed → §8.5.3's 20-bit **E** → **B1** (§8.5.1 is §10.1.3.1/V.34) and the
upstream's data mode, in the same transmission. Every transition is the far end's
signal. The digital modem's upstream receiver reads the analogue modem's Phases 3
and 4 as one procedure across §9.3.2.4's silence and enters data mode on its E,
which follows CP′ — so its CP′ hunt runs on past its own Phase 4 until CP′ has been
read.

**§8.6.4's NOTE is the design of the R detector**, not a footnote: "Neither R nor R̄
are differentially encoded. This imposes a requirement on the receiver to be able to
detect these sequences regardless of their polarity." R̄ inverts R at every position,
so what is tracked is the POLARITY of the period-6 pattern and the transition is a
change in it. A receiver keyed on absolute sign finds it at one polarity and misses
it at the other.

**TRN2d, MP, MP′ and Ed go through §5.4's encoder on CPt's constellation** (§8.6.5,
§8.6.3, §8.6.2) — not as a sign on one codeword — so both ends build a *training*
encoder from CPt and the analogue modem demodulates MP on training parameters
before it knows anything about data mode. Table 16's fill is "to the next multiple
of 6 symbols", which is one data frame, so the MP sequence length follows that
constellation's D. **CPt passes lₐ = 0** (Table 14 bits 49:50 are the analogue
modem's choice and §9.4.2.1 lets training differ from data): the shaper's lookahead
is a pipeline delay, and a non-zero one leaves Ed's last frames inside the encoder —
Ed being the signal that ends the phase. §8.5.1's "not greater than 3 dB" is
satisfied trivially here because CPt and CP carry the same constellation set.

**CPt's rate is coded (drn + 8)·8000/6, not CP's (drn + 20)** (Table 14, bits 20:24),
with Table 17's K from 6 to 24 (`trainingConfig`). Both ends here read +20 once, so
loopback agreed; BinModem's CPt at drn 22 (40 000, K 24) showed it. This modem's
analogue side writes CPt at data mode's S with K capped at 24.

**Sr = 0 signs are differentially coded** (§5.4.5.1: "$0 = s0 ⊕ ($5 of the previous
data frame); $i = si ⊕ $i−1"; §5.4.6, 1 is positive), starting at zero wherever
TRN2d and B1d restart the coding. Both ends here put the sign bits on the wire as
they stood, so loopback agreed and BinModem's decoder read no MP.

**The CP hunt waits for a whole candidate.** CP is one to six constellations long,
so a frame sync cannot be judged until its longest form has arrived.
`BitFrame.findSequence`'s predicate may return null ("not yet"), and the scan then
resumes at that candidate. It used to return false, which rejected every
six-constellation CP as its sync went by, 800 bits before its CRC arrived.

- **CP (Table 14)** — 292 bits for one constellation: a 17-one frame sync, then
  17-bit groups (start bit 0 plus 16 payload bits). Fields at their literal
  positions: `19` CP/CPt, `20:24` drn (rate = (drn+20)·8000/6 in CP, (drn+8)·8000/6 in CPt), `31:32` Sr, `33`
  acknowledge, `35` codec (0 = µ-law), `36:48` upstream rate capability mask,
  `49:50` lₐ, `52:67` TRN1d RMS ratio as unsigned Q3.13,
  `69:76`/`77:84`/`86:93`/`94:101` a₁/a₂/b₁/b₂ as signed Q1.6, `103:127` six
  4-bit constellation indices (with a start bit at 119 splitting intervals 3 and
  4), `128` constellations-differ, then eight 17-bit groups per constellation
  carrying the Uchord masks, then a CRC group and fill.
- **MP (Table 16), Type 0** — 90 bits: sync, `18` MP type, `24:27` drn (upstream
  rate = drn·2400, drn 2..14), `29:30` trellis select (0 = 16-state), `31`
  nonlinear encoder, `32` shaping select, `33` acknowledge, `36:49` capability
  mask, CRC, fill to a multiple of 6.

`v90-phase4-check` asserts the frame sync and every table-named start bit at its
literal position, and that the documented field positions decode what was encoded
— **not** merely that the sequence round-trips, since a self-consistent
encoder/decoder pair will happily agree on a wrong layout. It also confirms all
400 single-bit corruptions are caught by the CRC.

Ordering note: CP must be queued at construction, not on the upstream V.34's
`ready` event, because on the analogue side that event never fires. Ja no longer
shares that channel — §9.3.1.3 makes the digital modem's whole Phase 3 conditional
on having received the descriptor, and it now arrives as a Phase 3 signal, before
the byte channel exists at all. That ordering is still why MP and the coder are
set up where data begins rather than at the Sd transition: the coder does not
exist until CP builds it, and Ja arrives first. `_installPhase3Tail()` runs at the
END of V90's constructor, because it sets `_dil` and the downstream-state block
still clears it.

### Retrain (§9.5)

From data mode, either modem, begun by this end (`retrain()`) or on the far end's
tone held more than 50 ms. In V.90 the analogue modem plays tone A's part and the
digital modem tone B's (§9.2), so each watches for the other's. V.90's start-up
holds too much of the call to wind back in place, so the handshake answers the
`retrain` event with a fresh V90 that continues the call (`resumeFrom`). It enters
Phase 2 at §9.2.1.1.3 / §9.2.2.1.3 after the 70 ms silence, keeps the INFO0s, and
takes over any bytes still queued. The clocks are rebased, and V.42 is re-linked
to the new instance (`ErrorControl.relink`), suspended until `carrying` is true
again. BinModem's modem goes back to its phase 2 the same way. `bm-v90` [3] holds
both directions against BinModem's analogue modem; `v90-retrain-check` holds both
whole modems through Handshake with LAPM.

### Rate renegotiation (§9.6)

In place, from data mode, either modem, the data frames kept in step: no fresh
instance, and V.42 suspended through it (`carrying`). About 0.4 s.
- **The digital modem** (§9.6.1). Its upstream V.34 receiver watches data mode
  for the analogue modem's S (`setRenegInData`, V.34's §11.6 detector and rewind),
  and on the S-to-S̄ transition, or at once when it asks itself (`renegotiate(maxUp)`,
  which caps the upstream its MP asks for), it sends Rd for 384T and R̄d for 24T on
  a frame boundary. Rd is §8.6.4's R on the highest-power codeword of each
  interval's data constellation. TRN2d, MP until CP, MP′ until CP′, Ed, B1d and
  data follow at CP's new rate. Training runs on CPt's mapping with the data CP's
  redundancy, look-ahead and shaping, as BinModem's digital modem trains one.
- **The analogue modem** (§9.6.2). Asking (`renegotiate(maxDown)`, a rung the
  far end's Jd offers), it sends S for 128T and S̄ for 16T inside its V.34 burst and
  then CP at the new rate (`sendRenegV90`); answering, it does so on Rd's turn to
  R̄d. Its downstream receiver watches data mode for Rd (all six intervals at their
  top codeword, either polarity) and reads what follows with start-up's Phase 4
  receiver; B1d is data again.
- **No E (digital) or Ed (analogue) within 5000 ms plus two round trips** of the
  R̄d or S̄ it sent is a §9.5 retrain.
Two things this surfaced. The CP hunt, restarted, re-read the start-up's CP′
still in the upstream's buffer and ran the renegotiation on the old parameters:
the buffer is now dropped at the start, and the scan follows the upstream's new
Phase 3 receiver. And MP′ no longer goes on start-up's repetition cap before CP
has come (§9.6.1.2.3); the 5 s timeout bounds the wait instead. A CP with six
constellations is about 1000 bits, so the first, cut by the receiver's lock, costs
one repetition (~150 ms). Not done: CPs's silence and echo-canceller retrain
(Figure 10), and a policy for stepping down on its own. `bm-v90` [4] holds the
digital modem's half against BinModem's analogue modem, both directions;
`v90-reneg-check` both halves SynthLink to SynthLink with LAPM, and the timeout.

### Data path over the downstream

Bytes ride the project's async UART framing over a continuously scrambled stream.
**The scramblers go by modem type, not by role:** §5.3/V.90 gives the digital
modem GPC and §6.5/V.90 the analogue modem GPA — clause 7/V.34's two polynomials,
assigned the other way round from V.34, where the CALLER is GPC. They were swapped
in both directions (the upstream V.34 instance took V.34's role taps) until
BinModem's analogue modem could not read our Sd and we could not read its Ja; both
ends of a loopback shared the mistake. `V34.setScramblers()` now names them. Idle is mark, so the descrambled idle stream yields no start
bit and no phantom bytes while the codeword stream runs continuously. Downstream
TX level is full-amplitude PCM (RMS ≈ 0.37, peak 0.98), unlike the 0.155 RMS
(−10 dBm0) of the modulated protocols — correct, because the codewords *are* the samples.

- **The upstream symbol rate is the digital modem's to allow, not ours to assume.**
  Table 10 bits 34:36 name 3000, 3200 or 3429, and 3429 only where INFO0d bit 40
  (Table 7) allows it; the analogue modem asks for 3200 otherwise (3000 where
  INFO1d gives 3200 no rate), runs its upstream there, and applies INFO1d's
  pre-emphasis and power reduction for that rate; the digital modem receives at
  whatever INFO1a named. Ours always asked for 3429, which our own digital modem
  and BinModem's both took although BinModem's INFO0d does not allow it — a choice
  both ends shared, invisible to every round trip. Netstalgia's digital modem
  (libv90modem, which takes 3000 or 3200 only) hung up the moment its Phase 3
  began. Against BinModem our upstream is now 31 200 at 3200 rather than 33 600;
  that is its own declaration. `v90test` runs a digital modem with bit 40 clear.

- **The digital modem's Jd waits for the S that answers it.** §9.3.1.5 repeats Jd
  until the analogue modem's §9.3.2.7 S; ours counted "two S runs since Phase 3
  began", and libv90modem's analogue Phase 3 holds an S-like run before its Jd, so
  ours sent one Jd (9 ms) and moved on and it ended with no Jd. Now only an S
  confirmed after our Jd began, still running and 32 symbols long, counts.
- **V.8 "no-deal" clears down.** When the JM leaves nothing in common, Handshake
  emits `handshake-failed` (`no-deal`) rather than starting the last protocol it
  offered, which the far end has just declined: a real modem's NO CARRIER, and the
  owner's choice of typical modem behaviour. V.8 timeouts and plain ANS still fall
  back as before. `lv-v90` §5 holds it (V.90 alone against a V.34-only server).

### Deliberately out of scope (documented, not hidden)

- **Line probing and ranging are sent but not measured** (§9.2). U_INFO, the
  upstream symbol rate (since 2026-12-02; before, the analogue modem always named
  3429, see the trap below) and the MD length are negotiated, and the DIL descriptor is
  the analogue modem's own choice as §8.4.1 leaves it, but INFO1d's projected
  rates and INFO1a's frequency offset are declared from what each end can run
  rather than from anything measured.
- **DIL learning, robbed bit, digital pad and A-law are no longer out of scope.**
  The analogue modem learns the route (`V90Dil.js`; "For real-modem interop"
  below). Still not done there: slips and dropouts from a jitter buffer, and a
  codec waveform at our end.
- **No analogue-loop equalizer and no timing tracking downstream.** Symbols are
  samples. The upstream is V.34's receiver, which has both.
- **The CRC is fully transcribed, Figure 14 included.** V.34 §10.1.2.3.2, which
  V.90 defers to: generator x¹⁶+x¹²+x⁵+1, register preset to all ones, covering
  every information bit *except* the frame sync, start and fill bits, remainder
  emitted as-is — neither inverted nor reversed — bit 0 (the LSB) first. Figure 14
  gives the orientation the clause does not restate: sixteen stages numbered 15
  down to 0 with the information bit entering at stage 0 and the feedback reaching
  stages 15, 10 and 3, which is the LSB-first register and `0x8408`, the bit
  reversal of `0x1021`. It had been the MSB-first form, which no round trip could
  see because both ends compute with the same generator.
- **Power.** A real digital modem is bound by Table 15 and, in the US, by the FCC
  limit that capped real connections at **53 333 bit/s (D = 40)**. We run D = 42
  for a true 56 000 because this transport has no regulatory or hybrid constraint.
  Through the real ATA's −3 dB gains the Conexant comes up at 49 333.

### For real-modem interop

**The analogue modem learns the route** (`V90Dil.js`, ported from BinModem's
`v90/dil.rs`). What a SIP gateway hands it is the codewords the network carried,
exactly, but not necessarily the ones sent: the nearest of the network's law, a
T1's robbed bit in one octet of six, a digital pad scaling every level. So:
- **Its DIL** asks for every codeword up to a third of full scale but U_INFO, each
  in a segment of six frames: one of references at U_INFO, five of the codeword.
  The chords are walked in turn, three codewords apart inside each, so nothing
  climbs (`v90-dil-level-check`) and neighbouring segments differ.
- **It reads the DIL by position.** The signs survive every impairment, and a pad
  is a gain common to the whole probe, so the group's place is the candidate whose
  signs agree and whose gain holds steadiest over two segments. Each symbol, as sent
  and as received, goes to the analysis: per interval and codeword, the mean level
  and its spread.
- **It chooses** each interval's constellation from what arrived: levels ten
  spreads apart, a robbed bit's twin levels as one, the quietest set carrying K
  bits inside the far end's Table 15 power (INFO0d bits 33:37), the widest spacing
  that still fits, at the fastest rate Jd offers; a training set twice as widely
  spaced for CPt. The spread has a floor of two LSBs, since exact codewords read none.
- **It slices against the measured levels** from there on: Ri, TRN2d, MP, Ed, data
  and a renegotiation's Rd; and renegotiating, it chooses the new rate's sets from
  the same route.
- **Sd is matched against its own first symbol**, so a pad does not hide it.
- **The law** is the digital modem's: INFO0d bit 39 tells the analogue modem, which
  sets CP's bit 35 to match; our digital modem sends A-law's levels for the same
  Ucodes when configured to (`modem.native.v90Law: 'a'`, µ-law otherwise).
Between two SynthLinks over tools/bridge/v90net.js: 56 000 clean, with a robbed
bit and on A-law; 54 667 through a 6 dB pad and through A-law, a 3 dB pad and a
robbed bit together (`v90-route-check`). Against BinModem's DIGITAL modem
(`bm-v90` [5], bmpeer `--role answer`, a server's −12 dBm0 INFO0d) the same, and
our digital modem on an A-law network now gets 46 666 from BinModem's analogue
modem, where requantised µ-law got 36 000 (`bm-v90` [6]). Not done: slips and
dropouts from a jitter buffer, and a codec waveform in place of exact codewords
(a loop at our end, which a SIP-delivered call does not have).

**Against BinModem's analogue modem** (`tools/tests/bm-v90.js`; it has connected
to real ISP servers), through BinModem's own G.711 network model: §9.2 completes;
our upstream receiver detects its S and S̄ through µ-law at −12 dB and parses its
Ja; BinModem trains on our Sd and TRN1d and reads our Jd; our receiver (with the
V.34 equaliser) detects its §9.3.2.7 S, so J′d and DIL follow; it reads our DIL and
chooses a rate from our Jd, which now enables every rung up to ours (§9.3.1.5 — one
rung left it nothing to choose); we read its CPt and CP; it decodes our TRN2d, MP and
Ed; and **BinModem connects (`transmit 33600, receive 42666`) and receives our
downstream text exactly.**

**The upstream decodes too, at the rate our receiver measured it can take.**
Through BinModem's µ-law network the upstream has a noise floor (0.013 rms in TRN
units at any equaliser length) that leaves 33 600 at about 3σ per dimension. So
the digital modem's MP takes its upstream rate from the upstream V.34 receiver's
measurement (§9.4.1.3; see §7's rate rule), and offers every ladder rate below it.
BinModem runs what we asked for: `Connected { transmit: 26400, receive: 42666 }`,
with text exact in both directions (`bm-v90`), and 1 122 bytes upstream without an
error. It was 24 000 before the Viterbi decoder; forced to 28 800, the upstream
still errs. Our analogue modem's
upstream transmitter runs whatever rate the digital modem's MP names.

**Against a real modem** (§0.1): SynthLink as the digital modem, the Conexant as
the analogue modem, through the SPA2102: 49 333 down (21 600 up in the first
training), LAPM / V.44, echo and flood exact. It needed V.8's availability tag
corrected (§9), our own echo cancelled on the upstream, Phase 3's squelch made
relative to the burst so our echo no longer hides §9.3.2.4's silence, an answer to
a far end's retrain from Phase 3 on, and MP/MP′'s cap raised from 0.1 s to 8 s.
Not understood: one early call lost its upstream 0.3 s into data. Open: V.90
between two SynthLinks with echo on the digital end does not connect (its
canceller finds no far echo), which is why `block-budget-check` runs V.90
echo-free.

### Traps

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **The analogue modem waits for R̄ before it reads TRN2d.** A real digital modem
  (dialled through sip2sip, capture 2026-12-03_17-01-32) put one zero symbol between
  DIL and Ri. Our analogue modem took the first group that was not R as TRN2d, so
  it never looked for R̄, sent CPt for 29 s and the far end waited on CP. A group
  that is not R now counts only after R̄. `v90-phase4-signal-check` injects the zero
  and needs data; its control, the old rule, never sees R̄.
- **R and R̄ are read as libv90modem reads them.** A group is R (or R̄) when five of
  its six symbols match, not all six; R̄ counts only after two R groups; TRN2d
  starts 24T after R̄'s first group (§9.4.1.2) rather than at the first group that
  is neither. `v90-phase4-signal-check` zeroes one symbol of every R̄ group (control:
  all six required, R̄ never seen) and two of R̄'s second group. Starting TRN2d at
  the wrong group does no harm today, since only the MP hunt reads it, so that case
  has no control; it will matter if CP is ever designed from TRN2d's noise.
- **The DIL reader steps over damage in place.** A group that does not fit (a hit
  symbol, or a lost packet's silence, up to two packets) moves the reader on by a
  group, as libv90modem reads through a bad DIL symbol; two spoiled groups in a row
  end the DIL, and nothing later is read as DIL. The old reader kept its place on a
  miss, so it found the DIL again only where the repetition lined up with it again
  (up to a repetition: 0.45 s on the test's 594-group DIL, 0.16 s in the test),
  handing those groups to the R reader meanwhile.
  `v90-phase4-signal-check`: a flipped sign and a lost packet, each chosen in the
  first pass with no DIL group at the R reader; the control is the old reader.
- **The analogue modem's start-up has a deadline.** Data mode within 15 s plus five
  round trips of INFO1a (libv90modem's bound), else §9.5's start-up retrain, at
  most START_RETRAINS a call (`P34_DEADLINE`). Before it, a stalled Phase 4 sat
  until the far end hung up. `v90-retrain-check`'s "Phase 4 stalled" (the digital
  modem never reads CPt; control: no deadline, no connection in 70 s).
- **A retrain's start-up has the same deadline, and still hears the far end's tone.**
  A retrain's instance is "retraining" until it is ready, and that flag once
  switched both off, so a retrain that stalled (DIL swamped by noise) sat for ever.
  `_resumed` (set in `resumeFrom`) lets both run, on the call's START_RETRAINS.
- **Ja ends at the end of Sd even when S̄d was not read.** §9.3.2.4 ends Ja on the
  Sd-to-S̄d transition; in noise `sdMatches` misses S̄d, Ja ran over TRN1d and Jd,
  the digital modem never heard S, and both ends held Jd for ever. The first group
  past Sd, or a Jd that passes its CRC, counts as the transition.
- **The analogue modem watches its own receiver in data mode** (libv90modem's
  `line_watch`). The slicer's error against the constellation's design noise
  (closest levels / `DIL.SPACING`, not a measured noise: over SIP that is ±1 LSB):
  2× for 1 s renegotiates down on the noise read (a retrain if the level moved 3 dB
  or a step down did not help), 16× for 250 ms retrains, ¼ for 5 s after a step
  down goes back up. `v90-reneg-check`'s last three cases, each with a control.
- **V.90's calling side reports INFO0a, not INFO0c.** The analogue modem is the
  originate side but plays the ANSWER modem's part in §9.2 — the same mirror
  `setPhase2Profile` exists for, and the same mistake it prevents.
- **A DIL descriptor's SP and TP must be coprime with each other, not just with
  six.** Coprime with the six-symbol data frame is what walks the probe across
  the frame intervals; coprime with each other is what stops the pair repeating
  inside a segment and turning the probe into a tone. Equal periods are the trap:
  127 and 127 from different polynomials still measured 0.28 flatness, because
  they repeat together whatever their content.
- **Comparing raw spectral flatness between our output and a recording is the
  wrong comparison.** The recording's path shifts the measurement — the reference
  reads 0.326 in data mode where we read 0.486. Calibrate each side against its
  own data mode; the ratio is the number that means something.
- **CPt passes lₐ = 0 deliberately.** Table 14 bits 49:50 are the analogue modem's
  choice and §9.4.2.1 lets training differ from data mode. The shaper's lookahead is
  a pipeline DELAY, so a non-zero lₐ leaves the last frames of every Phase 4 signal
  inside the encoder — and the signal that ends Phase 4 is Ed, two frames long.
- **The DIL's free parameters are a settled CHOICE, not a derivation, and only
  ever a choice.** §8.4.1 states no ordering and no power constraint, so REFc, the
  Ucode order and the SP/TP lengths are ours. They are chosen so the probe is flat
  and broadband like a real one; nothing here measures a DIL, so if the real-line
  receive gap is ever closed, whether a reference belongs near the chord it trains
  or anchored away from it becomes a genuine design question and this is where to
  revisit it. Do not reach for a power constraint that is not in the
  Recommendation.
- **V.90's Phase 2 is keyed on the PART, not on the role, and it is the mirror of
  V.34's.** The DIGITAL modem plays the part §11.2 gives the CALL modem — tone B,
  INFO0d — and the analogue modem, which is the originate side, plays the answer
  modem's. Getting that backwards puts both ends on the same tone, and it is the
  same shape of mistake `setPhase3Lead` exists to prevent one phase later.
  `setPhase2Enabled(false)` is no longer called anywhere; `setPhase2Profile`
  supplies the part and the four INFO specs, and `setPhase2Only(true)` is what
  stops the digital modem's V.34 instance transmitting once §9.2 is done, because
  §9.3.1's part is PCM.
- **`phase2Active` is not `!phase2Complete`, and V90.js's receive routing depends
  on the difference.** An instance that has never generated a sample has not
  completed Phase 2 either, so routing received audio on the negation starves a
  receiver that is only ever a receiver — `v90test`'s acquisition-from-every-phase
  section is exactly that, and it went red on it.
- **Silence inside the downstream is not merely quiet — it is a sample count that
  is not a multiple of six.** Waiting for CP by emitting zeros walks the whole
  downstream off the data frame phase Sd established. The `dil` stage tests
  termination and `_enterData()` TOGETHER at a segment boundary and sends another
  segment when either fails; §8.4.1 repeats the sequence until the analogue modem
  terminates it, so probing while waiting is the procedure rather than a stall.
- **A V.90 Phase 3 gate that reads `up.p3` is counting the ANALOGUE modem's
  signals, and there are three S-to-S̄ transitions.** §9.3.2.1's at the head,
  §9.3.2.8's after J′d, §9.3.2.10's terminator. `_dilTerminated` wants the third;
  `setPhase3SbarTarget(3)` is what stops §9.3.2.4's mid-Phase-3 silence being read
  as the end of Phase 3. The NOTE under §9.3.1.6 is about exactly this counting.
- **`_p3Next`'s cursors must be cleared BEFORE advancing a stage.** Ja re-arms the
  same bit array every repetition; a stage that re-enters with the cursor still at
  the end neither emits nor terminates, which is an infinite loop inside
  `generateAudio` and looks exactly like the sandbox WS hang.
- **`_installPhase3Tail()` runs at the END of V90's constructor.** It sets `_dil`,
  and the downstream-state block still assigns `_dil = null`. Called earlier, the
  descriptor is silently wiped and the analogue modem's DIL expectation is empty —
  which presents as the far end's DIL never matching and data starting early.
- **`SD_ZERO_TOL` covers Ucodes 0–22**, whose magnitudes are all ≤ 57. That is
  fine only because the Sd discriminator is consulted before Phase 3 begins and
  never after — DIL probes exactly those codewords, and a receiver that kept
  testing would read chord-1 DIL as Sd and never find data.

---

## 9. Handshake / registry integration

### Which protocols negotiate via V.8

| Protocol | V.8 |
|---|---|
| V.21, V.22, V.22bis, V.23 | **Real V.8** — ANSam → CM → JM → CJ → 75 ms post-CJ silence |
| V.32, V.32bis, V.34, **V.90** | **Real V.8** |
| Bell 103 | Bypassed (`wantBell103`) — Table 2/V.8 has no bit for it, so the exchange could only ever no-deal; see §2 |
| V.29 | Bypassed (`wantV29`) — half-duplex ping-pong with its own audible connect script |

### A call without V.8 (`enableV8: false`)

V.8 stays the default for every protocol it has a bit for; a call can be started
without it, as a modem of the protocol's own era started one. `config.modem.native.
enableV8` is read in `Handshake.start()`, and false sends the protocol named first
in `v8ModulationModes` down the forced-protocol path: the answerer sends V.25's
initial silence, a plain 2100 Hz ANS (no 15 Hz AM, so a V.8 caller does not send
CM) and Te, then the protocol; the caller goes to the protocol at once and waits
on the line. V.32 and V.32bis go straight to the protocol in both roles instead:
with `setV8Complete(false)` the answerer sends V.25's answer sequence itself (1.8 s
of silence, then ANS for 3.3 s, then 75 ms before AC) and the caller listens for
it, so a handshake ANS ahead of it would be a second tone (the forced path for
them, `forceProtocol`, now takes the same route). That tone was 1.0 s with no
initial silence until BinModem, calling with V.8, spent its first second
off-hook and never heard it. **V.34 and V.90
keep V.8 whatever the setting says**: V.8 is their Phase 1, and nothing in either
Recommendation starts one without it. Bell 103 and V.29 have no V.8 either way.

| Protocol, V.8 off | Answerer opens with | Connect, V.8 off / on (in-process pair, approximate) |
|---|---|---|
| V.21 | 1.8 s silence, ANS 3.3 s, Te 1 s | 6.8 s / 4.0 s |
| V.22, V.22bis | 1.8 s silence, ANS 3.3 s, Te 150 ms | 8.6 / 7.0 s, 6.9 / 5.8 s |
| V.23 | 1.8 s silence, ANS 3.3 s, Te 1 s | 6.8 s / 4.0 s |
| V.32, V.32bis | its own V.25 answer sequence (§5.4) | 16.1 s / 14.6 s |

Without V.8 the answer tone runs its full length, where V.8 cuts ANSam short at
the caller's CM, so most of these start-ups are SLOWER without it: that is what
those modems sounded like. Who turns it off, and where it is shown: config/site.json's
`webSkipV8Protocols`, for browser calls only (HANDOFF.md). Both ends must agree;
a V.8 caller that meets plain ANS falls back on its own (`non-v8`), and a no-V.8
caller that meets ANSam waits it out.

**Against BinModem** (`bm-nov8`): our end without V.8, both roles. BinModem
keeps its V.8, as a modern automode modem does, and takes V.8's own way out
(8.1.1 calling, 8.2.2 answering: "no negotiation"). V.21, V.22, V.22bis, V.32 and
V.32bis connect at their top rates with text exact, V.42 on or off, and V.32 and
V.32bis also against BinModem with no V.8 at all. Four things it found:
- **A V.22/V.22bis caller now waits as long as the calling modem's timer**
  (`listenWindowMs`, 12 s), not the class's 8 s. Started at dial, it has to sit
  through the far end's whole answer sequence, and an automode answerer's 5 s of
  ANSam plus V.25's ANS puts its first USB1 at 8.5 s. Over V.8 the class starts
  after the negotiation and never waited that long.
- **A V.22/V.22bis caller drops the bytes it held from before USB1.** It already
  reset its demodulator there, the answer tone not being V.22, but kept what that
  demodulator had decoded and delivered it at data mode. ANSam's phase reversals
  frame as `U`, so the terminal opened on a line of them. Over V.8 the protocol
  only ever heard a pure ANS, which decodes to nothing.
- **V.32's AC is counted from its first symbol.** The answer modem holds AC until
  it has heard AA for 192 T, and counted that on received samples from before AC
  began. Without V.8, §5.4.1's caller sends AA during our answer tone, so the
  count was already full and AC ran 144 T, too short for BinModem's caller to find
  the reversal in.
- **A modem without V.42 shows a V.42 caller's ODP**, DC1 characters, until the
  caller's T400 runs out, the last sometimes cut short (read as the DC1's first
  bits with mark above them, `ÿ` or `ù`). That is a real modem's behaviour with
  error control off, and is left as it is. A browser call cannot meet it: both
  ends take the site's setting.

V.8's modulation-mode octets already carried every bit needed: `modn0` b6 = V.34,
b5 = "PCM avail" (**this is how V.90 signals capability**), `modn1` b0 = the
V.32/V.32bis family. A V.90 dial additionally sends the **PSTN access** and
**V.90 availability** category octets, which §9.1.1/V.90 requires alongside b5 —
see §8's startup notes. Note the tag for the V.90 availability category is Table
2/V.8's `0 1 1 0`; Table 5/V.8 prints `1 1 1 0`, which is T.66's tag, and two
categories cannot share one. → PROVENANCE.md §3.

**The off-hook gap is a real 1.00 s** before ANSam (`answerToneDelayMs`), and
ANSam starts on the sample the silence ends. Every connect figure excludes it.

**`farEndIdle` is an optional contract** for protocols that connect on Handshake's
timer rather than on a `ready` event: a getter that is `false` until the far end's
line is at its idle state (V.21: mark; V.23's caller: the forward channel's mark).
Handshake does not call the link up while it is `false`, on either the permissive or
the CD-stable path. Undefined means no opinion, which is every protocol but V.21 and
V.23's caller (§2).

**`setV8Complete(done)` is the contract.** A protocol that emits its own 2100 Hz
answer tone must suppress it when V.8 already ran — the ANSam has been heard, and
a second tone lands during the peer's post-CJ training and trips its energy-onset
acquisition. `Handshake._selectProtocol` calls it on any protocol that defines it,
passing whether the V.8 path was taken.

**CJ is read as it lands.** A caller stops repeating CM mid-sequence to send CJ,
and BinModem's stops after the sync. Our parser held that sync waiting for four
bytes, so the CJ behind it sat unread until line noise brought a fourth, 200 ms
later. By then V.34's caller had sent its INFO0c, and our answerer repeated
INFO0a for the rest of the call. That happened on a tilted line, the moment V.8's
LAPM octet shifted the timing 27 ms. A sync whose next octet is not a call
function is now dropped at once.

**CJ sent and missed, as §8 has them.** Our caller used to start CJ on a fresh
modulator, cutting the CM octet in flight and the carrier's phase with it. §8.2
says it "shall complete the current octet and associated start and stop bits and
then signal CJ shall be transmitted", and now it does, on the same carrier. Under
the 2-wire echo the answerer still loses CJ's almost all-space octets at 25 dB of
loss, so it also takes §8's alternative, "the absence of CM for a suitably long
period of time": 200 ms with no CM octet in JM_ON (CM is continuous, one every
33 ms). That counts only from a CM octet that arrived once two of our JMs were out
(`_cjPossible`). §8's caller sends CJ after two identical JMs, so a gap that began
sooner is the line. A CX93010's CM lost one whole CM where our JM's echo began
(200–240 ms against 80 ms at most in 111 other calls), and the old rule stopped JM
after one. The modem never got two, called on, and we waited in Phase 2 until NO
CARRIER (m55, m57). And "a minimum of 2 identical" CMs or JMs is now any two received, not
two in a row, so one corrupted on the line between two good ones does not start
the count again. These showed up when the LAPM octet lengthened CM and JM by one
byte, and V.22 at 25 dB under the echo stopped connecting.

**Identical means identical in LAPM too.** §7.4's comparison used the bytes up to
modn2, and the LAPM octet follows modn2 in a JM with three modulation octets, so a
copy that lost it on the line matched one that had it. At 30 dB under the echo
our caller took LAPM as unsaid while BinModem, told it, skipped V.42 detection.
The compared bytes now carry the LAPM octet wherever the parser read it.

**`setLeadSilence(ms)` takes the line at CJ.** §11.2.1/V.34 has each modem listen
for the far INFO0 "during the 75 ± 5 ms silent period ending Phase 1", so a
protocol whose factory carries `leadSilence` (V.34) is handed the line when the
sequencer agrees (`agreed`, at CJ). It transmits V.8's silence itself, ahead of
its own, and its receiver is on throughout. The transmit timing is unchanged:
INFO0 still goes out 150 ms after CJ. One protocol takes both clocks at one
instant, so the echo canceller's pairing is unaffected. Every other protocol is
still handed the line after the silence (`result`).

Note V.8 has a single bit for the **V.32/V.32bis family**, exactly as it has one
for V.22/V.22bis. Both ends resolve which of the two from their own preference
list, so they agree. That is how V.8 works, not a shortcut.

### To add or wire a protocol (`Handshake.js`)

1. `require('./protocols/<Name>')`, add to the `PROTOCOLS` map.
2. Decide V.8 or bypass. **Prefer V.8** — it is the authentic path and is proven
   for both self-training and PCM protocols. Map the name in
   `V8.selectProtocol`, advertise its bit in `V8Sequencer._buildModes`, and add a
   `setV8Complete()` if the class emits its own answer tone.
3. Add the name to the event-driven `ready` branch.
4. Add the name to `server.js` `PROTOS` (whitelist — otherwise it silently falls
   back to V.21), the `<select id="protocol">` in `public/index.html`, and
   `MS_COMMANDS` in `public/main.js`.
5. `npm run build`, run the browser-path safety check, test.

`ready`/`connected` for the self-training protocols means "acquired the peer's
carrier" — event-driven, no wall-clock CD gate. For V.90 the digital modem is
ready only once CP has arrived **and** the upstream carries data.

### Traps (handshake, status line and flow control)

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **A protocol's `data` event is not payload until the handshake says so.** A
  demodulator frames 0xFF out of a carrier coming up — start bit, then eight
  marks — and `Handshake` used to forward that straight to the terminal. Gated on
  `HS_STATE.DATA` now. Anything that widens the window between a carrier
  appearing and data mode re-opens this, which is exactly what Bell 103's pacing
  did.
- **The status line's `describe()` is a POLL, not a hook, and must stay one.**
  Phase 2's timing is load-sensitive; a poll reads state after `generateAudio`
  has returned and cannot lengthen the path that builds a signal. It costs 20 ms
  of resolution, which is below anything the labels show.
- **`data` mode is the HANDSHAKE's answer, never a protocol's.** V.34's QAM burst
  is live through the gaps in Phase 3's signal-gated tail, so deciding it from
  `txMode` put a "data" between Ja and the S-hold on V.90.
- **A V.8 category constant that has never been on a wire is not covered by the
  hardware validation.** `V8_TAG_PCM_AVAIL` read `0 0 1 1` in this repo and in
  synthmodem, and is `0 1 1 0` — Table 2/V.8's row taken one column early, with
  the start bit counted as b0. PSTN access escaped the same slip because its row
  begins `0 | 1`. Both constants were declared and referenced nowhere, so
  synthmodem's real-hardware interop says nothing about them; what it validates
  is the call-function octet, modn0/1/2 and the decoder, none of which moved. The
  two categories a V.90 dial sends have since met real hardware: V.90 negotiates
  as V.90 with a real Conexant (§0.1) once the availability tag was corrected.
- **A transmit queue with no backpressure is bounded by V8, and the bound is a
  crash.** Not by memory: a fast-elements array refuses to grow past 112,813,858
  entries with `RangeError: Invalid array length`, and `FskModulator._bits` holds
  one element per BIT. Anything that feeds the DSP from a socket needs
  `modemFlow()` after it, or the queue is again the only record of the difference
  between a board and a carrier.
- **`txPending` is PAYLOAD BYTES, and each class divides by its own framing.**
  Ten bits to the byte for the FSK trio, **eleven** for V.22 and V.22bis (two
  stop bits), one for the `txByteQ` protocols. The transport compares one number
  against one threshold and must not learn which divisor applies; a class that
  reports bits is 10x deep and pauses nothing.
- **V.90's `txPending` follows `write()`'s role split, not `txByteQ`.** The
  analogue modem holds nothing locally — it hands bytes to its V.34 instance — so
  reading `txByteQ` for both roles reports the upstream, which is the slow half,
  as permanently empty. Same mirror as `setPhase2Profile` and `setPhase3Lead`.
- **The modem path is deliberately not rate-limited, and that is still true.** A
  carrier paces itself; what it lacked was backpressure. Do not reach for the
  bypass pacer here — 128 kbps is 426x Bell 103, so it caps nothing that matters,
  and a pacer at the carrier rate has to be exactly right forever against three
  different framings. Depth measured beats rate predicted.
- **`modemFlow()` must run on the DRAIN as well as the fill.** It is called after
  every `dsp.write()` and on every `audioOut` block. Drop the second and a paused
  board is never resumed, which is a call that goes silent and stays silent.

---

## 10. Rate / capability summary

| Protocol | Rates | Modulation | Duplex | Carrier | Against BinModem | Real modem (§0.1) |
|---|---|---|---|---|---|---|
| V.21 / Bell 103 | 300 | FSK | split-band | — | both roles, whole calls (`bm-fsk`) | V.21 with/without V.8; Bell 103 |
| V.22 | 1200 | DPSK | split-band | — | both roles, V.8 and not (`bm-v22`, `bm-nov8`) | 1200, LAPM / V.44 |
| V.22bis | 2400 | 16-QAM | split-band | — | both roles, V.8 and not | 2400, LAPM / V.44 |
| V.23 | 1200/75 | FSK | split-speed | — | BinModem has none | 1200/75, with/without V.8 |
| V.29 | 9600 | 16-QAM | half-duplex ping-pong | 1700 Hz | not tested | not tested; not in the menu |
| V.32 | 4800/9600 | 16-QAM or trellis 32-QAM | full-duplex | 1800 Hz | both roles, every mode, ±100 ppm, 2-wire, dispersion, retrain (`bm-v32`) | 9600, LAPM / V.44 |
| V.32bis | 4800–14400 | trellis QAM (4800 uncoded) | full-duplex | 1800 Hz | both roles, every rate, as V.32 | 14 400, LAPM / V.44 |
| V.34 | 2400–33600 | shell-mapped trellis QAM | full-duplex | 1600–1959 Hz by symbol rate | both roles, every rate at all three symbol rates, ±100 ppm, dispersion, retrain, renegotiation (`bm-v34`) | 31 200 (tx 33 600), LAPM / V.44 |
| **V.90** | **≤56000 down / ≤33600 up** | **PCM codeword selection down, V.34 up** | **asymmetric** | **none (symbols are samples)** | both ways through BinModem's µ-law network, route learning, retrain, renegotiation (`bm-v90`) | 49 333 down, LAPM / V.44 |

What is still open per protocol is HANDOFF.md's forward list, not this table.

---

## 11. Backporting to synthmodem

Shipped code stays pure JavaScript so each protocol can be backported to
synthmodem's native backend and ported onward to other languages. The items this
section once listed for a real line (adaptive equaliser, continuous timing
recovery, echo canceller and its AC/CA segments, Viterbi, V.8) are all done for
V.32, V.32bis and V.34, and V.90's analogue modem learns the route; what remains is
in HANDOFF.md. synthmodem's SIP layer is what `tools/sip/` copied, so the modem has
in effect already run on synthmodem's transport. Comparing against D-Modem, which
lives only in synthmodem (AGPL, nothing of it enters this repo), stays deferred.

---

## 12. File transfer — XMODEM / YMODEM / YMODEM-G / ZMODEM

**Not modem protocols.** Everything above is a carrier; these ride on top of one
as payload, and they run in the browser (`public/xfer.js`) rather than in the
DSP or the server. The engines see bytes in and bytes out and never learn which
transport is under them, so the same code serves a 300 bps Bell 103 call and
telnet bypass.

| Protocol | Blocks | Integrity | Filename | Exact length | Recovers |
|---|---|---|---|---|---|
| XMODEM | 128 | checksum or CRC-16 | no | no | yes |
| XMODEM-1K | 128 / 1024 | CRC-16 | no | no | yes |
| YMODEM | 128 / 1024 | CRC-16 | yes | yes | yes |
| YMODEM-G | 128 / 1024 | CRC-16 | yes | yes | **no** |
| ZMODEM | ≤1024 subpackets | CRC-16 or CRC-32 | yes | yes | yes |

**What is genuine.** All of it, and verified against the reference
implementations rather than against ourselves: `xfertest` drives every engine
against `lrzsz`'s `sz` and `rz` in both directions. The CRCs are pinned to their
published check values, and the block framing and ZDLE escape set are asserted
at literal bytes before anything round-trips — a receiver inverts whatever a
transmitter does, so only the printed definition can fail a wrong constant.

**What is not implemented.** ZMODEM compression (never widely used) and
ZCOMMAND, which is a remote shell and is not something a terminal should offer a
board. Crash recovery is honoured where the peer asks for a position (ZRPOS) but
is not initiated.

**The YMODEM-G gap, which is real.** G removes the per-block acknowledgement, so
there is nothing to retry with and any error ends the transfer. It was designed
for a modem doing error correction underneath — V.42/LAPM or MNP. **This modem
now does V.42 (§13) on V.22, V.22bis, V.32, V.32bis, V.34 and V.90**, and there
G is as safe as it was meant to be. It does none on V.21, Bell 103, V.23 or V.29,
and there the rest of this paragraph applies. Over `link:'direct'` that does not matter: the
path is TCP end to end and cannot corrupt. Over a carrier it will usually work
and then fail completely the first time anything jitters the audio, because a
late or dropped frame gives the demodulator a discontinuity and a burst of bit
errors. It is offered anyway, with the caveat beside the choice rather than a
disabled control. See `public/rxjitter.js` on why that jitter exists at all.

**The IAC gap this closed.** A binary block is full of `0xFF`, which is telnet's
IAC. The inbound path had always unescaped a doubled one; the outbound payload
path never escaped, so anything the user sent containing `0xFF` reached the
board as a command. `lib/telnet.js`'s `escapeIAC()` is the mirror, applied at
`server.js`'s `toBBSPayload()` and never to `filter.onSend`, whose IACs are
meant to be read as commands.

### Traps

Moved here from HANDOFF.md's watch-outs. Each cost a round to find.

- **A real board's YMODEM-G is not lrzsz's.** First data block numbered 2, no ACK
  on block 0, no ACK on the batch's empty block 0 — all three are in the
  fixtures. lrzsz passing is not evidence against any of them; replay a capture.
- **The first-data-block rule is G only, and so is taking `G` for block 0's
  ACK.** Under lock-step a stale `C` read as that ACK puts every later ACK one
  block out of step.
- **Drain an X/YMODEM tail by frame, not by `looksLikeText()`.** A text file's
  blocks pass it, which is how a failed `.ANS` download was drawn over the
  board's abort message.
- **A receiver's offer must stop on the FIRST BYTE of a block, not on a parsed
  one.** A board prints a paragraph before it sends anything and the block that
  follows can outlast the three-second re-offer interval on its own, so a
  receiver that waits for a complete block 0 puts a second `C`/`G` into a sender
  that has already started. Harmless-looking, and fatal for YMODEM-G, whose
  sender expects nothing but CAN. Entirely invisible over a pipe — lrzsz never
  showed it — so the section that covers it is driven on the clock instead.
- **YMODEM-G must ACK an EOT and never NAK it.** The NAK-then-ACK dance is for
  the protocols that acknowledge blocks. `sz` tolerates a NAK; do not read that
  as a board tolerating one.
- **Do not draw the tail of an ended transfer.** The board's remaining blocks are
  still in flight when a transfer aborts, and drawing them is what turns a failed
  download into a corrupted screen. Drained until the board goes back to TEXT, so
  its own "DOWNLOAD ABORTED" message is not swallowed with them — the test is
  deliberately loose in that direction.
- **A lock-step sender must not re-send an unacknowledged block.** `pump()` is
  called whenever the transport drains, which is far more often than once per
  block. Without the `outstanding` guard the same block goes out repeatedly, the
  receiver ACKs every copy, the sender counts every ACK as progress, and the two
  ends walk off the sequence together. It presents as a transfer that completes
  and then hangs in the batch terminator, which is nowhere near the cause.
- **A receiver must ACK a repeated block and NOT append it.** A repeat means the
  sender never saw the first ACK, so it is not an error — but a receiver that
  wrote it twice would produce a file that is too long and whose every later byte
  is displaced, and nothing downstream could catch that, because each copy
  carries a perfectly valid CRC.
- **XMODEM's CRC-16 is NOT `BitFrame.crc16`.** Ours is MSB-first with polynomial
  0x1021; BitFrame's is the reflected 0x8408 form V.34's Figure 14 draws. Both
  are called "CRC-16-CCITT" and they are different functions. Sharing one would
  have been a wrong constant that round-trips perfectly — the fifth instance of
  that failure here. `xfertest` §1 pins ours to the catalogued `0x31C3` and keeps
  the other orientation as a negative control.
- **The transfer sniffer must only ever OBSERVE.** It runs over the terminal
  stream ahead of the parser, and the moment it can consume a byte it is a source
  of characters that silently do not get drawn. Auto-start opens a receiver; it
  does not eat the bytes it matched.
- **An upload needs the client's own `modemFlow()`.** `dsp.txPending` measured
  against ten seconds of carrier, the same arithmetic as `setModemWindow()`. A
  streaming sender that ignored `ready()` grows `FskModulator._bits` until V8
  refuses the array — the production crash, in the tab this time. Do not reach
  for a rate here either; depth measured beats rate predicted, for the reason
  that entry already gives.
- **`escapeIAC()` is PAYLOAD ONLY.** `toBBS()` also carries `filter.onSend`'s
  negotiation replies, whose IACs are what make them commands; doubling those
  turns every reply into two literal payload bytes. That is why the escape lives
  in a separate `toBBSPayload()` rather than inside `toBBS()`, and why the two
  must stay separate functions.
- **HANDOFF's old "a test payload that crosses the telnet filter must avoid
  0xFF" is now only half true.** Still true DOWNSTREAM, where a board's `0xFF` is
  genuinely an IAC our filter consumes. No longer true upstream, which is why
  `directtest` can now send an all-`0xFF` block and assert it arrives. The
  `mod 251` counter in §4c could go back to `mod 256` for the upstream half; it
  has deliberately been left alone.
- **A test payload that crosses the telnet filter must avoid 0xFF.** It is an
  IAC, and the filter consuming it is correct — a counter mod 256 in `directtest`
  §4c looked like the pacer losing 319 bytes.
- **YMODEM-G over a carrier is a gamble and that is the protocol, not a bug.** Do
  not "fix" it by adding a retry: a retry is what YMODEM already is, and G exists
  precisely to remove it. If it should ever be made safe, the answer is error
  correction under it (V.42/LAPM), not a G that is not G.
- **A ZMODEM sequence sent once is still ZDLE-escaped.** A missed escape does not
  corrupt one byte, it desynchronises the frame, and the transfer dies several
  kilobytes later where the cause is invisible. `xfertest` asserts the escape set
  at literal bytes rather than through a round trip for exactly that reason.
- **`lrzsz` is GPL-2.0-only and is a SUBPROCESS, never a dependency.** Same
  arm's-length rule as linmodem. It is spawned and talked to over a pipe; nothing
  is linked and nothing was read while writing `xfer.js`. Do not vendor it, and
  do not make any suite require it — `xfertest` SKIPs its last section without it.

---

## 13. V.42 error control, V.42bis and V.44 compression

Source: `vendor/src/ec/` — `Bits.js`, `Hdlc.js`, `Frame.js`, `Lapm.js`, `Xid.js`,
`Detect.js`, `Stack.js`, `V42bisDictionary.js`, `V42bis.js`, `V44.js`,
`V44Encoder.js`, `V44Decoder.js`, **ported from BinModem's `crates/ec`** (each file
names its source; PROVENANCE.md), and `ErrorControl.js`, ours, which runs the
stack inside the modem.

**What it is.** A real modem's error control, run once the data pump is up: the
detection phase (7.2.1: the caller's ODP, DC1 with alternating parity; the
answerer's ADP, `EC`), the XID exchange (8.10: N401, k, a 32-bit FCS, single-frame
SREJ, and V.42bis's private and V.44's user-data subfields in one command),
LAPM (8.3–8.9: SABME/UA, go-back-N and SREJ recovery, timer recovery, T401 from
the line rate per Appendix IV), and then V.44 where both ends offer it, else
V.42bis, else none. The terminal is told it has connected only once that has
settled (V.250 6.5.5): Handshake's `connected` waits, and carries
`errorControl` (`LAPM`/`NONE`) and `compression` (`V.44`/`V.42bis`/null).

**Where it runs.** Over every protocol whose class takes a bit link
(`setBitLink`): V.22, V.22bis, V.32, V.32bis, V.34, V.90. While the link is set the
protocol's data-mode bits go to the stack and its transmit bits come from it,
in place of start-stop characters; the pump, the scrambler and everything
under them are untouched. V.90 too, whose two directions are two pumps: the
digital modem sends downstream PCM and hears the upstream V.34, the analogue
modem the reverse, and `V90.setBitLink` routes each half of the link to its
own. Not on V.21, Bell 103, V.23 or V.29, deliberately: they predate V.42 and
period modems ran them without it. Config:
`config.modem.native.errorControl` — `enabled` (true) and `compression`
(`both`, `v44`, `v42bis`, `none`). Handshake copies it at `start()`, so a call
keeps the setting it started with when the shared config is rewritten for the
next one; `enabled: false` also takes LAPM out of V.8's CM/JM. Browser calls set
it per protocol from config/site.json's `webSkipV42Protocols` and
`webSkipCompressionProtocols` (HANDOFF.md), and
`v8-skip-check` holds both settings over every pump.

**What the caller sees.** The status line names V.42's stages between the pump
and CONNECT — `ODP/ADP`, `XID`, `SABME/UA` (`v42-detect`, `v42-xid`,
`v42-sabme`, from `Handshake.describe()` through `ErrorControl.stage()`) — which
at V.22 is two seconds and at V.34 a blink. With `AT+ER=1` / `AT+DR=1` the
terminal gets V.250 6.5.5's and 6.5.6's reports before CONNECT, as a period modem
gave them: `+ER: LAPM` or `NONE`, `+DR: V44`, `V42B` or `NONE`. Both are off until
set, as V.250 has them, and kept in the browser's prefs.

**A far end without V.42** is found by the detection phase itself, as a real
modem finds it: the caller's T400 runs out with no ADP, the answerer's with no
ODP, or the far end's terminal is heard typing (16 characters of text back to
back). A V.22 or V.22bis answerer's T400 is 750 ms longer: the caller's data mode
begins 765 ms after it hears our SB1, a round trip after ours, and over a SIP path
its ODP came about 700 ms in. A V.32 or V.32bis call adds the §5.4 round trip
it measured (NT or MT) to T400 (`roundTripMs`); over a simulated internet the
Conexant's ODP came 933 ms in (m26 internet 21). The last XID's wait never drops
below the unmeasured second for it: a pump's round trip leaves out the far modem's
turnaround, and a Conexant answered XID 380 ms after a 163 ms one. The bit stream then carries start-stop characters, framed and deframed
in `ErrorControl.js` by ONE deframer from the detection phase's own bits onward,
so a far end that started typing at once loses nothing at the change. Called
that way, the far end's terminal sees our ODP's DC1s before our text, which is
what a real V.42 modem does to a non-V.42 one.

**An answerer that never reads a SABME falls back too.** Only the caller sends
SABME and gives up after its N400 retries; an answerer once in protocol waited for
it with no timer at all, and a V.22bis call across a lossy simulated internet sat
in `v42-sabme` for 116 s until the Conexant hung up (degraded 12, 2026-12-04).
`Stack.js` now gives the answerer N400 + 1 T401s (about 25 s at 2400 bps; 4 T401s
where detection confirmed nothing), counted only while carrying, then start-stop
and `CONNECT … NONE`, as the caller does; `ec-check` holds it with a SABME inside
the wait and a suspended wait as controls.

**T401 restarts only on an acknowledgement.** An RR or I frame whose N(R) acknowledges
nothing new left T401 running for the rest of the outstanding frames, but restarted
it. After a retrain or renegotiation the Conexant polls (RR P) about every 1.0–1.2 s;
our T401 (1.0–1.6 s) was reset each time with tens of ms left, never ran out, and a
frame lost in the retrain was resent only when the far end next sent data: 38–60 s
of nothing in m24-check's V.32bis `/reneg 14400` and V.34 `/retrain` and `/reneg
24000` calls (2026-12-05, read by replay). Ported from BinModem's lapm.rs, which
does the same. `ec-check` holds a peer polling every 0.9 T401, and that a partial
acknowledgement still restarts the timer.

**V.44's encoder never outgrows the agreed history (N8).** §7.11.4: when C4
reaches N8T the encoder ends the string in progress and reinitialises. Ported
from BinModem, the encoder checked for a full history only between strings, so a
match or extension running from just under N8 carried C4 past it (1022 → 1052
against N8 = 1024). A far decoder that keeps only N8 then decodes garbage. The
CX93010 offers N8 = 1024 (the V.92 Conexant offered 8192, more than our 6144), and
every V.44 flood against it ended in DISC (m50). `_find` and string extension now
stop at the room left in N8. `ec-check` sweeps five parameter sets, three texts and
three chunk sizes against a decoder that records its deepest history. Its control,
an encoder told twice the decoder's N8, must overrun.

**Hanging up releases the link (8.7), as ATH does.** `ModemDSP.hangup(done)`
sends DISC and calls `done` on the UA, or after 2 s of our own audio. The caller
keeps the audio flowing until then, and then stops the modem. No link, a lost
carrier or a failed handshake call `done` at once. A far DISC is answered with UA.
Once the UA's last bit is out, `carrierLost` fires with why `far end released`.
That holds over V.34 and V.90 too, which have no circuit 109 of their own. Every
hangup that is ours, not a lost line, uses it, whatever is at the far end:
- answer.js: `/bye`, telnet closed and Ctrl-C.
- dial.js.
- lib/sip: the outbound SIP board's `destroy()` and inbound's `hangup`.
- server.js `hangUp()`: the board closed, idle, the SIP time limit, and a telnet
  or SIP error.
- The page: the dial button. A second press does not wait. In a simulated call,
  the tab's answering modem releases on the server's `closed`.

ModemLeg and answer.js add a 3 s wall-clock backstop, because a network clock
stops with the far end. Before m50
nothing sent DISC, and the CX93010 gave no NO CARRIER within 20 s of `/bye` on any
call above V.22bis. `v8-skip-check` holds it over V.22bis and V.34. Its control, a
caller that just goes quiet, must end on `no carrier` instead.

**Timers are the modem's own**, counted in samples generated (`tick` from
Handshake's data-mode generate), and frozen while the pump is not carrying data
(V.42 7.10): V.32 and V.32bis report `carrying` false during a retrain, and the
stack is suspended until it is back, with its link and dictionaries intact.

**Against BinModem** (`bm-whole`, `bm-v22`, `bm-v90`, bmpeer `--v42`, which
puts BinModem's own `ec::Stack` over its pump): LAPM with V.44 in both roles on
V.22, V.22bis, V.32, V.32bis and V.34, and over V.90 with BinModem's analogue
modem; V.42bis and no compression when that is
what BinModem offers; through a V.32bis retrain; and the fallback against
BinModem's bare pump. `ec-check` holds every layer alone with BinModem's own unit
tests, including a real modem's 260-octet and 1957-octet V.42bis streams, real
XIDs from two calls, and a real Agere's ODP.

**What it buys.** On repetitive text, 2700 octets crossed SynthLink to SynthLink
in 0.10 s at V.32bis with V.44, 0.52 s with V.42bis and 1.74 s with LAPM alone,
against about 1.9 s of start-stop characters; at V.22's 1200 bit/s, 0.5 s
against about 25 s.

**V.8's LAPM indication** (Table 6's protocols octet, 0x2A, after the modulation
modes): our CM says it where the call can run V.42 over its pump (V.22, V.22bis,
V.32, V.32bis, V.34, V.90) and error control is on. Our JM says it only if the CM
did (§7.4). Where both said it, the detection phase still runs, as BinModem's and
most answerers' do (V.42 Appendix VI.2; V.8 §7.3 warns of ends that say LAPM and
want the exchange anyway). What changes is the reading of a silence:
`declaredLapm()` takes an ADP that never comes as lost on the line, not as a far
end without V.42. `v8-check` holds the octet, the parser and the §7.4 rule,
and `bm-whole` holds both ends settling it against BinModem's V.8.

**Not done.** Break (8.13), multi-frame SREJ (8.4.5.2), T402/T403.

---

## Appendix A. Reading a spec table or figure

Both routes are needed; they fail in different places.

**Tables and prose clauses — `WebFetch` the ITU PDF.** Asked normally the
retrieval *reconstructs* tables and returns confident wrong values. Forbid that
explicitly, one table per call:

> Do not summarise or reconstruct. Transcribe literally **Table N/V.xx** exactly
> as printed, preserving every cell. If you cannot read the table's cells
> directly, reply with exactly `CANNOT READ TABLE` and nothing else. Do not infer
> values from any formula.

Then cross-check against the spec's own formulas or a second edition. This has
returned Tables 2/14/16 of V.90, Tables 7/8/10/20 of V.34, and §10.1.2.3.2
verbatim. It catches real errors: Table 8's last two rows came back
column-shifted, and §8.2's arithmetic (`N = R·0.28/J`, `b = ⌈N/P⌉`,
`r = N − (b−1)P`, one-count of SWP = r) exposed it.

**Figures — the same call returns `CANNOT READ TABLE`, so use the converted
sources instead.** `tools/datasource/` holds the Recommendations converted to
HTML by `pdf2htmlEX`, which preserves the figure's text layer: point labels are
ordinary positioned text. Read the labels there and the geometry from a
screenshot of the same page, then check the two against each other. Neither half
is a transcription on its own.

**A timeline figure is not a constellation figure.** Figures 4 and 5/V.90 are
sequence diagrams whose signal names and durations are ordinary text in the
layer; they transcribe by the normal route and need no screenshot. Only figures
whose content is a *point set* refuse.

Page anchors in the converted files (`<div id="pfN">`, N in hex):

All five Recommendations are now in `tools/datasource/` as `pdf2htmlEX` output;
V.90's was added when the Phase 3 work needed §§8.3–8.4 and 9.3. **For a procedure,
prefer the prose clause to the figure**: §9.3.1 states Phase 3's order
unambiguously where Figure 5's label layer interleaves the two modems' rows and
its duration marks do not attach to a signal.

**"The figure would not transcribe" is a claim to retest, not a finding.**
Figure 14/V.34 was recorded here for three cycles as having refused retrieval, and
the CRC's register orientation was left unverified on that basis. It transcribes by
the ordinary route: the stage labels are positioned text at `pf21` and the block
boundaries are legible in the page image. The register was upside down the whole
time. Before believing a "does not transcribe" note in any document here, try it.

**A scanned Recommendation has no text layer at all.** V.32 (1988) is a page-image
scan: its tables OCR into the layer but its FIGURES carry no positioned text, so
the label route does not exist and the page image is the only source. Extract the
page's `<img>` data URI, crop, and read it — Figure 1/V.32 is legible that way, and
its labels then cross-check cell for cell against Table 3/V.32.

| Figure / clause | Source | Div | Printed p. |
|---|---|---|---|
| **Figure 1/V.32 — 16-point map; A B C D circled** | V.32 | `pf5` (image) | 3 |
| **Table 1/V.32 — differential quadrant coding** | V.32 | `pf5` | 3 |
| **Table 3/V.32 — the two 9600 mappings** | V.32 | `pf7` | 5 |
| **§5.2 S / S̄ / TRN; §5.3 rate signal; Tables 5–7** | V.32 | `pfa`, `pfd`, `pfe` | 8, 11, 12 |
| **§5.4 start-up procedure, both modems** | V.32 | `pfe`–`pf10` | 12–14 |
| **Figure 2-5/V.32bis — 4800 map; Table 2/V.32bis** | V.32bis | `pf9` (image) | 7 |
| **§5.2–§5.3 + Tables 4–6/V.32bis; §6 procedure** | V.32bis | `pfc`–`pf12` | 10–16 |
| **§10.1.2.1–.3 tones A/B, INFO modulation** | V.34 | `pf20` | 26 |
| **Tables 14/15/16 — INFO0, INFO1c, INFO1a** | V.34 | `pf22`–`pf24` | 28–30 |
| **§11.2 Phase 2 procedure; Figure 16** | V.34 | `pf2f`–`pf31` | 41–43 |
| **§11.2.2 recovery bounds, both modems** | V.34 | `pf31`–`pf32` | 43–44 |
| 2-1/V.32bis — 14400 constellation | V.32bis | `pf6` | 4 |
| 2-2/V.32bis — 12000 | V.32bis | `pf7` | 5 |
| 2-3..2-5/V.32bis — 9600/7200/4800 | V.32bis | `pf8`+ | 7–8 |
| 5/V.34 — superconstellation quarter (done) | V.34 | `pf14` | 14 |
| §10.1.2.4 L1/L2; Table 17 — probing tones | V.34 | `pf25` | 31 |
| **§10.1.3.1–.5 B1, E, J, J′, MD; Tables 18/19** | V.34 | `pf26` | 32 |
| **§10.1.3.6–.9 PP, S, TRN, MP** | V.34 | `pf27` | 33 |
| Figure 19/V.34 — Phase 3 timeline; §11.3.1 | V.34 | `pf33` | 45 |
| §11.3.1.2.3–.2.6, §11.3.2 recovery | V.34 | `pf34` | 46 |
| §8.3.1 Ja; Table 11 — INFO1a when V.34 selected | V.90 | `pf19` | 17 |
| **§8.3.2–.6 MD, PP, S, SCR, TRN (all defer to V.34)** | V.90 | `pf1c` | 20 |
| §9.3.1.5–.6, §9.3.2 analogue modem procedure | V.90 | `pf2a` | 34 |
| §8.2 Phase 2 signals; INFO DPSK modulation | V.90 | `pf14` | 12 |
| Table 10 — INFO1a; §8.2.4 line probing | V.90 | `pf18` | 16 |
| §8.3.1 Ja; Table 12 — DIL descriptor | V.90 | `pf19`–`pf1b` | 17–19 |
| §8.4.1 DIL construction | V.90 | `pf1c` | 20 |
| Table 13 — Jd; §8.4.3 J′d; §8.4.4 Sd | V.90 | `pf1d` | 21 |
| §8.4.5 TRN1d; §8.5 Phase 4 analogue | V.90 | `pf1e` | 22 |
| §8.6 Phase 4 digital; Table 17 | V.90 | `pf21`–`pf24` | 25–28 |
| §9.1.1 Use of bits in V.8 | V.90 | `pf24` | 28 |
| **Figure 4 — Phase 2 timeline, all durations** | V.90 | `pf26` | 30 |
| **§8.5 / §8.6 Phase 4 signals; Tables 14–17** | V.90 | `pf1e`–`pf24` | 22–28 |
| **§9.4 Phase 4 procedure, both modems** | V.90 | `pf2b`–`pf2c` | 35–36 |
| **§10.1.3.2 E; §10.1.3.9 MP modulation** | V.34 | `pf29`, `pf2a` | 33–34 |
| **Figures 5 and 6 — Phase 3 timelines, all durations** | V.90 | `pf29` | 33 |

Method, with the traps that cost time:

1. **Labels — track the pen, not the document order.** Each `<div class="t ...">`
   carries a true `x` from its CSS class; inside it, glyphs advance and `<span
   class="_ _N">` elements reposition. Those spans are `._N{width:…}` **or**
   `._N{margin-left:−…}`, and the negative ones move the pen BACKWARDS: on
   Figure 5 the row at Im = −43 prints 393 second and draws it last. So document
   order is not reading order either — accumulate the pen across widths, negative
   margins and glyph advances, multiply by `.m0`'s transform scale, add the div's
   `x`, and sort by that. A wide span also ends a number; a hair-width one is
   intra-number kerning, so split on the width.
2. **Geometry.** Read the axis ticks for scale and the row's own pen `x` for its
   first column; screenshot, threshold and find the marks as connected components
   where the labels are absent or the axis is ambiguous. On Figure 2-1 the ticks
   are 2 units apart and the dots 1 — measuring that is what showed the lattice
   was `Re+Im odd`, not the odd-integer grid that had been assumed. On Figure 5
   the ticks are 4 apart on both axes, which is what showed the quarter is a
   mod-4 sublattice and not a quadrant.
3. **Cross-check.** Each row's labels from the text layer must equal the row read
   off the image, in order and starting at the same column. Reading the image
   alone misplaced `1101110`; a mis-scaled column pitch on Figure 5 put 15 of 23
   rows at the wrong offset while every label was correct.
4. **Assert the structure the spec fixes**, at module load, and check it in with
   the table. For V.32bis that is the rotational invariants of the differential
   coding — a shuffled map passes a bijection check but fails those. For PP it is
   the 48-periodicity §10.1.3.6 claims but equation (10-1) has to SATISFY, which
   is what catches a dropped `k mod 3 = 1` branch.
5. **"The subset used for training" is not the outer corners.** Figure 1/V.32
   circles A B C D at Y1Y2Q3Q4 = 0001, 0101, 1101, 1001 — so Q3Q4 = 01 and the four
   points are (−3,−1), (1,−3), (3,1), (−1,3), not (±3,±3). Three things pin it and
   all three are needed: Table 3's own coordinates for those labels, Table 1's
   signal-state column for the quadrant, and the mean energy, which is 10 — the mean
   energy of the whole 16-point constellation, so the conditioning signal is already
   at the data burst's power where the corners would be 2.5 dB over it. A rotation-
   closure check does NOT pin it: three of the four candidate Q3Q4 sets are closed.
6. **A prose clause can carry a receiver requirement that reads like a
   transmitter one.** §10.1.3.7's "S̄ shall begin with the transmission of point 0
   rotated by 180 degrees" looks like a formatting rule for the transmitter. It is
   the only thing in the Recommendation that lets a RECEIVER tell which of S's two
   points its timing lock landed on — and the two answers differ by a reflection,
   which negates every differential decode. Transcribe the whole clause, including
   the sentences that look redundant.

More, moved from HANDOFF.md's watch-outs:

- **For a PROCEDURE, read the prose clause, not the figure.** Figure 5/V.90's
  labels run left to right across two interleaved modem rows and invite reading
  TRN1d before Sd; §9.3.1 says the reverse and is unambiguous. The figure is
  still the right source for durations.
- **A spec figure is not a spec table.** Prose clauses and gridded tables
  transcribe; constellation figures refuse. Take the refusal — an invented map
  that both ends agree on is exactly the caveat this backlog exists to remove.
- **A CRC both ends compute the same way is not a checked CRC.** `v34-phase2-check`
  simulates Figure 14 cell by cell and keeps the wrong orientation as a NEGATIVE
  control, because a section that cannot fail is not a check. Anything else
  transcribed from a figure gets the same treatment.
