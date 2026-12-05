# CLAUDE.md — working guide for AI assistants on SynthLink

Read this first. How to test, build, debug, and where everything else is.

## Standing rules

**0. HARD RULE — the only git command you may run is the initial clone.** No
`log`, `show`, `diff`, `blame`, `checkout`, `stash`, `revert`, `reset`, `add`,
`commit` or `push`. Not to inspect, not to "just read" an old version, not to
recover something. The working tree you were given is the entire world; if
something is missing from it, re-implement it from the documents and the code in
front of you. Committing and pushing are the user's, always. Reaching into history
to answer a question is how you end up reasoning about code that is not running,
and "when did this break?" is nearly always the wrong question — see rule 3.

**1. A failing test after an intentional change means fix the code or delete the
test.** Never rewrite an assertion to accommodate the change. If the assertion was
wrong, say so out loud and explain why — do not quietly soften it. A committed test
vector is an assertion too.

**2. Do not remove or change working behaviour you were not asked to touch.** Not
while refactoring, not while restructuring a file, not because a new control seems
to supersede an old one. If you believe something should go, say so and ask. (A UI
refactor once deleted `ATDT RANDOM` unasked, and its red tests were explained away
for several sessions.)

**3. A red test means something is broken RIGHT NOW — either the code or the
test.** Decide which by reading the code and running it, not by asking how long it
has been failing. "It was already failing" is not a finding, and the answer goes
both ways: a deleted feature, or a broken harness testing working code. Never
record an expected-failure count; every suite is expected to be green.

**4. Where the code and a document disagree, the code is what actually runs — and
neither is automatically right.** The document may record intent the code lost (a
bug in the code), or be stale (a bug in the document). Say plainly which two things
disagree and ask, rather than picking the one that lets you continue.

**5. Tests assert behaviour.** Not wording, labels, tooltips, toast strings,
comments or documentation references. If the only way it can break is someone
editing prose, it is not a test.

**6. Code comments state *why*, in one or two lines, and never cite a section of
one of this repo's own documents.** If a rule needs a document, the document is the
only place it lives. ITU spec citations in `vendor/src/dsp/` are the exception:
they cite Recommendations, which do not get renumbered, and they make a clean-room
implementation auditable.

**7. A licence header is a notice, not a comment, and rule 6 does not reach it.**
The SPDX and attribution blocks on the spandsp-, synthdoor- and BinModem-derived
files, and on `fonts/vga-9x14.js`, stay through any refactor. They reach the
browser through the bundle. PROVENANCE.md §6 says which file carries what.

**8. The modem is agnostic to the transport and to the far end.** Handshake and the
protocols behave as a real modem would whether the audio crosses the WebSocket,
2-wire mode's line, the bridge, or a phone line, and whether the far end is
SynthLink, BinModem or real hardware. Nothing in them may branch on which. A line
model (TwoWire.js) or a test peer (tools/bridge) sits outside the modem and is
never handed to it; `setEchoCanceller(false)` and similar switches exist for
negative controls only. A test that passes only because the modem is told what it
is talking to proves nothing about real calls.

**9. Keep the tree from teaching bloat.** Claude calibrates on the code around it
more than on this file, so these are numbers, not adjectives:
- **Runtime files: no more than 10% comment. Test harnesses: no more than 20%.**
  When this was written runtime code was about half comment and `tools/tests/` had
  94 files; both are the thing being fixed, not the standard to match.
- **A new harness needs a reason a section in an existing one cannot serve.**
- **Long-form reasoning, counterfactuals and history go in DEVLOG.md.** The code
  gets the one-line why. That is the outlet; use it rather than the comment.
- **Retire war stories.** A story earns its place while the mistake is live. Once
  it is settled, the rule keeps the principle in a line and the story goes to
  DEVLOG.md.
- **Check claims about the repo by running the check, not from memory.**
- **Change the files you were asked to change.**

## Documentation map (don't duplicate — cross-reference by name, not section)

- **HANDOFF.md** — current status, next steps by value, and the watch-outs that
  are not about the modem or the fonts. Start there.
- **PROTOCOLS.md** — per-protocol scope, handshakes, the real-modem results, and
  each protocol's traps. The authority on any modem question. Its Appendix A is the
  authority on getting values out of a Recommendation — read it before fetching any
  ITU table or figure.
- **FONTS.md** — how a glyph gets to the screen, board fonts and dialects, and their
  traps (§12). The authority on any font or terminal-rendering question.
- **PROVENANCE.md** — where code, specs and reference data came from; NOTICE is the
  attribution file that travels with the code.
- **DEVLOG.md** — the last few sessions. Documents age HANDOFF → DEVLOG →
  DEVLOG_HISTORICAL. DEVLOG_HISTORICAL.md is condensed: "How we got here", then
  what retired documents held that is nowhere else, then session digests. When
  sessions move there, condense them the same way (asked, found, decided,
  rejected and why, numbers, code names, later reversals).
- **GOOGLE-SYNC-SETUP.txt** — the operator's guide to the optional Drive sync (plain
  text because an operator reads it outside a repo).
- **README.md** — human-facing front page.
- **SIP.md** — the SIP work list, kept apart from HANDOFF; it is retired when that
  work is done, so nothing (README, code, HANDOFF, this file) points to it.

## What this is

A web BBS terminal that talks to a Node server over a **real software-modem link**:
the browser modulates keystrokes to PCM audio, ships it over a WebSocket, the server
demodulates and proxies to a telnet BBS, and back. Nothing but modulated audio
crosses the socket during a call — except in `link:'direct'` modem-bypass mode, and
in a simulated call (high-traffic mode), where payload rides the socket as bytes.
Telnet terminates on the server either way.

## Repo layout

```
server.js                 WS + telnet proxy + answer-side modem; static server; /bbs.json.
                          modemFlow(): the MODEM path's backpressure (board socket paused
                          at 10 s of carrier, dsp.txPending; resumed at 5) — after every
                          write AND every audio block. Bypass (`link:'direct'`) is gated:
                          listed boards only, one dial server-wide per interval, silent.
                          simulateModemAtSessions = high-traffic mode: no server DSP, the
                          browser runs both modems, payload paced at the protocol's bps,
                          the board dialled on the `carrier` step
build.js                  esbuild → public/dsp-bundle.js (BUILT; `npm run build`)
src/browser-dsp-entry.js  bundle entry
public/index.html, main.js  UI: scope, directory, terminal, keyboard, share/embed
                          panel, query params, the typed AT line (MS_COMMANDS), the
                          audio bus, the desktop mouse path
public/xfer.js            X/Y/ZMODEM as pure state machines: bytes in by feed(), out by
                          opts.send(), time from tick(now). Flow control is the HOST's
                          (ready()). Sniffer observes the terminal stream, never consumes
public/gdrive.js          optional sync through the USER'S OWN Drive (drive.appdata
                          only; the server stores nothing). GIS loaded on a gesture
public/embed.js           <synthlink-terminal>: the app in an iframe. Served RAW (no
                          bundle, no {{TOKEN}}). Attribute values = main.js query values
public/whatsnew.html      "What's new" panel, shown once per edition: bump its
                          `whatsnew-version: <n>` line to show it again
public/{about,privacy,terms,welcome}.html  about.html is a FRAGMENT for the ⓘ panel
                          (licence-bearing: names served fonts); privacy/terms are
                          standalone PAGES (Google's consent screen needs URLs)
public/splash/            pre-roll video; byte ranges, NO Cache-Control (server.js header)
public/{petsciiterm,atasciiterm}.js  dialects: parser, key encoder, palette
public/{terminal,renderer,music}.js  render stack (from synthdoor)
public/fonts/             fonts + registry: read index.js's header first; charsets.js
public/fontmask.js        per-font sharpening, HAND-EDITED, served raw (FONTS.md §5.6)
public/fontscale.js       hybrid layout + edge-contact classifier
public/rxjitter.js        receive de-jitter before the demodulator
lib/site.js               config/site.json: brand, port, dial limits, web V.8/V.42/compression skip
                          lists; {{TOKEN}} substitution into every served .html
lib/netguard.js           what may be dialled: address policy (a constant; only
                          --allow-private-ips widens it) + port policy (blockedPorts)
lib/configload.js         strict validation of both config files — any fault is FATAL
lib/bbslist.js            directory; guide tier APPEND-ONLY; config/blacklist.txt filters
lib/altfonts.js           config/altfonts.txt: each board's default font id, at carrier
lib/sip/                  SIP in the product, OFF unless sipEnabled: SipStack (UDP+TCP,
                          answer + call, digest), Rtp (symmetric), ModemLeg (a modem on an
                          RTP leg, network-clocked), inbound.js (menu, then a VirtualSocket
                          into wss's own connection handler), outbound.js (SipBoard: a
                          board shaped like the telnet socket), JitterBuffer (fixed
                          depth, far-clock-slaved tick, no slips)
public/sipdial.js         SIP dial strings for page AND server: parse/format/redact. The
                          password never reaches a log, a pref or a share link
lib/sysop.js, sysop.html  read-only /sysop page; OFF unless configured; 404 when off;
                          in lib/ because everything in public/ is world-readable
lib/log.js                access/telnetFail/summary logs. NEVER console.log in server.js
lib/bbsstats.js           per-board dial counts
lib/telnet.js             TelnetFilter (telnet terminates HERE). escapeIAC() is PAYLOAD
                          ONLY: applied at toBBSPayload(), never to filter.onSend
lib/throttle.js           Pacer: the bypass/simulated rate cap. Never drops; pauses SOURCE
vendor/synthlink-config.js  config used by BOTH server and bundle (a shared singleton)
vendor/src/dsp/           ModemDSP, Handshake, V8, V8Sequencer, Primitives, and:
  describe()              the status line's seam: ModemDSP POLLS it per block
  LineLevel.js            the one transmit level, −10 dBm0 (full scale +3.17 dBm0)
  ClockPair.js            pairs each end's two sample clocks, every call
  TwoWire.js              2-wire mode: the line only (echo + loss), at ModemDSP's edge
  EchoCanceller.js        V.32/V.32bis/V.34's canceller, on every call
  SymbolEqualizer.js      V.32/V.32bis T/2 equaliser (V.34 keeps its own)
vendor/src/dsp/protocols/ V21, V22, V23, V29, V32, V32bis, V34, V90, Bell103, and:
  BitFrame.js             CRC + findSequence: HUNT a sequence with it (CRC in place,
                          reject on the start bit, forward cursor) or it is quadratic
  V32Startup.js / V32Preface.js  §5.2–5.3 signals / §5.4's opening, for BOTH V.32 classes
  V34.js                  front end installed per public entry (a new internal method
                          V.90 calls must join the wrap list)
  V34Phase2/3.js, V90Phase2.js, V90Phase4.js, V90Dil.js, V34Mapper.js, V90Mapper.js
vendor/src/ec/            V.42/V.42bis/V.44, ported from BinModem's crates/ec (each file
                          names its source); ErrorControl.js (ours) runs it in the modem
tools/tests/              every harness; each states its purpose in its header
tools/bridge/             DEVELOPMENT ONLY: bmpeer (Rust shim over BinModem, pinned by
                          commit in Cargo.toml), peer.js, call.js, bmbm.js, v90net.js
tools/libv90/             DEVELOPMENT ONLY: libv90modem (Netstalgia's digital modem) as a
                          test peer: build.sh, lvpeer.c, sipboard.js (it behind SIP)
tools/sip/                DEVELOPMENT ONLY: answer.js answers a REAL modem over SIP
                          (synthmodem's SIP layer in lib/), clocked by the gateway;
                          captures under tools/sip/captures/; replay.js replays one
                          exactly; runtests.ps1 / test-all.ps1 run plans on the owner's
                          PC (PROTOCOLS.md §0.1). dial.js: ONE call to a real SIP provider
                          through lib/sip (password prompted, never an argument)
tools/                    build and asset tooling (below)
```

`vendor/` mirrors synthmodem's tree depth so the DSP's relative requires resolve.

## Testing: put the config in place first

`config/` ships only `*.example` files. A fresh clone has no `config/site.json`, and
`configload.js` is strict, so anything that starts the server refuses to run. **Copy
every example into place before running any suite**:

```bash
cd config && for f in *.example; do cp "$f" "${f%.example}"; done
```

Without real files, the harnesses that swap in a scratch config have nothing to
restore — `logtest` leaves `config/logging.json` pointing at its own `/tmp`
directory for every later suite. Once in place the files are the operator's: a
harness that needs other settings writes its own scratch copy and restores it.

## Testing: `npm test`

`npm test` (tools/run-tests.js) runs each harness in its own process in three lanes,
and reports a skip as a skip: the SOLO set (real time, a listener or a scratch
config) one at a time, the scratch-config writers first; the BROWSER set
(Playwright) one at a time on one slot of the pool once those writers are done; the
rest on the pool's other slots, min(4, CPUs − 2) in all (`TEST_JOBS=1` runs
everything one at a time). **A new harness that paces in real time, opens a port
or writes config goes on SOLO (a writer also on WRITERS); one that opens a browser
goes on BROWSER.**
`npm test -- v34 bm-` runs the ones whose name contains either, `--list` names
them, `TEST_TIMEOUT_S` sets the per-harness limit.

**The release process.** Every release: `npm test` (all but the four long real-time
harnesses). Add `npm test -- --full` (block-budget-check, lv-v90, twowire-check,
bm-wan; about 45 min more) only when the release changes `vendor/src/dsp/`,
`vendor/src/ec/` or the SIP media path (`lib/sip/{ModemLeg,JitterBuffer,Rtp,netsim}.js`).
The real-modem run is a reduced plan (`tools/sip/plans/mNN-check.txt`) naming only
the protocols and conditions the release touched; the full real-modem plans are for
when the modem changed broadly. A harness or scenario that fails for a known reason
is not left in a default run: fix it, or move it out by name with
the reason in HANDOFF.md.

## Testing: the sandbox hangs on long-lived WS listeners

**Do NOT** start `server.js`'s WebSocket listener from a harness — `node server.js
&`, `setsid`/`nohup` and `require('./server.js')` in-process **all hang the
sandbox** (a persistent `ws` server in the process tree is the trigger; a listener
that exits, or `require` + `process.exit(0)`, is fine). `tools/tests/directtest.js`
stubs `ws` and is the way to test anything inside `wss.on('connection')`. "Appears
to hang" is not always this — a quadratic acquisition loop looks identical. A real
browser↔server WS check runs from a genuine shell outside the sandbox
(`tools/jitter-repro.js PROTO=<name>`).

## Harness traps

Every harness states its purpose in its header; read it. What follows is what the
headers cannot warn you about.

**Running them**
- **`dsptest2.js`**: `ONLY=<proto[,proto]> SECS=<n> node tools/tests/dsptest2.js`.
  `ONLY` is an ENVIRONMENT variable — a bare `ONLY=V34` after the filename is
  ignored and V.29 runs instead. It sizes its budget per protocol (a protocol slower
  than 9600 must be added to that map), so run without `SECS`; 300 bps needs ~13 s.
  Many real-time protocols in one process contend: run small batches before reading
  a red result as real. `tools/connect-timing.js` takes protocols from ARGV, not `ONLY`.
- **Cold child processes.** `v34-phase2-recovery`, `block-budget-check` and
  `v8-skip-check` run each call in a fresh process, because by the second call in
  one process V8 has optimised the receiver — exactly the condition failures do not
  happen under. A Phase 2 harness that does not do this says PASS.
  `v8-skip-check`'s `late` cases mute the caller (V.25's silent V.23 caller) past
  our answer tone; `v32bistest`'s "without S" cases blank the answerer's S and S̄
  (a Conexant after V.8), each with a control that must fail.
  `v34-phase2-recovery` (`RUNS= SECS= [PROTO=V90]`) needs `npm run build` first.
- **`block-budget-check`**: no block may take longer than a block (20 ms), best of
  three, each end. `BLOCK_TRACE=1 BLOCK_BUDGET_CHILD=<proto>` names the slow methods.
  Long work goes in a job counted in WORK, never time (`_p3SolveSteps`,
  `EchoCanceller._run`), with its hot loop outside the generator.
- **Playwright harnesses** (`uitest`, `boxjointest`, `urltest`, `embedhosttest`,
  `sinktest`): `npm install --no-save playwright-core`, `PW_CHROMIUM=` to a binary.
  They serve `public/` from memory, so no WS hang. `sinktest` loads BOTH a loopback
  and a non-loopback address (secure vs insecure origin; audio APIs differ) and
  SKIPs without the latter. A browser harness sampling across the cursor blink must
  time the gaps INSIDE the page (span > the 500 ms ON time).
- **`uitest`**: `boot()` takes `clientId`/`session` for Drive sync (GIS and Drive
  played in-page, token requests counted in `window.__gis`, nothing reaches Google) and `{ answerConnected: true }` for a live
  carrier (bypass is the only carrier here). A live call has printed its banner:
  CLEAR the screen before asserting text at a row. `/status.json` is stubbed there,
  so it is asserted over real HTTP in `directtest`.
- **`xfertest`** needs `lrzsz` (`apt-get install lrzsz`) for its last section and
  SKIPs it without — a skip is not a pass. lrzsz is GPL-2.0-only: a subprocess,
  never a dependency.
- **Functions extracted from `public/main.js` by name** (`clicktest`, `embedtest`,
  `bustest`, `phasetest`, `sessionresettest`, `txflowtest`, ...): main.js cannot be
  required. Rename one and the extraction throws rather than testing a stale copy.
- **`kbdmodtest`**: every on-screen key must send bytes except the kinds on its skip
  list; a new key KIND goes on that list.

**Config and the network**
- **`logtest`, `sitetest`, `idletest`, `sysoptest` write a scratch `config/*.json`
  and restore it.** If one dies mid-run, check that file. A scratch config must be
  COMPLETE and valid: an unknown key, a missing file or a wrong type is fatal.
- **Dialling any loopback address needs `--allow-private-ips=127.0.0.0/8`.**
  `directtest` pushes it onto `process.argv` before requiring server.js; `idletest`
  passes it to its child; `tools/echo-bbs.js` prints the invocation. Never relax
  the address policy instead.
- **Bypass dials hit the gates** (listed boards only, one dial server-wide per
  interval), so back-to-back bypass dials are SLOW, not broken. `directtest` wraps
  `lib/bbslist` and `lib/site` at `Module._load`; `idletest` turns the gate off in
  its scratch config. **Never edit the operator's `config/site.json` or
  `curated.txt` to get a test through.** `directtest` reads the real `site.json` for
  the port policy, so emptying `blockedPorts` fails it.
- **A `directtest` section sets the overrides it needs**: earlier sections leave
  caps and live calls to the mock BBS in force on purpose (the registry section
  lifts `maxPerBoardConcurrent` and waits out `THROTTLE_S`).

**The modem harnesses that can fail on a misreading, not just a disagreement**
- **A round trip cannot see a wrong constant, map, coding table or CRC that both
  ends share.** That has shipped five times (V.32bis Figure 2-1, V.34 Figure 5, V.32
  Tables 1/3, V.34's 3429 constants, the V.34 CRC register). So the transcription
  harnesses (`v32-map-check`, `v32-startup-check`, `v34-phase2-check`,
  `v34-phase3-check`, `v34-superframe-check`, `v8-check`) hold the printed table,
  and keep the wrong form as a NEGATIVE control. Read `v32-map-check` first before
  trusting a constellation.
- **`bell103capturetest`** (a real recording) is the only thing that fails on a
  wrong FSK constant; **`xfertest`'s lrzsz section** the only thing that fails on a
  misread transfer protocol; **`petsciitest`/`atasciitest`** decode real captures.
  Do not "simplify" any of them to a round trip.
- **Committed vectors** (`tools/tests/vectors/`): `v34-encoder-vector-check`,
  `v90-encoder-vector-check` (BinModem's encoders, no Rust), `ec-check` (BinModem's
  V.42 unit tests plus real V.42bis streams and XIDs), `fsk-timing-check` (a
  recorded timing fault: a real-time harness meets it by chance, a vector every run;
  also a real Conexant V.23 call through an ATA, `v23-conexant-forward.ulaw`, with
  spandsp's old framer as the control that must garble it).
  Regenerate a BinModem vector only when the pinned rev moves, with
  `tools/bridge/examples/*.rs`, and read the diff: existing cases must come back
  byte-identical.
- **Viterbi checks need NOISE** (`v34-viterbi-check`, `v32bis-viterbi-check`): with
  none, a decoder that ignored the code would also be exact. Each has a negative
  control that must err.
- **Read the stage machine on the right side of a transition**
  (`v34-phase4-signal-check`, `v90-phase4-signal-check`): V.90's tests its end
  BEFORE emitting, so read the stage AFTER the call; V.34's tail sets its bits and
  the next stage's name in one step, so read it on ENTRY. Backwards, every signal is
  attributed to its neighbour. Both assert against the clauses' digits, not the
  transmitters' constants.
- **`v34-phase3-check`** asserts `POINT0` equals what `V34Mapper`'s own §9.1
  generator produces — the only thing that catches the two drifting apart.
- **`twowire-check`** takes about four minutes (real-time pump, every protocol, with
  V.32bis's canceller held off as the negative control).
- **`bustest`'s stub sinks take `(l, r)` and must SUM them**: one that kept only the
  left channel reads a tx carrier 14 dB down and looks like the pump dropping
  samples. Its last section drives the real `_makeSink` at 48 kHz with a ramp on one
  channel and its negative on the other, so any drift shows as `l + r` leaving zero.
- **`v34-mean-energy-check`** holds MEAN_E_TABLE equal to the computation it
  replaced (a CPU cache, ~90 ms a configuration).

**The BinModem bridge (`bm-*.js`, `tools/bridge/`) — DEVELOPMENT ONLY**
- BinModem's datapump in lockstep 20 ms blocks over a pipe: the only far end here
  that is not ours, so the only harness that fails on a transcription error both our
  ends share. Build once: `cargo build --release --manifest-path
  tools/bridge/Cargo.toml`. Without it every `bm-*` SKIPs and exits 0 — the skip is
  not a pass. Nothing else in the repo needs Rust, and nothing may start to.
- `node tools/bridge/call.js <V34|V90|...> <originate|answer> [secs]` prints one call
  as a merged timeline: start there when a `bm-*` goes red.
- **Pinned by commit** in `tools/bridge/Cargo.toml`. Moving the rev is deliberate:
  rerun every `bm-*`, regenerate vectors and read their diffs, update PROVENANCE.md.
- **Each asserts a FLOOR**, only ever raised, each checked against a SILENT stub in
  our place.
- **BinModem is a second reading, not an authority.** Where it and we disagree, read
  the clause. libv90modem (github.com/synexo/libv90modem) is a third for V.90.
- **Whole calls**: `bm-v22`, `bm-fsk` and `bm-whole` step a whole ModemDSP
  (`peer.js`'s `wholeModem(role, proto, { v8, v42 })`) on the shipped config against
  BinModem's V.8 + pump; bmpeer `--v8`, `--v42 both|v44|v42bis|none`. bmpeer keeps
  its pump fed a block ahead (a pump run dry reads as an abort). `bm-v32` is the
  class with `setV8Complete(true)`. `bm-nov8`: our end without V.8 against BinModem
  keeping its own (with our V.42 off and BinModem calling, its ODP arrives as DC1s).
- **`bm-fsk` runs in REAL TIME**: Handshake ends FSK training on a setTimeout, which
  lockstep outruns. Anything timed by a timer needs the same.
- **Levels.** bmpeer emits BinModem at about +3 dBm0, 13 dB hotter than any modem.
  `call()`'s `bmOutDb: −13` puts it at −10 without moving ours; `bmLevelDb` moves
  both (for 2-wire echo ratios) — use `bmLevelDb: -13` on any 2-wire line. Test a
  level threshold with `bmOutDb`, never with BinModem's raw level.
- **Line options** (`peer.js`; `bridge-line-check` holds them): `lossDb`, `noiseDb`,
  `line: '2wire'` with `echo`/`echoDelay`/`bmEcho`, `ppm`, `bmLevelDb`, `disperse: {
  tiltDb, edgeDelayMs, lowHz, highHz }` (band 150–3800 Hz by default: 300–3400 hides
  V.34's S at 3429), `worse: { at, until, noiseDb, only }` for a line that degrades
  mid-call, `at: [[secs, fn(synth)]]` to ask ours for a retrain. bmpeer
  `--retrain-at`/`--renegotiate-at` ask BinModem; `--role answer`, `--rbs`, `--pad`,
  `--alaw` make it V.90's digital modem; `--max-rate`, `--v32-trellis`; `--echo` gives
  BinModem's side its own hybrid.
- **Is the line fair?** `tools/bridge/bmbm.js` (`CONDS='[{...}]' PROTO=v34`) runs
  BinModem against itself on the same line. Both run at +3 dBm0, so for a RATE
  comparison against a call at `bmOutDb: −13` give bmbm a `noiseDb` 13 dB lower, and
  compare the same filter (any `disperse` applies the band). `PROTO=v32bis` needs
  `SECS=16`; `MAX_RATE=<bps>` caps both ends.
- **Compare components, not just calls.** `tools/bridge/examples/` drives the same
  input through BinModem's piece and ours (`v34_bm_selfloop.rs`, `v34_energies.rs`
  when BinModem rejects a rate).
- **V.34's rate is per call, both halves**: `bm-v34` §3 runs the 3429 ladder in ONE
  process, descending, because per-rate state leaking between calls only shows in
  that order.

**SIP in the product (`sip-server-check`)**
- Real SIP/RTP on loopback through the real server.js (`ws` stubbed). Its test
  peers run `ModemLeg(…, { clock: 'host' })`: two network-clocked modems facing
  each other have no clock between them and FREE-RUN (V.90 "connects" in 0.7 s),
  which is not a call. A peer stands in for an ATA, and an ATA has a clock.
- A test SIP board must refuse a wrong digest itself (403), as a provider does;
  one that answers anyway passes a broken login.
- It counts only log lines this run wrote: the files are the operator's.
- `tools/sip/dial.js` is the live-provider check; this container cannot reach the
  internet with raw UDP/TCP, so it runs on the owner's machine. It keeps a capture
  like answer.js's; `replay.js --role originate` (read from its call.log) runs our
  calling modem through it again, starting with the samples it sent on its own
  clock before the far end's first packet.

**The SIP jitter buffer (`lib/sip/JitterBuffer.js`)**
- It never resamples: its PI loop moves only how OFTEN a block is pulled, so the
  modem always hears the far end's exact samples and its receive and transmit
  stay one for one. A change that conceals, stretches or adapts the depth is a slip
  by another name, which is what V.34 and V.90 cannot take.
- Tune it on the harness clock (`sip-server-check` §1b, `lv-v90` §6), never on a
  short loopback call: its far-clock reading needs about a minute.

**`bm-wan` — an internet between our SIP modem and a far modem**
- The far end sits behind an "ATA" (its own clock, G.711, a playout buffer, an
  optional hybrid); packets get delay, jitter and loss each way; ours is
  `ModemLeg` with its buffer; bulk data (`bmpeer --bulk`, `lvpeer -b`: xorshift32,
  incompressible) checked byte for byte. V.90's far end is libv90modem: bmpeer's
  V.90 has no V.8, and `ModemLeg` always runs it, as a real modem does.
- `ONLY=`, `KB=`, `LINE='{"delayMs":..}'`. Run scenarios one at a time while a
  failure is being read: one process, real time, CPU-bound.

**libv90modem (`lv-v90`, `tools/libv90/`) — DEVELOPMENT ONLY**
- The digital modem Netstalgia's nsdiald runs, as a test peer: `sh
  tools/libv90/build.sh` fetches it pinned by commit and builds `lvpeer` (G.711
  codewords on stdin/stdout, 20 ms lockstep, V.42 on). Without it `lv-v90` SKIPs;
  the skip is not a pass. GPL-2.0-or-later, a subprocess, never linked.
- `lv-v90` runs `ModemLeg` (our calling modem, as outbound SIP runs it) against it,
  with and without a 376 ms round trip; its negative control forces our old 3429
  upstream request and must fail. §7's control (unbuffered at 200 ms of jitter)
  asserts dropped audio, not a failed call: past Rtp's window the modem sometimes
  rides it out. `tools/libv90/sipboard.js` puts the same peer behind SIP for
  `dial.js` and the page.
- The peer's V.42 starts at CONNECT: started at the call's beginning, T400 runs out
  during the handshake and it falls back to no error control.

**The real-modem tool (`tools/sip/`)**
- `sip-loop-check` proves it without hardware: G.711 exact to the codeword, then
  whole calls over real SIP/RTP on localhost (`auto`, `P:nov8` args). A result from a
  REAL modem is the captures: `tools/sip/captures/<time>_<proto>/{rx,tx}.wav, call.log`.
- `replay.js` runs a capture back through the modem EXACTLY (network clock) and
  checks itself against tx.wav; `--watch`/`--trace` instrument the protocol. It
  answers the capture's typing as answer.js did (`tools/sip/lib/EchoLine.js`, both
  use it), `/stats` from call.log or the run's modem.txt, so `/reneg` and `/retrain`
  replay too; a dial.js capture takes its offer from call.log.
- answer.js's default sender (modem thread, 20 ms packets, `--tx-lead 0`) is
  deliberate: every ms of round trip it adds counts against V.34 at 3429.
  `--tx-lead N` (`lib/RtpThread.js`) moves the socket and an N ms send queue to a
  worker thread instead.
- `node tools/sip/answer.js --proto V34` binds 0.0.0.0:5060 as synthmodem does (stop
  synthmodem first); one protocol per run, offered alone in V.8, or `--proto auto`.
  `--v8 off`, `--ec off`, `--ptime`, `--tx-gain dB` (diagnostic line loss),
  `--v32-trellis`, `--v34-rate`, `--v34-p4-trn s`, `--v34-emph off`, `--v34-hc3429 1`
  are recorded in call.log and read back by replay.js. After CONNECT the line echoes,
  with `/stats`, `/flood [kB]` and `/bye`; `--telnet host:port` bridges a BBS.
- `tools/sip/plans/`: `all-protocols.txt` (every protocol with V.8, without, and the
  automode-0 probe calls), `extensive.txt` (d-modem beside SynthLink at four levels),
  `m60`–`m64-check.txt` (the V.34 experiments), `v32-v23-recheck.txt`, `m17-check.txt`
  (the answerer's automode, V.32 interworking, delay and V.90 loss steps).
  `test-outbound.ps1` is the other direction: `dial.js` in script mode (`--say`,
  `--expect`, `--min-bytes`, `--hold`) calls the ATA straight, the Conexant answers
  and echoes; and Netstalgia. Its `-Parts bulk` is `dial.js --bulk s`: numbered
  lines checked line by line in the echo (lib/Bulk.js), the damage second by second.
  `rtptap2wav.js` turns a synthmodem RtpBridge tap (d-modem, slmodemd) into a capture.

## Tooling outside tools/tests/

`fontaspect.py`, `shadefix.py`, `atasciisubset.py`, `topazsubset.py`,
`besciisubset.py`, `mkpetscii.py`, `mkwoff2.py`: font asset tools, all run BY HAND,
none on a test path, all needing `pip install fonttools brotli` (FONTS.md §8).
**If you edit a glyph, move its `hmtx` lsb with it** — a mismatch against `glyf`'s
`xMin` silently shifts the glyph in its cell.

`sysoppass.js` mints `sysopPasswordHash`, prompting with echo off (an argument would
be in `ps` and the shell history). `probe.html` is the device probe.
`v29-proto.js` / `v29-stream.js` are the scaffolds a next protocol starts from.
`echo-bbs.js` is an offline telnet peer; `update-bbslist.js` and
`blacklist-probe.js` maintain the directory; `connect-timing.js` measures connects.
Also by hand: `petscii-derive.js` / `petscii-romdiff.py` (PETSCII grid and face
checks), `shadesheet.html` (shade tiling), `mkrainsplash.py` (the splash video).

## Building the browser bundle

`npm run build` (esbuild) needs the **native binary for this OS**. The repo's
`node_modules` may ship a win32 esbuild. Fix without touching `package.json`:

```bash
npm install --no-save @esbuild/linux-x64@0.23.1   # match the installed version
npm run build
```

Output: `public/dsp-bundle.js`, IIFE global `SynthModemDSP = { ModemDSP, Buffer,
config }`. **Rebuild after ANY change under `vendor/` or the browser gets stale
DSP.** The bundle is not minified, but esbuild rewrites `class Foo extends Bar` into
`var Foo = class extends Bar`, so confirm a class is present by driving it, not by
grepping for its declaration.

## Browser-path safety: NO Node-only refs in the DSP

Anything reachable from the browser (originate side) must have **no** `process.*`,
`fs`, `os`, `path`. Such a ref works in Node and silently crashes the bundle — it
looks like "server connects, browser doesn't". After any `vendor/` change, rebuild,
then run:

```bash
node -e "const fs=require('fs');const B=new Function('process',fs.readFileSync('public/dsp-bundle.js','utf8')+'\nreturn SynthModemDSP;')(undefined);const {ModemDSP,config}=B;config.modem.native.protocolPreference=['V32bis'];config.modem.native.v8ModulationModes=['V32bis'];const o=new ModemDSP('originate');o.start();for(let i=0;i<200;i++)o.receiveAudio(new Float32Array(160).fill(0.05));o.stop();console.log('browser path OK');"
```

## Config is a shared singleton

`vendor/synthlink-config.js` (and the bundle's `config`) is mutated per call
(`config.modem.native.protocolPreference = ['V32bis']`) just before DSP
construction. Both ends in an in-process test share it — set it once per test, in
the same tick you construct the DSP. Anything a modem reads later than construction
(V.42's settings, `enableV8`) must be copied at `start()`, as Handshake does.

## Local audio: one bus, one sink

Everything the page can make a sound with — carrier both directions, dial tone,
DTMF, ringback, the handset clip — is PCM at `SR`, mixed into `monitor`
(`public/main.js`). The oscilloscope, the spectrum and the speaker all read it.
There is no second path and no AnalyserNode.

- **The bus is a PAIR of rings, `busL`/`busR`, and still one bus**: every writer
  writes both, every reader reads both. The two directions are panned apart
  (`BUS_PAN`) because which modem is transmitting is real information.
- **Panning is CONSTANT GAIN (gL + gR = 1), not constant power**, so `busL + busR`
  equals what one ring held and the scope and any mono device are unchanged to the
  sample. `dropClip` must un-mix with the clip's OWN pan.
- **The sink is 1-in, 2-out with ONE queue and ONE cursor** for both channels: two
  resamplers would walk apart. A device with one output channel gets the sum.
- Positions are ABSOLUTE sample indices from the start of the call, `% BUS_LEN` into
  the ring. `playPos()` runs off the wall clock, so the scope works with the speaker
  muted, suspended or never started.
- The sink is a **ScriptProcessor** pulling one continuous stream. Scheduled buffer
  sources were the Chrome crackle; AudioWorklet is secure-context only, so on a
  plain-http origin (a phone on the LAN) it does not exist and nothing throws.
- Nothing is written at or below the post frontier; a writer that falls behind drops
  frames **for listening only** — the demodulator is on the other side of the bus.
  Nothing is handed to the sink while the context is not running.

## Debugging DSP: instrument the bit chain, not the audio

1. Pure scrambler + framing + descrambler + UART chain, no DSP — verifies bit logic.
2. TX-scrambled vs RX-recovered bits, aligned by best offset, with **per-symbol (mod
   N) error rate** — a periodic error points at a bit position; a broadband one
   means the receiver is decoding noise or silence.

Add temporary `this._dbg`-gated hooks, then remove them (`grep _dbg`).

A repeating single-byte flood = a receiver decoding trailing silence as data. **A
perfectly clean all-ones descrambled stream** usually means frame misalignment, not
an idle peer (descrambling constant 1 yields constant 1). Dump transmitted vs
received symbol vectors for one frame. Golden test for scramblers: V.32bis §5.2.3 —
scrambling ones with GPC from the zero state yields `11 11 11 11 11 11 11 11 11 00
00 01 …`.

## Protocol work: what counts as evidence

**The ladder.** A change is not interop until it climbs it: (1) BinModem over the
bridge — offline, scriptable, the daily loop; (2) a real modem through
`tools/sip/` — milestones, not iteration (PROTOCOLS.md §0.1). A loopback between our
own two ends is not on it: it cannot see a transcription error both ends share.

- **Build so that interop ADDS, never replaces.** A transmitter that is the
  Recommendation's gets a measuring receiver behind it later; an invented one has to
  be thrown away.
- **Shorten a start-up only with the knobs the Recommendations provide, never by
  omission — and check the value survives a real peer.** V.32/V.32bis TRN is
  1280T–8192T (§5.2.3; start-up runs 8192 because a real Conexant offered only 4800
  at the minimum); V.34's L2 reception allowance is 200 ms of §10.1.2.4's ≤ 500 ms;
  V.90's DIL is N = 32 segments of 768 symbols (§8.4.1 leaves N to the analogue
  modem). A clause's maximum is not a value to take either (PROTOCOLS.md §7 traps).
- **Single-protocol dialling is authentic**: a dial runs the full V.8 exchange
  advertising exactly the selected modulation, which is a real modem with one
  modulation.
- **No unsourced hardware numbers.** `node tools/connect-timing.js` measures our
  connects (ANSam onset to the later `connected`); compare against the
  Recommendation's minimum derived clause by clause, a recording
  (`tools/datasource/Conexant-HCF-smooth-crescendo.wav`: a real V.90 call, 15.2 s
  ANSam to data mode against our 8.34 s), or a `tools/sip/` capture.

## Adding a protocol (checklist)

1. **Read the spec properly first** — PROTOCOLS.md Appendix A. Asked normally, the
   retrieval *reconstructs* tables and returns confident wrong values. Demand a
   literal transcription or an explicit refusal, one table per call, and
   cross-check against the spec's own formulas.
2. Build the spec-defined blocks as **standalone, verified components** before
   wiring anything, held against the printed table, not a round trip.
3. Get it working originate↔answer in a protocol-unit loopback, then against
   BinModem if it has the protocol. Watch for answer-side-only assumptions.
4. Wire it — **five** places: the class; `Handshake.js` (require + `PROTOCOLS` + V.8
   wiring + `ready` branch); `server.js` `PROTOS` (miss this → silent V.21
   fallback) and lib/site.js's `WEB_PROTOCOLS`; the `index.html` `<select>`; and
   **`MS_COMMANDS` in `public/main.js`** (automode 1 if it runs V.8). A menu entry
   with no MS_COMMANDS row makes `AT+MS=` answer ERROR; a row with no menu entry
   blanks the `<select>`, so the two move together, including on removal. **Prefer
   real V.8 to a `want<X>` bypass**: map the name in `V8.selectProtocol`, advertise
   its bit in `V8Sequencer._buildModes`, and add `setV8Complete()` if the class
   emits its own answer tone. Only V.29 and Bell 103 bypass, each for a stated
   reason; a bypass takes V.29's shape, never the forced-protocol path.
5. `npm run build`; the browser-path safety check; `node tools/tests/attest.js`;
   `ONLY=<X>` dsptest2; regression the others; through the bundle (`PROTO=<X> node
   tools/tests/bundle-smoke.js`, with `TWOWIRE=1` for 2-wire mode, `CONTEND=1` for a
   busy main thread, `NOV8=1`/`NOV42=1`); `block-budget-check`.
6. Update PROTOCOLS.md and HANDOFF.md; the story goes in DEVLOG.md; anything left
   unverified goes in HANDOFF.md's forward list, not in a code comment.

## Adding a board-specific font (checklist)

For a board not drawn against CP437. **FONTS.md §11 is the authority.**

1. **Capture the wire bytes** (SyncTERM `Alt-C`, ANSI/raw). A screenshot cannot
   tell you the encoding.
2. Identify the charset and the FACE from that capture — the face by diffing
   against SyncTERM's `src/conio/allfonts.c`, not by filename.
3. Derive the ASPECT from the machine, correct it offline in the asset, and prefer
   scaling Y (X-only `hmtx` cannot then desynchronise from `glyf`).
4. Subset, `tools/mkwoff2.py`, registry entry with `charset` and `hidden: true`.
5. `node tools/tests/ttftest.js` and `altfonttest.js`; `boxjointest` for the fonts
   already there. A new font must move NOTHING for the existing ones.
6. Credit it in `public/about.html` (served is served, `hidden` or not) and
   PROVENANCE.md. Then FONTS.md and HANDOFF.md.
